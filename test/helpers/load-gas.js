// デモの src/ にある .js を GAS と同じように「全部同じグローバル空間」で読み込む。
// 使い方：const gas = loadGas('sample-summary', { SpreadsheetApp: fake }); gas.buildSummaryRows(...)
// 第1引数は demos/ の下のフォルダ名。デモごとに別の GAS プロジェクトなので、ほかのデモの関数は見えない。
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const DEMOS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../demos');

export function loadGas(demo, globals = {}) {
  if (typeof demo !== 'string' || demo === '') {
    throw new Error('loadGas の第1引数に、demos/ の下のフォルダ名を渡してください');
  }
  const src = path.join(DEMOS, demo, 'src');
  if (!fs.existsSync(src)) {
    throw new Error(`デモのフォルダが見つかりません：demos/${demo}/src`);
  }
  const context = vm.createContext({ console, ...globals });
  const files = fs.readdirSync(src).filter((f) => f.endsWith('.js') || f.endsWith('.gs')).sort();
  for (const f of files) {
    vm.runInContext(fs.readFileSync(path.join(src, f), 'utf8'), context, { filename: `${demo}/${f}` });
  }
  return context;
}
