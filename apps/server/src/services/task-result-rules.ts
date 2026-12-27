/**
 * タスク（定期実行）の指示文と成否判定（DB に触れない純関数）。
 */
import { isProgressMarkerLine } from './progress-markers.js';

export type TaskOutcome =
  | 'success'
  | 'failed_ng'
  | 'failed_no_result'
  | 'failed_error'
  | 'failed_config'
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
  failed_config: '失敗（実行先の設定）',
  failed_timeout: '失敗（時間切れ）',
  unknown: '結果不明（中断）',
  missed: '未実行',
  skipped: 'スキップ',
  cancelled: '取消',
};

/** 連続失敗で自動停止する回数 */
export const TASK_AUTO_STOP_FAILURES = 3;

/** 実行先のプロジェクト・マシンが無い回の理由（通知は最初の 1 回だけ） */
export const TASK_TARGET_MISSING_REASON = '実行先なし';

/** 人が `k` などで止めた回の理由 */
export const TASK_STOPPED_REASON = '途中で止められました';

export function isFailureOutcome(outcome: string): boolean {
  return outcome.startsWith('failed_');
}

/** 指示文の末尾にサーバーが足す結果行の指定 */
const RESULT_INSTRUCTION = [
  '---',
  '途中で質問せず、判断できなければ `RESULT: NG 理由` で終えてください。',
  '最後の行に、結果を次の形式で 1 行だけ書いてください: 成功なら `RESULT: OK`、できなかったなら `RESULT: NG 理由`',
].join('\n');

/** 実際に送る文面（指示文の後ろに結果行の指定を足す） */
export function buildTaskPrompt(instruction: string): string {
  return `${instruction}\n\n${RESULT_INSTRUCTION}`;
}

/** 送信に付ける turnId。完了報告がこの回のものかを見分ける */
export function buildTaskTurnId(runId: string): string {
  return `task-${runId}`;
}

/** スレッドの題名（`⏰ タスク名 12/28 09:05`、時刻はタスクのタイムゾーン） */
export function buildTaskThreadTitle(name: string, at: Date, timezone: string): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: timezone, month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(at);
  const part = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  const chars = Array.from(name);
  const short = chars.length > 40 ? `${chars.slice(0, 40).join('')}…` : name;
  return `⏰ ${short} ${part('month')}/${part('day')} ${part('hour')}:${part('minute')}`;
}

/**
 * 返答の全文（途中の発言を含む）から最終返答を取り出す。
 * 最後のツール使用の印（🔧 …を使用中...）より後ろを最終返答とする。
 */
export function extractFinalReply(output: string): string {
  const lines = output.split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    if (isProgressMarkerLine(lines[i])) return lines.slice(i + 1).join('\n').trim();
  }
  return output.trim();
}

export type ResultLine = { verdict: 'OK' } | { verdict: 'NG'; reason: string } | null;

/** 結果行を探す範囲。Agent が本文の後ろに警告などを足すことがあるため広めに取る */
const RESULT_SCAN_LINES = 10;

/**
 * 最終返答の末尾 10 行（空行を除く）を下から探して結果行を読む。
 * 行頭の記号・装飾（太字・引用・コード・絵文字）と全角コロンを許す。
 * OK と NG の両方を含む行は定型文の引用とみなして飛ばす。
 */
export function parseResultLine(finalText: string): ResultLine {
  const lines = finalText.split('\n').map((l) => l.trim()).filter(Boolean).slice(-RESULT_SCAN_LINES);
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

export interface TaskTurnReport {
  /** 実行（exec）として完了したか。起動失敗などの報告には付かない */
  isExec: boolean;
  /** 正規化済みの終了理由（未対応の Agent は常に 'success'） */
  stopReason: string;
  /** 返答の全文 */
  output: string;
}

/** 完了報告から結果と理由を決める */
export function decideOutcome(report: TaskTurnReport): { outcome: TaskOutcome; reason: string | null } {
  if (!report.isExec) return { outcome: 'failed_error', reason: report.output.trim() || null };
  if (report.stopReason !== 'success') {
    return { outcome: 'failed_error', reason: `途中終了（${report.stopReason}）` };
  }
  const line = parseResultLine(extractFinalReply(report.output));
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

/** その場で通知する結果（未実行は 1 タスクにつき 1 回にまとめるので別扱い） */
export function shouldNotifyOutcome(outcome: TaskOutcome): boolean {
  return isFailureOutcome(outcome) || outcome === 'unknown';
}
