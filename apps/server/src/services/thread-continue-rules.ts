/**
 * MCP スレッド続き書き込みサイクル（2026-12-21）: list_threads / post_to_thread / get_thread_turn の
 * 判定ロジックを DB 非依存の純関数として切り出したモジュール。
 *
 * node:test が dist/ を直接 import して検証できるよう、外部 import は thread-scope.ts
 * （外部依存ゼロ）のみ。
 *
 * 背景: submit_instruction / ask_project は毎回新しい Session を作るため、WebUI 等で始めた既存スレッドの
 * 続きを MCP から書けなかった。既存ツールに sessionId を足すと後続ツール（approve_implementation /
 * get_answer / get_build_status）の「1 Session = 1 ターン」前提が崩れるため、新ツール 3 本で足す。
 */

import { isEphemeralSessionId } from './thread-scope.js';

/** キルスイッチ（既定 ON）。`DEVRELAY_MCP_THREAD_CONTINUE=0` のときだけ 3 ツールを登録しない。 */
export function isThreadContinueEnabled(raw: string | undefined): boolean {
  return raw !== '0';
}

/** post_to_thread の発言種別 */
export type ThreadPostMode = 'instruction' | 'question';

/** post_to_thread が拒否する理由コード */
export type ThreadWriteRejectCode =
  | 'notFound'
  | 'cancelled'
  | 'questionThread'
  | 'awaitingApproval'
  | 'busy'
  | 'agentOffline';

/** 判定に使う Session の最小形（Prisma の Session がそのまま構造的に代入できる） */
export interface ThreadWriteSession {
  id: string;
  userId: string;
  origin: string;
  kind?: string | null;
  status: string;
  cancelledAt?: Date | null;
  approvedAt?: Date | null;
}

/** 存在の漏洩を防ぐため、存在しない・他人・一時セッション・削除済みはすべてこの同一文言にする */
export const THREAD_NOT_FOUND_MESSAGE = 'Thread not found';

export type ThreadWriteDecision =
  | { ok: true; reactivate: boolean }
  | { ok: false; code: ThreadWriteRejectCode; message: string };

/**
 * post_to_thread の書き込み可否を判定する（状態を変える前にすべて判定するための純関数）。
 * 判定順は表のとおり: notFound → cancelled → questionThread → awaitingApproval → busy → agentOffline。
 *
 * - `session` が null、他人のもの、一時セッション、プロジェクト/マシン削除済み（`deleted`）は同一文言の notFound
 * - kind='question'（ask_project 由来）のスレッドへ instruction は不可（question は可）
 * - origin='mcp' の submit_instruction が未承認（approvedAt なし）のとき、instruction は不可
 *   （プランの承認 or 取消が先。question は読み取り専用なので許可する）
 * - ended のスレッドは拒否せず `reactivate:true` を返す（WebUI で選び直したときと同じ）
 */
export function decideThreadWrite(input: {
  session: ThreadWriteSession | null;
  deleted?: boolean;
  requestedUserId: string;
  mode: ThreadPostMode;
  running: boolean;
  agentConnected: boolean;
  agentOutdated: boolean;
}): ThreadWriteDecision {
  const { session, requestedUserId, mode } = input;
  if (!session || input.deleted || session.userId !== requestedUserId || isEphemeralSessionId(session.id)) {
    return { ok: false, code: 'notFound', message: THREAD_NOT_FOUND_MESSAGE };
  }
  if (session.cancelledAt) {
    return {
      ok: false,
      code: 'cancelled',
      message: 'This thread was cancelled and cannot be continued. Start a new one with submit_instruction or ask_project.',
    };
  }
  if (session.kind === 'question' && mode === 'instruction') {
    return {
      ok: false,
      code: 'questionThread',
      message: 'This thread is a question (ask_project). Only mode "question" can be posted to it.',
    };
  }
  if (mode === 'instruction' && session.origin === 'mcp' && session.kind !== 'question' && !session.approvedAt) {
    return {
      ok: false,
      code: 'awaitingApproval',
      message: 'This submission is waiting for approval. Use approve_implementation or cancel_submission first.',
    };
  }
  if (input.running) {
    return {
      ok: false,
      code: 'busy',
      message: 'This thread is still processing a previous turn. Wait until it finishes (get_thread_turn / get_build_status), then try again.',
    };
  }
  if (!input.agentConnected) {
    return { ok: false, code: 'agentOffline', message: 'Agent is offline' };
  }
  if (input.agentOutdated) {
    return { ok: false, code: 'agentOffline', message: 'Agent needs update. Send "u" command first.' };
  }
  return { ok: true, reactivate: session.status === 'ended' };
}

/** get_thread_turn の状態 */
export type ThreadTurnState = 'queued' | 'running' | 'answered' | 'failed' | 'superseded';

/**
 * 発言（turnId = user Message id）に対する返答の状態を導く。
 * - 発言より後に AI 返答がある → answered
 * - 無く、実行中 → running
 * - 無く、発言と AI 返答の間に別の人間発言が入った → superseded（この発言への返答はもう来ない）
 * - 無く、経過が timeoutMs を超えた → failed
 * - それ以外 → queued
 */
export function deriveThreadTurnState(input: {
  hasAiReplyAfter: boolean;
  running: boolean;
  hasLaterUserMessage: boolean;
  elapsedMs: number;
  timeoutMs: number;
}): ThreadTurnState {
  if (input.hasAiReplyAfter) return 'answered';
  if (input.running) return 'running';
  if (input.hasLaterUserMessage) return 'superseded';
  if (input.elapsedMs >= input.timeoutMs) return 'failed';
  return 'queued';
}

/** list_threads の limit を 1〜50（既定 20）に収める */
export function clampThreadListLimit(raw: number | undefined): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return 20;
  return Math.min(Math.max(Math.floor(raw), 1), 50);
}

/**
 * スレッド単位の同時書き込みロック（プロセス内）。サーバーは 1 プロセスのため DB 変更なしで
 * 「チェックを同時に通過する 2 件の投稿」を防げる。取得できたら true。必ず finally で release する。
 */
const writeLocks = new Set<string>();
export function acquireThreadWriteLock(sessionId: string): boolean {
  if (writeLocks.has(sessionId)) return false;
  writeLocks.add(sessionId);
  return true;
}
export function releaseThreadWriteLock(sessionId: string): void {
  writeLocks.delete(sessionId);
}

/** question 発言のプロンプト末尾に付ける、プランの印を書かせないための固定文（承認待ちの誤記録対策） */
export const QUESTION_NO_PLAN_MARKER_LINE =
  'このターンは質問への回答のみです。プランの提示ではないため、プランの印（devrelay:plan のコメント行）は書かないでください。';
