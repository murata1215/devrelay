/**
 * MCP 承認待ちプランサイクル（2026-12-21）: list_pending_plans / approve_plan / reject_plan の
 * 判定ロジックを DB 非依存の純関数として切り出したモジュール。
 *
 * node:test が dist/ を直接 import して検証できるよう、依存は submission-guard.ts と
 * thread-scope.ts（どちらも外部 import ゼロ）のみ。
 *
 * 背景: WebUI で出たプランは MCP の approve_implementation では承認できない
 * （`Session.planAiSessionId` が MCP の submit_instruction ターンでしか埋まらないため）。
 * そこで「今承認待ちのプランの AI Message id」を `Session.pendingPlanMessageId` に持ち、
 * 通常スレッド（origin='interactive'）はこれを根拠に、MCP 発（origin='mcp'）は従来どおり
 * approvedAt/cancelledAt を根拠に承認する。
 */

import { evaluateApproveGuard } from './submission-guard.js';
import { isEphemeralSessionId } from './thread-scope.js';

/** キルスイッチ（既定 ON）。`DEVRELAY_MCP_PENDING_PLANS=0` のときだけ無効。 */
export function isPendingPlansEnabled(raw: string | undefined): boolean {
  return raw !== '0';
}

/** approve_plan / reject_plan が拒否する理由コード */
export type PendingPlanRejectCode =
  | 'notFound'
  | 'ambiguousId'
  | 'question'
  | 'cancelled'
  | 'alreadyApproved'
  | 'notPending'
  | 'superseded'
  | 'planNotReady'
  | 'agentOffline'
  | 'planAiSessionMissing';

/** 承認・却下の経路。mcp = submit_instruction 発、interactive = WebUI/Discord/Telegram 等のスレッド */
export type PendingPlanRoute = 'mcp' | 'interactive';

/** 判定に使う Session の最小形（Prisma の Session がそのまま構造的に代入できる） */
export interface PendingPlanSession {
  userId: string;
  projectId: string;
  origin: string;
  kind?: string | null;
  cancelledAt?: Date | null;
  approvedAt?: Date | null;
  pendingPlanMessageId?: string | null;
  planAiSessionId: string | null;
  aiTool?: string | null;
}

const NOT_FOUND_MESSAGE = 'Plan not found';

/**
 * interactive 経路（pendingPlanMessageId を根拠にする経路）で扱うべきスレッドか。
 * - origin が mcp 以外（WebUI / Discord / Telegram 等）は常に interactive
 * - origin='mcp' でも、承認・実行済み（approvedAt あり）で、その後 post_to_thread 等で追記された
 *   新しいプランが承認待ちとして記録されている（pendingPlanMessageId あり）なら interactive
 *   （MCP スレッド続き書き込みサイクル 2026-12-21。未承認の MCP 投入は従来どおり mcp 経路）
 */
export function usesInteractiveRoute(session: Pick<PendingPlanSession, 'origin' | 'approvedAt' | 'pendingPlanMessageId'>): boolean {
  if (session.origin !== 'mcp') return true;
  return !!session.approvedAt && !!session.pendingPlanMessageId;
}

/**
 * approve_plan / reject_plan 共通の対象判定。
 *
 * - planId / sessionId はちょうど 1 つだけ指定（両方・どちらも無し → ambiguousId）
 * - 存在しない / 他人のものは同一文言の notFound（存在の漏洩を防ぐ）
 * - mcp 経路: 従来の approve_implementation と同じ基準（approvedAt/cancelledAt/kind/AI メッセージ/planAiSessionId）。
 *   `needsResumeId=false`（reject）のときは planAiSessionId を要求しない。
 * - interactive 経路: `pendingPlanMessageId` が承認待ちの根拠。planId 指定時は一致しなければ superseded
 *   （承認待ち自体が無ければ notPending）。
 *
 * @param input.latestAiMessageId mcp 経路で比較に使う、そのセッションの最新 AI Message id（無ければ null）
 */
export function decidePendingPlanTarget(input: {
  session: PendingPlanSession | null;
  requestedUserId: string;
  planId?: string;
  sessionId?: string;
  latestAiMessageId: string | null;
  needsResumeId: boolean;
}): { ok: true; route: PendingPlanRoute; planId: string } | { ok: false; code: PendingPlanRejectCode; message: string } {
  const { session, requestedUserId, planId, sessionId, latestAiMessageId, needsResumeId } = input;

  if ((planId ? 1 : 0) + (sessionId ? 1 : 0) !== 1) {
    return { ok: false, code: 'ambiguousId', message: 'Specify exactly one of planId or sessionId.' };
  }
  if (!session || session.userId !== requestedUserId) {
    return { ok: false, code: 'notFound', message: NOT_FOUND_MESSAGE };
  }
  if (session.cancelledAt) {
    return { ok: false, code: 'cancelled', message: 'This plan was cancelled and cannot be approved or rejected.' };
  }
  if (session.kind === 'question') {
    return { ok: false, code: 'question', message: 'This is a question (ask_project), not a plan. Questions cannot be approved.' };
  }

  if (!usesInteractiveRoute(session)) {
    if (session.approvedAt) {
      return { ok: false, code: 'alreadyApproved', message: 'This plan has already been approved.' };
    }
    if (!latestAiMessageId) {
      return { ok: false, code: 'planNotReady', message: 'Plan is not ready yet. Call get_plan first.' };
    }
    if (planId && planId !== latestAiMessageId) {
      return { ok: false, code: 'superseded', message: 'A newer plan exists for this thread. Call list_pending_plans again.' };
    }
    if (needsResumeId) {
      const guard = evaluateApproveGuard({
        session: { ...session, projectId: session.projectId, userId: session.userId, planAiSessionId: session.planAiSessionId },
        requestedProjectId: session.projectId,
        requestedUserId,
        hasPlanMessage: true,
      });
      if (!guard.ok) {
        const code: PendingPlanRejectCode = guard.code === 'planAiSessionMissing' ? 'planAiSessionMissing' : 'planNotReady';
        return { ok: false, code, message: guard.message };
      }
    }
    return { ok: true, route: 'mcp', planId: latestAiMessageId };
  }

  // interactive（WebUI / Discord / Telegram 等のスレッド）
  const pending = session.pendingPlanMessageId ?? null;
  if (!pending) {
    return { ok: false, code: 'notPending', message: 'This thread has no plan waiting for approval (already executed, rejected, or continued).' };
  }
  if (planId && planId !== pending) {
    return { ok: false, code: 'superseded', message: 'A newer plan exists for this thread. Call list_pending_plans again.' };
  }
  return { ok: true, route: 'interactive', planId: pending };
}

/** interactive 経路の承認 claim の where 句。承認待ち ID の一致と未取消が必須（二重承認・差し替え後の承認を構造的に防ぐ） */
export function buildInteractiveClaimWhere(sessionId: string, planId: string): { id: string; pendingPlanMessageId: string; cancelledAt: null } {
  return { id: sessionId, pendingPlanMessageId: planId, cancelledAt: null };
}

/** interactive 経路の承認失敗時に claim を戻す where 句（自要求が立てた approvedAt との一致が必須） */
export function buildInteractiveClaimReleaseWhere(sessionId: string, claimedAt: Date): { id: string; approvedAt: Date; pendingPlanMessageId: null } {
  return { id: sessionId, approvedAt: claimedAt, pendingPlanMessageId: null };
}

/**
 * 承認待ちを書き込んでよいか。実行ターン・印なし・一時セッション・質問ターンは対象外。
 * （`DEVRELAY_THREAD_STATE_BADGE=0` のときは印の指示自体が送られず planMarkerPresent が常に false になる）
 */
export function shouldRecordPendingPlan(input: {
  enabled: boolean;
  isComplete: boolean;
  isExec: boolean;
  planMarkerPresent: boolean;
  sessionId: string;
}): boolean {
  return input.enabled && input.isComplete && !input.isExec && input.planMarkerPresent && !isEphemeralSessionId(input.sessionId);
}

export type PlanSource = 'web' | 'discord' | 'telegram' | 'line' | 'mcp';

/** 「どこから作られたか」: MCP 発は 'mcp'、それ以外は指示 Message の platform（不明・未知は 'web'） */
export function resolvePlanSource(input: { origin: string; instructionPlatform?: string | null }): PlanSource {
  if (input.origin === 'mcp') return 'mcp';
  const p = input.instructionPlatform;
  return p === 'discord' || p === 'telegram' || p === 'line' ? p : 'web';
}

/** 一覧用: 空白を畳んで max 文字に切る（超えたら … を付ける）。null/空は null */
export function summarizeForList(text: string | null | undefined, max: number): string | null {
  if (!text) return null;
  const flat = text.replace(/\s+/g, ' ').trim();
  if (!flat) return null;
  return flat.length > max ? `${flat.slice(0, max)}…` : flat;
}

/** list_pending_plans の limit を 1〜100（既定 20）に収める */
export function clampPendingPlansLimit(raw: number | undefined): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return 20;
  return Math.min(Math.max(Math.floor(raw), 1), 100);
}
