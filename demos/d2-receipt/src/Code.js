/**
 * D2：フォームで受けた寄付・会費の領収書を、入金を確かめたら PDF で作って送る
 * 担当者が「申込み」シートの行に入金日を書いて「領収書を発行する」を押すと、
 * 番号を振り、Google ドキュメントのひな形から PDF を作って Drive に保存し、メールで送る。
 * 判定・整形は純粋な関数（テストしやすい）、シート・Drive・メールに触るのは runD2Issue / setupD2Sheets だけ。
 */

var D2 = {
  SHEET_SETTINGS: '設定',
  SHEET_LOG: '発行ログ',
  SHEET_CHECK: '確認',
  DEFAULT_FORM_SHEET: 'フォームの回答 1',
  // フォームの質問（列の見出し）
  FORM_HEADER: ['タイムスタンプ', 'お名前', 'メールアドレス', '種別', '金額', '領収書の宛名'],
  // 担当者が書く列と GAS が書く列（フォームの列の右に足す）
  STAFF_HEADER: ['入金日', '入金額', '再発行'],
  GAS_HEADER: ['領収書番号', '状態', '発行日時', 'PDF'],
  LOG_HEADER: ['発行日時', '番号', '再発行', '宛名', '種別', '金額', '送り先', '結果', 'PDF'],
  CHECK_HEADER: ['区分', '行', 'お名前', '内容'],
  STATUS_DONE: '発行済み',
  STATUS_FAILED: '送信失敗',
  STATUS_ERROR_PREFIX: 'エラー：',
  REISSUE_MARK: 'する',
  DEFAULT_LIMIT: 30,
  DEFAULT_WAIT_DAYS: 14,
  MIME_PDF: 'application/pdf',
  MIME_GDOC: 'application/vnd.google-apps.document',
  SETTING_KEYS: ['団体名', '所在地', '発行者', '申込みのシート名', '保存フォルダのURL', 'ひな形のURL',
    '送信モード', '1回の上限', '入金待ちの日数', 'メールの件名', 'メールの本文']
};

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

/** 印字する文字（名前・宛名・団体名）用：全角はそのまま残し、空白をまとめて前後を消すだけ */
function trimText(v) {
  if (isBlank_(v)) return '';
  return String(v).replace(/\s+/g, ' ').trim();
}

/** 金額のセルを数値にする。空なら null、読めなければ NaN（円未満も NaN） */
function toAmount(v) {
  if (isBlank_(v)) return null;
  if (typeof v === 'number') return Number.isInteger(v) ? v : NaN;
  var s = normalizeText(v).replace(/[¥￥,，円\s]/g, '').replace(/-$/, '');
  if (!/^-?\d+(\.\d+)?$/.test(s)) return NaN;
  var n = Number(s);
  return Number.isInteger(n) ? n : NaN;
}

/** メールアドレスの形が正しいか（空白は消してから見る） */
function isValidEmail(v) {
  var s = normalizeText(v);
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s);
}

/** 領収書に印字する金額 ¥5,000- */
function formatYen(n) {
  return '¥' + String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ',') + '-';
}

/** 宛名（空ならお名前）に「様」をつける */
function buildAddressee(addressee, name) {
  var a = trimText(addressee) || trimText(name);
  return a + ' 様';
}

/** 日付のセル（Date または 2027/1/5・2027-01-05・2027年1月5日）を Date（その日の0時）にする。読めなければ null */
function parseDate(v) {
  if (isBlank_(v)) return null;
  if (isDate_(v)) {
    if (isNaN(v.getTime())) return null;
    return new Date(v.getFullYear(), v.getMonth(), v.getDate());
  }
  var mt = normalizeText(v).match(/^(\d{4})[\/\-年](\d{1,2})[\/\-月](\d{1,2})日?/);
  if (!mt) return null;
  var y = Number(mt[1]), m = Number(mt[2]), d = Number(mt[3]);
  var date = new Date(y, m - 1, d);
  if (date.getMonth() !== m - 1 || date.getDate() !== d) return null;
  return date;
}

/** 2027年1月5日 */
function formatDateJa(d) {
  return d.getFullYear() + '年' + (d.getMonth() + 1) + '月' + d.getDate() + '日';
}

/** その日の0時 */
function startOfDay_(d) {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

/* ---------- 番号 ---------- */

/** 番号 'R2027-0003' から年と連番を取り出す。番号でなければ null */
function parseReceiptNumber(v) {
  var mt = normalizeText(v).match(/^R(\d{4})-(\d+)$/);
  return mt ? { year: Number(mt[1]), seq: Number(mt[2]) } : null;
}

/** 既にある番号（シートとログ）のうち、その年の最大＋1 の番号 */
function nextReceiptNumber(existing, year) {
  var max = 0;
  for (var i = 0; i < existing.length; i++) {
    var p = parseReceiptNumber(existing[i]);
    if (p && p.year === year && p.seq > max) max = p.seq;
  }
  var seq = String(max + 1);
  while (seq.length < 4) seq = '0' + seq;
  return 'R' + year + '-' + seq;
}

/* ---------- 申込みの行の読み取りと判定 ---------- */

/** 見出しの行から、列の名前 → 列の番号（0始まり）の対応を作る */
function headerIndex(header) {
  var idx = {};
  for (var i = 0; i < header.length; i++) {
    var h = normalizeText(header[i]);
    if (h && idx[h] === undefined) idx[h] = i;
  }
  return idx;
}

/** 1行を読みやすい形にする */
function readApplication(row, idx) {
  var get = function (name) { return idx[name] === undefined ? '' : row[idx[name]]; };
  return {
    timestamp: get('タイムスタンプ'),
    name: trimText(get('お名前')),
    email: normalizeText(get('メールアドレス')),
    kind: normalizeText(get('種別')),
    amountRaw: get('金額'),
    addressee: get('領収書の宛名'),
    paidOnRaw: get('入金日'),
    paidAmountRaw: get('入金額'),
    reissue: normalizeText(get('再発行')) === D2.REISSUE_MARK,
    number: normalizeText(get('領収書番号')),
    status: normalizeText(get('状態')),
    pdf: normalizeText(get('PDF'))
  };
}

/** 行の中身の誤り（メールの形・金額・種別・お名前）。なければ空の配列 */
function validateApplication(app, kinds) {
  var errors = [];
  if (!app.name) errors.push('お名前が空です');
  if (!isValidEmail(app.email)) errors.push('メールアドレスの形が正しくありません');
  if (kinds.indexOf(app.kind) < 0) errors.push('種別「' + app.kind + '」は設定の一覧にありません');
  var amount = toAmount(app.amountRaw);
  if (amount === null || isNaN(amount) || amount <= 0) errors.push('金額が正しくありません');
  if (!isBlank_(app.paidOnRaw) && !parseDate(app.paidOnRaw)) errors.push('入金日が読めません');
  if (!isBlank_(app.paidAmountRaw)) {
    var paid = toAmount(app.paidAmountRaw);
    if (paid === null || isNaN(paid) || paid <= 0) errors.push('入金額が正しくありません');
  }
  return errors;
}

/**
 * その行をどうするか
 * new：新しく発行／resend：同じ PDF でメールだけ送り直す／reissue：同じ番号で作り直す
 * waiting：入金待ち／done：発行済み（何もしない）／future：入金日が未来（発行しない）
 */
function decideAction(app, today) {
  if (app.number) {
    if (app.reissue) return 'reissue';
    if (app.status === D2.STATUS_FAILED) return 'resend';
    return 'done';
  }
  if (isBlank_(app.paidOnRaw)) return 'waiting';
  var paidOn = parseDate(app.paidOnRaw);
  if (paidOn && paidOn.getTime() > startOfDay_(today).getTime()) return 'future';
  return 'new';
}

/**
 * 申込みの全行から、処理する仕事と「確認」に出す内容を決める（純粋な関数。番号はまだ振らない）
 * rows は見出しを除いた行、firstRow はシートの行番号（見出しの次の行＝2）
 */
function planIssues(rows, idx, settings, now) {
  var jobs = [], errors = [], notices = [], waiting = [];
  var today = startOfDay_(now);
  for (var i = 0; i < rows.length; i++) {
    var rowNo = i + 2;
    var app = readApplication(rows[i], idx);
    if (!app.name && !app.email && isBlank_(app.amountRaw)) continue; // 空の行
    var action = decideAction(app, now);
    if (action === 'done') continue;
    var errs = validateApplication(app, settings.kinds);
    if (action === 'reissue' && !parseDate(app.paidOnRaw) && errs.indexOf('入金日が読めません') < 0) {
      errs.push('入金日が空です');
    }
    if (errs.length > 0) {
      errors.push({ row: rowNo, name: app.name, message: errs.join('／'), action: action });
      continue;
    }
    if (action === 'waiting') {
      var ts = parseDate(app.timestamp);
      if (ts) {
        var days = Math.floor((today.getTime() - ts.getTime()) / 86400000);
        if (days >= settings.waitDays) {
          waiting.push({ row: rowNo, name: app.name, message: '申込みから' + days + '日たっても入金日がありません' });
        }
      }
      continue;
    }
    if (action === 'future') {
      notices.push({ row: rowNo, name: app.name, message: '入金日が未来の日付です（発行していません）' });
      continue;
    }
    var amount = toAmount(app.amountRaw);
    var paid = toAmount(app.paidAmountRaw);
    var finalAmount = paid === null ? amount : paid;
    if (paid !== null && paid !== amount) {
      notices.push({ row: rowNo, name: app.name, message: '申込みの金額（' + formatYen(amount) + '）と入金額（' + formatYen(paid) + '）が違います。入金額で発行しました' });
    }
    jobs.push({
      row: rowNo,
      action: action,
      name: app.name,
      email: app.email,
      kind: app.kind,
      amount: finalAmount,
      addressee: buildAddressee(app.addressee, app.name),
      paidOn: parseDate(app.paidOnRaw),
      number: app.number,
      pdf: app.pdf
    });
  }
  return { jobs: jobs, errors: errors, notices: notices, waiting: waiting };
}

/* ---------- 差し込み・ファイル名・メール（純粋な関数） ---------- */

/** ひな形に差し込む値 */
function buildPlaceholders(job, settings, issuedAt, reissueCount) {
  return {
    宛名: job.addressee,
    金額: formatYen(job.amount),
    入金日: formatDateJa(job.paidOn),
    但し書き: settings.notes[job.kind] || '',
    番号: job.number,
    発行日: formatDateJa(issuedAt),
    団体名: settings.org,
    所在地: settings.address,
    発行者: settings.issuer,
    再発行: reissueCount > 0 ? '（再発行）' : ''
  };
}

/** PDF のファイル名。R2027-0001_山田花子様.pdf ／ R2027-0001_再発行1_株式会社サンプル様.pdf */
function buildFileName(number, reissueCount, addressee) {
  var who = String(addressee).replace(/[\\\/:*?"<>|]/g, '').replace(/\s+/g, '');
  return number + '_' + (reissueCount > 0 ? '再発行' + reissueCount + '_' : '') + who + '.pdf';
}

/** 文章の {宛名}・{金額}・{番号} を差し込む */
function fillText(template, values) {
  return String(template).replace(/\{([^{}]+)\}/g, function (all, key) {
    return Object.prototype.hasOwnProperty.call(values, key) ? values[key] : all;
  });
}

/** 送るメール。テストモードでは自分あてにし、件名の頭に [テスト] をつける */
function buildMail(job, settings, myEmail) {
  var values = { 宛名: job.addressee, 金額: formatYen(job.amount), 番号: job.number, 団体名: settings.org };
  var test = settings.mode === 'テスト';
  return {
    to: test ? myEmail : job.email,
    subject: (test ? '[テスト] ' : '') + fillText(settings.subject, values),
    body: (test ? '（テストモードです。本番では ' + job.email + ' に送ります）\n\n' : '') + fillText(settings.body, values),
    name: settings.org
  };
}

/** 発行ログの中で、その番号を何回再発行したか */
function countReissues(logRows, number) {
  var max = 0;
  for (var i = 0; i < logRows.length; i++) {
    if (normalizeText(logRows[i][1]) === number) {
      var n = Number(logRows[i][2]) || 0;
      if (n > max) max = n;
    }
  }
  return max;
}

/** 「確認」シートの行 */
function buildCheckRows(errors, notices, waiting) {
  var rows = [D2.CHECK_HEADER];
  var add = function (label, list) {
    for (var i = 0; i < list.length; i++) rows.push([label, list[i].row, list[i].name, list[i].message]);
  };
  add('エラー', errors);
  add('注意', notices);
  add('入金待ち', waiting);
  if (rows.length === 1) rows.push(['', '', '', '問題はありません']);
  return rows;
}

/** 終わったときに出す一言 */
function buildSummaryMessage(counts, remaining, quotaStopped) {
  var msg = counts.new + '件発行、送り直し' + counts.resend + '、再発行' + counts.reissue +
    '、送信失敗' + counts.failed + '、エラー' + counts.error;
  if (quotaStopped) msg += '。メールの1日の送信数の上限に近いため、残り' + remaining + '件は止めました（明日以降に押してください）';
  else if (remaining > 0) msg += '。残り' + remaining + '件は、もう一度押すと続きから処理します';
  return msg;
}

/* ---------- 設定 ---------- */

/** URL から Drive の ID を取り出す（ID そのものでもよい） */
function idFromUrl(url) {
  var s = normalizeText(url);
  var mt = s.match(/\/(?:d|folders)\/([A-Za-z0-9_-]+)/) || s.match(/[?&]id=([A-Za-z0-9_-]+)/);
  if (mt) return mt[1];
  return /^[A-Za-z0-9_-]{10,}$/.test(s) ? s : '';
}

/** 「設定」シートの値を読む。A〜B 列が項目と値、D〜E 列が種別と但し書き */
function readSettings(values) {
  var kv = {}, kinds = [], notes = {};
  for (var i = 1; i < values.length; i++) {
    var r = values[i];
    var k = normalizeText(r[0]);
    if (k) kv[k] = r[1];
    var kind = normalizeText(r[3]);
    if (kind) {
      kinds.push(kind);
      notes[kind] = normalizeText(r[4]);
    }
  }
  var limit = Number(normalizeText(kv['1回の上限']));
  var wait = Number(normalizeText(kv['入金待ちの日数']));
  return {
    org: trimText(kv['団体名']),
    address: trimText(kv['所在地']),
    issuer: trimText(kv['発行者']),
    formSheet: normalizeText(kv['申込みのシート名']) || D2.DEFAULT_FORM_SHEET,
    folderId: idFromUrl(kv['保存フォルダのURL']),
    templateId: idFromUrl(kv['ひな形のURL']),
    mode: normalizeText(kv['送信モード']),
    limit: limit > 0 ? Math.floor(limit) : D2.DEFAULT_LIMIT,
    waitDays: wait > 0 ? Math.floor(wait) : D2.DEFAULT_WAIT_DAYS,
    subject: isBlank_(kv['メールの件名']) ? '' : String(kv['メールの件名']),
    body: isBlank_(kv['メールの本文']) ? '' : String(kv['メールの本文']),
    kinds: kinds,
    notes: notes
  };
}

/** 設定の誤り（発行を始める前に止める理由）。なければ空の配列 */
function validateSettings(s) {
  var errors = [];
  if (!s.folderId) errors.push('保存フォルダのURL');
  if (!s.templateId) errors.push('ひな形のURL');
  if (s.mode !== 'テスト' && s.mode !== '本番') errors.push('送信モード（テスト／本番）');
  if (!s.subject) errors.push('メールの件名');
  if (!s.body) errors.push('メールの本文');
  if (s.kinds.length === 0) errors.push('種別の一覧');
  return errors;
}

/* ---------- シート・Drive・メールに触る部分（薄く保つ） ---------- */

/** シートの値（空のシートは []） */
function sheetValues_(sheet) {
  var v = sheet.getDataRange().getValues();
  return v.length === 1 && v[0].every(isBlank_) ? [] : v;
}

/** フォルダの中の年のフォルダ（なければ作る） */
function yearFolder_(folder, year) {
  var it = folder.getFoldersByName(String(year));
  return it.hasNext() ? it.next() : folder.createFolder(String(year));
}

/**
 * 本文の差し込み位置を、値をそのまま（$ や \ も文字として）入れ替える。
 * replaceText の置き換え文字は特別な意味を持つ記号があるので使わない
 */
function replaceLiteral_(body, pattern, value) {
  var found = body.findText(pattern);
  while (found) {
    var text = found.getElement().asText();
    var start = found.getStartOffset();
    text.deleteText(start, found.getEndOffsetInclusive());
    if (value !== '') text.insertText(start, value);
    found = body.findText(pattern);
  }
}

/** ひな形をコピーして差し込み、PDF にして年のフォルダに保存する。一時的な文書は消す */
function createPdf_(services, templateFile, folder, fileName, values) {
  var copy = templateFile.makeCopy('作業中_' + fileName, folder);
  try {
    var doc = services.DocumentApp.openById(copy.getId());
    var body = doc.getBody();
    for (var key in values) replaceLiteral_(body, '\\{\\{' + key + '\\}\\}', String(values[key]));
    doc.saveAndClose();
    var blob = copy.getAs(D2.MIME_PDF).setName(fileName);
    return folder.createFile(blob);
  } finally {
    copy.setTrashed(true);
  }
}

/** 申込みシートの1行の、指定した列に値を書く */
function writeCells_(sheet, rowNo, idx, values) {
  for (var name in values) {
    if (idx[name] !== undefined) sheet.getRange(rowNo, idx[name] + 1, 1, 1).setValues([[values[name]]]);
  }
}

/**
 * 領収書を発行する本体。services は { DriveApp, DocumentApp, MailApp, LockService, Session }
 * 戻り値 { message, counts }
 */
function runD2Issue(spreadsheet, services, now) {
  now = now || new Date();
  var lock = services.LockService.getScriptLock();
  if (!lock.tryLock(10000)) return { message: 'ほかの人が処理中です。少し待ってからもう一度押してください' };
  try {
    var settingsSheet = spreadsheet.getSheetByName(D2.SHEET_SETTINGS);
    if (!settingsSheet) return { message: '「設定」シートがありません。メニューの「シートを準備する」を先に押してください' };
    var settings = readSettings(sheetValues_(settingsSheet));
    var bad = validateSettings(settings);
    if (bad.length > 0) return { message: '設定を確かめてください：' + bad.join('、') };
    var formSheet = spreadsheet.getSheetByName(settings.formSheet);
    if (!formSheet) return { message: '申込みのシート「' + settings.formSheet + '」がありません' };

    var folder, templateFile;
    try {
      folder = services.DriveApp.getFolderById(settings.folderId);
      templateFile = services.DriveApp.getFileById(settings.templateId);
    } catch (e) {
      return { message: '保存フォルダかひな形を開けません。設定の URL と共有を確かめてください' };
    }
    if (templateFile.getMimeType() !== D2.MIME_GDOC) {
      return { message: 'ひな形の URL が Google ドキュメントではありません' };
    }
    var myEmail = services.Session.getEffectiveUser().getEmail();
    if (settings.mode === 'テスト' && !myEmail) {
      return { message: 'テストモードの送り先（自分のメールアドレス）が分かりません。スクリプトの持ち主のアカウントで押してください' };
    }

    var values = sheetValues_(formSheet);
    if (values.length === 0) return { message: '申込みのシートが空です' };
    var idx = headerIndex(values[0]);
    var missing = D2.STAFF_HEADER.concat(D2.GAS_HEADER).filter(function (h) { return idx[h] === undefined; });
    if (missing.length > 0) return { message: '申込みのシートに列がありません：' + missing.join('、') + '。「シートを準備する」を押してください' };

    var logSheet = spreadsheet.getSheetByName(D2.SHEET_LOG) || spreadsheet.insertSheet(D2.SHEET_LOG);
    var logRows = sheetValues_(logSheet);
    if (logRows.length === 0) {
      logSheet.appendRow(D2.LOG_HEADER);
      logRows = [D2.LOG_HEADER];
    }

    var plan = planIssues(values.slice(1), idx, settings, now);
    var counts = { new: 0, resend: 0, reissue: 0, failed: 0, error: plan.errors.length };

    // 新しく発行する行のエラーは状態の列にも書く（番号のある行は「確認」だけ）
    for (var e = 0; e < plan.errors.length; e++) {
      if (plan.errors[e].action === 'new') {
        writeCells_(formSheet, plan.errors[e].row, idx, { 状態: D2.STATUS_ERROR_PREFIX + plan.errors[e].message });
      }
    }

    var quota = services.MailApp.getRemainingDailyQuota();
    var max = Math.min(settings.limit, quota);
    var todo = plan.jobs.slice(0, Math.max(max, 0));
    var remaining = plan.jobs.length - todo.length;
    var quotaStopped = remaining > 0 && quota < settings.limit;

    // 既にある番号（シートとログ）。このあと振った番号も足していく
    var numbers = [];
    for (var r = 1; r < values.length; r++) numbers.push(values[r][idx['領収書番号']]);
    for (var l = 1; l < logRows.length; l++) numbers.push(logRows[l][1]);

    for (var j = 0; j < todo.length; j++) {
      var job = todo[j];
      var reissueCount = 0;
      var pdfFile;
      var assigned = false;
      try {
        if (job.action === 'new') {
          job.number = nextReceiptNumber(numbers, job.paidOn.getFullYear());
          numbers.push(job.number);
          assigned = true;
        }
        if (job.action === 'reissue') reissueCount = countReissues(logRows, job.number) + 1;
        else if (job.action === 'resend') reissueCount = countReissues(logRows, job.number);

        if (job.action === 'resend') {
          var pdfId = idFromUrl(job.pdf);
          if (!pdfId) throw new Error('送り直す PDF が見つかりません。「再発行」を選んで押してください');
          pdfFile = services.DriveApp.getFileById(pdfId);
        } else {
          var name = buildFileName(job.number, reissueCount, job.addressee);
          var values2 = buildPlaceholders(job, settings, now, reissueCount);
          // 年のフォルダは番号の年（再発行で入金日が直されても、同じ番号は同じフォルダ）
          pdfFile = createPdf_(services, templateFile, yearFolder_(folder, parseReceiptNumber(job.number).year), name, values2);
        }
      } catch (prepErr) {
        // この行だけ飛ばす。新しい番号はまだどこにも書いていないので、取り消して次の行に使う
        if (assigned) numbers.pop();
        var msg = (prepErr && prepErr.message) || String(prepErr);
        plan.errors.push({ row: job.row, name: job.name, message: 'PDF を作れませんでした：' + msg, action: job.action });
        if (job.action === 'new') writeCells_(formSheet, job.row, idx, { 状態: D2.STATUS_ERROR_PREFIX + 'PDF を作れませんでした' });
        counts.error++;
        continue;
      }

      // メールを送ったら、すぐにこの行の状態を書く（途中で止まっても、次に押したとき二重に送らないため）
      var mail = buildMail(job, settings, myEmail);
      var ok = true;
      var failReason = '';
      try {
        services.MailApp.sendEmail({
          to: mail.to, subject: mail.subject, body: mail.body, name: mail.name,
          attachments: [pdfFile.getAs(D2.MIME_PDF)]
        });
      } catch (err) {
        ok = false;
        failReason = String((err && err.message) || err).slice(0, 100);
      }

      var cells = { 領収書番号: job.number, 状態: ok ? D2.STATUS_DONE : D2.STATUS_FAILED, 発行日時: now, PDF: pdfFile.getUrl() };
      if (job.action !== 'resend') cells['再発行'] = ''; // 初めての発行で「する」が選ばれていても、次に押したとき再発行しない
      writeCells_(formSheet, job.row, idx, cells);

      var result = !ok ? '送信失敗（' + failReason + '）' : job.action === 'resend' ? '送り直し' : job.action === 'reissue' ? '再発行' : '発行';
      var logRow = [now, job.number, reissueCount, job.addressee, job.kind, job.amount, mail.to, result, pdfFile.getUrl()];
      logSheet.appendRow(logRow);
      logRows.push(logRow);

      if (!ok) counts.failed++;
      else counts[job.action]++;
    }

    var check = spreadsheet.getSheetByName(D2.SHEET_CHECK) || spreadsheet.insertSheet(D2.SHEET_CHECK);
    var checkRows = buildCheckRows(plan.errors, plan.notices, plan.waiting);
    check.clearContents();
    check.getRange(1, 1, checkRows.length, checkRows[0].length).setValues(checkRows);

    return { message: buildSummaryMessage(counts, remaining, quotaStopped), counts: counts };
  } finally {
    lock.releaseLock();
  }
}

/** メニューから呼ばれる */
function issueFromMenu() {
  var result = runD2Issue(SpreadsheetApp.getActiveSpreadsheet(), {
    DriveApp: DriveApp, DocumentApp: DocumentApp, MailApp: MailApp, LockService: LockService, Session: Session
  }, new Date());
  SpreadsheetApp.getUi().alert(result.message);
}

/* ---------- シートを準備する ---------- */

/** 「設定」シートの見本の値（すべて架空） */
function settingsTemplate_() {
  var kv = [
    ['団体名', '（架空）みどり地域ネットワーク'],
    ['所在地', '〇〇県〇〇市みどり町1-2-3'],
    ['発行者', '会計担当'],
    ['申込みのシート名', D2.DEFAULT_FORM_SHEET],
    ['保存フォルダのURL', ''],
    ['ひな形のURL', ''],
    ['送信モード', 'テスト'],
    ['1回の上限', D2.DEFAULT_LIMIT],
    ['入金待ちの日数', D2.DEFAULT_WAIT_DAYS],
    ['メールの件名', '【{団体名}】領収書（{番号}）をお送りします'],
    ['メールの本文', '{宛名}\n\nこのたびはご入金いただき、ありがとうございました。\n{金額} の領収書（{番号}）を PDF でお送りします。\n\n{団体名}']
  ];
  var kinds = [['寄付', 'ご寄付として'], ['年会費', '2027年度 年会費として']];
  var rows = [['項目', '値', '', '種別', '但し書き']];
  for (var i = 0; i < kv.length; i++) {
    var k = kinds[i] || ['', ''];
    rows.push([kv[i][0], kv[i][1], '', k[0], k[1]]);
  }
  return rows;
}

/** 領収書のひな形（Google ドキュメント）を作る。差し込み位置は {{…}} */
function createTemplateDoc_(services, folder) {
  var doc = services.DocumentApp.create('D2 領収書のひな形');
  var body = doc.getBody();
  var lines = [
    '領収書　{{再発行}}',
    'No. {{番号}}　　発行日 {{発行日}}',
    '',
    '{{宛名}}',
    '',
    '金額　{{金額}}',
    '但し　{{但し書き}}（{{入金日}} ご入金分）',
    '上記の金額を正に領収いたしました。',
    '',
    '{{団体名}}',
    '{{所在地}}',
    '{{発行者}}'
  ];
  for (var i = 0; i < lines.length; i++) body.appendParagraph(lines[i]);
  doc.saveAndClose();
  var file = services.DriveApp.getFileById(doc.getId());
  file.moveTo(folder);
  return file;
}

/**
 * 「設定」シート・申込みシートの列・保存フォルダ・ひな形を用意する（あるものは触らない）
 * 戻り値は表示する一言
 */
function setupD2Sheets(spreadsheet, services) {
  var done = [];
  var settingsSheet = spreadsheet.getSheetByName(D2.SHEET_SETTINGS);
  if (!settingsSheet) {
    settingsSheet = spreadsheet.insertSheet(D2.SHEET_SETTINGS);
    var tpl = settingsTemplate_();
    settingsSheet.getRange(1, 1, tpl.length, tpl[0].length).setValues(tpl);
    done.push('設定シート');
  }
  var settingsValues = sheetValues_(settingsSheet);
  var settings = readSettings(settingsValues);
  // 項目の行の値を書く。項目の行がなければ下に足す
  var writeSetting = function (key, value) {
    for (var i = 1; i < settingsValues.length; i++) {
      if (normalizeText(settingsValues[i][0]) === key) {
        settingsSheet.getRange(i + 1, 2, 1, 1).setValues([[value]]);
        return;
      }
    }
    settingsSheet.appendRow([key, value]);
    settingsValues.push([key, value]);
  };

  var folder = null;
  if (!settings.folderId) {
    folder = services.DriveApp.createFolder('D2 領収書');
    writeSetting('保存フォルダのURL', folder.getUrl());
    done.push('保存フォルダ');
  }
  if (!settings.templateId) {
    folder = folder || services.DriveApp.getFolderById(settings.folderId);
    var file = createTemplateDoc_(services, folder);
    writeSetting('ひな形のURL', file.getUrl());
    done.push('領収書のひな形');
  }

  var formSheet = spreadsheet.getSheetByName(settings.formSheet);
  if (!formSheet) {
    formSheet = spreadsheet.insertSheet(settings.formSheet);
    formSheet.getRange(1, 1, 1, D2.FORM_HEADER.length).setValues([D2.FORM_HEADER]);
    done.push('申込みシート（フォームなしで試す用）');
  }
  var header = sheetValues_(formSheet)[0] || [];
  var idx = headerIndex(header);
  var add = D2.STAFF_HEADER.concat(D2.GAS_HEADER).filter(function (h) { return idx[h] === undefined; });
  if (add.length > 0) {
    var lastCol = header.length;
    while (lastCol > 0 && isBlank_(header[lastCol - 1])) lastCol--;
    formSheet.getRange(1, lastCol + 1, 1, add.length).setValues([add]);
    done.push('申込みシートの列（' + add.join('・') + '）');
  }
  return done.length > 0 ? done.join('、') + 'を用意しました' : 'すべて用意済みです（何も変えていません）';
}

function setupFromMenu() {
  var msg = setupD2Sheets(SpreadsheetApp.getActiveSpreadsheet(), { DriveApp: DriveApp, DocumentApp: DocumentApp });
  SpreadsheetApp.getUi().alert(msg);
}

function onOpen() {
  SpreadsheetApp.getUi()
    .createMenu('領収書')
    .addItem('シートを準備する', 'setupFromMenu')
    .addItem('領収書を発行する', 'issueFromMenu')
    .addToUi();
}
