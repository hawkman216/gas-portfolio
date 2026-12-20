#!/usr/bin/env node
// H2 ファイルを書く前：個人情報・秘密情報・秘密ファイルへの書き込みを止める
// 「顧客の実データを AI に入れない・保存しない」の最後の砦。完全ではないので、誤検知・見逃しは改善ログへ。
import path from 'node:path';
import { readStdinJson, findProjectRoot, loadConfig, extractWrites, deny, logEvent, isMain } from './lib.mjs';

// 秘密ファイル（書き込み禁止）。.env.example のような見本は許可
const SECRET_FILES = [
  { re: /^\.clasprc\.json$/i, label: 'clasp の認証情報（.clasprc.json）' },
  { re: /^\.env(\..+)?$/i, label: '環境変数ファイル（.env）', allow: /\.(example|sample|template)$/i },
  { re: /^(credentials|client_secret|service[-_]?account).*\.json$/i, label: 'Google の認証情報ファイル' },
  { re: /\.(pem|p12|key)$/i, label: '秘密鍵ファイル' },
  { re: /^id_(rsa|ed25519|ecdsa)$/i, label: 'SSH の秘密鍵' },
];

const SECRET_PATTERNS = [
  { re: /-----BEGIN [A-Z ]*PRIVATE KEY-----/, label: '秘密鍵' },
  { re: /\bAKIA[0-9A-Z]{16}\b/, label: 'AWS のアクセスキー' },
  { re: /\bgh[pousr]_[A-Za-z0-9]{36,}\b/, label: 'GitHub のトークン' },
  { re: /\bgithub_pat_[A-Za-z0-9_]{22,}\b/, label: 'GitHub のトークン' },
  { re: /\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{20,}\b/, label: 'OpenAI／Anthropic の API キー' },
  { re: /\bxox[abprs]-[A-Za-z0-9-]{10,}\b/, label: 'Slack のトークン' },
  { re: /\bAIza[0-9A-Za-z_-]{35}\b/, label: 'Google の API キー' },
  { re: /\bya29\.[0-9A-Za-z_-]{20,}/, label: 'Google のアクセストークン' },
  { re: /\b1\/\/0[0-9A-Za-z_-]{20,}/, label: 'Google のリフレッシュトークン' },
];

const EMAIL = /[A-Za-z0-9._%+-]+@([A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,})/g;
// 日本の電話番号（ハイフンあり・なし）
const PHONE = /(?<![\d-])(0\d{1,4}-\d{1,4}-\d{3,4}|0[5789]0\d{8}|0\d{9})(?![\d-])/g;
// 12桁の番号（マイナンバーの形）
const MYNUMBER = /(?<![\d-])(\d{4}[- ]?\d{4}[- ]?\d{4})(?![\d-])/g;

const onlyZeros = (digits, keep) => /^0+$/.test(digits.slice(keep));

export function findViolations(writes, config) {
  const found = [];
  const allowedDomains = config.allowedEmailDomains.map((d) => d.toLowerCase());
  const allowedEmails = config.allowedEmails.map((d) => d.toLowerCase());
  for (const { path: p, text } of writes) {
    const rel = (p || '').split(path.sep).join('/');
    if (config.ignorePaths.some((ig) => rel.includes(ig))) continue;
    const base = path.basename(rel);
    for (const f of SECRET_FILES) {
      if (f.re.test(base) && !(f.allow && f.allow.test(base))) found.push(`${f.label} に書き込もうとしています（${base}）`);
    }
    if (!text) continue;
    for (const s of SECRET_PATTERNS) {
      if (s.re.test(text)) found.push(`${s.label}らしき文字列`);
    }
    for (const m of text.matchAll(EMAIL)) {
      const email = m[0].toLowerCase();
      const domain = m[1].toLowerCase();
      const ok =
        allowedEmails.includes(email) ||
        allowedDomains.some((d) => domain === d || domain.endsWith('.' + d)) ||
        /\.(test|example|invalid|localhost)$/.test(domain);
      if (!ok) found.push(`メールアドレス（${m[0]}）`);
    }
    for (const m of text.matchAll(PHONE)) {
      const digits = m[1].replace(/-/g, '');
      if (!onlyZeros(digits, 3)) found.push(`電話番号らしき数字（${m[1]}）`);
    }
    for (const m of text.matchAll(MYNUMBER)) {
      const digits = m[1].replace(/[- ]/g, '');
      if (!onlyZeros(digits, 0) && digits !== '123456789012') found.push(`12桁の番号（マイナンバーの形：${m[1]}）`);
    }
  }
  return [...new Set(found)];
}

function main() {
  const input = readStdinJson();
  const root = findProjectRoot(input);
  const config = loadConfig(root);
  const writes = extractWrites(input);
  if (!writes.length) return;
  const found = findViolations(writes, config);
  if (!found.length) return;
  logEvent(root, { hook: 'H2', action: 'deny', tool: input.tool_name, found });
  deny(
    [
      'H2（個人情報・秘密のガード）が書き込みを止めました：',
      ...found.map((f) => `- ${f}`),
      '顧客の実データや秘密情報は書き込めません。ダミー（メールは example.com、電話は 000-0000-0000 のようにすべて0）に置き換えてください。',
      '誤検知だと思う場合は、回避せずにユーザーに伝え、harness/config.json の許可リストに足すか相談してください。',
    ].join('\n'),
  );
}

if (isMain(import.meta.url)) main();
