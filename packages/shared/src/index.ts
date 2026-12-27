export * from './types.js';
// #309/#310: constants.js は `export *` ではなく明示的な named export にする。
// tsc の CJS 出力（`export *` → `__exportStar` ヘルパーの実行時ループ）は
// Rollup/Vite の commonjs プラグインが静的解析できず、named import が
// "not exported by ..." で消えることがある（dist(CJS) を直接バンドルする経路向けの保険）。
// ただし apps/web の実際の障害の真因はこれではなく、pnpm workspace のシンボリックリンクが
// node_modules の外を指すため Vite の commonjsOptions.include（既定 [/node_modules/]）に
// 掛からず CJS が一切変換されず require() がそのまま残ったことだった（#310 で判明）。
// apps/web 側は vite.config.ts の resolve.alias で src（TS ソース）を直接参照する方式に
// 変更済みなのでこの問題自体を回避しているが、将来 dist(CJS) を直接バンドルする経路が
// 増えた場合に備え、named export 化はそのまま残す。
export {
  SHORTCUTS,
  AI_TOOL_NAMES,
  type ModelOption,
  type ModelSelectableAiTool,
  AI_MODEL_CATALOG,
  UTILITY_MODEL_ANTHROPIC,
  isUnsafeModelId,
  isModelSelectableAiTool,
  STATUS_EMOJI,
  DEFAULT_ALLOWED_TOOLS_LINUX,
  DEFAULT_ALLOWED_TOOLS_WINDOWS,
  PLAN_READONLY_TOOLS,
  PLAN_READONLY_BASH_COMMANDS,
  PLAN_WRITE_BASH_COMMANDS,
  PLAN_WRITE_TOOLS,
  type ScaffoldTemplateOs,
  type ScaffoldTemplateDef,
  SCAFFOLD_TEMPLATE_DEFS,
  getScaffoldTemplateDef,
  DEFAULTS,
} from './constants.js';
export * from './token.js';
// プロキシのバイパス判定（NO_PROXY 相当）。#309/#310 と同じ理由で明示的 named export にする
export {
  normalizeNoProxy,
  shouldBypassProxy,
  toNoProxyEnvValue,
} from './proxy-bypass.js';
export * from './text.js';
export { redactChatInput } from './redact.js';
// #316: i18n.ts も #309/#310 と同じ理由で明示的 named export にする（export * の CJS 変換問題を回避）
export {
  type Language,
  DEFAULT_CHAT_LANGUAGE,
  isLanguage,
  chatMessages,
  type ChatMessageKey,
  tChat,
  getWCommandPrompt,
  W_COMMAND_PROMPT_PREFIXES,
  getHandoverPrompt,
} from './i18n.js';
// manager.devrelay.io へのログイン後リダイレクト用純粋関数（同じ理由で明示的 named export）
export {
  type ManagerRedirectTarget,
  resolveNextTarget,
  buildManagerTokenUrl,
  isManagerRedirectEnabled,
} from './manager-redirect.js';
// Devin 料金可視化サイクル: モデル単価の構造化 + コスト解決（同じ理由で明示的 named export）
export {
  type ModelPrice,
  DEVIN_MODEL_PRICING,
  type NormalizedDevinModelId,
  normalizeDevinModelId,
  resolveDevinModelPrice,
  type UsageTokenCounts,
  estimateCostUsd,
  devinUsageToTokenCounts,
  type CostSource,
  type ResolvedMessageCost,
  resolveMessageCost,
  resolveUsageModel,
  detectDevinModelMismatch,
  DEVIN_MODEL_TRACKING_ALIASES,
  isBillableUsage,
} from './model-pricing.js';
// Usage（コスト集計）サイクル: 人別・グループ別・案件別の集計純関数（同じ理由で明示的 named export）
export {
  USAGE_TIME_ZONE,
  USAGE_LABEL_MAX_LENGTH,
  type UsageThreadRow,
  type UsageAxis,
  USAGE_AXES,
  isUsageAxis,
  type UsageBucket,
  type UsageTotals,
  type UsageNestedBucket,
  usageAxisKey,
  totalUsage,
  summarizeUsage,
  summarizeUsageNested,
  isValidMonthKey,
  jstMonthKey,
  shiftMonthKey,
  jstMonthRange,
  normalizeUsageLabel,
  formatUsageUsd,
  usageChangeRatio,
  usageRowsToCsv,
} from './usage-aggregate.js';
// Usage 案件必須サイクル: コマンド判定（server の natural-language-parser から移設。同じ理由で明示的 named export）
export { isTraditionalCommand } from './command-classify.js';
// 2026-10-27: Gemini CLI `--approval-mode` probe 駆動化（同じ理由で明示的 named export）
// 2026-10-27 サイクル2: plan→exec resume（--session-id / --resume）の決定関数を追加
export {
  type GeminiCapabilities,
  GEMINI_CAPABILITIES_NONE,
  parseGeminiCapabilities,
  type GeminiDegradeReason,
  type GeminiApprovalArgsResult,
  buildGeminiApprovalArgs,
  detectGeminiModelUnavailable,
  isUuidLike,
  type GeminiSessionDegradeReason,
  type GeminiSessionArgsResult,
  buildGeminiSessionArgs,
  resolveGeminiAiSessionId,
  type GeminiSessionFailureKind,
  classifyGeminiSessionFailure,
} from './gemini-args.js';
// エージェント再接続根治サイクル（2026-11-14）: 接続タイムアウト定数 + バックオフ計算の純関数
// （同じ理由で明示的 named export）
export {
  CONNECT_TIMEOUT_MS,
  CONNECT_WATCHDOG_MS,
  type ReconnectDelayInput,
  computeReconnectDelay,
} from './reconnect.js';
// opencode CLI 統合サイクル（2026-12-02）: `opencode run --format json` の argv/env 決定・
// NDJSON パース・usage 加算の純関数（同じ理由で明示的 named export）
export {
  type OpencodeTokens,
  type OpencodeParsedEvent,
  parseOpencodeEventLine,
  decideOpencodeErrorOutcome,
  summarizeOpencodeToolUse,
  type OpencodeUsageTotals,
  OPENCODE_USAGE_ZERO,
  accumulateOpencodeUsage,
  buildOpencodeUsageData,
  buildOpencodeArgs,
  buildOpencodePermissionEnv,
  type OpencodeFailureKind,
  classifyOpencodeFailure,
} from './opencode-args.js';
// 使用モデル誤判定根治サイクル（2026-12-03）: `modelUsage` から本体モデルを選ぶ純関数
// （同じ理由で明示的 named export）
export {
  pickMainModelFromUsage,
  type UsedModelDisplayInput,
  resolveDisplayModel,
} from './used-model-rules.js';
// Bash コマンドの解析・引数判定（同じ理由で明示的 named export）
export {
  type ShellWord,
  type ShellRedirect,
  type ShellCommand,
  type ShellParseResult,
  type ArgumentCheck,
  parseShellCommand,
  hasFileWriteRedirect,
  isSafeEnvAssignment,
  checkCommandArguments,
  SAFE_GIT_GLOBAL_FLAGS,
  isShellCommandWithinProject,
} from './shell-command-rules.js';
