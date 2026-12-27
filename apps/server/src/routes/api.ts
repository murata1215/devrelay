import { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import { randomBytes, createHash } from 'crypto';
import { exec } from 'child_process';
import { promisify } from 'util';
import { Prisma, Machine, Project, Session } from '@prisma/client';
import { prisma } from '../db/client.js';
import { authenticate } from './auth.js';
import { getConnectedAgents, sendToAgent, requestHistoryDates, requestHistoryExport, requestProjectFileRead, requestLatestPlanFile, pushConfigUpdate, getAgentLocalProjectsDirs, pushAllowedToolsToAgents, executeCrossProjectQuery, isAgentConnected, startSession as startAgentSession, agentHasCapability, clearAgentRestarted, getAgentAvailableAiTools } from '../services/agent-manager.js';
import { getMachineBusyState, getGlobalBusyState } from '../services/auto-updater.js';
import { broadcastRestartingNotice, resolveRestartNoticeWaitMs } from '../services/restart-notice.js';
import { isRestartGateEnabled } from '../services/restart-gate-rules.js';
import { isUpdateBusyGuardEnabled, decideManualUpdate, buildBusyHoldApiMessage, formatBusyReason } from '../services/update-busy-rules.js';
import { validateCapabilityConfigInput } from '../services/capability-config-rules.js';
import { encrypt, decrypt, getUserSetting, SettingKeys, getApiKeyForReplySummary, modelSettingKey } from '../services/user-settings.js';
import { createSession, resolveScopeOptionsForSession, getProgressTrackerAgeMs, listProgressTrackers, isSessionRunning } from '../services/session-manager.js';
import { switchChatToThread } from '../services/command-handler.js';
import { evaluateProjectOwnership, evaluateSessionOwnership, evaluateThreadCreate, evaluateThreadSwitch } from '../services/thread-api-guard.js';
import { validateThreadTitle } from '../services/thread-title.js';
import { buildSessionInfoPayload, sortThreadsDesc } from '../services/thread-routing.js';
import { buildEphemeralSessionIdExclusion, excludeTaskSessions } from '../services/thread-scope.js';
import { buildEmptyEndedThreadExclusion, isHideEmptyEndedEnabled } from '../services/thread-list-filter.js';
import { stripAiNoise, pickFirstLabelUserMessage } from '../services/thread-label-source.js';
import { resolveStoredDeliveryContent } from '../services/response-split.js';
import { isResponseShareEnabled, buildShareSuffix } from '../services/response-share-rules.js';
import { isThreadAutoTitleEnabled } from '../services/thread-auto-title-rules.js';
import { isConversationRailEnabled, resolveRunning, resolveRunningDisplayTtlMs } from '../services/thread-activity.js';
import { mergeRunningFirst, isRailRunningFirstEnabled } from '../services/rail-running-first.js';
import { isThreadStateBadgeEnabled, resolveThreadState } from '../services/thread-state-rules.js';
import { isDebugTurnsEnabled } from '../services/debug-turns-rules.js';
import { resolveAgentRepoUrl, isAgentRepoTokenConfigured } from '../services/agent-repo-rules.js';
import { inFlightTurns } from '../services/in-flight-turns.js';
import { pushSessionInfoToChat, sendWebRawMessage } from '../platforms/web.js';
import { isAiSettingLocked, isOrgAiProviderKey, isValidOrgAiDefaultValue } from '../services/org-ai-defaults.js';
import { getUnprocessedCounts, generateReport, generateReportHtml, type ReportContent } from '../services/dev-report-generator.js';
import { canViewMemberHistory, recordSupervisionAudit } from '../services/org-control.js';
import { isCrossTeamEnabled, isCrossTeamChatEnabled, isCrossAskIsolationEnabled, isCrossAskResumeEnabled, isCrossAskResetEnabled, isPlanGateCapabilityCheckEnabled } from '../services/cross-team-guard.js';
import { recordCrossTeamAudit } from '../services/cross-team-audit.js';
import { isCrossTeamPublishEnabled, selectPublishableMembers } from '../services/cross-team-publish.js';
import { listCrossTeamAskCandidateProjects, findCrossTeamAskProjectById } from '../services/cross-team-authz.js';
import { buildCrossAskTargetGroups, resolveCrossAskOrigin, type CrossAskTargetRow } from '../services/cross-ask-rules.js';
import { buildCrossAskSessionIdFilter } from '../services/thread-scope.js';
import { parseThreadOrigin } from '../services/thread-origin.js';
import { pickAvailableAiTool } from '../services/ai-tool-availability.js';
import { normalizeDefaultAi } from '../services/project-ai-rules.js';
import { decideAskReadOnlyEnforcement } from '../services/ask-guard.js';
import { buildCrossAskScopeIdBase, parseCrossAskScopeGeneration, CROSS_ASK_SCOPE_ID_PREFIX, resolveCrossAskResumeMaxTurns } from '../services/cross-ask-resume-rules.js';
import { decideCrossAskTargetMemoryState, countLatestGenerationTurns } from '../services/cross-ask-target-state.js';
import { resetCrossAskMemory, purgeCrossAskScopesForRevokedGrant } from '../services/cross-ask-reset.js';
import { requireSystemAdmin, type MinimalRequest } from '../services/system-admin.js';
import archiver from 'archiver';
import { DEFAULT_RULES_TEMPLATE } from '../services/agreement-template.js';
import { DEFAULT_ALLOWED_TOOLS_LINUX, DEFAULT_ALLOWED_TOOLS_WINDOWS, type AiTool, resolveMessageCost, resolveDisplayModel } from '@devrelay/shared';
import {
  getLinkedPlatforms,
  validateAndConsumeLinkCode,
  unlinkPlatform,
} from '../services/platform-link.js';
import { encodeToken, isTraditionalCommand, outputFileBaseName, isUnsafeModelId, isModelSelectableAiTool } from '@devrelay/shared';
import { isProjectModelEnabled } from '../services/project-model-rules.js';
import { buildAgentWsUrl } from '../services/agent-token-url.js';
import {
  getVapidPublicKey,
  savePushSubscription,
  removePushSubscription,
} from '../services/push-notification-service.js';
import {
  saveFcmToken,
  removeFcmToken,
  sendFcmNotification,
  isFcmEnabled,
  getFcmTokens,
} from '../services/fcm-service.js';
import { withFcmTokens } from '../services/fcm-token-store.js';
import {
  summarizePushHealth,
  maskFcmToken,
  resolveFcmPolicy,
  DEFAULT_PUSH_HEALTH_STALE_DAYS,
} from '../services/fcm-token-rules.js';
import { getFcmMetrics, recordFcmTestCall, FCM_METRICS_SINCE } from '../services/fcm-metrics.js';
import {
  getNotifications,
  markAllAsRead,
  getUnreadCount,
} from '../services/notification-service.js';
import { contentDisposition } from '../services/content-disposition.js';
import { resolveOrgFeatureDefaults, resolveOrgFlag, decideOrgFlag, pickOrgNumberRaw } from '../services/org-feature-defaults.js';

const execAsync = promisify(exec);

// サービス再起動・ステータス確認コマンド（社内オンプレ移設対応）。
// 既定値は現行 VPS の pm2 運用のまま（CLAUDE.md「Agent を pm2 に登録しないこと」の対象は Agent であり、
// devrelay-server 自体を pm2 管理する現行運用とは矛盾しない）。
// Windows など pm2 を使わない環境では .env で上書きする
// （例: DEVRELAY_SERVICE_RESTART_CMD="nssm restart DevRelayServer"）。
const DEFAULT_SERVICE_RESTART_CMD = 'pm2 restart devrelay-server';
const DEFAULT_SERVICE_STATUS_CMD = 'pm2 pid devrelay-server';
const SERVICE_RESTART_CMD = process.env.DEVRELAY_SERVICE_RESTART_CMD || DEFAULT_SERVICE_RESTART_CMD;
const SERVICE_STATUS_CMD = process.env.DEVRELAY_SERVICE_STATUS_CMD || DEFAULT_SERVICE_STATUS_CMD;

// Type for machine with projects
type MachineWithProjects = Machine & {
  projects: Project[];
};

// Type for project with machine
type ProjectWithMachine = Project & {
  machine: { id: string; name: string; displayName: string | null };
};

// Type for session with relations
type SessionWithRelations = Session & {
  project: { name: string };
  machine: { name: string; displayName: string | null };
};

/**
 * AI 回答契約サイクル（2026-11-23 第3版）: メッセージ履歴 API（`GET /api/sessions/:id/messages` 等）の
 * 1 行を、AI 応答なら「人間向け本文 + 詳細ページへの案内行」に変換する。user/system 行はそのまま返す
 * （split 対象は role==='ai' のみ。履歴なので新規トークン発行・新規要約は行わない＝
 * `resolveStoredDeliveryContent`）。
 *
 * リンクは本文に markdown 形式で埋め込む（`shareUrl` フィールドだけに頼ると、そのフィールドを
 * 知らないクライアント（モバイルアプリ等）でリンクが消えてしまう事故が実機で発覚したため）。
 * `shareUrl` フィールド自体も互換のため引き続き返す。
 */
function applyResponseSplitForHistoryRow(m: { role: string; content: string; summary: string | null; shareToken: string | null; shareExpiresAt: Date | null }, shareEnabled: boolean): { content: string; shareUrl: string | null } {
  if (m.role !== 'ai') return { content: m.content, shareUrl: null };
  const delivery = resolveStoredDeliveryContent({ content: m.content, summary: m.summary, shareToken: m.shareToken, shareExpiresAt: m.shareExpiresAt }, shareEnabled);
  const content = delivery.shareUrl ? delivery.chatText + buildShareSuffix('markdown', delivery.shareUrl, delivery.ttlDays ?? 0) : delivery.chatText;
  return { content, shareUrl: delivery.shareUrl };
}

export async function apiRoutes(app: FastifyInstance) {
  // すべてのルートに認証を適用
  app.addHook('preHandler', authenticate);

  // ========================================
  // マシン（Agent）一覧
  // ========================================
  app.get('/api/machines', async (request) => {
    // @ts-ignore
    const userId = request.user.id;

    const machines = await prisma.machine.findMany({
      where: { userId, deletedAt: null },
      include: {
        projects: {
          where: { deletedAt: null }, // ソフトデリート済みプロジェクトを除外（#323）
          orderBy: { lastUsedAt: 'desc' },
        },
      },
      orderBy: { updatedAt: 'desc' },
    });

    // 接続中のエージェント情報を取得
    const connectedAgents = getConnectedAgents();

    return machines.map((m: MachineWithProjects) => ({
      id: m.id,
      name: m.name,
      displayName: m.displayName ?? null,
      status: connectedAgents.has(m.id) ? 'online' : 'offline',
      lastSeenAt: m.lastSeenAt,
      managementInfo: m.managementInfo ?? null,
      // #299: バージョン更新状態（Agents ページの色分け表示用）
      localCommit: m.localCommit ?? null,
      localCommitDate: m.localCommitDate ?? null,
      remoteCommit: m.remoteCommit ?? null,
      remoteCommitDate: m.remoteCommitDate ?? null,
      versionCheckedAt: m.versionCheckedAt ?? null,
      // local == remote なら最新。どちらか欠ければ判定不能（null）
      upToDate: m.localCommit && m.remoteCommit ? m.localCommit === m.remoteCommit : null,
      // #302: 実行中コードの鮮度（stale dist 可視化用）。旧 Agent は null（判定不能）
      runningCodeMtime: m.runningCodeMtime ?? null,
      runningCodeStale: m.runningCodeStale ?? null,
      // Claude ログイン切れ検知（リモート再ログイン中継 Phase1）。旧 Agent は null（判定不能）
      claudeAuthOk: m.claudeAuthOk ?? null,
      claudeAuthCheckedAt: m.claudeAuthCheckedAt ?? null,
      claudeAuthAccount: m.claudeAuthAccount ?? null,
      projectCount: m.projects.length,
      projects: m.projects.map((p: Project) => ({
        id: p.id,
        name: p.name,
        // Phase C 併せて直すバグ: displayName を返していなかったため、Agents ツリー/Pulse で
        // リネーム（PUT /api/projects/:id/display-name）が反映されない表示不整合があった。
        displayName: p.displayName ?? null,
        path: p.path,
        lastUsedAt: p.lastUsedAt,
      })),
    }));
  });

  // ========================================
  // マシン（Agent）登録
  // ========================================
  app.post('/api/machines', async (request, reply) => {
    // @ts-ignore
    const userId = request.user.id;
    const { name } = (request.body || {}) as { name?: string };

    // 名前が指定されていない場合は仮名を自動生成（agent-1, agent-2, ...）
    let machineName: string;
    if (name && name.trim().length > 0) {
      machineName = name.trim();
      // 同じユーザーで同じ名前のマシンがあるか確認
      const existing = await prisma.machine.findFirst({
        where: { userId, name: machineName, deletedAt: null },
      });
      if (existing) {
        return reply.status(409).send({ error: 'Machine with this name already exists' });
      }
    } else {
      // 仮名を自動生成: 同一ユーザーの agent-N を検索し、最大 N+1 で採番
      const existingAgents = await prisma.machine.findMany({
        where: { userId, name: { startsWith: 'agent-' }, deletedAt: null },
        select: { name: true },
      });
      const maxNum = existingAgents.reduce((max, m) => {
        const num = parseInt(m.name.replace('agent-', ''), 10);
        return isNaN(num) ? max : Math.max(max, num);
      }, 0);
      machineName = `agent-${maxNum + 1}`;
    }

    // トークン生成（サーバーURLを埋め込んだ新形式）
    // PUBLIC_URL があればそれを基準にする（リバースプロキシ配下・サブパス配信対応）
    const serverWsUrl = buildAgentWsUrl(request);
    const token = encodeToken(serverWsUrl, randomBytes(32).toString('hex'));

    const machine = await prisma.machine.create({
      data: {
        userId,
        name: machineName,
        token,
      },
    });

    // トークンは初回のみ返す（以降は取得不可）
    return {
      id: machine.id,
      name: machine.name,
      token: machine.token,
      createdAt: machine.createdAt,
    };
  });

  // ========================================
  // マシン（Agent）トークン取得
  // ========================================
  app.get('/api/machines/:id/token', async (request, reply) => {
    // @ts-ignore
    const userId = request.user.id;
    const { id } = request.params as { id: string };

    /** ユーザーが所有するアクティブなマシンのトークンを取得 */
    const machine = await prisma.machine.findFirst({
      where: { id, userId, deletedAt: null },
      select: { token: true },
    });

    if (!machine) {
      return reply.status(404).send({ error: 'Machine not found' });
    }

    // 会社 private リポジトリ clone 対応サイクル: サーバー env に設定されていれば、WebUI の
    // インストール一行コマンドに付与する clone 先 URL も一緒に返す。
    //
    // 読取PATのサーバー配布サイクル: PAT の値自体はこのレスポンスには含めない（配布は
    // `POST /api/agent/repo-auth`（HTTP、インストール時）/ `agent:repo:auth:request`（WS、`u` 時）の
    // マシントークン認証つきの専用経路のみで行う）。ここで返すのは「サーバー側で PAT が設定済みか」の
    // 真偽値だけ（WebUI がインストール案内の文言を「PAT は自動取得されます」に出し分けるために使う）。
    const agentRepoUrl = resolveAgentRepoUrl(process.env.DEVRELAY_AGENT_REPO_URL);
    return { token: machine.token, agentRepoUrl, agentRepoTokenConfigured: isAgentRepoTokenConfigured() };
  });

  // ========================================
  // マシン（Agent）削除
  // ========================================
  app.delete('/api/machines/:id', async (request, reply) => {
    // @ts-ignore
    const userId = request.user.id;
    const { id } = request.params as { id: string };

    // ユーザーが所有するアクティブなマシンか確認
    const machine = await prisma.machine.findFirst({
      where: { id, userId, deletedAt: null },
    });

    if (!machine) {
      return reply.status(404).send({ error: 'Machine not found' });
    }

    // ソフトデリート: deletedAt を設定し、name/token をリネームして unique 制約を回避
    // 関連データ（Session/Message/BuildLog/Project）はそのまま保持
    const now = new Date();
    await prisma.machine.update({
      where: { id },
      data: {
        deletedAt: now,
        status: 'offline',
        name: `${machine.name}__deleted_${now.getTime()}`,
        token: `deleted_${now.getTime()}_${machine.token}`,
      },
    });

    return { success: true };
  });

  // ========================================
  // ホスト名エイリアス設定
  // 同じホスト名を持つ全マシンの displayName を一括更新
  // ========================================
  app.put('/api/machines/hostname-alias', async (request, reply) => {
    // @ts-ignore
    const userId = request.user.id;
    const { hostname, alias } = request.body as { hostname: string; alias: string };

    if (!hostname || hostname.trim().length === 0) {
      return reply.status(400).send({ error: 'Hostname is required' });
    }

    // alias が空文字の場合は null に変換（エイリアス解除）
    const displayAlias = alias && alias.trim().length > 0 ? alias.trim() : null;

    // ユーザーが所有する同じホスト名のマシンを全て検索
    // machineName は "hostname/username" 形式なので、hostname + "/" で前方一致
    const machines = await prisma.machine.findMany({
      where: {
        userId,
        name: { startsWith: `${hostname.trim()}/` },
        deletedAt: null,
      },
    });

    if (machines.length === 0) {
      return reply.status(404).send({ error: 'No machines found with this hostname' });
    }

    // displayName を計算: alias が設定されている場合 "alias/username" 形式に変換
    // alias が null の場合は displayName を null にクリア
    const updates = machines.map((m) => {
      const parts = m.name.split('/');
      const username = parts.length > 1 ? parts.slice(1).join('/') : '';
      const newDisplayName = displayAlias
        ? (username ? `${displayAlias}/${username}` : displayAlias)
        : null;

      return prisma.machine.update({
        where: { id: m.id },
        data: { displayName: newDisplayName },
      });
    });

    await Promise.all(updates);

    return {
      success: true,
      hostname: hostname.trim(),
      alias: displayAlias,
      updatedCount: machines.length,
    };
  });

  // ========================================
  // プロジェクト検索パス（Server 管理）
  // ========================================

  /** マシンのプロジェクト検索パスを取得 */
  app.get('/api/machines/:id/projects-dirs', async (request, reply) => {
    // @ts-ignore
    const userId = request.user.id;
    const { id } = request.params as { id: string };

    const machine = await prisma.machine.findFirst({
      where: { id, userId, deletedAt: null },
      select: { projectsDirs: true },
    });

    if (!machine) {
      return reply.status(404).send({ error: 'Machine not found' });
    }

    return {
      projectsDirs: (machine.projectsDirs as string[] | null) ?? null,
      localProjectsDirs: getAgentLocalProjectsDirs(id),
    };
  });

  /** マシンのプロジェクト検索パスを更新し、Agent がオンラインならリアルタイム配信 */
  app.put('/api/machines/:id/projects-dirs', async (request, reply) => {
    // @ts-ignore
    const userId = request.user.id;
    const { id } = request.params as { id: string };
    const { projectsDirs } = request.body as { projectsDirs: string[] | null };

    const machine = await prisma.machine.findFirst({
      where: { id, userId, deletedAt: null },
    });

    if (!machine) {
      return reply.status(404).send({ error: 'Machine not found' });
    }

    // DB 更新
    await prisma.machine.update({
      where: { id },
      data: { projectsDirs: projectsDirs ?? Prisma.DbNull },
    });

    // Agent がオンラインならリアルタイム配信
    const connectedAgents = getConnectedAgents();
    if (connectedAgents.has(id)) {
      pushConfigUpdate(id, { projectsDirs: projectsDirs ?? null });
    }

    return { success: true, projectsDirs: projectsDirs ?? null };
  });

  // skipPermissions（全ツール自動許可モード）の取得・更新
  app.get('/api/machines/:id/skip-permissions', async (request, reply) => {
    // @ts-ignore
    const userId = request.user.id;
    const { id } = request.params as { id: string };
    const machine = await prisma.machine.findFirst({
      where: { id, userId, deletedAt: null },
      select: { skipPermissions: true },
    });
    if (!machine) return reply.status(404).send({ error: 'Machine not found' });
    return { skipPermissions: machine.skipPermissions };
  });

  app.put('/api/machines/:id/skip-permissions', async (request, reply) => {
    // @ts-ignore
    const userId = request.user.id;
    const { id } = request.params as { id: string };
    const { skipPermissions } = request.body as { skipPermissions: boolean };

    const machine = await prisma.machine.findFirst({
      where: { id, userId, deletedAt: null },
    });
    if (!machine) return reply.status(404).send({ error: 'Machine not found' });

    await prisma.machine.update({
      where: { id },
      data: { skipPermissions },
    });

    // Agent がオンラインならリアルタイム配信
    const connectedAgents = getConnectedAgents();
    if (connectedAgents.has(id)) {
      pushConfigUpdate(id, { skipPermissions });
    }

    return { success: true, skipPermissions };
  });

  // #296: autoUpdate（Agent 自動更新）の取得・更新
  // 自動更新はサーバー主導のため Agent への配信は不要（DB 値をサーバーが直接参照する）
  app.get('/api/machines/:id/auto-update', async (request, reply) => {
    // @ts-ignore
    const userId = request.user.id;
    const { id } = request.params as { id: string };
    const machine = await prisma.machine.findFirst({
      where: { id, userId, deletedAt: null },
      select: {
        autoUpdate: true,
        lastAutoUpdateAt: true,
        lastAutoUpdateCommit: true,
        lastAutoUpdateStatus: true,
        autoUpdateAttempts: true,
      },
    });
    if (!machine) return reply.status(404).send({ error: 'Machine not found' });
    return machine;
  });

  app.put('/api/machines/:id/auto-update', async (request, reply) => {
    // @ts-ignore
    const userId = request.user.id;
    const { id } = request.params as { id: string };
    const { autoUpdate } = request.body as { autoUpdate: boolean };

    const machine = await prisma.machine.findFirst({
      where: { id, userId, deletedAt: null },
    });
    if (!machine) return reply.status(404).send({ error: 'Machine not found' });

    // 再有効化時は失敗カウンタもリセットする（stale-dist で自動停止した後の復帰用）
    await prisma.machine.update({
      where: { id },
      data: autoUpdate
        ? { autoUpdate: true, autoUpdateAttempts: 0, lastAutoUpdateStatus: null }
        : { autoUpdate: false },
    });

    return { success: true, autoUpdate };
  });

  // disableAsk（AskUserQuestion 無効化）の取得・更新
  app.get('/api/machines/:id/disable-ask', async (request, reply) => {
    // @ts-ignore
    const userId = request.user.id;
    const { id } = request.params as { id: string };
    const machine = await prisma.machine.findFirst({
      where: { id, userId, deletedAt: null },
      select: { disableAsk: true },
    });
    if (!machine) return reply.status(404).send({ error: 'Machine not found' });
    return { disableAsk: machine.disableAsk };
  });

  app.put('/api/machines/:id/disable-ask', async (request, reply) => {
    // @ts-ignore
    const userId = request.user.id;
    const { id } = request.params as { id: string };
    const { disableAsk } = request.body as { disableAsk: boolean };

    const machine = await prisma.machine.findFirst({
      where: { id, userId, deletedAt: null },
    });
    if (!machine) return reply.status(404).send({ error: 'Machine not found' });

    await prisma.machine.update({
      where: { id },
      data: { disableAsk },
    });

    // Agent がオンラインならリアルタイム配信
    const connectedAgents = getConnectedAgents();
    if (connectedAgents.has(id)) {
      pushConfigUpdate(id, { disableAsk });
    }

    return { success: true, disableAsk };
  });

  // ========================================
  // プロジェクト設定サイクル（2026-12-05）: 端末/Sandbox/要約を Agent Settings モーダルへ集約するための
  // 一括取得ルート。個別 GET（/projects/:id/terminal-mode 等）をプロジェクト数 × 3 回呼ぶのを避ける
  // ためだけの読み取り専用集約で、書き込みは既存の PUT 3本（terminal-mode/sandbox/reply-summary）を
  // そのまま使う（新しい書き込み経路は作らない）。認可は他の /api/machines/:id/* と同じ
  // （machine.userId === request.user.id）。
  // ========================================
  app.get('/api/machines/:id/project-settings', async (request, reply) => {
    // @ts-ignore
    const userId = request.user.id;
    const { id } = request.params as { id: string };

    const machine = await prisma.machine.findFirst({
      where: { id, userId, deletedAt: null },
      select: {
        id: true,
        projects: {
          where: { deletedAt: null },
          select: {
            id: true,
            name: true,
            displayName: true,
            terminalMode: true,
            sandboxEnabled: true,
            replySummaryEnabled: true,
            sharedInvestigation: true,
            sharedInvestigationTools: true,
            defaultAi: true,
            aiModel: true,
          },
          orderBy: { name: 'asc' },
        },
      },
    });
    if (!machine) return reply.status(404).send({ error: 'Machine not found' });

    // Sandbox の対応可否はマシン単位で一度だけ判定（既存 GET /projects/:id/sandbox と同じ判定関数）
    const online = isAgentConnected(machine.id);
    const sandboxSupported = online && agentHasCapability(machine.id, 'sandbox-host');
    const sandboxReason: 'ok' | 'offline' | 'unsupported' = !online ? 'offline' : !sandboxSupported ? 'unsupported' : 'ok';

    // 要約の鍵設定有無はユーザー単位で一度だけ判定（既存 GET /projects/:id/reply-summary と同じ）
    const key = await getApiKeyForReplySummary(userId).catch(() => null);

    // 共用調査モードサイクル（2026-12-05）: 宛先 Agent が capability を申告しているかもここで判定する
    // （既存 GET /projects/:id/sandbox と同じ判定関数の流儀。マシン単位で一度だけ）。
    const sharedInvestigationSupported = online && agentHasCapability(machine.id, 'cross-ask-shared-investigation-strict');

    // プロジェクト AI 選択サイクル（2026-12-06）: マシン単位で選べる AI の一覧（Agent 未接続なら空配列）。
    // WebUI 側の「AI」セレクトの選択肢・在庫チェックに使う（GET/PUT /api/projects/:id/default-ai と同じ値）。
    const availableAiTools = getAgentAvailableAiTools(machine.id);

    return {
      sandboxSupported,
      sandboxReason,
      replySummaryKeyConfigured: !!key,
      sharedInvestigationSupported,
      availableAiTools,
      projectModelEnabled: isProjectModelEnabled(process.env.DEVRELAY_PROJECT_MODEL),
      projects: machine.projects,
    };
  });

  // 個別 Agent 再起動（WebSocket 経由で Agent にリスタート指示を送信）
  app.post('/api/machines/:id/restart', async (request, reply) => {
    // @ts-ignore
    const userId = request.user.id;
    const { id } = request.params as { id: string };

    const machine = await prisma.machine.findFirst({
      where: { id, userId, deletedAt: null },
    });
    if (!machine) return reply.status(404).send({ error: 'Machine not found' });

    const connectedAgents = getConnectedAgents();
    if (!connectedAgents.has(id)) {
      return reply.status(503).send({ error: 'Agent is offline' });
    }

    // サイクル3.1 (D8/C4): 実行中 AI ターンがあれば再起動を保留する（force で無視できる）。
    // apps/web は 0 行変更で済む（既存の `machines.restart()` の catch が `err.message` を alert するため、
    // 409 の `error` フィールドがそのまま表示される）。
    const body = (request.body ?? {}) as { force?: boolean };
    const query = (request.query ?? {}) as { force?: string };
    const force = body.force === true || query.force === '1' || query.force === 'true';
    if (isUpdateBusyGuardEnabled(process.env.DEVRELAY_UPDATE_BUSY_GUARD)) {
      const busyState = await getMachineBusyState(id);
      if (decideManualUpdate({ busy: busyState !== null, force }) === 'hold') {
        // 観測性（2026-10-24）: 手動再起動が保留されたときに理由を 1 行ログ出力する
        console.log(`⏸️ [restart] held for ${id}: ${formatBusyReason(busyState)} (force=${force})`);
        return reply.status(409).send({ error: buildBusyHoldApiMessage(busyState) });
      }
    }

    sendToAgent(id, { type: 'server:agent:restart', payload: {} });
    console.log(`🔄 Restart command sent to agent: ${machine.name} (${id})`);

    return { success: true, message: 'Restart command sent' };
  });

  // ========================================
  // サイクルP1: Capability 配布基盤（provider × kind で識別する追加能力の配布設定）
  // Server は capabilityConfig / capabilitySyncStatus の2フィールドのみを扱い、
  // どの AI ベンダー（provider）固有知識も持たない
  // ========================================

  /** マシンの Capability 配布設定 + 直近の同期結果を取得 */
  app.get('/api/machines/:id/capability-config', async (request, reply) => {
    // @ts-ignore
    const userId = request.user.id;
    const { id } = request.params as { id: string };

    const machine = await prisma.machine.findFirst({
      where: { id, userId, deletedAt: null },
      // prisma generate 未実行環境でも型エラーにならないよう select は絞らず全体取得する
    });
    if (!machine) return reply.status(404).send({ error: 'Machine not found' });

    return {
      capabilityConfig: (machine as any).capabilityConfig ?? null,
      capabilitySyncStatus: (machine as any).capabilitySyncStatus ?? null,
      // 'capability-sync' 未申告の旧 Agent は「未同期」ではなく「Agent 更新が必要」と Web 側で区別する
      capabilitySyncSupported: isAgentConnected(id) ? agentHasCapability(id, 'capability-sync') : null,
    };
  });

  /**
   * マシンの Capability 配布設定を更新し、Agent がオンラインならリアルタイム配信する。
   * §14-2: 同一ホスト名の全マシンに一括適用する（hostname-alias と同じクエリ形）
   */
  app.put('/api/machines/:id/capability-config', async (request, reply) => {
    // @ts-ignore
    const userId = request.user.id;
    const { id } = request.params as { id: string };
    const { capabilityConfig } = request.body as { capabilityConfig: unknown };

    const machine = await prisma.machine.findFirst({
      where: { id, userId, deletedAt: null },
    });
    if (!machine) return reply.status(404).send({ error: 'Machine not found' });

    const validation = validateCapabilityConfigInput(capabilityConfig);
    if (!validation.valid) {
      return reply.status(400).send({ error: validation.error });
    }

    // ホスト名（"hostname/username" の hostname 部分）が同じ全マシンに一括適用
    const hostname = machine.name.split('/')[0];
    const siblings = await prisma.machine.findMany({
      where: { userId, name: { startsWith: `${hostname}/` }, deletedAt: null },
    });

    // prisma generate 未実行（人間側作業）のため MachineUpdateInput 型に未反映。カラムは ALTER 済み前提
    await Promise.all(siblings.map(m => prisma.machine.update({
      where: { id: m.id },
      data: { capabilityConfig: (validation.config ?? Prisma.DbNull) } as any,
    })));

    // オンラインな各マシンにリアルタイム配信
    const connectedAgents = getConnectedAgents();
    for (const m of siblings) {
      if (connectedAgents.has(m.id)) {
        pushConfigUpdate(m.id, { capabilityConfig: validation.config });
      }
    }

    return { success: true, capabilityConfig: validation.config, updatedCount: siblings.length };
  });

  /** マシンに Capability 同期を即時実行させる（Sync now） */
  app.post('/api/machines/:id/capability-sync', async (request, reply) => {
    // @ts-ignore
    const userId = request.user.id;
    const { id } = request.params as { id: string };

    const machine = await prisma.machine.findFirst({
      where: { id, userId, deletedAt: null },
    });
    if (!machine) return reply.status(404).send({ error: 'Machine not found' });

    const connectedAgents = getConnectedAgents();
    if (!connectedAgents.has(id)) {
      return reply.status(503).send({ error: 'Agent is offline' });
    }

    sendToAgent(id, { type: 'server:capability:sync', payload: { trigger: 'manual' } });
    console.log(`🔄 Capability sync command sent to agent: ${machine.name} (${id})`);

    return { success: true, message: 'Capability sync command sent' };
  });

  // ========================================
  // プロジェクト一覧
  // ========================================
  app.get('/api/projects', async (request) => {
    // @ts-ignore
    const userId = request.user.id;

    const projects = await prisma.project.findMany({
      where: { deletedAt: null, machine: { userId } },
      include: {
        machine: {
          select: { id: true, name: true, displayName: true },
        },
      },
      orderBy: { lastUsedAt: 'desc' },
    });

    const connectedAgents = getConnectedAgents();

    // 各プロジェクトの最新ビルドログを一括取得（N+1 回避）
    const projectIds = projects.map((p: ProjectWithMachine) => p.id);
    const latestBuilds = await prisma.buildLog.findMany({
      where: { projectId: { in: projectIds } },
      orderBy: { buildNumber: 'desc' },
      distinct: ['projectId'],
      select: {
        projectId: true,
        buildNumber: true,
        summary: true,
        createdAt: true,
      },
    });
    const buildMap = new Map(latestBuilds.map((b: any) => [b.projectId, b]));

    return projects.map((p: ProjectWithMachine) => {
      const build = buildMap.get(p.id);
      return {
        id: p.id,
        name: p.name,
        displayName: p.displayName ?? null,
        path: p.path,
        defaultAi: p.defaultAi,
        lastUsedAt: p.lastUsedAt,
        // 高辻ナレッジ サイクル3 D9: WebUI の「機密度」列表示用（カラムは既存。サイクル2 で追加済み）
        defaultLevel: p.defaultLevel ?? null,
        defaultCompartment: p.defaultCompartment ?? null,
        machine: {
          id: p.machine.id,
          name: p.machine.name,
          displayName: p.machine.displayName ?? null,
          online: connectedAgents.has(p.machine.id),
        },
        latestBuild: build ? {
          buildNumber: build.buildNumber,
          summary: build.summary,
          createdAt: build.createdAt,
        } : null,
      };
    });
  });

  // ========================================
  // プロジェクト表示名の更新
  // ========================================
  app.put('/api/projects/:projectId/display-name', async (request, reply) => {
    // @ts-ignore
    const userId = request.user.id;
    const { projectId } = request.params as { projectId: string };
    const { displayName } = (request.body || {}) as { displayName?: string | null };

    const project = await prisma.project.findFirst({
      where: { id: projectId, machine: { userId } },
    });
    if (!project) {
      return reply.status(404).send({ error: 'Project not found' });
    }

    // null または空文字列の場合はリセット（name に戻す）
    const newDisplayName = displayName?.trim() || null;

    await prisma.project.update({
      where: { id: projectId },
      data: { displayName: newDisplayName },
    });

    return { success: true, displayName: newDisplayName };
  });

  // ========================================
  // 端末インタフェースモード（terminalMode）の取得・更新
  // Project 単位の設定。次回メッセージ送信時から反映される（即時 push はしない）
  // ========================================
  app.get('/api/projects/:projectId/terminal-mode', async (request, reply) => {
    // @ts-ignore
    const userId = request.user.id;
    const { projectId } = request.params as { projectId: string };
    const project = await prisma.project.findFirst({
      where: { id: projectId, machine: { userId } },
      select: { terminalMode: true },
    });
    if (!project) return reply.status(404).send({ error: 'Project not found' });
    return { terminalMode: project.terminalMode };
  });

  app.put('/api/projects/:projectId/terminal-mode', async (request, reply) => {
    // @ts-ignore
    const userId = request.user.id;
    const { projectId } = request.params as { projectId: string };
    const { terminalMode } = (request.body || {}) as { terminalMode?: boolean };

    if (typeof terminalMode !== 'boolean') {
      return reply.status(400).send({ error: 'terminalMode must be a boolean' });
    }

    const project = await prisma.project.findFirst({
      where: { id: projectId, machine: { userId } },
    });
    if (!project) return reply.status(404).send({ error: 'Project not found' });

    await prisma.project.update({
      where: { id: projectId },
      data: { terminalMode },
    });

    return { success: true, terminalMode };
  });

  // ========================================
  // Sandbox 実行対象（sandboxEnabled）の取得・更新（サイクルSB-1b）
  // Project 単位の設定。terminal-mode と同形。次回メッセージ送信時から反映される（即時 push はしない）。
  // ON にするには宛先 Agent が 'sandbox-host' capability を申告していること（未申告なら 409）。
  // OFF へはいつでも変更できる（非対応になった後も行き止まりにしない）。
  // ========================================
  app.get('/api/projects/:projectId/sandbox', async (request, reply) => {
    // @ts-ignore
    const userId = request.user.id;
    const { projectId } = request.params as { projectId: string };
    const project = await prisma.project.findFirst({
      where: { id: projectId, machine: { userId } },
      select: { sandboxEnabled: true, machineId: true },
    });
    if (!project) return reply.status(404).send({ error: 'Project not found' });

    const online = isAgentConnected(project.machineId);
    const capable = online && agentHasCapability(project.machineId, 'sandbox-host');
    const reason: 'ok' | 'offline' | 'unsupported' = !online ? 'offline' : !capable ? 'unsupported' : 'ok';

    return { sandboxEnabled: project.sandboxEnabled, supported: capable, reason };
  });

  app.put('/api/projects/:projectId/sandbox', async (request, reply) => {
    // @ts-ignore
    const userId = request.user.id;
    const { projectId } = request.params as { projectId: string };
    const { sandboxEnabled } = (request.body || {}) as { sandboxEnabled?: boolean };

    if (typeof sandboxEnabled !== 'boolean') {
      return reply.status(400).send({ error: 'sandboxEnabled must be a boolean' });
    }

    const project = await prisma.project.findFirst({
      where: { id: projectId, machine: { userId } },
      select: { machineId: true },
    });
    if (!project) return reply.status(404).send({ error: 'Project not found' });

    // ON にする場合のみ、宛先 Agent が対応しているかを確認する（OFF へはいつでも変更できる）。
    if (sandboxEnabled) {
      const capable = isAgentConnected(project.machineId) && agentHasCapability(project.machineId, 'sandbox-host');
      if (!capable) {
        return reply.status(409).send({ error: 'This agent does not support Sandbox execution' });
      }
    }

    await prisma.project.update({
      where: { id: projectId },
      data: { sandboxEnabled },
    });

    return { success: true, sandboxEnabled };
  });

  // ========================================
  // 要約スイッチ（replySummaryEnabled）の取得・更新（要約スイッチサイクル、2026-11-28）
  // Project 単位の設定。terminal-mode/sandbox と同形。既定 false（プロジェクトごとに ON にする）。
  // OFF のときは AI 回答契約の前置・本文要約・詳細リンク発行のいずれも行わない
  // （services/response-split.ts・services/agent-manager.ts 側のゲート参照）。
  // ========================================
  app.get('/api/projects/:projectId/reply-summary', async (request, reply) => {
    // @ts-ignore
    const userId = request.user.id;
    const { projectId } = request.params as { projectId: string };
    const project = await prisma.project.findFirst({
      where: { id: projectId, machine: { userId } },
      select: { replySummaryEnabled: true },
    });
    if (!project) return reply.status(404).send({ error: 'Project not found' });

    // 鍵未設定のまま ON にしても何も起きないことがあるため、案内用に申告だけ返す（鍵の中身は返さない）。
    const key = await getApiKeyForReplySummary(userId).catch(() => null);

    return { replySummaryEnabled: project.replySummaryEnabled, keyConfigured: !!key };
  });

  app.put('/api/projects/:projectId/reply-summary', async (request, reply) => {
    // @ts-ignore
    const userId = request.user.id;
    const { projectId } = request.params as { projectId: string };
    const { replySummaryEnabled } = (request.body || {}) as { replySummaryEnabled?: boolean };

    if (typeof replySummaryEnabled !== 'boolean') {
      return reply.status(400).send({ error: 'replySummaryEnabled must be a boolean' });
    }

    const project = await prisma.project.findFirst({
      where: { id: projectId, machine: { userId } },
      select: { id: true },
    });
    if (!project) return reply.status(404).send({ error: 'Project not found' });

    await prisma.project.update({
      where: { id: projectId },
      data: { replySummaryEnabled },
    });

    return { success: true, replySummaryEnabled };
  });

  // ========================================
  // プロジェクトの既定 AI（defaultAi）の取得・更新（プロジェクト AI 選択サイクル、2026-12-06）
  // Project 単位の設定。terminal-mode/sandbox/reply-summary と同形。既定 "claude"。
  // 新規スレッドの AI（`decideNewThreadAi()`）・ask/teamexec/MCP 経由の実行が参照する「席」。
  // ========================================
  app.get('/api/projects/:projectId/default-ai', async (request, reply) => {
    // @ts-ignore
    const userId = request.user.id;
    const { projectId } = request.params as { projectId: string };
    const project = await prisma.project.findFirst({
      where: { id: projectId, machine: { userId } },
      select: { defaultAi: true, machine: { select: { id: true } } },
    });
    if (!project) return reply.status(404).send({ error: 'Project not found' });

    // オフラインでも現在値は返す（行き止まりを作らない方針。availableAiTools は
    // Agent が未接続なら空配列になり、WebUI 側はそれを「在庫チェックできない」として扱う）。
    const availableAiTools = getAgentAvailableAiTools(project.machine.id);

    return { defaultAi: project.defaultAi, availableAiTools };
  });

  app.put('/api/projects/:projectId/default-ai', async (request, reply) => {
    // @ts-ignore
    const userId = request.user.id;
    const { projectId } = request.params as { projectId: string };
    const { defaultAi } = (request.body || {}) as { defaultAi?: unknown };

    const project = await prisma.project.findFirst({
      where: { id: projectId, machine: { userId } },
      select: { id: true, machine: { select: { id: true } } },
    });
    if (!project) return reply.status(404).send({ error: 'Project not found' });

    const availableAiTools = getAgentAvailableAiTools(project.machine.id);
    const result = normalizeDefaultAi(defaultAi, availableAiTools);
    if (!result.ok) {
      return reply.status(400).send({
        error: result.reason === 'unavailable' ? 'defaultAi is not available on this machine' : 'defaultAi must be a known AI tool name',
      });
    }

    // AI が実際に変わるときだけ、プロジェクトのモデル固定も外す（別の AI のモデル ID を残さない）
    await prisma.project.updateMany({
      where: { id: projectId, defaultAi: { not: result.aiTool } },
      data: { defaultAi: result.aiTool, aiModel: null },
    });

    return { success: true, defaultAi: result.aiTool };
  });

  // ========================================
  // プロジェクトのモデル固定（aiModel）の更新（プロジェクトモデル固定サイクル、2026-12-07）
  // defaultAi で動くターンの plan/exec 両方に使う。null で解除（個人設定に従う）。
  // 現在値は GET /api/machines/:id/project-settings が返す。
  // ========================================
  app.put('/api/projects/:projectId/ai-model', async (request, reply) => {
    // @ts-ignore
    const userId = request.user.id;
    const { projectId } = request.params as { projectId: string };
    const { aiModel } = (request.body || {}) as { aiModel?: unknown };

    if (!isProjectModelEnabled(process.env.DEVRELAY_PROJECT_MODEL)) {
      return reply.status(404).send({ error: 'Not found' });
    }
    const project = await prisma.project.findFirst({
      where: { id: projectId, machine: { userId } },
      select: { defaultAi: true },
    });
    if (!project) return reply.status(404).send({ error: 'Project not found' });

    if (aiModel !== null) {
      if (typeof aiModel !== 'string' || !aiModel || aiModel.length > 200 || isUnsafeModelId(aiModel)) {
        return reply.status(400).send({ error: 'aiModel must be a model ID or null' });
      }
      if (!isModelSelectableAiTool(project.defaultAi)) {
        return reply.status(400).send({ error: 'This AI tool does not support model selection' });
      }
      for (const mode of ['plan', 'exec'] as const) {
        if (await isAiSettingLocked(userId, modelSettingKey(project.defaultAi, mode), process.env.DEVRELAY_ORG_PROVIDER_DEFAULTS)) {
          return reply.status(403).send({ error: 'Model settings are locked by your organization' });
        }
      }
    }

    await prisma.project.update({ where: { id: projectId }, data: { aiModel: aiModel as string | null } });
    return { success: true, aiModel };
  });

  // ========================================
  // 共用調査モード（sharedInvestigation）の取得・更新（共用調査モードサイクル、2026-12-05）
  // Project 単位の設定。terminal-mode/sandbox/reply-summary と同形。既定 false/null。
  // クロスユーザー ask（購読/招待）で、ここで明示列挙したコマンドに限り Bash を許可する
  // （DEVRELAY_SHARED_INVESTIGATION とのAND。services/shared-investigation-rules.ts 参照）。
  // ========================================
  app.get('/api/projects/:projectId/shared-investigation', async (request, reply) => {
    // @ts-ignore
    const userId = request.user.id;
    const { projectId } = request.params as { projectId: string };
    const project = await prisma.project.findFirst({
      where: { id: projectId, machine: { userId } },
      select: { sharedInvestigation: true, sharedInvestigationTools: true, machine: { select: { id: true } } },
    });
    if (!project) return reply.status(404).send({ error: 'Project not found' });

    const online = isAgentConnected(project.machine.id);
    const capabilitySupported = online && agentHasCapability(project.machine.id, 'cross-ask-shared-investigation-strict');

    return {
      sharedInvestigation: project.sharedInvestigation,
      sharedInvestigationTools: project.sharedInvestigationTools ?? '',
      capabilitySupported,
    };
  });

  /** 1 行 1 ルールの `Bash(cmd *)` 形式（`plan-permission.ts` の `matchesToolRule()` が解釈する書式）。 */
  const SHARED_INVESTIGATION_RULE_PATTERN = /^Bash\(.+\)$/;
  const SHARED_INVESTIGATION_TOOLS_MAX_LENGTH = 4000;

  app.put('/api/projects/:projectId/shared-investigation', async (request, reply) => {
    // @ts-ignore
    const userId = request.user.id;
    const { projectId } = request.params as { projectId: string };
    const body = (request.body || {}) as { sharedInvestigation?: boolean; sharedInvestigationTools?: string | null };

    if (body.sharedInvestigation !== undefined && typeof body.sharedInvestigation !== 'boolean') {
      return reply.status(400).send({ error: 'sharedInvestigation must be a boolean' });
    }
    let normalizedTools: string | null | undefined;
    if (body.sharedInvestigationTools !== undefined) {
      if (body.sharedInvestigationTools !== null && typeof body.sharedInvestigationTools !== 'string') {
        return reply.status(400).send({ error: 'sharedInvestigationTools must be a string or null' });
      }
      if (typeof body.sharedInvestigationTools === 'string' && body.sharedInvestigationTools.length > SHARED_INVESTIGATION_TOOLS_MAX_LENGTH) {
        return reply.status(400).send({ error: `sharedInvestigationTools must be at most ${SHARED_INVESTIGATION_TOOLS_MAX_LENGTH} characters` });
      }
      if (typeof body.sharedInvestigationTools === 'string') {
        const lines = body.sharedInvestigationTools.split('\n').map((l) => l.trim()).filter((l) => l.length > 0);
        const invalid = lines.filter((l) => !SHARED_INVESTIGATION_RULE_PATTERN.test(l));
        if (invalid.length > 0) {
          return reply.status(400).send({
            error: `次の行が "Bash(...)" 形式ではありません（未対応の行は Bash を一切許可しません）: ${invalid.join(' / ')}`,
          });
        }
        normalizedTools = lines.join('\n') || null;
      } else {
        normalizedTools = null;
      }
    }

    const project = await prisma.project.findFirst({
      where: { id: projectId, machine: { userId } },
      select: { id: true },
    });
    if (!project) return reply.status(404).send({ error: 'Project not found' });

    const updated = await prisma.project.update({
      where: { id: projectId },
      data: {
        ...(body.sharedInvestigation !== undefined ? { sharedInvestigation: body.sharedInvestigation } : {}),
        ...(normalizedTools !== undefined ? { sharedInvestigationTools: normalizedTools } : {}),
      },
      select: { sharedInvestigation: true, sharedInvestigationTools: true },
    });

    return {
      success: true,
      sharedInvestigation: updated.sharedInvestigation,
      sharedInvestigationTools: updated.sharedInvestigationTools ?? '',
    };
  });

  // ========================================
  // プロジェクトのビルドログ一覧
  // ========================================
  app.get('/api/projects/:projectId/builds', async (request, reply) => {
    // @ts-ignore
    const userId = request.user.id;
    const { projectId } = request.params as { projectId: string };

    // プロジェクトの存在とユーザーの権限を確認
    const project = await prisma.project.findFirst({
      where: { id: projectId, machine: { userId } },
    });

    if (!project) {
      return reply.status(404).send({ error: 'Project not found' });
    }

    // ビルドログを降順で取得（最大50件）
    const builds = await prisma.buildLog.findMany({
      where: { projectId },
      orderBy: { buildNumber: 'desc' },
      take: 50,
      include: {
        machine: {
          select: { name: true, displayName: true },
        },
      },
    });

    return {
      builds: builds.map((b: any) => ({
        buildNumber: b.buildNumber,
        summary: b.summary,
        prompt: b.prompt,
        createdAt: b.createdAt,
        machineName: b.machine.displayName ?? b.machine.name,
      })),
    };
  });

  // ========================================
  // プロジェクトファイル読み取り（Agent 経由）
  // ========================================
  app.get('/api/projects/:projectId/file', async (request, reply) => {
    const userId = (request as any).user.id as string;
    const { projectId } = request.params as { projectId: string };
    const { filePath } = request.query as { filePath?: string };

    if (!filePath) {
      return reply.status(400).send({ error: 'filePath query parameter is required' });
    }

    // ファイルパスの基本バリデーション（パストラバーサル防止）
    if (filePath.includes('..') || filePath.startsWith('/') || filePath.startsWith('\\')) {
      return reply.status(400).send({ error: 'Invalid file path' });
    }

    const project = await prisma.project.findFirst({
      where: { id: projectId, machine: { userId } },
      include: { machine: true },
    });

    if (!project) {
      return reply.status(404).send({ error: 'Project not found' });
    }

    if (!getConnectedAgents().has(project.machineId)) {
      return reply.status(503).send({ error: 'Agent is offline' });
    }

    try {
      const result = await requestProjectFileRead(project.machineId, project.path, filePath);
      return { content: result.content };
    } catch (err: any) {
      return reply.status(500).send({ error: err.message || 'Failed to read project file' });
    }
  });

  /**
   * 最新プランファイルを Agent 経由で取得
   * @route GET /api/projects/:projectId/plan
   */
  app.get('/api/projects/:projectId/plan', async (request, reply) => {
    const userId = (request as any).user.id as string;
    const { projectId } = request.params as { projectId: string };

    const project = await prisma.project.findFirst({
      where: { id: projectId, machine: { userId } },
      include: { machine: true },
    });

    if (!project) {
      return reply.status(404).send({ error: 'Project not found' });
    }

    if (!getConnectedAgents().has(project.machineId)) {
      return reply.status(503).send({ error: 'Agent is offline' });
    }

    try {
      // #375: projectPath を渡してプロジェクトスコープにする。
      // 渡さないと machineId スコープになり、同一マシンの別プロジェクトのプランが返る（#246）。
      const result = await requestLatestPlanFile(project.machineId, project.path);
      return { filename: result.filename, content: result.content };
    } catch (err: any) {
      return reply.status(500).send({ error: err.message || 'Failed to read plan file' });
    }
  });

  /**
   * プロジェクト横断メッセージ履歴（全セッションを横断してカーソルベースページネーション）
   * @route GET /api/projects/:projectId/messages?limit=30&before=<messageId>
   */
  app.get('/api/projects/:projectId/messages', async (request: FastifyRequest<{ Params: { projectId: string }; Querystring: { limit?: string; before?: string } }>, reply: FastifyReply) => {
    const userId = (request as any).user.id;
    const { projectId } = request.params;
    const limit = Math.min(100, Math.max(1, parseInt(request.query.limit || '30', 10) || 30));
    const before = request.query.before || undefined;

    // プロジェクト認可チェック
    const project = await prisma.project.findFirst({
      where: { id: projectId, machine: { userId } },
    });
    if (!project) {
      return reply.status(404).send({ error: 'Project not found' });
    }

    // カーソル条件: before が指定されていれば、そのメッセージより古いものを取得
    // タスク（定期実行）の会話はタスク画面の実行履歴から開く（通常の履歴に混ぜない）
    const whereClause: any = { session: { projectId, userId, ...excludeTaskSessions() } };
    if (before) {
      const cursorMsg = await prisma.message.findUnique({
        where: { id: before },
        select: { createdAt: true },
      });
      if (cursorMsg) {
        whereClause.createdAt = { lt: cursorMsg.createdAt };
      }
    }

    // limit + 1 件取得して hasMore を判定（全セッション横断）
    const messages = await prisma.message.findMany({
      where: whereClause,
      orderBy: { createdAt: 'desc' },
      take: limit + 1,
      select: {
        id: true,
        role: true,
        content: true,
        createdAt: true,
        sourceProjectName: true,
        summary: true,
        shareToken: true,
        shareExpiresAt: true,
        files: {
          select: { id: true, filename: true, mimeType: true, size: true, direction: true },
        },
      },
    });

    const hasMore = messages.length > limit;
    const result = hasMore ? messages.slice(0, limit) : messages;

    // 時系列順（古い→新しい）に並び替えて返す
    result.reverse();
    const shareEnabled = await resolveOrgFlag(userId, 'responseShare', isResponseShareEnabled(process.env.DEVRELAY_RESPONSE_SHARE));

    reply.header('Cache-Control', 'no-store');
    return reply.send({
      messages: result.map(m => {
        const split = applyResponseSplitForHistoryRow(m, shareEnabled);
        return {
          id: m.id,
          role: m.role,
          content: split.content,
          shareUrl: split.shareUrl,
          createdAt: m.createdAt.toISOString(),
          files: m.files,
          sourceProjectName: m.sourceProjectName ?? undefined,
        };
      }),
      hasMore,
    });
  });

  // ========================================
  // ツール承認履歴
  // ========================================

  /** プロジェクトのツール承認履歴を取得（カーソルベースページネーション） */
  app.get('/api/projects/:projectId/approvals', async (request: FastifyRequest<{ Params: { projectId: string }; Querystring: { limit?: string; before?: string } }>, reply: FastifyReply) => {
    const userId = (request as any).user.id;
    const { projectId } = request.params;
    const limit = Math.min(200, Math.max(1, parseInt(request.query.limit || '100', 10) || 100));
    const before = request.query.before || undefined;

    // プロジェクト認可チェック
    const project = await prisma.project.findFirst({
      where: { id: projectId, machine: { userId } },
    });
    if (!project) {
      return reply.status(404).send({ error: 'Project not found' });
    }

    // カーソル条件
    const whereClause: any = { projectId };
    if (before) {
      const cursor = await prisma.toolApproval.findUnique({
        where: { id: before },
        select: { createdAt: true },
      });
      if (cursor) {
        whereClause.createdAt = { lt: cursor.createdAt };
      }
    }

    const approvals = await prisma.toolApproval.findMany({
      where: whereClause,
      orderBy: { createdAt: 'desc' },
      take: limit + 1,
      select: {
        id: true,
        requestId: true,
        toolName: true,
        toolInput: true,
        status: true,
        createdAt: true,
        resolvedAt: true,
      },
    });

    const hasMore = approvals.length > limit;
    const result = hasMore ? approvals.slice(0, limit) : approvals;

    // 時系列順（古い→新しい）に並び替えて返す
    result.reverse();

    return reply.send({
      approvals: result.map(a => ({
        id: a.id,
        requestId: a.requestId,
        toolName: a.toolName,
        toolInput: a.toolInput,
        status: a.status,
        createdAt: a.createdAt.toISOString(),
        resolvedAt: a.resolvedAt?.toISOString() ?? null,
      })),
      hasMore,
    });
  });

  // ========================================
  // 設定（UserSettings）
  // ========================================

  // 設定取得
  app.get('/api/settings', async (request) => {
    // @ts-ignore
    const userId = request.user.id;

    const settings = await prisma.userSettings.findMany({
      where: { userId },
    });

    const result: Record<string, string> = {};
    for (const s of settings) {
      // Agreement テンプレートは専用 API で取得するため、汎用設定レスポンスからは除外
      if (s.key === SettingKeys.AGREEMENT_TEMPLATE) continue;
      // 2026-10-23: FCM トークン・Web Push 購読情報（auth/p256dh 秘密鍵含む）は
      // 素の値のまま WebUI に流れていた（WebUI 側は未使用）。専用 API
      // （GET /api/push/fcm/devices、マスク済み）で見せるため汎用設定レスポンスからは除外する
      if (s.key === SettingKeys.FCM_TOKENS || s.key === SettingKeys.PUSH_SUBSCRIPTIONS) continue;
      // Backlog 連携（複数接続）: 接続一覧の JSON には API キーが入っているため返さない（専用 API GET /api/backlog/config で伏せて返す）
      if (s.key === SettingKeys.BACKLOG_CONNECTIONS) continue;
      // 課題の状態の控え（スレッド一覧用、専用 API GET /api/backlog/known-statuses で返す）
      if (s.key === SettingKeys.BACKLOG_STATUS_CACHE) continue;
      // 機能一覧の判断（専用 API GET /api/features で返す）
      if (s.key === SettingKeys.FEATURE_DECISIONS) continue;
      // 暗号化された値は復号化
      result[s.key] = s.encrypted ? decrypt(s.value) : s.value;
    }

    // API キー・トークンはマスク表示
    if (result.openai_api_key) {
      result.openai_api_key = maskApiKey(result.openai_api_key);
    }
    if (result.anthropic_api_key) {
      result.anthropic_api_key = maskApiKey(result.anthropic_api_key);
    }
    if (result.gemini_api_key) {
      result.gemini_api_key = maskApiKey(result.gemini_api_key);
    }
    if (result.discord_bot_token) {
      result.discord_bot_token = maskApiKey(result.discord_bot_token);
    }
    if (result.telegram_bot_token) {
      result.telegram_bot_token = maskApiKey(result.telegram_bot_token);
    }
    // Backlog 連携（2026-11-21）: 個人の Backlog API キーも素の値を返さない
    if (result.backlog_api_key) {
      result.backlog_api_key = maskApiKey(result.backlog_api_key);
    }

    return result;
  });

  // 設定更新
  app.put('/api/settings/:key', async (request, reply) => {
    // @ts-ignore
    const userId = request.user.id;
    const { key } = request.params as { key: string };
    const { value } = request.body as { value: string };

    if (!value) {
      return reply.status(400).send({ error: 'Value is required' });
    }

    // WebUI display language is a constrained preference.  Keep the generic
    // settings endpoint for backwards compatibility, but reject invalid values
    // instead of persisting a preference no client can render.
    if (key === SettingKeys.LANGUAGE && value !== 'en' && value !== 'ja') {
      return reply.status(400).send({ error: 'Language must be en or ja' });
    }

    // manager.devrelay.io へのログイン後リダイレクト設定も同様に文字列 'true'/'false' のみ許可する
    if (key === SettingKeys.MANAGER_REDIRECT && value !== 'true' && value !== 'false') {
      return reply.status(400).send({ error: 'managerRedirect must be true or false' });
    }

    // 応答の書式サイクル: 共有リンクの保存期間（日数）は 1〜365 の整数文字列のみ許可する
    // （不正値は resolveShareTtlDays() 側でも既定値にフォールバックするが、保存時点で弾いておく）
    if (key === SettingKeys.RESPONSE_SHARE_TTL_DAYS) {
      const n = Number.parseInt(value, 10);
      if (!Number.isFinite(n) || n < 1 || n > 365 || String(n) !== value.trim()) {
        return reply.status(400).send({ error: 'response_share_ttl_days must be an integer between 1 and 365' });
      }
    }

    // 組織プロバイダー強制サイクル: AI プロバイダー設定キーは enum 値のみ許可する
    // （既存バグ修正: 不正な値を保存すると機能が黙って止まっていた）
    if (isOrgAiProviderKey(key) && !isValidOrgAiDefaultValue(key, value.trim())) {
      return reply.status(400).send({ error: `${key} には openai / anthropic / gemini / none のいずれかを指定してください` });
    }

    // #372: 組織AIデフォルトでロックされているモデル設定キー・AI プロバイダー設定キーは変更を拒否する
    if (await isAiSettingLocked(userId, key, process.env.DEVRELAY_ORG_PROVIDER_DEFAULTS)) {
      return reply.status(403).send({ error: 'この設定は組織管理者によりロックされています' });
    }

    // API キー・トークンは暗号化して保存
    const shouldEncrypt = key.includes('api_key') || key.includes('secret') || key.includes('token');
    const storedValue = shouldEncrypt ? encrypt(value) : value;

    await prisma.userSettings.upsert({
      where: { userId_key: { userId, key } },
      update: { value: storedValue, encrypted: shouldEncrypt },
      create: { userId, key, value: storedValue, encrypted: shouldEncrypt },
    });

    return { success: true };
  });

  // 設定削除
  app.delete('/api/settings/:key', async (request, reply) => {
    // @ts-ignore
    const userId = request.user.id;
    const { key } = request.params as { key: string };

    // #372: 組織AIデフォルトでロックされているモデル設定キー・AI プロバイダー設定キーは削除も拒否する
    // （削除すると undefined になり decideEffectiveModel の org フォールバックは効くが、
    //  ロック中に個人操作を受理したように見せない明示拒否のほうが挙動が分かりやすいため）
    if (await isAiSettingLocked(userId, key, process.env.DEVRELAY_ORG_PROVIDER_DEFAULTS)) {
      return reply.status(403).send({ error: 'この設定は組織管理者によりロックされています' });
    }

    await prisma.userSettings.delete({
      where: { userId_key: { userId, key } },
    }).catch(() => {});

    return { success: true };
  });

  // ========================================
  // Agreement テンプレート
  // ========================================

  /**
   * Agreement テンプレートを取得
   * カスタムテンプレートがあればそれを返す。なければデフォルトを返す。
   */
  app.get('/api/agreement-template', async (request) => {
    // @ts-ignore
    const userId = request.user.id;

    const customTemplate = await getUserSetting(userId, SettingKeys.AGREEMENT_TEMPLATE);

    return {
      template: customTemplate ?? DEFAULT_RULES_TEMPLATE,
      isCustom: customTemplate !== null,
      defaultTemplate: DEFAULT_RULES_TEMPLATE,
    };
  });

  /**
   * Agreement テンプレートを保存（カスタマイズ）
   */
  app.put('/api/agreement-template', async (request, reply) => {
    // @ts-ignore
    const userId = request.user.id;
    const { template } = request.body as { template: string };

    if (!template || template.trim().length === 0) {
      return reply.status(400).send({ error: 'Template cannot be empty' });
    }

    await prisma.userSettings.upsert({
      where: { userId_key: { userId, key: SettingKeys.AGREEMENT_TEMPLATE } },
      update: { value: template, encrypted: false },
      create: { userId, key: SettingKeys.AGREEMENT_TEMPLATE, value: template, encrypted: false },
    });

    return { success: true };
  });

  /**
   * Agreement テンプレートをデフォルトにリセット（カスタムテンプレートを削除）
   */
  app.delete('/api/agreement-template', async (request) => {
    // @ts-ignore
    const userId = request.user.id;

    await prisma.userSettings.deleteMany({
      where: { userId, key: SettingKeys.AGREEMENT_TEMPLATE },
    });

    return { success: true, template: DEFAULT_RULES_TEMPLATE };
  });

  // ========================================
  // プランモード許可ツール（Allowed Tools）
  // ========================================

  /**
   * Linux/Windows 両方の allowedTools 設定を取得
   * カスタム値と各 OS のデフォルト値を返す
   */
  app.get('/api/settings/allowed-tools', async (request) => {
    // @ts-ignore
    const userId = request.user.id;

    const [linuxRaw, windowsRaw] = await Promise.all([
      getUserSetting(userId, SettingKeys.ALLOWED_TOOLS_LINUX),
      getUserSetting(userId, SettingKeys.ALLOWED_TOOLS_WINDOWS),
    ]);

    return {
      linux: {
        tools: linuxRaw ? JSON.parse(linuxRaw) as string[] : null,
        defaults: DEFAULT_ALLOWED_TOOLS_LINUX,
      },
      windows: {
        tools: windowsRaw ? JSON.parse(windowsRaw) as string[] : null,
        defaults: DEFAULT_ALLOWED_TOOLS_WINDOWS,
      },
    };
  });

  /**
   * 特定 OS の allowedTools を保存し、該当 OS のオンライン Agent にリアルタイム配信
   * tools が null の場合はカスタム設定を削除（デフォルトに戻す）
   */
  app.put('/api/settings/allowed-tools', async (request, reply) => {
    // @ts-ignore
    const userId = request.user.id;
    const { os, tools } = request.body as { os: 'linux' | 'windows'; tools: string[] | null };

    if (!os || !['linux', 'windows'].includes(os)) {
      return reply.status(400).send({ error: 'os must be "linux" or "windows"' });
    }

    const settingKey = os === 'linux' ? SettingKeys.ALLOWED_TOOLS_LINUX : SettingKeys.ALLOWED_TOOLS_WINDOWS;

    if (tools === null) {
      // デフォルトにリセット: UserSettings から削除
      await prisma.userSettings.deleteMany({
        where: { userId, key: settingKey },
      });
    } else {
      // カスタム値を保存（JSON 文字列として保存）
      await prisma.userSettings.upsert({
        where: { userId_key: { userId, key: settingKey } },
        update: { value: JSON.stringify(tools), encrypted: false },
        create: { userId, key: settingKey, value: JSON.stringify(tools), encrypted: false },
      });
    }

    // 該当 OS のオンライン Agent に配信
    await pushAllowedToolsToAgents(userId, os, tools);

    return { success: true };
  });

  // ========================================
  // ダッシュボード統計
  // ========================================
  app.get('/api/dashboard/stats', async (request) => {
    // @ts-ignore
    const userId = request.user.id;

    const [machineCount, projectCount, sessionCount, recentSessions] = await Promise.all([
      prisma.machine.count({ where: { userId, deletedAt: null } }),
      prisma.project.count({ where: { deletedAt: null, machine: { userId } } }),
      prisma.session.count({ where: { userId } }),
      prisma.session.findMany({
        where: { userId },
        orderBy: { startedAt: 'desc' },
        take: 5,
        include: {
          project: { select: { name: true } },
          machine: { select: { name: true, displayName: true } },
        },
      }),
    ]);

    const connectedAgents = getConnectedAgents();
    const onlineMachines = await prisma.machine.count({
      where: {
        userId,
        deletedAt: null,
        id: { in: Array.from(connectedAgents.keys()) },
      },
    });

    return {
      machines: { total: machineCount, online: onlineMachines },
      projects: projectCount,
      sessions: sessionCount,
      recentSessions: recentSessions.map((s: SessionWithRelations) => ({
        id: s.id,
        projectName: s.project.name,
        machineName: s.machine.name,
        machineDisplayName: s.machine.displayName ?? null,
        aiTool: s.aiTool,
        status: s.status,
        startedAt: s.startedAt,
        endedAt: s.endedAt,
      })),
    };
  });

  // ========================================
  // プラットフォーム連携
  // ========================================

  // 連携済みプラットフォーム一覧
  app.get('/api/platforms', async (request) => {
    // @ts-ignore
    const userId = request.user.id;
    return await getLinkedPlatforms(userId);
  });

  // コードでプラットフォームをリンク
  app.post('/api/platforms/link', async (request, reply) => {
    // @ts-ignore
    const userId = request.user.id;
    const { code } = request.body as { code: string };

    if (!code || code.trim().length === 0) {
      return reply.status(400).send({ error: 'Code is required' });
    }

    const result = await validateAndConsumeLinkCode(code.trim(), userId);

    if (!result.success) {
      return reply.status(400).send({ error: result.error });
    }

    return {
      success: true,
      platform: result.platform,
      platformName: result.platformName,
    };
  });

  // プラットフォームのリンク解除
  app.delete('/api/platforms/:platform', async (request, reply) => {
    // @ts-ignore
    const userId = request.user.id;
    const { platform } = request.params as { platform: string };

    const success = await unlinkPlatform(userId, platform);

    if (!success) {
      return reply.status(404).send({ error: 'Platform link not found' });
    }

    return { success: true };
  });

  // ========================================
  // 診断（会話履歴レール「スピナーが止まらない」調査用、システム管理者限定・read-only）
  // ========================================

  /**
   * 2026-10-18 根治サイクル: `progressTrackers`（session-manager.ts）と `inFlightTurns` の
   * 全エントリをそのまま返す（フィルタ・削除なし）。「running が張り付いている」報告が来たとき、
   * 推測で調査を再開せず 1 コマンドで「どのセッションのどちらの台帳が残っているか」を確定させるため。
   * キルスイッチ DEVRELAY_DEBUG_TURNS（既定 ON。'0' で 404、既存キルスイッチと同じ流儀）。
   */
  app.get('/api/debug/turns', async (request, reply) => {
    if (!isDebugTurnsEnabled(process.env.DEVRELAY_DEBUG_TURNS)) {
      return reply.status(404).send({ error: 'Debug turns endpoint is disabled (DEVRELAY_DEBUG_TURNS=0)' });
    }
    if (!requireSystemAdmin(request as unknown as MinimalRequest, reply)) return;
    const nowMs = Date.now();
    return {
      nowMs,
      progressTrackers: listProgressTrackers(nowMs),
      inFlightTurns: inFlightTurns.listAll(nowMs),
    };
  });

  // ========================================
  // サービス再起動（PM2 で管理）
  // ========================================

  /**
   * サーバー再起動（システム管理者のみ、#367）。
   *
   * 再起動耐性サイクル（2026-11-25）: 会話中なら 409 で断る（`force:true` で越えられる。
   * `POST /api/machines/:id/restart` と同じパターン・同じ純関数を再利用）。通過したら、
   * まだ正常稼働しているうちに全 WebUI・全 Agent へ予告を配信してから再起動コマンドを叩く
   * （`restart-notice.ts`）。pm2/nssm の停止猶予設定には一切依存しない。
   */
  app.post('/api/services/restart/server', async (request, reply) => {
    // FastifyRequest 型は request.user を宣言していない（他ハンドラも @ts-ignore で参照）ため、
    // MinimalRequest への構造的キャストには一段 unknown を挟む必要がある。
    if (!requireSystemAdmin(request as unknown as MinimalRequest, reply)) return;
    try {
      const body = (request.body ?? {}) as { force?: boolean };
      const query = (request.query ?? {}) as { force?: string };
      const force = body.force === true || query.force === '1' || query.force === 'true';

      if (isRestartGateEnabled(process.env.DEVRELAY_RESTART_GATE)) {
        const busyState = await getGlobalBusyState();
        if (decideManualUpdate({ busy: busyState !== null, force }) === 'hold') {
          console.log(`⏸️ [restart:server] held: ${formatBusyReason(busyState)} (force=${force})`);
          return reply.status(409).send({ error: buildBusyHoldApiMessage(busyState) });
        }
      }

      const noticeMs = resolveRestartNoticeWaitMs(process.env.DEVRELAY_RESTART_NOTICE_WAIT_MS);

      // バックグラウンドで再起動（レスポンスを返してから再起動）。予告はまだプロセスが正常に
      // 稼働している今のうちに配信し、その後 noticeMs 待ってから再起動コマンドを叩く。
      setTimeout(async () => {
        try {
          const sent = broadcastRestartingNotice(noticeMs);
          console.log(`📢 [restart:server] notice sent: web=${sent.web}, agents=${sent.agents}`);
          await new Promise(resolve => setTimeout(resolve, noticeMs));
          await execAsync(SERVICE_RESTART_CMD);
        } catch (err) {
          console.error('Failed to restart server:', err);
        }
      }, 500);

      return { success: true, message: 'Server restart initiated' };
    } catch (err) {
      console.error('Failed to initiate server restart:', err);
      return reply.status(500).send({ error: 'Failed to restart server' });
    }
  });

  // サービスステータス取得（システム管理者のみ、#367。
  // Agent は pm2 に登録してはいけない機体のため、Agent 側のプローブは行わない）
  app.get('/api/services/status', async (request, reply) => {
    if (!requireSystemAdmin(request as unknown as MinimalRequest, reply)) return;
    try {
      // 既定の pm2 コマンドは `pm2 pid <name>` が対象未登録でも exit 0 で空文字を返す仕様のため
      // 従来どおり stdout の内容で判定する。カスタムコマンド（Windows の `sc query` 等）を
      // 設定した場合は、コマンドの成否（exit code）のみで active/inactive を判定する
      // （終了コードが 0 以外、または実行自体に失敗した場合は inactive 扱い）。
      const isDefaultStatusCmd = SERVICE_STATUS_CMD === DEFAULT_SERVICE_STATUS_CMD;
      const serverStatus = await execAsync(SERVICE_STATUS_CMD).then(
        (result) => {
          if (isDefaultStatusCmd) {
            return result.stdout.trim() !== '' && result.stdout.trim() !== '0' ? 'active' : 'inactive';
          }
          return 'active';
        },
        () => 'inactive'
      );

      // 再起動耐性サイクル: 会話中ガードの判断材料を一緒に返す（`restart-when-idle` CLI の
      // `--status` 表示用。busy 判定自体は会話中ガードと同じ `getGlobalBusyState()` を使う）。
      const busyState = await getGlobalBusyState();
      return {
        server: serverStatus,
        busy: busyState !== null,
        busyReason: formatBusyReason(busyState),
      };
    } catch (err) {
      console.error('Failed to get service status:', err);
      return reply.status(500).send({ error: 'Failed to get service status' });
    }
  });

  // ========================================
  // 履歴エクスポート
  // ========================================

  // 日付一覧取得
  app.get('/api/projects/:projectId/history/dates', async (request, reply) => {
    // @ts-ignore
    const userId = request.user.id;
    const { projectId } = request.params as { projectId: string };

    // プロジェクトの存在とユーザーの権限を確認
    const project = await prisma.project.findFirst({
      where: { id: projectId, machine: { userId } },
      include: { machine: true }
    });

    if (!project) {
      return reply.status(404).send({ error: 'Project not found' });
    }

    // Agent がオンラインか確認
    const connectedAgents = getConnectedAgents();
    if (!connectedAgents.has(project.machineId)) {
      return reply.status(503).send({ error: 'Agent is offline' });
    }

    try {
      const dates = await requestHistoryDates(project.machineId, project.path);
      return { dates };
    } catch (err: any) {
      console.error('Failed to get history dates:', err);
      return reply.status(500).send({ error: err.message || 'Failed to get history dates' });
    }
  });

  // ZIP ダウンロード
  app.get('/api/projects/:projectId/history/:date/download', async (request, reply) => {
    // @ts-ignore
    const userId = request.user.id;
    const { projectId, date } = request.params as { projectId: string; date: string };

    // 日付フォーマット検証
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      return reply.status(400).send({ error: 'Invalid date format. Use YYYY-MM-DD' });
    }

    // プロジェクトの存在とユーザーの権限を確認
    const project = await prisma.project.findFirst({
      where: { id: projectId, machine: { userId } },
      include: { machine: true }
    });

    if (!project) {
      return reply.status(404).send({ error: 'Project not found' });
    }

    // Agent がオンラインか確認
    const connectedAgents = getConnectedAgents();
    if (!connectedAgents.has(project.machineId)) {
      return reply.status(503).send({ error: 'Agent is offline' });
    }

    try {
      const zipContent = await requestHistoryExport(project.machineId, project.path, date);
      const buffer = Buffer.from(zipContent, 'base64');

      reply.header('Content-Type', 'application/zip');
      reply.header('Content-Disposition', contentDisposition('attachment', `${project.name}_${date}.zip`));
      return reply.send(buffer);
    } catch (err: any) {
      console.error('Failed to export history:', err);
      return reply.status(500).send({ error: err.message || 'Failed to export history' });
    }
  });

  // ========================================
  // セッション使用量 API
  // ========================================

  /**
   * セッション内の会話使用量を取得する
   * ユーザーメッセージ（IN）と AI 応答（OUT）をペアにして、各ペアの使用量データを返す
   * @route GET /api/sessions/:sessionId/usage
   */
  app.get('/api/sessions/:sessionId/usage', async (request: FastifyRequest<{ Params: { sessionId: string } }>, reply: FastifyReply) => {
    const { sessionId } = request.params;
    const userId = (request as any).user.id;

    // セッション情報を取得（認可チェック含む）
    const session = await prisma.session.findUnique({
      where: { id: sessionId },
      include: {
        project: { select: { name: true } },
        machine: { select: { name: true, displayName: true } },
      },
    });

    if (!session) {
      return reply.status(404).send({ error: 'Session not found' });
    }

    // ユーザー認可: セッションの所有者のみアクセス可能
    if (session.userId !== userId) {
      return reply.status(403).send({ error: 'Forbidden' });
    }

    // セッション内の全メッセージを時系列順に取得
    const messages = await prisma.message.findMany({
      where: { sessionId },
      orderBy: { createdAt: 'asc' },
      select: {
        id: true,
        role: true,
        content: true,
        usageData: true,
        createdAt: true,
      },
    });

    // user → ai のペアを構築
    // user メッセージの直後の ai メッセージをペアとして扱う
    const conversations: Array<{
      userMessage: { content: string; createdAt: string };
      aiMessage: { content: string; createdAt: string } | null;
      usage: {
        model: string | null;
        inputTokens: number;
        outputTokens: number;
        cacheReadTokens: number;
        cacheCreationTokens: number;
        durationMs: number;
      } | null;
    }> = [];

    let totalInputTokens = 0;
    let totalOutputTokens = 0;
    let totalDurationMs = 0;

    // `modelUsage` はセッション累計のため、Model 表示には直前の AI ターンの usageData も使う
    const previousUsageByMsgId = new Map<string, any>();
    let lastUsage: any = null;
    for (const m of messages) {
      if (m.role !== 'ai') continue;
      previousUsageByMsgId.set(m.id, lastUsage);
      if (m.usageData) lastUsage = m.usageData;
    }

    for (let i = 0; i < messages.length; i++) {
      const msg = messages[i];

      if (msg.role === 'user') {
        // 直後の ai メッセージを探す
        const aiMsg = (i + 1 < messages.length && messages[i + 1].role === 'ai')
          ? messages[i + 1]
          : null;

        let usageInfo = null;
        if (aiMsg?.usageData) {
          const data = aiMsg.usageData as any;
          const inputTokens = data.usage?.input_tokens ?? 0;
          const outputTokens = data.usage?.output_tokens ?? 0;
          const cacheReadTokens = data.usage?.cache_read_input_tokens ?? 0;
          const cacheCreationTokens = data.usage?.cache_creation_input_tokens ?? 0;
          const durationMs = data.durationMs ?? 0;

          usageInfo = {
            // 使用モデル誤判定根治サイクル（2026-12-03）: `data.model` は旧 Agent の「先頭キー」
            // 方式で誤判定されている可能性があるため、`resolveDisplayModel()` で読み出し時に
            // 補正する（DB の `usageData` 自体は書き換えない）。コスト計算（`resolveMessageCost`）
            // には手を入れない方針のため、この補正は Model 表示にのみ影響する。
            model: resolveDisplayModel(data, previousUsageByMsgId.get(aiMsg.id)),
            inputTokens,
            outputTokens,
            cacheReadTokens,
            cacheCreationTokens,
            durationMs,
          };

          totalInputTokens += inputTokens;
          totalOutputTokens += outputTokens;
          totalDurationMs += durationMs;
        }

        conversations.push({
          userMessage: {
            content: msg.content,
            createdAt: msg.createdAt.toISOString(),
          },
          aiMessage: aiMsg ? {
            content: aiMsg.content,
            createdAt: aiMsg.createdAt.toISOString(),
          } : null,
          usage: usageInfo,
        });

        // ai メッセージがペアになった場合はスキップ
        if (aiMsg) i++;
      }
    }

    // 表示名の解決: displayName ?? name
    const machineName = session.machine.displayName ?? session.machine.name;

    return reply.send({
      sessionId,
      machineName,
      projectName: session.project.name,
      aiTool: session.aiTool,
      startedAt: session.startedAt.toISOString(),
      conversations,
      totalUsage: {
        inputTokens: totalInputTokens,
        outputTokens: totalOutputTokens,
        totalTokens: totalInputTokens + totalOutputTokens,
        totalDurationMs,
      },
    });
  });

  // ========================================
  // セッション履歴 API（Chat タブ復元・メッセージ履歴用）
  // ========================================

  /**
   * ユーザーのアクティブセッション一覧を取得（タブ復元用）
   * プロジェクトごとに最新1件を返す（重複排除）
   * @route GET /api/sessions/active
   */
  app.get('/api/sessions/active', async (request: FastifyRequest<{ Querystring: { limit?: string } }>, reply: FastifyReply) => {
    const userId = (request as any).user.id;
    const limit = Math.min(20, Math.max(1, parseInt(request.query.limit || '10', 10) || 10));

    // アクティブセッションをプロジェクトごとに最新1件取得
    const sessions = await prisma.session.findMany({
      // タスク（定期実行）の会話はチャットのタブに復元しない
      where: { userId, status: 'active', ...excludeTaskSessions() },
      orderBy: { startedAt: 'desc' },
      include: {
        project: { select: { id: true, name: true } },
        machine: { select: { id: true, name: true, displayName: true } },
        _count: { select: { messages: true } },
      },
    });

    // プロジェクトごとに最新1件に重複排除
    const seen = new Set<string>();
    const unique = sessions.filter(s => {
      if (seen.has(s.projectId)) return false;
      seen.add(s.projectId);
      return true;
    }).slice(0, limit);

    const connectedAgents = getConnectedAgents();

    return reply.send({
      sessions: unique.map(s => ({
        sessionId: s.id,
        projectId: s.project.id,
        projectName: s.project.name,
        machineId: s.machine.id,
        machineDisplayName: s.machine.displayName ?? s.machine.name,
        machineOnline: connectedAgents.has(s.machine.id),
        messageCount: s._count.messages,
        startedAt: s.startedAt.toISOString(),
      })),
    });
  });

  /**
   * セッションのメッセージ履歴をカーソルベースページネーションで取得
   * @route GET /api/sessions/:id/messages?limit=30&before=<messageId>
   */
  app.get('/api/sessions/:id/messages', async (request: FastifyRequest<{ Params: { id: string }; Querystring: { limit?: string; before?: string } }>, reply: FastifyReply) => {
    const userId = (request as any).user.id;
    const { id: sessionId } = request.params;
    const limit = Math.min(100, Math.max(1, parseInt(request.query.limit || '30', 10) || 30));
    const before = request.query.before || undefined;

    // セッション認可チェック
    const session = await prisma.session.findUnique({
      where: { id: sessionId },
      select: { userId: true },
    });

    if (!session || session.userId !== userId) {
      return reply.status(404).send({ error: 'Session not found' });
    }

    // カーソル条件: before が指定されていれば、そのメッセージより古いものを取得
    const whereClause: any = { sessionId };
    if (before) {
      const cursorMsg = await prisma.message.findUnique({
        where: { id: before },
        select: { createdAt: true },
      });
      if (cursorMsg) {
        whereClause.createdAt = { lt: cursorMsg.createdAt };
      }
    }

    // limit + 1 件取得して hasMore を判定
    const messages = await prisma.message.findMany({
      where: whereClause,
      orderBy: { createdAt: 'desc' },
      take: limit + 1,
      select: {
        id: true,
        role: true,
        content: true,
        createdAt: true,
        summary: true,
        shareToken: true,
        shareExpiresAt: true,
        files: {
          select: { id: true, filename: true, mimeType: true, size: true, direction: true },
        },
      },
    });

    const hasMore = messages.length > limit;
    const result = hasMore ? messages.slice(0, limit) : messages;

    // 時系列順（古い→新しい）に並び替えて返す
    result.reverse();
    const shareEnabled = await resolveOrgFlag(userId, 'responseShare', isResponseShareEnabled(process.env.DEVRELAY_RESPONSE_SHARE));

    return reply.send({
      messages: result.map(m => {
        const split = applyResponseSplitForHistoryRow(m, shareEnabled);
        return {
          id: m.id,
          role: m.role,
          content: split.content,
          shareUrl: split.shareUrl,
          createdAt: m.createdAt.toISOString(),
          files: m.files,
        };
      }),
      hasMore,
    });
  });

  // ========================================
  // スレッド管理 cycle1: /api/threads・/api/sessions/:id 系
  // ========================================

  /**
   * プロジェクト横断のスレッド一覧（1 project 1 active 前提の解消）
   * @route GET /api/threads?projectId=&limit=
   */
  app.get('/api/threads', async (request: FastifyRequest<{ Querystring: { projectId?: string; limit?: string; origin?: string } }>, reply: FastifyReply) => {
    const userId = (request as any).user.id;
    const { projectId } = request.query;
    const origin = parseThreadOrigin(request.query.origin);
    if (origin === null) {
      return reply.status(400).send({ error: 'origin must be interactive or mcp' });
    }
    const limit = Math.min(50, Math.max(1, parseInt(request.query.limit || '50', 10) || 50));

    if (projectId) {
      const project = await prisma.project.findUnique({ where: { id: projectId }, include: { machine: true } });
      const guard = evaluateProjectOwnership({
        project: project ? { machine: { userId: project.machine.userId } } : null,
        requestUserId: userId,
      });
      if (!guard.ok) {
        return reply.status(guard.status).send({ error: guard.error });
      }
    }

    // D3: 既定で active + ended を返す（v1 にアーカイブは無いため ended は単なる idle）。
    // 24h 掃除（index.ts）で ended になった放置スレッドも一覧から消えないようにする。
    //
    // 【最重要】orderBy が無いと PostgreSQL は順序を一切保証しない（実測では物理順＝最古から）。
    // その状態で take するとページの中身が「新しい順の先頭」ではなくなり、
    // /lite のプロジェクト横断一覧に古いゴミスレッドしか出ない、というのが元の不具合だった。
    //
    // 除外条件（一時セッション / ソフトデリート済み project・machine）は必ず LIMIT より
    // 手前（= DB の where）に置く。取得後に filter すると「除外された件数だけ一覧が短くなる」
    // 欠落バグになるため、この順序は不変条件として守ること。
    const sessions = await prisma.session.findMany({
      where: {
        userId,
        status: { in: ['active', 'ended'] },
        ...(projectId ? { projectId } : {}),
        ...(origin ? { origin } : {}),
        // ソフトデリート済みのプロジェクト / マシンに属するスレッドは一覧に出さない。
        // machine は Session.machineId 側で見る（表示する machineName / machineOnline が
        // s.machine 由来のため。project.machine とは別カラムで、乖離しうる）。
        project: { deletedAt: null },
        machine: { deletedAt: null },
        // teamexec_ / crossquery_ / askdesc_ の一時セッションを除外。
        // プレフィックス一覧の単一情報源は thread-scope.ts。
        ...buildEphemeralSessionIdExclusion(),
        // 「(無題)」大量発生の根治 サイクルA: ended かつ Message が1件も無い抜け殻
        // （u/x/a/`//connect` しか実行していない、または Agent オフラインで起動失敗した
        // スレッド）を一覧から隠す。「＋新規」直後（active・Message 0件）は隠れない。
        // buildEphemeralSessionIdExclusion() が既にトップレベル NOT キーを使っているため、
        // 本フィルタは AND キーで返す（thread-list-filter.ts のコメント参照。NOT キー衝突回避）。
        // キルスイッチ DEVRELAY_THREADS_HIDE_EMPTY_ENDED=0 で従来どおり全件表示に戻せる。
        ...buildEmptyEndedThreadExclusion(
          isHideEmptyEndedEnabled(process.env.DEVRELAY_THREADS_HIDE_EMPTY_ENDED)
        ),
      },
      include: {
        project: { select: { id: true, name: true } },
        machine: { select: { id: true, name: true, displayName: true } },
        _count: { select: { messages: true } },
      },
      // lastActiveAt は nullable。backfill 済み（NULL 0 件）かつ全 create 経路で
      // 初期化するようにしたが、万一 NULL が再発しても先頭を汚さないよう末尾に落とす。
      orderBy: { lastActiveAt: { sort: 'desc', nulls: 'last' } },
      take: limit,
    });

    // DB 側で並び替え済み。これは `threadSortKey`（lastActiveAt ?? startedAt）との
    // 差分を吸収する防御的な再ソートで、正常時は恒等変換になるのが正しい。
    // 【注意】ページ内の並べ替えしかできない。DB が take の外に落とした行は復活しない。
    let sorted = sortThreadsDesc(sessions);

    // Pulse 実行中可視性サイクル（2026-12-07）: `lastActiveAt` の更新漏れ（既存バグ。例:
    // 本サイクルで修正した approve_implementation の漏れ）が今後また別経路で再発しても、
    // 「動いているのに Pulse から消える」が起きないようにする多層防御。実行中ターン台帳
    // （`inFlightTurns`）に載っているがページに含まれていないセッションを追加取得し、先頭に
    // 差し込む（`limit` は超えさせない。除外条件は上のクエリと同一のものを適用する）。
    if (isRailRunningFirstEnabled(process.env.DEVRELAY_RAIL_RUNNING_FIRST)) {
      const runningNowMs = Date.now();
      const runningTtlMs = resolveRunningDisplayTtlMs(process.env.DEVRELAY_RAIL_RUNNING_TTL_MS);
      const pageIds = new Set(sorted.map((s) => s.id));
      const runningIds = [...new Set(
        inFlightTurns.listAll(runningNowMs)
          .filter((e) => e.ageMs < runningTtlMs)
          .map((e) => e.key)
      )].filter((id) => !pageIds.has(id));
      if (runningIds.length > 0) {
        const runningExtra = await prisma.session.findMany({
          where: {
            userId,
            status: { in: ['active', 'ended'] },
            id: { in: runningIds },
            ...(projectId ? { projectId } : {}),
            ...(origin ? { origin } : {}),
            project: { deletedAt: null },
            machine: { deletedAt: null },
            ...buildEphemeralSessionIdExclusion(),
            ...buildEmptyEndedThreadExclusion(
              isHideEmptyEndedEnabled(process.env.DEVRELAY_THREADS_HIDE_EMPTY_ENDED)
            ),
          },
          include: {
            project: { select: { id: true, name: true } },
            machine: { select: { id: true, name: true, displayName: true } },
            _count: { select: { messages: true } },
          },
          orderBy: { lastActiveAt: { sort: 'desc', nulls: 'last' } },
        });
        if (runningExtra.length > 0) {
          sorted = mergeRunningFirst({
            pageRows: sorted,
            runningRows: sortThreadsDesc(runningExtra),
            limit,
            getId: (s) => s.id,
          });
        }
      }
    }

    const connectedAgents = getConnectedAgents();

    // 「(無題)」大量発生の根治 サイクルB: 従来は sessions 1件ごとに
    // `prisma.message.findFirst()` を呼んでいた（最大 take=limit 件の N+1）。
    // `DISTINCT ON (sessionId, role)` の 1 クエリに集約し、role='user'/'ai' それぞれの
    // 最初のメッセージを同時に取得する（`@@index([sessionId, createdAt])` で高速）。
    // ids.length===0（sessions が空）のときは早期 return し、無意味な IN () クエリを避ける。
    const ids = sorted.map((s) => s.id);
    //
    // スレッドタイトル自動命名（0033）: role='user' は先頭 1 件ではなく先頭 FIRST_USER_ROWS 件を取り、
    // `n` / `n 1` / `e` 等のコマンドだけの発言を飛ばした最初の発言をラベル材料にする
    // （引継ぎスレッドが「n」と表示される問題の対策）。ai は従来どおり先頭 1 件。
    // ラベル材料にしか使わないため content は先頭 500 字だけ取る（巨大な貼り付けで転送量を増やさない）。
    const FIRST_USER_ROWS = 8;
    type FirstMessageRow = { sessionId: string; role: string; content: string };
    // 性能（2026-11-21 WebUI 重い件）: ROW_NUMBER() 窓関数版は対象スレッドの「全メッセージ」を読み
    // 1 行ずつ LEFT(content) を計算していたため、スレッドが長いほど一覧取得が遅くなった。
    // スレッドごとに `@@index([sessionId, createdAt])` を先頭から読んで LIMIT で打ち切る LATERAL 形にする。
    const firstMessageRows: FirstMessageRow[] = ids.length === 0 ? [] : await prisma.$queryRaw<FirstMessageRow[]>`
      SELECT s.id AS "sessionId", m.role, m.content
      FROM unnest(ARRAY[${Prisma.join(ids)}]::text[]) AS s(id)
      CROSS JOIN LATERAL (
        (SELECT 'user'::text AS role, LEFT(content, 500) AS content, "createdAt"
           FROM "Message" WHERE "sessionId" = s.id AND role = 'user'
           ORDER BY "createdAt" ASC LIMIT ${FIRST_USER_ROWS})
        UNION ALL
        (SELECT 'ai'::text AS role, LEFT(content, 500) AS content, "createdAt"
           FROM "Message" WHERE "sessionId" = s.id AND role = 'ai'
           ORDER BY "createdAt" ASC LIMIT 1)
      ) m
      ORDER BY s.id, m.role, m."createdAt" ASC
    `;
    const firstBySessionRole = new Map<string, { user?: string; users: string[]; ai?: string }>();
    for (const row of firstMessageRows) {
      const entry = firstBySessionRole.get(row.sessionId) ?? { users: [] };
      if (row.role === 'user') {
        if (entry.user === undefined) entry.user = row.content;
        entry.users.push(row.content);
      } else if (row.role === 'ai') entry.ai = row.content;
      firstBySessionRole.set(row.sessionId, entry);
    }

    // スレッドタイトル自動命名（0033）: 引継ぎスレッド（handoverFromSessionId あり）の引継ぎ元の題名。
    // autoTitle がまだ無い間は WebUI が「↪ 元の題名」と表示する。キルスイッチ OFF 時はクエリ自体を行わない。
    const autoTitleEnabled = isThreadAutoTitleEnabled(process.env.DEVRELAY_THREAD_AUTO_TITLE);
    const handoverSourceIds = autoTitleEnabled
      ? [...new Set(sorted.map((s) => s.handoverFromSessionId).filter((v): v is string => !!v))]
      : [];
    const handoverSourceTitle = new Map<string, string>();
    if (handoverSourceIds.length > 0) {
      const srcRows = await prisma.session.findMany({
        where: { id: { in: handoverSourceIds }, userId },
        select: { id: true, title: true, autoTitle: true },
      });
      for (const r of srcRows) {
        const t = (r.title && r.title.trim()) || (r.autoTitle && r.autoTitle.trim()) || null;
        if (t) handoverSourceTitle.set(r.id, t);
      }
    }

    // 会話履歴レール: 「未確認（緑✓）」判定用に、`role='ai'` の最新 createdAt をスレッドごとに
    // 取得する（`lastActiveAt` はユーザー送信時にしか更新されず AI 応答到着時には更新されない
    // ため、未読判定には使えない。詳細は thread-activity.ts のコメント参照）。
    // キルスイッチ OFF 時はクエリ自体を実行しない（レスポンス構造を旧実装と完全に一致させる）。
    const railEnabled = isConversationRailEnabled(process.env.DEVRELAY_CONVERSATION_RAIL);
    // スレッド状態バッジ: 追加クエリ不要（`Session.execCompletedAt`/`planReadyAt` は既に
    // 取得済みの `sorted` に含まれ、AI 応答の有無は下の `firstBySessionRole`（既存クエリ）で分かる）。
    const stateBadgeEnabled = isThreadStateBadgeEnabled(process.env.DEVRELAY_THREAD_STATE_BADGE);
    const nowMs = Date.now();
    type LastAiRow = { sessionId: string; lastAiAt: Date };
    const lastAiRows: LastAiRow[] = !railEnabled || ids.length === 0 ? [] : await prisma.$queryRaw<LastAiRow[]>`
      SELECT "sessionId", MAX("createdAt") AS "lastAiAt"
      FROM "Message"
      WHERE "sessionId" IN (${Prisma.join(ids)}) AND role = 'ai'
      GROUP BY "sessionId"
    `;
    const lastAiAtBySession = new Map<string, Date>();
    for (const row of lastAiRows) {
      lastAiAtBySession.set(row.sessionId, row.lastAiAt);
    }

    const threads = sorted.map((s) => {
      const first = firstBySessionRole.get(s.id);
      // 後方互換: 従来どおり role='user' の先頭 60 字を firstUserMessage として維持する。
      const firstUserMessage = first?.user ? first.user.slice(0, 60) : null;
      // 新規: タイトル導出のための追加ラベル材料（DB へは永続化せず、都度導出）。
      // labelFromUser: `[exec]`/`[w]`/`[teamexec]` タグを剥がしたユーザーメッセージ。
      // labelFromAi: 📊 contextInfo / 🔧 進捗マーカー行を除いた AI 応答の残り。
      const labelFromUser = first ? pickFirstLabelUserMessage(first.users, isTraditionalCommand) : null;
      const labelFromAi = first?.ai ? stripAiNoise(first.ai) : null;
      return {
        sessionId: s.id,
        title: s.title,
        // スレッドタイトル自動命名（0033）: AI が付けた題名（表示優先は title > autoTitle）と、
        // 引継ぎ元の題名。キルスイッチ OFF 時はキーごと省略（旧レスポンスと構造的に同一）。
        autoTitle: autoTitleEnabled ? (s.autoTitle ?? null) : undefined,
        handoverFromTitle: autoTitleEnabled
          ? (s.handoverFromSessionId ? (handoverSourceTitle.get(s.handoverFromSessionId) ?? null) : null)
          : undefined,
        projectId: s.project.id,
        projectName: s.project.name,
        machineName: s.machine.displayName ?? s.machine.name,
        machineOnline: connectedAgents.has(s.machineId),
        aiTool: s.aiTool,
        origin: s.origin,
        status: s.status,
        lastActiveAt: (s.lastActiveAt ?? s.startedAt).toISOString(),
        firstUserMessage,
        labelFromUser: labelFromUser ? labelFromUser.slice(0, 60) : null,
        labelFromAi: labelFromAi ? labelFromAi.slice(0, 60) : null,
        messageCount: s._count.messages,
        isScoped: s.agentScopeId !== null,
        // MCP ask サイクル: 質問スレッド（ask_project）の区別表示用。
        // 既存行は kind=NULL のため 'instruction' に正規化する（バックフィルなし、null 判定はしない）。
        kind: s.kind ?? 'instruction',
        cancelled: s.cancelledAt !== null,
        // 会話履歴レール: 実行中判定（`undefined` のときはキー自体を JSON に出さない。
        // キルスイッチ OFF 時のレスポンスを旧実装と構造的に同一にするため）。
        // 2026-10-18 根治: tracker の「有無」ではなく「鮮度」で判定する（thread-activity.ts 参照。
        // 回収漏れが再発しても自己回復するための二重の安全策）。
        running: resolveRunning({
          enabled: railEnabled,
          progressTrackerAgeMs: getProgressTrackerAgeMs(s.id, nowMs),
          inFlightStartedAtMs: inFlightTurns.getStartedAt(s.machineId, s.id),
          nowMs,
          // Pulse 実行中可視性サイクル（2026-12-07）: 既定2時間（DEVRELAY_RAIL_RUNNING_TTL_MS で可変）。
          // Sandbox 実行等、出力無しで長時間走る exec でスピナーが早期に消える問題への対応。
          displayTtlMs: resolveRunningDisplayTtlMs(process.env.DEVRELAY_RAIL_RUNNING_TTL_MS),
        }),
        // 会話履歴レール: 未確認（緑✓）判定用。キルスイッチ OFF 時は undefined（キー省略）。
        lastAiAt: railEnabled ? (lastAiAtBySession.get(s.id)?.toISOString() ?? null) : undefined,
        // 会話既読状態のサーバー管理化: このスレッドを最後に既読にした時点の lastAiAt
        // （= Session.lastSeenAiAt）。端末・ブラウザをまたいで既読状態を同期するため、
        // 従来の localStorage（devrelay-conversation-seen）に代わる出どころ。
        // running/lastAiAt と同じキルスイッチ・同じ流儀（OFF 時はキー自体を省略する）。
        seenAt: railEnabled ? (s.lastSeenAiAt?.toISOString() ?? null) : undefined,
        // Usage 案件必須サイクル: スレッド一覧に案件名を表示するため（null = 案件なし）
        usageCase: s.usageCase ?? null,
        // スレッド状態バッジ: 'executed' > 'planned' > 'answered'（到達した最上位）。
        // AI の文章は読まない（thread-state-rules.ts 参照）。キルスイッチ OFF 時は undefined（キー省略）。
        turnState: resolveThreadState({
          enabled: stateBadgeEnabled,
          hasAiMessage: first?.ai !== undefined,
          execCompletedAt: s.execCompletedAt,
          planReadyAt: s.planReadyAt,
        }),
      };
    });

    return reply.send({ threads });
  });

  /**
   * 新規スレッド（= Session 行）を作成する
   * @route POST /api/threads
   * @body {projectId, tabId?, title?}
   */
  app.post('/api/threads', async (request: FastifyRequest<{ Body: { projectId?: string; tabId?: string; title?: string } }>, reply: FastifyReply) => {
    const userId = (request as any).user.id;
    const { projectId, tabId, title } = request.body || {};

    if (!projectId) {
      return reply.status(400).send({ error: 'projectId is required' });
    }

    const project = await prisma.project.findUnique({
      where: { id: projectId },
      include: { machine: true },
    });

    const connectedAgents = getConnectedAgents();
    const machineOnline = !!project && connectedAgents.has(project.machineId);

    const guard = evaluateThreadCreate({
      project: project ? { machine: { userId: project.machine.userId } } : null,
      requestUserId: userId,
      machineOnline,
    });
    if (!guard.ok) {
      return reply.status(guard.status).send({ error: guard.error });
    }
    const proj = project as NonNullable<typeof project>;

    let resolvedTitle: string | null = null;
    if (title) {
      const validation = validateThreadTitle(title);
      if (!validation.ok) {
        return reply.status(400).send({ error: validation.reason === 'empty' ? 'title must not be empty' : 'title too long' });
      }
      resolvedTitle = validation.title;
    }

    const sessionId = await createSession(userId, proj.machineId, proj.id, proj.defaultAi, {
      origin: 'interactive',
      title: resolvedTitle,
    });

    // スレッド管理 cycle1: このスレッドの agentScopeId（キルスイッチ OFF・従来スレッドなら undefined）を agent へ送る
    const { agentScopeId } = await resolveScopeOptionsForSession(sessionId);
    await startAgentSession(proj.machineId, sessionId, proj.name, proj.path, proj.defaultAi as AiTool, agentScopeId);
    // S1/C2: このスレッド作成で session:start を発行済みのため Agent 再起動フラグをクリアする。
    // クリアしないと直後の最初の送信で handleAiPrompt() が session:start を再発行し、
    // Agent が返す一時通知（🤖 AI Status …）が同一ターンに 2 通届く（//connect の同種対策と揃える）。
    clearAgentRestarted(proj.machineId);

    // tabId が指定されていれば、そのタブの current スレッドをこの新規スレッドに差し替える
    if (tabId) {
      const chatId = `web:${userId}:${tabId}`;
      const switchResult = await switchChatToThread({ userId, platform: 'web', chatId, sessionId });
      pushSessionInfoToChat(chatId, buildSessionInfoPayload({
        projectId: proj.id,
        sessionId,
        title: switchResult.title,
        agentScopeId: switchResult.agentScopeId,
      }));
    }

    return reply.status(201).send({
      sessionId,
      projectId: proj.id,
      projectName: proj.name,
      title: resolvedTitle,
    });
  });

  /**
   * スレッドの表示名を変更する
   * @route PATCH /api/sessions/:id
   * @body {title}
   */
  app.patch('/api/sessions/:id', async (request: FastifyRequest<{ Params: { id: string }; Body: { title?: string } }>, reply: FastifyReply) => {
    const userId = (request as any).user.id;
    const { id: sessionId } = request.params;
    const { title } = request.body || {};

    const session = await prisma.session.findUnique({ where: { id: sessionId }, select: { userId: true } });
    const guard = evaluateSessionOwnership({
      session: session ? { userId: session.userId } : null,
      requestUserId: userId,
    });
    if (!guard.ok) {
      return reply.status(guard.status).send({ error: guard.error });
    }

    if (title === undefined) {
      return reply.status(400).send({ error: 'title is required' });
    }
    const validation = validateThreadTitle(title);
    if (!validation.ok) {
      return reply.status(400).send({ error: validation.reason === 'empty' ? 'title must not be empty' : 'title too long' });
    }

    await prisma.session.update({ where: { id: sessionId }, data: { title: validation.title } });

    return reply.send({ sessionId, title: validation.title });
  });

  /**
   * 指定タブ(tabId)の current スレッドを切り替える
   * @route POST /api/sessions/:id/switch
   * @body {tabId}
   */
  app.post('/api/sessions/:id/switch', async (request: FastifyRequest<{ Params: { id: string }; Body: { tabId?: string } }>, reply: FastifyReply) => {
    const userId = (request as any).user.id;
    const { id: sessionId } = request.params;
    const { tabId } = request.body || {};

    const session = await prisma.session.findUnique({ where: { id: sessionId }, select: { userId: true } });
    const guard = evaluateThreadSwitch({
      tabId: tabId ?? null,
      session: session ? { userId: session.userId } : null,
      requestUserId: userId,
    });
    if (!guard.ok) {
      return reply.status(guard.status).send({ error: guard.error });
    }

    const chatId = `web:${userId}:${tabId}`;
    const result = await switchChatToThread({ userId, platform: 'web', chatId, sessionId });

    pushSessionInfoToChat(chatId, buildSessionInfoPayload({
      projectId: result.projectId,
      sessionId,
      title: result.title,
      agentScopeId: result.agentScopeId,
    }));
    // ゴースト進捗ボックス根治サイクル（2026-12-03）: このスレッドが実行中でないなら、
    // 切替先タブに `web:turn:ended(not-running)` を送る。切替前に別スレッドの進捗が
    // 残ったままこのタブに来ていても（例: 再接続直後の participant 不整合）、ここで確実に回収する。
    if (!isSessionRunning(sessionId)) {
      sendWebRawMessage(chatId, { type: 'web:turn:ended', payload: { sessionId, projectId: result.projectId, reason: 'not-running' } });
    }

    return reply.send({
      sessionId,
      projectId: result.projectId,
      projectName: result.projectName,
      machineId: result.machineId,
      machineDisplayName: result.machineDisplayName,
      title: result.title,
    });
  });

  /**
   * スレッドを既読にする（会話既読状態のサーバー管理化。Flutter/WebUI 端末間で未読状態を同期するため、
   * 従来の localStorage（`devrelay-conversation-seen`）管理から移行）。
   * @route POST /api/sessions/:id/seen
   * body 不要。
   *
   * クライアントから既読時刻の値を受け取らず、サーバー側で「このスレッドの現在の lastAiAt
   * （= role='ai' の最新 Message.createdAt）」を読み取って `Session.lastSeenAiAt` に書く。
   * - クライアントから値を受け取る形にすると、古い値を送られて既読が巻き戻る事故が起こりうる
   * - SELECT と UPDATE を分けず 1 クエリ（相関サブクエリ）にまとめることで、
   *   「既読 API を叩いている最中に新しい AI 応答が届く」レースでも常に最新値を拾う
   *   （= チャットを開いている間に届いた応答が自動的に既読になる、という望ましい挙動になる）
   * - 他人のセッション／存在しない ID は 404（`POST /api/sessions/:id/switch` と同じ規約）
   * - 対象スレッドにまだ AI 応答が無い（`lastAiAt` が null）場合は `lastSeenAiAt` も null のまま
   *   書き込まれる（= 実質 no-op）。`resolveConversationStatus`（WebUI 側）は `lastAiAt === null`
   *   を無条件で 'seen' 扱いにするため、null のままでも判定上の不整合は生じない。
   */
  app.post('/api/sessions/:id/seen', async (request: FastifyRequest<{ Params: { id: string } }>, reply: FastifyReply) => {
    const userId = (request as any).user.id;
    const { id: sessionId } = request.params;

    const session = await prisma.session.findUnique({ where: { id: sessionId }, select: { userId: true } });
    const guard = evaluateSessionOwnership({
      session: session ? { userId: session.userId } : null,
      requestUserId: userId,
    });
    if (!guard.ok) {
      return reply.status(guard.status).send({ error: guard.error });
    }

    const rows = await prisma.$queryRaw<{ lastSeenAiAt: Date | null }[]>`
      UPDATE "Session" s
      SET "lastSeenAiAt" = (
        SELECT MAX("createdAt") FROM "Message" WHERE "sessionId" = s.id AND role = 'ai'
      )
      WHERE s.id = ${sessionId}
      RETURNING "lastSeenAiAt"
    `;

    const seenAt = rows[0]?.lastSeenAiAt ?? null;
    return reply.send({ seenAt: seenAt ? seenAt.toISOString() : null });
  });

  // ========================================
  // Claude セッション推定 API
  // ========================================

  /**
   * Claude のセッション開始を推定する
   * メッセージ間隔が5時間以上空いた箇所をセッション境界とみなす
   * セッション開始以降のトークン使用量も集計して返す
   * @route GET /api/sessions/:id/claude-session
   */
  app.get('/api/sessions/:id/claude-session', async (request: FastifyRequest<{ Params: { id: string } }>, reply: FastifyReply) => {
    const userId = (request as any).user.id;
    const { id: sessionId } = request.params;

    // セッション認可チェック
    const session = await prisma.session.findUnique({
      where: { id: sessionId },
      select: { userId: true },
    });
    if (!session || session.userId !== userId) {
      return reply.status(404).send({ error: 'Session not found' });
    }

    // 24 時間分のメッセージを昇順で取得（セッション境界検出のため広めに取得）
    // ユーザー単位で検索（Claude セッションは全マシン・全プロジェクト共通）
    const oneDayAgo = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const messages = await prisma.message.findMany({
      where: {
        session: {
          userId,
        },
        createdAt: { gte: oneDayAgo },
      },
      orderBy: { createdAt: 'asc' },
      select: {
        createdAt: true,
        usageData: true,
        role: true,
      },
    });

    const emptyResponse = {
      sessionStart: null,
      messageCount: 0,
      totalInputTokens: 0,
      totalOutputTokens: 0,
      totalCacheReadTokens: 0,
      totalCacheCreationTokens: 0,
      elapsedMinutes: 0,
      remainingMinutes: 300,
    };

    if (messages.length === 0) {
      return reply.send(emptyResponse);
    }

    // 5 時間以上のギャップを検出してセッション境界を特定
    // 最後の 5h ギャップ以降のメッセージが現在のセッション
    const FIVE_HOURS = 5 * 60 * 60 * 1000;
    let sessionStartIdx = 0;
    let hasSessionBoundary = false;
    for (let i = 1; i < messages.length; i++) {
      const prev = new Date(messages[i - 1].createdAt).getTime();
      const curr = new Date(messages[i].createdAt).getTime();
      if (curr - prev >= FIVE_HOURS) {
        sessionStartIdx = i;
        hasSessionBoundary = true;
      }
    }

    const sessionMessages = messages.slice(sessionStartIdx);

    // セッション開始時刻（5h ギャップで分割できた場合のみ）
    const sessionStart = hasSessionBoundary
      ? new Date(sessionMessages[0].createdAt)
      : null;

    // トークン集計
    let totalInputTokens = 0;
    let totalOutputTokens = 0;
    let totalCacheReadTokens = 0;
    let totalCacheCreationTokens = 0;
    for (const msg of sessionMessages) {
      if (msg.role === 'ai' && msg.usageData) {
        const data = msg.usageData as any;
        totalInputTokens += data.usage?.input_tokens ?? 0;
        totalOutputTokens += data.usage?.output_tokens ?? 0;
        totalCacheReadTokens += data.usage?.cache_read_input_tokens ?? 0;
        totalCacheCreationTokens += data.usage?.cache_creation_input_tokens ?? 0;
      }
    }

    const now = Date.now();
    const elapsedMinutes = sessionStart
      ? Math.floor((now - sessionStart.getTime()) / (60 * 1000))
      : 0;
    const remainingMinutes = sessionStart
      ? Math.max(0, 300 - elapsedMinutes)
      : 0;

    return reply.send({
      sessionStart: sessionStart?.toISOString() ?? null,
      messageCount: sessionMessages.length,
      totalInputTokens,
      totalOutputTokens,
      totalCacheReadTokens,
      totalCacheCreationTokens,
      elapsedMinutes,
      remainingMinutes,
    });
  });

  // ========================================
  // ファイル配信 API
  // ========================================

  /**
   * MessageFile の内容をバイナリで返す
   * 画像は img タグで直接表示可能、その他はダウンロード
   */
  app.get('/api/files/:id', async (request, reply) => {
    // @ts-ignore
    const userId = request.user?.id || (request as any).userId;
    const { id } = request.params as { id: string };

    const file = await prisma.messageFile.findUnique({
      where: { id },
      include: {
        message: {
          select: { session: { select: { userId: true } } },
        },
      },
    });

    if (!file || file.message.session.userId !== userId) {
      return reply.status(404).send({ error: 'File not found' });
    }

    return reply
      .header('Content-Type', file.mimeType)
      .header('Content-Disposition', contentDisposition('inline', file.filename))
      .header('Cache-Control', 'private, max-age=86400')
      .send(file.content);
  });

  // ========================================
  // 会話一覧 API（Conversations ページ用）
  // ========================================

  /**
   * 全セッション横断で会話ペア（user→ai）をフラットに一覧取得する
   * AI メッセージの usageData が存在するもののみ対象（#80 以降のデータ）
   * N+1 回避: AI メッセージ取得 → sessionId でバッチ → user メッセージをメモリ内マッチング
   * @route GET /api/conversations?offset=0&limit=50
   */
  app.get('/api/conversations', async (request: FastifyRequest<{ Querystring: { offset?: string; limit?: string; userId?: string } }>, reply: FastifyReply) => {
    const userId = (request as any).user.id;
    const offset = Math.max(0, parseInt(request.query.offset || '0', 10) || 0);
    const limit = Math.min(100, Math.max(1, parseInt(request.query.limit || '50', 10) || 50));

    // 統制 v2/v3（#268/#270）: ?userId=<対象> 指定時は、他ユーザーの会話履歴を閲覧する権限を検証する。
    // 許可されるのは 本人 / 同組織の admin / その member を担当する manager のみ（org-control の共通ヘルパー）。
    let targetUserId = userId;
    const requestedUserId = request.query.userId;
    if (requestedUserId && requestedUserId !== userId) {
      const allowed = await canViewMemberHistory(userId, requestedUserId);
      if (!allowed) {
        return reply.status(403).send({ error: 'このユーザーの会話履歴を閲覧する権限がありません' });
      }
      targetUserId = requestedUserId;
      // 監査ログ記録（統制 v3 #270、fire-and-forget）
      recordSupervisionAudit(userId, requestedUserId, 'view_messages', JSON.stringify({ via: 'conversations' }));
    }

    // タスク（定期実行）の会話は持ち主だけが読める（管理者・担当者の閲覧からは除く）
    const sessionScope = targetUserId === userId ? { userId: targetUserId } : { userId: targetUserId, ...excludeTaskSessions() };

    // Step 1: AI メッセージを日時降順で取得（usageData の有無を問わない）
    const aiMessages = await prisma.message.findMany({
      where: {
        role: 'ai',
        session: sessionScope,
      },
      orderBy: { createdAt: 'desc' },
      skip: offset,
      take: limit,
      select: {
        id: true,
        sessionId: true,
        content: true,
        usageData: true,
        createdAt: true,
        session: {
          select: {
            project: { select: { name: true } },
            machine: { select: { name: true, displayName: true } },
          },
        },
        files: {
          select: { id: true, filename: true, mimeType: true, size: true, direction: true },
        },
      },
    });

    // Step 2: 関連する sessionId の user メッセージをバッチ取得（N+1 回避、入力ファイルメタデータ含む）
    const sessionIds = [...new Set(aiMessages.map(m => m.sessionId))];
    const userMessages = sessionIds.length > 0
      ? await prisma.message.findMany({
          where: {
            sessionId: { in: sessionIds },
            role: 'user',
          },
          orderBy: { createdAt: 'asc' },
          select: {
            sessionId: true,
            content: true,
            createdAt: true,
            sourceProjectName: true,
            files: {
              select: { id: true, filename: true, mimeType: true, size: true, direction: true },
            },
          },
        })
      : [];

    // sessionId → user メッセージ配列のマップを構築
    const userMsgMap = new Map<string, typeof userMessages>();
    for (const msg of userMessages) {
      const arr = userMsgMap.get(msg.sessionId) || [];
      arr.push(msg);
      userMsgMap.set(msg.sessionId, arr);
    }

    // Step 2.5: 2026-11-26: `modelUsage[model].costUSD` はセッション累計のため、1 ターン分の実費は
    // 「このターン − 同一セッション内で直前の AI ターン」の差分で求める（`resolveMessageCost()` 参照）。
    // ページング（offset/limit）の境界外にある直前ターンも必要なため、対象セッションの AI メッセージを
    // 軽量フィールド（usageData のみ）で日付境界なしに全件取得し、各メッセージ ID → 直前ターンの
    // usageData のマップを作る
    const allSessionAiMsgs = sessionIds.length > 0
      ? await prisma.message.findMany({
          where: { sessionId: { in: sessionIds }, role: 'ai' },
          orderBy: { createdAt: 'asc' },
          select: { id: true, sessionId: true, usageData: true },
        })
      : [];
    const previousUsageByMsgId = new Map<string, any>();
    {
      const lastUsageBySession = new Map<string, any>();
      for (const m of allSessionAiMsgs) {
        previousUsageByMsgId.set(m.id, lastUsageBySession.get(m.sessionId) ?? null);
        if (m.usageData) lastUsageBySession.set(m.sessionId, m.usageData);
      }
    }

    // Step 3: AI メッセージごとに直前の user メッセージをマッチング
    // usageData がない場合（旧 Agent）は各フィールドを null/0 にフォールバック
    const conversations = aiMessages.map(aiMsg => {
      const data = (aiMsg.usageData as any) || {};
      const inputTokens = data.usage?.input_tokens ?? 0;
      const outputTokens = data.usage?.output_tokens ?? 0;
      const cacheReadTokens = data.usage?.cache_read_input_tokens ?? 0;
      const cacheCreationTokens = data.usage?.cache_creation_input_tokens ?? 0;
      const durationMs = data.durationMs ?? 0;
      // 使用モデル誤判定根治サイクル（2026-12-03）: 旧 Agent の「先頭キー」方式で誤判定された
      // 既存 DB 行を読み出し時に補正する（DB の usageData 自体は書き換えない）。
      const model = resolveDisplayModel(data, previousUsageByMsgId.get(aiMsg.id));
      // 料金可視化サイクル: Claude は SDK 実額（costUSD）、Devin は usageData.tool==='devin' かつ
      // 単価判明時のみ推定値（トークン×公開単価）。それ以外（単価不明・旧データ）は null のまま
      // 返す（$0.00 と誤解させないため。フロント側で「-」表示にする）。
      // 2026-11-26: `modelUsage[model].costUSD` は実 DB 追跡でセッション累計と確認済みのため、
      // 「このターン − 同一セッション内で直前の AI ターン」の差分で実費を求める（上記 Step 2.5 参照）。
      const cost = resolveMessageCost(aiMsg.usageData as any, previousUsageByMsgId.get(aiMsg.id));

      // 同一セッション内で AI メッセージの直前にある user メッセージを探す
      const sessionUserMsgs = userMsgMap.get(aiMsg.sessionId) || [];
      let userContent = '';
      let inputFiles: { id: string; filename: string; mimeType: string; size: number; direction: string }[] = [];
      let sourceProjectName: string | null = null;
      for (let i = sessionUserMsgs.length - 1; i >= 0; i--) {
        if (sessionUserMsgs[i].createdAt <= aiMsg.createdAt) {
          userContent = sessionUserMsgs[i].content;
          inputFiles = sessionUserMsgs[i].files || [];
          sourceProjectName = sessionUserMsgs[i].sourceProjectName ?? null;
          break;
        }
      }

      const machineName = aiMsg.session.machine.displayName ?? aiMsg.session.machine.name;
      const isCrossQuery = aiMsg.sessionId.startsWith('crossquery_') || aiMsg.sessionId.startsWith('teamexec_');

      return {
        messageId: aiMsg.id,
        sessionId: aiMsg.sessionId,
        projectName: aiMsg.session.project.name,
        machineName,
        userMessage: userContent,
        aiMessage: aiMsg.content,
        model,
        durationMs,
        inputTokens,
        outputTokens,
        cacheReadTokens,
        cacheCreationTokens,
        costUsd: cost.usd,
        costSource: cost.source,
        createdAt: aiMsg.createdAt.toISOString(),
        inputFiles,
        outputFiles: aiMsg.files || [],
        isCrossQuery,
        sourceProjectName: isCrossQuery ? sourceProjectName : undefined,
      };
    });

    // Step 4: 総件数を取得（ページネーション用）
    const total = await prisma.message.count({
      where: {
        role: 'ai',
        session: sessionScope,
      },
    });

    return reply.send({ conversations, total, offset, limit });
  });

  // ========================================
  // 開発レポート API（Dev Reports ページ用）
  // ========================================

  /**
   * プロジェクト別の未処理会話数を取得
   * @route GET /api/dev-reports/projects
   */
  app.get('/api/dev-reports/projects', async (request, reply) => {
    const userId = (request as any).user.id;
    const counts = await getUnprocessedCounts(userId);
    return reply.send({ projects: counts });
  });

  /**
   * レポート一覧を取得
   * @route GET /api/dev-reports
   */
  app.get('/api/dev-reports', async (request, reply) => {
    const userId = (request as any).user.id;

    const reports = await prisma.devReport.findMany({
      where: { userId },
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        projectName: true,
        title: true,
        status: true,
        error: true,
        createdAt: true,
        _count: { select: { entries: true } },
      },
    });

    const result = reports.map((r) => ({
      id: r.id,
      projectName: r.projectName,
      title: r.title,
      status: r.status,
      error: r.error,
      createdAt: r.createdAt.toISOString(),
      entryCount: r._count.entries,
    }));

    return reply.send({ reports: result });
  });

  /**
   * レポート詳細を取得
   * @route GET /api/dev-reports/:id
   */
  app.get('/api/dev-reports/:id', async (request, reply) => {
    const userId = (request as any).user.id;
    const { id } = request.params as { id: string };

    const report = await prisma.devReport.findUnique({
      where: { id },
      include: { _count: { select: { entries: true } } },
    });

    if (!report || report.userId !== userId) {
      return reply.status(404).send({ error: 'Report not found' });
    }

    return reply.send({
      id: report.id,
      projectName: report.projectName,
      title: report.title,
      content: report.content,
      status: report.status,
      error: report.error,
      createdAt: report.createdAt.toISOString(),
      entryCount: report._count.entries,
    });
  });

  /**
   * レポート生成を開始（バックグラウンド処理）
   * @route POST /api/dev-reports
   */
  app.post('/api/dev-reports', async (request, reply) => {
    const userId = (request as any).user.id;
    const { projectName } = request.body as { projectName?: string };

    if (!projectName) {
      return reply.status(400).send({ error: 'projectName is required' });
    }

    // レポートレコードを作成（status: generating）
    const report = await prisma.devReport.create({
      data: {
        userId,
        projectName,
        title: `${projectName} - Generating...`,
        content: {},
        status: 'generating',
      },
    });

    // バックグラウンドで AI 生成を開始
    setImmediate(() => {
      generateReport(report.id, userId, projectName).catch((err) => {
        console.error(`❌ DevReport background error:`, err);
      });
    });

    return reply.status(201).send({
      id: report.id,
      status: 'generating',
    });
  });

  /**
   * レポートを ZIP でダウンロード（オンデマンド生成）
   * @route GET /api/dev-reports/:id/download
   */
  app.get('/api/dev-reports/:id/download', async (request, reply) => {
    const userId = (request as any).user.id;
    const { id } = request.params as { id: string };

    const report = await prisma.devReport.findUnique({ where: { id } });
    if (!report || report.userId !== userId) {
      return reply.status(404).send({ error: 'Report not found' });
    }
    if (report.status !== 'completed') {
      return reply.status(400).send({ error: 'Report is not completed yet' });
    }

    const content = report.content as unknown as ReportContent;

    // レポートに含まれる全画像ファイルの ID を収集
    const allImageFileIds = content.sections.flatMap((s) =>
      s.imageRefs.map((img) => img.fileId),
    );

    // 画像ファイルの content (bytea) を取得
    const imageFiles = allImageFileIds.length > 0
      ? await prisma.messageFile.findMany({
          where: { id: { in: allImageFileIds } },
          select: { id: true, filename: true, mimeType: true, content: true },
        })
      : [];
    const imageMap = new Map(imageFiles.map((f) => [f.id, f]));

    // HTML レポートを生成
    const html = generateReportHtml(content);

    // ZIP ストリームを作成
    const dateStr = report.createdAt.toISOString().split('T')[0];
    const safeName = content.projectName.replace(/[^a-zA-Z0-9_-]/g, '_');
    const zipFilename = `devreport-${safeName}-${dateStr}.zip`;
    const folderName = `devreport-${safeName}-${dateStr}`;

    reply.raw.setHeader('Content-Type', 'application/zip');
    reply.raw.setHeader('Content-Disposition', `attachment; filename="${zipFilename}"`);

    const archive = archiver('zip', { zlib: { level: 6 } });
    archive.pipe(reply.raw);

    // HTML レポート
    archive.append(html, { name: `${folderName}/report.html` });

    // JSON データ
    archive.append(JSON.stringify(content, null, 2), { name: `${folderName}/report.json` });

    // 画像ファイル
    // 2026-11-22: file.filename は `/` 区切りの相対パスを持ちうるため basename 化する
    // （ZIP エントリ名としてそのまま連結すると `..` 等でフォルダ外への脱出が成立しうる。
    // HTML 側（dev-report-generator.ts）も同じ outputFileBaseName() で揃えており、
    // images/ 配下のファイル名は一致する）
    for (const section of content.sections) {
      for (const imgRef of section.imageRefs) {
        const file = imageMap.get(imgRef.fileId);
        if (file) {
          archive.append(Buffer.from(file.content), {
            name: `${folderName}/images/${outputFileBaseName(file.filename)}`,
          });
        }
      }
    }

    await archive.finalize();
    return reply;
  });

  /**
   * レポートを削除
   * @route DELETE /api/dev-reports/:id
   */
  app.delete('/api/dev-reports/:id', async (request, reply) => {
    const userId = (request as any).user.id;
    const { id } = request.params as { id: string };

    const report = await prisma.devReport.findUnique({ where: { id } });
    if (!report || report.userId !== userId) {
      return reply.status(404).send({ error: 'Report not found' });
    }

    // DevReportEntry は onDelete: Cascade で自動削除
    await prisma.devReport.delete({ where: { id } });

    return reply.send({ success: true });
  });

  // ─── プッシュ通知 API ───

  /** VAPID 公開鍵を返す（クライアントが購読登録に使用） */
  app.get('/api/push/vapid-key', { preHandler: [authenticate] }, async (_request, reply) => {
    const key = getVapidPublicKey();
    if (!key) {
      return reply.status(503).send({ error: 'Push notifications not configured' });
    }
    return reply.send({ publicKey: key });
  });

  /** プッシュ通知購読を登録 */
  app.post('/api/push/subscribe', { preHandler: [authenticate] }, async (request, reply) => {
    const userId = (request as any).user.id as string;
    const { subscription, browser } = request.body as {
      subscription: { endpoint: string; keys: { p256dh: string; auth: string } };
      browser?: string;
    };

    if (!subscription?.endpoint || !subscription?.keys?.p256dh || !subscription?.keys?.auth) {
      return reply.status(400).send({ error: 'Invalid subscription' });
    }

    await savePushSubscription(userId, subscription, browser);
    return reply.send({ success: true });
  });

  /** プッシュ通知購読を解除 */
  app.post('/api/push/unsubscribe', { preHandler: [authenticate] }, async (request, reply) => {
    const userId = (request as any).user.id as string;
    const { endpoint } = request.body as { endpoint: string };

    if (!endpoint) {
      return reply.status(400).send({ error: 'Endpoint required' });
    }

    await removePushSubscription(userId, endpoint);
    return reply.send({ success: true });
  });

  /** FCM トークンを登録（モバイルアプリ用） */
  app.post('/api/push/fcm/subscribe', { preHandler: [authenticate] }, async (request, reply) => {
    const userId = (request as any).user.id as string;
    const { fcmToken, platform } = request.body as { fcmToken: string; platform: 'ios' | 'android' };

    if (!fcmToken || !platform) {
      return reply.status(400).send({ error: 'fcmToken and platform required' });
    }

    await saveFcmToken(userId, fcmToken, platform);
    return reply.send({ success: true });
  });

  /** FCM トークンを削除（モバイルアプリ用） */
  app.post('/api/push/fcm/unsubscribe', { preHandler: [authenticate] }, async (request, reply) => {
    const userId = (request as any).user.id as string;
    const { fcmToken } = request.body as { fcmToken: string };

    if (!fcmToken) {
      return reply.status(400).send({ error: 'fcmToken required' });
    }

    await removeFcmToken(userId, fcmToken);
    return reply.send({ success: true });
  });

  // ─── プッシュ通知診断 API（2026-10-23: 無音故障の再発防止）───
  // 2026-10-22 の事故（アプリ再インストール後、サーバーには配信先の無い古いトークンだけが
  // 残り、エラーも出ないまま通知が無音で届かなくなった）を受けて追加。
  // 登録済み端末の状態を見える化し、テスト送信で実際に届くかをその場で確認できるようにする。

  /** テスト送信 API のレートリミット（同一ユーザー 10 秒 1 回） */
  const FCM_TEST_RATE_LIMIT_MS = 10_000;

  /** 登録済み端末一覧 + 健全性サマリ + プロセス寿命メトリクスを返す（トークンは先頭 12 文字のみ） */
  app.get('/api/push/fcm/devices', { preHandler: [authenticate] }, async (request, reply) => {
    const userId = (request as any).user.id as string;
    const nowIso = new Date().toISOString();
    const tokens = await getFcmTokens(userId);
    const health = summarizePushHealth(tokens, nowIso, DEFAULT_PUSH_HEALTH_STALE_DAYS);
    const metrics = getFcmMetrics(userId);

    // 2026-11-02 の無音故障対策: トークン削除・配信先0件スキップは createNotification で
    // DB（Notification, type='error', projectId=null）に永続化している。サーバー再起動後も
    // 「直近で何が起きたか」を設定画面に出せるよう、直近1件をここで取得して返す。
    const lastPushError = await prisma.notification.findFirst({
      where: { userId, type: 'error', projectId: null },
      orderBy: { createdAt: 'desc' },
      select: { title: true, body: true, createdAt: true },
    });

    return reply.send({
      enabled: isFcmEnabled(),
      health,
      devices: tokens.map((t) => ({
        tokenPrefix: maskFcmToken(t.token),
        platform: t.platform,
        registeredAt: t.registeredAt,
        lastRegisteredAt: t.lastRegisteredAt ?? t.registeredAt,
        lastSuccessAt: t.lastSuccessAt ?? null,
        lastFailureAt: t.lastFailureAt ?? null,
        lastErrorCode: t.lastErrorCode ?? null,
        consecutiveFailures: t.consecutiveFailures ?? 0,
        deviceLabel: t.deviceLabel ?? null,
      })),
      metrics: {
        attempts: metrics.attempts,
        sendOk: metrics.sendOk,
        sendFail: metrics.sendFail,
        dropNoToken: metrics.dropNoToken,
        lastErrorCode: metrics.lastErrorCode,
        // サーバー再起動でリセットされる値であることをクライアント側が示せるように起動時刻を返す
        since: FCM_METRICS_SINCE,
      },
      lastError: lastPushError
        ? {
            title: lastPushError.title,
            body: lastPushError.body,
            createdAt: lastPushError.createdAt.toISOString(),
          }
        : null,
    });
  });

  /**
   * 自分の全端末にテスト通知を送り、端末ごとの成否をそのままレスポンスで返す。
   * removalPolicy: 'never' を必ず指定する（診断ボタンがトークン削除装置になる事故を防ぐ）。
   * DEVRELAY_FCM_TEST_API=0 で無効化（既定 ON）。
   */
  app.post('/api/push/fcm/test', { preHandler: [authenticate] }, async (request, reply) => {
    const userId = (request as any).user.id as string;
    const policy = resolveFcmPolicy(process.env);
    if (!policy.testApiEnabled) {
      return reply.status(404).send({ error: 'Push test API is disabled (DEVRELAY_FCM_TEST_API=0)' });
    }

    const nowIso = new Date().toISOString();
    const metrics = getFcmMetrics(userId);
    if (metrics.lastTestAt) {
      const sinceMs = new Date(nowIso).getTime() - new Date(metrics.lastTestAt).getTime();
      if (sinceMs < FCM_TEST_RATE_LIMIT_MS) {
        return reply.status(429).send({ error: 'Too many test requests, please wait a few seconds' });
      }
    }
    recordFcmTestCall(userId, nowIso);

    const result = await sendFcmNotification(
      userId,
      '🔔 DevRelay テスト通知',
      `${nowIso} に送信しました`,
      { type: 'test' },
      { reason: 'test', removalPolicy: 'never' }
    );

    if (!result) {
      return reply.send({ total: 0, success: 0, failed: 0, results: [], hint: 'FCM が未設定または初期化に失敗しています' });
    }
    if (result.summary.total === 0) {
      return reply.send({
        total: 0,
        success: 0,
        failed: 0,
        results: [],
        hint: '端末が未登録です。アプリを起動して通知許可を確認してください',
      });
    }

    return reply.send({
      total: result.summary.total,
      success: result.summary.success,
      failed: result.summary.failed,
      results: result.outcomes.map((o) => ({ tokenPrefix: o.tokenPrefix, ok: o.ok, errorCode: o.code ?? null })),
    });
  });

  /**
   * 自分の現トークンがサーバーに登録済みかを確認する（Phase E: Flutter が起動時の
   * 自己診断に使う想定の部品。アプリ側対応前でも先に受け口だけ用意しておく）。
   */
  app.post('/api/push/fcm/verify', { preHandler: [authenticate] }, async (request, reply) => {
    const userId = (request as any).user.id as string;
    const { fcmToken } = request.body as { fcmToken?: string };
    if (!fcmToken) {
      return reply.status(400).send({ error: 'fcmToken required' });
    }
    const tokens = await getFcmTokens(userId);
    return reply.send({ registered: tokens.some((t) => t.token === fcmToken) });
  });

  /** 死んだ端末を WebUI から手動削除する（トークン先頭の前方一致。1件に確定しなければ 409） */
  app.delete('/api/push/fcm/devices/:tokenPrefix', { preHandler: [authenticate] }, async (request, reply) => {
    const userId = (request as any).user.id as string;
    const { tokenPrefix } = request.params as { tokenPrefix: string };
    if (!tokenPrefix) {
      return reply.status(400).send({ error: 'tokenPrefix required' });
    }

    const outcome = await withFcmTokens<'removed' | 'notFound' | 'ambiguous'>(userId, (list) => {
      const matches = list.filter((t) => t.token.startsWith(tokenPrefix));
      if (matches.length === 0) return { result: 'notFound' };
      if (matches.length > 1) return { result: 'ambiguous' };
      const next = list.filter((t) => t.token !== matches[0].token);
      return { next, result: 'removed' };
    });

    if (outcome === 'notFound') return reply.status(404).send({ error: 'Device not found' });
    if (outcome === 'ambiguous') return reply.status(409).send({ error: 'tokenPrefix matches multiple devices' });
    return reply.send({ success: true });
  });

  // ─── 通知 API（モバイルアプリの通知一覧・バッジ管理）───

  /** 通知一覧取得（カーソルベースページネーション、新しい順） */
  app.get('/api/notifications', { preHandler: [authenticate] }, async (request, reply) => {
    const userId = (request as any).user.id as string;
    const { limit, before } = request.query as { limit?: string; before?: string };
    const result = await getNotifications(userId, limit ? parseInt(limit) : 50, before);
    return reply.send(result);
  });

  /** 全未読通知を既読にする（空ボディ許容: Flutter が Content-Type: application/json でボディなしで送信するため） */
  app.post('/api/notifications/read-all', {
    preHandler: [authenticate],
    // 空ボディ時に Fastify の JSON パーサーが 400 を返すのを防止
    onRequest: async (request) => {
      const contentLength = request.headers['content-length'];
      if (!contentLength || contentLength === '0') {
        // Content-Type を除去して JSON パーサーをスキップ
        delete (request.headers as any)['content-type'];
      }
    },
  }, async (request, reply) => {
    const userId = (request as any).user.id as string;
    const readCount = await markAllAsRead(userId);
    return reply.send({ readCount });
  });

  /** 未読通知数を取得 */
  app.get('/api/notifications/unread-count', { preHandler: [authenticate] }, async (request, reply) => {
    const userId = (request as any).user.id as string;
    const count = await getUnreadCount(userId);
    return reply.send({ count });
  });

  // ========================================
  // チーム（クロスプロジェクトクエリ）
  // ========================================

  /** チーム一覧: ユーザーの全チームとメンバーを返す */
  app.get('/api/teams', async (request, reply) => {
    const userId = (request as any).user.id as string;

    const teams = await prisma.team.findMany({
      where: { userId },
      include: {
        members: {
          include: {
            project: {
              include: { machine: { select: { id: true, name: true, displayName: true, status: true, userId: true } } },
            },
            // クロスユーザー Team（Phase 1）: 同一ユーザー内の行には存在しない（undefined/null）ため
            // キルスイッチ OFF の環境・既存データでは以下の include は常に空振りし、
            // レスポンスの追加フィールドも一切付与されない（構造的に旧レスポンスと同一）。
            crossTeamGrant: true,
          },
          orderBy: { createdAt: 'asc' },
        },
      },
      orderBy: { createdAt: 'asc' },
    });

    // クロスユーザー行の所有者名解決（表示用。該当行が無ければ空クエリで即終了）
    const crossOwnerIds = [...new Set(
      teams.flatMap(t => t.members).filter(m => m.project.machine.userId !== userId).map(m => m.project.machine.userId)
    )];
    const crossOwners = crossOwnerIds.length > 0
      ? await prisma.user.findMany({ where: { id: { in: crossOwnerIds } }, select: { id: true, name: true, email: true } })
      : [];
    const crossOwnerName = (ownerId: string) => {
      const u = crossOwners.find(x => x.id === ownerId);
      return u?.name ?? maskEmailForDisplay(u?.email ?? null) ?? ownerId;
    };

    // 公開型 Team（Phase B）: キルスイッチ OFF 時はこのクエリ自体を実行しない
    // （既定状態での負荷ゼロを維持。publishFeatureEnabled() は DEVRELAY_CROSS_TEAM と
    // DEVRELAY_CROSS_TEAM_PUBLISH の AND）。ON のときだけ visibility/subscriberCount を
    // レスポンスに足す（OFF 時はキーごと省略し旧レスポンスと構造的に同一を保つ）。
    const publishEnabled = await publishFeatureEnabled(userId);
    const subscriberCountByTeamId = new Map<string, number>();
    if (publishEnabled && teams.length > 0) {
      const counts = await prisma.teamSubscription.groupBy({
        by: ['teamId'],
        where: { teamId: { in: teams.map(t => t.id) }, revokedAt: null },
        _count: true,
      });
      for (const c of counts) subscriberCountByTeamId.set(c.teamId, c._count);
    }

    return reply.send({
      teams: teams.map(t => ({
        id: t.id,
        name: t.name,
        createdAt: t.createdAt,
        ...(publishEnabled ? {
          visibility: t.visibility,
          subscriberCount: subscriberCountByTeamId.get(t.id) ?? 0,
        } : {}),
        members: t.members.map(m => {
          const isCrossUser = m.project.machine.userId !== userId;
          return {
            id: m.id,
            projectId: m.project.id,
            projectName: m.project.displayName ?? m.project.name,
            projectOriginalName: m.project.name,
            description: m.project.description ?? undefined,
            machineName: m.project.machine.displayName ?? m.project.machine.name,
            machineId: m.project.machine.id,
            machineStatus: m.project.machine.status,
            isReviewer: m.isReviewer,
            // 以下はクロスユーザー行のみ付与する（同一ユーザー行では一切キーを付けない）
            ...(isCrossUser ? {
              crossUser: true,
              ownerUserId: m.project.machine.userId,
              ownerName: crossOwnerName(m.project.machine.userId),
              askAllowed: m.crossTeamGrant?.askAllowed ?? false,
              execAllowed: m.crossTeamGrant?.execAllowed ?? false,
            } : {}),
          };
        }),
      })),
    });
  });

  /**
   * POST /api/projects/:projectId/ask-description
   * エージェントにプロジェクト概要を聞き、回答を Project.description に保存して返す
   */
  app.post('/api/projects/:projectId/ask-description', { preHandler: [authenticate] }, async (request, reply) => {
    const userId = (request as any).user.id as string;
    const { projectId } = request.params as { projectId: string };

    const project = await prisma.project.findUnique({
      where: { id: projectId },
      include: { machine: { select: { id: true, userId: true, status: true, deletedAt: true } } },
    });

    if (!project || project.machine.userId !== userId || project.machine.deletedAt) {
      return reply.status(404).send({ error: 'Project not found' });
    }

    if (project.machine.status !== 'online' || !isAgentConnected(project.machine.id)) {
      return reply.status(503).send({ error: `Agent for ${project.name} is offline` });
    }

    // クロスプロジェクトクエリでプロジェクト概要を取得
    const tempSessionId = `askdesc_${randomBytes(16).toString('hex')}`;
    await prisma.session.create({
      data: {
        id: tempSessionId,
        userId,
        machineId: project.machine.id,
        projectId,
        aiTool: project.defaultAi,
        status: 'active',
        lastActiveAt: new Date(),
      },
    });

    try {
      const result = await executeCrossProjectQuery(
        project.machine.id,
        tempSessionId,
        project.name,
        project.path,
        project.defaultAi as AiTool,
        'プロジェクトの概要を1〜2文で簡潔に教えてください。技術スタックと主な目的を含めてください。日本語で回答してください。',
        userId,
        60000, // 60秒タイムアウト
      );

      // 回答を Project.description に保存
      const description = result.output.trim().substring(0, 500);
      await prisma.project.update({
        where: { id: projectId },
        data: { description },
      });

      await prisma.session.update({
        where: { id: tempSessionId },
        data: { status: 'ended', endedAt: new Date() },
      }).catch(() => {});

      return reply.send({ description });
    } catch (error: any) {
      await prisma.session.update({
        where: { id: tempSessionId },
        data: { status: 'ended', endedAt: new Date() },
      }).catch(() => {});

      return reply.status(504).send({ error: `Failed to get description: ${error.message}` });
    }
  });

  /** チーム新規作成 */
  app.post('/api/teams', async (request, reply) => {
    const userId = (request as any).user.id as string;
    const { name } = request.body as { name?: string };

    if (!name || !name.trim()) {
      return reply.status(400).send({ error: 'Team name is required' });
    }

    const team = await prisma.team.create({
      data: { userId, name: name.trim() },
    });

    return reply.send({ id: team.id, name: team.name });
  });

  /** チーム削除 */
  app.delete('/api/teams/:teamId', async (request, reply) => {
    const userId = (request as any).user.id as string;
    const { teamId } = request.params as { teamId: string };

    const team = await prisma.team.findUnique({ where: { id: teamId } });
    if (!team || team.userId !== userId) {
      return reply.status(404).send({ error: 'Team not found' });
    }

    await prisma.team.delete({ where: { id: teamId } });
    return reply.send({ success: true });
  });

  /** チームにメンバー追加 */
  app.post('/api/teams/:teamId/members', async (request, reply) => {
    const userId = (request as any).user.id as string;
    const { teamId } = request.params as { teamId: string };
    const { projectId } = request.body as { projectId?: string };

    if (!projectId) {
      return reply.status(400).send({ error: 'projectId is required' });
    }

    // チーム所有権チェック
    const team = await prisma.team.findUnique({ where: { id: teamId } });
    if (!team || team.userId !== userId) {
      return reply.status(404).send({ error: 'Team not found' });
    }

    // プロジェクト所有権チェック
    const project = await prisma.project.findUnique({
      where: { id: projectId },
      include: { machine: { select: { userId: true } } },
    });
    if (!project || project.machine.userId !== userId) {
      return reply.status(404).send({ error: 'Project not found' });
    }

    const member = await prisma.teamMember.upsert({
      where: { teamId_projectId: { teamId, projectId } },
      create: { teamId, projectId },
      update: {},
    });

    return reply.send({ id: member.id });
  });

  /** Team の一回レビュー担当を設定する。Team ごとに 1 プロジェクトだけ選べる。 */
  app.put('/api/teams/:teamId/reviewer', async (request, reply) => {
    const userId = (request as any).user.id as string;
    const { teamId } = request.params as { teamId: string };
    const { memberId } = request.body as { memberId?: string | null };

    const team = await prisma.team.findUnique({ where: { id: teamId } });
    if (!team || team.userId !== userId) {
      return reply.status(404).send({ error: 'Team not found' });
    }

    if (memberId !== null && memberId !== undefined) {
      // レビューは所有者自身の独立プロジェクトだけに限定する。クロスユーザー共有のプロジェクトへ
      // 会話ログを渡さないため、UI を迂回した呼び出しでもここで止める。
      const member = await prisma.teamMember.findFirst({
        where: { id: memberId, teamId, project: { machine: { userId } } },
        select: { id: true },
      });
      if (!member) return reply.status(400).send({ error: 'Reviewer must be a project owned by this user in this team' });
    }

    await prisma.$transaction([
      prisma.teamMember.updateMany({ where: { teamId }, data: { isReviewer: false } }),
      ...(memberId ? [prisma.teamMember.update({ where: { id: memberId }, data: { isReviewer: true } })] : []),
    ]);
    return reply.send({ success: true, reviewerMemberId: memberId ?? null });
  });

  /** チームからメンバー削除 */
  app.delete('/api/teams/:teamId/members/:memberId', async (request, reply) => {
    const userId = (request as any).user.id as string;
    const { teamId, memberId } = request.params as { teamId: string; memberId: string };

    const team = await prisma.team.findUnique({ where: { id: teamId } });
    if (!team || team.userId !== userId) {
      return reply.status(404).send({ error: 'Team not found' });
    }

    // #Phase0-1: teamId でスコープせず id だけで delete すると、他ユーザーの Team に属する
    // TeamMember 行を memberId 推測で削除できてしまう（2988-2991 は「自分が Team を持っているか」
    // しか確認しておらず、memberId がどの teamId に属するかは見ていなかった）。
    // deleteMany + teamId 一致 で自分の Team 配下のみに限定する。
    await prisma.teamMember.deleteMany({ where: { id: memberId, teamId } });
    return reply.send({ success: true });
  });

  // ========================================
  // クロスユーザー Team（Phase 1: ask のみ）— 招待 API
  // 全ルートがキルスイッチ DEVRELAY_CROSS_TEAM に従う（既定 OFF = 404。
  // OFF のときは何も新設されていないのと構造的に同一にする）
  // ========================================

  /** 同一組織内の招待候補ユーザー一覧（プロジェクト名は一切返さない。情報漏えい対策） */
  app.get('/api/teams/org-candidates', async (request, reply) => {
    const userId = (request as any).user.id as string;
    if (!(await resolveOrgFlag(userId, 'crossTeam', isCrossTeamEnabled(process.env.DEVRELAY_CROSS_TEAM)))) {
      return reply.status(404).send({ error: 'Not found' });
    }

    const membership = await prisma.organizationMember.findUnique({
      where: { userId },
      select: { organizationId: true },
    });
    if (!membership) {
      return reply.send({ candidates: [] });
    }

    const members = await prisma.organizationMember.findMany({
      where: { organizationId: membership.organizationId, userId: { not: userId } },
      include: { user: { select: { id: true, name: true, email: true } } },
      orderBy: { createdAt: 'asc' },
    });

    return reply.send({
      candidates: members.map(m => ({
        userId: m.user.id,
        name: m.user.name ?? maskEmailForDisplay(m.user.email) ?? m.user.id,
        email: maskEmailForDisplay(m.user.email),
      })),
    });
  });

  /** 自分宛・自分発のクロスユーザー Team 招待一覧 */
  app.get('/api/teams/invites', async (request, reply) => {
    const userId = (request as any).user.id as string;
    if (!(await resolveOrgFlag(userId, 'crossTeam', isCrossTeamEnabled(process.env.DEVRELAY_CROSS_TEAM)))) {
      return reply.send({ inbox: [], outbox: [] });
    }

    const [inbox, outbox] = await Promise.all([
      prisma.crossTeamInvite.findMany({
        where: { inviteeUserId: userId },
        include: { team: { select: { name: true } } },
        orderBy: { createdAt: 'desc' },
      }),
      prisma.crossTeamInvite.findMany({
        where: { inviterUserId: userId },
        include: { team: { select: { name: true } } },
        orderBy: { createdAt: 'desc' },
      }),
    ]);

    const otherUserIds = [...new Set([...inbox.map(i => i.inviterUserId), ...outbox.map(i => i.inviteeUserId)])];
    const otherUsers = await prisma.user.findMany({
      where: { id: { in: otherUserIds } },
      select: { id: true, name: true, email: true },
    });
    const nameOf = (id: string) => {
      const u = otherUsers.find(x => x.id === id);
      return u?.name ?? maskEmailForDisplay(u?.email ?? null) ?? id;
    };

    return reply.send({
      inbox: inbox.map(i => ({
        id: i.id, teamId: i.teamId, teamName: i.team.name,
        inviterUserId: i.inviterUserId, inviterName: nameOf(i.inviterUserId), status: i.status,
        askRequested: i.askRequested, createdAt: i.createdAt,
      })),
      outbox: outbox.map(i => ({
        id: i.id, teamId: i.teamId, teamName: i.team.name,
        inviteeUserId: i.inviteeUserId, inviteeName: nameOf(i.inviteeUserId), status: i.status,
        askRequested: i.askRequested, createdAt: i.createdAt,
      })),
    });
  });

  /** チームオーナーが同一組織内の別ユーザーを招待する */
  app.post('/api/teams/:teamId/invites', async (request, reply) => {
    const userId = (request as any).user.id as string;
    const { teamId } = request.params as { teamId: string };
    const { inviteeUserId } = (request.body || {}) as { inviteeUserId?: string };

    if (!(await resolveOrgFlag(userId, 'crossTeam', isCrossTeamEnabled(process.env.DEVRELAY_CROSS_TEAM)))) {
      return reply.status(404).send({ error: 'Not found' });
    }
    if (!inviteeUserId) {
      return reply.status(400).send({ error: 'inviteeUserId is required' });
    }
    if (inviteeUserId === userId) {
      return reply.status(400).send({ error: 'Cannot invite yourself' });
    }

    // チーム所有権チェック（#295 の既存ゲートと同形。他人の Team には招待を作れない）
    const team = await prisma.team.findUnique({ where: { id: teamId } });
    if (!team || team.userId !== userId) {
      return reply.status(404).send({ error: 'Team not found' });
    }

    const [inviterMembership, inviteeMembership] = await Promise.all([
      prisma.organizationMember.findUnique({ where: { userId }, select: { organizationId: true } }),
      prisma.organizationMember.findUnique({ where: { userId: inviteeUserId }, select: { organizationId: true } }),
    ]);
    if (!inviterMembership || !inviteeMembership || inviterMembership.organizationId !== inviteeMembership.organizationId) {
      return reply.status(400).send({ error: 'Invitee must be in the same organization' });
    }

    const existing = await prisma.crossTeamInvite.findUnique({
      where: { teamId_inviteeUserId: { teamId, inviteeUserId } },
    });
    // #複数選択対応: 'accepted' でも再招待できる（プロジェクト追加の唯一の導線）。
    // 既存の CrossTeamGrant は revoke しない — 権限の根拠は Grant の存在のみ、という
    // 設計原則（decideCrossTeamAccess()）は不変。招待はあくまで「追加依頼」。
    // （2026-11-08: 以前はここで 409 を返しており、「公開を停止」後に invite.status が
    // 'accepted' のまま残ることと組み合わさって永久に再招待できなくなる行き止まりだった）

    const invite = existing
      ? await prisma.crossTeamInvite.update({
          where: { id: existing.id },
          data: { status: 'pending', decidedAt: null, projectId: null, teamMemberId: null },
        })
      : await prisma.crossTeamInvite.create({
          data: {
            teamId, inviterUserId: userId, inviteeUserId,
            organizationId: inviterMembership.organizationId, status: 'pending',
          },
        });

    recordCrossTeamAudit({
      requesterUserId: userId, executorUserId: inviteeUserId,
      organizationId: inviterMembership.organizationId, teamId,
      mode: 'ask', action: 'invite_sent',
    });

    return reply.send({ id: invite.id, status: invite.status });
  });

  /**
   * 受入側が招待を承認し、自分のプロジェクトを選んで CrossTeamGrant を発行する。
   * #複数選択対応（2026-11-08）: 1 回の承認で複数プロジェクトを選べる。
   * 旧クライアント（単数の `projectId`）もフォールバックで受け付ける
   * （デプロイ直後に開きっぱなしのタブが旧 JS を使っているケースのため）。
   */
  app.post('/api/teams/invites/:id/accept', async (request, reply) => {
    const userId = (request as any).user.id as string;
    const { id } = request.params as { id: string };
    const body = (request.body || {}) as { projectIds?: string[]; projectId?: string };
    const projectIds = Array.isArray(body.projectIds)
      ? [...new Set(body.projectIds.filter((p): p is string => typeof p === 'string' && p.length > 0))]
      : (typeof body.projectId === 'string' && body.projectId ? [body.projectId] : []);

    if (!(await resolveOrgFlag(userId, 'crossTeam', isCrossTeamEnabled(process.env.DEVRELAY_CROSS_TEAM)))) {
      return reply.status(404).send({ error: 'Not found' });
    }
    if (projectIds.length === 0) {
      return reply.status(400).send({ error: 'projectIds is required' });
    }

    const invite = await prisma.crossTeamInvite.findUnique({ where: { id } });
    if (!invite || invite.inviteeUserId !== userId) {
      return reply.status(404).send({ error: 'Invite not found' });
    }
    if (invite.status !== 'pending') {
      return reply.status(409).send({ error: `Invite is already ${invite.status}` });
    }

    // プロジェクト所有権チェック（#Phase0-1 と同じ所有者チェック。他人のプロジェクトは選べない）。
    // 1 件でも他人のものが混ざっていたら全体を拒否する（部分適用しない）。
    const projects = await prisma.project.findMany({
      where: { id: { in: projectIds } },
      include: { machine: { select: { userId: true } } },
    });
    if (projects.length !== projectIds.length || projects.some((project) => project.machine.userId !== userId)) {
      return reply.status(404).send({ error: 'Project not found' });
    }

    // 招待時点から組織関係が変わっていないか再確認
    const [inviteeMembership, inviterMembership] = await Promise.all([
      prisma.organizationMember.findUnique({ where: { userId }, select: { organizationId: true } }),
      prisma.organizationMember.findUnique({ where: { userId: invite.inviterUserId }, select: { organizationId: true } }),
    ]);
    if (!inviteeMembership || !inviterMembership || inviteeMembership.organizationId !== inviterMembership.organizationId) {
      return reply.status(400).send({ error: 'Organization mismatch' });
    }

    // 既にこのチームのメンバーになっている projectId はスキップする（バッチ全体を 409 で落とさない。
    // 再招待での「追加分だけ選ぶ」運用を成立させるため）。全件スキップなら 409。
    const existingMembers = await prisma.teamMember.findMany({
      where: { teamId: invite.teamId, projectId: { in: projectIds } },
      select: { projectId: true },
    });
    const alreadyMemberIds = new Set(existingMembers.map((m) => m.projectId));
    const toAccept = projectIds.filter((p) => !alreadyMemberIds.has(p));
    if (toAccept.length === 0) {
      return reply.status(409).send({ error: 'All selected projects are already members of this team' });
    }

    const teamMemberIds = await prisma.$transaction(async (tx) => {
      const ids: string[] = [];
      for (const projectId of toAccept) {
        const member = await tx.teamMember.create({ data: { teamId: invite.teamId, projectId } });
        await tx.crossTeamGrant.create({
          data: {
            teamMemberId: member.id,
            teamId: invite.teamId,
            projectId,
            requesterUserId: invite.inviterUserId,
            granteeUserId: userId,
            organizationId: inviteeMembership.organizationId,
            askAllowed: invite.askRequested,
            execAllowed: false, // Phase 2 で解禁。Phase 1 では常に false
          },
        });
        ids.push(member.id);
      }
      // invite.projectId / teamMemberId は複数件を保持できないため更新しない（null のまま）。
      // どちらも他のどこからも読まれていない（監査は CrossTeamAuditLog 側が持つ）。
      await tx.crossTeamInvite.update({
        where: { id },
        data: { status: 'accepted', decidedAt: new Date() },
      });
      return ids;
    });

    for (const projectId of toAccept) {
      recordCrossTeamAudit({
        requesterUserId: invite.inviterUserId, executorUserId: userId,
        organizationId: inviteeMembership.organizationId, teamId: invite.teamId, projectId,
        mode: 'ask', action: 'invite_accepted',
      });
    }

    return reply.send({ teamMemberIds, skipped: projectIds.length - toAccept.length });
  });

  /** 受入側が招待を辞退する */
  app.post('/api/teams/invites/:id/decline', async (request, reply) => {
    const userId = (request as any).user.id as string;
    const { id } = request.params as { id: string };
    if (!(await resolveOrgFlag(userId, 'crossTeam', isCrossTeamEnabled(process.env.DEVRELAY_CROSS_TEAM)))) {
      return reply.status(404).send({ error: 'Not found' });
    }

    const invite = await prisma.crossTeamInvite.findUnique({ where: { id } });
    if (!invite || invite.inviteeUserId !== userId) {
      return reply.status(404).send({ error: 'Invite not found' });
    }
    if (invite.status !== 'pending') {
      return reply.status(409).send({ error: `Invite is already ${invite.status}` });
    }

    await prisma.crossTeamInvite.update({ where: { id }, data: { status: 'declined', decidedAt: new Date() } });
    recordCrossTeamAudit({
      requesterUserId: invite.inviterUserId, executorUserId: userId,
      organizationId: invite.organizationId, teamId: invite.teamId,
      mode: 'ask', action: 'invite_declined',
    });
    return reply.send({ success: true });
  });

  /** 送信側が未承認の招待を取り消す */
  app.delete('/api/teams/invites/:id', async (request, reply) => {
    const userId = (request as any).user.id as string;
    const { id } = request.params as { id: string };
    if (!(await resolveOrgFlag(userId, 'crossTeam', isCrossTeamEnabled(process.env.DEVRELAY_CROSS_TEAM)))) {
      return reply.status(404).send({ error: 'Not found' });
    }

    const invite = await prisma.crossTeamInvite.findUnique({ where: { id } });
    if (!invite || invite.inviterUserId !== userId) {
      return reply.status(404).send({ error: 'Invite not found' });
    }
    if (invite.status !== 'pending') {
      return reply.status(409).send({ error: `Invite is already ${invite.status}` });
    }

    await prisma.crossTeamInvite.update({ where: { id }, data: { status: 'revoked', decidedAt: new Date() } });
    return reply.send({ success: true });
  });

  /**
   * クロスユーザー Team の同意を取り消す（TeamMember を削除し、CrossTeamGrant も Cascade で消える）。
   * Team オーナー・招待された側（grantee）のどちらからでも解消できる
   * （ゴースト権限を残さないため、grant だけを revoked にするのではなく TeamMember ごと削除する）。
   */
  app.delete('/api/teams/members/:memberId/grant', async (request, reply) => {
    const userId = (request as any).user.id as string;
    const { memberId } = request.params as { memberId: string };
    if (!(await resolveOrgFlag(userId, 'crossTeam', isCrossTeamEnabled(process.env.DEVRELAY_CROSS_TEAM)))) {
      return reply.status(404).send({ error: 'Not found' });
    }

    const member = await prisma.teamMember.findUnique({
      where: { id: memberId },
      include: {
        team: { select: { id: true, userId: true } },
        project: { include: { machine: { select: { id: true, userId: true } } } },
        crossTeamGrant: true,
      },
    });
    if (!member || !member.crossTeamGrant) {
      return reply.status(404).send({ error: 'Cross-team member not found' });
    }
    const isOwner = member.team.userId === userId;
    const isGrantee = member.project.machine.userId === userId;
    if (!isOwner && !isGrantee) {
      return reply.status(404).send({ error: 'Cross-team member not found' });
    }

    recordCrossTeamAudit({
      requesterUserId: member.crossTeamGrant.requesterUserId,
      executorUserId: member.crossTeamGrant.granteeUserId,
      organizationId: member.crossTeamGrant.organizationId,
      teamId: member.team.id,
      projectId: member.projectId,
      grantId: member.crossTeamGrant.id,
      mode: 'ask',
      action: 'grant_revoked',
    });

    // サイクルC3a-1: grant 取消で記憶も後片付け（best-effort、取消の成否は待たせない）。
    purgeCrossAskScopesForRevokedGrant({
      requesterUserId: member.crossTeamGrant.requesterUserId,
      executorUserId: member.crossTeamGrant.granteeUserId,
      projectId: member.projectId,
      projectPath: member.project.path,
      machineId: member.project.machine.id,
      organizationId: member.crossTeamGrant.organizationId,
      teamId: member.team.id,
      grantId: member.crossTeamGrant.id,
      trigger: 'grantRevoked',
    });

    await prisma.teamMember.delete({ where: { id: memberId } });
    return reply.send({ success: true });
  });

  /**
   * クロスユーザー Team（Phase 1）: 自分が公開している（grantee 側の）プロジェクト一覧。
   * 「自分の何が誰に公開されているか」を貸す側が確認できる唯一の画面（公開型を入れる前提条件）。
   * キルスイッチ OFF 時は 404 ではなく `{ shares: [] }` を返す（`/api/teams/invites` と同じ流儀。
   * `crossTeamEnabled` の判定自体は `GET /api/teams/org-candidates` の 404 が担うため、
   * ここで 404 にすると WebUI 側の判定ロジックが二重になる）。
   */
  app.get('/api/teams/shared-by-me', async (request, reply) => {
    const userId = (request as any).user.id as string;
    if (!(await resolveOrgFlag(userId, 'crossTeam', isCrossTeamEnabled(process.env.DEVRELAY_CROSS_TEAM)))) {
      return reply.send({ shares: [] });
    }

    const grants = await prisma.crossTeamGrant.findMany({
      where: { granteeUserId: userId, revokedAt: null },
      include: {
        teamMember: {
          include: {
            team: { select: { name: true } },
            project: { include: { machine: { select: { name: true, displayName: true } } } },
          },
        },
      },
      orderBy: { createdAt: 'asc' },
    });

    const requesterIds = [...new Set(grants.map(g => g.requesterUserId))];
    const requesters = requesterIds.length > 0
      ? await prisma.user.findMany({ where: { id: { in: requesterIds } }, select: { id: true, name: true, email: true } })
      : [];
    const requesterName = (id: string) => {
      const u = requesters.find(x => x.id === id);
      return u?.name ?? maskEmailForDisplay(u?.email ?? null) ?? id;
    };

    return reply.send({
      shares: grants.map(g => ({
        teamMemberId: g.teamMemberId,
        teamId: g.teamId, // #複数選択対応: 招待ピッカーで「公開済みのプロジェクト」を除外するためのキー
        projectId: g.projectId, // 同上
        teamName: g.teamMember.team.name,
        requesterName: requesterName(g.requesterUserId),
        projectName: g.teamMember.project.displayName ?? g.teamMember.project.name,
        machineName: g.teamMember.project.machine.displayName ?? g.teamMember.project.machine.name,
        askAllowed: g.askAllowed,
        execAllowed: g.execAllowed,
        createdAt: g.createdAt,
      })),
    });
  });

  // ==========================================================================
  // クロスユーザー Team Phase C: 購読/借用プロジェクトを Agents ツリーに出し WebUI から
  // 直接 ask する機能。DEVRELAY_CROSS_TEAM と DEVRELAY_CROSS_TEAM_CHAT の両方が ON の
  // ときのみ有効（AND）。どちらか OFF なら以下 2 ルートが 404。
  // 認可本体は listCrossTeamAskCandidateProjects() に一本化（新しい認可クエリを書かない）。
  // ==========================================================================

  const crossTeamChatFeatureEnabled = async (userId: string) =>
    (await resolveOrgFlag(userId, 'crossTeam', isCrossTeamEnabled(process.env.DEVRELAY_CROSS_TEAM))) &&
    isCrossTeamChatEnabled(process.env.DEVRELAY_CROSS_TEAM_CHAT);

  /**
   * Phase C: Agents ツリーに出す購読/借用プロジェクト一覧。
   * 中身は listCrossTeamAskCandidateProjects() を呼ぶだけ（招待型＋購読型の合流・組織境界の
   * 実行時再検証・又貸し防止は既にこの関数に閉じている。別の絞り込みを書くと「ツリーに出る集合」
   * と「ask できる集合」が将来ずれるため、ここでは行わない）。
   *
   * サイクルC3a-1: `DEVRELAY_CROSS_ASK_RESET`（既定 ON）が有効なときだけ各 project 行に
   * `memory`（remembers/askable/turns）を足す。OFF のときはキーごと省略し、旧レスポンスと
   * 構造同一にする（テストで固定: cross-ask-reset-wiring.test.mjs）。
   */
  app.get('/api/cross-team/ask-targets', async (request, reply) => {
    const userId = (request as any).user.id as string;
    if (!(await crossTeamChatFeatureEnabled(userId))) {
      return reply.status(404).send({ error: 'Not found' });
    }

    const candidates = await listCrossTeamAskCandidateProjects(userId);
    if (candidates.length === 0) {
      return reply.send({ groups: [] });
    }

    // status は DB 値ではなく実接続状態で上書きする（GET /api/machines と同じ根拠に揃える）
    const connectedAgents = getConnectedAgents();

    const teamIds = [...new Set(candidates.map(c => c.crossTeam.teamId))];
    const teams = await prisma.team.findMany({ where: { id: { in: teamIds } }, select: { id: true, name: true } });
    const teamNameById = new Map(teams.map(t => [t.id, t.name]));

    const ownerUserIds = [...new Set(candidates.map(c => c.machine.userId))];
    const owners = ownerUserIds.length > 0
      ? await prisma.user.findMany({ where: { id: { in: ownerUserIds } }, select: { id: true, name: true, email: true } })
      : [];
    const ownerLabelById = new Map(owners.map(u => [u.id, u.name ?? maskEmailForDisplay(u.email) ?? u.id]));

    // サイクルC3a-1: memory フィールドの解決（キルスイッチ OFF なら一切 DB を読まずスキップ）。
    const resetEnabled = isCrossAskResetEnabled(process.env.DEVRELAY_CROSS_ASK_RESET);
    const memoryByProjectId = new Map<string, CrossAskTargetRow['memory']>();
    if (resetEnabled) {
      const isolationEnabled = isCrossAskIsolationEnabled(process.env.DEVRELAY_CROSS_ASK_ISOLATION);
      // 組織設定（クロス ask は同一組織限定のため閲覧者本人の組織を見る。runner と同じ判定）
      const features = await resolveOrgFeatureDefaults(userId);
      const resumeEnabled = decideOrgFlag(features.crossAskResume, isCrossAskResumeEnabled(process.env.DEVRELAY_CROSS_ASK_RESUME));
      const maxTurns = resolveCrossAskResumeMaxTurns(pickOrgNumberRaw(features.crossAskResumeMaxTurns, process.env.DEVRELAY_CROSS_ASK_RESUME_MAX_TURNS));

      // 候補数ぶんのクエリを出さず 1 クエリで全候補分の crossask- scope 行を取得し、
      // JS 側で projectId → scopeIdBase の突合を行う（cross-ask-target-state.ts の docstring参照）。
      const scopeIdBaseByProjectId = new Map(
        candidates.map((c) => [c.id, buildCrossAskScopeIdBase(createHash('sha256').update(`${userId}\0${c.id}`).digest('hex'))]),
      );
      const scopeRows = await prisma.session.findMany({
        where: { projectId: { in: candidates.map((c) => c.id) }, agentScopeId: { startsWith: CROSS_ASK_SCOPE_ID_PREFIX } },
        select: { projectId: true, agentScopeId: true },
      });
      const scopeRowsByProjectId = new Map<string, { agentScopeId: string | null }[]>();
      for (const row of scopeRows) {
        const list = scopeRowsByProjectId.get(row.projectId) ?? [];
        list.push({ agentScopeId: row.agentScopeId });
        scopeRowsByProjectId.set(row.projectId, list);
      }

      for (const c of candidates) {
        const availableAiTools = getAgentAvailableAiTools(c.machine.id);
        const resolvedAiTool = pickAvailableAiTool(c.defaultAi as AiTool, availableAiTools, []);
        const readOnlyEnforced = decideAskReadOnlyEnforcement({ aiTool: resolvedAiTool, terminalMode: c.terminalMode }).readOnlyEnforced;
        const state = decideCrossAskTargetMemoryState({
          isolationEnabled,
          resumeEnabled,
          agentHasIsolationCapability: agentHasCapability(c.machine.id, 'cross-ask-isolation'),
          // サイクルS1（2026-11-12）: DEVRELAY_PLAN_GATE_CAPABILITY=0 なら常に true
          // （このチェックだけの緊急ロールバック。cross-ask-runner.ts/document-api.ts と同じ）。
          agentHasPlanGateCapability: !isPlanGateCapabilityCheckEnabled(process.env.DEVRELAY_PLAN_GATE_CAPABILITY)
            || agentHasCapability(c.machine.id, 'plan-gate-hook'),
          agentHasResumeCapability: agentHasCapability(c.machine.id, 'cross-ask-resume-strict'),
          readOnlyEnforced,
        });
        const scopeIdBase = scopeIdBaseByProjectId.get(c.id)!;
        const { turns } = countLatestGenerationTurns(scopeRowsByProjectId.get(c.id) ?? [], scopeIdBase);
        memoryByProjectId.set(c.id, {
          remembers: state.remembers,
          reason: state.reason,
          askable: state.askable,
          askDenyReason: state.askDenyReason,
          turns,
          maxTurns,
        });
      }
    }

    const rows: CrossAskTargetRow[] = candidates.map(c => ({
      ownerLabel: ownerLabelById.get(c.machine.userId) ?? c.machine.userId,
      machineId: c.machine.id,
      machineName: c.machine.displayName ?? c.machine.name,
      status: connectedAgents.has(c.machine.id) ? 'online' : 'offline',
      projectId: c.id,
      label: c.displayName ?? c.name,
      teamId: c.crossTeam.teamId,
      teamName: teamNameById.get(c.crossTeam.teamId) ?? c.crossTeam.teamId,
      origin: resolveCrossAskOrigin(c.crossTeam.grantId),
      ...(resetEnabled ? { memory: memoryByProjectId.get(c.id) } : {}),
    }));

    return reply.send({ groups: buildCrossAskTargetGroups(rows) });
  });

  /**
   * サイクルC3a-1: クロス ask の記憶をリセットする（WebUI 用。C3a-2 でクロスタブのバナーから配線）。
   * 認可は既存 `findCrossTeamAskProjectById()`（Phase C の ask 候補集合と同一）を再利用し、
   * null は 404（存在オラクルを作らない既存流儀。`GET /api/cross-team/projects/:id/messages` と同じ）。
   * body は一切使わない（body なし POST。`apps/web/src/lib/api.ts` の `request()` 経由で呼ぶこと）。
   */
  app.post('/api/cross-team/projects/:projectId/reset', async (request: FastifyRequest<{ Params: { projectId: string } }>, reply: FastifyReply) => {
    const userId = (request as any).user.id as string;
    const { projectId } = request.params;

    if (!(await crossTeamChatFeatureEnabled(userId)) || !isCrossAskResetEnabled(process.env.DEVRELAY_CROSS_ASK_RESET)) {
      return reply.status(404).send({ error: 'Not found' });
    }

    const project = await findCrossTeamAskProjectById(userId, projectId);
    if (!project) {
      return reply.status(404).send({ error: 'Not found' });
    }

    const result = await resetCrossAskMemory(userId, project);
    if (!result.ok) {
      // notCrossUser は findCrossTeamAskProjectById が常にクロス候補のみを返すため構造的に起きないが、
      // 型の完全性のため 400 で返す（ここに来るのはバグ）。
      return reply.status(400).send({ error: 'Not a cross-user ask target' });
    }

    return reply.send({ success: true, hadMemory: result.hadMemory, purgedGenerations: result.purgedGenerations });
  });

  /**
   * Phase C: クロス ask の履歴（自分が投げた質問と自分に返ってきた回答だけ。他人の依頼・
   * 所有者自身の作業は構造的に混ざらない）。認可は requestedByUserId === userId の 1 条件のみ。
   * projectId の存在確認はしない（存在オラクルをゼロにする。購読を切られても自分が書いた
   * 本文は読める設計 — ツリーからは消えるので新規の質問はできなくなる）。
   *
   * 会話の区切り可視化サイクル: 各メッセージに `generation`（`crossask-<base>-g<N>` の N）を
   * 付与する。resume が成立していないターン（resume OFF / isolation のみ / agentScopeId が
   * null）は `parseCrossAskScopeGeneration` が null を返すため、その場合はキー自体を省略する
   * （旧レスポンスと構造同一。`/api/cross-team/ask-targets` の scopeIdBase 計算と同じ式を使う —
   * `cross-ask-runner.ts` の digest 生成と合わせて 3 箇所目の重複だが、本ファイル内では
   * 既に ask-targets ハンドラが同じ式を直書きしており、その流儀に揃える）。
   */
  app.get('/api/cross-team/projects/:projectId/messages', async (request: FastifyRequest<{ Params: { projectId: string }; Querystring: { limit?: string; before?: string } }>, reply: FastifyReply) => {
    const userId = (request as any).user.id;
    const { projectId } = request.params;
    const limit = Math.min(100, Math.max(1, parseInt(request.query.limit || '30', 10) || 30));
    const before = request.query.before || undefined;

    if (!(await crossTeamChatFeatureEnabled(userId))) {
      return reply.status(404).send({ error: 'Not found' });
    }

    const whereClause: any = {
      session: { projectId, requestedByUserId: userId, ...buildCrossAskSessionIdFilter() },
    };
    if (before) {
      const cursorMsg = await prisma.message.findUnique({
        where: { id: before },
        select: { createdAt: true },
      });
      if (cursorMsg) {
        whereClause.createdAt = { lt: cursorMsg.createdAt };
      }
    }

    const messages = await prisma.message.findMany({
      where: whereClause,
      orderBy: { createdAt: 'desc' },
      take: limit + 1,
      select: {
        id: true,
        role: true,
        content: true,
        createdAt: true,
        sourceProjectName: true,
        summary: true,
        shareToken: true,
        shareExpiresAt: true,
        session: { select: { agentScopeId: true } },
        files: {
          select: { id: true, filename: true, mimeType: true, size: true, direction: true },
        },
      },
    });

    const hasMore = messages.length > limit;
    const result = hasMore ? messages.slice(0, limit) : messages;
    result.reverse();
    const shareEnabled = await resolveOrgFlag(userId, 'responseShare', isResponseShareEnabled(process.env.DEVRELAY_RESPONSE_SHARE));

    const scopeIdBase = buildCrossAskScopeIdBase(createHash('sha256').update(`${userId}\0${projectId}`).digest('hex'));

    reply.header('Cache-Control', 'no-store');
    return reply.send({
      messages: result.map(m => {
        const generation = parseCrossAskScopeGeneration(m.session.agentScopeId ?? '', scopeIdBase);
        const split = applyResponseSplitForHistoryRow(m, shareEnabled);
        return {
          id: m.id,
          role: m.role,
          content: split.content,
          shareUrl: split.shareUrl,
          createdAt: m.createdAt.toISOString(),
          files: m.files,
          sourceProjectName: m.sourceProjectName ?? undefined,
          ...(generation !== null ? { generation } : {}),
        };
      }),
      hasMore,
    });
  });

  // ==========================================================================
  // 公開型クロスユーザー Team（Phase A: サーバー + 認可のみ。WebUI は Phase B）。
  // DEVRELAY_CROSS_TEAM と DEVRELAY_CROSS_TEAM_PUBLISH の両方が ON のときのみ有効（AND）。
  // どちらか OFF なら以下の全ルートが 404。認可本体（decideCrossTeamAccess）は無改造 —
  // cross-team-authz.ts が購読（TeamSubscription）から候補をその場で合成して渡すだけ。
  // ==========================================================================

  /** このブロック共通のキルスイッチ判定（2 つの ON が AND 条件）。 */
  const publishFeatureEnabled = async (userId: string) => {
    const features = await resolveOrgFeatureDefaults(userId);
    return decideOrgFlag(features.crossTeam, isCrossTeamEnabled(process.env.DEVRELAY_CROSS_TEAM)) &&
      decideOrgFlag(features.crossTeamPublish, isCrossTeamPublishEnabled(process.env.DEVRELAY_CROSS_TEAM_PUBLISH));
  };

  /**
   * 公開型 Team（Phase A）: チームの公開設定を変更する（Team オーナーのみ）。
   * 公開対象は `selectPublishableMembers()` で「チームオーナー自身が所有するプロジェクト」に
   * 限定する（又貸し防止の核心。招待型で受け入れた他人のプロジェクトは公開対象から除外する）。
   * 公開可能プロジェクトが 0 件のまま公開しようとした場合は 400 で拒否する。
   */
  app.patch('/api/teams/:teamId/visibility', async (request, reply) => {
    const userId = (request as any).user.id as string;
    const { teamId } = request.params as { teamId: string };
    const { visibility } = (request.body || {}) as { visibility?: string };

    if (!(await publishFeatureEnabled(userId))) {
      return reply.status(404).send({ error: 'Not found' });
    }
    if (visibility !== 'private' && visibility !== 'organization') {
      return reply.status(400).send({ error: 'visibility must be "private" or "organization"' });
    }

    const team = await prisma.team.findUnique({
      where: { id: teamId },
      include: { members: { include: { project: { include: { machine: { select: { userId: true } } } } } } },
    });
    if (!team || team.userId !== userId) {
      return reply.status(404).send({ error: 'Team not found' });
    }

    const publishableCount = selectPublishableMembers(
      team.members.map((m) => ({
        teamId: team.id,
        teamOwnerUserId: team.userId,
        projectId: m.projectId,
        ownerUserId: m.project.machine.userId,
      })),
    ).length;

    const membership = await prisma.organizationMember.findUnique({
      where: { userId }, select: { organizationId: true },
    });

    if (visibility === 'organization') {
      if (!membership) {
        return reply.status(400).send({ error: 'You must belong to an organization to publish a team' });
      }
      if (publishableCount === 0) {
        return reply.status(400).send({
          error: 'Team has no publishable projects (projects borrowed via invite cannot be published)',
        });
      }
    }

    await prisma.team.update({ where: { id: teamId }, data: { visibility } });

    recordCrossTeamAudit({
      requesterUserId: userId, executorUserId: userId,
      organizationId: membership?.organizationId ?? null,
      teamId, mode: 'ask',
      action: visibility === 'organization' ? 'team_published' : 'team_unpublished',
      allowSelfAudit: true,
    });

    return reply.send({ visibility, publishableCount });
  });

  /**
   * 公開型 Team（Phase A）: 同一組織内で公開されているチーム一覧（自分が所有するチームは除く）。
   * プロジェクト名は一切返さない（`GET /api/teams/org-candidates` と同じ情報漏えい対策）。
   */
  app.get('/api/teams/published', async (request, reply) => {
    const userId = (request as any).user.id as string;
    if (!(await publishFeatureEnabled(userId))) {
      return reply.status(404).send({ error: 'Not found' });
    }

    const membership = await prisma.organizationMember.findUnique({
      where: { userId }, select: { organizationId: true },
    });
    if (!membership) {
      return reply.send({ teams: [] });
    }

    const orgMembers = await prisma.organizationMember.findMany({
      where: { organizationId: membership.organizationId },
      select: { userId: true },
    });
    const orgUserIds = orgMembers.map((m) => m.userId);

    const teams = await prisma.team.findMany({
      where: { visibility: 'organization', userId: { in: orgUserIds, not: userId } },
      include: {
        user: { select: { id: true, name: true, email: true } },
        members: { include: { project: { include: { machine: { select: { userId: true } } } } } },
        subscriptions: { where: { subscriberUserId: userId, revokedAt: null }, select: { id: true } },
      },
      orderBy: { createdAt: 'asc' },
    });

    const result = teams
      .map((t) => {
        const publishableCount = selectPublishableMembers(
          t.members.map((m) => ({
            teamId: t.id, teamOwnerUserId: t.userId, projectId: m.projectId, ownerUserId: m.project.machine.userId,
          })),
        ).length;
        return {
          teamId: t.id,
          teamName: t.name,
          publisherName: t.user.name ?? maskEmailForDisplay(t.user.email) ?? t.userId,
          projectCount: publishableCount,
          subscribed: t.subscriptions.length > 0,
        };
      })
      .filter((t) => t.projectCount > 0);

    return reply.send({ teams: result });
  });

  /** 公開型 Team（Phase A）: チームを購読する（同一組織・非オーナーのみ。他組織/他人のチームは常に 404）。 */
  app.post('/api/teams/:teamId/subscribe', async (request, reply) => {
    const userId = (request as any).user.id as string;
    const { teamId } = request.params as { teamId: string };
    if (!(await publishFeatureEnabled(userId))) {
      return reply.status(404).send({ error: 'Not found' });
    }

    const team = await prisma.team.findUnique({
      where: { id: teamId }, select: { id: true, userId: true, visibility: true },
    });
    if (!team || team.visibility !== 'organization' || team.userId === userId) {
      return reply.status(404).send({ error: 'Team not found' });
    }

    const [callerMembership, ownerMembership] = await Promise.all([
      prisma.organizationMember.findUnique({ where: { userId }, select: { organizationId: true } }),
      prisma.organizationMember.findUnique({ where: { userId: team.userId }, select: { organizationId: true } }),
    ]);
    if (!callerMembership || !ownerMembership || callerMembership.organizationId !== ownerMembership.organizationId) {
      return reply.status(404).send({ error: 'Team not found' });
    }

    const subscription = await prisma.teamSubscription.upsert({
      where: { teamId_subscriberUserId: { teamId, subscriberUserId: userId } },
      create: { teamId, subscriberUserId: userId, organizationId: callerMembership.organizationId, askAllowed: true },
      update: { revokedAt: null },
    });

    recordCrossTeamAudit({
      requesterUserId: userId, executorUserId: userId,
      organizationId: callerMembership.organizationId,
      teamId, mode: 'ask', action: 'subscribed', allowSelfAudit: true,
    });

    return reply.send({ subscriptionId: subscription.id });
  });

  /**
   * 購読系（本エンドポイント・次の `subscribers/:userId` 削除）のクロス ask 後片付け共通処理。
   * teamId 単位で projectId を持たないため `TeamMember → project.machine` を 1 クエリ足して
   * 公開可能プロジェクト（又貸し防止: `selectPublishableMembers`）だけに後片付けを送る
   * （fire-and-forget。購読解除の応答は待たせない）。
   */
  const purgeCrossAskScopesForUnsubscribe = async (params: {
    teamId: string; teamOwnerUserId: string; subscriberUserId: string; organizationId: string | null; trigger: 'unsubscribed' | 'subscriptionRevoked';
  }) => {
    const teamMembers = await prisma.teamMember.findMany({
      where: { teamId: params.teamId },
      select: { projectId: true, project: { select: { path: true, machine: { select: { id: true, userId: true } } } } },
    });
    const publishable = selectPublishableMembers(
      teamMembers.map((m) => ({
        teamId: params.teamId,
        teamOwnerUserId: params.teamOwnerUserId,
        projectId: m.projectId,
        ownerUserId: m.project.machine.userId,
        projectPath: m.project.path,
        machineId: m.project.machine.id,
      })),
    );
    for (const m of publishable) {
      purgeCrossAskScopesForRevokedGrant({
        requesterUserId: params.subscriberUserId,
        executorUserId: m.ownerUserId,
        projectId: m.projectId,
        projectPath: m.projectPath,
        machineId: m.machineId,
        organizationId: params.organizationId,
        teamId: params.teamId,
        trigger: params.trigger,
      });
    }
  };

  /** 公開型 Team（Phase A）: 自分の購読を解除する（購読者本人のみ）。 */
  app.delete('/api/teams/:teamId/subscribe', async (request, reply) => {
    const userId = (request as any).user.id as string;
    const { teamId } = request.params as { teamId: string };
    if (!(await publishFeatureEnabled(userId))) {
      return reply.status(404).send({ error: 'Not found' });
    }

    const subscription = await prisma.teamSubscription.findUnique({
      where: { teamId_subscriberUserId: { teamId, subscriberUserId: userId } },
    });
    if (!subscription || subscription.revokedAt) {
      return reply.status(404).send({ error: 'Subscription not found' });
    }

    const team = await prisma.team.findUnique({ where: { id: teamId }, select: { userId: true } });

    await prisma.teamSubscription.update({ where: { id: subscription.id }, data: { revokedAt: new Date() } });

    recordCrossTeamAudit({
      requesterUserId: userId, executorUserId: userId,
      organizationId: subscription.organizationId,
      teamId, mode: 'ask', action: 'unsubscribed', allowSelfAudit: true,
    });

    // サイクルC3a-1: 後片付け（best-effort、取消の成否は待たせない）。
    if (team) {
      purgeCrossAskScopesForUnsubscribe({
        teamId, teamOwnerUserId: team.userId, subscriberUserId: userId,
        organizationId: subscription.organizationId, trigger: 'unsubscribed',
      });
    }

    return reply.send({ success: true });
  });

  /** 公開型 Team（Phase A）: 購読者一覧（Team オーナーのみ）。 */
  app.get('/api/teams/:teamId/subscribers', async (request, reply) => {
    const userId = (request as any).user.id as string;
    const { teamId } = request.params as { teamId: string };
    if (!(await publishFeatureEnabled(userId))) {
      return reply.status(404).send({ error: 'Not found' });
    }

    const team = await prisma.team.findUnique({ where: { id: teamId }, select: { id: true, userId: true } });
    if (!team || team.userId !== userId) {
      return reply.status(404).send({ error: 'Team not found' });
    }

    const subscriptions = await prisma.teamSubscription.findMany({
      where: { teamId, revokedAt: null },
      orderBy: { createdAt: 'asc' },
    });
    const subscriberIds = subscriptions.map((s) => s.subscriberUserId);
    const users = subscriberIds.length > 0
      ? await prisma.user.findMany({ where: { id: { in: subscriberIds } }, select: { id: true, name: true, email: true } })
      : [];
    const nameOf = (id: string) => {
      const u = users.find((x) => x.id === id);
      return u?.name ?? maskEmailForDisplay(u?.email ?? null) ?? id;
    };

    return reply.send({
      subscribers: subscriptions.map((s) => ({
        userId: s.subscriberUserId, name: nameOf(s.subscriberUserId), createdAt: s.createdAt,
      })),
    });
  });

  /** 公開型 Team（Phase A）: Team オーナーが特定の購読者を強制的に取り消す。 */
  app.delete('/api/teams/:teamId/subscribers/:userId', async (request, reply) => {
    const ownerUserId = (request as any).user.id as string;
    const { teamId, userId: subscriberUserId } = request.params as { teamId: string; userId: string };
    if (!(await publishFeatureEnabled(ownerUserId))) {
      return reply.status(404).send({ error: 'Not found' });
    }

    const team = await prisma.team.findUnique({ where: { id: teamId }, select: { id: true, userId: true } });
    if (!team || team.userId !== ownerUserId) {
      return reply.status(404).send({ error: 'Team not found' });
    }

    const subscription = await prisma.teamSubscription.findUnique({
      where: { teamId_subscriberUserId: { teamId, subscriberUserId } },
    });
    if (!subscription || subscription.revokedAt) {
      return reply.status(404).send({ error: 'Subscription not found' });
    }

    await prisma.teamSubscription.update({ where: { id: subscription.id }, data: { revokedAt: new Date() } });

    recordCrossTeamAudit({
      requesterUserId: ownerUserId, executorUserId: subscriberUserId,
      organizationId: subscription.organizationId,
      teamId, mode: 'ask', action: 'subscription_revoked',
    });

    // サイクルC3a-1: 後片付け（best-effort、取消の成否は待たせない）。requesterUserId は
    // 記憶の持ち主である購読者（subscriberUserId）であって、取消を行ったオーナーではない。
    purgeCrossAskScopesForUnsubscribe({
      teamId, teamOwnerUserId: team.userId, subscriberUserId,
      organizationId: subscription.organizationId, trigger: 'subscriptionRevoked',
    });

    return reply.send({ success: true });
  });
}

/** メールアドレスを表示用にマスクする（ローカル部の先頭2文字のみ残す）。 */
function maskEmailForDisplay(email: string | null | undefined): string | null {
  if (!email) return null;
  const at = email.indexOf('@');
  if (at <= 2) return email;
  return `${email.slice(0, 2)}***${email.slice(at)}`;
}

// API キーをマスク表示
function maskApiKey(key: string): string {
  if (key.length <= 8) return '****';
  return key.substring(0, 4) + '****' + key.substring(key.length - 4);
}
