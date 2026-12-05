/**
 * ゴースト進捗ボックス根治サイクル（2026-12-03）: 進捗ボックスを消す唯一の手段だった
 * `web:response`（`finalizeProgress()` が `sessionParticipants` 登録先にのみ配信）は、
 * WS 再接続直後や `//connect` 処理中など「そのタブが一時的に participant から外れている」
 * 窓に当たると 1 通も届かず、WebUI 側の `Tab.progress` state が永久に残ってしまう
 * （`ProgressIndicator` のローカル経過タイマーだけが動き続け「処理中... (180s)」のように見える）。
 *
 * この問題は MCP `ask_project` が作る疑似クライアント（`mcpask:<userId>:<sessionId>`、
 * platform='web' として登録される）で特に起きやすい。WebUI 側はそのスレッドを開いて
 * 進捗を見ることはできても、ブラウザタブ自身は別の participant 登録（`web:<userId>:<tabId>`）
 * なので、`finalizeProgress()` の配信ループは `mcpask:...` にしか送らない。
 *
 * 根治方針: `sessionParticipants` に依存しない「ターン終了シグナル」を別フレーム
 * （`web:turn:ended`）として、セッション所有者の全ブラウザタブへ無条件で届ける
 * （`broadcastWebRawMessageToUser()` と同じ設計。tool 承認横取り防止サイクルで
 * 導入済みの「所有者スコープのみ全タブ配信」の流儀を踏襲する）。
 *
 * 外部 import ゼロの純粋な判定だけをここに切り出す（late-output-rules.ts と同じ流儀）。
 */

/**
 * `DEVRELAY_TURN_END_SIGNAL` 環境変数を解釈する。既定 ON（'0' が明示されたときのみ無効化）。
 * OFF にすると `web:turn:ended` フレームを一切送らない（本サイクル導入前と同一の挙動に戻す
 * キルスイッチ）。
 */
export function isTurnEndSignalEnabled(raw: string | undefined): boolean {
  return raw !== '0';
}

/**
 * ターン終了シグナルを実際に送信すべきか決める。
 *
 * - `enabled=false`（キルスイッチ OFF）: 送らない。
 * - `suppressed=true`: `startProgressTracking()` 冒頭の「既存 tracker の掃除」
 *   （新しいターンを開始するために古い tracker を消すだけ）はターンの終了ではないため送らない。
 * - `hadTracker=false` でも送る: tracker が既に無い状態での `stopProgressTracking()` 呼び出し
 *   （二重呼び出し等）でも、クライアント側が「このセッションは実行中でない」と知る機会を
 *   増やすことに害はない（idempotent な negative ack のため）。
 */
export function decideTurnEndEmit(args: {
  enabled: boolean;
  suppressed: boolean;
}): 'emit' | 'skip' {
  if (!args.enabled) return 'skip';
  if (args.suppressed) return 'skip';
  return 'emit';
}
