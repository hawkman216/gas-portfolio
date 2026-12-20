// ハーネスのフック共通部品（Claude Code と Codex の両方から使う）
// - 標準入力の JSON を読む
// - プロジェクトのルートと設定（harness/config.json）を探す
// - テスト結果やループ回数の記録（harness/state/）を読み書きする
// - Claude Code と Codex の入力の違いを吸収する
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL, fileURLToPath } from 'node:url';

export function readStdinJson() {
  let raw = '';
  try {
    raw = fs.readFileSync(0, 'utf8');
  } catch {
    return {};
  }
  if (!raw.trim()) return {};
  try {
    return JSON.parse(raw);
  } catch {
    return {};
  }
}

// プロジェクトのルート：環境変数 → 入力の cwd から上にたどって harness/config.json がある場所
export function findProjectRoot(input = {}) {
  const candidates = [process.env.HARNESS_PROJECT_DIR, process.env.CLAUDE_PROJECT_DIR, input.cwd, process.cwd()];
  for (const start of candidates) {
    if (!start) continue;
    let dir = path.resolve(start);
    for (;;) {
      if (fs.existsSync(path.join(dir, 'harness', 'config.json'))) return dir;
      const parent = path.dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
  }
  return path.resolve(input.cwd || process.cwd());
}

export const DEFAULT_CONFIG = {
  progressFile: '進捗管理.md',
  testCommand: 'npm test',
  testRunner: '',
  watch: [],
  maxStopRetries: 3,
  allowedEmailDomains: ['example.com', 'example.org', 'example.net', 'example.jp', 'example.co.jp', 'users.noreply.github.com'],
  allowedEmails: ['noreply@anthropic.com'],
  ignorePaths: [],
};

export function loadConfig(root) {
  const file = path.join(root, 'harness', 'config.json');
  let user = {};
  try {
    user = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    // 設定がなければ既定値
  }
  return { ...DEFAULT_CONFIG, ...user };
}

export function stateDir(root) {
  const dir = path.join(root, 'harness', 'state');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function readState(root, name, fallback) {
  try {
    return JSON.parse(fs.readFileSync(path.join(stateDir(root), name), 'utf8'));
  } catch {
    return fallback;
  }
}

export function writeState(root, name, value) {
  fs.writeFileSync(path.join(stateDir(root), name), JSON.stringify(value, null, 2));
}

// 観測用：フックが止めた・差し戻した記録を1行ずつ残す
export function logEvent(root, event) {
  try {
    const line = JSON.stringify({ time: new Date().toISOString(), ...event }) + '\n';
    fs.appendFileSync(path.join(stateDir(root), 'events.log'), line);
  } catch {
    // 記録に失敗しても作業は止めない
  }
}

// 監視対象（config.watch）の中で一番新しいファイルの更新時刻（ミリ秒）
export function newestMtime(root, watch) {
  let newest = 0;
  const visit = (p) => {
    let st;
    try {
      st = fs.statSync(p);
    } catch {
      return;
    }
    if (st.isDirectory()) {
      const base = path.basename(p);
      if (base === 'node_modules' || base === 'state' || base === '.git') return;
      for (const child of fs.readdirSync(p)) visit(path.join(p, child));
    } else if (st.mtimeMs > newest) {
      newest = st.mtimeMs;
    }
  };
  for (const w of watch) visit(path.join(root, w));
  return newest;
}

// テストの実行と記録（npm test からも H4 からも使う）
export function runTests(root, config) {
  const command = config.testRunner;
  if (!command) return { ok: true, skipped: true, output: '' };
  const started = Date.now();
  const res = spawnSync(command, {
    cwd: root,
    shell: true,
    encoding: 'utf8',
    env: { ...process.env, HARNESS_RUNNING_TESTS: '1' },
    maxBuffer: 32 * 1024 * 1024,
  });
  const output = `${res.stdout || ''}${res.stderr || ''}`;
  const result = { ok: res.status === 0, exitCode: res.status, time: started, command };
  writeState(root, 'last-test.json', result);
  return { ...result, output };
}

// 直近のテストが成功していて、その後に監視対象が変わっていないか
export function testsUpToDate(root, config) {
  const last = readState(root, 'last-test.json', null);
  if (!last || !last.ok) return { upToDate: false, reason: last ? 'failed' : 'never' };
  const newest = newestMtime(root, config.watch);
  // mtime は小数のミリ秒、記録した時刻は整数のミリ秒なので、同じミリ秒内の書き込みを「変更あり」と誤らないよう切り捨てて比べる
  if (Math.floor(newest) > last.time) return { upToDate: false, reason: 'changed' };
  return { upToDate: true };
}

// --- Claude Code と Codex の入力の違いを吸収する ---

// 書き込まれる内容の一覧 [{ path, text }]
export function extractWrites(input) {
  const tool = input.tool_name || '';
  const ti = input.tool_input || {};
  const out = [];
  if (tool === 'apply_patch' || (typeof ti.command === 'string' && ti.command.includes('*** Begin Patch'))) {
    // Codex の apply_patch：追加された行（+ で始まる行）とファイル名を取り出す
    const patch = typeof ti.command === 'string' ? ti.command : typeof ti.patch === 'string' ? ti.patch : '';
    let current = null;
    for (const line of patch.split(/\r?\n/)) {
      const m = line.match(/^\*\*\* (?:Add File|Update File|Move to): (.+)$/);
      if (m) {
        current = { path: m[1].trim(), text: '' };
        out.push(current);
      } else if (current && line.startsWith('+') && !line.startsWith('+++')) {
        current.text += line.slice(1) + '\n';
      }
    }
    return out;
  }
  const filePath = ti.file_path || ti.path || ti.notebook_path || '';
  if (typeof ti.content === 'string') out.push({ path: filePath, text: ti.content });
  if (typeof ti.new_string === 'string') out.push({ path: filePath, text: ti.new_string });
  if (typeof ti.new_source === 'string') out.push({ path: filePath, text: ti.new_source });
  if (Array.isArray(ti.edits)) {
    for (const e of ti.edits) if (e && typeof e.new_string === 'string') out.push({ path: filePath, text: e.new_string });
  }
  return out;
}

export function extractCommand(input) {
  const ti = input.tool_input || {};
  if (typeof ti.command === 'string') return ti.command;
  if (Array.isArray(ti.command)) return ti.command.join(' ');
  if (typeof ti.cmd === 'string') return ti.cmd;
  return '';
}

// PreToolUse で止める（両方の AI が理解する形：JSON＋終了コード0）
export function deny(reason) {
  process.stdout.write(
    JSON.stringify({
      hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason },
    }),
  );
  process.exit(0);
}

// このファイルが直接実行されたか（テストから import されたときは false）
export function isMain(metaUrl) {
  if (!process.argv[1]) return false;
  try {
    return pathToFileURL(fs.realpathSync(process.argv[1])).href === pathToFileURL(fs.realpathSync(fileURLToPath(metaUrl))).href;
  } catch {
    return false;
  }
}
