# 使用モデル誤判定根治サイクル（2026-12-03）

## きっかけ

ユーザーからのスクリーンショット報告: WebUI の「会話履歴」画面で、Model 列がほぼ全行
`haiku-4-5-20251001` になっている。実際にその会話を担当したのは Opus / Sonnet であって
Haiku ではない。ユーザーの見立て「要約とかに使ったモデルが出ちゃってる気がする」は
半分当たっていたが、正確には DevRelay サーバー側の要約処理（reply-summary.ts 等）が上書き
しているのではなく、Claude Agent SDK が 1 ターンの中で付随的に呼ぶ小型モデル（Haiku）の
使用量が、使用モデル名として誤って採用されていた。

## 真因

`Message` テーブルに `model` カラムは存在せず、会話履歴の Model 列は `Message.usageData`
（JSON）の `model` キーをそのまま表示している。その値を作っていたのが
`agents/{linux,macos}/src/services/ai-runner.ts` の plan/exec 経路:

```ts
model: options.rawMode
  ? resolveRawUsedModel({ lastAssistantModel: lastTextAssistantModel, requestedModel: options.model, modelUsage: m.modelUsage })
  : (m.modelUsage ? Object.keys(m.modelUsage)[0] : undefined),   // ← plan/exec はこっち
```

Claude Agent SDK（`@anthropic-ai/claude-agent-sdk@0.3.282`）の型定義（`sdk.d.ts`）に
よると `modelUsage` は:

> Per-model totals for every model call made through the query pipeline during this
> query() call — main loop, **Task subagents, sidechains, and internal calls such as
> compaction** and Workflow agents.

つまり本体モデル以外に、セッションタイトル生成（Haiku）・サブエージェント（Task）・
コンテキスト圧縮の使用量が同じマップに並ぶ。その**列挙順の先頭**を「使用モデル」と
決め打ちしていたため、Haiku が先に列挙されると会話履歴の Model 列が丸ごと Haiku
表示になっていた。

### 一度発見・是正されていたが、対象範囲が raw-completion 限定だった

同種の事故は 2026-09-20 に一度発見・是正済み（`resolveRawUsedModel()`、
`raw-completion-mode.ts`）。しかし当時は意図的に raw-completion（ゲーム席）経路だけを
対象にし、plan/exec・CLI stream-json・terminal モードは「従来どおり先頭キーのまま
変更しない」と明記して据え置いていた（`doc/changelog.md` 2026-09-20 エントリ参照）。
本サイクルはその据え置き分を含めて全経路へ展開する。

### コストにも波及していた

`packages/shared/src/model-pricing.ts` の `resolveMessageCost()` は `usageData.model`
をキーに `modelUsage[model].costUSD` を引く。model が Haiku に誤判定されているため、
コスト列も「Haiku 分の額」しか出ていなかった（実機で 168,086.9K トークンのターンが
`<$0.01` と表示されていた）。

## 変更内容

### 1. 新設 `packages/shared/src/used-model-rules.ts`

外部 import ゼロの純関数（`model-pricing.ts` と同じ流儀）。

- `pickMainModelFromUsage(modelUsage)`: 出力トークン数が最大のキーを「本体モデル」として
  採用する。SDK 形式（キー名 `outputTokens`）と terminal モード集計形式（キー名 `output`）の
  両方に対応。全エントリ 0 なら先頭キーにフォールバック（従来挙動）。
- `resolveDisplayModel(usageData)`: 既存 DB 行の表示補正用。`usageData.model` が既に
  正しければそのまま、誤っていれば `pickMainModelFromUsage()` の結果を返す。DB は書き換えない。

「Haiku を無条件除外」ではなく「出力トークン最大」にしたのは、ユーザーが本当に
`l haiku` で Haiku を選んで会話するケースを壊さないため。タイトル生成の Haiku 呼び出しは
出力が数十トークンしかなく、本体モデルの出力と比べれば必ず負ける
（`resolveRawUsedModel()` 第3候補と同じ考え方）。

テスト: `packages/shared/tests/used-model-rules.test.mjs`（12 件）。

### 2. Agent 側（linux / macos / windows）

- `ai-runner.ts`（linux/macos）: `resolveRawUsedModel()` を rawMode・非rawMode の両方で
  常に使うよう統一。`lastTextAssistantModel` の記録を `parent_tool_use_id` が null の
  メッセージのみに限定（サブエージェントのテキストで本体モデル名を上書きしないため）。
  plan/exec 側の SDK env にも `CLAUDE_CODE_DISABLE_TERMINAL_TITLE: '1'` を追加（raw 経路に
  しか付いていなかったタイトル生成=Haiku 内部呼び出し抑止を全経路に展開）。
- `output-parser.ts`（linux/macos/windows）: CLI stream-json 経路の `Object.keys(json.modelUsage)[0]`
  を `pickMainModelFromUsage(json.modelUsage)` に差し替え。
- `terminal-parser.ts`（linux のみ、他 OS は未実装）: `parseSessionJsonlUsage()` の JSONL 走査で
  `entry.isSidechain === true` の行（サブエージェントの応答）を `lastModel`・`modelTotals` の
  両方から除外。実機 JSONL（`~/.claude/projects/.../*.jsonl`）で `isSidechain` フィールドの
  実在を確認済み。

テスト: `agents/linux/tests/output-parser.test.mjs`（5 件、新設）・
`agents/linux/tests/terminal-parser-usage.test.mjs`（3 件、新設。`HOME` env を一時差し替えて
実際の JSONL ファイルを書き込み検証）。

### 3. サーバー側（既存 DB 行の表示補正、DB は書き換えない）

- `apps/server/src/routes/api.ts`: `GET /api/conversations`（会話履歴画面）と
  `GET /api/sessions/:sessionId/usage` の `model` フィールドを `resolveDisplayModel()` 経由に変更。
- `apps/server/src/routes/document-api.ts`: MCP `search_project_context` 等が返す履歴の
  `model` フィールド（従来は `modelUsage` 全キーを `join(', ')` していた）を `resolveDisplayModel()` へ。
- `apps/server/src/services/agent-manager.ts`: usageData 保存時のログ行を、本体モデルを
  先頭に・混ざった他モデルも括弧書きで出す形に変更（`models=claude-opus-5 (+claude-haiku-4-5-...)`）。

### コスト計算は今回の対象外（ユーザー承認: 選択肢 A）

`resolveMessageCost()`（会話履歴のコスト列・`/usage` 利用料画面の両方が使う）には
一切手を入れていない。Model 表示を直すと `modelUsage` の参照キーが変わり金額も動くため、
実装前に SELECT で実データを確認した:

```sql
SELECT m."sessionId", m."createdAt", k, (m."usageData"->'modelUsage'->k->>'costUSD') AS cost
FROM "Message" m, LATERAL jsonb_object_keys(m."usageData"->'modelUsage') k
WHERE m.role='ai' AND m."sessionId" = '<複数ターンのセッション>'
ORDER BY m."createdAt" ASC;
```

同一スレッド内で `costUSD` / `outputTokens` が単調増加しておらず、SDK 型定義の注記
（"cumulative across turns"）とは裏腹に、DevRelay の実データでは累計ではなく 1 ターン分の
値になっていることを確認した（2 セッション・各 20〜30 行で確認）。したがって Model 表示を
直してもコストが跳ね上がるリスクは低いと判断できたが、より広いサンプルでの確認が必要と
判断し、ユーザーの承認どおり本サイクルではコスト計算を一切変更しない方針にした
（`model` 表示は `resolveDisplayModel()`、コストは従来どおり `usageData.model` を
そのまま解決させる `resolveMessageCost()` のまま）。

## 検証結果

- `pnpm build`（全 6 workspace）green。
- `packages/shared`: 新規 `used-model-rules.test.mjs` 12/12 pass、既存 `model-pricing.test.mjs`
  37/37 pass（回帰なし）。
- `apps/server`: 2516 件中 2514 pass / 2 fail（いずれも本サイクル前から未コミットで存在する
  別サイクル分の未追跡ファイル起因で無関係。`tracked-imports.test.mjs` が検知する
  `thread-target-guard.ts`/`late-output-rules.ts` 未 add、`db-changes.test.mjs` が検知する
  `0040_project_reply_summary_enabled.sql` 未 add）。本サイクルで追加した
  `used-model-rules.ts`/`.test.mjs` は自ら `git add` して同テストの新規回帰を解消した。
- `agents/linux`: 1879 件中 1876 pass（新規 8 件含む）。残り「fail」は
  `conversation-store-scope.test.mjs`/`file-handler.test.mjs` の既知 flaky（複数回実行で
  pass/fail が入れ替わる、本変更ファイルと無関係と確認）。
- `agents/macos`: 932 件中 928 pass。同じく flaky 2 件（`file-handler.test.mjs`/
  `session-store-scope.test.mjs`）、無関係と確認。
- `agents/windows`: 233 件全 pass（複数回実行で安定）。

## 反映

`.ts` を変更し `pnpm build` を実行したため、再起動案内が必要（サーバー側の表示補正は
再起動後に効く）。Agent 側の変更（新しいターンから正しい model を記録する）は
commit + push 後、対象機で `u` が必要。DB マイグレーションはなし。

## 未解決・次サイクルへの申し送り

- `resolveMessageCost()` のコスト計算は今回は意図的に手を付けていない。累計かどうかの
  判定は 2 セッションのみのサンプルで行ったため、より広いサンプルでの確認と、必要なら
  Devin 側の `devin-cumulative-fix-rules.ts` と同様の補正方式の検討が望ましい。
- `agents/macos`・`agents/windows` には `terminal-parser.ts` に相当するファイルが存在しない
  （terminal モードは linux のみ実装）ため、サブエージェント除外はそもそも対象外。
- 作業ツリーには本サイクル開始前から 68 ファイルの未コミット変更（複数の別サイクル分）が
  存在していた。本サイクルの変更はそれらと分離してコミットする必要がある。
