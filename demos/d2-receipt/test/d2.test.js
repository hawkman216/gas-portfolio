import { describe, it, expect } from 'vitest';
import { loadGas } from '../../../test/helpers/load-gas.js';

const gas = loadGas('d2-receipt');
const plain = (v) => JSON.parse(JSON.stringify(v)); // vm の別 realm の配列・オブジェクトを、比べやすい形にする

/* ---------- このデモ用の偽物（書いた位置どおりに値が入るシート・Drive・ドキュメント・メール） ---------- */

function makeSheet(name, values = []) {
  const s = {
    name,
    values: values.map((r) => [...r]),
    appended: [],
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
    getRange: (row, col, numRows, numCols) => ({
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
    }),
  };
  return s;
}

function makeSpreadsheet(sheets = {}) {
  const map = new Map(Object.entries(sheets).map(([n, v]) => [n, makeSheet(n, v)]));
  return {
    sheets: map,
    getSheetByName: (n) => map.get(n) || null,
    insertSheet: (n) => {
      const s = makeSheet(n);
      map.set(n, s);
      return s;
    },
  };
}

const PLACEHOLDERS = ['宛名', '金額', '入金日', '但し書き', '番号', '発行日', '団体名', '所在地', '発行者', '再発行'];

function makeServices({ quota = 100, failTo = [], lock = true, badIds = [], failDoc = false, myEmail = 'me@example.com' } = {}) {
  let seq = 0;
  const files = new Map();
  const folders = new Map();
  const sent = [];
  const docs = [];
  const created = [];
  const trashed = [];

  const makeFile = (name, kind, extra = {}) => {
    const id = `${kind}-${++seq}`;
    const f = {
      id,
      name,
      kind,
      ...extra,
      getId: () => id,
      getName: () => f.name,
      getUrl: () => `https://drive.google.com/file/d/${id}/view`,
      getMimeType: () => (f.kind === 'doc' ? 'application/vnd.google-apps.document' : f.kind === 'pdf' ? 'application/pdf' : 'text/plain'),
      setTrashed: (t) => trashed.push({ id, name: f.name, t }),
      makeCopy: (copyName, folder) => {
        const c = makeFile(copyName, 'doc', { folder: folder.name });
        return c;
      },
      getAs: (mime) => ({ mime, from: f.name, setName: (n) => ({ mime, from: f.name, name: n }) }),
      moveTo: (folder) => {
        f.folder = folder.name;
      },
    };
    files.set(id, f);
    return f;
  };
  const makeFolder = (name) => {
    const id = `folder-${++seq}`;
    const children = new Map();
    const fo = {
      id,
      name,
      children,
      getId: () => id,
      getUrl: () => `https://drive.google.com/drive/folders/${id}`,
      getFoldersByName: (n) => {
        const list = children.has(n) ? [children.get(n)] : [];
        let i = 0;
        return { hasNext: () => i < list.length, next: () => list[i++] };
      },
      createFolder: (n) => {
        const c = makeFolder(n);
        children.set(n, c);
        return c;
      },
      createFile: (blob) => {
        const f = makeFile(blob.name, 'pdf', { folder: name, blob });
        created.push(f);
        return f;
      },
    };
    folders.set(id, fo);
    return fo;
  };

  const root = makeFolder('D2 領収書');
  const template = makeFile('ひな形', 'doc');

  const DriveApp = {
    getFolderById: (id) => {
      if (badIds.includes(id) || !folders.has(id)) throw new Error('開けません');
      return folders.get(id);
    },
    getFileById: (id) => {
      if (badIds.includes(id) || !files.has(id)) throw new Error('開けません');
      return files.get(id);
    },
    createFolder: (n) => makeFolder(n),
  };
  const DocumentApp = {
    // 本文はひな形の差し込み位置を並べた1つの文字。findText は本物と同じく正規表現の文字列で探す
    openById: (id) => {
      if (failDoc) throw new Error('文書を開けません');
      const doc = { id, replaced: {}, saved: false, text: PLACEHOLDERS.map((k) => `{{${k}}}`).join('|') };
      docs.push(doc);
      let last = '';
      const element = {
        asText: () => ({
          deleteText: (s, e) => {
            last = doc.text.slice(s, e + 1);
            doc.replaced[last] = '';
            doc.text = doc.text.slice(0, s) + doc.text.slice(e + 1);
          },
          insertText: (s, v) => {
            doc.replaced[last] = v;
            doc.text = doc.text.slice(0, s) + v + doc.text.slice(s);
          },
        }),
      };
      return {
        getBody: () => ({
          findText: (pattern) => {
            const m = new RegExp(pattern).exec(doc.text);
            return m ? { getElement: () => element, getStartOffset: () => m.index, getEndOffsetInclusive: () => m.index + m[0].length - 1 } : null;
          },
        }),
        saveAndClose: () => {
          doc.saved = true;
        },
      };
    },
    create: (name) => {
      const f = makeFile(name, 'doc');
      const paragraphs = [];
      f.paragraphs = paragraphs;
      return { getId: () => f.id, getBody: () => ({ appendParagraph: (t) => paragraphs.push(t) }), saveAndClose: () => {} };
    },
  };
  const MailApp = {
    getRemainingDailyQuota: () => quota,
    sendEmail: (m) => {
      if (failTo.includes(m.to)) throw new Error('宛先が見つかりません');
      sent.push(m);
    },
  };
  const locks = { released: 0 };
  const LockService = { getScriptLock: () => ({ tryLock: () => lock, releaseLock: () => locks.released++ }) };
  const Session = { getEffectiveUser: () => ({ getEmail: () => myEmail }) };
  return {
    services: { DriveApp, DocumentApp, MailApp, LockService, Session },
    root,
    template,
    files,
    sent,
    docs,
    created,
    trashed,
    locks,
  };
}

const FORM = 'フォームの回答 1';
const HEADER = ['タイムスタンプ', 'お名前', 'メールアドレス', '種別', '金額', '領収書の宛名', '入金日', '入金額', '再発行', '領収書番号', '状態', '発行日時', 'PDF'];
const COL = Object.fromEntries(HEADER.map((h, i) => [h, i]));
const NOW = new Date(2027, 0, 10, 21, 0, 0);

function settingsRows(env, overrides = {}) {
  const kv = {
    団体名: '（架空）みどり地域ネットワーク',
    所在地: '〇〇県〇〇市みどり町1-2-3',
    発行者: '会計担当',
    申込みのシート名: FORM,
    保存フォルダのURL: env.root.getUrl(),
    ひな形のURL: `https://docs.google.com/document/d/${env.template.id}/edit`,
    送信モード: '本番',
    '1回の上限': 30,
    入金待ちの日数: 14,
    メールの件名: '【{団体名}】領収書（{番号}）',
    メールの本文: '{宛名}\n{金額} の領収書（{番号}）です。',
    ...overrides,
  };
  const keys = Object.keys(kv);
  const kinds = [['寄付', 'ご寄付として'], ['年会費', '2027年度 年会費として']];
  const rows = [['項目', '値', '', '種別', '但し書き']];
  keys.forEach((k, i) => rows.push([k, kv[k], '', ...(kinds[i] || ['', ''])]));
  return rows;
}

/** 申込みの1行。o で列を上書きする */
function app(o = {}) {
  const r = HEADER.map(() => '');
  const base = {
    タイムスタンプ: new Date(2027, 0, 3, 10, 0, 0),
    お名前: '山田 花子',
    メールアドレス: 'hanako@example.com',
    種別: '寄付',
    金額: 5000,
    ...o,
  };
  for (const [k, v] of Object.entries(base)) r[COL[k]] = v;
  return r;
}

function setup(rows, { settings = {}, log = null, ...svc } = {}) {
  const env = makeServices(svc);
  const sheets = { 設定: settingsRows(env, settings), [FORM]: [HEADER, ...rows] };
  if (log) sheets['発行ログ'] = log;
  const ss = makeSpreadsheet(sheets);
  return { env, ss, form: ss.getSheetByName(FORM), run: (now = NOW) => gas.runD2Issue(ss, env.services, now) };
}

const cell = (sheet, row, name) => sheet.values[row - 1][COL[name]];

/* ---------- テスト ---------- */

describe('値の確認と整形', () => {
  it('T1 正常：金額の ¥・円・カンマ・全角を数値にする', () => {
    for (const v of ['5,000', '５０００', '¥5,000', '5000円', 5000, '￥５，０００']) expect(gas.toAmount(v)).toBe(5000);
  });

  it('T2 異常：0以下・数値でない・空の金額はエラー', () => {
    const kinds = ['寄付'];
    for (const v of ['0', '-100', '五千円', '']) {
      const a = gas.readApplication(app({ 金額: v }), gas.headerIndex(HEADER));
      expect(gas.validateApplication(a, kinds).join()).toContain('金額');
    }
  });

  it('T3 境界：円未満の金額は受けない', () => {
    expect(gas.toAmount('1500.5')).toBeNaN();
    expect(gas.toAmount(1500.5)).toBeNaN();
  });

  it('T4 正常：メールアドレスの形（前後の空白は消す）', () => {
    expect(gas.isValidEmail('hanako@example.com')).toBe(true);
    expect(gas.isValidEmail('  hanako@example.com　')).toBe(true);
  });

  it('T5 異常：メールアドレスの形が正しくない・空', () => {
    for (const v of ['hanako@', 'hanako example.com', '']) expect(gas.isValidEmail(v)).toBe(false);
  });

  it('T6 境界：宛名が空ならお名前に「様」', () => {
    expect(gas.buildAddressee('', '山田 花子')).toBe('山田 花子 様');
  });

  it('T7 境界：宛名の全角スペース・前後の空白を消す', () => {
    expect(gas.buildAddressee('　株式会社サンプル ', '山田 花子')).toBe('株式会社サンプル 様');
    expect(gas.buildAddressee('（同）ＡＢＣ商店', '')).toBe('（同）ＡＢＣ商店 様'); // 印字する文字の全角は変えない
  });

  it('T8 異常：種別が設定の一覧にない', () => {
    const a = gas.readApplication(app({ 種別: '協賛' }), gas.headerIndex(HEADER));
    expect(gas.validateApplication(a, ['寄付', '年会費']).join()).toContain('種別「協賛」');
  });

  it('T9 正常：金額の表示', () => {
    expect(gas.formatYen(5000)).toBe('¥5,000-');
    expect(gas.formatYen(1234567)).toBe('¥1,234,567-');
    expect(gas.formatYen(500)).toBe('¥500-');
  });
});

describe('発行の対象の選び方', () => {
  const idx = gas.headerIndex(HEADER);
  const decide = (o) => gas.decideAction(gas.readApplication(app(o), idx), NOW);

  it('T10 正常：入金日あり・番号なしは新しく発行', () => {
    expect(decide({ 入金日: new Date(2027, 0, 8) })).toBe('new');
    expect(decide({ 入金日: '2027/1/8' })).toBe('new');
  });

  it('T11 正常：入金日なしは入金待ち', () => {
    expect(decide({})).toBe('waiting');
  });

  it('T12 境界：番号があって発行済みなら何もしない', () => {
    expect(decide({ 入金日: new Date(2027, 0, 8), 領収書番号: 'R2027-0001', 状態: '発行済み' })).toBe('done');
  });

  it('T13 境界：送信失敗は送り直し', () => {
    expect(decide({ 入金日: new Date(2027, 0, 8), 領収書番号: 'R2027-0001', 状態: '送信失敗' })).toBe('resend');
  });

  it('T14 正常：再発行「する」・番号ありは再発行', () => {
    expect(decide({ 入金日: new Date(2027, 0, 8), 領収書番号: 'R2027-0001', 状態: '発行済み', 再発行: 'する' })).toBe('reissue');
  });

  it('T15 境界：再発行「する」でも番号がなければ新しく発行', () => {
    expect(decide({ 入金日: new Date(2027, 0, 8), 再発行: 'する' })).toBe('new');
  });

  it('T16 異常：入金日が未来なら発行しない。当日は発行する', () => {
    expect(decide({ 入金日: new Date(2027, 0, 11) })).toBe('future');
    expect(decide({ 入金日: new Date(2027, 0, 10) })).toBe('new');
  });

  it('T17 境界：入金額が空なら申込みの金額で発行', () => {
    const plan = gas.planIssues([app({ 入金日: new Date(2027, 0, 8) })], idx, { kinds: ['寄付'], waitDays: 14 }, NOW);
    expect(plan.jobs[0].amount).toBe(5000);
    expect(plan.notices.length).toBe(0);
  });

  it('T18 境界：入金額が違えば入金額で発行し、注意に出す', () => {
    const plan = gas.planIssues([app({ 入金日: new Date(2027, 0, 8), 入金額: '4,560' })], idx, { kinds: ['寄付'], waitDays: 14 }, NOW);
    expect(plan.jobs[0].amount).toBe(4560);
    expect(plan.notices[0].message).toContain('¥5,000-');
    expect(plan.notices[0].message).toContain('¥4,560-');
  });
});

describe('番号', () => {
  it('T19 正常：その年の番号がまだなければ 0001', () => {
    expect(gas.nextReceiptNumber([], 2027)).toBe('R2027-0001');
    expect(gas.nextReceiptNumber(['R2026-0040'], 2027)).toBe('R2027-0001');
  });

  it('T20 境界：申込みとログの両方の最大＋1（行が消されても重ならない）', () => {
    const { ss, run } = setup([app({ 入金日: new Date(2027, 0, 8), 領収書番号: 'R2027-0003', 状態: '発行済み' }), app({ 入金日: new Date(2027, 0, 9) })], {
      log: [gas.D2.LOG_HEADER.slice(), [NOW, 'R2027-0005', 0, '', '', 0, '', '発行', '']],
    });
    run();
    expect(cell(ss.getSheetByName(FORM), 3, '領収書番号')).toBe('R2027-0006');
  });

  it('T21 正常：1回で3件発行しても重ならない', () => {
    const d = new Date(2027, 0, 8);
    const { form, run } = setup([app({ 入金日: d }), app({ 入金日: d }), app({ 入金日: d })]);
    run();
    expect([2, 3, 4].map((r) => cell(form, r, '領収書番号'))).toEqual(['R2027-0001', 'R2027-0002', 'R2027-0003']);
  });

  it('T22 境界：入金日の年で番号を分ける', () => {
    const { form, run } = setup([app({ 入金日: new Date(2026, 11, 28) }), app({ 入金日: new Date(2027, 0, 4) })], {
      log: [gas.D2.LOG_HEADER.slice(), [NOW, 'R2026-0012', 0, '', '', 0, '', '発行', '']],
    });
    run();
    expect(cell(form, 2, '領収書番号')).toBe('R2026-0013');
    expect(cell(form, 3, '領収書番号')).toBe('R2027-0001');
  });
});

describe('差し込み・PDF・メール', () => {
  it('T23 正常：ひな形の差し込み位置に値が入る。再発行でなければ空', () => {
    const { env, run } = setup([app({ 入金日: new Date(2027, 0, 8), 領収書の宛名: '株式会社サンプル' })]);
    run();
    const r = env.docs[0].replaced;
    expect(r['{{宛名}}']).toBe('株式会社サンプル 様');
    expect(r['{{金額}}']).toBe('¥5,000-');
    expect(r['{{入金日}}']).toBe('2027年1月8日');
    expect(r['{{但し書き}}']).toBe('ご寄付として');
    expect(r['{{番号}}']).toBe('R2027-0001');
    expect(r['{{発行日}}']).toBe('2027年1月10日');
    expect(r['{{団体名}}']).toBe('（架空）みどり地域ネットワーク');
    expect(r['{{再発行}}']).toBe('');
    expect(env.docs[0].saved).toBe(true);
    expect(env.docs[0].text).not.toContain('{{'); // 差し込み位置が残っていない
  });

  it('差し込む値の $ や \\ は、そのまま文字として入る', () => {
    const { env, run } = setup([app({ 入金日: new Date(2027, 0, 8), 領収書の宛名: 'A$1\\B会' })]);
    run();
    expect(env.docs[0].replaced['{{宛名}}']).toBe('A$1\\B会 様');
  });

  it('T24 境界：ファイル名（再発行の回数・使えない文字）', () => {
    expect(gas.buildFileName('R2027-0001', 0, '山田 花子 様')).toBe('R2027-0001_山田花子様.pdf');
    expect(gas.buildFileName('R2027-0001', 1, '株式会社サンプル 様')).toBe('R2027-0001_再発行1_株式会社サンプル様.pdf');
    expect(gas.buildFileName('R2027-0001', 2, '株式会社サンプル 様')).toBe('R2027-0001_再発行2_株式会社サンプル様.pdf');
    expect(gas.buildFileName('R2027-0001', 0, 'A/B会 様')).toBe('R2027-0001_AB会様.pdf');
  });

  it('T25 正常：年のフォルダ（なければ作る）に保存し、一時的な文書は消す', () => {
    const { env, run } = setup([app({ 入金日: new Date(2027, 0, 8) }), app({ 入金日: new Date(2027, 0, 9) })]);
    run();
    expect(env.root.children.has('2027')).toBe(true);
    expect(env.root.children.size).toBe(1); // 2件目は同じフォルダを使う
    expect(env.created.map((f) => [f.folder, f.name])).toEqual([
      ['2027', 'R2027-0001_山田花子様.pdf'],
      ['2027', 'R2027-0002_山田花子様.pdf'],
    ]);
    expect(env.trashed.filter((t) => t.name.startsWith('作業中_')).length).toBe(2);
  });

  it('T26 正常：メールの件名・本文の差し込みと PDF の添付', () => {
    const { env, run } = setup([app({ 入金日: new Date(2027, 0, 8) })]);
    run();
    const m = env.sent[0];
    expect(m.to).toBe('hanako@example.com');
    expect(m.subject).toBe('【（架空）みどり地域ネットワーク】領収書（R2027-0001）');
    expect(m.body).toBe('山田 花子 様\n¥5,000- の領収書（R2027-0001）です。');
    expect(m.attachments[0].mime).toBe('application/pdf');
    expect(m.attachments[0].from).toBe('R2027-0001_山田花子様.pdf');
  });

  it('T27 正常：テストモードは自分あて・件名に [テスト]', () => {
    const { env, run } = setup([app({ 入金日: new Date(2027, 0, 8) })], { settings: { 送信モード: 'テスト' } });
    run();
    expect(env.sent[0].to).toBe('me@example.com');
    expect(env.sent[0].subject.startsWith('[テスト] ')).toBe(true);
    expect(env.sent[0].body).toContain('hanako@example.com');
  });

  it('T28 異常：送信に失敗しても番号と PDF は残り、ほかの行は続ける', () => {
    const d = new Date(2027, 0, 8);
    const { form, env, run } = setup([app({ 入金日: d, メールアドレス: 'bad@example.com' }), app({ 入金日: d })], { failTo: ['bad@example.com'] });
    const res = run();
    expect(cell(form, 2, '領収書番号')).toBe('R2027-0001');
    expect(cell(form, 2, '状態')).toBe('送信失敗');
    expect(cell(form, 2, 'PDF')).toMatch(/drive\.google\.com/);
    expect(cell(form, 3, '状態')).toBe('発行済み');
    expect(env.sent.length).toBe(1);
    expect(res.counts.failed).toBe(1);
  });

  it('T13 境界：送信失敗の行は、同じ PDF でメールだけ送り直す', () => {
    const d = new Date(2027, 0, 8);
    const { form, env, run } = setup([app({ 入金日: d, メールアドレス: 'bad@example.com' })], { failTo: ['bad@example.com'] });
    run();
    const pdf = cell(form, 2, 'PDF');
    env.services.MailApp.sendEmail = (m) => env.sent.push(m); // 次は送れる
    const res = run();
    expect(env.created.length).toBe(1); // PDF は作り直さない
    expect(cell(form, 2, '状態')).toBe('発行済み');
    expect(cell(form, 2, 'PDF')).toBe(pdf);
    expect(cell(form, 2, '領収書番号')).toBe('R2027-0001');
    expect(env.sent[0].attachments[0].from).toBe('R2027-0001_山田花子様.pdf');
    expect(res.counts.resend).toBe(1);
  });

  it('T14 正常：再発行は同じ番号で「（再発行）」入りの PDF を作り、再発行の欄を空に戻す。前の PDF は消さない', () => {
    const d = new Date(2027, 0, 8);
    const { form, env, run } = setup([app({ 入金日: d })]);
    run();
    const first = cell(form, 2, 'PDF');
    form.values[1][COL['領収書の宛名']] = '株式会社サンプル';
    form.values[1][COL['再発行']] = 'する';
    run();
    expect(cell(form, 2, '領収書番号')).toBe('R2027-0001');
    expect(cell(form, 2, '再発行')).toBe('');
    expect(cell(form, 2, 'PDF')).not.toBe(first);
    expect(env.created.map((f) => f.name)).toEqual(['R2027-0001_山田花子様.pdf', 'R2027-0001_再発行1_株式会社サンプル様.pdf']);
    expect(env.docs[1].replaced['{{再発行}}']).toBe('（再発行）');
    expect(env.trashed.some((t) => t.id === first.match(/d\/([^/]+)/)[1])).toBe(false);
    // 2回目の再発行は「再発行2」
    form.values[1][COL['再発行']] = 'する';
    run();
    expect(env.created[2].name).toBe('R2027-0001_再発行2_株式会社サンプル様.pdf');
  });
});

describe('二重に送らない', () => {
  it('T12 境界：2回押しても、2回目は何も発行しない', () => {
    const { env, run } = setup([app({ 入金日: new Date(2027, 0, 8) })]);
    run();
    const res = run();
    expect(env.sent.length).toBe(1);
    expect(env.created.length).toBe(1);
    expect(res.message.startsWith('0件発行')).toBe(true);
  });
});

describe('上限と止まるとき', () => {
  it('T29 境界：1回の上限を超えたら、残りは次に押したときに続きから', () => {
    const d = new Date(2027, 0, 8);
    const rows = Array.from({ length: 35 }, () => app({ 入金日: d }));
    const { form, env, run } = setup(rows);
    const res = run();
    expect(env.sent.length).toBe(30);
    expect(res.message).toContain('残り5件');
    run();
    expect(env.sent.length).toBe(35);
    expect(cell(form, 36, '領収書番号')).toBe('R2027-0035');
  });

  it('T30 境界：メールの残り送信数が足りなければ、その数だけ送って止まる', () => {
    const d = new Date(2027, 0, 8);
    const { form, env, run } = setup(Array.from({ length: 5 }, () => app({ 入金日: d })), { quota: 2 });
    const res = run();
    expect(env.sent.length).toBe(2);
    expect(env.created.length).toBe(2);
    expect(res.message).toContain('上限');
    expect(res.message).toContain('残り3件');
    expect([2, 3, 4, 5, 6].map((r) => cell(form, r, '領収書番号'))).toEqual(['R2027-0001', 'R2027-0002', '', '', '']);
  });

  describe('T31 異常：設定が悪いときは、何も書かずに止まる', () => {
    const d = new Date(2027, 0, 8);
    const untouched = (t) => {
      expect(t.env.sent.length).toBe(0);
      expect(t.env.created.length).toBe(0);
      expect(t.ss.getSheetByName('確認')).toBeNull();
      expect(t.ss.getSheetByName('発行ログ')).toBeNull();
    };
    const cases = [
      ['フォルダが開けない', {}, (t) => (t.env.services.DriveApp.getFolderById = () => { throw new Error('x'); }), '開けません'],
      ['ひな形が開けない', {}, (t) => (t.env.services.DriveApp.getFileById = () => { throw new Error('x'); }), '開けません'],
      ['ひな形が Google ドキュメントでない', {}, (t) => (t.env.template.kind = 'txt'), 'Google ドキュメントではありません'],
      ['送信モードが空', { 送信モード: '' }, () => {}, '送信モード'],
      ['保存フォルダの URL が空', { 保存フォルダのURL: '' }, () => {}, '保存フォルダのURL'],
      ['ひな形の URL が空', { ひな形のURL: '' }, () => {}, 'ひな形のURL'],
    ];
    for (const [label, settings, tweak, expected] of cases) {
      it(label, () => {
        const t = setup([app({ 入金日: d })], { settings });
        tweak(t);
        const before = JSON.stringify(t.form.values);
        expect(t.run().message).toContain(expected);
        expect(JSON.stringify(t.form.values)).toBe(before);
        untouched(t);
      });
    }

    it('テストモードで自分のアドレスが分からない', () => {
      const t = setup([app({ 入金日: d })], { settings: { 送信モード: 'テスト' }, myEmail: '' });
      expect(t.run().message).toContain('自分のメールアドレス');
      untouched(t);
    });
  });

  it('T32 異常：ほかの人が処理中なら何もしない', () => {
    const { env, run } = setup([app({ 入金日: new Date(2027, 0, 8) })], { lock: false });
    expect(run().message).toContain('処理中');
    expect(env.sent.length).toBe(0);
  });

  it('ロックは処理のあとに必ず外す（途中でエラーの行があっても）', () => {
    const { env, run } = setup([app({ 入金日: new Date(2027, 0, 8) })], { failDoc: true });
    run();
    expect(env.locks.released).toBe(1);
  });
});

describe('行ごとの失敗で全体を止めない', () => {
  it('PDF を作れない行はエラーにして、番号を使わずに次の行へ進む', () => {
    const d = new Date(2027, 0, 8);
    const t = setup([app({ 入金日: d }), app({ 入金日: d })]);
    const open = t.env.services.DocumentApp.openById;
    let calls = 0;
    t.env.services.DocumentApp.openById = (id) => {
      calls += 1;
      if (calls === 1) throw new Error('文書を開けません');
      return open(id);
    };
    const res = t.run();
    expect(cell(t.form, 2, '状態')).toContain('エラー：PDF');
    expect(cell(t.form, 2, '領収書番号')).toBe('');
    expect(cell(t.form, 3, '領収書番号')).toBe('R2027-0001'); // 失敗した行の番号は欠番にしない
    expect(cell(t.form, 3, '状態')).toBe('発行済み');
    expect(res.counts.error).toBe(1);
    expect(t.ss.getSheetByName('確認').values[1][0]).toBe('エラー');
    expect(t.env.trashed.filter((x) => x.name.startsWith('作業中_')).length).toBe(2); // 失敗しても一時的な文書は消す
  });

  it('送り直しの行で PDF の欄が空なら、その行だけエラーにする', () => {
    const d = new Date(2027, 0, 8);
    const t = setup([app({ 入金日: d, 領収書番号: 'R2027-0001', 状態: '送信失敗' }), app({ 入金日: d })]);
    const res = t.run();
    expect(cell(t.form, 2, '状態')).toBe('送信失敗'); // そのまま（直せば送り直せる）
    expect(cell(t.form, 3, '領収書番号')).toBe('R2027-0002');
    expect(res.counts.error).toBe(1);
    expect(t.ss.getSheetByName('確認').values[1][3]).toContain('再発行');
  });

  it('再発行の行で入金日が空なら、その行だけエラーにする', () => {
    const t = setup([app({ 領収書番号: 'R2027-0001', 状態: '発行済み', 再発行: 'する' }), app({ 入金日: new Date(2027, 0, 8) })]);
    const res = t.run();
    expect(res.counts.error).toBe(1);
    expect(cell(t.form, 2, '再発行')).toBe('する');
    expect(cell(t.form, 3, '状態')).toBe('発行済み');
    expect(t.ss.getSheetByName('確認').values[1][3]).toContain('入金日が空');
  });

  it('再発行の PDF は番号の年のフォルダに入る（入金日の年を直しても）', () => {
    const t = setup([app({ 入金日: new Date(2027, 0, 2), 領収書番号: 'R2026-0040', 状態: '発行済み', 再発行: 'する' })]);
    t.run();
    expect(t.env.created[0].folder).toBe('2026');
    expect(t.env.created[0].name).toBe('R2026-0040_再発行1_山田花子様.pdf');
  });

  it('T15 境界：再発行「する」でも初めての発行なら「（再発行）」をつけない', () => {
    const t = setup([app({ 入金日: new Date(2027, 0, 8), 再発行: 'する' })]);
    t.run();
    expect(t.env.docs[0].replaced['{{再発行}}']).toBe('');
    expect(t.env.created[0].name).toBe('R2027-0001_山田花子様.pdf');
    expect(cell(t.form, 2, '再発行')).toBe(''); // 次に押したとき再発行しない
    t.run();
    expect(t.env.sent.length).toBe(1);
  });
});

describe('記録', () => {
  it('T33 正常：発行・送信失敗・送り直し・再発行を発行ログに1行ずつ', () => {
    const d = new Date(2027, 0, 8);
    const { ss, form, env, run } = setup([app({ 入金日: d }), app({ 入金日: d, メールアドレス: 'bad@example.com' })], { failTo: ['bad@example.com'] });
    run();
    env.services.MailApp.sendEmail = (m) => env.sent.push(m);
    form.values[1][COL['再発行']] = 'する';
    run();
    const log = ss.getSheetByName('発行ログ').values;
    expect(log[0]).toEqual(gas.D2.LOG_HEADER.slice());
    expect(log.slice(1).map((r) => [r[1], r[2], r[7]])).toEqual([
      ['R2027-0001', 0, '発行'],
      ['R2027-0002', 0, '送信失敗（宛先が見つかりません）'],
      ['R2027-0001', 1, '再発行'],
      ['R2027-0002', 0, '送り直し'],
    ]);
    expect(log[1][8]).toMatch(/drive\.google\.com/);
  });

  it('T34 正常：確認シートにエラー・注意・入金待ちを出す。なければ「問題はありません」', () => {
    const { ss, form, run } = setup([
      app({ 入金日: new Date(2027, 0, 8), メールアドレス: 'hanako@' }),
      app({ 入金日: new Date(2027, 0, 8), 入金額: 4560 }),
      app({ タイムスタンプ: new Date(2026, 11, 20, 9, 0, 0) }), // 21日前
      app({ タイムスタンプ: new Date(2027, 0, 5, 9, 0, 0) }), // 5日前（まだ待つ）
      app({ 入金日: new Date(2027, 0, 20) }),
    ]);
    run();
    const check = ss.getSheetByName('確認').values;
    expect(check[0]).toEqual(['区分', '行', 'お名前', '内容']);
    expect(check.slice(1).map((r) => [r[0], r[1]])).toEqual([
      ['エラー', 2],
      ['注意', 3],
      ['注意', 6],
      ['入金待ち', 4],
    ]);
    expect(check[4][3]).toContain('21日');
    expect(cell(form, 2, '状態')).toContain('エラー：メールアドレス');
    expect(cell(form, 2, '領収書番号')).toBe('');

    const ok = setup([app({ 入金日: new Date(2027, 0, 8) })]);
    ok.run();
    expect(ok.ss.getSheetByName('確認').values.slice(1)).toEqual([['', '', '', '問題はありません']]);
  });

  it('エラーを直して押し直すと、新しく発行される', () => {
    const { form, env, run } = setup([app({ 入金日: new Date(2027, 0, 8), 金額: '五千' })]);
    run();
    expect(env.sent.length).toBe(0);
    form.values[1][COL['金額']] = '5000';
    run();
    expect(cell(form, 2, '状態')).toBe('発行済み');
    expect(cell(form, 2, '領収書番号')).toBe('R2027-0001');
  });

  it('T35 境界：「シートを準備する」は2回目に何も変えない', () => {
    const env = makeServices();
    const ss = makeSpreadsheet({ [FORM]: [gas.D2.FORM_HEADER.slice(), app().slice(0, 6)] });
    const msg1 = gas.setupD2Sheets(ss, env.services);
    expect(msg1).toContain('設定シート');
    expect(msg1).toContain('領収書のひな形');
    expect(ss.getSheetByName(FORM).values[0]).toEqual(HEADER);
    const settings = gas.readSettings(ss.getSheetByName('設定').values);
    expect(settings.folderId).not.toBe('');
    expect(settings.templateId).not.toBe('');
    expect(settings.mode).toBe('テスト');
    expect(plain(settings.kinds)).toEqual(['寄付', '年会費']);
    const tmpl = env.files.get(settings.templateId);
    expect(tmpl.paragraphs.join('\n')).toContain('{{宛名}}');
    expect(tmpl.folder).toBe('D2 領収書');

    const snapshot = JSON.stringify([...ss.sheets.values()].map((s) => s.values));
    const msg2 = gas.setupD2Sheets(ss, env.services);
    expect(msg2).toContain('何も変えていません');
    expect(JSON.stringify([...ss.sheets.values()].map((s) => s.values))).toBe(snapshot);
  });

  it('準備したシートで、そのまま発行まで通る（フォームなしで試す流れ）', () => {
    const env = makeServices();
    const ss = makeSpreadsheet({});
    gas.setupD2Sheets(ss, env.services);
    const form = ss.getSheetByName(FORM);
    expect(form.values[0]).toEqual(HEADER);
    form.values.push(app({ 入金日: new Date(2027, 0, 8) }));
    const res = gas.runD2Issue(ss, env.services, NOW);
    expect(res.message.startsWith('1件発行')).toBe(true);
    expect(env.sent[0].to).toBe('me@example.com'); // 見本の設定はテストモード
  });
});

describe('設定の読み取り', () => {
  it('URL から ID を取り出す', () => {
    expect(gas.idFromUrl('https://drive.google.com/drive/folders/abcDEF123_-xyz')).toBe('abcDEF123_-xyz');
    expect(gas.idFromUrl('https://docs.google.com/document/d/abcDEF123_-xyz/edit')).toBe('abcDEF123_-xyz');
    expect(gas.idFromUrl('')).toBe('');
  });

  it('日付の読み取り（実在しない日付は null）', () => {
    expect(gas.parseDate('2027/1/8').getDate()).toBe(8);
    expect(gas.parseDate('2027年1月8日').getMonth()).toBe(0);
    expect(gas.parseDate('2027/2/30')).toBeNull();
    expect(gas.parseDate('きのう')).toBeNull();
  });
});
