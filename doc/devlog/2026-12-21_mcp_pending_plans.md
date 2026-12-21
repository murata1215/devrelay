# MCP 承認待ちプラン（list_pending_plans / approve_plan / reject_plan）— 2026-12-21

## 背景
WebUI のスレッドで出たプランを MCP クライアント（Claude Duet 等）から承認できず、同じ指示を `submit_instruction` で投げ直して回避していた。

## 真因
- `submissionId` の正体は `Session.id` なので `get_plan` は WebUI のスレッドでも読める。
- `approve_implementation` の `evaluateApproveGuard()` が `Session.planAiSessionId` を必須にしているが、これを書くのは `submit_instruction` が採番した `planTurnId` のターン完了報告だけ。WebUI のターンでは構造的に埋まらず、必ず `planAiSessionMissing` で弾かれる。
- 二重承認の防止印 `approvedAt` はスレッドに1回きり。WebUI のスレッドは「プラン→e→またプラン」と続くため2回目以降を承認できない。
- 「今承認待ちのプラン」を表す状態が無かった（`planReadyAt` は初回のみで消えない）。

## 変更
- DB 0045: `Session.pendingPlanMessageId` / `pendingPlanAt` + `(userId, pendingPlanAt)` index（nullable・backfill なし）。
- 記録: `agent-manager.ts` handleAiOutput で、プランの印付きの非 exec ターン完了時に最新 AI Message id を毎回上書き（質問ターン・一時セッション除外）。
- 消去: `sendPromptToAgent`（次の発言）・`execConversation`（e/exec/承認）の入口で `clearPendingPlan()`。入口を問わず効くので `e` 実行後の MCP 承認は `notPending` で弾かれる。
- 新ツール（`DEVRELAY_MCP_PENDING_PLANS`、既定 ON、`0` で3ツール未登録＋記録/消去も停止）:
  - `list_pending_plans(projectId?, limit?)` — 自分のスレッドのみ。通常スレッド（pendingPlanMessageId あり）+ MCP 発の未承認 submission。
  - `approve_plan(planId|sessionId, note?)` — MCP 発は `approveMcpSubmission()`（approve_implementation 本体を切り出したもの、挙動不変）、通常スレッドは `services/interactive-plan-approval.ts`（`pendingPlanMessageId` の一致で atomic claim → `e` と同じ手順で exec）。
  - `reject_plan(planId|sessionId, reason?)` — MCP 発は cancel_submission と同じ claim、通常スレッドは承認待ちを外すだけ（スレッドは続行可、`[reject] 理由` を監査として保存）。
- 判定は `services/pending-plan-rules.ts`（純関数）。エラーコード: notFound / ambiguousId / question / cancelled / alreadyApproved / notPending / superseded / planNotReady / agentOffline / planAiSessionMissing。
- 他人のスレッドは存在しない場合と同一文言の notFound。

## 後方互換
`approve_implementation` / `submit_instruction` / `get_plan` / `cancel_submission` の引数・文言・挙動は不変（テストで固定）。

## 既知の限界
- 通常スレッドの承認待ちは AI がプランの印（`<!-- devrelay:plan -->`）を書いたかに依存。書き忘れたプランは一覧に出ない（WebUI で `e`）。`DEVRELAY_THREAD_STATE_BADGE=0` だと印の指示自体が送られず一覧に出ない。
- 0045 適用前に出たプランは一覧に出ない（backfill しない）。
- MCP から承認した exec は会話履歴に `[exec]` ではなく `exec` と表示される（`get_build_status` のアンカーと揃えるため）。

## 適用
DB 0045 を人が psql で適用 → `cd /opt/devrelay && pnpm restart:server`。Agent 変更なし（`u` 不要）。
テスト: `tests/pending-plan-rules.test.mjs`・`tests/mcp-pending-plans-wiring.test.mjs`。
