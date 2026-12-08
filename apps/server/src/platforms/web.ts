import type { FastifyRequest } from 'fastify';
import type { WebSocket } from 'ws';
import type { FileAttachment, WebClientMessage, ServerToWebMessage } from '@devrelay/shared';
import { redactChatInput, tChat, DEFAULT_CHAT_LANGUAGE } from '@devrelay/shared';
import { parseCommandWithNLP } from '../services/command-parser.js';
import { executeCommand, getUserContext, handleProjectConnect, switchChatToThread } from '../services/command-handler.js';
import { getActiveProgressForChatId, getSessionParticipants, removeWebParticipantFromAllSessions, isSessionRunning } from '../services/session-manager.js';
import { handleToolApprovalUserResponse, getPendingToolApprovalsForSession, isAgentConnected } from '../services/agent-manager.js';
import { handleVoiceAssist } from '../services/voice-assist.js';
import { buildSessionInfoPayload } from '../services/thread-routing.js';
import { decideSessionInfoPush } from '../services/thread-reestablish.js';
import { parseClientChatIdUserId } from '../services/org-isolation-guard.js';
import {
  planWebCommandTarget,
  decideValidatedTarget,
  shouldApplyProjectHint,
  decideConnectExplicit,
  rejectionMessageKey,
  isWebCommandTargetEnabled,
  isSessionInfoSelfOnlyEnabled,
} from '../services/thread-target-guard.js';
import {
  isWebCommandPersistEnabled,
  shouldPersistWebCommandTurn,
  shouldPersistWebResponse,
  buildWebUserMessageRow,
  buildWebResponseMessageRow,
  type WebMessageRow,
} from '../services/web-command-persistence.js';
import { prisma } from '../db/client.js';
import crypto from 'crypto';
import { isCrossTeamEnabled, isCrossTeamChatEnabled } from '../services/cross-team-guard.js';
import { findCrossTeamAskProjectById } from '../services/cross-team-authz.js';
import { runCrossProjectAsk } from '../services/cross-ask-runner.js';
import { decideCrossAskInput } from '../services/cross-ask-rules.js';
import { resolveOrgFlag } from '../services/org-feature-defaults.js';

/** 接続中の Web クライアント: chatId -> WebSocket */
const webClients = new Map<string, WebSocket>();

/** タイピングインジケーター状態 */
const typingStates = new Map<string, boolean>();

/** WS 不在時の未送信レスポンスキュー: chatId -> メッセージ配列 */
const pendingMessages = new Map<string, Array<{ message: string; files?: FileAttachment[]; projectId?: string; messageId?: string; sessionId?: string; shareUrl?: string }>>();

/**
 * スレッド管理 サイクル6（事象2対策）: `web:command` 処理の前後で `context.currentSessionId` が
 * 変わっていないか調べ、変わっていれば新セッションの全 web 参加者（他ブラウザタブ含む）に
 * `web:session_info` を再送する。
 *
 * 対象となる3経路（いずれもこの1箇所を通ることで tab.sessionId の取りこぼしを構造的に防ぐ）:
 * - hintProjectId フォールバック（handleProjectConnect による暗黙のプロジェクト切り替え）
 * - handleContinue 経由の自動再接続（`command-handler.ts` の handleAiPrompt/handleExec 内部）
 * - Agent 再確立（Fix A 適用後は同一 sessionId のままなのでここでは検知されないが、
 *   将来 sessionId が変わる経路が復活しても自動的に拾える防御として機能する）
 *
 * `//connect` の明示コマンド（`text.startsWith('//connect ')`）は既に自前で `web:session_info` を
 * 送って `break` するため、この関数の呼び出し箇所には到達しない（二重送信は発生しない）。
 */
async function emitSessionInfoIfChanged(userId: string, chatId: string, beforeSessionId: string | null): Promise<void> {
  const updatedContext = await getUserContext(userId, 'web', chatId);
  const afterSessionId = updatedContext.currentSessionId ?? null;
  const decision = decideSessionInfoPush({ beforeSessionId, afterSessionId });
  if (!decision.shouldPush || !afterSessionId) return;

  const sessionForInfo = await prisma.session.findUnique({
    where: { id: afterSessionId },
    select: { title: true, agentScopeId: true, projectId: true },
  });
  if (!sessionForInfo) return;

  const payload = buildSessionInfoPayload({
    projectId: sessionForInfo.projectId,
    sessionId: afterSessionId,
    title: sessionForInfo.title,
    agentScopeId: sessionForInfo.agentScopeId,
  });

  // スレッド宛先バグ根治サイクル（2026-11-30）: 既定では送信元タブ自身にのみ再送する。
  // 他ブラウザタブへの無条件ファンアウトは「別スレッドを見ている他タブを、頼んでもいないのに
  // 動かす」経路になっており、窓とハイライトの食い違いの供給源の一つだった
  // （cycle6 事象2 の本来の対象は送信元タブの tab.sessionId 取りこぼし対策のため、
  // 他タブへの波及は副作用でしかない）。キルスイッチ OFF で従来どおり全 web 参加者へファンアウトする。
  const targetChatIds = isSessionInfoSelfOnlyEnabled(process.env.DEVRELAY_SESSION_INFO_SELF_ONLY)
    ? new Set<string>([chatId])
    : new Set<string>([chatId, ...getSessionParticipants(afterSessionId).filter(p => p.platform === 'web').map(p => p.chatId)]);
  for (const targetChatId of targetChatIds) {
    pushSessionInfoToChat(targetChatId, payload);
  }
}

/**
 * WebUI のコマンド応答が消える問題の根治（2026-10-18）: `web-command-persistence.ts` の
 * 判定結果に従って Message 行を 1 件作成し、id を返す。
 * DB 失敗は握りつぶして WS 配信（ブロードキャスト）を巻き込まない — 永続化はあくまで
 * 「再接続後も残す」ための付加機能であり、ここで例外を投げるとユーザーに応答が
 * 一切届かなくなる本末転倒を招くため。
 */
async function createWebMessageRow(row: WebMessageRow, label: string): Promise<string | null> {
  try {
    const created = await prisma.message.create({ data: row, select: { id: true } });
    return created.id;
  } catch (error) {
    console.warn(`⚠️ [web-persist] ${label} message の保存に失敗しました:`, error);
    return null;
  }
}

/**
 * Web クライアントの WebSocket 接続をセットアップする
 * 認証は upgrade リクエストのクエリパラメータから Bearer トークンを取得して検証
 */
export async function setupWebClientWebSocket(
  connection: { socket: WebSocket },
  req: FastifyRequest
) {
  const ws = connection.socket;
  const query = req.query as { token?: string; tabId?: string };

  // トークン検証
  const token = query.token;
  if (!token) {
    ws.send(JSON.stringify({ type: 'web:error', payload: { error: '認証トークンが必要です' } }));
    ws.close(4001, 'Missing token');
    return;
  }

  const authSession = await prisma.authSession.findUnique({
    where: { token },
    include: { user: true },
  });

  if (!authSession || authSession.expiresAt < new Date()) {
    ws.send(JSON.stringify({ type: 'web:error', payload: { error: '認証が無効です' } }));
    ws.close(4001, 'Invalid token');
    return;
  }

  const userId = authSession.user.id;
  const tabId = query.tabId || crypto.randomUUID();
  const chatId = `web:${userId}:${tabId}`;

  // 既存の接続があれば閉じる（同一タブの再接続）
  const existingWs = webClients.get(chatId);
  if (existingWs && existingWs.readyState === existingWs.OPEN) {
    existingWs.terminate();
  }

  webClients.set(chatId, ws);
  console.log(`🌐 Web client connected: ${chatId}`);

  // サーバー側 keepalive ping（Caddy プロキシ経由の接続維持、15秒間隔）
  const keepaliveInterval = setInterval(() => {
    if (ws.readyState === ws.OPEN) {
      ws.ping();
    }
  }, 15000);

  // 未送信キューをフラッシュ（WS 切断中に到着した完了メッセージを再送）
  const queued = pendingMessages.get(chatId);
  if (queued && queued.length > 0) {
    pendingMessages.delete(chatId);
    for (const msg of queued) {
      sendJson(ws, { type: 'web:response', payload: msg });
    }
    console.log(`📨 Flushed ${queued.length} pending message(s) for ${chatId}`);
  }

  // スレッド管理 cycle1: chatId の「今の current session」は ChannelSession が正（getUserContext 経由）。
  // 1 chatId は複数セッションに参加しうるため（複数プロジェクトタブ）、Map 走査で最初の1件を
  // 誤って使わないよう、この単一情報源（context.currentSessionId）だけを使う（S1〜S8 対策）。
  const initialContext = await getUserContext(userId, 'web', chatId);
  const sessionId = initialContext.currentSessionId ?? null;

  // アクティブな進捗があれば即座に送信（WS 切断中の進捗ロスト復元）
  // 2026-09-30 バグ修正: sessionId を payload に含める。この復元フレームは
  // getActiveProgressForChatId() が「chatId が参加している最初に見つかったセッション」を
  // 返すだけで、ブラウザが今表示中のスレッドとは限らない。sessionId が無いと
  // クライアント側の shouldRouteToTab（fail-open）が必ず accept してしまい、
  // 新規スレッドを開いた状態でのリロード時に無関係な旧スレッドの進捗が誤表示されうる。
  const progress = getActiveProgressForChatId(chatId);
  if (progress) {
    sendJson(ws, {
      type: 'web:progress',
      payload: { output: progress.output, elapsed: progress.elapsed, projectId: progress.projectId ?? undefined, sessionId: progress.sessionId },
    });
    console.log(`📊 Restored active progress for ${chatId}`);
  } else if (sessionId && !isSessionRunning(sessionId)) {
    // ゴースト進捗ボックス根治サイクル（2026-12-03）: このタブが participant から外れている間に
    // 完了した可能性があるため（`removeWebParticipantFromAllSessions()` は切断時に必ず participant を
    // 消すが、再接続では自動復帰しない）、現在表示中スレッドが実行中でないことを明示的に伝える。
    // ブラウザ側に残った `Tab.progress`（ゴースト）をここで確実に回収する。
    sendJson(ws, { type: 'web:turn:ended', payload: { sessionId, reason: 'not-running' } });
  }

  // 保留中のツール承認/質問カードを復元（リロード時に承認操作を継続可能にする）
  if (sessionId) {
    const pendingApprovals = getPendingToolApprovalsForSession(sessionId, userId);
    for (const approval of pendingApprovals) {
      sendJson(ws, { type: 'web:tool:approval', payload: approval });
    }
    if (pendingApprovals.length > 0) {
      console.log(`🔐 Restored ${pendingApprovals.length} pending tool approval(s) for ${chatId}`);
    }
  }

  // メッセージハンドラ
  ws.on('message', async (data: Buffer) => {
    try {
      const msg: WebClientMessage = JSON.parse(data.toString());

      switch (msg.type) {
        case 'web:command': {
          const text = msg.payload.text?.trim();
          if (!text && (!msg.payload.files || msg.payload.files.length === 0)) break;

          // WebUI のコマンド応答が消える問題の根治（2026-10-18）: コマンド受信時刻を
          // ユーザー入力行の createdAt に使う（web-command-persistence.ts 参照）。
          const receivedAt = new Date();

          const context = await getUserContext(userId, 'web', chatId);
          // スレッド管理 サイクル6（事象2対策）: このコマンド処理を開始する前の currentSessionId を
          // 記録しておき、処理後に emitSessionInfoIfChanged() で変化を検知する。
          const beforeSessionId = context.currentSessionId ?? null;

          // スレッド宛先バグ根治サイクル（2026-11-30）: クライアントが「いま見ているスレッド」を
          // payload.sessionId で宣言した場合、それを検証してから以降の処理を行う
          // （誤配送より送信拒否を優先。doc/devlog/2026-11-30_thread_target.md 参照）。
          // 未指定（旧クライアント）・キルスイッチ OFF なら DB アクセス無しで use-context のまま
          // 現行の ChannelSession 経由決定に完全に委譲する（後方互換）。
          const threadTargetEnabled = isWebCommandTargetEnabled(process.env.DEVRELAY_WEB_COMMAND_TARGET);
          const targetPlan = planWebCommandTarget({
            enabled: threadTargetEnabled,
            requestedSessionId: msg.payload.sessionId,
            contextSessionId: context.currentSessionId ?? null,
          });
          let targetFinalAction: typeof targetPlan.action | 'switch' | 'reject' = targetPlan.action;

          if (targetPlan.action === 'validate') {
            const targetSession = await prisma.session.findUnique({
              where: { id: targetPlan.sessionId },
              select: { id: true, userId: true, projectId: true, machineId: true, status: true },
            });
            const validated = decideValidatedTarget({
              requestedSessionId: targetPlan.sessionId,
              session: targetSession,
              requestUserId: userId,
              hintProjectId: msg.payload.projectId ?? null,
            });
            targetFinalAction = validated.action;
            if (validated.action === 'reject') {
              const lang = context.language ?? DEFAULT_CHAT_LANGUAGE;
              sendJson(ws, {
                type: 'web:error',
                payload: {
                  error: tChat(lang, rejectionMessageKey(validated.reason)),
                  projectId: msg.payload.projectId,
                  sessionId: targetPlan.sessionId,
                },
              });
              break;
            }
            // switch: context は switchChatToThread() 内部で同一オブジェクト参照のまま
            // 更新される（getUserContext/updateUserContext がメモリ Map 上の同一オブジェクトを
            // Object.assign で書き換えるため、以降 context.currentSessionId は検証済みの値になる）。
            await switchChatToThread({ userId, platform: 'web', chatId, sessionId: validated.sessionId });
          }

          // projectId ヒント: クライアントが送信した projectId とコンテキストが一致しない場合、自動切り替え
          // タブ切替直後のレースコンディションを防止（//connect が先に到着しない場合に対応）。
          // 宛先スレッドが既に確定/拒否されている場合（上記で switch/reject）は撃たない
          // （無言で別スレッドへ上書きし直す事故を防ぐ。shouldApplyProjectHint 参照）。
          const hintProjectId = msg.payload.projectId;
          if (hintProjectId && hintProjectId !== context.lastProjectId && shouldApplyProjectHint(targetFinalAction)) {
            await handleProjectConnect(hintProjectId, context);
          }

          // サイドバーからの直接接続コマンド: //connect <projectId>
          if (text?.startsWith('//connect ')) {
            const projectId = text.slice('//connect '.length).trim();

            // スレッド宛先バグ根治サイクル（2026-11-30）: `//connect` が選択中スレッドを
            // 無言で「最新 active」へフォールバックしてしまう既存バグの対策。
            // payload.sessionId が同送されていれば接続先プロジェクトに対して検証し、
            // 検証OKなら handleProjectConnect の第3引数（explicitSessionId、既存の受け口）へ渡す。
            // 検証NGなら接続自体を行わない（未指定なら従来どおり null＝現行の
            // resolvePreferredThreadId(context.currentSessionId) 経路に委譲、完全後方互換）。
            let explicitSessionId: string | null = null;
            const connectRequestedSessionId = msg.payload.sessionId;
            if (threadTargetEnabled && connectRequestedSessionId) {
              const connectProject = await prisma.project.findUnique({
                where: { id: projectId },
                select: { machineId: true },
              });
              const connectSession = await prisma.session.findUnique({
                where: { id: connectRequestedSessionId },
                select: { id: true, userId: true, projectId: true, machineId: true, status: true },
              });
              const connectDecision = decideConnectExplicit({
                enabled: true,
                requestedSessionId: connectRequestedSessionId,
                session: connectSession,
                requestUserId: userId,
                projectId,
                projectMachineId: connectProject?.machineId ?? '',
              });
              if (connectDecision.action === 'reject') {
                const lang = context.language ?? DEFAULT_CHAT_LANGUAGE;
                sendJson(ws, {
                  type: 'web:error',
                  payload: {
                    error: tChat(lang, rejectionMessageKey(connectDecision.reason)),
                    projectId,
                    sessionId: connectRequestedSessionId,
                  },
                });
                break;
              }
              explicitSessionId = connectDecision.explicitSessionId;
            }

            const response = await handleProjectConnect(projectId, context, explicitSessionId);
            if (response) {
              // projectId を含めて送信（クライアントで正しいタブにルーティング）
              sendJson(ws, { type: 'web:response', payload: { message: response, projectId } });
            }
            // 接続後にセッションIDをクライアントに通知（タブ復元用）
            const updatedContext = await getUserContext(userId, 'web', chatId);
            if (updatedContext.currentSessionId) {
              // スレッド管理 cycle1: title/agentScopeId を追加（従来スレッドは null なので
              // buildSessionInfoPayload がキー自体を省略し、既存クライアントとの互換性を維持する）
              const sessionForInfo = await prisma.session.findUnique({
                where: { id: updatedContext.currentSessionId },
                select: { title: true, agentScopeId: true },
              });
              sendJson(ws, {
                type: 'web:session_info',
                payload: buildSessionInfoPayload({
                  projectId,
                  sessionId: updatedContext.currentSessionId,
                  title: sessionForInfo?.title,
                  agentScopeId: sessionForInfo?.agentScopeId,
                }),
              });

              // //connect 後に保留中の承認/質問カードを復元（新タブ対応）
              const pendingApprovals = getPendingToolApprovalsForSession(updatedContext.currentSessionId, userId);
              for (const approval of pendingApprovals) {
                sendJson(ws, { type: 'web:tool:approval', payload: approval });
              }
              if (pendingApprovals.length > 0) {
                console.log(`🔐 Restored ${pendingApprovals.length} pending tool approval(s) after //connect for ${chatId}`);
              }
            }
            break;
          }

          const command = await parseCommandWithNLP(text || '', context);
          const userText = redactChatInput(text || '');
          console.log(`📨 Web: executing command type=${command.type}, input="${userText.substring(0, 50)}"`);

          // WebUI のコマンド応答が消える問題の根治（2026-10-18）: 永続化が有効かどうかの
          // 判定結果（`persistEnabled`）はこのコマンド1往復（入力行・応答行）で共有する。
          const persistEnabled = isWebCommandPersistEnabled(process.env.DEVRELAY_WEB_COMMAND_PERSIST);

          // 同じセッションの他 Web クライアントにユーザーメッセージをブロードキャスト（全コマンド対象）
          // #326 Phase2: login の認可コードが他タブに生表示されないよう redactChatInput を適用
          // スレッド管理 cycle1 (S1〜S8): Map 走査の最初の1件を誤って使わないよう、
          // このソケットの唯一の正である context.currentSessionId を使う（chatId から逆引きしない）。
          let userMessageId: string | undefined;
          {
            const sessionId = context.currentSessionId ?? null;
            if (sessionId) {
              const userDecision = shouldPersistWebCommandTurn({ enabled: persistEnabled, commandType: command.type, sessionId, userText });
              if (userDecision.persist) {
                userMessageId = (await createWebMessageRow(buildWebUserMessageRow({ sessionId, content: userText, receivedAt }), 'user')) ?? undefined;
              }
              const participants = getSessionParticipants(sessionId);
              for (const p of participants) {
                if (p.platform === 'web' && p.chatId !== chatId) {
                  const otherWs = webClients.get(p.chatId);
                  if (otherWs && otherWs.readyState === otherWs.OPEN) {
                    // スレッド管理 cycle4: sessionId を追加。apps/web の shouldRouteToTab()（cycle3）は
                    // 「payload と tab の両方に sessionId があって不一致のときのみ drop」という fail-open
                    // ゲートのため、追加するだけで web 側は無変更のまま正しいタブにのみ配送されるようになる
                    // （doc/devlog/2026-09-10_013311.md 引き継ぎ#2、cycle1 の web:response には既にある）。
                    sendJson(otherWs, {
                      type: 'web:user_message',
                      payload: { content: userText, files: msg.payload.files, projectId: context.lastProjectId, sessionId, messageId: userMessageId },
                    });
                  }
                }
              }
            }
          }

          const response = await executeCommand(command, context, msg.payload.files);
          const completedAt = new Date();
          console.log(`📨 Web: response ${response ? `(${response.length} chars): ${response.substring(0, 80)}...` : '(empty)'}`);

          // レスポンスがある場合は同じセッションの全 Web クライアントにブロードキャスト
          // スレッド管理 cycle1: context.currentSessionId が唯一の正（S1〜S8 対策、上記と同じ理由）。
          if (response) {
            const sessionId = context.currentSessionId ?? null;
            if (sessionId) {
              let responseMessageId: string | undefined;
              const responseDecision = shouldPersistWebCommandTurn({ enabled: persistEnabled, commandType: command.type, sessionId, userText: response });
              if (responseDecision.persist && shouldPersistWebResponse(response)) {
                responseMessageId = (await createWebMessageRow(buildWebResponseMessageRow({ sessionId, content: response, receivedAt, completedAt }), 'response')) ?? undefined;
              }
              const participants = getSessionParticipants(sessionId);
              for (const p of participants) {
                if (p.platform === 'web') {
                  const targetWs = webClients.get(p.chatId);
                  if (targetWs && targetWs.readyState === targetWs.OPEN) {
                    sendJson(targetWs, { type: 'web:response', payload: { message: response, projectId: context.lastProjectId, sessionId, messageId: responseMessageId } });
                  }
                }
              }
            } else {
              // セッション未参加（参加前のコマンド等）は送信元のみに返す
              sendJson(ws, { type: 'web:response', payload: { message: response } });
            }
          }

          // hintProjectId フォールバック（handleProjectConnect）や handleContinue 経由の
          // 自動再接続でセッションが暗黙に切り替わっていた場合、tab.sessionId を最新化する。
          await emitSessionInfoIfChanged(userId, chatId, beforeSessionId);
          break;
        }
        case 'web:cross:ask': {
          // クロスユーザー Team Phase C: 購読/借用プロジェクトへの質問専用フレーム。
          // parseCommandWithNLP() / executeCommand() / handleProjectConnect() を一切呼ばない
          // （e/k/a/testflight/`//connect` 等が文字列として宛先に渡るだけで到達不能になる）。
          // context.lastProjectId も読み書きしない（自分のタブの文脈を汚さない）。
          const { projectId: crossProjectId, text: crossText } = msg.payload;
          if (!crossProjectId || !crossText) break;

          const crossChatEnabled = (await resolveOrgFlag(userId, 'crossTeam', isCrossTeamEnabled(process.env.DEVRELAY_CROSS_TEAM)))
            && isCrossTeamChatEnabled(process.env.DEVRELAY_CROSS_TEAM_CHAT);
          if (!crossChatEnabled) {
            sendJson(ws, { type: 'web:error', payload: { error: 'クロスユーザー Team のチャット機能は現在無効です。' } });
            break;
          }

          const inputCheck = decideCrossAskInput({ text: crossText });
          if (!inputCheck.ok) {
            sendJson(ws, { type: 'web:error', payload: { error: '質問が空です。' } });
            break;
          }

          // 宛先解決は「既に ask 候補として認可済みの集合」から該当 1 件を探すだけ
          // （新しい認可クエリを書かない。ツリーに出る集合と ask できる集合を一致させ続けるため）。
          const crossTarget = await findCrossTeamAskProjectById(userId, crossProjectId);
          if (!crossTarget) {
            await sendWebMessage(chatId, '❌ このプロジェクトへの質問は現在利用できません（購読/招待が取り消された可能性があります）。', undefined, crossProjectId);
            break;
          }

          if (crossTarget.machine.status !== 'online' || !isAgentConnected(crossTarget.machine.id)) {
            const machineName = crossTarget.machine.displayName ?? crossTarget.machine.name;
            await sendWebMessage(chatId, `⚠️ ${crossTarget.name} のエージェント (${machineName}) はオフラインです。`, undefined, crossProjectId);
            break;
          }

          const crossResult = await runCrossProjectAsk({
            targetProject: crossTarget,
            requesterUserId: userId,
            question: crossText,
            platform: 'web',
          });

          if (crossResult.ok) {
            await sendWebMessage(chatId, crossResult.output, undefined, crossProjectId);
          } else if (crossResult.kind === 'tooLong') {
            await sendWebMessage(chatId, `❌ 質問が長すぎます（${crossResult.rawLength}文字、上限${crossResult.limit}文字）。`, undefined, crossProjectId);
          } else if (crossResult.kind === 'busy') {
            await sendWebMessage(chatId, `⚠️ ${crossResult.message}`, undefined, crossProjectId);
          } else if (crossResult.kind === 'rateLimited') {
            // サイクルC2（G-11）: 5分窓のレート制限
            await sendWebMessage(chatId, `⚠️ ${crossResult.message}`, undefined, crossProjectId);
          } else if (crossResult.kind === 'denied') {
            // サイクルG: 宛先 Agent 未更新 or 読み取り専用を強制できない AI のため拒否
            await sendWebMessage(chatId, crossResult.message, undefined, crossProjectId);
          } else {
            await sendWebMessage(chatId, `❌ ${crossTarget.name} への質問が失敗しました: ${crossResult.message}`, undefined, crossProjectId);
          }
          break;
        }
        case 'web:tool:approval:response':
          // WebUI からのツール承認応答を agent-manager に転送（alwaysAllow, answers も含む）
          // サイクルO1 段階0（doc/org-isolation-survey.md 3-B #2）: 自分の userId を渡し、
          // pending の持ち主と一致しない場合は agent-manager 側で黙って捨てる
          handleToolApprovalUserResponse(msg.payload.requestId, {
            behavior: msg.payload.behavior,
            approveAll: msg.payload.approveAll,
            alwaysAllow: msg.payload.alwaysAllow,
            answers: msg.payload.answers,
          }, userId);
          break;
        case 'web:assist': {
          // Voice Assist: 音声発話を AI で処理して構造化レスポンスを返す
          try {
            const response = await handleVoiceAssist(userId, msg.payload);
            sendJson(ws, { type: 'web:assist:response', payload: response });
          } catch (err) {
            console.error(`❌ [voice-assist] error:`, err);
            sendJson(ws, { type: 'web:error', payload: { error: (err as Error).message } });
          }
          break;
        }
        case 'web:ping':
          sendJson(ws, { type: 'web:pong' });
          break;
      }
    } catch (error) {
      console.error('Web client message handling error:', error);
      sendJson(ws, {
        type: 'web:error',
        payload: { error: 'メッセージ処理中にエラーが発生しました' },
      });
    }
  });

  // 切断ハンドラ（新しい接続で上書きされた場合は削除しない）
  ws.on('close', () => {
    clearInterval(keepaliveInterval);
    if (webClients.get(chatId) === ws) {
      webClients.delete(chatId);
      // 切断した chatId を全セッションの参加者から除去（stale 参加者の蓄積を防止）
      // インメモリ + DB（ChannelSession）の両方をクリーンアップ
      // 再接続時に //connect で再登録されるため、一時的な離脱は問題ない
      removeWebParticipantFromAllSessions(chatId).catch(e =>
        console.warn('removeWebParticipant error:', e.message));
      // pendingMessages もクリア（古い chatId 宛のキューが再接続時にフラッシュされるのを防止）
      pendingMessages.delete(chatId);
    }
    typingStates.delete(chatId);
    console.log(`🌐 Web client disconnected: ${chatId}`);
  });

  ws.on('error', (error) => {
    console.error(`Web client error (${chatId}):`, error);
  });
}

/**
 * Web クライアントにメッセージを送信する
 * session-manager.ts の sendMessage() から呼ばれる
 * @param projectId メッセージのルーティング先タブ特定用（省略時はアクティブタブに表示）
 * @param sessionId スレッド管理 cycle1: クライアント側ルーティング用（サイクル3で使用。追加のみ、配送先自体は
 *   従来どおり participant ベース。packages/shared の型は cycle3 で追従するため、ここでは
 *   sendJson の unknown 型を経由して追加プロパティとして載せる）
 * @param shareUrl AI 回答契約サイクル（2026-11-23）: 詳細ページの URL（AI が「詳細」を分けて
 *   書いた場合のみ）。`message` 本文には混ぜず別フィールドで渡し、WebUI がリンク/ボタンとして
 *   描画する（Discord/Telegram は本文にテキストで連結するため扱いが異なる）。
 */
export async function sendWebMessage(chatId: string, message: string, files?: FileAttachment[], projectId?: string | null, messageId?: string, sessionId?: string, shareUrl?: string) {
  const ws = webClients.get(chatId);
  if (ws && ws.readyState === ws.OPEN) {
    sendJson(ws, { type: 'web:response', payload: { message, files, projectId: projectId ?? undefined, messageId, sessionId, shareUrl } });
  } else {
    // WS 不在 → キューに保存（再接続時にフラッシュ）
    const queue = pendingMessages.get(chatId) || [];
    queue.push({ message, files, projectId: projectId ?? undefined, messageId, sessionId, shareUrl });
    pendingMessages.set(chatId, queue);
    console.log(`📥 Queued message for offline client ${chatId} (${queue.length} pending)`);
  }
}

/**
 * スレッド管理 cycle1: REST API（/api/threads 系）からスレッド切替/作成を通知するために使う。
 * `web:session_info` の title/agentScopeId は 2026-09-30 に `ServerToWebMessage` 型
 * （packages/shared/src/types.ts）へ追記済み。`sendWebRawMessage` の型で直接送ってもよいが、
 * 既存呼び出し元との差分を小さくするため `sendJson(ws, data: unknown)` 経由のままにしている。
 * `buildSessionInfoPayload()` のテストが payload 形状を保証する。
 * WS が繋がっていなければ何もしない（REST の応答自体で状態は返しているため、フロント側は無視してよい）。
 */
export function pushSessionInfoToChat(chatId: string, payload: ReturnType<typeof buildSessionInfoPayload>): boolean {
  const ws = webClients.get(chatId);
  if (ws && ws.readyState === ws.OPEN) {
    sendJson(ws, { type: 'web:session_info', payload });
    return true;
  }
  return false;
}

/**
 * 高辻ナレッジ サイクル4: 指定 chatId の Web クライアントが接続中か判定する
 * （`decideDelivery` が WS 配信 vs HTTP フォールバックを選ぶために使う。送信は行わない）。
 */
export function isWebClientConnected(chatId: string): boolean {
  const ws = webClients.get(chatId);
  return !!ws && ws.readyState === ws.OPEN;
}

/**
 * Web クライアントに生の ServerToWebMessage を送信する
 * ツール承認リクエスト等、専用の型メッセージを直接送信する場合に使用
 */
export function sendWebRawMessage(chatId: string, message: ServerToWebMessage): boolean {
  const ws = webClients.get(chatId);
  if (ws && ws.readyState === ws.OPEN) {
    sendJson(ws, message);
    return true;
  }
  return false;
}

/**
 * 接続中の全 Web クライアントに ServerToWebMessage をブロードキャストする
 * セッション参加者が見つからない場合のフォールバック用
 * @returns 送信したクライアント数
 */
export function broadcastWebRawMessage(message: ServerToWebMessage): number {
  let sent = 0;
  for (const [chatId, ws] of webClients) {
    if (ws.readyState === ws.OPEN) {
      sendJson(ws, message);
      sent++;
    }
  }
  return sent;
}

/**
 * サイクルO1 段階0（doc/org-isolation-survey.md 3-B #2 / 6-1）: 指定した userId の
 * 全タブ（複数ブラウザタブ）にのみ ServerToWebMessage を送信する。
 * `broadcastWebRawMessage()` の全体配信を「セッション所有者本人のタブだけ」に絞るための
 * ヘルパー（ツール承認のフォールバック配信、参加者が見つからない場合に使用）。
 * @returns 送信したクライアント数
 */
export function broadcastWebRawMessageToUser(userId: string, message: ServerToWebMessage): number {
  let sent = 0;
  for (const [chatId, ws] of webClients) {
    if (parseClientChatIdUserId(chatId) !== userId) continue;
    if (ws.readyState === ws.OPEN) {
      sendJson(ws, message);
      sent++;
    }
  }
  return sent;
}

/**
 * Web クライアントに進捗メッセージを送信し、messageId を返す
 * session-manager.ts の startProgressTracking() から呼ばれる
 * @param projectId ルーティング先タブ特定用
 */
export async function sendWebMessageWithId(chatId: string, content: string, projectId?: string | null, sessionId?: string): Promise<string | null> {
  const ws = webClients.get(chatId);
  if (!ws || ws.readyState !== ws.OPEN) return null;

  const messageId = `webmsg_${crypto.randomUUID()}`;
  sendJson(ws, { type: 'web:progress', payload: { output: content, elapsed: 0, projectId: projectId ?? undefined, sessionId } });
  return messageId;
}

/**
 * Web クライアントの進捗メッセージを更新する
 * session-manager.ts の updateProgressMessages() から呼ばれる
 * @param projectId ルーティング先タブ特定用
 */
export async function editWebMessage(
  chatId: string,
  _messageId: string,
  content: string,
  elapsed?: number,
  projectId?: string | null,
  sessionId?: string
): Promise<boolean> {
  const ws = webClients.get(chatId);
  if (!ws || ws.readyState !== ws.OPEN) return false;

  sendJson(ws, {
    type: 'web:progress',
    payload: { output: content, elapsed: elapsed ?? 0, projectId: projectId ?? undefined, sessionId },
  });
  return true;
}

/** タイピングインジケーターを開始 */
export async function startTypingIndicator(chatId: string) {
  typingStates.set(chatId, true);
}

/** タイピングインジケーターを停止 */
export function stopTypingIndicator(chatId: string) {
  typingStates.delete(chatId);
}

/** JSON メッセージ送信ヘルパー */
function sendJson(ws: WebSocket, data: unknown) {
  if (ws.readyState === ws.OPEN) {
    ws.send(JSON.stringify(data));
  }
}
