/**
 * スレッド宛先バグ根治サイクル（2026-11-30）: メッセージ送信時に「どの sessionId を宛先として
 * 宣言するか」、または「食い違っていて宣言できないので送信しない」かを決める純関数
 * （外部 import ゼロ。`thread-routing-client.ts` と同じ流儀。node:test から dist-test/ を
 * 直接 import する）。
 *
 * 「クライアントが見ているスレッド」には2つの候補がある: ハイライト（`tab.sessionId`）と
 * 窓の中身（`tab.historySessionId`）。この2つが食い違っている瞬間（まさに本バグの状態）に
 * どちらかを推測して送るのは誤配送のリスクがあるため、文字列として不一致なら **送信しない**
 * （fail-closed）。入力は消さず、呼び出し側が `loadHistory(..., 'replace')` 等で自己修復する。
 */

/** `decideSendTarget` の判定結果。`blocked` は `sessionId` を一切含まない（誤配送に使える値を外に出さない）。 */
export type SendTargetDecision =
  | { kind: 'send'; sessionId?: string }
  | { kind: 'blocked'; reason: 'thread-desync' | 'history-loading' };

/**
 * 送信時の宛先を決める。
 * - キルスイッチ OFF → 常に `{kind:'send'}`（`sessionId` を含めない。本サイクル導入前と同一）
 * - `tabSessionId` が未確定（新規タブ・`web:session_info` 未受信） → `{kind:'send'}`
 *   （サーバー側の `ChannelSession` 決定に委ねる。宣言できるものが無いだけで拒否する理由は無い）
 * - `historySessionId` が `undefined`（未ロード）/`null`（プロジェクト横断表示） →
 *   ハイライト（`tabSessionId`）を正として送る
 * - 両方わかっていて一致 → その sessionId で送る
 * - 両方わかっていて不一致 → `blocked`（`loadingHistory` 中かどうかで理由を分ける。
 *   ユーザーへの案内文言を変えるため）
 */
export function decideSendTarget(input: {
  enabled: boolean;
  tabSessionId?: string | null;
  historySessionId?: string | null;
  loadingHistory: boolean;
}): SendTargetDecision {
  if (!input.enabled) return { kind: 'send' };
  if (!input.tabSessionId) return { kind: 'send' };
  if (input.historySessionId === undefined || input.historySessionId === null) {
    return { kind: 'send', sessionId: input.tabSessionId };
  }
  if (input.historySessionId === input.tabSessionId) {
    return { kind: 'send', sessionId: input.tabSessionId };
  }
  return input.loadingHistory
    ? { kind: 'blocked', reason: 'history-loading' }
    : { kind: 'blocked', reason: 'thread-desync' };
}

/** `blocked` のときに出す注意文の i18n キー（`apps/web/src/i18n/messages.ts` に定義）。 */
export function sendBlockedMessageKey(reason: 'thread-desync' | 'history-loading'): 'chat.sendBlockedDesync' | 'chat.sendBlockedLoading' {
  return reason === 'thread-desync' ? 'chat.sendBlockedDesync' : 'chat.sendBlockedLoading';
}
