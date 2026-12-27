/**
 * タスク（定期実行）の判定。60 秒間隔で、期限切れの回の後始末・予定の記録・送信を行う。
 *
 * 予定ごとの記録を (taskId, scheduledFor) の一意制約で先に作るため、再起動をまたいでも
 * 同じ予定を二度送らない。
 */
import { prisma } from '../db/client.js';
import { dispatchTaskRun } from './task-dispatch.js';
import { finalizeTaskRun, recoverTaskRunsOnStartup } from './task-finalize.js';
import { sendToAgent } from './agent-manager.js';
import { dueSlots, graceDeadline, nextRunAfter, isTasksEnabled } from './task-schedule-rules.js';

const TICK_MS = 60_000;
/** 受領応答がこの時間内に無い送信は「結果不明」 */
const ACK_TIMEOUT_MS = 60_000;

let ticking = false;

/** 期限を過ぎた回を終了させる */
async function expireRuns(now: Date): Promise<void> {
  const noAck = await prisma.scheduledTaskRun.findMany({
    where: { state: 'sending', sentAt: { lt: new Date(now.getTime() - ACK_TIMEOUT_MS) } },
    select: { id: true },
  });
  for (const run of noAck) {
    await finalizeTaskRun(run.id, 'unknown', { reason: 'Agent の受領応答がありません' });
  }
  const overdue = await prisma.scheduledTaskRun.findMany({
    where: { state: 'running', deadlineAt: { lt: now } },
    select: { id: true, machineId: true, sessionId: true },
  });
  for (const run of overdue) {
    if (run.machineId && run.sessionId) {
      sendToAgent(run.machineId, { type: 'server:ai:cancel', payload: { sessionId: run.sessionId } });
    }
    await finalizeTaskRun(run.id, 'failed_timeout');
  }
  const expired = await prisma.scheduledTaskRun.findMany({
    where: { state: 'pending', graceDeadline: { lte: now } },
    select: { id: true, reason: true },
  });
  for (const run of expired) {
    await finalizeTaskRun(run.id, 'missed', { reason: run.reason ?? '猶予のうちに送れませんでした' });
  }
}

/** 予定 1 回分の記録を作る。すでにあれば何もしない */
async function recordSlot(
  task: { id: string; userId: string; cron: string; timezone: string; graceMinutes: number },
  scheduledFor: Date,
  now: Date,
): Promise<void> {
  const deadline = graceDeadline(scheduledFor, task.graceMinutes, nextRunAfter(task.cron, task.timezone, scheduledFor));
  try {
    await prisma.$transaction(async (tx) => {
      const run = await tx.scheduledTaskRun.create({
        data: { taskId: task.id, userId: task.userId, scheduledFor, trigger: 'schedule', graceDeadline: deadline },
      });
      const current = await tx.scheduledTask.findUnique({ where: { id: task.id }, select: { activeRunId: true } });
      let outcome: 'skipped' | 'missed' | null = null;
      if (current?.activeRunId) outcome = 'skipped';
      else if (deadline.getTime() <= now.getTime()) outcome = 'missed';
      else {
        const claim = await tx.scheduledTask.updateMany({
          where: { id: task.id, activeRunId: null },
          data: { activeRunId: run.id },
        });
        if (claim.count === 0) outcome = 'skipped';
      }
      if (outcome) {
        await tx.scheduledTaskRun.update({
          where: { id: run.id },
          data: {
            state: 'done',
            outcome,
            endedAt: now,
            reason: outcome === 'skipped' ? '前回の実行が終わっていません' : 'サーバーが予定の時刻に動いていませんでした',
          },
        });
      }
    });
  } catch (err) {
    if ((err as { code?: string }).code !== 'P2002') throw err;
  }
}

/** 予定の時刻が来たタスクの記録を作り、次回予定を進める */
async function advanceDueTasks(now: Date): Promise<void> {
  const tasks = await prisma.scheduledTask.findMany({
    where: { enabled: true, deletedAt: null, nextRunAt: { lte: now } },
  });
  for (const task of tasks) {
    try {
      const { slots, next } = dueSlots(task.cron, task.timezone, task.nextRunAt as Date, now);
      for (const slot of slots) await recordSlot(task, slot, now);
      // 判定中に編集されていたら（nextRunAt が変わっていたら）上書きしない
      await prisma.scheduledTask.updateMany({
        where: { id: task.id, nextRunAt: task.nextRunAt },
        data: { nextRunAt: next },
      });
    } catch (err) {
      console.error(`❌ [task] schedule failed (task=${task.id}):`, (err as Error).message);
    }
  }
}

/** 1 回分の判定。前回が終わっていなければ何もしない */
export async function tickTaskScheduler(now: Date = new Date()): Promise<void> {
  if (ticking) return;
  ticking = true;
  try {
    await expireRuns(now);
    await advanceDueTasks(now);
    const pending = await prisma.scheduledTaskRun.findMany({
      where: { state: 'pending' },
      orderBy: { scheduledFor: 'asc' },
      select: { id: true },
    });
    for (const run of pending) {
      await dispatchTaskRun(run.id).catch((err) => console.error('❌ [task] dispatch error:', (err as Error).message));
    }
  } catch (err) {
    console.error('❌ [task] scheduler tick failed:', (err as Error).message);
  } finally {
    ticking = false;
  }
}

/**
 * 起動時の後始末をしてからタイマーを始める。後始末に失敗したら（0046 未適用など）始めない。
 */
export async function startTaskScheduler(): Promise<void> {
  if (!isTasksEnabled(process.env.DEVRELAY_TASKS)) return;
  try {
    await recoverTaskRunsOnStartup();
  } catch (err) {
    console.error('⚠️ [task] scheduler not started (DB 変更 0046 は適用済みですか):', (err as Error).message);
    return;
  }
  setInterval(() => void tickTaskScheduler(), TICK_MS).unref();
  console.log('⏰ Task scheduler started (every 60s)');
}
