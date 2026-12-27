/**
 * ドキュメント検索 API + クロスプロジェクトクエリ API
 *
 * Agent（Claude Code スキル）からマシントークン認証で呼び出される。
 * MessageFile のベクトル埋め込みを使ったセマンティック検索を提供。
 * また、他プロジェクトのエージェントに質問を送信するクロスプロジェクトクエリ機能を提供。
 *
 * エンドポイント:
 * - POST /api/agent/documents/search  — ベクトル類似検索
 * - GET  /api/agent/documents/:id     — ファイルテキスト内容取得
 * - POST /api/agent/ask-member        — クロスプロジェクトクエリ（プランモード）
 * - POST /api/agent/teamexec-member   — クロスプロジェクト実行依頼（exec モード）
 * - GET  /api/agent/members           — 登録済みメンバー一覧取得
 * - GET  /api/agent/messages          — 他プロジェクトの直近会話履歴取得（複数 AI 協議の土台、#324）
 */

import type { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import crypto from 'crypto';
import { prisma } from '../db/client.js';
import { searchSimilarDocuments } from '../services/embedding-service.js';
import { getOpenAiApiKey } from '../services/user-settings.js';
import { executeCrossProjectQuery, executeCrossProjectExec, isAgentConnected, cancelPendingCrossQuery, executeScaffold, getConnectedAgents, getAiToolList, agentHasCapability, getAgentAvailableAiTools } from '../services/agent-manager.js';
import { pickAvailableAiTool } from '../services/ai-tool-availability.js';
import { getSessionParticipants, addParticipant } from '../services/session-manager.js';
import type { AiTool, ManagementInfo } from '@devrelay/shared';
import { SCAFFOLD_TEMPLATE_DEFS, getScaffoldTemplateDef, AI_TOOL_NAMES, resolveDisplayModel } from '@devrelay/shared';
import { decideCrossTarget, pickInflightCrossSession, buildCrossTargetRejectionMessage, resolveCrossSourceLabel, ASK_INFLIGHT_WINDOW_MS } from '../services/cross-query-guard.js';
import { resolveCrossTeamAccess } from '../services/cross-team-authz.js';
import { buildCrossTeamDenyLog, isCrossAskIsolationEnabled, isPlanGateCapabilityCheckEnabled } from '../services/cross-team-guard.js';
import { decideAskReadOnlyEnforcement } from '../services/ask-guard.js';
import { decideCrossAskIsolation, buildCrossAskIsolationDenialMessage, buildCrossAskIsolationDenyLog } from '../services/cross-ask-isolation-rules.js';
import { decideSharedInvestigation, isSharedInvestigationEnabled } from '../services/shared-investigation-rules.js';
import { resolveOrgFlag } from '../services/org-feature-defaults.js';
import { recordCrossTeamAudit } from '../services/cross-team-audit.js';
import { countRecentCrossSessions } from '../services/cross-session-stats.js';
import { excludeTaskSessions } from '../services/thread-scope.js';

/**
 * #294: クロスプロジェクト連携のループ防止パラメータ
 *
 * 2026-08-13 の暴走事故（dangou-card ⇄ Windows 側 pixblog の teamexec 無限ピンポン、
 * 8 分で 30 ホップ超）を受けて追加。既存のループ検出は「同一マシン内」限定だったため、
 * マシンをまたぐ往復では一度も発火しなかった。
 */
/** ホップ判定・レート集計の時間窓（5 分） */
const CROSS_RATE_WINDOW_MS = 5 * 60 * 1000;
/** 転送ホップ判定で「実行中」とみなす teamexec セッションの最大経過時間（65 分＝ask.sh の curl 60 分 + 余裕） */
const CROSS_INFLIGHT_WINDOW_MS = 65 * 60 * 1000;
/** 同一ターゲットへの teamexec 上限（5 分あたり） */
const TEAMEXEC_TARGET_LIMIT = 5;
/** ユーザー全体の teamexec 上限（5 分あたり・宛先を変えて回り続けるケースの backstop） */
const TEAMEXEC_USER_LIMIT = 12;
/** 同一ターゲットへの ask 上限（5 分あたり・読み取り専用なので緩め） */
const ASK_TARGET_LIMIT = 8;
/** ユーザー全体の ask 上限（5 分あたり） */
const ASK_USER_LIMIT = 20;

/**
 * 429 応答に必ず添える共通の注意文
 * AI が「文面を変えて再送」でガードを回避するのを防ぐ（今回の事故で実際に 15 回再送された）
 */
const NO_RETRY_NOTE = '同じ依頼を文面を変えて再送しないでください。ユーザーに状況を報告して停止してください。';

/**
 * #294: 発信元マシンが teamexec を実行中か（＝この依頼が「転送ホップ」か）を判定する
 *
 * teamexec で起動されたセッションの中からさらに teamexec を発行すると A→B→A のピンポンになるため、
 * 転送ホップは禁止する。取り残された active セッションで永久ブロックしないよう時間窓で絞る。
 *
 * @param machineId 発信元マシン ID
 * @returns 実行中の teamexec セッション ID。無ければ null
 */
async function findInflightTeamExec(machineId: string): Promise<string | null> {
  const inflight = await prisma.session.findFirst({
    where: {
      machineId,
      id: { startsWith: 'teamexec_' },
      status: 'active',
      startedAt: { gte: new Date(Date.now() - CROSS_INFLIGHT_WINDOW_MS) },
    },
    select: { id: true },
  });
  return inflight?.id ?? null;
}

/**
 * ask / teamexec の「依頼元プロジェクト名」表示ラベルを解決する（2026-10-22 TruckBoard 誤表示の根治）。
 *
 * 発信元マシン配下の生存プロジェクトと機体名を引いて `resolveCrossSourceLabel()`（純関数、
 * `cross-query-guard.ts`）に渡すだけの薄い DB ラッパー。判定ロジック本体はそちらを参照。
 *
 * @param machineId 発信元マシン ID
 * @param callerProjectPath 発信元 Agent の自己申告 projectPath（#348 の `DEVRELAY_PROJECT`。未送信なら undefined）
 * @returns 表示用ラベル文字列（`resolveCrossSourceLabel()` の `label`。常に非空）
 */
async function resolveCrossSourceProjectName(
  machineId: string,
  callerProjectPath: string | null | undefined,
): Promise<{ label: string; source: 'path' | 'soleProject' | 'machine' }> {
  const candidates = await prisma.project.findMany({
    where: { machineId, deletedAt: null },
    select: { name: true, displayName: true, path: true },
  });
  const machine = await prisma.machine.findUnique({
    where: { id: machineId },
    select: { name: true, displayName: true },
  });
  const machineLabel = machine?.displayName ?? machine?.name ?? 'unknown';
  return resolveCrossSourceLabel({ callerProjectPath, candidates, machineLabel });
}

/**
 * #295 / クロスユーザー Team（Phase 1）: ask / teamexec の宛先認可の単一の拡張点。
 *
 * 同一ユーザー（`targetMachineUserId === callerUserId`）の場合は #295 の既存ロジックに
 * 完全に委譲する（1 バイトも変えない）。別ユーザーの場合は `allowCrossUser` が true かつ
 * `DEVRELAY_CROSS_TEAM` が有効なときのみ、`CrossTeamGrant` の有無で判定する
 * （`cross-team-authz.ts` の `resolveCrossTeamAccess` に委譲）。
 *
 * 404 規約: クロスユーザーの拒否は呼び出し側で必ず 404（存在を漏らさない）にすること。
 * 同一ユーザーの「Team 未登録」403 案内（`buildUnregisteredTargetMessage`）とは経路を分ける。
 */
export interface CrossTargetAccessInput {
  callerMachineId: string;
  callerUserId: string;
  targetProjectId: string;
  /** 宛先マシンの現在の所有者（呼び出し側が既に取得済みの targetProject.machine.userId をそのまま渡す） */
  targetMachineUserId: string;
  mode: 'ask' | 'exec';
  /**
   * true の場合のみ、別ユーザー宛の grant 判定を試みる。false（既定）のエンドポイントでは、
   * 別ユーザー宛は常に拒否される（従来の 404/403 と同じ）。
   * GET /api/agent/messages・raw-completion-api.ts は意図的に false のまま
   * （やらないこと §6: クロスユーザー非対応で据え置き）。
   */
  allowCrossUser?: boolean;
}

export interface CrossTargetAccessResult {
  allowed: boolean;
  /** Team 未作成ユーザーの移行措置で通したか（同一ユーザー経路のみ true になり得る） */
  legacy: boolean;
  /** true = targetMachineUserId !== callerUserId（クロスユーザー経路） */
  crossUser: boolean;
  /** AI 実行・モデル・言語・課金・Session.userId に使う（宛先マシン所有者） */
  executorUserId: string;
  /** 監査・レート制限・Session.requestedByUserId に使う（依頼者） */
  requesterUserId: string;
  grantId?: string;
  teamId?: string;
}

export async function checkCrossTargetAllowed(input: CrossTargetAccessInput): Promise<CrossTargetAccessResult> {
  const { callerMachineId, callerUserId, targetProjectId, targetMachineUserId, mode, allowCrossUser = false } = input;

  if (targetMachineUserId === callerUserId) {
    // 同一ユーザー: #295 の既存ロジックを一切変更しない
    const registered = await prisma.teamMember.count({
      where: {
        projectId: targetProjectId,
        team: { members: { some: { project: { machineId: callerMachineId } } } },
      },
    });
    if (registered > 0) {
      return { allowed: true, legacy: false, crossUser: false, executorUserId: callerUserId, requesterUserId: callerUserId };
    }
    const teamCount = await prisma.team.count({ where: { userId: callerUserId } });
    if (teamCount === 0) {
      return { allowed: true, legacy: true, crossUser: false, executorUserId: callerUserId, requesterUserId: callerUserId };
    }
    return { allowed: false, legacy: false, crossUser: false, executorUserId: callerUserId, requesterUserId: callerUserId };
  }

  // クロスユーザー: allowCrossUser が false のエンドポイントは判定すら試みず常に拒否
  if (!allowCrossUser) {
    return { allowed: false, legacy: false, crossUser: true, executorUserId: targetMachineUserId, requesterUserId: callerUserId };
  }

  const decision = await resolveCrossTeamAccess({
    callerMachineId,
    callerUserId,
    targetProjectId,
    targetOwnerUserId: targetMachineUserId,
    mode,
  });
  if (!decision.allowed) {
    console.log(buildCrossTeamDenyLog({
      callerMachineId,
      targetProjectName: targetProjectId,
      mode,
      denyReason: decision.denyReason ?? 'noGrant',
    }));
  }
  return {
    allowed: decision.allowed,
    legacy: false,
    crossUser: true,
    executorUserId: targetMachineUserId,
    requesterUserId: callerUserId,
    grantId: decision.grantId,
    teamId: decision.teamId,
  };
}

/**
 * #295: 未登録の宛先を拒否する際の案内文を組み立てる
 * 登録済みの宛先一覧を添えて、AI が別プロジェクトへ当てずっぽうに送り直さないようにする
 */
async function buildUnregisteredTargetMessage(machineId: string, targetName: string, callerUserId: string): Promise<string> {
  const allowed = await prisma.teamMember.findMany({
    where: { team: { members: { some: { project: { machineId } } } } },
    include: {
      team: { select: { name: true, userId: true } },
      project: { include: { machine: { select: { name: true, displayName: true, userId: true } } } },
    },
  });
  // クロスユーザー Team（Phase 1）の情報漏えい対策: GET /api/agent/members と同じ理由で、
  // 自分が Team オーナーでも自分の行でもないメンバーは案内文に含めない（キルスイッチ OFF では無影響）。
  const list = allowed
    .filter(m => m.team.userId === callerUserId || m.project.machine.userId === callerUserId)
    .map(m => `  - ${m.project.displayName ?? m.project.name} (${m.project.machine.displayName || m.project.machine.name}) [${m.team.name}]`)
    .join('\n');
  return `未登録の宛先です: ${targetName}\n`
    + 'ask / teamexec で送れるのは Team に登録されたプロジェクトだけです。\n'
    + (list ? `登録済みの宛先:\n${list}\n` : 'このマシンには登録済みの宛先がありません。\n')
    + `WebUI の Team ページで宛先プロジェクトを登録してください。${NO_RETRY_NOTE}`;
}

/**
 * マシントークンから userId を取得する認証ヘルパー
 * Authorization: Bearer <machine_token> ヘッダーを使用
 *
 * @param request - Fastify リクエスト
 * @returns userId。認証失敗時は null
 */
async function authenticateByMachineToken(request: FastifyRequest): Promise<string | null> {
  const authHeader = request.headers.authorization;
  if (!authHeader?.startsWith('Bearer ')) {
    return null;
  }

  const token = authHeader.replace('Bearer ', '').trim();
  if (!token) {
    return null;
  }

  // マシントークンで Machine を検索し、userId を取得
  const machine = await prisma.machine.findFirst({
    where: { token, deletedAt: null },
    select: { userId: true },
  });

  return machine?.userId ?? null;
}

/**
 * マシントークンから userId と machineId を取得する認証ヘルパー
 */
export async function authenticateByMachineTokenFull(request: FastifyRequest): Promise<{ userId: string; machineId: string } | null> {
  const authHeader = request.headers.authorization;
  if (!authHeader?.startsWith('Bearer ')) return null;

  const token = authHeader.replace('Bearer ', '').trim();
  if (!token) return null;

  const machine = await prisma.machine.findFirst({
    where: { token, deletedAt: null },
    select: { id: true, userId: true },
  });

  return machine ? { userId: machine.userId, machineId: machine.id } : null;
}

/**
 * ドキュメント API ルートを登録
 */
export function registerDocumentApiRoutes(app: FastifyInstance) {
  /**
   * POST /api/agent/documents/search
   * ベクトル類似検索: クエリテキストに類似するファイルを検索
   *
   * Body: { query: string, limit?: number }
   * 認証: Authorization: Bearer <machine_token>
   * レスポンス: { results: [{ id, filename, mimeType, size, direction, textContent, similarity, createdAt, sessionId, projectName }] }
   */
  app.post('/api/agent/documents/search', async (request: FastifyRequest, reply: FastifyReply) => {
    // マシントークン認証
    const userId = await authenticateByMachineToken(request);
    if (!userId) {
      return reply.status(401).send({ error: 'Invalid or missing machine token' });
    }

    // リクエストボディのバリデーション
    const { query, limit } = (request.body || {}) as { query?: string; limit?: number };
    if (!query || typeof query !== 'string' || query.trim().length === 0) {
      return reply.status(400).send({ error: 'query is required' });
    }

    // OpenAI API キーを取得（クエリの embedding 生成に必要）
    const apiKey = await getOpenAiApiKey(userId);
    if (!apiKey) {
      return reply.status(400).send({
        error: 'OpenAI API key not configured. Set it in WebUI Settings.',
      });
    }

    try {
      const searchLimit = Math.min(Math.max(limit || 5, 1), 20);
      const results = await searchSimilarDocuments(userId, query.trim(), apiKey, searchLimit);

      // textContent が長すぎる場合は先頭部分のみ返す（スキル側で --get で全文取得可能）
      const trimmedResults = results.map(r => ({
        ...r,
        textContent: r.textContent && r.textContent.length > 2000
          ? r.textContent.substring(0, 2000) + '\n... (truncated, use --get to fetch full content)'
          : r.textContent,
      }));

      return reply.send({ results: trimmedResults });
    } catch (error: any) {
      console.error('[DocumentAPI] Search error:', error.message);
      return reply.status(500).send({ error: 'Search failed: ' + error.message });
    }
  });

  /**
   * GET /api/agent/documents/:id
   * ファイルのテキスト内容を取得
   *
   * 認証: Authorization: Bearer <machine_token>
   * レスポンス: { id, filename, mimeType, size, direction, textContent, embeddingStatus, createdAt }
   */
  app.get('/api/agent/documents/:id', async (request: FastifyRequest, reply: FastifyReply) => {
    // マシントークン認証
    const userId = await authenticateByMachineToken(request);
    if (!userId) {
      return reply.status(401).send({ error: 'Invalid or missing machine token' });
    }

    const { id } = request.params as { id: string };

    // ファイルを取得（ユーザー認可チェック込み）
    const file = await prisma.messageFile.findUnique({
      where: { id },
      select: {
        id: true,
        filename: true,
        mimeType: true,
        size: true,
        direction: true,
        textContent: true,
        embeddingStatus: true,
        createdAt: true,
        message: {
          select: {
            session: {
              select: { userId: true },
            },
          },
        },
      },
    });

    if (!file || file.message.session.userId !== userId) {
      return reply.status(404).send({ error: 'File not found' });
    }

    // message リレーションは返さない
    const { message: _message, ...fileData } = file;
    return reply.send(fileData);
  });

  // ---------------------------------------------------------------------------
  // GET /api/agent/inventory
  // ユーザーの全マシン・全プロジェクト一覧（Team に依存しない）
  // Manager のインベントリ確認用。devrelay-list-inventory スキルから呼び出される。
  //
  // 認証: Authorization: Bearer <machine_token>
  // ---------------------------------------------------------------------------
  app.get('/api/agent/inventory', async (request: FastifyRequest, reply: FastifyReply) => {
    const auth = await authenticateByMachineTokenFull(request);
    if (!auth) {
      return reply.status(401).send({ error: 'Invalid or missing machine token' });
    }

    // ユーザーの全マシン・全プロジェクトを取得（Team 登録不要）
    const machines = await prisma.machine.findMany({
      where: { userId: auth.userId, deletedAt: null },
      include: {
        projects: {
          where: { deletedAt: null }, // ソフトデリート済みプロジェクトを除外（#323）
          orderBy: { lastUsedAt: 'desc' },
        },
      },
      orderBy: { updatedAt: 'desc' },
    });

    // connectedAgents Map でオンライン判定（api.ts の /api/machines と同パターン）
    const connectedAgentIds = getConnectedAgents();

    return reply.send(machines.map(m => ({
      machine: m.displayName || m.name,
      machineName: m.name,
      machineId: m.id,
      online: connectedAgentIds.has(m.id),
      projects: m.projects.map(p => ({
        name: p.displayName ?? p.name,
        originalName: p.name,
        id: p.id,
        path: p.path,
        description: (p as any).description ?? null,
        defaultAi: p.defaultAi,
      })),
    })));
  });

  /**
   * GET /api/agent/members
   * このマシンのプロジェクトと同じチームに属するメンバー一覧を取得
   * スキルから呼び出されて利用可能なメンバーを確認する（ask-member / teamexec 用）
   *
   * 認証: Authorization: Bearer <machine_token>
   */
  app.get('/api/agent/members', async (request: FastifyRequest, reply: FastifyReply) => {
    const auth = await authenticateByMachineTokenFull(request);
    if (!auth) {
      return reply.status(401).send({ error: 'Invalid or missing machine token' });
    }

    // このマシンのプロジェクトが属するチームのメンバーを取得
    const teamMembers = await prisma.teamMember.findMany({
      where: {
        team: {
          members: { some: { project: { machineId: auth.machineId } } },
        },
      },
      include: {
        team: { select: { name: true, userId: true } },
        project: {
          include: { machine: { select: { id: true, name: true, displayName: true, status: true, userId: true } } },
        },
      },
    });

    // クロスユーザー Team（Phase 1）の情報漏えい対策: このクエリは「auth.machineId のプロジェクトが
    // 属する Team」の全メンバーを返すため、自分がその Team のオーナーでない単なる招待先
    // （grantee）の立場で呼んだ場合、同じ Team に居る他の招待メンバーのプロジェクト名・マシン名まで
    // 見えてしまう。Team オーナー本人、または自分自身の行（自分のプロジェクト）以外は除外する。
    // キルスイッチ OFF の既存データでは Team の全メンバーが同一所有者（#295 の単一ユーザー gate）
    // のため、この filter は何も除外せず挙動不変。
    const visibleTeamMembers = teamMembers.filter(
      (m) => m.team.userId === auth.userId || m.project.machine.userId === auth.userId,
    );

    // 同一マシン上の別プロジェクトも表示（isSameMachine マーク付き）
    return reply.send(visibleTeamMembers
      .map(m => ({
        teamName: m.team.name,
        memberProjectName: m.project.displayName ?? m.project.name,
        memberProjectOriginalName: m.project.name,
        memberProjectId: m.project.id,
        // #348: 自己宛判定（ask.sh 側の自己除外）に使う。projectPath そのもの
        memberProjectPath: m.project.path,
        memberMachineName: m.project.machine.displayName || m.project.machine.name,
        memberMachineStatus: m.project.machine.status,
        isSameMachine: m.project.machineId === auth.machineId,
      }))
    );
  });

  /**
   * GET /api/agent/messages
   * 他プロジェクトの直近の会話履歴（Message）を取得する（複数 AI 協議の土台、#324）。
   * ask-member とは異なり相手の AI セッションは起動しない（純粋な DB read、課金なし）。
   *
   * クエリパラメータ:
   *   - projectId (必須): 対象プロジェクトの ID（名前解決はスキル側の /api/agent/members + jq で行う。
   *     ask-member と同じ設計 — サーバ側に2本目の名前解決ロジックを作らない）
   *   - limit (任意): 直近何件（既定 20 / 上限 50）
   *   - role (任意): 'user' | 'assistant'（省略時は両方。'system' は既定で含めない）
   *
   * 認証: Authorization: Bearer <machine_token>
   * 権限: ask-member と同じ所有者チェック(404) + #295 Team 登録チェック(403) を両方適用
   * レスポンス: { project, projectId, count, messages: [{ role, content, model?, createdAt }] }（時系列昇順）
   */
  app.get('/api/agent/messages', async (request: FastifyRequest, reply: FastifyReply) => {
    const auth = await authenticateByMachineTokenFull(request);
    if (!auth) {
      return reply.status(401).send({ error: 'Invalid or missing machine token' });
    }

    const { projectId, limit: rawLimit, role: rawRole } =
      (request.query || {}) as { projectId?: string; limit?: string; role?: string };

    if (!projectId) {
      return reply.status(400).send({ error: 'projectId is required' });
    }

    // limit: 既定20 / 上限50（mcp/tools.ts の get_conversation_history と同じ clamp 方式）
    const parsedLimit = rawLimit ? parseInt(rawLimit, 10) : 20;
    const limit = Math.min(Math.max(Number.isNaN(parsedLimit) ? 20 : parsedLimit, 1), 50);

    // role: API 表記 → DB 表記（DB は 'user' | 'ai' | 'system'。'system' は既定で除外）
    let roleFilter: { in: string[] };
    if (rawRole === undefined) {
      roleFilter = { in: ['user', 'ai'] };
    } else if (rawRole === 'user') {
      roleFilter = { in: ['user'] };
    } else if (rawRole === 'assistant') {
      roleFilter = { in: ['ai'] };
    } else {
      return reply.status(400).send({ error: "role must be 'user' or 'assistant'" });
    }

    // 所有者チェック（ask-member と同形。404 に統一）
    const targetProject = await prisma.project.findUnique({
      where: { id: projectId },
      include: { machine: { select: { id: true, userId: true, deletedAt: true } } },
    });
    if (!targetProject || targetProject.machine.userId !== auth.userId || targetProject.machine.deletedAt) {
      return reply.status(404).send({ error: 'Target project not found' });
    }

    // #295: Team 登録済みの宛先だけ（ask-member と同じゲート。読み取りにも最小権限として適用）
    // クロスユーザー非対応（やらないこと §6）: allowCrossUser は常に false。
    // 474 の所有者チェックで既に targetProject.machine.userId === auth.userId が確定しているため
    // 同一ユーザー経路のみを通る（#295 の既存ロジックは 1 バイトも変わらない）。
    const gate = await checkCrossTargetAllowed({
      callerMachineId: auth.machineId,
      callerUserId: auth.userId,
      targetProjectId: projectId,
      targetMachineUserId: targetProject.machine.userId,
      mode: 'ask',
      allowCrossUser: false,
    });
    if (!gate.allowed) {
      return reply.status(403).send({
        error: await buildUnregisteredTargetMessage(auth.machineId, targetProject.name, auth.userId),
      });
    }

    // 直近 limit 件を新しい順に取得し、時系列昇順に戻す（get_conversation_history の asc+take とは異なり「直近 N 件」を狙う）
    const rows = await prisma.message.findMany({
      where: { session: { projectId, userId: auth.userId, ...excludeTaskSessions() }, role: roleFilter },
      select: { role: true, content: true, usageData: true, createdAt: true },
      orderBy: { createdAt: 'desc' },
      take: limit,
    });

    const messages = rows.reverse().map((m) => {
      // Message に model カラムは無いため usageData から抽出。
      // 使用モデル誤判定根治サイクル（2026-12-03）: 従来は modelUsage の全キーを `join(', ')`
      // していたため、セッションタイトル生成（Haiku）等の内部呼び出しも本体モデルと並記されて
      // いた。`resolveDisplayModel()`（本体モデル1件のみを選ぶ）に差し替える。
      const usage = m.usageData as { model?: string; modelUsage?: Record<string, unknown> } | null;
      const model = resolveDisplayModel(usage) ?? undefined;
      return {
        role: m.role === 'ai' ? 'assistant' : m.role,
        content: m.content,
        ...(model ? { model } : {}),
        createdAt: m.createdAt.toISOString(),
      };
    });

    return reply.send({
      project: targetProject.displayName ?? targetProject.name,
      projectId: targetProject.id,
      count: messages.length,
      messages,
    });
  });

  /**
   * POST /api/agent/ask-member
   * クロスプロジェクトクエリ: 他プロジェクトのエージェントに質問を送信
   * ターゲットプロジェクトで新しい Claude セッションを起動し、回答を待つ
   *
   * Body: { targetProjectId: string, question: string, ai?: AiTool }
   *   - ai (任意, #325): 対象プロジェクトの defaultAi を無視し、この ask セッションだけ使用 AI を上書きする。
   *     指定 AI が対象マシンで利用不可の場合は 400 で明示エラー（defaultAi への静かなフォールバックはしない）。
   *     省略時は従来どおり defaultAi を使用（Council v1 の土台。teamexec-member には影響しない）。
   * 認証: Authorization: Bearer <machine_token>
   * レスポンス: { answer: string }
   */
  app.post('/api/agent/ask-member', async (request: FastifyRequest, reply: FastifyReply) => {
    const auth = await authenticateByMachineTokenFull(request);
    if (!auth) {
      return reply.status(401).send({ error: 'Invalid or missing machine token' });
    }

    const { targetProjectId, question, ai, callerProjectPath } = (request.body || {}) as { targetProjectId?: string; question?: string; ai?: string; callerProjectPath?: string };
    if (!targetProjectId || !question) {
      return reply.status(400).send({ error: 'targetProjectId and question are required' });
    }

    // ターゲットプロジェクトの存在確認（所有権チェックは下の checkCrossTargetAllowed に一本化）
    const targetProject = await prisma.project.findUnique({
      where: { id: targetProjectId },
      include: { machine: { select: { id: true, userId: true, status: true, deletedAt: true, name: true, displayName: true } } },
    });

    if (!targetProject || targetProject.machine.deletedAt) {
      return reply.status(404).send({ error: 'Target project not found' });
    }

    // #295 / クロスユーザー Team（Phase 1）: 単一の拡張点。同一ユーザーなら既存ロジックのまま、
    // 別ユーザーなら DEVRELAY_CROSS_TEAM が有効かつ CrossTeamGrant（askAllowed）が有効な場合のみ許可する。
    const askAllowed = await checkCrossTargetAllowed({
      callerMachineId: auth.machineId,
      callerUserId: auth.userId,
      targetProjectId,
      targetMachineUserId: targetProject.machine.userId,
      mode: 'ask',
      allowCrossUser: true,
    });
    if (!askAllowed.allowed) {
      if (askAllowed.crossUser) {
        // 404 規約: クロスユーザーの拒否は存在を漏らさない（同一ユーザーの 403 未登録案内とは別経路）
        recordCrossTeamAudit({
          requesterUserId: askAllowed.requesterUserId,
          executorUserId: askAllowed.executorUserId,
          projectId: targetProjectId,
          mode: 'ask',
          action: 'denied',
        });
        return reply.status(404).send({ error: 'Target project not found' });
      }
      console.log(`🚫 Cross-query target not registered: ${auth.machineId} → ${targetProject.name}`);
      return reply.status(403).send({ error: await buildUnregisteredTargetMessage(auth.machineId, targetProject.name, auth.userId) });
    }
    if (askAllowed.legacy) {
      console.log(`⚠️ Cross-query allowed without team registration (no teams yet): → ${targetProject.name}`);
    }
    // クロスユーザー時の 2 つの userId（§2 の分離。設計判断は rules/project.md 参照）:
    // executorUserId = 宛先マシン所有者（AI 実行・モデル・言語・課金・Session.userId に使う）
    // requesterUserId = 依頼者（監査・レート制限・Session.requestedByUserId に使う）
    // 同一ユーザー経路では両者は常に auth.userId と同値（挙動不変）。
    const executorUserId = askAllowed.executorUserId;
    const requesterUserId = askAllowed.requesterUserId;

    // #348: 入口の防御（自己宛 → 400 / 実行中の宛先 → 429）。旧 Agent（callerProjectPath 未送信）は
    // fail-open で通す（decideCrossTarget 内部の unverified 判定）
    {
      const inflightRows = await prisma.session.findMany({
        where: { projectId: targetProjectId, id: { startsWith: 'crossquery_' }, status: 'active' },
        select: { id: true, startedAt: true },
      });
      const inflight = pickInflightCrossSession(inflightRows, Date.now(), ASK_INFLIGHT_WINDOW_MS);
      const decision = decideCrossTarget({
        mode: 'ask',
        callerMachineId: auth.machineId,
        targetMachineId: targetProject.machine.id,
        callerProjectPath: callerProjectPath ?? null,
        targetProjectPath: targetProject.path,
        inflightSessionId: inflight?.id ?? null,
      });
      if (!decision.allowed) {
        console.log(`🚫 Cross-query guard (${decision.reason}): ${auth.machineId} → ${targetProject.name}`);
        return reply.status(decision.status).send({
          error: buildCrossTargetRejectionMessage(decision, { mode: 'ask', targetProjectName: targetProject.name, noRetryNote: NO_RETRY_NOTE }),
        });
      }
    }

    if (targetProject.machine.status !== 'online' || !isAgentConnected(targetProject.machine.id)) {
      return reply.status(503).send({ error: `Agent for ${targetProject.name} is offline` });
    }

    // #325: `--ai` が明示指定された場合のみ検証する。省略時はこのブロックを一切通らない
    // （＝既存挙動を1バイトも変えない。Council v1 の土台として ask 1回だけ AI を上書きできるようにする）
    let effectiveAi: AiTool = targetProject.defaultAi as AiTool;
    if (ai !== undefined) {
      if (!Object.prototype.hasOwnProperty.call(AI_TOOL_NAMES, ai)) {
        return reply.status(400).send({
          error: `Unknown AI: '${ai}'. Valid: ${Object.keys(AI_TOOL_NAMES).join(', ')}`,
        });
      }
      const machineLabel = targetProject.machine.displayName || targetProject.machine.name;
      let available: AiTool[];
      try {
        // getAiToolList は sessionId をエコーバックにしか使わないため、未作成の一時 ID を渡しても安全
        const listResult = await getAiToolList(targetProject.machine.id, `aicheck_${crypto.randomUUID()}`);
        available = listResult.available;
      } catch (err: any) {
        console.error(`🚫 Failed to query available AI tools on ${machineLabel}:`, err?.message);
        return reply.status(503).send({ error: `Failed to query available AI tools on ${machineLabel}: ${err?.message}` });
      }
      if (!available.includes(ai as AiTool)) {
        // 明示指定された AI が対象マシンに無い場合は静かなフォールバックをせず、明示エラーで停止する
        return reply.status(400).send({
          error: `AI '${ai}' is not available on machine '${machineLabel}'. Available: ${available.join(', ') || '(none)'}`,
        });
      }
      effectiveAi = ai as AiTool;
    }

    // サイクルG（クロス ask の既存バグ修正）: クロスユーザー ask に限り、
    // (a) 宛先 Agent が 'cross-ask-isolation' capability を申告しているか、
    // (b) 読み取り専用を権限で強制できる実効 AI か（devin/gemini/claude+terminalMode は不可）
    // を Session 作成より前に検証する（`cross-ask-runner.ts` の `runCrossProjectAsk()` と同じ判定。
    // 本エンドポイントはそちらを経由しないため個別に検証する）。
    let askStatePolicy: 'isolated' | undefined;
    {
      // ai 未指定（defaultAi のまま）のときだけ Agent 側の無断差し替えを先読みする
      // （ai 明示指定時は直前のブロックで対象機に実在することを確認済みのため不要）。
      const resolvedAiToolForIsolation = ai !== undefined
        ? effectiveAi
        : pickAvailableAiTool(effectiveAi, getAgentAvailableAiTools(targetProject.machine.id), []);
      const isolation = decideCrossAskIsolation({
        isCrossUser: askAllowed.crossUser,
        isolationEnabled: isCrossAskIsolationEnabled(process.env.DEVRELAY_CROSS_ASK_ISOLATION),
        agentHasIsolationCapability: agentHasCapability(targetProject.machine.id, 'cross-ask-isolation'),
        // サイクルS1（2026-11-12）: プランモードの Bash ゲートを PreToolUse フックで実装済みの
        // Agent（linux/macos）かを見る。未申告（旧 Agent・windows）は fail-closed で断る。
        // DEVRELAY_PLAN_GATE_CAPABILITY=0 なら常に true（このチェックだけの緊急ロールバック）。
        agentHasPlanGateCapability: !isPlanGateCapabilityCheckEnabled(process.env.DEVRELAY_PLAN_GATE_CAPABILITY)
          || agentHasCapability(targetProject.machine.id, 'plan-gate-hook'),
        readOnlyEnforced: decideAskReadOnlyEnforcement({ aiTool: resolvedAiToolForIsolation, terminalMode: targetProject.terminalMode }).readOnlyEnforced,
      });
      if (!isolation.allowed) {
        console.log(buildCrossAskIsolationDenyLog({ requesterUserId, targetProjectName: targetProject.name, reason: isolation.reason }));
        if (askAllowed.crossUser) {
          recordCrossTeamAudit({
            requesterUserId, executorUserId, teamId: askAllowed.teamId ?? null,
            projectId: targetProjectId, mode: 'ask', action: 'denied',
            grantId: askAllowed.grantId ?? null, detail: { reason: isolation.reason },
          });
        }
        return reply.status(403).send({ error: buildCrossAskIsolationDenialMessage(isolation, targetProject.name) });
      }
      askStatePolicy = isolation.statePolicy ?? undefined;
    }

    // 共用調査モードサイクル（2026-12-05）: cross-ask-runner.ts の同名ブロックと同じ判定
    // （本エンドポイントは runCrossProjectAsk() を経由しないため個別に評価する）。
    let askCrossBashAllow: string[] | undefined;
    if (askAllowed.crossUser) {
      const sharedInvestigation = decideSharedInvestigation({
        envEnabled: await resolveOrgFlag(executorUserId, 'sharedInvestigation', isSharedInvestigationEnabled(process.env.DEVRELAY_SHARED_INVESTIGATION)),
        projectEnabled: targetProject.sharedInvestigation,
        toolsRaw: targetProject.sharedInvestigationTools,
        capabilityDeclared: agentHasCapability(targetProject.machine.id, 'cross-ask-shared-investigation-strict'),
      });
      if (sharedInvestigation.bashAllowed) {
        askCrossBashAllow = [...sharedInvestigation.rules];
      }
    }

    // ループ検出: 同一マシンから同一ターゲットへの直近5分以内の crossquery セッションが3回以上あれば拒否
    if (targetProject.machine.id === auth.machineId) {
      const recentCount = await prisma.session.count({
        where: {
          projectId: targetProjectId,
          id: { startsWith: 'crossquery_' },
          startedAt: { gte: new Date(Date.now() - CROSS_RATE_WINDOW_MS) },
        },
      });
      if (recentCount >= 3) {
        console.log(`🔁 Cross-query loop detected: ${auth.machineId} → ${targetProject.name} (${recentCount} times in 5min)`);
        return reply.status(429).send({ error: `ループ検出: 同一マシンから ${targetProject.name} への問い合わせが5分以内に${recentCount}回発生しています。自分自身に問い合わせている可能性があります。${NO_RETRY_NOTE}` });
      }
    }

    // #294 レート制限（マシン横断の backstop）: 質問は読み取り専用のため teamexec より緩い閾値。
    // 転送ホップ自体は禁止しない（B が C に事実確認する正当な用途があるため）
    const askTargetRecent = await countRecentCrossSessions('crossquery_', auth.userId, targetProjectId);
    if (askTargetRecent >= ASK_TARGET_LIMIT) {
      console.log(`🔁 Cross-query rate limit (target): → ${targetProject.name} (${askTargetRecent} times in 5min)`);
      return reply.status(429).send({
        error: `レート制限: ${targetProject.name} への問い合わせが5分以内に${askTargetRecent}回発生しています（上限${ASK_TARGET_LIMIT}回）。問い合わせがループしている可能性があります。${NO_RETRY_NOTE}`,
      });
    }
    const askUserRecent = await countRecentCrossSessions('crossquery_', auth.userId);
    if (askUserRecent >= ASK_USER_LIMIT) {
      console.log(`🔁 Cross-query rate limit (user): ${auth.userId} (${askUserRecent} times in 5min)`);
      return reply.status(429).send({
        error: `レート制限: 問い合わせが5分以内に${askUserRecent}回発生しています（全プロジェクト合計の上限${ASK_USER_LIMIT}回）。問い合わせがプロジェクト間でループしている可能性があります。${NO_RETRY_NOTE}`,
      });
    }

    // 送信元マシンのプロジェクト名を取得（クロスクエリの送信元表示用。2026-10-22 TruckBoard 誤表示の根治）
    const { label: sourceProjectName, source: sourceProjectNameSource } = await resolveCrossSourceProjectName(auth.machineId, callerProjectPath);

    // 一時セッションを作成（userId は宛先マシン所有者 = executorUserId。同一ユーザー経路では
    // auth.userId と同値のため既存行と完全に同じ。requestedByUserId はクロスユーザー時のみ記録する）
    const tempSessionId = `crossquery_${crypto.randomUUID()}`;
    const tempSession = await prisma.session.create({
      data: {
        id: tempSessionId,
        userId: executorUserId,
        machineId: targetProject.machine.id,
        projectId: targetProjectId,
        aiTool: effectiveAi,
        status: 'active',
        lastActiveAt: new Date(),
        ...(askAllowed.crossUser ? { requestedByUserId: requesterUserId } : {}),
      },
    });
    if (askAllowed.crossUser) {
      recordCrossTeamAudit({
        requesterUserId,
        executorUserId,
        teamId: askAllowed.teamId ?? null,
        projectId: targetProjectId,
        sessionId: tempSessionId,
        mode: 'ask',
        action: 'request',
        grantId: askAllowed.grantId ?? null,
      });
    }

    // ユーザーメッセージを保存（Conversations ページで表示するため）
    await prisma.message.create({
      data: {
        sessionId: tempSessionId,
        role: 'user',
        content: question,
        platform: 'api',
        sourceProjectName,
      },
    });

    // 発信元マシンのアクティブセッションの参加者をコピー（承認通知の中継用）
    const originSessionAsk = await prisma.session.findFirst({
      where: { machineId: auth.machineId, status: 'active', AND: [{ id: { not: { startsWith: 'crossquery_' } } }, excludeTaskSessions()] },
      orderBy: { startedAt: 'desc' },
    });
    if (originSessionAsk) {
      const originParticipants = getSessionParticipants(originSessionAsk.id);
      for (const p of originParticipants) {
        addParticipant(tempSessionId, p.platform, p.chatId);
      }
    }

    console.log(`🔗 Cross-project query: ${tempSessionId} → ${targetProject.name} from ${sourceProjectName} (source=${sourceProjectNameSource}, ai=${effectiveAi}, explicit=${ai ?? 'none'})`);

    // HTTP 切断検知: curl タイムアウト等でクライアントが切断した場合にセッションをクリーンアップ
    let clientDisconnected = false;
    request.raw.on('close', () => {
      if (!reply.sent) {
        clientDisconnected = true;
        console.log(`🔌 Cross-project query client disconnected: ${tempSessionId}`);
        // pendingCrossQueries から削除して Promise を reject（サーバー側の待機を解放）
        cancelPendingCrossQuery(tempSessionId);
        // セッションを ended に更新
        prisma.session.update({
          where: { id: tempSessionId },
          data: { status: 'ended', endedAt: new Date() },
        }).catch(() => {});
      }
    });

    try {
      // エージェントにセッション開始 + プロンプト送信し、完了を待つ
      // userId は executorUserId を渡す（§2: モデル/言語/API キー解決は宛先マシン所有者の文脈で行う。
      // 依頼者の設定を他人のマシンに適用しない。同一ユーザー経路では auth.userId と同値で無変更）
      const result = await executeCrossProjectQuery(
        targetProject.machine.id,
        tempSessionId,
        targetProject.name,
        targetProject.path,
        effectiveAi,
        question,
        executorUserId,
        undefined, // timeoutMs: 既定（12時間）を維持
        askStatePolicy,
        undefined, // agentScopeId: 本エンドポイントは resume 非対応（askStatePolicy は常に 'isolated' 固定）
        askCrossBashAllow,
      );

      if (clientDisconnected) return;

      // 一時セッションを終了
      await prisma.session.update({
        where: { id: tempSessionId },
        data: { status: 'ended', endedAt: new Date() },
      });

      if (askAllowed.crossUser) {
        recordCrossTeamAudit({
          requesterUserId, executorUserId, teamId: askAllowed.teamId ?? null,
          projectId: targetProjectId, sessionId: tempSessionId, mode: 'ask', action: 'completed',
          grantId: askAllowed.grantId ?? null,
        });
      }

      return reply.send({ answer: result.output });
    } catch (error: any) {
      // 一時セッションを終了（エラー時も）
      await prisma.session.update({
        where: { id: tempSessionId },
        data: { status: 'ended', endedAt: new Date() },
      }).catch(() => {});

      if (askAllowed.crossUser) {
        recordCrossTeamAudit({
          requesterUserId, executorUserId, teamId: askAllowed.teamId ?? null,
          projectId: targetProjectId, sessionId: tempSessionId, mode: 'ask', action: 'failed',
          grantId: askAllowed.grantId ?? null, detail: { message: error?.message },
        });
      }

      if (clientDisconnected) return;
      console.error(`🔗 Cross-project query failed: ${error.message}`);
      return reply.status(504).send({ error: `Query timed out or failed: ${error.message}` });
    }
  });

  /**
   * POST /api/agent/teamexec-member
   * クロスプロジェクト実行依頼: 他プロジェクトのエージェントに実行指示を送信
   * ターゲットプロジェクトで exec モードのセッションを起動し、完了を待つ
   *
   * Body: { targetProjectId: string, question: string }
   * 認証: Authorization: Bearer <machine_token>
   * レスポンス: { answer: string }
   */
  app.post('/api/agent/teamexec-member', async (request: FastifyRequest, reply: FastifyReply) => {
    const auth = await authenticateByMachineTokenFull(request);
    if (!auth) {
      return reply.status(401).send({ error: 'Invalid or missing machine token' });
    }

    const { targetProjectId, question, callerProjectPath } = (request.body || {}) as { targetProjectId?: string; question?: string; callerProjectPath?: string };
    if (!targetProjectId || !question) {
      return reply.status(400).send({ error: 'targetProjectId and question are required' });
    }

    // ターゲットプロジェクトの存在確認と所有権チェック
    const targetProject = await prisma.project.findUnique({
      where: { id: targetProjectId },
      include: { machine: { select: { id: true, userId: true, status: true, deletedAt: true, name: true } } },
    });

    if (!targetProject || targetProject.machine.userId !== auth.userId || targetProject.machine.deletedAt) {
      return reply.status(404).send({ error: 'Target project not found' });
    }

    // #295: 宛先は Team に登録済みのものだけ（Team 未作成ユーザーは移行措置で従来どおり）
    // クロスユーザー teamexec は Phase 2 で解禁する（898 の所有者チェックで同一ユーザーのみ
    // ここまで到達するため allowCrossUser は常に false。構造的に到達不可）
    const execAllowed = await checkCrossTargetAllowed({
      callerMachineId: auth.machineId,
      callerUserId: auth.userId,
      targetProjectId,
      targetMachineUserId: targetProject.machine.userId,
      mode: 'exec',
      allowCrossUser: false,
    });
    if (!execAllowed.allowed) {
      console.log(`🚫 Team exec target not registered: ${auth.machineId} → ${targetProject.name}`);
      return reply.status(403).send({ error: await buildUnregisteredTargetMessage(auth.machineId, targetProject.name, auth.userId) });
    }
    if (execAllowed.legacy) {
      console.log(`⚠️ Team exec allowed without team registration (no teams yet): → ${targetProject.name}`);
    }

    // #348: 入口の防御（自己宛 → 400 / 実行中の宛先 → 429）。窓は teamexec の既存 65 分（CROSS_INFLIGHT_WINDOW_MS）を再利用
    {
      const inflightRows = await prisma.session.findMany({
        where: { projectId: targetProjectId, id: { startsWith: 'teamexec_' }, status: 'active' },
        select: { id: true, startedAt: true },
      });
      const inflight = pickInflightCrossSession(inflightRows, Date.now(), CROSS_INFLIGHT_WINDOW_MS);
      const decision = decideCrossTarget({
        mode: 'teamexec',
        callerMachineId: auth.machineId,
        targetMachineId: targetProject.machine.id,
        callerProjectPath: callerProjectPath ?? null,
        targetProjectPath: targetProject.path,
        inflightSessionId: inflight?.id ?? null,
      });
      if (!decision.allowed) {
        console.log(`🚫 Team exec guard (${decision.reason}): ${auth.machineId} → ${targetProject.name}`);
        return reply.status(decision.status).send({
          error: buildCrossTargetRejectionMessage(decision, { mode: 'teamexec', targetProjectName: targetProject.name, noRetryNote: NO_RETRY_NOTE }),
        });
      }
    }

    if (targetProject.machine.status !== 'online' || !isAgentConnected(targetProject.machine.id)) {
      return reply.status(503).send({ error: `Agent for ${targetProject.name} is offline` });
    }

    // #294 ホップ制限: teamexec 実行中のマシンからの再依頼＝転送ホップ。A→B→A のピンポンを構造的に禁止する
    const inflightTeamExec = await findInflightTeamExec(auth.machineId);
    if (inflightTeamExec) {
      console.log(`🔁 Team exec hop blocked: ${auth.machineId} → ${targetProject.name} (inflight ${inflightTeamExec})`);
      return reply.status(429).send({
        error: `ホップ制限: teamexec で実行中のプロジェクトから、さらに他プロジェクト（${targetProject.name}）へ実行依頼を転送することはできません（ループ防止）。依頼を転送せず、自分で実行できない理由を依頼元への回答として返してください。${NO_RETRY_NOTE}`,
      });
    }

    // ループ検出: 同一マシンから同一ターゲットへの直近5分以内の teamexec セッションが3回以上あれば拒否
    if (targetProject.machine.id === auth.machineId) {
      const recentCount = await prisma.session.count({
        where: {
          projectId: targetProjectId,
          id: { startsWith: 'teamexec_' },
          startedAt: { gte: new Date(Date.now() - CROSS_RATE_WINDOW_MS) },
        },
      });
      if (recentCount >= 3) {
        console.log(`🔁 Team exec loop detected: ${auth.machineId} → ${targetProject.name} (${recentCount} times in 5min)`);
        return reply.status(429).send({ error: `ループ検出: 同一マシンから ${targetProject.name} への実行依頼が5分以内に${recentCount}回発生しています。自分自身に送信している可能性があります。${NO_RETRY_NOTE}` });
      }
    }

    // #294 レート制限（マシン横断の backstop）: 文面を変えた再送・宛先を変えた飛び火を止める
    const targetRecent = await countRecentCrossSessions('teamexec_', auth.userId, targetProjectId);
    if (targetRecent >= TEAMEXEC_TARGET_LIMIT) {
      console.log(`🔁 Team exec rate limit (target): → ${targetProject.name} (${targetRecent} times in 5min)`);
      return reply.status(429).send({
        error: `レート制限: ${targetProject.name} への実行依頼が5分以内に${targetRecent}回発生しています（上限${TEAMEXEC_TARGET_LIMIT}回）。依頼がループしている可能性があります。${NO_RETRY_NOTE}`,
      });
    }
    const userRecent = await countRecentCrossSessions('teamexec_', auth.userId);
    if (userRecent >= TEAMEXEC_USER_LIMIT) {
      console.log(`🔁 Team exec rate limit (user): ${auth.userId} (${userRecent} times in 5min)`);
      return reply.status(429).send({
        error: `レート制限: 実行依頼が5分以内に${userRecent}回発生しています（全プロジェクト合計の上限${TEAMEXEC_USER_LIMIT}回）。依頼がプロジェクト間でループしている可能性があります。${NO_RETRY_NOTE}`,
      });
    }

    // 送信元マシンのプロジェクト名を取得（クロスクエリの送信元表示用。2026-10-22 TruckBoard 誤表示の根治）
    const { label: sourceProjectName, source: sourceProjectNameSource } = await resolveCrossSourceProjectName(auth.machineId, callerProjectPath);

    // teamexec 用セッションを作成
    const tempSessionId = `teamexec_${crypto.randomUUID()}`;
    const tempSession = await prisma.session.create({
      data: {
        id: tempSessionId,
        userId: auth.userId,
        machineId: targetProject.machine.id,
        projectId: targetProjectId,
        aiTool: targetProject.defaultAi,
        status: 'active',
        lastActiveAt: new Date(),
      },
    });

    // ユーザーメッセージを保存（Conversations ページで表示するため）
    await prisma.message.create({
      data: {
        sessionId: tempSessionId,
        role: 'user',
        content: `[teamexec] ${question}`,
        platform: 'api',
        sourceProjectName,
      },
    });

    // 発信元マシンのアクティブセッションの参加者を teamexec セッションにコピー
    // → 承認通知が発信元の WebUI/Discord/Telegram にも表示される
    const originSession = await prisma.session.findFirst({
      where: { machineId: auth.machineId, status: 'active', AND: [{ id: { not: { startsWith: 'teamexec_' } } }, excludeTaskSessions()] },
      orderBy: { startedAt: 'desc' },
    });
    if (originSession) {
      const originParticipants = getSessionParticipants(originSession.id);
      for (const p of originParticipants) {
        addParticipant(tempSessionId, p.platform, p.chatId);
      }
      if (originParticipants.length > 0) {
        console.log(`🔗 Team exec: copied ${originParticipants.length} participant(s) from origin session ${originSession.id}`);
      }
    }

    console.log(`🚀 Team exec: ${tempSessionId} → ${targetProject.name} from ${sourceProjectName} (source=${sourceProjectNameSource})`);

    // HTTP 切断検知: curl タイムアウト等でクライアントが切断した場合にセッションをクリーンアップ
    let clientDisconnected = false;
    request.raw.on('close', () => {
      if (!reply.sent) {
        clientDisconnected = true;
        console.log(`🔌 Team exec client disconnected: ${tempSessionId}`);
        cancelPendingCrossQuery(tempSessionId);
        prisma.session.update({
          where: { id: tempSessionId },
          data: { status: 'ended', endedAt: new Date() },
        }).catch(() => {});
      }
    });

    try {
      // エージェントに exec モードでセッション開始し、完了を待つ
      const result = await executeCrossProjectExec(
        targetProject.machine.id,
        tempSessionId,
        targetProject.name,
        targetProject.path,
        targetProject.defaultAi as AiTool,
        question,
        auth.userId,
      );

      if (clientDisconnected) return;

      // セッションを終了
      await prisma.session.update({
        where: { id: tempSessionId },
        data: { status: 'ended', endedAt: new Date() },
      });

      return reply.send({ answer: result.output });
    } catch (error: any) {
      // セッションを終了（エラー時も）
      await prisma.session.update({
        where: { id: tempSessionId },
        data: { status: 'ended', endedAt: new Date() },
      }).catch(() => {});

      if (clientDisconnected) return;
      console.error(`🚀 Team exec failed: ${error.message}`);
      return reply.status(504).send({ error: `Team exec timed out or failed: ${error.message}` });
    }
  });

  // ---------------------------------------------------------------------------
  // POST /api/agent/scaffold
  // プロジェクト雛形作成: Manager スキルから呼び出される
  // 対象マシンにテンプレート展開を指示し、完了を待って応答する
  //
  // Body: { machineName: string, name: string, template: string }
  // 認証: Authorization: Bearer <machine_token>
  // ---------------------------------------------------------------------------
  app.post('/api/agent/scaffold', async (request: FastifyRequest, reply: FastifyReply) => {
    const auth = await authenticateByMachineTokenFull(request);
    if (!auth) {
      return reply.status(401).send({ error: 'Invalid or missing machine token' });
    }

    const { machineName, name, template } = (request.body || {}) as {
      machineName?: string;
      name?: string;
      template?: string;
    };

    if (!machineName || !name || !template) {
      return reply.status(400).send({ error: 'machineName, name, and template are required' });
    }

    // プロジェクト名バリデーション（testflight-manager と同じルール）
    if (!/^[a-z][a-z0-9-]{2,29}$/.test(name)) {
      return reply.status(400).send({
        error: 'プロジェクト名は英小文字で始まり、英小文字・数字・ハイフンで構成、3〜30文字にしてください。',
      });
    }

    // 予約語チェック
    const reserved = ['devrelay', 'app', 'api', 'www', 'mail', 'admin', 'test', 'staging', 'prod'];
    if (reserved.includes(name)) {
      return reply.status(400).send({ error: `'${name}' は予約済みのため使用できません。` });
    }

    // テンプレート名チェック（SCAFFOLD_TEMPLATE_DEFS を単一ソースとして参照）
    const templateDef = getScaffoldTemplateDef(template);
    if (!templateDef) {
      const validTemplates = SCAFFOLD_TEMPLATE_DEFS.map((t) => t.id);
      return reply.status(400).send({ error: `テンプレート '${template}' は存在しません。利用可能: ${validTemplates.join(', ')}` });
    }

    // 対象マシンの検索（同一ユーザーのマシンを machineName で部分一致）
    const machine = await prisma.machine.findFirst({
      where: {
        userId: auth.userId,
        deletedAt: null,
        OR: [
          { name: { contains: machineName } },
          { displayName: { contains: machineName } },
        ],
      },
    });

    if (!machine) {
      return reply.status(404).send({ error: `マシン '${machineName}' が見つかりません` });
    }

    if (machine.status !== 'online' || !isAgentConnected(machine.id)) {
      return reply.status(503).send({ error: `マシン '${machineName}' はオフラインです` });
    }

    // OS 制限チェック（テンプレートが対象マシンの OS に対応しているか）
    const machineOs = (machine.managementInfo as ManagementInfo | null)?.os;
    if (machineOs && !templateDef.os.includes(machineOs as any)) {
      const osLabels: Record<string, string> = { darwin: 'macOS', linux: 'Linux', win32: 'Windows' };
      const allowed = templateDef.os.map((o) => osLabels[o] || o).join(' / ');
      const current = osLabels[machineOs] || machineOs;
      return reply.status(400).send({
        error: `テンプレート '${template}' は ${allowed} でのみ使用できます（マシン '${machineName}' は ${current}）`,
      });
    }

    // 同名プロジェクトの既存チェック
    const existing = await prisma.project.findFirst({
      where: { machineId: machine.id, name },
    });
    if (existing) {
      return reply.status(409).send({ error: `プロジェクト '${name}' は既に存在します` });
    }

    try {
      console.log(`📦 Scaffold requested: ${name} (${template}) → ${machine.name}`);
      const result = await executeScaffold(machine.id, name, template);

      if (!result.ok) {
        return reply.status(500).send({ error: result.error || 'Scaffold failed' });
      }

      return reply.send({
        ok: true,
        name: result.name,
        path: result.path,
        machine: machine.displayName || machine.name,
      });
    } catch (error: any) {
      console.error(`📦 Scaffold failed: ${error.message}`);
      return reply.status(504).send({ error: `Scaffold failed: ${error.message}` });
    }
  });
}
