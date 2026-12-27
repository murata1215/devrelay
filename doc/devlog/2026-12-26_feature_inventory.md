# 機能一覧画面（2026-12-26）

## 目的
整理（リファクタリング・機能の棚卸し）の前に、全機能と利用状況を 1 画面で見て要否を決められるようにする。

## 内容
- `/features`（システム管理者のみ）。1 機能 1 行で、使う場所・利用状況・状態・関連設定・判断（残す/やめる/保留）とメモ
- 定義は `apps/server/src/services/feature-catalog.ts`、利用状況と状態は `feature-inventory.ts`、API は `routes/features-api.ts`
- 判断は本人の `UserSettings`（`feature_decisions`）に保存。記録のみで機能は止まらない。DB 変更なし、Agent 無改造
- 利用状況は DB に記録があるものだけ。指標が無い機能は「記録なし」（未使用とは区別）

## 載せ忘れ検査
`apps/server/tests/feature-catalog.test.mjs` が、App.tsx の Route・チャットコマンド・MCP ツール・配布スキル・
サーバー側の `DEVRELAY_*` が一覧に載っていることを検査する。Agent 側の環境変数は対象外。
`DEVRELAY_AGENT_REPO_TOKEN` は「専用ファイル以外に名前を書かない」既存ガードのため一覧に載せない。
