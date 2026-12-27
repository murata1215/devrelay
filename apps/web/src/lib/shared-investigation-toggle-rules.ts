/**
 * 共用調査モードサイクル（2026-12-05）: Agent Settings モーダルの「共用調査」トグルの `title` 属性に
 * 出す案内文を決める純関数（外部 import ゼロ。`reply-summary-toggle-rules.ts` と同じ流儀。
 * node:test から dist-test/ を直接 import する）。
 *
 * サーバー側の可否判定（`DEVRELAY_SHARED_INVESTIGATION` キルスイッチ・capability 申告・
 * 許可コマンド欄の有無）は ask の実行時に fail-closed で評価される（`decideSharedInvestigation()`）
 * ため、このトグル自体は Agent の対応状況に関わらずいつでも押せる（Sandbox と異なり「押しても
 * 行き止まりになる」危険が無い。DB フラグを立てるだけで、効果が出るかは ask 時に決まる）。
 * 代わりに「宛先 Agent が未対応で押しても効果が無い」状態をツールチップで案内する。
 */

export interface SharedInvestigationToggleState {
  sharedInvestigation: boolean;
  /** 宛先 Agent がオンラインかつ `'cross-ask-shared-investigation-strict'` capability を申告しているか */
  supported: boolean;
}

export interface SharedInvestigationToggleDecision {
  titleKey: 'chat.sharedInvestigationOn' | 'chat.sharedInvestigationOff' | 'chat.sharedInvestigationUnsupported';
}

/**
 * 共用調査トグルの `title` 属性に出す i18n キーを決める。
 * - 宛先 Agent 未対応（`supported:false`）なら ON/OFF に関わらず案内を優先する
 *   （ON にしてもクロス ask での Bash は開かず従来どおりになるだけなので、先に気付けるようにする）
 * - 対応済みなら通常どおり ON/OFF の状態を表示する
 */
export function decideSharedInvestigationToggle(state: SharedInvestigationToggleState): SharedInvestigationToggleDecision {
  if (!state.supported) return { titleKey: 'chat.sharedInvestigationUnsupported' };
  return { titleKey: state.sharedInvestigation ? 'chat.sharedInvestigationOn' : 'chat.sharedInvestigationOff' };
}
