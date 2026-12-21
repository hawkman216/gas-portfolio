/**
 * D3：資格・契約・点検の期限を毎朝チェックして、近いものだけ担当者に知らせる
 * 「期限一覧」シートに期限と担当者を書いておくと、毎朝（または「今すぐチェックする」で）
 * 期限が近いもの・過ぎたものだけを、担当者ごとに1通のメールにまとめて送る。同じ段階は1回だけ知らせる。
 * 判定・整形は純粋な関数（テストしやすい）、シート・メール・トリガーに触るのは runD3Check などの薄い関数だけ。
 */

var D3 = {
  SHEET_SETTINGS: '設定',
  SHEET_STAFF: '担当者',
  SHEET_LIST: '期限一覧',
  SHEET_LOG: '通知ログ',
  SHEET_HISTORY: '履歴',
  SHEET_CHECK: '確認',
  LIST_HEADER: ['項目', '種類', '期限', '担当者', '状態', '次の期限', 'メモ', '最後の通知'],
  STAFF_HEADER: ['名前', 'メールアドレス'],
  LOG_HEADER: ['日時', '送り先', '内容', '件数', '項目', '結果'],
  HISTORY_HEADER: ['切り替えた日', '項目', '担当者', '済んだ期限', '次の期限', 'その周期の通知の回数'],
  CHECK_HEADER: ['区分', '行', '項目', '内容'],
  STATUS_TODO: '未対応',
  STATUS_DOING: '手続き中',
  STATUS_DONE: '完了',
  STAGE_SOON: 'もうすぐ',
  STAGE_WEEK: '7日前',
  STAGE_TODAY: '当日',
  STAGE_OVERDUE: '期限切れ',
  WEEK_DAYS: 7,
  DEFAULT_RENOTIFY_DAYS: 7,
  TRIGGER_HANDLER: 'dailyCheck',
  TRIGGER_HOUR: 8,
  SETTING_KEYS: ['まとめ役のメールアドレス', '送信モード', '土日も送る', '期限切れを知らせ直す間隔']
};

/** 段階の強さ（大きいほど進んでいる） */
var D3_STAGE_RANK = { 'もうすぐ': 1, '7日前': 2, '当日': 3, '期限切れ': 4 };

/* ---------- 値の確認と整形（純粋な関数） ---------- */

/** 空のセルか */
function isBlank_(v) {
  return v === '' || v === null || v === undefined || (typeof v === 'string' && v.trim() === '');
}

/** Date か（テストの vm は別の realm なので instanceof だけに頼らない） */
function isDate_(v) {
  return v instanceof Date || Object.prototype.toString.call(v) === '[object Date]';
}

/** 全角の英数字・記号・スペースを半角にし、空白をまとめて前後を消す */
function normalizeText(v) {
  if (isBlank_(v)) return '';
  return String(v)
    .replace(/[\uFF01-\uFF5E]/g, function (c) { return String.fromCharCode(c.charCodeAt(0) - 0xFEE0); })
    .replace(/\u3000/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** 人が読む文字（項目・名前・メモ）用：全角はそのまま残し、空白をまとめて前後を消すだけ */
function trimText(v) {
  if (isBlank_(v)) return '';
  return String(v).replace(/[\s\u3000]+/g, ' ').trim();
}

/** メールアドレスの形が正しいか（空白は消してから見る） */
function isValidEmail(v) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizeText(v));
}

/** 日付のセル（Date または 2027/3/31・2027-03-31・2027年3月31日）を Date（その日の0時）にする。読めなければ null */
function parseDate(v) {
  if (isBlank_(v)) return null;
  if (isDate_(v)) {
    if (isNaN(v.getTime())) return null;
    return new Date(v.getFullYear(), v.getMonth(), v.getDate());
  }
  var mt = normalizeText(v).match(/^(\d{4})[\/\-年](\d{1,2})[\/\-月](\d{1,2})日?$/);
  if (!mt) return null;
  var y = Number(mt[1]), m = Number(mt[2]), d = Number(mt[3]);
  var date = new Date(y, m - 1, d);
  if (date.getMonth() !== m - 1 || date.getDate() !== d) return null;
  return date;
}

/** 2027/03/01 */
function formatDate(d) {
  var p = function (n) { return (n < 10 ? '0' : '') + n; };
  return d.getFullYear() + '/' + p(d.getMonth() + 1) + '/' + p(d.getDate());
}

/** その日の0時 */
function startOfDay_(d) {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

/** from から to まで何日か（to が後なら正） */
function daysBetween(from, to) {
  var a = Date.UTC(from.getFullYear(), from.getMonth(), from.getDate());
  var b = Date.UTC(to.getFullYear(), to.getMonth(), to.getDate());
  return Math.round((b - a) / 86400000);
}

/** 正の整数か（文字の '30' も可）。違えば null */
function toPositiveInt_(v) {
  var s = normalizeText(v);
  if (!/^\d+$/.test(s)) return null;
  var n = Number(s);
  return n > 0 ? n : null;
}

/* ---------- 最後の通知の欄 ---------- */

/** 「7日前 2027/03/24（3回目・期限 2027/03/31）」を作る。期限も残し、あとで期限が書き換えられたら前の通知を無視できるようにする */
function formatLastNotice(stage, date, count, deadline) {
  return stage + ' ' + formatDate(date) + '（' + count + '回目' + (deadline ? '・期限 ' + formatDate(deadline) : '') + '）';
}

/** 「最後の通知」の欄を読む。空や読めないときは null */
function parseLastNotice(v) {
  var s = normalizeText(v);
  var mt = s.match(/^(もうすぐ|7日前|当日|期限切れ) (\d{4}\/\d{1,2}\/\d{1,2})(?: ?\((\d+)回目(?:・期限 (\d{4}\/\d{1,2}\/\d{1,2}))?\))?$/);
  if (!mt) return null;
  var date = parseDate(mt[2]);
  if (!date) return null;
  return { stage: mt[1], date: date, count: mt[3] ? Number(mt[3]) : 1, deadline: mt[4] ? parseDate(mt[4]) : null };
}

/* ---------- 設定・担当者・期限一覧を読む ---------- */

/**
 * 「設定」シートの値を読む。A:B が「項目｜値」、D:E が「種類｜何日前から」
 * 戻り値 { manager, mode, weekend, renotifyDays, kinds: { 種類: 日数 }, badKinds: [] }
 */
function readSettings(values) {
  var map = {};
  var kinds = {};
  var badKinds = [];
  for (var i = 1; i < values.length; i++) {
    var row = values[i];
    var key = normalizeText(row[0]);
    if (key) map[key] = row[1];
    var kind = trimText(row[3]);
    if (kind) {
      var days = toPositiveInt_(row[4]);
      if (days === null) badKinds.push(kind);
      else kinds[kind] = days;
    }
  }
  var renotify = isBlank_(map['期限切れを知らせ直す間隔']) ? D3.DEFAULT_RENOTIFY_DAYS : toPositiveInt_(map['期限切れを知らせ直す間隔']);
  return {
    manager: normalizeText(map['まとめ役のメールアドレス']),
    mode: normalizeText(map['送信モード']),
    weekend: normalizeText(map['土日も送る']) || 'いいえ',
    renotifyDays: renotify,
    kinds: kinds,
    badKinds: badKinds
  };
}

/** 設定のまちがいの一覧（空なら問題なし） */
function validateSettings(s) {
  var bad = [];
  if (!isValidEmail(s.manager)) bad.push('まとめ役のメールアドレス');
  if (s.mode !== 'テスト' && s.mode !== '本番') bad.push('送信モード（テスト／本番）');
  if (s.weekend !== 'はい' && s.weekend !== 'いいえ') bad.push('土日も送る（はい／いいえ）');
  if (s.renotifyDays === null) bad.push('期限切れを知らせ直す間隔（1以上の日数）');
  if (Object.keys(s.kinds).length === 0) bad.push('種類の一覧');
  if (s.badKinds.length > 0) bad.push('種類「' + s.badKinds.join('・') + '」の何日前から（1以上の日数）');
  return bad;
}

/** 「担当者」シートを読む。戻り値 { 名前: メールアドレス }（形が正しくないアドレスは '' にする） */
function readStaff(values) {
  var staff = {};
  for (var i = 1; i < values.length; i++) {
    var name = trimText(values[i][0]);
    if (!name) continue;
    var email = normalizeText(values[i][1]);
    staff[name] = isValidEmail(email) ? email : '';
  }
  return staff;
}

/** 見出しの行から { 見出し: 列の番号（0始まり） } を作る */
function headerIndex(header) {
  var idx = {};
  for (var i = 0; i < header.length; i++) {
    var h = normalizeText(header[i]);
    if (h && idx[h] === undefined) idx[h] = i;
  }
  return idx;
}

/** 期限一覧の1行を読む（値はまだ確かめない） */
function readItem(row, idx, rowNo) {
  var get = function (h) { return idx[h] === undefined ? '' : row[idx[h]]; };
  return {
    rowNo: rowNo,
    name: trimText(get('項目')),
    kind: trimText(get('種類')),
    deadlineRaw: get('期限'),
    deadline: parseDate(get('期限')),
    person: trimText(get('担当者')),
    status: trimText(get('状態')) || D3.STATUS_TODO,
    nextRaw: get('次の期限'),
    next: parseDate(get('次の期限')),
    memo: trimText(get('メモ')),
    last: currentLast_(parseLastNotice(get('最後の通知')), parseDate(get('期限')))
  };
}

/** 最後の通知が、今の期限についてのものか。期限が書き換えられていたら（延長など）前の通知はなかったことにする */
function currentLast_(last, deadline) {
  if (!last || !last.deadline || !deadline) return last;
  return daysBetween(last.deadline, deadline) === 0 ? last : null;
}

/** 項目も期限も担当者もない行（途中の空行）か */
function isEmptyItem(item) {
  return !item.name && isBlank_(item.deadlineRaw) && !item.person;
}

/** 1行のまちがいの一覧（空なら問題なし） */
function validateItem(item, settings, staff) {
  var bad = [];
  if (!item.name) bad.push('項目が空です');
  if (!settings.kinds.hasOwnProperty(item.kind)) bad.push('種類「' + item.kind + '」が設定の一覧にありません');
  if (!item.deadline) bad.push('期限が日付ではありません');
  if (!staff.hasOwnProperty(item.person)) bad.push('担当者「' + item.person + '」が担当者シートにいません');
  else if (!staff[item.person]) bad.push('担当者「' + item.person + '」のメールアドレスの形が正しくありません');
  if ([D3.STATUS_TODO, D3.STATUS_DOING, D3.STATUS_DONE].indexOf(item.status) < 0) bad.push('状態「' + item.status + '」は 未対応／手続き中／完了 のどれかにしてください');
  if (!isBlank_(item.nextRaw) && !item.next) bad.push('次の期限が日付ではありません');
  return bad;
}

/* ---------- 段階の決め方 ---------- */

/**
 * 今日知らせる段階を決める。知らせないときは null
 * leadDays：種類ごとの「何日前から」、renotifyDays：期限切れを知らせ直す間隔
 */
function decideStage(item, today, leadDays, renotifyDays) {
  if (item.status === D3.STATUS_DONE) return null;
  var left = daysBetween(today, item.deadline);
  var last = item.last;
  if (left < 0) {
    if (last && last.stage === D3.STAGE_OVERDUE && daysBetween(last.date, today) < renotifyDays) return null;
    return D3.STAGE_OVERDUE;
  }
  if (item.status === D3.STATUS_DOING) return null; // 手続き中は、期限を過ぎるまで知らせない
  if (left > leadDays) return null; // 「何日前から」より先は知らせない（何日前からが7日未満の種類でも、その日数を守る）
  var stage;
  if (left === 0) stage = D3.STAGE_TODAY;
  else if (left <= D3.WEEK_DAYS) stage = D3.STAGE_WEEK;
  else stage = D3.STAGE_SOON;
  if (last && D3_STAGE_RANK[last.stage] >= D3_STAGE_RANK[stage]) return null; // 同じ段階（またはそれより前の段階）は1回だけ
  return stage;
}

/** 完了の行を次の周期に切り替えるか。{ roll: true } ／ { roll: false, error } ／ null（切り替えない・問題もない） */
function decideRollover(item) {
  if (item.status !== D3.STATUS_DONE || !item.next) return null;
  if (!item.deadline) return { roll: false, error: '期限が日付ではないので、次の周期に切り替えられません' };
  if (daysBetween(item.deadline, item.next) <= 0) return { roll: false, error: '次の期限が今の期限より前（または同じ日）です' };
  return { roll: true };
}

/**
 * 期限一覧の全行から、今日知らせるものを決める（シートには触らない）
 * 戻り値 { notices: [{ item, stage, left }], rollovers: [item], errors: [{ rowNo, name, message }] }
 */
function planNotices(rows, idx, settings, staff, today) {
  var notices = [];
  var rollovers = [];
  var errors = [];
  for (var i = 1; i < rows.length; i++) {
    var item = readItem(rows[i], idx, i + 1);
    if (isEmptyItem(item)) continue;
    var bad = validateItem(item, settings, staff);
    if (bad.length > 0) {
      errors.push({ rowNo: item.rowNo, name: item.name, message: bad.join('／') });
      continue;
    }
    var roll = decideRollover(item);
    if (roll && !roll.roll) {
      errors.push({ rowNo: item.rowNo, name: item.name, message: roll.error });
      continue;
    }
    if (roll && roll.roll) {
      rollovers.push(item);
      continue; // 切り替えた直後は次の期限がまだ先なので、その日は知らせない
    }
    var stage = decideStage(item, today, settings.kinds[item.kind], settings.renotifyDays);
    if (stage) notices.push({ item: item, stage: stage, left: daysBetween(today, item.deadline) });
  }
  return { notices: notices, rollovers: rollovers, errors: errors };
}

/* ---------- メールの組み立て ---------- */

/** 段階をメールの見出しの区分にする（当日は 7日以内 にまとめる） */
function groupOf_(stage) {
  if (stage === D3.STAGE_OVERDUE) return '期限切れ';
  if (stage === D3.STAGE_SOON) return 'もうすぐ';
  return '7日以内';
}

/** 区分ごとの件数 { 期限切れ, 7日以内, もうすぐ } */
function countGroups(notices) {
  var c = { '期限切れ': 0, '7日以内': 0, 'もうすぐ': 0 };
  for (var i = 0; i < notices.length; i++) c[groupOf_(notices[i].stage)] += 1;
  return c;
}

/** 「期限切れ1件・7日以内2件」（0件の区分は書かない） */
function formatCounts(c) {
  var parts = [];
  ['期限切れ', '7日以内', 'もうすぐ'].forEach(function (g) { if (c[g] > 0) parts.push(g + c[g] + '件'); });
  return parts.join('・');
}

/** 残りの日数の言い方 */
function formatLeft(left) {
  if (left < 0) return (-left) + '日過ぎています';
  if (left === 0) return '今日が期限です';
  return 'あと' + left + '日';
}

/** 1件の行（メールの本文用） */
function formatNoticeLine_(n) {
  var line = '・' + n.item.name + '（' + n.item.kind + '）期限 ' + formatDate(n.item.deadline) + '：' + formatLeft(n.left);
  if (n.item.status === D3.STATUS_DOING) line += '［手続き中］';
  if (n.item.memo) line += '\n　メモ：' + n.item.memo;
  return line;
}

/** 担当者ごとに分ける。戻り値 [{ person, notices }]（シートの上の行の担当者から順に） */
function groupByPerson(notices) {
  var order = [];
  var map = {};
  for (var i = 0; i < notices.length; i++) {
    var p = notices[i].item.person;
    if (!map[p]) {
      map[p] = [];
      order.push(p);
    }
    map[p].push(notices[i]);
  }
  return order.map(function (p) { return { person: p, notices: map[p] }; });
}

/** 区分の順（期限切れ → 7日以内 → もうすぐ）、同じ区分なら期限の早い順に並べる */
function sortNotices(notices) {
  var order = { '期限切れ': 0, '7日以内': 1, 'もうすぐ': 2 };
  return notices.slice().sort(function (a, b) {
    var g = order[groupOf_(a.stage)] - order[groupOf_(b.stage)];
    return g !== 0 ? g : a.left - b.left;
  });
}

/** 本文の区分ごとの段落 */
function formatSections_(notices) {
  var sorted = sortNotices(notices);
  var out = [];
  ['期限切れ', '7日以内', 'もうすぐ'].forEach(function (g) {
    var list = sorted.filter(function (n) { return groupOf_(n.stage) === g; });
    if (list.length === 0) return;
    out.push('■ ' + g + '（' + list.length + '件）');
    list.forEach(function (n) { out.push(formatNoticeLine_(n)); });
    out.push('');
  });
  return out;
}

/** 担当者あてのメール { subject, body } */
function buildPersonMail(person, notices, sheetUrl) {
  var lines = [person + ' さん', '', '期限が近い（または過ぎた）項目のお知らせです。', ''];
  lines = lines.concat(formatSections_(notices));
  lines.push('更新が済んだら、期限一覧の「状態」を「完了」にして「次の期限」を書いてください。');
  lines.push('手続きを始めたら「手続き中」にすると、期限までお知らせを止めます。');
  if (sheetUrl) lines.push('期限一覧：' + sheetUrl);
  return { subject: '【期限のお知らせ】' + formatCounts(countGroups(notices)), body: lines.join('\n') };
}

/**
 * まとめ役あてのメール { subject, body }
 * overdueAll：今日知らせたかどうかに関係なく、期限切れの全件（[{ item, left }]）
 */
function buildManagerMail(groups, overdueAll, errorCount, failedPeople, sheetUrl) {
  var total = groups.reduce(function (s, g) { return s + g.notices.length; }, 0);
  var lines = ['本日のお知らせのまとめです。', '', '■ 担当者ごとの件数'];
  groups.forEach(function (g) {
    lines.push('・' + g.person + '：' + formatCounts(countGroups(g.notices)) + (failedPeople.indexOf(g.person) >= 0 ? '（送信に失敗。次のチェックで送り直します）' : ''));
  });
  lines.push('');
  lines.push('■ 期限切れの全件（' + overdueAll.length + '件）');
  if (overdueAll.length === 0) lines.push('なし');
  overdueAll.forEach(function (o) {
    lines.push('・' + o.item.name + '（担当：' + o.item.person + '）期限 ' + formatDate(o.item.deadline) + '：' + formatLeft(o.left) + (o.item.status === D3.STATUS_DOING ? '［手続き中］' : ''));
  });
  if (errorCount > 0) {
    lines.push('');
    lines.push('※ 確認が必要な行が' + errorCount + '件あります。「確認」シートを見てください。');
  }
  if (sheetUrl) {
    lines.push('');
    lines.push('期限一覧：' + sheetUrl);
  }
  return { subject: '【期限のまとめ】本日のお知らせ' + total + '件（期限切れ' + overdueAll.length + '件）', body: lines.join('\n') };
}

/** テストモードなら送り先を自分にし、件名に [テスト]、本文の頭に本来の送り先を足す */
function applyMode(mail, to, mode, myEmail) {
  if (mode !== 'テスト') return { to: to, subject: mail.subject, body: mail.body };
  return { to: myEmail, subject: '[テスト] ' + mail.subject, body: '（テストモード：本来の送り先は ' + to + '）\n\n' + mail.body };
}

/** 「確認」シートの行 */
function buildCheckRows(errors, notes) {
  var rows = [D3.CHECK_HEADER];
  errors.forEach(function (e) { rows.push(['エラー', e.rowNo, e.name, e.message]); });
  notes.forEach(function (n) { rows.push(['注意', n.rowNo || '', n.name || '', n.message]); });
  if (rows.length === 1) rows.push(['', '', '', '問題はありません']);
  return rows;
}

/** ログに書く送り先。テストモードで本来の送り先と違うときは両方 */
function describeTo_(original, actual) {
  return original === actual ? actual : original + ' → テストで ' + actual;
}

/** 土日か */
function isWeekend(d) {
  return d.getDay() === 0 || d.getDay() === 6;
}

/* ---------- シートに触る関数 ---------- */

function sheetValues_(sheet) {
  var v = sheet.getDataRange().getValues();
  return v.length === 1 && v[0].every(isBlank_) ? [] : v;
}

function getOrCreateSheet_(spreadsheet, name, header) {
  var sheet = spreadsheet.getSheetByName(name);
  if (!sheet) {
    sheet = spreadsheet.insertSheet(name);
    sheet.getRange(1, 1, 1, header.length).setValues([header]);
  }
  return sheet;
}

function setCell_(sheet, rowNo, colIdx, value) {
  sheet.getRange(rowNo, colIdx + 1, 1, 1).setValues([[value]]);
}

function writeCheck_(spreadsheet, errors, notes) {
  var sheet = getOrCreateSheet_(spreadsheet, D3.SHEET_CHECK, D3.CHECK_HEADER);
  var rows = buildCheckRows(errors, notes);
  sheet.clearContents();
  sheet.getRange(1, 1, rows.length, rows[0].length).setValues(rows);
}

/**
 * チェックの本体。services は { MailApp, LockService, Session }
 * options.auto：時間トリガーからの実行なら true（土日の設定を見る）
 * 戻り値 { message, sent }
 */
function runD3Check(spreadsheet, services, now, options) {
  now = now || new Date();
  options = options || {};
  var today = startOfDay_(now);
  var lock = services.LockService.getScriptLock();
  if (!lock.tryLock(10000)) return { message: 'ほかのチェックが動いています。少し待ってからもう一度押してください', sent: 0 };
  try {
    var settingsSheet = spreadsheet.getSheetByName(D3.SHEET_SETTINGS);
    var staffSheet = spreadsheet.getSheetByName(D3.SHEET_STAFF);
    var listSheet = spreadsheet.getSheetByName(D3.SHEET_LIST);
    if (!settingsSheet || !staffSheet || !listSheet) {
      return { message: '「設定」「担当者」「期限一覧」のシートがそろっていません。メニューの「シートを準備する」を先に押してください', sent: 0 };
    }
    var settings = readSettings(sheetValues_(settingsSheet));
    var bad = validateSettings(settings);
    if (bad.length > 0) return { message: '設定を確かめてください：' + bad.join('、'), sent: 0 };
    if (options.auto && settings.weekend === 'いいえ' && isWeekend(today)) {
      return { message: '土日なので送りません（次の平日にまとめて知らせます）', sent: 0 };
    }
    var myEmail = services.Session.getEffectiveUser().getEmail();
    if (settings.mode === 'テスト' && !myEmail) {
      return { message: 'テストモードの送り先（自分のメールアドレス）が分かりません。スクリプトの持ち主のアカウントで動かしてください', sent: 0 };
    }

    var staff = readStaff(sheetValues_(staffSheet));
    var rows = sheetValues_(listSheet);
    if (rows.length === 0) return { message: '期限一覧が空です', sent: 0 };
    var idx = headerIndex(rows[0]);
    var missing = D3.LIST_HEADER.filter(function (h) { return idx[h] === undefined; });
    if (missing.length > 0) return { message: '期限一覧に列がありません：' + missing.join('・'), sent: 0 };

    var plan = planNotices(rows, idx, settings, staff, today);
    var notes = [];
    var logSheet = getOrCreateSheet_(spreadsheet, D3.SHEET_LOG, D3.LOG_HEADER);

    // 1. 完了の行を次の周期に切り替える
    if (plan.rollovers.length > 0) {
      var historySheet = getOrCreateSheet_(spreadsheet, D3.SHEET_HISTORY, D3.HISTORY_HEADER);
      plan.rollovers.forEach(function (item) {
        historySheet.appendRow([now, item.name, item.person, item.deadline, item.next, item.last ? item.last.count : 0]);
        setCell_(listSheet, item.rowNo, idx['期限'], item.next);
        setCell_(listSheet, item.rowNo, idx['次の期限'], '');
        setCell_(listSheet, item.rowNo, idx['状態'], D3.STATUS_TODO);
        setCell_(listSheet, item.rowNo, idx['最後の通知'], '');
      });
    }

    // 2. 送る通数を数えて、残りの送信数と比べる
    var groups = groupByPerson(plan.notices);
    var needed = groups.length > 0 ? groups.length + 1 : 0; // 担当者ごと＋まとめ役
    if (needed > 0) {
      var remaining = services.MailApp.getRemainingDailyQuota();
      if (remaining < needed) {
        var msg = '今日の残りの送信数（' + remaining + '通）が、送る通数（' + needed + '通）より少ないので送りませんでした。明日もう一度チェックします';
        notes.push({ message: msg });
        logSheet.appendRow([now, '', '止まりました', '', '', msg]);
        writeCheck_(spreadsheet, plan.errors, notes);
        return { message: msg, sent: 0 };
      }
    }

    // 3. 担当者ごとに1通送り、送れた行だけ「最後の通知」を書く（途中で止まっても二重に送らないよう、すぐ書く）
    var sheetUrl = spreadsheet.getUrl ? spreadsheet.getUrl() : '';
    var sent = 0;
    var failedPeople = [];
    groups.forEach(function (g) {
      var mail = applyMode(buildPersonMail(g.person, g.notices, sheetUrl), staff[g.person], settings.mode, myEmail);
      var counts = formatCounts(countGroups(g.notices));
      var names = sortNotices(g.notices).map(function (n) { return n.item.name; }).join('、');
      var dest = g.person + '（' + describeTo_(staff[g.person], mail.to) + '）';
      // 送信だけを try で囲む。送れたあとの書き込みが失敗しても「送信失敗」扱いにしない（次のチェックで二重に送らないため）
      try {
        services.MailApp.sendEmail({ to: mail.to, subject: mail.subject, body: mail.body });
      } catch (e) {
        failedPeople.push(g.person);
        notes.push({ name: g.person, message: g.person + ' さんへの送信に失敗しました（次のチェックで送り直します）：' + e.message });
        logSheet.appendRow([now, dest, '担当者へのお知らせ', counts, names, '失敗：' + e.message]);
        return;
      }
      sent += 1;
      g.notices.forEach(function (n) {
        var count = n.item.last ? n.item.last.count + 1 : 1;
        setCell_(listSheet, n.item.rowNo, idx['最後の通知'], formatLastNotice(n.stage, today, count, n.item.deadline));
      });
      logSheet.appendRow([now, dest, '担当者へのお知らせ', counts, names, '送信']);
    });

    // 4. まとめ役に1通（今日知らせたものがあるときだけ）。期限切れは、今日知らせていないものも含めて全件
    if (groups.length > 0) {
      var overdueAll = [];
      for (var i = 1; i < rows.length; i++) {
        var it = readItem(rows[i], idx, i + 1);
        if (isEmptyItem(it) || validateItem(it, settings, staff).length > 0) continue;
        if (it.status === D3.STATUS_DONE) continue;
        var left = daysBetween(today, it.deadline);
        if (left < 0) overdueAll.push({ item: it, left: left });
      }
      overdueAll.sort(function (a, b) { return a.left - b.left; });
      var mm = applyMode(buildManagerMail(groups, overdueAll, plan.errors.length, failedPeople, sheetUrl), settings.manager, settings.mode, myEmail);
      try {
        services.MailApp.sendEmail({ to: mm.to, subject: mm.subject, body: mm.body });
        sent += 1;
        logSheet.appendRow([now, 'まとめ役（' + describeTo_(settings.manager, mm.to) + '）', 'まとめ', '期限切れ' + overdueAll.length + '件', '', '送信']);
      } catch (e2) {
        notes.push({ message: 'まとめ役への送信に失敗しました：' + e2.message });
        logSheet.appendRow([now, 'まとめ役（' + describeTo_(settings.manager, mm.to) + '）', 'まとめ', '期限切れ' + overdueAll.length + '件', '', '失敗：' + e2.message]);
      }
    }

    writeCheck_(spreadsheet, plan.errors, notes);
    var parts = [];
    if (plan.notices.length === 0) parts.push('今日知らせるものはありません');
    else parts.push(sent + '通送りました（' + formatCounts(countGroups(plan.notices)) + '）');
    if (plan.rollovers.length > 0) parts.push('次の周期に切り替え' + plan.rollovers.length + '件');
    if (failedPeople.length > 0) parts.push('送信失敗' + failedPeople.length + '人');
    if (plan.errors.length > 0) parts.push('確認が必要な行' + plan.errors.length + '件');
    return { message: parts.join('。'), sent: sent };
  } finally {
    lock.releaseLock();
  }
}

/* ---------- メニュー・トリガー ---------- */

function services_() {
  return { MailApp: MailApp, LockService: LockService, Session: Session };
}

/** メニュー「今すぐチェックする」（土日の設定に関係なく動く） */
function checkFromMenu() {
  var result = runD3Check(SpreadsheetApp.getActiveSpreadsheet(), services_(), new Date(), { auto: false });
  SpreadsheetApp.getUi().alert(result.message);
}

/** 時間トリガーから毎朝呼ばれる（画面がないので、結果は実行ログに出す） */
function dailyCheck() {
  var result = runD3Check(SpreadsheetApp.getActiveSpreadsheet(), services_(), new Date(), { auto: true });
  console.log(result.message);
}

/** 毎朝のトリガーを作る（すでにあれば作らない）。戻り値は表示する一言 */
function enableDailyTrigger(scriptApp) {
  var exists = scriptApp.getProjectTriggers().some(function (t) { return t.getHandlerFunction() === D3.TRIGGER_HANDLER; });
  if (exists) return '毎朝の自動チェックはすでにオンです';
  scriptApp.newTrigger(D3.TRIGGER_HANDLER).timeBased().everyDays(1).atHour(D3.TRIGGER_HOUR).create();
  return '毎朝の自動チェックをオンにしました（毎朝' + D3.TRIGGER_HOUR + '時台に動きます）';
}

/** このデモの毎朝のトリガーだけを消す。戻り値は表示する一言 */
function disableDailyTrigger(scriptApp) {
  var n = 0;
  scriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === D3.TRIGGER_HANDLER) {
      scriptApp.deleteTrigger(t);
      n += 1;
    }
  });
  return n > 0 ? '毎朝の自動チェックをオフにしました' : '毎朝の自動チェックはもともとオフです';
}

function enableFromMenu() {
  SpreadsheetApp.getUi().alert(enableDailyTrigger(ScriptApp));
}

function disableFromMenu() {
  SpreadsheetApp.getUi().alert(disableDailyTrigger(ScriptApp));
}

/* ---------- シートを準備する ---------- */

/** 「設定」シートの見本（すべて架空） */
function settingsTemplate_() {
  var kv = [
    ['まとめ役のメールアドレス', 'soumu@example.com'],
    ['送信モード', 'テスト'],
    ['土日も送る', 'いいえ'],
    ['期限切れを知らせ直す間隔', D3.DEFAULT_RENOTIFY_DAYS]
  ];
  var kinds = [['免許・資格', 60], ['契約・保険', 60], ['点検・車検', 30]];
  var rows = [['項目', '値', '', '種類', '何日前から']];
  for (var i = 0; i < Math.max(kv.length, kinds.length); i++) {
    var a = kv[i] || ['', ''];
    var k = kinds[i] || ['', ''];
    rows.push([a[0], a[1], '', k[0], k[1]]);
  }
  return rows;
}

/** 「担当者」シートの見本（すべて架空） */
function staffTemplate_() {
  return [D3.STAFF_HEADER, ['佐藤', 'sato@example.com'], ['鈴木', 'suzuki@example.com'], ['高橋', 'takahashi@example.com']];
}

/** 「期限一覧」の見本。期限は今日から数えて置く（すぐ試せるように、期限切れ・7日以内・もうすぐ・まだ先をまぜる） */
function listTemplate_(today) {
  var at = function (days) { return new Date(today.getFullYear(), today.getMonth(), today.getDate() + days); };
  return [
    D3.LIST_HEADER,
    ['社用車（品川500あ0000）の車検', '点検・車検', at(-3), '鈴木', '未対応', '', '整備工場に連絡済み', ''],
    ['普通自動車免許（佐藤）', '免許・資格', at(5), '佐藤', '未対応', '', '', ''],
    ['ドメイン（example.com）の更新', '契約・保険', at(0), '佐藤', '未対応', '', '', ''],
    ['消防設備の点検', '点検・車検', at(20), '鈴木', '未対応', '', '', ''],
    ['事務所の火災保険', '契約・保険', at(40), '高橋', '未対応', '', '', ''],
    ['事務所の賃貸借契約', '契約・保険', at(10), '高橋', '手続き中', '', '更新の書類を返送待ち', ''],
    ['複合機のリース契約', '契約・保険', at(120), '高橋', '未対応', '', '', '']
  ];
}

/**
 * 「設定」「担当者」「期限一覧」を見本の値つきで作り、プルダウンと日付の表示形式をつける（あるシートは触らない）
 * services は { SpreadsheetApp }（プルダウンの規則を作るため）。戻り値は表示する一言
 */
function setupD3Sheets(spreadsheet, services, now) {
  var today = startOfDay_(now || new Date());
  var done = [];
  var put = function (name, values) {
    if (spreadsheet.getSheetByName(name)) return null;
    var sheet = spreadsheet.insertSheet(name);
    sheet.getRange(1, 1, values.length, values[0].length).setValues(values);
    done.push(name);
    return sheet;
  };
  var settingsSheet = put(D3.SHEET_SETTINGS, settingsTemplate_());
  put(D3.SHEET_STAFF, staffTemplate_());
  var list = put(D3.SHEET_LIST, listTemplate_(today));

  if (list) {
    var MAX = 500;
    var app = services.SpreadsheetApp;
    // 種類と担当者のプルダウンは、設定・担当者シートの範囲から選ぶ（あとで行を足しても選べる）
    var kindRange = spreadsheet.getSheetByName(D3.SHEET_SETTINGS).getRange('D2:D');
    var staffRange = spreadsheet.getSheetByName(D3.SHEET_STAFF).getRange('A2:A');
    list.getRange(2, 2, MAX, 1).setDataValidation(app.newDataValidation().requireValueInRange(kindRange, true).setAllowInvalid(false).build());
    list.getRange(2, 4, MAX, 1).setDataValidation(app.newDataValidation().requireValueInRange(staffRange, true).setAllowInvalid(false).build());
    list.getRange(2, 5, MAX, 1).setDataValidation(app.newDataValidation()
      .requireValueInList([D3.STATUS_TODO, D3.STATUS_DOING, D3.STATUS_DONE], true).setAllowInvalid(false).build());
    list.getRange(2, 3, MAX, 1).setNumberFormat('yyyy/mm/dd');
    list.getRange(2, 6, MAX, 1).setNumberFormat('yyyy/mm/dd');
  }
  if (settingsSheet) {
    var app2 = services.SpreadsheetApp;
    settingsSheet.getRange(3, 2, 1, 1).setDataValidation(app2.newDataValidation().requireValueInList(['テスト', '本番'], true).setAllowInvalid(false).build());
    settingsSheet.getRange(4, 2, 1, 1).setDataValidation(app2.newDataValidation().requireValueInList(['はい', 'いいえ'], true).setAllowInvalid(false).build());
  }
  return done.length > 0 ? done.join('・') + 'のシートを用意しました' : 'すべて用意済みです（何も変えていません）';
}

function setupFromMenu() {
  var msg = setupD3Sheets(SpreadsheetApp.getActiveSpreadsheet(), { SpreadsheetApp: SpreadsheetApp }, new Date());
  SpreadsheetApp.getUi().alert(msg);
}

function onOpen() {
  SpreadsheetApp.getUi()
    .createMenu('期限チェック')
    .addItem('シートを準備する', 'setupFromMenu')
    .addItem('今すぐチェックする', 'checkFromMenu')
    .addSeparator()
    .addItem('毎朝の自動チェックをオンにする', 'enableFromMenu')
    .addItem('毎朝の自動チェックをオフにする', 'disableFromMenu')
    .addToUi();
}
