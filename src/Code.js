/**
 * サンプル：「入力」シートの明細をカテゴリごとに合計し、「集計」シートに書き出す。
 * 新しい機能を作るときは、このファイルを参考に「純粋な関数」と「GAS のサービスに触る薄い関数」に分ける。
 */

/**
 * 明細（見出し行つきの2次元配列）からカテゴリごとの合計を作る（純粋な関数：テストしやすい）
 * @param {Array<Array<*>>} values 1行目が見出し。列は [日付, カテゴリ, 金額]
 * @return {Array<Array<*>>} [['カテゴリ', '合計'], [カテゴリ, 合計], ...]（カテゴリ名の順）
 */
function buildSummaryRows(values) {
  if (!Array.isArray(values) || values.length === 0) {
    throw new Error('入力が空です');
  }
  var totals = {};
  for (var i = 1; i < values.length; i++) {
    var row = values[i];
    var category = String(row[1] === undefined || row[1] === null ? '' : row[1]).trim();
    var rawAmount = row[2];
    if (category === '' && (rawAmount === '' || rawAmount === null || rawAmount === undefined)) {
      continue; // 空行は飛ばす
    }
    if (category === '') {
      throw new Error((i + 1) + '行目：カテゴリが空です');
    }
    var amount = typeof rawAmount === 'number' ? rawAmount : Number(String(rawAmount).replace(/[,，円¥\s]/g, ''));
    if (rawAmount === '' || !isFinite(amount)) {
      throw new Error((i + 1) + '行目：金額が数値ではありません（' + rawAmount + '）');
    }
    totals[category] = (totals[category] || 0) + amount;
  }
  var names = Object.keys(totals).sort();
  var out = [['カテゴリ', '合計']];
  for (var j = 0; j < names.length; j++) {
    out.push([names[j], totals[names[j]]]);
  }
  return out;
}

/**
 * GAS から呼ぶ入口（サービスに触るのはここだけ）。
 * @param {GoogleAppsScript.Spreadsheet.Spreadsheet=} spreadsheet テストでは偽物を渡す
 */
function runSummary(spreadsheet) {
  var ss = spreadsheet || SpreadsheetApp.getActiveSpreadsheet();
  var source = ss.getSheetByName('入力');
  if (!source) {
    throw new Error('「入力」シートがありません');
  }
  var rows = buildSummaryRows(source.getDataRange().getValues());
  var target = ss.getSheetByName('集計') || ss.insertSheet('集計');
  target.clearContents();
  target.getRange(1, 1, rows.length, 2).setValues(rows);
  return rows.length - 1;
}

/** スプレッドシートを開いたときにメニューを追加する */
function onOpen() {
  SpreadsheetApp.getUi().createMenu('自動化').addItem('集計する', 'runSummary').addToUi();
}
