/**
 * D0：副業の収支・作業時間の管理シート
 * 「作業記録」「収支」「設定」を読み、「月次集計」「案件別」「エラー」を作り直す。
 * 計算・判定は純粋な関数（テストしやすい）、シートの読み書きは runD0Summary / setupD0Sheets だけで行う。
 */

var D0 = {
  SHEET_WORK: '作業記録',
  SHEET_LEDGER: '収支',
  SHEET_SETTINGS: '設定',
  SHEET_MONTHLY: '月次集計',
  SHEET_PROJECT: '案件別',
  SHEET_ERRORS: 'エラー',
  STEPS: ['提案', 'ヒアリング', '実装', 'テスト', '説明・納品', '修正', '学習'],
  KINDS: ['売上', '経費'],
  CHANNELS: ['ココナラ', 'CrowdWorks', 'その他'],
  WORK_HEADER: ['日付', '案件名', '工程', '開始', '終了', '時間', 'メモ'],
  LEDGER_HEADER: ['日付', '種類', '窓口', '案件名', '金額', '手数料', 'メモ'],
  SETTINGS_HEADER: ['月', '目標利益'],
  MAX_MINUTES: 16 * 60,
  NO_VALUE: '—'
};

/* ---------- 値の読み取り（純粋な関数） ---------- */

/** 空のセルか */
function isBlank_(v) {
  return v === '' || v === null || v === undefined || (typeof v === 'string' && v.trim() === '');
}

/** 日付のセル（Date または「2027/01/05」「2027-01-05」）を 'YYYY-MM' にする。読めなければ null */
function toMonthKey(v) {
  var y, m;
  if (v instanceof Date || Object.prototype.toString.call(v) === '[object Date]') {
    if (isNaN(v.getTime())) return null;
    y = v.getFullYear();
    m = v.getMonth() + 1;
  } else if (typeof v === 'string') {
    var mt = v.trim().match(/^(\d{4})[\/\-年](\d{1,2})[\/\-月](\d{1,2})日?$/);
    if (!mt) return null;
    y = Number(mt[1]);
    m = Number(mt[2]);
    if (m < 1 || m > 12) return null;
  } else {
    return null;
  }
  return y + '-' + (m < 10 ? '0' : '') + m;
}

/** 時刻のセル（Date・「21:30」・1日を1とした小数）を、0時からの分にする。読めなければ null */
function toMinutes(v) {
  if (v instanceof Date || Object.prototype.toString.call(v) === '[object Date]') {
    if (isNaN(v.getTime())) return null;
    return v.getHours() * 60 + v.getMinutes();
  }
  if (typeof v === 'number') {
    if (v < 0 || v >= 1) return null;
    return Math.round(v * 24 * 60);
  }
  if (typeof v === 'string') {
    var mt = v.trim().match(/^(\d{1,2})[:：](\d{2})(?::\d{2})?$/);
    if (!mt) return null;
    var h = Number(mt[1]);
    var mi = Number(mt[2]);
    if (h > 23 || mi > 59) return null;
    return h * 60 + mi;
  }
  return null;
}

/** 開始・終了（分）から作業時間（分）を出す。終了が開始より前なら日付をまたいだとみなす */
function durationMinutes(start, end) {
  var d = end - start;
  if (d < 0) d += 24 * 60;
  return d;
}

/** 金額のセル（数値・「10,000円」）を数値にする。空なら null、読めなければ NaN */
function toAmount(v) {
  if (isBlank_(v)) return null;
  if (typeof v === 'number') return v;
  var n = Number(String(v).replace(/[,，円¥\s]/g, ''));
  return isFinite(n) ? n : NaN;
}

/** 時間（時）を小数2桁に丸める */
function roundHours_(minutes) {
  return Math.round((minutes / 60) * 100) / 100;
}

/* ---------- 入力シートの解釈（純粋な関数） ---------- */

/**
 * 作業記録（見出しつきの2次元配列）を読む
 * @return {{entries: Array<Object>, errors: Array<Array<*>>, hours: Array<Array<*>>}}
 *   hours は「時間」列に書く値（行ごと。エラーや空行は ''）
 */
function parseWorkLog(values) {
  var entries = [];
  var errors = [];
  var hours = [];
  for (var i = 1; i < values.length; i++) {
    var r = values[i];
    var rowNo = i + 1;
    if ([r[0], r[1], r[2], r[3], r[4]].every(isBlank_)) {
      hours.push(['']);
      continue;
    }
    var problems = [];
    var month = toMonthKey(r[0]);
    if (!month) problems.push('日付が読めません');
    var project = isBlank_(r[1]) ? '' : String(r[1]).trim();
    if (!project) problems.push('案件名が空です');
    var step = isBlank_(r[2]) ? '' : String(r[2]).trim();
    if (D0.STEPS.indexOf(step) < 0) problems.push('工程は「' + D0.STEPS.join('・') + '」のどれかにしてください');
    var start = toMinutes(r[3]);
    var end = toMinutes(r[4]);
    if (start === null) problems.push('開始の時刻が読めません');
    if (end === null) problems.push('終了の時刻が読めません');
    var minutes = null;
    if (start !== null && end !== null) {
      minutes = durationMinutes(start, end);
      if (minutes === 0) problems.push('開始と終了が同じです');
      else if (minutes > D0.MAX_MINUTES) problems.push('1回の作業が16時間を超えています（入力ミスではありませんか）');
    }
    if (problems.length) {
      errors.push([D0.SHEET_WORK, rowNo, problems.join('／')]);
      hours.push(['']);
      continue;
    }
    entries.push({ row: rowNo, month: month, project: project, step: step, minutes: minutes });
    hours.push([roundHours_(minutes)]);
  }
  return { entries: entries, errors: errors, hours: hours };
}

/** 収支（見出しつきの2次元配列）を読む */
function parseLedger(values) {
  var entries = [];
  var errors = [];
  for (var i = 1; i < values.length; i++) {
    var r = values[i];
    var rowNo = i + 1;
    if ([r[0], r[1], r[2], r[3], r[4], r[5]].every(isBlank_)) continue;
    var problems = [];
    var month = toMonthKey(r[0]);
    if (!month) problems.push('日付が読めません');
    var kind = isBlank_(r[1]) ? '' : String(r[1]).trim();
    if (D0.KINDS.indexOf(kind) < 0) problems.push('種類は「売上」か「経費」にしてください');
    var channel = isBlank_(r[2]) ? '' : String(r[2]).trim();
    if (kind === '売上' && D0.CHANNELS.indexOf(channel) < 0) problems.push('売上の行は窓口（' + D0.CHANNELS.join('・') + '）を選んでください');
    var project = isBlank_(r[3]) ? '' : String(r[3]).trim();
    var amount = toAmount(r[4]);
    if (amount === null) problems.push('金額が空です');
    else if (isNaN(amount) || amount < 0) problems.push('金額は0以上の数値にしてください');
    var fee = toAmount(r[5]);
    if (fee !== null && (isNaN(fee) || fee < 0)) problems.push('手数料は0以上の数値にしてください');
    if (kind === '経費' && fee !== null && fee !== 0) problems.push('経費の行には手数料を書きません');
    if (problems.length) {
      errors.push([D0.SHEET_LEDGER, rowNo, problems.join('／')]);
      continue;
    }
    entries.push({ row: rowNo, month: month, kind: kind, channel: channel, project: project, amount: amount, fee: fee || 0 });
  }
  return { entries: entries, errors: errors };
}

/** 設定（見出しつき）を { 'YYYY-MM': 目標 } にする。読めない行はエラーに入れる */
function parseTargets(values) {
  var targets = {};
  var errors = [];
  for (var i = 1; i < (values || []).length; i++) {
    var r = values[i];
    if (isBlank_(r[0]) && isBlank_(r[1])) continue;
    var key = typeof r[0] === 'string' ? r[0].trim() : (toMonthKey(r[0]) || '');
    var amount = toAmount(r[1]);
    if (!/^\d{4}-\d{2}$/.test(key) || amount === null || isNaN(amount)) {
      errors.push([D0.SHEET_SETTINGS, i + 1, '月は「2027-01」の形、目標利益は数値にしてください']);
      continue;
    }
    targets[key] = amount;
  }
  return { targets: targets, errors: errors };
}

/* ---------- 集計（純粋な関数） ---------- */

/** 月次集計の表（見出しつき）を作る */
function buildMonthlyRows(work, ledger, targets) {
  var byMonth = {};
  function get(m) {
    if (!byMonth[m]) byMonth[m] = { sales: 0, fee: 0, expense: 0, minutes: 0 };
    return byMonth[m];
  }
  work.forEach(function (w) { get(w.month).minutes += w.minutes; });
  ledger.forEach(function (l) {
    var b = get(l.month);
    if (l.kind === '売上') { b.sales += l.amount; b.fee += l.fee; } else { b.expense += l.amount; }
  });
  var rows = [['月', '売上', '手数料', '経費', '利益', '作業時間', '実質時給', '累計利益', '目標', '目標との差']];
  var cumulative = 0;
  Object.keys(byMonth).sort().forEach(function (m) {
    var b = byMonth[m];
    var profit = b.sales - b.fee - b.expense;
    cumulative += profit;
    var target = targets && Object.prototype.hasOwnProperty.call(targets, m) ? targets[m] : '';
    rows.push([
      m, b.sales, b.fee, b.expense, profit, roundHours_(b.minutes),
      b.minutes > 0 ? Math.round(profit / (b.minutes / 60)) : D0.NO_VALUE,
      cumulative, target, target === '' ? '' : profit - target
    ]);
  });
  return rows;
}

/** 案件別の表（見出しつき）を作る。並びは作業記録・収支に初めて出てきた順 */
function buildProjectRows(work, ledger) {
  var order = [];
  var data = {};
  function get(p) {
    if (!data[p]) {
      data[p] = { minutes: {}, total: 0, profit: 0 };
      order.push(p);
    }
    return data[p];
  }
  work.forEach(function (w) {
    var d = get(w.project);
    d.minutes[w.step] = (d.minutes[w.step] || 0) + w.minutes;
    d.total += w.minutes;
  });
  ledger.forEach(function (l) {
    if (!l.project) return;
    var d = get(l.project);
    d.profit += l.kind === '売上' ? l.amount - l.fee : -l.amount;
  });
  var rows = [['案件名'].concat(D0.STEPS, ['合計時間', '利益', '実質時給'])];
  order.forEach(function (p) {
    var d = data[p];
    var row = [p];
    D0.STEPS.forEach(function (s) { row.push(roundHours_(d.minutes[s] || 0)); });
    row.push(roundHours_(d.total), d.profit, d.total > 0 ? Math.round(d.profit / (d.total / 60)) : D0.NO_VALUE);
    rows.push(row);
  });
  return rows;
}

/** エラーの表（見出しつき）を作る */
function buildErrorRows(errors) {
  var rows = [['シート', '行', '内容']];
  if (!errors.length) rows.push(['', '', 'エラーはありません']);
  return rows.concat(errors);
}

/* ---------- シートの読み書き（GAS から呼ぶ入口） ---------- */

/** 表を書き出す（シートがなければ作る） */
function writeTable_(ss, name, rows) {
  var sheet = ss.getSheetByName(name) || ss.insertSheet(name);
  sheet.clearContents();
  sheet.getRange(1, 1, rows.length, rows[0].length).setValues(rows);
  return sheet;
}

/**
 * 集計する（メニュー「自動化」→「集計する」）
 * @param {GoogleAppsScript.Spreadsheet.Spreadsheet=} spreadsheet テストでは偽物を渡す
 * @return {{work: number, ledger: number, errors: number}} 集計した行数とエラーの数
 */
function runD0Summary(spreadsheet) {
  var ss = spreadsheet && typeof spreadsheet.getSheetByName === 'function' ? spreadsheet : SpreadsheetApp.getActiveSpreadsheet();
  var workSheet = ss.getSheetByName(D0.SHEET_WORK);
  var ledgerSheet = ss.getSheetByName(D0.SHEET_LEDGER);
  if (!workSheet || !ledgerSheet) {
    throw new Error('「' + D0.SHEET_WORK + '」と「' + D0.SHEET_LEDGER + '」のシートが必要です。メニュー「自動化」→「シートを準備する」で作ってください');
  }
  var settingsSheet = ss.getSheetByName(D0.SHEET_SETTINGS);

  var work = parseWorkLog(workSheet.getDataRange().getValues());
  var ledger = parseLedger(ledgerSheet.getDataRange().getValues());
  var settings = parseTargets(settingsSheet ? settingsSheet.getDataRange().getValues() : []);

  if (work.hours.length) {
    workSheet.getRange(2, 6, work.hours.length, 1).setValues(work.hours);
  }
  writeTable_(ss, D0.SHEET_MONTHLY, buildMonthlyRows(work.entries, ledger.entries, settings.targets));
  writeTable_(ss, D0.SHEET_PROJECT, buildProjectRows(work.entries, ledger.entries));
  var errors = work.errors.concat(ledger.errors, settings.errors);
  writeTable_(ss, D0.SHEET_ERRORS, buildErrorRows(errors));
  return { work: work.entries.length, ledger: ledger.entries.length, errors: errors.length };
}

/** プルダウンの規則を作る（GAS のサービスに触る） */
function dropdown_(app, list) {
  return app.newDataValidation().requireValueInList(list, true).setAllowInvalid(false).build();
}

/**
 * 入力用のシートを準備する（メニュー「自動化」→「シートを準備する」）。すでにあるシートには触らない
 * @param {GoogleAppsScript.Spreadsheet.Spreadsheet=} spreadsheet テストでは偽物を渡す
 * @param {Object=} app SpreadsheetApp（テストでは偽物を渡す）
 * @return {Array<string>} 新しく作ったシートの名前
 */
function setupD0Sheets(spreadsheet, app) {
  var sa = app || SpreadsheetApp;
  var ss = spreadsheet && typeof spreadsheet.getSheetByName === 'function' ? spreadsheet : sa.getActiveSpreadsheet();
  var created = [];
  var specs = [
    { name: D0.SHEET_WORK, header: D0.WORK_HEADER, lists: [[3, D0.STEPS]] },
    { name: D0.SHEET_LEDGER, header: D0.LEDGER_HEADER, lists: [[2, D0.KINDS], [3, D0.CHANNELS]] },
    { name: D0.SHEET_SETTINGS, header: D0.SETTINGS_HEADER, lists: [] }
  ];
  specs.forEach(function (spec) {
    if (ss.getSheetByName(spec.name)) return;
    var sheet = ss.insertSheet(spec.name);
    sheet.getRange(1, 1, 1, spec.header.length).setValues([spec.header]);
    spec.lists.forEach(function (l) {
      sheet.getRange(2, l[0], 999, 1).setDataValidation(dropdown_(sa, l[1]));
    });
    created.push(spec.name);
  });
  return created;
}

/** スプレッドシートを開いたときにメニューを追加する */
function onOpen() {
  SpreadsheetApp.getUi()
    .createMenu('自動化')
    .addItem('シートを準備する', 'setupD0Sheets')
    .addItem('集計する', 'runD0Summary')
    .addToUi();
}
