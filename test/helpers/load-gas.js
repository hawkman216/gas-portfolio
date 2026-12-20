// src/ の .js を GAS と同じように「全部同じグローバル空間」で読み込む。
// 使い方：const gas = loadGas({ SpreadsheetApp: fake }); gas.buildSummaryRows(...)
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../src');

export function loadGas(globals = {}) {
  const context = vm.createContext({ console, ...globals });
  const files = fs.readdirSync(SRC).filter((f) => f.endsWith('.js') || f.endsWith('.gs')).sort();
  for (const f of files) {
    vm.runInContext(fs.readFileSync(path.join(SRC, f), 'utf8'), context, { filename: f });
  }
  return context;
}
