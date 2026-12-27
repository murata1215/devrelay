/**
 * タスク（定期実行）の許可ツール判定。
 *
 * タスクは人の承認なしで動くため、指定されたツールだけを許可し、それ以外は聞かずに拒否する。
 * import は同じく外部依存を持たない `plan-permission.ts` のみ（`node --test` から dist を直接読む）。
 * `agents/linux` と `agents/macos` で byte-for-byte 同一に保つこと。
 */
import { decideBashCommand, splitShellSegments, tokenizeSegment } from './plan-permission.js';

/**
 * ツールを 1 つでも許可したタスクで、指定が無くても使えるツール。
 * MCP ツールは後から読み込まれることがあり、読み込み（検索・接続待ち）自体を拒否すると
 * 許可したはずのツールが使えない。どちらもツールを探す・待つだけで、何かを実行しない。
 */
export const TASK_IMPLICIT_TOOLS: readonly string[] = ['ToolSearch', 'WaitForMcpServers'];

export type TaskToolDecision = { allow: true } | { allow: false; detail: string };

/** `Bash(cmd)` / `Bash(cmd *)` のルールか */
function isBashRule(rule: string): boolean {
  return rule.startsWith('Bash(') && rule.endsWith(')');
}

/**
 * SDK の `tools`（組み込みツールの集合）に渡す一覧を作る。MCP ツールは `tools` の対象外なので含めない。
 * 許可が 1 つも無ければ空（組み込みツールをすべて無効化）。
 */
export function buildTaskSdkTools(allowedTools: readonly string[]): string[] {
  if (allowedTools.length === 0) return [];
  const names = new Set<string>(TASK_IMPLICIT_TOOLS);
  for (const rule of allowedTools) {
    if (isBashRule(rule)) names.add('Bash');
    else if (!rule.startsWith('mcp__')) names.add(rule);
  }
  return [...names];
}

/**
 * 許可ルール（`Bash(...)`）に対してコマンドを判定する。
 *
 * プランモードの判定より厳しくする: 改行・バックスラッシュ・`#`・単独の `&`・先頭の変数代入は、
 * 分割の解析をすり抜けて 2 つ目のコマンドを実行できるため一律で拒否する。
 */
function decideTaskBash(command: string, bashRules: string[]): TaskToolDecision {
  if (/[\n\r\\#]/.test(command)) {
    return { allow: false, detail: '改行・バックスラッシュ・# を含むコマンドは使えません' };
  }
  // `&&` と `>&N`（fd 複製）以外の `&` はバックグラウンド実行＝後ろに別のコマンドを置ける
  if (command.replace(/&&/g, '').replace(/>&\d/g, '').includes('&')) {
    return { allow: false, detail: '& を使ったバックグラウンド実行は使えません' };
  }
  for (const segment of splitShellSegments(command)) {
    const first = tokenizeSegment(segment)[0] ?? '';
    if (first === 'export' || /^[A-Za-z_][A-Za-z0-9_]*=/.test(first)) {
      return { allow: false, detail: '環境変数の指定を前置したコマンドは使えません' };
    }
  }
  const decision = decideBashCommand({
    command,
    allowedTools: bashRules,
    readonlyBashCommands: [],
    writeBashCommands: [],
    allowBacklogSkill: false,
  });
  return decision.behavior === 'allow'
    ? { allow: true }
    : { allow: false, detail: decision.detail ?? decision.reason };
}

/**
 * ツール呼び出し 1 件の可否。
 *
 * @param toolName SDK のツール名
 * @param input ツール引数
 * @param allowedTools タスクに指定された許可ツール
 */
export function decideTaskToolPermission(
  toolName: string,
  input: Record<string, unknown>,
  allowedTools: readonly string[],
): TaskToolDecision {
  const denied: TaskToolDecision = { allow: false, detail: `許可されていないツールです: ${toolName}` };
  if (allowedTools.length === 0) return denied;
  // 人に聞くツール・プランモードの切替は、指定されていても使わせない
  if (toolName === 'AskUserQuestion' || toolName === 'ExitPlanMode' || toolName === 'EnterPlanMode') return denied;
  if (TASK_IMPLICIT_TOOLS.includes(toolName)) return { allow: true };
  if (allowedTools.includes(toolName)) return { allow: true };
  if (toolName === 'Bash') {
    const rules = allowedTools.filter(isBashRule);
    if (rules.length === 0) return denied;
    return decideTaskBash(typeof input.command === 'string' ? input.command : '', rules);
  }
  return denied;
}
