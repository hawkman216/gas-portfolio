#!/usr/bin/env node
// H3 コマンドを実行する前：
//  - clasp push／clasp deploy は、テストが通っていて、その後にコードが変わっていないときだけ許す
//  - 秘密ファイル（.clasprc.json・.env）を読むコマンドを止める
import { readStdinJson, findProjectRoot, loadConfig, extractCommand, deny, logEvent, testsUpToDate, isMain } from './lib.mjs';

const CLASP_PUBLISH = /\bclasp(?:\.cmd)?\s+(?:push|deploy)\b/;
const SECRET_READ = /(?:^|[\s'"/\\])(?:\.clasprc\.json|\.env(?!\.(?:example|sample|template))(?:\.[\w-]+)?)(?=$|[\s'"])/;

export function checkCommand(command, root, config) {
  if (SECRET_READ.test(command)) {
    return '秘密ファイル（.clasprc.json・.env）に触れるコマンドは実行できません。必要ならユーザー自身が操作します。';
  }
  if (CLASP_PUBLISH.test(command)) {
    const s = testsUpToDate(root, config);
    if (!s.upToDate) {
      const why = { never: 'テストがまだ一度も実行されていません', failed: '直近のテストが失敗しています', changed: 'テストの後にコードが変更されています' }[s.reason];
      return `${why}。先に \`${config.testCommand}\` を実行して、通ってから clasp push／deploy してください。`;
    }
  }
  return null;
}

function main() {
  const input = readStdinJson();
  const command = extractCommand(input);
  if (!command) return;
  const root = findProjectRoot(input);
  const config = loadConfig(root);
  const reason = checkCommand(command, root, config);
  if (!reason) return;
  logEvent(root, { hook: 'H3', action: 'deny', command: command.slice(0, 200) });
  deny(`H3（コマンドのガード）が止めました：${reason}`);
}

if (isMain(import.meta.url)) main();
