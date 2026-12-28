/**
 * DevRelay Remote MCP サーバー
 *
 * DevRelay の既存機能（Plan/Exec/BuildLog/Conversations）を
 * MCP ツールとして公開する薄いファサード。
 * Claude モバイル（音声）等をフロントエンドとして利用可能にする。
 *
 * トランスポート: Streamable HTTP（/mcp エンドポイント）
 * 認証: v1 は Bearer トークン（既存 AuthSession）
 */

import type { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { registerMcpTools } from './tools.js';
import { registerTaskTools, TASK_TOOL_INSTRUCTIONS } from './task-tools.js';
import { isMcpTasksEnabled } from '../services/task-schedule-rules.js';
import { resolveBearerIdentity } from './auth.js';
import { oauthRoutes } from './oauth.js';

/** MCP サーバーの instructions（ツールの正しい使い方をホスト LLM に伝える） */
const SERVER_INSTRUCTIONS = `DevRelay はAIコーディングの投入・承認を行うシステムです。
最初に「質問（知りたい）」か「指示（変えたい）」かを見極めてください。質問なら ask_project → get_answer、
指示なら submit_instruction → get_plan → approve_implementation を使います。未承認のものは
cancel_submission で取り消せます（ask_project の質問も取り消せます。承認済み・実行中のものは取り消せません）。
手順:
1) 投入先が曖昧なら list_projects で確認。
2) 指示が固まるまではツールを呼ばず会話で詰める（勝手に submit/ask しない）。
3a) 質問なら ask_project。すぐに askId が返るので get_answer でポーリングして回答を取得する（承認は不要）。
3b) ユーザーが「実行/送って」と言ったら submit_instruction。返る submissionId を保持。
4) get_plan でプランを取得し、要約して読み上げ、実装の可否を聞く。
5) ユーザーが「実装して」と言ったら approve_implementation。
5b) WebUI/Discord/Telegram など別の経路で出た承認待ちプランは list_pending_plans で一覧し、approve_plan（承認）/ reject_plan（却下）に planId か sessionId を渡す（自分のプランだけ。承認は必ずユーザーに確認）。
6) get_build_status で進捗・完了を確認。
既存スレッド（WebUI 発を含む）の続きに書くときは list_threads で sessionId を探し、post_to_thread（mode は instruction か question。新しいスレッドは作らない）で送り、返る turnId で get_thread_turn をポーリングして返答を取る。送信前に必ずユーザーに確認する。プランが出たら list_pending_plans / approve_plan へ。
「今どのユーザーとして繋がっているか」は whoami で確認できる（ユーザー ID・表示名・メール・認証方式のみ。トークン値は返さない）。
調べ物は search_project_context を使う。会話履歴の閲覧は get_conversation_history で期間指定して取得できる。添付ファイル（画像等）は get_conversation_history で attachments を確認し、get_attachment で取得できる。submit/approve は破壊的操作なので必ず確認を取る。
submit_instruction には画像等の添付ファイル（attachments）を渡せるが、上限を超えるリクエストは submit_instruction 自体が呼ばれる前に HTTP エラーで拒否されるため、ツールの isError ではなく HTTP レベルのエラーとして現れる点に注意。
過去の経緯・調査結果・判断を探すときは search_knowledge（全プロジェクト横断・ハイブリッド）。既定の scope='all' では同じ組織の他メンバーの会話も可視判定を通れば結果に含まれる（scope='mine' で自分のみに絞れる）。1 プロジェクトの直近ビルド要約は従来どおり search_project_context。
他メンバーのスレッド本文は get_conversation_history では読めない（自分のセッション限定）。search_knowledge の結果で isOwn:false のスレッドは get_knowledge_thread(sessionId) で読む（閲覧は監査ログに記録される）。
ヒット一覧ではなく出典つきの答えが 1 回で欲しいときは ask_knowledge。会話として続けたいときは、前回の sources 配列をそのまま knownSources に渡し、history に今回の質問と回答を積んでから再度呼ぶ（これで引用番号が会話を通して変わらない）。`;

/**
 * /mcp のリクエストボディ上限（16 MiB）。
 * 添付の生バイト合計上限 10MB → base64 で約 13.34MB、加えて JSON エスケープ・
 * ファイル名・instruction（最大 20,000 文字）・JSON-RPC の封筒分の余裕を見て 16 MiB。
 * Fastify のグローバル既定（1 MiB）ではこの用途に届かないため /mcp にのみ明示指定する。
 */
const MCP_BODY_LIMIT_BYTES = 16 * 1024 * 1024;

/**
 * Fastify に MCP エンドポイントを登録する
 */
export async function mcpRoutes(app: FastifyInstance) {
  // OAuth 2.1 エンドポイント（well-known + register + authorize + token）
  await app.register(oauthRoutes);

  // POST /mcp — Streamable HTTP メインエンドポイント
  // bodyLimit: 添付ファイル（画像等）を含むリクエストのため Fastify 既定の 1 MiB から引き上げる。
  app.post('/mcp', { bodyLimit: MCP_BODY_LIMIT_BYTES }, async (request: FastifyRequest, reply: FastifyReply) => {
    // 認証
    const identity = await resolveBearerIdentity(request);
    if (!identity.ok) {
      return reply.status(401).send({ error: 'Unauthorized' });
    }
    const userId = identity.userId;

    const tasksEnabled = isMcpTasksEnabled(process.env.DEVRELAY_TASKS, process.env.DEVRELAY_MCP_TASKS);

    // MCP サーバーインスタンスを作成（リクエストごと。ステートレス設計）
    const mcpServer = new McpServer({
      name: 'devrelay',
      version: '1.0.0',
    }, {
      instructions: tasksEnabled ? SERVER_INSTRUCTIONS + TASK_TOOL_INSTRUCTIONS : SERVER_INSTRUCTIONS,
    });

    // ツールを登録（userId をクロージャで渡す）
    registerMcpTools(mcpServer, userId, { method: identity.method, pat: identity.pat });
    if (tasksEnabled) registerTaskTools(mcpServer, userId);

    // Streamable HTTP トランスポート
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,  // ステートレス（セッション管理なし）
    });

    // MCP サーバーに接続
    await mcpServer.connect(transport);

    // Fastify のリクエスト/レスポンスを Node.js の IncomingMessage/ServerResponse に変換
    await transport.handleRequest(request.raw, reply.raw, request.body);

    // reply.raw に直接書き込んだので Fastify に「もう送った」と伝える
    reply.hijack();
  });

  // GET /mcp — SSE 用（Claude モバイルが SSE fallback する場合）
  app.get('/mcp', async (request: FastifyRequest, reply: FastifyReply) => {
    return reply.status(405).send({ error: 'Use POST for Streamable HTTP transport' });
  });

  // DELETE /mcp — セッション終了用（ステートレスなので no-op）
  app.delete('/mcp', async (request: FastifyRequest, reply: FastifyReply) => {
    return reply.status(200).send({ ok: true });
  });
}
