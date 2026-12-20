// GAS のサービスの偽物（テスト用）。必要なメソッドだけを、呼ばれた記録が残る形で用意する。

export function createFakeSheet(name, values = []) {
  const sheet = {
    name,
    values: values.map((r) => [...r]),
    writes: [],
    validations: [],
    formats: [],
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
      setNumberFormat: (format) => {
        sheet.formats.push({ row, col, numRows, numCols, format });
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

// Google ドライブの偽物。files は { name, updated, mimeType, text（UTF-8 で読んだ中身）, sjis（Shift_JIS で読んだ中身）, sheet（Excel・スプレッドシートの値） }
// text に文字化けの印（\uFFFD）を入れておくと、Shift_JIS で読み直す流れを確かめられる
export function createFakeDrive(folders = {}) {
  const trashed = [];
  const converted = new Map();
  const toFile = (f) => ({
    getId: () => f.id || `file-${f.name}`,
    getName: () => f.name,
    getMimeType: () => f.mimeType || (f.name.endsWith('.csv') ? 'text/csv' : 'application/octet-stream'),
    getLastUpdated: () => f.updated || new Date(2027, 1, 1),
    getBlob: () => ({
      source: f,
      getDataAsString: (charset) => (charset === 'Shift_JIS' ? f.sjis : f.text),
    }),
  });
  const DriveApp = {
    getFolderById: (id) => {
      if (!folders[id]) throw new Error(`フォルダがありません：${id}`);
      const list = folders[id].map(toFile);
      let i = 0;
      return { getFiles: () => ({ hasNext: () => i < list.length, next: () => list[i++] }) };
    },
    getFileById: (id) => ({ setTrashed: (t) => trashed.push({ id, t }) }),
  };
  const Drive = {
    Files: {
      create: (resource, blob) => {
        const id = `converted-${converted.size + 1}`;
        converted.set(id, { resource, values: blob.source.sheet });
        return { id };
      },
    },
  };
  // 変換した一時ファイル、または最初からスプレッドシートのファイル（sheet を持つもの）を開く
  const sheetsById = (id) => {
    if (converted.has(id)) return converted.get(id).values;
    const f = Object.values(folders).flat().find((x) => (x.id || `file-${x.name}`) === id);
    if (!f || !f.sheet) throw new Error(`スプレッドシートがありません：${id}`);
    return f.sheet;
  };
  const openById = (id) => ({
    getSheets: () => [{ getDataRange: () => ({ getValues: () => sheetsById(id).map((r) => [...r]) }) }],
  });
  return { DriveApp, Drive, openById, trashed, converted };
}
