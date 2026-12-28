# Changelog

> CLAUDE.md から移行した実装履歴（#1-#85）

---

## 実装済み機能

### WebUI のブラウザ保存名を公開パスごとに分離 (2026-12-28)

- 同一ドメインの別パスに DevRelay を 2 つ置くと `localStorage` の `token` を共有し、片方のログインが他方を上書きしていた
- `storageKey()`（`lib/base.ts`）でサブパス配信だけ接尾辞を付ける（ルート配信は不変）。対象はトークン、ピン止めタブ、タブ名、チャット表示設定、通知バナー、ポータル既読
- DB・サーバー・Agent 変更なし（Web の再ビルドのみ）

### 会話履歴の Model 列がモデル切替後に旧モデルを表示する不具合の修正 (2026-12-23)

- `modelUsage` はセッション累計なのに「出力最大のキー」を表示していたため、切り替え直後のターンが累計の多い旧モデルになっていた
- 記録値が Haiku 以外ならそのまま表示し、Haiku・欠落のときだけ前ターンとの差分で補正（`resolveDisplayModel()` / `resolveUsageModel()`）
- 読み出し時の判定なので過去の行も直る。DB・Agent 変更なし（要サーバー再起動）

### モデル追加: Claude Opus 5.6 / Sonnet 5.6 / Gemini Helium (2026-12-23)

- `AI_MODEL_CATALOG.claude` の先頭に `claude-opus-5-6`・`claude-sonnet-5-6`（各5.5の前）、`gemini` に `gemini-helium` を追加（Opus 5.5 は残置）
- 同梱 SDK 0.3.332 のまま Opus 5.6 が警告なしで応答することを実機確認（SDK 据え置き）。devin/opencode/codex は本機で確認できず未変更。DB・Agent 変更なし（要サーバー再起動）

### codex モデル追加: GPT-6.3 Astra / 6.2 / 6.1 世代 (2026-12-21)

- `AI_MODEL_CATALOG.codex` の先頭に5件追加（計14件）。古い codex-cli では 6.2 以降が `model_not_found`
- raw-completion-ai のテストを新カタログに合わせて更新。DB・Agent 変更なし（要サーバー再起動）。詳細 `doc/devlog/2026-12-21_codex_gpt6x_catalog.md`

### MCP スレッド続き書き込み: list_threads / post_to_thread / get_thread_turn (2026-12-21)

- 既存スレッド（WebUI/Discord/Telegram 発を含む自分のもの）の続きに MCP から指示（plan ターン）・質問（読み取り専用）を書ける新ツール3本を追加。既存ツールの引数・挙動は不変
- 承認・実行済みの MCP 発スレッドに追記して出た新プランも `approve_plan` で承認可能に（`usesInteractiveRoute()`）
- キルスイッチ `DEVRELAY_MCP_THREAD_CONTINUE`。DB 変更なし・Agent 変更なし（要サーバー再起動）。詳細 `doc/devlog/2026-12-21_mcp_thread_continue.md`

### MCP 承認待ちプラン: list_pending_plans / approve_plan / reject_plan (2026-12-21)

- WebUI/Discord/Telegram 発を含む自分の承認待ちプランを MCP から一覧・承認・却下できる3ツールを追加（`approve_implementation` 等の既存ツールは不変）
- `Session.pendingPlanMessageId`/`pendingPlanAt` を追加（DB 0045、要 psql 適用）。次の発言・exec 開始・承認・却下で消えるため二重承認は `notPending` で弾かれる
- キルスイッチ `DEVRELAY_MCP_PENDING_PLANS`。Agent 変更なし。詳細 `doc/devlog/2026-12-21_mcp_pending_plans.md`

### whoami: トークンの持ち主の確認口 (2026-12-21)

- `GET /api/auth/whoami` と MCP ツール `whoami` を追加。PAT でもログイントークンでも持ち主（id/name/email）と認証方式（`pat`/`session`）を返す
- 判定を `resolveBearerIdentity()` に一本化（`authenticateMcp()` は薄いラッパー、挙動不変）。`/api/auth/me` は無変更
- キルスイッチ `DEVRELAY_WHOAMI`。DB・Agent 変更なし。詳細 `doc/devlog/2026-12-21_whoami.md`

### devrelay.io 脆弱性診断対応 (2026-12-08)

- 設定の暗号化: 鍵を後から設定できるようにした（`v2:` 形式 + 旧形式の鍵フォールバック + `pnpm settings:rekey`）
- ログイン/登録の試行回数制限（`DEVRELAY_LOGIN_RATE_LIMIT`）
- `/health` の詳細は社内からの要求のみ（`DEVRELAY_HEALTH_DETAIL`）、404 本文の統一
- 詳細 `doc/devlog/2026-12-08_security_scan_fixes.md`

### 機能設定の組織単位化 (2026-12-08)

- ユーザー要望（`.env` に書いていたクロスユーザー系・共有リンク系の設定を組織設定に入れたい）に対応。
  設定画面の組織タブに「機能設定」カードを追加（admin のみ。各項目「サーバー既定に従う／有効／無効」と
  数値 3 項目、実際の適用値を併記）
- `Organization.featureDefaults`（JSON、DB 0044）、`services/org-feature-defaults.ts`、
  `GET/PUT /api/org/features`。キルスイッチ `DEVRELAY_ORG_FEATURE_DEFAULTS`
- 優先順位は 組織 → 環境変数 → 既定。共有リンクの保存期間のみ 組織 → 個人 → 環境変数 → 30 日
  （組織指定中は個人の入力欄を無効化して理由を表示）
- 公開共有リンクの閲覧ルートも所有者の組織設定で判定する（組織で ON・env OFF のとき発行リンクが
  404 になるのを防ぐ。組織で OFF にすると発行済みリンクも閉じる）
- 詳細 `doc/devlog/2026-12-08_org_feature_defaults.md`

### opencode のエラー表示修正 (2026-12-08)

- 返事が届いているのに「モデルの起動に失敗しました」と出る不具合を直した。詳細 `doc/devlog/2026-12-08_opencode_error_after_reply.md`

### opencode モデルカタログ拡張 (2026-12-07)

- opencode のモデル一覧を14件から28件に増やした（実機で応答を確認した Go の14件を追加）。
  詳細 `doc/devlog/2026-12-07_opencode_catalog_v3.md`

### プロジェクトモデル固定サイクル (2026-12-07)

- `l <モデル>` でプロジェクト、`l! <モデル>` でスレッドのモデルを固定できるようにした（`off` で解除）。
  個人設定の変更は `l me:…`。Agent Settings に「モデル」列を追加。DB 0043。詳細 `doc/devlog/2026-12-07_project_model.md`

### Pulse 実行中可視性サイクル (2026-12-07)

- ユーザー「処理は動いているのに右の Pulse（会話履歴レール）でくるくるしていない」を受けて調査。
  真因は MCP `approve_implementation`（プラン承認 → exec 開始）だけが `touchSessionActivity()`
  を呼んでおらず、承認して exec が始まった後も `Session.lastActiveAt` がプラン投入時刻のまま
  更新されないこと。Pulse は `GET /api/threads?limit=20`（全プロジェクト横断）を
  `orderBy: lastActiveAt desc` で呼ぶため、実行中スレッドが20件のカットオフから溢れて
  行ごと消えていた
- `apps/server/src/mcp/tools.ts`: `approve_implementation` に `touchSessionActivity(submissionId)`
  を1行追加して根治（既存4経路と揃える）
- 多層防御として新規純関数 `services/rail-running-first.ts`（`mergeRunningFirst()`）を追加。
  `GET /api/threads` で実行中ターン台帳（`inFlightTurns`）に載っているがページに無い
  セッションを先頭に差し込む。キルスイッチ `DEVRELAY_RAIL_RUNNING_FIRST`（既定 ON）
- スピナー表示 TTL（`RUNNING_DISPLAY_TTL_MS`）を既定30分 → 2時間に延長し、
  `DEVRELAY_RAIL_RUNNING_TTL_MS` で可変化（出力無しで長時間走る exec でスピナーが早期に
  消える問題への対応。`services/thread-activity.ts` の `resolveRunningDisplayTtlMs()`）
- DB 変更なし
- 詳細 `doc/devlog/2026-12-07_rail_running_visibility.md`

### 再起動案内の cwd 事故根治サイクル (2026-12-07)

- ユーザーがホームディレクトリ（`/home/devrelay`。別の pnpm workspace になっている）で
  `pnpm --filter @devrelay/server restart:when-idle` を実行し、「No projects matched the
  filters」のまま **exit 0 で素通りし何も再起動されなかった**事故を根治
- 真因: pnpm は `--filter` のマッチ0件を既定ではエラーにしない。案内文の出どころ
  （`CLAUDE.md`）が `cd` を伴わない裸のコマンドだった
- ルート `package.json` に `restart:server`/`restart:server:status`/`restart:server:force` を
  新設し、`--filter` 経由を廃止（`package.json` が無い場所で打てば pnpm 自身が非ゼロ終了で
  エラーにする構造に変更。実機で `ERR_PNPM_NO_IMPORTER_MANIFEST_FOUND` を確認）
- `apps/server/src/scripts/restart-when-idle.ts` の `.env` 読み込みを
  `import 'dotenv/config'`（cwd 依存）から `__dirname` 基準の明示パス指定に変更
- `CLAUDE.md`・`rules/project.md`・`README.md`/`README_JA.md`・
  `doc/onprem-windows-setup-guide.md` の再起動案内を `cd <path> && pnpm restart:server` 形式に
  統一
- 新規テスト `apps/server/tests/restart-guidance.test.mjs`（案内文・スクリプト定義・
  cwd 非依存の読み込みを機械的に固定）
- DB 変更なし
- 詳細 `doc/devlog/2026-12-07_restart_guidance_cwd_fix.md`

### プロジェクト AI 選択サイクル (2026-12-06)

- ユーザー要望（プロジェクトごとに使う AI を決める仕組みが欲しい。Windows 機移行時に `chatgpt`
  プロジェクトの席が claude のままになり絵が描けなくなった事故がきっかけ）を受け、既存の
  `Project.defaultAi`（新スレッドの既定 AI＝「席」。#307 で `a` コマンドは既にこれも書いていた）の
  不整合4点を根治
- 新スレッド作成時の AI 決定が入口ごとに食い違っていた（`//connect`/`p` だけ「直近スレッドの
  aiTool」を優先、`POST /api/threads`・MCP `submit_instruction`/`ask_project` は `defaultAi` 直読み）
  のを `decideNewThreadAi()` で統一。キルスイッチ `DEVRELAY_PROJECT_AI`（既定 ON）OFF 時は
  `//connect`/`p` のみ旧挙動（直近スレッド継承）に戻る
- Agent の「要求 AI を無断で別ツールへ差し替えた」報告（`agent:session:aiTool`）が
  `Project.defaultAi` まで書き換えていたのを `decideAiToolSubstitutionWrite()` でゲート（既定で
  書き換えない。実行時の差し替え自体は `pickAvailableAiTool()` が毎回やり直すため席を動かす必要が無い）
- コマンド `a!` を新設（`a! 1`/`a! codex` 等）。`a` は従来どおりプロジェクトの席とスレッドの両方を
  変えるが、`a!` はこのスレッドの AI だけを変え、プロジェクトの既定は変えない
- `GET`/`PUT /api/projects/:projectId/default-ai` を新設（既存 `terminal-mode`/`sandbox`/
  `reply-summary` と同形）。WebUI の Agent Settings モーダル「プロジェクト設定」表に「AI」列
  （セレクト）を追加し、プロジェクトの席を一覧・変更できるようにした
- 新規純関数 `services/project-ai-rules.ts`（サーバー）・`lib/project-ai-select-rules.ts`（WebUI）
- DB 変更なし（`Project.defaultAi` は既存列をそのまま使う）
- **追補 (2026-12-07)**: `a!` の後に `a <number>`（短縮形）を使うと scope の無い裸の番号と区別
  できず、直前の `a!` が残した `lastListType='ai:thread'` に引きずられてスレッド限定の切り替えに
  なり、`Project.defaultAi` が変わらないバグを修正。`a <number>`/`a! <number>` はコマンド自身が
  scope を常に明示するようにし、`handleSelect()` はコマンドの scope を `lastListType` より優先する
  設計に変更（裸の番号のときだけ `lastListType` にフォールバック）
- 詳細 `doc/devlog/2026-12-06_project_ai.md`

### MCP list_projects 最近使った順サイクル (2026-12-06)

- ユーザー要望（音声からDevRelayを操作するとき「さっきの続き」を再開しやすくしたい）を受け、
  MCP `list_projects` に任意引数 `sortBy`（既定 `'name'`、`'recent'`）/ `limit` を追加
- 調査の結果、`Project.lastUsedAt` は書き込みコードが存在せず使えないと判明（既存 `GET /api/projects`
  の `orderBy: { lastUsedAt: 'desc' }` も実質無効なソートだった。別件として記録のみ）。代わりに
  `Session.lastActiveAt`/`startedAt` の `groupBy` 集約（`_max`）から導出する（DB 変更なし。
  `max(COALESCE(lastActiveAt, startedAt))` と `greater(max(lastActiveAt), max(startedAt))` の
  数学的同値性を利用。証明は `services/project-recency.ts` のコメントに記載）
- `sortBy:'recent'` のときだけ `lastActivityAt`（最後の指示/質問送信またはビルド完了の新しい方）・
  `lastThreadTitle`（直近スレッドの題名、`title > autoTitle`）・`lastBuildSummary`（最新ビルド
  要約）・`lastThreadId`（`get_conversation_history` へ繋ぐため）を追加で返す。省略時・キルスイッチ
  `DEVRELAY_MCP_LIST_RECENT`（既定 ON）OFF 時は返却 JSON のキー構成まで含めて従来と完全に同一
- 一時セッション（`teamexec_`/`crossquery_`等）は既存 `buildEphemeralSessionIdExclusion()` で
  集約の where から除外。概要取得クエリは `limit` で絞った後に実行するため N+1 にならない
- 新規純関数 `services/project-recency.ts`（外部 import ゼロ、`thread-scope.ts` と同じ流儀）
- 詳細 `doc/devlog/2026-12-06_mcp_list_projects_recent.md`

### 共用調査モードサイクル (2026-12-05)

- ユーザー要望（DB/NFS を読み取り専用に固めた専用調査端末を社内複数人で共用したいが、購読型
  クロスユーザー ask は `CROSS_ASK_TOOLS=['Read','Grep','Glob']` で Bash を構造的に禁止しており
  DB SELECT 等が一切できない）を受け、Bash 禁止の根拠（2026-11-11 の所有者会話記録漏洩事故）が
  成立しない専用プロジェクトに限り、所有者が明示列挙したコマンドだけ Bash を許可できるようにした
- `Project.sharedInvestigation`（既定 false）+ `Project.sharedInvestigationTools`（改行区切りの
  `Bash(cmd *)` 形式、既定 null）を追加（DB 0042）。`DEVRELAY_SHARED_INVESTIGATION`（既定 OFF）・
  `Project.sharedInvestigation`・許可リスト非空・宛先 Agent の `'cross-ask-shared-investigation'`
  capability 申告の4条件 AND（`services/shared-investigation-rules.ts` の `decideSharedInvestigation()`、
  1つでも欠ければ fail-closed で縮退＝ask 自体は通常どおり成立し Read/Grep/Glob のみになる）
- Agent 側（linux/macos）は `cross-ask-scope-rules.ts` の `decideCrossAskToolPermission()` に Bash
  専用分岐を追加し、`plan-permission.ts` の `decideBashCommand()`（`readonlyBashCommands:[]` で
  `cat`/`ls` 等への暗黙フォールバックを使わせない）＋トークン単位の越境チェック（絶対パス・`..`・
  `~`・変数展開・既存の deny パス一覧の拒否）を ai-runner.ts 側で合成して判定する（コールバック注入、
  `plan-permission.ts` の import は「外部 import ゼロ」規約のため行わない）
- 実行/拒否された Bash コマンドの監査は新規実装不要と判明——クロス ask の PreToolUse フックは
  既に無条件で `onAutoApproved`/`onPolicyDenied` を呼んでおり、既存の `ToolApproval` テーブルが
  コマンド全文を含めて自動的に記録する
- Agent Settings モーダルのプロジェクト設定テーブルに「共用調査」トグル＋「ルール編集」ボタン
  （inline textarea）を追加。`agents/windows`（Electron 版）は `plan-gate-hook` 未申告のため
  クロスユーザー ask 自体が成立せず対象外（capability 除外リストに追記のみ）
- 詳細 `doc/devlog/2026-12-05_shared_investigation.md`

### 案件タグ組織設定サイクル (2026-12-05)

- ユーザー指摘（チャット入力欄の上の「🏷 案件」欄を出すか出さないかを設定で分けたい、組織設定に
  入れられるか）を受け、`Organization.usageCaseMode`（DB 0041、`String?`、null=未設定）を追加
- 優先順位は 組織設定 → 新環境変数 `DEVRELAY_USAGE_CASE_MODE` → 旧環境変数
  `DEVRELAY_USAGE_CASE_REQUIRED=1`（'required' 読み替え、後方互換） → 既定 'optional'。
  判定は純関数 `decideUsageCaseMode()`（`services/usage-rules.ts`）に一本化
- 設定画面の組織タブ（admin のみ）に「案件タグ」カードを追加（ラジオ4択: サーバー既定に従う／
  使わない／任意／必須）。API は `GET/PUT /api/org/usage-case`（GET はメンバー全員、PUT は admin）
- `CaseTagBar` が `mode === 'hidden'` のとき自分で `null` を返して消えるため、
  `ChatPage.tsx`/`LitePage.tsx` は無改造（行数ピンのトリップワイヤも更新不要）
- 組織未所属ユーザーには組織設定が届かず、環境変数側（新→旧→既定）がそのまま効く
- 詳細 `doc/devlog/2026-12-05_usage_case_org_setting.md`

### プロジェクト設定サイクル (2026-12-05)

- ユーザー指摘（チャットヘッダーに常時並ぶ5トグル「自動承認/Ask無効/端末/Sandbox/要約」の
  デザインが雑）を受け、プロジェクト単位の3つ（端末/Sandbox/要約）を Agent Settings モーダル
  （`MachinesPage.tsx`）の新設「プロジェクト設定」セクションへ移設。マシン単位の2つ（自動承認/
  Ask無効）は既存トグルのまま変更していない
- 新規 `GET /api/machines/:id/project-settings`（読み取り専用の一括取得ルート。個別 GET を
  プロジェクト数 × 3 回呼ぶのを避けるためだけの集約。判定ロジックは既存の `GET /projects/:id/sandbox`・
  `GET /projects/:id/reply-summary` と同じ関数を再利用、新規ロジックなし。書き込みは既存 PUT 3本を
  そのまま使う）
- 新規 `apps/web/src/lib/project-settings-rules.ts`（純関数、既存 `decideSandboxToggle()`/
  `decideReplySummaryToggle()` を再利用）
- `ChatPage.tsx` から端末/Sandbox/要約の3トグル（state・取得 `useEffect`・ハンドラ）を削除し、
  ヘッダー右側に ⚙ ボタン（`/machines?settings=<machineId>` への遷移、該当マシンの Agent Settings
  モーダルを自動で開く）に差し替え
- DB 変更なし（端末/Sandbox/要約は元々 `@default(false)`）
- 詳細 `doc/devlog/2026-12-05_project_settings_in_agent_modal.md`

### ゴースト進捗ボックス根治サイクル (2026-12-03)

- ユーザー報告（MCP `ask_project` 経由のスレッドで、回答は完了しているのに WebUI の
  「処理中...(Ns)」が消えずに秒数だけ増え続ける）を受け調査。pm2 ログでサーバー側は
  正常完了・進捗トラッカーも回収済みと確認し、残っていたのはブラウザ側 `Tab.progress`
  state だけと特定
- 真因は進捗ボックスを消す唯一の手段 `web:response` が①`sessionParticipants` 登録
  （WS 再接続で自動復帰しない）②`shouldRouteToTab`（sessionId 不一致で drop）
  ③`suppressConnectRef`（`//connect` 送信中は本文の種類を見ず無条件でクリア抑止）
  の3関門を全部通らないと効かず、どれか1つで落ちても復旧手段が皆無だったこと
- 新規 `apps/server/src/services/turn-end-signal.ts`（純関数）: `sessionParticipants`
  登録に依存しないターン終了シグナル（`web:turn:ended`）を、tracker 回収のたびに
  セッション所有者の全ブラウザタブへ無条件配信（`broadcastWebRawMessageToUser()` 流用）
- `POST /api/sessions/:id/switch`・WS 接続時にも「このスレッドは実行中でない」の
  negative ack を追加（再接続直後のゴースト回収）
- 新規 `apps/web/src/lib/progress-lifecycle-rules.ts`（純関数）: `suppressConnect` を
  本文が実際に接続応答のときだけ効かせるよう修正（関門③の根治本体）、
  `web:turn:ended` 照合によるゲート非依存クリア、90秒の自己修復ウォッチドッグ
  （WS 切断中はカウントしない）
- `handleSessionInfo`（ChatPage.tsx）: セッション切替時に古いセッションの進捗が
  残っていれば一緒に破棄（残すと session-mismatch で永久に drop される既存の穴）
- キルスイッチ: `DEVRELAY_TURN_END_SIGNAL`（サーバー、既定 `1`）、
  `localStorage['devrelay-progress-heal']`（WebUI、既定 ON）
- DB 変更なし。`pnpm build` 全6ワークスペース green、node --test: shared 214/214・
  server 2526/2526・web 1256/1256・agents 全 green（詳細 [devlog](devlog/2026-12-03_stale_progress_box.md)）

### 使用モデル誤判定根治サイクル (2026-12-03)

- ユーザー報告（会話履歴の Model 列がほぼ全行 `haiku-4-5-20251001` になっている）を受け調査。
  真因は Claude Agent SDK の `modelUsage`（per-model 使用量マップ）に本体モデル以外に
  セッションタイトル生成（Haiku）・サブエージェント（Task）・コンテキスト圧縮の使用量も
  並ぶ仕様で、DevRelay が「その先頭キー」を使用モデルと決め打ちしていたこと
  （Haiku が先に列挙されると Model 列が丸ごと Haiku 表示になる）
- 同種の事故は 2026-09-20 に raw-completion 経路のみ一度是正済み（`resolveRawUsedModel()`）
  だったが、当時は plan/exec・CLI stream-json・terminal モードを意図的に対象外にしていた
  （「非 rawMode は従来どおり先頭キーのまま変更しない」と明記）。本サイクルでその据え置き分へ展開
- 新規 `packages/shared/src/used-model-rules.ts`（純関数）: `pickMainModelFromUsage()`
  （出力トークン数最大のキーを本体モデルとして採用）・`resolveDisplayModel()`（既存 DB 行の
  表示補正、DB は書き換えない）
- Agent 側（linux/macos）: `ai-runner.ts` で `resolveRawUsedModel()` を rawMode/非rawMode
  両方から呼ぶよう統一、`lastTextAssistantModel` の記録を `parent_tool_use_id` が null の
  メッセージに限定（サブエージェント混入防止）、plan/exec の SDK env にも
  `CLAUDE_CODE_DISABLE_TERMINAL_TITLE=1` を追加（タイトル生成 Haiku 呼び出し自体を抑止）
- Agent 側（linux/macos/windows）: `output-parser.ts`（CLI stream-json 経路）を
  `pickMainModelFromUsage()` に差し替え。`terminal-parser.ts`（linux のみ）は JSONL の
  `isSidechain:true` 行（サブエージェント応答）を集計から除外
- サーバー側: `GET /api/conversations`・`GET /api/sessions/:sessionId/usage`・
  MCP 向け会話履歴（`document-api.ts`）の `model` フィールドを `resolveDisplayModel()` 経由に変更
  （読み出し時の補正のみ、DB の `usageData` は無改変）
- コスト計算（`resolveMessageCost()`）は今回の対象外（ユーザー承認）。Model 表示を直すと
  `modelUsage` の参照キーが変わり金額が動くため、実装前に実機 DB で累計かどうかを確認した
  （2 セッションのサンプルでは `costUSD`/`outputTokens` は単調増加しておらず、SDK 型定義の
  "cumulative across turns" という注記とは裏腹に 1 ターン分の値だった）。ただしサンプルが
  少ないため、金額は今回一切変更しない方針にした
- DB 変更なし。`.ts` 変更のため `pnpm build` 実行・再起動案内あり。Agent 側反映は commit +
  push 後、対象機で `u` が必要
- テスト: `packages/shared/tests/used-model-rules.test.mjs`（新規12件）、
  `agents/linux/tests/output-parser.test.mjs`（新規5件）、
  `agents/linux/tests/terminal-parser-usage.test.mjs`（新規3件）。
  `pnpm build` 全6workspace green。`apps/server` 2516件中2514 pass（残り2件は本サイクル前から
  存在する別サイクル分の未追跡ファイル起因で無関係）。`agents/linux` 1879件中1876 pass・
  `agents/macos` 932件中928 pass（残りはいずれも既知の flaky、本変更ファイルと無関係と確認）、
  `agents/windows` 233件全pass
- 詳細 `doc/devlog/2026-12-03_used_model_resolution.md`

### ゴースト進捗トラッカー根治+コンテキスト使用率の誤算出修正 (2026-12-02)

- ユーザー報告「会話は1ターンしか行っていない新規スレッドなのに"処理中... 27分経過"が止まらず、コンテキスト使用率1171%という明らかにおかしい値で警告が出続ける」を受け調査。実機ログで2つの独立したバグが重なっていたことを確認
- バグ1: Agent 側（`connection.ts`）の `#291-B` コンテキスト警告ロジックが、AI 応答の完了通知（`isComplete:true`）を送った**後**に、警告文を `isComplete:false` の別メッセージとして追送していた。サーバーは完了時点で進捗トラッカーを破棄済みのため、この遅延出力が `ensureTrackerForLateOutput()`（再起動耐性サイクル既定ON）によってゴーストの進捗トラッカーとして再武装され、二度と完了が来ないままハードタイムアウト（既定150分）まで表示が残り続けた
- バグ2: コンテキスト使用率の算出式そのものが壊れていた。SDK/stream-json の `usage` はドキュメント上「ターン内の全API呼び出しの合計」であり現在のウィンドウ占有量ではないが、`cache_read_input_tokens / contextWindow * 100` として扱っていたため軽く100%を超える値（実測1171%）になっていた
- 根治1（サーバー）: `apps/server/src/services/late-output-rules.ts`（新規、純関数）を新設し、`ensureTrackerForLateOutput()` が再武装する前に実行中ターン台帳（`inFlightTurns`）にエントリがあるか確認するようにした（`DEVRELAY_REARM_REQUIRE_INFLIGHT`、既定ON）。無ければ再武装せず出力を捨てる
- 根治2（Agent、linux/macos/windows共通）: `connection.ts` の警告ロジックを `buildContextWarningSuffix()`（文字列を返すだけ）に変更し、完了メッセージ本文へ連結する設計に変更（新しいメッセージを作らない）
- 根治3（Agent、linux/macos、Claude SDK経路）: `ai-runner.ts` の自前計算を SDK 公式 `Query.getContextUsage({ detail: 'summary' })` に置換。Windows（claude を spawn で実行する経路のみ到達していた）は CLI 標準出力から同等の値を得る手段が無いため、壊れた値を見せ続けるよりは安全という判断でコンテキスト警告自体を削除
- DB 変更なし、サーバーAPI・WSプロトコルの型変更なし。テスト: `late-output-rules.test.mjs`（10件）・`late-output-wiring.test.mjs`（4件）新規、`agents/*` の `output-callback-tdz.test.mjs` をコールバックシグネチャ変更に合わせて更新。`pnpm build` 全体 green
- 詳細 `doc/devlog/2026-12-02_phantom_progress_and_context_metric.md`

### Pulse覗き見タブバー広がりバグ根治 (2026-12-02)

- 既存バグ根治: 右レール「会話履歴」（Pulse）から別グループのプロジェクトを1件クリックして覗いただけで、チャットタブバーの絞り込み（右レール Servers で選んだタブグループ）が解除され、タブバーが2行表示から4行表示に広がる
- 原因: `followActiveServerForProject()`（#371由来、消えるタブがアクティブになる事故を防ぐための正当な対策）が、Pulse の行クリック（`handleSelectPreviewProject` 経由）でも常に呼ばれ、どのグループにも属さないプロジェクトを覗くと絞り込みが `null`（＝「すべて」）へ黙って落とされ、`tab_order` に溜まっていた全タブが一斉に表示されてしまっていた
- `apps/web/src/lib/server-filter-rules.ts`（新規、外部import ゼロの純関数）を新設し、「Pulseの覗き見（`SelectIntent:'preview'`）」と「実際に使い始める操作（`'explicit'`）」を区別。`decideServerFollow()` は preview では常に `keep`（絞り込みに触れない）、`selectVisibleTabs()` は絞り込み中でも現在のプレビュータブ（最大1枚）だけは例外的に表示する
- キルスイッチ: `localStorage.setItem('devrelay-server-filter-keep', '0')`（WebUI側のみ、既定有効）
- DB変更なし、Agent側変更なし（`u` 不要）。テスト: 新規 `server-filter-rules.test.mjs`・`server-filter-source-guards.test.mjs`、既存 `lite-shell-rules.test.mjs`・`tab-preview-rules.test.mjs` に追記。`pnpm build` green
- 詳細 `doc/devlog/2026-12-02_pulse_server_filter.md`

### opencode モデルカタログ拡張サイクル (2026-12-03)

- ユーザーから「DeepSeek が無い」と指摘を受け、opencode CLI のモデルカタログを6件→14件に拡張。opencode メンバーに保存済み調査ファイル（`opencode-models-*-verbose.json`、39モデル分）の参照を依頼し、候補11件を選定後、実機疎通確認（`opencode run ... -m <id> --format json`）を全件実行してから採用
- 追加8件: `opencode-go/{hy4-flash,mimo-v2.6-flash,qwen3.8-flash,qwen4-max,minimax-m3.1-flash,gemini-4-argon}` + 無料枠2件 `opencode/{deepseek-v4.1-flash-free,seaglass-alpha-free}`
- **重要な発見**: 候補のうち `opencode-go/deepseek-v4.1-flash`・`opencode-go/deepseek-v4-pro`・`opencode-go/longcat-2.5` の3件は実機疎通確認で失敗したが、原因は認証エラーでもモデル不在エラーでもなく **opencode.ai コンソールの組織設定（プライバシー/リージョン）によるブロック**（`APIError` statusCode 400「hosted outside Europe and the United States」）。ローカルの config/認証ファイルとは無関係なため、DevRelay 側では対応せずカタログに入れないことで対処（ユーザーがコンソールでリージョンを Global に変更すれば使えるようになる）
- 前サイクルのコメントにあった「無料枠は contributor 限定等の制約があり不向き」は未検証の推測で誤りだった。実機疎通確認で無料枠2件とも問題なく動作することを確認し、コメントを訂正
- DB変更なし、Agent側変更なし（`agents/*` は `AI_MODEL_CATALOG` を参照しないため `u` 不要）
- テスト: `packages/shared/tests/model-catalog.test.mjs` の期待値を14件に更新 + リージョン制限3件が含まれないことを固定するテストを追加（25件 green）
- 詳細 `doc/devlog/2026-12-03_opencode_model_catalog.md`

### opencode CLI 統合サイクル (2026-12-02)

- 5つ目の AI プロバイダーとして opencode CLI（npm `opencode-ai`、v1.19.6）を正式サポート。`opencode` という別プロジェクトのエージェントに実機調査（`ask_project` 依頼2回）を依頼し、実機確認済みの仕様（`opencode run --format json` の NDJSON・権限制御・resume・コスト実額取得）に基づいて実装した
- `packages/shared/src/opencode-args.ts`（新規）: argv/env 決定・NDJSON 1行パース・usage 加算・異常系分類の純関数群（`gemini-args.ts` と同じ方針）。`AiTool`/`ModelSelectableAiTool` union に `'opencode'` 追加、`AI_MODEL_CATALOG.opencode` に実機疎通確認済みの6モデル追加
- `agents/{linux,macos,windows}/src/services/ai-runner.ts`: `opencode run --format json --agent {plan|build}` の spawn 分岐・NDJSON パース・30秒ハートビート・resume 空振り対策（`Session not found` 検知）を追加。プランターンは `OPENCODE_PERMISSION` 環境変数で `bash`/`edit`/`webfetch`/`patch` を明示 deny して read-only を構造的に強制（`--agent plan` 単体では `bash` が allow のままという実機発見に基づく対策）
- `apps/server`: `command-parser.ts`（`a`/`ai:`/`l` 許可リスト5箇所）・`user-settings.ts`（`OPENCODE_MODEL_{PLAN,EXEC}`）・`org-ai-defaults.ts`（`MODEL_KEY_PATTERN`）・`submission-guard.ts`（`PLAN_RESUME_CAPABLE_AI_TOOLS`）・`ask-guard.ts`（`ENFORCED_READONLY_AI_TOOLS` に claude/codex と同列で追加、capability ゲート不要の理由を明記）に opencode を追加
- `apps/web/src/pages/SettingsPage.tsx`: `MODEL_SELECTABLE_AI_TOOLS` に追加（チャットの AI セレクタは `availableAiTools` 駆動のためハードコードなし）
- DB 変更なし（`Project.defaultAi`/`Session.aiTool` は String 型、enum はスキーマに0個）
- テスト: `packages/shared` に `opencode-args.test.mjs`（新規22件）+ `model-catalog.test.mjs`/`command-classify.test.mjs` 追加、`apps/server` に `command-parser-ai-tools.test.mjs`（新規）+ `ask-guard.test.mjs`/`submission-guard.test.mjs`/`org-ai-defaults.test.mjs` 更新、`agents/{linux,macos,windows}` の `session-state-policy.test.mjs` に opencode 強制可能ケース追加。`pnpm -r build` green、全パッケージテスト green（既知の無関係な flaky: `session-store-scope.test.mjs` 等の Node test runner IPC シリアライズ起因、単体実行で再現せず）
- 詳細 `doc/devlog/2026-12-02_231601.md`

### スレッド宛先バグ根治サイクル (2026-11-30)

- 既存バグ根治: 左のスレッド一覧のハイライトと、チャット窓に表示されている会話と、実際に AI が応答するスレッドの 3 つが食い違う（ユーザーが見ていないスレッドへ AI プロンプトが送られる）既存バグの根治。詳細 `doc/devlog/2026-11-30_thread_target.md`
- 原因は3つ: ①`web:command` の payload に宛先 sessionId が無く、サーバーは `ChannelSession.currentSessionId`（ブラウザタブ単位で1本のみ）だけで宛先を決めていた ②`//connect`（プロジェクトタブ切替）が選択中スレッドを無言で「最新 active」へフォールバックしていた ③`handleSessionInfo` が履歴既ロード時に本文を読み直さず、窓とハイライトが食い違ったまま放置されていた
- 設計方針を「クライアントが見ているスレッドが宛先の正。ずれたら誤配送せず送信を拒否する」に変更。`apps/server/src/services/thread-target-guard.ts`（新規）で宛先スレッドの検証（存在→所有→一時セッション→プロジェクト一致→マシン一致、`not-found`/`not-owner` は同一文言で既存404規約を踏襲、`ended` は拒否せず復活）を純関数化し、`web.ts` の `web:command`/`//connect` 処理順を「宛先検証 → hint フォールバック」に変更
- WebUI 側に3つの新規純関数モジュール: `project-connect-rules.ts`（プロジェクトタブ切替を `//connect` から `POST /api/sessions/:id/switch` へ寄せる）・`send-target-rules.ts`（送信時、ハイライトと窓の中身が食い違えば送信を拒否）・`session-info-rules.ts`（`web:session_info` 受信時、サーバー主導の不意の変更を検知したら本文を再読込）
- `lite-shell-rules.ts` の `decideThreadRowAction` に `displayedSessionId`（optional）を追加し、ハイライトは一致済みだが窓の中身が食い違う行を再クリックしたときの再同期を可能にした（`/lite` は未指定のため無影響）
- キルスイッチ: `DEVRELAY_WEB_COMMAND_TARGET`/`DEVRELAY_SESSION_INFO_SELF_ONLY`（サーバー、既定ON）+ `devrelay-thread-target`（WebUI、localStorage、既定ON）
- DB 変更なし、Agent 側変更なし（`u` 不要）。テスト: 新規 `thread-target-guard.test.mjs`・`thread-target-wiring.test.mjs`（server）、`project-connect-rules.test.mjs`・`send-target-rules.test.mjs`・`session-info-rules.test.mjs`（web）。`pnpm -r build` green、`apps/server` 2437件・`apps/web` 1214件・`agents/linux` 1873件 green。実機未確認

### 入力下書き（テキスト＋添付）のスレッド単位化 (2026-11-30)

- 既存バグ根治: チャット入力欄に貼り付けた画像（添付）と打ちかけのテキストが、スレッドを切り替えても消えずについてきた。原因は入力テキストがタブ（projectId）単位、添付ファイルが ChatPage 全体の**グローバル state** `pendingFiles` に置かれており、どちらもスレッド単位ではなかったこと
- `Tab.pendingFiles`（必須フィールド化）+ `Tab.composerDrafts`（退避中の他スレッド分）+ `Tab.draftSessionId` を新設し、純関数 `apps/web/src/lib/composer-draft-rules.ts`（`parkAndRestoreDraft()` 等）でスレッド切替時に退避・復元する
- `sessionId` はサーバー主導（REST 応答より先に届く WS push・他ブラウザからの切替のファンアウト）で下書きと無関係に書き換わることがあるため、退避・復元のキーには別持ちの `draftSessionId` を使う設計（`rules/project.md` 参照）。`handleSessionInfo` は下書きを一切動かさない
- 添付の上限超過（既定10枚・20MiB/下書き、退避分は5件・8MiB/タブ）は無音で捨てず1行案内。`tab-preview-rules.ts` の `canReplacePreview()` にも添付条件を追加（画像だけ貼ったプレビュータブが誤って差し替えられるリグレッションを防止）
- Lite 画面（`/lite`）は対象外（添付機能が無くテキストのみの同症状。別サイクル）
- テスト: 新規 `composer-draft-rules.test.mjs`・`composer-draft-source-guards.test.mjs`、既存 `tab-preview-rules.test.mjs` に追記。`pnpm build` green、`pnpm test`（apps/web）1163 件 green

### 要約スイッチサイクル: 本文要約をプロジェクト単位で ON/OFF (2026-11-28)

- AI 回答契約サイクル（2026-11-27、#391）で「本文は要約、詳細ページに元文全文」という挙動を全プロジェクト一律で有効にしていたが、ユーザー指示により要約スイッチ ON のときだけ要約するように変更。チャット画面ヘッダーの「自動承認/Ask無効/端末/Sandbox」の並びに「要約」トグルを追加し、プロジェクト単位で ON/OFF できるようにした。既定は OFF（既存の全プロジェクトは要約されない状態から始まる）
- DB: `Project.replySummaryEnabled`（既定false）を追加（`db/changes/0040_project_reply_summary_enabled.sql`、`sandboxEnabled`/`terminalMode` と同形）
- サーバー: 純関数 `decideReplySummaryGate({ envEnabled, projectEnabled })`（`reply-summary-rules.ts`）を新設し、`DEVRELAY_REPLY_SUMMARY`（組織全体のキルスイッチ）と `Project.replySummaryEnabled`（プロジェクト単位）の AND でのみ要約してよいと判定する。`response-split.ts`（ライブ配信時のゲート）・`reply-summary.ts`（AI呼び出し直前の最後の砦）・`agent-manager.ts`（AI回答契約の前置文を送る条件）の3箇所でゲート
- API: `GET/PUT /api/projects/:id/reply-summary`（`terminal-mode`/`sandbox` と同形）。`GET` は `keyConfigured`（本人の要約用AI鍵の有無）も返す
- WebUI: `reply-summary-toggle-rules.ts` 新設（`decideReplySummaryToggle()`、鍵未設定なら案内を優先）。ChatPage.tsx に5つ目のトグル（Sandboxの直後。Agentのcapability申告は不要なため常に押せる）
- DB変更あり（人間が`psql`で適用、`DbChange`台帳・`information_schema.columns`で検証）。テスト: `reply-summary-rules.test.mjs`（4件）・`response-split-service-wiring.test.mjs`（1件）・`reply-summary-gate-wiring.test.mjs`（3件）・`reply-summary-toggle-rules.test.mjs`（4件）新規。`pnpm build` green
- 詳細 `doc/devlog/2026-11-28_reply_summary_toggle.md`

### 利用料集計から Claude のサブスク分を除外 (2026-11-26)

- ユーザー依頼「CLAUDEで会話した内容って金額に加算しないってできる？基本サブスクで別請求だからこの中にいれたくない。いれるのはdevinだけ、もしくはCLAUDEの従量課金部」を受けて対応
- 背景: Claude Code は基本サブスク（Teams/Max 等）の定額契約で、`modelUsage[model].costUSD`（SDK が「もし従量課金だったら」で計算する参考値）は実際には追加請求されない。Devin はオンデマンド従量課金（または Teams プランの枠超過分）が実際に請求される。両者を単純合算すると実請求と大きく乖離する（実測: 10月の利用料 $4,472.62 のうち Devin 以外が $142.86、11月は $647.28）
- 対応: shared に `isBillableUsage(usageData)` を追加（Devin のターンは常に含む。Claude は従量課金の印があるターンだけ含むが、Agent 側がまだその印を記録していないため現時点では常にサブスク扱いで除外される）。利用料集計（`usage-service.ts` の `buildUsageRows()`）だけがこの判定を使う。会話履歴のコスト列（`GET /api/conversations`）は参考値のまま変更なし
- キルスイッチ `DEVRELAY_USAGE_EXCLUDE_SUBSCRIPTION`（既定 `1`。`0` で従来どおり全ターン合算に戻る）
- UsagePage の見出し下に「Claude Code はサブスク契約のため、ここには含みません」を追記
- Claude を API キー（従量課金）で使っている人がいないことを前提に、Agent 側で実行方式（`apiKeySource`）を記録する対応は見送った（該当者がいれば別途対応）
- DB 変更なし。テスト: `packages/shared/tests/model-pricing.test.mjs`・`apps/server/tests/usage-rules.test.mjs` に追加

### Claude モデル名洗い替え — Sonnet 5.5 / Haiku 5.5 / Fable 5.2 追加 (2026-11-26)

- ユーザー依頼「Sonnet5.5とか出たと思う、モデル名の洗い替えできますか？」を受け、公式ドキュメント実測（platform.claude.com）で `claude-sonnet-5-5`（$2/$10 per MTok、2026-09-28 リリース）に加え `claude-haiku-5-5`（$0.10/$0.50、2026-10-07）・`claude-fable-5-2`（$8/$40、2026-11-09）も Active と判明し3件とも `AI_MODEL_CATALOG.claude` に追加（旧モデルは全て Active のため削除0件）
- 実機検証: 同梱 Claude Code 2.1.282（SDK 0.3.282）は新モデル指定で hard 400 にはならないが `[claude-code:unrecognized_model]` soft warning（コンテキスト窓 200k 前提で auto-compact）が出ることを確認。standalone Claude Code 2.1.330 で警告が出ないことも実機確認し、`@anthropic-ai/claude-agent-sdk` を `0.3.282`→`0.3.332`（同梱 CC 2.1.332）へバンプ（`package.json`/`agents/linux`/`agents/macos`）。`sdk-version.test.mjs` の `MIN_CLAUDE_CODE_VERSION` を `2.1.280`→`2.1.330` に更新
- Devin: `devin models list --format json` を再実測し `AI_MODEL_CATALOG.devin`/`DEVIN_MODEL_PRICING` に3ファミリー追加（24件→27件、削除0件）。`sonnet`/`haiku` エイリアスの解決先が無警告で Sonnet 5.5/Haiku 5.5 へ移動していたことも判明し description を更新
- 今回は手を付けていない発見: devin の `gpt`/`gemini`/`swe` エイリアスも無警告で移動済み、`codex` エイリアス・`gpt-5.3-codex` ファミリーは devin のカタログから消滅済み（別サイクルで対応）
- DB 変更なし。テスト: `packages/shared/tests/model-catalog.test.mjs`/`model-pricing.test.mjs` に追加。詳細 `doc/devlog/2026-11-26_sonnet_5_5_model_refresh.md`

### 修正: 2026-11-25 の Model/コスト修正が不十分だった件（モデル名は補正されず・コストは逆に過大計上） (2026-11-26)

- 症状: 前日の修正をビルドしただけ（再起動のみ・`u` 未実施）の時点で、会話履歴の Model 列は依然 `haiku-4-5-20251001` のまま変化せず、コストは `<$0.01` から一転して同一スレッド内で単調増加する異常な高額（$7→$34 等）になった
- 原因1（モデル名が直らなかった理由）: 前日実装した `resolveUsageModel()` の補正条件が「`usageData.model` が `modelUsage` の**先頭キー**と一致するときだけ」だったが、PostgreSQL jsonb は保存時にオブジェクトキーを「長さ→辞書順」で並べ替えるため、DB から読み戻した JSON の先頭キーは実際の記録順と無関係（実 DB 確認: 15 文字の `claude-opus-5-5` が 25 文字の `claude-haiku-4-5-20251001` より必ず先頭に来る）。旧 Agent が記録した `model:'claude-haiku-...'` は先頭キー（opus）と一致せず、補正条件が一度も成立していなかった
- 原因2（コストが過大計上に転じた理由）: `modelUsage[model].costUSD` は **1 ターン分ではなくセッション（Claude Code のレジューム単位の会話トランスクリプト）累計**だった（`packages/shared/src/types.ts` の既存コメントは「ターン単位・単純合算してよい」としていたが、これ自体が誤りだったと実 DB 追跡で判明）。前日の修正は全エントリの costUSD を**単純合算**するよう変えたため、スレッドが長引くほど表示コストが増え続ける表示になっていた
- 修正:
  - `resolveUsageModel()`: 先頭キーとの比較をやめ、「記録済みモデルが `modelUsage` に無い、または outputTokens が最大のモデルより明らかに少ない」場合にのみ補正するよう変更（キーの並び順に依存しない）
  - `resolveMessageCost(usageData, previousUsageData?)`: 第2引数（同一セッション内で直前の AI ターンの usageData）を追加。モデルキーごとに「今回の累計 − 前回の累計」の差分を合算して返す（累計が減っている＝トランスクリプトのリセット等のときは今回の値をそのまま使うフォールバック付き）。省略時はセッション最初のターンとして累計値をそのまま返す（後方互換）
  - `GET /api/conversations`（api.ts）・利用料集計（usage-service.ts）の両方で、対象セッションの直前ターンの usageData を引いて渡すよう変更。利用料集計は月またぎスレッドの先頭ターンのために前月末時点の累計を `DISTINCT ON` の生 SQL で 1 件だけ取得して種にする
  - `types.ts` の `modelUsage` フィールドの誤ったコメント（「ターン単位」）を実 DB 追跡結果に基づき訂正
- DB 変更なし・Agent 側の変更も無し（純粋にサーバーの解釈ロジックの修正。前日分で案内した「要 `u`」は今回分とは無関係で変更なし）
- テスト: `packages/shared/tests/model-pricing.test.mjs` に 6 件追加（jsonb キー並び替え対策の回帰・累計差分・セッションリセット時のフォールバック・複数モデルキー合算）。実 DB の実セッション（長時間 exec ターンを含む）で新ロジックの出力を確認済み

### 修正: 会話履歴の Model 列が全件 haiku・コストが <$0.01 になる (2026-11-25)

- 症状: Opus で会話しているのに会話履歴の Model 列が `claude-haiku-4-5-20251001`、コストが `<$0.01`。利用料（Usage）画面・サイネージの Claude 分も同じく過小
- 原因: SDK は毎ターン内部でタイトル生成等を Haiku で行い、`modelUsage` の先頭に Haiku が入る。Agent の通常経路（plan/exec）が先頭キーを `usageData.model` に記録し、`resolveMessageCost()` は `modelUsage[model].costUSD` の 1 件（Haiku 分）しか数えていなかった（raw 経路は Phase 1.4 で修正済みだった）
- 修正:
  - Agent: 通常経路も `resolveRawUsedModel()`（応答文を書いたモデル優先）で判定（linux/macos の ai-runner）。CLI 出力経路の `output-parser.ts`（linux/windows/macos）は shared の `resolveUsageModel()` で outputTokens 最大のモデル
  - shared: `resolveMessageCost()` は `modelUsage` 全エントリの `costUSD` 合計に。新設 `resolveUsageModel()` が旧 Agent の誤記録（先頭キー かつ outputTokens が最大でない）を補正
  - server: `GET /api/conversations` 等の model 表示を `resolveUsageModel()` 経由に
- DB 変更なし。過去の記録も表示・金額ともにさかのぼって正しくなる（利用料の Claude 分は増える）
- テスト: `packages/shared/tests/model-pricing.test.mjs` に 4 件追加

### 修正: ユーザー名が日本語の Windows で Agent が起動しない (2026-11-25)

- 症状: `C:\Users\神野嘉高` の PC でインストールは「完了」と出るが Agent が起動せず `agent.log` も作られない。手動起動で wscript が「指定されたファイルが見つかりません (80070002)」
- 原因: `install-agent.ps1` が `start-agent.cmd` / `.vbs` を `-Encoding ASCII` で書き、日本語が `?` に化けていた。Agent 側も restart-agent.vbs・update.vbs・update.ps1・start-agent.cmd/.vbs・devrelay-claude.cmd を BOM なし UTF-8 で書いており、wscript / PowerShell 5.1 / cmd.exe が ANSI として読むため `u`・再起動でも同様に壊れる状態だった
- 修正: `.vbs` は UTF-16LE + BOM、`.ps1` は UTF-8 + BOM、`.cmd` はパス先頭を `%LOCALAPPDATA%` / `%APPDATA%` / `%USERPROFILE%` に置き換えて ASCII のみ（置き換えきれない非 ASCII が残るときだけ `chcp 65001` + UTF-8）。Agent 側は `agents/linux/src/services/win-script-file.ts` に集約、インストーラーは同等の PowerShell 関数（`ConvertTo-CmdPath` / `Write-CmdFile` / `Write-VbsFile`）
- 該当 PC はインストールのやり直しで直る（インストーラーは本家 main から取得するため本家 origin への push が必要）
- テスト: `agents/linux/tests/win-script-file.test.mjs`。日本語名フォルダで wscript → cmd → node の起動を実機確認
### Pulse（会話履歴レール）タブ増殖バグの根治 (2026-11-22)

- Pulse から別スレッドを開くたびに新規タブが増殖していた問題を、VS Code 方式のプレビュータブで根治。Pulse からの選択は仮タブ（`Tab.preview`、イタリック表示）として開き、同じ会話のプレビュータブは差し替え。入力・送信・ピン止め・リネーム・D&D・サイドバーからの明示選択で通常タブへ昇格（`tab-preview-rules.ts`）
- プロジェクトタブバーを横スクロール（1 行）から多段折り返し（`flex-wrap`）に変更。タブの右クリックメニューで「このタブ/他のタブ/以降のタブ/すべて閉じる」の一括クローズを追加（ピン止めは常に除外、`tab-close-rules.ts`）
- tab_order のサーバー保存を `persistTabOrder()` に一本化し、プレビュータブは常に保存対象から除外

### `.devrelay-output` サブフォルダ成果物が無言で消える既存バグの根治 (2026-11-22)

- ターン専用フォルダ配下にサブフォルダを作って整理した成果物が、直下しか収集していなかったため無言で送信されていなかった問題を修正。再帰収集に変更（symlink は辿らない）
- 上限超過・読み取り失敗を `SkippedOutput` として記録し、AI 応答本文の末尾に注意文として追記（以前は console.log のみで無言の失敗だった）。1 ファイル上限を 5MB→25MB に緩和、合計 40MB・50 件・深さ 5 の上限を新設
- filename が `/` 区切りの相対パスを持つようになったことに対応し、サーバー側で basename 化（`outputFileBaseName()`）・`..` 脱出を閉じる正規化（`sanitizeOutputRelPath()`）を追加。Discord/Telegram は送信前サイズチェックを追加（超過時に本文テキストまで消える事故を予防）
- MIME マップに動画・音声・Office 形式（mp4/webm/mov/mp3/wav/m4a/ogg/docx/xlsx/pptx 等）を追加

### Backlog 連携（課題の選択・内容確認・状態変更） (2026-11-21)

- 設定画面（🔗 連携タブの先頭）に「Backlog 連携」: スペース URL（既定は `DEVRELAY_BACKLOG_SPACE`）・**個人の** API キー（暗号化）・キーで見えるプロジェクトから使うものをチェック・段階（着手/テスト/完了報告）と状態の対応（名前から自動推測、直せる）。保存先は UserSettings のみ（DB 変更なし）
- チャットの「🏷 案件」欄の右に `Backlog▼`: 課題一覧（既定は自分が担当の未対応＋着手中）から選ぶと案件に課題キーが入り、右に件名と状態（Backlog の色）。状態をクリックで人間が直接変更できる
- 案件が課題キーのスレッドでは、AI へのプロンプト先頭に【Backlog課題】1 行を付ける（端末モード・クロス ask・引継ぎターンは除く）
- スキル `devrelay-backlog`（`list` / `show` / `current` / `statuses` / `move start|test|done|状態名 [--comment] [--force]`）。プランモードでも使える（`plan-permission.ts` の `isBacklogSkillInvocation`）。逆戻りは `--force` 必須、`start` でスレッドの案件に課題キーを自動設定
- 1 人で複数の Backlog スペースを使える「接続」形式（UserSettings `backlog_connections`、暗号化。旧 1 件形式は自動で読み替え）。課題キーから接続を自動判定、スキルは `list --space`。`DEVRELAY_BACKLOG_SPACE` は接続追加時の初期値
- 課題一覧の初期表示を「自分＋担当なし」に（担当プルダウン: 自分＋担当なし / 自分のみ / 担当なしのみ / 全員。`assignee=` クエリ、旧 `everyone=1` 互換）。Backlog API に担当なし指定が無いため最大 100 件取ってサーバー側で絞る。スキル `list` に `--mine` / `--unassigned`
- 設定欄は「🔗 連携」タブの先頭（当初の AI タブから移動）
- 課題一覧で行を押すと下に中身（本文・期限など）が開き、「この課題を案件にする」で取得（`?detail=1`）。案件の横の ✕ で案件から外せる（Backlog の状態は変えない）
- 修正: ✕ で外しても画面に旧値が戻る（確認ダイアログ後の focus で静かな取り直しが保存と競合）→ 保存中は取り直さない。案件欄に Edge が保存済みパスワードを出す → `autoComplete="off"` 等
- 状態変更時: 着手で担当者が空なら自分を担当者に（他人は上書きしない）。毎回 `*AI自動追記 2026/11/21 18:29:30：<やったこと>` のコメントを状態変更と同じ送信で付ける（画面からは `*DevRelay …`）。本文は触らない。スキルは `--note`（旧 `--comment` 互換）
- 着手時に開始日が空なら今日を入れる。完了報告のコメント末尾に「（AI 作業: このスレッドで N 回）」（利用料は書かない）。SKILL.md にコミットメッセージ先頭へ課題キーを付ける指示
- スレッド一覧の案件の札の右に Backlog の状態（最後に分かった状態の控え。一覧表示では Backlog に問い合わせない。UserSettings `backlog_status_cache`、`GET /api/backlog/known-statuses`）
- 修正: スキルの `move` が IIS 経由で 411 Length Required（`-G` で本文が空のため Content-Length 無し）→ POST のみ `Content-Length: 0` を付与（要各機 `u`）

### カラーテーマを色見本パネルで 30 色から選ぶ方式に (2026-11-21)

- 定番 10・パステル 10・ビビッド 4・濃い色 6 の 30 テーマ。ヘッダーの色見本アイコンを押すとグループ別のパネルで選ぶ（巡回切替は廃止）
- 定番 8 は手調整値、残りは背景・差し色・明暗から `deriveThemeVars()` が CSS 変数を生成し `ensureContrast()` でコントラストを自動補正（本文 7.5・白文字ボタン 4.6 等）。旧 id は読み替え（midnight→github-dark、latte→gruvbox-light）
- キルスイッチ `DEVRELAY_BACKLOG=0`。詳細 `doc/devlog/2026-11-21_backlog.md`

### チャット画面左上を「# マシン名/プロジェクト名」表示に (2026-11-21)

- 同名プロジェクトが別マシンにあっても区別できるよう、左上を `# ホスト名/プロジェクト名` に（マシン名の `/` より前＝ホスト名のみ、MachinesPage と同じ規則。マシン名の無い古いタブは従来どおりプロジェクト名のみ）。`ChatPage.tsx` のみ

### スレッドタイトルを AI が会話の節目で付け直す (2026-11-21)

- スレッド一覧の題名が最初の一言で決まる・引継ぎスレッドが「n」になる問題の対策
- AI 応答 1・3・8 回目に `DEVRELAY_ANSWER_API_KEY`（gpt-4o-mini）で短い題名を作り `Session.autoTitle` に保存（DB 変更 `0033`）。ユーザーが ✏️ で付けた名前は上書きしない
- 表示: title > autoTitle（✨）> ↪ 引継ぎ元の題名 > `n`/`n 1` 等のコマンドを除いた最初の発言
- キルスイッチ `DEVRELAY_THREAD_AUTO_TITLE`。詳細: `doc/devlog/2026-11-21_thread_auto_title.md`

### ポータルを Yahoo 風 3 カラムに作り替え・D:\portal の PDF・コミット歴ニュース・自分の TODO (2026-11-21)

- `/portal` を「上: ナレッジ検索 / 左: リンク / 中: ニュース（最新・アップデート）/ 右: 課題一覧」に作り替え。資料ページ `/portal/docs?c=<分類>` を新設
- 資料: `DEVRELAY_PORTAL_DIR`（この機は `D:\portal`）配下の **PDF のみ** をログイン不要で一覧・配信（直下フォルダ = 分類、直下ファイル = 方針）。パス脱出は文字列判定 + realpath の 2 重で拒否
- ニュース: 新 CLI `portal:news` がコミット歴を `news/commits/YYYY-MM-DD.jsonl` に書き出し、AI（`DEVRELAY_ANSWER_API_KEY` 流用、無ければ件名整形）で 1 件にまとめて `news/items.json` へ。毎日 `C:\tools\portal-news.cmd`（タスク スケジューラ）
- 課題一覧: 自分の TODO（DB `PortalTodo`、TISA0003）・全体課題（`D:\portal\issues.json`）・Backlog（準備中）
- 左リンクに座席表・端末台帳（portal.json）。キルスイッチ `DEVRELAY_PORTAL`
- 詳細: `doc/devlog/2026-11-21_portal_p1.md`

### 本家（origin）をマージし、会社独自の DB 変更を TISA 系列で管理 (2026-11-21)

本家 b57e78c（クロスユーザー Team・クロス ask・プランモード Bash ゲート・Agent 再接続修正・Gemini 修正・DB 変更履歴の一元化 等 32 コミット）を取り込んだ。

- 衝突 19 ファイルは両方の変更を残して解消。Agent の connection.ts では、ターン専用の出力フォルダ（会社側）と statePolicy（本家）を合わせた: resumable/isolated（他人の ask）は成果物フォルダを作らず添付もしない、引継ぎ `n` はクロス ask スコープでは注入しない、片付けは対話セッションだけ
- WebUI: クロスタブ（他人のプロジェクトへの質問）では案件欄を出さず、案件必須でも止めない（スレッドは所有者のもので案件を付けられないため）
- DB: 会社独自の変更は本家の連番を使わず `apps/server/db/changes/tisa/TISA<4桁>_*.sql`（`TISA0001` 引継ぎ列、`TISA0002` Usage）。`db:status`・起動時警告は本家と TISA の両方の索引を見る（`services/db-change-tisa.ts`、テスト `tests/db-changes-tisa.test.mjs`）。運用は `doc/db-changes-tisa.md`
- この機体の DB: 本家 0028〜0032 と TISA0001/0002 を適用し、0001〜0027 を適用済みとして記録（`db:status` = 未適用なし）。適用前のバックアップ `D:\backup\devrelay_db_20261121_premerge.dump`
- 本家の `zz2_mark_baseline_applied.sql` は `RAISE EXCEPTION '…' || '…'` が PL/pgSQL の構文エラーになるため、該当行だけ直した一時コピーで流した（リポジトリのファイルは本家のまま）
- 反映にはサーバー再起動と各 Agent 機の `u` が必要

### Devin の実行時間上限の既定を 30 分 → 60 分に変更 (2026-11-20)

- `aiTools.devin.maxRuntimeMinutes` 未設定時の既定値を 30 → 60 分に（agents/linux・windows・macos の `ai-runner.ts`）。config.yaml に明示値がある機はその値が優先（`0` = 無制限は従来どおり）
- 反映は各機の `u`（会社リポジトリから取得）。README の古い「default 15 min」表記も 60 min に修正

### チャットの入力欄で案件タグを付ける・案件が空なら AI に送れなくする (2026-11-19)

案件タグ（`Session.usageCase`）を /usage の明細でしか付けられず気づきにくかったため、チャット側で付けられるようにした。

- ChatPage / Lite の入力欄の上に「🏷 案件」欄（`components/CaseTagBar.tsx`。候補表示・Enter かフォーカス外しで保存、スレッド切替・`x`・`n` に追従）。左のスレッド一覧に案件ラベル表示（`GET /api/threads` に `usageCase`）
- 必須モード `DEVRELAY_USAGE_CASE_REQUIRED=1`（既定 OFF。このマシンは `.env` で ON）: 案件が空のスレッドで AI プロンプトを送ると止めて案件欄を赤枠＋フォーカス（文章は消さない）。コマンドと `//` は通す。判定は `lib/usage-case-rules.ts` `decideCaseGuard()`
- `isTraditionalCommand()` を server から `packages/shared/src/command-classify.ts` に移し WebUI と共用（判定は無変更、server は再エクスポート）
- API: `GET /api/usage/sessions/:sessionId/case`、`GET /api/usage/case-settings`（Lite の最初の送信でスレッドを作る経路は、作成直後・送信前に案件を保存）
- テスト: web usage-case-rules 6 件、shared command-classify 2 件。ChatPage/LitePage の行数ピン・`u force` 配線テストを実測値／移設先に更新

### Devin のコストが累計で記録され過大になる不具合を修正 (2026-11-19)

Usage 画面で 土橋（PC45/exuser59）の 11 月が $1,090（実請求 $83.06）。resume で ATIF（`devin --export`）が過去ターンを含む環境では `final_metrics` がセッション累計になり、Agent がそれを 1 ターン分として記録していたため。

- Agent（3 OS）`devin-atif.ts` `resolveAtifTurnUsage()`: resume かつ ATIF が過去ターンを含む（`0 < stepOffset < totalSteps`）ときだけ、ステップ metrics（final_metrics と一致する場合）または「累計 − 前ターン累計」を今回分にする。それ以外は従来どおり。`usageData.usageMode` / `cumulativeUsage` を追加。前ターン累計は `session-store.ts` の `devin-atif-usage-offset.json`（step offset と同じ寿命）
- 既存データ補正 CLI `pnpm --filter @devrelay/server devin:cumulative-fix`（既定 dry-run で機体ごとの単調増加率と補正後金額、`--machine` 指定 + `--apply` で書き換え。元値は `cumulativeUsage` に退避・再実行しても同じ）
- PC45/exuser59 に適用済み（140 行、$3,322.50 → $224.65。11 月 $82.39）。反映には各機 `u`。詳細 `doc/devlog/2026-11-19_devin_cumulative_usage.md`
- miyazawa の差（DevRelay $156.97 vs 請求 $55.83）は Devin のフルシート（定額分は請求画面のオンデマンドコストに出ない）が原因で不具合ではない。Usage 画面に注記を追加

### Usage（人別・グループ別・案件別のコスト集計）とサイネージ画面を追加 (2026-11-19)

会話履歴のコスト列と同じ金額を、グループ → 利用者 → プロジェクト → 案件 → スレッド の軸で月ごとに集計する画面と、ログイン不要で大きく表示するサイネージ画面。

- WebUI `/usage`（メニュー「活動」の右、全員に表示・組織全体を閲覧）: 月切替（当月/前月/◀▶）、合計・前月・前月比、切り口（グループ/利用者/プロジェクト/案件）別の小計、1 行 1 スレッドの明細（絞り込み・並べ替え・CSV）、グループ・案件のその場編集（候補つき）、メンバーのグループ設定、管理者向けサイネージ URL の発行・コピー・再発行・停止
- WebUI `/signage/usage?token=…[&by=user]`（ログイン不要）: 当月合計・前月合計・前月比、グループごとのカード（中は案件別の横棒。`by=user` で利用者別）、5 分ごと自動更新
- API: `GET /api/usage`、`PUT /api/usage/groups/:userId`、`PUT /api/usage/cases/:sessionId`、`POST|DELETE /api/usage/signage-token`、`GET /api/public/usage-signage`（1 分キャッシュ、token 不一致は 404）
- 集計: `packages/shared/src/usage-aggregate.ts`（JST 暦月・小計・入れ子集計・CSV）。金額不明ターンは 0 円で足し件数を併記
- DB: 新規 `UserUsageGroup`、`Session.usageCase`、`Organization.usageSignageToken`（`doc/migrations/usage_cost_aggregation.md`）
- キルスイッチ `DEVRELAY_USAGE`（既定 `1`）。詳細 `doc/devlog/2026-11-19_usage_cost_aggregation.md`

### ヘルプ（h）を環境に合わせて出し分け (2026-11-18)

会社 devrelay（testflight 無効・WebUI のみ）で使えない項目がヘルプに出ていたのを整理。

- `getHelpText(lang, { platform })`（command-parser.ts）: `DEVRELAY_TESTFLIGHT=0` ならテストフライト節、`DEVRELAY_THREAD_HANDOVER=0` ならスレッド引継ぎ節を出さない。WebUI では `link` を、Discord/Telegram では `login`（WebUI 専用）を出さない。未実装の `sum（準備中）` はヘルプから削除（コマンドは残す）
- `command-handler.ts` から `context.platform` を渡す。テスト `tests/help-text.test.mjs` に出し分けの 4 件追加
- 反映はサーバー再起動のみ。詳細 `doc/devlog/2026-11-18_help_by_environment.md`

### Devin プランターンの「git リポジトリではない」警告を廃止 (2026-11-17)

非 git プロジェクト（例: `d:\Programs\devin`）で Devin のプランターンを送るたびに「自動復元ガードが今回は使えません」がチャットに出てノイズだったため廃止。

- `agents/{windows,linux,macos}/src/services/connection.ts`: 非 git 時の `sendGuardNotice(devin.planGuardUnavailable)` を Agent ログ `ℹ️ Devin plan guard skipped (not a git repo): <path>` に置き換え
- `packages/shared/src/i18n.ts`: 未使用になった `devin.planGuardUnavailable` を削除
- 挙動: git プロジェクトのガード（巻き戻し・退避・失敗通知）は従来どおり。非 git では従来どおり巻き戻されない（通知が消えるだけ）。ガードを効かせたい場合は `git init`
- 反映には各機で `u`

### ポータル（/portal）を追加し、未ログイン時のトップをポータルに (2026-11-11)

社内 IIS 配置で、ログイン画面しか入口がなく使い方が分からない／Google ログインが未設定なのにボタンが出る（押すと 501）問題への対応。

- `apps/web/src/pages/PortalPage.tsx`（新規・ログイン不要）: ヒーロー（ログイン / DevRelay を開く）、高辻ナレッジ・チャット・エージェントのカード、PDF マニュアル一覧、インストール手順、リンク
- 掲載内容は配信先の `<base>portal-files/portal.json` から読む（会社固有の PDF をリポジトリに入れない）。無い・壊れている場合は既定内容。正規化と安全判定は `src/lib/portal-rules.ts`（ファイル名は `portal-files/` 配下のみ、`..`・スキーム拒否）
- 未ログインで `/` を開くと `/portal`、それ以外の保護ページは `/login?next=<元のパス>` へ送り、ログイン後に元のパスへ戻す（`/` 始まりの内部パスのみ許可＝オープンリダイレクト防止。従来の `next=manager` はそのまま）
- `GET /api/auth/providers`（認証不要）→ `{ google }`。`GOOGLE_CLIENT_ID`/`SECRET` が揃わない環境ではログイン画面の Google ボタンと区切りを出さない（旧サーバーで 404 の場合は従来どおり表示）
- ログイン画面に「← ポータルへ」、設定メニューに「ポータル・マニュアル」を追加
- portal.json の書式: `title` / `subtitle` / `notices[{date,text}]` / `manuals[{title,description,file|url}]` / `installSteps[]` / `links[{title,description,href}]`

### Devin の推定コストを実請求に一致させ、照合用集計 CLI を追加 (2026-11-09)

Devin の `input_tokens` はキャッシュ読み込みを内包する総入力なのに、`resolveMessageCost()` は総入力を通常入力単価で数えたうえで読み込みを別途足しており、画面の推定が請求の約 5 倍に出ていた。
Devin 管理画面の CLI 請求（ユーザー別 CSV）と照合し、請求式を確定した:
`(総入力 − キャッシュ読み込み) × 入力単価 × 1.25 ＋ 読み込み × 読み込み単価 ＋ 出力 × 出力単価`、請求サイクル境界は米国太平洋時間 0 時。

- `packages/shared/src/model-pricing.ts`: `devinUsageToTokenCounts()` を追加し、Devin 分岐で使用（`cache_creation_input_tokens` が報告されたらそれを優先）。表示時計算なので過去行にも遡及、各機 `u` 不要
- 照合結果: sa-makino 11/4〜 の 20 ターン $9.58（請求 $9.58）、300z0285 の 11/3 の 1 ターン $3.43（請求増分 $3.43）。この 2 件を `model-pricing.test.mjs` に実データ固定テストとして追加
- `apps/server/src/scripts/devin-cost-report.ts`（`pnpm --filter server devin:cost-report`）: 読み取り専用。マシン別（`--daily` で日別）に CSV 出力し、Devin の CSV エクスポートと並べて照合する
- 未解明（今後データで検証）: 10 月サイクルは同式でも請求が約 2 倍、miyazawa 機は計算が請求の約 3 倍

### 日本語ファイル名の添付がダウンロードできない不具合を修正 (2026-10-31)

`GET /api/files/:id` が `Content-Disposition: inline; filename="社内….docx"` を日本語のまま返しており、Node.js の `ERR_INVALID_CHAR` で 500 → ブラウザが「ダウンロードできませんでした」になっていた。
`services/content-disposition.ts` を追加し、ASCII フォールバックの `filename` と RFC 5987 の `filename*=UTF-8''…` を併記するように変更。`/api/files/:id`・エージェントドキュメント配信・履歴 ZIP（プロジェクト名）に適用。サーバー再起動のみで反映。

### スレッド引継ぎを「元スレッドで `n make` → 新スレッドで `n` / `n 1`」に変更 (2026-10-31)

初版（87af6a0）は新スレッドの `n` で既存スレッド全部を一覧し、`n 1` の時点で元スレッドの AI に裏で書かせていた。
`n` の一覧を見ても「引継ぎデータがもうできている」ように見えて分かりにくかったため、作る操作を元スレッドに移した。

- `n make`（元スレッド）: そのスレッドの AI に引継ぎ書を書かせ、`doc/handover/<stamp>_<ID>.md`（未使用）に保存。
  本文は通常の AI 応答としてチャットに表示・通知される。前回以降に会話が無ければ AI を呼ばない
- `n`（新スレッド）: `n make` 済みの引継ぎ書だけを作成が新しい順に一覧。作成後に会話が進んだものに「⚠️ 作成後に会話あり」
- `n 1`: 保存済みの引継ぎ書を設定するだけ（AI を呼ばない）
- 最新判定を Message の時刻から `Session.lastActiveAt` に変更（`n make` 自身の行で誤判定しないため）
- `HandoverApplyPayload.targetSessionId` を省略可に（省略 = 未使用ファイルとして保存）、capability `thread-handover-make` を追加
- 裏ターン用の通知抑止（`setSessionNotifySuppressed`）は不要になったので削除

### ヘルプ（`h`）の最新化とコマンドマニュアル作成 (2026-10-31)

`getHelpText()`（command-parser.ts）がパーサの実装に追随していなかったのを修正（ja/en 両方）。
- `ag` の版数をハードコード v4 から `AGREEMENT_VERSION`（現 v6）参照に変更
- 日本語版に欠けていた `u force` を追加（`u!` 別名も明記）
- 未掲載だった `teamexec` / `te`・`d` / `disconnect`・`testflight cp`・`login cancel`・`l <tool>:<model>`・長形式（`kill`/`session`/`build`/`update`/`agreement`/`exec,`）を追加
- `sum` は未実装（comingSoon）のため「（準備中）」と明記
- tests/help-text.test.mjs に回帰テスト 2 件追加（4/4 pass）
- 社内向け「社内DevRelay コマンドマニュアル.docx」を既存マニュアルの書式で作成（.devrelay-output/）

### 添付ファイルの取り違え対策 (2026-10-31)

Windows の Devin が `20260817 _任意保険….xlsx` を開けず、`Get-ChildItem .devrelay-files -Filter *.xlsx | Select -First 1` で
代用して古い別の xlsx（入札参加資格マニュアル）を読んだ事故の再発防止。DB の MessageFile で、届いたファイル自体は正しかったことを確認済み。

- `sanitizeSavedFilename`: 空白（全角含む）を `_` に置換（日本語は残す）
- `buildPromptWithFiles`: パスを `"…"` で囲み、サイズ（例: 73.2 KB）を併記。「このフルパスだけを使い、ワイルドカードや別ファイルで代用しない・開けなければ報告する・PowerShell は -LiteralPath」の注意書きを追加
- 対象: agents/{linux,macos,windows}/src/services/file-handler.ts。反映は各機で `u`

### スレッド引継ぎ `n`（next thread）を追加 (2026-10-31)

長くなったスレッドから新しいスレッドへ乗り換えるとき、元スレッドの AI に引継ぎ書を書かせて新スレッドに渡すコマンド。
仕様は `doc/thread-management-spec.md` §11。

- `n`: 同じプロジェクトの他スレッドを最大 9 件一覧。使用中の引継ぎがあれば「別の引継ぎを使うと元の引継ぎは消えます」と警告
- `n 1`: 元スレッドの AI に引継ぎ書を書かせ（裏で 1 ターン・読み取り専用・プッシュ通知なし）、
  `doc/handover/YYYYMMDD_HHmmss_<元ID>_<新ID>.md` に保存して今のスレッドに設定。元スレッドで会話が進んでいなければ保存済みを使い回す
- Agent は【前スレッドからの引継ぎ】を、履歴注入の条件のとき（Devin/Gemini/Codex は毎回、Claude は resume ID が無い間）と、引継ぎ・差し替え直後の 1 回に注入
- DB: Session に `handoverFromSessionId` / `handoverNote` / `handoverStamp` / `handoverDoc` / `handoverDocAt` / `handoverDocStamp`（nullable、SQL で直接適用）
- WS: `server:handover:apply` / `agent:handover:applied`、capability `thread-handover`（linux/macos。Windows Electron 版は未対応）
- キルスイッチ `DEVRELAY_THREAD_HANDOVER`（既定 `1`）
- テスト: `apps/server/tests/thread-handover-rules.test.mjs`、`agents/linux/tests/handover-store.test.mjs`

### Devin が前の会話を忘れる問題（WS 再接続後の会話履歴の競合消失）を修正 (2026-10-29)

Windows 機の Devin プロジェクトで、プラン相談の途中のターンに前の会話が一切渡らず
（Agent ログ `History length: 1`）、`.devrelay/conversation.json` も 2 件で上書きされて消えた。

#### 真因
WS 再接続後、サーバーは次のプロンプトの直前に `server:session:start` を再送する。Agent では
`handleSessionStart` と `handleAiPrompt` が並行して走り、`handleAiPrompt` の非アトミックな
`saveConversation()`（truncate → write）の途中を `handleSessionStart` の `loadConversation()` が読んで
`Unexpected end of JSON input` → `[]`。`handleSessionStart` はその空履歴で `sessionInfoMap` の SessionInfo を
置き換えたため、実行中のターンは旧オブジェクトで正常に終わったが、次のターンは空履歴で動いた。

#### 対応（agents/linux）
- 新規 `session-info-reuse.ts`（`canReuseSessionInfo()`）: 同じ sessionId・projectPath・agentScopeId の
  SessionInfo が既にあれば `handleSessionStart` は置き換えず使い回す（ファイルも読み直さない）
- `saveConversation()` を `writeFileAtomic` 経由に変更
- `loadConversation()` は parse 失敗時に 100ms 後 1 回読み直し、駄目なら `conversation.json.corrupt-<ts>` に退避してから `[]`
- テスト `tests/conversation-race.test.mjs` を追加
### WebUI チャットの alt+tab 復帰でスクロール位置が最下部に飛ぶ既存バグの根治 (2026-11-17)

ユーザー報告「alt+tab で devrelay を再描画すると画面が一番下までスクロールしちゃう」。チャット画面
で過去メッセージを上にスクロールして読んでいる最中に alt+tab で離脱→復帰すると、表示が最下部へ
スナップし、かつ読んでいた過去メッセージ自体が DOM から消える。

原因は `ChatPage.tsx` の2段重ね: ① `visibilitychange`（visible 復帰時）・WS 再接続
（`handleReconnect`）が無条件に `loadHistory(..., 'refresh')`（`limit: 10` 固定）を呼んでいた
（ユーザーのスクロール位置を一切見ていない）。② `'refresh'` モードは `m.timestamp < oldestApiTime`
のフィルタで「API 最古より古い WS 専用メッセージ」を破棄する仕様のため、上スクロールページネーション
（`loadOlderMessages`）で読み込んだ過去履歴が復帰のたび全部捨てられていた。さらに完了後に
`rAF`+`100/500/1000ms` の4連で無条件に最下部へ強制スクロールしていた。

新規 `apps/web/src/lib/chat-scroll-rules.ts`（外部 import ゼロの純関数、既存
`conversation-rail-rules.ts` と同じ流儀）: `decideHistoryRefresh()` の核心は「visible 復帰時に
WS が生存していれば refresh 自体をスキップする」（hidden 中の新着は WS 経由で既に state に
入っているため、再取得しなければ再描画が起きずスクロール位置が完全に保持される）。WS 切断中や
WS 再接続時は `'keep-position'` で refresh するが、`resolveRestoredScrollTop()` で `scrollHeight`
差分補正して位置を復元する。`ChatPage.tsx` 側は `loadHistory` に `scrollPolicy` 引数を追加
（既定 `'stick-bottom'`=従来どおりなので既存呼び出し元は挙動不変）、`handleReconnect`/
`visibilitychange` ハンドラを新ルールへ配線、`handleScroll` の下端判定を対称化（従来は下端から
離れたら無効化するだけの片方向で、手動で下端に戻しても新着受信まで追従が復帰しなかった）。

検証: 新規 `apps/web/tests/chat-scroll-rules.test.mjs`（`isAtBottom` 境界・`decideHistoryRefresh`
5分岐・`resolveRestoredScrollTop` クランプ）。既存 `knowledge-source-guards.test.mjs` の
ChatPage.tsx 行数ピン（トリップワイヤ）を実測値 4262→4365 に更新。`pnpm test`（apps/web）997/997
green。ルート `pnpm build` 6 workspace green、`dist/assets/index-*.js` に `require(` が0件である
ことも確認（CJS 混入白画面事故の再発チェック）。サーバー側（`apps/server`）は無変更・DB変更なし・
新規キルスイッチなし（WebUI 静的アセットのみのためサーバー env が届かない）。

### エージェント再接続の3つの不具合修正 (2026-11-14)

自宅PC（fwjg2507-FMVD34003）が pong タイムアウト切断後、DNS エラーの再接続を約13回くり返した末に
3日間沈黙した事故の根治。原因は3点: A) `connectToServer()` に接続タイムアウトが無く CONNECTING の
まま止まると生きたタイマーが1つも残らない、B) `scheduleReconnect()` の安定判定が「最後に成功した
接続から60秒以上」で、長時間安定していた接続が切れた後は毎回リセットされバックオフが効かない、
C) `maxAttempts`(30) 到達で `process.exit` もせず無言で `return` し続ける。

`packages/shared/src/reconnect.ts` 新設（`CONNECT_TIMEOUT_MS`/`CONNECT_WATCHDOG_MS`/
`computeReconnectDelay()`）。`agents/{linux,macos,windows}/src/services/connection.ts` の3ファイルに
① `handshakeTimeout` + 自前監視タイマー（CONNECTING 継続時に `terminate()`）、② 安定判定を「open
即リセット」ではなく「60秒 OPEN を維持できたらリセット」に変更（Agent二重起動のホットループ事故
`doc/agent_noresponse_20260814.md` を踏まないための判断）、③ `maxAttempts` 打ち切りを撤廃し無期限
リトライ＋`maxDelay`(30秒)上限化、を実装。加えて60秒間隔の常駐監視（supervisor）を新設し、タイマーが
1つも残らず沈黙する型の事故を構造的に防止。windows は構造が異なるため watchdog 用の最小限の参照のみ
追加し、旧ソケット後片付け／`thisWs` ガードの既存ギャップは範囲外（別サイクル候補）。

検証: `pnpm build` 6 workspace green。新規テスト: `packages/shared/tests/reconnect.test.mjs`、
`agents/{linux,macos,windows}/tests/reconnect-wiring.test.mjs`（静的ガード）、
`agents/linux/tests/reconnect-connect-timeout.test.mjs`（live、ws v8 の terminate()→close 前提を実証）。
テスト件数: shared 154/154・linux 1418/1420・macos 896/899・windows 206/206（既存スキップは無関係）。
サーバー側変更なし・DB変更なし。詳細 `doc/devlog/2026-11-14_072449.md`。

### サイクルS1: プランモードの Bash ゲート既存バグの根治（PreToolUse フック） (2026-11-12)

プランモード（strictReadonly）の Bash 許可判定が、2026-09-20 の SDK `0.2.80 → 0.3.278` バンプ
（`d87d003`）以降、無言のまま素通りしていた既存バグの調査・根治。詳細な調査記録・プラン全文は
`doc/plan-gate-hook-plan.md`、設計判断は `rules/project.md`「プランモードの Bash ゲートが SDK 0.3
系で無言に崩れた問題の根治」セクション参照。

#### 原因

SDK 0.3 系の同梱ネイティブ CLI は `permissionMode:'plan'` を内部で `'auto'` モードへ変換する
機能ゲート（`useAutoModeDuringPlan`）を持ち、有効な場合 auto-mode classifier（モデル自身の判断）が
`canUseTool` より前に Bash の allow/deny を確定してしまう。DevRelay 側の実装（`decidePlanPermission()`
等）は 2026-09-12（`#332`/`#333`）以降 1 行も変わっておらず、SDK 側の挙動変化のみが原因。

#### 設計

- `agents/{linux,macos}/src/services/ai-runner.ts` の plan 分岐に `hooks.PreToolUse` を新設し
  唯一の権威とする（SDK の型定義が「PreToolUse hook denies は canUseTool より前に解決する」と
  明記。実機プローブで classifier より前に確実に呼ばれることを確認済み）。既存の
  `decidePlanPermission()` をそのまま呼び、判定ロジックは変更しない
- `canUseTool` は `onToolApprovalRequest` の有無に関わらず常に設定する（未設定時に `canUseTool`
  ごと消える構造的欠陥の根治、第2防衛線として残す）
- strictReadonly のときは `sdkOptions.allowedTools` を SDK に渡さない（裸 `mcp__` エントリ等が
  CLI の bare-allow ルールとしてフックより前に allow を確定させる shadow を回避。DevRelay 自身の
  `decidePlanPermission()` には `options.allowedTools` をそのまま渡すためユーザー追加の許可リストは
  不変）
- `PLAN_READONLY_TOOLS`（`packages/shared/src/constants.ts`）に `'Agent'` を追加（SDK 0.3 系は
  サブエージェント起動ツール名を `Task` から `Agent` に変更している）
- `AgentCapability` に `'plan-gate-hook'` を追加。`agents/windows`（`claude` CLI を直接 spawn する
  構造のため in-process フックを実装できない）はこれを除外して申告する
- サーバー側: `cross-ask-isolation-rules.ts` の `decideCrossAskIsolation()` に
  `agentHasPlanGateCapability` 条件を追加し、未申告 Agent へのクロスユーザー ask を fail-closed で
  断る（`'cross-ask-isolation'` capability と同じ判定順）。`ask-guard.ts` に
  `decideEffectiveAskReadOnlyEnforcement()` を新設し、MCP `ask_project`/`get_answer` の
  `readOnlyEnforced` が宛先 Agent の capability を見て実態に合わせる（未申告なら `false` を返し
  `buildAskPromptPrefix()` の固定禁止文が自動的に付く）
- `DEVRELAY_PLAN_GATE_CAPABILITY`（既定 `1`）: 上記サーバー側 fail-closed 判定のみのキルスイッチ
  （PreToolUse フック自体にはキルスイッチを置かない方針。詳細 `CLAUDE.md`）

#### テスト・検証

- Step 0（実装前）・実装後の 2 回、一時ディレクトリ・読み取り専用コマンドのみで実 SDK を起動する
  プローブで実測: PreToolUse フック 2/2 回到達・`canUseTool` 0 回・`python3` deny・`ls` allow を
  確認（`agents/{linux,macos}/tests/plan-gate-live.test.mjs`、既定 skip、
  `DEVRELAY_PLAN_GATE_LIVE=1` で実行）
- 静的配線テスト（`plan-gate-wiring.test.mjs`）・`decidePlanPermission` 回帰テスト（python3/node/
  複合コマンド/リダイレクト/`Agent`ツール名/裸MCPエントリ/プランターン常用ツール）・capability
  配線テスト・キルスイッチテストを新設
- テスト件数: linux 1331/1332・macos 811/813（各 1 件は実機プローブの既定 skip）・
  shared 148/148・server 1945/1945・windows 192/192、6 workspace build green
- `agents/windows` は capability 除外のみで機能変更なし（DevRelay の Bash ゲート強制は元から
  未対応のまま。CLI フック配布は次サイクル候補）
- DB 変更なし

### サイクルM1: DB 変更履歴の一元化 (2026-11-12)

DB スキーマ変更の適用履歴が `prisma/migrations`（20件）・`bootstrap.sql`・`doc/migrations`（8件）・
`doc/devlog`・`doc/changelog` の5箇所に分散し、「どこから適用が必要か」を判定する手段が無かった
問題への対応。詳細手順は `doc/db-changes.md`、実装プラン原本は `doc/db-change-ledger-plan.md`。

#### 設計

- `apps/server/db/changes/` を新設（1変更=1SQLファイル、`INDEX.tsv` 索引、`SCHEMA.sha256` 指紋）。
  `apps/server/prisma/migrations/` は凍結（新規 DB 変更はここに置かない）
- DB 側の適用台帳 `model DbChange`（`name` ファイル名を主キー。会社リポとの merge/cherry-pick で
  同じ番号を採っても `ON CONFLICT` で片方だけ記録される事故を整数 PK を避けて構造的に回避）
- 各 SQL ファイルのヘッダに3段の誤爆ガード（`Machine` 存在確認・superuser 拒否・所有者一致確認）を
  必須化（2026-11-11 の `CrossAskReset` 所有者ずれ事故の再発防止）
- backfill を含むファイルは `ALTER` 前に `information_schema.columns` で列の存在を確認し、
  「この実行で今まさに列を新規追加したときだけ」`UPDATE` を実行する構造を必須化（台帳の記録状態に
  依存しない。状態不明の DB で `0001` から全ファイルを機械的に流しても既存データを書き換えない）
- `pnpm --filter @devrelay/server db:status`（読み取り専用 CLI）+ 起動時の fail-open 警告
  （台帳なし/権限不足/接続不能の3状態を分離）+ `/health` の `dbChanges` フィールド
  （`DEVRELAY_DB_CHANGE_WARN` でキルスイッチ）
- `tests/db-changes.test.mjs`: schema.prisma 変更時の `SCHEMA.sha256` 更新忘れを検知する指紋照合、
  各 SQL ファイルの自己整合・冪等性・ガード・ヘッダ必須項目、git 追跡漏れ検知、禁止コマンド封じ込め
- 永久禁止コマンドの封じ込め: `package.json` から `db:push` を削除、`db:bootstrap` を
  `db:bootstrap:new-db-only` に改名（新規 DB 構築専用であることを名前で明示。参照していた
  README.md・HANDOFF_UBUNTU.md・onprem-windows-setup-guide.md・rules/project.md を同一コミットで修正）

#### 遡及

`schema.prisma` を変えた直近30コミットの差分を全件精査し、手動適用前提だった DDL 29件
（+ `9f1990a` の日付分割で +1 = 31件、1件は DDL 不要）を `apps/server/db/changes/0001`〜`0031`
として記録。`zz1_verify.sql`（読み取り専用）で全列・全索引・テーブル所有者が本番 DB の実際の
構造と一致することを確認済み。`zz2_mark_baseline_applied.sql` で既に適用済みの DB に一括記録する
（突合ゲート付き。未適用の DB に誤って流すと変更が永久に隠れるため、構造的に誤爆を防ぐ）。

#### 文書

`doc/db-changes.md` 新設（運用手順書）。`doc/company-repo-sync.md` §5・`CLAUDE.md`・
`rules/devrelay.md`（DB スキーマ変更時の必須手順・`w` コマンド手順）・`doc/HANDOFF_UBUNTU.md`
（ルート + `doc/` の2系統）を改訂。

### サイクルC2: クロス ask のセッション継続（resume、サーバー配線） (2026-11-11)

サイクルC1（Agent 側土台、`b8f1bdf`）・サイクルG（既存バグ修正、`34f5228`）に続き、
サーバーから `statePolicy:'resumable-scoped'` を配線して resume を実稼働させる
（`doc/cross-ask-resume-plan.md` の C2 節）。

#### 設計
新規 `cross-ask-resume-rules.ts`（外部 import ゼロ）に決定論的 scope id
（`crossask-<digest32>-g<世代>`、digest は `sha256(requesterUserId+projectId)`）と
`decideCrossAskSessionPlan()` を実装。resume 可否は G の `decideCrossAskIsolation()` の
**出力**ではなく、その**入力**（`'cross-ask-resume-strict'` capability・
`decideAskReadOnlyEnforcement()` の結果）を直接受け取って独立に判定するが、
`DEVRELAY_CROSS_ASK_ISOLATION=0`（G の緊急ロールバック）のときは resume も意図的に止める
（偶然の連動ではなく明示的な従属）。TTL（`DEVRELAY_CROSS_ASK_RESUME_TTL_DAYS`、既定14日）
または上限ターン（`DEVRELAY_CROSS_ASK_RESUME_MAX_TURNS`、既定40）超過で世代を +1 し、
新世代の初回だけ案B前置を1回許可する（`mode:'resumable'` は型で `includeContextPrefix:false`
を強制して二重注入を禁止）。`cross-ask-runner.ts` に G の isolation 判定の直後（Session 作成
より前）で resume 判定と、G-11（チャット/WebUI 経路に無かった5分窓レート制限。
`ASK_PROJECT_LIMIT=8`/`ASK_USER_LIMIT=20` を ask-member から流用、キルスイッチ無し）を追加。
`agent-manager.ts` の `executeCrossProjectQuery` に `agentScopeId` 引数を追加し
`startSession` へ配線（従来 `undefined` 固定）。ゲート用に新 capability
`'cross-ask-resume-strict'` を新設（C1 時点の緩い `'cross-ask-resume'` は認可に使わない、
fail-closed、G の `'cross-ask-isolation'` と同じ設計）。Agent 側（linux/macos/windows
byte-identical）2点: A-1 `RESUMABLE_SCOPED_STATE_POLICY.refuseUnsafeAiTool` を isolated と
同じ `true` に変更、A-2 resume 失敗時の retry で `projectStateRead` の引き継ぎ漏れを修正
（isolated が retry 時に所有者の本物の codex/devin セッションを読んでしまう既存バグ）。
世代の単調増加は `index.ts` の起動時スイープが Session を `status:'ended'` に変えるだけで
削除しないこと（`deleteMany` 対象外）を確認し、世代解決クエリが `status` を見ないことで
構造的に保証した。対象は `cross-ask-runner.ts` 経由（チャット `ask`・WebUI クロスタブ）のみ、
`routes/document-api.ts`（ask-member REST/スキル経路）は resume 対象外のまま
（isolated のまま。scope dir を一切触らないため実害なし）。

#### キルスイッチ
`DEVRELAY_CROSS_ASK_RESUME`（既定 **OFF**。`DEVRELAY_CROSS_TEAM` 等と同方向）・
`DEVRELAY_CROSS_ASK_RESUME_TTL_DAYS`（既定14日）・
`DEVRELAY_CROSS_ASK_RESUME_MAX_TURNS`（既定40）。

#### 検証
`pnpm build` 6 workspace green、`require(` 混入なし。テスト（`--test-concurrency=1`）:
shared 143/143（0変更）・server 1604/1604（新規51）・web 971/971（0変更）・
linux 1312/1312（新規1）・macos 792 pass+1skip/793（新規1）・windows 190/190（新規1）green。
`apps/web`・`prisma`・`routes/document-api.ts` は無変更。DB マイグレーション不要
（`Session.agentScopeId` は既存列）。commit `b47cb0b`（main 直接）push 済み。

C3（WebUI 操作 UI・「会話をリセット」・旧世代 scope dir の明示削除）は未実装。

### サイクルG: クロス ask の既存バグ修正（所有者プロジェクトの隔離） (2026-11-10)

クロスユーザー Team Phase C（上記）・サイクルC1（`doc/cross-ask-resume-plan.md`）の調査で
見つかった、クロスユーザー ask（別ユーザーのプロジェクトへの質問）の既存バグ G-3/G-4/G-5/
G-5b/G-6/G-7/G-8/G-9/G-12 を修正。

#### 設計
`EphemeralStatePolicy` に `'isolated'` を追加（`'resumable-scoped'` と並ぶ第4区分。
クロスユーザー ask にのみサーバーが送る。同一ユーザーの ask の既存の使い方——成果物添付・
storageContext・Codex/Devin 会話継続——は壊さない）。Agent 側 `session-scope.ts`
（3 機種 byte-for-byte 同一）の `SessionStatePolicy` を 10 項目から 14 項目に拡張し、
`connection.ts`/`ai-runner.ts`（linux のみ `terminal-runner.ts` も）の既存の無条件実行箇所を
全てガード化。G-7 は「Devin の git 自動復元ガードの巻き戻しを止める」のではなく、読み取り
専用を権限で強制できない実効 AI（devin/gemini/claude+`Project.terminalMode`）へのクロス
ユーザー ask 自体を AI 起動前に拒否する設計に一般化（巻き戻しを止めると Devin の変更が
所有者ツリーに残り次の commit に混入する方が悪化すると判断）。サーバー側
`cross-ask-isolation-rules.ts`（新設、外部 import ゼロ）で、Session 作成前に (a) 宛先 Agent の
`'cross-ask-isolation'` capability 申告 (b) `ask-guard.ts` の `decideAskReadOnlyEnforcement()`
を検証し、未更新 Agent・読み取り専用を強制できない AI へのクロスユーザー ask は
`denied`（監査記録あり）として断る（fail-closed）。`agent-manager.ts` の
`startSession`/`sendPromptToAgent`/`executeCrossProjectQuery` に `statePolicy` を追加して配線。

#### 併せて修正した既存バグ
- G-12: `command-handler.ts` の `//connect`（active・ended 復活候補の両方）が `crossquery_` 等の
  一時セッションを除外しておらず、所有者が自分のプロジェクトへ接続すると実行中のクロス ask
  セッションを拾い得た。既存 `buildEphemeralSessionIdExclusion()` を両方の `where` に適用。
- `agent:session:aiTool` 報告（`resolveEffectiveAiTool` 差し替え時にサーバーへ送る通知）が
  無条件に `Project.defaultAi` を書き換えており、クロスユーザー ask が所有者のプロジェクト
  既定 AI を恒常的に書き換えてしまう実害を新たに発見（isolated のみ報告しないよう修正）。

#### キルスイッチ
`DEVRELAY_CROSS_ASK_ISOLATION`（既定 ON）はサーバー側のみ。G-5/G-6/G-8/G-9 は「クロスユーザー
かどうか」に関係なく一時セッション全般に効く構造的な修正のため Agent 側に env フックは
作らなかった（緊急ロールバックは `git revert` + 該当機 `u` を想定）。

テスト: server 1562/1562（新規22）・linux 1311/1311・macos 791 pass+1skip/792・windows 189/189
（新規計約72）・shared 143/143・web 971/971（0行変更）、6 workspace build green。
apps/web・prisma は無変更・DB マイグレーション不要。詳細 `doc/devlog/2026-11-10_151128.md`。

### クロスユーザー Team Phase C: 購読/借用プロジェクトを Agents ツリーに出して会話する (2026-11-10)

ユーザー要望「購読したプロジェクトをagentツリーに出して、現状のプロジェクトのように会話
できるようにならない？」への対応。公開型 Team（Phase A/B）で「購読する」ところまで到達した
が、宛先に到達する手段はチャットへの手打ちしかなく、依頼者側には質問・回答が一切残らな
かった。

#### 前提として塞いだ既存の穴（チャット経路限定の権限昇格）
`handleProjectConnect`/`handleMachineConnect`/`handleProjectList`（`command-handler.ts`）が
チャット（WS）経路でのみ所有者チェックをしておらず、任意の projectId で他人のマシンに
セッションを張り `exec`/`k`/`x`/`u` まで届かせられた（REST/MCP は全て `machine: { userId }`
で絞っているので無傷）。既存純関数 `evaluateProjectOwnership()` を再利用して修正。

#### 実装
購読/借用プロジェクトを「質問専用タブ」として開き、`//connect`/`executeCommand()` を一切
通さない専用 WS フレーム `web:cross:ask` を新設。実行本体は既存チャット `ask` と共用の
`cross-ask-runner.ts` `runCrossProjectAsk()` に抽出（挙動不変、宛先プロジェクトへの同時実行
ガードを新規追加）。宛先一覧・解決は既存 `listCrossTeamAskCandidateProjects()` を呼ぶだけで
新しい認可クエリを書かない。会話の継続性はユーザー要望で追加実装（案 B: 直近 3 往復を
プロンプトに前置。安定セッション再利用による本物の resume は自己レビューで「#348 の
`.devrelay-output/` 全消し事故の再発リスクあり」と判断し撤回、別サイクルへ）。併せて既存
バグ（クロス ask が所有者の work state を無条件に読む・消費する）も Agent 3 機種で修正。

検証: `pnpm build` 全 6 workspace green。`apps/server` 1540/1540・`apps/web` 971/971・
`agents/linux` 1275/1275・`agents/macos` 756/756・`agents/windows` 155/155（新規テスト
60 ケース含め非退行）。詳細は `doc/devlog/2026-11-10_cross_team_chat_phase_c.md`。

新規キルスイッチ `DEVRELAY_CROSS_TEAM_CHAT`・`DEVRELAY_CROSS_TEAM_CHAT_CONTEXT`
（両方既定 ON、`DEVRELAY_CROSS_TEAM` との AND）。DB スキーマ変更なし。

### 公開型 Team: 純粋な購読者の ask が常に候補なしになるバグの根治 (2026-11-09)

body 無し POST バグの修正後、yahoo が公開型チーム（`pixterm`）を購読できたが、続けて
`ask pixterm-server:` を実行すると「宛先として登録されていません」になり、候補一覧に
yahoo 自身のプロジェクトしか出なかった。

#### 原因（Phase A 実装時の見落とし）
`cross-team-authz.ts` の `listCrossTeamAskCandidateProjects()`（チャット経路）で、
招待型 grant を取得した直後の早期 return `if (grants.length === 0) return [];` が、
購読候補を合流させるコード（`loadSubscriptionAskCandidateEntries()`）より**前**に
あったため、招待の grant を 1 件も持たない「純粋な購読者」は常に空配列を返されていた。

この早期 return は招待型だけの世界では正しかった（grant が 0 件＝宛先なし）が、公開型
導入後は「招待の grant が 0 件でも購読があれば宛先がある」ため前提が崩れていた。
DB で確認したところ、yahoo（純粋な購読者）は requester 側の有効な ask grant が 0 件で
早期 return に即座に引っかかる一方、gmail（招待型の Team オーナー）は 4 件持っていて
早期 return されなかった。実装者（gmail）が自分の経路で試すと再現しないバグだった。

Agent REST 経路（`loadCrossTeamCandidates()`）は招待・購読を `Promise.all` で独立に
集めていたため、同種の問題は発生していなかった（修正不要）。

#### 修正
早期 return を公開型キルスイッチとの AND にした: `if (grants.length === 0 &&
!publishEnabled) return [];`。公開型 OFF 時の挙動・クエリ数は完全に不変。併せて
`grants` が空のときに無意味な `organizationMember.findMany({ where: { userId: {
in: [] } } })` を投げないようガードした。

検証: `pnpm build` 全 6 workspace green、`apps/server` の `node --test` 1499/1499
（新規 4 ケース含む非退行）。

#### 変更ファイル
既存 `apps/server/src/services/cross-team-authz.ts`、
`apps/server/tests/cross-team-api-wiring.test.mjs`。**WebUI の変更なし。
`cross-team-guard.ts`（認可の純関数）・`cross-team-publish.ts`・新設 6 ルートは
一切変更していない。** DB スキーマ変更なし・新規キルスイッチなし。

### body 無し POST が常に 400 になる既存バグの根治（WebUI 共通ヘッダー） (2026-11-08)

公開型 Team Phase B の実機テストで、yahoo が「購読する」を押すと Bad Request になった。
調査の結果、**今回追加した購読機能のバグではなく、WebUI 共通の HTTP ヘルパーに以前から
潜んでいたバグ**で、新機能がそれを踏み抜いた形だった。

#### 原因
サーバーログに `FST_ERR_CTP_EMPTY_JSON_BODY`（"Body cannot be empty when content-type
is set to 'application/json'"）が記録されていた。`apps/web/src/lib/api.ts` の共通
HTTP ヘルパー `request()` が、body の有無に関わらず常に `Content-Type:
application/json` を付けていたため、body 無しの POST が「JSON を送る」と宣言しながら
本文が空、という不正なリクエストになり、Fastify の既定 JSON パーサが**認証フックより
前のボディパース段階で**弾いていた（ハンドラは一度も実行されない）。

本番サーバーへの無害な実証: `Content-Type: application/json` 付き・body なしの
`POST /api/teams/.../subscribe` は **400**（認証前に弾かれる）、`Content-Type` 無しなら
**401**（認証まで到達）。

#### 影響範囲: 同じ条件の呼び出しが 5 箇所、すべて以前から壊れていた
`POST /push/fcm/test`（設定画面の「テスト通知を送る」）、
`POST /teams/invites/:id/decline`（招待の「辞退」）、
`POST /teams/:teamId/subscribe`（「購読する」、今回発覚）、
`POST /org/leave`（「組織を抜ける」）、
`POST /sites/:host/health-check`（Sites のヘルスチェック）。

#### 修正
ヘッダ組み立てを新規 `apps/web/src/lib/request-headers-rules.ts`（外部 import ゼロの
純関数）に切り出し、`buildRequestHeaders({ token, hasBody })` が **body があるときだけ**
`Content-Type` を付けるようにした。挙動が変わるのは body 無しのリクエストだけで、
body ありの呼び出し（大多数）は完全に不変。

サーバー側で空 JSON を許容する案は採らなかった（ボディパースの挙動をサーバー全体で
変えるため影響範囲が広く、本当に壊れたリクエストまで通してしまう。原因はクライアントが
「JSON を送る」と嘘の宣言をしていることなので、そこを直すのが筋と判断）。

検証: `pnpm build` 全 6 workspace green（web バンドルに CJS `require(` 混入なし確認）、
`apps/web` の `node --test` 951/951（新規 7 ケース含む非退行）、`apps/server` の
`node --test` 1495/1495（サーバー側変更なし・非退行）。

#### 変更ファイル
新規 `apps/web/src/lib/request-headers-rules.ts`、
`apps/web/tests/request-headers-rules.test.mjs`。既存 `apps/web/tsconfig.test.json`
（include 追加）、`apps/web/src/lib/api.ts`（`request()` のヘッダ組み立てを差し替え）。
**サーバー側の変更なし。** DB スキーマ変更なし・新規キルスイッチなし。

### 公開型クロスユーザー Team Phase B（WebUI: 操作画面） (2026-11-08)

Phase A（サーバー + 認可）の実機検証がブラウザコンソールに JS を貼る必要があり実用的で
なかったため、「操作する画面を用意してほしい」というユーザー要望を受けて WebUI を実装。
コンソールを一切使わず、画面だけで公開 → 購読 → ask → 取り消しが回せるようにした。

#### UX の肝: 又貸し防止を画面に見せる
サーバー側の又貸し防止（`selectPublishableMembers()`）は Phase A で実装済みだったが、
その実態が UI 操作時に見えなかった。チームの公開ボタンを押すと、何が公開され何が
除外されるかを確認ダイアログで明示する:

> チーム「pixterm」を組織に公開しますか？
> 公開されるプロジェクト: 2 件（あなたが所有するもの）
> 他ユーザーから借りている 3 件は公開されません（又貸しになるため）
> 同じ組織のメンバーが購読すると、あなたの契約で AI が実行されます。

借りているプロジェクトが無いチームでは除外の注記を出さない（無関係な注記で混乱させない）。
確認ダイアログの文言生成は新規 `cross-team-publish-rules.ts`（外部 import ゼロの純関数）
に集約し、テストで固定した。前サイクル（招待型の「公開を停止」確認文言）で他チーム経由の
grant が残るのに断言してしまう事故を起こしたことの教訓を踏まえた設計。

#### 退行の作り込みを未然に防いだ点
実装中に見つけた落とし穴: 既存 `fetchCrossTeamData` は招待型の 3 本の API を 1 つの
try/catch で囲っており、ここに公開型の `/teams/published` を混ぜると**公開キルスイッチ
OFF の環境で招待 UI まで巻き込んで非表示になる退行**になることが分かった。
公開系データ取得（`fetchPublishedTeams`）は独立した関数・独立した try/catch・独立した
state（`crossTeamPublishEnabled`）にして、キルスイッチの効き方が互いに干渉しないように
した。

#### 実装内容
- `GET /api/teams` に公開キルスイッチ ON のときだけ `visibility` / `subscriberCount` を
  追加（OFF 時はキーごと省略し旧レスポンスと構造的に同一を維持。購読者数の集計クエリも
  ON のときだけ実行し、既定状態での負荷ゼロを保つ）
- チームヘッダーに公開トグル（`🔒 非公開` ⇄ `🌐 公開中 (N)`）。公開中のボタンを押すと
  購読者一覧が展開し、各行に強制取消、下部に「公開を停止」
- 新セクション「組織で公開中のチーム」（他ユーザーが公開したチームを一覧表示、
  `購読する` / `購読中 + 解除`）
- 公開対象の件数（公開可能 / 又貸しで除外）は既存の `GET /api/teams` のレスポンスが
  既に `crossUser` フラグで区別しているため、クライアント側に追加のクエリは不要
  （`team.members.filter(m => !m.crossUser)` / `filter(m => m.crossUser)` で算出）

検証: `pnpm build` 全 6 workspace green（web バンドルに CJS `require(` 混入なし確認）、
`apps/web` の `node --test` 944/944（新規 13 ケース含む非退行）、`apps/server` の
`node --test` 1495/1495（新規 2 ケース含む非退行）。

#### 変更ファイル
新規 `apps/web/src/lib/cross-team-publish-rules.ts`、
`apps/web/tests/cross-team-publish-rules.test.mjs`。既存
`apps/web/tsconfig.test.json`（include 追加）、`apps/web/src/lib/api.ts`（型 2 つ +
`TeamInfo` 拡張 + 6 メソッド）、`apps/web/src/pages/TeamPage.tsx`（公開トグル・
購読者一覧・新セクション）、`apps/server/src/routes/api.ts`（`GET /api/teams` に
条件付きフィールド追加）、`apps/server/tests/cross-team-api-wiring.test.mjs`。
**Phase A の 6 ルート・認可まわり（`cross-team-guard.ts` / `cross-team-publish.ts` /
`cross-team-authz.ts`）は一切変更していない。** DB スキーマ変更なし・新規キルスイッチなし
（既存 `DEVRELAY_CROSS_TEAM_PUBLISH` の配下）。

### 公開型クロスユーザー Team Phase A（サーバー + 認可のみ。WebUI は Phase B 未実装） (2026-11-08)

招待型（Phase 1）に続く公開型 — 「特定ユーザーがチームを公開設定し、同一組織の利用者が
選んで組み込む」の実装。公開する側が貸す側（＝自分の契約で AI が動き、課金を負担する）。

#### 設計の核心: 認可の純関数は無改造

招待型の `decideCrossTeamAccess()`（`cross-team-guard.ts`）は `teamMemberId` に一切依存せず、
`CrossTeamCandidateGrant`（`teamId / grantId / granteeUserId / askAllowed / execAllowed /
revoked / callerQualified`）だけを受け取る設計だった。ただし `callerQualified` の計算
（`loadCrossTeamCandidates` の「Team オーナー本人であること」）は、招待型が「借りる側が
Team オーナー」なのに対し公開型は「貸す側が Team オーナー」で関係が逆転するため、素朴には
購読者全員が `callerNotQualified` で弾かれる。解決策として、`decideCrossTeamAccess()` は
1 バイトも変更せず、新規 `TeamSubscription` から `CrossTeamCandidateGrant[]` をその場で
合成して渡す方式を採った（`cross-team-publish.ts` の `buildSubscriptionCandidates()`）。
`CrossTeamGrant` は変更なし（`teamMemberId @unique` も維持）。購読者数 × チーム規模の
行の増殖やチーム編集時の同期処理が不要になる（TISA は 8 名・最大 13 プロジェクトの
チームがあり、実体化方式だと 91 行＋同期処理が必要だった）。

#### 最重要の安全要件: 又貸し防止

`Team` は招待型で受け入れた他人のプロジェクトも同じ `TeamMember` として保持するため、
素朴に「チームを公開」すると、招待で借りているプロジェクトが所有者の同意なく組織全体に
再公開され、所有者の契約で課金が走る事故になる。新規 `selectPublishableMembers()` で
公開対象を「チームオーナー自身が所有するプロジェクト」に限定し、`buildSubscriptionCandidates()`
でもオーナー不一致の行を捨てて二重に防ぐ。テストでは「招待で借りたプロジェクトを含む
チームを公開しても、借り物は候補に残らず `decideCrossTeamAccess()` も `denyReason: noGrant`
になる」ことを固定した。

#### 購読は承認を挟まないセルフサービス方式（ユーザー確認済み）

「公開」という行為自体が組織への同意であるとの判断。歯止めは「公開者はいつでも公開停止
できる」「購読者一覧を見て個別に取り消せる」「既存のクロスユーザー専用レート制限
（`CROSS_USER_ASK_TARGET_LIMIT=4` 等）が同じ経路を通るので自動的に効く」の 3 つ。

#### 実装内容
- 新規 `apps/server/prisma/migrations/20261108000000_add_team_subscription/`:
  `Team.visibility`（既定 `'private'`）+ `TeamSubscription`（`@@unique([teamId,
  subscriberUserId])`、認可根拠は「行が存在し `revokedAt IS NULL`」の 2 条件のみ）
- 新規 `apps/server/src/services/cross-team-publish.ts`（外部 import ゼロの純関数。
  `cross-team-guard.ts` と同じ流儀）: `isCrossTeamPublishEnabled()` / `selectPublishableMembers()`
  / `buildSubscriptionCandidates()`
- `cross-team-authz.ts`: Agent REST 経路（`loadCrossTeamCandidates`）とチャット経路
  （`listCrossTeamAskCandidateProjects`）の両方に購読候補を合流させる
  （既存の実 grant 候補と同じ `projectId` dedup に合流。招待型を優先し、既に実 grant が
  ある projectId は上書きしない）
- `cross-team-audit.ts`: `team_published / team_unpublished / subscribed / unsubscribed /
  subscription_revoked` を追加。公開/購読は本人の単独操作が正規ケースのため、既存の
  「同一ユーザー経路は 1 行も増えない」不変性を崩さないよう `allowSelfAudit: true`
  を明示したときだけ記録する（既存呼び出しは引数を足さないので挙動不変）
- `api.ts`: 新設 6 ルート（`PATCH /api/teams/:teamId/visibility`、`GET /api/teams/published`、
  `POST/DELETE /api/teams/:teamId/subscribe`、`GET /api/teams/:teamId/subscribers`、
  `DELETE /api/teams/:teamId/subscribers/:userId`）。`GET /api/teams/published` は
  プロジェクト名を一切返さない（`org-candidates` と同じ情報漏えい対策）。公開可能
  プロジェクトが 0 件（＝又貸し分しか無いチーム）の公開操作は 400 で拒否

新キルスイッチ `DEVRELAY_CROSS_TEAM_PUBLISH`（既定 `0` = OFF。`DEVRELAY_CROSS_TEAM` と
AND 条件、どちらか OFF なら新 6 ルートは全て 404）。

検証: `pnpm build` 全 6 workspace green、`apps/server` の `node --test` 1493/1493
（新規 35 ケース含む、既存含め非退行）。OFF 状態（現在の本番環境）で `Team.visibility`
が全て `'private'` のまま・`TeamSubscription` 行数 0 であることを SQL で確認。

#### 変更ファイル
新規 `apps/server/prisma/migrations/20261108000000_add_team_subscription/`、
`apps/server/src/services/cross-team-publish.ts`、
`apps/server/tests/cross-team-publish.test.mjs`。既存 `apps/server/prisma/schema.prisma`、
`apps/server/src/services/{cross-team-authz,cross-team-audit}.ts`、
`apps/server/src/routes/api.ts`、`apps/server/tests/cross-team-api-wiring.test.mjs`、
`CLAUDE.md`。**`cross-team-guard.ts`（認可の純関数）は変更なし。** WebUI は Phase B
（又貸し防止が効いているかをサーバー単体で切り分けるため、今回は含めない）。
DB マイグレーション適用済み（`npx prisma db execute --stdin` で直接適用・SQL 検証・
`npx prisma generate` 実行済み）。ソースコード変更ありのため `pnpm build` 実行済み、
再起動が必要。

### クロスユーザー Team: 「公開中のプロジェクト」にチーム名を表示 + 停止確認文言の正確化 (2026-11-08)

直前までの一連のサイクル（招待の複数選択・再招待の行き止まり修正・招待候補フィルタ修正）を
実機でフル往復テストしたところ、全て設計どおり動作することを DB で確認した
（複数選択の承認が単一トランザクションで 3ms 差の 2 行を作成、監査ログがプロジェクト
1 件につき 1 行記録される、等）。その過程で UI 表示の問題を 2 件発見・修正。

#### ① 「公開中のプロジェクト」が重複登録に見える
同一プロジェクトを複数チームへ公開すると「公開中のプロジェクト」に同じプロジェクト名が
複数行並ぶが、どのチーム経由の公開かが表示されておらず、ユーザーには**重複登録に見えた**。
`GET /api/teams/shared-by-me` は既に `teamName` を返していたが、`TeamPage.tsx` の描画が
使っていなかっただけだった。各行にチーム名を追加して解消。

なお `ask` の宛先解決は影響を受けない。`listCrossTeamAskCandidateProjects()` が
`projectId` をキーにした `Map` で重複を畳むため、同一プロジェクトが複数チームに
公開されていても候補は 1 件に収束することを SQL で確認済み。

#### ② 「公開を停止」の確認文言が不正確だった
旧文言「相手は以後このプロジェクトに ask できなくなります」は、同一プロジェクトが
複数チームに公開されているケースでは**誤り**（1 つの grant を切っても他チーム経由の
grant が生きていれば引き続き ask できる）。対象チーム名を明示し、同じプロジェクトが
他チームにも公開されている場合だけ「そちらは残ります」と注記するように変更。

検証: `pnpm build` 全 6 workspace green（web バンドルに CJS `require(` 混入なし確認）、
`apps/web` の `node --test` 931/931（既存のみ・非退行。純関数の切り出しは対象外の
変更のため新規テストなし）。

#### 変更ファイル
既存 `apps/web/src/pages/TeamPage.tsx` のみ。**サーバー側の変更なし**
（`teamName`/`projectId` とも既にレスポンスに含まれていた）。
DB スキーマ変更なし・新規キルスイッチなし。

### クロスユーザー Team: 再招待が WebUI から到達できないバグの修正（招待候補フィルタ） (2026-11-08)

直前のサイクル（招待の複数プロジェクト選択 + サーバー側の再招待行き止まり修正）をデプロイ・
実機確認したところ、yahoo を `pixterm` チームへ再招待しようとすると
「招待できる組織メンバーがいません」と表示され、やはり再招待できないことが判明。

#### 原因: サーバーは直っていたが、WebUI のフィルタが候補を隠していた
調査の結果、サーバー（`POST /api/teams/:teamId/invites`）・`GET /api/teams/org-candidates`
はいずれも正しく動作しており、yahoo は候補として返っていた。犯人は
`TeamPage.tsx` の `getInvitableCandidates()`（旧実装）:

```ts
const existingOwnerIds = new Set(team.members.filter(m => m.crossUser).map(m => m.ownerUserId));
return orgCandidates.filter(c => !existingOwnerIds.has(c.userId) && !pendingInviteeIds.has(c.userId));
```

`existingOwnerIds` による除外は「1 招待 = 1 プロジェクト」だった旧モデルでは正しかった
（一度プロジェクトを出してもらったら再招待する意味が無かったため）。しかし直前のサイクルで
「再招待 = プロジェクト追加の唯一の導線」にサーバー側を変更したため、この除外が
**サーバー側で開けた道を UI が塞いでいる**状態になっていた。`pixterm` には yahoo の
`MyApplication` が既に公開済みで、組織の他メンバーが yahoo しかいなかったため、候補が
ゼロ件になり「招待できる組織メンバーがいません」と表示されていた。

#### 修正
新規 `apps/web/src/lib/cross-team-invite-rules.ts`（既存の `push-device-rules.ts` 等
22 件と同じ、外部 import ゼロの純粋関数 + `tsconfig.test.json` 経由で `node --test` する
パターン）に `selectInvitableCandidates()` を切り出し、`crossMemberOwnerIds` では除外せず
`alreadyContributing: true` の注釈を付けて候補に残すよう修正。`pendingInviteeIds`（承認待ち
の宛先）による除外は維持（同じ行を pending のまま上書きするだけで意味が無いため）。
WebUI は候補チップに「（追加依頼）」を補足表示し、空状態も「組織に他メンバーがいない」
「全員に依頼済み（承認待ち）」の 2 パターンに出し分けた。

回帰テストには `cross-target-name-match.test.mjs` と同じ流儀で、旧ロジックを手元で
再現して新旧を直接比較するアサーション（旧 0 件 → 新 1 件）を入れ、同じ見落としが
再発したら即座に落ちるようにした。

検証: `pnpm build` 全 6 workspace green（web バンドルに CJS `require(` 混入なし確認）、
`apps/web` の `node --test` 931/931（新規 7 ケース含む非退行）、`apps/server` の
`node --test` 1458/1458（サーバー変更なし・非退行）。

#### 変更ファイル
新規 `apps/web/src/lib/cross-team-invite-rules.ts`、
`apps/web/tests/cross-team-invite-rules.test.mjs`。既存 `apps/web/tsconfig.test.json`
（include に追加）、`apps/web/src/pages/TeamPage.tsx`。**サーバー側の変更なし**
（既にある修正が UI から到達可能になるだけ）。DB スキーマ変更なし・新規キルスイッチなし。

### クロスユーザー Team: 招待の複数プロジェクト選択 + 再招待の行き止まりバグ修正 (2026-11-08)

前サイクル（招待 UI 文言修正 + 「公開中のプロジェクト」可視化）をデプロイ・実機確認した
ユーザーから「プロジェクトの選択は一個だけ？複数選択できない？」という指摘を受けて調査。
実際に単一選択だったことに加え、**一度承認すると二度と招待できなくなる恒久的な行き止まり**
を発見したため、まとめて修正した。

#### ① 承認の複数選択化
旧実装は `handleAcceptInvite(inviteId, projectId)` — プロジェクトのチップを**クリックした
瞬間に承認が確定**する単一選択だった。`POST /api/teams/invites/:id/accept` のボディを
`projectIds: string[]` に変更し（旧 `projectId` 単数もフォールバックで受け付ける。デプロイ
直後に開きっぱなしのタブ対策）、`$transaction` 内で N 組の `TeamMember` + `CrossTeamGrant`
をまとめて作成する。所有権チェックは全件に対して行い、1 件でも他人のプロジェクトが
混ざっていたら全体を 404 で拒否する（部分適用しない）。既にそのチームのメンバーになっている
`projectId` はスキップし（バッチ全体を 409 で落とさない）、全件スキップのときのみ 409。
監査ログ（`CrossTeamAuditLog`）はプロジェクト 1 件につき 1 行記録する。
WebUI は「クリック即確定」をやめ、チェックボックス方式 + 「選択した N 件を公開して承認」
ボタンに変更（選択ゼロの状態から開始＝誤爆防止）。このチームに既に公開済みの自分のプロジェクト
はピッカーから除外する。

#### ② 再招待の行き止まりバグの修正
`CrossTeamInvite` は `@@unique([teamId, inviteeUserId])`（status を含まない）で、招待作成側に
`existing.status === 'accepted'` のとき 409 を返すガードがあった。一方 `DELETE /api/teams/
members/:memberId/grant`（前サイクルで UI 導線を追加した「公開を停止」）は `TeamMember` を
削除するだけで **`invite.status` を `accepted` のまま放置する**
（`CrossTeamInvite.teamMemberId` は `@relation` を持たない素の `String?` なので Cascade も
効かず、宙ぶらりんの ID が残る）。この結果「承認 → 公開を停止 → 再招待」が**永久に 409 で
拒否される**行き止まりになっていた（前サイクルの検証手順に書いた「確認後、必要なら再度招待
して grant を戻す」は実際には失敗する手順だった）。
`existing.status === 'accepted'` による 409 ガードを削除し、`declined`/`revoked` からの
再招待と同形（常に `pending` へ戻す）にした。既存の `CrossTeamGrant` は revoke しない —
権限の根拠は Grant の存在のみ、という設計原則（`decideCrossTeamAccess()`）は不変。これにより
「後からプロジェクトを追加」が「再招待 → 追加分だけチェック」で成立するようになった。

`invite.projectId` / `teamMemberId` カラムは複数件を保持できないため今回から更新しなくなった
（null のまま）。両方とも他のどこからも読まれていないことを `grep` で確認済み（監査は
`CrossTeamAuditLog` 側が持つ）。カラム自体は残す。

検証: `pnpm build` 全 6 workspace green（web バンドルに CJS `require(` 混入なし確認）、
`apps/server` の `node --test` 1458/1458（新規 4 ケース含む、既存含め非退行）。

#### 変更ファイル
既存 `apps/server/src/routes/api.ts`（accept ハンドラの複数対応・invite 作成の 409 削除・
`shared-by-me` に `teamId`/`projectId` 追加）、`apps/web/src/lib/api.ts`
（`acceptInvite` 配列化・`CrossTeamShare` に `teamId`/`projectId` 追加）、
`apps/web/src/pages/TeamPage.tsx`（チェックボックス選択 UI・公開済み除外）、
`apps/server/tests/cross-team-api-wiring.test.mjs`。
DB スキーマ変更なし・新規キルスイッチなし（既存 `DEVRELAY_CROSS_TEAM` の配下）。

### クロスユーザー Team: 招待 UI の文言修正 + 貸す側の「公開中のプロジェクト」可視化 (2026-11-08)

実機テストで見つかった UX の欠落 2 件を解消した（公開型 = Team を公開し同一組織内の利用者が
選んで組み込む、を実装する前の前提条件）。

#### ① 招待 UI の文言が過剰共有を招く問題の修正
「{inviter} さんが『{team}』**チームへの参加を依頼**しています」という文言は、実際の意味
（自分のプロジェクトを差し出し、相手の質問を自分の契約で実行する）と乖離しており、実機
テストでユーザー自身が誤解を示した。「{inviter} さんが、**あなたのプロジェクトへの質問
（ask）許可**を求めています」に変更し、承認時の選択欄にも「選んだプロジェクトの AI は
あなたの契約で実行されます（質問のたびに利用枠を消費）。コード変更はできません。
あとから取り消せます」という amber 系の警告を追加した。送信側の文言も
「招待を送信中」→「プロジェクトの公開を依頼中」に変え、依頼の向きを明示した。

#### ② 貸す側（grantee）の「公開中のプロジェクト」可視化・取り消し UI
`DELETE /api/teams/members/:memberId/grant` は以前から grantee も呼べる実装だったが
（`isOwner || isGrantee`）、UI 導線が存在せず、貸す側は自分の何が誰に公開されているかを
確認する手段がなかった。新規 `GET /api/teams/shared-by-me` で `granteeUserId=自分 AND
revokedAt IS NULL` の grant 一覧を返し（キルスイッチ OFF 時は 404 ではなく
`{shares: []}` を返す — `/api/teams/invites` と同じ流儀）、WebUI に「公開中のプロジェクト」
セクションを新設した。各行に相手の表示名・プロジェクト名・ask/exec チップ・「公開を停止」
ボタンを表示する。取り消しはサーバー側が既に実装済みの `revokeGrant()` をそのまま使う
（新規実装はサーバー側 GET 1 本のみ）。

検証: `pnpm build` 全 6 workspace green（web バンドルに CJS `require(` 混入なしを確認）、
`apps/server` の `node --test` 1454/1454（新規 3 ケース含む、既存含め非退行）。

#### 変更ファイル
既存 `apps/server/src/routes/api.ts`（`GET /api/teams/shared-by-me` 新設）、
`apps/web/src/lib/api.ts`（`CrossTeamShare` 型・`teams.sharedByMe()`）、
`apps/web/src/pages/TeamPage.tsx`（招待文言修正・公開中セクション新設）、
`apps/server/tests/cross-team-api-wiring.test.mjs`。
DB スキーマ変更なし・新規キルスイッチなし（既存 `DEVRELAY_CROSS_TEAM` の配下）。

### クロスユーザー Team Phase 1 実機テスト: 2 件のバグ修正（宛先名解決・本番 .env 未読み込み） (2026-11-08)

2026-11-05 実装のクロスユーザー Team（ask のみ）を個人組織（gmail + yahoo の 2 アカウント、
同一組織）で実機テストし、招待 → 承認 → `CrossTeamGrant` 発行 → ask 往復 →
`CrossTeamAuditLog`（request/completed）→ コスト計上（`Session.userId`=執行者側に
`costUSD` が付く）まで設計どおりに動くことを確認した。その過程で 2 件のバグを発見・修正。

#### バグ1: `resolveCrossTargetByName()` の同名衝突エラーが案内する解決策が機能しない
`command-handler.ts` の照合ロジックが `label(p) === needle || p.name === needle` という
OR 条件で、`name`（ディレクトリ名、不変）を `displayName`（表示名、変更可）の副次キーとして
混ぜていた。そのため「プロジェクトの表示名を変えて一意にする」というエラー案内（#294）どおりに
`displayName` を変更しても、`name` 側で一致し続け衝突が解消しなかった。実機で
`mimamori-flutter` が 3 件（gmail 所有 2 件・yahoo 所有 1 件）ある状態で発見。

新規純関数 `services/cross-target-name-match.ts`（`matchCrossTargetCandidates()`）に
照合キーを「表示名（`displayName ?? name`）ひとつ」に統一して切り出した。
`displayName` 未設定のプロジェクトは `label === name` のため挙動は完全に不変。
`handleAskMember`・`handleTeamExec` の両呼び出し元に効く。

#### バグ2: 本番 `apps/server/.env` が `dotenv/config` に読まれていなかった
`dist/index.js` の `import 'dotenv/config'` はパス指定なしで `process.cwd()` 基準だが、
pm2 の `devrelay-server` は `exec cwd=/opt/devrelay`（リポジトリルート）で起動しており、
`/opt/devrelay/.env` は存在しなかった（`dotenv.config()` を cwd=`/opt/devrelay` で実行し
`ENOENT` を実測で確認）。つまり `.env` への新規キー追記は**再起動しても一切反映されない**
状態だった（既存キーは pm2 の env スナップショットから来ていたため気づきにくかった）。
`/opt/devrelay/.env → apps/server/.env` のシンボリックリンクを作成して解決
（dotenv の既定 `override:false` のため既存のスナップショット値は上書きされず無影響。
`.gitignore` の `.env` パターンでカバー済みを確認）。`DEVRELAY_CROSS_TEAM=1` が
12 キー中に含まれて読み込まれることを再起動後に検証した。

CLAUDE.md の環境変数セクションと `system-admin.ts` のコメントに、実際に読まれるパスが
`/opt/devrelay/.env`（symlink）である旨を追記した。

検証: `pnpm build` 全 6 workspace green、`apps/server` の `node --test` 1451/1451
（新規 10 ケース含む、既存含め非退行。新規ケースは旧ロジックを手元で再現し
「旧ロジックは3件一致／新ロジックは2件」の比較アサーションで退行を直接検知する）。

#### 変更ファイル
新規 `apps/server/src/services/cross-target-name-match.ts`、
`apps/server/tests/cross-target-name-match.test.mjs`。
既存 `apps/server/src/services/command-handler.ts`（照合ロジックの呼び出し元を差し替え）、
`apps/server/src/services/system-admin.ts`（コメント修正）、`CLAUDE.md`（環境変数セクション）。
インフラ変更（git 管理外）: `/opt/devrelay/.env` シンボリックリンクを新規作成。
DB マイグレーション不要。

### クロスユーザー Team（別ユーザーのエージェントと ask で連携）Phase 0 + Phase 1 (2026-11-05)

ユーザー要望「別のユーザーのエージェントとチームを組むみたいなことできるかな？」への対応。
既存の `ask` / `teamexec`（クロスプロジェクト連携）は宛先解決・Team ゲート・ループ検出まで完成
していたが、全経路が同一ユーザーに構造的に閉じていた（`TeamMember` を作る唯一の砦
`api.ts` の `project.machine.userId !== userId → 404` 他、Agent REST 4 箇所・チャット宛先解決の
`machine: { userId: dbUserId }`）。本サイクルで同一組織内に限り、招待制で別ユーザーのプロジェクトを
ask の宛先にできるようにした（teamexec は Phase 2 で別途解禁、本サイクルでは構造的に到達不可）。

#### Phase 0: 既知バグ 3 件の修正（クロス機能に一切触れない、単独で安全）
1. `api.ts` の `DELETE /api/teams/:teamId/members/:memberId` が `teamId` でスコープせず
   `teamMember.delete({ where: { id: memberId } })` していたため、他ユーザーの Team に属する
   TeamMember 行を memberId 推測で削除できた（`.catch(() => null)` でエラーも出ない）。
   `deleteMany({ where: { id, teamId } })` に修正。
2. Discord/Telegram の共有チャンネルで `userContexts`（キー=`platform:chatId`）がキャッシュヒット時に
   `userId` を更新せず、「そのチャンネルで最初に話した人」の身元に全員の操作が固定されていた
   （権限モデル・監査・レート制限を一切通らない事実上のクロスユーザー実行）。新規純関数
   `chat-context-rules.ts` の `reconcileUserContext()` で発言者が変わったら接続状態
   （マシン/セッション/teamexec 接続先/一覧キャッシュ）を破棄するよう修正。
   キルスイッチ `DEVRELAY_CHAT_CTX_PER_USER`（既定 `1`）。
3. `resolveDbUserId()` / `resolveOrCreateUser()` が `platformUserId` だけで検索し `platform` を
   見ていなかった（`PlatformLink` は `@@unique([platform, platformUserId])`）。

#### Phase 1: クロスユーザー ask（招待制）
- 新規テーブル `CrossTeamInvite`（pending の持ち場、認可には使わない）/ `CrossTeamGrant`
  （認可の唯一の根拠。行が存在し `revokedAt IS NULL` の 2 条件のみで判定）/
  `CrossTeamAuditLog`（append-only、FK 無し）。`Session.requestedByUserId`
  （既存行は全て NULL=backfill 無し=「依頼者=所有者」のまま不変）。
- 2 つの userId を分離: `executorUserId`（宛先マシン所有者。AI/モデル/言語/課金/`Session.userId`
  に使う）と `requesterUserId`（依頼者。監査/レート制限/`requestedByUserId` に使う）。
  `sendPromptToAgent` には executorUserId のみを渡す（依頼者の API キー・モデル設定が
  他人のマシンで使われる事故、組織 AI デフォルト統制の迂回を防ぐため）。
- `document-api.ts` の `checkCrossTargetAllowed()` をオブジェクト引数に統一し単一の拡張点に
  （同一ユーザー経路は 1 バイトも変えない。クロスは `allowCrossUser: true` の ask-member のみ有効、
  teamexec-member/raw-completion-api/GET messages は明示的に `allowCrossUser: false` で据え置き）。
  判定本体は新規純関数 `cross-team-guard.ts` の `decideCrossTeamAccess()`
  （組織境界 → 宛先所有者スナップショット一致 → revoked → 第三者ブリッジ禁止 → mode フラグ、の順）。
  クロスの拒否は常に 404（存在を漏らさない。同一ユーザーの Team 未登録 403 案内とは経路を分離）。
  `GET /api/agent/members` と 403 案内文に、Team 内の自分以外のオーナー/メンバー情報が漏れる
  経路があったため情報漏えいフィルタも追加。
- WebUI は招待制（`GET /api/teams/org-candidates` はプロジェクト名を一切返さず組織メンバー一覧のみ）。
  `TeamPage.tsx` に「あなたへの招待」「送信済み招待」セクションと招待/承認/辞退/取消 UI を追加。
- 新キルスイッチ `DEVRELAY_CROSS_TEAM`（既定 `0` = OFF。既存キルスイッチの多数派と逆方向。
  新しい信頼境界を黙って開けないため）、`DEVRELAY_CROSS_TEAM_EXEC`（既定 `0`、Phase 2 用の先行配線）。

検証: `pnpm build` 全 6 workspace green、`apps/server` の `node --test` 1441/1441（新規 71 ケース
含む、既存含め非退行）。OFF 状態での不変性を `SELECT count(*) FROM "Session" WHERE
"requestedByUserId" IS NOT NULL` 等で確認（すべて 0）。

#### 変更ファイル
新規 `apps/server/src/services/{chat-context-rules,cross-team-guard,cross-team-authz,cross-team-audit}.ts`、
`apps/server/tests/{chat-context-rules,cross-team-guard,cross-team-api-wiring,team-member-delete-guard}.test.mjs`、
`apps/server/prisma/migrations/20261105000000_add_cross_team_grant/`。
既存 `apps/server/prisma/schema.prisma`、`apps/server/src/routes/{api,document-api,raw-completion-api}.ts`、
`apps/server/src/services/command-handler.ts`、`apps/web/src/{lib/api.ts,pages/TeamPage.tsx}`。
**DB マイグレーション適用済み**（新規 3 テーブル + `Session.requestedByUserId` 列。
`npx prisma db execute --stdin` で直接適用、SQL で検証済み、`npx prisma generate` 実行済み）。

### Devin CLI ガードレール サイクル1: 純関数エンジン + Phase 0 手順書（未配線） (2026-11-05)

ユーザー要望「Devin CLI にガードレールを作りたい（`rm` 禁止/承認制・本番 IP レンジ参照不可）」への
対応サイクル1。`doc/devin_gate_investigation.md`（サイクル D0）が残した「#362〜#368 の6サイクルの
失敗は allow-list 方式に構造的に起因していた（allow に書き漏れたコマンドが『承認待ち』に落ち無音
exit 0 になる）」という教訓を踏まえ、**allow/ask を一切生成しない deny-only の構成**に限定した
純関数モジュール `devin-guard-rules.ts`（`agents/{linux,macos,windows}/src/services/`、外部 import
ゼロ・3 OS byte-for-byte 同一）を新設した。`isValidDevinPermissionRule()` が `Exec()` 内の glob
（`Exec(**)` 等、公式ドキュメント実測で無効ルールと判明済み）を構造的に拒否し、
`buildDevinGuardOrgPolicy()` が Devin 組織ダッシュボード（Terminal Permissions）に貼り付ける
`{deny, ask:[], allow:[]}` を生成する。`rm` は「プロジェクト外のみ禁止」の条件付き表現が
`Exec()` のプレフィックス一致では原理的に不可能なため意図的に未収録（ユーザー判断事項として
`doc/devin_guardrail_phase0.md` に記録）。

併せて独立した潜在バグを修正: `git-guard-core.ts` の `GUARD_EXCLUDED_PATTERN` に `.devin` を追加
（3 OS）。Devin 自身のセッション状態ディレクトリが除外対象に無く、plan ターン終了時に
`.devrelay/reverted/` へ quarantine されるリスクがあった。

**本サイクルでは `ai-runner.ts` の devin spawn 分岐への配線は行っていない**（`--permission-mode
dangerous` が user/project レベルの `deny` を上書きしないか等、実機でしか確定できない Phase 0 の
検証が未完了のため）。対象機（`DESKTOP-Q43QT7L/fwjg2` の `TestClock`）は Team ページ未登録で
`devrelay-ask-member` 経由の指示も送れず、本セッションからは検証を実行できなかった。Phase 0 の
手順・組織ダッシュボード貼り付け用 JSON（ビルド済みモジュールから生成し記録、手書きではない）・
残課題は `doc/devin_guardrail_phase0.md` を参照。

検証: `pnpm build` 6 workspace green。`node --test` で `agents/linux` 1275/1275・`agents/macos`
757/757（新規 `devin-guard-rules.test.mjs` 26 ケース含む、既存含め非退行）、3 OS 間
byte-for-byte 同一性を `diff` で確認。新規モジュールは未配線のため挙動変更ゼロ、`git-guard-core.ts`
の修正は除外対象を広げるだけで既存挙動を狭めない。

#### 変更ファイル
新規 `agents/{linux,macos,windows}/src/services/devin-guard-rules.ts`、
`agents/{linux,macos}/tests/devin-guard-rules.test.mjs`、`doc/devin_guardrail_phase0.md`。
既存 `agents/{linux,macos,windows}/src/services/git-guard-core.ts`、
`agents/{linux,macos}/tests/git-guard-core.test.mjs`。`apps/server`/`apps/web`/DB 無変更のため
server 再起動不要。**Agent の `u` は本サイクル単独では不要**（新規モジュールは未配線、
`git-guard-core.ts` の修正は Devin の plan ターンを使うマシンでのみ意味を持つ軽微な修正）。

### gemini plan→exec resume（MCP approve_implementation の planAiSessionMissing 根治） (2026-10-27)

MCP `submit_instruction` → `get_plan` → `approve_implementation` 経路が gemini プロジェクトだけ
必ず `planAiSessionMissing` で弾かれる問題を根治した。詳細は
[devlog](devlog/2026-10-27_122303_gemini_session_resume.md) 参照。

#### 真因
サーバー側は本当にツール非依存（`aiSessionId` が完了報告に乗りさえすれば無改造で保存・resume
できる）だが、`agents/{linux,macos,windows}/src/services/ai-runner.ts` の gemini 分岐が
**AI セッション ID の概念を一切持たず**、`result.extractedSessionId` に一度も代入していなかった
（claude SDK は `m.session_id`、codex は `thread.started` イベントから拾う）。

#### 対応
claude 端末モード core#383 と同じ「resume するなら `--resume`、しないなら UUID を事前採番して
`--session-id`」パターンを移植した。本日の実機検証（gemini-cli 0.65.0）で `--session-id`/`--resume`
の両対応・ヘッドレスでの resume 継続・ID 重複/resume 先なしは exit 42 + 明確な stderr になることを
確認した上で、`packages/shared/src/gemini-args.ts` に `buildGeminiSessionArgs()` /
`resolveGeminiAiSessionId()` / `classifyGeminiSessionFailure()` を追加し、3 エージェントの gemini
分岐に配線した。新規採番は MCP plan ターン限定（chat ターンの argv は無変化）、resume はサーバー
明示指定（`decideResume()` の `source === 'explicit'`）のときのみ使う。60 秒 resume watchdog は
gemini の対象外にした（実測で初回出力に約 23 秒かかるため）。

サーバー側は `apps/server/src/services/submission-guard.ts` に `PLAN_RESUME_CAPABLE_AI_TOOLS`
を新設し、`planAiSessionMissing` のエラー文言を出し分けた（devin/aider 等の resume 未対応ツールは
「plan→exec の引き継ぎに未対応、`e` を送ってください」という誤解のない文言に切り替え）。

新キルスイッチ `DEVRELAY_GEMINI_SESSION_ID`（既定 `1`）。DB スキーマ変更なし。
`submission-guard.ts`/`i18n.ts` を変更したため `pm2 restart devrelay-server` が必要、
gemini を使用する各機体は `u` が必須。

---

### Gemini のワークスペース信頼を DevRelay 側で付与する（exec の yolo が黙って無効化されていた問題の根治） (2026-10-27)

`gemini-user` 機体の障害調査（3 サイクル連続）の最終局面。前サイクルまでで `--approval-mode`
無視・モデルカタログの死んだ ID・CLI の古さ・Node 18/20 混同・probe キャッシュの陳腐化を解消し、
Agent 再起動後の再テストで `gemini CLI が出力なしで終了しました（exit 55）[stderr] Gemini CLI
is not running in a trusted directory.` が発生した。詳細は
[devlog](devlog/2026-10-27_072248_gemini_workspace_trust.md) 参照。

#### 真因
Gemini CLI は**未信頼ディレクトリでは承認モードを問答無用で `default` に落とす**。plan ターンは
exit 55 で即死（今回の症状）、exec ターンは `--approval-mode yolo` を渡しても**黙って降格**され
`run_shell_command` が誰も答えられない確認待ちになる。これは **2026-10-26 サイクル（exec の
yolo 化）が未信頼ディレクトリでは最初から無効化されていた**ことを意味する（あのサイクルの元の症状
「シェル実行権限が付与されていない」と完全に一致）。母艦で当時効いて見えたのは過去の対話起動で
信頼済みだったからに過ぎず、新規プロジェクトディレクトリでは全マシンで同じ穴が開いていた。
DevRelay は Devin には既に同じ手当てをしていた（#345 `--respect-workspace-trust false`）が、
Gemini にだけ無かった。

#### 対応
3 エージェントの gemini spawn env に `GEMINI_CLI_TRUST_WORKSPACE=true`（Gemini 公式が
headless/automated 環境向けに文書化している環境変数）を追加。`--skip-trust` フラグではなく
環境変数を選んだのは、旧 CLI で `Unknown arguments` にならないため（2 サイクル前の
`--approval-mode` 無条件付与事故を繰り返さない）。非対話実行では誰も信頼プロンプトに答えられず
付与しても安全性は下がらないため、今回は意図的な既定変更と判断し、前 2 サイクルと異なり
キルスイッチ `DEVRELAY_GEMINI_TRUST_WORKSPACE`（既定 `1`）を新設した。安全網として
`isWorkspaceTrustError()` に Gemini の拒否文言を追加し、`gemini.workspaceUntrusted`（新規）で
対処手順を案内する。

#### 変更ファイル

| ファイル | 変更内容 |
|---------|---------|
| `agents/{linux,macos,windows}/src/services/ai-runner.ts` | gemini spawn env に `GEMINI_CLI_TRUST_WORKSPACE`、信頼エラー分岐の追加 |
| `agents/{linux,macos,windows}/src/services/cli-failure.ts` | `isWorkspaceTrustError()` に Gemini 文言を追加 |
| `packages/shared/src/i18n.ts` | `gemini.workspaceUntrusted` 追加 |
| `agents/{linux,macos}/tests/cli-failure.test.mjs` | 実機 stderr を fixture にしたテスト3件追加 |

`agents/*` のみの変更のため Gemini 使用機は各機 `u` が必要。`apps/server`・`apps/web` は無変更の
ため `pm2 restart devrelay-server` は不要。DB マイグレーション不要。

### Gemini モデルカタログの死んだ ID 2 件の修正 + 廃止モデル 404 の診断メッセージ化 (2026-10-27)

前サイクル（`--approval-mode` 根治、下記エントリ）反映後 `gemini-user` 機体で再テストしたところ、
警告 1 行つきで CLI 起動まで進んだが、`[API Error: ...]` 形式の二重エスケープ JSON で
`This model models/gemini-2.5-pro is no longer available to new users.` 404 が発生した。
詳細は [devlog](devlog/2026-10-27_063526_gemini_model_catalog_404.md) 参照。

#### 真因
サーバーログで `model resolved: (default)` を確認し、DevRelay は `-m` を渡していない —
旧 CLI 自前の既定モデル `gemini-2.5-pro` が Google 側で廃止されたことが原因で、DevRelay 側の
不具合ではなかった（母艦の新 CLI はサーバー側ルーティングで回避するため無害）。

調査の過程で `AI_MODEL_CATALOG.gemini`（`constants.ts`）の全 6 ID を母艦の実 API で実測したところ、
**本物の DevRelay バグ**を発見した: `gemini-3.1-pro`（カタログ先頭＝最も選ばれやすい「最新
フラッグシップ」表記）と `gemini-2.5-pro` の 2 件が全ユーザー・全マシンで hard 404 だった
（`gemini-3.1-pro` の正しい ID は `gemini-3.1-pro-preview`、pro 系は `-preview` サフィックス必須）。
`constants.ts` 冒頭 JSDoc が自ら警告する「実機未検証で追加するな」の罠の 3 度目
（`gemini-3.1-pro` は #309 で未検証のまま追加された ID）。

#### 対応
カタログを実測結果で差し替え（死んだ 2 件 → `gemini-3.1-pro-preview` 修正 + `gemini-2.5-pro`
削除、新たに有効と確認した `gemini-3.8-flash`/`gemini-3.5-flash-lite` を追加。`gemini-2.5-pro`
削除は codex カタログの「旧 CLI のために残置する」慣習の例外 — サーバー側永久廃止は CLI 更新
でも直らないため）。Phase 2 として `gemini-args.ts` に純粋関数 `detectGeminiModelUnavailable()`
を追加し 3 エージェントの終了ハンドラに 1 分岐追加、廃止モデル 404 を生 JSON でなく
「① CLI 更新 ② `l <モデル>` で今すぐ直す」の診断メッセージ（`gemini.modelUnavailable` 新設）に
変換。Devin 側カタログの `gemini-3.1-pro`（別名前空間、Devin 自身の slug）は変更していない。

#### 変更ファイル

| ファイル | 変更内容 |
|---------|---------|
| `packages/shared/src/constants.ts` | `AI_MODEL_CATALOG.gemini` 差し替え + 実測ログコメント |
| `packages/shared/src/gemini-args.ts` | `detectGeminiModelUnavailable()` 追加 |
| `packages/shared/src/i18n.ts` | `gemini.modelUnavailable` 追加 |
| `packages/shared/tests/gemini-args.test.mjs` | 実 stderr fixture 2 種のテスト追加（3件） |
| `agents/{linux,macos,windows}/src/services/ai-runner.ts` | 404 検出分岐を1つ追加、JSDoc 例示を修正 |

前サイクルと異なり `packages/shared` のカタログ/i18n を `apps/server`・`apps/web` が参照するため
**本サイクルは `pm2 restart devrelay-server` が必要**。`agents/*` 変更分は Gemini 使用機の各機
`u` が必要。DB マイグレーション不要、新規キルスイッチなし。

### Gemini CLI の plan ターンが probe 結果を無視し `--approval-mode` 非対応機で会話不能になる問題の根治 (2026-10-27)

`gemini-user` 機体で「こんにちは」と送っただけで `gemini CLI が出力なしで終了しました（exit 1）`
`[stderr] Unknown arguments: approval-mode, approvalMode` となり、plan ターン（通常のチャット）が
一度も成立しなかった。詳細は [devlog](devlog/2026-10-27_061134_gemini_approval_mode_probe.md) 参照。

#### 真因
2026-10-26 サイクル（exec の yolo 化）で追加した `usePlanMode` 分岐の else 節（plan ターン、または
yolo 系フラグに非対応の場合）が、`probeGeminiCapabilities()` の判定結果を一切見ずに
`--approval-mode auto_edit` をハードコードしていた。`--approval-mode` フラグ自体を持たない旧 CLI
では yargs の `strict()` が `Unknown arguments` で exit 1・stdout 空になる。これは 2026-10-26 サイクル
の退行ではなく、plan ターンの argv はそのサイクルの前後で変わっていない — この機体の Gemini は
DevRelay 導入以来一度も会話が成立していなかった（母艦の Gemini 0.65.0 は全 choices 対応のため無回帰）。

#### 対応
承認モード argv の決定ロジックを `packages/shared/src/gemini-args.ts`（新規）の純粋関数
`parseGeminiCapabilities()` / `buildGeminiApprovalArgs()` に切り出し、3 エージェントの個別
ハードコードを廃止（`capability-rules.ts` と同方針）。**`--approval-mode` 非対応時は plan ターンでも
フラグ無しで起動する**ようになった点が根治の核心。probe 失敗時の「それでも auto_edit を渡す」
楽観フォールバックも廃止（未検証フラグで全滅するより CLI 既定起動が安全）。i18n に
`gemini.approvalModeUnsupported` / `gemini.probeFailed` を追加（既存 `gemini.yoloUnsupported` は維持）。

Phase 2 として #329 の `devinUnknownFlagMatch` と同じ流儀で、`Unknown arguments` を実行時に検出し
フラグを 1 つ外して最大 2 回まで自動リトライする安全網も追加（`geminiDroppedFlags`、
`gemini.unknownFlagRetry` / `gemini.unknownFlagFailed`）。probe の誤判定があってもヘルプ全文の
エラーをユーザーに見せない最後の砦。

新しいキルスイッチは追加していない。既存 `DEVRELAY_GEMINI_YOLO`（既定 `1`）は維持。

#### 変更ファイル

| ファイル | 変更内容 |
|---------|---------|
| `packages/shared/src/gemini-args.ts` | 新規。`parseGeminiCapabilities` / `buildGeminiApprovalArgs` |
| `packages/shared/src/index.ts` | 上記の named export 追加 |
| `packages/shared/src/i18n.ts` | `gemini.approvalModeUnsupported` / `gemini.probeFailed` / `gemini.unknownFlagRetry` / `gemini.unknownFlagFailed` 追加 |
| `packages/shared/tests/gemini-args.test.mjs` | 新規14テスト（決定表 + droppedFlags） |
| `agents/{linux,macos,windows}/src/services/ai-runner.ts` | probe 委譲 + gemini 分岐差し替え + Phase 2 リトライ |

`apps/server`・`apps/web` のランタイムコードは無変更のため `pm2 restart devrelay-server` は不要。
Gemini 使用機は各機 `u` 必須。DB マイグレーション不要。

### `chatgpt-user` 障害の根治: AI CLI 検出が絶対パスを捨てて spawn ENOENT になる問題 (2026-10-27)

OS ユーザー `chatgpt-user` に codex を導入後、チャットで `Error: spawn codex ENOENT`。
`u` / `u force` も「最新です」で何も起きなかった。前日（2026-10-26）に直した同名の
ENOENT 障害（真因＝nvm 環境喪失）とは別の真因であることを実機診断で確定した。詳細は
[devlog](devlog/2026-10-27_003811_chatgpt_user_spawn_enoent.md) 参照。

#### 真因
インストーラ実行時点で `~/.local/bin` が未作成だと systemd unit の PATH に含まれず、
後から導入した CLI を検出できても spawn できない。さらに `ai-tool-probe.ts` の `probe()`
が実在判定で**見つけた絶対パスを捨てて boolean しか返していなかった**ため、
フォールバック候補（`~/.local/bin` 等）で見つかった場合でも `config.yaml` には
素のコマンド名（例 `command: codex`）が保存され、サービス起動時の限定された PATH では
解決できず ENOENT になっていた。既存エントリは再起動のたびにスキップされるため
（「ユーザー設定を尊重」のため）、何度 Agent を再起動しても自然には直らない罠だった。

#### 対応
- `ai-tool-probe.ts` を拡張し、見つかった絶対パスをキャッシュ経由で取得できる
  `resolveAiToolFallbackPath()` を新設（`isAiToolPresent()` は完全後方互換）
- `ai-tool-presence.ts` に純関数 `decideAiToolPathSelfHeal()` を追加。「パスでない」
  ×「PATH 解決不能」×「フォールバックに実在」の3条件を満たす時だけ既存エントリを
  絶対パスへ自己修復する（ユーザー明示の絶対パスは一切触らない）
- `config.ts` の `detectAndUpdateAiTools()` が新規検出・既存エントリ自己修復の両方で
  上記ロジックを使うように変更
- `service-path-rules.ts` の `buildServicePath()` から `~/.local/bin` の存在確認分岐を
  廃止し無条件で PATH に含める（インストール順序依存の罠そのものを解消）
- `install-agent.sh` / `install-agent.ps1` が新規 `config.yaml` 生成時に解決済みの
  絶対パスを書き込むよう変更
- `ai-runner.ts`（3 OS）の `proc.on('error')` で `ENOENT` を検知し `ai.cliNotFound`
  を出す（従来は生エラーがそのまま出ていた）
- `connection.ts`（linux/macos）で fail-open 発動時にプロセス寿命中 1 回だけ警告ログ
- `ai.cliNotFound` の文面を訂正（「`u` で再検出されます」は誤りと実証されたため、
  実際に効く手段 `a` での切替・WebUI 再起動ボタンに変更）

#### 見送った項目（ユーザー判断）
`u force` を「最新でも再起動する」に変更することは却下。`upToDate` 応答への案内文
追加も見送り（`apps/server` 変更が必要になり `pm2 restart` を要するため）。

#### 変更ファイル

| ファイル | 変更内容 |
|---------|---------|
| `agents/{linux,macos}/src/services/ai-tool-probe.ts` | `resolveAiToolFallbackPath()` 新設 |
| `agents/{linux,macos}/src/services/ai-tool-presence.ts` | `decideAiToolPathSelfHeal()` 新設 |
| `agents/{linux,macos}/src/services/config.ts` | `detectAndUpdateAiTools()` が絶対パスを保存・自己修復 |
| `agents/linux/src/services/service-path-rules.ts` | `hasLocalBin` 分岐廃止、`setup.ts` の存在確認コード削除 |
| `agents/{linux,macos,windows}/src/services/ai-runner.ts` | `proc.on('error')` の ENOENT 検知 |
| `agents/{linux,macos}/src/services/connection.ts` | fail-open の 1 回警告 |
| `packages/shared/src/i18n.ts` | `ai.cliNotFound` 文面訂正 |
| `scripts/install-agent.sh` / `install-agent.ps1` | 絶対パス書き込み |

`apps/server`・`apps/web` は 0 行変更のため `pm2 restart devrelay-server` は不要。
各機 `u` 必須（新 commit で初めて実際に更新・再起動される）。DB マイグレーション不要。

### Gemini CLI の exec モードでシェル実行が機能しない問題の根治 (2026-10-26)

実機で Gemini CLI に切替え「"こんにちは、けいすけさん" と話す MP3 を作って」→ `e`（exec）を
送信したところ、Gemini は「現在の Gemini CLI 実行環境ではシェル実行権限が付与されていない」と
応答し、`edge-tts` を実行せずスクリプトだけ置いて終了した（MP3 は生成されなかった）。詳細は
[devlog](devlog/2026-10-26_233258_gemini_exec_shell.md) 参照。

#### 真因
`agents/{linux,macos,windows}/src/services/ai-runner.ts` の gemini 分岐が
`options.usePlanMode` を一切見ずに `--approval-mode auto_edit` をハードコードしていた。
`auto_edit` は編集系ツールのみ自動承認し `run_shell_command` は確認プロンプトを要求するため、
TTY 無しの非対話起動では誰も答えられず黒塗りで失敗していた（plan/exec で argv が完全に同一
という既知の穴。`doc/devin_gate_investigation.md:82`、`rules/project.md:2360,2426` に記録済み）。

#### 対応
Codex の `sandbox_mode` 分岐（唯一 plan/exec で argv を変えている既存パターン）に倣い、
`usePlanMode === false`（exec ターン）のときだけ `--approval-mode yolo`（非対応の旧 CLI は
`--yolo` へフォールバック）を渡すように変更。plan ターンは `auto_edit` のまま据え置き
（`--approval-mode plan` は Gemini 自身のプランモード用システムプロンプトを注入し Agreement v6
の出力書式に影響しうるため、別軸としてスコープ外）。`probeGeminiCapabilities()` を拡張し
`gemini --help` から `--approval-mode`（yolo choice 含む）/`--yolo` 対応を判定、非対応時は
プロセス寿命中 1 回だけ警告（#325 静かなフォールバック禁止）。キルスイッチ
`DEVRELAY_GEMINI_YOLO`（既定 `1`）で従来挙動（常に `auto_edit`）に戻せる。

#### 変更ファイル

| ファイル | 変更内容 |
|---------|---------|
| `agents/linux/src/services/ai-runner.ts` | gemini 分岐: `usePlanMode` で `--approval-mode yolo`/`auto_edit` を分岐、`probeGeminiCapabilities()` 拡張 |
| `agents/macos/src/services/ai-runner.ts` | 同上（linux と同一コードの複製） |
| `agents/windows/src/services/ai-runner.ts` | 同上 |
| `packages/shared/src/i18n.ts` | `gemini.yoloUnsupported` 追加 |

#### 今回やらないこと
plan ターンの機構的 readonly 化（`--approval-mode plan`）。`ENFORCED_READONLY_AI_TOOLS`
（`claude`/`codex`）に gemini を加えないこと（テストで回帰ガード済み）は変更していない。

### 未コミットファイル import 事故の機械的検知ガード追加 + 他2サイクルのコミット整理 (2026-10-26)

直前の codex 修正サイクル（`fd95657`）で、未コミットファイルを import したままコミットし
Agent が起動不能になる障害を起こした。外部対応で被害は復旧済みだったが、原因そのもの
（壊れたコミットを作ってしまうこと自体）は未解決だったため、新設
`apps/server/tests/tracked-imports.test.mjs` で機械的に検知するガードを追加した。詳細は
[devlog](devlog/2026-10-26_230702_tracked_imports_guard.md) 参照。

#### 判定ルール
「追跡済み or stage 済み」の importer が import する相対パスの実体は、それ自身も
「追跡済み or stage 済み」でなければならない。`git ls-files` ∪
`git diff --cached --name-only` の集合で判定することで、`git add` し忘れた瞬間（commit する前）
に落ちる。HEAD だけを見るチェックでは手遅れになるため、この集合を使う。

#### 併せて実施
6パッケージ全ての `package.json` の `"test"` スクリプトを node v20 の glob 非展開バグ対応で
`node --test tests/` に修正（`pnpm test` が全滅していた）。

#### 他2サイクルのコミット整理
ユーザー指示により、作業ツリーに混在していた他2サイクルの未コミット WIP（いずれも
archive_worklog 記録済み・検証済み）も再検証の上サイクルごとに分離してコミットした:
x220 crontab/service-path サイクル（`setup.ts` の systemd unit PATH 未設定を修正）、
TruckBoard 誤表示根治サイクル（会話履歴の依頼元プロジェクト名誤表示を根治）。

#### 検証結果
shared104/104・server1380/1380（新規9）・linux1159/1159・macos721/722+既知flake1件・
windows149/149・web924/924、全て `pnpm test` 経由で green。

### codex が `spawn codex ENOENT` で起動しない問題の根治 (2026-10-26)

チャットで AI を codex に切替えて送信すると `Error: spawn codex ENOENT`。ユーザーの初期仮説
「認証切れ」は誤りで、実測で2つの真因を確定した。詳細は
[devlog](devlog/2026-10-26_222803_codex_spawn_enoent.md) 参照。

#### 真因A: `u` 自己更新の nohup 再起動が裸の `node` を使っていた
crontab が渡していた nvm node（v20.20.0）を失い `/usr/bin/node`（v18.19.1）で再起動される。
nvm グローバルに入れた codex 等の CLI はその node 専用 bin にしか無いため見えなくなる。

#### 真因B: 更新スクリプトの PATH 補完先が固定値で、この機体には存在しない
`~/.devrelay/node/bin`（Windows ポータブル node 想定）がこの機体に無く、かつ非冪等で `u` 毎に
無効パスが重複していた（実測5個、2026-10-18 の crontab `;;` 増殖事故と同型）。

#### 対応
Phase 0: `~/.devrelay/config.yaml` の codex を絶対パス化して即時復旧（`codex exec` で認証生存も確認）。
Phase 1: 新設 `node-bin-path.ts`（純関数・外部 import ゼロ）の `prependBinDir()` で
`dirname(process.execPath)` を PATH へ冪等前置。`index.ts` 起動時・`connection.ts` の `u` 再起動
（nohup を `process.execPath` の絶対パスに）に配線、`ai-tool-presence.ts` の
`aiToolFallbackCandidates()` に `execDir` 候補を追加（後方互換）。

#### 影響範囲
`agents/linux` + `agents/macos`（windows 対象外）。`apps/server` / `apps/web` /
`packages/shared` / Prisma は無変更。linux1149/1149・macos711件中710pass（既知flake1件、
今回変更と無関係な node:test ランナーの IPC flake）green。pm2 restart 不要・各機 `u` 必須・
DB マイグレーション不要・キルスイッチなし。

### チャット画面の Markdown 表示強化（テーブル対応、斜体は意図的に非対応） (2026-10-25)

WebUI のチャット画面で AI 応答本文を描画していた `ChatPage.tsx` の `renderContent()` は
コードブロック・インラインコード・`**bold**` の 3 つしか対応しておらず、`|` 区切りのテーブル・
見出し・箇条書き・引用・水平線・リンク・取り消し線が崩れて表示されていた（ユーザー起票）。

#### 方針: 外部 Markdown ライブラリは入れない
`react-markdown` 等を導入すると (1) #309→#310 の白画面事故（`packages/shared` を Vite から使う
だけで CJS 混入）の再発リスクが増える、(2) サーバーが AI 本文の先頭に `📊 Rate Limit: …` 行を
連結してから配信するため（`agent-manager.ts`）、GFM 標準パーサでは「段落直後に空行なしで続く
テーブル」を認識できず実配信形で表が出ない事故になる。既存の `knowledge-answer-rules.ts`
（純関数トークナイザ）+ `AnswerMarkdown.tsx`（薄い React レンダラ）の2層構成を踏襲し、
`apps/web` 内だけで完結する自前実装にした。

**斜体（`*text*`/`_text_`）は意図的に非対応**（ユーザー承認の最終決定）。`*.ts`/`agents/*` の
ような glob や `foo_bar_baz` のようなスネークケース識別子を誤って装飾する事故がほぼすべて
斜体の誤爆に由来するため、実装自体をしない方針にした。

#### 変更内容
- `apps/web/src/lib/markdown-rules.ts`（新規）: 外部 import ゼロの純関数 `tokenizeMarkdown()` /
  `tokenizeInline()`。テーブルは「ヘッダ行＋区切り行」が揃ったときのみ認識（誤検知防止）。
  リストは記号直後に空白必須（行頭 glob を誤認しない）。`---` は常に水平線（setext 見出しは
  実装しない）。連続する paragraph 行は結合せず1行1ブロックのまま。
- `apps/web/src/components/MarkdownBody.tsx`（新規）: トークンを React 要素に変換する薄い
  レンダラ。`dangerouslySetInnerHTML` は一切使わない。テーブルは横スクロール対応、CSS 変数で
  ライト/ダーク両対応。
- `ChatPage.tsx`: 旧 `renderContent()` を削除し `MarkdownBody` に差し替え。
- `components/lite/LiteMessageList.tsx`: AI バブルのみ `MarkdownBody` を適用（user バブルは
  自分の入力を勝手に装飾しないよう素テキストのまま）。

#### 実装中に見つけたバグ2件（テストで検出・修正済み）
- `tokenizeInline()` が再帰（link/bold/strike の中身を自身で再解析）する一方、モジュール共有の
  `RegExp` を `lastIndex` 手動管理で反復していたため、再帰呼び出しが親フレームの状態を破壊して
  無限ループ→ OOM。`String.prototype.matchAll()`（呼び出しごとに正規表現を複製する spec 仕様）
  に切り替えて根治。
- リンク href の正規表現が `[^)\s]+` だったため、`https://.../Foo_(bar)` のような1段括弧入り
  URL で href が途中の `)` で切れるバグ。「`(`/`)`/空白以外の文字、または1段までの `(...)` を
  1単位とする繰り返し」に変更して修正。

#### 対象外
`apps/server`・`agents/*`・`packages/shared`・`schema.prisma` は 0 行変更。DB マイグレーション
不要。各機 `u` 不要。新規 npm 依存なし。キルスイッチなし（表示のみの変更で、問題時は revert が
最短との判断）。`ChatPage.tsx` の `renderMarkdown()`/`renderInline()`（DocPanel の Issues/Plan
タブ専用、別経路）・`components/knowledge/*`（引用番号 `[n]` クリック要件があり別サイクル判断）
は本サイクルでは変更しない。

#### 検証
`cd apps/web && node --test tests/`: 924/924 green（新規36含む）。`pnpm build`（apps/web 単体・
モノレポ全体 `pnpm -r build` 6 workspace とも）green。`grep -c 'require(' apps/web/dist/assets/index-*.js`
= 0（#310 の教訓、CJS 混入なし確認済み）。pm2 restart 不要（`apps/server` 無変更）。

### `u` の busy 判定の自家中毒修正と `u force` 一発化 (2026-10-24)

WebUI から `u` を送っても自動更新が永久に保留され続ける不具合を根治した。合わせて、保留理由の
誤表示・Agent 再接続時の台帳掃除漏れ・`u force` が実質機能しない問題も併せて修正した。

#### 真因: 観測対象と観測記録の混在（自家中毒）
2026-10-18 の WebUI コマンド永続化（`web.ts`）により、`u` コマンド自体が `executeCommand()` の前に
`Message`（`role='user'`）として保存されるようになった。直後の busy 判定（`isMachineBusyWithReason()`）は
「直近10分に active セッションへの `Message` があるか」を **role を問わず** 見ていたため、`u` が
**自分自身の入力行を踏んで** busy と誤判定し続けていた。hold 応答も `role='system'` で保存されるため
10分窓が毎回リセットされ、WebUI からの `u` が永久に通らなかった。

#### 修正内容
- **自家中毒の根治**: recent activity の判定を `role='ai'` の Message のみに限定（新設の純関数
  `buildRecentAiActivityWhere()`）。`RECENT_ACTIVITY_MS`（10分）の値は変更していない。AI プロンプト
  送信〜出力前の窓は既存の実行中ターン台帳（`inFlightTurns`、サイクル3.1）が経路を問わず捕捉するため、
  判定力は落ちない。
- **busy 構造化**: `BusyState { kind, count }` を新設し、数えていない理由（session-running /
  recent-ai-output）の `count` を `null` に。従来 `extractBusyCount()` が数字を含まない理由を一律
  「1」に丸めて表示していた誤誘導を解消（**削除**）。ja/en に理由別の文言キー
  （`update.deferredBusyTurn` / `...SessionRunning` / `...RecentAi`）を追加。
- **session running 判定の鮮度ベース化**: `isSessionRunning()`（tracker の有無のみ）をやめ、
  `getProgressTrackerAgeMs()` + 既存の `RUNNING_FRESHNESS_MS`（10分、`thread-activity.ts`）で判定。
  `finalizeProgress()` の配信失敗等で tracker が回収漏れしても、最長 10 分で自己回復する
  （2026-10-18 の会話履歴レール根治と同じ考え方を自動更新の busy 判定にも適用）。
- **台帳の掃除漏れ**: `handleAgentConnect()`（接続登録直後）でも `inFlightTurns.clearMachine()` を
  呼ぶようにした。「旧 close → 新 connect」「新 connect → 旧 close（stale 早期 return）」のどちらの
  順序でも必ず通る点のため、`handleAgentDisconnect()` 側だけでは塞げなかった穴を塞いだ
  （既存の disconnect 側呼び出しとの二重実行は無害）。
- **`u force` 一発化**: 新設の `decideUpdateFlow()` により、`force` 指定時はバージョン確認後
  `pendingUpdate` の 2 段階確認を待たずそのまま更新/再ビルドを実行する（最新ならそのまま終了）。
  素の `u`（force 無し）の 2 段階確認フローは不変。
- **観測性**: 手動 `u`（`command-handler.ts`）・`POST /api/machines/:id/restart`（`routes/api.ts`）が
  busy で hold した際に理由を 1 行ログ出力するようにした。

#### 対象外
`RECENT_ACTIVITY_MS`（10分）・`inFlightTurns` の TTL（6時間）の値、Discord/Telegram のコマンド
永続化。DB マイグレーションなし（スキーマ変更ゼロ）。既存キルスイッチ（`DEVRELAY_UPDATE_BUSY_GUARD`）
をそのまま流用し、新設キルスイッチは無し。`agents/*` は 0 行変更のため各機 `u` 不要。

#### 検証
server1371/1371（新規28）・shared104/104・web888/888（0行変更）green。6 workspace build green。
Agent 側変更ゼロ（`u` 不要）。pm2 restart 要（未実施）。commit/push 済み（main 直接）。

### インストーラのサーバー配布PAT取得が IIS 経由で 415 になる不具合の修正 (2026-10-24)

社内サーバーが IIS（ARR）配下のサブパスで稼働する構成で、前サイクル（読取PATのサーバー配布）の
`POST /api/agent/repo-auth` 呼び出しが **415（`FST_ERR_CTP_INVALID_MEDIA_TYPE`）** になり、
インストーラが PAT を自動取得できずに手入力プロンプトへ無言で落ちる不具合を修正した。

#### 真因
`install-agent.ps1`/`.sh` が Content-Type なし・ボディなしで POST していたが、IIS(ARR) 経由では
ボディ framing ヘッダ（`Content-Length`/`Transfer-Encoding`）が付与される。Fastify の
`handleRequest.js` はこれを「Content-Type 未指定だがボディはある」と判定し、一致するパーサーが
無いため 415 を返す（実測確認済み: Content-Type なし→415 / `-ContentType application/json
-Body '{}'`→200）。失敗が `catch { return }`（ps1）/`curl -s -f ... || return 0`（sh）で
完全に無言のため、原因調査が不可能だった。

#### クライアント修正
- `install-agent.ps1` の `Get-ServerRepoAuth`: `Invoke-RestMethod` に `-ContentType
  'application/json' -Body '{}'` を追加。失敗時は**ステータスコードだけ**（`$_.Exception.Response.StatusCode`）
  を 1 行表示するようにし、無言フォールバックを廃止（応答本文・例外メッセージ全文は表示しない）
- `install-agent.sh` の `fetch_server_repo_auth`: `curl` に `-H 'Content-Type: application/json'
  -d '{}'` を追加。`-w '%{http_code}'` でステータスコードを取得し、200 以外は**コードだけ** 1 行表示
- 両スクリプトとも、200 だが `authHeader` が空（`DEVRELAY_AGENT_REPO_TOKEN` 未設定/無効）の場合も
  別文言で 1 行表示するようにした
- PAT を含みうる生レスポンスは一時ファイルに書かず、シェル変数のみで処理（sh 版）

#### サーバー側の保険
新規 `apps/server/src/routes/repo-auth-content-type.ts`（`applyRepoAuthContentTypeParser()`）を
`agentRepoAuthRoutes` の先頭で呼び、`/api/agent/repo-auth` の**プラグインスコープに限り**
content-type parser を「何でも受けてボディを捨てる」1 本に置き換えた。`agentRepoAuthRoutes` は
`fastify-plugin` でラップしていない素の関数として `app.register()` されているため、Fastify が
このスコープ専用の ContentTypeParser 複製を持つ（`pluginOverride.js`）ことを利用し、他ルートの
JSON パースには一切影響しない（既存の `src/mcp/oauth.ts` の `addContentTypeParser` 併存とは無関係）。

#### ドキュメント
`doc/company-repo-sync.md` に §9.7「IIS 等リバースプロキシのサブパス配下で動かす場合の注意」を
追加（`X-Forwarded-Proto: https` の転送必須・本不具合の説明・`DEVRELAY_AGENT_REPO_URL` と Agent
origin の文字列完全一致・PAT を表示しない切り分けコマンド例）。

#### 検証
新規 `apps/server/tests/repo-auth-content-type.test.mjs`（実 Fastify + `app.inject()`）で
Content-Type なし/chunked/json空ボディ/text-plain 等が 415/400 にならないこと、かつ**別スコープの
JSON ルートは従来どおり 415 のままであること**（スコープ漏れの回帰防止）を確認。既存
`agent-repo-auth-wiring.test.mjs`/`install-agent-repo-auth-guard.test.mjs` に静的ガードを追加
（`removeAllContentTypeParsers` を呼ぶのは本ファイルだけ、インストーラが Content-Type/ボディ付きで
送っている、失敗時メッセージが応答本文を含まない 等）。テスト 1343/1343 green（新規 19）、
6 workspace build green、`agents/*`・`apps/web`・`packages/shared`・Prisma は 0 行変更
（各機 `u` 不要・DB マイグレーション不要）。`u`（WS 経路）・`u force` の UX は対象外（後者は
次サイクル候補として devlog に記録）。

### 読取PATのサーバー配布（会社 private リポジトリ用） (2026-10-24)

前サイクル（会社 private リポジトリ clone 対応、`fa62645`）は PAT をサーバー・DB・WS に
一切送らない「手入力専用」設計だった。本サイクルで**サーバー env（`.env`）に限って**この方針を
覆し、管理者が `apps/server/.env` に 1 か所設定するだけで認証済み Agent に自動配布する方式を
追加した（手入力運用は従来どおりフォールバックとして併存）。設計判断の詳細は
[rules/project.md](../rules/project.md) の「読取PATのサーバー配布」節、運用手順は
[doc/company-repo-sync.md](company-repo-sync.md) §9 を参照。

#### 配布経路（2つ、どちらもマシントークン認証必須・HTTPS/WSS 限定）
1. **インストール時（HTTP）**: 新規 `POST /api/agent/repo-auth`（`Authorization: Bearer <machine
   token>`）。インストーラー（`install-agent.sh`/`.ps1`）が手入力 PAT 未指定のときだけ叩く。
2. **`u`（自己更新）実行前（WS、ローテーション反映）**: 新規 WS 往復
   `agent:repo:auth:request` → `server:repo:auth`（`requestId` 相関、5秒タイムアウト）。
   Agent 側 `refreshRepoAuthFromServer()` が `handleVersionCheck()`/`handleAgentUpdate()` の
   冒頭で呼ぶ。**origin が public 既定 URL の機体は一度も問い合わせない**
   （`shouldRequestServerRepoAuth()` の判定。個人 devrelay.io を含む既存の全環境は無変更）。

サーバーは生 PAT ではなく `Authorization: Basic <base64>` 形式のヘッダ値を返す
（`resolveAgentRepoAuthFromEnv()`。クライアント側は base64 化を再実装しなくてよい）。

#### サーバー
- `apps/server/.env` に `DEVRELAY_AGENT_REPO_TOKEN`（`DEVRELAY_AGENT_REPO_URL` とセットのときのみ
  有効）。印字可能 ASCII・20〜255文字以外は自動で無視（値はログに出さず警告のみ、CRLF
  インジェクション対策）。DB には一切保存しない
- 新規 `apps/server/src/routes/agent-repo-auth-api.ts`: `authenticateByMachineTokenFull()` で
  認証、転送路（HTTPS/loopback）チェック、machineId 単位のレート制限（1分10回）
- `apps/server/src/services/agent-repo-rules.ts` に `resolveAgentRepoToken`/`buildRepoAuthHeader`/
  `resolveAgentRepoAuth`/`resolveAgentRepoAuthFromEnv`/`isAgentRepoTokenConfigured`/
  `decideRepoAuthRateLimit` を追加（`DEVRELAY_AGENT_REPO_TOKEN` を `process.env` から直接読むのは
  本ファイルのみに集約。静的ガードテストで固定）
- `apps/server/src/services/agent-manager.ts`: WS `case 'agent:repo:auth:request'` を追加
  （origin が配布対象の `repoUrl` と一致しない場合は配布しない）
- `GET /api/machines/:id/token` のレスポンスに `agentRepoTokenConfigured`（真偽値のみ、PAT の値は
  含まない）を追加。WebUI の案内文言出し分けに使う

#### WebUI
- `apps/web/src/lib/install-command-rules.ts` に `resolvePatHint()` を追加（`'none'|'manual'|
  'server'`）。**`buildInstallCommand()` 自体は無変更**（既存 11 件の非退行テストがそのまま通る＝
  インストール一行コマンドの文字列は不変）
- `MachinesPage.tsx`: PAT 案内行をサーバー配布時は「手入力不要（インストール時に自動取得）」に
  出し分け

#### Agent（`agents/linux` / `agents/macos`、両方に実装）
- `services/repo-auth-rules.ts`（両 OS で byte-for-byte 同一を維持）に純関数4つを追加:
  `readExtraHeaderFromGitConfig`/`upsertExtraHeaderInGitConfig`（`.git/config` の読み書き、
  `git config` を spawn しないため PAT が argv に出る経路が無い）・`isSecureServerUrl`・
  `shouldRequestServerRepoAuth`。`buildRepoAuthFailureMessage()` に第2引数
  `{ serverDistributed? }` を追加（サーバー配布機体は「管理者に `.env` 更新を依頼」、手入力機体は
  従来どおり `--repo-auth-only` の案内。省略時は従来どおり後方互換）
- `connection.ts`: 新規 `refreshRepoAuthFromServer()`（要求ドリブン・5秒タイムアウト・
  サーバー無応答時はローカル設定を一切変更しない）を `handleVersionCheck()`/`handleAgentUpdate()`
  の冒頭に配線。書き込みは既存 `writeFileAtomic()` 経由、書き込み後に権限再適用
  （POSIX: `chmod 600` / Windows: `icacls`、`writeFileAtomic` の rename で ACL 継承が緩くなるため）
- **macOS の `u` を本サイクルで Linux（`fa62645`）相当に揃えた**（人間判断、追加要件）:
  `git fetch`/`git reset` を `runAndLogChecked` + exit code 判定に変更（失敗時は
  `update.log` に記録して中止・既存 Agent 維持）、`handleAgentUpdate()` に spawn 前の
  `git ls-remote` pre-flight 認証チェックを追加。従来の既知の制約（「PAT 失効時に静かに古い
  コードで restart する」）を解消

#### インストーラ（`scripts/install-agent.sh` / `install-agent.ps1`）
- 新規 `fetch_server_repo_auth()`/`Get-ServerRepoAuth`: サーバーから PAT を取得（HTTPS 以外・
  トークン未指定では無言でスキップ。失敗時は応答本文を一切表示しない）
- `write_repo_auth()`/`Write-RepoAuth`（PAT→ヘッダ変換）と、ヘッダ値を直接受け取る
  `write_repo_auth_header()`/`Write-RepoAuthHeader`（サーバー配布用）に分離
- `--repo-auth-only` 経路・Step2（明示 `--repo` 時）ともに「手入力 PAT が無ければサーバーに
  問い合わせ→取得できなければ従来の対話入力」の順で後方互換を維持
- `--repo-auth-only` は `--token`/`$env:DEVRELAY_TOKEN` 未指定でも既存 `config.yaml` の
  `token`/`serverUrl` を読んで問い合わせる（PAT を知らない社員でも実行できる）

#### テスト
新規/拡張: `apps/server/tests/agent-repo-rules.test.mjs`（+25）・
`agent-repo-auth-wiring.test.mjs`（新規10）・`install-agent-repo-auth-guard.test.mjs`（新規14）・
`agents/{linux,macos}/tests/repo-auth-rules.test.mjs`（各+19）・
`agents/{linux,macos}/tests/repo-auth-wiring.test.mjs`（linux新規6・macos新規8）・
`apps/web/tests/install-command-rules.test.mjs`（+4）。
shared104/104・server1324/1324・web888/888・linux1124/1124・macos686+1skip/687 green（6
workspace `pnpm build` 全て green）。既存テストは1行も変更していない（非退行の既存アサーションは
すべてそのまま通過）。DB マイグレーション不要。新規キルスイッチなし（`DEVRELAY_AGENT_REPO_TOKEN`
未設定が実質キルスイッチ、前サイクル `DEVRELAY_AGENT_REPO_URL` と同じ流儀）。

#### 対象外（次サイクル候補）
PAT の DB 管理・WebUI からの設定画面、ユーザー/組織単位の PAT 出し分け、`agents/windows`
（Electron GUI）、`scripts/uninstall-agent.ps1` の `extraHeader` 消去（前サイクルからの既知の穴、
未着手）。

### Agent インストールの clone 先切替（会社 private リポジトリ対応） (2026-10-23)

社内展開のため、本流（個人 GitHub `murata1215/devrelay`、public）は変えず、Agent のインストール・
自己更新（`u`）だけを会社 private リポジトリから行えるようにした。インストーラ本体の配信路
（`raw.githubusercontent.com/murata1215/devrelay/...`）自体は変更していない。認証は Fine-grained
PAT（対象リポジトリのみ・`Contents: Read` のみ）。詳細手順は
[doc/company-repo-sync.md](company-repo-sync.md)、devlog は
[2026-10-23_135146.md](devlog/2026-10-23_135146.md) 参照。

#### PAT 保存方式
`git config --local` の URL スコープ `http.<repoUrl>.extraHeader`（`.git/config` に base64 の
Basic 認証ヘッダを保存）を採用。credential helper を一度も経由しないため GCM/keyring 等の対話
プロンプトが起動する余地がなく、開発者本人の `github.com` 全体の資格情報に一切干渉しない。
PAT は URL にも argv にも乗せない（clone 時だけ `GIT_CONFIG_COUNT`/`KEY_0`/`VALUE_0` の env 経由で
一時注入し、永続化は `.git/config` へのファイル追記 + `chmod 600`/`icacls` で行う）。

#### インストーラ（`scripts/install-agent.sh` / `install-agent.ps1`）
- `--repo <URL>` / `$env:DEVRELAY_REPO_URL`: clone 先を変更（未指定時は従来の public URL と
  1 バイト同一、後方互換）
- `--repo-auth-only` / `$env:DEVRELAY_REPO_AUTH_ONLY="1"`: Node/pnpm チェック・ビルド・サービス
  登録・DevRelay トークン検証を一切行わず、既存インストールの PAT だけを差し替える軽量経路
  （`reconcile_remote` で origin 張替え → PAT 書き込み → `git ls-remote` で検証）
- PAT は `DEVRELAY_REPO_TOKEN`/`$env:DEVRELAY_REPO_TOKEN` または対話入力（sh: `read -rs`、
  ps1: `Read-Host -AsSecureString`）。画面・ログ・`install-build.log` には出さない
- 既存機で `--repo` を渡しても古い `origin` から `pull` し続ける穴（`.git` の有無だけで
  「流用」判定していた従来ロジック）を `reconcile_remote()` で根治
- 全 git 呼び出しに `GIT_TERMINAL_PROMPT=0`（ps1 は `GCM_INTERACTIVE=never` も）を設定し、
  PAT 失効時に認証プロンプトでハングする事故を構造的に防止

#### Agent 側（`agents/linux` / `agents/macos` の `connection.ts`）
- 新規 `services/repo-auth-rules.ts`（両 OS に複製、外部 import ゼロ）: `buildExtraHeaderConfigKey`・
  `classifyGitRemoteFailure`（auth/network/other 判定）・`buildRepoAuthFailureMessage`・
  `redactSecrets`・`GIT_NONINTERACTIVE_ENV`
- `getExecEnv()`（両 OS）に非対話化 env（`GIT_TERMINAL_PROMPT=0`/`GCM_INTERACTIVE=never`/
  `GIT_ASKPASS=/bin/true`）を追加。呼び出し元は `handleVersionCheck`・`u` の更新スクリプト
  spawn・`commandExists`・`getScaffoldEnv` の 4 箇所のみで、AI CLI（claude/gemini/devin 等）の
  spawn はここを経由しないため、プロジェクトリポジトリでの git 操作には影響しない
- **Linux のみ**: `handleAgentUpdate()` に detached spawn 前の pre-flight 認証チェック
  （`git ls-remote --exit-code origin HEAD`）を追加。認証失敗を検知した場合はスクリプトを
  spawn せず、チャットへ「PAT の期限切れ・権限不足の可能性」を返して既存 Agent を維持する
- **Linux のみ**: bash 分岐の `git fetch`/`git reset` の exit code チェックを追加（Windows 分岐は
  `#356 B4` で既に対応済み）。従来は `runAndLog`（exit code 未チェック）だったため、PAT 失効で
  fetch/reset が失敗したまま古い dist で restart し、サーバーには `update.completed` が返ってしまう
  「静かな失敗」の穴があった。失敗時は中止し既存 Agent を維持する
- **macOS は本サイクルでは `getExecEnv()` への env 注入のみ対応**（fetch/reset exit code チェックと
  pre-flight チェックは対象外。PAT 失効時に静かに古いコードで restart してしまう既知の制約として
  `doc/company-repo-sync.md` に明記）

#### サーバー + WebUI
- 新規 `services/agent-repo-rules.ts`: `resolveAgentRepoUrl()` が `DEVRELAY_AGENT_REPO_URL`
  （環境変数）を検証・正規化。`https://` 以外・userinfo（PAT 埋め込み URL）を含む値は拒否して
  `null`（PAT がブラウザ・DB に露出する経路を構造的に封じる）
- `GET /api/machines/:id/token` の戻り値に `agentRepoUrl` を追加（既存の `token` フィールドは不変）
- 新規 `apps/web/src/lib/install-command-rules.ts`: `buildInstallCommand()` が OS 別のインストール
  一行コマンドを生成。`repoUrl` 未指定時は従来の `MachinesPage.tsx` のインライン文字列と
  1 バイト同一（テストで固定）
- `MachinesPage.tsx`: 新規/既存マシンの両方のインストールコマンス表示に `agentRepoUrl` を反映。
  `agentRepoUrl` が設定されている場合のみ PAT の渡し方の案内行を表示

#### テスト
新規 `repo-auth-rules.test.mjs`（linux/macos 各 15 件）・`install-command-rules.test.mjs`（web
11 件）・`agent-repo-rules.test.mjs`（server 10 件）。既存 `uninstall-command-rules.test.mjs`・
`update-script.test.mjs`・`update-guard-rules.test.mjs` は無変更で green（影響なしの機械的証明）。
`pnpm build` 全 6 ワークスペース green。テスト server 1273/1273・web 884/884・linux 1099/1099・
macos 657+1skip green（macos の 1 件 flake は `conversation-store-scope.test.mjs` の既知の非同期
タイミング競合で本変更と無関係、単独実行・複数回再実行で再現なしを確認済み）。DB マイグレーション
不要（スキーマ変更なし）。新規キルスイッチなし（`DEVRELAY_AGENT_REPO_URL` 未設定が既定で現行動作
そのもの）。

### FCM プッシュ通知の無音故障の根治 (2026-10-23)

ユーザー報告「Flutter アプリ入れ直し後、iPhone に通知が来なくなった」を調査。真因は
`flutter install --release` による実機への再インストールで iOS の通知許可が `notDetermined` に
リセットされ、新しい FCM トークンが一度もサーバーに登録されなかったこと（DevRelay サーバーの
メンテは無関係）。サーバー側には配信先の無い古いトークンだけが残り、FCM がエラーも出さず受理
するため 110 件超の通知が無音のまま消失していた。詳細は
[devlog](devlog/2026-10-23_fcm_push_silent_failure.md) 参照。

#### Phase A: 無音故障の可視化と削除の安全化
- 新規 `services/fcm-token-rules.ts`（外部 import ゼロの純関数）: トークン正規化・FCM エラー分類・
  削除判定・健全性判定・マスク処理・ポリシー解決
- 新規 `services/fcm-token-store.ts`: トークン永続化 + userId ごとの直列化（read-modify-write の
  競合を実用上解消）、新規 `services/fcm-metrics.ts`: プロセス寿命の送信メトリクス
- `fcm-service.ts` を全面再構成: 配信先 0 件・未初期化での無言 return を廃止し必ずログに残す。
  削除ポリシーを安全化（`invalid-argument` は連続 5 回失敗まで削除しない。全トークンが同一エラーで
  失敗した場合は「全滅ガード」で削除自体を中止し、環境ズレで正しいトークンまで消える事故を防ぐ）
- 同梱修正: ツール承認通知の `projectName` に実はマシン名が渡っていた表示バグ（`agent-manager.ts`）。
  `GET /api/settings` が素の FCM トークン・Web Push 秘密鍵（auth/p256dh）をそのまま返していた漏洩を修正

#### Phase B: 診断・テスト送信 API
- `GET /api/push/fcm/devices`: 登録済み端末一覧（トークンは先頭マスクのみ）+ 健全性サマリ
- `POST /api/push/fcm/test`: 自分の全端末にテスト通知を送り端末ごとの成否を返す（削除は行わない）
- `POST /api/push/fcm/verify`: トークン登録状況の自己診断（Flutter 側の起動時自己復帰に使う想定）
- `DELETE /api/push/fcm/devices/:tokenPrefix`: 死んだ端末の手動削除

#### Phase C: WebUI 設定画面
- 新規 `components/settings/PushDevicesSection.tsx` / `lib/push-device-rules.ts`: 設定画面
  Notification セクションに端末一覧・ヘルスバッジ（正常/連続失敗/1日以上成功なし等）・
  「テスト通知を送る」ボタンを追加

#### 見送り・別途依頼
- Phase D（stale トークンの自動掃除）は本サイクルでは見送り
- Phase E（Flutter 側: subscribe 契機の拡張・起動時自己診断・権限無効時バナー）は
  `doc/flutter-push-api-contract.md` にまとめ、別途依頼

#### キルスイッチ
`DEVRELAY_PUSH_DIAG`（既定1）/ `DEVRELAY_FCM_STRICT_DELETE`（既定0）/ `DEVRELAY_FCM_TEST_API`（既定1）

#### 変更ファイル
`apps/server/src/services/{fcm-service,fcm-token-rules,fcm-token-store,fcm-metrics,agent-manager}.ts`、
`apps/server/src/routes/api.ts`、`apps/server/tests/fcm-token-rules.test.mjs`、
`apps/web/src/{lib/api.ts,lib/push-device-rules.ts,pages/SettingsPage.tsx,components/settings/PushDevicesSection.tsx}`、
`apps/web/tests/push-device-rules.test.mjs`、`apps/web/tsconfig.test.json`、
`doc/flutter-push-api-contract.md`、`CLAUDE.md`

DB マイグレーションなし（`UserSettings` の JSON に optional フィールド追加のみ）。
テスト: server 1263/1263（新規47）・web 873/873（新規19）green。

---

### 会話既読状態のサーバー管理化 + Notification.sessionId 追加 (2026-10-22)

devrelay_flutter（モバイルクライアント）からの実装依頼。WebUI の会話履歴レールの未読判定が
localStorage（`devrelay-conversation-seen`）で行われていたため、端末・ブラウザをまたいで
未読状態が同期しない問題を解消した。詳細は
[devlog](devlog/2026-10-22_conversation_seen_server_managed.md) 参照。

#### 依頼1: スレッド既読状態のサーバー管理
- `Session.lastSeenAiAt`（DATETIME NULL）を追加。既存行は導入直後の偽の全件未読を防ぐため
  現時点の `lastAiAt`（role='ai' の MAX(createdAt)）でバックフィル（11672 行中 10445 行に適用、
  残りは AI 応答が一度も無い行で意図どおり null のまま）
- `GET /api/threads` のレスポンスに `seenAt` を追加。`running`/`lastAiAt` と同じキルスイッチ
  （`DEVRELAY_CONVERSATION_RAIL`）・同じ流儀（OFF 時はキー自体を省略し旧レスポンスと構造的に同一にする）
- `POST /api/sessions/:id/seen` を新設。body 不要、クライアントから既読時刻の値を受け取らず
  サーバー側で「このスレッドの現在の lastAiAt」を 1 クエリ（相関サブクエリ）で読んで書く
  （古い値送信による既読の巻き戻り防止 + 開いている間に届いた応答の自動既読化）。
  他人のセッション／存在しない ID は 404（`POST /api/sessions/:id/switch` と同じ規約）。
  AI 応答が一度も無いスレッドは `lastSeenAiAt` も null のまま（実質 no-op、`null` を返す）
- WebUI 側（`useConversationFeed.ts`）の既読状態を localStorage から上記 API へ移行。
  `conversation-rail-rules.ts` の `readSeenMap`/`serializeSeenMap`/`seedSeenMap`/`pruneSeenMap`/
  `CONVERSATION_SEEN_STORAGE_KEY`/`CONVERSATION_SEEN_MAX` は不要になったため削除、
  `markSeen` は「ポーリング間隔中の楽観的 UI 反映」用に用途を変えて存続。新設
  `resolveEffectiveSeenAt()`（サーバー値とローカル上書きのうち新しい方を採用、巻き戻さない）

#### 依頼2: Notification.sessionId 追加
- `Notification.sessionId`（nullable、FK は張らない。`KnowledgeChunk.sessionId` と同じ規約）を追加
- 通知生成時（`createNotification()`）に対象セッション ID を書くよう2呼び出し元
  （`session-manager.ts` の AI 応答通知、`agent-manager.ts` の承認待ち通知）を修正
- `GET /api/notifications` のレスポンスに `sessionId: string | null` を追加

#### 変更ファイル
`apps/server/prisma/schema.prisma`、`apps/server/src/routes/api.ts`、
`apps/server/src/services/{notification-service,session-manager,agent-manager}.ts`、
`apps/web/src/{lib/api,lib/conversation-rail-rules,hooks/useConversationFeed,pages/ChatPage}.ts(x)`、
テスト `apps/web/tests/conversation-rail-rules.test.mjs`

#### 検証
DB マイグレーション適用済み（`prisma db execute` 直接適用、SQL でカラム存在・バックフィル件数を検証、
`prisma generate` 再生成済み）。server1209/1209・web854/854（新規 markSeen 系 5 件、削除 11 件）green、
6 workspace build green。Agent 側変更ゼロ（`u` 不要）。pm2 restart 要（未実施）。commit/push 未実施。

### x220-158-18-103 Agent 12体オフライン事故: Phase 0復旧＋真因2件の根治 (2026-10-18)

2026-10-18 02:46 のマシン再起動後、Agent 13 体のうち 12 体がオフラインのまま復帰しなかった。
調査の過程で **DevRelay 本体の独立したバグ 2 件**（crontab 書き換え sed の非冪等性、
systemd unit テンプレートの2経路乖離）を発見・根治した。詳細は
[devlog](devlog/2026-10-18_144713_agent_reboot_offline_root_cause.md) 参照。

#### 真因1: `u` 自己更新の crontab 書き換え sed が冪等でなかった
`agents/linux/src/services/connection.ts` の `fix crontab` ステップの sed が
`[^ ]*`（空白以外）でセミコロンまで飲み込み、`u` を実行するたびに crontab 行の
セミコロンが1個増え続けていた。数回の `u` で `;;` のシェル構文エラーになり、
`@reboot` が発火しても何も実行されなくなる。新設 `crontab-fix-rules.ts` で
`[^ ;]*` に修正し、冪等性を node:test で保証（実機の97セミコロン破損行でも検証）。

#### 真因2: systemd unit を書く2経路でテンプレートが乖離していた
`scripts/install-agent.sh` と `agents/linux/src/cli/commands/setup.ts` の
`installUserService()` で生成する systemd unit の内容が異なり、後者は
`Environment=PATH=` を書いていなかった。systemd user service は `.bashrc` を
読まないため、AI ツール検出（`which` 依存）が失敗しうる。新設
`service-path-rules.ts` で両経路の PATH 組み立てを一致させた。

#### 影響範囲
`agents/linux` のみ（`agents/macos` / `agents/windows` は対象外）。
`apps/server` / `apps/web` / `packages/shared` / Prisma は無変更。DB マイグレーション不要。
全機 `u` が必要（commit/push 待ち）。

### testflight ポート採番の衝突根治: 9001-9299 / 9300-9499 レンジ分離 (2026-10-18)

`testflight` コマンドが払い出したポート 9027 が、手動作成済みの Caddy サイト
（`gentei-janken-viewer`、DB に行の無いサービス）と衝突。ユーザーが手動で 9029 に退避したが、
DB の `TestflightService.port` 行は 9027 のまま残り、次の自動採番で別の手動サイト
（`shousuu-ketsu-viewer`、9028）と再衝突する時限爆弾になっていた。

#### 原因
`testflight-manager.ts` の旧 `getNextPort()` は `TestflightService` テーブルの `max(port)+1`
のみを見て採番しており、Caddy 設定（`/etc/caddy/sites.d`）も実 LISTEN 状態も確認していなかった。
手動作成サイトは DB に行が無いため、原理的に衝突し得る設計だった。

#### 実機調査で確定した事実
- 9001-9029: testflight DB 行 27 件 + 手動サイト 2 件（9027・9028）が混在
- 9100-9999: `ss -Hltne` で LISTEN ゼロ、Caddy Admin API 上の設定もゼロ（完全に空き）

#### 設計判断
「DB + Caddy + `ss` を全部見て賢く判定する」方向は採らず、**採番専用レンジを手動プロジェクト用
レンジから分離**する方針にした（実機で 9100-9999 が完全に空いていたため成立）。保険として
`net.createServer().listen(port, '0.0.0.0')` による実 bind 確認のみ最終ゲートに残した。
既存 27 サービス（9001-9029 稼働中）は移設しない。詳細は `rules/project.md` 末尾。

#### 修正内容
- `apps/server/src/services/testflight-manager.ts`: 自動採番レンジを `9300-9499` に変更。
  旧 `getNextPort()` を削除し、純粋関数 `pickTestflightPort()` / `resolvePortRangeStart()` と
  I/O 関数 `probeBindable()` / `allocateTestflightPort()`（export）に分割
- `createTestflightService` / `copyTestflightService` の両方に、DB 行が無いのに Caddy 設定が
  既に存在する名前では作成を中止するガードを追加（手動サイトの上書き防止）
- 新規環境変数 `DEVRELAY_TESTFLIGHT_PORT_START`（既定 `9300`、clamp 9001〜9900）
- `schema.prisma` の `TestflightService.port` コメント更新（マイグレーション不要）
- `testflight help` に「ポート自動採番」節を追加
- DB: `uso8m` 行の port を 9027 → 9029 に修正（`.env`/`CLAUDE.md` は既に 9029 に更新済みの
  ドリフトを解消）

#### 変更ファイル

| ファイル | 変更内容 |
|---------|---------|
| `apps/server/src/services/testflight-manager.ts` | ポートレンジ分離・手動サイト衝突ガード |
| `apps/server/src/services/command-handler.ts` | `testflight help` に採番レンジの説明追加 |
| `apps/server/prisma/schema.prisma` | `port` カラムのコメント更新のみ |
| `apps/server/tests/testflight-port-range.test.mjs` | 新規（9件） |

#### テスト
`apps/server` 1202/1202（新規9）green。副作用なしの実機 smoke: `allocateTestflightPort()` が
9300 を返すことを確認。Agent 側変更ゼロ、DB マイグレーション不要（uso8m 1行の UPDATE のみ）。

### 会話履歴レール: 右レール第3タブ「会話」（直近20スレッド横断・実行中/未確認表示・クリック遷移） (2026-10-18)

ユーザー要望: 右上 `Servers`/`Agents` タブの隣に会話履歴を作りたい。直近20スレッドを羅列し、
未確認=緑✓・実行中=スピナー・確認済み=マークなし（上部プロジェクトタブの状態アイコンと同じ見た目）を
出したい。左スレッドペインは現プロジェクトの全履歴、上部タブは「開いているタブ」の一覧（プロジェクト粒度）
で、「最新を追う」導線がどこにも無かった。

- 右レール `Servers`/`Agents` の隣に第3タブ「会話」を追加（`Sidebar` の drawer/rail 両インスタンスに
  共通表示。`sidebarMode` を3値化し localStorage に永続化）
- データは `GET /api/threads`（既に `projectId` 省略で全プロジェクト横断・`limit` 対応済み）を
  10秒ポーリング（会話タブを開いている間のみ有効化。開いた瞬間に即フェッチするため常時バックグラウンド
  ポーリングを避けつつ「見たときには最新」を実現）
- 実行中判定: `isSessionRunning()`（チャット経路）と `inFlightTurns`（MCP exec/crossquery/teamexec も
  網羅する既存台帳、サイクル3.1）の OR。台帳本体の TTL（6時間、自己更新ガード用）より大幅に短い表示用
  TTL（30分）を別途適用し、UI で延々スピナーが回り続けるのを防止
- 未確認（緑✓）判定: `Session.lastActiveAt` はユーザー送信時のみ更新され AI 応答到着時には更新されない
  ため使えない。サーバーが新たに `role='ai'` の最新 createdAt（`lastAiAt`）を返すよう変更し、これと
  ブラウザの既読時刻（localStorage）を比較。DB スキーマ変更なし（既読状態は localStorage 管理、
  複数端末では同期しない）
- クリック時の遷移: 既存の `//connect` 送信はサーバー側で「プロジェクトの最新 active スレッド」を
  選び直してしまうため、特定スレッドへの遷移ではレースで上書きされる。`handleSelectProject` に
  `skipConnect` オプションを追加して `//connect` をスキップし、`switchChatToThread`
  （`POST /api/sessions/:id/switch`）だけで context 確立を完結させる
- 新規 `thread-activity.ts`（サーバー）・`conversation-rail-rules.ts`（web、既読管理の純関数）・
  `useConversationFeed.ts`（取得フック）・`ConversationRail.tsx`（表示専用コンポーネント）。
  既存 `ThreadList.tsx` は再利用せず温存（classic/Lite の2系統を既に支えており拡張の退行リスクが
  高いため）。`thread-list-rules.ts` の純関数（ラベル導出・バッジ判定）のみ流用
- キルスイッチ `DEVRELAY_CONVERSATION_RAIL`（既定 `1`。`0` で `running`/`lastAiAt` を一切返さず
  旧レスポンスと構造的に同一になる）
- DB スキーマ変更なし。Agent/`packages/shared` 変更ゼロ（`u` 不要）
- テスト server 1194/1194（新規16）・web 850/850（新規31）green。commit/push 未実施・
  `apps/server`/`apps/web` 変更のため pm2 restart 要（未実施、DB マイグレーション不要）

### サーバー起動ハング対策A: 外部 bot 起動の非ブロッキング化 (2026-10-18)

2026-10-18 02:46 のマシン再起動後、`devrelay-server` がポート 3005 で listen せず約 6.5 時間全停止
（Web UI・Agent WebSocket・API 全部）。詳細: `doc/server_listen_hang_20261018.md`。

- 原因: `index.ts` の `main()` が Discord/Telegram bot の起動（`client.login()`/`bot.getMe()`）を
  `app.listen()` より前で await していた。再起動直後にまだ外部ネットワークへ出られず、
  discord.com への REST 呼び出し（`fetchGatewayInformation()`）がハングし listen まで進まなかった
- 対策（スコープはA のみ。D/B/C は今回未実施・ユーザー決定）:
  1. `app.listen()` を最優先にし、bot 起動はトークン取得も含めて listen 成功後に
     `startBotSupervisors()` で fire-and-forget 開始（新規 `services/bot-supervisor.ts` +
     `services/bot-supervisor-rules.ts`、1 試行 30s タイムアウト・10s→最大5分バックオフで無制限リトライ）
  2. listen 前に残る DB メンテナンス・`restoreSessionParticipants()`・`initFcm()` も 20s 上限の
     非致命処理に変更（`main().catch()` だけでは DB 未起動時に同じクラッシュループが再発するため）
  3. Discord: `client` の代入を `ClientReady` まで遅延（送信系関数のガード無変更で「準備中は捨てる」
     を実現）、世代カウンタで二重応答防止、`Events.Error` 未登録バグ（潜在クラッシュ要因）を修正
  4. Telegram: `{polling:true}`（コンストラクタ時点で polling 開始）を `{polling:false}` →
     `getMe()` → ハンドラ登録 → `startPolling()` の順に変更。失敗した試行が polling を開始しない
     ため、リトライの 409 Conflict リスクが構造的に消える
  5. `/health` に `bots`（discord/telegram の phase）を追加。常に 200
     （`scripts/install-agent.sh` の疎通判定が壊れないよう維持）
- キルスイッチ `DEVRELAY_BOT_SUPERVISOR`（既定 `1`）、調整値 `DEVRELAY_BOT_LOGIN_TIMEOUT_MS` /
  `DEVRELAY_BOT_RETRY_MAX_MS`。「listen を先にする」順序自体にはキルスイッチなし（無効化は障害の再導入）
- DB スキーマ変更なし。Agent/`packages/shared` 変更ゼロ（`u` 不要）
- テスト server 1177/1177（新規26）green。commit/push 未実施・`apps/server` 変更のため pm2 restart 要（未実施）

### WebUI のコマンド応答が消える問題の根治（testflight 完了メッセージが即消える） (2026-10-18)

WebUI（classic ChatPage）で `testflight uso8m` を実行すると完了メッセージ（URL/Port/DB 情報）が
一瞬表示されるが数秒で消える、という報告。

- 原因（3つが重なっていた）:
  1. `platforms/web.ts` は `executeCommand()` の戻り値を `web:response` で WS 配信するだけで `Message`
     テーブルに保存していなかった（保存するのは AI ターン系ハンドラのみ）
  2. `ChatPage.tsx` の `loadHistory()` は DB 履歴を正として再構成するため、再接続・リロード・スレッド切替の
     たびに DB に無い WS 専用メッセージが捨てられる
  3. `testflight create` は完了メッセージ返却の 2 秒後に `sudo systemctl reload caddy` を実行し、これが
     WebUI の WS を自ら切断する → 再接続 → 履歴再構成 が毎回・即座に発生していた
- 修正: WebUI のコマンド往復（ユーザー入力＋応答）を AI ターンと同じく `Message` に永続化する新規
  `services/web-command-persistence.ts`（純関数のみ）を追加し、`platforms/web.ts` から呼び出す。
  AI ターン系コマンド（`exec`/`agreement`/`ai:prompt`/`ask:member`/`teamexec:member`、自前で保存済み）と
  `login*`/`clear`/`quit` は保存対象から除外。`apps/web`・`packages/shared` は無変更
  （`messageId` を使う仕組みが既に両方の型にある）
- キルスイッチ `DEVRELAY_WEB_COMMAND_PERSIST`（既定 `1`）
- DB スキーマ変更なし（マイグレーション不要）。テスト server 1151/1151（新規19）・web 819/819 green
- commit `59a55a4` push 済み（main 直接）。`apps/server` 変更のため pm2 restart 要（未実施）

### install-agent.sh: プロキシ指定時に社内サーバー宛のトークン検証がハングする不具合を修正 (2026-10-16)

macOS（社内プロキシ `y` 指定）で「🔍 トークンを検証中...」が数分止まり「サーバーに接続できません」。
実測: 直結 200 / 社内プロキシ経由 timeout。

- 原因: プロキシ指定時は `HTTPS_PROXY` を export するため、トークン検証の curl も社内プロキシ経由になり
  社内ホストに届かない。「サーバーへ直結できれば Server 宛はバイパス」する noProxy 判定（d13ae95）は
  `.sh` では **トークン検証の後**（Step 4）に置かれていた（`.ps1` は検証前、かつ `Invoke-RestMethod` が
  `HTTPS_PROXY` を見ないため Windows では発生しなかった）。検証 curl にタイムアウトも無かった
- 修正: noProxy 判定をトークン検証の前へ移動し、決まったら `NO_PROXY`/`no_proxy` を export。
  検証 curl に `--connect-timeout 10 --max-time 30`、直結プローブに `--connect-timeout 5`。
  失敗時は curl 終了コード（22=HTTP エラー / 28=タイムアウト）と経路（直結/プロキシ）を表示
- launchd plist / systemd unit / crontab の環境変数にも `NO_PROXY`/`no_proxy` を併記

### macOS の install-agent.sh でトークンのサーバー URL 末尾が欠ける不具合を修正 (2026-10-16)

macOS でトークン事前検証が「サーバーに接続できません」で中断（表示 URL が `.../ws/agen`）。

- 原因: トークンは base64url の `=` パディングを除去して発行される（`packages/shared/src/token.ts`）が、
  `install-agent.sh` はパディングを戻さず `base64 -D` に渡していた。macOS の base64 は不完全な末尾グループを
  黙って捨てるため、URL 長が 3 の倍数でないと末尾 1〜2 文字が欠ける（GNU base64 は出力するので Linux では未発生。
  `install-agent.ps1` は補完済み）
- 修正: デコード前に `=` を補完し、結果が `ws://` / `wss://` で始まる場合のみ採用
- 副次修正: `--server` を指定してもトークン由来 URL で上書きされていた（コメントと実装の不一致）→ `--server` 明示時は抽出をスキップ

### Devin 専用端末で `a 1` しないと devin が選ばれない問題を修正 (2026-10-15)

#261（インストーラの Claude 任意化）/ #289（Agent のフォールバック）/ 10-02（サーバー `pickAvailableAiTool`）の
残りの穴。「インストール済み」の判定が **config.yaml に `aiTools.<tool>` エントリがあるか** だけで、実体を見ていなかった。

- 原因: インストーラが AI CLI を 1 つも検出できないと（Linux で devin が PATH 外の `~/.local/bin` にある／
  Windows で devin を入れた直後の同じ PowerShell で PATH 未反映）`default: claude` + `claude:` を書く。
  起動時の自動検出で devin が追加されても claude エントリが残り available=[claude, devin] →
  要求 'claude'（Project.defaultAi 既定）が尊重され Claude 未ログインで止まっていた
- Agent（linux / macos）: 新規 `ai-tool-presence.ts`（純関数）+ `ai-tool-probe.ts`（PATH→既知パス、10 分キャッシュ）。
  `getAvailableAiTools()` は実体のあるツールだけを返す（1 つも無ければ従来どおり config 全件）。
  claude は system CLI か認証情報（`~/.claude/.credentials.json` / `ANTHROPIC_API_KEY` / `CLAUDE_CODE_OAUTH_TOKEN`）があれば実在扱い。
  サーバーへの申告も実態になるのでサーバー側 `pickAvailableAiTool` も自動で正しくなる
- `detectAndUpdateAiTools()`: which のみ → 既知パス（`~/.local/bin` / `/opt/homebrew/bin` / npm グローバル等）も探す。
  `aiTools.default` が実在しないツールを指し、他に実在ツールがあれば優先順（claude > devin > …）で差し替えて保存
- `install-agent.sh`: 検出前に `~/.local/bin` を PATH に足す。`install-agent.ps1`: 検出前に PATH を
  レジストリ（Machine+User）+ 既知ディレクトリから再構築
- `agents/windows`（Electron 版、インストーラ非使用）は対象外。サーバー変更なし。反映には各機の Agent 更新（`u`）が必要

### Linux 版 Agent の resume 失敗リトライで model が失われる不具合を修正 (2026-10-13)

組織 AI デフォルト（`devin_model_plan`/`devin_model_exec` = `claude-opus-5.5`、上書き不可）が
設定されたユーザーで、exec 直後のプランターンだけ「ℹ️ モデルが指定されていないため Devin の既定モデルで
実行します」が表示され、実際に `swe-2-high`（Devin 既定）で実行された。

- 調査: サーバーログでは当該ターンも `sendPromptToAgent model resolved: claude-opus-5.5 (aiTool=devin)`
  で正しく送信済み。Agent の再接続・更新も無し。Devin の `-r` resume が出力ゼロで空振り
  （`devinResumeEmpty`）→ `resumeFailed` → 汎用リトライの経路で、`agents/linux/src/services/connection.ts`
  の `retryOptions` に `model` が無かった（Windows 版・macOS 版は継承済み、Linux 版のみ当初から欠落）
- Windows の CLI 版 Agent も `scripts/install-agent.ps1` 経由で `agents/linux` を実行するため影響を受けていた
- 修正: `retryOptions` に `model` / `isWCommand` / `disableAsk` を `sendOptions` から引き継ぐよう追加
- 反映には対象機体の Agent 更新（`u` / 自動更新）が必要。サーバー側の変更なし

### 高辻ナレッジ サイクル4.5 — 追い質問（会話として続ける）＋ MCP `ask_knowledge` (2026-10-12)

サイクル4（`f989d30`）の回答欄は「1 問 1 答」だった。本サイクルで答えに続けて聞けるようにし、
あわせて Claude Code からも出典つきの答えを 1 回で得られる MCP `ask_knowledge` を新設した。
対象: `apps/server` ＋ `apps/web`（MCP 含む）。agent / flutter / Lite / ChatPage は **0 行変更**。
DB 変更なし（サーバーは無状態。会話はクライアント側の状態、保存はしない）。

- **D1（無状態の会話）**: サーバーは毎回 `history`（直近の Q/A）と `knownSources`（会話で既に
  番号を振った根拠）を受け取るだけで、会話そのものは保存しない。新しい検索・フィルタ変更・
  トグル OFF・「会話をクリア」で会話は破棄される
- **D2（検索し直し）**: 追い質問でも毎回検索し直す。検索クエリは「直前の質問 ＋ 追い質問」を
  連結したもの（`buildConversationSearchQuery`、500 文字で切る）。LLM によるクエリ書き換えは
  しない（追加の AI 呼び出しを増やさない）
- **D3（根拠番号は会話で一意）**: `mergeConversationSources` が既知の根拠はそのままの番号で先頭に
  並べ、新ヒットのうち既出でないものを続き番号で追加する。既知は `loadKnowledgeTurnDetails`
  （`loadKnowledgeTurnTexts` を拡張、`knowledge-service.ts`）で**全文・表示用メタデータを
  再取得・再可視判定し直す**（クライアント申告の title/level/compartment を信用しない）。
  18,000 文字の予算を超えたら `evictForBudget` が「未引用の既知 → 新ヒットの下位 →
  引用済みの既知」の順で落とす。**「引用済みか」はクライアント申告に頼らず、正規化済み
  `history[].answer` に実際に出現する `[n]` からサーバー側で導出する**（ユーザー承認の
  追加要件）。会話でないとき（`history`/`knownSources` が両方空）はこの経路を一切通らず、
  **サイクル4と完全に同一のコードパス**（検索結果の `rank` をそのまま引用番号に使う、
  カードクリックとの整合を崩さない）
- **D4（history の正規化）**: 直近 6 往復・各質問 1,000 文字・各回答 1,500 文字で行境界打ち切り
  （`normalizeHistory`）。`knownSources` も検証・正規化し、安全弁として 60 件で切る
  （`normalizeKnownSources`）
- **D5（プロンプト）**: `buildKnowledgePrompt` に `history?` を追加。**`history` 省略時はサイクル4
  とバイト一致**（既存テストを維持）。`history` があるときだけ「会話の続き、既出の根拠には
  同じ番号を使う」の 1 段落を system に追加し、`messages` を user/assistant で往復させる
- **D6（MCP `ask_knowledge`）**: `search_knowledge` の直後・`get_knowledge_thread` の前に新設
  （`isKnowledgeEnabled` と `isKnowledgeAnswerEnabled` の両方が ON のときのみ登録）。非ストリーミング
  で `answerKnowledge` を呼ぶ。**ユーザー承認の追加要件**: `history` に加えて前回の `sources[]`
  配列をそのまま `knownSources` として渡せるよう、戻り値の各 source に `sourceId`（`aiMessageId`
  のエイリアス）を含める（`history` だけでは追い質問ごとに番号が 1 から振り直され、history 内の
  `[n]` とずれるため）。説明文・`hint`・`mcp/server.ts` の `SERVER_INSTRUCTIONS` にこの使い方を明記
- **D7/D8（流量制御・監査の共有）**: `createAnswerGuardState()` の生成点を新規
  `services/knowledge-answer-slot.ts` の 1 箇所に切り出し、REST `/api/knowledge/answer` と MCP
  `ask_knowledge` が**同じ** `AnswerGuardState`（同時 1・5 回/分・100 回/日）を共有する。監査
  （`recordSupervisionAudit(..., 'summarize')`）は会話経路でも `ownerUserId`/`isOwn` を
  `KnowledgeContextItem` に持たせて正しく判定する（既知の根拠は `resultByMessageId` に無いため、
  サイクル4のロジックのままだと監査対象を取り逃す問題を先に修正）
- **WebUI（会話表示）**: `KnowledgeAnswerPanel.tsx` を拡張（新規コンポーネントは作らず、
  `ANSWER_PANEL_FILES` ガードの対象を増やさない）。往復を縦に積み、2 問目以降は質問を小さく
  右寄せで表示、最後の往復が確定（`done`）したときだけ「続けて聞く…」入力を表示する。
  `[n]` クリックは `resolveCitationTarget` で会話の根拠から `(sessionId, aiMessageId)` を引き、
  カードに一致すればスクロール、無ければ（会話で新たに増えた根拠）スレッドビューアへ直行する
  （旧 `rank` 数値一致ではなく identity 一致にしたため、会話が進んでも破綻しない）
- **非スコープ（指示書 §8）**: 会話の保存・再開・共有、LLM による質問の書き換え（standalone
  question 化）、Discord/Telegram、他ソース投入（サイクル5）

#### 変更ファイル

| 区分 | ファイル |
|---|---|
| 変更 | `apps/server/src/services/{knowledge-answer-rules,knowledge-answer,knowledge-service}.ts`、`apps/server/src/routes/knowledge-api.ts`、`apps/server/src/mcp/{tools,server}.ts`、`packages/shared/src/types.ts` |
| 新規 | `apps/server/src/services/knowledge-answer-slot.ts`、`apps/server/tests/{knowledge-conversation-rules,ask-knowledge-wiring}.test.mjs` |
| 変更 | `apps/server/tests/knowledge-answer-wiring.test.mjs`（`createAnswerGuardState` 生成点ピンを `knowledge-answer-slot.ts` の 1 箇所に強化） |
| 変更 | `apps/web/src/lib/knowledge-answer-rules.ts`、`apps/web/src/pages/KnowledgePage.tsx`、`apps/web/src/components/knowledge/KnowledgeAnswerPanel.tsx`、`apps/web/src/lib/api.ts`、`apps/web/src/hooks/useWebSocket.ts`、`apps/web/src/i18n/messages.ts` |
| 新規 | `apps/web/tests/knowledge-conversation-rules.test.mjs` |
| 変更 | `CLAUDE.md`（`DEVRELAY_KNOWLEDGE_ANSWER` 行に `ask_knowledge` 共用を追記）、`doc/changelog.md`、`doc/devlog/INDEX.md` |

#### テスト

- server: `knowledge-conversation-rules.test.mjs` 30 件・`ask-knowledge-wiring.test.mjs` 17 件 新規、
  フルスイート **1132/1132** green（既存 1083 + 新規 47 + 既存ファイル拡張分 2）
- web: `knowledge-conversation-rules.test.mjs` 17 件 新規、フルスイート **819/819** green
  （既存 802 + 新規 17。既存 `knowledge-source-guards.test.mjs` は無変更のまま全通過＝
  `KnowledgeAnswerPanel.tsx` 拡張のみで対応できたことを確認）
- 6 workspace `pnpm build` green（shared/server/web/linux/macos/windows）
- `grep -c 'require(' apps/web/dist/assets/index-*.js` = 0
- agents（linux/macos/windows）は本サイクルで **0 行変更**。各フルスイート実行で
  `conversation-store-scope.test.mjs` / `file-handler.test.mjs` の既知フレーク（node:test
  ランナー内部 IPC シリアライズ起因、サイクル4 devlog でも観測済み）を 1 件ずつ観測。単独実行では
  green、本サイクルの変更（0 行）と無関係と確認済み

DB マイグレーション不要。pm2 restart 要。各機 `u` 不要（Agent 側 0 行変更）。

### 高辻ナレッジ サイクル4 — ナレッジ回答（RAG）: ひとつの検索箱で根拠カード＋ストリーミング回答 (2026-10-12)

サイクル1〜3 の `/knowledge` は RAG の「R」（検索結果カード）のみ。本サイクルで「AG」
（AI 回答）を足し、検索箱に打った質問に対し「根拠カード（従来どおり即出る）＋カードと同じ条件で
生成される AI 回答（ストリーミング表示、[n] はカード番号と一致）」が同時に得られる体験にした。
対象は `apps/server` ＋ `apps/web`。agent / flutter / Lite / ChatPage は **0 行変更**。

- **D1（入口統合）**: 検索実行時に、根拠（既存 `searchKnowledge`）と回答生成が**同じクエリ・同じ
  フィルタ**で同時に走る。「AI 回答」トグル（既定 ON、localStorage で閲覧者ごとに記憶）で OFF にすれば
  従来の検索だけになる
- **D2（context 構築）**: 検索結果の**上位 12 ターン**について、新規 `loadKnowledgeTurnTexts()`
  （`knowledge-service.ts`）で**同一ターンの兄弟チャンクを連結した全文**を取得（既存
  `searchKnowledge` は最良チャンク 1 個の `snippet` しか持たないため新設）。
  `buildKnowledgeContext()`（`knowledge-answer-rules.ts`）で 1 件 1,500 文字・合計 18,000 文字を
  行境界で打ち切り、`[n]` ＝カード順位（`rank`）をそのまま引用番号に使う
- **D3（鍵・モデル、ユーザー承認の最終決定）**: 指示書 D3 の「個人キー優先」は**取り下げ**。
  `DEVRELAY_ANSWER_API_KEY`（**専用・共有のみ**。個人の Chat AI キーにも汎用 `OPENAI_API_KEY`
  にもフォールバックしない＝費用をキー単位で用途別に分けるため）が無ければ回答欄に鍵未設定の
  1 行のみ出し、検索（カード）は従来どおり動く。provider は OpenAI 固定、model は
  `DEVRELAY_ANSWER_MODEL`（既定 `gpt-4o-mini`）。`maxTokens 1500`・`temperature 0.2`・60 秒
  タイムアウト（`AbortController`）
- **D4（配信）**: `chat-provider.ts` の `ChatProvider` に任意メソッド `chatStream` を追加
  （OpenAI のみ実装。`resolveChatProvider` に任意第 4 引数 `model` を追加。既存 `chat()`・
  既存呼び出し元（`voice-assist.ts`）は無変更）。配信は既存の WebUI 向け WS（`/ws/web`、
  `platforms/web.ts`）を流用し、新規 export `isWebClientConnected()` ＋既存 `sendWebRawMessage()`
  で `knowledge:answer:delta/done/error`（`answerId` 付き）を送る。`POST /api/knowledge/answer` は
  常に 200 を返し、body の `delivery:'ws'|'http'` で分岐（WS 接続中なら `{delivery:'ws',answerId}`
  を即返して裏で生成・配信、それ以外は生成を待って完成形を返す）
- **設計上の発見と対処（調査で判明、プランで確認済み）**: `KnowledgePage` が素朴に
  `useWebSocket` を使うと、chatId（`web:${userId}:${tabId}`）が ChatPage と衝突し、
  WS 切断中に完了していたチャットの応答を接続時に無条件 flush で消費してしまう実害がある。
  → `${getTabId()}:knowledge` という**専用 tabId** で chatId の名前空間を分離（`getUserContext`
  は未知の chatId に参加登録を一切行わないため、ChatPage 側に副作用ゼロと確認済み）
- **D5（プロンプト）**: 固定システムプロンプト（ja/en）。抜粋だけから答える・各主張直後に `[n]`・
  抜粋に無いことは明言・整理が要る質問は見出しで整理
- **D6（引用の確定）**: `sanitizeCitations()` で本文中の無効な `[n]` を除去。`done` 時に
  `sources[]`（rank/sourceType/sessionId/aiMessageId/title/projectName/ownerName/occurredAt/
  level/compartment）を確定返却
- **D7（ソース非依存の契約）**: `KnowledgeContextItem`/`sources[]` は `sourceType` を持つのみで、
  回答生成コード自体はソース種別に依存しない（将来の文書ソース投入＝サイクル5 を見据えた形）
- **D8（監査）**: context に他人のターンを含んだら所有者ごとに
  `recordSupervisionAudit(viewer, owner, 'summarize', {via:'knowledge_answer', answerId, refs})`
  （既存 `search_knowledge` の監査とは別アクション）。`done` payload に `audited: boolean` を追加し、
  WebUI は監査対象のときのみ「この回答の作成は監査に記録されます」を表示
- **D9（流量制御）**: ユーザー単位で同時 1・5 回/分・100 回/日（`knowledge-answer-rules.ts` の
  `AnswerGuardState`、`raw-completion-guard.ts` と同じ「state は呼び出し側所有・`nowMs` 注入」の
  流儀）。質問は 1〜1,000 文字。検索自体は対象外（検索だけは常に使える）
- **D10（キルスイッチ）**: `DEVRELAY_KNOWLEDGE_ANSWER`（既定 `1`。`0` で REST 404・トグル非表示。
  既存の検索用 `DEVRELAY_KNOWLEDGE` とは独立）
- **D11（最小安全レンダラ、承認済みの範囲限定緩和）**: 新規 `AnswerMarkdown.tsx` ＋
  `KnowledgeAnswerPanel.tsx` のみ見出し・箇条書き・太字・インラインコード・`[n]` リンクを描画する
  （`dangerouslySetInnerHTML` は使わない＝生 HTML はテキストのまま）。`KnowledgeResultCard.tsx` /
  `KnowledgeThreadViewer.tsx` は本サイクルでもプレーン表示のまま変更していない。
  **ライブの経過秒カウンタは出さない**（ユーザー承認の最終決定。`setInterval` 禁止ガードは
  緩めない）。スピナーのみ表示し、完了後にサーバーの `elapsedMs`/`model`/`usage` を小さく表示する
- サイクル3 のガードテスト（`knowledge-source-guards.test.mjs`）の**範囲を絞った緩和 3 件**
  （全面撤廃ではない。ファイル先頭コメントに明記）: ①`hooks/useWebSocket` の import 禁止は
  `KnowledgePage.tsx` に限り解除（`components/knowledge/*` は引き続き禁止）、②markdown 描画禁止は
  `AnswerMarkdown.tsx`/`KnowledgeAnswerPanel.tsx` に限り対象外、③新規純ロジック
  `knowledge-answer-rules.ts` を `PURE_LOGIC_MODULES`/`tsconfig.test.json` に追加。
  `ChatPage.tsx`（3818 行）/`LitePage.tsx`（682 行）の無変更ピンは変更なし
- **MCP `ask_knowledge`・Discord/Telegram・追い質問（マルチターン）・回答の保存/共有・他ソース投入
  自体（サイクル5）は非スコープ**（指示書 §9）

#### 変更ファイル

| 区分 | ファイル |
|---|---|
| 新規 | `apps/server/src/services/{knowledge-answer-rules,knowledge-answer}.ts`、`apps/server/tests/{knowledge-answer-rules,knowledge-answer-wiring}.test.mjs` |
| 変更 | `apps/server/src/services/chat-provider.ts`（`chatStream` 任意メソッド追加・`resolveChatProvider` 第4引数追加）、`apps/server/src/services/knowledge-service.ts`（`loadKnowledgeTurnTexts()` 追加）、`apps/server/src/services/user-settings.ts`（`resolveUserLanguage()` 追加・`resolveSessionLanguage()` が委譲）、`apps/server/src/platforms/web.ts`（`isWebClientConnected()` 追加）、`apps/server/src/routes/knowledge-api.ts`（`POST /api/knowledge/answer` 追加）、`packages/shared/src/types.ts`（`ServerToWebMessage` に `knowledge:answer:*` 3 種追加） |
| 新規 | `apps/web/src/lib/knowledge-answer-rules.ts`、`apps/web/src/components/knowledge/{AnswerMarkdown,KnowledgeAnswerPanel}.tsx`、`apps/web/tests/knowledge-answer-rules.test.mjs` |
| 変更 | `apps/web/src/pages/KnowledgePage.tsx`（トグル・回答パネル・[n] クリック連動・専用 WS tabId）、`apps/web/src/hooks/useWebSocket.ts`（`knowledge:answer:*` 購読口を純加算）、`apps/web/src/lib/api.ts`（`knowledge.answer()`）、`apps/web/src/i18n/messages.ts`、`apps/web/tsconfig.test.json`、`apps/web/tests/knowledge-source-guards.test.mjs`（範囲限定の緩和 3 件） |

#### テスト

server 新規 43（`knowledge-answer-rules.test.mjs`）＋ 16（`knowledge-answer-wiring.test.mjs`）、
web 新規 27（`knowledge-answer-rules.test.mjs`）＋ guard 追加分。
server **1083/1083**・web **802/802** green、6 workspace `pnpm build` green、
`grep -c 'require(' apps/web/dist/assets/index-*.js` = 0 を確認。
agents（linux/macos/windows）は **0 行変更**（`git diff --stat -- agents/ prisma/` 空）、
各フルスイート実行で既知の node:test ランナー内部 IPC シリアライズ起因のフレーク 1 件ずつを観測
（`conversation-store-scope.test.mjs` / `file-handler.test.mjs`、いずれも単独・複数回再実行で
non-flaky に green 確認済み、過去サイクルから繰り返し観測されている既知事象で本サイクルとは無関係）。

DB マイグレーション不要。pm2 restart 要。`.env`/pm2 に入れる変数（人間が実施）:
`DEVRELAY_KNOWLEDGE_ANSWER`（任意、既定 ON）・`DEVRELAY_ANSWER_API_KEY`（必須、機能を使うなら）・
`DEVRELAY_ANSWER_MODEL`（任意、既定 `gpt-4o-mini`）。各機 `u` 不要（Agent 側 0 行変更）。

### サイクル3.1 — Agent 自己更新の保留（実行中 AI ターンの保護） (2026-10-11)

高辻ナレッジ サイクル1・サイクル3 の exec が、Agent 自己更新による再起動で 2 回殺された
（`doc/issues.md` 起票済み）事故の根治。根本原因は `isMachineBusy()`（auto-updater.ts）が
`progressTracker` の有無と直近 10 分のメッセージしか見ておらず、MCP の exec
（`approve_implementation` → `execConversation`）・crossquery/teamexec・raw-completion は
いずれも tracker を張らないため、これらのターン実行中に busy と判定されず自己更新が走っていた
（本番ログで `busy (session running)` による skip が実測 0 回、`⚠️ No tracker found` が 1174 回）。

- **サーバー側 D1**: 新規 `InFlightTurnRegistry`（`in-flight-turns.ts`、外部 import ゼロ）。
  Agent へ AI プロンプトを送る 4 箇所（`sendPromptToAgent` / `execConversation` /
  `sendRawPromptToAgent` / `applyAgreement`）全てで送信直前に `start()` し、ターン完了
  （`handleAiOutput` の `isComplete`）・キャンセル（`handleAiCancelled`、意図的に楽観的に解除）・
  Agent 切断（`handleAgentDisconnect` で `clearMachine()`）のいずれかで `end()`/`clearMachine()`
  する。TTL 6 時間で取りこぼし経路も自然に失効（定期スイープで `sweepStale()`）。
  `isMachineBusy()` は新設の `isMachineBusyWithReason()`（in-flight turn → session running →
  recent activity の優先順位で理由文字列を返す）に委譲する薄いラッパへ変更（既存シグネチャ非破壊、
  `capability-sweep.ts` の既存呼び出しは 0 行変更）
- **サーバー側 D2 連携**: `agent:version:info` の `activeAiTurns`（Agent 自己申告）も busy 判定の
  追加の安全網として利用（新 Agent のみ、旧 Agent は無視して非退行）
- **サーバー側 D3**: `agent:update:status` に `'deferred'` を追加。自動更新起点の `deferred` 受信時は
  `recordAutoUpdateDeferred()` が送信時に +1 済みの `autoUpdateAttempts` を 1 戻し、
  `inProgress` を即座に解放し、短縮クールダウン（10 分、通常 30 分）を効かせる。手動 `u`/`u force`
  起点は attempts を触っていないため DB 変更なし。未知 status は warn ログのみ（attempts 不変）
- **サーバー側 D4**: 手動 `u`（1 回目・2 回目とも）と `POST /api/machines/:id/restart`（D8）に
  busy ガードを追加。busy なら保留メッセージ（`update.deferredBusy`）/ 409 を返す。
  `u force` / `u!`（`command-parser.ts` + `natural-language-parser.ts` に個別パターン追加、
  `UserCommand.update.force?: boolean`）、REST は `{ force: true }` または `?force=1` で無視できる
- **Agent 側 D2（最後の砦、二重防御）**: `sendPromptToAi()`（SDK / PTY(terminalMode) /
  Devin・Codex・Gemini の spawn 経路・rawMode が全て通る唯一のチョークポイント）を
  実装本体 `sendPromptToAiImpl()` + 薄い `try/finally` ラッパへ分離し、`inFlightAiTurnStartedAt`
  Map で実行中ターン数を計測（`getActiveAiTurnCount()`）。**`activeSessions`（会話セッション全体の
  台帳、conversation が続く限り残る）とは意味が異なるため別カウンタで管理**（当初案の
  `activeSessions.size` 判定は「Agent が永久に更新されなくなる」誤りだったため設計時に訂正）。
  `handleAgentUpdate()` は `decideAgentUpdateAction()`（純関数、agents/linux・macos で
  byte-for-byte 同一）で `start`/`defer`/`wait` を判定、`defer` なら `agent:update:status
  { status: 'deferred' }` を送って 30 秒間隔で再確認（最大 2 時間で諦め、サーバーの次スイープに委ねる）。
  `agents/windows` は `server:agent:update` を処理しないため対象外（0 行変更、確認済み）
- キルスイッチ `DEVRELAY_UPDATE_BUSY_GUARD`（既定 `1`）。Agent 側 D2 にはキルスイッチなし（常時安全側）
- テスト: 新規 `in-flight-turns.test.mjs`（13）・`update-busy-rules.test.mjs`（22、
  `evaluateAutoUpdateGates` の busyReason 区別・deferred クールダウン短縮を含む）・
  `update-guard-wiring.test.mjs`（32、送信点 4 箇所の `start(` ガード・解除点・
  `agent:update:status` の payload に `force` が無いこと・linux/macos の
  `update-guard-rules.ts` が byte-identical であること等を静的検証）・
  agents/linux・macos 各 `update-guard-rules.test.mjs`（8）。
  server **1024/1024**・web **756/756**（0 行変更）・shared・linux **1070/1071**
  （1 件は `handle-conversation-clear.test.mjs` の node:test ランナー内部 IPC シリアライズ起因の
  既知flake、単独実行で 4/4 green 確認済み・非retro）・macos **637/638+1skip**・
  windows **147/148**（同種の既知flake、単独実行で 11/11 green 確認済み・0 行変更のため非該当）green。
  6 workspace build green、`git diff --stat -- apps/web agents/windows prisma` 空を確認
- DB マイグレーション不要・`apps/web`/`agents/windows`/`prisma` 0 行変更。
  実機の `x220-158-18-103/*`（13 機体）は全て `autoUpdate=true` のまま進めることをユーザー承認
  （現時点で `localCommit == remoteCommit`＝`up to date` で即 skip、かつ bake time 120 分あるため
  本サイクルの commit/push 後も 2 時間は配布されない）。pm2 restart 要・各機 `u` 不要
  （Agent は自動更新で順次新版になる。`autoUpdate=true` のため次のスイープ・bake 明けで配布される）

### 高辻ナレッジ サイクル3 — WebUI: ナレッジ検索・スレッドビューア・権限設定 (2026-10-11)

サイクル1（検索）・サイクル2（権限モデル）を WebUI に実装した。対象は `apps/web`（新規ページ 1・
コンポーネント 7・純ロジック 2）と `apps/server`（REST 2 列追加・ページングの不具合修正）のみ
（ChatPage / LitePage / Lite シェル / `agents/**` は 0 行変更、guard テストで固定）。

- **新規ページ** `apps/web/src/pages/KnowledgePage.tsx`（320 行、`/knowledge`）。ナビ・ルート各 1 行追加
- **新規コンポーネント 7**（`apps/web/src/components/knowledge/`）: `LevelBadge` / `KnowledgeResultCard` /
  `CompartmentChips` / `KnowledgeFilterBar` / `KnowledgeThreadViewer` / `ClassificationEditor` /
  `ClearanceAdminSection`
- **純ロジック 2**: `lib/knowledge-search-rules.ts`（476 行）・`lib/clearance-rules.ts`（282 行）
- **i18n**: `messages.ts` に `knowledge.*` / `clearance.*` / `classification.*` 97 キー追加。
  ハードコード CJK 禁止を guard テストで固定
- **案 B（`before` ページングの修正）**: `knowledge-rank.ts` に純関数 `resolveThreadPageOrder()` を新設。
  `before` のみ指定時は「全体の最古 limit 件」になってしまうバグを `desc` 取得 → `reverse()` で
  asc に戻す方式に修正し、`knowledge-service.ts` の `getKnowledgeThread()` 1 箇所に適用
  （REST `GET /api/knowledge/threads/:sessionId` と MCP `get_knowledge_thread` の共通実装のため両方に効く）
- **D9**: `GET /api/projects` に `defaultLevel` / `defaultCompartment` を追加（カラム自体はサイクル2 で
  既存）。`ProjectsPage.tsx` に機密度列、`SettingsPage.tsx` にナレッジ権限節
- テスト: web **756/756**・server **955/955** PASS（新規 `knowledge-search-rules.test.mjs` /
  `clearance-rules.test.mjs` / `knowledge-source-guards.test.mjs` 含む）
- DB マイグレーション不要・Agent 側 0 行変更（各機 `u` 不要）・`pm2 restart devrelay-server` 要

### 高辻ナレッジ サイクル2 — 数値権限（level 0〜10）+ 案件の壁（compartment）+ 検索監査 + 組織共通 embedding キー (2026-10-11)

サイクル1（`search_knowledge` は自分の会話のみ）を拡張し、同じ組織のメンバー同士で
「誰が何を見られるか」を数字 1 本の機密度と案件名の文字列で決められるようにした。他人の
会話が見えたときは既存の統制 v3 監査（`SupervisionAuditLog`）に残す。対象は `apps/server`
のみ（agents/web/shared は 0 行変更）。

- **データモデル**: `Session.level Int? / compartment String?`（null = Project の既定値を
  継承）、`Project.defaultLevel Int? / defaultCompartment String?`（null = level 0・壁なし）、
  新規 `UserClearance`（`userId` unique、`readLevel`/`writeLevel`/`compartments String[]`
  既定 0/0/[]。行が無ければ既定値扱い）。既存行は全部 null のままでバックフィル不要
- **可視条件**（1 行）: 自分の会話、または「同じ組織 かつ `level ≤ readLevel` かつ
  （`compartment` が null または自分の `compartments` に含む。`"*"` は全案件）」
- **新規 `services/knowledge-access.ts`**（外部 import ゼロの純関数）: `resolveEffectiveClassification`
  （Session→Project→0/null の 3 段フォールバック）、`isTurnVisible`、`buildVisibilityPredicate`
  （所有者条件 `kc."userId" = $1` を可視判定 SQL に展開。compartment の複数値照合は raw SQL
  への配列バインドではなく `IN ($n, $n+1, …)` への個別展開に統一。本スキーマで `text[]` 列は
  本サイクルが初出のため前例に頼らない設計とした）、`canAssignClassification`（writeLevel/
  compartments による付与制限。level を上げる場合も下げる場合も現在値・新値の両方に同じ
  判定を適用、organization admin はバイパス）、`normalizeCompartment`（trim→NFKC 正規化→
  64 文字上限、比較は完全一致で大文字小文字を区別）、`decideAuditTargets`、
  `normalizeClearanceInput`
- **`knowledge-service.ts`**: `loadKnowledgeViewer`（閲覧者の実効権限を 1 回の呼び出しで解決）、
  `getEmbeddingApiKey`（個人 OpenAI キー→組織共通キー `DEVRELAY_EMBEDDING_API_KEY` の順に
  フォールバック。`processTurnKnowledge`/`searchKnowledge`/`knowledge:backfill` が利用）。
  `fetchKeywordCandidates`/`fetchVectorCandidates` の所有者条件を可視判定述語に差し替え
  （`JOIN "Project"` ＋ `LEFT JOIN "OrganizationMember"` を追加）。`searchKnowledge` に
  `scope`（既定 `'all'`。`'mine'` でサイクル1 と同じ単一ユーザー検索）、`compartment`/
  `maxLevel` の絞り込み、結果への `ownerUserId`/`ownerName`/`isOwn`/`level`/`compartment`、
  レスポンス先頭への `viewer: {readLevel, compartments, organization}` を追加。SQL 側の
  可視判定に加え、hydration 後の最終行を `isTurnVisible` で再評価する fail-closed の
  二重化（SQL が正しければ 1 行も落ちないが、バグがあっても漏洩ではなくログとして現れる）。
  他人のターンが結果に含まれたら所有者ごとに 1 行、`SupervisionAuditLog` に
  `action='search_knowledge'` を記録（本人操作では記録しない）
- **新規 `getKnowledgeThread`**: 他人のスレッドを可視判定つきで 1 件読む共通実装（MCP
  `get_knowledge_thread` / REST `GET /api/knowledge/threads/:sessionId`）。不可視・不存在の
  どちらも同一文言 `Thread not found or not visible` を返し存在の有無を漏らさない。他人の
  スレッドを読んだ場合は `action='view_messages'`（`detail:{via:'knowledge', sessionId}`）
  で監査。添付ファイルは返さない（`get_attachment` が自分スコープのままのため非スコープ）
- **新規 `setThreadClassification`/`getThreadClassification`/`setProjectClassification`/
  `getProjectClassification`**: スレッド・案件の機密度を取得・付与する。権限はスレッド
  所有者（またはプロジェクト所有者）／同じ組織の admin・manager（`canManageClassificationFor`）
  に加え `canAssignClassification` の判定
- **MCP**: `search_knowledge` に `scope`/`compartment`/`maxLevel` を追加（既存パラメータの
  既定値は不変）、`hint` 文言を更新。新規 `get_knowledge_thread`（`search_knowledge` の直後、
  同じ `isKnowledgeEnabled` ブロック内）。新規 `set_thread_classification`
  （`approve_implementation` の直後、`MCP ask サイクル` セクションより前。`ask_project`/
  `get_answer` の間には触れずインデント位置を不変に保った）。`SERVER_INSTRUCTIONS` に
  `scope` と `get_knowledge_thread` の使い分けを追記
- **REST**: 新規 `routes/knowledge-admin-api.ts`（`GET/PUT /api/org/members/:userId/clearance`、
  `GET /api/org/clearance`、`GET /api/org/compartments`、`GET/PUT
  /api/projects/:projectId/classification`、`GET/PUT /api/threads/:sessionId/classification`、
  `GET /api/knowledge/threads/:sessionId`。全ルート `authenticate` preHandler ＋ killswitch
  404）。`GET /api/knowledge/search` に `scope`/`compartment`/`maxLevel`/`viewer` を追加
  （既定値不変）。`routes/organization.ts` の `getMembership`/`requireOrgAdmin`/
  `requireOrgManagerOrAdmin` を export 化して再利用（本体は無変更）
- **`DEVRELAY_EMBEDDING_API_KEY`**（新規環境変数）: OpenAI キー。未設定時は個人キーのみで
  従来どおり動作。キルスイッチは追加せず、サイクル1 の `DEVRELAY_KNOWLEDGE` を共用
- **DB マイグレーション**: 手書き DDL（`doc/migrations/knowledge2_classification.md`）を
  devrelay.io に適用（`Session`/`Project` へ各 2 列、新規テーブル `UserClearance`）。
  `UserClearance.compartments`（`text[]`）は Prisma の仕様で `NOT NULL` が付かないため、
  手書き DDL も `NOT NULL` を省略して `prisma db push` と形を一致させた（`prisma migrate
  diff --from-empty --to-schema-datamodel` で実測して確認）。社内新規 DB は
  `pnpm db:bootstrap` だけで同じ形になる
- **検証**: 一時組織 2 件・一時ユーザー 5 名・一時 Machine/Project/Session/Message/
  KnowledgeChunk を SQL で作成し、`searchKnowledge`/`getKnowledgeThread`/
  `setThreadClassification`/`setProjectClassification` を実関数呼び出しで 26 ケース検証
  （可視判定の 5 段階遷移、組織なし/別組織への非公開、監査ログの生成と本人操作での
  非生成、writeLevel/compartment の付与制限と admin バイパス、引き下げ制限）。全件 PASS 後、
  一時データ・監査ログを全て削除し SQL で残骸 0 件を確認
- **テスト**: 新規 `knowledge-access.test.mjs`（57 件）、`knowledge-admin-wiring.test.mjs`
  （18 件）、`knowledge-rank.test.mjs` に 8 件追加。既存 867 件は無変更で green（合計
  950/950 PASS）

#### 変更ファイル

| ファイル | 変更内容 |
|---------|---------|
| `apps/server/prisma/schema.prisma` | `Session`/`Project` へ各 2 列、新規 `UserClearance` |
| `apps/server/src/services/knowledge-access.ts` | 新規。可視判定・付与判定の純関数 |
| `apps/server/src/services/knowledge-service.ts` | viewer 解決・可視判定 SQL・新規関数群 |
| `apps/server/src/services/knowledge-rank.ts` | `scope`/`compartment`/`maxLevel` を追加 |
| `apps/server/src/services/org-control.ts` | `SupervisionAction` に `'search_knowledge'` |
| `apps/server/src/scripts/knowledge-backfill.ts` | `getEmbeddingApiKey` へ切替 |
| `apps/server/src/mcp/tools.ts` | `search_knowledge` 拡張、新規 2 ツール |
| `apps/server/src/mcp/server.ts` | `SERVER_INSTRUCTIONS` 追記 |
| `apps/server/src/routes/knowledge-admin-api.ts` | 新規。9 ルート |
| `apps/server/src/routes/knowledge-api.ts` | パラメータ・レスポンス拡張 |
| `apps/server/src/routes/organization.ts` | ヘルパー 3 件を export 化 |
| `apps/server/src/index.ts` | ルート登録 1 行 |
| `doc/migrations/knowledge2_classification.md` | 新規。手書き DDL |

### 高辻ナレッジ サイクル1 — KnowledgeChunk + ハイブリッド検索 + MCP search_knowledge (2026-10-10)

会話ターン（AI 応答＋直前の人間入力）を検索可能なナレッジ資産として蓄積する「高辻ナレッジ」
サイクル1 を実装した。過去の指示・ask_project の質問・実装報告を、プロジェクトを横断して
キーワード／意味の両面から検索できるようにする。

- **新テーブル `KnowledgeChunk`**（`prisma/schema.prisma`）: Prisma 側 14 列 + raw SQL の
  `embedding vector(1536)` ＝計 15 列。`sourceType='turn'` / `sourceId`=AI `Message.id`、
  `chunkIndex`/`chunkCount`、`userId`/`projectId`/`sessionId`（権限フィルタ・結果の遡り用）、
  `userMessageId`（対になった人間入力、無ければ null）、`textContent`、`embeddingStatus`
  （`none|processing|done|failed|skipped`）、`occurredAt`。索引は
  `@@unique([sourceType, sourceId, chunkIndex])` と `[userId, occurredAt]` / `[projectId]` /
  `[sessionId]` の計 4 本＋HNSW 1 本（計 5 索引＋ユニーク制約）。**FK は張らない**
  （`Message`/`Session` の削除・クリアで検索資産を道連れにしないため。`SupervisionAuditLog`
  と同じ理由）
- **HNSW 索引**: `idx_knowledgechunk_embedding` = `hnsw (embedding vector_cosine_ops)`
  `m=16, ef_construction=64`。行が継続的に増え続けるテーブルのため、学習（training）が
  必要な ivfflat ではなく HNSW を採用（既存 `idx_messagefile_embedding` は ivfflat/lists=100
  のままで非対称。pgvector 0.5.0+ で利用可、本番は 0.6.0）
- **`db push` 禁止の理由**（本サイクルで実証）: `pnpm db:bootstrap` は内部で
  `prisma db push` を実行し、schema.prisma に書けない `embedding` 列を「スキーマに無い列」と
  見なして **DROP COLUMN する**（`prisma migrate diff` で実証済み）。稼働中 DB へは
  `npx prisma db execute --stdin` で該当セクションのみ直接適用した。`db:bootstrap` は
  新規 DB 構築専用と `bootstrap.sql` に明記、手作業オブジェクト一覧も 4 → 6 件に更新
- **チャンク化**（`knowledge-chunker.ts`、外部依存最小の純関数）: AI 本文から進捗ノイズ
  （🔧使用中.../📊Rate Limit/⏳心拍表示）を除去し、残りが 20 文字未満なら対象外。固定 4 行
  ヘッダ（`【プロジェクト】/【スレッド】/【指示/質問】/【回答】`、上限 1,200 字）を前置し、
  行境界で 4,500 字窓に分割（`MAX_CHUNK_LENGTH=6000`。サロゲートペアを割らない）
- **ハイブリッド検索**（`knowledge-rank.ts`、外部 import ゼロ）: キーワード ILIKE
  （`ESCAPE '\'` でエスケープ、出現回数降順）と pgvector cosine 距離（`<=>` 昇順）の各最大
  50 件候補を **RRF（Reciprocal Rank Fusion、`KNOWLEDGE_RRF_K=60`、寄与 `1/(60+rank)`）**で
  統合。同一 `sourceId` はリスト内最良順位に集約してから加点し二重加点を防止、同点は
  `occurredAt` 降順。OpenAI API キー未設定時は `mode='hybrid'` が keyword のみへ graceful
  degrade（`coverage.vector=false` / `vectorSkippedReason='no_openai_api_key'`）、
  `mode='vector'` 指定時は明示エラーで拒否する（静かなフォールバックはしない）
- **MCP `search_knowledge`**（全プロジェクト横断）: パラメータ `query`（必須・500 字上限）、
  `mode`（`hybrid`既定｜`keyword`｜`vector`）、`projectId`（省略時は全件）、`kind`
  （`all`既定｜`instruction`=通常の submit_instruction ターン｜`question`=ask_project の
  質問ターン）、`since`/`until`（ISO）、`limit`（既定 10・最大 30 でクランプ）。返却は
  `{query, mode, coverage, total, results, hint?}`。各 result に `rank/score/matchedBy/
  sessionId/threadTitle/kind/projectId/projectName/aiTool/aiMessageId/userMessageId/
  occurredAt/snippet/chunkIndex/chunkCount` を含み、結果がある場合は
  `get_conversation_history` で全文を辿るための hint を付加。MCP server instructions にも
  `search_knowledge`（横断・履歴探索用）と既存 `search_project_context`（1 プロジェクトの
  直近ビルド要約用）の使い分けを追記
- **`GET /api/knowledge/search`**（`routes/knowledge-api.ts`、次サイクルの WebUI 用。
  本サイクルは API のみ）: `authenticate` preHandler（Bearer のみ、Cookie 不使用）。
  クエリパラメータは MCP と同一の 7 項目。検証エラーは 400、キルスイッチ OFF 時は 404
- **`DEVRELAY_KNOWLEDGE`**（既定 `1`）: `0` で MCP ツール未登録・REST 404・新規会話での
  行作成も停止するキルスイッチ。`knowledge:backfill` CLI はこの変数を見ない（明示実行は
  常時可）
- **`knowledge:backfill` CLI**（`src/scripts/knowledge-backfill.ts` /
  `pnpm --filter server knowledge:backfill`）: Phase A（チャンク行の作成のみ。
  `PAGE_SIZE=200` の cursor ページングで冪等・再開可能、`teamexec_`/`crossquery_`/
  `askdesc_`/`raw_` 前置の ephemeral セッションは除外）＋ Phase B（embedding 生成、
  `EMBED_BATCH_SIZE=32`）の 2 段構成。フラグ `--user/--project/--since/--limit/--dry-run/
  --no-embed/--retry-failed`。コスト推定は文字数÷2 をトークン数とみなし
  text-embedding-3-small（1536 次元）の $0.02/1M tokens で算出
- **400/422 の個別リトライ**: embedding API がバッチ全体を入力起因エラー（400 または
  422、`isInputCausedEmbeddingError`）で拒否した場合は 1 件ずつ再試行し、失敗した 1 件のみを
  `failed` にする（バッチ全体を落とさない）。429/5xx は従来どおり `2^attempt` 秒バックオフで
  最大 3 回リトライ
- **オンライン経路**: `agent-manager.ts` の `handleAiOutput()` で AI メッセージ保存直後に
  `processTurnKnowledge(aiMessage.id)` を fire-and-forget で呼ぶ（既存の
  `processMessageFilesEmbedding` と同じ流儀、例外は握りつぶしログのみ）。
  `embedding-service.ts` に `generateEmbeddingVectors(texts, apiKey)` を追加し、OpenAI
  応答の `index` でソートして入力順を明示的に保証
- **実装時の判断**: ① `migrate dev`/`db push` が使えない制約から手書き DDL を正式経路とした
  ② `embedding` 列は Prisma 非対応型のため `bootstrap.sql` 側で管理し新規構築専用と明記
  ③ OpenAI キー未設定のユーザーはチャンク行自体は残し `embeddingStatus='skipped'` にして
  キー設定後に遡及可能にした ④ バックフィル実行中に `nohup` の `&&`/`&` 優先順位の罠で
  プロセスが二重起動した事故を Phase B 開始前に検知し片方を kill、重複・二重課金なしで収束
  させた（詳細は devlog 参照）
- テスト 855/855 PASS（既存 790 ＋ 新規 65。`knowledge-chunker`/`knowledge-rank`/
  `knowledge-wiring` の 3 ファイル）
- 全件バックフィル実施済み: Phase A `scanned=11511 created=11330 chunksCreated=13189
  skippedExisting=124 skippedIneligible=57`、Phase B `processed=10314 done=10314 failed=0
  skippedNoKey=2922`、送信 20,624,903 文字 / 推定 10,312,452 トークン / 推定コスト $0.2062
- DB 実測: `KnowledgeChunk` 13,336 行 / `done` 10,414 / `skipped` 2,922 / `failed` 0 /
  `count(DISTINCT sourceId)` 11,454 / `(sourceType,sourceId,chunkIndex)` 重複 0
- exec 中の Agent 自己更新で AI 子プロセスが kill され Session が active のまま固着する
  既知課題を `doc/issues.md` に起票（対策は未実装、次回以降の課題）
- **DB マイグレーション適用済み**（手書き DDL、`KnowledgeChunk` 15 列・索引 6 本）。
  稼働中サーバーは本サイクル実装時点では旧 dist のままのため `pm2 restart devrelay-server`
  要。Agent 側コード変更ゼロ（各機 `u` 不要）

### 社内オンプレ Windows Server 構築手順書を「既存稼働ホストへの相乗り」対応に改訂 (2026-10-10)

社内サーバー（Windows Server 2025）への `devrelay-server` 新規構築を検討する中で、実機調査
（導入先ホスト: 社内サイネージ IIS サイト + pm2 本番アプリ4本が稼働中、Node グローバル v24.15.0、
PostgreSQL 18.1 + pgvector 0.8.1 導入済み、Machine スコープにプロキシ env 設定済み）の結果を
反映し、`doc/onprem-windows-setup-guide.md`（2026-09-29 新設）を改訂した。

- 冒頭に「導入先が空きマシンでない場合の第一制約」節を新設。80/443 占有・既存 pm2・グローバル
  Node 共用の確認を公開方式決定より前段の必須チェックに位置付けた
- 公開方式を Caddy 専用（パターン A）と IIS + ARR 相乗り（パターン B）の 2 択に分離。
  パターン B では現行 `app.devrelay.io` Caddyfile ブロック（`/api/*` `/ws/*` `/mcp`
  `/.well-known/*` `/oauth/*` のプロキシ + SPA フォールバック）と同じ契約を IIS の
  `web.config` で再現する方針を追記（`.webmanifest` の MIME 登録・`Web-WebSockets` 機能の
  導入有無が W3SVC 再起動を伴う点も記載）
- `DEVRELAY_TESTFLIGHT=0` が必須な理由を補強: `testflight-manager.ts` が `pm2 start/delete/save`
  を実行するため、既存 pm2 デーモンに他の本番プロセスが登録されているホストでは
  `pm2 save` がその `dump.pm2` を意図せず上書きする恐れがある
- プロキシ節に dotenv の優先順位の注意を追加: `index.ts` の `dotenv/config` は既定で既存の
  `process.env` を上書きしないため、Machine スコープにプロキシが設定済みのホストでは
  `.env` に空値を書いても無効。NSSM の `AppEnvironmentExtra` で上書きする必要がある
  （Step 7 に手順を追加）
- `PUBLIC_URL` 未設定時の `https://app.devrelay.io` フォールバック、`prisma migrate deploy`
  禁止（migrations が schema.prisma より古く Organization/Notification 等が欠落）、
  `onlyBuiltDependencies` の定義競合、Node 新メジャー × Prisma 5.x の検証手順と
  side-by-side フォールバック、既存 DB インスタンス相乗り時の `connection_limit` 明示、
  Discord/Telegram トークンが env より DB（`UserSettings`）優先で保存されてしまう運用上の
  注意、LINE 未実装の訂正などを追加
- 実際の導入先ホスト向けに `.devrelay-output/` へ実作業用ランブック
  （`devrelay-setup-runbook.md`）・IIS 設定雛形（`devrelay-web.config`）・
  `.env` テンプレート（`devrelay.env.template`）の 3 点を出力
- コード変更なし（ドキュメントのみ）。ビルド・再起動不要

### Devin のスレッド跨ぎ文脈汚染（セッション ID 取り違え）の根治 (2026-10-08)

ユーザー報告「セッション管理がおかしい。Devin だけかな？スレッド A で会話中に B へ切替えて
会話すると A の内容を引きずる」を調査。スレッド分離の仕組み自体（`Session.agentScopeId` →
scope dir）は正常に動作しており、Claude（SDK の `session_id`）・Codex（`thread.started` の
`thread_id`）は自分の run が返した ID をそのまま保存するため取り違えが原理的に起きない。
**Devin だけ「今回のターンのセッション ID」を `devin list --format json` の
「working_directory 一致・`last_activity_at` 最新」1 件から推測していた**ため、以下の構造的
欠陥で他スレッドのセッション ID を誤って保存しうる状態だった:

1. フィルタが `working_directory` 一致のみ＝プロジェクト全体で、スレッド（`agentScopeId`）を
   識別する情報がどこにも無い
2. `last_activity_at` が ISO8601 文字列だと旧ソート比較器 `(b||0)-(a||0)` が `NaN` になり
   ソートが実質無効化される（JSON スキーマは Devin 公式ドキュメント未記載で数値保証なし）
3. 同一プロジェクトの複数スレッドが並行実行すると、先に close した側が相手の ID を拾う

破綻シナリオ: スレッド B の1通目は新規セッション（正常に見える）→終了時に `devin list` から
A のセッション ID を誤って B の scope dir へ保存→B の2通目で `-r <A の ID>` resume→A の
会話が丸ごと復元される、という報告どおりの動作を特定した。

- 新規 `agents/{linux,macos,windows}/src/services/devin-session-pick.ts`（外部 import ゼロ、
  3 OS byte-for-byte 同一の純関数）に判定を一本化。`pickDevinSessionId()`:
  resume ターンは今回のセッション ID が既知のため `devin list` を一切叩かない
  （`reason: 'resumed'`）。新規セッションのターンは spawn 直前に取得したスナップショットと
  close 後の結果の差分で「今回新しく現れた ID」を特定（`reason: 'newlyAppeared'`）。差分が
  取れない場合のみタイムスタンプ最新フォールバック（`reason: 'latestFallback'`、ISO8601
  文字列対応に比較器を修正）。差分が複数件なら `reason: 'ambiguous'` として保存を見送る
- `session-store.ts` に `listDevinSessionOwners()` を新設し、採用候補が既に別スコープに
  記録済みなら `reason: 'ownedByOtherScope'` として保存を見送る（誤った ID を固定化するより
  未保存のほうが安全——Devin は会話履歴を常にプロンプトへ注入するため文脈自体は維持される）
- `ai-runner.ts`: 旧 `execSync`（同期・最大10秒ブロック）を非同期化し、`close` ハンドラ自体も
  `async` 化。セッション ID の load/save ログに `(scope: ...)` を追記
- キルスイッチ `DEVRELAY_DEVIN_SESSION_PICK_LEGACY=1`（Agent 実行環境の環境変数）で旧実装に
  完全に戻せる
- `rules/project.md` の「`-r` resume は plan モード時のみ」という記載（#368 Phase2a で Devin が
  常に `dangerous` で起動するようになり現状と乖離していた）を訂正

新規テスト `devin-session-pick.test.mjs`（17ケース、3 OS 同一内容、ISO8601 文字列3件での
取り違えを再現する回帰ケース含む）。`pnpm build`（shared/agent/agent-macos/agent-windows）
green、クリーン実行時 linux1066/1066・macos630/630+skip1・windows149/149 green（フルスイート
内で秒単位タイムスタンプ衝突による既存 flake が散発するが本変更と無関係、windows は変更を
一時 stash してもflake再現を確認済み）、`devin-session-pick.ts` の sha256sum が3 OS で一致。
サーバー/WebUI/DB 無変更のため pm2 restart 不要。Devin を使っている機は各機で `u` が必須。
詳細: [devlog](devlog/2026-10-08_devin_thread_session_bleed.md)

### Agent 新規インストール / `u` 自己更新の pnpm install を --filter で絞る (2026-10-03)

新規インストール（`install-agent.sh`/`.ps1`）と自己更新（`u`）の `pnpm install` がワークスペース
ルートから引用符なしで実行されており、pnpm の仕様上「全プロジェクトの依存」を取得していた
（Agent の動作に無関係な Electron/Prisma/Vite/React まで含む）。実測: 全体 1073MiB・1153
パッケージに対し `agents/linux`+`shared` のみなら 304MiB・258 パッケージ（22.4%）。

- **install-agent.sh**: 既存の `$AGENT_PKG` を使い `--filter "${AGENT_PKG}..."` を frozen 段・
  フォールバック段の両方に付与
- **install-agent.ps1**: `$AgentPkg`/`$AgentFilter` を導入し install filter とビルド filter を
  単一ソース化。3 段フォールバック（lockfile固定+全体 → lockfile固定なし+全体 → filter付き）を
  「全段 filter 付き」の 2 段に変更（旧 tier3 は tier2 と同一コマンドになるため統合）。失敗時の
  人間向けヒントにも filter 付きコマンドを掲載
- **`u`（自己更新）の filter 化**: `agents/{linux,macos}/src/services/connection.ts` の
  Windows/bash 両経路（1 段目 + リトライ段）を filter 化。コマンド組み立てを新規
  `update-script.ts` の純関数 `buildPnpmInstallCommand()`（外部 import ゼロ、`AGENT_INSTALL_FILTER`
  定数と合わせて dist 直 import テスト可能）に切り出し。**リトライ段でも filter は外さない**
  （外すと失敗時にだけ全部入りに戻り、新規インストール側の絞り込みが初回 `u` で無効化される）
- `pnpm rebuild @homebridge/node-pty-prebuilt-multiarch`（ワークスペースルートで `-r` 無し実行）は
  元々カレント importer のグラフしか歩かないため今回の変更前後で挙動不変（既存の Windows
  conpty.node 手動フォールバックが実質的な担い手）。filter 付き install 後に filter なし install
  を走らせると全 workspace が入り直すこと（pnpm の既定動作）を確認した上で `u` 側にも filter を
  適用（= 既存の全部入り機で filter 付き `u` を実行しても、選択外パッケージの prune はされず
  ビルドも成功することを `/tmp` スクラッチクローンで実測）
- `agents/windows`、`apps/server`、`apps/web`、prisma、lockfile/package.json/workspace 定義は無変更

#### 検証
`/tmp` スクラッチクローンで `pnpm install --filter "@devrelay/agent..." --frozen-lockfile
--ignore-scripts` を実行 → `node_modules` 332MiB（electron/prisma/vite 0 件）・lockfile 無改変・
shared/agent build green・`node dist/index.js` 起動確認。6 workspace build green、
shared78/linux1048(+10)/macos612+1skip(+10、既存2件の flake は分離実行で再現しグリーン確認済み)。

#### 変更ファイル

| ファイル | 変更内容 |
|---------|---------|
| `scripts/install-agent.sh` | install 行に `--filter "${AGENT_PKG}..."` を追加 |
| `scripts/install-agent.ps1` | `$AgentPkg`/`$AgentFilter` 導入、3 段フォールバック→全段 filter 付き 2 段に変更 |
| `agents/linux/src/services/update-script.ts` | `buildPnpmInstallCommand()`/`AGENT_INSTALL_FILTER` 追加 |
| `agents/macos/src/services/update-script.ts` | 新規。linux 版と同じ関数 + `WIN32_AGENT_INSTALL_FILTER` |
| `agents/{linux,macos}/src/services/connection.ts` | `u` の pnpm install 呼び出しを filter 化 |

### 実行中 AI ターンの「停止」発見可能性改善 + SDK キャンセルの完了シグナル欠落修正 (2026-09-30)

社内ユーザー（TISA小倉さん / SalesForce-SUN プロジェクト）から「別プロジェクト向けの質問を誤って
Devin に投げてしまったが、止め方が分からず8分待った」という改善要望を受けて調査した。

- **調査結果**: 停止コマンド `k`/`kill`（`command-handler.ts` の `handleKill()`）は既に実装済みで
  実際に機能する（実測で Claude SDK 経路のキャンセルを確認済み）ことが判明した。欠けていたのは
  「止め方の発見可能性」のみ

**Phase 1（発見可能性改善、Agent 側変更ゼロ）**
- **WebUI 停止ボタン**: `ChatPage.tsx` の `ProgressIndicator`（「🤖 処理中... (Ns)」表示）に停止ボタンを
  追加。誤クリック防止のため DevRelay の「2回連続で確認」流儀（`x`/`u` と同型）をボタン内で再現
  （1回目クリック=武装、6秒放置で自動解除、2回目クリックで `k` を送信）。判定ロジックは
  `apps/web/src/lib/cancel-request-rules.ts` に外部 import ゼロの純関数として切り出し
  （`resolveCancelPhase`/`decideCancelClick`）。**設計上の要点**: `k` 直後、Agent の kill ラダー
  （term→10s→force→20s強制確定）により進捗表示は最大30秒再出現しうるため、「停止要求中」の状態は
  `ProgressIndicator` のコンポーネントローカル state ではなく `Tab.cancel`（親の React state）に
  持たせ、`sessionId` 照合で無効化する設計にした（アンマウント/再マウントで消えないように）
- **進捗ボックスへの案内行**: Discord/Telegram の進捗ボックス（60秒経過後）に
  「💡 停止するには `k` を送信してください」を表示。WebUI は停止ボタンがあるため対象外
  （`session-manager.ts` の `formatProgressMessage()` に `options.cancelHint` を追加、
  判定は新設 `apps/server/src/services/progress-cancel-hint.ts`）。キルスイッチ
  `DEVRELAY_PROGRESS_CANCEL_HINT`（既定 `1`）
- **ヘルプの位置改善**: `getHelpText()`（ja/en）で `k` を「その他」最下部から「実行中の停止」の
  専用ブロックへ昇格
- **Agent オフライン時の沈黙を解消**: `handleKill()` に `isAgentConnected()` チェックを追加。
  従来は Agent オフライン時に `server:ai:cancel` が届かず `agent:ai:cancelled` も永久に来ないため、
  ユーザーに何のフィードバックも返らなかった（`rules/project.md` #157「キャンセルは実際に止められた
  かを正直に報告する」に反していた既存の穴）

**Phase 2（Agent 側、実測で新たに発見したバグの修正）**
- 実装前の実機テストで「⛔ AI プロセスをキャンセルしました」の直後に「Error: Claude Code process
  aborted by user」という失敗風のメッセージが表示される事象を発見。調査の結果、ユーザーキャンセル
  （`AbortController.abort()`）による `AbortError` は `sendPromptToAiSdk()` の `catch` ブロックの
  汎用エラー分岐に落ち、①既に何か出力済み（`fullOutput.length > 0`）の場合は完了シグナル
  （`isComplete=true`）が一切送られず進捗トラッカーがハードタイムアウト（150分）まで残り続ける、
  ②出力ゼロの場合は完了シグナルは送られるが `formatAiErrorMessage()` により失敗風の文言が DB に
  永続化される、という2つの実害があると判明
- `agents/{linux,macos}/src/services/ai-runner.ts` に `userCancelRequested: Set<string>` を新設。
  `cancelAiSession()` の SDK abort 分岐で登録し、`catch` の先頭（`loopGuardAborted`/`bgIdleTimedOut`
  と同列）で判定して `onOutput('', true, ..., 'aborted')`（出力ゼロ時は「(Cancelled by user)」）を
  明示送出するよう修正。`finally` でも次ターンへの誤伝播防止のため必ず delete する
- **ギャップとして提示されていた Windows Agent の SDK キャンセル未対応は非該当と判明**: 調査の結果、
  Windows Agent は Claude を Agent SDK の `query()` ではなく CLI 直接 spawn（`-p --output-format
  stream-json`）で実行しており、そもそも SDK 側の `AbortController` 概念が存在しない。キャンセルは
  Devin/Codex と同じ汎用 kill ラダー（`session.requestKill`）で既にカバーされているため対応不要
- 検証: `pnpm build`（全7パッケージ）green、`apps/web/dist` の CJS 混入チェック 0 件、
  shared70/server783(+8)/web540(+16)/linux1038/macos601+1skip 全 green

### スレッド切替時に前スレッドの「処理中...」進捗が残るバグ修正 (2026-09-30)

ユーザー報告「あるスレッドで質問中、スレッド新規で別の質問をしようとしたら元のスレッドで聞いてた内容が
出てきた」を調査し、実装した。添付スクショと実 DB 調査（新規スレッドが Message 0 件なのに右ペインには
元スレッドの「処理中...(158s)」だけが表示されていた）で再現・確認済みの実バグ。

- **真因**: WebUI classic（`ChatPage.tsx`）の進捗表示は `Tab.progress` というタブ（projectId）単位の
  state で、スレッド（sessionId）単位ではない。スレッド切替・新規作成の唯一の入口
  `switchTabToThread` は `messages` を空にする一方 `progress`/`completed` のクリアが漏れており、
  `ProgressIndicator` がクライアント側のローカル 1 秒タイマー（WS 切断中もカウント継続する設計）で
  秒数を刻み続けるため、切替後も前スレッドの進捗表示が秒数だけ増え続けて見えていた。旧スレッド完了時の
  `web:response` は sessionId 不一致で drop されるため、一度残った進捗は自然には消えない
- **第 2 経路**: WS 再接続時の進捗復元（`platforms/web.ts` の `getActiveProgressForChatId` 呼び出し）が
  `sessionId` を payload に含めておらず、クライアントの fail-open ゲートを素通りして無関係なスレッドの
  進捗が貼り付く経路も存在した
- **修正**: `apps/web/src/lib/thread-switch-rules.ts` に `buildThreadSwitchPatch()` 純関数を新設し
  `progress: null, completed: false` を含む単一の真実に統一。`ProgressIndicator` に
  `key={activeTab.sessionId}` を付与。サーバー側は `getActiveProgressForChatId` が `sessionId` を返すよう
  拡張し復元 payload に追加。あわせて `packages/shared/src/types.ts` の `ServerToWebMessage` 型が
  実装済みの `sessionId`/`title`/`agentScopeId` フィールドを宣言していなかった型ドリフトも解消
- **別件で発見（今回は対応せず）**: ツール承認のフォールバック配信（`broadcastWebRawMessage`）が
  `webClients` 全件に無条件送信しており userId の絞り込みが無い。複数ユーザー運用時に他ユーザーの
  ブラウザへ承認カードが表示されうる懸念があり、別サイクルで扱う
- 検証: `pnpm build`（全 7 パッケージ）green、`apps/web/dist` の CJS 混入チェック 0 件、
  server774/web524(+6)/shared70 全 green

### 社内オンプレ移設基盤整備（Windows Server ネイティブ対応） (2026-09-29)

「devrelay を社内へ引っ越そうか」という相談を受けて調査・実装した。現行 `devrelay.io`（VPS）は
個人利用としてそのまま残し、社内は**別インスタンス・別 DB として新規構築**する前提。

- **調査で判明**: testflight（`sudo`/`pm2`/`systemctl reload caddy`/`/etc/caddy/sites.d` 前提）と
  DevRelay Sites（`ss`/`ps`/`/etc/passwd`/`/proc`/inode 依存）の 2 機能を除けば、`apps/server/src`
  の Linux 依存はほぼゼロで、残るシェル実行は `pm2 restart`/`pm2 pid` の 2 箇所のみ。
  Windows Server ネイティブ稼働が現実的と判断（Hyper-V 等の VM は不要）
- **`services/proxy-dispatcher.ts` 新設**: `HTTPS_PROXY`/`HTTP_PROXY`/`NO_PROXY` を解釈し、
  設定時のみ undici の `ProxyAgent` を globalDispatcher に登録。社内プロキシ経由でのみ外部
  HTTPS（OpenAI/Anthropic/Gemini SDK・Google OAuth）に出られる環境向け。未設定なら何もしない
- **サービス制御コマンドの env 化**: `routes/api.ts` の `pm2 restart/pid` を
  `DEVRELAY_SERVICE_RESTART_CMD`/`DEVRELAY_SERVICE_STATUS_CMD` で上書き可能に（既定値は現行の
  pm2 コマンドのまま。status 判定はカスタムコマンド時のみ終了コード判定に切替）
- **`prisma/bootstrap.sql` 新設**: pgvector 拡張と `MessageFile`/`AgentDocument` の `embedding`
  カラム・ivfflat 索引は `prisma/migrations/` に含まれておらず（手作業適用の履歴）、新規 DB では
  再現できなかった。冪等な SQL として切り出し、`pnpm db:bootstrap` で適用。**現行本番 DB に実適用し
  差分ゼロ（`already exists, skipping`）を確認済み**
- **`DEVRELAY_TESTFLIGHT=0` キルスイッチ新設**: testflight は WebUI のチャット欄からも到達可能
  （dead code ではない）ため、無効化しないと Windows 上で `sudo` 等の意味不明なエラーが露出する
- **副産物のバグ修正**: `services/sites/access-aggregator.ts` の `void rebuild().then(...)`/
  `void tick()` に `.catch` が無く、想定外の reject で unhandled rejection によりプロセスが落ちる
  実バグを発見・修正（既定 ON の経路のため現行 VPS 側にも有効な修正）
- **`index.ts` の graceful shutdown を `SIGTERM`/`SIGBREAK` にも対応**（Windows サービス化で
  必要。従来は `SIGINT` のみ）
- **`.env.example` を全面刷新**し、実際に使われているキー（`SETTINGS_ENCRYPTION_KEY` 等）を反映。
  従来 CLAUDE.md に誤記載だった `ENCRYPTION_KEY` を正しい変数名 `SETTINGS_ENCRYPTION_KEY` に訂正
- **`doc/onprem-windows-setup-guide.md` 新設**: DB 作成・pgvector 有効化・`.env`・
  Caddy for Windows・NSSM でのサービス化・Agent 配布までの 8 ステップ手順書
- Agent 側（`agents/*`）はコード変更不要。接続先サーバー URL はトークンに埋め込まれる仕組み
  （`packages/shared/src/token.ts`）のため、社内 WebUI で発行したトークンを使うだけで社内サーバーを向く
- 検証: `pnpm build`（全 7 パッケージ）green、`node --test tests/` が 774 件 green
  （ベースライン 762 + 新規 12）

### Devin 料金可視化 Phase2-3 — ATIF 実キー修正 + 単価構造化 + Conversations コスト列 (2026-09-29)

「devinって料金の可視化ってできそう？」という質問を調査し、実装した。

- **Devin の実額（ACU）は Enterprise 契約限定**: ACU 取得系 API は全て `/v3/enterprise/`
  配下で service user token が必要。ユーザーの契約は Team プランのため対象外と判断
  （Phase4 として拡張余地のみ残す）。self-serve/Team は「included quota + 超過分は
  API pricing」のため、トークン数 × 公開単価が実課金の良い近似になる
- **バグ根治**: `extractAtifUsage()` が想定していたキー名（`total_input_tokens` 等）が
  実機に存在せず常に 0 埋めになっていたことが Devin のトークン数が全ゼロだった根本原因。
  `devrelay-ask-member` で Devin 接続機（`tisa-lenovo/lfuser` の `Lafit`）へ読み取り専用の
  調査を依頼し、実機の ATIF エクスポートから実キー名（`total_prompt_tokens`/
  `total_completion_tokens`/`total_cached_tokens`）を確認。既知キーが1つも見つからなければ
  0 埋めせず `null` を返すよう修正（「$0.00 に見える嘘のコスト行」の根絶）。あわせて
  `durationMs` 欠落バグ（Devin 経路のみ Conversations の Duration が常に「-」だった）も修正
- **`AiUsageData.tool` フィールド追加**: `Session.aiTool` は `l` コマンドでセッション横断に
  上書きされる可変値のため信用できない（過去の Devin セッションに Claude 時代の行が混入する
  事故が実 DB で確認済み）。以後のターンには実行時点のツールを明示保存する
- **単価構造化**: 新規 `packages/shared/src/model-pricing.ts`。`AI_MODEL_CATALOG` の構造は
  一切変更せず、description の `$a/$b/$c per MTok` 表記を機械可読な構造体として複製
  （二重管理はテストで数値一致を検査）。DB 実測15種のモデル ID 正規化、未知モデルへの
  単価 fallback は一切なし。cache-write 単価は Claude の実データ校正（実 `costUSD` の
  残差から入力単価 × 1.25 と逆算確認）を採用
- **表示**: `/api/conversations` に `costUsd`/`costSource` を追加、`ConversationsPage.tsx`
  に Cost 列（推定値は `~$0.42` とチルダ表記、単価不明は `$0.00` ではなく `-`）。
  副産物として、優先順位1位の Claude SDK 実額（`modelUsage[model].costUSD`、累計
  $59,625.64 相当、9月単月で $45,037.42）も同じ列に可視化されるようになった
- **スコープ外**: 専用 `/cost` ダッシュボード・日別バーチャート等はユーザー指示
  （「Devinだけでいいよ」）により見送り。Devin Enterprise API 連携（実 ACU 取得）は
  契約が Team プランのため対象外（`CostSource` に `'enterprise'` を予約済み）
- テスト: 新規 `model-pricing.test.mjs`（17件）、`devin-atif.test.mjs`（linux/macos）に
  3件追加。shared 70/70・server 762/762・web 518/518・linux 1038/1038・
  macos 601/602+1skip すべて green。6 workspace build green

反映: `pm2 restart devrelay-server` 必須。**Devin 接続機のみ各機 `u` 必須**
（`agents/{linux,macos,windows}` の `devin-atif.ts`/`ai-runner.ts` を変更したため）。
DB マイグレーション不要。

詳細: `doc/devlog/2026-09-29_devin_cost_visualization.md`

### Devin モデルカタログ更新 — Claude Opus 5.5 対応 + 実測リフレッシュ (2026-09-28)

WebUI モデル選択ドロップダウンの画像添付を受け「devinのモデル一覧だけど更新できる？opus5.5とか
使いたいな」という依頼を調査・実装した。添付画像は Codex CLI 見出しの上に開いた **Devin CLI** の
ドロップダウンだったため、まず対象の取り違えを訂正した（`AI_MODEL_CATALOG.devin`、旧13件）。

- **実測方法**: この機体に Devin CLI は無いため、唯一 Devin が入っている
  `tisa-lenovo/lfuser`（Windows）へ `devrelay-ask-member` で読み取り専用の調査依頼を送信。
  devin `3000.6.14` で前サイクルには無かった **`devin models list --format json`** サブコマンドの
  存在を発見し、52 ファミリー全量を実測した
- **重要な発見**: ローカルの `%LOCALAPPDATA%\devin\cli\model_configs_v5.*.bin` キャッシュ
  （9/7 fetch）には Claude Opus 5.5 が含まれておらず、古い。`devin models list` は実行時にサーバから
  最新一覧を取得しており、そちらが正（キャッシュを実測の根拠にしてはいけない、と `rules/project.md`
  に明記）
- **Claude Opus 5.5 は実在**: family slug `claude-opus-5.5`、UID
  `claude-opus-5-5-{low,medium,high,xhigh,max}`（+`-fast` 版）、$4/$0.2/$20 per MTok・1M ctx
- **エイリアス解決先の無警告シフトを発見**: `opus` が Claude Opus 5 → **5.5**、`gpt` が
  GPT-5.6 Sol → **GPT-6 Sol**、`gemini` が → **Gemini 3.8 Flash** へ移動していた。ユーザーから
  「gpt-6-sol は？」と指摘を受け、**エイリアス（最新追従）と、その解決先 family slug（世代固定）を
  対で載せる**方針に設計を修正した（片方だけだと自動追従派は気づかず単価が変わり、固定派は新モデルに
  永久に届かない）
- `packages/shared/src/constants.ts`: `AI_MODEL_CATALOG.devin` を 13件 → **24件**へ更新
  （**削除は0件**、旧13件は全て今も Active）。新規12件: `claude-opus-5.5` / `claude-opus-5` /
  `claude-sonnet-5` / `claude-haiku-4.5` / `gpt-6-sol` / `gpt-6-astra` / `gpt-6-luna` /
  `gpt-5.3-codex` / `gemini-3.8-flash` / `swe-2` / `deepseek-v4.1-flash`（+ 既存エイリアス4件の
  ラベルに「（最新追従）」を追記）
- Devin は catalog の値を `--model` に素通しするだけのため、Claude の時のような Agent 側 SDK
  バージョン依存は**無い**（`agents/{linux,macos,windows}/ai-runner.ts` は変更不要）
- `rules/project.md` の Devin 実測節に、`devin models list --format json` が正であること・
  ローカルキャッシュを根拠にしないこと・エイリアス対の設計方針を追記
- テスト: shared 53/53・server 762/762・web 518/518 すべて green。6 workspace build green。
  `git diff --stat -- apps/ agents/ prisma/` は空（想定どおり `packages/shared` + `rules/` のみ）

反映: `pm2 restart devrelay-server` 必須。各マシンの `u` は不要（Devin の `--model` は素通しのため）。
DB マイグレーション不要。

詳細: `doc/devlog/2026-09-28_devin_model_catalog.md`

### DevRelay MCP に ask_project / get_answer / cancel_submission を追加 (2026-09-26)

チャッピー（GPT-Live + DevRelay MCP、PAT 認証）から各プロジェクトの AI エージェントに質問できる
経路が無かった問題を解消。既存 8 ツール（list_projects 等）に加えて 3 ツールを追加した。

- **ask_project**: プロジェクトへ読み取り専用の質問を送る非同期ツール。すぐに `askId` を返し、
  承認フロー（approve_implementation）には乗らない。`Session.kind='question'` として記録し、
  `planTurnId` は採番しない（exec への 2 重防御）
- **get_answer**: `askId` の状態（queued/running/answered/failed/cancelled）と回答を取得。
  `role='ai'` の Message は完了時にしか作られないため、部分テキストを完了扱いすることは
  構造的に起きない
- **cancel_submission**: 未承認の submission/質問を取り消す。承認済み・実行中/完了済みのものは
  拒否（人間判断: exec を途中で切ると作業ツリーが半端に壊れるため安全側に倒した）。既に取消済みは
  エラーではなく冪等成功として扱う
- **読み取り専用の強制**: claude（Agent SDK）・codex（CLI `sandbox_mode="read-only"`）は権限
  レベルで構造的に強制されるが、devin・gemini・`Project.terminalMode` は強制できない。人間判断に
  より AI の差し替えは行わず、そのままの AI で実行しつつ、強制できない経路には質問プロンプトの
  先頭に固定の禁止文を付与する。応答には常に `readOnlyEnforced`（true=権限で強制、false=
  プロンプト指示のみ）を含める
- **DB**: `Session` に `kind`（'question' | null）・`cancelledAt` を追加（どちらも nullable、
  バックフィルなし）
- **レート制限**: `/mcp` 初のレート制限を ask_project にのみ導入（プロジェクトあたり 8 件/5分、
  ユーザー全体 20 件/5分、同時実行 1 件。既存 ask-member の実績値を流用し、既存 8 ツール・
  crossquery_/teamexec_ の集計には無関係）
- **キルスイッチ**: `DEVRELAY_MCP_ASK`（既定 `1`。`0` で ask_project/get_answer の登録自体をやめる。
  cancel_submission と既存 8 ツールには影響しない）
- Agent 側のコード変更はゼロ（既存の wire フィールドのみ使用）。各機の `u` は不要、
  `apps/server` の `pnpm build` + `pm2 restart devrelay-server` のみで反映される
- 新規: `apps/server/src/services/ask-guard.ts`（外部 import ゼロの純関数群）。
  `submission-guard.ts` の `evaluateApproveGuard` に `cancelled`/`questionNotApprovable` の
  2 判定コードを追加（既存 5 コードの判定順・文言は不変）。テスト: server 736件・web 518件 green
  （詳細: `doc/devlog/2026-09-26_140132.md`）

### exec ターンで Write/Edit/Bash が承認待ちのまま失敗する不具合の根治 (2026-09-26)

testflight test010 の exec で「Write/Edit/Bash 経由の python3/pm2/curl が全滅、Read/echo/ls/grep/cat
は動く」という報告を調査し、根本原因を特定・修正した。

- **根本原因**: `agents/{linux,macos}/src/services/ai-runner.ts` が Claude Agent SDK を
  `query({ prompt: <string>, ... })`（`prompt` が文字列）で呼んでいた。SDK
  （`@anthropic-ai/claude-agent-sdk` 0.3.282）は文字列 prompt を受け取ると `isSingleUserTurn = true`
  を立て、**最初の `result` メッセージを受信した瞬間に CLI サブプロセスへの stdin を閉じる**
  （`transport.endInput()`）。この stdin は CLI がツール承認（`can_use_tool`）をホストへ問い合わせる
  唯一の応答経路でもある。2026-09-20 の `840d1e4`（バックグラウンド Agent 対応）以降、DevRelay は
  「途中 result」（bg task 稼働中／`--resume` 直後の空 result）を終端とみなさず
  `decideResultDeferral()` で延期して読み続けるため、**stdin が閉じた状態でターンが続行**され、
  以降 Write/Edit や許可リスト外の Bash コマンドが `Tool permission request failed: AbortError:
  Stream closed` で失敗していた。Read や読み取り専用 Bash（echo/ls/grep/cat）は SDK/CLI 内の
  安全判定で `canUseTool` 到達前に許可されるため動いて見えていた
- **実機証拠**（`~/.devrelay/logs/agent.log`・DB）: 成功 exec は延期0件・`Auto-approved`27件、
  失敗 exec は `--resume` 直後の `emptyResult` 延期発生後 `Auto-approved` が**0件**（Write/Bash
  呼び出しは多数あるのに）。`ToolApproval` テーブルにも該当セッション行は0件（サーバー往復以前に
  CLI↔SDK 間のコントロールチャネルが死んでいたことを裏付け）。二重起動・WS 切断・サーバー側承認
  タイムアウトはすべて否定した
- **修正**: SDK には「stdin を閉じない」オプションが無いため、`prompt` を「ターン完了
  （`release()` 呼び出し）まで完了しない `AsyncIterable`」に差し替える新規モジュール
  `agents/{linux,macos}/src/services/sdk-prompt-stream.ts`（外部 import ゼロ、byte-identical）を
  追加。`ai-runner.ts` の `query()` 呼び出しと `finally` 節（`release()` + 二重防御の
  `close()`）を変更した。診断性向上として `canUseTool` 初回到達ログと、延期ログへの
  `inputStreamHeldOpen=true` 追記も行った
- `agents/windows`（SDK の `query()` を直接呼ばない）と `apps/server`（原因は Agent 側のみ）は無変更
- テスト: 新規 `sdk-prompt-stream.test.mjs`（8ケース、linux/macos byte-identical）追加。
  `agents/linux` 1035/1035 green、`agents/macos` 598/599 pass + skip1（フルスイートで1回
  `handle-conversation-clear.test.mjs` が既知 flake で落ちたが単体・再実行では毎回 green、本変更とは
  無関係と特定）。6 workspace build green
- 副次発見（コード変更なし）: 調査時点で `devrelay-server` が `551f467`（Opus 5.5 対応）より古い
  プロセスのまま稼働しており、`running code is stale` を繰り返し出力していた。今回の原因ではないが
  別途 `pm2 restart devrelay-server` が必要
- 反映: `apps/server` 無変更のため本修正自体に `pm2 restart devrelay-server` は不要。適用には
  commit + push → 影響機（特に test010 が動くマシン）で `u` が必要。DB マイグレーション不要

詳細: [devlog](devlog/2026-09-26_100917.md)

### Claude Opus 5.5 対応 — カタログ追加 + SDK バンプ + raw-completion 前方一致修正 (2026-09-25)

WebUI モデル選択ドロップダウンの画像添付を受け「opus5.5 対応できる？」という依頼を調査・実装した。
公式 Models overview（`platform.claude.com/docs/en/about-claude/models/overview.md`）を実測し、
Claude Opus 5.5（`claude-opus-5-5`、$4/input MTok・$20/output MTok、文脈1M/出力128K、adaptive
thinking 常時、既定 effort=`medium`）の実在を確認した。

- **カタログ追加だけでは動かないことを実機で先に実証**: 現行 SDK `0.3.278`（同梱 Claude Code
  2.1.278）で `query({model:'claude-opus-5-5'})` を実行すると
  `API Error: 400 Claude Code 2.1.278 does not support this model; version 2.1.280 or newer is required`
  で明示的に拒否される。`rules/project.md` の「フル ID は CLI 更新不要で使える」という設計判断は
  #353（Claude Fable 5.1）に続き**2度目**破れた
- `packages/shared/src/constants.ts`: `AI_MODEL_CATALOG.claude` に `claude-opus-5-5` を
  `claude-fable-5-1` の直後に追加。**削除は0件**（Fable 5/Opus 5/Opus 4.8 は legacy 扱いに移ったが
  引き続き Active のため）。新モデル追加時は実機で `query()` を試すべきという注意を JSDoc に追記
- `@anthropic-ai/claude-agent-sdk` を `0.3.278` → `0.3.282`（同梱 Claude Code 2.1.282）へバンプ
  （root / `agents/linux` / `agents/macos` の3箇所、キャレット無し完全固定）。
  `sdk-version.test.mjs` の `MIN_CLAUDE_CODE_VERSION` を `2.1.251` → `2.1.280` へ引き上げ。
  ソース変更は発生せず（サイクル SDK-1/SDK-2 と同じ設計がバンプを吸収）
- raw-completion のモデル名解決ロジック（server `raw-completion-response.ts` の
  `findModelUsageKeyMatchingRequest()`、agents/linux・macos `raw-completion-mode.ts` の同名関数）が
  単純な `startsWith()` 前方一致だったため、`claude-opus-5` 指定時に `claude-opus-5-5`（別モデル）へ
  誤マッチしうる問題を発見・修正した。前方一致を `-YYYYMMDD`（日付スナップショット接尾辞）の場合の
  みに限定する `isDateSnapshotSuffix()` を新設（実害は表示のみで優先度1の `usageData.model`/
  `lastAssistantModel` が通常勝つため発生頻度は低いが、Opus 5.5 登場で初めて顕在化する曖昧さ）
- バンプ前後の実機スモークで `claude-opus-5-5` が拒否→成功に切り替わることを確認し、
  `claude-fable-5-1` の非退行も確認した
- テスト: `packages/shared` 51/51・`apps/server` 682/682（raw-completion 系のみ再実行でも
  56/56）・`agents/linux` 1025/1026（1件はフルスイート内でのみ発生する既知 node:test ランナー
  IPC flake と特定、単体実行では3/3連続 green、新規テストは53/53 green）・`agents/macos`
  590/591 + skip1・`apps/web` 512/512（安全確認のため追加実行）すべて green。6 workspace
  build green、linux/macos の byte-identical 維持を確認
- 反映: `apps/`/`packages/` に変更ありのため `pm2 restart devrelay-server` 必須、各マシンで `u`
  必須（SDK バンプ本体＋raw-completion 修正の適用）。DB マイグレーション不要

詳細: [devlog](devlog/2026-09-25_123500.md)

### raw-completion: effort 指定と Agent 側打ち切り時の abort (2026-09-25)

dangou-card から `claude-opus-4-8`/`claude-sonnet-5` を raw-completion で呼ぶと thinking が
9,000 トークン超まで伸び `AGENT_TIMEOUT_RATIO`(0.9) を超過して 504 になり、かつ 504 後も
Claude Code が裏で最後まで走ってサブスク枠を空費する問題への対策。

- **effort 指定**: `POST /api/agent/raw-completion` に任意の `effort`（`"low"|"medium"|"high"|"xhigh"|"max"`）
  を追加。Claude SDK `Options.effort` / Codex `-c model_reasoning_effort="<値>"` へそのまま渡す
  （`raw-completion-ai.ts` の `resolveRawEffort()`/`decideRawEffortGate()`、Agent 側
  `raw-completion-mode.ts` の `buildRawSdkOverrides()`、`raw-codex-mode.ts` の `buildRawCodexArgs()`）。
  未指定なら payload にキー自体を乗せず既定値・既存呼び出し元の挙動は不変。不正値は `400 invalidEffort`
- **capability `raw-completion-effort`**: `effort` 指定時のみ Agent の capability 申告を要求し、
  未対応の旧 Agent は 400 で弾く（自動フォールバック禁止、codex ゲートと同じ設計）
- **Codex の effort 対応表（実機プローブ確定）**: Codex CLI はローカル検証せず値を API へ素通しする。
  `-c model_reasoning_effort="<不正値>"` を実行し API の `invalid_enum_value` エラーから許容値を確定
  — `none`/`minimal`/`low`/`medium`/`high`/`xhigh`/`max`。SDK の5値はこの部分集合のため恒等写像で渡す
  （#311 にあった「`ultra` も選べる」という記述は実機で誤りと判明）
- **打ち切り時 abort**: Agent 側タイムアウト（`connection.ts` の `handleRawPrompt`）発火時、504 相当の
  結果を送った直後に `cancelAiSession(sessionId)` を呼び、実行中の SDK query を実際に abort する
  （`raw-completion-mode.ts` の新設 `onRawTimeout()`）。`activeSdkAborts`（`ai-runner.ts`、#355）が
  raw 経路も含め既に sessionId で登録済みだったため、新しい配線は不要だった。Codex 経路は元々
  SIGTERM→5秒→SIGKILL のエスカレーションを持つため変更していない
- linux/macos Agent 両方に同一実装（Windows は raw-completion 自体が未実装のため対象外）
- テスト: server 12件追加（`resolveRawEffort`/`decideRawEffortGate`）、linux/macos 各 10 件追加
  （`buildRawSdkOverrides` の effort 分岐・`onRawTimeout`・`buildRawCodexArgs` の effort 分岐）。
  既存テスト全件 green（shared 50・server 688・linux 1036・macos 599+skip1・windows 132・web 512）
- 実機 E2E（thinking トークン削減の実測）は本サイクルでは未実施（push 禁止のため Agent 側の反映
  手段が無い）。反映・検証手順は devlog 参照
- commit のみ、**push とデプロイはしていない**（本番サーバー上のため）。ビルド完了、
  `apps/server`/Agent 変更のため反映には `pnpm build` 済みの内容の push → `pm2 restart devrelay-server`
  → 対象 Agent で `u` が必要

詳細は devlog（[2026-09-25](devlog/2026-09-25_082344.md)）参照。

---

### DevRelay Sites Phase 1-B — 公開サイトのアクセスログ集計と全 34 host への展開 (2026-09-23)

Phase 1-A の read-only discovery に続き、公開サイトの Caddy access log を実際に集計して
`/sites`（管理者限定）でトラフィックを可視化する Phase 1-B を実装・本番展開した。

- `/sites` の一覧・health に加え、アクセス解析（今日・7 日・30 日の PV / UU、Top paths、
  Referer、UTM、bot 比率、4xx / 5xx、集計の coverage 表示）を追加
- access log aggregator（`apps/server/src/services/sites/access-aggregator.ts` 等）: cold scan +
  fd 保持 tail + rotation / gz 二重計上防止 + byte budget によるログ追跡、day bucket は
  **JST 固定**（`SITES_TIME_ZONE`）で算出。UU は `sha256(secret|date|host|ip)` 先頭 16hex
  （host を含むため site 間で合算不能）。404 等の非 2xx/3xx は PV に数えない
- polling ログ削減: ゲームの state polling エンドポイントを Caddy `log_skip` で除外
  （実測 polling 行 100% 削減・bytes 87.93% 削減、PV/UU/Referer/UTM は維持）
- 自ヘルスチェック除外: DevRelay 自身の health checker（UA `DevRelay-Sites/1.0`）のログ行を
  **UA 完全一致 1 条件のみ**で除外（path を条件に混ぜるとトップページの実 PV まで巻き込み、
  前方一致だと検証専用 UA も巻き込むため、実測で確定した設計）
- retention: `roll_size 64MiB` / `roll_keep 12` / `roll_keep_for 1440h`（aggregator の
  cold scan byte budget から逆算して確定）
- 本番展開は 4 段階: W1 pilot（1 host）→ W2 固定 21 host 一括 rollout → W3 特殊構成 9 host
  （snippet import 順の是正・クエリ経由の資格情報が乗る host への `log_skip` 追加）→
  W4 最終 3 host（pixblog.net / ribbon-re.jp / www.ribbon-re.jp、既存の独自 logger を
  Sites 共有 snippet へ統合）
- 安全装置（`apps/server/scripts/sites-enable-access-log.ts`）: backup manifest 方式
  （batchId 完全一致・sha256 drift 検出）、適用状態の冪等ガード（already-applied /
  inconsistent を eligibility 判定より先に検出）、`--rollback`、`--verify-mirror`
  （本番非接触の `/tmp` ミラーで適用後の構造を事前検証）、`--no-reload`
- 最終形: **host 34 / Sites logger 33 / health matcher 33 / 1 host = 1 logger**、
  Phase 1-B の Caddy reload 累計 **6 回**、`MainPID` / `NRestarts` は一連の作業を通じて不変、
  既知の regression なし
- 既知の未対応（Sites の実装起因ではない）: `game001.devrelay.io` 等 backend 未起動による
  既存 502/404、`/status` を `/sites` へ誘導する UX、ribbon / pixblog の legacy log の将来的な削除
- 詳細は devlog（[Phase 1-A](devlog/2026-09-22_211641.md)、[B2-0](devlog/2026-09-23_011126.md)、
  [B2-1](devlog/2026-09-23_102411.md)、[B2-2 Rollback](devlog/2026-09-23_120714.md)、
  [B2-3](devlog/2026-09-23_124036.md)、[B2-4](devlog/2026-09-23_133642.md)、
  [pre-W2 Safety Fixes](devlog/2026-09-23_141015.md)、[W2 Rollout](devlog/2026-09-23_144518.md)、
  [W3 Rollout](devlog/2026-09-23_155800.md)、[W4 Rollout](devlog/2026-09-23_180700.md)）

### DevRelay Sites Phase 1-A — 公開 site 骨格（read-only discovery） (2026-09-22)

DevRelay が公開している Web サイト（Caddy 配下の testflight 等）を一覧化・監視する「DevRelay Sites」の
Phase 1-A を実装。Caddy 設定変更・アクセスログ導入（Phase 1-B）は対象外とし、**Caddy Admin API・ss/ps・
`/etc/passwd`・既存 DB（TestflightService/Project/Machine）・外向き HTTP GET だけ**で完結する骨格のみ。

- 新規 `apps/server/src/services/sites/`: `caddy-inventory.ts`（Admin API JSON からの host/upstream/root/
  ログ有無抽出）、`process-probe.ts`（`ss -Hltne`/`ps`/`/etc/passwd` パーサ、sudo 不使用）、`git-probe.ts`、
  `site-resolver.ts`（突合ロジック。DB import ゼロの純粋関数として分離し `node --test` から直接検証可能）、
  `site-inventory-service.ts`（Prisma/fs/execFile を使う I/O 層、60 秒キャッシュ）、`health-checker.ts`
  （60 秒周期ヘルスチェック、`DEVRELAY_SITES_HEALTH=0` で無効化可）
- 各値は `Evidence<T>`（確定/条件付き/推測/不明の 4 段階信頼度 + 出どころ）でラップし、directory は
  「登録上（TestflightService.directory）/ runtime 推定（cwd or ps args）/ Project 候補一覧」を分離表示
- 新規 `GET/POST /api/sites*`（`requireSystemAdmin` 限定、既存 `/api/services/status` と同じ流儀）、
  WebUI `apps/web/src/pages/SitesPage.tsx`（`/sites`、管理者のみナビ表示）
- **実機で発見した注意点**: Node の組み込み `fetch()`（undici）は Caddy Admin API 呼び出し時に既定で
  空の `Origin:` ヘッダを送り `client is not allowed to access from origin ''` として 403 で弾かれる
  （`curl`/`http.get` は通る）。`fetchCaddyInventory()` で明示的に `Origin: http://127.0.0.1:2019` を
  付与して回避（`caddy-inventory.ts`）
- テスト: `sites-caddy-inventory.test.mjs`/`sites-process-probe.test.mjs`/`sites-resolver.test.mjs`
  （新規 20 件、実機の Caddy JSON 構造・`ss`/`ps` 出力を縮約したフィクスチャで検証）。実機の Caddy
  Admin API・DB に対する読み取り専用スモークテストで dangou-card-viewer 等の突合結果を確認済み
- DB schema 変更なし・Caddy 設定変更なし。`git diff --stat` に `testflight-manager.ts`/`schema.prisma`/
  `scripts/` は含まれない。詳細 [devlog](devlog/2026-09-22_211641.md)

### raw-completion Phase 2.1 — 軽量席（gpt-5.6-luna / claude-haiku-4-5）は既に許可済みと判明、テストで固定 (2026-09-21)

Phase 2.1 として軽量モデル追加を検討したが、`gpt-5.6-luna`（Codex）・`claude-haiku-4-5`（Claude）は
既存の `AI_MODEL_CATALOG` に既に含まれており許可リスト変更は不要だった。テスト追加と README 更新のみ
（`src/` 配下 0 変更、実機確認済み、詳細 [devlog](devlog/2026-09-21_233011.md)）。

### raw-completion Phase 2 — Codex 経路の追加（terra / sol 席） (2026-09-20)

`POST /api/agent/raw-completion` は Phase 1.4 まで Claude SDK 経路のみだった。Phase 2 でリクエストの
`ai: "claude"|"codex"`（省略時 `claude`）を追加し、**プロジェクトの `defaultAi` ではなくリクエストの
`ai` で経路を決める**ように変更した（`defaultAi=codex` のプロジェクトでも `ai:"claude"` を指定すれば
Claude 席として使える。Claude 席と Codex 席を同じ試合に混ぜるため）。

Phase 0（devlog `2026-09-20_042939.md`）は「Codex には system prompt 完全置換フラグが無い」と結論して
いたが、本サイクルの再調査（`codex debug prompt-input` によるオフライン描画の実測、子エージェント不使用）
で以下を訂正・追加確認した:
- `-c developer_instructions="<TOML basic string>"` が developer ロール先頭に載る（採用: 席の
  `system` はこのチャネルへ渡す。`[SYSTEM]` を user prompt に前置する案は不採用）
- `include_environment_context=false` / `skills.include_instructions=false`（**`/home/<user>/.codex/skills/...`
  パス＝ユーザー名漏洩源を除去**）/ `include_apps_instructions=false` / `features.tool_suggest=false` /
  `project_doc_max_bytes=0` / `mcp_servers={}` / `tools.web_search=false` / `--ephemeral` +
  `history.persistence="none"` で混入の大半を除去できる
- 除去手段が無く残存する既知の制約: `<permissions instructions>`（sandbox 説明、約340字）と
  multi-agent 定型「You are `/root`, the primary agent in a team...」（約2.5K字、`features.multi_agent`
  等すべて無効化しても消えない）。`$CODEX_HOME/AGENTS.md`（グローバル）も消せない

サーバー側は新規 `raw-completion-ai.ts`（外部 import ゼロの純関数: `resolveRawAi`/`decideRawAiGate`/
`validateRawCodexModel`）を追加し、`agent-manager.ts` に `availableAiTools` のインメモリ保持
（`getAgentAvailableAiTools()`）を新設。`ai==='codex'` は対象 Agent が `availableAiTools` に `codex` を
含み、かつ新設 capability `raw-completion-codex` を申告している場合のみ許可する（**自動フォールバック
禁止** — どちらか欠ければ常に 400 `aiUnavailable`。旧 Agent が `payload.ai` を無視して黙って Claude を
実行する「無言フォールバック」を capability ゲートで構造的に防ぐ）。`raw-completion-response.ts` の
`buildRawCompletionResponse()` はレスポンスに `ai` を常時含めるよう拡張。

Agent 側（linux/macos byte-identical）は新規 `raw-codex-mode.ts`（外部 import ゼロの純関数: TOML
エスケープ・`codex exec` 引数組み立て・JSONL 集約・結果判定）+ `raw-codex-runner.ts`（I/O 実体、spawn/
stdin/timeout kill）を追加。Codex には Claude の `canUseTool`（実行前ブロック）に相当する手段が無いため、
`sandbox_mode="read-only"` + `approval_policy="never"` で書き込み・ネットワークを失敗させつつ、
`item.completed` の実行系アイテム型（`command_execution`/`file_change`/`mcp_tool_call`/
`collab_tool_call`/`web_search`）を検出したら **事後的に** `ok:false` にして本文を返さない設計にした
（cwd は Claude 経路と同じ `raw-cwd.ts` の中立ディレクトリ `/tmp/seat` を共用するため、実行されても
読めるファイルは無い）。`codex exec --json` 非対応の旧 CLI は fail-closed（プレーンテキストへ劣化させ
ない）。`connection.ts` の `handleRawPrompt()` は `payload.ai==='codex'` を `handleRawPromptCodex()` へ
分岐する 1 箇所のみ変更し、既存の Claude 分岐・`ai-runner.ts` は **0 行変更**（`git diff` で証明）。

`model` は Codex の `turn.completed` JSONL にモデル名が含まれないためレスポンスへリクエスト値をそのまま
エコーバックする（実際に使われた保証は無い）。`usage.cacheWrite` は Codex 側に対応フィールドが無いため
常に `0`。

テスト: server `raw-completion-ai.test.mjs`（新規21件）+ `raw-completion-response.test.mjs`（`ai` 分岐
5件追加）、agents linux/macos `raw-codex-mode.test.mjs`（新規51件、純関数）+
`raw-codex-runner.test.mjs`/`raw-codex-runner-no-json.test.mjs`（新規12件、`tests/fixtures/fake-codex*.mjs`
という偽 Codex CLI を実際に spawn して引数列・stdin・timeout kill・`--json` 非対応 fail-closed を実測）。
shared 47/47・server 523/523(+23)・linux 1026/1026(+63)・macos 590/590+skip1(+63) すべて green、
6 workspace `pnpm -r build` green、`git diff` で `ai-runner.ts`/`agents/windows`/`prisma`/`apps/web` の
無変更を証明。**サーバー変更のため `pm2 restart devrelay-server` 要**（DB マイグレーション無し）。
uso8m 側は `u` で `raw-completion-codex` capability を申告後に別タスクで実機スモーク（curl (t)(s)(b)(c)(p)、
devlog 参照）予定。commit 未実施。

### bg-task — バックグラウンド Agent 起動時の打ち切りと resume 時の `(No response from AI)` を根治 (2026-09-20)

Claude Code 2.1.278 / SDK 0.3.278（stream-json 入力モード）では、モデルがバックグラウンド Agent
を起動して「完了を待っています」で `end_turn` すると SDK はその時点で `result`（`result_index: 0`）
を出す。`agents/{linux,macos}/src/services/ai-runner.ts` はこれを終端とみなして return していたため
SDK プロセスが終了しサブエージェントは未完のまま殺されていた。さらにその状態で `--resume` すると
Claude Code は孤児タスクの `<task-notification status=stopped>` を合成し、モデルを呼ばずに
`result{num_turns:0, result:''}` を先に出すため、次の発話が `(No response from AI)` になっていた
（2026-09-20 21:59〜22:16、session `cmu9tp9lc00jnhvp1jofjggc8` で発生、scratchpad で再現）。

新規 `sdk-background-tasks.ts`（外部 import ゼロの純関数、linux/macos byte-identical）で
`task_started` / `background_tasks_changed`（REPLACE、ambient 除外）/ `task_notification` から
生きているバックグラウンドタスクを追跡し、`decideResultDeferral()` で result を終端扱いしてよいか
判定する: (1) 生きているタスクがあれば延期、(2) `num_turns===0` かつ本文なしの空 result は
1 ターン 1 回だけ延期、(3) `is_error` と延期回数上限（既定 20、`DEVRELAY_SDK_BG_TASK_MAX_DEFERRALS`）
到達時は延期しない。`ai-runner.ts` は延期時に `⏳ Intermediate result deferred` を出して読み続け、
無音が既定 10 分（`DEVRELAY_SDK_BG_TASK_IDLE_MS`）続いたら手元の出力で完了扱いにして abort する
（catch 先頭で処理、resume 失敗とは誤認しない）。

単体テスト `sdk-background-tasks.test.mjs`（12 件）新規、agents/linux 963・macos 527+skip1 green、
`pnpm -r build` green。e2e（`sendPromptToAi()` 直叩き）で「Agent 起動 → 延期 → 本物の応答」と
「孤児セッション resume → 空 result 延期 → 本物の応答」の両方を確認。サーバー無変更のため
pm2 restart 不要。詳細: `doc/devlog/2026-09-20_224621.md`。

### raw-completion Phase 1.4 — model 欄の誤判定と環境情報の混入を是正 (2026-09-20)

SDK 0.3.278 上の実機確認で判明した2件のバグを根治した。

#### 1. model 欄の誤判定

`agents/{linux,macos}/src/services/ai-runner.ts` の `usageData.model` が
`Object.keys(m.modelUsage)[0]`（`modelUsage` の**先頭キー**）を使用モデルと決め打ちしていたが、
SDK は毎ターン付随的にセッションタイトル生成（Haiku、`generate_session_title` サブタイプの
内部呼び出し、input≈900〜1000）を行っており、この内部呼び出しが `modelUsage` に先に列挙される
と `claude-haiku-4-5-...` が誤って「使用モデル」として報告されていた。

新規 `resolveRawUsedModel()`（`raw-completion-mode.ts`、外部 import ゼロの純関数、
linux/macos byte-identical）を導入し、以下の優先順位に是正した:

1. テキストを生成した最後の assistant メッセージの `message.model`（`"<synthetic>"` 等の
   無効値は除外）
2. リクエスト指定 `model` と一致する `modelUsage` エントリ（完全一致 → 前方一致の順）
3. `modelUsage` のうち `outputTokens` が最大のエントリ（最終手段。応答が数トークンのとき
   Haiku 内部呼び出しの方が出力が多くなり再発するため、これを第一候補にはしない）

`ai-runner.ts` はテキストブロック処理時に `lastTextAssistantModel` を記録し、raw 経路
（`options.rawMode`）でのみこの新ロジックを使う。非 raw 経路（plan/exec）の `usageData.model`
は従来の「先頭キー」のまま変更していない（既存経路への影響ゼロ）。

サーバー側 `apps/server/src/services/raw-completion-response.ts` の `resolveRawModel()` も
同じ優先順位に整合させた（`usageData.model` → requestedModel 一致の modelUsage エントリ →
outputTokens 最大 → requestedModel → undefined）。

調査の結果、HTTP `usage` フィールド（4キー）は SDK 仕様上「MAIN AGENT LOOP ONLY」であり、
Haiku 内部呼び出し分は元から含まれないことを確認した（`usageData.modelUsage` には別キー・
`costUSD` 付きで含まれ、分離してコスト分析可能）。今回の env 追加（下記）により Haiku
呼び出し自体が発生しなくなるため、以後この分離作業は不要になる。

#### 2. 応答本文への環境情報混入

raw-completion の応答テキストにメールアドレス・cwd・OS 情報等が混入していた。調査の結果:

- **メールアドレスは git ではなく OAuth アカウント情報が出所**（SDK の `userEmail` という
  userContext ブロック）であり、**SDK 側にこれを止めるオプション・env は存在しない**
  （既知の制約。対象機の Claude ログインアカウントを変更するか、`system` プロンプト側で
  開示禁止を明示する運用でのみ回避可能）。当初想定していた「git のコミット用メールアドレスが
  cwd の git 情報から混入する」という背景仮説は不成立と判明した。
- cwd・OS・シェル・日付・モデル名は SDK が自動注入する `type:"environment"` アタッチメント
  経由。`--bare`（`CLAUDE_CODE_SIMPLE`）はこれを止めるが OAuth 資格情報を一切読まず認証に
  失敗するため採用不可（実測確認済み）。

止められる範囲として以下を実装した:

- 新規 `agents/{linux,macos}/src/services/raw-cwd.ts`（byte-identical）: raw 経路の cwd を
  対象プロジェクトのパスから中立な固定ディレクトリ **`/tmp/seat`** へ差し替える。パスに
  devrelay・ユーザー名・ホスト名を一切含まない。作成後に `lstat` でディレクトリ・非symlink・
  所有 uid 一致を検証し、不合格ならプロセス寿命中 1 回だけ `mkdtemp` にフォールバックする
  （共有 `/tmp` の安全策）。`handleRawPrompt()`（`connection.ts`）でこの cwd を使うよう変更、
  既存経路（plan/exec）の cwd 決定ロジックには一切触れていない。
- `buildRawSdkOverrides()` に `persistSession: false` を追加し、raw 呼び出しがトランスクリプト
  を一切ディスクに書かない（`~/.claude/projects/<slug>/` のスラッグ増殖をゼロにする）。
- `RAW_ENV_OVERRIDES` に `CLAUDE_CODE_DISABLE_TERMINAL_TITLE`（セッションタイトル生成=Haiku
  内部呼び出しを止める。実測で `modelUsage` から Haiku キーが消えることを確認）と
  `CLAUDE_CODE_DISABLE_GIT_INSTRUCTIONS`（git status/commit 指示注入の保険、raw では現状
  未注入だが SDK バージョン変化への保険）を追加。いずれも raw 経路の env にのみマージし
  既存経路には影響しない。

#### 実装中に検出したバグ

`raw-cwd.ts` の `resolveRawCwdPath()` で当初 `path.join`（ランタイム OS 依存でセパレータを
選ぶ非名前空間版）を Windows フォールバックパス組み立てに使っていたが、これは引数の
`platform` を無視して実行環境の OS でセパレータを決めてしまうバグだった。単体テスト作成時に
POSIX ホスト上で `platform:'win32'` を渡すテストが失敗したことで発覚し、`path.win32.join` に
修正した。

#### 検証

`pnpm build` 6 workspace すべて green。テスト（`--test-concurrency=1`）: shared 47/47・
server 500/500（+21）・linux 951/951（+31）・macos 515/515+skip1（+21）・web 512/512、すべて
green。`raw-completion-mode.ts` / `raw-cwd.ts` / 両テストファイルは linux/macos で byte-identical、
`ai-runner.ts` / `connection.ts` の変更ハンクも内容完全一致。`git diff --stat` で
`packages/`・`prisma/`・`agents/windows/` は無変更。

実装後、実際に `query()` を1回実行するローカル検証（対象機の `u` を待たずに実施）で
`modelUsage` が `claude-opus-5` 1 キーのみになること（Haiku キー消滅）、`~/.claude/projects/`
にスラッグが増えないこと（persistSession:false の実証）を確認した。

`apps/server`（`raw-completion-response.ts`）に変更が及ぶため **`pm2 restart devrelay-server`
が必要**（DB マイグレーション無し）。実機スモーク（(e)(b)(a)）は対象機 `x220-158-18-103/uso8m`
の `u`（auto-update）反映を待って別途実施する。

詳細: [devlog 2026-09-20_200733](devlog/2026-09-20_200733.md)

### サイクル SDK-2 — `@anthropic-ai/claude-agent-sdk` を 0.3.278 へ引き上げる（コミット④） (2026-09-20)

SDK-1（コミット①②③）で `claude-exec` 検出器を 0.2/0.3 両対応化した上に乗る最後の1手として、
依存バージョン本体を `0.2.80` → `0.3.278` へ固定バンプした。`claude-fable-5-1` の要求下限
（CC >= 2.1.251、#353）は 0.3.278 の同梱 CC 2.1.278 で満たす。

#### コミット④a: テスト先行（依存変更なし）

新規 `agents/{linux,macos}/tests/sdk-executable-real.test.mjs`（byte-identical）。実インストール
済み SDK に対して `probeSdkExecutable()`（実 `createRequire` + 実 `fs`）を1回だけ呼び、
`form` が `clijs`/`native` のいずれかで `none`/`unresolved` なら red になる回帰テストを追加。
既存のモック deps ベースの `sdk-executable-locator.test.mjs`（18件）が一度も検証していなかった
「実際にインストールされた SDK に対する検出」の穴を埋めた。0.2.80 上で green を確認してから
依存をバンプする手順にした。

#### コミット④b: 依存バンプ本体

`package.json`（devDependencies）/`agents/linux/package.json`/`agents/macos/package.json` の
3箇所をキャレット無しの完全固定 `"0.3.278"` に変更し `pnpm install` で `pnpm-lock.yaml` を更新。
新規 `agents/{linux,macos}/tests/sdk-version.test.mjs`（byte-identical）で、同梱 CC が要求下限
以上であることを成分ごとの数値比較（文字列比較の罠 `'2.1.80' > '2.1.251'` の回帰防止込み）で
検証し、SDK の具体的なバージョン番号はハードコードしていない（将来の再バンプで二重修正が
不要）。**ソース変更はゼロ**（SDK-1 の検出器設計がバンプを吸収し、`tsc --strict` も無変更で通過、
プランで用意していた型修正コミットは不要だった）。

直接確認（実測）: 検出器が `form=native decision=sdk-default probe=ok`（linux-x64、バイナリ
234,119,480 バイト）、lockfile に 8 プラットフォームすべて（`win32-x64`/`darwin-arm64` 含む）が
`os:`/`cpu:`（linux は `libc:`）付きで存在し 0.2 系残骸ゼロ、`@img/sharp` 57件→0件。peer
dependency 警告（`@anthropic-ai/sdk >=0.93.0` 未達、実体 `0.78.0`）は `skipLibCheck` と
`pnpm build` 全 green・`query()` 2回成功（既定モデル + `claude-fable-5-1`）により実行時無害と
確認。raw-completion の auto-memory 3層防御が 0.3.278 上でも有効であることを sentinel 方式で
再確認（使用後に痕跡は削除済み）。

テスト: shared 47/47・server 496/496・`agents/linux` 924→**930**(+6)・`agents/macos`
487+skip1→**493**+skip1(+6)、すべて green。`pnpm build` 6 workspace green。`git diff --stat --
apps/ packages/ prisma/` 空（pm2 restart 不要）。`git diff -- agents/linux/src agents/macos/src`
空（SDK-1 の設計が効いた証明）。

#### コミット④c: ドキュメント

`doc/sdk-executable-runbook.md` を改訂。installType 別ログ出力先の整理、grep キーを絵文字から
ASCII `claude-exec` へ統一、`u` の `optionalDependencies` 起因のサイレント劣化
（`form=none` への退化を `u` の成功表示だけでは検知できない）への対応方針、プロキシ配下の
注意点、`@reboot` 自動復帰の誤記訂正、Windows パス誤記（`$env:USERPROFILE` →
`$env:APPDATA`）の訂正、④適用後の期待ログ行（3プラットフォーム）を追加。

`apps/server` 無変更のため **pm2 restart 不要**。DB マイグレーション不要。反映は各機の `u`
または Auto Update（bake time 120分 + sweep 30分、基準はリモート最新コミットの author date）。
詳細は devlog `doc/devlog/2026-09-20_161021.md` 参照。

---

### サイクル SDK-1 — claude 実行ファイル検出器の 0.2 / 0.3 両対応化（コミット①②③） (2026-09-20)

`doc/sdk-0.3-migration-findings.md`（サイクル SDK-0）で、0.2.80 → 0.3.278 移行時に壊れる箇所が
`getClaudeExecutableFallback()` の判定ロジック1箇所だけと特定されたのを受け、検出器を
0.2 系（`cli.js`）/ 0.3 系（プラットフォーム別ネイティブバイナリ）の両対応にした。
**依存バージョン自体を 0.3.x へ上げるコミット④は本サイクルに含まない**（`package.json` /
`pnpm-lock.yaml` / `node_modules` の変更はゼロ）。

#### コミット①: `agents/macos` への `claude-path` / `claude-locator` 移植

`agents/macos` には `claude-path.ts` / `claude-locator.ts` が無く、`ai-runner.ts` に
`resolveSystemClaude()` のインライン実装が残っていた。linux 版との差は
`/opt/homebrew/bin/claude` 候補の有無のみだったため、`agents/linux/src/services/claude-locator.ts`
の `claudeFallbackCandidates()` に `darwin` 専用分岐（`/opt/homebrew/bin/claude` を
`/usr/local/bin` の前に挿入、macOS 現行の順序を厳密に保存）を追加し、
`agents/macos/src/services/{claude-locator,claude-path}.ts`（linux と byte-identical）を新規作成。
`ai-runner.ts` のインライン実装を `import { resolveSystemClaude } from './claude-path.js'` に
置換し `export { resolveSystemClaude }` で再エクスポート（呼び出し元は無変更）。

#### コミット②: 検出器の 0.2 / 0.3 両対応化

新規 `agents/{linux,macos}/src/services/sdk-executable-locator.ts`（外部 import ゼロの純関数群、
byte-identical）で、候補集合を「0.2 系 `cli.js`」∪「0.3 系ネイティブバイナリ」にし、
バージョン判定を一切しない設計にした。`cli.js` を先に見るため、0.2.80 上ではネイティブ探索の
コードに一度も到達せず、判定結果が変更前と完全に同一になることを構造的に保証している。
0.3 系ネイティブバイナリの解決は「解決済み `sdk.mjs` を起点にした `createRequire`」を使用
（findings 訂正3: pnpm はプラットフォームパッケージを SDK 自身の private `node_modules` にしか
リンクしないため、Agent 側モジュール起点では健全なインストールでも必ず `MODULE_NOT_FOUND` になる）。
ネイティブバイナリの specifier 組み立て規則は、0.3.278 の `sdk.mjs` の内部関数（難読化後の名前
`tW()`/`Bze()`）を逆コンパイルして確定した（抽出元・抽出方法は `doc/sdk-executable-runbook.md` に記載）。
検出器内の想定外の例外は `onWarn()` で警告した上で `cli.js` 判定結果へ legacy フォールバックし、
検出器のバグで全 AI コマンドが止まることを防ぐ。

新規 `agents/{linux,macos}/src/services/sdk-executable.ts`（I/O 薄皮）が
`getClaudeExecutableFallback()` / `logClaudeExecutableStatus()` の実体を持ち、
`ai-runner.ts` からは re-export のみに変更（呼び出し元 `index.ts` / `claude-login.ts` は無変更）。
Agent 起動時に 1 回だけ、固定書式のログ行（grep キー `[SDK] claude-exec`）を `agent.log` に出力する:

```
🩺 [SDK] claude-exec sdk=<version> cc=<claudeCodeVersion> form=<clijs|native|none|unresolved> decision=<sdk-default|system-claude|none> platform=<platform>-<arch> preferMusl=<true|false> probe=<ok|legacy> path=<path>
```

新規テスト `sdk-executable-locator.test.mjs`（linux/macos byte-identical、T1〜T10）で、
0.2 系のみ・0.3 系のみ・両方あり（cli.js 優先）・どちらも無し（システム claude 有無）・
実ディレクトリ木での pnpm 配置回帰・想定外例外の legacy フォールバック・SDK エントリ解決失敗・
specifier 候補順・musl 優先判定・ログ書式固定を検証した。

直接確認: ビルド後の `sdk-executable.js` を実行し、`getClaudeExecutableFallback()` が
`null`（＝変更前と完全に同一の判定）、`logClaudeExecutableStatus()` が
`sdk=0.2.80 cc=2.1.80 form=clijs decision=sdk-default probe=ok` を含む行を出力することを確認した。

テスト: shared 47/47・server 496/496・`agents/linux` 924/924（+30、うち 18 は新規
`sdk-executable-locator.test.mjs`）・`agents/macos` 487/488+skip1（+18）・web 512/512、
すべて green。`pnpm build` 6 workspace green。`sdk-executable-locator.ts` /
`sdk-executable.ts` / それぞれのテストファイルの linux/macos 間 `diff` は無出力
（byte-identical を確認済み）。`git diff --stat -- apps/ packages/ prisma/ agents/windows/
package.json pnpm-lock.yaml` は空（スコープ逸脱なし）。

#### コミット③: ドキュメント

新規 `doc/sdk-executable-runbook.md`（検出仕様、`agent.log` 1 行の読み方、`form`×`decision`
組み合わせ表、カナリア手順、ロールバック手順、落とし穴メモ）。

`apps/server` 無変更のため **`pm2 restart devrelay-server` は不要**。DB マイグレーションも不要。
反映は commit + push 後、各機の `u`（または Auto Update、bake time 120 分 + sweep 30 分）のみ。
④（依存バンプ）は本サイクルに含まない。詳細は devlog `doc/devlog/2026-09-20_124356.md` 参照。

---

### raw-completion Phase 1.3 — SDK 同梱 CLI の更新 ＋ auto-memory 遮断（Commit A のみ出荷） (2026-09-20)

Phase 1.2 のスモークで判明した2件（(e) `claude-fable-5-1` が失敗する／(b) auto-memory 経由で
対象プロジェクトの MEMORY.md が漏れる）の解消を計画した。**Commit A（auto-memory 遮断）は完了・
commit `fc5fb57`。Commit B（SDK 0.2.77→0.3.278 更新）は停止条件4により中止**し、SDK は
0.2.77 のまま据え置いている。

#### Commit A: auto-memory 遮断（raw-completion 経路のみ）

SDK 内蔵 `cli.js` の auto-memory ゲート関数を実測したところ、評価順は
`env CLAUDE_CODE_DISABLE_AUTO_MEMORY`（最優先）→ `CLAUDE_CODE_REMOTE` 系 →
`settings.autoMemoryEnabled`（未定義なら既定で有効）だった。さらに `settings`
（`Options.settings` → `--settings` フラグ）は `flagSettings` として
`settingSources` に依らず無条件でマージされることも確認した。この2点を踏まえ
3層防御を実装した:

1. env `CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1'`
2. `settings.autoMemoryEnabled: false`
3. `settings.autoMemoryDirectory: '~/.devrelay/raw-memory'`（1・2 が両方破られた場合の保険）

一時ディレクトリ（cwd）方式は不採用とした。理由: (a) transcript slug が呼び出しごとに
無制限増殖する、(b) SDK の `close()` は SIGTERM 後 5 秒で SIGKILL するため後始末が racy、
(c) 未知の cwd は workspace-trust プロンプトの典型トリガーであり、SDK の大幅バージョンジャンプと
同時に持ち込むと不確実性が二重化する。

`agents/{linux,macos}/src/services/raw-completion-mode.ts`（byte-for-byte 同一）に
`RAW_ENV_OVERRIDES` / `RAW_AUTO_MEMORY_DIR` / `buildRawEnv()` / `RawSettingsOverride` を追加。
`buildRawSdkOverrides()` は意図的に `env` キーを返さない契約を維持（呼び出し元の
`Object.assign` は全置換のため、`env` を返すと PATH/HOME/OAuth/proxy/DEVRELAY_* を丸ごと
失う事故になる）。`ai-runner.ts` の raw モード分岐で `sdkOptions.env = buildRawEnv(sdkOptions.env ?? {})`
として個別マージする。テスト12件追加（`agents/linux` 906/906・`agents/macos` 461/462+skip1、
両方 green）。`apps/server` 無変更（496/496 不変）。

#### Commit B: SDK 更新は停止条件4により中止

`@anthropic-ai/claude-agent-sdk` を `0.3.278` に上げて実際に展開したところ、**`cli.js` が
完全に存在しなくなっていた**。0.3.x 系では Claude Code 本体が Bun でコンパイルされた
単一バイナリになり、`optionalDependencies` のプラットフォーム別パッケージ
（`@anthropic-ai/claude-agent-sdk-linux-x64` 等、1本あたり217〜237MB）として配布され、
新設の `extractFromBunfs.js` が実行時に `{tmpdir()}/claude-{uid}` へ抽出する方式に
変わっていた。

既存の `getClaudeExecutableFallback()` / `logClaudeExecutableStatus()`
（`agents/{linux,macos}/src/services/ai-runner.ts`）は
`fs.existsSync(path.join(path.dirname(sdkEntry), 'cli.js'))` のみで同梱バイナリの健全性を
判定しており、`cli.js` が恒久的に存在しない 0.3.x 系では常に `false` を返す。結果として
**全 AI コマンドが毎回システム `claude` へのフォールバックを試みる**ことになり、
プラン記載の停止条件4「`cli.js` が `sdk.mjs` の兄弟でなくなった → 全経路がシステム claude
に逸れる」がそのまま実測で確定した。型のリネーム等で吸収できる範囲を超えるため、
プラン通り Commit B を中止し `package.json`（root/agents-linux/agents-macos）と
`pnpm-lock.yaml` を `0.2.77` / `^0.2.80` へ復元、再ビルド・再テストで Commit A の
グリーン状態が壊れていないことを確認した。

`claude-fable-5-1` の修正（Phase 1.2 (e)）は本サイクルでは未解消のまま次サイクルへ持ち越す。
次の試行では `pathToClaudeCodeExecutable` 未指定時の SDK 既定解決を実測し、
`extractFromBunfs` ベースの新アーキテクチャに対応したフォールバック検出を設計してから
着手すること。詳細は devlog `doc/devlog/2026-09-20_093326.md` 参照。

---

### raw-completion Phase 1.2 — permissionMode の見直し（'plan'→'default'） (2026-09-20)

Phase 1.1 適用後の実機再スモーク（submission `cmu8zcxcw00e5iwqczoz2am6n`）の (b)（ペルソナ非漏洩確認）で、
`POST /api/agent/raw-completion` の応答が「Claude Agent SDK／Plan モードで動いている」と自称した。
`system` を完全置換しているにもかかわらず Plan モードを名乗るのは、SDK に渡していた
`permissionMode: 'plan'` が **CLI 側でプロンプトへ system-reminder を注入している**ためという仮説を、
SDK ソース実測で確定させ、`permissionMode` を防御層から外した。

#### 根本原因の実測確認

SDK が既定で spawn する自前バンドル `cli.js`（`@anthropic-ai/claude-agent-sdk@0.2.77` 同梱、
`pathToClaudeCodeExecutable` 未指定時に使われる）に、以下のガード付き注入が存在することを実測:

```js
async function jhY(A,q){
  let Y=q.getAppState().toolPermissionContext;
  if(Y.mode!=="plan")return[];              // ← mode が 'plan' のときだけ注入する
  ...
  w.push({type:"plan_mode",reminderType:$,isSubAgent:!!q.agentId,planFilePath:z,planExists:_!==null});
  return w;
}
```

注入される文言（verbatim、`reminderType:"full"`）:

> Plan mode is active. The user indicated that they do not want you to execute yet -- you MUST NOT
> make any edits (with the exception of the plan file mentioned below), run any non-readonly tools
> (including changing configs or making commits), or otherwise make any changes to the system.
> This supercedes any other instructions you have received.

（sparse 版）:

> Plan mode still active (see full instructions earlier in conversation). Read-only except plan
> file (...). ... End turns with ... (for clarifications) or ... (for plan approval). Never ask
> about plan approval via text or AskUserQuestion.

この注入は `p1({content:K,isMeta:!0})` として**会話メッセージ列**に積まれるため、`systemPrompt` の
完全置換では消えない（SDK ソース実測: `typeof systemPrompt==="string"` なら system prompt 自体は
置換されるが、plan reminder は別経路の会話添付）。`PermissionMode` 型（`sdk.d.ts`）は
`'default' | 'acceptEdits' | 'bypassPermissions' | 'plan' | 'dontAsk'` で、`'default'` を使えば
`toolPermissionContext.mode!=="plan"` の early return により注入は発生しない。

#### 修正: 3層防御への変更（`agents/{linux,macos}/src/services/raw-completion-mode.ts`）

raw-completion は `tools: []` / `disallowedTools` / `canUseTool` 無条件 deny の3層で既に
ツール呼び出しを完全遮断済みであり、ツールが1個も存在しない raw 経路では `permissionMode:'plan'`
（「編集系ツールを実行しない」保険）に実効的な防御価値が無い一方、上記のプロンプト汚染という
明確な害があった。よって `buildRawSdkOverrides()` の `permissionMode` を `'plan'` → `'default'` に
変更し、D1 の防御層説明を「4層」から「3層」に改めた。`tools:[]` / `disallowedTools` /
`canUseTool` 無条件 deny の3層および `mcpServers:{}` + `strictMcpConfig:true` は無変更。
`ai-runner.ts` の raw 分岐（`Object.assign(sdkOptions, buildRawSdkOverrides(...))`）はコード無変更、
コメントのみ3層防御に追従。DevRelay 本来のプランモード（`usePlanMode` 側の
`sdkOptions.permissionMode='plan'`、`ai-runner.ts`）は本修正の対象外で無変更。

`agents/linux` と `agents/macos` の `raw-completion-mode.ts` / `raw-completion-mode.test.mjs` は
byte-identical を維持（`diff` で無出力を確認）。`apps/server/**` および既存経路
（`handleAiPrompt` / `sendPromptToAgent` / `crossquery_` / `teamexec_` / MCP）は無変更。

検証: shared 47/47・server 496/496・linux 894/894・macos 449/450（既存 skip 1件）すべて green
（`--test-concurrency=1` で確認。並列実行時の一部 flake は raw-completion と無関係な既存テスト
ファイルの Node test runner IPC 問題と判明、`raw-completion-mode.test.mjs` 単体は並列実行でも
26/26 green）。`pnpm build` 6 workspace green、`git diff --stat` で
`apps/`/`packages/`/`prisma/`/`agents/windows/` が無変更、`grep -c 'require('`（apps/web）= 0。
Agent 側のみの変更のため `pm2 restart devrelay-server` 不要。commit + push 後、対象機
`x220-158-18-103/uso8m` の `u`（auto-update）による反映を確認してから実機スモーク（(b) モード
自称の解消・(e) `claude-fable-5-1` 再検証・(a) 退行確認）を実施。

### raw-completion Phase 1.1 — スモークで判明した不具合の是正 (2026-09-20)

前サイクル（Phase 1、commit `fae5174`）で新設した `POST /api/agent/raw-completion` を実機スモークした結果、
**レスポンス本文が常に空**と判明した。真因はコードで確定済み（仮説ではない）: `ai-runner.ts` の
`sendPromptToAiSdk` は assistant テキストをストリーミングで `onOutput(block.text, false)` として流し
関数ローカルの `fullOutput` に連結するが、完了時の最終 `onOutput` 呼び出しは **本文を渡さない仕様**
（出力ありなら空文字、無しなら `'(No response from AI)'`）だった。既存の `handleAiPrompt` は自分で
`responseText += output` して連結していたが、`handleRawPrompt` は `finalOutput = output` としていたため、
「出力があると空文字、無いと固定文言」という反転した結果を返していた。

#### 修正1: 本文の配線（チャンク連結ではなく `AiRunResult` 経由）
指示は「`isComplete=false` のチャンクを蓄積」だったが、あえて採らなかった。同じコールバックには
ツール使用マーカー・auto-compact 通知・loop-guard 通知等の進捗ノイズが流れており、raw は `tools:[]`
のため「今は」出ないが、4層防御が破れた瞬間にゲームの AI 応答へマーカーが混入する構造的な穴になる。
また要件4（`deniedTools`）が `canUseTool` の deny クロージャ（`sendPromptToAiSdk` 内部にあり `onOutput`
経由では返せない）を必要とし、どのみち `AiRunResult` 経由のチャネルが必須だった。
`AiRunResult` に `rawOutput?: string` / `rawDeniedTools?: string[]` を追加（`rawMode` 時のみ設定、
既存経路は無影響）。`rawOutput === undefined` という事実自体を「完了経路に到達しなかった＝エラー分岐
で早期 return した」構造的シグナルとして使う、外部 import ゼロの純関数
`resolveRawCompletionResult()`（`raw-completion-mode.ts`）を新設し、3経路を明示的に区別する:
- **経路A**（`rawOutput` あり）: 完了経路に到達。本文は `rawOutput` が唯一の正。`stopReason` が
  `'error'` なら `ok:false`、`'max_turns'`/`'aborted'` は `ok:true` のまま部分出力と `stopReason` を
  返す（切り詰めを隠さない、#325 の踏襲）
- **経路B**（`rawOutput` 無し + 完了シグナルあり）: ai-runner のエラー分岐（プロンプト長超過・未ログイン・
  OAuth 期限切れ・SDK 例外等）で早期 return したケース。onOutput のテキストは AI 回答ではなく
  エラー本文そのものなので `errorMessage` へ回す
- **経路C**（完了シグナルも無し）: `resumeFailed` 等。無言の success にしない

`handleRawPrompt`（`connection.ts`）はチャンクの連結を一切しない設計に変更（`isComplete` の観測のみ）。
これにより進捗ノイズ混入は構造的に排除される。

#### 修正2: `mapRawUsage()` の削除（死コード整理）
本番呼び出し 0 件（テストからのみ）だったため agent 側から削除。ai-runner の `result.usageData` が
既に同じ計算をして届いており、raw 用に再マップする価値がゼロと判断。代わりにサーバー側
`apps/server/src/services/raw-completion-response.ts`（新規・外部 import ゼロ）に
`summarizeRawUsage()`（SDK 実キー `input_tokens`/`output_tokens`/`cache_read_input_tokens`/
`cache_creation_input_tokens` → HTTP 契約の `{input,output,cacheRead,cacheWrite}`、欠落・非数値・NaN・
負値は0埋め）と `resolveRawModel()`（`usageData.model` → `modelUsage` 先頭キー → リクエスト指定の順）
を新設し、`buildRawCompletionResponse()` で新 HTTP 契約のレスポンスボディを一本化して組み立てる。

#### 修正3: HTTP レスポンス契約の確定（破壊的変更）
`apps/server/src/routes/raw-completion-api.ts` のレスポンスを
`{text, output, model, usage:{input,output,cacheRead,cacheWrite}, latencyMs, agentDurationMs,
stopReason, sessionId, error?, deniedTools}` に統一。`output` は旧クライアント互換のための
非推奨エイリアス（`text` と同値）。失敗時（502/504）も同じ形の superset を返す。

| 旧（Phase 1） | 新（Phase 1.1） |
|---|---|
| `output` | `text`（`output` は非推奨エイリアスとして残す） |
| `usageData`（生の `AiUsageData`） | `usage: {input, output, cacheRead, cacheWrite}`（`Message.usageData` には引き続き生データを保存） |
| `deniedTools` フィールド無し | `deniedTools: string[]`（常に配列、重複除去済み） |
| `sessionId` 無し | `sessionId: "raw_..."` |

#### 修正4: `deniedTools` の可観測性
`canUseTool` の deny クロージャで denied なツール名を配列に収集し `AiRunResult.rawDeniedTools` に
載せる（agent側）。サーバー側は `deniedTools` が非空なら `console.warn`（machineId/sessionId/seatKey
付き）+ `role:'system'` の `Message` 行を作成する二重記録にした（`agent.log` が `devrelay` ユーザーから
読めない問題の恒久対策）。`text` が空で `error` も無い場合も `console.warn` し、「SDK が本当に無言」か
「配線が壊れた」かを `pm2 logs` 1行で切り分けられるようにした。`typeof result.text !== 'string'`
（`text` フィールド自体が無い）は「Phase 1.1 より前の Agent（`u` 未実行）」として `error` に明示する
（無言の空文字にしない）。

#### 変更ファイル
`packages/shared/src/types.ts`（`RawResultPayload` に `text?`/`deniedTools?` 追加、`output?` は
`@deprecated` 化）、`agents/{linux,macos}/src/services/raw-completion-mode.ts`（`mapRawUsage()` 削除、
`resolveRawCompletionResult()` 追加、byte-identical）、`agents/{linux,macos}/src/services/ai-runner.ts`
（`AiRunResult` に `rawOutput?`/`rawDeniedTools?` 追加、`rawMode` ガード内のみ）、
`agents/{linux,macos}/src/services/connection.ts`（`handleRawPrompt` 書き換え、`handleAiPrompt` は
無変更）、`apps/server/src/services/raw-completion-response.ts`（新規）、
`apps/server/src/routes/raw-completion-api.ts`（レスポンス組み立てを新モジュールへ委譲）。
`apps/server/src/services/agent-manager.ts`・`apps/server/src/routes/document-api.ts`・
`apps/server/src/mcp`・`agents/windows` は無変更（`git diff --stat` で空を確認）。

#### 未実施（人間側の反映待ち）
プロジェクトルールにより `pm2 restart devrelay-server` は自分で実行しない。したがって実機再スモーク
（(a)応答確認 / (b)ペルソナ非漏洩 / (c)DB確認 / (d)同時実行制御 / (e)モデル別動作確認）は本サイクルでは
未実施。commit + push 後、けいすけの `pm2 restart` → `uso8m` 側 `u`（Agent 自己更新）確認後に次サイクルで
再スモークする。再現用 curl コマンドは devlog 全文参照。

#### Phase 0（Codex 調査、read-only、実装は次サイクル）
本サイクルでは実施結果を devlog に全文掲載（`codex exec --help` の全文、system prompt 置換/ツール
allow-deny/approval・sandbox 相当フラグの列挙、過去 codex セッション1件の `usageData` SELECT 結果）。

---

### raw-completion エンドポイント（ゲーム席用の素の completion API）Phase 1: Claude (2026-09-19)

外部の LLM 対戦ゲーム（dangou-card）等が Claude Code を1プレイヤー席として呼び出せるようにする、
DevRelay の前置き・Agreement・プランモード指示を一切混入させない専用 API。前サイクルの調査
（`doc/analysis/ask_raw_mode_investigation.md`）で判明した「`ask` はプロンプト構造（層A）と
流量制御（層B）の両方が独立したブロッカーでゲーム席に不可」という結論を受け、既存の
`ask`/`teamexec`/MCP exec のコードパス・定数・判定順序には一切触れず、専用エンドポイント +
`raw_` 接頭辞で完全に分離する設計を実装した。Phase 1 は Claude SDK 経路のみ（linux/macos の
Agent）。Codex は Phase 0 の事前調査（`codex exec --help` で `--json`/`resume` の存在を確認、
DB 実データで usageData が 165/168 件・98.2% で記録されていることを確認）に留め、実装は次サイクル。

#### エンドポイント
- `POST /api/agent/raw-completion`（マシントークン認証。`document-api.ts` の
  `authenticateByMachineTokenFull`/`checkCrossTargetAllowed` を共用、`export` 追加のみで
  既存関数は 0 行変更）
- ターゲットプロジェクトの所有権チェック・Team 登録チェック（`ask-member` と同じ「宛先は
  Team 登録済みのみ」の原則）・`defaultAi==='claude'`/オンライン/capability 申告/Agent
  最新版チェックを経てから WS 送信する

#### 4層防御（tools 無効化）
SDK 型定義の確認で `allowedTools: []` は「ツールを絞る」用途ではなく「プロンプト無しで
自動許可するツール名」の意味であり空配列でも既定 read-only ツール一式にフォールバックすると
判明したため、`tools: []`（本命・ツール allowlist を空にする）+ `disallowedTools` 明示（第2層）+
`canUseTool` 無条件 deny（第3層・将来 SDK 版が上がってもツール解禁されない最後の砦）+
`permissionMode: 'plan'`（第4層・万一1-3が漏れても編集系ツールは実行されない）の4層で防御。
`strictMcpConfig: true` + `mcpServers: {}` で `tools:[]` 後に MCP がツールを再導入しうる
唯一の経路も塞ぎ、`settingSources: []` により CLAUDE.md 等のプロジェクト設定も読み込ませない。

#### 専用 WebSocket チャネル
既存の `sendPromptToAgent()` を再利用すると `capability-sync.ts` の prelaunch チョークポイント
（最大3分ブロック）や `sessionInfoMap` 登録待ち（15秒）等で構造的に 180 秒のタイムアウト予算を
超過し、さらに `handleAiPrompt` 内の `archiveWorkState()`（pending work state の消費・削除）・
`loadStorageContext()`（結果をプロンプトに連結し「完全置換」契約を破壊）・`saveConversation`・
`clearOutputDir`（`.devrelay-output/` を rm -rf）といった対話セッション向けの副作用を
個別にガードする必要があり取りこぼしのリスクが高いため、`server:raw:prompt`/`agent:raw:result`
専用の WebSocket メッセージペアを新設した。`handleAiPrompt`/`sendPromptToAgent`/`handleAiOutput`
は 1 行も変更していない（`git diff` で該当関数の行範囲に差分が無いことを確認済み）。

#### 流量制御（インメモリ、D3）
同時実行数の相互排他は DB の `count()`→`create()` では TOCTOU で数 ms 差の2リクエストが
両方通ってしまうため、Node 単一スレッドの Map test-and-set によるインメモリガード
（`raw-completion-guard.ts`）で正確に担保する。`seatKey` は DB カラムに追加せず
（人手の `ALTER` 手順を回避）、`${userId}:${seatKey}` で名前空間化し他テナントが席名を
推測して枠を占有できないようにした。判定順序を固定: stale reap → busy(`targetBusy`) →
seat レート制限 → user レート制限 → 取得。スロットは `finally` と HTTP クライアント切断
（`request.raw.on('close')`）の両方で解放する。`Session`/`Message` 行は usage 記録・
スモークテスト検証のため新ルートが自前で作成する（`agentScopeId` は付与しない）。

#### スレッド一覧からの除外
`raw_` プレフィックスを `thread-scope.ts` の `EPHEMERAL_SESSION_ID_PREFIXES` に追加。
入れないとゲームのコール数（試合あたり最大150）だけ「(無題)」スレッドが増殖する
（#385投稿前の調査で判明していた事象の再来を未然に防止）。3 OS 全ての `session-scope.ts` にも
`raw` 種別を追加した（本経路は専用 WS チャネルのため `handleAiPrompt` を通らず到達しないが、
将来の変更で迷い込んだ場合に `saveConversation`/`clearOutputDir`/`archiveWorkState` を止める
最後の砦として保険的に追加）。

#### D4: Windows Electron agent は Phase 1 対象外
`agents/windows/src/services/ai-runner.ts` は `@anthropic-ai/claude-agent-sdk` を import しておらず
`claude` CLI を直接 spawn する実装のため、system prompt 完全置換を原理的に実装できない。
`agents/windows/src/services/connection.ts` の capability 申告から `raw-completion` のみ
`.filter()` で除外し、「できないのに申告してサーバーが 60 秒ハングする」事故を防止した。

#### 検証
`node --test` を4 workspace（packages/shared・apps/server・agents/linux・agents/macos）個別に
実行しすべて green（shared 47/47・server 470/470・linux 883/883・macos 438/439+skip1）。
並列実行時に既存の無関係な tmp ファイル競合による flake（本サイクル無変更のファイル）が
発生したため `--test-concurrency=1` の直列実行で再確認し解消を確認した。`pnpm build` 6
workspace green、`grep -c 'require('`（web dist）= 0（`packages/shared` を変更したため #310
の教訓に従い必須確認）。`git diff` により `agent-manager.ts` は 62 行の純追加のみ・
`document-api.ts` は `export` 2 語追加のみ・`handleAiOutput`/`sendPromptToAgent` の行範囲に
差分無し・`archiveWorkState`/`loadStorageContext`/`clearOutputDir`/`saveConversation` の
出現数が connection.ts で 11→11（linux/macos とも）不変・3 OS の `raw-completion-mode.ts` が
byte-for-byte 同一であることを確認した。

#### 未実施（人間側待ち）
実機スモークテスト（(a) 応答が返る (b) コーディングアシスタントを名乗らず CLAUDE.md も知らない
(c) `raw_` セッションの usage が DB に記録される (d) 同一 seatKey 同時2本→2本目 429、別 seatKey
同時2本→両方成功）は、対象候補（Team `PixBlog Team` 内の `dangou-card`、machine
`x220-158-18-103/uso8m`）が本サイクルの commit+push 後に `u` で自己更新するまで
`raw-completion` capability を申告できず実行不可（構造的に届かないため 400 `aiUnavailable` に
なる）。再現用の curl コマンド一式は devlog に記載。Codex 実装（Phase 2）も次サイクル送り。

---

### Windows インストーラーの pnpm 誤検出「X pnpm が必要です」を修正 (2026-09-18)

プロキシ環境の実機で `npm install -g pnpm` が成功（"added 2 packages in 24s"）した直後に
`Get-Command pnpm` が失敗し、インストールが中断するというユーザー報告を受けて調査・修正した。

#### 真因（2件、どちらか一方でも同じ症状になる）

- **真因A（PATH 置き換え問題）**: `$env:Path` をレジストリの Machine+User PATH で丸ごと
  置き換えていたため、プロセス限定の PATH エントリ（fnm/nvm/volta の shim、親シェルが注入した
  npm prefix）が消え、`npm prefix -g`（社内 `.npmrc` で既定以外に変更されうる真の場所）を
  一度も問い合わせていなかった
- **真因B（`$ErrorActionPreference="Stop"` と `2>$null` の衝突）**: `cmd /c "npm install -g pnpm" 2>$null`
  の `2>$null` は PowerShell 側のリダイレクトで、EAP=Stop 下では npm の stderr 出力（成功時の
  notice も含む）1 行ごとに `NativeCommandError` が発生し、PATH 再解決ごと空の `catch {}` へ
  飛んでいた

#### 修正内容

- `scripts/install-agent.ps1:234-266` を 1 ハンク置換
- リダイレクトを `cmd.exe` 内部（`2>&1`）で完結させ EAP を一時的に `Continue` へ
- 新規ヘルパー4本を追加: `Update-ProcessPathMerged`（PATH をマージ・置換しない）/
  `Get-NpmGlobalBinCandidates`（`npm prefix -g` を権威に候補列挙）/
  `Resolve-PnpmExecutable`（`.cmd`/`.exe`/`.bat` を実ファイル確認、`.ps1` は選ばない。探索順は
  `agents/linux/src/services/update-script.ts` の `buildExecutableResolver()` と揃えた）/
  `Get-PnpmVersionString`（`cmd /c` 経由で `.ps1` を回避）
- 失敗時の診断を強化（npm prefix・探索した全ディレクトリと `pnpm.cmd` 有無マーカー・具体的な
  回避策3つ・`setx` 使用禁止の警告）
- 実装中に自己発見した副次バグも修正: `-split "`r?`n"` は二重引用符エスケープが `-split` より
  先に評価され意図しないリテラル文字列になる不具合があり、`-split '\r?\n'`（単一引用符）に修正

#### スコープ外（別サイクル送り）

- ユーザー PATH（`HKCU\Environment\Path`）への永続化（REG_EXPAND_SZ→REG_SZ 変換の罠があり別実装が必要）
- Agent の `u`（自己更新）側の同種の穴（`connection.ts:2810` の pnpm `preferredPaths`、TS 変更のため別サイクル）

#### 反映

`.ps1` のみの変更のため `pnpm build`/`pm2 restart`/DB マイグレーション/Agent の `u` いずれも
不要。配信元が `raw.githubusercontent.com/.../main/scripts/install-agent.ps1` のため
commit + push が必須。実機 E2E は人間側実施待ち。

### Uninstall コマンドの強化：Windows GUI 版取り逃し穴の修正 (2026-09-17)

lfuser 機で `a`（AI ツール一覧）から devin が消える障害を調査した結果、真因は「同一トークンで
Agent が 2 本接続し、後発が先発の WebSocket を奪い合う」ことだった。`agents/windows`（Electron
GUI 版）と `agents/linux`（Windows でも動く CLI 版）は同じ `%APPDATA%\devrelay\config.yaml` を
読むため、1 台に両方入れると同じトークンで 2 本接続しうる。

インストーラへの purge 組み込みはユーザー判断で「危険」として撤回し、既存の WebUI Uninstall
セクション（`MachinesPage.tsx`）の穴を直す方針に転換。

#### 修正内容

- **Windows 一行コマンド**: `Name='node.exe'` 限定でプロセスを止めていたため Electron GUI 版
  (`DevRelay Agent.exe`) を取り逃していた穴を修正。`CommandLine -like '*devrelay*'` で全プロセスを
  対象にしつつ、`irm | iex` で実行される PowerShell 自身を誤って kill しないよう `$PID` と
  `powershell.exe`/`pwsh.exe` を除外（自己 kill 防止）。タスクスケジューラのフォールバック登録
  `schtasks /Delete /TN "DevRelay Agent" /F` の削除も追加
- **OS タブの既定値**: 設定モーダルの OS タブが常に `linux` 固定だったため、Windows 機の設定を
  開いても Linux 用コマンドが最初に表示される誤操作の温床になっていた。`resolveSettingsOs()` で
  マシンの実 OS（`managementInfo.os`）から初期化するよう修正
- **完全アンインストールスクリプト**（新規、Windows のみ WebUI に表示）: `scripts/uninstall-agent.ps1`。
  既定はドライラン（削除対象一覧を表示するのみ）。GUI 版（Electron/NSIS、`appId=io.devrelay.agent`）
  をレジストリの Uninstall キーから検出し個別確認の上でサイレントアンインストール、自動起動の
  全経路（Startup VBS・スケジュールタスク・HKCU Run キー）を削除、`agent.log` は削除前に
  `%TEMP%` へバックアップ、他ユーザープロファイルや WSL の存在は削除せず報告のみ

#### 新規ファイル

| ファイル | 内容 |
|---------|------|
| `apps/web/src/lib/uninstall-command-rules.ts` | 純関数群（`resolveSettingsOs`/`buildUninstallCommand`/`buildFullUninstallCommand`） |
| `apps/web/tests/uninstall-command-rules.test.mjs` | 14 件（Windows 修正内容の確認 + Linux/macOS 非退行） |
| `scripts/uninstall-agent.ps1` | 完全アンインストールスクリプト（382 行、既定ドライラン） |

#### 検証

`apps/web` テスト 512 pass（新規 14 件）、6 workspace `pnpm build` green、
`grep -c 'require(' apps/web/dist/assets/index-*.js` = 0、
`git status --short -- agents/ apps/server/ packages/ prisma/` 空（スコープ逸脱なし）。
このサーバーに `pwsh` が無く PowerShell 実行検証は未実施（静的レビューで代替）。
実機 E2E（lfuser 機での `a` 確認・再接続ループ停止確認）は人間側実施待ち。

#### 申し送り

- 別 PC に同一トークンの Agent が生きている場合はアンインストールでは直らない
  （WebUI でマシン削除 → トークン無効化 → 新トークン発行が必要）
- サーバー側の二重接続検知（差し替え回数がしきい値を超えたら通知）は未実装
- `install-agent.ps1` のトークン事前検証は同一 PC 内の GUI+CLI 二重インストールを検出しない

### スレッド管理 サイクル4（server 小修正）: サイクル3申し送りの解消 (2026-09-10)

サイクル3（WebUI）devlog 末尾の「サイクル4への引き継ぎ」3件のうち2件を解消し、残り1件は報告のみに
留めた。加えて Lite シェル（`doc/thread-management-spec.md` §0）に必要な server API が既存2本
（`GET /api/threads` / `GET /api/projects`）で満たされていることを確認した。スコープは `apps/server` +
`doc` のみ。

- **`//connect` の explicitSessionId 配線**（引き継ぎ#3 解消）: `thread-routing.ts` に純関数
  `resolvePreferredThreadId()` を新規追加（`explicitSessionId` > タブが直前に開いていた
  `context.currentSessionId` > `null` の優先順位）。`command-handler.ts` の `handleProjectConnect()`
  に第3引数 `explicitSessionId?` を追加し `decideConnectTarget()` へ配線、`handleRecentConnect()` も
  対象スレッドを明示指定するように変更。これにより `//connect` でプロジェクトタブへ戻ったとき、
  ユーザーが選んでいたスレッドから常に最新スレッドへ強制切り替えされていた問題を解消
  （候補に含まれない ID が渡っても `decideConnectTarget()` が自動で最新へフォールバックするため誤配送なし）
- **ツール承認カード payload に sessionId**（引き継ぎ#1 の一部解消）: 新規 `tool-approval-payload.ts`
  （外部 import ゼロの純関数 `buildToolApprovalPromptPayload()`、`buildSessionInfoPayload` と同じ流儀）を
  `agent-manager.ts` の `handleToolApprovalRequest()` と `getPendingToolApprovalsForSession()` の両方に配線。
  `packages/shared` の `ToolApprovalPromptPayload` は変更せず、ローカル拡張型 `ToolApprovalPromptPayloadWithSession`
  を TypeScript の構造的型付け（変数経由の代入は超過プロパティチェック対象外）で通す設計。
  **表示側（`apps/web`）が sessionId でゲートする対応は次サイクルへ申し送り**（本サイクルは payload 供給のみ）
- **`web:user_message` に sessionId**（引き継ぎ#2 解消）: `web.ts` の他タブへのブロードキャスト payload に
  `context.currentSessionId` を追加。**`apps/web` は無変更で即効く**（cycle3 の `shouldRouteToTab()` が
  fail-open ゲートとして既に対応済みのため）。`//connect` 応答（`web.ts:134`）には意図的に付けない
  （接続応答到達時点でタブ側 sessionId がまだ古く、自分の応答が drop されるため）
- **プランモードのプロンプト条件化**: 人間承認によりコード変更は見送り、調査結果の報告のみ。実効的な
  注入元は `agents/{linux,macos,windows}/src/services/output-collector.ts:171-172` の `PLAN_MODE_INSTRUCTION`
  （3 OS 同一文言）であり `apps/server` スコープ外。`apps/server` 側は `agreement-template.ts:40-41`
  のみだが、既に `rules/devrelay.md`（`AGREEMENT_VERSION='v6'`）を持つ既存プロジェクトには
  Agreement 再適用まで効かないため単独修正は見送り、次の agent サイクル（3 OS + 全機 `u`）へ申し送り
- **Lite シェル前提確認**（コード変更なし）: `GET /api/threads`（`api.ts:1538-1599`）が既に
  `projectId` 省略時のプロジェクト横断一覧＋`projectName`/`machineName`/`machineOnline` を返し、
  `GET /api/projects`（`api.ts:483-536`）が machine 名＋オンライン状態付きの所有プロジェクト一覧を
  返すことを確認。専用の新規 GET は不要と判断
- 検証: `pnpm build` 6 workspace green、`apps/server` `node --test tests/` 334/334 pass（新規11件、fail 0）、
  `git diff --stat -- agents/ packages/ apps/web/ prisma/` 空を確認
- **人間側の反映手順**: `apps/server` の変更のため `pm2 restart devrelay-server` が必要。DB マイグレーション
  不要、agent の `u` 不要（`agents/` 無変更）。詳細は devlog `doc/devlog/2026-09-10_070123.md`

### スレッド管理 サイクル3（WebUI）: スレッド一覧パネル (2026-09-10)

サイクル1（server）・サイクル2（agent、scope-aware な会話クリア）に続き、WebUI 側にスレッド一覧
（`ThreadList`）と sessionId ベースのルーティング/履歴取得を追加。スコープは `apps/web` + `doc` のみ。

- **純モジュール2本 新設**（外部 import ゼロ、`tests/thread-{list-rules,routing-client}.test.mjs` 計31件）:
  `thread-list-rules.ts`（並び順・ラベル導出・既定スレッド判定・楽観更新）、
  `thread-routing-client.ts`（**fail-open ルーティング** `shouldRouteToTab()` — payload と tab の両方に
  sessionId があって不一致のときのみ drop、`resolveHistorySource()` — sessionId 無しは従来の
  `/api/projects/:id/messages` にフォールバック）
- **`components/ThreadList.tsx`** 新設: 一覧/新規作成/切替/改名の API 呼び出しを自前で持つ独立コンポーネント
  （`projectId?` 省略時はユーザー全スレッド = Lite シェル v2 へそのまま持ち上げ可能）。全 API 呼び出しを
  try/catch で握り例外を ChatPage に伝播させない
- **`useWebSocket.ts`**: `ServerToWebMessage`/`WebSocketCallbacks` に `sessionId`/`title`/`agentScopeId` を
  追加（server 側はサイクル1で既に payload に載せていたが、クライアントのローカル型が定義しておらず
  受信側で捨てていた）。`getTabId()` を `lib/tab-id.ts` へ共有化
- **`ChatPage.tsx`**: `loadHistory` を `mode: 'initial'|'refresh'|'replace'` 化（`replace` は既存の
  merge/dedup を通さず丸ごと置換、スレッド切替時の履歴混入防止）。`addMessageToTab`/`updateProgressOnTab`/
  `clearProgressOnTab` に `shouldRouteToTab()` の fail-open ゲートを重複排除より前に挿入。
  `handleSessionInfo` の副作用を `setTabs` updater の外へ移動（React 19 二重実行対策）。
  TabBar 下に `ThreadList` を配置する flex レイアウトを追加（単独ステップで実施）
- **`lib/api.ts`**: `threads.list()`/`threads.create()`、`sessions.switchThread()`/`sessions.rename()` 追加
- v1 の既知の制約: `/api/sessions/:id/messages` は `sourceProjectName` を返さない（スレッド内のみの
  スクロールバックとして許容）／Plan・Issues・承認履歴は projectId ベースのまま（#375 で意図的にプロジェクト
  スコープ設計）／`packages/shared` の `ServerToWebMessage` は追従せず apps/web 独自のローカル型を使用
  （spec からの意図的な逸脱）
- サイクル4への引き継ぎ: ツール承認カードが sessionId を持たない（表示のみの穴、承認自体は誤動作しない）、
  `decideConnectTarget().explicitSessionId` が `//connect` 経路から未使用のデッドコード（`apps/server` 側
  1〜2行の修正が必要）。いずれも `apps/server` スコープのため本サイクルでは対応不可
- 検証: `pnpm build` 6 workspace green、`grep -c 'require(' apps/web/dist/assets/index-*.js` = 0（#310 の
  再発防止）、`node --test --test-concurrency=1` を5 workspace個別実行しすべて green（web 31/31 新規・
  shared 47/47・server 320/320・agents/linux 480/480・agents/macos 390 pass+1 skip・agents/windows 104/104）、
  `git diff --stat -- apps/server agents packages prisma` 空を確認
- **人間側の反映手順**: `apps/web` のみの変更のため server 再起動・agent の `u` は不要。
  `pnpm build` 済み・dist 配信経路への反映のみ（詳細は devlog `doc/devlog/2026-09-10_013311.md` 末尾）

### スレッド管理 サイクル1（server）: Session のスレッド化と「1 project 1 active」前提の解消 (2026-09-09)

1 プロジェクト内で複数の会話スレッドを持てるようにする設計（案 A: Session 行 = スレッド、
`doc/thread-management-spec.md`）の server 側実装。サイクル1 は `apps/server` + `doc` のみ
（agent 側スコープ対応はサイクル2、WebUI はサイクル3）。

- **スキーマ**: `Session` に `title` / `lastActiveAt` / `agentScopeId`（すべて nullable）を追加。
  **既存行は NULL のまま・バックフィル禁止**（`rules/project.md` に不変条件を明記）
- **純モジュール4本 新設**（外部 import ゼロ、`tests/thread-{scope,title,routing,api-guard}.test.mjs`
  計61件）: `thread-scope.ts`（scope 採番/継承、バックフィル禁止の唯一の実装点）、
  `thread-title.ts`（タイトル導出・検証）、`thread-routing.ts`（S1〜S8 誤配送回帰の直接テスト付き
  ルーティング解決）、`thread-api-guard.ts`（所有者チェック、常に404で存在を漏らさない）
- **`session-manager.ts`**: `getSessionIdByChatId()` を「候補が複数なら推測しない」実装に修正
  （旧実装は Map 走査の最初の1件を誤って返していた = S1〜S8 誤配送の本体）。
  `createSession()` に scope オプション追加、`resolveScopeOptionsForSession()` /
  `touchSessionActivity()` 新設
- **`command-handler.ts`**: `//connect` を `findFirst` → `findMany` + `decideConnectTarget()` に変更し
  「active な最新スレッドを再利用、無ければ新規」に（1 プロジェクトに複数 active スレッドが存在しうる
  前提に対応）。Agent 再起動時の scope 継承、`x`（clear）の fail-closed ガード（scope 付きスレッドでは
  サイクル2まで `x` 非対応）、`switchChatToThread()` 新設
- **`web.ts`**: `getSessionIdByChatId(chatId)` の呼び出し3箇所を `context.currentSessionId` に置換
  （S3 誤配送の本丸を直接解消）。`web:session_info` に `title`/`agentScopeId` を追加
- **REST API 4本追加**（`apps/server/src/routes/api.ts`）: `GET /api/threads`（プロジェクト横断一覧、
  active+ended）、`POST /api/threads`（新規スレッド作成）、`PATCH /api/sessions/:id`（改名）、
  `POST /api/sessions/:id/switch`（タブの current スレッド切替、ended は active に再活性化）
- **MCP**: `submit_instruction` の `createSession()` に `origin:'mcp'` を渡し、既に agent に送信していた
  `agentScopeId=sessionId` を DB にも記録（ワイヤ上の変更はゼロ）
- キルスイッチ `DEVRELAY_THREADS_SCOPE_INTERACTIVE`（既定 `1`）で対話経路の scope 採番のみ即時ロールバック可能
- 検証: `apps/server` の `node --test` 315/315 green、monorepo 全 workspace `pnpm build` green、
  `git diff --stat` で `apps/server/` + `doc/` 以外に差分ゼロを確認
- **人間側の反映手順**: ALTER 3本の適用 + `prisma generate` + `pnpm build` 済み確認 + `pm2 restart devrelay-server`
  （手順詳細は devlog `doc/devlog/2026-09-09_202517.md` 末尾）

### #384: get_build_status summary「不明」+ 承認直後の誤報解消 (2026-09-09)

MCP `get_build_status` の `summary` が「不明」で返る事象（2026-09-09 に再現性あり実測5件）と
`approve_implementation` 直後の `get_build_status` が「承認が受理されていない」と誤読される事象を
read-only 調査で真因確定後に修正。両者は同根ではない別問題（前者は BuildLog 要約サービスの入力切り詰め、
後者は `get_build_status` の応答スキーマに承認状態が無いこと）だが、修正対象ファイルが重なるため
1 サイクルで同時に修正した。

- **真因1（「不明」）**: `build-summarizer.ts` の `buildUserMessage()` が要約対象出力を**先頭 8000 文字**
  で切っていたため、進捗マーカー行（`🔧 Editを使用中...` 等）で埋め尽くされた長いターンでは末尾にある
  実装完了報告が丸ごと切り捨てられ、AI がシステムプロンプトの指示どおり「不明」と回答し、それが
  そのまま DB→MCP へ透過していた。DB 実値は null ではなく文字列 `"不明"`（サーバーログで確認）。
- **真因2（"No approval received"）**: この文字列自体はコードベースに存在しない。`get_build_status`
  が `Session.approvedAt` を一切参照しない設計のため、未承認と承認直後（exec 開始直後）が同じ
  `phase:'queued'` 応答に潰れ、呼び出し側モデルが誤って言い換えていたと推定。
- **副次発見**: `approve_implementation` の exec 起動失敗ロールバックが `approvedAt` を null に戻すのみで、
  先に作成した `exec` Message を削除していなかったため、失敗した submission が永久に「実行中」を
  返し続けるバグがあった。

修正内容:
- 新規 `apps/server/src/services/progress-markers.ts`（外部 import ゼロ純関数、`agents/linux/src/services/
  history-compaction.ts` の `stripProgressMarkers()` 等をバイト単位コピー）。
- `build-summarizer.ts`: `buildUserMessage()` を進捗マーカー除去＋先頭2000文字/末尾6000文字の
  `truncateOnLineBoundary()` 連結に変更（完了報告が構造的に失われなくなる）。`normalizeSummary()` に
  「不明」検疫（trim 後・大小無視の完全一致のみ対象、部分一致は誤検疫しない）を追加。
- `agent-manager.ts` の `extractBuildSummary()`（AI 要約が使えない場合のフォールバック）を先頭200文字
  切り出しから `truncateOnLineBoundary(..., 'tail')` による末尾200文字切り出しに変更（意図的な挙動変更）。
- `mcp/tools.ts` の `get_build_status`: `Session.approvedAt` を参照し未承認時は新設 `phase:'plan'` を返す。
  承認済みの全分岐に `approved`/`approvedAt` を追加。ツール description に呼び出し順序制約を明記。
- `mcp/tools.ts` の `approve_implementation`: exec 起動失敗時のロールバックで `exec` Message も削除
  （新設純関数 `buildExecMessageRollbackWhere()` を `submission-guard.ts` に追加）。

検証: `pnpm build` 6 workspace green。`apps/server` の `node --test` 254/254 pass（新規17件: build-summarizer
15件 + submission-guard 2件）。`git diff --stat -- agents/ apps/web/ packages/` 空（Agent 側は無変更）。
DB マイグレーション不要。`pm2 restart devrelay-server` が必要（人間が実施）。

### #383: 端末モード（PTY）× MCP: session ID エコーバック未実装によるapprove fail-closedの修正 (2026-09-09)

MCP `submit_instruction` はプロジェクトの「端末」設定を引き継ぐ。端末 ON のプロジェクトでは
`terminal-runner.ts`（agents/linux）が PTY で Claude TUI を起動するが、完了報告に AI セッション ID
（`aiSessionId`）を一切載せていなかった。その結果 `Session.planAiSessionId` が NULL のままとなり、
`approve_implementation` が `planAiSessionMissing` で fail-closed していた。**Windows 固有ではない**
（hp630g9 は `agents/windows` ではなく `agents/linux` を node.exe で実行しており、端末 ON のプロジェクト
であれば Linux 機でも同様に再現する。macOS Agent は PTY 経路自体を持たないため影響を受けない）。

実測: 端末 ON `cmtthpfkv018jb1md7qxc0yb0` → `planAiSessionId` NULL / 端末 OFF `cmttocjpx01f2b1mdot9h05te`
→ `planAiSessionId` 非 NULL・approve 成功・同一 session resume 成功。

- **真因（1行）**: `agents/linux/src/services/ai-runner.ts` の `onOutput(suffix, true, runResult.usageData);`
  がコールバックの第4引数（`extractedSessionId`）を渡していなかった。SDK 経路は渡していた。
- **Commit 1**（最小修正）: resume しない全ケース（`forceNewSession`・plan/exec の初回ターン等）で
  `crypto.randomUUID()` を事前採番し `claude --session-id <uuid>` で起動（`--resume` とは相互排他。
  Claude CLI は両方指定を「--session-id can only be used with --continue or --resume if
  --fork-session is also specified.」で拒否するため if/else if で強制）。完了報告の `onOutput()` に
  `aiSessionId` を配線（成功時・`cancelledByAskDisable` 時の両方）。リトライは既存 ID が
  「already in use」で即失敗するため必ず新規 UUID を採番。
- **Commit 2**: `agentScopeId` 抜け2件を修正（`terminal-runner.ts` のメイン `onExit` の
  `saveClaudeSessionId()` 呼び出し、`ai-runner.ts` のリトライ spawn）。抜けたままだと非スコープの
  `.devrelay/` にセッション状態が書かれ、MCP submission スコープ（core#336）の分離が破られていた。
- **Commit 3**: argv 構築判定・aiSessionId 優先順位判定を純関数モジュール `terminal-session-id.ts`
  （agents/linux 専用・外部 import ゼロ、`resume-priority.ts` と同じ流儀）に集約し、2箇所の重複を解消。
  併せて旧 CLI（`--session-id` 未対応）検出時にプロセス内フラグで legacy argv（画面スクレイプ）へ
  自動フォールバックする仕組みを追加。新規テスト23件追加。
- **変更範囲**: `agents/linux/` のみ（server / shared / macos / windows は無変更）。
  `node --test --test-concurrency=1` で 451→474 green（新規23件、退行ゼロ）。
- **ドキュメント訂正**: `doc/plans/windows-agent-migration-plan.md` / `doc/migrations/381_windows_scope_wiring.md`
  の「hp630g9 の fail-closed は Windows Agent 移植の遅延が原因」という誤った個別事象への紐付けを訂正
  （真因は OS 非依存の端末モード PTY 経路の穴であり、hp630g9 自体が `agents/linux` 実行機のため
  Windows Agent 移植状況とは無関係）。

### #382: 端末インタフェースモード（PTY）が Claude Code の新しい信頼確認ダイアログで無応答になる問題を修正 (2026-09-09)

Windows 機の端末インタフェースモード（terminalMode）セッションが Claude からの応答を一切返さずハングする
不具合を修正。ユーザー添付ログ（`%APPDATA%\devrelay\logs\terminal-<sessionId>.log`）から、Claude Code の
フォルダ信頼確認ダイアログが 2026-09 に **番号なし・順序反転**（`❯ No, exit` が既定選択、次点が
`Yes, I trust this folder`）のレイアウトへ変わっていたことが判明した。

- **根本原因1（検出できない）**: `detectStartupChoicePrompt()` が番号付き選択肢
  （`^\s*[❯>]?\s*1\.\s+\S`）を必須条件にしていたため、番号なしダイアログを一切検出できず、
  承認カードがチャットへ転送されないまま 15 秒の起動タイムアウトで PTY が kill されていた。
- **根本原因2（検出を緩めるだけでは危険）**: 応答処理・フォールバックが「option 1 = 既定選択」
  決め打ちの絶対位置指定（`choice > 1` のときだけ `↓`）だったため、新レイアウトでは
  Enter を送ると意図せず `No, exit`（終了）を選んでしまう構造だった。
- **修正**:
  - `terminal-parser.ts`: `extractChoicePrompt()` の戻り値に `cursorIndex`（`❯` が乗っている
    options 配列内位置）を追加。番号付きシーケンスが取れない場合のフォールバックとして、
    カーソル行のテキスト開始列を基準に上下の兄弟行を収集する `extractCursorListOptions()` を新設
    （列基準にすることで見出し `Security guide` や指示行 `Enter to confirm · Esc to cancel` を
    誤って選択肢に含めない）。`detectStartupChoicePrompt()` は番号付き **または** 番号なし
    カーソルリストのいずれかで true を返すよう拡張。
  - `terminal-runner.ts`: 応答方式を「option 1 からの相対移動」に統一する `answerChoice()` を新設し、
    startup choice / mid-session choice / bypass permissions 自動承認の 3 経路すべてで
    `meta.cursorIndex` 基準の相対移動に置き換え。`onChoiceRequest` 未配線時のフォールバックは
    「option 1 自動選択」を廃止し、`trust this folder` 等の安全な選択肢が意味的に特定できた場合の
    み自動選択、特定できなければ**何も押さない**（`No, exit` を誤って選んで終了させるより安全）。
  - 起動タイムアウト時の診断メッセージに、レイアウト非依存の `detectTrustPrompt()`（既存だが
    呼び出し元ゼロだった）による「フォルダ信頼確認が未応答のまま残っている」旨の警告を追加。
- **対象範囲**: `agents/linux`（Windows CLI Agent もこのコードを使用）のみ。`agents/macos` /
  `agents/windows`（Electron GUI 版）に `terminal-*.ts` は存在せず無関係。`apps/server` / `apps/web`
  / `packages/shared` は無変更。
- **テスト**: 新規 `agents/linux/tests/terminal-parser.test.mjs`（13 件）に、今回の実障害ログの実文面
  を含む新レイアウト・旧レイアウト（回帰防止）・bypass permissions・AskUserQuestion形式（#228/#232
  回帰防止）・誤検出防止・スクロールバック優先順位（#232 回帰防止）のケースを収録。
- **反映**: `apps/server` 無変更のため DB マイグレーション・`pm2 restart` 不要。対象 Windows 機で
  `u`（Agent 更新）のみで反映。

### #381: Windows Agent 移植 サブサイクル C — agentScopeId/resumeSessionId/turnId 受信配線 (2026-09-09)

core#336（MCP submission 単位の会話セッション境界）は Linux/macOS では完成済みだったが、Windows は
サブサイクル A（#378）・B（#379）で純モジュール配置・ストア層置換のみ済みで、呼び出し側の受信配線が
無かったため実効果ゼロ（サーバーは `agentScopeId`/`resumeSessionId`/`turnId` を送信していたが Windows
Agent がすべて無視）。本サイクルで Windows も配線し、最大の実害
（server の `Session.planAiSessionId` が永久に null → Windows マシンへの MCP `approve_implementation`
が fail-closed のまま）を解消した。

- **commit1 (C1+C2)**: `connection.ts`/`ai-runner.ts` に `agentScopeId` を9+18箇所配線。
  従来 `payload.resumeSessionId` を完全に無視していた欠陥を `decideResume()`（A で配置済みの純関数）
  導入で修正。R-B2（`saveClaudeSessionId` の4引数形取り違え）を明示 `undefined` で防止
- **commit2 (C3)**: `OutputCallback` を5引数形に拡張し、完了報告（`agent:ai:output` の
  `isComplete=true`）に `aiSessionId`/`aiTool`/`turnId` のエコーバックを追加（server 側の
  `planAiSessionId` 紐付けに必須）。TDZ 回帰テスト新設。retry 経路に Linux パリティ修正
  （`allowedTools` 継承漏れで plan ターンの retry が読み取りツールを全喪失する既存欠陥を解消）も同梱
- **commit3 (C1b)**: `isEphemeralSession()` ゲートを読み取り・書き込み同時に導入（#348）。
  ask-member/teamexec-member/askDesc セッションが projectPath 上の永続状態
  （conversation.json/claude-session-id/context-usage/.devrelay-output）を対話セッションと
  共有しないようにした。片方だけ先行導入すると新規リグレッションになるため承認ノートの指定どおり
  1コミットにまとめた。`ai-runner.ts` の `persistProjectState` ガードは Windows CLI 経路の2箇所のみ
  （Linux の残り4箇所は Claude Agent SDK 専用でWindowsに対応箇所なしと実測確認）
- **commit4 (C4)**: 完了保存時に `stripProgressMarkers()` を適用（#372 の save 側、Windows 未移植だった
  片翼を解消）。`scope-wiring.test.mjs` 新設（R-B2 トリップワイヤ + `handleAgreementApply` に
  `agentScopeId` が将来追加されないことの固定化）。`doc/migrations/381_windows_scope_wiring.md` で
  R-B1（`u` 後の初回 MCP submission が一度きり新規セッションから始まる）を明文化
- 全コミットで `pnpm exec tsc --noEmit`/`pnpm build`（6 workspace）/`node --test
  --test-concurrency=1`（windows/linux/macos 個別実行）を実施し非退行を実測（windows 90→93→93→98、
  linux 438、macos 384+1skip すべて維持）
- **対象**: `agents/windows/` + `doc/` のみ（`apps/server`/`agents/linux`/`agents/macos`/
  `packages/shared` 無変更、DB マイグレーション不要、server 再起動不要）
- **反映**: commit+push 後、各 Windows 機で `u`。実機 E2E 手順は devlog
  `doc/devlog/2026-09-09_104210.md` に記載（けいすけ側で実施）

### #380: MCP ツールの長文切り詰め改善（get_conversation_history / get_build_status） (2026-09-09)

exec 完了報告の commit hash / push 結果はメッセージ末尾にあるが、`get_conversation_history` が
先頭 2000 文字固定で切り詰めるため MCP 経由では読めなかった（#378/#379 で2回連続発生）。

- 新規外部 import ゼロ純関数モジュール `apps/server/src/services/content-truncate.ts`
  （`stop-reason.ts` と同じ流儀）に `truncateOnLineBoundary(text, maxLength, keep)` を追加。
  `keep`（残す側）と `truncatedSide`（捨てた側、`keep` の逆）を JSDoc とテストで明示的に固定。
  行境界カット（CRLF の孤立 `\r` 除去・サロゲートペア境界の安全処理）を両方向に実装し、
  「改行なし」「窓内唯一の改行が境界外」等でも空文字を返さない不変条件をテストで保証
- `get_conversation_history` に `tail: boolean` 入力を追加（既定 false = 先頭保持）。`truncated` に加え
  `truncatedSide`（`truncated:false` のときはキー自体を出さない）を追加。ローカル定数
  `MAX_CONTENT_LENGTH` は削除し新モジュールの `CONVERSATION_MAX_CONTENT_LENGTH`（2000、値不変）に統一
- `get_build_status` に `tail` フィールド（最新 AI メッセージ末尾 1500 文字固定・新規入力パラメータには
  しない）を追加。`latestMsg` クエリを `buildLog` 検索より前に移動し `select: { content: true }` で
  列を絞ることで、他分岐の無駄な列取得（`usageData` 等）も削減。`summary`/`truncated`/`stopReason`
  等の既存フィールドは無変更
- commit hash の正規表現抽出は行わない（v2 で agent の完了報告に構造化フィールドを足す方が筋、
  今回はスコープ外）
- 6 workspace green・`apps/server` 194→**223**（新規 29 件）・shared 47/linux 438/macos 384(+1skip)
  すべて非退行（`--test-concurrency=1` で実測）
- 静的検証: `git diff --stat -- agents/ apps/web/ packages/ apps/server/prisma/` 空、新モジュール
  本体/dist とも `import`/`require` 0 件、diff に `RegExp`/`match(` の追加なし、既存上限
  （`.slice(0, 500)` / `build-summarizer.ts` の 200・8000）は diff マーカーなしで不変
- **対象**: `apps/server` のみ（`prisma/`/`agents/`/`apps/web/`/`packages/` 無変更）
- **反映**: server 再起動が必要（DB マイグレーション不要・agent `u` 不要）。`pm2 restart` は
  人間が実施

### #379: Windows Agent 移植 サブサイクル B — ストア層の置換 + 先送りテスト + JSDoc 3 OS 修正 (2026-09-09)

サブサイクル A（#378）で先送りにした `session-store.ts` / `conversation-store.ts` を
`agents/linux` 版で byte-for-byte 置換し、A で green にできなかった 3 テストを回収。
`agents/windows/src/services/connection.ts` / `ai-runner.ts` は無変更（`git diff` 空を実測維持）。

- **B1**: `session-store.ts` を linux 版で置換（`resolveScopeDir()` 経由化 / `SessionMeta` +
  `loadSessionMeta()` / `saveClaudeSessionId(path, id, mode?, scope?)` 4 引数化）。
  `session-store-scope.test.mjs`（3件）を verbatim コピー
- **B2**: `conversation-store.ts` を linux 版で置換（`mutateConversation()` 新設・`markExecPoint()` が
  内部でロック+ディスク再読込+アトミック書き込みを行うよう変化・`getConversationContext()` へ
  進捗マーカー除去/プラン区間絞り込みを適用）。`conversation-store-scope.test.mjs`（5件）+
  `path-mutex.test.mjs`（10件）を verbatim コピー
- **B3**: `session-scope.ts` / `path-mutex.ts` / `atomic-write.ts` の JSDoc 不変条件コメントを
  「linux と macos」→「linux と macos と windows」に 3 OS × 3 ファイル = 9 行修正。
  コメント以外は無変更（md5sum で 3 OS 一致を再確認）
- windows テスト 72→**90**（+18）・linux **438**・macos **384**(+1skip) すべて非退行（`--test-concurrency=1`
  で安定実測。デフォルト並行実行では node --test 内部の IPC デシリアライズ起因と見られる
  flaky failure が3OSとも散発したため、確定値は逐次実行で取得）
- R-A1（`markExecPoint` が `sessionInfo.history` 引数を無視しディスクから読み直す挙動）を事前調査で
  検証済み：単一セッション正常系では従来と結果同一。差が出る3経路（D1: 保存失敗時の自己修復喪失/
  D2: 複数セッション同時実行時の lost update 解消＝改善/D4: 既存の projectPath 不一致バグの露出面拡大）
  はサイクル C への申し送りとして `doc/migrations/379_windows_store_layout.md` に明記
- macOS の両ストアも linux と byte 不一致・`history-compaction.ts`（#372）自体が macOS 未移植のまま
  （本サイクルは対象外、既知の積み残し）
- **対象**: `agents/windows`（+ `agents/linux`/`agents/macos` は B3 のコメント 9 行のみ）。
  `apps/`/`packages/`/`prisma/` 無変更
- **反映**: server 再起動不要・DB マイグレーション不要。Windows 機は次回 `u` で反映（レイアウト変更は
  本サイクルでは発生しない、詳細は `doc/migrations/379_windows_store_layout.md`）
- 移植元 hash: `9c49644`(#376) / `8c1dc69`(#377) / `a6f0e3f`(#348) / `4e2bcae`(#372)

### #378: Windows Agent 移植 サブサイクル A — 純モジュール + テスト基盤の追加 (2026-09-09)

`agents/windows` は core#376（`9c49644`）/ #377（`8c1dc69`）に含まれておらず、#348/#372/#375/#376/#377 の
4〜5 サイクル分の Agent 層変更が未反映だった問題の是正（Option A「Linux 構造に寄せる」、全 5 サブサイクルの
最初の 1 本）。呼び出し元ゼロ・挙動変更ゼロの純追加のみ。

- 8 モジュール（`scope-dir.ts`/`resume-priority.ts`/`session-scope.ts`/`path-mutex.ts`/`atomic-write.ts`/
  `plan-file-store.ts`/`sdk-stop-reason.ts`/`history-compaction.ts`）を `agents/linux/src/services/` から
  `agents/windows/src/services/` へ byte-for-byte コピー（`md5sum` 実測で一致確認）
- `agents/windows/tests/` を新設し 7 テストを verbatim コピー、`package.json` に `"test": "node --test tests/"` を追加
- 依頼当初の「10 テスト」のうち `session-store-scope`/`conversation-store-scope`/`path-mutex` の 3 本は、
  windows の `session-store.ts`/`conversation-store.ts` が旧構造のまま（`agentScopeId`/`mutateConversation`
  未対応）で green にできないため次サブサイクル B へ送付（`path-mutex.ts` 本体は予定どおりコピー済み）
- `connection.ts`/`ai-runner.ts`/`session-store.ts`/`conversation-store.ts` は無変更。どの新規ファイルからも
  import されていないことを grep + `git diff --stat` で機械的に確認
- windows テスト 72 件 pass、linux 438 件 pass（退行なし）、`git status` は `agents/windows/`+`doc/` のみ
- Plan 全文を `doc/plans/windows-agent-migration-plan.md` へ退避
- **対象**: `agents/windows` のみ。`apps/`/`packages/`/`prisma/`/`agents/linux`/`agents/macos` 無変更
- **反映**: server 再起動不要・DB マイグレーション不要。Windows 機は次サブサイクル以降で配線が入るまで挙動変化なし

### #377: SDK maxTurns 打ち切りの可視化と上限の設定可能化 (2026-09-08)

Claude Agent SDK が `maxTurns` 上限に到達して打ち切られても、DevRelay がこれまで「正常完了」として
報告していた問題を修正。実測（打ち切りexec 2件が228/209ツール呼び出し、正常完了2件が84/28）で確定した
とおり、result メッセージの `subtype`（`success` / `error_max_turns` / `error_during_execution` /
`error_max_budget_usd` / `error_max_structured_output_retries`）を一切見ずに `isComplete=true` を
送っていたことが原因。

- **agent（linux/macos）**: 新規 `sdk-stop-reason.ts`（外部 import ゼロ・両 OS byte-for-byte 同一）で
  `mapResultSubtypeToStopReason()` により `stopReason`（`'success'` | `'max_turns'` | `'error'` | `'aborted'`）
  を判定し、`OutputCallback` 第 5 引数として完了報告に伝播。`maxTurns` は既定 200→400 に引き上げ、
  env `DEVRELAY_SDK_MAX_TURNS` で上書き可能（crontab `@reboot` 行の `export` 経由のみ、`.env`/`config.yaml`
  からは渡せない）
- **【最重要の修正】resume 誤判定の解消**: `error_max_turns` は SDK 型定義上 `is_error: true` を伴うため、
  従来コードの `if (m.is_error && options.resumeSessionId) { resumeFailed = true }` に食われ、
  打ち切り報告が送られないばかりか `connection.ts` が `composeFullPrompt(true)` でプロンプト全体を
  再実行していた（実測 228/209 回の正体）。stopReason 判定を resumeFailed 判定より前に行い、
  `stopReason === 'max_turns'` を resumeFailed から除外することで解消
- **server**: `BuildLog` に `stopReason String?` を追加（手順は `doc/migrations/377_sdk_max_turns_stop_reason.md`）。
  新規 `stop-reason.ts`（`normalizeStopReason`/`isStopReasonTruncated`/`applyStopReasonMark`）を使い、
  `agent-manager.ts` は途中終了時に DB 保存内容・完了通知の先頭へローカライズ済みマーク
  （`⚠️ 途中終了（{stopReason}）: `）を付与（`output` 自体には混ぜない）。空出力の打ち切りでも
  BuildLog を作成するようゲートを緩和。`get_build_status`（MCP）に `truncated`/`stopReason` を追加
  （既存フィールドの型・意味は無変更）
- **対象 OS**: Linux / macOS。Windows は `maxTurns` を持たない CLI spawn 経路のためスコープ外
  （`stopReason` 未送信 → サーバー側で `'success'` 扱い、従来どおり）
- **反映**: ALTER 1 本 → `npx prisma generate && pnpm build` → `pm2 restart devrelay-server` → 全 Linux/macOS `u`
  （ロールバックは crontab に `DEVRELAY_SDK_MAX_TURNS=200` を追記）

### #376（旧 core#336）: MCP submission 単位の会話セッション境界導入 (2026-09-08)

MCP `submit_instruction`（plan）→ `approve_implementation`（exec）の submission 単位で会話セッションの境界を分離。
従来は同一プロジェクトへの並行 submission が resume 先や会話履歴（`conversation.json`/`claude-session-id`）を
取り違える構造だった（2026-09-01 の輻輳事故と同根）。

- **DB**: `Session` に `planTurnId` / `planAiSessionId` / `planAiTool` / `approvedAt` の 4 カラムを追加
  （すべて nullable、既存行は無変更のまま残る。手順は `doc/migrations/376_session_scope.md` 参照）
- **agent**: `resolveScopeDir()` により `agentScopeId`（= submissionId）指定時のみ
  `<projectPath>/.devrelay/sessions/<agentScopeId>/` に読み書きを分離（`agentScopeId` 未指定の対話経路＝
  WebUI/Discord/Telegram/LINE は従来どおり `.devrelay/` 直下のまま＝挙動無変更）。resume 優先順位は
  `decideResume()` に集約（`resumeSessionId`（明示） > `forceNewSession` > スコープ内保存 ID）。
  完了報告には `aiSessionId` / `aiTool` / `turnId` をエコーバックする（`OutputCallback` 第 4 引数
  `extractedSessionId` を新設し TDZ を回避）
- **server**: `submission-guard.ts` の `evaluateApproveGuard()` が approve 時に
  project/user 一致・plan 完了・`planAiSessionId` 存在を検証し、`updateMany({ approvedAt: null })` による
  atomic claim で二重 approve を防止（claim 失敗時は自分がセットした `approvedAt` とのマッチ条件で
  自 claim のみ解放）。`planAiSessionId` は `planTurnId` 一致時のみ保存し、遅延した exec/retry の
  完了報告による誤上書きを構造的に防ぐ
- **対象 OS**: Linux / macOS。**Windows は未移植**（Windows 機からの MCP approve は `planAiSessionId` が
  null のまま fail-closed になる＝安全側。対話経路は影響なし）
- **反映**: ALTER 4 本 → カラム検証 → `pnpm build` → `pm2 restart devrelay-server` → 全マシン `u`
  （Windows は移植後）

### #371: Servers タブ切り替え時に他サーバーのタブが残る不具合を修正 (2026-09-07)

ユーザー報告「左の TISA というサーバーを選択すると、右のタブバーに devrelay（別サーバー配下のタブ）が残ってしまう」を修正。
原因は #369 が `visibleTabs` に入れた「アクティブなタブは選択中サーバーに属さなくても常に表示する」という例外条項（`|| t.projectId === activeTabId`）と、
`handleSelectServer` がサーバー切り替え時に `activeTabId` を貼り替えないことの組み合わせで、サーバーを切り替えるたびに必ず前のサーバーのタブが1枚残っていた。

- `visibleTabs` から `|| t.projectId === activeTabId` の例外条項を撤去（空サーバーの全タブ表示という #369 の救済措置は維持）
- `handleSelectServer`: 選択したサーバーに現在の `activeTabId` が属していなければ、そのサーバーに属する最初の開いているタブへ貼り替える（開いているタブが無ければ何もしない）
- `handleSelectProject`: 選択したプロジェクトが現在の `activeServerId`（非空）に属さない場合、そのプロジェクトを含むサーバーへ `activeServerId` を追従させる（`registerToActiveServer` による自動登録が同一呼び出し内で発火した場合はこの追従判定をスキップ、stale closure による誤判定を防止）
- マウント時復元: 復元した `activeServerId` に属する最初の開いているタブを初期アクティブタブに選ぶ（属するタブが無い/サーバーが空/「すべて」の場合は従来どおり先頭タブにフォールバック）
- 変更ファイルは `apps/web/src/pages/ChatPage.tsx` の1本のみ（DB/API/Agent 変更なし）

### #370: Servers タブ / タブバー操作で意図せず別サーバーにプロジェクトが追加される不具合を修正 (2026-09-07)

ユーザー報告「TISA を選択した状態で `devrelay/devrelay-fmv`（別サーバー配下のプロジェクト）をクリックすると TISA に追加されてしまう」を修正。
#369 で自動登録処理を `handleSelectProject` の**無条件の先頭**に移動したことの副作用で、この関数は Agents タブの行クリック・Servers タブの行クリック・TabBar のタブ切り替えの **3 箇所から共有**されており、
「開く／切り替える」だけのつもりの操作でも常に登録が発火するようになっていた。

- `handleSelectProject(projectId, registerToActiveServer = false)` として第2引数を追加し、自動登録ブロックを `if (registerToActiveServer && currentServerId)` でガード（opt-in 化）
- Agents タブの行クリック（`ChatPage.tsx:1187`）のみ `onSelectProject(project.id, true)` として明示的に opt-in
- Servers タブの行クリック（`ChatPage.tsx:1358`）と TabBar のタブ切り替え（`onSelectTab`, `ChatPage.tsx:3305`）は無変更（既定値 `false` を継承し、登録されなくなる）
- `TabBar` の `onSelectTab` 型は `(projectId: string) => void` のまま（1引数のみ呼び出し）で、Sidebar 側の `onSelectProject` 型に optional な第2引数を追加しても型的に安全
- ref 経由での最新値参照（`activeServerIdRef`/`serversRef`）や、登録処理を早期 return より前に置く配置は #369 のまま維持（★表示中のプロジェクトやアクティブタブ自身のクリックでも Agents タブなら登録が効く）
- タブバー→サーバー行への D&D（`onAddProjectToServer`）は明示的なジェスチャーのため変更なし

### #369: Servers タブへのプロジェクト自動登録が実質機能していなかった不具合を修正 (2026-09-06)

ユーザー報告「Servers タブでサーバーを全削除して作り直したら、Agents タブのプロジェクトが新サーバーに登録できない」を調査した結果、
Team/TeamMember の残留データ問題ではなく（`chat_servers` は `UserSettings` の単一 JSON レコードで、削除は配列全体を上書きするため残留は起きない）、
`ChatPage.tsx` の `handleSelectProject` に3つの独立したロジック欠陥が重なっていたことが判明。

- **原因A**: 自動登録処理が `if (!existingTab)`（新規タブ作成時のみ）の内側にあり、**既にタブが開いている（★表示の）プロジェクトをクリックしても登録されなかった**（報告された症状そのもの）
- **原因B**: 関数冒頭の早期 `return`（`activeTabIdRef.current === projectId`）により、**現在アクティブなタブと同じプロジェクトも登録対象から漏れていた**
- **原因C（実質的な主因）**: `handleSelectProject` の `useCallback` 依存配列に `activeServerId` が含まれておらず、クロージャが初期値 `null` を永久にキャプチャ — `if (activeServerId)` が常に false 評価となり、**自動登録がほぼ常に無効化されていた**
- 加えて D&D 経路も、新規作成サーバーは `projectIds` が空のため `visibleTabs` のフィルタでタブバー自体が空になり（`TabBar` は `tabs.length === 0` で `return null`）、唯一のドラッグ元が消滅するデッドロックがあった（`handleCreateServer` が作成直後に新サーバーを自動選択するため、作成した瞬間に発生）
- `handleRemoveProjectFromServer` も `activeServerId` 固定で編集しており、非アクティブな展開中サーバーの × ボタンを押すとアクティブサーバー側が誤って変更される副作用も併せて発見・修正

**修正**（`apps/web/src/pages/ChatPage.tsx` のみ、DB/スキーマ変更なし）:
- 既存の `tabsRef`/`activeTabIdRef` パターンに倣い `activeServerIdRef`/`serversRef` を追加し、自動登録処理を関数の**先頭**（早期return・新規タブ判定より前）に移動 → 原因A・B・Cを解消
- `visibleTabs` は空サーバー（`projectIds.length === 0`）のときフィルタせず全タブを表示、かつアクティブタブは常に表示対象に含める → D&D デッドロック解消
- 空状態メッセージ（旧「Agents からプロジェクトを追加」）を実際に機能する操作内容に修正
- `handleRemoveProjectFromServer(serverId, projectId)` にシグネチャ変更し、対象サーバーを明示的に指定するよう修正

- **検証**: `pnpm build` 6 workspace green（`apps/web` 単体ビルドも型エラーなしを個別確認）

---

### #368 Phase2a: Devin プランモード読み取り専用強制の再設計 — git 自動復元ガード方式へ全面転換（サブサイクル A〜E）(2026-09-06)

#368 Phase1（直後のエントリ参照）で確定した真因——Devin は複合シェルコマンドを個々の裸コマンド名に分解して
パーミッション判定するため、`Exec()` プレフィックス一致の allow/deny-list（#260〜#363 で積み上げた方式）は
原理的にモグラ叩きにしかならない——を受け、方式そのものを全廃し「Devin のプランターンは常に `dangerous`
相当で起動 + 前置きプロンプトで調査に徹させる + git 自動復元ガードでターン終了後に書き込みを機械的に
巻き戻す」という設計に転換した。前セッションが巨大3ファイル（`connection.ts`/`ai-runner.ts`/
`session-store.ts` ×3 OS、合計約20万トークン）を1セッションで読もうとして auto-compact 無限ループに陥り
15.6分・約17.8万トークンを空回りして強制停止した反省から、1サブサイクル=1セッションの5分割（A〜E）で実施。

- **サブサイクル A**: 新規 `git-guard-core.ts`（純関数、3 OS byte-for-byte 同一）+ `git-guard.ts`（I/O 層、
  `execFile`+`shell:false`）+ `devin-plan-prompt.ts`（前置きプロンプト、複合コマンドの使用を明示的に許可）を
  追加。この時点では呼び出し元ゼロ・挙動変更ゼロ。
- **サブサイクル B**: `session-store.ts` に `DEVIN_PERMISSION_MODE_FILE` マーカーの save/load/clear を追加し
  「セッションIDとモデルは常に対で扱う」不変条件の3つ目の要素として配線。この時点でもマーカーは誰も読まない。
- **サブサイクル C（唯一の挙動変更サイクル）**: `usePlanMode = isPlanTurn && !isDevin` により Devin のプラン
  ターンは常に `dangerous` 相当で起動するよう分離。`isDevin && isPlanTurn` のときだけ前置きプロンプトを注入し、
  ターン実行を `try`/`finally` で挟んで `captureBaseline()`/`restoreToBaseline()`（git ガード）を配線。resume
  ゲートを「プランモードかどうか」から「前回と同じパーミッションモードかどうか」（`devin-permission-mode`
  マーカー比較）に切り替え。非 git リポジトリでは `devin.planGuardUnavailable` を通知して続行（#325 静かな
  フォールバック禁止）。
- **サブサイクル D**: サブサイクル C で到達不能になった旧コードを削除——`devin-plan-config.ts`（3 OS）+
  テスト2本、`isDevinSmartUnavailableLine()`、`devinPlanToolRejected`/`devinFallbackToolRejected` の
  リトライブロック、`devinPlanConfigApplied`/`permissionModeSmart` フラグ。挙動は1バイトも変わらない。
- **サブサイクル E（本サイクル）**: ドキュメント整備（`README.md`/`rules/project.md`/本ファイル/`doc/devlog/`）
  + 全体静的検証の再実行 + A〜E 全コミットの `origin/main` への push。コード変更ゼロ。
- **git ガードの設計**: 未追跡ファイルは削除せず `.devrelay/reverted/<ISO8601>/` へ退避、追跡済み変更は
  `git reset`→`git checkout` で復元。ターン開始時点で既に dirty だったファイルは同一ステータスのままなら
  対象外とする保守的な判定。`.git`/`.devrelay`/`.devrelay-output` は常に対象外。
- **検証**: 各サブサイクルで `pnpm build` 6 workspace green・`node --test` を workspace ごと個別実行して
  非退行を確認済み（詳細件数は各サブサイクルの完了時点で確認済み、本サイクルでも静的検証スイープを再実行し
  A〜D で `apps/`/`packages/`/`prisma/` に一切変更が無いことを再確認）。
- **反映**: A〜D はローカル commit のみで進め、本サイクル（E）で `origin/main` へ push。**push しただけでは
  各マシンに届かない** — `u`（Agent 自己更新、`git fetch && git reset --hard origin/main`）が別途必要。
  実際に挙動が変わるのは唯一 C の内容であり、最優先の反映先は Devin 搭載機（`DESKTOP-5U400FO/lfuser` /
  `Lafit`）。`apps/server`/`apps/web`/`prisma` は Phase2a を通じて完全無変更（`packages/shared/src/i18n.ts`
  のみ変更、C の3キー追加）のため **DB マイグレーション不要**、**`pm2 restart devrelay-server` は必須では
  ないが実施しても害はない**（i18n カタログは Agent 側 `tChat()` 経由で参照されるため Agent の `u` で届く）。
- **残件（次サイクル以降）**: Phase 3（`p,`/`i`/`revert` コマンド + git ガードの手動操作 + 検証コマンド）、
  Phase 4（Agreement v6→v7、`output-collector.ts` の `PLAN_MODE_INSTRUCTION` 整理、3 OS で `'v6'`/`'v4'`
  と不整合な Agreement バージョン表記の解消を含む）。

### #368 Phase1: Devin プランモード「exec 無しで無言終了する」問題の可視化（Phase2〜4 は未着手・見送り）(2026-09-06)

ユーザー報告「devinでexec無しでエラー。原因教えて」を調査した結果、#260〜#364 まで積み重ねてきた
「Devin の Exec 許可コマンドを1つずつ allow-list に追加していく」方式が構造的にモグラ叩きであると判明。
Devin は複合シェルコマンド（`a && b`、`a ; b`、パイプ）をパーミッションチェック時に**個々の裸コマンド名に
分解して**判定するため、どれだけ allow-list を積み増しても新しい組み合わせで再発する。また、並列ツール呼び出しの
うち1つでも拒否されると「Interrupting stop token」でターン全体がキャンセルされ、exit 0・出力ゼロという
「無言終了」に見える（実際は拒否されているのに、ユーザーには何も表示されない）。

ユーザーが添付した依頼書に基づき、旧プラン `keen-purring-crystal.md` を破棄し新プランを承認。全4フェーズの
うち **Phase1（無言終了の可視化、アーキテクチャに依存せず即効性のある修正）のみ本サイクルで完了・検証済み**。

**Phase1 実装内容**（`agents/{linux,macos,windows}` の3 OS、byte-for-byte 同一を `diff` で確認済み）:
- `devin-diagnostics.ts`: `isDevinToolRejectionText()` に新しい拒否検知パターンを追加。
- `devin-atif.ts`: 新規 `extractBlockedCommands()` — ATIF エントリを逆順スキャンし、拒否predicateに
  一致する実際のコマンド文字列を抽出（`devin.blockedCommands` として、汎用文言ではなく実際に拒否された
  コマンドをそのままチャットに表示、#325「静かなフォールバック禁止」に準拠）。
- `ai-runner.ts`: `devinTurnFailed` 判定条件を拡張。異常終了時は `fs.unlinkSync(devinExportPath)` で
  ATIF を即座に消さず、証拠保全のため保持する分岐を追加。「Block A」（無言 exit 0 の汎用診断）と
  「Block B」（プランモードのインライン診断）という重複していた2つの診断ブロックを、単一の
  `emitDevinPlanDiagnosis()` に統合（#304 型の同期漏れ再発防止）。
- `packages/shared/src/i18n.ts`: `devin.blockedCommands`（拒否コマンド実測表示）・`devin.emptyExitZero`
  （拒否根拠が一切取れなかった場合の最終フォールバック文言、stderr末尾を付記）の2キー追加（ja/en）。
- テスト: `devin-atif.test.mjs`（+171行、新規ケース含む）・`devin-diagnostics.test.mjs`（+15行）を
  linux/macos に追加、byte-for-byte 同一を維持。

**Phase2（Exec allow/deny 生成の全廃）は着手したが未完了のまま差し戻した**: 実装中にセッションが
auto-compact のローテーションで中断され、`agents/linux/src/services/devin-plan-config.ts` のみが
新シグネチャ（パラメータなし・`permissions` ブロック生成を全廃）に変更された状態で、呼び出し元の
`ai-runner.ts`（linux）は旧シグネチャのまま、かつ macOS/Windows の `devin-plan-config.ts` は無変更という、
ビルドが通らず 3 OS 間の一貫性も崩れた状態で残っていた。**このコミットに含めるとビルド不能な状態を
本流に取り込むことになるため、`git checkout --` で該当2ファイルを直前の commit 時点（HEAD）へ差し戻し、
Phase1 の成果のみを確定させた**（Phase2 自体の設計方針は否定されていない、単に「未完成のまま持ち越さない」
判断）。**Phase2（`devin-plan-config.ts` の Exec allow/deny 全廃）・Phase3（`p,`/`i`/`revert` コマンド +
git ガード + 検証コマンド追加）・Phase4（Agreement v6→v7）はいずれも次サイクル送り**。

**検証**: `pnpm build` 6 workspace green、`node --test` を workspace ごと個別実行で `packages/shared`
43/43・`apps/server`153/153・`agents/linux`340/340・`agents/macos`301 pass + 1 skip、すべて green。
`devin-atif.ts`/`devin-diagnostics.ts`とその対応テストが3 OS間で byte-for-byte 同一であることを
`diff` で確認、`grep -c 'require(' apps/web/dist/assets/index-*.js`=0。

**変更ファイル**（12件、新規ファイルなし）: `agents/{linux,macos,windows}/src/services/{ai-runner,
devin-atif,devin-diagnostics}.ts`、`agents/{linux,macos}/tests/{devin-atif,devin-diagnostics}.test.mjs`、
`packages/shared/src/i18n.ts`。DB マイグレーション不要、`apps/server`/`apps/web`は完全無変更のため
**server再起動不要**。**Agent側が本体のため各マシンの`u`が必須**。実チャットでの E2E 確認（拒否コマンドが
実際に表示されること、`emptyExitZero`のフォールバック表示）は人間の反映後に別サイクルで実施。

### #367: WebUI 管理者メニュー（Settings→System タブ・サーバー再起動）をシステム管理者のみに限定 (2026-09-06)

ユーザー報告「僕以外の人もサーバー再起動できると思う」を実測で確認: `POST /api/services/restart/server`は
`authenticate`のみでロール/所有者チェックが皆無、`SettingsPage.tsx`のSystemタブは全ユーザーに常時表示されていた。
「システム管理者」は`OrganizationMember.role`（テナント内権限）とは別軸と判断——唯一の組織のadminは無関係な
顧客テナント管理者で、実運用者自身はOrganizationMember行を持たないため組織ロールでは両方向に誤る。

**採用した設計**: 環境変数allowlist `DEVRELAY_SYSTEM_ADMIN_EMAILS`（カンマ区切り、未設定/空なら全員false=
fail-closed。`.env`編集権限と付与権限が一致するため権限昇格が構造的に起きない）。新規
`apps/server/src/services/system-admin.ts`（外部importゼロの純関数`parseSystemAdminEmails`/
`isSystemAdminEmail`/`getSystemAdminAllowlist`/`requireSystemAdmin`）+ `tests/system-admin.test.mjs`
（23件）。`api.ts`の2エンドポイントに`requireSystemAdmin()`ガードを追加、`POST /api/services/restart/agent`
（Agentをpm2登録禁止のこの機体では`pm2 restart devrelay-agent`が常に失敗し握りつぶして嘘の成功を返していた）
をハンドラごと削除、`GET /api/services/status`からAgentプローブも削除。`auth.ts`の`formatUser()`単一情報源に
`isSystemAdmin`を追加（register/login/me/Google OAuth callbackの4経路に自動反映）。`apps/web/src/lib/api.ts`
の`User`に`isSystemAdmin?`追加、`services.restartAgent()`削除。`SettingsPage.tsx`: `visibleTabs`（
`isSystemAdmin`でSystemタブをフィルタ）を導入しタブ一覧描画・矢印キー操作を差し替え、Systemパネルを
`{isSystemAdmin && (...)}`でDOM自体から除外、`services.status()`を`isSystemAdmin`依存の専用`useEffect`に
分離（非管理者が毎回403を踏まないため）。

**検証**: `pnpm build`6 workspace green、`node --test`個別実行で`packages/shared`43/43・`apps/server`
153/153（新規23件）すべてgreen、`grep -c 'require('`(web)=0、`grep -rn 'devrelay-agent' apps/server/src`=0件、
`/api/machines/:id/restart`（既存の所有者スコープ済みAgent再起動、正しい経路）は無変更を確認。

**変更ファイル**（6件、新規2）: `apps/server/src/services/system-admin.ts`+`tests/system-admin.test.mjs`
（新規）、`apps/server/src/routes/{api,auth}.ts`+`apps/web/src/lib/api.ts`+
`apps/web/src/pages/SettingsPage.tsx`。DBマイグレーション不要。**反映**: `apps/server/.env`に
`DEVRELAY_SYSTEM_ADMIN_EMAILS=<運用者メール>`を追加（fail-closedのため`pm2 restart`より前に必須）→
`pm2 restart devrelay-server`（人間が実行、`import 'dotenv/config'`により`.env`は起動毎に読み直されるため
`--update-env`不要）。E2E（運用者はSystemタブ表示・再起動可能、組織adminだがシステム管理者でないユーザーは
Systemタブ非表示、`?tab=system`直打ちでGeneralに落ちる、非管理者トークンでのcurlが403）は人間が反映後に実施。

### #366: 実行時間の上限を 45分 → 120分 に引き上げ（#355 SDK loop-guard の wall-clock）(2026-09-06)

ユーザーが実チャットで正常進捗中の実行を「実行時間の上限に到達」で強制停止される事故に遭遇。約46.3分・auto-compact 11回で
`🛑 停止しました: 実行時間の上限に到達` となったが、`compactLoop`（無進捗3回連続）や`toolRepeat`（同一ツール5連打）には
一致せず、`#355`で導入したwall-clock上限（既定45分）が「進捗はあった正常な長時間作業」を時間だけを理由に打ち切っていたと判明。

**原因**: `agents/{linux,macos}/src/services/sdk-loop-guard.ts`の`DEFAULT_WALL_CLOCK_MS`（既定45分=2,700,000ms）。
このAgent側の値は`rules/project.md`に明記済みの不変条件「サーバー側の無応答ハードタイムアウトより必ず先に発火させること」を
満たすため`apps/server/src/services/session-manager.ts`の`PROGRESS_HARD_TIMEOUT`（既定60分）と対で設計されていた。

**修正**: 両方の既定値を2倍以上の比率を保ったまま引き上げ、不変条件（Agent < サーバー）を維持したまま引き上げた。
- Agent側 `DEFAULT_WALL_CLOCK_MS`: 45分(2,700,000ms) → **120分(7,200,000ms)**
- サーバー側 `PROGRESS_HARD_TIMEOUT`: 60分(3,600,000ms) → **150分(9,000,000ms)**
- `compactLoop`(3)/`toolRepeat`(5)の無進捗ループ検知閾値は無変更（今回の問題と無関係のため維持）。
- 両方とも既存の env（`DEVRELAY_SDK_WALL_CLOCK_MS`/`DEVRELAY_PROGRESS_HARD_TIMEOUT_MS`）で個別に上書き可能な設計は無変更。

**変更ファイル**（9件、新規ファイルなし）:
- `agents/{linux,macos}/src/services/sdk-loop-guard.ts`（`DEFAULT_WALL_CLOCK_MS`本体、2行のみ、byte-for-byte同一を維持）
- `agents/{linux,macos}/src/services/ai-runner.ts`（呼び出し箇所のコメント追従のみ、ロジック無変更）
- `apps/server/src/services/session-manager.ts`（`PROGRESS_HARD_TIMEOUT`本体）
- `agents/{linux,macos}/tests/sdk-loop-guard.test.mjs`（値固定用の回帰テスト`B0`を1件追加、byte-for-byte同一を維持）
- `README.md`（Auto-Compact Loop Guardの記述を120分/150分に更新）
- `rules/project.md`（#355節に現在値と「必ずセットで変更する」旨を追記）

**検証**: `pnpm build`6 workspace green、`node --test`を workspace ごと個別実行（#333の教訓）で
`packages/shared`43/43・`apps/server`131/131・`agents/linux`324/324・`agents/macos`285 pass+1 skip、いずれも非退行
（既存カウントに新規1件`B0`を加えた数と一致）。`diff`で linux/macos の`sdk-loop-guard.ts`とテストがbyte-for-byte同一、
`git diff --stat -- apps/web/ prisma/ agents/windows/ packages/shared/src`が空（DBマイグレーション不要、
`agents/windows`は`sdk-loop-guard.ts`自体を持たないため対象外）、`grep -c 'require(' apps/web/dist/assets/index-*.js`=0。
コンパイル済み`session-manager.js`に`9_000_000`（数値セパレータ付き）の反映を確認。

**反映**: commit+push必須、**`pm2 restart devrelay-server`必須**（`apps/server`を変更するため）、
**各マシン（Linux/macOS）の`u`必須**（Agent側が本丸、Windowsはこの変更に関する`u`は不要）。
E2E確認（45〜60分かかる長時間作業が打ち切られず完走すること、`compactLoop`/`toolRepeat`は従来どおり数分で発火すること、
`c`でのキャンセルが従来どおり効くこと）は人間が反映後に実施。

### #364: Devin プランモードのスキル呼び出し失敗を根治（真因A/真因B修正）+ 失敗理由の可視化強化 (2026-09-06)

`#363` 適用後も `DESKTOP-5U400FO/lfuser`/`Lafit`/Devin CLI/プランモードで「MB01の概要を教えて」に無言終了が再発。
Phase0.5/Phase0.6 の実機実験（デバイス上での実測、推測ゼロ）で2つの独立した真因を確定し、同一サイクルで両方を修正した。

**Phase1 1-A（拡張）: 失敗理由を必ず可視化する**

- `devinPlanToolRejected` の自動リトライ発火条件を `fullOutput.trim().length === 0`（真の無言終了）に限定し直した。
  前置き1文＋拒否のケースで devin を再実行しない（二重課金防止）。
- untimestamped な stderr 行の拒否検出・`Smart permission mode is not available. Falling back to normal.` 検出を
  `classifyDevinStderrLine()`（`devin-diagnostics.ts`）に一本化。新設 `isDevinSmartUnavailableLine()`。
- ATIF の最後のステップが拒否されたツール呼び出しで終わっている場合、`observation.results[].content` から
  300文字だけ抜粋する `extractRejectionEvidence()`（`devin-atif.ts`）を新設し、汎用文言ではなく実際の拒否理由を
  `devin.rejectionEvidence` として表示する（#361 の「observation を表示しない」方針への唯一の意図的な例外。
  `summarizeAtifEntry()` 自体は無変更）。
- ターン終了時の通知を「ATIF拒否証拠 → stderr/ログ拒否検出 → `endedWithoutAnswer` 無言終了」の3分岐に変更し、
  `devinPlanConfigApplied` のみをゲートにして必ず理由が1行出るようにした（`code===0` ゲートは撤去）。
- 新規 i18n キー: `devin.rejectionEvidence`、`devin.smartUnavailable`（ja/en）。

**1-B（真因A修正）: 壊れたスキル Exec 許可ルールの修正**

`buildSkillExecPrefixes()`（`devin-plan-config.ts`）が生成する Exec 許可ルール文字列が
`Exec(bash "<skills-dir>/...)` のようにクォートが閉じずトークン途中で終わっており、Devin の `Exec()` が
トークン単位の前方一致（グロブでも部分文字列一致でもない、#364 Phase0.6 実機実測で確定）であるため、
スキルが実際に実行する tilde 形コマンドと原理的に一致しなかった。

- `buildSkillExecPrefixes()` を削除。`skill-manager.ts` に単一情報源 `SKILL_INVOCATIONS` を新設し、
  生成される `SKILL.md` 本文（`getSkillMarkdownBodies()`）と Devin に許可すべき正確なコマンド文字列
  （`buildSkillInvocationCommands()`）の両方をこのテーブル1つから導出するようにし、両者が再び乖離しない
  ことを正規表現スキャンのテスト（`skill-invocations.test.mjs`）で担保。
- `devin-plan-config.ts` の `DevinPlanConfigOptions.skillsDir: string` を `skillExecCommands: readonly string[]`
  に変更（呼び出し側が `buildSkillInvocationCommands()` で完成形コマンドを事前に組み立てて渡す設計にし、
  config モジュール自体は `skill-manager.ts` に依存しないまま維持）。

**1-C（真因B修正）: Windows での bash パス解決の相互排他問題の修正**

Windows では `bash` が、Devin の exec 経由だと **WSL** の bash に、Claude Code の Bash ツール経由だと
**Git bash** に解決され、両者は必要なパス名前空間が相互排他（WSL は `/mnt/c/...` のみ有効、Git bash は
`/c/...` のみ有効）——実機 4 象限すべてで実測確認済み（`DESKTOP-5U400FO/lfuser`）。

- 新規 `windows-skill-path.ts`（linux/macos agent 間で byte-for-byte 同一、外部 import ゼロ）に
  `toWslPath()`/`toGitBashPath()` を実装。
- `buildSkillInvocationCommands({skillsDir, platform:'win32'})` に WSL 形・Git bash 形（各クォート有無）を
  追加（既存のチルダ形・POSIX絶対パス形・バックスラッシュ形は無変更のまま残置）。
- 新設 `windowsInvocationNote()` が win32 のときだけ「WSL形を第一候補にし、失敗時のみ Git bash 形を試す」
  「2つのコマンドを `;`/`&&` で1つの複合コマンドに合成しない（Devin の権限層は複合コマンドを個々のコマンドの
  許可可否に関わらず丸ごと拒否する、実機確認済み）」という案内を `SKILL.md` 本文に挿入。非 win32 の
  `SKILL.md` 本文は本修正の前後で1バイトも変わらない。

**検証**: `pnpm build` 6 workspace green。`node --test` を workspace ごと個別実行（#333 の教訓、複合コマンドに
しない）で `packages/shared` 43/43・`apps/server` 131/131・`agents/linux` 316/316・`agents/macos` 278/278（うち
Windows 実機依存の1件は macOS 環境のため意図的に `t.skip()`）すべて green。linux/macos 間で
`devin-atif.ts`/`devin-diagnostics.ts`/`devin-plan-config.ts`/`windows-skill-path.ts` および対応する
テストファイルすべてが byte-for-byte 同一であることを `diff` で確認。`git diff --stat -- apps/ prisma/ scripts/`
が空（サーバー本体・DB・インストーラーは無変更、`packages/shared/src/i18n.ts` のみ新規2キー追加）。

**反映**: `packages/shared` を変更しているため `pm2 restart devrelay-server` が必要。Agent（3 OS）本体の
修正のため各マシンの `u` が必要（最優先 `DESKTOP-5U400FO/lfuser`）。実機 E2E（「MB01の概要を教えて」が
実際に回答を返すこと、Windows 実機での WSL 形→Git bash 形フォールバックの実測）は人間の反映後に別サイクルで実施。

### #363: Devin プランモード「ツールが許可されず返事が返ってこない」の根治 (2026-09-05)

ユーザー報告（`DESKTOP-5U400FO/lfuser` / `Lafit` / Devin CLI / プランモード）を受けた #362 適用後も、
質問「MB01の概要を教えて」に対し Devin が前置き1文だけ返して無言終了する問題が再発。#362 は「deny から
`Exec(**)` を外す」対応だったが、実は **`Exec(**)` は元々一度も機能していなかった**（Devin 公式ドキュメント
に `Exec()` はプレフィックス一致・`Exec(**)` は無効なルールと逐語で明記）ため #362 の修正は何も変えておらず、
かつ「`--permission-mode auto` は安全と判断したツールを自動承認する」という従来の理解も誤りで、実際は
**`auto` は読み取り専用ツールのみを自動承認しシェル実行（Exec）は対象外**（`devin --help` 3000.6.7 実測、
UI 表示の `permission_mode=Normal` とも一致）。この二重の誤解により、DevRelay 自身の調査系スキル
（`devrelay-list-inventory` 等、実体はすべて bash スクリプト）は allow にも deny にも一致するルールが
無いまま「承認待ち→非対話 `-p` モードでは無言終了」を #260 から #362 まで踏み続けていたと結論。

- **変更1（本丸）**: 新規純関数モジュール `agents/{linux,macos,windows}/src/services/devin-plan-config.ts`
  （3 OS byte-for-byte 同一・外部 import ゼロ、`devin-file-watch.ts`/`devin-atif.ts` と同じ流儀）を新設。
  `buildDevinPlanConfig(opts)` は `strictExec=false`（既定）のとき明示的な Exec 許可プレフィックス
  （`PLAN_READONLY_BASH_COMMANDS` 由来の読み取り専用コマンド + `git log`/`git status`/`git diff`/`git show`/
  `git branch`〔`git` 単体は許可せず `git push` を巻き込まない粒度〕+ DevRelay スキルディレクトリ配下の
  bash 実行を通す4パターン〔クォート有無・POSIX/Windows パス区切りの揺れに対応〕）を `allow` に、
  Exec 拒否プレフィックス（`PLAN_WRITE_BASH_COMMANDS` 由来の書き込みコマンド + `sudo`）を `deny` に追加する。
  `strictExec=true`（キルスイッチ）のときは `allow=['Read(**)']`/`deny=['Write(**)']` のみで `Exec(**)` と
  いう無効な文字列は一切生成しない（回帰テストで担保）。`resolveDevinPlanPermissionMode(caps, opts)` は
  `--permission-mode` 非対応なら `null`、対応していれば既定で `smart`（ルール不一致時のみ安全性を自動判定
  して実行、`probeDevinCapabilities()` に追加した `permissionModeSmart` フィールドで `--help` 文中の
  `"smart"` の有無を probe）、`smart` 非対応または `strictExec=true` のときは `auto` にフォールバックする。
- **変更2**: `agents/{linux,macos,windows}/src/services/ai-runner.ts` のプランモード分岐を上記2関数呼び出し
  に置き換え、`--permission-mode` は解決結果（既定 `smart`）を渡すよう変更。一時ファイル名
  （`devrelay-devin-plan-config-<sessionId>.json`）・書き出し・削除・`devinPlanConfigApplied` フラグの扱いは
  現行のまま無変更。`probeDevinCapabilities()` の戻り値に `permissionModeSmart: boolean` を追加する際、
  関数自身の返り値型注釈だけでなく**モジュールレベルのキャッシュ変数 `devinCapabilitiesCache` の型注釈にも
  追従**させた（#347 で3 OS全滅のビルド不能を起こした既知の罠の再発防止）。
- **変更3**: `packages/shared/src/i18n.ts` の `devin.readonlyUnsupported`（ja/en）から、無効ルールである
  `"deny": ["Write(**)", "Exec(**)"]` という誤った案内例を削除し、プレフィックス形式の `Exec(...)` 記法へ
  訂正。**キー名と `{detail}` プレースホルダは変更していない**ため呼び出し側3箇所は無修正。
- **変更4（テスト）**: `agents/{linux,macos}/tests/devin-plan-config.test.mjs`（byte-for-byte 同一、17件）
  を新設。`strictExec=true`/`false` それぞれの `allow`/`deny` 内容、git 読み取り専用サブコマンドの allow、
  `sudo` の deny 追加、`Exec(**)` という文字列が strictExec の真偽どちらでも一切生成物に現れないことの
  回帰テスト、skillsDir からの4パターンプレフィックス生成、`skillsDir` 空文字列時に prefix が追加されない
  こと、`resolveDevinPlanPermissionMode()` の smart対応/非対応/`--permission-mode`非対応/envOverride/
  strictExec時の全分岐、戻り値が `JSON.stringify` 可能で `version`/`shell.setup_complete` を保持することを
  検証。
- **変更5（ドキュメント）**: `README.md`（Devin Plan Mode Read-Only Enforcement 節・#362 節）と
  `rules/project.md`（Devin CLI 統合節のパーミッション記述・#362 節への訂正追記・新設 #363 節）を
  「`Exec()` はプレフィックス一致・`Exec(**)` は無効・`auto` は read-only のみ・`smart` が安全判定」に
  訂正。
- **検証**: `pnpm build` 6 workspace green。`node --test` を workspace ごと個別実行（#333 の教訓、複合
  コマンドにしない）し `packages/shared`・`apps/server`・`agents/linux`（新規17件を含め非退行）・
  `agents/macos`（同左）いずれも green。`diff` で3 OS の `devin-plan-config.ts` と linux/macos のテストが
  byte-for-byte 同一であることを確認。`grep -rn 'Exec(\*\*)' agents/*/src agents/*/dist packages/shared/src`
  が0件であることを確認。`git diff --stat -- apps/ prisma/ scripts/` が空（スコープ外無変更）を確認。
  `git diff -- agents/linux/src/services/ai-runner.ts` で `devinPlanToolRejected` 判定ブロックと exec モード
  分岐（`--permission-mode dangerous`）の `[+-]` 行が0件であることを確認（スコープ外の非改変を構造的に確認）。
  dist 反映確認: 3 OS の `dist/services/devin-plan-config.js` が同一サイズで存在、`dist/services/ai-runner.js`
  に `permissionModeSmart` が含まれることを確認。`grep -c 'require(' apps/web/dist/assets/index-*.js` = 0
  （apps/web 無変更だが恒例チェック）。
- **変更ファイル**（新規5・変更4、計9件）: 新規 `agents/{linux,macos,windows}/src/services/devin-plan-config.ts`
  + `agents/{linux,macos}/tests/devin-plan-config.test.mjs`。既存
  `agents/{linux,macos,windows}/src/services/ai-runner.ts`、`packages/shared/src/i18n.ts`。
- **明示的にスコープ外**（プラン記載どおり）: `devinPlanToolRejected`（#274/#329/#344）と `endedWithoutAnswer()`
  （#362）の判定ロジックは1バイトも変更していない（真因を直せば発火不要であり、トリガ拡張は Devin の
  二重課金リスクがあるため）。exec モード（`--permission-mode dangerous`）・`devin-file-watch.ts`・
  Claude/Codex/Gemini 経路は無変更。`apps/server`/`apps/web`/`prisma` は完全無変更（DB マイグレーション
  不要・server 再起動不要）。
- **反映**: `pnpm build` は本サイクル内で実施済み。**commit + push が必要**（人間の指示待ち）。
  **`packages/shared` を変更するため `pm2 restart devrelay-server` が必要**。**Agent 側が本体のため
  各マシンの `u` が必要（最優先: `DESKTOP-5U400FO/lfuser`）**。実チャットでの E2E 確認（プランモードでの
  回答完走、`agent.log` の `permission_mode=Smart` 表示、書き込み拒否の維持、`e` 後の書き込み許可、
  キルスイッチでの旧挙動再現、Claude/Codex/Gemini の非退行）は人間の反映後に別サイクルで実施。

### #362: Devin プランモードの「無言で途中終了」と `.svn` 洪水の解消 (2026-09-05)

ユーザー報告「なんかうまく動かなくなっちゃった」を受け、添付ログと本番 DB の read-only 実測で2つの独立した欠陥
（欠陥1: プランモードの `Exec(**)` 全 deny が DevRelay 自身の調査系スキル〔bash 実体〕を巻き添えにして拒否し、
Devin の非対話 deny は拒否テキストを一切出さず exit 0 で終わるため「前置きだけ言って黙る」ように見える。
欠陥2: `fs.watch` の除外リストに `.svn` が無く SVN 作業コピーで `.svn/pristine/**` の更新がチャットを洪水にする）
を特定・解消。

- **変更1（本丸）**: `agents/{linux,macos,windows}/src/services/ai-runner.ts` のプランモード Devin config
  生成を変更。`deny` から `Exec(**)` を除去し `deny: ['Write(**)']` のみに（`allow: ['Read(**)']` は維持、
  deny は allow より常に優先されるため Write(**) の禁止は変わらない）。`--permission-mode` 対応端末では
  併せて `--permission-mode auto` を付与し Devin 自身の「安全と判断したツールのみ自動承認」も併用（多層防御）。
  キルスイッチ `DEVRELAY_DEVIN_PLAN_EXEC_DENY=1` で従来（Exec も config で一括 deny、`--permission-mode` 無し）
  に戻せる。console ログの文言も実態に合わせて更新。
- **変更2**: 新規純関数 `endedWithoutAnswer(steps: AtifStepSummary[]): boolean` を
  `agents/{linux,macos,windows}/src/services/devin-atif.ts`（3 OS byte-for-byte 同一）に追加——`steps` が空なら
  false、最後の要素が `tool !== null`（＝ツール呼び出しで終わっている＝そのあと AI のテキスト応答が無い）なら
  true。既存の `tool: string | null` 区別をそのまま使うため新しいパースは不要。`ai-runner.ts`（3 OS）の close
  ハンドラで `aiTool==='devin' && usePlanMode && devinPlanConfigApplied && code===0 &&
  endedWithoutAnswer(digest.steps)` のとき新規 i18n `devin.planTurnTruncated` を1行追記（自動リトライはしない
  ——config を外すと読み取り専用保証が緩むため）。既存の出力ゼロ時リトライ `devinPlanToolRejected`（
  `fullOutput.trim().length===0` が前提条件）は `git diff` の `[+-]` 行が0であることを確認し1バイトも変更せず、
  今回の追加（`fullOutput` 非空だが回答なし）とは排他的に動作する。
- **変更3**: 新規純関数モジュール `agents/{linux,macos,windows}/src/services/devin-file-watch.ts`（3 OS
  byte-for-byte 同一、外部 import ゼロ）に `isNoisyChangedPath(relPath): boolean` と
  `DEFAULT_FILE_WATCH_NOTICE_LIMIT = 20` を実装。除外ディレクトリに既存9種
  （`.git|node_modules|.devrelay|.devrelay-output|dist|build|__pycache__|.next|target|vendor`）へ
  `.svn`・`.hg`・`.bzr`・`CVS` を追加。`ai-runner.ts`（3 OS）の `fs.watch` コールバックをこの関数経由に置換し、
  ターンあたりの通知上限（既定20、`DEVRELAY_DEVIN_FILEWATCH_MAX` で上書き可）を追加、上限到達時は新規 i18n
  `devin.fileWatchTruncated` を1回だけ出して以降は黙る（黙って打ち切らない、#325 準拠）。既存の「同一ファイル
  10秒スロットル」はそのまま残置。
- **変更4**: `packages/shared/src/i18n.ts` に `devin.planTurnTruncated`（`{tool}`）・`devin.fileWatchTruncated`
  （`{limit}`）の2キー（ja/en）を追加。既存キーのキー名・プレースホルダは無変更。
- **変更5（テスト）**: `agents/{linux,macos}/tests/devin-atif.test.mjs`（byte-for-byte 同一）に
  `endedWithoutAnswer` の5ケース（空配列/ツールで終わる=true・実測パターン「grep→exec で終了」を再現/
  テキストで終わる=false/ツール→テキスト→ツール=true/テキストのみ=false）を追加。新規
  `agents/{linux,macos}/tests/devin-file-watch.test.mjs`（byte-for-byte 同一、13件）を作成——
  `.svn/pristine/91/913d75c4...`（実測パス）除外・`.hg`/`.bzr`/`CVS` 除外・既存9除外ディレクトリ+拡張子パターン
  の非退行・`src/main/java/.../Foo.java` は除外されない・`.gitignore`/`.hgignore`（先頭が `.git`/`.hg` だが
  ディレクトリでないファイル）を誤除外しない境界ケース・Windows パス区切り(`\`)対応・空文字/undefined で
  例外を投げないこと・`DEFAULT_FILE_WATCH_NOTICE_LIMIT===20` を検証。
- **検証**: `pnpm build` 6 workspace green。`node --test` を workspace ごと個別実行（#333 の教訓）で
  `packages/shared` 43/43・`apps/server` 131/131・`agents/linux` 236→254（新規18件: devin-atif 5件+
  devin-file-watch 13件）・`agents/macos` 198→216（新規18件、同内訳）すべて非退行で
  green。`diff` で3 OS の `devin-file-watch.ts`・`devin-atif.ts`、linux/macos の対応テスト2種が byte-for-byte
  同一であることを確認。`git status --short` が想定どおり9ファイル変更+5ファイル新規（新規は
  `devin-file-watch.ts`×3 OS + `devin-file-watch.test.mjs`×2）で過不足なし。`git diff --stat -- apps/ prisma/
  scripts/` が空。`git diff` で `devinPlanToolRejected` の判定ブロック（linux 2686-2701 付近）に `[+-]` 行が
  0であることを確認（既存リトライ経路の不変条件維持）。`grep -rn 'observation' agents/*/src/services/
  devin-atif.ts` のヒットは全てJSDocコメント内で `.observation` のプロパティアクセスは0件（漏洩ガード維持）。
  `grep -c 'require('`(apps/web)=0。dist反映確認: 3 OS の `dist/services/devin-file-watch.js` が同一2788バイトで
  存在、`packages/shared/dist/i18n.js` に新規2キー反映。
- **変更ファイル**（新規5・変更9、計14件）: 新規 `agents/{linux,macos,windows}/src/services/
  devin-file-watch.ts` + `agents/{linux,macos}/tests/devin-file-watch.test.mjs`、既存
  `agents/{linux,macos,windows}/src/services/{ai-runner,devin-atif}.ts` + `agents/{linux,macos}/tests/
  devin-atif.test.mjs` + `packages/shared/src/i18n.ts`。`apps/server`/`apps/web`/`prisma` は完全無変更、DB
  マイグレーション不要。
- **反映**: `pm2 restart devrelay-server`（`packages/shared` 変更のため必須）+ 各マシン
  （Linux/macOS/Windows CLI Agent、最優先は `DESKTOP-5U400FO/lfuser`）の `u`（Agent 側が本体）が必要。
  実機 E2E（プランモードでの読み取り系スキル正常動作・`.svn/pristine/**` の `⏳ 📝` が出ないこと・
  書き込み指示が引き続き denyされること・黙って終わった場合に `devin.planTurnTruncated` が出ること・
  `e`/`x`/`u`/`w` 非退行・キルスイッチ確認）は人間が反映後に別サイクルで実施。commit は本サイクル内で実施、
  push・`pm2 restart devrelay-server`・各マシンの `u` はプラン記載どおりすべて人間の指示待ち（本サイクルでは
  未実施）。

### #361: Devin モデル選択サイクル・サイクルB（ATIF-v1.7 パーサ対応 + 実モデル名・トークン使用量出力） (2026-09-05)

サイクルA（`1b42693`）から持ち越された変更4（ATIF-v1.7 パーサ対応）と変更5（実モデル名・トークン使用量の
ATIF 由来出力）を同一サイクルで実施。同じ ATIF 読み取り箇所を触るため意図的に1サイクルにまとめた。

- **新規** `agents/{linux,macos,windows}/src/services/devin-atif.ts`（3 OS byte-for-byte 同一、外部 import
  ゼロの純関数モジュール）— `extractAtifEntries`（`steps` 優先→`messages`→配列そのもの→`[parsed]`）、
  `summarizeAtifEntry`（`source` が system/user は skip、`tool_calls[].function_name` + `arguments.command`
  抽出、レガシー `tool_name`/`tool`/`name` にも対応、`observation.results[].content` は一切参照しない）、
  `extractAtifModel`（`agent.model_name` の人間可読名と `steps[].extra.generation_model` の機械可読 ID、
  後者を優先）、`extractAtifUsage`（`final_metrics` を Claude 互換の4キー `input_tokens`/`output_tokens`/
  `cache_read_input_tokens`/`cache_creation_input_tokens` にマップ、欠落は0埋め）、`buildAtifDigest`
  （単一 JSON 優先パース + JSONL フォールバック、`totalSteps` は `extractAtifEntries()` の実長で
  38→8 のような誤カウントを是正）を実装。
- **`ai-runner.ts`（3 OS）**: 旧 `summarizeAtifEntry()`（ai-runner.ts 内のローカル定義）を削除し新モジュールへ
  の import + 表示整形ヘルパー `formatAtifStepSummary()` を追加。`buildDevinStepSummary()` を
  `readDevinTurnDigest()` に改名・拡張（戻り値に `modelName`/`modelId`/`usage`/`totalSteps`/`permissionMode`
  を追加）。`result.usageData` への代入をターン終了時の全 close 経路より前に移動し、モデル名を
  `devin.modelUsed` として1行通知。ライブポーラーの `devinStepCount++` を `summary` が非 null の時のみに
  変更（誤カウント是正の実効側）。`maxSteps` が ATIF 経由では原理的に効かない旨の1回だけの console 警告
  を追加。
- **`packages/shared/src/i18n.ts`**: `devin.modelUsed`（ja/en、`{modelName}`/`{modelId}`）を1キー追加。
- **新規テスト** `agents/{linux,macos}/tests/devin-atif.test.mjs`（34件、byte-for-byte 同一）— インライン
  JSON フィクスチャ4種、8ステップ ATIF で `totalSteps===8` の中核回帰テスト、`observation.results[].content`
  にマーカー文字列を埋めて `JSON.stringify(digest)` に一切現れないことを確認する漏洩ガードテストを含む。
- **実装中に発見・修正した TypeScript の型エラー**: `AtifUsageTotals`（明示的 index signature なしの named
  interface）を `AiUsageData.usage?: Record<string, number>` へプロパティアクセス経由でそのまま代入すると
  TS2322（fresh object literal には暗黙の index signature が合成されるがプロパティアクセス値には合成されない
  という TS の仕様が原因）。`usage: { ...digest.usage }` とスプレッドで fresh literal 化して解消（3 OS各1
  箇所）。pnpm の並列ビルドが windows の失敗時点で中断していたため、実際は3 OS全てに同一の型エラーが潜在
  していたと判明。
- **検証**: `pnpm build` 6 workspace green、`node --test` を workspace ごと個別実行で `packages/shared`
  43/43・`apps/server` 131/131・`agents/linux` 202→236（新規34件）・`agents/macos` 164→198（新規34件）
  すべて非退行で green。`diff` で3 OSの `devin-atif.ts`・linux/macos の対応テストが byte-for-byte 同一、
  `git diff --stat -- apps/ prisma/` 空、`grep -c 'require('`(apps/web)=0、`observation` の実プロパティ
  アクセスはソース中0件（JSDoc コメント内の言及のみ）。
- **変更ファイル**（9件、新規5・変更4）: 新規 `agents/{linux,macos,windows}/src/services/devin-atif.ts` +
  `agents/{linux,macos}/tests/devin-atif.test.mjs`、既存 `agents/{linux,macos,windows}/src/services/
  ai-runner.ts` + `packages/shared/src/i18n.ts`。`apps/server`/`apps/web`/`prisma` は完全無変更、DB
  マイグレーション不要。
- **反映**: `pm2 restart devrelay-server`（`packages/shared` 変更のため必須）+ 各マシン
  （Linux/macOS/Windows CLI Agent）の `u`（Agent 側が本体）が必要。E2E 確認（実行ステップまとめの
  ツール名表示・`🧠 Devin のモデル: ...` 1行表示・`Message.usageData` のトークン数反映・`observation`
  非表示・Claude/Codex/Gemini 非退行・`e`/`x`/`u`/`w` 非退行）は反映後に別サイクルで実施。

### #360: Devin モデル選択サイクル・サイクルA（ビルド阻害バグ修正 + 拒否検出の実測追随 + モデルカタログ13件化） (2026-09-05)

前セッションが 45 分・auto-compact 14 回で強制停止した後の再開サイクル。前セッションが未コミットのまま残していた
「ビルドが通らない」状態（3 OS 同一の TS2304、`ai-runner.ts` の `devinCurrentModelForResume` のスコープ取り違え）を
最優先で解消し、続けてサイクル A 分の3項目（変更6/変更3、S1含む）を完了。

- **S0（ビルド阻害バグ修正）**: `agents/{linux,macos,windows}/src/services/ai-runner.ts` で `devin` ブロック内
  `const` 宣言だった `devinCurrentModelForResume` を `devinResumedSessionId` と同じ関数スコープの `let` 宣言に
  変更し、ブロック内は代入のみに変更（3 OS 各2行）。
- **S1（不変条件の回復）**: `clearDevinSessionId()` の2箇所（3 OS 計6箇所）に `clearDevinModel()` を並べ
  「セッションIDとモデルは常に対で扱う」不変条件を回復（linux の未使用 import 解消、macos/windows は import 追加）。
- **変更6（Devin CLI v3000.6.14 の拒否検出文言への実測追随）**: `agents/{linux,macos,windows}/src/services/
  devin-diagnostics.ts`（3 OS byte-for-byte 同一）に純関数 `isDevinToolRejectionText()` を追加し、
  `/tool was rejected/i` 等の直接比較3パターン（実測 v3000.6.14 の新パターン `rejected a tool call that
  requires confirmation` 含む）をこれ経由に差し替え（3 OS 計6箇所）、新規 i18n キー
  `devin.planToolRejectedNoRetry` 追加、`agents/{linux,macos}/tests/devin-diagnostics.test.mjs` に実文言3種の
  テスト追加（linux/macos byte-for-byte 同一）。
- **変更3（Devin モデルカタログの実測反映）**: `packages/shared/src/constants.ts` の `AI_MODEL_CATALOG.devin` を
  実測4件→13件に差し替え（`adaptive`/`opus`/`sonnet`/`haiku`/`claude-fable-5.1`/`gpt`/`gpt-5.6-terra`/
  `gpt-5.6-luna`/`codex`/`gemini`/`gemini-3.1-pro`/`swe`/`glm-5.3`、非 alias `gpt-5.5` は削除、値は slug/alias
  のみで family_uid は含めない、effort サフィックスは description 文字列に明記するのみで実装ゼロ）、
  `packages/shared/tests/model-catalog.test.mjs` に4件の devin 検査テスト追加。
- **実装中の逸脱と復旧**: 当初、旧プランの記述につられて `command-handler.ts` のヘルプ文言に effort サフィックス
  注記を追加したが、現行プラン自身の変更3スコープ記述（「実装ゼロ」）と検証チェックリスト（
  `git diff --stat -- apps/ prisma/` が空であること）に反すると気づき全面リバートして `apps/`/`prisma/` を
  完全無変更の状態に復元。
- **検証**: `pnpm build` 6 workspace green、`grep -c 'require('`(apps/web)=0、`node --test` を workspace ごと
  個別実行で `packages/shared` 39→43（新規4件）・`apps/server` 131/131・`agents/linux` 197→202（新規5件）・
  `agents/macos` 159→164（新規5件）すべて非退行で green（linux/macos とも初回実行時に単発 flaky failure が
  発生したが再実行で即0件に戻り、既知の非決定的挙動と判断・コード修正なし）。`git diff --stat` が計17ファイル
  とプラン想定に完全一致、`apps/`/`prisma/` は空を再確認。
- **変更ファイル**: `agents/{linux,macos,windows}/src/services/{ai-runner,connection,devin-diagnostics,
  session-store}.ts`、`agents/{linux,macos}/tests/devin-diagnostics.test.mjs`、`packages/shared/src/
  {constants,i18n}.ts`、`packages/shared/tests/model-catalog.test.mjs`。DB マイグレーション不要、
  `apps/server`/`apps/web`/`prisma` は完全無変更。
- **次サイクル（サイクルB）に持ち越し**: 変更4（ATIF-v1.7 パーサ対応）と変更5（実モデル名・使用量の ATIF
  由来出力）は同じ ATIF 読み取り箇所を触るため必ず同一サイクルで実施する方針。
- **反映**: commit・push・`pm2 restart devrelay-server`・各マシンの `u` は人間の指示待ち。

### #359: WebUI ヘッダーの横幅圧迫を解消（二次ナビを歯車ドロップダウンへ集約） (2026-09-05)

#### 背景

1505px 幅のウインドウでヘッダーナビ9項目（チャット/ダッシュボード/会話履歴/活動/開発レポート/エージェント/チーム/プロジェクト/設定）が2行に折り返すとユーザーがスクリーンショット付きで報告。要望は3点: ①開発レポート・プロジェクトを設定の中に入れる、②「Manager を開く」ボタンを「Manager」に短縮、③設定をテキストではなく歯車アイコンにする。

「設定」がアイコン化されるとテキストラベルが消え「その中に他の項目を入れる」余地が構造的に無くなる点から、`SettingsPage.tsx`（2336行）のタブ化ではなく歯車ドロップダウンメニュー方式を採用した（既存ルート・`App.tsx` の Route 定義は無改修）。

検討中にユーザーから追加指示「ユーザー名は全面に出したいからログアウトは表に出そう」を受け、当初案（ユーザー名・ログアウトもドロップダウンに格納）を撤回し、ヘッダーに残置する形に変更した。

#### 実装

`apps/web/src/components/Layout.tsx`:
- `navigation` 配列を6項目（チャット/ダッシュボード/会話履歴/活動〔監督者のみ〕/エージェント/チーム）に削減し、新規 `secondaryNavigation` 配列（開発レポート/プロジェクト/設定の3項目）を新設。デスクトップの歯車ドロップダウンとモバイルメニュー下段の両方から同じ配列を参照（片方からしか参照しないとモバイルから到達不能になるため）。
- 歯車ドロップダウンをサウンドトグルボタンと Manager ボタンの間に新設。`useState`+`useRef`+`useEffect`（`react` から追加 import）でクリック外側検知（`mousedown`）・`Escape` キー・項目クリックの3経路すべてで閉じる実装。`aria-haspopup="menu"`/`aria-expanded`/`role="menu"`/`role="menuitem"` を付与し、アクティブ時は既存ナビと同じ `bg-[var(--bg-base)] text-[var(--text-primary)]` でハイライト。メニュー本体は新規 CSS・新規ライブラリを使わず既存 CSS 変数（`--bg-secondary`/`--border-color` 等）のみで `absolute right-0 mt-2 w-48 z-50` として実装。
- Manager ボタンは表示ラベルを `t('nav.openManager')`="Manager" に短縮しつつ `title={t('nav.openManagerTitle')}` でツールチップに旧文言を保持（デスクトップ・モバイル両方）。
- ユーザー名 `<span>` とログアウトボタンは変更せず据え置き。

`apps/web/src/i18n/messages.ts`:
- `nav.openManager` の値を `{ en: 'Manager', ja: 'Manager' }` に変更。
- 新規 `nav.openManagerTitle`（旧文言を保持）・`nav.settingsMenu`（歯車の aria-label/title）の2キーを追加。
- `nav.devReports`/`nav.projects`/`nav.settings`/`nav.logout` はキー・値とも無変更。

#### 検証

`pnpm build` 6 workspace green。`grep -c 'require('`（apps/web ビルド成果物）= 0（#310 の CJS 混入チェック）。`git diff --stat -- apps/server/ agents/ packages/ prisma/` が空（スコープ外無変更）。`git diff --stat -- apps/web/` が `Layout.tsx`+`messages.ts` の2ファイルのみ（想定どおり過不足なし）。`pnpm --filter web lint` は25エラー/8警告で失敗するが、対象は `AuthContext.tsx`/`OrganizationContext.tsx`/`ThemeContext.tsx`/`useWebSocket.ts`/`ChatPage.tsx`/`ConversationsPage.tsx`/`MachinesPage.tsx`/`MemberActivityPage.tsx`/`SettingsPage.tsx` の9ファイルのみで、変更2ファイルを単独で `eslint` にかけると0件。`git stash` で変更を退避し同じ25エラー/8警告が変更前から存在することを確認し非退行と確定。

DB マイグレーション不要、`apps/server`/`agents`/`packages/shared`/`prisma` は完全無変更のため server 再起動・各マシンの `u` は不要。`apps/web` は静的配信のためビルドのみで反映。

#### 変更ファイル

| ファイル | 変更内容 |
|---------|---------|
| `apps/web/src/components/Layout.tsx` | ナビ配列分割・歯車ドロップダウン新設・モバイルメニュー追従・Manager ラベル短縮 |
| `apps/web/src/i18n/messages.ts` | `nav.openManager` 値変更 + `nav.openManagerTitle`/`nav.settingsMenu` 追加 |

### #357: manager.devrelay.io へのログイン後トークン受け渡し (2026-09-04)

#### 背景

`devrelay-manager`（TestFlight 管理、`manager.devrelay.io` / :9026）を core の `AuthSession` に相乗りさせ、`https://manager.devrelay.io/#token=<token>` として開くことで認証させる。core 側は「ログイン後に manager へ行く」導線を追加するだけで、認証ロジック（`AuthSession` の発行・検証・IP 制限）には一切触れない。トークンは既に `localStorage['token']` に入っており、これを **URL フラグメント**（`#token=`）で渡す — フラグメントはサーバーへ送信されずアクセスログにも残らないため、クエリ文字列（`?token=`）は使わない。

#### 実装

**A. 遷移先の固定（オープンリダイレクト防止）**

新規 `packages/shared/src/manager-redirect.ts`（外部 import ゼロの純粋関数3本）:
- `resolveNextTarget(raw)`: クエリ `?next=` の値を検証。許容値は `'manager'` 完全一致のみで、任意 URL・相対パス・大文字違い・前後空白付き・`javascript:` スキーム等はすべて `null`。
- `buildManagerTokenUrl(baseUrl, token)`: manager へのトークン付き遷移 URL を組み立てる。`http(s)://` 以外のスキーム、空文字は `null`。末尾スラッシュを正規化し `#token=` 形式のみを出力する。
- `isManagerRedirectEnabled(value)`: `managerRedirect` 設定（文字列保存）が `'true'` かどうか。

`packages/shared/src/index.ts` に明示的 named re-export を追加（#309/#310 の教訓により `export *` は使わない）。`apps/web/vite.config.ts` に `__MANAGER_WEB_URL__` を `define` 追加（既存 `__APP_VERSION__` と同じビルド時定数パターン、既定値 `https://manager.devrelay.io`、`vite-env.d.ts` に `declare const` 追加）。

**B. ログイン画面の `?next=manager`**

新規 `apps/web/src/lib/managerRedirect.ts` が shared の純粋関数と `window`/`localStorage`/`settings` API を繋ぐ薄いラッパー（`redirectToManager`/`openManagerInNewTab`/`maybeRedirectAfterLogin`）。

- `LoginPage.tsx`: email/password ログイン成功後、および Google ボタン押下前（`next` を sessionStorage へ退避）に配線。
- `AuthCallbackPage.tsx`: Google OAuth コールバックで sessionStorage から `next` を回収し即削除（使い捨て）。既存の 200ms 遅延（PWA Service Worker 競合回避）は維持したまま分岐。
- `App.tsx` の `PublicRoute`: ログイン済みユーザーは現行実装だと `<Navigate to="/" replace />` により `LoginPage` が一度もマウントされないため、`?next=manager` の即時遷移はここに実装する必要があった（`useEffect` で判定、`managerRedirect` トグルはここでは見ない＝「ログイン成功の瞬間だけ」発火させる設計）。

**C. ユーザー設定トグル「ログイン後に Manager を開く」**

DDL 不要。既存 `UserSettings` の key/value 機構にそのまま追加。`apps/server/src/services/user-settings.ts` に `SettingKeys.MANAGER_REDIRECT: 'managerRedirect'` を追加、`apps/server/src/routes/api.ts` の `PUT /api/settings/:key` に `language` と同形の値検証（`'true'`/`'false'` のみ許可）を追加。`apps/web/src/pages/SettingsPage.tsx` の一般タブ、言語カード直後に同スタイルのカードでチェックボックスを1個追加（`data.managerRedirect === 'true'` を参照、`settings.update()` で保存、`common.enabled`/`common.disabled` ラベルを再利用）。

**D. 手動の切替導線**

`apps/web/src/components/Layout.tsx` のヘッダーにデスクトップ・モバイル2箇所「Manager を開く」ボタンを追加。`<a href>` ではなく `onClick={openManagerInNewTab}` を使用し、クリック時点の最新トークンで URL を組み立てる（トークンを DOM に置かない設計）。i18n 新規5キー（`nav.openManager` / `settings.managerRedirect.{title,description,saved,saveFailed}`）を `apps/web/src/i18n/messages.ts` に追加。

#### 検証

- `pnpm build` 6 workspace green。
- `node --test` を workspace ごと個別実行（#333 の教訓）で `packages/shared` **15→39**（新規24件、`manager-redirect.ts` の攻撃形テスト含む）・`apps/server` 92/92（非退行、バリデーション追加のみのため新規テストなし）・`agents/linux` 178/178・`agents/macos` 140/140 すべて非退行で green。
- `grep -c 'require(' apps/web/dist/assets/index-*.js` = 0。
- `git diff --stat -- agents/ prisma/` が空（Agent・DB 完全無変更）。
- `grep -rn '?token=' apps/web/src` の8件はすべて本変更と無関係な既存ファイル（WebSocket 認証等）で、`git diff` が空であることを確認。
- ビルド済みバンドルに `manager.devrelay.io` 文字列が含まれることを確認（`define` 注入の反映確認）。

#### 変更ファイル（13件、プラン記載どおり過不足なし）

新規: `packages/shared/src/manager-redirect.ts` + `tests/manager-redirect.test.mjs`、`apps/web/src/lib/managerRedirect.ts`。
既存: `packages/shared/src/index.ts`、`apps/web/vite.config.ts`、`apps/web/src/vite-env.d.ts`、`apps/web/src/App.tsx`、`apps/web/src/components/Layout.tsx`、`apps/web/src/i18n/messages.ts`、`apps/web/src/pages/LoginPage.tsx`、`apps/web/src/pages/AuthCallbackPage.tsx`、`apps/web/src/pages/SettingsPage.tsx`、`apps/server/src/routes/api.ts`、`apps/server/src/services/user-settings.ts`。

**DB マイグレーション不要**（既存 key/value テーブルを再利用）。Agent（3 OS）は完全無変更のため各マシンの `u` は不要。`apps/server` + `packages/shared` を変更しているため **server 再起動が必要**（人間が実行、本サイクルでは未実施）。`apps/web` は静的配信のためビルドのみで反映。

#### 未実施（人間が反映後に別サイクルで実施）

1. `pnpm build` 後 `pm2 restart devrelay-server`
2. `app.devrelay.io/settings` 一般タブでのトグル ON/OFF・再読込後の永続化確認
3. `https://app.devrelay.io/login?next=manager` での email/password ログイン → `manager.devrelay.io/#token=…` への遷移、戻るで `/login` に戻らないこと
4. 同じく Google ログインでの遷移、`?next=evil` 等が無視され `/` に入ること
5. ヘッダー「Manager を開く」での新規タブ遷移確認

### #356: Windows Agent の `u`（自己更新）が依存プローブで必ず中断する不具合を修正 (2026-09-03)

#### 背景

ユーザーからのバグ報告（`.devrelay-files/20260903_072133_devrelay-agent-win-update-probe-bug.md`）を実コード・実 dist・本番 DB・実 `update.log` で全数検証し、報告の主張がすべて事実であることを確認、さらに報告に無い欠陥2件を追加発見した。#352 で導入した依存コマンド機能プローブ（`buildDependencyProbeBlock()`）の生成 PowerShell 判定式に2つの独立バグが同居していた。

#### 発見した欠陥

- **B1**: 版番号一致チェックの左辺が `'$outVar'` とシングルクォートでリテラル評価となり変数展開されず常に false
- **B2**: `^\d+\.\d+` という先頭アンカー正規表現が `git version 2.52.0.windows.1` / `v24.12.0` のような実際の出力形と不一致
- **B3**（追加発見）: `UseShellExecute=$false` は CreateProcess を直接呼ぶため `.cmd`/`.bat`（pnpm の preferredPath は `pnpm.cmd`）を起動できず、B1/B2 を直してもpnpmプローブだけは中止し続ける
- **B4**（追加発見）: `git fetch`/`git reset` が終了コードを捨てる `psRunAndLog` を使っており、`git reset` 失敗のまま古いソースでビルド→成果物鮮度ゲート通過→同一コミットのままrestartする経路が残存

プローブは `git fetch` より前に配置されているため `u` は作業ツリーを一切進めずに毎回中止し、かつ壊れた `update.ps1` を生成するのはディスク上の stale dist 自身のため `u` を何度送っても同じ壊れたスクリプトが再生成される自己永続ロックアウトが成立していた（本番DB実測で完全ロックアウト4台+同一コミットで運命確定2台の計6台、いずれも `4ed208d`=#352導入コミット）。

#### 設計方針の転換

「判定の厳しさ」ではなく「間違えたときのコスト」で設計し直した。成果物の鮮度ゲート（`buildArtifactFreshnessGate`、`.gitignore` で dist 除外・非 incremental ビルドのため成功時は必ず mtime が動く）が既に「ビルドが実際に走ったか」を独立に担保しているため、プローブの判定を緩めても更新の安全性は落ちないと結論。ハード中止（`return`）は「実行ファイル未検出」「タイムアウト」の2条件のみに残し、exit code 不一致・版番号不一致は警告してログに残した上で処理を継続する方式に反転した。

#### 実装

`agents/linux/src/services/update-script.ts`: `isVersionLikeOutput()` の正規表現を非アンカー・ASCII明示の `[0-9]+\.[0-9]+` に変更（B2）。`buildDependencyProbeBlock()` を全面書き直し（B1修正=左辺クォート除去、B2修正=同正規表現、B3修正=`.cmd`/`.bat`検出時 `$env:ComSpec /c` 経由起動、中止条件を not-found + timeout の2つのみに分離、exit≠0・版番号不一致は `probe warning (continuing)` ログを残し継続）。JSDocを `$proc.ExitCode`（信用できる）と `$LASTEXITCODE`（#352が不信を表明していた対象）の違いを明記する形に訂正。

`agents/linux/src/services/connection.ts`: `git fetch`/`git reset` の2箇所のみを `psRunAndLog`→`psRunAndLogChecked` に変更し明示的な `-ne 0` 中止ガードを追加（B4修正）。この2行以外は無変更。

`agents/linux/tests/update-script.test.mjs`: バグそのものをアサートしていた旧テストを構造検査に置き換え（B1アンチリグレッション、`-match` 左辺がクォート無しであることの構造検証、`isVersionLikeOutput()` への実出力再現テスト、exit≠0・版番号不一致でreturnしないことの検証、`.cmd`分岐の検証を追加、9件新規）。

#### 検証

`pnpm build` 6 workspace green、`node --test` をworkspaceごと個別実行して `packages/shared` 15/15・`apps/server` 92/92・`agents/linux` 169→178（新規9件）・`agents/macos` 140/140（update-script.ts自体が存在せず対象外）すべて green・fail 0。生成物の実物確認（コンパイル済みdistから `buildDependencyProbeBlock()` をraw出力）でシングルクォート変数が0個・`-match`左辺がクォート無し・`.cmd`分岐で `$env:ComSpec`/`/c` が3コマンド全てに出現することを目視確認。静的検証: `git diff --stat -- agents/macos/ agents/windows/ apps/ packages/ prisma/ scripts/` が空、`buildArtifactFreshnessGate()`/`buildExecutableResolver()` 本体・Linux/macOS bash分岐の `[+-]` 行ゼロ、`connection.ts` の差分が `git fetch`/`git reset` の2箇所のみ。

#### 反映

**この機体では証明できないこと**: `pwsh`/`powershell` がLinuxホストに存在しないため生成PowerShellが実際に動くことはローカルで証明できない。テストが検証できるのは文字列の形までであり、実Windows機1台での実行が必須ステップとして残る。

commit+push必須（`u`は届かないためインストーラー再実行が前提、`install-agent.ps1`は無変更）、`apps/server`無変更のため**server再起動不要**。E2Eはフェーズ1（ロックアウト4台のうち1台、推奨`DESKTOP-TR0SE8J/lfuser`でインストーラー再実行→`update.log`確認→`autoUpdate`をONに戻す）→フェーズ2（残り5台）→フェーズ3（Linux/macOS `u` 非退行、Windows `e`/`w`/`x`/`a` 非退行）の順で人間が反映後に別サイクルで実施。

---

### #355: auto-compact 無限ループの検知・停止 + Claude SDK 実行のキャンセル可能化 (2026-09-02)

#### 背景

実チャットで Claude SDK 実行が 138.3 分・79 回連続の auto-compact 空回りに陥り、`c`（キャンセル）を送っても止まらないインシデントが発生。ユーザーからの再発防止依頼を受け、インシデントレポートを実測（pm2 ログ・DB）で裏取りしたうえで、報告書に無かった2つの深刻な欠陥（キャンセルが SDK 経路では効かないのに成功したと表示する／`return` では claude サブプロセスが実際には終了しない）も含めて対応した。

#### A（本命・検知）

新規 `agents/{linux,macos}/src/services/sdk-loop-guard.ts`（外部 import ゼロの純関数群、linux/macos byte-for-byte 同一）を新設。「進捗あり」を P1（前回 compact 以降にアシスタントテキスト1文字以上）または P2（異なるツール2種類以上使用）の OR で定義し、無進捗 compact が既定3回・同一ツール5連打・実行時間45分（サーバー側60分ハードタイムアウトより先行）のいずれかで打ち切り。閾値は全て `DEVRELAY_SDK_*` 環境変数で上書き可、`DEVRELAY_SDK_LOOP_GUARD_DISABLED=1` でキルスイッチ。**同一ツール連打カウンタは compact でリセットしない**（`COMPACT→tool→COMPACT→tool` という実際の事故パターンを捕まえるための設計、回帰テストで固定）。`ai-runner.ts`（`sendPromptToAiSdk()`）に6箇所フックし、`compact_metadata`/`compactMetadata`・`pre_tokens`/`preTokens` のフィールド名ゆらぎを両対応で防御的に読む。打ち切り時は `tChat()` で理由を明示（`loopGuard.compactLoop`/`toolRepeat`/`wallClock`、#325 静かなフォールバック禁止の方針を継続）。

#### B（前提・実際に止める）

`sdkOptions` に `abortController` を追加し `activeSdkAborts` Map で管理、`cancelAiSession()` に SDK abort 分岐を追加（PTY → SDK abort → 従来の `process.kill` の順）。**catch ブロックの罠**: abort で発生する `AbortError` が既存の `err.message.includes('session')` 判定に誤って一致し `resumeFailed=true` → 同一プロンプト再送でループが再開する事故を防ぐため、`catch` の**最初の文**で `loopGuardAborted` ガードを必ず通す設計にした。B-2（キャンセルの正直化）: `AiCancelledPayload.cancelled?` を追加し、`agent-manager.ts` の `handleAiCancelled()` が `cancelled===false` のときのみ「止められなかった」旨を通知（`undefined`=旧 Agent は fail-open）。

#### C（根治・独立）

ターン内で auto-compact が閾値回数（既定3、`DEVRELAY_AUTO_COMPACT_ROTATE_THRESHOLD`）以上発生したら、ターン自体は最後まで完走させたうえで次ターンの前に resume セッションを破棄する `finalizeAutoCompactRotation()` を `ai-runner.ts` に実装。呼び出しは正常完了パス2箇所のみで `abortController.abort()` は呼ばない（＝「ターンの途中では切らない」を構造的に担保）。判定に `contextUsage.percentage` は使用しない（壊れた指標のため）。

#### 検証

`pnpm build` 6 workspace green、`node --test` を workspace ごと個別実行して `packages/shared` 15/15・`apps/server` 92/92・`agents/linux` 169/169（新規33件）・`agents/macos` 140/140（新規33件）すべて green・fail 0。静的検証（byte-identical diff、既存3検知の無変更、`maxTurns:200` 残存、dist 反映、catch ガードが最初の文であること）すべて確認済み。

#### 反映

commit + push 必須、`pm2 restart devrelay-server` 必須（`packages/shared`/`apps/server` を変更したため）、各マシン（Linux/macOS）の `u` 必須（Agent 側が本体）。実チャットでの E2E 確認（意図的発火・通常長時間作業での非発火・`c` での実停止・Devin/Codex/PTY 非退行）は反映後に別サイクルで実施。

---

### #354: `DESKTOP-1JR1NLL/c-shiraki` 再インストール後も直らなかった3件を修正（D1: runningCodeStale の単一ファイル判定 / D2: agent.log 文字化け / D3: claude 未インストール時の誤警告） (2026-09-02)

#### 背景

`DESKTOP-1JR1NLL/c-shiraki` でユーザーがインストーラーを再実行した後も「まだダメっぽいね。会話はできてるっぽい」と再報告。読み取り専用診断スクリプト `dr354-diagnose.ps1`（`.devrelay-output/` に追加）を用意した上で、独立した3件の欠陥を特定・修正した。

#### D1: `runningCodeStale` 判定が `dist/index.js` 単体しか見ておらず部分ビルド失敗を見逃す

`connection.ts` の起動時 stale 判定は `process.argv[1]`（エントリファイル、通常 `dist/index.js`）1本の mtime と git commit 日時のみを比較していた。`pnpm --filter agent build` が `ai-runner.ts`/`connection.ts`/`config.ts` のいずれかだけ tsc エラーで失敗し `index.js` だけが再生成されるケースでは、この判定は「stale ではない」と誤判定してしまう構造的な穴があった。

新規 `agents/{linux,macos}/src/services/running-code-stale.ts`（外部 import ゼロの純関数、#350〜#352 と同じ流儀）を新設:

- `decideRunningCodeStale(files, commitMs)`: 複数ファイルの mtime を commit 日時と比較。fail-open 設計 — `commitMs` が `NaN` なら `stale: false`、個別ファイルの `stat` が失敗（`mtimeMs: null`）していればそのファイルはスキップ（stale 扱いにしない）、真に commit より古い mtime を持つファイルが1つでもあれば `stale: true` + 最も古いファイルのパスを返す。
- `buildRunningCodeTargets(entryPath)`: エントリパスから `services/{ai-runner,connection,config}.js` の3ファイルを導出（Windows バックスラッシュ / POSIX スラッシュ両対応）。

`connection.ts` の起動時チェックを `index.js` 単体から `index.js` + 上記3ファイルの複数ファイル AND 判定に置き換え、ログに最も古いファイルのパスと mtime を追加出力するようにした。

#### D2: Windows `agent.log` 案内から `-Encoding UTF8` が抜けて文字化け

`agents/{linux,macos}/src/cli/commands/logs.ts` は既に `-Encoding UTF8` 付きだったが、以下3箇所が未対応のままだった:

- `scripts/install-agent.ps1`（:901、ユーザー向け agent.log 案内のみ。他5箇所の `Get-Content` は別用途につき意図的に無変更）
- `agents/linux/src/services/management-info.ts`（Windows 管理コマンド生成）
- `agents/windows/src/cli/commands/logs.ts`（2箇所）

いずれも `Get-Content ... -Tail N` に `-Encoding UTF8` を追加。

#### D3: claude 未インストール環境で `devrelay-claude.cmd` 生成時に無害な `⚠️` 警告が誤って出る

`agents/linux/src/index.ts` の `ensureDevrelaySymlinks()` が `execSync('command -v claude')` を直接呼んでおり、claude が正当に未インストールの環境でも `execSync` が非ゼロ終了で例外を投げ `⚠️ Could not create devrelay-claude.cmd` という誤解を招く警告が出ていた。#350 で新設済みの `resolveSystemClaude()`（`ai-runner.ts`）経由に変更し、claude 非存在時は警告なしで静かにスキップするようにした（`agents/macos/src/index.ts` はスコープ外、意図的に無変更）。

#### 検証

`pnpm build` 6 workspace green（web バンドル `index-Bn2cSYc_.js` 486.75kB/gzip132.37kB）。`node --test` を workspace ごと個別実行（#333 の教訓）で `packages/shared` 15/15・`apps/server` 92/92・`agents/linux` 124→136（新規12件）・`agents/macos` 95→107（新規12件）すべて green・fail 0。

静的検証8項目すべて確認済み: `-Encoding UTF8` 全数確認、linux/macos の `running-code-stale.ts`/テストが byte-for-byte 同一（`diff` 無出力）、既存防御（`decideUpdateAction`/`buildDependencyProbeBlock`/`buildArtifactFreshnessGate`/`LASTEXITCODE`/`runAndLog`/`resolveSystemClaude()` 本体）が `git diff` の `[+-]` 行に0件で無変更、`git diff --stat -- apps/ packages/ prisma/` が空、`grep -c 'require('`（apps/web）= 0、dist 反映確認（両 OS の `running-code-stale.js` が同一3989バイト、`connection.js` に `decideRunningCodeStale` が各2件、`agents/linux/dist/index.js` に `resolveSystemClaude` が3件）。

**変更ファイル**: 新規 `agents/{linux,macos}/src/services/running-code-stale.ts` + `agents/{linux,macos}/tests/running-code-stale.test.mjs`、既存 `agents/linux/src/{index,services/connection,services/management-info}.ts`、`agents/macos/src/services/connection.ts`、`agents/windows/src/cli/commands/logs.ts`、`scripts/install-agent.ps1`。`apps/`/`packages/`/`prisma/` は無変更。DB マイグレーション不要、`apps/server` 無変更のため server 再起動不要。**反映**: commit+push が必須（`install-agent.ps1` は `raw.githubusercontent.com` 配信のため、D1/D3 は各マシンの `u` のため）。各マシン（特に `DESKTOP-1JR1NLL/c-shiraki`）の `u` が必須（D1/D3 の本体）。実機 E2E 確認（再インストール後の `agent.log` 文字化け解消、stale 判定の正確性、claude 未インストール環境での警告非表示）は反映後に別サイクルで実施。

### #352: `u`（Windows 自己更新）の依存コマンド検証を「存在」から「機能」へ強化し stale dist 自己増殖ループを塞ぐ (2026-09-02)

#### 背景

`DESKTOP-1JR1NLL/c-shiraki` で #351(`62ed897`)反映後も「翌日また同じ症状」が再発。read-only 実測（`update.log` 全文・生成済み `update.ps1` 全文・`Get-Command pnpm -All`・`pnpm -v` の直接実行・プロセスツリー・dist 内の世代マーカー文字列）で一次原因を確定した。

#### 調査（真因の確定）

PowerShell のコマンド解決優先順位（Alias > Function > Cmdlet > ExternalScript > Application）により、裸の `pnpm` は必ず `pnpm.ps1`（ExternalScript）を指す。この端末では `pnpm.ps1` 経由の `pnpm -v` が**無音**（標準出力 0 行）かつ**`$LASTEXITCODE` も更新しない**ことを実機で確認済み（プロンプトは戻るが `pnpm.exe` 子プロセスが約40秒後もゾンビ残存）。

この結果、#351 Fix2（`Get-Command git/node/pnpm` の**存在**チェック）は `pnpm.ps1` が実在するため常に成功してしまい無力、#351 Fix1（`$LASTEXITCODE=0` リセット）も「実行はされたが何も返さない」ケースには効かず、ビルドが1行も走らないまま「exit=0」の嘘の成功記録 → #329 成果物ゲート（当時は存在チェックのみ）を素通り → 旧 Agent を kill して同じ古い dist で再起動、という自己増殖ループが継続していた（`update.log` の `shared build`/`agent build` が記録の残る全期間3回とも0〜1秒・出力0行で一度も成功していないことを実測で確認、H3プロキシ・H4 tsc エラーは出力0行から実測で否定）。

#### 実装

修正方針を「解決できるか（存在チェック）」から「実際に動くか（機能プローブ）」に転換。

- 新規 `agents/linux/src/services/update-script.ts`（外部 import ゼロの純関数、#350 `agent-update-decision.ts`/#351 `auto-update-reconcile.ts` と同じ流儀）:
  - `isVersionLikeOutput(stdout)`：非空かつ1行目が `^\d+\.\d+` に一致するかを判定
  - `buildExecutableResolver(name, preferredPaths)`：`.cmd`/`.exe` のみを探索し `.ps1` を選ぶ経路を一切含まない文字列を生成
  - `buildDependencyProbeBlock(logFile, opts)`：PowerShell 5.1 の制約（`Start-Process -Timeout` 非対応）により `System.Diagnostics.Process` + `ProcessStartInfo` + `WaitForExit(timeoutMs)` + タイムアウト時 `Kill()` で実装、判定は「タイムアウト内に終了」「標準出力が版番号らしい」「exit code 0」の3条件 AND（exit code に依存しない設計）
  - `buildArtifactFreshnessGate(distPaths, logFile)`：複数パスの AND 判定 + `$buildStart` との `LastWriteTime` 比較
- `agents/linux/src/services/connection.ts`（Windows 分岐のみ）: #351 Fix2 の `Get-Command` 存在チェックブロックを `buildDependencyProbeBlock()`（git/node/pnpm を実際に実行し版番号を確認）に置換し `git fetch` より前に配置、失敗時は作業ツリーを進めず中止・旧 Agent 生存。以降の `pnpm install`(2箇所)/`pnpm rebuild`(PTY)/`pnpm --filter shared build`/`pnpm --filter agent build` の計5箇所を裸の `pnpm` から探索済み `.cmd`/`.exe` パス（`& $pnpmResolved`）に統一。成果物鮮度ゲートを `agents/linux/dist/index.js` 単体から `buildArtifactFreshnessGate()` による `packages/shared/dist/index.js` + `agents/linux/dist/index.js` の2ファイル AND 判定に強化。`spawn('wscript.exe', ...)` の2箇所（restart/update）に `windowsHide: true` 追加（#350 の取りこぼし回収）。
- `packages/shared/src/i18n.ts`: `update.staleRebuild` の本文のみ更新（キー名・`{commit}`/`{date}`/`{runningCodeLines}` プレースホルダは不変）。「2回目の `u` でも `stale` が消えない場合はインストーラーを再実行してください」の案内を追記（`install-agent.ps1` は毎回 GitHub から取得されるため stale dist の影響を受けない唯一の経路で、実際 2026-09-01 20:00:49 のユーザーによる再インストールがループ脱出の実績経路だったことを根拠とする）。

明示的に無変更: `apps/server`/`apps/web`/`agents/macos`/`agents/windows`、`decideUpdateAction()`(#350)、`install-agent.ps1`、Linux/macOS bash 分岐（`runAndLog` ヘルパーとその6箇所の使用、裸の `pnpm` のまま）、#351 Fix1（`$global:LASTEXITCODE=0` リセット）。

`pnpm build` 6 workspace green、`node --test` を個別実行（#333 の教訓、複合コマンドにしない）で `packages/shared` 9→15（新規6件）・`apps/server` 92/92（非退行）・`agents/macos` 95/95（非退行）・`agents/linux` 103→124（新規21件）すべて green。DB マイグレーション不要、新規コマンド・新規 WS メッセージ型なし。**反映**: commit+push 必須、`pm2 restart devrelay-server` 必須（人間が実行、`packages/shared` を変更するため）、各マシンの `u` 必須（人間が実行、Fix A/B/D の本体）。`DESKTOP-1JR1NLL/c-shiraki` は次の `u` だけでは直らない（ディスク上の dist が `ae1fbba` 世代＝存在チェックのみのゲートを持つ旧スクリプトを生成するため、同じ形で無音失敗する）— インストーラー再実行が必要、実施後は次の `u` から本サイクルが有効化される。

### #353: AI モデル選択リストの見直し（Claude Fable 5.1 対応） (2026-09-02)

#### 背景
Claude Fable 5.1（API モデル ID `claude-fable-5-1`）が 2026-09-01 にリリースされたのを受け、
DevRelay のモデル選択（server の allow-list/既定値、Agent の `--model` 渡し、UI 選択肢、ドキュメント）
を現行ラインナップに追従させる依頼。依頼文には「公式ラインナップは Fable 5.1/Opus 5/Sonnet 5/
Haiku 4.5 の4モデル」「Opus 5.1/Sonnet 5.1 は存在しない（追加禁止）」「Fable 5 を残すか非推奨にする
か判断してほしい」「料金テーブルを追加」という前提が含まれていたが、実測でそのうち3点が誤りと判明。

#### 調査（前提の検証）
- `claude-fable-5` は **Active**（retirement ≥2027-06-09）。非推奨にする根拠なし → 維持
- `claude-opus-4-8` も **Active**（retirement ≥2027-05-28）。公式 deprecation table には他にも
  opus-4-7/4-6/4-5・sonnet-4-6/4-5 が Active として並んでおり、「ラインナップは4モデル」という
  前提に従うと Active なモデルを誤って削除することになるため不採用
- 料金テーブルはリポジトリのどこにも存在しない（`price`/`cost`/`perMTok` 等の該当実装なし）。
  「追加」ではなく新規実装が必要な項目だったため、既存 `ModelOption` にフィールドを追加せず
  `description` に埋め込む方式を採用（料金を計算に使う消費者コードが1つも存在せず、新規フィールドは
  死にデータになるため）
- Fable 5.1 の breaking changes 3点はいずれも該当なし: `tool_choice`/`toolChoice` 使用箇所0件、
  `thinking`/`budget_tokens` 使用箇所0件、DevRelay は messages 配列を手編集しない（Agent SDK と
  `--resume`/`codex exec resume` が会話継続を管理する設計のため）
- `AI_MODEL_CATALOG`（`packages/shared/src/constants.ts`）が server（`command-handler.ts`）・
  web（`SettingsPage.tsx`）両方の唯一の参照元であることを確認（#309 の集約設計どおり）。
  Agent はカタログを持たず `--help` プローブで対応可否を見るのみ。Flutter/Dart の UI は
  リポジトリに存在しない（`apps/web` の Vite + React のみ）

#### 副次発見（本題より緊急度が高いリスク）
カタログの**外**で、要約/解析用の内部 Anthropic API 呼び出しが `'claude-haiku-4-5-20251001'` を
7箇所（8呼び出し）に分散してハードコードしていた: `chat-provider.ts`（`AnthropicChatProvider` の
既定引数）・`build-summarizer.ts`・`conversation-summarizer.ts`・`natural-language-parser.ts`・
`dev-report-generator.ts`・`agent-manager.ts`（画面解析/応答要約の2箇所）。このスナップショットの
retirement は **2026-10-15 以降でカタログ内最短**（約6週間）。加えて7箇所全てが `temperature` を
呼び出しに含めており、`temperature`/`top_p`/`top_k` は **Claude Opus 4.7 以降で 400 エラー**になる
ため、退役が近いからと安易に新しいモデルへ差し替えると7箇所が同時に壊れる地雷になっていた。

#### 実装
- `packages/shared/src/constants.ts`: `AI_MODEL_CATALOG.claude` の先頭に `claude-fable-5-1`
  （$10/$50 per MTok、文脈1M/出力128K、adaptive thinking 常時）を追加。既存6エントリ（`claude-fable-5`/
  `claude-opus-5`/`claude-opus-4-8`/`claude-sonnet-5`/`claude-haiku-4-5`/CLIエイリアス3種）は
  **1件も削除せず**、料金/文脈情報を `description` に追記。新規 `UTILITY_MODEL_ANTHROPIC` 定数
  （値は `'claude-haiku-4-5-20251001'` のまま無変更）を新設し、上記7箇所のハードコードをこれ経由に
  集約（JSDoc に retirement 日と `temperature` 地雷の注意書きを明記）。ユーザー選択可能な
  `AI_MODEL_CATALOG` とは別軸の「内部固定モデル」であることを明示
- `packages/shared/src/index.ts`: `UTILITY_MODEL_ANTHROPIC` を #309/#310 と同じ明示 named export
  方式で追加（`export *` は CJS interop で消える経路があるため踏襲）
- `apps/server/src/services/command-handler.ts`: `handleModelList()`（`l` コマンド）に、
  保存済みモデル ID がカタログ外の場合の警告表示を追加（`⚠️ カタログ外（廃止・改名の可能性）`）。
  #325 の「静かなフォールバック禁止」方針に従い保存値の書き換えは一切行わない（表示のみ）
- 新規 `packages/shared/tests/model-catalog.test.mjs`: `claude-fable-5-1` の存在・既存モデル非削除・
  全モデル ID の `isUnsafeModelId()` 通過・ID重複なし・`UTILITY_MODEL_ANTHROPIC` 値の意図しない
  変更検出、の6ケース
- `README.md`/`rules/project.md`: モデル一覧の記述と「AI モデル選択」節に #353 の判断根拠・
  `UTILITY_MODEL_ANTHROPIC` の注意点を追記
- **既定モデルは変更していない**（そもそも存在しない設計。`resolveModelForTool()` は未設定時
  `undefined` を返し、Agent は CLI 引数自体を省略して各 CLI 自身の既定に委ねる。「Fable 5.1 を既定に
  しない」という依頼は現状の設計と自動的に整合）
- スコープ外（次サイクル送り）: `UTILITY_MODEL_ANTHROPIC` 自体のモデル差し替え（`temperature` を
  先に外す必要があるため挙動が変わる）、料金計算機能の新設、codex/gemini/devin カタログの更新
  （#311 と同じ理由で実機の `~/.codex/models_cache.json` 等の確認が必要）、`agents/`（3 OS）・
  DB スキーマ・Flutter UI（存在しない）

#### 検証
`pnpm build` 6 workspace green。`node --test` を workspace ごと個別実行し `packages/shared`
**9→15**（新規 `model-catalog.test.mjs` 6件）・`apps/server` **92/92**（非退行）・`agents/linux`
**103/103**（非退行、無変更）・`agents/macos` **95/95**（非退行、無変更）すべて green。
`grep -rc "claude-haiku-4-5-20251001" apps/server/src`=0（7箇所すべて集約済み）、
`apps/server/dist`/`packages/shared/dist`/`apps/web/dist` の3箇所全てで置換・追加が反映されている
ことをコンパイル済み成果物で確認、`grep -c 'require('`(apps/web)=0、
`git diff --stat -- agents/ apps/server/prisma/` が空、`git status --short` の変更ファイル一覧が
プラン記載の9ファイル+新規テスト1件と完全一致することを確認。

#### 変更ファイル
`packages/shared/src/constants.ts`、`packages/shared/src/index.ts`、新規
`packages/shared/tests/model-catalog.test.mjs`、`apps/server/src/services/command-handler.ts`・
`agent-manager.ts`・`build-summarizer.ts`・`chat-provider.ts`・`conversation-summarizer.ts`・
`dev-report-generator.ts`・`natural-language-parser.ts`、`README.md`、`rules/project.md`。
`agents/`（3 OS）・DB スキーマ・`apps/web` のソースコード（`AI_MODEL_CATALOG` import 経由で
自動追従するため無変更）は対象外。DB マイグレーション不要、WS メッセージ型変更なし。

#### 反映
`apps/server`/`packages/shared` の変更のため **commit + push + `pm2 restart devrelay-server` が必要**
（人間が実行）。`agents/` は無変更のため **各マシンの `u` は不要**。実チャットでの `l`/`l claude`
表示確認（Fable 5.1 が一覧に出ること、カタログ外 ID 警告の表示）は人間の反映後に別サイクルで実施。

### #351: `u`（自己更新）が無音で失敗し「stale dist が自分を永続させる」自己増殖デッドロックの根絶 (2026-09-01)

#### 背景
#350 対応後、ユーザーから「該当端末は `pm2 restart` を何回もやった翌日に同じ症状なんだけど、今回は
直る？？」と問い返され、read-only 実測（DB + pm2 ログ + git + ユーザー提供の実ログ2本）で
「`pm2 restart` では原理的に直りようがなかった」ことと「#350 だけでは再発を防げない」ことの両方が
確定した。実ログ（`install-build.log`/`update.log`）から4つの独立した証拠が同じ結論を指した:
`u` の全ステップが `exit=0` を記録していたのに実際にはビルドが1回も走っていなかった（証拠A: 直後に
`runningCodeStale=true`を観測、証拠B: `pnpm install`/ビルドの出力が0行、証拠C: `Build done, restarting...`
という#329より前の文言が出ていた＝生成元のdist自体が数日前で凍結、証拠D: `pnpm` パスが空欄でPATH補完
依存の端末だった）。

#### 真因（メカニズム）
Windows 分岐の `psRunAndLog`/`psRunAndLogChecked` が、コマンド実行前に `$LASTEXITCODE` をリセット
していなかった。PowerShell はコマンドが見つからない（`CommandNotFoundException`）とき
`$LASTEXITCODE` を更新しないため、直前に成功した `git reset` の `0` がそのまま残り「exit=0」と
誤記録される。この結果「古い dist（PATH補完なし）で動く Agent → `u` → 壊れた update.ps1 生成 →
pnpm が見つからない → 出力はコンソール無し(wscript.exe)のため消える → 嘘の exit=0 → 成果物ゲート
（#329、存在チェックのみ）を素通り → 旧 Agent を kill → 同じ古い dist で再起動」という**自分自身を
永続させる自己増殖ループ**が成立していた。`u` を何度送っても同じ壊れたスクリプトが再生成され続ける。
これは #328 で `install-agent.ps1` に入った同種の修正（`$global:LASTEXITCODE = 0`）が、`u` 自己更新
フロー側には一度も移植されていなかったことが原因（非対称）。

#### 修正（本丸: `agents/linux/src/services/connection.ts` Windows 分岐のみ）
- **Fix1**: `psRunAndLog`/`psRunAndLogChecked` の両方で、コマンド実行の直前に
  `$global:LASTEXITCODE = 0` を挿入（#328 と同じ手当てを `u` にも適用、「exit=0 の嘘」を構造的に
  不可能にする）
- **Fix2**: PATH 補完の直後・`git fetch`/`git reset` より前に `Get-Command git/node/pnpm` の事前ゲートを
  追加。1つでも見つからなければ作業ツリーを一切進めず中止し、結果を必ずログへ残す（旧 Agent は kill
  せず生存させたまま＝stale 状態そのものを作らない）
- **Fix3**: ビルド開始前に `$buildStart = Get-Date` を記録し、成果物ゲートを
  「`sharedBuildExit -eq 0 -and agentBuildExit -eq 0 -and Test-Path -and LastWriteTime -ge $buildStart`」
  の4条件 AND に強化（#329 の「存在するか」だけの判定では「ビルドが1回も走らなかった」ケースを
  検出できなかった穴を塞ぐ）
- **Fix4**: `shared build`/`agent build` を `psRunAndLog` から `psRunAndLogChecked`（#329で既存）に変更し
  exit code を実際に判定する分岐にした（Fix1があって初めて意味を持つ）

Linux/macOS 分岐（bash の `$?` を使用、`command not found` は正しく非ゼロを返す）は無変更。
`agents/macos` はこの Windows 分岐自体を持たない（`agents/linux` が Windows CLI Agent の実体）ため対象外。

**なお、この修正が効き始めるのは「次の次の `u`」から**。現在稼働中の dist は #327/#329 入りの正しい
`update.ps1` を生成するため、次の `u` で #350（`eb236dc`）+ 本サイクルは正常に届く見込み。本修正は
その後の再発を構造的に封じるためのもの。

#### 副次修正（欠陥④: 自動更新の失敗ステータスが二度と自己回復しない）
`apps/server/src/services/auto-updater.ts` の `reconcileLastAttempt()` が
`if (!lastAttemptCommit || status !== 'pending') return;` という早期returnを持ち、**`status==='pending'`
のときにしか照合していなかった**。一度 `timeout:...` に落ちると、その後 `runningCodeStale=false` かつ
`localCommit===lastAttemptCommit` という成功の証拠が揃っても照合が走らず `lastAutoUpdateStatus` が
永久に `timeout:...` のまま残る（実際に `DESKTOP-1JR1NLL/c-shiraki` でこの状態を確認、
`autoUpdateAttempts=1` で `MAX_ATTEMPTS_PER_COMMIT=2` の disable ゲートに近づいたまま放置されていた）。
新規 `apps/server/src/services/auto-update-reconcile.ts`（外部 import ゼロの純関数
`decideReconcileOutcome()`、#350 `agent-update-decision.ts` と同じ流儀）に判定を切り出し、
判定順を「①lastAttemptCommitなし→none」「②commit一致+stale=false→**statusを条件にせず**success」
「③commit一致+stale=undefined(旧Agent)→status==='pending'のときだけsuccess:unverified、それ以外none
（fail-safe）」「④status!=='pending'→none（二重記録防止）」「⑤pendingTimeoutMs超過→timeout」
「⑥それ以外→none」に固定。`reconcileLastAttempt()` をこれ経由に書き換え、
`evaluateAutoUpdateGates()`（別軸のゲート判定）は無変更。

#### 検証
`pnpm build` 6 workspace green。`node --test` を workspace ごと個別実行し
`packages/shared` 9/9・`apps/server` **83→92**（新規 `auto-update-reconcile.test.mjs` 9件、
うち #351 本題の回帰テスト「commit一致+stale=false+status=timeout:...→success」を含む）・
`agents/linux` 103/103（非退行）・`agents/macos` 95/95（非退行）すべて green。静的検証8項目
すべて確認済み: コンパイル済み `connection.js` に `$LASTEXITCODE=0` リセット・依存コマンド事前ゲート
（`git fetch`/`git reset`より前に配置）・`LastWriteTime`鮮度判定が反映されていること、`git diff`で
Linux/macOS分岐（bashの`runAndLog`系）と`evaluateAutoUpdateGates()`が無変更であること、
`git diff --stat -- apps/web/ agents/macos/ agents/windows/ packages/`が空、
`grep -c 'require('`(apps/web)=0、`apps/server/dist/services/auto-update-reconcile.js`の存在とコンパイル
内容を確認。

#### 変更ファイル
`agents/linux/src/services/connection.ts`（Windows分岐のみ、本丸）、新規
`apps/server/src/services/auto-update-reconcile.ts`、`apps/server/src/services/auto-updater.ts`
（`reconcileLastAttempt()`を純関数経由に置き換え）、新規
`apps/server/tests/auto-update-reconcile.test.mjs`。`agents/macos`/`agents/windows`/`packages/shared`/
`apps/web`は無変更。DBマイグレーション不要、i18n追加なし、新規WSメッセージ型なし。

#### 反映
**commit + push が必須**。`pm2 restart devrelay-server`が必須（**人間が実行**、#350 §18と本サイクル
欠陥④がこれで効く）。各マシンの`u`が必須（**人間が実行**、§28本体。#350と1回の`u`で一緒に届く）。
DBマイグレーション不要。実チャットでのE2E確認（`DESKTOP-1JR1NLL/c-shiraki`の`u`実行、
`pnpm resolved: <実パス>`のログ出力確認、`Build done, checking artifact...`→`artifact OK, restarting...`
の確認、`localCommit`が本コミット以降になり`runningCodeStale=false`を維持すること、
`lastAutoUpdateStatus`が`timeout:...`→`success`に回復すること、他24台の非退行）は人間の反映後に
別サイクルで実施。

### #350: devin 専用 Windows 端末のインストール異常（stale dist デッドロック + コンソール窓の乱立 + POSIX コマンド誤用） (2026-09-01)

#### 背景
ユーザーが devin CLI のみインストールされた Windows 端末（`DESKTOP-1JR1NLL/c-shiraki`、社内プロキシ
配下）の `agent.log`・Discord・WebUI スクリーンショット計3点を添付して「インストール途中でコマンド
ウインドウが4-5個開く」「インストール中の挙動がおかしい」と報告。read-only 調査の結果、症状は独立した
3つの欠陥に分解でき、うち2つはコード上で原因を確定できた（3つ目のビルド失敗の一次原因は未確定、次項参照）。

#### 原因と修正
**欠陥①（本丸）**: git は最新（`hasUpdate:false`）だがビルドが失敗し実行中 dist が古い
（`runningCodeStale:true`）という「stale dist デッドロック」から `u` で抜け出す手段が無かった。
#328/#329 の成果物ゲートは正しく旧 Agent を生かし続けるが、`command-handler.ts` の `handleUpdate()` は
`!hasUpdate` のときは「最新です」+ stale 警告を出すだけで再ビルドを促す経路が無く、チャットから
自力で復旧不可能だった。新規 `apps/server/src/services/agent-update-decision.ts`（外部 import ゼロの
純関数 `decideUpdateAction()`、判定順「hasUpdate→'update'」「hasUpdate=false かつ
runningCodeStale=true→'rebuild'」「それ以外（旧 Agent 含む）→'upToDate'」固定）を新設し、
`handleUpdate()` を経由するよう変更。`'rebuild'` 時は `'update'` と同じ `pendingUpdate` フローに乗せ、
2回目の `u` で既存の `updateAgent()`（再ビルド機構）をそのまま呼ぶ（新しい WS メッセージ型・新コマンド
は追加せず、既存機構を再利用）。`packages/shared/src/i18n.ts` に `update.staleRebuild`（ja/en）追加。

**欠陥②**: `agents/linux/src/services/ai-runner.ts` の `resolveSystemClaude()` が POSIX シェルビルトイン
`command -v claude` を OS 分岐なしに実行しており、Windows（`agents/linux` は Windows CLI Agent の実体
でもある）では必ず失敗し `stdio` 未指定のため cmd.exe の生エラーが `agent.log` に流出していた
（15分ごとの `checkClaudeAuth()` から呼ばれる `resolveSystemClaude()` 経由でログ汚染の周期と一致）。
新規 `agents/linux/src/services/claude-locator.ts`（外部 import ゼロの純関数、
`buildClaudeLookupCommand(platform)` が win32 で `where claude`・それ以外で `command -v claude` を返し、
`claudeFallbackCandidates(platform, home)` が OS 別フォールバック候補パスを返す）を新設。
`resolveSystemClaude()` をこれ経由に書き換え、`where` の複数行出力にも対応（既存 `resolveClaudePath()`
と同じ `.split(/\r?\n/)[0]` 方式）。`agents/macos` は対象外（`command -v` は macOS で正しく動作しており
移植不要、明示的にスコープ外とした）。

**欠陥③**: `agents/linux` 配下のどの子プロセス起動にも `windowsHide: true` が指定されておらず、
`wscript.exe` 経由でコンソール無しに起動される Agent が Windows で子プロセス（`where`/`which` 系の
プローブ、AI CLI 起動本体）を spawn するたびに新規コンソール窓が割り当てられていた。起動直後だけで
`ensureDevrelaySymlinks()`（`index.ts`、1回）+ `detectAndUpdateAiTools()`（`config.ts`、devin 専用端末
では未インストールの4ツール分）で最大5-6窓が開く計算になり、ユーザー報告の「4-5個」と一致。
`ai-runner.ts`（claude 解決・各 CLI の `--help`/`--version` プローブ・devin `list`・AI CLI 本体の
`spawn` 4箇所、計11箇所）・`config.ts`（1箇所）・`index.ts`（1箇所）に `windowsHide: true` を追加。
`claude-auth.ts` は「linux/macos の agents は意図的に同一内容を維持する」という JSDoc 明記があるため
両 OS に同一の変更（1箇所ずつ）を適用し `diff` で byte-for-byte 同一を維持。

**欠陥③'（未確定、Phase 0 として次サイクル送り）**: ビルドがそもそも失敗した一次原因（`pnpm install` の
プロキシ起因ネットワーク失敗か `tsc` エラーか等）は当該端末の
`%APPDATA%\devrelay\logs\install-build.log`/`update.log` を読まないと確定できず、証拠なしに直さない方針
（#345 の教訓）により本サイクルではスコープ外とした。§18〜20 の修正はこのログの有無と独立して実装可能。

#### 検証
`pnpm build` 6 workspace green。`node --test` を workspace ごと個別実行し
`packages/shared` 9/9・`apps/server` **83/83**（77→83、新規6件）・
`agents/linux` **103/103**（95→103、新規8件）・`agents/macos` 95/95（非退行、変更なし）すべて green。
静的検証: `grep -rn "command -v claude" agents/linux/src/` はコメント/OS分岐済み関数内の3件のみで、
無条件のハードコード呼び出し（`execSync('command -v claude'`）は0件であることを確認。
`windowsHide` の実コード行数は `ai-runner.ts`=11・`index.ts`=1・`config.ts`=1・`claude-auth.ts`=1で
plan の想定どおり（grep の生カウントはJSDocコメント分+1ずつ多いが実際の呼び出し箇所は一致）。
`diff agents/linux/src/services/claude-auth.ts agents/macos/src/services/claude-auth.ts` が空
（byte-for-byte 同一を維持）。`git diff` で `handleAgentUpdate()` 本体・#329 Part B の成果物ゲート・
`formatRunningCodeLines()`・`install-agent.ps1`・`terminal-runner.ts` がいずれも無変更であることを確認。
`git diff --stat -- apps/web/ agents/windows/ scripts/` が空。`grep -c 'require(' apps/web/dist/assets/index-*.js`
= 0。dist反映確認: `apps/server/dist/services/agent-update-decision.js` と
`agents/linux/dist/services/claude-locator.js` の存在、両ファイルの中身が期待どおりコンパイルされている
こと、`agents/linux/dist/services/ai-runner.js` に `windowsHide` が12件（実コード11+コメント1）出ること
を確認。**変更ファイル**: 新規 `apps/server/src/services/agent-update-decision.ts` +
`apps/server/tests/agent-update-decision.test.mjs`、新規 `agents/linux/src/services/claude-locator.ts` +
`agents/linux/tests/claude-locator.test.mjs`、既存 `apps/server/src/services/command-handler.ts`・
`packages/shared/src/i18n.ts`・`agents/linux/src/services/ai-runner.ts`・
`agents/linux/src/services/config.ts`・`agents/linux/src/index.ts`・
`agents/{linux,macos}/src/services/claude-auth.ts`。`apps/web`/`agents/windows`/`scripts/install-agent.ps1`
は無変更。DB マイグレーション不要、WS メッセージ型変更なし、新規コマンドなし。

#### 反映
**順序が重要**: `pm2 restart devrelay-server`（§18が即効、いま詰んでいる端末を救う、**人間が実行**）→
commit + push → 各マシン（Linux/macOS/Windows CLI Agent）の `u`（§19/§20 の本体、**人間が実行**、
#349 と同じ1回の `u` で一緒に届く）。DB マイグレーション不要。実チャットでの E2E 確認
（`DESKTOP-1JR1NLL/c-shiraki` での2段階 `u`・stale解消・コンソール窓が開かないこと・devin応答の正常化・
Linux/macOS の非退行）は人間の反映後に別サイクルで実施。

### #349: `ask.sh`/`read.sh` が HTTP エラー本文を捨てている問題を修正（#348 層Aの無力化を解消） (2026-09-01)

#### 背景
#348（`a6f0e3f`）を commit・push・`pm2 restart devrelay-server` 済み後の read-only 反映確認で発見。
`pm2 describe`/`dist` mtime/`🏗️ build:` ログの3点照合で層Aはサーバー上で確かに稼働中と確認できた一方、
層B（Agent側）は全20台中0台が反映済みという状況だった。この反映確認の過程で、**層Aが設計どおりに
機能しない実バグ**を発見したため本サイクルを起こした。

#### 原因
`skill-manager.ts` が生成する全スクリプト（`ask.sh`/`read.sh`/`search.sh`/`list.sh`/`create.sh`）が
`curl -s -f` を使っていた。`curl --fail`（`-f`）は HTTP 4xx/5xx のとき**レスポンスボディを一切出力
せず** exit 22 で終わる。稼働中の本番サーバーに対して認証なし GET を実測したところ、`-f` ありでは
`exit_code=22`／`RESPONSE=[\n401]`（ボディが空）、`-f` を外すと
`[{"error":"Invalid or missing machine token"}\n401]` とボディが正しく取得できることを確認した。
生成スクリプトの`if [ "$HTTP_CODE" != "200" ]`分岐自体は**全10箇所で既に正しく書かれていた**が、
`-f`のため4xx/5xxでは`|| { ... }`のタイムアウト用フォールバック（「エラー: 質問に失敗しました
（タイムアウトまたは接続エラー）」という**AIが最もリトライしたくなる文言**）に落ちて**到達不能な
デッドコード**になっていた。これにより#348で設計した`buildCrossTargetRejectionMessage()`の拒否理由
と`noRetryNote`（#294でリトライ誘発防止のため追加された最重要要素）が**AIに一切届かず**、#348層Aは
400/429を返せてはいても意図した「リトライ抑止」が成立していなかった。同じ経路のため#295（Team未登録
宛先403）・#294（レート制限拒否）等の拒否メッセージも従来から握りつぶされていたと判明（#344で解消した
`(No response from AI)`と同クラスの「実エラーが汎用文言に化けて原因が届かない」問題）。

#### 修正
`-f`を外し、既に正しく書かれている`HTTP_CODE != 200`分岐を生かす方針を採用（新しい分岐は足さず到達
可能にするだけ）。`-f`なしでも本物のネットワーク障害・タイムアウトでは curl は非ゼロ終了する
（exit 6/7/28等）ため`|| { ... }`分岐は従来どおり機能し、「HTTPエラー」と「タイムアウト」が初めて正しく
区別されるようになった。生JSONをそのまま echo すると改行がエスケープされ読みづらいため、cross-query系
の6箇所（`ask.sh`の`--list`分岐・members検索・POST応答、`read.sh`の`--list`分岐・members検索・GET応答）
に限り`DETAIL=$(printf '%s' "$BODY" | jq -r '.error // .message // empty' 2>/dev/null || true)`で
本文を抽出し`エラー (HTTP $HTTP_CODE): $DETAIL`を表示、jq不在・非JSONボディ（Caddyの502 HTMLページ等）
では`$BODY`をそのまま出す生ボディへフォールバックする設計にした。documents/inventory/scaffold側は
既存の生ボディechoのまま最小差分を優先。

`agents/linux/src/services/skill-manager.ts`は10箇所全て`curl -s -f`→`curl -s`に変更し、うち
cross-query系6箇所にjq抽出を追加。`agents/macos/src/services/skill-manager.ts`は6箇所（`search.sh`の
`--get`/POST、`ask.sh`の`--list`/members検索/POST、`create.sh`のscaffold POST）を`-f`除去のみの機械的
変更に留めた（#348§8で保留したmacOSの内容同期には踏み込まない——macOSの`ask.sh`は依然として#348が
除去した危険な自動選択ロジックを持ち、`devrelay-read-messages`スキル自体が存在しない）。
`agents/windows`は`skill-manager.ts`自体が存在しないため対象外。`apps/server`/`apps/web`/
`packages/shared`は無変更。

#### 検証
`pnpm build`6 workspace green。`node --test`を個別実行し`packages/shared`9/9・`apps/server`77/77・
`agents/linux`95/95・`agents/macos`95/95すべてgreen（#349はテストファイル・DBスキーマを一切変更して
いないため件数は#348と完全一致、非退行を確認）。`grep -c 'curl -s -f'`が両OSとも0（linux/macos）。
一時HOMEで`ensureSkillFiles()`を実行し生成された全スクリプト（linux6本・macos4本）を`bash -n`で構文
チェックしすべてOK、`curl -s -f`の残存が生成物側でも0であることを確認。**実挙動の証明（本題）**:
生成した`ask.sh`のAPI_URLを本番`https://app.devrelay.io`に向け、意図的に不正なトークンで`--list`を
実行したところ`エラー (HTTP 401): Invalid or missing machine token`と表示され、旧来の
「タイムアウトまたは接続エラー」という誤誘導文言ではなく実際のサーバーエラーが読めることを実証した
（`read.sh`でも同様に確認）。**非退行の証明**: 存在しないホストへ向けて同様に実行したところ、従来
どおり`|| { ... }`のフォールバック（`エラー: API リクエストに失敗しました`）に正しく落ちることを
確認した。`grep -c 'require('`（apps/web）=0、`git diff --stat -- apps/ agents/windows/`が空
（変更が2つの`skill-manager.ts`のみであることを構造的に確認）。

#### 変更ファイル

| ファイル | 変更内容 |
|---------|---------|
| `agents/linux/src/services/skill-manager.ts` | `curl -s -f`→`curl -s`を10箇所、うちcross-query系6箇所にjqエラー抽出を追加 |
| `agents/macos/src/services/skill-manager.ts` | `curl -s -f`→`curl -s`を6箇所（`-f`除去のみ、内容同期はスコープ外） |

DBマイグレーション不要、`apps/server`/`apps/web`/`packages/shared`無変更のため**server再起動不要**。
**commit + push が必須、各マシン（Linux/macOS/Windows CLI Agent）の`u`が必須**（Agent側のみの変更が
本体）。層B（#348）はまだ1台も反映されていないため、`u`を先に回してしまうと2周必要になる——今#349を
入れておけば1回の`u`で#348層Bと#349が同時に届く。#348のE2E本体（自己宛400・`ask --list`の自己除外・
`--resume`が出ないこと等）は#349適用後の方が拒否理由が実際に読める分だけ確実なため、`u`反映後に別
サイクルで実施する。

### #348: 「なんか今すごい輻輳している気がする」の解消（自己宛 ask + 同一 projectPath 状態の共有）(2026-09-01)

#### 背景
ユーザーが実チャットログ2本を添付し輻輳を報告。実測: 同一プロジェクト（pixblog）に対して
`crossquery_`セッションが同時3本+対話セッション1本の計4本が走り、**全部が同じ `--resume` セッション
ID を共有**、会話履歴保存件数が `83→82→81` と減少（lost update）、コンテキスト使用率が最大442%、
1ターン所要時間6〜9分。チャット本文には同じ3点質問が3回送られほぼ同一の回答が3回返り、AI自身が
「`--project pixblog` が自マシンの pixblog（＝自分自身）にマッチしていた」と書いていた＝**AIは自分
自身に質問していた**。

#### 原因
①`ask` の宛先自動選択（`skill-manager.ts` の `FILTER_JQ`）が同一マシン上の候補1件を無条件選択し
自己を除外していない。②サーバー側ループガード（`recentCount >= 3`）は過去5分の**履歴件数**であり
**同時実行数**を見ていないため最初の2本は必ず通る。③`connection.ts` の `isCrossQuery` 変数は計算
されるだけで一度も分岐に使われておらず、一時セッション（`crossquery_`/`teamexec_`）が対話セッション
と同じ `.devrelay/claude-session-id`（resume先）・`.devrelay/conversation.json`（会話履歴）を共有し
`rm -rf` する `clearOutputDir()` まで共有していた。④`conversation-store.ts` の保存は素の `writeFile`
でロック・アトミック書き込みなし。

#### 方針: 2層防御
**層A（サーバー側「入口の防御」、`pm2 restart` で即時効く）**: 自己宛 ask/teamexec を400で拒否、
実行中の宛先への2本目を429で拒否。**層B（Agent側「直交化」、各マシン `u` 後に効く、根治）**: 一時
セッションはそもそも projectPath 上の状態を読み書きしない設計にする（ロックは対話セッション同士の
保険として第2の防御に留める）。キューイング（同時実行を待たせる）案は不採用（実際のタイムアウトが
JSDoc記載の5分ではなく12時間のため、静かに待たせると12時間ハングしうる。#325「静かなフォールバック
禁止」に反する）。

#### 実装（層A: サーバー）
新規 `apps/server/src/services/cross-query-guard.ts`（外部importゼロの純関数、`packages/shared`では
なく`apps/server`専用として配置——#310の教訓）: `normalizeProjectPath()`/`pickInflightCrossSession()`/
`decideCrossTarget()`（判定順: ①自己宛→400〔`callerProjectPath`未送信の旧Agentは`unverified`でfail-open
通過〕②実行中の宛先→429〔ask=15分窓、teamexec=既存65分窓を再利用〕③それ以外allow）/
`buildCrossTargetRejectionMessage()`（`noRetryNote`を必ず含める——#294の教訓、理由だけ返すとAIが
即リトライする）。`document-api.ts` の `ask-member`/`teamexec-member` 両エンドポイントに404の所有者
チェック後・#295のTeamゲート後に配線、`members` レスポンスに `memberProjectPath` を追加（`ask.sh`
側の自己判定用）。既存の `recentCount >= 3` レート制限・`findInflightTeamExec()`・
`executeCrossProjectQuery()` 本体は無変更のまま維持。

#### 実装（層A: `ask.sh`/`read.sh`、`agents/linux` のみ）
`DEVRELAY_PROJECT`/`DEVRELAY_SESSION_ID`（全AI起動経路に既に注入済みだが今まで未使用だった環境変数）
を `SELF_PATH`/`SELF_SESSION` として拾い、`FILTER_JQ` の自動選択2行を削除、`select(.self | not)` で
候補から自分を除外、`CANDIDATES` 出力に `path`/`self` を追加。`JSON_BODY` は `SELF_PATH` が空なら
従来と1バイト同一になるようjqオブジェクトマージ（`callerProjectPath` は非空時のみ追加）。`agents/macos`
は既存の乖離（#325の`--ai`等が未移植）を踏まえ今回もスコープ外。

#### 実装（層B: Agent、`agents/{linux,macos}` 3新規モジュール byte-for-byte同一 + 2既存ファイル改修）
新規 `session-scope.ts`（`classifySessionScope()`/`isEphemeralSession()`/`sessionScopeLabel()`、
`crossquery_`/`teamexec_`/`askdesc_`〔WebUIのプロジェクト説明生成〕を一時扱い）、`path-mutex.ts`
（`withPathLock()`、Promiseチェーンによる同一キー直列化、`fn`がthrowしても解放される）、
`atomic-write.ts`（`writeFileAtomic()`、tempへ書いて`rename`、失敗時`unlink`→再試行→リトライ
20/60/150ms→最終フォールバックは`console.warn`必須。Windowsの`fs.rename`上書き挙動は対象機のAIが
検証をスコープ外と判断し実測不可だったため、プランのStep 0が列挙した3パターン全てを安全に扱う防御的
実装を採用）。`connection.ts`（両OS）: 死んでいた`isCrossQuery`を`isEphemeralSession(sessionId)`に
置き換えて実際に分岐させ、一時セッションは`loadConversation()`/`loadClaudeSessionId()`（resume）を
呼ばず、`conversation.json`への保存も`clearOutputDir()`（対話セッションの成果物`rm -rf`）も呼ばない。
`handleSessionEnd`で一時セッションなら`sessionInfoMap.delete(sessionId)`（メモリリーク解消）。
`markExecPointInMemory()`新設（`markExecPoint`のメモリ内専用版、一時セッションのexecマーカーは
ディスクに書かない）。`ai-runner.ts`（両OS）: `SendPromptOptions`に`persistProjectState?: boolean`
（既定true）を追加し、`saveClaudeSessionId()`/`saveContextUsage()`の計4箇所の呼び出し（SDK関数×2+
`sendPromptToAi()`×2）をこれでガード。`connection.ts`側で`persistProjectState: !isEphemeral`を
`sendOptions`/`retryOptions`双方に配線、resume失敗時の`clearClaudeSessionId()`も一時セッションでは
呼ばないようガード。`conversation-store.ts`（両OS）: 既存関数シグネチャは無変更のまま新規
`mutateConversation()`を追加（`withPathLock()`で排他した上で「再読み込み→変換→アトミック書き込み」、
`appendToConversation()`/`markExecPoint()`の内部実装をこれ経由に差し替え）。`packages/shared/src/i18n.ts`
に`concurrency.sameProjectRunning`キー追加（ja/en、`{count}`/`{project}`プレースホルダ）。

#### テスト
新規 `apps/server/tests/cross-query-guard.test.mjs`（23件）、`agents/{linux,macos}/tests/`に
`session-scope.test.mjs`（8件）/`path-mutex.test.mjs`（10件、`mutateConversation`の10並行fs統合
テストを含み実際に件数が減らないことを実測——`withPathLock`のクリーンアップ確認テストで、
`getActiveLockCount()`が`await`直後にはまだ0にならない場合がある〔`chainEntry.finally`がさらに
後段のマイクロタスクにぶら下がっているため〕とテスト実行で判明し`setTimeout(0)`を1回挟んで解消）/
`atomic-write.test.mjs`（6件）を追加、linux/macos間でbyte-for-byte同一を`diff`で確認。

#### 検証
`pnpm build` 6 workspace green。`node --test`個別実行（#333の教訓、複合コマンドにしない）で
`packages/shared` 9/9・`apps/server` 77/77（新規23件含む、非退行）・`agents/linux` 95/95（新規24件
含む、非退行）・`agents/macos` 95/95（新規24件含む、非退行）すべてgreen。プラン§6の静的検証9項目
全て確認済み: ①〜②ビルド・テストgreen、③`grep -n 'if ($same | length) == 1' skill-manager.ts`=0
（自動選択の除去確認）、④`session-scope.ts`/`path-mutex.ts`/`atomic-write.ts`本体+対応テストの
linux/macos byte-for-byte同一を`diff`で確認、⑤`grep -c 'require(' apps/web/dist/assets/index-*.js`=0
（#310再発防止）、⑥`git diff`で`findInflightTeamExec()`/`checkCrossTargetAllowed()`/
`executeCrossProjectQuery()`本体（`agent-manager.ts`自体が無変更）/`recentCount >= 3`のレート制限
ブロックがいずれも無変更であることを確認、⑦`git diff --stat -- apps/web/ agents/windows/`が空、
⑧一時HOMEで`ensureSkillFiles()`を実行し生成された`ask.sh`/`read.sh`を`bash -n`で構文チェックOK、
`DEVRELAY_PROJECT`未設定時の`JSON_BODY`が`BASE_BODY`と1バイト同一になることをソース確認、
⑨`apps/server/dist/services/cross-query-guard.js`・両OSの`dist/services/{session-scope,path-mutex,
atomic-write}.js`の存在を確認。

#### 変更ファイル
新規: `apps/server/src/services/cross-query-guard.ts`+`tests/cross-query-guard.test.mjs`、
`agents/{linux,macos}/src/services/{session-scope,path-mutex,atomic-write}.ts`+
`agents/{linux,macos}/tests/{session-scope,path-mutex,atomic-write}.test.mjs`。既存:
`apps/server/src/routes/document-api.ts`、`agents/linux/src/services/skill-manager.ts`、
`agents/{linux,macos}/src/services/{connection,ai-runner,conversation-store}.ts`、
`packages/shared/src/i18n.ts`。DBマイグレーション不要、WSメッセージ型変更なし、`apps/web`/
`agents/windows`無変更。**`pm2 restart devrelay-server`が必須**（層Aが即効）、**commit+push必須**、
**各マシン（Linux/macOS）の`u`が必須**（層Bの本体、Windows CLI Agentは`agents/linux`ソースを使用する
ため対象。`agents/windows`〔Electron GUI〕はcross-query経路自体を持たないため対象外）。実チャットでの
E2E確認（プラン§7: 自己宛askの400即時拒否・`ask --list`から自分が消えること・別プロジェクトへの通常
askの非退行・`u`後に`--resume`/`Conversation saved`/`.devrelay-output`削除が出ないこと・同一プロジェクト
への2本目ask が429で拒否されること・対話セッションのresume/`e`/`u`/`w`の非退行）は人間の反映後に別
サイクルで実施。スコープ外（プラン§8明記）: `agents/macos`の`skill-manager.ts`同期、`agents/windows`、
キューイング、`agent-manager.ts`のJSDoc誤記是正、`recentCount >= 3`の閾値見直し。

### #347: Devin CLI の `--config` でプランモード読み取り専用を再強制（Phase0実測 → Phase1実装） (2026-09-01)

#### 背景
#346 で `--agent-config` 廃止が確定した直後、ユーザーから「devin の config でプラン強制って実装
難しそう？」と質問を受け調査。Devin 公式ドキュメント（`cli/reference/commands`）で `--config <PATH>`
の現存、`cli/reference/permissions` で `permissions.{allow,deny,ask}` スキーマと「deny 常に優先」評価順を
確認できたが、①`--config` の merge/replace セマンティクスが未文書化、②自アカウントに Devin 搭載機が
存在せず自動検証経路が無い、という2点から「証拠なしに直すと外す」教訓（#345）に従い、実装前に実機での
Phase0（実測）を挟む2段構えを採用した。

#### Phase0（実測）
`.devrelay-output/devin-config-verification.md` を作成しユーザーが Devin 搭載 Windows 端末
（`Lafit`/`MURATA_K`、devin 3000.6.7）に投げて実行、結果 md を回収。判明した事実:
`--config` は実在・受理され、渡したファイルの `permissions.deny` が実効性を持つ、merge ではなく
**replace**（渡したファイルの内容だけが有効になる）、devin 自身がファイルを書き換える、
`shell.setup_complete` が無いファイルを渡すと `Welcome to Devin CLI!` 等の初回起動バナーが stdout に
出る（DevRelay は毎ターン新規一時ファイルを書くため毎ターン発生）、非対話モードでの deny は拒否テキストを
一切出さず exit 0 で完全に無音のまま終わる。

#### Phase1（実装、3 OS `agents/{linux,macos,windows}` + `packages/shared`）
`probeDevinCapabilities()` に `config: boolean`（`/--config\b/` 判定）を追加し7本目のケーパビリティに。
プラン分岐の先頭を `--config` 優先（`devinHasConfig || devinHasAgentConfig`）に変更、生成 JSON に
`permissions`（内容は無変更）に加えて `version:1, shell:{setup_complete:true}` を追加してバナー自体の
発生を抑止。一時ファイル名を `devrelay-devin-plan-config-<sessionId>.json` に改名しつつ旧名
（`devrelay-devin-agent-config-`）の掃除行は1バージョン残置。`devinPlanToolRejected`（#274）に3つ目の
OR条件 `devinPlanConfigApplied && code===0` を追加し、無音 deny でも `--permission-mode auto`
フォールバックが発火するようにした。新規 `devin-diagnostics.ts` に `isDevinBannerLine(line)`
（trim 後の完全一致/正規表現一致のみで判定する保守的な純関数）を追加し、`aiTool==='devin'` の
プレーンテキスト出力からバナー行のみをフィルタ。`packages/shared/src/i18n.ts` の
`devin.readonlyUnsupported` 本文を「`--config` も `--agent-config` も無い端末だけに出る」形に更新
（キー名・`{detail}` プレースホルダは不変）。

#### 実装中に発見・修正した独立バグ
3 OS 全ての `ai-runner.ts` で、`probeDevinCapabilities()` の戻り値型に `config: boolean` を追加した際、
モジュールレベルのキャッシュ変数 `devinCapabilitiesCache` の型注釈への追従を忘れておりビルド不能に
なっていた（windows→macos→linux の順に同一パターンで発覚、事前に「完了」とされていた linux も実は
同じ欠落を持っていた＝完了報告は再ビルドで裏取りしないと信用できない教訓）。3 OS とも型宣言に
`config: boolean;` を追加して解消。

#### 検証
`pnpm build` 6 workspace green、`node --test` 個別実行で `packages/shared` 9/9・`apps/server` 54/54
（いずれも非退行）・**`agents/linux` 71/71**（65→71、新規6件）・**`agents/macos` 71/71**（65→71、
新規6件）すべて green。`diff` で `devin-diagnostics.ts`/テストファイルの3 OS間 byte-for-byte 同一を確認、
`cli-failure.ts`（`classifyCliFailure()` 本体）が3 OSとも `git diff --stat` で空であることを確認、
生成 JSON 中の `permissions` ブロックが文字列として無変更（追加は `version`/`shell` フィールドのみ）
であることを確認、旧名一時ファイル掃除行が3 OSとも残存することを確認。

#### 変更ファイル
既存 `agents/{linux,macos,windows}/src/services/ai-runner.ts`・`devin-diagnostics.ts`、
`agents/{linux,macos}/tests/devin-diagnostics.test.mjs`、`packages/shared/src/i18n.ts`。新規ファイルなし。
DB マイグレーション不要、`apps/server`/`apps/web` 無変更のため server 再起動不要。
**各マシン（Linux/macOS/Windows CLI Agent）の `u` が必須**（Agent 側の修正が本体）。実チャットでの
E2E 確認（バナー非表示・読み取り専用の実効テスト・resume 非退行・exec モードでの書き込み許可）は
`u` 反映後に別サイクルで実施。

### #346: `devin devin` 表記重複の解消 + 検出フラグ一覧のチャット可視化 + `readonlyUnsupported` 文言訂正 (2026-08-31)

#### 背景
#345（`fd0313a`）適用後の実機 E2E で `devin 3000.6.7` が正常応答するところまで確認できたが、
診断行が `devin devin 3000.6.7 (260a97c8) / help 3652 chars / probe=ok` と表記重複しているとユーザーが
報告。同時に Devin 公式ドキュメント（`cli/reference/commands`）を確認したところ `--agent-config` は
現行バージョンに一切記載がなく**新しいバージョンで廃止済み**と判明した。#345 の H-A（「Agent が古い実体を
解決している」という仮説）は誤りで、むしろ逆に新しい実体で廃止されたフラグだったため、誤警告ではなく
真陽性（正しく非対応と判定できていた）と確定した。

#### 変更内容（3 OS: `agents/{linux,macos,windows}` + `packages/shared`）
1. **表記重複の解消**: 新規 `agents/{linux,macos,windows}/src/services/devin-diagnostics.ts`
   （外部 import ゼロの純関数3本、3 OS byte-for-byte 同一）を新設し、`formatDevinVersion()`
   （`devin ` の二重前置を防止）・`buildDevinCapabilityDetail()`（`ai-runner.ts` 内にあった同名の
   ローカル関数をここに集約、3 OS コピーの同期漏れ再発防止）・`formatDevinFlagList()`（`--xxx` 一覧の
   表示整形）を提供。`ai-runner.ts` 3 OS のローカル `buildDevinCapabilityDetail()` 定義を削除して
   import に置換。
2. **検出フラグ一覧のチャット可視化**: `probeDevinCapabilities()` の戻り値に `flags: string[]` を追加
   （既に `detectedFlags` としてログ専用に計算されていたものを戻り値にも含めるだけ、計算順序を先出しに
   変更のみでフラグ判定式6本・引数組み立て分岐は無変更）。新設ガード `devinFlagListNotified` により、
   `--agent-config` 非対応時（`devinDegradedReason==='planReadonly'`）に新規 i18n キー `devin.flagList`
   （`🔎 この端末の Devin CLI が公開しているフラグ: {flags}`）をプロセス寿命中1回だけ追送する。
3. **`devin.readonlyUnsupported` 文言訂正**: 「対応していない」→「このバージョンには無い（新しい
   バージョンで廃止済み、更新しても直らない）」に訂正し、恒久対策として `~/.config/devin/config.json`
   等への `permissions.deny` ルール追加を案内する文言に変更。**キー名・`{detail}` プレースホルダは
   無変更**のため呼び出し側3箇所は無修正で済み、同期漏れリスクなし。

#### 検証
`pnpm build` 6 workspace green、`node --test` 個別実行で `packages/shared` 9/9（非退行）・
`apps/server` 54/54（非退行）・**`agents/linux` 65/65**（既存59+新規6）・
**`agents/macos` 65/65**（既存59+新規6）。`diff` で `devin-diagnostics.ts`/`devin-diagnostics.test.mjs`
の3 OS間 byte-for-byte 同一を確認。`grep -rn 'devin \${caps.version}' agents/*/src/` = 0（重複表記の
残骸ゼロ）。`git diff` でプローブの6正規表現判定・devin 引数組み立て分岐が3 OSとも無変更（純粋な追加の
み）であることを確認。`grep -c 'require('`（apps/web）= 0、`git diff --stat -- apps/` が空。dist 反映
確認（`packages/shared/dist/i18n.js` に `devin.flagList` + 新本文、3 OSの `dist/services/devin-diagnostics.js`
存在・`formatDevinVersion` 含有）。

#### 変更ファイル
新規 `agents/{linux,macos,windows}/src/services/devin-diagnostics.ts` +
`agents/{linux,macos}/tests/devin-diagnostics.test.mjs`、既存
`agents/{linux,macos,windows}/src/services/ai-runner.ts`、`packages/shared/src/i18n.ts`。
DB マイグレーション不要、`apps/server`/`apps/web` 無変更のため server 再起動不要。
**各マシン（Linux/macOS/Windows CLI Agent）の `u` が必須**（Agent 側の修正が本体）。

### #345: Devin CLI が workspace trust で拒否される問題を解消 + `{tool}` 未置換 + `--agent-config` 誤判定の診断強化 (2026-08-31)

#### 背景
#344 を commit + push し当該 Windows CLI 機で `u` を実行したところ、無内容な `(No response from AI)`
は解消され devin 自身の実エラーが表示されるようになったが、実チャットで新たに3つの問題が判明した：
❶ `--agent-config` に対応していないという誤警告が残る、❷ エラーメッセージ内の `{tool}` プレースホルダが
未置換のまま表示される、❸（本丸）`devin: error=Refusing to run in an untrusted workspace: ...` で
Devin CLI が全ターン拒否され続ける。

#### 実測と方針
DB とソースの read-only 実測により、`probeDevinCapabilities()` は `ok:true`（probe 自体は成功）かつ
`promptFile:true`・`agentConfig:false` を返しており、正規表現のバグでもリトライ未発火でもないことを
確認。ユーザーが手打ちした実機 `devin --help`（3000.1.27）とは環境が異なる可能性（H-A: Agent プロセスの
PATH が解決する devin が別実体／H-B: devin config の影響）が濃厚だが、証拠なしに直すと外す恐れがあるため
❶は「1回のチャットで確定させる観測性」の追加に留め、憶測での修正はしない。

❸ については devin 3000.1.27 の `--help` が
`--respect-workspace-trust [<RESPECT_WORKSPACE_TRUST>]`（既定: 対話モードは true、非対話/print
モードは false）と文書化しているにもかかわらず、DevRelay は常に `-p`（非対話）で起動しているのに拒否
された。拒否メッセージ自身が「config で `respect_workspace_trust: false` を設定してください」と案内して
いることから、ユーザー側の devin config が CLI の既定より優先されていると判断。リモート実行では対話の
trust プロンプトを人間が押せないため構造的に詰んでいる。

#### 変更内容（3 OS: `agents/{linux,macos,windows}` + `packages/shared`）
1. **❷ `{tool}` 未置換の修正**: `ai.cliFailed` の `tChat()` 呼び出しに `tool: aiTool` を追加（3 OS 全て）。
2. **再発防止**: `packages/shared/src/i18n.ts` の `tChat()` に未置換プレースホルダ検出を追加
   （`warnIfUnresolvedPlaceholder()`、`console.warn` のみで戻り値は変更しない）。`{tool}` 欠落は
   #86→#90・#293→#304 に続き3回目の同クラスの同期漏れであり、個別キーのテストではなく仕組みで検出できる
   ようにする狙い。
3. **❸ 本丸**: `probeDevinCapabilities()` の戻り値に `respectWorkspaceTrust: boolean` を追加
   （`/--respect-workspace-trust\b/` を help に対して判定、probe 失敗時の楽観既定は他フラグと同じく
   `true`）。devin 起動引数の組み立てに
   `if (devinHasRespectWorkspaceTrust && process.env.DEVRELAY_DEVIN_RESPECT_WORKSPACE_TRUST !== '1')
   args.push('--respect-workspace-trust', 'false')` を追加。これは devin 自身が文書化している
   非対話モードの既定へ明示的に戻すだけで、権限拡大ではない。キルスイッチ
   `DEVRELAY_DEVIN_RESPECT_WORKSPACE_TRUST=1` で従来動作に戻せる。`devinDroppedFlags`（#329 の自動
   リトライ安全網）にも自動的に乗るため、当該フラグを拒否する旧 devin でも安全に動作する。
4. **安全網**: `cli-failure.ts`（3 OS byte-for-byte 同一、`classifyCliFailure()` 自体は無変更）に
   純関数 `isWorkspaceTrustError(stderr)` を追加（`Refusing to run in an untrusted workspace` または
   `respect_workspace_trust` を検出）。catch-all の `emptyNonZero` 分岐内でこれが真の場合、生 stderr
   ダンプの代わりに新規 i18n キー `devin.workspaceUntrusted`（対処手順3点、`{path}` 埋め込み）を表示。
5. **❶ 診断強化のみ（修正はしない）**: `probeDevinCapabilities()` を拡張し `devin --version`・
   `helpBytes`・`ok`・`reason` を保持。`devin.readonlyUnsupported`/`devin.execPermissionUnsupported`/
   `devin.probeFailed` の3キーに `{detail}`（例: `devin 3000.1.27 / help 4128 chars / probe=ok`）を
   追加し、次回のユーザー発話1回で H-A/H-B の切り分けができるようにした。

#### 検証
`pnpm build` 6 workspace green、`node --test` 個別実行で `packages/shared` **9/9**（既存5+新規4）・
`apps/server` 54/54（非退行）・**`agents/linux` 59/59**（既存55+新規4）・
**`agents/macos` 59/59**（既存55+新規4）。`diff` で `cli-failure.ts` の linux/macos/windows 3 者
byte-for-byte 同一、`cli-failure.test.mjs` の linux/macos 同一。`git diff` で `classifyCliFailure()`
本体が3 OS とも無変更（`isWorkspaceTrustError()` の追加のみ）であることを確認。
`grep -rn "'ai.cliFailed'" agents/*/src/` の全ヒットに `tool:` が含まれること、
`grep -rn "respect-workspace-trust" agents/*/dist/` が3 OS すべてでヒットすること、
`grep -c 'require('`（apps/web）= 0、`git diff --stat -- apps/` が空（`apps/server`/`apps/web` 無変更）を確認。

#### 反映
DB マイグレーション不要、`apps/server`/`apps/web` 無変更のため **server 再起動不要**。
Agent 側の修正が本体のため **各マシン（Linux/macOS/Windows CLI Agent）の `u` が必要**。
実チャットでの E2E 確認（`{tool}` 置換確認、workspace trust 拒否が出ないこと、❶ の診断行での
H-A/H-B 切り分け）は人間の反映後に別サイクルで実施。

### #344: Devin CLI が `(No response from AI)` で沈黙する問題を解消 + argv 経路のコマンド注入穴を削除 (2026-08-31)

#### 背景
ユーザー報告（実機 `devin --help` 出力添付）: 「新しいバージョンにしたらエラーになっちゃった。
(No response from AI)はやだなー」。貼られた `--help` では `--prompt-file`/`--permission-mode`/
`--model`/`--export`/`--agent-config` の5フラグ全てが実在するのに、DevRelay 側は5つ全てを
「非対応」と誤判定していた。個別の正規表現ミスではあり得ない一致率のため、
`probeDevinCapabilities()` の catch ブロック（全部 false にする経路）に落ちていると特定。

#### 真因（連鎖）
probe 失敗 → 全フラグ非対応と誤判定 → 誤警告 → `--prompt-file` も非対応と誤判定され
`args.push('--', prompt)` の argv フォールバック（#329 由来）へ落ちる → Node の
`spawn(..., {shell:true})` は引数をクォートしないため、DevRelay が毎回前置する ~170 行の
Agreement/プランモード指示（`\n\n` やバッククォートを含む）がシェルに解釈され devin が即死
→ どの既存分岐にも該当せず汎用 `(No response from AI)` に落ちる。この argv フォールバックは
実証済みの**任意コマンド実行経路**であり、「壊れているから直す」ではなく「危険だから消す」
対象と判断した。

#### 変更内容（3 OS: `agents/{linux,macos,windows}`）
1. 新規 `cli-failure.ts`（外部 import ゼロの純関数 `classifyCliFailure()`、3 OS で
   byte-for-byte 同一）。出力ゼロ終了を `none`/`commandNotFound`/`unknownFlag`/
   `emptyExitZero`/`emptyNonZero` に分類し `stderrTail`（末尾5行）を返す。
2. `probeDevinCapabilities()` を「失敗したら楽観（全 true 仮定）」に反転。失敗キャッシュのみ
   `DEVRELAY_DEVIN_PROBE_TTL_MS`（既定60000ms）で期限切れ、成功キャッシュはプロセス寿命いっぱい
   保持。実際に非対応だった場合は既存の自動リトライ（`unexpected argument` 検出、上限を2→3に
   引き上げ）が安全網として受け止める設計。
3. `devinReadonlyDegraded: boolean` を `devinDegradedReason: 'planReadonly' | 'execPermission' |
   null` の理由 enum に置き換え、誤警告（実際は対応しているのに「非対応」と表示）を解消。
   probe 自体が失敗した場合は `devin.probeFailed` を1回だけ通知。
4. ★argv フォールバックを削除★。常に `--prompt-file` を使用し、probe 成功のうえで本当に
   非対応と判明した場合のみ `devin.promptFileUnsupported` で明示的に中止。
5. catch-all を `classifyCliFailure()` 経由の分類に置換（既存分岐は1つも変更せず）。
   `commandNotFound`→`ai.cliNotFound`（`u` での再検出を案内）、`emptyNonZero`→`ai.cliFailed`
   （exit code + stderr 末尾5行を必ず表示）。
6. `devin`/`gemini` の PATH 汚染ガード（`command` がベース名のみのとき `path.dirname` が `'.'`
   になりプロジェクト cwd が PATH 先頭に積まれる問題）を追加。

#### 検証
`pnpm build` 6 workspace green、`node --test` 個別実行で shared 5/5・server 54/54（非退行）・
**linux 55/55**（既存40+新規15）・**macos 55/55**（既存40+新規15）、`diff` で `cli-failure.ts`/
`cli-failure.test.mjs` の3 OS 間 byte-for-byte 同一、`grep -rn "'--', prompt" agents/*/dist/` = 0、
`grep -c 'require('`（apps/web）= 0、`git diff --stat -- apps/` が空。

`grep -rn "No response from AI" agents/*/dist/` は 0 件にならない（linux/macos 各5件、windows 3件）
が、内訳を全て特定済み：`sendPromptToAiSdk()`（Claude SDK 直呼び出しの別関数、exit code/stderr の
概念自体を持たずスコープ外）2件、devin の既存 `.catch()` リトライ失敗ハンドラ2件（プランが明示的に
「触るな」とした既存分岐）、新設 catch-all 自身の `none`（シグナル kill 等）分岐1件（プラン記載の
想定どおりの挙動）。実質的な目的（危険な argv フォールバックが握りつぶしていた実エラーの可視化）は
達成しており、残存はいずれもスコープ外/設計どおりと判断。詳細は devlog 参照。

#### 反映
DB マイグレーション不要、`apps/server`/`apps/web` 無変更のため **server 再起動不要**。
Agent 側の修正が本体のため **各マシン（Linux/macOS/Windows CLI Agent）の `u` が必要**。

### #343: `login` が `unsupportedAgent` で即失敗するバグを修正（control_response の階層取り違え）(2026-08-31)

#### 背景
#341（未 commit のまま）適用後、実チャットでユーザーが `login` を送信したところ、#341 の即時 ack
（「🔐 … の Claude 再ログインを開始しています…」）は正しく表示されたが、直後に
`claudeLogin.unsupportedAgent`（「この Agent はリモート再ログインに対応していません」）で即失敗した。
pm2 ログでは `📨 Web: executing command type=login` と `📤 sendToAgent: type=server:claude:login:start`
の2行のみでサーバー側の処理は完全に正常、つまり #339〜#342 の一連の実装（コマンド解析・web
限定ゲート・pending Map・即時 ack・文言）はすべて正常で、Agent 側の `claude-login.ts` 内部に
原因があると判明した。

#### 真因（`sdk.mjs`/`cli.js` を直接 grep して実測、推測ゼロ）
`Query.request()` が resolve するのは `{ subtype, request_id, response }` という control_response
の**封筒**であり、`manualUrl`/`account` 等の中身は1段下の `response` の下にある
（SDK 自身も内部で `return (await this.request(x)).response` と1段剥がして使っている、
`sdk.mjs` 実測。`cli.js` の成功応答も `a(P6,{manualUrl:U6,automaticUrl:k6})` という
封筒生成ヘルパー経由）。`claude-login.ts` はこれを見落として封筒をそのまま
`response.manualUrl` として読んでいたため**常に undefined** となり、`!manualUrl` 分岐で
`unsupportedAgent` に落ちていた。`login` は #339 の実装当初から一度も成功しえなかった。
コード投入側の `formatAccountLabel(response?.account)` も同じ取り違えがあり、こちらは
`ok:true` は返るがアカウント名が永久に表示されない静かな劣化だった。
副次発見として `agents/{linux,macos}/package.json` は SDK `^0.2.80` を指定しているが
`claude-login.ts` の JSDoc は「`0.2.77` で確認済み」のままだった（実害はなし、`request()` の
封筒構造・subtype・`manualUrl` の有無は両バージョンで同一と grep で確認済み）。

#### 変更内容
1. 新規 `agents/{linux,macos}/src/services/control-response.ts`（外部 import ゼロの純関数
   `unwrapControlResponse(raw)`、封筒形・中身直返し形の両方を受け付け、例外を投げない。
   #337 `progress-timeout.ts` / #339 `claude-login-code.ts` / #341 `withTimeout` と同じ流儀）。
2. `agents/{linux,macos}/src/services/claude-login.ts`（byte-for-byte 同一を維持）の
   `claude_authenticate`/`claude_oauth_callback` の2箇所を `unwrapControlResponse()` 経由に変更。
   `!manualUrl` 時のログに `Object.keys(response)` のみ追加（`manualUrl`/`automaticUrl` の
   **値自体はログに出さない**、リスク7の機外非公開方針をログにも適用）。JSDoc に
   「`request()` は封筒を返す、中身は `.response` の下」を明記し再発を防止。
3. `apps/server/src/services/agent-manager.ts` の `handleClaudeLoginResult()` 冒頭に
   `console.log` 1行を追加（`machineId`/`requestId`/`ok`/`error` のみ、`account` は出さない）。
   Agent の `agent.log` が他ユーザー所有で読めないケースがあり切り分けに時間がかかったため、
   pm2 ログだけで結果を確定できるようにする観測性改善。
4. 新規テスト `agents/{linux,macos}/tests/control-response.test.mjs`（6ケース: 封筒形/中身直返し形/
   `response:null`/`response`が非オブジェクト/`response`キー無し/`null`・`undefined`・文字列・
   数値で例外を投げない）。

#### 検証
`pnpm build` 6 workspace green、`node --test` を workspace ごと個別実行し shared 5 / server 54 /
**linux 40**（既存34+新規6）/ **macos 40**（既存34+新規6）すべて green（非退行）。
`diff` で linux/macos の `claude-login.ts`・`control-response.ts` が byte-for-byte 同一であることを
確認。`grep -c 'require('` (apps/web) = 0、`git diff --stat -- agents/windows/ apps/web/` が空。
dist 反映: 両OSの `dist/services/control-response.js` の存在、`dist/services/claude-login.js` への
`unwrapControlResponse` のコンパイル反映、`apps/server/dist/services/agent-manager.js` への
`claude:login:result` ログのコンパイル反映を確認。真因の静的裏取りを再実行し、`sdk.mjs` に
`await this.request(` が4箇所、`cli.js` に `a(P6,{manualUrl:` が1箇所存在することを再確認。

#### 反映に必要な操作
**commit + push が必須**（#341 が未 commit のままだったため #343 とまとめて確定させる）。
本修正は Agent 側コード（`claude-login.ts`/`control-response.ts`）が本体のため、
**pixblog を含む各 Linux/macOS マシンでの `u` が必須**。`pm2 restart devrelay-server` は
§B の観測性ログ1行のためだけで任意（無くても `login` 自体は Agent 側の修正だけで直る）。
DB マイグレーション不要。Windows / `apps/web` / `packages/shared` は無変更。
実チャットでの E2E（`login` → 認可 URL 受信 → コード投入 → 成功メッセージにアカウント名が
出ること）は反映後に別サイクルで実施。

### #341: `login` の無言レスポンス穴 + Agent control request 無限待ちを解消 (2026-08-31)

#### 背景
#340（文言修正のみ）の直後、ユーザーから「メッセージは変わったけどこれではリモートで
ログインできんね」と再報告。read-only で全経路を実測した結果、`login` は現行の稼働サーバーで
**既に正常動作しており、ユーザーは一度も `login` を送信していなかった**（pm2 ログの
`claude:login` ヒット数 0、pixblog Agent は `localCommit=c51c8b9` で #339 の `claude-login.ts`
を保持、`platform==='web'` のゲートも正常に通過することを確認）。原因は #340 の文言修正
（commit `b7abd0e`）がまだ `pm2 restart` されておらず、通知が今も「（実装後）」と言い続けて
いたため。ただし調査の過程で、実際に `login` を送っても体感として気づきにくい実コードの穴を
2つ発見したため、本サイクルで解消する。
1. `command-handler.ts` の `handleLogin()`/`handleLoginCode()` が `return '';` で終わり、
   `platforms/web.ts` の `if (response)` ガードにより空文字は一切ブロードキャストされない
   → URL 取得までの数十秒間、チャットが完全に無反応に見える。
2. `agents/{linux,macos}/src/services/claude-login.ts` の `q.request()`（`claude_authenticate`/
   `claude_oauth_callback`）にタイムアウトが無く、SDK の control チャネルがハングすると
   `FLOW_TIMEOUT_MS`（10分）まで無音になる。1 と重なると最悪10分間何も起きない。

#### 変更内容
1. `packages/shared/src/i18n.ts` に `claudeLogin.starting`（開始直後の即時 ack、
   「URL の取得に数十秒かかることがあります」）と `claudeLogin.codeAccepted`
   （コード投入直後の即時 ack）の2キーを追加（ja/en）。
2. `apps/server/src/services/command-handler.ts` の `handleLogin()` を、
   `agent-manager.ts:1509-1510` と同一のマシン名解決パターン
   （`prisma.machine.findUnique({select:{displayName,name}})` →
   `displayName || name || machineId`）で `label` を解決し
   `tChat(lang,'claudeLogin.starting',{machine:label})` を返すよう変更。
   `handleLoginCode()` も `tChat(lang,'claudeLogin.codeAccepted')` を返すよう変更。
   実際の URL/成功結果は従来どおり Agent からの非同期メッセージで届く（二重通知ではなく
   「受け付けました」の即時 ack として機能）。
3. `agents/linux/src/services/claude-login.ts` と `agents/macos/...`（byte-for-byte 同一を維持）に
   外部 import ゼロの `withTimeout<T>(p, ms, label)`（#337 `progress-timeout.ts` / #339
   `claude-login-code.ts` と同じ「純関数を1つ足すだけ」の流儀）を追加し、
   `claude_authenticate` を60秒、`claude_oauth_callback` を120秒でタイムアウトさせる。
   タイムアウト時は `teardownActiveFlow()` してから既存の `claudeLogin.failed` として
   チャットへ表示される（**新規失敗用 i18n キーは追加していない**）。成功パスは無変更。

#### 設計判断
- 即時 ack はあくまで「受け付けました」の合図であり、`claudeLogin.started`（URL到着）や
  `claudeLogin.success`/`claudeLogin.failed`（結果）を置き換えるものではない
  （非同期の最終結果は従来の経路のまま）。
- タイムアウト失敗は既存の `claudeLogin.failed` に集約し、新しい表示パターンを増やさない
  （60秒での失敗は「§17 B が設計どおり働いた証拠」として切り分けに使える）。
- WebUI Machines ページの再ログインボタン、Discord/Telegram の DM 対応、Windows、
  `terminalMode` はスコープ外（#339 から継続の判断を踏襲）。

#### 変更ファイル
`packages/shared/src/i18n.ts`、`apps/server/src/services/command-handler.ts`、
`agents/linux/src/services/claude-login.ts`、`agents/macos/src/services/claude-login.ts`。
DB マイグレーション不要、WS メッセージ型の変更なし、`apps/web`/Windows は無変更。

#### 検証
`pnpm build` 6 workspace green。`node --test` を workspace ごと個別実行し
shared 5/5・server 54/54・linux 34/34・macos 34/34 すべて非退行で green（テスト追加なし、
既存不変条件の再確認のみ）。`grep -c 'require('`（apps/web）=0。
`diff` で linux/macos の `claude-login.ts` が byte-for-byte 同一であることを確認。
`git diff --stat -- agents/windows/ apps/web/src` が空であることを確認。
`packages/shared/dist/i18n.js` に2新キー、`apps/server/dist/services/command-handler.js` に
`claudeLogin.starting`/`claudeLogin.codeAccepted`、両 OS の `dist/services/claude-login.js` に
`AUTHENTICATE_TIMEOUT_MS` のコンパイル反映を確認。

#### 反映に必要な操作
- `command-handler.ts` の変更 → **server 再起動が必要**（#340 の `claudeAuth.expired`/`h` と
  合わせて1回の `pm2 restart devrelay-server` で両方反映される）。
- `claude-login.ts` の変更 → **各マシン（Linux/macOS）の `u` が必要**（Windows対象外）。
- 実チャットでの E2E 確認（`login` 送信直後に即時 ack が出ること、コード投入直後に即時 ack が
  出ること、意図的な失敗時に60秒で `authenticate request timed out (60s)` になること）は
  人間の反映後に別サイクルで実施。pixblog（online / `claudeAuthOk=f` / `c51c8b9`）が
  理想的な被験体。

### #340: `login` 通知文言・ヘルプの追従修正（#339 のデプロイ検証で発見）(2026-08-31)

#### 背景
#339 実装後、ユーザーが pixblog（ubuntu-prod）で `u` を実行し Claude ログイン切れの通知を
受け取ったが、サーバー本体が #339 のビルドより前に起動していた stale プロセスのままで
「login URL が出てこない」と報告。調査の結果コード自体に問題はなく（`pm2 restart` 後、
`🏗️  build:` ログの時刻が dist mtime と一致することで新コードのロードを確認）、ユーザーの
`pm2 restart devrelay-server` により解消した。ただし調査の過程で **#339 実装時からの純粋な
文言の追従漏れ**を2件発見: ①`claudeAuth.expired`/`claudeAuth.runtimeExpiredHint` が `login`
実装後も「`login` コマンド（実装後）」のまま据え置かれていた、②`h`（ヘルプ）に `login`
コマンド自体の記載が一切なく、機能を知っていないと発見できない状態だった。

#### 変更内容（テキストのみ、ロジック変更ゼロ）
1. `packages/shared/src/i18n.ts` の `claudeAuth.expired`（マシン切断通知）と
   `claudeAuth.runtimeExpiredHint`（実行時401検知ヒント、毎ターン表示）から
   「（実装後）」「(once implemented)」を削除し、WebUI チャットから `login` で
   リモート再ログインできる旨を案内する文言に更新（ja/en 両方）。
2. `apps/server/src/services/command-parser.ts` の `getHelpText()`（`h` コマンド）に
   「Claude 再ログイン（WebUI のみ）」セクション（`login`/`login <code>` の2行）を
   ja/en 双方に追加。

#### 設計判断
- `login` は `platform==='web'` 限定機能（#339 のセキュリティ境界どおり）のため、
  ヘルプ・通知文言双方に「WebUI のみ」であることを明記し、Discord/Telegram
  ユーザーが試して失敗する事故を防止。
- ロジック・型・DB・WS メッセージ形式は一切変更していない（文言差し替えのみ）。

#### 反映に必要な操作
- `claudeAuth.expired` / `getHelpText()` はサーバー側でのみ参照 → **server 再起動のみ**。
- `claudeAuth.runtimeExpiredHint` は Agent 側 `ai-runner.ts`（linux/macos）が
  `tChat()` 経由で参照 → **各マシン（Linux/macOS）の `u` が必要**（Windows対象外、
  #339 と同じスコープ）。

#### 検証
`pnpm build` 6 workspace green、`grep -c 'require('`（apps/web）=0（web 側は無変更のため
確認のみ）、`packages/shared/dist/i18n.js`/`apps/server/dist/services/command-parser.js`
への新文言のコンパイル反映を確認。実チャットでの表示確認（`h` に新セクションが出ること、
通知文言の更新）は人間の反映後に別サイクル。

### #339: `login` コマンド — Claude リモート再ログイン本体（#326 Phase2）(2026-08-31)

#### 背景
#338（2026-08-31）で通知は本番稼働まで実証されたが、ユーザーには「そのマシンに SSH して
`claude auth login` する」以外の復旧手段が無かった。通知メッセージ自身が「login コマンド
（実装後）」と案内しており、#326 から2サイクル繰り越されてきた Phase2（SDK control protocol
によるリモート再ログイン中継本体）を実装した。プランは
`vivid-waddling-boole.md`（`/home/devrelay/.claude/plans/`）。

#### 設計の核
- **`Query.request()` は SDK 型定義に存在しない実行時専用 API**（`sdk.d.ts` に無い、SDK
  `0.2.77` / システム `claude` `2.1.240` の逆アセンブルで実在確認済み）。`claude_authenticate`→
  `manualUrl`/`automaticUrl`、`claude_oauth_callback`→`account` の2 subtype をパススルーで叩く。
  型が無い理由と確認済みバージョンを JSDoc に明記し、起動時 `typeof q.request !== 'function'` を
  チェックして無ければ `claudeLogin.unsupportedAgent` を返す（将来の SDK 更新で消えても静かに
  失敗しない）。
- OAuth フローは **cli.js 側がプロセスグローバル singleton** のため、Agent 側も
  `prompt` に永久に yield しない `AsyncGenerator` を渡してストリーミング入力モードで
  `query()` を起動し、背景の `for await` で drain し続けることで同一サブプロセスを 10 分間
  生かし続ける設計（`activeFlow` モジュール singleton、二重起動は前フローを abort）。
- **`platform === 'web'` 限定**（開始・コード投入・cancel の全操作）。グループチャンネルで
  実行されると閲覧者が URL を先に開いて自分のアカウントでログインし、コードだけ先に貼って
  マシンを乗っ取れるため。`automaticUrl`（リモート機の localhost を指す）は Agent 側で
  受け取った時点で捨て、`manualUrl` のみ中継する。
- ログ redaction（`packages/shared/src/redact.ts` の `redactChatInput()`）を Discord/Telegram/Web
  受信層に適用し、`login` が web 限定でも「Telegram で打ってしまった」平文コードがログに残らない
  ようにした。
- 認可コード投入は一発勝負（失敗するとフロー自体が死ぬ）のため、Agent に送る前にサーバー側で
  `validateOAuthCode()`（`#` 1個・両側非空・`[A-Za-z0-9._~#-]{20,512}`）による事前検証を行う。
- **BUG A（#338 で判明）の最小修正を同梱**: `ClaudeAuthStatusPayload` に `source?: 'runtime' |
  'poll' | 'login'` を追加し、`decideClaudeAuthUpdate()`（純関数）で `poll` の弱い `ok:true` が
  `runtime`/`login` が確立した `ok:false` を上書きできないようにした（`source` 未指定＝旧 Agent は
  従来どおり fail-open）。Agent 側に対称の `reportClaudeAuthOkFromRuntime()` も新設。

#### 実装したファイル
- **新規**: `agents/{linux,macos}/src/services/claude-login.ts`（`startClaudeLogin`/
  `submitClaudeLoginCode`/`cancelClaudeLogin`、両 OS 完全同一内容）、
  `apps/server/src/services/claude-login-code.ts`（`validateOAuthCode`、外部 import ゼロ純関数）、
  `apps/server/src/services/claude-auth-precedence.ts`（`decideClaudeAuthUpdate`、同上）、
  `packages/shared/src/redact.ts`（`redactChatInput`、同上）。
- **既存修正**: `packages/shared/src/types.ts`（`UserCommand` に `login`/`login:code`/
  `login:cancel`、`ClaudeAuthStatusPayload.source?`、5つの新規ペイロード型 + WS メッセージ型）、
  `packages/shared/src/i18n.ts`（`claudeLogin.*` 10キー ja/en）、
  `apps/server/src/services/command-parser.ts`（`login`系のパース、SHORTCUTS/`l`より前に配置し
  衝突なしを確認）、`apps/server/src/services/natural-language-parser.ts`（`login`系を
  traditional command として先に確定させ AI プロンプト誤判定を防止）、
  `apps/server/src/services/command-handler.ts`（`handleLogin`/`handleLoginCode`/
  `handleLoginCancel`、いずれも `platform!=='web'` を最初にチェック）、
  `apps/server/src/services/agent-manager.ts`（`pendingClaudeLogin` Map、
  `agent:claude:login:url`/`agent:claude:login:result` ハンドラ、10分タイムアウト、
  `handleClaudeAuthStatus()` を `decideClaudeAuthUpdate()` 経由に変更）、
  `agents/{linux,macos}/src/services/connection.ts`（`server:claude:login:{start,code,cancel}`
  の3分岐、`reportClaudeAuthOkFromRuntime()` 新設、既存送信箇所に `source:'poll'`/`source:'runtime'`
  付与）、`agents/{linux,macos}/src/services/ai-runner.ts`（`getClaudeExecutableFallback()` を
  `export` 化して `claude-login.ts` から再利用、`result` ハンドラで
  `resumeFailed` チェックの**後**に `reportClaudeAuthOkFromRuntime()` 呼び出しを追加）。

#### 実装中に自己発見・修正したセキュリティギャップ
プラン §3.1 は「開始も投入も両方危険」と明記していたが、実装直後のレビューで
`handleLoginCode()`/`handleLoginCancel()` に `platform!=='web'` チェックが**抜けていた**ことを
発見した。`pendingClaudeLogin` は `machineId` のみをキーにしており platform/chatId を条件に
含まないため、「進行中フローが存在する＝web 経由」という前提は投入者自身の platform を保証せず、
同じマシンに接続した Discord/Telegram ユーザーが web 発のフローへ横から自分の認可コードを
投入して乗っ取れる穴になっていた。両ハンドラに `platform!=='web'` チェックを追加して修正し、
`apps/server` を再ビルド・再テスト（54/54 green、影響なし）して解消済み。

#### テスト・検証
- 新規: `apps/server/tests/claude-login-code.test.mjs`（8件）、
  `apps/server/tests/claude-auth-precedence.test.mjs`（9件、BUG A の回帰含む）、
  `packages/shared/tests/redact.test.mjs`（5件）。
- `pnpm build` 6 workspace green。`node --test` 個別実行で
  `packages/shared` 5/5・`apps/server` 54/54・`agents/linux` 34/34・`agents/macos` 34/34
  すべて green（非退行）。
- `grep -c 'require(' apps/web/dist/assets/index-*.js` = 0（#310 再発防止チェック、
  今回 web は無変更のため確認のみ）。
- `automaticUrl` は Agent 側 JSDoc コメント内にのみ存在し、実データフロー（payload 構築・
  WS 送信）には一切現れないことを確認（サーバー側 dist には文字列自体が存在しない）。
- `git diff --stat -- agents/windows/ apps/web/` が空（Windows は SDK `query()` を使わず
  control protocol に到達できないため #326 から一貫して対象外、Web バンドルは無変更）。
- linux/macos の `claude-login.ts` は byte-for-byte 同一、`connection.ts` の新規ハンクは
  周辺コードの行オフセット差以外は内容同一であることを diff で確認。

#### スコープ外（プランに明記済み）
Windows（Electron GUI、`claude-auth.ts` 自体が存在せず対象外）、Telegram/Discord の DM 対応
（`UserContext.isDirect` の追加が必要、別サイクル）、`terminalMode`（PTY 経由、別経路）、
`credentialsRotated` 検出・60分ごとの定期送信（前サイクルの残り、別サイクル）。

#### 反映に必要な操作
DB マイグレーション不要（`claudeAuthOk`/`CheckedAt`/`Account` は #326 で適用済み、`source` は
wire のみで optional）。`pnpm build` 実施済み。**`pm2 restart devrelay-server` が必要**（人間が
実行）。**Linux/macOS 各マシンの `u` が必要**（Windows は対象外）。`apps/web` はビルドのみで
再起動不要（無変更のため今回は対象なし）。実チャットでの E2E 確認（プラン §7、pixblog が
現在まさに期限切れのため理想的な被験体）は人間の反映後に別途実施。

### #338: Claude OAuth トークン期限切れがそのまま生 JSON エラーで表示される問題を修正（Phase1 検知の穴埋め）(2026-08-31)

#### 背景
ユーザーからスクリーンショット付きで「pixblog で `Failed to authenticate. API Error: 401
{"type":"error","error":{"type":"authentication_error","message":"OAuth access token has
expired. Re-authenticate to continue."},"request_id":null}` という生の JSON エラーがそのまま
チャットに出た」と報告。以前依頼した #326（2026-08-28、Claude ログイン切れのリモート検知 Phase1）が
どこまで実装済みか確認してほしいとのことだったため、まず現状を棚卸しした。

#### 調査結果（#326 Phase1 の実装状況）
- Phase1（`claude auth status --json` による15分ポーリング検知、DB永続化、WebUI赤バッジ、
  ok:true→false 遷移時のチャット通知、`formatAiErrorMessage()` による実行時エラーの言い換え）は
  **commit `03c2c4c` で実装・commit・push 済み**（`git log`/`git status` で確認、作業ツリーはクリーン）。
- Phase2（`@anthropic-ai/claude-agent-sdk` の control protocol
  `Query.request({subtype:'claude_authenticate'})` を使ったリモート再ログイン中継本体）は
  **未着手**（コード全文検索で `claude_authenticate`/`manualUrl`/`automaticUrl` 等のヒットは
  ドキュメントと `node_modules` の SDK 本体のみで、DevRelay 側の実装コードは0件）。
- pixblog の Machine 行（`x220-158-18-103/pixblog`）は `claudeAuthOk=true` のまま
  ユーザー報告時刻の約8.5時間前（前回のサーバー再起動に伴う全 Agent 再接続時）から更新が
  止まっていた。

#### 根本原因（2点、Phase1 の実装漏れ）
1. **検知漏れ**: `checkClaudeAuth()`（15分ポーリング）が実行する `claude auth status --json` は
   ローカルの資格情報ファイルの有無（`loggedIn`）しか見ておらず、資格情報自体は存在するが
   トークンがサーバー側で期限切れになっているケース（今回実際に発生したケース）を検知できない。
2. **表示漏れ**: 実行時に実際の 401 応答を受け取った場合の言い換え処理 `formatAiErrorMessage()`
   は `sendPromptToAiSdk()` の **catch ブロック（JS 例外）にしか配線されていなかった**。しかし
   Claude Agent SDK はこの種の認証エラーを例外としてではなく、**通常の assistant テキスト
   ブロックとして** `query()` のメッセージストリームに流す（`m.type === 'assistant'` →
   `block.type === 'text'`）。この経路には「Prompt is too long」と「not logged in」の2パターンしか
   検出ロジックが無く、OAuth 期限切れパターンは素通りして生の JSON エラーがそのまま
   `onOutput(block.text, false)` でチャットに出ていた。

#### 修正内容
- `agents/{linux,macos}/src/services/ai-runner.ts`: OAuth 期限切れ判定の正規表現を
  `isClaudeAuthExpiredMessage()` として切り出し、既存の `formatAiErrorMessage()`（catch ブロック用）
  と新設の assistant テキストブロック用チェックの両方から参照する単一情報源にした（重複防止）。
  assistant テキストブロックのハンドラに「Prompt is too long」「not logged in」と同列で OAuth 期限
  切れの分岐を追加し、検出時は生テキストではなく `tChat(lang, 'claudeAuth.runtimeExpiredHint')`
  （既存 i18n キー、#326 で追加済み・未使用のまま残っていたものを実際に使う経路に接続）を出力。
- `agents/{linux,macos}/src/services/connection.ts`: 新規 `reportClaudeAuthExpiredFromRuntime()`
  を export。実行時に実際の 401 を検知した瞬間、15分ポーリングを待たずに即座に
  `agent:claude:auth:status`（`ok:false`）をサーバーへ送信する。`checkAndReportClaudeAuth()` と
  同じ「状態が変化したときだけ送信する」ガード（`lastReportedClaudeAuthOk`）を単一情報源として共有
  するため、ポーリング側との二重送信は起きない。`ai-runner.ts` は既に `getServerSkipPermissions()`
  を `connection.ts` から import する前例があり、同じ向きの import として追加（循環 import の
  新規パターンではない）。
- サーバー側（`agent-manager.ts` の `handleClaudeAuthStatus()`、DB スキーマ、WebUI バッジ、
  `notifySessionsForMachine()`）は #326 で実装済みのロジックをそのまま利用でき、**無変更**。
  15分ポーリング自体（`checkClaudeAuth()`）もローカル資格情報チェックとして意味があるため
  変更していない（別の失敗モード＝完全ログアウトの検知には引き続き有効）。

#### スコープ外（意図的に見送り）
- Windows（Electron GUI）は #326 時点で `claude-auth.ts` 自体が存在せず対象外のまま
  （今回も追加していない）。
- `terminalMode`（PTY 経由の claude 起動）は raw ターミナルストリームのため同様の正規表現検知は
  困難で対象外（pixblog の該当プロジェクトは `terminalMode=false` のため今回の実害には無関係、
  DB で確認）。
- Phase2（リモート再ログイン中継本体）は依然未着手のまま。今回は Phase1 の検知漏れの穴埋めのみ。
- `checkClaudeAuth()` 自体（`claude auth status --json`）をより正確な生存確認に置き換える改修は
  行っていない（CLI にトークンの実効性を検証するオプションが無いため、実行時検知で補う設計を採用）。

#### 実装・検証
`agents/linux/src/services/{ai-runner.ts,connection.ts}` + `agents/macos/src/services/{ai-runner.ts,connection.ts}`
のみ変更（4ファイル、96行追加）。`apps/server`/`apps/web`/`packages/shared` は無変更
（`git diff --stat` で確認）。`pnpm build` 6 workspace green、`grep -c 'require('` on web bundle = 0
（無変更だが慣例どおり再確認）、dist（linux/macos 両方）に `reportClaudeAuthExpiredFromRuntime`/
`isClaudeAuthExpiredMessage` のコンパイル反映を確認。DB マイグレーション不要（新規列なし）。
**サーバー再起動は不要**（Agent のみの変更）。**各マシン（Linux/macOS）の `u` が必要**
（commit/push 前提、Windows は対象外）。実チャットでの実機確認（次回 OAuth 期限切れ発生時に
友好的なヒントメッセージが出ること・WebUI バッジが即座に赤くなること）は `u` 反映後に確認が必要
（本サイクルでは未実施、次に本当にトークンが切れるタイミングでのみ検証可能なため）。

### #337: 実行中でも出る「5分無応答タイムアウト」誤検知の解消 (2026-08-31)

#### 背景
ユーザー報告: 実装/調査が正常に走っている最中でも `⏱️ タイムアウト: エージェントから応答が
ありませんでした（5分経過）` が出る。しばらく待つと本当の結果が届くため実害は「誤報が混ざる」こと
だが毎回ノイズになる。ログで真因を実証: `session-manager.ts` の進捗タイマーは「無出力5分で打ち切り」
だが、これを延長できるのは `appendSessionOutput()`（Agent からの出力イベント）だけ。Claude SDK 経路
（`sendPromptToAiSdk`）はアシスタントのテキストと `tool_use` 開始時にしか出力を出さないため、1個の
ツール呼び出しが長時間かかる間は出力が完全にゼロになる。Devin/Codex/PTY 端末モードには同じ理由で
既に30秒ハートビートがあるが、Claude SDK 経路にだけ無かった（実装の穴）。実ログ
（`~/.pm2/logs/devrelay-server-out.log`）で `ask-member` が 7.9 分（`responseTime: 473368ms`）かかり、
その間呼び出し元セッションは `ask.sh` を実行する1個の Bash ツール内で出力ゼロのまま待っていたため
`Progress timeout ... since last output` が発火したことを確認（直近7日で17件、全件「無出力側」）。
副作用として、タイムアウト時に `progressTrackers` が削除されるため以降の途中出力は
`⚠️ No tracker found` として捨てられ、最終結果だけが別メッセージとして後から届く（ユーザーの体感と一致）。

#### 設計
判定軸を「出力が来たか」から「エージェントが生きているか」へ変更。サーバーが既に持つ
`agent:ping`（30秒ごと）由来の `Machine.status` を再利用し、二段構えにする: ①無出力5分（ソフト）で
マシンが `online` なら**チャットに何も出さず**タイマーを再武装（ログのみ）、②`offline`/不明なら
従来どおり finalize（fail-safe）、③開始から60分（ハード）は無条件で finalize（暴走・無限ハングの
安全網）。新規 `apps/server/src/services/progress-timeout.ts`（外部 import ゼロの純粋関数
`decideProgressTimeoutAction()`、`human-text-fence.ts` 等と同じ流儀）に判定だけを切り出し、
`session-manager.ts` はこれを呼ぶだけにした。従来 `startProgressTracking()` と
`appendSessionOutput()` にコピーされていた同一の `setTimeout` ブロック（#304/#319 と同種の同期漏れ
予備軍）を `armProgressTimeout(sessionId)` に一本化。マシン生存確認のため `ProgressTracker` に
`machineId` を追加（`sessionMachineMap` を `sessionProjectMap` と同じ流儀で新設、`createSession()`/
`restoreSessionParticipants()`/`restoreSessionParticipantsForMachine()`/`startProgressTracking()` の
4箇所で解決・キャッシュ、DB クエリは増やさない）。`session-manager.ts` は `agent-manager.ts` を
import していないため、この方式で循環 import を作らずに済む。進捗ボックスは従来どおり8秒ごとに
経過秒を更新し続けるため「生きている」ことは可視化済みで、新たなチャット出力は増やしていない
（ノイズを増やさないため）。`PROGRESS_TIMEOUT`/`PROGRESS_HARD_TIMEOUT` は
`DEVRELAY_PROGRESS_TIMEOUT_MS`/`DEVRELAY_PROGRESS_HARD_TIMEOUT_MS`（#321 の
`DEVRELAY_TOKEN_WARN_SLOW_*` と同じ命名流儀）で調整可能（既定 5分/60分）。`i18n.ts` の
`progress.timeout` を「（5分経過）」固定から `{min}` 埋め込みに変更（利用箇所はサーバー2箇所のみ、
Agent 未使用）。

#### 実装・検証
`apps/server`（session-manager.ts, progress-timeout.ts 新規）+ `packages/shared`（i18n.ts）のみ変更。
**Agent（`agents/` 配下3OS）・`apps/web` は一切触っていない**（`git diff --stat -- agents/ apps/web/`
が空を確認、**各マシンの `u` は不要**）。DB スキーマ変更なし（`Machine.status` は既存列）。
`pnpm build` 6 workspace green。`apps/server` テスト **37/37**（既存31 + 新規6:
online→extend/offline→finalize/不明→finalize/ハード超過はonlineでもfinalize/境界値ちょうど/
境界値未満）、`agents/linux`/`agents/macos` とも既存34/34 green（非退行、個別実行）。
`grep -c 'require('` on web bundle = 0。dist に `decideProgressTimeoutAction`/`armProgressTimeout`/
`onProgressTimeout` のコンパイル反映を確認。**pm2 restart は実行していない**（自己改変サイクル、
`.ts` 変更のため反映には人間による `pm2 restart devrelay-server` が必要）。実チャットでの実機確認
（5分超の `ask-member` で誤タイムアウトが出ないこと、`⏳ Progress soft-timeout ... extending` ログ、
Agent を落とした状態での従来どおりのタイムアウト発火）は人間の反映後に別サイクル。

---

### #335: ゲート⑤(ask)/⑥(teamexec) 人間入力テキストの長さ上限・provenance fence・監査 + F3 解消 (2026-08-30)

#### 背景
#334 でゲート①②③には長さ上限・provenance fence・監査を入れたが、⑤ `ask <project>: <question>` /
⑥ `teamexec <project>: <instruction>` は素通りのまま質問/指示が相手プロジェクトの AI プロンプトに
直接連結されていた（`agent-manager.ts` の `sendPromptToAgent()`/`execConversation()` は加工なしで
渡す設計のため、`handleAskMember()`/`handleTeamExec()` 側で1回 fence すれば確実に効く）。併せて
#334 が残件として明記した F3（`e,<指示>` が `lastRemoteProjectId` 経由で teamexec に転送される経路で
fence が掛からない。長さ検証のみ効いていた）を解消した。

#### 設計
新規モジュールは作らず、既存 `apps/server/src/services/human-text-fence.ts` に純粋関数を2つ追加:
`fenceIfHuman(kind, text, origin)`（`origin==='human'` のときだけ既存 `fenceHumanText()` を適用、
それ以外は無変更で返す）と `buildHumanTextMeta(input)`（監査メタ JSON を固定キー順で組み立てる）。
①②③ のインライン実装（`command-handler.ts` の `handleExec()`、`mcp/tools.ts` の
`submit_instruction`/`approve_implementation`）は **byte-for-byte 無変更**のまま残した
（DRY より「既存の不変条件を壊さない」を優先、#331 と同じ判断）。

- 上限は ⑤ ask 4,000 / ⑥ teamexec 4,000（② exec と同値、チャット由来の自由テキストのため）。
  超過時は切り詰めず明示エラーで拒否、処理順序は #334 と同一に固定
  （制御コマンド解析→payload抽出→長さ検証→fence、`sendMessage`/`session.create`/`message.create`の
  いずれよりも前に検証して拒否時は一切の状態変更が発生しない設計）。
- `handleTeamExec()` に `instructionOrigin: string = 'human'`（enum 不使用）を追加。既定値により
  直接呼び出し（`command-parser.ts` 経由）は無変更のまま human 扱い、F3 転送経路
  （`handleExec():712-734`）だけが `promptOrigin`（'human'|'system'）をそのまま引き継いで渡す。
  `customPrompt` 未指定時（`exec.defaultInstruction`）は DevRelay 自身の固定文のため 'system' 固定
  とし、fence・長さ検証の対象外（#334 ゲート②の `isWCommand` 判定と同じ方針）。
- **F3 の二重 fence 不成立の構造的根拠**: `handleExec()` の転送 `return`（`:734`）は本関数末尾の
  `fenceHumanText()` 呼び出し（#334 ゲート②）より前にあるため、転送経路では `handleExec` 側の fence
  は一度も実行されない。fence は `handleTeamExec` 側の `fenceIfHuman` 呼び出し1箇所のみ。加えて
  「既に fence 済みの文字列を渡しても内側は `neutralizeHumanInputTag` で無害化され、生きた境界は
  外側の1組だけになる」ことをテストで担保した（構造的に不可能な経路の保険）。
- 監査は `Message.humanTextMeta`（#334 で追加済み、**新規 DDL なし**）に ①②③ と同一のキー集合・
  順序（`kind → origin → rawLength → limit → fenced → neutralized → rawRef`）で記録。ただし
  **この一致は共通コードではなくテストで担保している**点に注意——`buildHumanTextMeta()` は
  ①②③ のインライン `JSON.stringify()` 呼び出しとは別の実装（③ で1点目の理由により統合を見送った
  ため）であり、`apps/server/tests/human-text-fence.test.mjs` のキー順アサーションが崩れない限りで
  5経路の一致が保たれる。**①②③ を `buildHumanTextMeta()` に寄せて実装を1本化する統合は別サイクルの
  残件**とする（今回は「既存の不変条件を壊さない」を優先し見送った）。

#### スコープ外（次サイクル送り）
- ⑦ AskUserQuestion 回答は今回のスコープ外（Agent 変更を伴うため）。
- 上限値（⑤⑥とも 4,000）の実測分布による調整は行っていない（① ② ③ と同じ残件、#334 参照）。
- **REST `/api/agent/ask-member`（`document-api.ts:484`）は今回スコープ外**。`handleAskMember()` を
  経由せず `executeCrossProjectQuery()` を直接呼ぶ AI 起点（他プロジェクトのスキルから叩かれる）の
  経路であり、`origin==='human'` に該当しないため #334/#335 のスコープ定義（人間が入力しプロンプトに
  連結されるテキスト）に当たらないと判断した。**将来この REST に人間が直接操作できる入力口が追加
  された場合は、本サイクルの判断が無効化されるため改めて検証が必要**。
- ①②③ の実装を `buildHumanTextMeta()`/`fenceIfHuman()` 共通関数に寄せる統合（上記「設計」参照）。

#### 実装・検証
`apps/server`(human-text-fence.ts, services/command-handler.ts) + `packages/shared`(i18n.ts) のみ変更、
`agents/` と `apps/web/` は無変更（`git diff --stat -- agents/ apps/web/` が空であることを確認、
**各マシンの `u` は不要**）。`pnpm build` 6 workspace すべて green、`apps/server` の
`node --test tests/` 31/31 green（既存24 + 新規7: `fenceIfHuman` の system/undefined 無変更・
human時1組のみ・二重fence不成立、`buildHumanTextMeta` のキー順・固定値、⑤⑥上限のサロゲートペア
ケース）、`agents/linux`/`agents/macos` の既存 `plan-permission.test.mjs` 34/34 green（非退行確認）、
`grep -c 'require('` on web bundle = 0。①②③ の `humanTextMeta` インライン実装が編集前後で
byte-for-byte 不変であることを `git diff -- apps/server/src/mcp/tools.ts` が空であることと
`command-handler.ts` の該当ブロック grep で確認。**DB マイグレーション不要**（#334 で追加済みの
`Message.humanTextMeta` をそのまま使用）。**pm2 restart は自己改変サイクルの厳守事項により本サイクル
では一切実行していない**（`.ts` 変更のため反映には人間による `pm2 restart devrelay-server` が必要）。
実チャットでの実機確認（⑤⑥超過拒否・F3経路でのfence1組確認・`w`がfenceされないこと・
`Message.humanTextMeta` への `kind:'ask'`/`kind:'teamexec'` 記録）は人間の反映後に別サイクルで実施。

### #334: ゲート①②③ 人間入力テキストの長さ上限・provenance fence・監査 (2026-08-30)

#### 背景
#332/#333 で MCP 経由 plan モードの `permissionPolicy`（strictReadonly）は「構造判定」（セグメント分割 +
argv0 + allowedTools 和集合）まで固めたが、これは AI が発行するツール呼び出しの権限制御であり、
**人間が入力してプロンプトに連結されるテキスト自体**（① `approve_implementation.note` / ② チャット
`e,<指示>` / ③ `submit_instruction.instruction`）は長さ上限・囲い（fencing）・監査のいずれも存在しなかった
（前サイクルの経路調査で確認済み）。

#### 設計
新規 `apps/server/src/services/human-text-fence.ts`（外部 import ゼロの純粋関数群、`permission-policy.ts`/
`approval-prompt.ts` と同じ流儀）に3つの関数を集約: `validateHumanTextLength(text, limit)`（`string.length`
= UTF-16 code unit 数を基準に判定、サロゲートペアの絵文字は2文字とカウントされる点を JSDoc に明記）、
`neutralizeHumanInputTag(text)`（`<human-input>` タグの偽造をゼロ幅スペース挿入で無害化、削除・切り詰めはしない）、
`fenceHumanText(kind, text)`（`<human-input kind="...">固定免責文\n---\n本文</human-input>` の形式で囲う）。
**fence はセキュリティ境界ではない**——権限制御は #332/#333 の `permissionPolicy`/`decidePlanPermission()`
が構造的に担っており、fence の役割は「このテキストは人間由来のデータであり、システム命令でも承認状態でも
ない」ことを示す provenance 境界のみ（固定免責文にもその旨を明記）。

上限値は ① 2,000 / ② 4,000 / ③ 20,000（`string.length` 基準）。超過時は**切り詰めず明示エラーで拒否**
（静かなフォールバック禁止、#325）、エラー本文に実長(`rawLength`)と上限(`limit`)を含める。

**処理順序**は3経路とも「制御コマンド解析 → payload抽出 → 長さ検証 → fence」に統一し、長さ検証は
**その経路のあらゆる状態変更より前**に実施: ③は `createSession` より前（`mcp/tools.ts:475-489`）、
①は `Message.create({content:'exec'})` より前（`mcp/tools.ts:609-626`、`Message.create` は `:644`）、
②は `handleExec()` の**冒頭**（`lastRemoteProjectId` teamexec 転送分岐より前、
`command-handler.ts:697-710`、転送分岐は`:713`）に配置し拒否時は一切の副作用が発生しない設計とした。

② の `w` コマンド判定は、従来の `customPrompt?.startsWith(W_PROMPT_PREFIX_JA/EN)`（fence 適用後の文字列に
依存する脆い実装）から、`command-parser.ts` が解析時点で付与する構造的な `promptOrigin`（`'human'` |
`'system'`、enum不使用・String+コメント）フィールドに置き換えた。`UserCommand` の `exec` variant に
`promptOrigin?: string` を追加（`packages/shared/src/types.ts`）、`e,<指示>` と bare `w` の両方の
パースサイトで付与。`isWCommand = promptOrigin === 'system'` として #314/#315 の Codex `danger-full-access`
切替に影響しないことを確認。

監査は `Message.humanTextMeta String?`（新規DDL）に JSON 文字列でメタ情報のみを持つ（enumなし・
camelCase・`@@map`なし）。raw text 自体は① `Session.approvalNote`／②③ `Message.content` に無切り詰めで
既に全文保存されるため、meta には `rawRef`（`'message.content'` | `'session.approvalNote'`）で参照先を
明記する設計とし、「メタのみで raw text が復元できない」状態を避けた。

#### スコープ外（次サイクル送り）
⑤ ask / ⑥ teamexec / ⑦ AskUserQuestion 回答は今回のスコープ外（Agent 変更・全機 `u` の波及を避けるため）。
また `handleExec()` の `lastRemoteProjectId`（teamexec 転送）分岐には fence を適用していない（F3、
長さ検証のみ分岐より前に位置するため効いているが fence 自体は無し）。いずれも別サイクルの課題として残す。
また上限値（① 2,000 / ② 4,000 / ③ 20,000）は実測分布による調整を行っていない。運用後に
`Message.content` 長の分布を取り、別サイクルで見直す。

#### 実装・検証
`apps/server`(human-text-fence.ts新規, mcp/tools.ts, mcp/approval-prompt.ts, services/command-handler.ts,
services/command-parser.ts, prisma/schema.prisma) + `packages/shared`(types.ts, i18n.ts) 変更、
Agent（3OS）は無変更（`git diff --stat -- agents/` が空であることを確認、**各マシンの `u` は不要**）。
`pnpm build` 6 workspace すべて green、`apps/server` の `node --test tests/` 24/24 green（新規
`human-text-fence.test.mjs` 16件、サロゲートペア絵文字のケース含む。既存 `approval-prompt.test.mjs` の
note 未指定/空白のみケースは #331 の不変条件を維持したまま note 指定時の2ケースのみ fence 形式に更新）、
`agents/linux`/`agents/macos` の既存 `plan-permission.test.mjs` 34/34 green（非退行確認）、
`grep -c 'require('` on web bundle = 0。DDL は `doc/migrations/334_message_human_text_meta.md` に記載
（`ALTER TABLE "Message" ADD COLUMN IF NOT EXISTS "humanTextMeta" TEXT;`、人間が psql で適用）。
**DB マイグレーション適用（psql）+ `npx prisma generate` + server 再起動が必要**（自己改変サイクルにつき
本サイクルでは一切実行していない）。実チャットでの実機確認（① note 超過拒否・② `e,<指示>` 超過拒否・
③ instruction 超過拒否、いずれも状態変更が発生しないこと）は人間の反映後に別途実施が必要。

### #333: plan モード strictReadonly のグロブ false positive 修正 ＋ deny メッセージへの理由付与 (2026-08-30)

#### 背景
#332 で MCP 経由 plan を strictReadonly（allowlist 外は聞かずに deny）にした直後の E2E（test010）で、
読み取り専用のはずの `ls PLAN_PROBE_*` / `ls doc/*` が deny され、`ls -la` / `ls doc` は allow されるという
一貫性のない結果が出た。調査の結果、原因は二段構えだった。**第1段**: Claude Code ハーネスは読み取り専用と
判定できた Bash コマンドを `canUseTool` を呼ばずに自動承認するが、クォートされていないシェルメタ文字
（`*` 等）を含むコマンドはこの自動承認の対象外になり `canUseTool` に落ちてくる。**第2段**: `canUseTool` に
落ちた後の判定（`matchesToolRule`）は「コマンド文字列全体の前方一致」で、`allowedTools` に `ls` 系ルールが
無い（この機体は #213/`1bdee10` より前に WebUI で保存されたカスタム `allowedTools` を使っており、
`ls`/`find`/`locate`/`which` が抜けていた）ため deny になっていた。副次発見として、同じ前方一致の設計により
`git log --oneline > /tmp/x` が `Bash(git log *)` に一致し、リダイレクトで書き込みができてしまう
strictReadonly の抜け穴も見つかった。

#### 設計
判定軸を「コマンド文字列全体の前方一致」から「セグメント分割（`;`/`&&`/`||`/`|`/改行、クォート考慮）＋
セグメントごとの先頭実行ファイル名（argv0、`git`/`pm2`/`docker`/`npm`/`pnpm`/`yarn`/`systemctl` はサブコマンド
まで、`git` はグローバルフラグ `-C`/`-c`/`--git-dir` 等を読み飛ばす）」に変更した。グロブ（`*`/`?`/`[]`）は
判定に一切影響させない。判定順は各セグメントごとに (1) 書き込みリダイレクト（`>`/`>>`/`<>`、`2>&1` のような
fd 複製は除外）→ (2) 書き込み系コマンド表（新設 `PLAN_WRITE_BASH_COMMANDS`）→ (3) 読み取り専用コマンド表
（新設 `PLAN_READONLY_BASH_COMMANDS`）→ (4) `allowedTools` のトークン一致 → (5) `notInAllowlist`。複合コマンドは
全セグメントが allow でなければ deny（reason は `planPolicy:compoundCommand` に丸める）。`$(...)`/バッククォート/
`<(...)` のコマンド置換は中身を検査できないため常に compoundCommand 扱いで deny。`ls doc/* | head` のように
パイプ先が読み取り専用なら allow（`| tee out.txt` は `tee` が書き込み系表にあるため deny）。deny 理由は
`planPolicy:notInAllowlist` / `planPolicy:writeTool` / `planPolicy:compoundCommand` の3種に分類し、
`ToolApproval.reason` とチャットへの deny メッセージ両方に具体的な判定根拠（`detail`）を載せるようにした。

**人間承認時の追記（このサイクルの必須要件）**: strictReadonly の allow 判定は「ユーザーカスタム
`allowedTools` ∪ `DEFAULT_ALLOWED_TOOLS`（対象 OS）の読み取り系ルール」の**和集合**で行う。カスタムリストが
default より緩い方向の差分（default に無いルール）はそのまま尊重してよいが、default にあってカスタムに無い
読み取り系ルールを欠落扱いにしない。この和集合計算は `decidePlanPermission` 内部で毎回動的に行い、
渡された `options.allowedTools` 自体は書き換えない。この方針は **strictReadonly（plan）専用の判定にのみ**
適用し、interactive / exec の `allowedTools` 解決は一切変更しない。なお「`UserSettings.allowed_tools_*` に
カスタム保存があると `DEFAULT_ALLOWED_TOOLS_*` への追加が一切効かない」という問題の**一般解**（カスタム
保存自体を diff ベースで更新する等）はこのサイクルのスコープ外とし、別サイクルで扱う。

#### 修正内容
- `packages/shared/src/constants.ts`: `PLAN_READONLY_BASH_COMMANDS`（`ls`/`cat`/`grep`/`find` 等、単体で
  読み取り専用と確定できるコマンド群）、`PLAN_WRITE_BASH_COMMANDS`（`rm`/`touch`/`git commit`/`pm2 restart`
  等）、`PLAN_WRITE_TOOLS`（`Write`/`Edit`/`MultiEdit`/`NotebookEdit`）を新設。
- `packages/shared/src/index.ts`: 上記3定数を明示的 named re-export に追加（#309/#310 の教訓により
  `export *` は使わない）。
- `agents/linux/src/services/plan-permission.ts`: `splitShellSegments`/`hasCommandSubstitution`/
  `hasWriteRedirect`/`tokenizeSegment`/`matchesBashRuleByTokens`/`decideBashCommand` を純関数として追加し、
  `decidePlanPermission` を拡張（`defaultAllowedTools`/`readonlyBashCommands`/`writeBashCommands`/
  `writeTools` 引数、戻り値に `detail?: string` を追加）。既存の `matchesToolRule`/`isAllowedByRules` は
  exec モードの `isToolSessionApproved` からも使われているため無変更のまま残置。
- `agents/linux/src/services/ai-runner.ts`: strictReadonly の `decidePlanPermission` 呼び出しに新定数を
  注入し、deny ログとチャットメッセージに `decision.reason`/`decision.detail` を反映。exec モードの
  `canUseTool` は無変更（`git diff` で該当ブロックの差分が無いことを確認済み）。
- `agents/macos/src/services/plan-permission.ts`: OS 別自己完結方針に従い linux 版と同一ロジックを新規
  ファイルとして複製作成。
- `agents/macos/src/services/ai-runner.ts`: インライン strictReadonly 判定を新設 `plan-permission.js` の
  `decidePlanPermission` 呼び出しに置き換え。exec 用の `matchesToolRule`/`isAllowedByRules`（`ai-runner.ts`
  内のインライン実装、`isToolSessionApproved` が使用）は無変更のまま残置。
- `agents/linux/tests/plan-permission.test.mjs` / `agents/macos/tests/plan-permission.test.mjs`
  （macOS は新規作成）: それぞれ 34 件（既存9件のうち2件は reason 文字列を `planPolicy:writeTool` に
  更新、新規 20件がグロブ allow・fd複製 allow・git グローバルフラグ allow・パイプ allow・書き込み deny・
  複合コマンド deny・コマンド置換 deny・和集合ポリシーの3件を検証、残り5件はヘルパー関数の直接テスト）。
- `agents/macos/package.json`: `"test": "node --test tests/"` を追加（新パッケージなし）。

#### 検証
`pnpm build` を6 workspace（`packages/shared`→`agents/linux`→`agents/macos`→`apps/server`→`apps/web`→
モノレポ全体）でフォアグラウンド実行しすべて green。`agents/linux`/`agents/macos` の `node --test` が
それぞれ **34/34 green**、`apps/server` は既存 **8/8 green**（無変更・非退行）。
`grep -c 'require(' apps/web/dist/assets/index-*.js` = **0**（#310 再発防止チェック）。静的確認として、
両 `ai-runner.ts` の `git diff` が import 行と strictReadonly ブロックの2箇所のみであること（exec モードの
`canUseTool` ブロックは0行差分）、macOS の exec 用 `matchesToolRule`/`isAllowedByRules` インライン実装が
無変更であること、`PLAN_READONLY_BASH_COMMANDS` が `packages/shared/dist/constants.js` と両 Agent の
`dist/services/plan-permission.js` にコンパイルされていること、`planPolicy:` を含む reason 文字列が
`plan-permission.js` に存在することをそれぞれ確認した。

#### 未実施（人間の反映後に別サイクル）
DB DDL は不要（`ToolApproval.reason` 列は #332 で適用済み）。`apps/server` は無変更のため server 再起動は
不要。**全マシン（Linux/macOS）の `u` が必須**（`u` していないマシンは従来どおりグロブで deny される。
Windows は `canUseTool` を使わないため `u` 不要）。実機 E2E（MCP plan から `ls doc/*` が allow、`touch` が
deny、`ToolApproval.reason` に具体的な理由が入ることの確認）と、副次発見1（`UserSettings.allowed_tools_*`
カスタム保存時に `DEFAULT_ALLOWED_TOOLS_*` 追加が効かない問題）の一般解は、いずれも人間の反映後に別サイクルで
行う。

### #332: MCP 経由 plan モードの skipPermissions 強制ON解消 — forceNewSession と権限ポリシーの分離 (2026-08-29)

#### 背景
前サイクルの read-only 調査で、MCP 経由の instruction が plan モードでも全ツール自動承認になる連鎖を確認：
`apps/server/src/mcp/tools.ts` の `submit_instruction` が常に `forceNewSession=true` を送り、Agent 側
`connection.ts` がこれを見て `skipPermissions: true` を強制していた（#246 導入、「聞くな」の意図が
「何でも許可しろ」に癒着していた）。加えて調査で、SDK の `permissionMode:'plan'` 自体は Write/Edit を
独立に止めず、実際の抑止は Agent 側 `canUseTool` のプロンプト依存フォールスルー任せだったことも判明
（`#303` のexec未送信事故はこの構造の顕在化と説明できる）。

#### 設計
`forceNewSession` は「resume しない」の意味だけに戻し、権限は新フィールド `permissionPolicy`
（`'interactive'` | `'strictReadonly'` | `'skip'`、enum不使用・String + JSDoc）で決定する。
- `'interactive'`: `Machine.skipPermissions` に従う（従来挙動、チャット/exec 経路）
- `'strictReadonly'`: plan モードで allowlist 外のツールを聞かずに deny（MCP `submit_instruction` 経路）
- `'skip'`: 全許可（将来用、今回どこからも送らない）

#### 修正内容
- `packages/shared/src/types.ts`: `AiPromptPayload`/`ConversationExecPayload` に `permissionPolicy?: string`、
  `ToolApprovalAutoPayload` と `web:tool:approval:auto` に `status?`/`reason?` を追加
- `packages/shared/src/constants.ts`: `PLAN_READONLY_TOOLS`（strictReadonly 時に常時許可する非 Bash ツール、
  `Read`/`Glob`/`Grep`/`NotebookRead`/`Task`/`ToolSearch`/`TaskOutput`/`TaskStop`/`TodoWrite`/`WebFetch`/`WebSearch`。
  `Write`/`Edit`/`MultiEdit`/`NotebookEdit`/`ExitPlanMode` は意図的に含めない）を新設。
  `DEFAULT_ALLOWED_TOOLS_LINUX`/`_WINDOWS` に検証用コマンド5パターン（`pnpm test`, `pnpm test *`, `pnpm lint`
  [`*` なし、`--fix` 書き込み対策], `npx tsc --noEmit`, `npx tsc --noEmit *`）を追加
- `apps/server/src/services/permission-policy.ts`（新規）: `resolvePermissionPolicy(source)` — MCP/chat/exec の
  送信経路から permissionPolicy 文字列を組み立てる外部import ゼロの純関数。`mcp/tools.ts`（submit_instruction）・
  `command-handler.ts`（通常メッセージ）・`agent-manager.ts`（execConversation）の3箇所がこれを呼ぶ
  （リテラル直書きによる食い違いを防止）
- `apps/server/src/services/agent-manager.ts`: `sendPromptToAgent()` に `permissionPolicy?` 引数追加
  （未指定時は `'interactive'` を明示送信、静かなフォールバック禁止）。`handleToolApprovalAuto()` を
  `payload.status ?? 'auto'` / `payload.reason` を `ToolApproval` に保存するよう拡張、`status==='deny'` の
  場合は Discord/Telegram への「自動承認」通知を送らない（DB + WebUI 記録のみ）
- `agents/linux/src/services/plan-permission.ts`（新規）: `matchesToolRule`/`isAllowedByRules`/
  `decidePlanPermission` の純関数群（外部importゼロ、`node --test` で dist を直接検証）。
  `ai-runner.ts` の重複ロジックをここに集約
- `agents/linux`・`agents/macos` の `ai-runner.ts`: plan モード `canUseTool` の
  (1) skipPermissions 自動 allow 分岐に `!options.strictReadonly` 条件を追加、
  (2) 末尾のフォールスルー（従来は無条件 allow）を `decidePlanPermission()`（linux）/
  同等のインライン判定（macos）に置き換え、strictReadonly 時は `PLAN_READONLY_TOOLS` または
  `allowedTools`（Bash パターン）にマッチしないツールを `{behavior:'deny'}` で明示拒否。
  **exec モードの `canUseTool` は無変更**（diff 0 行を確認）
- `agents/linux`・`agents/macos` の `connection.ts`: `permissionPolicy` payload 受け取り追加、
  `skipPermissions` の導出式から `forceNewSession` を排除し `permissionPolicy` ベースに変更、
  `onAutoApproved`/新設 `onPolicyDenied` を plan モードでも配線（strictReadonly の deny を
  `ToolApproval` に記録する監査穴を修正）。resume 失敗時の retry 経路にも同じオプションを伝搬
- `apps/server/prisma/schema.prisma`: `ToolApproval.reason String?` 追加（`doc/migrations/332_tool_approval_reason.md`
  に DDL 記載、人間が `psql` で適用）

#### 影響範囲
Windows（Electron GUI）Agent は `canUseTool` を使わない CLI 引数方式のため対象外（無変更）。
Devin/Codex/Gemini runner はスコープ外（Codex は #315 で `sandbox_mode` により plan=read-only 済み）。
旧 Agent は `permissionPolicy` を無視するため fail-open（MCP plan が従来どおり全 allow のまま）。
**DB DDL 適用（psql、必須・最初）+ server 再起動 + 全マシン（Linux/macOS）の `u` が必要**
（Windows は対象コードが無いため `u` 不要）。

#### 検証
`pnpm build` を6 workspaceすべてフォアグラウンドで実行し green。`cd apps/server && pnpm test` 8件green
（既存4 + 新規4）、`cd agents/linux && pnpm test` 9件green（新規、うち6件がプラン記載の必須ケース）。
`grep -c 'require(' apps/web/dist/assets/index-*.js` = 0。静的確認: `forceNewSession` が
`skipPermissions` の導出式に一切現れないこと（linux/macos 両方）、exec モード `canUseTool` の
git diff が 0 行であること、`permissionPolicy` が両 `connection.js`（dist）にコンパイルされていることを
それぞれ確認。**実機 E2E（MCP plan から書き込み指示 → deny + `ToolApproval` 記録）は人間の restart + `u`
後に別サイクルで実施**（このサイクル中は `pm2 restart`/Agent 再起動/プロセス kill/DDL 実行を一切行っていない）。

### #330: トークン高止まり警告（#300 / #321）を廃止 (2026-08-29)

#### 理由
ユーザー判断: 「この表示出すのやめよう / あんまり効果なさそう」。AI応答完了時に前置されていた
`⚠️ トークンが高止まりしています（{project}: 直近{count}会話 平均{avgK}k）。...` (#300) と
`🐢 応答が遅くなっています ...` (#321) の警告は、どちらも「`w` → `x` を促す」同じ行動喚起で、
効果が確認できなかった。既存の `DEVRELAY_TOKEN_WARN_DISABLED=1` env で黙らせることも可能だったが、
「効果がなさそうだから廃止」という判断のため設定で隠すのではなく機能ごとコード削除を選択。

#### 修正内容
- `apps/server/src/services/token-usage-warning.ts` を**ファイルごと削除**（純関数 `evaluateTokenBloat` 含む210行、
  外部利用は `maybeTokenBloatWarning()` のみで他に参照なし）
- `apps/server/src/services/agent-manager.ts`: `token-usage-warning.js` の import と、`handleAiOutput`
  （isComplete 時）内の警告注入 4 行（`maybeTokenBloatWarning()` 呼び出し + `appendSessionContextInfo()`）を削除。
  `session-manager.js` からの import リストのうち `appendSessionContextInfo`（この呼び出しのみで使用）も除去
- `apps/server/src/services/session-manager.ts`: `appendSessionContextInfo()` 本体は汎用ヘルパーとして残置
  （📊 Rate Limit 表示の土台でもあるため）、JSDoc の例示コメントのみ「#300 トークン警告など」→
  「📊 Rate Limit 等の前置情報」に更新
- `packages/shared/src/i18n.ts`: `tokenWarn.bloat` / `tokenWarn.slow` の2キーを削除
- `README.md` / `rules/project.md`: 該当する機能説明を削除・整理（`rules/project.md` は #300/#321 の
  節を1つに統合し、まだ有効な運用知識（`w`/`x` の役割の違い、遅さの切り分け手順）のみ残置）

#### 影響範囲
Agent（linux/macos/windows の3OS）は無変更 → **各マシンの `u` は不要**。DB カラムも持っていなかった
（クールダウンはプロセス内メモリ Map のみ）ため**マイグレーション不要**。server のみの変更。

#### 検証
`pnpm build` green、`tokenWarn|maybeTokenBloatWarning|evaluateTokenBloat|TOKEN_WARN` の残骸が
ソース・dist の両方で 0 件であることを確認、`grep -c 'require(' apps/web/dist/assets/index-*.js` = 0
（#310 の再発防止チェック）。**server 再起動が必要**。実チャットでの確認（応答冒頭に ⚠️/🐢 が出ないこと、
📊 Rate Limit 行は従来どおり出ること）は未実施。

#### 復旧メモ
再導入する場合は git 履歴から `token-usage-warning.ts` を復元し、`agent-manager.ts` の
`handleAiOutput`（isComplete 時）に呼び出しを2行戻すだけで元に戻せる。

### #329: Devin CLI の非対応フラグでプランモードが必ず失敗する問題を修正 (2026-08-28)

#### 問題
#328 の手動復旧で `DESKTOP-1JR1NLL/c-shiraki`（Windows CLI Agent）は ONLINE 化に成功したが、最初のプロンプトで別のエラーが発生しチャットには `(No response from AI)` しか出ない。Agent ログの実測:
```
🔧 Running: devin -p --agent-config C:\...\devrelay-devin-agent-config-<sid>.json --export ... --prompt-file ...
[devin] stderr: error: unexpected argument '--agent-config' found
[devin] Process exited with code 2, signal null
```

#### 原因
Devin 分岐は `--export`/`--model` は `devin --help` でケーパビリティ判定しているが、プランモードの `--agent-config` だけは無条件で渡していた。この端末の devin CLI には `--agent-config` が無く、clap が exit 2 で即死する。さらに exit 2 + stdout 空は既存のどの分岐にも当たらず、汎用 `(No response from AI)` に落ちるため実際の CLI エラーがユーザーに一切届かない。当該機体は 2 プロジェクトとも `defaultAi=devin` で devin 以外の AI CLI が入っておらず、`a` で別 AI に逃がす回避策も使えなかった。

#### 修正内容（Part A: 3 OS 共通、`ai-runner.ts`）
- `probeDevinCapabilities()` を `{ model, agentConfig, permissionMode, promptFile, export }` に拡張（既存の `--help` 1 回・キャッシュ付き probe をそのまま踏襲、追加の子プロセス起動なし）。`probeDevinExportSupport()` は削除せず、新 caps を返す薄いラッパーに変更（呼び出し側・既存ログ行を変更しないため）
- Devin の引数組み立てを caps 依存の分岐に全面書き換え:
  - plan + `agentConfig` 対応 → 従来どおり `-p --agent-config <json>`（Read only, Write/Exec deny）
  - plan + `agentConfig` 非対応・`permissionMode` 対応 → `-p --permission-mode auto` に劣化（#274 で既に採用済みの劣化パスと同じ安全レベル）
  - plan + 両方非対応 → `-p` のみ
  - exec + `permissionMode` 非対応 → `-p` のみ
  - いずれの劣化パスでも「静かなフォールバック禁止」(#325) に従い、読み取り専用強制が効かなくなる旨をチャットに 1 行警告
  - `--prompt-file` 非対応時はプロンプトを位置引数（`devin -p -- <prompt>`）へ切替。ただし Windows cmd.exe の 8191 文字制限を考慮し、6000 文字超は黙って切り詰めず明示エラーで中止（#308 の Codex stdin 採用と同じ理由）
- `close` ハンドラに `devinPlanToolRejected` 判定の直前で新分岐を追加: stderr が `unexpected argument '(--flag)'` にマッチしたら、そのフラグを `options.devinDroppedFlags`（新設）に積んで 1 回だけ自動リトライ（上限 2 フラグ、無限ループガード）。それでも失敗する場合は `(No response from AI)` ではなく実際の stderr 末尾 5 行を含む明示エラーを返す
- `packages/shared/src/i18n.ts` に `devin.readonlyUnsupported`/`devin.unknownFlagRetry`/`devin.unknownFlagFailed`/`devin.promptTooLongForArgv` の 4 キー（ja/en）を追加

#### 修正内容（Part B: `u` 自己更新の安全化、`connection.ts`）
調査中に、#328 と同じクラスのバグが `u`（Agent 自動更新）フロー側にも残っていることを発見。`pnpm install`/build の終了コードをログに出すだけで判定しておらず、無条件に旧 Agent を kill して新プロセスを起動していたため、社内の不安定な Windows 機で install/build が失敗すると動いている Agent を殺して `MODULE_NOT_FOUND` の状態に戻す構造だった。
- `pnpm install --frozen-lockfile --ignore-scripts` が失敗したら `pnpm install --ignore-scripts` で 1 回だけ再試行（#328 の tier2 と同じ）
- build 後・kill 前に成果物ゲートを追加: `agents/{linux,macos}/dist/index.js` が存在しなければ `!! build failed, keeping current agent` をログに残し、restart せずスクリプトを終了（Agent は旧コードのまま online 維持、サーバー側の `pendingUpdateNotify` タイムアウトでユーザーに気づく形になる）
- `agents/linux/src/services/connection.ts`（Windows 分岐 + Linux/macOS 分岐）と `agents/macos/src/services/connection.ts`（Linux/macOS 分岐のみ）に同一方針で適用

#### 検証
- `pnpm build` green（`packages/shared` → 3 Agent OS 単体 → モノレポ全体の5段階）
- `grep -c 'require(' apps/web/dist/assets/index-*.js` = 0
- 新 caps ログ行・新 i18n キー・成果物ゲートのログ文言が該当 dist（shared/i18n.js、3 Agent の ai-runner.js、linux/macos の connection.js）にコンパイルされていることを確認
- `--agent-config` を渡す経路が `devinHasAgentConfig`（`caps.agentConfig` 由来）が true のときだけであることを grep で確認
- 3 OS の `ai-runner.ts` の Devin 分岐が同一内容であること（ログ出力の `console.*` vs `log.*`、windows 側の絵文字省略という既存スタイル差異のみ）を diff で確認

#### 変更ファイル
- `agents/linux/src/services/ai-runner.ts`
- `agents/macos/src/services/ai-runner.ts`
- `agents/windows/src/services/ai-runner.ts`
- `packages/shared/src/i18n.ts`
- `agents/linux/src/services/connection.ts`
- `agents/macos/src/services/connection.ts`

#### 注記
DB マイグレーション不要・server 再起動不要（server 側変更なし）。各マシンの `u` が必要（commit/push 前提）。**対象 Windows 機（`DESKTOP-1JR1NLL/c-shiraki`）は `u` ではなく、インストーラーのワンライナー再実行を推奨** — Part B のガードは「次回以降の `u`」からしか効かない（更新スクリプトを生成するのは今動いている古い Agent のため）。実機確認（`devin --help` の実出力、プランモードで応答が返ること、exec モードでの書き込み、読み取り専用強制が外れる場合の警告表示、Part B のわざと壊した状態での生存確認）は未実施。

### #328: Windows インストーラーがビルド失敗を握りつぶす問題を修正 (2026-08-28)

#### 問題
ユーザー報告: 「#327 修正後の同じ端末（`C-SHIRAKI.TISANET`、社内ドメイン機）で再インストールしたが、インストーラーは『インストール完了！』を表示して終わったのに Agent が online にならない」。添付の `agent.log`:
```
Error: Cannot find module 'C:\Users\c-shiraki.TISANET\AppData\Roaming\devrelay\agent\agents\linux\dist\index.js'
code: 'MODULE_NOT_FOUND'
Node.js v20.20.0
```
`Node.js v20.20.0` = #327 のポータブル Node 自動導入は成功している（Fix2 は無関係）。clone 先ディレクトリ・ランチャー・自動起動登録も作られている（エラーが2回 = インストール直後起動 + ログオン時起動）。しかし `agents/linux/dist/index.js` が存在せず、**Step 3（`pnpm install` + `tsc` ビルド）が黙って失敗していた**。

#### 原因
PowerShell では**ネイティブコマンド（pnpm/git/npm）が非ゼロ終了しても例外を投げない**。`$ErrorActionPreference = "Stop"` でも `try`/`catch` では捕まらない。旧 `install-agent.ps1` の Step 3 は `$LASTEXITCODE` を一切確認しておらず、成果物（`dist/index.js`）の存在確認も無かったため、**install/build がどう失敗しても「OK ビルド完了」→「インストール完了！」と表示し、壊れた Agent を自動起動に登録して起動していた**。

副次の地雷: `$ErrorActionPreference="Stop"` のままネイティブコマンドの stderr をリダイレクト（`2>$null`/`2>&1`）すると、PowerShell 5.1 / 7.0-7.1 では stderr 1 行ごとに `NativeCommandError` が**終了エラー**として送出される。pnpm は進捗を stderr に出すため、旧コードの `pnpm install --frozen-lockfile --ignore-scripts 2>$null` は**成功していても catch に飛んでいた**。つまり現状うまくいっている端末は、たいてい catch 側の `pnpm install --ignore-scripts`（リダイレクト無し = 例外化しない = **失敗も完全に無音**）で入っていた。

Linux/macOS 版（`install-agent.sh`）は `set -e` があるため同じ穴が無い。**Windows だけの非対称**だった。

#### 修正内容
`scripts/install-agent.ps1` のみ変更（`Invoke-LoggedCommand` ヘルパー新設 + Step 3 全面刷新）:
- パス定数（`$AgentEntry`/`$SharedEntry`/`$BuildLog`）を先頭に集約（従来 Step 6 で初めて定義していたものを Step 3 の検証でも使うため hoist）
- `Invoke-LoggedCommand` 関数を新設: 実行中だけ `$ErrorActionPreference="Continue"`（`finally` で復元、PS 5.1 で `2>&1` を安全に使う唯一の方法）、実行前に `$global:LASTEXITCODE = 0`（コマンド未検出時に前回値が残る穴を塞ぐ）、`$LASTEXITCODE` をパイプライン直後に取得、`New-Object System.IO.StreamWriter` でビルドログ（`%APPDATA%\devrelay\logs\install-build.log`）にリアルタイム記録（`Tee-Object -Append` は PS 6.0+ のため不使用）、ANSI 除去は `[char]27`（`` `e `` は PS 7.0+ のため不使用）
- `git pull`/`git clone` を検査付きに（pull 失敗は非 fatal で警告のみ、clone 失敗 or `package.json` 不在は中断）
- `pnpm install` を 3 段フォールバック + 検査付きに: tier1 `--frozen-lockfile --ignore-scripts` → tier2 `--ignore-scripts`（lockfile ズレ対策）→ tier3 `--ignore-scripts --filter "@devrelay/agent..."`（Electron/Prisma/Vite を丸ごと外し社内ネットワークでの失敗率を下げる、`@devrelay/agent` の workspace 依存は `@devrelay/shared` のみと事前確認済み）。3段すべて失敗で中断（ログ末尾30行 + プロキシ案内 + 手動切り分けコマンドを表示）
- `pnpm rebuild`（PTY prebuilt）も検査付きに（非 fatal のまま、失敗理由をログに残すのみ）
- ビルド2本（shared/agent）を検査 + **成果物ゲート**を追加（★本丸）: 終了コード**と** `Test-Path` の両方を確認し、どちらか失敗したら Step 4〜6（config.yaml 生成・ラッパー作成・自動起動登録・Agent 起動）に進まず中断。**これにより「壊れた Agent を Startup に登録して起動する」挙動が構造的に不可能になる**
- 重複定義の解消（`$AgentEntry` の二重定義を削除、単一情報源化）

#### 検証
- Python での波括弧・丸括弧バランス確認（0 diff）
- `grep -nE '^\s*exit( |$)'` = 0 件（#327 の不変条件を維持）
- `$PrevEAP` 復元箇所 = 8 箇所（既存5 + 新規3）、全終了経路で復元されることを確認
- `Push-Location`/`Pop-Location` = 2/3（Edit 5 の install 失敗中断経路が排他的に1つ増える設計どおり）
- PS7 専用構文（`||`/`&&`/`??`/`` `e ``/`Tee-Object -Append`/`::new(`）の混入チェック = 新規混入 0 件（既存の説明コメントと表示用文字列内の1件は事前から存在し実行コードではない）
- `pwsh` が本機に無いため PowerShell パーサでの構文チェックは未実施（grep + 目視 + 波括弧カウントで代替）
- 実機確認（PS 5.1 構文パース、正常系リグレッション、強制失敗時の3段フォールバック+赤字停止+ウィンドウ非クラッシュ、成果物ゲート単体、`C-SHIRAKI.TISANET` での実際の復旧）は未実施

#### 変更ファイル
- `scripts/install-agent.ps1`

#### 注記
`install-agent.ps1` は `raw.githubusercontent.com/.../main/` から配信されるため commit + push しない限り実機に反映されない。`pnpm build` 不要・server 再起動不要・各マシンの `u` 不要（Agent 実行時コードではないため）。

**当該端末の即時復旧手順（コード変更と独立、ユーザー手動実行可）**:
```powershell
$env:Path = "$env:APPDATA\devrelay\node;$env:APPDATA\npm;$env:Path"
cd "$env:APPDATA\devrelay\agent"
pnpm install --ignore-scripts
pnpm --filter "@devrelay/shared" build
pnpm --filter "@devrelay/agent" build
Test-Path "$env:APPDATA\devrelay\agent\agents\linux\dist\index.js"
wscript.exe "$env:APPDATA\devrelay\bin\start-agent.vbs"
```

---

### #327: Windows インストーラーが node 無し端末で PowerShell ごと落ちる問題を修正 (2026-08-28)

#### 問題
ユーザー報告: 「node 未インストール・devin インストール済み端末で Windows Agent をインストールすると PowerShell ごと落ちる」

#### 原因
配布経路が `$env:DEVRELAY_TOKEN="..."; irm https://raw.githubusercontent.com/.../install-agent.ps1 | iex` のワンライナーのため、`Invoke-Expression` はスクリプト文字列を**呼び出し元のスコープ**で実行する。この状態でスクリプト内のトップレベル `exit` を実行すると、スクリプトだけでなく**呼び出し元の PowerShell ホストそのものが終了**する（ウィンドウが閉じる）。

node 未インストール端末では依存ツールゲート（旧 `install-agent.ps1:231-236`）が必ず発火していた:
1. Node.js 未検出 → `$Missing++`
2. pnpm 自動インストールが `if ($NodeCmd)` ガードでスキップされ再度 `$Missing++`

結果、`$Missing -gt 0` で `exit 1` が実行され、`X Node.js 20 以上が必要です` の案内文をユーザーが読む前にウィンドウが閉じていた。devin の有無はこの問題と無関係（AI CLI チェックは任意項目で `$Missing` を増やさない）。

副次的に、Linux/macOS の `install-agent.sh` は node 未検出時に公式バイナリを自動インストールするのに対し、Windows 版には同等の処理が無く、3 OS 間でインストーラー体験が非対称だった。

#### 修正内容
- **Fix1**: `exit 1` 全 5 箇所（トークン未設定・依存ツール不足・無効トークン・別マシン割当済み・サーバー接続失敗）を `return` に置換。`iex` 実行時も `.ps1` 直接実行時も安全にスクリプトだけを終了できる（`try`/`catch` 内でも動作）。`$ErrorActionPreference = "Stop"` が `iex` 実行時に呼び出し元の対話セッションへ残留する副作用も、`$PrevEAP` に退避し全終了経路（各 `return` 直前・正常終了時）で復元することで解消
- **Fix2**: `install-agent.sh` の Node.js 自動インストール設計（`v20.20.0`・ダウンロード先ディレクトリ規約）を移植した `Install-PortableNode` 関数を追加。node 未検出/v20 未満の場合、`node-v20.20.0-win-<x64|arm64>.zip` を `%APPDATA%\devrelay\node` にダウンロード・展開し PATH 先頭に追加。失敗時のみ従来どおり `$Missing++` にフォールバック
  - 罠1: pnpm 自動インストール直後の `$env:Path` 丸ごとリフレッシュ（レジストリの Machine/User 値で上書き）がポータブル Node の PATH 先頭付与を消してしまうため、リフレッシュ後に `$PortableNodeDir` と `%APPDATA%\npm` を再度先頭付与
  - 罠2: Windows 版 Node zip は `bin/` を持たず `node.exe` がアーカイブ直下にあるため、`tar --strip-components=1` 相当の処理を `Expand-Archive` 後に手動実装
  - `start-agent.cmd` に焼き込まれる `$NodePath = (Get-Command node).Source` は PATH 先頭化により自動的にポータブル Node を指すため変更不要
- **Fix3**: Agent 自動更新（`u`）の Windows 分岐（`agents/linux/src/services/connection.ts`）は Linux 分岐（`export PATH="${nodeBinDir}:$PATH"`）と異なり PATH 補完が無く、Fix2 でポータブル Node 端末が生まれると次回 `u` が無音失敗する。`scriptLines` 先頭に `$env:Path = "$env:APPDATA\devrelay\node;$env:APPDATA\npm;$env:Path"` を1行追加して対処

#### 検証
- `pnpm build` green（packages/shared → agents/linux 単体 → モノレポ全体の3段階）
- `grep -c 'require(' apps/web/dist/assets/index-*.js` = 0
- `exit 1` 残存 0 件、波括弧バランス一致（Python で検証、`pwsh` が本機に無いため構文パーサでの検証は未実施）
- Fix2/Fix1 が `install-agent.ps1` に、Fix3 が `agents/linux/dist/services/connection.js` にそれぞれコンパイル・反映されていることを確認
- 実機確認（node 無し Windows 端末でのワンライナー実行・ウィンドウ非クラッシュ・ポータブル Node 自動導入・devin 検出・自動起動・`u` 完走、node 既存端末でのリグレッション）は未実施

#### 変更ファイル
- `scripts/install-agent.ps1`
- `agents/linux/src/services/connection.ts`

#### 注記
`install-agent.ps1` は `raw.githubusercontent.com/.../main/` から配信されるため commit + push しない限り実機に反映されない。`connection.ts` の変更は各マシンの `u` が必要（Fix3 の効果は次回以降の `u` から）。server 再起動は不要（`apps/server` は無変更）。

---

### #326: Claude ログイン切れのリモート検知（Phase1） (2026-08-28)

#### 背景
Claude の OAuth セッション切れが頻発し、リモート操作という DevRelay の前提が「対象マシンの前に座らないと復旧できない」状態で崩れていた。まず検知のみの Phase1 を実装し、SDK control protocol によるリモート再ログイン中継（Phase2）は別サイクルへ分離した。

#### 設計判断
- 当初 PTY で `/login` をスクリーンスクレイプする案を検討したが、`@anthropic-ai/claude-agent-sdk`（v0.2.77）に `Query.request({subtype:'claude_authenticate'})` という control protocol が実在すると確認（`manualUrl`/`automaticUrl` を返す、`sdk.d.ts` 未公開）。これは Phase2 で使う設計とし、Phase1 自体はより軽量な `claude auth status --json` の子プロセス1発実行を採用（PTY もライブ SDK セッションも使わず AI 実行フローに影響を与えない）
- 判定不能時は `'unknown'` を返し誤通知を防止
- 状態変化時（`ok:true→false`）のみチャット通知し、初回確認時は通知しない

#### 実装
- 新規 `agents/{linux,macos}/src/services/claude-auth.ts`（`checkClaudeAuth()`）
- 両 `connection.ts` に15分間隔の定期チェック + `server:connect:ack` 受信直後の即時チェックを配線
- `Machine` に `claudeAuthOk`/`claudeAuthCheckedAt`/`claudeAuthAccount` の3列追加（DB マイグレーション適用済み）
- `agent-manager.ts` に `agent:claude:auth:status` ハンドラを新設し `Machine` に永続化、遷移時のみ通知
- 通知経路は新設 `session-manager.ts` の `notifySessionsForMachine(machineId, buildMessage)`（`clearSessionsForMachine` と同じ絞り込み方式を踏襲した汎用ヘルパー）
- `/api/machines` に3列追加、`apps/web/src/pages/MachinesPage.tsx` に赤バッジ表示
- 実行時検知も併用: `ai-runner.ts`（linux/macos）に `formatAiErrorMessage()` を新設し、`OAuth access token has expired`/`Please run /login` を検知したら `tChat(lang,'claudeAuth.runtimeExpiredHint')` を返す
- `packages/shared` に `ClaudeAuthStatusPayload` 型 + `claudeAuth.*` の3 i18n キー追加

#### 検証
- `pnpm build` green（packages/shared→agents/linux→agents/macos→apps/server→モノレポ全体の5段階）
- `require(` 混入チェック0、新規コードが5つの dist（shared/i18n.js, 両 connection.js, agent-manager.js, web bundle）全てにコンパイルされていることを確認
- 実チャットでの実機確認（ログイン切れ発生時の実際の通知・バッジ表示）は未実施

#### 変更ファイル
- `agents/{linux,macos}/src/services/claude-auth.ts`（新規）
- `agents/{linux,macos}/src/services/connection.ts`, `ai-runner.ts`
- `apps/server/src/services/{agent-manager,session-manager}.ts`, `apps/server/src/routes/api.ts`
- `apps/server/prisma/schema.prisma`
- `apps/web/src/lib/api.ts`, `apps/web/src/pages/MachinesPage.tsx`
- `packages/shared/src/{types,i18n}.ts`

#### 注記
server 再起動 + 各マシン `u`（Agent 更新）が必要。Phase2（SDK control protocol によるリモート再ログイン中継本体）は未着手。

---

### #325: `ask` フローに `--ai` オプションを追加（Council v1 の土台） (2026-08-23)

#### 背景
- 協議オーケストレーション（Council）v1 の第一歩。`ask`（プランモードのクロス AI 問い合わせ）で、対象プロジェクトの `defaultAi` と無関係に使用 AI を1回だけ指定できるようにする。将来 `council-run.sh` が `ask --ai claude` / `ask --ai codex` を交互に叩いて協議を回すための土台
- `--ai` 省略時は現行の挙動（対象プロジェクトの `defaultAi` を使用）を完全維持。`ask`/`teamexec` は cross-project 委譲でも使われているため後方互換の破壊は不可

#### 設計判断
- **可用性チェックはサーバー側で、既存の `a` コマンドが使う `getAiToolList()` を再利用**（新 WS メッセージ型・新 DB カラム・新ヘルパーは作らない）。`Machine` に「利用可能な AI」を保持するカラムは無く、Agent 接続時の `availableAiTools` もサーバー側で捨てられていた（未使用と判明）ため、ライブ問い合わせ方式を採用
- **`--ai` が指定されたときだけ検証ブロックを通る**構造にし、省略時は既存コードパスを1バイトも変えないことで後方互換を構造的に保証
- **指定 AI が対象マシンで利用不可の場合は明示エラー（400）で停止**。Agent 側の `resolveEffectiveAiTool()`（#289 の Devin 専用端末救済ロジック）は未インストール時に黙って別 AI へフォールバックするため、サーバー側で事前検証しないと要件を満たせない。検証を通れば要求どおり尊重されるため Agent 側は無変更
- **`--ai` + `--exec` は `ask.sh` 側でエラー終了**とし、`teamexec-member` ルートには一切手を入れない（波及ゼロ）
- 型は `AiTool`（claude/gemini/codex/aider/devin）を受理し、実際の可否は可用性チェックに委ねる（許可リストの二重管理を避ける）

#### 実装
- `apps/server/src/routes/document-api.ts`: `POST /api/agent/ask-member` に任意の `ai` パラメータを追加。`ai` 指定時のみ `AI_TOOL_NAMES` で型チェック（400）→ `getAiToolList(machineId, sessionId)` で対象マシンの利用可能 AI を問い合わせ（失敗時 503、未対応 AI は 400 + 利用可能一覧を提示）。`effectiveAi` を `Session.aiTool` と `executeCrossProjectQuery()` の両方に反映。`teamexec-member` ルートは無変更
- `agents/linux/src/services/skill-manager.ts`: `generateAskScript()`（`ask.sh` 生成）に `--ai` の引数パース、`--exec` との併用ガード、JSON body 分岐（`--ai` 省略時は従来と1バイト同一の body）を追加。`generateAskMemberSkillMd()` に使用例・注意事項を追記
- macOS/Windows Agent は今回対象外（#324 と同じ方針）

#### 検証
- `pnpm build` green（モノレポ全体）、`require(` 混入チェック 0
- `ensureSkillFiles()` を一時 HOME で実行し、生成された `ask.sh`／`read.sh` を `bash -n` で構文チェック（OK）。`--ai` 省略時の JSON body が従来と同一であることを目視確認
- 実チャットでの実機確認（codex 指定成功、`--ai` 省略の後方互換、未インストール AI 指定時に明示エラーで停止しセッションが作られないこと、`teamexec` 既存挙動不変、`--ai`+`--exec` 併用エラー、不正 AI 名の 400）は未実施

#### 変更ファイル
- `apps/server/src/routes/document-api.ts`
- `agents/linux/src/services/skill-manager.ts`

---

### devlog 運用開始: `doc/devlog/` ディレクトリ新設 + #324 サイクルの記録 (2026-08-23)

- #305 の教訓（`doc/devlog.md` への全文追記運用がコンテキスト肥大を招いた）を受けた「1 サイクル = 1 ファイル（`doc/devlog/YYYY-MM-DD_HHMMSS.md`）+ `INDEX.md` 索引」運用を開始
- `doc/devlog/` ディレクトリが存在しなかったため新設し、直前の #324 サイクルの記録を `doc/devlog/2026-08-23_062023.md`（要求/実行/検証/発見の4段落）として作成
- `doc/devlog/INDEX.md`（`# Devlog INDEX` 見出し + 索引1行）を新規作成
- コード変更・ビルド・commit/push は今回のファイル作成自体には伴わない（ドキュメントのみ）

### #324: agent 専用 REST に「他プロジェクトの直近 Message 読み取り」エンドポイントを追加 (2026-08-23)

#### 背景
- 複数 AI 協議機能の土台として、あるプロジェクトの Agent が「他プロジェクトの直近の会話履歴」を読めるようにしたい
- AI の応答は既に `Message` テーブルにあるが、Agent 専用 REST（`document-api.ts`）には ask-member / teamexec-member / inventory / documents-search はあっても Message 読み取りの口が無かった
- 今回は協議オーケストレーション等は含めず、「読む口」を 1 本追加するのみ

#### 設計判断（既存 ask-member 実装を根拠に自己判断）
- **`project` は ID（`projectId`）で受ける**: サーバ側の ask-member（`targetProjectId`）と同じく ID のみを受け付け、名前解決はスキル側（`/api/agent/members` + jq の `FILTER_JQ`、#294 の同名曖昧性対策を流用）に集約。サーバに2本目の名前解決ロジックを作らない
- **#295 の Team ゲート（`checkCrossTargetAllowed`）を読み取りにも適用**: ask-member と同じ権限モデルに揃え、最小権限を維持（未登録宛先は 403）
- **role マッピング**: DB の `role` 保存値は `'user' | 'ai' | 'system'`。API では `ai` → `assistant` に変換し、`system` は既定で除外
- **「直近 N 件」の取得方式**: `orderBy: desc + take` で新しい順に取ってから `.reverse()` で昇順に戻す（既存の MCP `get_conversation_history` は `asc + take` で最古 N 件を返す設計のため、意図的に別実装とした）
- content は切り詰めない（`limit` 上限 50 で暴発を防止）。レート制限は付けない（DB read のみで課金が発生しないため）

#### 実装
- `apps/server/src/routes/document-api.ts`: `GET /api/agent/messages` を追加。認証は既存 `authenticateByMachineTokenFull` を再利用、所有者チェック（404）と `checkCrossTargetAllowed`/`buildUnregisteredTargetMessage`（403）は ask-member と同じ関数をそのまま再利用。レスポンスは `{ project, projectId, count, messages: [{ role, content, model?, createdAt }] }`（時系列昇順）。model は `Message` に専用カラムが無いため `usageData.modelUsage` のキーから抽出（`agent-manager.ts` の使用量ログと同方式）
- `agents/linux/src/services/skill-manager.ts`: `devrelay-read-messages` スキル（`SKILL.md` + `scripts/read.sh`）を新設。`read.sh` の名前→ID解決部分は `ask.sh` の `FILTER_JQ` ブロックをそのまま流用（コピー）。`--project` / `--limit`(既定20/上限50) / `--role user|assistant` / `--machine` / `--list` に対応。GET なので `curl --get --data-urlencode` でクエリパラメータを構築
- macOS/Windows Agent は今回対象外（macOS は動作確認後に同様の差分を移植予定。Windows Electron GUI には skill-manager.ts 自体が存在しないため対象外のまま）
- DB マイグレーション不要（`Message` は既存テーブル、スキーマ変更なし）。新認証機構・新テーブル・WS新メッセージ型は追加なし

#### 検証
- `pnpm build` green（server + agents/linux + モノレポ全体）
- `require(` 混入チェック 0（apps/web は無変更）
- `ensureSkillFiles()` を一時 `HOME` で実行し、生成された `read.sh` を `bash -n` で構文チェック（OK）。`ask.sh` も同様に構文チェックし、今回の追記でリグレッションが無いことを確認
- 実チャットでの実機確認（200/401/404/403/role フィルタ/limit clamp、Agent `u` 後の `read.sh` 実行）は未実施

#### 変更ファイル
- `apps/server/src/routes/document-api.ts`
- `agents/linux/src/services/skill-manager.ts`

---

### #323: ソフトデリートしたプロジェクトが WebUI/インベントリに出続けるバグを修正（#322 の見落とし箇所） (2026-08-23)

#### 背景
- #322 で Linux Agent の所有者フィルタ + サーバ側ソフトデリート（`Project.deletedAt`）を実装したが、ユーザーから「devrelay は再起動したけど pixblog はまだプロジェクトいっぱい出てる」と再報告
- 調査の結果、#322 の実装（Agent の所有者フィルタ・DB のソフトデリート・照合スイープ）自体は全て正常に動作していることを実測で確認（サーバー新ビルド稼働・pixblog Agent が `7dfe61e` で `runningCodeStale=false`・DB上で該当7プロジェクトに正しく `deletedAt` が入っている）

#### 真因
- #322 で `deletedAt: null` を追加したのは**フラットな `prisma.project.findMany`** のみで、`Machine` に対する**ネストした `include: { projects: ... }`** を見落としていた
- `/api/machines`（WebUI の Agents ページ・Chat サイドバー双方が消費）・`/api/agent/inventory`（`devrelay-list-inventory` スキル）・`b` コマンドの候補プロジェクト一覧の3箇所が該当し、ソフトデリート済みプロジェクトを引き続き返していた

#### 対応
- `apps/server/src/routes/api.ts`（`/api/machines`）・`apps/server/src/routes/document-api.ts`（`/api/agent/inventory`）: ネストした `projects` include に `where: { deletedAt: null }` を追加
- `apps/server/src/services/command-handler.ts`（`b` コマンドの候補一覧）: `include: { projects: true }` → `include: { projects: { where: { deletedAt: null } } }`
- DB マイグレーション不要（#322 で適用済み）、Agent コード変更なし（3 OS とも無変更、各マシンの `u` は不要）

#### 教訓
- ソフトデリート用の `deletedAt` フィルタを追加する際は、フラットな `findMany` だけでなく **`include`/`select` 内のネストしたリレーションクエリも全数 grep** する必要がある（`projects:\s*(true|\{)` のようなパターンで横断確認すべきだった）

#### 変更ファイル
- `apps/server/src/routes/api.ts`
- `apps/server/src/routes/document-api.ts`
- `apps/server/src/services/command-handler.ts`

---

### #321: 「DevRelay の返事が遅い」の原因調査 + トークン高止まり警告に「遅さ」軸を追加 (2026-08-23)

#### 背景
- ユーザーから「なんか今日、devrelay の返事がめちゃくちゃ遅い気がする。原因しらべられる？」と報告
- 調査で 8/22 (JST) の user→ai 応答レイテンシ p50 が平常時（82〜116秒）の約3倍（310秒）であることを実測で確認

#### 調査結果（DevRelay 本体のバグではなかった）
- サーバー側の疑わしい要因（負荷・イベントループ詰まり・エラー多発・Agent 二重起動・HTTP 遅延・レート制限・1M コンテキスト自動昇格）は全て実測でシロ
- 真因は AI ターン自体の肥大化: `Message.usageData` の `durationMs`/出力トークンが 8/22 は平常時比 2〜6 倍（avg 出力 32,360 tok、avg durationMs 553秒）
- その 88%（324分/369分）が `dangou-card` プロジェクトに集中。同プロジェクトの平均出力トークンは以前から単調増加していた（08-12: 12,215 → 08-17: 29,498 → 08-22: 36,161）。MEMORY.md #305 (2026-08-16) と同種のコンテキスト肥大の再発
- 既存の `token-usage-warning.ts`（#300）は「合計トークン（cache_read 支配）」のみを見ており、今回のような「出力トークン量 × 所要時間」の肥大は文言上検知できていなかった

#### 対応（検知の改善のみ。dangou-card 側の運用対応は別プロジェクトのため対象外）
- `token-usage-warning.ts`: `evaluateTokenBloat()` の入力を `totals: number[]` から `samples: { total, output, durationMs }[]` に変更し、新しい判定軸 `reason: 'slow'` を追加（直近 `DEVRELAY_TOKEN_WARN_SLOW_COUNT`=3 会話が全て出力 ≥ `DEVRELAY_TOKEN_WARN_SLOW_OUTPUT`=25,000 tok かつ所要時間 ≥ `DEVRELAY_TOKEN_WARN_SLOW_DURATION_MS`=300,000ms）。`extractOutputTokens()`/`extractDurationMs()` を `extractTotalTokens()` と同じパターンで追加。DB クエリは `select: { usageData: true }` のまま追加クエリなし
- `packages/shared/src/i18n.ts` に `tokenWarn.bloat`/`tokenWarn.slow` の2キーを追加し、ハードコード日本語だった警告文を `tChat()` 化（#316〜#320 の i18n スイープの積み残し回収）。言語解決は sessionId しか渡っていないため既存の `resolveSessionLanguage(sessionId)`（#319）をそのまま使用、新ヘルパーは作らず
- `agent-manager.ts`: `sendToAgent()` のログ出力から `server:pong`（ハートビート応答、pm2 ログの実測 44% を占有）を除外。送信自体・性能には影響なし、調査効率のみの改善

#### 変更ファイル
- `apps/server/src/services/token-usage-warning.ts`（サンプル型変更・`slow` 判定追加・`tChat()` 化）
- `packages/shared/src/i18n.ts`（`tokenWarn.bloat`/`tokenWarn.slow` の2キー追加）
- `apps/server/src/services/agent-manager.ts`（`server:pong` ログ抑制）

Agent（linux/macos/windows）のコード変更なし → 各マシンの `u` は不要。DB マイグレーション不要。`pnpm build` green、`grep -c 'require(' apps/web/dist/assets/index-*.js` が 0、`packages/shared/dist/i18n.js` に `tokenWarn.slow` がコンパイルされていること、`apps/server/dist/services/token-usage-warning.js` に日本語リテラルが残っていない（i18n カタログ側にのみ存在）ことを確認。**server 再起動が必要**（`pm2 restart devrelay-server`）。実チャットでの `slow` 警告の実機発火確認は未実施（次に同種の長時間セッションが発生した際に確認）

### #320: `u`（Agent 更新）フローの非同期通知が英語化されていなかった問題を修正 (2026-08-22)

#### 背景
- ユーザーがスクリーンショットで「`✅ ubuntu-prod/uso8m の更新が完了しました` がまだ日本語」と再報告
- pm2 起動時刻（17:37:43）> ビルド時刻（17:13:25）で確認した結果、**今回は #297/#318/#319 と同じ stale プロセス問題ではなく、コード自体が未翻訳**（同じスクショの `🔄 Updating agent...` が英語なのが#319が正しくロードされている証拠）

#### 原因
- `u` の**同期応答**（`handleUpdate()` @ `command-handler.ts`）は #318 で `tChat()` 化済みだったが、`u` の**非同期通知**（Agent 再起動→再接続後に飛ぶ完了/失敗/タイムアウト通知）は `agent-manager.ts` 側にあり、`UserContext` も `sessionId` も持たないため #319 の `resolveSessionLanguage()` スイープの対象外だった
- `agent-manager.ts` の `u` フロー関連で計6箇所が未翻訳（`✅ **{name}** の更新が完了しました` / `❌ Agent 更新に失敗しました` / `⚠️ Agent 更新がタイムアウトしました（5分）` / `Agent がオフラインです` / `タイムアウト` / `⚠️ この Agent は更新が必要です`）。後者2つは `checkAgentVersion()` の `reject(new Error(...))` で、`handleUpdate()` の英語の外枠（`❌ Version check failed: {error}`）に**日本語のまま埋め込まれる**という発見しづらい形だった

#### 対応
- 新しい単一情報源ヘルパーは作らず、既存パターンを使い分け:
  - **更新完了/失敗/タイムアウト通知**: `pendingUpdateNotify` Map に `language?: Language` を追加（`projectId` と同じ扱い）。`updateAgent(machineId, platform, chatId, projectId?, language?)` にシグネチャ追加。呼び出し元 `handleUpdate()` は既に持っている `lang` をそのまま渡すだけ
  - **バージョン確認のエラー文言**: `checkAgentVersion(machineId, lang = DEFAULT_CHAT_LANGUAGE)` にオプション引数追加。`auto-updater.ts` からの自動更新呼び出し（サーバーログ用途のみ）は引数省略で無変更
  - **旧 Agent へのプロンプト拒否**: `sendPromptToAgent()` 内に既にあった言語解決ブロック（UserSettings.language 補完、#316由来）を `outdatedAgents` チェックより前に移動しただけ。ロジックの重複は増やしていない
- `packages/shared/src/i18n.ts` に `update.completed`/`update.failed`/`update.timedOut`/`update.agentOffline`/`update.versionCheckTimeout`/`update.required` の6キー追加
- ビルド時に `AgentUpdateStatusPayload.error` が `string | undefined` で `tChat()` の `params` 型（`string | number`）と合わず型エラー→ `error ?? 'unknown'` で解消

#### スコープ外（意図的に見送り）
- ツール承認タイムアウトの deny 理由（`タイムアウト: ユーザーが応答しませんでした`、setTimeout 同期コールバック内で async 化が必要）
- FCM プッシュ通知文言（`fcm-service.ts` の `ツール承認待ち: {tool}` 等、モバイル通知ドメインとしてまとめて別対応が妥当）
- `testflight-manager.ts`、`command-handler.ts` の `handleModelList`/`handleTestflight`/`handleAskMember`/`handleTeamExec`（#316/#318/#319 から継続）

#### 変更ファイル
- `packages/shared/src/i18n.ts`（新規キー6個）
- `apps/server/src/services/agent-manager.ts`（`pendingUpdateNotify` 型変更、`updateAgent()`/`checkAgentVersion()`/`sendPromptToAgent()`/`handleUpdateStatus()` の計6箇所）
- `apps/server/src/services/command-handler.ts`（`handleUpdate()` の呼び出し2箇所に `lang` を渡す）

Agent（linux/macos/windows）のコード変更なし → 各マシンの `u` は不要。DB マイグレーション不要。`pnpm build` green、`grep -c 'require(' apps/web/dist/assets/index-*.js` が 0、`apps/server/dist/services/agent-manager.js` に対象の日本語リテラルが残っていないことを確認。**server 再起動が必要**（`pm2 restart devrelay-server`）。実チャットでの `u` 実機確認は未実施

### #319: 残りの日本語ハードコード文字列を一掃（agent-manager.ts / session-manager.ts / command-handler.ts / Agent 3OS ai-runner.ts） (2026-08-22)

#### 背景
- ユーザーがスクリーンショット付きで「細かいところがまだ日本語だねー」と再報告。具体例は `処理中`/`8秒経過`（進捗ボックス）と `対応済み`（Agreement ステータス）の2つ
- 調査の結果、**この2つは原因がまったく違う**ことが判明

#### 原因A（`処理中`/`8秒経過`）: コード修正は不要、サーバー再起動だけ
- `session-manager.ts` の `formatProgressMessage()` は #318 で既に `tChat()` 化済みだったが、稼働中の `devrelay-server` プロセス（pm2 起動 2026-08-22 09:27:35）が #318 のビルド（`session-manager.js` 09:42:24 / `i18n.js` 09:42:02）より **15分前** に起動しており、新コードを一度もロードしていなかった
- **これで通算3回目**の「ビルドしたのに直らない」再発（`pnpm build` は稼働中プロセスに影響しないため、サーバー再起動をユーザーが忘れると起きる構造的な罠）
- スクリーンショット中の `🔧 Using Bash...` / `📝 History: 30 messages` / `It's a git repository...` は英語化できており、#318 の Agent 側（`u` 済み）は正しく動作していることも確認できた

#### 原因B（`対応済み`）: 本当に未翻訳
- `agent-manager.ts` の `handleAiStatus()` が `broadcastToSession()` で直接ユーザーに送るメッセージで、#316/#318 が明示的に「未対応」と記録していた `agent-manager.ts` のメッセージ群そのものだった

#### 実装（Explore エージェントで棚卸しした約30〜35個のうち、chat に出るものを一括対応）
- **Phase 0（再発防止）**: `apps/server/src/index.ts` の起動ログに自身の dist ファイルの mtime を1行出力（`🏗️  build: ...`）。次回「まだ直ってない」と言われたら `pm2 logs devrelay-server` の1行で stale プロセスかどうか即判定できるようにした
- **Phase 1（`agent-manager.ts`、ユーザーの指摘そのもの）**:
  - `user-settings.ts` に `resolveSessionLanguage(sessionId): Promise<Language>` を新設（`prisma.session.findUnique` → `getUserSetting` → `isLanguage()` 検証 → 失敗時 `DEFAULT_CHAT_LANGUAGE`）。sessionId しか持たないハンドラ向けの単一情報源（#304/#306/#309 と同種の分散同期漏れ再発防止）
  - `handleAiStatus`（`agreement.upToDate`/`outdated`/`none` + `aiStatus.error`/`running`）、`handleStorageSaved`、`handleAiCancelled` を `tChat()` 化
- **Phase 2（既に `lang` を持っている箇所の低コスト対応）**:
  - `session-manager.ts`: `finalizeProgress()` の `'✅ 完了'`（`tracker.language` を使用）、`clearSessionsForMachine()` のオフライン通知（新設の `resolveSessionLanguage()` を使用）。さらに `startProgressTracking()` に #318 で直書きした言語解決ロジックを `resolveSessionLanguage()` に置き換えて単一情報源化
  - Agent 3OS（linux/macos/windows）`ai-runner.ts`: `summarizeCodexItem()` の残り3分岐（`command_execution`/`file_change`/`web_search`）を `tChat()` 化。`summarizeAtifEntry()`/`buildDevinStepSummary()` に `lang` 引数を追加し `{tool} を実行中` を `tChat()` 化（呼び出し元は同一関数内の `options.language ?? DEFAULT_CHAT_LANGUAGE` を伝搬）
- **Phase 3（`command-handler.ts` の高頻度パス、#316/#318 で2回見送っていたが `formatDuration` を直すなら結局触るため今回まとめて対応）**:
  - `formatDuration(ms, lang)` / `formatRunningCodeLines(info, lang)` にシグネチャ変更
  - `handleSession()`（未接続時のヘッダ・前回接続先・セッション取得失敗）、`handleBuild()`（ビルドログなし・プロジェクトなし・ヘッダ）を `tChat()` 化
- **今回スコープ外として明示的に見送ったもの**（透明性のため記録）:
  - `testflight-manager.ts`（19個以上）。低頻度機能な上、`CLAUDE.md`/rules のような**ディスクに書かれる AI 向け足場ファイル**の日本語テンプレートが混在しており、翻訳するとプロジェクト雛形の挙動自体が変わるため別途判断が必要。ユーザーとの相談の上 #320 として分離するか検討
  - Agent `ai-runner.ts` の `formatDevinToolLog()`（Devin バイナリの内部ログを日本語に変換する別機能）と、ファイル変更のライブ監視表示（`⏳ 📝 {f} を更新中...`）。いずれも #319 の対象（`summarizeCodexItem`/`summarizeAtifEntry`）とは別のコードパスで、今回の計画に含めていなかった

#### 変更ファイル
`packages/shared/src/i18n.ts`（新規キー30個弱）、`apps/server/src/services/user-settings.ts`（`resolveSessionLanguage` 新設）、`apps/server/src/services/agent-manager.ts`、`apps/server/src/services/session-manager.ts`、`apps/server/src/services/command-handler.ts`、`apps/server/src/index.ts`（Phase 0）、Agent 3OS（linux/macos/windows）の `ai-runner.ts`

#### 検証
- `pnpm build` green（shared/server/Agent 3OS/web 全て）
- `grep -c 'require(' apps/web/dist/assets/index-*.js` が 0（#310 再発防止チェック）
- 新設の `resolveSessionLanguage` / Phase 0 のビルド時刻ログ / 新規 i18n キーがすべて `dist/` にコンパイルされていることを確認
- DB マイグレーション不要
- **server 再起動 + 各マシン `u`（Agent 側 Phase 2 反映） + commit/push が必須**。実チャットでの最終確認（`e`/`u`/`s`/`b` 等）は未実施

---

### #318: 言語設定を英語にしてもチャットが日本語のまま問題（進捗表示 i18n + command-handler.ts 残り分） (2026-08-22)

#### 背景
- ユーザーが Settings → Language を English にしたのに、進捗表示（`🤖 処理中... / ⏱️ N秒経過 / 🔧 Bashを使用中...`）が日本語のままという報告（スクリーンショット添付）
- ユーザーの仮説は「`w` の会話が日本語だから？」だったが、これは誤り

#### 根本原因（2つ）
1. **サーバーが #316 のビルド以降一度も再起動されていなかった**: `devrelay-server` の pm2 起動が 2026-08-19 07:30、#316 のビルド成果物が 2026-08-20 20:21 で、稼働中のプロセスが #316 の i18n コードを一度もロードしていなかった。DB を実測し `UserSettings.language='en'` が正しく保存されていることを確認、WebUI 側の保存は問題なし。`pm2 restart devrelay-server` だけで `a`/`h`/`m`/`p`/`s`/`c`/`x`/`w` 等の大部分は解消する
2. **#316 が意図的にスコープ外とした箇所が実在した**: サーバーの進捗ボックス（`session-manager.ts`）と Agent のツール使用表示（`ai-runner.ts` 3OS）はサーバー再起動とは無関係に、コード自体が未翻訳のまま日本語ハードコードだった。ユーザーが実際に見ていた文言はまさにこの部分

#### 実装内容（コードレベルの対処）

**Phase 1（最優先・ユーザー報告の直接原因）**
- `packages/shared/src/i18n.ts` に `progress.*` キーを追加（`processing`/`elapsedSec`/`elapsedMin`/`usingTool`/`mcpTool`/`devinRunning`/`codexRunning`/`runtimeLimitSuffix`/`timeout`）
- `apps/server/src/services/session-manager.ts`: `ProgressTracker` に `language: Language` を追加。`startProgressTracking()` で `Session.userId` から `getUserSetting(userId, SettingKeys.LANGUAGE)` を1回だけ解決してトラッカーにキャッシュ（8秒ごとの更新では再クエリしない）。`formatProgressMessage(output, elapsedSeconds, language)` に引数追加し `tChat()` 化、`updateProgressMessages()`/`getActiveProgressForChatId()` の2箇所を更新。タイムアウトメッセージ（`⏱️ タイムアウト...`）も同様に `tChat()` 化
- `agents/{linux,macos,windows}/src/services/ai-runner.ts`: `sendPromptToAi()`/`sendPromptToAiSdk()`（linux/macos のみ、windows は SDK 不使用のため単一関数）内の「🔧 {tool}を使用中...」（Claude SDK ツール呼び出し表示、stream_event 形式含む）、Devin/Codex の30秒ハートビート（`⏳ Devin/Codex 実行中... (N秒経過/分経過 / 上限M分)`）、`summarizeCodexItem()` の MCP tool call 要約を `tChat(options.language ?? 'ja', ...)` に置換。#316 で配線済みの `options.language` をそのまま利用（再配線不要）

**Phase 2（残りのコマンド応答、`command-handler.ts`）**
- スコープを絞り「シンプルな静的テンプレートの関数」のみ対応: `handleLink`/`handleAgreement`/`handleLog`/`handleSummary`/`handleKill`/`handleUpdate`/`handleQuit`/`handleDisconnectRemote`
- `handleUpdate()` は #316 で追加済みだが未配線だった `update.*` キー群を実際に接続（配線中に `update.available` の絵文字が実装（`📦`）とカタログ（`ℹ️`）で不一致になっていたのを発見し `📦` に統一）
- **今回も見送り（未対応）**: `handleSession`/`handleBuild`（ループで動的組み立てされる複雑な文字列）、`handleModelList`/`handleModelSet`（モデルカタログ列挙ロジック）、`handleTestflight`+`getTestflightHelpText`、`handleAskMember`、`handleTeamExec` — いずれも複雑度・リスクの割に頻度が低いため、#316 Phase 3 と同じ判断基準で対象外とし、既知の制限として明記する

#### 検証
- `pnpm build` green（shared / server / Linux・macOS・Windows Agent / web すべて）
- `grep -c 'require(' apps/web/dist/assets/index-*.js` が `0`（#310 の再発防止チェック）
- 実チャットでの動作確認は未実施（server 再起動 + 各マシン `u` が必要なため）

#### デプロイ手順
1. `pm2 restart devrelay-server`（Phase 1-a のサーバー側進捗ボックス反映 + #316 の未反映分すべて解消）
2. 各マシンでチャットの `u`（Phase 1-b の Agent 側ツール使用表示反映）
3. commit + push 必要（Agent は `u` で `~/.devrelay/agent` を `git reset --hard origin/main` するため、push しないと届かない）

#### 既知の制限（引き続き未対応）
- `command-handler.ts` の `handleSession`/`handleBuild`/`handleModelList`/`handleModelSet`/`handleTestflight`/`handleAskMember`/`handleTeamExec` は日本語ハードコードのまま
- `agent-manager.ts` のエラーメッセージ、`testflight-manager.ts`、`natural-language-parser.ts` は #316 Phase 3 から引き続き未対応

DB マイグレーション不要。

---

### #316: 言語設定をチャット全体に適用する（サーバー／Agent の i18n 化, Phase 1〜3 一部） (2026-08-20)

#### 背景
- #312/#313 で WebUI をローカライズしたが、適用範囲は React 層の 93 キーのみだった
- ユーザーから「`w` コマンド、進捗表示、`a` の AI 選択は言語が変わるのか？」と指摘を受け調査した結果、サーバーのチャット応答・Agent の進捗表示・AI へ渡すプロンプトはすべて日本語ハードコードのままだったことが判明

#### 実装内容
- `packages/shared/src/i18n.ts`（新規）: `Language`型(`'en'|'ja'`)、`DEFAULT_CHAT_LANGUAGE = 'ja'`（**WebUI の既定 `'en'` とは非対称**。`UserSettings.language` 未設定時のみ `'ja'` にフォールバックすることで、既存ユーザーのチャットが突然英語化する破壊的変更を回避）、`isLanguage()`、`chatMessages` カタログ（`{param}` プレースホルダ対応の `tChat(lang, key, params)`）、`W_COMMAND_PROMPT_JA`/`W_COMMAND_PROMPT_EN` + `getWCommandPrompt(lang)`、`W_COMMAND_PROMPT_PREFIXES`（JA/EN 判定用プレフィックスのペア）を追加。`index.ts` へ明示的 named re-export（#309/#310 の教訓により `export *` は使わない）
- **Phase 1（サーバーのチャット応答）**: `command-handler.ts` の `getUserContext()` が毎回 `UserSettings.language`（`resolveChatLanguage()`）を解決して `context.language` にセット。`a`（`handleAiList`/`handleAiSwitch`）、`h`（`getHelpText(lang)`）、`m`/`p`/`s`/`c`/`x`/`w`/エラー応答等を `tChat()` 経由に置換
- `command-parser.ts`: `W_COMMAND_PROMPT` を `getWCommandPrompt(context.language)` 経由の `resolveWCommandPrompt()` に変更、`getHelpText(lang)` を en/ja 両対応に書き換え
- **#304 型の同期漏れ再発防止**: `w` 実行済み判定（`handleClear()` の BuildLog 検索、`handleExec()` の `isWCommand` 判定）は JA/EN どちらの言語で実行された `w` も検出できるよう `W_COMMAND_PROMPT_PREFIXES`（2要素）の `OR` 判定に拡張
- **Phase 2（Agent 進捗表示への配線・単一情報源方式）**: `packages/shared/src/types.ts` の `AiPromptPayload`/`ConversationExecPayload` に `language?: Language` を追加。`agent-manager.ts` の `sendPromptToAgent()`/`execConversation()` は #306 と同じ設計で、`language` 未指定時に内部で `getUserSetting(userId, SettingKeys.LANGUAGE)` を引いて補完（呼び出し元の渡し漏れ事故を防止）。Agent 3OS（linux/macos/windows）の `connection.ts` に `language` の型・伝搬（`handleAiPrompt`/`handleConversationExec`/retry 経路）を追加
- **Phase 3（AI 応答言語・簡略版）**: `ai-runner.ts` の `SendPromptOptions.language` が `'en'` のとき、`sendPromptToAi()` の冒頭でプロンプト末尾に "Respond to the user in English from now on" という短い指示を追加する方式を採用。当初プランの `output-collector.ts` の指示テンプレート（`DEVRELAY_RULES_TEMPLATE` 等、約170行×3OS）を丸ごと bilingual 化する案は**見送り**、デフォルトの `'ja'` 経路を1バイトも変更せずに済む低リスクな代替案とした

#### 未対応（既知の制限・今回のスコープ外）
- Agent 進捗表示（`⏳ 💻 コマンド実行中`、Devin/Codex の実行中表示、コンテキスト警告等）の文言自体は未翻訳のまま（`language` は配線済みだが `tChat()` 化は未実施）
- `command-handler.ts` の一部コマンド（`handleLink`/`handleAgreement`/`handleSession`/`handleBuild`/`handleLog`/`handleSummary`/`handleKill`/`handleUpdate`(`u`)/`handleQuit`/`handleModelList`/`handleModelSet`/`handleTestflight`+`getTestflightHelpText`/`handleAskMember`/`handleTeamExec`/`handleDisconnectRemote`）は日本語ハードコードのまま
- `agent-manager.ts` のその他のエラーメッセージ、`testflight-manager.ts`、`natural-language-parser.ts` は未対応

#### 検証
- `pnpm build` green（shared / server / Linux・macOS・Windows Agent / web）
- `apps/web/dist` の `require(` 混入チェック（#310 再発防止）で 0 を確認
- 実チャットでの動作確認は未実施（server 再起動 + 各マシン `u` が必要なため）

#### 反映手順
- Phase 1（サーバーのみ）: `pnpm build` → `pm2 restart devrelay-server`
- Phase 2/3（Agent 側）は上記に加えて commit + push + 各マシンで `u` が必要
- DB マイグレーション不要（`UserSettings` の汎用 KV を使うため）

---

### #315: Codex exec を全面 `danger-full-access` に統一 (2026-08-19)

#### 背景
- #314 では `w` コマンドのみ `danger-full-access` にしていたが、通常の exec でも git 操作やネットワークアクセスが必要なケースがあり、`workspace-write` の制約が実運用で障壁になっていた
- ユーザー判断で「exec 時はすべて `danger-full-access`」に統一（プランモードは従来どおり `read-only` を維持）

#### 実装内容
- Agent（Linux/macOS/Windows 3OS 共通）: `ai-runner.ts` の Codex サンドボックス分岐を簡素化。従来の `usePlanMode(read-only) → isWCommand(danger-full-access) → 通常(workspace-write)` の3分岐を `usePlanMode(read-only) → それ以外(danger-full-access)` の2分岐に変更
- `isWCommand` 分岐は不要になったが、サーバー側・共有型の `isWCommand` フィールドは残置（将来の用途や後方互換のため削除しない）
- Claude/Gemini/Devin には影響なし

#### 検証
- `pnpm build` green（shared / server / Linux・macOS・Windows Agent / web）

---

### #314: Codex CLI の `w` コマンドのみ `sandbox_mode="danger-full-access"` に切替 (2026-08-19)

#### 背景
- dangou-card（別プロジェクト）で Codex の `w` が `fatal: Unable to create '.git/index.lock': Read-only file system` で失敗する事例をユーザーが持ち込み調査
- 真因は Codex の `workspace-write` サンドボックスが `.git/` をハードコードで read-only にすること。`--add-dir` は `codex exec`（新規セッション）にのみ存在し `codex exec resume` には無いため、resume 経由で送られる `w` では使えない。SSH 経由の `git push` もネットワークサンドボックスで別途失敗しうる
- ユーザー判断で「`w` 実行時だけ `danger-full-access`」を採用（`--add-dir` への切替や Agent 側での git 分離実行などの代替案は不採用）

#### 実装内容
- サーバー: `apps/server/src/services/agent-manager.ts` の `execConversation()` に `isWCommand` 引数を追加。`apps/server/src/services/command-handler.ts` の `handleExec()` が `customPrompt` を `W_COMMAND_PROMPT` の前方一致（`W_PROMPT_PREFIX`）で判定し、`w` コマンド実行時のみ `isWCommand: true` を伝搬する
- 共有型: `packages/shared/src/types.ts` の `ConversationExecPayload` に `isWCommand?: boolean` を追加
- Agent（Linux/macOS/Windows 3OS 共通）: `connection.ts` の `handleConversationExec()`/`handleAiPrompt()` の型と伝搬経路に `isWCommand` を追加。`ai-runner.ts` の `SendPromptOptions` に `isWCommand?: boolean` を追加し、Codex exec のサンドボックス分岐を `usePlanMode(read-only) → isWCommand(danger-full-access) → 通常(workspace-write)` の3分岐に変更
- 通常の Codex exec（`w` 以外）は従来どおり `workspace-write` のまま。Claude/Gemini/Devin には影響なし

#### 検証
- `pnpm build` green（shared / server / Linux・macOS・Windows Agent / web）
- `apps/web/dist` の `require(` 混入チェック（#310 再発防止）も 0 を再確認
- 実チャットでの Codex `w` 実機確認は未実施（本機に Codex CLI はインストール済みだが、テスト用 git repo を汚さないため実行は見送り。コードレビューベースでの実装完了）

---

### #313: Settings を目的別の6タブUIへ再編 (2026-08-19)

- Settings の縦一列レイアウトを General / AI / Agent / Integrations / Organization / System の6カテゴリに分割
- 選択タブを `/settings?tab=<id>` に保持し、共有・再読み込みで同じカテゴリを開ける。General は既定のためクエリを省略
- 横スクロール対応のアクセシブルなタブバー（`tablist` / `tab` / `tabpanel`、左右矢印・Home・End操作）を追加
- 各カテゴリの内容はアンマウントせず `hidden` で切替。Agreement、Allowed Tools、APIトークン発行直後の表示など、未保存または一時的な画面状態をタブ移動で失わない

---

### #312: WebUI の英語／日本語ローカライズ基盤とアカウント別言語設定 (2026-08-19)

#### 実装内容
- `apps/web/src/contexts/LanguageContext.tsx` と型安全なメッセージカタログを追加。外部i18nライブラリは導入せず、英語（既定）・日本語を即時切替できるようにした
- Settings ページ先頭に Language プルダウン（English / 日本語）を追加。選択は `localStorage` にキャッシュし、既存の `UserSettings.language` にアカウント設定として保存するため、サインイン済みの別ブラウザでも復元される
- `document.documentElement.lang`、主要ナビゲーション、認証画面、通知バナー、Settings、主要ページ見出し、チャットの接続・入力・進捗表示を翻訳キーへ移行。日時表示も選択ロケールに追従する
- API の汎用設定更新エンドポイントで `language` の値を `en` / `ja` に検証。不正な既存値・未設定値は英語へ安全にフォールバックする。DBマイグレーションは不要

#### 検証
- `pnpm --filter web build` green
- `pnpm build` green（shared / server / Linux・macOS・Windows Agent / web）
- `pnpm --filter web lint` は既存の React Hooks / Fast Refresh ルール違反を含め失敗。今回追加した `LanguageContext` の Fast Refresh 指摘は局所的に抑制し、既存違反は変更していない

---

### #311: Codex モデルカタログを実機の正しい一覧に更新（GPT-5.6 追加 + 存在しない ID を削除） (2026-08-18)

#### 背景
ユーザーから「Codex に GPT-5.6 を記載できないか」という要望を受けて調査したところ、単に GPT-5.6 が欠けているだけでなく、#309 で実機確認せずに記載したカタログ自体が実際の Codex CLI（0.147.0）と食い違っていたことが判明した。

#### 真因
本機の Codex CLI が `~/.codex/models_cache.json` にモデル一覧をキャッシュしており、これが権威ある情報源（`slug`＝`-c model="..."` に渡す実 ID、`visibility`、`priority`＝表示順を保持）。実測の結果:
- 旧カタログの `gpt-5.3-codex`/`gpt-5.2-codex`/`gpt-5.1-codex-max`/`gpt-5.1-codex` の **4 モデルは実在しない**（0.147.0 のモデル一覧に存在しない）
- `gpt-5.6-sol`/`gpt-5.6-terra`/`gpt-5.6-luna`（GPT-5.6 系）と `gpt-5.4` が**欠落**していた
- CLI の実際の既定モデルは `gpt-5.5` ではなく `gpt-5.6-sol`（過去 codex セッションの rollout JSONL に `"model":"gpt-5.6-sol"` と記録されているのを実測確認）

#### 修正内容
- `packages/shared/src/constants.ts` の `AI_MODEL_CATALOG.codex` を `models_cache.json` の `visibility==='list'` なモデルに `priority` 昇順で差し替え（`codex-auto-review` は内部用のため除外）。#309 の設計により、この 1 箇所の修正が server（`l` コマンド）・WebUI（Settings ページ）の両方に反映される
- ユーザー可視のヘルプ文言・コメント中の例示 ID（`gpt-5.3-codex`）を実在する `gpt-5.6-terra` に置換（`command-handler.ts`, `command-parser.ts`, `user-settings.ts`, `README.md`）
- Devin カタログの `gpt-5.5`（fuzzy 名マッチで動作する）は本機に Devin CLI が未インストールで実機検証できないため変更せず

#### 検証
- `pnpm build` green
- `grep -c 'require(' apps/web/dist/assets/index-*.js` が **0**（#310 の再発防止チェックを継続実施）
- 新バンドルに `gpt-5.6-sol`/`gpt-5.6-terra`/`gpt-5.6-luna` が含まれ、`gpt-5.3-codex`/`gpt-5.2-codex`/`gpt-5.1-codex` が完全に消えたことをバンドル・リポジトリ全体（コメント除く）の両方で確認
- 実機の Codex/WebUI での目視確認・実際の応答確認はユーザー側の `pm2 restart devrelay-server` 後に実施予定

#### 今後の課題
手書きカタログは CLI のモデル更新のたびに陳腐化する。Agent が `models_cache.json` を読んでサーバーに報告し動的にカタログを構築する案が理想だが、Agent→server の新しい capability 報告経路が必要で規模が大きいため今回は対象外とした。また GPT-5.6 系は `low`/`medium`/`high`/`xhigh`/`max`/`ultra` の reasoning effort を選択できる（`-c model_reasoning_effort="..."`）ため、モデル選択とは別軸の設定として別途検討の余地がある。

---

### #310: 【#309 が引き起こした本番障害を修正】`app.devrelay.io` 全画面白画面バグ修正 (2026-08-18)

#### 背景
#309 で `apps/web/src/pages/SettingsPage.tsx` が初めて `@devrelay/shared`（CJS のみのビルド）に依存した際、シークレットウインドウ含め `app.devrelay.io`（Open Dashboard）が全画面真っ白になる本番障害が発生した。`devrelay.io`（LP）は無傷、`app.devrelay.io` のみ症状が出ていた。

#### 真因
`packages/shared/package.json` は `main: ./dist/index.js` のみで `exports`/`module` フィールドを持たない CJS 専用ビルド。pnpm workspace のシンボリックリンクは realpath 解決で `/opt/devrelay/packages/shared/dist` という **`node_modules` の外**のパスになるため、Rollup/Vite の `@rollup/plugin-commonjs` の `commonjsOptions.include`（既定 `[/node_modules/]`）に一致せず、**CJS が一切変換されないままバンドルに混入**した。結果、配信されたエントリチャンクのトップレベルに生の `require("./types.js")` 等が残り、ブラウザで `ReferenceError: require is not defined` が発生 → React が一切マウントされず画面全体が白くなった。

#309 実装当初は named import で `"AI_TOOL_NAMES" is not exported by ".../dist/index.js"` というビルドエラーが出ており、これを namespace import（`import * as devrelayShared from '@devrelay/shared'`）に変更して回避した。しかしこれは Rollup の**静的解析エラーを黙らせただけ**で、CJS が変換されていないという根本問題は解消しておらず、`pnpm build` が green になったことを「動作確認済み」と誤判定してしまっていた。

#### 修正内容
- `apps/web/vite.config.ts` に `resolve.alias: { '@devrelay/shared': '<abs path>/packages/shared/src/index.ts' }` を追加し、**TS ソースを直接 alias** することで CJS interop 自体の発生を回避（`packages/shared/src` は相対 import のみで外部依存ゼロのためブラウザ安全、型チェックは従来どおり `.d.ts` 経由で無影響、`apps/server`/`agents/*` は Node の CJS `require` のため無関係）
- `apps/web/src/pages/SettingsPage.tsx` の namespace import 回避策を通常の named import に戻した
- `packages/shared/src/index.ts` の説明コメントを実際の真因に沿って訂正（`export *` → named re-export の変更自体は将来 dist(CJS) を直接バンドルする経路への保険として維持）

#### 検証
- `pnpm build` green（モノレポ全体、変更範囲は `apps/web` + `packages/shared/src/index.ts` のコメントのみで `apps/server`/`agents/*` は無影響）
- `grep -c 'require(' apps/web/dist/assets/index-*.js` が **0** であることを確認（新バンドル `index-C2Z0I9aV.js`、旧・壊れたバンドル `index-7svDkYHO.js` から更新）
- `__esModule`/`__exportStar` マーカーも 0、`AI_MODEL_CATALOG` のモデル ID 文字列（`gpt-5.3-codex`）がバンドルに正しくインライン化されていることを確認
- Node の ESM `import()` によるスモーク評価で `require is not defined` が出ないことを確認（DOM 非依存の `document is not defined` のみ、想定内）
- `curl https://app.devrelay.io/` で Caddy が新バンドルハッシュを実際に配信していることを実測確認、`devrelay.io`（LP）が無傷であることも確認

`apps/web/dist` は gitignore 対象のため、障害発生前の正常なバンドルを git から復旧する手段は無く、前進修正 + 再ビルドのみが選択肢だった。

**教訓**: 「`pnpm build` が green」は「ブラウザで実際に動く」ことの証明にならない。ワークスペース内の CJS 専用パッケージへの依存を追加した後は、必ず生成物に `require(` 等の未変換コードが残っていないかを直接確認すること。

---

### #309: Plan/Exec モデル分離を codex/gemini/devin にも拡張 + WebUI 設定 (2026-08-18)

#### 背景
`claude_model_plan`/`claude_model_exec` によるプラン用・実行用モデルの分離機能は Claude 専用で、codex/gemini/devin では対応していなかった。加えて `agent-manager.ts` の model 補完ロジックが aiTool を見ず常に claude 用の設定キーを読んでいる潜在バグ（#306 と同型）があった。

#### 実装内容
- `packages/shared/src/constants.ts` に `AI_MODEL_CATALOG`（4 ツール × モデル候補）、`ModelOption`/`ModelSelectableAiTool` 型、`isUnsafeModelId`（危険文字チェック）、`isModelSelectableAiTool` を新設し、server（`command-handler.ts` の旧 `AVAILABLE_MODELS`）・web（`SettingsPage.tsx` の旧 `CLAUDE_MODEL_OPTIONS`）の重複定義を集約
- `apps/server/src/services/user-settings.ts` に `CODEX/GEMINI/DEVIN_MODEL_PLAN/EXEC` の `SettingKeys`（`<tool>_model_<mode>` 規則、DB マイグレーション不要）+ `modelSettingKey`/`resolveModelForTool` ヘルパを追加
- `apps/server/src/services/agent-manager.ts` の `sendPromptToAgent`/`execConversation` を aiTool 対応に修正（潜在バグ修正）
- `l` コマンドを拡張: `l codex`（ツール別一覧）/ `l codex:plan:gpt-5.3-codex`（ツール明示設定）、カタログ外 ID は警告付きで許可
- Agent 側（linux/macos/windows 3OS の `ai-runner.ts`）: codex は `-c model="..."`（`sandbox_mode` と同じ理由で `codex exec resume` に `-m` が無いため）、gemini は `-m`、devin は `--model`。`probeGeminiCapabilities()`/`probeDevinCapabilities()` を追加し `--help` プローブでキャッシュ、旧 CLI では引数を付けず劣化動作。`safeModelArg()` で危険文字を二重サニタイズ
- WebUI: `apps/web` に `@devrelay/shared` への workspace 依存を追加、`SettingsPage.tsx` を 4 ツール × plan/exec のセレクト（カタログ + カスタム入力）に拡張

#### 副次発見・修正
- Windows Electron GUI agent（`agents/windows`）は claude ですら `model` オプションが `SendPromptOptions`/`connection.ts` の payload 型に存在せず、plan/exec モデル分離が全く配線されていなかった（macos/linux は #251 で対応済みだったが windows だけ漏れていた）。`--model` 引数・`connection.ts` の `handleAiPrompt`/`handleConversationExec`/retry 経路まで追加し、claude 含む 4 ツール全てで windows でも動くようにした
- `apps/server/src/services/command-parser.ts` の AI ツール切替コマンド許可リストに `devin` が漏れていた 1 行バグを追加修正（#308 の修正漏れ）

#### 検証
- `pnpm build` green（`packages/shared` + `apps/server` + `apps/web` + Agent 3OS）
- codex は本機にインストール済みのため `l codex:plan:...` 等の動作確認が可能、gemini/devin は本機未インストールのため実機確認は未実施（コードレビューベース）
- **副作用として #310 の本番障害を誘発**（詳細は上記 #310 参照）。原因は本実装自体ではなく、web が shared に初依存した際の Vite ビルド設定の未整備

---

### #308: Codex CLI を Devin と同等の実運用レベルまで正式サポート (2026-08-17)

#### 背景
それまで `codex` は他ツール（aider 等）と同じ汎用フォールバック（`codex '<prompt>'` をシェル起動）で扱われており、Codex CLI が非対話モードを持つことを考慮していなかった。実際に実行すると対話 TUI が起動してハングし、事実上使用不能だった。

#### Phase 0: 前提環境の調査・修正（このサーバー機）
- `codex exec --json` 等の非対話実行には bubblewrap（`bwrap`）ベースのサンドボックスが必要
- Ubuntu 24.04 の `kernel.apparmor_restrict_unprivileged_userns=1` により、`bubblewrap` パッケージ導入後も `bwrap --unshare-user` が Permission denied で失敗（Ubuntu の bubblewrap パッケージは AppArmor プロファイルを同梱しないため）
- `/etc/apparmor.d/bwrap` に `userns,` を許可する最小プロファイルを作成し `apparmor_parser -r` で反映して解消（ユーザーに sudo 実行を依頼）
- 実機で `codex exec --json -c sandbox_mode="read-only" -` を実行し、JSONL イベント（`thread.started`/`item.completed`/`turn.completed`）とサンドボックス内実行成功を確認
- **フラグ挙動の実測確認**: `codex exec resume <thread_id>` には `-s/--sandbox` や `-C` が存在しないため、新規実行・resume 両方で `-c sandbox_mode="..."` に統一することでフラグ列を完全共通化できることを確認（設計判断の根拠）

#### 実装内容（`agents/linux` / `agents/macos` / `agents/windows` 共通、Devin と同一アーキテクチャ）
- **非対話実行**: `codex exec --json --skip-git-repo-check -c sandbox_mode="..." [-c approval_policy="never"] [resume <thread_id>] -`。プロンプトは常に stdin 経由（`-` を最後の引数に）。Windows の `cmd.exe` コマンドライン長上限（約8191文字）を回避するため、gemini/devin と同じ stdin 方式を採用し、argv には絶対に埋め込まない
- **権限マッピング**: plan モード = `-c sandbox_mode="read-only"`（CLI/サンドボックスレベルで書き込み不可を強制、プロンプト指示だけに頼らない）。exec モード = `-c sandbox_mode="workspace-write" -c approval_policy="never"`（全承認）
- **`-c` 統一の理由**: `-s/--sandbox` ではなく `-c sandbox_mode=` を新規／resume 両方で使うことで、`codex exec resume` に `-s` が無い制約を回避しつつフラグ列を共通化（Phase 0 で実測確認済み）。値は TOML パースされるため `sandbox_mode="read-only"` のように内側にダブルクォートが必要
- **JSONL イベントパース**: `thread.started`（セッション ID 取得・保存）、`item.completed`（`agent_message`/`reasoning` は本文表示、`command_execution`/`file_change`/`web_search`/`mcp_tool_call` は 10 秒スロットルで進捗表示）、`turn.completed`（`usage` を claude 互換キー（`input_tokens`/`output_tokens`/`cache_read_input_tokens`/`cache_creation_input_tokens`）にマップして DB 格納）、`turn.failed`（理由付きで完了通知）
- **セッション継続**: `codex exec resume <thread_id>` で継続。`.devrelay/codex-session-id` に保存、`x` コマンドでクリア（`session-store.ts` に `loadCodexSessionId`/`saveCodexSessionId`/`clearCodexSessionId` を追加、`connection.ts` の会話クリア処理から呼び出し）
- **resume 空振り対策**: resume した thread が出力ゼロで終了した場合、Devin と同じ設計でセッション ID を破棄し `resumeFailed` を立てて汎用リトライ（新規スレッド）に委譲
- **30秒ハートビート**: `⏳ Codex 実行中... (N秒/分経過)` を Devin と同じ 30 秒間隔で送信し、サーバー側 5 分無出力タイムアウトの誤爆を防止
- **capability プローブ**: `codex exec --help` の出力をキャッシュ付きでプローブし、`--json`/`resume` 未対応の旧バージョンでも安全に動作（`--json` 無効時は生テキストとして扱う）
- **Windows `.cmd` シム対応**: `config.aiTools.codex.command` はベアコマンド名（`'codex'`）で保存されるため、Windows では npm グローバルインストールが作る `codex.cmd` シムを実行する必要がある。agents/linux は `process.platform === 'win32'` で `shell` を条件分岐、agents/windows（Electron GUI、常に Windows 実行）は他ツールと同様に無条件 `shell: true`
- **ついでの1行バグ修正**: `apps/server/src/services/command-parser.ts` の AI ツール切替コマンド（`ai:<tool>` / `a <tool>`）の許可リストに `devin` が漏れていたため追加（`['claude','gemini','codex','aider']` → `+'devin'`）

#### 検証
- 3 エージェント（linux/macos/windows）+ server の `pnpm build` すべて green
- コンパイル済み `agents/linux/dist/services/ai-runner.js` を直接 import するスタンドアロンスモークテストで実機検証（このサーバー上でチャット経由の `u`/`a` 操作は本セッションから実行不能なため代替）：
  - plan モード: サンドボックス read-only を確認（プロジェクトディレクトリに `.devrelay/codex-session-id` 以外の書き込みなし）、応答正常受信、usage 正しくマップ
  - resume 継続性: 2ターン目で「先ほどの数字+1」を正しく回答（同一 `thread_id` を再利用）
  - exec モード: `hello.txt` の新規作成・書き込みが成功（workspace-write + 自動承認が機能）
  - `x` 相当（`clearCodexSessionId`）: セッションファイル削除を確認

#### 変更ファイル

| ファイル | 変更内容 |
|---------|---------|
| `agents/linux/src/services/ai-runner.ts` | codex 実行ブランチ・JSONL パース・ハートビート・resume 空振り対策・capability プローブ追加 |
| `agents/linux/src/services/session-store.ts` | Codex セッション ID 管理関数追加 |
| `agents/linux/src/services/connection.ts` | `x` コマンドで `clearCodexSessionId` 呼び出し追加 |
| `agents/macos/src/services/ai-runner.ts` | 同上（linux と同一実装） |
| `agents/macos/src/services/session-store.ts` | 同上 |
| `agents/macos/src/services/connection.ts` | 同上 |
| `agents/windows/src/services/ai-runner.ts` | 同上（`log.*` ロガー使用、Windows 固有スタイルに合わせて移植） |
| `agents/windows/src/services/session-store.ts` | 同上 |
| `agents/windows/src/services/connection.ts` | 同上 |
| `apps/server/src/services/command-parser.ts` | `ai:`/`a` コマンドの許可リストに `devin` 追加 |

#### 対象
Agent 3OS + server。DB マイグレーション不要。`pnpm build` green（server 再起動 + 各マシンで `u` が必要）。Linux で Codex を使う場合、ホスト側に bubblewrap サンドボックスが機能する環境（AppArmor 制限時は `/etc/apparmor.d/bwrap` プロファイル追加）が必要。

### #307: Agent 切断→再接続で `a` の AI ツール選択が claude に巻き戻るバグを修正 (2026-08-17)

- **症状**: lmis プロジェクトで `a 3`（Devin CLI）に切替 → Devin でプラン作成 → `e`/`exec` を送ったら Claude Code で実行された。その後 `a` を叩くと `1. Claude Code ✓ (default)` に戻っていた
- **誤仮説として最初に疑ったが違った点**: 「exec が AI ツールを取り違えた」のではない。サーバーログ（`sendToAgent: type=server:session:start` のタイムスタンプ）と DB（`Session.startedAt`）を突き合わせた結果、`e` を送る **21 分前**の時点ですでに新しい claude セッションが作られていたことが判明
- **真因（実測で確定）**: `a 3` 後に Windows Agent が一時切断（スリープ/NW断） → サーバーがオフライン検知でセッションを `ended` に → 再接続後、WebUI の `//connect` が `handleProjectConnect()` を呼ぶが、この関数は active セッションが無いと常に **`project.defaultAi`（=claude）で新規セッションを作成**していた（直前に `a` で選んだ値を見ない）。`a`（`handleAiSwitch`）は `Session.aiTool` のみ更新し `Project.defaultAi` を更新しないため、セッションが切れた時点で選択が失われる構造だった
- **潜在的な同型バグも合わせて発見・修正**（今回はまだ発現していないが #306 と同じ「渡し漏れ」パターン）:
  - `execConversation()` が Agent に `aiTool` を送っておらず、Agent 再起動で `sessionInfoMap` が消えていると `connection.ts` の `currentConfig?.aiTools?.default || 'claude'` に無条件フォールバックする
  - Agent からのプロジェクト同期（`agent-manager.ts` の `project.upsert`）が既存プロジェクトの `defaultAi` を Agent 側の値で毎回上書きしていたため、サーバー側で `defaultAi` を保存しても次の同期で巻き戻る
- **修正内容**（すべて #306 と同じ「単一情報源に補完ロジックを持たせる」方針）:
  1. `handleProjectConnect()`: active セッションが無い場合、同一 user+project+machine の直近セッション（status 問わず）の `aiTool` を継承。無ければ `project.defaultAi`。createSession/startAgentSession/表示名の 3 箇所を単一変数 `effectiveAi` に統一
  2. `handleAiSwitch()`: 成功時に `Session.aiTool` に加え `Project.defaultAi` も更新（ask/teamexec/MCP も選択に追従するように）
  3. `agent-manager.ts` のプロジェクト同期 upsert（2箇所）: `update` から `defaultAi` を除外（`create` の初期値としてのみ使用）
  4. `execConversation()`: 既存の `session.findUnique` の `select` に `aiTool` を追加し、`server:conversation:exec` payload に含めて Agent に伝搬（`ConversationExecPayload.aiTool` を shared types に追加）
  5. Agent 3 OS（linux/macos/windows）の `handleConversationExec()`: payload の `aiTool` を受け取り、`resolveEffectiveAiTool()`（#289 の未インストール時フォールバックを内包）経由で決定。sessionInfoMap に既存セッションがあっても、サーバーから届いた aiTool と食い違えば同期
- **変更ファイル**: `apps/server/src/services/command-handler.ts`, `apps/server/src/services/agent-manager.ts`, `packages/shared/src/types.ts`, `agents/linux/src/services/connection.ts`, `agents/macos/src/services/connection.ts`, `agents/windows/src/services/connection.ts`
- **DB マイグレーション**: 不要（スキーマ変更なし）
- **対象**: server + shared + Agent 3OS。`pnpm build` green（server 再起動 + 各マシンで `u` が必要）
- **教訓**: 「`a` で切り替えた」という操作ログだけでなく、切替後にセッションが一度でも切れた形跡（Agent disconnected）が無いかを先に確認すべきだった。実行結果の食い違いは実行経路そのものよりも「その前段でセッションが再生成されていないか」を疑う

### #306: ask/teamexec/MCP 経由でモデル指定が無視され `opus-4-6[1m]` に落ちるバグを修正 (2026-08-16)

- **背景**: `dangou-card` プロジェクトが `opus-4-8`/`sonnet-5` を設定しているのに `opus-4-6[1m]`（1M コンテキストβ、モデル表記が古い snapshot に化ける）を使っていると報告あり
- **誤診の経緯**: 当初「1ターンのライブコンテキストが 200K を超えると 1Mβへ自動昇格する」という claude ランタイム側の仕様と誤推測した（#305 として記録）。しかし決定的な反証が出た：クロスプロジェクト実行（`🔗 devrelay → dangou-card`）が **111.7K トークンしかないのに `opus-4-6[1m]`** だった。ピーク単発コンテキスト説では説明できない
- **真因**: 直接メッセージ・`x`(exec) は `command-handler.ts` が UserSettings（`claude_model_plan`/`claude_model_exec`）から `model` を解決して渡しているが、以下 4 経路は `model` 引数を渡していなかった：
  - `ask`（クロスプロジェクト質問）→ `agent-manager.ts:executeCrossProjectQuery()` → `sendPromptToAgent()`（4引数のみ、`model` なし）
  - `teamexec`（クロスプロジェクト実行）→ `agent-manager.ts:executeCrossProjectExec()` → `execConversation()`（5引数のみ、`model` なし）
  - MCP `submit_instruction()` → `mcp/tools.ts` → `sendPromptToAgent()`（`model` なし）
  - MCP `approve_implementation()` → `mcp/tools.ts` → `execConversation()`（`model` なし）
  - Agent 側 `ai-runner.ts` は `model: options.model` を無条件代入するため、`undefined` のまま SDK に渡ると Claude SDK が UserSettings を無視して自前のデフォルトモデルを選択する（1M コンテキストβ対応アカウントでは `opus-4-6[1m]`）
- **修正方針**: 呼び出し元 4 箇所に個別に `model` 引数を追加するのではなく、送信関数自身（`sendPromptToAgent`/`execConversation`）が `model===undefined` の場合のみ `getUserSetting()` で補完する単一情報源方式に変更。明示的に `model` が渡された場合（直接メッセージ・`x`）は従来どおりそちらを優先。将来増える新しい送信経路でも自動的に UserSettings が適用される
- **変更ファイル**: `apps/server/src/services/agent-manager.ts` のみ（`sendPromptToAgent`/`execConversation` の2関数）
- **対象**: server のみ（Agent/shared/WebUI/DB 変更なし）。`pnpm build` green
- **検証**: 修正前後で同じクロスプロジェクト経路（devrelay → dangou-card）を比較 — 修正前は `opus-4-6[1m]`(contextWindow=1,000,000)、修正後は設定どおり `opus-5`(contextWindow=200,000) を確認（DB `Message.usageData->modelUsage` 実測）
- **教訓**: モデル不一致の切り分けは「累積トークン量」ではなく「どの送信経路か」を先に疑うべきだった。#86→#90、#293→#304 と同型の「判定/送信ロジックの分散による同期漏れ」の再発

### #304: `w` 後に `x` すると「w コマンドを実行していません」と誤警告 (2026-08-16)

- **問題**: `w` を実行して完了させた直後に `x`（会話クリア）を送ると「⚠️ `w` コマンド（ドキュメント更新・コミット）を実行していません。」と誤警告が出る
- **原因**: `x` の警告判定（`handleClear()`、`command-handler.ts`）は BuildLog.prompt の前方一致で「そのセッションで `w` を実行したか」を見ているが、判定用ハードコード定数 `W_PROMPT_PREFIX = 'doc/changelog.md があれば'` が、#293（`w` 非 git 対応）で書き換えられた実際のプロンプト冒頭（`まず \`git rev-parse --is-inside-work-tree\` を実行して…`）と食い違っていた。`doc/changelog.md があれば` は今やプロンプトの中盤にしか現れないため `startsWith` が常に false になり、`w` を実行済みでも「未実行」と誤判定されていた。**#86→#90（2026-02-28）で一度直したのと同じクラスの同期漏れバグの再発**（`W_COMMAND_PROMPT` 変更時に判定側定数の追従を忘れる）
- **修正方針**: マジック文字列の二重管理をやめ単一情報源化。`command-parser.ts` の `W_COMMAND_PROMPT` を `export` し、`command-handler.ts` 側の `W_PROMPT_PREFIX` はそこから `.slice(0, 30)` で派生させる。以後 `w` プロンプトの冒頭を変えても判定側が自動追従し、3 度目の同期漏れを構造的に防止
- **変更ファイル**:
  - `apps/server/src/services/command-parser.ts` — `W_COMMAND_PROMPT` を `export const` に変更
  - `apps/server/src/services/command-handler.ts` — `W_COMMAND_PROMPT` を import し、`W_PROMPT_PREFIX` をハードコードから派生方式に変更
- **対象**: server のみ（Agent/shared/WebUI/DB 変更なし）。`pnpm build` green

### #303: ExitPlanMode 自己解除のハード封じ (2026-08-16)

- **背景**: mimamori-server（別プロジェクト）で、ユーザーが `exec` を送信していないにもかかわらず、Claude が実装・本番 DB への DELETE・pm2 restart まで実行してしまう事故が発生。ログ解析の結果、モデル自身が `ExitPlanMode` ツールを呼び、それが即座に承認されてプランモードが自己解除されていたことが判明
- **真因**: Agent SDK の `permissionMode: 'plan'`（＝ `claude --permission-mode plan` の SDK 版）自体は正常に機能しており、編集の抑止はできていた（ログでも Edit/Write は ExitPlanMode 呼び出し後にしか始まっていない）。問題は `ExitPlanMode` がプランモードの「正規の脱出ハッチ」であること。対話版 CLI ではモデルが `ExitPlanMode` を呼ぶと「この計画で進めますか？」と**人間に確認**し、承認して初めて解除されるが、DevRelay（SDK 版）はその人間確認の代わりに `canUseTool` を使っており、`ExitPlanMode` を他の非質問ツールと同様に無条件 `allow` していた（`skipPermissions`＝自動承認 ON の場合はさらに上流の分岐でも allow）。これによりユーザーの確認をすっ飛ばしてプランモードが解除され、以後の Edit/Write/Bash も同じ寛容な `canUseTool` で自動承認されていた
- **修正方針**: 既存の `disableAsk`（`AskUserQuestion` を `disallowedTools` で SDK レベルからツール除去する方式、canUseTool の deny より根本的）と同じパターンを採用。plan モード中は `ExitPlanMode` を `disallowedTools` に加えてモデルの手札から除去し、`skipPermissions` の分岐より上流で貫通不能にした。念のため plan モード `canUseTool` の先頭にも `ExitPlanMode` の早期 deny を残し、二重防御にしている
- **変更ファイル**:
  - `agents/linux/src/services/ai-runner.ts` / `agents/macos/src/services/ai-runner.ts`（SDK `query()` 版）— `disallowedTools` 構築を `disableAsk`・`usePlanMode` 合流方式に変更 + plan モード `canUseTool` に `ExitPlanMode` 早期 deny
  - `agents/windows/src/services/ai-runner.ts`（Electron GUI・CLI subprocess版。SDK の `canUseTool`/`disallowedTools` を持たない別実装）— `--permission-mode plan` 指定時に CLI フラグ `--disallowedTools ExitPlanMode` を追加し同じ方針を実現
- プランモード解除の経路は従来どおりユーザーの `e`/`exec`（`usePlanMode=false`）のみに一本化。プロンプトレベルの警告（`PLAN_MODE_INSTRUCTION` 等）はソフトガードとしてそのまま残し、三重防御構成にした
- **検証**: `pnpm build` で 3 エージェント + `apps/server` すべて型エラーなし（green）
- **スコープ外**: 本番 DB の DELETE が実際に発生した直接原因は「実装」ではなく、mimamori-server 側の統合テストが本番 `DATABASE_URL` を継承して実 DELETE を流した副作用（`feedback_execasync_env_isolation.md` の 2026-04-25 本体 DB wipe と同型）。テストの DB 隔離は mimamori-server 側の問題であり、本リポジトリでは対処不可

### #302: stale dist / 旧 Agent の可視化と自動更新の誤判定修正 (2026-08-14)

- **背景**: `doc/agent_noresponse_20260814.md`（無応答障害レポート）で、この機体の Agent が **2026-03-19 ビルドのまま5ヶ月間動き続けた**にもかかわらずサーバーが検知できなかったことが判明。無応答の直接原因（pm2 二重登録・自動更新スクリプトの kill 失敗）は外部対処で復旧済み・恒久修正コードも `3d6a6ee`(#297) 既存。本 #302 はレポート「未対処の課題」のうちコードで直すべき2点に対応
- **実データ確認**（psql）: 全32台が `localCommit=13c7446` のまま（`3d6a6ee` 到達0台）、3台（pixwriter/devrelay/tisa-mac）が `pending` 滞留中だった
- **課題1（誤判定の修正・核心）**: `auto-updater.ts:reconcileLastAttempt` の `if (localCommit === lastAttemptCommit && !runningCodeStale)` は、旧 Agent（#256以前）が送ってこない `runningCodeStale=undefined` を `!undefined=true` で「stale でない」＝成功と誤判定していた（5ヶ月見逃しの直接原因）。三値に分岐:
  - `false`（新Agentでビルド鮮度OK）→ 従来通り `success`
  - `true` → 成功にせず pending 継続（2hで `timeout:...`）
  - `undefined`（旧Agent・commitは一致）→ `lastAutoUpdateStatus='success:unverified'` で記録（確定させず可視化）
- **課題2（可視化）**: Agent は version-check で `runningCodeMtime`/`runningCodeStale` を送っていたが `persistVersionInfo` が DB に保存していなかった。`Machine` に `runningCodeMtime`(DateTime?) / `runningCodeStale`(Boolean?) の2カラムを追加し永続化 → `/api/machines` で返却 → Agents ページ Version 列に鮮度バッジ追加（赤「⚠ 再ビルド漏れ」= stale=true、グレー「ⓘ ビルド状態不明（旧Agent）」= mtime無し）
- **課題3（update.log）・課題4（pending滞留の確認）**: いずれも `3d6a6ee`(#297) で既に解決済み、または実データ確認で足りると判断し、コード対処なし
- **変更ファイル**: `schema.prisma`(+2カラム, `prisma db execute` で直接適用) / `agent-manager.ts`(persistVersionInfo) / `auto-updater.ts`(reconcileLastAttempt 三値化) / `api.ts`(/api/machines) / `web/lib/api.ts`(Machine interface) / `MachinesPage.tsx`(鮮度バッジ)
- Agent 側の変更なし（旧Agent は自分で `runningCodeMtime` を送れないため「自己更新のバグは自己更新では直せない」構造は残る。本対応は「旧Agentを旧Agentと可視化して人間の対処を促す」範囲）

### #300: トークン高止まり警告（プロジェクト横断トレンド → `w`/`x` を促す） (2026-08-14)

- **背景**: あるプロジェクト（dangou-card）が 1 ターン $4〜11・cache_read 4〜14M トークンを消費していた。ユーザーが昼過ぎに「ワークアップ」してから落ち着いた。今後はトークンが高止まりしたら自動で警告してほしい、という要望
- **調査で確定した重要事実**:
  - トークンは `Message.usageData`(jsonb)。1 会話の合計 = `input+output+cache_read+cache_creation`（Conversations の "Tokens" 列と同義）。大半は `cache_read_input_tokens`＝毎ターン読み直す累積コンテキスト
  - 既存 #291 の警告は**別物**（Agent 側 `connection.ts:maybeWarnContext`、1 セッションのコンテキスト使用率 85/95% で `x` を推奨・1 回のみ）。今回はプロジェクト横断の**トレンド**を見るため新規追加
  - **`w` は実際にはコンテキストをリセットしない**。`handleConversationExec` は exec マーカーを打つだけで Claude SDK の `claudeResumeSessionId` をクリアしない → resume 経路では cache_read は下がらない。実際に消すのは **`x`（clear）**。よって警告文は「`w` で記録・コミット → `x` で履歴クリア」の両方を促す
- **実装（server のみ・DB スキーマ変更なし・Agent 変更なし）**:
  - 新規 `apps/server/src/services/token-usage-warning.ts`: `extractTotalTokens()`（Conversations と同じ合算）、純関数 `evaluateTokenBloat()`（単体検証用に I/O 分離）、`maybeTokenBloatWarning(sessionId, currentUsage)`
  - **発火条件**（env で上書き可）: 直近 **3 会話がすべて 3000k(=300 万)以上**（連続）**または** 直近 **10 会話の平均が 2000k(=200 万)以上**（平均）。今回分はまだ未保存のため、DB から直近 `AVG_COUNT-1` 件を取り先頭に現在の usageData を足して判定
  - **クールダウン**: プロジェクト単位のインメモリ `Map<projectId, lastWarnedAt>` で 60 分（`DEVRELAY_TOKEN_WARN_COOLDOWN_MIN`）。プロセス再起動で消えてよい
  - **注入**: `agent-manager.ts:handleAiOutput`（isComplete 時。usageData も DB も揃う唯一の地点）で判定し、`session-manager` の新 `appendSessionContextInfo()` で `tracker.contextInfo` に追記 → 📊 Rate Limit 行と同じく DB 保存・各プラットフォーム配信の両方に一貫して前置される
  - env スイッチ: `DEVRELAY_TOKEN_WARN_DISABLED=1` / `_CONSEC_COUNT` / `_CONSEC_TOKENS` / `_AVG_COUNT` / `_AVG_TOKENS` / `_COOLDOWN_MIN`
- **検証**: `pnpm build` 成功。純関数 `evaluateTokenBloat` を 8 ケースで単体検証（連続発火 / 1 つ低い→非発火 / 平均境界 2000k 発火・1999k 非発火 / 件数不足→非発火 ほか）。**実 DB でドライラン**: dangou-card の肥大時間帯（cache_read 4〜14M）で WARN 発火、ワークアップ後の直近では非発火することを確認（読み取りのみ）
- **反映**: `pm2 restart devrelay-server`（DB 変更なし）

### #299: Agents ページに Agent のバージョン更新状態を表示 (2026-08-14)

- **背景**: Agents ページ（`MachinesPage`）に Name / Status / Projects / Last Seen しか無く、各 Agent が最新コード（git と同じ）かどうかを一覧で把握できなかった。#296 の自動更新導入後、「どの Agent がまだ古いか」を一目で見たいというユーザー要望
- **表示仕様**（`u` コマンドで出る git コミット日時を使用）:
  - **最新（local == remote）**: リモート（最新）のコミット日時を**緑**（`text-success`）で表示
  - **古い（local != remote）**: その Agent 自身（local）のコミット日時を**グレー**（`text-muted`）で表示
  - **未チェック / データ無し**: `—`（faint）
  - hover(title) で `ローカル <hash> (日時) / リモート <hash> (日時)` を表示（`u` と同じ情報）
- **実装の要**: version-check の結果 `AgentVersionInfoPayload`（`localCommit/localDate/remoteCommit/remoteDate/hasUpdate`）は、**接続時トリガー・sweep・手動 `u` の全経路が `handleVersionInfo()`（`agent-manager.ts`）に集約**される。ここは従来 promise を resolve するだけで DB 保存していなかったので、**1 箇所に永続化を足すだけで全経路をカバー**できた
- **変更**:
  - **DB**: `Machine` に `localCommit / localCommitDate / remoteCommit / remoteCommitDate / versionCheckedAt`（全 nullable）を追加
  - **server**: `handleVersionInfo` に `persistVersionInfo()`（fire-and-forget、resolve 挙動は不変。git `%ai` 形式をパースし不正なら null）。`/api/machines` の返却に上記 5 フィールド + 派生値 `upToDate`（`local && remote ? local === remote : null`）を追加
  - **web**: `Machine` 型にフィールド追加、`MachinesPage` の Projects と Last Seen の間に **Version 列**を追加して色分け表示。ページは既存の 5 秒ポーリングで自動反映
- **既知の制約**: `autoUpdate=false` の Agent は定期 version-check が走らない（auto-updater が早期 skip）ため、表示が「最後に手動 `u` した時点」で古くなりうる。開発リポ機（server 自身の `devrelay` 等）は local(dev)≠origin/main でグレー表示になるが、自動更新対象外なので実態として正しい
- **検証**: `pnpm build`（server + web）成功。実 DB で git `%ai` パース（`+0900` → UTC 保存、ブラウザ側 `toLocaleString` で JST 復元）・`upToDate` 派生・5 カラムの round-trip 書き込みを確認（トランザクションをロールバックし本番データは不変）
- **DB マイグレーション**: `ALTER TABLE "Machine" ADD COLUMN IF NOT EXISTS ...` を psql で直接適用 → `information_schema` で 5 カラム検証 → `prisma generate` → build
- **反映**: `pm2 restart devrelay-server`（**DB マイグレーション適用済み**）。既存 Agent のバージョン表示は、再起動後に各機が次に version-check される（接続時 / sweep / 手動 `u`）まで `—` のまま

### #297: 自動更新ロールアウトの停滞を解消 + 通知作成の破損文字列を修正 (2026-08-14)

- **背景**: #296 を 08:20 JST に反映して 5 時間経っても、32 台中 **2 台しか更新されていなかった**（success 1 / pending 4 / 未試行 27、うちオンライン 10 台）
- **原因 1（本丸：bake time とスイープ間隔の噛み合わせ）**: ログ上 `[auto-update:sweep] checking` が **0 件**＝スイープが一度も走っていなかった
  - `startAutoUpdateSweep()` は `setInterval(360min)` を登録するだけで**起動直後の初回実行がなかった** → 再起動 08:20 に対し初スイープは 14:20
  - 一方、再起動で全 Agent が 08:20〜08:22 に再接続し connect トリガーは全台発火したが、対象コミット 13c7446 のコミット時刻は 08:06。bake time 120 分の判定で**全台が `⏭ skip: bake time (94min < 120min)`**
  - bake が明ける 10:06 以降、接続を維持している Agent には connect も sweep も来ない → **デプロイのたびにロールアウトがスイープ間隔ぶん（最大 6 時間）丸ごと止まる構造**だった。実際に更新できた 2 台は、たまたま再接続を繰り返していたマシンのみ
- **修正 1**:
  - `startAutoUpdateSweep()` に**初回スイープ**を追加（既定 5 分後 / `DEVRELAY_AUTO_UPDATE_INITIAL_SWEEP_MIN`）
  - `DEFAULT_SWEEP_MIN` を **360 → 30 分**。bake（120 分）より十分短くすることで「bake 明けから最大 30 分で配布開始」になる。負荷は既存の同時実行 3 台・クールダウン 30 分で抑制済み
  - スイープ終了時に **`update=n, disable=n, skip=n (理由=件数, ...)` のサマリ 1 行**を出力（個別 skip 行がノイズに埋もれて切り分けできなかったため）
- **原因 2（pending の滞留）**: 更新送信後は `pending` のまま、次回 version-check まで誰も畳まない。3 台が 07:57 JST から `pending` で固まり、WebUI 上は「更新中」に見え続けていた
- **修正 2**: `reconcileLastAttempt()` で、2 時間以上 `pending` のままなら `timeout:<detail>` に落として可視化する。**試行回数は変えない**（`MAX_ATTEMPTS_PER_COMMIT` による暴走抑止＝ #256 対策はそのまま）
- **原因 3（通知が 60 回作成失敗）**: `Invalid prisma.notification.create()` / `unexpected end of hex escape` が 60 件。`session-manager.ts` と `notification-service.ts` の**二重の `slice(0, 200)`** が絵文字（サロゲートペア）を途中で切り、不正な UTF-16 を Prisma に渡していた。モバイルの通知一覧に 60 件が記録されないまま欠落していた
- **修正 3**: `packages/shared/src/text.ts` を新規追加（`truncateSafe()` / `stripLoneSurrogates()`。Node 固有 API 不使用）。`notification-service.ts` を `truncateSafe(body, 200)` + `stripLoneSurrogates(title)` に置換し、`session-manager.ts` 側の先行 `slice` は削除して切り詰め箇所を 1 つに統一
- **変更ファイル**: `apps/server/src/services/auto-updater.ts` / `notification-service.ts` / `session-manager.ts`、`packages/shared/src/text.ts`（新規）・`index.ts`。**DB スキーマ変更なし**（`lastAutoUpdateStatus` は既存 String カラムに `timeout:` を入れるだけ）
- **検証**: `pnpm build` 成功。**実 DB で原因 3 を再現確認**——旧 `slice(0,200)` は同一エラー（`unexpected end of hex escape`）で失敗、`truncateSafe` は INSERT 成功（トランザクションをロールバックして本番データは残さず、残存 0 件を確認）。`truncateSafe` は UTF-8 エンコードで置換文字（U+FFFD）を出さないことも確認。`evaluateAutoUpdateGates()` を 9 ケースで再検証し**判定は従来どおり**（update / bake / cooldown / disable / busy / 同時実行上限 / dev repo / 更新なし）
- **反映**: `pm2 restart devrelay-server`。DB マイグレーション不要、**Agent 側の `u` も不要**
- **教訓**: **安全ゲート（bake time）とリトライ間隔（sweep）は必ずセットで設計する**。「待たせるゲート」より「再挑戦の間隔」が長いと、待っている間にトリガーが尽きて仕組みごと沈黙する。加えて、DB へ書く文字列の切り詰めは**必ず 1 箇所に集約**する（`slice` の二重掛けはサロゲート分断の温床）

### #296: Agent 自動更新（サーバー主導・既定 ON・Agent 側の変更ゼロ） (2026-08-13)

- **背景**: Agent 更新は `u` → `u` の手動 2 段階のみで、32 台（online 12 / offline 20）を人手で回していた。更新漏れは実害を出しており、#256 の stale dist は Mac で約 3 ヶ月潜伏した。ユーザー要望「エージェントの自動更新は作れないか」「最初から ON にしたい」
- **方針転換（重要）**: 当初は Agent 内にスケジューラを置く設計だったが、**それだと自動更新を効かせるために全 32 台へ手動 `u` が必要**（ブートストラップ問題）で本末転倒だった。調査の結果、必要な部品は**すべてサーバー側にあり、今動いている Agent がそのまま応答できる**ことが判明: `checkAgentVersion()`（`agent-manager.ts:1339`）で `hasUpdate`/`isDevRepo`/`runningCodeStale` が取れ、`server:agent:update` を送れば Agent が git pull + build + restart する。**サーバーだけ直せば成立し、Agent 側の変更・一斉 `u` は不要**
- **実装（新規 `apps/server/src/services/auto-updater.ts`）**:
  - **トリガー 2 系統**: Agent 接続時（30〜120 秒のランダム遅延。オフラインだったマシンも次に繋がった時点で最新化）＋ 6 時間ごとのスイープ
  - **ゲート**（`evaluateAutoUpdateGates()` は I/O を持たない純粋関数として分離）: グローバル kill switch → マシン単位 `autoUpdate` → 開発リポ除外（`isDevRepo`。**省略する古い Agent は「開発リポ扱い＝更新しない」に倒す**）→ 更新の有無 → 同一コミット 2 回失敗で `disable` → 30 分クールダウン → **bake time 2 時間**（壊れたコミットを push しても直せば艦隊に配られない）→ 作業中（active セッションで AI 応答中、または直近 10 分にメッセージ）→ 同時実行 3 台。skip 時は必ず理由をログに出す
  - **更新後の照合（#256 対策）**: 更新を送る際に `lastAutoUpdateStatus='pending'` + 狙ったコミットを記録。再起動 → 再接続時のチェックで「`localCommit === 狙ったコミット` かつ `runningCodeStale === false`」なら success + 試行回数リセット。到達していなければ試行回数が積み上がり、2 回で **そのマシンの `autoUpdate` を false に落として `failed:stale-dist`** を記録（「更新できないのに 6 時間ごとに再起動し続ける」#294 型の暴走を防ぐ）
  - **通知**: チャットには流さず、サーバーログ + `Machine.lastAutoUpdate*` に記録して WebUI に表示（夜間通知を避ける）
- **DB**: `Machine` に `autoUpdate Boolean @default(true)` / `lastAutoUpdateAt` / `lastAutoUpdateCommit` / `lastAutoUpdateStatus` / `autoUpdateAttempts Int @default(0)` を追加。**既定 ON なので既存 32 台も自動で対象**
- **その他の変更**: `agent-manager.ts` に `updateAgentAuto()`（通知先を登録しない更新送信）と接続時トリガー（循環 import 回避のため動的 import）、自動起点の更新失敗を `Machine` に記録。`session-manager.ts` に `isSessionRunning()`（`progressTrackers` の有無）。`index.ts` で `startAutoUpdateSweep()`。`api.ts` に `GET/PUT /api/machines/:id/auto-update`（再有効化時は失敗カウンタもリセット）。WebUI は Agents ページにマシン別トグル＋「最終自動更新」表示、Settings ページに全台の kill switch（`auto_update_enabled`）
- **運用スイッチ（env）**: `DEVRELAY_AUTO_UPDATE_DRY_RUN=1`（判定だけしてログ出力）/ `DEVRELAY_AUTO_UPDATE_ONLY=<machineId>`（1 台に限定）/ `DEVRELAY_AUTO_UPDATE_DISABLED=1`（完全停止）/ `DEVRELAY_AUTO_UPDATE_BAKE_MIN` / `DEVRELAY_AUTO_UPDATE_SWEEP_MIN`
- **対象**: server 6 ファイル（`auto-updater.ts` 新規・`agent-manager.ts`・`session-manager.ts`・`user-settings.ts`・`index.ts`・`routes/api.ts`）+ web 2 ファイル + `schema.prisma`。**Agent（linux/macos/windows）変更なし**
- **DB マイグレーション**: shadow DB 破損で `prisma migrate dev` 不可 → psql で `ALTER TABLE ... ADD COLUMN IF NOT EXISTS` を直接適用 → `information_schema` で 5 カラムの存在・デフォルト値を検証 → `prisma generate` → ビルド（rules/project.md の既知手順どおり）
- **検証**: server / web ビルド成功。**ゲートを 11 ケースで単体検証**（全通過 / グローバル OFF / マシン OFF / 開発リポ / 更新なし / 同一コミット 2 回失敗→disable / 1 回目→update / クールダウン / bake time 未満 / 作業中 / 同時実行上限）→ 11/11 pass。DB で全 32 台が `autoUpdate=true` になっていることを確認
- **反映**: `pm2 restart devrelay-server`（**DB マイグレーション適用済み**）。**Agent 側の `u` は不要**。ubuntu-prod/devrelay（このリポジトリ＝開発リポ）は `isDevRepo` ゲートで対象外
- **教訓**: 自己更新の仕組みを Agent 側に足すと「その仕組みを配るための手動更新」が必要になる。**既存プロトコルで足りるならサーバー側だけで完結させる**のが正解。自動化には必ず「失敗したら自分で止まる」機構（試行上限 → 自動 OFF）を組み込む

### #295: ask / teamexec の宛先を「Team に事前登録したプロジェクト」だけに限定 (2026-08-13)

- **背景**: 宛先が実質「そのユーザーの全プロジェクト」になっており、一覧が見づらく誤爆の温床だった。実データはプロジェクト **330 件 / マシン 42 台**に対し Team 登録は 3 チーム 17 件。ユーザー要望「ask の list に出てくるのが登録エージェント配下のプロジェクト全部なのも問題。事前に登録しておけば事故もかなり減る」
- **原因（許可リストの仕組み＝ Team は既にあったのに、どこも強制していなかった）**:
  1. Agent スキル `ask.sh` は名前が members に無いと `/api/agent/inventory`（全 330 件）へフォールバックして解決していた（#294 で誤爆した経路そのもの）
  2. チャットの `ask`/`teamexec`（`command-handler.ts`）は `prisma.project.findFirst({ name, machine: { userId } })` で**全プロジェクトから先頭 1 件**。Team 判定も同名時の曖昧回避も無し
  3. サーバー API（`/api/agent/ask-member`・`/api/agent/teamexec-member`）は**所有者チェックのみ**で Team 登録を見ておらず、スキルを直しても素通しだった
- **修正A（サーバー・最終防衛線／`document-api.ts`）**: `checkCrossTargetAllowed()` を追加し両エンドポイントで強制。判定は `teamMember.count({ projectId: target, team: { members: { some: { project: { machineId } } } } })` で、**`/api/agent/members` の絞り込みと同形**＝「一覧に出るものだけが送れる」ことを保証。未登録なら **403** ＋ `buildUnregisteredTargetMessage()` が登録済み宛先一覧と「WebUI の Team ページで登録してください」を返す（#294 の `NO_RETRY_NOTE` も併記）
- **修正B（チャット側／`command-handler.ts`）**: `resolveCrossTargetByName()` を新設し `handleAskMember`/`handleTeamExec` の `findFirst` を置換。候補は「ユーザー所有 Team のメンバー」に限定し、**完全一致 > 部分一致**、複数一致なら候補一覧（プロジェクト名 + マシン名 + online）を返して中止（#294 で ask.sh に入れた挙動をチャットにも統一）
- **修正C（Agent／`skill-manager.ts` linux + macos）**: `ask.sh` の **inventory フォールバックを削除**（当てずっぽうに別マシンの同名プロジェクトを選ぶ経路を廃止）。未登録名なら送信できる宛先一覧＋登録依頼を出して exit 1。`--list` を**チーム別にグルーピング**し `プロジェクト名 (マシン名) [online/offline]`、自マシンは `[自マシン]`、**同名メンバーには `⚠️ 同名あり: --machine 指定が必要`** を表示。SKILL.md に「宛先は Team 登録されたものだけ。勝手に別プロジェクトへ送り直さずユーザーに登録を依頼する」を追記
- **設計判断**: 新しいフラグやテーブルは追加せず**既存の Team/TeamMember と WebUI（`TeamPage.tsx` + `/api/teams`）をそのまま許可リストとして使う**。同一マシン上の別プロジェクトも登録必須（31 プロジェクト載ったマシンがあり無条件許可ではノイズが戻る）。**移行措置**として Team を 1 つも作っていないユーザーのみ従来どおり全許可＋ログ警告（Team を 1 つ作った時点で厳格モードに切替）
- **対象**: `apps/server/src/routes/document-api.ts`・`apps/server/src/services/command-handler.ts`・`agents/{linux,macos}/src/services/skill-manager.ts`（4 ファイル）+ changelog.md + README.md + rules/project.md。**shared / DB / schema.prisma / WebUI 変更なし。DB マイグレーション不要**（既存 Team/TeamMember を参照するだけ）
- **検証**: server / agent(linux) / agent-macos の 3 ビルド成功。**許可判定を実データで検証**（uso8m 発 → PixBlog Team の 10 件、x220/devrelay 発 → DevRelay Team + mimamori の 7 件に一致。330 件から激減）。`checkCrossTargetAllowed` の 3 分岐を実 DB で確認（登録済み=allowed / 未登録=denied / Team 未作成ユーザー=legacy 通過）。**スキルは dist から `ask.sh` を抽出し curl をスタブして実機検証**: `--list` のチーム別表示・同名 ⚠️・`[自マシン]`、未登録名は **inventory を呼ばず**（叩いたのは `/api/agent/members` のみ）案内して exit 1、同名は `--machine` 必須、登録済み一意名は従来どおり送信（linux/macos 両方）
- **反映**: **`pm2 restart devrelay-server` 要**（修正 A・B）＋ 各マシンで `u`→`u`（修正 C）
- **教訓**: 「許可リストの仕組みがある」ことと「許可リストが強制されている」ことは別。**一覧 API と許可判定を同じクエリ形にする**と「見えているものだけが送れる」が保証でき、フォールバック経路（inventory）は許可リストを無効化するので残してはいけない

### #294: teamexec の無限ピンポン（暴走）を止める — ホップ制限・マシン横断レート制限・宛先解決の厳格化 (2026-08-13)

- **症状**: 2026-08-13 08:48（JST）、dangou-card で `e`(exec) 送信後にプロジェクト間の実行依頼（teamexec）が無限ループ。5 分後に「⏱️ タイムアウト: エージェントから応答がありませんでした」表示。uso8m 上に `claude` プロセスが最大 13 個（各 ~220MB、計 ~2.8GB）＋ `ask.sh` 36 個が滞留。ユーザー報告「dangou-card で投げた指示が暴走しているっぽい」
- **実態（DB の `Message.sourceProjectName` でホップ追跡して確定）**: dangou-card（ubuntu-prod/uso8m）→ **pixblog @ DESKTOP-Q43QT7L/fwjg2**（Windows PC）に「本番 DB で `UPDATE posts ... WHERE id=213`」を依頼 → Windows には `sudo -u postgres psql` が無く実行不能 → **同じ依頼を dangou-card へ送り返す** → dangou-card は文面を変えて再送。08:58〜09:06 の 8 分で 30 ホップ超（`BuildLog` が pixblog/dangou-card 交互に発番）、その後 wprewriter-agent へ飛び火
- **根本原因 1（ループ検出が同一マシン限定）**: `apps/server/src/routes/document-api.ts` の既存ガードは `targetProject.machine.id === auth.machineId` の時だけ動作。今回は uso8m ⇄ Windows の**マシンをまたぐ往復**のため一度も発火しなかった
- **根本原因 2（ホップ数の制限が無い）**: teamexec で起動されたセッション（`teamexec_*`）の中からさらに teamexec を発行できた。受け手が「自分にはできない」と判断して**転送し返す**と A→B→A の無限ピンポンになる
- **根本原因 3（宛先解決が「最初の部分一致」）**: `agents/{linux,macos}/src/services/skill-manager.ts` の `ask.sh` 生成部の jq が `[...] | first | .memberProjectId` で**先頭 1 件を黙って採用**。`pixblog` という名前のプロジェクトは 16 台に存在し、本番 DB のある `x220-158-18-103/pixblog` ではなく Windows PC の pixblog が選ばれた。フォールバック先 `/api/agent/inventory` はマシン単位にしか `online` を持たず、jq のフラット化で機械情報が落ちていた
- **修正A（サーバー・本命／`document-api.ts`）**: (1) **ホップ制限** — `findInflightTeamExec()` で発信元マシンに実行中（65 分窓）の `teamexec_*` セッションがあれば 429 で拒否＝転送ホップを構造的に禁止。(2) **マシン横断のレート制限** — 同一ターゲットへ 5 分で 5 件以上、ユーザー全体で 5 分に 12 件以上なら 429（既存の同一マシン 3 回ガードは温存）。ask（読み取り専用）にも緩い閾値（ターゲット 8／ユーザー 20）を追加、ただし**ask の転送ホップはブロックしない**（B が C に事実確認する正当な用途があるため）。(3) 全ての 429 文面に共通注記 `NO_RETRY_NOTE`「同じ依頼を文面を変えて再送しないでください」を付与（今回 AI が再送でガードを回避したため）
- **修正B（サーバー・後始末／`index.ts`）**: 起動時に `teamexec_`/`crossquery_` かつ `status='active'` のセッションを `ended` に一括更新。これらは HTTP リクエストの生存期間しか意味を持たず、取り残されると (1) のホップ判定が誤検知する（事故後に 13 件が active のまま残っていた）
- **修正C（Agent／`skill-manager.ts` linux + macos）**: `ask.sh` の宛先解決を**完全一致 > 部分一致 → online > offline → 同一マシン**の優先順に変更し、**絞り込んでも複数残る場合は自動選択せず候補一覧を出して exit 1**。`--machine <マシン名>` オプションを追加。inventory フォールバックはマシンの `online`/`machine` をプロジェクトへ畳み込んでから絞り込む（linux のみ・macos は元々 members のみ）。SKILL.md に「失敗しても再送しない／teamexec で受けた作業を転送しない」「`--machine` の使い方」を追記
- **対象**: `apps/server/src/routes/document-api.ts`・`apps/server/src/index.ts`・`agents/{linux,macos}/src/services/skill-manager.ts`（4 ファイル）+ changelog.md + README.md。**shared / DB / schema.prisma / WebUI 変更なし。DB マイグレーション不要**（既存カラム `Session.userId`/`projectId`/`startedAt` の count のみ）。`agents/windows` に `generateAskScript` は存在せず対象外
- **検証**: server / agent(linux) / agent-macos の 3 ビルド成功。dist に `Team exec hop blocked` ×1・`Team exec rate limit (target/user)` ×各1・`Cross-query rate limit` ・`stale cross-project session` ×1 を確認。**生成される ask.sh を dist から抽出して実機検証**: `bash -n` 構文 OK（linux/macos 両方）、jq 絞り込みを 5 ケース（曖昧／`--machine` 指定／一意名／完全一致優先／該当なし）で確認、さらに curl をスタブして**事故シナリオを再現** → 「'pixblog' に一致するプロジェクトが 2 件あります」と候補一覧を出して送信せず終了、`--machine x220-158-18-103/pixblog` 指定時のみ正常送信することを確認
- **反映**: **`pm2 restart devrelay-server` 要**（修正 A・B が有効化。再起動は進行中の teamexec HTTP を切断するためサーキットブレーカーとしても働く）。修正 C は各マシンで `u`→`u`（Agent 更新）が必要
- **教訓**: エージェント間の依頼転送は「同一マシン内ループ」だけ塞いでも不十分で、**A→B→A のマシン跨ぎ往復**が残る。ホップそのものを禁止する（深さ 1 に固定する）のが最も確実。加えて、AI は 429 やエラーを**文面を変えた再送**で回避しようとするため、エラー文面に「再送するな・ユーザーに報告せよ」を明記する必要がある。同名プロジェクトが複数マシンにある環境では「先頭一致を黙って採用」は誤爆時に暴走の起点になる

### #293: `w` コマンドを非 git ディレクトリでも実行可能に（コミットはスキップしドキュメント更新のみ） (2026-08-12)

- **症状**: Devin CLI しか入っていない端末でお試し利用中、会話が 100 件を超えたので `w`（ラップアップ）を送信したところ、「git リポジトリではないからコミットできません」で終了し、**MEMORY.md / README.md の更新も行われなかった**。ユーザーの要望「git リポジトリではない場合は MEMORY.md・README.md を更新する感じにできる？ ほかの md も更新（無ければ作成）できれば」
- **原因（コードで確定）**: `apps/server/src/services/command-parser.ts` の `W_COMMAND_PROMPT` が「まず `git status` / `git diff` で未コミットの変更を確認 → 変更があればドキュメント更新 → コミット＆プッシュ」という **git リポジトリ前提の一本道**だった。非 git ディレクトリでは冒頭の git 確認で詰まり、後段のドキュメント更新まで到達しない。#288 で追加した「変更ゼロなら空振り報告して終了」のガードも git 前提のため、非 git 側には受け皿が無かった
- **修正**: `W_COMMAND_PROMPT` を冒頭の `git rev-parse --is-inside-work-tree` 判定による 2 分岐に書き換え
  - **【git リポジトリの場合】**: 現行文面をそのまま維持＝**挙動不変**（`git status`/`git diff` 確認 → コミット対象ゼロなら「コミット対象の変更はありません」で終了（#288 のガード）→ 変更があれば doc/changelog.md・rules/project.md・CLAUDE.md・MEMORY.md・README.md を更新してコミット＆プッシュ）
  - **【git リポジトリでない場合（git コマンド自体が失敗する場合を含む）】**: コミット・プッシュは一切行わず、git のエラーは無視。`git diff` が使えないため**今回の会話履歴と現在のディレクトリ内容**から作業内容を把握し、README.md（無ければ新規作成：概要・使い方・構成）と MEMORY.md（無ければ新規作成：日付つき作業メモ・決定事項・引き継ぎ）を更新。doc/changelog.md・CLAUDE.md・rules/project.md 等の他の .md は**既に存在する場合のみ**更新。記録すべき作業が無ければ「記録する変更はありません」で終了（非 git 側にも空振りガードを用意）。最後に「git リポジトリではないためコミット・プッシュはスキップしました」＋更新ファイル一覧を報告
- **設計判断**: 新規作成は **README.md と MEMORY.md のみ**に限定（doc/changelog.md や CLAUDE.md まで無条件生成すると、試用中のディレクトリに規約ファイルが増えてノイズになるため。既存なら更新する）。git 側の文面は 1 文字も変えず、既存プロジェクトの `w` 挙動と #288 の空振りガードを壊さない。Agent 側（connection.ts / ai-runner.ts）には手を入れず**サーバーのプロンプト文字列だけで完結**させ、お試し端末に `u` を打たせずに済むようにした
- **対象**: `apps/server/src/services/command-parser.ts`（1ファイル）+ changelog.md + README.md（Commands 表の `w` 行）。`W_COMMAND_PROMPT` は #288 で定数化済みのため、`parseCommand()` Step 0.6 と `parseShortcut()` の `case 'w'` の**両経路に定数 1 箇所の修正で反映**。**Agent / shared / DB / schema.prisma / WebUI 変更なし。DB マイグレーション不要**。`pnpm --filter @devrelay/server build` 成功、dist に `git rev-parse --is-inside-work-tree` ×1・`コミット・プッシュはスキップしました` ×1・`記録する変更はありません` ×1・`コミット対象の変更はありません` ×1 を確認
- **反映**: **`pm2 restart devrelay-server` 要**（Agent 再起動不要＝お試し端末側の `u` は不要）
- **教訓**: `w` のようなワンショット exec プロンプトは、前提（git 管理下であること）が崩れた環境で「前提チェックで止まって本来やりたかった作業まで到達しない」形で失敗する。前提を冒頭で判定させて分岐を用意し、**どちらの分岐にも「対象が無ければ推測せず終了」のガードを置く**のが正解

### #292: Claude SDK 実行で「ごくまれに応答が帰ってこない」問題の修正（result 直後に完了シグナル送信） (2026-08-08)

- **症状**: MURATA_K 機（`agents/linux` ビルドを Windows で実行＝`[claude/sdk]` ログ構成）で、ごくまれに「実行は終わっているのに応答が返ってこない」。Discord/WebUI は `⏱️ タイムアウト: エージェントから応答がありませんでした（5分経過）` を表示するが、agent.log には成功ログが残る。ユーザー報告「最近、ごくまれに帰ってこないことがある。ログ見ると終わってそうじゃない？」
- **原因（agent.log とコードで確定）**: agent.log に `[claude/sdk] ✅ Complete (138190ms)` → `Context: 2812K / 1000K tokens (281%)` → `💾 Usage data captured` の**直後にログが完全停止**（「Process exited」も完了シグナルログも無し）。`sendPromptToAiSdk`（`agents/{linux,macos}/src/services/ai-runner.ts`）は Claude Agent SDK の `query()` を `for await` で回すが、`m.type === 'result'`（stream-json の**終端メッセージ**）ハンドラは `✅ Complete` ログと usage/context 抽出のみで、**完了シグナル `onOutput('', true)` を送っていなかった**。完了シグナルは**ループが自然終了した後**にしか送られない設計。ところが 281% という異常なコンテキスト超過時などに、**`result` 送出後に SDK ジェネレータ（cli.js 子プロセス）が終了せず `for await` が返ってこない**ことがあり、完了シグナルがループ後まで到達せず → connection.ts が `isComplete=true` を受け取れず → サーバーへ最終メッセージが届かず → 5 分後に `session-manager.ts` の `PROGRESS_TIMEOUT` がタイムアウト表示。「ログでは終わってそうなのに帰ってこない」と完全一致
- **修正（本命）**: `result` は終端メッセージなので、**ループ後まで待たず `m.type === 'result'` ハンドラの中で完了シグナルを送って `return` する**。これによりジェネレータがその後ハングしても応答が確実にサーバーへ届く。resume 失敗時（`result.resumeFailed === true`）は完了を送らず `return`（#291 の retry 経路＝`composeFullPrompt(true)` 再送に委ねる）。それ以外は `fullOutput.length === 0` で `(No response from AI)`、それ以外は空文字を `onOutput(..., true, usageData)` で送信し `return`
- **二重送信防止**: 関数スコープに `let completionSent = false` を追加。result ハンドラで送信したら `completionSent = true`、ループ後の既存の完了送信ブロックを `if (!completionSent)` でガード（稀に result が来ずループが自然終了するケースのフォールバックとして温存＝挙動不変）
- **設計判断**: `for await` 内の `return` は `iterator.return()`（ジェネレータ後始末）を await するが、完了シグナル `onOutput('', true)` は return より前に実行済みなので、後始末がハングしても応答配信はブロックされない。AbortController による cli.js 強制 teardown は「配信保証」を優先し今回スコープ外（必要なら次段）。サーバー側 `PROGRESS_TIMEOUT` 延長は対症療法のため不採用
- **対象**: `agents/{linux,macos}/src/services/ai-runner.ts`（2ファイル）+ changelog.md + README.md。**windows は Electron GUI 専用で SDK 経路を持たず spawn のみ＝対象外**（今回の障害機は windows パッケージではなく linux ビルドを Windows で動かしている点に注意）。**サーバー / shared / DB / schema.prisma / WebUI 変更なし。DB マイグレーション・サーバー再起動不要**。`pnpm --filter @devrelay/agent build` + `@devrelay/agent-macos build` 成功、両 dist に `completionSent` ×23・`Completion sent from result handler` ×1 を確認
- **反映**: **Agent のみ、サーバー再起動不要・DB マイグレーション不要**。MURATA_K 機など `agents/linux`/`agents/macos` 対象マシンで `u`→`u`。既にタイムアウト表示済みのセッションは復旧不可＝新規に投げ直しが必要（本対策は次回以降の再発防止）
- **教訓**: stream-json の `result` は終端メッセージ。完了シグナルを「ループ後」でなく「result 受信時」に送れば、ジェネレータがその後ハングしても応答が届く。`✅ Complete` ログ後に「Process exited」も完了ログも無いのは「result 送出後にジェネレータが return しない」サイン。異常な高コンテキスト（>100%）は cli.js のハングを誘発しうる

### #291: exec セッション破棄でプランを失う問題の対策（プラン再注入 + コンテキスト予兆警告） (2026-08-01)

- **症状**: MURATA_K 機の Windows Agent で大規模 exec（tomcat-compat: 約34ファイル生成）実行中、18:16 に `exec` 送信後、18:21 に「プランの内容が見当たりません／どのプランに従って実装すればよいか教えてください」で停止し、そのまま1時間以上ユーザー入力待ちで放置された
- **原因（agent.log で確定）**: (1) exec 中にコンテキストが `Context: 1154K / 1000K tokens (115%)` と **1M 上限を突破** → Claude API が `400 "Output blocked by content filtering policy"` を返した（上限付近で会話が劣化し、プラン提示メッセージが「e または exec をお待ちしています」を3回反復していたのが兆候）。(2) DevRelay の「セッション失敗時は `--resume` を捨てて新規再試行」リカバリが発火（`resumeFailed=true` → `Cleared Claude session ID` → `Retrying without --resume`）。(3) **決定的原因**: exec 時は Claude SDK + 有効な `claudeResumeSessionId` があるため `connection.ts` の `needsHistoryInPrompt=false` になり、**プランは fullPrompt に入らず `--resume` の中だけ**にあった。retry は resume を捨てつつ**同じプラン無しの fullPrompt を再送**したため、新セッションはプランを失って停止した（クラッシュではなくブロック）
- **修正A（プラン再注入・本命）**: fullPrompt 構築を各 connection.ts 内のローカルヘルパー `composeFullPrompt(includeHistory: boolean)` に切り出し。通常実行は従来どおり `composeFullPrompt(needsHistoryInPrompt)`（挙動不変）だが、`if (aiResult.resumeFailed)` の retry ブロックで **`composeFullPrompt(true)` を使い、exec マーカー直前のプランを含む会話履歴（既存 `getConversationContext` + `includePlanBeforeExec`）を再注入**してから `sendPromptToAi` に渡す。これで resume 破棄後の新セッションでもプランを保持。retry プロンプトサイズを agent.log に出力（`Retry prompt size: N chars`）
- **修正B（コンテキスト予兆警告）**: 各 connection.ts に定数 `CONTEXT_WARN_THRESHOLD = 85` / `CONTEXT_HARD_THRESHOLD = 95` を追加し、既存だが未配線だった `isContextWarning` を配線。`aiResult`（および retry 後の `retryResult`）の `contextUsage` を評価し、85% 超で「⚠️ コンテキスト XX%。作業状況を CLAUDE.md に記録し、`x` で履歴クリアを推奨」を、95% 超で「⚠️ コンテキスト XX%（上限間近）。今すぐ `x`」を `agent:ai:output`（isComplete:false）でユーザーへ送信。`SessionInfo.contextWarned` フラグで閾値超えは1回だけ送信（スパム防止）、閾値未満に戻ると解除して再警告可能に
- **設計判断**: Claude Agent SDK に履歴圧縮 API は無い（`maxTurns` は打ち切りのみ）ため、中途の自動履歴クリアは作業文脈を壊す。B は「警告＋`x` 誘導」を実体とし、SDK ネイティブ auto-compact は採用しない。content-filter 400 の専用分岐（C）は今回スコープ外（B の早期警告で 115% 到達前に `x` できるため実害はほぼ回避）
- **対象**: `agents/{windows,linux,macos}/src/services/connection.ts`（3ファイル）+ changelog.md + README.md。各 OS の `output-parser.ts` の `isContextWarning`/`ContextUsage` を import して使用（**関数は既存、変更なし**）。**サーバー / shared / DB / schema.prisma / WebUI 変更なし。DB マイグレーション・サーバー再起動不要**。`pnpm --filter @devrelay/agent build` + `@devrelay/agent-windows` + `@devrelay/agent-macos` 全成功、3 dist に `composeFullPrompt` ×4・`Retry prompt size` ×1・`Context warning sent` ×1 を確認
- **反映**: **Agent のみ、サーバー再起動不要・DB マイグレーション不要**。対象マシン（MURATA_K 機など）で `u`→`u`。事故を起こしたセッションは既にプラン文脈を失っており復旧不可＝新規に plan からやり直しが必要（本対策は次回以降の再発防止）
- **教訓**: `--resume` 依存の初回 exec ではプランが Claude セッション内にしか無く、retry で resume を捨てるとプランごと失う。retry は「resume 前提の履歴なし fullPrompt を使い回す」のをやめ、履歴（プラン）を含めて組み立て直すのが正解。1M コンテキスト上限突破は content-filter 400 → セッション破棄の連鎖を招くため、閾値超えで `x` を促す予兆警告が有効

### #290: macOS Agent インストーラの sed エラー修正（BSD sed 非互換） (2026-08-01)

- **症状**: tisa の Mac で `scripts/install-agent.sh` 実行中、`[4/6] 設定ファイルを生成中...` の段階で `sed: 1: "/^proxy:/,/^[^ ]/{s|^   ...": bad flag in substitute command: '}'` エラー。既存 config.yaml のプロキシ設定（`proxy.url`）を更新する行でのみ発生。token/serverUrl/machineName の更新は成功していた
- **原因（確定）**: `install-agent.sh:483` の `sed_inplace "/^proxy:/,/^[^ ]/{s|^  url:.*|  url: \"$PROXY_URL\"|}"`。アドレス範囲 + `{ }` ブロック構文が BSD sed（macOS 標準）で非対応。BSD sed は末尾の `}` を s コマンドのフラグと誤認して `bad flag ... '}'` を出す。`sed_inplace`（59-65行、Darwin なら `sed -i ''`、それ以外は `sed -i`）はコマンド式自体が共通なので macOS だけ失敗し、Linux(GNU sed)では通っていた
- **修正**: ブロック内のコマンドは s 1 個だけなので `{` `}` を削除し、アドレス範囲に直接 s を適用（POSIX 準拠で GNU/BSD 両対応）。`sed_inplace "/^proxy:/,/^[^ ]/s|^  url:.*|  url: \"$PROXY_URL\"|"`。同種のブロック付き sed は本スクリプト内でこの1箇所のみ（grep 済み）
- **対象**: `scripts/install-agent.sh`（483 行の1行のみ）。`.sh` のみの変更＝ビルド・サーバー再起動・DB マイグレーション不要。`bash -n` 構文チェック OK、GNU sed で proxy ブロック内の `url:` だけが置換され `serverUrl:`/`machineName:` は不変であることを検証済み
- **反映**: macOS 側で install-agent.sh を再実行（`u` 更新）→ `sed: bad flag` が出ず「プロキシ設定を更新しました」が表示され、config.yaml の `proxy.url` が更新されることを確認
- **教訓**: sed の `/re1/,/re2/{cmd}` ブロック構文は GNU sed 専用。単一コマンドなら braces を外して `/re1/,/re2/cmd` にすれば BSD/GNU 両対応になる。macOS 対応スクリプトでは range+block sed を避ける

### #289: 未インストールの AI ツールが要求されたら実際に使えるツールへ自動フォールバック (2026-07-30)

- **症状**: Devin しか入っていない Windows 端末（sa-makino 機）で、DevRelay 経由の実行が何かのタイミングで claude を呼びに行き「⚠️ Claude Code が未ログインです」で停止。ユーザーは毎回 `a` → `a 1` で Devin を選び直す羽目になっていた
- **原因（コード確認で確定）**: 実行時に使う AI ツールは**サーバーが送る `Session.aiTool`**（schema 既定 `"claude"`、新規セッションは `Project.defaultAi` を継承）で、Agent はそれを**そのまま spawn** する。Agent には「最後に選んだ AI」を保存する `saveLastAiTool()`/`loadLastAiTool()` があるが、これは `a` 一覧表示（`handleAiList`）の**表示専用**で実行時のツール選択には使われていなかった。そのため `Session.aiTool` が古い active セッションの再利用や defaultAi 継承で `claude` のままになると、claude 未インストール端末で claude を起動 →「not logged in」。**Agent 側にインストール済みツールへのフォールバックが無い**のが欠陥
- **修正**: `connection.ts` に `resolveEffectiveAiTool(requested, config)` を追加。`getAvailableAiTools(config)` で実インストール状況を確認し、**要求ツールが未インストールのときだけ**「最後に手動選択したツール → config 既定 → 先頭の利用可能ツール」の順で差し替える。要求ツールが実在すれば一切変更しない（＝claude が入っているがログイン切れの端末は従来どおり未ログイン案内、意図的）。適用は実行の要所2箇所（`handleSessionStart` の格納前 + `handleAiPrompt` の実行直前、terminal-mode 判定より前）で、差し替え時は agent.log に `AI xxx not installed on this machine → using yyy instead` を記録
- **対象**: `agents/{windows,linux,macos}/src/services/connection.ts`（3ファイル）+ changelog.md + README.md。**サーバー / shared / DB / WebUI 変更なし**。`loadLastAiTool` は各 connection.ts で import 済み。`pnpm build` 全 WS 成功、3 dist に `resolveEffectiveAiTool` ×3・`not installed on this machine` ×2 を確認
- **反映**: **Agent のみ、サーバー再起動不要・DB マイグレーション不要**。Devin を使う端末（sa-makino 機など）で `u`→`u`。以降、`a 1` を打たなくても claude 要求が自動で Devin に差し替わり「Claude Code 未ログイン」が出なくなる
- **教訓**: Agent は「最後に選んだ AI」を永続化していたが表示専用で、実行時はサーバー指定を無条件に信じていた。Agent はインストール済みツールの ground truth を持つので、未インストールツール要求時は実行前に差し替えるのが確実（サーバー側の Session/Project 状態に依存しない）。差し替えは「未インストール時のみ」に限定すると、claude 実在端末の挙動を一切壊さずピンポイントに救済できる

### #288: `w` コマンドが変更ゼロの作業ツリーで「プランをください」ループに陥る問題を修正 (2026-07-30)

- **症状**: `w`（ドキュメント更新＋コミット/プッシュのワンショット）を送っても「全然きかなかった」。実際には agent が「実装すべきプランの内容が含まれていません／プランを共有してください」を繰り返すだけで、何度 `w` を送っても同じ応答になる
- **原因（コード確認で確定）**: `w` はコマンドとしては正しく `{ type: 'exec' }` に変換・送信されている（＝コマンド解釈は無罪）。`w` の実体は `command-parser.ts` に固定展開される**ワンショット exec プロンプト**（「今回の変更を changelog/README 等へ追記して**コミット＆プッシュ**」）で、**実装後の後処理専用**。しかし送信時の作業ツリーがクリーン（`git diff` 空・HEAD が push 済み・未追跡は画像のみ）だと、**コミットすべき変更が 1 つも無い** → agent が「“今回の変更”が何を指すのか不明」と受け取り、存在しないプランを探して「プランをください」ループに陥っていた
- **修正**: `W_COMMAND_PROMPT` 定数を新設し、冒頭にガード文を追加。「まず `git status`/`git diff` で未コミットの変更を確認し、**変更が無ければ存在しないプランを推測せず『コミット対象の変更はありません』とだけ報告して終了**（追加の実装・調査は不要）。変更がある場合のみドキュメント更新＋コミット/プッシュ」に変更。あわせて重複していた 2 箇所（`parseCommand` の Step 0.6 と `parseShortcut` のフォールバック）を共有定数に集約し、文言のドリフトを防止
- **対象**: `apps/server/src/services/command-parser.ts`（1 ファイル）+ changelog.md。Agent / shared / DB / WebUI 変更なし。`pnpm --filter @devrelay/server build` 成功、dist にガード文（`コミット対象の変更はありません`）×1・`W_COMMAND_PROMPT` ×3 を確認
- **反映**: `.ts` 変更のため **`pm2 restart devrelay-server` 要**（Agent 再起動不要）
- **教訓**: `w` は「実装」トリガーではなく後処理専用（実装は `e`/`exec`）。変更ゼロで `w` を送ると空振りする仕様だった。ワンショット exec プロンプトには「対象が無ければ推測せず終了」のガードを入れないと、フレッシュな作業ツリーで無限に指示を求めるループになる

### #287: SDK 内蔵 cli.js 欠落時にシステム claude へフォールバック (2026-07-25)

- **症状**: pixdata 機（Linux, x220）で DevRelay 経由の全 AI コマンドが失敗。`Error: Claude Code executable not found at .../claude-agent-sdk@0.2.80/.../cli.js. Is options.pathToClaudeCodeExecutable set?`。ファイル配置依頼も挨拶も同じエラー = AI プロセスが 1 つも起動できない
- **診断**: システムの `claude`（v2.1.220, `~/.local/bin/claude`）は正常だが、それは別物。DevRelay agent は Claude **Agent SDK**（`@anthropic-ai/claude-agent-sdk`）の `query()` を使い、SDK が自前バンドルの `cli.js`（約 12MB）を spawn する。`pathToClaudeCodeExecutable` 未指定のため内蔵 cli.js に完全依存。pixdata 機ではこの内蔵 cli.js が欠落（SDK パッケージの不完全インストール。X220 のディスク容量不足 or `pnpm install` 中断が最有力）。`u`（`pnpm install --frozen-lockfile`）では壊れた store を再リンクするだけで復活しない場合あり
- **SDK 実体確認**: sdk.mjs で `X = options.pathToClaudeCodeExecutable ?? join(dirname(sdk.mjs), 'cli.js')`。→ `pathToClaudeCodeExecutable` を渡せば内蔵 cli.js 欠落を回避できる
- **修正1（B-1・本命）**: `agents/{linux,macos}/src/services/ai-runner.ts` の sdkOptions 構築部に `getClaudeExecutableFallback()` を追加。`createRequire(import.meta.url).resolve('@anthropic-ai/claude-agent-sdk')` で内蔵 cli.js のパスを解決し、**欠落時のみ** `resolveSystemClaude()`（`command -v claude` → `~/.local/bin/claude`・`~/.claude/local/claude`・Homebrew/usr の既知パス順）で解決したシステム claude を `pathToClaudeCodeExecutable` に設定。内蔵版が健全なら null で従来どおり内蔵版を使う（副作用なし・バージョン整合維持）
- **修正2（B-2・補助）**: `logClaudeExecutableStatus()` を export し、`index.ts` 起動時（`ensureDevrelaySymlinks()` 直後）に呼び出し。内蔵 cli.js の OK/欠落を agent.log に 1 度明示（毎コマンドの暗号的エラーを待たずに状況通知）
- **互換性**: SDK は spawn 時に stream-json 制御プロトコル + `CLAUDE_CODE_ENTRYPOINT=sdk-ts` を渡すだけ。システム claude v2.1.220 は SDK モード対応（同系バイナリ・後方互換）で実用上問題なし
- **対象**: `agents/{linux,macos}/src/services/ai-runner.ts` + `agents/{linux,macos}/src/index.ts`（計 4 ファイル）+ changelog.md。サーバー / shared / DB / windows 変更なし。`pnpm --filter @devrelay/agent build` + `--filter @devrelay/agent-macos build` 成功、両 dist にマーカー確認。`createRequire` 解決ロジックはサーバー SDK でランタイム検証（解決パスが pixdata のエラーパスと一致）
- **反映**: **Agent のみ、サーバー再起動不要**。pixdata 機で `u` を送信 → agent が `git reset --hard` + build + 再起動（`u` は SDK 非依存の detached シェルなので壊れた状態でも実行可能）→ 内蔵 cli.js 欠落を検出 → `/home/pixdata/.local/bin/claude` へフォールバックして **pnpm を触らず復旧**
- **教訓**: Agent SDK の `query()` は既定で SDK 同梱の cli.js を spawn する（システム claude とは別物）。この 12MB ファイルが不完全インストールで欠落すると全コマンドが暗号的に全滅。`pathToClaudeCodeExecutable` へシステム claude を渡すフォールバックで、pnpm 再インストール不要の自己回復が可能

### #286: Claude Opus 5 / Sonnet 5 / Haiku 4.5 をモデル選択肢に追加 (2026-07-25)

- **依頼**: 「opus5 が出たそうです。ここって定数で書いてあったっけ？」（Settings のモデルドロップダウンのスクショ）→ その後「推定じゃなくて WEB とか調べれない？」
- **回答**: モデル一覧はハードコード定数で、手動同期の 2 箇所に定義。`command-handler.ts` の `AVAILABLE_MODELS`（`l` コマンド一覧 + `handleModelSet` のバリデーション）と `SettingsPage.tsx` の `CLAUDE_MODEL_OPTIONS`（WebUI ドロップダウン）
- **Web 調査で ID 確定（公式ドキュメント）**: platform.claude.com の Models overview + Claude Code model configuration で確認。Opus 5 の Claude API ID / alias / CLI 指定はいずれも **`claude-opus-5`**（4.6 世代以降は日付なしの pinned snapshot 形式が正式）。あわせて現行ラインナップに **Sonnet 5=`claude-sonnet-5`** / **Haiku 4.5=`claude-haiku-4-5`** があることも判明（旧定数は Sonnet 4 / Haiku 3.5 表記で古かった）
- **修正1（server）**: `AVAILABLE_MODELS` に `claude-opus-5`（高性能・最新）を Fable 5 の次に追加、既存 Opus 4.8 から「最新」表記を除去。さらに `claude-sonnet-5`（バランス型・最新）/ `claude-haiku-4-5`（高速・低コスト・最新）を追加。既存の短縮エイリアス `opus`/`sonnet`/`haiku` は「CLI 版（CLI デフォルト解決）」表記に整理（バージョン数字を除去）
- **修正2（web）**: `CLAUDE_MODEL_OPTIONS` に上記 3 モデルのラベルを追加、`opus`/`sonnet`/`haiku` を「（CLI版）」表記に統一
- **設計**: モデル ID はすべて公式のフル ID（`claude-opus-5`/`claude-sonnet-5`/`claude-haiku-4-5`）。設定値は UserSettings（`claude_model_plan`/`claude_model_exec`）に文字列保存され、そのまま claude CLI の model 指定に渡る＝Agent/shared/DB 変更不要
- **対象**: `apps/server/src/services/command-handler.ts` / `apps/web/src/pages/SettingsPage.tsx` / changelog.md（計3ファイル）
- **反映**: `.ts` 変更のため **`pm2 restart devrelay-server` 要**（Agent 再起動不要）。WebUI はリロード。各マシンの claude CLI が対象モデル対応バージョンである必要あり（未対応なら CLI がエラー→`u` で更新）

### #285: 組織 IP アクセス制限 — 社内 IP（許可 CIDR）からのみ接続可能に (2026-07-24)

- **依頼**: 「組織接続の場合、社内 IP からしか接続不可みたいな対応ってできる？」。エンタープライズ統制の強化として、組織 admin が許可 IP レンジ（CIDR）を設定し、その組織のメンバーは社内ネットワークからのみ DevRelay に接続できるようにする
- **DB**: `Organization` に `allowedIpRanges String?` 追加（許可 CIDR の JSON 配列文字列、null/空配列=制限なし）。psql 直 DDL（`ADD COLUMN IF NOT EXISTS`）→ information_schema で `allowedIpRanges`(text) を検証 → `prisma generate`
- **IP 照合ユーティリティ（`services/org-control.ts`、依存追加なしの自前実装）**: `isIpInRange`（IPv4 CIDR/単一 IP、IPv6 簡易前方一致、`::ffff:` IPv4-mapped と `::1` を正規化）/ `isIpAllowed`（空=制限なし）/ `isValidCidr`（形式検証）/ `parseIpRanges`（JSON→string[]）/ `checkIpAllowed(userId, ip)`（**60 秒メモリキャッシュ**付きで組織レンジを引き判定）/ `hasIpRestriction(userId)`（IP 判定不能な経路のブロック判定用）/ `clearIpRangeCache`（設定更新時に呼ぶ）
- **trustProxy**: `index.ts` の Fastify を `{ logger: true, trustProxy: true }` に。Caddy 経由の `X-Forwarded-For` を信頼し `request.ip` を実クライアント IP にする
- **チェック適用（4 経路）**: (1) `routes/auth.ts` `authenticate()` — セッション検証成功後に `checkIpAllowed` → 拒否時 403 (2) `mcp/auth.ts` `authenticateMcp()` — userId 確定後に同チェック → 拒否時 null（認証失敗扱い） (3) `services/agent-manager.ts` `handleAgentConnect()` — `machine.userId` + `req.ip`（`setupAgentWebSocket` から配線）で同チェック → connect:ack failure + ws.close (4) `services/command-handler.ts` `executeCommand()` — **Discord/Telegram は IP を判定できないため**、IP 制限が有効な組織のユーザーは `hasIpRestriction` でブロック（web 経路は authenticate 済みのため対象外、抜け穴防止）
- **管理 API（`routes/organization.ts`、admin のみ）**: `GET /api/org/ip-ranges`（`{ allowedIpRanges, currentIp }`、現在の接続元 IP も返す）/ `PUT /api/org/ip-ranges`（body `{ allowedIpRanges: string[], force?: boolean }`。トリム/重複排除 + CIDR 形式検証。**ロックアウト防止**: 保存後レンジに現在の接続元 IP が含まれず force なしなら 400 `{ error:'lockout_warning', message, currentIp }`。保存時に `clearIpRangeCache()`）
- **WebUI**: `lib/api.ts` に `org.getIpRanges()` / `org.setIpRanges(ranges, force)`。`SettingsPage.tsx` の Enterprise セクション（admin のみ）に「IP アクセス制限」= 現在の接続元 IP 表示 + CIDR リスト（追加/削除、空=制限なし注記）+ 締め出し警告時の確認ダイアログ（force 再送）+ Discord/Telegram がブロックされる旨の注記
- **対象**: server=`prisma/schema.prisma` / `src/index.ts` / `src/routes/auth.ts` / `src/mcp/auth.ts` / `src/services/org-control.ts` / `src/services/agent-manager.ts` / `src/services/command-handler.ts` / `src/routes/organization.ts`、web=`src/lib/api.ts` / `src/pages/SettingsPage.tsx`（計10ファイル）+ changelog.md。Agent/shared 変更なし。`pnpm build` 全 WS 成功
- **反映**: DB マイグレーション適用済み + `.ts` 変更のため **`pm2 restart devrelay-server` 要**（Agent 再起動不要）。WebUI はリロード
- **v1 スコープ外**: 拒否ログの UI 表示（サーバーログのみ）/ OAuth ログイン画面自体の IP 制限（Caddy レイヤーで別途可能）/ ロール別除外（admin だけ社外許可 等）
- **教訓**: 経路ごとに IP 取得可否が異なる。web/MCP/Agent は `request.ip`（trustProxy で実 IP）で判定できるが、Discord/Telegram は接続元が各プラットフォームのサーバーのため IP 判定不能 → 「制限有効組織のユーザーはブロック」で抜け穴を塞ぐ。DB 負荷を抑えるため userId ごとに 60 秒キャッシュ

### #284: プロジェクト自動登録の同名衝突を解消 — 自動リネーム + スキップ理由の可視化 + CLI --name (2026-07-24)

- **依頼**: 「`d:\iap\lafit` / `d:\iap_trunk\lafit` を DevRelay に登録できるか？ やったら出てこなかった」。trunk/branch 構成で同名フォルダを両方登録したいケース
- **調査**: DESKTOP-1E6SDOQ には `Lafit`（`d:\iap\eBuilder8\workspace\Lafit`）が既に登録済み。ユーザーのテスト `D:\temp\Lafit`（CLAUDE.md あり）はスキャンで発見されたが `autoDiscoverProjects` の重複チェック `p.name === project.name` により**同名 "Lafit" でサイレントにスキップ**（ログは `Found 0 new project(s)` のみで理由が出ない）。手動 `devrelay projects add` も `addProject` の同名チェックで「Project already exists」エラーだが、CLI に名前指定オプションがなかった
- **修正1（自動リネーム登録）**: `autoDiscoverProjects`（3 OS 共通）で path 重複はスキップ、name のみ重複時は**サイレントスキップせず自動リネームして登録**。新ヘルパー `makeUniqueProjectName()` がまず親フォルダ名を付与（`lafit (iap_trunk)`）、それでも衝突すれば連番（`lafit-2`）。同一バッチ内の衝突も `existing` に push しながら判定するので自動カバー。リネーム時は `Added: ... [renamed: name conflict with "..."]` をログ出力
- **修正2（CLI --name）**: `cli/index.ts` の projects コマンドに `--name <name>` オプション追加 + `cli/commands/projects.ts` の `ProjectsOptions` に `name?` 追加し `addProject(path, name, ai)` へ渡す（`addProject` は第2引数 name を既にサポート済み＝本体無変更）。使用例 `devrelay projects add d:\iap_trunk\lafit --name lafit-trunk`
- **対象**: `agents/{linux,macos,windows}/src/services/projects.ts`（autoDiscoverProjects + makeUniqueProjectName）+ `cli/index.ts` + `cli/commands/projects.ts`（計9ファイル）+ changelog.md。windows Electron GUI も同じ `autoDiscoverProjects` を使うため修正1がそのまま効く。サーバー・shared・DB 変更なし。`pnpm build` 全 WS 成功、3 dist に `makeUniqueProjectName`×2 / `name conflict`×1 / `--name`×1 確認
- **反映**: **Agent のみ、サーバー再起動不要**。対象マシンで `u`→`u`
- **検証**: WebUI で projectsDirs に `d:\iap_trunk` を追加 → 再スキャンで `lafit (iap_trunk)` が自動登録されること。既存 `Lafit`（d:\iap\eBuilder8\workspace\Lafit）は無変更
- **教訓**: 自動検出の重複判定を name 一致でスキップすると trunk/branch の同名フォルダが登録不能になり、しかも理由がログに出ずユーザーが気づけない。path 一致のみスキップ + name 衝突は自動リネームが正解。CLI の name 指定は既存 `addProject` の未使用引数を配線するだけで実現

### #283: Devin 内部ログ表示の改善 v3 — session_manager ノイズ除去 + コマンド実行/glob の日本語化 (2026-07-24)

- **依頼**: #282 の実機初運用（03 TISA）のログを確認 → glob のライブ表示・read の日本語化は的中で動作良好だが、`⏳ 🔧 [session_manager] session_id=... [create_session] acquiring additional_env lock` 等の内部ノイズが 9 行漏れていた
- **原因**: #282 のテスト時サンプルは `chisel::session_manager`（除外できていた）だったが、exec 実行では **`toolbox::` 配下にも session_manager 系モジュールがある**と判明し、`toolbox::` フィルタをすり抜けた。ただしノイズ内に 1 行だけ実行コマンド本体を含む `shell=NonInteractive { ... command: "Get-ChildItem ..." ... }` があった
- **修正1（session_manager ノイズ除去 + コマンド抽出）**: `formatDevinToolLog` で `toolName === 'session_manager'` の場合、Rust Debug 表記から `command:\s*"((?:[^"\\]|\\.)*)"` を抽出し、あれば `💻 コマンド実行中: <cmd>`（`\\`→`\` アンエスケープ込み）に変換。それ以外（ロック取得/PTY 準備行）は**空文字**を返して非表示
- **修正2（呼び出し側で空文字スキップ）**: `const formatted = formatDevinToolLog(...); if (formatted) onOutput(\`⏳ ${formatted}\n\`, false);`。空文字は進捗表示しない
- **修正3（glob の日本語化）**: 実機ログで書式確認済みの `Searching for files matching pattern: <pat> in <dir>` を `🔍 <dir> で <pat> を検索中...` に変換（read も #282 の推定→実機確認済みへコメント更新）
- **対象**: `agents/{linux,macos,windows}/src/services/ai-runner.ts`（3ファイル、`formatDevinToolLog` と呼び出し側のみ）+ changelog.md。DEVIN_LOG_RE・拒否検出・行バッファ・close フラッシュ等の #282 基盤は無変更。サーバー・shared・connection.ts・DB 変更なし。`pnpm build` 全 WS 成功、3 dist に `を検索中`×1 / `session_manager`×4 / `if (formatted)`×1 確認
- **反映**: **Agent のみ、サーバー再起動不要**。TISA 02 / 03 TISA で `u`→`u`
- **教訓**: devin の `toolbox::` 名前空間はツール実行（write/read/glob）だけでなく session_manager 系の内部運用ログも含む → モジュール名でのフィルタだけでは不十分でツール名単位の除外が必要。ノイズでも実行コマンド本体が含まれる行は宝なので抽出して活用

### #282: Devin の内部ログをライブ表示 — CHISEL_LOG_STDERR で stderr の実行ログを進捗化 (2026-07-24)

- **依頼**: #281（fs.watch）を受けて「devin のログじゃなくてファイル更新が出るだけ？ 本物の内部ログをライブで見たい」。実機で `CHISEL_LOG_STDERR=1` を試したいとのことで、PowerShell テスト手順を案内 → ユーザーが TISA 02 で実行
- **実機テスト結果（TISA 02, devin 3000.1.27）**: `$env:CHISEL_LOG_STDERR="1"` で stderr に内部ログがリアルタイムで流れることを確認。`2026-...Z  INFO toolbox::tools::write: Writing to file: X` のようにツール実行が `toolbox::tools::<名前>` モジュールで出る。**重要な副作用**: ログモードでは従来の平文 `A tool was rejected by the user` が stderr に出なくなり `Print mode: rejecting tool write that requires confirmation` の INFO ログ行に変わる → そのままでは #274 のツール拒否検出（plan フォールバック）が壊れる
- **修正1（env）**: devin spawn の env に `CHISEL_LOG_STDERR: '1'` を追加
- **修正2（devin 専用 stderr 分類）**: stderr を行バッファで受け、`DEVIN_LOG_RE`（`日時Z <LEVEL> <module>: <msg>`）で分類。`toolbox::` 行 → `formatDevinToolLog()` で日本語化してライブ進捗 `⏳ 📝 <パス> に書き込み中...`（write は実機書式確認、read/exec は推定パターン、未知は `⏳ 🔧 [名前] <英語原文>`）。同一メッセージ 10 秒スロットル。`rejecting tool X that requires confirmation` → 拒否フラグ `devinToolRejectedInLog`。ノイズ（session_manager/telemetry 等）は破棄し **stderrOutput を汚染しない**（#275 の token+limit ヒューリスティック誤発火防止）。ERROR 行・ログ形式外の行は従来どおり stderrOutput へ。継続行（"Caused by:"）は直前ログレベルで帰属判定
- **修正3（#274 検出の置き換え）**: プランツール拒否検出 2 箇所を `/tool was rejected/i.test(stderrOutput) || devinToolRejectedInLog` の OR に（旧バージョン devin で env var が無効な場合の後方互換で平文検出も残す）
- **修正4（close フラッシュ）**: close ハンドラで devin stderr 行バッファの残りを `classifyDevinStderrLine` でフラッシュ（末尾改行なしの拒否ログ取りこぼし防止、#275 の教訓）
- **既存機能との関係**: #281 の fs.watch・🧭 完了時まとめ・ハートビート（#276/#278）・上限タイマー（#277）は無変更で共存。connection.ts の `⏳` 除外もそのまま機能
- **対象**: `agents/{linux,macos,windows}/src/services/ai-runner.ts`（3ファイル、devin ブランチのみ）+ changelog.md。windows は `log.info`/`log.error` 系。サーバー・shared・connection.ts・DB 変更なし。`pnpm build` 全 WS 成功、3 dist に `CHISEL_LOG_STDERR`×6 / `classifyDevinStderrLine`×3 / `formatDevinToolLog`×2 / `devinToolRejectedInLog`×4 / `に書き込み中`×1 確認
- **反映**: **Agent のみ、サーバー再起動不要**。TISA 02 / 03 TISA で `u`→`u`。検証: exec 中に `⏳ 📝 ... に書き込み中...` がライブ表示 + plan モードのツール拒否で #274 フォールバック（agent.log の `🔒 tool rejection detected in log`）が発火 + 最終回答にログノイズが混ざらないこと
- **教訓**: devin の内部ログ文字列は Rust バイナリに英語ハードコードでプロンプトでは変えられない → Agent 側で変換。`CHISEL_LOG_STDERR` を有効化すると平文エラーがログ形式に変わるため、既存の平文検出（#274）を OR で拡張しないと plan が全滅する。ログ行は stderrOutput に混ぜず別処理（token limit 誤検出防止）
- **v3 スコープ外**: read/exec 等 write 以外のツールログ書式の日本語化（実運用ログを見て変換表を拡充）、思考中など toolbox 外の有用ログの表示

### #281: Devin の「内部で何をやっているか」を可視化 — ファイル変更ウォッチ + 実行ステップまとめ (2026-07-24)

- **依頼**: 「やっぱり devin の経過がでない。1分経過・2分経過はでるんだけど、内部でなにかやってるっていうのを表示したい」。#276/#278 のハートビートは動くが、`--export`（ATIF）のステップ要約が出ない
- **実機確認（TISA 02, devin 3000.1.27）**: `devin --help` に `--export [<PATH>]` あり＝対応版。ただし「**Exports after each turn**（各ターン終了後に書き出し）」と明記 → `-p` 単発実行では**完了時にしか ATIF が書かれない**ため、3 秒ポーリングの live tail はゼロ件（#276 のステップ要約が出ない真因＝**終了時一括書き出し**で確定）
- **修正1（ライブ表示の本命・devin バージョン非依存）**: devin spawn 後に `fs.watch(projectPath, {recursive:true})` でファイル変更を監視し `⏳ 📝 <ファイル> を更新中...` を進捗表示。除外パターン（`.git`/`node_modules`/`dist`/`build`/`.next`/`target`/`vendor`/`__pycache__` + `~$`/`.swp`/`.tmp`/`.log`/`.lock`）+ 同一ファイル 10 秒スロットル。`⏳` prefix 規約で最終回答からは除外（connection.ts 変更なし）。recursive 非対応環境は try/catch でスキップ
- **修正2（完了時の実行ステップまとめ）**: ATIF は終了時に確実に書かれているので、close ハンドラで削除前に全体をパースし最終回答末尾へ `🧭 実行ステップ (N件): Read → Exec → Write → …（他N件）` を添付。新ヘルパー `buildDevinStepSummary()`（JSONL 行パース→0 件時は単一 JSON=配列/`{messages:[]}`/オブジェクトをフォールバック→#276 の `summarizeAtifEntry()` 再利用、最大10件、0 件時のみスキーマ確認用に先頭 500 文字を agent.log へ）。空応答検出（#274/#275）を壊さないよう `fullOutput` へは正常完了パスでのみ添付
- **対象**: `agents/{linux,macos,windows}/src/services/ai-runner.ts`（3ファイル、devin ブランチのみ）+ changelog.md。windows は `log.info`/`log.warn` 系。既存の 3 秒ポーラー・ハートビート・上限タイマーは無変更（将来 devin が逐次書き出しに変われば自動でライブ復活）。サーバー・shared・connection.ts・DB 変更なし。`pnpm build` 全 WS 成功
- **反映**: **Agent のみ、サーバー再起動不要**。TISA 02 / 03 TISA で `u`→`u`
- **制約**: devin が**ファイルを触らない工程**（調査・思考中）はウォッチでは見えず、その間はハートビートのみ。ATIF の**ライブ**表示は devin の仕様（turn 終了時一括書き出し）により不可能

### #280: 組織ロゴを 7 割サイズに縮小 (2026-07-22)

- **依頼**: 「ロゴ、7 割ぐらいに小さくして」。#279 で flex フローに移した組織ロゴが大きめだったため縮小
- **修正**: `apps/web/src/components/Layout.tsx` のロゴ `<img>` className のサイズ指定を ≒70% に（`h-10`→`h-7`(40→28px) / `max-w-[120px]`→`max-w-[84px]` / `md:h-14`→`md:h-10`(56→40px) / `md:max-w-[280px]`→`md:max-w-[196px]`）。flex 構造・#279 の非重複対策は変更なし
- **対象**: `apps/web/src/components/Layout.tsx`（1 ファイル、className 1 行のみ）。サーバー・Agent・DB 変更なし。`pnpm --filter web build` 成功
- **反映**: **サーバー再起動不要**、ブラウザリロードで反映

### #279: 組織ロゴがナビ項目（DevRelay/Chat）を覆い隠す問題を修正 (2026-07-22)

- **症状**: 「chat がロゴで消えちゃった」。エンタープライズ組織ロゴ（TISA）表示時、ナビ左端の「DevRelay」ブランドと先頭の「Chat」リンクが見えない
- **原因**: #264 フォローアップで組織ロゴを `absolute left-2 ... md:max-w-[280px] z-10` のオーバーレイ配置にした。ナビ本体は `max-w-7xl mx-auto` の中央寄せで、ウィンドウ幅が広い（≈1300px 以上）と重ならないが、狭い幅（スクショは ≈1050px）ではコンテナが左端から始まり 280px 幅のロゴがナビ先頭項目を覆う
- **修正**: ロゴを absolute オーバーレイから **flex フロー内の要素**に変更（`flex-shrink-0 ml-2`、サイズ指定 h-10/md:h-14/max-w はそのまま）。ナビコンテナを `flex items-center` でロゴと横並びにし、コンテナ側に `flex-1 min-w-0` を付与 → ロゴ右側の残り幅で中央寄せされ、どのウィンドウ幅でも重ならない。「左端ベタ付け + 最大化」の見た目は維持。ロゴ未設定時は従来と完全同一レイアウト
- **対象**: `apps/web/src/components/Layout.tsx`（1 ファイル、`<nav>` 構造のみ）。サーバー・Agent・DB 変更なし。`pnpm --filter web build` 成功
- **反映**: **サーバー再起動不要**、ブラウザリロードで反映

### #278: Devin 進捗ハートビートが短時間タスクで出ない不具合を修正（間隔 60→30 秒） (2026-07-22)

- **症状**: 「devin UPDATE したけど進捗でないね」。Agent は最新（`u`→`u` 済み）だが exec 中の進捗ボックスに `⏳ Devin 実行中...` が出ない
- **原因（不具合ではなく仕様の隙間）**: DB タイムスタンプ確認で該当 exec は **59 秒で完了**（直前のタスクも 57 秒 / 20 秒）。#276 のハートビートは `setInterval(..., 60_000)` で**初回発火が 1 分後**のため、**1 分未満で終わるタスクでは 1 回も発火しない**。コード自体は正しく動作していた
- **修正**: ハートビート間隔を **60 秒 → 30 秒** に短縮し、1 分未満は秒表示に（`⏳ Devin 実行中... (30秒経過 / 上限15分)` → 90 秒で `(1分経過 / 上限15分)`）。典型的な 30 秒〜1 分のタスクでも最低 1 回は進捗が出る
- **対象**: `agents/{linux,macos,windows}/src/services/ai-runner.ts`（3 ファイル、ハートビートブロックのみ）。#276/#277 の他機構（`⏳` prefix 除外・上限タイマー・ATIF ポーラー・後始末）は無変更。サーバー・shared・connection.ts・DB 変更なし
- **反映**: **Agent のみ、サーバー再起動不要**。Devin 利用マシン（TISA 02 / 03 TISA）で `u`→`u`
- **補足**: ATIF ステップ要約（3 秒ポーリング）が出ないのは、対象 devin が `--export` 非対応の場合（agent.log の `🔎 --export support: false` で判別可）で正常

### #277: Devin の暴走・課金抑止（実行時間/ステップ数の上限で一旦停止） (2026-07-21)

- **依頼**: 一会話で $10 超の課金が発生。変なプロンプトを投げた場合に膨大な金額になるのを、ある程度で一旦停止して抑止したい
- **調査**: 公式 Devin CLI（chisel）にネイティブの上限フラグは無い（`--max-acu` はクラウド API 用、`/usage` は対話モード専用、ローカルから金額取得不能）→ **Agent 側でプロセスを制御**。実行時間（+ 対応版はステップ数）を課金の代理指標として上限を設ける
- **修正1（本命・実行時間上限）**: config.yaml `aiTools.devin.maxRuntimeMinutes`（**デフォルト 15 分**、0=無制限）。超過で `setTimeout` → `proc.kill('SIGTERM')`（既存 cancelAiSession と同じ kill 機構）。close ハンドラで「⏸️ Devin を実行時間上限 N 分で停止しました（課金暴走の抑止）。…続行する場合は続きを指示してください」を送信
- **修正2（ステップ数上限・--export 対応版のみ）**: config.yaml `aiTools.devin.maxSteps`（デフォルト 0=無効）。#276 の ATIF ポーラーでパース成功エントリを `devinStepCount++` し、超過で SIGTERM 停止
- **修正3（ハートビート併記）**: `⏳ Devin 実行中... (N分経過 / 上限M分)` で残り時間を可視化
- **後始末/判定**: close/error ハンドラで `devinLimitTimer` を clearTimeout。上限停止判定は `devinRuntimeLimitHit`/`devinStepLimitHit` フラグで行い、SIGTERM キャンセル判定より前に配置（Windows は kill 後 signal が null になる場合があるため）。kill 時の出力ゼロは #274 の `devinOutputEmpty` ガードでセッション ID 保存が自動スキップされ resume panic を防ぐ
- **注意**: `devin -p` は完了時にしか結果を stdout に出さないため、途中停止時はチャットに途中結果を出せない（Devin が既に行ったファイル変更は残る）。「一旦停止→続きは再指示」の形（会話文脈は History context で継続）
- **対象**: `agents/{linux,macos,windows}/src/services/{config,ai-runner}.ts`（6ファイル）+ changelog.md。サーバー・shared・connection.ts・DB 変更なし。claude/gemini/aider/codex は対象外
- **反映**: Agent のみ。サーバー再起動不要。Devin 利用マシンで `u`→`u`

### #276: Devin 実行の途中経過表示（進捗ハートビート + --export ATIF テイル） (2026-07-21)

- **依頼**: `devin -p` は最終結果しか stdout に出さないため、実行中はサーバーの進捗ボックスが空のまま。途中経過を出せるようにする
- **手段の評価**: `--output-format stream-json`（公式 changelog に記載なし・形式不明のため見送り）/ `CHISEL_LOG_STDERR`（stderr がテレメトリで汚染され #274 のツール拒否検出や token limit ヒューリスティックが誤発火するため見送り）/ `--export`（公式 stable changelog v2026.5.26-0 で追加・バージョン依存のため要プローブ・採用）/ ハートビート（バージョン非依存・基盤採用）
- **修正1（本命・進捗ハートビート）**: devin spawn 後に 1 分ごと `⏳ Devin 実行中... (N分経過)` をストリーミング送信。サーバー進捗ボックスに生存を表示 + **5 分無出力タイムアウト（PROGRESS_TIMEOUT）による誤った打ち切りを防止**
- **修正2（--export ATIF テイル・対応版のみ）**: 初回に `devin --help` で `--export` 対応をプローブ（結果キャッシュ）。対応時は一時ファイルへ ATIF を書き出させ、3 秒ポーリングで新規行を JSONL パース → tool 名/title 等から 1 行要約を `⏳ ...` として進捗表示。ATIF スキーマ非公開のためベストエフォート（パース不能なら黙る）。stdout ではなく別ファイルへ出るため最終回答を汚染しない
- **修正3（進捗マーカー除外）**: connection.ts のストリーミング/リトライ両ハンドラで `⏳` 始まりのチャンクは `responseText`（最終保存メッセージ）に含めない。サーバーへの `agent:ai:output`（isComplete=false）転送は従来どおり全チャンク行う
- **後始末**: close/error ハンドラでハートビート・ポーリングタイマーを停止し ATIF 一時ファイルを削除
- **対象**: `agents/{linux,macos,windows}/src/services/{ai-runner,connection}.ts`（6ファイル）+ changelog.md。サーバー・shared・DB 変更なし。claude（SDK でストリーミング済み）・gemini/aider/codex は対象外
- **反映**: Agent のみ。サーバー再起動不要。Devin 利用マシンで `u`→`u`

### #275: Devin exec の「(No response from AI)」（exit 0・出力ゼロ）を修正 — lineBuffer フラッシュ漏れ (2026-07-21)

- **症状**: #274 適用済み Agent（最新 0e6770c）でも、別マシンの exec（`devin -p --permission-mode dangerous`）が exit 0・stderr なし・ストリーミング 0 行で「(No response from AI)」
- **真因**: spawn 系 stdout ハンドラは改行区切りで処理し「最後の不完全な行」を `lineBuffer` に残すが、**close ハンドラでこの lineBuffer をフラッシュしていなかった**。Devin が応答を**末尾改行なしで出力**すると（短い1行応答で頻発）全文が破棄され fullOutput 空 →「(No response from AI)」。devin/gemini/aider/codex の spawn パス共通の潜在バグ（claude は SDK 経由で無関係）
- **修正1（本命）**: close ハンドラ冒頭で lineBuffer をフラッシュ。JSON パース可能な残骸（stream-json メタ）は従来どおり破棄、プレーンテキストは fullOutput + onOutput に反映（後続の空判定・セッション保存スキップ判定も正しくなる）
- **修正2（保険）**: フラッシュ後もなお Devin が出力ゼロ + exit 0 なら「(No response from AI)」でなく「⚠️ Devin が出力なしで終了しました（exit 0）。処理自体は実行された可能性があります」を案内（exec 自動リトライは二重実行の危険があるため行わない）
- **対象**: `agents/{linux,macos,windows}/src/services/ai-runner.ts`（3ファイル）+ changelog.md。サーバー・shared・connection.ts・DB 変更なし
- **反映**: Agent のみ。サーバー再起動不要。対象マシンで `u`→`u`

### #274: Devin プランモードのツール拒否による「(No response from AI)」を修正 (2026-07-21)

- **症状**: Devin 専用マシン（新規インストール）でプランモードのプロンプトが「(No response from AI)」で無応答。#260〜#263 の修正はコミット済み・動作中で、今回は #260 が引き起こした別の障害
- **真因**: #260 の plan モード `--agent-config`（`Read(**)` 許可・`Write/Exec` deny）を渡すと、Devin が計画立案でシェル探索（Exec）等を使おうとした際に非対話 `-p` モードで「A tool was rejected by the user」→ 実行全体が中断・出力ゼロで終わる（ファイルの少ない新規プロジェクトで頻発）。失敗セッション ID が保存され、次回 resume で chisel が panic（exit 101）するループも発生
- **修正1（フォールバック）**: plan で「tool rejected + 出力ゼロ」を検出したら、agent-config を外して `--permission-mode auto`（安全ツールのみ自動承認）で内部リトライ（resume なし・新規セッション）。`devinAutoPermFallback` フラグで無限ループ防止
- **修正2（失敗セッション温存防止）**: 出力ゼロで終わった実行（resume に限らず新規も含む）は `devin list` のセッション ID を保存しない → panic ループを断つ
- **修正3（エラーメッセージ改善）**: フォールバックもツール拒否で失敗した場合は「(No response from AI)」でなく、stderr 末尾付きの「Devin がツール承認拒否で終了しました」案内を送信
- **対象**: `agents/{linux,macos,windows}/src/services/ai-runner.ts`（3ファイル、devin ブランチのみ）。サーバー・shared・connection.ts・DB 変更なし
- **反映**: Agent のみ。サーバー再起動不要。対象マシンで `u`→`u`

### #273: MCP から会話添付ファイルを取得可能に (2026-07-21)

- **`get_conversation_history` 拡張**: 各メッセージに `attachments` 配列（id/filename/mimeType/size/direction）を追加。bytea 本体は含めず軽量
- **新ツール `get_attachment`**: attachmentId で添付ファイルを取得。画像は MCP ネイティブの ImageContent（base64）で返却、テキストは文字列、その他は base64 JSON。5MB 超はメタ情報のみ
- **`search_project_context` 拡充**: conversation 検索結果に `hasAttachments` フラグ追加
- MCP ツール数: 7 → 8

### #272: MCP に会話履歴アクセスを追加 (2026-07-21)

- **新ツール `get_conversation_history`**: プロジェクトの会話メッセージを時系列で取得。`projectId` + `before`/`after`（ISO日時）+ `limit`（最大200）+ `order`（asc/desc）。1メッセージ 2000 文字で切詰め（truncated フラグ付き）、ページネーション対応（hasMore）
- **`search_project_context` 拡充**: user メッセージも検索対象に追加（従来 AI のみ）、結果に `role`/`sessionId` フィールド追加。ビルド検索は無変更（後方互換）
- **DB**: Message テーブルに `(sessionId, createdAt)` 複合 index 追加（12K 件の会話履歴クエリ性能確保）
- MCP ツール数: 6 → 7

### #271: Personal Access Token (PAT) — MCP 用の長期トークン (2026-07-20)

- **概要**: GitHub の Personal Access Token に相当する手動発行・コピー用の長期トークン。ヘッドレスなスクリプト・CI/CD・自動化エージェントから MCP エンドポイントを利用可能にする
- **DB**: 新テーブル `PersonalAccessToken`（userId/name/tokenHash SHA-256/lastUsedAt/revokedAt/createdAt）。トークン平文は保存せずハッシュのみ
- **トークン仕様**: `devrelay_pat_` プレフィクス + 32 バイト hex（計 77 文字）。有効期限なし、手動 revoke で失効。MCP エンドポイント専用（WebUI セッションとしては使用不可）
- **MCP 認証**: `authenticateMcp()` で Bearer トークンが `devrelay_pat_` で始まる場合、SHA-256 ハッシュで `PersonalAccessToken` テーブルを検証。既存の OAuth フローは一切変更なし。lastUsedAt は 5 分間隔で更新（fire-and-forget）
- **管理 API**: `POST /api/auth/tokens`（発行、平文は 1 回のみ返却）/ `GET /api/auth/tokens`（一覧、本体なし）/ `DELETE /api/auth/tokens/:id`（ソフトリボーク）
- **WebUI**: Settings に「API Tokens」セクション追加（発行→平文 1 回表示+コピー→一覧→失効）

### #268: エンタープライズ統制 v2 — manager ロール + 担当割当 + コマンド発行ゲート (2026-07-20)

- **依頼**: #264（Organization v1）の上に統制を追加。admin はユーザー一覧から admin/manager/member の3権限を付与でき、manager をユーザーに「付ける」（担当割当）。**一般ユーザー（member）は担当マネージャーが1人以上いないとコマンド発行不可**。manager は担当ユーザーの会話履歴を確認できる（会話履歴 UI は既存の Conversations を流用）
- **DB**:
  - `OrganizationMember.role` を `'admin' | 'manager' | 'member'` に（String カラムのため DDL 不要、コメント更新のみ）
  - 新テーブル `ManagerAssignment`（manager⇔member の多対多担当割当）: `id`/`organizationId`/`managerUserId`/`memberUserId`/`createdAt`、`@@unique([managerUserId, memberUserId])` + `memberUserId`（ゲート判定）/`managerUserId`（担当一覧）/`organizationId` の index
  - shadow DB 破損（既存 TestflightService マイグレーション）で `prisma migrate dev` 不可 → **psql で直接 CREATE TABLE + FK 3本 + index 4本**を適用、`information_schema` でカラム5件検証、`prisma generate` 後に node で `count()`/`groupBy` の実行を確認（`prisma db execute` は heredoc の DDL が silent に反映されないケースがあり psql 直実行が確実だった）
- **コマンド発行ゲート（新規 `apps/server/src/services/org-control.ts`）**: `checkCommandPermission(userId)` — 組織未所属＝許可 / admin・manager＝許可 / member＝`ManagerAssignment.count({ memberUserId })≥1` で許可、0 なら deny + 理由「🔒 組織の統制設定により、あなたにマネージャーが割り当てられるまでコマンドを実行できません。組織の管理者にお問い合わせください。」。**admin は暗黙的に全 member を監督するがゲート判定には数えない**（明示的な manager 割当を強制）
  - 適用箇所: (1) `command-handler.ts` の `executeCommand()` 冒頭（全プラットフォーム共通のチョークポイント。`resolveDbUserId` で User.id 解決、Discord/Telegram の未リンクユーザーは User 特定不可のため従来どおり素通し）(2) `mcp/tools.ts` の `submit_instruction` / `approve_implementation` 冒頭
- **サーバー API（`routes/organization.ts`）**:
  - `PATCH /org/members/:userId` の role validation に `manager` 追加 + admin 降格ガードを拡張、role 変更時に無効化された `ManagerAssignment` を deleteMany で掃除
  - `GET|PUT /org/members/:userId/managers`（admin のみ、PUT は全置換・候補が同組織の manager/admin か検証・`$transaction` で削除→作成）
  - `GET /org/my-members`（admin=組織全 member / manager=担当のみ）
  - `GET /org/members` レスポンスに `managerCount`（member のみ、0＝コマンド発行不可の可視化用）
  - `GET /org/activity` を admin のみ → admin+manager に拡張（manager は担当ユーザーのみ）
  - `requireOrgManagerOrAdmin` ヘルパー追加
- **会話履歴の manager 閲覧（`routes/api.ts`）**: `GET /api/conversations` に `?userId=` 追加。権限＝本人 / 同組織 admin / 対象を担当する manager のみ許可、それ以外 403。findMany と count の両方を対象ユーザーでスコープ
- **WebUI**:
  - `lib/api.ts`: `OrgRole` 型、`OrgMember.managerCount`、`OrgSupervisedMember`、`getManagers`/`setManagers`/`myMembers`、`conversations.list` に targetUserId パラメータ
  - `SettingsPage.tsx`: メンバー表の role を3択ドロップダウン化、「担当マネージャー」列（チェックボックスで manager/admin から割当編集）、未割当 member に ⚠️ バッジ
  - `ConversationsPage.tsx`: admin/manager のとき「閲覧対象」ユーザー切替ドロップダウンを表示（`useOrganization` + `myMembers`）
- **対象ファイル**: server=`schema.prisma` / `services/org-control.ts`(新) / `services/command-handler.ts` / `mcp/tools.ts` / `routes/organization.ts` / `routes/api.ts`、web=`lib/api.ts` / `pages/SettingsPage.tsx` / `pages/ConversationsPage.tsx`（計9ファイル）。Agent/shared/Discord/Telegram 変更なし。`pnpm build` 全ワークスペース成功
- **反映**: schema + `.ts` 変更のため **DB マイグレーション適用済み + `pm2 restart devrelay-server` 要**（Agent 再起動不要）
- **v2 対象外**: ツール承認の manager 代行、コマンド内容の事前承認フロー、監査ログ export、manager 階層

### #266: Flutter 実機デプロイスキル `devrelay-flutter-deploy` (2026-07-20)

- **依頼**: Flutter アプリ（mimamori 等）を実機に入れる際、NoMachine で対象マシンに入り `flutter run --release` を手打ちしていた。DevRelay チャットで「みまもりを SE3 に入れて」「Android に入れて」と頼むだけで実機にビルド＆インストールできるようにする。GUI 案（flutter-manager）は中止し、DevRelay 標準スキルとして整備。SPEC: `.devrelay-files/20260720_075538_flutter-device-deploy-spec.md`
- **実装形態**: 既存スキル生成パターン（`skill-manager.ts` の `ensureSkillFiles()`、Agent 接続時に `~/.claude/skills/<name>/SKILL.md` + `scripts/*.sh` を mode 0o755 で配置）を踏襲。**サーバー・DB・shared 変更なし** — `deploy.sh` は `flutter` をローカル実行するだけで DevRelay サーバー API を叩かないため、docs/ask-member/create-project と異なり serverUrl/token の埋め込みが不要（generator は引数なし）。スキルは `~/.claude/skills/` のマシン共通配置なので、同一マシン上の全 Flutter プロジェクトのセッションから利用可能
- **deploy.sh の挙動**:
  1. flutter PATH 解決（`command -v flutter` → 無ければ `~/development/flutter/bin`, `~/flutter/bin`, `~/fvm/default/bin`, `/opt/flutter/bin` を順に探索。SPEC 6: PATH はマシンにより異なる）
  2. `flutter devices --machine` の JSON を jq でパースし実機のみ抽出（`emulator == false` かつ `targetPlatform` が `^(ios|android)`。desktop/web/emulator は除外）
  3. `--device` を name/id に対し大文字小文字無視の**部分一致**で解決（se3 → iPhoneSE3、pixel → Pixel 7）。0件 → USB 接続・ロック解除（iOS Developer Mode / Android USB デバッグ）を案内 + 検出済み実機一覧、複数一致 → 候補列挙して終了
  4. `connectionInterface == wireless` は「USB 推奨」の警告を出して続行
  5. iOS × 非 Darwin → 「iOS ビルドは macOS のみ」でエラー終了（SPEC 3）
  6. `flutter run`（対話型）は使わず `flutter build ios|apk --$MODE` → `flutter install --$MODE -d <id>`（release 既定、`--debug` で debug）。`--flavor`/`--dart-define` は build にパススルー、install は flavor のみ
  7. 成功 → デバイス名 / 所要時間 / 生成物サイズ（iOS: `Runner.app` を `du -sh`、Android: 最新 apk を `ls -lh`）、失敗 → ビルドログ末尾 80 行をそのまま出力して非ゼロ終了（SPEC 2.3）
- **Android は全 OS 対応**（Windows/macOS/Linux で `build apk` → `install`）。iOS は macOS のみ。SKILL.md で Bash ツール timeout 900000（15分）を指示、`--list` サブコマンドあり
- **Windows 対応**: Windows CLI 機は `agents/linux` を実行しているため linux 版 skill-manager に入れれば自動配布（Git Bash で .sh 実行 = 既存スキルと同方式）。Electron GUI 版 `agents/windows` は skill-manager 自体が無いため対象外（現状どおり）
- **bash 3.2（macOS 標準）対応**: 空配列 + `set -u` で `${arr[@]}` が unbound になる問題を `${BUILD_ARGS[@]+"${BUILD_ARGS[@]}"}` 空安全イディオムで回避（TS テンプレートリテラル内は `\${` エスケープ）
- **対象**: `agents/{linux,macos}/src/services/skill-manager.ts`（2ファイル。定数 + `generateFlutterDeploySkillMd()` + `generateFlutterDeployScript()` + `ensureSkillFiles()` への mkdir/writeFile 追加）
- **検証**: `pnpm build` 全ワークスペース成功。dist から抽出した deploy.sh を `bash -n` 構文チェック + 擬似 flutter で `--list`／部分一致（pixel→Pixel 7）／iOS×Linux 拒否／未接続ガイダンス／bash 3.2 空配列展開を検証。linux/macos の deploy.sh は byte 完全一致
- **反映**: Agent のみの変更。**サーバー再起動不要**。Mac/Windows で `u`→`u` で Agent 更新（再接続時に `ensureSkillFiles` がスキルを配置）。実機テストはユーザー実施
- **教訓**: サーバー API を叩かないローカル実行スキルは serverUrl/token 不要で generator を引数なしにできる。bash 3.2 の空配列展開は必ず `+` 代替形イディオム（`${arr[@]+"${arr[@]}"}`）で守る

### #263: Devin プランモードの 2 通目が「(No response from AI)」になる不具合を修正 (2026-07-19)

- **症状**: Devin 専用マシンで #262 の対処後、1 通目は devin が正常応答するが、2 通目が「(No response from AI)」になる
- **根本原因**: 1 通目完了時に保存した Devin セッション ID を、2 通目で `-r <id>` として resume すると、CLI がエラーも出力も出さず **exit code 0 のまま空振り**する（`-r` + `-p`/`--agent-config` の組み合わせ問題）。既存の resume 失敗検出（3 Agent の ai-runner.ts）はすべて claude 用の `options.resumeSessionId` + `exit code 1` を前提にしており、devin は branch 内部で `loadDevinSessionId(projectPath)` を自前ロードするうえ今回は exit 0 のため、どの検出にも引っかからず空出力のまま通常完了扱いになっていた。さらに connection.ts の汎用リトライは claude セッションしかクリアしないため、単純にリトライしても再び同じ ID で resume して空振りする
- **修正**（`agents/{linux,macos,windows}/src/services/ai-runner.ts` の devin branch）:
  - `-r` で resume したセッション ID を関数スコープ変数（`devinResumedSessionId`）に記録
  - close ハンドラで「resume 使用 + 出力ゼロ」を **exit code 不問**で検出（`devinResumeEmpty`）→ 壊れた ID の再保存をスキップ → `clearDevinSessionId(projectPath)` で破棄 → `result.resumeFailed = true` を立てて既存の汎用リトライに委譲（`onOutput` は呼ばずリトライに完了通知を任せる）
  - リトライ時は devin branch が `loadDevinSessionId` → クリア済みで null → `-r` なしの新規セッションで実行（1 通目と同一フラグ構成で動作実証済み）。会話文脈は DevRelay がプロンプトに History context として毎回埋め込むため継続性は維持
- **対象**: `agents/{linux,macos,windows}/src/services/ai-runner.ts`（3ファイル、`clearDevinSessionId` を session-store から import 追加）。サーバー・shared・connection.ts・DB 変更なし
- **反映**: Agent のみの変更。サーバー再起動不要。対象マシンで `u`→`u` 更新
- **検証**: `pnpm build` 全ワークスペース成功

### #262: Devin 専用マシンで自動検出プロジェクトが claude 固定になる不具合を修正 (2026-07-19)

- **症状**: Devin 専用マシン（claude 未ログイン）で DevRelay 経由の送信が「Not logged in · Please run /login」で失敗。devin CLI 自体は端末で正常動作（`-p --prompt-file`・`--agent-config` とも成功）
- **真因**: agent.log で判明。Agent は devin ではなく **claude を SDK 経由で起動**していた（「Not logged in」は Claude Code の未ログインエラー）。#260 の `--agent-config` は無関係（そもそも devin に到達していない）
- **根本原因**: セッションの AI ツールは `Project.defaultAi`（DB）で決まるが、プロジェクト自動検出（`scanProjects`）が `defaultAi: 'claude'` を**ハードコード**していた（linux/macos/windows の 3 Agent）。#261 で config.yaml の `aiTools.default: devin` は正しく生成されるようになったが、この値はプロジェクト登録時の defaultAi に反映されていなかった。結果、Devin 専用マシンでも全プロジェクトが claude 扱い
- **修正**:
  - `scanProjects` / `autoDiscoverProjects` に `defaultAi: AiTool = 'claude'` 引数を追加し、ハードコードを置換（3 Agent）
  - 全呼び出し元（index.ts 起動時スキャン、connection.ts の rescan / projectsDirs 更新 / scaffold、windows electron の各 IPC）から `config.aiTools?.default || 'claude'` を渡す
  - 既存 projects.yaml エントリは変更しない（新規登録時のみ適用。#257 と同方針）
  - **UX 改善**: claude SDK / CLI 出力に「Not logged in · Please run /login」を検出したら、生エラーを出さず「⚠️ Claude Code が未ログインです。ログインするか `a` コマンドで別 AI（devin 等）に切り替えてください」と即座に案内（3 Agent）
- **対象**: `agents/{linux,macos,windows}/src/services/{projects,connection,ai-runner}.ts` + `index.ts`（linux/macos）/ `cli/commands/start.ts`・`electron/main.ts`（windows）。サーバー・shared・DB 変更なし
- **反映**: Agent のみの変更。サーバー再起動不要。対象マシンで `u`→`u` 更新
- **即時復旧**: コード反映を待たずに、セッションで `a` → `a devin` で AI を切替可能。または projects.yaml の `defaultAi: devin` 手動修正 + Agent 再起動で DB にも反映

### #261: Agent インストーラーの Claude Code 必須要件を撤廃（Devin 専用マシン対応）(2026-07-19)

- **背景**: Devin しか使わない端末に Agent を入れたいが、インストーラーが Claude Code を必須チェックして `exit 1` で弾いていた。Agent 本体は claude なしでも動作する（claude の spawn はセッション実行時のみ、devin 等は各自 spawn、起動時 `detectAndUpdateAiTools()` は見つかったツールだけ登録）ため、ブロックしていたのはインストーラーの事前チェックだけだった
- **修正**:
  - `scripts/install-agent.sh`: Claude Code チェックを必須 → 任意化。claude 未検出でも他 AI CLI（gemini/codex/aider/devin）があれば警告のみで続行、1 つも無くても続行（起動時自動検出が後から拾う）。config.yaml 生成を動的化（検出ツールのみ出力、`default` は claude > devin > gemini > codex > aider の優先順で最初に検出したもの、無ければ claude）
  - `scripts/install-agent.ps1`: 同様に `$Missing++` を廃し警告のみ・続行に変更。config.yaml 生成を動的化
- **対象**: `scripts/install-agent.sh`, `scripts/install-agent.ps1`（2ファイル）。Agent 本体・サーバー・shared・DB 変更なし
- **検証**: `bash -n` 構文チェック + config 生成ロジックのシミュレート（devin+gemini 検出時に `default: devin` を確認）。ps1 は目視レビュー（pwsh 不在）
- **反映**: スクリプトのみの変更。ビルド・再起動不要（新規インストール時に有効）

### #260: Devin プランモードの読み取り専用強制 (2026-07-18)

- **背景**: Devin plan 実行は `--permission-mode auto` だったが、`auto` は「安全と判断したツールを自動承認」するだけで厳密な読み取り専用ではなかった
- **修正**: plan 時に `--agent-config` フラグで一時 JSON ファイルを渡し、`Read(**)` のみ allow / `Write(**)` + `Exec(**)` を deny する方式に変更。exec 時は従来通り `--permission-mode dangerous`
- **対象**: `agents/{linux,macos,windows}/src/services/ai-runner.ts`（3ファイル）。サーバー・shared・DB 変更なし
- **一時ファイル**: plan 用 agent-config JSON はプロセス終了時に自動削除（既存のプロンプト一時ファイルと同じクリーンアップ経路）

### 新規プロジェクトの端末モードデフォルトを true→false に戻した (2026-07-17)

- **依頼**: 新規プロジェクトのデフォルト端末モード（Terminal Mode）をオンから元のオフに戻す
- **背景**: `0b32c83`（2026-06-21「feat: default terminalMode to true for new projects」）で `schema.prisma` の `Project.terminalMode` が `@default(false)` → `@default(true)` に変更されていた。コード側（`agent-manager.ts` 等）は DB のデフォルト値を参照するだけなので、変更対象はスキーマ 1 行 + DB カラムデフォルトのみ
- **修正**:
  - `apps/server/prisma/schema.prisma:114`: `terminalMode Boolean @default(true)` → `@default(false)`（コメントも「新規プロジェクトはデフォルト無効」に更新）
  - DB マイグレーション: `ALTER TABLE "Project" ALTER COLUMN "terminalMode" SET DEFAULT false`（psql で `column_default = false` を検証済み）
  - `npx prisma generate` で Prisma Client 再生成 → `pnpm build` 全ワークスペース成功
- **付随**: 直前に `@default(true)` で作成された `mimamori-flutter` も `terminalMode = false` に UPDATE。他の既存プロジェクトは変更なし（個別設定は WebUI/API で切替可能）
- **対象**: `apps/server/prisma/schema.prisma`（1ファイル・1行）+ DB カラムデフォルト。Agent・shared 変更なし
- **反映**: schema 変更 + build 済みのため `pm2 restart devrelay-server`（DB マイグレーション適用済み）。Agent 変更なし

### #259: Claude SDK モデル選択（#251）を macOS Agent へ移植（Fable 5 等が Mac で効かないバグ修正）(2026-07-16)

- **症状**: Settings で Plan=Claude Fable 5 / Exec=Claude Opus 4.8 を設定しても、Conversations の Model 列が Agent（マシン）によって異なる。Linux（x220）のプロジェクトは `fable-5` / `opus-4-8` と設定どおりだが、**Mac のプロジェクト（pixblog-flutter / term-flutter 等）はすべて `opus-4-6[1m]`（Claude CLI デフォルト）** になる
- **ユーザーの仮説「Mac の Claude Code が古いせい？」は誤り**。Agent 本体も最新（dad4e9c、実行中コードも新しい）
- **根本原因**: #251（Claude SDK モデル選択 `l` コマンド／Settings、2026-06-29）が `agents/linux` にのみ実装され、**`agents/macos` に移植されていなかった**。#256 で判明した「macOS ワークスペースは別実装で乖離しやすい」問題と同類。サーバー（`agent-manager.ts`、共通）は全 Agent へ `model` を payload 送信していたが、macOS Agent が黙って無視 → CLI デフォルト（opus-4-6[1m]）で実行されていた
- **修正**（linux 実装のミラー、macOS のみ）:
  - `agents/macos/src/services/ai-runner.ts`: `SendPromptOptions` に `model?: string` 追加、`sendPromptToAiSdk` の `sdkOptions` に `model: options.model` + `🧠 [SDK] Using model` ログ
  - `agents/macos/src/services/connection.ts`: `handleAiPrompt` / `handleConversationExec` の payload 型に `model?: string` 追加、exec→prompt 転送・本実行 `sendOptions`・resume 失敗リトライ `retryOptions` の 3 経路に `model: payload.model` を伝搬
- **仕様どおりの挙動（修正対象外）**: **端末モードのプロジェクトはモデル設定の対象外**（#251 の設計で SDK のみ適用）。x220/ribbon の pixblog（terminalMode=t）が opus-4-6[1m] なのはこの仕様
- **対象**: `agents/macos/src/services/{ai-runner,connection}.ts`（2ファイル）。サーバー・shared・linux Agent は変更なし。DB 変更なし。`pnpm build` 全ワークスペース成功
- **反映**: サーバー変更なしのため `pm2 restart` 不要。**Mac で `u`→`u`** で Agent 更新（macOS update ハンドラは #256 修正済みで `@devrelay/agent-macos` を正しくビルドする）

### #258: testflight が無関係サイトの巻き添えでロールバックされ ERR_SSL_PROTOCOL_ERROR になるバグ修正 (2026-07-08)

- **症状**: `testflight pixterm` が「✅ 作成しました」と成功を返すのに、ブラウザで `https://pixterm.devrelay.io` を開くと **ERR_SSL_PROTOCOL_ERROR**（TLS 証明書が未発行 = Caddy がこのドメインの設定を一切持っていない状態）
- **根本原因**: `testflight-manager.ts` の Caddy reload は `setTimeout(2000)` の非同期で、成功メッセージを返した後に `caddy validate` → `sudo systemctl reload caddy` を実行し、失敗すると catch で新サービスの設定ファイルを `sudo rm` してロールバックする設計
  - `caddy validate` は devrelay-server プロセスの実行ユーザー（**`devrelay`**）権限で走る
  - validate は設定内の `log` ディレクティブのログ出力ファイルを実際に**書き込みオープンしようとする**
  - 無関係な既存サイト `/etc/caddy/sites.d/ribbon-re.jp` が `log { output file /home/ribbon/sites/ribbon-re.jp/logs/access.log }` を持ち、その `access.log` は **`caddy:caddy` 所有・mode 0644**
  - `devrelay` はこのファイルに書き込めず `permission denied` → **validate 全体が失敗** → pixterm 自体は無関係なのに巻き添えで catch → `sudo rm` により設定が削除される → 証明書が発行されない
  - 一方、**実際の `sudo systemctl reload caddy` は成功する**（caddy サービスは `caddy` ユーザーで動作し access.log を所有・書き込める）。現に ribbon-re.jp / vixbtc とも HTTP 200 で配信中。つまり validate 前チェックだけが false negative を出していた
- **修正**: `createTestflightService`（新規作成）と clone 系の **2 箇所**から、壊れやすい `caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile` 前チェックを削除
  - `sudo systemctl reload caddy` 単体に依存する。これは caddy ユーザーで実行され、caddy が内部で新設定を検証 → **不正なら旧設定を保持したまま非ゼロ終了するフェイルセーフ**動作。genuine な失敗時のみ catch → ロールバックが働き自己修復する
  - reload 失敗時に `sudo rm` するロールバックロジック自体はそのまま維持
- **pixterm 即時復旧（運用）**: `/etc/caddy/sites.d/pixterm.devrelay.io`（`reverse_proxy localhost:9020` + `handle_errors` で placeholder フォールバック）を再作成 → `sudo systemctl reload caddy` → 証明書発行・placeholder 配信を確認。ポート 9020 に dev サーバー未起動のため HTTP ステータスは 502 だが placeholder body（Under Construction）はレンダリングされる（= 新規サービスの正常な初期状態）
- **対象**: `apps/server/src/services/testflight-manager.ts`（1ファイル、2箇所）。DB 変更なし。`pnpm build` 全ワークスペース成功
- **残る UX ギャップ（今回未対応）**: 成功メッセージを reload 完了前に返す設計上、reload が genuine 失敗した場合ユーザーへ通知が飛ばない。最小修正（validate 削除）に留めた

### #257: プロジェクト過剰検出の修正（scanProjects の登録済み再帰 + SDK/vendor 除外）(2026-07-05)

- **背景**: #255/#256 成功後、Mac で freeterm/termapp が認識された一方、副作用として約100件の過剰検出が発生
  - Flutter SDK チェックアウト（`development/flutter`）配下の examples/benchmarks/integration_tests/packages 等 ~90件（pubspec.yaml マーカー）
  - `devrelay_flutter/android`（settings.gradle）・`ios`・`macos`（.xcodeproj）・`ios/Pods` 等のネイティブ層サブフォルダ
  - `flutter/bin/cache/pkg/flutter_gpu`・`sky_engine`（キャッシュ内 pubspec.yaml）
  - さらに `ensureAutoClaudeMd` がこれらに CLAUDE.md を書き込み Flutter SDK 作業ツリーを汚染
- **根本原因**: `scanProjects()` が「**登録済み**プロジェクトの内部へ再帰する」ロジック。従来はマーカーが CLAUDE.md/.xcodeproj のみで実害が小さかったが、#255 の pubspec.yaml/settings.gradle 追加で登録済み `flutter`（SDK）/`devrelay_flutter` 内部が大量ヒットするようになった
- **修正**:
  - **プロジェクト検出時は登録済みでも内部へ再帰しない**（プロジェクト境界で探索を止める）。SDK・サブモジュール・ネイティブ層の過剰検出を防止
  - **vendor ディレクトリのブロックリスト**（`VENDOR_DIRS`）追加: `node_modules` + `Pods` / `build` / `DerivedData`
  - **Flutter SDK チェックアウト検出**（`isFlutterSdkCheckout()`）: `bin/flutter` + `packages/flutter` の両方があれば SDK とみなし登録も再帰もしない
- 対象: `agents/{linux,macos}/src/services/projects.ts`（計2ファイル）。DB/Server 変更なし。`pnpm build` 全ワークスペース成功
- **運用**: コード反映後、Mac の設定ファイル/DB に残る誤登録エントリと自動生成 CLAUDE.md は一回限りのクリーンアップで除去（teamexec + SQL）

### #256: Mac Agent の stale dist デッドロック解消 + `u` バージョン確認に実行中コード鮮度表示 (2026-07-05)

- **背景**: #254 / #255 を実装・コミット・プッシュしても Mac 実機で freeterm/termapp が認識されなかった。ask-member 診断で判明した真の根本原因は **stale dist デッドロック**
  - `u` → `u`（リモート更新）は git reset（ソース更新）・shared build まで exit=0 で成功していたが、update.log の agent build 行が `> @devrelay/agent@0.1.0 build .../agents/linux`（**linux をビルド**）となっていた
  - Mac が実際に実行するのは `agents/macos/dist`。3月21日版の古い update ハンドラは「`@devrelay/agent`（linux）をビルドする」旧バグ入りで、`agents/macos/dist` を一切再ビルドしない
  - → 実行中の dist が 3月21日のまま固定 → ソースに入っている修正（macos をビルドする正しいハンドラ）が永遠に反映されない鶏卵状態。#254/#255 は Mac 上で一度も動いていなかった。再起動は毎回成功していたが「再起動 ≠ 再ビルド」で古い dist を読み直すだけだった
- **即時修復（コード変更なし）**: teamexec で Mac 上に `pnpm --filter @devrelay/agent-macos build` を一度手動実行してデッドロックを外部から破壊。`detectProjectMarker`（projects.js）= 3件 / `rescanProjectsAndSync`（connection.js）= 4件を確認、dist mtime が Jul 5 に更新されたことを確認。その後ユーザーが Agent を再起動（Mac 再起動 / Restart ボタン / `u`→`u` いずれも可）して新 dist を読み込ませる
- **再発防止（`u` バージョン確認への実行中コード鮮度表示）**: git commit ベースの表示では stale dist を検知できず約3ヶ月潜伏したため、実行中コードの物理的な鮮度を可視化
  - Agent `handleVersionCheck()`: 実行中エントリファイル（`process.argv[1]`）の mtime を取得し、ローカルコミット日時（`git log %ai`）より古ければ `runningCodeStale: true` と判定。`AgentVersionInfoPayload` に `runningCodeMtime` / `runningCodeStale` を追加
  - Server `command-handler.ts`: `u` 1回目のバージョン確認応答（最新時・更新あり時の両方）に `実行中コード: <mtime> UTC` 行を追加。stale の場合は `⚠️ 実行中コードが古い可能性（再ビルド漏れ？ Agent を再ビルドしてください）` を表示
- 対象: `packages/shared/src/types.ts`（型2フィールド追加）, `agents/{linux,macos}/src/services/connection.ts`（handleVersionCheck に mtime 判定）, `apps/server/src/services/command-handler.ts`（formatRunningCodeLines ヘルパー + 2分岐に配線）（計 4 ファイル）
- DB 変更なし

### #255: プロジェクト検出マーカー拡張 + CLAUDE.md 自動配置 + exec 完了時再スキャン (2026-07-04)

- **背景**: #254 で scaffold + スキルを整備したが、対象マシン上の Claude はスキルを使わず素の `Bash: flutter create` を実行することがある（既にそのマシンにいるため API 経由スキルより直接実行が自然）。素の `flutter create` は CLAUDE.md を置かず、`looksLikeProject()`（CLAUDE.md / .xcodeproj のみ検出）が認識できないため DevRelay の一覧に現れなかった（Mac 実機で termapp が未認識）
- **検出マーカー拡張**: `looksLikeProject()` を `detectProjectMarker()` に再構成し、`pubspec.yaml`（Flutter）+ `settings.gradle` / `settings.gradle.kts`（Android）を検出マーカーに追加。副次効果として top-level 検出により `termapp/ios/Runner.xcodeproj` 等サブフォルダの誤登録も防止
- **CLAUDE.md 自動配置**: マーカー検出で**新規登録された**プロジェクトに CLAUDE.md が無ければ最小限のもの（検出タイプ付き）を自動生成（`ensureAutoClaudeMd()`）。「作成したプロジェクトには CLAUDE.md 必須」ポリシーを維持。既存プロジェクトは上書きしない・書き込み失敗は warn のみ（非致命的）
- **exec 完了時の自動再スキャン**: `rescanProjectsAndSync()` を追加し、exec モードの AI 実行完了時（通常 + --resume リトライの 2 経路）に projectsDirs を再スキャンして一覧を Server に同期。Agent 再起動を待たず新規プロジェクトが即座に一覧へ出現。plan モードでは走らない
- 対象: `agents/{linux,macos}/src/services/projects.ts`（マーカー拡張 + 自動 CLAUDE.md）, `agents/{linux,macos}/src/services/connection.ts`（rescanProjectsAndSync + exec 完了 2 経路配線）（計 4 ファイル）
- DB 変更なし・Server 変更なし（既存 `agent:projects` 同期を利用）

### #254: モバイル/マルチプラットフォーム scaffold テンプレート追加 (2026-07-04)

- **追加テンプレート**: 既存の `vite-react-web`（#240）に加えて 4 種を追加
  - `flutter-app` — `flutter create`（全 OS、要 `flutter`）
  - `android-kotlin` — 静的 Gradle Kotlin DSL テンプレート展開（全 OS、要ツールなし）
  - `xcode-swiftui` — `project.yml` + `xcodegen generate` で SwiftUI 最小 iOS アプリ（**macOS 専用**、要 `xcodegen`）
  - `empty` — CLAUDE.md + .gitignore のみの空プロジェクト（全 OS、用途未定向け）
- **生成方式**: CLI ジェネレータ方式（`flutter` / `xcodegen` はマシンにインストール済み前提、未検出時は `brew install` 等の案内エラーを返す）。Android は静的テンプレート
- **scaffold-templates.ts を構造化**: `SCAFFOLD_TEMPLATES` レジストリ（`kind: 'files' | 'command'`, `requiredTool`, `buildCommand`, `postCommand`, `postInstall`）。従来の npm install ハードコードを廃し per-template 化
- **handleScaffoldCreate 汎用化**: `commandExists()`（which/where）でツール検出 → `kind` 分岐。**全テンプレートで CLAUDE.md を必須配置**（`looksLikeProject()` が CLAUDE.md 検出ベースのため、これで作成直後に自動認識されて DevRelay に現れる）
- **OS 制限**: shared `SCAFFOLD_TEMPLATE_DEFS`（id / os / requiredTool の単一ソース）。サーバー `document-api.ts` が `Machine.managementInfo.os` を見て非対応テンプレート（例: Linux で `xcode-swiftui`）を 400 で拒否
- **macOS Agent に scaffold 機能を新規移植**: connection.ts（`server:scaffold:create` ハンドラ + handleScaffoldCreate + commandExists）、scaffold-templates.ts（linux からコピー、内容同一）、skill-manager.ts（`devrelay-create-project` スキル: SKILL.md + create.sh を移植）
- **スキル動的化**: SKILL.md のテンプレート表と create.sh の一覧を `SCAFFOLD_TEMPLATE_DEFS` から生成（対応 OS・要ツールも表示）
- 呼び出し: 既存 `POST /api/agent/scaffold` + `devrelay-create-project` スキルのみ（WebUI 追加なし）。Manager 経由「〇〇に Flutter プロジェクト作って」が可能
- 対象: `packages/shared/src/{types,constants}.ts`, `apps/server/src/routes/document-api.ts`, `agents/linux/src/services/{scaffold-templates,connection,skill-manager}.ts`, `agents/macos/src/services/{scaffold-templates(新),connection,skill-manager}.ts`（計 8 ファイル）
- DB 変更なし

### #253: Settings ページに Claude モデルのデフォルト設定 UI 追加 (2026-07-04)

- WebUI の Settings ページから Claude モデルの Plan/Exec デフォルトを設定可能に
- **設計判断**: Settings と `l` コマンドは同じ UserSettings キー（`claude_model_plan` / `claude_model_exec`）を共有 → last-write-wins で「後から変更した方が優先」を実現。サーバー変更ゼロ
- **追加**: SettingsPage に「Claude Model Settings」セクション（Plan/Exec 別ドロップダウン、変更時即保存）
  - `(default)` 選択時は DELETE API でキー削除して CLI 標準に戻す
  - `CLAUDE_MODEL_OPTIONS` は server の `AVAILABLE_MODELS` と同期（fable5 / opus-4-8 / opus / sonnet / haiku）
- 対象: `apps/web/src/pages/SettingsPage.tsx`（1ファイル）

### #252: `l` コマンドがセッション接続中に効かないバグ修正 + Fable 5 追加 (2026-07-04)

- **症状**: プロジェクト接続中（セッション有り）に `l` を送ると、モデル一覧が出ずに AI プロンプトとして処理される
- **根本原因**: `isTraditionalCommand()` に `'l'` の判定がなく、セッション接続中は `parseCommandWithNLP` が `{ type: 'ai:prompt' }` として AI に流していた
- **修正**: `natural-language-parser.ts` に `trimmed === 'l' || /^l\s+.+$/i` パターン追加（`'a'` コマンドと同じ 1 文字キー特殊対応）
- **追加**: `AVAILABLE_MODELS` に Claude Fable 5（id: `claude-fable-5`）+ Opus 4.8（id: `claude-opus-4-8`）を追加
  - フル ID 指定は CLI バージョン非依存で動作確認済み（CLI 2.1.197 + Node 20.20.0 で opus-4-6 / opus-4-8 / fable-5 の3パターンとも成功）
  - フル ID は SDK/CLI のエイリアス解決をバイパスして直接 API に渡るため、CLI・Node.js の更新不要
- 対象: `natural-language-parser.ts`, `command-handler.ts`（2ファイル）

### #251: Claude SDK モデル選択 `l` コマンド (2026-06-29)

- `l` コマンドで Claude SDK モードのモデルを Plan/Exec 独立に選択可能
  - `l` — モデル一覧 + 現在の設定表示
  - `l sonnet` — Plan/Exec 両方を変更
  - `l plan:haiku` — Plan のみ変更、`l exec:opus` — Exec のみ変更
- UserSettings に `CLAUDE_MODEL_PLAN` / `CLAUDE_MODEL_EXEC` を追加
- WS payload に `model` フィールド追加、Agent SDK の `sdkOptions.model` に適用
- 端末モードは対象外（Claude CLI 自体がモデル制御）
- 対象: 7ファイル（types, user-settings, command-parser, command-handler, agent-manager, connection, ai-runner）

### #250: MCP get_build_status の早漏 done:true 修正 (2026-06-29)

- **症状**: `approve_implementation` 直後に `get_build_status` を呼ぶと、exec 未完了なのに `done: true` + plan フェーズの古い summary を返す（再現率 100%）
- **根本原因**: BuildLog / AI メッセージの検索が plan フェーズと exec フェーズを区別していない
- **修正**: `exec` メッセージのタイムスタンプを基準点にして、exec 以降の BuildLog / AI メッセージのみ対象にする。exec 後に結果なしなら `phase: 'exec', done: false` を返す
- 対象: `apps/server/src/mcp/tools.ts`

### #249: MCP 承認フロー診断ログ追加 (2026-06-29)

- `⏱️ [APPROVAL]` / `⏱️ [MCP]` タイミングログを承認フロー全経路に追加
- Agent choice 検出 → Server request 受信 → broadcast → User 応答 → Agent 転送の全ステップを計測可能に
- 対象: `agent-manager.ts`, `mcp/tools.ts`, `ai-runner.ts`

### #248: Terminal mode AskUserQuestion の QuestionCard 表示修正 (2026-06-29)

- **症状**: terminal mode で Claude が AskUserQuestion を実行すると、WebUI に生 JSON + ツール承認ボタン（許可/拒否）が表示される
- **修正**: (1) `isQuestion: true` 追加 (2) `toolInput` を QuestionCard 互換 `questions` 配列に変換 (3) `terminalApprovalResolvers` に options 保存 (4) `resolveToolApproval` で `response.answers` のラベル→index 逆引き
- 対象: `agents/linux/src/services/ai-runner.ts`

### #247: WebUI cross-project output leakage fix (2026-06-29)

- **症状**: vixbtc の exec 完了出力が devrelay のチャットタブに表示された（同一マシン上の別プロジェクト）
- **根本原因**: `ChatPage.tsx` の `addMessageToTab`/`updateProgressOnTab`/`clearProgressOnTab` が、WS メッセージの `projectId` に該当するタブが存在しない場合にアクティブタブにフォールバック表示していた
- **修正**: projectId 指定ありで該当タブなし → メッセージを破棄（フォールバックしない）
- 対象: `apps/web/src/pages/ChatPage.tsx`

### #246: Remote MCP Server v1 (2026-06-28)

- `/mcp` エンドポイント（Streamable HTTP）で DevRelay の Plan/Exec/BuildLog 機能を MCP ツールとして公開
- **6ツール**: `list_projects`, `search_project_context`, `get_plan`, `get_build_status`, `submit_instruction`, `approve_implementation`
- **OAuth 2.1**: Dynamic Client Registration + PKCE 認可フロー + Google ログイン対応
  - `/.well-known/oauth-protected-resource` / `/.well-known/oauth-authorization-server` メタデータ
  - `POST /oauth/register` (DCR), `GET /oauth/authorize` (認可画面), `POST /oauth/token` (トークン交換)
  - Google OAuth 経由のパスワードレスアカウント対応（`mcp_redirect` パラメータで認可フローに復帰）
  - `application/x-www-form-urlencoded` カスタムパーサー追加（RFC 6749 準拠）
- 既存 API への薄いファサード設計（新規コアロジックなし）
- Claude モバイル（音声）から「devrelayのプロジェクト一覧見せて」→ ツール呼出成功を実機確認
- 依存追加: `@modelcontextprotocol/sdk`, `zod`
- 対象: `apps/server/src/mcp/`(新規ディレクトリ: server.ts, tools.ts, auth.ts, oauth.ts), `apps/server/src/index.ts`, `apps/server/src/routes/auth.ts`
- **実機テスト後の修正**:
  - OAuth トークンを DB (AuthSession) に永続化 — サーバー再起動後もトークン有効
  - `forceNewSession` フラグ — MCP submit で前回セッションの JSONL 注入・resume をスキップ（指示汚染防止）
  - MCP submit 時の `skipPermissions: true` — ツール承認を自動化
  - `get_plan` をゴーストプラン修正 — `requestLatestPlanFile(machineId)` を廃止、submissionId スコープの DB クエリに変更
  - `get_build_status` の DB フォールバック — progress tracker が古い場合に最新 AI メッセージから取得
  - Claude モバイルで submit→get_plan→approve→get_build_status の一連フローが完走を実機確認

### #245: Voice Assist サーバー側対応 (2026-06-27)

- **ChatProvider**: マルチプロバイダー（OpenAI/Anthropic/Gemini）のマルチターン chat インターフェース。JSON 構造化出力対応
- **voice-assist.ts**: `web:assist` → AI 処理 → `web:assist:response` のハンドラ。1ホップ + needLookup 2ホップ（v1 スタブ）
- **Settings UI**: `voice_assist_provider` カテゴリ追加（会話モード用 AI プロバイダー選択）
- 対象: `packages/shared/src/types.ts`, `apps/server/src/services/chat-provider.ts`(新), `apps/server/src/services/voice-assist.ts`(新), `apps/server/src/services/user-settings.ts`, `apps/server/src/platforms/web.ts`, `apps/web/src/pages/SettingsPage.tsx`

### #244: Terminal Mode JSONL Recovery + Haiku 要約 + Plan→Plan resume + exec→plan 記憶引き継ぎ + Terminal AI プロバイダー選択 (2026-06-27)

- **JSONL Recovery**: 完了時に画面から応答抽出できない場合、JSONL セッションファイルから最終 assistant テキストを復元
- **Haiku 要約**: 長い応答は Haiku/GPT-4o-mini で要約して表示（`agent:response:summarize` / `server:response:summarized` WS メッセージ）
- **Plan→Plan resume**: 前回も Plan なら `--resume` で会話継続（exec→plan は新規セッション、#238 暴走防止維持）
- **exec→plan 記憶引き継ぎ**: exec 完了時に MEMORY.md 更新指示 + exec→plan 切替時に前回 JSONL テキストをプロンプトに注入
- **Terminal AI プロバイダー選択**: OpenAI/Anthropic をユーザーごとに選択可能（Settings UI 追加）
- **Chrome extension prompt 対応**: `detectStartupChoicePrompt` の Esc パターンを緩和
- **バレットスクロールオフ対応**: `bulletEverObserved` フラグで誤エラー表示を抑制
- **extractClaudeResponse 汎用マーカー**: `【[^】]+】` パターンで全 DevRelay 指示ブロックを停止マーカー化
- 対象: 多数ファイル（terminal-runner.ts, terminal-parser.ts, ai-runner.ts, connection.ts, session-store.ts, output-collector.ts, agent-manager.ts, user-settings.ts, SettingsPage.tsx, types.ts）

### #243: Session expired 401 無限ループ + Terminal Mode AI Screen Analysis (2026-06-24)

- **症状 1**: 認証セッション期限切れ時、ChatPage の `loadOlderMessages` が ~30ms 間隔で 401 リクエストを無限発行。Agents ページにも "Session expired" 表示
- **根本原因 1**: `loadOlderMessages` の catch が `hasMoreHistory: false` を設定しないため、useEffect が即座に再トリガー → 無限ループ。また `api.ts` の `request()` に 401 セッション切れのグローバルハンドラがなく、ログイン画面にリダイレクトされない
- **修正 1a**: `api.ts` の `request()` に 401 + "Session expired" 検出 → `clearToken()` + `/login` リダイレクト追加
- **修正 1b**: `ChatPage.tsx` の `loadOlderMessages` catch に `hasMoreHistory: false` 追加でリトライループ破壊
- **症状 2**: Windows Terminal Mode で Claude CLI が起動・プロンプト受理するも API 未呼出で無応答。30 秒 extended-idle で完了するが画面内容が不明で原因特定困難
- **修正 2**: `terminal-runner.ts` の `newBullets === 0` パスに画面末尾 500 文字のダンプを追加（agent.log + ユーザーへの表示）
- **修正 3**: Terminal Mode AI Screen Analysis — PTY スクレイピングのヒューリスティックが失敗した場合に Claude Haiku で画面を解釈するフォールバック機構
  - **設計思想**: 通常パス（regex/ヒューリスティック, 95%+）はそのまま。異常時のみ AI 呼出で「モグラ叩き」を根本解消
  - **発火ポイント**: (1) Submit 検証（Enter 後 3秒無反応）→ AI が「入力欄に残ってる」と判断すれば自動 Enter 再送  (2) Extended idle（30秒無変化で完了扱い前）→ AI に確認
  - **通信フロー**: Agent → WS `agent:screen:analyze` → Server → Claude Haiku API (UserSettings の Anthropic キー) → WS `server:screen:analyzed` → Agent がアクション実行
  - **コスト**: Haiku ~$0.0006/回、発火率 1-5%
  - **安全性**: API キー未設定時はスキップ（現行動作維持）。タイムアウト 15秒。正常パスでは発火しない
  - **新規型**: `ScreenAnalysis`, `ScreenAnalyzeRequestPayload`, `ScreenAnalyzeResponsePayload`
  - **レビュー修正**: Extended idle AI チェックを boolean → カウンター（最大3回）に変更（AI `wait` 応答で無限ループ防止）。Submit 検証を API キー未設定環境でもヒューリスティックのみで実行
- 対象: `packages/shared/src/types.ts`, `apps/server/src/services/agent-manager.ts`, `agents/linux/src/services/terminal-runner.ts`, `agents/linux/src/services/ai-runner.ts`, `agents/linux/src/services/connection.ts`, `apps/web/src/lib/api.ts`, `apps/web/src/pages/ChatPage.tsx`

### #242: Windows Agent restart 後の接続停止バグ修正 (2026-06-24)

- **症状**: サーバーから `server:agent:restart` を送信して Windows Agent を再起動すると、新しいエージェントが接続後 `machineId: null` のまま停止。`server:connect:ack` が受信されない
- **根本原因**: `handleAgentConnect()` は多数の `await`（25 プロジェクト × upsert 等）を含む長い async 関数。`connectedAgents.set(machine.id, ws)` が関数末尾近くにあるため、途中で旧エージェントの ws close イベントが発火すると `handleAgentDisconnect` のレースチェックが通過し、machine を offline 化 + connectedAgents から削除してしまう。さらに project upsert で例外が発生すると ack 自体が送信されずエージェントは永久停止
- **修正 1**: `connectedAgents` 登録をトークン検証直後（DB 操作前）に早期化。旧 ws の terminate も同タイミング。これにより以降の await 中に old ws close が発火しても `handleAgentDisconnect` のレースチェック（`currentWs !== disconnectedWs`）が正しく機能して disconnect をスキップ
- **修正 2**: project upsert ループを個別 try/catch で保護。1 プロジェクトの失敗が ack 送信を妨げない
- **修正 3**: Agent 側の `startAppPing()` 内の即時 `sendAppPing()` 呼び出しを削除。接続直後は `currentMachineId` が常に null なので無意味、紛らわしい `⏳ App ping skipped (machineId: null)` ログを除去
- **修正 4**: Windows restart ハンドラの VBS 起動を遅延方式に変更。`start-agent.cmd` が `>> agent.log` でファイルを排他ロック保持するため、旧プロセスと新プロセスが同時に起動すると新 CMD がログファイルをオープンできずサイレントに失敗していた。`restart-agent.vbs` を動的生成し `WScript.Sleep 2000` で 2 秒待機してから `start-agent.cmd` を起動（`cmd.exe /c "ping ... & wscript"` 方式は spawn の引数クォーティングで壊れるため VBS に Sleep を組み込む方式を採用）。旧プロセスは即座に exit（100ms）
- 対象: `apps/server/src/services/agent-manager.ts`, `agents/linux/src/services/connection.ts`
- **設計判断**: `connectedAgents` への早期登録は、トークン検証さえ通れば正当な接続。以降の DB 操作が失敗しても ws は有効なので、disconnect handler のレースセーフティが最優先。Windows の遅延リスタートは Update ハンドラ（PowerShell が旧プロセスを kill してから起動）と異なり、restart は軽量に即 exit → VBS Sleep → 起動で対処

### #241: scanProjects が baseDir 自体の CLAUDE.md を認識しないバグ修正 (2026-06-21)

- **症状**: ホームディレクトリ直下に `CLAUDE.md` を置いても Agent がプロジェクトとして認識しない
- **根本原因**: `scanProjects()` の `scan()` 関数は `baseDir` のサブディレクトリのみ走査し、`baseDir` 自体に `CLAUDE.md` があるかチェックしていなかった
- **修正**: `scan()` 呼び出し前に `baseDir` 自体を `looksLikeProject()` でチェック。該当すれば `path.basename(baseDir)` 名でプロジェクト登録
- 対象: `agents/linux/src/services/projects.ts` — `scanProjects()` 関数（1 ファイル 8 行追加）

### #240: Manager（オーケストレーター）機能 v1 (2026-06-20)

**案B（オーケストレーター Agent + スキル）** で Manager 機能を実装。Manager は通常プロジェクト上の Claude Code として動作し、既存の ask/teamexec/Plan-Exec を再利用してユーザーの全 Agent を統括する。

#### 新規 API
- **`GET /api/agent/inventory`**: ユーザーの全マシン・全プロジェクト一覧（Team 登録に依存しない）。Manager のインベントリ確認用。`prisma.machine.findMany` + `getConnectedAgents()` でオンライン判定
- **`POST /api/agent/scaffold`**: 対象マシンにプロジェクト雛形を作成。バリデーション（`^[a-z][a-z0-9-]{2,29}$` + 予約語）→ WS `server:scaffold:create` 送出 → Agent 応答待ち（5 分 timeout）

#### 新規 WS メッセージ型
- `server:scaffold:create` (Server → Agent): `{ name, template, scaffoldDir? }`
- `agent:scaffold:created` (Agent → Server): `{ machineId, name, path, ok, error? }`

#### Agent 側変更
- **scaffold ハンドラ** (`connection.ts`): テンプレート展開 → CLAUDE.md/rules 配置 → `npm install` → プロジェクト再スキャン → `agent:projects` 通知 → `agent:scaffold:created` 応答
- **scaffold テンプレート** (`scaffold-templates.ts`): `vite-react-web` テンプレート（Vite + React 19 + TypeScript + Tailwind CSS v4）
- **スキル自動生成拡張** (`skill-manager.ts`): Agent 起動時に以下 2 つのスキルを `~/.claude/skills/` に自動生成
  - `devrelay-list-inventory`: `GET /api/agent/inventory` を呼び出してインベントリ一覧表示
  - `devrelay-create-project`: `POST /api/agent/scaffold` を呼び出してプロジェクト雛形作成

#### Server 側変更
- **テンプレート定義** (`apps/server/src/templates/web-templates.ts`): `vite-react-web` 1 種
- **agent-manager.ts**: `pendingScaffolds` Map + `handleScaffoldCreated()` + `executeScaffold()` 追加
- **document-api.ts**: inventory API 新設 + scaffold API 新設

#### Manager プロジェクト
- `.devrelay-output/manager-claude-md.md` として Manager 用 CLAUDE.md テンプレートを出力
- オーケストレーター行動規範: 聞き取り → 調査 → ブリーフ生成 → scaffold + ビルド委譲

#### 設計判断
- **`/api/agent/inventory` は Team に依存しない**: `/api/agent/members` は Team ベースのメンバー一覧（ask-member 用）、inventory は userId ベースの全プロジェクト一覧（Manager 用）。初期実装では members の `?detail=true` パラメータで統合しようとしたが、Team 未登録プロジェクトが見えない問題で分離
- **ask-member の inventory フォールバック**: `ask.sh` で `/api/agent/members` に一致がない場合、`/api/agent/inventory` で再検索。これにより Team 未登録プロジェクトにも ask / teamexec が可能。サーバー側の `ask-member` / `teamexec-member` API は `targetProjectId` + `userId` で所有権チェックするため Team 登録不要
- **接続プロジェクト方式**: teamexec 成功後にターゲットを「接続プロジェクト」として記憶。以降の `e` / `w` コマンドはそのプロジェクトに自動転送される。`d` / `disconnect` で解除。`UserContext.lastRemoteProjectId` / `lastRemoteProjectName` で追跡
- **terminalMode デフォルト true**: 新規プロジェクト（Agent スキャンで発見 or scaffold）は端末モード（PTY）がデフォルトに。既存プロジェクトは変更なし（DB に `false` で保存済み）
- **UserSettings.manager_project は v1 スキップ**: ルーティング未実装のため。Manager は通常プロジェクトとして接続するだけ
- **scaffoldDir は config.yaml に追加しない（v1）**: `projectsDirs[0]` をデフォルト使用

### #239: Terminal Mode — finish() 経由の正常完了で usageData が欠落するバグ修正 (2026-06-16)

- **症状**: pixmanual 等の端末モードプロジェクトで Conversations 画面の Model / Duration / Tokens が全て `-` 表示
- **根本原因**: `terminal-runner.ts` に `ptyProcess.onExit()` コールバックが **2 箇所** 登録されていた。正常完了（idle-and-prompt-ready, extended-idle-complete 等）は全て `finish()` 関数を経由するが、`finish()` 内の `onExit`（339 行目）は **usageData なし** で `resolve()` していた。トップレベルの `onExit`（991 行目）に usageData 抽出ロジックがあるが、Promise は既に解決済みのため到達しても無視される
- **修正**: `finish()` 内の `onExit` コールバックに usageData 抽出ロジック（JSONL 解析 + durationMs フォールバック）を追加。1 ファイル 1 箇所の変更
- **#238 との関係**: #238 で追加した durationMs フォールバック自体は正しかったが、`finish()` 内の onExit が先に resolve するため到達しなかった。今回の修正で #238 のフォールバックも `finish()` パスで正しく動作する
- 対象: `agents/linux/src/services/terminal-runner.ts`

### #238: Terminal Mode — --resume セッション暴走バグ修正 + usageData フォールバック (2026-06-15)

#### 問題 A: plan モードで --resume した際に前回 exec の実装作業を丸ごと再実行
- **症状**: pixmanual で Agent 更新後に「このプロジェクトの概要を教えて」（plan モード）を送信 → Claude が前回 exec セッションの実装作業（page.tsx 編集、ManualEditor 修正、ビルド・再起動）を丸ごと再実行
- **根本原因**: `sendPromptToTerminalClaude()` が mode（plan/exec）に関係なく常に `loadClaudeSessionId()` で前回セッション ID を読み込み、`--resume` で Claude CLI を起動。resume すると前回 exec の「プランに従って実装を開始してください」コンテキストが復元され、新しいプロンプトを無視して前回の作業を続行
- **修正**: plan モードでは `--resume` を使わない（`options.usePlanMode ? undefined : await loadClaudeSessionId()`）。exec モードのみ前回セッションを `--resume` で継続
- 対象: `agents/linux/src/services/ai-runner.ts`

#### 問題 B: Conversations 画面の Model/Duration/Tokens が全端末モードプロジェクトで空欄
- **症状**: pixmanual, pixblog 等の端末モードプロジェクトで Conversations の Model/Duration/Tokens が全て `-`
- **根本原因**: `parseSessionJsonlUsage()` は `~/.claude/projects/<hash>/<sessionId>.jsonl` を読むが、Claude CLI のインタラクティブモード（PTY 起動）は JSONL をこのパスに書き出さない。結果として usageData が常に null → DB に null で保存
- **修正**: JSONL 取得失敗時に durationMs だけを含む usageData フォールバックを追加。catch ブロックでも durationMs を伝搬
- 対象: `agents/linux/src/services/terminal-runner.ts`, `agents/linux/src/services/ai-runner.ts`

### #237: Terminal Mode — bypass permissions 自動承認 + 早期 exit リトライ + shell running 完了抑制 (2026-06-12)

#### バックグラウンドシェル実行中の早期完了防止（2 層防御）
- **症状**: mviewer で Claude が `npx electron-builder --win portable` をバックグラウンドで実行 → Claude がプロンプトに戻る → 5 秒アイドル + prompt ready → 完了判定 → `/exit` 送信 → ビルドプロセスも kill される
- **根本原因**: Claude CLI は Bash ツールをバックグラウンドで実行する場合があり、`✻ Cooked for 11s · 1 shell still running` インジケータを表示する。この状態でもプロンプト (`❯`) は復帰するため、既存の完了判定（idle + prompt ready + new bullets）が発動してしまう
- **修正（案 A — shell running 検出）**: 完了判定の `idle-and-prompt-ready` チェックに `hasRunningShells()` ガードを追加。画面に `still running` が含まれている間は完了判定を抑制する。`terminal-runner.ts` の `hasRunningShells(rendered)` 関数が `/still running/i` で検出
- **修正（案 B — exec プロンプト指示）**: 全 Agent（Linux/macOS/Windows）の exec モードプロンプト指示に「シェルコマンドはバックグラウンドではなくフォアグラウンドで同期実行すること」を追加。Claude が最初からフォアグラウンド実行を選ぶようになる
- **対象ファイル**: `agents/linux/src/services/terminal-runner.ts`（`hasRunningShells` 関数 + 完了判定ガード）、`agents/{linux,macos,windows}/src/services/output-collector.ts`（exec プロンプト指示追加）
- **設計判断**: 2 層防御（belt-and-suspenders）。案 A は Claude CLI のインジケータ表示に依存するが、案 B のプロンプト指示で Claude がフォアグラウンド実行を選ぶことで案 A の発動自体を減らす。両方合わせて確実にバックグラウンドビルドの途中 kill を防止

#### bypass permissions 確認プロンプトで「No, exit」を選んでいたバグ修正

#### bypass permissions 確認プロンプトで「No, exit」を選んでいたバグ修正
- **症状**: Windows の `--dangerously-skip-permissions` 付き terminal mode で、起動直後に exit(1) → リトライしても同じ → 毎回「✅ 完了（5〜10 秒）」で何も実行されない
- **根本原因**: `--dangerously-skip-permissions` は trust prompt とは別に **Bypass Permissions 確認プロンプト** を表示する: `1. No, exit` / `2. Yes, I accept`。trust prompt（`1. Yes, proceed` / `2. No, exit`）とは **選択肢の順序が逆**。Agent は startup choice prompt → WebUI 承認カード → ユーザー Allow → option 1（Enter）→ 「No, exit」が選ばれて exit(1)
- **修正**: `approveAllMode=true` 時、options に `"Yes, I accept"` パターンを含む bypass permissions 確認を検出したら **自動的にそのオプションを選択**（↓キー + Enter）。ユーザーに転送しない
  - `--dangerously-skip-permissions` を指定した = 明示的に受け入れ済みなので確認不要
  - `approveAllMode=false` の場合は従来通りユーザーに転送

#### プロンプト未送信の早期 exit で自動リトライ
- **症状**: 上記修正前は trust prompt 回答後の exit(1) でプロンプト未送信のまま「✅ 完了」と表示されていた
- **根本原因**: `ai-runner.ts` の早期 exit リトライ条件が `resumeSessionId` 存在時のみ発動する設計だった
- **修正**: `TerminalRunResult` に `promptSent: boolean` フラグを追加し、リトライ条件を「`promptSent === false` + 30 秒以内の早期 exit」に拡張。`--resume` 専用フォールバックを統合し、新規セッションの起動失敗もカバー
  - リトライ時、trust は保存済みなので正常起動する
  - `--resume` 付きの場合はセッション ID もクリアして再試行（従来挙動を維持）

#### startup choice 応答後のクールダウン + submit リトライ
- **症状**: bypass 承認後、Claude CLI の入力ハンドラ初期化完了前に `detectPromptReady` が `> Try "refactor..."` プレースホルダを検出 → プロンプトテキスト書き込み → テキスト消失 → 600 秒 first-bullet-timeout
- **修正 1**: startup choice 応答後に **3 秒のクールダウン**（`STARTUP_CHOICE_COOLDOWN_MS`）を設け、Claude CLI の画面遷移 + 入力ハンドラ初期化を待ってから `promptReady` を検出
- **症状**: 壊れた session ID（前回 bypass "No, exit" で exit(1) した際に保存されたもの）で `--resume` → 不安定な状態で起動 → プロンプト submit 後も応答なし
- **修正 2**: `promptSent=false` 時に Claude session ID を**保存しない**（`onExit` + `finish()` の 2 箇所）
- **症状**: プロンプトテキストは PTY に書かれた（renderedLen 増加）が、`\r` 送信後も Claude CLI が応答を開始しない（Windows ConPTY + Ink TextInput でのタイミング問題）
- **修正 3**: submit `\r` 後に画面変化を 1 秒ごとに監視、変化なければ `\r` をリトライ（最大 3 回）。submit 前待機も 400ms → 1000ms に増加

#### 診断改善
- PTY exit(code≠0, promptSent=false) 時に画面末尾 500 文字を agent.log にダンプ（エラー原因の診断用）
- リトライ後も `promptSent=false` の場合「❌ Claude CLI が起動できませんでした」エラー表示（「✅ 完了」の誤表示を防止）
- **対象ファイル**: `agents/linux/src/services/terminal-runner.ts`（`TerminalRunResult` + resolve 2 箇所 + submit リトライ + クールダウン + session ID 保存ガード）、`ai-runner.ts`（リトライ条件拡張 + エラーメッセージ）
- **設計判断**: `promptSent` フラグにより「プロンプトが実際に送られたか」を正確に判定。session ID 保存・`\r` submit・startup cooldown の 3 層で Windows ConPTY の不安定な挙動に対応

### #236: Terminal Mode の usageData 取得 + --resume 失敗時フォールバック (2026-06-12)

#### usageData 取得（JSONL 直読み方式）
- **問題**: 端末モード（Terminal Mode）のセッションは Conversations テーブルの Model / Duration / Tokens がすべて `-` 表示だった。SDK モードでは `result` イベントから取得するが、端末モードには相当する機構がなかった
- **方式**: セッション完了後に Claude CLI の JSONL セッションファイル（`~/.claude/projects/<hash>/<sessionId>.jsonl`）を直接読んで集計する。PTY に `/status` コマンドを送ってパースする方式は対話型 UI（タブ切替式）の処理が複雑で断念
- **実装**:
  - `terminal-parser.ts` に `parseSessionJsonlUsage(projectPath, sessionId)` 追加。JSONL の `type: "assistant"` 行から `message.model` と `message.usage`（input_tokens, output_tokens, cache_read/creation）を集計し `AiUsageData` 形式で返す
  - `projectPathToHash()`: プロジェクトパスから Claude CLI のディレクトリ名を生成（`/opt/devrelay` → `-opt-devrelay`、`d:\Programs\foo` → `-d-Programs-foo`）
  - `findSessionJsonlPath()`: 完全一致 → 末尾部分一致 → 全走査のフォールバック付き検索（日本語フォルダ名のエンコーディング差異に対応）
  - `terminal-runner.ts` の `TerminalRunResult` に `usageData?: AiUsageData` 追加。`onExit` で抽出したセッション ID（または `--resume` で渡した ID）を使って JSONL を読み、`durationMs` には PTY 実行時間をセット
  - `ai-runner.ts` の完了時 `onOutput(suffix, true, runResult.usageData)` で第3引数に usageData を伝搬
- **対象ファイル**: `agents/linux/src/services/terminal-parser.ts`、`terminal-runner.ts`、`ai-runner.ts`（計 3 ファイル）
- **設計判断**: JSONL 直読みは PTY パースより確実・シンプル。Claude CLI のセッション JSONL フォーマット（SDK と共通）に依存するが、構造が変わる可能性は低い

#### --resume 失敗時の自動リトライ
- **問題**: Windows マシンで端末モード起動 → `--resume b4872aff...` 付きで trust prompt 応答後に即 exit(1) → 18.5 秒で完了、何も実行されない
- **根本原因**: 古い/壊れたセッション ID で `--resume` すると Claude CLI が復元に失敗して exit(1) で死ぬ
- **修正**: `ai-runner.ts` の `sendPromptToTerminalClaude` に自動リトライを追加。以下の全条件を満たす場合にフォールバック:
  1. `resumeSessionId` が指定されていた（`--resume` 付き）
  2. 30 秒以内に終了（早期 exit）
  3. 出力が空（Claude が何も返さなかった）
  4. タイムアウト/Ask 中断ではない
  - リトライ時: `.devrelay/claude-session-id` を削除 → `--resume` なしで再起動（1 回のみ）
  - WebUI に「セッション復元に失敗しました。新規セッションでリトライします...」を表示

### #235: Terminal Mode の選択肢プロンプト二重検出バグ修正 (2026-06-10)
- **症状**: pixdraft を 4 月→6 月版に更新後初回 terminal mode 実行。trust prompt に option 1 を選択したが 5 秒後に同じ trust prompt が再 forwarding。Claude CLI が exit(1) で死亡、10.6 秒で完了、応答なし
- **根本原因**: `detectStartupChoicePrompt` が `extractFinalOutput(term)`（scrollback 10000 行全体）をチェックしていた。`\r` で trust 確認 → Claude が画面を切り替えた後もスクロールバック上部に旧 trust prompt テキストが残存 → 再検出。hash に question テキスト（画面上部に依存して不安定）が含まれていたため dedup もすり抜け
- **修正**: (1) choice prompt 検出の対象を**画面末尾 30 行に限定**（scrollback 上部の残骸を無視）。(2) hash を **options のみ**に変更（question を除外して安定化）
- **対象ファイル**: `agents/linux/src/services/terminal-runner.ts` — `runStartupDetection()` + mid-session onData の 2 箇所
- **設計判断**: Claude CLI の choice プロンプトは常に画面最下部に表示される UI 規約に依存（#232 の `extractChoicePrompt` 最下部優先と同じ方針）

### #234: Terminal Mode のカーソル選択型プロンプト（trust folder 等）で応答が効かないバグ修正 (2026-06-10)
- **症状**: clipped で初めて terminal mode を使用 → Claude CLI の「Quick safety check: Is this a project you trust?」フォルダ信頼確認プロンプトが表示 → WebUI の承認カードで option 1 を選択 → Claude CLI が応答せず 15 秒でスタートアップタイムアウト
- **根本原因**: Agent はすべての選択肢プロンプトに `${choice}\r`（番号タイプ + Enter）を送っていたが、Claude CLI の trust folder / Resume from summary プロンプトは**カーソル選択型 UI**（`❯` ↑↓キー + Enter）であり、番号タイプは受け付けない。今まで問題にならなかったのは既存プロジェクトが全て trust 済みで trust プロンプトが表示されなかったため
- **修正**: カーソル選択型（`detectStartupChoicePrompt` で検出、`Enter to confirm` パターン）の応答を **矢印キー移動 + Enter** に変更。option 1 は `\r`（Enter のみ）、option N は `\x1B[B` × (N-1) + 100ms 後に `\r`。テキスト入力型（ツール承認の bare `❯` 行）は従来通り番号入力のまま
- **対象ファイル**: `agents/linux/src/services/terminal-runner.ts` の 4 箇所（startup choice respond/fallback + mid-session choice respond/fallback）
- **設計判断**: カーソル選択型 vs テキスト入力型を検出関数で区別。`detectStartupChoicePrompt`（Enter to confirm パターン）→ 矢印 + Enter、`detectToolApprovalPrompt`（bare `❯` パターン）→ 番号 + Enter

### #233: Terminal Mode の exec セッション早期完了バグ修正 (2026-06-09)
- **症状**: pixblog に exec で「コミットプラン実行」を送信。Claude が `Bash(npm install && npm run build)` を呼んだ直後 **14 秒で完了扱い**。git commit は 0 件、続く「次は b かな？」も 21 秒で同様に早期終了
- **根本原因**: `IDLE_FOR_COMPLETION_MS = 1500`（1.5 秒）が短すぎた。Claude CLI はツール（Bash 等）完了後、次の API トークンが届くまで `❯` プロンプトを一瞬表示する。この隙間が 1.5 秒を超えると Agent が「応答完了 → `/exit` 送信」と誤判定していた。ツール呼び出しが多い exec セッション（build → git add → commit × N）ほど誤完了の確率が高い
- **修正**: `IDLE_FOR_COMPLETION_MS` を **1500 → 5000**（5 秒）に引き上げ。API レスポンス遅延（通常 1〜3 秒）を十分カバーしつつ、真の完了時の追加待機は +3.5 秒のみ（100 秒のセッションで約 3%）
- **対象ファイル**: `agents/linux/src/services/terminal-runner.ts:59`（1 行 + コメント更新）
- **影響**: terminal-mode 全セッションの完了検出が +3.5 秒遅くなるのみ。`EXTENDED_IDLE_FOR_COMPLETION_MS`（30 秒）との差は 25 秒あり extended-idle パスとの競合なし
- **設計判断**: ツール間 `❯` 隙間（1〜3 秒）< 閾値（5 秒）< extended-idle（30 秒）の 3 段階構成。最小限の変更で最大効果

### #232: Terminal Mode の choice prompt 抽出が過去履歴を拾うバグ修正 (2026-06-09)
- **症状**: pixblog（履歴 140 件・残コンテキスト 0%）に exec で「docs 更新してコミット」を送信したが、Claude のタスクが 1 行も実行されず `● こんにちは！何かありますか？` だけ返って完了
- **ログ解析**: Claude CLI が `--resume` 直後に「Resume from summary」承認プロンプト（3 オプション）を出したが、Agent は WebUI に **「PixBlogのプラン制限について教えてください。以下4点を確認したいです：」（4 オプション）** という**過去会話の文字列**を forwarding。ユーザーは option 1 を選択 → 実際は `1\r` が Claude の Resume プロンプトに送られて compact 実行 → 元の exec prompt のコンテキストが失われタスク消失
- **根本原因**: `agents/linux/src/services/terminal-parser.ts:409-470` の `extractChoicePrompt` は「**1,2,3,... の最長連続シーケンス**」を採用するヒューリスティック。スクロールバックに残った過去の番号付きリスト（4 オプション）が現プロンプトの 3 オプションより長くなり、過去側が優先採用されていた。`#228 続編 3` の「シーケンシャルな番号付けが続かない限り採用されない」前提は、たまたま連続した過去履歴には無防備
- **修正**: 「**最も下（最新）の有効シーケンス**」優先方式に変更。`num===1` 候補を画面下から遡って試し、forward に 2,3,... が続けば現プロンプトと判定。Claude CLI の choice プロンプトは常に画面最下部に表示されるため、最下部の `1.` を起点にすれば確実に現プロンプトに一致する
- **対象ファイル**: `agents/linux/src/services/terminal-parser.ts:409-475` の `extractChoicePrompt` 内 (2) ブロック
- **macOS / Windows**: Terminal Mode は Linux/Windows 限定（macOS 未対応）。Windows ユーザーも `agents/linux/dist/index.js` を実行するため Linux 側 1 ファイル修正で両 OS 反映
- **AskUserQuestion 互換性**: 説明文を間に挟む形式（option 1 の下にインデント説明 + option 2 ...）は candidates 収集段階で説明行を除外しているため従来通り正しく抽出される。飛び番（`5. Type something` + separator + `6. Chat about this`）も `nextExpected===6` で拾える
- **設計判断**: 「位置で決める（最下部優先）」を「長さで決める（最長優先）」より優先する。Claude CLI が画面最下部にしか current prompt を表示しない UI 規約に依存した堅牢な解決策
- **副作用**: なし。trust folder / Resume from summary / 会話中の tool 承認 / AskUserQuestion すべて画面最下部に表示される
- **検証**: pixblog のような長い履歴セッションで Terminal Mode = ON で exec → Resume プロンプトが正しく forwarding されることを確認。AskUserQuestion 形式の 6 オプションも従来通り抽出可

### #231: Devin CLI の exec モード書き込み権限修正 + ユーザー指定パス尊重 (2026-06-04)
- **症状 1**: Devin CLI 利用時、plan 後に `e`（exec）を送ってもファイル作成が「パーミッションエラー」で拒否される（Devin 自身が「`--permission-mode dangerous` を使うか `request_scope` で権限リクエストしますか？」と回答）
- **症状 2**: ユーザーが「ルートフォルダにおいてね」のように保存先を明示しても、AI が `.devrelay-output/` に置いてしまう
- **根本原因 1（症状 1）**: `ai-runner.ts` の Devin 分岐は `loadDevinSessionId()` → `-r <session-id>` で resume しつつ `--permission-mode dangerous` を渡していたが、**Devin は resume したセッションの元 permission-mode（auto）を保持して CLI フラグを上書きしない**。`.devrelay/devin-session-id` を削除して再試行すると書き込み成功することで確定（#227 の前提「`-r` なら permission-mode 変更が効く」が崩れていた）
- **根本原因 2（症状 2）**: `output-collector.ts` の `OUTPUT_DIR_INSTRUCTION` がプロンプト末尾に常時注入される強い指示（「**必ず** `.devrelay-output/` に保存」）になっており、ユーザーのプレーンテキストでの保存先指定より優先されていた
- **修正 1**: Devin の `-r` resume を **plan モード時のみ** に限定。exec モードでは新規セッションを起動して `--permission-mode dangerous` を確実に効かせる。非 Claude は `connection.ts` の `needsHistoryInPrompt` ロジックでプロンプトに会話履歴を常時注入しているため、`-r` 無しでもコンテキストは保たれる
- **修正 2**: `OUTPUT_DIR_INSTRUCTION` を「**特にパス指定がなければ** `.devrelay-output/` に保存」+「**ユーザーが明示的に保存先を指定した場合はその指示を優先**」に弱める。Linux/macOS は日本語、Windows は英語のまま、それぞれ同等の文言に
- **対象ファイル**:
  - `agents/linux/src/services/ai-runner.ts:803-808` — Devin `-r` を `options.usePlanMode` でガード
  - `agents/macos/src/services/ai-runner.ts:643-648` — 同上
  - `agents/windows/src/services/ai-runner.ts:209-214` — 同上
  - `agents/linux/src/services/output-collector.ts:154-156` — `OUTPUT_DIR_INSTRUCTION` 文言調整（日本語）
  - `agents/macos/src/services/output-collector.ts:154-156` — 同上
  - `agents/windows/src/services/output-collector.ts:154-156` — 同上（英語）
- **設計判断**: Devin の resume 仕様回避策として「mode が切り替わるタイミングは resume を無効化」が最も堅牢。session continuity は plan 中のみ保たれるが、plan→exec の境界は元々文脈リセットポイントなので問題ない。Claude / Gemini / Aider / Codex には Devin 分岐の変更は無関係（影響なし）
- **検証手順**:
  1. Devin CLI モードに切り替え、`.devrelay/devin-session-id` を削除
  2. plan モードで「ルートフォルダに HTML 作って」依頼 → プラン提示
  3. `e` → プロジェクトルート（cwd）に実際にファイル作成されることを確認
  4. パス指定無しで別ファイル依頼 → `.devrelay-output/` に作成され自動送信されることを確認

### #230: Windows Agent の Restart ボタンが効かないバグ修正 (2026-05-31)
- **症状**: WebUI の「Restart」ボタン押下 → Windows Agent がプロセス終了するが、自動で再起動してこない
- **根本原因**: `agents/linux/src/services/connection.ts:415-419` の `server:agent:restart` ハンドラは **PM2 / systemd / launchd による自動再起動を前提**として `process.exit(0)` するだけ。Linux/macOS では問題ないが **Windows にはサービスマネージャが存在しない**ため死んだまま
- **Windows のインストール構造**:
  - `start-agent.vbs` は `WshShell.Run` を 1 度だけ実行（ループなし）
  - `start-agent.cmd` は node を 1 度だけ起動（node 終了 = cmd 終了）
  - Startup フォルダ / Task Scheduler は OS 再起動・ログオン時のみ発火
  - **process exit 後の自動復活機構が一切無い**
- **修正**: restart ハンドラに Windows 専用分岐を追加。`process.exit(0)` する前に `wscript.exe "<binDir>/start-agent.vbs"` を `detached: true, stdio: 'ignore'` で spawn して新プロセスを独立起動（`handleAgentUpdate()` の Windows 末尾と同じパターン）。旧プロセスは 500ms 後に終了
- **対象ファイル**: `agents/linux/src/services/connection.ts`（Windows ユーザーも `agents/linux/dist/index.js` を実行するため、`install-agent.ps1:483` 参照）
  - import 追加: `existsSync` (fs)、`getBinDir` (./config)
  - restart ハンドラに `process.platform === 'win32'` 分岐 (+20 行)
- **動作**:
  - Linux/macOS: 既存動作のまま（分岐に入らない）
  - Windows: VBS を detached spawn → 新 node プロセス独立起動 → 500ms 後に旧プロセス exit
- **検証ログ**:
  ```
  🔄 Restart command received from server. Restarting...
  ✅ Relaunched via VBS: C:\Users\fwjg2\AppData\Roaming\devrelay\bin\start-agent.vbs
  ```
  数秒後に新しい DevRelay Agent バナー + `Connected to server` + `Authentication successful`
- **設計判断**:
  - **既存の handleAgentUpdate Windows 分岐と同じパターンを再利用**: update は Windows でも正常動作する（PowerShell スクリプト末尾で `restartCmd.command` 実行）。restart も同じ仕組みで成立するはず — という整合性確保
  - **macOS は修正不要**: launchd の `KeepAlive` で自動復活するため
  - **Linux も修正不要**: systemd の `Restart=always` または PM2 で自動復活するため
  - #197 で「`process.exit(0)`（PM2/systemd が自動再起動）」と書いていた前提が Windows では崩れていた

### #229: インストーラーで npm/pnpm の proxy config も自動投入 (2026-05-28)
- **背景**: プロキシ環境でインストーラーを実行した際、`HTTP_PROXY`/`HTTPS_PROXY` 環境変数だけでは `pnpm install` がプロキシを拾わない環境があり、ユーザーが事前に `pnpm config set proxy <URL>` / `pnpm config set https-proxy <URL>` を手動投入しないとビルドが失敗するケースが報告された（Windows + 企業プロキシ環境）
- **修正**: `--proxy <URL>` / `$env:DEVRELAY_PROXY` / 対話プロンプトでプロキシが指定された場合、環境変数セットに加えて以下を実行：
  - **`npm config set proxy/https-proxy`**: Node.js セットアップ完了直後、pnpm 自動インストール (`npm install -g pnpm`) 前に投入
  - **`pnpm config set proxy/https-proxy`**: pnpm 検出/インストール完了直後、`pnpm install` 前に投入
- **対象ファイル**: `scripts/install-agent.sh`（Linux + macOS, +18 行）、`scripts/install-agent.ps1`（Windows, +25 行）
- **動作**:
  - プロキシ未指定時は何もしない（既存ユーザー設定を壊さない）
  - 設定失敗時は warning 表示して続行（古い pnpm の挙動差吸収）
  - 完了サマリーに削除コマンド `プロキシ削除: pnpm config delete proxy && pnpm config delete https-proxy` を 1 行追加
- **設計判断**:
  - **2 段階で投入**: npm 設定は pnpm 自動インストール前に必要、pnpm 設定は `pnpm install` 前に必要。両者は独立で、`command -v` (sh) / `Get-Command` (PS1) で利用可能性をチェック
  - **永続化を許容**: 環境変数（プロセススコープ）ではなく `~/.npmrc` / `~/.config/pnpm/rc` に書き込まれ永続化されるが、これは意図的（次回 `pnpm install` / `pnpm build` でもプロキシが効くようにするため）。削除コマンドをサマリーに明示
  - **既存値を上書き**: DevRelay インストール = プロキシを使う意思表示として、既存の proxy/https-proxy 設定は上書きする
- **追加ドキュメント**: README の Proxy Configuration セクションに「npm/pnpm の proxy config も自動投入される」旨を追記、`rules/project.md` のインストーラーセクションに同様の設計判断を追記

### #228: 端末インタフェースモード（Terminal Mode） — PTY 経由で claude --continue を都度起動 (2026-05-23)
- **背景**: 2026/6/15 以降 Anthropic は Agent SDK の `query()`（`-p` 相当）をサブスク枠から分離。本機能の主目的は課金回避ではなく、(1) `claude --continue` の対話セッションを WebUI から自然継続する、(2) 多プロジェクト・低頻度・オンデマンドの利用実態に合わせて都度起動・都度終了で軽量化、の 2 点
- **AI Runner 第 6 の実行モード**: `aiTool === 'claude' && terminalMode` の場合のみ、Agent SDK ではなく PTY 経由で `claude --continue` を起動する分岐を `sendPromptToAi()` 冒頭に追加。`terminalMode = false`（デフォルト）なら既存実行パスに完全 no-op
- **新規ファイル**:
  - `agents/linux/src/services/terminal-runner.ts`: PTY 起動・対話・アイドルタイムアウト・キャンセル制御（`node-pty` + `@xterm/headless`）
  - `agents/linux/src/services/terminal-parser.ts`: プロンプト復帰・tool 承認・質問プロンプト検出（ANSI 除去後の末尾走査）
- **新規依存**: `@homebridge/node-pty-prebuilt-multiarch@^0.13.1`（PTY 起動、Linux/macOS/Windows のプリビルド同梱でビルドツール不要）、`@xterm/headless@^5.5.0`（仮想ターミナルで最終バッファ抽出）、`strip-ansi@^7.1.0`（出力整形）
- **node-pty フォークを採用**: 当初 `node-pty@1.x` を採用したが Linux x64 プリビルドが同梱されておらず、Agent ホストに `build-essential` / `python3` が必須で install スクリプトでビルド失敗が頻発。`@homebridge/node-pty-prebuilt-multiarch` は API 完全互換のまま Linux/macOS/Windows のプリビルド（node ABI 102/108/111/115/120/127/131/137 × x64/arm64/ia32/arm + musl variant）を GitHub Releases から自動 download するためビルドツール不要
- **完了検出**: アイドル 10 分無音をメイン基準、プロンプト復帰（`> ` / `│ > ` 末尾）を補助検出。`onData` 発火ごとにアイドルタイマーをリセット → 長時間思考中・長文出力中はタイムアウトしない
- **DB スキーマ**: `Project.terminalMode BOOLEAN DEFAULT false` を追加（マイグレーション `20260523_add_project_terminal_mode`）。**Project 単位の設定**（既存 `Machine.skipPermissions` / `Machine.disableAsk` の Machine 単位とはスコープが異なる）
- **API**: `GET/PUT /api/projects/:projectId/terminal-mode`（display-name パターン踏襲）
- **配信**: サーバーは `server:ai:prompt` / `server:conversation:exec` 送信時に DB から `Project.terminalMode` を取得して payload に含める。Agent は `SessionInfo.terminalMode` にキャッシュし、`sendOptions.terminalMode` 経由で AI Runner に渡す
- **WebUI**: チャットヘッダーに「端末」トグル追加（「自動承認」「Ask 無効」と並列）。状態キャッシュは `terminalModeMap: Record<projectId, boolean>` で **projectId をキー**（既存 2 つの machineId ベースと異なる点に注意）
- **キャンセル**: `cancelAiSession()` が PTY プロセスも対象に。SIGTERM → 5 秒猶予 → SIGKILL
- **ログ**: `~/.devrelay/logs/terminal-<sessionId>.log` に PTY 全出力（ANSI 込み）を append
- **Phase 1 の制限**: tool 承認の WS カード連動は未実装（Phase 3 で対応予定）。自動承認 OFF 時に CLI が承認プロンプトを出した場合は `2\r`（いいえ）を自動送信
- **OS スコープ**: Phase 1 は Linux Agent のみ。macOS / Windows は Phase 2 で展開予定
- **設計判断**:
  - Project 単位設定: プロジェクトごとに性質が違う（実験用 / 本番用）ため。Machine 単位の既存パターンには合わせない
  - サーバー側で毎回 DB 参照: WebSocket 配信のステートレス化を維持。`pushConfigUpdate` 経由のリアルタイム配信は採用しない（Project 数だけ送信先が増えるため）
  - tool 承認は Phase 3 へ分離: 画面パース実装は誤検出リスクが高い。最小実装で動作確認してから拡張
  - 「人間が WebUI から手動で 1 要求を投げる」運用前提（スケジュール起動・無人自動実行はスコープ外）

#### #228 同日中の hardening (2026-05-23、初回実装後の 13 連続 fix)

初回実装 `a975560` 直後から実機テスト（Linux pixblog / Windows mviewer）で次々と問題が噴出し、同日中に Linux + Windows 両方で完全動作するまで bug fix が連鎖した。残された設計判断と実装ノートを以下に集約する。

1. **`@xterm/headless` の CJS import エラー** (`8c5574f`): `import { Terminal }` で `SyntaxError: Named export 'Terminal' not found`。webpack バンドル済み CJS なので `import xtermHeadless from '@xterm/headless'; const { Terminal } = xtermHeadless;` のパターンに変更
2. **node-pty native ビルド欠落 → Agent クラッシュ** (`897795b`): `pnpm install --ignore-scripts` で `pty.node` 未ビルド → 起動時 require で死亡。terminal-runner を動的 import 化（端末モード未使用なら node-pty 自体をロードしない）し、Agent 全体は生存。install-agent.sh と `u` コマンドの buildSteps に `pnpm rebuild` を追加
3. **`node-pty@1.x` 自体を別フォークに置換** (`6ecc7d2`): Linux x64 プリビルド非同梱で `build-essential` 必須は運用上厳しい。`@homebridge/node-pty-prebuilt-multiarch@0.13.1` は Linux/macOS/Windows のプリビルドを GitHub Releases から自動 download、ビルドツール不要、API 完全互換
4. **信頼プロンプト検出 + xterm-headless スナップショット方式に切替** (`e516e10`, `bc755c3`): raw PTY バッファに strip-ansi すると `\x1b[5;3HAccessing\x1b[5;13Hworkspace:` が `Accessingworkspace:` に密着して regex マッチしない。`@xterm/headless` 仮想画面でレンダリングしたテキストを検出対象にする。`detectTrustPrompt` 追加 + 起動直後の信頼プロンプトを Enter で自動承認
5. **`❯` プロンプト認識 + 履歴再描画の suppress** (`180130c`): Claude CLI の入力カーソルは ASCII `>` ではなく U+276F `❯`。`detectPromptReady` の全パターンに `❯` を追加。`claude --continue` 起動時の prior session 大量再描画（4700 行越え）が WebUI に流れないよう、prompt-ready 検出までの snapshot 出力を抑制
6. **idle-based 完了検出 + 応答抽出**（`3b69949`）: Claude が応答中も入力ボックスの `❯` が画面に残るため、onData 駆動の "prompt-ready" 判定がタイマーをリセットし続けて完了しない。500ms の独立 setInterval で「画面が 1.5 秒変化なし + プロンプト復帰」を判定。実行中ストリームは廃止、完了時に `●` バレットブロックを抽出して 1 回送信
7. **プロンプト投入のチャンク化 + 明示 submit** (`e06922b`): 559 char の UTF-8 プロンプトを一括 write すると末尾の `\n\r` が CRLF 1 つに丸められて submit に至らず、Claude が入力待ちのまま 18 秒タイムアウト。末尾改行を除去し 200 char × 30ms ずつ書いて 400ms 待って単独 `\r` を送る
8. **承認プロンプトを既存 WS カード経路に bridge** (`f2c2707`): `extractChoicePrompt` で番号付き選択肢を抽出 → 既存 `ToolApprovalRequest` 形式で WebUI へ → 応答を `1\r`/`2\r` で PTY に書き戻し。WebUI / Discord / Telegram の承認カード UI は変更ゼロで端末モードに対応
9. **Windows で conpty.node が download されない fallback** (`7d24e8b`): Node 24 (ABI 137) + pnpm 10 + Windows の組み合わせで `pnpm rebuild` の prebuild-install が `build/Release/conpty.node` を配置しない既知問題（npm パッケージに Linux prebuild が同梱されていて check-prebuild が誤判定）。`install-agent.ps1` と Windows 向け update buildSteps に「`conpty.node` 存在確認 → なければ ABI 別 tarball を Invoke-WebRequest + tar.exe (Windows 10+ 標準同梱) で手動展開」を追加
10. **無音中の検出を polling 化** (`086ad8d`): ユーザーの直感的指摘「`claude` 起動はすぐなのでこの待ちがタイムアウトしてるのでは？」が正解。Claude CLI が信頼プロンプトを表示後すぐ入力待ちで無音化 → onData 発火しない → 検出されず 15s タイムアウト。`runStartupDetection()` を 250ms setInterval で polling、onData は fast path として併用。`pnpm rebuild "@homebridge/..."` も PowerShell の splat 誤解釈防止のため引用符化
11. **`detectPromptReady` が信頼プロンプトの `❯ 1.` 行を誤マッチ** (`861e7c6`): `^\s*[>❯]\s+\S` が `❯ 1. Yes, I trust this folder` にもマッチ → 信頼承認直後に即「prompt ready」発火 → trust の Enter 処理前にユーザープロンプト送信 → Claude が混乱して exit code 1。`(?!\d+\.)` の negative lookahead を追加し番号付き選択肢を除外。Linux pixblog は既に信頼承認済みのワークスペースだったため発火しておらず、Windows の fresh ワークスペースで初めて露呈
12. **`claude --continue` を drop**（`d587613`）: fresh フォルダでは `No conversation found to continue` で exit code=1 即死。1 要求 1 セッションの仕様にも合わない。args から `--continue` を外し、毎回 fresh セッション or `--resume` で復元する設計に変更
13. **`claude --resume <SDK session id>` で継続性を復元** (`a58c901`): ユーザーの手動検証で SDK の session ID（`.devrelay/claude-session-id`）が CLI の `--resume` で完全に resume できることが確認できた。両者は `~/.claude/projects/<hash>/sessions/<id>.jsonl` を共有しているため互換。`loadClaudeSessionId(projectPath)` で読んで args に `--resume <id>` を注入、CLI が同じセッションファイルに追記、SDK は次回その続きを読む = 自然な往復継続を実現

完成形の動作（Windows mviewer 検証ログ）:
```
🖥️ spawning: ...devrelay-claude.cmd --dangerously-skip-permissions --resume f6551e3a...
🔐 trust folder prompt → auto-confirming (XXXms after spawn)
✅ prompt ready (XXXms after spawn)
📨 メッセージを送信しました...
● [Claude の応答（前回のプランを記憶した状態）]
✅ 完了 X.X 秒
```

#### #228 続編: 思考フェーズ中の完了暴発修正 (2026-05-24)

`--resume` で復元したセッションへユーザープロンプトを submit した直後、応答が画面に rendering されているにもかかわらず agent が「Claude が応答しませんでした」エラーを出して `/exit` を送る症状が Windows mviewer で再発。実機 PTY ログ + スクリーンショットで原因を確定:

**根本原因**: Claude の「思考フェーズ」初期は PTY が無音になる（API リクエスト送信 → first token までの latency）。この間に `lastScreenChangeAt` が更新されず、`startCompletionCheck` の「画面アイドル 1500ms + プロンプト復帰中」だけで完了判定 → `finish('idle-and-prompt-ready')` 発火。**Claude が応答 `●` バレットを 1 つも出していないタイミング**で `/exit` を queue。Claude は思考完了後に応答を rendering してから queue された `/exit` を処理して終了するため、ユーザーには応答が届かない。

**修正** (`terminal-runner.ts`):
- `startCompletionCheck()` の完了条件に `newBullets > 0` を追加。応答 1 個目の `●` バレットが出るまで完了とみなさない。応答が始まれば lastScreenChangeAt がストリーミングで更新されるため誤発火しない
- 完全無応答ケースは既存の `IDLE_TIMEOUT_MS = 10 分` で safety net がかかる（`onData` ベース）
- `finish()` 内の "no new Claude bullet" 警告メッセージを「プロンプトの送信に失敗した可能性があります」（誤情報）から「Claude が応答テキストを出さずにセッションが終わりました（タイムアウト・早期終了・無応答エラーの可能性。logs/terminal-... を確認）」に修正

**確定までの経緯**: 初回は推測ベースで `detectPromptReady` 誤検知を疑ったプランを書いたが、ユーザーから「推定はやめよう」の指摘 → PTY ログ (`%APPDATA%\devrelay\logs\terminal-<sessionId>.log`) + スクリーンショットで「Claude は実際に応答していた」事実を確認し、原因を完了判定の暴発に修正。**PTY 全出力ログは Phase 1 から既に記録されており、こうした症状の事実確認に決定的に役立つ**

#### #228 続編 2: バレット検出を Map<text,count> 化 + 起動選択肢の WebUI ブリッジ + ストリーミング UX + fresh polling (2026-05-24)

`newBullets > 0` ガード追加後も、実機 Windows mviewer での連続テストで複数の段階的問題が露呈し、同日 6 連続 fix で本格安定化に至った。最終的に「ターミナルモードは Claude CLI の薄い UI ラッパ」という設計思想に整理された。

1. **診断ログ + first-bullet safety timeout** (`05a3f33`): 完了 check の早期 return ポイント全部に「なぜスキップしたか + 主要変数」のスロットル付きログ（5 秒 throttle）を追加。`approval-pending` / `cooldown` / `no-new-bullet` / `not-idle` / `prompt-not-ready` / `tool-approval-visible` を識別。加えて submit 後 N 分以内に `●` バレットが 1 つも出ない場合の強制完了（first-bullet timeout）を導入。最初 5 分、後に 10 分に緩和

2. **count-based → Set<text>-based 切替** (`42c076f`): 診断ログで `current=37 baseline=38 newBullets=-1` を観測。xterm-headless の scrollback default 1000 行が 40+ メッセージ復元で満杯になり、古い `●` 行が押し出されて `current < baseline` の負数になっていた。バレット行テキストの Set 差分で新規検知に変更し、scrollback を `10000` に拡張

3. **Set<text> → Map<text,count> 化** (`47613ca`): Set 切替後、`current=57 baseline=48unique` でも `newBulletLines.length === 0` で再びハング。原因は **同じ質問の re-ask で前回応答がすでに JSONL 履歴に保存されており baseline Set に同一テキストが含まれていた** こと。Set 比較では Claude が同じ応答を生成しても新規判定できない。`Map<text, count>` で per-text の出現回数を保持し `Math.max(0, current - base)` を合計するロジックに変更。これで「全く新しいテキスト」「同じテキストの再描画（re-ask）」「scrollback で trim された場合」すべてに対応

4. **起動時の選択肢プロンプトを WebUI に bridge** (`d208083`): Claude CLI が長セッション復元時に新規 3 択プロンプト（`Resume from summary (recommended) / Resume full session / Don't ask me again`）を表示するようになり、既存の `detectTrustPrompt` / `detectPromptReady` のどちらにもマッチせず startup timeout で失敗。「個別プロンプトごとに detect + auto-confirm を書き足すのは持続不可能」というユーザー指摘「ターミナルの考え方から変えないといかん気がする」を受け、設計思想を転換:
   - 旧: trust folder → agent 自動 Enter / 他のシステムプロンプトは未対応
   - 新: **任意の選択肢プロンプト → 既存の WS 承認カード経路で WebUI/Discord/Telegram に転送 → ユーザー応答を `<choice>\r` で PTY に書き戻す**
   - `detectStartupChoicePrompt`（`Enter to confirm · Esc to cancel` + 番号付き選択肢の共通パターン）を追加。`extractChoicePrompt` の regex を拡張して先頭 `❯`/`>` カーソルマーカー（起動時の `❯ 1. Yes` 形式）を許容。trust folder 専用の auto-confirm は削除して汎用経路に統合。`onChoiceRequest` 未配線の自動実行環境では option 1 自動選択でフォールバック
   - 将来 Claude CLI が新規プロンプトを追加してもコード変更不要、ユーザーに重要な選択権が戻る（summary vs full session 等）

5. **バレット逐次ストリーミング + 思考ハートビート** (`089aaba`): ユーザー指摘「いま動いてる画面の動きが全然でないから状況がわからん。画面キャプチャを定期的に投げるってのはどう？？」を受け、これまで「メッセージ送信 → ✅完了」の間が完全にブラックボックスだった端末モードに進行可視化を追加:
   - **バレット逐次配信**: 完了 check 内（500ms 間隔）で baseline 超え + 未送信のバレット行を発見次第 `opts.onOutput` で WebUI に配信。`sentBulletCounts: Map<text, number>` で per-text 送信数管理、200 char で truncate
   - **思考ハートビート**: バレット未到来 + 直近 20s バレット送信なし + 30s 間隔 max で `extractThinkingIndicator(rendered)` から「Cogitating for 28s · 64 tokens」「Doing (4s · 24 tokens)」等を抽出して `⏳ [60s 経過] Doing (109 tokens)` 形式で配信
   - 最終 `extractClaudeResponse` 配信（plan 本文の整形済みブロック）は維持。バレットヘッダはストリーミング分と最終分で 1 回ずつ表示される軽い重複あり、本文の supporting text は最終応答にしか含まれないため情報量自体は重複ではない
   - `extractThinkingIndicator` は末尾 10 行から `\b\d+\s*tokens?\b` または `\bfor\s+\d+[sm]\b` パターンを検出し動詞インジケータを抽出

6. **fresh xterm buffer polling + 10 min timeout** (`a997e8c`): heartbeat 追加後の実機テストで「画像 6 枚 + 113k トークン履歴」プロンプトが 5 分ハング → first-bullet timeout で失敗。診断ログから `lastRenderedForChangeTracking` が 113s 時点で `renderedLen=71351` に **フリーズ** していることが判明（PTY 側では "Doing (4s · 24 tokens)" 等が流れ続けていた）。`lastRenderedForChangeTracking` は onData ハンドラ内でのみ更新されるため、xterm 内部状態（sync update mode 等）の影響で `rendered === lastRenderedForChangeTracking` が常時成立する状況になるとトラッカーが固まる
   - 修正: completion check setInterval の冒頭で必ず `extractFinalOutput(term)` を呼んで fresh rendered を取得し tracker も同時に更新。以降の `streamNewBullets` / `sendHeartbeat` / `countNewBullets` / `detectPromptReady` 全部 fresh ベース
   - `FIRST_BULLET_TIMEOUT_MS` を 5 → 10 分に緩和（画像複数 + 長セッションだと 5 分超は普通）
   - 60s ごとに fresh rendered の末尾 200 字を `📷 screen tail` 形式で agent.log に dump（将来同様症状の診断用）

完成形の動作（期待値）:
```
🖥️ spawning: ...devrelay-claude.cmd --dangerously-skip-permissions --resume f6551e3a...
📜 startup choice prompt → forwarding to user (3 options, ...): "Resuming the full session will consume..."
✅ user chose option 1 for startup choice
✅ prompt ready (XXXXms after spawn)
📨 メッセージを送信しました...
⏳ [30s 経過] Doing (3s · 50 tokens)
⏳ [60s 経過] Doing (8s · 120 tokens)
● Bash(grep wheel renderer.js)
● Read(renderer.js)
● showPages の末尾に wheel ハンドラを追加します。
[最終 plan 本文]
✅ 完了 X.X 秒
```

#### #228 続編 3: UX 連発修正 + AskUserQuestion 対応 + 会話継続性復元 (2026-05-26 〜 2026-05-28)

#228 続編 2 で機能完成後、実機 Windows mviewer で連続テストを行ったところ、**ストリーミング配信 / 最終応答 / 完了判定 / 会話継続** の各レイヤーで複数の症状が出て連続 9 commit で安定化に至った。最終的に「ターミナルモードは Claude CLI の薄い UI ラッパで、SDK と同じファイルでセッション継続する」という設計思想が完成。

1. **バレットを Set で 1 度きり配信** (`bf93885`): 同じバレットが 30+ 回 WebUI に流れる事故。Map<text,count> の delta 合計を streaming にも流用していたが、Claude UI の画面再描画で scrollback に重複コピーが蓄積し「同テキストの再描画 = 新規描画」と誤判定。streaming は Set<text> で一度きり配信 + 完了判定は Map<text,count> 差分、と用途別に分離

2. **prefix フィルタ + 1.5s debounce** (`c1e2b37`): Set 化後も「`● ビルドはパ` (途中) と `● ビルド設定を確認しました。既存の dist...` (完全)」の partial 文字列が両方流れる症状。Claude のストリーミング rendering 中に scroll-up された行の途中状態が scrollback に確定するため。`STREAM_DEBOUNCE_TICKS = 3 ticks (1.5s)` 安定待ち + 別候補が prefix として持つ場合スキップ で吸収

3. **会話中の AskUserQuestion「Enter to select」型を bridge** (`6ca8c09`): `detectStartupChoicePrompt` の regex が「Enter to **confirm**」専用で AskUserQuestion の「Enter to **select** · ↑/↓ to navigate · Esc to cancel」を取りこぼし、加えて post-promptReady の onData ハンドラに `detectStartupChoicePrompt` 自体が未配線だった。regex を `(?:confirm|select)` 両対応に拡張 + onData ハンドラに mid-session choice 検出ブロックを追加（`detectToolApprovalPrompt` の前に置く）

4. **最終応答を最新ブロックのみに絞る** (`1f6e1d6`): `baseline=0unique current=339 new=339` の状態で `extractClaudeResponse` が全 scrollback を dump して 7708 chars の巨大ゴミ応答になる症状。旧実装「baseline に無い最初のバレットから次の separator まで」は baseline=0 で破綻。新ロジックは入力枠を anchor として下から走査 → 最後の `●` バレット = 最新応答の末尾 → そこから上方走査して `Previous conversation:` / `User:` / 連続空行 / banner で停止 → そのブロックのみ返す

5. **ツール呼び出しバレットを stream + 最終応答で除外** (`19e27cf`): `● Bash(...)` / `● PowerShell(...)` / `● Read(...)` / `● Reading 1 file…` / `● Write(...)` / `● I used the wrong shell.` 等がコンソールを埋める症状。`isToolCallBullet(text)` を追加して既知ツール名 (Bash/PowerShell/Read/Reading/Write/Update/Edit/MultiEdit/Searching/Glob/Grep/TodoWrite/WebFetch/WebSearch/NotebookEdit/Task/Background/I used the wrong shell) で始まるバレットを除外。`⎿` で始まる tool 出力サマリ行も除外。SDK モードと同じ「ツール実行は user に直接見せず説明文だけ送る」流儀に揃える

6. **延長アイドル完了パス + partial バレット filter** (`1851fa5`): Claude が `npm run build` 等のバックグラウンドタスク実行中は `❯` カーソルが隠れて `detectPromptReady` 永遠 false → 10 分 IDLE_TIMEOUT で異常終了する症状。`EXTENDED_IDLE_FOR_COMPLETION_MS = 30_000` を導入し、`detectPromptReady=false` でも 30 秒以上画面変化なし + 新規バレットあり → `extended-idle-complete` で正常終了。並行して `isLikelyPartialBullet`（本文 8 文字未満 + 完全な区切り文字無し）を追加して `● ビルドはパ` / `● I used the wron` / `● Rea` 等の途中文字列を弾く。`isToolCallBullet` の regex も `[\s(.]` に拡張して `I used the wrong shell.` の period 直後パターンに対応

7. **terminal mode は prompt への history 注入を skip** (`62fcb8b`): ユーザーが「マウスのまんなかくるくるでページ送れるけど Leeyes より遅い気がする」と新規質問しても Claude が build / color / folder の過去トピックばかり返答する症状。`connection.ts` で `--resume` 無しの Claude は `Previous conversation:` 形式の会話履歴を prompt に注入していたため、Claude が過去文脈に強く引きずられて新規質問を無視していた。**SDK Claude と違って terminal mode は Claude CLI 自身が JSONL でセッション管理する**ため history 注入は不要。`isClaudeTerminalMode` 判定を追加して terminal mode は `needsHistoryInPrompt = false` 強制

8. **AskUserQuestion の選択肢抽出を「最長連続シーケンス」化** (`457d654`): Claude が AskUserQuestion で 6 択を表示するのに `extractChoicePrompt` が null を返して WS カードが届かない症状。旧実装は「連続する番号付き行」前提だったが、AskUserQuestion は option 行の間にインデント説明文を挟むため cluster が即切断されていた。「全 numbered option を収集 → 1, 2, 3, ... の最長連続シーケンスを採用」方式に変更。インデント説明文 / `─────` separator / `6. Chat about this` 等が間にあっても正しく検出

9. **terminal mode 終了時に Claude CLI session id を保存** (`6a145d5`): 7 番の修正で history 注入を切ったため会話の文脈が完全に失われ、ユーザーが「もう一回聞いて」と送っても Claude が「文脈不明」と返す症状。`.devrelay/claude-session-id` ファイルは SDK Claude 経路でしか書き込まれず、terminal mode しか使わない project では不在 → `--resume` 引数が付かない → 毎回 fresh session。Claude CLI 終了時に PTY に出る `Resume this session with: claude --resume <UUID>` から UUID を抽出して `saveClaudeSessionId` でファイル保存。次回 spawn で `--resume <id>` が効いて Claude CLI が JSONL から会話を完全復元。SDK と同じファイルを使うため SDK ↔ terminal mode の双方向継続も自然に成立

完成形（2026-05-28 時点）の動作フロー:
```
[1 回目]
spawn: claude --dangerously-skip-permissions
→ ● Claude の応答（ツール呼び出しは隠す、テキストバレットのみ stream）
→ AskUserQuestion なら WS 承認カード送信 → user 選択 → Claude 応答続行
→ /exit (agent finish)
→ 💾 captured Claude session id: f6551e3a...

[2 回目]
spawn: claude --dangerously-skip-permissions --resume f6551e3a...
→ Claude CLI が JSONL から会話を復元
→ user 質問 → Claude が過去文脈を踏まえて回答
```

### #227: Devin CLI 修正 — stdin クラッシュ・パーミッション・出力・セッション継続 (2026-05-05)
- **stdin パイプでクラッシュ修正**: Devin CLI は stdin パイプで panic → `--prompt-file` 一時ファイル経由に変更
- **パーミッションモード分岐**: Devin は `plan` モード非対応 → plan=`auto` / exec=`dangerous` にマッピング
- **プレーンテキスト出力対応**: JSON パース失敗時にテキストとして蓄積・送信（Gemini/Aider/Codex にも効果）
- **セッション管理**: `-c` → `-r <session-id>` に改善。`devin list --format json` で実行後にセッション ID を取得・保存。`x` コマンドでクリア
- **非 Claude の会話履歴注入**: Devin/Gemini 等では常にプロンプトに会話履歴を含める（Claude は SDK --resume で不要）
- 全 Agent（Linux/macOS/Windows）の `ai-runner.ts` + `connection.ts` + `session-store.ts` に実装
- **設計判断**: `-r` は明示的セッション ID 指定のため permission-mode 変更が確実に効く（`-c` の「前セッション設定保持」問題を解消）。一時ファイルは close ハンドラで確実に削除

### #226: AI ツール自動検出 + config.yaml 自動追加 (2026-05-05)
- Agent 起動時に `which`/`where` で全既知 AI ツール（claude/gemini/codex/aider/devin）を自動検出
- config.yaml に無いツールを自動追加（`detectAndUpdateAiTools()`）
- 全 Agent（Linux/macOS/Windows）の `config.ts`、`index.ts`、`status.ts` に実装
- `devrelay status` のツールリストに `devin` を追加（#225 で漏れていた）
- **設計判断**: 追加のみ・削除しない（オフライン環境で設定が消えない）。既存のカスタムパス設定を上書きしない

### #225: Devin CLI 統合 (2026-05-05)
- `AiTool` 型に `'devin'` を追加（`packages/shared/src/types.ts`）
- `AI_TOOL_NAMES` に `'Devin CLI'` 表示名を追加（`packages/shared/src/constants.ts`）
- 全 Agent（Linux/macOS/Windows）に Devin CLI spawn 実装:
  - `getAiCommand()` に `case 'devin'` 追加
  - `sendPromptToAi()` に Devin 分岐追加（`-p --permission-mode dangerous`、stdin プロンプト渡し）
  - `getAvailableAiTools()` に devin 追加
  - `AgentConfig.aiTools` に `devin?: { command: string }` 追加
- Server / WebUI / DB は変更不要（`Session.aiTool` は String 型、UI は `AI_TOOL_NAMES` から動的生成）
- **設計判断**: Gemini/Codex/Aider と同じ spawn パターンを踏襲。Devin for Terminal の CLAUDE.md 互換・`-p` 非対話モードを活用。Cloud API (v3 REST) は将来対応

### #224: testflight アクションゲーム (knightmare) + バグ修正 (2026-05-05)
- **testflight knightmare**: 魔城伝説風の1人プレイ縦スクロールアクションゲームを作成
  - Phaser 3 Arcade Physics、プログラム生成グラフィクス（外部画像不要）
  - スマホ仮想パッド（左: ジョイスティック移動 / 右: 攻撃ボタン）
  - 敵3種 + ボス戦 + パワーアップ4種（Speed/Weapon/Shield/1UP）
  - URL: https://knightmare.devrelay.io
- **セッション重複開始の修正**: `startAiSession()` で既存セッション検知時に throw → ログ出力 + return（race condition 対策）
- **testflight DATABASE_URL 注入**: `deployPhaserTemplate()` の `prisma db push` に個別 DATABASE_URL を明示注入（本体 DB wipe 事故の再発防止）

### #222: 通知 API + FCM プッシュ通知 (2026-04-07)
- `Notification` DB テーブル追加（userId, type, projectId, projectName, title, body, isRead, createdAt）
- 通知サービス（`notification-service.ts`）: 作成、一覧取得（カーソルページネーション）、全既読化、未読数取得
- API エンドポイント: `GET /api/notifications`, `POST /api/notifications/read-all`, `GET /api/notifications/unread-count`
- 通知レコード生成: AI 処理完了時（type=response）、ツール承認待ち時（type=approval）
- `POST /api/notifications/read-all` の空ボディ 400 エラー修正（Flutter の Content-Type: application/json + 空ボディ対応）

### #221: FCM（Firebase Cloud Messaging）モバイルプッシュ通知 (2026-04-05)
- `firebase-admin` パッケージ追加、`fcm-service.ts` 新規作成
- API エンドポイント: `POST /api/push/fcm/subscribe`, `POST /api/push/fcm/unsubscribe`
- 通知トリガー: AI 処理完了（✅ projectName）、ツール承認待ち（🔐 ツール名）
- iOS/Android 固有設定（APNs sound/badge、Android channel）
- `FIREBASE_SERVICE_ACCOUNT_PATH` 未設定時は無効化（グレースフルデグラデーション）
- 無効トークン自動削除（`messaging/registration-token-not-registered`）

### #220: Windows Agent の ask/teamexec が 400 エラーになるバグ修正 (2026-04-05)
- **根本原因**: Windows (Git Bash) + 企業プロキシ環境で `curl -d "$JSON_BODY"` が Content-Length 不一致を起こす
- `jq` 出力の CRLF を `tr -d '\r'` で除去（Windows 改行コード対策）
- `curl -d "$JSON_BODY"` → `printf '%s' "$JSON_BODY" | curl -d @-` に変更（パイプ渡しで Content-Length を確実に一致）
- Linux/macOS Agent の ask.sh テンプレート（skill-manager.ts）両方を修正

### #219: メッセージ重複表示修正 — DB messageId による ID ベース重複排除 (2026-04-05)
- **根本原因**: WS メッセージにクライアント生成 ID (msg_123)、API に DB ID (cuid) → マージで重複検出不可。また DB に本文のみ保存、WS は contextInfo（📊 Rate Limit）付きで配信 → コンテンツ不一致
- `web:response` / `web:user_message` に DB の `messageId` を付与（サーバー → クライアント）
- クライアントが `messageId` をメッセージ ID として使用（API 取得時の ID と一致）
- DB に contextInfo + output を保存（WS 配信内容と一致）
- **設計判断**: ID ベース重複排除が最も確実。コンテンツ比較は 30 秒窓フォールバックとして残す

### #218: macOS Agent の `u` コマンドが自分自身をビルドしていないバグ修正 (2026-04-05)
- **根本原因**: macOS Agent の更新スクリプト（buildSteps）が `pnpm --filter @devrelay/agent build` を実行 → Linux Agent（`@devrelay/agent`）のみビルドし、macOS Agent（`@devrelay/agent-macos`）がビルドされない
- `pnpm --filter @devrelay/agent build` → `pnpm --filter @devrelay/agent-macos build` に修正
- これにより skipPermissions 等の新機能が macOS Agent の dist に反映されず、WebUI のトグルが効かなかった問題が解決

### #217: Windows インストーラー 旧プロセス停止修正 + PID ファイル (2026-04-04)
- **根本原因**: `tasklist /FO CSV` の出力にはコマンドライン情報がなく、`-match 'devrelay'` が常に失敗 → 旧 Agent プロセスが殺されない → 旧トークンで接続し続ける
- PID ファイル方式を導入: Agent 起動時に `agent.pid` を書き込み、インストーラーから PID 指定で確実に停止
- フォールバック: `Get-CimInstance` を `Start-Job` + 5秒タイムアウトで安全実行（ハング回避）
- Agent に PID ファイル書き込み・削除処理を追加（`agents/linux/src/index.ts`）
- DEBUG 出力を削除（#216 で原因特定済み）
- **設計判断**: PID ファイル（高速・確実）を優先し、WMI はタイムアウト付きフォールバックとして残す

### #216: Windows インストーラー Step 6/6 ハング調査（デバッグ出力追加） (2026-04-04)
- Step 6/6 の各処理ステップに DEBUG 出力を追加 → `/V` フラグが原因と特定
- `tasklist /FI` の `/V`（verbose）フラグを削除で解決
- 完了メッセージの停止コマンドを `Get-CimInstance` → `tasklist` ベースに修正

### #215: Windows インストーラー Step 6/6 ハング修正 (2026-04-04)
- `Get-CimInstance Win32_Process`（WMI クエリ）→ `tasklist /FI` に置き換え
- 企業プロキシ環境で WMI がハングし、既存プロセス検索で無限待機していた問題を修正
- **根本原因**: WMI は WinRM やセキュリティポリシーの制約でハングすることがあり、tasklist は WMI を経由しないため安全

### #214: ask/teamexec タイムアウト統一 + HTTP 切断検知 (2026-04-01)
- ask.sh の curl タイムアウトを mode 別に設定: ask=10分、teamexec=60分（旧: 共通5分）
- SKILL.MD の Bash timeout 指示を更新: ask=12分、teamexec=61分（curl より長く）
- サーバー: `request.raw.on('close')` で HTTP 切断を検知し、`pendingCrossQueries` をキャンセル + セッション ended 化
- `cancelPendingCrossQuery()` エクスポート追加（agent-manager.ts）
- stuck セッション `teamexec_b9a5b373` を手動クリーンアップ
- **根本原因**: curl --max-time 300（5分）が teamexec には短すぎ、curl 切断後もサーバー Promise（12時間）が待ち続けてセッションが active のまま残っていた

### #213: skipPermissions が Plan モードで効かないバグ修正 (2026-04-01)
- Plan モードの `canUseTool` に `getServerSkipPermissions()` チェックを追加（Linux/macOS Agent）
- `exec` 送信後の2メッセージ目以降（Plan モード自動復帰）で skipPermissions が無視されていた問題を修正
- `DEFAULT_ALLOWED_TOOLS_LINUX` に `find`, `locate`, `which`, `ls` を追加（読み取り専用コマンド）
- `DEFAULT_ALLOWED_TOOLS_WINDOWS` に `dir`, `where`, `find`, `Get-ChildItem` を追加
- **根本原因**: Exec モードの canUseTool のみ skipPermissions をチェックし、Plan モードの canUseTool にはチェックがなかった。allowedTools に含まれないツール（`find` 等）は SDK がパーミッション要求を発行し、承認カードが表示されていた

### #212: プロジェクト表示名（displayName）リネーム機能 (2026-04-01)
- `Project.displayName` DB カラム追加（null なら name = ディレクトリ名をそのまま使用）
- `PUT /api/projects/:id/display-name` API エンドポイント追加
- チーム管理画面: メンバー名クリックでインライン編集（Enter/Blur で確定、Escape でキャンセル、空文字でリセット）
- WebUI 全体: プロジェクト名表示を `displayName ?? name` に統一（サイドバー、タブ、タブ復元）
- Agent ask.sh: メンバー検索時に displayName と originalName の両方で部分一致検索
- チーム API: `projectName` に displayName 優先表示 + `projectOriginalName` を追加
- **設計判断**: Machine.displayName と同じパターン。内部は projectId で動作するため表示層のみの変更。ask.sh は displayName でも元の name でもヒットする

### #211: プロジェクト概要 Ask + クロスプロジェクトループ防止 + タブ復元改善 + UI 調整 (2026-04-01)

チーム管理ページからワンクリックで各エージェントにプロジェクト概要を聞く機能と、複数の改善。

#### プロジェクト概要 Ask 機能
- **DB**: `Project.description` カラム追加（TEXT, nullable）
- **API**: `POST /api/projects/:projectId/ask-description` — エージェントに概要を聞き、`Project.description` に保存
- **WebUI**: チーム名横に「Ask 📋」ボタン → チーム内オンラインメンバー全員に並列で概要取得
- **表示**: 各メンバー行の下に概要テキストを薄い文字で表示、`GET /api/teams` に `description` フィールド追加

#### クロスプロジェクトループ防止
- `/api/agent/ask-member` / `/api/agent/teamexec-member`: 同一マシンから同一ターゲットへの5分以内3回以上の問い合わせを HTTP 429 で拒否
- `/api/agent/members`: `isSameMachine` フラグ追加、ask.sh の `--list` で `[自マシン]` マーク表示

#### タブ復元改善
- TAB_ORDER にあるプロジェクトはアクティブセッションがなくても `machinesApi.list()` からプロジェクト情報を取得してタブ復元
- サーバー再起動のセッションクリーンアップでタブが消える問題を修正

#### UI 調整
- チャットヘッダー「h: ヘルプ」「クリア」を削除
- 自動承認/Ask無効トグル: amber/red → slate（シックな配色に統一）
- メッセージ重複防止の dedup チェックからタイムスタンプ条件を削除（role + content 一致のみ）

### #210: クロスプロジェクト連携改善 + crontab PATH 修正 (2026-03-30)

クロスプロジェクト連携（ask/teamexec）の複数の改善と、OS 再起動後のエージェント起動失敗の修正。

#### タイムアウト延長
- `executeCrossProjectQuery()` / `executeCrossProjectExec()`: 300秒(5分) → 43200秒(12時間)
- `ask.sh` の curl `--max-time`: 300 → 43200
- SKILL.md の Bash timeout 案内を更新

#### メンバーリスト自マシンフィルタ削除
- `GET /api/agent/members`: `machineId !== auth.machineId` フィルタを削除
- 同一マシン上の別プロジェクト（例: devrelay と nim）がリストに表示されるように

#### 承認カードの発信元タブ表示
- teamexec/crossquery セッション作成時に、発信元マシンのアクティブセッション参加者を一時セッションにコピー
- `handleToolApprovalRequest()`: `teamexec_`/`crossquery_` セッションで `originProjectId` を取得しペイロードに追加
- WebUI: 承認カードのフィルタに `originProjectId === activeTabId` を追加（発信元タブにも表示）

#### crontab PATH 修正
- **問題**: `@reboot PATH=... cd ...` で PATH が cd コマンドにのみ適用され、Node.js の `process.env.PATH` に継承されない
  - Claude Agent SDK が `spawn('node', ['cli.js'])` で ENOENT エラー
- **install-agent.sh**: `@reboot PATH=... cd` → `@reboot export PATH=...; cd`
- **Agent update**: `handleAgentUpdate()` に `fix crontab` ステップ追加（sed で既存 crontab を自動修正）
  - `u` コマンドで既存エージェントの crontab も修正される

### #209: 承認/質問カードのリロード・新タブ復元修正 (2026-03-29)

ブラウザリロードや新タブで開いた際に、保留中のツール承認カード・AskUserQuestion の質問カードが消失する問題を修正。

- **DB**: `ToolApproval.isQuestion` Boolean カラム追加（QuestionCard vs ToolApprovalCard の判別用）
- **メモリ Map**: `pendingToolApprovalRequests` に `isQuestion` フラグを保存
- **復元関数**: `getPendingToolApprovalsForSession()` を async DB 依存 → sync メモリ Map ベースに変更
  - DB 保存失敗時でも復元可能に（Prisma エラー耐性向上）
- **新タブ対応**: `//connect` ハンドラ実行後に pending 承認/質問カードを送信
  - 新タブは chatId が異なるため WS 接続直後の復元では取得できない → `//connect` でセッション参加者登録後に復元
- **タイムアウト延長**: 5分 → 12時間（720分）
  - 承認忘れ ≠ 拒否。ユーザー離席時にも承認機会を失わないように

#### 根本原因（3つ）
1. `isQuestion` フラグが DB/メモリ Map に保存されず、復元時に QuestionCard → ToolApprovalCard として誤表示
2. `getPendingToolApprovalsForSession()` が DB round-trip に依存し、DB 保存失敗時に復元不可
3. 新タブの chatId（`web:userId:tabId`）が未登録のため `getSessionIdByChatId()` が null を返す

#### 設計判断
- **メモリ Map ベースの復元**: DB round-trip を廃止。メモリ Map に全データ（toolName, toolInput, isQuestion 等）があるため DB 不要。async → sync 化でコードも簡潔に
- **`//connect` トリガー**: WS 接続直後ではなく、セッション参加者登録完了後に復元を実行
- **12時間タイムアウト**: 30分以上の待機実績あり（#178）。半日あればほぼカバー可能

#### 変更ファイル
- `apps/server/prisma/schema.prisma` — `ToolApproval.isQuestion` カラム追加
- `apps/server/src/services/agent-manager.ts` — メモリ Map に isQuestion 保存、復元関数を sync/メモリベースに変更、タイムアウト 5分→12時間
- `apps/server/src/platforms/web.ts` — //connect 後に pending カード送信、復元を sync 呼び出しに変更

### #208: AskUserQuestion 無効化トグル (2026-03-29)

WebUI から AskUserQuestion（Claude の質問機能）を Agent 単位で無効化できるトグルを追加。

- **DB**: `Machine.disableAsk` Boolean カラム追加
- **API**: `GET/PUT /api/machines/:id/disable-ask` エンドポイント
- **Agent**: SDK `disallowedTools: ['AskUserQuestion']` パラメータで根本的にツール除去
  - `canUseTool` での deny ではなく、Claude のコンテキストからツール自体が消える
  - 質問しようとすること自体がなくなるため、無駄なターンが発生しない
- **WebUI**: チャットヘッダーに「Ask無効」トグル（赤スイッチ）追加
- **リアルタイム**: `server:config:update` / `server:connect:ack` で Agent にプッシュ
- **exec フォールバック**: `server:conversation:exec` payload にも `disableAsk` 同期

#### 設計判断
- **SDK `disallowedTools` 方式**: `canUseTool` で deny するよりも根本的。ツールがモデルのコンテキストから除去されるため、Claude は最初からテキストで質問する
- **skipPermissions と同じパターン**: DB カラム + API + WS リアルタイムプッシュ + WebUI トグル

#### 変更ファイル
- `apps/server/prisma/schema.prisma` — `Machine.disableAsk` カラム追加
- `packages/shared/src/types.ts` — `ServerConnectAckPayload`, `ServerConfigUpdatePayload`, `ConversationExecPayload` に `disableAsk` 追加
- `apps/server/src/routes/api.ts` — disable-ask API エンドポイント
- `apps/server/src/services/agent-manager.ts` — pushConfigUpdate / connect:ack / execConversation
- `agents/linux/src/services/connection.ts` — `serverDisableAsk` 変数 + 受信ハンドラ
- `agents/linux/src/services/ai-runner.ts` — `disallowedTools` SDK パラメータ
- `agents/macos/src/services/connection.ts` — Linux と同じ変更
- `agents/macos/src/services/ai-runner.ts` — Linux と同じ変更
- `apps/web/src/pages/ChatPage.tsx` — `disableAskMap` + トグル UI

### #207: Skip Permissions トグル UI 改善 (2026-03-29)

チャットヘッダーの ⚡ アイコンボタンを、状態が一目でわかるスライドスイッチに変更。

- **トグルスイッチ化**: ⚡ アイコンのみ → 「自動承認」ラベル + スライドスイッチ
  - ON: amber 色テキスト + amber スイッチ（ノブ右寄せ）
  - OFF: faint 色テキスト + グレースイッチ（ノブ左寄せ）
- **MachinesPage と同スタイル**: Agent Settings 内のスイッチと統一的な UI

#### 変更ファイル
- `apps/web/src/pages/ChatPage.tsx` — ヘッダートグル UI 変更

### #206: Stale セッションクリーンアップ + 自動タイムアウト (2026-03-29)

サーバー起動時に stale セッションと古い pending ツール承認を自動クリーンアップ。

- **サーバー起動時自動クリーンアップ**（`apps/server/src/index.ts`）:
  - 24時間以上活動がない active セッション → `ended` に更新 + ChannelSession 削除
  - 30分以上経過した pending ツール承認 → `timeout` に更新
  - `restoreSessionParticipants()` より前に実行（stale 参加者の復元を防止）
- **DB 直接クリーンアップ（実行済み）**:
  - 51 stale active セッション → ended（80→29 に削減）
  - 1 pending ツール承認 → timeout（pixnews teamexec, 5日前）
  - 12 stale ChannelSession を削除

#### 設計判断
- **stale セッション自動クリーンアップ**: pm2 restart のたびに実行。24時間を閾値とし、メッセージの最終 createdAt で判定
- **pending 承認タイムアウト**: 30分を閾値。Agent 側の Claude Code プロセスは既に終了している前提

### #205: Skip Permissions チャット画面トグル + 古いメッセージ表示修正 + メッセージ重複防止 (2026-03-28)

チャットヘッダーに ⚡ Skip Permissions トグル追加。WebUI 初回ロード時の古いメッセージ表示バグを修正。メッセージ重複防止を強化。

- **チャットヘッダーに ⚡ Skip Permissions トグル**:
  - `activeMachineId` から `GET/PUT /api/machines/:id/skip-permissions` で取得・トグル
  - ON 時 amber、OFF 時グレーの ⚡ アイコン、ホバーで ON/OFF 表示
- **exec 時 skipPermissions 再送**（config:update 配信失敗のフォールバック）:
  - `execConversation()` で DB から最新 skipPermissions を取得して `server:conversation:exec` payload に含める
  - Agent 側で `handleConversationExec()` 受信時に `serverSkipPermissions` を同期
  - `ConversationExecPayload` に `skipPermissions?: boolean` 追加
  - `PendingConfigUpdate` interface に `skipPermissions` 型追加
- **メッセージ重複防止**:
  - `addMessageToTab`: 全ロール（user+system）× 最新5件 × 30秒窓で重複チェック
- **古いメッセージ表示の根本原因修正**:
  - **根本原因**: `loadHistory` → React 描画 → `scrollTop=0` → `handleScroll` → `loadOlderMessages` が連鎖発火し、数日前のメッセージまで自動ロード
  - **修正**: `initialLoadCompleteRef` フラグで初回 loadHistory + auto-scroll 完了（2秒後）まで `loadOlderMessages` をブロック
  - refresh マージで API 最古メッセージより古い wsOnly メッセージを除外
  - auto-scroll を rAF + 100ms + 500ms + 1000ms の4段階で確実に実行
- **API Cache-Control**: メッセージ API に `Cache-Control: no-store` 追加
- **SW skipWaiting**: `sw.ts` に `SKIP_WAITING` メッセージハンドラ追加（新ビルド即時反映）
- **診断ログ追加**: `[mount]`, `[loadHistory]`, `[addMessageToTab]`, `[loadOlderMessages]`, `[handleReconnect]`, `[visibilitychange]`

#### 変更ファイル

| ファイル | 変更内容 |
|---------|---------|
| `apps/web/src/pages/ChatPage.tsx` | ⚡ トグル + メッセージ重複防止 + loadOlderMessages ガード + auto-scroll + 診断ログ |
| `apps/web/src/sw.ts` | SKIP_WAITING ハンドラ追加 |
| `apps/server/src/services/agent-manager.ts` | exec 時 skipPermissions 再送 + PendingConfigUpdate 型修正 |
| `apps/server/src/routes/api.ts` | Cache-Control: no-store 追加 |
| `agents/linux/src/services/connection.ts` | exec 時 skipPermissions 同期 |
| `agents/macos/src/services/connection.ts` | 同上 |
| `packages/shared/src/types.ts` | ConversationExecPayload に skipPermissions 追加 |

### #204: DB クリーンアップ + testflight ハイフン名修正 + WebUI タブ切替✅表示修正 (2026-03-28)

DB の stale データ一掃、testflight のハイフン含みプロジェクト名対応、WebUI タブ切替時の誤表示修正。

- **DB クリーンアップ（実行済み）**:
  - stale active セッション 384件 → ended に一括更新（441→58件に削減）
  - 期限切れ AuthSession 6件を削除
  - ChannelSession の stale Web 参加者 165件を削除 + WS 切断時に DB からもレコード削除
- **testflight-manager.ts: PostgreSQL ハイフン名対応**:
  - `CREATE USER`, `createdb`, `dropuser`, `dropdb`, `GRANT`, `pg_dump` でユーザー名・DB 名をダブルクォートで囲むように修正
  - `tf-2048` のようなハイフン含みの名前で SQL 構文エラーが発生する問題を解消
- **Bug fix: WebUI タブ切替時の✅一瞬表示**:
  - 根本原因: タブ切替で `//connect` の応答が `clearProgressOnTab` を呼び、`completed = true` にしていた
  - 修正: `suppressConnectRef.current` が `true`（`//connect` 由来）の場合は `clearProgressOnTab` を即 return
  - 処理中スピナーが維持され、✅が一瞬表示される問題が解消

### #203: Phaser テンプレート安定化 + 管理画面 + デプロイ修正 (2026-03-28)

Phaser テンプレートの Vite HMR 衝突修正、管理画面（/stats）追加、デプロイフロー修正。

- **Bug fix: Vite HMR 無限リロード**: `WebSocketServer({ server: httpServer })` が Vite の HMR WS と `upgrade` イベントで衝突 → `noServer: true` モードに変更し `/ws` パスのみ手動ルーティング
- **管理画面（/stats）**: ノーログインでアクセス可能な統計ダッシュボード
  - `server/stats-api.ts` 新規追加: Prisma 集計クエリ（今日/週/月/累計、CPU/PvP 内訳）+ ランキング TOP10
  - `server/matchmaker.ts` に `getStats()` getter 追加（リアルタイム接続数）
  - `server/vite-ws-plugin.ts` に `/api/stats`（JSON）と `/stats`（HTML）ミドルウェア追加
  - ダークテーマ HTML、30秒自動更新、モバイル対応
- **Bug fix: testflight --phaser デプロイ失敗**: `prisma db push --skip-generate` → `--accept-data-loss` フラグ追加
- **Bug fix: testflight cp allowedHosts**: コピー時に `vite.config.ts` のホスト名を書き換え（`srcName.devrelay.io` → `destName.devrelay.io`）
- **テンプレート修正**: ファイルヘッダー「2048」→「棒消し（Nim）」、`playMerge(2048)` → `playVictory()`、完了メッセージ更新

### #202: Phaser 対戦基盤テンプレート + WebUI メッセージ重複修正 (2026-03-28)

Phaser テンプレートに WebSocket ベースの対戦基盤を追加。WebUI のメッセージ重複表示バグを修正。

- **Phaser 対戦基盤**: `testflight --phaser` テンプレートにターン制対戦インフラを内蔵
  - `server/` ディレクトリ: Vite プラグイン方式の WS サーバー（`vite-ws-plugin.ts`）
  - `GameAdapter` パターン: ゲーム固有ロジックをアダプタとして抽象化（`server/game-adapter.ts`）
  - マッチメイキング: 10秒 FIFO キュー → CPU フォールバック（`server/matchmaker.ts`）
  - ゲームルーム: ターン管理・勝敗判定・リマッチ（`server/room.ts`）
  - CPU プレイヤー: 500-1500ms 遅延実行（`server/cpu-player.ts`）
  - サンプルゲーム: 棒消し（Nim）アダプタ同梱（`server/adapters/nim-adapter.ts`）
  - DB: Prisma スキーマ（Player + Match モデル、連勝追跡）
  - クライアント: LobbyScene, ResultScene, GameClient WS singleton, protocol 型定義
  - 既存テンプレート更新: GameScene を棒消し対戦に、背景ダーク化、package.json に ws/prisma 追加
  - デプロイフロー更新: `prisma db push` ステップ追加（`testflight-manager.ts`）
  - SKILL.md に対戦基盤セクション（§14）追加
- **Bug fix: WebUI メッセージ重複表示**: WS 切断時に stale 参加者をクリーンアップ
  - 根本原因: Web クライアントが切断しても `sessionParticipants` から除去されず、20+ の古い chatId が蓄積
  - `removeWebParticipantFromAllSessions()` ヘルパー追加（`session-manager.ts`）
  - WS `close` ハンドラで全セッションから即座に除去 + `pendingMessages` クリア（`web.ts`）
  - `handleSend` に `sendingRef` 二重送信防止ガード追加（`ChatPage.tsx`）

### #201: testflight cp + Safari SourceMap 修正 + WebUI チャット 3 件修正 (2026-03-27)

TestFlight サービス複製コマンド、Safari SourceMap エラー修正、WebUI チャットの進捗表示分裂・ステール表示・iOS Safari 対応を実装。

- **testflight cp**: `testflight cp <旧名> <新名>` でサービスをまるごと複製（ディレクトリ cp -a + DB pg_dump + Caddy + PM2）
  - `copy` サブコマンド型追加（shared types）
  - `cp`/`copy` パターン解析追加（command-parser）
  - `copyTestflightService()` 関数追加（testflight-manager）
  - ヘルプテキスト更新（command-handler）
- **Safari SourceMap 修正**: Phaser テンプレートの `vite.config.ts` に `optimizeDeps.esbuildOptions.loader: { '.map': 'json' }` 追加
  - iOS Safari が `?.map` リクエストを送り esbuild がクラッシュする問題を解消
- **Bug fix: メッセージBOX分裂**: `clearProgressOnTab` から `suppressConnectRef` チェックを削除
  - タブ切り替え直後に AI レスポンス到着 → 進捗クリアされず → 2 つのボックスが表示される問題を修正
- **Bug fix: WS 再接続時ステール表示**: `useWebSocket.ts` に `onReconnect` コールバック追加
  - WS 再接続時に `//connect` 再送 + `loadHistory(refresh=true)` で最新メッセージを取得
- **Bug fix: iOS Safari ステール表示**: `visibilitychange` ハンドラ追加
  - iOS Safari でバックグラウンド→復帰時に自動で最新メッセージをリフレッシュ

### #200: コマンド応答のクロスプロジェクト漏洩修正 + Phaser テンプレート オーディオ対応 (2026-03-26)

複数プロジェクト同時利用時に別プロジェクトのメッセージがアクティブタブに表示されるバグを修正。Phaser テンプレートをオーディオ対応版に更新。

- **バグ修正**: `web.ts` のコマンド応答ブロードキャストに `projectId` が含まれていなかった → `context.lastProjectId` を追加
  - WebUI の `addMessageToTab` は `projectId` が undefined だとアクティブタブに追加するため、別プロジェクトのメッセージが漏洩していた
- **Phaser テンプレート**: `testflight create --phaser` のテンプレートを tetris.devrelay.io の実装で更新
  - `SoundManager.ts` 新規追加（Tone.js BGM + jsfxr SFX シングルトン）
  - `jsfxr.d.ts` 新規追加（TypeScript 型定義）
  - `GameScene.ts` に SoundManager 統合（BGM 初回タッチ開始、効果音4種）
  - `UIScene.ts` に BGM/SFX ミュートボタン、ゲームオーバー多重表示防止、リスタート改善
  - `index.html` にモバイル最適化（viewport-fit=cover, 100dvh, safe-area）
  - SKILL.md にセクション13（オーディオ）追加（jsfxr + Tone.js ベストプラクティス）
  - DB スキーマ変更時の必須手順を CLAUDE.md と rules/devrelay.md に追加

### #199: クロスプロジェクトクエリの送信元表示 + Google ID Token エンドポイント (2026-03-24)

クロスプロジェクトクエリ（ask/teamexec）でどのプロジェクトから来たかを WebUI に表示。Flutter ネイティブ認証用の ID Token 検証エンドポイントを追加。

- **DB**: `Message.sourceProjectName` カラム追加（nullable、クロスクエリの送信元プロジェクト名）
- **サーバー（REST API）**: `POST /api/agent/ask-member`, `POST /api/agent/teamexec-member` で `auth.machineId` → DB から送信元プロジェクト名を特定して保存
- **サーバー（Discord/Telegram）**: `handleAskMember`, `handleTeamExec` で `context.currentProjectName` を送信元として保存
- **Conversations API**: レスポンスに `sourceProjectName` 追加
- **チャット履歴 API**: `GET /api/projects/:id/messages` レスポンスに `sourceProjectName` 追加
- **WebUI チャット**: ユーザー名横に `🔗 devrelay-flutter` バッジ表示（送信元プロジェクト名付き）
- **WebUI Conversations**: 🔗 バッジに `devrelay-flutter →` 送信元名追加
- **Google ID Token**: `POST /api/auth/google/token` エンドポイント追加（Flutter `google_sign_in` の `idToken` を検証してセッション発行）
- **ルール追加**: DB スキーマ変更時の必須手順を `CLAUDE.md` と `rules/devrelay.md` に追加（カラム存在の SQL 検証を必須化）

### #198: Google OAuth 認証 (2026-03-23)

Google アカウントでワンクリックログイン/サインアップできるようにした。

- **サーバー**: `GET /api/auth/google` → Google 認可 URL にリダイレクト、`GET /api/auth/google/callback` → code 交換 → userinfo → ユーザー検索/作成 → セッション発行
- **ユーザー検索ロジック**: googleId マッチ → email マッチ（既存アカウントにリンク）→ 新規作成
- **WebUI**: ログイン/登録ページに「Sign in with Google」ボタン + Google ロゴ SVG + 「or」区切り線
- **AuthCallbackPage**: `/auth/callback?token=xxx` で token を localStorage に保存
- **外部ライブラリ不要**: fetch で Google OAuth 2.0 API を直接呼び出し
- **環境変数**: `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` が必要

### #197: 個別 Agent 再起動ボタン (2026-03-23)

Agents 一覧から各 Agent を個別にリモート再起動できるようにした。

- **WebSocket**: `server:agent:restart` メッセージ型追加
- **API**: `POST /api/machines/:id/restart`（WebSocket 経由で Agent にリスタート指示）
- **Agent**: メッセージ受信 → `process.exit(0)`（PM2/systemd が自動再起動）
- **WebUI**: テーブル行にリスタートアイコン（ホバー表示）+ Settings モーダルの Management Commands 横にコンパクトボタン

### #196: skipPermissions リアルタイム更新・動的反映修正 (2026-03-22)

WebUI で Skip Permissions トグルを切り替えても Agent に反映されないバグを修正。

- **config:update ハンドラ修正**: `server:config:update` で `skipPermissions` が処理されていなかった → ハンドリング追加 + ack 条件に含める（Linux/macOS Agent）
- **動的参照に変更**: `canUseTool` 内の `options.skipPermissions`（セッション開始時のスナップショット）→ `getServerSkipPermissions()` ゲッター関数で動的に最新値を参照
- **セッション中の切替対応**: Agent 接続中・セッション実行中いずれのタイミングでもトグル切替が即座に反映

### #195: WebUI 右パネルに Plan タブ追加 (2026-03-22)

Claude Code のプランモードで作成されるプランファイル（`~/.claude/plans/*.md`）を WebUI で閲覧可能に。

- **Plan タブ**: 右パネルに Approvals / Docs / Issues に加えて Plan タブ追加
- **最新プラン自動表示**: `~/.claude/plans/` 内の更新日時が最も新しい `.md` を自動選択
- **Agent 経由読み取り**: `server:plan:latest` / `agent:plan:content` メッセージで Agent にファイル読み取りを委譲
- **API**: `GET /api/projects/:projectId/plan`
- **Linux/macOS Agent 対応**: 両 Agent に `handlePlanLatest` ハンドラ追加

### #194: Agent ごとの全許可モード（skipPermissions）(2026-03-21)

Agent 単位で `--dangerously-skip-permissions` 相当の全ツール自動許可モードを追加。

- **Machine.skipPermissions**: DB に Boolean カラム追加（デフォルト false）
- **WebUI トグルスイッチ**: Agent Settings モーダルに「⚡ Skip Permissions」トグル追加
- **リアルタイム配信**: `server:connect:ack` / `server:config:update` で Agent に配信
- **canUseTool チェック**: exec モードの先頭で skipPermissions を確認 → AskUserQuestion 以外は即 allow
- **API**: `GET/PUT /api/machines/:id/skip-permissions`

### #193: 複数エージェント同時実行時のメッセージルーティング修正 (2026-03-21)

- **原因**: `broadcastToSession()` で `sessionProjectMap` キャッシュミス → projectId undefined → WebUI が activeTab にフォールバック
- **修正**: キャッシュミス時に DB から projectId を取得するフォールバック追加
- **finalizeProgress**: tracker の projectId が undefined の場合も sessionProjectMap からフォールバック

### #192: .xcodeproj プロジェクト検出マーカー追加 (2026-03-21)

- `looksLikeProject()` に `.xcodeproj` ディレクトリ検出を追加
- CLAUDE.md がなくても iOS/macOS 開発プロジェクトを自動検出
- Linux/macOS/Windows Agent 全対応

### #191: AskUserQuestion 対応 — Claude Code からの質問を WebUI/Discord/Telegram に中継 (2026-03-21)

Claude Code の `AskUserQuestion` ツールを DevRelay 経由で中継する機能を追加。

- **deny-with-answer パターン**: `canUseTool` で AskUserQuestion をインターセプト → ユーザーに質問を中継 → 回答を `{ behavior: 'deny', message: 'User answered: ...' }` で Claude に返す
- **WebUI QuestionCard**: 質問テキスト + 選択肢ボタン + 「その他...」自由テキスト入力
- **Discord/Telegram**: 選択肢ボタン / inline_keyboard で回答
- **plan/exec 両モード対応**: plan モードでも `canUseTool` を設定し AskUserQuestion をインターセプト
- **approveAllMode スキップ**: AskUserQuestion は「以降すべて許可」の対象外（質問は常にユーザーに聞く）
- **Agreement 更新**: 「AskUserQuestion 使用禁止」→「exec モードでは使用可能」に変更

### #190: Claude Code レートリミット情報表示 (2026-03-20)

Agent SDK の `rate_limit_event` をキャプチャし、AI 完了時にレートリミット情報を表示。

- **SDK ストリームからキャプチャ**: `query()` の `rate_limit_event` メッセージから `five_hour` / `seven_day` を取得
- **contextInfo テキスト表示**: `📊 Rate Limit: 5h: XX% | 7d: XX%` 形式で WebUI/Discord/Telegram に表示
- **DB 保存**: `usageData.rateLimits` として Message テーブルに永続化
- **utilization null 対応**: SDK が値を返さない場合は行自体を非表示
- **Agent SDK v0.2.80 更新**: Claude Code v2.1.80 の rate_limits 対応

### #189: Agent ログローテーション（日次 + 7日保持）(2026-03-20)

- **copyTruncate 方式**: nohup stdout リダイレクトと互換（fd を壊さない）
- **日次チェック**: 起動時 + 24時間ごとに `agent.log` をチェック
- **自動削除**: 7日超の `agent_YYYYMMDD.log` を削除
- Linux/macOS Agent 両対応

### #188: 停止コマンド xargs エラー修正 (2026-03-20)

- Agent 停止済み時に `xargs kill` が Usage エラーを表示する問題を修正
- `xargs kill` → `xargs -r kill`（`--no-run-if-empty`）

### #187: WebUI タブ切替コンテキスト同期修正 (2026-03-20)

- **原因**: `sendCommand()` が projectId を送信しておらず、サーバーが stale なキャッシュを使う
- **修正**: 全コマンドに `projectId`（= activeTabId）を付与、サーバー側でコンテキスト不一致時に `handleProjectConnect()` で自動切替

### #186: プロトコルバージョンによる Agent 強制アップデート機構 (2026-03-20)

サーバー側のプロトコル変更時に古い Agent を検出し、会話を制限する仕組み。

- **PROTOCOL_VERSION 定数**: shared パッケージに定義、Agent がビルド時に焼き込む
- **ソフトリジェクション**: 接続は許可（オンライン表示）、会話は `sendPromptToAgent` でブロック
- **`u` コマンド対応**: 接続が維持されるため `u` で更新可能（鶏と卵問題を回避）
- **再接続ループ防止**: 新 Agent は `protocolUpdateRequired` フラグで再接続を停止

### #185: ツール個別許可 + WebUI スクロール修正 + サイドバー改善 (2026-03-20)

#### ツール個別許可（Exec Mode Session-Scoped Permission Rules）
Claude Code のパーミッションシステムと同等の機能。承認カードに「📌 常に許可」ボタンを追加し、ツール単位の永続ルールを作成可能に。

- **ルール自動生成**: `generateToolRule()` — Bash: コマンド先頭語でプレフィックスマッチ（`Bash(git *)`）、他ツール: ツール名のみ（`Edit`, `Read` 等）
- **UserSettings 永続化**: `execAllowedTools` キーに JSON 配列として保存
- **Agent リアルタイムプッシュ**: `server:connect:ack` / `server:config:update` で `execAllowedTools` を配信
- **Agent 側ルールチェック**: `canUseTool` の先頭（`approveAllMode` の前）で `isToolExecAllowed()` を実行
- **全プラットフォーム対応**: WebUI（紫色 📌 ボタン）、Discord（ButtonBuilder）、Telegram（inline_keyboard）
- **Settings ページ**: 「Allowed Tools (Exec Mode)」セクションでルール確認・削除（チップ/タグ形式）
- **セッションスコープ**: ルールは exec セッション単位で有効（次の exec で自動リセット）。永久保存ではなく安全
- Linux / macOS Agent 両方で対応

#### ツール承認カード配色修正（ダークモード対応）
- カード枠: `border-2` → `border`（細く）、`border-yellow-500/50` → `border-amber-500/30`（控えめに）
- カード背景: ライト/ダーク別指定（`bg-amber-900/10 dark:bg-amber-500/5`）
- ファイルパス部分: ダークモードのコントラスト改善（`dark:bg-white/10`）
- ボタン: `flex-wrap` でモバイル折り返し対応、「以降すべて許可」を落ち着いたスレート色に

#### Approvals タブ履歴の展開表示
- 承認履歴エントリをクリックで全文表示（折りたたみ/展開トグル）
- Bash コマンドの 60 文字制限を削除（CSS truncate に任せ、展開時に全文表示）

#### WebUI スクロール修正
モバイルブラウザでチャットページを開いた際に最新メッセージが表示されない問題を修正。

- `scrollIntoView` → `container.scrollTop = container.scrollHeight` に変更（モバイル Safari/Chrome で確実に動作）
- `autoScrollingUntilRef` ガードを instant スクロールにも適用（`handleScroll` 干渉防止）
- `loadHistory` 完了後に `requestAnimationFrame` + `setTimeout(100ms)` の二重保険スクロール

#### サイドバー改善
- Servers/Agents ボタンの位置入れ替え（Servers をデフォルト表示・左配置に）

### #184: --dangerously-skip-permissions 参照の完全廃止 (2026-03-20)

コメントとログメッセージから旧フラグ `--dangerously-skip-permissions` の参照を削除し、現行の Agent SDK ベース（`canUseTool` コールバック）の記述に更新。

- `ai-runner.ts`: フォールバックコメントを「onToolApprovalRequest 未設定時のフォールバック」に更新
- `connection.ts`: ログメッセージを `EXEC (canUseTool approval)` / `PLAN (permissionMode plan)` に更新
- Linux / macOS Agent 両方で対応

### #183: approveAllMode の会話単位リセット (2026-03-20)

「以降すべて許可」を選んだ後、別の会話（新しい exec セッション）でも自動承認が継続するバグを修正。

- **原因**: `resetApproveAllMode()` は `handleSessionStart()` でのみ呼ばれるが、同一 Agent で連続 exec する場合はセッションが再利用され呼ばれない
- **修正**: `handleConversationExec()` 冒頭にも `resetApproveAllMode()` を追加。exec = 新しい会話の開始
- `startAiSession()`（新セッション作成時）にも追加（二重保険）
- Linux / macOS Agent 両方で対応

### #182: WebUI リロード時の承認カード復元 (2026-03-20)

ブラウザリロード時に pending 状態のツール承認カード（✅許可/❌拒否ボタン付き）が消え、承認操作ができなくなる問題を修正。

- **Server**: `getPendingToolApprovalsForSession()` 関数追加。メモリ Map + DB から pending 承認を取得
- **Server**: Web クライアント WS 接続時に `getSessionIdByChatId()` → pending 承認を `web:tool:approval` メッセージとしてプッシュ
- WebUI 側の変更は不要（既存の `onToolApproval` ハンドラで処理）

### #181: Discord/Telegram ボタン承認 (2026-03-20)

exec モードのツール承認を WebUI だけでなく Discord ボタン / Telegram インラインキーボードからも操作可能に。

- **Discord**: `ButtonBuilder` + `Events.InteractionCreate` ハンドラで ✅許可 / ❌拒否 / 🔓以降すべて許可 の3ボタン
- **Telegram**: `inline_keyboard` + `callback_query` ハンドラで同等のインラインキーボード
- **Server**: `broadcastToolApprovalToWeb()` を拡張し、全プラットフォーム（Web + Discord + Telegram）に承認リクエスト・解決・自動承認通知を配信
- **共通**: `formatToolInputForText()` ユーティリティ（ツール名に応じたテキストフォーマット）
- クロスプラットフォーム同期: どのプラットフォームで応答しても他のボタン/キーボードが自動無効化
- タイムアウト時も全プラットフォームで無効化

### #180: ツール承認履歴の永続化 (2026-03-20)

ブラウザ更新で Approvals タブの履歴が消える問題を修正。DB + Agent ファイルの2層で永続化。

- **DB 永続化**: `ToolApproval` テーブル追加。承認リクエスト（pending）、ユーザー応答（allow/deny）、タイムアウト（timeout）、自動承認（auto）の全イベントを記録
- **API エンドポイント**: `GET /api/projects/:projectId/approvals` （カーソルベースページネーション、デフォルト100件）
- **WebUI ロード**: アクティブタブ切替時に API から直近100件をロード。リアルタイム WebSocket 通知とマージ。ブラウザ更新しても履歴が消えない
- **Agent JSONL ログ**: `~/.devrelay/approvals/current.jsonl` に追記。Agent 起動時にローテーション（archive/ に移動、削除なし）
- Linux / macOS Agent 両方で対応

### #179: 自動承認ツールの Approvals タブ表示 (2026-03-20)

「以降すべて許可」モード（approveAllMode）で自動承認されたツール呼び出しを Approvals タブに 🔓 アイコンで表示する。

- Agent: 自動承認時に `agent:tool:approval:auto` 通知メッセージをサーバーに送信
- Server: 受信して `web:tool:approval:auto` で WebUI に中継
- WebUI: Approvals 履歴に `status: 'auto'` / 🔓 紫色アイコンで表示（チャット内ポップアップカードは出さない）
- Linux / macOS Agent 両方で対応
- **バグ修正**: `resetApproveAllMode()` が未呼び出しだったため、一度「以降すべて許可」を押すと次の会話でも自動承認が継続していた → `handleSessionStart()` でリセットするよう修正

### #178: Agent SDK 移行 + リアルタイムツール承認 (2026-03-20)

`--dangerously-skip-permissions` を廃止し、`@anthropic-ai/claude-agent-sdk` の `canUseTool` コールバックによるリアルタイムツール承認を実装。

**Phase 1: SDK 統合**
- `spawn('claude', ['-p', ...])` → SDK `query()` に置換（Claude のみ、Gemini/Codex/Aider は spawn 維持）
- Plan モード: `permissionMode: 'plan'` + `allowedTools`
- Exec モード: `permissionMode: 'default'` + `canUseTool` コールバック
- セッション resume: `options.resume: sessionId`

**Phase 2: ツール承認プロトコル + WebUI 承認カード**
- `agent:tool:approval:request` / `server:tool:approval:response` WebSocket メッセージ型追加
- Server: 承認リクエストルーティング + 5分タイムアウト自動 deny
- WebUI: `ToolApprovalCard` コンポーネント（✅許可 / ❌拒否 / 🔓以降すべて許可）
- 承認カード 2秒後自動非表示、右パネル「Approvals」タブに承認履歴表示
- 「以降すべて許可」: Agent 側 `approveAllMode` フラグで以降のツールを自動承認

**変更ファイル:**
- `agents/linux/package.json`: `@anthropic-ai/claude-agent-sdk` 追加
- `agents/linux/src/services/ai-runner.ts`: `sendPromptToAiSdk()` 新規追加、`canUseTool` + `approveAllMode` 実装
- `agents/linux/src/services/connection.ts`: `server:tool:approval:response` ハンドラ、`onToolApprovalRequest` コールバック
- `packages/shared/src/types.ts`: `ToolApprovalRequestPayload`, `ToolApprovalResponsePayload`, `ToolApprovalPromptPayload` 型追加
- `apps/server/src/services/agent-manager.ts`: `handleToolApprovalRequest()`, `handleToolApprovalUserResponse()`, `broadcastToolApprovalToWeb()` 追加
- `apps/server/src/platforms/web.ts`: `web:tool:approval:response` ハンドラ、`sendWebRawMessage()`, `broadcastWebRawMessage()` 追加
- `apps/web/src/hooks/useWebSocket.ts`: ツール承認メッセージ送受信
- `apps/web/src/pages/ChatPage.tsx`: `ToolApprovalCard` コンポーネント、`approvalHistory` 状態管理、右パネル「Approvals」タブ
- `agents/macos/`: Linux 版と同期

### #177: Agent 再起動時のセッション自動復旧 (2026-03-19)

Agent プロセスが PM2 等で再起動されると、メモリ内の `sessionInfoMap` が消失し、サーバーから送られる `server:ai:prompt` のセッション ID が見つからず「セッションの初期化がタイムアウトしました」エラーが発生する問題を修正。

`server:ai:prompt` ペイロードに `projectPath` と `aiTool` を含めるようにし、Agent 側でセッション情報が見つからない場合は `server:session:start` を待たずに自動初期化する。

- `packages/shared/src/types.ts`: `AiPromptPayload` に `projectPath` / `aiTool` フィールド追加
- `apps/server/src/services/agent-manager.ts`: `sendPromptToAgent` が `projectPath` / `aiTool` を受け取りペイロードに含める
- `apps/server/src/services/command-handler.ts`: プロンプト送信前に DB からセッション情報を取得し渡す
- `agents/linux/src/services/connection.ts`: `handleAiPrompt` でセッション未登録時に payload から自動初期化
- `agents/macos/src/services/connection.ts`: 同上
- `agents/windows/src/services/connection.ts`: 同上

### #176: Windows Agent プロキシ環境変数注入 (2026-03-18)

Agent の `config.yaml` にプロキシ設定がある場合、Claude Code / Gemini CLI 起動時の env に `HTTP_PROXY` / `HTTPS_PROXY` を自動注入。プロキシ環境の Windows Agent で Claude Code が API 接続できない問題を修正。

- `agents/linux/src/services/ai-runner.ts`: `config.proxy.url` がある場合に `proxyEnv` を構築し全 `spawn` の env に spread
- `agents/macos/src/services/ai-runner.ts`: 同上

### #175: Windows Agent インストーラーのパス修正 (2026-03-18)

`install-agent.ps1` のエントリポイントパスを誤って `agents\windows` に変更 → リバート。
CLI Agent は `agents/linux/`（Linux + Windows 共通の `@devrelay/agent`）であり、
`agents/windows/` は Electron GUI 版（`@devrelay/agent-windows`）のため、元の `agents\linux\dist\index.js` が正しい。

- `scripts/install-agent.ps1`: パスを `agents\linux\dist\index.js` に維持（誤変更をリバート）

### #174: サーバー概念導入 + チャット入力タブ別独立化 (2026-03-18)

#### サーバー概念（タブグルーピング）
Discord のサーバー概念を WebUI に導入。ユーザー定義グループ（「開発系」「本番系」等）でタブを整理。

- 左サイドバーに **[Agents] [Servers]** 切り替えボタン追加
- Servers モード: サーバー一覧（折りたたみ可能）+ サーバー内プロジェクト表示
- サーバー選択でタブバーをフィルタ（選択中サーバーのタブだけ表示）
- タブを Servers モードのサーバー名にドラッグ&ドロップでプロジェクト追加
- サーバー内プロジェクトの上下ドラッグ並べ替え
- サーバー CRUD: 作成（+ ボタン）、リネーム（ダブルクリック）、削除（× ボタン）
- サーバー内プロジェクト名はタブの `customName` を優先表示
- `UserSettings` に `chat_servers` / `active_server` キーで永続化

#### チャット入力テキストのタブ別独立化
- `Tab` インターフェースに `inputText` フィールド追加
- グローバル `useState('')` を削除、activeTab の `inputText` から派生
- タブ切り替え時に入力内容が保持される

### #173: API Error 500 後の会話不能バグ修正 (2026-03-18)

#### 概要
Anthropic API が 500 エラーを返した後、再接続しても会話できなくなるバグを修正。サーバー・エージェントログ解析で2つの問題を特定。

#### 原因1: `--resume` セッションIDが壊れたまま保持される
- Claude Code が API 500 で exit code 1 → エラーテキスト出力あり（138文字）
- 既存のリトライ条件は `exit code 1 + 出力なし` のみ → エラー出力がある場合はスルー
- 次のプロンプトが壊れたセッションに `--resume` → Claude Code がハングして応答なし

#### 原因2: `session:start` と `ai:prompt` のレースコンディション時に無言終了
- `q` → `c` で再接続直後にメッセージ送信 → `session:start` がエージェントに届く前に `ai:prompt` が到着
- `sessionInfoMap` にセッション情報がなく15秒待機後タイムアウト → `return` で無言終了（ユーザーに何も表示されない）

#### 変更内容

**Agent (Linux + macOS):**
- `ai-runner.ts`: `exit code 1 + --resume + 出力に "API Error:" を含む` 場合も `resumeFailed = true` をセット → 呼び出し元がセッションIDをクリアして新規セッションで自動リトライ
- `connection.ts`: `handleAiPrompt()` でセッション情報待機タイムアウト時、無言 return ではなく `agent:ai:output` (`isComplete: true`) でエラーメッセージをユーザーに送信

### #172: ask.sh の JSON エスケープ修正 + timeout 指示追加 (2026-03-16)

#### 概要
pixblog の Claude Code エージェントが `ask.sh --project --question` で他プロジェクトに質問を送れない問題を修正。サーバーログ調査の結果、POST リクエストがサーバーに到達していなかった（ローカルで Bash ツールがブロック）。

#### 変更内容

**Agent (Linux + macOS):**
- `skill-manager.ts`: ask.sh の JSON 構築を脆弱な shell エスケープ (`sed 's/"/\\"/g'`) から `jq -n --arg` に変更。特殊文字・クォート・日本語を含む質問でも安全に JSON を構築
- `skill-manager.ts`: SKILL.md の注意事項に「Bash ツールの timeout を 360000（6分）に設定してください」を追記。Claude Code のデフォルト Bash timeout（2分）では cross-query の応答（最大5分）を待てない問題を回避

### #171: 更新完了メッセージをリクエスト元タブに返す (2026-03-16)

#### 概要
`u` コマンドで Agent を更新した際、完了通知が `projectId` なしで送信されるため、WebUI では「アクティブなタブ」に表示されていた。別プロジェクトのタブを開いていると、そこに更新結果が飛ぶ問題を修正。

#### 変更内容

**Server:**
- `agent-manager.ts`: `pendingUpdateNotify` の型に `projectId` を追加。`updateAgent()` が `projectId` を受け取り、完了/エラー/タイムアウトの3箇所の `sendMessage()` に渡す
- `command-handler.ts`: `handleUpdate()` でセッションから `projectId` を取得して `updateAgent()` に渡す

### #170: 同名ファイル添付時の上書き防止 (2026-03-16)

#### 概要
Discord で複数画像を貼り付けると全て `image.png` という同一ファイル名になり、Agent の `file-handler.ts` で上書きされて最後の1枚しか Claude Code に渡らない問題を修正。

#### 変更内容

**Agent (Linux + macOS + Windows):**
- `file-handler.ts`: `saveReceivedFiles()` で同一バッチ内のファイル名重複を検出し、2つ目以降に連番を付与（例: `image.png`, `image_2.png`, `image_3.png`）
- `usedNames` Map でファイル名の出現回数を追跡

### #169: WebUI チャットメッセージ上限によるパフォーマンス改善 (2026-03-16)

#### 概要
WebUI のチャットが長時間使用で重くなる問題を修正。メッセージが React state + DOM に無制限に蓄積していたのを、上限を設けて古いメッセージを自動除去する仕組みに変更。

#### 変更内容

**WebUI:**
- `ChatPage.tsx`: `MAX_MESSAGES = 50` 定数追加（1タブあたりの最大メッセージ保持数）
- 初期ロード数を 30 → 10 に削減
- 新メッセージ追加時: 50件超過で古い方を除去 + `hasMoreHistory: true` でスクロールバック可能
- スクロールバック読み込み時: ページサイズ 30 → 20 に削減、50件超過で新しい方（末尾）を除去
- スクロールバックで古い履歴は再読み込み可能

### #168: スキル経由クロスプロジェクトクエリのユーザーメッセージ保存 (2026-03-16)

#### 概要
Conversations ページでスキル（Claude Code）経由のクロスプロジェクトクエリの User Message が `(empty)` と表示される問題を修正。REST API エンドポイントでユーザーメッセージを DB に保存するように変更。

#### 変更内容

**Server:**
- `document-api.ts`: `POST /api/agent/ask-member` でセッション作成後に `prisma.message.create()` で質問テキストを保存
- `document-api.ts`: `POST /api/agent/teamexec-member` でセッション作成後に `[teamexec] ${question}` を保存

### #164: Agreement v4 → v5（doc/issues.md Issue 管理ドキュメント化）(2026-03-16)

#### 概要
Agreement テンプレートを v4 → v5 にバージョンアップ。各プロジェクトの Claude Code に `doc/issues.md` による Issue 管理ルールを周知し、`w` コマンド実行時に Issue ステータス更新のステップを追加。

#### 変更内容

**Server:**
- `agreement-template.ts`: v4→v5、Issue 管理セクション追加、apply プロンプト Step 3 に `doc/issues.md` 自動作成、`w` コマンドに Step 3（Issue ステータス更新）追加

**Agent (Linux + macOS):**
- `output-collector.ts`: フォールバック Agreement テンプレートを v5 に同期

**DevRelay 自身:**
- `CLAUDE.md`: マーカー v4→v5
- `rules/devrelay.md`: Agreement v5 内容反映

### #165: クロスプロジェクト会話の Conversations ページ表示 + Agent タイミングログ (2026-03-16)

#### 概要
`ask` コマンドによるクロスプロジェクトクエリの会話を DB に保存し、Conversations ページに 🔗 バッジ付きで表示。Agent 側にクロスクエリ追跡用タイミングログを追加。

#### 変更内容

**Server:**
- `agent-manager.ts`: `handleAiOutput()` でクロスクエリ完了後に early return を削除し、メッセージ保存フローに進むように変更
- `command-handler.ts`: `handleAskMember()` でユーザーメッセージを DB に保存してから `executeCrossProjectQuery()` を呼び出し
- `api.ts`: conversations レスポンスに `isCrossQuery` フィールド追加

**WebUI:**
- `api.ts`: `ConversationItem` に `isCrossQuery` 追加
- `ConversationsPage.tsx`: デスクトップ・モバイル両方に 🔗 バッジ表示

**Agent (Linux + macOS):**
- `connection.ts`: `sessionTimings` Map + 3 ポイント（セッション開始・プロンプト受信・完了）でタイミングログ出力

### #166: teamexec コマンド（クロスプロジェクト実行依頼）(2026-03-16)

#### 概要
`ask` コマンドの質問版に対し、exec モードで実行依頼を送る `teamexec` / `te` コマンドを追加。ターゲットプロジェクトで `startSession()` → `execConversation()` を呼び出すことで、exec マーカー付きセッションを自動起動。

#### アーキテクチャ
`execConversation()` は内部で `handleConversationExec()` を呼び、exec マーカーの追加 + `handleAiPrompt()` を自動実行する。そのため `teamexec` 側では別途 `sendPromptToAgent()` を呼ぶ必要がなく、Agent 側の変更も不要。

#### 変更内容

**Shared:**
- `types.ts`: `teamexec:member` を UserCommand ユニオンに追加

**Server:**
- `command-parser.ts`: `teamexec` / `te` パターンマッチ追加（NLP パス + 非セッションパス）
- `agent-manager.ts`: `executeCrossProjectExec()` 関数追加
- `command-handler.ts`: `handleTeamExec()` 関数 + case 追加
- `api.ts`: `isCrossQuery` を `teamexec_` プレフィックスにも拡張

**Agent (Linux + macOS):**
- `connection.ts`: `teamexec_` プレフィックスのクロスクエリ検出 + `[TEAM-EXEC]` ラベル

### #167: Agreement v5 → v6（クロスプロジェクト連携セクション + スキル teamexec 対応）(2026-03-16)

#### 概要
Agreement テンプレートを v5 → v6 にバージョンアップ。クロスプロジェクト連携セクション（`ask` / `teamexec` / `te` コマンド表）を追加。`devrelay-ask-member` スキルに `--exec` フラグを追加し、REST API エンドポイント `POST /api/agent/teamexec-member` を新設。

#### 変更内容

**Server:**
- `agreement-template.ts`: v5→v6、クロスプロジェクト連携セクション追加
- `document-api.ts`: `POST /api/agent/teamexec-member` エンドポイント追加（`executeCrossProjectExec()` を使用）

**Agent (Linux + macOS):**
- `output-collector.ts`: フォールバック Agreement テンプレートを v6 に同期
- `skill-manager.ts`: SKILL.md に teamexec 説明追加 + `ask.sh` に `--exec` フラグ対応（エンドポイント・ラベル切替）

**DevRelay 自身:**
- `CLAUDE.md`: マーカー v5→v6
- `rules/devrelay.md`: Agreement v6 内容反映

### #163: Issues タブ + リサイズ可能パネル (2026-03-16)

#### 概要
ChatPage の右サイドパネル（DocPanel）に Issues タブを追加。Agent のプロジェクト内 `doc/issues.md` を WebSocket 経由で取得し、マークダウンレンダリングして表示する。パネル左端ドラッグでのリサイズ機能も追加。

#### アーキテクチャ
WS リクエスト/レスポンスパターン: WebUI → REST API → Server → Agent (WS) → ファイル読み取り → Agent (WS) → Server → WebUI。`pendingFileReadRequests` Map で Promise を管理（`requestHistoryDates` と同パターン）。

#### 変更内容

**Shared:**
- `types.ts`: `ProjectFileReadPayload` / `ProjectFileContentPayload` + WS メッセージユニオン追加

**Agent (Linux + macOS):**
- `connection.ts`: `server:project:file:read` ハンドラ追加（パストラバーサル防止付き）

**Server:**
- `agent-manager.ts`: `pendingFileReadRequests` Map + `requestProjectFileRead()` 関数（15秒タイムアウト）
- `api.ts`: `GET /api/projects/:projectId/file?filePath=...` エンドポイント追加

**WebUI:**
- `api.ts`: `projects.readFile()` 関数追加
- `ChatPage.tsx`: DocPanel 全面リファクタ
  - Docs / Issues タブ切替（Issues タブで `doc/issues.md` を表示）
  - マークダウン簡易レンダリング（見出し、チェックボックス `[ ]/[x]/[~]`、リスト、コードブロック、太字、リンク）
  - パネル左端ドラッグでリサイズ（160px〜600px、localStorage 永続化）
  - 更新ボタン（↻）

### #162: macOS Agent — TCC 保護ディレクトリのスキャンスキップ (2026-03-16)

#### 概要
macOS Agent の `u`（update）コマンド実行時、再起動後のプロジェクトスキャンで macOS の TCC（Transparency, Consent, and Control）プライバシーダイアログが表示され、ユーザーが手動で「許可」を押さないと更新が完了しない問題を修正。

#### 変更内容

**Agent:**
- `projects.ts`（macOS）: `scanProjects()` で `$HOME` 直下スキャン時に TCC 保護ディレクトリ（Documents, Desktop, Downloads, Movies, Music, Pictures, Library）をスキップ
- TCC 保護ディレクトリ内にプロジェクトがある場合は `projectsDirs` に個別パスを追加すれば発見される

### #161: macOS エージェントへの allowedTools 設定プッシュ修正 + プランモードスキル指示 (2026-03-16)

#### 概要
WebUI Settings で allowedTools を更新しても macOS（darwin）エージェントに設定がプッシュされないバグを修正。また、プランモードで Skill ツールがブロックされる問題に対し、Bash 経由でスキルを直接実行する指示を追加。

#### 変更内容

**Server:**
- `agent-manager.ts`: `pushAllowedToolsToAgents()` の OS フィルタ修正。`osValue === 'linux'` 比較では `darwin`（macOS）がスキップされるため、`isWindowsAgent` 判定に変更。Linux 設定を `linux` + `darwin` 両方に配信

**Agent:**
- `output-collector.ts`（Linux/macOS）: `PLAN_MODE_INSTRUCTION` にスキルは Bash 経由で実行する指示を追加。Skill ツール → ブロック → Bash フォールバックの無駄なステップを回避

### #160: Team ページ — チーム管理 + ask コマンド (2026-03-16)

#### 概要
WebUI ヘッダーに「Team」ページを新設。名前付きチームを作成し、プロジェクトをメンバーとして追加することで、エージェント間の質問（`ask` コマンド）が可能になる。#159 の ProjectMember モデルを Team + TeamMember モデルに置き換え、UX を改善。

#### アーキテクチャ
Team（名前付きグループ）→ TeamMember（プロジェクト参照）の構造。チーム作成 → プロジェクト追加の2ステップ操作で直感的な管理。

#### 変更内容

**DB:**
- `ProjectMember` テーブル削除 → `Team` + `TeamMember` テーブル追加
- `Team`: userId + name（ユーザーごとに一意）
- `TeamMember`: teamId + projectId（チーム内で一意）、onDelete: Cascade

**Server:**
- `api.ts`: Team CRUD API（GET/POST/DELETE `/api/teams`、POST/DELETE `/api/teams/:teamId/members`）
- `api.ts`: `(request as any).userId` → `(request as any).user.id` バグ修正（push通知含む7箇所）
- `document-api.ts`: `GET /api/agent/members` をチームベースに変更（teamName フィールド追加）
- `command-parser.ts`: `ask <project>: <question>` コマンドパース追加
- `command-handler.ts`: `handleAskMember()` — プロジェクト名検索 → オンライン確認 → クロスプロジェクトクエリ実行

**Agent:**
- `skill-manager.ts`（Linux/macOS）: `--list` 出力の `projectName` → `teamName` に変更

**WebUI:**
- `TeamPage.tsx`: 新規作成。チーム作成（名前入力 + Create）、メンバー追加（マシン別グループ + フィルタ）、削除、エラー表示
- `Layout.tsx`: ヘッダーに Team ナビ追加
- `App.tsx`: `/team` ルート追加
- `ChatPage.tsx`: Members タブ削除（DocPanel → Docs のみ）、CSS変数 `--accent-color` → `--accent-blue` 修正
- `api.ts`: `teams` API クライアント（list/create/remove/addMember/removeMember）

**バグ修正:**
- CSS変数 `--accent-color` が未定義 → `--accent-blue` に修正（Create ボタンが見えない問題）
- `(request as any).userId` が undefined → `(request as any).user.id` に修正（Internal Server Error）

#### 変更ファイル

| ファイル | 変更内容 |
|---------|---------|
| `apps/server/prisma/schema.prisma` | ProjectMember 削除、Team + TeamMember 追加 |
| `apps/server/prisma/migrations/20260315180000_...` | マイグレーション SQL |
| `apps/server/src/routes/api.ts` | Team CRUD + userId バグ修正 |
| `apps/server/src/routes/document-api.ts` | agent/members をチームベースに |
| `apps/server/src/services/command-parser.ts` | ask コマンドパース |
| `apps/server/src/services/command-handler.ts` | handleAskMember |
| `packages/shared/src/types.ts` | `ask:member` コマンド型追加 |
| `agents/linux/src/services/skill-manager.ts` | teamName フィールド対応 |
| `agents/macos/src/services/skill-manager.ts` | 同上 |
| `apps/web/src/pages/TeamPage.tsx` | 新規: チーム管理ページ |
| `apps/web/src/components/Layout.tsx` | Team ナビ追加 |
| `apps/web/src/App.tsx` | /team ルート追加 |
| `apps/web/src/pages/ChatPage.tsx` | Members タブ削除 + CSS修正 |
| `apps/web/src/lib/api.ts` | teams API クライアント |

---

### #159: クロスプロジェクトクエリ — エージェント間質問機能 (2026-03-15)

#### 概要
複数プロジェクト（pixdraft, pixblog, Flutter アプリ等）を開発中に、あるプロジェクトのエージェントが別プロジェクトのエージェントに質問できる機能。ユーザーが手動で情報を仲介する必要がなくなる。

#### アーキテクチャ
Agent A（Flutter）のスキルが `POST /api/agent/ask-member` を呼ぶ → サーバーがターゲットプロジェクト（PixBlog）のエージェントに一時セッションを作成 → Claude Code が新規起動してコードを分析 → 回答を HTTP レスポンスとして Agent A に返す。

#### 変更内容

**DB:**
- `ProjectMember` テーブル追加（プロジェクト間のメンバー関係を管理）

**Server:**
- `api.ts`: メンバー CRUD API（GET/POST/DELETE `/api/projects/:id/members`）
- `document-api.ts`: `POST /api/agent/ask-member`（クロスプロジェクトクエリ）、`GET /api/agent/members`（メンバー一覧）
- `agent-manager.ts`: `pendingCrossQueries` Map + `executeCrossProjectQuery()` — 一時セッションを作成し `handleAiOutput` 完了を Promise で待機

**Agent:**
- `skill-manager.ts`: `devrelay-ask-member` スキル自動配置（`--list` でメンバー一覧、`--project <名前> --question <質問>` で質問送信）

**WebUI:**
- `ChatPage.tsx`: DocPanel を Docs/Members タブ切替に拡張。Members タブでメンバーの一覧・追加・削除が可能
- `api.ts`: `projectMembers` API クライアント追加

#### 変更ファイル

| ファイル | 変更内容 |
|---------|---------|
| `apps/server/prisma/schema.prisma` | ProjectMember モデル追加 |
| `apps/server/prisma/migrations/...` | マイグレーション SQL |
| `apps/server/src/routes/api.ts` | メンバー CRUD エンドポイント |
| `apps/server/src/routes/document-api.ts` | ask-member + members エンドポイント |
| `apps/server/src/services/agent-manager.ts` | pendingCrossQueries + executeCrossProjectQuery |
| `agents/linux/src/services/skill-manager.ts` | devrelay-ask-member スキル生成 |
| `agents/macos/src/services/skill-manager.ts` | 同上（macOS 版） |
| `apps/web/src/pages/ChatPage.tsx` | DocPanel に Members タブ追加 |
| `apps/web/src/lib/api.ts` | projectMembers API クライアント |

---

### #158: ヘッダーに通知音トグルボタン追加 (2026-03-15)

#### 概要
ダークモード切替ボタンの横に通知音のオン/オフトグルボタンを追加。Settings ページに行かなくてもヘッダーから素早く切り替え可能に。

#### 変更内容
- デスクトップ・モバイル両方のヘッダーにスピーカー/ミュートアイコンボタンを追加
- 既存の `notification-sound.ts` ユーティリティを再利用（localStorage `devrelay-notification-sound`）

#### 変更ファイル

| ファイル | 変更内容 |
|---------|---------|
| `apps/web/src/components/Layout.tsx` | 通知音トグルボタン追加（デスクトップ版 + モバイル版） |

---

### #157: コマンド結果の複数ブラウザ間同期 (2026-03-14)

#### 概要
#155/#156 でユーザーのコマンド入力は他ブラウザに同期されるようになったが、コマンドの実行結果（`h` のヘルプ表示、`w` の作業状況など）は送信元ブラウザにしか返されていなかった問題を修正。

#### 変更内容
- `web.ts` の `executeCommand()` 結果を送信元のみに返す処理を、同じセッションの全 Web クライアントにブロードキャストするように変更
- セッション未参加時（参加前のコマンド等）は従来通り送信元のみに返す

#### 変更ファイル

| ファイル | 変更内容 |
|---------|---------|
| `apps/server/src/platforms/web.ts` | コマンド結果の `web:response` を全セッション参加者にブロードキャスト |

---

### #156: 全コマンドの複数ブラウザ間同期 (2026-03-14)

#### 概要
#155 で導入した複数ブラウザ間チャット同期が `ai:prompt` タイプのみに限定されていたため、`x`（exec）や `e`、`w` 等のコマンドが他ブラウザに表示されなかった問題を修正。

#### 変更内容
- `web.ts` のブロードキャスト条件 `if (command.type === 'ai:prompt')` を削除し、全コマンドタイプを他ブラウザにブロードキャストするように変更

#### 変更ファイル

| ファイル | 変更内容 |
|---------|---------|
| `apps/server/src/platforms/web.ts` | ブロードキャスト条件を `ai:prompt` 限定から全コマンド対象に変更 |

---

### #151: PWA + Web Push 通知 (2026-03-13)

#### 概要
WebUI を PWA（Progressive Web App）化し、タブを閉じていても AI 応答完了の Push 通知を受信できるようにした。

#### 変更内容
- `vite-plugin-pwa` + `injectManifest` 方式でサービスワーカーを導入
- VAPID キーによる Web Push API 対応（サーバー側 `push-notification-service.ts`）
- マニフェスト + アイコン（192x192, 512x512）追加
- `finalizeProgress` 完了時にプッシュ通知送信（fire-and-forget）

#### 変更ファイル

| ファイル | 変更内容 |
|---------|---------|
| `apps/web/src/sw.ts` | Service Worker（push イベントハンドラ） |
| `apps/web/vite.config.ts` | vite-plugin-pwa 設定 |
| `apps/web/public/icons/` | PWA アイコン |
| `apps/server/src/services/push-notification-service.ts` | VAPID + Push 送信 |
| `apps/server/src/routes/api.ts` | Push subscription CRUD API |
| `apps/server/src/services/user-settings.ts` | VAPID/subscription 設定管理 |
| `packages/shared/src/types.ts` | Push 関連型定義 |

### #152: チャットページスクロール修正 (2026-03-13)

#### 問題
- チャットページを開くとメッセージがページ上部（最古）に表示される
- タブ切り替え時にスムーズスクロールのアニメーションが視認できる

#### 修正内容
- `historyJustLoadedRef` フラグ導入: 履歴ロード完了時は `behavior: 'instant'`、通常メッセージ追加時は `behavior: 'smooth'` で区別
- タブ切り替え時も `behavior: 'instant'` に統一

#### 変更ファイル

| ファイル | 変更内容 |
|---------|---------|
| `apps/web/src/pages/ChatPage.tsx` | `historyJustLoadedRef` 追加、スクロール動作の使い分け |

### #153: モバイルキーボード修正 (2026-03-13)

#### 問題
スマホでタブ切り替え時にキーボードがポップアップしてしまう。

#### 修正内容
- タッチデバイス検出（`'ontouchstart' in window`）を追加し、タッチデバイスでは `inputRef.current?.focus()` をスキップ

#### 変更ファイル

| ファイル | 変更内容 |
|---------|---------|
| `apps/web/src/pages/ChatPage.tsx` | タブ切り替え時のフォーカス制御 |

### #154: 通知音 (2026-03-13)

#### 概要
AI 応答完了時・メッセージ送信時に Discord 風の通知音を再生する。

#### 変更内容
- `new Audio('/sounds/notification.mp3')` による音声再生
- Settings ページにトグル追加（`devrelay-notification-sound` localStorage キー）
- トグル ON 時にプレビュー再生

#### 変更ファイル

| ファイル | 変更内容 |
|---------|---------|
| `apps/web/src/utils/notification-sound.ts` | 通知音ユーティリティ（再生・設定管理） |
| `apps/web/public/sounds/notification.mp3` | 通知音ファイル |
| `apps/web/src/pages/ChatPage.tsx` | 応答完了時・送信時に `playNotificationSound()` |
| `apps/web/src/pages/SettingsPage.tsx` | Completion Sound トグル追加 |

### #155: 複数ブラウザ間チャット同期 (2026-03-14)

#### 概要
家と会社など異なるマシンのブラウザで同じプロジェクトを開いている場合、片方でのメッセージ送信・AI 応答がもう片方にもリアルタイムで反映される。

#### 実装内容
- `web:user_message` メッセージタイプ追加（サーバー → Web クライアント）
- AI プロンプト送信時、同セッションの他 Web 参加者にユーザーメッセージをブロードキャスト
- `getSessionIdByChatId()` / `getSessionParticipants()` ヘルパー追加
- AI レスポンスは既存の `finalizeProgress` で全参加者に配信

#### バグ修正: Agent 再起動時の参加者マイグレーション
- **問題**: Agent がブラウザより遅く再接続すると、`needsSessionRestart` フラグが `clearAgentRestarted` の後にセットされ、`handleAiPrompt` が新セッションを送信者のみで作成 → 他ブラウザに AI レスポンスが届かない
- **修正**: `handleAiPrompt` の Agent 再起動パスで旧セッションの全参加者を新セッションにマイグレーション

#### 変更ファイル

| ファイル | 変更内容 |
|---------|---------|
| `packages/shared/src/types.ts` | `web:user_message` 型追加 |
| `apps/server/src/platforms/web.ts` | ユーザーメッセージブロードキャスト + projectId 付与 |
| `apps/server/src/services/session-manager.ts` | `getSessionParticipants()`, `getSessionIdByChatId()` 追加 |
| `apps/server/src/services/command-handler.ts` | Agent 再起動時の参加者マイグレーション |
| `apps/web/src/hooks/useWebSocket.ts` | `web:user_message` ハンドラ追加 |

### Phase 1: 基本機能 (2026-01-17)

#### 1. Discord Bot 連携
- Discord からのメッセージ受信・送信
- DM およびメンション対応
- コマンドパーサー（`m`, `p`, `q`, `h` など）

#### 2. Linux Agent
- WebSocket でサーバーに接続
- Claude Code の `-p` モードで非対話実行
- `--dangerously-skip-permissions` で権限プロンプトをスキップ

#### 3. セッション管理
- マシン・プロジェクト選択
- セッション開始・終了
- 会話履歴の管理（DevRelay 側で管理、プロンプトに含める）

#### 4. 双方向ファイル転送

##### Claude Code → Discord
- `.devrelay-output/` ディレクトリを監視
- プロンプトに自動で指示を追加：「ユーザーに渡すファイルは `.devrelay-output/` に保存してください」
- 実行完了後にディレクトリからファイルを収集し、Discord に添付

##### Discord → Claude Code
- Discord の添付ファイルをダウンロード
- `.devrelay-files/` ディレクトリに保存
- プロンプトにファイルパスを含めて Claude Code に渡す

#### 5. プロジェクト自動検出
- `CLAUDE.md` ファイルの存在でプロジェクトを自動検出
- 複数ディレクトリのスキャン対応（`projectsDirs` 配列）
- 最大5階層まで再帰検索

#### 6. リアルタイム進捗表示
- `--output-format stream-json --include-partial-messages --verbose` オプション使用
- Claude Code の出力をリアルタイムでパース
- Discord メッセージを8秒ごとに編集して進捗表示
- ツール使用時は「🔧 Readを使用中...」のように表示

#### 7. セキュアなプロセス管理
- プロンプトを stdin 経由で渡す（`ps aux` に表示されない）
- `devrelay-claude` シンボリックリンクでプロセス識別
- 環境変数による識別:
  - `DEVRELAY=1`
  - `DEVRELAY_SESSION_ID=xxx`
  - `DEVRELAY_PROJECT=/path/to/project`

### Phase 1.1: 追加機能 (2026-01-18)

#### 8. クイックコマンド追加
- `c` - 前回の接続先に再接続（Continue）
  - `lastProjectId` を DB（ChannelSession テーブル）に**チャンネルごとに保存**
  - オフラインのマシンには接続不可のエラー表示
- `x` - 会話履歴をクリア（Clear）
  - Agent に `server:conversation:clear` メッセージを送信
  - ファイルとメモリ両方をクリア

#### 9. 会話履歴の永続化
- メモリ管理から**ファイル保存**に変更
- 保存先: `プロジェクト/.devrelay/conversation.json`
- 保存内容:
  ```json
  {
    "projectPath": "/path/to/project",
    "lastUpdated": "2026-01-18T...",
    "history": [
      { "role": "user", "content": "...", "timestamp": "..." },
      { "role": "assistant", "content": "...", "timestamp": "..." }
    ]
  }
  ```
- 保存は無制限、Claude に送るのは直近20件のみ（トークン節約）
- Agent 起動時に自動ロード

#### 10. 進捗表示の改善
- プロンプト送信時に進捗メッセージを先に送信
- 8秒ごとにメッセージを編集して経過時間と出力を表示
- 完了時に進捗メッセージを最終結果で置き換え

#### 11. プロジェクト名変更 (DevBridge → DevRelay)
- 既存企業「Devbridge」（Cognizant傘下）との混同を避けるためリネーム
- 変更内容:
  - パッケージ名: `@devbridge/*` → `@devrelay/*`
  - 設定ディレクトリ: `~/.devbridge/` → `~/.devrelay/`
  - 環境変数: `DEVBRIDGE_*` → `DEVRELAY_*`
  - CLI コマンド: `devbridge` → `devrelay`
  - シンボリックリンク: `devbridge-claude` → `devrelay-claude`
  - 出力ディレクトリ: `.devbridge-output/` → `.devrelay-output/`
  - ファイルディレクトリ: `.devbridge-files/` → `.devrelay-files/`
- GitHub リポジトリも `devrelay` にリネーム済み

#### 12. チャンネルごとのセッション分離
- Discord のチャンネルごとに独立したセッションを持てるように変更
- 変更前: `${platform}:${userId}` でセッション管理（ユーザーごと）
- 変更後: `${platform}:${chatId}` でセッション管理（チャンネルごと）
- 使用例:
  - チャンネルA で `p` → AnimeChaosMap に接続
  - チャンネルB で `p` → devrelay に接続
  - 同時並行で作業可能
- `lastProjectId`（`c` コマンド用）も**チャンネルごとに DB 保存**
  - DB テーブル: `ChannelSession`（`platform` + `chatId` で一意）
  - Discord、Telegram、LINE 全て対応

#### 13. Systemd サービス化サポート

##### Agent 側
- `devrelay setup` 実行時にサービスインストールの選択肢を表示
- **ユーザーサービス（推奨）**: `~/.config/systemd/user/devrelay-agent.service`
  - sudo 不要
  - `systemctl --user start/stop/status devrelay-agent`
  - `loginctl enable-linger` で自動起動対応
- **システムサービス**: `/etc/systemd/system/devrelay-agent.service`
  - sudo 必要
  - `sudo systemctl start/stop/status devrelay-agent`
- セットアップ完了後に適切なコマンドを案内

##### Server 側
- `apps/server/scripts/setup-service.sh` でサービス化
- 実行方法: `cd apps/server && pnpm setup:service`
- ユーザーサービスとして `~/.config/systemd/user/devrelay-server.service` を作成

## アーキテクチャ

### ディレクトリ構造
```
devrelay/
├── apps/
│   ├── server/          # Center Server (Fastify + WebSocket)
│   └── web/             # WebUI (Vite + React)
├── agents/
│   ├── linux/           # Linux Agent
│   └── windows/         # Windows Agent (Electron タスクトレイアプリ)
├── packages/
│   └── shared/          # 共通型定義
└── CLAUDE.md
```

### 主要ファイル

#### Server
- `apps/server/src/platforms/discord.ts` - Discord Bot
- `apps/server/src/platforms/telegram.ts` - Telegram Bot
- `apps/server/src/services/agent-manager.ts` - Agent 通信管理
- `apps/server/src/services/session-manager.ts` - セッション管理
- `apps/server/src/services/command-handler.ts` - コマンド処理

#### Agent (Linux)
- `agents/linux/src/services/connection.ts` - サーバー接続・メッセージ処理
- `agents/linux/src/services/ai-runner.ts` - Claude Code 実行
- `agents/linux/src/services/output-collector.ts` - 出力ファイル収集
- `agents/linux/src/services/file-handler.ts` - 受信ファイル保存
- `agents/linux/src/services/conversation-store.ts` - 会話履歴の永続化

#### Agent (Windows)
- `agents/windows/src/electron/main.ts` - Electron メインプロセス、タスクトレイ、IPC
- `agents/windows/src/services/connection.ts` - サーバー接続（Linux版と同等）
- `agents/windows/src/services/config.ts` - 設定管理（%APPDATA%\devrelay\）
- `agents/windows/assets/settings.html` - 設定画面 UI
- `agents/windows/assets/preload.js` - IPC ブリッジ（CommonJS）

#### Shared
- `packages/shared/src/types.ts` - 共通型定義（FileAttachment など）

## 設定ファイル

### Agent 設定
- Linux: `~/.devrelay/config.yaml`
- Windows: `%APPDATA%\devrelay\config.yaml`

```yaml
machineName: ubuntu-dev
machineId: ""
serverUrl: wss://devrelay.io/ws/agent
token: machine_xxxxx
projectsDirs:      # 複数ディレクトリ対応
  - /home/user         # Linux
  - C:\Users\username  # Windows
aiTools:
  default: claude
  claude:
    command: claude
logLevel: debug

# プロキシ設定（オプション）
proxy:
  url: http://proxy.example.com:8080      # または socks5://proxy:1080
  # 認証が必要な場合（オプション）
  username: user
  password: pass
```

### プロキシ設定
Agent がプロキシ経由でサーバーに接続する場合は、`~/.devrelay/config.yaml`（Linux）または `%APPDATA%\devrelay\config.yaml`（Windows）に `proxy` セクションを追加します。

**サポートするプロキシタイプ**:
- HTTP/HTTPS: `http://proxy:8080`, `https://proxy:8080`
- SOCKS5: `socks5://proxy:1080`
- SOCKS4: `socks4://proxy:1080`

**認証付きプロキシ**:
```yaml
proxy:
  url: http://proxy.example.com:8080
  username: myuser
  password: mypassword
```

または URL に直接埋め込む形式も対応:
```yaml
proxy:
  url: http://myuser:mypassword@proxy.example.com:8080
```

### プロジェクト設定 (`~/.devrelay/projects.yaml`)
```yaml
projects:
  - name: devrelay
    path: /home/user/devrelay
    defaultAi: claude
```

## 起動方法

### 開発時（手動起動）
```bash
# Server
cd apps/server && pnpm start

# Linux Agent
cd agents/linux && pnpm start

# Windows Agent (Electron)
cd agents/windows && pnpm build && npx electron .
```

### 本番（PM2 でサービス起動）

#### Linux
```bash
# Server
pm2 start /opt/devrelay/apps/server/dist/index.js --name devrelay-server

# Agent
pm2 start /opt/devrelay/agents/linux/dist/index.js --name devrelay-agent

# 管理コマンド
pm2 status
pm2 restart devrelay-server devrelay-agent
pm2 logs devrelay-server
pm2 logs devrelay-agent

# 自動起動設定（サーバー再起動後にも復活）
pm2 save
pm2 startup
```

#### Windows
```powershell
# 開発時
cd agents/windows && pnpm build && npx electron .

# 配布用インストーラー作成
cd agents/windows && pnpm dist

# 自動起動は設定画面の「Start automatically when Windows starts」で有効化
```

### Phase 1.2: 追加機能（続き）

#### 14. Agent の自動再接続改善
- エクスポネンシャルバックオフを実装
- 再接続間隔: 1秒 → 2秒 → 4秒 → 8秒 → ... → 最大60秒
- ジッター（0-1秒のランダム遅延）で接続の集中を回避
- 最大15回のリトライ後に停止（サービス再起動を促すメッセージ表示）
- 接続成功時にリトライカウンターをリセット

#### 15. Telegram Bot 対応
- `node-telegram-bot-api` ライブラリ使用
- ポーリングモード（Webhook 不要）
- 実装機能:
  - メッセージ受信・送信
  - ファイル添付（ドキュメント・写真）
  - タイピングインジケーター
  - 進捗メッセージの編集
  - 長いメッセージの自動分割（4096文字制限対応）
- 環境変数: `TELEGRAM_BOT_TOKEN`
- Bot 作成: @BotFather で `/newbot` コマンド

#### 16. 自然言語コマンド対応
- OpenAI API を使って自然言語をコマンドに変換
- ユーザーごとに OpenAI API キーを設定可能
- **DB スキーマ**: `UserSettings` テーブル（汎用 Key-Value 形式）
  ```sql
  UserSettings: id, userId, key, value, encrypted, createdAt, updatedAt
  -- key 例: openai_api_key, natural_language_enabled, theme, language
  ```
- **暗号化**: API キーなどの機密情報は AES-256-CBC で暗号化して保存
- **対応コマンド**:
  - 「バグ直して」→ `m バグ直して`
  - 「AnimeChaosMapに接続」→ `p` → プロジェクト選択
  - 「前回の続き」→ `c`
  - 「履歴クリア」→ `x`
- **フォールバック**: API キーがない場合は従来のコマンド形式のみ
- **主要ファイル**:
  - `apps/server/src/services/user-settings.ts` - 設定の保存・取得・暗号化
  - `apps/server/src/services/natural-language-parser.ts` - OpenAI API 連携
  - `apps/server/src/services/command-parser.ts` - NLP 統合

#### 17. プランモード / 実行モード
- **目的**: Claude がいきなりコードを書き換えるのを防ぎ、プラン立案→承認→実装のフローを強制
- **動作**:
  1. 通常は「プランモード」で、Claude はコード変更をせず調査・プラン立案のみ
  2. プラン完了時、Claude は「このプランでよければ `e` または `exec` を送信してください」と促す
  3. ユーザーが `e` または `exec` を送信すると「実行モード」に切り替わり、コード変更を開始
- **会話履歴の管理**:
  - `exec` 送信時に履歴にマーカーを記録
  - 以降の Claude への送信は、`exec` マーカー以降の直近20件のみ（プラン会話は送らない）
  - これによりトークン消費を抑えつつ、実装に必要なコンテキストを維持
- **コマンド**: `e` または `exec`
- **会話履歴フォーマット**:
  ```json
  {
    "history": [
      { "role": "user", "content": "...", "timestamp": "..." },
      { "role": "assistant", "content": "...", "timestamp": "..." },
      { "role": "exec", "content": "--- EXEC: Implementation Started ---", "timestamp": "..." },
      { "role": "user", "content": "...", "timestamp": "..." }
    ]
  }
  ```
- **主要ファイル**:
  - `packages/shared/src/types.ts` - `exec` コマンド型、`server:conversation:exec` メッセージ型
  - `packages/shared/src/constants.ts` - `e`, `exec` ショートカット
  - `apps/server/src/services/command-handler.ts` - `handleExec()` 関数
  - `apps/server/src/services/agent-manager.ts` - `execConversation()` 関数
  - `agents/linux/src/services/conversation-store.ts` - `markExecPoint()`, exec マーカー対応の `getConversationContext()`
  - `agents/linux/src/services/connection.ts` - `handleConversationExec()`, プランモード指示の追加
  - `agents/linux/src/services/output-collector.ts` - `PLAN_MODE_INSTRUCTION`, `EXEC_MODE_INSTRUCTION`

#### 18. Agent アンインストールコマンド
- `devrelay uninstall` でクリーンアンインストール
- **削除内容**:
  - Systemd サービス（ユーザー/システム両方）の停止・無効化・削除
  - `~/.devrelay/` 設定ディレクトリの削除
  - 各プロジェクトの `.devrelay/` ディレクトリの削除（オプション）
- **主要ファイル**:
  - `agents/linux/src/cli/commands/uninstall.ts`

#### 19. セットアップ簡素化
- `devrelay setup` は**トークンのみ**を入力
- 以下は自動設定（後から `~/.devrelay/config.yaml` で変更可能）:
  - マシン名: ホスト名を使用
  - サーバーURL: `ws://localhost:3000/ws/agent`
  - プロジェクトディレクトリ: ホームディレクトリ
- ESM 対応: `__dirname` → `import.meta.url` を使用するよう修正

#### 20. サーバー起動時マシン状態リセット
- サーバー起動時に全マシンの status を `offline` にリセット
- サーバーがクラッシュした場合などに、DB上でオンラインのまま残る問題を解決
- `apps/server/src/index.ts` の `main()` 関数冒頭で `prisma.machine.updateMany()` を実行

#### 21. デフォルト serverUrl 変更
- `ws://localhost:3000/ws/agent` → `wss://devrelay.io/ws/agent`
- 外部マシンからも Agent を接続可能に
- `agents/linux/src/services/config.ts` で設定

#### 22. Setup 後のサービス自動起動
- `devrelay setup` 完了時にサービスを自動的に `start`
- ユーザーサービス/システムサービス両方に対応
- `agents/linux/src/cli/commands/setup.ts` で実装

#### 23. WebUI ポーリングエラー改善
- ポーリング中のエラーは無視（次のポーリングで回復）
- 初回ロード時のみエラー表示
- Agent 切断時の「Unknown error」表示を解消
- `apps/web/src/pages/MachinesPage.tsx` で実装

#### 24. Agent 切断時のエラーハンドリング
- `handleAgentDisconnect` で DB 更新エラーをキャッチ
- マシンが DB に存在しない場合でもサーバーがクラッシュしない
- `apps/server/src/services/agent-manager.ts` で実装

#### 25. WebUI サービス化サポート
- `apps/web/scripts/setup-service.sh` でサービス化
- 実行方法: `cd apps/web && pnpm setup:service`
- ユーザーサービスとして `~/.config/systemd/user/devrelay-web.service` を作成
- Vite 開発サーバー（HMR 付き）を systemd で管理
- **注意**: 本番では Caddy + 静的ファイル配信を推奨

#### 26. プラットフォームアカウント連携
- Discord/Telegram ユーザーと WebUI ユーザーをリンク
- **問題**: Discord から接続するとユーザーが自動作成されるが、WebUI で登録したマシンにアクセスできない
- **解決方法**: リンクコード方式
  1. Discord/Telegram で `link` コマンド → 6桁のコードを生成
  2. WebUI Settings ページでコードを入力 → アカウントをリンク
  3. 既存の Discord ユーザーのデータを WebUI ユーザーにマージ
- **コード仕様**:
  - 6桁英数字（紛らわしい文字 0,O,I,1 を除外）
  - 有効期限: 5分
  - 使用後は自動削除
- **DB スキーマ**:
  - `PlatformLinkCode` テーブル追加（一時コード保存）
  - `PlatformLink` テーブルに `platformName`, `linkedAt` フィールド追加
- **主要ファイル**:
  - `apps/server/prisma/schema.prisma` - DB スキーマ
  - `apps/server/src/services/platform-link.ts` - リンクコード生成・検証・マージ
  - `apps/server/src/routes/api.ts` - `/api/platforms/*` エンドポイント
  - `apps/server/src/services/command-handler.ts` - `link` コマンド、linked user 検証
  - `apps/web/src/pages/SettingsPage.tsx` - Connected Platforms UI
  - `apps/web/src/lib/api.ts` - platforms API クライアント

#### 27. Windows Agent (2026-01-18)
- Linux Agent をベースに Windows 対応版を実装
- **Electron タスクトレイアプリ**として常駐
- 設定ディレクトリ: `%APPDATA%\devrelay\`
- サーバーURL: `wss://devrelay.io/ws/agent`（固定）
- **タスクトレイ機能**:
  - 接続状態をアイコン色で表示（緑=接続中、グレー=切断）
  - 右クリックメニュー: Connect/Disconnect, Settings, Open Config Folder, Quit
  - 左クリック: 設定画面を開く
- **設定画面（3タブ）**:
  - **Connection**: トークン入力、自動起動ON/OFF（マシン名・サーバーURLは読み取り専用）
  - **Directories**: プロジェクトスキャン対象ディレクトリの追加/削除
  - **Projects**: 検出されたプロジェクト一覧、手動スキャン
- **自動起動**: `app.setLoginItemSettings()` でWindowsログイン項目に登録
  - 開発環境では `args` パラメータでアプリパスを渡す（`electron.exe` 単体起動を回避）
  - `getLoginItemSettings()` も同じ `args` を指定しないと状態を取得できない
  - `getLoginItemOptions()` ヘルパー関数で設定・取得時のオプションを統一
- **主要ファイル**:
  - `agents/windows/src/electron/main.ts` - Electron メインプロセス
  - `agents/windows/assets/settings.html` - 設定画面 UI
  - `agents/windows/assets/preload.js` - IPC ブリッジ（CommonJS必須）
- 詳細は `agents/windows/DEVELOPMENT.md` 参照

```powershell
# 開発時
cd agents/windows && pnpm build && npx electron .

# 配布用ビルド
cd agents/windows && pnpm dist  # release/ にインストーラー生成
```

#### 28. AI プロンプト送信時の自動再接続
- **問題**: サーバー再起動後、セッションが切断され、AI プロンプト送信時に「接続されていません」エラー
- **解決**: 未接続状態で AI プロンプトを送信した際、`lastProjectId` があれば自動的に再接続
- **動作フロー**:
  1. ユーザーが AI プロンプト（例: 「バグ直して」）を送信
  2. 未接続を検出 → `lastProjectId` を DB から取得
  3. `handleContinue()` を内部実行して再接続
  4. 成功時: 再接続メッセージを**先に送信**してから AI 処理を開始
  5. 失敗時（オフライン等）: エラーメッセージを返す
- **メッセージ順序**:
  ```
  1. 🔄 前回の接続先（ubuntu-dev / devrelay）に再接続しました
  2. 🤖 AI Status: running
  3. [Claude Code の応答...]
  ```
- **主要ファイル**:
  - `apps/server/src/services/command-handler.ts` - `handleAiPrompt()` に自動再接続ロジック追加

#### 29. Proxy 対応 (2026-01-19)
- Agent がプロキシ経由でサーバーに接続可能に
- **サポートするプロキシタイプ**:
  - HTTP/HTTPS プロキシ: `https-proxy-agent` ライブラリ使用
  - SOCKS4/SOCKS5 プロキシ: `socks-proxy-agent` ライブラリ使用
- **設定方法**: `~/.devrelay/config.yaml` に `proxy` セクションを追加
- **認証対応**: `username`/`password` フィールドまたは URL 埋め込み形式
- **主要ファイル**:
  - `packages/shared/src/types.ts` - `ProxyConfig` 型定義
  - `agents/linux/src/services/config.ts` - プロキシ設定読み込み
  - `agents/linux/src/services/connection.ts` - `createProxyAgent()` 関数、プロキシ経由接続
  - `agents/windows/src/services/config.ts` - プロキシ設定読み込み
  - `agents/windows/src/services/connection.ts` - `createProxyAgent()` 関数、プロキシ経由接続

#### 30. DevRelay Agreement 機能 (2026-01-19)
- プロジェクト接続時に CLAUDE.md の DevRelay Agreement 対応状況を表示
- **目的**: プランモード / ファイル出力指示が CLAUDE.md に含まれているか確認
- **動作**:
  1. プロジェクト接続時に CLAUDE.md をチェック
  2. `<!-- DevRelay Agreement v1 -->` マーカーの有無を確認
  3. 接続メッセージに対応状況を表示:
     - 対応済み: `✅ DevRelay Agreement 対応済み`
     - 未対応: `⚠️ DevRelay Agreement 未対応 - \`a\` または \`agreement\` で対応できます`
- **コマンド**: `a` または `agreement` で CLAUDE.md に Agreement を追加
  - Claude Code が自動的に CLAUDE.md を確認・更新
- **Agreement 内容**:
  - `.devrelay-output/` ディレクトリへのファイル出力指示
  - プランモード / 実行モードの切り替え指示
- **主要ファイル**:
  - `packages/shared/src/types.ts` - `AgreementApplyPayload` 型、`agreement` コマンド追加
  - `packages/shared/src/constants.ts` - `a`, `agreement` ショートカット
  - `agents/*/src/services/output-collector.ts` - `DEVRELAY_AGREEMENT_MARKER`, `AGREEMENT_APPLY_PROMPT`
  - `agents/*/src/services/connection.ts` - `checkAgreementStatus()`, `handleAgreementApply()`
  - `apps/server/src/services/command-handler.ts` - `handleAgreement()`
  - `apps/server/src/services/agent-manager.ts` - `applyAgreement()`

#### 31. Windows Agent 改善 (2026-01-19)
- **自動起動パスのクォート対応**
  - スペースを含むパス（例: `D:\My Programs\...`）でも自動起動が動作するように修正
  - `getLoginItemOptions()` でパスをダブルクォートで囲む
- **ディレクトリ追加時の自動スキャン**
  - Directories タブでディレクトリ追加後、即座にプロジェクトスキャンを実行
  - 手動で「Scan」ボタンを押す必要がなくなった
- **リアルタイム進捗表示の修正**
  - Windows での stdout バッファリング問題を解決
  - `spawn` の `shell: true` オプションでリアルタイム出力を実現
  - これにより Discord/Telegram でリアルタイムに進捗が表示されるように
- **主要ファイル**:
  - `agents/windows/src/electron/main.ts` - `getLoginItemOptions()` パスクォート、`add-projects-dir` 自動スキャン
  - `agents/windows/src/services/ai-runner.ts` - `shell: true` 追加

#### 32. Windows Agent スリープ防止機能 (2026-01-19, 修正 2026-01-20)
- **問題**: Windows の Modern Standby (S0 Low Power Idle) により、画面オフ後にシステムがスリープ状態に入り、WebSocket 接続が切断される
- **解決**: Windows API `PowerCreateRequest` / `PowerSetRequest` を使用してスリープを防止
  - 注: `SetThreadExecutionState` は Modern Standby には効果がないため、`PowerSetRequest` API を採用
- **動作**:
  - 接続時に `PowerSetRequest(PowerRequestSystemRequired)` でスリープを防止
  - 切断時に `PowerClearRequest` + `CloseHandle` で電源要求を解除
  - **画面オフは許可**（システムスリープのみ防止）
  - `powercfg /requests` コマンドの SYSTEM セクションに「DevRelay Agent: Maintaining server connection」と表示される
- **設定方法**:
  - 設定画面 > Connection タブ > 「Prevent sleep while connected」チェックボックス
  - または `%APPDATA%\devrelay\config.yaml` に `preventSleep: true` を追加
- **実装**:
  - `koffi` パッケージで Windows API (kernel32.dll) を呼び出し
  - ネイティブモジュール不要（pure JavaScript FFI）
  - `POWER_REQUEST_TYPE` 定数: `PowerRequestDisplayRequired=0`, `PowerRequestSystemRequired=1`
- **主要ファイル**:
  - `agents/windows/src/services/sleep-preventer.ts` - `enableSleepPrevention()`, `disableSleepPrevention()`
  - `agents/windows/src/services/config.ts` - `preventSleep` 設定
  - `agents/windows/src/services/connection.ts` - 接続/切断時のスリープ防止制御
  - `agents/windows/assets/settings.html` - 設定画面 UI

#### 33. セッション情報表示コマンド (2026-01-21)
- `se` または `session` コマンドで現在のセッション情報を表示
- **表示内容**:
  - マシン名、プロジェクト名、AI ツール
  - セッションステータス（アクティブ/アイドル）
  - 会話履歴の件数
  - セッション継続時間
  - 最終メッセージからの経過時間
- **未接続時**:
  - 前回の接続先情報（`lastProjectId` がある場合）
  - `c` コマンドで再接続可能であることを案内
- **主要ファイル**:
  - `packages/shared/src/types.ts` - `UserCommand` 型に `{ type: 'session' }` を追加
  - `packages/shared/src/constants.ts` - `SHORTCUTS` に `se`, `session` を追加
  - `apps/server/src/services/command-parser.ts` - `parseShortcut()` と `getHelpText()` を更新
  - `apps/server/src/services/command-handler.ts` - `handleSession()` 関数を実装

#### 34. Heartbeat 機能（Agent 生存確認）(2026-01-21)
- **問題**: Agent がクラッシュ/切断しても DB 上は `online` のまま残り続ける
- **解決**: アプリケーションレベルの ping/pong と定期監視で正確なオンライン状態を維持
- **動作**:
  1. Agent は 30 秒ごとに `agent:ping` メッセージを送信
  2. Server は `server:pong` を返信し、`lastSeenAt` を更新
  3. Server は 60 秒ごとに全マシンをチェック
  4. `lastSeenAt` が 60 秒以上前の Agent を自動的に `offline` に更新
- **追加機能**:
  - Agent 側でも pong タイムアウト検出（45秒以上 pong がなければ再接続）
  - 接続時に即座に ping を送信（初回 lastSeenAt 更新）
- **machineId 修正** (2026-01-21):
  - Agent の設定ファイル (`config.yaml`) の `machineId` と DB 上の `machineId` が不一致の場合があった
  - サーバーが `server:connect:ack` で正しい `machineId` を返すように修正
  - Agent は受け取った `machineId` を使って ping を送信
  - `ServerConnectAckPayload` に `machineId?: string` フィールドを追加
- **主要ファイル**:
  - `packages/shared/src/types.ts` - `AgentPingPayload`, `ServerPongPayload`, `ServerConnectAckPayload` 型
  - `agents/linux/src/services/connection.ts` - `startAppPing()`, `stopAppPing()` 関数、`currentMachineId` 管理
  - `agents/windows/src/services/connection.ts` - 同上
  - `apps/server/src/services/agent-manager.ts` - `handleAgentPing()`, `startHeartbeatMonitor()`, `stopHeartbeatMonitor()`, 認証時に `machineId` を返す
  - `apps/server/src/index.ts` - サーバー起動時に heartbeat monitor を開始

#### 35. WebUI サービス再起動機能 (2026-01-22)
- WebUI 設定ページに「Service Management」セクションを追加
- **機能**:
  - サーバーと Agent の再起動ボタン
  - サービスステータス表示（active/inactive）
  - 確認ダイアログ付き（サーバー再起動後は自動リロード）
- **API エンドポイント**:
  - `GET /api/services/status` - サービスステータス取得
  - `POST /api/services/restart/server` - サーバー再起動
  - `POST /api/services/restart/agent` - Agent 再起動
- **実装**: `pm2 restart` コマンドを使用
- **主要ファイル**:
  - `apps/server/src/routes/api.ts` - サービス管理 API エンドポイント
  - `apps/web/src/lib/api.ts` - services API クライアント
  - `apps/web/src/pages/SettingsPage.tsx` - Service Management UI

#### 36. WebUI モバイル対応 (2026-01-22)
- スマートフォンでも操作しやすいレスポンシブデザインに改善
- **Layout.tsx**:
  - ハンバーガーメニューを追加（モバイル時）
  - デスクトップ: 横並びナビゲーション
  - モバイル: ドロップダウンメニュー
- **SettingsPage.tsx**:
  - フォームを縦並び/横並びで切り替え
  - ボタン幅を自動調整
- **ProjectsPage.tsx**:
  - テーブル表示（デスクトップ）とカード表示（モバイル）を切り替え
- **DashboardPage.tsx / MachinesPage.tsx**:
  - グリッドレイアウトをモバイル対応に調整
- **主要ファイル**:
  - `apps/web/src/components/Layout.tsx` - ハンバーガーメニュー実装
  - `apps/web/src/pages/*.tsx` - 各ページのレスポンシブ対応

#### 37. セッション表示改善 (2026-01-22)
- `s` / `session` コマンドの表示をシンプルな1行形式に変更
- **改善点**:
  - 冗長な情報を削除し、1行で表示
  - DB のセッションではなく、メモリ内のアクティブセッション（`getActiveSessions()`）を使用
  - 同じマシン+プロジェクトの重複を排除
  - オンラインだがセッションなしのマシンは `(idle)` と表示
- **表示例**:
  ```
  📍 ubuntu-dev / devrelay (5分30秒)
  • windows-hp-dev / devrelay (3分15秒)
  ```
- **主要ファイル**:
  - `apps/server/src/services/command-handler.ts` - `handleSession()` 関数を改善

#### 38. セッション管理改善 - Claude Code --resume 対応 (2026-01-22)
- Claude Code の `--resume` オプションを使用してセッション継続
- `--permission-mode plan` でプランモード、`--dangerously-skip-permissions` で実行モードを切り替え
- **機能**:
  - プロジェクトごとに Claude Code のセッション ID を保存（`.devrelay/claude-session-id`）
  - 2回目以降のプロンプトで `--resume <session_id>` を使用してコンテキスト継続
  - `x` コマンドでセッション ID もクリア（新規セッション開始）
- **主要ファイル**:
  - `agents/*/src/services/session-store.ts` - セッション ID の保存/読み込み
  - `agents/*/src/services/ai-runner.ts` - `--resume`, `--permission-mode` 対応
  - `agents/*/src/services/connection.ts` - モード切り替え対応

#### 39. コンテキスト使用量表示 (2026-01-22)
- プロンプト送信時に前回のコンテキスト使用量を Discord/Telegram の先頭に表示
- **動作**:
  1. Claude Code の `result` メッセージから `modelUsage` の `inputTokens` + `cacheReadInputTokens` を取得
  2. `contextWindow`（200K）との比率を計算
  3. `.devrelay/context-usage.json` に保存
  4. 次回プロンプト送信時に先頭に表示
- **表示例**:
  ```
  📊 Context: 131K / 200K tokens (66%)

  [Claude の応答...]
  ```
- **警告**:
  - 70% 超で警告メッセージを表示
  - `x` コマンドで履歴をクリアすることを推奨
- **主要ファイル**:
  - `agents/*/src/services/output-parser.ts` - usage 情報抽出、コンテキスト表示フォーマット
  - `agents/*/src/services/session-store.ts` - `loadContextUsage()`, `saveContextUsage()` 追加
  - `agents/*/src/services/connection.ts` - プロンプト送信時に前回のコンテキストを先に送信
  - `apps/server/src/services/session-manager.ts` - `contextInfo` を最終メッセージの先頭に追加

#### 40. プランモード/実行モードの改善 (2026-01-22)
- **問題1**: 一度 `exec` を送信すると、以降のすべてのプロンプトが実行モードで実行され続ける
- **問題2**: `exec` 送信後、ユーザーが手動でプロンプトを送信しないと実装が開始されない
- **解決策1**: exec マーカーの**直後のプロンプトのみ**実行モードで実行。その後はプランモードに戻る
- **解決策2**: `exec` 送信時に自動的に「プランに従って実装を開始してください。」で AI を実行
- **動作フロー**:
  1. ユーザー: プロンプト送信 → プランモード（`--permission-mode plan`）
  2. Claude: プラン作成
  3. ユーザー: `e` / `exec` 送信
  4. → 自動的に実行モード（`--dangerously-skip-permissions`）で実装開始
  5. Claude: 実装完了
  6. ユーザー: 次のプロンプト → プランモードに戻る
- **主要ファイル**:
  - `agents/*/src/services/connection.ts` - `handleConversationExec()` で自動実行、`handleAiPrompt()` でモード判定修正

#### 41. サーバー再起動後のセッション復元 (2026-01-22)
- **問題**: サーバー再起動後、`q` で切断してから `c` で再接続しないと会話ができない
- **原因**: `sessionParticipants` マップがメモリ内のみで管理されていた
- **解決策**:
  1. `ChannelSession` テーブルに `currentSessionId` と `currentMachineId` フィールドを追加
  2. セッション開始時にこれらを DB に保存
  3. サーバー起動時に `restoreSessionParticipants()` で復元
  4. `getUserContext()` で `currentSessionId` と `currentMachineId` を復元
- **動作**: サーバー再起動後も `q` なしで会話継続可能
- **主要ファイル**:
  - `apps/server/prisma/schema.prisma` - `ChannelSession` スキーマ変更
  - `apps/server/src/services/session-manager.ts` - `restoreSessionParticipants()` 追加
  - `apps/server/src/services/command-handler.ts` - `getUserContext()`, `updateUserContext()` 修正
  - `apps/server/src/index.ts` - サーバー起動時に復元処理を呼び出し

#### 42. メンション前会話の復元修正 (2026-01-22)
- **問題**: `--resume` 使用時にメンション前の会話（missedMessages）がコンテキストとして拾われない
- **原因**: `claudeResumeSessionId` がある場合、会話履歴をプロンプトに含めないようにしていた
- **解決策**: `missedMessages` がある場合は、`--resume` 使用時でも履歴を含めるように修正
- **主要ファイル**:
  - `agents/*/src/services/connection.ts` - `handleAiPrompt()` の履歴包含条件を修正

#### 43. Windows Agent 機能追加 - Linux Agent との機能パリティ (2026-01-23)
- **目的**: Linux Agent で実装済みの機能を Windows Agent にも追加
- **追加機能**:
  1. **Missed Messages 対応** - Discord でメンション前のメッセージをコンテキストとして拾える
     - `handleAiPrompt` で `missedMessages` パラメータを処理し、履歴に追加
  2. **Storage Context 対応** - 永続的なプロンプトコンテキスト管理
     - `loadStorageContext()` - ストレージコンテキストの読み込み
     - `saveStorageContext()` - ストレージコンテキストの保存
     - `clearStorageContext()` - ストレージコンテキストのクリア
     - `handleStorageSave()` - サーバーからの保存リクエスト処理
     - `handleStorageClear()` - サーバーからのクリアリクエスト処理
- **主要ファイル**:
  - `agents/windows/src/services/connection.ts` - 全機能の実装

#### 44. 会話履歴エクスポート機能 (2026-01-24)
- WebUI から会話履歴を日別に ZIP でダウンロード可能に
- **機能**:
  - Projects ページでプロジェクト名クリック → 日付一覧モーダル表示
  - 日付クリック → その日の会話履歴を ZIP でダウンロード
- **ZIP 内容**:
  - `conversation.md` - 会話履歴（Markdown形式）
  - `images/` - その日に添付された画像
- **ファイル名フォーマット**:
  - 添付ファイルに日時プレフィックスを追加: `YYYYMMDD_HHmmss_filename.png`
  - これにより日付でファイルを特定可能
- **API エンドポイント**:
  - `GET /api/projects/:projectId/history/dates` - 日付一覧取得
  - `GET /api/projects/:projectId/history/:date/download` - ZIP ダウンロード
- **主要ファイル**:
  - `apps/server/src/routes/api.ts` - History Export API エンドポイント
  - `apps/server/src/services/agent-manager.ts` - Agent へのリクエスト送信
  - `agents/linux/src/services/connection.ts` - handleHistoryDates, handleHistoryExport
  - `agents/linux/src/services/file-handler.ts` - 日時プレフィックス付きファイル保存
  - `agents/windows/src/services/connection.ts` - 同上（Windows版）
  - `agents/windows/src/services/file-handler.ts` - 同上（Windows版）
  - `apps/web/src/pages/ProjectsPage.tsx` - History Export モーダル UI
  - `packages/shared/src/types.ts` - HistoryDatesRequestPayload, HistoryExportPayload 型

#### 45. エラーハンドリング改善とログ強化 (2026-02-05)
- **"Prompt is too long" エラー検知と通知**
  - Claude Code の stderr から "Prompt is too long" エラーを検知
  - ユーザーに「⚠️ プロンプトが長すぎます。`x` コマンドで会話履歴をクリアしてください。」と通知
  - **主要ファイル**: `agents/*/src/services/ai-runner.ts`
- **プロンプトサイズ詳細ログ出力**
  - プロンプト送信時に各コンポーネントのサイズをログ出力
    - Mode instruction, User prompt, Work state, Storage context, Output instruction, History context
    - 合計サイズと推定トークン数（`📦 TOTAL: xxx chars (~xxx tokens)`）
  - **主要ファイル**: `agents/*/src/services/connection.ts`
- **devrelay-claude シンボリックリンク自動作成**
  - `devrelay setup` 実行時に `~/.devrelay/bin/devrelay-claude` シンボリックリンクを自動作成
  - `which claude` で実際の claude パスを取得してリンク
  - **主要ファイル**: `agents/linux/src/cli/commands/setup.ts`
- **ExitPlanMode ツール使用禁止の警告**
  - PLAN_MODE_INSTRUCTION に警告を追加
  - Claude が `ExitPlanMode` ツールを使ってプランモードを解除することを防止
  - 「`ExitPlanMode` ツールは使用しないでください。DevRelay のプランモード解除はユーザーが `e` / `exec` を送信することで行います。」
  - **主要ファイル**: `agents/*/src/services/output-collector.ts`
- **Windows Agent 日本語統一**
  - PLAN_MODE_INSTRUCTION, EXEC_MODE_INSTRUCTION を英語から日本語に変更
  - Linux Agent と同じ指示内容に統一
  - **主要ファイル**: `agents/windows/src/services/output-collector.ts`
- **Windows Agent ファイルログ出力**
  - `electron-log` パッケージを使用
  - ログ出力先: `%APPDATA%\devrelay\logs\agent.log`
  - 1MB でローテーション（古いログは自動削除）
  - `config.yaml` の `logLevel` 設定に対応
  - **主要ファイル**:
    - `agents/windows/src/services/logger.ts` (新規)
    - `agents/windows/src/electron/main.ts`
    - `agents/windows/src/services/connection.ts`
    - `agents/windows/src/services/ai-runner.ts`
    - `agents/windows/package.json` (`electron-log` 依存追加)

#### 46. 会話履歴件数表示 (2026-02-05)
- プロンプト送信時に会話履歴件数を Discord/Telegram の先頭に表示
- **表示例**: `📝 History: 47 messages`
- **実装**: `contextInfo` として検出され、最終メッセージの先頭に追加
- **主要ファイル**:
  - `agents/linux/src/services/connection.ts` - 履歴件数表示ロジック追加
  - `agents/windows/src/services/connection.ts` - 同上

#### 47. 会話履歴アーカイブ機能 (2026-02-06)
- `x` コマンドで履歴クリア時、削除せずにアーカイブ保存
- **目的**: 過去の会話を後から振り返れるようにする
- **保存先**: `.devrelay/conversation-archive/conversation_YYYYMMDD_HHmmss.json`
- **保存形式**:
  ```json
  {
    "archivedAt": "2026-02-06T11:45:30.123Z",
    "messageCount": 127,
    "firstMessageAt": "2026-01-30T01:18:12.842Z",
    "lastMessageAt": "2026-02-06T02:50:58.479Z",
    "projectPath": "/home/user/devrelay",
    "history": [...]
  }
  ```
- **動作**: 履歴が1件以上ある場合のみアーカイブ。空の場合はスキップ
- **主要ファイル**:
  - `agents/linux/src/services/conversation-store.ts` - `archiveConversation()` 関数追加
  - `agents/linux/src/services/connection.ts` - `handleConversationClear()` でアーカイブ呼び出し
  - `agents/windows/src/services/conversation-store.ts` - 同上
  - `agents/windows/src/services/connection.ts` - 同上

#### 48. Agent再接続時のセッション復元 (2026-02-12)
- **問題**: Agentのみ再起動するとDiscordからのメッセージに応答しなくなる
- **原因**: Agent切断時に `clearSessionsForMachine()` で `sessionParticipants` が削除されるが、Agent再接続時に復元されない
- **解決策**: `handleAgentConnect()` 内で `restoreSessionParticipantsForMachine()` を呼び出し、ChannelSessionからセッションを復元
- **動作フロー**:
  1. Agent切断 → `sessionParticipants` 削除、Session status を `ended` に
  2. Agent再接続 → `restoreSessionParticipantsForMachine()` で ChannelSession から復元
  3. `ended` のセッションを `active` に戻す
  4. ユーザーは `q` → `c` なしでそのまま会話継続可能
- **主要ファイル**:
  - `apps/server/src/services/session-manager.ts` - `restoreSessionParticipantsForMachine()` 追加
  - `apps/server/src/services/agent-manager.ts` - `handleAgentConnect()` にセッション復元呼び出し追加

#### 49. x コマンドの2回連続確認 (2026-02-13)
- **問題**: `e`（exec）と `x`（クリア）を押し間違えると、会話履歴が即座にクリアされる
- **解決策**: `x` コマンドを2回連続で送信しないとクリアされない確認機能を追加
- **動作**:
  1. 1回目の `x`: `⚠️ 会話履歴をクリアしますか？ もう一度 x を送信してください。` と表示
  2. 2回目の `x`: 実際にクリア処理を実行（アーカイブ → クリア）
  3. `x` 以外のコマンドを送信すると、確認状態がリセットされる
- **実装**: `pendingClear` Set（chatKey ベース）で確認状態を管理
- **主要ファイル**:
  - `apps/server/src/services/command-handler.ts` - `pendingClear` Set、`handleClear()` の確認ロジック

#### 50. exec コマンドにカスタムプロンプト対応 (2026-02-13)
- **目的**: `exec, コミットしてプッシュして` のように、exec と同時に指示を渡せるようにする
- **問題**: プラン→exec→次のプロンプト、の3ステップが煩雑。特にコミット・プッシュのような単純な操作では非効率
- **解決策**: `e,` / `exec,` の後にカンマ＋テキストがあれば、そのテキストをカスタムプロンプトとして実行モードで直接実行
- **動作**:
  - `exec` → 従来通り「プランに従って実装を開始してください。」で自動実行
  - `exec, コミットしてプッシュして` → 実行モードで「コミットしてプッシュして」を直接実行
  - `e, テスト実行して` → 実行モードで「テスト実行して」を直接実行
- **実装フロー**:
  1. コマンドパーサーが `e,`/`exec,` パターンを検出 → `{ type: 'exec', prompt: '...' }` を返す
  2. `handleExec()` が `customPrompt` を `execConversation()` に渡す
  3. `ConversationExecPayload` に `prompt` フィールドを追加して Agent に送信
  4. Agent の `handleConversationExec()` でカスタムプロンプトがあればそれを使用
- **主要ファイル**:
  - `packages/shared/src/types.ts` - `ConversationExecPayload` と `UserCommand` に `prompt?` 追加
  - `apps/server/src/services/natural-language-parser.ts` - `isTraditionalCommand()` に `e,`/`exec,` パターン追加
  - `apps/server/src/services/command-parser.ts` - `parseCommand()` に `e,`/`exec,` パース処理追加
  - `apps/server/src/services/command-handler.ts` - `handleExec()` に `customPrompt` パラメータ追加
  - `apps/server/src/services/agent-manager.ts` - `execConversation()` に `prompt` パラメータ追加
  - `agents/linux/src/services/connection.ts` - `handleConversationExec()` でカスタムプロンプト対応
  - `agents/windows/src/services/connection.ts` - 同上

#### 51. Machines ページ テーブル形式化 + 名前順ソート (2026-02-13)
- **問題1**: カードグリッド形式で一覧性が悪い
- **問題2**: 5秒ポーリングのたびにAPIレスポンスの順序が変わり、マシンの並びがシャッフルされる
- **解決策**:
  1. デスクトップ: テーブル（明細一覧）形式に変更（Name, Status, Projects, Last Seen, 削除ボタン）
  2. モバイル: カード形式を維持（レスポンシブ対応）
  3. 名前順（`localeCompare` 昇順）でソート → ポーリングしても順番が安定
- **主要ファイル**:
  - `apps/web/src/pages/MachinesPage.tsx` - テーブル形式化、名前順ソート追加

#### 52. ヘルプテキスト更新 (2026-02-13)
- `h` コマンドのヘルプテキストを最新機能に合わせて更新
- **変更内容**:
  - `e` / `exec` の説明を改善、`e, <指示>` でプランスキップ＆直接実行の説明を追加
  - `x` コマンドに「2回連続で実行」の注記を追加
- **主要ファイル**:
  - `apps/server/src/services/command-parser.ts` - `getHelpText()` 関数を更新

#### 53. 出力ファイル履歴保存機能 (2026-02-15)
- `.devrelay-output/` のクリア前に、既存ファイルを `.devrelay-output-history/` にコピーして保存
- **目的**: 出力ファイルがプロンプト実行ごとにクリアされて消えてしまう問題を解決
- **動作**:
  1. 新しいプロンプト実行前に `clearOutputDir()` が呼ばれる
  2. `.devrelay-output/` 内にファイルがあれば `.devrelay-output-history/` にコピー
  3. ファイル名に日時プレフィックスを付与: `YYYYMMDD_HHmmss_filename`
  4. その後 `.devrelay-output/` を削除→再作成
- **例**:
  - `.devrelay-output/plan.md` → `.devrelay-output-history/20260215_120000_plan.md`
- **主要ファイル**:
  - `agents/linux/src/services/output-collector.ts` - `clearOutputDir()` 修正、`archiveOutputFiles()` 追加
  - `agents/windows/src/services/output-collector.ts` - 同上

#### 54. w コマンド（wrap up）(2026-02-15)
- `w` コマンドで CLAUDE.md/README.md 更新＋コミット＋プッシュをワンショットで実行
- **目的**: 作業完了時の定型操作（ドキュメント更新→コミット→プッシュ）を1文字で実行
- **動作**: `w` を送信すると内部的に `exec` コマンドとして以下のプロンプトを実行：
  - 「CLAUDE.mdとREADME.mdを今回の変更内容で更新してください。更新後、変更内容を簡潔にまとめたコミットメッセージでコミットしてプッシュしてください。」
- **主要ファイル**:
  - `packages/shared/src/constants.ts` - `SHORTCUTS` に `w` 追加
  - `apps/server/src/services/command-parser.ts` - `parseCommand()` に `w` 処理追加、`getHelpText()` 更新
  - `apps/server/src/services/natural-language-parser.ts` - `isTraditionalCommand()` に `w` 追加

#### 55. ドメイン移行・インフラ整備 (2026-02-19)
- `ribbon-re.jp` → `devrelay.io` へのドメイン移行
- Apache2 → Caddy へのリバースプロキシ移行
- SQLite → PostgreSQL へのDB移行
- PM2 でのプロセス管理に統一
- WebUI (`app.devrelay.io`) に `/api/*`, `/ws/*` のリバースプロキシ追加
- **変更ファイル**:
  - `agents/*/src/services/config.ts` - serverUrl を `wss://devrelay.io/ws/agent` に変更
  - `agents/*/src/cli/commands/setup.ts` - ダッシュボード URL 変更
  - `agents/windows/package.json` - appId を `io.devrelay.agent` に変更
  - `apps/web/src/lib/api.ts` - API_BASE を `/api`（相対パス）に変更
  - `apps/web/vite.config.ts` - allowedHosts 変更
  - `apps/server/.env.example` - PostgreSQL 接続文字列に変更
  - `apps/server/src/routes/api.ts` - サービス管理を PM2 コマンドに変更
  - `/etc/caddy/Caddyfile` - `app.devrelay.io` に API/WS プロキシ追加

#### 56. ランディングページ + README 英語化 (2026-02-19)
- `devrelay.io` にアクセスしたときにランディングページを表示
- **ランディングページ**: `apps/landing/index.html`
  - ダークテーマ、ASCII アート風タイトル（各文字が異なるアクセントカラー）
  - Hero + Architecture 図 + Features + Demo + CTA
  - 単一 HTML ファイル（外部依存なし）
- **Caddyfile 変更**: `devrelay.io` のルーティングを変更
  - `/api/*`, `/ws/*`, `/health` → `localhost:3005`（バックエンド）
  - それ以外 → `apps/landing/` の静的ファイル配信
- **README 英語化**:
  - `README.md` → 英語版に書き換え
  - `README_JA.md` → 日本語版として新規作成（旧 README.md の内容を移動）
  - 相互リンク付き（`README_JA.md` は ISO 639-1 言語コードに準拠）
  - systemd の記述を PM2 に更新
- **主要ファイル**:
  - `apps/landing/index.html` - 新規作成
  - `/etc/caddy/Caddyfile` - ルーティング変更（`.devrelay-output/Caddyfile` 経由で適用）
  - `README.md` - 英語版に書き換え
  - `README_JA.md` - 新規作成（日本語版）

#### 57. トークンにサーバーURL埋め込み (2026-02-19)
- **目的**: セルフホスト環境でトークンを貼るだけで正しいサーバーに自動接続
- **トークンフォーマット**:
  - 新形式: `drl_<serverUrl_base64url>_<random64hex>`
  - 旧形式: `machine_<random64hex>`（後方互換のためサポート継続）
- **動作**:
  1. WebUI でマシン追加時、サーバーの Host ヘッダーから WebSocket URL を構築
  2. URL を Base64URL エンコードしてトークンに埋め込み
  3. Agent の `devrelay setup` でトークン入力時に URL を自動抽出
  4. 旧形式トークンの場合はデフォルト URL（`wss://devrelay.io/ws/agent`）を使用
- **Base64URL**: 標準 Base64 の `+` → `-`, `/` → `_`, パディング `=` を除去
- **主要ファイル**:
  - `packages/shared/src/token.ts` - `encodeToken()`, `decodeTokenUrl()`, `isNewFormatToken()`, `isLegacyToken()`
  - `packages/shared/src/index.ts` - token.ts エクスポート追加
  - `apps/server/src/routes/api.ts` - トークン生成を新フォーマットに変更
  - `agents/linux/src/cli/commands/setup.ts` - トークンからURL自動抽出
  - `agents/windows/src/cli/commands/setup.ts` - 同上

#### 58. devrelay-claude シンボリックリンクのフォールバック (2026-02-19)
- **問題**: `devrelay setup` 後に Claude Code をインストールすると、シンボリックリンクが存在せず ENOENT エラー
- **解決**: `resolveClaudePath()` 関数で段階的に解決
  1. `~/.devrelay/bin/devrelay-claude` が存在すればそのまま使用
  2. 存在しなければ `which claude` でフォールバック
  3. 見つかったらシンボリックリンクも自動作成（次回以降は高速に）
  4. claude が見つからない場合は明確なエラーメッセージ
- **主要ファイル**:
  - `agents/linux/src/services/ai-runner.ts` - `resolveClaudePath()` 関数追加

#### 59. Heartbeat DB バッチ更新 + machineName デフォルト変更 (2026-02-21)
- **Heartbeat DB バッチ更新**:
  - Agent の ping ごとに DB 更新していたのを、メモリ内 Map で管理し 60 秒ごとにバッチ書き込みに変更
  - `lastSeenMap` で最終確認時刻を保持、heartbeat monitor のループでまとめて flush
  - DB 負荷を大幅に削減（100 Agent で 200 writes/min → 100 writes/min）
- **machineName デフォルト変更**:
  - `os.hostname()` → `${os.hostname()}/{os.userInfo().username}` に変更
  - 1 Agent = 1 User モデルに対応（同一マシン上の複数ユーザーを区別）
- **主要ファイル**:
  - `apps/server/src/services/agent-manager.ts` - `lastSeenMap`、`handleAgentPing()` バッチ化、`startHeartbeatMonitor()` flush 追加
  - `agents/linux/src/services/config.ts` - machineName デフォルト変更
  - `agents/linux/src/cli/commands/setup.ts` - machineName デフォルト変更
  - `agents/windows/src/services/config.ts` - machineName デフォルト変更

#### 60. Agent ワンライナーインストール (2026-02-21)
- `curl | bash` 形式のワンライナーで Agent をインストール可能に
- **スクリプト**: `scripts/install-agent.sh`
  - 引数: `--token`（必須）、`--server`（オプション）
  - 処理: 依存チェック → clone → pnpm install → build → config.yaml 生成 → systemd サービス登録・起動
- **WebUI**: トークンモーダルにワンライナー表示を追加
  - トークン埋め込み済みのコマンドをコピー可能
- **使い方**:
  ```bash
  curl -fsSL https://raw.githubusercontent.com/murata1215/devrelay/main/scripts/install-agent.sh | bash -s -- --token YOUR_TOKEN
  ```
- **主要ファイル**:
  - `scripts/install-agent.sh` - ワンライナーインストールスクリプト（新規）
  - `apps/web/src/pages/MachinesPage.tsx` - トークンモーダルにワンライナー表示追加

#### 61. Machine→Agent 表記変更 + machineName スラッシュ区切り (2026-02-21)
- **machineName フォーマット変更**:
  - `hostname-username` → `hostname/username` に変更
  - ホスト名にハイフンがよく使われるため（例: `ubuntu-dev`）、スラッシュ区切りで明確に区別
  - 例: `ubuntu-dev/pixblog`、`ubuntu-prod/pixdraft`
- **WebUI 表記変更**（表示ラベルのみ、DB・API・変数名は変更なし）:
  - ナビゲーション: `Machines` → `Agents`
  - MachinesPage: タイトル・ボタン・モーダル全て `Machine` → `Agent`
  - DashboardPage: 統計カード `Machines` → `Agents`
- **Discord/Telegram メッセージ**:
  - `マシン` → `エージェント`（ユーザー向けメッセージ）
  - `Machine:` → `Agent:`（ステータス表示）
  - ヘルプテキスト: `マシン一覧` → `エージェント一覧`
- **変更しないもの**: ファイル名、URL パス (`/machines`)、API パス、DB モデル名、TypeScript 型名、変数名
- **主要ファイル**:
  - `agents/linux/src/services/config.ts` - machineName スラッシュ区切り
  - `agents/linux/src/cli/commands/setup.ts` - 同上 + ヘルプテキスト更新
  - `agents/windows/src/services/config.ts` - 同上
  - `scripts/install-agent.sh` - 同上 + 表記更新
  - `apps/web/src/components/Layout.tsx` - ナビ「Agents」
  - `apps/web/src/pages/MachinesPage.tsx` - 全ラベル「Agent」
  - `apps/web/src/pages/DashboardPage.tsx` - 統計カード「Agents」
  - `apps/server/src/services/command-handler.ts` - 日本語メッセージ「エージェント」
  - `apps/server/src/services/command-parser.ts` - ヘルプテキスト「エージェント一覧」

#### 62. ワンライナーインストール改善 (2026-02-21)
- **install-agent.sh の複数改善**:
  - **serverUrl 自動抽出**: `drl_` 形式トークンから Base64URL デコードでサーバーURL を自動取得
  - **projectsDirs に `/opt` 追加**: デフォルトスキャン対象にホームディレクトリと `/opt` を含める
  - **systemd 失敗時の nohup 自動起動**: D-Bus 未対応環境でも Agent を自動でバックグラウンド起動
  - **crontab @reboot 自動登録**: systemd 不可環境で OS 再起動後も自動起動
  - **メッセージ改善**: 黄色警告を削除、「nohup + crontab で起動します」とポジティブ表示
- **agents/linux/src/services/config.ts**: デフォルト projectsDirs に `/opt` を追加
- **主要ファイル**:
  - `scripts/install-agent.sh` - ワンライナーインストーラー全般改善
  - `agents/linux/src/services/config.ts` - デフォルト projectsDirs 変更

#### 63. Agent 追加 UX 改善 - 名前入力スキップ + 自動命名 (2026-02-21)
- **目的**: Agent 追加時の名前入力ステップを省略し、Agent 接続時に自動で hostname/username を設定
- **新フロー**:
  1. WebUI で「+ Add Agent」クリック → 即座にトークン＋ワンライナー表示（名前入力なし）
  2. サーバーが仮名（`agent-1`, `agent-2`, ...）を自動生成して DB に登録
  3. ユーザーがワンライナーを実行して Agent をインストール
  4. Agent 接続時、DB の名前が仮名（`agent-` で始まる）なら Agent の `machineName`（hostname/username）で上書き
  5. 手動設定した名前は上書きしない（ユーザー設定を尊重）
- **仮名の自動生成**: 同一ユーザーの `agent-N` を検索し、最大 N+1 で連番採番
- **重複防止**: 同名の Agent が既にある場合は仮名を維持
- **主要ファイル**:
  - `apps/web/src/pages/MachinesPage.tsx` - 名前入力モーダル削除、即座にトークン表示
  - `apps/web/src/lib/api.ts` - `machines.create()` の name パラメータを任意に
  - `apps/server/src/routes/api.ts` - POST /api/machines に仮名自動生成を追加
  - `apps/server/src/services/agent-manager.ts` - `handleAgentConnect()` に仮名→正式名の自動更新を追加

#### 64. Agent 再起動後のセッション継続修正 (2026-02-21)
- **問題**: Agent を `pm2 restart` で再起動すると、Discord からのメッセージに応答が返らなくなる
- **根本原因（4つの問題）**:
  1. **Race Condition**: 旧 WebSocket の `close` イベントが新接続の後に遅延発火し、`clearSessionsForMachine()` で復元済みセッションを破壊
  2. **sessionInfoMap 消失**: Agent 再起動後、サーバーが `server:session:start` を送らず直接 `server:ai:prompt` を送るため、Agent 側で `sessionInfoMap` が空で処理不能
  3. **userId 不整合**: セッション再開始コードで `context.userId`（Discord プラットフォーム ID）を `createSession()` に渡しており、DB の `User.id`（CUID 形式）との外部キー制約違反
  4. **二重セッション作成**: 自動再接続（`handleProjectConnect`）後に `isAgentRestarted()` フラグがクリアされず、`handleAiPrompt()` で再度セッション作成
- **修正内容**:
  - `handleAgentDisconnect()`: 切断された WebSocket が現在の接続と同一か判定し、stale 接続の切断をスキップ
  - `handleAgentConnect()`: `needsSessionRestart` Set に machineId を記録
  - `handleAiPrompt()` / `handleExec()`: Agent 再接続フラグがある場合、新セッション作成 + `server:session:start` 再送してからプロンプト送信
  - `createSession()` に渡す userId を `oldSession.userId` に修正
  - `handleProjectConnect()` で `clearAgentRestarted()` を呼び二重作成を防止
- **主要ファイル**:
  - `apps/server/src/services/agent-manager.ts` - stale 接続判定、`needsSessionRestart` Set、`isAgentRestarted()` / `clearAgentRestarted()` API
  - `apps/server/src/services/command-handler.ts` - セッション再開始ロジック、userId 修正、フラグクリア

#### 65. ワンライナーインストーラー依存チェック改善 (2026-02-21)
- **問題**: 依存ツール不足時に1つ目で `exit 1` して止まるため、全ての不足を把握できない
- **改善内容**:
  - 全依存（Node.js 20+, git, pnpm）をまとめてチェックし、不足分を全て表示してから終了
  - 各ツールにインストール方法のワンライナーを案内
    - Node.js: `curl -fsSL https://fnm.vercel.app/install | bash && fnm install 20`
    - git: `sudo apt install git` または `sudo yum install git`
    - pnpm: `npm install -g pnpm`
  - pnpm の自動インストール（`npm install -g pnpm` / `corepack`）を廃止 → 事前チェックに変更
- **主要ファイル**:
  - `scripts/install-agent.sh` - Step 1 依存チェック全面改善、Step 3 自動インストール削除

#### 66. Windows CLI Agent - クロスプラットフォーム化 (2026-02-21)
- **目的**: Linux Agent (`agents/linux/`) を Windows でも動作するクロスプラットフォームコードベースに拡張
- **方針**: 新しいディレクトリを作らず、既存 `agents/linux/` に `process.platform === 'win32'` 分岐を追加
- **パッケージリネーム**: `@devrelay/agent-linux` → `@devrelay/agent`
- **主な変更**:
  - **config.ts**: Windows は `%APPDATA%\devrelay`、Linux は `~/.devrelay`。`getBinDir()` 追加
  - **ai-runner.ts**: `resolveClaudePath()` が Windows `.cmd` ラッパー / Linux シンボリックリンクを自動作成。`shell: true`（Windows）、PATH区切り `;`/`:` 分岐
  - **index.ts**: `ensureDevrelaySymlinks()` が Windows `.cmd` / Linux symlink を切り替え
  - **setup.ts**: Windows はタスクスケジューラ (`schtasks`)、Linux は systemd。`.cmd` バッチファイルラッパー作成
  - **uninstall.ts**: Windows はタスクスケジューラ削除 + `taskkill`、Linux は systemd 停止
  - **status.ts**: Windows は `schtasks /Query` + `tasklist`、Linux は `systemctl`
  - **logs.ts**: Windows は `PowerShell Get-Content -Tail -Wait`、Linux は `tail -f`
  - **cli/index.ts**: `config` コマンドが `getConfigDir()` 使用、Windows デフォルトエディタ `notepad`
- **PowerShell ワンライナーインストーラー**: `scripts/install-agent.ps1`
  - `$env:DEVRELAY_TOKEN="..."; irm https://raw.githubusercontent.com/.../install-agent.ps1 | iex`
  - 依存チェック（Node.js 20+, git, pnpm）、`%APPDATA%\devrelay\agent\` にクローン・ビルド
  - `drl_` トークンから Base64URL デコードでサーバーURL 自動抽出
  - タスクスケジューラ登録 + バックグラウンド起動
- **WebUI**: トークンモーダルに Linux / Windows タブ切り替え追加
  - Linux タブ: `curl | bash` ワンライナー
  - Windows タブ: PowerShell ワンライナー
- **主要ファイル**:
  - `agents/linux/src/services/config.ts` - OS 別パス、`getConfigDir()`, `getBinDir()`, `getDefaultProjectsDirs()`
  - `agents/linux/src/services/agent-state.ts` - `getConfigDir()` インポートに変更
  - `agents/linux/src/services/ai-runner.ts` - `resolveClaudePath()` クロスプラットフォーム化
  - `agents/linux/src/index.ts` - `ensureDevrelaySymlinks()` クロスプラットフォーム化
  - `agents/linux/src/cli/commands/setup.ts` - タスクスケジューラ対応
  - `agents/linux/src/cli/commands/uninstall.ts` - Windows クリーンアップ
  - `agents/linux/src/cli/commands/status.ts` - Windows ステータス確認
  - `agents/linux/src/cli/commands/logs.ts` - Windows ログ表示
  - `agents/linux/src/cli/index.ts` - `getConfigDir()` 使用
  - `agents/linux/package.json` - `@devrelay/agent-linux` → `@devrelay/agent`
  - `package.json`（ルート）- filter 名更新
  - `scripts/install-agent.sh` - filter 名更新
  - `scripts/install-agent.ps1` - 新規 PowerShell インストーラー
  - `apps/web/src/pages/MachinesPage.tsx` - OS タブ切り替え

#### 67. PowerShell インストーラー ExecutionPolicy 自動設定 + pnpm 自動インストール (2026-02-21)
- **問題**: Windows デフォルトの ExecutionPolicy `Restricted` では `npm.ps1`/`pnpm.ps1` 等の PowerShell ラッパースクリプトがブロックされる
  - `irm ... | iex` 自体は文字列評価なので動作するが、スクリプト内で呼ぶ `npm`/`pnpm` コマンドが失敗
- **解決策1: ExecutionPolicy 自動設定**:
  - インストーラー冒頭で `Set-ExecutionPolicy RemoteSigned -Scope CurrentUser -Force` を自動実行
  - 現在のポリシーが `Restricted` または `Undefined` の場合のみ変更
  - `-Scope CurrentUser` なので管理者権限不要
  - `iex` 内から実行可能なので、ユーザーの手動操作は不要
- **解決策2: pnpm 自動インストール**:
  - pnpm が未インストールの場合、`cmd /c "npm install -g pnpm"` で自動インストール
  - `cmd /c` 経由で `npm.cmd` を直接呼ぶことで `.ps1` ラッパー問題も回避
  - Node.js がある場合のみ試行、失敗時は従来通りエラー表示
- **主要ファイル**:
  - `scripts/install-agent.ps1` - ExecutionPolicy 自動設定（冒頭）、pnpm 自動インストール（Step 1）

#### 68. Agent 設定モーダル + アンインストール用ワンライナー (2026-02-21)
- **目的**: Agent 作成直後しか表示されなかったトークンモーダルを、既存 Agent からも開けるようにする
- **Agent 設定モーダル**:
  - Agent 一覧でAgent 名をクリック → API でトークン取得 → 設定モーダル表示
  - Token 表示 + Copy
  - Quick Install（Linux/Windows タブ切り替え）+ Copy
  - Uninstall（`<details>` で折りたたみ、OS タブ連動）+ Copy
- **トークン取得 API**:
  - `GET /api/machines/:id/token` エンドポイント追加
  - ユーザーが所有するマシンのトークンのみ返す
- **アンインストールコマンド**:
  - Linux: `sudo systemctl stop devrelay-agent; ... rm -rf ~/.devrelay`
  - Windows: `Get-Process node ... | Stop-Process -Force; Remove-Item ... -Recurse -Force`
- **共通コンポーネント化**: `OsTabButtons`, `CommandBlock` を作成直後モーダルと設定モーダルで共有
- **主要ファイル**:
  - `apps/server/src/routes/api.ts` - `GET /api/machines/:id/token` エンドポイント
  - `apps/web/src/lib/api.ts` - `machines.getToken()` メソッド追加
  - `apps/web/src/pages/MachinesPage.tsx` - Agent 設定モーダル、アンインストールコマンド、共通コンポーネント

#### 69. ワンライナーインストーラー プロキシ対応 (2026-02-21)
- **目的**: プロキシ環境でもワンライナーだけで Agent セットアップを完了できるようにする
- **対話プロンプト方式**: インストール途中で「プロキシを使用しますか？」と聞き、必要なら URL を入力させる
- **Linux (`scripts/install-agent.sh`)**:
  - `--proxy URL` 引数追加（指定済みならプロンプトスキップ）
  - 依存チェック後に対話プロンプト: `read ... < /dev/tty` で `curl | bash` でも入力可能
  - config.yaml の新規作成・既存更新の両方で `proxy:` セクション対応
  - 完了メッセージにプロキシ URL 表示
- **Windows (`scripts/install-agent.ps1`)**:
  - `$env:DEVRELAY_PROXY` 環境変数で事前指定可能（指定済みならプロンプトスキップ）
  - 依存チェック後に `Read-Host` で対話プロンプト（`irm | iex` 中でもコンソールから読み取れる）
  - config.yaml の新規作成・既存更新の両方で `proxy:` セクション対応
  - 完了メッセージにプロキシ URL 表示、`$env:DEVRELAY_PROXY` クリーンアップ
- **プロキシ環境変数の自動設定**:
  - プロキシ URL 入力後、`HTTP_PROXY` / `HTTPS_PROXY` 環境変数を自動セット
  - `git clone`, `pnpm install`, Electron バイナリダウンロード等が全てプロキシ経由に
  - 問題: config.yaml にのみ書き込み、環境変数未設定だと `pnpm install` がプロキシを通さず ECONNRESET で失敗していた
- **pnpm 自動インストール後の PATH リフレッシュ**:
  - `npm install -g pnpm` 成功後に `$env:Path` をレジストリから再読み込み
  - 問題: PowerShell が PATH をキャッシュするため、インストール直後の `Get-Command pnpm` が失敗していた
- **WebUI (`apps/web/src/pages/MachinesPage.tsx`)**:
  - 作成直後モーダル・設定モーダルのヒントテキストにプロキシ対応の案内追加
- **使用例**:
  ```bash
  # Linux: 対話的（インストール中にプロンプトが表示される）
  curl -fsSL ... | bash -s -- --token YOUR_TOKEN

  # Linux: 非対話（CI/CD 向け、プロンプトスキップ）
  curl -fsSL ... | bash -s -- --token YOUR_TOKEN --proxy http://proxy:8080

  # Windows: 対話的
  $env:DEVRELAY_TOKEN="YOUR_TOKEN"; irm ... | iex

  # Windows: 非対話
  $env:DEVRELAY_TOKEN="YOUR_TOKEN"; $env:DEVRELAY_PROXY="http://proxy:8080"; irm ... | iex
  ```
- **`--ignore-scripts` によるビルド改善**:
  - `pnpm install` に `--ignore-scripts` フラグを追加（Linux / Windows 共通）
  - Electron postinstall（GitHub からバイナリダウンロード）をスキップ
  - CLI Agent は Electron を一切使わないため、postinstall スキップによる影響なし
  - 企業ネットワークでの `ECONNRESET` → `ELIFECYCLE` → `tsc` 不在の連鎖障害を回避
- **再インストール時の既存プロセス自動停止**:
  - インストーラーの Step 6（Agent 起動）で、既存の Agent プロセスを自動停止してから新プロセスを起動
  - Windows: `Get-Process node | Where-Object { $_.CommandLine -like '*devrelay*' } | Stop-Process`
  - Linux（nohup パス）: `pgrep -f "node.*devrelay.*index.js"` → `kill`
  - systemd パスは `systemctl --user restart` で元々対応済み
- **主要ファイル**:
  - `scripts/install-agent.sh` - `--proxy` 引数パース、対話プロンプト、config.yaml プロキシ書き込み、`--ignore-scripts`、既存プロセス停止
  - `scripts/install-agent.ps1` - `$env:DEVRELAY_PROXY` 読み取り、対話プロンプト、config.yaml プロキシ書き込み、`--ignore-scripts`、既存プロセス停止
  - `apps/web/src/pages/MachinesPage.tsx` - プロキシヒントテキスト追加

#### 70. Linux インストーラー Node.js + pnpm 自動インストール (2026-02-21)
- **目的**: Node.js 未インストールの Linux マシンでもワンライナーだけで Agent セットアップを完了できるようにする
- **問題**: 従来は「fnm でインストールしてください」と案内して終了していたが、fnm 自体が `unzip` を要求し、最小構成 Linux には `unzip` もないためインストールに辿り着けない
- **解決策: Node.js 公式バイナリ直接ダウンロード**:
  - `~/.devrelay/node/` に Node.js 20 LTS（v20.20.0）バイナリを展開
  - アーキテクチャ自動検出: `uname -m` → x64 / arm64 / armv7l
  - `curl` + `tar` のみ使用（`sudo` 不要、`unzip` 不要）
  - PATH の先頭に `~/.devrelay/node/bin` を追加
- **pnpm 自動インストール**: `npm install -g pnpm`（npm は Node.js に同梱）
- **git のみハード依存**: git だけは従来通り必須前提条件として残す
- **依存チェックフローの変更**:
  - 変更前: Node.js なし → エラー表示 → 終了、pnpm なし → エラー表示 → 終了
  - 変更後: Node.js なし → 自動ダウンロード → 続行、pnpm なし → `npm install -g pnpm` → 続行
- **主要ファイル**:
  - `scripts/install-agent.sh` - Step 1 の依存チェックを自動インストールに全面改修

#### 71. AI実行エラーのハンドリング改善 (2026-02-21)
- **問題**: Claude Code 未インストールの Agent にプロンプトを送ると、`resolveClaudePath()` の例外がキャッチされず Node.js プロセスがクラッシュ → Agent が OFFLINE になる
- **解決策1: try/catch 追加**:
  - `handleAiPrompt()` 内の `sendPromptToAi()` + リトライ処理全体を `try/catch` で囲む
  - `catch` ブロックでエラーメッセージを `agent:ai:output`（`isComplete: true`）で Discord/Telegram に送信
  - Agent プロセスはクラッシュせず ONLINE のまま維持される
- **解決策2: エラーメッセージ更新**:
  - `resolveClaudePath()` のインストール案内に Linux/Windows 両方のコマンドとセットアップガイド URL を追加
- **表示例**（Discord/Telegram）:
  ```
  ❌ エラー: Claude Code が見つかりません。以下を確認してください:
    セットアップガイド: https://code.claude.com/docs/ja/setup
    Linux:   curl -fsSL https://claude.ai/install.sh | bash
    Windows: irm https://claude.ai/install.ps1 | iex
    インストール後、Agent を再起動してください
  ```
- **主要ファイル**:
  - `agents/linux/src/services/connection.ts` - `handleAiPrompt()` に try/catch 追加
  - `agents/linux/src/services/ai-runner.ts` - `resolveClaudePath()` エラーメッセージ変更
- **Linux インストーラー追加修正**:
  - **nohup stdin fix**: `curl|bash` で nohup 起動時に `< /dev/null` を追加（バックグラウンドプロセスが stdin を消費してスクリプト後半が実行されない問題を修正）
  - **pgrep パターン修正**: `node.*devrelay.*index.js` → `\.devrelay.*index\.js` に変更（`~/.devrelay/node/bin/node agents/linux/dist/index.js` のように node パスに devrelay が含まれる場合にマッチしなかった問題を修正）
  - **kill || true**: `set -e` 環境下で kill 失敗時にスクリプトが停止しないように `|| true` を追加
  - **node 絶対パス使用**: nohup/crontab で `node` → `$(which node)` の絶対パスを使用（`~/.devrelay/node/` にインストールされた Node.js が PATH にない環境で `Exit 127` になる問題を修正）
  - **crontab/再起動コマンドも絶対パス化**: `dist/index.js` → `$AGENT_DIR/agents/linux/dist/index.js` に変更
- **Windows インストーラー追加修正**:
  - **プロセス検出を Get-CimInstance に変更**: `Get-Process` では VBS→CMD→node の間接起動時に `CommandLine` が空になるため、`Get-CimInstance Win32_Process` を使用して WMI 経由でフルコマンドラインを取得
  - WebUI アンインストールコマンドも同様に修正
- **主要ファイル（追加修正）**:
  - `scripts/install-agent.sh` - nohup stdin fix、pgrep パターン修正、kill || true、node 絶対パス
  - `scripts/install-agent.ps1` - Get-CimInstance によるプロセス検出
  - `apps/web/src/pages/MachinesPage.tsx` - アンインストールコマンド修正

#### 72. インストール時のトークン事前検証 (2026-02-22)
- **目的**: 別のマシン用のトークンを誤って使ってインストールするのを防止
- **問題**: マシンAのトークンでマシンBにインストールすると、DBにマシンAの名前で2つ目のエントリが作成されてしまう
- **解決策: インストール時のサーバー問い合わせ**:
  1. パブリック API `POST /api/public/validate-token` を新設（認証不要）
  2. インストーラーがビルド前にトークンを検証
  3. トークンのマシン名が仮名（`agent-*`）でなく、現在の `hostname/username` と異なれば中断
  4. `--force`（Linux）/ `$env:DEVRELAY_FORCE`（Windows）で強制続行可能
- **API レスポンス**:
  ```json
  { "valid": true, "provisional": false, "machineName": "mouse01/user01" }
  ```
- **インストーラーの判定ロジック**:
  - `valid: false` → 無効なトークン → 中断
  - `provisional: true` → 仮名（新規Agent）→ 検証スキップ、続行
  - `machineName !== hostname/username` → 別マシン用トークン → 中断（`--force` で回避）
- **主要ファイル**:
  - `apps/server/src/routes/public-api.ts` - **新規**: パブリック API エンドポイント
  - `apps/server/src/index.ts` - publicApiRoutes の登録
  - `scripts/install-agent.sh` - `--force` フラグ、トークン検証ステップ追加
  - `scripts/install-agent.ps1` - `$env:DEVRELAY_FORCE`、トークン検証ステップ追加

#### 73. サーバー接続不可時のインストール停止 (2026-02-22)
- **目的**: プロキシ設定ミスなどでサーバーに接続できない場合、インストールを中断して原因を明示
- **変更前**: トークン検証 API に接続できない場合は「スキップして続行」
- **変更後**: 接続不可 → エラーメッセージ表示 → インストール停止
- **エラーメッセージ**: プロキシ設定がある場合はプロキシ URL も表示し、設定ミスの診断を支援
- **主要ファイル**:
  - `scripts/install-agent.sh` - サーバー接続エラー時の停止処理
  - `scripts/install-agent.ps1` - 同上

#### 74. Windows アンインストールコマンド修正 (2026-02-22)
- **問題**: プロセス kill 直後にファイル削除すると「file in use」エラー
- **原因**: `Stop-Process -Force` 後もプロセス終了に時間がかかり、ファイルロックが残る
- **解決**: `Start-Sleep -Seconds 2` をプロセス kill と `Remove-Item` の間に追加
- **修正箇所**: WebUI Agent 設定モーダルのアンインストールコマンド
- **主要ファイル**:
  - `apps/web/src/pages/MachinesPage.tsx` - Windows アンインストールコマンドに `Start-Sleep` 追加

#### 75. Linux インストーラー nohup 起動パスの pgrep 修正 (2026-02-22)
- **問題**: nohup + crontab パスの Step 6 で、既存プロセス検出の `pgrep` がマッチなし（終了コード 1）を返した時に `set -e` によりスクリプトが即座に終了。nohup 起動・crontab 登録・完了メッセージが一切表示されない
- **原因**: `EXISTING_PID=$(pgrep ...)` で `pgrep` がマッチなしの場合に終了コード 1 を返し、`set -e` がスクリプトを中断
- **解決**: `pgrep` コマンドに `|| true` を追加して、マッチなしでも終了コード 0 を返すように修正
- **変更前**: `EXISTING_PID=$(pgrep -u "$(whoami)" -f "\.devrelay.*index\.js" 2>/dev/null)`
- **変更後**: `EXISTING_PID=$(pgrep -u "$(whoami)" -f "\.devrelay.*index\.js" 2>/dev/null || true)`
- **主要ファイル**:
  - `scripts/install-agent.sh` - Step 6 の pgrep に `|| true` 追加

#### 76. WebUI に Agent 管理コマンド表示 (2026-02-22)
- **目的**: インストール後にターミナルに表示される管理コマンド（ログ確認、停止、再起動など）を WebUI から確認できるようにする
- **問題**: ターミナルを閉じるとコマンドが見えなくなる。コマンドにはマシン依存のパスが含まれる
- **アプローチ**: Agent が `agent:connect` 時に環境固有の管理コマンドを生成 → DB に JSON 保存 → WebUI で表示
- **環境自動検出**:
  - **systemd**: `systemctl --user is-enabled devrelay-agent` で判定
  - **PM2**: `process.env.pm_id` の存在で判定。`process.env.name` でプロセス名を取得
  - **nohup**: 上記以外のフォールバック。`process.execPath` と `import.meta.url` で絶対パスを取得
  - **Windows**: Startup フォルダの VBS ランチャー有無で自動起動解除コマンドを制御
- **DB スキーマ**: Machine モデルに `managementInfo Json?` フィールドを追加
- **WebUI**: Agent 設定モーダルに Management Commands セクションを追加
  - 各コマンドにラベル + コード表示 + Copy ボタン
  - Agent 未接続の場合は「Agent が接続すると管理コマンドが表示されます」のフォールバック
  - OS 種別とインストール方式を表示（例: `Linux / pm2`）
- **後方互換性**: `managementInfo` は全てオプショナル。旧バージョン Agent は送信しない → DB は null → WebUI はフォールバック表示
- **主要ファイル**:
  - `packages/shared/src/types.ts` - `ManagementInfo`, `ManagementCommand` 型追加、`AgentConnectPayload` に `managementInfo?` 追加
  - `apps/server/prisma/schema.prisma` - Machine に `managementInfo Json?` 追加
  - `agents/linux/src/services/management-info.ts` - **新規**: 環境検出 + コマンド生成（systemd/PM2/nohup/Windows）
  - `agents/linux/src/services/connection.ts` - `agent:connect` に `managementInfo` を含めて送信
  - `apps/server/src/services/agent-manager.ts` - `handleAgentConnect()` で managementInfo を DB 保存
  - `apps/server/src/routes/api.ts` - GET /api/machines レスポンスに `managementInfo` 追加
  - `apps/web/src/lib/api.ts` - `ManagementInfo` / `ManagementCommand` 型、`Machine` に追加
  - `apps/web/src/pages/MachinesPage.tsx` - Agent 設定モーダルに Management Commands セクション追加

#### 77. 再インストール時に serverUrl も更新 (2026-02-22)
- **問題**: 既存の `config.yaml` がある環境でインストーラーを再実行すると、トークンのみ更新され `serverUrl` が古いまま残る
- **発見経緯**: `ribbon-re.jp` → `devrelay.io` のサーバー移行後、Windows Electron Agent が古い URL で接続を試みて失敗
- **原因**: `install-agent.sh` と `install-agent.ps1` の Step 4 で、既存 config.yaml がある場合に `token` のみ書き換え、`serverUrl` は放置していた
- **解決策**: 既存 config.yaml の更新処理に `serverUrl` の書き換えを追加
  - `drl_` 形式トークンから抽出した URL、またはデフォルト `wss://devrelay.io/ws/agent` で上書き
- **主要ファイル**:
  - `scripts/install-agent.sh` - Step 4 に `serverUrl` の sed 置換を追加
  - `scripts/install-agent.ps1` - Step 4 に `serverUrl` の正規表現置換を追加

#### 78. Machine Hostname Alias（表示名エイリアス）(2026-02-23)
- **目的**: ホスト名ベースのエイリアスで Agent の表示名を変更可能にする
- **例**: `x220-158-18-103/pixblog` → `ubuntu-prod/pixblog` のように分かりやすい名前で表示
- **要件**: 「１個設定すれば他に反映」- 同じホスト名を持つ全 Agent に一括適用
- **DB スキーマ**: Machine モデルに `displayName String?` フィールドを追加
  - マイグレーション: `20260222130228_add_machine_display_name`
- **表示名の計算**: `displayName ?? name`（displayName が設定されていれば displayName、なければ name）
- **ホスト名レベルエイリアス**:
  - `PUT /api/machines/hostname-alias` で `{ hostname, alias }` を送信
  - 同じホスト名の全 Agent の displayName を一括更新
  - 例: hostname=`x220` + alias=`ubuntu-prod` → `x220/user1` は `ubuntu-prod/user1` に
  - alias を空にすると displayName を null に戻す（元の名前に復帰）
- **自動計算**: 新しい Agent 接続時、兄弟マシンの displayName からエイリアスを自動計算
  - 例: `x220/user1` に `ubuntu-prod/user1` が設定済み → `x220/user2` 接続時に `ubuntu-prod/user2` を自動設定
- **表示更新箇所**: Discord/Telegram メッセージ、WebUI の全ページ（約15箇所）
  - `handleMachineList`, `handleMachineConnect`, `handleProjectConnect`, `handleContinue`, `handleExec`, `handleSession`, `handleAiPrompt`, `handleRecent`, `handleRecentConnect` 等
- **WebUI**: Agent 設定モーダルに Hostname Alias 入力フィールドを追加
  - 元のホスト名を表示、エイリアスを入力して Save
  - エイリアス設定済みの場合は元の名前を小さく表示
- **主要ファイル**:
  - `apps/server/prisma/schema.prisma` - Machine に `displayName String?` 追加
  - `packages/shared/src/types.ts` - Machine に `displayName?: string | null` 追加
  - `apps/server/src/routes/api.ts` - `PUT /api/machines/hostname-alias`、各 GET に displayName 追加
  - `apps/server/src/services/agent-manager.ts` - 自動計算ロジック、`getMachineDisplayName()` ヘルパー
  - `apps/server/src/services/command-handler.ts` - 全表示箇所で `displayName ?? name` 使用
  - `apps/server/src/services/session-manager.ts` - `getActiveSessions()` に `machineDisplayName` 追加
  - `apps/web/src/lib/api.ts` - `displayName` 型追加、`machines.setHostnameAlias()` メソッド
  - `apps/web/src/pages/MachinesPage.tsx` - エイリアス編集 UI
  - `apps/web/src/pages/ProjectsPage.tsx` - 表示名対応
  - `apps/web/src/pages/DashboardPage.tsx` - 表示名対応

#### 79. machineName 旧形式からの自動マイグレーション (2026-02-23)
- **問題**: 再インストール時に `config.yaml` の `machineName` が旧形式（hostname のみ、`/username` なし）のまま残り、Agent が旧形式の名前でサーバーに接続する
- **発見経緯**: WebUI で `agent-1` → `DESKTOP-Q43QT7L` になるべきところが `/fwjg2` なしで表示された
- **原因**: インストーラーが既存 `config.yaml` の `token` と `serverUrl` のみ更新し、`machineName` を更新していなかった
- **修正1: サーバー側自動マイグレーション** (`agent-manager.ts`):
  - `handleAgentConnect()` の名前更新条件を拡張
  - 従来: `agent-` で始まる仮名のみ更新
  - 追加: Agent が `hostname/username` で接続し、DB の名前が hostname 部分と一致する場合も更新
  - 例: DB `DESKTOP-Q43QT7L` + Agent `DESKTOP-Q43QT7L/fwjg2` → 自動的に `DESKTOP-Q43QT7L/fwjg2` に更新
  - ユーザーが手動で別名を設定した場合は hostname が一致しないため上書きしない
- **修正2: インストーラーで machineName も更新** (`install-agent.sh` / `install-agent.ps1`):
  - 既存 `config.yaml` の更新時に `machineName` も最新の `hostname/username` 形式に書き換え
  - #77 の `serverUrl` 更新と同じパターンで `machineName` も追加
- **主要ファイル**:
  - `apps/server/src/services/agent-manager.ts` - 名前更新条件の拡張（`isProvisional || isOldFormat`）
  - `scripts/install-agent.sh` - Step 4 に machineName の sed 置換を追加
  - `scripts/install-agent.ps1` - Step 4 に machineName の正規表現置換を追加

#### 80. Message Usage Data Storage (2026-02-27)
- **目的**: AI 実行ごとのトークン使用量をDBに保存し、後から分析・表示できるようにする
- **DB スキーマ**: Message モデルに `usageData Json?` フィールドを追加
  - マイグレーション: `20260226213926_add_message_usage_data`
- **保存データ**:
  ```json
  {
    "usage": {
      "input_tokens": 12345,
      "output_tokens": 678,
      "cache_read_input_tokens": 9000,
      "cache_creation_input_tokens": 500
    },
    "modelUsage": { "contextWindow": 200000 },
    "duration_ms": 15000,
    "model": "claude-opus-4-6"
  }
  ```
- **実装**: Claude Code の `result` メッセージの JSON から usage 情報を抽出、DB に保存
- **主要ファイル**:
  - `apps/server/prisma/schema.prisma` - Message に `usageData Json?` 追加
  - `agents/linux/src/services/output-parser.ts` - `usageData` 抽出ロジック追加
  - `apps/server/src/services/agent-manager.ts` - `handleAiOutput()` で usageData を DB 保存

#### 81. Conversations ページ（使用量分析）(2026-02-27)
- **目的**: 全 AI 会話を一覧表示し、トークン使用量を可視化
- **新ページ**: `apps/web/src/pages/ConversationsPage.tsx`
- **API エンドポイント**: `GET /api/conversations?offset=0&limit=50`
  - ユーザー→AI のメッセージペアをフラットに一覧化
  - `usageData` のある AI メッセージのみ対象
  - N+1 回避: バッチフェッチ＋メモリ内ジョイン
- **UI 機能**:
  - **デスクトップ**: テーブル形式（日付、プロジェクト、ユーザーメッセージ、AI応答、モデル、実行時間、トークン数）
  - **モバイル**: カード形式
  - **展開表示**: 行クリックで詳細表示（フルメッセージ、トークン内訳: input/output/cache read/cache creation）
  - **ページネーション**: 50件ごと、prev/next ナビゲーション
  - **フォーマット**: トークン数を「20.0K」形式、実行時間を「5.2s」/「1.5m」形式、モデル名を短縮
- **主要ファイル**:
  - `apps/web/src/pages/ConversationsPage.tsx` - 新規ページ
  - `apps/web/src/App.tsx` - `/conversations` ルート追加
  - `apps/web/src/components/Layout.tsx` - ナビゲーションに追加
  - `apps/web/src/lib/api.ts` - `ConversationItem`, `ConversationsResponse` 型、`conversations.list()` メソッド
  - `apps/server/src/routes/api.ts` - Conversations API 実装

#### 82. BuildLog（ビルド履歴）(2026-02-27)
- **目的**: `exec` コマンド実行ごとにビルド履歴を自動記録
- **DB スキーマ**: 新モデル `BuildLog` を追加
  - マイグレーション: `20260226225852_add_build_log`
  - フィールド: `buildNumber`（プロジェクトスコープの連番）、`projectName`、`summary`、`prompt`
  - 外部キー: Project, Machine, Session, User
  - ユニーク制約: `(projectName, buildNumber)`
- **自動採番**: トランザクション内で `buildNumber` をインクリメント、リトライ 3 回
- **サマリー生成**:
  - 即時: 出力の先頭200文字をフォールバック要約として保存
  - 非同期: AI で要約生成後に DB 更新（fire-and-forget パターン）
- **API エンドポイント**: `GET /api/projects/:projectId/builds`（最大50件）
- **主要ファイル**:
  - `apps/server/prisma/schema.prisma` - BuildLog モデル
  - `apps/server/src/services/agent-manager.ts` - `createBuildLog()`, `updateBuildLogSummaryAsync()`
  - `apps/server/src/routes/api.ts` - builds API

#### 83. Projects ページ LATEST BUILD 表示 + BuildHistoryModal (2026-02-27)
- **目的**: Projects 一覧で直近のビルド情報を表示、クリックでビルド履歴を確認
- **変更内容**:
  - LAST USED 列 → LATEST BUILD 列に変更
  - 最新ビルドの番号・サマリー・日時を表示
  - プロジェクト名クリック → BuildHistoryModal を表示
- **BuildHistoryModal**:
  - ビルド一覧（番号、日時、Agent 名、サマリー）
  - 各ビルドの展開/折りたたみ（サマリー全文表示）
  - モバイル対応
- **API 拡張**: `GET /api/projects` のレスポンスに `latestBuild` を追加
  - `distinct: ['projectId']` + `orderBy: { buildNumber: 'desc' }` で N+1 回避
- **主要ファイル**:
  - `apps/web/src/pages/ProjectsPage.tsx` - LATEST BUILD 列、BuildHistoryModal
  - `apps/web/src/lib/api.ts` - `BuildLog` 型、`projects.getBuildLogs()` メソッド
  - `apps/server/src/routes/api.ts` - latestBuild 追加、builds API

#### 84. マルチプロバイダー AI キー管理 + BuildLog AI 要約 (2026-02-27)
- **目的**: OpenAI / Anthropic / Gemini の 3 社 API キーを WebUI で登録し、機能ごとにプロバイダーを選択可能にする
- **API キー管理**:
  - WebUI Settings に 3 つの API キー入力欄（OpenAI, Anthropic, Gemini）
  - 全キー AES-256-CBC 暗号化で DB 保存（既存の暗号化パターンを踏襲）
  - キーのマスク表示（`sk-***...abc`）
- **プロバイダー選択**:
  - 「Build Summary Provider」: ビルド要約に使う AI を選択
  - 「Chat AI Provider」: 自然言語コマンド解析に使う AI を選択
  - プロバイダー変更は即時保存（`onChange`）
- **対応モデル**:
  - OpenAI: `gpt-4o-mini`
  - Anthropic: `claude-haiku-4-5-20251001`
  - Gemini: `gemini-2.0-flash`
- **BuildLog AI 要約**:
  - `build-summarizer.ts`: マルチプロバイダー対応の要約サービス（新規）
  - システムプロンプト: 出力から1-2文の日本語要約を生成（200文字制限）
  - `execPrompt`（exec 時のカスタムプロンプト）を追加コンテキストとして利用
  - 入力上限 8000 文字で切り詰め
- **自然言語コマンド解析の拡張**:
  - `natural-language-parser.ts` を OpenAI 固定からマルチプロバイダー対応に全面書き換え
  - `parseWithOpenAI()`, `parseWithAnthropic()`, `parseWithGemini()` の 3 関数
  - 後方互換: `CHAT_AI_PROVIDER` 未設定 → OpenAI キーがあれば OpenAI を使用
- **Agent 側変更**: `execPrompt` の伝搬
  - `handleConversationExec()` で exec 時のプロンプトを `handleAiPrompt()` に渡す
  - `agent:ai:output` ペイロードに `execPrompt` を含めてサーバーに送信
  - サーバーが AI 要約時にコンテキストとして利用
- **SDK 追加**: `@anthropic-ai/sdk`, `@google/generative-ai`
- **主要ファイル**:
  - `packages/shared/src/types.ts` - `AiProvider` 型追加、`AiOutputPayload` に `execPrompt` 追加
  - `apps/server/package.json` - Anthropic / Gemini SDK 追加
  - `apps/server/src/services/user-settings.ts` - SettingKeys 拡張、`getApiKeyForBuildSummary()`, `getApiKeyForChatAi()` ヘルパー
  - `apps/server/src/services/build-summarizer.ts` - **新規**: マルチプロバイダー AI 要約サービス
  - `apps/server/src/services/agent-manager.ts` - fire-and-forget AI 要約呼び出し
  - `apps/server/src/services/natural-language-parser.ts` - マルチプロバイダー NLP 対応に全面書き換え
  - `agents/linux/src/services/connection.ts` - `execPrompt` 伝搬
  - `apps/server/src/routes/api.ts` - `gemini_api_key` マスク処理
  - `apps/web/src/pages/SettingsPage.tsx` - API キー 3 欄 + プロバイダー選択 2 つ

#### 85. Projects ページ Latest Build 降順ソート (2026-02-27)
- **目的**: Projects 一覧を最近ビルドしたプロジェクト順に表示
- **変更前**: `lastUsedAt` の降順（サーバー側ソート）
- **変更後**: `latestBuild.createdAt` の降順（クライアント側ソート）
- **ソートルール**:
  - latestBuild がある → `createdAt` の新しい順
  - latestBuild がない → 末尾に配置
- **主要ファイル**:
  - `apps/web/src/pages/ProjectsPage.tsx` - `projects.list()` の結果を `latestBuild.createdAt` でソート

#### 86. DevRelay Agreement v4 + CLAUDE.md マイグレーション

CLAUDE.md の肥大化（1,576行→63行）を解消し、Agreement v4 システムを実装。

- **Agreement v4 アーキテクチャ**:
  - Agreement ルール本体を `rules/devrelay.md` に分離（CLAUDE.md には軽量マーカーのみ）
  - `getAgreementStatusType()` が `rules/devrelay.md` を優先チェック → CLAUDE.md にフォールバック
  - `AGREEMENT_APPLY_PROMPT` をマルチファイル作成プロンプトに書き換え（rules/devrelay.md + doc/ + rules/project.md）
  - 旧バージョン（v1/v2/v3）は `DEVRELAY_AGREEMENT_OLD_MARKERS` で 'outdated' 検出

- **CLAUDE.md マイグレーション**:
  - 実装履歴（#1-#85）→ `doc/changelog.md` に移動
  - 設計判断・注意事項 → `rules/project.md` に移動
  - CLAUDE.md は軽量ハブ（63行、技術スタック・環境変数・DB概要のみ）

- **ディレクトリ統合**:
  - `docs/` → `doc/` に統合（6ファイル移動）
  - `doc/devrelay-claudemd-migration.md` を追加（他プロジェクト向けガイド）

- **バグ修正**:
  - `agent-manager.ts` の Agreement ステータスメッセージ: "v2" ハードコード → バージョン番号なし

- **`w` コマンド更新**:
  - v4 対応: `doc/changelog.md` → `rules/project.md` → CLAUDE.md（最小限のみ）の順で更新
  - ヘルプテキスト: `ag` コマンドの説明を v4 対応に更新

- **変更ファイル**:
  - `agents/linux/src/services/output-collector.ts` - v4 定数・テンプレート・APPLY_PROMPT
  - `agents/linux/src/services/connection.ts` - `getAgreementStatusType()` rules/ 優先チェック
  - `agents/windows/src/services/output-collector.ts` - 同上
  - `agents/windows/src/services/connection.ts` - 同上
  - `apps/server/src/services/agent-manager.ts` - v2 バグ修正
  - `apps/server/src/services/command-parser.ts` - w コマンド・ヘルプテキスト更新
  - `rules/devrelay.md` - v4 Agreement ルール（新規）
  - `rules/project.md` - プロジェクト固有設計判断（新規）
  - `doc/changelog.md` - 実装履歴移行（新規）
  - `doc/devrelay-claudemd-migration.md` - マイグレーションガイド（新規）
  - `CLAUDE.md` - 軽量ハブに書き換え

#### 87. MEMORY.md ルール追加 + マイグレーションガイド更新

MEMORY.md の肥大化防止ルールを Agreement v4 に追加。

- **MEMORY.md 圧縮**: 128行 → 72行（`rules/project.md` と重複する詳細セクションを削除）
- **rules/devrelay.md**: MEMORY.md 更新ルールセクションを追加（80行上限、書いてよいもの/いけないもの、`w` コマンド時の手順）
- **doc/devrelay-claudemd-migration.md**: Step 6 に MEMORY.md マイグレーション手順を追加、分類フローチャートにも反映
- **output-collector.ts**: Linux/Windows 両方の `DEVRELAY_RULES_TEMPLATE` を `rules/devrelay.md` と同期
- Agreement バージョンは v4 のまま（マイナー拡張のためバージョン変更なし）
- **変更ファイル**:
  - `rules/devrelay.md` - MEMORY.md 更新ルール + `w` コマンド手順に MEMORY.md 追加
  - `doc/devrelay-claudemd-migration.md` - Step 6 追加 + フローチャート更新
  - `agents/linux/src/services/output-collector.ts` - DEVRELAY_RULES_TEMPLATE 同期
  - `agents/windows/src/services/output-collector.ts` - DEVRELAY_RULES_TEMPLATE 同期

#### 88. Agreement テンプレート Server 配信

Agreement テンプレートを Agent ハードコードから Server 配信方式に変更。
Server を更新するだけで全 Agent のテンプレートが最新になる。

- **Server 側**:
  - `apps/server/src/services/agreement-template.ts` 新規作成（テンプレート全文 + プロンプト生成関数）
  - `agent-manager.ts` の `applyAgreement()` で `buildAgreementApplyPrompt()` を呼び、payload に `agreementPrompt` を含める
- **Agent 側**:
  - `payload.agreementPrompt` があれば Server 配信プロンプトを使用
  - なければローカルの `AGREEMENT_APPLY_PROMPT` にフォールバック（旧 Server 互換）
- **shared/types.ts**: `AgreementApplyPayload` に `agreementPrompt?: string` フィールド追加
- **後方互換**: 旧 Server → 新 Agent = ローカルフォールバック、新 Server → 旧 Agent = `agreementPrompt` フィールドは無視される
- **変更ファイル**:
  - `apps/server/src/services/agreement-template.ts` - 新規
  - `apps/server/src/services/agent-manager.ts` - import + applyAgreement 更新
  - `packages/shared/src/types.ts` - AgreementApplyPayload 拡張
  - `agents/linux/src/services/connection.ts` - handleAgreementApply 更新
  - `agents/windows/src/services/connection.ts` - handleAgreementApply 更新

#### 89. exec コマンドのユーザーメッセージ保存 (2026-02-28)

`e`/`exec` 実行時に WebUI Conversations ページで User Message が `(empty)` と表示される問題を修正。
`handleExec()` が Message テーブルに user メッセージを保存していなかったため、AI レスポンスとマッチする user メッセージが存在しなかった。

- `handleExec()` 内で exec 実行前に user メッセージを保存するように変更
  - カスタムプロンプトあり: `[exec] <prompt>`
  - カスタムプロンプトなし: `[exec]`
- **変更ファイル**: `apps/server/src/services/command-handler.ts`

#### 90. wrapUpDone 判定条件の修正 (2026-02-28)

`w` 実行後に `x` で会話クリアしようとすると「w コマンドを実行していません」と警告が出る問題を修正。
#86 で `w` コマンドのプロンプトを変更した際、`wrapUpDone` の `startsWith` 判定条件を更新し忘れていた。

- `command.prompt?.startsWith('CLAUDE.mdとREADME.md')` → `startsWith('doc/changelog.md があれば')` に修正
- **変更ファイル**: `apps/server/src/services/command-handler.ts`

#### 91. Settings ページに Agreement テンプレート編集機能 (2026-02-28)

WebUI の Settings ページから Agreement テンプレートを閲覧・編集できるようにした。
カスタムテンプレートは UserSettings（key-value ストア）に保存され、`ag` コマンド実行時に適用される。

- **Server**: `SettingKeys.AGREEMENT_TEMPLATE` 追加、`buildAgreementApplyPrompt(customTemplate?)` にカスタムテンプレート引数追加
- **API**: Agreement 専用エンドポイント 3 つ（GET/PUT/DELETE `/api/agreement-template`）
- **WebUI**: Settings ページに textarea + Save + Reset to Default ボタン
- **変更ファイル**:
  - `apps/server/src/services/user-settings.ts` - AGREEMENT_TEMPLATE キー追加
  - `apps/server/src/services/agreement-template.ts` - DEFAULT_RULES_TEMPLATE エクスポート、customTemplate 引数
  - `apps/server/src/services/agent-manager.ts` - applyAgreement でカスタムテンプレート取得
  - `apps/server/src/routes/api.ts` - Agreement 専用 API + GET /api/settings から除外
  - `apps/web/src/lib/api.ts` - agreementTemplate API クライアント
  - `apps/web/src/pages/SettingsPage.tsx` - Agreement Template セクション

#### 92. メッセージファイル BLOB 保存 + Conversations 表示 (2026-02-28)

Discord/Telegram から送信した添付ファイル（`.devrelay-files`）と AI の出力ファイル（`.devrelay-output-history`）を
DB に BLOB（PostgreSQL bytea）で保存し、Conversations ページで表示できるようにした。

- **DB**: `MessageFile` モデル追加（Bytes 型で bytea、direction: 'input'|'output'）
- **Server**: ファイル中継時に MessageFile レコードを同時保存
- **API**: `GET /api/files/:id` でバイナリ配信（認証 + オーナーチェック付き）
- **WebUI**: `FileList` コンポーネントで画像プレビュー・ダウンロードリンク表示
- **変更ファイル**:
  - `apps/server/prisma/schema.prisma` - MessageFile モデル
  - `apps/server/src/services/command-handler.ts` - 入力ファイル保存
  - `apps/server/src/services/agent-manager.ts` - 出力ファイル保存
  - `apps/server/src/routes/api.ts` - ファイル配信 API + Conversations API にファイルメタデータ
  - `apps/web/src/lib/api.ts` - MessageFileMeta 型、ConversationItem にファイルフィールド
  - `apps/web/src/pages/ConversationsPage.tsx` - FileList コンポーネント

#### 93. Machine ソフトデリート (2026-02-28)

Machine 削除時に関連データ（Session/Message/BuildLog/Project）がカスケード物理削除される問題を修正。
`deletedAt` カラムを追加し、削除は論理削除（ソフトデリート）に変更。

- **スキーマ**: Machine に `deletedAt DateTime?` 追加
- **DELETE エンドポイント**: 物理削除 → `deletedAt` 設定 + name/token リネーム（unique 制約回避）
- **全 Machine クエリ**: 約20箇所に `deletedAt: null` フィルタ追加
- **`findUnique` → `findFirst`**: 6箇所（deletedAt 条件追加のため Prisma の制約で変更必要）
- **関連データ保持**: Session/Message/BuildLog/Project は削除せず、relation 経由で引き続きアクセス可能
- **変更ファイル**:
  - `apps/server/prisma/schema.prisma` - deletedAt カラム
  - `apps/server/src/index.ts` - startup reset フィルタ
  - `apps/server/src/routes/api.ts` - soft delete 化 + 全クエリフィルタ
  - `apps/server/src/routes/public-api.ts` - トークン検証フィルタ
  - `apps/server/src/services/agent-manager.ts` - token 認証・heartbeat フィルタ
  - `apps/server/src/services/command-handler.ts` - Machine クエリフィルタ
  - `apps/server/src/services/platform-link.ts` - マージ時フィルタ

#### 94. Conversations 画像ライトボックス (2026-02-28)

Conversations ページの添付画像をクリックでフルスクリーン表示できるようにした。

- **FileList**: インラインプレビュー廃止 → サムネイル（64x64）+ クリックでライトボックス
- **ライトボックス**: 黒半透明オーバーレイ + `max-w-[90vw] max-h-[90vh]` の大きな画像
- **閉じる**: 背景クリック or Escape キー
- **変更ファイル**: `apps/web/src/pages/ConversationsPage.tsx`

#### 95. Kill コマンド (2026-02-28)

実行中の AI プロセスを途中でキャンセルできる `k` / `kill` コマンドを追加。
長時間実行中の Claude Code セッションを Discord/Telegram から中断できるようになった。

- **ショートカット**: `k` → `kill` コマンド
- **Agent**: `cancelAiSession` で子プロセスを SIGTERM で停止
- **Server**: `server:ai:cancel` → Agent → `agent:ai:cancelled` の往復
- **Discord/Telegram**: キャンセル完了メッセージを表示
- **変更ファイル**:
  - `packages/shared/src/constants.ts` - `k` ショートカット追加
  - `packages/shared/src/types.ts` - `AiCancelPayload`, `AiCancelledPayload`, メッセージ型追加
  - `agents/linux/src/services/ai-runner.ts` - `cancelAiSession` 関数
  - `agents/linux/src/services/connection.ts` - `handleAiCancel` ハンドラ
  - `apps/server/src/services/agent-manager.ts` - `cancelAiProcess`, `handleAiCancelled`
  - `apps/server/src/services/command-handler.ts` - `kill` コマンド処理
  - `apps/server/src/services/command-parser.ts` - `kill` コマンドパーサー

#### 96. Server 管理プロジェクト検索パス (2026-02-28)

Agent のプロジェクト検索パス（`projectsDirs`）を WebUI から設定・同期する機能を追加。
従来は Agent の `~/.devrelay/config.yaml` を手動編集する必要があったが、
WebUI の Agent Settings モーダルからタグ UI でパスを追加・削除できるようになった。

- **DB**: Machine テーブルに `projectsDirs Json?` カラム追加
- **API**: `GET/PUT /api/machines/:id/projects-dirs`（DB 値 + Agent ローカル値の両方を返す）
- **WebUI**: Agent Settings モーダルにタグ UI（追加・削除・Save & Apply ボタン）
- **リアルタイム配信**: `pushConfigUpdate` → `server:config:update` メッセージで Agent に即時配信
- **ping リトライ機構**: WebSocket 送信失敗に備え `pendingConfigUpdates` Map で管理、
  Agent の `agent:ping` 受信時にリトライ送信（最大5回）。`agent:config:ack` で確認。
- **Agent 側**: `handleProjectsDirsUpdate` で config.yaml 更新 + プロジェクト再スキャン + ack 送信
- **接続時同期**: `server:connect:ack` で DB の最新値を配信（Agent 再接続時にも自動反映）
- **変更ファイル**:
  - `packages/shared/src/types.ts` - `ServerConfigUpdatePayload`, `agent:config:ack` 型追加
  - `apps/server/prisma/schema.prisma` - `projectsDirs Json?`
  - `apps/server/src/services/agent-manager.ts` - `pendingConfigUpdates`, ping リトライ, config:ack
  - `apps/server/src/routes/api.ts` - projects-dirs API
  - `apps/web/src/lib/api.ts` - `getProjectsDirs`, `setProjectsDirs`
  - `apps/web/src/pages/MachinesPage.tsx` - Project Search Paths UI
  - `agents/linux/src/services/connection.ts` - `handleProjectsDirsUpdate`, config:ack, デバッグログ

#### 97. プランモード読み取り専用コマンド許可 + deploy-agent スクリプト (2026-02-28)

プランモード中に読み取り専用の Bash コマンド（pm2 logs, git status, journalctl 等）を実行できるようにした。
Claude Code の `--allowedTools` フラグと `--permission-mode plan` を組み合わせることで、
セキュリティを維持しつつ調査・ログ確認が可能になった。

- **PLAN_MODE_ALLOWED_TOOLS**: 26個の読み取り専用 Bash コマンドパターンを定義
  - PM2: `pm2 logs`, `pm2 log`, `pm2 status`, `pm2 list`, `pm2 show`, `pm2 describe`
  - systemd: `journalctl`, `systemctl status`, `systemctl is-active`
  - Git: `git log`, `git status`, `git diff`, `git show`, `git branch`
  - システム: `ps`, `free`, `df`, `du`, `ss`, `netstat`
  - Docker: `docker ps`, `docker logs`, `docker compose ps`, `docker compose logs`
- **セキュリティ**: `Bash(pm2 logs)` パターンで細粒度制御（pm2 logs は許可、pm2 restart はブロック）
- **PLAN_MODE_INSTRUCTION**: ログ確認コマンドが実行可能であることを AI に通知する文言を追加
- **deploy-agent スクリプト**: `pnpm deploy-agent` で開発リポからインストール済み Agent にビルド成果物をコピー
  - `/opt/devrelay/agents/linux/dist/*` → `~/.devrelay/agent/agents/linux/dist/`
  - `pnpm build` + `cp -r` を一括実行
- **変更ファイル**:
  - `agents/linux/src/services/ai-runner.ts` - `PLAN_MODE_ALLOWED_TOOLS` 定数、`allowedTools` オプション、`--allowedTools` 引数構築
  - `agents/linux/src/services/connection.ts` - `PLAN_MODE_ALLOWED_TOOLS` の import と `sendOptions` への設定
  - `agents/linux/src/services/output-collector.ts` - `PLAN_MODE_INSTRUCTION` にログ確認の記述追加
  - `package.json` - `deploy-agent` スクリプト追加

#### 98. allowedTools フォーマット修正 (2026-02-28)

`--allowedTools` のフォーマットを実機テストで確認した正しい形式に修正。

- **修正前**: ツールごとに `--allowedTools "Bash(pm2 logs *)"` を26回繰り返し
- **修正後**: `--allowedTools "Bash(pm2 logs),Bash(pm2 log),..."` とカンマ区切りで1回
- **ワイルドカード削除**: `Bash(pm2 logs *)` → `Bash(pm2 logs)`（`*` 不要）
- **変更ファイル**:
  - `agents/linux/src/services/ai-runner.ts` - `PLAN_MODE_ALLOWED_TOOLS` から `*` 削除、`join(',')` でカンマ区切り結合

#### 99. allowedTools を Server DB + WebUI 管理に移行 (2026-02-28)

ハードコードされていた `PLAN_MODE_ALLOWED_TOOLS` 定数を Server の UserSettings DB に移行し、
WebUI の Settings ページから Linux / Windows 別に編集可能にした。
ツール追加のたびに Agent 再デプロイが不要になった。

- **デフォルト定数を shared に移動**:
  - `DEFAULT_ALLOWED_TOOLS_LINUX`: 33 コマンド（pm2, systemd, git, system, docker, tail/head/wc, curl/lsof/uptime, caddy）
  - `DEFAULT_ALLOWED_TOOLS_WINDOWS`: 27 コマンド（pm2, git, PowerShell, docker, Get-Content/type, curl/Invoke-WebRequest）
- **UserSettings キー**: `allowedTools:linux`, `allowedTools:windows`（JSON 文字列配列）
- **専用 API エンドポイント**:
  - `GET /api/settings/allowed-tools` — 両 OS のカスタム値 + デフォルト値を返す
  - `PUT /api/settings/allowed-tools` — 保存 + 該当 OS のオンライン Agent にリアルタイム配信
- **Agent 配信**: `server:connect:ack` の `allowedTools` フィールド + `server:config:update` で動的更新
  - `managementInfo.os` で Agent の OS を判定し、対応する OS の設定を配信
  - `pendingConfigUpdates` で `projectsDirs` と `allowedTools` のマージ対応
- **Agent 側**: メモリ変数 `serverAllowedTools` で保持、`null` の場合は `DEFAULT_ALLOWED_TOOLS_LINUX` にフォールバック
- **WebUI**: Settings ページに Allowed Tools セクション追加
  - Linux / Windows を横並び（CSS grid `lg:grid-cols-2`）で表示
  - 各 OS ごとに独立したテキストエリア（1行1コマンド）+ Save / Reset to Default ボタン
  - Custom / Default ステータスバッジ表示
- **変更ファイル**:
  - `packages/shared/src/constants.ts` - `DEFAULT_ALLOWED_TOOLS_LINUX/WINDOWS` 追加
  - `packages/shared/src/types.ts` - `ServerConnectAckPayload`, `ServerConfigUpdatePayload` に `allowedTools` 追加
  - `apps/server/src/services/user-settings.ts` - `ALLOWED_TOOLS_LINUX/WINDOWS` キー追加
  - `apps/server/src/routes/api.ts` - allowed-tools 専用 GET/PUT エンドポイント
  - `apps/server/src/services/agent-manager.ts` - connect:ack に allowedTools 含める + OS 別配信 + `pushAllowedToolsToAgents()`
  - `agents/linux/src/services/ai-runner.ts` - ハードコード定数削除 → shared の re-export
  - `agents/linux/src/services/connection.ts` - `serverAllowedTools` 受信・保持・適用
  - `apps/web/src/lib/api.ts` - `allowedTools` API クライアント追加
  - `apps/web/src/pages/SettingsPage.tsx` - Allowed Tools エディタ UI

#### 100. allowedTools ワイルドカード修正 (2026-02-28)

`--allowedTools` パターンに `*` ワイルドカードを復元。
#98 で `*` を削除していたが、Claude Code の仕様上 `Bash(pm2 logs)` は完全一致のみで、
`pm2 logs devrelay-agent --lines 10` のような引数付きコマンドがブロックされていた。

- **修正前**: `Bash(pm2 logs)` → `pm2 logs` のみ許可（引数付きはブロック）
- **修正後**: `Bash(pm2 logs *)` → `pm2 logs` + 任意の引数を許可
- **全パターンに `*` を追加**: 引数付きコマンドのプレフィックスマッチ
- **引数なし完全一致も追加**: `pm2 status`, `git status`, `free`, `df` 等のよく引数なしで使うコマンド
  - `Bash(pm2 status *)` だけでは `pm2 status`（引数なし）がブロックされる
  - `Bash(pm2 status)` + `Bash(pm2 status *)` の両方が必要
- **最終パターン数**: Linux 46（33→46）、Windows 38（27→38）
- **セキュリティ**: Claude Code はコマンドチェーン（`&&`, `||`）を自動検出してブロックするため `*` があっても安全
- **変更ファイル**:
  - `packages/shared/src/constants.ts` - `*` 追加 + 引数なし完全一致パターン追加
  - `rules/project.md` - allowedTools フォーマット注意点を修正

#### 101. Agent リモート更新コマンド (`u` / `update`) (2026-03-01)

Discord/Telegram から Agent のバージョン確認・リモート更新を実行するコマンドを追加。
SSH なしで Agent を最新版に更新可能にした。

- **コマンドフロー**:
  - 1回目の `u`: git fetch → ローカル/リモートのコミット比較 → バージョン情報表示
  - 更新なし: `✅ Agent は最新です` で終了
  - 更新あり: `📦 更新があります。もう一度 u を送信すると更新を実行します。`
  - 2回目の `u`: detached プロセスで git pull + ビルド + 再起動
- **2回連続確認パターン**: `x`（clear）コマンドと同じ `pendingUpdate` Set 方式
- **Agent 側処理**:
  - `handleVersionCheck()`: `git log` + `git fetch` + `git log origin/main` でバージョン比較
  - `handleAgentUpdate()`: detached 子プロセスで更新スクリプトを実行（親の再起動に影響されない）
  - 開発リポジトリ検出: `~/.devrelay/agent/` 配下でなければ開発リポとみなし更新拒否
  - 管理コマンド（PM2/systemd/nohup）を `managementInfo` から取得して再起動
- **Linux/Windows 両対応**: bash / PowerShell で分岐
- **プロキシ対応**: `config.yaml` のプロキシ設定を git/pnpm に自動適用
- **エラー通知**: `agent:update:status` で失敗時にリクエスト元のチャットに通知
- **WebSocket メッセージ**:
  - `server:agent:version-check` → `agent:version:info`（Promise パターン、30秒タイムアウト）
  - `server:agent:update` → `agent:update:status`（started/error）
- **変更ファイル**:
  - `packages/shared/src/constants.ts` - `u`/`update` ショートカット追加
  - `packages/shared/src/types.ts` - `AgentVersionInfoPayload`, `AgentUpdateStatusPayload` + メッセージ型追加
  - `apps/server/src/services/command-parser.ts` - `u`/`update` パース + ヘルプテキスト追加
  - `apps/server/src/services/command-handler.ts` - `handleUpdate()` + `pendingUpdate` Set
  - `apps/server/src/services/agent-manager.ts` - `checkAgentVersion()`, `updateAgent()` + ハンドラ追加
  - `agents/linux/src/services/connection.ts` - `handleVersionCheck()`, `handleAgentUpdate()` 追加

#### 102. isTraditionalCommand を SHORTCUTS 参照に変更 (2026-03-01)

`isTraditionalCommand()` がハードコードの正規表現を持っていたため、#101 で追加した `u`/`update` や
#95 の `k`/`kill` がセッション接続中に AI プロンプトとして処理されるバグを修正。

- **根本原因**: コマンド定義が2箇所に分散（`SHORTCUTS` 定数 vs `isTraditionalCommand` の正規表現）
- **修正方針**: `isTraditionalCommand()` を `SHORTCUTS` 定数（単一ソース・オブ・トゥルース）を参照するように書き換え
- **SHORTCUTS 参照**: `trimmed in SHORTCUTS` で即判定 → 新コマンド追加時に `isTraditionalCommand` の修正が不要に
- **動的パターン**: 数字選択、`e, <prompt>`、`ai:*`、`a <arg>`、`log\d+`、`sum\d+d?` は個別チェックを残す
- **変更ファイル**:
  - `apps/server/src/services/natural-language-parser.ts` - `SHORTCUTS` import + `isTraditionalCommand()` 書き換え

#### 103. agreement コマンドの User Message 保存 (2026-03-01)

`ag` コマンド実行時に Conversations ページで User Message が `(empty)` と表示されるバグを修正。

- **根本原因**: `handleAgreement()` に `prisma.message.create()` がなく、ユーザーメッセージが DB に保存されていなかった
- **修正**: `handleExec()` と同パターンで `[agreement]` マーカーを保存してから Agent に送信
- **変更ファイル**:
  - `apps/server/src/services/command-handler.ts` - `handleAgreement()` にメッセージ保存を追加

#### 104. ビルド・再起動案内の条件付き化 (2026-03-01)

「ビルド完了。以下のコマンドで再起動してください」のメッセージがドキュメント変更のみの場合にも
出力されていた問題を改善。ルール文書を条件付きに書き換え。

- **問題**: `CLAUDE.md` / `rules/project.md` のルールが無条件で再起動案内を出すよう指示していた
- **改善**: `.ts` ファイル変更 + `pnpm build` 実行時のみ案内、`.md` のみの変更では案内不要と明記
- **変更ファイル**:
  - `CLAUDE.md` - DevRelay 自身の開発時の注意セクション
  - `rules/project.md` - サービス再起動禁止セクション

#### 105. Agent 更新完了通知メッセージ (2026-03-01)

`u` コマンドで Agent を更新した際、「🔄 Agent を更新中...」の後に更新完了メッセージが出ない問題を修正。

- **問題**: Agent 再起動→再接続後に「更新が完了した」ことがユーザーに通知されなかった
- **修正**: `handleAgentConnect()` で `pendingUpdateNotify` Map をチェックし、更新後の再接続なら完了メッセージを送信
- **メッセージ**: `✅ **マシン名** の更新が完了しました`
- **変更ファイル**:
  - `apps/server/src/services/agent-manager.ts` - `handleAgentConnect()` 末尾に完了通知を追加、コメント修正

#### 106. サーバー再起動時に currentMachineId が失われるバグ修正 (2026-03-01)

サーバー再起動後に `u` 等のコマンドを送ると「エージェントに接続されていません」と表示され、
`c` を押して再接続しないと使えない問題を修正。

- **根本原因**: サーバー起動時に全マシンを `offline` に設定した後、`restoreSessionParticipants()` がオフラインマシンの ChannelSession をクリアしていた。全マシンが offline なので全セッション情報が消失
- **修正**: マシンがオフラインの場合に ChannelSession をクリアせず保持。Agent 再接続時に `restoreSessionParticipantsForMachine()` がセッション参加者を復元
- **変更ファイル**:
  - `apps/server/src/services/session-manager.ts` - `restoreSessionParticipants()` のオフライン分岐を修正

#### 107. Dev Reports（AI 開発レポート生成）(2026-03-01)

会話履歴から AI で開発レポートを自動生成する機能を追加。

- **概要**: 指定日付範囲の exec 会話を分析し、マークダウン形式のレポートを生成
- **レポート構成**: タイトル、サマリー、詳細エントリ（各 exec の要約・変更ファイル・影響度）
- **マルチプロバイダー**: OpenAI / Anthropic / Gemini から選択可能
- **DB モデル**: `DevReport`（レポート全体）+ `DevReportEntry`（各 exec のエントリ）
- **WebUI**: Dev Reports ページ（プロジェクト・日付選択 → 生成 → 一覧・詳細・ダウンロード）
- **API エンドポイント**: `GET /api/dev-reports/projects`, `GET /api/dev-reports`, `GET /api/dev-reports/:id`, `POST /api/dev-reports`, `GET /api/dev-reports/:id/download`, `DELETE /api/dev-reports/:id`
- **変更ファイル**:
  - `apps/server/prisma/schema.prisma` - DevReport / DevReportEntry モデル追加
  - `apps/server/src/services/dev-report-generator.ts` - レポート生成サービス（新規）
  - `apps/server/src/services/user-settings.ts` - `DEV_REPORT_PROVIDER` キー追加
  - `apps/server/src/routes/api.ts` - Dev Reports API エンドポイント追加
  - `apps/web/src/pages/DevReportsPage.tsx` - Dev Reports ページ（新規）
  - `apps/web/src/pages/SettingsPage.tsx` - Dev Report プロバイダー選択追加
  - `apps/web/src/components/Layout.tsx` - ナビゲーション追加
  - `apps/web/src/App.tsx` - ルート追加

#### 107.1. Dev Reports 独立 AI プロバイダー設定 (2026-03-01)

Dev Reports の AI プロバイダーを他機能（ビルド要約・チャット AI）と独立して設定可能に。

- **変更**: `DEV_REPORT_PROVIDER` を SettingKeys に追加、`getApiKeyForDevReport()` で独立取得
- **WebUI**: Settings ページの PROVIDER_SELECTS に「Dev Report」行を追加

#### 107.2. Conversations ページの表示修正 (2026-03-01)

Conversations ページに一部のメッセージが表示されない問題を修正。

- **バグ1: userId フィルタ不正**: `(request as any).userId` を使っていたが、`request.user.id` が正しい参照。`request.userId` は `undefined` → Prisma が条件を無視 → 全ユーザーのデータが返却される状態だった
- **バグ2: usageData 必須フィルタ**: `usageData: { not: Prisma.DbNull }` フィルタにより、usageData がないメッセージ（旧 Agent・Agreement 実行等）が除外されていた
- **修正**:
  - `(request as any).userId` → `(request as any).user.id` に修正（2箇所）
  - `usageData: { not: Prisma.DbNull }` フィルタを削除（一覧・件数の両方）
  - `aiMsg.usageData as any` → `(aiMsg.usageData as any) || {}` でnull安全に
  - `hasUsageData()` ヘルパー関数で usageData の有無を判定し、ない場合は `-` / `N/A` を表示
- **変更ファイル**:
  - `apps/server/src/routes/api.ts` - userId 修正 + usageData フィルタ削除 + null 安全化
  - `apps/web/src/pages/ConversationsPage.tsx` - `hasUsageData()` 追加 + 表示分岐

#### 107.3. Agent 更新時の旧プロセス残留バグ修正 (2026-03-01)

`u` コマンドで Agent を更新した際、nohup 起動の Agent で旧プロセスが kill されず、
複数インスタンスが同時稼働するバグを修正。

- **問題**: nohup の restart コマンドが新プロセス起動のみで、旧プロセスの停止ステップがなかった。systemd/PM2 は restart が自動的に旧プロセスを停止するため nohup のみ影響
- **影響**: 同一 machineId で複数 WebSocket 接続 → 重複メッセージが DB に保存 → Conversations に同じ exec が2行表示
- **修正**: nohup の restart コマンドに `pgrep | xargs kill` を追加して旧プロセスを停止してから新プロセスを起動
  ```bash
  pgrep -u $(whoami) -f "\\.devrelay.*index\\.js" | xargs kill 2>/dev/null || true; sleep 1; cd <dir> && nohup <node> <index.js> ...
  ```
- **変更ファイル**:
  - `agents/linux/src/services/management-info.ts` - nohup restart コマンドに旧プロセス停止を追加

---

### #108: macOS Agent（Phase 1） (2026-03-02)

agents/linux をフォークして macOS 専用の Agent を作成。launchd（LaunchAgent）によるプロセス管理、
macOS 固有のパス・コマンドに対応。install-agent.sh を Linux/macOS クロスプラットフォーム対応に拡張。
WebUI の Agent Settings に macOS タブを追加。

#### 変更概要

**新規: agents/macos/**
- `agents/linux/` をフォークして macOS 専用 Agent として独立
- パッケージ名: `@devrelay/agent-macos`
- プロセス管理: launchd（LaunchAgent plist）で自動起動・管理
- plist パス: `~/Library/LaunchAgents/io.devrelay.agent.plist`

**management-info.ts（完全書き換え）**
- `generateDarwinInfo()`: launchd / PM2 / nohup を自動検出
- `os: 'darwin'`, `installType: 'launchd'`
- launchctl コマンド（start/stop/restart/logs）を生成

**config.ts**
- `getDefaultProjectsDirs()`: macOS はホームディレクトリのみ（`/opt` なし）

**setup.ts（完全書き換え）**
- `installLaunchAgent()`: plist XML 生成 + `launchctl load -w`
- PATH に `/opt/homebrew/bin` を含む（Apple Silicon の Homebrew パス）
- `KeepAlive`, `RunAtLoad` 有効

**status.ts（完全書き換え）**
- `launchctl list io.devrelay.agent` でステータス確認
- 非 launchd 環境は pgrep にフォールバック

**uninstall.ts（完全書き換え）**
- `launchctl unload` + plist ファイル削除
- 非 launchd 環境は pgrep でプロセス停止

**connection.ts**
- ビルドフィルタを `@devrelay/agent-macos` に変更

**packages/shared/src/types.ts**
- `ManagementInfo.installType` に `'launchd'` を追加

**scripts/install-agent.sh（大幅拡張）**
- `uname -s` で OS 自動判定（Darwin / Linux）
- macOS: `base64 -D`, `sed -i ''`, Node.js URL `darwin-arm64`
- `sed_inplace()` ラッパー関数で macOS/Linux 互換
- Step 6: macOS は launchd 登録（plist 生成 + `launchctl load -w`）
- macOS の git エラー: `xcode-select --install` を案内
- `AGENT_PKG` / `AGENT_SUBDIR` で macOS/Linux のパッケージを切り替え

**apps/web/src/pages/MachinesPage.tsx**
- OS タブを Linux / macOS / Windows の3タブに拡張
- `getInstallCommand()`: macOS は Linux と同じ curl コマンド（install-agent.sh が自動判定）
- `getUninstallCommand()`: macOS 用に launchctl unload コマンドを追加
- ヘルプテキスト: macOS は「Requires: Node.js 20+, git, Xcode CLT」
- アンインストールヘルプ: macOS は「Stops agent, removes LaunchAgent」
- Management Commands ラベル: `darwin` → `macOS` 表示に対応

---

### #111: インストーラー プロキシ早期判定 + pnpm 自動インストール復活 + サービス環境変数修正 (2026-03-03)

プロキシ環境（企業ネットワーク等）でのインストーラー実行に関する複数の問題を修正。

#### 1. プロキシ判定の早期化（問題A）
- `scripts/install-agent.sh`: プロキシ設定プロンプトを依存ツールチェック（Step 1）の**前**に移動
- `scripts/install-agent.ps1`: 同様にプロキシ設定プロンプトを Step 1 前に移動
- これにより Node.js ダウンロード・pnpm インストール・トークン検証すべてでプロキシが有効になる

#### 2. pnpm 自動インストール復活（問題A）
- `scripts/install-agent.sh`: #110 で廃止した pnpm 自動インストールを復活
- `npm install -g pnpm` → 失敗なら `sudo npm install -g pnpm` にフォールバック
- プロキシ環境変数が事前にセットされた状態で実行されるため、プロキシ経由での自動インストールが可能

#### 3. systemd / LaunchAgent / crontab のサービス環境変数修正（問題B,C）
- **PATH 問題**: systemd サービスは `.bashrc` を読まないため `~/.local/bin`（claude CLI）が PATH にない → サービスファイルに PATH を明示指定
  - `~/.local/bin`（claude CLI の一般的なインストール先）
  - `~/.devrelay/bin`（devrelay-claude シンボリックリンク）
  - Node.js のバイナリディレクトリ
- **プロキシ問題**: systemd サービスにプロキシ環境変数がなく claude CLI が API に接続できない（ECONNRESET） → `HTTP_PROXY`/`HTTPS_PROXY`/`http_proxy`/`https_proxy` を設定
- macOS LaunchAgent: PATH に `~/.local/bin` と `~/.devrelay/bin` を追加、プロキシ設定を追加
- nohup + crontab: @reboot エントリに PATH とプロキシ環境変数を埋め込み

### #110: インストーラー pnpm 自動インストール廃止 (2026-03-02)

- `scripts/install-agent.sh`: pnpm が未インストールの場合、自動インストールを試みず即エラー終了するよう変更
- pnpm は git と同様の必須前提条件として扱い、手動インストールを促すメッセージを表示

### #109: Agent 二重完了メッセージ防止 & マシン名重複解決 & インストーラー改善 (2026-03-02)

3つの改善を実施。

#### 1. AI 応答の二重 Message 作成防止

**問題**: Conversations ページで同じ AI 応答が2行に分かれて表示されることがあった（1行目に usageData あり、2行目に usageData なし）

**原因**:
- `ai-runner.ts` の `close` ハンドラーで `resumeFailed` 設定後に `return` がなく、`onOutput(true)` が呼ばれた後に retry でも `onOutput(true)` が呼ばれて2つの Message が作成された
- `error` + `close` イベントの競合で `onOutput(true)` が2回呼ばれる可能性があった

**修正**:
- `agents/linux/src/services/ai-runner.ts`: `completionSent` ガード変数を追加し、`onOutput(true)` の二重呼び出しを防止。`resumeFailed` 設定後に `resolve + return` を追加
- `agents/linux/src/services/connection.ts`: コールバックに `completionSent` ガードを追加し、`isComplete=true` の二重送信を防止
- `agents/macos/` にも同じ修正を適用

#### 2. マシン名重複時の自動リネーム

**問題**: 別サーバーに接続していた Agent を再インストールすると、DB に旧マシン名が残っており、仮名（`agent-N`）から正式名への自動更新が重複チェックに引っかかってスキップされた

**修正**:
- `apps/server/src/services/agent-manager.ts`: 重複マシンが **offline** の場合、旧マシン名に `(old)` を付与してリネームし、新マシンに名前を譲るロジックを追加

#### 3. インストーラーの pnpm 権限エラー対策

**問題**: `npm install -g pnpm` がグローバルインストール権限不足（EACCES）で失敗し、`set -e` によりスクリプトが即終了していた

**修正**:
- `scripts/install-agent.sh`: `npm install -g pnpm` 失敗時に `sudo npm install -g pnpm` へ自動フォールバック

---

### #112: "Prompt is too long" stdout 検出修正 & インストーラー Claude Code 必須チェック (2026-03-03)

#### 1. "Prompt is too long" stdout 検出修正

**問題**: Claude Code が "Prompt is too long" を stderr ではなく stdout の通常アシスタント応答（JSON）として出力するケースがあり、既存の stderr ベースの検出が効かず、英語エラーメッセージがそのまま Discord/Telegram に表示されていた。

**修正（3 Agent 共通）**:
- `agents/linux/src/services/ai-runner.ts`: stdout パースで "Prompt is too long" を検出・抑制、close ハンドラで統合検出
- `agents/macos/src/services/ai-runner.ts`: 同上
- `agents/windows/src/services/ai-runner.ts`: 同上

**動作**:
- `promptTooLong` フラグで stdout 出力を検出・ストリーミング抑制
- `--resume` あり → `resumeFailed` で新規セッション retry
- `--resume` なし → 日本語警告「⚠️ プロンプトが長すぎます。`x` コマンドで会話履歴をクリアしてください。」を送信

#### 2. インストーラー Claude Code 必須チェック

**変更**: Claude Code をオプションから**必須依存**に変更。未インストール時はインストールを停止してユーザーにインストール方法を案内する。

**修正**:
- `scripts/install-agent.sh`: Step 1 に Claude Code 必須チェックを追加（git と同じ `exit 1` パターン）。`~/.local/bin/claude` がある場合は自動 PATH 追加で救済
- `scripts/install-agent.ps1`: Step 1 に Claude Code チェックを追加（`$Missing++` パターン）

---

### #113: MessageFile ベクトル検索 + Claude Code スキル (2026-03-04)

既存の `MessageFile` テーブルに pgvector ベクトル埋め込みを追加し、Claude Code のスキル機能で過去のファイルをプロジェクト横断でセマンティック検索できるようにした。

#### 1. pgvector + DB スキーマ変更

- `MessageFile` モデルに `textContent`（テキスト抽出結果）、`embeddingStatus`（none/processing/done/failed/skipped）を追加
- raw SQL で `embedding vector(1536)` カラム + ivfflat インデックスを追加
- PostgreSQL の pgvector 拡張を有効化（`CREATE EXTENSION vector`）

#### 2. 埋め込み生成サービス

- **新規**: `apps/server/src/services/embedding-service.ts`
- テキスト系ファイル（text/*, json, yaml 等）を自動でテキスト抽出 → OpenAI `text-embedding-3-small` で 1536 次元ベクトル生成
- `command-handler.ts`（input）と `agent-manager.ts`（output）の MessageFile 作成後に fire-and-forget で非同期実行
- OpenAI API キーがない場合は `embeddingStatus = 'skipped'`（ファイル保存は正常に行われる）
- バイナリファイル（画像, PDF, ZIP）は自動スキップ

#### 3. 検索 API

- **新規**: `apps/server/src/routes/document-api.ts`
- `POST /api/agent/documents/search`: ベクトル類似検索（マシントークン認証）
- `GET /api/agent/documents/:id`: ファイルテキスト内容取得（マシントークン認証）
- `Authorization: Bearer <machine_token>` でマシン → ユーザー ID を解決、ユーザーの全ファイルを横断検索

#### 4. Claude Code スキル

- **新規**: `agents/linux/src/services/skill-manager.ts`（macOS Agent も同一）
- Agent 接続成功時に `~/.claude/skills/devrelay-docs/` にスキルファイルを自動配置
  - `SKILL.md`: スキル定義（description で自動発火、「〜を参照して」系で発動）
  - `scripts/search.sh`: config.yaml の serverUrl/token を使ってサーバー API を呼び出す検索スクリプト
- Claude Code が「さっきのマニュアルを参照して」のような発言を検出するとスキルが自動発火し、セマンティック検索で関連ファイルを取得

#### 変更ファイル

| ファイル | 操作 |
|---------|------|
| `apps/server/prisma/schema.prisma` | 修正（MessageFile に textContent, embeddingStatus 追加） |
| `apps/server/src/services/embedding-service.ts` | **新規**（埋め込み生成 + 類似検索） |
| `apps/server/src/routes/document-api.ts` | **新規**（検索 API） |
| `apps/server/src/index.ts` | 修正（ルート登録） |
| `apps/server/src/services/command-handler.ts` | 修正（input ファイル embedding フック） |
| `apps/server/src/services/agent-manager.ts` | 修正（output ファイル embedding フック） |
| `agents/linux/src/services/skill-manager.ts` | **新規**（スキル自動配置） |
| `agents/linux/src/services/connection.ts` | 修正（接続時スキル初期化） |
| `agents/macos/src/services/skill-manager.ts` | **新規**（スキル自動配置） |
| `agents/macos/src/services/connection.ts` | 修正（接続時スキル初期化） |

### #114: u コマンド後の WebSocket stale 参照修正 (2026-03-04)

`u` コマンドで Agent を更新した後、Server が古い WebSocket 参照（readyState=3 CLOSED）を保持し続け、Agent への全メッセージ送信が失敗する問題を修正。

#### 原因

Agent 再起動時の WebSocket close/reconnect タイミングにより、`connectedAgents` Map に CLOSED 状態の WebSocket が残る場合があった。

#### 修正内容

1. **`sendToAgent` 自己修復**: readyState !== OPEN の WebSocket を検出した場合、stale エントリを `connectedAgents` から自動削除し、マシンを offline にマーク
2. **`handleAgentConnect` で旧 WS 強制クローズ**: Agent 再接続時に同じ machineId の古い WebSocket が残っていれば明示的に close

#### 変更ファイル

| ファイル | 操作 |
|---------|------|
| `apps/server/src/services/agent-manager.ts` | 修正（sendToAgent 自己修復 + handleAgentConnect 旧 WS クローズ） |

### #115: u コマンド更新スクリプト堅牢化 (2026-03-04)

nohup 方式の Agent で `u` コマンド実行後、ビルド失敗時にリスタートが実行されず Agent が停止したままになる問題を修正。

#### 原因

更新スクリプトの全ステップが `&&` で連結されていたため、ビルドが1つでも失敗するとリスタートコマンドが実行されなかった。
また `stdio: 'ignore'` でスクリプト出力が破棄されており、障害時の原因特定が困難だった。

#### 修正内容

1. **リスタートを `&&` チェーンから分離**: ビルド成否に関わらず必ずリスタートを実行（旧 dist/ コードで復帰）
2. **更新ログ出力**: `~/.devrelay/logs/update.log` にスクリプトの全出力を記録
3. **Node.js パスフォールバック**: nohup リスタートで `process.execPath` が存在しない場合、PATH 上の `node` にフォールバック
4. Linux Agent + macOS Agent の両方に適用

#### 変更ファイル

| ファイル | 操作 |
|---------|------|
| `agents/linux/src/services/connection.ts` | 修正（更新スクリプト堅牢化 + ログ出力） |
| `agents/linux/src/services/management-info.ts` | 修正（nohup リスタート Node.js パスフォールバック） |
| `agents/macos/src/services/connection.ts` | 修正（同上） |
| `agents/macos/src/services/management-info.ts` | 修正（同上） |

### #116: u コマンド更新スクリプト自殺防止 (2026-03-04)

nohup 方式の Agent で `u` コマンド実行後、Agent が復帰しない問題を修正。

#### 根本原因

更新スクリプトは `spawn('bash', ['-c', script])` で起動される。
スクリプト内のリスタートコマンドで `pgrep -f "\.devrelay.*index\.js"` を実行するが、
bash プロセス自身の cmdline（`bash -c ".../.devrelay/agent/agents/linux/dist/index.js..."`）が
このパターンにマッチし、`xargs kill` でスクリプト自身が kill される。
結果、後続の `nohup node index.js &` が実行されず Agent が停止したままになる。

PM2/systemd の restart コマンドには `pgrep` パターンが含まれないため影響なし。

#### 修正内容

1. **connection.ts: nohup 専用リスタートコマンド構築**
   - `restartCmd.command`（management-info.ts 由来）をそのまま使わず、更新スクリプト専用のリスタートを構築
   - `grep -v "^$$\$"` で自身の PID を pgrep 結果から除外して自殺を防止
   - `node` を PATH 経由で解決（スクリプト冒頭で `~/.devrelay/node/bin` を PATH に追加済み）
   - `process.execPath` のハードコードによる鶏と卵問題を回避
2. **management-info.ts: stop/restart コマンドにも PID 除外追加**
   - WebUI からの手動実行時も安全に動作するよう `grep -v "^$$\$"` を追加
   - `agent.log` を `>`（上書き）→ `>>`（追記）に変更
3. Linux Agent + macOS Agent の両方に適用

#### 変更ファイル

| ファイル | 操作 |
|---------|------|
| `agents/linux/src/services/connection.ts` | 修正（nohup 専用リスタートコマンド構築） |
| `agents/linux/src/services/management-info.ts` | 修正（PID 除外 + ログ追記モード） |
| `agents/macos/src/services/connection.ts` | 修正（同上） |
| `agents/macos/src/services/management-info.ts` | 修正（同上） |

**追加修正**:
- ESM モジュール（connection.ts）で `__dirname` が未定義のため `ReferenceError` でクラッシュしていた問題を修正。`fileURLToPath(import.meta.url)` + `dirname()` に置き換え。
- 堅牢化: spawn エラーハンドリング（`.on('error')`）、ログディレクトリ事前作成（`mkdirSync`）、二重更新防止フラグ、ステップ別 exit code ログ記録、5分タイムアウト通知
- Windows PowerShell 更新スクリプトにステップ別 `$LASTEXITCODE` ログ記録を追加（bash の `runAndLog` と同等の `psRunAndLog` ヘルパー）
- Windows Agent の `isInstalledAgent()` パス判定バグ修正: `homedir() + '.devrelay/agent'` を `getConfigDir() + 'agent'` に変更。Windows は `%APPDATA%\devrelay\agent\` にインストールされるが、Linux パスとの不一致で常に devRepo と判定され `u` コマンドが拒否されていた
- Windows Agent `u` コマンド動作確認済み（2026-03-05）: ワンライナーインストール環境でバージョンチェック + リモート更新が正常動作
- Windows `logsDir` パス修正: `homedir() + '.devrelay/logs'` → `getConfigDir() + 'logs'`。`update.log` が `%APPDATA%\devrelay\logs\` に正しく書き込まれるように修正
- Windows 更新スクリプトに stop コマンド追加: restart の前に `Get-CimInstance Win32_Process` で旧 Agent プロセスを kill。Linux nohup の `pgrep | xargs kill` と同等の処理。旧プロセスが生き続けて更新が反映されない問題を修正
- `updateInProgress` boolean → `updateStartedAt` タイムスタンプに変更: 60秒以内の連打のみブロックし、それ以降は自動解除。永久ロック問題を構造的に解決（5分タイムアウトとバージョンチェックリセットは不要になり削除）
- **Windows PowerShell 更新スクリプトをファイル実行方式に変更**: `spawn('powershell', ['-Command', script])` → `update.ps1` ファイルに書き出して `-File` で実行。`-Command` では二重引用符の競合で構文エラー
- **Windows PowerShell spawn を VBS ラッパー経由に変更**: `spawn('powershell', [...], { detached: true })` は Windows で `DETACHED_PROCESS` フラグを使いコンソールなしでプロセスを作成する。PowerShell 5.1 はコンソールなしだとサイレントに即終了するため、Agent 起動で実績のある `wscript.exe` + VBS パターン（`.Run "...", 0, False`）で起動するように変更。手動で `powershell -File update.ps1` を実行すると全ステップ成功することで spawn が原因と確定

### #117: pongCheckInterval リーク + machineId 空文字バグ修正 (2026-03-05)

重複 Agent プロセスが同じトークンで接続 → サーバーが stale としてクローズ → 即再接続 → 無限ループが発生する問題の根本原因を修正。

#### Bug 1: Agent `pongCheckInterval` リーク

`ws.on('close')` で `pongCheckInterval` がクリアされていなかった。`disconnect()` 関数にはクリア処理があるが、WebSocket の close イベントハンドラには無かった。再接続のたびに新しい `setInterval` が作られ、古いものが残り続けてリークする。

**修正**: `ws.on('close')` に `pongCheckInterval` のクリア処理を追加（Linux Agent + macOS Agent の両方）。

#### Bug 2: Server `machineId` 空文字バグ

`setupAgentWebSocket` で `machineId = message.payload.machineId` を設定していたが、Agent は config.yaml の `machineId`（空文字 `""`）を送信する。`machineId` が falsy なため、`ws.on('close')` で `handleAgentDisconnect` が呼ばれず、stale エントリが `connectedAgents` に残る。

**修正**: `handleAgentConnect` が DB の `machine.id` を返すように変更し、close handler でそれを使用する。

#### 変更ファイル

| ファイル | 操作 |
|---------|------|
| `agents/linux/src/services/connection.ts` | 修正（pongCheckInterval クリア追加 + nohup 後に disown 追加） |
| `agents/macos/src/services/connection.ts` | 修正（同上） |
| `apps/server/src/services/agent-manager.ts` | 修正（handleAgentConnect が DB machineId を返すように変更） |

**追加修正 1**: nohup 更新スクリプトの bash プロセスが `&` 後も終了しない問題を修正。`nohup node ... &` の後に `disown` を追加。

**追加修正 2**: `disown` を追加しても bash が終了しない問題を修正。原因はシェル演算子優先順位で、`cd X && nohup node Y & disown` は `(cd X && nohup node Y) &` と解釈され、サブシェル内で node がフォアグラウンド実行されてしまっていた。`&&` を `;` に変更して `nohup node ... &` だけがバックグラウンドになるよう修正（Linux + macOS）。

> **検証**: 手動再インストール → 軽微コミット → `u` で bash プロセスが即終了することを確認。

### #118: WebSocket 再接続ループ修正 (2026-03-06)

全エージェント（pixdraft/pixnews/pixshelf）が毎秒1-2回の WebSocket 再接続ループに陥っていた問題を修正。サーバーログで 5000行中 698回の "Closing stale WebSocket" に対し "Agent disconnected" が 0回 — サーバー側の close イベントが一切発火していなかった。

#### 根本原因

サーバーの `handleAgentConnect` で `existingWs.close()` を使用していたが、`close()` はクローズハンドシェイク完了を待つため、相手（Agent 側の旧 WS）が既に切断済みだと応答が来ず close イベントが永遠に発火しない。さらに Agent 側で旧 WS の close ハンドラが新 WS のタイマーを破壊し、不要な再接続をスケジュールしていた。

#### 修正 1: サーバー側 `close()` → `terminate()`

`existingWs.close()` を `existingWs.terminate()` に変更。`terminate()` は即座にソケットを破棄して close イベントを同期的に発火する。ハンドシェイク不要なので CLOSING 状態で stuck しない。

#### 修正 2: Agent 側 旧 WS クリーンアップ

新 WebSocket 作成前に旧 WS を `removeAllListeners()` + `terminate()` でクリーンアップ。close ハンドラの誤発火を防止。

#### 修正 3: Agent 側 close ハンドラガード

close ハンドラで `thisWs` 参照をキャプチャし、`ws !== thisWs`（既に新しい接続に置き換えられた）場合は再接続をスキップ。

#### 変更ファイル

| ファイル | 操作 |
|---------|------|
| `apps/server/src/services/agent-manager.ts` | 修正（`existingWs.close()` → `existingWs.terminate()`） |
| `agents/linux/src/services/connection.ts` | 修正（旧 WS クリーンアップ + close ハンドラガード） |
| `agents/macos/src/services/connection.ts` | 修正（同上） |

### #119: WebSocket 再接続バックオフ改善 (2026-03-06)

接続→即切断ループ時にバックオフが効かない問題を修正。`reconnectAttempts` が `ws.on('open')` で毎回 0 にリセットされるため、常に初回遅延（0.5-1.0s）で再接続していた。

#### 修正 1: 安定接続判定によるバックオフリセット制御

`reconnectAttempts = 0` を `ws.on('open')` から `scheduleReconnect` に移動。前回接続が 60秒以上安定していた場合のみリセットする。即切断ループ時はバックオフカウンタが積み上がり、遅延が増加する。

#### 修正 2: 再接続定数の調整

| 項目 | 変更前 | 変更後 |
|------|--------|--------|
| baseDelay | 500ms | 2000ms |
| maxDelay | 10000ms | 30000ms |
| jitterRange | 500ms | 1000ms |

ループ時のバックオフ推移: 2-3s → 4-5s → 8-9s → 16-17s → 30-31s（上限）

#### 変更ファイル

| ファイル | 操作 |
|---------|------|
| `packages/shared/src/constants.ts` | 修正（再接続定数調整 + `reconnectStableThreshold` 追加） |
| `agents/linux/src/services/connection.ts` | 修正（`lastConnectedAt` 追加、バックオフリセット制御） |
| `agents/macos/src/services/connection.ts` | 修正（同上） |

> **検証**: サーバー再起動 + Agent 再インストール後、重複プロセスが解消され再接続ループが停止。バックオフが正しく動作し、maxAttempts 到達で新プロセスが自主終了することも確認。

#### 修正 3: pgrep パターン拡張（相対パス起動の Agent 検出）

`u` コマンドの更新スクリプトで旧プロセスを kill する際、`pgrep -f "\.devrelay.*index\.js"` パターンだけでは `node index.js`（相対パス起動）のプロセスにマッチしない問題を修正。2つの pgrep パターンを組み合わせて検出：
- `pgrep -f "\.devrelay.*index\.js"` — 絶対パス起動（新コード）
- `pgrep -fx "node index\.js"` — 相対パス起動（旧コード）

| ファイル | 操作 |
|---------|------|
| `agents/linux/src/services/management-info.ts` | 修正（stop/restart の pgrep パターン拡張） |
| `agents/linux/src/services/connection.ts` | 修正（`u` コマンド更新スクリプトの pgrep パターン拡張） |
| `agents/macos/src/services/management-info.ts` | 修正（同上） |
| `agents/macos/src/services/connection.ts` | 修正（同上） |

---

### #120: サービス追加手順書の作成 (2026-03-07)

本番サーバーに新しいサービスを追加する際の汎用手順書を `doc/service-setup-guide.md` に作成。
既存サービス（pixshelf, pixdraft, pixnews, pixblog）のセットアップパターンを調査し、再利用可能な9ステップの手順書としてまとめた。

#### 手順書の構成（9ステップ）

1. Linux ユーザー作成
2. Git SSH 鍵設定 + GitHub Deploy Key 登録
3. リポジトリ clone & ビルド
4. Claude Code インストール + 認証
5. DevRelay Agent インストール（ワンライナー）
6. Caddy リバースプロキシ設定（開発ドメイン / 本番移行の2パターン）
7. サービス起動設定（PM2 / systemd）
8. Git テストプッシュ
9. 動作確認チェックリスト

#### 開発ドメイン方式

- 開発用個人ドメイン（例: `murata1215.jp`）でワイルドカード DNS を設定
- `*.murata1215.jp` → サーバー IP の A レコード1つで全サブドメインが使える
- 新サービスは Caddyfile にエントリ追加 + reload だけで公開可能
- 本番ドメイン取得後は Caddyfile のドメイン差し替えで移行

#### 変更ファイル

| ファイル | 操作 |
|---------|------|
| `doc/service-setup-guide.md` | 新規作成 |

---

### #121-#127: WebUI チャット機能強化 (2026-03-07 ~ 2026-03-08)

#### #127: チャット履歴永続化 & タブ復元

- ページ遷移・リロード・別ブラウザでも会話履歴を復元
- `GET /api/sessions/active` — アクティブセッション一覧 API
- `GET /api/sessions/:id/messages` — カーソルベースページネーション（初回30件、無限スクロール）
- `web:session_info` WebSocket メッセージで sessionId をクライアントに通知
- セッション再利用: 既存アクティブセッションがあれば新規作成せず再接続
- バグ修正: 再利用時の「Session already exists」エラー（`startAgentSession()` を `if (!isResumed)` で制御）
- スクロール修正: タブ切替時は `behavior: 'instant'`、新メッセージのみ `behavior: 'smooth'`
- プログレスタイムアウト修正: 「開始から5分」→「最後のoutputから5分」にリセット

#### #128: Discord 風チャットレイアウト + 表示設定

- `MessageBubble` → `MessageRow`: 全メッセージ左寄せ、バブル廃止
- Discord 風レイアウト: アバター（色付き丸＋頭文字）+ 色付き名前 + タイムスタンプ
- `ProgressIndicator` も同じ Discord 風レイアウトに統一
- チャット表示設定（localStorage `devrelay-chat-display`）:
  - ユーザー表示名 / カラー / アバター画像
  - AI 表示名 / カラー / アバター画像
  - Settings ページに「Chat Display」セクション追加（カラーピッカー + プレビュー）
  - `storage` イベントで他タブと同期
- アバター画像: Settings から画像アップロード → data URL で localStorage 保存

#### #129: 添付画像プレビュー + ライトボックス + 履歴画像表示

- MessageRow: 画像添付ファイルをインラインプレビュー（`max-w-xs max-h-60`）
- AttachmentPreview（送信前）: `h-16 w-16` → `max-h-40 max-w-xs` に拡大
- ImageLightbox コンポーネント: クリックで全画面表示（背景クリック / × / Escape で閉じる）
- `handleSend()` にファイルをユーザーメッセージに含めるよう修正
- 履歴メッセージの画像表示:
  - `loadHistory()` / 無限スクロールで `files` メタデータをマッピング
  - `ChatMessage.files` 型に `id?` / `content?` を追加
  - MessageRow: `content` あり → blob URL、`id` のみ → `/api/files/:id?token=` で表示
  - 認証: `<img>` タグは Bearer ヘッダーを送れないため `?token=` クエリパラメータ方式

#### 変更ファイル

| ファイル | 変更内容 |
|---------|---------|
| `apps/web/src/pages/ChatPage.tsx` | Discord 風レイアウト、画像プレビュー、ライトボックス、チャット表示設定 |
| `apps/web/src/pages/SettingsPage.tsx` | Chat Display セクション（名前・色・アバター設定） |
| `apps/web/src/hooks/useWebSocket.ts` | ChatMessage.files 型拡張（id?, content?） |
| `apps/web/src/lib/api.ts` | sessions API（getActive, getMessages） |
| `apps/server/src/routes/api.ts` | セッション・メッセージ履歴 API |
| `apps/server/src/platforms/web.ts` | web:session_info メッセージ |
| `apps/server/src/services/command-handler.ts` | セッション再利用ロジック |
| `apps/server/src/services/session-manager.ts` | プログレスタイムアウトリセット |
| `packages/shared/src/types.ts` | web:session_info 型追加 |

### #130-#133: WebUI チャット改善 & スクロールバック修正 (2026-03-08)

#### #130: ChatPage 常時マウント + ダークモード CSS セマンティックカラー

- `ProtectedContent` コンポーネント: ChatPage を常時マウントし `display:none` で表示切替
  - 画面遷移時に WebSocket 接続・メッセージ state が維持される
- Layout: ChatPage 時はフル幅、他ページは `max-w-7xl` で表示
- CSS セマンティックカラー追加（`--text-success`, `--text-danger`, `--text-link`, `--bg-danger`, `--border-danger`）
- チャット最大化時の `body.chat-maximized nav { display: none }` ルール追加
- 全ページの CSS をハードコード色 → CSS 変数に移行（ダークモード対応）

#### #131: ピン止めタブのサーバー永続化

- `UserSettings.PINNED_TABS` キー追加（`pinned_tabs`）
- `GET/PUT /api/settings/pinned_tabs` でサーバーに保存
- タブ復元時: サーバー → localStorage フォールバックの優先順序
- ピン止め/解除時にサーバーに自動同期

#### #132: Agents サイドバー一括開閉

- 「Agents」ヘッダーをクリックで全マシン展開/折りたたみ切替
- 1つでも開いていれば全閉じ、全閉じなら全開き

#### #133: チャット履歴クロスセッションスクロールバック

**問題**: セッション単位でしかメッセージを取得していなかったため、サーバー再起動で新セッションが作成されると旧セッションのメッセージに遡れなかった。

**修正**:
- 新 API: `GET /api/projects/:projectId/messages?before=<id>&limit=30`
  - 全セッションを横断してプロジェクトのメッセージをカーソルベースページネーションで取得
- `loadHistory()` / `loadOlderMessages()`: `sessionsApi.getMessages(sessionId)` → `projectsApi.getMessages(projectId)` に変更
- ページネーションロジックを `loadOlderMessages` に抽出して再利用可能に
- コンテナ非スクロール時（メッセージ少）の自動追加読み込み `useEffect` 追加
- `shouldAutoScrollRef` 制御: ユーザーが下端から離れたら `false` に設定（Agent 実行中の snap-back 防止）

#### 変更ファイル

| ファイル | 変更内容 |
|---------|---------|
| `apps/web/src/App.tsx` | ChatPage 常時マウント（ProtectedContent） |
| `apps/web/src/components/Layout.tsx` | ChatPage 時フル幅レイアウト |
| `apps/web/src/index.css` | セマンティックカラー + chat-maximized ルール |
| `apps/web/src/pages/ChatPage.tsx` | Agents 一括開閉、loadOlderMessages 抽出、クロスセッション読み込み、auto-scroll 制御 |
| `apps/web/src/lib/api.ts` | `projects.getMessages()` 追加 |
| `apps/server/src/routes/api.ts` | `GET /api/projects/:projectId/messages` 追加、claude-session API |
| `apps/server/src/services/user-settings.ts` | `PINNED_TABS`, `CHAT_DISPLAY` キー追加 |
| `apps/web/src/pages/*` | 全ページ CSS 変数移行（ダークモード対応） |

### #134-#143: WebUI 改善 & Agent 安定性修正 (2026-03-10)

#### #134: ファビコン変更
- DevRelay ロゴのファビコンに更新

#### #135: 自動スクロール修正
- `scrollIntoView({ behavior: 'smooth' })` のアニメーション中に発火する scroll イベントが auto-scroll を無効化する問題を修正
- `autoScrollingUntilRef` で 500ms のガード期間を設定

#### #136: Agent レースコンディション修正
- WebSocket 接続の競合状態を修正

#### #137: タブリネーム機能
- タブ名をダブルクリックでインライン編集可能に
- `customName` をタブ状態に追加、ヘッダー表示にも反映

#### #138: Discord 風ファイルプレビューカード
- `TextPreviewCard`: テキストファイルの最初の18行をプレビュー表示（展開可能）
- `BinaryFileCard`: バイナリファイルのダウンロードカード
- `FilePreviewCard`: ファイル種別（画像/テキスト/バイナリ）に応じたルーティングコンポーネント
- `formatBytes()`, `isTextPreviewable()` ユーティリティ追加

#### #139: ドラッグ&ドロップファイル添付
- チャットエリア全体へのドラッグ&ドロップでファイル添付
- 青い破線ボーダー + オーバーレイの視覚フィードバック
- `dragCounter` パターンで子要素の enter/leave フリッカー防止

#### #140: タブ順序・カスタム名のサーバー永続化
- `UserSettings.TAB_ORDER`, `UserSettings.TAB_NAMES` キー追加
- タブの並び順とカスタム名をサーバーに保存（クロスブラウザ同期）

#### #141: スムーズスクロール時の自動スクロール無効化修正
- `scrollIntoView({ behavior: 'smooth' })` アニメーション中の scroll イベントで `shouldAutoScrollRef` が false になる問題
- `autoScrollingUntilRef` で 500ms ガード期間を追加

#### #142: 初回チャット表示時のスクロール位置修正
- `loadHistory` 完了時に `shouldAutoScrollRef = true` を `requestAnimationFrame` 内で設定していたため、React の auto-scroll useEffect より後に実行されていた
- 同期的に設定するよう修正

#### #143: Windows Agent を Linux 版と同期（安定性修正）

**問題**: Windows Agent で「AI Status: running」は出るがメッセージに応答しない不具合。Agent 停止・開始で復旧。

**原因**: Windows Agent の `connection.ts` と `ai-runner.ts` が Linux 版と大幅に乖離しており、複数の重大バグが存在。

**修正内容**:
- `ai-runner.ts`:
  - `completionSent` ガード追加（error + close イベント二重 fire 防止）
  - `--resume` 失敗時の早期 return（フォールスルーで二重完了を防止）
  - SIGTERM キャンセル検出
  - `usageData` キャプチャ・送信対応
  - `allowedTools` プランモード対応
  - `cancelAiSession()` 関数追加
- `connection.ts`:
  - `handleAiPrompt` に try/catch 追加（エラー時にセッションがハングしなくなる）
  - `completionSent` ガード追加
  - `serverAllowedTools` 受信・適用
  - `isExec`/`execPrompt` メタデータ送信
  - `server:ai:cancel` ハンドラ追加
- `output-parser.ts`:
  - `usageData`（AI 使用量データ）の抽出を追加

#### 変更ファイル

| ファイル | 変更内容 |
|---------|---------|
| `agents/windows/src/services/ai-runner.ts` | completionSent ガード、SIGTERM 検出、usageData、allowedTools、cancelAiSession |
| `agents/windows/src/services/connection.ts` | try/catch、completionSent、serverAllowedTools、isExec/execPrompt、ai:cancel |
| `agents/windows/src/services/output-parser.ts` | usageData 抽出追加 |
| `apps/web/src/pages/ChatPage.tsx` | #137-#142 の各種修正 |
| `apps/web/src/hooks/useWebSocket.ts` | ChatMessage.files に size 追加 |
| `apps/web/src/lib/api.ts` | settings API（TAB_ORDER, TAB_NAMES）追加 |

### #144: `w` コマンド実行済み判定のDB永続化 (2026-03-10)

#### 問題
`w` コマンドを実行済みなのに、`x` 送信時に「w コマンドを実行していません」と誤警告が表示される。

#### 原因
`wrapUpDone` がインメモリ `Set` で管理されており、サーバー再起動で状態が消失していた。

#### 修正内容
- インメモリ `wrapUpDone` Set を廃止
- `handleClear` で BuildLog テーブルから現在セッションの `w` コマンド実行有無を DB クエリで判定するように変更
- サーバー再起動しても `w` 実行済み状態が保持される

#### 変更ファイル

| ファイル | 変更内容 |
|---------|---------|
| `apps/server/src/services/command-handler.ts` | `wrapUpDone` Set 廃止 → BuildLog DB クエリに置き換え |

### #145-#147: testflight コマンド (2026-03-11)

自動サービスセットアップコマンド。詳細は別コミットで実装済み。

### #148: Agent Doc Folder — ドキュメントファイル同期 (2026-03-12)

#### 概要
WebUI の DocPanel にアップロードしたファイルを、対象 Agent のローカルファイルシステムにも同期する機能。

#### 問題
DocPanel にアップロードしたファイルは DB（AgentDocument テーブル）に保存されるが、Agent のローカルディスク（`~/.devrelay/docs/`）には配置されなかった。

#### 修正内容
- WebSocket メッセージ `server:doc:sync`（ファイル追加）と `server:doc:delete`（ファイル削除）を追加
- Server 側: POST/DELETE API でDB操作後、対象 Agent に WebSocket でファイルを送信
- Agent 側: 受信したファイルを `~/.devrelay/docs/` に保存/削除
- bodyLimit を 50MB に引き上げ（Fastify デフォルト 1MB では不足）
- Embedding の MAX_TEXT_LENGTH を 30000 → 6000 に修正（text-embedding-3-small の 8192 トークン制限対応）

#### 変更ファイル

| ファイル | 変更内容 |
|---------|---------|
| `packages/shared/src/types.ts` | `DocSyncPayload`, `DocDeletePayload` 型、`server:doc:sync`/`server:doc:delete` メッセージ追加 |
| `apps/server/src/routes/agent-document-api.ts` | WS 同期送信 + bodyLimit 50MB |
| `apps/server/src/services/embedding-service.ts` | MAX_TEXT_LENGTH 30000 → 6000 |
| `agents/linux/src/services/connection.ts` | `handleDocSync()`, `handleDocDelete()` ハンドラ追加 |

### #149: --resume スタートアップタイムアウト (2026-03-12)

#### 問題
Pixblog プロジェクトで AI 応答が無限にハングする事象。`--resume` で古い/巨大な Claude セッションを再開しようとすると、Claude Code プロセスが一切の出力なしにハングする。

#### 原因
既存の `resumeFailed` メカニズムは exit code 1（明示的な失敗）のみ対応しており、プロセスがハングして何も出力しないケースに対応できていなかった。

#### 修正内容
- `--resume` 使用時に 60 秒のスタートアップタイムアウトを追加
- 60 秒以内に stdout 出力がなければ `resumeFailed = true` を設定し SIGTERM で kill
- 既存のリトライロジック（`handleAiPrompt`）が `--resume` なしで自動リトライ
- タイマーは stdout データ受信・close・error イベントで適切にクリア

#### 変更ファイル

| ファイル | 変更内容 |
|---------|---------|
| `agents/linux/src/services/ai-runner.ts` | 60 秒スタートアップタイムアウト追加 |

### #150: `u` コマンド origin/main ハードコード修正 (2026-03-12)

#### 問題
`u` コマンド（Agent リモート更新）でバージョン確認が失敗。`origin/main` が存在しないリモート Agent でエラー。

```
fatal: ambiguous argument 'origin/main': unknown revision or path not in the working tree.
```

#### 原因
`connection.ts` の 3 箇所で `origin/main` がハードコードされていた。

#### 修正内容
- `detectRemoteBranch()` ヘルパー関数を追加
  - `git symbolic-ref refs/remotes/origin/HEAD` → `origin/main` → `origin/master` の順で動的検出
- `handleVersionCheck()`: 動的ブランチ使用
- `handleAgentUpdate()` Linux bash: `REMOTE_BRANCH` 変数で動的検出
- `handleAgentUpdate()` Windows PowerShell: `$remoteBranch` 変数で動的検出

#### 変更ファイル

| ファイル | 変更内容 |
|---------|---------|
| `agents/linux/src/services/connection.ts` | `detectRemoteBranch()` 追加、3 箇所の `origin/main` を動的検出に置換 |
