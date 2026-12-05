/**
 * 要約スイッチサイクル（2026-11-28）: チャット画面の「要約」トグル（`terminalMode`/`sandbox` と
 * 同形、Project 単位）の `title` 属性に出す案内文を決める純関数（外部 import ゼロ。
 * `sandbox-toggle-rules.ts` と同じ流儀。node:test から dist-test/ を直接 import する）。
 *
 * Sandbox と異なり、この機能は Agent の対応状況に関わらずいつでも押せる（サーバー側の
 * 要約処理は純粋にプロジェクト設定を見るだけのため、Agent 側の capability 申告は不要）。
 * 代わりに「要約用の AI プロバイダー・鍵が未設定」という、押しても効果が出ない状態を
 * ツールチップで案内する（`GET /api/projects/:id/reply-summary` が返す `keyConfigured`）。
 */

export interface ReplySummaryToggleState {
  replySummaryEnabled: boolean;
  keyConfigured: boolean;
}

export interface ReplySummaryToggleDecision {
  titleKey: 'chat.replySummaryOn' | 'chat.replySummaryOff' | 'chat.replySummaryNoKey';
}

/**
 * 要約トグルの `title` 属性に出す i18n キーを決める。
 * - 鍵未設定（`keyConfigured:false`）なら ON/OFF に関わらず案内を優先する
 *   （ON にしても要約されず元文がそのまま出るだけなので、先に気付けるようにする）
 * - 鍵設定済みなら通常どおり ON/OFF の状態を表示する
 */
export function decideReplySummaryToggle(state: ReplySummaryToggleState): ReplySummaryToggleDecision {
  if (!state.keyConfigured) return { titleKey: 'chat.replySummaryNoKey' };
  return { titleKey: state.replySummaryEnabled ? 'chat.replySummaryOn' : 'chat.replySummaryOff' };
}
