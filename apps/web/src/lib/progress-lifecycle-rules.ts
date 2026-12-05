/**
 * ゴースト進捗ボックス根治サイクル（2026-12-03）: 「AI の回答は届いているのに『処理中...(Ns)』が
 * 消えない」既存バグへの対策を純関数として切り出す（外部 import ゼロ。`thread-routing-client.ts` /
 * `session-info-rules.ts` と同じ流儀。node:test から dist-test/ を直接 import する）。
 *
 * 【背景】進捗ボックス（`Tab.progress`）を消す手段は従来 `web:response` 受信時の
 * `clearProgressOnTab`（ChatPage.tsx）だけだった。この 1 通は次の 3 つの関門を全部通らないと
 * 効かない:
 *   1. サーバー側の `sessionParticipants` 登録（WS 再接続直後は一時的に外れている）
 *   2. `shouldRouteToTab()`（payload と tab の sessionId 不一致で drop）
 *   3. `suppressConnectRef`（`//connect` 送信中は本文の種類を見ずに無条件でクリアを抑止）
 * どれか 1 つで落ちると、クライアント側に復旧手段が無く「処理中...」が永久に残り、
 * `ProgressIndicator` のローカル経過タイマー（1秒ごと自走、依存配列 `[]`）だけが動き続ける
 * （実機事例: MCP `ask_project` が作る疑似クライアント宛の応答は、WebUI タブが一時的に
 * participant から外れていると 1 通も届かない。詳細 `doc/devlog/2026-12-03_stale_progress_box.md`）。
 *
 * 【対策】
 * - 関門3の根治: `decideProgressClear()` — `suppressConnect` は「本文が実際に接続応答のとき」
 *   だけ効かせる（関門1/2 は temporary にお見逃ししても、せめて本文が回答そのものなら消す）。
 * - 関門1/2 を迂回する負のシグナル: `decideTurnEndedClear()` — サーバー別経路
 *   （`web:turn:ended`、`sessionParticipants` に依存しない）で届く「このセッションは実行中でない」
 *   を、進捗自身が持つ sessionId で照合してクリアする（`shouldRouteToTab`/`suppressConnectRef` を
 *   一切通さない）。
 * - 最後の安全網: `isProgressStale()` — 上記がすべて外れても、更新が来なくなってから
 *   十分な時間（既定90秒、サーバー更新間隔8秒の10倍以上）が経てば失効させる。
 *
 * `isProgressHealEnabled()` は WebUI 側キルスイッチ（localStorage `devrelay-progress-heal`）。
 * `'0'` で本サイクルの変更を丸ごと無効化し、導入前と完全に同一の挙動に戻す
 * （`isThreadTargetFlagEnabled()` 等と同じ流儀）。
 */

/** `web:response` の本文が「`//connect` 応答（接続/再接続の通知）」かどうかを判定する。 */
export function isConnectAckMessage(content: string): boolean {
  return content.includes('に接続') || content.includes('に再接続');
}

/** `DEVRELAY_TURN_END_SIGNAL` と対になる WebUI 側キルスイッチの値を解釈する。既定 ON。 */
export function isProgressHealEnabled(raw: string | null | undefined): boolean {
  return raw !== '0';
}

/** `decideProgressClear` の判定結果。`clear:false` の `reason` はログ診断用。 */
export type ProgressClearDecision =
  | { clear: true }
  | { clear: false; reason: 'route-drop' | 'connect-ack-suppressed' };

/**
 * `web:response` 受信時、進捗ボックスを実際にクリアしてよいか判定する。
 *
 * - `routeDrop`（`shouldRouteToTab` が drop 判定）が最優先で false。
 * - `enabled=false`（キルスイッチ OFF）: 旧実装と完全同一 — `suppressConnect` が true なら
 *   本文の種類を見ずに無条件で false（関門3をそのまま再現する）。
 * - `enabled=true` かつ `suppressConnect=true`: 本文が実際に接続応答のときだけ false にする
 *   （関門3の根治本体。`//connect` 処理中に割り込んだ本物の回答はここを通って clear される）。
 */
export function decideProgressClear(input: {
  enabled: boolean;
  suppressConnect: boolean;
  messageContent?: string | null;
  routeDrop: boolean;
}): ProgressClearDecision {
  if (input.routeDrop) return { clear: false, reason: 'route-drop' };
  if (input.suppressConnect) {
    if (!input.enabled) return { clear: false, reason: 'connect-ack-suppressed' };
    if (isConnectAckMessage(input.messageContent ?? '')) {
      return { clear: false, reason: 'connect-ack-suppressed' };
    }
  }
  return { clear: true };
}

/**
 * `web:turn:ended`（`sessionParticipants` 登録に依存しないターン終了シグナル）を受けて、
 * 対象タブの進捗をクリアしてよいか判定する。`shouldRouteToTab`/`suppressConnectRef` は
 * 一切見ない — 進捗自身が持つ sessionId（`progressSessionId`、届いた時点の payload から
 * 保存した値）と、シグナルの `payloadSessionId` が一致するときだけクリアする。
 *
 * `progressSessionId` が無い（進捗自体が既に無い、または sessionId 不明のまま保存された）
 * 場合は false（何もしない。誤って無関係な進捗を消さないための fail-safe）。
 */
export function decideTurnEndedClear(input: {
  enabled: boolean;
  progressSessionId?: string | null;
  payloadSessionId: string;
}): boolean {
  if (!input.enabled) return false;
  return !!input.progressSessionId && input.progressSessionId === input.payloadSessionId;
}

/** 自己修復ウォッチドッグの既定しきい値（ms）。サーバー更新間隔（8秒）の10倍以上の余裕を持たせる。 */
export const DEFAULT_PROGRESS_STALE_AFTER_MS = 90_000;

/**
 * 進捗が「失効した」とみなせるか判定する（最後の安全網）。
 *
 * - `enabled=false` または `staleAfterMs<=0`: 判定自体を行わない（false 固定）。
 * - `connected=false`（WS 切断中）: 失効させない。`ProgressIndicator` のローカル経過タイマーは
 *   「WS 切断中もカウントを続ける」設計（コメント参照）であり、再接続すれば `web:progress` の
 *   再送または `web:turn:ended` のどちらかで正しい状態に復帰する。切断中に時間切れで消すと、
 *   再接続直後にまだ実行中のターンの進捗まで誤って失わせてしまう。
 */
export function isProgressStale(input: {
  enabled: boolean;
  connected: boolean;
  lastProgressAtMs: number;
  nowMs: number;
  staleAfterMs: number;
}): boolean {
  if (!input.enabled) return false;
  if (input.staleAfterMs <= 0) return false;
  if (!input.connected) return false;
  return input.nowMs - input.lastProgressAtMs > input.staleAfterMs;
}
