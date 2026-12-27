/**
 * タスク（定期実行）の送信。承認なしで実行させる指示を Agent へ送る唯一の場所。
 *
 * `dispatchTaskRun()` の引数は実行 ID だけで、指示文や許可ツールは渡せない（必ず DB から読む）。
 * 呼び出してよいのは `task-scheduler.ts`（予定）と `routes/tasks-api.ts`（今すぐ実行）だけ
 * （`tests/task-wiring.test.mjs` が固定する）。チャット・MCP からは使わない。
 */
import type { TaskRunPayload } from '@devrelay/shared';
import { prisma } from '../db/client.js';
import {
  sendToAgent,
  getConnectedAgents,
  agentHasCapability,
  getAgentAvailableAiTools,
  isAgentOutdated,
  resolveTaskModel,
} from './agent-manager.js';
import { inFlightTurns } from './in-flight-turns.js';
import { checkCommandPermission } from './org-control.js';
import { finalizeTaskRun } from './task-finalize.js';
import { buildTaskPrompt } from './task-result-rules.js';
import { taskTargetProblem, type TaskTargetState } from './task-schedule-rules.js';

/** 制限時間のあと、Agent の報告を待つ余裕 */
const DEADLINE_MARGIN_MS = 5 * 60_000;

export type DispatchResult = 'sent' | 'waiting' | 'finished' | 'noop';

/** Agent の接続が開いているか（登録があるだけでは不十分） */
export function isAgentOpen(machineId: string): boolean {
  const ws = getConnectedAgents().get(machineId);
  return !!ws && ws.readyState === ws.OPEN;
}

/** 実行先の現在の状態（画面の選択肢と送信直前の確認で共用） */
export function readTargetState(
  project: { defaultAi: string; terminalMode: boolean; sandboxEnabled: boolean },
  machineId: string,
): TaskTargetState {
  return {
    defaultAi: project.defaultAi,
    terminalMode: project.terminalMode,
    sandboxEnabled: project.sandboxEnabled,
    connected: isAgentOpen(machineId),
    outdated: isAgentOutdated(machineId),
    hasTaskCapability: agentHasCapability(machineId, 'task-run'),
    claudeAvailable: getAgentAvailableAiTools(machineId).includes('claude'),
  };
}

/** 実行先のプロジェクトで別の会話やタスクが実行中か */
async function isProjectBusy(machineId: string, projectId: string): Promise<boolean> {
  const keys = inFlightTurns.listAll(Date.now()).filter((t) => t.machineId === machineId).map((t) => t.key);
  if (keys.length === 0) return false;
  return (await prisma.session.count({ where: { id: { in: keys }, projectId } })) > 0;
}

/**
 * 待機中（pending）の実行を 1 回送る。送れない事情があれば待たせるか終了させる。
 */
export async function dispatchTaskRun(runId: string): Promise<DispatchResult> {
  const run = await prisma.scheduledTaskRun.findUnique({ where: { id: runId } });
  if (!run || run.state !== 'pending') return 'noop';
  const finish = async (outcome: Parameters<typeof finalizeTaskRun>[1], reason: string): Promise<DispatchResult> => {
    await finalizeTaskRun(run.id, outcome, { reason });
    return 'finished';
  };
  const wait = async (reason: string): Promise<DispatchResult> => {
    await prisma.scheduledTaskRun.updateMany({ where: { id: run.id, state: 'pending' }, data: { reason } });
    return 'waiting';
  };

  const task = await prisma.scheduledTask.findUnique({ where: { id: run.taskId } });
  if (!task || task.deletedAt || (run.trigger === 'schedule' && !task.enabled)) {
    return finish('cancelled', 'タスクが停止または削除されました');
  }
  if (Date.now() >= run.graceDeadline.getTime()) {
    return finish('missed', run.reason ?? '猶予のうちに送れませんでした');
  }
  // 同じタスクの別の回が進行中なら重ねない
  await prisma.scheduledTask.updateMany({ where: { id: task.id, activeRunId: null }, data: { activeRunId: run.id } });
  const holder = await prisma.scheduledTask.findUnique({ where: { id: task.id }, select: { activeRunId: true } });
  if (holder?.activeRunId !== run.id) return finish('skipped', '前回の実行が終わっていません');

  const project = await prisma.project.findUnique({ where: { id: task.projectId }, include: { machine: true } });
  if (!project || project.deletedAt || project.machine.deletedAt || project.machine.userId !== task.userId) {
    return finish('missed', '実行先なし');
  }
  const permission = await checkCommandPermission(task.userId);
  if (!permission.allowed) return finish('failed_error', permission.reason ?? '組織の設定で実行できません');

  const machineId = project.machineId;
  const problem = taskTargetProblem(readTargetState(project, machineId));
  if (problem === 'offline') return wait('実行先がオフラインです');
  if (problem) return finish('failed_error', problem);
  if (await isProjectBusy(machineId, project.id)) return wait('実行先が別の指示を実行中です');

  const sessionId = `task_${run.id}`;
  const prompt = buildTaskPrompt(task.prompt);
  const timeoutMs = task.timeoutMinutes * 60_000;
  const now = new Date();
  // ここから先は「送ったかもしれない」状態。途中で落ちた回は起動時に結果不明になる
  const claimed = await prisma.scheduledTaskRun.updateMany({
    where: { id: run.id, state: 'pending' },
    data: {
      state: 'sending',
      reason: null,
      sentAt: now,
      deadlineAt: new Date(now.getTime() + timeoutMs + DEADLINE_MARGIN_MS),
      sessionId,
      promptSent: prompt,
      machineId,
      projectId: project.id,
      machineName: project.machine.displayName ?? project.machine.name,
      projectName: project.displayName ?? project.name,
    },
  });
  if (claimed.count === 0) return 'noop';

  try {
    await prisma.session.create({
      data: {
        id: sessionId,
        userId: task.userId,
        machineId,
        projectId: project.id,
        aiTool: 'claude',
        status: 'active',
        title: task.name,
        lastActiveAt: now,
        execCompletedAt: null,
      },
    });
    await prisma.message.create({ data: { sessionId, role: 'user', content: prompt, platform: 'api' } });

    const payload: TaskRunPayload = {
      runId: run.id,
      sessionId,
      projectPath: project.path,
      prompt,
      allowedTools: task.allowedTools as string[],
      timeoutMs,
      model: await resolveTaskModel(task.userId, project),
    };
    inFlightTurns.start(machineId, sessionId, Date.now());
    if (!sendToAgent(machineId, { type: 'server:task:run', payload })) {
      return finish('unknown', '送信できたか確認できません');
    }
  } catch (err) {
    console.error('❌ [task] dispatch failed:', (err as Error).message);
    return finish('failed_error', `送信の準備に失敗しました: ${(err as Error).message}`);
  }
  console.log(`⏰ [task] sent run=${run.id} task=${task.id} machine=${machineId}`);
  return 'sent';
}
