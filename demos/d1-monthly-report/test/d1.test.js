import { describe, it, expect } from 'vitest';
import { loadGas } from '../../../test/helpers/load-gas.js';
import { createFakeSpreadsheet, createFakeSpreadsheetApp, createFakeDrive } from '../../../test/helpers/fakes.js';

const gas = loadGas('d1-monthly-report');
const plain = (v) => JSON.parse(JSON.stringify(v)); // vm の別 realm の配列・オブジェクトを、比べやすい形にする

const OFFICES = [
  { code: '001', name: '北事業所' },
  { code: '002', name: '南事業所' },
  { code: '003', name: '中央事業所' },
];
const CATEGORIES = ['利用料', '物品販売', 'その他'];
const ALIASES = {
  日付: ['日付', '実施日', '年月日'],
  区分: ['区分', '項目', 'サービス'],
  件数: ['件数', '回数', '利用件数'],
  金額: ['金額', '売上金額', '実績額'],
  備考: ['備考', 'メモ'],
};
const SETTINGS = { targetMonth: '2027-01', offices: OFFICES, categories: CATEGORIES, aliases: ALIASES };
const CTX = { fileName: 'test.csv', targetMonth: '2027-01', categories: CATEGORIES, aliases: ALIASES };
const HEADER = ['日付', '区分', '件数', '金額', '備考'];

describe('値の整形', () => {
  it('T1 正常：いろいろな日付の書き方が 2027/01/05 にそろう', () => {
    for (const v of ['2027/1/5', '2027-01-05', '2027-01-05 13:20', '2027年1月5日', '20270105', '２０２７/１/５', new Date(2027, 0, 5)]) {
      expect(gas.toDateString(v, '2027-01')).toBe('2027/01/05');
    }
  });

  it('T2 境界：年のない日付は対象月の年で補う', () => {
    expect(gas.toDateString('1月5日', '2027-01')).toBe('2027/01/05');
    expect(gas.toDateString('1/5', '2027-01')).toBe('2027/01/05');
  });

  it('T3 異常：実在しない日付・日付でない文字は null', () => {
    expect(gas.toDateString('2027/2/30', '2027-01')).toBeNull();
    expect(gas.toDateString('あした', '2027-01')).toBeNull();
    expect(gas.toDateString('', '2027-01')).toBeNull();
  });

  it('T4 正常：金額の ¥・円・カンマ・全角を数値にする', () => {
    for (const v of ['¥12,000', '12,000円', '１２，０００', '￥12000', 12000]) {
      expect(gas.toAmount(v)).toBe(12000);
    }
    expect(gas.toAmount('')).toBeNull();
    expect(gas.toAmount('多い')).toBeNaN();
  });

  it('T5 境界：件数は整数だけ（「12件」「１２」は可、1.5 は不可）', () => {
    expect(gas.toCount('１２')).toBe(12);
    expect(gas.toCount('12件')).toBe(12);
    expect(gas.toCount(3)).toBe(3);
    expect(gas.toCount('1.5')).toBeNaN();
    expect(gas.toCount('')).toBeNull();
  });

  it('T6 境界：全角スペース・前後の空白を消す', () => {
    expect(gas.normalizeText('　利用料 ')).toBe('利用料');
    expect(gas.normalizeText('ＡＢＣ　１２３')).toBe('ABC 123');
  });

  it('T7 境界：事業所コードの 1・001・数値の 1 を同じとみなす', () => {
    expect(gas.normalizeOfficeCode('1')).toBe('001');
    expect(gas.normalizeOfficeCode('001')).toBe('001');
    expect(gas.normalizeOfficeCode(1)).toBe('001');
    expect(gas.normalizeOfficeCode("'002")).toBe('002');
    expect(gas.normalizeOfficeCode('北')).toBe('');
  });
});

describe('ファイルの読み取り（parseReport）', () => {
  it('T8 正常：タイトル行・空白行の下にある見出しを見つける', () => {
    const r = gas.parseReport(
      [
        ['2027年1月分 月次実績報告 北事業所', '', '', '', ''],
        ['', '', '', '', ''],
        HEADER,
        ['2027/1/5', '利用料', '3', '¥9,000', ''],
      ],
      CTX,
    );
    expect(r.ok).toBe(true);
    expect(plain(r.entries)).toEqual([{ rowNo: 4, month: '2027-01', date: '2027/01/05', category: '利用料', count: 3, amount: 9000, note: '' }]);
  });

  it('T9 正常：見出しの別名・列の順番の違いに対応する', () => {
    const r = gas.parseReport(
      [
        ['実績額', '回数', 'サービス', '実施日'],
        ['9000', '3', '利用料', '2027/1/5'],
      ],
      CTX,
    );
    expect(r.entries[0]).toMatchObject({ date: '2027/01/05', category: '利用料', count: 3, amount: 9000 });
  });

  it('T10 境界：合計・小計・注意書き・空の行は黙って飛ばす', () => {
    const r = gas.parseReport(
      [
        HEADER,
        ['2027/1/5', '利用料', 3, 9000, ''],
        ['小計', '', 3, 9000, ''],
        ['', '', '', '', ''],
        ['合 計', '', 3, 9000, ''],
        ['※ 金額は税込みで書いてください', '', '', '', ''],
      ],
      CTX,
    );
    expect(r.errors).toEqual([]);
    expect(r.entries).toHaveLength(1);
  });

  it('T11 異常：おかしな行だけエラーにして、ほかは取り込む', () => {
    const r = gas.parseReport(
      [
        HEADER,
        ['あした', '利用料', 1, 1000, ''],
        ['2027/1/6', '調査', 1, 1000, ''],
        ['2027/1/7', '利用料', 1.5, 'たくさん', ''],
        ['2027/1/8', '物品販売', 2, 500, '見本'],
      ],
      CTX,
    );
    expect(plain(r.errors.map((e) => e.row))).toEqual([2, 3, 4]);
    expect(r.errors[0].message).toContain('日付');
    expect(r.errors[1].message).toContain('区分「調査」');
    expect(r.errors[2].message).toContain('件数');
    expect(r.errors[2].message).toContain('金額');
    expect(r.entries).toHaveLength(1);
    expect(r.entries[0]).toMatchObject({ category: '物品販売', note: '見本' });
  });

  it('T12 異常：見出しの行が見つからないファイルは ok=false', () => {
    const r = gas.parseReport([['a', 'b'], ['1', '2']], CTX);
    expect(r.ok).toBe(false);
    expect(r.message).toContain('見出し');
  });

  it('T12 異常：日付と金額はあるが、区分か件数の列がない', () => {
    const r = gas.parseReport([['日付', '金額'], ['2027/1/5', 100]], CTX);
    expect(r.ok).toBe(false);
    expect(r.message).toContain('区分・件数');
  });

  it('T14 境界：CSV の BOM・"" で囲んだカンマ・改行・"" を読める', () => {
    const rows = gas.parseCsvText('\uFEFF日付,金額,備考\r\n2027/1/5,"12,000","A ""B""\r\nC"\r\n');
    expect(plain(rows)).toEqual([
      ['日付', '金額', '備考'],
      ['2027/1/5', '12,000', 'A "B"\r\nC'],
    ]);
  });

  it('T14 境界：UTF-8 で文字化けしたら Shift_JIS で読み直す', () => {
    expect(gas.decodeCsvBlob({ getDataAsString: (c) => (c === 'UTF-8' ? '日付' : 'x') })).toBe('日付');
    expect(gas.decodeCsvBlob({ getDataAsString: (c) => (c === 'UTF-8' ? '\uFFFD\uFFFD' : '日付') })).toBe('日付');
  });
});

describe('事業所とファイルの選び方', () => {
  const report = (date, amount = 1000) => [HEADER, [date, '利用料', 1, amount, '']];

  it('T15 正常：ファイル名の事業所名・先頭のコードから事業所を決める', () => {
    expect(gas.identifyOffice('北事業所_2027年1月.csv', OFFICES).code).toBe('001');
    expect(gas.identifyOffice('001_1月分.xlsx', OFFICES).code).toBe('001');
    expect(gas.identifyOffice('2-1月分.csv', OFFICES).code).toBe('002');
    expect(gas.identifyOffice('【修正版】中央事業所 1月.csv', OFFICES).code).toBe('003');
  });

  it('T16 異常：事業所が分からないファイル名は null（「2027年1月」の数字をコードと取り違えない）', () => {
    expect(gas.identifyOffice('月次報告.csv', OFFICES)).toBeNull();
    expect(gas.identifyOffice('2027年1月_報告.csv', OFFICES)).toBeNull();
    const r = gas.selectReports([{ name: '月次報告.csv', updated: 1, rows: report('2027/1/5') }], SETTINGS);
    expect(r.errors[0]).toMatchObject({ file: '月次報告.csv' });
    expect(r.entries).toEqual([]);
  });

  it('T17 境界：同じ事業所のファイルが2つなら、新しいほうを使う', () => {
    const r = gas.selectReports(
      [
        { name: '北事業所_1月.csv', updated: new Date(2027, 1, 2), rows: report('2027/1/5', 1000) },
        { name: '北事業所_1月_修正版.csv', updated: new Date(2027, 1, 3), rows: report('2027/1/5', 1500) },
      ],
      SETTINGS,
    );
    expect(r.used['001']).toBe('北事業所_1月_修正版.csv');
    expect(plain(r.entries.map((e) => e.amount))).toEqual([1500]);
    expect(r.notices[0]).toMatchObject({ file: '北事業所_1月.csv' });
  });

  it('T18 境界：先月分のファイルは取り込まず、注意に書く', () => {
    const r = gas.selectReports([{ name: '南事業所_12月.csv', updated: 1, rows: report('2026/12/10') }], SETTINGS);
    expect(r.used['002']).toBeUndefined();
    expect(r.notices[0].message).toContain('2026-12');
  });

  it('T13 境界：対象月のファイルに混ざった先月の行は取り込まず、注意に書く', () => {
    const rows = [HEADER, ['2026/12/28', '利用料', 1, 100, ''], ['2027/1/5', '利用料', 1, 200, ''], ['2027/1/6', '利用料', 1, 300, '']];
    const r = gas.selectReports([{ name: '北事業所.csv', updated: 1, rows }], SETTINGS);
    expect(plain(r.entries.map((e) => e.amount))).toEqual([200, 300]);
    expect(r.notices[0]).toMatchObject({ row: 2 });
    expect(r.notices[0].message).toContain('2026/12/28');
  });

  it('T19 境界：CSV・Excel 以外のファイルは対象外', () => {
    expect(gas.fileKind('北事業所.csv', 'text/csv')).toBe('csv');
    expect(gas.fileKind('北事業所.CSV', 'application/vnd.ms-excel')).toBe('csv');
    expect(gas.fileKind('北事業所.xlsx', '')).toBe('xlsx');
    expect(gas.fileKind('北事業所.pdf', 'application/pdf')).toBeNull();
    expect(gas.fileKind('北事業所_1月', 'application/vnd.google-apps.spreadsheet')).toBe('gsheet');
  });

  it('T20 正常：ファイルのない事業所が未提出になる', () => {
    const r = gas.selectReports(
      [
        { name: '北事業所.csv', updated: 1, rows: report('2027/1/5') },
        { name: '003_1月.csv', updated: 1, rows: report('2027/1/5') },
      ],
      SETTINGS,
    );
    expect(plain(gas.findMissingOffices(OFFICES, r.used).map((o) => o.name))).toEqual(['南事業所']);
  });
});

describe('明細の入れ替えと集計', () => {
  const D = ['対象月', '事業所コード', '事業所名', '日付', '区分', '件数', '金額', '備考', '元のファイル名', '取込日時'];
  const entry = (month, code, office, date, category, count, amount) => ({ month, code, office, date, category, count, amount, note: '', file: 'f.csv' });

  it('T21 正常：同じ事業所・同じ月は入れ替え、ほかの月・事業所は残す', () => {
    const existing = [
      D,
      [new Date(2026, 11, 1), 1, '北事業所', new Date(2026, 11, 3), '利用料', 1, 800, '', 'old.csv', 'x'],
      ['2027-01', '001', '北事業所', '2027/01/05', '利用料', 1, 1000, '', 'old.csv', 'x'],
      ['2027-01', '002', '南事業所', '2027/01/05', '利用料', 1, 2000, '', 'old.csv', 'x'],
    ];
    const merged = gas.mergeDetail(existing, [entry('2027-01', '001', '北事業所', '2027/01/06', '利用料', 2, 1500)], { '001': 'f.csv' }, '2027-01', 'now');
    expect(plain(merged.slice(1).map((r) => [r[0], r[1], r[3], r[6]]))).toEqual([
      ['2026-12', '001', '2026/12/03', 800],
      ['2027-01', '001', '2027/01/06', 1500],
      ['2027-01', '002', '2027/01/05', 2000],
    ]);
    // 同じものをもう一度入れても増えない
    const again = gas.mergeDetail(merged, [entry('2027-01', '001', '北事業所', '2027/01/06', '利用料', 2, 1500)], { '001': 'f.csv' }, '2027-01', 'now');
    expect(again).toHaveLength(merged.length);
  });

  const detail = [
    D,
    ['2026-12', '001', '北事業所', '2026/12/03', '利用料', 4, 10000, '', '', ''],
    ['2026-12', '002', '南事業所', '2026/12/03', '利用料', 2, 10000, '', '', ''],
    ['2027-01', '001', '北事業所', '2027/01/05', '利用料', 3, 12000, '', '', ''],
    ['2027-01', '001', '北事業所', '2027/01/06', '物品販売', 1, 500, '', '', ''],
    ['2027-01', '002', '南事業所', '2027/01/05', 'その他', 2, 9500, '', '', ''],
  ];

  it('T22・T23 正常：月次集計は行＝月・列＝事業所、合計と前月比、下に件数', () => {
    expect(plain(gas.buildMonthlyRows(detail, OFFICES))).toEqual([
      ['【金額】', '', '', '', '', ''],
      ['月', '北事業所', '南事業所', '中央事業所', '合計', '前月比'],
      ['2026-12', 10000, 10000, 0, 20000, ''],
      ['2027-01', 12500, 9500, 0, 22000, '+10.0%'],
      ['', '', '', '', '', ''],
      ['【件数】', '', '', '', '', ''],
      ['月', '北事業所', '南事業所', '中央事業所', '合計', '前月比'],
      ['2026-12', 4, 2, 0, 6, ''],
      ['2027-01', 4, 2, 0, 6, '+0.0%'],
    ]);
  });

  it('T23 境界：前月の合計が0なら前月比は空欄', () => {
    const d = [D, ['2026-12', '001', '', '', '利用料', 0, 0, '', '', ''], ['2027-01', '001', '', '', '利用料', 1, 100, '', '', '']];
    expect(gas.buildMonthlyRows(d, OFFICES)[3][5]).toBe('');
  });

  it('T24 正常：区分別は対象月の 事業所 × 区分', () => {
    const rows = plain(gas.buildCategoryRows(detail, OFFICES, CATEGORIES, '2027-01'));
    expect(rows.slice(0, 5)).toEqual([
      ['【2027-01・金額】', '', '', '', ''],
      ['事業所', '利用料', '物品販売', 'その他', '合計'],
      ['北事業所', 12000, 500, 0, 12500],
      ['南事業所', 0, 0, 9500, 9500],
      ['中央事業所', 0, 0, 0, 0],
    ]);
    expect(rows[8]).toEqual(['北事業所', 3, 1, 0, 4]);
  });

  it('T25 正常：問題がなければ「問題はありません」', () => {
    expect(plain(gas.buildCheckRows([], [], []))).toEqual([
      ['種類', 'ファイル', '行', '内容'],
      ['', '', '', '問題はありません'],
    ]);
    const rows = plain(gas.buildCheckRows([OFFICES[1]], [{ file: 'a.csv', row: 3, message: 'x' }], [{ file: 'b.csv', row: '', message: 'y' }]));
    expect(rows.map((r) => r[0])).toEqual(['種類', '未提出', 'エラー', '注意']);
  });
});

describe('設定（parseSettings）', () => {
  const sheet = (folder, month) => [
    ['項目', '値', '', '事業所コード', '事業所名', '', '区分', '', '標準の見出し', '別名（「、」区切り）'],
    ['フォルダのURL', folder, '', 1, '北事業所', '', '利用料', '', '金額', '売上、実績金額'],
    ['対象月', month, '', '002', '南事業所', '', '物品販売', '', '', ''],
  ];

  it('正常：事業所・区分・別名を読む', () => {
    const s = gas.parseSettings(sheet('https://drive.google.com/drive/folders/abcDEF123456', '2027-01'));
    expect(s.problems).toEqual([]);
    expect(plain(s.offices)).toEqual([{ code: '001', name: '北事業所' }, { code: '002', name: '南事業所' }]);
    expect(plain(s.categories)).toEqual(['利用料', '物品販売']);
    expect(s.aliases['金額']).toContain('実績金額');
    expect(gas.extractFolderId(s.folderUrl)).toBe('abcDEF123456');
  });

  it('T27 異常：対象月が空・「1月」なら問題として返す', () => {
    expect(gas.parseSettings(sheet('x', '')).problems.join()).toContain('対象月');
    expect(gas.parseSettings(sheet('x', '1月')).problems.join()).toContain('2027-01 の形');
  });

  it('T28 境界：対象月が日付のセルでも 2027-01 として読む', () => {
    expect(gas.parseSettings(sheet('x', new Date(2027, 0, 1))).targetMonth).toBe('2027-01');
    expect(gas.toTargetMonth("'2027-01")).toBe('2027-01');
    expect(gas.toTargetMonth('2027年1月')).toBe('2027-01');
  });
});

describe('取り込みの流れ（runD1Import）', () => {
  const settingsRows = (folder = 'https://drive.google.com/drive/folders/FOLDER123456', month = '2027-01') => [
    ['項目', '値', '', '事業所コード', '事業所名', '', '区分', '', '標準の見出し', '別名（「、」区切り）'],
    ['フォルダのURL', folder, '', '001', '北事業所', '', '利用料', '', '', ''],
    ['対象月', month, '', '002', '南事業所', '', '物品販売', '', '', ''],
    ['', '', '', '003', '中央事業所', '', 'その他', '', '', ''],
  ];
  const files = () => [
    {
      name: '北事業所_2027年1月.csv',
      text: '2027年1月分 月次実績報告 北事業所\n\n日付,区分,件数,金額,備考\n2027/1/5,利用料,3,"¥12,000",\n2027/1/6,物品販売,1,500円,\n合計,,4,"12,500",\n',
    },
    // Shift_JIS の CSV：UTF-8 で読むと文字化けする
    { name: '002_1月分.csv', text: '\uFFFD\uFFFD', sjis: '実施日,サービス,回数,実績額\n1月5日,その他,2,9500\n1月6日,調査,1,100\n' },
    { name: '中央事業所_12月.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', sheet: [HEADER, [new Date(2026, 11, 3), '利用料', 1, 100, '']] },
    { name: '議事録.pdf', mimeType: 'application/pdf' },
  ];
  const setup = (folderFiles = files(), settings = settingsRows()) => {
    const ss = createFakeSpreadsheet({ 設定: settings });
    const drive = createFakeDrive({ FOLDER123456: folderFiles });
    const services = {
      SpreadsheetApp: { getActiveSpreadsheet: () => ss, openById: drive.openById },
      DriveApp: drive.DriveApp,
      Drive: drive.Drive,
      now: () => new Date(2027, 1, 3, 9, 0),
    };
    return { ss, drive, services };
  };

  it('H2 に対応：CSV（UTF-8・Shift_JIS）と Excel を読み、明細・集計・確認・ログを書く', () => {
    const { ss, drive, services } = setup();
    const r = gas.runD1Import(ss, services);
    expect(plain(r)).toEqual({ files: 3, offices: 2, rows: 3, missing: 1, errors: 1, notices: 1 });

    const detail = ss.sheets.get('明細').values;
    expect(plain(detail.slice(1).map((row) => [row[1], row[3], row[4], row[6]]))).toEqual([
      ['001', '2027/01/05', '利用料', 12000],
      ['001', '2027/01/06', '物品販売', 500],
      ['002', '2027/01/05', 'その他', 9500],
    ]);
    expect(ss.sheets.get('明細').formats.map((f) => f.col)).toEqual([1, 2]);

    const check = plain(ss.sheets.get('確認').values);
    expect(check.map((row) => row[0])).toEqual(['種類', '未提出', 'エラー', '注意']);
    expect(check[1][3]).toContain('中央事業所');
    expect(check[2].slice(0, 3)).toEqual(['エラー', '002_1月分.csv', 3]);
    expect(check[3][3]).toContain('2026-12');

    expect(ss.sheets.get('月次集計').values[2]).toEqual(['2027-01', 12500, 9500, 0, 22000, '']);
    expect(ss.sheets.get('取込ログ').values).toHaveLength(2);
    // Excel を変換した一時ファイルは削除する
    expect(drive.trashed).toHaveLength(1);
  });

  it('H4・T26 に対応：もう一度押しても明細は増えず、ログだけ1行増える', () => {
    const { ss, services } = setup();
    gas.runD1Import(ss, services);
    const first = plain(ss.sheets.get('明細').values);
    gas.runD1Import(ss, services);
    expect(plain(ss.sheets.get('明細').values)).toEqual(first);
    expect(ss.sheets.get('取込ログ').values).toHaveLength(3);
  });

  it('T27 異常：対象月がおかしければ、何も書かずに止まる', () => {
    const { ss, services } = setup(files(), settingsRows(undefined, '1月'));
    expect(() => gas.runD1Import(ss, services)).toThrow('対象月');
    expect(ss.sheets.has('明細')).toBe(false);
  });

  it('T29 異常：フォルダが空・開けなければ、何も書かずに止まる', () => {
    const a = setup(files(), settingsRows(''));
    expect(() => gas.runD1Import(a.ss, a.services)).toThrow('フォルダのURL');
    const b = setup(files(), settingsRows('https://drive.google.com/drive/folders/NOSUCHFOLDER1'));
    expect(() => gas.runD1Import(b.ss, b.services)).toThrow('開けません');
    expect(b.ss.sheets.has('明細')).toBe(false);
  });

  it('Drive API を追加していなければ、Excel は「確認」に手順を出し、CSV は取り込む', () => {
    const { ss, services } = setup();
    const r = gas.runD1Import(ss, { ...services, Drive: null });
    expect(r.offices).toBe(2);
    expect(plain(ss.sheets.get('確認').values).some((row) => String(row[3]).includes('Drive API'))).toBe(true);
  });

  it('Drive がアップロード時にスプレッドシートへ変換したファイルも読む', () => {
    const { ss, services } = setup([
      { name: '中央事業所_2027年1月', mimeType: 'application/vnd.google-apps.spreadsheet', sheet: [HEADER, ['2027/1/7', '利用料', 5, 15000, '']] },
    ]);
    const r = gas.runD1Import(ss, services);
    expect(r.offices).toBe(1);
    expect(ss.sheets.get('明細').values[1][2]).toBe('中央事業所');
  });

  it('「設定」シートがなければ、準備を案内して止まる', () => {
    const ss = createFakeSpreadsheet({});
    expect(() => gas.runD1Import(ss, { SpreadsheetApp: { getActiveSpreadsheet: () => ss } })).toThrow('シートを準備する');
  });

  it('T30 正常：「シートを準備する」は1回だけ作る', () => {
    const ss = createFakeSpreadsheet({});
    const app = createFakeSpreadsheetApp(ss);
    expect(gas.setupD1Sheets(ss, app)).toBe(true);
    const s = gas.parseSettings(ss.sheets.get('設定').values);
    expect(plain(s.offices.map((o) => o.code))).toEqual(['001', '002', '003']);
    expect(s.targetMonth).toBe('2027-01');
    expect(gas.setupD1Sheets(ss, app)).toBe(false);
  });
});
