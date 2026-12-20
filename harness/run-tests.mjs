#!/usr/bin/env node
// npm test の本体：harness/config.json の testRunner を実行し、結果を harness/state/last-test.json に記録する。
// H3（clasp push のガード）と H4（終了前のテスト）はこの記録を見る。
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig, runTests } from './hooks/lib.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const config = loadConfig(root);
const r = runTests(root, config);
process.stdout.write(r.output);
if (r.skipped) console.log('testRunner が設定されていないので、テストはありません。');
else console.log(r.ok ? '\n✔ テスト成功（harness/state/last-test.json に記録）' : '\n✖ テスト失敗（harness/state/last-test.json に記録）');
process.exit(r.ok ? 0 : 1);
