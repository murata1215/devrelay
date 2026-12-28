/**
 * タスク（定期実行）の持ち主用 API。
 *
 * ログイントークンのみ受け付ける（`authenticate`。PAT・マシントークンは不可＝作業中の AI が
 * 自分用のタスクを作れない）。他人のタスクは存在しないのと同じ 404。
 * DEVRELAY_TASKS が OFF、または DB 変更 0046・0047 が未適用の間は status 以外すべて 404。
 * MCP から登録されたタスクは、ここで確認（review）するまで有効化も実行もできない。
 */
import { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { prisma } from '../db/client.js';
import { authenticate } from './auth.js';
import { isDelegatedToken } from '../services/token-kind-rules.js';
import {
  checkCron,
  checkTaskInput,
  graceDeadline,
  isUnreviewedTask,
  nextRunAfter,
  TASK_DEFAULT_TIMEZONE,
  type TaskInput,
} from '../services/task-schedule-rules.js';
import { dispatchTaskRun } from '../services/task-dispatch.js';
import { flushMissedNotifications } from '../services/task-finalize.js';
import { checkTarget, isAgentOpen, targetProblem } from '../services/task-target.js';
import {
  cancelPendingRuns,
  describeTask,
  findOwnTask,
  isTaskFeatureAvailable,
  listOwnTasks,
} from '../services/task-store.js';

const EDITABLE_FIELDS = [
  'name', 'description', 'prompt', 'cron', 'timezone', 'projectId', 'graceMinutes', 'timeoutMinutes',
] as const;

const UNREVIEWED_ERROR = 'MCP から登録されたタスクです。内容を確認してから操作してください';

const userIdOf = (request: FastifyRequest): string => (request as any).user.id as string;
const notFound = (reply: FastifyReply) => reply.status(404).send({ error: 'Not found' });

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
  app.get('/api/tasks/status', async () => ({ enabled: await isTaskFeatureAvailable() }));

  app.register(async (scoped) => {
    scoped.addHook('preHandler', async (_request, reply) => {
      if (!(await isTaskFeatureAvailable())) return notFound(reply);
    });

    scoped.get('/api/tasks', async (request) => ({ tasks: await listOwnTasks(userIdOf(request)) }));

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
      if (enabled && isUnreviewedTask(task)) return reply.status(409).send({ error: UNREVIEWED_ERROR });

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

    // MCP 登録分を「指示文を読んだ」と記録する。有効にはしない
    scoped.post('/api/tasks/:id/review', async (request, reply) => {
      const userId = userIdOf(request);
      const task = await findOwnTask(userId, (request.params as { id: string }).id);
      if (!task) return notFound(reply);
      if (isUnreviewedTask(task)) {
        const reviewedAt = new Date();
        await prisma.scheduledTask.update({ where: { id: task.id }, data: { reviewedAt } });
        await prisma.scheduledTaskEdit.create({
          data: { taskId: task.id, userId, field: 'reviewed', before: 'null', after: JSON.stringify(reviewedAt) },
        });
      }
      return { task: await describeTask((await findOwnTask(userId, task.id))!) };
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
      if (isUnreviewedTask(task)) return reply.status(409).send({ error: UNREVIEWED_ERROR });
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
