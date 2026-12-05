/**
 * スレッド宛先バグ根治サイクル（2026-11-30）: WebUI からのプロンプト送信・`//connect` の
 * 宛先スレッドを「クライアントが見ているスレッドが正」として検証・決定する純関数群。
 * 外部 import は同ディレクトリの `thread-scope.js`（`isEphemeralSessionId`）のみ
 * （`node:test` から dist/ を直接 import する thread-routing.ts / thread-clear-guard.ts と同じ流儀）。
 *
 * 【背景】実機バグ報告（2026-11-30）: 左のスレッド一覧のハイライトとチャット窓の中身が食い違い、
 * ユーザーが見ているスレッドとは別のスレッドへ AI プロンプトが送られていた。
 * 真因は `web:command` の payload に宛先スレッドが一切含まれておらず、サーバーが
 * `ChannelSession.currentSessionId`（ブラウザタブ単位で1本のみ）だけで宛先を決めていたこと
 * （doc/devlog/2026-11-30_thread_target.md 参照）。
 *
 * 本モジュールは「誤配送より送信拒否を優先する」（fail-closed）方針で、
 * クライアントが明示的に宛先スレッドを宣言した場合にそれを検証し、
 * - 検証OK: そのスレッドへ切り替えてから実行する
 * - 検証NG: 一切実行せず拒否する（別スレッドへ推測で送らない）
 * の二択のみを返す。宛先未指定（旧クライアント）の場合は現行の `ChannelSession` 経由の決定に
 * 完全に委譲する（後方互換）。
 */

import type { ChatMessageKey } from '@devrelay/shared';
import { isEphemeralSessionId } from './thread-scope.js';

/**
 * キルスイッチ。既定 ON（'0' が明示されたときのみ無効、`isWebCommandPersistEnabled` 等と同じ流儀）。
 * OFF のとき `planWebCommandTarget`/`decideConnectExplicit` は常に従来の `ChannelSession` 経由の
 * 決定に委譲する（挙動は本サイクル導入前と完全に同一になる）。
 */
export function isWebCommandTargetEnabled(raw: string | undefined): boolean {
  return raw !== '0';
}

/**
 * キルスイッチ。既定 ON（'0' が明示されたときのみ無効）。
 * OFF のとき `emitSessionInfoIfChanged` は従来どおり同一セッションの全 web 参加者
 * （他ブラウザタブ含む）へ `web:session_info` をファンアウトする。
 */
export function isSessionInfoSelfOnlyEnabled(raw: string | undefined): boolean {
  return raw !== '0';
}

/** 検証対象スレッドの最小情報（Prisma の型は import せず構造的に代入可能な最小形のみ宣言する）。 */
export interface ThreadTargetSession {
  id: string;
  userId: string;
  projectId: string;
  machineId: string;
  status: string;
}

/** 宛先スレッド検証が失敗した理由。`not-found`/`not-owner` は同一文言で返す（存在の漏洩防止）。 */
export type ThreadTargetRejection = 'not-found' | 'not-owner' | 'ephemeral' | 'project-mismatch' | 'machine-mismatch';

/** 拒否理由 → i18n キー（`chatMessages` のキー名、`not-found`/`not-owner` は同一キー）。 */
export function rejectionMessageKey(reason: ThreadTargetRejection): ChatMessageKey {
  switch (reason) {
    case 'not-found':
    case 'not-owner':
      return 'thread.targetNotFound';
    case 'ephemeral':
      return 'thread.targetUnavailable';
    case 'project-mismatch':
    case 'machine-mismatch':
      return 'thread.targetProjectMismatch';
  }
}

/**
 * 宛先スレッドの共通検証（`web:command` / `//connect` の両方がこれ1本を通る）。
 * 判定順: 存在 → 所有 → 一時セッション → プロジェクト一致 → マシン一致。
 * 所有チェックより前にプロジェクト一致を見ない（他人のスレッドの存在自体を漏らさないため）。
 *
 * `expectedProjectId` / `expectedMachineId` は null/undefined なら検証をスキップする
 * （呼び出し側がヒントを持たない場合に無条件拒否にしないため）。
 */
export function validateThreadTarget(input: {
  requestedSessionId: string;
  session: ThreadTargetSession | null;
  requestUserId: string;
  expectedProjectId?: string | null;
  expectedMachineId?: string | null;
}): { ok: true; sessionId: string } | { ok: false; reason: ThreadTargetRejection } {
  if (!input.session) return { ok: false, reason: 'not-found' };
  if (input.session.userId !== input.requestUserId) return { ok: false, reason: 'not-owner' };
  if (isEphemeralSessionId(input.requestedSessionId)) return { ok: false, reason: 'ephemeral' };
  if (input.expectedProjectId && input.session.projectId !== input.expectedProjectId) {
    return { ok: false, reason: 'project-mismatch' };
  }
  if (input.expectedMachineId && input.session.machineId !== input.expectedMachineId) {
    return { ok: false, reason: 'machine-mismatch' };
  }
  return { ok: true, sessionId: input.requestedSessionId };
}

// -----------------------------------------------------------------------------
// web:command 用（2段。DB SELECT を「宛先を宣言したとき」だけに抑えるための事前判定）
// -----------------------------------------------------------------------------

/** `planWebCommandTarget` の判定結果。 */
export type WebCommandTargetPlan =
  | { action: 'use-context' }
  | { action: 'already-current' }
  | { action: 'validate'; sessionId: string };

/**
 * `web:command` 処理の最初に呼ぶ。DB アクセス無しで「DB 検証が必要か」だけを判定する。
 * - キルスイッチ OFF、または `requestedSessionId` が未指定/空白のみ → `use-context`
 *   （= 従来どおり `context.currentSessionId` で宛先を決める。旧クライアント互換の本体）
 * - 指定値が現在の宛先と同じ → `already-current`（DB を見ない）
 * - それ以外 → `validate`（呼び出し側が DB から session を引いて `decideValidatedTarget` へ渡す）
 */
export function planWebCommandTarget(input: {
  enabled: boolean;
  requestedSessionId?: string | null;
  contextSessionId?: string | null;
}): WebCommandTargetPlan {
  if (!input.enabled) return { action: 'use-context' };
  const requested = input.requestedSessionId?.trim();
  if (!requested) return { action: 'use-context' };
  if (requested === input.contextSessionId) return { action: 'already-current' };
  return { action: 'validate', sessionId: requested };
}

/** `decideValidatedTarget` の判定結果。 */
export type ValidatedTargetDecision =
  | { action: 'switch'; sessionId: string }
  | { action: 'reject'; reason: ThreadTargetRejection };

/**
 * `planWebCommandTarget` が `validate` を返したときに、実際に取得した session 行で検証する。
 * `hintProjectId`（クライアントが送った projectId）との不一致も拒否対象にする
 * （= `payload.projectId` の役割を「不一致なら勝手に繋ぎ直すミューテータ」から
 * 「不一致なら拒否するバリデータ」に変える、本サイクルの核心）。
 * `status:'ended'` は拒否しない（ユーザーが明示的に選んだスレッドは使う意思表示とみなし、
 * `switchChatToThread` 側で active に戻す。24h アイドルスイープの対象は「選ばれていない ended」のまま）。
 */
export function decideValidatedTarget(input: {
  requestedSessionId: string;
  session: ThreadTargetSession | null;
  requestUserId: string;
  hintProjectId?: string | null;
}): ValidatedTargetDecision {
  const validation = validateThreadTarget({
    requestedSessionId: input.requestedSessionId,
    session: input.session,
    requestUserId: input.requestUserId,
    expectedProjectId: input.hintProjectId,
  });
  if (!validation.ok) return { action: 'reject', reason: validation.reason };
  return { action: 'switch', sessionId: validation.sessionId };
}

/**
 * `web:command` 処理内で、projectId ヒントによる自動 `//connect` フォールバック
 * （宛先未指定のときの既存挙動）を実行してよいかを判定する。
 * `use-context` のときだけ true（`already-current`/`validate` の結果である `switch`/`reject` の
 * ときは、宛先が既に確定しているか拒否されているため、ヒントフォールバックで上書きしてはならない）。
 */
export function shouldApplyProjectHint(
  action: WebCommandTargetPlan['action'] | ValidatedTargetDecision['action']
): boolean {
  return action === 'use-context';
}

// -----------------------------------------------------------------------------
// //connect 用（宛先スレッドの無言フォールバックを構造的に到達不能にする）
// -----------------------------------------------------------------------------

/** `decideConnectExplicit` の判定結果。 */
export type ConnectExplicitDecision =
  | { action: 'proceed'; explicitSessionId: string | null }
  | { action: 'reject'; reason: ThreadTargetRejection };

/**
 * `//connect <projectId>` の payload に `sessionId` が同送されていた場合の検証。
 * 検証OKなら `explicitSessionId` として返し、呼び出し側は
 * `handleProjectConnect(projectId, context, explicitSessionId)`（既存の第3引数）に渡す。
 *
 * `expectedMachineId` も検証することで、「検証を通った explicit は必ず
 * `handleProjectConnect` の candidates（同一 user・project・machine・active）か
 * ended 候補のどちらかに含まれる」ことが保証され、`decideConnectTarget` /
 * `decideEndedRevival` を一切変更せずに無言フォールバックを到達不能にできる。
 *
 * `enabled:false` または `requestedSessionId` 未指定 → `proceed, explicitSessionId:null`
 * （= `resolvePreferredThreadId` が従来どおり `context.currentSessionId` を使う経路に落ちる、現行と同一）。
 */
export function decideConnectExplicit(input: {
  enabled: boolean;
  requestedSessionId?: string | null;
  session: ThreadTargetSession | null;
  requestUserId: string;
  projectId: string;
  projectMachineId: string;
}): ConnectExplicitDecision {
  if (!input.enabled) return { action: 'proceed', explicitSessionId: null };
  const requested = input.requestedSessionId?.trim();
  if (!requested) return { action: 'proceed', explicitSessionId: null };
  const validation = validateThreadTarget({
    requestedSessionId: requested,
    session: input.session,
    requestUserId: input.requestUserId,
    expectedProjectId: input.projectId,
    expectedMachineId: input.projectMachineId,
  });
  if (!validation.ok) return { action: 'reject', reason: validation.reason };
  return { action: 'proceed', explicitSessionId: validation.sessionId };
}
