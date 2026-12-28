/**
 * タスク（定期実行）の読み書きのうち、画面の API と MCP で共用するもの。
 *
 * このファイルは指示を送らない。MCP から呼べる書き込みは「停止・未確認での登録」と「停止」だけで、
 * 有効にする処理と確認済み（`reviewedAt`）にする処理はここに置かない（`routes/tasks-api.ts` のみ）。
 */
import { prisma } from '../db/client.js';
import { checkTarget } from './task-target.js';
import { finalizeTaskRun, notifyTaskOwner } from './task-finalize.js';
import {
  checkTaskInput,
  isTasksEnabled,
  isUnreviewedTask,
  TASK_MAX_UNREVIEWED,
  type TaskInput,
} from './task-schedule-rules.js';

/** 一覧の上にまとめる結果 */
const ATTENTION_PREFIXES = ['failed_', 'unknown', 'missed'];

let tablesReady = false;

/** 0046 と 0047 が適用済みか（列まで読んで確かめる） */
export async function checkTaskTables(): Promise<boolean> {
  try {
    await prisma.scheduledTask.findFirst({ select: { id: true, createdVia: true, reviewedAt: true } });
    await prisma.scheduledTaskRun.findFirst({ select: { id: true } });
    await prisma.scheduledTaskEdit.findFirst({ select: { id: true, via: true } });
    return true;
  } catch {
    return false;
  }
}

/** `checkTaskTables()` の結果を、一度確認できたら覚えておく */
export async function areTaskTablesReady(): Promise<boolean> {
  if (!tablesReady) tablesReady = await checkTaskTables();
  return tablesReady;
}

export async function isTaskFeatureAvailable(): Promise<boolean> {
  return isTasksEnabled(process.env.DEVRELAY_TASKS) && (await areTaskTablesReady());
}

export function findOwnTask(userId: string, id: string) {
  return prisma.scheduledTask.findFirst({ where: { id, userId, deletedAt: null } });
}

export type TaskRow = NonNullable<Awaited<ReturnType<typeof findOwnTask>>>;

/** 一覧・詳細の 1 件 */
export async function describeTask(task: TaskRow) {
  const [project, lastRun, activeRun] = await Promise.all([
    prisma.project.findUnique({ where: { id: task.projectId }, include: { machine: true } }),
    prisma.scheduledTaskRun.findFirst({
      where: { taskId: task.id, state: 'done', outcome: { notIn: ['skipped', 'cancelled'] } },
      orderBy: [{ scheduledFor: 'desc' }],
    }),
    task.activeRunId
      ? prisma.scheduledTaskRun.findUnique({ where: { id: task.activeRunId }, select: { state: true, reason: true } })
      : null,
  ]);
  const targetMissing = !project || !!project.deletedAt || !!project.machine.deletedAt || project.machine.userId !== task.userId;
  const needsReview = isUnreviewedTask(task);
  return {
    id: task.id,
    name: task.name,
    description: task.description,
    prompt: task.prompt,
    cron: task.cron,
    timezone: task.timezone,
    projectId: task.projectId,
    targetName: targetMissing ? null : `${project.machine.displayName ?? project.machine.name} / ${project.displayName ?? project.name}`,
    // 質問が出ると答える人がいないまま時間切れになるので、画面で注意を出す
    askEnabled: !targetMissing && !project.machine.disableAsk,
    graceMinutes: task.graceMinutes,
    timeoutMinutes: task.timeoutMinutes,
    enabled: task.enabled,
    createdVia: task.createdVia,
    needsReview,
    autoStoppedAt: task.autoStoppedAt,
    nextRunAt: task.enabled ? task.nextRunAt : null,
    activeState: activeRun ? (activeRun.state === 'pending' ? 'waiting' : 'running') : null,
    activeReason: activeRun?.state === 'pending' ? activeRun.reason : null,
    lastOutcome: lastRun?.outcome ?? null,
    lastRunAt: lastRun?.endedAt ?? null,
    needsAttention:
      needsReview || !!task.autoStoppedAt || targetMissing || ATTENTION_PREFIXES.some((p) => lastRun?.outcome?.startsWith(p)),
  };
}

export async function listOwnTasks(userId: string) {
  const tasks = await prisma.scheduledTask.findMany({
    where: { userId, deletedAt: null },
    orderBy: { createdAt: 'asc' },
  });
  return Promise.all(tasks.map(describeTask));
}

/** 停止・削除: 待機中の回を取り消す（実行中の回は最後まで） */
export async function cancelPendingRuns(taskId: string, reason: string): Promise<void> {
  const pending = await prisma.scheduledTaskRun.findMany({ where: { taskId, state: 'pending' }, select: { id: true } });
  for (const run of pending) await finalizeTaskRun(run.id, 'cancelled', { reason });
}

/** ユーザーごとの登録の順番待ち（上限の確認と作成の間に割り込ませない） */
const registerQueue = new Map<string, Promise<unknown>>();

function inUserOrder<T>(userId: string, work: () => Promise<T>): Promise<T> {
  const next = (registerQueue.get(userId) ?? Promise.resolve()).then(work, work);
  const settled = next.catch(() => {}).then(() => {
    if (registerQueue.get(userId) === settled) registerQueue.delete(userId);
  });
  registerQueue.set(userId, settled);
  return next;
}

export type RegisterResult = { ok: true; task: TaskRow } | { ok: false; error: string };

/**
 * MCP からの登録。必ず停止・未確認で作る（引数で変えられない）。
 */
export function registerUnreviewedTask(userId: string, raw: Record<string, unknown>): Promise<RegisterResult> {
  return inUserOrder(userId, async () => {
    const checked = checkTaskInput(raw, new Date());
    if (!checked.ok) return { ok: false, error: checked.error };
    const value: TaskInput = checked.value;
    const problem = await checkTarget(userId, value.projectId);
    if (problem) return { ok: false, error: problem };
    const unreviewed = await prisma.scheduledTask.count({
      where: { userId, createdVia: 'mcp', reviewedAt: null, deletedAt: null },
    });
    if (unreviewed >= TASK_MAX_UNREVIEWED) {
      return { ok: false, error: `未確認のタスクが ${TASK_MAX_UNREVIEWED} 件あります。タスク画面で確認するか削除してから登録してください` };
    }

    const task = await prisma.$transaction(async (tx) => {
      const created = await tx.scheduledTask.create({
        data: { ...value, userId, enabled: false, createdVia: 'mcp', reviewedAt: null, nextRunAt: null },
      });
      await tx.scheduledTaskEdit.create({
        data: { taskId: created.id, userId, via: 'mcp', field: 'registered', before: 'null', after: JSON.stringify(value) },
      });
      return created;
    });

    const project = await prisma.project.findUnique({ where: { id: task.projectId } });
    await notifyTaskOwner(
      userId,
      task.projectId,
      project?.displayName ?? project?.name ?? 'タスク',
      `📝 MCP からタスクが登録されました: ${task.name}`,
      '停止中です。タスク画面で指示文を確認してください。',
      null,
    );
    return { ok: true, task };
  });
}

/** MCP からの停止。すでに停止中なら何もしない。自分のタスクでなければ null */
export async function stopTaskViaMcp(userId: string, id: string): Promise<{ task: TaskRow; changed: boolean } | null> {
  const task = await findOwnTask(userId, id);
  if (!task) return null;
  const claimed = await prisma.scheduledTask.updateMany({
    where: { id: task.id, userId, enabled: true },
    data: { enabled: false, nextRunAt: null },
  });
  if (claimed.count === 0) return { task, changed: false };
  await prisma.scheduledTaskEdit.create({
    data: { taskId: task.id, userId, via: 'mcp', field: 'enabled', before: 'true', after: 'false' },
  });
  await cancelPendingRuns(task.id, 'タスクを停止しました');
  return { task: (await findOwnTask(userId, id))!, changed: true };
}
