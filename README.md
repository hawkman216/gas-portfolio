# GAS プロジェクトの雛形

Google Apps Script の自動化を「テストつき」で作るための雛形です。AIエージェント（Claude Code・Codex）用のハーネスが入っています。

## 使い方
1. 親リポジトリ（Eco_Independent）で作成する：`node harness/new-gas-project.mjs <作成先のフォルダ>`
2. 作成先で `npm install`
3. `npm test`（サンプルのテストが通ることを確認）
4. `.clasp.json.example` を `.clasp.json` にコピーして、スクリプト ID を入れる
5. `clasp push` で GAS に反映する

## 構成
| パス | 中身 |
|---|---|
| `src/` | GAS に反映するコード（`Code.js` はサンプル：明細をカテゴリごとに集計） |
| `test/` | Vitest のテスト。`helpers/load-gas.js` が `src/` を GAS と同じ形で読み込み、`helpers/fakes.js` が GAS のサービスの偽物 |
| `docs/` | 機能ごとの `spec.md`・`test-cases.md` |
| `harness/` | フック（作成時にコピーされる）と設定 |
| `AGENTS.md`・`CLAUDE.md` | AI 向けのルール |

> このファイルは、デモを作ったらデモの説明（何ができるか・作業前後のスクリーンショット・使い方・テスト結果）に書き換えてください。
