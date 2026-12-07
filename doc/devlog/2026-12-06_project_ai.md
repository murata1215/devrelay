# プロジェクト AI 選択サイクル（2026-12-06）

## 背景・きっかけ

ユーザーが Windows 機へ移行した際、`chatgpt` プロジェクト（絵の発注用、本来は Codex で動かす）の
「席」が claude のまま復元され、`a` コマンドで切り替えても次に別プロジェクトへ入り直すと再び
claude に戻るという混乱が起きた。調査の過程で「プロジェクトごとに使う AI を決める仕組みが欲しい」
という依頼を受けた。

既存実装を読んだ結果、`Project.defaultAi`（新スレッドの既定 AI ＝「席」）はすでに存在し、`a` コマンドは
データ面では既に「プロジェクトの席も変える」コマンドだった（#307、`command-handler.ts`）。
したがって新コマンド（`p 1` 案）は不要（`p` はプロジェクト一覧で使用済み）で、次の4点が実際に
欠けていた：

1. **新スレッド作成時の AI 決定経路が入口ごとに食い違う** — `//connect`/`p`（`handleProjectConnect`）
   だけが「直近スレッドの aiTool → 無ければ defaultAi」という継承ロジックを持ち、
   `POST /api/threads`・MCP `submit_instruction`/`ask_project` は `defaultAi` 直読みだった。
2. **Agent の無断差し替え報告（`agent:session:aiTool`）が `Project.defaultAi` まで書き換える**
   （`agent-manager.ts` の `handleSessionAiTool()`）。実行時の差し替え自体は `pickAvailableAiTool()`
   が毎回やり直すため、ユーザーの意思である席を書き換える必要が無い。
3. **`a` が常に席とスレッドの両方を書き換えるため、スレッド限定で一時的に AI を変える手段が無い。**
4. **WebUI にプロジェクトの既定 AI を見る・変える手段が無い。** `apps/web/src` 全体で `defaultAi` の
   参照は 0 件だった。

## 変更内容

### 新規: `apps/server/src/services/project-ai-rules.ts`（純関数）

- `isProjectAiEnabled(raw)` — `DEVRELAY_PROJECT_AI` キルスイッチ（既定 ON、`'0'` のみ無効）。
- `decideNewThreadAi({ projectDefaultAi, lastSessionAiTool, enabled })` — 有効時は常に
  `projectDefaultAi`、無効時は従来どおり `lastSessionAiTool || projectDefaultAi`。
- `decideAiSwitchScope({ scope })` — `a`（'project'、既定）は `Session.aiTool` と
  `Project.defaultAi` の両方、`a!`（'thread'）は `Session.aiTool` のみを書く。
- `decideAiToolSubstitutionWrite({ enabled })` — 有効時は false（Agent の無断差し替え報告で
  `Project.defaultAi` を書き換えない）、無効時は true（#307 時点の旧挙動）。
- `normalizeDefaultAi(value, availableAiTools)` — REST の入力検証。`availableAiTools` が空
  （Agent オフライン）のときは在庫チェックをせず名前の妥当性のみ見る（行き止まりを作らない）。

テスト: `apps/server/tests/project-ai-rules.test.mjs`（単体）、
`apps/server/tests/project-ai-wiring.test.mjs`（配線の静的ガード）。

### コマンド: `a!` を新設（`a` は変更しない）

- `packages/shared/src/constants.ts`: `SHORTCUTS['a!'] = 'ai:list'`。
- `packages/shared/src/types.ts`: `UserCommand` の `ai:list`/`ai:switch`、`select` に
  `scope?: 'thread'` を追加（省略時は従来どおり）。`UserContext.lastListType` に `'ai:thread'` を追加。
- `apps/server/src/services/command-parser.ts`: `parseShortcut()` の `case 'a!'`、
  `a! <number|tool>` の専用マッチ（既存 `a <number|tool>` と同形）、`getHelpText()` に案内を追加。
- `apps/server/src/services/command-handler.ts`: `handleAiList`/`handleAiSwitch` に `scope` を
  伝播。`handleSelect()` は `lastListType === 'ai:thread'` または `command.scope === 'thread'` の
  ときにスレッド限定の切り替えへ分岐する。`handleProjectConnect()` の新規スレッド作成を
  `decideNewThreadAi()` 経由に変更（`//connect`/`p` も他の経路と決め方が揃う）。
- `apps/server/src/services/agent-manager.ts`: `handleSessionAiTool()` の
  `Project.defaultAi` 書き込みを `decideAiToolSubstitutionWrite()` でゲート。
- `packages/shared/src/i18n.ts`: `ai.listHeader` を `scopeHint` 差し込み式に変更し、
  `ai.scopeHintProject`/`ai.scopeHintThread`/`ai.projectDefaultMark`/`ai.switchedThreadOnly` を追加。
- `apps/server/tests/help-text.test.mjs`: `a!`/`a! 1` がヘルプに載っていることを固定するテストを追加。

`a` コマンド自体の挙動（番号選択・一覧表示・両方書く）は変更していない。既存ユーザーの操作は壊れない。

### REST: プロジェクトの既定 AI を直接変更できるようにする

- `apps/server/src/routes/api.ts`:
  - `GET`/`PUT /api/projects/:projectId/default-ai` を新設（既存 `terminal-mode`/`sandbox`/
    `reply-summary` と完全に同形。認可は `machine: { userId }`、無ければ 404）。
  - `GET /api/machines/:id/project-settings` のレスポンスに各プロジェクトの `defaultAi` と
    マシン単位の `availableAiTools`（`getAgentAvailableAiTools()`）を追加。

### WebUI: Agent Settings モーダル「プロジェクト設定」表に「AI」列

- `apps/web/src/lib/project-ai-select-rules.ts`（新規）: `decideProjectAiSelect()`。
  `availableAiTools` が空（オフライン）なら既知の全 AI ツール名を選択肢にし、現在値が候補に
  無くても必ず選択肢に含める（行き止まりを作らない、`decideSandboxToggle()` と同じ方針）。
- `apps/web/src/lib/project-settings-rules.ts`: `ProjectSettingsInput`/`ProjectSettingRow` に
  `availableAiTools`/`knownAiTools`/`ai` を追加し、`decideProjectAiSelect()` を呼ぶ。
- `apps/web/src/lib/api.ts`: `MachineProjectSettingsItem.defaultAi`、
  `MachineProjectSettings.availableAiTools`、`projects.setDefaultAi()` を追加。
- `apps/web/src/pages/MachinesPage.tsx`: 表に「AI」列（`<select>`）を追加し
  `handleChangeDefaultAi()`（既存トグルと同じ楽観更新 → PUT → 失敗時ロールバック）で保存する。
  表示名は `AI_TOOL_NAMES`（`@devrelay/shared`、`SettingsPage.tsx` の既存パターンと同じ）。
- `apps/web/src/i18n/messages.ts`: `agentSettings.aiColumn`/`chat.defaultAiHint`/
  `chat.defaultAiHintUnknown` を追加。
- `apps/web/tsconfig.test.json`: `project-ai-select-rules.ts` を include に追加。

テスト: `apps/web/tests/project-ai-select-rules.test.mjs`（新規）、
`apps/web/tests/project-settings-rules.test.mjs`（`ai` 列のケースを追加）。

### ドキュメント

- `CLAUDE.md`: 環境変数表に `DEVRELAY_PROJECT_AI` を追加。

## DB 変更

**なし。** `Project.defaultAi` は既存列（`String @default("claude")`）をそのまま使う。
`schema.prisma` は無改造のため `apps/server/db/changes/` の新規ファイル・`INDEX.tsv`・
`SCHEMA.sha256` の更新は不要。

## 検証結果

- `pnpm build`（モノレポ全体）→ green
- `cd apps/server && node --test tests/project-ai-rules.test.mjs tests/project-ai-wiring.test.mjs tests/help-text.test.mjs` → green
- `cd apps/web && node --test tests/project-ai-select-rules.test.mjs tests/project-settings-rules.test.mjs` → green
- `pnpm --filter @devrelay/server test` / `pnpm --filter @devrelay/web test`（全件）→ green
- 実機でのブラウザ確認・チャットでの `a!` 実地確認は未実施（ビルド・テストのみ）

## 変更ファイル一覧

- `apps/server/src/services/project-ai-rules.ts`（新規）
- `apps/server/tests/project-ai-rules.test.mjs`（新規）
- `apps/server/tests/project-ai-wiring.test.mjs`（新規）
- `apps/server/src/services/command-parser.ts`（変更）
- `apps/server/src/services/command-handler.ts`（変更）
- `apps/server/src/services/agent-manager.ts`（変更）
- `apps/server/src/routes/api.ts`（変更）
- `apps/server/tests/help-text.test.mjs`（変更）
- `packages/shared/src/constants.ts`（変更）
- `packages/shared/src/types.ts`（変更）
- `packages/shared/src/i18n.ts`（変更）
- `apps/web/src/lib/project-ai-select-rules.ts`（新規）
- `apps/web/tests/project-ai-select-rules.test.mjs`（新規）
- `apps/web/src/lib/project-settings-rules.ts`（変更）
- `apps/web/tests/project-settings-rules.test.mjs`（変更）
- `apps/web/src/lib/api.ts`（変更）
- `apps/web/src/pages/MachinesPage.tsx`（変更）
- `apps/web/src/i18n/messages.ts`（変更）
- `apps/web/tsconfig.test.json`（変更）
- `CLAUDE.md`（変更）

未コミット（ユーザーの指示があれば commit + push する。他に未コミットの作業が複数サイクル分
ステージされているため、別コミットに分ける）。

---

## 追補（2026-12-07）: `a!` の後に `a <number>` を使うとプロジェクトの既定が変わらないバグ

### 発見経緯
ユーザーが `opencode` プロジェクトでスクリーンショット2枚を提示。新規スレッドでは `a` の一覧が
`Claude Code ✓ (default)（プロジェクトの既定）`、既存スレッドでは `Claude Code (default)（プロジェ
クトの既定）` / `opencode CLI ✓` と表示されており、「新規スレッドはエージェントの既定が採用される
のか」という質問だった。調査の結果、新規スレッドが採用するのは `Project.defaultAi`（プロジェクトの
席）であり、`opencode` プロジェクトの席が claude のまま残っていたことが判明。原因を追う過程で
実装のバグを1つ発見した。

### バグの内容
`a!`（スレッド限定で一覧を出す）を一度使った後に **`a <number>`（短縮形）を直接打つと、scope を
持たない裸の番号と区別できず、直前の `a!` が残した `lastListType='ai:thread'` に引きずられて
スレッド限定の切り替えになってしまい、`Project.defaultAi` が変わらない**という問題があった。

`a <tool名>`（`ai:switch` として直接 scope 無しで解釈される）は影響を受けず、`a!` → 裸の `<number>`、
`a` → 裸の `<number>` もそれぞれ意図どおり動く。壊れていたのは「`a!` を使った後に `a <number>` の
短縮形を使う」組み合わせのみ。

### 修正
`a <number>`/`a! <number>` はコマンド自身が scope（`'project'`/`'thread'`）を常に明示するように
変更し、`handleSelect()` 側は **コマンドの scope を `lastListType` より常に優先**する設計にした。
裸の番号（scope 省略）のときだけ従来どおり `lastListType` にフォールバックする。

- `packages/shared/src/types.ts`: `select` コマンドの `scope` を `'thread'` のみから
  `'project' | 'thread'` に拡張
- `apps/server/src/services/command-parser.ts`: `a <number>` の分岐に `scope: 'project'` を明示
  追加（`a! <number>` は従来どおり `scope: 'thread'`）
- `apps/server/src/services/command-handler.ts`: `handleSelect()` の優先順位を
  `scope==='thread'` → スレッド限定、`scope==='project'` → プロジェクトの既定も変更、
  scope 省略 → 従来どおり `lastListType` を見る、の3段に整理
- 新規テスト `apps/server/tests/project-ai-select-scope.test.mjs`（`parseCommand()` の scope 明示
  + `handleSelect()` の優先順位を固定する静的ガード）

### 検証結果
- `pnpm build`（モノレポ全体）→ green
- `cd apps/server && node --test tests/` → 2632 tests pass / 0 fail
- `cd apps/web && pnpm test` → 1296 tests pass / 0 fail
- `cd packages/shared && node --test tests/` → 230 tests pass / 0 fail
- 実機確認（`node --input-type=module` で `parseCommand()` を直接呼び出し）:
  ```
  "a!"     -> {"type":"ai:list","scope":"thread"}
  "a! 1"   -> {"type":"select","number":1,"scope":"thread"}
  "a 1"    -> {"type":"select","number":1,"scope":"project"}
  "a 3"    -> {"type":"select","number":3,"scope":"project"}
  "a codex" -> {"type":"ai:switch","tool":"codex"}
  ```
- チャットでの実地確認（`a!` → `a <number>` の組み合わせ）は未実施（パーサ・ハンドラのロジック
  確認のみ）

DB 変更なし。Agent 側の変更なし（`u` は不要）。

