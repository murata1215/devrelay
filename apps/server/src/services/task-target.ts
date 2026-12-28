/**
 * タスク（定期実行）の実行先の確認。画面の API・MCP の登録・送信直前で同じ判定を使う。
 */
import type { AiTool } from '@devrelay/shared';
import { prisma } from '../db/client.js';
import { getConnectedAgents, getAgentAvailableAiTools, isAgentOutdated } from './agent-manager.js';
import { taskTargetProblem, TASK_PERMISSION_PROBLEM, type TaskTargetState } from './task-schedule-rules.js';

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

/** 登録時に使えない理由。オフラインは登録できる（送信の時に確かめ直す） */
export function targetProblem(
  project: { machineId: string; defaultAi: string; terminalMode: boolean; machine: { skipPermissions: boolean } },
): string | null {
  if (!project.machine.skipPermissions) return TASK_PERMISSION_PROBLEM;
  const problem = taskTargetProblem(readTargetState(project, project.machineId));
  return problem === 'offline' ? null : problem;
}

/** 実行先が持ち主自身のもので、いまタスクに使えるか。使えなければ理由を返す */
export async function checkTarget(userId: string, projectId: string): Promise<string | null> {
  const project = await prisma.project.findFirst({
    where: { id: projectId, deletedAt: null, machine: { userId, deletedAt: null } },
    include: { machine: true },
  });
  if (!project) return '実行先が見つかりません';
  return targetProblem(project);
}
