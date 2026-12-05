# プロジェクト設定サイクル（2026-12-05）

## 背景・きっかけ

チャット画面ヘッダーに「自動承認 / Ask無効 / 端末 / Sandbox / 要約」の5つのトグルスイッチが常時横一列に並んでいた（`ChatPage.tsx:4631-4692`、いずれも `w-8 h-4` の自作 div を5回コピペした同形マークアップ）。ユーザーから「このスイッチのデザインが嫌、もっとスマートに出せないか」という指摘があり、調査の結果：

1. 表示条件は「状態を API から取得済みか」だけで、普段 OFF のままの設定も永久にヘッダーの場所を取る（親要素に `flex-wrap` が無いため将来溢れる）
2. ON/OFF が色の濃さ（`bg-slate-500` 固定）だけで分かりにくく、テーマ（30種）に追従しない
3. `<label>` に `onClick` を載せた div 構成でキーボード操作・スクリーンリーダー非対応
4. 自動承認/Ask無効/端末の `title` が英語ハードコード（i18n 漏れ）

という問題が判明した。

ユーザーとの往復で方針を絞り込み：
- 自動承認（skipPermissions）・Ask無効（disableAsk）は**マシン単位**の設定で、既に `MachinesPage.tsx` の Agent Settings モーダルにオレンジ/緑の既存トグル（`<input type="checkbox" className="sr-only peer">` + `w-11 h-6` トラック）があるため、**そのまま変更しない**
- 端末（terminalMode）・Sandbox（sandboxEnabled）・要約（replySummaryEnabled）は**プロジェクト単位**の設定で、こちらを Agent Settings モーダルの新設「プロジェクト設定」セクションへ移設する

既定値（自動承認/Ask無効を ON、端末/Sandbox/要約を OFF にしたい、という当初の要望）についても調べた結果、端末/Sandbox/要約は既に `schema.prisma` で `@default(false)` だったため、**DB のスキーマ変更は一切発生しなかった**。自動承認/Ask無効の既定値変更は、新規登録されるエージェントにしか効かないこと・組織の他メンバーの新規エージェントにも影響することを説明した上で、最終的に「ヘッダーからの撤去」のみ実施し、既定値自体は変更しない方針で決着した。

## 変更内容

### サーバー側（`apps/server/src/routes/api.ts`）
- `GET /api/machines/:id/project-settings` を新設（読み取り専用の集約ルート）。そのマシンに属する全プロジェクトの `terminalMode`/`sandboxEnabled`/`replySummaryEnabled` と、マシン単位の `sandboxSupported`/`sandboxReason`（`isAgentConnected()` + `agentHasCapability(..., 'sandbox-host')`）、ユーザー単位の `replySummaryKeyConfigured`（`getApiKeyForReplySummary()`）をまとめて返す。個別 GET をプロジェクト数 × 3 回呼ぶのを避けるためだけの集約で、判定ロジックは既存 `GET /projects/:id/sandbox`・`GET /projects/:id/reply-summary` と完全に同じ関数を再利用。書き込みは既存の `PUT /projects/:id/terminal-mode`・`PUT /projects/:id/sandbox`・`PUT /projects/:id/reply-summary` をそのまま使い、新しい書き込み経路は作っていない。認可は他の `/api/machines/:id/*` と同じ（`machine.userId === request.user.id`）。

### WebUI
- 新規 `apps/web/src/lib/project-settings-rules.ts`：`buildProjectSettingRows()`。既存の `decideSandboxToggle()`（`sandbox-toggle-rules.ts`）・`decideReplySummaryToggle()`（`reply-summary-toggle-rules.ts`）をそのまま import して再利用し、新しい判定ロジックは書いていない。端末は Agent の対応状況を問わないため常に押せる扱い。テスト `apps/web/tests/project-settings-rules.test.mjs`（9件）、`tsconfig.test.json` に include 追加。
- `apps/web/src/lib/api.ts`：`machines.getProjectSettings()`、`projects.setTerminalMode()`/`setSandboxEnabled()`/`setReplySummaryEnabled()` を追加（型 `MachineProjectSettings`/`MachineProjectSettingsItem` も追加）。
- `apps/web/src/pages/MachinesPage.tsx`：Agent Settings モーダルの Auto Update セクション直後に「プロジェクト設定」セクション（テーブル、最大高 `max-h-64` + スクロール）を追加。トグルは既存の Skip Permissions/Auto Update と同じ `<input type="checkbox" className="sr-only peer">` 構造（Tab 到達・スペースキー操作可）。楽観更新 → PUT → 失敗ならロールバックという既存 ChatPage の方針をそのまま踏襲。チャットヘッダーの ⚙ ボタンから `?settings=<machineId>` で遷移してきたときに該当マシンのモーダルを自動で開く機構（`useSearchParams`、モーダルを閉じるとクエリを `replace` で消す）も追加。
  - **実装上の注意点**: Tailwind はビルド時の静的スキャンでクラス名を抽出するため、`peer-checked:${色変数}` のように実行時の文字列補間でクラス名を組み立てると本番ビルドに含まれず無色になる。色クラス（`peer-checked:bg-violet-500` 等）は必ず呼び出し側にリテラル文字列として書く（`renderCell()` ヘルパーに完全なクラス文字列を渡す形にした）。
- `apps/web/src/pages/ChatPage.tsx`：端末/Sandbox/要約の3トグル（JSX・state 3本・取得 `useEffect` 3本・ハンドラ3本・未使用になった import 2本）を削除し、ヘッダー右側の空 `<div>` に ⚙ ボタン（`useNavigate()` で `/machines?settings=<activeMachineId>` へ遷移）を追加。自動承認/Ask無効の2トグルは一切変更していない。行数ピン（`tests/knowledge-source-guards.test.mjs`）を 5098 → 4976 に更新。
- `apps/web/src/i18n/messages.ts`：`chat.terminalOn`/`chat.terminalOff`（新規、端末トグル移設に伴い title を i18n 化）、`chat.openAgentSettings`、`agentSettings.projectSection`/`projectSectionHint`/`projectColumn`/`noProjects` を追加。

## DB 変更

**なし。** `terminalMode`/`sandboxEnabled`/`replySummaryEnabled` は元から `@default(false)` のため、スキーマ変更は発生していない。自動承認（`skipPermissions` `@default(false)`）・Ask無効（`disableAsk` `@default(false)`）も今回は変更対象外（ユーザーとの合意により、ヘッダーからの撤去のみ実施し既定値は変更しない）。

## 検証結果

- `cd apps/web && pnpm test` → 1265 tests pass / 0 fail（新規9件含む。初回は tsconfig.test.json の include 漏れで dist-test 生成されず1件失敗、行数ピン未更新で1件失敗 → 両方修正して green）
- `cd apps/server && pnpm test` → 2526 tests pass / 0 fail
- `pnpm build`（モノレポ全体）→ green。`grep -c 'require(' apps/web/dist/assets/index-*.js` → 0（CJS 混入なし、過去の白画面事故 #309→#310 の再発確認）
- 実機でのブラウザ確認は未実施（ビルド・テストのみ。ユーザーに実機確認の手順を案内する）

## 変更ファイル一覧

- `apps/server/src/routes/api.ts`（変更）
- `apps/web/src/lib/api.ts`（変更）
- `apps/web/src/lib/project-settings-rules.ts`（新規）
- `apps/web/src/pages/ChatPage.tsx`（変更）
- `apps/web/src/pages/MachinesPage.tsx`（変更）
- `apps/web/src/i18n/messages.ts`（変更）
- `apps/web/tests/project-settings-rules.test.mjs`（新規）
- `apps/web/tests/knowledge-source-guards.test.mjs`（変更、行数ピン更新）
- `apps/web/tsconfig.test.json`（変更、include 追加）

未コミット（ユーザーの指示があれば commit + push する）。
