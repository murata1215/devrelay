/**
 * プロジェクト AI 選択サイクル（2026-12-06）: 「プロジェクトごとに使う AI を決める」ための純関数
 * （外部 import ゼロ。`shared-investigation-rules.ts` / `sandbox-dispatch-rules.ts` と同じ流儀）。
 *
 * 背景: `Project.defaultAi`（新スレッドの既定 AI = 「席」）は既に存在するが、以下 4 点が
 * 欠けていた（Windows 機への移行時に chatgpt プロジェクトの席が claude のままになり絵が描けない
 * 事故が起きた。詳細 `doc/devlog/2026-12-06_project_ai.md`）。
 *
 * 1. 新スレッド作成時の AI 決定経路が入口ごとに食い違う
 *    - `//connect`/`p`（`handleProjectConnect`）… 直近スレッドの `aiTool` → 無ければ `defaultAi`
 *    - `POST /api/threads`、MCP `submit_instruction`/`ask_project` … `defaultAi` 直読み
 *    `decideNewThreadAi()` でこの食い違いを無くし、全経路を `defaultAi` 一本（`DEVRELAY_PROJECT_AI`
 *    が有効なとき）に統一する。
 * 2. Agent が「要求された AI が無く別のに差し替えた」と報告してきたときに `Project.defaultAi`
 *    まで書き換えてしまう（`agent-manager.ts` の `handleSessionAiTool()`）。実行時の差し替えは
 *    `pickAvailableAiTool()` が毎回やり直すため、ユーザーの意思である席を書き換える必要が無い。
 *    `decideAiToolSubstitutionWrite()` でこの書き込みをゲートする。
 * 3. `a` コマンドが常に「プロジェクトの席」と「今のスレッド」の両方を書き換えるため、
 *    スレッド限定で一時的に AI を変える手段が無い。`decideAiSwitchScope()` で
 *    `a`（scope='project'、既定）と `a!`（scope='thread'）の書き込み範囲を分ける。
 * 4. REST からプロジェクトの既定 AI を変更する手段が無い（WebUI にも UI が無い）。
 *    `normalizeDefaultAi()` で入力検証を1箇所に集約する。
 */

import type { AiTool } from '@devrelay/shared';
import { AI_TOOL_NAMES } from '@devrelay/shared';

/** `AI_TOOL_NAMES` のキー一覧（= 有効な AiTool 文字列）。実行時に毎回再計算せず固定しておく。 */
const VALID_AI_TOOLS: readonly string[] = Object.keys(AI_TOOL_NAMES);

/**
 * `DEVRELAY_PROJECT_AI` キルスイッチの解決（既定 ON）。
 * `'0'` のときだけ無効（従来挙動 = 直近スレッドの aiTool を優先する継承ロジックに戻る、
 * かつ Agent の差し替え報告で `Project.defaultAi` を上書きする）。
 */
export function isProjectAiEnabled(raw: string | undefined): boolean {
  return raw !== '0';
}

export interface DecideNewThreadAiInput {
  /** `Project.defaultAi` */
  projectDefaultAi: string;
  /** このプロジェクトで直近のセッション（status 不問）の `aiTool`。無ければ null */
  lastSessionAiTool: string | null;
  /** `isProjectAiEnabled(process.env.DEVRELAY_PROJECT_AI)` */
  enabled: boolean;
}

export interface DecideNewThreadAiResult {
  aiTool: string;
  /** ログ・テスト用。どちらの値が採用されたか */
  source: 'project' | 'lastThread';
}

/**
 * 新規スレッド作成時に使う AI を決める単一の判定。
 * - 有効時（既定）: 常に `Project.defaultAi`（= プロジェクトの席）を使う。
 * - 無効時（キルスイッチ OFF）: 従来どおり「直近スレッドの aiTool → 無ければ defaultAi」。
 */
export function decideNewThreadAi(input: DecideNewThreadAiInput): DecideNewThreadAiResult {
  if (!input.enabled) {
    if (input.lastSessionAiTool) {
      return { aiTool: input.lastSessionAiTool, source: 'lastThread' };
    }
    return { aiTool: input.projectDefaultAi, source: 'project' };
  }
  return { aiTool: input.projectDefaultAi, source: 'project' };
}

export interface DecideAiSwitchScopeInput {
  /** `a` = 'project'（既定、省略時と同じ）。`a!` = 'thread' */
  scope: 'project' | 'thread' | undefined;
}

export interface DecideAiSwitchScopeResult {
  /** `Session.aiTool` を書くか（常に true。スレッド切り替え自体は scope を問わず必ず起きる） */
  writeSession: true;
  /** `Project.defaultAi` も合わせて書くか（scope='project' のときだけ true） */
  writeProjectDefault: boolean;
}

/**
 * `a`（プロジェクトの席も変える） / `a!`（このスレッドだけ変える）の書き込み範囲を決める。
 * scope 未指定は 'project'（従来の `a` と完全に同じ挙動を維持するための既定値）。
 */
export function decideAiSwitchScope(input: DecideAiSwitchScopeInput): DecideAiSwitchScopeResult {
  const scope = input.scope ?? 'project';
  return { writeSession: true, writeProjectDefault: scope === 'project' };
}

export interface DecideAiToolSubstitutionWriteInput {
  /** `isProjectAiEnabled(process.env.DEVRELAY_PROJECT_AI)` */
  enabled: boolean;
}

/**
 * Agent からの「要求された AI を別のツールへ無断で差し替えた」報告（`agent:session:aiTool`）を
 * 受けたとき、`Project.defaultAi` まで書き換えてよいかを判定する。
 * - 有効時（既定）: 書き換えない（false）。席はユーザーの意思（`a`/`a!`/REST）でのみ変わる。
 *   実行時の差し替え自体は `pickAvailableAiTool()` が毎回やり直すため、席を動かす必要が無い。
 * - 無効時（キルスイッチ OFF）: 従来どおり書き換える（true、#307 の元の挙動）。
 */
export function decideAiToolSubstitutionWrite(input: DecideAiToolSubstitutionWriteInput): boolean {
  return !input.enabled;
}

export type NormalizeDefaultAiResult =
  | { ok: true; aiTool: AiTool }
  | { ok: false; reason: 'invalid' | 'unavailable' };

/**
 * REST からの `defaultAi` 入力を検証する。
 * - 名前が `AI_TOOL_NAMES` のキーに無ければ `invalid`。
 * - `availableAiTools` が空（= Agent 未接続・オフライン）のときは在庫チェックをせず名前の妥当性
 *   のみ見る（オフラインでも席を仕込めるようにする。`decideSandboxToggle()` と同じ
 *   「行き止まりを作らない」方針）。
 * - `availableAiTools` が非空で、かつ指定ツールがその中に無ければ `unavailable`。
 */
export function normalizeDefaultAi(value: unknown, availableAiTools: readonly string[]): NormalizeDefaultAiResult {
  if (typeof value !== 'string' || !VALID_AI_TOOLS.includes(value)) {
    return { ok: false, reason: 'invalid' };
  }
  if (availableAiTools.length > 0 && !availableAiTools.includes(value)) {
    return { ok: false, reason: 'unavailable' };
  }
  return { ok: true, aiTool: value as AiTool };
}
