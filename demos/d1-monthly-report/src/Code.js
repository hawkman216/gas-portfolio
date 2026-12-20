/**
 * D1：事業所から毎月届く実績報告を1つにまとめて集計する
 * 「設定」のフォルダにある CSV・Excel を読み、様式のぶれを整えて「明細」に入れ替え、
 * 「月次集計」「区分別」「確認」「取込ログ」を作り直す。
 * 計算・判定は純粋な関数（テストしやすい）、Drive とシートの読み書きは runD1Import / setupD1Sheets だけで行う。
 */

var D1 = {
  SHEET_SETTINGS: '設定',
  SHEET_DETAIL: '明細',
  SHEET_MONTHLY: '月次集計',
  SHEET_CATEGORY: '区分別',
  SHEET_CHECK: '確認',
  SHEET_LOG: '取込ログ',
  DETAIL_HEADER: ['対象月', '事業所コード', '事業所名', '日付', '区分', '件数', '金額', '備考', '元のファイル名', '取込日時'],
  LOG_HEADER: ['取込日時', '対象月', '読んだファイル', '取り込んだ行', 'エラー', '未提出の事業所'],
  CHECK_HEADER: ['種類', 'ファイル', '行', '内容'],
  // 見出しの標準の名前と、最初から知っている別名。「設定」の別名の表で足せる
  COLUMNS: ['日付', '区分', '件数', '金額', '備考'],
  REQUIRED: ['日付', '区分', '件数', '金額'],
  DEFAULT_ALIASES: {
    日付: ['実施日', '年月日'],
    区分: ['項目', 'サービス'],
    件数: ['回数', '利用件数'],
    金額: ['売上金額', '実績額'],
    備考: ['メモ']
  },
  TOTAL_WORDS: ['合計', '小計', '計', '総計'],
  HEADER_SEARCH_ROWS: 20,
  CODE_DIGITS: 3,
  MIME_XLSX: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  MIME_GSHEET: 'application/vnd.google-apps.spreadsheet'
};

/* ---------- 値の整形（純粋な関数） ---------- */

/** 空のセルか */
function isBlank_(v) {
  return v === '' || v === null || v === undefined || (typeof v === 'string' && v.trim() === '');
}

/** Date か（テストの vm は別の realm なので instanceof だけに頼らない） */
function isDate_(v) {
  return v instanceof Date || Object.prototype.toString.call(v) === '[object Date]';
}

/** 全角の英数字・記号・スペースを半角にし、前後の空白を消す */
function normalizeText(v) {
  if (isBlank_(v)) return '';
  return String(v)
    .replace(/[\uFF01-\uFF5E]/g, function (c) { return String.fromCharCode(c.charCodeAt(0) - 0xFEE0); })
    .replace(/\u3000/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** 見出しや「合計」を比べるための形（空白をすべて消す） */
function compactText_(v) {
  return normalizeText(v).replace(/\s/g, '');
}

/** 2桁にそろえる */
function pad2_(n) {
  return (n < 10 ? '0' : '') + n;
}

/** 年・月・日が実在する日付か */
function isRealDate_(y, m, d) {
  if (m < 1 || m > 12 || d < 1) return false;
  var last = new Date(y, m, 0).getDate();
  return d <= last;
}

/**
 * 日付のセルを 'YYYY/MM/DD' にする。読めなければ null
 * 年のない書き方（「1月5日」「1/5」）は、対象月（'YYYY-MM'）の年で補う
 */
function toDateString(v, targetMonth) {
  var y, m, d, mt;
  if (isDate_(v)) {
    if (isNaN(v.getTime())) return null;
    y = v.getFullYear();
    m = v.getMonth() + 1;
    d = v.getDate();
  } else if (typeof v === 'string' || typeof v === 'number') {
    var s = normalizeText(v);
    if ((mt = s.match(/^(\d{4})[\/\-.年](\d{1,2})[\/\-.月](\d{1,2})日?(?:\s.*)?$/))) {
      y = Number(mt[1]); m = Number(mt[2]); d = Number(mt[3]);
    } else if ((mt = s.match(/^(\d{4})(\d{2})(\d{2})$/))) {
      y = Number(mt[1]); m = Number(mt[2]); d = Number(mt[3]);
    } else if ((mt = s.match(/^(\d{1,2})[\/月](\d{1,2})日?$/)) && targetMonth) {
      y = Number(String(targetMonth).slice(0, 4)); m = Number(mt[1]); d = Number(mt[2]);
    } else {
      return null;
    }
  } else {
    return null;
  }
  if (!isRealDate_(y, m, d)) return null;
  return y + '/' + pad2_(m) + '/' + pad2_(d);
}

/** 'YYYY/MM/DD' から 'YYYY-MM' を取り出す */
function monthOf_(dateString) {
  return dateString.slice(0, 4) + '-' + dateString.slice(5, 7);
}

/** 金額のセル（数値・「¥12,000」「12,000円」・全角）を数値にする。空なら null、読めなければ NaN */
function toAmount(v) {
  if (isBlank_(v)) return null;
  if (typeof v === 'number') return v;
  var n = Number(normalizeText(v).replace(/[,¥￥円\s]/g, '').replace(/^\\/, ''));
  return isFinite(n) ? n : NaN;
}

/** 件数のセルを整数にする（「12件」「１２」も可）。空なら null、整数でなければ NaN */
function toCount(v) {
  if (isBlank_(v)) return null;
  var n = typeof v === 'number' ? v : Number(normalizeText(v).replace(/[,件回\s]/g, ''));
  return isFinite(n) && Math.floor(n) === n ? n : NaN;
}

/** 事業所コードをそろえる（「1」「001」・数値の 1 → '001'）。数字でなければ '' */
function normalizeOfficeCode(v) {
  var s = normalizeText(v).replace(/^'/, '');
  if (!/^\d+$/.test(s)) return '';
  s = s.replace(/^0+(?=\d)/, '');
  while (s.length < D1.CODE_DIGITS) s = '0' + s;
  return s;
}

/** 対象月のセル（'2027-01'・'2027/1'・'2027年1月'・日付のセル）を 'YYYY-MM' にする。読めなければ null */
function toTargetMonth(v) {
  if (isDate_(v)) {
    if (isNaN(v.getTime())) return null;
    return v.getFullYear() + '-' + pad2_(v.getMonth() + 1);
  }
  var s = normalizeText(v).replace(/^'/, '');
  var mt = s.match(/^(\d{4})[\-\/.年](\d{1,2})月?$/);
  if (!mt) return null;
  var m = Number(mt[2]);
  if (m < 1 || m > 12) return null;
  return mt[1] + '-' + pad2_(m);
}

/* ---------- CSV（純粋な関数） ---------- */

/** CSV の文字列を2次元配列にする（"" で囲んだ値の中のカンマ・改行・"" に対応） */
function parseCsvText(text) {
  var s = String(text).replace(/^\uFEFF/, '');
  var rows = [];
  var row = [];
  var field = '';
  var quoted = false;
  for (var i = 0; i < s.length; i++) {
    var c = s.charAt(i);
    if (quoted) {
      if (c === '"') {
        if (s.charAt(i + 1) === '"') { field += '"'; i++; } else { quoted = false; }
      } else {
        field += c;
      }
    } else if (c === '"') {
      quoted = true;
    } else if (c === ',') {
      row.push(field); field = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && s.charAt(i + 1) === '\n') i++;
      row.push(field); rows.push(row); row = []; field = '';
    } else {
      field += c;
    }
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  return rows;
}

/**
 * CSV のファイル（Blob）を文字列にする。まず UTF-8 で読み、文字化けの印（U+FFFD）があれば Shift_JIS で読み直す
 * @param {{getDataAsString: function(string): string}} blob
 */
function decodeCsvBlob(blob) {
  var text = blob.getDataAsString('UTF-8');
  if (text.indexOf('\uFFFD') >= 0) text = blob.getDataAsString('Shift_JIS');
  return text;
}

/* ---------- 設定（純粋な関数） ---------- */

/** 列 col（0始まり）の2行目から下を、空のセルまで読む */
function readColumn_(values, col) {
  var out = [];
  for (var i = 1; i < values.length; i++) {
    var v = values[i][col];
    if (isBlank_(v)) break;
    out.push(v);
  }
  return out;
}

/**
 * 「設定」シートを読む。
 * 列の配置：A〜B 項目と値（フォルダの URL・対象月）／D〜E 事業所コードと事業所名／G 区分／I〜J 標準の見出しと別名（「、」区切り）
 * @return {{folderUrl: string, targetMonth: ?string, offices: Array, categories: Array<string>, aliases: Object, problems: Array<string>}}
 */
function parseSettings(values) {
  var problems = [];
  var items = {};
  for (var i = 1; i < values.length; i++) {
    var key = compactText_(values[i][0]);
    if (key) items[key] = values[i][1];
  }
  var folderUrl = normalizeText(items['フォルダのURL']);
  var targetRaw = items['対象月'];
  var targetMonth = toTargetMonth(targetRaw);

  var offices = [];
  for (var r = 1; r < values.length; r++) {
    var code = values[r][3];
    var name = normalizeText(values[r][4]);
    if (isBlank_(code) && !name) break;
    var c = normalizeOfficeCode(code);
    if (!c || !name) {
      problems.push('設定の事業所の ' + (r + 1) + ' 行目は、コード（数字）と名前の両方を書いてください');
      continue;
    }
    offices.push({ code: c, name: name });
  }

  var categories = readColumn_(values, 6).map(normalizeText);

  var aliases = {};
  D1.COLUMNS.forEach(function (col) { aliases[col] = [col].concat(D1.DEFAULT_ALIASES[col]); });
  for (var a = 1; a < values.length; a++) {
    var std = normalizeText(values[a][8]);
    if (!std) break;
    if (!aliases[std]) {
      problems.push('見出しの別名の表の「' + std + '」は、' + D1.COLUMNS.join('・') + ' のどれかにしてください');
      continue;
    }
    String(values[a][9] || '').split(/[、,，]/).map(normalizeText).forEach(function (w) {
      if (w && aliases[std].indexOf(w) < 0) aliases[std].push(w);
    });
  }

  if (!folderUrl) problems.push('設定の「フォルダのURL」が空です');
  if (isBlank_(targetRaw)) problems.push('設定の「対象月」が空です（例：2027-01）');
  else if (!targetMonth) problems.push('設定の「対象月」は 2027-01 の形で書いてください');
  if (!offices.length) problems.push('設定に事業所を1つ以上書いてください');
  if (!categories.length) problems.push('設定に区分を1つ以上書いてください');
  return { folderUrl: folderUrl, targetMonth: targetMonth, offices: offices, categories: categories, aliases: aliases, problems: problems };
}

/** フォルダの URL（または ID）から ID を取り出す。取り出せなければ '' */
function extractFolderId(url) {
  var s = normalizeText(url);
  var mt = s.match(/\/folders\/([A-Za-z0-9_\-]+)/) || s.match(/[?&]id=([A-Za-z0-9_\-]+)/);
  if (mt) return mt[1];
  return /^[A-Za-z0-9_\-]{10,}$/.test(s) ? s : '';
}

/* ---------- ファイルの解釈（純粋な関数） ---------- */

/** ファイル名から事業所を決める。名前の一致を優先し、なければ先頭のコード（「001_」「1-」）で決める。決まらなければ null */
function identifyOffice(fileName, offices) {
  var name = compactText_(String(fileName).replace(/\.[^.]+$/, ''));
  var best = null;
  offices.forEach(function (o) {
    var n = compactText_(o.name);
    if (n && name.indexOf(n) >= 0 && (!best || n.length > compactText_(best.name).length)) best = o;
  });
  if (best) return best;
  var mt = name.match(/^(\d{1,6})(?:[_\-\s]|$)/);
  if (!mt) return null;
  var code = normalizeOfficeCode(mt[1]);
  for (var i = 0; i < offices.length; i++) {
    if (offices[i].code === code) return offices[i];
  }
  return null;
}

/** 見出しの名前から標準の名前を引く表を作る */
function aliasLookup_(aliases) {
  var lookup = {};
  Object.keys(aliases).forEach(function (std) {
    aliases[std].forEach(function (w) { lookup[compactText_(w)] = std; });
  });
  return lookup;
}

/**
 * 見出しの行を探し、列の位置を返す。上から順に見て、「日付」と「金額」（の別名）がそろった最初の行を見出しとみなす
 * @return {?{row: number, cols: Object<string, number>}} row は0始まり。見つからなければ null
 */
function findHeader(rows, aliases) {
  var lookup = aliasLookup_(aliases);
  var limit = Math.min(rows.length, D1.HEADER_SEARCH_ROWS);
  for (var i = 0; i < limit; i++) {
    var cols = {};
    rows[i].forEach(function (cell, j) {
      var std = lookup[compactText_(cell)];
      if (std && cols[std] === undefined) cols[std] = j;
    });
    if (cols['日付'] !== undefined && cols['金額'] !== undefined) return { row: i, cols: cols };
  }
  return null;
}

/** 黙って飛ばす行か（空の行・1列目が「合計」などの行・注意書きの行） */
function isSkippableRow_(row, cols) {
  if (row.every(isBlank_)) return true;
  for (var j = 0; j < row.length; j++) {
    if (!isBlank_(row[j])) {
      if (D1.TOTAL_WORDS.indexOf(compactText_(row[j])) >= 0) return true;
      break;
    }
  }
  // 区分・件数・金額がどれも空なら、データの行ではない（注意書きなど）
  return isBlank_(row[cols['区分']]) && isBlank_(row[cols['件数']]) && isBlank_(row[cols['金額']]);
}

/** 行の中で一番多い月（同じ数なら古いほう）。行がなければ null */
function mainMonth_(entries) {
  var count = {};
  entries.forEach(function (e) { count[e.month] = (count[e.month] || 0) + 1; });
  var best = null;
  Object.keys(count).sort().forEach(function (m) {
    if (best === null || count[m] > count[best]) best = m;
  });
  return best;
}

/**
 * 1つのファイルの中身（2次元配列）を読む
 * @param {Array<Array<*>>} rows
 * @param {{fileName: string, targetMonth: string, categories: Array<string>, aliases: Object}} ctx
 * @return {{ok: boolean, entries: Array<Object>, errors: Array<Object>, mainMonth: ?string, message: string}}
 *   entries は対象月かどうかに関係なく、読めた行すべて（month をつける）
 */
function parseReport(rows, ctx) {
  var header = findHeader(rows, ctx.aliases);
  if (!header) {
    return { ok: false, entries: [], errors: [], mainMonth: null, message: '見出しの行（日付と金額）が見つかりません。設定の「見出しの別名」に足してください' };
  }
  var missing = D1.REQUIRED.filter(function (c) { return header.cols[c] === undefined; });
  if (missing.length) {
    return { ok: false, entries: [], errors: [], mainMonth: null, message: '見出しに「' + missing.join('・') + '」の列が見つかりません' };
  }
  var cols = header.cols;
  var entries = [];
  var errors = [];
  for (var i = header.row + 1; i < rows.length; i++) {
    var r = rows[i];
    if (isSkippableRow_(r, cols)) continue;
    var rowNo = i + 1;
    var problems = [];
    var date = toDateString(r[cols['日付']], ctx.targetMonth);
    if (!date) problems.push('日付が読めません（' + normalizeText(r[cols['日付']]) + '）');
    var category = normalizeText(r[cols['区分']]);
    if (ctx.categories.indexOf(category) < 0) problems.push('区分「' + category + '」は設定の一覧にありません');
    var count = toCount(r[cols['件数']]);
    if (count === null) count = 0;
    else if (isNaN(count)) problems.push('件数が整数ではありません（' + normalizeText(r[cols['件数']]) + '）');
    var amount = toAmount(r[cols['金額']]);
    if (amount === null || isNaN(amount)) problems.push('金額が読めません（' + normalizeText(r[cols['金額']]) + '）');
    if (problems.length) {
      errors.push({ file: ctx.fileName, row: rowNo, message: problems.join('／') });
      continue;
    }
    entries.push({
      rowNo: rowNo,
      month: monthOf_(date),
      date: date,
      category: category,
      count: count,
      amount: amount,
      note: cols['備考'] === undefined ? '' : normalizeText(r[cols['備考']])
    });
  }
  return { ok: true, entries: entries, errors: errors, mainMonth: mainMonth_(entries), message: '' };
}

/**
 * ファイルの種類（'csv'／'xlsx'／'gsheet'／null=対象外）をファイル名と MIME タイプから決める
 * 'gsheet' は、Drive の「アップロードしたファイルを変換する」設定で、CSV・Excel がスプレッドシートになったもの
 */
function fileKind(name, mimeType) {
  var lower = String(name).toLowerCase();
  if (mimeType === D1.MIME_GSHEET) return 'gsheet';
  if (/\.xlsx$/.test(lower) || mimeType === D1.MIME_XLSX) return 'xlsx';
  if (/\.csv$/.test(lower)) return 'csv';
  if (mimeType === 'text/csv' || mimeType === 'text/comma-separated-values') return 'csv';
  return null;
}

/**
 * 読んだファイルから、対象月に使うものを選ぶ
 * @param {Array<{name: string, updated: Date|number, kind: string, rows: Array}>} files
 * @param {{targetMonth: string, offices: Array, categories: Array<string>, aliases: Object}} settings
 * @return {{entries: Array<Object>, used: Object<string, string>, errors: Array<Object>, notices: Array<Object>}}
 *   entries は明細に入れる行（事業所・ファイル名つき）。used は 事業所コード → 使ったファイル名
 */
function selectReports(files, settings) {
  var errors = [];
  var notices = [];
  var candidates = {}; // 事業所コード → [{file, parsed}]
  files.forEach(function (f) {
    var office = identifyOffice(f.name, settings.offices);
    if (!office) {
      errors.push({ file: f.name, row: '', message: 'どの事業所のファイルか分かりません。ファイル名に事業所名か事業所コード（例：001_）を入れてください' });
      return;
    }
    var parsed = parseReport(f.rows, { fileName: f.name, targetMonth: settings.targetMonth, categories: settings.categories, aliases: settings.aliases });
    if (!parsed.ok) {
      errors.push({ file: f.name, row: '', message: parsed.message });
      return;
    }
    if (parsed.mainMonth !== settings.targetMonth) {
      if (parsed.mainMonth) notices.push({ file: f.name, row: '', message: settings.targetMonth + ' 以外（' + parsed.mainMonth + '）のファイルなので取り込みませんでした' });
      else if (parsed.errors.length) errors = errors.concat(parsed.errors);
      else notices.push({ file: f.name, row: '', message: 'データの行がありません' });
      return;
    }
    (candidates[office.code] = candidates[office.code] || []).push({ file: f, office: office, parsed: parsed });
  });

  var entries = [];
  var used = {};
  settings.offices.forEach(function (o) {
    var list = candidates[o.code];
    if (!list) return;
    list.sort(function (a, b) { return Number(b.file.updated) - Number(a.file.updated); });
    var chosen = list[0];
    list.slice(1).forEach(function (old) {
      notices.push({ file: old.file.name, row: '', message: o.name + ' のファイルが複数あるため、新しい「' + chosen.file.name + '」を使い、これは使いませんでした' });
    });
    used[o.code] = chosen.file.name;
    errors = errors.concat(chosen.parsed.errors);
    chosen.parsed.entries.forEach(function (e) {
      if (e.month !== settings.targetMonth) {
        notices.push({ file: chosen.file.name, row: e.rowNo, message: '対象月以外の日付（' + e.date + '）なので取り込みませんでした' });
        return;
      }
      entries.push({
        month: e.month, code: o.code, office: o.name, date: e.date, category: e.category,
        count: e.count, amount: e.amount, note: e.note, file: chosen.file.name
      });
    });
  });
  return { entries: entries, used: used, errors: errors, notices: notices };
}

/** 未提出の事業所（使ったファイルがない事業所） */
function findMissingOffices(offices, used) {
  return offices.filter(function (o) { return !used[o.code]; });
}

/* ---------- 明細・集計（純粋な関数） ---------- */

/**
 * 明細を入れ替える。新しく取り込んだ「事業所 × 対象月」の古い行を消し、新しい行を足す
 * @param {Array<Array<*>>} existing 今の明細（見出しを含む2次元配列。空でもよい）
 * @param {Array<Object>} entries selectReports の entries
 * @param {Object<string, string>} used 入れ替える事業所コード
 * @param {string} targetMonth
 * @param {string} importedAt 取込日時の文字列
 * @return {Array<Array<*>>} 見出しつきの新しい明細（対象月・事業所コード・日付の順）
 */
function mergeDetail(existing, entries, used, targetMonth, importedAt) {
  var kept = [];
  for (var i = 1; i < existing.length; i++) {
    var r = existing[i];
    if (r.every(isBlank_)) continue;
    var month = toTargetMonth(r[0]) || normalizeText(r[0]);
    var code = normalizeOfficeCode(r[1]);
    if (month === targetMonth && used[code]) continue;
    var row = r.slice(0, D1.DETAIL_HEADER.length);
    while (row.length < D1.DETAIL_HEADER.length) row.push('');
    row[0] = month;
    row[1] = code;
    row[3] = toDateString(row[3]) || normalizeText(row[3]);
    kept.push(row);
  }
  entries.forEach(function (e) {
    kept.push([e.month, e.code, e.office, e.date, e.category, e.count, e.amount, e.note, e.file, importedAt]);
  });
  kept.sort(function (a, b) {
    return String(a[0]).localeCompare(String(b[0])) || String(a[1]).localeCompare(String(b[1])) || String(a[3]).localeCompare(String(b[3]));
  });
  return [D1.DETAIL_HEADER.slice()].concat(kept);
}

/** 明細（見出しつき）を集計に使う形にする */
function detailEntries_(detail) {
  var out = [];
  for (var i = 1; i < detail.length; i++) {
    var r = detail[i];
    out.push({ month: String(r[0]), code: normalizeOfficeCode(r[1]), category: String(r[4]), count: Number(r[5]) || 0, amount: Number(r[6]) || 0 });
  }
  return out;
}

/** 前月の 'YYYY-MM' */
function previousMonth_(month) {
  var y = Number(month.slice(0, 4));
  var m = Number(month.slice(5, 7)) - 1;
  if (m === 0) { y -= 1; m = 12; }
  return y + '-' + pad2_(m);
}

/** 前月比の表示（+5.0%）。前月がない・前月が0なら '' */
function growthText_(current, previous) {
  if (previous === undefined || previous === 0) return '';
  var rate = (current / previous - 1) * 100;
  return (rate >= 0 ? '+' : '') + rate.toFixed(1) + '%';
}

/**
 * 月次集計の表を作る。上に金額、1行あけて件数。行＝月（古い順）、列＝事業所（設定の順）・合計・前月比
 * @return {Array<Array<*>>}
 */
function buildMonthlyRows(detail, offices) {
  var entries = detailEntries_(detail);
  var months = [];
  var sum = { amount: {}, count: {} };
  entries.forEach(function (e) {
    if (months.indexOf(e.month) < 0) months.push(e.month);
    ['amount', 'count'].forEach(function (k) {
      var key = e.month + '|' + e.code;
      sum[k][key] = (sum[k][key] || 0) + e[k];
    });
  });
  months.sort();
  var width = offices.length + 3;
  var rows = [];
  [['amount', '金額'], ['count', '件数']].forEach(function (pair, idx) {
    if (idx > 0) rows.push(blankRow_(width));
    var title = blankRow_(width);
    title[0] = '【' + pair[1] + '】';
    rows.push(title);
    rows.push(['月'].concat(offices.map(function (o) { return o.name; }), ['合計', '前月比']));
    var totals = {};
    months.forEach(function (m) {
      var row = [m];
      var total = 0;
      offices.forEach(function (o) {
        var v = sum[pair[0]][m + '|' + o.code] || 0;
        row.push(v);
        total += v;
      });
      totals[m] = total;
      row.push(total, growthText_(total, totals[previousMonth_(m)]));
      rows.push(row);
    });
  });
  return rows;
}

/** 空の行 */
function blankRow_(width) {
  var r = [];
  for (var i = 0; i < width; i++) r.push('');
  return r;
}

/**
 * 区分別の表を作る（対象月の 事業所 × 区分）。上に金額、1行あけて件数
 */
function buildCategoryRows(detail, offices, categories, targetMonth) {
  var entries = detailEntries_(detail).filter(function (e) { return e.month === targetMonth; });
  var width = categories.length + 2;
  var rows = [];
  [['amount', '金額'], ['count', '件数']].forEach(function (pair, idx) {
    if (idx > 0) rows.push(blankRow_(width));
    var title = blankRow_(width);
    title[0] = '【' + targetMonth + '・' + pair[1] + '】';
    rows.push(title);
    rows.push(['事業所'].concat(categories, ['合計']));
    offices.forEach(function (o) {
      var row = [o.name];
      var total = 0;
      categories.forEach(function (c) {
        var v = 0;
        entries.forEach(function (e) { if (e.code === o.code && e.category === c) v += e[pair[0]]; });
        row.push(v);
        total += v;
      });
      row.push(total);
      rows.push(row);
    });
  });
  return rows;
}

/** 「確認」の表を作る。未提出 → エラー → 注意 の順 */
function buildCheckRows(missing, errors, notices) {
  var rows = [D1.CHECK_HEADER.slice()];
  missing.forEach(function (o) { rows.push(['未提出', '', '', o.name + '（' + o.code + '）のファイルがまだありません']); });
  errors.forEach(function (e) { rows.push(['エラー', e.file, e.row, e.message]); });
  notices.forEach(function (n) { rows.push(['注意', n.file, n.row, n.message]); });
  if (rows.length === 1) rows.push(['', '', '', '問題はありません']);
  return rows;
}

/* ---------- Drive とシートの読み書き（GAS から呼ぶ入口） ---------- */

/**
 * 表を書き出す（シートがなければ作る）
 * textCols（1始まりの列番号）は「書式なしテキスト」にしてから書く。'2027-01' や '001' が日付・数値に変わらないようにするため
 */
function writeTable_(ss, name, rows, textCols) {
  var sheet = ss.getSheetByName(name) || ss.insertSheet(name);
  sheet.clearContents();
  (textCols || []).forEach(function (c) { sheet.getRange(1, c, rows.length, 1).setNumberFormat('@'); });
  sheet.getRange(1, 1, rows.length, rows[0].length).setValues(rows);
  return sheet;
}

/** シートの中身（空のシートなら []） */
function sheetValues_(sheet) {
  if (!sheet) return [];
  var v = sheet.getDataRange().getValues();
  return v.length === 1 && v[0].every(isBlank_) ? [] : v;
}

/** Excel のファイルを一時的にスプレッドシートに変換して読み、すぐ削除する（Drive の拡張サービスを使う） */
function readXlsxRows_(file, deps) {
  var converted = deps.Drive.Files.create({ name: '[一時] ' + file.getName(), mimeType: D1.MIME_GSHEET }, file.getBlob());
  try {
    return deps.SpreadsheetApp.openById(converted.id).getSheets()[0].getDataRange().getValues();
  } finally {
    deps.DriveApp.getFileById(converted.id).setTrashed(true);
  }
}

/** 取込日時の文字列（日本時間） */
function nowText_(deps) {
  var d = deps.now ? deps.now() : new Date();
  return deps.Utilities ? deps.Utilities.formatDate(d, 'Asia/Tokyo', 'yyyy/MM/dd HH:mm') : d.toISOString();
}

/**
 * 今月分を取り込む（メニュー「自動化」→「今月分を取り込む」）
 * @param {GoogleAppsScript.Spreadsheet.Spreadsheet=} spreadsheet テストでは偽物を渡す
 * @param {Object=} services テストでは { SpreadsheetApp, DriveApp, Drive, Utilities, now } の偽物を渡す
 * @return {{files: number, offices: number, rows: number, missing: number, errors: number, notices: number}}
 */
function runD1Import(spreadsheet, services) {
  var deps = services || {
    SpreadsheetApp: SpreadsheetApp,
    DriveApp: DriveApp,
    Drive: typeof Drive !== 'undefined' ? Drive : null,
    Utilities: Utilities
  };
  var ss = spreadsheet && typeof spreadsheet.getSheetByName === 'function' ? spreadsheet : deps.SpreadsheetApp.getActiveSpreadsheet();
  var settingsSheet = ss.getSheetByName(D1.SHEET_SETTINGS);
  if (!settingsSheet) {
    throw new Error('「' + D1.SHEET_SETTINGS + '」シートがありません。メニュー「自動化」→「シートを準備する」で作ってください');
  }
  var settings = parseSettings(sheetValues_(settingsSheet));
  if (settings.problems.length) throw new Error(settings.problems.join('\n'));

  var folderId = extractFolderId(settings.folderUrl);
  var folder;
  try {
    folder = folderId ? deps.DriveApp.getFolderById(folderId) : null;
  } catch (e) {
    folder = null;
  }
  if (!folder) throw new Error('設定の「フォルダのURL」のフォルダを開けません。URL と共有の設定を確かめてください');

  var files = [];
  var readErrors = [];
  var it = folder.getFiles();
  while (it.hasNext()) {
    var f = it.next();
    var kind = fileKind(f.getName(), f.getMimeType());
    if (!kind) continue;
    try {
      if (kind === 'xlsx' && !deps.Drive) throw new Error('Excel を読むには、Apps Script のエディタで「サービス」→「Drive API」を追加してください');
      var rows;
      if (kind === 'csv') rows = parseCsvText(decodeCsvBlob(f.getBlob()));
      else if (kind === 'gsheet') rows = deps.SpreadsheetApp.openById(f.getId()).getSheets()[0].getDataRange().getValues();
      else rows = readXlsxRows_(f, deps);
      files.push({ name: f.getName(), updated: f.getLastUpdated(), kind: kind, rows: rows });
    } catch (e) {
      readErrors.push({ file: f.getName(), row: '', message: 'ファイルを読めません：' + e.message });
    }
  }

  var picked = selectReports(files, settings);
  var missing = findMissingOffices(settings.offices, picked.used);
  var errors = readErrors.concat(picked.errors);
  var importedAt = nowText_(deps);

  var detail = mergeDetail(sheetValues_(ss.getSheetByName(D1.SHEET_DETAIL)), picked.entries, picked.used, settings.targetMonth, importedAt);
  writeTable_(ss, D1.SHEET_DETAIL, detail, [1, 2]);
  writeTable_(ss, D1.SHEET_MONTHLY, buildMonthlyRows(detail, settings.offices), [1]);
  writeTable_(ss, D1.SHEET_CATEGORY, buildCategoryRows(detail, settings.offices, settings.categories, settings.targetMonth));
  writeTable_(ss, D1.SHEET_CHECK, buildCheckRows(missing, errors, picked.notices));

  var log = sheetValues_(ss.getSheetByName(D1.SHEET_LOG));
  if (!log.length) log = [D1.LOG_HEADER.slice()];
  log.push([importedAt, settings.targetMonth, files.length, picked.entries.length, errors.length, missing.map(function (o) { return o.name; }).join('、')]);
  writeTable_(ss, D1.SHEET_LOG, log, [2]);

  return {
    files: files.length,
    offices: Object.keys(picked.used).length,
    rows: picked.entries.length,
    missing: missing.length,
    errors: errors.length,
    notices: picked.notices.length
  };
}

/** メニューから呼ぶ：取り込んで、結果をダイアログで見せる */
function importFromMenu() {
  var ui = SpreadsheetApp.getUi();
  try {
    var r = runD1Import();
    ui.alert('取り込みが終わりました',
      r.offices + ' 事業所・' + r.rows + ' 行を取り込みました。\n未提出 ' + r.missing + '・エラー ' + r.errors + '・注意 ' + r.notices + '\n詳しくは「確認」シートを見てください。',
      ui.ButtonSet.OK);
  } catch (e) {
    ui.alert('取り込めませんでした', e.message, ui.ButtonSet.OK);
  }
}

/** 「設定」の見本 */
function settingsTemplate_() {
  var rows = [
    ['項目', '値', '', '事業所コード', '事業所名', '', '区分', '', '標準の見出し', '別名（「、」区切り）'],
    ['フォルダのURL', '', '', "'001", '北事業所', '', '利用料', '', '金額', '売上、実績金額'],
    ['対象月', "'2027-01", '', "'002", '南事業所', '', '物品販売', '', '', ''],
    ['', '', '', "'003", '中央事業所', '', 'その他', '', '', '']
  ];
  return rows;
}

/**
 * 「設定」シートを見本の値つきで作る（メニュー「自動化」→「シートを準備する」）。すでにあれば触らない
 * @return {boolean} 新しく作ったか
 */
function setupD1Sheets(spreadsheet, app) {
  var sa = app || SpreadsheetApp;
  var ss = spreadsheet && typeof spreadsheet.getSheetByName === 'function' ? spreadsheet : sa.getActiveSpreadsheet();
  if (ss.getSheetByName(D1.SHEET_SETTINGS)) return false;
  var rows = settingsTemplate_();
  ss.insertSheet(D1.SHEET_SETTINGS).getRange(1, 1, rows.length, rows[0].length).setValues(rows);
  return true;
}

/** スプレッドシートを開いたときにメニューを追加する */
function onOpen() {
  SpreadsheetApp.getUi()
    .createMenu('自動化')
    .addItem('シートを準備する', 'setupD1Sheets')
    .addItem('今月分を取り込む', 'importFromMenu')
    .addToUi();
}
