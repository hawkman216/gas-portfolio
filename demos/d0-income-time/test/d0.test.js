import { describe, it, expect } from 'vitest';
import { loadGas } from '../../../test/helpers/load-gas.js';
import { createFakeSpreadsheet, createFakeSpreadsheetApp } from '../../../test/helpers/fakes.js';

const gas = loadGas('d0-income-time');
const WORK = ['日付', '案件名', '工程', '開始', '終了', '時間', 'メモ'];
const LEDGER = ['日付', '種類', '窓口', '案件名', '金額', '手数料', 'メモ'];
// スプレッドシートの「時刻」セルは 1899/12/30 の日付つきで届く
const time = (h, m) => new Date(1899, 11, 30, h, m);

describe('時刻・作業時間の計算', () => {
  it('T1 正常：21:30〜23:00 は 90 分', () => {
    expect(gas.durationMinutes(gas.toMinutes('21:30'), gas.toMinutes('23:00'))).toBe(90);
  });

  it('T3 境界：23:30〜1:00（日付をまたぐ）は 90 分', () => {
    expect(gas.durationMinutes(gas.toMinutes('23:30'), gas.toMinutes('1:00'))).toBe(90);
  });

  it('T4 境界：時刻セル（Date）・文字・小数のどれでも同じ分になる', () => {
    expect(gas.toMinutes(time(21, 30))).toBe(1290);
    expect(gas.toMinutes('21:30')).toBe(1290);
    expect(gas.toMinutes('21：30')).toBe(1290);
    expect(gas.toMinutes(21.5 / 24)).toBe(1290);
  });

  it('T7 異常：時刻でないものは null', () => {
    expect(gas.toMinutes('夜')).toBeNull();
    expect(gas.toMinutes('25:00')).toBeNull();
    expect(gas.toMinutes('')).toBeNull();
  });
});

describe('作業記録の読み取り（parseWorkLog）', () => {
  it('T2 正常：同じ日に2回に分けた作業を2行とも数える', () => {
    const r = gas.parseWorkLog([
      WORK,
      ['2027/01/05', 'デモD1', '実装', '13:00', '14:00'],
      ['2027/01/05', 'デモD1', 'テスト', '21:00', '22:30'],
    ]);
    expect(r.errors).toEqual([]);
    expect(r.entries.map((e) => e.minutes)).toEqual([60, 90]);
    expect(r.hours).toEqual([[1], [1.5]]);
  });

  it('T3 境界：日付をまたいだ作業は、始めた日の月に数える', () => {
    const r = gas.parseWorkLog([WORK, ['2027/01/31', 'デモD1', '実装', '23:30', '1:00']]);
    expect(r.entries[0]).toMatchObject({ month: '2027-01', minutes: 90 });
  });

  it('T8 境界：空の行は黙って飛ばす（時間の列も空）', () => {
    const r = gas.parseWorkLog([WORK, ['', '', '', '', ''], ['2027/01/05', 'A', '学習', '9:00', '9:30']]);
    expect(r.errors).toEqual([]);
    expect(r.hours).toEqual([[''], [0.5]]);
  });

  it('T5・T6・T7・T9 異常：おかしな行はエラーにして飛ばし、ほかは数える', () => {
    const r = gas.parseWorkLog([
      WORK,
      ['2027/01/05', 'A', '実装', '10:00', '10:00'],
      ['2027/01/05', 'A', '実装', '8:00', '1:00'],
      ['2027/01/05', 'A', '実装', '夜', '23:00'],
      ['2027/01/05', 'A', '調査', '9:00', '10:00'],
      ['2027/01/05', 'A', '実装', '9:00', '10:00'],
    ]);
    expect(r.entries).toHaveLength(1);
    expect(r.errors.map((e) => e[1])).toEqual([2, 3, 4, 5]);
    expect(r.errors[0][2]).toContain('同じ');
    expect(r.errors[1][2]).toContain('16時間');
    expect(r.errors[2][2]).toContain('開始');
    expect(r.errors[3][2]).toContain('工程');
  });
});

describe('収支の読み取り（parseLedger）', () => {
  it('T12 境界：「10,000円」を 10000 として読む', () => {
    const r = gas.parseLedger([LEDGER, ['2027/02/10', '売上', 'ココナラ', '案件A', '10,000円', '2,200']]);
    expect(r.errors).toEqual([]);
    expect(r.entries[0]).toMatchObject({ month: '2027-02', amount: 10000, fee: 2200 });
  });

  it('T10・T11・T13 異常：種類・窓口・経費の手数料の誤りはエラー', () => {
    const r = gas.parseLedger([
      LEDGER,
      ['2027/02/10', '入金', 'ココナラ', '', 1000, ''],
      ['2027/02/10', '売上', '', '', 1000, ''],
      ['2027/02/10', '経費', '', '', 1000, 100],
      ['2027/02/10', '経費', '', '', 1000, ''],
    ]);
    expect(r.entries).toHaveLength(1);
    expect(r.errors.map((e) => e[2])).toEqual([
      expect.stringContaining('種類'),
      expect.stringContaining('窓口'),
      expect.stringContaining('手数料'),
    ]);
  });
});

describe('集計（buildMonthlyRows・buildProjectRows）', () => {
  const work = [
    { month: '2027-01', project: '案件A', step: '実装', minutes: 240 },
    { month: '2027-01', project: '案件A', step: 'テスト', minutes: 60 },
    { month: '2027-02', project: '案件B', step: '提案', minutes: 30 },
  ];
  const ledger = [
    { month: '2027-01', kind: '売上', project: '案件A', amount: 10000, fee: 2200 },
    { month: '2027-01', kind: '経費', project: '', amount: 500, fee: 0 },
    { month: '2027-03', kind: '売上', project: '案件C', amount: 3000, fee: 660 },
  ];

  it('T15・T16・T17・T18・T19：利益・時給・累計・目標との差', () => {
    const rows = gas.buildMonthlyRows(work, ledger, { '2027-01': 5000 });
    expect(rows[0]).toEqual(['月', '売上', '手数料', '経費', '利益', '作業時間', '実質時給', '累計利益', '目標', '目標との差']);
    expect(rows[1]).toEqual(['2027-01', 10000, 2200, 500, 7300, 5, 1460, 7300, 5000, 2300]);
    expect(rows[2]).toEqual(['2027-02', 0, 0, 0, 0, 0.5, 0, 7300, '', '']);
    expect(rows[3]).toEqual(['2027-03', 3000, 660, 0, 2340, 0, '—', 9640, '', '']);
  });

  it('T20：案件別に工程ごとの時間・利益・時給を出す', () => {
    const rows = gas.buildProjectRows(work, ledger);
    expect(rows[0]).toEqual(['案件名', '提案', 'ヒアリング', '実装', 'テスト', '説明・納品', '修正', '学習', '合計時間', '利益', '実質時給']);
    expect(rows[1]).toEqual(['案件A', 0, 0, 4, 1, 0, 0, 0, 5, 7800, 1560]);
    expect(rows[2]).toEqual(['案件B', 0.5, 0, 0, 0, 0, 0, 0, 0.5, 0, 0]);
    expect(rows[3]).toEqual(['案件C', 0, 0, 0, 0, 0, 0, 0, 0, 2340, '—']);
  });

  it('T21：エラーがなければ「エラーはありません」', () => {
    expect(gas.buildErrorRows([])).toEqual([['シート', '行', '内容'], ['', '', 'エラーはありません']]);
  });
});

describe('シートの読み書き（runD0Summary・setupD0Sheets）', () => {
  it('正常：時間の列と3枚の集計シートを書く', () => {
    const ss = createFakeSpreadsheet({
      作業記録: [WORK, [new Date(2027, 0, 5), '案件A', '実装', time(21, 0), time(23, 0), '', '']],
      収支: [LEDGER, [new Date(2027, 0, 20), '売上', 'CrowdWorks', '案件A', 5000, 1000, '']],
      設定: [['月', '目標利益'], ['2027-01', 3000]],
    });
    const result = gas.runD0Summary(ss);
    expect(result).toEqual({ work: 1, ledger: 1, errors: 0 });
    expect(ss.sheets.get('作業記録').writes[0]).toEqual({ row: 2, col: 6, values: [[2]] });
    expect(ss.sheets.get('月次集計').values[1]).toEqual(['2027-01', 5000, 1000, 0, 4000, 2, 2000, 4000, 3000, 1000]);
    expect(ss.sheets.get('案件別').values[1][0]).toBe('案件A');
    expect(ss.sheets.get('エラー').values[1][2]).toBe('エラーはありません');
  });

  it('T14 異常：入力シートがなければ「シートを準備する」を案内して止まる', () => {
    expect(() => gas.runD0Summary(createFakeSpreadsheet({}))).toThrow('シートを準備する');
  });

  it('トリガーなどからイベントの情報が渡されても、開いているシートを使う', () => {
    const ss = createFakeSpreadsheet({ 作業記録: [WORK], 収支: [LEDGER] });
    const g = loadGas('d0-income-time', { SpreadsheetApp: { getActiveSpreadsheet: () => ss } });
    expect(g.runD0Summary({ triggerUid: '1' })).toEqual({ work: 0, ledger: 0, errors: 0 });
  });

  it('H1 に対応：シートを見出しとプルダウンつきで作り、2回目は何もしない', () => {
    const ss = createFakeSpreadsheet({});
    const app = createFakeSpreadsheetApp(ss);
    expect(gas.setupD0Sheets(ss, app)).toEqual(['作業記録', '収支', '設定']);
    const work = ss.sheets.get('作業記録');
    expect(work.values[0]).toEqual(WORK);
    expect(work.validations[0]).toMatchObject({ col: 3, rule: { list: ['提案', 'ヒアリング', '実装', 'テスト', '説明・納品', '修正', '学習'] } });
    expect(ss.sheets.get('収支').validations.map((v) => v.col)).toEqual([2, 3]);
    expect(gas.setupD0Sheets(ss, app)).toEqual([]);
  });
});
