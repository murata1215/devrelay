/**
 * タスク（定期実行）の送信。時刻が来た指示を、持ち主の `e,指示文` と同じ扱いで
 * 既存の実行（`execConversation`）に送る唯一の場所。
 *
 * `dispatchTaskRun()` の引数は実行 ID だけで、指示文は渡せない（必ず DB から読む）。
 * 呼び出してよいのは `task-scheduler.ts`（予定）と `routes/tasks-api.ts`（今すぐ実行）だけ
 * （`tests/task-wiring.test.mjs` が固定する）。チャット・MCP からは使わない。
 */
import type { AiTool } from '@devrelay/shared';
import { prisma } from '../db/client.js';
import {
  execConversation,
  startSession,
  cancelAiProcess,
  getConnectedAgents,
  getAgentAvailableAiTools,
  isAgentOutdated,
} from './agent-manager.js';
import {
  createSession,
  resolveScopeOptionsForSession,
  startProgressTracking,
  stopProgressTracking,
  touchSessionActivity,
} from './session-manager.js';
import { inFlightTurns } from './in-flight-turns.js';
import { checkCommandPermission } from './org-control.js';
import { fenceHumanText, neutralizeHumanInputTag } from './human-text-fence.js';
import { finalizeTaskRun } from './task-finalize.js';
import {
  buildTaskPrompt,
  buildTaskThreadTitle,
  buildTaskTurnId,
  TASK_TARGET_MISSING_REASON,
  type TaskOutcome,
} from './task-result-rules.js';
import {
  taskTargetProblem,
  TASK_MAX_PROMPT_LENGTH,
  TASK_PERMISSION_PROBLEM,
  type TaskTargetState,
} from './task-schedule-rules.js';

/** session:start の登録を待つ時間（クロスプロジェクト実行と同じ間合い） */
const SESSION_START_DELAY_MS = 500;

export type DispatchResult = 'sent' | 'waiting' | 'finished' | 'noop';

/** Agent の接続が開いているか（登録があるだけでは不十分） */
export function isAgentOpen(machineId: string): boolean {
  const ws = getConnectedAgents().get(machineId);
  return !!ws && ws.readyState === ws.OPEN;
}

/** 実行先の現在の状態（画面の選択肢と送信直前の確認で共用） */
export function readTargetState(
  project: { defaultAi: string; terminalMode: boolean },
  machineId: string,
): TaskTargetState {
  const tools = getAgentAvailableAiTools(machineId);
  return {
    defaultAi: project.defaultAi,
    terminalMode: project.terminalMode,
    connected: isAgentOpen(machineId),
    outdated: isAgentOutdated(machineId),
    // 使える AI を申告しない Agent は確かめられないので、そのまま送る
    aiAvailable: tools.length === 0 || tools.includes(project.defaultAi as AiTool),
  };
}

/** 実行先のプロジェクトで別の会話やタスクが実行中か */
async function isProjectBusy(machineId: string, projectId: string): Promise<boolean> {
  const running = await prisma.scheduledTaskRun.count({ where: { projectId, state: { in: ['sending', 'running'] } } });
  if (running > 0) return true;
  const keys = inFlightTurns.listAll(Date.now()).filter((t) => t.machineId === machineId).map((t) => t.key);
  if (keys.length === 0) return false;
  return (await prisma.session.count({ where: { id: { in: keys }, projectId } })) > 0;
}

/** 制限時間を超えた実行を止める（`k` と同じ経路） */
export async function cancelTaskTurn(machineId: string, sessionId: string): Promise<void> {
  await cancelAiProcess(machineId, sessionId);
}

/**
 * 待機中（pending）の実行を 1 回送る。送れない事情があれば待たせるか終了させる。
 */
export async function dispatchTaskRun(runId: string): Promise<DispatchResult> {
  const run = await prisma.scheduledTaskRun.findUnique({ where: { id: runId } });
  if (!run || run.state !== 'pending') return 'noop';
  const finish = async (outcome: TaskOutcome, reason: string): Promise<DispatchResult> => {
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
    return finish('missed', TASK_TARGET_MISSING_REASON);
  }
  const permission = await checkCommandPermission(task.userId);
  if (!permission.allowed) return finish('failed_error', permission.reason ?? '組織の設定で実行できません');
  if (task.prompt.length > TASK_MAX_PROMPT_LENGTH) return finish('failed_error', '指示文が長すぎます');

  const machineId = project.machineId;
  const problem = taskTargetProblem(readTargetState(project, machineId));
  if (problem === 'offline') return wait('実行先がオフラインです');
  if (problem) return finish('failed_error', problem);
  if (await isProjectBusy(machineId, project.id)) return wait('実行先が別の指示を実行中です');
  // タスクのために機体の設定は書き換えない。OFF なら送らない
  if (!project.machine.skipPermissions) return finish('failed_config', TASK_PERMISSION_PROBLEM);

  const prompt = buildTaskPrompt(task.prompt);
  const promptForAgent = buildTaskPrompt(fenceHumanText('execInstruction', task.prompt));
  const now = new Date();
  // ここから先は「送ったかもしれない」状態。途中で落ちた回は起動時に結果不明になる
  const claimed = await prisma.scheduledTaskRun.updateMany({
    where: { id: run.id, state: 'pending' },
    data: {
      state: 'sending',
      reason: null,
      sentAt: now,
      deadlineAt: new Date(now.getTime() + task.timeoutMinutes * 60_000),
      promptSent: prompt,
      machineId,
      projectId: project.id,
      machineName: project.machine.displayName ?? project.machine.name,
      projectName: project.displayName ?? project.name,
    },
  });
  if (claimed.count === 0) return 'noop';

  let sessionId: string | null = null;
  try {
    const aiTool = project.defaultAi as AiTool;
    sessionId = await createSession(task.userId, machineId, project.id, aiTool, {
      origin: 'interactive',
      title: buildTaskThreadTitle(task.name, run.scheduledFor, task.timezone),
    });
    await prisma.scheduledTaskRun.updateMany({ where: { id: run.id }, data: { sessionId } });

    const { agentScopeId } = await resolveScopeOptionsForSession(sessionId);
    await startSession(machineId, sessionId, project.name, project.path, aiTool, agentScopeId);
    await new Promise((resolve) => setTimeout(resolve, SESSION_START_DELAY_MS));

    await prisma.message.create({
      data: {
        sessionId,
        role: 'user',
        content: `[exec] ${task.prompt}`,
        platform: 'web',
        humanTextMeta: JSON.stringify({
          kind: 'execInstruction',
          origin: 'human',
          rawLength: task.prompt.length,
          limit: TASK_MAX_PROMPT_LENGTH,
          fenced: true,
          neutralized: neutralizeHumanInputTag(task.prompt).count,
          rawRef: 'message.content',
        }),
      },
    });
    await startProgressTracking(sessionId);

    const delivered = await execConversation(
      machineId, sessionId, project.path, task.userId, promptForAgent,
      undefined, undefined, undefined,
      { agentScopeId, turnId: buildTaskTurnId(run.id) },
    );
    if (!delivered) {
      stopProgressTracking(sessionId);
      inFlightTurns.end(machineId, sessionId);
      await finalizeTaskRun(run.id, 'failed_error', { reason: 'Agent へ送れませんでした', endThread: true });
      return 'finished';
    }
    touchSessionActivity(sessionId);
    await prisma.scheduledTaskRun.updateMany({
      where: { id: run.id, state: 'sending' },
      data: { state: 'running', startedAt: new Date() },
    });
  } catch (err) {
    console.error('❌ [task] dispatch failed:', (err as Error).message);
    if (sessionId) {
      stopProgressTracking(sessionId);
      inFlightTurns.end(machineId, sessionId);
    }
    await finalizeTaskRun(run.id, 'failed_error', {
      reason: `送信に失敗しました: ${(err as Error).message}`,
      endThread: true,
    });
    return 'finished';
  }
  console.log(`⏰ [task] sent run=${run.id} task=${task.id} machine=${machineId}`);
  return 'sent';
}
