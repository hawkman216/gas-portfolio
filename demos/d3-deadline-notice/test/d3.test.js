import { describe, it, expect } from 'vitest';
import { loadGas } from '../../../test/helpers/load-gas.js';

const gas = loadGas('d3-deadline-notice');
const plain = (v) => JSON.parse(JSON.stringify(v)); // vm の別 realm の配列・オブジェクトを、比べやすい形にする

// 例の「今日」は 2027/03/01（月）
const TODAY = new Date(2027, 2, 1);
const NOW = new Date(2027, 2, 1, 8, 15);
const d = (y, m, day) => new Date(y, m - 1, day);
const after = (days) => new Date(2027, 2, 1 + days);

/* ---------- このデモ用の偽物（書いた位置どおりに値が入るシート・メール・ロック・トリガー） ---------- */

function makeSheet(name, values = []) {
  const s = {
    name,
    values: values.map((r) => [...r]),
    appended: [],
    validations: [],
    formats: [],
    getName: () => name,
    getDataRange: () => ({ getValues: () => (s.values.length ? s.values.map((r) => [...r]) : [['']]) }),
    clearContents: () => {
      s.values = [];
      return s;
    },
    appendRow: (row) => {
      s.values.push([...row]);
      s.appended.push([...row]);
    },
    getRange: (row, col, numRows, numCols) => {
      if (typeof row === 'string') return { a1: `${name}!${row}` };
      return {
        setValues: (v) => {
          if (v.length !== numRows || v.some((r) => r.length !== numCols)) throw new Error('範囲の大きさが合いません');
          for (let i = 0; i < numRows; i++) {
            while (s.values.length < row + i) s.values.push([]);
            const r = s.values[row - 1 + i];
            for (let j = 0; j < numCols; j++) {
              while (r.length < col - 1 + j) r.push('');
              r[col - 1 + j] = v[i][j];
            }
          }
        },
        setDataValidation: (rule) => s.validations.push({ row, col, numRows, numCols, rule }),
        setNumberFormat: (format) => s.formats.push({ row, col, numRows, numCols, format }),
      };
    },
  };
  return s;
}

function makeSpreadsheet(sheets = {}) {
  const map = new Map(Object.entries(sheets).map(([n, v]) => [n, makeSheet(n, v)]));
  return {
    sheets: map,
    getUrl: () => 'https://docs.google.com/spreadsheets/d/dummy/edit',
    getSheetByName: (n) => map.get(n) || null,
    insertSheet: (n) => {
      const s = makeSheet(n);
      map.set(n, s);
      return s;
    },
  };
}

function makeServices({ quota = 100, failTo = [], lock = true, myEmail = 'me@example.com' } = {}) {
  const sent = [];
  const services = {
    sent,
    released: 0,
    MailApp: {
      getRemainingDailyQuota: () => quota - sent.length,
      sendEmail: (m) => {
        if (failTo.includes(m.to)) throw new Error('送信できません');
        sent.push(m);
      },
    },
    LockService: {
      getScriptLock: () => ({
        tryLock: () => lock,
        releaseLock: () => {
          services.released += 1;
        },
      }),
    },
    Session: { getEffectiveUser: () => ({ getEmail: () => myEmail }) },
  };
  return services;
}

const SETTINGS = [
  ['項目', '値', '', '種類', '何日前から'],
  ['まとめ役のメールアドレス', 'soumu@example.com', '', '免許・資格', 60],
  ['送信モード', '本番', '', '契約・保険', 60],
  ['土日も送る', 'いいえ', '', '点検・車検', 30],
  ['期限切れを知らせ直す間隔', 7, '', '', ''],
];
const STAFF = [
  ['名前', 'メールアドレス'],
  ['佐藤', 'sato@example.com'],
  ['鈴木', 'suzuki@example.com'],
];
const HEADER = ['項目', '種類', '期限', '担当者', '状態', '次の期限', 'メモ', '最後の通知'];

function book(items, { settings = SETTINGS, staff = STAFF } = {}) {
  return makeSpreadsheet({ 設定: settings, 担当者: staff, 期限一覧: [HEADER, ...items] });
}
const settingsWith = (key, value) => SETTINGS.map((r) => (r[0] === key ? [r[0], value, ...r.slice(2)] : r));
const settingsObj = () => gas.readSettings(SETTINGS);
const staffObj = () => gas.readStaff(STAFF);
const item = (over = {}) => ({
  rowNo: 2, name: '普通自動車免許（佐藤）', kind: '免許・資格', deadlineRaw: after(30), deadline: after(30),
  person: '佐藤', status: '未対応', nextRaw: '', next: null, memo: '', last: null, ...over,
});
const stage = (over, lead = 60) => gas.decideStage(item(over), TODAY, lead, 7);
const last = (s, date, count = 1) => gas.parseLastNotice(gas.formatLastNotice(s, date, count));

/* ---------- 値の確認 ---------- */

describe('値の確認', () => {
  it('T1 期限は日付のセル・2027/3/31・2027-03-31 のどれでも読める', () => {
    for (const v of [d(2027, 3, 31), '2027/3/31', '2027-03-31', '２０２７/３/３１']) {
      expect(gas.formatDate(gas.parseDate(v))).toBe('2027/03/31');
    }
  });

  it('T2 期限が空・3月末・2027/02/30 は日付ではない', () => {
    for (const v of ['', '3月末', '2027/02/30', '2027/3/31 頃']) expect(gas.parseDate(v)).toBeNull();
    const bad = gas.validateItem(gas.readItem(['免許', '免許・資格', '3月末', '佐藤', '', '', '', ''], gas.headerIndex(HEADER), 2), settingsObj(), staffObj());
    expect(bad.join()).toContain('期限が日付ではありません');
  });

  it('T3 項目が空ならエラー', () => {
    expect(gas.validateItem(item({ name: '' }), settingsObj(), staffObj()).join()).toContain('項目が空です');
  });

  it('T4 種類が設定の一覧にないならエラー', () => {
    expect(gas.validateItem(item({ kind: 'その他' }), settingsObj(), staffObj()).join()).toContain('種類「その他」');
  });

  it('T5 担当者がいない・メールの形が正しくないならエラー', () => {
    expect(gas.validateItem(item({ person: '田中' }), settingsObj(), staffObj()).join()).toContain('担当者シートにいません');
    const staff = gas.readStaff([...STAFF, ['田中', 'tanaka@']]);
    expect(gas.validateItem(item({ person: '田中' }), settingsObj(), staff).join()).toContain('メールアドレスの形');
  });

  it('T6 状態が空なら未対応とみなす', () => {
    const it2 = gas.readItem(['免許', '免許・資格', d(2027, 3, 31), '佐藤', '', '', '', ''], gas.headerIndex(HEADER), 2);
    expect(it2.status).toBe('未対応');
    expect(gas.validateItem(it2, settingsObj(), staffObj())).toHaveLength(0);
  });

  it('T7 状態が一覧にないならエラー', () => {
    expect(gas.validateItem(item({ status: '済' }), settingsObj(), staffObj()).join()).toContain('状態「済」');
  });

  it('T8 途中の空行は飛ばす（エラーにしない）', () => {
    const rows = [HEADER, ['', '', '', '', '', '', '', ''], ['免許', '免許・資格', after(5), '佐藤', '', '', '', '']];
    const plan = gas.planNotices(rows, gas.headerIndex(HEADER), settingsObj(), staffObj(), TODAY);
    expect(plan.errors).toHaveLength(0);
    expect(plan.notices).toHaveLength(1);
  });

  it('次の期限が日付でないならエラー', () => {
    expect(gas.validateItem(item({ nextRaw: '3年後', next: null }), settingsObj(), staffObj()).join()).toContain('次の期限が日付ではありません');
  });
});

/* ---------- 段階の決め方 ---------- */

describe('段階の決め方（免許・資格＝60日前から）', () => {
  it('T9 61日後は知らせない', () => {
    expect(stage({ deadline: after(61) })).toBeNull();
  });
  it('T10 60日後は「もうすぐ」', () => {
    expect(stage({ deadline: after(60) })).toBe('もうすぐ');
  });
  it('T11 8日後・最後の通知が「もうすぐ」なら知らせない', () => {
    expect(stage({ deadline: after(8), last: last('もうすぐ', d(2027, 1, 8)) })).toBeNull();
  });
  it('T12 7日後・最後の通知が「もうすぐ」なら「7日前」', () => {
    expect(stage({ deadline: after(7), last: last('もうすぐ', d(2027, 1, 8)) })).toBe('7日前');
  });
  it('T13 今日が期限なら「当日」', () => {
    expect(stage({ deadline: TODAY, last: last('7日前', d(2027, 2, 22)) })).toBe('当日');
  });
  it('T14 昨日が期限なら「期限切れ」', () => {
    expect(stage({ deadline: after(-1), last: last('当日', after(-1)) })).toBe('期限切れ');
  });
  it('T15 期限切れ・最後の通知が6日前の「期限切れ」なら知らせない', () => {
    expect(stage({ deadline: after(-10), last: last('期限切れ', after(-6)) })).toBeNull();
  });
  it('T16 期限切れ・最後の通知が7日前の「期限切れ」ならもう一度', () => {
    expect(stage({ deadline: after(-10), last: last('期限切れ', after(-7)) })).toBe('期限切れ');
  });
  it('T17 5日後・一度も知らせていない（チェックが飛んだ）なら「7日前」だけ', () => {
    expect(stage({ deadline: after(5), last: null })).toBe('7日前');
  });
  it('T18 手続き中・5日後は知らせない', () => {
    expect(stage({ deadline: after(5), status: '手続き中' })).toBeNull();
    expect(stage({ deadline: TODAY, status: '手続き中' })).toBeNull();
  });
  it('T19 手続き中・昨日が期限なら「期限切れ」', () => {
    expect(stage({ deadline: after(-1), status: '手続き中' })).toBe('期限切れ');
  });
  it('T20 完了・次の期限が空なら、期限切れでも知らせない', () => {
    expect(stage({ deadline: after(-5), status: '完了' })).toBeNull();
    const rows = [HEADER, ['解約した契約', '契約・保険', after(-5), '佐藤', '完了', '', '', '']];
    const plan = gas.planNotices(rows, gas.headerIndex(HEADER), settingsObj(), staffObj(), TODAY);
    expect(plan.notices).toHaveLength(0);
    expect(plan.rollovers).toHaveLength(0);
    expect(plan.errors).toHaveLength(0);
  });
  it('T21 点検・車検（30日）で45日後は知らせない', () => {
    const rows = [HEADER, ['車検', '点検・車検', after(45), '鈴木', '', '', '', ''], ['車検2', '点検・車検', after(30), '鈴木', '', '', '', '']];
    const plan = gas.planNotices(rows, gas.headerIndex(HEADER), settingsObj(), staffObj(), TODAY);
    expect(plan.notices.map((n) => n.item.name)).toEqual(['車検2']);
  });
  it('最後の通知の欄は「7日前 2027/03/01（2回目）」の形で書いて読める', () => {
    expect(gas.formatLastNotice('7日前', TODAY, 2)).toBe('7日前 2027/03/01（2回目）');
    const p = gas.parseLastNotice('7日前 2027/03/01（2回目）');
    expect(p.stage).toBe('7日前');
    expect(p.count).toBe(2);
    expect(gas.parseLastNotice('適当なメモ')).toBeNull();
  });
});

/* ---------- まとめ方とメール ---------- */

const SAMPLE = [
  ['車検', '点検・車検', after(-1), '佐藤', '', '', '', ''],
  ['免許', '免許・資格', after(5), '佐藤', '', '', '講習 3/3 予約済み', ''],
  ['保険', '契約・保険', after(40), '佐藤', '', '', '', ''],
  ['点検', '点検・車検', after(20), '鈴木', '', '', '', ''],
];

describe('まとめ方とメール', () => {
  it('T22 担当者ごとに1通。本文は期限切れ → 7日以内 → もうすぐ の順', () => {
    const ss = book(SAMPLE);
    const sv = makeServices();
    const r = gas.runD3Check(ss, sv, NOW);
    const toSato = sv.sent.filter((m) => m.to === 'sato@example.com');
    const toSuzuki = sv.sent.filter((m) => m.to === 'suzuki@example.com');
    expect(toSato).toHaveLength(1);
    expect(toSuzuki).toHaveLength(1);
    const body = toSato[0].body;
    expect(body.indexOf('■ 期限切れ')).toBeLessThan(body.indexOf('■ 7日以内'));
    expect(body.indexOf('■ 7日以内')).toBeLessThan(body.indexOf('■ もうすぐ'));
    expect(body).toContain('1日過ぎています');
    expect(body).toContain('あと5日');
    expect(body).toContain('メモ：講習 3/3 予約済み');
    expect(body).toContain('https://docs.google.com/spreadsheets/d/dummy/edit');
    expect(r.message).toContain('3通送りました');
  });

  it('T23 件名は0件の区分を書かない', () => {
    const ss = book(SAMPLE);
    const sv = makeServices();
    gas.runD3Check(ss, sv, NOW);
    expect(sv.sent.find((m) => m.to === 'sato@example.com').subject).toBe('【期限のお知らせ】期限切れ1件・7日以内1件・もうすぐ1件');
    expect(sv.sent.find((m) => m.to === 'suzuki@example.com').subject).toBe('【期限のお知らせ】もうすぐ1件');
  });

  it('当日は「7日以内」にまとめ、「今日が期限です」と書く', () => {
    const ss = book([['ドメイン', '契約・保険', TODAY, '佐藤', '', '', '', '']]);
    const sv = makeServices();
    gas.runD3Check(ss, sv, NOW);
    const m = sv.sent.find((x) => x.to === 'sato@example.com');
    expect(m.subject).toBe('【期限のお知らせ】7日以内1件');
    expect(m.body).toContain('今日が期限です');
  });

  it('T24 知らせる項目がなければ、だれにも送らない', () => {
    const ss = book([['保険', '契約・保険', after(100), '佐藤', '', '', '', '']]);
    const sv = makeServices();
    const r = gas.runD3Check(ss, sv, NOW);
    expect(sv.sent).toHaveLength(0);
    expect(r.message).toContain('今日知らせるものはありません');
    expect(ss.getSheetByName('確認').values[1][3]).toBe('問題はありません');
  });

  it('T25 まとめ役に1通。担当者ごとの件数と、期限切れの全件（今日知らせないものも）が入る', () => {
    const items = [...SAMPLE, ['古い車検', '点検・車検', after(-20), '鈴木', '手続き中', '', '', `期限切れ ${gas.formatDate(after(-3))}（2回目）`]];
    const ss = book(items);
    const sv = makeServices();
    gas.runD3Check(ss, sv, NOW);
    const m = sv.sent.filter((x) => x.to === 'soumu@example.com');
    expect(m).toHaveLength(1);
    expect(m[0].subject).toBe('【期限のまとめ】本日のお知らせ4件（期限切れ2件）');
    expect(m[0].body).toContain('・佐藤：期限切れ1件・7日以内1件・もうすぐ1件');
    expect(m[0].body).toContain('・鈴木：もうすぐ1件');
    expect(m[0].body).toContain('古い車検（担当：鈴木）');
    expect(m[0].body).toContain('20日過ぎています［手続き中］');
    expect(m[0].body.indexOf('古い車検')).toBeLessThan(m[0].body.indexOf('・車検（担当：佐藤）'));
  });

  it('確認が必要な行があれば、まとめ役のメールにも件数を出す', () => {
    const ss = book([...SAMPLE, ['', '免許・資格', after(3), '佐藤', '', '', '', '']]);
    const sv = makeServices();
    gas.runD3Check(ss, sv, NOW);
    expect(sv.sent.find((x) => x.to === 'soumu@example.com').body).toContain('確認が必要な行が1件');
  });

  it('T26 テストモードでは送り先はすべて自分、件名に [テスト]、本文の頭に本来の送り先', () => {
    const ss = book(SAMPLE, { settings: settingsWith('送信モード', 'テスト') });
    const sv = makeServices();
    gas.runD3Check(ss, sv, NOW);
    expect(sv.sent).toHaveLength(3);
    for (const m of sv.sent) {
      expect(m.to).toBe('me@example.com');
      expect(m.subject.startsWith('[テスト] ')).toBe(true);
    }
    expect(sv.sent[0].body.startsWith('（テストモード：本来の送り先は sato@example.com）')).toBe(true);
    expect(sv.sent[2].body).toContain('本来の送り先は soumu@example.com');
  });

  it('T27 送ったら「最後の通知」を書き、「通知ログ」に1通1行', () => {
    const ss = book(SAMPLE);
    gas.runD3Check(ss, makeServices(), NOW);
    const list = ss.getSheetByName('期限一覧').values;
    expect(list[1][7]).toBe('期限切れ 2027/03/01（1回目・期限 2027/02/28）');
    expect(list[2][7]).toBe('7日前 2027/03/01（1回目・期限 2027/03/06）');
    expect(list[3][7]).toBe('もうすぐ 2027/03/01（1回目・期限 2027/04/10）');
    const log = ss.getSheetByName('通知ログ').values;
    expect(log[0]).toEqual(['日時', '送り先', '内容', '件数', '項目', '結果']);
    expect(log).toHaveLength(4); // 見出し＋佐藤・鈴木・まとめ役
    expect(log[1][1]).toBe('佐藤（sato@example.com）');
    expect(log[1][3]).toBe('期限切れ1件・7日以内1件・もうすぐ1件');
    expect(log[1][4]).toBe('車検、免許、保険');
    expect(log[1][5]).toBe('送信');
  });

  it('回数は前の通知から数え続ける', () => {
    const ss = book([['免許', '免許・資格', after(5), '佐藤', '', '', '', 'もうすぐ 2027/01/10（1回目・期限 2027/03/06）']]);
    gas.runD3Check(ss, makeServices(), NOW);
    expect(ss.getSheetByName('期限一覧').values[1][7]).toBe('7日前 2027/03/01（2回目・期限 2027/03/06）');
  });

  it('T28 同じ日に2回チェックしても、2回目は何も送らない', () => {
    const ss = book(SAMPLE);
    const sv = makeServices();
    gas.runD3Check(ss, sv, NOW);
    const first = sv.sent.length;
    const r = gas.runD3Check(ss, sv, new Date(2027, 2, 1, 15, 0));
    expect(sv.sent.length).toBe(first);
    expect(r.message).toContain('今日知らせるものはありません');
  });

  it('T29 佐藤あての送信に失敗しても、鈴木には送る。佐藤の「最後の通知」は変えず、ログに失敗', () => {
    const ss = book(SAMPLE);
    const sv = makeServices({ failTo: ['sato@example.com'] });
    const r = gas.runD3Check(ss, sv, NOW);
    expect(sv.sent.map((m) => m.to)).toEqual(['suzuki@example.com', 'soumu@example.com']);
    const list = ss.getSheetByName('期限一覧').values;
    expect([list[1][7], list[2][7], list[3][7]]).toEqual(['', '', '']); // 佐藤の3行とも書かない
    expect(list[4][7]).toBe('もうすぐ 2027/03/01（1回目・期限 2027/03/21）');
    const log = ss.getSheetByName('通知ログ').values;
    expect(log[1][5]).toContain('失敗');
    expect(sv.sent[1].body).toContain('送信に失敗。次のチェックで送り直します');
    expect(r.message).toContain('送信失敗1人');
    expect(ss.getSheetByName('確認').values.some((row) => String(row[3]).includes('佐藤 さんへの送信に失敗'))).toBe(true);
    // 次のチェックで送り直す
    const sv2 = makeServices();
    gas.runD3Check(ss, sv2, new Date(2027, 2, 1, 9, 0));
    expect(sv2.sent.map((m) => m.to)).toEqual(['sato@example.com', 'soumu@example.com']);
  });
});

describe('レビューで足したケース', () => {
  it('T40 期限を書き換えたら（延長）、前の期限の通知はなかったことにして、新しい期限の段階を知らせる', () => {
    // 前の期限 2027/02/20 で「期限切れ」まで知らせたあと、期限を 2027/03/05 に延ばした
    const ss = book([['免許', '免許・資格', after(4), '佐藤', '', '', '', '期限切れ 2027/02/25（3回目・期限 2027/02/20）']]);
    const sv = makeServices();
    gas.runD3Check(ss, sv, NOW);
    expect(sv.sent.find((m) => m.to === 'sato@example.com').subject).toBe('【期限のお知らせ】7日以内1件');
    expect(ss.getSheetByName('期限一覧').values[1][7]).toBe('7日前 2027/03/01（1回目・期限 2027/03/05）');
  });

  it('期限の入っていない古い形の「最後の通知」も読める', () => {
    expect(stage({ deadline: after(8), last: gas.parseLastNotice('もうすぐ 2027/01/08（1回目）') })).toBeNull();
  });

  it('T41 「何日前から」が7日未満（3日）の種類は、その日数まで知らせない', () => {
    expect(stage({ deadline: after(5) }, 3)).toBeNull();
    expect(stage({ deadline: after(3) }, 3)).toBe('7日前');
    expect(stage({ deadline: TODAY, last: last('7日前', after(-3)) }, 3)).toBe('当日');
  });

  it('T42 送れたあとにシートへの書き込みで例外が出ても、「送信失敗」にしない', () => {
    const ss = book([['免許', '免許・資格', after(5), '佐藤', '', '', '', '']]);
    const sv = makeServices();
    const list = ss.getSheetByName('期限一覧');
    const orig = list.getRange;
    list.getRange = () => ({ setValues: () => { throw new Error('書き込めません'); } });
    expect(() => gas.runD3Check(ss, sv, NOW)).toThrow('書き込めません');
    list.getRange = orig;
    expect(sv.sent).toHaveLength(1); // 担当者には送れている。失敗として送り直すログは残らない
    expect((ss.getSheetByName('通知ログ').values.slice(1)).some((r) => String(r[5]).startsWith('失敗'))).toBe(false);
    expect(sv.released).toBe(1);
  });

  it('T43 全員への送信が失敗したら「今日知らせるものはありません」とは言わない', () => {
    const ss = book(SAMPLE);
    const sv = makeServices({ failTo: ['sato@example.com', 'suzuki@example.com', 'soumu@example.com'] });
    const r = gas.runD3Check(ss, sv, NOW);
    expect(r.message).toContain('0通送りました');
    expect(r.message).toContain('送信失敗2人');
    expect(r.message).not.toContain('今日知らせるものはありません');
  });

  it('T44 担当者がいない行は、実行全体でも知らせずに「確認」に出す', () => {
    const ss = book([['免許', '免許・資格', after(5), '田中', '', '', '', ''], ...SAMPLE]);
    const sv = makeServices();
    const r = gas.runD3Check(ss, sv, NOW);
    expect(sv.sent.some((m) => m.body.includes('・免許（免許・資格）') && m.body.includes('田中'))).toBe(false);
    expect(ss.getSheetByName('確認').values[1]).toEqual(['エラー', 2, '免許', '担当者「田中」が担当者シートにいません']);
    expect(r.message).toContain('確認が必要な行1件');
  });

  it('T45 テストモードのログには、本来の送り先とテストの送り先の両方を書く', () => {
    const ss = book(SAMPLE, { settings: settingsWith('送信モード', 'テスト') });
    gas.runD3Check(ss, makeServices(), NOW);
    const log = ss.getSheetByName('通知ログ').values;
    expect(log[1][1]).toBe('佐藤（sato@example.com → テストで me@example.com）');
    expect(log[3][1]).toBe('まとめ役（soumu@example.com → テストで me@example.com）');
  });
});

/* ---------- 完了と次の周期 ---------- */

describe('完了と次の周期', () => {
  it('T30 完了＋次の期限で切り替え、「履歴」に1行', () => {
    const ss = book([['免許', '免許・資格', after(5), '佐藤', '完了', d(2030, 3, 31), 'メモ', '7日前 2027/02/25（2回目）']]);
    const r = gas.runD3Check(ss, makeServices(), NOW);
    const row = ss.getSheetByName('期限一覧').values[1];
    expect(gas.formatDate(row[2])).toBe('2030/03/31');
    expect(row[4]).toBe('未対応');
    expect(row[5]).toBe('');
    expect(row[6]).toBe('メモ');
    expect(row[7]).toBe('');
    const hist = ss.getSheetByName('履歴').values;
    expect(hist[0]).toEqual(['切り替えた日', '項目', '担当者', '済んだ期限', '次の期限', 'その周期の通知の回数']);
    expect(hist[1][1]).toBe('免許');
    expect(gas.formatDate(hist[1][3])).toBe('2027/03/06');
    expect(gas.formatDate(hist[1][4])).toBe('2030/03/31');
    expect(hist[1][5]).toBe(2);
    expect(r.message).toContain('次の周期に切り替え1件');
  });

  it('T31 次の期限が今の期限より前なら切り替えずに「確認」に出す', () => {
    const ss = book([['免許', '免許・資格', after(5), '佐藤', '完了', after(1), '', '']]);
    gas.runD3Check(ss, makeServices(), NOW);
    expect(ss.getSheetByName('期限一覧').values[1][4]).toBe('完了');
    expect(ss.getSheetByName('履歴')).toBeNull();
    const check = ss.getSheetByName('確認').values;
    expect(check[1]).toEqual(['エラー', 2, '免許', '次の期限が今の期限より前（または同じ日）です']);
  });

  it('T32 切り替えた直後は、その日は知らせない', () => {
    const ss = book([['免許', '免許・資格', after(-2), '佐藤', '完了', d(2030, 3, 31), '', '']]);
    const sv = makeServices();
    gas.runD3Check(ss, sv, NOW);
    expect(sv.sent).toHaveLength(0);
    expect(gas.formatDate(ss.getSheetByName('期限一覧').values[1][2])).toBe('2030/03/31');
    const sv2 = makeServices();
    gas.runD3Check(ss, sv2, NOW);
    expect(sv2.sent).toHaveLength(0);
  });
});

/* ---------- 止まるとき・上限・トリガー ---------- */

describe('止まるとき・上限・トリガー', () => {
  it('T33 まとめ役のアドレスがない・送信モードが空なら、何も送らずに止まる', () => {
    for (const [k, v] of [['まとめ役のメールアドレス', ''], ['送信モード', '']]) {
      const sv = makeServices();
      const r = gas.runD3Check(book(SAMPLE, { settings: settingsWith(k, v) }), sv, NOW);
      expect(sv.sent).toHaveLength(0);
      expect(r.message).toContain('設定を確かめてください');
      expect(r.message).toContain(k);
    }
  });

  it('種類の日数が数でないなら止まる', () => {
    const settings = SETTINGS.map((r) => (r[3] === '点検・車検' ? [...r.slice(0, 4), '30日'] : r));
    const r = gas.runD3Check(book(SAMPLE, { settings }), makeServices(), NOW);
    expect(r.message).toContain('種類「点検・車検」の何日前から');
  });

  it('シートがそろっていなければ止まる', () => {
    const r = gas.runD3Check(makeSpreadsheet({ 設定: SETTINGS }), makeServices(), NOW);
    expect(r.message).toContain('シートを準備する');
  });

  it('テストモードで自分のアドレスが分からなければ止まる', () => {
    const sv = makeServices({ myEmail: '' });
    const r = gas.runD3Check(book(SAMPLE, { settings: settingsWith('送信モード', 'テスト') }), sv, NOW);
    expect(sv.sent).toHaveLength(0);
    expect(r.message).toContain('自分のメールアドレス');
  });

  it('T34 残りの送信数が足りなければ送らずに止まり、「確認」とログに出す', () => {
    const ss = book(SAMPLE);
    const sv = makeServices({ quota: 2 });
    const r = gas.runD3Check(ss, sv, NOW);
    expect(sv.sent).toHaveLength(0);
    expect(r.message).toContain('残りの送信数（2通）');
    expect(r.message).toContain('送る通数（3通）');
    expect(ss.getSheetByName('確認').values[1][3]).toContain('残りの送信数');
    expect(ss.getSheetByName('通知ログ').values[1][2]).toBe('止まりました');
    expect(ss.getSheetByName('期限一覧').values[1][7]).toBe('');
  });

  it('T35 土日も送る「いいえ」で土曜の自動実行なら何もしない。月曜に一番進んだ段階を1回', () => {
    const items = [['免許', '免許・資格', d(2027, 3, 6), '佐藤', '', '', '', '']];
    const ss = book(items);
    const sv = makeServices();
    // 2027/02/27（土）：期限まで7日 → 本来は「7日前」だが送らない
    const r = gas.runD3Check(ss, sv, new Date(2027, 1, 27, 8, 0), { auto: true });
    expect(sv.sent).toHaveLength(0);
    expect(r.message).toContain('土日');
    gas.runD3Check(ss, sv, new Date(2027, 1, 28, 8, 0), { auto: true });
    expect(sv.sent).toHaveLength(0);
    // 月曜：まだ一度も知らせていないので「7日前」を1回
    gas.runD3Check(ss, sv, NOW, { auto: true });
    expect(sv.sent.filter((m) => m.to === 'sato@example.com')).toHaveLength(1);
    expect(ss.getSheetByName('期限一覧').values[1][7]).toBe('7日前 2027/03/01（1回目・期限 2027/03/06）');
  });

  it('土日も送る「はい」なら、土曜の自動実行でも送る', () => {
    const ss = book([['免許', '免許・資格', d(2027, 3, 6), '佐藤', '', '', '', '']], { settings: settingsWith('土日も送る', 'はい') });
    const sv = makeServices();
    gas.runD3Check(ss, sv, new Date(2027, 1, 27, 8, 0), { auto: true });
    expect(sv.sent.length).toBeGreaterThan(0);
  });

  it('T36 「今すぐチェックする」は土曜でも動く', () => {
    const ss = book([['免許', '免許・資格', d(2027, 3, 6), '佐藤', '', '', '', '']]);
    const sv = makeServices();
    gas.runD3Check(ss, sv, new Date(2027, 1, 27, 10, 0), { auto: false });
    expect(sv.sent.length).toBeGreaterThan(0);
  });

  it('ほかのチェックが動いているときは何もしない', () => {
    const sv = makeServices({ lock: false });
    const r = gas.runD3Check(book(SAMPLE), sv, NOW);
    expect(sv.sent).toHaveLength(0);
    expect(r.message).toContain('ほかのチェックが動いています');
  });

  it('ロックは必ず放す', () => {
    const sv = makeServices();
    gas.runD3Check(book(SAMPLE), sv, NOW);
    gas.runD3Check(makeSpreadsheet({}), sv, NOW);
    expect(sv.released).toBe(2);
  });

  function makeScriptApp(handlers = []) {
    const triggers = handlers.map((h) => ({ getHandlerFunction: () => h }));
    const created = [];
    const app = {
      triggers,
      created,
      getProjectTriggers: () => [...triggers],
      deleteTrigger: (t) => triggers.splice(triggers.indexOf(t), 1),
      newTrigger: (h) => {
        const spec = { handler: h };
        const b = {
          timeBased: () => b,
          everyDays: (n) => ((spec.everyDays = n), b),
          atHour: (n) => ((spec.atHour = n), b),
          create: () => {
            created.push(spec);
            const t = { getHandlerFunction: () => h };
            triggers.push(t);
            return t;
          },
        };
        return b;
      },
    };
    return app;
  }

  it('T37 「オンにする」を2回押しても、時間トリガーは1つだけ（毎日8時台）', () => {
    const app = makeScriptApp();
    expect(gas.enableDailyTrigger(app)).toContain('オンにしました');
    expect(gas.enableDailyTrigger(app)).toContain('すでにオン');
    expect(app.created).toEqual([{ handler: 'dailyCheck', everyDays: 1, atHour: 8 }]);
    expect(app.triggers).toHaveLength(1);
  });

  it('T38 「オフにする」はこのデモのトリガーだけを消す', () => {
    const app = makeScriptApp(['dailyCheck', 'otherJob']);
    expect(gas.disableDailyTrigger(app)).toContain('オフにしました');
    expect(app.triggers.map((t) => t.getHandlerFunction())).toEqual(['otherJob']);
    expect(gas.disableDailyTrigger(app)).toContain('もともとオフ');
  });
});

/* ---------- シートを準備する ---------- */

function makeSpreadsheetApp() {
  return {
    newDataValidation: () => {
      const rule = {};
      const b = {
        requireValueInList: (list, show) => ((rule.list = [...list]), (rule.show = show), b),
        requireValueInRange: (range, show) => ((rule.range = range.a1), (rule.show = show), b),
        setAllowInvalid: (a) => ((rule.allowInvalid = a), b),
        build: () => rule,
      };
      return b;
    },
  };
}

describe('シートを準備する', () => {
  it('3つのシートを見本つきで作り、プルダウンと日付の形をつける', () => {
    const ss = makeSpreadsheet({});
    const msg = gas.setupD3Sheets(ss, { SpreadsheetApp: makeSpreadsheetApp() }, NOW);
    expect(msg).toContain('設定・担当者・期限一覧');
    const list = ss.getSheetByName('期限一覧');
    expect(list.values[0]).toEqual(HEADER);
    const v = plain(list.validations);
    expect(v.find((x) => x.col === 2).rule.range).toBe('設定!D2:D');
    expect(v.find((x) => x.col === 4).rule.range).toBe('担当者!A2:A');
    expect(v.find((x) => x.col === 5).rule.list).toEqual(['未対応', '手続き中', '完了']);
    expect(plain(list.formats).map((f) => f.col)).toEqual([3, 6]);
    const sv = ss.getSheetByName('設定').validations.map((x) => plain(x.rule.list));
    expect(sv).toEqual([['テスト', '本番'], ['はい', 'いいえ']]);
    // 見本は架空のアドレスだけ
    const all = [...ss.sheets.values()].flatMap((s) => s.values.flat()).filter((x) => typeof x === 'string' && x.includes('@'));
    expect(all.every((x) => x.endsWith('@example.com'))).toBe(true);
  });

  it('見本の設定・期限一覧のまま、テストモードでチェックすると期限切れ・7日以内・もうすぐが届く', () => {
    const ss = makeSpreadsheet({});
    gas.setupD3Sheets(ss, { SpreadsheetApp: makeSpreadsheetApp() }, NOW);
    const sv = makeServices();
    const r = gas.runD3Check(ss, sv, NOW);
    expect(sv.sent.every((m) => m.to === 'me@example.com')).toBe(true);
    expect(sv.sent.map((m) => m.subject)).toEqual([
      '[テスト] 【期限のお知らせ】期限切れ1件・もうすぐ1件', // 鈴木：車検・消防設備
      '[テスト] 【期限のお知らせ】7日以内2件', // 佐藤：免許・ドメイン
      '[テスト] 【期限のお知らせ】もうすぐ1件', // 高橋：火災保険（賃貸は手続き中、リースはまだ先）
      '[テスト] 【期限のまとめ】本日のお知らせ5件（期限切れ1件）',
    ]);
    expect(r.message).toContain('4通送りました');
    expect(ss.getSheetByName('確認').values[1][3]).toBe('問題はありません');
  });

  it('T39 2回押しても値を上書きしない', () => {
    const ss = makeSpreadsheet({});
    gas.setupD3Sheets(ss, { SpreadsheetApp: makeSpreadsheetApp() }, NOW);
    ss.getSheetByName('担当者').values[1][1] = 'changed@example.com';
    const msg = gas.setupD3Sheets(ss, { SpreadsheetApp: makeSpreadsheetApp() }, NOW);
    expect(msg).toContain('すべて用意済み');
    expect(ss.getSheetByName('担当者').values[1][1]).toBe('changed@example.com');
  });
});
