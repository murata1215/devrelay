/**
 * スレッド宛先バグ根治サイクル（2026-11-30）: `web:session_info` 受信時に、窓（チャット本文）と
 * 左ペインのハイライト（`tab.sessionId`）を食い違わせないための判定を行う純関数（外部 import
 * ゼロ。`thread-switch-rules.ts` / `thread-routing-client.ts` と同じ流儀。node:test から
 * dist-test/ を直接 import する）。
 *
 * 【背景】従来の `handleSessionInfo`（ChatPage.tsx）は `tab.sessionId` を書き換えるだけで、
 * 履歴が既に読み込み済み（`historyLoaded:true`）だと本文を読み直さなかった。サーバー主導で
 * （`//connect` の hint フォールバック・`handleContinue` 経由の自動再接続等）宛先スレッドが
 * 裏で変わると、「左のハイライトは新スレッド・窓の中身は旧スレッドのまま」という食い違いが
 * 発生し、直後に届く新スレッドの応答が旧スレッドの窓に表示されてしまっていた
 * （doc/devlog/2026-11-30_thread_target.md 参照）。
 *
 * 【前サイクルとの両立】2026-11-30 入力下書きのスレッド単位化（`composer-draft-rules.ts`）が
 * 定めた不変条件「`handleSessionInfo` は下書き（`inputText`/`pendingFiles`/`composerDrafts`）を
 * 一切動かさない」を本モジュールも維持する。`SessionInfoAction` の型に draft 系フィールドを
 * 一切持たせないことで構造的に保証する。
 */

/** `decideSessionInfoAction` の判定結果。`adopt-and-replace` が本サイクルの核（窓の再同期）。 */
export type SessionInfoAction =
  | { kind: 'adopt' }
  | { kind: 'adopt-and-load' }
  | { kind: 'adopt-and-replace' };

/**
 * `web:session_info` 受信時にタブへどう適用すべきかを決める。
 *
 * - キルスイッチ OFF → 現行の表引き（`!historyLoaded && !loadingHistory` のときだけ
 *   `adopt-and-load`、それ以外は `adopt`）と完全に同一の結果を返す
 * - `tabSessionId` が未確定（`null`/`undefined`。新規タブ・まだ `web:session_info` を受けていない）
 *   → 初回バインドとして現行どおりの表引きに従う（サーバー主導の「不意の変更」とは区別する。
 *   区別しないと、新規タブの最初の 1 件を常に `adopt-and-replace` 扱いしてしまい、通常の
 *   `loadHistory(initial)` 相当の挙動が取れなくなる）
 * - 宛先 sessionId が同一（`tabSessionId === incomingSessionId`）かつ未ロード → `adopt-and-load`
 *   （現行どおりの初回ロード）
 * - 宛先 sessionId が同一かつ既ロード → `adopt`（何もしない、現行どおり）
 * - 宛先が異なるが `historySessionId === incomingSessionId`（既にそのスレッドを表示済み）→
 *   `adopt`（二重ロード回避）
 * - 宛先が異なるが `pendingSwitchSessionId === incomingSessionId`（ユーザー操作による切替が
 *   進行中）→ `adopt`（REST 応答後の `switchTabToThread` の `'replace'` に任せる）
 * - 上記のいずれでもない（サーバー主導の不意の変更）→ `adopt-and-replace`
 *   （`loadHistory(projectId, incoming, 'replace')` を呼ばせる。本バグの直接修正）
 */
export function decideSessionInfoAction(input: {
  enabled: boolean;
  tabSessionId?: string | null;
  incomingSessionId: string;
  historyLoaded: boolean;
  loadingHistory: boolean;
  historySessionId?: string | null;
  pendingSwitchSessionId?: string | null;
}): SessionInfoAction {
  const legacyAction: SessionInfoAction =
    !input.historyLoaded && !input.loadingHistory ? { kind: 'adopt-and-load' } : { kind: 'adopt' };

  if (!input.enabled) return legacyAction;

  if (input.tabSessionId == null) return legacyAction;

  if (input.tabSessionId === input.incomingSessionId) return legacyAction;

  if (input.historySessionId === input.incomingSessionId) return { kind: 'adopt' };
  if (input.pendingSwitchSessionId === input.incomingSessionId) return { kind: 'adopt' };

  return { kind: 'adopt-and-replace' };
}
