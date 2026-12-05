/**
 * Devin 料金可視化サイクル: モデル単価の構造化 + メッセージ単位のコスト解決。
 *
 * 【背景】`Message.usageData`（`AiUsageData`、types.ts）には Claude Agent SDK が返す実額
 * `modelUsage[model].costUSD` が既に保存されている（実 DB 実測: aiTool='claude' の 97% に存在、
 * 累計 $59,625.64 相当）。一方 Devin はローカル CLI 実行のため金額 API を持たず、ATIF
 * （`devin --export`）のトークン数 × 公開単価から**推定**する以外に手段が無い
 * （self-serve/Team プランは ACU 表記が廃止され「included quota + 超過分は API pricing」に
 * 移行済みのため、この近似は実課金にかなり近い）。
 *
 * 【単価の正は description】単価の数値そのものは `constants.ts` の `AI_MODEL_CATALOG.devin`
 * の description 文字列（`devin models list --format json` 実測、直近は 2026-11-26 の
 * Sonnet 5.5 モデル名洗い替えサイクルで Claude 系ファミリーのみ再実測。他ベンダーは 2026-09-28 時点）が正。
 * ここではそれを機械可読な構造体として複製する。二重管理は `model-pricing.test.mjs` が
 * description との数値一致を検査することで防止する。
 *
 * 【方針: 未知単価への fallback は禁止】カタログに無いモデル（DB 実測で確認された
 * `kimi-k2-7` / `swe-1-7-*` / `MODEL_PRIVATE_11` 等）や、CLI 選択用のエイリアス ID
 * （`opus`/`sonnet`/`gpt`/`gemini`/`swe`/`codex` — ATIF が実際に報告するのは解決後の
 * 具体モデル名であり、これらのエイリアスが `usageData.model` に現れることは無い）には
 * 単価を追加しない。未知の単価に近似値を当てるとコストが静かに誤った値になるため、
 * 該当モデルは常に「単価不明」として扱う（`resolveMessageCost` が `usd: null` を返す）。
 *
 * この関数群は `packages/shared` の既存流儀（Node API 非依存、純関数のみ）を守る。
 */

import type { AiUsageData } from './types.js';

/** USD per 1,000,000 トークンの単価。`free: true` は「単価不明」ではなく「確定で無料」を表す */
export interface ModelPrice {
  /** 入力トークン単価（USD / 1M tokens） */
  input: number;
  /** キャッシュ読み込みトークン単価（USD / 1M tokens） */
  cacheRead: number;
  /** 出力トークン単価（USD / 1M tokens） */
  output: number;
  /** true の場合コストは常に $0（無料枠。単価不明の undefined とは明確に区別する） */
  free?: boolean;
}

/**
 * Devin モデルの単価テーブル（USD per 1M tokens）。
 * キーは `AI_MODEL_CATALOG.devin` の family slug（ドット表記、例: `claude-opus-5.5`）と一致させる。
 * `-fast` 版は単価が別（`claude-opus-5.5`/`claude-fable-5.2` の description に明記されている2件のみ判明）
 * なので独立したキー `<id>-fast` として持つ。それ以外のモデルの `-fast` 単価は不明のため追加しない。
 *
 * 値の出典: `packages/shared/src/constants.ts` の `AI_MODEL_CATALOG.devin` 各 description。
 * 数値を変更する場合は description 側も同時に更新すること（`model-pricing.test.mjs` が検査する）。
 */
export const DEVIN_MODEL_PRICING: Record<string, ModelPrice> = {
  'claude-fable-5.2': { input: 8, cacheRead: 0.2, output: 40 },
  'claude-fable-5.2-fast': { input: 16, cacheRead: 0.4, output: 80 },
  'claude-opus-5.5': { input: 4, cacheRead: 0.2, output: 20 },
  'claude-opus-5.5-fast': { input: 8, cacheRead: 0.4, output: 40 },
  'claude-opus-5': { input: 5, cacheRead: 0.5, output: 25 },
  'claude-fable-5.1': { input: 10, cacheRead: 0.25, output: 50 },
  'claude-sonnet-5.5': { input: 2, cacheRead: 0.1, output: 10 },
  'claude-sonnet-5': { input: 2, cacheRead: 0.2, output: 10 },
  'claude-haiku-5.5': { input: 0.1, cacheRead: 0.01, output: 0.5 },
  'claude-haiku-4.5': { input: 1, cacheRead: 0.1, output: 5 },
  'gpt-6-sol': { input: 2, cacheRead: 0.2, output: 10 },
  'gpt-6-astra': { input: 10, cacheRead: 1, output: 50 },
  'gpt-6-luna': { input: 0.1, cacheRead: 0.01, output: 0.5 },
  'gpt-5.6-terra': { input: 2, cacheRead: 0.2, output: 12 },
  'gpt-5.6-luna': { input: 0.2, cacheRead: 0.02, output: 1.2 },
  'gpt-5.3-codex': { input: 1.75, cacheRead: 0.17, output: 14 },
  'gemini-3.8-flash': { input: 0.75, cacheRead: 0.08, output: 3.75 },
  'gemini-3.1-pro': { input: 2, cacheRead: 0.2, output: 12 },
  'swe-2': { input: 0, cacheRead: 0, output: 0, free: true },
  'glm-5.3': { input: 1.4, cacheRead: 0.26, output: 4.4 },
  'deepseek-v4.1-flash': { input: 0.22, cacheRead: 0.01, output: 0.66 },
};

/** `normalizeDevinModelId` の戻り値 */
export interface NormalizedDevinModelId {
  /** 正規化後の ID（`DEVIN_MODEL_PRICING` 照合用）。判別できなければ元の値に近い形をそのまま返す */
  id: string;
  /** `-fast` サフィックスが付いていたか（単価が別のため呼び出し側で個別に解決する） */
  fast: boolean;
  /** `[1m]` 等の長文脈サフィックスが付いていたか（現状 pricing への反映は無し。将来拡張用の記録） */
  longContext: boolean;
}

/** 推論量サフィックス（単価は変わらないため単純に取り除く。`swe-1-7-lightning` 等の実測込み） */
const EFFORT_SUFFIX_RE = /-(low|medium|high|xhigh|max|lightning|priority)$/;
/** ハイフン区切りの2桁バージョン番号をドット表記へ復元（例: `gpt-5-6-luna` → `gpt-5.6-luna`） */
const DIGIT_DASH_DIGIT_RE = /(\d)-(\d)(?=-|$)/g;

/**
 * DB 実測（15種）で確認された Devin の実際の `usageData.model` 表記をカタログ照合用に正規化する。
 * 例: `claude-sonnet-5-medium` → `claude-sonnet-5`、`gpt-5-6-luna-medium` → `gpt-5.6-luna`、
 * `claude-opus-4-6[1m]` → `claude-opus-4.6`（カタログに無いため結果的に単価不明のまま）。
 *
 * 【2026-10-08 修正】ATIF は `steps[].extra.generation_model`（機械可読 slug、例:
 * `claude-opus-5-5-high`）の代わりに `agent.model_name`（人間可読表示名、例: `Claude Opus 5.5`）
 * しか返さないことがある（実機確認: 古い Devin CLI は ATIF 自体が `steps`/`final_metrics` を
 * 含まない簡易形式を出力する）。カタログの非エイリアス全 16 件で
 * `name.toLowerCase().replace(/\s+/g, '-') === id` が成立する（`model-catalog.test.mjs` が固定）
 * ため、小文字化 + 空白→ハイフン変換を**無条件で**行うことで両表記を同一 ID へ正規化する。
 * `SWE-2` / `GPT-5.3-Codex` のように空白を含まない表示名もあるため、変換を空白の有無で
 * 条件分岐してはいけない（条件分岐するとこの 2 件だけ正規化漏れが残る）。
 * @param raw ATIF 由来の生のモデル ID 文字列（slug または表示名）
 */
export function normalizeDevinModelId(raw: string): NormalizedDevinModelId {
  let id = typeof raw === 'string' ? raw.trim().toLowerCase().replace(/\s+/g, '-') : '';
  let longContext = false;
  let fast = false;

  // [1m] 等の角括弧サフィックスを剥がす（例: claude-opus-4-6[1m]）
  const bracketMatch = id.match(/\[[^\]]*\]$/);
  if (bracketMatch) {
    longContext = true;
    id = id.slice(0, -bracketMatch[0].length);
  }

  // -fast サフィックス（単価が別。剥がした上で呼び出し側が `<id>-fast` を個別に照合する）
  if (id.endsWith('-fast')) {
    fast = true;
    id = id.slice(0, -'-fast'.length);
  }

  // 推論量サフィックス（単価は変わらないので単純に剥がす）
  id = id.replace(EFFORT_SUFFIX_RE, '');

  // ハイフン区切りのバージョン番号をドット表記へ復元
  id = id.replace(DIGIT_DASH_DIGIT_RE, '$1.$2');

  return { id, fast, longContext };
}

/**
 * 正規化済み ID から Devin の単価を引く。`-fast` は専用エントリが無ければ
 * **非 fast の単価を流用しない**（-fast は通常より高額と判明しているため、
 * 流用すると過小評価になる。単価不明として扱うほうが安全）。
 * @param rawModelId ATIF 由来の生のモデル ID（null/undefined も許容）
 * @returns 単価が判明していれば `ModelPrice`、不明なら `undefined`
 */
export function resolveDevinModelPrice(rawModelId: string | null | undefined): ModelPrice | undefined {
  if (!rawModelId) return undefined;
  const { id, fast } = normalizeDevinModelId(rawModelId);
  if (fast) {
    return DEVIN_MODEL_PRICING[`${id}-fast`];
  }
  return DEVIN_MODEL_PRICING[id];
}

/**
 * 2026-10-02 実機事故（組織デフォルト Opus 5.5 設定済みの devin 機で swe-2 が使われた）対策。
 *
 * 「最新に自動追従する」エイリアス（`AI_MODEL_CATALOG.devin` のエイリアス系エントリ）は
 * CLI バージョンによって無警告で解決先が変わる仕様（rules/project.md 参照）であり、
 * 要求モデルと実モデルが一致しなくて当然のため比較対象から除外する。
 * `adaptive` も品質/コストを動的選択する専用モデルのため同様に除外する。
 *
 * `export` している理由: `model-pricing.test.mjs` がカタログ駆動の正規化テスト
 * （`AI_MODEL_CATALOG.devin` を走査してエイリアスだけ除外）でこの Set を直接参照するため。
 */
export const DEVIN_MODEL_TRACKING_ALIASES = new Set(['adaptive', 'opus', 'sonnet', 'haiku', 'gpt', 'codex', 'gemini', 'swe']);

/**
 * `--model` で要求した Devin モデルと、ターン終了後に ATIF から実測できた実際のモデルが
 * 食い違っているかどうかを判定する（`normalizeDevinModelId()` で family slug + fast フラグへ
 * 正規化して比較）。
 *
 * 2026-10-02 実機事故の教訓: Devin が要求モデルを黙って別モデルへ振り替えても（アカウント未解放・
 * レート制限等）DevRelay 側はそれを検知する手段が無く、「組織デフォルトを設定したのに反映されない」
 * ことに利用者が気づくまで放置される。この関数はその不一致を検出するためだけに存在し、
 * 価格解決（`resolveDevinModelPrice`）には使わない。
 *
 * - `requestedModel` が未指定（`--model` を付けずに起動した、または追従エイリアスを指定した）
 *   場合や、`actualModel` が ATIF から取得できなかった場合は、比較不能として `false` を返す
 *   （静かなフォールバック禁止の原則上「不明」と「不一致」は意味が異なるため、不明を不一致として
 *   誤報しない）。
 * - `-fast` の有無が違う場合も不一致として扱う（単価が別のため実質別モデル）。
 *
 * 【既知の限界】ATIF が `agent.model_name`（表示名）しか返さないターンでは、要求モデルが
 * `-fast` 版（例: `claude-opus-5.5-fast`）だったとしても表示名に `-fast` の痕跡が無いため
 * 判別できず、`fast` の有無不一致として誤検知し続ける（`model-pricing.test.mjs` に許容する
 * 既知の誤検知として固定済み）。根治するには実測 baseline に「表示名由来か slug 由来か」の
 * provenance を保存する必要があり、現状は未対応。
 *
 * @param requestedModel Agent が devin に `--model` で渡した値（渡さなかった場合は undefined/null）
 * @param actualModel ATIF（`devin --export`）から実測できたモデル ID（取得できなければ undefined/null）
 */
export function detectDevinModelMismatch(
  requestedModel: string | null | undefined,
  actualModel: string | null | undefined,
): boolean {
  if (!requestedModel || !actualModel) return false;
  if (DEVIN_MODEL_TRACKING_ALIASES.has(requestedModel.trim().toLowerCase())) return false;
  const requested = normalizeDevinModelId(requestedModel);
  const actual = normalizeDevinModelId(actualModel);
  return requested.id !== actual.id || requested.fast !== actual.fast;
}

/** コスト計算に使う4種のトークン数（Claude 互換キーの `usage` から取り出した後の形） */
export interface UsageTokenCounts {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheCreationTokens: number;
}

/**
 * トークン数 × 単価で USD を計算する。
 * `cacheCreation`（キャッシュ書き込み）は Devin の公開単価表に列が無い。Anthropic の実測
 * （料金可視化サイクルでの校正: 実 `costUSD` の残差から「入力単価 × 1.25」相当と確認済み
 * — 実例: `costUSD=1.5069985` の in/cacheRead/out 3項合計 $0.129 を差し引いた残差 $1.378 が
 * cache-write 220,462 トークン分 ≒ $6.25/MTok = 入力単価 $5 × 1.25 と一致）を初期値として
 * Devin モデルにも同倍率を適用する。UI 側では「仮定値」であることを明示すること。
 * @param price モデル単価
 * @param tokens トークン数（4種）
 */
export function estimateCostUsd(price: ModelPrice, tokens: UsageTokenCounts): number {
  if (price.free) return 0;
  const MTOK = 1_000_000;
  const cacheWritePrice = price.input * 1.25;
  return (
    (tokens.inputTokens / MTOK) * price.input +
    (tokens.cacheReadTokens / MTOK) * price.cacheRead +
    (tokens.outputTokens / MTOK) * price.output +
    (tokens.cacheCreationTokens / MTOK) * cacheWritePrice
  );
}

/**
 * Devin（ATIF 由来）の `usage` を、Devin の実請求と同じ課金区分のトークン数に変換する。
 *
 * 【2026-11-09 請求照合で確定】Devin の `input_tokens` は**キャッシュ読み込み分を内包した総入力**
 * （全ターンで `cache_read_input_tokens <= input_tokens`）。旧実装は総入力を通常入力単価で数えた
 * うえでキャッシュ読み込みを別途足していたため二重計上になり、画面の推定が請求の約 5 倍に出ていた。
 * Devin の請求は「キャッシュに乗っていない新規入力（総入力 − キャッシュ読み込み）を全量
 * キャッシュ書き込み単価（入力単価 × 1.25）」で計上しており、次の 2 件で 1 セント単位まで一致した:
 * - sa-makino 2026-11-04 08:00 UTC 〜 11-09 の 20 ターン合計 $9.58（Devin CLI 請求 $9.58）
 * - 300z0285（exuser40 機）2026-11-03 PST の 1 ターン $3.43（同日の請求増分 $3.43）
 * Devin の請求サイクル境界は米国太平洋時間 0 時（= 08:00 UTC）。
 *
 * `cache_creation_input_tokens` が将来 Devin から報告された場合は、それを書き込み分として採用し、
 * 残り（総入力 − 読み込み − 書き込み）を通常入力として扱う。
 * @param usage `usageData.usage`（Claude 互換キー）
 */
export function devinUsageToTokenCounts(usage: {
  input_tokens?: number;
  output_tokens?: number;
  cache_read_input_tokens?: number;
  cache_creation_input_tokens?: number;
}): UsageTokenCounts {
  const input = usage.input_tokens ?? 0;
  const cacheRead = usage.cache_read_input_tokens ?? 0;
  const reportedCreation = usage.cache_creation_input_tokens ?? 0;
  const fresh = Math.max(input - cacheRead, 0);
  if (reportedCreation > 0) {
    return {
      inputTokens: Math.max(fresh - reportedCreation, 0),
      outputTokens: usage.output_tokens ?? 0,
      cacheReadTokens: cacheRead,
      cacheCreationTokens: reportedCreation,
    };
  }
  return {
    inputTokens: 0,
    outputTokens: usage.output_tokens ?? 0,
    cacheReadTokens: cacheRead,
    cacheCreationTokens: fresh,
  };
}

/** `modelUsage` エントリの outputTokens を安全に数値で取り出す（欠落・非数値は 0） */
function readModelUsageOutputTokens(entry: unknown): number {
  if (entry && typeof entry === 'object') {
    const v = (entry as Record<string, unknown>).outputTokens;
    if (typeof v === 'number' && Number.isFinite(v)) return v;
  }
  return 0;
}

/**
 * 表示・集計用に「そのターンで実際に応答したモデル」を決める（2026-11-25）。
 *
 * 旧 Agent（2026-11-25 以前）は通常経路で `modelUsage` の**先頭キー**を `usageData.model` に
 * 記録しており、先頭は SDK 内部のタイトル生成（Haiku）であることが多かった（会話履歴の Model 列が
 * 全件 haiku になった件）。新 Agent は応答文を書いた assistant メッセージのモデルを記録する。
 *
 * 判定: `usageData.model` が `modelUsage` の先頭キーと一致し、かつ別のキーの outputTokens の方が
 * 多い場合のみ「旧 Agent の誤記録」とみなし、outputTokens 最大のキーを返す。
 * それ以外（キー 1 つの Devin/Gemini、新 Agent の記録）は `usageData.model` をそのまま返す。
 * @param usageData `Message.usageData`
 */
export function resolveUsageModel(usageData: AiUsageData | null | undefined): string | null {
  if (!usageData) return null;
  const recorded = usageData.model ?? null;
  const mu = usageData.modelUsage;
  if (!mu || typeof mu !== 'object') return recorded;
  const entries = Object.entries(mu as Record<string, unknown>);
  if (entries.length === 0) return recorded;
  if (entries.length === 1) return recorded ?? entries[0][0];

  let bestKey = entries[0][0];
  let bestTokens = -1;
  for (const [key, entry] of entries) {
    const t = readModelUsageOutputTokens(entry);
    if (t > bestTokens) {
      bestKey = key;
      bestTokens = t;
    }
  }
  if (!recorded) return bestKey;
  // 2026-11-26: 旧実装は「recorded が modelUsage の**先頭キー**と一致するときだけ」補正していたが、
  // PostgreSQL jsonb はオブジェクトキーを「長さ→辞書順」で並べ替えて保存するため、DB から読み戻した
  // JSON の先頭キーは SDK が実際に返した順序と一致しない（実 DB で確認: `claude-opus-5-5`（15文字）が
  // `claude-haiku-4-5-20251001`（25文字）より短いため常に先頭に来る。旧 Agent が記録した
  // `model:'claude-haiku-...'` は一致条件 `recorded === entries[0][0]` を満たせず、補正が一切効いて
  // いなかった）。先頭キーとの比較はやめ、「recorded が modelUsage に存在しない、または
  // outputTokens が最大のモデルより明らかに少ない」場合に限って補正する（キーの並び順に依存しない）。
  const recordedEntry = (mu as Record<string, unknown>)[recorded];
  const recordedTokens = recordedEntry !== undefined ? readModelUsageOutputTokens(recordedEntry) : -1;
  if (recordedTokens < bestTokens) return bestKey;
  return recorded;
}

/** コストの出所。`enterprise` は Devin Enterprise API 連携（未実装）用に予約済み */
export type CostSource = 'sdk' | 'estimate' | 'enterprise' | 'unknown';

/** `resolveMessageCost` の戻り値 */
export interface ResolvedMessageCost {
  /** 推定/実測コスト（USD）。不明時は null（`0` と区別する） */
  usd: number | null;
  source: CostSource;
  /** 参照したモデル ID（`usageData.model`。無ければ null） */
  model: string | null;
}

/**
 * `Message.usageData` から表示用のコストを解決する。優先順位:
 * 1. Claude Agent SDK が返す実額 `modelUsage[model].costUSD`（`source: 'sdk'`）
 * 2. `usageData.tool === 'devin'` かつ単価が判明しているモデル（`source: 'estimate'`）
 * 3. それ以外は `source: 'unknown'`（`usd: null`。**`0` にしない**）
 *
 * 【`usageData.tool` を厳密に要求する理由】`Session.aiTool` は `l` コマンドでセッション横断に
 * 上書きされる可変値のため、ツール切替後のセッションには過去ターンの実ツールが残る
 * （実 DB で確認済み: `aiTool='devin'` のセッションに Claude 時代の行が混入）。
 * `Session.aiTool` を信用して Devin 推定を当てると、実は Claude だった行を誤って
 * Devin 単価で計算してしまう恐れがあるため、**`usageData.tool` が明示的に `'devin'` の
 * ときのみ**推定コストを計算する。この明示フィールドは料金可視化サイクル以降の新しい
 * ターンにのみ付与されるため、既存の古い Devin メッセージ（今回の ATIF バグ修正前に
 * 記録されたもの）は Agent 更新後の新しいターンが記録されるまで `unknown` のままになる
 * （これは意図した挙動。壊れたゼロ値を推定コストとして表示しないため）。
 *
 * 【2026-11-26: `modelUsage[model].costUSD` はセッション（= Claude Code のレジューム単位の
 * 会話トランスクリプト）累計であり、1 ターン分の金額ではない】実 DB を 1 セッション内で
 * 時系列に追跡し確認した（`doc/devlog/` 参照）:
 *   - 通常のチャット往復では「今回の累計 − 前回ターンの累計」が同じターンの `usage.output_tokens`
 *     と完全一致する（例: 累計 4086→17007 の差 12921 は、その回の `usage.output_tokens=12921` と一致）。
 *   - ツール呼び出しを何度も挟む exec ターン（SDK 内部で複数回の assistant 応答が走る）では、
 *     `usage.output_tokens` は**最後の内部ターンの分しか**反映しないため、累計の差分の方がずっと
 *     大きくなる（実例: 1 メッセージで累計が 15251→93285 と +78034 増えたが、そのメッセージ自身の
 *     `usage.output_tokens` は 4107 のみだった）。`usage` 側を信用すると exec ターンの実費を
 *     大きく過小評価する。
 *   よって 1 ターンの実費は「このメッセージの累計コスト − 同一セッション内で直前の AI ターンの
 *   累計コスト」で求める（同じモデルキー同士で差分）。`previousUsageData` を渡さない呼び出しは
 *   セッション最初のターン相当として扱われ、累計値をそのまま返す（従来どおり）。
 *   ※ 直前の累計より減っている（モデル切替・トランスクリプトのリセット等）場合は、差分ではなく
 *   今回の累計値をそのまま使う（負のコストを返さないためのフォールバック）。
 * @param usageData `Message.usageData`（null/undefined も許容）
 * @param previousUsageData 同一セッション内で直前の AI ターンの `usageData`（無ければ省略可。
 *   省略時はセッション最初のターンとして扱い、累計値をそのまま 1 ターン分として返す）
 */
export function resolveMessageCost(
  usageData: AiUsageData | null | undefined,
  previousUsageData?: AiUsageData | null
): ResolvedMessageCost {
  if (!usageData) return { usd: null, source: 'unknown', model: null };

  const model = resolveUsageModel(usageData);

  // 1. SDK 実測値（Claude）。モデルキーごとに「今回の累計 − 前回ターンの累計」を合算する
  if (usageData.modelUsage && typeof usageData.modelUsage === 'object') {
    const prevModelUsage = previousUsageData?.modelUsage && typeof previousUsageData.modelUsage === 'object'
      ? (previousUsageData.modelUsage as Record<string, unknown>)
      : undefined;
    let sum = 0;
    let found = false;
    for (const [key, entry] of Object.entries(usageData.modelUsage as Record<string, unknown>)) {
      const costUSD = entry && typeof entry === 'object' ? (entry as Record<string, unknown>).costUSD : undefined;
      if (typeof costUSD !== 'number' || !Number.isFinite(costUSD)) continue;
      found = true;

      let prevCostUSD = 0;
      const prevEntry = prevModelUsage?.[key];
      const p = prevEntry && typeof prevEntry === 'object' ? (prevEntry as Record<string, unknown>).costUSD : undefined;
      if (typeof p === 'number' && Number.isFinite(p)) prevCostUSD = p;

      const delta = costUSD - prevCostUSD;
      sum += delta >= 0 ? delta : costUSD;
    }
    if (found) {
      return { usd: sum, source: 'sdk', model };
    }
  }

  // 2. Devin 推定値（usageData.tool が明示的に 'devin' の場合のみ）
  if (usageData.tool === 'devin' && model) {
    const price = resolveDevinModelPrice(model);
    if (price) {
      // 総入力からキャッシュ読み込みを差し引き、新規入力はキャッシュ書き込み単価で計上する
      // （Devin 請求と一致することを実データで確認済み。`devinUsageToTokenCounts` 参照）
      const usd = estimateCostUsd(price, devinUsageToTokenCounts(usageData.usage ?? {}));
      return { usd, source: 'estimate', model };
    }
  }

  // 3. 単価不明・ツール不明・データ無し
  return { usd: null, source: 'unknown', model };
}

/**
 * 利用料集計サイクル（2026-11-26）: この 1 ターンを利用料（Usage 画面・サイネージ）の
 * 合計金額に含めるか。
 *
 * 【背景】Claude Code は基本サブスク（Teams/Max 等）の定額契約で、`modelUsage[model].costUSD`
 * （SDK が「もし従量課金だったら」で計算する参考値）が入っていても実際には追加請求されない。
 * 一方 Devin はオンデマンド従量課金（または Teams プランの枠超過分）が実際に請求される。
 * 両方を単純合算すると、実際の追加支出ではない Claude のサブスク分まで「使った金額」に
 * 混ざってしまい、実請求と大きく乖離する（2026-11-26 実測: 10月 $4,472.62 のうち
 * Devin 以外が $142.86、11月は $647.28）。
 *
 * 【判定】Devin のターン（`usageData.tool === 'devin'`）は常に含む。Claude のターンは、
 * 従量課金（API キー）で実行された明示的な印があるときだけ含む。現時点では Agent 側が
 * その印（`apiKeySource` 相当）を記録していないため、Claude のターンは常にサブスク扱いで
 * 除外される（将来 Agent が記録するようになれば、ここに判定を追加する）。
 *
 * 会話履歴のコスト列（`GET /api/conversations`）は `resolveMessageCost()` の参考値を
 * そのまま表示し続けるため、本関数の対象外（利用料集計のみで使う）。
 */
export function isBillableUsage(usageData: AiUsageData | null | undefined): boolean {
  if (!usageData) return false;
  return usageData.tool === 'devin';
}
