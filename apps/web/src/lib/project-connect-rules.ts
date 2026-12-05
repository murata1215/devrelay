/**
 * スレッド宛先バグ根治サイクル（2026-11-30）: プロジェクトタブ切替時に「どう宛先を確定させるか」を
 * 決める純関数（外部 import ゼロ。`cross-ask-rules.ts` / `thread-switch-rules.ts` と同じ流儀。
 * node:test から dist-test/ を直接 import する）。
 *
 * 【背景】従来、プロジェクトタブを切り替えるたびに `sendCommand('//connect <projectId>')`
 * （WS 文字列コマンド）を送っていたが、宛先スレッドを一切伝えていなかったため、サーバー側の
 * `decideConnectTarget()` がユーザーが選んでいたスレッドを無視して「最新 active スレッド」へ
 * 無言でフォールバックすることがあった（doc/devlog/2026-11-30_thread_target.md 参照）。
 *
 * 本関数は、タブが既にスレッド（sessionId）を持っている場合は
 * `POST /api/sessions/:id/switch`（REST、既存の所有者チェック・ended 復活・404 fail-closed を
 * 持つ）に寄せ、`//connect` 文字列コマンドを送らない。sessionId が未確定（新規タブ・
 * まだ `web:session_info` を受けていない）場合や、Agent 再接続直後（`reconnect`、participant
 * 再登録や `startAgentSession` が必要）は、従来どおり `//connect` を送る
 * （この場合も宛先スレッドが既知なら envelope の sessionId として同送し、サーバー側の
 * `services/thread-target-guard.ts` の検証を通す）。
 */

/** `decideProjectSwitchPlan` が扱う最小限のタブ形。 */
export interface ProjectSwitchTabLike {
  projectId: string;
  sessionId?: string | null;
  /** クロスタブ（購読/借用プロジェクトの質問タブ）判定用。`cross-ask-rules.ts` の `isCrossTab` と同じ意味。 */
  kind?: 'own' | 'cross';
}

/** プロジェクトタブ切替のトリガー種別。 */
export type ProjectSwitchTrigger = 'tab-select' | 'after-close' | 'server-select' | 'mount-restore' | 'reconnect';

/** `decideProjectSwitchPlan` の判定結果。 */
export type ProjectSwitchPlan =
  | { kind: 'rest-switch'; projectId: string; sessionId: string }
  | { kind: 'ws-connect'; projectId: string; sessionId?: string }
  | { kind: 'none'; reason: 'no-tab' | 'cross-tab' | 'switch-failed' };

/**
 * プロジェクトタブ切替の方式を決める。
 *
 * 判定順（`tab`/`kind` のガードが `enabled` より優先。キルスイッチ OFF でもクロスタブの
 * 既存の安全性は変えない）:
 * 1. `tab` が無い → `none 'no-tab'`（開いているタブが無ければ何もしない、既存挙動のまま）
 * 2. `kind:'cross'` → `none 'cross-tab'`（`shouldSendConnect()` と同じ結論）
 * 3. `enabled:false` → 常に `ws-connect`、`sessionId` を一切含めない
 *    （= 本サイクル導入前の `sendCommand('//connect <projectId>')` とバイト単位で同一）
 * 4. `trigger:'reconnect'` → 常に `ws-connect`（participant 再登録・Agent 再確立が目的のため
 *    `//connect` 自体は必須。`sessionId` が既知ならそれも同送し、サーバー側の無言フォールバックを防ぐ）
 * 5. `tab.sessionId` が既知 → `rest-switch`（宛先が一意に決まっているので REST switch に寄せる）
 * 6. それ以外（`sessionId` 未確定） → `ws-connect`（失う選択が無く、新規スレッド作成が必要な場合を含む）
 */
export function decideProjectSwitchPlan(input: {
  enabled: boolean;
  tab: ProjectSwitchTabLike | null | undefined;
  trigger: ProjectSwitchTrigger;
}): ProjectSwitchPlan {
  if (!input.tab) return { kind: 'none', reason: 'no-tab' };
  if (input.tab.kind === 'cross') return { kind: 'none', reason: 'cross-tab' };

  if (!input.enabled) return { kind: 'ws-connect', projectId: input.tab.projectId };

  if (input.trigger === 'reconnect') {
    return input.tab.sessionId
      ? { kind: 'ws-connect', projectId: input.tab.projectId, sessionId: input.tab.sessionId }
      : { kind: 'ws-connect', projectId: input.tab.projectId };
  }

  if (input.tab.sessionId) {
    return { kind: 'rest-switch', projectId: input.tab.projectId, sessionId: input.tab.sessionId };
  }
  return { kind: 'ws-connect', projectId: input.tab.projectId };
}

/**
 * `rest-switch` が失敗したときのフォールバックを決める。
 * - 404（スレッドが削除済み等）→ `//connect` にフォールバックする（participant 未登録のまま
 *   タブが取り残されないようにするため。失うスレッド選択は既に存在しない）
 * - 404 以外（500 系等）→ 再試行しない（`none 'switch-failed'`。無限ループ防止）
 * - `rest-switch` 以外の plan はそのまま返す（恒等。呼び出し側が種別を気にせず渡せるようにするため）
 */
export function planAfterSwitchFailure(plan: ProjectSwitchPlan, status: number | null): ProjectSwitchPlan {
  if (plan.kind !== 'rest-switch') return plan;
  if (status === 404) return { kind: 'ws-connect', projectId: plan.projectId };
  return { kind: 'none', reason: 'switch-failed' };
}
