/**
 * 共用調査モードサイクル（2026-12-05）: クロスユーザー ask（購読/招待）で、所有者が明示列挙した
 * Bash コマンドに限って実行を許可するかを判定する純関数（外部 import ゼロ。
 * `sandbox-dispatch-rules.ts` / `cross-ask-isolation-rules.ts` と同じ流儀）。
 *
 * 背景: 購読型クロスユーザー ask は `CROSS_ASK_TOOLS = ['Read','Grep','Glob']`（Agent 側
 * `cross-ask-scope-rules.ts`）で Bash を構造的に禁止している。根拠は 2026-11-11 の実被害
 * （借りた側の AI が所有者の `~/.claude/projects/*.jsonl` を読み会話記録が漏れ、`ls -lt` で
 * 全プロジェクト名も見えた）だが、DB/NFS を読み取り専用に固めた専用調査端末ではこの前提が
 * 成立せず、Bash が完全に禁止されると調査用途（DB SELECT 等）に使えない。
 *
 * 判定の芯（既定は禁止——1つでも欠ければ Bash は開かない。fail-closed）:
 * 1. `DEVRELAY_SHARED_INVESTIGATION`（既定 OFF。`DEVRELAY_CROSS_TEAM` と同じ「新しい信頼境界は
 *    黙って開けない」方向）が無効なら常に禁止。
 * 2. `Project.sharedInvestigation`（既定 false）が false なら禁止。
 * 3. 宛先 Agent が `'cross-ask-shared-investigation-strict'` capability を申告していなければ禁止
 *    （未申告 Agent は Bash 許可リストを解釈できず、制限なしで実行してしまう恐れがあるため）。
 *    ※ 他の capability 判定と異なり、ここでの「禁止」は ask 自体の拒否ではなく
 *    従来どおり `'isolated'`（Read/Grep/Glob のみ）への**縮退**。呼び出し側
 *    （`cross-ask-runner.ts`/`document-api.ts`）はこの関数の結果に関わらず
 *    `decideCrossAskIsolation()` の結果（ask 自体を許可するか）を別途見る。
 * 4. `Project.sharedInvestigationTools`（所有者が明示列挙したコマンドルール、改行区切り）が
 *    空/null なら、フラグが ON でも Bash は一切開かない（コマンド欄が空＝開ける意思がまだ無い）。
 */

export interface DecideSharedInvestigationInput {
  /** `isSharedInvestigationEnabled(process.env.DEVRELAY_SHARED_INVESTIGATION)` */
  envEnabled: boolean;
  /** `Project.sharedInvestigation` */
  projectEnabled: boolean;
  /** `Project.sharedInvestigationTools`（改行区切りの `Bash(cmd *)` 形式ルール文字列） */
  toolsRaw: string | null | undefined;
  /** `agentHasCapability(machineId, 'cross-ask-shared-investigation-strict')` の結果 */
  capabilityDeclared: boolean;
}

export type SharedInvestigationDecision =
  | { bashAllowed: true; rules: readonly string[] }
  | { bashAllowed: false };

/**
 * `Project.sharedInvestigationTools`（改行区切りの生テキスト）を空行除去・前後空白除去した
 * ルール配列へパースする。null/undefined/空文字は空配列。
 */
export function parseSharedInvestigationTools(raw: string | null | undefined): string[] {
  if (!raw) return [];
  return raw
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

/** `DEVRELAY_SHARED_INVESTIGATION` の既定値解決（既定 OFF。`isCrossTeamEnabled()` と同じ方向）。 */
export function isSharedInvestigationEnabled(raw: string | undefined): boolean {
  return raw === '1';
}

/**
 * クロスユーザー ask で Bash を許可してよいか、許可する場合はどのルールを送るかを判定する。
 * 1つでも条件を欠けば `{ bashAllowed: false }`（Agent へは `crossAskBashAllow` を送らず、
 * 呼び出し側は従来どおり `'isolated'`（Read/Grep/Glob のみ）のまま ask を継続させてよい）。
 */
export function decideSharedInvestigation(input: DecideSharedInvestigationInput): SharedInvestigationDecision {
  if (!input.envEnabled) return { bashAllowed: false };
  if (!input.projectEnabled) return { bashAllowed: false };
  if (!input.capabilityDeclared) return { bashAllowed: false };
  const rules = parseSharedInvestigationTools(input.toolsRaw);
  if (rules.length === 0) return { bashAllowed: false };
  return { bashAllowed: true, rules };
}
