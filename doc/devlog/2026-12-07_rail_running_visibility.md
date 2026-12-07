# Pulse 実行中可視性サイクル（2026-12-07）

## 背景・きっかけ

ユーザーが WebUI のスクリーンショットを提示し「処理は動いているっぽいけど、右の Pulse でくるくる
していない。mahjong なんでだろう？」と質問。画面では `mahjong` プロジェクトのスレッドが
「● 処理中...（2466s）」と本文に表示されているのに、右レール「Pulse」（会話履歴レール、直近
20スレッド横断）に `mahjong` の行自体が存在しなかった。

## 調査

Explore エージェントに Pulse の実装（`ConversationRail.tsx`・`useConversationFeed.ts`・
`GET /api/threads`・`thread-activity.ts`・`in-flight-turns.ts`）を調べさせ、以下を特定した。

- Pulse は `GET /api/threads?limit=20`（全プロジェクト横断）を呼び、サーバーは
  `orderBy: { lastActiveAt: 'desc' } , take: 20` で切る（`api.ts`）
- `Session.lastActiveAt` を更新する `touchSessionActivity()` の呼び出しは4箇所のみ:
  チャットの `exec`・チャットの通常プロンプト・MCP `submit_instruction`・MCP `ask_project`
- **MCP `approve_implementation`（プラン承認 → exec 開始）だけがこれを呼んでいなかった**
  （`mcp/tools.ts` が `execConversation()` を直接呼ぶだけで `touchSessionActivity()` が無い）
- 結果、`mahjong` の `lastActiveAt` は「プラン投入時刻（2時間前）」のまま更新されず、Pulse の
  20件カットオフ（6行目で既に「1時間前」）から溢れて行ごと消えていた
- 左ペイン（`ThreadList.tsx`）に出ていたのは、そちらが「プロジェクト指定・50件」で呼んで
  いるため、全プロジェクト合算20件という Pulse 固有の条件でしか再現しない
- 副次的に、`RUNNING_DISPLAY_TTL_MS`（表示用「実行中」TTL、既定30分）も、41分経過していた
  本件のような長時間 exec では行が出ていてもスピナーが消える状態だった

## 変更内容

### 1. `approve_implementation` で `lastActiveAt` を更新する（根治）

`apps/server/src/mcp/tools.ts`: `execConversation()` 成功直後に `touchSessionActivity(submissionId)`
を1行追加。既存4経路と揃える。

### 2. 実行中スレッドは件数上限に関係なく必ず出す（多層防御）

今後また別経路で `lastActiveAt` の更新漏れが起きても、「動いているのに Pulse から消える」が
起きないようにする独立した安全策。

- 新規 `apps/server/src/services/rail-running-first.ts`（純関数、外部 import ゼロ）:
  `mergeRunningFirst()`（ページに無い実行中の行を先頭に差し込み `limit` で切り詰める）・
  `isRailRunningFirstEnabled()`（キルスイッチ、既定 ON）
- `apps/server/src/routes/api.ts`: `GET /api/threads` で、実行中ターン台帳（`inFlightTurns.listAll()`）
  に載っているがページに含まれていないセッションを同一の where 条件（ソフトデリート除外・
  一時セッション除外・空の ended 除外）で追加取得し、`mergeRunningFirst()` でマージする
- キルスイッチ `DEVRELAY_RAIL_RUNNING_FIRST`（既定 ON）

### 3. 長時間 exec でスピナーが消える問題

`apps/server/src/services/thread-activity.ts`: `RUNNING_DISPLAY_TTL_MS` の既定値を
**30分 → 2時間**に変更し、`DEVRELAY_RAIL_RUNNING_TTL_MS` で可変にする（`resolveRunningDisplayTtlMs()`、
clamp 5分〜6時間。台帳本体（`inFlightTurns`）の6時間 TTL は超えさせない）。

## DB 変更

なし。

## 検証結果

- `pnpm build`（モノレポ全体）→ green
- `cd apps/server && node --test tests/rail-running-first.test.mjs tests/thread-activity.test.mjs` → green（新規・追加分含む）
- `cd apps/server && node --test tests/` → 2656 tests pass / 0 fail
- `cd apps/web && pnpm test` → 1296 tests pass / 0 fail
- `cd packages/shared && node --test tests/` → 230 tests pass / 0 fail
- 実機での Pulse 表示確認（承認後に行が出るか・スピナーが2時間持続するか）は未実施（再起動後に確認予定）

## 変更ファイル一覧

- `apps/server/src/mcp/tools.ts`（変更）
- `apps/server/src/services/rail-running-first.ts`（新規）
- `apps/server/tests/rail-running-first.test.mjs`（新規）
- `apps/server/src/services/thread-activity.ts`（変更）
- `apps/server/tests/thread-activity.test.mjs`（変更）
- `apps/server/src/routes/api.ts`（変更）
- `CLAUDE.md`（変更）

未コミット（ユーザーの指示があれば commit + push する。他に未コミットの作業が複数サイクル分
ステージされているため、別コミットに分ける）。

## 補足（別件、未対応）

調査中にサーバーのエラーログに `⚠️ [agent-frame] machineId mismatch normalized: agent:ai:output`
という警告が284件たまっていることを発見した。出どころはこの VPS 自身の Agent
（`x220-158-18-103/devrelay`）で、`~/.devrelay/config.yaml` の `machineId`（ローカル生成 ID）と
サーバー DB 上の machineId（cuid）が異なるため、サイクルO1 の `decideAgentFrame` が毎フレーム
検出・正規化して警告を出している。現時点で実害は無い（正規化されるため動作は正常）が、
ログの肥大化と、`DEVRELAY_AGENT_FRAME_MISMATCH=reject` にした場合にこの機体の AI 出力が
全部弾かれるリスクがある。本サイクルでは対応していない（別サイクルで扱う）。
