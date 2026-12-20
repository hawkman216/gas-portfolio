// GAS のサービスの偽物（テスト用）。必要なメソッドだけを、呼ばれた記録が残る形で用意する。

export function createFakeSheet(name, values = []) {
  const sheet = {
    name,
    values: values.map((r) => [...r]),
    writes: [],
    cleared: 0,
    getName: () => name,
    getDataRange: () => ({ getValues: () => sheet.values.map((r) => [...r]) }),
    clearContents: () => {
      sheet.cleared += 1;
      sheet.values = [];
      return sheet;
    },
    getRange: (row, col, numRows, numCols) => ({
      setValues: (v) => {
        if (v.length !== numRows || v.some((r) => r.length !== numCols)) {
          throw new Error(`範囲の大きさ（${numRows}x${numCols}）と値の大きさが合いません`);
        }
        sheet.writes.push({ row, col, values: v });
        sheet.values = v.map((r) => [...r]);
      },
    }),
  };
  return sheet;
}

export function createFakeSpreadsheet(sheets = {}) {
  const map = new Map(Object.entries(sheets).map(([n, v]) => [n, createFakeSheet(n, v)]));
  return {
    sheets: map,
    getSheetByName: (n) => map.get(n) || null,
    insertSheet: (n) => {
      const s = createFakeSheet(n);
      map.set(n, s);
      return s;
    },
  };
}
