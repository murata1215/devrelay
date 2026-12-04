/**
 * 再起動耐性サイクル（2026-11-25）で追加された `ensureTrackerForLateOutput()`（session-manager.ts）は、
 * 進捗トラッカーが無いセッションに出力が届いたら無条件で進捗トラッカーを作り直していた。
 * これは「サーバー再起動で実行中ターンの tracker が失われた」ケースの救済が本来の目的だったが、
 * 「AI実行が正常に完了した**後**に届いた、完了とは無関係の遅延出力」も同じ条件に当たってしまい、
 * 二度と `isComplete:true` が来ないゴーストの進捗トラッカーを作ってしまっていた
 * （2026-12-02 実機確認。「処理中... N分経過」がハードタイムアウト=既定150分まで表示され続けた。
 * 真因は Agent 側の #291-B コンテキスト警告が isComplete:true の完了メッセージの**後**に
 * isComplete:false の別メッセージとして追送されていたこと。詳細 `doc/devlog/` 参照）。
 *
 * 外部 import ゼロの純粋な判定だけをここに切り出す（late-output-rules.test.mjs から直接検証する。
 * progress-timeout.ts / update-busy-rules.ts と同じ流儀）。
 */

/**
 * `DEVRELAY_REARM_REQUIRE_INFLIGHT` 環境変数を解釈する。既定 ON（'0' が明示されたときのみ無効化）。
 * OFF にすると本ガード自体を行わず、従来どおり tracker 不在時は常に再武装する
 * （`DEVRELAY_PROGRESS_REARM=0` とは独立したキルスイッチ。あちらは再武装機能自体を止める）。
 */
export function isRearmRequireInFlightEnabled(raw: string | undefined): boolean {
  return raw !== '0';
}

/**
 * tracker 再武装を許可するかどうかを決める。
 *
 * - `requireInFlightEnabled=false`（キルスイッチ OFF）: 判定を行わず常に許可（従来挙動）。
 * - `inFlightTurnsTracked=false`（`DEVRELAY_UPDATE_BUSY_GUARD=0` で実行中ターン台帳自体が
 *   populate されていない）: 台帳が「このセッションは終わっている」ことの証拠になり得ないため、
 *   判定材料なしとみなし常に許可する（他機能のキルスイッチと誤って連動し、再起動復元が
 *   機能しなくなる事故を避けるため）。
 * - 上記いずれでもない場合のみ、実行中ターン台帳にこのセッションのエントリがあるとき（`turnInFlight`）
 *   だけ再武装を許可する。エントリが無い＝サーバー視点では既にターンが完了しているため、
 *   遅延出力は再武装させず捨てる。
 */
export function shouldRearmTracker(args: {
  requireInFlightEnabled: boolean;
  inFlightTurnsTracked: boolean;
  turnInFlight: boolean;
}): boolean {
  if (!args.requireInFlightEnabled) return true;
  if (!args.inFlightTurnsTracked) return true;
  return args.turnInFlight;
}
