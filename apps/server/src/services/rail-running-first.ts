/**
 * Pulse 実行中可視性サイクル（2026-12-07）: `GET /api/threads` のページング（`orderBy:
 * lastActiveAt desc` + `take: limit`）で、実行中のスレッドが `lastActiveAt` の古さゆえに
 * ページから溢れて消えてしまう問題への多層防御。
 *
 * 背景: MCP `approve_implementation` が `touchSessionActivity()` を呼んでおらず、承認して
 * exec が始まった後も `Session.lastActiveAt` がプラン投入時刻のまま更新されない既存バグが
 * あった（同サイクルで根治済み、`mcp/tools.ts`）。しかし `lastActiveAt` の更新漏れは今後も
 * 別経路で再発しうるため、「`lastActiveAt` が古くても実行中なら必ず一覧に出す」という
 * 独立した安全策をここに置く。
 *
 * 外部 import ゼロ（`thread-scope.ts` / `thread-list-filter.ts` と同じ流儀。node:test から
 * dist/ を直接 import する）。
 */

export interface MergeRunningFirstInput<T> {
  /** 通常のページ取得結果（`lastActiveAt desc` で `take: limit` 済み） */
  pageRows: T[];
  /** 実行中と判定された行（ページに無いものだけを先頭に差し込む）。順序は呼び出し側に委ねる
   *  （呼び出し側で `lastActiveAt desc` 等にしておけば、その順序がそのまま先頭に乗る） */
  runningRows: T[];
  /** 最終的な件数上限（ページ取得時の `take` と同じ値を渡す） */
  limit: number;
  /** 行の識別子を取り出す関数（`Session.id` 等。`pageRows`/`runningRows` の重複判定に使う） */
  getId: (row: T) => string;
}

/**
 * 実行中の行をページの先頭に差し込み、`limit` 件に切り詰める。
 * - `pageRows` に既に含まれる行は `runningRows` 側から除外する（重複を作らない）
 * - 差し込んだ分だけ、`pageRows` の末尾が `limit` からはみ出した分は切り捨てる
 *   （実行中の行を必ず残すため、代わりに最も古いページ内の行から落ちる）
 */
export function mergeRunningFirst<T>(input: MergeRunningFirstInput<T>): T[] {
  const { pageRows, runningRows, limit, getId } = input;
  const pageIds = new Set(pageRows.map(getId));
  const extraRunning = runningRows.filter((row) => !pageIds.has(getId(row)));
  if (extraRunning.length === 0) return pageRows.slice(0, Math.max(0, limit));
  return [...extraRunning, ...pageRows].slice(0, Math.max(0, limit));
}

/**
 * `DEVRELAY_RAIL_RUNNING_FIRST` キルスイッチの解決。既定 ON（`'0'` が明示されたときのみ無効）。
 * `DEVRELAY_CONVERSATION_RAIL` と同じ流儀。OFF のとき `GET /api/threads` は追加クエリ・
 * マージを一切行わず、従来どおり `lastActiveAt desc` の単純なページングに戻る。
 */
export function isRailRunningFirstEnabled(raw: string | undefined): boolean {
  return raw !== '0';
}
