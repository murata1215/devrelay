/**
 * DevRelay MCP ツール定義
 *
 * 既存の API/関数への薄いアダプタとして 6 ツールを定義。
 * 各ツールは既存の Prisma クエリや agent-manager 関数を呼び出すだけ。
 */

import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { prisma } from '../db/client.js';
import {
  getConnectedAgents,
  sendPromptToAgent,
  execConversation,
  isAgentOutdated,
  startSession as startAgentSession,
  clearAgentRestarted,
  cancelAiProcess,
  agentHasCapability,
  isAgentRestarted,
} from '../services/agent-manager.js';
import {
  createSession,
  startProgressTracking,
  addParticipant,
  getActiveProgressForChatId,
  touchSessionActivity,
  stopProgressTracking,
  resolveScopeOptionsForSession,
  getProgressTrackerAgeMs,
} from '../services/session-manager.js';
import { deriveThreadTitle } from '../services/thread-title.js';
import { checkCommandPermission } from '../services/org-control.js';
import { buildApprovalExecPrompt } from './approval-prompt.js';
import { resolvePermissionPolicy } from '../services/permission-policy.js';
import { fenceHumanText, neutralizeHumanInputTag, validateHumanTextLength } from '../services/human-text-fence.js';
import {
  ATTACHMENT_MAX_FILE_SIZE,
  ATTACHMENT_MAX_TOTAL_SIZE,
  ATTACHMENT_MAX_COUNT,
  ALLOWED_ATTACHMENT_MIME_TYPES,
  validateAttachments,
} from '../services/attachment-validation.js';
import { processMessageFilesEmbedding } from '../services/embedding-service.js';
import { evaluateApproveGuard, decideClaimResult, buildClaimReleaseWhere, buildExecMessageRollbackWhere, buildTurnId } from '../services/submission-guard.js';
import { normalizeStopReason, isStopReasonTruncated, applyStopReasonMark } from '../services/stop-reason.js';
import { truncateOnLineBoundary, CONVERSATION_MAX_CONTENT_LENGTH, BUILD_STATUS_TAIL_LENGTH } from '../services/content-truncate.js';
import { sanitizeAiAnswer, isMcpAnswerRawMode } from '../services/progress-markers.js';
import { tChat, DEFAULT_CHAT_LANGUAGE } from '@devrelay/shared';
import {
  SESSION_KIND_QUESTION,
  ASK_QUESTION_MAX_LENGTH,
  ASK_RATE_WINDOW_MS,
  ASK_ANSWER_TIMEOUT_MS,
  decideEffectiveAskReadOnlyEnforcement,
  buildAskPromptPrefix,
  pickInflightAskSession,
  decideAskRateLimit,
  deriveAskState,
  decideCancel,
  buildCancelClaimWhere,
  isMcpAskEnabled,
} from '../services/ask-guard.js';
import { isPlanGateCapabilityCheckEnabled } from '../services/cross-team-guard.js';
import { searchKnowledge, getKnowledgeThread, setThreadClassification } from '../services/knowledge-service.js';
import { isKnowledgeEnabled } from '../services/knowledge-rank.js';
import { answerKnowledge, type AnswerSink, type KnowledgeAnswerDoneResult } from '../services/knowledge-answer.js';
import { isKnowledgeAnswerEnabled, acquireAnswerSlot, releaseAnswerSlot, ANSWER_KEY_MISSING_MESSAGE } from '../services/knowledge-answer-rules.js';
import { answerGuardState } from '../services/knowledge-answer-slot.js';
import { resolveUserLanguage } from '../services/user-settings.js';
import { isOrgIsolationFixesEnabled } from '../services/org-isolation-guard.js';
import {
  isListProjectsRecentEnabled,
  normalizeListProjectsOptions,
  resolveProjectActivityAt,
  sortProjectsByRecency,
  normalizeSummaryText,
  ACTIVITY_SUMMARY_MAX_LENGTH,
} from '../services/project-recency.js';
import { buildEphemeralSessionIdExclusion, isEphemeralSessionId, excludeTaskSessions } from '../services/thread-scope.js';
import { buildEmptyEndedThreadExclusion, isHideEmptyEndedEnabled } from '../services/thread-list-filter.js';
import { isWhoamiEnabled, buildWhoamiPayload, type WhoamiIdentity } from '../services/whoami-rules.js';
import {
  isPendingPlansEnabled,
  decidePendingPlanTarget,
  resolvePlanSource,
  summarizeForList,
  clampPendingPlansLimit,
  usesInteractiveRoute,
} from '../services/pending-plan-rules.js';
import {
  isThreadContinueEnabled,
  decideThreadWrite,
  deriveThreadTurnState,
  clampThreadListLimit,
  acquireThreadWriteLock,
  releaseThreadWriteLock,
  QUESTION_NO_PLAN_MARKER_LINE,
} from '../services/thread-continue-rules.js';
import { decideSessionReactivation } from '../services/thread-reestablish.js';
import { inFlightTurns } from '../services/in-flight-turns.js';
import { resolveRunning, resolveRunningDisplayTtlMs } from '../services/thread-activity.js';
import { getReviewRunPhase } from '../services/review-run-state.js';
import { approveInteractivePlan, rejectInteractivePlan } from '../services/interactive-plan-approval.js';
import crypto from 'crypto';

/**
 * #334: 人間入力テキストの長さ上限（string.length = UTF-16 コードユニット数基準）。
 * 超過時は切り詰めず明示エラーで拒否する（静かなフォールバック禁止、#325）。
 */
const SUBMIT_INSTRUCTION_MAX_LENGTH = 20000;
const APPROVAL_NOTE_MAX_LENGTH = 2000;

/**
 * MCP サーバーにツールを登録する
 *
 * @param server McpServer インスタンス
 * @param userId 認証済みユーザー ID
 * @param authInfo 認証方式（whoami ツール用。省略時は 'session' 扱い）
 */
export function registerMcpTools(server: McpServer, userId: string, authInfo?: WhoamiIdentity) {

  // ============================================================
  // 参照系ツール（readOnlyHint: true）
  // ============================================================

  /**
   * whoami — このトークンの持ち主と認証方式を返す（2026-12-21）
   *
   * PAT でもログイントークンでも同じ形で返す。返す項目は buildWhoamiPayload が固定
   * （id/name/email と auth.method/tokenName/tokenId のみ。トークン値・ハッシュは返さない）。
   * キルスイッチ `DEVRELAY_WHOAMI`（既定 ON、'0' で未登録）。REST `GET /api/auth/whoami` と同一ロジック。
   */
  if (isWhoamiEnabled(process.env.DEVRELAY_WHOAMI)) {
    server.tool(
      'whoami',
      'Return who this connection is authenticated as: the owner of the token (user id, display name, email) and the auth method ("pat" or "session"). ' +
      'Use this to confirm which user a token belongs to. It never returns the token itself.',
      {},
      { readOnlyHint: true },
      async () => {
        const user = await prisma.user.findUnique({
          where: { id: userId },
          select: { id: true, name: true, email: true },
        });
        if (!user) {
          return { content: [{ type: 'text' as const, text: 'User not found' }], isError: true };
        }
        const payload = buildWhoamiPayload(user, authInfo ?? { method: 'session' });
        return { content: [{ type: 'text' as const, text: JSON.stringify(payload, null, 2) }] };
      },
    );
  }

  /**
   * list_projects — ユーザーのプロジェクト一覧を取得
   *
   * `sortBy:'recent'`（既定は従来どおり名前順）を指定すると、各プロジェクトの
   * 最終アクティビティ時刻（`lastActivityAt`、最後の指示/質問送信またはビルド完了の新しい方）
   * で新しい順に並べ、`lastActivityAt` / `lastThreadTitle` / `lastBuildSummary` / `lastThreadId`
   * を追加で返す（MCP list_projects 最近使った順サイクル、2026-12-06）。
   * キルスイッチ `DEVRELAY_MCP_LIST_RECENT`（既定 ON）。
   * `sortBy` 省略時・OFF 時は返却 JSON のキー構成まで含めて従来と完全に同一。
   */
  server.tool(
    'list_projects',
    'List all projects the user has access to. Use this when the user wants to know which projects are available or when the target project for an instruction is unclear. ' +
    'By default projects are sorted alphabetically by name. Pass sortBy:"recent" to instead get the most recently used projects first — ' +
    'each project then also carries lastActivityAt (ISO timestamp of the last instruction/question sent or build completed, whichever is newer), ' +
    'lastThreadTitle (the most recent thread\'s title, if any), lastBuildSummary (the most recent build\'s summary, if any), and lastThreadId ' +
    '(pass this to get_conversation_history to resume reading that thread). Use sortBy:"recent" when the user wants to pick up where they left off.',
    {
      sortBy: z.enum(['name', 'recent']).optional().describe(
        'Sort order (default "name" = alphabetical, the legacy behavior). Use "recent" to get the most ' +
        'recently used projects first; each project then also carries lastActivityAt / lastThreadTitle / ' +
        'lastBuildSummary / lastThreadId — use this to resume what the user was just working on.'),
      limit: z.number().optional().describe(
        'Max projects to return (sortBy "recent": default 20, max 100; sortBy "name": all projects unless given).'),
    },
    async ({ sortBy: rawSortBy, limit: rawLimit }) => {
      const options = normalizeListProjectsOptions({
        sortBy: rawSortBy,
        limit: rawLimit,
        enabled: isListProjectsRecentEnabled(process.env.DEVRELAY_MCP_LIST_RECENT),
      });

      const connectedAgents = getConnectedAgents();

      if (options.sortBy === 'name') {
        // 従来挙動そのもの（キー構成・並び順は完全に不変）。limit が明示された場合のみ take を足す。
        const projects = await prisma.project.findMany({
          where: { deletedAt: null, machine: { userId, deletedAt: null } },
          include: {
            machine: { select: { id: true, name: true, displayName: true, lastSeenAt: true } },
          },
          orderBy: { name: 'asc' },
          ...(options.limit !== null ? { take: options.limit } : {}),
        });

        const result = projects.map(p => ({
          id: p.id,
          name: p.displayName || p.name,
          path: p.path,
          machine: (p as any).machine.displayName || (p as any).machine.name,
          machineId: p.machineId,
          online: connectedAgents.has(p.machineId),
          aiTool: p.defaultAi,
        }));

        return {
          content: [{ type: 'text' as const, text: JSON.stringify({ projects: result }, null, 2) }],
        };
      }

      // sortBy === 'recent'
      const projects = await prisma.project.findMany({
        where: { deletedAt: null, machine: { userId, deletedAt: null } },
        include: {
          machine: { select: { id: true, name: true, displayName: true, lastSeenAt: true } },
        },
        orderBy: { name: 'asc' },
      });
      const ids = projects.map(p => p.id);

      // 最終アクティビティ時刻: Session.lastActiveAt / startedAt の最大値（プロジェクト単位）。
      // 一時セッション（teamexec_/crossquery_/askdesc_/raw_）は LIMIT の手前（この集約の where）で
      // 除外する（取得後 filter は欠落バグになる、thread-scope.ts の不変条件）。
      const grouped = ids.length === 0 ? [] : await prisma.session.groupBy({
        by: ['projectId'],
        where: { projectId: { in: ids }, userId, ...buildEphemeralSessionIdExclusion() },
        _max: { lastActiveAt: true, startedAt: true },
      });
      const activityByProjectId = new Map<string, number | null>();
      for (const row of grouped) {
        activityByProjectId.set(row.projectId, resolveProjectActivityAt({
          maxLastActiveAtMs: row._max.lastActiveAt ? row._max.lastActiveAt.getTime() : null,
          maxStartedAtMs: row._max.startedAt ? row._max.startedAt.getTime() : null,
        }));
      }

      const withActivity = projects.map(p => ({
        project: p,
        activityAtMs: activityByProjectId.get(p.id) ?? null,
      }));
      const sorted = sortProjectsByRecency(
        withActivity.map(w => ({ ...w, name: w.project.displayName || w.project.name }))
      );
      const limited = options.limit !== null ? sorted.slice(0, options.limit) : sorted;
      const topIds = limited.map(w => w.project.id);

      // 直近スレッドの題名と sessionId（title > autoTitle、api.ts の表示優先順位と同じ）。
      // limit 後に絞って引くため、プロジェクトが何件あっても読む行数は limit 件に収まる。
      const threadRows = topIds.length === 0 ? [] : await prisma.session.findMany({
        where: { projectId: { in: topIds }, userId, ...buildEphemeralSessionIdExclusion() },
        orderBy: { lastActiveAt: { sort: 'desc', nulls: 'last' } },
        distinct: ['projectId'],
        select: { id: true, projectId: true, title: true, autoTitle: true },
      });
      const threadByProjectId = new Map(threadRows.map(t => [t.projectId, t]));

      // 最新ビルドの summary（N+1 回避、api.ts の /api/projects と同じ distinct パターン）。
      const latestBuilds = topIds.length === 0 ? [] : await prisma.buildLog.findMany({
        where: { projectId: { in: topIds }, userId },
        orderBy: { buildNumber: 'desc' },
        distinct: ['projectId'],
        select: { projectId: true, summary: true },
      });
      const buildByProjectId = new Map(latestBuilds.map(b => [b.projectId, b]));

      const result = limited.map(({ project: p, activityAtMs }) => {
        const thread = threadByProjectId.get(p.id);
        const build = buildByProjectId.get(p.id);
        return {
          id: p.id,
          name: p.displayName || p.name,
          path: p.path,
          machine: (p as any).machine.displayName || (p as any).machine.name,
          machineId: p.machineId,
          online: connectedAgents.has(p.machineId),
          aiTool: p.defaultAi,
          lastActivityAt: activityAtMs !== null ? new Date(activityAtMs).toISOString() : null,
          lastThreadTitle: thread
            ? normalizeSummaryText(thread.title || thread.autoTitle, ACTIVITY_SUMMARY_MAX_LENGTH)
            : null,
          lastBuildSummary: build ? normalizeSummaryText(build.summary, ACTIVITY_SUMMARY_MAX_LENGTH) : null,
          lastThreadId: thread ? thread.id : null,
        };
      });

      return {
        content: [{ type: 'text' as const, text: JSON.stringify({ projects: result }, null, 2) }],
      };
    }
  );

  /**
   * search_project_context — プロジェクトのビルド履歴と会話を検索
   */
  server.tool(
    'search_project_context',
    'Search a project\'s recent build summaries and conversation history. Use this when the user asks about the current state of a project, what was recently implemented, or to look up context before submitting an instruction. Use get_conversation_history for full conversation browsing.',
    { projectId: z.string().describe('The project ID to search'), query: z.string().describe('Search query (keyword or description of what to find)') },
    async ({ projectId, query }) => {
      // ビルドログ検索（最新10件の summary を返す）
      const builds = await prisma.buildLog.findMany({
        where: {
          session: { projectId, userId, ...excludeTaskSessions() },
        },
        select: { id: true, summary: true, createdAt: true },
        orderBy: { createdAt: 'desc' },
        take: 10,
      });

      // メッセージ検索（user + ai メッセージから query にマッチするものを検索）
      const messages = await prisma.message.findMany({
        where: {
          session: { projectId, userId, ...excludeTaskSessions() },
          role: { in: ['user', 'ai'] },
          content: { contains: query, mode: 'insensitive' },
        },
        select: {
          id: true, role: true, content: true, sessionId: true, createdAt: true,
          files: { select: { id: true } },
        },
        orderBy: { createdAt: 'desc' },
        take: 10,
      });

      const results = [
        ...builds.map(b => ({
          source: 'build' as const,
          ref: b.id,
          summary: b.summary.slice(0, 200),
          date: b.createdAt.toISOString(),
        })),
        ...messages.map(m => ({
          source: 'conversation' as const,
          ref: m.id,
          role: m.role,
          sessionId: m.sessionId,
          summary: m.content.slice(0, 200),
          date: m.createdAt.toISOString(),
          hasAttachments: m.files.length > 0,
        })),
      ];

      return {
        content: [{ type: 'text' as const, text: JSON.stringify({ results }, null, 2) }],
      };
    }
  );

  /**
   * get_conversation_history — プロジェクトの会話履歴を時系列で取得（#272）
   */
  server.tool(
    'get_conversation_history',
    'Get conversation messages for a project in chronological order. Use this to browse full conversation history, or to dive deeper into results from search_project_context. Supports pagination via before/after timestamps. Each message body is truncated to 2000 characters; by default the BEGINNING is kept. Set tail: true to keep the END instead — required for reading exec completion reports, where the commit hash and push result appear at the very end of the message. Truncation always lands on a line boundary. When a body was truncated, truncated is true and truncatedSide names the side that was REMOVED ("tail" = the end was dropped, "head" = the beginning was dropped). truncatedSide is absent when truncated is false.',
    {
      projectId: z.string().describe('The project ID'),
      limit: z.number().optional().describe('Number of messages to return (default 50, max 200)'),
      before: z.string().optional().describe('Return messages before this ISO timestamp (for backward pagination)'),
      after: z.string().optional().describe('Return messages after this ISO timestamp (for forward pagination)'),
      order: z.enum(['asc', 'desc']).optional().describe('Sort order by timestamp (default "asc")'),
      tail: z.boolean().optional().describe('Keep the END of each message body instead of the beginning when it exceeds the 2000-character limit (default false). Use true to read exec completion reports, where the commit hash and push result are at the end.'),
    },
    async ({ projectId, limit: rawLimit, before, after, order: rawOrder, tail: rawTail }) => {
      const limit = Math.min(Math.max(rawLimit ?? 50, 1), 200);
      const order = rawOrder ?? 'asc';
      const keepSide = rawTail === true ? 'tail' : 'head';

      // createdAt フィルタ構築
      const createdAtFilter: Record<string, Date> = {};
      if (before) createdAtFilter.lt = new Date(before);
      if (after) createdAtFilter.gt = new Date(after);

      const messages = await prisma.message.findMany({
        where: {
          session: { projectId, userId, ...excludeTaskSessions() },
          ...(Object.keys(createdAtFilter).length > 0 ? { createdAt: createdAtFilter } : {}),
        },
        select: {
          id: true,
          role: true,
          content: true,
          createdAt: true,
          sessionId: true,
          files: {
            select: { id: true, filename: true, mimeType: true, size: true, direction: true },
          },
        },
        orderBy: { createdAt: order },
        take: limit,
      });

      const result = {
        messages: messages.map(m => {
          const t = truncateOnLineBoundary(m.content, CONVERSATION_MAX_CONTENT_LENGTH, keepSide);
          return {
            id: m.id,
            role: m.role,
            content: t.content,
            truncated: t.truncated,
            ...(t.truncatedSide ? { truncatedSide: t.truncatedSide } : {}),
            timestamp: m.createdAt.toISOString(),
            sessionId: m.sessionId,
            attachments: m.files.map(f => ({
              id: f.id,
              filename: f.filename,
              mimeType: f.mimeType,
              size: f.size,
              direction: f.direction,
            })),
          };
        }),
        count: messages.length,
        hasMore: messages.length === limit,
      };

      return {
        content: [{ type: 'text' as const, text: JSON.stringify(result, null, 2) }],
      };
    }
  );

  /**
   * get_attachment — 添付ファイル（画像等）を取得（#273）
   * 画像は MCP ImageContent（base64）で返却、テキストは TextContent で返却
   */
  server.tool(
    'get_attachment',
    'Get an attachment file (image, text, etc.) by its ID. Use the attachment IDs from get_conversation_history results. Images are returned as base64-encoded image content blocks.',
    {
      attachmentId: z.string().describe('The attachment ID from get_conversation_history attachments'),
    },
    async ({ attachmentId }) => {
      const file = await prisma.messageFile.findUnique({
        where: { id: attachmentId },
        include: {
          message: {
            select: { session: { select: { userId: true } } },
          },
        },
      });

      if (!file || file.message.session.userId !== userId) {
        return {
          content: [{ type: 'text' as const, text: JSON.stringify({ error: 'Attachment not found' }) }],
          isError: true,
        };
      }

      /** 取得可能な最大ファイルサイズ（5MB） */
      const MAX_FILE_SIZE = 5 * 1024 * 1024;

      const meta = {
        id: file.id,
        filename: file.filename,
        mimeType: file.mimeType,
        size: file.size,
        direction: file.direction,
      };

      // サイズ上限チェック
      if (file.size > MAX_FILE_SIZE) {
        return {
          content: [{ type: 'text' as const, text: JSON.stringify({
            ...meta,
            error: `File too large (${(file.size / 1024 / 1024).toFixed(1)}MB). Maximum is ${MAX_FILE_SIZE / 1024 / 1024}MB.`,
          }) }],
        };
      }

      // 画像: MCP ImageContent で返却
      if (file.mimeType.startsWith('image/')) {
        return {
          content: [
            { type: 'text' as const, text: JSON.stringify(meta) },
            { type: 'image' as const, data: Buffer.from(file.content).toString('base64'), mimeType: file.mimeType },
          ],
        };
      }

      // テキスト: 文字列として返却
      if (file.mimeType.startsWith('text/')) {
        const textContent = Buffer.from(file.content).toString('utf-8');
        return {
          content: [
            { type: 'text' as const, text: JSON.stringify(meta) },
            { type: 'text' as const, text: textContent },
          ],
        };
      }

      // その他: base64 を JSON テキストとして返却
      return {
        content: [
          { type: 'text' as const, text: JSON.stringify({
            ...meta,
            data: Buffer.from(file.content).toString('base64'),
            encoding: 'base64',
          }) },
        ],
      };
    }
  );

  /**
   * get_plan — 投入済み指示のプランを取得
   *
   * submissionId (= sessionId) に紐づく DB の Message からプランを取得。
   * requestLatestPlanFile（machineId スコープ）は使わない — 別プロジェクトの
   * ゴーストプランを返す致命的なスコープバグがあった (#246 実機テストで発見)。
   * #375: requestLatestPlanFile 自体は projectPath スコープ化されたが、get_plan は
   * submissionId 単位の厳密性を保つため引き続き DB 経由のままとする。
   */
  server.tool(
    'get_plan',
    'Get the plan for a submitted instruction. Call this after submit_instruction to retrieve the AI-generated implementation plan. If status is "planning", wait a moment and call again.',
    { submissionId: z.string().describe('The submission ID returned by submit_instruction') },
    async ({ submissionId }) => {
      // submissionId の存在チェック
      const session = await prisma.session.findUnique({
        where: { id: submissionId },
        select: { id: true, userId: true },
      });

      if (!session || session.userId !== userId) {
        return { content: [{ type: 'text' as const, text: JSON.stringify({ status: 'not_found', error: 'Submission not found' }) }] };
      }

      // submissionId に紐づく最新の AI メッセージを取得
      const latestMessage = await prisma.message.findFirst({
        where: { sessionId: submissionId, role: 'ai' },
        orderBy: { createdAt: 'desc' },
      });

      if (latestMessage) {
        // 進捗表示行（📊 Rate Limit / 🔧 …を使用中... / ⏳ terminal-mode 心拍）を除去してから返す
        // （2026-09-26 サイクル: 音声クライアント等がそのまま読み上げてしまう問題への対処）。
        // summary は sanitize 後の文字列から切り出す（先頭バイトのズレを防ぐため）。
        // DEVRELAY_MCP_ANSWER_RAW=1 で従来どおり原文を返すキルスイッチ。
        const planMarkdown = isMcpAnswerRawMode(process.env)
          ? latestMessage.content
          : sanitizeAiAnswer(latestMessage.content);
        return {
          content: [{ type: 'text' as const, text: JSON.stringify({
            status: 'ready',
            summary: planMarkdown.slice(0, 500),
            planMarkdown,
            executable: true,
          }) }],
        };
      }

      // AI メッセージがまだない → プラン生成中
      return { content: [{ type: 'text' as const, text: JSON.stringify({ status: 'planning', message: 'Plan is being generated. Please wait and try again.' }) }] };
    }
  );

  /**
   * get_build_status — Exec の進捗・結果を取得
   */
  server.tool(
    'get_build_status',
    'Check the progress and result of an approved implementation. Call this ONLY AFTER approve_implementation has returned — do not call it in parallel with approve_implementation, since a race can make an already-approved submission look unapproved. Poll periodically until done is true. summary is a short AI-generated description (max 200 chars) and does NOT contain the commit hash or push result. To confirm completion details, read tail — the last 1500 characters of the latest AI message, cut on a line boundary, which is where the commit hash and push result appear. tail is absent when no AI output exists yet. The response always includes approved (boolean) and, once approved, approvedAt (ISO timestamp) so you can distinguish "not approved yet" (phase: plan) from "approved and starting" (phase: exec).',
    { submissionId: z.string().describe('The submission ID') },
    async ({ submissionId }) => {
      // 承認状態を取得（#380/core#376 で導入された Session.approvedAt）。
      // 2026-09-09 調査サイクル: 未承認と「承認直後・exec 開始直前」がどちらも
      // phase:'queued' に潰れていたため、呼び出し側モデルが「承認が受理されていない」と
      // 誤読する事象があった。approvedAt を応答へ明示することでこの混同を解消する。
      // サイクルO1 段階0（doc/org-isolation-survey.md 3-B #1）: userId チェックが抜けていた
      // 既存の穴。他 11 ツール（get_plan 等）と同じく session.userId !== userId を見る。
      // 他人のセッションは「見つからない」場合と同一文言にして存在の漏洩を防ぐ
      // （キルスイッチ OFF のときは従来どおり所有者チェックをしない）。
      const session = await prisma.session.findUnique({
        where: { id: submissionId },
        select: { userId: true, approvedAt: true },
      });
      const notOwned = isOrgIsolationFixesEnabled(process.env.DEVRELAY_ORG_ISOLATION_FIXES) && !!session && session.userId !== userId;
      if (notOwned) {
        console.warn(`⚠️ [MCP] get_build_status: not owned (submissionId=${submissionId.substring(0, 8)}..., userId=${userId.substring(0, 8)}...)`);
      }
      const effectiveSession = notOwned ? null : session;
      if (effectiveSession?.approvedAt == null) {
        return {
          content: [{ type: 'text' as const, text: JSON.stringify({
            phase: 'plan',
            approved: false,
            message: effectiveSession
              ? 'Not approved yet. Call approve_implementation first (and wait for it to return).'
              : 'Submission not found. Call submit_instruction first.',
            done: false,
          }) }],
        };
      }
      const approvedAt = effectiveSession.approvedAt.toISOString();

      // exec メッセージの最新タイムスタンプを取得（approve_implementation が保存する）
      // exec 以前の BuildLog / AI メッセージ（plan フェーズ）を除外するための基準点
      const execMessage = await prisma.message.findFirst({
        where: { sessionId: submissionId, role: 'user', content: 'exec' },
        orderBy: { createdAt: 'desc' },
      });
      const execTimestamp = execMessage?.createdAt;

      // #380: BuildLog 分岐でも tail を返すため、latestMsg の取得を BuildLog 検索より前に移動。
      // 参照するのは content のみなので select で絞る（旧コードは全カラム＋usageData を無駄に取得していた）。
      const latestMsg = await prisma.message.findFirst({
        where: {
          sessionId: submissionId,
          role: 'ai',
          ...(execTimestamp ? { createdAt: { gt: execTimestamp } } : {}),
        },
        select: { content: true },
        orderBy: { createdAt: 'desc' },
      });
      const tail = latestMsg?.content
        ? truncateOnLineBoundary(latestMsg.content, BUILD_STATUS_TAIL_LENGTH, 'tail').content
        : undefined;

      // submissionId = sessionId として BuildLog を検索（exec 以降に限定）
      const buildLog = await prisma.buildLog.findFirst({
        where: {
          sessionId: submissionId,
          ...(execTimestamp ? { createdAt: { gt: execTimestamp } } : {}),
        },
        orderBy: { createdAt: 'desc' },
      });

      if (buildLog) {
        // #377: stopReason は BuildLog に実値があるのでそのまま使う（未指定は 'success' 正規化）
        const sr = normalizeStopReason(buildLog.stopReason ?? undefined);
        const truncated = isStopReasonTruncated(sr);
        const mark = truncated ? tChat(DEFAULT_CHAT_LANGUAGE, 'buildStatus.truncatedMark', { stopReason: sr }) : '';
        return {
          content: [{ type: 'text' as const, text: JSON.stringify({
            phase: 'done',
            approved: true,
            approvedAt,
            buildId: buildLog.id,
            summary: applyStopReasonMark(buildLog.summary || 'Build completed', mark),
            done: true,
            truncated,
            stopReason: sr,
            ...(tail !== undefined ? { tail } : {}),
          }) }],
        };
      }

      // BuildLog がまだない → 進行中かチェック
      // MCP 用の chatId で進捗を検索
      const mcpChatId = `mcp:${userId}:${submissionId}`;
      const progress = getActiveProgressForChatId(mcpChatId);

      if (progress) {
        // 進行中: DB の最新メッセージがあればそちらを優先（progress tracker より正確）
        const summary = latestMsg
          ? latestMsg.content.slice(0, 500)
          : progress.output.slice(0, 500);
        const progressTail = latestMsg?.content
          ? tail
          : truncateOnLineBoundary(progress.output, BUILD_STATUS_TAIL_LENGTH, 'tail').content;
        return {
          content: [{ type: 'text' as const, text: JSON.stringify({
            phase: 'exec',
            approved: true,
            approvedAt,
            progressSummary: summary,
            elapsedSeconds: progress.elapsed,
            done: false,
            ...(progressTail !== undefined ? { tail: progressTail } : {}),
          }) }],
        };
      }

      // 進行中トラッカーがない + exec 後の AI メッセージがある → exec 完了
      // #377: この分岐は BuildLog が存在しない場合のフォールバック（isExec フラグ欠落や
      // BuildLog 作成失敗など）であり、Message には stopReason を保存していないため実際の
      // 打ち切り有無を判定できない。打ち切りのある exec は agent-manager.ts 側のゲート緩和により
      // 必ず上の BuildLog 分岐で拾われるようになったため、ここに到達するのは通常 stopReason='success'
      // 相当のケースのみ（既知の限界として明示的にハードコードする。devlog に記載）。
      if (latestMsg) {
        return {
          content: [{ type: 'text' as const, text: JSON.stringify({
            phase: 'done',
            approved: true,
            approvedAt,
            summary: latestMsg.content.slice(0, 500),
            done: true,
            truncated: false,
            stopReason: 'success',
            ...(tail !== undefined ? { tail } : {}),
          }) }],
        };
      }

      // exec メッセージがあるのに結果がない → exec 進行中（queued）
      if (execTimestamp) {
        return {
          content: [{ type: 'text' as const, text: JSON.stringify({
            phase: 'exec',
            approved: true,
            approvedAt,
            message: 'Execution is in progress. Please wait and try again.',
            done: false,
          }) }],
        };
      }

      return {
        content: [{ type: 'text' as const, text: JSON.stringify({
          phase: 'queued',
          approved: true,
          approvedAt,
          message: 'Build is queued or in progress. Please wait and try again.',
          done: false,
        }) }],
      };
    }
  );

  // ============================================================
  // MCP 承認待ちプランサイクル（2026-12-21）: list_pending_plans（参照系）。
  // approve_plan / reject_plan は承認系セクション（approve_implementation の直後）にある。
  // キルスイッチ DEVRELAY_MCP_PENDING_PLANS（既定 ON、'0' で3ツールとも未登録＋承認待ちの記録も停止）。
  // ============================================================
  if (isPendingPlansEnabled(process.env.DEVRELAY_MCP_PENDING_PLANS)) {
    /**
     * list_pending_plans — PAT の持ち主が持つ全プロジェクト・全スレッド（WebUI 発を含む）の承認待ちプラン一覧
     */
    server.tool(
      'list_pending_plans',
      'List plans that are waiting for approval across ALL of the user\'s projects and threads, including threads started in the WebUI/Discord/Telegram (not only ones created by submit_instruction). ' +
      'Each item has planId and sessionId (pass either one to approve_plan / reject_plan; sessionId is also the submissionId for get_plan / get_build_status), ' +
      'projectName, instructionSummary, planSummary, createdAt, and source ("web" | "discord" | "telegram" | "line" | "mcp"). ' +
      'approvable=false items carry blockedReason (e.g. agent offline). Only the caller\'s own plans are listed. ' +
      'Use get_plan(sessionId) to read a full plan before approving.',
      {
        projectId: z.string().optional().describe('Only list plans of this project'),
        limit: z.number().optional().describe('Max items (default 20, max 100)'),
      },
      { readOnlyHint: true },
      async ({ projectId, limit: rawLimit }) => {
        const limit = clampPendingPlansLimit(rawLimit);
        const sessions = await prisma.session.findMany({
          where: {
            userId,
            kind: null,
            cancelledAt: null,
            ...buildEphemeralSessionIdExclusion(),
            ...(projectId ? { projectId } : {}),
            project: { deletedAt: null },
            machine: { deletedAt: null },
            OR: [
              { origin: { not: 'mcp' }, pendingPlanMessageId: { not: null } },
              { origin: 'mcp', approvedAt: null, messages: { some: { role: 'ai' } } },
              // MCP スレッド続き書き込みサイクル: 承認・実行済みの MCP 発スレッドに追記して出た新しいプラン
              { origin: 'mcp', approvedAt: { not: null }, pendingPlanMessageId: { not: null } },
            ],
          },
          include: {
            project: { select: { name: true, displayName: true } },
            machine: { select: { name: true, displayName: true } },
          },
          orderBy: [
            { pendingPlanAt: { sort: 'desc', nulls: 'last' } },
            { lastActiveAt: { sort: 'desc', nulls: 'last' } },
          ],
          take: limit,
        });

        const connected = getConnectedAgents();
        const plans = (await Promise.all(sessions.map(async (sess) => {
          // 承認対象のプラン（AI Message）: 通常スレッドは記録済みの id、MCP 発は最新の AI Message
          const planMessage = !usesInteractiveRoute(sess)
            ? await prisma.message.findFirst({
                where: { sessionId: sess.id, role: 'ai' },
                orderBy: { createdAt: 'desc' },
                select: { id: true, content: true, createdAt: true },
              })
            : await prisma.message.findUnique({
                where: { id: sess.pendingPlanMessageId! },
                select: { id: true, content: true, createdAt: true },
              });
          if (!planMessage) return null;
          // 指示: プランより前の最後の人間発言（exec/reject の記録行は除く）
          const instruction = await prisma.message.findFirst({
            where: {
              sessionId: sess.id,
              role: 'user',
              createdAt: { lt: planMessage.createdAt },
              NOT: [{ content: 'exec' }, { content: { startsWith: '[reject]' } }, { content: { startsWith: '[exec]' } }],
            },
            orderBy: { createdAt: 'desc' },
            select: { content: true, platform: true },
          });

          const decision = decidePendingPlanTarget({
            session: sess,
            requestedUserId: userId,
            sessionId: sess.id,
            latestAiMessageId: planMessage.id,
            needsResumeId: true,
          });
          let blockedReason: string | null = null;
          if (!decision.ok) blockedReason = decision.message;
          else if (!connected.has(sess.machineId)) blockedReason = 'Agent is offline';
          else if (isAgentOutdated(sess.machineId)) blockedReason = 'Agent needs update. Send "u" command first.';

          const planText = isMcpAnswerRawMode(process.env) ? planMessage.content : sanitizeAiAnswer(planMessage.content);
          return {
            planId: planMessage.id,
            sessionId: sess.id,
            submissionId: sess.id,
            projectId: sess.projectId,
            projectName: sess.project.displayName || sess.project.name,
            machine: sess.machine.displayName || sess.machine.name,
            threadTitle: sess.title || sess.autoTitle || null,
            instructionSummary: summarizeForList(instruction?.content, 200),
            planSummary: summarizeForList(planText, 300),
            createdAt: planMessage.createdAt.toISOString(),
            source: resolvePlanSource({ origin: sess.origin, instructionPlatform: instruction?.platform }),
            approvable: blockedReason === null,
            blockedReason,
          };
        }))).filter((x): x is NonNullable<typeof x> => x !== null);

        return { content: [{ type: 'text' as const, text: JSON.stringify({ plans, count: plans.length }, null, 2) }] };
      }
    );
  }

  // ============================================================
  // 高辻ナレッジ サイクル1/2: search_knowledge（会話ターンのハイブリッド検索）/
  // get_knowledge_thread（他人のスレッドを可視判定つきで読む）
  // ============================================================
  if (isKnowledgeEnabled(process.env.DEVRELAY_KNOWLEDGE)) {
    /**
     * search_knowledge — 会話ターン（指示/質問＋AI 応答）をキーワード＋ベクトルのハイブリッドで検索
     * サイクル2: 既定で同じ組織の可視判定を通る他人の会話も検索対象になる（scope='all'）。
     */
    server.tool(
      'search_knowledge',
      'Search the user\'s accumulated knowledge — past AI conversations (instructions, plans, ' +
      'implementation reports, research Q&A) by keyword and by meaning (hybrid). By default (scope ' +
      '"all") this includes the user\'s own conversations across ALL their projects, plus other ' +
      'organization members\' conversations that are visible under the numeric classification system ' +
      '(level 0-10 + named compartments) — see the viewer field in the response for your own ' +
      'readLevel/compartments. Use this to find how/why something was built, what was investigated ' +
      'before, or prior decisions, before submitting a new instruction. Results are conversation turns; ' +
      'for your OWN turns use get_conversation_history(projectId, after/before around occurredAt) to ' +
      'read the full thread; for OTHER members\' turns (isOwn:false) use ' +
      'get_knowledge_thread(sessionId) instead (reading another member\'s thread is audit-logged). ' +
      'For recent build summaries of ONE project use search_project_context instead.',
      {
        query: z.string().describe('Search query (keyword or natural-language description of what to find)'),
        mode: z.enum(['hybrid', 'keyword', 'vector']).optional().describe(
          'Search mode (default "hybrid"). "keyword" is substring match only. "vector" is semantic-only ' +
          'and requires an OpenAI API key to be configured (errors if not). "hybrid" combines both and ' +
          'gracefully degrades to keyword-only (with coverage.vector=false) if no key is configured.'
        ),
        projectId: z.string().optional().describe('Limit results to one project (default: search across all the user\'s projects)'),
        kind: z.enum(['instruction', 'question', 'all']).optional().describe(
          'Filter by turn kind: "instruction" (regular submit_instruction turns), "question" (ask_project turns), or "all" (default).'
        ),
        since: z.string().optional().describe('Only include turns at or after this ISO timestamp'),
        until: z.string().optional().describe('Only include turns at or before this ISO timestamp'),
        limit: z.number().optional().describe('Max results to return (default 10, max 30)'),
        scope: z.enum(['all', 'mine']).optional().describe(
          'Search scope (default "all"): "all" includes other organization members\' visible ' +
          'conversations; "mine" restricts to only the caller\'s own conversations.'
        ),
        compartment: z.string().optional().describe('Limit results to this named compartment (project/case name) only.'),
        maxLevel: z.number().optional().describe('Limit results to this classification level or lower (0-10).'),
      },
      async ({ query, mode, projectId, kind, since, until, limit, scope, compartment, maxLevel }) => {
        const result = await searchKnowledge({ userId, query, mode, projectId, kind, since, until, limit, scope, compartment, maxLevel });
        if (!result.ok) {
          return { content: [{ type: 'text' as const, text: JSON.stringify({ error: result.error }) }], isError: true };
        }
        return {
          content: [{ type: 'text' as const, text: JSON.stringify({
            viewer: result.viewer,
            query: result.query,
            mode: result.mode,
            coverage: result.coverage,
            total: result.total,
            results: result.results,
            ...(result.results.length > 0
              ? { hint: 'For your own turns (isOwn:true), call get_conversation_history(projectId, after/before around occurredAt, limit=50) to read the full thread. For other members\' turns (isOwn:false), call get_knowledge_thread(sessionId) instead (audit-logged).' }
              : {}),
          }, null, 2) }],
        };
      }
    );

    // ============================================================
    // 高辻ナレッジ サイクル4.5: ask_knowledge（出典つきの回答を 1 回で得る。D6）
    // ============================================================
    if (isKnowledgeAnswerEnabled(process.env.DEVRELAY_KNOWLEDGE_ANSWER)) {
      /**
       * ask_knowledge — search_knowledge のヒット一覧ではなく、LLM が合成した出典つきの回答を返す
       * （非ストリーミング。完成形を 1 回で返す）。REST `/api/knowledge/answer` と同じ
       * `answerKnowledge`（鍵・流量制御・監査も共通、D6/D7/D8）を呼ぶ。`history`/`knownSources` を
       * 渡すと会話として続けられる（サイクル4.5 D1〜D3）。
       */
      server.tool(
        'ask_knowledge',
        'Ask the knowledge base a question and get a cited answer synthesized from the user\'s past AI ' +
        'conversations (hybrid search + LLM). Use this for how/why/when questions about prior work; use ' +
        'search_knowledge instead when you want the raw hits. To continue the conversation with a ' +
        'follow-up question, pass `history` (the prior Q/A turns) AND `knownSources` set to the exact ' +
        '`sources` array this tool returned last time (pass it back verbatim) — this keeps citation ' +
        'numbers [n] stable across turns. If you omit `knownSources` and only pass `history`, citation ' +
        'numbers restart at 1 on this call and will no longer match the [n] used in the history answers.',
        {
          question: z.string().describe('The question, in natural language (max 1000 characters)'),
          scope: z.enum(['all', 'mine']).optional().describe(
            'Search scope (default "all"): "all" includes other organization members\' visible conversations; "mine" restricts to the caller\'s own.'
          ),
          projectId: z.string().optional().describe('Limit to one project (default: search across all the user\'s projects)'),
          kind: z.enum(['instruction', 'question', 'all']).optional().describe('Filter by turn kind (default "all")'),
          compartment: z.string().optional().describe('Limit to this named compartment (project/case name) only'),
          maxLevel: z.number().optional().describe('Limit to this classification level or lower (0-10)'),
          since: z.string().optional().describe('Only include turns at or after this ISO timestamp'),
          until: z.string().optional().describe('Only include turns at or before this ISO timestamp'),
          history: z.array(z.object({
            question: z.string(),
            answer: z.string(),
          })).optional().describe(
            'Prior Q/A turns of this conversation, oldest first. Only the last 6 are used; each question ' +
            'is truncated to 1000 characters and each answer to 1500 characters server-side.'
          ),
          knownSources: z.array(z.object({
            sourceType: z.string(),
            sourceId: z.string(),
            sessionId: z.string(),
            ref: z.number(),
          })).optional().describe(
            'The `sources` array returned by a previous ask_knowledge call in this conversation — pass it ' +
            'back verbatim (extra fields are ignored) so citation numbers [n] stay stable across turns.'
          ),
        },
        async ({ question, scope, projectId, kind, compartment, maxLevel, since, until, history, knownSources }) => {
          const answerId = crypto.randomUUID();
          const rateDecision = acquireAnswerSlot(answerGuardState, { userId, answerId, nowMs: Date.now() });
          if (!rateDecision.ok) {
            return {
              content: [{ type: 'text' as const, text: JSON.stringify({
                error: rateDecision.reason,
                ...(rateDecision.reason !== 'answerBusy' ? { retryAfterSec: rateDecision.retryAfterSec } : {}),
              }) }],
              isError: true,
            };
          }

          try {
            const language = await resolveUserLanguage(userId);
            let doneResult: KnowledgeAnswerDoneResult | null = null;
            let errorMessage: string | null = null;
            const sink: AnswerSink = {
              delta: () => {},
              done: (result) => { doneResult = result; },
              error: (message) => { errorMessage = message; },
            };

            await answerKnowledge(
              { userId, answerId, question, language, scope, projectId, kind, compartment, maxLevel, since, until, history, knownSources },
              sink
            );

            if (!doneResult) {
              const message: string = errorMessage || 'Unknown error';
              return {
                content: [{ type: 'text' as const, text: JSON.stringify({
                  error: message,
                  ...(message === ANSWER_KEY_MISSING_MESSAGE ? { hint: 'DEVRELAY_ANSWER_API_KEY is not configured on the server.' } : {}),
                }) }],
                isError: true,
              };
            }

            const result = doneResult as KnowledgeAnswerDoneResult;
            return {
              content: [{ type: 'text' as const, text: JSON.stringify({
                question,
                answer: result.answer,
                sources: result.sources.map((s) => ({
                  ref: s.ref,
                  sourceType: s.sourceType,
                  sourceId: s.aiMessageId,
                  sessionId: s.sessionId,
                  aiMessageId: s.aiMessageId,
                  title: s.title,
                  projectId: s.projectId,
                  projectName: s.projectName,
                  ownerName: s.ownerName,
                  isOwn: s.isOwn,
                  occurredAt: s.occurredAt,
                  level: s.level,
                  compartment: s.compartment,
                })),
                usage: result.usage,
                model: result.model,
                audited: result.audited,
                context: result.context,
                hint: 'For the full text of a source, call get_knowledge_thread(sessionId). To continue this ' +
                  'conversation, call ask_knowledge again with `history` set to this turn\'s {question, answer} ' +
                  'appended to the previous history, and `knownSources` set to this response\'s `sources` array ' +
                  '(pass it back verbatim) so citation numbers stay stable.',
              }, null, 2) }],
            };
          } finally {
            releaseAnswerSlot(answerGuardState, userId);
          }
        }
      );
    }

    /**
     * get_knowledge_thread — 高辻ナレッジ サイクル2: 他人のスレッドを可視判定つきで 1 件読む。
     * 不可視・不存在のどちらも同一文言を返す（存在の有無を漏らさない）。他人のスレッドを
     * 読んだ場合は監査ログ（SupervisionAuditLog）に記録される。添付ファイルは返さない
     * （`get_attachment` が自分スコープのままのため非スコープ）。
     */
    server.tool(
      'get_knowledge_thread',
      'Read one full conversation thread by sessionId, as surfaced by search_knowledge. Works for ' +
      'your own threads AND other organization members\' threads that are visible to you under the ' +
      'classification system (reading another member\'s thread is audit-logged in SupervisionAuditLog). ' +
      'Returns a "Thread not found or not visible" error for both nonexistent and invisible sessions ' +
      '(this tool never reveals which case applies). Does not include attachments — use ' +
      'get_conversation_history/get_attachment for your own threads\' attachments.',
      {
        sessionId: z.string().describe('The session ID (thread) to read, e.g. from a search_knowledge result'),
        limit: z.number().optional().describe('Number of messages to return (default 50, max 200)'),
        before: z.string().optional().describe('Return messages before this ISO timestamp (for backward pagination)'),
        after: z.string().optional().describe('Return messages after this ISO timestamp (for forward pagination)'),
        tail: z.boolean().optional().describe('Keep the END of each message body instead of the beginning when it exceeds the 2000-character limit (default false).'),
      },
      async ({ sessionId, limit, before, after, tail }) => {
        const result = await getKnowledgeThread({ viewerUserId: userId, sessionId, limit, before, after, tail });
        if (!result.ok) {
          return { content: [{ type: 'text' as const, text: JSON.stringify({ error: result.error }) }], isError: true };
        }
        const { ok: _ok, ...body } = result;
        return {
          content: [{ type: 'text' as const, text: JSON.stringify(body, null, 2) }],
        };
      }
    );
  }

  // ============================================================
  // 書き込み系ツール（readOnlyHint なし → ホストが確認）
  // ============================================================

  /**
   * submit_instruction — 指示を投入して Plan フェーズを開始
   */
  server.tool(
    'submit_instruction',
    'Submit a coding instruction to a project. This starts the Plan phase where the AI analyzes the instruction and creates an implementation plan. IMPORTANT: Always confirm with the user before calling this tool. Returns a submissionId to use with get_plan and approve_implementation.',
    {
      projectId: z.string().describe('The target project ID'),
      instruction: z.string().describe(`The coding instruction in Markdown format (max ${SUBMIT_INSTRUCTION_MAX_LENGTH} characters)`),
      council: z.boolean().optional().describe('Opt-in to council mode (default false). NOTE: the council engine is not implemented yet; the flag is recorded only and has no effect on execution.'),
      attachments: z.array(z.object({
        filename: z.string().describe('File name (basename only; path separators are stripped)'),
        mimeType: z.string().describe(`MIME type. Allowed: ${ALLOWED_ATTACHMENT_MIME_TYPES.join(', ')}`),
        content: z.string().describe('Base64-encoded file content'),
      })).optional().describe(
        `Optional file attachments (max ${ATTACHMENT_MAX_COUNT} files, ${ATTACHMENT_MAX_FILE_SIZE / 1024 / 1024}MB each, ` +
        `${ATTACHMENT_MAX_TOTAL_SIZE / 1024 / 1024}MB total). Files are written to <projectPath>/.devrelay-files/ on the ` +
        'agent machine and their absolute paths are prepended to the prompt. Oversized requests are rejected by the ' +
        'server before this tool runs (HTTP 413), not as a tool error.'
      ),
    },
    async ({ projectId, instruction, council, attachments }) => {
      // エンタープライズ統制ゲート（#268）: マネージャー未割当の member はコマンド発行不可
      const permission = await checkCommandPermission(userId);
      if (!permission.allowed) {
        return { content: [{ type: 'text' as const, text: JSON.stringify({ error: permission.reason }) }], isError: true };
      }

      // プロジェクト + マシン検索
      const project = await prisma.project.findFirst({
        where: { id: projectId, machine: { userId, deletedAt: null } },
        include: { machine: true },
      });

      if (!project) {
        return { content: [{ type: 'text' as const, text: JSON.stringify({ error: 'Project not found' }) }], isError: true };
      }

      if (!getConnectedAgents().has(project.machineId)) {
        return { content: [{ type: 'text' as const, text: JSON.stringify({ error: 'Agent is offline' }) }], isError: true };
      }

      if (isAgentOutdated(project.machineId)) {
        return { content: [{ type: 'text' as const, text: JSON.stringify({ error: 'Agent needs update. Send "u" command first.' }) }], isError: true };
      }

      // #334: 長さ検証は createSession（セッション作成という状態変更）より前に行う。
      // ここで拒否すれば「セッションだけ作られてMessageが無い」等の中途半端な状態は一切発生しない。
      const trimmedInstruction = instruction.trim();
      const lengthCheck = validateHumanTextLength(trimmedInstruction, SUBMIT_INSTRUCTION_MAX_LENGTH);
      if (!lengthCheck.ok) {
        return {
          content: [{ type: 'text' as const, text: JSON.stringify({
            error: 'instruction is too long',
            kind: 'submitInstruction',
            rawLength: lengthCheck.rawLength,
            limit: lengthCheck.limit,
          }) }],
          isError: true,
        };
      }

      // 添付ファイル検証も createSession より前に行う（#334 と同じ規約: 状態変更の前に全ての拒否判定を終える）。
      // #添付対応: MIME はマジックバイトで実体検証し、ファイル名は basename 化・制御文字除去でサニタイズする
      // （file-handler.ts がファイル名をディスク書き込み先とプロンプト平文の両方に使うため）。
      const validatedAttachments = validateAttachments(attachments ?? []);
      if (!validatedAttachments.ok) {
        return {
          content: [{ type: 'text' as const, text: JSON.stringify({
            error: 'attachment validation failed',
            kind: 'submitInstruction',
            reason: validatedAttachments.reason,
            limits: {
              maxCount: ATTACHMENT_MAX_COUNT,
              maxFileSize: ATTACHMENT_MAX_FILE_SIZE,
              maxTotalSize: ATTACHMENT_MAX_TOTAL_SIZE,
              allowedMimeTypes: ALLOWED_ATTACHMENT_MIME_TYPES,
            },
            ...(validatedAttachments.detail ? { detail: validatedAttachments.detail } : {}),
            ...(validatedAttachments.failures.length > 0 ? { failures: validatedAttachments.failures } : {}),
          }) }],
          isError: true,
        };
      }

      // aiTool はプロジェクトの defaultAi を使用
      const aiTool = project.defaultAi || 'claude';

      // セッション作成
      // スレッド管理 cycle1: origin:'mcp' で agentScopeId=sessionId を DB に記録する。
      // Agent への送信（下の startAgentSession 呼び出し）は core#336 から既に sessionId を渡しており
      // ワイヤ上の変更はゼロ。ここは「既に送っている値」を DB に永続化するだけ。
      const sessionId = await createSession(userId, project.machineId, project.id, aiTool, {
        origin: 'mcp',
        title: deriveThreadTitle(trimmedInstruction),
      });

      // core#336: plan ターンの correlation ID。agent に prompt を dispatch する前に Session へ
      // 永続化する（turnId 生成 → planTurnId 保存 → 送信 の順）。これにより完了報告が遅延しても
      // Session.planTurnId との一致判定で正しいターンにのみ対応付けられる。
      const planTurnId = buildTurnId(Date.now(), Math.random().toString(36).slice(2, 9));
      await prisma.session.update({ where: { id: sessionId }, data: { planTurnId } });

      // #331: council opt-in の記録のみ（council 実行エンジンは未実装。既定は false のため
      // 未指定時はこの更新自体を行わず、DB の @default(false) のまま = 従来と完全同形）
      if (council === true) {
        await prisma.session.update({ where: { id: sessionId }, data: { councilMode: true } });
      }

      // MCP 用の chatId で参加者登録（進捗トラッキング用）
      // 注意: mcp: prefix の chatId は実際の WebSocket を持たないため、
      // ツール承認リクエストは sendWebRawMessage で送れず fallback broadcast になる
      const mcpChatId = `mcp:${userId}:${sessionId}`;
      addParticipant(sessionId, 'web', mcpChatId);
      console.log(`⏱️ [MCP] session created: sessionId=${sessionId.substring(0, 12)}, participant chatId=${mcpChatId.substring(0, 25)}`);

      // Agent にセッション開始を通知（core#336: agentScopeId = submissionId で状態をスコープ分離する）
      await startAgentSession(project.machineId, sessionId, project.name, project.path, aiTool as any, sessionId);
      // S1/C2: このスレッド作成で session:start を発行済みのため Agent 再起動フラグをクリアする
      // （routes/api.ts の POST /api/threads と同じ対策。//connect は既に同等の対策を持つ）。
      clearAgentRestarted(project.machineId);

      // 進捗トラッキング開始
      await startProgressTracking(sessionId);
      touchSessionActivity(sessionId);

      // #334: 監査メタ情報（raw text 自体は content にそのまま保存されるため、meta には含めない）
      // #添付対応: 添付があるときだけ既存キーの末尾に attachments を追加する（無添付時は現行と1バイトも変わらない）。
      const { count: submitNeutralizedCount } = neutralizeHumanInputTag(trimmedInstruction);
      const submitHumanTextMeta = JSON.stringify({
        kind: 'submitInstruction',
        origin: 'human',
        rawLength: lengthCheck.rawLength,
        limit: SUBMIT_INSTRUCTION_MAX_LENGTH,
        fenced: true,
        neutralized: submitNeutralizedCount,
        rawRef: 'message.content',
        ...(validatedAttachments.files.length > 0 ? {
          attachments: {
            count: validatedAttachments.files.length,
            totalBytes: validatedAttachments.totalBytes,
            mimeTypes: validatedAttachments.files.map(f => f.mimeType),
            sanitizedFilenames: validatedAttachments.sanitizedFilenameCount,
          },
        } : {}),
      });

      // メッセージを DB に保存（content は fence 前の raw text を無切り詰めで保存する）
      // #添付対応: WebUI 受け口（command-handler.ts）と同一の形でネストした MessageFile を作成する（経路を二重化しない）。
      const userMessage = await prisma.message.create({
        data: {
          sessionId,
          role: 'user',
          content: trimmedInstruction,
          platform: 'web',
          humanTextMeta: submitHumanTextMeta,
          files: validatedAttachments.files.length > 0 ? {
            create: validatedAttachments.files.map(f => ({
              filename: f.filename,
              mimeType: f.mimeType,
              size: f.size,
              content: Buffer.from(f.content, 'base64'),
              direction: 'input',
            })),
          } : undefined,
        },
      });
      if (validatedAttachments.files.length > 0) {
        processMessageFilesEmbedding(userMessage.id).catch(err =>
          console.error('[Embedding] fire-and-forget error:', err.message));
      }

      // Agent にプロンプト送信（forceNewSession: 前回セッションの JSONL 注入・resume をスキップ）
      // #334: プロンプトへの連結は human-text fence（provenance 境界）で囲んだ文字列を使う
      // #添付対応: files（第5引数）は Agent 側まで配線済み（.devrelay-files/ に書き出しプロンプトへ絶対パスを前置）。
      await sendPromptToAgent(
        project.machineId,
        sessionId,
        fenceHumanText('submitInstruction', trimmedInstruction),
        userId,
        validatedAttachments.files.length > 0 ? validatedAttachments.files : undefined,
        undefined,
        project.path,
        aiTool as any,
        true,  // forceNewSession: MCP submit は常に新規セッション
        undefined, // model: 未指定（UserSettings から補完）
        undefined, // language: 未指定（UserSettings から補完）
        resolvePermissionPolicy('mcp'),  // #332: MCP plan は allowlist 外のツールを聞かずに deny する
        { agentScopeId: sessionId, turnId: planTurnId },  // core#336: 会話セッション境界 + 完了報告の対応付け
      );

      // 監査ログ
      console.log(`📋 [MCP] AUDIT submit: userId=${userId}, projectId=${projectId}, council=${council === true}, rawLength=${lengthCheck.rawLength}, attachments=${validatedAttachments.files.length}, instruction=${trimmedInstruction.slice(0, 100)}...`);

      // #331: council 未指定時はキー自体を返さない（従来と完全同形）。
      // 指定時は「静かなフォールバック禁止」(#325) に従い、エンジン未実装であることを明示する。
      const councilInfo = council === true
        ? { requested: true, status: 'accepted_not_implemented' as const, message: 'Council engine is not implemented yet; running in normal single-AI mode.' }
        : undefined;

      return {
        content: [{ type: 'text' as const, text: JSON.stringify({
          submissionId: sessionId,
          projectId,
          status: 'planning',
          message: 'Instruction submitted. Use get_plan to check the plan status.',
          ...(councilInfo ? { council: councilInfo } : {}),
          ...(validatedAttachments.files.length > 0 ? {
            attachments: {
              count: validatedAttachments.files.length,
              totalBytes: validatedAttachments.totalBytes,
              files: validatedAttachments.files.map(f => ({ filename: f.filename, mimeType: f.mimeType, size: f.size })),
            },
          } : {}),
        }) }],
      };
    }
  );

  /**
   * approve_implementation — プランを承認して Exec フェーズを開始
   *
   * 本体は approveMcpSubmission() に切り出してある（MCP 承認待ちプランサイクル 2026-12-21: approve_plan の
   * MCP 発経路から同じ処理を呼ぶため。挙動・文言は切り出し前と1バイトも変えていない）
   */
  const approveMcpSubmission = async (projectId: string, submissionId: string, note: string | undefined) => {
      // エンタープライズ統制ゲート（#268）: マネージャー未割当の member はコマンド発行不可
      const permission = await checkCommandPermission(userId);
      if (!permission.allowed) {
        return { content: [{ type: 'text' as const, text: JSON.stringify({ error: permission.reason }) }], isError: true };
      }

      // プロジェクト検索
      const project = await prisma.project.findFirst({
        where: { id: projectId, machine: { userId, deletedAt: null } },
        include: { machine: true },
      });

      if (!project) {
        return { content: [{ type: 'text' as const, text: JSON.stringify({ error: 'Project not found' }) }], isError: true };
      }

      if (!getConnectedAgents().has(project.machineId)) {
        return { content: [{ type: 'text' as const, text: JSON.stringify({ error: 'Agent is offline' }) }], isError: true };
      }

      // #334: 長さ検証は Message 作成・Session.approvalNote 保存・execConversation（build開始）の
      // いずれよりも前に行う。ここで拒否すれば「exec メッセージだけ作られて approvalNote が無い」等の
      // 中途半端な状態は一切発生しない。
      const trimmedNote = note?.trim();
      if (trimmedNote) {
        const lengthCheck = validateHumanTextLength(trimmedNote, APPROVAL_NOTE_MAX_LENGTH);
        if (!lengthCheck.ok) {
          return {
            content: [{ type: 'text' as const, text: JSON.stringify({
              error: 'note is too long',
              kind: 'approvalNote',
              rawLength: lengthCheck.rawLength,
              limit: lengthCheck.limit,
            }) }],
            isError: true,
          };
        }
      }

      // core#336: approve の所有検証。submissionId が本当にこの projectId / userId の Session かを
      // ここで確認しないと、他プロジェクト・他ユーザーの submissionId を渡されても exec してしまう
      // （#336 調査で発見した既存の穴、旧実装には Session の存在・所有チェックが一切無かった）。
      // 満たさない場合は exec を送らず明確なエラーを返し、拒否理由はサーバーログに残す。
      const session = await prisma.session.findUnique({ where: { id: submissionId } });
      const planMessage = session
        ? await prisma.message.findFirst({ where: { sessionId: submissionId, role: 'ai' } })
        : null;
      // 2026-10-27 サイクル2: evaluateApproveGuard() の session 型が aiTool?（任意）を受け取るように
      // なったが、Prisma の Session は元々 aiTool フィールドを持つため `session` をそのまま渡すだけで
      // 構造的に流れ込む（`kind`/`cancelledAt` と同じ扱い。呼び出し側の追加変更は不要）。
      const guard = evaluateApproveGuard({
        session,
        requestedProjectId: projectId,
        requestedUserId: userId,
        hasPlanMessage: !!planMessage,
      });
      if (!guard.ok) {
        console.warn(`⚠️ [MCP] approve rejected: ${guard.code} (submissionId=${submissionId}, userId=${userId})`);
        return { content: [{ type: 'text' as const, text: JSON.stringify({ error: guard.message }) }], isError: true };
      }
      // guard.ok === true が保証されたので session / session.planAiSessionId は non-null
      // （TypeScript の絞り込みが evaluateApproveGuard() の戻り値までは追跡できないため、
      // ここで明示的にアサートする。evaluateApproveGuard() が既に両方の非 null を検証済み）
      const nonNullSession = session!;

      // core#336: 二重 approve の競合防止。read → update ではなく atomic に claim する。
      // 同一 submission に approve が並行到着しても、この updateMany の count === 1 になるのは
      // 1 要求だけ（DB のロー単位 UPDATE が直列化するため）。exec 完了後の再 approve も
      // approvedAt が非 null のままなのでここで同じ経路で拒否される。
      // MCP ask サイクル: cancelledAt も claim 条件に加える。approve と cancel_submission の
      // atomic claim（buildCancelClaimWhere 参照）が同一行を争ったとき、DB の行単位 UPDATE の
      // 直列化により必ずどちらか一方だけが count===1 になる。
      const claimedAt = new Date();
      const claim = await prisma.session.updateMany({
        where: { id: submissionId, approvedAt: null, cancelledAt: null },
        data: { approvedAt: claimedAt },
      });
      if (!decideClaimResult(claim.count).claimed) {
        console.warn(`⚠️ [MCP] approve rejected: already approved (submissionId=${submissionId})`);
        return { content: [{ type: 'text' as const, text: JSON.stringify({ error: 'This submission has already been approved.' }) }], isError: true };
      }

      // #334: 監査メタ情報。raw text 自体は Session.approvalNote に無切り詰めで保存されるため
      // meta には含めない（rawRef で参照先を明記する）
      const approvalHumanTextMeta = trimmedNote
        ? JSON.stringify({
            kind: 'approvalNote',
            origin: 'human',
            rawLength: trimmedNote.length,
            limit: APPROVAL_NOTE_MAX_LENGTH,
            fenced: true,
            neutralized: neutralizeHumanInputTag(trimmedNote).count,
            rawRef: 'session.approvalNote',
          })
        : undefined;

      // exec メッセージを保存（content は 'exec' の完全一致固定。get_build_status がこの値を
      // exec 開始時刻のアンカーとして使うため、note を混ぜてはいけない（#331 調査で判明した既存の罠）
      // id を保持しておく（execConversation 失敗時のロールバックで削除するため。2026-09-09 調査サイクル:
      // 従来は approvedAt だけ null に戻し、この Message を消していなかったため、execTimestamp が残り続け
      // get_build_status が失敗した submission を永久に「実行中」と報告し続けるバグがあった）
      const execMessageRecord = await prisma.message.create({
        data: {
          sessionId: submissionId,
          role: 'user',
          content: 'exec',
          platform: 'web',
          ...(approvalHumanTextMeta ? { humanTextMeta: approvalHumanTextMeta } : {}),
        },
      });

      // #331: note があれば Session に記録（監査用。BuildLog が作られない失敗時にも残る）
      if (trimmedNote) {
        await prisma.session.update({ where: { id: submissionId }, data: { approvalNote: trimmedNote } });
      }

      // Plan → Exec 遷移（note は exec プロンプト自体に追記して Agent/AI に届ける。
      // #334: buildApprovalExecPrompt 内部で human-text fence により囲まれる）。
      // core#336: agentScopeId で状態をスコープ分離し、resumeSessionId で plan ターンの
      // AI セッションを明示 resume する（Agent 側の共有ファイルは一切参照させない）。
      try {
        await execConversation(
          project.machineId,
          submissionId,
          project.path,
          userId,
          buildApprovalExecPrompt(note),
          undefined,
          undefined,
          undefined,
          { agentScopeId: submissionId, resumeSessionId: nonNullSession.planAiSessionId! },
        );
        // Pulse 実行中可視性サイクル（2026-12-07）: submit_instruction/ask_project と同様に
        // lastActiveAt を更新する。approve_implementation だけがこれを呼んでいなかったため、
        // 承認→exec 開始後もプラン投入時刻のまま更新されず、`GET /api/threads` の
        // `orderBy: lastActiveAt desc` + `take` で実行中スレッドが一覧から溢れて消える
        // 既存バグがあった（Pulse の件数上限カットオフで特に顕著）。
        touchSessionActivity(submissionId);
      } catch (err) {
        // core#336: claim 解放は自要求が取得した claim に限る。claim 時に設定した approvedAt
        // （claimedAt）との一致を条件に atomic に解放し、他要求が更新した状態を巻き戻さない。
        await prisma.session.updateMany({
          where: buildClaimReleaseWhere(submissionId, claimedAt),
          data: { approvedAt: null },
        });
        // 2026-09-09 調査サイクル: 上で保存した exec Message も削除する。残したままだと
        // get_build_status の execTimestamp アンカーが残り続け、approvedAt=null（未承認）に
        // 戻っているにもかかわらず phase:'exec' の「実行中」を永久に返し続ける状態異常が発生する。
        // 削除自体の失敗はロールバック本体（claim 解放）を妨げないよう握り潰す。
        try {
          await prisma.message.delete({ where: buildExecMessageRollbackWhere(execMessageRecord.id) });
        } catch (deleteErr) {
          console.error(`⚠️ [MCP] failed to delete exec Message during rollback: submissionId=${submissionId}, messageId=${execMessageRecord.id}`, (deleteErr as Error).message);
        }
        console.error(`❌ [MCP] approve exec failed, claim released: submissionId=${submissionId}`, (err as Error).message);
        return { content: [{ type: 'text' as const, text: JSON.stringify({ error: 'Failed to start execution. Please try again.' }) }], isError: true };
      }

      // 監査ログ
      console.log(`📋 [MCP] AUDIT approve: userId=${userId}, projectId=${projectId}, submissionId=${submissionId}, rawLength=${trimmedNote?.length ?? 0}, note=${trimmedNote ? trimmedNote.slice(0, 100) : '(none)'}`);

      return {
        content: [{ type: 'text' as const, text: JSON.stringify({
          phase: 'queued',
          message: 'Implementation approved and started. Use get_build_status to monitor progress.',
          noteApplied: !!trimmedNote,
        }) }],
      };
  };

  server.tool(
    'approve_implementation',
    'Approve the implementation plan and start execution. IMPORTANT: Always confirm with the user before calling this. The AI agent will begin making code changes.',
    {
      projectId: z.string().describe('The project ID'),
      submissionId: z.string().describe('The submission ID from submit_instruction'),
      note: z.string().optional().describe(`Optional note from the human at approval time (e.g. "go with plan B", max ${APPROVAL_NOTE_MAX_LENGTH} characters). Appended to the exec prompt sent to the AI, and recorded for audit.`),
    },
    async ({ projectId, submissionId, note }) => approveMcpSubmission(projectId, submissionId, note)
  );

  // ============================================================
  // MCP 承認待ちプランサイクル（2026-12-21）: approve_plan / reject_plan（書き込み系）
  // WebUI 等で出た承認待ちプランを planId か sessionId で指定して承認（実装開始）・却下する。
  // approve_implementation（submit_instruction 専用）の挙動は変えていない。
  // ============================================================
  if (isPendingPlansEnabled(process.env.DEVRELAY_MCP_PENDING_PLANS)) {
    const pendingPlanError = (message: string, code: string) => ({
      content: [{ type: 'text' as const, text: JSON.stringify({ error: message, code }) }],
      isError: true as const,
    });

    /**
     * planId / sessionId から対象 Session と最新 AI Message id を引き、判定（decidePendingPlanTarget）に渡す。
     * planId 指定時は Message → sessionId を逆引きする（AI Message 以外の id は notFound 扱い）。
     */
    const resolvePendingPlanTarget = async (planId: string | undefined, sessionId: string | undefined, needsResumeId: boolean) => {
      let targetSessionId = sessionId;
      if (!targetSessionId && planId) {
        const msg = await prisma.message.findUnique({ where: { id: planId }, select: { sessionId: true, role: true } });
        targetSessionId = msg && msg.role === 'ai' ? msg.sessionId : undefined;
      }
      const session = targetSessionId ? await prisma.session.findUnique({ where: { id: targetSessionId } }) : null;
      const latestAi = session
        ? await prisma.message.findFirst({ where: { sessionId: session.id, role: 'ai' }, orderBy: { createdAt: 'desc' }, select: { id: true } })
        : null;
      const decision = decidePendingPlanTarget({
        session,
        requestedUserId: userId,
        planId,
        sessionId,
        latestAiMessageId: latestAi?.id ?? null,
        needsResumeId,
      });
      return { session, decision };
    };

    server.tool(
      'approve_plan',
      'Approve a plan that is waiting for approval and start execution. Works for plans from list_pending_plans, including threads started in the WebUI/Discord/Telegram. ' +
      'IMPORTANT: Always confirm with the user before calling this. The AI agent will begin making code changes. ' +
      'Specify exactly one of planId or sessionId. Only your own plans can be approved; plans already approved/executed/rejected/cancelled, or replaced by a newer plan, are rejected with a code ' +
      '(notFound, ambiguousId, question, cancelled, alreadyApproved, notPending, superseded, planNotReady, agentOffline, planAiSessionMissing). ' +
      'Double approval is prevented atomically. Afterwards use get_build_status(sessionId) to monitor progress.',
      {
        planId: z.string().optional().describe('The planId from list_pending_plans'),
        sessionId: z.string().optional().describe('The sessionId from list_pending_plans (approves that thread\'s current waiting plan)'),
        note: z.string().optional().describe(`Optional note at approval time (max ${APPROVAL_NOTE_MAX_LENGTH} characters). Appended to the exec prompt and recorded for audit.`),
      },
      async ({ planId, sessionId, note }) => {
        const permission = await checkCommandPermission(userId);
        if (!permission.allowed) {
          return { content: [{ type: 'text' as const, text: JSON.stringify({ error: permission.reason }) }], isError: true };
        }
        const trimmedNote = note?.trim();
        if (trimmedNote) {
          const lengthCheck = validateHumanTextLength(trimmedNote, APPROVAL_NOTE_MAX_LENGTH);
          if (!lengthCheck.ok) {
            return { content: [{ type: 'text' as const, text: JSON.stringify({
              error: 'note is too long', code: 'noteTooLong', kind: 'approvalNote', rawLength: lengthCheck.rawLength, limit: lengthCheck.limit,
            }) }], isError: true };
          }
        }

        const { session, decision } = await resolvePendingPlanTarget(planId, sessionId, true);
        if (!decision.ok) {
          console.warn(`⚠️ [MCP] approve_plan rejected: ${decision.code} (planId=${planId ?? '-'}, sessionId=${sessionId ?? '-'}, userId=${userId})`);
          return pendingPlanError(decision.message, decision.code);
        }

        // MCP 発（submit_instruction）は approve_implementation と同じ本体を呼ぶ
        if (decision.route === 'mcp') {
          return approveMcpSubmission(session!.projectId, session!.id, note);
        }

        const result = await approveInteractivePlan(userId, session!.id, decision.planId, note);
        if (!result.ok) {
          console.warn(`⚠️ [MCP] approve_plan rejected: ${result.code} (sessionId=${session!.id}, userId=${userId})`);
          return pendingPlanError(result.message, result.code);
        }
        return { content: [{ type: 'text' as const, text: JSON.stringify({
          phase: 'queued',
          sessionId: session!.id,
          submissionId: session!.id,
          planId: decision.planId,
          route: decision.route,
          message: 'Implementation approved and started. Use get_build_status(sessionId) to monitor progress.',
          noteApplied: !!trimmedNote,
        }) }] };
      }
    );

    server.tool(
      'reject_plan',
      'Reject a plan that is waiting for approval (from list_pending_plans). The plan is dropped and nothing is executed. ' +
      'For a thread started in the WebUI/Discord/Telegram the thread itself stays open and can continue; for a submit_instruction submission it is cancelled (like cancel_submission). ' +
      'Specify exactly one of planId or sessionId. Only your own plans can be rejected; the same error codes as approve_plan apply.',
      {
        planId: z.string().optional().describe('The planId from list_pending_plans'),
        sessionId: z.string().optional().describe('The sessionId from list_pending_plans'),
        reason: z.string().optional().describe('Optional reason (max 2000 characters), recorded in the thread for audit'),
      },
      async ({ planId, sessionId, reason }) => {
        const permission = await checkCommandPermission(userId);
        if (!permission.allowed) {
          return { content: [{ type: 'text' as const, text: JSON.stringify({ error: permission.reason }) }], isError: true };
        }
        const trimmedReason = reason?.trim().slice(0, APPROVAL_NOTE_MAX_LENGTH);

        const { session, decision } = await resolvePendingPlanTarget(planId, sessionId, false);
        if (!decision.ok) {
          console.warn(`⚠️ [MCP] reject_plan rejected: ${decision.code} (planId=${planId ?? '-'}, sessionId=${sessionId ?? '-'}, userId=${userId})`);
          return pendingPlanError(decision.message, decision.code);
        }

        if (decision.route === 'mcp') {
          // cancel_submission と同じ atomic claim（承認と同じ行・同じ条件を争う）
          const cancelledAt = new Date();
          const claim = await prisma.session.updateMany({
            where: buildCancelClaimWhere(session!.id),
            data: { cancelledAt, status: 'ended', endedAt: cancelledAt },
          });
          if (claim.count !== 1) {
            return pendingPlanError('This plan is no longer waiting for approval (already approved or cancelled).', 'alreadyApproved');
          }
          await cancelAiProcess(session!.machineId, session!.id);
          console.log(`📋 [MCP] AUDIT reject_plan(mcp): userId=${userId}, submissionId=${session!.id}, reason=${trimmedReason ? trimmedReason.slice(0, 100) : '(none)'}`);
        } else {
          const result = await rejectInteractivePlan(userId, session!.id, decision.planId, trimmedReason);
          if (!result.ok) {
            return pendingPlanError(result.message, result.code);
          }
        }
        return { content: [{ type: 'text' as const, text: JSON.stringify({
          state: 'rejected',
          sessionId: session!.id,
          planId: decision.planId,
          route: decision.route,
          message: decision.route === 'mcp' ? 'Plan rejected and the submission was cancelled.' : 'Plan rejected. The thread is still open and can continue.',
        }) }] };
      }
    );
  }

  // ============================================================
  // MCP スレッド続き書き込みサイクル（2026-12-21）: list_threads / post_to_thread / get_thread_turn
  // 既存スレッド（WebUI/Discord/Telegram 発を含む）の続きに MCP から指示・質問を書く。
  // 既存ツール（submit_instruction / ask_project 等）の引数・挙動は変えない（新ツール 3 本で足す）。
  // キルスイッチ DEVRELAY_MCP_THREAD_CONTINUE（既定 ON、'0' で 3 ツールとも未登録）。DB 変更なし。
  // ============================================================
  if (isThreadContinueEnabled(process.env.DEVRELAY_MCP_THREAD_CONTINUE)) {
    const threadError = (message: string, code: string, extra?: Record<string, unknown>) => ({
      content: [{ type: 'text' as const, text: JSON.stringify({ error: message, code, ...(extra ?? {}) }) }],
      isError: true as const,
    });

    /** スレッドが処理中か（WebUI 一覧の「実行中」と同じ判定 + レビュー中） */
    const isThreadRunning = (sess: { id: string; machineId: string }): boolean => {
      if (getReviewRunPhase(sess.id)) return true;
      const nowMs = Date.now();
      return resolveRunning({
        enabled: true,
        progressTrackerAgeMs: getProgressTrackerAgeMs(sess.id, nowMs),
        inFlightStartedAtMs: inFlightTurns.getStartedAt(sess.machineId, sess.id),
        nowMs,
        displayTtlMs: resolveRunningDisplayTtlMs(process.env.DEVRELAY_RAIL_RUNNING_TTL_MS),
      }) === true;
    };

    /**
     * list_threads — 自分のスレッド一覧（post_to_thread / get_thread_turn に渡す sessionId を見つける）
     */
    server.tool(
      'list_threads',
      'List the user\'s recent threads (conversations), including threads started in the WebUI/Discord/Telegram, so you can pick a sessionId to continue with post_to_thread. ' +
      'Newest activity first. Each item has sessionId, projectId, projectName, machine, title, origin ("interactive" | "mcp"), lastActiveAt, messageCount, lastMessageSummary, ' +
      'running (still processing a turn), pendingPlanId (a plan waiting for approval, if any — approve it with approve_plan), writableModes (subset of ["instruction","question"]) ' +
      'and blockedReason (set when writableModes is empty, e.g. cancelled or agent offline). Only the caller\'s own threads are listed.',
      {
        projectId: z.string().optional().describe('Only list threads of this project'),
        limit: z.number().optional().describe('Max items (default 20, max 50)'),
      },
      { readOnlyHint: true },
      async ({ projectId, limit: rawLimit }) => {
        const limit = clampThreadListLimit(rawLimit);
        const sessions = await prisma.session.findMany({
          where: {
            userId,
            status: { in: ['active', 'ended'] },
            ...(projectId ? { projectId } : {}),
            project: { deletedAt: null },
            machine: { deletedAt: null },
            ...buildEphemeralSessionIdExclusion(),
            ...buildEmptyEndedThreadExclusion(isHideEmptyEndedEnabled(process.env.DEVRELAY_THREADS_HIDE_EMPTY_ENDED)),
          },
          include: {
            project: { select: { name: true, displayName: true } },
            machine: { select: { name: true, displayName: true } },
            _count: { select: { messages: true } },
          },
          orderBy: { lastActiveAt: { sort: 'desc', nulls: 'last' } },
          take: limit,
        });

        const connected = getConnectedAgents();
        const threads = await Promise.all(sessions.map(async (sess) => {
          const last = await prisma.message.findFirst({
            where: { sessionId: sess.id },
            orderBy: { createdAt: 'desc' },
            select: { content: true },
          });
          const running = isThreadRunning(sess);
          const writableModes: Array<'instruction' | 'question'> = [];
          let blockedReason: string | null = null;
          for (const mode of ['instruction', 'question'] as const) {
            const d = decideThreadWrite({
              session: sess,
              requestedUserId: userId,
              mode,
              running: false, // 一覧では「今は処理中」を blocked 扱いにしない（running は別項目で返す）
              agentConnected: connected.has(sess.machineId),
              agentOutdated: isAgentOutdated(sess.machineId),
            });
            if (d.ok) writableModes.push(mode);
            else blockedReason = d.message;
          }
          return {
            sessionId: sess.id,
            projectId: sess.projectId,
            projectName: sess.project.displayName || sess.project.name,
            machine: sess.machine.displayName || sess.machine.name,
            title: sess.title || sess.autoTitle || null,
            origin: sess.origin,
            lastActiveAt: (sess.lastActiveAt ?? sess.startedAt).toISOString(),
            messageCount: sess._count.messages,
            lastMessageSummary: summarizeForList(isMcpAnswerRawMode(process.env) ? last?.content : sanitizeAiAnswer(last?.content ?? ''), 200),
            running,
            pendingPlanId: usesInteractiveRoute(sess) ? (sess.pendingPlanMessageId ?? null) : null,
            writableModes,
            blockedReason: writableModes.length === 0 ? blockedReason : null,
          };
        }));

        return { content: [{ type: 'text' as const, text: JSON.stringify({ threads, count: threads.length }, null, 2) }] };
      }
    );

    /**
     * post_to_thread — 既存スレッドの続きに指示（plan ターン）または質問（読み取り専用）を書く
     */
    server.tool(
      'post_to_thread',
      'Post a message to an EXISTING thread (from list_threads), continuing its conversation context — unlike submit_instruction / ask_project, which always start a new thread. ' +
      'IMPORTANT: Always confirm with the user before calling this tool. ' +
      'mode "instruction" (default): same as typing in the WebUI chat — the AI answers in plan mode; if it proposes a plan, the plan appears in list_pending_plans (approve with approve_plan, then watch with get_build_status). ' +
      'mode "question": read-only question inside the thread\'s context (same restrictions as ask_project; no attachments). ' +
      'Only your own threads can be written to. Rejected with a code: notFound, cancelled, questionThread, awaitingApproval, busy (previous turn still processing), agentOffline, tooLong, attachmentInvalid. ' +
      'Returns a turnId — poll get_thread_turn(sessionId, turnId) for the reply.',
      {
        sessionId: z.string().describe('The thread to continue (sessionId from list_threads)'),
        message: z.string().describe(`The message in natural language (max ${SUBMIT_INSTRUCTION_MAX_LENGTH} characters for instruction, ${ASK_QUESTION_MAX_LENGTH} for question)`),
        mode: z.enum(['instruction', 'question']).optional().describe('"instruction" (default) or "question" (read-only)'),
        attachments: z.array(z.object({
          filename: z.string().describe('File name (basename only; path separators are stripped)'),
          mimeType: z.string().describe(`MIME type. Allowed: ${ALLOWED_ATTACHMENT_MIME_TYPES.join(', ')}`),
          content: z.string().describe('Base64-encoded file content'),
        })).optional().describe(`Optional attachments for mode "instruction" (max ${ATTACHMENT_MAX_COUNT} files, ${ATTACHMENT_MAX_FILE_SIZE / 1024 / 1024}MB each, ${ATTACHMENT_MAX_TOTAL_SIZE / 1024 / 1024}MB total).`),
      },
      async ({ sessionId, message, mode: rawMode, attachments }) => {
        const permission = await checkCommandPermission(userId);
        if (!permission.allowed) {
          return { content: [{ type: 'text' as const, text: JSON.stringify({ error: permission.reason }) }], isError: true };
        }
        const mode = rawMode ?? 'instruction';

        // 状態を変える前に、長さ・添付の検証を終える（#334 と同じ規約）
        const trimmed = message.trim();
        if (!trimmed) return threadError('message is empty', 'tooLong', { rawLength: 0 });
        const maxLen = mode === 'question' ? ASK_QUESTION_MAX_LENGTH : SUBMIT_INSTRUCTION_MAX_LENGTH;
        const lengthCheck = validateHumanTextLength(trimmed, maxLen);
        if (!lengthCheck.ok) {
          return threadError('message is too long', 'tooLong', { kind: 'postToThread', rawLength: lengthCheck.rawLength, limit: lengthCheck.limit });
        }
        if (mode === 'question' && attachments && attachments.length > 0) {
          return threadError('Attachments are only supported in mode "instruction".', 'attachmentInvalid');
        }
        const validatedAttachments = validateAttachments(attachments ?? []);
        if (!validatedAttachments.ok) {
          return threadError('attachment validation failed', 'attachmentInvalid', {
            reason: validatedAttachments.reason,
            ...(validatedAttachments.detail ? { detail: validatedAttachments.detail } : {}),
            ...(validatedAttachments.failures.length > 0 ? { failures: validatedAttachments.failures } : {}),
          });
        }

        // 同一スレッドへの同時投稿を直列化する（チェックを同時に通過する 2 件の防止）
        if (!acquireThreadWriteLock(sessionId)) {
          return threadError('This thread is still processing a previous turn. Wait until it finishes (get_thread_turn / get_build_status), then try again.', 'busy');
        }
        let savedMessageId: string | null = null;
        let trackingStarted = false;
        try {
          const session = await prisma.session.findUnique({
            where: { id: sessionId },
            include: { project: true, machine: { select: { deletedAt: true } } },
          });
          const decision = decideThreadWrite({
            session,
            deleted: !!session && (!!session.project.deletedAt || !!session.machine.deletedAt),
            requestedUserId: userId,
            mode,
            running: session ? isThreadRunning(session) : false,
            agentConnected: session ? getConnectedAgents().has(session.machineId) : false,
            agentOutdated: session ? isAgentOutdated(session.machineId) : false,
          });
          if (!decision.ok) {
            console.warn(`⚠️ [MCP] post_to_thread rejected: ${decision.code} (sessionId=${sessionId.substring(0, 12)}, userId=${userId})`);
            return threadError(decision.message, decision.code);
          }
          const sess = session!;
          const machineId = sess.machineId;

          // Agent 再起動後 / ended スレッドは、同一 sessionId のまま再確立する（handleAiPrompt・approveInteractivePlan と同じ手順）
          if (isAgentRestarted(machineId) || sess.status === 'ended') {
            const reactivation = decideSessionReactivation({ status: sess.status });
            if (reactivation.shouldReactivate) {
              await prisma.session.update({ where: { id: sessionId }, data: reactivation.data });
            }
            stopProgressTracking(sessionId);
            const { agentScopeId } = await resolveScopeOptionsForSession(sessionId);
            await startAgentSession(machineId, sessionId, sess.project.name, sess.project.path, sess.aiTool as any, agentScopeId);
            clearAgentRestarted(machineId);
          }

          // question は ask_project と同じ読み取り専用の強制可否判定
          const { readOnlyEnforced } = decideEffectiveAskReadOnlyEnforcement({
            aiTool: sess.aiTool,
            terminalMode: !!sess.project.terminalMode,
            agentHasPlanGateCapability: !isPlanGateCapabilityCheckEnabled(process.env.DEVRELAY_PLAN_GATE_CAPABILITY)
              || agentHasCapability(machineId, 'plan-gate-hook'),
          });

          const { count: neutralizedCount } = neutralizeHumanInputTag(trimmed);
          const userMessage = await prisma.message.create({
            data: {
              sessionId,
              role: 'user',
              content: trimmed,
              platform: 'web',
              humanTextMeta: JSON.stringify({
                kind: 'postToThread',
                origin: 'human',
                mode,
                rawLength: lengthCheck.rawLength,
                limit: maxLen,
                fenced: true,
                neutralized: neutralizedCount,
                rawRef: 'message.content',
                ...(mode === 'question' ? { readOnlyEnforced } : {}),
                ...(validatedAttachments.files.length > 0 ? {
                  attachments: {
                    count: validatedAttachments.files.length,
                    totalBytes: validatedAttachments.totalBytes,
                    mimeTypes: validatedAttachments.files.map(f => f.mimeType),
                    sanitizedFilenames: validatedAttachments.sanitizedFilenameCount,
                  },
                } : {}),
              }),
              files: validatedAttachments.files.length > 0 ? {
                create: validatedAttachments.files.map(f => ({
                  filename: f.filename,
                  mimeType: f.mimeType,
                  size: f.size,
                  content: Buffer.from(f.content, 'base64'),
                  direction: 'input',
                })),
              } : undefined,
            },
          });
          savedMessageId = userMessage.id;
          if (validatedAttachments.files.length > 0) {
            processMessageFilesEmbedding(userMessage.id).catch(err =>
              console.error('[Embedding] fire-and-forget error:', err.message));
          }

          // 進捗は approve_plan / get_build_status と同じ mcp: chatId で引ける（WebUI のタブはそのまま残す）
          addParticipant(sessionId, 'web', `mcp:${userId}:${sessionId}`);
          await startProgressTracking(sessionId);
          trackingStarted = true;

          const fenced = fenceHumanText('postToThread', trimmed);
          const prompt = mode === 'question'
            ? `${buildAskPromptPrefix(readOnlyEnforced)}\n\n${QUESTION_NO_PLAN_MARKER_LINE}\n\n${fenced}`
            : fenced;
          const scopeOptions = await resolveScopeOptionsForSession(sessionId);
          await sendPromptToAgent(
            machineId,
            sessionId,
            prompt,
            userId,
            validatedAttachments.files.length > 0 ? validatedAttachments.files : undefined,
            undefined,
            sess.project.path,
            sess.aiTool as any,
            false, // forceNewSession: 既存スレッドの文脈を続ける
            undefined,
            undefined,
            mode === 'question'
              ? resolvePermissionPolicy('ask')
              : resolvePermissionPolicy('chat', { strictChatPlan: process.env.DEVRELAY_PLAN_STRICT_CHAT !== '0' }),
            scopeOptions,
          );
          touchSessionActivity(sessionId);

          console.log(`📋 [MCP] AUDIT post_to_thread: userId=${userId}, sessionId=${sessionId}, mode=${mode}, rawLength=${lengthCheck.rawLength}, attachments=${validatedAttachments.files.length}, message=${trimmed.slice(0, 100)}...`);
          return {
            content: [{ type: 'text' as const, text: JSON.stringify({
              sessionId,
              turnId: userMessage.id,
              mode,
              status: 'queued',
              ...(mode === 'question' ? { readOnlyEnforced } : {}),
              message: 'Posted. Use get_thread_turn(sessionId, turnId) to poll for the reply.',
            }) }],
          };
        } catch (err) {
          // 送信前後の失敗: 進捗と保存済みの発言を片付けて、中途半端な状態を残さない
          if (trackingStarted) stopProgressTracking(sessionId);
          if (savedMessageId) {
            try { await prisma.message.delete({ where: { id: savedMessageId } }); } catch { /* 片付け失敗は握り潰す */ }
          }
          console.error(`❌ [MCP] post_to_thread failed: sessionId=${sessionId}`, (err as Error).message);
          return threadError('Failed to post to the thread. Please try again.', 'agentOffline');
        } finally {
          releaseThreadWriteLock(sessionId);
        }
      }
    );

    /**
     * get_thread_turn — post_to_thread で書いた発言への返答の状態・本文を取得する
     */
    server.tool(
      'get_thread_turn',
      'Get the reply to a message posted with post_to_thread. state: "queued" (not started), "running" (progressTail is partial output, NOT the final reply), ' +
      '"answered" (reply has the full response; if the reply is a plan waiting for approval, pendingPlanId is set — approve it with approve_plan), ' +
      '"failed" (no reply within the timeout window) or "superseded" (another message was posted before a reply came, so this turn will not be answered). ' +
      'Only read `reply` when state is "answered".',
      {
        sessionId: z.string().describe('The sessionId passed to post_to_thread'),
        turnId: z.string().describe('The turnId returned by post_to_thread'),
      },
      { readOnlyHint: true },
      async ({ sessionId, turnId }) => {
        const session = await prisma.session.findUnique({
          where: { id: sessionId },
          select: { id: true, userId: true, machineId: true, pendingPlanMessageId: true, origin: true, approvedAt: true },
        });
        if (!session || session.userId !== userId || isEphemeralSessionId(session.id)) {
          return threadError('Thread not found', 'notFound');
        }
        const turn = await prisma.message.findUnique({
          where: { id: turnId },
          select: { sessionId: true, role: true, createdAt: true },
        });
        if (!turn || turn.sessionId !== sessionId || turn.role !== 'user') {
          return threadError('Turn not found', 'notFound');
        }

        const aiReply = await prisma.message.findFirst({
          where: { sessionId, role: 'ai', createdAt: { gt: turn.createdAt } },
          orderBy: { createdAt: 'asc' },
        });
        const laterUser = aiReply ? null : await prisma.message.findFirst({
          where: {
            sessionId,
            role: 'user',
            createdAt: { gt: turn.createdAt },
            NOT: [{ content: 'exec' }, { content: { startsWith: '[reject]' } }, { content: { startsWith: '[exec]' } }],
          },
          select: { id: true },
        });
        const running = isThreadRunning(session);
        const nowMs = Date.now();
        const state = deriveThreadTurnState({
          hasAiReplyAfter: !!aiReply,
          running,
          hasLaterUserMessage: !!laterUser,
          elapsedMs: nowMs - turn.createdAt.getTime(),
          timeoutMs: ASK_ANSWER_TIMEOUT_MS,
        });
        const base = { sessionId, turnId, state, elapsedSeconds: Math.floor((nowMs - turn.createdAt.getTime()) / 1000) };

        if (state === 'answered') {
          const reply = isMcpAnswerRawMode(process.env) ? aiReply!.content : sanitizeAiAnswer(aiReply!.content);
          const isPendingPlan = usesInteractiveRoute(session) && session.pendingPlanMessageId === aiReply!.id;
          return { content: [{ type: 'text' as const, text: JSON.stringify({
            ...base,
            reply,
            ...(isPendingPlan ? {
              pendingPlanId: aiReply!.id,
              message: 'This reply is a plan waiting for approval. Use approve_plan (or reject_plan) with sessionId.',
            } : {}),
          }) }] };
        }
        if (state === 'running') {
          const progress = getActiveProgressForChatId(`mcp:${userId}:${sessionId}`);
          return { content: [{ type: 'text' as const, text: JSON.stringify({
            ...base,
            ...(progress ? { progressTail: truncateOnLineBoundary(progress.output, BUILD_STATUS_TAIL_LENGTH, 'tail').content } : {}),
            message: 'Still processing. This is partial output, not the final reply — poll again.',
          }) }] };
        }
        const messages: Record<string, string> = {
          queued: 'The message is queued. Please wait and try again.',
          superseded: 'Another message was posted to this thread before a reply came, so this turn will not be answered.',
          failed: `No reply received within ${Math.floor(ASK_ANSWER_TIMEOUT_MS / 60000)} minutes. The agent may have failed silently.`,
        };
        return { content: [{ type: 'text' as const, text: JSON.stringify({ ...base, message: messages[state] }) }] };
      }
    );
  }

  /**
   * set_thread_classification — 高辻ナレッジ サイクル2: スレッド（会話）の機密度を付与・変更する。
   * 権限: スレッド所有者、または同じ組織の admin/manager。加えて writeLevel/compartments による
   * 付与制限（指示書 §4.4。7→3 のような引き下げも現在値に対して同じ判定を行う。admin はバイパス）。
   */
  if (isKnowledgeEnabled(process.env.DEVRELAY_KNOWLEDGE)) {
    server.tool(
      'set_thread_classification',
      'Set or change the classification (level 0-10 + named compartment) of a conversation thread. ' +
      'Only the thread owner, or an organization admin/manager, may call this. Raising OR lowering the ' +
      'level, and adding OR removing a compartment, requires your writeLevel/compartments to cover ' +
      'BOTH the current and the new value (organization admins bypass this). Omit a field to leave it ' +
      'unchanged; pass null to revert it to inherit the project\'s default.',
      {
        sessionId: z.string().describe('The session ID (thread) to classify'),
        level: z.number().nullable().optional().describe('New level (0-10), or null to inherit the project default. Omit to leave unchanged.'),
        compartment: z.string().nullable().optional().describe('New compartment (project/case name), or null to inherit the project default. Omit to leave unchanged.'),
      },
      async ({ sessionId, level, compartment }) => {
        const result = await setThreadClassification({ viewerUserId: userId, sessionId, level, compartment });
        if (!result.ok) {
          return { content: [{ type: 'text' as const, text: JSON.stringify({ error: result.error }) }], isError: true };
        }
        return {
          content: [{ type: 'text' as const, text: JSON.stringify({ before: result.before, after: result.after }, null, 2) }],
        };
      }
    );
  }

  // ============================================================
  // MCP ask サイクル: 質問（ask_project / get_answer）と取り消し（cancel_submission）
  // ============================================================
  if (isMcpAskEnabled(process.env.DEVRELAY_MCP_ASK)) {
    /**
     * ask_project — プロジェクトの AI エージェントに読み取り専用の質問を送る
     *
     * submit_instruction とは異なり、承認フロー（approve_implementation）には乗らない。
     * `planTurnId` を採番しないため、`evaluateApproveGuard` の `planAiSessionMissing` が
     * 誤って approve を通すことは構造的に無い（`questionNotApprovable` が先に効く 2 重防御）。
     */
    server.tool(
      'ask_project',
      'Ask a read-only question to a project\'s AI agent. Use this for "what/why/how" questions ' +
      '(e.g. "what does this function do", "why did the last build fail", "is there an existing util for X") ' +
      '— NOT for making changes. The agent will investigate (read code, logs, git history, etc.) and answer; ' +
      'it will never modify files, run write commands, or start a plan. Returns an askId immediately ' +
      '(does not block) — poll get_answer with it. Does NOT go through the approval flow ' +
      '(approve_implementation will reject an askId). For most AI backends (claude, codex) the read-only ' +
      'restriction is enforced at the permission level; for others (e.g. Devin, or a project with terminal ' +
      'mode) it cannot be structurally enforced, so a fixed prohibition instruction is prepended to the ' +
      'prompt instead — check the response\'s readOnlyEnforced field to tell which applied. ' +
      `Max ${ASK_QUESTION_MAX_LENGTH} characters. Rate limited (per project and per user, 5 minute window); ` +
      'only one question may be in flight per project at a time.',
      {
        projectId: z.string().describe('The target project ID'),
        question: z.string().describe(`The question, in natural language (max ${ASK_QUESTION_MAX_LENGTH} characters)`),
      },
      async ({ projectId, question }) => {
        // エンタープライズ統制ゲート（#268）: マネージャー未割当の member はコマンド発行不可
        const permission = await checkCommandPermission(userId);
        if (!permission.allowed) {
          return { content: [{ type: 'text' as const, text: JSON.stringify({ error: permission.reason }) }], isError: true };
        }

        // プロジェクト + マシン検索（submit_instruction と同じ所有者モデル）
        const project = await prisma.project.findFirst({
          where: { id: projectId, machine: { userId, deletedAt: null } },
          include: { machine: true },
        });

        if (!project) {
          return { content: [{ type: 'text' as const, text: JSON.stringify({ error: 'Project not found' }) }], isError: true };
        }

        if (!getConnectedAgents().has(project.machineId)) {
          return { content: [{ type: 'text' as const, text: JSON.stringify({ error: 'Agent is offline' }) }], isError: true };
        }

        if (isAgentOutdated(project.machineId)) {
          return { content: [{ type: 'text' as const, text: JSON.stringify({ error: 'Agent needs update. Send "u" command first.' }) }], isError: true };
        }

        // 状態変更の前に全ての拒否判定を終える（#334 と同じ規約）
        const trimmedQuestion = question.trim();
        const lengthCheck = validateHumanTextLength(trimmedQuestion, ASK_QUESTION_MAX_LENGTH);
        if (!lengthCheck.ok) {
          return {
            content: [{ type: 'text' as const, text: JSON.stringify({
              error: 'question is too long',
              kind: 'askProject',
              rawLength: lengthCheck.rawLength,
              limit: lengthCheck.limit,
            }) }],
            isError: true,
          };
        }

        // レート制限（ask-member の実績値を流用。crossquery_ の集計とは完全に独立）
        const rateCutoff = new Date(Date.now() - ASK_RATE_WINDOW_MS);
        const projectRecentCount = await prisma.session.count({
          where: { projectId, kind: SESSION_KIND_QUESTION, startedAt: { gte: rateCutoff } },
        });
        const userRecentCount = await prisma.session.count({
          where: { userId, kind: SESSION_KIND_QUESTION, startedAt: { gte: rateCutoff } },
        });
        const inflightWindowCutoff = new Date(Date.now() - ASK_ANSWER_TIMEOUT_MS);
        const inflightRows = await prisma.session.findMany({
          where: {
            projectId,
            kind: SESSION_KIND_QUESTION,
            status: 'active',
            cancelledAt: null,
            startedAt: { gte: inflightWindowCutoff },
          },
          select: {
            id: true,
            startedAt: true,
            messages: { where: { role: 'ai' }, take: 1, select: { id: true } },
          },
        });
        const inflightAskSessionId = pickInflightAskSession(
          inflightRows.map(r => ({ id: r.id, startedAt: r.startedAt, hasAnswer: r.messages.length > 0 })),
          Date.now(),
          ASK_ANSWER_TIMEOUT_MS,
        );
        const rateDecision = decideAskRateLimit({ projectRecentCount, userRecentCount, inflightAskSessionId });
        if (!rateDecision.allowed) {
          if (rateDecision.reason === 'projectBusy') {
            return {
              content: [{ type: 'text' as const, text: JSON.stringify({
                error: `A question is already in progress for this project (askId=${rateDecision.inflightSessionId}). Only one question may be in flight per project at a time. Call get_answer with that askId, or wait for it to complete.`,
                reason: 'projectBusy',
                inflightAskId: rateDecision.inflightSessionId,
              }) }],
              isError: true,
            };
          }
          return {
            content: [{ type: 'text' as const, text: JSON.stringify({
              error: `Rate limit: ${rateDecision.count} questions in the last 5 minutes (limit ${rateDecision.limit}, scope: ${rateDecision.reason === 'projectRate' ? 'this project' : 'all projects'}). Wait before asking again.`,
              reason: rateDecision.reason,
              count: rateDecision.count,
              limit: rateDecision.limit,
            }) }],
            isError: true,
          };
        }

        // 読み取り専用の強制可否を判定（2026-09-26 承認サイクル: AI の差し替えは行わず、
        // そのままの AI で実行する。強制できない経路はプロンプトの固定禁止文で補う）。
        // サイクルS1（2026-11-12）: claude の強制は PreToolUse フック（'plan-gate-hook' capability）
        // の実装が前提のため、宛先 Agent が未申告（旧 Agent）なら readOnlyEnforced を false に
        // 縮退させる（嘘をつかない。buildAskPromptPrefix() の固定禁止文が自動的に付く）。
        const aiTool = project.defaultAi || 'claude';
        const { readOnlyEnforced } = decideEffectiveAskReadOnlyEnforcement({
          aiTool,
          terminalMode: project.terminalMode,
          // DEVRELAY_PLAN_GATE_CAPABILITY=0 なら常に true（capability チェックだけの緊急ロールバック）。
          agentHasPlanGateCapability: !isPlanGateCapabilityCheckEnabled(process.env.DEVRELAY_PLAN_GATE_CAPABILITY)
            || agentHasCapability(project.machineId, 'plan-gate-hook'),
        });

        // セッション作成（origin:'mcp' で agentScopeId=sessionId が DB に記録される）
        const sessionId = await createSession(userId, project.machineId, project.id, aiTool, {
          origin: 'mcp',
          title: deriveThreadTitle(trimmedQuestion),
        });
        // 質問ターンであることを記録する。planTurnId は意図的に採番しない
        // （exec への 2 重防御。evaluateApproveGuard の questionNotApprovable が先に効く）
        await prisma.session.update({ where: { id: sessionId }, data: { kind: SESSION_KIND_QUESTION } });

        // MCP 用の chatId で参加者登録（進捗トラッキング用。submit_instruction とは別 prefix にして
        // get_build_status 側の mcp: prefix と衝突・混同しないようにする）
        const mcpAskChatId = `mcpask:${userId}:${sessionId}`;
        addParticipant(sessionId, 'web', mcpAskChatId);
        console.log(`❓ [MCP] ask session created: sessionId=${sessionId.substring(0, 12)}, readOnlyEnforced=${readOnlyEnforced}, aiTool=${aiTool}`);

        // Agent にセッション開始を通知
        await startAgentSession(project.machineId, sessionId, project.name, project.path, aiTool as any, sessionId);
        clearAgentRestarted(project.machineId);

        // 進捗トラッキング開始
        await startProgressTracking(sessionId);
        touchSessionActivity(sessionId);

        // 監査メタ情報
        const { count: askNeutralizedCount } = neutralizeHumanInputTag(trimmedQuestion);
        const askHumanTextMeta = JSON.stringify({
          kind: 'askProject',
          origin: 'human',
          rawLength: lengthCheck.rawLength,
          limit: ASK_QUESTION_MAX_LENGTH,
          fenced: true,
          neutralized: askNeutralizedCount,
          rawRef: 'message.content',
          readOnlyEnforced,
        });

        // メッセージを DB に保存
        await prisma.message.create({
          data: {
            sessionId,
            role: 'user',
            content: trimmedQuestion,
            platform: 'web',
            humanTextMeta: askHumanTextMeta,
          },
        });

        // プロンプト組み立て: 質問モードの前置き（+ 権限で強制できない経路は固定禁止文）+ fence された質問本文
        const askPrompt = `${buildAskPromptPrefix(readOnlyEnforced)}\n\n${fenceHumanText('askProject', trimmedQuestion)}`;

        await sendPromptToAgent(
          project.machineId,
          sessionId,
          askPrompt,
          userId,
          undefined, // files: ask_project は v1 で添付未対応
          undefined,
          project.path,
          aiTool as any,
          true,  // forceNewSession: MCP ask は常に新規セッション
          undefined,
          undefined,
          resolvePermissionPolicy('ask'),  // strictReadonly（claude/codex かつ非 terminalMode で構造的に強制される）
          { agentScopeId: sessionId },  // turnId は渡さない（planTurnId 同様、質問ターンには不要）
        );

        // 監査ログ
        console.log(`📋 [MCP] AUDIT ask: userId=${userId}, projectId=${projectId}, readOnlyEnforced=${readOnlyEnforced}, aiTool=${aiTool}, rawLength=${lengthCheck.rawLength}, question=${trimmedQuestion.slice(0, 100)}...`);

        return {
          content: [{ type: 'text' as const, text: JSON.stringify({
            askId: sessionId,
            projectId,
            aiTool,
            readOnlyEnforced,
            status: 'queued',
            message: 'Question submitted. Use get_answer to poll for the response.',
          }) }],
        };
      }
    );

    /**
     * get_answer — ask_project の質問への回答を取得する
     *
     * role='ai' の Message は isComplete===true のときだけ作られるため（agent-manager.ts の
     * handleAiOutput）、`answered` は常に確定した完了報告であり、部分テキストが紛れ込むことはない。
     */
    server.tool(
      'get_answer',
      'Get the answer to a question submitted via ask_project. Returns a state: "queued" (not started yet), ' +
      '"running" (agent is investigating — progressTail has partial output, NOT the final answer), ' +
      '"answered" (done — answer has the full response), "failed" (no response within the timeout window), ' +
      'or "cancelled" (the question was cancelled via cancel_submission). Only read `answer` when ' +
      'state is "answered" — partial text during "running" is never treated as the final answer.',
      { askId: z.string().describe('The askId returned by ask_project') },
      async ({ askId }) => {
        const session = await prisma.session.findUnique({
          where: { id: askId },
          select: {
            userId: true, kind: true, cancelledAt: true, startedAt: true, aiTool: true, machineId: true,
            project: { select: { terminalMode: true } },
          },
        });

        if (!session || session.userId !== userId) {
          return { content: [{ type: 'text' as const, text: JSON.stringify({ error: 'Ask not found' }) }], isError: true };
        }
        if (session.kind !== SESSION_KIND_QUESTION) {
          return {
            content: [{ type: 'text' as const, text: JSON.stringify({
              error: 'This submissionId is not a question (ask_project). Use get_plan / get_build_status for instructions submitted via submit_instruction.',
            }) }],
            isError: true,
          };
        }

        const latestAiMessage = await prisma.message.findFirst({
          where: { sessionId: askId, role: 'ai' },
          orderBy: { createdAt: 'desc' },
        });
        const mcpAskChatId = `mcpask:${userId}:${askId}`;
        const progress = getActiveProgressForChatId(mcpAskChatId);

        const { state, elapsedSeconds } = deriveAskState({
          cancelledAt: session.cancelledAt,
          hasAiMessage: !!latestAiMessage,
          hasActiveProgress: !!progress,
          startedAtMs: session.startedAt.getTime(),
          nowMs: Date.now(),
          timeoutMs: ASK_ANSWER_TIMEOUT_MS,
        });

        // サイクルS1（2026-11-12）: ask_project と同じ実効判定（capability 込み）を使う。
        const { readOnlyEnforced } = decideEffectiveAskReadOnlyEnforcement({
          aiTool: session.aiTool,
          terminalMode: !!session.project?.terminalMode,
          agentHasPlanGateCapability: !isPlanGateCapabilityCheckEnabled(process.env.DEVRELAY_PLAN_GATE_CAPABILITY)
            || agentHasCapability(session.machineId, 'plan-gate-hook'),
        });

        const base = { askId, state, elapsedSeconds, readOnlyEnforced, aiTool: session.aiTool };

        if (state === 'answered') {
          // 進捗表示行（📊 Rate Limit / 🔧 …を使用中... / ⏳ terminal-mode 心拍）を除去してから返す
          // （2026-09-26 サイクル）。DEVRELAY_MCP_ANSWER_RAW=1 で従来どおり原文を返すキルスイッチ。
          const answer = isMcpAnswerRawMode(process.env)
            ? latestAiMessage!.content
            : sanitizeAiAnswer(latestAiMessage!.content);
          return {
            content: [{ type: 'text' as const, text: JSON.stringify({
              ...base,
              answer,
            }) }],
          };
        }
        if (state === 'running') {
          return {
            content: [{ type: 'text' as const, text: JSON.stringify({
              ...base,
              progressTail: truncateOnLineBoundary(progress!.output, BUILD_STATUS_TAIL_LENGTH, 'tail').content,
              message: 'Still investigating. This is partial output, not the final answer — poll again.',
            }) }],
          };
        }
        if (state === 'cancelled') {
          return {
            content: [{ type: 'text' as const, text: JSON.stringify({
              ...base,
              message: 'This question was cancelled.',
            }) }],
          };
        }
        if (state === 'failed') {
          return {
            content: [{ type: 'text' as const, text: JSON.stringify({
              ...base,
              message: `No response received within ${Math.floor(ASK_ANSWER_TIMEOUT_MS / 60000)} minutes. The agent may have failed silently.`,
            }) }],
          };
        }
        // queued
        return {
          content: [{ type: 'text' as const, text: JSON.stringify({
            ...base,
            message: 'Question is queued. Please wait and try again.',
          }) }],
        };
      }
    );
  }

  /**
   * cancel_submission — 未承認（plan 段階）の submission / 質問を取り消す
   *
   * 承認済み・実行中/完了済みのものは拒否する（2026-09-26 承認サイクルの人間判断: フル権限で
   * 走っている exec を途中で切ると作業ツリーが半端に壊れるため、安全側に倒す）。
   * cancel_submission 自体は既存 8 ツールに影響しないためキルスイッチの対象外とする
   * （ask 専用ではなく submit_instruction のプラン取り消しにも使うツールのため）。
   */
  server.tool(
    'cancel_submission',
    'Cancel an unapproved submission or question (from submit_instruction or ask_project) that has not ' +
    'been approved yet. Returns state "cancelled" on success, or "alreadyCancelled" if it was already ' +
    'cancelled (idempotent — not an error, safe to retry). Rejects with an error if the submission has ' +
    'already been approved via approve_implementation — an in-progress or completed implementation is ' +
    'never interrupted by this tool.',
    {
      submissionId: z.string().describe('The submissionId (from submit_instruction) or askId (from ask_project) to cancel'),
      projectId: z.string().optional().describe('Optional: the project ID, for an extra ownership check'),
    },
    async ({ submissionId, projectId }) => {
      const session = await prisma.session.findUnique({ where: { id: submissionId } });
      const guard = decideCancel({
        session: session ? {
          userId: session.userId,
          projectId: session.projectId,
          approvedAt: session.approvedAt,
          cancelledAt: session.cancelledAt,
        } : null,
        requestedUserId: userId,
        requestedProjectId: projectId,
      });

      if (!guard.ok) {
        if (guard.code === 'alreadyCancelled') {
          // 冪等成功として扱う（LLM のリトライに優しい設計。#294 の思想を踏襲）
          return {
            content: [{ type: 'text' as const, text: JSON.stringify({
              submissionId, state: 'alreadyCancelled', message: guard.message,
            }) }],
          };
        }
        console.warn(`⚠️ [MCP] cancel rejected: ${guard.code} (submissionId=${submissionId}, userId=${userId})`);
        return { content: [{ type: 'text' as const, text: JSON.stringify({ error: guard.message, code: guard.code }) }], isError: true };
      }

      // atomic claim（approve_implementation の claim と同じ行・同じ条件を争う。
      // buildCancelClaimWhere は approvedAt: null と cancelledAt: null の両方を条件にする）
      const cancelledAt = new Date();
      const claim = await prisma.session.updateMany({
        where: buildCancelClaimWhere(submissionId),
        data: { cancelledAt, status: 'ended', endedAt: cancelledAt },
      });

      if (claim.count !== 1) {
        // claim に負けた: 承認と衝突したか、他要求が既に取消済み。再読込して実状態を報告する。
        const fresh = await prisma.session.findUnique({ where: { id: submissionId }, select: { cancelledAt: true, approvedAt: true } });
        if (fresh?.cancelledAt) {
          return {
            content: [{ type: 'text' as const, text: JSON.stringify({
              submissionId, state: 'alreadyCancelled', message: 'This submission was already cancelled.',
            }) }],
          };
        }
        return {
          content: [{ type: 'text' as const, text: JSON.stringify({
            error: 'Cannot cancel: this submission has already been approved. Implementation is in progress or completed.',
            code: 'alreadyApproved',
          }) }],
          isError: true,
        };
      }

      // 読み取り専用ターン（plan 相の instruction、または質問）のみここに到達するため、
      // 途中で中断しても作業ツリーを汚さない（exec は claim 条件で構造的に除外されている）
      await cancelAiProcess(session!.machineId, submissionId);

      console.log(`📋 [MCP] AUDIT cancel: userId=${userId}, submissionId=${submissionId}, kind=${session!.kind ?? 'instruction'}`);

      return {
        content: [{ type: 'text' as const, text: JSON.stringify({
          submissionId, state: 'cancelled', message: 'Submission cancelled.',
        }) }],
      };
    }
  );
}
