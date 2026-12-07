/**
 * プロジェクト AI 選択サイクル（2026-12-06）: Agent Settings モーダルの「プロジェクト設定」表に足す
 * 「AI」列（セレクト）の選択肢・ヒントを決める純関数（外部 import ゼロ。
 * `shared-investigation-toggle-rules.ts` と同じ流儀。node:test から dist-test/ を直接 import する）。
 *
 * 表示名（`AI_TOOL_NAMES`）はここでは解決しない。呼び出し側（`MachinesPage.tsx`）が
 * `@devrelay/shared` から直接 import して表示文字列に変換する（`SettingsPage.tsx` の
 * 既存パターンと同じ。この純関数は値（AiTool 文字列）のみを扱う）。
 *
 * 判定の芯（行き止まりを作らない。`decideSandboxToggle()` と同じ方針）:
 * - `availableAiTools` が空（Agent オフライン・未接続）のときは在庫チェックができないため、
 *   既知の全 AI ツール名（`knownAiTools`）をそのまま選択肢にする。
 * - `availableAiTools` が非空のときはそれを選択肢にするが、現在の `defaultAi` がその中に無くても
 *   （Agent 構成が変わった後等）必ず選択肢に含める（押せないセルを作らない）。
 */

export interface ProjectAiSelectInput {
  /** Project.defaultAi（現在の席） */
  defaultAi: string;
  /** マシン単位で選べる AI 一覧。Agent 未接続なら空配列（= 在庫チェックできない） */
  availableAiTools: readonly string[];
  /** 既知の全 AI ツール名（`AI_TOOL_NAMES` のキー等）。呼び出し側から渡す */
  knownAiTools: readonly string[];
}

export interface ProjectAiSelectDecision {
  /** セレクトに出す選択肢（値のみ）。現在値は必ず含める */
  options: string[];
  /** `availableAiTools` が空で在庫チェックできていないか */
  availabilityUnknown: boolean;
  titleKey: 'chat.defaultAiHint' | 'chat.defaultAiHintUnknown';
}

export function decideProjectAiSelect(input: ProjectAiSelectInput): ProjectAiSelectDecision {
  const availabilityUnknown = input.availableAiTools.length === 0;
  const pool = availabilityUnknown ? input.knownAiTools : input.availableAiTools;
  const options = pool.includes(input.defaultAi) ? [...pool] : [input.defaultAi, ...pool];
  return {
    options,
    availabilityUnknown,
    titleKey: availabilityUnknown ? 'chat.defaultAiHintUnknown' : 'chat.defaultAiHint',
  };
}
