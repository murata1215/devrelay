/**
 * タスク（定期実行）の MCP ツール。
 *
 * タスクは確認なしで実行されるため、MCP からできるのは「停止・未確認での登録」「一覧」「停止」だけ。
 * 確認・有効化・今すぐ実行・削除・書き換えのツールは作らない（持ち主が画面で行う）。
 * 持ち主は認証したトークン（PAT・OAuth）のユーザーで、引数では指定できない。
 */
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { checkCron, TASK_MAX_PROMPT_LENGTH } from '../services/task-schedule-rules.js';
import { TASK_OUTCOME_LABELS } from '../services/task-result-rules.js';
import {
  areTaskTablesReady,
  describeTask,
  listOwnTasks,
  registerUnreviewedTask,
  stopTaskViaMcp,
} from '../services/task-store.js';

type TaskView = Awaited<ReturnType<typeof describeTask>>;

/** `McpServer` の instructions に足す説明（ツールを登録するときだけ） */
export const TASK_TOOL_INSTRUCTIONS = `
タスク（定期実行）は register_scheduled_task で登録、list_scheduled_tasks で一覧、stop_scheduled_task で停止する。登録したタスクは必ず停止（未確認）で作られ、MCP からは有効化・今すぐ実行・削除・書き換えができない。持ち主が DevRelay のタスク画面で指示文を確認して有効にする必要があることを、登録後に必ず伝える。`;

const NOT_READY = 'Scheduled tasks are not ready on this server (database change not applied).';

const text = (value: unknown) => ({
  content: [{ type: 'text' as const, text: typeof value === 'string' ? value : JSON.stringify(value, null, 2) }],
});
const failure = (message: string) => ({ ...text(message), isError: true });

function taskState(task: TaskView): 'unreviewed' | 'enabled' | 'auto_stopped' | 'stopped' {
  if (task.needsReview) return 'unreviewed';
  if (task.enabled) return 'enabled';
  return task.autoStoppedAt ? 'auto_stopped' : 'stopped';
}

function summarize(task: TaskView) {
  return {
    taskId: task.id,
    name: task.name,
    description: task.description,
    cron: task.cron,
    timezone: task.timezone,
    projectId: task.projectId,
    target: task.targetName,
    state: taskState(task),
    running: task.activeState,
    lastResult: task.lastOutcome ? TASK_OUTCOME_LABELS[task.lastOutcome as keyof typeof TASK_OUTCOME_LABELS] ?? task.lastOutcome : null,
    lastRunAt: task.lastRunAt,
    nextRunAt: task.nextRunAt,
  };
}

export function registerTaskTools(server: McpServer, userId: string): void {
  server.tool(
    'register_scheduled_task',
    'Register a scheduled task (an instruction DevRelay runs on a cron schedule, without any confirmation at run time). ' +
    'The task is ALWAYS created stopped and unreviewed: it cannot be enabled or run through MCP. The user must open the Tasks page in the DevRelay WebUI, ' +
    'read the prompt, confirm it and enable it there. Always confirm the content with the user before calling this. ' +
    'The target project must belong to the user, on a machine with "allow all tools" enabled.',
    {
      name: z.string().describe('Task name (1-100 characters)'),
      prompt: z.string().describe(`Instruction to run (1-${TASK_MAX_PROMPT_LENGTH} characters)`),
      cron: z.string().describe('5-field cron "minute hour day month weekday". The minute field must be a single number (at least 1 hour apart)'),
      projectId: z.string().describe('Target project ID (see list_projects)'),
      description: z.string().optional().describe('Optional description (up to 500 characters)'),
      timezone: z.string().optional().describe('IANA timezone (default Asia/Tokyo)'),
      graceMinutes: z.number().optional().describe('How long to wait if the target is offline or busy (default 180, max 1440)'),
      timeoutMinutes: z.number().optional().describe('Execution time limit (default 30, max 110)'),
    },
    { readOnlyHint: false, destructiveHint: false },
    async (args) => {
      if (!(await areTaskTablesReady())) return failure(NOT_READY);
      const result = await registerUnreviewedTask(userId, args);
      if (!result.ok) return failure(result.error);
      const view = await describeTask(result.task);
      const preview = checkCron(result.task.cron, result.task.timezone, new Date(), 3);
      return text({
        ...summarize(view),
        nextRunsIfEnabled: preview.ok ? preview.next : [],
        note: '停止（未確認）で登録しました。DevRelay のタスク画面で指示文を確認してから、有効にしてください。',
      });
    },
  );

  server.tool(
    'list_scheduled_tasks',
    'List the user\'s own scheduled tasks with schedule, target, state ("unreviewed" | "stopped" | "auto_stopped" | "enabled"), last result and next run.',
    {},
    { readOnlyHint: true },
    async () => {
      if (!(await areTaskTablesReady())) return failure(NOT_READY);
      const tasks = (await listOwnTasks(userId)).map(summarize);
      return text({ tasks, count: tasks.length });
    },
  );

  server.tool(
    'stop_scheduled_task',
    'Stop (disable) one of the user\'s own scheduled tasks. A run already in progress is not interrupted. Re-enabling is only possible in the DevRelay WebUI.',
    { taskId: z.string().describe('Task ID from list_scheduled_tasks') },
    { readOnlyHint: false, destructiveHint: false },
    async ({ taskId }) => {
      if (!(await areTaskTablesReady())) return failure(NOT_READY);
      const result = await stopTaskViaMcp(userId, taskId);
      if (!result) return failure('タスクが見つかりません');
      return text({
        ...summarize(await describeTask(result.task)),
        note: result.changed ? '停止しました。' : 'すでに停止しています。',
      });
    },
  );
}
