# 共用調査モードサイクル（2026-12-05）

## 背景・きっかけ

ユーザーから「複数人でこのエージェントを共用して調査に利用したい」という相談があった。対象の
Windows マシン（CLI 版 Agent、プロジェクト `lafit`）は DB もネットワークファイルシステムも
読み取り専用に固めてあり、「安全と言えば安全」という前提付き。

調査の結果、既存の購読型クロスユーザー ask は `agents/{linux,macos}/src/services/cross-ask-scope-rules.ts`
の `CROSS_ASK_TOOLS = ['Read', 'Grep', 'Glob']` で Bash を構造的に禁止しており、DB SELECT 等の
コマンド実行が一切できないことが判明した。禁止の根拠は 2026-11-11 の実被害
（別ユーザーが askreset 直後に ask したところ、借りた側の AI が所有者の `~/.claude/projects/*.jsonl`
を読んで会話記録が漏れ、`ls -lt` で全プロジェクト名も見えた）だが、DB/NFS を読み取り専用に固めた
専用調査端末ではこの前提（会話記録の漏洩・他プロジェクト名の漏洩・書き込みによる破壊）が
いずれも成立しない。

このため、「禁止の根拠が成立しないプロジェクトに限り、所有者が明示列挙したコマンドだけ Bash を
許可する」専用モード（共用調査モード）を新設した。

## 設計判断

- **既存の所有者 vs 借り手モデルを変えない**: DevRelay のクロスユーザー ask は「貸す側を守る」
  設計が前提。これを「チームの共用設備」モデルに全面変更するのではなく、**プロジェクト単位の
  オプトイン**として既存モデルの外側に追加した（`Project.sandboxEnabled`/`replySummaryEnabled` と
  同じ流儀）
- **既定 OFF の組織キルスイッチ**: `DEVRELAY_SHARED_INVESTIGATION` は新しい信頼境界を開ける機能
  のため、`DEVRELAY_CROSS_TEAM` と同じ「既定 OFF」の向き（既存キルスイッチの多数派とは逆）
- **4条件 AND・fail-closed**: 組織キルスイッチ・`Project.sharedInvestigation`・許可コマンド欄の
  非空・宛先 Agent の capability 申告の全てが揃わなければ Bash は一切開かない
  （`services/shared-investigation-rules.ts` の `decideSharedInvestigation()`）
- **capability 未申告は ask 拒否ではなく機能縮退**: 他の capability（`cross-ask-isolation` 等）が
  未申告の宛先への ask 自体を拒否するのに対し、本サイクルは未申告でも ask は通常どおり成立し、
  従来どおり Read/Grep/Glob のみに縮退する（Bash を使えない宛先に ask 自体を失敗させる必要が
  無いため）
- **許可リストへのフォールバック禁止**: Agent 側の Bash 判定は `plan-permission.ts` の
  `decideBashCommand()` を `readonlyBashCommands: []` で呼ぶ。通常のプランモードが暗黙に許可する
  `cat`/`ls` 等の読み取り専用コマンド表へのフォールバックを**意図的に使わせない**（所有者が
  明示列挙したコマンドだけが通る。これが 2026-11-11 の事故の再発防止の肝）
- **トークン単位の越境チェックを二重に重ねる**: `decideBashCommand()` はルールの自由記述部分
  （` *` の後ろ）までは検査しないため、ai-runner.ts 側で全トークンに対し
  `isDeniedProjectRelativePath()`（既存の deny パス一覧）＋絶対パス・`..`・`~`・変数展開の拒否を
  追加で適用する。これにより、所有者が `Bash(cat *)` のような広いルールを設定した場合でも
  `cat ~/.claude/projects/...`（2026-11-11 事故の再現）や `cat ../../.env` は実行時に deny される
- **「外部 import ゼロ」規約を保ちつつ `plan-permission.ts` を再利用**: `cross-ask-scope-rules.ts`
  は規約上 `plan-permission.ts` を import できないため、Bash 判定自体は
  `DecideCrossAskToolPermissionParams.isBashCommandAllowed` というコールバックとして注入する
  （既存の `isPathAllowed` と同じ流儀）。実装（`plan-permission.ts` の関数を組み合わせる処理）は
  ai-runner.ts 側に置く
- **監査は新規実装不要**: クロス ask の PreToolUse フック分岐は、Bash 追加前から既に無条件で
  `options.onAutoApproved?.({toolName, toolInput})` / `options.onPolicyDenied?.(...)` を呼んでおり、
  サーバー側 `handleToolApprovalAuto()` が `ToolApproval` テーブルに `toolInput`（Bash の
  `command` 全文を含む）と `status`（'auto'/'deny'）を記録する。これは Bash 以外のツールにも
  既に効いていた既存の仕組みで、本サイクルのために新しい監査経路を作る必要が無かった
- **windows（Electron 版）は対象外**: `cross-ask-scope-rules.ts` 相当が存在せず PreToolUse フックを
  実装できないため、`'cross-ask-shared-investigation'` capability を申告しない（除外リストに追記）。
  実際には `'plan-gate-hook'` 未申告の時点でクロスユーザー ask 自体が成立しないため到達しないが、
  念のため明示的に除外した

## 変更内容

### DB（0042）
- `Project.sharedInvestigation Boolean @default(false)`
- `Project.sharedInvestigationTools String?`（改行区切りの `Bash(cmd *)` 形式ルール文字列）

### サーバー側
- 新規 `services/shared-investigation-rules.ts`：`decideSharedInvestigation()`（4条件 AND の
  fail-closed 純関数）・`parseSharedInvestigationTools()`・`isSharedInvestigationEnabled()`
- `packages/shared/src/types.ts`：capability `'cross-ask-shared-investigation'` を追加。
  `SessionStartPayload`/`AiPromptPayload` に `crossAskBashAllow?: string[]` を追加（`statePolicy`
  とは意図的に別フィールド）
- `services/cross-ask-runner.ts`・`routes/document-api.ts`（ask-member、resume 非対応の別実装）の
  両方に判定を配線し、`executeCrossProjectQuery()` → `startSession()`/`sendPromptToAgent()` まで
  `crossAskBashAllow` を通す
- `routes/api.ts`：`GET/PUT /api/projects/:id/shared-investigation` を新設（`sandboxEnabled` と
  同形。PUT は許可コマンドルールを `Bash(...)` 形式で検証し、不正な行があれば 400）。
  `GET /api/machines/:id/project-settings`（集約ルート）に `sharedInvestigationSupported` と
  各プロジェクトの新2列を追加

### Agent 側（linux/macos、byte-for-byte 同一を維持）
- `session-scope.ts`：`SessionStatePolicy.crossAskBashAllow`（既定 `[]`、resumable/isolated のみ
  `opts.crossAskBashAllow` を反映）
- `cross-ask-scope-rules.ts`：`buildCrossAskTools(bashAllowed)` ヘルパー、`ALLOWED_INPUT_KEYS.Bash`、
  `decideCrossAskToolPermission()` の Bash 専用分岐（`isBashCommandAllowed` コールバック）、
  `buildCrossAskSdkOverrides()`/`decideCrossAskInitAssertion()` の `bashAllowed` 引数
- `ai-runner.ts`：`isCrossAskBashCommandAllowed()`（`decideBashCommand()` + トークン越境チェックの
  合成）を新設し、PreToolUse フック・canUseTool フォールバック・SDK オプション上書き・init
  アサートの4箇所に配線
- `connection.ts`：`crossAskBashAllow` の受け取り・保存・解決・`sendOptions` への配線
- `agents/windows/src/services/connection.ts`：capability 除外リストに追記のみ

### WebUI
- 新規 `lib/shared-investigation-toggle-rules.ts`：`decideSharedInvestigationToggle()`
  （Sandbox と異なり常にクリック可能——DB フラグを立てるだけで効果は ask 時に fail-closed で
  決まるため「行き止まり」を作る必要が無い）
- `lib/project-settings-rules.ts`・`lib/api.ts`：型・API クライアントに追加
- `pages/MachinesPage.tsx`：プロジェクト設定テーブルに「共用調査」トグル列＋「ルール編集」ボタン
  （クリックで展開する inline textarea、Save/Cancel）を追加。`ChatPage.tsx`/`LitePage.tsx` は
  無改造（行数ピンのトリップワイヤも更新不要）

## 検証結果

- `pnpm build` 全6ワークスペース green
- `apps/server` テスト 2568件 green（新規 `shared-investigation-rules.test.mjs` 12件、
  `cross-ask-resume-wiring.test.mjs` の slice window を 1500→2000 に拡張）
- `apps/web` テスト 1290件 green（新規 `shared-investigation-toggle-rules.test.mjs` 4件、
  `project-settings-rules.test.mjs` に 3件追加・全フィクスチャへ新フィールド追加）。
  `grep -c 'require(' dist/assets/index-*.js` が 0（CJS 混入なし）
- `agents/linux` テスト 1917件 green（新規 Bash 判定テスト 34件 + `session-state-policy.test.mjs`
  に 4件追加、`cross-ask-scope-wiring.test.mjs` に配線ガード7件追加）
- `agents/macos` テスト 968件（linux と同内容を複製。`session-store-scope.test.mjs` の単発失敗は
  merge-notes.md 記載の既知 flaky——単体実行で green、無関係と確認）
- `agents/windows` テスト 231件（`conversation-store-scope.test.mjs` の単発失敗も同じ既知 flaky）
- `packages/shared` テスト 230件 green

## 未実施（この会話では手を付けていない）

- 実機 E2E（lafit への実際の DB SELECT 疎通確認、`cat ~/.claude/projects/...` 等の deny 確認）は
  サーバー・Agent の反映後にユーザー側で実施が必要
- 会社リポジトリ（TISA）側の2コミット（`/api/agent/members` 購読宛先合流・再起動バナー根治）の
  取り込みは、このVPSから `tisa-devin/devrelay` への git 認証情報が無く実施できなかった
  （別途、村田さん自身の資格情報を持つ端末での作業が必要）
