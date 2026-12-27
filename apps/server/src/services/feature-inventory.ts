/**
 * 機能一覧の「利用状況」と「このサーバーで ON か」を調べる（読み取りのみ）。
 *
 * 利用状況は DB に記録があるものだけ出す。指標を定義していない機能は `usage: null`
 * （画面では「記録なし」と表示し、未使用とは区別する）。件数は全ユーザー合算で、内容は返さない。
 */
import { prisma } from '../db/client.js';
import { FEATURE_CATALOG } from './feature-catalog.js';
import { computeEffectiveOrgFeatures, resolveOrgFeatureDefaults, type EffectiveOrgFeatures } from './org-feature-defaults.js';
import { isKnowledgeEnabled } from './knowledge-rank.js';
import { isKnowledgeAnswerEnabled } from './knowledge-answer-rules.js';
import { isUsageEnabled } from './usage-rules.js';
import { isBacklogEnabled } from './backlog-rules.js';
import { isPortalEnabled } from './portal-rules.js';
import { isTestflightEnabled } from './testflight-manager.js';
import { isThreadHandoverEnabled } from './thread-handover-rules.js';
import { isThreadAutoTitleEnabled } from './thread-auto-title-rules.js';
import { isThreadStateBadgeEnabled } from './thread-state-rules.js';
import { isConversationRailEnabled } from './thread-activity.js';
import { isReplySummaryEnabled } from './reply-summary-rules.js';
import { isMcpAskEnabled } from './ask-guard.js';
import { isPendingPlansEnabled } from './pending-plan-rules.js';
import { isThreadContinueEnabled } from './thread-continue-rules.js';
import { isProjectModelEnabled } from './project-model-rules.js';

/** 直近の利用件数を数える日数 */
export const USAGE_WINDOW_DAYS = 30;

export interface FeatureUsage {
  /** 直近 30 日の件数。日付の無い指標（登録数）は null */
  recent: number | null;
  lastAt: string | null;
  /** 補足（何を数えたか） */
  label: string;
  /** 累計・登録数 */
  total: number;
}

export interface FeatureState {
  status: 'on' | 'off' | 'always';
  note?: string;
}

/**
 * 日付列を持つテーブルを「直近件数・累計・最終日」で数える。
 * NULL を許す日付列は `nullable: true`（値が入った行だけを数える）。
 */
async function byDate(delegate: any, field: string, label: string, where: object = {}, nullable = false): Promise<FeatureUsage> {
  const since = new Date(Date.now() - USAGE_WINDOW_DAYS * 24 * 60 * 60 * 1000);
  const base = nullable ? { AND: [where, { [field]: { not: null } }] } : where;
  const [recent, total, last] = await Promise.all([
    delegate.count({ where: { AND: [base, { [field]: { gte: since } }] } }),
    delegate.count({ where: base }),
    delegate.findFirst({ where: base, orderBy: { [field]: 'desc' }, select: { [field]: true } }),
  ]);
  return { recent, total, lastAt: last?.[field]?.toISOString() ?? null, label };
}

/** 「今いくつ登録・設定されているか」だけの指標 */
async function current(count: Promise<number>, label: string): Promise<FeatureUsage> {
  return { recent: null, total: await count, lastAt: null, label };
}

const settingCount = (keys: string[], label: string) =>
  current(prisma.userSettings.count({ where: { key: { in: keys } } }), label);

/** 機能 ID → 利用状況の数え方 */
const USAGE_METRICS: Record<string, () => Promise<FeatureUsage>> = {
  'chat': () => byDate(prisma.message, 'createdAt', 'WebUI の発言', { platform: 'web', role: 'user' }),
  'threads': () => byDate(prisma.session, 'startedAt', '作成スレッド'),
  'thread-title': () => byDate(prisma.session, 'autoTitleAt', '自動命名したスレッド', {}, true),
  'handover': () => byDate(prisma.session, 'startedAt', '引継ぎ元のあるスレッド', { handoverFromSessionId: { not: null } }),
  'thread-badge': () => byDate(prisma.session, 'planReadyAt', 'プランの印が付いたスレッド', {}, true),
  'attachments': () => byDate(prisma.messageFile, 'createdAt', '添付ファイル'),
  'plan-exec': () => byDate(prisma.buildLog, 'createdAt', '実行'),
  'build-log': () => byDate(prisma.buildLog, 'createdAt', 'ビルド記録'),
  'tool-approval': () => byDate(prisma.toolApproval, 'createdAt', '人が判断した承認・質問', { requestId: { not: null } }),
  'ai-switch': () => byDate(prisma.session, 'startedAt', 'Claude 以外のスレッド', { aiTool: { not: 'claude' } }),
  'model-pin': () => current(prisma.project.count({ where: { aiModel: { not: null }, deletedAt: null } }), 'モデル固定中のプロジェクト'),
  'terminal-mode': () => current(prisma.project.count({ where: { terminalMode: true, deletedAt: null } }), 'ON のプロジェクト'),
  'sandbox': () => current(prisma.project.count({ where: { sandboxEnabled: true, deletedAt: null } }), 'ON のプロジェクト'),
  'reply-summary': () => current(prisma.project.count({ where: { replySummaryEnabled: true, deletedAt: null } }), 'ON のプロジェクト'),
  'response-share': () => current(prisma.message.count({ where: { shareToken: { not: null }, shareExpiresAt: { gt: new Date() } } }), '有効な共有リンク'),
  'dev-reports': () => byDate(prisma.devReport, 'createdAt', 'レポート'),
  'knowledge-search': () => current(prisma.knowledgeChunk.count(), '索引の件数（検索回数は記録なし）'),
  'clearance': () => current(prisma.userClearance.count(), '権限を設定した人'),
  'agent-docs': () => byDate(prisma.agentDocument, 'createdAt', '登録文書'),
  'team': () => current(prisma.team.count(), 'チーム数'),
  'review': () => current(prisma.teamMember.count({ where: { isReviewer: true } }), 'レビュー担当の設定'),
  'cross-team': () => byDate(prisma.crossTeamAuditLog, 'createdAt', '他ユーザーへの質問', { action: 'request' }),
  'cross-team-publish': () => current(prisma.teamSubscription.count({ where: { revokedAt: null } }), '有効な購読'),
  'shared-investigation': () => current(prisma.project.count({ where: { sharedInvestigation: true, deletedAt: null } }), 'ON のプロジェクト'),
  'organization': () => current(prisma.organizationMember.count(), '組織に所属する人'),
  'supervision': () => byDate(prisma.supervisionAuditLog, 'createdAt', '閲覧・要約'),
  'ip-limit': () => current(prisma.organization.count({ where: { allowedIpRanges: { not: null } } }), '設定中の組織'),
  'org-ai-policy': () => current(prisma.organization.count({ where: { aiModelDefaults: { not: null } } }), '設定中の組織'),
  'org-features': () => current(prisma.organization.count({ where: { featureDefaults: { not: null } } }), '設定中の組織'),
  'usage-case': () => byDate(prisma.session, 'startedAt', '案件を付けたスレッド', { usageCase: { not: null } }),
  'signage': () => current(prisma.organization.count({ where: { usageSignageToken: { not: null } } }), '発行中の組織'),
  'machines': () => current(prisma.machine.count({ where: { deletedAt: null } }), '登録マシン'),
  'agent-update': () => byDate(prisma.machine, 'lastAutoUpdateAt', '自動更新したマシン', {}, true),
  'capability': () => current(prisma.machine.count({ where: { deletedAt: null, NOT: { capabilityConfig: { equals: null as any } } } }), '配布設定のあるマシン'),
  'discord': () => byDate(prisma.message, 'createdAt', 'Discord の発言', { platform: 'discord' }),
  'telegram': () => byDate(prisma.message, 'createdAt', 'Telegram の発言', { platform: 'telegram' }),
  'platform-link': () => current(prisma.platformLink.count(), '連携アカウント'),
  'mcp': () => byDate(prisma.session, 'startedAt', 'MCP で作られたスレッド', { origin: 'mcp' }),
  'mcp-ask': () => byDate(prisma.session, 'startedAt', 'MCP の質問', { origin: 'mcp', kind: 'question' }),
  'backlog': () => settingCount(['backlog_connections', 'backlog_api_key'], '接続を設定した人'),
  'access-token': () => byDate(prisma.personalAccessToken, 'lastUsedAt', '使われたトークン', {}, true),
  'push-mobile': () => settingCount(['fcm_tokens'], '登録した人'),
  'push-web': () => settingCount(['push_subscriptions'], '登録した人'),
  'notifications': () => byDate(prisma.notification, 'createdAt', '通知'),
  'agreement': () => settingCount(['agreement_template'], 'テンプレートを変えた人'),
  'testflight': () => byDate(prisma.testflightService, 'createdAt', '作成サービス'),
  'portal': () => byDate(prisma.portalTodo, 'createdAt', 'TODO の追加（閲覧は記録なし）'),
};

const onOff = (on: boolean, note?: string): FeatureState => ({ status: on ? 'on' : 'off', note });

/** ON/OFF の切替がある機能だけ判定する。無いものは常時有効 */
function decideState(id: string, org: EffectiveOrgFeatures): FeatureState {
  const env = process.env;
  const answerKey = () => (env.DEVRELAY_ANSWER_API_KEY ? undefined : '組織共通の API キーが未設定');
  const orgNote = 'あなたの組織の設定を反映';
  switch (id) {
    case 'handover': return onOff(isThreadHandoverEnabled(env.DEVRELAY_THREAD_HANDOVER));
    case 'thread-title': return onOff(isThreadAutoTitleEnabled(env.DEVRELAY_THREAD_AUTO_TITLE), answerKey());
    case 'thread-badge': return onOff(isThreadStateBadgeEnabled(env.DEVRELAY_THREAD_STATE_BADGE));
    case 'pulse': return onOff(isConversationRailEnabled(env.DEVRELAY_CONVERSATION_RAIL));
    case 'model-pin': return onOff(true, isProjectModelEnabled(env.DEVRELAY_PROJECT_MODEL) ? undefined : '固定は OFF');
    case 'reply-summary': return onOff(isReplySummaryEnabled(env.DEVRELAY_REPLY_SUMMARY), 'プロジェクトごとに ON/OFF');
    case 'response-share': return onOff(org.responseShare, orgNote);
    case 'knowledge-search': return onOff(isKnowledgeEnabled(env.DEVRELAY_KNOWLEDGE));
    case 'knowledge-answer': return onOff(isKnowledgeEnabled(env.DEVRELAY_KNOWLEDGE) && isKnowledgeAnswerEnabled(env.DEVRELAY_KNOWLEDGE_ANSWER), answerKey());
    case 'cross-team': return onOff(org.crossTeam, orgNote);
    case 'cross-team-publish': return onOff(org.crossTeam && org.crossTeamPublish, orgNote);
    case 'shared-investigation': return onOff(org.sharedInvestigation, orgNote);
    case 'usage':
    case 'usage-case':
    case 'signage': return onOff(isUsageEnabled(env.DEVRELAY_USAGE));
    case 'discord': return onOff(!!env.DISCORD_BOT_TOKEN, env.DISCORD_BOT_TOKEN ? undefined : '環境変数のトークンなし（個人設定のトークンは別）');
    case 'telegram': return onOff(!!env.TELEGRAM_BOT_TOKEN, env.TELEGRAM_BOT_TOKEN ? undefined : '環境変数のトークンなし（個人設定のトークンは別）');
    case 'line': return onOff(false, '未実装');
    case 'mcp-ask': return onOff(isMcpAskEnabled(env.DEVRELAY_MCP_ASK));
    case 'mcp-plans': return onOff(isPendingPlansEnabled(env.DEVRELAY_MCP_PENDING_PLANS));
    case 'mcp-threads': return onOff(isThreadContinueEnabled(env.DEVRELAY_MCP_THREAD_CONTINUE));
    case 'backlog': return onOff(isBacklogEnabled(env.DEVRELAY_BACKLOG));
    case 'push-mobile': return onOff(!!env.FIREBASE_SERVICE_ACCOUNT_PATH);
    case 'push-web': return onOff(!!env.VAPID_PUBLIC_KEY);
    case 'testflight': return onOff(isTestflightEnabled(env.DEVRELAY_TESTFLIGHT));
    case 'portal': return onOff(isPortalEnabled(env.DEVRELAY_PORTAL), env.DEVRELAY_PORTAL_DIR ? undefined : '資料フォルダ未設定');
    default: return { status: 'always' };
  }
}

/** 全機能に利用状況と状態を付けて返す。指標の取得に失敗しても一覧は返す */
export async function collectFeatureInventory(viewerUserId: string) {
  const org = computeEffectiveOrgFeatures(await resolveOrgFeatureDefaults(viewerUserId), process.env);
  return Promise.all(
    FEATURE_CATALOG.map(async (feature) => {
      let usage: FeatureUsage | null = null;
      let usageError = false;
      try {
        usage = (await USAGE_METRICS[feature.id]?.()) ?? null;
      } catch (err) {
        usageError = true;
        console.warn(`⚠️ feature usage failed (${feature.id}):`, (err as Error).message);
      }
      return { ...feature, usage, usageError, state: decideState(feature.id, org) };
    }),
  );
}
