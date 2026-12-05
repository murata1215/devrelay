# 2026-11-28 ｜ 要約スイッチサイクル: 本文要約をプロジェクト単位で ON/OFF

## 要求

AI 回答契約サイクル（2026-11-27、#391）で「本文は要約、詳細ページに元文全文」という挙動を
全プロジェクト一律で有効にした。ユーザーから「要約スイッチ ON の時だけ要約するようにしよう。
上部のスイッチの一つに要約を入れよう」と指示があり、チャット画面ヘッダーの「自動承認/Ask無効/
端末/Sandbox」の並びに「要約」トグルを追加し、プロジェクト単位（案 A、ユーザー指定）で
ON/OFF できるようにする。既定は OFF（既存の全プロジェクトは要約されない状態から始まる）。

## 実行

DB: `Project.replySummaryEnabled`（既定 false）を追加（`db/changes/0040_project_reply_summary_enabled.sql`、
`sandboxEnabled`/`terminalMode` と同形）。

サーバー: 純関数 `decideReplySummaryGate({ envEnabled, projectEnabled })`（`reply-summary-rules.ts`）
を新設し、`DEVRELAY_REPLY_SUMMARY`（組織全体のキルスイッチ）と `Project.replySummaryEnabled`
（プロジェクト単位）の AND でのみ要約してよいと判定する。3 箇所でゲート:

1. `response-split.ts`（`resolveLiveDeliveryContent`）: `Session → Project.replySummaryEnabled` を
   1 回問い合わせ（一時セッション・messageId 無しは問い合わせ自体を省略）、ゲートを通らなければ
   要約 AI を呼ばず、共有リンクも発行しない（情報を落とさない方針は維持＝元文をそのまま返す）
2. `reply-summary.ts`（`generateReplySummary`）: 呼び出し側から渡された `projectReplySummaryEnabled`
   が false なら関数冒頭で即 null（課金する AI 呼び出し直前に置く最後の砦。
   `decideSandboxDispatch` と同じ fail-closed の考え方。DB は再問い合わせしない）
3. `agent-manager.ts`（`sendPromptToAgent`）: 既存のセッション取得クエリに
   `project.replySummaryEnabled` を相乗りさせ（新規 DB 問い合わせなし）、AI 回答契約の前置文
   （`BRIEF_REPLY_PROMPT_LINE`）を送る条件に追加。要約しないプロジェクトに「本文用要約は
   サーバー側で別に作る」という実態と異なる指示を送らないため。スレッド状態バッジ用の
   印の前置（`PLAN_MARKER_PROMPT_LINE`）は別機能のため対象外（混線させない）

API: `GET/PUT /api/projects/:id/reply-summary`（`terminal-mode`/`sandbox` と同形）。`GET` は
`keyConfigured`（本人の要約用 AI プロバイダー鍵の有無、鍵の中身は返さない）も返す。

WebUI: `reply-summary-toggle-rules.ts` 新設（`decideReplySummaryToggle()`、鍵未設定なら ON/OFF に
関わらず案内を優先）。ChatPage.tsx に 5 つ目のトグル（Sandbox の直後）。Sandbox と異なり
Agent の capability 申告は不要なため常に押せる（鍵未設定時は title で案内するのみ）。

## 検証

`pnpm build` 全6パッケージ green。apps/server 2399件（新規: reply-summary-rules 4件・
response-split-service-wiring 1件・reply-summary-gate-wiring 3件、全 green）。apps/web 1131件
（新規: reply-summary-toggle-rules 4件、`tsconfig.test.json` の `include` に新規ファイルを
追加していなかったため一度 fail→追加して green）。ChatPage.tsx 行数ピンを 4683→4733 に更新
（renderMarkdown 出現数・LitePage.tsx は無変更のため据え置き）。web バンドルに `require(`
残留なし。

実機確認はユーザーの DB 適用・サーバー再起動後に実施予定（要約 OFF で全文表示→ON で
要約+詳細リンク→詳細ページに元文全文、の一連）。

## 発見

なし（設計どおりに実装できた）。
