#!/usr/bin/env node
// H1 セッション開始：進捗管理.md の要約を表示する（背骨を読む）
// 標準出力に書いた文章が、AI への追加の文脈になる（Claude Code・Codex 共通）。
import fs from 'node:fs';
import path from 'node:path';
import { readStdinJson, findProjectRoot, loadConfig, isMain } from './lib.mjs';
import { checkSkillsSync } from '../sync-skills.mjs';

const strip = (s) => s.replace(/\*\*/g, '').replace(/`/g, '').trim();

export function localDate(now = new Date()) {
  return new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
}

export function summarizeProgress(md, today = localDate()) {
  const lines = md.split(/\r?\n/);
  const field = (label) => {
    const l = lines.find((x) => x.replace(/^[-*]\s*/, '').startsWith(label));
    return l ? strip(l.replace(/^[-*]\s*/, '').slice(label.length)) : null;
  };
  const updated = field('最終更新：');
  const phase = field('現在のフェーズ：');
  const deadline = field('次の判断の基準日：');

  // 現在のフェーズの見出し（例：「## Phase 0」）の下にある未完了・作業中のタスク
  const open = [];
  const phaseKey = phase ? (phase.match(/Phase\s*\d+/) || [null])[0] : null;
  if (phaseKey) {
    let inSection = false;
    for (const l of lines) {
      if (l.startsWith('## ')) inSection = l.includes(phaseKey);
      else if (inSection && /^\s*-\s*\[( |~)\]/.test(l)) open.push(strip(l.replace(/^\s*-\s*/, '')));
    }
  }

  // 今週のタスク表から今日の行
  const [, mm, dd] = today.split('-').map(Number);
  const todayKey = `${mm}/${dd}`;
  let todayRow = null;
  for (const l of lines) {
    const cells = l.split('|').map((c) => c.trim());
    if (cells.length > 3 && cells[1].startsWith(todayKey) && !/^\d+\/\d+〜/.test(cells[1])) {
      todayRow = { time: cells[2], todo: strip(cells[3]).replace(/<br>/g, ' ／ '), who: cells[4] ? strip(cells[4]) : '' };
      break;
    }
  }

  // 作業ログの最新日付
  let lastLog = null;
  let inLog = false;
  for (const l of lines) {
    if (l.startsWith('## ')) inLog = l.includes('作業ログ');
    else if (inLog) {
      const m = l.match(/^###\s*(\d{4}-\d{2}-\d{2})/);
      if (m) {
        lastLog = m[1];
        break;
      }
    }
  }

  const ref = lastLog || (updated && (updated.match(/\d{4}-\d{2}-\d{2}/) || [null])[0]);
  const daysSince = ref ? Math.round((Date.parse(today) - Date.parse(ref)) / 86400000) : null;

  return { updated, phase, deadline, open, todayRow, lastLog, daysSince };
}

export function render(s, today = localDate()) {
  const out = [];
  out.push(`【H1 セッション開始の要約】今日：${today}`);
  if (s.phase) out.push(`- 現在のフェーズ：${s.phase}`);
  if (s.deadline) out.push(`- 次の判断の基準日：${s.deadline}`);
  if (s.todayRow) out.push(`- 今日の予定（${s.todayRow.time}／${s.todayRow.who}）：${s.todayRow.todo}`);
  if (s.open.length) {
    out.push(`- このフェーズの未完了・作業中（${s.open.length}件中 上位5件）：`);
    for (const t of s.open.slice(0, 5)) out.push(`  - ${t}`);
  }
  if (s.lastLog) out.push(`- 最新の作業ログ：${s.lastLog}`);
  if (s.daysSince !== null && s.daysSince >= 7) {
    out.push(`- ⚠ 最後の記録から${s.daysSince}日たっています。責めずに、前回から進んだことをユーザーに聞いてください。`);
  } else {
    out.push('- 前回から記録していない作業がないか、ユーザーに軽く確認してください。');
  }
  return out.join('\n');
}

function main() {
  const input = readStdinJson();
  const root = findProjectRoot(input);
  const config = loadConfig(root);
  const out = [];
  const file = path.join(root, config.progressFile);
  if (fs.existsSync(file)) {
    out.push(render(summarizeProgress(fs.readFileSync(file, 'utf8'))));
  }
  const sync = checkSkillsSync(root);
  if (!sync.ok) {
    out.push(`- ⚠ スキルのコピーが古くなっています（${sync.diffs.join('、')}）。\`node harness/sync-skills.mjs\` を実行してください。`);
  }
  if (out.length) process.stdout.write(out.join('\n') + '\n');
}

if (isMain(import.meta.url)) {
  try {
    main();
  } catch (e) {
    // 要約に失敗してもセッションは止めない
    process.stderr.write(`H1: ${e.message}\n`);
  }
}
