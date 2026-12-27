/**
 * タスク（定期実行）1 回分の実行。
 *
 * 通常の会話（`handleAiPrompt`）とは独立した経路で、conversation.json・セッション ID・
 * 成果物フォルダなどプロジェクトの会話状態には一切触れない。依存は呼び出し元が渡す。
 * `agents/linux` と `agents/macos` で byte-for-byte 同一に保つこと。
 */
import type { TaskRunPayload, TaskResultPayload, TaskAckPayload, AiUsageData } from '@devrelay/shared';

/** AI 実行の結果のうち、タスクの判定に使う項目 */
export interface TaskAiResult {
  taskFinalText?: string;
  taskForbiddenTool?: string;
  taskToolsUsed?: string[];
  rawOutput?: string;
  usageData?: AiUsageData;
}

export interface TaskRunnerDeps {
  /** この Agent で claude が使えるか */
  isClaudeAvailable(): boolean;
  /** プロジェクトのディレクトリが存在するか */
  projectExists(path: string): Promise<boolean>;
  /** AI を実行する。`onMessage` は完了・エラー時の本文を受け取る */
  runAi(payload: TaskRunPayload, signal: AbortSignal, onMessage: (text: string, isComplete: boolean) => void): Promise<TaskAiResult>;
  sendAck(ack: Omit<TaskAckPayload, 'machineId'>): void;
  sendResult(result: Omit<TaskResultPayload, 'machineId'>): void;
}

/** 実行中のタスク実行 ID（再接続時にサーバーへ申告する） */
const running = new Set<string>();

export function getRunningTaskRunIds(): string[] {
  return [...running];
}

/**
 * タスクを 1 回実行して結果を報告する。同じ実行 ID が実行中なら何もしない。
 */
export async function runTask(payload: TaskRunPayload, deps: TaskRunnerDeps): Promise<void> {
  const { runId, sessionId } = payload;
  if (running.has(runId)) return;
  running.add(runId);

  const abort = new AbortController();
  let timedOut = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const reason = !deps.isClaudeAvailable()
      ? 'claude is not available on this machine'
      : !(await deps.projectExists(payload.projectPath))
        ? 'project directory not found'
        : undefined;
    if (reason) {
      deps.sendAck({ runId, accepted: false, reason });
      return;
    }
    deps.sendAck({ runId, accepted: true });

    timer = setTimeout(() => {
      timedOut = true;
      abort.abort();
    }, payload.timeoutMs);

    let lastMessage = '';
    const result = await deps.runAi(payload, abort.signal, (text, isComplete) => {
      if (isComplete && text) lastMessage = text;
    });

    const base = {
      runId,
      sessionId,
      text: result.rawOutput || lastMessage,
      toolsUsed: result.taskToolsUsed ?? [],
      usageData: result.usageData,
    };
    if (result.taskForbiddenTool) {
      deps.sendResult({ ...base, status: 'forbidden_tool', forbiddenTool: result.taskForbiddenTool });
    } else if (timedOut) {
      deps.sendResult({ ...base, status: 'timeout' });
    } else if (result.taskFinalText !== undefined) {
      deps.sendResult({ ...base, status: 'completed', finalText: result.taskFinalText });
    } else {
      deps.sendResult({ ...base, status: 'error', errorMessage: lastMessage || 'AI did not complete' });
    }
  } catch (err) {
    deps.sendResult({
      runId,
      sessionId,
      status: timedOut ? 'timeout' : 'error',
      errorMessage: err instanceof Error ? err.message : String(err),
    });
  } finally {
    if (timer) clearTimeout(timer);
    running.delete(runId);
  }
}
