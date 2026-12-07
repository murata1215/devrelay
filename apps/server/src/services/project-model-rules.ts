/**
 * プロジェクトモデル固定サイクル（2026-12-07）: 「プロジェクト / スレッドごとに使うモデルを決める」
 * ための純関数（外部 import ゼロ。`project-ai-rules.ts` と同じ流儀）。
 *
 * 背景: モデルは「人 × AI × plan/exec」の個人設定しか無く、opencode のように 1 つの AI で
 * 多数のモデルを使い分ける場合、毎回手で切り替える必要があった。
 *
 * 優先順位（上ほど強い）:
 *   呼び出し元の明示指定 → スレッド（`l!`） → プロジェクト（`l`） → 個人設定（`l me:`） → 組織既定 → CLI 標準
 * 組織がモデルをロックしている人は、スレッド/プロジェクトの固定も効かない。
 */

/** `DEVRELAY_PROJECT_MODEL` キルスイッチ（既定 ON、`'0'` のときだけ無効） */
export function isProjectModelEnabled(raw: string | undefined): boolean {
  return raw !== '0';
}

export interface DecideScopedModelInput {
  enabled: boolean;
  /** このターンで実際に動く AI（差し替え後） */
  resolvedAiTool: string;
  sessionAiTool?: string | null;
  sessionModel?: string | null;
  projectAiTool?: string | null;
  projectModel?: string | null;
}

export type ScopedModelSource = 'thread' | 'project';

/**
 * スレッド/プロジェクトに固定されたモデルを選ぶ。該当が無ければ null（＝個人設定へ）。
 *
 * 固定値は「それを決めたときの AI」で動くときだけ使う（`a!` で別の AI にしたスレッドや、
 * AI が無断で差し替わったターンに、違う会社のモデル ID を渡さないため）。
 * モデル一覧との照合はしない（一覧に載る前の新しいモデルも固定できるようにする）。
 */
export function decideScopedModel(input: DecideScopedModelInput): { model: string; source: ScopedModelSource } | null {
  if (!input.enabled) return null;
  if (input.sessionModel && input.sessionAiTool === input.resolvedAiTool) {
    return { model: input.sessionModel, source: 'thread' };
  }
  if (input.projectModel && input.projectAiTool === input.resolvedAiTool) {
    return { model: input.projectModel, source: 'project' };
  }
  return null;
}

export type ResolvePinValueResult =
  | { ok: true; model: string; inCatalog: boolean }
  | { ok: false; reason: 'outOfRange' | 'ambiguous' | 'unsafe' | 'scopedSyntax'; candidates?: string[] };

/**
 * `l <値>` / `l! <値>` の値をモデル ID に解決する。
 * 1. 番号（一覧の何番目か）
 * 2. ID の完全一致（大文字小文字無視）
 * 3. `provider/` を省いた後ろ部分の完全一致 → 前方一致（1 件だけなら採用、複数なら ambiguous）
 * 4. どれにも当たらなければ一覧外の ID としてそのまま許可（呼び出し側が警告を出す）
 */
export function resolvePinValue(value: string, catalogIds: readonly string[]): ResolvePinValueResult {
  const v = value.trim();
  // CLI 引数・TOML インジェクション防止（`@devrelay/shared` の isUnsafeModelId と同一の条件）
  if (!v || v.length > 200 || /["'`;$\s]/.test(v)) return { ok: false, reason: 'unsafe' };
  // 個人設定用の書き方（plan:/exec:/<tool>:）は固定には使えない
  if (/^(plan|exec|me|claude|codex|gemini|devin|opencode):/i.test(v)) return { ok: false, reason: 'scopedSyntax' };

  if (/^\d+$/.test(v)) {
    const id = catalogIds[Number(v) - 1];
    return id ? { ok: true, model: id, inCatalog: true } : { ok: false, reason: 'outOfRange' };
  }

  const lower = v.toLowerCase();
  const exact = catalogIds.find((id) => id.toLowerCase() === lower);
  if (exact) return { ok: true, model: exact, inCatalog: true };

  const tail = (id: string) => id.slice(id.lastIndexOf('/') + 1).toLowerCase();
  let matches = catalogIds.filter((id) => tail(id) === lower);
  if (matches.length === 0) matches = catalogIds.filter((id) => tail(id).startsWith(lower));
  if (matches.length === 1) return { ok: true, model: matches[0], inCatalog: true };
  if (matches.length > 1) return { ok: false, reason: 'ambiguous', candidates: [...matches] };

  return { ok: true, model: v, inCatalog: false };
}
