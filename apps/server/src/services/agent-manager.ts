import type { WebSocket } from 'ws';
import type { FastifyRequest } from 'fastify';
import {
  PROTOCOL_VERSION,
  type AgentMessage,
  type ServerToAgentMessage,
  type Machine,
  type Project,
  type AiTool,
  type FileAttachment,
  type WorkState,
  type AiListResponsePayload,
  type AiSwitchedPayload,
  type AiCancelledPayload,
  type AgentVersionInfoPayload,
  type AgentUpdateStatusPayload,
  type ToolApprovalRequestPayload,
  type ToolApprovalAutoPayload,
  type ToolApprovalPromptPayload,
  type ServerToWebMessage,
  type Platform,
  type ScaffoldCreatedPayload,
  type ScreenAnalyzeRequestPayload,
  type ScreenAnalysis,
  type ResponseSummarizeRequestPayload,
  type ClaudeAuthStatusPayload,
  type ClaudeLoginUrlPayload,
  type ClaudeLoginResultPayload,
  type AgentCapability,
  type CapabilityConfig,
  type AgentCapabilitySyncPayload,
  type RawPromptPayload,
  type RawResultPayload,
  type RepoAuthRequestPayload,
  type HandoverApplyPayload,
  type HandoverAppliedPayload,
  type EphemeralStatePolicy,
} from '@devrelay/shared';
import { prisma } from '../db/client.js';
import { resolveAgentRepoAuthFromEnv, decideRepoAuthRateLimit } from './agent-repo-rules.js';
import { appendSessionOutput, finalizeProgress, broadcastToSession, clearSessionsForMachine, restoreSessionParticipantsForMachine, sendMessage, getSessionParticipants, getSessionContextInfo, notifySessionsForMachine } from './session-manager.js';
import { sendWebRawMessage, broadcastWebRawMessage, broadcastWebRawMessageToUser } from '../platforms/web.js';
import { sendDiscordToolApproval, resolveDiscordToolApproval, sendDiscordToolApprovalAuto } from '../platforms/discord.js';
import { sendTelegramToolApproval, resolveTelegramToolApproval, sendTelegramToolApprovalAuto } from '../platforms/telegram.js';
import { summarizeBuildOutput } from './build-summarizer.js';
import { sendFcmNotificationForToolApproval } from './fcm-service.js';
import { createNotification } from './notification-service.js';
import { excludeTaskSessions } from './thread-scope.js';
import { handleTaskAck, handleTaskResult, handleTaskAgentConnected, handleTaskAgentDisconnected } from './task-finalize.js';
import { buildAgreementApplyPrompt } from './agreement-template.js';
import { buildToolApprovalPromptPayload, type ToolApprovalPromptPayloadWithSession } from './tool-approval-payload.js';
import Anthropic from '@anthropic-ai/sdk';
import { getUserSetting, getApiKeyForProvider, getApiKeyForTerminalAi, SettingKeys, resolveModelForTool, resolveSessionLanguage, modelSettingKey } from './user-settings.js';
import { isAiSettingLocked } from './org-ai-defaults.js';
import { isProjectModelEnabled, decideScopedModel, type DecideScopedModelInput } from './project-model-rules.js';
import type { ModelSelectableAiTool } from '@devrelay/shared';
import { buildBacklogPromptLine } from './backlog.js';
import { isBriefReplyEnabled, shouldPrependBriefReplyLine, BRIEF_REPLY_PROMPT_LINE } from './brief-reply-rules.js';
import { isThreadStateBadgeEnabled, hasPlanMarkerLine, stripPlanMarkerLine, PLAN_MARKER_PROMPT_LINE } from './thread-state-rules.js';
import { isPendingPlansEnabled, shouldRecordPendingPlan } from './pending-plan-rules.js';
import { decideSandboxDispatch } from './sandbox-dispatch-rules.js';
import { pickAvailableAiTool } from './ai-tool-availability.js';
import { isModelSelectableAiTool, isLanguage, DEFAULT_CHAT_LANGUAGE, tChat, type Language, UTILITY_MODEL_ANTHROPIC, resolveDisplayModel } from '@devrelay/shared';
import OpenAI from 'openai';
import { generateToolRule } from './tool-format.js';
import { processMessageFilesEmbedding } from './embedding-service.js';
import { processTurnKnowledge } from './knowledge-service.js';
import { isKnowledgeEnabled } from './knowledge-rank.js';
import { maybeGenerateThreadAutoTitle } from './thread-auto-title.js';
import { endReviewRun } from './review-run-state.js';
import { checkIpAllowed } from './org-control.js';
import { resolvePermissionPolicy } from './permission-policy.js';
import type { ManagementInfo } from '@devrelay/shared';
import { decideClaudeAuthUpdate } from './claude-auth-precedence.js';
import { validateOAuthCode } from './claude-login-code.js';
import { sanitizeOutputRelPath } from './attachment-validation.js';
import { shouldRecordPlanAiSession, buildPlanAiSessionWhere } from './submission-guard.js';
import { normalizeStopReason, isStopReasonTruncated } from './stop-reason.js';
import { truncateOnLineBoundary } from './content-truncate.js';
import { stripProgressMarkers } from './progress-markers.js';
import { inFlightTurns } from './in-flight-turns.js';
import { isUpdateBusyGuardEnabled } from './update-busy-rules.js';
import {
  isOrgIsolationFixesEnabled,
  decideApprovalActor,
  decideApprovalFallbackTargets,
  resolveAgentFrameMismatchPolicy,
  decideAgentFrame,
} from './org-isolation-guard.js';
import { isProjectAiEnabled, decideAiToolSubstitutionWrite } from './project-ai-rules.js';

/** サーバーが要求する最小プロトコルバージョン（これ未満の Agent は会話制限） */
const MIN_PROTOCOL_VERSION = 0; // TODO: revert to 1 after agent update

/** バージョン不足の Agent を記録（接続は許可するが会話は拒否、u コマンドのみ許可） */
const outdatedAgents = new Set<string>();

/**
 * スレッド管理 cycle2: 接続中の Agent が申告した capability（machineId -> Set<AgentCapability>）。
 * `outdatedAgents` と同じパターン（接続時 set → 切断時 delete）。DB には永続化しない
 * （オフライン機に `x` を送る経路はそもそも無く、再接続のたびに正しい値で上書きされるため、
 * 永続化するとむしろ stale な値が残るリスクがあるだけで得るものがない）。
 */
const agentCapabilities = new Map<string, Set<AgentCapability>>();

/**
 * raw-completion Phase 2: 接続中の Agent が申告した `availableAiTools`（machineId -> AiTool[]）。
 * `agentCapabilities` と同じパターン（接続時 set → 切断時 delete、DB 永続化なし）。
 * 従来は `handleAgentConnect` が受け取って `reconcileProjects` にだけ渡し、値自体は保持していなかった
 * （raw-completion-api.ts が `ai==='codex'` のとき「対象 Agent に Codex CLI がインストール済みか」を
 * 判定する必要が生まれたため、Phase 2 で新設）。
 */
const agentAvailableAiTools = new Map<string, AiTool[]>();

// Connected agents: machineId -> WebSocket
const connectedAgents = new Map<string, WebSocket>();

// Machine info cache: machineId -> Machine
const machineCache = new Map<string, Machine>();

// Pending history requests: requestId -> { resolve, reject, timeout }
interface HistoryRequest<T> {
  resolve: (value: T) => void;
  reject: (error: Error) => void;
  timeout: ReturnType<typeof setTimeout>;
}
const pendingHistoryDatesRequests = new Map<string, HistoryRequest<string[]>>();
const pendingHistoryExportRequests = new Map<string, HistoryRequest<string>>();

// AI tool list/switch requests
const pendingAiListRequests = new Map<string, HistoryRequest<AiListResponsePayload>>();
const pendingAiSwitchRequests = new Map<string, HistoryRequest<AiSwitchedPayload>>();

// クロスプロジェクトクエリの待機: sessionId → { resolve, reject, timeout }
// ask-member API が一時セッションの完了を待つために使用
const pendingCrossQueries = new Map<string, HistoryRequest<{ output: string; files?: FileAttachment[] }>>();

// Scaffold 要求の待機: requestId → { resolve, reject, timeout }
const pendingScaffolds = new Map<string, HistoryRequest<{ name: string; path: string; ok: boolean; error?: string }>>();

/**
 * raw-completion（ゲーム席用の素の completion API）の待機: requestId → { resolve, reject, timeout }
 * `pendingCrossQueries`（sessionId キー）とは別の専用 Map（requestId キー、実装プラン D2）。
 * `handleAiOutput`/`sendPromptToAgent` は一切変更せず、専用チャネル `server:raw:prompt` /
 * `agent:raw:result` の送受信のみをこの Map が担う。
 */
const pendingRawCompletions = new Map<string, HistoryRequest<RawResultPayload>>();

/** スレッド引継ぎ（`n`）: `server:handover:apply` の応答待ち（requestId キー） */
const pendingHandoverApplies = new Map<string, HistoryRequest<HandoverAppliedPayload>>();

/**
 * クロスプロジェクトクエリの待機をキャンセルする（HTTP 切断時のクリーンアップ用）
 * curl タイムアウト等でクライアントが切断した場合に呼び出し、Promise を reject してリソース解放する
 */
export function cancelPendingCrossQuery(sessionId: string) {
  const pending = pendingCrossQueries.get(sessionId);
  if (pending) {
    clearTimeout(pending.timeout);
    pendingCrossQueries.delete(sessionId);
    pending.reject(new Error('Client disconnected'));
    console.log(`🔌 Pending cross query cancelled: ${sessionId}`);
  }
}

/**
 * raw-completion（ゲーム席用の素の completion API）の Server → Agent 送信。
 * `sendPromptToAgent`（対話セッション向け・DB ラウンドトリップ有・`sessionInfoMap` 待機あり）とは
 * 完全に独立した経路（実装プラン D2）。DB アクセスはゼロ、`sendToAgent` で即時送信するのみ
 * （ルート側 `raw-completion-api.ts` で認証・所有権・capability 検証を終えている前提）。
 * `payload.timeoutMs`（Agent 側予算）より長い猶予を持たせて server 側でも timeout する
 * （Agent の `finally` 応答が来なかった場合の保険。通常は Agent 側の応答が先に届く）。
 */
export function sendRawPromptToAgent(machineId: string, payload: RawPromptPayload): Promise<RawResultPayload> {
  // サイクル3.1: 実行中ターン台帳に登録（requestId をキーにする、台帳は machine 単位の Map のためキー自体は
  // sessionId と衝突しない独立空間）。完了・timeout・切断のいずれでも必ず end() されるよう finally で解除する。
  if (isUpdateBusyGuardEnabled(process.env.DEVRELAY_UPDATE_BUSY_GUARD)) {
    inFlightTurns.start(machineId, payload.requestId, Date.now());
  }
  return new Promise<RawResultPayload>((resolve, reject) => {
    const timeout = setTimeout(() => {
      pendingRawCompletions.delete(payload.requestId);
      reject(new Error('raw-completion timed out on server side'));
    }, payload.timeoutMs + 10000);

    pendingRawCompletions.set(payload.requestId, { resolve, reject, timeout });

    sendToAgent(machineId, { type: 'server:raw:prompt', payload });
  }).finally(() => {
    inFlightTurns.end(machineId, payload.requestId);
  });
}

/**
 * `agent:raw:result` 受信ハンドラ。`pendingRawCompletions` の該当 requestId を解決する。
 * `handleAiOutput`（対話セッション向け）とは別関数（実装プラン D2、既存関数は 0 行変更）。
 */
async function handleRawResult(payload: RawResultPayload) {
  const pending = pendingRawCompletions.get(payload.requestId);
  if (!pending) return;
  clearTimeout(pending.timeout);
  pendingRawCompletions.delete(payload.requestId);
  pending.resolve(payload);
}

/**
 * raw-completion の待機をキャンセルする（HTTP クライアント切断時のクリーンアップ用、
 * `cancelPendingCrossQuery` と同じパターン）。
 */
export function cancelPendingRawCompletion(requestId: string) {
  const pending = pendingRawCompletions.get(requestId);
  if (pending) {
    clearTimeout(pending.timeout);
    pendingRawCompletions.delete(requestId);
    pending.reject(new Error('Client disconnected'));
    console.log(`🔌 Pending raw completion cancelled: ${requestId}`);
  }
}

/**
 * 読取PATのサーバー配布サイクル: `agent:repo:auth:request` のレート制限用スライディング窓
 * （machineId → 直近リクエスト時刻の配列。プロセス内メモリのみ、再起動で消えて問題ない）。
 * HTTP 側 `agent-repo-auth-api.ts` の Map とは別個（WS/HTTP いずれの経路からも独立して制限する）。
 */
const repoAuthWsRequests = new Map<string, number[]>();
const REPO_AUTH_WS_RATE_WINDOW_MS = 60 * 1000;
const REPO_AUTH_WS_RATE_LIMIT = 10;

/**
 * `agent:repo:auth:request`（Agent → Server、要求ドリブン）の受信ハンドラ。
 * サーバーは既にこの WS 接続で `drl_` トークン認証済み（`handleAgentConnect`）なので、
 * ここでは再認証せず `machineId`（接続時に確定済み）だけを使う。
 *
 * **`authHeader`/PAT を一切 `console.*` に出さない**（`sendToAgent` も type のみログする既存仕様）。
 * `secureTransport`（WS upgrade 時の `req.protocol`/loopback 判定）が false の場合は
 * 要件5（HTTPS/WSS 以外では送らない）により配布しない。
 */
function handleRepoAuthRequest(machineId: string | null, payload: RepoAuthRequestPayload, secureTransport: boolean) {
  if (!machineId) return;

  if (!secureTransport) {
    console.warn(`[agent-repo-auth] machineId=${machineId} insecure transport, not distributing`);
    sendToAgent(machineId, { type: 'server:repo:auth', payload: { requestId: payload.requestId, repoUrl: null, authHeader: null } });
    return;
  }

  const now = Date.now();
  const timestamps = repoAuthWsRequests.get(machineId) ?? [];
  const allowed = decideRepoAuthRateLimit({ timestamps, now, windowMs: REPO_AUTH_WS_RATE_WINDOW_MS, max: REPO_AUTH_WS_RATE_LIMIT });
  if (!allowed) {
    console.warn(`[agent-repo-auth] machineId=${machineId} rate limited (WS)`);
    sendToAgent(machineId, { type: 'server:repo:auth', payload: { requestId: payload.requestId, repoUrl: null, authHeader: null } });
    return;
  }
  const updated = timestamps.filter((t) => t > now - REPO_AUTH_WS_RATE_WINDOW_MS);
  updated.push(now);
  repoAuthWsRequests.set(machineId, updated);

  const resolved = resolveAgentRepoAuthFromEnv((s: string) => Buffer.from(s).toString('base64'));

  // originUrl が配布対象の repoUrl と一致しない場合は配布しない（別リポジトリの origin に
  // PAT を渡しても意味がなく、設定ミスで誤った repo に PAT が渡る事故を防ぐ）
  const repoUrl = resolved.repoUrl === payload.originUrl ? resolved.repoUrl : null;
  const authHeader = repoUrl ? resolved.authHeader : null;

  console.log(`[agent-repo-auth] machineId=${machineId} distributed=${authHeader !== null} (WS)`);

  sendToAgent(machineId, {
    type: 'server:repo:auth',
    payload: { requestId: payload.requestId, repoUrl, authHeader },
  });
}

// プロジェクトファイル読み取り要求の待機: requestId → { resolve, reject, timeout }
const pendingFileReadRequests = new Map<string, HistoryRequest<{ content: string | null; error?: string }>>();

// プランファイル読み取り要求の待機: requestId → { resolve, reject, timeout }
const pendingPlanRequests = new Map<string, HistoryRequest<{ filename: string | null; content: string | null }>>();

// Agent ローカルの projectsDirs: machineId -> string[]（接続時に報告される）
const agentLocalProjectsDirs = new Map<string, string[]>();

// Heartbeat: メモリ内で lastSeenAt を管理し、60秒ごとにまとめて DB 更新（バッチ化）
const lastSeenMap = new Map<string, Date>();

// 未配信の設定更新: machineId -> { payload, retries, createdAt }
// pushConfigUpdate で WebSocket 送信が失敗する場合（接続が半開き状態等）に備え、
// 次回 agent:ping 受信時にリトライする。Agent から agent:config:ack を受信したら削除。
// 旧バージョン Agent は ack を返さないため、最大リトライ回数で打ち切る。
const MAX_CONFIG_RETRIES = 5;
interface PendingConfigUpdate {
  config: {
    projectsDirs?: string[] | null;
    allowedTools?: string[] | null;
    skipPermissions?: boolean;
    disableAsk?: boolean;
    // サイクルP1: Capability 配布設定（null = 明示的にクリア、undefined = このフィールドは今回更新しない）
    capabilityConfig?: CapabilityConfig | null;
  };
  retries: number;
}
const pendingConfigUpdates = new Map<string, PendingConfigUpdate>();

/** 切断猶予タイマー: 短時間の切断（Caddy reload 等）で再接続した場合にオフライン通知をキャンセルする */
const disconnectTimers = new Map<string, ReturnType<typeof setTimeout>>();
const DISCONNECT_GRACE_PERIOD = 5000; // 5秒

// バージョン確認リクエスト: machineId -> Promise コールバック
const pendingVersionCheckRequests = new Map<string, HistoryRequest<AgentVersionInfoPayload>>();

// 更新リクエストの通知先: machineId -> { platform, chatId, projectId, language }（完了/エラー通知用）
// #320: language は完了/エラー/タイムアウト通知の表示言語（未指定時は DEFAULT_CHAT_LANGUAGE にフォールバック）
const pendingUpdateNotify = new Map<string, { platform: Platform; chatId: string; projectId?: string; language?: Language }>();

/**
 * `login` フローの通知先・requestId: machineId -> { requestId, platform, chatId, projectId, language, timer }
 * （#326 Phase2）。cli.js 側の OAuth フローが singleton のため Agent 側は machine あたり1本のみ、
 * サーバー側もこの Map で machine あたり1件に限定する（同時に2つの `login` を許可しない）。
 */
interface PendingClaudeLogin {
  requestId: string;
  platform: Platform;
  chatId: string;
  projectId?: string;
  language: Language;
  timer: ReturnType<typeof setTimeout>;
}
const pendingClaudeLogin = new Map<string, PendingClaudeLogin>();
/** `login` フローのタイムアウト: 10分以内に完了しなければ中断してユーザーに通知 */
const CLAUDE_LOGIN_TIMEOUT = 10 * 60 * 1000;

// Agent 再接続フラグ: Agent が再接続した machineId を記録
// 再接続後の最初のプロンプトでセッション再開始が必要かを判定するために使用
const needsSessionRestart = new Set<string>();

export function setupAgentWebSocket(connection: { socket: WebSocket }, req: FastifyRequest) {
  const ws = connection.socket;
  let machineId: string | null = null;
  // サイクルO1 段階0（doc/org-isolation-survey.md 3-B #3）: agent:connect の認証処理
  // （await 中）に後続フレームが割り込んで未認証のまま処理されてしまうレースを防ぐため、
  // 進行中の認証 Promise を保持する。
  let authPromise: Promise<string | null> | null = null;

  console.log('🔌 New agent connection attempt');

  ws.on('message', async (data) => {
    try {
      const message: AgentMessage = JSON.parse(data.toString());

      if (message.type !== 'agent:connect' && authPromise) {
        // handleAgentConnect は reject しない設計のため catch は防御のみ
        try { await authPromise; } catch { /* no-op */ }
      }

      if (message.type !== 'agent:connect') {
        // サイクルO1 段階0: 認証済み machineId（この接続で agent:connect が確定させた値）と
        // 自己申告の payload.machineId を照合する。未認証なら拒否、不一致は既定で上書きする
        // （実測: インストーラ提供機は config.machineId が常に空文字、devrelay setup 提供機は
        // ローカル生成 nanoid を送り続けるため、reject を既定にすると AI 応答が届かなくなる）。
        const rawPayload = (message as unknown as { payload?: Record<string, unknown> }).payload;
        const payloadMachineId = typeof rawPayload?.machineId === 'string' ? rawPayload.machineId : undefined;
        const decision = decideAgentFrame({
          enabled: isOrgIsolationFixesEnabled(process.env.DEVRELAY_ORG_ISOLATION_FIXES),
          frameType: message.type,
          authenticatedMachineId: machineId,
          payloadMachineId,
          mismatchPolicy: resolveAgentFrameMismatchPolicy(process.env.DEVRELAY_AGENT_FRAME_MISMATCH),
        });
        if (decision.action === 'reject') {
          console.warn(`⚠️ [agent-frame] rejected ${message.type}: ${decision.reason}`);
          return;
        }
        if (decision.mismatched) {
          console.warn(`⚠️ [agent-frame] machineId mismatch normalized: ${message.type} (authenticated=${machineId?.substring(0, 8)}..., payload=${payloadMachineId ? payloadMachineId.substring(0, 8) + '...' : 'empty'})`);
        }
        if (rawPayload && 'machineId' in rawPayload) {
          rawPayload.machineId = decision.machineId;
        }
      }

      switch (message.type) {
        case 'agent:connect':
          // handleAgentConnect が DB の machine.id を返す（token 無効時は null）
          // payload.machineId は Agent config 由来で空文字の場合があるため使わない
          // req.ip は組織 IP アクセス制限（#285）のチェックに使用
          authPromise = handleAgentConnect(ws, message.payload, req.ip);
          machineId = await authPromise ?? machineId;
          break;

        case 'agent:disconnect':
          await handleAgentDisconnect(message.payload.machineId, ws);
          break;

        case 'agent:projects':
          await handleProjectsUpdate(message.payload.machineId, message.payload.projects);
          break;

        case 'agent:ai:output':
          await handleAiOutput(message.payload);
          break;

        case 'agent:ai:status':
          await handleAiStatus(message.payload);
          break;

        case 'agent:storage:saved':
          await handleStorageSaved(message.payload);
          break;

        case 'agent:ping':
          await handleAgentPing(ws, message.payload);
          break;

        case 'agent:session:restore':
          await handleSessionRestore(ws, message.payload);
          break;

        case 'agent:history:dates':
          await handleHistoryDates(message.payload);
          break;

        case 'agent:history:export':
          await handleHistoryExport(message.payload);
          break;

        case 'agent:ai:list':
          await handleAgentAiList(message.payload);
          break;

        case 'agent:ai:switched':
          await handleAgentAiSwitched(message.payload);
          break;

        case 'agent:session:aiTool':
          await handleSessionAiTool(message.payload);
          break;

        case 'agent:ai:cancelled':
          await handleAiCancelled(message.payload);
          break;

        case 'agent:config:ack':
          // Agent が設定更新を受信・適用完了 → pending から削除
          handleConfigAck(message.payload.machineId);
          break;

        case 'agent:version:info':
          handleVersionInfo(message.payload);
          break;

        case 'agent:update:status':
          await handleUpdateStatus(message.payload);
          break;

        case 'agent:capability:sync':
          // サイクルP1: Capability 配布結果の受信（provider/kind 固有知識は持たず payload をそのまま保存）
          await handleCapabilitySync(message.payload);
          break;

        case 'agent:project:file:content':
          handleProjectFileContent(message.payload);
          break;

        case 'agent:tool:approval:request':
          await handleToolApprovalRequest(message.payload);
          break;

        case 'agent:tool:approval:auto':
          await handleToolApprovalAuto(message.payload);
          break;

        case 'agent:plan:content':
          handlePlanContent(message.payload);
          break;
        case 'agent:scaffold:created':
          handleScaffoldCreated(message.payload);
          break;
        case 'agent:screen:analyze':
          handleScreenAnalyze(ws, message.payload);
          break;
        case 'agent:response:summarize':
          handleResponseSummarize(ws, message.payload);
          break;
        case 'agent:claude:auth:status':
          await handleClaudeAuthStatus(message.payload);
          break;
        case 'agent:claude:login:url':
          handleClaudeLoginUrl(message.payload);
          break;
        case 'agent:claude:login:result':
          await handleClaudeLoginResult(message.payload);
          break;
        case 'agent:raw:result':
          // raw-completion（ゲーム席用の素の completion API）: 専用 Map で待機している
          // requestId の Promise を解決するのみ（`handleAiOutput` は一切変更しない）
          handleRawResult(message.payload);
          break;
        case 'agent:task:ack':
          await handleTaskAck(message.payload);
          break;
        case 'agent:task:result':
          await handleTaskResult(message.payload);
          break;
        case 'agent:handover:applied': {
          // スレッド引継ぎ（`n`）: doc/handover/ への書き込み結果
          const pending = pendingHandoverApplies.get(message.payload.requestId);
          if (pending) {
            clearTimeout(pending.timeout);
            pendingHandoverApplies.delete(message.payload.requestId);
            pending.resolve(message.payload);
          }
          break;
        }
        case 'agent:repo:auth:request':
          // 読取PATのサーバー配布サイクル: WS upgrade 時の req から転送路（HTTPS/WSS）を判定する
          // （`agent-repo-auth-api.ts` の `isSecureRequest` と同じ考え方。`trustProxy: true` のため
          // `req.protocol` は Caddy/IIS の X-Forwarded-Proto を反映する）
          handleRepoAuthRequest(machineId, message.payload, req.protocol === 'https' || ['localhost', '127.0.0.1', '::1'].includes(req.hostname || ''));
          break;
      }
    } catch (err) {
      console.error('Error processing agent message:', err);
    }
  });

  ws.on('close', async () => {
    if (machineId) {
      await handleAgentDisconnect(machineId, ws);
      console.log(`🔌 Agent disconnected: ${machineId}`);
    }
  });

  ws.on('error', (err) => {
    console.error('Agent WebSocket error:', err);
  });
}

// -----------------------------------------------------------------------------
// Handlers
// -----------------------------------------------------------------------------

/**
 * Agent から送られてきたプロジェクト一覧を DB に反映する（#307 の upsert 方式 + #322 の照合スイープ）。
 * `handleAgentConnect`（接続時）と `handleProjectsUpdate`（再スキャン時）の両方から呼ばれる単一情報源。
 *
 * - upsert: 既存プロジェクトの defaultAi は Agent 側の値で上書きしない（#307、ユーザーが `a` で選択した値を保持）。
 *   path のみ Agent 側の値を反映。再出現時は deletedAt を null に戻す（自動復活）。
 * - 照合スイープ: Agent が送ってこなくなった名前（Linux の所有者フィルタ #322 で除外された、
 *   またはディレクトリ自体が消えた等）を deletedAt でソフトデリートする。物理削除はしない
 *   （Session/BuildLog 等が FK でぶら下がっており会話履歴が失われるため）。
 *   projects が空配列の場合はスイープしない（projects.yaml 破損等で全プロジェクトが
 *   一斉に非表示化される事故を防ぐガード）。
 */
async function reconcileProjects(machineId: string, projects: Project[]): Promise<void> {
  for (const project of projects) {
    try {
      await prisma.project.upsert({
        where: {
          machineId_name: { machineId, name: project.name }
        },
        update: { path: project.path, deletedAt: null },
        create: {
          machineId,
          name: project.name,
          path: project.path,
          defaultAi: project.defaultAi
        }
      });
    } catch (err) {
      console.error(`⚠️ Failed to upsert project ${project.name} for ${machineId}:`, err);
    }
  }

  if (projects.length === 0) {
    return; // 空配列スイープ防止ガード（#322）
  }

  try {
    const names = projects.map(p => p.name);
    const { count } = await prisma.project.updateMany({
      where: { machineId, name: { notIn: names }, deletedAt: null },
      data: { deletedAt: new Date() },
    });
    if (count > 0) {
      console.log(`🧹 Soft-deleted ${count} stale project(s) for machine ${machineId} (not in latest Agent list)`);
    }
  } catch (err) {
    console.error(`⚠️ Failed to sweep stale projects for ${machineId}:`, err);
  }
}

async function handleAgentConnect(
  ws: WebSocket,
  payload: { machineId: string; machineName: string; token: string; projects: Project[]; availableAiTools: AiTool[]; managementInfo?: any; projectsDirs?: string[]; protocolVersion?: number; capabilities?: AgentCapability[]; runningTaskRunIds?: string[] },
  clientIp?: string
): Promise<string | null> {
  const { machineId, machineName, token, projects, availableAiTools, managementInfo, projectsDirs: localDirs } = payload;

  // Verify token（ソフトデリート済みの Machine は接続拒否）
  const machine = await prisma.machine.findFirst({
    where: { token, deletedAt: null }
  });

  if (!machine) {
    sendToAgent(ws, {
      type: 'server:connect:ack',
      payload: { success: false, error: 'Invalid token' }
    });
    ws.close();
    return null;
  }

  // 組織 IP アクセス制限（#285）: 許可レンジ外のマシンからの接続は拒否
  // Agent は社内マシン前提のため、組織で IP 制限が有効なら許可レンジ内からのみ接続を許す
  const ipCheck = await checkIpAllowed(machine.userId, clientIp ?? '');
  if (!ipCheck.allowed) {
    console.log(`🔒 Agent ${machine.name} rejected by IP restriction (ip=${clientIp})`);
    sendToAgent(ws, {
      type: 'server:connect:ack',
      payload: { success: false, error: ipCheck.reason ?? 'IP not allowed' }
    });
    ws.close();
    return null;
  }

  // プロトコルバージョンチェック（旧 Agent は protocolVersion 未送信 = 0 として扱う）
  // ソフトリジェクション: 接続は許可するが会話を制限（u コマンドで更新可能にするため）
  const agentVersion = payload.protocolVersion ?? 0;
  const isOutdated = agentVersion < MIN_PROTOCOL_VERSION;
  if (isOutdated) {
    console.log(`⚠️ Agent ${machine.name} outdated: protocol v${agentVersion} < v${MIN_PROTOCOL_VERSION} (connection allowed, conversations blocked)`);
    outdatedAgents.add(machine.id);
  } else {
    // 更新後の再接続でクリア
    outdatedAgents.delete(machine.id);
  }

  // スレッド管理 cycle2: capability 申告を記録（未送信の旧 Agent は「capability ゼロ」扱い）
  agentCapabilities.set(machine.id, new Set(payload.capabilities ?? []));

  // raw-completion Phase 2: 接続時に申告された availableAiTools を保持（Codex インストール有無の判定用）
  agentAvailableAiTools.set(machine.id, availableAiTools ?? []);

  // 切断猶予タイマーをキャンセル（短時間の再接続ではオフライン通知を抑制）
  const pendingDisconnectTimer = disconnectTimers.get(machine.id);
  if (pendingDisconnectTimer) {
    clearTimeout(pendingDisconnectTimer);
    disconnectTimers.delete(machine.id);
    console.log(`🔌 Cancelled disconnect timer for ${machine.id} (reconnected)`);
  }

  // 旧接続を即座に差し替え（以降の await 中に oldWs close が発火しても race safe）
  // connectedAgents に新 ws を先に登録することで、handleAgentDisconnect のレースチェック
  // （currentWs !== disconnectedWs）が正しく機能し、disconnect をスキップする
  const existingWs = connectedAgents.get(machine.id);
  if (existingWs && existingWs !== ws) {
    console.log(`🔌 Closing stale WebSocket for ${machine.id} before new connection`);
    try { existingWs.terminate(); } catch {}
  }
  connectedAgents.set(machine.id, ws);

  // 2026-10-24: 実行中ターン台帳の掃除漏れ対策。handleAgentDisconnect 側の clearMachine() は
  // 「旧 close が新 connect より後に発火する」順序だと stale 判定で早期 return し、台帳の残骸が
  // TTL 6 時間残ってしまう（再接続直後に busy と誤判定され続ける）。接続登録直後のここは
  // 「旧 close → 新 connect」「新 connect → 旧 close（stale 早期 return）」のどちらの順序でも
  // 必ず通る唯一の点のため、ここでも掃除する（disconnect 側の既存呼び出しとの二重実行は無害）。
  if (isUpdateBusyGuardEnabled(process.env.DEVRELAY_UPDATE_BUSY_GUARD)) {
    const clearedCount = inFlightTurns.clearMachine(machine.id);
    if (clearedCount > 0) {
      console.log(`🧹 Cleared ${clearedCount} stale in-flight turn(s) for ${machine.id} on reconnect`);
    }
  }

  // Agent から送信された machineName で DB の名前を自動更新する条件:
  // 1. 仮名（agent-N）→ 正式名への更新（初回接続時）
  // 2. 旧形式（hostname のみ）→ 新形式（hostname/username）への自動マイグレーション
  //    例: DB "DESKTOP-Q43QT7L" + Agent "DESKTOP-Q43QT7L/fwjg2" → 更新
  //    ユーザーが手動で別名に設定した場合は上書きしない（hostname が一致しないため）
  let updatedName = machine.name;
  const trimmedName = machineName?.trim();
  if (trimmedName && trimmedName.length > 0 && trimmedName !== machine.name) {
    const isProvisional = machine.name.startsWith('agent-');
    // 旧形式判定: Agent が hostname/username で送信し、DB の名前が hostname 部分と一致
    const isOldFormat = trimmedName.includes('/') && machine.name === trimmedName.split('/')[0];

    if (isProvisional || isOldFormat) {
      // 同じユーザーに同名の Agent が既にないか確認（重複防止）
      const duplicate = await prisma.machine.findFirst({
        where: { userId: machine.userId, name: trimmedName, id: { not: machine.id }, deletedAt: null },
      });
      if (!duplicate) {
        updatedName = trimmedName;
      } else if (duplicate.status === 'offline') {
        // 重複マシンが offline の場合、旧マシン名をリネームして新マシンに名前を譲る
        const oldName = `${duplicate.name} (old)`;
        await prisma.machine.update({
          where: { id: duplicate.id },
          data: { name: oldName },
        });
        console.log(`📝 Renamed offline duplicate: ${duplicate.name} → ${oldName} (id: ${duplicate.id})`);
        updatedName = trimmedName;
      }
    }
  }

  // マシン状態を更新（仮名の場合は名前も更新、管理コマンド情報も保存）
  await prisma.machine.update({
    where: { id: machine.id },
    data: {
      status: 'online',
      lastSeenAt: new Date(),
      name: updatedName,
      ...(managementInfo ? { managementInfo } : {}),
    }
  });

  // Update projects（upsert + 照合スイープ。#307/#322、reconcileProjects() に集約）
  await reconcileProjects(machine.id, projects);

  // 同じホスト名を持つ兄弟マシンから displayName を自動計算
  // 例: 兄弟マシン "x220/user1" に displayName "vps-prod/user1" がある場合、
  // 新しいマシン "x220/user2" には "vps-prod/user2" を自動設定
  let autoDisplayName = machine.displayName;
  if (!autoDisplayName && updatedName.includes('/')) {
    const hostname = updatedName.split('/')[0];
    const username = updatedName.split('/').slice(1).join('/');

    // 同じユーザーの同じホスト名の兄弟マシンで displayName が設定されているものを検索
    const sibling = await prisma.machine.findFirst({
      where: {
        userId: machine.userId,
        name: { startsWith: `${hostname}/` },
        displayName: { not: null },
        id: { not: machine.id },
        deletedAt: null,
      },
      select: { displayName: true },
    });

    if (sibling?.displayName) {
      // 兄弟の displayName からエイリアス部分を抽出して新しい displayName を構築
      const siblingAlias = sibling.displayName.split('/')[0];
      autoDisplayName = `${siblingAlias}/${username}`;

      // DB に保存
      await prisma.machine.update({
        where: { id: machine.id },
        data: { displayName: autoDisplayName },
      });
    }
  }

  // connectedAgents への登録は関数冒頭（トークン検証直後）で完了済み
  if (localDirs && localDirs.length > 0) {
    agentLocalProjectsDirs.set(machine.id, localDirs);
  }
  machineCache.set(machine.id, {
    id: machine.id,
    name: updatedName,
    displayName: autoDisplayName,
    status: 'online',
    lastSeen: new Date(),
    projects
  });

  // Server 管理のプロジェクト検索パスを取得（null ならローカル設定にフォールバック）
  const serverProjectsDirs = machine.projectsDirs as string[] | null;

  // Agent の OS に応じた allowedTools を UserSettings から取得
  const agentOs = (managementInfo as ManagementInfo | null)?.os;
  const allowedToolsKey = agentOs === 'win32' ? SettingKeys.ALLOWED_TOOLS_WINDOWS : SettingKeys.ALLOWED_TOOLS_LINUX;
  const allowedToolsRaw = await getUserSetting(machine.userId, allowedToolsKey);
  const allowedTools = allowedToolsRaw ? JSON.parse(allowedToolsRaw) as string[] : null;

  // 再接続時に connect:ack で最新の DB 値を配信するため、pending リトライは不要
  pendingConfigUpdates.delete(machine.id);

  sendToAgent(ws, {
    type: 'server:connect:ack',
    payload: {
      success: true,
      machineId: machine.id,
      projectsDirs: serverProjectsDirs,
      allowedTools,
      skipPermissions: machine.skipPermissions || undefined,
      disableAsk: machine.disableAsk || undefined,
      // サイクルP1: Capability 配布設定（'capability-sync' 未申告の旧 Agent もフィールドごと無視するだけで安全）
      capabilityConfig: (machine as any).capabilityConfig as CapabilityConfig | null,
      ...(isOutdated && {
        updateRequired: true,
        minProtocolVersion: MIN_PROTOCOL_VERSION,
      }),
    }
  });

  console.log(`✅ Agent connected: ${updatedName} (${machine.id}) skipPermissions=${machine.skipPermissions} disableAsk=${machine.disableAsk}`);

  // タスク（定期実行）: この接続で Agent が実行していない回を後から整理する
  handleTaskAgentConnected(machine.id, payload.runningTaskRunIds ?? []);

  // Agent再接続時にセッション参加者を復元（切断前のセッションを継続可能にする）
  await restoreSessionParticipantsForMachine(machine.id);

  // Agent 再接続フラグを設定（次回プロンプト時にセッション再開始が必要）
  // Agent 再起動で sessionInfoMap がクリアされるため、server:session:start の再送が必要
  needsSessionRestart.add(machine.id);

  // Agent 更新後の再接続なら、リクエスト元に完了通知を送信
  const updateRequestor = pendingUpdateNotify.get(machine.id);
  if (updateRequestor) {
    pendingUpdateNotify.delete(machine.id);
    const displayName = autoDisplayName || updatedName;
    // #320: リクエスト元の言語で通知（未指定時は DEFAULT_CHAT_LANGUAGE）
    const notifyLang = updateRequestor.language ?? DEFAULT_CHAT_LANGUAGE;
    sendMessage(updateRequestor.platform, updateRequestor.chatId,
      tChat(notifyLang, 'update.completed', { machine: displayName }), undefined, updateRequestor.projectId);
  }

  // #296: 接続時の自動更新チェック（遅延実行）。循環 import を避けるため動的 import で読み込む
  void import('./auto-updater.js')
    .then(({ scheduleAutoUpdateOnConnect }) => scheduleAutoUpdateOnConnect(machine.id))
    .catch(err => console.error('❌ auto-update schedule failed:', (err as Error).message));

  return machine.id;
}

/**
 * Agent 切断時の処理
 * pm2 restart 時などに旧接続の close イベントが新接続の後に遅延発火する場合があるため、
 * 切断された WebSocket が現在の接続と同一かを確認し、異なればスキップする（Race Condition 防止）
 *
 * @param machineId 切断された Agent のマシンID
 * @param disconnectedWs 切断された WebSocket インスタンス（close イベントから渡される）
 */
async function handleAgentDisconnect(machineId: string, disconnectedWs?: WebSocket) {
  // 既に新しい接続に差し替わっている場合は、古い接続の切断として扱いスキップ
  const currentWs = connectedAgents.get(machineId);
  if (disconnectedWs && currentWs && currentWs !== disconnectedWs) {
    console.log(`🔌 Stale connection closed for ${machineId} (new connection already active), skipping disconnect`);
    return;
  }

  connectedAgents.delete(machineId);
  machineCache.delete(machineId);
  agentLocalProjectsDirs.delete(machineId);
  pendingConfigUpdates.delete(machineId);
  outdatedAgents.delete(machineId);
  agentCapabilities.delete(machineId);
  agentAvailableAiTools.delete(machineId);
  // サイクル3.1: 切断した Agent 宛の実行中ターンは二度と完了報告が来ない（取りこぼし経路の保険。
  // 通常は TTL 6 時間で自然に失効するが、再接続後すぐ busy と誤判定されるのを防ぐため即時クリアする）
  if (isUpdateBusyGuardEnabled(process.env.DEVRELAY_UPDATE_BUSY_GUARD)) {
    inFlightTurns.clearMachine(machineId);
  }

  try {
    await prisma.machine.update({
      where: { id: machineId },
      data: { status: 'offline' }
    });
  } catch (err) {
    // Machine may not exist in DB (e.g., already deleted)
    console.log(`⚠️ Could not update machine status for ${machineId}:`, err);
  }

  // セッションクリア + 通知を猶予期間後に遅延実行
  // 短時間の切断（Caddy reload 等）で Agent が再接続した場合はキャンセルされる
  const existingTimer = disconnectTimers.get(machineId);
  if (existingTimer) clearTimeout(existingTimer);

  const timer = setTimeout(async () => {
    disconnectTimers.delete(machineId);
    // 再接続済みならスキップ
    if (connectedAgents.has(machineId)) {
      console.log(`🔌 Machine ${machineId} reconnected within grace period, skipping offline notification`);
      return;
    }
    await handleTaskAgentDisconnected(machineId);
    await clearSessionsForMachine(machineId);
  }, DISCONNECT_GRACE_PERIOD);

  disconnectTimers.set(machineId, timer);
}

async function handleProjectsUpdate(machineId: string, projects: Project[]) {
  const cached = machineCache.get(machineId);
  if (cached) {
    cached.projects = projects;
  }

  // Update DB（upsert + 照合スイープ。#307/#322、reconcileProjects() に集約）
  await reconcileProjects(machineId, projects);
}

/**
 * MCP 承認待ちプランサイクル（2026-12-21）: 承認待ちプランの記録を消す。
 * 次の発言送信（sendPromptToAgent）・exec 開始（execConversation）の入口で呼ぶ。
 * 入口（WebUI/Discord/MCP）に関係なく効くため、`e` 実行後の MCP 承認（二重承認）が notPending で弾かれる。
 * キルスイッチ OFF・失敗時は何もしない（fail-open。送信自体は妨げない）。
 */
async function clearPendingPlan(sessionId: string): Promise<void> {
  if (!isPendingPlansEnabled(process.env.DEVRELAY_MCP_PENDING_PLANS)) return;
  try {
    await prisma.session.updateMany({
      where: { id: sessionId, pendingPlanMessageId: { not: null } },
      data: { pendingPlanMessageId: null, pendingPlanAt: null },
    });
  } catch (err) {
    console.error('❌ Could not clear pendingPlanMessageId:', (err as Error).message);
  }
}

async function handleAiOutput(payload: { machineId: string; sessionId: string; output: string; isComplete: boolean; files?: FileAttachment[]; usageData?: any; isExec?: boolean; execPrompt?: string; aiSessionId?: string; aiTool?: string; turnId?: string; stopReason?: string }) {
  const { sessionId, output, isComplete, files, usageData, isExec, execPrompt, aiSessionId, aiTool, turnId, stopReason } = payload;

  console.log(`📥 AI Output received: isComplete=${isComplete}, length=${output.length}${isExec ? ' [EXEC]' : ''}`);

  if (isComplete) {
    // サイクル3.1: 実行中ターン台帳から解除（最終出力。経路を問わずここが「ターン完了」の主経路）
    if (isUpdateBusyGuardEnabled(process.env.DEVRELAY_UPDATE_BUSY_GUARD)) {
      inFlightTurns.end(payload.machineId, sessionId);
    }
    // core#336: plan ターンの完了報告であれば、起動元ターンに対応付けた場合のみ
    // planAiSessionId/planAiTool を保存する。turnId が Session.planTurnId と一致しない
    // （exec/retry の完了報告や、対話経路など turnId 自体を送っていない場合）は何もしない。
    // where 句に planTurnId を含めることで、遅延した完了報告による誤上書きを構造的に防ぐ。
    if (shouldRecordPlanAiSession({ isComplete, turnId, aiSessionId })) {
      try {
        const updated = await prisma.session.updateMany({
          where: buildPlanAiSessionWhere(sessionId, turnId!),
          data: { planAiSessionId: aiSessionId, planAiTool: aiTool },
        });
        if (updated.count > 0) {
          console.log(`📌 planAiSessionId saved: session=${sessionId}, turnId=${turnId}, aiSessionId=${aiSessionId!.substring(0, 8)}..., aiTool=${aiTool}`);
        }
      } catch (err) {
        console.error(`❌ Could not save planAiSessionId:`, (err as Error).message);
      }
    }
    // クロスプロジェクトクエリの待機中なら resolve（DB 保存は通常フローで行う）
    const pendingQuery = pendingCrossQueries.get(sessionId);
    if (pendingQuery) {
      pendingCrossQueries.delete(sessionId);
      clearTimeout(pendingQuery.timeout);
      pendingQuery.resolve({ output, files });
      console.log(`🔗 Cross-project query completed for session ${sessionId}`);
      // early return せず、通常のメッセージ保存フローに進む
    }

    // #377: stopReason を正規化し、途中終了時のみローカライズ済みマークを用意する。
    // マークは output 自体には混ぜず、DB 保存内容と完了通知の先頭にのみ付与する
    // （extractBuildSummary() には生の output を渡すため要約の 200 文字予算を圧迫しない）。
    const sr = normalizeStopReason(stopReason);
    const truncated = isStopReasonTruncated(sr);
    const lang = await resolveSessionLanguage(sessionId);
    const mark = truncated ? tChat(lang, 'buildStatus.truncatedMark', { stopReason: sr }) : '';

    // スレッド状態バッジ（プラン作成済み/実行済み/回答済み）: 保存前にプラン印の行を取り除く
    // （画面に生の HTML コメント行がそのまま出ないようにする。exec ターンには印を前置していない
    // ため通常は no-op）。印の有無の判定は取り除く前の raw `output` に対して行う。
    const stateBadgeEnabled = isThreadStateBadgeEnabled(process.env.DEVRELAY_THREAD_STATE_BADGE);
    const planMarkerPresent = stateBadgeEnabled && !isExec && hasPlanMarkerLine(output);
    const outputForSave = stateBadgeEnabled ? stripPlanMarkerLine(output) : output;

    // Save final output to DB（usageData がある場合は JSON として保存、出力ファイルも同時保存）
    // contextInfo（📊 Rate Limit 等）を含めて保存（WS 配信内容と DB 内容を一致させる）
    const contextPrefix = getSessionContextInfo(sessionId);
    const contentWithContext = contextPrefix + mark + outputForSave;
    const aiMessage = await prisma.message.create({
      data: {
        sessionId,
        role: 'ai',
        content: contentWithContext,
        platform: 'system',
        usageData: usageData ?? undefined,
        // 2026-11-22: filename（サブフォルダ再帰収集により `/` 区切りの相対パスを持つ）を
        // sanitizeOutputRelPath() で正規化する。agent:ai:output はこれまで filename を
        // 一切検証せず保存していたため、改変・バグのある Agent が `..` を送った場合に
        // 下流（dev-report の ZIP 展開等）で脱出が成立し得た境界を閉じる。
        files: files && files.length > 0 ? {
          create: files.map(f => ({
            filename: sanitizeOutputRelPath(f.filename),
            mimeType: f.mimeType,
            size: f.size,
            content: Buffer.from(f.content, 'base64'),
            direction: 'output',
          })),
        } : undefined,
      }
    });

    // スレッド状態バッジ（プラン作成済み/実行済み/回答済み）: サーバー自身が検知した事実のみを
    // 記録する。`execCompletedAt`/`planReadyAt`=null のときだけ更新する atomic claim
    // （`shouldRecordPlanAiSession` と同じ「最初に到達した時刻」規約。既に `executed` なら
    // `planReadyAt` を立てても表示状態は変わらないため、書き込みを省くついでに判定も先に行う）。
    if (stateBadgeEnabled) {
      if (isExec) {
        try {
          const updated = await prisma.session.updateMany({
            where: { id: sessionId, execCompletedAt: null },
            data: { execCompletedAt: new Date() },
          });
          if (updated.count > 0) console.log(`🟢 execCompletedAt recorded: session=${sessionId}`);
        } catch (err) {
          console.error('❌ Could not save execCompletedAt:', (err as Error).message);
        }
      } else if (planMarkerPresent) {
        try {
          const updated = await prisma.session.updateMany({
            where: { id: sessionId, execCompletedAt: null, planReadyAt: null },
            data: { planReadyAt: new Date() },
          });
          if (updated.count > 0) console.log(`🟡 planReadyAt recorded: session=${sessionId}`);
        } catch (err) {
          console.error('❌ Could not save planReadyAt:', (err as Error).message);
        }
      }
    }

    // MCP 承認待ちプランサイクル（2026-12-21）: プランの印付きで完了した最新ターンの AI Message を
    // 「承認待ち」として記録する（planReadyAt と違い毎回上書き＝最新のプランが承認待ち）。
    // 質問ターン（kind='question'）・一時セッション・実行ターンは対象外。
    // 消すのは次の発言送信・exec 開始（clearPendingPlan）、および approve_plan / reject_plan。
    if (shouldRecordPendingPlan({
      enabled: isPendingPlansEnabled(process.env.DEVRELAY_MCP_PENDING_PLANS),
      isComplete,
      isExec: !!isExec,
      planMarkerPresent,
      sessionId,
    })) {
      try {
        await prisma.session.updateMany({
          where: { id: sessionId, kind: null, cancelledAt: null },
          data: { pendingPlanMessageId: aiMessage.id, pendingPlanAt: new Date() },
        });
      } catch (err) {
        console.error('❌ Could not save pendingPlanMessageId:', (err as Error).message);
      }
    }

    // 出力ファイルの埋め込みを非同期生成（fire-and-forget）
    if (files && files.length > 0) {
      processMessageFilesEmbedding(aiMessage.id).catch(err =>
        console.error('[Embedding] fire-and-forget error:', err.message));
    }

    // 会話ターンのナレッジ化を非同期生成（fire-and-forget、高辻ナレッジ サイクル1）
    if (isKnowledgeEnabled(process.env.DEVRELAY_KNOWLEDGE)) {
      processTurnKnowledge(aiMessage.id).catch(err =>
        console.error('[Knowledge] fire-and-forget error:', err.message));
    }

    // スレッドタイトル自動命名（0033）: AI 応答 1・3・8 回目に autoTitle を付け直す（fire-and-forget）。
    // クロスプロジェクトクエリ（一時セッション）は対象外。キルスイッチ等の判定は関数内。
    if (!pendingQuery) {
      maybeGenerateThreadAutoTitle(sessionId).catch(err =>
        console.error('[AutoTitle] fire-and-forget error:', err.message));
    }

    if (usageData) {
      // 使用モデル誤判定根治サイクル（2026-12-03）: 本体モデルを先頭に、
      // modelUsage に混ざった他のモデル（タイトル生成の Haiku 等）も括弧書きで出す。
      const mainModel = resolveDisplayModel(usageData);
      const otherModels = usageData.modelUsage
        ? Object.keys(usageData.modelUsage).filter((k) => k !== mainModel)
        : [];
      const models = mainModel
        ? mainModel + (otherModels.length > 0 ? ` (+${otherModels.join(', ')})` : '')
        : 'unknown';
      console.log(`💾 Usage data saved: duration=${usageData.durationMs}ms, models=${models}`);
    }

    // BuildLog: exec 実行完了時にビルドログを自動作成
    // フォールバックサマリー（先頭200文字）で即座に作成し、
    // 非同期で AI 要約を生成して DB を上書きする（fire-and-forget）
    // #377: 出力が空でも打ち切り（stopReason !== 'success'）なら BuildLog を作成する
    // （途中終了の記録を欠落させないため。output.trim() だけのゲートだと空出力の打ち切りが素通りしていた）
    if (isExec && (output.trim() || truncated)) {
      try {
        const session = await prisma.session.findUnique({
          where: { id: sessionId },
          include: { project: true },
        });

        if (session) {
          // フォールバックサマリーで即座に BuildLog 作成（ユーザー応答を遅延させない）
          const fallbackSummary = extractBuildSummary(output);
          const buildNumber = await createBuildLog({
            projectName: session.project.name,
            projectId: session.projectId,
            machineId: session.machineId,
            sessionId,
            userId: session.userId,
            summary: fallbackSummary,
            prompt: execPrompt,
            stopReason: sr,
          });
          console.log(`📋 BuildLog #${buildNumber} created for ${session.project.name}`);

          // AI 要約を非同期で生成し、完了後に DB を更新（fire-and-forget）
          updateBuildLogSummaryAsync(
            session.project.name,
            buildNumber,
            session.userId,
            output,
            execPrompt,
          );
        }
      } catch (err) {
        console.error('❌ Failed to create BuildLog:', (err as Error).message);
      }
    }

    // Log files if present
    if (files && files.length > 0) {
      console.log(`📎 Received ${files.length} file(s) from agent for session ${sessionId}`);
    }

    // Finalize progress with final message（DB メッセージ ID を付与して WS 配信）
    // #377: マークは DB 保存内容（contentWithContext）と同様にここでも先頭に付与する
    // （mark + contextPrefix... にすると DB と Discord/Web で並び順が食い違うため、常に mark を output 側に付ける）
    // スレッド状態バッジ: ライブ配信にも DB と同じ outputForSave（プラン印除去済み）を使う
    // （DB 保存内容と配信内容を一致させる既存方針。印が生のまま画面に出る事故を防ぐ）。
    await finalizeProgress(sessionId, mark + outputForSave, files, aiMessage.id);
    endReviewRun(sessionId);
  } else {
    // Append partial output to progress buffer
    appendSessionOutput(sessionId, output);
  }
}

/**
 * AI 応答テキストからビルドサマリーを抽出する（AI 要約が使えない場合のフォールバック）
 * 進捗マーカー行・Markdown 装飾を除去し、末尾 maxLength 文字を取得する。
 *
 * 2026-09-09 調査サイクル: 従来は先頭 maxLength 文字を切り出していたため、
 * AI 要約プロバイダー未設定のユーザー（フォールバックのみに依存）にとっては
 * 「探索の書き出し（🔧 …を使用中... の羅列等）」だけが summary になり、
 * 実際に知りたい完了報告（末尾にあることが多い）が見えていなかった。
 * 末尾切り出しに変更することで、この構造的欠陥を解消する（意図的な挙動変更）。
 */
function extractBuildSummary(output: string, maxLength: number = 200): string {
  let text = output;

  // 進捗マーカー行を除去（🔧 …を使用中... / 🔧 Using …...）
  text = stripProgressMarkers(text);

  // contextInfo 行を除去（📊, 📝 で始まる行）
  text = text.replace(/^[📊📝].+\n?/gm, '');

  // Markdown 見出しを除去（# ## ### など）
  text = text.replace(/^#{1,6}\s+/gm, '');

  // コードブロックを除去
  text = text.replace(/```[\s\S]*?```/g, '[code]');

  // Markdown の太字・斜体を除去
  text = text.replace(/\*\*([^*]+)\*\*/g, '$1');
  text = text.replace(/\*([^*]+)\*/g, '$1');

  // 連続する空白行を1行に圧縮
  text = text.replace(/\n{3,}/g, '\n\n');

  // 前後の空白行を除去
  text = text.trim();

  // 末尾 maxLength 文字を行境界で安全に切り出す（完了報告が末尾にあるため）
  const result = truncateOnLineBoundary(text, maxLength, 'tail');
  return result.truncated ? `...${result.content}` : result.content;
}

/**
 * BuildLog の summary を AI 要約で非同期更新する（fire-and-forget）
 *
 * API 呼び出しに失敗しても、既にフォールバックサマリーが保存されているため
 * ユーザーへの影響はない。エラーはログ出力のみ。
 */
async function updateBuildLogSummaryAsync(
  projectName: string,
  buildNumber: number,
  userId: string,
  output: string,
  execPrompt?: string,
): Promise<void> {
  try {
    const aiSummary = await summarizeBuildOutput(userId, output, execPrompt);
    if (aiSummary) {
      await prisma.buildLog.update({
        where: {
          projectName_buildNumber: { projectName, buildNumber },
        },
        data: { summary: aiSummary },
      });
      console.log(`📋 BuildLog #${buildNumber} summary updated with AI: ${aiSummary}`);
    }
  } catch (err) {
    // fire-and-forget: エラーをログに出すだけ（フォールバックサマリーが残る）
    console.error(`⚠️ Failed to update BuildLog #${buildNumber} summary:`, (err as Error).message);
  }
}

/**
 * BuildLog レコードを作成する
 * projectName ごとの連番 buildNumber をトランザクション内で採番
 * @@unique 制約違反（レースコンディション）時は最大3回リトライ
 */
async function createBuildLog(params: {
  projectName: string;
  projectId: string;
  machineId: string;
  sessionId: string;
  userId: string;
  summary: string;
  prompt?: string;
  stopReason?: string;
}): Promise<number> {
  const MAX_RETRIES = 3;

  for (let attempt = 0; attempt < MAX_RETRIES; attempt++) {
    try {
      const result = await prisma.$transaction(async (tx) => {
        // 同一 projectName の最大 buildNumber を取得
        const latest = await tx.buildLog.findFirst({
          where: { projectName: params.projectName },
          orderBy: { buildNumber: 'desc' },
          select: { buildNumber: true },
        });

        const nextBuildNumber = (latest?.buildNumber ?? 0) + 1;

        const log = await tx.buildLog.create({
          data: {
            buildNumber: nextBuildNumber,
            projectName: params.projectName,
            projectId: params.projectId,
            machineId: params.machineId,
            sessionId: params.sessionId,
            userId: params.userId,
            summary: params.summary,
            prompt: params.prompt,
            stopReason: params.stopReason,
          },
        });

        return log.buildNumber;
      });

      return result;
    } catch (err: any) {
      // @@unique 制約違反 = 同時挿入のレースコンディション → リトライ
      if (err.code === 'P2002' && attempt < MAX_RETRIES - 1) {
        console.log(`⚠️ BuildLog race condition, retrying (attempt ${attempt + 1})...`);
        continue;
      }
      throw err;
    }
  }

  throw new Error('Failed to create BuildLog after retries');
}

async function handleAiStatus(payload: { machineId: string; sessionId: string; status: string; error?: string; agreementStatus?: string | boolean }) {
  // #319: sessionId しか持たないため resolveSessionLanguage() で単一情報源から言語解決
  const lang = await resolveSessionLanguage(payload.sessionId);

  // Build status message
  let statusMessage = payload.error
    ? tChat(lang, 'aiStatus.error', { error: payload.error })
    : tChat(lang, 'aiStatus.running', { status: payload.status });

  // Add agreement status if provided
  if (payload.agreementStatus !== undefined && payload.status === 'running') {
    // 新しい詳細ステータス（'latest', 'outdated', 'none'）または後方互換の boolean
    const status = payload.agreementStatus;
    if (status === 'latest') {
      statusMessage += '\n' + tChat(lang, 'agreement.upToDate');
    } else if (status === 'outdated') {
      statusMessage += '\n' + tChat(lang, 'agreement.outdated');
    } else if (status === 'none' || status === false) {
      statusMessage += '\n' + tChat(lang, 'agreement.none');
    } else if (status === true) {
      // 後方互換: true の場合は対応済みとみなす
      statusMessage += '\n' + tChat(lang, 'agreement.upToDate');
    }
  }

  await broadcastToSession(payload.sessionId, statusMessage, false);
}

async function handleStorageSaved(payload: { machineId: string; sessionId: string; projectPath: string; contentLength: number }) {
  const { sessionId, contentLength } = payload;
  const lang = await resolveSessionLanguage(sessionId);
  const message = tChat(lang, 'storage.saved', { n: contentLength });
  await broadcastToSession(sessionId, message, false);
}

async function handleAgentPing(ws: WebSocket, payload: { machineId: string; timestamp: string }) {
  const { machineId, timestamp } = payload;

  // メモリ内の lastSeenMap のみ更新（DB 更新は heartbeat monitor でバッチ処理）
  const now = new Date();
  lastSeenMap.set(machineId, now);

  // キャッシュも更新
  const cached = machineCache.get(machineId);
  if (cached) {
    cached.lastSeen = now;
  }

  // 未配信の設定更新があればリトライ（ping を受信した ws に直接送信）
  const pending = pendingConfigUpdates.get(machineId);
  if (pending) {
    pending.retries++;
    if (pending.retries > MAX_CONFIG_RETRIES) {
      // リトライ上限到達（旧バージョン Agent は ack を返さないため）
      console.log(`⚠️ Config update retry limit reached for ${machineId}, giving up`);
      pendingConfigUpdates.delete(machineId);
    } else {
      console.log(`🔄 Retrying config update for ${machineId} (${pending.retries}/${MAX_CONFIG_RETRIES})`);
      sendToAgent(ws, {
        type: 'server:config:update',
        payload: pending.config,
      });
    }
  }

  // pong 返信
  sendToAgent(ws, {
    type: 'server:pong',
    payload: { timestamp: new Date().toISOString() }
  });
}

async function handleHistoryDates(payload: { machineId: string; projectPath: string; requestId: string; dates: string[] }) {
  const { requestId, dates } = payload;
  const pending = pendingHistoryDatesRequests.get(requestId);

  if (pending) {
    clearTimeout(pending.timeout);
    pendingHistoryDatesRequests.delete(requestId);
    pending.resolve(dates);
    console.log(`📅 History dates received: ${dates.length} dates for request ${requestId}`);
  }
}

async function handleHistoryExport(payload: { machineId: string; projectPath: string; requestId: string; date: string; zipContent: string; error?: string }) {
  const { requestId, zipContent, error } = payload;
  const pending = pendingHistoryExportRequests.get(requestId);

  if (pending) {
    clearTimeout(pending.timeout);
    pendingHistoryExportRequests.delete(requestId);
    if (error) {
      pending.reject(new Error(error));
      console.log(`❌ History export failed for request ${requestId}: ${error}`);
    } else {
      pending.resolve(zipContent);
      console.log(`📦 History export received for request ${requestId}`);
    }
  }
}

/** Agent からのプロジェクトファイル読み取り結果を処理 */
function handleProjectFileContent(payload: { machineId: string; requestId: string; content: string | null; error?: string }) {
  const { requestId, content, error } = payload;
  const pending = pendingFileReadRequests.get(requestId);
  if (pending) {
    clearTimeout(pending.timeout);
    pendingFileReadRequests.delete(requestId);
    if (error) {
      pending.reject(new Error(error));
    } else {
      pending.resolve({ content, error });
    }
  }
}

/** Agent からのプランファイル読み取り結果を処理 */
function handlePlanContent(payload: { machineId: string; requestId: string; filename: string | null; content: string | null; error?: string }) {
  const { requestId, filename, content, error } = payload;
  const pending = pendingPlanRequests.get(requestId);
  if (pending) {
    clearTimeout(pending.timeout);
    pendingPlanRequests.delete(requestId);
    if (error) {
      pending.reject(new Error(error));
    } else {
      pending.resolve({ filename, content });
    }
  }
}

async function handleSessionRestore(ws: WebSocket, payload: { machineId: string; projectPath: string; projectName: string; agreementStatus: string | boolean }) {
  const { machineId, projectPath, projectName, agreementStatus } = payload;

  console.log(`🔄 Session restore request: ${machineId} / ${projectName}`);

  // Find active session for this machine and project
  const session = await prisma.session.findFirst({
    where: {
      machineId,
      status: 'active',
      ...excludeTaskSessions(),
      project: {
        path: projectPath
      }
    },
    include: {
      project: true
    }
  });

  if (session) {
    // Find the chat that was using this session (from ChannelSession)
    const channelSession = await prisma.channelSession.findFirst({
      where: {
        lastProjectId: session.projectId
      }
    });

    if (channelSession) {
      sendToAgent(ws, {
        type: 'server:session:restored',
        payload: {
          sessionId: session.id,
          projectPath,
          chatId: channelSession.chatId,
          platform: channelSession.platform
        }
      });

      console.log(`✅ Session restored: ${session.id} for chat ${channelSession.chatId}`);
    } else {
      console.log(`⚠️ No channel session found for project ${session.projectId}`);
    }
  } else {
    console.log(`⚠️ No active session found for ${machineId} / ${projectPath}`);
  }
}

async function handleAgentAiList(payload: AiListResponsePayload) {
  const { requestId } = payload;
  const pending = pendingAiListRequests.get(requestId);

  if (pending) {
    clearTimeout(pending.timeout);
    pendingAiListRequests.delete(requestId);
    pending.resolve(payload);
    console.log(`🤖 AI list received: ${payload.available.join(', ')} (current: ${payload.currentTool})`);
  }
}

async function handleAgentAiSwitched(payload: AiSwitchedPayload) {
  const { sessionId, aiTool, success, error } = payload;

  // Find pending request by sessionId (we use sessionId as requestId for switch)
  for (const [requestId, pending] of pendingAiSwitchRequests) {
    if (requestId.startsWith(`switch-${sessionId}`)) {
      clearTimeout(pending.timeout);
      pendingAiSwitchRequests.delete(requestId);
      pending.resolve(payload);
      console.log(`🔄 AI switch result: ${aiTool} - ${success ? 'success' : `failed: ${error}`}`);
      return;
    }
  }
}

async function handleSessionAiTool(payload: { machineId: string; sessionId: string; aiTool: AiTool }) {
  const { sessionId, aiTool } = payload;
  console.log(`📋 Session ${sessionId} using AI tool: ${aiTool}`);

  // Update session in DB
  try {
    // 別の AI に差し替わったスレッドのモデル固定は外す
    await prisma.session.updateMany({ where: { id: sessionId, aiTool: { not: aiTool } }, data: { aiModel: null } });
    const session = await prisma.session.update({
      where: { id: sessionId },
      data: { aiTool },
      select: { projectId: true, project: { select: { defaultAi: true } } },
    });
    // 2026-10-02 修正: このメッセージは Agent が要求ツールを未インストールの別ツールへ
    // 無断で差し替えた場合にのみ送られてくる。
    // プロジェクト AI 選択サイクル（2026-12-06）: `decideAiToolSubstitutionWrite()` が既定で false
    // を返すため、Project.defaultAi（= ユーザーの意思であるプロジェクトの席）はもう書き換えない。
    // 実行時の差し替え自体は `pickAvailableAiTool()` が毎回やり直すため、席を動かす必要が無い
    // （キルスイッチ `DEVRELAY_PROJECT_AI=0` で #307 時点の「実態に合わせる」旧挙動に戻せる）。
    if (session.project.defaultAi !== aiTool) {
      const shouldWrite = decideAiToolSubstitutionWrite({
        enabled: isProjectAiEnabled(process.env.DEVRELAY_PROJECT_AI),
      });
      if (shouldWrite) {
        await prisma.project.update({
          where: { id: session.projectId },
          data: { defaultAi: aiTool, aiModel: null },
        }).catch((err) => {
          console.error('⚠️ Could not update project.defaultAi from session aiTool report:', err);
        });
      } else {
        console.log(`ℹ️ Session ${sessionId} substituted AI to ${aiTool} but kept project.defaultAi unchanged (project-ai-rules)`);
      }
    }
  } catch (err) {
    console.error(`⚠️ Could not update session AI tool:`, err);
  }
}

/** Agent から AI プロセスキャンセル完了の通知を受信 */
async function handleAiCancelled(payload: AiCancelledPayload) {
  const { sessionId, cancelled } = payload;
  console.log(`⛔ AI cancel result for session ${sessionId}: cancelled=${cancelled ?? '(unspecified, legacy agent)'}`);
  // サイクル3.1: 実行中ターン台帳から解除。意図的に楽観的（最終 isComplete 出力を待たず解除する）。
  // キャンセル時に isComplete が届かない既知の事故クラスに当たった場合、ユーザーが自分で止めた
  // ターンのせいで更新が TTL（6時間）ぶん止まるほうが明確に悪いため
  if (isUpdateBusyGuardEnabled(process.env.DEVRELAY_UPDATE_BUSY_GUARD)) {
    inFlightTurns.end(payload.machineId, sessionId);
  }
  const lang = await resolveSessionLanguage(sessionId);
  // #355: cancelAiSession() の実際の戻り値を正直に反映する（#325 静かなフォールバック禁止）。
  // `cancelled===false` のときだけ「止められなかった」と明示する。
  // `undefined`（`cancelled` フィールドを送らない旧 Agent）は従来どおり成功扱い＝fail-open。
  if (cancelled === false) {
    await broadcastToSession(sessionId, tChat(lang, 'cancel.failed'), false);
  } else {
    await broadcastToSession(sessionId, tChat(lang, 'cancel.done'), false);
  }
}

// -----------------------------------------------------------------------------
// Public API
// -----------------------------------------------------------------------------

export function getConnectedMachines(userId: string): Machine[] {
  // TODO: Filter by userId
  return Array.from(machineCache.values());
}

/**
 * Agent が再接続してセッション再開始が必要かを判定する
 * Agent 再起動後は sessionInfoMap がクリアされるため、server:session:start の再送が必要
 *
 * @param machineId 確認対象のマシンID
 * @returns 再接続後でセッション再開始が必要なら true
 */
export function isAgentRestarted(machineId: string): boolean {
  return needsSessionRestart.has(machineId);
}

/**
 * Agent 再接続フラグをクリアする（セッション再開始完了後に呼び出す）
 *
 * @param machineId クリア対象のマシンID
 */
export function clearAgentRestarted(machineId: string): void {
  needsSessionRestart.delete(machineId);
}

export function getConnectedAgents(): Map<string, WebSocket> {
  return connectedAgents;
}

export function getMachine(machineId: string): Machine | undefined {
  return machineCache.get(machineId);
}

export function isAgentConnected(machineId: string): boolean {
  return connectedAgents.has(machineId);
}

type ModelPins = Pick<DecideScopedModelInput, 'sessionAiTool' | 'sessionModel' | 'projectAiTool' | 'projectModel'>;

/**
 * このターンで使う固定モデル（スレッド `l!` / プロジェクト `l`）を返す。無ければ null。
 * 組織がそのモデル設定をロックしている人には固定を適用しない（個人設定と同じ扱い）。
 */
async function resolvePinnedModel(userId: string, aiTool: ModelSelectableAiTool, mode: 'plan' | 'exec', pins: ModelPins) {
  const pinned = decideScopedModel({
    enabled: isProjectModelEnabled(process.env.DEVRELAY_PROJECT_MODEL),
    resolvedAiTool: aiTool,
    ...pins,
  });
  if (!pinned) return null;
  if (await isAiSettingLocked(userId, modelSettingKey(aiTool, mode), process.env.DEVRELAY_ORG_PROVIDER_DEFAULTS)) return null;
  return pinned;
}

/**
 * マシンの表示名を取得するヘルパー
 * displayName が設定されていれば displayName、なければ name を返す
 *
 * @param machineId マシンID
 * @returns 表示用のマシン名
 */
export function getMachineDisplayName(machineId: string): string | undefined {
  const cached = machineCache.get(machineId);
  if (cached) {
    return cached.displayName ?? cached.name;
  }
  return undefined;
}

/** @returns 接続が開いていて送信できたら true */
export function sendToAgent(machineIdOrWs: string | WebSocket, message: ServerToAgentMessage): boolean {
  const ws = typeof machineIdOrWs === 'string'
    ? connectedAgents.get(machineIdOrWs)
    : machineIdOrWs;

  if (ws && ws.readyState === ws.OPEN) {
    // #321: server:pong はハートビート応答で高頻度に送信され、pm2 ログの大半（実測 44%）を
    // 占めて障害調査を妨げていたため抑制する（送信自体・性能には影響なし、ログ出力のみ省略）
    if (message.type !== 'server:pong') {
      console.log(`📤 sendToAgent: type=${message.type}`);
    }
    ws.send(JSON.stringify(message));
    return true;
  } else {
    console.log(`📤 sendToAgent FAILED: type=${message.type}, ws=${!!ws}, readyState=${ws?.readyState}`);

    // stale WebSocket を検出 → connectedAgents からクリーンアップ（自己修復）
    // Agent 再接続時に connectedAgents が正しい WebSocket で上書きされるまでの間、
    // CLOSED な参照が残り続けるのを防止する
    if (typeof machineIdOrWs === 'string' && ws) {
      console.log(`🧹 Cleaning up stale WebSocket for ${machineIdOrWs}`);
      connectedAgents.delete(machineIdOrWs);
      machineCache.delete(machineIdOrWs);
      prisma.machine.update({
        where: { id: machineIdOrWs },
        data: { status: 'offline' },
      }).catch(() => {});
    }
    return false;
  }
}

/** タスク（定期実行）の実行に使う claude のモデル（プロジェクト固定 → 個人設定。exec 用） */
export async function resolveTaskModel(
  userId: string,
  project: { defaultAi: string; aiModel: string | null },
): Promise<string | undefined> {
  try {
    const pinned = await resolvePinnedModel(userId, 'claude', 'exec', {
      projectAiTool: project.defaultAi,
      projectModel: project.aiModel,
    });
    return pinned?.model ?? await resolveModelForTool(userId, 'claude', 'exec');
  } catch {
    return undefined;
  }
}

export async function startSession(
  machineId: string,
  sessionId: string,
  projectName: string,
  projectPath: string,
  aiTool: AiTool,
  /** core#336: 会話セッションのスコープ ID。MCP 経由のみ渡す（対話経路は未指定=従来のプロジェクト単位） */
  agentScopeId?: string,
  /**
   * サイクルG/案C′: 一時セッションの状態ポリシー。未指定 = 従来挙動（Agent 側は全て
   * 従来の `isEphemeral` 二値判定に落ちる）。クロスユーザー ask にのみ `'isolated'` を渡す
   * （`cross-ask-isolation-rules.ts` の `decideCrossAskIsolation()` が決定）。
   */
  statePolicy?: EphemeralStatePolicy,
  /** 共用調査モードサイクル（2026-12-05）: `executeCrossProjectQuery()` の JSDoc 参照。 */
  crossAskBashAllow?: string[],
) {
  sendToAgent(machineId, {
    type: 'server:session:start',
    payload: { sessionId, projectName, projectPath, aiTool, agentScopeId, statePolicy, crossAskBashAllow }
  });
}

export interface MissedMessage {
  role: 'user' | 'assistant';
  content: string;
  timestamp: Date;
}

export async function sendPromptToAgent(
  machineId: string,
  sessionId: string,
  prompt: string,
  userId: string,
  files?: FileAttachment[],
  missedMessages?: MissedMessage[],
  projectPath?: string,
  aiTool?: AiTool,
  /** MCP 経由の新規 submit: 前回セッションの JSONL 注入・resume をスキップ */
  forceNewSession?: boolean,
  /** Claude SDK モデル指定（例: 'sonnet', 'opus', 'haiku'） */
  model?: string,
  /** #316: チャット表示言語。未指定時は UserSettings.language で補完する（#306 と同じ単一情報源方式） */
  language?: Language,
  /**
   * #332: plan モードの権限ポリシー。'interactive' | 'strictReadonly' | 'skip'。
   * 未指定時は 'interactive'（従来どおり Machine.skipPermissions に従う）に解決する
   * （静かなフォールバック禁止のため、送信 payload には常に明示値を載せる）。
   */
  permissionPolicy?: string,
  /**
   * core#336: 会話セッション境界。MCP 経由のみ渡す（対話経路は未指定=従来のプロジェクト単位 resume）。
   * 位置引数がすでに多いため、これ以上は増やさずオプション束にまとめる。
   * サイクルG/案C′: `statePolicy` もここに同乗させる（`startSession` の `statePolicy` と同じ値を
   * 渡すこと。Agent 側は `payload.statePolicy ?? sessionInfo.statePolicy` で両者を補完する）。
   */
  scopeOptions?: { agentScopeId?: string; resumeSessionId?: string; turnId?: string; handoverTurn?: boolean; statePolicy?: EphemeralStatePolicy; crossAskBashAllow?: string[] },
) {
  // #316/#320: language 未指定時は UserSettings.language で補完する（単一情報源方式、#306 と同じ設計）
  // outdatedAgents チェックのエラーメッセージでも使うため、先に解決しておく
  let resolvedLanguage = language;
  if (resolvedLanguage === undefined) {
    try {
      const stored = await getUserSetting(userId, SettingKeys.LANGUAGE);
      resolvedLanguage = isLanguage(stored) ? stored : DEFAULT_CHAT_LANGUAGE;
    } catch {
      resolvedLanguage = DEFAULT_CHAT_LANGUAGE;
    }
  }

  // バージョン不足の Agent にはプロンプトを送信しない
  if (outdatedAgents.has(machineId)) {
    throw new Error(tChat(resolvedLanguage, 'update.required'));
  }

  // 次の発言が送られたので、承認待ちプランは無効（MCP 承認待ちプランサイクル）
  await clearPendingPlan(sessionId);

  // セッションに紐づくプロジェクトの terminalMode / aiTool を取得（Project/Session 単位の設定）
  // 端末インタフェースモードが ON なら Agent 側で PTY 経由 claude --continue が起動する
  // #309: aiTool 引数が未指定（ask/teamexec/MCP 経由）の場合、DB の Session.aiTool にフォールバックする。
  // これが無いと model 解決がツール判定できず常に claude 用キーを読んでしまう（#306 時点の潜在バグ）。
  let terminalMode = false;
  let sandboxEnabled = false;
  let replySummaryEnabled = false;
  let resolvedAiTool: AiTool = aiTool ?? 'claude';
  let sessionAiToolForFallback: AiTool | undefined;
  let projectDefaultAiForFallback: AiTool | undefined;
  let backlogUsageCase: string | null = null;
  let modelPins: ModelPins = {};
  try {
    const session = await prisma.session.findUnique({
      where: { id: sessionId },
      select: { aiTool: true, aiModel: true, usageCase: true, project: { select: { terminalMode: true, sandboxEnabled: true, replySummaryEnabled: true, defaultAi: true, aiModel: true } } },
    });
    terminalMode = !!session?.project?.terminalMode;
    sandboxEnabled = !!session?.project?.sandboxEnabled;
    // 要約スイッチサイクル（2026-11-28）: このクエリに相乗りさせ、新規 DB 問い合わせを増やさない。
    replySummaryEnabled = !!session?.project?.replySummaryEnabled;
    backlogUsageCase = session?.usageCase ?? null;
    if (!aiTool && session?.aiTool) {
      resolvedAiTool = session.aiTool as AiTool;
    }
    sessionAiToolForFallback = session?.aiTool as AiTool | undefined;
    projectDefaultAiForFallback = session?.project?.defaultAi as AiTool | undefined;
    modelPins = {
      sessionAiTool: session?.aiTool,
      sessionModel: session?.aiModel,
      projectAiTool: session?.project?.defaultAi,
      projectModel: session?.project?.aiModel,
    };
  } catch {
    // DB 失敗時は false / デフォルト aiTool のまま（既存挙動を維持）
  }

  // サイクルSB-1b: Sandbox が ON のプロジェクトだが、宛先 Agent が 'sandbox-host' capability を
  // 未申告（Windows 以外・古い版）なら送信を拒否する（fail-closed。sandboxEnabled=false のときは
  // このチェック自体が常に許可するため、既存の全ターンに影響しない）。
  if (!decideSandboxDispatch({ sandboxEnabled, capabilityDeclared: agentHasCapability(machineId, 'sandbox-host') }).allowed) {
    throw new Error(tChat(resolvedLanguage, 'sandbox.capabilityMissing'));
  }

  // 2026-10-02 実機事故の対策: Agent が resolveEffectiveAiTool() で要求ツールを未インストールの
  // 別ツールへ無断で差し替える場合（例: Project.defaultAi='claude' だが Agent に Claude Code が無く
  // Devin へ差し替え）、サーバーは claude 用のモデル設定を解決してしまい、実際に動く devin には
  // --model 無しで渡ってしまう（Devin 自身の既定モデルに落ち、組織 AI デフォルトが無視される）。
  // Agent 接続時に申告された availableAiTools でサーバー側も先回りして差し替える。
  const requestedAiToolBeforeSubstitution = resolvedAiTool;
  const availableAiTools = getAgentAvailableAiTools(machineId);
  resolvedAiTool = pickAvailableAiTool(resolvedAiTool, availableAiTools, [sessionAiToolForFallback, projectDefaultAiForFallback]);
  const substitutedLog = resolvedAiTool !== requestedAiToolBeforeSubstitution
    ? `, substituted=${requestedAiToolBeforeSubstitution}→${resolvedAiTool}`
    : '';

  // model 未指定時は UserSettings の該当ツールの plan モデルで補完する（#306 → #309 で aiTool 対応）
  // ask / teamexec / MCP 経由の呼び出しは model を渡さないため、
  // ここで補完しないと SDK/CLI が自前のデフォルトを使ってしまい、ユーザーが設定したモデルが無視される
  let resolvedModel = model;
  let modelSource = model !== undefined ? 'explicit' : 'settings';
  if (resolvedModel === undefined && isModelSelectableAiTool(resolvedAiTool)) {
    try {
      // プロジェクトモデル固定サイクル（2026-12-07）: スレッド/プロジェクトの固定 → 個人設定の順
      const pinned = await resolvePinnedModel(userId, resolvedAiTool, 'plan', modelPins);
      if (pinned) {
        resolvedModel = pinned.model;
        modelSource = pinned.source;
      } else {
        resolvedModel = await resolveModelForTool(userId, resolvedAiTool, 'plan');
      }
    } catch {
      // 設定取得に失敗しても送信は継続（従来どおり undefined = SDK/CLI デフォルト）
    }
  }
  console.log(`🧠 sendPromptToAgent model resolved: ${resolvedModel ?? '(default)'} (aiTool=${resolvedAiTool}, source=${modelSource}${substitutedLog})`);

  // #332: permissionPolicy 未指定時は 'interactive' に解決して常に明示値を送る
  const resolvedPermissionPolicy = permissionPolicy ?? 'interactive';

  let promptToSend = prompt;

  // 応答の書式サイクル（2026-11-23）: チャット本文を短く・結論先出しにするための暫定前置き
  // （サーバー側、Agent 更新 `u` 不要）。terminalMode / クロスユーザー ask（statePolicy あり）/
  // 引継ぎターンには付けない。既定 ON（DEVRELAY_BRIEF_REPLY=0 で無効化）。
  // 要約スイッチサイクル（2026-11-28）: 本契約文は「本文用要約はサーバー側で別に作る」と
  // 宣言する内容のため、プロジェクトの要約スイッチが OFF のときは送らない（要約しないのに
  // 送ると実態と異なる指示になるため）。
  if (
    isBriefReplyEnabled(process.env.DEVRELAY_BRIEF_REPLY) &&
    replySummaryEnabled &&
    shouldPrependBriefReplyLine({ terminalMode, hasStatePolicy: !!scopeOptions?.statePolicy, handoverTurn: !!scopeOptions?.handoverTurn })
  ) {
    promptToSend = `${BRIEF_REPLY_PROMPT_LINE}\n\n${promptToSend}`;
  }

  // スレッド状態バッジ（プラン作成済み/実行済み/回答済み）: この送信経路は常に plan ターン
  // （exec は execConversation() が別経路で送るため、ここを通らない）。AI 自身に
  // 「計画の提示か、質問の回答か」を機械可読な印で申告させる（文章の意味は読まない）。
  // ガード条件は BRIEF_REPLY と同じ（terminalMode へは書式指示を打ち込ませない等）。
  if (
    isThreadStateBadgeEnabled(process.env.DEVRELAY_THREAD_STATE_BADGE) &&
    shouldPrependBriefReplyLine({ terminalMode, hasStatePolicy: !!scopeOptions?.statePolicy, handoverTurn: !!scopeOptions?.handoverTurn })
  ) {
    promptToSend = `${PLAN_MARKER_PROMPT_LINE}\n\n${promptToSend}`;
  }

  // Backlog 連携（2026-11-21）: スレッドの案件が課題キーなら、AI に「このスレッドの課題」を 1 行で知らせる。
  // クロスユーザー ask（statePolicy あり）と引継ぎターンには付けない。失敗しても送信は続ける。
  // 端末モード（PTY へ打ち込む）にも付けない。
  if (backlogUsageCase && !terminalMode && !scopeOptions?.statePolicy && !scopeOptions?.handoverTurn) {
    const line = await buildBacklogPromptLine(userId, backlogUsageCase).catch(() => null);
    if (line) promptToSend = `${line}\n\n${promptToSend}`;
  }

  // サイクル3.1: 実行中ターン台帳に登録。解除は handleAiOutput(isComplete) / handleAiCancelled /
  // handleAgentDisconnect（切断時 clearMachine）のいずれかで行う（単一の try/finally にできない
  // 非同期・別メッセージでの完了報告のため、送信直前の start のみここで行う）。
  if (isUpdateBusyGuardEnabled(process.env.DEVRELAY_UPDATE_BUSY_GUARD)) {
    inFlightTurns.start(machineId, sessionId, Date.now());
  }

  sendToAgent(machineId, {
    type: 'server:ai:prompt',
    payload: {
      // 2026-10-02 修正: aiTool は差し替え後の resolvedAiTool を送る（生の aiTool 引数のまま送ると、Agent が
      // 未インストールの要求ツールを別ツールへ無断で差し替えた後も、サーバーは古いツール名を
      // 送り続けてしまう。Agent 再起動直後の sessionInfoMap 消失時の自動初期化でも resolveEffectiveAiTool()
      // を経ずに payload.aiTool がそのまま採用されるため、ここで実態に合わせておく必要がある）
      sessionId, prompt: promptToSend, userId, files, missedMessages, projectPath, aiTool: resolvedAiTool, terminalMode, sandboxEnabled, forceNewSession,
      model: resolvedModel, language: resolvedLanguage, permissionPolicy: resolvedPermissionPolicy,
      agentScopeId: scopeOptions?.agentScopeId,
      resumeSessionId: scopeOptions?.resumeSessionId,
      turnId: scopeOptions?.turnId,
      ...(scopeOptions?.handoverTurn ? { handoverTurn: true } : {}),
      statePolicy: scopeOptions?.statePolicy,
      crossAskBashAllow: scopeOptions?.crossAskBashAllow,
    }
  });
}

/** Agent がプロトコルバージョン不足かどうかを判定する */
export function isAgentOutdated(machineId: string): boolean {
  return outdatedAgents.has(machineId);
}

/**
 * スレッド管理 cycle2: 接続中の Agent が指定 capability を申告しているかを判定する。
 * 未接続（切断済み・未接続）の machineId は capability ゼロ扱い（false）。
 */
export function agentHasCapability(machineId: string, cap: AgentCapability): boolean {
  return agentCapabilities.get(machineId)?.has(cap) ?? false;
}

/**
 * raw-completion Phase 2: 接続中の Agent が申告した `availableAiTools` を返す。
 * 未接続（切断済み・未接続）の machineId は空配列扱い。
 */
export function getAgentAvailableAiTools(machineId: string): AiTool[] {
  return agentAvailableAiTools.get(machineId) ?? [];
}

export async function endSession(machineId: string, sessionId: string) {
  sendToAgent(machineId, {
    type: 'server:session:end',
    payload: { sessionId }
  });
}

/**
 * クロスプロジェクトクエリを実行する
 * ターゲットプロジェクトのエージェントに一時セッションを作成し、質問を送信して回答を待つ
 *
 * @param machineId ターゲットマシン ID
 * @param sessionId 一時セッション ID
 * @param projectName プロジェクト名
 * @param projectPath プロジェクトパス
 * @param aiTool AI ツール
 * @param prompt 質問テキスト
 * @param userId ユーザー ID
 * @param timeoutMs タイムアウト（デフォルト 5 分）
 * @returns AI の回答テキスト
 */
export function executeCrossProjectQuery(
  machineId: string,
  sessionId: string,
  projectName: string,
  projectPath: string,
  aiTool: AiTool,
  prompt: string,
  userId: string,
  timeoutMs: number = 43200000,
  /**
   * サイクルG/案C′: クロスユーザー ask にのみ `'isolated'`/`'resumable-scoped'` を渡す
   * （`cross-ask-isolation-rules.ts`/`cross-ask-resume-rules.ts` の判定が決定。同一ユーザー ask は
   * 未指定のまま＝従来挙動）。`startSession`/`sendPromptToAgent` の両方に同じ値を渡す
   * （Agent 側は両方が揃っていなくても `sessionInfo.statePolicy` で補完するが、念のため揃える）。
   */
  statePolicy?: EphemeralStatePolicy,
  /**
   * サイクルC2: resume（`statePolicy:'resumable-scoped'`）のときに割り当てる scope dir 識別子
   * （`cross-ask-resume-rules.ts` の `buildCrossAskScopeId()` が決定論的に組み立てる）。
   * 未指定（同一ユーザー ask / isolated / 非 resume のクロス ask）の場合は従来どおり
   * `.devrelay/` 直下を共有しない一時セッション扱いのまま（`agentScopeId` を一切送らない）。
   */
  agentScopeId?: string,
  /**
   * 共用調査モードサイクル（2026-12-05）: 所有者が明示列挙した Bash コマンドの許可リスト
   * （`shared-investigation-rules.ts` の `decideSharedInvestigation()` が決定）。
   * 未指定（同一ユーザー ask / フラグ OFF / capability 未申告 / 許可リスト空）の場合は
   * 従来どおり送らない＝ Agent 側は Read/Grep/Glob のみに縮退したまま。
   */
  crossAskBashAllow?: string[],
): Promise<{ output: string; files?: FileAttachment[] }> {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      pendingCrossQueries.delete(sessionId);
      reject(new Error('Cross-project query timed out'));
    }, timeoutMs);

    // 待機登録
    pendingCrossQueries.set(sessionId, { resolve, reject, timeout });

    // セッション開始 → プロンプト送信
    startSession(machineId, sessionId, projectName, projectPath, aiTool, agentScopeId, statePolicy, crossAskBashAllow);
    // 少し待ってからプロンプト送信（セッション登録のタイミング確保）
    setTimeout(() => {
      // プランモード書き込みゲート穴の根治: ask（クロスプロジェクトクエリ）経由も
      // permissionPolicy 未指定のまま 'interactive' に落ちていた穴を塞ぎ、strictReadonly を明示送信する。
      sendPromptToAgent(
        machineId,
        sessionId,
        prompt,
        userId,
        undefined, // files
        undefined, // missedMessages
        undefined, // projectPath: startSession 側で既に確立済み
        undefined, // aiTool: startSession 側で既に確立済み
        undefined, // forceNewSession
        undefined, // model
        undefined, // language
        resolvePermissionPolicy('ask'),
        statePolicy || agentScopeId || crossAskBashAllow ? { statePolicy, agentScopeId, crossAskBashAllow } : undefined,
      ).catch((err: Error) => {
        // サイクルSB-1b: sendPromptToAgent が同期 throw ではなく reject で失敗を返す経路が
        // 増えたため（Sandbox capability 未申告の拒否）、runHandoverTurn と同じく確実に
        // pendingCrossQueries を解放して呼び出し元へ伝える（無いと timeoutMs まで無言で待つ）。
        const pending = pendingCrossQueries.get(sessionId);
        if (pending) {
          clearTimeout(pending.timeout);
          pendingCrossQueries.delete(sessionId);
          pending.reject(err);
        }
      });
    }, 500);
  });
}

/**
 * クロスプロジェクト実行（teamexec）
 * ask と異なり、exec モード（--dangerously-skip-permissions）で指示を実行する。
 * execConversation() が Agent 側で exec マーカー追加 + handleAiPrompt() 自動呼出を行う。
 *
 * @param machineId ターゲットマシン ID
 * @param sessionId 一時セッション ID（teamexec_ プレフィックス）
 * @param projectName プロジェクト名
 * @param projectPath プロジェクトパス
 * @param aiTool AI ツール
 * @param instruction 実行指示テキスト
 * @param userId ユーザー ID
 * @param timeoutMs タイムアウト（デフォルト 5 分）
 * @returns AI の実行結果テキスト
 */
export function executeCrossProjectExec(
  machineId: string,
  sessionId: string,
  projectName: string,
  projectPath: string,
  aiTool: AiTool,
  instruction: string,
  userId: string,
  timeoutMs: number = 43200000,
): Promise<{ output: string; files?: FileAttachment[] }> {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      pendingCrossQueries.delete(sessionId);
      reject(new Error('Team exec timed out'));
    }, timeoutMs);

    // 待機登録（pendingCrossQueries を共用）
    pendingCrossQueries.set(sessionId, { resolve, reject, timeout });

    // セッション開始 → exec 実行（exec マーカー追加 + プロンプト自動送信）
    startSession(machineId, sessionId, projectName, projectPath, aiTool);
    // 少し待ってから exec 送信（セッション登録のタイミング確保）
    setTimeout(() => {
      // サイクルSB-1b: execConversation が reject で失敗を返す経路が増えたため
      // （Sandbox capability 未申告の拒否）、runHandoverTurn と同じく確実に
      // pendingCrossQueries を解放して呼び出し元へ伝える（無いと timeoutMs まで無言で待つ）。
      execConversation(machineId, sessionId, projectPath, userId, instruction).catch((err: Error) => {
        const pending = pendingCrossQueries.get(sessionId);
        if (pending) {
          clearTimeout(pending.timeout);
          pendingCrossQueries.delete(sessionId);
          pending.reject(err);
        }
      });
    }, 500);
  });
}

/**
 * スレッド引継ぎ（`n make`）: スレッドの AI に引継ぎ書を書かせるターンを 1 回走らせ、最終出力を返す。
 *
 * `executeCrossProjectQuery` と同じ `pendingCrossQueries` 方式だが、一時セッションではなく
 * **実在のスレッド**を、そのスレッドの `agentScopeId` で `server:session:start` してから送る。
 * これで Agent はそのスレッドの resume ID・会話履歴（scope dir）を使って答える。
 *
 * - 進捗トラッキングは開始しない（完了時は通常の応答と同じくスレッドの参加者へ配信・通知される）
 * - 権限は ask と同じ読み取り専用ポリシー（`resolvePermissionPolicy('ask')`）
 * - `handoverTurn: true` で Agent に `.devrelay-output/` を消させない・引継ぎブロックを注入させない
 */
export function runHandoverTurn(params: {
  machineId: string;
  sessionId: string;
  projectName: string;
  projectPath: string;
  aiTool: AiTool;
  agentScopeId?: string;
  prompt: string;
  userId: string;
  language?: Language;
  timeoutMs: number;
}): Promise<{ output: string; files?: FileAttachment[] }> {
  const { machineId, sessionId } = params;
  return new Promise((resolve, reject) => {
    if (pendingCrossQueries.has(sessionId)) {
      reject(new Error('handover turn already running for this thread'));
      return;
    }
    const timeout = setTimeout(() => {
      pendingCrossQueries.delete(sessionId);
      reject(new Error('handover turn timed out'));
    }, params.timeoutMs);
    pendingCrossQueries.set(sessionId, { resolve, reject, timeout });

    startSession(machineId, sessionId, params.projectName, params.projectPath, params.aiTool, params.agentScopeId);
    // session:start の登録を待ってから送る（executeCrossProjectQuery と同じ間合い）
    setTimeout(() => {
      sendPromptToAgent(
        machineId,
        sessionId,
        params.prompt,
        params.userId,
        undefined, // files
        undefined, // missedMessages
        params.projectPath,
        params.aiTool,
        undefined, // forceNewSession: 元スレッドの文脈（resume）を使うため指定しない
        undefined, // model: UserSettings の plan モデルで補完
        params.language,
        resolvePermissionPolicy('ask'),
        { agentScopeId: params.agentScopeId, handoverTurn: true },
      ).catch((err: Error) => {
        const pending = pendingCrossQueries.get(sessionId);
        if (pending) {
          clearTimeout(pending.timeout);
          pendingCrossQueries.delete(sessionId);
          pending.reject(err);
        }
      });
    }, 500);
  });
}

/**
 * スレッド引継ぎ（`n`）: Agent に引継ぎ書の書き込み（doc/handover/）と、引継ぎ先スレッドの
 * scope dir への使用中ポインタ書き込みを依頼し、結果を待つ。
 */
export function applyHandoverOnAgent(
  machineId: string,
  payload: HandoverApplyPayload,
  timeoutMs: number,
): Promise<HandoverAppliedPayload> {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      pendingHandoverApplies.delete(payload.requestId);
      reject(new Error('handover apply timed out'));
    }, timeoutMs);
    pendingHandoverApplies.set(payload.requestId, { resolve, reject, timeout });
    sendToAgent(machineId, { type: 'server:handover:apply', payload });
  });
}

/** 実行中の AI プロセスをキャンセルするリクエストを Agent に送信 */
export async function cancelAiProcess(machineId: string, sessionId: string) {
  sendToAgent(machineId, {
    type: 'server:ai:cancel',
    payload: { sessionId }
  });
}

/**
 * Agent に設定更新をリアルタイム配信する
 * Agent がオフラインの場合は何もしない（次回接続時に server:connect:ack で配信される）
 * 送信失敗に備え pendingConfigUpdates に登録し、次回 agent:ping 時にリトライする
 */
export function pushConfigUpdate(machineId: string, config: { projectsDirs?: string[] | null; allowedTools?: string[] | null; skipPermissions?: boolean; disableAsk?: boolean; capabilityConfig?: CapabilityConfig | null }) {
  // 既存の pending があればマージ（projectsDirs と allowedTools が同時に pending でも欠落しない）
  const existing = pendingConfigUpdates.get(machineId);
  const mergedConfig = existing ? { ...existing.config, ...config } : config;
  pendingConfigUpdates.set(machineId, { config: mergedConfig, retries: 0 });

  sendToAgent(machineId, {
    type: 'server:config:update',
    payload: config,
  });
  console.log(`📤 Config update pushed to ${machineId} (pending until ack)`);
}

/** Agent が設定更新の適用完了を通知（pending を削除） */
function handleConfigAck(machineId: string) {
  if (pendingConfigUpdates.delete(machineId)) {
    console.log(`✅ Config ack received from ${machineId}`);
  }
}

/** Agent からバージョン情報の応答を受信 → pending Promise を解決 */
function handleVersionInfo(payload: AgentVersionInfoPayload) {
  const { machineId } = payload;
  const requestId = `version-${machineId}`;
  const pending = pendingVersionCheckRequests.get(requestId);

  if (pending) {
    clearTimeout(pending.timeout);
    pendingVersionCheckRequests.delete(requestId);
    pending.resolve(payload);
    console.log(`📦 Version info received from ${machineId}: local=${payload.localCommit?.slice(0, 7)}, remote=${payload.remoteCommit?.slice(0, 7)}, hasUpdate=${payload.hasUpdate}`);
  }

  // #299: バージョン更新状態の表示用に永続化（接続時 / sweep / 手動 `u` の全経路がここに集約される）
  // fire-and-forget。resolve 挙動には影響させない
  persistVersionInfo(payload).catch(err =>
    console.warn(`⚠️ Failed to persist version info for ${machineId}:`, (err as Error).message)
  );
}

/**
 * version-check 応答を Machine に保存する（#299）
 * エラー応答や空コミットは無視する。git の `%ai` 形式はパースできなければ null にする
 */
async function persistVersionInfo(payload: AgentVersionInfoPayload): Promise<void> {
  if (payload.error || !payload.localCommit) return;

  // git `%ai` 形式（例: "2026-08-14 08:06:26 +0900"）→ Date。不正なら null
  const toDate = (s: string | undefined): Date | null => {
    if (!s) return null;
    const ms = Date.parse(s);
    return Number.isNaN(ms) ? null : new Date(ms);
  };

  await prisma.machine.update({
    where: { id: payload.machineId },
    data: {
      localCommit: payload.localCommit || null,
      localCommitDate: toDate(payload.localDate),
      remoteCommit: payload.remoteCommit || null,
      remoteCommitDate: toDate(payload.remoteDate),
      versionCheckedAt: new Date(),
      // #302: 実行中コードの鮮度。旧 Agent（#256 以前）は送ってこないため undefined → null（判定不能として保存）
      runningCodeMtime: toDate(payload.runningCodeMtime),
      runningCodeStale: payload.runningCodeStale ?? null,
    },
  });
}

/** Agent から更新処理のステータスを受信 → エラー時はユーザーに通知 */
async function handleUpdateStatus(payload: AgentUpdateStatusPayload) {
  const { machineId, status, error, activeAiTurns } = payload;

  if (status === 'started') {
    console.log(`🔄 Agent update started for ${machineId}`);
    // started はログのみ（Agent が再起動して再接続する）
  } else if (status === 'error') {
    console.error(`❌ Agent update failed for ${machineId}: ${error}`);
    // エラー時はリクエスト元のユーザーに通知
    const requestor = pendingUpdateNotify.get(machineId);
    if (requestor) {
      // #320: リクエスト元の言語で通知
      const notifyLang = requestor.language ?? DEFAULT_CHAT_LANGUAGE;
      await sendMessage(requestor.platform, requestor.chatId, tChat(notifyLang, 'update.failed', { error: error ?? 'unknown' }), undefined, requestor.projectId);
      pendingUpdateNotify.delete(machineId);
    } else {
      // #296: リクエスト元が無い＝自動更新起点。結果を Machine に記録する（チャットには流さない）
      const { recordAutoUpdateError } = await import('./auto-updater.js');
      await recordAutoUpdateError(machineId, error ?? 'unknown').catch(() => {});
    }
  } else if (status === 'deferred') {
    // サイクル3.1 (D2/D6): Agent 側が実行中 AI ターン（最後の砦）を検知して更新を保留した。
    console.log(`⏸️ Agent update deferred for ${machineId} (activeAiTurns=${activeAiTurns ?? 'unknown'})`);
    // 手動 `u`/`u force` 起点（pendingUpdateNotify 登録あり）は autoUpdateAttempts を一切
    // 触っていないため DB 変更は不要（Agent が再入し、完了後の reconnect で update.completed が通知される）。
    if (!pendingUpdateNotify.has(machineId)) {
      // 自動更新起点（C3）: 送信時に +1 済みの attempts を 1 戻し、inProgress を即座に解放する
      const { recordAutoUpdateDeferred } = await import('./auto-updater.js');
      await recordAutoUpdateDeferred(machineId, activeAiTurns).catch(() => {});
    }
  } else {
    // D6: 未知の status は warn ログのみ（autoUpdateAttempts は増やさない。将来の新 status 追加・
    // 新旧サーバー混在時でも事故にしない）
    console.warn(`⚠️ Unknown agent:update:status for ${machineId}: ${String(status)}`);
  }
}

/**
 * サイクルP1: Agent から Capability 配布結果を受信 → Machine.capabilitySyncStatus に保存する。
 * provider/kind 固有の意味づけは一切行わず、payload をそのまま結果+受信時刻として永続化するだけ
 * （どのベンダー adapter が返した結果でも同じ扱い）。
 * Web へのリアルタイム配信は行わない。MachinesPage.tsx の 5 秒ポーリングが DB の値を拾う。
 */
async function handleCapabilitySync(payload: AgentCapabilitySyncPayload) {
  const { machineId, ...result } = payload;
  try {
    await prisma.machine.update({
      where: { id: machineId },
      data: {
        // @ts-expect-error prisma generate 未実行（人間側作業）のため型未反映。カラムは ALTER 済み前提
        capabilitySyncStatus: { ...result, receivedAt: new Date().toISOString() },
      },
    });
    console.log(`✅ Capability sync status saved for ${machineId} (trigger=${result.trigger}, status=${result.status})`);
  } catch (err) {
    console.error(`❌ Failed to save capability sync status for ${machineId}:`, (err as Error).message);
  }
}

/**
 * Claude ログイン切れ検知（リモート再ログイン中継 Phase1/Phase2 共通）。
 * Agent からの ok 報告（`poll`=15分ポーリング / `runtime`=実行時401検知 / `login`=再ログイン成功、
 * 旧 Agent は `source: undefined`）を `decideClaudeAuthUpdate()`（#338 BUG A 最小修正）の優先度判定に
 * 通してから Machine に永続化する。`claudeAuthCheckedAt` は判定結果に関わらず常に更新する
 * （「いつ最後に確認したか」は source を問わず有用な情報のため）。
 */
async function handleClaudeAuthStatus(payload: ClaudeAuthStatusPayload) {
  const { machineId, ok, account, source } = payload;

  let decision: { nextOk: boolean; notifyExpired: boolean; notifyRecovered: boolean };
  try {
    const machine = await prisma.machine.findUnique({
      where: { id: machineId },
      select: { claudeAuthOk: true },
    });
    const previousOk = machine?.claudeAuthOk ?? null;
    decision = decideClaudeAuthUpdate({ previousOk, reportedOk: ok, source });

    await prisma.machine.update({
      where: { id: machineId },
      data: {
        claudeAuthOk: decision.nextOk,
        claudeAuthCheckedAt: new Date(),
        claudeAuthAccount: account ?? null,
      },
    });
  } catch (err) {
    console.error(`⚠️ Failed to persist claude auth status for ${machineId}:`, err);
    return;
  }

  // 状態が変化したときだけ通知（初回確認時・抑制されたときは decideClaudeAuthUpdate 側で既に false）
  if (decision.notifyExpired) {
    const machineName = (await prisma.machine.findUnique({ where: { id: machineId }, select: { displayName: true, name: true } }).catch(() => null));
    const label = machineName?.displayName || machineName?.name || machineId;
    await notifySessionsForMachine(machineId, (lang) => tChat(lang, 'claudeAuth.expired', { machine: label }));
  } else if (decision.notifyRecovered) {
    const machineName = (await prisma.machine.findUnique({ where: { id: machineId }, select: { displayName: true, name: true } }).catch(() => null));
    const label = machineName?.displayName || machineName?.name || machineId;
    await notifySessionsForMachine(machineId, (lang) => tChat(lang, 'claudeAuth.recovered', { machine: label }));
  }
}

/**
 * `login` フローで Agent が返した OAuth 認可 URL をチャットへ中継する（#326 Phase2）。
 * `manualUrl` のみを受け取り `automaticUrl` は ClaudeLoginUrlPayload の型に存在しないため
 * 構造的に中継しようがない（§3.3・リスク7、リモート機の localhost を指すため漏洩させない）。
 */
function handleClaudeLoginUrl(payload: ClaudeLoginUrlPayload) {
  const { machineId, requestId, manualUrl } = payload;
  const pending = pendingClaudeLogin.get(machineId);
  if (!pending || pending.requestId !== requestId) {
    console.log(`⚠️ claude:login:url: no matching pending login for ${machineId} (requestId=${requestId})`);
    return;
  }

  void (async () => {
    const machine = await prisma.machine.findUnique({ where: { id: machineId }, select: { displayName: true, name: true } }).catch(() => null);
    const label = machine?.displayName || machine?.name || machineId;
    await sendMessage(pending.platform, pending.chatId, tChat(pending.language, 'claudeLogin.started', { machine: label, url: manualUrl }), undefined, pending.projectId);
  })();
}

/**
 * `login` フローの最終結果（成功/失敗）を受信 → チャットへ中継し pendingClaudeLogin を掃除する（#326 Phase2）。
 * 成功時は `decideClaudeAuthUpdate()` に `source:'login'` を通して Machine.claudeAuthOk を即時反映する
 * （これが無いと最大15分ポーリングを待つことになり「login が効いたか」を即座に確認できない、§3.6）。
 */
async function handleClaudeLoginResult(payload: ClaudeLoginResultPayload) {
  const { machineId, requestId, ok, account, error } = payload;
  // #343: Agent 側 agent.log が他ユーザー所有で読めないケースがあり切り分けに時間がかかったため、
  // pm2 ログだけで結果を確定できるよう1行残す。account（メールアドレス）はログに出さない。
  console.log(`🔐 claude:login:result: machineId=${machineId} requestId=${requestId} ok=${ok} error=${error ?? ''}`);
  const pending = pendingClaudeLogin.get(machineId);
  if (!pending || pending.requestId !== requestId) {
    console.log(`⚠️ claude:login:result: no matching pending login for ${machineId} (requestId=${requestId})`);
    return;
  }
  clearTimeout(pending.timer);
  pendingClaudeLogin.delete(machineId);

  const machine = await prisma.machine.findUnique({ where: { id: machineId }, select: { displayName: true, name: true } }).catch(() => null);
  const label = machine?.displayName || machine?.name || machineId;

  if (ok) {
    await handleClaudeAuthStatus({ machineId, ok: true, account, source: 'login' });
    // claudeLogin.success の {account} は末尾サフィックス（例: " (you@example.com / Max)"）として埋め込む
    const accountSuffix = account ? ` (${account})` : '';
    await sendMessage(pending.platform, pending.chatId, tChat(pending.language, 'claudeLogin.success', { machine: label, account: accountSuffix }), undefined, pending.projectId);
  } else if (error === 'unsupportedAgent') {
    // Agent 側で query() 自体が起動できなかった（リスク1）。SSH での直接ログインを案内する専用メッセージ。
    await sendMessage(pending.platform, pending.chatId, tChat(pending.language, 'claudeLogin.unsupportedAgent'), undefined, pending.projectId);
  } else {
    await sendMessage(pending.platform, pending.chatId, tChat(pending.language, 'claudeLogin.failed', { machine: label, error: error ?? 'unknown' }), undefined, pending.projectId);
  }
}

/**
 * `login` フローを開始する（#326 Phase2）。WebUI 限定であることの検証は呼び出し元
 * （command-handler.ts の handleLogin）が行う。cli.js 側の OAuth フローが singleton のため、
 * 同一 machine に対する多重起動は許可しない（`pendingClaudeLogin` は machine あたり1件のみ）。
 */
export function startClaudeLogin(
  machineId: string,
  platform: Platform,
  chatId: string,
  projectId: string | undefined,
  language: Language,
): { ok: true } | { ok: false; reason: 'offline' } {
  const ws = connectedAgents.get(machineId);
  if (!ws || ws.readyState !== ws.OPEN) {
    return { ok: false, reason: 'offline' };
  }

  // 既存の pending があればタイマーを止めて上書き（cli.js 側 singleton のため多重起動は無意味）
  const existing = pendingClaudeLogin.get(machineId);
  if (existing) {
    clearTimeout(existing.timer);
  }

  const requestId = `login-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
  const timer = setTimeout(() => {
    const entry = pendingClaudeLogin.get(machineId);
    if (entry && entry.requestId === requestId) {
      pendingClaudeLogin.delete(machineId);
      sendToAgent(machineId, { type: 'server:claude:login:cancel', payload: { requestId } });
      void sendMessage(entry.platform, entry.chatId, tChat(entry.language, 'claudeLogin.timeout'), undefined, entry.projectId);
    }
  }, CLAUDE_LOGIN_TIMEOUT);

  pendingClaudeLogin.set(machineId, { requestId, platform, chatId, projectId, language, timer });
  sendToAgent(ws, { type: 'server:claude:login:start', payload: { requestId } });
  return { ok: true };
}

/**
 * `login <code#state>` で投入された認可コードを検証し、Agent へ中継する（#326 Phase2）。
 * `validateOAuthCode()` の形式検証を通ってから送る（cli.js 側は一発勝負で失敗するとフローが壊れるため、
 * 明らかに壊れている入力はフローに一切触れずに拒否する、§3.5）。
 */
export function submitClaudeLoginCode(
  machineId: string,
  rawCode: string,
): { ok: true } | { ok: false; reason: 'noFlow' | 'invalidCode' } {
  const pending = pendingClaudeLogin.get(machineId);
  if (!pending) {
    return { ok: false, reason: 'noFlow' };
  }

  const validated = validateOAuthCode(rawCode);
  if (!validated.ok) {
    return { ok: false, reason: 'invalidCode' };
  }

  sendToAgent(machineId, {
    type: 'server:claude:login:code',
    payload: { requestId: pending.requestId, authorizationCode: validated.authorizationCode, state: validated.state },
  });
  return { ok: true };
}

/**
 * `login cancel` によるフロー中断（#326 Phase2）。Map の掃除とタイマー解除はここで行い、
 * Agent 側には `server:claude:login:cancel` を送るのみ（Agent 側の破棄は connection.ts が行う）。
 */
export function cancelClaudeLogin(machineId: string): { ok: true } | { ok: false; reason: 'noFlow' } {
  const pending = pendingClaudeLogin.get(machineId);
  if (!pending) {
    return { ok: false, reason: 'noFlow' };
  }
  clearTimeout(pending.timer);
  pendingClaudeLogin.delete(machineId);
  sendToAgent(machineId, { type: 'server:claude:login:cancel', payload: { requestId: pending.requestId } });
  return { ok: true };
}

/**
 * 指定 OS の全オンライン Agent に allowedTools を配信する
 * Settings ページで allowedTools を変更した際に呼び出す
 */
export async function pushAllowedToolsToAgents(userId: string, os: 'linux' | 'windows', tools: string[] | null) {
  // ユーザーが所有するオンライン Machine を取得
  const machines = await prisma.machine.findMany({
    where: { userId, deletedAt: null },
    select: { id: true, managementInfo: true },
  });

  for (const machine of machines) {
    // Agent がオンラインか確認
    if (!connectedAgents.has(machine.id)) continue;

    // managementInfo.os が一致する Agent のみ配信
    // Linux 設定は linux + darwin（macOS）に配信（handleAgentConnect と同じロジック）
    const info = machine.managementInfo as ManagementInfo | null;
    const isWindowsAgent = info?.os === 'win32';
    if (os === 'windows' && !isWindowsAgent) continue;
    if (os === 'linux' && isWindowsAgent) continue;

    pushConfigUpdate(machine.id, { allowedTools: tools });
  }
}

/** Agent が接続時に報告したローカルの projectsDirs を取得 */
export function getAgentLocalProjectsDirs(machineId: string): string[] | null {
  return agentLocalProjectsDirs.get(machineId) ?? null;
}

// -----------------------------------------------------------------------------
// Agent Version Check / Update API
// -----------------------------------------------------------------------------

const VERSION_CHECK_TIMEOUT = 30000; // 30秒（git fetch に時間がかかる場合あり）

/**
 * Agent にバージョン確認リクエストを送信し、結果を Promise で返す
 * Agent 側で git fetch → ローカル/リモートのコミット比較を実行
 */
export function checkAgentVersion(machineId: string, lang: Language = DEFAULT_CHAT_LANGUAGE): Promise<AgentVersionInfoPayload> {
  return new Promise((resolve, reject) => {
    const ws = connectedAgents.get(machineId);
    if (!ws || ws.readyState !== ws.OPEN) {
      reject(new Error(tChat(lang, 'update.agentOffline')));
      return;
    }

    const requestId = `version-${machineId}`;

    // 既存のリクエストがあればキャンセル
    const existing = pendingVersionCheckRequests.get(requestId);
    if (existing) {
      clearTimeout(existing.timeout);
      pendingVersionCheckRequests.delete(requestId);
    }

    const timeout = setTimeout(() => {
      pendingVersionCheckRequests.delete(requestId);
      reject(new Error(tChat(lang, 'update.versionCheckTimeout')));
    }, VERSION_CHECK_TIMEOUT);

    pendingVersionCheckRequests.set(requestId, { resolve, reject, timeout });

    sendToAgent(ws, {
      type: 'server:agent:version-check',
      payload: {}
    });
  });
}

/** 更新タイムアウト: 5分以内に Agent が再接続しなければタイムアウト通知 */
const UPDATE_TIMEOUT = 5 * 60 * 1000;

/**
 * Agent に更新実行コマンドを送信する
 * Agent は detached プロセスで git pull + ビルド + 再起動を実行
 * 5分以内に再接続しなければタイムアウト通知を送信
 *
 * @param machineId 更新対象の Agent マシンID
 * @param platform リクエスト元のプラットフォーム（エラー通知用）
 * @param chatId リクエスト元のチャットID（エラー通知用）
 * @param projectId リクエスト元のプロジェクトID（WebUI タブルーティング用）
 * @param language #320: 完了/エラー/タイムアウト通知の表示言語（未指定時は DEFAULT_CHAT_LANGUAGE）
 */
export function updateAgent(machineId: string, platform: Platform, chatId: string, projectId?: string, language?: Language) {
  pendingUpdateNotify.set(machineId, { platform, chatId, projectId, language });

  // タイムアウトで pendingUpdateNotify をクリーンアップし、ユーザーに通知
  setTimeout(() => {
    const entry = pendingUpdateNotify.get(machineId);
    if (entry && entry.platform === platform && entry.chatId === chatId) {
      pendingUpdateNotify.delete(machineId);
      console.log(`⏰ Update timeout for ${machineId}`);
      const notifyLang = entry.language ?? DEFAULT_CHAT_LANGUAGE;
      sendMessage(platform, chatId,
        tChat(notifyLang, 'update.timedOut'), undefined, entry.projectId);
    }
  }, UPDATE_TIMEOUT);

  sendToAgent(machineId, {
    type: 'server:agent:update',
    payload: {}
  });
}

/**
 * #296: 自動更新用に `server:agent:update` を送る（通知先を登録しない版）
 *
 * 手動 `u` の `updateAgent()` は pendingUpdateNotify にチャットを登録してタイムアウト通知を出すが、
 * 自動更新にはリクエスト元のチャットが無いため、結果は Machine.lastAutoUpdate* と
 * サーバーログにだけ残す（夜間にチャット通知が飛ぶのを避ける）。
 */
export function updateAgentAuto(machineId: string) {
  sendToAgent(machineId, {
    type: 'server:agent:update',
    payload: {},
  });
}

/**
 * @param agentScopeId スレッド管理 cycle2: 指定時は agent 側にそのスレッドの scope dir だけを
 * クリアさせる。未指定時は従来どおり `.devrelay/` 直下（既定スレッド）をクリアする。
 * 呼び出し元（`command-handler.ts`）で `decideClearDispatch()` による許可判定を経ること
 * （capability 未申告の agent に scoped な値を送らない）。
 */
export async function clearConversation(machineId: string, sessionId: string, projectPath: string, agentScopeId?: string) {
  sendToAgent(machineId, {
    type: 'server:conversation:clear',
    payload: { sessionId, projectPath, agentScopeId }
  });
}

export async function execConversation(
  machineId: string, sessionId: string, projectPath: string, userId: string, prompt?: string,
  model?: string, isWCommand?: boolean, language?: Language,
  /**
   * core#336: 会話セッション境界。MCP 経由（approve_implementation）のみ渡す
   * （対話経路の exec は未指定=従来のプロジェクト単位・保存済み ID による resume）。
   */
  scopeOptions?: { agentScopeId?: string; resumeSessionId?: string; turnId?: string },
) {
  // exec 開始時に最新の skipPermissions / disableAsk を DB から取得して再送（config:update 配信失敗のフォールバック）
  const machine = await prisma.machine.findUnique({ where: { id: machineId }, select: { skipPermissions: true, disableAsk: true } });
  // セッションに紐づくプロジェクトの terminalMode を取得（Project 単位の設定）
  // #307: aiTool も同時に取得し Agent に伝搬する。Agent 再起動で sessionInfoMap が消えている場合、
  // これが無いとハードコードされたデフォルト（'claude'）にフォールバックし、
  // `a` で選択した AI ツール（例: Devin CLI）が無視されてしまう。
  const session = await prisma.session.findUnique({
    where: { id: sessionId },
    select: { aiTool: true, aiModel: true, project: { select: { terminalMode: true, sandboxEnabled: true, defaultAi: true, aiModel: true } } },
  });
  const terminalMode = !!session?.project?.terminalMode;
  const sandboxEnabled = !!session?.project?.sandboxEnabled;
  // #309: aiTool 対応の model 解決に使う（未取得時は 'claude' フォールバック、Agent 側の既定と一致させる）
  const requestedAiTool = (session?.aiTool as AiTool | undefined) ?? 'claude';

  // #316: language 未指定時は UserSettings.language で補完する（単一情報源方式、#306 と同じ設計）
  // サイクルSB-1b: 下の Sandbox 拒否メッセージでも使うため、model 解決より前に出す。
  let resolvedLanguage = language;
  if (resolvedLanguage === undefined) {
    try {
      const stored = await getUserSetting(userId, SettingKeys.LANGUAGE);
      resolvedLanguage = isLanguage(stored) ? stored : DEFAULT_CHAT_LANGUAGE;
    } catch {
      resolvedLanguage = DEFAULT_CHAT_LANGUAGE;
    }
  }

  // サイクルSB-1b: Sandbox が ON のプロジェクトだが、宛先 Agent が 'sandbox-host' capability を
  // 未申告なら送信を拒否する（sendPromptToAgent と同じ判定。sandboxEnabled=false のときは常に許可）。
  if (!decideSandboxDispatch({ sandboxEnabled, capabilityDeclared: agentHasCapability(machineId, 'sandbox-host') }).allowed) {
    throw new Error(tChat(resolvedLanguage, 'sandbox.capabilityMissing'));
  }

  // exec が始まるので承認待ちプランは無効（e / exec / MCP 承認のどの入口でも消える）
  await clearPendingPlan(sessionId);

  // 2026-10-02 実機事故の対策: sendPromptToAgent と同じく、Agent が resolveEffectiveAiTool() で
  // 未インストールの要求ツールを別ツールへ差し替える場合に備え、サーバー側も申告された
  // availableAiTools で先回りして差し替えてから model を解決する（devin への model 未送付事故の対策）。
  const availableAiTools = getAgentAvailableAiTools(machineId);
  const resolvedAiTool = pickAvailableAiTool(requestedAiTool, availableAiTools, [session?.project?.defaultAi as AiTool | undefined]);
  const substitutedLog = resolvedAiTool !== requestedAiTool ? `, substituted=${requestedAiTool}→${resolvedAiTool}` : '';

  // model 未指定時は UserSettings の該当ツールの exec モデルで補完する（#306 → #309 で aiTool 対応）
  // ask / teamexec / MCP 経由の呼び出しは model を渡さないため、
  // ここで補完しないと SDK/CLI が自前のデフォルトを使ってしまい、ユーザーが設定したモデルが無視される
  let resolvedModel = model;
  if (resolvedModel === undefined && isModelSelectableAiTool(resolvedAiTool)) {
    try {
      // sendPromptToAgent と同じ順（固定 → 個人設定）
      const pinned = await resolvePinnedModel(userId, resolvedAiTool, 'exec', {
        sessionAiTool: session?.aiTool,
        sessionModel: session?.aiModel,
        projectAiTool: session?.project?.defaultAi,
        projectModel: session?.project?.aiModel,
      });
      resolvedModel = pinned?.model ?? await resolveModelForTool(userId, resolvedAiTool, 'exec');
    } catch {
      // 取得失敗時は従来どおり undefined = SDK/CLI デフォルト
    }
  }

  console.log(`🔧 execConversation: machineId=${machineId}, dbResult=${JSON.stringify(machine)}, terminalMode=${terminalMode}, model resolved=${resolvedModel ?? '(default)'} (aiTool=${resolvedAiTool}, explicit=${model ?? 'none'}${substitutedLog})`);

  // サイクル3.1: 実行中ターン台帳に登録（根本原因そのもの。exec は従来 startProgressTracking を
  // 呼ばないため isMachineBusy() が常に false になっていた）
  if (isUpdateBusyGuardEnabled(process.env.DEVRELAY_UPDATE_BUSY_GUARD)) {
    inFlightTurns.start(machineId, sessionId, Date.now());
  }

  sendToAgent(machineId, {
    type: 'server:conversation:exec',
    payload: {
      sessionId,
      projectPath,
      userId,
      prompt,
      skipPermissions: machine?.skipPermissions ?? false,
      disableAsk: machine?.disableAsk ?? false,
      terminalMode,
      sandboxEnabled,
      model: resolvedModel,
      // 2026-10-02 修正: 差し替え後の resolvedAiTool を送る（生の session.aiTool のままだと
      // Agent が実際に使うツールと食い違ったログ・診断になる。Agent 側は handleConversationExec で
      // 独自に resolveEffectiveAiTool() を再適用するため実行自体への影響はないが、
      // model 解決と送信内容を一致させておく）
      aiTool: resolvedAiTool,
      // #312: w コマンド（ドキュメント更新+commit/push）は Codex の workspace-write サンドボックスだと
      // .git が read-only で commit が失敗するため、Agent 側で sandbox_mode を danger-full-access に切り替える
      isWCommand,
      // #316: チャット表示言語。Agent 側の進捗表示・AI へ渡すプロンプトの言語選択に使う
      language: resolvedLanguage,
      // #332: exec は人間承認済みでフル権限が仕様のため常に 'interactive'（Machine.skipPermissions に従う、従来挙動）
      permissionPolicy: resolvePermissionPolicy('exec'),
      agentScopeId: scopeOptions?.agentScopeId,
      resumeSessionId: scopeOptions?.resumeSessionId,
      turnId: scopeOptions?.turnId,
    }
  });
}

export async function saveWorkState(machineId: string, sessionId: string, projectPath: string, workState: WorkState) {
  sendToAgent(machineId, {
    type: 'server:workstate:save',
    payload: { sessionId, projectPath, workState }
  });
}

// Agreement 適用コマンドを Agent に送信
// Server 側でプロンプトを生成して配信するため、テンプレート更新は Server のみで完結する
// ユーザーがカスタムテンプレートを設定していればそちらを使用する
export async function applyAgreement(machineId: string, sessionId: string, projectPath: string, userId: string) {
  const customTemplate = await getUserSetting(userId, SettingKeys.AGREEMENT_TEMPLATE);
  const agreementPrompt = buildAgreementApplyPrompt(customTemplate ?? undefined);
  // サイクル3.1: 実行中ターン台帳に登録（`ag` は既に startProgressTracking 経由で busy 判定されているが、
  // 他 3 経路と形を揃えるため台帳にも登録する。二重登録は害がない＝同一 sessionId の上書きのみ）
  if (isUpdateBusyGuardEnabled(process.env.DEVRELAY_UPDATE_BUSY_GUARD)) {
    inFlightTurns.start(machineId, sessionId, Date.now());
  }
  sendToAgent(machineId, {
    type: 'server:agreement:apply',
    payload: { sessionId, projectPath, userId, agreementPrompt }
  });
}

export async function saveStorageContext(machineId: string, sessionId: string, projectPath: string, content: string) {
  sendToAgent(machineId, {
    type: 'server:storage:save',
    payload: { sessionId, projectPath, content }
  });
}

export async function clearStorageContext(machineId: string, sessionId: string, projectPath: string) {
  sendToAgent(machineId, {
    type: 'server:storage:clear',
    payload: { sessionId, projectPath }
  });
}

// -----------------------------------------------------------------------------
// Heartbeat Monitoring
// -----------------------------------------------------------------------------

const HEARTBEAT_CHECK_INTERVAL = 60000; // 60 seconds
const HEARTBEAT_TIMEOUT = 60000; // 60 seconds without ping = offline
let heartbeatMonitorInterval: ReturnType<typeof setInterval> | null = null;

/**
 * Start the heartbeat monitor that checks for stale connections
 * and marks machines as offline if they haven't sent a ping recently
 */
export function startHeartbeatMonitor() {
  if (heartbeatMonitorInterval) {
    console.log('⚠️ Heartbeat monitor already running');
    return;
  }

  console.log('💓 Starting heartbeat monitor (checking every 60s)');

  heartbeatMonitorInterval = setInterval(async () => {
    const now = new Date();
    const cutoffTime = new Date(now.getTime() - HEARTBEAT_TIMEOUT);

    try {
      // lastSeenMap のデータをまとめて DB に書き込み（バッチ更新）
      if (lastSeenMap.size > 0) {
        const entries = Array.from(lastSeenMap.entries());
        lastSeenMap.clear();

        for (const [machineId, lastSeenAt] of entries) {
          try {
            await prisma.machine.update({
              where: { id: machineId },
              data: { lastSeenAt }
            });
          } catch {
            // マシンが DB に存在しない場合は無視（再接続中など）
          }
        }
      }

      // stale チェック: オンラインだが ping が途絶えたマシンを offline に
      const staleMachines = await prisma.machine.findMany({
        where: {
          status: 'online',
          deletedAt: null,
          OR: [
            { lastSeenAt: { lt: cutoffTime } },
            { lastSeenAt: null }
          ]
        }
      });

      if (staleMachines.length > 0) {
        console.log(`💔 Found ${staleMachines.length} stale machine(s), marking offline...`);

        for (const machine of staleMachines) {
          // Update DB
          await prisma.machine.update({
            where: { id: machine.id },
            data: { status: 'offline' }
          });

          // Remove from cache and connected agents
          connectedAgents.delete(machine.id);
          machineCache.delete(machine.id);
          agentLocalProjectsDirs.delete(machine.id);
          pendingConfigUpdates.delete(machine.id);

          console.log(`   - ${machine.name} (${machine.id}) marked offline (last seen: ${machine.lastSeenAt?.toISOString() || 'never'})`);
        }
      }
    } catch (err) {
      console.error('❌ Error in heartbeat monitor:', err);
    }
  }, HEARTBEAT_CHECK_INTERVAL);
}

/**
 * Stop the heartbeat monitor
 */
export function stopHeartbeatMonitor() {
  if (heartbeatMonitorInterval) {
    clearInterval(heartbeatMonitorInterval);
    heartbeatMonitorInterval = null;
    console.log('💔 Heartbeat monitor stopped');
  }
}

// -----------------------------------------------------------------------------
// History Export API
// -----------------------------------------------------------------------------

const HISTORY_REQUEST_TIMEOUT = 120000; // 120 seconds (ZIP creation can take time with many messages)

/**
 * Request available history dates from an agent
 */
export function requestHistoryDates(machineId: string, projectPath: string): Promise<string[]> {
  console.log(`📤 requestHistoryDates: machineId=${machineId}, projectPath=${projectPath}`);

  return new Promise((resolve, reject) => {
    const ws = connectedAgents.get(machineId);
    const hasAgent = connectedAgents.has(machineId);
    console.log(`📤 connectedAgents.has(${machineId}): ${hasAgent}`);
    console.log(`📤 connectedAgents keys: ${Array.from(connectedAgents.keys()).join(', ')}`);
    console.log(`📤 ws.readyState: ${ws?.readyState} (OPEN=1)`);

    if (!ws || ws.readyState !== ws.OPEN) {
      console.log(`📤 Agent not connected or WebSocket not open`);
      reject(new Error('Agent is not connected'));
      return;
    }

    const requestId = `dates-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
    console.log(`📤 Sending server:history:dates with requestId=${requestId}`);

    const timeout = setTimeout(() => {
      pendingHistoryDatesRequests.delete(requestId);
      console.log(`📤 Request ${requestId} timed out`);
      reject(new Error('Request timed out'));
    }, HISTORY_REQUEST_TIMEOUT);

    pendingHistoryDatesRequests.set(requestId, { resolve, reject, timeout });

    sendToAgent(ws, {
      type: 'server:history:dates',
      payload: { projectPath, requestId }
    });
  });
}

/**
 * Request history export for a specific date from an agent
 */
export function requestHistoryExport(machineId: string, projectPath: string, date: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const ws = connectedAgents.get(machineId);
    if (!ws || ws.readyState !== ws.OPEN) {
      reject(new Error('Agent is not connected'));
      return;
    }

    const requestId = `export-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;

    const timeout = setTimeout(() => {
      pendingHistoryExportRequests.delete(requestId);
      reject(new Error('Request timed out'));
    }, HISTORY_REQUEST_TIMEOUT);

    pendingHistoryExportRequests.set(requestId, { resolve, reject, timeout });

    sendToAgent(ws, {
      type: 'server:history:export',
      payload: { projectPath, requestId, date }
    });
  });
}

// -----------------------------------------------------------------------------
// Project File Read API
// -----------------------------------------------------------------------------

const FILE_READ_TIMEOUT = 15000; // 15 seconds

/**
 * Agent にプロジェクト内ファイルの読み取りを要求
 */
export function requestProjectFileRead(
  machineId: string,
  projectPath: string,
  filePath: string,
): Promise<{ content: string | null; error?: string }> {
  return new Promise((resolve, reject) => {
    const ws = connectedAgents.get(machineId);
    if (!ws || ws.readyState !== ws.OPEN) {
      reject(new Error('Agent is not connected'));
      return;
    }

    const requestId = `file-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;

    const timeout = setTimeout(() => {
      pendingFileReadRequests.delete(requestId);
      reject(new Error('Request timed out'));
    }, FILE_READ_TIMEOUT);

    pendingFileReadRequests.set(requestId, { resolve, reject, timeout });

    sendToAgent(ws, {
      type: 'server:project:file:read',
      payload: { projectPath, filePath, requestId },
    });
  });
}

// -----------------------------------------------------------------------------
// Plan File Read API
// -----------------------------------------------------------------------------

const PLAN_READ_TIMEOUT = 15000; // 15 seconds

/**
 * Agent に最新プランファイルの読み取りを要求
 */
export function requestLatestPlanFile(
  machineId: string,
  projectPath?: string,   // #375: プロジェクトスコープの .devrelay/plans/ を優先させるために渡す
): Promise<{ filename: string | null; content: string | null }> {
  return new Promise((resolve, reject) => {
    const ws = connectedAgents.get(machineId);
    if (!ws || ws.readyState !== ws.OPEN) {
      reject(new Error('Agent is not connected'));
      return;
    }

    const requestId = `plan-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;

    const timeout = setTimeout(() => {
      pendingPlanRequests.delete(requestId);
      reject(new Error('Request timed out'));
    }, PLAN_READ_TIMEOUT);

    pendingPlanRequests.set(requestId, { resolve, reject, timeout });

    sendToAgent(ws, {
      type: 'server:plan:latest',
      payload: { requestId, projectPath },
    });
  });
}

// -----------------------------------------------------------------------------
// AI Tool Switching API
// -----------------------------------------------------------------------------

const AI_REQUEST_TIMEOUT = 10000; // 10 seconds

/**
 * Request AI tool list from an agent
 */
export function getAiToolList(machineId: string, sessionId: string): Promise<AiListResponsePayload> {
  return new Promise((resolve, reject) => {
    const ws = connectedAgents.get(machineId);
    if (!ws || ws.readyState !== ws.OPEN) {
      reject(new Error('Agent is not connected'));
      return;
    }

    const requestId = `list-${sessionId}-${Date.now()}`;

    const timeout = setTimeout(() => {
      pendingAiListRequests.delete(requestId);
      reject(new Error('Request timed out'));
    }, AI_REQUEST_TIMEOUT);

    pendingAiListRequests.set(requestId, { resolve, reject, timeout });

    sendToAgent(ws, {
      type: 'server:ai:list',
      payload: { sessionId, requestId }
    });
  });
}

/**
 * Switch AI tool for a session
 */
export function switchAiTool(machineId: string, sessionId: string, aiTool: AiTool): Promise<AiSwitchedPayload> {
  return new Promise((resolve, reject) => {
    const ws = connectedAgents.get(machineId);
    if (!ws || ws.readyState !== ws.OPEN) {
      reject(new Error('Agent is not connected'));
      return;
    }

    const requestId = `switch-${sessionId}-${Date.now()}`;

    const timeout = setTimeout(() => {
      pendingAiSwitchRequests.delete(requestId);
      reject(new Error('Request timed out'));
    }, AI_REQUEST_TIMEOUT);

    pendingAiSwitchRequests.set(requestId, { resolve, reject, timeout });

    sendToAgent(ws, {
      type: 'server:ai:switch',
      payload: { sessionId, aiTool }
    });
  });
}

// -----------------------------------------------------------------------------
// Tool Approval Protocol
// -----------------------------------------------------------------------------

/** ツール承認タイムアウト（12時間 = 720分。承認忘れ ≠ 拒否なので長めに設定） */
const TOOL_APPROVAL_TIMEOUT = 12 * 60 * 60 * 1000;

/** 保留中のツール承認: requestId → { machineId, sessionId, projectId, toolName, toolInput, userId, timeoutTimer } */
const pendingToolApprovalRequests = new Map<string, {
  machineId: string;
  sessionId: string;
  projectId?: string;
  toolName: string;
  toolInput: Record<string, unknown>;
  isQuestion?: boolean;
  userId?: string;
  timeout: ReturnType<typeof setTimeout>;
}>();

/**
 * Agent からのツール承認リクエストを処理し、セッション参加者に転送する
 */
async function handleToolApprovalRequest(payload: ToolApprovalRequestPayload) {
  const { machineId, sessionId, requestId, toolName, toolInput, title, description, decisionReason, isQuestion } = payload;
  const approvalStartMs = Date.now();
  console.log(`${isQuestion ? '❓' : '🔐'} ${isQuestion ? 'User question' : 'Tool approval'} request: ${toolName} (${requestId.substring(0, 8)}...) for session ${sessionId.substring(0, 8)}...`);
  console.log(`⏱️ [APPROVAL] request received at ${new Date().toISOString()}, requestId=${requestId.substring(0, 8)}, isQuestion=${!!isQuestion}`);

  // セッションの projectId を取得（WebUI のタブルーティング用）
  const session = await prisma.session.findUnique({
    where: { id: sessionId },
    select: { project: { select: { id: true } } },
  });
  const projectId = session?.project?.id;

  // タイムアウト設定（5分でデフォルト deny）
  const timeout = setTimeout(() => {
    const pending = pendingToolApprovalRequests.get(requestId);
    if (pending) {
      console.log(`⏰ Tool approval timeout: ${toolName} (${requestId.substring(0, 8)}...)`);
      pendingToolApprovalRequests.delete(requestId);

      // DB の status をタイムアウトに更新
      prisma.toolApproval.update({
        where: { requestId },
        data: { status: 'timeout', resolvedAt: new Date() },
      }).catch(err => console.error('Failed to update tool approval timeout:', err));

      // Agent に deny を送信
      sendToAgent(pending.machineId, {
        type: 'server:tool:approval:response',
        payload: { requestId, behavior: 'deny', message: 'タイムアウト: ユーザーが応答しませんでした' },
      });

      // 全参加者に resolved を通知（Web + Discord/Telegram のボタン無効化）
      broadcastToolApprovalToWeb(sessionId, {
        type: 'web:tool:approval:resolved',
        payload: { requestId, behavior: 'deny', projectId },
      }, pending.userId);
      resolveToolApprovalOnPlatforms(sessionId, requestId, 'deny');
    }
  }, TOOL_APPROVAL_TIMEOUT);

  // Machine から userId を取得（「常に許可」ルール保存用）
  const machine = await prisma.machine.findUnique({
    where: { id: machineId },
    select: { userId: true },
  });
  const userId = machine?.userId;

  pendingToolApprovalRequests.set(requestId, { machineId, sessionId, projectId, toolName, toolInput, isQuestion, userId, timeout });

  // DB に pending 状態で記録（永続化）
  if (projectId) {
    prisma.toolApproval.create({
      data: { sessionId, projectId, machineId, requestId, toolName, toolInput: toolInput as any, isQuestion: !!isQuestion, status: 'pending' },
    }).catch(err => console.error('Failed to save tool approval request:', err));
  }

  // teamexec/crossquery セッションの場合、発信元プロジェクトの projectId を取得
  // → 発信元タブにも承認カードを表示するため
  let originProjectId: string | undefined;
  if (sessionId.startsWith('teamexec_') || sessionId.startsWith('crossquery_')) {
    const originSession = await prisma.session.findFirst({
      where: {
        machineId: { not: machineId },
        userId: userId ?? undefined,
        status: 'active',
        AND: [{ id: { not: { startsWith: 'teamexec_' } } }, excludeTaskSessions()],
      },
      orderBy: { startedAt: 'desc' },
      select: { projectId: true },
    });
    originProjectId = originSession?.projectId;
    if (!originProjectId) {
      // 同一マシンの場合: sessionParticipants から発信元を推定
      const participants = getSessionParticipants(sessionId);
      if (participants.length > 0) {
        // 発信元マシンのプロジェクトを検索（ターゲットと異なるプロジェクト）
        const originProject = await prisma.project.findFirst({
          where: { machine: { userId: userId ?? undefined }, id: { not: projectId ?? '' } },
          select: { id: true },
        });
        originProjectId = originProject?.id;
      }
    }
  }

  // セッション参加者に承認リクエストを送信（Web + Discord/Telegram）
  // スレッド管理 cycle4: payload に sessionId を追加（同一プロジェクトの別スレッドを表示中の
  // タブに誤って承認カードが出る表示上の穴の解消。誤承認自体は requestId 一致で防止済みのため
  // 発生していなかった）。表示側（apps/web）が sessionId でゲートする対応は次サイクル。
  const approvalPayload = buildToolApprovalPromptPayload({
    requestId, toolName, toolInput, sessionId, title, description, projectId, isQuestion, originProjectId,
  });
  broadcastToolApprovalToWeb(sessionId, {
    type: 'web:tool:approval',
    payload: approvalPayload,
  }, userId);
  broadcastToolApprovalToPlatforms(sessionId, approvalPayload);

  // FCM プッシュ通知 + 通知レコード作成（モバイルアプリ用）
  if (userId && projectId) {
    // 2026-10-23 修正: 以前は `projectName` にマシン名（getMachineDisplayName）を渡していた表示バグ。
    // `projectId` は手元にあるので、プロジェクト名を正しく解決する
    const project = await prisma.project.findUnique({
      where: { id: projectId },
      select: { displayName: true, name: true },
    });
    const projectName = project?.displayName || project?.name || 'Unknown';
    sendFcmNotificationForToolApproval(userId, toolName, projectName, sessionId, projectId).catch(() => {});
    // 通知レコード作成（通知一覧用）
    const toolDesc = isQuestion ? `質問: ${(toolInput as any)?.question || toolName}` : `${toolName}`;
    // 依頼2: 通知一覧からスレッド直行できるよう対象 sessionId を記録する
    createNotification(userId, 'approval', projectId, projectName, '🔐 承認待ち', toolDesc, sessionId).catch(() => {});
  }
}

/**
 * Agent からの自動承認通知を処理し、WebUI に転送する（approveAllMode 時）
 * 応答不要の通知のみ — Approvals タブの履歴表示用
 */
async function handleToolApprovalAuto(payload: ToolApprovalAutoPayload) {
  const { machineId, sessionId, toolName, toolInput } = payload;
  // #332: status 省略時は従来どおり 'auto'（後方互換）。plan strictReadonly の deny 時は 'deny' + reason が入る
  const status = payload.status ?? 'auto';
  const reason = payload.reason;

  // セッションの projectId を取得（WebUI のタブルーティング用）
  // サイクルO1 段階0: フォールバック配信先の判定用に userId も同じクエリに相乗りさせる（新規クエリ無し）
  const session = await prisma.session.findUnique({
    where: { id: sessionId },
    select: { project: { select: { id: true } }, userId: true },
  });
  const projectId = session?.project?.id;

  // DB に auto/deny を記録（requestId なし）
  if (projectId) {
    prisma.toolApproval.create({
      data: { sessionId, projectId, machineId, toolName, toolInput: toolInput as any, status, reason, resolvedAt: new Date() },
    }).catch(err => console.error('Failed to save auto tool approval:', err));
  }

  // セッション参加者に自動承認/拒否通知を送信（Web + Discord/Telegram）
  broadcastToolApprovalToWeb(sessionId, {
    type: 'web:tool:approval:auto',
    payload: { toolName, toolInput, projectId, status, reason },
  }, session?.userId);
  // #332: Discord/Telegram への通知は従来どおり「自動承認」のみ（deny 用の文言は用意していないため、
  // deny は DB 記録 + WebUI 通知のみで足りるとして対象外。プラットフォーム関数のシグネチャは変更しない）
  if (status === 'auto') {
    broadcastToolApprovalAutoToPlatforms(sessionId, toolName, toolInput);
  }
}

/**
 * WebUI/Discord/Telegram からのツール承認応答を処理し、Agent に転送する
 * @param actorUserId 応答した人の DevRelay userId（WebUI のみ渡す。Discord/Telegram は
 *   DevRelay userId を持たないため未指定のままでよい＝従来どおり誰でも応答できる）
 * @returns 処理成功なら true、requestId が見つからなければ false
 */
export function handleToolApprovalUserResponse(
  requestId: string,
  response: { behavior: 'allow' | 'deny'; message?: string; approveAll?: boolean; alwaysAllow?: boolean; answers?: Record<string, string> },
  actorUserId?: string
): boolean {
  const pending = pendingToolApprovalRequests.get(requestId);
  if (!pending) {
    console.log(`⚠️ Unknown tool approval requestId: ${requestId}`);
    return false;
  }

  // サイクルO1 段階0（doc/org-isolation-survey.md 3-B #2）: WebUI からの応答は承認の所有者
  // （pending.userId、machine.userId から解決済み）本人のものだけを受理する。
  // pending から削除せず・Agent にも転送せず、本人がその後も正しく応答できる状態を保つ。
  const actorDecision = decideApprovalActor({
    enabled: isOrgIsolationFixesEnabled(process.env.DEVRELAY_ORG_ISOLATION_FIXES),
    pendingUserId: pending.userId,
    actorUserId,
  });
  if (actorDecision.action === 'deny') {
    console.warn(`⚠️ Tool approval response denied: actor mismatch (requestId=${requestId.substring(0, 8)}..., pendingUserId=${pending.userId?.substring(0, 8)}..., actorUserId=${actorUserId?.substring(0, 8)}...)`);
    return false;
  }

  // タイムアウト解除・Map からも削除
  clearTimeout(pending.timeout);
  pendingToolApprovalRequests.delete(requestId);

  const logSuffix = response.approveAll ? ' (approve-all)' : response.alwaysAllow ? ' (always-allow)' : '';
  const answersInfo = response.answers ? ` answers=${JSON.stringify(response.answers).substring(0, 100)}` : '';
  console.log(`🔐 Tool approval response: ${response.behavior}${logSuffix} (${requestId.substring(0, 8)}...)${answersInfo}`);
  console.log(`⏱️ [APPROVAL] user responded at ${new Date().toISOString()}, requestId=${requestId.substring(0, 8)}, behavior=${response.behavior}`);

  // DB の status を更新（pending → allow/deny）
  prisma.toolApproval.update({
    where: { requestId },
    data: { status: response.behavior, resolvedAt: new Date() },
  }).catch(err => console.error('Failed to update tool approval status:', err));

  // 「📌 常に許可」: ツールルールを生成して Agent に送信（セッションスコープ）
  const alwaysAllowRule = (response.alwaysAllow && response.behavior === 'allow')
    ? generateToolRule(pending.toolName, pending.toolInput)
    : undefined;

  if (alwaysAllowRule) {
    console.log(`📌 Generated session tool rule: "${alwaysAllowRule}"`);
  }

  // Agent に応答を転送（approveAll フラグ + alwaysAllowRule も含む）
  console.log(`⏱️ [APPROVAL] forwarding to agent: requestId=${requestId.substring(0, 8)}, machineId=${pending.machineId.substring(0, 8)}`);
  sendToAgent(pending.machineId, {
    type: 'server:tool:approval:response',
    payload: { requestId, behavior: response.behavior, message: response.message, approveAll: response.approveAll, alwaysAllowRule, answers: response.answers },
  });

  // 全参加者に resolved を通知（他のブラウザタブ + Discord/Telegram のボタン無効化）
  broadcastToolApprovalToWeb(pending.sessionId, {
    type: 'web:tool:approval:resolved',
    payload: { requestId, behavior: response.behavior, projectId: pending.projectId },
  }, pending.userId);
  resolveToolApprovalOnPlatforms(pending.sessionId, requestId, response.behavior);

  return true;
}

/**
 * 指定セッションの保留中ツール承認一覧を取得する（WS 再接続時・//connect 時の復元用）
 * メモリ Map から直接ペイロードを構築（DB round-trip 不要、DB 保存失敗時でも復元可能）
 *
 * @param requestUserId 指定すると `entry.userId` が解決済み（machine.userId が取れた）かつ
 *   不一致のエントリを除外する。`entry.userId` が未解決（極端なケース）のものは従来どおり残す
 *   （後方互換・fail-open。呼び出し元が自分の再接続復元用に使う限り、本人以外の userId が
 *   混入することはそもそも無い想定）
 */
export function getPendingToolApprovalsForSession(sessionId: string, requestUserId?: string): ToolApprovalPromptPayloadWithSession[] {
  const results: ToolApprovalPromptPayloadWithSession[] = [];
  for (const [requestId, entry] of pendingToolApprovalRequests) {
    if (entry.sessionId !== sessionId) continue;
    if (
      isOrgIsolationFixesEnabled(process.env.DEVRELAY_ORG_ISOLATION_FIXES) &&
      requestUserId &&
      entry.userId &&
      entry.userId !== requestUserId
    ) {
      continue;
    }
    results.push(buildToolApprovalPromptPayload({
      requestId,
      toolName: entry.toolName,
      toolInput: entry.toolInput,
      sessionId: entry.sessionId,
      projectId: entry.projectId,
      isQuestion: entry.isQuestion,
    }));
  }
  return results;
}

/**
 * セッションの全 Web 参加者に ServerToWebMessage を送信するヘルパー
 * 参加者が見つからない場合のフォールバック挙動は `ownerUserId` と `decideApprovalFallbackTargets()` で決める。
 *
 * サイクルO1 段階0（doc/org-isolation-survey.md 6-1）: 従来は参加者が見つからない場合、
 * 無条件で「全 Web クライアント」へブロードキャストしていた（requestId を含む承認カードが
 * 他組織・他ユーザーのタブにも届き、横取り承認が可能だった）。既定（キルスイッチ ON）では
 * セッション所有者（`ownerUserId`）の全タブにのみ限定し、所有者不明時は送らない。
 * キルスイッチ OFF のときだけ従来どおり全体へ配信する。
 */
function broadcastToolApprovalToWeb(sessionId: string, message: ServerToWebMessage, ownerUserId?: string | null) {
  const participants = getSessionParticipants(sessionId);
  const webParticipants = participants.filter(p => p.platform === 'web');

  if (webParticipants.length > 0) {
    // セッション参加者が見つかった → 対象の Web クライアントに送信
    for (const { chatId } of webParticipants) {
      const sent = sendWebRawMessage(chatId, message);
      console.log(`⏱️ [APPROVAL] broadcast to chatId=${chatId.substring(0, 20)}... sent=${sent}`);
    }
    console.log(`🔐 Tool approval broadcast: ${webParticipants.length} web participant(s) for session ${sessionId.substring(0, 8)}...`);
    return;
  }

  // 参加者なし → フォールバック。mode の決定だけが目的のため allChatIds は使わない
  // （'owner' は broadcastWebRawMessageToUser() が webClients を自前で絞り込む。'broadcast' は
  // 旧実装どおり broadcastWebRawMessage() を使う。'none' は何も送らない）。
  const plan = decideApprovalFallbackTargets({
    enabled: isOrgIsolationFixesEnabled(process.env.DEVRELAY_ORG_ISOLATION_FIXES),
    ownerUserId,
    allChatIds: [],
  });
  if (plan.mode === 'none') {
    console.warn(`⚠️ Tool approval fallback skipped: owner unknown for session ${sessionId.substring(0, 8)}... (no participants found)`);
    return;
  }
  if (plan.mode === 'broadcast') {
    const sent = broadcastWebRawMessage(message);
    console.log(`⚠️ Tool approval fallback broadcast: ${sent} web client(s) (no participants found for session ${sessionId.substring(0, 8)}...)`);
    return;
  }
  const sent = broadcastWebRawMessageToUser(ownerUserId as string, message);
  console.log(`⚠️ Tool approval fallback broadcast (owner-only): ${sent} web client(s) for session ${sessionId.substring(0, 8)}...`);
}

/**
 * セッションの Discord/Telegram 参加者にツール承認リクエストを送信する
 */
function broadcastToolApprovalToPlatforms(sessionId: string, payload: ToolApprovalPromptPayload) {
  const participants = getSessionParticipants(sessionId);
  for (const { platform, chatId } of participants) {
    if (platform === 'discord') {
      sendDiscordToolApproval(chatId, payload).catch(err =>
        console.error('Failed to send Discord tool approval:', err));
    } else if (platform === 'telegram') {
      sendTelegramToolApproval(chatId, payload).catch(err =>
        console.error('Failed to send Telegram tool approval:', err));
    }
  }
}

/**
 * セッションの Discord/Telegram 参加者にツール承認解決を通知する（ボタン/キーボード無効化）
 */
function resolveToolApprovalOnPlatforms(sessionId: string, requestId: string, behavior: 'allow' | 'deny') {
  const participants = getSessionParticipants(sessionId);
  for (const { platform } of participants) {
    if (platform === 'discord') {
      resolveDiscordToolApproval(requestId, behavior).catch(err =>
        console.error('Failed to resolve Discord tool approval:', err));
    } else if (platform === 'telegram') {
      resolveTelegramToolApproval(requestId, behavior).catch(err =>
        console.error('Failed to resolve Telegram tool approval:', err));
    }
  }
}

/**
 * Agent からの scaffold 完了応答を処理する
 * pendingScaffolds の Promise を resolve して API レスポンスに返す
 */
function handleScaffoldCreated(payload: ScaffoldCreatedPayload) {
  // requestId は `scaffold_<machineId>_<name>` 形式
  const requestId = `scaffold_${payload.machineId}_${payload.name}`;
  const pending = pendingScaffolds.get(requestId);
  if (pending) {
    clearTimeout(pending.timeout);
    pendingScaffolds.delete(requestId);
    pending.resolve({ name: payload.name, path: payload.path, ok: payload.ok, error: payload.error });
    console.log(`📦 Scaffold completed: ${payload.name} → ${payload.ok ? payload.path : payload.error}`);
  }
}

/**
 * Agent にプロジェクト雛形作成を指示し、完了を待つ
 * @param machineId 対象マシン ID
 * @param name プロジェクト名
 * @param template テンプレート名
 * @param scaffoldDir 雛形展開先ディレクトリ（任意）
 * @returns 作成結果
 */
export async function executeScaffold(
  machineId: string,
  name: string,
  template: string,
  scaffoldDir?: string
): Promise<{ name: string; path: string; ok: boolean; error?: string }> {
  const requestId = `scaffold_${machineId}_${name}`;

  return new Promise((resolve, reject) => {
    // タイムアウト: 5 分
    const timeout = setTimeout(() => {
      pendingScaffolds.delete(requestId);
      reject(new Error('Scaffold request timed out (5 minutes)'));
    }, 5 * 60 * 1000);

    pendingScaffolds.set(requestId, { resolve, reject, timeout });

    // Agent に scaffold 指示を送出
    sendToAgent(machineId, {
      type: 'server:scaffold:create',
      payload: { name, template, scaffoldDir },
    });
  });
}

/**
 * セッションの Discord/Telegram 参加者に自動承認通知を送信する
 */
function broadcastToolApprovalAutoToPlatforms(sessionId: string, toolName: string, toolInput: Record<string, unknown>) {
  const participants = getSessionParticipants(sessionId);
  for (const { platform, chatId } of participants) {
    if (platform === 'discord') {
      sendDiscordToolApprovalAuto(chatId, toolName, toolInput).catch(err =>
        console.error('Failed to send Discord auto approval:', err));
    } else if (platform === 'telegram') {
      sendTelegramToolApprovalAuto(chatId, toolName, toolInput).catch(err =>
        console.error('Failed to send Telegram auto approval:', err));
    }
  }
}

// ============================================================
// AI Screen Analysis（Terminal Mode フォールバック）
// ============================================================

/** Claude Haiku に送るシステムプロンプト */
const SCREEN_ANALYSIS_SYSTEM = `You are analyzing a Claude CLI terminal screen to determine its current state.
You will receive the terminal screen text and a context description of what happened.

Respond with JSON only (no markdown, no extra text):
{
  "state": "input_waiting" | "processing" | "completed" | "error" | "choice_prompt",
  "action": "send_enter" | "wait" | "select_option" | "retry" | "abort",
  "optionIndex": <number, only if action is "select_option", 0-indexed>,
  "reason": "<brief explanation>"
}

State descriptions:
- "input_waiting": The prompt input area is visible, waiting for user input (text may be sitting unsubmitted in the input box)
- "processing": Claude is actively generating a response (thinking dots, tool calls, streaming text)
- "completed": Claude has finished responding (prompt ready for next input, response bullets visible)
- "error": An error message is displayed
- "choice_prompt": A numbered choice prompt is shown (trust folder, tool approval, etc.)

Action descriptions:
- "send_enter": Press Enter to submit (use when text is stuck in input area)
- "wait": Do nothing, Claude is still working
- "select_option": Select a specific option (set optionIndex)
- "retry": Something went wrong, retry the operation
- "abort": Unrecoverable error, stop`;

/**
 * Agent からの画面解析リクエストを処理する
 *
 * Agent がヒューリスティックで画面状態を判定できなかった場合に呼ばれる。
 * ユーザーの Anthropic API キーで Claude Haiku を呼び出し、画面内容を解釈して
 * 構造化レスポンスを返す。
 */
async function handleScreenAnalyze(ws: WebSocket, payload: ScreenAnalyzeRequestPayload) {
  const { requestId, machineId, screenText, context } = payload;

  try {
    // machineId から userId を取得
    const machine = await prisma.machine.findUnique({
      where: { id: machineId },
      select: { userId: true },
    });
    if (!machine) {
      console.warn(`⚠️ [screen-analyze] machine not found: ${machineId}`);
      sendAnalyzeError(ws, requestId, 'Machine not found');
      return;
    }

    // Terminal AI プロバイダーを取得（ユーザー設定 → Anthropic → OpenAI の順でフォールバック）
    const providerInfo = await getApiKeyForTerminalAi(machine.userId);
    if (!providerInfo) {
      console.warn(`⚠️ [screen-analyze] no Terminal AI API key for user`);
      sendAnalyzeError(ws, requestId, 'No API key');
      return;
    }

    const userContent = `Context: ${context}\n\nTerminal screen content (last portion):\n---\n${screenText}\n---`;
    let text: string | null = null;

    if (providerInfo.provider === 'anthropic') {
      const anthropic = new Anthropic({ apiKey: providerInfo.apiKey });
      const response = await anthropic.messages.create({
        model: UTILITY_MODEL_ANTHROPIC,
        max_tokens: 256,
        system: SCREEN_ANALYSIS_SYSTEM,
        messages: [{ role: 'user', content: userContent }],
      });
      const textBlock = response.content.find(b => b.type === 'text');
      text = textBlock && 'text' in textBlock ? textBlock.text : null;
    } else if (providerInfo.provider === 'openai') {
      const openai = new OpenAI({ apiKey: providerInfo.apiKey });
      const response = await openai.chat.completions.create({
        model: 'gpt-4o-mini',
        messages: [
          { role: 'system', content: SCREEN_ANALYSIS_SYSTEM },
          { role: 'user', content: userContent },
        ],
        response_format: { type: 'json_object' },
        max_tokens: 256,
        temperature: 0.1,
      });
      text = response.choices[0]?.message?.content ?? null;
    } else if (providerInfo.provider === 'gemini') {
      // Gemini は将来対応（現時点では非対応として扱う）
      sendAnalyzeError(ws, requestId, 'Gemini not yet supported for screen analysis');
      return;
    }

    if (!text) {
      sendAnalyzeError(ws, requestId, 'Empty AI response');
      return;
    }

    // JSON パース（コードブロック wrapper 対応）
    const jsonStr = text.replace(/^```(?:json)?\s*/, '').replace(/\s*```$/, '').trim();
    const analysis: ScreenAnalysis = JSON.parse(jsonStr);

    console.log(`🧠 [screen-analyze] (${providerInfo.provider}) ${analysis.state}/${analysis.action}: ${analysis.reason}`);

    sendToAgent(ws, {
      type: 'server:screen:analyzed',
      payload: { requestId, analysis },
    });
  } catch (err) {
    console.error(`❌ [screen-analyze] error:`, err);
    sendAnalyzeError(ws, requestId, (err as Error).message);
  }
}

/** エラー時のデフォルトレスポンス（wait = 何もしない = 現行動作を維持） */
function sendAnalyzeError(ws: WebSocket, requestId: string, reason: string) {
  sendToAgent(ws, {
    type: 'server:screen:analyzed',
    payload: {
      requestId,
      analysis: { state: 'processing', action: 'wait', reason: `fallback: ${reason}` },
    },
  });
}

// ============================================================
// Response Summarization（Terminal Mode 完了時の応答要約）
// ============================================================

/** 要約用のシステムプロンプト */
const RESPONSE_SUMMARY_SYSTEM = `You are summarizing an AI assistant's response for a developer.
The response may contain code changes, analysis, plans, or build output.
Provide a concise Japanese summary (200-500 characters) that captures:
- What was done or analyzed
- Key findings or changes made
- Any action items or next steps
Keep the summary clear and actionable. Use bullet points (●) for multiple items.
Do NOT wrap in markdown code blocks. Return plain text only.`;

/**
 * Agent からの応答要約リクエストを処理する
 *
 * Terminal Mode 完了時に JSONL から抽出した最終 assistant テキストを
 * Claude Haiku で要約して返す。
 */
async function handleResponseSummarize(ws: WebSocket, payload: ResponseSummarizeRequestPayload) {
  const { requestId, machineId, assistantText } = payload;

  try {
    const machine = await prisma.machine.findUnique({
      where: { id: machineId },
      select: { userId: true },
    });
    if (!machine) {
      sendToAgent(ws, { type: 'server:response:summarized', payload: { requestId, summary: '' } });
      return;
    }

    const providerInfo = await getApiKeyForTerminalAi(machine.userId);
    if (!providerInfo) {
      sendToAgent(ws, { type: 'server:response:summarized', payload: { requestId, summary: '' } });
      return;
    }

    // テキストが長すぎる場合は先頭 + 末尾を抽出（コンテキスト節約）
    let textForSummary = assistantText;
    if (textForSummary.length > 8000) {
      textForSummary = textForSummary.slice(0, 4000) + '\n\n...(中略)...\n\n' + textForSummary.slice(-4000);
    }

    let summary = '';

    if (providerInfo.provider === 'anthropic') {
      const anthropic = new Anthropic({ apiKey: providerInfo.apiKey });
      const response = await anthropic.messages.create({
        model: UTILITY_MODEL_ANTHROPIC,
        max_tokens: 512,
        system: RESPONSE_SUMMARY_SYSTEM,
        messages: [{ role: 'user', content: textForSummary }],
      });
      const textBlock = response.content.find(b => b.type === 'text');
      summary = textBlock && 'text' in textBlock ? textBlock.text.trim() : '';
    } else if (providerInfo.provider === 'openai') {
      const openai = new OpenAI({ apiKey: providerInfo.apiKey });
      const response = await openai.chat.completions.create({
        model: 'gpt-4o-mini',
        messages: [
          { role: 'system', content: RESPONSE_SUMMARY_SYSTEM },
          { role: 'user', content: textForSummary },
        ],
        max_tokens: 512,
        temperature: 0.3,
      });
      summary = response.choices[0]?.message?.content?.trim() ?? '';
    }

    console.log(`📝 [response-summarize] (${providerInfo.provider}) summary: ${summary.slice(0, 80)}...`);

    sendToAgent(ws, {
      type: 'server:response:summarized',
      payload: { requestId, summary },
    });
  } catch (err) {
    console.error(`❌ [response-summarize] error:`, err);
    sendToAgent(ws, { type: 'server:response:summarized', payload: { requestId, summary: '' } });
  }
}
