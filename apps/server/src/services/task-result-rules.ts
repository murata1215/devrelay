/**
 * タスク（定期実行）の成否判定（外部 import ゼロの純関数）。
 */

export type TaskOutcome =
  | 'success'
  | 'failed_ng'
  | 'failed_no_result'
  | 'failed_error'
  | 'failed_tool'
  | 'failed_timeout'
  | 'unknown'
  | 'missed'
  | 'skipped'
  | 'cancelled';

export const TASK_OUTCOME_LABELS: Record<TaskOutcome, string> = {
  success: '成功',
  failed_ng: '失敗（NG）',
  failed_no_result: '失敗（結果行なし）',
  failed_error: '失敗（エラー）',
  failed_tool: '失敗（許可外のツール）',
  failed_timeout: '失敗（時間切れ）',
  unknown: '結果不明（中断）',
  missed: '未実行',
  skipped: 'スキップ',
  cancelled: '取消',
};

/** 連続失敗で自動停止する回数 */
export const TASK_AUTO_STOP_FAILURES = 3;

export function isFailureOutcome(outcome: string): boolean {
  return outcome.startsWith('failed_');
}

/** 指示文の末尾にサーバーが足す定型文を付けた、実際に送る文面 */
export function buildTaskPrompt(prompt: string): string {
  return [
    '【定期タスクの実行】この指示は承認済みです。確認や質問はせず、そのまま実行してください。',
    '',
    prompt,
    '',
    '---',
    '最後の行に、結果を次の形式で 1 行だけ書いてください: 成功なら `RESULT: OK`、できなかったなら `RESULT: NG 理由`',
  ].join('\n');
}

export type ResultLine = { verdict: 'OK' } | { verdict: 'NG'; reason: string } | null;

/**
 * 最終返答の末尾 5 行（空行を除く）を下から探して結果行を読む。
 * 行頭の記号・装飾（太字・引用・コード・絵文字）と全角コロンを許す。
 * OK と NG の両方を含む行は定型文の引用とみなして飛ばす。
 */
export function parseResultLine(finalText: string): ResultLine {
  const lines = finalText.split('\n').map((l) => l.trim()).filter(Boolean).slice(-5);
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i].replace(/[*_`~]/g, '').replace(/：/g, ':');
    const verdicts = [...line.matchAll(/RESULT\s*:\s*(OK|NG)(?![A-Za-z])/gi)].map((m) => m[1].toUpperCase());
    if (new Set(verdicts).size !== 1) continue;
    // 結果行の前に置けるのは記号だけ
    const match = line.match(/^[^\p{L}\p{N}]*RESULT\s*:\s*(OK|NG)(?![A-Za-z])(.*)$/iu);
    if (!match) continue;
    if (match[1].toUpperCase() === 'OK') return { verdict: 'OK' };
    return { verdict: 'NG', reason: match[2].replace(/^[\s:：\-—、,]+/, '').trim() };
  }
  return null;
}

export interface TaskResultInput {
  status: 'completed' | 'error' | 'forbidden_tool' | 'timeout';
  finalText?: string;
  errorMessage?: string;
  forbiddenTool?: string;
}

/** Agent の終了報告から結果と理由を決める */
export function decideOutcome(input: TaskResultInput): { outcome: TaskOutcome; reason: string | null } {
  if (input.status === 'forbidden_tool') {
    return { outcome: 'failed_tool', reason: `許可外のツール: ${input.forbiddenTool ?? '不明'}` };
  }
  if (input.status === 'timeout') return { outcome: 'failed_timeout', reason: null };
  if (input.status !== 'completed') return { outcome: 'failed_error', reason: input.errorMessage ?? null };
  const line = parseResultLine(input.finalText ?? '');
  if (!line) return { outcome: 'failed_no_result', reason: null };
  return line.verdict === 'OK'
    ? { outcome: 'success', reason: null }
    : { outcome: 'failed_ng', reason: line.reason || null };
}

/**
 * 1 回の実行が終わったあとのタスクの状態。
 * 成功は連続失敗を 0 に戻す。予定実行の失敗だけを数え、結果不明・未実行・スキップ・取消と
 * 手動実行の失敗は数を変えない。
 */
export function decideTaskAfterRun(input: {
  outcome: TaskOutcome;
  trigger: string;
  consecutiveFailures: number;
}): { consecutiveFailures: number; autoStop: boolean } {
  if (input.outcome === 'success') return { consecutiveFailures: 0, autoStop: false };
  if (input.trigger !== 'schedule' || !isFailureOutcome(input.outcome)) {
    return { consecutiveFailures: input.consecutiveFailures, autoStop: false };
  }
  const consecutiveFailures = input.consecutiveFailures + 1;
  return { consecutiveFailures, autoStop: consecutiveFailures >= TASK_AUTO_STOP_FAILURES };
}

/** この段階で通知する結果（未実行の通知は段階 2） */
export function shouldNotifyOutcome(outcome: TaskOutcome): boolean {
  return isFailureOutcome(outcome) || outcome === 'unknown';
}
