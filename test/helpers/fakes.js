// GAS のサービスの偽物（テスト用）。必要なメソッドだけを、呼ばれた記録が残る形で用意する。

export function createFakeSheet(name, values = []) {
  const sheet = {
    name,
    values: values.map((r) => [...r]),
    writes: [],
    validations: [],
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
      setDataValidation: (rule) => {
        sheet.validations.push({ row, col, numRows, numCols, rule });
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

// SpreadsheetApp.newDataValidation() の偽物。作った規則の中身（選べる値）を記録する。
export function createFakeSpreadsheetApp(spreadsheet) {
  return {
    getActiveSpreadsheet: () => spreadsheet,
    newDataValidation: () => {
      const rule = {};
      const builder = {
        requireValueInList: (list, showDropdown) => {
          rule.list = [...list];
          rule.showDropdown = showDropdown;
          return builder;
        },
        setAllowInvalid: (allow) => {
          rule.allowInvalid = allow;
          return builder;
        },
        build: () => rule,
      };
      return builder;
    },
  };
}
