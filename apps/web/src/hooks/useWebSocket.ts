import { wsUrl } from '../lib/base';
import { useState, useEffect, useRef, useCallback } from 'react';
import { getToken } from '../lib/api';
import { getTabId } from '../lib/tab-id';

/** ツール承認プロンプト情報 */
export interface ToolApprovalPrompt {
  requestId: string;
  toolName: string;
  toolInput: Record<string, unknown>;
  title?: string;
  description?: string;
  projectId?: string;
  /** AskUserQuestion の場合 true */
  isQuestion?: boolean;
  /** teamexec/crossquery 時の発信元プロジェクトID（発信元タブにも承認カードを表示） */
  originProjectId?: string;
  /** Lite シェル L3: 対象スレッドの sessionId（server サイクル4で付与済み `tool-approval-payload.ts`）。
   * `shouldShowApprovalCard()`（`lite-shell-rules.ts`、fail-closed）の判定に使う。無いと Lite の
   * 承認ゲートが素通りしてしまうため、classic 側は使わなくても常に受信・保持する（加算のみ）。 */
  sessionId?: string;
}

/** ツール承認解決情報 */
export interface ToolApprovalResolved {
  requestId: string;
  behavior: 'allow' | 'deny';
  projectId?: string;
}

/** 自動承認通知情報（approveAllMode 時） */
export interface ToolApprovalAuto {
  toolName: string;
  toolInput: Record<string, unknown>;
  projectId?: string;
}

/**
 * 高辻ナレッジ サイクル4: `knowledge:answer:done` の payload（WebUI 側の写し）。
 * サイクル4.5: `ref`/`projectId`/`isOwn` を追加。
 */
export interface KnowledgeAnswerSourcePayload {
  rank: number;
  ref: number;
  sourceType: string;
  sessionId: string;
  aiMessageId: string;
  projectId: string;
  title: string | null;
  projectName: string;
  ownerName: string;
  isOwn: boolean;
  occurredAt: string;
  level: number;
  compartment: string | null;
}

/** 高辻ナレッジ サイクル4: `knowledge:answer:done` の payload（WebUI 側の写し）。 */
export interface KnowledgeAnswerDonePayload {
  answerId: string;
  answer: string;
  sources: KnowledgeAnswerSourcePayload[];
  model: string;
  provider: string;
  usage?: { input: number; output: number };
  context: { items: number; omitted: number; chars: number };
  elapsedMs: number;
  audited: boolean;
}

/** サーバー → ブラウザ WebSocket メッセージ型（projectId: タブルーティング用、sessionId: スレッドルーティング用） */
type ServerToWebMessage =
  | { type: 'web:response'; payload: { message: string; files?: Array<{ filename: string; content: string; mimeType: string }>; projectId?: string; sessionId?: string; messageId?: string; shareUrl?: string } }
  | { type: 'web:progress'; payload: { output: string; elapsed: number; projectId?: string; sessionId?: string } }
  | { type: 'web:session_info'; payload: { projectId: string; sessionId: string; title?: string; agentScopeId?: string } }
  | { type: 'web:user_message'; payload: { content: string; files?: Array<{ filename: string; content: string; mimeType: string }>; projectId?: string; sessionId?: string; messageId?: string } }
  | { type: 'web:tool:approval'; payload: ToolApprovalPrompt }
  | { type: 'web:tool:approval:resolved'; payload: ToolApprovalResolved }
  | { type: 'web:tool:approval:auto'; payload: ToolApprovalAuto }
  // スレッド宛先バグ根治サイクル（2026-11-30）: projectId/sessionId は任意。宛先スレッド検証の
  // 拒否（存在しない/他人のもの等）を、発生源の正しいタブに表示するために使う。省略時は
  // 従来どおりアクティブタブに表示する（fail-open、onMessage の projectId/sessionId 省略と同じ扱い）。
  | { type: 'web:error'; payload: { error: string; projectId?: string; sessionId?: string } }
  | { type: 'web:pong' }
  // 高辻ナレッジ サイクル4: ナレッジ回答（RAG）のストリーミング配信。既存 9 種は無変更（純加算）。
  | { type: 'knowledge:answer:delta'; payload: { answerId: string; text: string } }
  | { type: 'knowledge:answer:done'; payload: KnowledgeAnswerDonePayload }
  | { type: 'knowledge:answer:error'; payload: { answerId: string; message: string } }
  // 再起動耐性サイクル（2026-11-25）: サーバーがまだ正常稼働しているうちに送る再起動予告。
  | { type: 'web:server:restarting'; payload: { noticeMs: number } }
  // ゴースト進捗ボックス根治サイクル（2026-12-03）: `sessionParticipants` 登録に依存しない
  // ターン終了シグナル。`web:response` が参加者不在等で届かなかった場合の回収用（negative ack）。
  | { type: 'web:turn:ended'; payload: { sessionId: string; projectId?: string; reason: 'completed' | 'stopped' | 'not-running' } };

/** チャットメッセージ */
export interface ChatMessage {
  id: string;
  role: 'user' | 'system' | 'ai';
  content: string;
  files?: Array<{ id?: string; filename: string; content?: string; mimeType: string; size?: number }>;
  timestamp: Date;
  sourceProjectName?: string;  // クロスプロジェクトクエリの送信元プロジェクト名
  /** クロスタブ専用: resume が成立した世代番号。履歴 API（REST）経由のメッセージにのみ付く
   *  （WS でライブ配信されるメッセージには付かない。区切り線はベストエフォート表示）。 */
  generation?: number;
  /** AI 回答契約サイクル（2026-11-23）: AI が「詳細」を分けて書いた場合の詳細ページ URL
   *  （ログイン不要・新しいタブで開く。無ければ undefined＝詳細なし/機能OFF）。 */
  shareUrl?: string;
}

/** 進捗情報 */
export interface ProgressInfo {
  output: string;
  elapsed: number;
  /** ゴースト進捗ボックス根治サイクル（2026-12-03）: この進捗が属するセッション（受信時点の
   *  payload.sessionId）。`decideTurnEndedClear()`/`handleSessionInfo` が「どの進捗か」を
   *  識別するために使う（`ChatPage.tsx` の `updateProgressOnTab` が埋める。省略可＝既存呼び出し元
   *  に影響しない）。 */
  sessionId?: string | null;
  /** 同上: 自己修復ウォッチドッグ（`isProgressStale()`）が使う、クライアントが最後に
   *  この進捗を受信した時刻（epoch ms）。`ChatPage.tsx` の `updateProgressOnTab` が埋める。 */
  receivedAt?: number;
}

/** コールバック設定（projectId: 対象タブ特定用、省略時はアクティブタブ。sessionId: タブ内スレッド特定用、サイクル3） */
export interface WebSocketCallbacks {
  onMessage?: (msg: Omit<ChatMessage, 'id' | 'timestamp'> & { messageId?: string }, projectId?: string, sessionId?: string) => void;
  onProgress?: (info: ProgressInfo, projectId?: string, sessionId?: string) => void;
  /** `messageContent` はゴースト進捗ボックス根治サイクル（2026-12-03）で追加（`web:response` の
   *  本文。`//connect` 応答かどうかを呼び出し側が判定できるようにする）。`web:error` からの
   *  呼び出しでは省略される（fail-open、本文が無いので判定しない）。 */
  onProgressClear?: (projectId?: string, sessionId?: string, messageContent?: string) => void;
  onSessionInfo?: (projectId: string, sessionId: string, title?: string, agentScopeId?: string) => void;
  /** ゴースト進捗ボックス根治サイクル（2026-12-03）: `sessionParticipants` 登録に依存しない
   *  ターン終了シグナル受信時のコールバック。 */
  onTurnEnded?: (payload: { sessionId: string; projectId?: string; reason: 'completed' | 'stopped' | 'not-running' }) => void;
  /** ツール承認リクエスト受信時のコールバック */
  onToolApproval?: (prompt: ToolApprovalPrompt) => void;
  /** ツール承認解決（他ブラウザからの応答含む）受信時のコールバック */
  onToolApprovalResolved?: (resolved: ToolApprovalResolved) => void;
  /** 自動承認通知（approveAllMode 時）受信時のコールバック */
  onToolApprovalAuto?: (info: ToolApprovalAuto) => void;
  /** WebSocket 再接続時のコールバック（セッション再登録・履歴リフレッシュ用） */
  onReconnect?: () => void;
  /** 高辻ナレッジ サイクル4: ナレッジ回答のストリーミング断片受信時のコールバック */
  onKnowledgeAnswerDelta?: (payload: { answerId: string; text: string }) => void;
  /** 高辻ナレッジ サイクル4: ナレッジ回答の完了受信時のコールバック */
  onKnowledgeAnswerDone?: (payload: KnowledgeAnswerDonePayload) => void;
  /** 高辻ナレッジ サイクル4: ナレッジ回答のエラー受信時のコールバック */
  onKnowledgeAnswerError?: (payload: { answerId: string; message: string }) => void;
  /** 再起動耐性サイクル（2026-11-25）: サーバー再起動予告の受信時コールバック（バナー表示用）。 */
  onServerRestarting?: (payload: { noticeMs: number }) => void;
}

/** WebSocket フックの戻り値 */
interface UseWebSocketReturn {
  connected: boolean;
  /** L4: 送信できたかどうかを呼び出し側が判定できるよう `boolean` を返す（純加算。既存呼び出し元
   * `ChatPage.tsx` は戻り値を無視しているため無変更のまま動く）。`false` は WS 未接続で
   * フレームが送信されなかったことを表す（Lite の楽観的表示のロールバックに使う）。 */
  sendCommand: (text: string, files?: Array<{ filename: string; content: string; mimeType: string; size?: number }>, projectId?: string, sessionId?: string) => boolean;
  /** ツール承認応答を送信（ユーザーが許可/拒否を選択） */
  sendToolApprovalResponse: (requestId: string, behavior: 'allow' | 'deny', approveAll?: boolean, alwaysAllow?: boolean, answers?: Record<string, string>) => void;
  /** クロスユーザー Team Phase C: 購読/借用プロジェクトへの質問専用フレーム（`web:cross:ask`）。
   * `sendCommand` とは意図的に別関数にする（`parseCommandWithNLP`/`executeCommand` を通らない
   * ことを型レベルでも明示するため。files を受け取らない＝クロス ask はファイル添付非対応）。 */
  sendCrossAsk: (projectId: string, text: string) => boolean;
}

/** WebSocket URL を構築 */
function buildWsUrl(tabId: string): string {
  const token = getToken();
  // スキームとホストの決定、および base（サブパス配信時の前置パス）の付与は
  // `lib/base` の `wsUrl()` に集約している。
  return `${wsUrl('/ws/web')}?token=${token}&tabId=${tabId}`;
}

/** Lite シェル L3: `useWebSocket` の optional 引数。 */
export interface UseWebSocketOptions {
  /** 指定時はこの tabId で WS を張る（省略時は従来どおり `getTabId()`＝classic の
   * sessionStorage 由来の値）。Lite はマウント時にメモリ生成した tabId をここに渡す。
   * **絶対規則**: `sessionsApi.switchThread()` に渡す tabId と必ず同一値にすること。
   * 食い違うと「参加登録は chatId B・ソケットは chatId A」となり、エラーを一切出さずに
   * WS が無音になる（S1/S2 参照）。 */
  tabId?: string;
}

/**
 * Web チャット用 WebSocket 接続を管理するフック
 * メッセージ・進捗はコールバックで外部管理（タブ切り替え対応）
 */
export function useWebSocket(callbacks?: WebSocketCallbacks, options?: UseWebSocketOptions): UseWebSocketReturn {
  const [connected, setConnected] = useState(false);

  const wsRef = useRef<WebSocket | null>(null);
  const reconnectAttemptsRef = useRef(0);
  const reconnectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pingTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const mountedRef = useRef(true);
  /** コールバックの最新値を常に参照するための ref */
  const callbacksRef = useRef(callbacks);
  callbacksRef.current = callbacks;
  /** `options.tabId` の最新値を常に参照するための ref（`connect` の依存配列を `[]` のまま保つため。
   * 依存配列に入れると、呼び出し側が毎レンダー新しい tabId 値を作った場合に close/open の
   * 再接続ストームになり、そのたびにサーバーで `removeWebParticipantFromAllSessions` が走る）。 */
  const tabIdOverrideRef = useRef(options?.tabId);
  tabIdOverrideRef.current = options?.tabId;
  /** 再起動耐性サイクル（2026-11-25）: `web:server:restarting` を受けたら true にし、
   * 次の close で指数バックオフを使わず短い固定待ちで再接続する（サーバーはもう予告どおり
   * 落ちることが分かっているため、通常の切断と違って「少し待って様子を見る」必要が無い）。 */
  const expectRestartRef = useRef(false);

  const connect = useCallback(() => {
    const token = getToken();
    if (!token) return;

    const tabId = tabIdOverrideRef.current || getTabId();
    const url = buildWsUrl(tabId);

    // 既存の WS があればクリーンアップ（stale close イベント防止）
    if (wsRef.current) {
      const oldWs = wsRef.current;
      oldWs.onclose = null;
      oldWs.onmessage = null;
      oldWs.onerror = null;
      if (oldWs.readyState === WebSocket.OPEN || oldWs.readyState === WebSocket.CONNECTING) {
        oldWs.close();
      }
      wsRef.current = null;
    }

    try {
      const ws = new WebSocket(url);
      wsRef.current = ws;

      ws.onopen = () => {
        if (!mountedRef.current) return;
        const isReconnect = reconnectAttemptsRef.current > 0;
        setConnected(true);
        reconnectAttemptsRef.current = 0;

        // ハートビート（30秒間隔）
        pingTimerRef.current = setInterval(() => {
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: 'web:ping' }));
          }
        }, 30000);

        // 再接続時: セッション再登録・履歴リフレッシュをトリガー
        if (isReconnect) {
          callbacksRef.current?.onReconnect?.();
        }
      };

      ws.onmessage = (event) => {
        if (!mountedRef.current) return;
        try {
          const msg: ServerToWebMessage = JSON.parse(event.data);
          const cb = callbacksRef.current;
          switch (msg.type) {
            case 'web:response':
              cb?.onProgressClear?.(msg.payload.projectId, msg.payload.sessionId, msg.payload.message);
              if (msg.payload.message) {
                cb?.onMessage?.({ role: 'system', content: msg.payload.message, files: msg.payload.files, messageId: msg.payload.messageId, shareUrl: msg.payload.shareUrl }, msg.payload.projectId, msg.payload.sessionId);
              }
              break;
            case 'web:progress':
              cb?.onProgress?.({ output: msg.payload.output, elapsed: msg.payload.elapsed }, msg.payload.projectId, msg.payload.sessionId);
              break;
            case 'web:session_info':
              cb?.onSessionInfo?.(msg.payload.projectId, msg.payload.sessionId, msg.payload.title, msg.payload.agentScopeId);
              break;
            case 'web:user_message':
              // 他タブ/ウィンドウからのユーザーメッセージ
              cb?.onMessage?.({ role: 'user', content: msg.payload.content, files: msg.payload.files, messageId: msg.payload.messageId }, msg.payload.projectId, msg.payload.sessionId);
              break;
            case 'web:tool:approval':
              cb?.onToolApproval?.(msg.payload);
              break;
            case 'web:tool:approval:resolved':
              cb?.onToolApprovalResolved?.(msg.payload);
              break;
            case 'web:tool:approval:auto':
              cb?.onToolApprovalAuto?.(msg.payload);
              break;
            case 'web:error':
              // sessionId はあえて渡さない: payload.sessionId は「拒否された（採用されなかった）
              // 宛先」であり、タブが現在表示している sessionId とは一致しないのが通常
              // （一致したら拒否される理由が無い）。渡すと shouldRouteToTab の sessionId
              // 不一致判定でこのエラー自体が drop されてしまう。projectId だけで届ける（fail-open）。
              // ゴースト進捗ボックス根治サイクル（2026-12-03）: 送信が拒否された以上この
              // ターンの進捗は続かないため、進捗ボックスも合わせてクリアする。
              cb?.onProgressClear?.(msg.payload.projectId);
              cb?.onMessage?.({ role: 'system', content: `❌ ${msg.payload.error}` }, msg.payload.projectId);
              break;
            case 'web:pong':
              break;
            case 'knowledge:answer:delta':
              cb?.onKnowledgeAnswerDelta?.(msg.payload);
              break;
            case 'knowledge:answer:done':
              cb?.onKnowledgeAnswerDone?.(msg.payload);
              break;
            case 'knowledge:answer:error':
              cb?.onKnowledgeAnswerError?.(msg.payload);
              break;
            case 'web:server:restarting':
              // 再起動耐性サイクル: サーバーがまだ正常稼働しているうちに届く予告。
              // 直後の close で指数バックオフに積ませず、短い固定待ちで即再接続させる。
              expectRestartRef.current = true;
              cb?.onServerRestarting?.(msg.payload);
              break;
            case 'web:turn:ended':
              cb?.onTurnEnded?.(msg.payload);
              break;
          }
        } catch {
          // JSON パースエラーは無視
        }
      };

      ws.onclose = () => {
        if (!mountedRef.current) return;
        // 古い WS の close イベントは無視（新しい WS が既に接続済み）
        if (wsRef.current !== ws) return;
        setConnected(false);
        if (pingTimerRef.current) {
          clearInterval(pingTimerRef.current);
          pingTimerRef.current = null;
        }

        // 再起動耐性サイクル: 予告を受けていた切断は 1 秒固定で即再接続（バックオフを進めない）。
        // それ以外は従来どおりの自動再接続（exponential backoff: 2s, 4s, 8s, ... max 30s）。
        const expectedRestart = expectRestartRef.current;
        expectRestartRef.current = false;
        const delay = expectedRestart ? 1000 : Math.min(2000 * Math.pow(2, reconnectAttemptsRef.current), 30000);
        if (!expectedRestart) reconnectAttemptsRef.current++;
        reconnectTimerRef.current = setTimeout(() => {
          if (mountedRef.current) connect();
        }, delay);
      };

      ws.onerror = () => {
        // onclose が後に呼ばれるのでここでは何もしない
      };
    } catch {
      // WebSocket 作成エラー
    }
  }, []);

  // マウント時に接続、アンマウント時にクリーンアップ
  useEffect(() => {
    mountedRef.current = true;
    connect();

    return () => {
      mountedRef.current = false;
      if (reconnectTimerRef.current) {
        clearTimeout(reconnectTimerRef.current);
      }
      if (pingTimerRef.current) {
        clearInterval(pingTimerRef.current);
      }
      if (wsRef.current) {
        wsRef.current.close();
        wsRef.current = null;
      }
    };
  }, [connect]);

  const sendCommand = useCallback((text: string, files?: Array<{ filename: string; content: string; mimeType: string; size?: number }>, projectId?: string, sessionId?: string) => {
    if (!wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) return false;

    // スレッド宛先バグ根治サイクル（2026-11-30）: sessionId は任意。省略時はペイロードに
    // キー自体を含めない（旧サーバー・従来挙動とバイト単位で同一のまま）。
    wsRef.current.send(JSON.stringify({
      type: 'web:command',
      payload: { text, files, ...(projectId ? { projectId } : {}), ...(sessionId ? { sessionId } : {}) },
    }));
    return true;
  }, []);

  /** ツール承認応答を Server に送信 */
  const sendToolApprovalResponse = useCallback((requestId: string, behavior: 'allow' | 'deny', approveAll?: boolean, alwaysAllow?: boolean, answers?: Record<string, string>) => {
    if (!wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) return;

    wsRef.current.send(JSON.stringify({
      type: 'web:tool:approval:response',
      payload: { requestId, behavior, ...(approveAll ? { approveAll: true } : {}), ...(alwaysAllow ? { alwaysAllow: true } : {}), ...(answers ? { answers } : {}) },
    }));
  }, []);

  const sendCrossAsk = useCallback((projectId: string, text: string) => {
    if (!wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) return false;

    wsRef.current.send(JSON.stringify({
      type: 'web:cross:ask',
      payload: { projectId, text },
    }));
    return true;
  }, []);

  return { connected, sendCommand, sendToolApprovalResponse, sendCrossAsk };
}
