/**
 * タスク（定期実行）の実行を終わらせる処理と、Agent からの報告の受け口。
 *
 * このファイルは指示を送らない（送る入口は `task-dispatch.ts` だけ）。`agent-manager.ts` から
 * 参照してよいのはこちらだけ。DEVRELAY_TASKS が OFF の間は何もしない（0046 未適用でも安全）。
 */
import { truncateSafe, stripLoneSurrogates, type TaskAckPayload, type TaskResultPayload } from '@devrelay/shared';
import { prisma } from '../db/client.js';
import { inFlightTurns } from './in-flight-turns.js';
import { createNotification } from './notification-service.js';
import { sendFcmNotification } from './fcm-service.js';
import { sendPushNotification } from './push-notification-service.js';
import { isTasksEnabled } from './task-schedule-rules.js';
import {
  decideOutcome,
  decideTaskAfterRun,
  shouldNotifyOutcome,
  TASK_OUTCOME_LABELS,
  TASK_AUTO_STOP_FAILURES,
  type TaskOutcome,
} from './task-result-rules.js';

/** 再接続後、切断中に溜まった結果が届くのを待ってから「実行していない」と判断する */
const RECONNECT_RECONCILE_DELAY_MS = 30_000;
const RESPONSE_HEAD_CHARS = 500;

async function notifyOwner(
  userId: string,
  projectId: string | null,
  projectName: string,
  title: string,
  body: string,
  sessionId: string | null,
): Promise<void> {
  const data: Record<string, string> = { type: 'task' };
  if (sessionId) data.sessionId = sessionId;
  if (projectId) data.projectId = projectId;
  await Promise.allSettled([
    createNotification(userId, 'error', projectId, projectName, title, body, sessionId ?? undefined),
    sendPushNotification(userId, title, truncateSafe(body, 100), data),
    sendFcmNotification(userId, title, truncateSafe(body, 100), data, { reason: 'other' }),
  ]);
}

/**
 * 実行 1 回を終了状態にする。すでに終了していれば何もしないで false
 * （同じ回の結果が二重に届いても、後の報告で上書きしない）。
 */
export async function finalizeTaskRun(
  runId: string,
  outcome: TaskOutcome,
  extra: { reason?: string | null; responseHead?: string; toolsUsed?: string[] } = {},
): Promise<boolean> {
  const reason = extra.reason ? truncateSafe(stripLoneSurrogates(extra.reason), 1000) : null;
  const claimed = await prisma.scheduledTaskRun.updateMany({
    where: { id: runId, state: { not: 'done' } },
    data: {
      state: 'done',
      outcome,
      reason,
      endedAt: new Date(),
      ...(extra.responseHead !== undefined
        ? { responseHead: truncateSafe(stripLoneSurrogates(extra.responseHead), RESPONSE_HEAD_CHARS) }
        : {}),
      ...(extra.toolsUsed ? { toolsUsed: extra.toolsUsed } : {}),
    },
  });
  if (claimed.count === 0) return false;

  const run = await prisma.scheduledTaskRun.findUnique({ where: { id: runId } });
  if (!run) return true;

  if (run.sessionId) {
    await prisma.session.updateMany({
      where: { id: run.sessionId },
      data: { status: 'ended', endedAt: new Date(), lastActiveAt: new Date() },
    });
    if (run.machineId) inFlightTurns.end(run.machineId, run.sessionId);
  }

  const task = await prisma.scheduledTask.findUnique({ where: { id: run.taskId } });
  if (!task) return true;
  const effect = decideTaskAfterRun({ outcome, trigger: run.trigger, consecutiveFailures: task.consecutiveFailures });
  const autoStop = effect.autoStop && task.enabled;
  await prisma.scheduledTask.updateMany({ where: { id: task.id, activeRunId: runId }, data: { activeRunId: null } });
  await prisma.scheduledTask.updateMany({
    where: { id: task.id },
    data: {
      consecutiveFailures: effect.consecutiveFailures,
      ...(autoStop ? { enabled: false, autoStoppedAt: new Date(), nextRunAt: null } : {}),
    },
  });

  if (shouldNotifyOutcome(outcome)) {
    const label = TASK_OUTCOME_LABELS[outcome];
    await notifyOwner(
      run.userId,
      run.projectId,
      run.projectName ?? 'タスク',
      `⚠️ タスク${label}: ${task.name}`,
      reason ?? label,
      run.sessionId,
    );
  }
  if (autoStop) {
    await notifyOwner(
      run.userId,
      run.projectId,
      run.projectName ?? 'タスク',
      `⏸️ タスクを自動停止しました: ${task.name}`,
      `失敗が ${TASK_AUTO_STOP_FAILURES} 回続いたため停止しました。タスク画面から再開できます。`,
      run.sessionId,
    );
  }
  return true;
}

/** 条件に合う実行中（送信中を含む）の回を「結果不明（中断）」にする */
async function markUnknown(where: Record<string, unknown>, reason: string): Promise<number> {
  const runs = await prisma.scheduledTaskRun.findMany({
    where: { ...where, state: { in: ['sending', 'running'] } },
    select: { id: true },
  });
  for (const run of runs) await finalizeTaskRun(run.id, 'unknown', { reason });
  return runs.length;
}

/** サーバー起動時: 実行中のまま残っている回を「結果不明（中断）」にする。失敗したら throw する */
export async function recoverTaskRunsOnStartup(): Promise<void> {
  const count = await markUnknown({}, '実行中にサーバーが再起動しました');
  if (count > 0) console.log(`⏰ [task] marked ${count} interrupted run(s) as unknown`);
}

/** Agent の受領応答 */
export async function handleTaskAck(payload: TaskAckPayload): Promise<void> {
  if (!isTasksEnabled(process.env.DEVRELAY_TASKS)) return;
  try {
    const run = await prisma.scheduledTaskRun.findUnique({ where: { id: payload.runId } });
    // 別のマシンからの報告は受け付けない
    if (!run || run.machineId !== payload.machineId) return;
    if (!payload.accepted) {
      await finalizeTaskRun(run.id, 'failed_error', { reason: payload.reason ?? 'Agent が受け付けませんでした' });
      return;
    }
    await prisma.scheduledTaskRun.updateMany({
      where: { id: run.id, state: 'sending' },
      data: { state: 'running', startedAt: new Date() },
    });
  } catch (err) {
    console.error('❌ [task] ack handling failed:', (err as Error).message);
  }
}

/** Agent の終了報告。確定済みの回は会話にだけ保存し、記録は変えない */
export async function handleTaskResult(payload: TaskResultPayload): Promise<void> {
  if (!isTasksEnabled(process.env.DEVRELAY_TASKS)) return;
  try {
    const run = await prisma.scheduledTaskRun.findUnique({ where: { id: payload.runId } });
    if (!run || run.machineId !== payload.machineId || run.sessionId !== payload.sessionId) return;

    const text = stripLoneSurrogates(payload.text || payload.finalText || payload.errorMessage || '(応答なし)');
    const saved = await prisma.message.findFirst({ where: { sessionId: payload.sessionId, role: 'ai' }, select: { id: true } });
    if (!saved) {
      await prisma.message.create({
        data: {
          sessionId: payload.sessionId,
          role: 'ai',
          content: text,
          platform: 'api',
          usageData: payload.usageData ? (payload.usageData as object) : undefined,
        },
      });
    }

    const { outcome, reason } = decideOutcome(payload);
    await finalizeTaskRun(run.id, outcome, {
      reason,
      responseHead: payload.finalText || text,
      toolsUsed: payload.toolsUsed ?? [],
    });
  } catch (err) {
    console.error('❌ [task] result handling failed:', (err as Error).message);
  }
}

/** Agent の切断（再接続の猶予を過ぎた後に呼ぶ） */
export async function handleTaskAgentDisconnected(machineId: string): Promise<void> {
  if (!isTasksEnabled(process.env.DEVRELAY_TASKS)) return;
  try {
    await markUnknown({ machineId }, '実行中に Agent との接続が切れました');
  } catch (err) {
    console.error('❌ [task] disconnect handling failed:', (err as Error).message);
  }
}

/** Agent の接続: 少し待って、Agent が実行していない回を「結果不明（中断）」にする */
export function handleTaskAgentConnected(machineId: string, runningRunIds: string[]): void {
  if (!isTasksEnabled(process.env.DEVRELAY_TASKS)) return;
  const connectedAt = new Date();
  const timer = setTimeout(() => {
    markUnknown(
      { machineId, sentAt: { lt: connectedAt }, id: { notIn: runningRunIds } },
      'Agent の再接続時に実行が残っていませんでした',
    ).catch((err) => console.error('❌ [task] reconnect handling failed:', (err as Error).message));
  }, RECONNECT_RECONCILE_DELAY_MS);
  timer.unref?.();
}
