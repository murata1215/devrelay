/**
 * 会話履歴「使用モデル」誤判定の根治サイクル（2026-12-03）: `modelUsage`（SDK/CLI が返す
 * モデル別使用量マップ）から「本当に応答を生成した本体モデル」を選ぶための純関数。
 *
 * 【背景】`Message.usageData.model` は、長らく「`modelUsage` の**先頭キー**」を使用モデルと
 * 決め打ちしていた（`agents/*\/src/services/ai-runner.ts` の plan/exec 経路、
 * `agents/*\/src/services/output-parser.ts` の CLI stream-json 経路）。しかし
 * `modelUsage` には本体モデル以外に、SDK が毎ターン付随的に行うセッションタイトル生成
 * （Haiku、`generate_session_title`）・サブエージェント（Task）・コンテキスト圧縮（compaction）
 * の使用量も同じマップに並ぶ（Claude Agent SDK 0.3.282 `sdk.d.ts` の `modelUsage` の説明:
 * "main loop, Task subagents, sidechains, and internal calls such as compaction"）。
 * 列挙順は API 呼び出し順であって「主犯」順ではないため、先頭キーが Haiku になった瞬間に
 * 会話履歴の Model 列が丸ごと Haiku 表示になる事故が起きていた。
 *
 * 同種の事故は raw-completion（ゲーム席）経路で 2026-09-20 に一度発見・是正済み
 * （`resolveRawUsedModel()`、`agents/*\/src/services/raw-completion-mode.ts`）。ただし当時は
 * 意図的に raw 経路だけを対象にし、plan/exec・CLI stream-json・terminal モードは
 * 「従来どおり先頭キーのまま変更しない」と明記して据え置いていた（`doc/changelog.md`
 * 2026-09-20 エントリ参照）。本サイクルはその据え置き分を含めて全経路へ展開する。
 *
 * `resolveRawUsedModel()` は「テキストを生成した最後の assistant メッセージの model」を
 * 最優先するが、本ファイルの関数は「`modelUsage` マップ自体から選ぶ」場合（CLI
 * stream-json・terminal モード JSONL 集計・サーバー側の既存 DB 行の表示補正）に使う、より
 * 単純な判定を提供する。
 *
 * `packages/shared` の既存流儀（`model-pricing.ts` / `opencode-args.ts` と同じ）を守り、
 * 外部 import ゼロの純関数のみで構成する。
 */

/**
 * `modelUsage` の1エントリから「出力トークン数」を安全に取り出す（欠落・非数値は 0）。
 * SDK 形式（キー名 `outputTokens`）と terminal モード JSONL 集計形式（キー名 `output`、
 * `agents/linux/src/services/terminal-parser.ts` の `parseSessionJsonlUsage()` が書く形）の
 * **両方のキー名**に対応する。
 */
function readOutputTokensAnyShape(entry: unknown): number {
  if (!entry || typeof entry !== 'object') return 0;
  const e = entry as Record<string, unknown>;
  const v = typeof e.outputTokens === 'number' ? e.outputTokens : e.output;
  return typeof v === 'number' && Number.isFinite(v) ? v : 0;
}

/**
 * `modelUsage` の中から「本体モデル」を選ぶ。出力トークン数が最大のキーを採用する
 * （タイトル生成等の内部呼び出しは出力が数十トークン程度しかなく、本体モデルの出力と
 * 比べれば必ず負けるため。`resolveRawUsedModel()` 第3候補と同じ考え方）。
 *
 * 全エントリの出力トークン数が 0（空レスポンス等）の場合は、判定材料が無いため
 * 従来どおり先頭キーにフォールバックする（挙動を壊さない）。
 *
 * @param modelUsage `AiUsageData.modelUsage`（null/undefined/空オブジェクトも許容）
 * @returns 本体モデルのキー名。`modelUsage` が空・無効なら `undefined`
 */
export function pickMainModelFromUsage(modelUsage: Record<string, unknown> | null | undefined): string | undefined {
  if (!modelUsage || typeof modelUsage !== 'object') return undefined;
  const keys = Object.keys(modelUsage);
  if (keys.length === 0) return undefined;

  let best: string | undefined;
  let bestTokens = -1;
  for (const key of keys) {
    const tokens = readOutputTokensAnyShape(modelUsage[key]);
    if (tokens > bestTokens) {
      best = key;
      bestTokens = tokens;
    }
  }
  // 全エントリ 0 トークンなら判定材料が無い → 先頭キー（従来挙動）にフォールバック
  if (bestTokens <= 0) return keys[0];
  return best;
}

/** `resolveDisplayModel()` が受け取る `usageData` の一部（duck-typing、外部 import ゼロを維持） */
export interface UsedModelDisplayInput {
  /** 保存済みの使用モデル名（旧「先頭キー」方式で誤判定されている可能性がある） */
  model?: string | null;
  /** モデル別使用量マップ（キー=モデル名） */
  modelUsage?: Record<string, unknown> | null;
}

/**
 * 既存 DB 行（`Message.usageData`）の表示用に「使用モデル」を補正する。DB の値は書き換えず、
 * 読み出し時にその場で正しい値を導出する（何度呼んでも同じ結果になる純関数）。
 *
 * - `modelUsage` が無い/空（Devin・codex・opencode 等、単一キー運用の経路）なら `usageData.model`
 *   をそのまま返す（挙動不変）。
 * - `usageData.model` が既に `modelUsage` の中で出力トークン最大のキーと一致するなら、
 *   そのまま返す（無駄な差し替えをしない）。
 * - 一致しない（＝先頭キー方式で誤判定されている）場合は `pickMainModelFromUsage()` の結果を返す。
 *
 * @param usageData `Message.usageData`（JSON、null/undefined も許容）
 * @returns 補正後の使用モデル名。導出できなければ `null`
 */
export function resolveDisplayModel(usageData: UsedModelDisplayInput | null | undefined): string | null {
  if (!usageData) return null;
  const storedModel = usageData.model ?? null;
  const modelUsage = usageData.modelUsage;

  if (!modelUsage || typeof modelUsage !== 'object' || Object.keys(modelUsage).length === 0) {
    return storedModel;
  }

  const mainModel = pickMainModelFromUsage(modelUsage);
  if (mainModel === undefined) return storedModel;
  if (storedModel !== null && Object.prototype.hasOwnProperty.call(modelUsage, storedModel)) {
    const storedTokens = readOutputTokensAnyShape(modelUsage[storedModel]);
    const mainTokens = readOutputTokensAnyShape(modelUsage[mainModel]);
    if (storedTokens >= mainTokens) return storedModel;
  }
  return mainModel;
}
