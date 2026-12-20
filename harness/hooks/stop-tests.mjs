#!/usr/bin/env node
// H4 作業を終えようとしたとき：監視対象が変わっていればテストを実行し、失敗なら差し戻す（ループの本体）
// 無限ループを防ぐため、同じセッションで差し戻すのは config.maxStopRetries 回まで。
import { readStdinJson, findProjectRoot, loadConfig, readState, writeState, logEvent, runTests, testsUpToDate, isMain } from './lib.mjs';

const tail = (s, n = 40) => s.split(/\r?\n/).filter(Boolean).slice(-n).join('\n');

export function decideStop(input, root, config, run = runTests) {
  if (!config.testRunner || !config.watch.length) return { action: 'allow', why: 'no-tests' };
  if (testsUpToDate(root, config).upToDate) return { action: 'allow', why: 'up-to-date' };

  const sessionKey = String(input.session_id || 'unknown').replace(/[^\w-]/g, '_');
  const counts = readState(root, 'stop-retries.json', {});
  const result = run(root, config);
  if (result.ok) {
    delete counts[sessionKey];
    writeState(root, 'stop-retries.json', counts);
    return { action: 'allow', why: 'passed' };
  }
  const n = (counts[sessionKey] || 0) + 1;
  counts[sessionKey] = n;
  writeState(root, 'stop-retries.json', counts);
  if (n > config.maxStopRetries) {
    logEvent(root, { hook: 'H4', action: 'give-up', session: sessionKey, attempt: n });
    return {
      action: 'allow',
      why: 'limit',
      message: `H4：テストが失敗したままですが、差し戻しが上限（${config.maxStopRetries}回）に達したので終了します。失敗の内容をユーザーに報告してください。`,
    };
  }
  logEvent(root, { hook: 'H4', action: 'block', session: sessionKey, attempt: n });
  return {
    action: 'block',
    reason: [
      `H4（終了前のテスト）：テストが失敗しています（差し戻し ${n}/${config.maxStopRetries} 回目）。原因を調べて直してから終えてください。`,
      'テストを消したり飛ばしたりして通すのは禁止です。仕様の誤りだと思う場合は、直さずにユーザーに相談してください。',
      '--- テスト出力（末尾） ---',
      tail(result.output),
    ].join('\n'),
  };
}

function main() {
  const input = readStdinJson();
  if (process.env.HARNESS_RUNNING_TESTS) return; // テストの中から呼ばれたときは何もしない
  const root = findProjectRoot(input);
  const config = loadConfig(root);
  const d = decideStop(input, root, config);
  if (d.action === 'block') {
    process.stdout.write(JSON.stringify({ decision: 'block', reason: d.reason }));
  } else if (d.message) {
    process.stdout.write(JSON.stringify({ systemMessage: d.message }));
  }
}

if (isMain(import.meta.url)) main();
