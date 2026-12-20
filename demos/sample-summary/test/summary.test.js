import { describe, it, expect } from 'vitest';
import { loadGas } from '../../../test/helpers/load-gas.js';
import { createFakeSpreadsheet } from '../../../test/helpers/fakes.js';

const HEADER = ['日付', 'カテゴリ', '金額'];

describe('buildSummaryRows（純粋な関数）', () => {
  const gas = loadGas('sample-summary');

  it('正常：カテゴリごとに合計し、名前の順に並べる', () => {
    const rows = gas.buildSummaryRows([HEADER, ['2027-01-01', '食費', 1200], ['2027-01-02', '交通', 300], ['2027-01-03', '食費', 800]]);
    expect(rows).toEqual([['カテゴリ', '合計'], ['交通', 300], ['食費', 2000]]);
  });

  it('正常：「1,200円」のような文字列の金額も数える', () => {
    expect(gas.buildSummaryRows([HEADER, ['', '食費', '1,200円']])).toEqual([['カテゴリ', '合計'], ['食費', 1200]]);
  });

  it('境界：見出しだけなら見出し行だけを返す', () => {
    expect(gas.buildSummaryRows([HEADER])).toEqual([['カテゴリ', '合計']]);
  });

  it('境界：空行は飛ばす', () => {
    expect(gas.buildSummaryRows([HEADER, ['', '', ''], ['', '交通', 0]])).toEqual([['カテゴリ', '合計'], ['交通', 0]]);
  });

  it('異常：金額が数値でなければ行番号つきで止める', () => {
    expect(() => gas.buildSummaryRows([HEADER, ['', '食費', 'abc']])).toThrow('2行目');
  });

  it('異常：入力が空なら止める', () => {
    expect(() => gas.buildSummaryRows([])).toThrow('入力が空です');
  });
});

describe('runSummary（偽物のスプレッドシートで）', () => {
  it('「集計」シートを作って結果を書き込む', () => {
    const ss = createFakeSpreadsheet({ 入力: [HEADER, ['', '食費', 100], ['', '食費', 50]] });
    const gas = loadGas('sample-summary');
    const count = gas.runSummary(ss);
    expect(count).toBe(1);
    expect(ss.getSheetByName('集計').values).toEqual([['カテゴリ', '合計'], ['食費', 150]]);
  });

  it('既存の「集計」シートは消してから書き込む', () => {
    const ss = createFakeSpreadsheet({ 入力: [HEADER, ['', '交通', 10]], 集計: [['古い', 'データ'], ['x', 1]] });
    loadGas('sample-summary').runSummary(ss);
    const out = ss.getSheetByName('集計');
    expect(out.cleared).toBe(1);
    expect(out.values).toEqual([['カテゴリ', '合計'], ['交通', 10]]);
  });

  it('「入力」シートがなければ止める', () => {
    expect(() => loadGas('sample-summary').runSummary(createFakeSpreadsheet({}))).toThrow('「入力」シートがありません');
  });

  it('引数がなければ SpreadsheetApp から取得する', () => {
    const ss = createFakeSpreadsheet({ 入力: [HEADER, ['', '食費', 1]] });
    const gas = loadGas('sample-summary', { SpreadsheetApp: { getActiveSpreadsheet: () => ss } });
    expect(gas.runSummary()).toBe(1);
  });
});
