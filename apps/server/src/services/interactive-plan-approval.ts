/**
 * MCP 承認待ちプランサイクル（2026-12-21）: 通常スレッド（WebUI/Discord/Telegram 発。origin='interactive'）の
 * 承認待ちプランを MCP から承認・却下する処理。
 *
 * 通常スレッドは MCP の submit_instruction 発ではないため `planAiSessionId` を持たず、
 * approve_implementation の経路（plan AI セッションの明示 resume）は使えない。
 * 代わりにチャットの `e`（command-handler.ts handleExec）と同じく、スレッドの agentScopeId を使って
 * そのまま続きとして実行する。claim は `Session.pendingPlanMessageId` の一致で atomic に行う
 * （二重承認・`e` 実行済み・新しいプランへの差し替えをここで弾く）。
 */

import { prisma } from '../db/client.js';
import {
  getConnectedAgents,
  execConversation,
  isAgentOutdated,
  isAgentRestarted,
  clearAgentRestarted,
  startSession as startAgentSession,
} from './agent-manager.js';
import {
  addParticipant,
  startProgressTracking,
  stopProgressTracking,
  touchSessionActivity,
  resolveScopeOptionsForSession,
} from './session-manager.js';
import { decideSessionReactivation } from './thread-reestablish.js';
import { buildApprovalExecPrompt } from '../mcp/approval-prompt.js';
import { neutralizeHumanInputTag } from './human-text-fence.js';
import {
  buildInteractiveClaimWhere,
  buildInteractiveClaimReleaseWhere,
  type PendingPlanRejectCode,
} from './pending-plan-rules.js';

export type InteractivePlanResult =
  | { ok: true }
  | { ok: false; code: PendingPlanRejectCode; message: string };

/**
 * 通常スレッドの承認待ちプランを承認して exec を開始する。
 *
 * @param userId 承認者（Session.userId と一致済みであること。呼び出し側で検証済み）
 * @param sessionId 対象スレッド
 * @param planId 承認する承認待ちプランの AI Message id（decidePendingPlanTarget の結果）
 * @param note 承認時の追記（呼び出し側で長さ検証済み。未指定可）
 */
export async function approveInteractivePlan(
  userId: string,
  sessionId: string,
  planId: string,
  note?: string,
): Promise<InteractivePlanResult> {
  const session = await prisma.session.findUnique({
    where: { id: sessionId },
    include: { project: true },
  });
  if (!session || session.userId !== userId) {
    return { ok: false, code: 'notFound', message: 'Plan not found' };
  }
  const machineId = session.machineId;
  if (!getConnectedAgents().has(machineId)) {
    return { ok: false, code: 'agentOffline', message: 'Agent is offline' };
  }
  if (isAgentOutdated(machineId)) {
    return { ok: false, code: 'agentOffline', message: 'Agent needs update. Send "u" command first.' };
  }

  // atomic claim: 承認待ち ID の一致 + 未取消。count が 1 の要求だけが実行へ進める。
  const prevApprovedAt = session.approvedAt;
  const prevPendingAt = session.pendingPlanAt;
  const claimedAt = new Date();
  const claim = await prisma.session.updateMany({
    where: buildInteractiveClaimWhere(sessionId, planId),
    data: { pendingPlanMessageId: null, pendingPlanAt: null, approvedAt: claimedAt },
  });
  if (claim.count !== 1) {
    return { ok: false, code: 'notPending', message: 'This plan is no longer waiting for approval (already approved, executed, or replaced).' };
  }

  const trimmedNote = note?.trim();
  let execMessageId: string | null = null;
  try {
    // Agent 再起動後 / ended スレッドは handleExec と同じく同一 sessionId のまま再確立する
    if (isAgentRestarted(machineId) || session.status === 'ended') {
      const reactivation = decideSessionReactivation({ status: session.status });
      if (reactivation.shouldReactivate) {
        await prisma.session.update({ where: { id: sessionId }, data: reactivation.data });
      }
      stopProgressTracking(sessionId);
      const { agentScopeId } = await resolveScopeOptionsForSession(sessionId);
      await startAgentSession(
        machineId, sessionId, session.project.name, session.project.path, session.aiTool as any, agentScopeId,
      );
      clearAgentRestarted(machineId);
    }

    // content は 'exec' 完全一致固定（get_build_status が exec 開始時刻のアンカーに使う）
    const execMessage = await prisma.message.create({
      data: {
        sessionId,
        role: 'user',
        content: 'exec',
        platform: 'web',
        ...(trimmedNote ? {
          humanTextMeta: JSON.stringify({
            kind: 'approvalNote',
            origin: 'human',
            rawLength: trimmedNote.length,
            limit: 2000,
            fenced: true,
            neutralized: neutralizeHumanInputTag(trimmedNote).count,
            rawRef: 'session.approvalNote',
          }),
        } : {}),
      },
    });
    execMessageId = execMessage.id;
    if (trimmedNote) {
      await prisma.session.update({ where: { id: sessionId }, data: { approvalNote: trimmedNote } });
    }

    // get_build_status が進捗を引けるよう、approve_implementation と同じ mcp: chatId で参加者登録する
    addParticipant(sessionId, 'web', `mcp:${userId}:${sessionId}`);
    await startProgressTracking(sessionId);

    const scopeOptions = await resolveScopeOptionsForSession(sessionId);
    await execConversation(
      machineId, sessionId, session.project.path, userId,
      buildApprovalExecPrompt(note),
      undefined, undefined, undefined,
      scopeOptions,
    );
    touchSessionActivity(sessionId);
  } catch (err) {
    // claim を自要求分だけ戻す（承認待ちに復帰）。exec Message も消して get_build_status の目印を残さない
    stopProgressTracking(sessionId);
    await prisma.session.updateMany({
      where: buildInteractiveClaimReleaseWhere(sessionId, claimedAt),
      data: { pendingPlanMessageId: planId, pendingPlanAt: prevPendingAt, approvedAt: prevApprovedAt },
    });
    if (execMessageId) {
      try {
        await prisma.message.delete({ where: { id: execMessageId } });
      } catch (deleteErr) {
        console.error(`⚠️ [MCP] failed to delete exec Message during rollback: sessionId=${sessionId}`, (deleteErr as Error).message);
      }
    }
    console.error(`❌ [MCP] approve_plan exec failed, claim released: sessionId=${sessionId}`, (err as Error).message);
    return { ok: false, code: 'agentOffline', message: 'Failed to start execution. Please try again.' };
  }

  console.log(`📋 [MCP] AUDIT approve_plan(interactive): userId=${userId}, sessionId=${sessionId}, planId=${planId}, note=${trimmedNote ? trimmedNote.slice(0, 100) : '(none)'}`);
  return { ok: true };
}

/**
 * 通常スレッドの承認待ちプランを却下する。承認待ちを atomic に外すだけで、スレッドは続けて使える。
 * 監査用に `[reject] 理由` を user Message として残す（AI には何も送らない）。
 */
export async function rejectInteractivePlan(
  userId: string,
  sessionId: string,
  planId: string,
  reason?: string,
): Promise<InteractivePlanResult> {
  const claim = await prisma.session.updateMany({
    where: { ...buildInteractiveClaimWhere(sessionId, planId), userId },
    data: { pendingPlanMessageId: null, pendingPlanAt: null },
  });
  if (claim.count !== 1) {
    return { ok: false, code: 'notPending', message: 'This plan is no longer waiting for approval (already approved, executed, or replaced).' };
  }
  const trimmed = reason?.trim();
  try {
    await prisma.message.create({
      data: {
        sessionId,
        role: 'user',
        content: trimmed ? `[reject] ${trimmed}` : '[reject]',
        platform: 'web',
      },
    });
  } catch (err) {
    console.error(`⚠️ [MCP] reject_plan: failed to save audit message: sessionId=${sessionId}`, (err as Error).message);
  }
  console.log(`📋 [MCP] AUDIT reject_plan(interactive): userId=${userId}, sessionId=${sessionId}, planId=${planId}, reason=${trimmed ? trimmed.slice(0, 100) : '(none)'}`);
  return { ok: true };
}
