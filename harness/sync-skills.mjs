#!/usr/bin/env node
// スキルの同期：正本 .agents/skills/（Codex が読む）→ .claude/skills/（Claude Code が読む）
//   node harness/sync-skills.mjs          … コピーする（正本にないスキルは消す）
//   node harness/sync-skills.mjs --check  … ずれていれば一覧を出して終了コード1
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isMain } from './hooks/lib.mjs';

function listFiles(dir, base = dir) {
  if (!fs.existsSync(dir)) return [];
  const out = [];
  for (const name of fs.readdirSync(dir)) {
    const p = path.join(dir, name);
    if (fs.statSync(p).isDirectory()) out.push(...listFiles(p, base));
    else out.push(path.relative(base, p).split(path.sep).join('/'));
  }
  return out.sort();
}

export function checkSkillsSync(root) {
  const src = path.join(root, '.agents', 'skills');
  const dst = path.join(root, '.claude', 'skills');
  if (!fs.existsSync(src)) return { ok: true, diffs: [] };
  const a = listFiles(src);
  const b = listFiles(dst);
  const diffs = [];
  for (const f of a) {
    if (!b.includes(f)) diffs.push(`${f} がない`);
    else if (!fs.readFileSync(path.join(src, f)).equals(fs.readFileSync(path.join(dst, f)))) diffs.push(`${f} が違う`);
  }
  for (const f of b) if (!a.includes(f)) diffs.push(`${f} は正本にない`);
  return { ok: diffs.length === 0, diffs };
}

export function syncSkills(root) {
  const src = path.join(root, '.agents', 'skills');
  const dst = path.join(root, '.claude', 'skills');
  fs.rmSync(dst, { recursive: true, force: true });
  fs.mkdirSync(dst, { recursive: true });
  for (const f of listFiles(src)) {
    const to = path.join(dst, f);
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.copyFileSync(path.join(src, f), to);
  }
  return listFiles(dst);
}

if (isMain(import.meta.url)) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  if (process.argv.includes('--check')) {
    const r = checkSkillsSync(root);
    if (r.ok) console.log('スキルは同期済みです。');
    else {
      console.error('スキルがずれています：\n- ' + r.diffs.join('\n- '));
      process.exit(1);
    }
  } else {
    const files = syncSkills(root);
    console.log(`.claude/skills/ に ${files.length} ファイルをコピーしました。`);
  }
}
