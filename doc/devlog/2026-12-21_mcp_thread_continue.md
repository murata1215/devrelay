# MCP から既存スレッドの続きに書き込む（list_threads / post_to_thread / get_thread_turn）— 2026-12-21

## 背景
MCP の `submit_instruction` / `ask_project` は毎回新しい Session（スレッド）を作る。WebUI 等で始めた既存スレッドの続きに、MCP クライアント（Claude Duet 等）から指示・質問を書く手段が無かった。

## 方式: 既存ツールに `sessionId` を足さず、新ツール 3 本で足す
後続ツールが「1 Session = 1 ターン」を前提にしているため。
- `approve_implementation` は `approvedAt=null` と `planAiSessionId` が条件 → 一度 exec したスレッドでは必ず失敗する
- `get_answer` は `kind='question'` の Session しか受け付けない
- `get_build_status` は最新の `exec` メッセージを目印にする

引数の有無で後続ツールの意味が変わると LLM が誤用しやすい。新ツールなら既存ツールのコード・スキーマは不変（テストで固定）。

## 新ツール（`DEVRELAY_MCP_THREAD_CONTINUE`、既定 ON、`0` で 3 ツールとも未登録）
- `list_threads(projectId?, limit?)` — 自分のスレッド一覧（`GET /api/threads` と同じ除外条件）。`running` / `pendingPlanId` / `writableModes` / `blockedReason` を返す。
- `post_to_thread(sessionId, message, mode?, attachments?)` — `mode:'instruction'`（既定）は WebUI チャットと同じ plan ターン（`forceNewSession=false`・スレッドの scope を継続・chat ポリシー）。`mode:'question'` は `ask_project` と同じ読み取り専用（ask ポリシー + `buildAskPromptPrefix`、添付不可）。`ChannelSession` は触らない（WebUI のタブを奪わない）。
- `get_thread_turn(sessionId, turnId)` — 返答の状態（queued / running / answered / failed / superseded）と本文。返答が承認待ちプランなら `pendingPlanId` を返し、`approve_plan` へ誘導する。

## 権限チェック（`post_to_thread`、状態変更の前にすべて判定）
判定は純関数 `decideThreadWrite()`（`services/thread-continue-rules.ts`）。順序: notFound → cancelled → questionThread → awaitingApproval → busy → agentOffline。
- 存在しない／他人／一時セッション／プロジェクト・マシン削除済みは**同一文言** `Thread not found`（存在を漏らさない）
- `cancelled` / `questionThread`（ask_project スレッドへ instruction は不可・question は可）/ `awaitingApproval`（未承認の submit_instruction への instruction。question は可）/ `busy`（WebUI 一覧と同じ `resolveRunning()` + レビュー中）/ `agentOffline`
- ended のスレッドは拒否せず再開（`decideSessionReactivation`）。Agent 再起動後は同一 sessionId のまま `startSession` で再確立（`approveInteractivePlan` と同じ手順）
- 同一スレッドへの同時投稿はプロセス内ロック（`acquireThreadWriteLock`）で直列化（サーバーは 1 プロセスのため DB 変更不要）
- 送信失敗時は保存済みの発言と進捗トラッカーを片付ける

## 承認待ちプラン（0045）への最小追加
承認・実行済みの MCP 発スレッドに追記して出た新プランは、従来 `alreadyApproved` で弾かれていた。`usesInteractiveRoute()`（`pending-plan-rules.ts`）を新設し、「origin≠mcp、または 承認済み + `pendingPlanMessageId` あり」を interactive 経路で扱う。未承認の MCP 投入は従来どおり。`list_pending_plans` の OR 条件にも同ケースを追加。

## DB・再起動
- DB 変更なし（マイグレーション番号は消費しない。0045 と衝突しない）
- サーバー再起動が必要（0045 適用が前提）。Agent 変更なし（`u` 不要）

## 既知の限界・リスク
- MCP から書いた発言は WebUI のタブに即時には出ない（再読込で出る）。進捗は既存の参加者通知で出る
- instruction のプランが承認待ちに載るのは AI がプランの印を書いたとき（`DEVRELAY_THREAD_STATE_BADGE=0` だと載らない）。0045 と同じ制約
- question の返事にプランの印が混じって承認待ちに載るのを避けるため、question ターンには「印を書かない」固定文（`QUESTION_NO_PLAN_MARKER_LINE`）を付ける
- question は `ask_project` のようなレート制限を持たない（同一スレッドへの連投は busy で止まる）
- 未承認の submit_instruction へのプラン修正は `awaitingApproval` で断る（`approve_implementation` の note で代用）

## テスト
`thread-continue-rules.test.mjs`（判定表・順序・状態導出・limit・ロック）、`mcp-thread-continue-wiring.test.mjs`（キルスイッチ内登録・既存ツールに sessionId 無し・forceNewSession=false・ChannelSession 非更新）、`pending-plan-rules.test.mjs`（承認済み MCP スレッドの追記プラン + 退行防止）。
