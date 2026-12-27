import crypto from 'crypto';
import type { UserCommand, UserContext, Platform, FileAttachment, AiTool, ModelSelectableAiTool, Language, ChatMessageKey } from '@devrelay/shared';
import { STATUS_EMOJI, AI_TOOL_NAMES, AI_MODEL_CATALOG, isModelSelectableAiTool, isUnsafeModelId, DEFAULT_CHAT_LANGUAGE, isLanguage, tChat, W_COMMAND_PROMPT_PREFIXES, getHandoverPrompt } from '@devrelay/shared';
import { Machine, Project, Session, Message } from '@prisma/client';
import { prisma } from '../db/client.js';
import {
  getConnectedMachines,
  getMachine,
  startSession as startAgentSession,
  sendPromptToAgent,
  endSession as endAgentSession,
  clearConversation,
  execConversation,
  applyAgreement,
  getAiToolList,
  switchAiTool,
  isAgentRestarted,
  clearAgentRestarted,
  cancelAiProcess,
  checkAgentVersion,
  updateAgent,
  executeCrossProjectExec,
  isAgentConnected,
  startClaudeLogin,
  submitClaudeLoginCode,
  cancelClaudeLogin,
  agentHasCapability,
  runHandoverTurn,
  applyHandoverOnAgent,
} from './agent-manager.js';
import { getMachineBusyState } from './auto-updater.js';
import { decideClearDispatch } from './thread-clear-guard.js';
import {
  createSession,
  addParticipant,
  removeParticipant,
  endSession,
  getRecentSessions,
  getSessionMessages,
  startProgressTracking,
  stopProgressTracking,
  sendMessage,
  getActiveSessions,
  resolveScopeOptionsForSession,
  touchSessionActivity,
  isSessionRunning,
} from './session-manager.js';
import { decideConnectTarget, resolvePreferredThreadId } from './thread-routing.js';
import { decideSessionReactivation, decideEndedRevival } from './thread-reestablish.js';
import { getHelpText } from './command-parser.js';
import { sanitizeAiAnswer } from './progress-markers.js';
import {
  isThreadHandoverEnabled,
  selectHandoverCandidates,
  handoverThreadLabel,
  canReuseHandoverDoc,
  buildHandoverDocument,
  buildHandoverStamp,
  isValidHandoverStamp,
  buildHandoverFileName,
  formatHandoverCreated,
  buildHandoverPreview,
  extractHandoverTitle,
  HANDOVER_TURN_TIMEOUT_MS,
  HANDOVER_APPLY_TIMEOUT_MS,
  type HandoverThreadRow,
} from './thread-handover-rules.js';
import { createLinkCode } from './platform-link.js';
import { processMessageFilesEmbedding } from './embedding-service.js';
import { getUserSetting, setUserSetting, SettingKeys, modelSettingKey } from './user-settings.js';
import { resolveOrgAiContext, decideEffectiveModel, isAiSettingLocked, isOrgProviderControlEnabled, isOrgAiProviderKey } from './org-ai-defaults.js';
import { checkCommandPermission, hasIpRestriction } from './org-control.js';
import { resolvePermissionPolicy } from './permission-policy.js';
import { decideUpdateAction, decideUpdateFlow } from './agent-update-decision.js';
import { isUpdateBusyGuardEnabled, decideManualUpdate, resolveDeferredBusyMessage, formatBusyReason } from './update-busy-rules.js';
import { fenceHumanText, validateHumanTextLength, neutralizeHumanInputTag, fenceIfHuman, buildHumanTextMeta } from './human-text-fence.js';
import { isChatCtxPerUserEnabled, reconcileUserContext } from './chat-context-rules.js';
import { listCrossTeamAskCandidateProjects } from './cross-team-authz.js';
import { matchCrossTargetCandidates } from './cross-target-name-match.js';
import {
  createTestflightService,
  listTestflightServices,
  removeTestflightService,
  copyTestflightService,
  getTestflightServiceInfo,
  isTestflightEnabled,
} from './testflight-manager.js';
import { evaluateProjectOwnership } from './thread-api-guard.js';
import { buildEphemeralSessionIdExclusion, excludeTaskSessions } from './thread-scope.js';
import { runCrossProjectAsk } from './cross-ask-runner.js';
import { isProjectAiEnabled, decideNewThreadAi, decideAiSwitchScope } from './project-ai-rules.js';
import { isProjectModelEnabled, decideScopedModel, resolvePinValue } from './project-model-rules.js';
import { isCrossAskResetEnabled } from './cross-team-guard.js';
import { resetCrossAskMemory } from './cross-ask-reset.js';
import { REVIEW_QUESTION_MAX_LENGTH, buildReviewQuestion, buildReconsiderPrompt, buildReviewStoredMessage } from './review-prompt.js';
import { beginReviewRun, endReviewRun, getReviewRunPhase, setReviewRunPhase } from './review-run-state.js';

// User context storage (in-memory, keyed by chatId for channel-based sessions)
// This allows different channels to have different active sessions
const userContexts = new Map<string, UserContext>();

// x コマンドの連続確認用: チャンネルごとに前回のコマンドが clear だったかを記録
const pendingClear = new Set<string>();

// u コマンドの連続確認用: チャンネルごとに前回のコマンドが update だったかを記録
const pendingUpdate = new Set<string>();

// w コマンド判定用プロンプトプレフィックス（JA/EN の2要素）
// packages/shared/src/i18n.ts の W_COMMAND_PROMPT_PREFIXES から取得することで、
// プロンプト文面を変更しても判定側が自動追従し、同期漏れ（#90, #304 の再発）を防ぐ。
// #316: 言語対応により JA/EN どちらの言語で実行された `w` も判定できるよう2要素になった。
const [W_PROMPT_PREFIX_JA, W_PROMPT_PREFIX_EN] = W_COMMAND_PROMPT_PREFIXES;

/**
 * #334: チャット `e,<指示>`（ゲート②）の長さ上限（string.length = UTF-16 コードユニット数基準）。
 * 超過時は切り詰めず明示エラーで拒否する（静かなフォールバック禁止、#325）。
 */
const EXEC_INSTRUCTION_MAX_LENGTH = 4000;

/**
 * #335: ゲート⑤ ask <project>: <question> の長さ上限（string.length = UTF-16 コードユニット数基準）。
 * ② と同じ 4,000（チャット由来の自由テキストのため）。超過時は切り詰めず明示エラーで拒否する。
 */
const ASK_QUESTION_MAX_LENGTH = 4000;

/**
 * #335: ゲート⑥ teamexec <project>: <instruction> の長さ上限（string.length 基準）。
 * ② と同じ 4,000。`e,<指示>` の teamexec 転送（F3）にもこの上限が適用される。
 */
const TEAMEXEC_INSTRUCTION_MAX_LENGTH = 4000;

/**
 * context から DB の User.id を解決する
 * web プラットフォームでは userId が既に DB User.id のためそのまま返す
 * Discord/Telegram では PlatformLink 経由で解決
 */
async function resolveDbUserId(context: UserContext): Promise<string | null> {
  if (context.platform === 'web') return context.userId;
  // #Phase0-3: platformUserId だけで検索すると、別プラットフォームの同一文字列の
  // platformUserId を取り違える余地がある（PlatformLink は @@unique([platform, platformUserId])
  // で platform 込みで一意なため、findUnique で platform も条件に含める）。
  const link = await prisma.platformLink.findUnique({
    where: { platform_platformUserId: { platform: context.platform, platformUserId: context.userId } },
    select: { userId: true, linkedAt: true }
  });
  return link?.linkedAt ? link.userId : null;
}

/**
 * context から DB の User を取得または作成する
 * web プラットフォームでは userId が DB User.id のため直接取得
 * Discord/Telegram では PlatformLink 経由で取得/作成
 */
async function resolveOrCreateUser(context: UserContext) {
  if (context.platform === 'web') {
    return prisma.user.findUnique({ where: { id: context.userId } });
  }
  // #Phase0-3: resolveDbUserId と同じ理由で platform も条件に含める
  let user = await prisma.user.findFirst({
    where: { platformLinks: { some: { platform: context.platform, platformUserId: context.userId } } }
  });
  if (!user) {
    user = await prisma.user.create({
      data: {
        platformLinks: {
          create: {
            platform: context.platform,
            platformUserId: context.userId,
            chatId: context.chatId
          }
        }
      }
    });
  }
  return user;
}

/**
 * #316: チャット表示言語を UserSettings.language から解決する。
 * 未リンク（Discord/Telegram の PlatformLink 未解決）・未設定時は DEFAULT_CHAT_LANGUAGE（'ja'）。
 * WebUI の既定 'en' とは非対称: 設定を一度も触っていない既存ユーザーのチャットが
 * 突然英語化するのを防ぐため。
 */
async function resolveChatLanguage(context: UserContext): Promise<Language> {
  const dbUserId = await resolveDbUserId(context);
  if (!dbUserId) return DEFAULT_CHAT_LANGUAGE;
  const stored = await getUserSetting(dbUserId, SettingKeys.LANGUAGE);
  return isLanguage(stored) ? stored : DEFAULT_CHAT_LANGUAGE;
}

export async function getUserContext(userId: string, platform: Platform, chatId: string): Promise<UserContext> {
  // Key by chatId to allow different sessions per channel
  const key = `${platform}:${chatId}`;
  let context = userContexts.get(key);

  if (!context) {
    // Load session info from ChannelSession (per-channel, not per-user)
    const channelSession = await prisma.channelSession.findUnique({
      where: { platform_chatId: { platform, chatId } }
    });

    context = {
      userId,
      platform,
      chatId,
      lastProjectId: channelSession?.lastProjectId ?? undefined,
      // Restore currentSessionId and currentMachineId after server restart
      currentSessionId: channelSession?.currentSessionId ?? undefined,
      currentMachineId: channelSession?.currentMachineId ?? undefined
    };
    userContexts.set(key, context);
  } else if (isChatCtxPerUserEnabled(process.env.DEVRELAY_CHAT_CTX_PER_USER)) {
    // Phase 0-2: 共有チャンネルで発言者が変わった場合、前の発言者の接続状態を
    // 引き継がないよう再解決する（詳細は chat-context-rules.ts のコメント参照）
    const reconciled = reconcileUserContext(context, userId);
    if (reconciled) {
      context = reconciled;
      userContexts.set(key, context);
    }
  }

  // #316: 言語設定は毎回軽量に再解決する（WebUI で切り替えた直後のメッセージから反映させるため）
  context.language = await resolveChatLanguage(context);

  return context;
}

export async function updateUserContext(userId: string, platform: Platform, chatId: string, updates: Partial<UserContext>) {
  const key = `${platform}:${chatId}`;
  const context = userContexts.get(key);
  if (context) {
    Object.assign(context, updates);

    // Persist session info to ChannelSession (per-channel, not per-user)
    const dbUpdates: Record<string, string | null> = {};
    if ('lastProjectId' in updates) {
      dbUpdates.lastProjectId = updates.lastProjectId ?? null;
    }
    if ('currentSessionId' in updates) {
      dbUpdates.currentSessionId = updates.currentSessionId ?? null;
    }
    if ('currentMachineId' in updates) {
      dbUpdates.currentMachineId = updates.currentMachineId ?? null;
    }

    if (Object.keys(dbUpdates).length > 0) {
      await prisma.channelSession.upsert({
        where: { platform_chatId: { platform, chatId } },
        update: dbUpdates,
        create: {
          platform,
          chatId,
          ...dbUpdates
        }
      });
    }
  }
}

// Missed messages from Discord (messages between last mention and current mention)
export interface MissedMessage {
  role: 'user' | 'assistant';
  content: string;
  timestamp: Date;
}

export async function executeCommand(
  command: UserCommand,
  context: UserContext,
  files?: FileAttachment[],
  missedMessages?: MissedMessage[]
): Promise<string> {
  // #316: チャット表示言語（getUserContext で毎回再解決済み。念のためデフォルトへフォールバック）
  const lang: Language = context.language ?? DEFAULT_CHAT_LANGUAGE;

  // エンタープライズ統制ゲート（#268）: 組織の member はマネージャーが1人以上割り当てられるまでコマンド発行不可。
  // 組織未所属・admin・manager は素通し。Discord/Telegram の未リンクユーザーは User 特定不可のため従来どおり素通し。
  const dbUserId = await resolveDbUserId(context);
  if (dbUserId) {
    const permission = await checkCommandPermission(dbUserId);
    if (!permission.allowed) {
      return permission.reason ?? tChat(lang, 'security.permissionDenied');
    }
    // 組織 IP アクセス制限（#285）: Discord/Telegram など IP 判定不能な経路は、
    // IP 制限が有効な組織のユーザーをブロックする（抜け穴防止）。
    // web 経路は authenticate() で request.ip をチェック済みのためここでは対象外。
    if (context.platform !== 'web' && (await hasIpRestriction(dbUserId))) {
      return tChat(lang, 'security.ipRestricted');
    }
  }

  // clear/update 以外のコマンドが来たら確認状態をリセット
  const chatKey = `${context.platform}:${context.chatId}`;
  if (command.type !== 'clear') {
    pendingClear.delete(chatKey);
  }
  if (command.type !== 'update') {
    pendingUpdate.delete(chatKey);
  }

  switch (command.type) {
    case 'machine:list':
      return handleMachineList(context);

    case 'project:list':
      return handleProjectList(context);

    case 'select':
      return handleSelect(command.number, context, command.scope);

    case 'status':
      return handleStatus(context);

    case 'recent':
      return handleRecent(context);

    case 'review':
      return handleReview(context);

    case 'continue':
      return handleContinue(context);

    case 'clear':
      return handleClear(context);

    case 'exec':
      return handleExec(context, command.prompt, command.promptOrigin);

    case 'link':
      return handleLink(context);

    case 'agreement':
      return handleAgreement(context);

    case 'session':
      return handleSession(context);

    case 'build':
      return handleBuild(context);

    case 'log':
      return handleLog(context, command.count);

    case 'summary':
      return handleSummary(context, command.period);

    case 'kill':
      return handleKill(context);

    case 'update':
      return handleUpdate(context, command.force ?? false);

    case 'quit':
      return handleQuit(context);

    case 'help':
      return getHelpText(lang, { platform: context.platform });

    case 'ai:list':
      return handleAiList(context, command.scope);

    case 'ai:switch':
      return handleAiSwitch(context, command.tool, command.scope);

    case 'handover:make':
      return handleHandoverMake(context);

    case 'handover:list':
      return handleHandoverList(context);

    case 'handover:pick':
      return handleHandoverPick(command.number, context);

    case 'model:list':
      return handleModelList(context, command.tool, command.scope);

    case 'model:set':
      return handleModelSet(context, command.target, command.model, command.tool, command.legacy);

    case 'model:pin':
      return handleModelPin(context, command.scope, command.value);

    case 'ai:prompt':
      return handleAiPrompt(context, command.text, files, missedMessages);

    case 'testflight':
      return handleTestflight(context, command);

    case 'ask:member':
      return handleAskMember(context, command.targetProject, command.question);

    case 'ask:reset':
      return handleAskReset(context, command.targetProject);

    case 'teamexec:member':
      return handleTeamExec(context, command.targetProject, command.instruction);

    case 'disconnect':
      return handleDisconnectRemote(context);

    case 'login':
      return handleLogin(context);

    case 'login:code':
      return handleLoginCode(context, command.code);

    case 'login:cancel':
      return handleLoginCancel(context);

    default:
      return tChat(lang, 'common.unknownCommand');
  }
}

// -----------------------------------------------------------------------------
// Command Handlers
// -----------------------------------------------------------------------------

async function handleMachineList(context: UserContext): Promise<string> {
  const lang: Language = context.language ?? DEFAULT_CHAT_LANGUAGE;
  // DB の User.id を解決（web: 直接、Discord/Telegram: PlatformLink 経由）
  const dbUserId = await resolveDbUserId(context);

  if (!dbUserId) {
    return tChat(lang, 'machine.notLinked');
  }

  // Get machines for the user
  const machines = await prisma.machine.findMany({
    where: { userId: dbUserId, deletedAt: null }
  });

  if (machines.length === 0) {
    return tChat(lang, 'machine.empty');
  }

  const list = machines.map((m: Machine & { status: string; displayName: string | null }, i: number) => {
    const emoji = m.status === 'online' ? STATUS_EMOJI.online : STATUS_EMOJI.offline;
    const displayName = m.displayName ?? m.name;
    return `${i + 1}. ${displayName} ${emoji}`;
  }).join('\n');

  // Update context
  await updateUserContext(context.userId, context.platform, context.chatId, {
    lastListType: 'machine',
    lastListItems: machines.map((m: Machine) => m.id)
  });

  return tChat(lang, 'machine.listHeader', { list });
}

async function handleProjectList(context: UserContext): Promise<string> {
  const lang: Language = context.language ?? DEFAULT_CHAT_LANGUAGE;
  if (!context.currentMachineId) {
    return tChat(lang, 'common.agentNotConnected');
  }

  // 既存の権限昇格の穴の修正（Phase C 前提）: 従来は machineId だけで絞っており、
  // context.currentMachineId が他人のマシンを指していれば他人のプロジェクト名を
  // 全列挙できてしまっていた。dbUserId が解決できない（未リンク）場合も一覧を返さない。
  const dbUserId = await resolveDbUserId(context);
  if (!dbUserId) {
    return tChat(lang, 'common.agentNotConnected');
  }

  const projects = await prisma.project.findMany({
    where: { machineId: context.currentMachineId, deletedAt: null, machine: { userId: dbUserId } }
  });

  if (projects.length === 0) {
    return tChat(lang, 'project.empty');
  }

  const list = projects.map((p: Project, i: number) => {
    return `${i + 1}. ${p.name}`;
  }).join('\n');

  await updateUserContext(context.userId, context.platform, context.chatId, {
    lastListType: 'project',
    lastListItems: projects.map((p: Project) => p.id)
  });

  // currentMachineName は既に displayName ?? name が設定されている
  return tChat(lang, 'project.listHeader', { machine: context.currentMachineName ?? '', list });
}

async function handleSelect(number: number, context: UserContext, scope?: 'project' | 'thread'): Promise<string> {
  const lang: Language = context.language ?? DEFAULT_CHAT_LANGUAGE;
  const items = context.lastListItems;
  const listType = context.lastListType;

  if (!items || !listType) {
    return tChat(lang, 'select.noList');
  }

  const index = number - 1;
  if (index < 0 || index >= items.length) {
    return tChat(lang, 'select.outOfRange', { number, max: items.length });
  }

  const selectedId = items[index];

  if (listType === 'model' || listType === 'model:thread') {
    // 直前が `l` の一覧でも、`a <番号>`（scope 付き）は AI の選択として扱う
    if (scope) return handleAiSwitchByNumber(context, number, scope);
    return handleModelPin(context, listType === 'model' ? 'project' : 'thread', selectedId);
  }

  if (listType === 'machine') {
    return handleMachineConnect(selectedId, context);
  } else if (listType === 'project') {
    return handleProjectConnect(selectedId, context);
  } else if (listType === 'recent') {
    return handleRecentConnect(selectedId, context);
  } else if (listType === 'ai' || listType === 'ai:thread') {
    // プロジェクト AI 選択サイクル（2026-12-06、追補 2026-12-07）: コマンド自身の scope を
    // lastListType より常に優先する。`a!` の後に `a <number>`（scope:'project'）の短縮形を
    // 使っても、直前の `a!` が残した lastListType='ai:thread' に引きずられてスレッド限定の
    // ままになってしまうバグがあったため（`a <number>`/`a! <number>` は常に scope を明示し、
    // 裸の番号だけが lastListType にフォールバックする設計に変更）。
    const effectiveScope: 'thread' | undefined =
      scope === 'thread' ? 'thread'
      : scope === 'project' ? undefined
      : listType === 'ai:thread' ? 'thread'
      : undefined;
    return handleAiSwitch(context, selectedId, effectiveScope);
  } else if (listType === 'handover') {
    return performHandover(context, selectedId);
  }

  return tChat(lang, 'select.unknown');
}

async function handleMachineConnect(machineId: string, context: UserContext): Promise<string> {
  const lang: Language = context.language ?? DEFAULT_CHAT_LANGUAGE;
  // 既存の権限昇格の穴の修正（Phase C 前提）: userId を where に含め、他人のマシンへは
  // 「見つからない」として扱う（存在有無を漏らさない 404 規約と同じ思想）。
  const dbUserId = await resolveDbUserId(context);
  const machine = dbUserId
    ? await prisma.machine.findFirst({ where: { id: machineId, deletedAt: null, userId: dbUserId } })
    : null;

  if (!machine) {
    return tChat(lang, 'machine.notFound');
  }

  const machineDisplayName = machine.displayName ?? machine.name;

  if (machine.status !== 'online') {
    return tChat(lang, 'machine.offline', { name: machineDisplayName });
  }

  await updateUserContext(context.userId, context.platform, context.chatId, {
    currentMachineId: machine.id,
    currentMachineName: machineDisplayName,
    lastListType: undefined,
    lastListItems: undefined
  });

  return tChat(lang, 'machine.connected', { name: machineDisplayName });
}

export async function handleProjectConnect(
  projectId: string,
  context: UserContext,
  explicitSessionId?: string | null
): Promise<string> {
  const lang: Language = context.language ?? DEFAULT_CHAT_LANGUAGE;
  const project = await prisma.project.findUnique({
    where: { id: projectId },
    include: { machine: true }
  });

  // Get or create user
  const user = await resolveOrCreateUser(context);
  if (!user) {
    return tChat(lang, 'project.userInfoFailed');
  }

  // 既存の権限昇格の穴の修正（Phase C 前提）: 所有者チェック（evaluateProjectOwnership、
  // thread-api-guard.ts の既存純関数を再利用）。他人のプロジェクトは「存在しない」場合と
  // 同一文言を返す（404 規約のチャット版。project.machine.userId !== user.id を自前で
  // 書かないこと — 同ファイルの警告コメント参照）。
  const ownership = evaluateProjectOwnership({ project, requestUserId: user.id });
  if (!ownership.ok || !project) {
    return tChat(lang, 'project.notFound');
  }

  // 既存のアクティブセッション（＝スレッド）を検索（同一ユーザー・同一プロジェクト・同一マシン）。
  // スレッド管理 cycle1: `//connect` の互換仕様は「active な最新スレッドがあれば再利用、無ければ新規作成」
  // （spec §3.2）。1 プロジェクトに複数 active スレッドが存在しうる前提のため、
  // findFirst の startedAt 降順ではなく decideConnectTarget（lastActiveAt 優先、無ければ startedAt）で
  // 「最新に活動したスレッド」を選ぶ。
  let sessionId: string;
  let isResumed = false;

  // G-12（サイクルG）: `buildEphemeralSessionIdExclusion()` で crossquery_/teamexec_/askdesc_/raw_ を
  // 除外する。これが無いと、他ユーザーからのクロス ask で作られた実行中の `crossquery_` セッション
  // （userId は宛先マシン所有者 = この関数の呼び出し元ユーザーと同一）を、所有者が自分のプロジェクトへ
  // `//connect` した際に誤って「再利用対象のスレッド」として拾ってしまう（`document-api.ts:764` 等の
  // 既存の見本と同じ理由）。
  const activeSessions = await prisma.session.findMany({
    where: {
      userId: user.id,
      projectId: project.id,
      machineId: project.machineId,
      status: 'active',
      ...buildEphemeralSessionIdExclusion(),
    },
  });
  // スレッド管理 cycle4: `explicitSessionId`（呼び出し側が対象を確定できている場合）優先、
  // 次点で `context.currentSessionId`（このタブが直前に開いていたスレッド）を使う。
  // これにより「//connect でプロジェクトタブへ戻ると常に最新スレッドに強制的に切り替わる」
  // 問題を解消する（doc/devlog/2026-09-10_013311.md 引き継ぎ#3）。
  // `activeSessions`（同一ユーザー・同一プロジェクトの候補）に含まれない ID が渡されても
  // `decideConnectTarget()` が自動的に最新スレッドへフォールバックするため安全（誤配送なし）。
  const preferredThreadId = resolvePreferredThreadId({
    explicitSessionId,
    contextSessionId: context.currentSessionId,
  });
  const connectTarget = decideConnectTarget({ candidates: activeSessions, explicitSessionId: preferredThreadId });

  // #307: このプロジェクトで直近使っていた AI ツールを引き継ぐための単一情報源。
  // active セッションがあればその aiTool、無ければ status を問わず直近セッションの aiTool、
  // それも無ければ project.defaultAi にフォールバックする。
  // これをやらないと Agent 切断→再接続のたびに `a` で選んだツールが project.defaultAi に巻き戻る。
  let effectiveAi: string;

  if (connectTarget.action === 'reuse') {
    sessionId = connectTarget.thread.id;
    isResumed = true;
    effectiveAi = connectTarget.thread.aiTool;
  } else {
    // スレッド管理 サイクル6（事象3対策）: active 候補が無い場合でも、このタブが直前に見ていた
    // スレッド（preferredThreadId）が ended になっているだけなら新規作成せず復活させる。
    // Agent オフライン中に clearSessionsForMachine() で全セッションが ended になった直後の
    // //connect が「候補ゼロ→新規 Session 作成→Agent オフラインで起動失敗→空 ended セッションが
    // 増殖する」というバグの直接原因だったため。「最新の ended」ではなく preferredThreadId に
    // ちょうど一致する ended のみを復活対象にする（decideEndedRevival 参照。24h アイドルスイープの
    // 対象になっている無関係な古い ended スレッドまで復活させないための制約）。
    // 「(無題)」大量発生の根治 サイクルC（案3-1a）: 従来は preferredThreadId が無ければ
    // ended 候補のクエリ自体をスキップしていたが、「Agent オフライン時のみ直近の ended を
    // 復活させる」緩和（decideEndedRevival の②）を通すため、ended 候補は preferredThreadId の
    // 有無に関わらず取得する。オンライン経路（machineOnline!==false）は decideEndedRevival の
    // ②判定に到達しないため、クエリ発行の有無こそ変わるが復活可否の判定結果は
    // 69bcd3e と数学的に同一（オンライン経路には副作用ゼロ）。
    let revivedSessionId: string | null = null;
    // G-12（サイクルG）: ended 復活候補にも同じ除外を入れる。クロス ask の一時セッションは
    // `cross-ask-runner.ts`/`document-api.ts` 側で completed/failed のたびに `ended` へ更新される
    // ため（監査ログ用途）、除外しないと「直近アクティブだった ended」の復活候補（②）として
    // 拾われ得る。
    const endedSessions = await prisma.session.findMany({
      where: {
        userId: user.id,
        projectId: project.id,
        machineId: project.machineId,
        status: 'ended',
        ...buildEphemeralSessionIdExclusion(),
      },
      select: { id: true },
      // 「直近アクティブだった ended」を②の候補にするための並び。①（preferredThreadId 一致）が
      // 優先されるため、オンライン経路ではこの orderBy の結果は一切参照されない。
      orderBy: { lastActiveAt: { sort: 'desc', nulls: 'last' } },
    });
    // `api.ts` の `machineOnline` 導出（`connectedAgents.has(machineId)`）と同じ意味論。
    // オフライン判定はここでは `Machine.status` も併せて見る（切断直後の反映ラグ対策）。
    const machineOnline = project.machine.status === 'online' && isAgentConnected(project.machineId);
    const revival = decideEndedRevival({
      preferredThreadId,
      endedCandidateIds: endedSessions.map((s) => s.id),
      machineOnline,
      mostRecentEndedId: endedSessions[0]?.id ?? null,
    });
    if (revival.action === 'revive') revivedSessionId = revival.sessionId;

    if (revivedSessionId) {
      // reuse と同じ扱い: isResumed=true にすることで startAgentSession はここでは呼ばない。
      // Agent 側の sessionInfoMap にこのセッションが無くても、次のプロンプト送信時に
      // Agent 側の自己修復（未知 sessionId の自動初期化）または本関数と対になる
      // handleAiPrompt/handleExec の Fix A 再確立ブロック（isAgentRestarted）が遅延初期化する。
      const revived = await prisma.session.update({
        where: { id: revivedSessionId },
        data: { status: 'active', endedAt: null },
      });
      sessionId = revived.id;
      isResumed = true;
      effectiveAi = revived.aiTool;
    } else {
      // プロジェクト AI 選択サイクル（2026-12-06）: 新スレッドの AI は `decideNewThreadAi()` が
      // 単一情報源（既定ではプロジェクトの既定 AI = Project.defaultAi。キルスイッチ OFF 時のみ
      // 従来どおり直近スレッドの aiTool を優先する）。`POST /api/threads`・MCP の各経路と
      // 決め方を揃えるための変更（#307 時点ではこの経路だけが継承ロジックを持っていた）。
      const lastSession = await prisma.session.findFirst({
        where: {
          userId: user.id,
          projectId: project.id,
          machineId: project.machineId,
          // タスク（定期実行）の会話には接続しない
          ...excludeTaskSessions(),
        },
        orderBy: { startedAt: 'desc' },
      });
      effectiveAi = decideNewThreadAi({
        projectDefaultAi: project.defaultAi,
        lastSessionAiTool: lastSession?.aiTool ?? null,
        enabled: isProjectAiEnabled(process.env.DEVRELAY_PROJECT_AI),
      }).aiTool;

      sessionId = await createSession(
        user.id,
        project.machineId,
        project.id,
        effectiveAi,
        { origin: 'interactive' }
      );
    }
  }

  // 前のセッションのクリーンアップ
  // Web クライアントは複数タブで複数セッションに同時参加するため、
  // 旧セッションの進捗トラッカー・参加者を維持する（タブ切り替え時に進捗が消えない）
  if (context.currentSessionId && context.currentSessionId !== sessionId) {
    if (context.platform !== 'web') {
      stopProgressTracking(context.currentSessionId);
      removeParticipant(context.currentSessionId, context.platform, context.chatId);
    }
  }

  // Add participant
  addParticipant(sessionId, context.platform, context.chatId);

  // 新規セッションのみ Agent に通知（再利用時は Agent 側で既に活性化済み）
  if (!isResumed) {
    // スレッド管理 cycle1: このスレッドの agentScopeId（キルスイッチ OFF・従来スレッドなら undefined）を
    // agent へ送る。resolveOutboundAgentScopeId がバックフィル禁止の唯一の実装点。
    const { agentScopeId } = await resolveScopeOptionsForSession(sessionId);
    await startAgentSession(
      project.machineId,
      sessionId,
      project.name,
      project.path,
      effectiveAi as any,
      agentScopeId
    );
    // Agent 再起動フラグをクリア（handleProjectConnect でセッションを開始済みのため、
    // handleAiPrompt / handleExec での二重セッション作成を防止）
    clearAgentRestarted(project.machineId);
  }

  // 表示名は displayName があればそちらを使用
  const projectMachineDisplayName = project.machine.displayName ?? project.machine.name;

  await updateUserContext(context.userId, context.platform, context.chatId, {
    currentSessionId: sessionId,
    currentProjectName: project.name,
    currentMachineId: project.machineId,
    currentMachineName: projectMachineDisplayName,
    lastProjectId: project.id,  // 再接続用に保存
    lastListType: undefined,
    lastListItems: undefined
  });

  const aiName = AI_TOOL_NAMES[effectiveAi] || effectiveAi;
  if (isResumed) {
    return tChat(lang, 'continue.reconnected', { project: project.name, ai: aiName });
  }
  return tChat(lang, 'continue.connected', { project: project.name, ai: aiName });
}

/**
 * スレッド管理 cycle1: REST 経由でチャット(chatId)の current スレッドを切り替える。
 * `updateUserContext()`（メモリ+DB 両方）と `addParticipant()`（配送用 participant リスト）を
 * 必ず両方経由して更新する（`getUserContext()` のインメモリキャッシュが実質の正のため、
 * prisma を直接叩くとメモリ側が stale になる）。
 * ended スレッドへの切替は active に再活性化する（承認条件）。
 * 他セッションからの participant 除去は web では行わない
 * （1 chatId = 複数プロジェクト擬似タブに意図的に同時参加するため）。
 */
export interface SwitchChatToThreadInput {
  userId: string;
  platform: Platform;
  chatId: string;
  sessionId: string;
}

export interface SwitchChatToThreadResult {
  projectId: string;
  projectName: string;
  machineId: string;
  machineDisplayName: string;
  title: string | null;
  agentScopeId: string | null;
}

export async function switchChatToThread(input: SwitchChatToThreadInput): Promise<SwitchChatToThreadResult> {
  const { userId, platform, chatId, sessionId } = input;

  const session = await prisma.session.findUnique({
    where: { id: sessionId },
    include: { project: true, machine: true },
  });
  if (!session || session.userId !== userId) {
    throw new Error('Session not found');
  }

  // ended スレッドへの切替は active に再活性化する（承認条件）
  if (session.status === 'ended') {
    await prisma.session.update({ where: { id: sessionId }, data: { status: 'active' } });
  }

  const context = await getUserContext(userId, platform, chatId);
  if (context.currentSessionId && context.currentSessionId !== sessionId && platform !== 'web') {
    stopProgressTracking(context.currentSessionId);
    removeParticipant(context.currentSessionId, platform, chatId);
  }

  addParticipant(sessionId, platform, chatId);

  const machineDisplayName = session.machine.displayName ?? session.machine.name;
  await updateUserContext(userId, platform, chatId, {
    currentSessionId: sessionId,
    currentProjectName: session.project.name,
    currentMachineId: session.machineId,
    currentMachineName: machineDisplayName,
    lastProjectId: session.projectId,
  });

  return {
    projectId: session.projectId,
    projectName: session.project.name,
    machineId: session.machineId,
    machineDisplayName,
    title: session.title,
    agentScopeId: session.agentScopeId,
  };
}

async function handleRecentConnect(sessionId: string, context: UserContext): Promise<string> {
  const lang: Language = context.language ?? DEFAULT_CHAT_LANGUAGE;
  const session = await prisma.session.findUnique({
    where: { id: sessionId },
    include: { machine: true, project: true }
  });

  if (!session) {
    return tChat(lang, 'common.sessionNotFound');
  }

  // Connect to the same machine/project（displayName があればそちらを使用）
  const recentMachineDisplayName = session.machine.displayName ?? session.machine.name;
  await updateUserContext(context.userId, context.platform, context.chatId, {
    currentMachineId: session.machineId,
    currentMachineName: recentMachineDisplayName
  });

  // スレッド管理 cycle4: 「最近使ったスレッドに戻る」操作なので、対象スレッドを明示指定する
  // （指定しないと `handleProjectConnect` が最新 active スレッドを選んでしまい、
  // ユーザーが選んだ `session` とは別のスレッドに接続してしまう）。
  return handleProjectConnect(session.projectId, context, sessionId);
}

async function handleStatus(context: UserContext): Promise<string> {
  const lang: Language = context.language ?? DEFAULT_CHAT_LANGUAGE;
  if (!context.currentMachineId) {
    return tChat(lang, 'status.notConnected');
  }

  const parts = [`📊 **${lang === 'en' ? 'Status' : 'ステータス'}**`];
  parts.push(`├── Agent: ${context.currentMachineName}`);

  if (context.currentProjectName) {
    parts.push(`├── Project: ${context.currentProjectName}`);
    parts.push(`└── Ready: ✅`);
  } else {
    parts.push(lang === 'en' ? '└── Project: (none, run `p` to list)' : '└── Project: 未選択 (`p` で一覧表示)');
  }

  return parts.join('\n');
}

async function handleRecent(context: UserContext): Promise<string> {
  const lang: Language = context.language ?? DEFAULT_CHAT_LANGUAGE;
  // Get user
  const dbUserId = await resolveDbUserId(context);
  if (!dbUserId) {
    return tChat(lang, 'recent.empty');
  }

  const sessions = await getRecentSessions(dbUserId, 5);

  if (sessions.length === 0) {
    return tChat(lang, 'recent.empty');
  }

  type SessionWithRelations = Session & {
    machine: { name: string; displayName: string | null };
    project: { name: string };
  };
  const list = sessions.map((s: SessionWithRelations, i: number) => {
    const date = formatRelativeDate(s.startedAt, lang);
    const machineDisplay = s.machine.displayName ?? s.machine.name;
    return `${i + 1}. ${machineDisplay}/${s.project.name} (${date})`;
  }).join('\n');

  await updateUserContext(context.userId, context.platform, context.chatId, {
    lastListType: 'recent',
    lastListItems: sessions.map((s: Session) => s.id)
  });

  return tChat(lang, 'recent.header', { list });
}

/**
 * `r`: Team に設定された独立レビュアーへ、現在の会話だけを 1 回 ask する。
 * レビュアーの回答は元の AI へ再考材料として渡すだけで、レビュアーへ再質問したり、
 * 元プロジェクトのコード・資料を渡したりしない。
 */
async function handleReview(context: UserContext): Promise<string> {
  const lang: Language = context.language ?? DEFAULT_CHAT_LANGUAGE;
  if (!context.currentSessionId || !context.currentMachineId) {
    return lang === 'ja'
      ? '⚠️ レビューする会話が選択されていません。先にプロジェクトの会話を開いてください。'
      : '⚠️ No conversation is selected to review. Open a project conversation first.';
  }

  if (isSessionRunning(context.currentSessionId)) {
    return lang === 'ja' ? '⚠️ AI が処理中です。完了してからレビューを依頼してください。' : '⚠️ The AI is still working. Request a review after it finishes.';
  }
  if (!beginReviewRun(context.currentSessionId)) {
    return lang === 'ja' ? '⚠️ この会話はレビュー中です。完了後にもう一度お試しください。' : '⚠️ This conversation is already under review. Try again after it finishes.';
  }

  let reconsiderationStarted = false;
  try {

  const dbUserId = await resolveDbUserId(context);
  if (!dbUserId) return '⚠️ WebUI アカウントに連携されていません。`link` コマンドでリンクしてください。';

  // context はクライアント由来の可能性があるため、現スレッドの所有者とプロジェクトを DB で確定する。
  const sourceSession = await prisma.session.findFirst({
    where: { id: context.currentSessionId, userId: dbUserId },
    select: { projectId: true, project: { select: { name: true } } },
  });
  if (!sourceSession) {
    return lang === 'ja' ? '⚠️ 現在の会話を確認できませんでした。' : '⚠️ The current conversation could not be verified.';
  }

  // 現在のプロジェクトと同じ Team にいる reviewer を求める。部分 unique index により Team ごとは
  // 1人だけだが、複数 Team が別々の reviewer を指す構成は誤送信を避けるため明示エラーにする。
  const reviewerMembers = await prisma.teamMember.findMany({
    where: {
      isReviewer: true,
      projectId: { not: sourceSession.projectId },
      team: { userId: dbUserId, members: { some: { projectId: sourceSession.projectId } } },
    },
    select: {
      project: {
        select: {
          id: true, name: true, path: true, defaultAi: true, terminalMode: true,
          sharedInvestigation: true, sharedInvestigationTools: true,
          machine: { select: { id: true, name: true, displayName: true, status: true, userId: true } },
        },
      },
    },
  });
  const reviewers = reviewerMembers.map(m => m.project);
  if (reviewers.length === 0) {
    return lang === 'ja'
      ? '⚠️ この Team にレビュアーが設定されていません。Team ページで独立プロジェクトを「レビュアーにする」に設定してください。'
      : '⚠️ No reviewer is configured for this Team. Set an independent project as reviewer on the Team page.';
  }
  if (reviewers.length > 1) {
    return lang === 'ja'
      ? '⚠️ この会話に対するレビュアーが複数あります。重なる Team のレビュアー設定を1つにしてください。'
      : '⚠️ More than one reviewer matches this conversation. Keep only one reviewer across its Teams.';
  }
  const reviewer = reviewers[0];
  if (reviewer.machine.status !== 'online' || !isAgentConnected(reviewer.machine.id)) {
    const machineName = reviewer.machine.displayName ?? reviewer.machine.name;
    return lang === 'ja'
      ? `⚠️ レビュアー ${reviewer.name} のエージェント (${machineName}) はオフラインです。`
      : `⚠️ Reviewer ${reviewer.name} is offline (${machineName}).`;
  }

  // r 自体は Web の Message に保存しない。直近10メッセージは元の会話だけで確定する。
  const rows = await getSessionMessages(context.currentSessionId, 10);
  if (rows.length === 0) {
    return lang === 'ja' ? '⚠️ レビューできる会話履歴がありません。' : '⚠️ There is no conversation history to review.';
  }
  const question = buildReviewQuestion(rows.reverse().map(row => ({ role: row.role, content: row.content })));

  await sendMessage(context.platform, context.chatId,
    lang === 'ja' ? `🔍 ${reviewer.name} に一回レビューを依頼中...` : `🔍 Asking ${reviewer.name} for a one-time review...`);

  const reviewResult = await runCrossProjectAsk({
    targetProject: reviewer,
    requesterUserId: dbUserId,
    question,
    platform: context.platform,
    sourceProjectName: sourceSession.project.name,
    // レビュアーには以前の ask の記憶を足さない。常に今回の会話だけを見せる。
    includeContextPrefix: false,
    internalQuestionMaxLength: REVIEW_QUESTION_MAX_LENGTH,
  });
  if (!reviewResult.ok) {
    console.error(`[review] failed: kind=${reviewResult.kind}${'message' in reviewResult ? ` message=${reviewResult.message}` : ''}`);
    const reason = reviewResult.kind === 'busy'
      ? (lang === 'ja' ? 'レビュアー側が処理中です' : 'the reviewer is busy')
      : reviewResult.kind === 'tooLong'
        ? (lang === 'ja' ? '会話が大きすぎます' : 'the conversation is too large')
        : (lang === 'ja' ? 'レビュアー側で失敗またはタイムアウトしました' : 'the reviewer failed or timed out');
    return `⚠️ ${lang === 'ja' ? 'レビューを実行できませんでした' : 'Review could not be completed'}: ${reason}`;
  }

  // 外部レビューは一度で終わり。以後は元スレッドの通常 AI に再考させ、利用者への最終回答を返す。
  setReviewRunPhase(context.currentSessionId, 'reconsidering');
  const reconsideration = await handleAiPrompt(context, buildReconsiderPrompt(reviewer.name, reviewResult.output), undefined, undefined, {
    bypassReviewGuard: true,
    persistedUserContent: buildReviewStoredMessage(reviewer.name, reviewResult.output),
    permissionPolicy: 'strictReadonly',
  });
  reconsiderationStarted = true;
  return reconsideration;
  } catch (error) {
    console.error('[review] unexpected failure:', error);
    return lang === 'ja'
      ? '⚠️ レビューを実行できませんでした: サーバー側で失敗しました。'
      : '⚠️ Review could not be completed: the server failed.';
  } finally {
    // 再考を Agent へ渡せた後だけは、最終出力/タイムアウト側が解除する。
    if (!reconsiderationStarted) endReviewRun(context.currentSessionId);
  }
}

async function handleContinue(context: UserContext): Promise<string> {
  const lang: Language = context.language ?? DEFAULT_CHAT_LANGUAGE;
  // Check if we have a last project ID
  if (!context.lastProjectId) {
    return tChat(lang, 'continue.noPrevious');
  }

  // Verify the project still exists and machine is online
  const project = await prisma.project.findUnique({
    where: { id: context.lastProjectId },
    include: { machine: true }
  });

  if (!project) {
    return tChat(lang, 'continue.projectNotFound');
  }

  const continueDisplayName = project.machine.displayName ?? project.machine.name;
  if (project.machine.status !== 'online') {
    return tChat(lang, 'continue.offline', { name: continueDisplayName, prev: `${continueDisplayName}/${project.name}` });
  }

  // Connect to the project
  return handleProjectConnect(project.id, context);
}

async function handleClear(context: UserContext): Promise<string> {
  const lang: Language = context.language ?? DEFAULT_CHAT_LANGUAGE;
  if (!context.currentSessionId || !context.currentMachineId) {
    return tChat(lang, 'common.notConnected');
  }

  // 2回連続確認: 1回目は確認メッセージ、2回目で実行
  const chatKey = `${context.platform}:${context.chatId}`;
  if (!pendingClear.has(chatKey)) {
    pendingClear.add(chatKey);
    // w コマンド未実行の場合は警告を追加（BuildLog から判定: サーバー再起動でも消失しない）
    // #316: w コマンドは JA/EN どちらの言語でも実行され得るため、両方のプレフィックスで判定する
    const wDone = await prisma.buildLog.findFirst({
      where: {
        sessionId: context.currentSessionId,
        OR: [
          { prompt: { startsWith: W_PROMPT_PREFIX_JA } },
          { prompt: { startsWith: W_PROMPT_PREFIX_EN } },
        ],
      },
    });
    const warnPrefix = !wDone ? tChat(lang, 'clear.wWarning') : '';
    return tChat(lang, 'clear.confirm', { warnPrefix });
  }

  // 2回目: 確認状態をクリアして実行
  pendingClear.delete(chatKey);

  // Get project path from session
  const session = await prisma.session.findUnique({
    where: { id: context.currentSessionId },
    include: { project: true }
  });

  if (!session) {
    return tChat(lang, 'common.sessionNotFound');
  }

  // スレッド管理 cycle2: agent が 'scoped-clear' capability を申告済みかどうかで
  // scoped スレッドの `x` を許可するか判定する（cycle1 の暫定 fail-closed を capability 判定に置換）。
  // 既定スレッド（agentScopeId === null）は capability 不問で常に許可（従来どおり .devrelay/ 直下）。
  const decision = decideClearDispatch({
    storedAgentScopeId: session.agentScopeId,
    agentSupportsScopedClear: agentHasCapability(context.currentMachineId, 'scoped-clear'),
  });

  if (!decision.allowed) {
    // #packages/shared には触れないため（本サイクルのスコープ外）、tChat の型付き ChatMessageKey を
    // 拡張せずローカルの簡易文言で返す。cycle3 以降で shared 側の i18n に正式に載せ替えてよい。
    return lang === 'ja'
      ? '⚠️ このスレッドでは x（会話クリア）は未対応です（この機体の Agent が未更新のため。`u` で更新してください）。'
      : '⚠️ x (clear conversation) is not supported for this thread yet (this machine\'s Agent is outdated. Run `u` to update).';
  }

  // Send clear command to agent
  await clearConversation(
    context.currentMachineId,
    context.currentSessionId,
    session.project.path,
    decision.outboundAgentScopeId
  );

  return tChat(lang, 'clear.done');
}

async function handleExec(
  context: UserContext,
  customPrompt?: string,
  promptOrigin?: string
): Promise<string> {
  const lang: Language = context.language ?? DEFAULT_CHAT_LANGUAGE;

  // #334（ゲート②）: 長さ検証は制御コマンド解析→payload抽出の直後、
  // enqueue / WebSocket送信 / Message作成 / exec・teamexec転送のいずれよりも前に行う。
  // 切り詰めず明示エラーで拒否する（静かなフォールバック禁止、#325）。
  // promptOrigin==='human' は `e,<指示>` 等の人間入力（command-parser.ts で付与）、
  // 'system' は `w` コマンド等 DevRelay 自身が生成した固定プロンプトのため検証対象外。
  if (promptOrigin === 'human' && customPrompt !== undefined) {
    const validation = validateHumanTextLength(customPrompt, EXEC_INSTRUCTION_MAX_LENGTH);
    if (!validation.ok) {
      return tChat(lang, 'humanText.tooLong', {
        rawLength: String(validation.rawLength),
        limit: String(validation.limit)
      });
    }
  }

  // 接続プロジェクト（teamexec 先）がある場合、そちらに転送する
  if (context.lastRemoteProjectId) {
    const remoteName = context.lastRemoteProjectName || context.lastRemoteProjectId;
    console.log(`🔗 [exec] Forwarding to connected project: ${remoteName}`);
    await sendMessage(context.platform, context.chatId, tChat(lang, 'exec.forwarding', { name: remoteName }));

    // customPrompt がなければデフォルトの exec プロンプト
    const instruction = customPrompt || tChat(lang, 'exec.defaultInstruction');

    // #335（F3）: customPrompt が指定されていれば呼び出し元の promptOrigin をそのまま引き継ぐ
    // （未指定＝'human' 扱いが安全側。command-parser.ts が 'human'/'system' 以外を付与することはない）。
    // customPrompt 省略時（素の e/exec）は exec.defaultInstruction という DevRelay 自身の固定文のため
    // 'system' として扱い fence しない。
    // 二重 fence が起きない構造的根拠: この return は本関数末尾の fenceHumanText() 呼び出し（#334 ゲート②）
    // より前にあるため、この転送経路では handleExec 側の fence は一度も実行されない。
    // fence は handleTeamExec 側の1箇所（fenceIfHuman）だけで行われる。
    const forwardOrigin = customPrompt !== undefined ? (promptOrigin ?? 'human') : 'system';

    // 既存の handleTeamExec を呼び出す（接続プロジェクト名で検索）
    return handleTeamExec(context, remoteName, instruction, forwardOrigin);
  }

  // プロジェクト未接続の場合、自動再接続を試みる
  if (!context.currentSessionId || !context.currentMachineId) {
    // 前回の接続先がある場合は自動再接続を試みる
    if (context.lastProjectId) {
      console.log(`🔄 [exec] Auto-reconnecting to last project: ${context.lastProjectId}`);
      const reconnectResult = await handleContinue(context);

      // 再接続成功（「🚀」で始まる）なら、そのまま exec を続行
      if (reconnectResult.startsWith('🚀')) {
        // context が更新されているので、再取得
        const updatedContext = await getUserContext(context.userId, context.platform, context.chatId);

        if (updatedContext.currentSessionId && updatedContext.currentMachineId) {
          // 再接続成功メッセージを取得（マシン名・プロジェクト名を含む）
          const machine = await prisma.machine.findFirst({
            where: { id: updatedContext.currentMachineId, deletedAt: null }
          });
          const projectName = updatedContext.currentProjectName || context.lastProjectId.split('/').pop() || context.lastProjectId;
          // 表示名は displayName ?? name
          const machineName = machine?.displayName ?? machine?.name ?? 'Unknown';

          console.log(`✅ [exec] Auto-reconnect successful: ${machineName}/${projectName}`);

          // 再接続メッセージを先に送信（Discord/Telegram に直接送信）
          const reconnectMessage = tChat(lang, 'exec.reconnected', { machine: machineName, project: projectName });
          await sendMessage(updatedContext.platform, updatedContext.chatId, reconnectMessage);

          // exec を再帰呼び出し（カスタムプロンプトと promptOrigin も引き継ぐ）
          return handleExec(updatedContext, customPrompt, promptOrigin);
        }
      }
      // 再接続失敗（オフラインなど）→ エラーメッセージを返す
      return reconnectResult;
    }

    // 前回の接続先がない場合
    return tChat(lang, 'common.notConnectedGuide');
  }

  // Agent 再起動後の場合、セッションを再開始
  if (isAgentRestarted(context.currentMachineId)) {
    console.log(`🔄 [exec] Agent was restarted, re-establishing session for ${context.currentMachineId}`);

    stopProgressTracking(context.currentSessionId);

    const oldSession = await prisma.session.findUnique({
      where: { id: context.currentSessionId },
      include: { project: true }
    });

    if (!oldSession) {
      clearAgentRestarted(context.currentMachineId);
      return tChat(lang, 'exec.sessionInfoNotFound');
    }

    // スレッド管理 サイクル6（事象1対策）: interactive 経路（handleAiPrompt）と同じ理由で、
    // 新しい Session 行は作らず同一 sessionId のまま再確立する。ended なら active に戻す。
    const reactivation = decideSessionReactivation({ status: oldSession.status });
    if (reactivation.shouldReactivate) {
      await prisma.session.update({ where: { id: context.currentSessionId }, data: reactivation.data });
    }

    // 旧実装は再確立の最初に removeParticipant してから新セッションへ addParticipant していたが、
    // 同一 sessionId のまま再利用する本実装では removeParticipant 自体が不要（むしろ一瞬でも
    // participants から消えると、その間に届く配送を取りこぼす）。addParticipant のみで良い。
    addParticipant(context.currentSessionId, context.platform, context.chatId);

    const { agentScopeId: reestablishedScopeId } = await resolveScopeOptionsForSession(context.currentSessionId);
    await startAgentSession(
      context.currentMachineId,
      context.currentSessionId,
      oldSession.project.name,
      oldSession.project.path,
      oldSession.aiTool as any,
      reestablishedScopeId
    );

    clearAgentRestarted(context.currentMachineId);
    console.log(`✅ [exec] Session re-established (same id, no fork): ${context.currentSessionId}`);
  }

  // Get project path from session
  const session = await prisma.session.findUnique({
    where: { id: context.currentSessionId },
    include: { project: true }
  });

  if (!session) {
    return tChat(lang, 'common.sessionNotFound');
  }

  // exec メッセージを保存（Conversations ページで表示するため）
  // #334: raw text はここ（Message.content）に無切り詰めで全文保存される。
  // humanTextMeta は監査用メタ情報のみを持ち、rawRef で本行を指す（このレコード自身が raw の所在）。
  const execContent = customPrompt ? `[exec] ${customPrompt}` : '[exec]';
  const execHumanTextMeta =
    promptOrigin === 'human' && customPrompt !== undefined
      ? JSON.stringify({
          kind: 'execInstruction',
          origin: 'human',
          rawLength: customPrompt.length,
          limit: EXEC_INSTRUCTION_MAX_LENGTH,
          fenced: true,
          neutralized: neutralizeHumanInputTag(customPrompt).count,
          rawRef: 'message.content'
        })
      : undefined;
  await prisma.message.create({
    data: {
      sessionId: context.currentSessionId,
      role: 'user',
      content: execContent,
      platform: context.platform,
      ...(execHumanTextMeta ? { humanTextMeta: execHumanTextMeta } : {})
    }
  });

  // Start progress tracking
  await startProgressTracking(context.currentSessionId);

  // #309: model は渡さず execConversation 側（agent-manager.ts）で aiTool に応じたモデル設定を解決する
  // （command-handler で claude 固定キーを直読みすると codex 等の他ツールに対応できないため。単一情報源化）
  // #312: w コマンド（W_COMMAND_PROMPT）かどうかを判定して Agent に伝搬する。
  // Codex の workspace-write サンドボックスは .git を read-only にし commit が失敗するため、
  // w 実行時のみ Agent 側で danger-full-access に切り替える。
  // #334: 従来の startsWith(W_PROMPT_PREFIX_*) 判定は fence 適用後の文字列に依存する脆い実装だったため、
  // command-parser.ts が解析時点で付与する構造的な promptOrigin（'system'）に置き換える。
  const isWCommand = promptOrigin === 'system';

  // #334（ゲート②）: 人間入力（promptOrigin==='human'）のみ provenance fence で囲って Agent へ渡す。
  // fence はセキュリティ境界ではなく「人間由来のデータである」ことを示す目印であり、
  // 権限制御は #332/#333 の permissionPolicy / decidePlanPermission() が担う。
  // 'system'（w コマンド等）はそのまま無変更で渡す（#314/#315 の danger-full-access 切替に影響させない）。
  const promptForAgent =
    promptOrigin === 'human' && customPrompt !== undefined
      ? fenceHumanText('execInstruction', customPrompt)
      : customPrompt;

  // スレッド管理 cycle1: このスレッドの scope（agentScopeId）を解決して agent へ渡す。
  // 従来スレッド（agentScopeId=null）は resolveScopeOptionsForSession が {} を返すため無変更。
  const execScopeOptions = await resolveScopeOptionsForSession(context.currentSessionId);
  // サイクルSB-1b: execConversation が Sandbox capability 未申告で throw する経路が増えたため、
  // handleAiPrompt（chat 経路、:2040 付近）と同じく try/catch でトラッカーを後始末する
  // （無いと進捗表示（処理中...）が残り続ける）。
  try {
    await execConversation(
      context.currentMachineId,
      context.currentSessionId,
      session.project.path,
      context.userId,
      promptForAgent,
      undefined,
      isWCommand,
      undefined, // language: 未指定（UserSettings から補完）
      execScopeOptions,
    );
    touchSessionActivity(context.currentSessionId);
  } catch (error) {
    stopProgressTracking(context.currentSessionId);
    throw error;
  }

  // Return empty since progress message is already sent
  return '';
}

async function handleLink(context: UserContext): Promise<string> {
  const lang: Language = context.language ?? DEFAULT_CHAT_LANGUAGE;
  // Web プラットフォームではリンクコード不要（既に認証済み）
  if (context.platform === 'web') {
    return tChat(lang, 'link.webNotNeeded');
  }

  // Get platform username if available (Discord: tag, Telegram: username)
  let platformName: string | undefined;

  // Check if already linked
  const existingLink = await prisma.platformLink.findUnique({
    where: {
      platform_platformUserId: {
        platform: context.platform,
        platformUserId: context.userId
      }
    },
    include: { user: true }
  });

  if (existingLink?.linkedAt) {
    // Already linked to a WebUI account
    return tChat(lang, 'link.alreadyLinked', {
      target: existingLink.user.email || existingLink.user.name || 'WebUI User',
      date: existingLink.linkedAt.toLocaleDateString(lang === 'en' ? 'en-US' : 'ja-JP'),
    });
  }

  // Generate a link code
  const code = await createLinkCode(
    context.platform,
    context.userId,
    platformName,
    context.chatId
  );

  return tChat(lang, 'link.code', { code });
}

async function handleAgreement(context: UserContext): Promise<string> {
  const lang: Language = context.language ?? DEFAULT_CHAT_LANGUAGE;
  if (!context.currentSessionId || !context.currentMachineId) {
    return tChat(lang, 'common.notConnected');
  }

  // Get project path from session
  const session = await prisma.session.findUnique({
    where: { id: context.currentSessionId },
    include: { project: true }
  });

  if (!session) {
    return tChat(lang, 'common.sessionNotFound');
  }

  // agreement メッセージを保存（Conversations ページで表示するため）
  await prisma.message.create({
    data: {
      sessionId: context.currentSessionId,
      role: 'user',
      content: '[agreement]',
      platform: context.platform
    }
  });

  // Start progress tracking
  await startProgressTracking(context.currentSessionId);

  // Send agreement apply command to agent
  await applyAgreement(
    context.currentMachineId,
    context.currentSessionId,
    session.project.path,
    context.userId
  );

  // Return empty since progress message is already sent
  return '';
}

async function handleSession(context: UserContext): Promise<string> {
  const lang: Language = context.language ?? DEFAULT_CHAT_LANGUAGE;
  // メモリ内のアクティブセッション（参加者がいるセッション）を取得
  const activeSessions = await getActiveSessions();

  // 現在接続中のセッションの詳細情報を表示
  if (!context.currentSessionId) {
    // 未接続の場合
    const parts: string[] = [];
    parts.push(tChat(lang, 'session.notConnected'));

    // 前回の接続先情報があれば表示
    if (context.lastProjectId) {
      const lastProject = await prisma.project.findUnique({
        where: { id: context.lastProjectId },
        include: { machine: true }
      });
      if (lastProject) {
        const lastDisplay = lastProject.machine.displayName ?? lastProject.machine.name;
        parts.push(tChat(lang, 'session.lastConnection', { machine: lastDisplay, project: lastProject.name }));
      }
    }

    // 他のアクティブセッションを表示（同じマシン+プロジェクトの重複を排除）
    if (activeSessions.length > 0) {
      const uniqueSessions = new Map<string, typeof activeSessions[0]>();
      for (const sess of activeSessions) {
        const key = `${sess.machineName}:${sess.projectName}`;
        const existing = uniqueSessions.get(key);
        // より新しいセッションを優先
        if (!existing || new Date(sess.startedAt) > new Date(existing.startedAt)) {
          uniqueSessions.set(key, sess);
        }
      }
      for (const sess of uniqueSessions.values()) {
        const durationMs = Date.now() - new Date(sess.startedAt).getTime();
        const durationStr = formatDuration(durationMs, lang);
        parts.push(`• ${sess.machineDisplayName} / ${sess.projectName} (${durationStr})`);
      }
    }

    // オンラインのマシン一覧を表示（アクティブセッションがないマシン）
    const onlineMachines = await prisma.machine.findMany({
      where: { status: 'online', deletedAt: null }
    });

    const activeSessionMachineNames = new Set(activeSessions.map(s => s.machineName));
    const idleMachines = onlineMachines.filter(m => !activeSessionMachineNames.has(m.name));

    if (idleMachines.length > 0) {
      for (const machine of idleMachines) {
        const idleDisplayName = machine.displayName ?? machine.name;
        parts.push(`• ${idleDisplayName} (idle)`);
      }
    }

    return parts.join('\n');
  }

  // 現在のセッション情報を取得
  const session = await prisma.session.findUnique({
    where: { id: context.currentSessionId },
    include: {
      machine: true,
      project: true,
      messages: {
        orderBy: { createdAt: 'desc' },
        take: 1
      },
      _count: {
        select: { messages: true }
      }
    }
  });

  if (!session) {
    return tChat(lang, 'session.fetchFailed');
  }

  const now = new Date();
  const startedAt = new Date(session.startedAt);
  const durationMs = now.getTime() - startedAt.getTime();
  const durationStr = formatDuration(durationMs, lang);

  const parts: string[] = [];

  // 現在のセッション（1行形式）- displayName があればそちらを表示
  const currentMachineDisplay = session.machine.displayName ?? session.machine.name;
  parts.push(`📍 ${currentMachineDisplay} / ${session.project.name} (${durationStr})`);

  // 他のアクティブセッション（現在のセッション以外、同じマシン+プロジェクトの重複を排除）
  const otherActiveSessions = activeSessions.filter(s => s.sessionId !== context.currentSessionId);
  const uniqueOtherSessions = new Map<string, typeof otherActiveSessions[0]>();
  for (const sess of otherActiveSessions) {
    const key = `${sess.machineName}:${sess.projectName}`;
    // 現在のセッションと同じマシン+プロジェクトはスキップ
    if (key === `${session.machine.name}:${session.project.name}`) continue;
    const existing = uniqueOtherSessions.get(key);
    // より新しいセッションを優先
    if (!existing || new Date(sess.startedAt) > new Date(existing.startedAt)) {
      uniqueOtherSessions.set(key, sess);
    }
  }
  for (const sess of uniqueOtherSessions.values()) {
    const sessDurationMs = Date.now() - new Date(sess.startedAt).getTime();
    const sessDurationStr = formatDuration(sessDurationMs, lang);
    parts.push(`• ${sess.machineDisplayName} / ${sess.projectName} (${sessDurationStr})`);
  }

  // アクティブセッションがないオンラインマシン
  const onlineMachines = await prisma.machine.findMany({
    where: {
      status: 'online',
      deletedAt: null,
      id: { not: session.machineId }
    }
  });

  const activeSessionMachineNames = new Set(otherActiveSessions.map(s => s.machineName));
  const idleMachines = onlineMachines.filter(m => !activeSessionMachineNames.has(m.name));

  for (const machine of idleMachines) {
    const idleMachineDisplay = machine.displayName ?? machine.name;
    parts.push(`• ${idleMachineDisplay} (idle)`);
  }

  return parts.join('\n');
}

/**
 * ビルドログを表示する
 * ユーザーの全プロジェクトについて、各マシンの最新ビルド番号と
 * 全体の最新ビルド番号との差分を表示
 */
async function handleBuild(context: UserContext): Promise<string> {
  const lang: Language = context.language ?? DEFAULT_CHAT_LANGUAGE;
  // ユーザーの DB ID を取得
  const dbUserId = await resolveDbUserId(context);

  if (!dbUserId) {
    return tChat(lang, 'build.noLogsYet');
  }

  // ユーザーのマシン一覧とプロジェクトを取得
  const machines = await prisma.machine.findMany({
    where: { userId: dbUserId, deletedAt: null },
    include: { projects: { where: { deletedAt: null } } }, // ソフトデリート済みプロジェクトを除外（#323）
  });

  // 全プロジェクト名を重複なしで収集
  const projectNames = [...new Set(machines.flatMap(m => m.projects.map(p => p.name)))].sort();

  if (projectNames.length === 0) {
    return tChat(lang, 'build.noProjects');
  }

  const lines: string[] = [];

  for (const projectName of projectNames) {
    // このプロジェクト名の最新ビルド番号（全マシン共通）
    const latestBuild = await prisma.buildLog.findFirst({
      where: { projectName },
      orderBy: { buildNumber: 'desc' },
      select: { buildNumber: true, createdAt: true },
    });

    if (!latestBuild) continue;  // ビルドログなし → スキップ

    // 最新ビルドの日付をフォーマット
    const latestDate = latestBuild.createdAt.toLocaleDateString('ja-JP', { month: 'short', day: 'numeric' });

    // 各マシンの最新ビルド番号
    const machineLines: string[] = [];
    for (const machine of machines) {
      const hasProject = machine.projects.some(p => p.name === projectName);
      if (!hasProject) continue;

      const machineBuild = await prisma.buildLog.findFirst({
        where: { projectName, machineId: machine.id },
        orderBy: { buildNumber: 'desc' },
        select: { buildNumber: true, createdAt: true },
      });

      const displayName = machine.displayName ?? machine.name;
      if (machineBuild) {
        const behind = latestBuild.buildNumber - machineBuild.buildNumber;
        const buildDate = machineBuild.createdAt.toLocaleDateString('ja-JP', { month: 'short', day: 'numeric' });
        if (behind > 0) {
          machineLines.push(`  ${displayName}: #${machineBuild.buildNumber} (${buildDate}) -${behind}`);
        } else {
          machineLines.push(`  ${displayName}: #${machineBuild.buildNumber} (${buildDate}) ✅`);
        }
      } else {
        machineLines.push(`  ${displayName}: -`);
      }
    }

    lines.push(`**${projectName}** (latest: #${latestBuild.buildNumber}, ${latestDate})`);
    lines.push(...machineLines);
  }

  if (lines.length === 0) {
    return tChat(lang, 'build.noLogsYet');
  }

  return `${tChat(lang, 'build.header')}\n\n${lines.join('\n')}`;
}

function formatDuration(ms: number, lang: Language = DEFAULT_CHAT_LANGUAGE): string {
  const seconds = Math.floor(ms / 1000);
  const minutes = Math.floor(seconds / 60);
  const hours = Math.floor(minutes / 60);

  if (hours > 0) {
    const remainingMinutes = minutes % 60;
    return tChat(lang, 'duration.hoursMinutes', { h: hours, m: remainingMinutes });
  } else if (minutes > 0) {
    const remainingSeconds = seconds % 60;
    return tChat(lang, 'duration.minutesSeconds', { m: minutes, s: remainingSeconds });
  } else {
    return tChat(lang, 'duration.seconds', { s: seconds });
  }
}

async function handleLog(context: UserContext, count?: number): Promise<string> {
  const lang: Language = context.language ?? DEFAULT_CHAT_LANGUAGE;
  if (!context.currentSessionId) {
    return tChat(lang, 'log.notStarted');
  }

  const messages = await getSessionMessages(context.currentSessionId, count || 10);

  if (messages.length === 0) {
    return tChat(lang, 'log.empty');
  }

  const log = messages.reverse().map((m: Message) => {
    const prefix = m.role === 'user' ? '👤' : '🤖';
    const content = m.content.length > 100 ? m.content.slice(0, 100) + '...' : m.content;
    return `${prefix} ${content}`;
  }).join('\n\n');

  return tChat(lang, 'log.header', { count: messages.length, log });
}

async function handleSummary(context: UserContext, period?: string): Promise<string> {
  // TODO: Implement AI summary using Anthropic API
  const lang: Language = context.language ?? DEFAULT_CHAT_LANGUAGE;
  return tChat(lang, 'summary.comingSoon');
}

/** 実行中の AI プロセスを強制停止する */
async function handleKill(context: UserContext): Promise<string> {
  const lang: Language = context.language ?? DEFAULT_CHAT_LANGUAGE;
  if (!context.currentSessionId || !context.currentMachineId) {
    return tChat(lang, 'common.notConnected');
  }

  // 2026-09-30: Agent オフライン時は server:ai:cancel の WS 送信自体が Agent に届かず、
  // agent:ai:cancelled も永久に来ないため、従来はユーザーに何のフィードバックも返らず完全に
  // 沈黙していた（rules/project.md #157「キャンセルは実際に止められたかを正直に報告する」に反する）。
  // ここで即座に判定し、正直に伝える。
  if (!isAgentConnected(context.currentMachineId)) {
    return tChat(lang, 'cancel.agentOffline');
  }

  await cancelAiProcess(context.currentMachineId, context.currentSessionId);

  // フィードバックは agent:ai:cancelled 経由で返るため空文字
  return '';
}

/**
 * バージョン確認結果から「実行中コードの鮮度」表示行を生成（#256）
 * git reset は成功したのに dist が再ビルドされず古いまま実行され続ける
 * 「stale dist デッドロック」を検知するため、実行中エントリファイルの mtime を表示し、
 * ローカルコミットより古い場合は再ビルド漏れの警告を出す
 */
function formatRunningCodeLines(info: { runningCodeMtime?: string; runningCodeStale?: boolean }, lang: Language = DEFAULT_CHAT_LANGUAGE): string {
  if (!info.runningCodeMtime) return '';
  // ISO を読みやすい形式（UTC）に整形
  const mtimeDisp = new Date(info.runningCodeMtime).toISOString().replace('T', ' ').slice(0, 16) + ' UTC';
  let lines = tChat(lang, 'runningCode.line', { mtime: mtimeDisp });
  if (info.runningCodeStale) {
    lines += tChat(lang, 'runningCode.staleWarning');
  }
  return lines;
}

/**
 * `updateAgent()` の呼び出しをまとめるヘルパ（2026-10-24）。
 * 「2回目の u」分岐と `u force` の一発実行分岐の両方から使う（コピペ防止）。
 * セッションから projectId を取得する（WebUI でリクエスト元タブに結果を返すため）。
 */
async function runUpdateNow(context: UserContext, lang: Language): Promise<void> {
  let projectId: string | undefined;
  if (context.currentSessionId) {
    const session = await prisma.session.findUnique({
      where: { id: context.currentSessionId },
      select: { projectId: true },
    });
    projectId = session?.projectId;
  }
  // #320: 更新完了/失敗/タイムアウト通知の表示言語を伝搬
  updateAgent(context.currentMachineId!, context.platform, context.chatId, projectId, lang);
}

/** Agent のバージョン確認・更新（2回連続で更新実行。`force` 時は 1 回で実行） */
async function handleUpdate(context: UserContext, force: boolean = false): Promise<string> {
  const lang: Language = context.language ?? DEFAULT_CHAT_LANGUAGE;
  if (!context.currentMachineId) {
    return tChat(lang, 'common.agentNotConnected');
  }

  const chatKey = `${context.platform}:${context.chatId}`;

  // サイクル3.1 (D4): busy なら 1 回目・2 回目のどちらでも保留する（`force` で無視できる）。
  // pendingUpdate の状態は変えない（busy のまま終了を待ち、終了後に `u` を 1 回送るだけで
  // 続きから進められるようにする。2回目の確定を busy のたびにリセットすると、ユーザーが
  // 何度も `u` → `u` を打ち直す必要が出てしまう）。
  if (isUpdateBusyGuardEnabled(process.env.DEVRELAY_UPDATE_BUSY_GUARD)) {
    const busyState = await getMachineBusyState(context.currentMachineId);
    if (decideManualUpdate({ busy: busyState !== null, force }) === 'hold') {
      // 観測性（2026-10-24）: 手動 `u` が保留されたときに理由を 1 行ログ出力する
      console.log(`⏸️ [u] held for ${context.currentMachineId}: ${formatBusyReason(busyState)} (platform=${context.platform}, force=${force})`);
      const { key, params } = resolveDeferredBusyMessage(busyState);
      return tChat(lang, key as ChatMessageKey, params);
    }
  }

  // 2回目の u: 更新実行
  if (pendingUpdate.has(chatKey)) {
    pendingUpdate.delete(chatKey);
    await runUpdateNow(context, lang);
    return tChat(lang, 'update.updating');
  }

  // 1回目の u: バージョン確認
  try {
    const info = await checkAgentVersion(context.currentMachineId, lang);

    if (info.error) {
      return tChat(lang, 'update.checkFailed', { error: info.error });
    }

    if (info.isDevRepo) {
      return tChat(lang, 'update.devRepoWarning');
    }

    const action = decideUpdateAction({ hasUpdate: info.hasUpdate, runningCodeStale: info.runningCodeStale });

    if (action === 'upToDate') {
      return tChat(lang, 'update.upToDate', {
        commit: info.localCommit.slice(0, 7),
        date: info.localDate,
        runningCodeLines: formatRunningCodeLines(info, lang),
      });
    }

    // `u force` 一発化（2026-10-24）: action が 'update'/'rebuild' かつ force なら、
    // 確認（pendingUpdate）を待たずそのまま実行する。素の `u`（force なし）は従来どおり 2 段階確認。
    const flow = decideUpdateFlow({ action, force });

    if (action === 'rebuild') {
      if (flow === 'execute') {
        pendingUpdate.delete(chatKey);
        await runUpdateNow(context, lang);
        return tChat(lang, 'update.forcedRebuilding', { commit: info.localCommit.slice(0, 7) });
      }
      // #350: git は最新だが実行中コードが古い（stale dist デッドロック）。
      // 'update' と同じ pendingUpdate フローに乗せ、2回目の u で updateAgent() を呼ぶ
      // （新しい WS メッセージ型・新コマンドは追加しない、既存の再ビルド機構をそのまま再利用）
      pendingUpdate.add(chatKey);
      return tChat(lang, 'update.staleRebuild', {
        commit: info.localCommit.slice(0, 7),
        date: info.localDate,
        runningCodeLines: formatRunningCodeLines(info, lang),
      });
    }

    // 更新あり
    if (flow === 'execute') {
      pendingUpdate.delete(chatKey);
      await runUpdateNow(context, lang);
      return tChat(lang, 'update.forcedUpdating', {
        localCommit: info.localCommit.slice(0, 7),
        remoteCommit: info.remoteCommit.slice(0, 7),
      });
    }
    // pendingUpdate フラグを設定（従来どおりの 2 段階確認）
    pendingUpdate.add(chatKey);
    const displayName = context.currentMachineName || 'Agent';
    return tChat(lang, 'update.available', {
      machine: displayName,
      localCommit: info.localCommit.slice(0, 7),
      localDate: info.localDate,
      remoteCommit: info.remoteCommit.slice(0, 7),
      remoteDate: info.remoteDate,
      runningCodeLines: formatRunningCodeLines(info, lang),
    });
  } catch (err) {
    return tChat(lang, 'update.checkFailed', { error: (err as Error).message });
  }
}

async function handleQuit(context: UserContext): Promise<string> {
  const lang: Language = context.language ?? DEFAULT_CHAT_LANGUAGE;
  if (context.currentSessionId) {
    // Clean up progress tracker before ending session
    stopProgressTracking(context.currentSessionId);
    removeParticipant(context.currentSessionId, context.platform, context.chatId);

    await endSession(context.currentSessionId);

    if (context.currentMachineId) {
      await endAgentSession(context.currentMachineId, context.currentSessionId);
    }
  }
  
  await updateUserContext(context.userId, context.platform, context.chatId, {
    currentMachineId: undefined,
    currentMachineName: undefined,
    currentSessionId: undefined,
    currentProjectName: undefined,
    lastListType: undefined,
    lastListItems: undefined
  });
  
  return tChat(lang, 'quit.done');
}

/**
 * `l` コマンドでツールが明示されなかった場合に使う「現在セッションの AI ツール」を解決する（#309）。
 * セッション未接続・DB 取得失敗時は 'claude'（従来の唯一対応ツール）にフォールバックする。
 */
async function resolveContextModelTool(context: UserContext): Promise<ModelSelectableAiTool> {
  if (context.currentSessionId) {
    try {
      const session = await prisma.session.findUnique({
        where: { id: context.currentSessionId },
        select: { aiTool: true },
      });
      if (session?.aiTool && isModelSelectableAiTool(session.aiTool)) {
        return session.aiTool;
      }
    } catch {
      // DB 失敗時は claude にフォールバック（下の return で処理）
    }
  }
  return 'claude';
}

/** `a <番号>` を AI 一覧を取り直して適用する（直前の一覧がモデル一覧だった場合の経路） */
async function handleAiSwitchByNumber(context: UserContext, number: number, scope: 'project' | 'thread'): Promise<string> {
  const lang: Language = context.language ?? DEFAULT_CHAT_LANGUAGE;
  if (!context.currentSessionId || !context.currentMachineId) {
    return tChat(lang, 'common.notConnected');
  }
  const result = await getAiToolList(context.currentMachineId, context.currentSessionId);
  const tool = result.available[number - 1];
  if (!tool) return tChat(lang, 'select.outOfRange', { number, max: result.available.length });
  return handleAiSwitch(context, tool, scope === 'thread' ? 'thread' : undefined);
}

/** 現在のスレッドと、そのプロジェクトのモデル固定の状態を読む（未接続・DB 失敗は null） */
async function loadModelScope(context: UserContext) {
  if (!context.currentSessionId) return null;
  try {
    return await prisma.session.findUnique({
      where: { id: context.currentSessionId },
      select: {
        aiTool: true,
        aiModel: true,
        projectId: true,
        project: { select: { defaultAi: true, aiModel: true, machine: { select: { userId: true } } } },
      },
    });
  } catch (err) {
    console.error('Failed to load model scope:', err);
    return null;
  }
}

/** AI モデル一覧 + 現在の設定を表示（#309: tool 省略時は現在セッションのツール、#372: 実効値+出所+ロック表示） */
async function handleModelList(context: UserContext, tool?: ModelSelectableAiTool, scope?: 'thread'): Promise<string> {
  const scopedEnabled = isProjectModelEnabled(process.env.DEVRELAY_PROJECT_MODEL);
  const current = scopedEnabled ? await loadModelScope(context) : null;
  // `l` はプロジェクトの AI、`l!` はこのスレッドの AI の一覧を出す（番号指定の対象と一致させる）
  const scopeTool = current ? (scope === 'thread' ? current.aiTool : current.project.defaultAi) : undefined;
  const targetTool = tool
    ?? (scopeTool && isModelSelectableAiTool(scopeTool) ? scopeTool : await resolveContextModelTool(context));
  const toolLabel = AI_TOOL_NAMES[targetTool] || targetTool;
  const catalog = AI_MODEL_CATALOG[targetTool];

  // Discord/Telegram の context.userId はチャット側の ID のため、設定の読み書きは DB の User.id で行う
  const userId = (await resolveDbUserId(context)) ?? context.userId;

  const planKey = modelSettingKey(targetTool, 'plan');
  const execKey = modelSettingKey(targetTool, 'exec');
  const planUserValue = (await getUserSetting(userId, planKey)) || undefined;
  const execUserValue = (await getUserSetting(userId, execKey)) || undefined;

  // #372: 組織AIデフォルトとの合成後の実効値・出所を求める
  const { orgDefaults, canOverride } = await resolveOrgAiContext(userId);
  const planEffective = decideEffectiveModel({ userValue: planUserValue, orgDefault: orgDefaults[planKey], canOverride });
  const execEffective = decideEffectiveModel({ userValue: execUserValue, orgDefault: orgDefaults[execKey], canOverride });

  const planModel = planEffective.value ?? '(default)';
  const execModel = execEffective.value ?? '(default)';
  const sourceLabel = (source: 'user' | 'org' | 'default') =>
    source === 'org' ? ' 🔒 組織既定' : source === 'default' ? '' : '';

  // カタログ外（廃止・改名等で追従できていない可能性がある）ID を通知する。
  // #325 の「静かなフォールバック禁止」方針に従い、保存値の書き換えは一切行わない（表示のみ）。
  const isKnownModel = (id: string) => id === '(default)' || catalog.some(m => m.id.toLowerCase() === id.toLowerCase());
  const planWarning = isKnownModel(planModel) ? '' : ' ⚠️ カタログ外（廃止・改名の可能性）';
  const execWarning = isKnownModel(execModel) ? '' : ' ⚠️ カタログ外（廃止・改名の可能性）';

  const lines = [`🧠 **${toolLabel} モデル設定**\n`];
  if (current) {
    const pinned = decideScopedModel({
      enabled: true,
      resolvedAiTool: current.aiTool,
      sessionAiTool: current.aiTool,
      sessionModel: current.aiModel,
      projectAiTool: current.project.defaultAi,
      projectModel: current.project.aiModel,
    });
    // 組織ロック中の人には固定が効かない（agent-manager の解決と同じ扱い）
    const locked = pinned
      && (await isAiSettingLocked(userId, modelSettingKey(current.aiTool as ModelSelectableAiTool, 'plan'), process.env.DEVRELAY_ORG_PROVIDER_DEFAULTS));
    if (pinned && !locked) {
      lines.push(`このスレッドで使うモデル: **${pinned.model}**（${pinned.source === 'thread' ? '🧵 このスレッドで固定' : '📌 プロジェクトで固定'}）`);
    } else {
      lines.push('このスレッドで使うモデル: 下の個人設定（👤）に従います');
    }
    lines.push(`📌 プロジェクト: ${current.project.aiModel ?? '(固定なし)'}`);
    lines.push(`🧵 このスレッド: ${current.aiModel ?? '(固定なし)'}`);
    if (current.project.aiModel && current.aiTool !== current.project.defaultAi) {
      lines.push(`⚠️ このスレッドの AI（${AI_TOOL_NAMES[current.aiTool] || current.aiTool}）はプロジェクトの AI と違うため、プロジェクトの固定は使われません`);
    }
    lines.push('\n👤 個人設定');
  }
  lines.push(`Plan: **${planModel}**${planWarning}${sourceLabel(planEffective.source)}`);
  lines.push(`Exec: **${execModel}**${execWarning}${sourceLabel(execEffective.source)}\n`);
  if (!canOverride) {
    lines.push('⚠️ この組織では AI モデル設定・AI プロバイダー設定が管理者によりロックされています（管理者に個別許可を依頼してください）\n');
  }

  // 組織プロバイダー強制サイクル: 組織既定の AI プロバイダーがあれば一覧表示する
  // （Discord/Telegram には画面が無く、`l` が唯一の確認手段のため）
  if (isOrgProviderControlEnabled(process.env.DEVRELAY_ORG_PROVIDER_DEFAULTS)) {
    const forcedProviders = Object.entries(orgDefaults).filter(([key]) => isOrgAiProviderKey(key));
    if (forcedProviders.length > 0) {
      lines.push('🔒 **組織既定の AI プロバイダー**（個別許可が無い場合は未設定の人にも適用されます）:');
      for (const [key, value] of forcedProviders) {
        lines.push(`  \`${key}\` = ${value}`);
      }
      lines.push('');
    }
  }

  lines.push('**候補モデル**（カタログ外の ID も指定可能）:');
  // 番号で固定できるのは、接続中でツール指定なしの一覧のときだけ
  const numbered = !!current && !tool;
  catalog.forEach((m, i) => {
    lines.push(`  ${numbered ? `${i + 1}. ` : ''}\`${m.id}\` — ${m.name}（${m.description}）`);
  });
  if (numbered) {
    await updateUserContext(context.userId, context.platform, context.chatId, {
      lastListType: scope === 'thread' ? 'model:thread' : 'model',
      lastListItems: catalog.map((m) => m.id),
    });
  }
  lines.push('\n**設定方法:**');
  if (scopedEnabled) {
    lines.push('`l 3` / `l <モデル>` — このプロジェクトのモデルを固定');
    lines.push('`l! 3` / `l! <モデル>` — このスレッドだけ固定');
    lines.push('`l off` / `l! off` — 固定を解除');
    lines.push(`\`l me:<モデル>\` / \`l me:plan:<モデル>\` — 個人設定（${toolLabel}）を変更`);
    lines.push('`l codex` — Codex CLI の設定を表示');
  } else {
    lines.push(`\`l sonnet\` — 現在のツール（${toolLabel}）の Plan/Exec 両方を変更`);
    lines.push('`l plan:haiku` / `l exec:opus` — 現在のツールの片方のみ変更');
    lines.push('`l codex` — Codex CLI の設定を表示');
    lines.push('`l codex:plan:gpt-5.6-terra` — ツールを明示して変更');
  }
  return lines.join('\n');
}

/**
 * プロジェクトモデル固定サイクル（2026-12-07）: `l <値>`（project）/ `l! <値>`（thread）。
 * value=null は固定解除。plan/exec は区別しない。
 */
async function handleModelPin(context: UserContext, scope: 'project' | 'thread', value: string | null): Promise<string> {
  const lang: Language = context.language ?? DEFAULT_CHAT_LANGUAGE;
  const current = await loadModelScope(context);
  if (!current || !context.currentSessionId) return tChat(lang, 'common.notConnected');

  const dbUserId = await resolveDbUserId(context);
  if (scope === 'project' && current.project.machine.userId !== dbUserId) {
    return '❌ プロジェクトのモデルは持ち主だけが変更できます';
  }

  const aiTool = scope === 'thread' ? current.aiTool : current.project.defaultAi;
  const toolLabel = AI_TOOL_NAMES[aiTool] || aiTool;
  if (!isModelSelectableAiTool(aiTool)) return `❌ ${toolLabel} はモデル指定に対応していません`;

  for (const mode of ['plan', 'exec'] as const) {
    if (await isAiSettingLocked(dbUserId ?? context.userId, modelSettingKey(aiTool, mode), process.env.DEVRELAY_ORG_PROVIDER_DEFAULTS)) {
      return `🔒 ${toolLabel} のモデル設定は組織管理者によりロックされています。変更するには管理者に個別許可を依頼してください。`;
    }
  }

  let model: string | null = null;
  let warning = '';
  if (value !== null) {
    const resolved = resolvePinValue(value, AI_MODEL_CATALOG[aiTool].map((m) => m.id));
    if (!resolved.ok) {
      if (resolved.reason === 'ambiguous') {
        return `❌ \`${value}\` は複数のモデルに一致します:\n${(resolved.candidates ?? []).map((id) => `  \`${id}\``).join('\n')}`;
      }
      if (resolved.reason === 'outOfRange') return `❌ ${value} 番のモデルはありません（\`l\` で一覧を確認してください）`;
      if (resolved.reason === 'scopedSyntax') return '❌ 固定はモデル名だけを指定します（plan/exec の区別はありません）。個人設定の変更は `l me:…` です';
      return `❌ モデル ID に使用できない文字が含まれています: \`${value}\``;
    }
    model = resolved.model;
    if (!resolved.inCatalog) warning = `\n⚠️ ${toolLabel} の一覧に無い ID です（打ち間違いでないか確認してください）`;
  }

  if (scope === 'thread') {
    await prisma.session.update({ where: { id: context.currentSessionId }, data: { aiModel: model } });
    return model
      ? `🧵 このスレッドだけ ${toolLabel} のモデルを \`${model}\` に固定しました${warning}`
      : '🧵 このスレッドのモデル固定を解除しました（プロジェクト → 個人設定の順で決まります）';
  }

  await prisma.project.update({ where: { id: current.projectId }, data: { aiModel: model } });
  // `a` が今のスレッドも揃えるのと同じく、今のスレッドの固定は外してプロジェクトに従わせる
  await prisma.session.update({ where: { id: context.currentSessionId }, data: { aiModel: null } });
  const threadNote = current.aiTool !== aiTool
    ? `\n⚠️ このスレッドの AI は ${AI_TOOL_NAMES[current.aiTool] || current.aiTool} のため、このスレッドには効きません（\`a\` で揃えられます）`
    : '';
  return model
    ? `📌 このプロジェクトの ${toolLabel} のモデルを \`${model}\` に固定しました${warning}${threadNote}`
    : '📌 このプロジェクトのモデル固定を解除しました（個人設定に従います）';
}

/** AI モデルを設定する（#309: tool 省略時は現在セッションのツール、#372: 組織ロック時は拒否） */
async function handleModelSet(context: UserContext, target: 'both' | 'plan' | 'exec', model: string, tool?: ModelSelectableAiTool, legacy?: boolean): Promise<string> {
  const targetTool = tool ?? await resolveContextModelTool(context);
  const toolLabel = AI_TOOL_NAMES[targetTool] || targetTool;
  const catalog = AI_MODEL_CATALOG[targetTool];

  // 危険文字（引数・TOML インジェクション対策）は無条件で拒否
  if (isUnsafeModelId(model)) {
    return `❌ モデル ID に使用できない文字が含まれています: \`${model}\``;
  }

  const userId = (await resolveDbUserId(context)) ?? context.userId;

  // #372: 組織AIデフォルトでロックされている場合は変更を拒否する
  const planKey = modelSettingKey(targetTool, 'plan');
  const execKey = modelSettingKey(targetTool, 'exec');
  const keysToCheck = target === 'both' ? [planKey, execKey] : [target === 'plan' ? planKey : execKey];
  for (const key of keysToCheck) {
    if (await isAiSettingLocked(userId, key, process.env.DEVRELAY_ORG_PROVIDER_DEFAULTS)) {
      return `🔒 ${toolLabel} のモデル設定は組織管理者によりロックされています。変更するには管理者に個別許可を依頼してください。`;
    }
  }

  // カタログ一致を優先（大文字小文字を無視）、無ければカタログ外 ID として警告付きで許可
  const matched = catalog.find(m => m.id.toLowerCase() === model.toLowerCase());
  const modelId = matched?.id ?? model;
  const warning = matched ? '' : `\n⚠️ カタログ外の ID です（新モデル等で意図的な場合は無視してください）`;

  if (target === 'both' || target === 'plan') {
    await setUserSetting(userId, modelSettingKey(targetTool, 'plan'), modelId);
  }
  if (target === 'both' || target === 'exec') {
    await setUserSetting(userId, modelSettingKey(targetTool, 'exec'), modelId);
  }

  const targetLabel = target === 'both' ? 'Plan/Exec' : target === 'plan' ? 'Plan' : 'Exec';
  const displayName = matched?.name ?? modelId;
  const legacyHint = legacy ? '\nℹ️ 個人設定の変更は今後 `l me:…` を使ってください（`l <モデル>` はプロジェクトの固定です）' : '';
  return `✅ 個人設定: ${toolLabel} の ${targetLabel} モデルを **${displayName}** (\`${modelId}\`) に変更しました${warning}${legacyHint}`;
}

async function handleAiList(context: UserContext, scope?: 'thread'): Promise<string> {
  const lang: Language = context.language ?? DEFAULT_CHAT_LANGUAGE;
  if (!context.currentSessionId || !context.currentMachineId) {
    return tChat(lang, 'common.notConnectedGuide');
  }

  try {
    const result = await getAiToolList(context.currentMachineId, context.currentSessionId);

    if (!result || result.available.length === 0) {
      return tChat(lang, 'ai.noTools');
    }

    // プロジェクト AI 選択サイクル（2026-12-06）: `(default)` は Agent の機体既定（config.aiTools.default）
    // であり「プロジェクトの席」ではないため、別の印（プロジェクトの既定 AI）を出す。
    const session = await prisma.session.findUnique({
      where: { id: context.currentSessionId },
      select: { project: { select: { defaultAi: true } } },
    });
    const projectDefaultAi = session?.project?.defaultAi;

    const list = result.available.map((tool, i) => {
      const name = AI_TOOL_NAMES[tool] || tool;
      const current = tool === result.currentTool ? ' ✓' : '';
      const defaultMark = tool === result.defaultTool ? ' (default)' : '';
      const projectMark = tool === projectDefaultAi ? tChat(lang, 'ai.projectDefaultMark') : '';
      return `${i + 1}. ${name}${current}${defaultMark}${projectMark}`;
    }).join('\n');

    // Update context for number selection
    // プロジェクト AI 選択サイクル（2026-12-06）: scope='thread'（`a!`）のときは `lastListType` を
    // 'ai:thread' にして、番号選択（handleSelect）でスレッド限定の切り替えに分岐させる
    await updateUserContext(context.userId, context.platform, context.chatId, {
      lastListType: scope === 'thread' ? 'ai:thread' : 'ai',
      lastListItems: result.available
    });

    const scopeHint = scope === 'thread' ? tChat(lang, 'ai.scopeHintThread') : tChat(lang, 'ai.scopeHintProject');
    return tChat(lang, 'ai.listHeader', { list, scopeHint });
  } catch (err) {
    console.error('Failed to get AI tool list:', err);
    return tChat(lang, 'ai.listFailed');
  }
}

async function handleAiSwitch(context: UserContext, tool: string, scope?: 'thread'): Promise<string> {
  const lang: Language = context.language ?? DEFAULT_CHAT_LANGUAGE;
  if (!context.currentSessionId || !context.currentMachineId) {
    return tChat(lang, 'common.notConnected');
  }

  try {
    const result = await switchAiTool(context.currentMachineId, context.currentSessionId, tool as any);

    if (result.success) {
      // AI が変わるスレッドのモデル固定は外す（別の AI のモデル ID を渡さないため）
      await prisma.session.updateMany({
        where: { id: context.currentSessionId, aiTool: { not: tool } },
        data: { aiModel: null }
      });

      // Update session's aiTool in DB
      const updatedSession = await prisma.session.update({
        where: { id: context.currentSessionId },
        data: { aiTool: tool },
        select: { projectId: true }
      });

      // プロジェクト AI 選択サイクル（2026-12-06）: `a`（scope='project'、既定）はプロジェクトの既定
      // AI ツールも更新する（#307。次回このプロジェクトに新規セッションで接続した際に `a` で選んだ
      // ツールが失われず、ask/teamexec/MCP 経由の実行も揃う）。`a!`（scope='thread'）はこのスレッドの
      // aiTool だけを変え、プロジェクトの既定は変えない。
      const { writeProjectDefault } = decideAiSwitchScope({ scope });
      if (writeProjectDefault) {
        // AI が実際に変わるときだけ、プロジェクトのモデル固定も外す
        await prisma.project.updateMany({
          where: { id: updatedSession.projectId, defaultAi: { not: tool } },
          data: { defaultAi: tool, aiModel: null }
        }).catch((err) => {
          console.error('Failed to update project.defaultAi:', err);
        });
      }

      const name = AI_TOOL_NAMES[tool] || tool;
      return writeProjectDefault
        ? tChat(lang, 'ai.switched', { name })
        : tChat(lang, 'ai.switchedThreadOnly', { name });
    } else {
      return tChat(lang, 'ai.switchFailed', { error: result.error || tChat(lang, 'ai.unknownError') });
    }
  } catch (err) {
    console.error('Failed to switch AI tool:', err);
    return tChat(lang, 'ai.switchFailedGeneric');
  }
}

async function handleAiPrompt(
  context: UserContext,
  text: string,
  files?: FileAttachment[],
  missedMessages?: MissedMessage[],
  options: {
    bypassReviewGuard?: boolean;
    persistedUserContent?: string;
    permissionPolicy?: 'interactive' | 'strictReadonly';
  } = {},
): Promise<string> {
  const lang: Language = context.language ?? DEFAULT_CHAT_LANGUAGE;
  console.log(`📝 handleAiPrompt called with text: ${text.substring(0, 50)}...`);
  console.log(`   Session: ${context.currentSessionId}, Machine: ${context.currentMachineId}`);
  if (files && files.length > 0) {
    console.log(`   Files: ${files.map(f => f.filename).join(', ')}`);
  }
  if (missedMessages && missedMessages.length > 0) {
    console.log(`   Missed messages: ${missedMessages.length}`);
  }

  if (context.currentSessionId && !options.bypassReviewGuard && getReviewRunPhase(context.currentSessionId)) {
    return lang === 'ja' ? '⚠️ レビュー中です。完了後に送ってください。' : '⚠️ A review is in progress. Send your message after it finishes.';
  }

  // プロジェクト未接続の場合、自動再接続を試みる
  if (!context.currentSessionId || !context.currentMachineId) {
    // 前回の接続先がある場合は自動再接続を試みる
    if (context.lastProjectId) {
      console.log(`🔄 Auto-reconnecting to last project: ${context.lastProjectId}`);
      const reconnectResult = await handleContinue(context);

      // 再接続成功（「🚀」で始まる）なら、そのままプロンプトを続行
      if (reconnectResult.startsWith('🚀')) {
        // context が更新されているので、再取得
        const updatedContext = await getUserContext(context.userId, context.platform, context.chatId);

        if (updatedContext.currentSessionId && updatedContext.currentMachineId) {
          // 再接続成功メッセージを取得（マシン名・プロジェクト名を含む）
          const machine = await prisma.machine.findFirst({
            where: { id: updatedContext.currentMachineId, deletedAt: null }
          });
          const projectName = updatedContext.currentProjectName || context.lastProjectId.split('/').pop() || context.lastProjectId;
          // 表示名は displayName ?? name
          const machineName = machine?.displayName ?? machine?.name ?? 'Unknown';

          console.log(`✅ Auto-reconnect successful: ${machineName}/${projectName}`);

          // 再接続メッセージを先に送信（Discord/Telegram に直接送信）
          const reconnectMessage = tChat(lang, 'exec.reconnected', { machine: machineName, project: projectName });
          await sendMessage(updatedContext.platform, updatedContext.chatId, reconnectMessage);

          // AI にプロンプト送信（再帰呼び出し）- 結果をそのまま返す
          return handleAiPrompt(updatedContext, text, files, missedMessages, options);
        }
      }
      // 再接続失敗（オフラインなど）→ エラーメッセージを返す
      return reconnectResult;
    }

    // 前回の接続先がない場合
    return tChat(lang, 'common.notConnectedGuide');
  }

  // Agent 再起動後の場合、Agent 側の sessionInfoMap がクリアされているため
  // セッションを再開始してから プロンプトを送信する
  if (isAgentRestarted(context.currentMachineId)) {
    console.log(`🔄 Agent was restarted, re-establishing session for ${context.currentMachineId}`);

    // 旧セッションの進捗トラッカーをクリーンアップ
    stopProgressTracking(context.currentSessionId);

    // DB から対象セッションのプロジェクト情報を取得
    const oldSession = await prisma.session.findUnique({
      where: { id: context.currentSessionId },
      include: { project: true }
    });

    if (!oldSession) {
      clearAgentRestarted(context.currentMachineId);
      return tChat(lang, 'exec.sessionInfoNotFound');
    }

    // スレッド管理 サイクル6（事象1対策）: 新しい Session 行は作らず、同一 sessionId のまま
    // 再確立する（agentScopeId 等も一切変わらない）。`isAgentRestarted` は WS 再接続のたびに
    // 立つため（Agent プロセス自体が再起動していなくても立つ）、毎回 createSession していた
    // 旧実装はそれ自体が「送信が新規スレッドに入る」バグの直接原因だった。Agent 側は未知の
    // sessionId を自動初期化する自己修復を持ち、同一 sessionId への session:start 再送は
    // Agent 側で冪等なので、サーバー側で新規 Session を作る必要は無い。
    const reactivation = decideSessionReactivation({ status: oldSession.status });
    if (reactivation.shouldReactivate) {
      await prisma.session.update({ where: { id: context.currentSessionId }, data: reactivation.data });
    }

    // clearSessionsForMachine 等で participants マップから消えている可能性があるため必ず再登録する
    // （既に登録済みでも addParticipant は重複追加しない実装のため無害）。
    addParticipant(context.currentSessionId, context.platform, context.chatId);

    // Agent に server:session:start を送信（Agent 側の sessionInfoMap を初期化）
    const { agentScopeId: reestablishedPromptScopeId } = await resolveScopeOptionsForSession(context.currentSessionId);
    await startAgentSession(
      context.currentMachineId,
      context.currentSessionId,
      oldSession.project.name,
      oldSession.project.path,
      oldSession.aiTool as any,
      reestablishedPromptScopeId
    );

    // フラグをクリア（次回以降は通常フロー）
    clearAgentRestarted(context.currentMachineId);
    console.log(`✅ Session re-established (same id, no fork): ${context.currentSessionId}`);
  }

  // Save missed messages to DB (for history)
  if (missedMessages && missedMessages.length > 0) {
    for (const msg of missedMessages) {
      await prisma.message.create({
        data: {
          sessionId: context.currentSessionId,
          role: msg.role === 'user' ? 'user' : 'ai',
          content: msg.content,
          platform: context.platform,
          createdAt: msg.timestamp
        }
      });
    }
  }

  // Save user message（添付ファイルがあれば MessageFile も同時作成）
  const userMessage = await prisma.message.create({
    data: {
      sessionId: context.currentSessionId,
      role: 'user',
      content: options.persistedUserContent ?? text,
      platform: context.platform,
      files: files && files.length > 0 ? {
        create: files.map(f => ({
          filename: f.filename,
          mimeType: f.mimeType,
          size: f.size,
          content: Buffer.from(f.content, 'base64'),
          direction: 'input',
        })),
      } : undefined,
    }
  });

  // 添付ファイルの埋め込みを非同期生成（fire-and-forget）
  if (files && files.length > 0) {
    processMessageFilesEmbedding(userMessage.id).catch(err =>
      console.error('[Embedding] fire-and-forget error:', err.message));
  }

  console.log(`📤 Sending prompt to agent ${context.currentMachineId}`);

  // セッション情報を取得（Agent 再起動時の自動初期化用に projectPath と aiTool を送信）
  const currentSession = await prisma.session.findUnique({
    where: { id: context.currentSessionId },
    include: { project: { select: { path: true } } }
  });

  // Start progress tracking (sends initial message)
  await startProgressTracking(context.currentSessionId);

  // #309: model は渡さず sendPromptToAgent 側（agent-manager.ts）で aiTool に応じたモデル設定を解決する
  // （command-handler で claude 固定キーを直読みすると codex 等の他ツールに対応できないため。単一情報源化）

  // Send to agent with files and missed messages
  // エラー時はトラッカーをクリーンアップして永遠にスタックしないようにする
  try {
    // スレッド管理 cycle1: このスレッドの scope を解決して agent へ渡す（従来スレッドは {} = 無変更）。
    const promptScopeOptions = await resolveScopeOptionsForSession(context.currentSessionId);
    await sendPromptToAgent(
      context.currentMachineId,
      context.currentSessionId,
      text,
      context.userId,
      files,
      missedMessages,
      currentSession?.project.path,
      currentSession?.aiTool as AiTool | undefined,
      false,  // forceNewSession
      undefined, // model: 未指定（UserSettings から補完）
      undefined, // language: 未指定（UserSettings から補完）
      // プランモード書き込みゲート穴の根治: chat 経路のプランターンにも strictReadonly を適用する。
      // キルスイッチ DEVRELAY_PLAN_STRICT_CHAT=0 で従来の 'interactive' に戻せる（chat のみに作用）。
      options.permissionPolicy ?? resolvePermissionPolicy('chat', { strictChatPlan: process.env.DEVRELAY_PLAN_STRICT_CHAT !== '0' }),
      promptScopeOptions,
    );
    touchSessionActivity(context.currentSessionId);
  } catch (error) {
    stopProgressTracking(context.currentSessionId);
    throw error;
  }

  // Return empty since progress message is already sent
  return '';
}

/**
 * testflight コマンドハンドラ
 * サービスの一覧・作成・削除・詳細表示を処理
 */
async function handleTestflight(
  context: UserContext,
  command: Extract<UserCommand, { type: 'testflight' }>
): Promise<string> {
  console.log(`🚀 handleTestflight: subcommand=${command.subcommand}, name=${'name' in command ? command.name : '(none)'}, userId=${context.userId}`);

  // DEVRELAY_TESTFLIGHT=0 で無効化（社内オンプレ移設対応）。
  // testflight は sudo/pm2/systemctl/Caddy 前提のため、それらが無い環境では
  // help を含めて全サブコマンドを未対応として返す。
  if (!isTestflightEnabled(process.env.DEVRELAY_TESTFLIGHT)) {
    return '⚠️ この DevRelay インスタンスでは testflight 機能は無効化されています。';
  }

  // help は DB アクセス不要なので early return
  if (command.subcommand === 'help') {
    return getTestflightHelpText();
  }

  const dbUserId = await resolveDbUserId(context);
  if (!dbUserId) {
    console.log(`🚀 handleTestflight: dbUserId not found for ${context.userId}`);
    return '⚠️ WebUI アカウントに連携されていません。\n\n'
      + '`link` コマンドでリンクコードを取得し、WebUI の Settings ページで入力してください。';
  }
  console.log(`🚀 handleTestflight: dbUserId=${dbUserId}`);

  let result: string;
  switch (command.subcommand) {
    case 'list':
      result = await listTestflightServices(dbUserId);
      break;
    case 'create':
      result = await createTestflightService(dbUserId, command.name, command.template);
      break;
    case 'remove':
      result = await removeTestflightService(dbUserId, command.name);
      break;
    case 'copy':
      result = await copyTestflightService(dbUserId, command.srcName, command.destName);
      break;
    case 'info':
      result = await getTestflightServiceInfo(dbUserId, command.name);
      break;
    default:
      result = '❓ 不明なサブコマンドです。`testflight help` で詳細ヘルプを表示できます。';
  }
  console.log(`🚀 handleTestflight: result (${result.length} chars): ${result.substring(0, 100)}...`);
  return result;
}

/**
 * テストフライト専用の詳細ヘルプテキストを生成
 */
function getTestflightHelpText(): string {
  return `
🛫 **TestFlight ヘルプ**

サブドメイン付きサービスを自動作成・管理するコマンドです。
作成したサービスは \`<name>.devrelay.io\` で即アクセスできます。

**基本コマンド**
\`testflight\` - サービス一覧を表示
\`testflight <name>\` - 新規サービス作成（プレースホルダー）
\`testflight cp <src> <dest>\` - サービスを複製（DB データ含む）
\`testflight rm <name>\` - サービスをアーカイブ（削除）
\`testflight info <name>\` - サービスの詳細情報を表示
\`testflight help\` - このヘルプを表示

**テンプレートオプション**
\`testflight <name> --phaser\` - Phaser 3 ゲームプロジェクトを作成

**--phaser テンプレート詳細**
Vite + Phaser 3 + TypeScript のゲーム開発環境を自動構築します。
- サンプル: 棒消し（Nim）対戦ゲーム + マッチメイキング + CPU 対戦 + 管理画面（/stats）
- HMR 対応の dev サーバーが PM2 で常駐起動（プロセス名: \`tf-<name>\`）
- Discord/Telegram から AI にゲーム改造指示が可能
- 画面サイズ: 480x720（モバイルファースト、Scale.FIT）

**サービス名ルール**
- 英小文字で始まる、英小文字・数字・ハイフンの組み合わせ
- 3〜30文字
- 予約語不可: devrelay, app, api, www, admin, test, staging, prod

**ポート自動採番**
- 新規サービスのポートは自動採番レンジ 9300-9499 から割り当てられます
- 手動で Caddy サイトを作る場合は 9001-9299 側から選んでください（衝突防止）

**例**
\`testflight mygame --phaser\` → https://mygame.devrelay.io に Nim 対戦ゲーム
\`testflight mysite\` → https://mysite.devrelay.io にプレースホルダー
\`testflight cp mygame newgame\` → mygame を newgame に複製（リネーム代わり）
`.trim();
}

// -----------------------------------------------------------------------------
// Cross-project query
// -----------------------------------------------------------------------------

/** #295: ask / teamexec の宛先候補（マシン情報付きプロジェクト） */
type CrossTargetProject = Project & {
  machine: { id: string; name: string; displayName: string | null; status: string; userId: string };
  /** クロスユーザー Team（Phase 1: ask のみ）経由の候補の場合のみ付与される */
  crossTeam?: { teamId: string; grantId: string };
};

/**
 * #295: ask / teamexec の宛先を「Team に登録済みのプロジェクト」から解決する
 *
 * 従来は全プロジェクト（実運用で 330 件）から `findFirst` で先頭 1 件を取っており、
 * 同名プロジェクトがあると宛先を取り違えた（#294 の暴走の一因）。
 * チャットは発信元マシンが曖昧なため、許可集合は「ユーザーが所有する Team のメンバー全体」とする。
 *
 * @param dbUserId ユーザー ID
 * @param targetProjectName 指定されたプロジェクト名
 * @param includeCrossTeam true の場合のみ、クロスユーザー Team の ask 候補も母集団に加える
 *   （DEVRELAY_CROSS_TEAM が有効な場合のみ実際に候補が増える）。teamexec（exec）経路からは
 *   常に false で呼ぶ — Phase 1 では teamexec は同一ユーザーのみに留める。
 * @returns 解決できたプロジェクト、または呼び出し元がそのまま返すエラーメッセージ
 */
async function resolveCrossTargetByName(
  dbUserId: string,
  targetProjectName: string,
  includeCrossTeam: boolean = false,
): Promise<{ ok: false; error: string } | { ok: true; project: CrossTargetProject; legacy: boolean }> {
  const includeMachine = { machine: { select: { id: true, name: true, displayName: true, status: true, userId: true } } } as const;

  // 移行措置: Team を 1 つも作っていないユーザーは従来どおり全プロジェクトを対象にする
  const teamCount = await prisma.team.count({ where: { userId: dbUserId } });
  const ownCandidates: CrossTargetProject[] = await prisma.project.findMany({
    where: {
      deletedAt: null,
      machine: { userId: dbUserId, deletedAt: null },
      ...(teamCount > 0 ? { teamMembers: { some: { team: { userId: dbUserId } } } } : {}),
    },
    include: includeMachine,
  });

  // クロスユーザー Team（Phase 1: ask のみ）の候補を母集団に加える。キルスイッチ OFF なら
  // 常に空配列が返るため、この行自体は既存の候補集合に一切影響しない。
  const crossCandidates: CrossTargetProject[] = includeCrossTeam
    ? await listCrossTeamAskCandidateProjects(dbUserId)
    : [];
  const candidates: CrossTargetProject[] = [...ownCandidates, ...crossCandidates];

  const label = (p: CrossTargetProject) => p.displayName ?? p.name;
  // #Phase1-bug: 照合は matchCrossTargetCandidates() に一本化する（表示名のみを見る。
  // name を副次キーにすると「表示名を変えて一意にする」という案内が機能しなくなるバグがあった。
  // 2026-11-08 実機テストで発見、詳細は cross-target-name-match.ts のコメント参照）
  const matches = matchCrossTargetCandidates(candidates, targetProjectName);

  const format = (list: CrossTargetProject[]) => list
    .map(p => `  - ${label(p)} (${p.machine.displayName ?? p.machine.name})${p.machine.status === 'online' ? '' : ' ⏸ offline'}`)
    .join('\n');

  if (matches.length === 0) {
    return {
      ok: false,
      error: `❌ "${targetProjectName}" は宛先として登録されていません。\n\n`
        + (candidates.length > 0 ? `送信できる宛先:\n${format(candidates)}\n\n` : '')
        + 'WebUI の Team ページで宛先プロジェクトを登録してください。',
    };
  }

  // #294 と同じ思想: 複数一致は勝手に選ばず候補を提示して中止する
  if (matches.length > 1) {
    return {
      ok: false,
      error: `❌ "${targetProjectName}" に一致する宛先が ${matches.length} 件あります。宛先を特定できません。\n\n`
        + `候補:\n${format(matches)}\n\n`
        + 'プロジェクトの表示名を変えて一意にするか、WebUI の Team ページで登録を整理してください。',
    };
  }

  return { ok: true, project: matches[0], legacy: teamCount === 0 };
}

/** 他プロジェクトのエージェントに質問を投げる */
async function handleAskMember(
  context: UserContext,
  targetProjectName: string,
  question: string,
): Promise<string> {
  const lang: Language = context.language ?? DEFAULT_CHAT_LANGUAGE;

  // #335（ゲート⑤）: 長さ検証は関数の先頭、いかなる状態変更（sendMessage/session.create/
  // message.create/AIへの送信）よりも前に行う。`runCrossProjectAsk()` 内でも同じ検証を行うが
  // （新 web:cross:ask 経路の単独防御のため）、チャット経路はそれより前の sendMessage 等の
  // 副作用も避ける必要があるため、ここでも先頭で検証する（冗長だが安全側）。
  const askLengthCheck = validateHumanTextLength(question, ASK_QUESTION_MAX_LENGTH);
  if (!askLengthCheck.ok) {
    return tChat(lang, 'humanText.questionTooLong', {
      rawLength: String(askLengthCheck.rawLength),
      limit: String(askLengthCheck.limit)
    });
  }

  const dbUserId = await resolveDbUserId(context);
  if (!dbUserId) {
    return '⚠️ WebUI アカウントに連携されていません。`link` コマンドでリンクしてください。';
  }

  // #295 / クロスユーザー Team（Phase 1）: Team に登録済みの宛先から解決
  // （同名が複数あれば候補を提示して中止。includeCrossTeam=true でクロス候補も対象にする）
  const resolved = await resolveCrossTargetByName(dbUserId, targetProjectName, true);
  if (!resolved.ok) return resolved.error;
  const targetProject = resolved.project;

  if (targetProject.machine.status !== 'online' || !isAgentConnected(targetProject.machine.id)) {
    const machineName = targetProject.machine.displayName ?? targetProject.machine.name;
    return `⚠️ ${targetProject.name} のエージェント (${machineName}) はオフラインです。`;
  }

  // フィードバック送信（非同期で先に表示）
  await sendMessage(context.platform, context.chatId, `🔗 ${targetProject.name} に質問中...`);

  // Phase C: 実行本体は cross-ask-runner.ts に抽出済み（WebUI の web:cross:ask と共用）。
  // #335 の長さ検証・humanTextMeta・Session 作成・監査記録・executorUserId/requesterUserId の
  // 分離は全てそちら側の責務。ここでは結果をチャット向けの文言に整形するだけ。
  const result = await runCrossProjectAsk({
    targetProject,
    requesterUserId: dbUserId,
    question,
    platform: context.platform,
    sourceProjectName: context.currentProjectName,
  });

  if (result.ok) {
    return `💬 **${targetProject.name}** の回答:\n\n${result.output}`;
  }
  if (result.kind === 'tooLong') {
    return tChat(lang, 'humanText.questionTooLong', {
      rawLength: String(result.rawLength),
      limit: String(result.limit),
    });
  }
  if (result.kind === 'busy') {
    return `⚠️ ${result.message}`;
  }
  if (result.kind === 'rateLimited') {
    // サイクルC2（G-11）: 5分窓のレート制限
    return `⚠️ ${result.message}`;
  }
  if (result.kind === 'denied') {
    // サイクルG: 宛先 Agent 未更新 or 読み取り専用を強制できない AI のため拒否
    return result.message;
  }
  return `❌ ${targetProject.name} への質問が失敗しました: ${result.message}`;
}

/**
 * サイクルC3a-1: `askreset <project>` コマンド。クロス ask の記憶をリセットする
 * （WebUI の `POST /api/cross-team/projects/:projectId/reset` と同じ `resetCrossAskMemory()` を
 * 呼ぶ共用ロジック）。`x`（会話クリア）と異なり 2 段確認はしない——失うのは相手 AI の記憶だけで、
 * 所有者側のファイル・プランは一切変更されないため。
 */
async function handleAskReset(context: UserContext, targetProjectName: string): Promise<string> {
  const lang: Language = context.language ?? DEFAULT_CHAT_LANGUAGE;

  const dbUserId = await resolveDbUserId(context);
  if (!dbUserId) {
    return '⚠️ WebUI アカウントに連携されていません。`link` コマンドでリンクしてください。';
  }

  // #295 / クロスユーザー Team（Phase 1）: ask と同じ母集団解決（includeCrossTeam=true）
  const resolved = await resolveCrossTargetByName(dbUserId, targetProjectName, true);
  if (!resolved.ok) return resolved.error;
  const targetProject = resolved.project;

  if (!isCrossAskResetEnabled(process.env.DEVRELAY_CROSS_ASK_RESET)) {
    return lang === 'ja'
      ? '⚠️ askreset は現在無効化されています（DEVRELAY_CROSS_ASK_RESET=0）。'
      : '⚠️ askreset is currently disabled (DEVRELAY_CROSS_ASK_RESET=0).';
  }

  if (!targetProject.crossTeam) {
    // 同一ユーザー宛は記憶機構そのものが無い（resume/案B前置はクロスユーザー ask 限定）
    return lang === 'ja'
      ? `ℹ️ ${targetProject.name} は自分のプロジェクトのため、リセットは不要です。`
      : `ℹ️ ${targetProject.name} is your own project; no reset is needed.`;
  }

  const result = await resetCrossAskMemory(dbUserId, {
    id: targetProject.id,
    path: targetProject.path,
    machine: { id: targetProject.machine.id, userId: targetProject.machine.userId },
    crossTeam: targetProject.crossTeam,
  });

  if (!result.ok) {
    // targetProject.crossTeam が有るのに notCrossUser が返るのは構造的に起きない（呼び出し側の
    // バグ）。素直に失敗として報告する。
    return `❌ ${targetProject.name} のリセットに失敗しました。`;
  }

  return lang === 'ja'
    ? `🧹 ${targetProject.name} への質問の記憶をリセットしました。次の質問から覚えていません。`
    : `🧹 Reset the conversation memory for ${targetProject.name}. It will not remember past questions starting with the next ask.`;
}

/**
 * teamexec コマンド: 他プロジェクトに exec モードで実行依頼する
 * ask と異なり、プランを飛ばして直接実装を実行する
 */
async function handleTeamExec(
  context: UserContext,
  targetProjectName: string,
  instruction: string,
  instructionOrigin: string = 'human',
): Promise<string> {
  const lang: Language = context.language ?? DEFAULT_CHAT_LANGUAGE;

  // #335（ゲート⑥ + F3）: 長さ検証は関数の先頭、いかなる状態変更よりも前に行う。
  // instructionOrigin==='human' のときのみ検証する（直接呼び出し(command-parser.ts経由)の既定は
  // 'human'。handleExec からの F3 転送では 'system'（w 等の DevRelay 自身が生成した固定文）の
  // 場合があり、その場合は #334 ゲート②と同じく検証対象外）。
  if (instructionOrigin === 'human') {
    const teamexecLengthCheck = validateHumanTextLength(instruction, TEAMEXEC_INSTRUCTION_MAX_LENGTH);
    if (!teamexecLengthCheck.ok) {
      return tChat(lang, 'humanText.tooLong', {
        rawLength: String(teamexecLengthCheck.rawLength),
        limit: String(teamexecLengthCheck.limit)
      });
    }
  }

  const dbUserId = await resolveDbUserId(context);
  if (!dbUserId) {
    return '⚠️ WebUI アカウントに連携されていません。`link` コマンドでリンクしてください。';
  }

  // #295: Team に登録済みの宛先から解決（同名が複数あれば候補を提示して中止）
  const resolved = await resolveCrossTargetByName(dbUserId, targetProjectName);
  if (!resolved.ok) return resolved.error;
  const targetProject = resolved.project;

  if (targetProject.machine.status !== 'online' || !isAgentConnected(targetProject.machine.id)) {
    const machineName = targetProject.machine.displayName ?? targetProject.machine.name;
    return `⚠️ ${targetProject.name} のエージェント (${machineName}) はオフラインです。`;
  }

  // フィードバック送信（非同期で先に表示）
  await sendMessage(context.platform, context.chatId, `🔧 ${targetProject.name} に実行依頼中...`);

  // 一時セッション作成（teamexec_ プレフィックスで Conversations ページ区別用）
  const tempSessionId = `teamexec_${crypto.randomUUID()}`;
  await prisma.session.create({
    data: {
      id: tempSessionId,
      userId: dbUserId,
      machineId: targetProject.machine.id,
      projectId: targetProject.id,
      aiTool: targetProject.defaultAi,
      status: 'active',
      lastActiveAt: new Date(),
    },
  });

  // ユーザーの指示を DB に保存（Conversations ページで表示するため）
  // 送信元プロジェクト名を保存（クロスクエリの送信元表示用）
  // #335: content は raw text（[teamexec] プレフィックス付き、②の [exec] と同じ扱い）を無切り詰めで
  // 保存し、instructionOrigin==='human' のときのみ humanTextMeta で監査メタを記録する
  // （rawRef='message.content' で本行が raw の所在であることを示す）。
  const teamexecHumanTextMeta =
    instructionOrigin === 'human'
      ? buildHumanTextMeta({
          kind: 'teamexec',
          rawLength: instruction.length,
          limit: TEAMEXEC_INSTRUCTION_MAX_LENGTH,
          neutralized: neutralizeHumanInputTag(instruction).count,
          rawRef: 'message.content',
        })
      : undefined;
  await prisma.message.create({
    data: {
      sessionId: tempSessionId,
      role: 'user',
      content: `[teamexec] ${instruction}`,
      platform: context.platform,
      sourceProjectName: context.currentProjectName ?? undefined,
      ...(teamexecHumanTextMeta ? { humanTextMeta: teamexecHumanTextMeta } : {}),
    },
  });

  try {
    // #335: instructionOrigin==='human' のときのみ provenance fence で囲む。
    // 'system'（F3 経由の w 等）はそのまま無変更で渡す（#314/#315 の判定に影響させない）。
    const result = await executeCrossProjectExec(
      targetProject.machine.id,
      tempSessionId,
      targetProject.name,
      targetProject.path,
      targetProject.defaultAi as AiTool,
      fenceIfHuman('teamexec', instruction, instructionOrigin),
      dbUserId,
    );

    await prisma.session.update({
      where: { id: tempSessionId },
      data: { status: 'ended', endedAt: new Date() },
    });

    // teamexec 成功 → 接続プロジェクトとして記憶（以降の exec/w がこのプロジェクトに転送される）
    context.lastRemoteProjectId = targetProject.id;
    context.lastRemoteProjectName = targetProject.displayName ?? targetProject.name;

    return `🔧 **${targetProject.name}** の実行結果:\n\n${result.output}\n\n🔗 ${targetProject.name} に接続中（\`e\` / \`w\` はこのプロジェクトに転送されます。\`d\` で解除）`;
  } catch (error: any) {
    await prisma.session.update({
      where: { id: tempSessionId },
      data: { status: 'ended', endedAt: new Date() },
    }).catch(() => {});

    return `❌ ${targetProject.name} への実行依頼が失敗しました: ${error.message}`;
  }
}

/**
 * 接続プロジェクト（teamexec 先）を解除する
 * 解除後、exec/w コマンドは自身のプロジェクトに戻る
 */
async function handleDisconnectRemote(context: UserContext): Promise<string> {
  const lang: Language = context.language ?? DEFAULT_CHAT_LANGUAGE;
  if (!context.lastRemoteProjectId) {
    return tChat(lang, 'disconnect.notConnected');
  }

  const remoteName = context.lastRemoteProjectName || context.lastRemoteProjectId;
  context.lastRemoteProjectId = undefined;
  context.lastRemoteProjectName = undefined;

  return tChat(lang, 'disconnect.done', { name: remoteName });
}

/**
 * `login`: Claude リモート再ログインフローを開始する（#326 Phase2）。
 * WebUI 限定（§3.1）: グループチャンネルで実行されると閲覧者が URL を先に開いて自分のアカウントで
 * ログインしマシンを乗っ取れるため、Agent へ一切送らずここで即 return する。
 * 開始自体は破壊的でない（URL を出すだけ）ため handleUpdate 型の2段階確認は不要。
 */
async function handleLogin(context: UserContext): Promise<string> {
  const lang: Language = context.language ?? DEFAULT_CHAT_LANGUAGE;
  if (context.platform !== 'web') {
    return tChat(lang, 'claudeLogin.webOnly');
  }
  if (!context.currentMachineId) {
    return tChat(lang, 'claudeLogin.offline');
  }

  // WebUI のリクエスト元タブに結果を返すため projectId を解決（handleUpdate と同じ手法）
  let projectId: string | undefined;
  if (context.currentSessionId) {
    const session = await prisma.session.findUnique({
      where: { id: context.currentSessionId },
      select: { projectId: true },
    });
    projectId = session?.projectId;
  }

  const result = startClaudeLogin(context.currentMachineId, context.platform, context.chatId, projectId, lang);
  if (!result.ok) {
    return tChat(lang, 'claudeLogin.offline');
  }
  // 実際の URL は Agent からの agent:claude:login:url 受信後に非同期でチャットへ中継される（agent-manager.ts）。
  // URL 取得まで数十秒かかりうるため、ここで即時 ack を返し「無反応に見える」問題を解消する（#341）。
  const machine = await prisma.machine.findUnique({
    where: { id: context.currentMachineId },
    select: { displayName: true, name: true },
  }).catch(() => null);
  const label = machine?.displayName || machine?.name || context.currentMachineId;
  return tChat(lang, 'claudeLogin.starting', { machine: label });
}

/**
 * `login <code#state>`: 認可コードの投入（#326 Phase2）。
 * 形式検証（validateOAuthCode）は agent-manager.ts の submitClaudeLoginCode 内で行う。
 *
 * §3.1 の再確認: platform チェックは「開始」だけでなく「投入」にも必須。`pendingClaudeLogin` は
 * machineId のみをキーにしており platform/chatId を条件に含まないため、同じマシンに接続した
 * 別プラットフォームのユーザーが web 発のフローへ横から自分のコードを投入して乗っ取れてしまう
 * （URL を勝手に開いて自分のアカウントでログインし、コードだけ先に貼るケース）。
 * 「進行中フローが存在する＝web 経由」という前提は投入者自身の platform を保証しないため誤り。
 */
async function handleLoginCode(context: UserContext, code: string): Promise<string> {
  const lang: Language = context.language ?? DEFAULT_CHAT_LANGUAGE;
  if (context.platform !== 'web') {
    return tChat(lang, 'claudeLogin.webOnly');
  }
  if (!context.currentMachineId) {
    return tChat(lang, 'claudeLogin.offline');
  }

  const result = submitClaudeLoginCode(context.currentMachineId, code);
  if (!result.ok) {
    return tChat(lang, result.reason === 'noFlow' ? 'claudeLogin.noFlow' : 'claudeLogin.invalidCode');
  }
  // 成功/失敗は Agent からの agent:claude:login:result 受信後に非同期でチャットへ中継される。
  // ここで即時 ack を返し「無反応に見える」問題を解消する（#341）。
  return tChat(lang, 'claudeLogin.codeAccepted');
}

/**
 * `login cancel`: 進行中の再ログインフローを中断する（#326 Phase2）。
 * 乗っ取りには使えない操作だが、web 限定フローへ他プラットフォームから干渉できないよう
 * start/code と同じ境界を一貫して適用する。
 */
async function handleLoginCancel(context: UserContext): Promise<string> {
  const lang: Language = context.language ?? DEFAULT_CHAT_LANGUAGE;
  if (context.platform !== 'web') {
    return tChat(lang, 'claudeLogin.webOnly');
  }
  if (!context.currentMachineId) {
    return tChat(lang, 'claudeLogin.offline');
  }

  const result = cancelClaudeLogin(context.currentMachineId);
  if (!result.ok) {
    return tChat(lang, 'claudeLogin.noFlow');
  }
  return tChat(lang, 'claudeLogin.cancelled');
}

// -----------------------------------------------------------------------------
// スレッド引継ぎ（`n` = next thread）
//
// `n make` : 元のスレッドで、そのスレッドの AI に引継ぎ書を書かせる（読み取り専用の 1 ターン）。
//            Agent が doc/handover/<stamp>_<元ID>.md（未使用）に保存し、DB の handoverDoc に控える
// `n`      : 新しいスレッドで、このプロジェクトの作成済み引継ぎ書を最大 9 件、作成が新しい順に一覧表示
// `n 1`    : 選んだ引継ぎ書を今のスレッドに設定する（AI は呼ばない）。元スレッドはそのまま残す
// -----------------------------------------------------------------------------

/** 引継ぎ処理中のスレッド（同じスレッドで `n make` / `n 1` が二重に走るのを防ぐ） */
const handoverInFlight = new Set<string>();

/** 引継ぎ元候補（作成済み引継ぎ書）を集める。`n` と、一覧を忘れた後の `n 1` の両方で使う */
async function collectHandoverCandidates(currentSession: {
  id: string;
  projectId: string;
  userId: string;
  handoverFromSessionId: string | null;
}): Promise<HandoverThreadRow[]> {
  const rows = await prisma.session.findMany({
    where: {
      projectId: currentSession.projectId,
      userId: currentSession.userId,
      id: { not: currentSession.id },
      handoverDoc: { not: null },
    },
    orderBy: { handoverDocAt: 'desc' },
    take: 50,
    select: {
      id: true,
      title: true,
      lastActiveAt: true,
      handoverDocAt: true,
      messages: { where: { role: 'user' }, orderBy: { createdAt: 'asc' }, take: 1, select: { content: true } },
    },
  });
  const mapped: HandoverThreadRow[] = rows.map((r) => ({
    id: r.id,
    title: r.title,
    lastActiveAt: r.lastActiveAt,
    handoverDocAt: r.handoverDocAt,
    hasHandoverDoc: true,
    firstUserMessage: r.messages[0]?.content ?? null,
  }));
  // 使用中の引継ぎ元は一覧から外す（「別の引継ぎを使うと元の引継ぎは消えます」の運用）
  const exclude = currentSession.handoverFromSessionId ? [currentSession.handoverFromSessionId] : [];
  return selectHandoverCandidates(mapped, currentSession.id, undefined, exclude);
}

/**
 * `n make`: 今のスレッドの AI に引継ぎ書を書かせて、未使用ファイルとして保存する。
 * 前回の作成以降に会話が進んでいなければ AI を呼ばず、前回の引継ぎ書のままにする。
 * AI の返答（引継ぎ書本文）は通常の応答と同じくこのスレッドのチャットに表示・通知される。
 */
async function handleHandoverMake(context: UserContext): Promise<string> {
  const lang: Language = context.language ?? DEFAULT_CHAT_LANGUAGE;
  if (!isThreadHandoverEnabled(process.env.DEVRELAY_THREAD_HANDOVER)) {
    return tChat(lang, 'handover.disabled');
  }
  const sessionId = context.currentSessionId;
  if (!sessionId) {
    return tChat(lang, 'handover.notConnected');
  }
  if (handoverInFlight.has(sessionId)) {
    return tChat(lang, 'handover.busy');
  }
  handoverInFlight.add(sessionId);
  try {
    const session = await prisma.session.findUnique({
      where: { id: sessionId },
      include: { project: true },
    });
    if (!session) return tChat(lang, 'common.sessionNotFound');

    const machineId = session.machineId;
    if (!isAgentConnected(machineId)) return tChat(lang, 'handover.offline');
    if (!agentHasCapability(machineId, 'thread-handover-make')) return tChat(lang, 'handover.makeAgentOutdated');
    if (session.project.terminalMode) return tChat(lang, 'handover.terminalMode');
    if (isSessionRunning(sessionId)) return tChat(lang, 'handover.currentRunning');

    // 前回の作成以降に会話が無ければ、そのまま使える
    if (
      session.handoverDocStamp &&
      isValidHandoverStamp(session.handoverDocStamp) &&
      canReuseHandoverDoc({ handoverDoc: session.handoverDoc, handoverDocAt: session.handoverDocAt, lastActiveAt: session.lastActiveAt })
    ) {
      return tChat(lang, 'handover.makeUnchanged', { file: buildHandoverFileName(session.handoverDocStamp, sessionId) });
    }

    const conversationCount = await prisma.message.count({
      where: { sessionId, role: { in: ['user', 'ai'] } },
    });
    if (conversationCount === 0) return tChat(lang, 'handover.makeEmptyThread');

    await sendMessage(context.platform, context.chatId, tChat(lang, 'handover.generating'), undefined, session.projectId, sessionId).catch(() => {});

    const sessionTitle = handoverThreadLabel({ id: session.id, title: session.title });
    const prompt = getHandoverPrompt(lang);
    const turnStartedAt = new Date();
    let output: string;
    try {
      const scope = await resolveScopeOptionsForSession(sessionId);
      const result = await runHandoverTurn({
        machineId,
        sessionId,
        projectName: session.project.name,
        projectPath: session.project.path,
        aiTool: session.aiTool as AiTool,
        agentScopeId: scope.agentScopeId,
        prompt,
        userId: session.userId,
        language: lang,
        timeoutMs: HANDOVER_TURN_TIMEOUT_MS,
      });
      output = result.output;
    } catch (err) {
      return tChat(lang, 'handover.failed', { error: (err as Error).message });
    }

    const createdAt = new Date();
    const doc = buildHandoverDocument(sanitizeAiAnswer(output), {
      sourceSessionId: sessionId,
      createdAt,
      aiTool: session.aiTool,
      defaultTitle: sessionTitle,
    });
    if (!doc) {
      return tChat(lang, 'handover.failed', { error: tChat(lang, 'handover.emptyOutput') });
    }
    const stamp = buildHandoverStamp(createdAt);

    // AI 応答（引継ぎ書本文）の Message 行が保存され、チャットに表示されてから完了メッセージを返す
    // （handleAiOutput は待機中の Promise を resolve した後に非同期で行を作り、続けてチャットへ配信する）
    for (let i = 0; i < 20; i++) {
      const saved = await prisma.message.findFirst({
        where: { sessionId, role: 'ai', createdAt: { gte: turnStartedAt } },
        select: { id: true },
      });
      if (saved) break;
      await new Promise((r) => setTimeout(r, 250));
    }

    let applied;
    try {
      applied = await applyHandoverOnAgent(
        machineId,
        {
          requestId: crypto.randomUUID(),
          projectPath: session.project.path,
          sourceSessionId: sessionId,
          stamp,
          content: doc,
        },
        HANDOVER_APPLY_TIMEOUT_MS,
      );
    } catch (err) {
      return tChat(lang, 'handover.failed', { error: (err as Error).message });
    }
    if (!applied.ok) {
      return tChat(lang, 'handover.failed', { error: applied.error ?? 'unknown error' });
    }

    await prisma.session.update({
      where: { id: sessionId },
      data: { handoverDoc: doc, handoverDocAt: new Date(), handoverDocStamp: stamp },
    });
    console.log(`📝 Handover note made: ${sessionId} (${applied.fileName})`);

    return tChat(lang, 'handover.made', { file: applied.fileName ?? buildHandoverFileName(stamp, sessionId) });
  } finally {
    handoverInFlight.delete(sessionId);
  }
}

async function handleHandoverList(context: UserContext): Promise<string> {
  const lang: Language = context.language ?? DEFAULT_CHAT_LANGUAGE;
  if (!isThreadHandoverEnabled(process.env.DEVRELAY_THREAD_HANDOVER)) {
    return tChat(lang, 'handover.disabled');
  }
  if (!context.currentSessionId) {
    return tChat(lang, 'handover.notConnected');
  }
  const session = await prisma.session.findUnique({
    where: { id: context.currentSessionId },
    include: { project: true },
  });
  if (!session) {
    return tChat(lang, 'common.sessionNotFound');
  }

  const candidates = await collectHandoverCandidates(session);
  const projectName = session.project.displayName || session.project.name;

  let currentNote = '';
  if (session.handoverFromSessionId) {
    const src = await prisma.session.findUnique({
      where: { id: session.handoverFromSessionId },
      select: { id: true, title: true },
    });
    const title = src
      ? handoverThreadLabel({ id: src.id, title: src.title })
      : (extractHandoverTitle(session.handoverNote) ?? session.handoverFromSessionId);
    currentNote = tChat(lang, 'handover.currentNote', { title }) + '\n';
  }

  if (candidates.length === 0) {
    return (currentNote ? currentNote + '\n' : '') + tChat(lang, 'handover.empty');
  }

  const now = new Date();
  const list = candidates
    .map((c, i) =>
      tChat(lang, 'handover.listItem', {
        index: i + 1,
        title: handoverThreadLabel(c),
        created: formatHandoverCreated(c.handoverDocAt!, now, lang),
        // 作成後に元スレッドで会話が進んでいれば印を付ける（選ぶことはできる）
        stale: canReuseHandoverDoc({ handoverDoc: 'x', handoverDocAt: c.handoverDocAt, lastActiveAt: c.lastActiveAt })
          ? ''
          : tChat(lang, 'handover.staleMark'),
      }),
    )
    .join('\n');

  await updateUserContext(context.userId, context.platform, context.chatId, {
    lastListType: 'handover',
    lastListItems: candidates.map((c) => c.id),
  });

  return tChat(lang, 'handover.listHeader', { project: projectName, current: currentNote, list });
}

async function handleHandoverPick(number: number, context: UserContext): Promise<string> {
  const lang: Language = context.language ?? DEFAULT_CHAT_LANGUAGE;
  if (!isThreadHandoverEnabled(process.env.DEVRELAY_THREAD_HANDOVER)) {
    return tChat(lang, 'handover.disabled');
  }
  if (!context.currentSessionId) {
    return tChat(lang, 'handover.notConnected');
  }

  let items = context.lastListType === 'handover' ? context.lastListItems : undefined;
  if (!items) {
    // サーバー再起動等で直前の一覧を忘れている → 同じ条件で作り直す
    const session = await prisma.session.findUnique({ where: { id: context.currentSessionId } });
    if (!session) return tChat(lang, 'common.sessionNotFound');
    items = (await collectHandoverCandidates(session)).map((c) => c.id);
  }
  if (items.length === 0) {
    return tChat(lang, 'handover.empty');
  }
  const index = number - 1;
  if (index < 0 || index >= items.length) {
    return tChat(lang, 'select.outOfRange', { number, max: items.length });
  }
  return performHandover(context, items[index]);
}

/**
 * `n 1` の本体。引継ぎ元 `sourceSessionId` で `n make` 済みの引継ぎ書を使い（AI は呼ばない）、
 * Agent に doc/handover/ のリネームと使用中ポインタの書き込みを依頼して、今のスレッドに設定する。
 */
async function performHandover(context: UserContext, sourceSessionId: string): Promise<string> {
  const lang: Language = context.language ?? DEFAULT_CHAT_LANGUAGE;
  const targetSessionId = context.currentSessionId;
  if (!targetSessionId) {
    return tChat(lang, 'handover.notConnected');
  }
  if (handoverInFlight.has(targetSessionId)) {
    return tChat(lang, 'handover.busy');
  }
  handoverInFlight.add(targetSessionId);
  try {
    const target = await prisma.session.findUnique({
      where: { id: targetSessionId },
      include: { project: true },
    });
    if (!target) return tChat(lang, 'common.sessionNotFound');

    const machineId = target.machineId;
    if (!isAgentConnected(machineId)) return tChat(lang, 'handover.offline');
    if (!agentHasCapability(machineId, 'thread-handover')) return tChat(lang, 'handover.agentOutdated');
    if (target.project.terminalMode) return tChat(lang, 'handover.terminalMode');
    if (isSessionRunning(targetSessionId)) return tChat(lang, 'handover.currentRunning');

    const source = await prisma.session.findFirst({
      where: { id: sourceSessionId, projectId: target.projectId, userId: target.userId },
    });
    if (!source || source.id === targetSessionId) return tChat(lang, 'select.unknown');
    const sourceTitle = handoverThreadLabel({ id: source.id, title: source.title });

    // 1. `n make` 済みの引継ぎ書を使う
    if (!source.handoverDoc || !source.handoverDocStamp || !isValidHandoverStamp(source.handoverDocStamp)) {
      return tChat(lang, 'handover.empty');
    }
    const doc = source.handoverDoc;
    const stamp = source.handoverDocStamp;

    // 2. Agent に doc/handover/ のリネーム（無ければ書き込み）と使用中ポインタの書き込みを依頼する
    const targetScope = await resolveScopeOptionsForSession(targetSessionId);
    const previous =
      target.handoverFromSessionId && target.handoverStamp && isValidHandoverStamp(target.handoverStamp)
        ? { sourceSessionId: target.handoverFromSessionId, stamp: target.handoverStamp }
        : undefined;
    let applied;
    try {
      applied = await applyHandoverOnAgent(
        machineId,
        {
          requestId: crypto.randomUUID(),
          projectPath: target.project.path,
          sourceSessionId: source.id,
          targetSessionId,
          targetAgentScopeId: targetScope.agentScopeId,
          stamp,
          content: doc,
          previous,
        },
        HANDOVER_APPLY_TIMEOUT_MS,
      );
    } catch (err) {
      return tChat(lang, 'handover.failed', { error: (err as Error).message });
    }
    if (!applied.ok) {
      return tChat(lang, 'handover.failed', { error: applied.error ?? 'unknown error' });
    }

    // 3. 今のスレッドに設定する
    await prisma.session.update({
      where: { id: targetSessionId },
      data: { handoverFromSessionId: source.id, handoverNote: doc, handoverStamp: stamp },
    });
    console.log(`🔁 Handover applied: ${source.id} → ${targetSessionId} (${applied.fileName})`);

    return tChat(lang, 'handover.done', {
      title: extractHandoverTitle(doc) ?? sourceTitle,
      file: applied.fileName ?? '',
      preview: buildHandoverPreview(doc),
    });
  } finally {
    handoverInFlight.delete(targetSessionId);
  }
}

// -----------------------------------------------------------------------------
// Helpers
// -----------------------------------------------------------------------------

function formatRelativeDate(date: Date, lang: Language = DEFAULT_CHAT_LANGUAGE): string {
  const now = new Date();
  const diff = now.getTime() - date.getTime();
  const days = Math.floor(diff / (1000 * 60 * 60 * 24));

  if (lang === 'en') {
    if (days === 0) return 'today';
    if (days === 1) return 'yesterday';
    if (days < 7) return `${days}d ago`;
    if (days < 30) return `${Math.floor(days / 7)}w ago`;
    return `${Math.floor(days / 30)}mo ago`;
  }

  if (days === 0) return '今日';
  if (days === 1) return '昨日';
  if (days < 7) return `${days}日前`;
  if (days < 30) return `${Math.floor(days / 7)}週間前`;
  return `${Math.floor(days / 30)}ヶ月前`;
}
