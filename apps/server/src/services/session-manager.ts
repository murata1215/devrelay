import type { Platform, UserContext, Session, FileAttachment, Language } from '@devrelay/shared';
import { tChat, DEFAULT_CHAT_LANGUAGE } from '@devrelay/shared';
import { prisma } from '../db/client.js';
import { resolveSessionLanguage } from './user-settings.js';
import {
  sendDiscordMessage,
  startTypingIndicator as startDiscordTyping,
  stopTypingIndicator as stopDiscordTyping,
  sendDiscordMessageWithId,
  editDiscordMessage
} from '../platforms/discord.js';
import {
  sendTelegramMessage,
  startTypingIndicator as startTelegramTyping,
  stopTypingIndicator as stopTelegramTyping,
  sendTelegramMessageWithId,
  editTelegramMessage
} from '../platforms/telegram.js';
import {
  sendWebMessage,
  startTypingIndicator as startWebTyping,
  stopTypingIndicator as stopWebTyping,
  sendWebMessageWithId,
  editWebMessage,
  broadcastWebRawMessageToUser
} from '../platforms/web.js';
import { sendPushNotificationForSession } from './push-notification-service.js';
import { sendFcmNotificationForSession } from './fcm-service.js';
import { createNotification } from './notification-service.js';
import { decideProgressTimeoutAction } from './progress-timeout.js';
import { resolveProgressRecipients } from './progress-recipients.js';
import { shouldShowCancelHint } from './progress-cancel-hint.js';
import { excludeTaskSessions, isEphemeralSessionId, decideNewSessionScopeId, resolveOutboundAgentScopeId, inheritScopeForReestablishedSession } from './thread-scope.js';
import { buildShareSuffix } from './response-share-rules.js';
import { resolveLiveDeliveryContent } from './response-split.js';
import { endReviewRun } from './review-run-state.js';
import { resolveChatSessionId } from './thread-routing.js';
import { inFlightTurns } from './in-flight-turns.js';
import { isUpdateBusyGuardEnabled } from './update-busy-rules.js';
import { isRearmRequireInFlightEnabled, shouldRearmTracker } from './late-output-rules.js';
import { isTurnEndSignalEnabled, decideTurnEndEmit } from './turn-end-signal.js';
// import { sendLineMessage } from '../platforms/line.js';

// Active sessions: sessionId -> Session participants
const sessionParticipants = new Map<string, Array<{ platform: Platform; chatId: string }>>();

/** 指定セッションの参加者一覧を取得 */
export function getSessionParticipants(sessionId: string): Array<{ platform: Platform; chatId: string }> {
  return sessionParticipants.get(sessionId) || [];
}

/**
 * chatId が参加している全セッション ID を返す（候補が複数ありうることを前提にした逆引き）。
 * スレッド管理 cycle1: 1 chatId が複数プロジェクトタブとして複数セッションに参加するのは
 * 意図された挙動（web.ts）であるため、呼び出し側はこの結果を「1件に確定できるとは限らない」
 * ものとして扱うこと（`resolveChatSessionId()` 参照）。
 */
export function getSessionIdCandidatesByChatId(chatId: string): string[] {
  const candidates: string[] = [];
  for (const [sessionId, participants] of sessionParticipants) {
    if (participants.some(p => p.chatId === chatId)) candidates.push(sessionId);
  }
  return candidates;
}

/**
 * chatId が参加しているセッション ID を逆引きする。
 * スレッド管理 cycle1: 候補が複数ある場合は **null を返す（推測しない）**。
 * 旧実装は Map 走査の「最初の1件」を無条件に返しており、これが S1〜S8（他プロジェクトタブへの
 * 誤配送・承認カードの誤復元）の実体だった（`thread-routing.ts` の `resolveChatSessionId` 参照）。
 */
export function getSessionIdByChatId(chatId: string): string | null {
  const candidates = getSessionIdCandidatesByChatId(chatId);
  return resolveChatSessionId({ contextSessionId: null, fallbackCandidates: candidates });
}

// Progress tracking for streaming output
interface MessageInfo {
  messageId: string | number;  // string for Discord, number for Telegram
  platform: Platform;
}
interface ProgressTracker {
  messages: Map<string, MessageInfo>;  // chatId -> { messageId, platform }
  outputBuffer: string;
  contextInfo: string;  // Context usage info to prepend to final message
  startTime: number;
  updateInterval: NodeJS.Timeout | null;
  timeoutTimer: NodeJS.Timeout | null;  // タイムアウト自動クリーンアップ用
  projectId: string | null;  // Web クライアントへのルーティング用
  language: Language;  // #318: 進捗表示メッセージの言語（開始時に1回だけ解決してキャッシュ）
  machineId: string | null;  // #337: ソフトタイムアウト満了時にマシン生存確認するため
  /**
   * 会話履歴レール 根治(2026-10-18): 最後に `appendSessionOutput()` が呼ばれた時刻（ms）。
   * tracker 作成時は `startTime` と同値で初期化する。`getProgressTrackerAgeMs()` の鮮度判定に使う
   * （tracker の「有無」だけで running を判定すると、回収漏れで恒久的に running=true が返る事故に
   * なるため、「最後に動いた証拠からの経過時間」を別軸で持つ）。
   */
  lastOutputAt: number;
}
const progressTrackers = new Map<string, ProgressTracker>();

/** sessionId → projectId のキャッシュ（DB クエリ不要で projectId を取得するため） */
const sessionProjectMap = new Map<string, string>();

/** sessionId → machineId のキャッシュ（#337、sessionProjectMap と同じ流儀） */
const sessionMachineMap = new Map<string, string>();

/**
 * sessionId → agentScopeId（DB 保存値。string | null）のキャッシュ。
 * スレッド管理 cycle1: sessionProjectMap と同じ流儀。値が Map に無い（未キャッシュ）場合と
 * 「DB 上 null（従来スレッド）」の場合を区別するため、キャッシュヒット時は必ず
 * `string | null` を格納する（`undefined` を格納しない）。
 */
const sessionScopeMap = new Map<string, string | null>();

const PROGRESS_UPDATE_INTERVAL = 8000; // 8 seconds
const MAX_OUTPUT_LINES = 15;
/**
 * エージェント無応答時のソフトタイムアウト（既定5分）。
 * #337: このタイマー満了時、マシンが online なら誤検知として再武装するだけでチャットには出さない
 * （decideProgressTimeoutAction() 参照）。env で調整可能（#321 の DEVRELAY_TOKEN_WARN_SLOW_* の流儀）。
 */
const PROGRESS_TIMEOUT = Number(process.env.DEVRELAY_PROGRESS_TIMEOUT_MS) || 300_000;
/** #337: ハードタイムアウト（既定150分）。マシンが online でも無条件でタイムアウト確定する安全網。
 *  #366: Agent 側 loop-guard の wall-clock（既定120分）より必ず後に発火させること。
 *  再起動耐性サイクル: `turn-recovery.ts` が「サーバー再起動前から実行中だったターン」を
 *  見分ける基準としても再利用するため export する（同じ「まだ実行中とみなせる期間」の定義を
 *  2箇所に複製しないため）。 */
export const PROGRESS_HARD_TIMEOUT = Number(process.env.DEVRELAY_PROGRESS_HARD_TIMEOUT_MS) || 9_000_000;

// Restore session participants from ChannelSession on server startup
export async function restoreSessionParticipants() {
  // Get all ChannelSession records with active sessions
  const channelSessions = await prisma.channelSession.findMany({
    where: {
      currentSessionId: { not: null }
    }
  });

  let restoredCount = 0;
  let reactivatedCount = 0;
  for (const cs of channelSessions) {
    if (cs.currentSessionId) {
      // Check if session exists and get machine status
      const session = await prisma.session.findUnique({
        where: { id: cs.currentSessionId },
        include: { machine: true }
      });

      if (session) {
        // sessionId → projectId / machineId / agentScopeId キャッシュを更新
        sessionProjectMap.set(session.id, session.projectId);
        sessionMachineMap.set(session.id, session.machineId);
        sessionScopeMap.set(session.id, session.agentScopeId);
        // Restore if machine is online (regardless of session status)
        if (session.machine.status === 'online') {
          addParticipant(cs.currentSessionId, cs.platform as Platform, cs.chatId);
          restoredCount++;
          console.log(`✅ Restored session participant: ${cs.platform}:${cs.chatId} -> ${cs.currentSessionId}`);

          // Reactivate ended sessions when machine is back online
          if (session.status === 'ended') {
            await prisma.session.update({
              where: { id: cs.currentSessionId },
              data: { status: 'active', endedAt: null }
            });
            reactivatedCount++;
            console.log(`🔄 Reactivated session: ${cs.currentSessionId}`);
          }
        } else {
          // マシンがオフライン: クリアせず保持（Agent 再接続時に復元される）
          // サーバー起動時は全マシンが offline のため、ここでクリアすると全セッションが失われる
          console.log(`⏳ Machine offline, keeping session for later: ${cs.platform}:${cs.chatId}`);
        }
      } else {
        // Session no longer exists, clear ChannelSession
        await prisma.channelSession.update({
          where: { id: cs.id },
          data: {
            currentSessionId: null,
            currentMachineId: null
          }
        });
        console.log(`🧹 Cleared stale session: ${cs.platform}:${cs.chatId}`);
      }
    }
  }

  console.log(`📋 Restored ${restoredCount} session participant(s), reactivated ${reactivatedCount} session(s)`);
}

/**
 * 特定マシンのセッション参加者を復元する
 * Agent再接続時に呼び出し、ChannelSessionからセッションを復元する
 *
 * @param machineId 復元対象のマシンID
 */
export async function restoreSessionParticipantsForMachine(machineId: string) {
  // このマシンに関連する ChannelSession を取得
  const channelSessions = await prisma.channelSession.findMany({
    where: {
      currentSessionId: { not: null },
      currentMachineId: machineId
    }
  });

  let restoredCount = 0;
  for (const cs of channelSessions) {
    if (cs.currentSessionId) {
      const session = await prisma.session.findUnique({
        where: { id: cs.currentSessionId }
      });

      if (session) {
        sessionProjectMap.set(session.id, session.projectId);
        sessionMachineMap.set(session.id, session.machineId);
        sessionScopeMap.set(session.id, session.agentScopeId);
        addParticipant(cs.currentSessionId, cs.platform as Platform, cs.chatId);
        restoredCount++;

        // ended のセッションを active に戻す
        if (session.status === 'ended') {
          await prisma.session.update({
            where: { id: cs.currentSessionId },
            data: { status: 'active', endedAt: null }
          });
          console.log(`🔄 Reactivated session: ${cs.currentSessionId}`);
        }
      }
    }
  }

  if (restoredCount > 0) {
    console.log(`📋 Restored ${restoredCount} session participant(s) for machine ${machineId}`);
  }
}

/**
 * スレッド管理 cycle1: createSession() の追加オプション。
 * 未指定（従来の呼び出し）の場合、`agentScopeId` は一切採番せず null のまま
 * （＝完全に後方互換。既存 5 箇所の呼び出しはこのオプションを渡さないため無変更で動く）。
 */
export interface CreateSessionOptions {
  /**
   * 作成経路。
   * - 'interactive': 対話経路（`//connect` 等）での新規スレッド作成。
   *   `DEVRELAY_THREADS_SCOPE_INTERACTIVE`（既定 '1'）が有効な場合のみ、
   *   自身の Session id を agentScopeId として採番する
   * - 'mcp': MCP `submit_instruction` 経由。呼び出し元は既にワイヤ上で
   *   `agentScopeId = sessionId` を agent に送っている（#331 以前から）ため、
   *   ここでは DB にもその事実を記録するだけ（ワイヤ上の変更はゼロ）
   */
  origin?: 'interactive' | 'mcp';
  /** スレッド表示名（あれば Session.title に保存） */
  title?: string | null;
  /**
   * agent 再起動等でセッションを再確立する経路で、旧 Session の agentScopeId を
   * そのまま引き継がせたい場合に渡す（null 可＝従来スレッドはそのまま null で引き継ぐ）。
   * 指定された場合は `origin` の値に関わらずこちらが最優先される（新規採番しない。R2 対策）。
   */
  inheritAgentScopeId?: string | null;
}

export async function createSession(
  userId: string,
  machineId: string,
  projectId: string,
  aiTool: string,
  options?: CreateSessionOptions
): Promise<string> {
  const session = await prisma.session.create({
    data: {
      userId,
      machineId,
      projectId,
      aiTool,
      origin: options?.origin ?? 'interactive',
      status: 'active',
      title: options?.title ?? undefined,
      // スレッド一覧（GET /api/threads）は `lastActiveAt desc nulls last` で DB 側ソートするため、
      // NULL のまま作られたスレッドは take の外に落ち、一覧から永久に見えなくなる（fail-closed）。
      // そのため全 create 経路で必ず初期化する。
      // startedAt は DB の CURRENT_TIMESTAMP、こちらは app サーバーのクロックなので数 ms ずれるが、
      // lastActiveAt はソートキーと表示にしか使わないため影響しない。
      // 【非不変条件】`lastActiveAt >= startedAt` は成立を仮定してはならない。
      lastActiveAt: new Date(),
    }
  });

  sessionParticipants.set(session.id, []);
  sessionProjectMap.set(session.id, projectId);
  sessionMachineMap.set(session.id, machineId);

  // agentScopeId の決定（バックフィル禁止の不変条件: options 未指定なら常に null のまま）
  let agentScopeId: string | null = null;
  if (options?.inheritAgentScopeId !== undefined) {
    agentScopeId = inheritScopeForReestablishedSession({ oldAgentScopeId: options.inheritAgentScopeId });
  } else if (options?.origin === 'interactive') {
    const interactiveScopeEnabled = process.env.DEVRELAY_THREADS_SCOPE_INTERACTIVE !== '0';
    agentScopeId = decideNewSessionScopeId({ newSessionId: session.id, interactiveScopeEnabled });
  } else if (options?.origin === 'mcp') {
    agentScopeId = session.id;
  }

  sessionScopeMap.set(session.id, agentScopeId);
  if (agentScopeId !== null) {
    await prisma.session.update({ where: { id: session.id }, data: { agentScopeId } });
  }

  return session.id;
}

/**
 * 指定セッションへ agent プロンプト送信時に付与する scope オプションを解決する。
 * `sendPromptToAgent` / `execConversation` の呼び出し元はこの関数の戻り値をそのまま
 * `scopeOptions` にスプレッドすることで、agentScopeId の DB→wire 変換ロジックを
 * 一箇所（`resolveOutboundAgentScopeId`）に集約する。
 *
 * キャッシュ（sessionScopeMap）にヒットしない場合は DB から解決してキャッシュする
 * （sessionProjectMap と同じ流儀。サーバー再起動直後等でキャッシュが空でも動作する）。
 */
export async function resolveScopeOptionsForSession(
  sessionId: string
): Promise<{ agentScopeId?: string }> {
  let stored = sessionScopeMap.get(sessionId);
  if (stored === undefined) {
    try {
      const session = await prisma.session.findUnique({
        where: { id: sessionId },
        select: { agentScopeId: true },
      });
      stored = session?.agentScopeId ?? null;
      sessionScopeMap.set(sessionId, stored);
    } catch (err) {
      console.error(`Failed to resolve agentScopeId for session ${sessionId}:`, err);
      stored = null;
    }
  }
  const agentScopeId = resolveOutboundAgentScopeId(stored);
  return agentScopeId !== undefined ? { agentScopeId } : {};
}

/**
 * セッションの最終アクティビティ時刻（`lastActiveAt`）を更新する（fire-and-forget）。
 * `teamexec_` / `crossquery_` 等の一時セッションは一覧に出さないため更新をスキップする。
 * 呼び出し元は await しない（プロンプト送信の応答性を lastActiveAt の DB 書き込みで
 * 遅延させないため。失敗してもチャット機能には影響しない）。
 */
export function touchSessionActivity(sessionId: string): void {
  if (isEphemeralSessionId(sessionId)) return;
  prisma.session
    .update({ where: { id: sessionId }, data: { lastActiveAt: new Date() } })
    .catch((err: unknown) => {
      console.error(`Failed to touch lastActiveAt for session ${sessionId}:`, err);
    });
}

export function addParticipant(sessionId: string, platform: Platform, chatId: string) {
  const participants = sessionParticipants.get(sessionId) || [];
  
  // Avoid duplicates
  if (!participants.some(p => p.platform === platform && p.chatId === chatId)) {
    participants.push({ platform, chatId });
    sessionParticipants.set(sessionId, participants);
  }
}

export function removeParticipant(sessionId: string, platform: Platform, chatId: string) {
  const participants = sessionParticipants.get(sessionId) || [];
  const filtered = participants.filter(p => !(p.platform === platform && p.chatId === chatId));
  sessionParticipants.set(sessionId, filtered);
}

/**
 * 指定した Web chatId を全セッションの参加者リストから除去する
 * WS 切断時に呼び出し、stale 参加者の蓄積を防止する
 * インメモリ + DB（ChannelSession）の両方をクリーンアップ
 */
export async function removeWebParticipantFromAllSessions(chatId: string): Promise<void> {
  // インメモリから除去
  for (const [sessionId, participants] of sessionParticipants) {
    const filtered = participants.filter(p => !(p.platform === 'web' && p.chatId === chatId));
    if (filtered.length !== participants.length) {
      sessionParticipants.set(sessionId, filtered);
    }
  }
  // DB（ChannelSession）からも除去（サーバー再起動時の復元を防止）
  try {
    await prisma.channelSession.deleteMany({
      where: { platform: 'web', chatId },
    });
  } catch (e: any) {
    console.warn(`ChannelSession cleanup warning for ${chatId}:`, e.message);
  }
}

export async function endSession(sessionId: string) {
  await prisma.session.update({
    where: { id: sessionId },
    data: { status: 'ended', endedAt: new Date() }
  });
  
  sessionParticipants.delete(sessionId);
}

export async function broadcastToSession(sessionId: string, message: string, isComplete: boolean, files?: FileAttachment[]) {
  const participants = sessionParticipants.get(sessionId) || [];
  let projectId = sessionProjectMap.get(sessionId);

  // キャッシュにない場合は DB から取得（複数エージェント同時実行時のレースコンディション対策）
  if (!projectId) {
    try {
      const session = await prisma.session.findUnique({
        where: { id: sessionId },
        select: { projectId: true },
      });
      if (session?.projectId) {
        projectId = session.projectId;
        sessionProjectMap.set(sessionId, projectId);
        console.log(`📍 projectId resolved from DB for session ${sessionId.substring(0, 8)}...: ${projectId.substring(0, 8)}...`);
      }
    } catch (err) {
      console.error(`Failed to resolve projectId for session ${sessionId}:`, err);
    }
  }

  for (const { platform, chatId } of participants) {
    // Stop typing indicator when response is complete
    if (isComplete) {
      if (platform === 'discord') {
        stopDiscordTyping(chatId);
      } else if (platform === 'telegram') {
        stopTelegramTyping(chatId);
      } else if (platform === 'web') {
        stopWebTyping(chatId);
      }
    }
    // Web クライアントには projectId / sessionId を含めてルーティング可能にする
    // （sessionId はサイクル3のクライアント側ルーティング用。配送先自体は従来どおり participant ベース）
    if (platform === 'web') {
      await sendWebMessage(chatId, message, files, projectId, undefined, sessionId);
    } else {
      await sendMessage(platform, chatId, message, files);
    }
  }
}

export async function startTypingForSession(sessionId: string) {
  const participants = sessionParticipants.get(sessionId) || [];

  for (const { platform, chatId } of participants) {
    if (platform === 'discord') {
      await startDiscordTyping(chatId);
    } else if (platform === 'telegram') {
      await startTelegramTyping(chatId);
    } else if (platform === 'web') {
      await startWebTyping(chatId);
    }
  }
}

// Start progress tracking for a session
/**
 * `ProgressTracker` の骨格を作る（projectId/machineId/language の解決のみ。I/O あり）。
 * `startProgressTracking()`（新規ターン開始）と `ensureTrackerForLateOutput()`（再起動耐性
 * サイクル: tracker 不在で出力を受けたときの再構築）の共通部分をここに一本化する。
 */
async function buildTrackerSkeleton(sessionId: string): Promise<ProgressTracker> {
  // projectId / machineId をキャッシュから取得（どちらか欠けていれば DB から同時に解決、#337）
  let projectId = sessionProjectMap.get(sessionId) ?? null;
  let machineId = sessionMachineMap.get(sessionId) ?? null;
  if (!projectId || !machineId) {
    const session = await prisma.session.findUnique({
      where: { id: sessionId },
      select: { projectId: true, machineId: true },
    });
    if (session) {
      projectId = session.projectId;
      machineId = session.machineId;
      sessionProjectMap.set(sessionId, projectId);
      sessionMachineMap.set(sessionId, machineId);
    }
  }

  // #318/#319: 進捗表示の言語は開始時に1回だけ解決してトラッカーにキャッシュ（毎更新の DB アクセスを避ける）
  // 解決ロジックは resolveSessionLanguage() に単一情報源化（agent-manager.ts と共用、#304/#306/#309 と同種の再発防止）
  const language: Language = await resolveSessionLanguage(sessionId);

  const now = Date.now();
  return {
    messages: new Map(),
    outputBuffer: '',
    contextInfo: '',
    startTime: now,
    updateInterval: null,
    timeoutTimer: null,
    projectId,
    language,
    machineId,
    lastOutputAt: now,
  };
}

export async function startProgressTracking(sessionId: string) {
  const participants = sessionParticipants.get(sessionId) || [];

  // Clean up any existing tracker（新しいターンの開始準備であり終了ではないのでシグナルは送らない）
  stopProgressTracking(sessionId, { emitTurnEnd: false });

  const tracker = await buildTrackerSkeleton(sessionId);
  const { projectId, language } = tracker;

  // Send initial progress message to all participants
  // 2026-09-30: 開始直後は elapsed=0 のため shouldShowCancelHint() は常に false（案内行なし）。
  // 呼び出しは一貫性のため明示的に行う（しきい値変更時にここだけ取り残されないように）。
  for (const { platform, chatId } of participants) {
    if (platform === 'discord') {
      const cancelHint = shouldShowCancelHint({ platform: 'discord', elapsedSeconds: 0, env: process.env });
      const messageId = await sendDiscordMessageWithId(chatId, formatProgressMessage('', 0, language, { cancelHint }));
      if (messageId) {
        tracker.messages.set(chatId, { messageId, platform });
      }
    } else if (platform === 'telegram') {
      const cancelHint = shouldShowCancelHint({ platform: 'telegram', elapsedSeconds: 0, env: process.env });
      const messageId = await sendTelegramMessageWithId(chatId, formatProgressMessage('', 0, language, { cancelHint }));
      if (messageId) {
        tracker.messages.set(chatId, { messageId, platform });
      }
    } else if (platform === 'web') {
      const messageId = await sendWebMessageWithId(chatId, formatProgressMessage('', 0, language), projectId, sessionId);
      if (messageId) {
        tracker.messages.set(chatId, { messageId, platform });
      }
    }
  }

  // Start periodic updates
  tracker.updateInterval = setInterval(() => {
    updateProgressMessages(sessionId);
  }, PROGRESS_UPDATE_INTERVAL);

  // tracker を登録してからタイマーを武装する（armProgressTimeout は progressTrackers から引くため）
  progressTrackers.set(sessionId, tracker);
  armProgressTimeout(sessionId);
}

/**
 * #337: 進捗タイムアウトタイマーを（再）武装する。
 * 従来は startProgressTracking() と appendSessionOutput() に同じ setTimeout がコピーされていた
 * （#304/#319 と同種の同期漏れ予備軍）ため、ここに一本化した。
 */
function armProgressTimeout(sessionId: string): void {
  const tracker = progressTrackers.get(sessionId);
  if (!tracker) return;
  if (tracker.timeoutTimer) {
    clearTimeout(tracker.timeoutTimer);
  }
  tracker.timeoutTimer = setTimeout(() => {
    onProgressTimeout(sessionId);
  }, PROGRESS_TIMEOUT);
}

/**
 * #337: ソフトタイムアウト（無出力 PROGRESS_TIMEOUT）満了時のハンドラ。
 * マシンが online なら「エージェントが生きている」とみなしチャットには何も出さずタイマーを再武装する。
 * offline / 不明、またはセッション開始からのハードタイムアウト超過時は従来どおり finalize する。
 */
async function onProgressTimeout(sessionId: string): Promise<void> {
  const tracker = progressTrackers.get(sessionId);
  if (!tracker) return;

  let machineStatus: string | null = null;
  try {
    if (tracker.machineId) {
      const machine = await prisma.machine.findUnique({
        where: { id: tracker.machineId },
        select: { status: true },
      });
      machineStatus = machine?.status ?? null;
    }
  } catch (err) {
    console.error(`Failed to resolve machine status for session ${sessionId}:`, err);
  }

  const decision = decideProgressTimeoutAction({
    elapsedSinceStartMs: Date.now() - tracker.startTime,
    hardTimeoutMs: PROGRESS_HARD_TIMEOUT,
    machineStatus,
  });

  if (decision.action === 'extend') {
    console.log(`⏳ Progress soft-timeout for session ${sessionId} (${PROGRESS_TIMEOUT / 1000}s since last output), agent online, extending`);
    armProgressTimeout(sessionId);
    return;
  }

  console.warn(`⏱️ Progress timeout for session ${sessionId} (${PROGRESS_TIMEOUT / 1000}s since last output, reason=${decision.reason})`);
  const minElapsed = Math.round(PROGRESS_TIMEOUT / 60000);
  await finalizeProgress(sessionId, tChat(tracker.language, 'progress.timeout', { min: minElapsed }));
  endReviewRun(sessionId);
}

/**
 * 再起動耐性サイクル（2026-11-25）: tracker が無いセッションに出力を受けたときに作り直す。
 *
 * サーバー再起動（または `finalizeProgress`/Agent 切断時の回収漏れ）で `progressTrackers` から
 * 消えた後も、Agent 側は同じターンの出力を送り続ける。従来はここで「⚠️ No tracker found」と
 * ログに出すだけで出力を捨てていたため、再起動後に届いた途中出力は蓄積されず、進捗表示
 * （実行中... N分経過）も無応答タイムアウトの安全網も再武装されなかった。
 *
 * `startProgressTracking()` と異なり、ここでは初回進捗メッセージを送らない
 * （この関数は「出力が届いた後」に呼ばれる反応的な再構築であり、まだ誰も接続していない
 * 可能性がある起動直後でも安全に呼べるようにするため。次の `updateProgressMessages()` の
 * 定期実行時点でその時の `sessionParticipants` に配信される）。
 *
 * `DEVRELAY_PROGRESS_REARM=0` で無効化できる（従来どおり出力を捨てるだけに戻すキルスイッチ）。
 *
 * 追補（2026-12-02）: 「AI実行完了後に届いた、完了とは無関係の遅延出力」でゴーストの tracker が
 * 作られてしまう事故が実機で発生したため、実行中ターン台帳（`inFlightTurns`）にこのセッションの
 * エントリが無い（＝サーバー視点では既にターンが完了している）ときは再武装しない
 * （`shouldRearmTracker()`、`DEVRELAY_REARM_REQUIRE_INFLIGHT=0` で無効化できる）。
 */
export async function ensureTrackerForLateOutput(sessionId: string): Promise<ProgressTracker | null> {
  if (process.env.DEVRELAY_PROGRESS_REARM === '0') return null;
  const existing = progressTrackers.get(sessionId);
  if (existing) return existing;

  const tracker = await buildTrackerSkeleton(sessionId);
  // この間に別経路（通常の ai:output 連打等）が先に tracker を作っていたら、それを尊重する
  // （上書きすると出力を取りこぼす可能性があるため）。
  const raced = progressTrackers.get(sessionId);
  if (raced) return raced;

  const turnInFlight = tracker.machineId != null
    && inFlightTurns.getStartedAt(tracker.machineId, sessionId) !== undefined;
  if (!shouldRearmTracker({
    requireInFlightEnabled: isRearmRequireInFlightEnabled(process.env.DEVRELAY_REARM_REQUIRE_INFLIGHT),
    inFlightTurnsTracked: isUpdateBusyGuardEnabled(process.env.DEVRELAY_UPDATE_BUSY_GUARD),
    turnInFlight,
  })) {
    console.log(`🔇 Not re-arming progress tracker for session ${sessionId} (no in-flight turn recorded, late output dropped)`);
    return null;
  }

  tracker.updateInterval = setInterval(() => {
    updateProgressMessages(sessionId);
  }, PROGRESS_UPDATE_INTERVAL);
  progressTrackers.set(sessionId, tracker);
  armProgressTimeout(sessionId);
  console.log(`🔁 Re-armed progress tracker for session ${sessionId} (late output after tracker loss)`);
  return tracker;
}

// Add output to the buffer
export async function appendSessionOutput(sessionId: string, output: string): Promise<void> {
  let tracker = progressTrackers.get(sessionId);
  if (!tracker) {
    console.log(`⚠️ No tracker found for session ${sessionId} — attempting to re-arm`);
    tracker = await ensureTrackerForLateOutput(sessionId) ?? undefined;
  }
  if (tracker) {
    // タイムアウトタイマーをリセット（最後の出力から PROGRESS_TIMEOUT に延長、#337 で一本化）
    armProgressTimeout(sessionId);
    // 会話履歴レール 根治(2026-10-18): 鮮度判定の基準時刻も更新する
    tracker.lastOutputAt = Date.now();

    // Check if this is context info (starts with 📊)
    if (output.startsWith('📊') && tracker.contextInfo === '') {
      tracker.contextInfo = output;
      console.log(`📊 Context info captured: ${output.trim()}`);
    } else {
      tracker.outputBuffer += output;
      console.log(`📝 Buffer updated: ${tracker.outputBuffer.length} chars total`);
    }
  } else {
    console.log(`⚠️ Could not re-arm tracker for session ${sessionId}, output dropped`);
  }
}

// Update progress messages
async function updateProgressMessages(sessionId: string) {
  const tracker = progressTrackers.get(sessionId);
  if (!tracker) return;

  // S1/C4: 配信先はターン開始時スナップショット（tracker.messages）ではなく、
  // フレーム送信のたびに現在のセッション参加者から live 評価する
  // （web:response / web:user_message / finalizeProgress と同じ評価経路に揃える）。
  // web は tracker に記録が無くても常に対象（ターン開始後に参加したタブにも次のフレームから届く）、
  // discord/telegram は tracker に messageId の記録がある chatId のみ対象（新規投稿はしない）。
  const recipients = resolveProgressRecipients({
    liveParticipants: sessionParticipants.get(sessionId) ?? [],
    trackerMessages: [...tracker.messages],
  });

  const elapsed = Math.floor((Date.now() - tracker.startTime) / 1000);
  // 2026-09-30: web は案内行なし（停止ボタンが案内そのもの）、discord/telegram はしきい値判定を通す。
  // recipient 数だけ整形しないよう1回ずつ先に作る（progress-cancel-hint.ts 参照）。
  const contentPlain = formatProgressMessage(tracker.outputBuffer, elapsed, tracker.language);
  const contentWithHint = formatProgressMessage(tracker.outputBuffer, elapsed, tracker.language, {
    cancelHint: shouldShowCancelHint({ platform: 'discord', elapsedSeconds: elapsed, env: process.env }),
  });

  for (const { platform, chatId, messageId } of recipients) {
    if (platform === 'discord') {
      await editDiscordMessage(chatId, messageId as string, contentWithHint);
    } else if (platform === 'telegram') {
      await editTelegramMessage(chatId, messageId as number, contentWithHint);
    } else if (platform === 'web') {
      await editWebMessage(chatId, (messageId as string) ?? '', contentPlain, elapsed, tracker.projectId, sessionId);
    }
  }
}

// Format the progress message
// 2026-09-30: 第4引数 options.cancelHint で「`k` で停止できます」の案内行を出せるようにした
// （progress-cancel-hint.ts の shouldShowCancelHint() で呼び出し側が判定する）。
// ⏱️ 経過時間の直後・``` フェンスの前に挿入する（末尾だと長い出力に押し流され、
// Discord の2000字分割で2通目に飛ばされ8秒ごとに新規投稿される危険があるため）。
function formatProgressMessage(output: string, elapsedSeconds: number, language: Language = DEFAULT_CHAT_LANGUAGE, options?: { cancelHint?: boolean }): string {
  const lines = output.split('\n').filter(line => line.trim());
  const lastLines = lines.slice(-MAX_OUTPUT_LINES);

  const elapsedLabel = elapsedSeconds < 60
    ? tChat(language, 'progress.elapsedSec', { n: elapsedSeconds })
    : tChat(language, 'progress.elapsedMin', { n: Math.floor(elapsedSeconds / 60) });

  let content = `${tChat(language, 'progress.processing')}\n`;
  content += `⏱️ ${elapsedLabel}\n`;
  if (options?.cancelHint) {
    content += `${tChat(language, 'progress.cancelHint')}\n`;
  }

  if (lastLines.length > 0) {
    content += `\`\`\`\n`;
    content += lastLines.join('\n');
    content += `\n\`\`\``;
  }

  return content;
}

/**
 * 指定 chatId にアクティブな進捗トラッカーがあれば最新状態を返す
 * WS 再接続時に進捗表示を即座に復元するために使用
 *
 * 2026-09-30 バグ修正: 戻り値に sessionId を含める。web タブは切替後も旧セッションの
 * participant に残り続ける設計（command-handler.ts の switchChatToThread、platform !== 'web' 条件）
 * のため、この関数は「その chatId が参加している最初に見つかったセッション」を返すだけで、
 * 今ブラウザが表示中のスレッドとは限らない。sessionId を payload に含めておけば、
 * 受信側（apps/web/src/lib/thread-routing-client.ts の shouldRouteToTab、fail-open 規約）が
 * 表示中スレッドと不一致のときに正しく drop できる（sessionId が無いと fail-open で必ず accept され、
 * 無関係なスレッドの進捗が新規スレッド等に誤表示される）。
 */
export function getActiveProgressForChatId(chatId: string): { output: string; elapsed: number; projectId?: string | null; sessionId?: string } | null {
  for (const [sessionId, participants] of sessionParticipants.entries()) {
    if (!participants.some(p => p.chatId === chatId)) continue;
    const tracker = progressTrackers.get(sessionId);
    if (!tracker) continue;
    const elapsed = Math.floor((Date.now() - tracker.startTime) / 1000);
    const content = formatProgressMessage(tracker.outputBuffer, elapsed, tracker.language);
    return { output: content, elapsed, projectId: tracker.projectId, sessionId };
  }
  return null;
}

/**
 * ゴースト進捗ボックス根治サイクル（2026-12-03）: `sessionParticipants` 登録に依存しない
 * ターン終了シグナル（`web:turn:ended`）をセッション所有者の全ブラウザタブへ送る。
 *
 * `finalizeProgress()`/`stopProgressTracking()` と異なり、こちらは「その瞬間 participant で
 * あるかどうか」を一切見ない（`broadcastWebRawMessageToUser()` はセッション所有者の
 * 全 `web:<userId>:<tabId>` 接続へ無条件に届ける）。WS 再接続直後や `//connect` 処理中など、
 * ブラウザタブが一時的に participant から外れている窓に `web:response` が落ちても、
 * このシグナルは別経路で届くため `Tab.progress` を回収できる。
 * DB 参照が失敗しても黙って諦める（fail-open。配信失敗でターン完了処理自体を止めない）。
 */
function emitTurnEnded(sessionId: string, reason: 'completed' | 'stopped', opts?: { suppressed?: boolean }): void {
  const enabled = isTurnEndSignalEnabled(process.env.DEVRELAY_TURN_END_SIGNAL);
  if (decideTurnEndEmit({ enabled, suppressed: opts?.suppressed ?? false }) === 'skip') return;
  const projectId = sessionProjectMap.get(sessionId);
  prisma.session.findUnique({ where: { id: sessionId }, select: { userId: true, projectId: true } })
    .then(session => {
      if (!session) return;
      broadcastWebRawMessageToUser(session.userId, {
        type: 'web:turn:ended',
        payload: { sessionId, projectId: projectId ?? session.projectId, reason },
      });
    })
    .catch(() => {});
}

// Stop progress tracking and clean up
/**
 * @param opts.emitTurnEnd 既定 true。`startProgressTracking()` 冒頭の「新しいターンを始める前の
 *   既存 tracker 掃除」はターンの終了ではないため、そこだけ `false` を渡して抑止する
 *   （`decideTurnEndEmit()` の `suppressed` に対応）。
 */
export function stopProgressTracking(sessionId: string, opts?: { emitTurnEnd?: boolean }) {
  const suppressed = opts?.emitTurnEnd === false;
  const tracker = progressTrackers.get(sessionId);
  if (tracker) {
    if (tracker.updateInterval) {
      clearInterval(tracker.updateInterval);
    }
    if (tracker.timeoutTimer) {
      clearTimeout(tracker.timeoutTimer);
    }
    progressTrackers.delete(sessionId);
  }
  emitTurnEnded(sessionId, 'stopped', { suppressed });
}

/**
 * セッションで AI 応答が進行中か判定する（#296 自動更新のアイドル判定用）
 * progressTracker が存在する = 応答待ちの実行が走っている
 */
export function isSessionRunning(sessionId: string): boolean {
  return progressTrackers.has(sessionId);
}

/**
 * 会話履歴レール 根治(2026-10-18): 進捗トラッカーの「最後に動いた証拠からの経過時間」（ms）を返す。
 * `isSessionRunning()`（tracker の有無のみ）とは異なり、`thread-activity.ts` の `resolveRunning()` が
 * 鮮度判定（`RUNNING_FRESHNESS_MS`）に使う。tracker が無ければ undefined。
 */
export function getProgressTrackerAgeMs(sessionId: string, nowMs: number): number | undefined {
  const tracker = progressTrackers.get(sessionId);
  if (!tracker) return undefined;
  return nowMs - tracker.lastOutputAt;
}

/**
 * `GET /api/debug/turns`（管理者限定診断エンドポイント）向け: 全進捗トラッカーをそのまま列挙する
 * （フィルタ・削除なし、読み出し専用）。
 */
export function listProgressTrackers(nowMs: number): Array<{ sessionId: string; machineId: string | null; startedAtMs: number; lastOutputAtMs: number; ageMs: number }> {
  const result: Array<{ sessionId: string; machineId: string | null; startedAtMs: number; lastOutputAtMs: number; ageMs: number }> = [];
  for (const [sessionId, tracker] of progressTrackers.entries()) {
    result.push({
      sessionId,
      machineId: tracker.machineId,
      startedAtMs: tracker.startTime,
      lastOutputAtMs: tracker.lastOutputAt,
      ageMs: nowMs - tracker.lastOutputAt,
    });
  }
  return result;
}

/** セッションの contextInfo（📊 Rate Limit 等）を取得する */
export function getSessionContextInfo(sessionId: string): string {
  return progressTrackers.get(sessionId)?.contextInfo || '';
}

/**
 * セッションの contextInfo に文字列を追記する（📊 Rate Limit 等の前置情報）
 * finalizeProgress が contextInfo を最終メッセージの先頭に前置するため、
 * ここで足した内容は DB 保存・各プラットフォーム配信の両方に一貫して乗る。tracker 無しは no-op。
 */
export function appendSessionContextInfo(sessionId: string, text: string): void {
  const tracker = progressTrackers.get(sessionId);
  if (tracker) tracker.contextInfo += text;
}

// Finalize progress with final message
/**
 * 会話履歴レール 根治(2026-10-18) D1: 従来はこの関数の途中（Discord/Telegram/web への配信）で
 * 例外が throw すると、末尾の `progressTrackers.delete(sessionId)` に到達できず tracker が
 * **恒久的に残る**事故があった（`isSessionRunning()` が永久に true を返す＝「返事が返ってきても
 * スピナーが止まらない」）。実際にこの事故を踏んだ機体では Discord への到達性が無く
 * `editDiscordMessage`/`sendDiscordMessage` が高確率で throw する状態だった。
 * 以下の2点で構造的に塞ぐ:
 * - 配信は participant 単位で try/catch し、1件の配信失敗が他の配信・後処理を止めない
 * - tracker と `inFlightTurns` の回収は `finally` で必ず行う（配信が全滅しても「実行中」表示を終わらせる）
 */
export async function finalizeProgress(sessionId: string, finalMessage: string, files?: FileAttachment[], messageId?: string) {
  const tracker = progressTrackers.get(sessionId);
  const participants = sessionParticipants.get(sessionId) || [];

  // Stop the update interval and timeout timer
  if (tracker?.updateInterval) {
    clearInterval(tracker.updateInterval);
  }
  if (tracker?.timeoutTimer) {
    clearTimeout(tracker.timeoutTimer);
  }

  try {
    // Prepend context info to final message if available
    let messageToSend = finalMessage;
    if (tracker?.contextInfo) {
      messageToSend = tracker.contextInfo + finalMessage;
    }

    // AI 回答契約サイクル（2026-11-23 第3版）: AI が境界行で区切った「詳細」（境界行が無ければ
    // 個人の AI プロバイダー設定で生成した要約）を、WebUI・Discord・Telegram 共通で詳細ページへ
    // 切り出す（プラットフォームでの出し分けはしない。詳細の有無だけで決まる）。chatText は
    // 人間向け本文、shareUrl は詳細ページの URL。push/FCM/通知も chatText を使う（🔧 等の進捗
    // ノイズが混じらない・詳細の技術情報で埋まらない）。
    const delivery = await resolveLiveDeliveryContent(messageToSend, sessionId, messageId);
    const chatText = delivery.chatText;
    // リンクは本文に埋め込む（Discord/Telegram は専用の装飾、WebUI/Lite は markdown リンク）。
    // `shareUrl` を別フィールドだけに頼ると、そのフィールドを知らないクライアント（モバイル
    // アプリ等）でリンクが消えてしまう事故が実機で発覚したため、本文内にも必ず入れる
    // （`shareUrl` フィールド自体は将来の専用 UI 用に引き続き渡す）。
    const discordMessageToSend = delivery.shareUrl
      ? chatText + buildShareSuffix('discord', delivery.shareUrl, delivery.ttlDays ?? 0)
      : chatText;
    const telegramMessageToSend = delivery.shareUrl
      ? chatText + buildShareSuffix('telegram', delivery.shareUrl, delivery.ttlDays ?? 0)
      : chatText;
    const webMessageToSend = delivery.shareUrl
      ? chatText + buildShareSuffix('markdown', delivery.shareUrl, delivery.ttlDays ?? 0)
      : chatText;

    // Delete progress messages and send final response
    for (const { platform, chatId } of participants) {
      const msgInfo = tracker?.messages.get(chatId);

      try {
        if (platform === 'discord') {
          stopDiscordTyping(chatId);

          // Edit progress message to show completion, or send new message
          if (msgInfo && !files?.length) {
            // Edit existing message with final content
            await editDiscordMessage(chatId, msgInfo.messageId as string, discordMessageToSend);
          } else {
            // Delete progress message and send new one with files
            if (msgInfo) {
              await editDiscordMessage(chatId, msgInfo.messageId as string, tChat(tracker?.language ?? DEFAULT_CHAT_LANGUAGE, 'progress.complete'));
            }
            await sendDiscordMessage(chatId, discordMessageToSend, files);
          }
        } else if (platform === 'telegram') {
          stopTelegramTyping(chatId);

          // Edit progress message to show completion, or send new message
          if (msgInfo && !files?.length) {
            // Edit existing message with final content
            await editTelegramMessage(chatId, msgInfo.messageId as number, telegramMessageToSend);
          } else {
            // Delete progress message and send new one with files
            if (msgInfo) {
              await editTelegramMessage(chatId, msgInfo.messageId as number, tChat(tracker?.language ?? DEFAULT_CHAT_LANGUAGE, 'progress.complete'));
            }
            await sendTelegramMessage(chatId, telegramMessageToSend, files);
          }
        } else if (platform === 'web') {
          stopWebTyping(chatId);
          // tracker の projectId がない場合は sessionProjectMap からフォールバック
          const finalProjectId = tracker?.projectId ?? sessionProjectMap.get(sessionId);
          await sendWebMessage(chatId, webMessageToSend, files, finalProjectId, messageId, sessionId, delivery.shareUrl ?? undefined);
        }
      } catch (err) {
        // D1: 1 participant への配信失敗（例: Discord 到達不可）で tracker 回収自体を止めない。
        // 配信は失敗してもターンは完了扱いにする（でなければ running が恒久的に true のまま張り付く）。
        console.error(`[SessionManager] finalizeProgress: failed to deliver to ${platform}/${chatId} for session ${sessionId}:`, (err as Error).message);
      }
    }

    // プッシュ通知（タブが閉じていても届く）。chatText を使う（詳細側の技術情報・進捗ノイズで
    // 通知本文が埋まらないようにする。truncateSafe 等での切り詰め前提と相性がよい）。
    sendPushNotificationForSession(sessionId, chatText).catch(() => {});
    // FCM プッシュ通知（モバイルアプリ用）
    sendFcmNotificationForSession(sessionId, chatText).catch(() => {});

    // 通知レコード作成（モバイルアプリの通知一覧用）
    prisma.session.findUnique({ where: { id: sessionId }, include: { project: true } })
      .then(session => {
        if (session) {
          const projectName = session.project?.displayName || session.project?.name || 'Unknown';
          // 切り詰めは createNotification 側（truncateSafe）に任せる。ここで slice すると絵文字を分断する
          // 依頼2: 通知一覧からスレッド直行できるよう対象 sessionId を記録する
          createNotification(session.userId, 'response', session.projectId, projectName, `✅ ${projectName}`, chatText, sessionId).catch(() => {});
        }
      })
      .catch(() => {});
  } finally {
    // D1: 配信が何件失敗しても、tracker と inFlightTurns の回収は必ず行う。
    progressTrackers.delete(sessionId);
    // ゴースト進捗ボックス根治サイクル（2026-12-03）: sessionParticipants に依存しない
    // 終了シグナル。上の participants ループで `web:response` が 1 通も届かなかった場合
    // （再接続直後などで対象タブが participant から外れていた）でも、これで `Tab.progress` を回収できる。
    emitTurnEnded(sessionId, 'completed');
    if (isUpdateBusyGuardEnabled(process.env.DEVRELAY_UPDATE_BUSY_GUARD)) {
      // D4: タイムアウト finalize 経路（onProgressTimeout）はこれまで inFlightTurns を解除していなかった。
      // handleAiOutput(isComplete) 経路からの呼び出しでは既に agent-manager.ts 側で end() 済みだが、
      // end() は未登録キーに対して no-op（二重登録は害がない、applyAgreement と同じ方針）なので安全に重複呼び出しできる。
      const machineId = tracker?.machineId ?? sessionMachineMap.get(sessionId) ?? null;
      if (machineId) inFlightTurns.end(machineId, sessionId);
    }
  }
}

export async function sendMessage(platform: Platform, chatId: string, message: string, files?: FileAttachment[], projectId?: string | null, sessionId?: string) {
  switch (platform) {
    case 'discord':
      await sendDiscordMessage(chatId, message, files);
      break;
    case 'telegram':
      await sendTelegramMessage(chatId, message, files);
      break;
    case 'web':
      await sendWebMessage(chatId, message, files, projectId, undefined, sessionId);
      break;
    case 'line':
      // await sendLineMessage(chatId, message, files);
      console.log(`[LINE] ${chatId}: ${message}`);
      break;
    case 'slack':
      // await sendSlackMessage(chatId, message, files);
      console.log(`[Slack] ${chatId}: ${message}`);
      break;
  }
}

export async function getRecentSessions(userId: string, limit: number = 5) {
  return prisma.session.findMany({
    where: { userId, ...excludeTaskSessions() },
    orderBy: { startedAt: 'desc' },
    take: limit,
    include: {
      machine: true,
      project: true,
      _count: { select: { messages: true } }
    }
  });
}

export async function getSessionMessages(sessionId: string, limit: number = 10) {
  return prisma.message.findMany({
    where: { sessionId },
    orderBy: { createdAt: 'desc' },
    take: limit
  });
}

// Clear all sessions for a specific machine (called when machine goes offline)
/**
 * 会話履歴レール 根治(2026-10-18) D2: 従来は (a) DB 到達不可等で 1 セッションの判定が throw すると
 * ループ全体が中断し残りのセッションが一切片付かず、(b) tracker（`progressTrackers`）自体を
 * 回収していなかった（切断中に実行中だったターンの running が最長150分張り付く）。
 * セッション単位 try/catch にし、`stopProgressTracking()` を明示的に呼んで塞ぐ。
 */
export async function clearSessionsForMachine(machineId: string) {
  const sessionsToClear: string[] = [];

  for (const [sessionId, participants] of sessionParticipants.entries()) {
    try {
      // Get session info from DB to check if it belongs to this machine
      const session = await prisma.session.findUnique({
        where: { id: sessionId },
        select: { machineId: true },
      });

      if (session && session.machineId === machineId) {
        sessionsToClear.push(sessionId);

        // Notify participants that the session ended
        const lang = await resolveSessionLanguage(sessionId);
        const offlineMessage = tChat(lang, 'session.machineOffline');
        for (const { platform, chatId } of participants) {
          try {
            await sendMessage(platform, chatId, offlineMessage);
          } catch (err) {
            console.error(`[SessionManager] Failed to notify ${platform}/${chatId} of machine offline (session ${sessionId}):`, (err as Error).message);
          }
        }
      }
    } catch (err) {
      // D2: 1 セッションの評価失敗（DB 到達不可等）で残りのセッションの後始末を止めない
      console.error(`[SessionManager] Failed to evaluate session ${sessionId} for machine ${machineId} disconnect:`, (err as Error).message);
    }
  }

  // Clear the sessions
  for (const sessionId of sessionsToClear) {
    sessionParticipants.delete(sessionId);
    // D2: 進捗トラッカーも確実に回収する（回収漏れがあると running が張り付いたまま復帰できない）
    stopProgressTracking(sessionId);

    // Update DB session status
    await prisma.session.update({
      where: { id: sessionId },
      data: { status: 'ended', endedAt: new Date() },
    }).catch(() => {
      // Ignore errors if session doesn't exist
    });
  }

  if (sessionsToClear.length > 0) {
    console.log(`[SessionManager] Cleared ${sessionsToClear.length} sessions for machine ${machineId}`);
  }
}

/**
 * 指定マシンのアクティブセッション参加者全員に通知を送る（セッションは終了させない）。
 * `clearSessionsForMachine` と同じ「sessionParticipants を machineId で絞り込む」方式を踏襲するが、
 * こちらはセッション自体を終了させない（Claude ログイン切れ検知など、マシン単位のイベントを
 * チャットへ流すための汎用ヘルパー。Phase1 #claude-auth で新設）。
 * 参加者ごとに `resolveSessionLanguage()` で言語を解決してから buildMessage を呼ぶため、
 * 同じマシンでも言語設定が異なる参加者には別々の文言が届く。
 */
export async function notifySessionsForMachine(machineId: string, buildMessage: (lang: Language) => string): Promise<void> {
  for (const [sessionId, participants] of sessionParticipants.entries()) {
    if (participants.length === 0) continue;
    const session = await prisma.session.findUnique({
      where: { id: sessionId },
      select: { machineId: true },
    });
    if (session && session.machineId === machineId) {
      const lang = await resolveSessionLanguage(sessionId);
      const message = buildMessage(lang);
      for (const { platform, chatId } of participants) {
        await sendMessage(platform, chatId, message);
      }
    }
  }
}

// Get all active sessions (in-memory sessions with participants)
/**
 * メモリ内のアクティブセッション（参加者がいるセッション）を取得
 * displayName が設定されている場合は machineDisplayName に反映
 */
export async function getActiveSessions() {
  const activeSessions: Array<{
    sessionId: string;
    machineName: string;
    machineDisplayName: string;
    projectName: string;
    aiTool: string;
    participants: Array<{ platform: Platform; chatId: string }>;
    startedAt: Date;
  }> = [];

  for (const [sessionId, participants] of sessionParticipants.entries()) {
    if (participants.length === 0) continue;

    // Get session info from DB
    const session = await prisma.session.findUnique({
      where: { id: sessionId },
      include: {
        machine: true,
        project: true,
      },
    });

    if (session && session.status === 'active') {
      activeSessions.push({
        sessionId,
        machineName: session.machine.name,
        machineDisplayName: session.machine.displayName ?? session.machine.name,
        projectName: session.project.name,
        aiTool: session.aiTool,
        participants,
        startedAt: session.startedAt,
      });
    }
  }

  return activeSessions;
}
