# GAS 業務自動化ポートフォリオ

Google Apps Script（GAS）で、スプレッドシートや Gmail を使った「毎日の手作業」を自動化するデモ集です。
どのデモも、**架空のデータ**で動かしたものです。各デモの README に、できること・作業前後の画面・使い方・テストの結果を載せています。

## デモ一覧

| デモ | できること | 状態 |
|---|---|---|
| [d0-income-time](demos/d0-income-time/) | 作業時間と収支を書くだけで、月ごとの利益・実質時給・案件別の作業時間を自動で集計 | 自動テスト済み・実シートの確認待ち |
| [d1-monthly-report](demos/d1-monthly-report/) | 事業所から毎月届く実績報告（CSV・Excel）をフォルダに入れて押すだけで、様式のぶれを整えて1つにまとめ、月別の集計と未提出の一覧を作る | 自動テスト・実シートで確認済み |
| [d2-receipt](demos/d2-receipt/) | フォームで受けた寄付・会費の申込みに、入金日を書いて押すだけで、番号つきの領収書 PDF を作って Drive に保存し、メールで送る（再発行・送り直し・二重送信の防止つき） | 自動テスト・実シートで確認済み |
| [d3-deadline-notice](demos/d3-deadline-notice/) | 資格・契約・点検の期限を一覧に書いておくだけで、毎朝、近いもの・過ぎたものだけを担当者ごとに1通のメールで知らせる（段階ごとに1回だけ・完了で次の周期へ・履歴つき） | 自動テスト済み・実シートの確認待ち |
| [sample-summary](demos/sample-summary/) | 明細をカテゴリごとに合計して、別のシートに書き出す（雛形のサンプル） | サンプル |

## このリポジトリの作り
| パス | 中身 |
|---|---|
| `demos/<デモ名>/src/` | GAS に反映するコード（デモごとに別の GAS プロジェクト） |
| `demos/<デモ名>/test/` | そのデモの自動テスト（Vitest） |
| `demos/<デモ名>/docs/` | 仕様（`spec.md`）とテストケース（`test-cases.md`） |
| `demos/<デモ名>/.clasp.json.example` | clasp の設定の見本 |
| `test/helpers/` | 全デモで共通のテスト用の道具（GAS と同じ読み込み方・GAS のサービスの偽物） |
| `harness/` | AI エージェント用のフックと設定 |

## 使い方（開発者向け）
```bash
npm install
npm test                      # 全デモのテスト
cd demos/<デモ名>
cp .clasp.json.example .clasp.json   # スクリプト ID を入れる（.clasp.json は Git に入らない）
clasp push                    # そのデモだけを GAS に反映
```
