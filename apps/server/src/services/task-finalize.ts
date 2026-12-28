/**
 * タスク（定期実行）の実行を終わらせる処理と、既存の実行からの完了・取消・切断の受け口。
 *
 * このファイルは指示を送らない（送る入口は `task-dispatch.ts` だけ）。`agent-manager.ts` から
 * 参照してよいのはこちらだけ。DEVRELAY_TASKS が OFF の間は何もしない（0046 未適用でも安全）。
 */
import { truncateSafe, stripLoneSurrogates } from '@devrelay/shared';
import { prisma } from '../db/client.js';
import { createNotification } from './notification-service.js';
import { sendFcmNotification } from './fcm-service.js';
import { sendPushNotification } from './push-notification-service.js';
import { isTasksEnabled } from './task-schedule-rules.js';
import {
  buildTaskTurnId,
  decideOutcome,
  decideTaskAfterRun,
  extractFinalReply,
  shouldNotifyOutcome,
  TASK_OUTCOME_LABELS,
  TASK_AUTO_STOP_FAILURES,
  TASK_STOPPED_REASON,
  TASK_TARGET_MISSING_REASON,
  type TaskOutcome,
} from './task-result-rules.js';

const RESPONSE_HEAD_CHARS = 500;
/** 実行中（送信中を含む）の状態 */
const ACTIVE_STATES = ['sending', 'running'];

/** 未実行になって、まだ通知していない回 */
const missedQueue = new Set<string>();

/** 持ち主への通知（通知一覧・プッシュ） */
export async function notifyTaskOwner(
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

/** 未実行として記録した回を通知待ちに加える（`flushMissedNotifications()` でまとめて送る） */
export function queueMissedRun(runId: string): void {
  missedQueue.add(runId);
}

/**
 * 通知待ちの未実行を、タスクごとに 1 回の通知にまとめて送る。
 * 「実行先なし」は、直前の回も同じ理由なら通知しない（最初の 1 回だけ）。
 */
export async function flushMissedNotifications(): Promise<void> {
  if (missedQueue.size === 0) return;
  const ids = [...missedQueue];
  missedQueue.clear();
  try {
    const runs = await prisma.scheduledTaskRun.findMany({ where: { id: { in: ids } }, orderBy: { scheduledFor: 'asc' } });
    const byTask = new Map<string, typeof runs>();
    for (const run of runs) byTask.set(run.taskId, [...(byTask.get(run.taskId) ?? []), run]);

    for (const [taskId, list] of byTask) {
      const latest = list[list.length - 1];
      if (list.every((r) => r.reason === TASK_TARGET_MISSING_REASON)) {
        const previous = await prisma.scheduledTaskRun.findFirst({
          where: { taskId, state: 'done', id: { notIn: ids }, outcome: { notIn: ['skipped', 'cancelled'] } },
          orderBy: { scheduledFor: 'desc' },
        });
        if (previous?.reason === TASK_TARGET_MISSING_REASON) continue;
      }
      const task = await prisma.scheduledTask.findUnique({ where: { id: taskId } });
      if (!task) continue;
      const reason = latest.reason ?? TASK_OUTCOME_LABELS.missed;
      await notifyTaskOwner(
        latest.userId,
        latest.projectId ?? task.projectId,
        latest.projectName ?? 'タスク',
        `⚠️ タスク${TASK_OUTCOME_LABELS.missed}: ${task.name}`,
        list.length > 1 ? `${list.length} 回分の予定を実行できませんでした（${reason}）` : reason,
        null,
      );
    }
  } catch (err) {
    console.error('❌ [task] missed notification failed:', (err as Error).message);
  }
}

/**
 * 実行 1 回を終了状態にする。すでに終了していれば何もしないで false
 * （同じ回の結果が二重に届いても、後の報告で上書きしない）。
 *
 * 実行中の台帳には触れない（台帳は既存の実行が管理する。ここで消すと、まだ動いている
 * ターンに次の回が重なる）。
 *
 * @param extra.endThread ターンが終わっているときに、会話を ended にする
 */
export async function finalizeTaskRun(
  runId: string,
  outcome: TaskOutcome,
  extra: { reason?: string | null; responseHead?: string; endThread?: boolean } = {},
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
    },
  });
  if (claimed.count === 0) return false;

  const run = await prisma.scheduledTaskRun.findUnique({ where: { id: runId } });
  if (!run) return true;

  if (extra.endThread && run.sessionId) {
    await prisma.session.updateMany({
      where: { id: run.sessionId },
      data: { status: 'ended', endedAt: new Date() },
    });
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

  if (outcome === 'missed') {
    queueMissedRun(run.id);
  } else if (shouldNotifyOutcome(outcome)) {
    const label = TASK_OUTCOME_LABELS[outcome];
    await notifyTaskOwner(
      run.userId,
      run.projectId,
      run.projectName ?? 'タスク',
      `⚠️ タスク${label}: ${task.name}`,
      reason ?? label,
      run.sessionId,
    );
  }
  if (autoStop) {
    await notifyTaskOwner(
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

/** 条件に合う実行中の回を「結果不明（中断）」にする */
async function markUnknown(where: Record<string, unknown>, reason: string): Promise<number> {
  const runs = await prisma.scheduledTaskRun.findMany({
    where: { ...where, state: { in: ACTIVE_STATES } },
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

/** この会話で実行中の回。別のマシンからの報告は対象にしない */
async function findActiveRun(sessionId: string, machineId: string) {
  const run = await prisma.scheduledTaskRun.findFirst({ where: { sessionId, state: { in: ACTIVE_STATES } } });
  return run && run.machineId === machineId ? run : null;
}

export interface TaskTurnCompleted {
  machineId: string;
  sessionId: string;
  turnId?: string;
  isExec: boolean;
  stopReason: string;
  output: string;
}

/** 既存の実行の完了。タスクが送ったターンなら結果行を読んで記録する */
export async function handleTaskTurnCompleted(turn: TaskTurnCompleted): Promise<void> {
  if (!isTasksEnabled(process.env.DEVRELAY_TASKS)) return;
  try {
    const run = await findActiveRun(turn.sessionId, turn.machineId);
    if (!run) return;
    if (turn.turnId !== buildTaskTurnId(run.id)) {
      if (turn.turnId) return;
      // turnId の無い報告（起動失敗など）は、この会話に人の発言が増えていなければタスクのもの
      const userMessages = await prisma.message.count({ where: { sessionId: turn.sessionId, role: 'user' } });
      if (userMessages > 1) return;
    }
    const { outcome, reason } = decideOutcome(turn);
    await finalizeTaskRun(run.id, outcome, {
      reason,
      responseHead: extractFinalReply(turn.output),
      endThread: true,
    });
  } catch (err) {
    console.error('❌ [task] completion handling failed:', (err as Error).message);
  }
}

/** 実行が `k` などで止められた（Agent は完了報告より先に取消の結果を送る） */
export async function handleTaskCancelled(machineId: string, sessionId: string): Promise<void> {
  if (!isTasksEnabled(process.env.DEVRELAY_TASKS)) return;
  try {
    const run = await findActiveRun(sessionId, machineId);
    if (!run) return;
    await finalizeTaskRun(run.id, 'failed_error', { reason: TASK_STOPPED_REASON, endThread: true });
  } catch (err) {
    console.error('❌ [task] cancel handling failed:', (err as Error).message);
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

/**
 * Agent の接続。実行中の回があるのに接続してきた＝途中で一度切れている。
 * 実行は続いているかもしれないので記録だけ残し、制限時間までに結果が無ければ結果不明にする。
 */
export async function handleTaskAgentConnected(machineId: string): Promise<void> {
  if (!isTasksEnabled(process.env.DEVRELAY_TASKS)) return;
  try {
    await prisma.scheduledTaskRun.updateMany({
      where: { machineId, state: { in: ACTIVE_STATES }, disconnectedAt: null },
      data: { disconnectedAt: new Date() },
    });
  } catch (err) {
    console.error('❌ [task] reconnect handling failed:', (err as Error).message);
  }
}
