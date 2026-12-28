/**
 * タスク（定期実行）の持ち主用 API。
 *
 * ログイントークンのみ受け付ける（`authenticate`。PAT・マシントークンは不可＝作業中の AI が
 * 自分用のタスクを作れない）。他人のタスクは存在しないのと同じ 404。
 * DEVRELAY_TASKS が OFF、または DB 変更 0046 が未適用の間は status 以外すべて 404。
 */
import { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { prisma } from '../db/client.js';
import { authenticate } from './auth.js';
import { isDelegatedToken } from '../services/token-kind-rules.js';
import {
  checkCron,
  checkTaskInput,
  graceDeadline,
  isTasksEnabled,
  nextRunAfter,
  taskTargetProblem,
  TASK_DEFAULT_TIMEZONE,
  TASK_PERMISSION_PROBLEM,
  type TaskInput,
} from '../services/task-schedule-rules.js';
import { dispatchTaskRun, isAgentOpen, readTargetState } from '../services/task-dispatch.js';
import { finalizeTaskRun, flushMissedNotifications } from '../services/task-finalize.js';

/** 一覧の上にまとめる結果 */
const ATTENTION_PREFIXES = ['failed_', 'unknown', 'missed'];
const EDITABLE_FIELDS = [
  'name', 'description', 'prompt', 'cron', 'timezone', 'projectId', 'graceMinutes', 'timeoutMinutes',
] as const;

let tablesReady = false;

/** 0046 が適用済みか（一度確認できたら覚えておく） */
async function areTaskTablesReady(): Promise<boolean> {
  if (tablesReady) return true;
  try {
    await prisma.scheduledTask.findFirst({ select: { id: true } });
    await prisma.scheduledTaskRun.findFirst({ select: { id: true } });
    await prisma.scheduledTaskEdit.findFirst({ select: { id: true } });
    tablesReady = true;
  } catch {
    return false;
  }
  return true;
}

async function isAvailable(): Promise<boolean> {
  return isTasksEnabled(process.env.DEVRELAY_TASKS) && (await areTaskTablesReady());
}

const userIdOf = (request: FastifyRequest): string => (request as any).user.id as string;
const notFound = (reply: FastifyReply) => reply.status(404).send({ error: 'Not found' });

function findOwnTask(userId: string, id: string) {
  return prisma.scheduledTask.findFirst({ where: { id, userId, deletedAt: null } });
}

/** 実行先が持ち主自身のもので、いまタスクに使えるか。使えなければ理由を返す */
async function checkTarget(userId: string, projectId: string): Promise<string | null> {
  const project = await prisma.project.findFirst({
    where: { id: projectId, deletedAt: null, machine: { userId, deletedAt: null } },
    include: { machine: true },
  });
  if (!project) return '実行先が見つかりません';
  return targetProblem(project);
}

/** 登録時に使えない理由。オフラインは登録できる（送信の時に確かめ直す） */
function targetProblem(
  project: { machineId: string; defaultAi: string; terminalMode: boolean; machine: { skipPermissions: boolean } },
): string | null {
  if (!project.machine.skipPermissions) return TASK_PERMISSION_PROBLEM;
  const problem = taskTargetProblem(readTargetState(project, project.machineId));
  return problem === 'offline' ? null : problem;
}

type TaskRow = NonNullable<Awaited<ReturnType<typeof findOwnTask>>>;

/** 一覧・詳細の 1 件 */
async function describeTask(task: TaskRow) {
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
    autoStoppedAt: task.autoStoppedAt,
    nextRunAt: task.enabled ? task.nextRunAt : null,
    activeState: activeRun ? (activeRun.state === 'pending' ? 'waiting' : 'running') : null,
    activeReason: activeRun?.state === 'pending' ? activeRun.reason : null,
    lastOutcome: lastRun?.outcome ?? null,
    lastRunAt: lastRun?.endedAt ?? null,
    needsAttention:
      !!task.autoStoppedAt || targetMissing || ATTENTION_PREFIXES.some((p) => lastRun?.outcome?.startsWith(p)),
  };
}

/** 停止・削除: 待機中の回を取り消す（実行中の回は最後まで） */
async function cancelPendingRuns(taskId: string, reason: string): Promise<void> {
  const pending = await prisma.scheduledTaskRun.findMany({ where: { taskId, state: 'pending' }, select: { id: true } });
  for (const run of pending) await finalizeTaskRun(run.id, 'cancelled', { reason });
}

/** `authenticate` と同じ場所（ヘッダー、無ければ `?token=`）のトークンを見る */
async function rejectDelegatedToken(request: FastifyRequest, reply: FastifyReply) {
  const header = request.headers.authorization;
  const token = header?.startsWith('Bearer ') ? header.substring(7) : (request.query as { token?: string }).token;
  if (token && isDelegatedToken(token)) {
    return reply.status(403).send({ error: 'タスクは画面にログインして操作してください' });
  }
}

export async function tasksApiRoutes(app: FastifyInstance) {
  app.addHook('preHandler', authenticate);
  // MCP クライアントなどに渡した OAuth のトークンでは、タスクの有効化・実行をさせない
  app.addHook('preHandler', rejectDelegatedToken);

  // 画面が入口を出すかどうかの判定。これだけは無効でも 200 を返す
  app.get('/api/tasks/status', async () => ({ enabled: await isAvailable() }));

  app.register(async (scoped) => {
    scoped.addHook('preHandler', async (_request, reply) => {
      if (!(await isAvailable())) return notFound(reply);
    });

    scoped.get('/api/tasks', async (request) => {
      const tasks = await prisma.scheduledTask.findMany({
        where: { userId: userIdOf(request), deletedAt: null },
        orderBy: { createdAt: 'asc' },
      });
      return { tasks: await Promise.all(tasks.map(describeTask)) };
    });

    scoped.get('/api/tasks/targets', async (request) => {
      const projects = await prisma.project.findMany({
        where: { deletedAt: null, machine: { userId: userIdOf(request), deletedAt: null } },
        include: { machine: true },
        orderBy: { name: 'asc' },
      });
      return {
        targets: projects.map((p) => {
          const problem = targetProblem(p);
          return {
            projectId: p.id,
            label: `${p.machine.displayName ?? p.machine.name} / ${p.displayName ?? p.name}`,
            selectable: problem === null,
            reason: problem ?? (isAgentOpen(p.machineId) ? null : 'オフライン'),
            askEnabled: !p.machine.disableAsk,
          };
        }),
      };
    });

    scoped.post('/api/tasks/preview', async (request, reply) => {
      const body = (request.body ?? {}) as { cron?: unknown; timezone?: unknown };
      const check = checkCron(String(body.cron ?? ''), String(body.timezone || TASK_DEFAULT_TIMEZONE), new Date(), 3);
      if (!check.ok) return reply.status(400).send({ error: check.error });
      return { next: check.next };
    });

    scoped.post('/api/tasks', async (request, reply) => {
      const userId = userIdOf(request);
      const now = new Date();
      const checked = checkTaskInput((request.body ?? {}) as Record<string, unknown>, now);
      if (!checked.ok) return reply.status(400).send({ error: checked.error });
      const problem = await checkTarget(userId, checked.value.projectId);
      if (problem) return reply.status(400).send({ error: problem });
      const task = await prisma.scheduledTask.create({
        data: { ...checked.value, userId, nextRunAt: nextRunAfter(checked.value.cron, checked.value.timezone, now) },
      });
      return { task: await describeTask(task) };
    });

    scoped.get('/api/tasks/:id', async (request, reply) => {
      const task = await findOwnTask(userIdOf(request), (request.params as { id: string }).id);
      if (!task) return notFound(reply);
      return { task: await describeTask(task) };
    });

    scoped.get('/api/tasks/:id/runs', async (request, reply) => {
      const task = await findOwnTask(userIdOf(request), (request.params as { id: string }).id);
      if (!task) return notFound(reply);
      const runs = await prisma.scheduledTaskRun.findMany({
        where: { taskId: task.id },
        orderBy: { scheduledFor: 'desc' },
        take: 100,
      });
      return { runs };
    });

    scoped.patch('/api/tasks/:id', async (request, reply) => {
      const userId = userIdOf(request);
      const task = await findOwnTask(userId, (request.params as { id: string }).id);
      if (!task) return notFound(reply);
      const body = (request.body ?? {}) as Record<string, unknown>;
      const now = new Date();
      const checked = checkTaskInput({ ...task, ...body }, now);
      if (!checked.ok) return reply.status(400).send({ error: checked.error });
      const next: TaskInput = checked.value;
      if (next.projectId !== task.projectId) {
        const problem = await checkTarget(userId, next.projectId);
        if (problem) return reply.status(400).send({ error: problem });
      }
      const enabled = typeof body.enabled === 'boolean' ? body.enabled : task.enabled;

      const edits = EDITABLE_FIELDS.map((field) => ({
        field: field as string,
        before: JSON.stringify(task[field]),
        after: JSON.stringify(next[field]),
      }));
      edits.push({ field: 'enabled', before: JSON.stringify(task.enabled), after: JSON.stringify(enabled) });
      const changed = edits.filter((e) => e.before !== e.after);

      const rescheduled = next.cron !== task.cron || next.timezone !== task.timezone || enabled !== task.enabled;
      await prisma.scheduledTask.update({
        where: { id: task.id },
        data: {
          ...next,
          enabled,
          ...(rescheduled ? { nextRunAt: enabled ? nextRunAfter(next.cron, next.timezone, now) : null } : {}),
          // 再開したら連続失敗を数え直す
          ...(enabled && !task.enabled ? { autoStoppedAt: null, consecutiveFailures: 0 } : {}),
        },
      });
      if (changed.length > 0) {
        await prisma.scheduledTaskEdit.createMany({ data: changed.map((e) => ({ ...e, taskId: task.id, userId })) });
      }
      if (!enabled && task.enabled) await cancelPendingRuns(task.id, 'タスクを停止しました');
      const updated = await findOwnTask(userId, task.id);
      return { task: await describeTask(updated!) };
    });

    scoped.delete('/api/tasks/:id', async (request, reply) => {
      const task = await findOwnTask(userIdOf(request), (request.params as { id: string }).id);
      if (!task) return notFound(reply);
      await prisma.scheduledTask.update({
        where: { id: task.id },
        data: { deletedAt: new Date(), enabled: false, nextRunAt: null },
      });
      await cancelPendingRuns(task.id, 'タスクを削除しました');
      return { ok: true };
    });

    scoped.post('/api/tasks/:id/run', async (request, reply) => {
      const task = await findOwnTask(userIdOf(request), (request.params as { id: string }).id);
      if (!task) return notFound(reply);
      const now = new Date();
      // 実行中の claim と記録の作成を同時に行う（連打しても 1 回だけ）
      const run = await prisma.$transaction(async (tx) => {
        const created = await tx.scheduledTaskRun.create({
          data: {
            taskId: task.id,
            userId: task.userId,
            scheduledFor: now,
            trigger: 'manual',
            graceDeadline: graceDeadline(now, task.graceMinutes, null),
          },
        });
        const claim = await tx.scheduledTask.updateMany({
          where: { id: task.id, activeRunId: null },
          data: { activeRunId: created.id },
        });
        if (claim.count === 0) throw new Error('TASK_BUSY');
        return created;
      }).catch((err: Error & { code?: string }) => {
        // P2002 = 同じ瞬間の連打（予定時刻の一意制約）。これも「実行中」として扱う
        if (err.message === 'TASK_BUSY' || err.code === 'P2002') return null;
        throw err;
      });
      if (!run) return reply.status(409).send({ error: 'このタスクは実行中です' });
      const result = await dispatchTaskRun(run.id);
      await flushMissedNotifications();
      return { runId: run.id, result };
    });
  });
}
