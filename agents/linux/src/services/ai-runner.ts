import { spawn, ChildProcess, execSync, exec as execCb } from 'child_process';
import { promisify } from 'util';
import path from 'path';
import fs from 'fs';
import os from 'os';
import crypto from 'crypto';
import { DEFAULT_ALLOWED_TOOLS_LINUX, PLAN_READONLY_TOOLS, PLAN_READONLY_BASH_COMMANDS, PLAN_WRITE_BASH_COMMANDS, PLAN_WRITE_TOOLS, isUnsafeModelId, tChat, DEFAULT_CHAT_LANGUAGE, detectDevinModelMismatch, toNoProxyEnvValue, parseGeminiCapabilities, buildGeminiApprovalArgs, GEMINI_CAPABILITIES_NONE, detectGeminiModelUnavailable, buildGeminiSessionArgs, resolveGeminiAiSessionId, classifyGeminiSessionFailure, buildOpencodeArgs, buildOpencodePermissionEnv, parseOpencodeEventLine, summarizeOpencodeToolUse, OPENCODE_USAGE_ZERO, accumulateOpencodeUsage, buildOpencodeUsageData, decideOpencodeErrorOutcome, classifyOpencodeFailure, isShellCommandWithinProject } from '@devrelay/shared';
import type { AiTool, AiUsageData, ScreenAnalysis, Language, GeminiCapabilities, GeminiDegradeReason, GeminiSessionDegradeReason, OpencodeUsageTotals } from '@devrelay/shared';
import type { AgentConfig } from './config.js';
import { getBinDir } from './config.js';
import { buildClaudeWrapperCmd } from './win-script-file.js';
import { parseStreamJsonLine, formatContextUsage, isContextWarning, getContextWarningMessage, type ContextUsage } from './output-parser.js';
import { matchesToolRule, isAllowedByRules, decidePlanPermission, decideBashCommand, splitShellSegments, tokenizeSegment } from './plan-permission.js';
import { isBashAutoApprovedByRules } from './plan-permission.js';
import { classifyCliFailure, isWorkspaceTrustError } from './cli-failure.js';
import { buildDevinCapabilityDetail, formatDevinFlagList, isDevinBannerLine, isDevinToolRejectionText } from './devin-diagnostics.js';
import { buildAtifDigest, resolveAtifTurnUsage, summarizeAtifEntry, endedWithoutAnswer, extractRejectionEvidence, extractBlockedCommands, sliceStepsFromOffset, type AtifStepSummary } from './devin-atif.js';
import { isNoisyChangedPath, DEFAULT_FILE_WATCH_NOTICE_LIMIT } from './devin-file-watch.js';
import { parseDevinSessionList, pickDevinSessionId, type DevinSessionEntry } from './devin-session-pick.js';
import { buildKillPlan, resolveKillTimings, shouldEmitHeartbeat, type KillStage } from './process-tree-kill.js';
import { saveClaudeSessionId, saveContextUsage, loadClaudeSessionId, clearClaudeSessionId, loadDevinSessionId, saveDevinSessionId, clearDevinSessionId, loadDevinModel, saveDevinModel, clearDevinModel, loadDevinAtifStepOffset, loadDevinAtifUsageOffset, saveDevinAtifStepOffset, clearDevinAtifStepOffset, loadDevinPermissionMode, saveDevinPermissionMode, clearDevinPermissionMode, loadSessionMeta, loadCodexSessionId, saveCodexSessionId, clearCodexSessionId, listDevinSessionOwners, loadOpencodeSessionId, saveOpencodeSessionId, clearOpencodeSessionId } from './session-store.js';
import { decideResume, type ResumeSource } from './resume-priority.js';
import { isEphemeralSession } from './session-scope.js';
import { getServerSkipPermissions, reportClaudeAuthExpiredFromRuntime, reportClaudeAuthOkFromRuntime } from './connection.js';
// サイクルP1.3: resolveSystemClaude() は claude-path.ts（外部 import ゼロに近い最小モジュール）へ移設し、
// ここでは re-export のみ行う（src/index.ts・services/claude-auth.ts の既存 import 経路を維持するため）。
import { resolveSystemClaude } from './claude-path.js';
// サイクル SDK-1: getClaudeExecutableFallback() / logClaudeExecutableStatus() は
// sdk-executable.ts（0.2 系 cli.js / 0.3 系ネイティブバイナリの両対応版）へ移設し、
// ここでは re-export のみ行う（呼び出し元は無変更）。
import { getClaudeExecutableFallback, logClaudeExecutableStatus } from './sdk-executable.js';
import { resolveLoopGuardConfig, createLoopGuardState, observeLoopGuardEvent, checkWallClock } from './sdk-loop-guard.js';
import { resolveSdkMaxTurns, mapResultSubtypeToStopReason } from './sdk-stop-reason.js';
import { resolveBackgroundTaskConfig, createBackgroundTaskState, observeBackgroundTaskEvent, decideResultDeferral } from './sdk-background-tasks.js';
import { buildSdkPromptStream } from './sdk-prompt-stream.js';
import { buildTaskSdkTools, decideTaskToolPermission } from './task-run-rules.js';
import { classifyTerminalStartupFailure } from './terminal-session-id.js';
// サイクルP1: Capability 配布基盤の prelaunch 入口（provider 判定は共通層側の表で行う）
import { reconcileForRunner } from './capability-sync.js';
// raw-completion（ゲーム席用の素の completion API）: SDK オプション上書き・deny 判定の純関数群
import { buildRawSdkOverrides, buildRawEnv, isRawToolDenied, buildRawDenyMessage, resolveRawUsedModel, type RawEffort } from './raw-completion-mode.js';
import { isTurnStale } from './update-guard-rules.js';
// サイクルS2a: クロス ask スコープ（isolated/resumable-scoped）の読める範囲・使えるツール制限。
// SDK オプション上書き・deny 判定の純関数群（外部 import ゼロ）+ fs を要する実体パス判定。
import { decideCrossAskToolPermission, buildCrossAskSdkOverrides, buildCrossAskEnv, decideCrossAskInitAssertion, CROSS_ASK_AUTO_MEMORY_DIR, isDeniedProjectRelativePath } from './cross-ask-scope-rules.js';
import { resolveProjectRootReal, checkCrossAskPath } from './cross-ask-path-guard.js';
// サイクル SB-1a-2: チャット経路の Sandbox 実行（Windows + Claude Code 専用）。判定は本ファイルの
// 単一のチョークポイント（`sendPromptToAiImpl()`、端末モード/SDK 分岐より前）のみで行う。
import { decideSandboxTarget } from './sandbox-target.js';
import { decideSandboxTurnEligibility, buildSandboxDenialMessage } from './sandbox-readiness.js';
import { isSandboxDisabledBySwitch, prepareSandboxLaunch, buildRuntimeSandboxDenialContext, type SandboxLaunch } from './sandbox-preflight.js';
import { loadConfig as loadAgentConfigFresh } from './config.js';
// サイクルSB-1b: サーバーが伝えた Project.sandboxEnabled を sessionId 単位で引く（retryOptions の
// 取りこぼしに頼らない。sandbox-session-flag.ts 参照）。
import { getServerSandboxEnabled } from './sandbox-session-flag.js';
// core#383: 旧 Claude CLI（--session-id 未対応）を検出した場合のプロセス内フォールバックフラグ。
// 一度 true になったら、この Agent プロセスが再起動されるまで以後の全ターンで
// --session-id を渡さない（legacy argv = 画面スクレイプによる旧来のセッション ID 取得に戻す）。
let legacyCliSessionIdUnsupported = false;
// terminal-runner は node-pty / @xterm/headless に依存するネイティブ寄りモジュール。
// 端末モード未使用時はロードしない（node-pty のネイティブビルド欠落でも Agent 全体は起動できる）
type TerminalRunnerModule = typeof import('./terminal-runner.js');
let terminalRunnerModule: TerminalRunnerModule | null = null;
async function loadTerminalRunner(): Promise<TerminalRunnerModule> {
  if (!terminalRunnerModule) {
    terminalRunnerModule = await import('./terminal-runner.js');
  }
  return terminalRunnerModule;
}
import { query } from '@anthropic-ai/claude-agent-sdk';
import type { CanUseTool, PermissionResult, HookJSONOutput } from '@anthropic-ai/claude-agent-sdk';

interface AiSession {
  sessionId: string;
  process: ChildProcess;
  projectPath: string;
  aiTool: AiTool;
  /** 今サイクル: 実行中の子プロセスツリーを段階的に停止し、停まらなければターンを強制確定する。
   *  sendPromptToAi() の実行中だけ設定される（close ハンドラで undefined に戻す）。 */
  requestKill?: (reason: string) => void;
}

// #276: Devin の `--export`（ATIF 形式で各ステップをファイル書き出し）対応可否キャッシュ。
// v2026.5.26-0 で追加されたバージョン依存フラグのため、初回に `devin --help` でプローブして判定する。
// null=未判定 / true=対応 / false=非対応
let devinSupportsExport: boolean | null = null;

// #308: Codex CLI（`codex exec`）のフラグ対応可否キャッシュ。バージョンによって
// `--json`（構造化出力）や `resume` サブコマンドの有無が変わるため、初回に `--help` でプローブする。
let codexCapabilitiesCache: { json: boolean; resume: boolean } | null = null;

// #309: Gemini CLI / Devin CLI の `--model` フラグ対応可否キャッシュ（plan/exec モデル分離用）。
// 旧バージョンで未対応の場合、引数を付けずに CLI デフォルトへ劣化させる。
// 2026-10-26: exec ターンでシェル実行を自動承認するための `--approval-mode`（choices に yolo を含むか）/
// `--yolo` 対応可否もここに追加（gemini_exec_shell_20261026.md参照）。
// 2026-10-27: 判定本体は `@devrelay/shared` の `parseGeminiCapabilities()`（純粋関数）に委譲。
// ここでは probe 結果のキャッシュのみ保持する。
let geminiCapabilitiesCache: GeminiCapabilities | null = null;
// `gemini --help` 自体の実行に失敗したかどうか（all-false キャッシュと区別して警告文言を切り替えるため）
let geminiProbeFailed = false;
// Gemini で劣化が起きた場合の警告をプロセス寿命中 1 回だけ出すためのラッチ（理由ごと）
const geminiDegradeWarned = new Set<GeminiDegradeReason>();
// 2026-10-27 サイクル2: probe 時に取得した `gemini --version` の結果をモジュール変数に保持する。
// `gemini.sessionIdUnsupported` 等の警告文言に実バージョンを埋め込み、gemini-user 機体のような
// 「このユーザーのホームが読めず手元でバージョン確認できない」機体でもチャットから分かるようにする。
let geminiVersionCache = 'unknown';
// セッション関連（--session-id / --resume）の劣化警告をプロセス寿命中 1 回だけ出すためのラッチ
const geminiSessionDegradeWarned = new Set<GeminiSessionDegradeReason>();

// opencode CLI 統合サイクル（2026-12-02）: プランターンで bash/edit/webfetch/patch を env で
// 明示 deny している旨の案内（#325「静かなフォールバック禁止」）をプロセス寿命中 1 回だけ出すためのラッチ。
let opencodePlanWarned = false;
// #344: `ok:false`（probe 失敗）の場合は全フラグ true と楽観的に仮定して cache する（理由は関数 JSDoc 参照）。
// 楽観キャッシュは TTL 付き（devinCapabilitiesFailedAt と併用）で、devin が後から PATH に現れても
// Agent プロセスを再起動しなくても再検出できるようにする。`ok:true`（実際に probe 成功）は無期限キャッシュ。
let devinCapabilitiesCache: {
  model: boolean;
  agentConfig: boolean;
  config: boolean;
  permissionMode: boolean;
  promptFile: boolean;
  export: boolean;
  respectWorkspaceTrust: boolean;
  version: string;
  helpBytes: number;
  // #346: help から抽出した `--xxx` 一覧。チャットへの「このマシンで使えるフラグ」通知
  // （devinFlagListNotified/devin.flagList）用。probe 失敗時は空配列。
  flags: string[];
  ok: boolean;
  reason?: string;
} | null = null;
let devinCapabilitiesFailedAt: number | null = null;
// #344: probe 失敗（ok:false）の警告はプロセス寿命中 1 回だけ出す（毎ターン繰り返さない）。
let devinProbeFailedWarned = false;
// #345: `--agent-config` が「非対応」と判定されたときの `--help` 全文ダンプは
// H-A（別バイナリ解決）/H-B（config差）切り分けの証拠採取用。プロセス寿命中 1 回だけ出す。
let devinAgentConfigHelpDumped = false;
// #346: `--agent-config` 非対応時、チャットへの「このマシンで使えるフラグ一覧」通知は
// プロセス寿命中 1 回だけ出す（devinAgentConfigHelpDumped と同じ流儀）。
let devinFlagListNotified = false;
// このサイクル: `--model` が指定されているのに devin CLI が非対応の場合、
// 従来は黙って無視していた（#325「静かなフォールバック禁止」違反）。
// 2026-10-02 修正: 当初はプロセス寿命中 1 回だけ出す仕様（devinFlagListNotified と同じ流儀）
// だったが、常駐 Agent では数週間〜数か月に 1 回しか見えず実質無警告だった（組織 AI デフォルトが
// devin に効かない事故で発覚）。セッション単位（Set<sessionId>）に変更し、スレッドを跨げば
// 再度通知されるようにする。
const devinModelUnsupportedWarnedSessions = new Set<string>();
// 2026-10-02 新設: モデル未指定（options.model が undefined、または safeModelArg() で
// 危険な値として破棄された）のまま Devin を起動した場合の通知用（同じく Set<sessionId>）。
// Project.defaultAi と Agent の実インストール状況が食い違う機体で、サーバーが要求ツール用の
// モデル設定を解決してしまい devin へモデル未指定のまま渡る事故があったため新設。
const devinModelNotSpecifiedWarnedSessions = new Set<string>();
// 2026-10-08 新設: 古い Devin CLI は ATIF（--export）が steps/final_metrics を含まない
// 簡易形式しか出力しないことが実機で確認された（agent.model_name のみ取得でき、生成モデル ID も
// トークン使用量も取れない）。この状態が続くとトークン使用量・コスト表示が静かに欠落し続け、
// かつ表示名しか無いため resume 判定/mismatch 判定も不安定になる。devinModelUnsupportedWarnedSessions
// と同じ流儀（セッション単位 Set、常駐 Agent でプロセス寿命 1 回だと実質無警告になった教訓）で、
// 「devin update してください」をセッション単位で 1 回だけ案内する。
const devinAtifDegradedWarnedSessions = new Set<string>();
// Devin モデル選択サイクル・サイクル B（変更4）: ATIF-v1.7 はターン終了時に一括書き出しされるため、
// `maxSteps` コストガード（ライブポーラー経由）は原理的に機能しない（正直な但し書き、プラン参照）。
// devin 起動時（`devinMaxSteps > 0`）に1回だけ console 警告を出す（プロセス寿命中1回、毎ターン繰り返さない）。
let devinMaxStepsWarned = false;

// Devin のスレッド跨ぎ文脈汚染サイクル: `devin list --format json` を非同期で呼ぶための
// promisify ラッパー。旧実装の execSync（同期・最大10秒ブロック）を close ハンドラから排除し、
// spawn 直前のスナップショット取得（`pickDevinSessionId()` の `beforeIds`）にも使う。
const execAsync = promisify(execCb);

/**
 * `devin list --format json` を実行し、`projectPath` に属するセッション一覧を取得する。
 * Devin のスレッド跨ぎ文脈汚染サイクル: 旧実装の execSync 呼び出しを非同期化し、
 * spawn 前後のスナップショット比較（`pickDevinSessionId()`）の両方から使う共通ヘルパー。
 * @param command devin コマンド
 * @param projectPath 絞り込み対象のプロジェクトパス
 * @param timeoutMs タイムアウト（ms）
 * @returns 正規化済みエントリ配列。取得・パースに失敗した場合は null（例外を投げない）
 */
async function fetchDevinSessionEntries(command: string, projectPath: string, timeoutMs: number): Promise<DevinSessionEntry[] | null> {
  try {
    const { stdout } = await execAsync(`${command} list --format json`, {
      cwd: projectPath, encoding: 'utf-8', timeout: timeoutMs, windowsHide: true,
    });
    return parseDevinSessionList(stdout, projectPath);
  } catch (err) {
    console.warn(`[devin] Could not list sessions:`, (err as Error).message);
    return null;
  }
}

/**
 * Devin のスレッド跨ぎ文脈汚染サイクル: キルスイッチ。`1` を指定すると、本サイクルで追加した
 * スナップショット差分・所有権ガード・resume スキップを一切使わず、旧実装（`devin list` の
 * 「cwd 一致・last_activity_at 最新」1 件を無条件採用）に戻す。新方式に未知の不具合が
 * 見つかった場合の緊急ロールバック用（既定は新方式、未設定 = `'1'` 以外なら新方式）。
 */
function isDevinSessionPickLegacy(): boolean {
  return process.env.DEVRELAY_DEVIN_SESSION_PICK_LEGACY === '1';
}

// サイクルP1.3: resolveSystemClaude() の実体は claude-path.ts に移設済み。
// index.ts / claude-auth.ts が引き続き `from './ai-runner.js'` で import できるよう再エクスポートする。
export { resolveSystemClaude };

// サイクル SDK-1: getClaudeExecutableFallback() / logClaudeExecutableStatus() の実体は
// sdk-executable.ts（0.2 系 cli.js / 0.3 系ネイティブバイナリ両対応版）に移設済み。
// claude-login.ts / index.ts が引き続き `from './ai-runner.js'` で import できるよう再エクスポートする。
export { getClaudeExecutableFallback, logClaudeExecutableStatus };

/**
 * Devin CLI が `--export` フラグに対応しているか `--help` の出力で判定する（結果はキャッシュ）。
 * 途中経過表示（ATIF テイル）のベストエフォート機能であり、失敗時は false（機能を使わない）に倒す。
 * @param command devin コマンドのフルパス
 * @returns 対応していれば true
 */
function probeDevinExportSupport(command: string): boolean {
  // #329: 実体は probeDevinCapabilities() に統合済み（--help 呼び出しを1回に集約）。
  // 既存の呼び出し側とログ行を変えないための薄いラッパー。
  if (devinSupportsExport !== null) return devinSupportsExport;
  devinSupportsExport = probeDevinCapabilities(command).export;
  console.log(`[devin] 🔎 --export support: ${devinSupportsExport}`);
  return devinSupportsExport;
}

/**
 * Codex CLI（`codex exec`）が `--json`（構造化出力）と `resume` サブコマンドに対応しているか
 * `codex exec --help` の出力で判定する（結果はキャッシュ）。
 * v0.147.0 で `--full-auto` が削除された等フラグの変化が速いため、決め打ちにせずプローブする。
 * 失敗時は両方 false に倒し、プレーンテキスト実行・resume 無効で安全側に倒す。
 * @param command codex コマンドのフルパス
 * @returns `{ json, resume }` 対応可否
 */
function probeCodexCapabilities(command: string): { json: boolean; resume: boolean } {
  if (codexCapabilitiesCache !== null) return codexCapabilitiesCache;
  try {
    const help = execSync(`${command} exec --help`, { encoding: 'utf-8', timeout: 10000, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
    const json = /--json\b/.test(help);
    const resume = /\bresume\b/.test(help);
    codexCapabilitiesCache = { json, resume };
    console.log(`[codex] 🔎 capabilities: --json=${json}, resume=${resume}`);
  } catch (err) {
    codexCapabilitiesCache = { json: false, resume: false };
    console.warn(`[codex] exec --help probe failed, using minimal flags:`, (err as Error).message);
  }
  return codexCapabilitiesCache;
}

/**
 * Gemini CLI が `-m/--model`・`--approval-mode`（auto_edit/yolo choice 付き）・`--yolo` フラグに
 * 対応しているか `gemini --help` の出力で判定する（結果はキャッシュ）。判定本体は
 * `@devrelay/shared` の `parseGeminiCapabilities()`（純粋関数、テスト済み）に委譲する。
 * 失敗時は全て false に倒す。2026-10-27: 旧版は未検証フラグを渡して全滅する方が悪いため、
 * 「それでも --approval-mode auto_edit を渡す」という従来の楽観フォールバックは廃止した
 * （`buildGeminiApprovalArgs()` 側がフラグ無し起動に倒す）。
 * @param command gemini コマンドのフルパス
 * @returns 対応可否（`GeminiCapabilities`）
 */
function probeGeminiCapabilities(command: string): GeminiCapabilities {
  if (geminiCapabilitiesCache !== null) return geminiCapabilitiesCache;
  try {
    const help = execSync(`${command} --help`, { encoding: 'utf-8', timeout: 10000, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
    geminiCapabilitiesCache = parseGeminiCapabilities(help);
    // 「どの版か」が切り分けの第一手になるよう、version も 1 回だけ取得してログに残す（probe 失敗は無視）。
    // 2026-10-27 サイクル2: モジュール変数にも保持し、gemini.sessionIdUnsupported 等の警告文言に
    // 実バージョンを埋め込めるようにする（gemini-user のようにホームが読めない機体向け）。
    try {
      geminiVersionCache = execSync(`${command} --version`, { encoding: 'utf-8', timeout: 10000, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true }).trim();
    } catch { /* バージョン取得失敗は致命的ではないため無視 */ }
    const c = geminiCapabilitiesCache;
    console.log(`[gemini] 🔎 version=${geminiVersionCache} capabilities: --model=${c.model} --approval-mode=${c.approvalMode}(auto_edit=${c.approvalModeAutoEdit},yolo=${c.approvalModeYolo}) --yolo=${c.yoloFlag} --session-id=${c.sessionId} --resume=${c.resume}`);
  } catch (err) {
    geminiCapabilitiesCache = GEMINI_CAPABILITIES_NONE;
    geminiProbeFailed = true;
    console.warn(`[gemini] --help probe failed, disabling all approval-mode/model flags:`, (err as Error).message);
  }
  return geminiCapabilitiesCache;
}

/**
 * Devin CLI のフラグ対応可否を `devin --help` の出力で一括判定する（結果はキャッシュ、#329）。
 * バージョンによって `--agent-config`/`--permission-mode`/`--prompt-file` の有無が異なり、
 * 非対応フラグを渡すと clap が exit code 2 で即死し fullOutput 空 → 汎用「(No response from AI)」に
 * 落ちて実際のエラーが届かない問題があったため、--model/--export と同じ probe 方式に統一する。
 *
 * #344: 失敗時の扱いを「全て false（悲観）」から「全て true（楽観）」に反転した。
 * 悲観側は「実際は devin が正しく `--agent-config` 等に対応しているのに probe だけが
 * （PATH 不在・更新直後のキャッシュ汚染・`--help` の非 0 終了等で）失敗した」場合に、
 * 誤った非対応警告 + 危険な引数フォールバック（#344 で廃止）を静かに発動させてしまう。
 * 楽観側に倒しても、実際に非対応だった場合は `unexpected argument` を検出する既存の
 * 自動リトライ（最大3回、フラグを1つずつ外す）が安全網として受け止める。
 * 失敗キャッシュのみ `DEVRELAY_DEVIN_PROBE_TTL_MS`（既定60000ms）で期限切れにし、
 * 成功キャッシュは Agent プロセス寿命いっぱい保持する。
 *
 * #345: `--respect-workspace-trust`（workspace trust 拒否対策）を追加。また、`--agent-config` が
 * 実機の `devin --help` には存在するのに false と判定される事例（#345 §40）の切り分け用に
 * `devin --version` と `helpBytes`（help 文字数）も 1 回だけ計測して診断ログ・診断メッセージに使う
 * （version/helpBytes 自体は probe の成否や各フラグ判定に一切影響しない）。
 * @param command devin コマンドのフルパス
 * @returns 各フラグの対応可否 + 診断情報（version/helpBytes/flags）+ `ok`（probe 自体が成功したか）+ 失敗時の `reason`
 */
function probeDevinCapabilities(command: string): {
  model: boolean;
  agentConfig: boolean;
  config: boolean;
  permissionMode: boolean;
  promptFile: boolean;
  export: boolean;
  respectWorkspaceTrust: boolean;
  version: string;
  helpBytes: number;
  flags: string[];
  ok: boolean;
  reason?: string;
} {
  if (devinCapabilitiesCache !== null) {
    const ttlMs = Number(process.env.DEVRELAY_DEVIN_PROBE_TTL_MS) || 60000;
    const cacheExpired = !devinCapabilitiesCache.ok &&
      devinCapabilitiesFailedAt !== null &&
      Date.now() - devinCapabilitiesFailedAt >= ttlMs;
    if (!cacheExpired) return devinCapabilitiesCache;
  }
  try {
    const help = execSync(`${command} --help`, { encoding: 'utf-8', timeout: 10000, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
    const model = /--model\b/.test(help);
    const agentConfig = /--agent-config\b/.test(help);
    // #347: --agent-config は廃止済み（#346）で、後継が --config（グローバル引数、Phase 0 実測で確認済み）。
    const configFlag = /--config\b/.test(help);
    const permissionMode = /--permission-mode\b/.test(help);
    const promptFile = /--prompt-file\b/.test(help);
    const exportFlag = /--export\b/.test(help);
    const respectWorkspaceTrust = /--respect-workspace-trust\b/.test(help);
    let version = 'unknown';
    try {
      // #345: 診断専用の 1 行取得。失敗しても probe 自体（フラグ判定）は失敗させない。
      version = execSync(`${command} --version`, { encoding: 'utf-8', timeout: 10000, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true }).trim().split('\n')[0] || 'unknown';
    } catch {
      // バージョン取得は診断用のため失敗は無視（version は 'unknown' のまま）
    }
    const helpBytes = help.length;
    // #346: フラグ一覧を先に計算してキャッシュに含める（チャットへの「使えるフラグ」通知に使う）
    const detectedFlags = Array.from(new Set(help.match(/--[a-z][a-z-]*/gi) ?? [])).sort();
    devinCapabilitiesCache = { model, agentConfig, config: configFlag, permissionMode, promptFile, export: exportFlag, respectWorkspaceTrust, version, helpBytes, flags: detectedFlags, ok: true };
    devinCapabilitiesFailedAt = null;
    console.log(`[devin] 🔎 capabilities: --model=${model} --agent-config=${agentConfig} --config=${configFlag} --permission-mode=${permissionMode} --prompt-file=${promptFile} --export=${exportFlag} --respect-workspace-trust=${respectWorkspaceTrust} version=${version} helpBytes=${helpBytes}`);
    console.log(`[devin] 🔎 detected flags: ${detectedFlags.join(' ')}`);
    if (!agentConfig && !configFlag && !devinAgentConfigHelpDumped) {
      // #345: --agent-config/--config どちらも「非対応」と判定された場合のみ、H-A/H-B 切り分けのため help 全文を 1 回だけ dump
      devinAgentConfigHelpDumped = true;
      console.log(`[devin] 🔎 --agent-config/--config not detected, full --help dump:\n${help}`);
    }
  } catch (err) {
    devinCapabilitiesCache = { model: true, agentConfig: true, config: true, permissionMode: true, promptFile: true, export: true, respectWorkspaceTrust: true, version: 'unknown', helpBytes: 0, flags: [], ok: false, reason: (err as Error).message };
    devinCapabilitiesFailedAt = Date.now();
    console.warn(`[devin] --help probe failed, assuming all flags supported (optimistic, TTL applies):`, (err as Error).message);
  }
  return devinCapabilitiesCache;
}

/**
 * #309: モデル ID の二重サニタイズ（server 側で既に検証済みだが、MCP 等 server を経由しない
 * 将来の呼び出し経路への保険として Agent 側でも検証する）。
 * 引用符・空白・セミコロン・ドルサイン・バッククォート・改行を含む値は危険とみなし、
 * CLI インジェクション（TOML/シェル）を避けるため無視して undefined を返す。
 * @param model 未検証のモデル ID（未指定なら undefined）
 * @returns 安全なモデル ID、または undefined（未指定 or 危険な値）
 */
function safeModelArg(model: string | undefined): string | undefined {
  if (!model) return undefined;
  if (isUnsafeModelId(model)) {
    console.warn(`⚠️ 危険な文字を含むモデル ID を無視: ${JSON.stringify(model)}`);
    return undefined;
  }
  return model;
}

/**
 * Codex CLI（`--json`）の `item.completed` イベント（`agent_message`/`reasoning` 以外）を
 * 人間可読な短い進捗要約に変換する。フィールド名はベストエフォート（未知フィールドは type のみ表示）。
 * @param item `item.completed` イベントの `item` オブジェクト
 * @returns 「⏳ 」なしの要約文字列（呼び出し側で ⏳ prefix を付与）。認識不能なら null
 */
function summarizeCodexItem(item: any, lang: Language = DEFAULT_CHAT_LANGUAGE): string | null {
  const type = item?.type;
  if (!type) return null;
  switch (type) {
    case 'command_execution':
      return tChat(lang, 'progress.codexCommand', { cmd: item.command || item.cmd || '' }).trim();
    case 'file_change':
      return tChat(lang, 'progress.codexFile', { path: item.path || item.file || '' });
    case 'web_search':
      return tChat(lang, 'progress.codexSearch', { query: item.query || '' });
    case 'mcp_tool_call':
      return tChat(lang, 'progress.usingTool', { tool: item.tool_name || item.tool || tChat(lang, 'progress.mcpTool') });
    default:
      return `[${type}]`;
  }
}

/**
 * Devin モデル選択サイクル・サイクル B（変更4）: `AtifStepSummary`（`devin-atif.ts` の構造化データ）を
 * 表示用文字列へ整形する（旧 `summarizeAtifEntry()` の表示部分のみを残したもの）。
 * パース自体は `devin-atif.ts` の純関数群に委譲済みのため、ここでは文字列組み立てのみ行う。
 * @param s `summarizeAtifEntry()`（devin-atif.ts 側）の戻り値
 * @param lang 表示言語
 * @returns 表示用文字列。`tool`/`title` とも無ければ null
 */
function formatAtifStepSummary(s: AtifStepSummary, lang: Language = DEFAULT_CHAT_LANGUAGE): string | null {
  if (s.tool && s.title) return `${s.tool}: ${s.title}`;
  if (s.tool) return tChat(lang, 'progress.devinStep', { tool: s.tool });
  if (s.title) return s.title;
  return null;
}

/** Devin ATIF ダイジェストの読み取り結果（`ai-runner.ts` 側で使う表示済み文字列 + 生データ） */
interface DevinTurnDigest {
  summaryText: string;
  modelName: string | null;
  modelId: string | null;
  usage: import('./devin-atif.js').AtifUsageTotals | null;
  /** Usage 累計補正サイクル: 各ステップの metrics（`resolveAtifTurnUsage()` に渡す） */
  stepMetrics: (import('./devin-atif.js').AtifUsageTotals | null)[];
  totalSteps: number;
  permissionMode: string | null;
  /** 欠陥1対策: 最後のステップがツール呼び出しで終わっている（＝テキスト応答が無い無言終了）か */
  endedWithoutAnswer: boolean;
  /**
   * #364 Phase1（1-A-3）: `endedWithoutAnswer` が true のときのみ、最後のステップの
   * `observation.results[].content` を300文字だけ抜粋したもの。それ以外は null。
   * `devin-atif.ts` の `extractRejectionEvidence()` は文言パターンを判定しない（構造条件のみ）ため、
   * 実際に「拒否」かどうかは呼び出し側で `isDevinToolRejectionText()` と組み合わせて判定する。
   */
  rejectionEvidence: string | null;
  /**
   * #368 Phase1-3: `chisel/tool_failure: {"reason":"Blocked"}` と対になった拒否コマンド一覧
   * （`devin-atif.ts` の `extractBlockedCommands()` をそのまま透過、空配列は「見つからなかった」の意）。
   */
  blockedCommands: string[];
}

/**
 * #281→変更4/5: ATIF エクスポートファイル全体を読み、実行ステップ要約・モデル名・使用量を読み取る。
 * devin は turn 終了時に ATIF を一括書き出しする（「Exports after each turn」）ため、
 * 実行中の live tail はゼロ件になる。そこで完了時にまとめて読み、最終回答の末尾へ
 * 「🧭 実行ステップ (N件): ...」として添付し、「何をやったか」を可視化する。
 * パース本体（steps 抽出・tool_calls 対応・モデル/使用量マッピング）は `devin-atif.ts` の
 * `buildAtifDigest()` に委譲し、ここでは fs I/O と表示用文字列の組み立てのみ行う。
 * #365: `--export` はセッション全体（resume 分も含む累計）の ATIF を書くため、`offset`（前ターン終了
 * 時点の累計ステップ数）を渡し `sliceStepsFromOffset()` で「今回のターンのステップ」だけに絞り込む。
 * `offset` が壊れている（0以下・ステップ総数以上）場合はフォールバックして全件を今回分として扱う。
 * @param exportPath ATIF ファイルパス
 * @param lang 表示言語
 * @param offset 前ターン終了時点の累計ステップ数（既定0＝全件を今回分として扱う）
 * @returns ステップ要約文字列・モデル名・使用量・実ステップ数。読み取れなければ null
 */
function readDevinTurnDigest(exportPath: string, lang: Language = DEFAULT_CHAT_LANGUAGE, offset: number = 0): DevinTurnDigest | null {
  let content: string;
  try {
    content = fs.readFileSync(exportPath, 'utf-8');
  } catch {
    return null;
  }
  const digest = buildAtifDigest(content);
  if (!digest) {
    // スキーマ不一致の可能性 → 先頭を記録（v2 パーサ修正用）
    console.log(`[devin] ATIF parsed 0 steps; head sample: ${content.slice(0, 500)}`);
    return null;
  }
  const { steps: turnSteps } = sliceStepsFromOffset(digest.steps, offset);
  const formatted: string[] = [];
  for (const s of turnSteps) {
    // #374: AI のテキスト回答（tool === null）は直上の本文で全文表示済みのため、
    // 🧭 実行ステップには含めない（重複表示 + 80文字で切れて見える問題の解消）。
    // devin-atif.ts の endedWithoutAnswer() はこのフィルタより前の digest.steps を見るため
    // プランモード無言終了検知（#362/#364）には影響しない。
    if (s.tool === null) continue;
    const f = formatAtifStepSummary(s, lang);
    if (f) formatted.push(f);
  }
  // #374: 「累計」も「今回」と同じ基準（ツール呼び出しステップのみ）に揃えて表示する。
  // digest.totalSteps 自体（次回オフセットとして session-store.ts に永続化される値）は変更しない。
  const cumulativeToolSteps = digest.steps.filter((s) => s.tool !== null).length;
  let summaryText = '';
  if (formatted.length > 0) {
    const shown = formatted.slice(0, 10);
    const more = formatted.length > shown.length ? `（他${formatted.length - shown.length}件）` : '';
    summaryText = `\n\n🧭 実行ステップ (今回${formatted.length}件 / 累計${cumulativeToolSteps}件): ${shown.join(' → ')}${more}\n`;
  }
  return {
    summaryText,
    modelName: digest.modelName,
    modelId: digest.modelId,
    usage: digest.usage,
    stepMetrics: digest.stepMetrics,
    totalSteps: digest.totalSteps,
    permissionMode: digest.permissionMode,
    endedWithoutAnswer: endedWithoutAnswer(digest.steps),
    rejectionEvidence: extractRejectionEvidence(content),
    blockedCommands: digest.blockedCommands,
  };
}

/**
 * #282: devin の toolbox ログ（CHISEL_LOG_STDERR=1 で stderr に流れる内部ログ）を
 * 日本語の進捗表示に変換する。既知パターンは日本語、未知パターンは原文（英語）のまま返す。
 * devin バイナリのログ文字列は英語ハードコードのためプロンプトでは変えられず、Agent 側で変換する。
 */
function formatDevinToolLog(toolName: string, message: string): string {
  // #283: session_manager はコマンド実行行だけ拾い、それ以外（ロック取得/PTY 準備等）はノイズとして非表示
  if (toolName === 'session_manager') {
    // Rust Debug 表記の shell=... { ... command: "..." ... } から command を抽出
    const c = message.match(/command:\s*"((?:[^"\\]|\\.)*)"/);
    if (c) return `💻 コマンド実行中: ${c[1].replace(/\\\\/g, '\\')}`;
    return ''; // 空文字 = 呼び出し側で表示スキップ
  }
  // #283: glob: "Searching for files matching pattern: <pat> in <dir>"（実機ログで書式確認済み）
  let m = message.match(/^Searching for files matching pattern:\s*(.+?)\s+in\s+(.+)$/i);
  if (m) return `🔍 ${m[2]} で ${m[1]} を検索中...`;
  // write: "Writing to file: <path>"（実機サンプルで書式確認済み）
  m = message.match(/^Writing to file:\s*(.+)$/i);
  if (m) return `📝 ${m[1]} に書き込み中...`;
  // read 系: "Reading file: <path>" 等（実機ログで書式確認済み）
  m = message.match(/^Reading(?: file)?:?\s*(.+)$/i);
  if (m) return `📖 ${m[1]} を読み込み中...`;
  // exec 系: "Executing command: <cmd>" / "Running: <cmd>" 等
  m = message.match(/^(?:Executing(?: command)?|Running):?\s*(.+)$/i);
  if (m) return `💻 コマンド実行中: ${m[1]}`;
  // 未知パターン: 原文のまま（英語）。実ログを見て変換表を拡充する
  return `🔧 [${toolName}] ${message}`;
}

/** レートリミット情報（rate_limit_event から取得） */
interface RateLimitEntry {
  utilization: number;
  resetsAt?: number;
  status: string;
}

export interface AiRunResult {
  extractedSessionId?: string;
  contextUsage?: ContextUsage;
  resumeFailed?: boolean;  // True if --resume failed (exit code 1 + no output)
  /** Claude Code result メッセージから抽出した使用量データ */
  usageData?: AiUsageData;
  /** レートリミット情報（SDK の rate_limit_event から取得） */
  rateLimits?: {
    fiveHour?: RateLimitEntry;
    sevenDay?: RateLimitEntry;
  };
  /**
   * #355: sdk-loop-guard により auto-compact 無限ループ等を検知し、
   * このターンでセッションを強制打ち切り・破棄した場合に true。
   * true の場合、呼び出し元（connection.ts）は claudeResumeSessionId を
   * ファイル・メモリ両方から破棄し、次ターンを新規セッションで開始しなければならない
   * （resume すると肥大したサマリごと復活し即座に再発するため）。
   */
  sessionDiscarded?: boolean;
  /**
   * raw-completion（rawMode）専用: SDK の assistant テキストブロックを連結した本文そのもの
   * （= 関数ローカルの fullOutput）。最終 onOutput は本文を渡さない仕様（出力ありなら空文字、
   * 無しなら '(No response from AI)'）のため、呼び出し元はこのフィールドからしか本文を
   * 取得できない（Phase 1.1 で判明した空レスポンスバグの根治点）。
   *
   * `undefined` は「完了経路（result ハンドラ / 自然終了フォールバック）に到達しなかった」ことを
   * 表す信号として使う（エラー分岐はすべて result ハンドラより手前で早期 return するため設定されない）。
   * rawMode 以外の呼び出しでは常に undefined であり、既存経路の挙動は一切変わらない。
   */
  rawOutput?: string;
  /**
   * raw-completion（rawMode）専用: `canUseTool`（D1 第3層）が deny したツール名の記録。
   * deny クロージャは sendPromptToAiSdk の内側にあり onOutput 経由では返せないため、
   * 配列の参照を先に result へ載せておき、以降の push がどの return 経路からも見えるようにする。
   */
  rawDeniedTools?: string[];
  /** タスク（定期実行）専用: SDK が成功で返した最終返答。成功しなかった実行では undefined */
  taskFinalText?: string;
  /** タスク専用: 最初に拒否した許可外ツール名 */
  taskForbiddenTool?: string;
  /** タスク専用: 許可して使ったツール名 */
  taskToolsUsed?: string[];
}

// #355: activeSdkAborts — 実行中の Claude SDK クエリを外部から中断するための
// AbortController レジストリ（sessionId 単位）。cancelAiSession() の `c`/`k` コマンド経路と
// sdk-loop-guard によるタイムアウト強制打ち切りの両方から使用する。
const activeSdkAborts = new Map<string, AbortController>();

// 2026-09-30: cancelAiSession() がこの Map 経由で abort() したセッションを記録する。
// 実測（社内ユーザーのキャンセルテスト）で判明した問題への対処: ユーザーが `k` でキャンセルした際、
// AbortError は catch ブロックの汎用エラー分岐に落ち、fullOutput が既にある場合は完了シグナル
// （isComplete=true）が一切送られず、サーバーの進捗トラッカーが最大150分（ハードタイムアウト）
// 残り続けていた。さらに fullOutput が空の場合は完了シグナル自体は送られるものの
// 「Error: Claude Code process aborted by user」という、ユーザーの意図的な操作なのに
// 失敗に見えるメッセージが DB の Message に永続化されていた。
// このレジストリは loopGuardAborted / bgIdleTimedOut と同じ役割（catch ブロックの先頭で
// 判定し、resume 失敗検出への誤ヒットより前に正しく完了扱いにする）をユーザーキャンセルにも
// 適用するための単一情報源。cancelAiSession() で add、catch ブロックで判定後 delete する。
const userCancelRequested = new Set<string>();

// Active AI sessions: sessionId -> AiSession
const activeSessions = new Map<string, AiSession>();

/**
 * サイクル3.1 (C1): 実行中 AI ターンの開始時刻（sessionId -> 開始時刻ms）。
 * `activeSessions` とは意味が異なる点に注意: `activeSessions` は「登録済み会話セッション」の台帳で
 * `session:start`〜`session:end` の間ずっと残る（会話全体のスコープ）。こちらは
 * `sendPromptToAi()` が呼ばれてから実際に resolve するまでの「1 ターンの実行中」だけを表す
 * （`server:agent:update` の保留判定に使う。会話セッション全体ではなく、今まさに AI が動いているかを見る）。
 */
const inFlightAiTurnStartedAt = new Map<string, number>();

/** `server:agent:update` の保留判定 TTL（ハングしたターンで永久に更新できなくなるのを防ぐ保険） */
const IN_FLIGHT_TURN_TTL_MS = 6 * 60 * 60 * 1000;

/**
 * サイクル3.1: 現在実行中の AI ターン数（TTL 超過分は数えない）。
 * `server:agent:update` の受信時・`agent:version:info` の応答に使う。
 */
export function getActiveAiTurnCount(nowMs: number = Date.now()): number {
  let count = 0;
  for (const startedAt of inFlightAiTurnStartedAt.values()) {
    if (!isTurnStale(startedAt, nowMs, IN_FLIGHT_TURN_TTL_MS)) count++;
  }
  return count;
}

/**
 * AI出力コールバック。isComplete=true の場合、usageData に使用量データが含まれる。
 * core#336: isComplete=true 時、抽出済みの AI セッション ID があれば extractedSessionId に含まれる
 * （Claude SDK 経路のみ実値が入る。Devin/Codex/Claude terminal mode は常に undefined）。
 * connection.ts はこれをそのまま `agent:ai:output` の `aiSessionId` としてサーバーへエコーバックする。
 *
 * #377: 第5引数 stopReason は 'success' | 'max_turns' | 'error' | 'aborted'。Claude SDK 経路のみ実値が入り、
 * 他ツール（Devin/Codex/terminal mode）は常に undefined（サーバー側で 'success' に正規化される）。
 * optional のため既存の呼び出し箇所（第5引数を渡さない箇所）は無改修でコンパイルが通る。
 *
 * 2026-12-02 根治: 第6引数 contextUsage は isComplete=true の成功完了時にのみ渡す
 * （Claude SDK 経路の `sendPromptToAiSdk` 内、result メッセージ処理と同一同期区間で確定済みの
 * `result.contextUsage` をそのまま渡す）。connection.ts はこれを**同じ完了メッセージの本文**に
 * 連結するために使う（#291-B のコンテキスト警告を、完了後の別メッセージとして追送しない設計に
 * するための配線。追送すると、サーバー側の進捗トラッカー破棄後に届く「ゴースト出力」になり、
 * 進捗トラッカーが誤って再武装されてしまう既存バグがあった）。optional のため他ツール・他経路は
 * 無改修でコンパイルが通る。
 */
type OutputCallback = (output: string, isComplete: boolean, usageData?: AiUsageData, extractedSessionId?: string, stopReason?: string, contextUsage?: ContextUsage) => void;

export async function startAiSession(
  sessionId: string,
  projectPath: string,
  aiTool: AiTool,
  config: AgentConfig,
  onOutput: OutputCallback
): Promise<void> {
  // 新しい会話（Claude Code インスタンス）開始時に「以降すべて許可」モードをリセット
  // 前の会話で approveAllMode が有効でも、新会話では改めて承認を要求する。
  // サイクルG（G-8）: 一時セッションではこの機体グローバル状態に触らない
  // （一時セッションの開始が対話セッションの「以降すべて許可」を消す既存バグの根治）。
  if (!isEphemeralSession(sessionId)) {
    resetApproveAllMode();
  }

  // Check if session already exists (race condition between session:start and ai:prompt)
  if (activeSessions.has(sessionId)) {
    console.log(`⚠️ Session already exists, skipping duplicate start: ${sessionId}`);
    return;
  }

  // Get AI tool command
  const command = getAiCommand(aiTool, config);
  if (!command) {
    throw new Error(`AI tool not configured: ${aiTool}`);
  }

  console.log(`🚀 Session ready for ${aiTool} in ${projectPath}`);

  // Don't spawn process here - we'll use -p mode for each prompt
  // Just register the session
  const session: AiSession = {
    sessionId,
    process: null as any, // No persistent process
    projectPath,
    aiTool,
  };

  activeSessions.set(sessionId, session);
}

/**
 * プランモード中に許可する読み取り専用 Bash コマンドのデフォルトリスト
 * Server DB（UserSettings）から配信された値がある場合はそちらを優先する
 * @deprecated connection.ts の serverAllowedTools を使用。これは後方互換用の re-export
 */
export const PLAN_MODE_ALLOWED_TOOLS = DEFAULT_ALLOWED_TOOLS_LINUX;

/** ツール承認リクエストのペイロード（Agent → Server 経由でユーザーに送信） */
export interface ToolApprovalRequest {
  requestId: string;
  toolName: string;
  toolInput: Record<string, unknown>;
  title?: string;
  description?: string;
  decisionReason?: string;
  /** AskUserQuestion の場合 true */
  isQuestion?: boolean;
}

/** ツール承認レスポンス（ユーザー → Server 経由で Agent に返却） */
export interface ToolApprovalResponse {
  behavior: 'allow' | 'deny';
  message?: string;
  /** true の場合、以降の全ツール実行を自動許可する */
  approveAll?: boolean;
  /** セッション内で常時許可するツールルール（例: "Edit", "Bash(git *)"） */
  alwaysAllowRule?: string;
  /** AskUserQuestion の回答（question → selected label のマップ） */
  answers?: Record<string, string>;
}

/**
 * 「以降すべて許可」フラグ（セッション単位）
 * ユーザーが「以降すべて許可」を選んだ場合に true になり、以降の canUseTool は即座に allow を返す
 */
let approveAllMode = false;

/**
 * セッション内で「📌 常に許可」されたツールルールの Set（セッション単位）
 * 例: Set { "Edit", "Bash(git *)" }
 * exec 開始時にリセットされる
 */
const sessionApprovedTools = new Set<string>();

/**
 * セッション内の常時許可ルールにマッチするかチェックする
 * （matchesToolRule は #332 で ./plan-permission.js に抽出済み。ロジック重複を作らないため import して使う）
 *
 * サイクルG（G-8）: 一時セッション（ask-member/teamexec-member 等）は機体プロセス全体の
 * 「📌 常に許可」状態を読んではならない（他人・他プロジェクトの一時的な質問 1 通が
 * 対話セッションの許可ルールを継承して自動承認されてしまう既存バグの根治）。
 * @returns マッチした場合 true
 */
function isToolSessionApproved(sessionId: string, toolName: string, input: Record<string, unknown>): boolean {
  if (isEphemeralSession(sessionId)) return false;
  if (sessionApprovedTools.size === 0) return false;
  // Bash は全コマンドがルールに一致する場合だけ自動承認する（それ以外は人に確認）
  if (toolName === 'Bash' && typeof input.command === 'string') {
    return isBashAutoApprovedByRules([...sessionApprovedTools], input.command);
  }
  for (const rule of sessionApprovedTools) {
    if (matchesToolRule(rule, toolName, input)) return true;
  }
  return false;
}

/**
 * 「以降すべて許可」モードかどうかを確認する（canUseTool コールバック内で使用）。
 * サイクルG（G-8）: 一時セッションには常に false を返す（上記 `isToolSessionApproved` と同じ理由）。
 */
export function isApproveAllMode(sessionId: string): boolean {
  if (isEphemeralSession(sessionId)) return false;
  return approveAllMode;
}

/** 「以降すべて許可」モード + セッション許可ツールをリセットする（新セッション開始時に呼び出す） */
export function resetApproveAllMode(): void {
  approveAllMode = false;
  sessionApprovedTools.clear();
}

/**
 * 保留中のツール承認リクエストを管理する Map
 * requestId → { resolve, reject, input, sessionId }
 *
 * サイクルG（G-8）: `sessionId` を追加（ToolApprovalResponsePayload 自体には乗らないため、
 * 要求時にここへ記録しておき、応答が来たときに「以降すべて許可」を立ててよいセッションか
 * 判定する）。
 */
const pendingToolApprovals = new Map<string, {
  resolve: (value: PermissionResult) => void;
  reject: (reason: Error) => void;
  input: Record<string, unknown>;
  sessionId: string;
}>();

/**
 * 端末モードの承認応答 resolver。
 * SDK の pendingToolApprovals と並列で存在し、端末モードは PTY に書き戻すための
 * シンプルな関数（optionIndex → PTY に "N\r" 書き込み）を登録する。
 * options を保存して QuestionCard からの応答（ラベルテキスト）→ index 逆引きに使う。
 */
const terminalApprovalResolvers = new Map<string, { respond: (optionIndex: number) => void; options: string[] }>();

/**
 * AI 画面解析の pending resolver Map。
 * terminal-runner が requestId を登録し、connection.ts 経由で Server からの
 * レスポンスが到着したら resolve する。
 */
const pendingScreenAnalyses = new Map<string, (analysis: import('@devrelay/shared').ScreenAnalysis) => void>();

/**
 * AI 画面解析の resolver を登録する（connection.ts から呼ばれる）
 */
export function registerScreenAnalysisResolver(requestId: string, resolve: (analysis: import('@devrelay/shared').ScreenAnalysis) => void) {
  pendingScreenAnalyses.set(requestId, resolve);
}

/**
 * AI 画面解析の resolver を削除する（タイムアウト時に呼ばれる）
 */
export function unregisterScreenAnalysisResolver(requestId: string) {
  pendingScreenAnalyses.delete(requestId);
}

/**
 * 応答要約の pending resolver Map。
 * terminal-runner が requestId を登録し、Server からのレスポンスが到着したら resolve する。
 */
const pendingResponseSummaries = new Map<string, (summary: string) => void>();

/** 応答要約の resolver を登録する */
export function registerResponseSummaryResolver(requestId: string, resolve: (summary: string) => void) {
  pendingResponseSummaries.set(requestId, resolve);
}

/** 応答要約の resolver を削除する（タイムアウト時） */
export function unregisterResponseSummaryResolver(requestId: string) {
  pendingResponseSummaries.delete(requestId);
}

/** Server からの応答要約レスポンスを解決する */
export function resolveResponseSummary(requestId: string, summary: string) {
  const resolver = pendingResponseSummaries.get(requestId);
  if (resolver) {
    pendingResponseSummaries.delete(requestId);
    resolver(summary);
  }
}

/**
 * Server からの画面解析レスポンスを受け取り、pending resolver を解決する
 * connection.ts から呼び出される
 */
export function resolveScreenAnalysis(requestId: string, analysis: import('@devrelay/shared').ScreenAnalysis) {
  const resolver = pendingScreenAnalyses.get(requestId);
  if (resolver) {
    pendingScreenAnalyses.delete(requestId);
    resolver(analysis);
  } else {
    console.warn(`⚠️ [screen-analyze] no pending resolver for requestId: ${requestId.slice(0, 8)}`);
  }
}

/**
 * Server からのツール承認レスポンスを受け取り、保留中の Promise を解決する
 * connection.ts から呼び出される
 */
export function resolveToolApproval(requestId: string, response: ToolApprovalResponse): boolean {
  // 端末モードの resolver があれば優先（PTY に番号を書き戻す）
  const entry = terminalApprovalResolvers.get(requestId);
  if (entry) {
    terminalApprovalResolvers.delete(requestId);
    let optionIndex = 0;
    if (response.answers) {
      // QuestionCard からの回答: 選択されたラベルから options index を逆引き
      const selectedLabel = Object.values(response.answers)[0];
      if (selectedLabel) {
        const idx = entry.options.indexOf(selectedLabel);
        optionIndex = idx >= 0 ? idx : 0;
      }
      console.log(`📥 [terminal-mode] resolving question ${requestId.slice(0, 8)} → "${selectedLabel}" (option ${optionIndex + 1})`);
    } else {
      // 従来の Allow/Deny マッピング（フォールバック）
      optionIndex = response.behavior === 'allow' ? 0 : 1;
      console.log(`📥 [terminal-mode] resolving approval ${requestId.slice(0, 8)} → ${response.behavior} (option ${optionIndex + 1})`);
    }
    entry.respond(optionIndex);
    return true;
  }

  const pending = pendingToolApprovals.get(requestId);
  if (!pending) {
    console.log(`⚠️ Unknown tool approval requestId: ${requestId}`);
    return false;
  }
  pendingToolApprovals.delete(requestId);

  // 「以降すべて許可」フラグを設定
  // サイクルG（G-8）: 一時セッション（ask-member/teamexec-member 等）からの応答では
  // 機体プロセス全体の「以降すべて許可」を立てない（他人・他プロジェクトの質問 1 通が
  // 対話セッションへグローバルに影響する既存バグの根治）。
  if (response.approveAll && !isEphemeralSession(pending.sessionId)) {
    approveAllMode = true;
    console.log(`🔓 Approve-all mode activated (all subsequent tools will be auto-approved)`);
  }

  // 「📌 常に許可」ルールをセッション許可ツールに追加（同上の理由で一時セッションでは追加しない）
  if (response.alwaysAllowRule && !isEphemeralSession(pending.sessionId)) {
    sessionApprovedTools.add(response.alwaysAllowRule);
    console.log(`📌 Session-approved tool rule added: "${response.alwaysAllowRule}" (total: ${sessionApprovedTools.size})`);
  }

  // AskUserQuestion の回答: deny-with-answer パターンで Claude に回答を返す
  if (response.answers && Object.keys(response.answers).length > 0) {
    const answerLines = Object.entries(response.answers)
      .map(([q, a]) => `Q: ${q}\nA: ${a}`)
      .join('\n\n');
    console.log(`❓ User answered question(s): ${Object.values(response.answers).join(', ')}`);
    pending.resolve({
      behavior: 'deny',
      message: `User answered the questions:\n\n${answerLines}`,
    });
    return true;
  }

  if (response.behavior === 'allow') {
    pending.resolve({ behavior: 'allow', updatedInput: pending.input });
  } else {
    pending.resolve({ behavior: 'deny', message: response.message || 'ユーザーが拒否しました' });
  }
  return true;
}

/**
 * OAuth トークン期限切れ（`OAuth access token has expired`）または再ログイン要求
 * （`Please run /login`）のメッセージかどうかを判定する（Claude ログイン切れ検知、Phase1）。
 * `formatAiErrorMessage`（catch ブロックの例外パス）と assistant テキストブロックの
 * 両方から参照する単一情報源（#338: `claude auth status --json` はローカルの資格情報の
 * 有無しか見ておらずこのケースを検知できないため、実行時のメッセージ検知が唯一確実な経路）。
 */
function isClaudeAuthExpiredMessage(message: string): boolean {
  return /OAuth access token has expired|Please run \/login/i.test(message);
}

/**
 * AI 実行時エラーメッセージを整形する（Claude ログイン切れ検知の実行時併用、リモート再ログイン中継 Phase1）。
 * SDK/CLI が投げる生のエラーに `OAuth access token has expired` / `Please run /login` が含まれる場合、
 * ユーザーには生エラーではなく「login で復旧できます」という実行可能なヒントを返す。
 * それ以外のエラーは従来どおり `Error: {message}` のまま返す（挙動を変えない）。
 */
function formatAiErrorMessage(message: string, lang: Language = DEFAULT_CHAT_LANGUAGE): string {
  if (isClaudeAuthExpiredMessage(message)) {
    return tChat(lang, 'claudeAuth.runtimeExpiredHint');
  }
  return `Error: ${message}`;
}

export interface SendPromptOptions {
  /** Claude session ID to resume (from previous execution) */
  resumeSessionId?: string;
  /**
   * 2026-10-27 サイクル2（plan→exec resume）: `resumeSessionId` の出所（`decideResume()` の判定結果）。
   * gemini 分岐は `resumeSource === 'explicit'`（= サーバーが approve_implementation 等で明示指定した ID）
   * のときのみ `--resume` に使う。`'stored'`（チャットの前ターン保存 ID）まで使うと、同一チャットで
   * claude → gemini とツールを切り替えた場合に別ツールの ID を渡してしまい exit 42 になるため。
   * claude/codex/devin には影響しない（既存の `resumeSessionId` 読み取りのまま）。
   */
  resumeSource?: ResumeSource;
  /** Use plan mode (--permission-mode plan) instead of skip-permissions */
  usePlanMode?: boolean;
  /** プランモード中に許可する読み取り専用ツール（--allowedTools） */
  allowedTools?: string[];
  /** 全ツール自動許可モード（true = --dangerously-skip-permissions 相当） */
  skipPermissions?: boolean;
  /** AskUserQuestion 無効化（true = SDK disallowedTools で除去） */
  disableAsk?: boolean;
  /**
   * 端末インタフェースモード（PTY 経由で claude --continue を起動）
   * true かつ aiTool === 'claude' の場合、Agent SDK ではなく PTY ランナーを使う
   */
  terminalMode?: boolean;
  /**
   * ツール承認リクエストのコールバック（Agent SDK 経由の exec モードで使用）
   * 設定されている場合、canUseTool で WebSocket 経由のユーザー承認を行う
   * 未設定の場合は全ツール自動許可（後方互換）
   */
  onToolApprovalRequest?: (request: ToolApprovalRequest) => void;
  /** 「以降すべて許可」モードで自動承認した際の通知コールバック */
  onAutoApproved?: (info: { toolName: string; toolInput: Record<string, unknown> }) => void;
  /**
   * AI 画面解析リクエスト送信コールバック（Terminal Mode 用）。
   * ヒューリスティックで画面状態を判定できなかった場合に Server 経由で Claude Haiku を呼ぶ。
   * connection.ts で sendMessage を使って配線される。未設定の場合は AI フォールバックなし。
   */
  onScreenAnalyzeRequest?: (screenText: string, context: string, sessionId: string) => Promise<import('@devrelay/shared').ScreenAnalysis | null>;
  /**
   * 応答要約リクエスト送信コールバック（Terminal Mode 用）。
   * 完了時に JSONL テキストを Server 経由で Haiku に要約させる。
   */
  onResponseSummarizeRequest?: (assistantText: string, sessionId: string) => Promise<string>;
  /** MCP 経由の新規 submit: 前回セッションの resume をスキップ */
  forceNewSession?: boolean;
  /**
   * AI モデル指定（#309: claude/codex/gemini/devin 共通）。
   * claude: 'sonnet', 'opus', 'haiku' 等（Claude SDK にそのまま渡す）
   * codex: `-c model="..."` で渡す（例: 'gpt-5.5'）
   * gemini: `-m` で渡す（例: 'gemini-3.1-pro-preview'。pro 系は -preview サフィックス必須、2026-10-27 実測）
   * devin: `--model` で渡す（fuzzy 名可、例: 'opus'）
   * 省略時は各 CLI のデフォルト
   */
  model?: string;
  /**
   * #329: 「unexpected argument」で拒否された Devin CLI フラグ名のリスト。
   * close ハンドラの自動リトライでのみ設定され、無限ループを防ぐガード（上限2個）も兼ねる。
   */
  devinDroppedFlags?: string[];
  /**
   * 2026-10-27 Phase 2: 「Unknown arguments」で拒否された Gemini CLI フラグ名のリスト
   * （`--approval-mode` / `--yolo`。2026-10-27 サイクル2で `--session-id` / `--resume` も同じリストに
   * 追加するようになった）。#329 の devinDroppedFlags と同じ仕組みで、probe の誤判定時にも
   * 自動リトライで復旧できるようにする（上限2個、承認モード系・セッション系合わせて共通の枠）。
   */
  geminiDroppedFlags?: string[];
  /**
   * w コマンド（ドキュメント更新 + git commit/push）実行フラグ（#312）。
   * Codex の workspace-write サンドボックスは .git を read-only にするため commit が
   * `Unable to create '.git/index.lock': Read-only file system` で失敗する。
   * true の場合、Codex の sandbox_mode を danger-full-access に切り替える。
   */
  isWCommand?: boolean;
  /**
   * #316: チャット表示言語。'en' の場合、AI への指示文の末尾に「英語で応答して」という
   * 追加指示を付与し、AI 自身の返答言語をユーザーの選択言語に追従させる。
   * 未指定・'ja' の場合は従来どおり何も付与しない（既存挙動を変えないため）。
   */
  language?: import('@devrelay/shared').Language;
  /**
   * #332: plan モードの strictReadonly ポリシー（MCP submit_instruction 経由）。
   * true の場合、plan モードの canUseTool で allowlist（allowedTools の Bash パターン + PLAN_READONLY_TOOLS）
   * 外のツールを skipPermissions の値に関係なく聞かずに deny する。exec モードには一切影響しない。
   */
  strictReadonly?: boolean;
  /**
   * #332: strictReadonly により plan モードでツールが deny された際の通知コールバック。
   * ToolApproval への監査記録・WebUI/Discord/Telegram への通知に使う。
   */
  onPolicyDenied?: (info: { toolName: string; toolInput: Record<string, unknown>; reason: string }) => void;
  /**
   * サイクルS2a（2026-11-12）: クロスユーザー ask の読める範囲・使えるツールを限定する新ゲートを
   * 適用するか。`statePolicy.crossAskScope`（`session-scope.ts`）から直接渡される値で、
   * `strictReadonly`/`usePlanMode` という別系統の値には依存しない（新発見④: 両者が食い違う
   * フェイルオープン経路を `connection.ts` 側で別途検出・拒否する。本フィールド自体は
   * `usePlanMode` の分岐内でのみ参照するため、exec モードには一切影響しない）。
   */
  crossAskScope?: boolean;
  /**
   * 共用調査モードサイクル（2026-12-05）: クロスユーザー ask（`crossAskScope:true`）で Bash を
   * 許可する場合の、所有者が明示列挙したコマンドルール（`Bash(cmd *)` 形式の文字列配列）。
   * 空配列/未指定（既定）のときは従来どおり Bash を一切許可しない。
   */
  crossAskBashAllow?: readonly string[];
  /**
   * #348: projectPath 上の永続状態（claude-session-id / context-usage）を書き込むかどうか。
   * 既定 true（従来どおり）。一時セッション（ask-member/teamexec-member/askDesc）は
   * connection.ts 側で false を渡し、他セッションの resume 先やコンテキスト表示を汚染しないようにする。
   * サイクルG（G-5）: Codex/Devin のセッション ID・モデル・ATIF オフセット・パーミッションモードの
   * 保存・削除も本フィールドでガードする（従来は未ガードで、一時セッションが所有者の
   * Codex/Devin 状態を上書き・削除していた既存バグ）。
   */
  persistProjectState?: boolean;
  /**
   * サイクルG（G-5b）: Codex/Devin のセッション ID 等の**読み出し**を許可するか。
   * 既定 true（従来どおり。未指定時は `options.projectStateRead !== false` で判定するため
   * 既存の呼び出し元は変更不要）。isolated（クロスユーザー ask）のときだけ false になり、
   * 所有者の Codex/Devin 会話を resume して覗けないようにする。
   */
  projectStateRead?: boolean;
  /**
   * core#336: MCP submission 単位のスコープ識別子。指定時は session-store / conversation-store の
   * 読み書きが `.devrelay/sessions/<agentScopeId>/` 配下に切り替わる（対話経路は未指定 = 従来どおり）。
   */
  agentScopeId?: string;
  /**
   * core#336: plan/exec 送信ごとにサーバーが採番する correlation ID。
   * Agent は解釈せず、完了報告（`agent:ai:output` の `isComplete=true`）でそのままエコーバックする。
   * サーバー側で `Session.planTurnId` と突き合わせて `planAiSessionId` を保存するために使う。
   */
  turnId?: string;
  /**
   * raw-completion（ゲーム席用の素の completion API）専用モード。true の場合、
   * `raw-completion-mode.ts` の `buildRawSdkOverrides()`（D1 の3層防御: tools:[] / disallowedTools /
   * canUseTool 無条件 deny + permissionMode:'default' + mcpServers:{}）を適用し、`systemPrompt` で
   * system prompt を完全置換する。`sendPromptToAi` 側の言語指示付与・`reconcileForRunner()` も
   * スキップする（専用 WS チャネル `server:raw:prompt` からのみ true が渡る想定。既存の
   * plan/exec 経路には一切影響しない）。
   */
  rawMode?: boolean;
  /**
   * タスク（定期実行）: 指定時は承認なしの実行になる。`allowedTools` だけを自動で許可し、
   * それ以外は拒否して打ち切る（`task-run-rules.ts`）。plan/exec の分岐は使わない。
   * `signal` が abort されると実行を中断する（制限時間）。
   */
  taskGate?: { allowedTools: string[]; signal: AbortSignal };
  /** rawMode: true の場合に使う system prompt（完全置換。未指定時は空文字列扱い） */
  systemPrompt?: string;
  /**
   * サイクル SB-1a-2: スレッド引継ぎ（`n make`）の引継ぎ書生成ターンか。
   * `connection.ts` の `payload.handoverTurn` から渡される（本番呼び出し・retryOptions の
   * 両方に同じ 1 行を追加しただけで、既存の `crossAskScope`/`terminalMode` の取りこぼし
   * （`connection.ts:2267-2300` 付近、別サイクルで対応予定）には手を入れない）。
   * Sandbox 実行の対象判定（`decideSandboxTurnEligibility()`）だけが参照する。
   */
  handoverTurn?: boolean;
  /**
   * 09-25: rawMode 専用の任意の思考量（`RawPromptPayload.effort` がそのまま渡る）。
   * 未指定なら SDK `Options.effort` は一切設定しない（既定値・既存呼び出し元の挙動を変えない）。
   */
  rawEffort?: RawEffort;
}

/**
 * サイクルS1（2026-11-12）: `settingSources: ['user','project']` で SDK が読む設定ファイルに
 * `permissions` キーがあれば 1 行警告を出す（読むだけ・挙動は変えない）。
 * `permissions.allow` は DevRelay の `allowedTools` と同じ `alwaysAllowRules` 経路で CLI 内蔵の
 * bare-allow ルールとして解釈され、PreToolUse フック／canUseTool より前に allow を確定させ得る
 * （CLAUDE_SDK_CAN_USE_TOOL_SHADOWED 警告と同種の shadow）。現時点でこの機体には該当ファイルが
 * 存在しないが、将来誰かが `.claude/settings.json` を置くだけで黙って穴が開くため、
 * 気づけるようにするための可視化のみ（fail-open。読めない・JSON でない場合は無視する）。
 */
function warnIfSettingsFileHasPermissions(label: string, filePath: string): void {
  try {
    if (!fs.existsSync(filePath)) return;
    const raw = fs.readFileSync(filePath, 'utf-8');
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && 'permissions' in parsed) {
      console.warn(`⚠️ [SDK] ${label} (${filePath}) に permissions キーがあります。allow ルールが PreToolUse フック／canUseTool より前に CLI 側で解決され得ます（サイクルS1、doc/sdk-0.3-migration-findings.md 参照）。`);
    }
  } catch {
    // 読めない・JSON でない場合は無視（挙動を変えない警告のみの機能のため fail-open）
  }
}

/**
 * Agent SDK を使用して Claude Code にプロンプトを送信する
 * spawn('claude', ['-p', ...]) の代わりに SDK の query() を使用
 *
 * @param sessionId DevRelay セッション ID
 * @param prompt 送信するプロンプト
 * @param projectPath プロジェクトディレクトリ
 * @param claudeSessionId Claude Code セッション ID（resume 用）
 * @param config Agent 設定
 * @param onOutput 出力コールバック
 * @param options 送信オプション
 * @returns AI 実行結果
 */
async function sendPromptToAiSdk(
  sessionId: string,
  prompt: string,
  projectPath: string,
  claudeSessionId: string,
  config: AgentConfig,
  onOutput: OutputCallback,
  options: SendPromptOptions = {},
  /** サイクル SB-1a-2: 呼び出し元（`sendPromptToAiImpl()`）の単一判定点が通過・起動準備済みの
   *  場合のみ渡される。設定時は `sdkOptions.spawnClaudeCodeProcess` に差し替える（SDK 公式オプション）。
   *  承認ゲート（`canUseTool`/`hooks.PreToolUse`/`disallowedTools`/`permissionMode`/abort）は
   *  このファイル内のコードが引き続き担う（1 行も Sandbox Host 側へ移動しない）。 */
  sandboxLaunch?: SandboxLaunch
): Promise<AiRunResult> {
  const result: AiRunResult = {};
  let fullOutput = '';
  // 完了シグナルを二重送信しないためのフラグ（result ハンドラで送信済みならループ後の送信をスキップ）
  let completionSent = false;
  // Phase 1.4 → 使用モデル誤判定根治サイクル（2026-12-03）で plan/exec にも展開。
  // テキストを生成した最後の assistant メッセージの model を記録する
  // （`resolveRawUsedModel()` の最優先入力。サブエージェント（Task）のテキストで本体モデル名を
  // 上書きしないよう、記録時に `parent_tool_use_id` が null のメッセージのみを対象にする）。
  let lastTextAssistantModel: string | undefined;
  // sdk-prompt-stream: exec モードの canUseTool コールバックにこのターンで一度でも到達したかの観測フラグ
  // （診断用ログにのみ使用。Write/Edit 等が呼ばれたのに一度もログが出ない場合、
  // CLI↔SDK の承認用コントロールチャネルが死んでいる兆候として切り分けに使える）。
  let canUseToolEnteredOnce = false;
  // サイクルS1: plan モードの PreToolUse フック到達状況の観測カウンタ（診断用ログにのみ使用）。
  // 2026-11-12 実測: SDK 0.3 系は permissionMode:'plan' を CLI 内部で auto モードに変換し、
  // auto-mode classifier が canUseTool より前に Bash を allow/deny してしまう
  // （useAutoModeDuringPlan ゲート。サイクルS1 Step 0 で確認）。PreToolUse フックは
  // classifier より前に解決するため、Bash がフックに来ているかをここで観測する。
  let planHookReachedCount = 0;
  let planHookDeniedCount = 0;
  // フック到達 0 件のまま Bash が実行された（= ゲートが無言で素通りしている）ことを検知するための
  // カウンタ。plan モードでのみ加算する（exec では意味を持たない）。
  let planBashToolUseCount = 0;

  /** config.proxy がある場合、AI プロセスにもプロキシ環境変数を注入 */
  const proxyEnv: Record<string, string> = {};
  if (config.proxy?.url) {
    const proxyUrl = config.proxy.url;
    proxyEnv.HTTP_PROXY = proxyUrl;
    proxyEnv.HTTPS_PROXY = proxyUrl;
    proxyEnv.http_proxy = proxyUrl;
    proxyEnv.https_proxy = proxyUrl;
    // noProxy があれば AI CLI 側にも引き渡す（社内 Server は直結、外部 API はプロキシ経由）
    if (config.proxy.noProxy?.length) {
      proxyEnv.NO_PROXY = toNoProxyEnvValue(config.proxy.noProxy);
      proxyEnv.no_proxy = proxyEnv.NO_PROXY;
    }
  }

  // #377: maxTurns は env DEVRELAY_SDK_MAX_TURNS で上書き可能（既定 400、plan/exec 共通）
  const sdkMaxTurns = resolveSdkMaxTurns(process.env);

  // サイクルS2a: クロス ask スコープのプロジェクトルート realpath。plan 分岐内で設定し、
  // PreToolUse フック・canUseTool・下記 for-await の init アサートの3箇所から参照するため、
  // 関数スコープ（`else if` ブロックの外）で宣言する（ブロックスコープだと for-await から
  // 参照できない）。
  let crossAskProjectRootReal: string | undefined;
  // サイクルS2a: system/init の実行時アサートを1ターンに1回だけ行うためのガード。
  let crossAskInitAssertionChecked = false;

  // 共用調査モードサイクル（2026-12-05）: crossAskBashAllow が非空のときだけ Bash を許可する。
  const crossAskBashAllowed = (options.crossAskBashAllow?.length ?? 0) > 0;
  /**
   * クロス ask スコープで Bash コマンド文字列そのものの可否を判定する。
   * `plan-permission.ts` の `decideBashCommand()`（所有者が明示列挙したルールのみを対象に、
   * `readonlyBashCommands:[]` で `cat`/`ls` 等への暗黙フォールバックを使わせない）に加え、
   * `decideBashCommand()` がルールの自由記述部分（` *` の後ろ）までは検査しない点を補うため、
   * 全トークンに対する越境チェック（`isDeniedProjectRelativePath()` + 絶対パス/`..`/`~`/
   * 変数展開の拒否）を重ねる（所有者以外が実行する以上、二重の防御とする）。
   */
  const isCrossAskBashCommandAllowed = (command: string): boolean => {
    const decision = decideBashCommand({
      command,
      allowedTools: options.crossAskBashAllow ? [...options.crossAskBashAllow] : [],
      readonlyBashCommands: [],
      writeBashCommands: PLAN_WRITE_BASH_COMMANDS,
      allowBacklogSkill: false,
    });
    if (decision.behavior !== 'allow') return false;
    if (!isShellCommandWithinProject(command, isDeniedProjectRelativePath)) return false;
    for (const segment of splitShellSegments(command)) {
      for (const token of tokenizeSegment(segment)) {
        if (isDeniedProjectRelativePath(token)) return false;
        if (
          token.startsWith('/') ||
          token.startsWith('~') ||
          token.includes('..') ||
          token.includes('$') ||
          /^[A-Za-z]:[\\/]/.test(token)
        ) {
          return false;
        }
      }
    }
    return true;
  };

  /** SDK query のオプション構築 */
  const sdkOptions: Parameters<typeof query>[0]['options'] = {
    cwd: projectPath,
    maxTurns: sdkMaxTurns,
    settingSources: ['user', 'project'],
    env: {
      ...process.env,
      ...proxyEnv,
      DEVRELAY: '1',
      DEVRELAY_SESSION_ID: sessionId,
      DEVRELAY_PROJECT: projectPath,
      // 使用モデル誤判定根治サイクル（2026-12-03）: セッションタイトル生成（Haiku 内部呼び出し）を
      // 止める公式 env。raw-completion 専用だった `RAW_ENV_OVERRIDES`（raw-completion-mode.ts）の
      // 同名キーを plan/exec にも展開した。2.1.278 実測でこの env により `modelUsage` から
      // タイトル生成キーが消えることを確認済み（Phase 1.4、doc/changelog.md 2026-09-20 参照）。
      // DevRelay のスレッド自動命名（`Session.autoTitle`）とは無関係のため表示機能は減らない。
      CLAUDE_CODE_DISABLE_TERMINAL_TITLE: '1',
    },
    // Claude SDK モデル指定（ユーザー設定 `l` コマンドで変更可能）
    model: options.model,
    // #355: `c`（キャンセル）と sdk-loop-guard の両方から実際にプロセスを止められるようにする。
    // `return` だけでは claude サブプロセスが死なない（cleanup/transport.close が走らない）ため、
    // abort() で確実に SIGTERM を送る（sdk.mjs 実測: signal は spawn() に渡され、
    // 明示的な 'abort' リスナーが SIGTERM を送る）。
    abortController: new AbortController(),
  };
  if (options.model) {
    console.log(`🧠 [SDK] Using model: ${options.model}`);
  }
  // #355: このセッションの中断ハンドルをレジストリに登録（cancelAiSession() から参照する）。
  const sdkAbortController = sdkOptions.abortController as AbortController;
  activeSdkAborts.set(sessionId, sdkAbortController);

  // #287: SDK 内蔵 cli.js が欠落している場合はシステム claude へフォールバック。
  // 内蔵版が健全なら null → pathToClaudeCodeExecutable を設定せず従来どおり内蔵版を使う。
  const claudeFallback = getClaudeExecutableFallback();
  if (claudeFallback) {
    sdkOptions.pathToClaudeCodeExecutable = claudeFallback;
    console.log(`🩹 [SDK] Using fallback Claude executable: ${claudeFallback}`);
  }

  // サイクル SB-1a-2: Sandbox 実行（呼び出し元の単一判定点を通過済み）。SDK の公式オプション
  // `spawnClaudeCodeProcess` を差し替えるだけで、承認ゲート（`canUseTool`/`hooks.PreToolUse`/
  // `disallowedTools`/`permissionMode`/abort）はこのファイル内に残る。
  // 実行前確認が `claude_executable_fallback_active` を拒否理由にしているため、
  // `claudeFallback`（同梱実行ファイル欠落）と `sandboxLaunch` が両方 truthy になることは無い。
  if (sandboxLaunch) {
    sdkOptions.spawnClaudeCodeProcess = sandboxLaunch.spawn;
    console.log(`🛡️ [SDK] Using Sandbox Host spawn for Claude Code`);
  }

  // ツール除去（SDK レベル）: AskUserQuestion（disableAsk）/ ExitPlanMode（plan モード時）
  // #303: ExitPlanMode はプランモードの「正規の脱出ハッチ」。対話版 CLI では人間が確認して初めて
  // 解除されるが、DevRelay の canUseTool がその確認を代行して無条件 allow していたため、
  // モデルが自発的に ExitPlanMode を呼ぶだけでプランモードが自己解除される事故があった
  // （mimamori-server 2026-08-15）。disallowedTools でツール自体を除去し、解除経路をユーザーの
  // e/exec（usePlanMode=false）だけに限定する。
  const disallowedTools: string[] = [];
  if (options.disableAsk) disallowedTools.push('AskUserQuestion');
  if (options.usePlanMode) disallowedTools.push('ExitPlanMode');
  if (disallowedTools.length > 0) {
    sdkOptions.disallowedTools = disallowedTools;
    console.log(`🚫 [SDK] disallowedTools: ${disallowedTools.join(', ')}`);
  }

  // パーミッションモード設定
  // raw-completion（ゲーム席用の素の completion API）専用モード。D1 の3層防御:
  // 1. tools:[]（本命） 2. disallowedTools（保険） 3. canUseTool 無条件 deny（最後の砦）。
  // permissionMode は 'default' 固定（Phase 1.2 で 'plan' から変更。SDK 内蔵 cli.js が
  // permissionMode:'plan' 時に plan-mode reminder を会話へ注入し、raw 応答が「Plan モード」を
  // 自称する事故につながるため。raw-completion-mode.ts 冒頭 JSDoc 参照）。
  // 上記 disallowedTools（AskUserQuestion/ExitPlanMode 用、usePlanMode 系）を raw モードでは
  // 使わず、buildRawSdkOverrides() が組み立てる専用の disallowedTools で完全に上書きする。
  if (options.rawMode) {
    Object.assign(sdkOptions, buildRawSdkOverrides(options.systemPrompt ?? '', options.rawEffort));
    // Phase 1.3: auto-memory（~/.claude/projects/<slug>/memory/MEMORY.md）の注入を env 層でも塞ぐ。
    // SDK 内蔵 cli.js のゲートは env を最優先で読むため、settings 層（buildRawSdkOverrides の
    // settings.autoMemoryEnabled:false）より確実。env 全体を置き換えず必ずマージする
    // （buildRawSdkOverrides が env を返さないのはこのため。丸ごと置換すると PATH/proxy/DEVRELAY_* を失う）。
    sdkOptions.env = buildRawEnv(sdkOptions.env ?? {});
    // deny されたツール名を収集する配列。result へ参照を1回だけ載せておくことで、
    // どの return 経路（result ハンドラ／自然終了フォールバック／早期 return）からも
    // 呼び出し元が canUseTool の deny 履歴を観測できるようにする（onOutput 経由では不可能なため）。
    const rawDeniedTools: string[] = [];
    result.rawDeniedTools = rawDeniedTools;
    sdkOptions.canUseTool = async (toolName, _input, _opts) => {
      isRawToolDenied();
      rawDeniedTools.push(toolName);
      console.warn(`🛑 raw mode denied tool: ${toolName}`);
      return { behavior: 'deny', message: buildRawDenyMessage(toolName) };
    };
    console.log(`🎮 [SDK] Using raw-completion mode (tools disabled, systemPrompt replaced, auto-memory disabled, maxTurns=${sdkOptions.maxTurns})`);
  } else if (options.taskGate) {
    // タスク（定期実行）: 指定ツールだけを許可する専用ゲート。人に聞く経路は持たない。
    const { allowedTools, signal } = options.taskGate;
    const toolsUsed: string[] = [];
    result.taskToolsUsed = toolsUsed;
    /** 判定 1 回分。拒否した場合はツール名を記録してターンを打ち切る */
    const judge = (toolName: string, input: Record<string, unknown>) => {
      const decision = decideTaskToolPermission(toolName, input, allowedTools);
      if (decision.allow) {
        if (!toolsUsed.includes(toolName)) toolsUsed.push(toolName);
        return decision;
      }
      console.warn(`🛑 [SDK] Denied by task gate: ${toolName} [${decision.detail}]`);
      if (!result.taskForbiddenTool) {
        result.taskForbiddenTool = toolName;
        // 拒否の応答を CLI に返してから止める（即時 abort すると応答が届かない）
        setTimeout(() => sdkAbortController.abort(), 500).unref?.();
      }
      return decision;
    };
    sdkOptions.permissionMode = 'default';
    sdkOptions.tools = buildTaskSdkTools(allowedTools);
    sdkOptions.disallowedTools = ['AskUserQuestion', 'ExitPlanMode', 'EnterPlanMode'];
    // 設定ファイル側の disableAllHooks で下のフックが無効化されないようにする
    sdkOptions.settings = { disableAllHooks: false, ...(allowedTools.length === 0 ? { disableClaudeAiConnectors: true } : {}) };
    if (allowedTools.length === 0) {
      sdkOptions.mcpServers = {};
      sdkOptions.strictMcpConfig = true;
    }
    sdkOptions.hooks = {
      PreToolUse: [{
        // フックが例外で落ちたときに既定では実行が続くため、必ず止める側に倒す
        onFailure: 'block',
        hooks: [async (hookInput): Promise<HookJSONOutput> => {
          if (hookInput.hook_event_name !== 'PreToolUse') return {};
          const decision = judge(hookInput.tool_name, (hookInput.tool_input ?? {}) as Record<string, unknown>);
          if (decision.allow) {
            return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'allow' } };
          }
          return {
            continue: false,
            stopReason: 'task: tool not allowed',
            hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: decision.detail },
          };
        }],
      }],
    };
    sdkOptions.canUseTool = async (toolName, input) => {
      const decision = judge(toolName, input);
      return decision.allow
        ? { behavior: 'allow', updatedInput: input }
        : { behavior: 'deny', message: decision.detail, interrupt: true };
    };
    signal.addEventListener('abort', () => sdkAbortController.abort(), { once: true });
    console.log(`⏰ [SDK] Task mode (${allowedTools.length} allowed tool rule(s))`);
  } else if (options.usePlanMode) {
    sdkOptions.permissionMode = 'plan';

    // サイクルS2a（2026-11-12）: クロス ask スコープ（isolated/resumable-scoped）では、読める
    // 範囲・使えるツールを「貸されたプロジェクトの中身（秘密を除く）」に限定する SDK オプション
    // 上書きを適用する（`raw-completion-mode.ts` と同じ多層防御の考え方。詳細は
    // `cross-ask-scope-rules.ts` の `buildCrossAskSdkOverrides()` JSDoc と
    // `doc/cross-ask-scope-plan.md` 参照）。`crossAskProjectRootReal`（関数スコープで宣言済み）に
    // 代入し、下記 PreToolUse フック・canUseTool・init アサートの3箇所から参照する。
    if (options.crossAskScope) {
      crossAskProjectRootReal = resolveProjectRootReal(projectPath);
      Object.assign(sdkOptions, buildCrossAskSdkOverrides(CROSS_ASK_AUTO_MEMORY_DIR, crossAskBashAllowed));
      sdkOptions.env = buildCrossAskEnv(sdkOptions.env ?? {});
      console.log(`🔒 [SDK] Using cross-ask scope mode (tools=Read,Grep,Glob${crossAskBashAllowed ? ',Bash(shared-investigation)' : ''}; settingSources=[]; mcpServers={}; strictMcpConfig=true)`);
    } else {
      // サイクルS1（2026-11-12）: strictReadonly のときは sdkOptions.allowedTools を SDK に渡さない。
      // 渡した bare エントリ（裸の mcp__... など）が CLI 側の bare-allow ルールとして
      // 下記 PreToolUse フック／canUseTool より前に allow を確定させてしまうため
      // （CLAUDE_SDK_CAN_USE_TOOL_SHADOWED 警告が指す挙動。実測: 所有者の allowedTools:linux に
      // 保存済みの裸の context7 MCP 2件が実際に shadow していた）。DevRelay 自身の判定
      // （decidePlanPermission、下記フック内）には options.allowedTools をそのまま渡すため、
      // ユーザーが追加した許可リスト（裸の MCP エントリ含む）は変わらず有効。
      // strictReadonly=false（旧来の interactive plan）は現状維持で SDK にも allowedTools を渡す。
      if (!options.strictReadonly && options.allowedTools && options.allowedTools.length > 0) {
        sdkOptions.allowedTools = options.allowedTools;
        console.log(`📋 [SDK] Using plan mode with ${options.allowedTools.length} allowed tools`);
      } else {
        console.log(`📋 [SDK] Using plan mode${options.strictReadonly ? ' (strictReadonly: allowedTools withheld from SDK, enforced via PreToolUse hook)' : ''}`);
      }
    }

    // サイクルS1（2026-11-12）: PreToolUse フックを唯一の権威とする。
    // 2026-11-12 実測（サイクルS1 Step 0）: SDK 0.3 系は permissionMode:'plan' を CLI 内部で
    // auto モードに変換する機能ゲート（useAutoModeDuringPlan）を持ち、有効な場合 auto-mode
    // classifier が canUseTool より前に Bash 等の allow/deny を確定してしまう
    // （DevRelay の allowlist・decidePlanPermission が一切適用されない）。このゲートは
    // 遠隔で切り替わり得るため、SDK の挙動に依存しない防御として PreToolUse フックを導入する
    // （SDK の型定義 `sdk.d.ts` が「PreToolUse hook denies は canUseTool より前に解決する」と明記。
    // Step 0 の実測でも hook が classifier より前に 2/2 回呼ばれ、deny/allow 判定が honored された）。
    // 下の canUseTool は「フックが判定を返さなかった場合」（AskUserQuestion、将来の SDK 変化で
    // フック自体が無効化された場合）の第 2 防衛線として残す。
    sdkOptions.hooks = {
      PreToolUse: [{
        hooks: [async (hookInput): Promise<HookJSONOutput> => {
          if (hookInput.hook_event_name !== 'PreToolUse') return {};
          const toolName = hookInput.tool_name;
          const input = (hookInput.tool_input ?? {}) as Record<string, unknown>;
          planHookReachedCount++;

          // サイクルS2a: クロス ask スコープでは新ゲートが唯一の権威。ExitPlanMode/AskUserQuestion
          // の既存特別扱い・decidePlanPermission には一切委譲しない（deny-only で判定し、
          // 1つでも deny があればそこで確定する。allow の場合も含め必ずここで return する）。
          if (options.crossAskScope) {
            const decision = decideCrossAskToolPermission({
              toolName,
              input,
              hasMcpServer: (hookInput as { mcp_server?: unknown }).mcp_server !== undefined,
              hasAgentId: (hookInput as { agent_id?: string }).agent_id !== undefined,
              isPathAllowed: (rawValue: string) =>
                !!crossAskProjectRootReal && checkCrossAskPath(crossAskProjectRootReal, rawValue).allowed,
              bashAllowed: crossAskBashAllowed,
              isBashCommandAllowed: isCrossAskBashCommandAllowed,
            });
            if (decision.behavior === 'deny') {
              console.warn(`🛑 [SDK] Denied by cross-ask scope gate: ${toolName} [${decision.reason}]`);
              planHookDeniedCount++;
              options.onPolicyDenied?.({ toolName, toolInput: input, reason: decision.reason });
              return {
                hookSpecificOutput: {
                  hookEventName: 'PreToolUse',
                  permissionDecision: 'deny',
                  permissionDecisionReason: `この質問では使用できません（理由: ${decision.detail ?? decision.reason}）。`,
                },
              };
            }
            options.onAutoApproved?.({ toolName, toolInput: input });
            return {
              hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'allow' },
            };
          }

          // #303: ExitPlanMode はプランモードの正規の脱出ハッチではない。ユーザーが e/exec を
          // 送信するまで常に deny する（disallowedTools の保険として、フック段でも明示 deny）。
          if (toolName === 'ExitPlanMode') {
            console.warn('🛑 [SDK] Blocked ExitPlanMode in plan mode (user must send e/exec)');
            planHookDeniedCount++;
            return {
              hookSpecificOutput: {
                hookEventName: 'PreToolUse',
                permissionDecision: 'deny',
                permissionDecisionReason: 'プランモードは ExitPlanMode では解除できません。ユーザーが e / exec を送信するまで実装を開始せず、プランの提示のみ行ってください。',
              },
            };
          }

          // AskUserQuestion はフックでは判定しない。従来どおり下の canUseTool（WS 経由で
          // 人間に聞く経路）に委譲する（{} を返すとパイプラインは継続する）。
          if (toolName === 'AskUserQuestion') {
            return {};
          }

          // #332/#333: strictReadonly の場合、PLAN_READONLY_TOOLS または allowedTools（Bash パターン）
          // にマッチしないツールは deny する。判定ロジックは plan-permission.ts の
          // decidePlanPermission に集約（node --test で検証済み）。defaultAllowedTools
          // （DEFAULT_ALLOWED_TOOLS_LINUX）とユーザーカスタム allowedTools の和集合で判定する。
          const decision = decidePlanPermission({
            toolName,
            input,
            strictReadonly: !!options.strictReadonly,
            allowedTools: options.allowedTools,
            defaultAllowedTools: DEFAULT_ALLOWED_TOOLS_LINUX,
            readonlyTools: PLAN_READONLY_TOOLS,
            readonlyBashCommands: PLAN_READONLY_BASH_COMMANDS,
            writeBashCommands: PLAN_WRITE_BASH_COMMANDS,
            writeTools: PLAN_WRITE_TOOLS,
            skipPermissions: !!getServerSkipPermissions(),
            homeDir: os.homedir(),
          });
          if (decision.behavior === 'deny') {
            console.warn(`🛑 [SDK] Denied by PreToolUse gate (plan mode): ${toolName} [${decision.reason}]`);
            planHookDeniedCount++;
            options.onPolicyDenied?.({ toolName, toolInput: input, reason: decision.reason });
            return {
              hookSpecificOutput: {
                hookEventName: 'PreToolUse',
                permissionDecision: 'deny',
                permissionDecisionReason: `プランモードでは使用できません（理由: ${decision.detail ?? decision.reason}）。必要な操作は承認後のexecで行ってください。`,
              },
            };
          }

          // プランモード書き込みゲート穴の根治（旧 canUseTool 実装から継承）: decidePlanPermission が
          // deny を返さない全ケースで onAutoApproved を呼び、Approvals タブ監査ログの
          // 不可視ギャップを塞ぐ（connection.ts 側の onAutoApproved 無条件配線とセットで成立）。
          options.onAutoApproved?.({ toolName, toolInput: input });
          return {
            hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'allow' },
          };
        }],
      }],
    };
    console.log('🪝 [SDK] PreToolUse gate enabled (plan mode)');
    // サイクルS1: 設定ファイル由来の shadow の可視化（挙動は変えない、読むだけ）。
    warnIfSettingsFileHasPermissions('user settings', path.join(os.homedir(), '.claude', 'settings.json'));
    warnIfSettingsFileHasPermissions('project settings', path.join(projectPath, '.claude', 'settings.json'));
    // サイクルS2b（新発見③）: `.claude/settings.local.json` は "local" 設定ソース（CLI 実装を
    // 実測確認: `<cwd>/.claude/settings.local.json` に解決される。ホームディレクトリ直下の
    // 同名ファイルは別物で、cwd がプロジェクトパスである通常の Agent 実行では読まれない）。
    // 従来の警告対象から漏れていたため追加する（挙動は変えない、読むだけ）。
    warnIfSettingsFileHasPermissions('project local settings', path.join(projectPath, '.claude', 'settings.local.json'));
    // サイクルS1: canUseTool は onToolApprovalRequest の有無に関わらず常に設定する
    // （以前は未設定時に canUseTool ごと消え、判定が SDK 既定に委ねられていた構造的欠陥。
    // 修正対象として明記していたもの。第 2 防衛線として、上記フックが判定を返さなかった
    // 場合＝基本的に AskUserQuestion のときだけここに来る）。
    const onApprovalRequest = options.onToolApprovalRequest;
    sdkOptions.canUseTool = async (toolName, input, opts) => {
      // サイクルS2a: クロス ask スコープでは通常ここに到達しないはず（上記フックが必ず判定を
      // 返すため）。第2防衛線として同じ判定を適用し、ExitPlanMode/AskUserQuestion/
      // skipPermissions/decidePlanPermission のロジックには一切進まない（disableAsk 前提の
      // クロス ask は AskUserQuestion 自体を仕様上使わない）。
      if (options.crossAskScope) {
        const decision = decideCrossAskToolPermission({
          toolName,
          input,
          // canUseTool には mcp_server/agent_id 情報が渡らないため、ツール名・引数のみで判定する
          // （上記フックが先に確定させるため、ここに到達する時点でこの2項目は安全側で false 扱い）。
          hasMcpServer: false,
          hasAgentId: false,
          isPathAllowed: (rawValue: string) =>
            !!crossAskProjectRootReal && checkCrossAskPath(crossAskProjectRootReal, rawValue).allowed,
          bashAllowed: crossAskBashAllowed,
          isBashCommandAllowed: isCrossAskBashCommandAllowed,
        });
        if (decision.behavior === 'deny') {
          console.warn(`🛑 [SDK] Denied by cross-ask scope gate (canUseTool fallback): ${toolName} [${decision.reason}]`);
          options.onPolicyDenied?.({ toolName, toolInput: input, reason: decision.reason });
          return { behavior: 'deny', message: `この質問では使用できません（理由: ${decision.detail ?? decision.reason}）。` };
        }
        options.onAutoApproved?.({ toolName, toolInput: input });
        return { behavior: 'allow', updatedInput: input };
      }

      // #303: disallowedTools / フックを素通りするケースへの保険。
      if (toolName === 'ExitPlanMode') {
        console.warn('🛑 [SDK] Blocked ExitPlanMode in plan mode (user must send e/exec)');
        return {
          behavior: 'deny',
          message: 'プランモードは ExitPlanMode では解除できません。ユーザーが e / exec を送信するまで実装を開始せず、プランの提示のみ行ってください。',
        };
      }

      const isQuestion = toolName === 'AskUserQuestion';

      // #332: strictReadonly（MCP submit_instruction 経由）の場合、skipPermissions による
      // 無条件 allow を行わない。
      if (!isQuestion && !options.strictReadonly && getServerSkipPermissions()) {
        console.log(`⚡ [SDK] Auto-approved (skip-permissions, plan mode): ${toolName}`);
        options.onAutoApproved?.({ toolName, toolInput: input });
        return { behavior: 'allow', updatedInput: input };
      }

      if (isQuestion) {
        if (!onApprovalRequest) {
          // サイクルS1: onToolApprovalRequest 未設定時の安全側 deny（人間に聞く手段が無い）。
          console.warn('🛑 [SDK] AskUserQuestion denied: no approval channel configured (onToolApprovalRequest missing)');
          return { behavior: 'deny', message: 'AskUserQuestion is unavailable (no approval channel configured).' };
        }
        const requestId = crypto.randomUUID();
        console.log(`❓ [SDK] User question (plan mode): ${toolName} (${requestId.substring(0, 8)}...)`);

        onApprovalRequest({
          requestId,
          toolName,
          toolInput: input,
          title: opts.title,
          description: opts.description,
          decisionReason: opts.decisionReason,
          isQuestion: true,
        });

        return new Promise<PermissionResult>((resolve, reject) => {
          pendingToolApprovals.set(requestId, { resolve, reject, input, sessionId });

          if (opts.signal.aborted) {
            pendingToolApprovals.delete(requestId);
            resolve({ behavior: 'deny', message: 'Aborted' });
            return;
          }
          opts.signal.addEventListener('abort', () => {
            if (pendingToolApprovals.has(requestId)) {
              pendingToolApprovals.delete(requestId);
              resolve({ behavior: 'deny', message: 'Aborted' });
            }
          }, { once: true });
        });
      }

      // #332/#333: 通常はここに到達しない（上記フックで確定済み）。フックが判定を返さなかった
      // 稀な経路に対する第 2 防衛線として同じ decidePlanPermission を適用する。
      const decision = decidePlanPermission({
        toolName,
        input,
        strictReadonly: !!options.strictReadonly,
        allowedTools: options.allowedTools,
        defaultAllowedTools: DEFAULT_ALLOWED_TOOLS_LINUX,
        readonlyTools: PLAN_READONLY_TOOLS,
        readonlyBashCommands: PLAN_READONLY_BASH_COMMANDS,
        writeBashCommands: PLAN_WRITE_BASH_COMMANDS,
        writeTools: PLAN_WRITE_TOOLS,
        skipPermissions: !!getServerSkipPermissions(),
        homeDir: os.homedir(),
      });
      if (decision.behavior === 'deny') {
        console.warn(`🛑 [SDK] Denied by strictReadonly policy (plan mode, canUseTool fallback): ${toolName} [${decision.reason}]`);
        options.onPolicyDenied?.({ toolName, toolInput: input, reason: decision.reason });
        return {
          behavior: 'deny',
          message: `プランモードでは使用できません（理由: ${decision.detail ?? decision.reason}）。必要な操作は承認後のexecで行ってください。`,
        };
      }

      options.onAutoApproved?.({ toolName, toolInput: input });
      return { behavior: 'allow', updatedInput: input };
    };
  } else {
    // Exec モード: canUseTool でパーミッション制御
    sdkOptions.permissionMode = 'default';
    if (options.onToolApprovalRequest) {
      // WebSocket 経由のユーザー承認（Phase 2+）
      const onApprovalRequest = options.onToolApprovalRequest;
      sdkOptions.canUseTool = async (toolName, input, opts) => {
        // sdk-prompt-stream: このターンで初めて canUseTool に到達した瞬間だけログする（診断用）。
        if (!canUseToolEnteredOnce) {
          canUseToolEnteredOnce = true;
          console.log(`🔐 [SDK] canUseTool entered for the first time this turn (toolName=${toolName})`);
        }
        const isQuestion = toolName === 'AskUserQuestion';

        // 全許可モード: AskUserQuestion 以外は即座に allow（動的に最新値を参照）
        if (!isQuestion && getServerSkipPermissions()) {
          console.log(`⚡ [SDK] Auto-approved (skip-permissions mode): ${toolName}`);
          options.onAutoApproved?.({ toolName, toolInput: input });
          return { behavior: 'allow', updatedInput: input };
        }

        // AskUserQuestion は常にユーザーに聞く（approveAllMode や自動承認をスキップ）
        if (!isQuestion) {
          // セッション内で「📌 常に許可」されたツールルールにマッチする場合は即座に allow
          if (isToolSessionApproved(sessionId, toolName, input)) {
            console.log(`📌 [SDK] Auto-approved (session tool rule): ${toolName}`);
            options.onAutoApproved?.({ toolName, toolInput: input });
            return { behavior: 'allow', updatedInput: input };
          }

          // 「以降すべて許可」モードなら即座に allow + 通知送信
          // サイクルG（G-8）: 一時セッションはこの module-level 変数を直接見ず、
          // isEphemeralSession で常に false になる経路（isApproveAllMode 相当）を通す。
          if (!isEphemeralSession(sessionId) && approveAllMode) {
            console.log(`🔓 [SDK] Auto-approved (approve-all mode): ${toolName}`);
            options.onAutoApproved?.({ toolName, toolInput: input });
            return { behavior: 'allow', updatedInput: input };
          }
        }

        const requestId = crypto.randomUUID();
        console.log(`${isQuestion ? '❓' : '🔐'} [SDK] ${isQuestion ? 'User question' : 'Permission request'}: ${toolName} (${requestId.substring(0, 8)}...)`);

        // Server にツール承認リクエストを送信（AskUserQuestion は isQuestion フラグ付き）
        onApprovalRequest({
          requestId,
          toolName,
          toolInput: input,
          title: opts.title,
          description: opts.description,
          decisionReason: opts.decisionReason,
          isQuestion,
        });

        // ユーザーの応答を待つ Promise を作成
        return new Promise<PermissionResult>((resolve, reject) => {
          pendingToolApprovals.set(requestId, { resolve, reject, input, sessionId });

          // AbortSignal を監視（SDK 側からのキャンセル）
          if (opts.signal.aborted) {
            pendingToolApprovals.delete(requestId);
            resolve({ behavior: 'deny', message: 'Aborted' });
            return;
          }
          opts.signal.addEventListener('abort', () => {
            if (pendingToolApprovals.has(requestId)) {
              pendingToolApprovals.delete(requestId);
              resolve({ behavior: 'deny', message: 'Aborted' });
            }
          }, { once: true });
        });
      };
      console.log(`🔐 [SDK] Using exec mode with user approval (canUseTool)`);
    } else {
      // 全ツール自動許可（onToolApprovalRequest 未設定時のフォールバック）
      sdkOptions.canUseTool = async (_toolName, input) => ({
        behavior: 'allow',
        updatedInput: input,
      });
      console.log(`🚀 [SDK] Using exec mode (auto-approve all tools)`);
    }
  }

  // セッション resume（core#336: 優先順位を PTY 経路と統一。判定ロジックは resume-priority.ts に集約）。
  // 注: SDK 経路のみ、explicit resumeSessionId + forceNewSession が同時に来た場合は
  // connection.ts 側のバグの可能性が高いとみなし二重防御として resume させない
  // （decideResume() 自体は explicit を forceNewSession より優先する設計のため、ここでは
  // decideResume() を呼ぶ前に明示的に弾く）。
  if (options.resumeSessionId && options.forceNewSession) {
    console.log(`🆕 [SDK] forceNewSession set: ignoring resumeSessionId (${options.resumeSessionId.substring(0, 8)}...)`);
  } else {
    const sdkResumeDecision = decideResume({
      explicitResumeSessionId: options.resumeSessionId,
      forceNewSession: options.forceNewSession,
    });
    if (sdkResumeDecision.resumeSessionId) {
      sdkOptions.resume = sdkResumeDecision.resumeSessionId;
      console.log(`🔄 [SDK] Resuming session: ${sdkResumeDecision.resumeSessionId.substring(0, 8)}...`);
    }
  }

  // #355: auto-compact 無限ループ検知（実測 138.3 分・79 回連続の事故対策）。
  // 「compact したのに何も進んでいない」（テキスト0文字・ツール1種類の連打）だけを確実に捕まえ、
  // 正常な長時間作業（compact を挟みつつテキスト/複数ツールで進捗がある）は素通しする。
  const loopGuardConfig = resolveLoopGuardConfig(process.env);
  const loopGuardState = createLoopGuardState(Date.now());
  let loopGuardAborted = false;

  /**
   * #355: sdk-loop-guard が異常を検知した際の共通後処理。
   * 1. 理由を明示してユーザーに返す（#325 静かなフォールバック禁止）
   * 2. resume 用セッションIDをファイル側から破棄する（resume すると肥大サマリごと復活し即再発するため）
   * 3. abortController.abort() でサブプロセスを実際に殺す（return だけでは cleanup が走らない）
   */
  const abortForLoopGuard = async (
    reason: 'compactLoop' | 'toolRepeat' | 'wallClock',
    detail?: { compacts?: number; preTokens?: number; minutes?: number; repeats?: number; tool?: string }
  ): Promise<AiRunResult> => {
    loopGuardAborted = true;
    const lang = options.language ?? DEFAULT_CHAT_LANGUAGE;
    const key = reason === 'compactLoop' ? 'loopGuard.compactLoop' : reason === 'toolRepeat' ? 'loopGuard.toolRepeat' : 'loopGuard.wallClock';
    console.log(`[claude/sdk] 🛑 loop-guard triggered: reason=${reason} detail=${JSON.stringify(detail ?? {})}`);
    // #377: loop-guard による強制停止も stopReason='aborted' として伝播する
    onOutput(tChat(lang, key, {
      compacts: detail?.compacts ?? 0,
      preTokens: detail?.preTokens ?? 0,
      minutes: detail?.minutes ?? 0,
      repeats: detail?.repeats ?? 0,
      tool: detail?.tool ?? '',
    }), true, undefined, undefined, 'aborted');
    result.sessionDiscarded = true;
    if (options.persistProjectState !== false) {
      try {
        await clearClaudeSessionId(projectPath, options.agentScopeId);
      } catch (e) {
        console.error(`[claude/sdk] Failed to clear claude session id after loop-guard abort:`, e);
      }
    }
    sdkAbortController.abort();
    return result;
  };

  // #355 Workstream C（根治）: 今回のターン中に compact_boundary の trigger==='auto' が
  // 何回発生したかを数える（loop-guard の noProgressCompactCount とは独立、進捗の有無を問わず
  // 単純カウント）。判定に contextUsage.percentage は使わない（壊れた指標のため）。
  let autoCompactCountThisTurn = 0;
  const autoCompactRotateThresholdRaw = Number(process.env.DEVRELAY_AUTO_COMPACT_ROTATE_THRESHOLD);
  const autoCompactRotateThreshold =
    Number.isFinite(autoCompactRotateThresholdRaw) && autoCompactRotateThresholdRaw > 0
      ? Math.floor(autoCompactRotateThresholdRaw)
      : 3;

  /**
   * #355 Workstream C: auto-compact が閾値回数以上発生していたら、ターン完走後（結果確定後、
   * まだ最終 onOutput を送る前）に resume 用セッションを破棄する。ターンの応答自体は変更せず、
   * 「途中では切らない」という設計を守る。切ったことは必ず onOutput で明示する（#325）。
   */
  const finalizeAutoCompactRotation = async (): Promise<void> => {
    if (autoCompactCountThisTurn < autoCompactRotateThreshold) return;
    console.log(`[claude/sdk] 🔄 auto-compact rotate threshold reached (${autoCompactCountThisTurn}/${autoCompactRotateThreshold}), discarding session before next turn`);
    onOutput(tChat(options.language ?? DEFAULT_CHAT_LANGUAGE, 'sessionRotate.autoCompact', {
      count: autoCompactCountThisTurn,
      threshold: autoCompactRotateThreshold,
    }), false);
    result.sessionDiscarded = true;
    if (options.persistProjectState !== false) {
      try {
        await clearClaudeSessionId(projectPath, options.agentScopeId);
      } catch (e) {
        console.error(`[claude/sdk] Failed to clear claude session id after auto-compact rotation:`, e);
      }
    }
  };

  // bg-task: バックグラウンド Agent 稼働中／resume 直後の空 result を「終端」と誤認しないための状態。
  // 途中 result を延期している間は SDK からの無音をアイドルタイマーで監視し、長時間何も来なければ
  // 手元の出力で完了扱いにして abort する（abort は catch 側で bgIdleTimedOut を見て処理する）。
  const bgTaskConfig = resolveBackgroundTaskConfig(process.env);
  const bgTaskState = createBackgroundTaskState();
  let bgIdleTimer: NodeJS.Timeout | undefined;
  let bgIdleTimedOut = false;
  const clearBgIdleTimer = (): void => {
    if (bgIdleTimer) {
      clearTimeout(bgIdleTimer);
      bgIdleTimer = undefined;
    }
  };
  const armBgIdleTimer = (): void => {
    clearBgIdleTimer();
    bgIdleTimer = setTimeout(() => {
      bgIdleTimer = undefined;
      bgIdleTimedOut = true;
      console.log(`[claude/sdk] ⏰ background-task idle timeout (${bgTaskConfig.idleTimeoutMs}ms, pending=[${Array.from(bgTaskState.pending).join(',')}]) → finalizing with current output`);
      sdkAbortController.abort();
    }, bgTaskConfig.idleTimeoutMs);
    bgIdleTimer.unref?.();
  };

  // sdk-prompt-stream: query() に文字列 prompt を渡すと SDK は `isSingleUserTurn=true` を立て、
  // 最初の result を受けた瞬間に CLI への stdin を閉じる（canUseTool の応答経路も道連れで死ぬ）。
  // 「途中 result」を延期して読み続ける bg-task 判定（下記 for-await 内）と衝突するため、
  // ターン完了まで閉じない AsyncIterable を渡す（詳細は sdk-prompt-stream.ts 冒頭コメント参照）。
  // サイクルS2a（新発見①）: クロス ask スコープでは client_composed:true を付け、質問文中の
  // @パス 記法の自動展開・スラッシュコマンドのディスパッチを CLI に行わせない（PreToolUse フックの
  // 射程外のため、ツール呼び出しを経由しない唯一の漏洩経路をここで塞ぐ）。
  // タスクも同じ（`@パス` の展開はツール呼び出しを経由せず、許可ツールの判定を通らないため）
  if (options.taskGate?.signal.aborted) return result;
  const promptStream = options.taskGate
    ? buildSdkPromptStream(prompt, true)
    : buildSdkPromptStream(prompt, !!options.crossAskScope);
  const sdkQuery = query({ prompt: promptStream.stream, options: sdkOptions });
  try {
    for await (const message of sdkQuery) {
      const m = message as any;

      // bg-task: バックグラウンドタスクの生死を追跡する（task_started / background_tasks_changed /
      // task_notification）。途中 result を延期中なら、何かメッセージが届くたびにアイドルタイマーを延長する。
      observeBackgroundTaskEvent(bgTaskState, m);
      if (bgIdleTimer) armBgIdleTimer();

      // #355/#366: 実行時間上限チェック（既定120分、サーバー側150分ハードタイムアウトより先に発火させる）
      const loopGuardWallClock = checkWallClock(loopGuardState, Date.now(), loopGuardConfig);
      if (loopGuardWallClock.abort) {
        return await abortForLoopGuard('wallClock', loopGuardWallClock.detail);
      }

      // サイクルS2a（新発見⑤）: クロス ask スコープでは system/init メッセージの内容を実行時に
      // 検証し、`settings` インライン注入が静かに無視された・SDK バージョン変化で想定外の構成に
      // なっていた等のケースを機械検出する最後の砦。1つでも外れたら即座にターンを中断する
      // （SDK の挙動に依存しない防御という S1 と同じ思想。`decideCrossAskInitAssertion()` 参照）。
      if (options.crossAskScope && m.type === 'system' && m.subtype === 'init' && !crossAskInitAssertionChecked) {
        crossAskInitAssertionChecked = true;
        const assertion = decideCrossAskInitAssertion(
          { tools: m.tools, mcp_servers: m.mcp_servers, permissionMode: m.permissionMode, cwd: m.cwd },
          crossAskProjectRootReal ?? projectPath,
          crossAskBashAllowed,
        );
        if (!assertion.ok) {
          console.error(`🚨 [SDK] CROSS-ASK GATE REGRESSION: ${assertion.reason}`);
          onOutput('この質問には応答できません（設定の検証に失敗しました。管理者に連絡してください）。', true, undefined, result.extractedSessionId, 'aborted');
          sdkAbortController.abort();
          return result;
        }
        console.log('🔒 [SDK] cross-ask scope init assertion passed');
      }

      // セッション ID 抽出（system/init または result から）
      if (m.session_id && !result.extractedSessionId) {
        result.extractedSessionId = m.session_id;
        console.log(`[claude/sdk] 📋 Session ID: ${m.session_id.substring(0, 8)}...`);
        // #348: persistProjectState===false（一時セッション）なら projectPath 上には書かない
        if (options.persistProjectState !== false) {
          saveClaudeSessionId(projectPath, m.session_id, undefined, options.agentScopeId).catch(err => {
            console.error(`Failed to save session ID:`, err);
          });
        }
      }

      // #355: compact_boundary イベント（auto-compact 発生）を loop-guard に通知する。
      // 型定義は compact_metadata/pre_tokens だが、ディスク上の jsonl は
      // compactMetadata/preTokens で観測されているため両方防御的に読む。
      if (m.type === 'system' && m.subtype === 'compact_boundary') {
        const compactMeta = m.compact_metadata ?? m.compactMetadata;
        const preTokens = compactMeta?.pre_tokens ?? compactMeta?.preTokens;
        // #355 Workstream C: auto-compact のみを数える（手動 /compact は対象外）
        if (compactMeta?.trigger === 'auto') {
          autoCompactCountThisTurn += 1;
        }
        const compactDecision = observeLoopGuardEvent(
          loopGuardState,
          { kind: 'compact', preTokens, nowMs: Date.now() },
          loopGuardConfig
        );
        if (compactDecision.abort) {
          return await abortForLoopGuard('compactLoop', compactDecision.detail);
        }
        continue;
      }

      // assistant メッセージ: テキストとツール使用を出力
      if (m.type === 'assistant' && m.message?.content) {
        for (const block of m.message.content) {
          if (block.type === 'text' && block.text) {
            // "Prompt is too long" 検出
            if (block.text.trim() === 'Prompt is too long') {
              console.log(`[claude/sdk] ⚠️ "Prompt is too long" detected, suppressing`);
              if (options.resumeSessionId) {
                result.resumeFailed = true;
                return result;
              }
              onOutput('⚠️ プロンプトが長すぎます。`x` コマンドで会話履歴をクリアしてください。', true, undefined, result.extractedSessionId);
              return result;
            }
            // Claude Code 未ログイン検出（resume リトライしても直らないので即座に案内して打ち切る）
            // Devin 専用マシン等で claude 未ログインのまま claude が呼ばれた場合にここに来る
            if (/^not logged in.*please run \/login/i.test(block.text.trim())) {
              console.log(`[claude/sdk] 🔑 Claude Code is not logged in`);
              onOutput(
                '⚠️ Claude Code が未ログインです。\n' +
                '対象マシンで `claude` を起動してログインするか、`a` コマンドで別の AI ツール（devin 等）に切り替えてください。',
                true
              );
              return result;
            }
            // #338: OAuth トークン期限切れ検出。SDK はこの失敗を JS 例外としてではなく通常の
            // assistant テキストブロックとして返すため、従来はここを素通りして生の JSON エラー
            // （`Failed to authenticate. API Error: 401 {...}`）がそのままチャットに出ていた。
            // 15分ポーリング（`claude auth status --json`）はローカル資格情報の有無しか見ておらず
            // このケースを検知できないため、ここで検知した瞬間に即座にサーバーへ報告する。
            if (isClaudeAuthExpiredMessage(block.text)) {
              console.log(`[claude/sdk] 🔒 OAuth token expired detected in assistant text`);
              reportClaudeAuthExpiredFromRuntime();
              onOutput(formatAiErrorMessage(block.text, options.language ?? DEFAULT_CHAT_LANGUAGE), true, undefined, result.extractedSessionId);
              return result;
            }
            fullOutput += block.text;
            // 使用モデル誤判定根治サイクル（2026-12-03）: このテキストを生成した assistant
            // メッセージの model を記録する（`m.message.model` は `BetaMessage.model`）。
            // `m.parent_tool_use_id` が非 null のメッセージはサブエージェント（Task）が生成した
            // ものなので除外する（SDK はサブエージェントの assistant メッセージも同じストリームに
            // `parent_tool_use_id` 付きで流すため、無条件に上書きすると本体モデル名が
            // サブエージェントのモデル名に書き換わってしまう）。
            if (!m.parent_tool_use_id) {
              lastTextAssistantModel = typeof m.message?.model === 'string' ? m.message.model : lastTextAssistantModel;
            }
            console.log(`[claude/sdk] +${block.text.length} chars`);
            onOutput(block.text, false);
            // #355: 「進捗あり」の証拠として P1（テキスト出力）を loop-guard に通知する
            observeLoopGuardEvent(loopGuardState, { kind: 'text', text: block.text, nowMs: Date.now() }, loopGuardConfig);
          } else if (block.type === 'tool_use' && block.name) {
            console.log(`[claude/sdk] 🔧 Using tool: ${block.name}`);
            // サイクルS1: plan モードで Bash が使われた回数を観測する（フック到達 0 件のまま
            // Bash が実行された場合の無言故障検知用。exec では加算しない）。
            if (options.usePlanMode && block.name === 'Bash') {
              planBashToolUseCount++;
            }
            onOutput(`\n${tChat(options.language ?? DEFAULT_CHAT_LANGUAGE, 'progress.usingTool', { tool: block.name })}\n`, false);
            // #355: 「進捗あり」の証拠として P2（異なるツール種別）を loop-guard に通知、
            // 同一ツール連打（層2）も同時に検知する
            const toolDecision = observeLoopGuardEvent(
              loopGuardState,
              { kind: 'tool', name: block.name, input: block.input, nowMs: Date.now() },
              loopGuardConfig
            );
            if (toolDecision.abort) {
              return await abortForLoopGuard('toolRepeat', toolDecision.detail);
            }
          }
        }
      }

      // rate_limit_event: レートリミット情報をキャプチャ
      if (m.type === 'rate_limit_event' && m.rate_limit_info) {
        const info = m.rate_limit_info;
        const pct = info.utilization != null ? Math.round(info.utilization * 100) : null;
        console.log(`[claude/sdk] 📉 Rate limit: type=${info.rateLimitType}, utilization=${pct}%, status=${info.status}`);
        const entry: RateLimitEntry = {
          utilization: info.utilization ?? 0,
          resetsAt: info.resetsAt,
          status: info.status,
        };
        // utilization が null の場合も status は記録する（将来の対応用）
        if (info.rateLimitType === 'five_hour') {
          result.rateLimits = result.rateLimits || {};
          result.rateLimits.fiveHour = entry;
        } else if (info.rateLimitType?.startsWith('seven_day')) {
          result.rateLimits = result.rateLimits || {};
          result.rateLimits.sevenDay = entry;
        }
      }

      // result メッセージ: 使用量データ抽出
      if (m.type === 'result') {
        console.log(`[claude/sdk] ✅ Complete (${m.duration_ms}ms)`);

        // コンテキスト使用量を取得する。
        // 2026-12-02 根治: 従来は m.usage.cache_read_input_tokens を contextWindow で割って
        // 「現在のコンテキスト占有率」として扱っていたが、SDK のドキュメント上 `usage` は
        // 「MAIN AGENT LOOP ONLY、per-turn」＝1ターン内で agentic loop が行った全 API 呼び出しの
        // 合計であり、ウィンドウの現在占有量ではない。ツール呼び出しを繰り返すターンでは
        // 100% を大きく超える値になり（実機で 1171% を観測）、壊れた指標を警告文に出してしまっていた。
        // SDK が公式に提供する `Query.getContextUsage()`（`/context` コマンドと同じ算出ロジック）を
        // 使い、正しいウィンドウ占有率を取得する。`detail:'summary'` は追加のトークン数計算 API を
        // 呼ばず、直近の usage とローカル推定のみで即座に返る（コスト・レイテンシともに無視できる）。
        if (m.usage) {
          try {
            const ctxUsage = await sdkQuery.getContextUsage({ detail: 'summary' });
            result.contextUsage = {
              used: ctxUsage.totalTokens,
              total: ctxUsage.rawMaxTokens,
              percentage: ctxUsage.percentage,
            };
            console.log(`[claude/sdk] ${formatContextUsage(result.contextUsage)}`);
            // #348: persistProjectState===false（一時セッション）なら projectPath 上には書かない
            if (options.persistProjectState !== false) {
              saveContextUsage(projectPath, result.contextUsage, options.agentScopeId).catch(err => {
                console.error(`Failed to save context usage:`, err);
              });
            }
          } catch (err) {
            // 壊れた指標を出すよりは出さない方が安全（#355 のループガード判定が
            // contextUsage.percentage を使わない方針にしているのと同じ考え方）。
            console.warn(`[claude/sdk] getContextUsage() failed, skipping context display:`, (err as Error)?.message);
          }
        }

        // 使用量データ（DB 保存用）
        // Phase 1.4（raw-completion 限定）→ 使用モデル誤判定根治サイクル（2026-12-03）で
        // plan/exec にも展開。`modelUsage` の先頭キー（セッションタイトル生成・サブエージェント・
        // compaction 等の内部呼び出しを誤って拾いうる、raw-completion-mode.ts 冒頭 JSDoc 参照）
        // ではなく `resolveRawUsedModel()` に判定を委譲する（rawMode・非 rawMode とも同じ優先順位:
        // ①テキストを生成した最後の assistant メッセージの model → ②requestedModel と一致する
        // modelUsage キー → ③outputTokens 最大のキー）。
        result.usageData = {
          usage: m.usage,
          modelUsage: m.modelUsage,
          durationMs: m.duration_ms,
          model: resolveRawUsedModel({ lastAssistantModel: lastTextAssistantModel, requestedModel: options.model, modelUsage: m.modelUsage }),
          rateLimits: result.rateLimits,
        };
        console.log(`[claude/sdk] 💾 Usage data captured: duration=${m.duration_ms}ms`);

        // #377: subtype から打ち切り理由を判定する（resumeFailed 判定より必ず前に行う）。
        // error_max_turns は is_error: true として返ってくるため、判定前に resumeFailed へ回すと
        // 「resume 失敗」と誤認され、connection.ts が composeFullPrompt(true) でプロンプト全体を
        // 再実行してしまう（打ち切り報告自体も送られなくなる）。
        const { stopReason, unknownSubtype } = mapResultSubtypeToStopReason(m.subtype, m.is_error);
        if (unknownSubtype) {
          console.log(`[claude/sdk] ⚠️ Unknown SDK result subtype=${String(m.subtype)}`);
        }
        if (stopReason !== 'success') {
          console.log(`[claude/sdk] ⚠️ SDK result subtype=${String(m.subtype)} (maxTurns=${sdkMaxTurns}, turns=${m.num_turns ?? 'unknown'})`);
        }

        // bg-task: この result が「途中 result」なら終端扱いせず読み続ける。
        // (a) バックグラウンド Agent が生きている（モデルが完了待ちで end_turn した result_index=0）
        // (b) resume 直後に Claude Code が孤児タスク通知を合成して出す空 result（num_turns=0・本文なし）
        // どちらも読み続ければ後続の result に本物の応答が来る（sdk-background-tasks.ts 冒頭参照）。
        // 延期中の無音はアイドルタイマーで打ち切る。
        const deferral = decideResultDeferral(
          bgTaskState,
          { isError: !!m.is_error, numTurns: m.num_turns, resultText: typeof m.result === 'string' ? m.result : undefined, fullOutputLength: fullOutput.length },
          bgTaskConfig
        );
        if (deferral.defer) {
          // sdk-prompt-stream: 入力ストリームは buildSdkPromptStream() により release() まで開いたままなので、
          // ここで result を延期して読み続けても CLI への stdin（＝ canUseTool の応答経路）は生きている。
          console.log(`[claude/sdk] ⏳ Intermediate result deferred (reason=${deferral.reason}, result_index=${m.result_index ?? 'n/a'}, pending=[${deferral.pendingTaskIds.join(',')}], deferrals=${bgTaskState.deferrals}/${bgTaskConfig.maxDeferrals}, inputStreamHeldOpen=true)`);
          armBgIdleTimer();
          continue;
        }
        clearBgIdleTimer();

        // resume 失敗検出（#377: max_turns は resume 失敗ではないため除外する）
        if (m.is_error && options.resumeSessionId && stopReason !== 'max_turns') {
          console.log(`[claude/sdk] ⚠️ Result is error with --resume, flagging for retry`);
          result.resumeFailed = true;
        }

        // result は stream-json の終端メッセージ。ここで完了シグナルを送って return する。
        // これにより、result 送出後に SDK ジェネレータが終了せず for await が返ってこない
        // （高コンテキスト時などに発生）場合でも、応答がサーバーへ確実に届く。
        if (result.resumeFailed) {
          // resume 失敗時は完了を送らず retry 経路（connection.ts の composeFullPrompt(true) 再送）に委ねる
          console.log(`[claude/sdk] 🔁 Result flagged resumeFailed → deferring to retry (no completion sent)`);
          return result;
        }
        // #326 Phase2（BUG A 最小修正）: 実際にターンが成功した（出力があり、エラーでもない）瞬間を
        // 「ログイン済み」の直接証拠として即時報告する。resumeFailed を先に弾いているため
        // resume 失敗を健康の証拠にしてしまうことはない。
        if (fullOutput.length > 0 && !m.is_error) {
          reportClaudeAuthOkFromRuntime();
        }
        // #355 Workstream C: ターンが完走したのでここで初めてローテーション判定を行う
        // （最終 onOutput より前、応答内容自体には影響しない）
        await finalizeAutoCompactRotation();
        // raw-completion（rawMode）専用: 連結済み本文を result へ載せる。最終 onOutput は
        // 本文を渡さない仕様（下記の空文字/固定文言）のため、呼び出し元はここでしか
        // 本文を取得できない（Phase 1.1 で判明した空レスポンスバグの根治点）。
        if (options.rawMode) result.rawOutput = fullOutput;
        if (options.taskGate) {
          result.rawOutput = fullOutput;
          if (stopReason === 'success' && !m.is_error) {
            result.taskFinalText = typeof m.result === 'string' ? m.result : fullOutput;
          }
        }
        if (fullOutput.length === 0) {
          onOutput('(No response from AI)', true, result.usageData, result.extractedSessionId, stopReason, result.contextUsage);
        } else {
          onOutput('', true, result.usageData, result.extractedSessionId, stopReason, result.contextUsage);
        }
        completionSent = true;
        console.log(`[claude/sdk] 📨 Completion sent from result handler (fullOutput=${fullOutput.length} chars, stopReason=${stopReason})`);
        return result;
      }
    }
  } catch (err: any) {
    // タスク: 許可外ツール・制限時間の abort は呼び出し元が result から判定する
    if (options.taskGate) {
      console.log(`[claude/sdk] ⏰ task turn ended with error: ${err?.message ?? err}`);
      result.rawOutput = fullOutput;
      if (!sdkAbortController.signal.aborted) {
        onOutput(formatAiErrorMessage(err.message, options.language ?? DEFAULT_CHAT_LANGUAGE), true);
      }
      return result;
    }
    // 2026-09-30: `k`（cancelAiSession()）によるユーザーの意図的な abort()。
    // loopGuardAborted / bgIdleTimedOut と同じ理由で catch の最初に置く（resume 失敗検出への
    // 誤ヒットで同じプロンプトが再送されるのを防ぐ）。fullOutput の有無に関わらず必ず完了シグナルを
    // 送る（従来は fullOutput>0 のとき完了シグナルが一切送られず進捗表示が最大150分残っていた実測バグ）。
    // fullOutput===0 のときも「Error: ...」という失敗風の文言ではなく中立的な表示にする
    // （ユーザーの意図的な操作であり失敗ではないため）。
    if (userCancelRequested.has(sessionId)) {
      userCancelRequested.delete(sessionId);
      console.log(`[claude/sdk] 🛑 user cancel abort() caught (${err?.name ?? err?.message ?? 'unknown'}), finalizing with ${fullOutput.length} chars`);
      if (options.rawMode) result.rawOutput = fullOutput;
      onOutput(fullOutput.length === 0 ? '(Cancelled by user)' : '', true, result.usageData, result.extractedSessionId, 'aborted');
      completionSent = true;
      return result;
    }
    // #355: loop-guard による意図的な abort()（AbortError）は、既存の resume 失敗検出
    // （err.message.includes('session') 等）に誤って一致し resumeFailed=true になると
    // connection.ts が同じプロンプトを再送してループが再開してしまう。
    // そのため catch の最初で必ずこのガードを通す（既存分岐より前）。
    if (loopGuardAborted) {
      console.log(`[claude/sdk] 🛑 loop-guard abort() caught (${err?.name ?? err?.message ?? 'unknown'}), returning discarded result without retry`);
      return result;
    }
    // bg-task: アイドルタイムアウトによる意図的な abort()。手元にある出力で完了扱いにする
    // （resume 失敗判定より前に置く。AbortError を resume 失敗と誤認して再送させないため）。
    if (bgIdleTimedOut) {
      console.log(`[claude/sdk] ⏰ background-task idle abort() caught (${err?.name ?? err?.message ?? 'unknown'}), sending completion with ${fullOutput.length} chars`);
      await finalizeAutoCompactRotation();
      if (options.rawMode) result.rawOutput = fullOutput;
      if (fullOutput.length === 0) {
        onOutput('(No response from AI)', true, result.usageData, result.extractedSessionId, 'success', result.contextUsage);
      } else {
        onOutput('', true, result.usageData, result.extractedSessionId, 'success', result.contextUsage);
      }
      completionSent = true;
      return result;
    }
    console.error(`[claude/sdk] Error:`, err.message);

    // resume 失敗のエラーを検出
    if (options.resumeSessionId && (
      err.message?.includes('resume') ||
      err.message?.includes('session') ||
      err.message?.includes('Prompt is too long')
    )) {
      console.log(`[claude/sdk] ⚠️ SDK error with --resume, flagging for retry`);
      result.resumeFailed = true;
      return result;
    }

    if (fullOutput.length === 0) {
      onOutput(formatAiErrorMessage(err.message, options.language ?? DEFAULT_CHAT_LANGUAGE), true, undefined, result.extractedSessionId);
    }
    return result;
  } finally {
    clearBgIdleTimer();
    // サイクルS1: plan モードのターン終了時にフック到達状況を1行ログする（すべての return 経路
    // ─正常終了・catch・abort─で必ず通る finally に置くことで取り逃しを防ぐ）。
    // 到達 0 件のまま Bash が実行されていたら、ゲートが無言で素通りしている回帰として
    // 強調ログを出す（2026-09-20〜2026-11-12 に実際に起きた故障と同じ形。本件はサーバーへの
    // 通知配線まではせず agent.log 上の可視化に留める。将来 WS 経由の通知に昇格させる場合は
    // 新しいメッセージ型と Approvals 表示の追加が必要になるため別サイクル）。
    if (options.usePlanMode && !options.rawMode) {
      console.log(`🪝 [SDK] PreToolUse gate summary: reached=${planHookReachedCount} denied=${planHookDeniedCount} bashToolUses=${planBashToolUseCount}`);
      if (planBashToolUseCount > 0 && planHookReachedCount === 0) {
        console.error(`🚨 [SDK] PLAN GATE REGRESSION: Bash was used ${planBashToolUseCount} time(s) this turn but PreToolUse hook reached 0 times — the gate is likely being bypassed (see doc/sdk-0.3-migration-findings.md).`);
      }
    }
    // sdk-prompt-stream: 入力ストリームを解放して SDK 側の transport.endInput()（stdin close）を進行させる。
    // ここに到達するのは正常終了・catch・abort のいずれの経路でも必ず通るため、
    // release() 漏れは起きない（release() 自体は冪等）。
    promptStream.release();
    // 上記 release() で通常は CLI プロセスも自然終了するが、二重防御として明示的に close() する
    // （既に終了済みの query に対する close() が例外を投げても、ターン結果には影響させない）。
    try {
      sdkQuery.close();
    } catch (closeErr: any) {
      console.log(`[claude/sdk] query.close() after release (likely already closed): ${closeErr?.message ?? closeErr}`);
    }
    // #355: このセッションの abort ハンドルをレジストリから除去する。
    // 同一性ガード（===）で後続ターンの新しい controller を誤って消さないようにする。
    if (activeSdkAborts.get(sessionId) === sdkAbortController) {
      activeSdkAborts.delete(sessionId);
    }
    // 2026-09-30: catch 内の分岐に到達しなかった経路（result ハンドラが先に completionSent=true に
    // した後で abort() が呼ばれた等の稀なレース）でも、次ターンに誤って持ち越されないよう必ず消す
    // （残存すると次ターンの無関係なエラーを「ユーザーキャンセル」と誤判定してしまう）。
    userCancelRequested.delete(sessionId);
    // サイクル SB-1a-2: Sandbox 実行の中継プロキシのリースを解放する（正常終了・catch・abort の
    // いずれの経路でも必ず通る finally に置き、取り逃しを防ぐ）。
    if (sandboxLaunch) {
      await sandboxLaunch.dispose();
    }
  }

  // 完了シグナル送信（フォールバック）
  // 通常は result ハンドラ内で送信済み（completionSent=true）。
  // ここに来るのは稀に result メッセージが来ずループが自然終了したケースのみ。
  if (!completionSent) {
    // #355 Workstream C: result メッセージが来なかった稀なケースでもローテーション判定は行う
    await finalizeAutoCompactRotation();
    // raw-completion（rawMode）専用: 自然終了フォールバック経路でも本文を result へ載せる
    // （理由は上の result ハンドラと同じ。#325 の踏襲でこちらも stopReason は 'success' 扱い）。
    if (options.rawMode) result.rawOutput = fullOutput;
    if (fullOutput.length === 0) {
      onOutput('(No response from AI)', true, result.usageData, result.extractedSessionId);
    } else {
      onOutput('', true, result.usageData, result.extractedSessionId);
    }
  }

  return result;
}

/**
 * 端末インタフェースモード経由で Claude を実行する
 * Agent SDK の代わりに PTY で `claude --continue` を都度起動する
 *
 * Phase 1 では tool 承認は CLI の --dangerously-skip-permissions に委ねる。
 * 自動承認 OFF の場合は CLI が承認プロンプトを出すが、端末モードでは
 * 即座に "いいえ" を送信する（Phase 3 で WS 承認カード連動に拡張予定）
 */
async function sendPromptToTerminalClaude(
  sessionId: string,
  prompt: string,
  projectPath: string,
  onOutput: OutputCallback,
  options: SendPromptOptions
): Promise<AiRunResult> {
  const result: AiRunResult = {};
  const startTs = Date.now();

  let claudeCommand: string;
  try {
    claudeCommand = resolveClaudePath();
  } catch (err) {
    const msg = (err as Error).message;
    console.error(`❌ [terminal-mode] claude path resolution failed: ${msg}`);
    onOutput(`Error: ${msg}`, true);
    return result;
  }

  // 端末モード本体（node-pty / @xterm/headless）を遅延ロード。
  // node-pty のネイティブビルド欠落時はここで明確なエラーを返す
  let runTerminalClaude: TerminalRunnerModule['runTerminalClaude'];
  try {
    const mod = await loadTerminalRunner();
    runTerminalClaude = mod.runTerminalClaude;
  } catch (err) {
    const msg = (err as Error).message;
    console.error(`❌ [terminal-mode] terminal-runner load failed: ${msg}`);
    onOutput(
      `Error: 端末インタフェースモードの起動に失敗しました。\n` +
      `node-pty のネイティブモジュールが見つからない可能性があります。\n` +
      `Agent ホストで以下を実行してください:\n` +
      `  cd ~/.devrelay/agent && pnpm rebuild node-pty\n` +
      `詳細: ${msg}`,
      true,
    );
    return result;
  }

  // approveAllMode: server-side skipPermissions または「以降すべて許可」が立っていれば真
  // セッション内で動的に変化するため、起動時の値をスナップショットとして使う
  const approveAllMode = !!(options.skipPermissions || isApproveAllMode(sessionId));

  // SDK が保存した Claude セッション ID を読み込んで CLI の `--resume` で復元する
  // SDK と CLI は `~/.claude/projects/<hash>/sessions/<id>.jsonl` を共有しているので互換
  // resume 優先順位（core#336, SDK 経路と統一）:
  //   1. options.resumeSessionId 指定あり（サーバーからの明示 resume 指定。approve_implementation の
  //      exec 等）→ その ID を resume。forceNewSession は無視し、スコープ内ファイルも読まない
  //   2. 指定なし + forceNewSession (MCP submit) → 常に新規（前回文脈の汚染防止）
  //   3. 指定なし + exec モード → 常に resume（前回の plan/exec を継続）
  //   4. 指定なし + plan モード → 前回も plan なら resume（会話継続）、前回が exec なら新規（#238 暴走防止）
  let resumeSessionId: string | undefined;
  const ptyResumeDecision = decideResume({
    explicitResumeSessionId: options.resumeSessionId,
    forceNewSession: options.forceNewSession,
  });
  if (ptyResumeDecision.source === 'explicit') {
    resumeSessionId = ptyResumeDecision.resumeSessionId;
    console.log(`🔄 [terminal-mode] explicit resume (from server): ${resumeSessionId!.slice(0, 8)}...`);
  } else if (ptyResumeDecision.source === 'none') {
    resumeSessionId = undefined;
    console.log(`🆕 [terminal-mode] forceNewSession: starting fresh (MCP submit)`);
  } else if (options.usePlanMode) {
    const meta = await loadSessionMeta(projectPath, options.agentScopeId);
    if (meta && meta.mode === 'plan') {
      resumeSessionId = meta.sessionId;
      console.log(`🔄 [terminal-mode] plan→plan resume: ${resumeSessionId.slice(0, 8)}...`);
    } else {
      resumeSessionId = undefined;
      console.log(`🆕 [terminal-mode] ${meta ? 'exec→plan' : 'no previous session'}: starting fresh`);
    }
  } else {
    resumeSessionId = await loadClaudeSessionId(projectPath, options.agentScopeId) || undefined;
  }

  // core#383: resume しない場合は必ず新規セッション ID を事前採番し `--session-id` で渡す。
  // これにより完了報告で aiSessionId を確実にエコーバックでき、MCP approve_implementation が
  // 参照する Session.planAiSessionId を保存できるようになる（端末モード PTY 経路の従来の穴）。
  // resumeSessionId と newSessionId は排他（terminal-runner.ts の argv 構築で強制）。
  // legacyCliSessionIdUnsupported が立っている場合は --session-id 自体を渡さない
  // （旧 CLI フォールバック。scrape ベースの旧来経路に戻す）。
  const newSessionId: string | undefined = (resumeSessionId || legacyCliSessionIdUnsupported) ? undefined : crypto.randomUUID();

  // 診断ログ: WebUI トグルとの食い違いを調査するため、判定根拠を出力する
  console.log(`🖥️ [terminal-mode] permissions state: options.skipPermissions=${!!options.skipPermissions}, isApproveAllMode()=${isApproveAllMode(sessionId)}, computed approveAllMode=${approveAllMode}, resumeSessionId=${resumeSessionId ? resumeSessionId.slice(0, 8) + '...' : '(none)'}, newSessionId=${newSessionId ? newSessionId.slice(0, 8) + '...' : '(none)'}`);

  // 起動メッセージ（仕様書 §2.2.2）
  // 実際に渡される args を表示することで、approveAllMode / resumeSessionId の有無が WebUI から確認できる
  // terminal-runner.ts の args 構築ロジックと一致させること
  const previewArgs: string[] = [];
  if (approveAllMode) previewArgs.push('--dangerously-skip-permissions');
  if (resumeSessionId) previewArgs.push('--resume', resumeSessionId.slice(0, 8) + '...');
  else if (newSessionId) previewArgs.push('--session-id', newSessionId.slice(0, 8) + '...');
  const argsDisplay = previewArgs.length > 0 ? ` ${previewArgs.join(' ')}` : '';
  onOutput(`🖥️ 端末インタフェースを起動中...\n  → ${claudeCommand}${argsDisplay}\n`, false);

  // onChoiceRequest ファクトリ: リトライ時にも同じコールバックを使い回す
  // 端末モードの choice prompt は全て QuestionCard で表示する（AskUserQuestion・trust folder・resume 等）
  const choiceRequestTimes = new Map<string, number>(); // requestId → timestamp（応答時間計測用）
  const makeChoiceHandler = options.onToolApprovalRequest ? (req: { requestId: string; question: string; options: string[]; respond: (optionIndex: number) => void }) => {
    // resolver と options を登録（resolveToolApproval で選択ラベル→index 逆引きに使う）
    terminalApprovalResolvers.set(req.requestId, { respond: req.respond, options: req.options });
    choiceRequestTimes.set(req.requestId, Date.now());
    console.log(`⏱️ [APPROVAL] choice detected at ${new Date().toISOString()}: "${req.question.substring(0, 60)}" (${req.options.length} options, requestId=${req.requestId.substring(0, 8)})`);
    // QuestionCard 互換フォーマットで WS 送信（isQuestion: true で QuestionCard を使う）
    options.onToolApprovalRequest!({
      requestId: req.requestId,
      toolName: 'Claude CLI Prompt',
      toolInput: {
        // QuestionCard は questions 配列を期待する（SDK の AskUserQuestion と同じ形式）
        questions: [{
          question: req.question,
          options: req.options.map(o => ({ label: o })),
        }],
      },
      title: req.question.slice(0, 100),
      description: req.options.map((o, i) => `${i + 1}. ${o}`).join('\n'),
      isQuestion: true,
    });
  } : undefined;

  // AI 画面解析コールバック: Server 経由で Claude Haiku を呼ぶ
  const makeScreenAnalyzer = options.onScreenAnalyzeRequest
    ? async (screenText: string, context: string): Promise<ScreenAnalysis | null> => {
        return options.onScreenAnalyzeRequest!(screenText, context, sessionId);
      }
    : undefined;

  // 応答要約コールバック: Server 経由で Haiku に要約させる
  const makeResponseSummarizer = options.onResponseSummarizeRequest
    ? async (assistantText: string): Promise<string> => {
        return options.onResponseSummarizeRequest!(assistantText, sessionId);
      }
    : undefined;

  try {
    let runResult = await runTerminalClaude({
      projectPath,
      prompt,
      approveAllMode,
      disableAsk: !!options.disableAsk,
      claudeCommand,
      sessionId,
      resumeSessionId: resumeSessionId || undefined,
      newSessionId,
      onOutput: (chunk) => onOutput(chunk, false),
      onChoiceRequest: makeChoiceHandler,
      onScreenAnalyze: makeScreenAnalyzer,
      onResponseSummarize: makeResponseSummarizer,
      sessionMode: options.usePlanMode ? 'plan' : 'exec',
      agentScopeId: options.agentScopeId,
      // サイクルG（G-6）: isolated/legacy の一時セッションは所有者の claude-session-id を書かない。
      persistProjectState: options.persistProjectState,
    });

    // プロンプト未送信のまま早期 exit した場合のフォールバック（1 回のみリトライ）:
    // - trust prompt 回答後に Claude CLI が exit(1) するケース（#237: 新規プロジェクトで頻発）
    // - --resume のセッション ID が壊れていて起動失敗するケース（#236）
    // リトライ時は trust 保存済み / --resume なしで起動するため正常起動する
    const earlyExitMs = 30_000; // 30 秒以内に終了 = 早期 exit と判定
    if (!runResult.promptSent && !runResult.timedOut && !runResult.cancelledByAskDisable
        && runResult.durationMs < earlyExitMs) {
      const reason = resumeSessionId ? 'early exit with --resume' : 'early exit during startup';
      console.warn(`⚠️ [terminal-mode] ${reason} (${runResult.durationMs}ms, promptSent=false) → retrying without --resume`);
      // --resume のセッション ID があればクリア（壊れている可能性）。
      // サイクルG（G-5 相当）: isolated/legacy の一時セッションは所有者の claude-session-id を削除しない
      // （既存の他の clearClaudeSessionId 呼び出しと同じガードを揃える）。
      if (resumeSessionId && options.persistProjectState !== false) {
        await clearClaudeSessionId(projectPath, options.agentScopeId);
      }
      onOutput(`\n⚠️ Claude CLI が起動中に終了しました。リトライします...\n`, false);

      // core#383: 起動失敗が「旧 CLI が --session-id / --fork-session フラグ自体を拒否した」
      // ことに起因するかを画面出力から判定する。該当する場合はプロセス内フラグを立てて
      // 以後の全ターン（このリトライ含む）で --session-id を渡さない legacy 経路
      // （scrape ベースのセッション ID 取得）に自動フォールバックする。
      if (newSessionId && !legacyCliSessionIdUnsupported) {
        const failureKind = classifyTerminalStartupFailure(runResult.finalOutput);
        if (failureKind === 'legacy-session-id-unsupported') {
          legacyCliSessionIdUnsupported = true;
          console.warn(`⚠️ [terminal-mode] legacy Claude CLI detected (--session-id unsupported) → falling back to scrape-based session id for this and future turns`);
        }
      }
      // core#383: リトライは（legacy フォールバック中でなければ）常に新しい UUID を採番する。
      // Claude CLI は既存 ID の再指定を「Session ID ... is already in use.」で拒否するため、
      // 1 回目の spawn が JSONL を作りかけていた場合に同じ ID を使い回すと即座に失敗する
      const retrySessionId = legacyCliSessionIdUnsupported ? undefined : crypto.randomUUID();
      onOutput(`🖥️ 端末インタフェースを起動中...\n  → ${claudeCommand}${approveAllMode ? ' --dangerously-skip-permissions' : ''}\n`, false);

      runResult = await runTerminalClaude({
        projectPath,
        prompt,
        approveAllMode,
        disableAsk: !!options.disableAsk,
        claudeCommand,
        sessionId,
        resumeSessionId: undefined, // リトライは常に --resume なし
        newSessionId: retrySessionId,
        onOutput: (chunk) => onOutput(chunk, false),
        onChoiceRequest: makeChoiceHandler,
        onScreenAnalyze: makeScreenAnalyzer,
        onResponseSummarize: makeResponseSummarizer,
        sessionMode: options.usePlanMode ? 'plan' : 'exec',
        // core#383: リトライ spawn に agentScopeId が抜けていたバグを修正。
        // 抜けたままだと非スコープの `.devrelay/` にセッション状態が書かれ、
        // MCP submission スコープ（core#336）の分離が破られる。
        agentScopeId: options.agentScopeId,
        // サイクルG（G-6）: 1 回目の spawn と同じガードをリトライにも揃える。
        persistProjectState: options.persistProjectState,
      });
    }

    if (runResult.cancelledByAskDisable) {
      onOutput(
        `\n⚠️ AskUserQuestion が出たため、Ask 無効設定により中断しました。\n（実行時間: ${(runResult.durationMs / 1000).toFixed(1)} 秒）`,
        true,
        runResult.usageData,  // JSONL から集計した usageData を伝搬
        runResult.aiSessionId,  // core#383: SDK 経路のエラー時も extractedSessionId を送る前例に合わせる
      );
      return result;
    }

    const durationStr = (runResult.durationMs / 1000).toFixed(1);
    const suffix = runResult.timedOut
      ? `\n⚠️ アイドルタイムアウト（10 分無音）により終了しました。（実行時間: ${durationStr} 秒）`
      : !runResult.promptSent
      ? `\n❌ Claude CLI が起動できませんでした。（実行時間: ${durationStr} 秒）\nこのフォルダで claude コマンドを直接実行して動作を確認してください。\nログ: logs/terminal-${sessionId}.log`
      : (runResult.exitCode != null && runResult.exitCode !== 0)
      ? `\n⚠️ Claude CLI がクラッシュしました (exit code ${runResult.exitCode})。（実行時間: ${durationStr} 秒）\nログ: logs/terminal-${sessionId}.log`
      : `\n✅ 完了。セッションを終了しました。（実行時間: ${durationStr} 秒）`;

    onOutput(suffix, true, runResult.usageData, runResult.aiSessionId);  // JSONL から集計した usageData を伝搬 + core#383: aiSessionId エコーバック
  } catch (err) {
    const msg = (err as Error).message;
    console.error(`❌ [terminal-mode] runTerminalClaude failed: ${msg}`);
    onOutput(`\nError: ${msg}`, true, { durationMs: Date.now() - startTs });
  }

  return result;
}

/**
 * サイクル3.1 (C1): `sendPromptToAi()` の実行中 AI ターン台帳つきラッパ。
 * 実装本体は `sendPromptToAiImpl()`（直後の関数）に移した。SDK / PTY(terminalMode) /
 * Devin・Codex・Gemini の spawn 経路・rawMode が全てこの 1 関数を通るため、ここが唯一の
 * チョークポイントになる（内部の fallback 再帰呼び出し・`connection.ts` の各呼び出し元を含む）。
 * `try/finally` で確実に解除する（内部実装がどこで return しても、この関数が返す Promise が
 * 実際に解決/拒否された時点で解除される。内部実装が持つ複数の早期 return・ネストした
 * `new Promise(...)` に手を入れず安全に計測するため、内部実装を直接 try/finally で包むのではなく、
 * この薄いラッパで `await` してから解除する設計にしている）。
 */
export async function sendPromptToAi(
  sessionId: string,
  prompt: string,
  projectPath: string,
  aiTool: AiTool,
  claudeSessionId: string,
  config: AgentConfig,
  onOutput: OutputCallback,
  options: SendPromptOptions = {}
): Promise<AiRunResult> {
  inFlightAiTurnStartedAt.set(sessionId, Date.now());
  try {
    return await sendPromptToAiImpl(sessionId, prompt, projectPath, aiTool, claudeSessionId, config, onOutput, options);
  } finally {
    inFlightAiTurnStartedAt.delete(sessionId);
  }
}

async function sendPromptToAiImpl(
  sessionId: string,
  prompt: string,
  projectPath: string,
  aiTool: AiTool,
  claudeSessionId: string,
  config: AgentConfig,
  onOutput: OutputCallback,
  options: SendPromptOptions = {}
): Promise<AiRunResult> {
  console.log(`📝 Sending prompt to ${aiTool}: ${prompt.substring(0, 50)}...`);

  // #316: チャット表示言語が 'en' の場合のみ、AI への指示文言語（日本語のまま）はそのままに
  // 「ユーザーへの返答は英語で」という指示を末尾に追加する。
  // 'ja'（既定）の場合は何も付与せず、既存挙動を完全に維持する（回帰リスクを避けるため）。
  // raw-completion（rawMode）: DevRelay 側の指示文を一切混入させない契約のためスキップする。
  // タスク（定期実行）は許可ツールのゲートがある claude SDK 経路でしか動かさない（差し替えもしない）
  if (options.taskGate && (aiTool !== 'claude' || options.terminalMode || options.rawMode)) {
    onOutput(`Error: task run requires claude (aiTool=${aiTool}, terminalMode=${!!options.terminalMode})`, true);
    return {};
  }

  if (!options.rawMode && options.language === 'en') {
    prompt = `${prompt}\n\n---\nIMPORTANT: Respond to the user in English from now on, regardless of the language used in any instructions above.`;
  }

  // サイクル SB-1a-2: Sandbox 実行の単一判定点（端末モード/SDK/非 claude の spawn 経路の
  // いずれより前。claude 以外のツールが選ばれた対象プロジェクトも拒否できるようにするため）。
  // `sandbox.projects` は呼び出し元から引き回さず、判定のたびに `config.yaml` を読み直す
  // （人間の追加指示 2026-11-23: `u` はビルド成果物の鮮度ゲートで「変更が無ければ再起動しない」
  // ことがあり、起動時にキャッシュされた `AgentConfig` をそのまま使うと設定変更が反映されない
  // まま古い判定が続く恐れがあるため）。対象外（既定）のときは I/O 1 回（config.yaml 読み直し）
  // 以外、既存処理に一切影響しない。
  let sandboxLaunch: SandboxLaunch | undefined;
  {
    const freshSandboxSettings = (await loadAgentConfigFresh()).sandbox;
    const sandboxTarget = decideSandboxTarget({
      configuredProjects: freshSandboxSettings?.projects,
      projectPath,
      platform: process.platform,
      // サイクルSB-1b: サーバーが Project.sandboxEnabled として伝えた値（OR 合成。手元で OFF にはできない）
      serverEnabled: getServerSandboxEnabled(sessionId),
    });
    if (sandboxTarget.kind !== 'not-target') {
      const gate = decideSandboxTurnEligibility({
        targetUndecidable: sandboxTarget.kind === 'undecidable',
        disabledBySwitch: isSandboxDisabledBySwitch(),
        platform: process.platform,
        effectiveAiTool: aiTool,
        terminalMode: !!options.terminalMode,
        rawMode: !!options.rawMode,
        isEphemeralSession: isEphemeralSession(sessionId),
        crossAskScope: !!options.crossAskScope,
        handoverTurn: !!options.handoverTurn,
      });
      if (!gate.allowed) {
        onOutput(buildSandboxDenialMessage(gate.reason, buildRuntimeSandboxDenialContext(projectPath)), true);
        return {};
      }
      const launch = await prepareSandboxLaunch({
        sessionId,
        projectPath,
        sandboxSettings: freshSandboxSettings,
        upstreamProxyUrl: config.proxy?.url,
        onOutput,
      });
      if (!launch) {
        // 拒否理由は prepareSandboxLaunch() 内で onOutput 済み。制限なしで実行しない。
        return {};
      }
      sandboxLaunch = launch;
    }
  }

  // サイクルP1: runner 起動直前の唯一のチョークポイント（PTY/SDK 両分岐より前）。
  // provider 判定は共通層の表で行うため、ai-runner は provider を一切知らない。
  // 失敗・timeout しても起動をブロックしない（例外を投げない設計、reconcileForRunner 内で担保）。
  // raw-completion（rawMode）: 最大 3 分の prelaunch ブロック（PRELAUNCH_WAIT_MS）は
  // 180 秒の raw タイムアウト予算を構造的に超えるためスキップする（実装プラン D2）。
  if (!options.rawMode) {
    await reconcileForRunner(aiTool, projectPath);
  }

  // 端末インタフェースモード（PTY 経由で claude --continue 起動）
  // aiTool が claude かつ terminalMode フラグが立っている場合のみ分岐
  // （sandboxLaunch は上記ゲートで terminalMode なら拒否済みのため、ここでは常に undefined）
  if (aiTool === 'claude' && options.terminalMode) {
    return sendPromptToTerminalClaude(sessionId, prompt, projectPath, onOutput, options);
  }

  // Claude は Agent SDK を使用（spawn の代わり）
  if (aiTool === 'claude') {
    return sendPromptToAiSdk(sessionId, prompt, projectPath, claudeSessionId, config, onOutput, options, sandboxLaunch);
  }

  const command = getAiCommand(aiTool, config);
  if (!command) {
    onOutput(`Error: AI tool not configured: ${aiTool}`, true);
    return {};
  }

  const result: AiRunResult = {};
  let proc;
  // opencode CLI 統合サイクル（2026-12-02）: resume したセッション ID を関数スコープで記録
  // （close ハンドラから参照して resume 空振り検出に使う。devinResumedSessionId と同じ理由）
  let opencodeResumedSessionId: string | null = null;
  // opencode: NDJSON から確定したセッション ID（全イベント行の sessionID から取得。最初に見えた1件を採用）
  let opencodeExtractedSessionId: string | null = null;
  // opencode: 1ターンで複数回出うる step_finish の usage/cost を加算する累計（実機確認済み）
  let opencodeUsageTotals: OpencodeUsageTotals = OPENCODE_USAGE_ZERO;
  // 料金可視化サイクル: Devin の durationMs 算出用にターン開始時刻を関数スコープで記録する。
  // 既存の `devinStartTime`（heartbeat 用）は `if (aiTool === 'devin') { ... }` ブロック内の
  // ローカル変数で close ハンドラから参照できないため、別名でここに置く（durationMs 専用）。
  const devinTurnStartedAt = Date.now();
  // Devin: -r で resume したセッション ID を関数スコープで記録（close ハンドラから参照して空振り検出に使う）
  let devinResumedSessionId: string | null = null;
  // Devin のスレッド跨ぎ文脈汚染サイクル: 新規セッションのターンのみ、spawn 直前に
  // 当該プロジェクトのセッション ID 一覧をスナップショットしておく（close 後との差分で
  // 「今回新しく現れた ID」を特定するため）。resume ターンでは null のまま使わない。
  let devinSessionIdsBeforeSpawn: string[] | null = null;
  // このサイクル: 今回のターンで使った Devin モデルを関数スコープで記録（close ハンドラから
  // 参照してセッション保存時にモデルも一緒に保存するため。devinResumedSessionId と同じ理由）
  let devinCurrentModelForResume = '';
  // #368 Phase2a: このターンで実際に Devin へ渡したパーミッションモード（未指定なら null）。次ターンの resume 一致判定に使う。
  let devinEffectivePermissionMode: string | null = null;
  // #276: Devin の途中経過表示用。--export の ATIF ファイルパス（対応版のみ設定）と進捗タイマー群を
  // 関数スコープに置き、close/error ハンドラから停止・後始末できるようにする。
  let devinExportPath: string | null = null;
  let devinHeartbeatTimer: ReturnType<typeof setInterval> | null = null;
  let devinExportPollTimer: ReturnType<typeof setInterval> | null = null;
  let devinExportReadPos = 0; // ATIF ファイルの読み取り済みバイト位置
  // #277: Devin 課金暴走抑止（実行時間 / ステップ数の上限で SIGTERM 停止）
  let devinLimitTimer: ReturnType<typeof setTimeout> | null = null;
  let devinRuntimeLimitHit = false; // 実行時間上限で kill したか
  let devinStepLimitHit = false;    // ステップ数上限で kill したか
  let devinStepCount = 0;           // ATIF ステップ数カウンタ
  const devinMaxRuntimeMin = config.aiTools.devin?.maxRuntimeMinutes ?? 60; // 0=無制限（2026-11-20: 既定 30→60分に変更、ユーザー指示。過去: 15→30分）
  const devinMaxSteps = config.aiTools.devin?.maxSteps ?? 0;                 // 0=無効
  // #281: Devin の作業中ファイル変更ウォッチ（「内部で何をしているか」のライブ表示）。
  // ATIF は turn 終了時にしか書かれずライブ tail 不可のため、ファイル操作を監視して補完する。
  let devinFsWatcher: fs.FSWatcher | null = null;
  const devinReportedFiles = new Map<string, number>(); // ファイル名 → 最終通知時刻（スロットル用）
  // 欠陥2対策: ターンあたりのファイル変更通知件数の上限（既定20、DEVRELAY_DEVIN_FILEWATCH_MAX で上書き可）。
  // SVN/Mercurial 等の作業コピーで大量ファイルが同時変更された際に無制限にチャットへ流れ込むのを防ぐ。
  const devinFileWatchMaxEnv = Number(process.env.DEVRELAY_DEVIN_FILEWATCH_MAX);
  const devinFileWatchMax = Number.isFinite(devinFileWatchMaxEnv) && devinFileWatchMaxEnv > 0
    ? devinFileWatchMaxEnv
    : DEFAULT_FILE_WATCH_NOTICE_LIMIT;
  let devinFileWatchCount = 0;
  let devinFileWatchLimitNotified = false; // 上限到達を1回だけ通知するためのガード（#325 静かなフォールバック禁止）
  // #281: 完了時に ATIF から作る「実行ステップまとめ」。最終回答の末尾に添付する。
  let devinStepSummary = '';
  // Devin モデル選択サイクル・サイクル B（変更5）: ATIF から読み取った実モデル名（close ハンドラで代入）。
  // devinCurrentModelForResume と同じ理由で関数スコープの let（block 内 const にすると
  // close ハンドラから参照できず TS2304 になる、サイクル A の S0 で踏んだ落とし穴）。
  let devinAtifModelName: string | null = null;
  let devinAtifModelId: string | null = null;
  // 2026-10-08 新設: ATIF が steps/final_metrics を欠いた簡易形式だったか（= modelId も usage も
  // 取れず modelName のみ取れた状態）。devinAtifModelName と同じ理由で関数スコープの let。
  let devinAtifDegraded = false;
  // 欠陥1対策（プランモード無言終了検知）: ATIF の最後のステップがツール呼び出しで終わっている
  // （＝そのあと AI のテキスト応答が無い）かどうか。devinCurrentModelForResume と同じ理由で
  // 関数スコープの let（block 内 const にすると close ハンドラから参照できず TS2304 になる）。
  let devinAtifEndedWithoutAnswer = false;
  // #364 Phase1（1-A-3）: `devinAtifEndedWithoutAnswer` が true のときの、最後のステップの
  // observation 抜粋（300文字）。同上の理由で関数スコープの let。
  let devinAtifRejectionEvidence: string | null = null;
  // #368 Phase1-3: ATIF の各エントリに chisel/tool_failure 等の「拒否」マーカーが付与されている場合に
  // 実際に拒否されたコマンド文字列を抜き出したもの（extractBlockedCommands()）。同上の理由で
  // 関数スコープの let。空配列＝拒否コマンドを特定できなかった（rejectionEvidence 等にフォールバック）。
  let devinAtifBlockedCommands: string[] = [];
  // #365: ATIF の累計ステップ数（今回ターン終了時点）。次ターンのオフセットとして保存するため
  // close ハンドラの外（session-store 保存箇所）まで持ち越す必要があり、同上の理由で関数スコープの let。
  let devinAtifTotalSteps = 0;
  // #365: 今回のターン開始時点でのオフセット（前ターン終了時点の累計ステップ数）。
  // devin プロセスを起動する前に読み込んでおき、close ハンドラでの digest 読み取りに渡す。
  let devinAtifStepOffsetAtStart = 0;
  // Usage 累計補正サイクル: 前ターン終了時点の ATIF 累計使用量（差分の基準）と、今回ターン終了時点の累計
  // （次ターンの基準として step offset と一緒に保存する）。どちらも取れなければ null。
  let devinAtifUsageOffsetAtStart: import('./devin-atif.js').AtifUsageTotals | null = null;
  let devinAtifCumulativeUsage: import('./devin-atif.js').AtifUsageTotals | null = null;
  // #282: CHISEL_LOG_STDERR=1 で stderr に流れる devin 内部ログの分類用
  let devinToolRejectedInLog = false;   // ログ形式で検出したツール拒否（#274 検出の置き換え）
  let devinStderrLineBuffer = '';       // stderr の行バッファ（改行区切り処理の残り）
  let devinLastLogLevel = '';           // 継続行（"Caused by:" 等）の帰属判定用
  const devinLogReported = new Map<string, number>(); // 同一メッセージ10秒スロットル

  // #308: Codex CLI 用の状態（関数スコープに置き、stdout/close ハンドラから参照する）
  let codexResumedThreadId: string | null = null; // resume 起動時に渡した thread_id（空振り検出用）
  let codexThreadId: string | null = null;          // thread.started で取得した現在のスレッド ID
  let codexHeartbeatTimer: ReturnType<typeof setInterval> | null = null;
  const codexProgressReported = new Map<string, number>(); // 同一進捗メッセージ10秒スロットル
  let codexTurnFailed = false;      // turn.failed イベントを受信したか
  let codexTurnFailedMessage = '';  // turn.failed の error.message

  // opencode CLI 統合サイクル（2026-12-02）: opencode 用の状態（関数スコープ）
  let opencodeHeartbeatTimer: ReturnType<typeof setInterval> | null = null;
  const opencodeProgressReported = new Map<string, number>(); // 同一進捗メッセージ10秒スロットル
  let opencodeModelForUsage = 'opencode'; // usageData.model に入れる値（spawn 時に確定）
  let opencodeErrorMessage = '';          // type:"error" イベントの message（close ハンドラで使用）
  let opencodeSawText = false;            // 空でない text イベントを受けたか（エラー時の扱いの判定用）

  // 2026-10-27 サイクル2（plan→exec resume）: Gemini CLI 用のセッション状態（close ハンドラから参照する）。
  // このターンで実際に `--session-id` / `--resume` に渡した ID を保持し、close ハンドラで
  // `resolveGeminiAiSessionId()` に渡して `result.extractedSessionId` を確定する。
  let geminiSessionIdUsed: string | undefined;
  let geminiResumedSessionId: string | undefined;

  // ---- 今サイクル: ターン終了の単一関門 + kill エスカレーション状態 ----
  // 孫プロセス（Gradle/Kotlin デーモン等）がパイプを握ったまま devin.exe が終了すると
  // 'close' が永久に来ず、ターンが確定しない（実測: 92分ハング）。'exit' を独立に観測し、
  // 猶予後に自分側の stdio を destroy して自然な 'close' を誘発、それでも来なければ合成する。
  // 385行ある close ハンドラ本体はリファクタせず、先頭のラッチ（turnEnded）で二重実行だけ防ぐ。
  let turnEnded = false;      // close ハンドラ本体を二度と走らせないためのラッチ
  let killRequested = false;  // kill を要求したか（ハートビート抑止に使う）
  let processExited = false;  // 'exit' を受信したか
  let forcedFinalize = false; // 停まらないまま強制確定したか（孤児警告・execSync スキップに使う）
  let killStage: KillStage | null = null;
  let exitFlushTimer: ReturnType<typeof setTimeout> | null = null;
  let syntheticCloseTimer: ReturnType<typeof setTimeout> | null = null;
  let killForceTimer: ReturnType<typeof setTimeout> | null = null;
  let killGiveUpTimer: ReturnType<typeof setTimeout> | null = null;
  const killTimings = resolveKillTimings(process.env);

  /** config.proxy がある場合、AI プロセスにもプロキシ環境変数を注入 */
  const proxyEnv: Record<string, string> = {};
  if (config.proxy?.url) {
    const proxyUrl = config.proxy.url;
    proxyEnv.HTTP_PROXY = proxyUrl;
    proxyEnv.HTTPS_PROXY = proxyUrl;
    proxyEnv.http_proxy = proxyUrl;
    proxyEnv.https_proxy = proxyUrl;
    // noProxy があれば AI CLI 側にも引き渡す（社内 Server は直結、外部 API はプロキシ経由）
    if (config.proxy.noProxy?.length) {
      proxyEnv.NO_PROXY = toNoProxyEnvValue(config.proxy.noProxy);
      proxyEnv.no_proxy = proxyEnv.NO_PROXY;
    }
  }

  if (aiTool === 'gemini') {
    // Use stdin to pass prompt (same as Claude) to avoid shell interpretation issues
    const geminiCaps = probeGeminiCapabilities(command);
    // 2026-10-26: exec ターンのみシェル実行を自動承認する（従来は plan/exec とも auto_edit 固定で、
    // 非対話起動では run_shell_command の確認プロンプトに誰も答えられず exec が機能していなかった）。
    // キルスイッチ DEVRELAY_GEMINI_YOLO=0 で従来挙動（常に auto_edit）に戻せる。
    // 2026-10-27: 承認モード関連 argv の決定自体は `buildGeminiApprovalArgs()`（純粋関数、テスト済み）に
    // 委譲する。plan ターンでも probe 結果を必ず見るようになった点が今回の修正（事故ケースの根治）。
    const geminiYoloEnabled = process.env.DEVRELAY_GEMINI_YOLO !== '0';
    const { args: approvalArgs, degraded } = buildGeminiApprovalArgs(geminiCaps, {
      usePlanMode: !!options.usePlanMode,
      yoloEnabled: geminiYoloEnabled,
      droppedFlags: options.geminiDroppedFlags,
    });
    const args: string[] = [...approvalArgs];
    // #325 静かなフォールバック禁止: 希望どおりに動けなかった場合は理由ごとに 1 回だけ知らせる
    if (degraded !== 'none' && !geminiDegradeWarned.has(degraded)) {
      geminiDegradeWarned.add(degraded);
      const lang = options.language ?? DEFAULT_CHAT_LANGUAGE;
      if (degraded === 'execAutoEdit') {
        onOutput(`${tChat(lang, 'gemini.yoloUnsupported')}\n`, false);
      } else if (degraded === 'execNoFlag' || degraded === 'planNoFlag') {
        // probe 自体が失敗していた場合は原因が異なるため文言を分ける
        onOutput(`${tChat(lang, geminiProbeFailed ? 'gemini.probeFailed' : 'gemini.approvalModeUnsupported')}\n`, false);
      }
      // 'execYoloFlag'（旧 --yolo へのフォールバック）は正常劣化のため警告しない
    }
    // #309: plan/exec モデル分離。旧 CLI で `--model` 非対応の場合は引数を付けずデフォルトへ劣化させる。
    const geminiModel = safeModelArg(options.model);
    if (geminiModel && geminiCaps.model) {
      args.push('-m', geminiModel);
    }

    // 2026-10-27 サイクル2（plan→exec resume）: `--resume` / `--session-id` の argv を決定する。
    // D1: 新規セッション採番は MCP plan ターン（`options.turnId` がある場合）のみ行う。
    //   → chat ターン（turnId 無し）は argv が従来と 1 バイトも変わらない。
    // D2: resume は `options.resumeSource === 'explicit'`（サーバーが approve_implementation 等で
    //   明示指定した ID）のときのみ使う。`'stored'`（チャット前ターンの保存 ID）まで使うと、
    //   同一チャットで claude → gemini とツールを切り替えた場合に別ツールの ID を渡してしまい exit 42 になる。
    const geminiSessionEnabled = process.env.DEVRELAY_GEMINI_SESSION_ID !== '0';
    const geminiExplicitResume = (geminiSessionEnabled && options.resumeSource === 'explicit')
      ? options.resumeSessionId : undefined;
    // リトライのたびに採り直すため、ここで randomUUID する（options 経由で持ち回さない。
    // 同じ ID を再 spawn で使い回すと「Session ID ... already exists」で exit 42 になる）。
    const geminiNewSessionId = (geminiSessionEnabled && !geminiExplicitResume && options.turnId)
      ? crypto.randomUUID() : undefined;
    const geminiSessionResult = buildGeminiSessionArgs({
      caps: geminiCaps,
      resumeSessionId: geminiExplicitResume,
      newSessionId: geminiNewSessionId,
      droppedFlags: options.geminiDroppedFlags,
    });
    args.push(...geminiSessionResult.args);
    geminiSessionIdUsed = geminiSessionResult.sessionId;
    geminiResumedSessionId = geminiSessionResult.resumeId;
    // #325 静かなフォールバック禁止: 希望どおりに動けなかった場合は理由ごとに 1 回だけ知らせる
    if (geminiSessionResult.degraded !== 'none' && !geminiSessionDegradeWarned.has(geminiSessionResult.degraded)) {
      geminiSessionDegradeWarned.add(geminiSessionResult.degraded);
      const lang = options.language ?? DEFAULT_CHAT_LANGUAGE;
      if (geminiSessionResult.degraded === 'sessionIdUnsupported') {
        onOutput(`${tChat(lang, 'gemini.sessionIdUnsupported', { version: geminiVersionCache })}\n`, false);
      } else if (geminiSessionResult.degraded === 'resumeUnsupported') {
        onOutput(`${tChat(lang, 'gemini.resumeUnsupported', { version: geminiVersionCache })}\n`, false);
      }
      // 'invalidId'（UUID 形式でない）は通常到達しない防御的分岐のため警告しない
    }

    console.log(`🔧 Running: ${command} ${args.join(' ')} (prompt via stdin)`);

    // Gemini コマンドのディレクトリを PATH に追加（systemd 実行時に node が見つからない問題を回避）
    // #344: command がベース名のみ（例: 'gemini'）の場合 path.dirname は '.' になり cwd が PATH の
    // 先頭に積まれてしまうため、フルパスが解決できている場合のみ PATH に追加する。
    const geminiDir = path.dirname(command);
    const pathSep = process.platform === 'win32' ? ';' : ':';
    const envPath = geminiDir === '.'
      ? (process.env.PATH ?? geminiDir)
      : (process.env.PATH ? `${geminiDir}${pathSep}${process.env.PATH}` : geminiDir);

    // 2026-10-27: 未信頼ディレクトリでは Gemini CLI が承認モードを問答無用で `default` に落とす
    // （plan は exit 55 で即死、exec は `--approval-mode yolo` を渡しても黙って降格され
    // run_shell_command が誰も答えられない確認待ちになる＝2026-10-26 サイクルが無効化される）。
    // DevRelay はユーザーが明示的に接続したマシン・プロジェクトで非対話実行するため、workspace trust
    // プロンプトに答えられる人間がそもそもおらず、付与しても安全性は下がらない（Devin の
    // `--respect-workspace-trust false`、#345 と同じ判断）。Gemini 公式が headless/automated 環境向けに
    // 文書化している環境変数を使う（`--skip-trust` フラグだと旧 CLI で Unknown arguments になりうるため
    // 避ける。未知の環境変数は CLI 側が黙って無視するだけで安全）。
    const geminiTrustWorkspace = process.env.DEVRELAY_GEMINI_TRUST_WORKSPACE !== '0';

    proc = spawn(command, args, {
      cwd: projectPath,
      shell: true,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      env: {
        ...process.env,
        ...proxyEnv,
        PATH: envPath,  // Add gemini's directory to PATH so node can be found
        ...(geminiTrustWorkspace ? { GEMINI_CLI_TRUST_WORKSPACE: 'true' } : {}),
        DEVRELAY: '1',
        DEVRELAY_SESSION_ID: sessionId,
        DEVRELAY_PROJECT: projectPath,
      },
    });

    // Write prompt to stdin (secure - not visible in process list)
    proc.stdin?.write(prompt);
    proc.stdin?.end();
  } else if (aiTool === 'devin') {
    // Devin CLI: plan → agent-config で Read のみ許可（Write/Exec deny）、exec → dangerous（全承認）
    // #329: --agent-config/--permission-mode/--prompt-file はバージョンによって対応可否が異なり、
    // 非対応フラグを渡すと clap が exit 2 で即死し出力ゼロ→汎用「(No response from AI)」に落ちて
    // 実際のエラーが届かない問題があったため、--model/--export と同じ probe 方式で駆動する。
    const args: string[] = [];
    const devinCaps = probeDevinCapabilities(command);
    const devinDropped = new Set(options.devinDroppedFlags ?? []);
    const devinHasPermissionMode = devinCaps.permissionMode && !devinDropped.has('--permission-mode');
    const devinHasPromptFile = devinCaps.promptFile && !devinDropped.has('--prompt-file');
    // #345: workspace trust 拒否対策。devinDropped に載れば #329 の自動リトライ安全網が既に外している。
    const devinHasRespectWorkspaceTrust = devinCaps.respectWorkspaceTrust && !devinDropped.has('--respect-workspace-trust');
    // #329: 読み取り専用強制がプロンプト指示のみに劣化した場合、静かなフォールバック禁止の方針に従い1行警告する
    // #344: 理由を enum 化。#368 Phase2a-D: Devin は常に exec 相当（dangerous）で起動するようになったため
    // プラン専用の劣化理由は削除、exec モードの --permission-mode 非対応のみを表す。
    let devinDegradedReason: 'execPermission' | null = null;
    // #344: probe 自体が失敗した（ok:false）場合は「対応ありと仮定して続行する」旨を1回だけ知らせる
    if (!devinCaps.ok && !devinProbeFailedWarned) {
      devinProbeFailedWarned = true;
      onOutput(`${tChat(options.language ?? DEFAULT_CHAT_LANGUAGE, 'devin.probeFailed', { detail: buildDevinCapabilityDetail(devinCaps) })}\n`, false);
    }

    // #365: 前ターン終了時点の累計ステップ数（オフセット）を読み込む。close ハンドラでの
    // ATIF 読み取り時にこれを渡し「今回のターンで新たに実行されたステップ」だけに絞り込む。
    // 未保存・不正値（null）はフォールバックとして 0 を使う（sliceStepsFromOffset() 側でも
    // offset<=0 は全件返しにフォールバックする二重防御）。
    // サイクルG（G-5b）: isolated（クロスユーザー ask）では所有者の Devin 状態を読まない。
    devinAtifStepOffsetAtStart = options.projectStateRead !== false
      ? ((await loadDevinAtifStepOffset(projectPath, options.agentScopeId)) ?? 0)
      : 0;
    devinAtifUsageOffsetAtStart = options.projectStateRead !== false
      ? await loadDevinAtifUsageOffset(projectPath, options.agentScopeId)
      : null;

    // #368 Phase2a-C: Devin は常に exec 相当（dangerous）で起動する。
    // 下の plan 系分岐（①〜④）は usePlanMode が Devin では常に false になったため
    // 到達しない（サイクル D で削除予定）。ここで求まる値は必ず分岐⑤と一致する。
    const devinTurnPermissionMode: string | null = devinHasPermissionMode ? 'dangerous' : null;

    // 保存済み Devin セッション ID があれば -r で resume
    // ただし exec モードでは新規セッションを開始する（--permission-mode dangerous を
    // CLI で指定しても、resume したセッションは元の auto モードを保持して
    // 書き込みが拒否されるため）
    // フォールバック時（#274）は resume しない（壊れたセッション回避）
    // サイクルG（G-5b）: isolated では resume 判定自体を行わず、常に新規セッションで開始する。
    const devinSavedPermissionMode = options.projectStateRead !== false
      ? await loadDevinPermissionMode(projectPath, options.agentScopeId)
      : null;
    const devinSessionId = options.projectStateRead !== false && devinSavedPermissionMode === devinTurnPermissionMode
      ? await loadDevinSessionId(projectPath, options.agentScopeId)
      : null;
    // このサイクル（G3 実測で確定）: devin -r はモデル指定を無視し、セッション作成時のモデルを
    // そのまま使い続ける（`--model` を付けても CLI が warning を出して黙って無視する）。
    // 「l devin:plan:X → 次のプロンプトから X で動く」を成立させるため、保存済みモデルと
    // 今回指定のモデルが食い違っていたら resume せず新規セッションで開始する。
    // 2026-10-02 修正: 保存値は「前回要求したモデル」ではなく「前回 ATIF で実測できた実モデル」
    // （saveDevinModel 呼び出し側を参照）。Devin が要求モデルを黙って別モデルへ振り替えた場合
    // （2026-10-02 実機事故）、旧ロジック（要求値どうしの文字列一致）だと「要求は毎回同じだから
    // 一致」と判定して誤ったモデルのまま resume し続け、組織 AI デフォルトが永久に反映されない
    // 状態に陥っていた。detectDevinModelMismatch() で実モデルベースに正規化して比較することで、
    // 今回要求したモデルと前回実際に動いていたモデルが食い違っていれば新規セッションを切り、
    // --model を再適用する。要求が未指定/追従エイリアス/比較不能なときは従来どおり resume する。
    devinCurrentModelForResume = safeModelArg(options.model) ?? '';
    if (devinSessionId) {
      const devinSavedModel = (await loadDevinModel(projectPath, options.agentScopeId)) ?? '';
      if (!detectDevinModelMismatch(devinCurrentModelForResume, devinSavedModel)) {
        args.push('-r', devinSessionId);
        devinResumedSessionId = devinSessionId;
        console.log(`🔄 Resuming Devin session: ${devinSessionId} (scope: ${options.agentScopeId ?? 'default'})`);
      } else {
        console.log(`[devin] Model changed (${devinSavedModel || '(default)'} → ${devinCurrentModelForResume || '(default)'}), starting a new session instead of resuming ${devinSessionId}`);
        onOutput(`${tChat(options.language ?? DEFAULT_CHAT_LANGUAGE, 'devin.modelChangedNewSession', { previousModel: devinSavedModel || '(default)', newModel: devinCurrentModelForResume || '(default)' })}\n`, false);
        // #374: モデル変更時は新規セッションで開始するため、旧セッションの ATIF 累計ステップ
        // オフセットも一緒にクリアする（session-store.ts の docstring が元々要求していたが漏れていた）。
        // 放置すると新セッションの浅い steps 配列に古い大きいオフセットが適用され、今回分の
        // ステップが誤って全省略される/無関係な過去ターンが混入する不具合が発生する。
        clearDevinAtifStepOffset(projectPath, options.agentScopeId).catch(() => {});
      }
    }

    // #368 Phase2a-D: Devin は常に exec 相当（dangerous）で起動する（旧来の plan 系分岐①〜④は
    // usePlanMode が Devin では常に false になり到達しなくなったため削除済み、Cycle C で導出した
    // devinTurnPermissionMode をそのまま使う）。プラン中の読み取り専用強制は git-guard（自動復元、
    // git-guard.ts）+ preamble（devin-plan-prompt.ts のプロンプト指示）に委譲する。
    if (devinTurnPermissionMode) {
      args.push('-p', '--permission-mode', devinTurnPermissionMode);
      devinEffectivePermissionMode = devinTurnPermissionMode;
    } else {
      // #329: --permission-mode 非対応の旧 CLI → -p のみ（劣化通知）
      args.push('-p');
      devinDegradedReason = 'execPermission';
      console.log(`⚠️ Devin exec mode: --permission-mode unsupported, running with -p only`);
    }

    // #276: 途中経過表示。対応版なら --export で ATIF をファイル書き出しさせ、後段でポーリングして進捗を出す。
    // stdout ではなく別ファイルへ出るため、最終保存メッセージ（responseText）を汚染しない。
    if (probeDevinExportSupport(command)) {
      devinExportPath = path.join(os.tmpdir(), `devrelay-devin-export-${sessionId}.jsonl`);
      args.push('--export', devinExportPath);
      console.log(`📤 Devin --export enabled: ${devinExportPath}`);
    }

    // #309: plan/exec モデル分離。旧 CLI で `--model` 非対応の場合は引数を付けずデフォルトへ劣化させる。
    // Devin は fuzzy 名（例: 'opus', 'sonnet', 'gpt-5.5'）を受け付ける。
    const devinModel = safeModelArg(options.model);
    if (devinModel && devinCaps.model) {
      args.push('--model', devinModel);
    } else if (devinModel && !devinCaps.model && !devinModelUnsupportedWarnedSessions.has(sessionId)) {
      // #325: 静かなフォールバック禁止。モデル指定が黙って無視されるのを防ぐため、
      // セッション単位で 1 回だけチャットへ通知する。
      devinModelUnsupportedWarnedSessions.add(sessionId);
      onOutput(`${tChat(options.language ?? DEFAULT_CHAT_LANGUAGE, 'devin.modelUnsupported', { model: devinModel, detail: buildDevinCapabilityDetail(devinCaps) })}\n`, false);
    } else if (!devinModel && !devinModelNotSpecifiedWarnedSessions.has(sessionId)) {
      // 2026-10-02 新設: #325 静かなフォールバック禁止。options.model が未指定（または
      // safeModelArg() で破棄）のまま Devin を起動すると、組織 AI デフォルト／個人設定の
      // モデルが一切反映されず Devin 自身の既定モデルで動いてしまう。これに気づけず
      // 「組織デフォルトを設定したのに反映されない」事故に繋がったため、セッション単位で通知する。
      devinModelNotSpecifiedWarnedSessions.add(sessionId);
      onOutput(`${tChat(options.language ?? DEFAULT_CHAT_LANGUAGE, 'devin.modelNotSpecified')}\n`, false);
    }

    // #345: DevRelay は常に -p（非対話）で起動する。devin の --help は
    // 「Defaults to ... false for non-interactive (print) mode」と明記しているが、
    // 実機ではユーザー config の respect_workspace_trust が優先され
    // 「Refusing to run in an untrusted workspace」で全ターンが失敗する。
    // リモート実行では対話の trust プロンプトを人間が押せないため構造的に復旧不能。
    // よって CLI 引数で devin 自身の print モード既定を明示的に指定する（権限拡大ではない）。
    if (devinHasRespectWorkspaceTrust && process.env.DEVRELAY_DEVIN_RESPECT_WORKSPACE_TRUST !== '1') {
      args.push('--respect-workspace-trust', 'false');
    }

    // #344: 位置引数フォールバック（`--` の後にプロンプトを argv として直接渡す経路）を廃止した。
    // Node の `spawn(..., {shell:true})` は引数をクォートしないため、この経路は
    // プロンプトに含まれる `\n`/バッククォート/`&` 等がシェルに解釈される任意コマンド実行の脆弱性だった
    // （DevRelay は全プロンプトに ~170行の Agreement/プランモード指示を前置しており、
    // PLAN_MODE_INSTRUCTION は `\n\n` で始まりバッククォートを含むため、probe 失敗時は
    // 毎回この経路を踏んでいた＝#344 の実バグ原因）。probe が実際に成功した（ok:true）上で
    // なお --prompt-file が無いと判明した場合のみ、静かなフォールバック禁止の方針に従い明示的に中止する。
    let promptFilePath: string | null = null;
    if (devinHasPromptFile) {
      promptFilePath = path.join(os.tmpdir(), `devrelay-prompt-${sessionId}.txt`);
      // サイクルG（G-9）: 質問全文（クロスユーザー ask ではクロス ask の質問文も含む）が
      // 他ユーザーにも読めるパーミッションで /tmp に残る既存の情報露出を根治する。
      // writeFileSync の mode は既存ファイルには効かないため、先に unlink してから 0600 で作り直す。
      try { fs.unlinkSync(promptFilePath); } catch {}
      fs.writeFileSync(promptFilePath, prompt, { encoding: 'utf-8', mode: 0o600 });
      args.push('--prompt-file', promptFilePath);
    } else {
      console.error(`[devin] --prompt-file unsupported, aborting (unsafe argv fallback removed in #344)`);
      onOutput(tChat(options.language ?? DEFAULT_CHAT_LANGUAGE, 'devin.promptFileUnsupported'), true, undefined, result.extractedSessionId);
      return {};
    }

    if (devinDegradedReason === 'execPermission') {
      onOutput(`${tChat(options.language ?? DEFAULT_CHAT_LANGUAGE, 'devin.execPermissionUnsupported', { detail: buildDevinCapabilityDetail(devinCaps) })}\n`, false);
      // #346: --permission-mode 非対応時は「このマシンで何が使えるか」をプロセス寿命中 1 回だけ追送する
      // （agent.log にしか出ていなかった detected flags をチャットへ可視化）。
      if (!devinFlagListNotified) {
        devinFlagListNotified = true;
        onOutput(`${tChat(options.language ?? DEFAULT_CHAT_LANGUAGE, 'devin.flagList', { flags: formatDevinFlagList(devinCaps.flags) })}\n`, false);
      }
    }

    console.log(`🔧 Running: ${command} ${args.join(' ').replace(promptFilePath, '...')}`);

    // Devin コマンドのディレクトリを PATH に追加
    // #344: command がベース名のみ（例: 'devin'）の場合 path.dirname は '.' になり、cwd（プロジェクト
    // ディレクトリ）が PATH の先頭に積まれてしまう（悪意あるリポジトリに `git`/`node` という名前の
    // ファイルがあると誤って実行される恐れ）。フルパスが解決できている場合のみ PATH に追加する。
    const devinDir = path.dirname(command);
    const devinPathSep = process.platform === 'win32' ? ';' : ':';
    const devinEnvPath = devinDir === '.'
      ? (process.env.PATH ?? devinDir)
      : (process.env.PATH ? `${devinDir}${devinPathSep}${process.env.PATH}` : devinDir);

    // Devin のスレッド跨ぎ文脈汚染サイクル: resume ターンは今回のセッション ID が既知のため
    // list を見る必要がない（pickDevinSessionId() の 'resumed' 分岐）。新規セッションのターンのみ、
    // spawn 直前に当該プロジェクトのセッション ID 一覧をスナップショットし、close 後の結果との
    // 差分で「今回新しく現れた ID」を特定する（旧実装は「cwd 一致・last_activity_at 最新」の
    // 1 件を無条件採用しており、並行実行や ISO8601 タイムスタンプで他スレッドの ID を誤って
    // 拾っていた）。スナップショット取得自体に失敗した場合は null のまま close 側の
    // タイムスタンプ最新フォールバックに委ねる。
    if (!devinResumedSessionId && !isDevinSessionPickLegacy()) {
      const beforeEntries = await fetchDevinSessionEntries(command, projectPath, 5000);
      devinSessionIdsBeforeSpawn = beforeEntries ? beforeEntries.map((e) => e.id) : null;
    }

    proc = spawn(command, args, {
      cwd: projectPath,
      shell: true,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      env: {
        ...process.env,
        ...proxyEnv,
        PATH: devinEnvPath,
        DEVRELAY: '1',
        DEVRELAY_SESSION_ID: sessionId,
        DEVRELAY_PROJECT: projectPath,
        // #282: devin 内部ログを stderr にリアルタイム出力させ、ツール実行をライブ表示する
        CHISEL_LOG_STDERR: '1',
      },
    });

    // stdin は使わない（--prompt-file で渡す）
    proc.stdin?.end();
  } else if (aiTool === 'codex') {
    // #308: Codex CLI（`codex exec`）。非対話実行のみで、プロンプトは stdin 経由（`-` 明示）。
    // 数十KBになる会話履歴込みプロンプトをシェル引数に埋めると Windows の cmd.exe コマンドライン長上限
    // （約8191文字）で確実に壊れるため、gemini と同じ stdin 方式を使う。
    const caps = probeCodexCapabilities(command);
    const args: string[] = ['exec'];
    if (caps.json) args.push('--json');
    args.push('--skip-git-repo-check');

    // 権限: plan = read-only（CLI レベルで書き込み不可を強制）、exec = danger-full-access + 自動承認
    // `-s/--sandbox` ではなく `-c sandbox_mode=` を使う: `codex exec resume` には `-s` が存在しないため、
    // `-c` に統一することで新規／resume でフラグ列を完全に共通化できる（実測で確認済み）。
    // 値は TOML としてパースされるため文字列は内側にダブルクォートが必要（例: sandbox_mode="read-only"）。
    // 実行モードはすべて danger-full-access。プランモードだけは CLI レベルで
    // read-only を強制する。これにより通常の exec でも git 操作とネットワークアクセスを行える。
    if (options.usePlanMode) {
      args.push('-c', 'sandbox_mode="read-only"');
    } else {
      args.push('-c', 'sandbox_mode="danger-full-access"', '-c', 'approval_policy="never"');
    }

    // #309: plan/exec モデル分離。`-m/--model` は新規セッションのみ対応（`codex exec resume` に存在しない）
    // ため、`sandbox_mode` と同じく `-c model="..."` を使い新規/resume でフラグ列を共通化する。
    // 値は TOML 文字列としてパースされるためダブルクォート必須（server 側で危険文字は事前に拒否済みだが二重に防御）。
    const codexModel = safeModelArg(options.model);
    if (codexModel) {
      args.push('-c', `model="${codexModel}"`);
    }

    // 保存済み thread_id があれば resume で継続（フラグを全部書いた"後"に置く必要がある）
    // サイクルG（G-5b）: isolated では所有者の Codex スレッドを resume しない。
    const codexThreadIdToResume = caps.resume && options.projectStateRead !== false
      ? await loadCodexSessionId(projectPath, options.agentScopeId)
      : null;
    if (codexThreadIdToResume) {
      args.push('resume', codexThreadIdToResume);
      codexResumedThreadId = codexThreadIdToResume;
      console.log(`🔄 Resuming Codex thread: ${codexThreadIdToResume}`);
    }
    args.push('-'); // プロンプトは stdin から読む（必ず最後の引数）

    console.log(`🔧 Running: ${command} ${args.join(' ')}`);

    // Codex コマンドのディレクトリを PATH に追加（gemini/devin と同様）
    const codexDir = path.dirname(command);
    const codexPathSep = process.platform === 'win32' ? ';' : ':';
    const codexEnvPath = process.env.PATH ? `${codexDir}${codexPathSep}${process.env.PATH}` : codexDir;

    // npm がグローバルインストールする codex は Windows では `codex.cmd` シムになるため、
    // Node の spawn は shell 経由でないとバッチファイルを直接実行できない（EINVAL）。
    // `-c` の値にダブルクォートを含むため、Linux/macOS では shell を経由しない（エスケープ事故防止）が、
    // Windows のみ shell: true にする（gemini/devin と同じ既存の使い分け方針）。
    const isWindowsCodex = process.platform === 'win32';
    proc = spawn(command, args, {
      cwd: projectPath,
      shell: isWindowsCodex,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      env: {
        ...process.env,
        ...proxyEnv,
        PATH: codexEnvPath,
        DEVRELAY: '1',
        DEVRELAY_SESSION_ID: sessionId,
        DEVRELAY_PROJECT: projectPath,
      },
    });

    proc.stdin?.write(prompt);
    proc.stdin?.end();
  } else if (aiTool === 'opencode') {
    // opencode CLI 統合サイクル（2026-12-02）: `opencode run --format json`。プロンプトは stdin 経由
    // （非 TTY なら全文読み込みを実機確認済み。argv には埋め込まない。gemini/codex と同じ理由）。
    const opencodeModel = safeModelArg(options.model);
    opencodeModelForUsage = opencodeModel || 'opencode';
    // サイクルG（G-5b 相当）: isolated では所有者の opencode セッションを resume しない。
    const opencodeSessionIdToResume = options.projectStateRead !== false
      ? await loadOpencodeSessionId(projectPath, options.agentScopeId)
      : null;
    opencodeResumedSessionId = opencodeSessionIdToResume;
    const args = buildOpencodeArgs({
      usePlanMode: !!options.usePlanMode,
      model: opencodeModel,
      resumeSessionId: opencodeSessionIdToResume ?? undefined,
    });

    // プランターンの read-only 強制（実機確認済み: --agent plan は edit のみ deny し bash は allow のまま
    // のため、env で bash/edit/webfetch/patch を明示 deny する。opencode-args.ts 参照）
    const opencodePermissionEnv = buildOpencodePermissionEnv(!!options.usePlanMode);
    if (options.usePlanMode && !opencodePlanWarned) {
      opencodePlanWarned = true;
      const lang = options.language ?? DEFAULT_CHAT_LANGUAGE;
      onOutput(`${tChat(lang, 'opencode.planBashDenied')}\n`, false);
    }

    console.log(`🔧 Running: ${command} ${args.join(' ')} (prompt via stdin)`);

    // #344 と同じ PATH 汚染ガード: dirname が '.' のときは PATH に前置しない
    const opencodeDir = path.dirname(command);
    const opencodePathSep = process.platform === 'win32' ? ';' : ':';
    const opencodeEnvPath = opencodeDir === '.'
      ? process.env.PATH
      : (process.env.PATH ? `${opencodeDir}${opencodePathSep}${process.env.PATH}` : opencodeDir);

    proc = spawn(command, args, {
      cwd: projectPath,
      shell: process.platform === 'win32',
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      env: {
        ...process.env,
        ...proxyEnv,
        PATH: opencodeEnvPath,
        ...opencodePermissionEnv,
        // 常駐機で opencode が自己更新（`opencode upgrade --2` 等）を勝手に始めないようにする
        OPENCODE_DISABLE_AUTOUPDATE: '1',
        DEVRELAY: '1',
        DEVRELAY_SESSION_ID: sessionId,
        DEVRELAY_PROJECT: projectPath,
      },
    });

    proc.stdin?.write(prompt);
    proc.stdin?.end();
  } else {
    // For other AI tools (aider), use shell (legacy behavior)
    const escapedPrompt = prompt.replace(/'/g, "'\\''");
    const fullCommand = `${command} '${escapedPrompt}'`;

    console.log(`🔧 Running: ${fullCommand.substring(0, 100)}...`);

    // OS デフォルトシェルを使用（Linux: /bin/sh, Windows: cmd.exe）
    proc = spawn(fullCommand, [], {
      cwd: projectPath,
      shell: true,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      env: { ...process.env, ...proxyEnv },
    });

    proc.stdin?.end();
  }

  // ---- 今サイクル: kill エスカレーション用のタイマー・ヘルパー群 ----
  // clearTurnTimers(): 'exit'/'close' いずれかでターンが終わったら呼ぶ。全 watchdog タイマーを止める。
  const clearTurnTimers = () => {
    if (exitFlushTimer) { clearTimeout(exitFlushTimer); exitFlushTimer = null; }
    if (syntheticCloseTimer) { clearTimeout(syntheticCloseTimer); syntheticCloseTimer = null; }
    if (killForceTimer) { clearTimeout(killForceTimer); killForceTimer = null; }
    if (killGiveUpTimer) { clearTimeout(killGiveUpTimer); killGiveUpTimer = null; }
  };
  // runKillPlan(): 1段階分の停止手順を実行する。Windows は taskkill が先、proc.kill() は
  // taskkill の起動に失敗したときの保険（先に proc.kill() すると親リンクが切れ taskkill が孫に届かなくなる）。
  const runKillPlan = (stage: KillStage) => {
    const plan = buildKillPlan({ platform: process.platform, pid: proc.pid ?? null, stage });
    console.log(`[${aiTool}] kill stage=${stage}: ${plan.note}`);
    if (plan.command) {
      const killer = spawn(plan.command.file, plan.command.args, { stdio: 'ignore', windowsHide: true });
      killer.on('error', (err) => {
        console.warn(`[${aiTool}] taskkill failed to start (${err.message}), falling back to proc.kill(${plan.fallbackSignal})`);
        try { proc.kill(plan.fallbackSignal); } catch {}
      });
      killer.on('close', (code) => {
        console.log(`[${aiTool}] taskkill exited with code ${code}`);
      });
    } else {
      try { proc.kill(plan.fallbackSignal); } catch {}
    }
  };
  // requestKill(): kill ラダーの起点。term → (forceDelayMs 後) force → (giveUpDelayMs 後) 強制確定。
  // 冪等（'c' 連打や複数の kill 要求元から呼ばれてもラダーを再起動しない）。
  const requestKill = (reason: string) => {
    if (turnEnded || killStage !== null) return;
    killRequested = true;
    killStage = 'term';
    console.log(`[${aiTool}] kill requested (reason=${reason})`);
    runKillPlan('term');
    killForceTimer = setTimeout(() => {
      if (turnEnded || proc.exitCode !== null) return;
      killStage = 'force';
      runKillPlan('force');
    }, killTimings.forceDelayMs);
    killGiveUpTimer = setTimeout(() => {
      if (turnEnded) return;
      console.warn(`[${aiTool}] ⚠️ process still alive after kill escalation, forcing turn finalize (pid=${proc.pid ?? '?'})`);
      forcedFinalize = true;
      proc.emit('close', proc.exitCode, proc.signalCode);
    }, killTimings.forceDelayMs + killTimings.giveUpDelayMs);
  };

  // 実行中のプロセスを activeSessions に保存（cancelAiSession で参照するため）
  const session = activeSessions.get(sessionId);
  if (session) {
    // 今サイクル: 前ターンのプロセスが生きたまま参照を上書きすると、cancelAiSession/stopAiSession から
    // 到達できない孤児になる（実測: ハートビートが 2 系列並走した原因の一つ）。
    const prevProcess = session.process;
    const prevRequestKill = session.requestKill;
    if (prevProcess && prevProcess !== proc && prevProcess.exitCode === null && prevProcess.pid) {
      console.warn(`[${aiTool}] ⚠️ previous process still alive (pid=${prevProcess.pid}), killing its tree before overwriting`);
      prevRequestKill?.('supersededByNewTurn');
    }
    session.process = proc;
    session.requestKill = requestKill;
  }

  // #276: Devin は `-p` 実行中に stdout を出さないため、進捗ハートビートを送る。
  // これによりサーバー側の進捗ボックス（🤖 処理中... ⏱️ N秒経過）に生存が表示され、
  // かつサーバーの 5 分無出力タイムアウト（PROGRESS_TIMEOUT）による誤った打ち切りを防ぐ。
  // 進捗チャンクは ⏳ 始まりにして、connection.ts で最終保存メッセージから除外する。
  if (aiTool === 'devin') {
    const devinStartTime = Date.now();
    const lang: Language = options.language ?? DEFAULT_CHAT_LANGUAGE;
    devinHeartbeatTimer = setInterval(() => {
      // 今サイクル: kill 要求後・プロセス終了後・ターン確定後は矛盾表示
      // （例: 停止要求済みなのに「(43分経過 / 上限15分)」が出続ける）を防ぐため出さない。
      // サーバー側 5 分ソフトタイムアウトの無限再武装（appendSessionOutput 経由）も止まる。
      if (!shouldEmitHeartbeat({ killRequested, turnEnded, processExited })) return;
      const elapsedSec = Math.floor((Date.now() - devinStartTime) / 1000);
      // #277: 上限有効時は「/ 上限M分」を併記して残り時間を可視化
      const limitSuffix = devinMaxRuntimeMin > 0 ? tChat(lang, 'progress.runtimeLimitSuffix', { min: devinMaxRuntimeMin }) : '';
      // #278: 30秒間隔で発火し、1分未満は秒表示（短時間タスクでも最低1回は進捗が出るように）
      const elapsedLabel = elapsedSec < 60
        ? tChat(lang, 'progress.elapsedSec', { n: elapsedSec })
        : tChat(lang, 'progress.elapsedMin', { n: Math.floor(elapsedSec / 60) });
      onOutput(`${tChat(lang, 'progress.devinRunning', { label: elapsedLabel, limit: limitSuffix })}\n`, false);
    }, 30_000);

    // #277: 実行時間上限（本命）。超過で SIGTERM 停止し、close ハンドラで課金抑止メッセージを送る。
    if (devinMaxRuntimeMin > 0) {
      devinLimitTimer = setTimeout(() => {
        console.log(`[devin] ⏸️ Runtime limit ${devinMaxRuntimeMin}min reached, killing process (cost guard)`);
        devinRuntimeLimitHit = true;
        requestKill('runtimeLimit');
      }, devinMaxRuntimeMin * 60_000);
    }

    // Devin モデル選択サイクル・サイクル B（変更4）: `maxSteps` は ATIF 経由では原理的に
    // 機能しない（ATIF はターン終了時に一括書き出しされるため、書き込み途中のファイルは
    // parse に成功せずポーラーは毎回 null を返す）。有効時は 1 回だけ console 警告し、
    // 実効的なコストガードとして `maxRuntimeMinutes` を使うよう案内する（#325 静かなフォールバック禁止）。
    if (devinMaxSteps > 0 && !devinMaxStepsWarned) {
      devinMaxStepsWarned = true;
      console.log(`[devin] ⚠️ maxSteps is not enforceable with ATIF export (written at turn end).`);
      console.log(`        Use maxRuntimeMinutes (current: ${devinMaxRuntimeMin}) as the effective cost guard.`);
    }

    // #281: プロジェクトディレクトリのファイル変更を監視して「内部で何をしているか」を進捗表示する。
    // devin は -p 実行中 stdout 無出力 + ATIF は turn 終了時一括書き出しのため、
    // ファイル操作の監視がライブで内部動作を見せる唯一の手段。⏳ prefix で最終回答からは除外される。
    try {
      devinFsWatcher = fs.watch(projectPath, { recursive: true }, (_event, filename) => {
        if (!filename) return;
        const f = filename.toString().replace(/\\/g, '/');
        // 除外: VCS・依存・生成物・一時ファイル（devin 自身の作業に無関係なノイズを弾く、欠陥2対策）
        if (isNoisyChangedPath(f)) return;
        const now = Date.now();
        // 同一ファイルは10秒に1回まで（保存の連打でスパムにならないように）
        if (now - (devinReportedFiles.get(f) ?? 0) < 10_000) return;
        devinReportedFiles.set(f, now);
        if (devinFileWatchCount >= devinFileWatchMax) {
          if (!devinFileWatchLimitNotified) {
            devinFileWatchLimitNotified = true;
            onOutput(`⏳ ${tChat(options.language ?? DEFAULT_CHAT_LANGUAGE, 'devin.fileWatchTruncated', { limit: String(devinFileWatchMax) })}\n`, false);
          }
          return;
        }
        devinFileWatchCount++;
        onOutput(`⏳ 📝 ${f} を更新中...\n`, false);
      });
    } catch (err) {
      // recursive fs.watch 非対応環境（古い Node 等）は黙ってスキップ（ライブ表示なしでも動作は継続）
      console.warn(`[devin] fs.watch unavailable, file activity display disabled:`, (err as Error).message);
    }

    // --export 対応版なら ATIF ファイルをポーリングしてステップ要約を進捗として出す（ベストエフォート）
    if (devinExportPath) {
      const exportPath = devinExportPath;
      devinExportPollTimer = setInterval(() => {
        try {
          if (!fs.existsSync(exportPath)) return;
          const stat = fs.statSync(exportPath);
          if (stat.size <= devinExportReadPos) return;
          const fd = fs.openSync(exportPath, 'r');
          try {
            const buf = Buffer.alloc(stat.size - devinExportReadPos);
            fs.readSync(fd, buf, 0, buf.length, devinExportReadPos);
            devinExportReadPos = stat.size;
            const chunk = buf.toString('utf-8');
            for (const line of chunk.split('\n')) {
              const trimmed = line.trim();
              if (!trimmed) continue;
              try {
                const entry = JSON.parse(trimmed);
                // 変更4（判明15）: pretty-print された単一 JSON の配列末尾スカラー行（`"pattern"`等）も
                // 単独では valid JSON となり parse に成功してしまうため、summarizeAtifEntry() が
                // 非 null を返した（＝実ステップと判定できた）ときだけ devinStepCount を進める。
                // これが 8 ステップが 38 と誤カウントされていたバグの是正点。
                const s = summarizeAtifEntry(entry);
                const summary = s ? formatAtifStepSummary(s, options.language ?? DEFAULT_CHAT_LANGUAGE) : null;
                if (summary) {
                  onOutput(`⏳ ${summary}\n`, false);
                  // #277: ステップ数上限（--export 対応版のみ）。超過で SIGTERM 停止。
                  devinStepCount++;
                  if (devinMaxSteps > 0 && devinStepCount > devinMaxSteps && !devinStepLimitHit) {
                    console.log(`[devin] ⏸️ Step limit ${devinMaxSteps} exceeded, killing process (cost guard)`);
                    devinStepLimitHit = true;
                    requestKill('stepLimit');
                  }
                }
              } catch {
                // ATIF が JSONL でない／不完全行 → 無視（ハートビートが生存を担保）
              }
            }
          } finally {
            fs.closeSync(fd);
          }
        } catch (err) {
          console.warn(`[devin] export poll error:`, (err as Error).message);
        }
      }, 3_000);
    }
  }

  // #308: Codex は長考中に JSONL イベントが途切れることがあるため、devin と同じ 30 秒ハートビートを送る
  // （サーバーの 5 分無出力タイムアウトによる誤打ち切り防止）。
  if (aiTool === 'codex') {
    const codexStartTime = Date.now();
    const lang: Language = options.language ?? DEFAULT_CHAT_LANGUAGE;
    codexHeartbeatTimer = setInterval(() => {
      const elapsedSec = Math.floor((Date.now() - codexStartTime) / 1000);
      const elapsedLabel = elapsedSec < 60
        ? tChat(lang, 'progress.elapsedSec', { n: elapsedSec })
        : tChat(lang, 'progress.elapsedMin', { n: Math.floor(elapsedSec / 60) });
      onOutput(`${tChat(lang, 'progress.codexRunning', { label: elapsedLabel })}\n`, false);
    }, 30_000);
  }

  // opencode CLI 統合サイクル: 実機レイテンシ実測で単発ターンあたり約4.4〜5.1秒かかり、
  // ツール呼び出しを挟むターンではさらに延びうるため codex と同じ 30 秒ハートビートを送る
  // （サーバーの 5 分無出力タイムアウトによる誤打ち切り防止）。
  if (aiTool === 'opencode') {
    const opencodeStartTime = Date.now();
    const lang: Language = options.language ?? DEFAULT_CHAT_LANGUAGE;
    opencodeHeartbeatTimer = setInterval(() => {
      const elapsedSec = Math.floor((Date.now() - opencodeStartTime) / 1000);
      const elapsedLabel = elapsedSec < 60
        ? tChat(lang, 'progress.elapsedSec', { n: elapsedSec })
        : tChat(lang, 'progress.elapsedMin', { n: Math.floor(elapsedSec / 60) });
      onOutput(`${tChat(lang, 'progress.opencodeRunning', { label: elapsedLabel })}\n`, false);
    }, 30_000);
  }

  let fullOutput = '';
  let lineBuffer = '';
  // stderr を収集してエラー検出に使用
  let stderrOutput = '';
  // onOutput(true) の二重呼び出し防止（error + close イベント競合対策）
  let completionSent = false;
  // "Prompt is too long" が stdout（通常の応答テキスト）で出力された場合の検出フラグ
  let promptTooLong = false;

  // --resume 使用時のスタートアップタイムアウト（ハング検出・自動リトライ用）
  // 2026-10-27 サイクル2（D4）: gemini はこの watchdog の対象外にする。実機計測で gemini は
  // 初回出力まで約23秒かかり（ツール実行を伴う exec ならさらに無音が延びうる）、「60秒無音」は
  // gemini にとって異常の証拠にならない。resume 失敗は exit code 42 で即座に、明確な stderr 付きで
  // 検出できる（classifyGeminiSessionFailure()）ため、この watchdog を armすると実行中の exec ターンを
  // 誤って kill してしまう危険がある。claude/codex/devin には一切影響しない。
  const RESUME_STARTUP_TIMEOUT = 60000; // 60秒
  let startupTimeoutTimer: ReturnType<typeof setTimeout> | null = null;
  if (options.resumeSessionId && aiTool !== 'gemini') {
    startupTimeoutTimer = setTimeout(() => {
      if (fullOutput.length === 0 && !completionSent) {
        console.log(`[${aiTool}] ⚠️ --resume startup timeout (${RESUME_STARTUP_TIMEOUT / 1000}s), killing process for retry`);
        result.resumeFailed = true;
        requestKill('resumeStartupTimeout');
      }
    }, RESUME_STARTUP_TIMEOUT);
  }

  return new Promise<AiRunResult>((resolve) => {
    proc.stdout?.on('data', (data) => {
      // 初回データ受信でスタートアップタイムアウトをクリア（正常起動確認）
      if (startupTimeoutTimer) {
        clearTimeout(startupTimeoutTimer);
        startupTimeoutTimer = null;
      }
      const text = data.toString();
      lineBuffer += text;

      // Process complete lines
      const lines = lineBuffer.split('\n');
      lineBuffer = lines.pop() || ''; // Keep incomplete line in buffer

      for (const line of lines) {
        if (!line.trim()) continue;

        // #308: Codex CLI（`codex exec --json`）は claude 形式と異なる JSONL スキーマのため、
        // claude 形式の判定に入る前に専用処理して次の行へ進む。
        if (aiTool === 'codex') {
          let codexJson: any;
          try {
            codexJson = JSON.parse(line);
          } catch {
            // --json 非対応の旧バージョン等 → プレーンテキストとして扱う
            const trimmed = line.trim();
            if (trimmed) {
              fullOutput += trimmed + '\n';
              onOutput(trimmed + '\n', false);
            }
            continue;
          }

          switch (codexJson.type) {
            case 'thread.started': {
              const threadId = codexJson.thread_id;
              if (threadId) {
                codexThreadId = threadId;
                result.extractedSessionId = threadId;
                console.log(`[codex] 📋 Thread ID: ${threadId}`);
                // サイクルG（G-5）: isolated/legacy の一時セッションは所有者の codex-session-id を書かない。
                if (options.persistProjectState !== false) {
                  saveCodexSessionId(projectPath, threadId, options.agentScopeId).catch(err => {
                    console.error(`Failed to save Codex session ID:`, err);
                  });
                }
              }
              break;
            }
            case 'item.completed': {
              const item = codexJson.item;
              if (!item) break;
              if (item.type === 'agent_message' && item.text) {
                fullOutput += item.text;
                console.log(`[codex] +${item.text.length} chars`);
                onOutput(item.text, false);
              } else if (item.type === 'reasoning') {
                // ノイズ・トークン浪費のため表示しない
              } else {
                // command_execution / file_change / web_search / mcp_tool_call 等 → 進捗表示（10秒スロットル）
                const summary = summarizeCodexItem(item, options.language ?? DEFAULT_CHAT_LANGUAGE);
                if (summary) {
                  const now = Date.now();
                  if (now - (codexProgressReported.get(summary) ?? 0) >= 10_000) {
                    codexProgressReported.set(summary, now);
                    onOutput(`⏳ ${summary}\n`, false);
                  }
                }
              }
              break;
            }
            case 'turn.completed': {
              const usage = codexJson.usage;
              if (usage) {
                // claude 互換キーへマップ（reasoning_output_tokens は output_tokens に内包されるため加算しない）
                const mappedUsage: Record<string, number> = {
                  input_tokens: usage.input_tokens ?? 0,
                  output_tokens: usage.output_tokens ?? 0,
                  cache_read_input_tokens: usage.cached_input_tokens ?? 0,
                  cache_creation_input_tokens: usage.cache_write_input_tokens ?? 0,
                };
                const modelName = safeModelArg(options.model) || 'codex'; // #309: 指定モデルがあれば実 ID、未指定時は 'codex'
                result.usageData = {
                  usage: mappedUsage,
                  modelUsage: { [modelName]: { contextWindow: 200000, ...mappedUsage } },
                  model: modelName,
                };
                console.log(`[codex] 💾 Usage captured: input=${mappedUsage.input_tokens}, output=${mappedUsage.output_tokens}, cached=${mappedUsage.cache_read_input_tokens}`);
              }
              break;
            }
            case 'turn.failed': {
              codexTurnFailed = true;
              codexTurnFailedMessage = codexJson.error?.message || 'unknown error';
              console.error(`[codex] ❌ turn.failed: ${codexTurnFailedMessage}`);
              break;
            }
            default:
              // thread.started 以外の管理イベント（turn.started 等）は無視
              break;
          }
          continue;
        }

        // opencode CLI 統合サイクル（2026-12-02）: `opencode run --format json` の NDJSON（1行1イベント）を
        // claude 形式の判定より前に専用処理する（codex と同じ構造）。パース本体は
        // `opencode-args.ts` の `parseOpencodeEventLine()`（純粋関数）に委譲する。
        if (aiTool === 'opencode') {
          const parsedEvent = parseOpencodeEventLine(line);
          // sessionID は全イベント行に載る（実機確認済み）。最初に見えた1件を採用する。
          if ('sessionId' in parsedEvent && parsedEvent.sessionId && !opencodeExtractedSessionId) {
            opencodeExtractedSessionId = parsedEvent.sessionId;
            result.extractedSessionId = parsedEvent.sessionId;
            console.log(`[opencode] 📋 Session ID: ${parsedEvent.sessionId}`);
            if (options.persistProjectState !== false) {
              saveOpencodeSessionId(projectPath, parsedEvent.sessionId, options.agentScopeId).catch((err) => {
                console.error(`Failed to save opencode session ID:`, err);
              });
            }
          }
          switch (parsedEvent.kind) {
            case 'nonJson': {
              // 実機確認済み: --format json でもセッション未検出等は非 JSON の生テキストで来る
              if (parsedEvent.text) {
                fullOutput += parsedEvent.text + '\n';
                onOutput(parsedEvent.text + '\n', false);
              }
              break;
            }
            case 'text': {
              if (parsedEvent.text) {
                if (parsedEvent.text.trim()) opencodeSawText = true;
                fullOutput += parsedEvent.text;
                onOutput(parsedEvent.text, false);
              }
              break;
            }
            case 'toolUse': {
              // 実機確認済みの part キー名で要約（summarizeOpencodeToolUse()、10秒スロットル）
              const summary = summarizeOpencodeToolUse(parsedEvent.part);
              if (summary) {
                const now = Date.now();
                if (now - (opencodeProgressReported.get(summary) ?? 0) >= 10_000) {
                  opencodeProgressReported.set(summary, now);
                  onOutput(`⏳ ${summary}\n`, false);
                }
              }
              break;
            }
            case 'stepFinish': {
              // 実機確認済み: 1ターンで複数回出うるため加算する（上書きは過小評価になる）
              opencodeUsageTotals = accumulateOpencodeUsage(opencodeUsageTotals, parsedEvent.tokens, parsedEvent.costUsd);
              result.usageData = buildOpencodeUsageData(opencodeModelForUsage, opencodeUsageTotals);
              break;
            }
            case 'error': {
              opencodeErrorMessage = parsedEvent.message;
              console.error(`[opencode] ❌ error: ${parsedEvent.message}`);
              console.error(`[opencode] ❌ error event: ${parsedEvent.rawLine}`);
              break;
            }
            case 'other':
            case 'empty':
            default:
              // step_start 等の管理イベントは無視
              break;
          }
          continue;
        }

        try {
          const json = JSON.parse(line);

          // Parse for session ID and context usage
          const parsed = parseStreamJsonLine(line);
          // Debug: log raw usage data from result message
          if (json.type === 'result' && json.usage) {
            console.log(`[${aiTool}] 📊 Raw usage: input_tokens=${json.usage.input_tokens}, cache_read=${json.usage.cache_read_input_tokens}, cache_creation=${json.usage.cache_creation_input_tokens}`);
          }
          if (parsed.sessionId) {
            result.extractedSessionId = parsed.sessionId;
            console.log(`[${aiTool}] 📋 Session ID: ${parsed.sessionId.substring(0, 8)}...`);
            // Save session ID for future resumption
            // #348: persistProjectState===false（一時セッション）なら projectPath 上には書かない
            if (options.persistProjectState !== false) {
              saveClaudeSessionId(projectPath, parsed.sessionId, undefined, options.agentScopeId).catch(err => {
                console.error(`Failed to save session ID:`, err);
              });
            }
          }
          if (parsed.contextUsage) {
            result.contextUsage = parsed.contextUsage;
            console.log(`[${aiTool}] ${formatContextUsage(parsed.contextUsage)}`);
            // Save context usage for display at start of next prompt
            // #348: persistProjectState===false（一時セッション）なら projectPath 上には書かない
            if (options.persistProjectState !== false) {
              saveContextUsage(projectPath, parsed.contextUsage, options.agentScopeId).catch(err => {
                console.error(`Failed to save context usage:`, err);
              });
            }
          }
          // usageData をそのまま保存（DB 格納用）
          if (parsed.usageData) {
            result.usageData = parsed.usageData;
            console.log(`[${aiTool}] 💾 Usage data captured: duration=${parsed.usageData.durationMs}ms, models=${Object.keys(parsed.usageData.modelUsage || {}).join(', ')}`);
          }

          // Extract text from assistant messages (new format)
          if (json.type === 'assistant' && json.message?.content) {
            for (const block of json.message.content) {
              if (block.type === 'text' && block.text) {
                // "Prompt is too long" が通常の応答テキストとして出力される場合を検出
                // ストリーミングせず、close ハンドラで日本語警告に変換する
                if (block.text.trim() === 'Prompt is too long') {
                  console.log(`[${aiTool}] ⚠️ "Prompt is too long" detected in stdout, suppressing`);
                  promptTooLong = true;
                  continue;
                }
                fullOutput += block.text;
                console.log(`[${aiTool}] +${block.text.length} chars`);
                onOutput(block.text, false);
              } else if (block.type === 'tool_use' && block.name) {
                console.log(`[${aiTool}] 🔧 Using tool: ${block.name}`);
                onOutput(`\n${tChat(options.language ?? DEFAULT_CHAT_LANGUAGE, 'progress.usingTool', { tool: block.name })}\n`, false);
              }
            }
          }
          // Extract text from streaming events (legacy format)
          else if (json.type === 'stream_event' &&
              json.event?.type === 'content_block_delta' &&
              json.event?.delta?.type === 'text_delta') {
            const deltaText = json.event.delta.text;
            fullOutput += deltaText;
            console.log(`[${aiTool}] +${deltaText.length} chars`);
            onOutput(deltaText, false);
          }
          // Also capture tool use for visibility (legacy format)
          else if (json.type === 'stream_event' &&
                   json.event?.type === 'content_block_start' &&
                   json.event?.content_block?.type === 'tool_use') {
            const toolName = json.event.content_block.name;
            console.log(`[${aiTool}] 🔧 Using tool: ${toolName}`);
            onOutput(`\n${tChat(options.language ?? DEFAULT_CHAT_LANGUAGE, 'progress.usingTool', { tool: toolName })}\n`, false);
          }
          // Capture result for final output
          else if (json.type === 'result') {
            console.log(`[${aiTool}] ✅ Complete (${json.duration_ms}ms)`);
          }
        } catch {
          // JSON パース失敗 → プレーンテキスト出力（Devin/Gemini/Aider/Codex）
          const trimmed = line.trim();
          // #347: Devin の初回起動バナー（Welcome to Devin CLI! 等）は AI の回答ではないため除外する。
          // 含めると fullOutput が汚染され「出力ゼロ」を条件にした安全網（#274/#329）が無効化される。
          if (trimmed && !(aiTool === 'devin' && isDevinBannerLine(trimmed))) {
            fullOutput += trimmed + '\n';
            onOutput(trimmed + '\n', false);
          }
        }
      }
    });

    // #282: devin 専用 stderr 分類（CHISEL_LOG_STDERR=1 の内部ログをライブ進捗 / エラー検出に振り分け）。
    // 例: "2026-07-24T07:34:22.891238Z  INFO toolbox::tools::write: Writing to file: X"
    const DEVIN_LOG_RE = /^\d{4}-\d{2}-\d{2}T\S+Z\s+(INFO|WARN|ERROR|DEBUG|TRACE)\s+([\w:]+):\s?(.*)$/;
    const classifyDevinStderrLine = (line: string) => {
      const m = line.match(DEVIN_LOG_RE);
      if (!m) {
        // #364 Phase1（1-A-2）: タイムスタンプなし行でも、直前にログ行が出ていて devinLastLogLevel が
        // '' でない場合（実測パターン: `warning: rejected a tool call that requires confirmation.` が
        // ログ行の直後に出る）拒否テキストなら握りつぶさず検出する。旧実装は devinLastLogLevel==='' の
        // ときしかこの行を残さず、拒否 warning が直前のログ行1本でも出ていれば丸ごと捨てていた
        // （Phase0.6実測で確認された「無言途中終了」の二重の握り潰しの一方）。
        if (isDevinToolRejectionText(line)) {
          devinToolRejectedInLog = true;
          console.log(`[devin] 🔒 tool rejection detected in log (untimestamped): ${line.trim()}`);
          return;
        }
        // タイムスタンプなし行: ログ外のプレーン stderr と ERROR の継続行のみ stderrOutput に残す
        // （WARN/INFO の継続行 = "Caused by:" 等のノイズは捨てる）
        if (devinLastLogLevel === '' && line.trim()) {
          stderrOutput += line + '\n';
          console.error(`[devin] stderr: ${line}`);
        } else if (devinLastLogLevel === 'ERROR' && line.trim()) {
          stderrOutput += line + '\n';
        }
        return;
      }
      const [, level, moduleName, message] = m;
      devinLastLogLevel = level;
      // ツール拒否の検出（#274 の平文 "A tool was rejected" はログモードでは出ないため置き換え、
      // 変更6: 実測(v3000.6.14)で確認済みの新パターンも isDevinToolRejectionText() でまとめて判定）
      if (isDevinToolRejectionText(message)) {
        devinToolRejectedInLog = true;
        console.log(`[devin] 🔒 tool rejection detected in log: ${message}`);
        return;
      }
      // ERROR はエラー情報として stderrOutput にも残す（stderrTail 表示・token+limit 検出用）
      if (level === 'ERROR') stderrOutput += `${moduleName}: ${message}\n`;
      // ツール実行ログ → ライブ進捗表示（⏳ prefix で最終メッセージから除外）
      if (moduleName.startsWith('toolbox::')) {
        const key = message.slice(0, 120);
        const now = Date.now();
        if (now - (devinLogReported.get(key) ?? 0) < 10_000) return;
        devinLogReported.set(key, now);
        const toolName = moduleName.split('::').pop() ?? 'tool';
        // #283: session_manager のノイズは空文字が返るので表示スキップ
        const formatted = formatDevinToolLog(toolName, message);
        if (formatted) onOutput(`⏳ ${formatted}\n`, false);
      }
      // それ以外（session_manager/telemetry 等のノイズ）は捨てる（量が多いため agent.log にも出さない）
    };

    proc.stderr?.on('data', (data) => {
      const text = data.toString();
      if (aiTool !== 'devin') {
        stderrOutput += text;
        console.error(`[${aiTool}] stderr: ${text}`);
        return;
      }
      // #282: devin は CHISEL_LOG_STDERR=1 で内部ログが stderr に流れる → 行単位で分類
      devinStderrLineBuffer += text;
      const lines = devinStderrLineBuffer.split('\n');
      devinStderrLineBuffer = lines.pop() ?? '';
      for (const line of lines) classifyDevinStderrLine(line);
    });

    // 今サイクル: 'close' は「プロセス終了」かつ「全 stdio が閉じた」ときにしか発火しない。
    // devin が起動した孫プロセス（gradle/kotlin daemon の java.exe 等）がパイプを継承したまま
    // 生き残ると 'close' は永久に来ず、ターンが確定しない（実測 92 分ハング）。
    // 'exit' を独立に観測し、猶予後にこちら側の読み書き端を destroy して maybeClose() を誘発する。
    proc.on('exit', (code, signal) => {
      processExited = true;
      console.log(`[${aiTool}] 'exit' received (code=${code}, signal=${signal}), waiting for stdio close`);
      if (turnEnded) return;
      exitFlushTimer = setTimeout(() => {
        if (turnEnded) return;
        console.warn(`[${aiTool}] ⚠️ 'close' not fired ${killTimings.exitFlushGraceMs}ms after exit, destroying stdio`);
        try { proc.stdin?.destroy(); } catch {}
        try { proc.stdout?.destroy(); } catch {}
        try { proc.stderr?.destroy(); } catch {}
        syntheticCloseTimer = setTimeout(() => {
          if (turnEnded) return;
          console.warn(`[${aiTool}] ⚠️ 'close' still not fired after stdio destroy, synthesizing close`);
          proc.emit('close', code, signal); // 実 exit の code/signal をそのまま渡す（close 本体の分岐条件を変えない）
        }, killTimings.syntheticCloseGraceMs);
      }, killTimings.exitFlushGraceMs);
    });

    proc.on('close', async (code, signal) => {
      // Devin のスレッド跨ぎ文脈汚染サイクル: devin セッション ID の確定ロジックを非同期化した
      // （旧 execSync → fetchDevinSessionEntries/listDevinSessionOwners の await）ため、このハンドラ
      // 自体を async にした。EventEmitter は listener の戻り値を待たないため、他の 'close' listener
      // や外側の Promise executor には影響しない（`resolve(result)` は本ハンドラ内の後続処理として
      // そのまま await の後に実行される）。
      // 今サイクル: close は「自然発火」「stdio destroy 後の発火」「watchdog による合成」の
      // 3 経路から来る。385 行の本体はリファクタせず、ここで 1 回だけに絞る。
      if (turnEnded) {
        console.log(`[${aiTool}] duplicate close ignored (code=${code}, signal=${signal})`);
        return;
      }
      turnEnded = true;
      clearTurnTimers();
      console.log(`[${aiTool}] Process exited with code ${code}, signal ${signal}`);

      // 2026-10-27 サイクル2（plan→exec resume）: gemini は claude SDK/codex と異なり JSONL 出力から
      // セッション ID を拾えないため、このターンで実際に --session-id / --resume に渡した ID から
      // 確定する。以降の全完了経路（onOutput(..., result.extractedSessionId) が16箇所）が自動的に運ぶ。
      // fullOutput が空（起動失敗・早期終了等）のターンでは常に undefined（fail-closed、core#383 と同じ方針）。
      if (aiTool === 'gemini') {
        result.extractedSessionId = resolveGeminiAiSessionId({
          producedOutput: fullOutput.trim().length > 0,
          newSessionId: geminiSessionIdUsed,
          resumeSessionId: geminiResumedSessionId,
        });
      }

      // #276: 進捗タイマー停止 + ATIF エクスポートファイルの後始末
      if (devinHeartbeatTimer) { clearInterval(devinHeartbeatTimer); devinHeartbeatTimer = null; }
      if (devinExportPollTimer) { clearInterval(devinExportPollTimer); devinExportPollTimer = null; }
      // #308: Codex ハートビート停止
      if (codexHeartbeatTimer) { clearInterval(codexHeartbeatTimer); codexHeartbeatTimer = null; }
      // opencode CLI 統合サイクル: ハートビート停止
      if (opencodeHeartbeatTimer) { clearInterval(opencodeHeartbeatTimer); opencodeHeartbeatTimer = null; }
      // #281: ファイル変更ウォッチャ停止
      if (devinFsWatcher) { try { devinFsWatcher.close(); } catch {} devinFsWatcher = null; }
      // #281: ATIF は turn 終了時に一括書き出しされるため、削除する前に読んで実行ステップまとめを作る
      // Devin モデル選択サイクル・サイクル B（変更4/変更5）: パースは devin-atif.ts に委譲済み。
      // ここで result.usageData / devinAtifModelName / devinAtifModelId も一緒に確定させる。
      // 15箇所ある result.usageData 読み取り（コスト上限・SIGTERM・#329フラグ再試行・#274 plan tool-rejected
      // の早期 return 経路含む）より前にこの代入が実行されることが重要。
      if (devinExportPath && fs.existsSync(devinExportPath)) {
        try {
          const digest = readDevinTurnDigest(devinExportPath, options.language ?? DEFAULT_CHAT_LANGUAGE, devinAtifStepOffsetAtStart);
          if (digest) {
            devinStepSummary = digest.summaryText;
            devinAtifModelName = digest.modelName;
            devinAtifModelId = digest.modelId;
            // 2026-10-08 新設: modelId（steps[].extra.generation_model）も usage（final_metrics）も
            // 取れず、modelName（agent.model_name）だけ取れている状態 = 古い Devin CLI の簡易形式 ATIF。
            devinAtifDegraded = !digest.modelId && !digest.usage && !!digest.modelName;
            devinAtifEndedWithoutAnswer = digest.endedWithoutAnswer;
            devinAtifRejectionEvidence = digest.rejectionEvidence;
            devinAtifBlockedCommands = digest.blockedCommands;
            // #365: 今回ターン終了時点の累計ステップ数。次ターンのオフセットとして保存するため
            // close ハンドラの外（セッション ID 保存箇所）まで持ち越す。
            devinAtifTotalSteps = digest.totalSteps;
            // 料金可視化サイクル: durationMs は digest.usage の有無に関わらず必ず記録する
            // （旧実装は digest.usage が null だと usageData 自体を作らず、Duration 表示が
            // 常に「-」になっていた。durationMs 単体でも Conversations 一覧の表示に使える）。
            const devinDurationMs = Date.now() - devinTurnStartedAt;
            if (digest.usage) {
              const modelKey = digest.modelId ?? digest.modelName ?? 'devin';
              // Usage 累計補正サイクル: resume で ATIF が過去ターンを含む場合、final_metrics はセッション累計になる。
              // 今回ターン分だけを usage に記録し、累計は cumulativeUsage に残す（devin-atif.ts resolveAtifTurnUsage）。
              devinAtifCumulativeUsage = digest.usage;
              const turnUsage = resolveAtifTurnUsage({
                totals: digest.usage,
                stepMetrics: digest.stepMetrics,
                resumed: !!devinResumedSessionId,
                stepOffset: devinAtifStepOffsetAtStart,
                totalSteps: digest.totalSteps,
                prevTotals: devinAtifUsageOffsetAtStart,
              });
              if (turnUsage.mode !== 'total') {
                console.log(`[devin] usage mode=${turnUsage.mode} turn(in=${turnUsage.usage.input_tokens}, out=${turnUsage.usage.output_tokens}) cumulative(in=${digest.usage.input_tokens}, out=${digest.usage.output_tokens})`);
              }
              result.usageData = {
                usage: { ...turnUsage.usage },
                modelUsage: { [modelKey]: { ...turnUsage.usage } },
                model: modelKey,
                durationMs: devinDurationMs,
                tool: 'devin',
                usageMode: turnUsage.mode,
                ...(turnUsage.mode !== 'total' ? { cumulativeUsage: { ...digest.usage } } : {}),
              };
            } else {
              // usage は取れなかったが、モデル名自体は agent.model_name 等から取れている場合がある
              const devinFallbackModelKey = digest.modelId ?? digest.modelName ?? undefined;
              result.usageData = {
                durationMs: devinDurationMs,
                tool: 'devin',
                ...(devinFallbackModelKey ? { model: devinFallbackModelKey } : {}),
              };
            }
            if (digest.permissionMode) {
              // permission_mode はチャットには出さず console ログのみ（診断用）
              console.log(`[devin] permission_mode=${digest.permissionMode}`);
            }
          }
        } catch {}
      }
      // #368 Phase1-4: ATIF export ファイルの削除はここでは行わず、下の devinTurnFailed 判定後
      // （devin ブロック内）へ移動した。失敗ターンではファイルを温存し事後調査できるようにする。
      // #277: 実行時間上限タイマー停止
      if (devinLimitTimer) { clearTimeout(devinLimitTimer); devinLimitTimer = null; }

      // #282: devin stderr 行バッファの残りをフラッシュ（末尾改行なしの拒否ログ等の取りこぼし防止）
      if (aiTool === 'devin' && devinStderrLineBuffer.trim()) {
        classifyDevinStderrLine(devinStderrLineBuffer);
        devinStderrLineBuffer = '';
      }

      // #275: 改行なしで終わった最終出力の取りこぼし防止（lineBuffer フラッシュ）。
      // stdout ハンドラは改行区切りで処理し「最後の不完全な行」を lineBuffer に残すが、
      // close 時にこれをフラッシュしていなかったため、末尾改行なしの短い応答が丸ごと破棄され
      // exit 0 でも fullOutput 空 →「(No response from AI)」になっていた（Devin の1行応答等）。
      // JSON パース可能な残骸（stream-json メタデータ）は従来どおり捨てる。
      // #308: Codex は独自の JSONL パーサ（for ループ内で完結）を持つため、
      // ここでの汎用フラッシュは対象外にする（末尾の不完全な JSON 断片がそのまま表示されるのを防ぐ）
      if (aiTool !== 'codex' && lineBuffer.trim()) {
        const leftover = lineBuffer.trim();
        lineBuffer = '';
        let isJsonMeta = false;
        try { JSON.parse(leftover); isJsonMeta = true; } catch {}
        if (!isJsonMeta) {
          console.log(`[${aiTool}] 📦 Flushing ${leftover.length} chars from line buffer at close`);
          fullOutput += leftover + '\n';
          onOutput(leftover + '\n', false);
        }
      }

      // Devin: 一時ファイル（プロンプト + agent-config）削除 + セッション ID 取得・保存
      // ただし resume（-r）が出力ゼロで終わった場合はセッション ID を再保存しない（壊れた ID の温存防止）
      const devinResumeEmpty = aiTool === 'devin' && !!devinResumedSessionId && fullOutput.trim().length === 0;
      // #274: 出力ゼロで終わった実行（resume に限らず新規も含む）はセッション ID を保存しない。
      // 失敗セッション（ツール拒否→panic 等）を保存すると次回 resume で毎回 panic するループを断つ。
      const devinOutputEmpty = aiTool === 'devin' && fullOutput.trim().length === 0;
      if (aiTool === 'devin') {
        // #364 Phase1（1-A-6）: 異常終了時は一時ファイル（プロンプト+plan-config）を無条件削除せず残す。
        // Phase0.6 の Step F1 でユーザーが config を目視確認しようとした際、正常終了と同じ扱いで
        // 無条件削除していたため検証不能だった（実際 cfg-363.json は#363の生成物ではなく古いビルドの残骸
        // だった）反省。旧名（--agent-config 時代）の残骸掃除だけは無条件のまま維持する。
        // #368 Phase1-4: 「出力ゼロ + exit 0」（無言終了）も失敗扱いに加える。この場合の ATIF export
        // ファイルは事後調査の最有力手がかりのため、他の一時ファイルと同じ保全ルールに乗せる。
        const devinTurnFailed =
          code !== 0 ||
          isDevinToolRejectionText(stderrOutput) ||
          devinToolRejectedInLog ||
          (devinAtifRejectionEvidence !== null && isDevinToolRejectionText(devinAtifRejectionEvidence)) ||
          (fullOutput.trim().length === 0 && code === 0);
        const devinPromptTempPath = path.join(os.tmpdir(), `devrelay-prompt-${sessionId}.txt`);
        // サイクルG（G-9）: 一時セッション（isolated/legacy とも）は失敗ターンでも調査用に
        // 残さず必ず消す（借り手の質問文を所有者機の /tmp に残さない）。対話セッションのみ
        // 従来どおり事後調査のために残す。
        if (devinTurnFailed && options.persistProjectState !== false) {
          console.log(`[devin] ⚠️ Turn failed, keeping temp files for inspection: ${devinPromptTempPath}${devinExportPath ? ` / ${devinExportPath}` : ''}`);
        } else {
          try { fs.unlinkSync(devinPromptTempPath); } catch {}
          if (devinExportPath) { try { fs.unlinkSync(devinExportPath); } catch {} }
        }
        // #347: 旧名（--agent-config 時代）の残骸も掃除する。次サイクル以降に削除してよい。
        try { fs.unlinkSync(path.join(os.tmpdir(), `devrelay-devin-agent-config-${sessionId}.json`)); } catch {}
        // Devin のスレッド跨ぎ文脈汚染サイクル: 旧実装は「cwd 一致・last_activity_at 最新」の
        // 1 件を無条件にこのスレッドの scope dir へ保存しており、並行実行や last_activity_at の
        // 型（ISO8601 文字列だと旧比較器が NaN になりソート無効化）次第で他スレッドの Devin
        // セッション ID を誤って保存しうる構造的な欠陥があった（実機報告: スレッド切替後に
        // 前スレッドの文脈を引きずる）。resume したターンは今回のセッション ID が既知のため
        // list を叩かない。新規セッションのターンのみ、spawn 前のスナップショットとの差分で
        // 「今回新しく現れた ID」を特定し、差分が取れない/曖昧な場合はタイムスタンプ最新へ
        // フォールバックするか、採用を見送る（`pickDevinSessionId()`、純関数本体は
        // devin-session-pick.ts）。
        try {
          // 今サイクル: kill が効かず強制確定したターンでは execSync 相当の外部プロセス呼び出しを
          // イベントループ上で待たせない（agent 全体が固まる事故を避ける）。
          if (!devinOutputEmpty && !forcedFinalize) {
            if (isDevinSessionPickLegacy()) {
              // キルスイッチ ON: 新方式に未知の不具合が見つかった場合の緊急ロールバック。
              // 旧実装どおり「cwd 一致・last_activity_at 最新」1 件を無条件採用する。
              const listOutput = execSync(`${command} list --format json`, {
                cwd: projectPath, encoding: 'utf-8', timeout: 10000, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true,
              });
              const sessions = JSON.parse(listOutput);
              const normalizedPath = projectPath.replace(/\\/g, '/').toLowerCase();
              const latest = sessions
                .filter((s: any) => s.working_directory?.replace(/\\/g, '/').toLowerCase() === normalizedPath)
                .sort((a: any, b: any) => (b.last_activity_at || 0) - (a.last_activity_at || 0))[0];
              // サイクルG（G-5）: isolated/legacy の一時セッションは所有者の Devin 状態を書かない。
              if (latest?.id && options.persistProjectState !== false) {
                saveDevinSessionId(projectPath, latest.id, options.agentScopeId).catch(() => {});
                const devinActualModelForSave = devinAtifModelId ?? devinAtifModelName;
                if (devinActualModelForSave) {
                  saveDevinModel(projectPath, devinActualModelForSave, options.agentScopeId).catch(() => {});
                }
                saveDevinAtifStepOffset(projectPath, devinAtifTotalSteps, options.agentScopeId, devinAtifCumulativeUsage as Record<string, number> | null).catch(() => {});
                saveDevinPermissionMode(projectPath, devinEffectivePermissionMode ?? '', options.agentScopeId).catch(() => {});
              }
            } else {
              const currentScopeKey = options.agentScopeId ?? 'default';
              // resume ターンは devin list を一切叩かない（pickDevinSessionId() の 'resumed' 分岐が
              // afterEntries/beforeIds を見ずに即座に確定するため、取得自体が不要）。
              const afterEntries = devinResumedSessionId ? [] : (await fetchDevinSessionEntries(command, projectPath, 10000)) ?? [];
              const devinOwners = devinResumedSessionId ? null : await listDevinSessionOwners(projectPath);
              const pick = pickDevinSessionId({
                resumedId: devinResumedSessionId,
                beforeIds: devinSessionIdsBeforeSpawn,
                afterEntries,
                ownedByOtherScope: (id) => {
                  const owner = devinOwners?.get(id);
                  return !!owner && owner !== currentScopeKey;
                },
              });
              if (pick.id) {
                console.log(`[devin] Session ID decided: ${pick.id} (reason=${pick.reason}, scope=${currentScopeKey})`);
                // サイクルG（G-5）: isolated/legacy の一時セッションは所有者の Devin 状態を書かない
                // （decided ログ自体は機体ローカルの診断用途のため常に出す）。
                if (options.persistProjectState !== false) {
                  saveDevinSessionId(projectPath, pick.id, options.agentScopeId).catch(() => {});
                  // 2026-10-02 修正: 次回のモデル一致判定のため、今回「要求した」モデルではなく
                  // ATIF で実測できた「実際に動いた」モデルをセッション ID と並べて保存する。
                  // 要求値を保存すると、Devin が要求モデルを黙って別モデルへ振り替えた場合に
                  // 「要求は毎回同じだから一致」と誤判定し続け、誤ったモデルのまま resume が
                  // 永久に固定されてしまう（2026-10-02 実機事故）。実測できなかった場合は保存を
                  // スキップする（前回までの実測値をそのまま残し、未知の値で上書きしない）。
                  const devinActualModelForSave = devinAtifModelId ?? devinAtifModelName;
                  if (devinActualModelForSave) {
                    saveDevinModel(projectPath, devinActualModelForSave, options.agentScopeId).catch(() => {});
                  }
                  // #365: 今回ターン終了時点の累計ステップ数を次ターンのオフセットとして保存する。
                  // devinOutputEmpty（resume 空振りを含む）ガードの内側のため、失敗ターンでは保存されない。
                  saveDevinAtifStepOffset(projectPath, devinAtifTotalSteps, options.agentScopeId, devinAtifCumulativeUsage as Record<string, number> | null).catch(() => {});
                  // #368 Phase2a: 次回の resume 時にパーミッションモードの一致を判定するため、今回使ったモードも並べて保存する
                  saveDevinPermissionMode(projectPath, devinEffectivePermissionMode ?? '', options.agentScopeId).catch(() => {});
                }
              } else if (pick.reason !== 'none') {
                // 'ambiguous'/'ownedByOtherScope': 誤った ID を固定化するより未保存のほうが安全。
                // 次ターンは新規セッションになるが、Devin は会話履歴を常にプロンプトへ注入するため
                // 文脈自体は維持される（connection.ts の非 Claude 常時履歴注入）。
                console.warn(`[devin] ⚠️ Skipped saving session ID (reason=${pick.reason}, scope=${currentScopeKey})`);
              }
            }
          }
        } catch (err) {
          console.warn(`[devin] Could not retrieve session ID:`, (err as Error).message);
        }
      }

      // スタートアップタイムアウトをクリア（正常終了時）
      if (startupTimeoutTimer) {
        clearTimeout(startupTimeoutTimer);
        startupTimeoutTimer = null;
      }

      // プロセス参照をクリア（キャンセル済み判定のため exitCode は残る）
      // 今サイクル: session.process が「今回の proc」と一致する場合のみクリアする（H3 の修正）。
      // AiSession はターンをまたいで再利用されるため、無条件クリアだと古いターンの close が
      // 新しいターンの process 参照を消してしまい、以後 requestKill / c が無言で失敗していた。
      if (session && session.process === proc) {
        session.process = null as any;
        session.requestKill = undefined;
      }

      // 今サイクル: kill しても停まらず強制確定したターンでは、孤児プロセスが残っている
      // 可能性をチャットに警告する（RC3 の安全網が発動したことをユーザーに伝える）。
      if (forcedFinalize) {
        onOutput(
          `${tChat(options.language ?? DEFAULT_CHAT_LANGUAGE, 'ai.killEscalationFailed', {
            tool: aiTool,
            pid: String(proc.pid ?? '?'),
          })}\n`,
          false
        );
      }

      // #277: 実行時間 / ステップ数の上限で停止したケース（課金暴走の抑止）。
      // SIGTERM キャンセル判定より前に置く（Windows は kill 後 signal が null になる場合があるためフラグで判定）。
      if (devinRuntimeLimitHit || devinStepLimitHit) {
        const reason = devinRuntimeLimitHit
          ? `実行時間上限 ${devinMaxRuntimeMin} 分`
          : `ステップ数上限 ${devinMaxSteps} 回`;
        console.log(`[devin] ⏸️ Stopped by ${reason}`);
        if (!completionSent) {
          completionSent = true;
          const partial = fullOutput.trim() ? `\n\n[途中までの出力]\n${fullOutput.trim()}` : '';
          onOutput(
            `⏸️ Devin を${reason}で停止しました（課金暴走の抑止）。\n` +
            `Devin は完了時にしか結果を出力しないため途中結果は表示できませんが、` +
            `ファイル変更等はすでに行われている可能性があります。続行する場合は続きを指示してください。\n` +
            `（上限変更: config.yaml の aiTools.devin.maxRuntimeMinutes / maxSteps、0 で無制限・無効）${partial}`,
            true,
            result.usageData
          );
        }
        resolve(result);
        return;
      }

      // SIGTERM によるキャンセル検出
      if (signal === 'SIGTERM') {
        if (result.resumeFailed) {
          // スタートアップタイムアウトによる kill → リトライに任せる
          console.log(`[${aiTool}] ⚠️ Resume startup timeout, will retry without --resume`);
        } else {
          console.log(`[${aiTool}] ⛔ Process was cancelled`);
        }
        if (!completionSent) {
          completionSent = true;
          onOutput('', true, result.usageData, result.extractedSessionId);
        }
        resolve(result);
        return;
      }

      // #329: devin CLI が非対応フラグを渡された場合（バージョン差異で --agent-config 等が存在しない）、
      // clap が exit code 2 で即死し stdout 空 → 既存のどの分岐にも該当せず汎用「(No response from AI)」に
      // 落ちて実際のエラーが握りつぶされていた。明示検出して自動リトライ（フラグを1つ外して最大2回）する。
      const devinUnknownFlagMatch = aiTool === 'devin' && fullOutput.trim().length === 0
        ? stderrOutput.match(/unexpected argument '(--[a-z-]+)'/i)
        : null;
      if (devinUnknownFlagMatch) {
        const droppedFlag = devinUnknownFlagMatch[1];
        const alreadyDropped = options.devinDroppedFlags ?? [];
        const lang = options.language ?? DEFAULT_CHAT_LANGUAGE;
        if (!alreadyDropped.includes(droppedFlag) && alreadyDropped.length < 2) {
          console.log(`[devin] ⚠️ Unknown flag '${droppedFlag}' rejected by CLI (code ${code}), retrying without it`);
          completionSent = true;
          onOutput(`${tChat(lang, 'devin.unknownFlagRetry', { flag: droppedFlag })}\n`, false);
          const fallbackOptions: SendPromptOptions = {
            ...options,
            devinDroppedFlags: [...alreadyDropped, droppedFlag],
          };
          sendPromptToAi(sessionId, prompt, projectPath, aiTool, claudeSessionId, config, onOutput, fallbackOptions)
            .then((fallbackResult) => resolve(fallbackResult))
            .catch((err) => {
              console.error(`[devin] unknown-flag retry failed: ${(err as Error).message}`);
              if (fullOutput.length === 0) {
                onOutput('(No response from AI)', true, result.usageData, result.extractedSessionId);
              }
              resolve(result);
            });
          return;
        }
        // リトライ済みでも解消しない → 「(No response from AI)」ではなく実際の stderr を明示して停止
        if (!completionSent) {
          completionSent = true;
          const stderrTail = stderrOutput.trim().split('\n').slice(-5).join('\n');
          onOutput(tChat(lang, 'devin.unknownFlagFailed', { flag: droppedFlag, stderr: stderrTail }), true, result.usageData, result.extractedSessionId);
        }
        resolve(result);
        return;
      }

      // 2026-10-27 Phase 2: Gemini CLI が `--approval-mode`/`--yolo` を未知の引数として拒否した場合
      // （probe が誤判定していた、または probe 自体が通っていてもバージョンにより実際は非対応等）、
      // yargs が `Unknown arguments: approval-mode, approvalMode` 等で exit 1・stdout 空になる。
      // #329 の devinUnknownFlagMatch と同じ流儀でフラグを1つ外して最大2回まで自動リトライする。
      // 2026-10-27 サイクル2: `--session-id`/`--resume` も同じ機構（同じ geminiDroppedFlags・同じ上限2個）
      // に乗せる（probe 誤判定時の自己修復、D1/D2 のセッション引数も対象）。
      const geminiUnknownArgMatch = aiTool === 'gemini' && fullOutput.trim().length === 0
        ? stderrOutput.match(/Unknown arguments?:\s*([^\n]+)/i)
        : null;
      if (geminiUnknownArgMatch) {
        const rawArgs = geminiUnknownArgMatch[1];
        const droppedFlag = /approval-?mode/i.test(rawArgs) ? '--approval-mode'
          : /\byolo\b/i.test(rawArgs) ? '--yolo'
          : /session-?id/i.test(rawArgs) ? '--session-id'
          : /\bresume\b/i.test(rawArgs) ? '--resume'
          : null;
        const lang = options.language ?? DEFAULT_CHAT_LANGUAGE;
        if (droppedFlag) {
          const alreadyDropped = options.geminiDroppedFlags ?? [];
          if (!alreadyDropped.includes(droppedFlag) && alreadyDropped.length < 2) {
            console.log(`[gemini] ⚠️ Unknown flag '${droppedFlag}' rejected by CLI (code ${code}), retrying without it`);
            completionSent = true;
            onOutput(`${tChat(lang, 'gemini.unknownFlagRetry', { flag: droppedFlag })}\n`, false);
            const fallbackOptions: SendPromptOptions = {
              ...options,
              geminiDroppedFlags: [...alreadyDropped, droppedFlag],
            };
            sendPromptToAi(sessionId, prompt, projectPath, aiTool, claudeSessionId, config, onOutput, fallbackOptions)
              .then((fallbackResult) => resolve(fallbackResult))
              .catch((err) => {
                console.error(`[gemini] unknown-flag retry failed: ${(err as Error).message}`);
                if (fullOutput.length === 0) {
                  onOutput('(No response from AI)', true, result.usageData, result.extractedSessionId);
                }
                resolve(result);
              });
            return;
          }
          // リトライ済みでも解消しない → 「(No response from AI)」ではなく実際の stderr を明示して停止
          if (!completionSent) {
            completionSent = true;
            const stderrTail = stderrOutput.trim().split('\n').slice(-5).join('\n');
            onOutput(tChat(lang, 'gemini.unknownFlagFailed', { flag: droppedFlag, stderr: stderrTail }), true, result.usageData, result.extractedSessionId);
          }
          resolve(result);
          return;
        }
        // 未知のフラグ名をマッピングできない場合は通常の ai.cliFailed 経路へフォールスルーする
      }

      // 2026-10-27 サイクル2（D3、plan→exec resume）: Gemini CLI がセッション関連エラー（exit code 42）
      // で終了した場合の分類。静かなフォールバック禁止（#325）: `resumeFailed` に乗せて
      // connection.ts の既存リトライ機構（プラン本文の再注入 + --resume 無しでの再実行）に合流しつつ、
      // 1 行だけ理由を知らせる。リトライは別の UUID を採番し直すため（分岐内で crypto.randomUUID()
      // している）、同じ argv で再 spawn して 42 を繰り返すことはない。
      const geminiSessionFailure = aiTool === 'gemini' && fullOutput.trim().length === 0
        ? classifyGeminiSessionFailure({ exitCode: code, stderr: stderrOutput })
        : 'none';
      if (geminiSessionFailure !== 'none' && !completionSent) {
        completionSent = true;
        result.resumeFailed = true;
        const lang = options.language ?? DEFAULT_CHAT_LANGUAGE;
        const key = geminiSessionFailure === 'resumeInvalid' ? 'gemini.resumeInvalid' : 'gemini.sessionIdCollision';
        onOutput(`${tChat(lang, key)}\n`, false);
        resolve(result);
        return;
      }

      // 2026-10-27: Gemini API が「このモデルは廃止/提供終了」と 404 を返した場合、二重エスケープされた
      // 生 JSON ではなく次の一手を提示する（gemini-user 機体で発覚。旧 CLI の既定モデル
      // `gemini-2.5-pro` が Google 側で提供終了されていた。DevRelay 側が `-m` を明示指定していない
      // ケースでも CLI 自身の既定モデルが廃止されていれば起きるため、`--approval-mode` 根治後も残る）。
      const geminiModelUnavailable = aiTool === 'gemini' && fullOutput.trim().length === 0
        ? detectGeminiModelUnavailable(stderrOutput)
        : null;
      if (geminiModelUnavailable && !completionSent) {
        completionSent = true;
        const lang = options.language ?? DEFAULT_CHAT_LANGUAGE;
        const suggestedModel = geminiModelUnavailable.recommendedModel ?? 'gemini-3.1-pro-preview';
        onOutput(tChat(lang, 'gemini.modelUnavailable', { model: geminiModelUnavailable.model, suggestedModel }), true, result.usageData, result.extractedSessionId);
        resolve(result);
        return;
      }

      // Devin: resume（-r）が出力ゼロで終了（exit code 不問）→ セッション ID を破棄して新規セッションでリトライ
      // -r + -p/--agent-config の組み合わせで CLI がエラーも出力も出さず正常終了扱いで空振りするケースの対処
      if (devinResumeEmpty) {
        console.log(`[devin] ⚠️ Resumed session produced no output (code ${code}), clearing session ID and retrying fresh`);
        result.resumeFailed = true;
        // クリア完了後に resolve（後続リトライの loadDevinSessionId と競合させない）。onOutput は呼ばずリトライに完了通知を任せる
        // このサイクル(S1): セッションIDとモデルは常に対で扱う不変条件のため、モデルも一緒にクリアする
        // #365: ATIF 累計ステップ数オフセットも三つ目の要素として同時にクリアする（新規セッションでは0から数え直す）
        // サイクルG（G-5）: isolated/legacy の一時セッションは所有者の Devin 状態を削除しない
        // （クリアせず result を返すのみ。次回の読み出し判定自体も projectStateRead でガード済みのため、
        // isolated が同じ古いセッション ID を resume し続けることもない）。
        if (options.persistProjectState !== false) {
          Promise.all([clearDevinSessionId(projectPath, options.agentScopeId), clearDevinModel(projectPath, options.agentScopeId), clearDevinAtifStepOffset(projectPath, options.agentScopeId), clearDevinPermissionMode(projectPath, options.agentScopeId)]).finally(() => resolve(result));
        } else {
          resolve(result);
        }
        return;
      }

      // #308: Codex: resume した thread が出力ゼロで終了 → セッションファイルが古くなっている（Session not found 等）
      // 可能性があるため、thread_id を破棄して新規スレッドでリトライする（devin と同じ設計、resumeFailed 汎用機構に乗せる）
      const codexResumeEmpty = aiTool === 'codex' && !!codexResumedThreadId && fullOutput.trim().length === 0;
      if (codexResumeEmpty) {
        console.log(`[codex] ⚠️ Resumed thread produced no output (code ${code}), clearing session ID and retrying fresh`);
        result.resumeFailed = true;
        // サイクルG（G-5）: isolated/legacy の一時セッションは所有者の codex-session-id を削除しない。
        if (options.persistProjectState !== false) {
          clearCodexSessionId(projectPath, options.agentScopeId).finally(() => resolve(result));
        } else {
          resolve(result);
        }
        return;
      }

      // opencode CLI 統合サイクル: resume したセッションが見つからない場合（実機確認済み:
      // --format json でも非 JSON の "Session not found" が stderr に出て exit 1）、
      // セッション ID を破棄して新規セッションでリトライする（codex と同じ resumeFailed 汎用機構）
      if (aiTool === 'opencode' && opencodeResumedSessionId) {
        const opencodeFailureKind = classifyOpencodeFailure({ exitCode: code, stderr: stderrOutput });
        if (opencodeFailureKind === 'sessionNotFound') {
          console.log(`[opencode] ⚠️ Resumed session not found, clearing session ID and retrying fresh`);
          result.resumeFailed = true;
          const lang = options.language ?? DEFAULT_CHAT_LANGUAGE;
          onOutput(`${tChat(lang, 'opencode.sessionNotFound')}\n`, false);
          if (options.persistProjectState !== false) {
            clearOpencodeSessionId(projectPath, options.agentScopeId).finally(() => resolve(result));
          } else {
            resolve(result);
          }
          return;
        }
      }

      // opencode CLI 統合サイクル: type:"error" イベント（無効なモデル指定等）を受信した場合は
      // 理由を明示して完了通知する（実機確認済み: error.data.message）
      // 本文が届いているときはここで打ち切らず、下の通常完了で警告を添える（2026-12-08）
      const opencodeErrorOutcome = decideOpencodeErrorOutcome({ errorMessage: opencodeErrorMessage, hasText: opencodeSawText });
      if (aiTool === 'opencode' && opencodeErrorOutcome === 'fail' && !completionSent) {
        completionSent = true;
        const lang = options.language ?? DEFAULT_CHAT_LANGUAGE;
        onOutput(`${tChat(lang, 'opencode.modelUnavailable', { model: opencodeModelForUsage, message: opencodeErrorMessage })}\n`, true, result.usageData, result.extractedSessionId);
        resolve(result);
        return;
      }

      // #308: Codex: turn.failed イベントを受信した場合は理由を明示して完了通知
      if (aiTool === 'codex' && codexTurnFailed && !completionSent) {
        completionSent = true;
        onOutput(`⚠️ Codex の実行が失敗しました: ${codexTurnFailedMessage}`, true, result.usageData, result.extractedSessionId);
        resolve(result);
        return;
      }

      // "Prompt is too long" エラーを stdout（promptTooLong フラグ）+ stderr 両方から検出
      const isPromptTooLong = promptTooLong ||
        stderrOutput.includes('Prompt is too long') ||
        (stderrOutput.toLowerCase().includes('token') && stderrOutput.toLowerCase().includes('limit'));

      if (isPromptTooLong) {
        console.log(`[${aiTool}] ⚠️ Prompt too long error detected (stdout=${promptTooLong}, stderr=${stderrOutput.includes('Prompt is too long')})`);
        if (options.resumeSessionId) {
          // --resume でセッションが長すぎる → retry に任せる（新規セッションで再試行）
          console.log(`[${aiTool}] ⚠️ --resume session too long, flagging for retry without session ID`);
          result.resumeFailed = true;
          resolve(result);
          return;
        }
        // --resume なし → 日本語の警告メッセージを送信
        if (!completionSent) {
          completionSent = true;
          onOutput('⚠️ プロンプトが長すぎます。`x` コマンドで会話履歴をクリアしてください。', true, result.usageData, result.extractedSessionId);
        }
        resolve(result);
        return;
      }

      // Detect --resume failure: exit code 1 + no output → retry に任せるため onOutput を呼ばない
      if (code === 1 && fullOutput.length === 0 && options.resumeSessionId) {
        console.log(`[${aiTool}] ⚠️ --resume failed, flagging for retry without session ID`);
        result.resumeFailed = true;
        resolve(result);
        return;
      }

      // Detect API error with --resume: exit code 1 + error output (e.g., "API Error: 500 ...")
      // Flag as resumeFailed so the caller clears the session ID and retries fresh
      if (code === 1 && options.resumeSessionId && fullOutput.includes('API Error:')) {
        console.log(`[${aiTool}] ⚠️ API error with --resume, flagging for retry without session ID`);
        result.resumeFailed = true;
        // Still send the error output to the user so they know what happened
        if (!completionSent) {
          completionSent = true;
          onOutput('', true, result.usageData, result.extractedSessionId);
        }
        resolve(result);
        return;
      }

      // #368 Phase1-5: Devin プランモードでの拒否・無言終了の理由を優先順位付きで1つ選んで返す。
      // 優先順位: 拒否されたコマンド特定（extractBlockedCommands）→ ATIF observation 抜粋
      // （extractRejectionEvidence）→ stderr/ログの拒否検出 → 無言終了検知（endedWithoutAnswer）。
      // どれにも該当しなければ null（呼び出し側でフォールバック文言を出す）。
      // #304 型の同期漏れ再発防止のため、Block A（完全無出力、直後）/ Block B（プランモード無言終了、
      // 完了ブロック内）の2箇所から呼ぶ単一情報源として切り出した。自動リトライは追加しない
      // （#364 の判断を維持、二重課金回避）。
      const emitDevinPlanDiagnosis = (): string | null => {
        const lang = options.language ?? DEFAULT_CHAT_LANGUAGE;
        if (devinAtifBlockedCommands.length > 0) {
          return tChat(lang, 'devin.blockedCommands', { commands: devinAtifBlockedCommands.join('\n   ') });
        }
        if (devinAtifRejectionEvidence !== null && isDevinToolRejectionText(devinAtifRejectionEvidence)) {
          return tChat(lang, 'devin.rejectionEvidence', { evidence: devinAtifRejectionEvidence });
        }
        if (isDevinToolRejectionText(stderrOutput) || devinToolRejectedInLog) {
          const stderrTail = stderrOutput.trim().split('\n').slice(-5).join('\n');
          return tChat(lang, 'devin.planToolRejectedNoRetry', { stderrTail });
        }
        if (devinAtifEndedWithoutAnswer) {
          return tChat(lang, 'devin.planTurnTruncated', { tool: aiTool });
        }
        return null;
      };

      // #275: フラッシュ後もなお Devin が出力ゼロ + exit 0 で終わった場合は「(No response from AI)」でなく
      // 具体的な案内を出す（処理自体は実行された可能性を伝える。exec 自動リトライは二重実行の危険があるため行わない）
      // #368 Phase1-5: ハードコード日本語1文だけだったものを emitDevinPlanDiagnosis() の判定結果へ差し替え、
      // どれにも該当しなかった場合のみ新規 i18n キー devin.emptyExitZero にフォールバックする。
      if (aiTool === 'devin' && fullOutput.trim().length === 0 && code === 0 && !completionSent) {
        completionSent = true;
        const lang = options.language ?? DEFAULT_CHAT_LANGUAGE;
        const diagnosis = emitDevinPlanDiagnosis();
        const stderrTail = stderrOutput.trim() ? `\n\n[stderr]\n${stderrOutput.trim().split('\n').slice(-5).join('\n')}` : '';
        onOutput(
          diagnosis ?? tChat(lang, 'devin.emptyExitZero', { stderrTail }),
          true,
          result.usageData
        );
        resolve(result);
        return;
      }

      if (!completionSent) {
        completionSent = true;
        if (fullOutput.length === 0) {
          // #344: 汎用「(No response from AI)」で実エラーを握りつぶさないよう、既存の分岐（unknownFlag
          // の自動リトライ・devin の exit 0 空応答案内等、いずれもこの手前で既に return 済み）は
          // 一切変更せず、それらに該当しなかった残りのケースだけを分類して案内する。
          const cliFailure = classifyCliFailure({ exitCode: code, stdoutLength: fullOutput.length, stderr: stderrOutput });
          const lang = options.language ?? DEFAULT_CHAT_LANGUAGE;
          if (cliFailure.kind === 'commandNotFound') {
            onOutput(tChat(lang, 'ai.cliNotFound', { tool: aiTool, command }), true, result.usageData, result.extractedSessionId);
          } else if (cliFailure.kind === 'emptyNonZero' && aiTool === 'devin' && isWorkspaceTrustError(stderrOutput)) {
            // #345: devin が workspace trust 拒否で即死したケース。生 stderr のダンプではなく対処手順を出す。
            onOutput(tChat(lang, 'devin.workspaceUntrusted', { path: projectPath }), true, result.usageData, result.extractedSessionId);
          } else if (cliFailure.kind === 'emptyNonZero' && aiTool === 'gemini' && isWorkspaceTrustError(stderrOutput)) {
            // 2026-10-27: gemini が workspace trust 拒否で即死したケース（GEMINI_CLI_TRUST_WORKSPACE
            // キルスイッチ無効化時、または環境変数を解さない旧 CLI でのみ到達する安全網）。
            onOutput(tChat(lang, 'gemini.workspaceUntrusted', { path: projectPath }), true, result.usageData, result.extractedSessionId);
          } else if (cliFailure.kind === 'emptyNonZero') {
            onOutput(tChat(lang, 'ai.cliFailed', { tool: aiTool, code: String(code ?? 'null'), stderr: cliFailure.stderrTail || '(empty)' }), true, result.usageData, result.extractedSessionId);
          } else {
            onOutput('(No response from AI)', true, result.usageData, result.extractedSessionId);
          }
        } else {
          // #281: Devin の実行ステップまとめを最終回答へ添付してから完了通知（⏳ でない=最終メッセージに残る）
          if (devinStepSummary) onOutput(devinStepSummary, false);
          if (aiTool === 'opencode' && opencodeErrorOutcome === 'warn') {
            onOutput(`\n\n${tChat(options.language ?? DEFAULT_CHAT_LANGUAGE, 'opencode.errorDuringTurn', { message: opencodeErrorMessage })}\n`, false);
          }
          // Devin モデル選択サイクル・サイクル B（変更5）: 実モデル名を1行通知（チャット表示）
          if (devinAtifModelName || devinAtifModelId) {
            // 2026-10-08 修正: modelId と modelName が両方取れて、かつ異なる場合のみ両方表示する
            // （推論量付き slug が見える有用なケース）。modelId が無い/同一のときは modelName 単独
            // で表示し、「Claude Opus 5.5（Claude Opus 5.5）」のような重複表示を避ける。
            if (devinAtifModelId && devinAtifModelName && devinAtifModelId !== devinAtifModelName) {
              onOutput(tChat(options.language ?? DEFAULT_CHAT_LANGUAGE, 'devin.modelUsed', {
                modelName: devinAtifModelName,
                modelId: devinAtifModelId,
              }) + '\n', false);
            } else {
              onOutput(tChat(options.language ?? DEFAULT_CHAT_LANGUAGE, 'devin.modelUsedNameOnly', {
                modelName: devinAtifModelName ?? devinAtifModelId ?? '',
              }) + '\n', false);
            }
            // 2026-10-02 新設: #325 静かなフォールバック禁止。要求モデルと ATIF 実測の実モデルが
            // 食い違っていれば通知する（Devin が黙って別モデルへ振り替えた可能性の検知）。
            // 追従エイリアス（opus 等）・adaptive・比較不能（片方不明）は detectDevinModelMismatch() 内で除外済み。
            if (detectDevinModelMismatch(devinCurrentModelForResume, devinAtifModelId ?? devinAtifModelName)) {
              onOutput(`${tChat(options.language ?? DEFAULT_CHAT_LANGUAGE, 'devin.modelMismatch', {
                requested: devinCurrentModelForResume,
                actual: devinAtifModelId ?? devinAtifModelName ?? '',
              })}\n`, false);
            }
          }
          // 2026-10-08 新設: #325 静かなフォールバック禁止。古い Devin CLI の ATIF 簡易形式出力を
          // 検知した場合、セッション単位で 1 回だけ `devin update` を案内する（真因がこれまで一度も
          // 通知されておらず、利用者が原因不明のまま数日単位で誤った警告に振り回されていた反省）。
          if (devinAtifDegraded && !devinAtifDegradedWarnedSessions.has(sessionId)) {
            devinAtifDegradedWarnedSessions.add(sessionId);
            onOutput(`${tChat(options.language ?? DEFAULT_CHAT_LANGUAGE, 'devin.atifDegraded')}\n`, false);
          }
          // 欠陥1対策: 無言（または前置き1文のみ）のまま終わった場合、
          // 黙ったまま終わらせず理由を明示する（#325 静かなフォールバック禁止）。
          // 自動リトライはしない（二重課金回避のため）。
          // #368 Phase1-5: 判定順（拒否コマンド特定 → ATIF証拠 → stderr/ログの拒否検出 →
          // 無言終了）を Block A と共有する emitDevinPlanDiagnosis() に一本化（#304 型の
          // 同期漏れ再発防止）。#368 Phase2a-D: ゲート条件を aiTool==='devin' のみへ再設定
          // （旧プラン専用configの適用有無を前提とした条件は、Devin が常に dangerous 相当で
          // 起動するようになったため恒久的に成立しなくなった）。
          if (aiTool === 'devin') {
            const diagnosis = emitDevinPlanDiagnosis();
            if (diagnosis) {
              onOutput('\n' + diagnosis + '\n', false);
            }
          }
          onOutput('', true, result.usageData, result.extractedSessionId); // Signal completion with usage data
        }
      }
      resolve(result);
    });

    proc.on('error', (err) => {
      // 今サイクル: kill エスカレーション用タイマーも停止する。turnEnded は立てない
      // （spawn 自体の error 後でも、まれに正当な close が後から来ることがあるため）。
      clearTurnTimers();
      if (startupTimeoutTimer) {
        clearTimeout(startupTimeoutTimer);
        startupTimeoutTimer = null;
      }
      // #276: 進捗タイマー停止 + ATIF エクスポートファイルの後始末
      if (devinHeartbeatTimer) { clearInterval(devinHeartbeatTimer); devinHeartbeatTimer = null; }
      if (devinExportPollTimer) { clearInterval(devinExportPollTimer); devinExportPollTimer = null; }
      // #308: Codex ハートビート停止
      if (codexHeartbeatTimer) { clearInterval(codexHeartbeatTimer); codexHeartbeatTimer = null; }
      // opencode CLI 統合サイクル: ハートビート停止
      if (opencodeHeartbeatTimer) { clearInterval(opencodeHeartbeatTimer); opencodeHeartbeatTimer = null; }
      // #281: ファイル変更ウォッチャ停止
      if (devinFsWatcher) { try { devinFsWatcher.close(); } catch {} devinFsWatcher = null; }
      if (devinExportPath) { try { fs.unlinkSync(devinExportPath); } catch {} }
      // #277: 実行時間上限タイマー停止
      if (devinLimitTimer) { clearTimeout(devinLimitTimer); devinLimitTimer = null; }
      console.error(`[${aiTool}] Process error:`, err);
      if (!completionSent) {
        completionSent = true;
        const lang = options.language ?? DEFAULT_CHAT_LANGUAGE;
        // 2026-10-27 `chatgpt-user` 障害の根治: spawn 自体が失敗した場合（CLI が PATH に無い等）、
        // 従来は生の `Error: spawn codex ENOENT` がそのままユーザーに届いていた。
        // close ハンドラ経由の cliNotFound（:3443 付近）はプロセスが起動できた場合にしか通らないため、
        // ここでも同じ案内を出す。
        const message = (err as NodeJS.ErrnoException).code === 'ENOENT'
          ? tChat(lang, 'ai.cliNotFound', { tool: aiTool, command })
          : formatAiErrorMessage(err.message, lang);
        onOutput(message, true, undefined, result.extractedSessionId);
      }
      resolve(result);
    });
  });
}

export async function stopAiSession(sessionId: string): Promise<void> {
  const session = activeSessions.get(sessionId);

  if (!session) {
    return;
  }

  console.log(`⏹️ Stopping AI session: ${sessionId}`);
  // 実行中のプロセスがあれば停止。
  // 今サイクル: requestKill が登録されていれば（= sendPromptToAi 実行中）そちらを優先する。
  // taskkill 経由でプロセスツリー全体を止められ、止まらなければターンも強制確定される。
  // 未登録（後方互換・register 前のタイミング等）の場合のみ従来どおり単一 pid に SIGTERM。
  if (session.requestKill) {
    session.requestKill('stopAiSession');
  } else if (session.process && session.process.exitCode === null) {
    session.process.kill('SIGTERM');
  }
  activeSessions.delete(sessionId);
}

/**
 * 実行中の AI プロセスをキャンセルする（セッションは維持）
 * @returns キャンセルできた場合 true、プロセスが存在しない場合 false
 */
export function cancelAiSession(sessionId: string): boolean {
  // 端末インタフェースモードの PTY プロセスがあれば停止
  // terminal-runner がロード済みでない場合 = PTY 実行中ではない（ロードされた時点で必ずキャッシュされる）
  if (terminalRunnerModule && terminalRunnerModule.cancelTerminalProcess(sessionId)) {
    return true;
  }

  // #355: Claude SDK 経路（session.process が null のため上の分岐は必ず false を返す）。
  // activeSdkAborts に登録済みの AbortController を実際に abort() することで
  // claude サブプロセスに SIGTERM を送る（`c` コマンドが「キャンセルした」と嘘をつく問題の解消）。
  const sdkAbortController = activeSdkAborts.get(sessionId);
  if (sdkAbortController) {
    console.log(`⛔ Cancelling AI session (Claude SDK): ${sessionId}`);
    // 2026-09-30: sendPromptToAiSdk() の catch ブロックが「ユーザーによる意図的なキャンセル」だと
    // 判別できるように先に登録する（loopGuardAborted / bgIdleTimedOut と同じ役割）。
    userCancelRequested.add(sessionId);
    sdkAbortController.abort();
    return true;
  }

  const session = activeSessions.get(sessionId);
  if (!session || !session.process || session.process.exitCode !== null) {
    return false;
  }

  console.log(`⛔ Cancelling AI session: ${sessionId}`);
  // 今サイクル: requestKill が登録されていれば（= sendPromptToAi 実行中）そちらを優先する
  // （stopAiSession と同じ理由。taskkill でプロセスツリー全体を止め、止まらなければ強制確定する）。
  if (session.requestKill) {
    session.requestKill('userCancel');
  } else {
    session.process.kill('SIGTERM');
  }
  return true;
}

export function getActiveSession(sessionId: string): AiSession | undefined {
  return activeSessions.get(sessionId);
}

export function getActiveSessions(): AiSession[] {
  return Array.from(activeSessions.values());
}

function getAiCommand(aiTool: AiTool, config: AgentConfig): string | undefined {
  switch (aiTool) {
    case 'claude':
      return config.aiTools.claude?.command || 'claude';
    case 'gemini':
      return config.aiTools.gemini?.command || 'gemini';
    case 'codex':
      return config.aiTools.codex?.command || 'codex';
    case 'aider':
      return config.aiTools.aider?.command || 'aider';
    case 'devin':
      return config.aiTools.devin?.command || 'devin';
    case 'opencode':
      return config.aiTools.opencode?.command || 'opencode';
    default:
      return undefined;
  }
}

/**
 * Claude Code の実行パスを解決する（クロスプラットフォーム対応）
 *
 * 以下の優先順位で探索:
 * 1. devrelay-claude ラッパーが存在すれば使用
 *    - Linux: ~/.devrelay/bin/devrelay-claude（シンボリックリンク）
 *    - Windows: %APPDATA%\devrelay\bin\devrelay-claude.cmd（バッチファイル）
 * 2. 存在しなければ which/where claude でフォールバック
 *    - 見つかった場合、ラッパーも自動作成（次回以降は高速に）
 * 3. どちらも見つからなければエラー
 *
 * Windows ではシンボリックリンクに管理者権限が必要なため、
 * .cmd バッチファイル（@echo off + claude パス + %*）を使用する。
 *
 * @returns Claude Code の実行パス
 * @throws claude コマンドが見つからない場合
 */
export function resolveClaudePath(): string {
  const isWindows = process.platform === 'win32';
  const devrelayBinDir = getBinDir();
  // Windows: .cmd バッチファイル、Linux: シンボリックリンク
  const wrapperName = isWindows ? 'devrelay-claude.cmd' : 'devrelay-claude';
  const devrelayClaudePath = path.join(devrelayBinDir, wrapperName);

  // ラッパー/シンボリックリンクが存在すればそのまま使用
  if (fs.existsSync(devrelayClaudePath)) {
    return devrelayClaudePath;
  }

  // ラッパーが存在しない → which/where claude でフォールバック
  const findCmd = isWindows ? 'where' : 'which';
  console.log(`⚠️ ${wrapperName} not found, searching for claude...`);

  try {
    const claudePathRaw = execSync(`${findCmd} claude`, { encoding: 'utf-8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true }).trim();
    // where コマンドは複数行を返す場合があるため、最初の行を使用
    const claudePath = claudePathRaw.split(/\r?\n/)[0];
    console.log(`✅ Found claude at: ${claudePath}`);

    // ラッパーを自動作成（次回以降は高速に + ps でプロセス識別可能に）
    try {
      fs.mkdirSync(devrelayBinDir, { recursive: true });
      if (isWindows) {
        // Windows: .cmd バッチファイルを作成（管理者権限不要）
        fs.writeFileSync(devrelayClaudePath, buildClaudeWrapperCmd(claudePath));
      } else {
        // Linux: シンボリックリンクを作成
        fs.symlinkSync(claudePath, devrelayClaudePath);
      }
      console.log(`✅ Wrapper created: ${wrapperName} -> ${claudePath}`);
      return devrelayClaudePath;
    } catch (wrapperErr) {
      // ラッパー作成に失敗しても claude 自体は使える
      console.log(`⚠️ Could not create wrapper, using claude directly: ${(wrapperErr as Error).message}`);
      return claudePath;
    }
  } catch {
    throw new Error(
      'Claude Code が見つかりません。以下を確認してください:\n' +
      '  セットアップガイド: https://code.claude.com/docs/ja/setup\n' +
      '  Linux:   curl -fsSL https://claude.ai/install.sh | bash\n' +
      '  Windows: irm https://claude.ai/install.ps1 | iex\n' +
      '  インストール後、Agent を再起動してください'
    );
  }
}
