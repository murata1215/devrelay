/**
 * MCP `list_projects` に「最近使った順」オプションを追加するサイクル（2026-12-06）。
 * 判定・整形の純関数群。外部 import ゼロ（node:test から dist/ を直接 import する。
 * thread-scope.ts / thread-list-filter.ts と同じ流儀）。
 *
 * 【設計判断】`Project.lastUsedAt` は書き込みコードが存在しないため使えない
 * （調査で確認。`prisma.project.update` の全呼び出しに当該フィールドが無い）。
 * 代わりに `Session.lastActiveAt`（最終プロンプト送信時刻。ask_project/submit_instruction/
 * チャット双方で touchSessionActivity() が更新する）と `Session.startedAt`
 * （lastActiveAt が null のときの代用、既存の threadSortKey と同じ規約）から
 * 「プロジェクトの最終アクティビティ時刻」を導出する。ビルド（BuildLog）は
 * 必ず exec プロンプト送信の Session に属し、そのプロンプト送信自体が同じ Session の
 * lastActiveAt を更新するため、ビルド単独が最新アクティビティになることは構造的に無い。
 * よって Session の集約だけで「最後の指示/質問/ビルド」の新しい方を表せる
 * （AI 応答の到着時刻は意図的に含めない。要望に無く、Message への追加集約が要る割に
 * 順位がほぼ変わらないため）。
 */

/** `sortBy:'recent'` の既定件数（音声での読み上げ・MCP レスポンス量を考慮） */
export const LIST_PROJECTS_RECENT_DEFAULT_LIMIT = 20;
/** `limit` のクランプ上限 */
export const LIST_PROJECTS_RECENT_MAX_LIMIT = 100;
/** `lastBuildSummary` の切り詰め長（短文に正規化するため） */
export const ACTIVITY_SUMMARY_MAX_LENGTH = 160;

/**
 * `DEVRELAY_MCP_LIST_RECENT` 環境変数を解釈する。
 * 既定 ON（'0' が明示されたときのみ無効）。`DEVRELAY_PLAN_STRICT_CHAT` と同じ流儀。
 */
export function isListProjectsRecentEnabled(raw: string | undefined): boolean {
  return raw !== '0';
}

/** `normalizeListProjectsOptions()` の戻り値型。 */
export interface ListProjectsOptions {
  sortBy: 'name' | 'recent';
  /** `null` = 件数制限なし（従来挙動） */
  limit: number | null;
}

/**
 * MCP `list_projects` の任意引数（`sortBy`/`limit`）を正規化する。
 * - `enabled=false`（キルスイッチ OFF）のときは `sortBy` に何が渡されても常に
 *   `{ sortBy: 'name', limit: null }`（= 従来挙動そのもの）に落とす。
 * - `sortBy` が `'recent'` 以外（省略・`'name'`・不正な値）はすべて `'name'` として扱う
 *   （zod の enum チェックを通った上での呼び出しなので実運用では 'name'|'recent' のみだが、
 *   本関数は型を信頼せず防御的に判定する）。
 * - `limit` は `sortBy==='recent'` のときだけ既定値・上限を適用する
 *   （`sortBy==='name'` では「指定されたときのみ take する」という従来どおりの素朴な動作のため、
 *   呼び出し側が渡した値をそのままクランプして返す。未指定なら null = 制限なし）。
 */
export function normalizeListProjectsOptions(input: {
  sortBy?: string;
  limit?: number;
  enabled: boolean;
}): ListProjectsOptions {
  if (!input.enabled || input.sortBy !== 'recent') {
    // name モード: limit が明示されていればそれだけクランプして使う（任意の素朴な上限）。
    if (input.sortBy === 'recent' && !input.enabled) {
      // キルスイッチ OFF で recent が要求された場合は limit も無視し完全に従来挙動に戻す。
      return { sortBy: 'name', limit: null };
    }
    const limit = typeof input.limit === 'number' && Number.isFinite(input.limit)
      ? Math.min(Math.max(Math.trunc(input.limit), 1), LIST_PROJECTS_RECENT_MAX_LIMIT)
      : null;
    return { sortBy: 'name', limit };
  }
  const limit = typeof input.limit === 'number' && Number.isFinite(input.limit)
    ? Math.min(Math.max(Math.trunc(input.limit), 1), LIST_PROJECTS_RECENT_MAX_LIMIT)
    : LIST_PROJECTS_RECENT_DEFAULT_LIMIT;
  return { sortBy: 'recent', limit };
}

/**
 * プロジェクトの最終アクティビティ時刻（epoch ms）を、`Session` の集約結果から導出する。
 * `max(COALESCE(lastActiveAt, startedAt))` と数学的に同じ値を、Prisma の `groupBy` が
 * 列ごとに返す `_max`（`lastActiveAt` の最大値 / `startedAt` の最大値）2 つから計算する
 * （raw SQL 不要）。
 *
 * 証明: 1 行の Session 内では常に `startedAt <= (lastActiveAt ?? startedAt)`
 * （`lastActiveAt` は作成後の touch でのみ更新されるため、null でなければ startedAt 以降）。
 * したがって `max(COALESCE(lastActiveAt, startedAt))` は「`lastActiveAt` が存在する行の
 * 最大値」と「`lastActiveAt` が無い行の startedAt の最大値」のうち大きい方と一致し、
 * これは `greater(max(lastActiveAt), max(startedAt))` に等しい
 * （`max(startedAt)` は lastActiveAt の有無に関わらず全行から取るため、
 * 「lastActiveAt が無い行の最大 startedAt」を少なくとも覆っている）。
 *
 * 両方 null（= 対象プロジェクトに Session が1件も無い）なら null を返す。
 */
export function resolveProjectActivityAt(input: {
  maxLastActiveAtMs: number | null;
  maxStartedAtMs: number | null;
}): number | null {
  const { maxLastActiveAtMs, maxStartedAtMs } = input;
  if (maxLastActiveAtMs === null && maxStartedAtMs === null) return null;
  if (maxLastActiveAtMs === null) return maxStartedAtMs;
  if (maxStartedAtMs === null) return maxLastActiveAtMs;
  return Math.max(maxLastActiveAtMs, maxStartedAtMs);
}

/** `sortProjectsByRecency()` の入力最小形。 */
export interface ActivitySortable {
  activityAtMs: number | null;
  name: string;
}

/**
 * プロジェクトを「最終アクティビティの新しい順」に並べ替える。
 * `activityAtMs === null`（アクティビティが一度も無い）は末尾に落とす
 * （既存の `orderBy: { lastActiveAt: { sort: 'desc', nulls: 'last' } }` と同じ規約）。
 * 同時刻（または両方 null）は `name` 昇順で安定させる（出力の決定性のため）。
 * 元配列を破壊しない（新しい配列を返す）。
 */
export function sortProjectsByRecency<T extends ActivitySortable>(rows: readonly T[]): T[] {
  return [...rows].sort((a, b) => {
    if (a.activityAtMs === null && b.activityAtMs === null) return a.name.localeCompare(b.name);
    if (a.activityAtMs === null) return 1;
    if (b.activityAtMs === null) return -1;
    if (a.activityAtMs !== b.activityAtMs) return b.activityAtMs - a.activityAtMs;
    return a.name.localeCompare(b.name);
  });
}

/**
 * 複数行・複数文字種の文字列を 1 行の短文に正規化する（表示・読み上げ用）。
 * 改行をスペースに畳み込み、連続空白を単一化し、`maxLength` で切り詰める
 * （切り詰め時は末尾に `…` を付ける）。空文字列・null/undefined は null を返す。
 */
export function normalizeSummaryText(raw: string | null | undefined, maxLength: number): string | null {
  if (typeof raw !== 'string') return null;
  const collapsed = raw.replace(/\s+/g, ' ').trim();
  if (collapsed === '') return null;
  if (collapsed.length <= maxLength) return collapsed;
  return `${collapsed.slice(0, maxLength)}…`;
}
