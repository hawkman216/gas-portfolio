// リポジトリの構成のテスト：どのデモも同じ形になっているかを確かめる。
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadGas } from './helpers/load-gas.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const demos = fs
  .readdirSync(path.join(ROOT, 'demos'), { withFileTypes: true })
  .filter((d) => d.isDirectory())
  .map((d) => d.name);

describe('デモの構成', () => {
  it('デモが1つ以上ある', () => {
    expect(demos.length).toBeGreaterThan(0);
  });

  for (const demo of demos) {
    it(`${demo}：src/appsscript.json・.clasp.json.example・テストがある`, () => {
      const dir = path.join(ROOT, 'demos', demo);
      expect(fs.existsSync(path.join(dir, 'src', 'appsscript.json'))).toBe(true);
      expect(fs.existsSync(path.join(dir, '.clasp.json.example'))).toBe(true);
      const tests = fs.existsSync(path.join(dir, 'test')) ? fs.readdirSync(path.join(dir, 'test')).filter((f) => f.endsWith('.test.js')) : [];
      expect(tests.length).toBeGreaterThan(0);
    });

    it(`${demo}：.clasp.json の rootDir が src`, () => {
      const example = JSON.parse(fs.readFileSync(path.join(ROOT, 'demos', demo, '.clasp.json.example'), 'utf8'));
      expect(example.rootDir).toBe('src');
    });
  }

  it('loadGas はフォルダ名がないとエラーにする', () => {
    expect(() => loadGas()).toThrow('フォルダ名');
    expect(() => loadGas('no-such-demo')).toThrow('見つかりません');
  });
});
