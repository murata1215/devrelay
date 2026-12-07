import { spawn, ChildProcess, execSync, exec as execCb } from 'child_process';
import { promisify } from 'util';
import path from 'path';
import fs from 'fs';
import os from 'os';
import crypto from 'crypto';
import { isUnsafeModelId, tChat, DEFAULT_CHAT_LANGUAGE, detectDevinModelMismatch, toNoProxyEnvValue, parseGeminiCapabilities, buildGeminiApprovalArgs, GEMINI_CAPABILITIES_NONE, detectGeminiModelUnavailable, buildGeminiSessionArgs, resolveGeminiAiSessionId, classifyGeminiSessionFailure, buildOpencodeArgs, buildOpencodePermissionEnv, parseOpencodeEventLine, summarizeOpencodeToolUse, OPENCODE_USAGE_ZERO, accumulateOpencodeUsage, buildOpencodeUsageData, classifyOpencodeFailure, decideOpencodeErrorOutcome } from '@devrelay/shared';
import type { AiTool, AiUsageData, Language, GeminiCapabilities, GeminiDegradeReason, GeminiSessionDegradeReason, OpencodeUsageTotals } from '@devrelay/shared';
import type { AgentConfig } from './config.js';
import { parseStreamJsonLine, formatContextUsage, isContextWarning, getContextWarningMessage, type ContextUsage } from './output-parser.js';
import { saveClaudeSessionId, saveContextUsage, loadDevinSessionId, saveDevinSessionId, clearDevinSessionId, loadDevinModel, saveDevinModel, clearDevinModel, loadDevinAtifStepOffset, loadDevinAtifUsageOffset, saveDevinAtifStepOffset, clearDevinAtifStepOffset, loadDevinPermissionMode, saveDevinPermissionMode, clearDevinPermissionMode, loadCodexSessionId, saveCodexSessionId, clearCodexSessionId, listDevinSessionOwners, loadOpencodeSessionId, saveOpencodeSessionId, clearOpencodeSessionId } from './session-store.js';
import { classifyCliFailure, isWorkspaceTrustError } from './cli-failure.js';
import { buildDevinCapabilityDetail, formatDevinFlagList, isDevinBannerLine, isDevinToolRejectionText } from './devin-diagnostics.js';
import { buildAtifDigest, resolveAtifTurnUsage, summarizeAtifEntry, endedWithoutAnswer, extractRejectionEvidence, sliceStepsFromOffset, type AtifStepSummary } from './devin-atif.js';
import { isNoisyChangedPath, DEFAULT_FILE_WATCH_NOTICE_LIMIT } from './devin-file-watch.js';
import { parseDevinSessionList, pickDevinSessionId, type DevinSessionEntry } from './devin-session-pick.js';
import { buildKillPlan, resolveKillTimings, shouldEmitHeartbeat, type KillStage } from './process-tree-kill.js';
import type { ResumeSource } from './resume-priority.js';
import log from './logger.js';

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
  log.info(`[devin] --export support: ${devinSupportsExport}`);
  return devinSupportsExport;
}

// #308: Codex CLI の `--json`/`resume` 対応可否キャッシュ（`codex exec --help` プローブ結果）。
// null=未判定
let codexCapabilitiesCache: { json: boolean; resume: boolean } | null = null;

/**
 * Codex CLI が `codex exec` の `--json` / `resume` サブコマンドに対応しているか
 * `--help` の出力で判定する（結果はキャッシュ）。
 * @param command codex コマンドのフルパス
 * @returns 対応フラグ（プローブ失敗時は両方 false の安全側に倒す）
 */
function probeCodexCapabilities(command: string): { json: boolean; resume: boolean } {
  if (codexCapabilitiesCache !== null) return codexCapabilitiesCache;
  try {
    const help = execSync(`${command} exec --help`, { encoding: 'utf-8', timeout: 10000 });
    const json = /--json\b/.test(help);
    const resume = /\bresume\b/.test(help);
    codexCapabilitiesCache = { json, resume };
    log.info(`[codex] capabilities: --json=${json}, resume=${resume}`);
  } catch (err) {
    codexCapabilitiesCache = { json: false, resume: false };
    log.warn(`[codex] exec --help probe failed, using minimal flags: ${(err as Error).message}`);
  }
  return codexCapabilitiesCache;
}

// #309: Gemini CLI / Devin CLI の `--model` フラグ対応可否キャッシュ（plan/exec モデル分離用）。
// 2026-10-26: exec ターンでシェル実行を自動承認するための `--approval-mode`（choices に yolo を含むか）/
// `--yolo` 対応可否もここに追加。
// 2026-10-27: 判定本体は `@devrelay/shared` の `parseGeminiCapabilities()`（純粋関数）に委譲。
// ここでは probe 結果のキャッシュのみ保持する。
let geminiCapabilitiesCache: GeminiCapabilities | null = null;
// `gemini --help` 自体の実行に失敗したかどうか（all-false キャッシュと区別して警告文言を切り替えるため）
let geminiProbeFailed = false;
// Gemini で劣化が起きた場合の警告をプロセス寿命中 1 回だけ出すためのラッチ（理由ごと）
const geminiDegradeWarned = new Set<GeminiDegradeReason>();
// 2026-10-27 サイクル2: probe 時に取得した `gemini --version` の結果をモジュール変数に保持する。
// `gemini.sessionIdUnsupported` 等の警告文言に実バージョンを埋め込むために使う。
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
// #344: probe 失敗（ok:false）の警告はプロセス寿命中 1 回だけ出す（毎ターン繰り返さない）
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
// devin 起動時（`devinMaxSteps > 0`）に1回だけ警告を出す（プロセス寿命中1回、毎ターン繰り返さない）。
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
    const help = execSync(`${command} --help`, { encoding: 'utf-8', timeout: 10000 });
    geminiCapabilitiesCache = parseGeminiCapabilities(help);
    // 「どの版か」が切り分けの第一手になるよう、version も 1 回だけ取得してログに残す（probe 失敗は無視）。
    // 2026-10-27 サイクル2: モジュール変数にも保持し、gemini.sessionIdUnsupported 等の警告文言に
    // 実バージョンを埋め込めるようにする。
    try {
      geminiVersionCache = execSync(`${command} --version`, { encoding: 'utf-8', timeout: 10000 }).trim();
    } catch { /* バージョン取得失敗は致命的ではないため無視 */ }
    const c = geminiCapabilitiesCache;
    log.info(`[gemini] version=${geminiVersionCache} capabilities: --model=${c.model} --approval-mode=${c.approvalMode}(auto_edit=${c.approvalModeAutoEdit},yolo=${c.approvalModeYolo}) --yolo=${c.yoloFlag} --session-id=${c.sessionId} --resume=${c.resume}`);
  } catch (err) {
    geminiCapabilitiesCache = GEMINI_CAPABILITIES_NONE;
    geminiProbeFailed = true;
    log.warn(`[gemini] --help probe failed, disabling all approval-mode/model flags: ${(err as Error).message}`);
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
    const help = execSync(`${command} --help`, { encoding: 'utf-8', timeout: 10000 });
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
      version = execSync(`${command} --version`, { encoding: 'utf-8', timeout: 10000 }).trim().split('\n')[0] || 'unknown';
    } catch {
      // バージョン取得は診断用のため失敗は無視（version は 'unknown' のまま）
    }
    const helpBytes = help.length;
    // #346: フラグ一覧を先に計算してキャッシュに含める（チャットへの「使えるフラグ」通知に使う）
    const detectedFlags = Array.from(new Set(help.match(/--[a-z][a-z-]*/gi) ?? [])).sort();
    devinCapabilitiesCache = { model, agentConfig, config: configFlag, permissionMode, promptFile, export: exportFlag, respectWorkspaceTrust, version, helpBytes, flags: detectedFlags, ok: true };
    devinCapabilitiesFailedAt = null;
    log.info(`[devin] capabilities: --model=${model} --agent-config=${agentConfig} --config=${configFlag} --permission-mode=${permissionMode} --prompt-file=${promptFile} --export=${exportFlag} --respect-workspace-trust=${respectWorkspaceTrust} version=${version} helpBytes=${helpBytes}`);
    log.info(`[devin] detected flags: ${detectedFlags.join(' ')}`);
    if (!agentConfig && !configFlag && !devinAgentConfigHelpDumped) {
      // #345: --agent-config/--config どちらも「非対応」と判定された場合のみ、H-A/H-B 切り分けのため help 全文を 1 回だけ dump
      devinAgentConfigHelpDumped = true;
      log.info(`[devin] --agent-config/--config not detected, full --help dump:\n${help}`);
    }
  } catch (err) {
    devinCapabilitiesCache = { model: true, agentConfig: true, config: true, permissionMode: true, promptFile: true, export: true, respectWorkspaceTrust: true, version: 'unknown', helpBytes: 0, flags: [], ok: false, reason: (err as Error).message };
    devinCapabilitiesFailedAt = Date.now();
    log.warn(`[devin] --help probe failed, assuming all flags supported (optimistic, TTL applies): ${(err as Error).message}`);
  }
  return devinCapabilitiesCache;
}

/**
 * #309: モデル ID の二重サニタイズ（server 側で既に検証済みだが、MCP 等 server を経由しない
 * 将来の呼び出し経路への保険として Agent 側でも検証する）。
 * 引用符・空白・セミコロン・ドルサイン・バッククォート・改行を含む値は危険とみなし無視する。
 * @param model 未検証のモデル ID（未指定なら undefined）
 * @returns 安全なモデル ID、または undefined（未指定 or 危険な値）
 */
function safeModelArg(model: string | undefined): string | undefined {
  if (!model) return undefined;
  if (isUnsafeModelId(model)) {
    log.warn(`危険な文字を含むモデル ID を無視: ${JSON.stringify(model)}`);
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
 * Devin モデル選択サイクル・サイクル B（変更4/変更5）: `devin-atif.ts` の `summarizeAtifEntry()`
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
    log.info(`[devin] ATIF parsed 0 steps; head sample: ${content.slice(0, 500)}`);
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

export interface AiRunResult {
  extractedSessionId?: string;
  contextUsage?: ContextUsage;
  resumeFailed?: boolean;  // True if --resume failed (exit code 1 + no output)
  /** Claude Code result メッセージから抽出した使用量データ */
  usageData?: AiUsageData;
}

// Active AI sessions: sessionId -> AiSession
const activeSessions = new Map<string, AiSession>();

/**
 * AI出力コールバック。isComplete=true の場合、usageData に使用量データが含まれる。
 *
 * 2026-12-02 根治: 第6引数 contextUsage は isComplete=true の成功完了時にのみ渡す想定の placeholder。
 * Windows は Claude を spawn（stream-json 経由）で実行するため、output-parser.ts の修正により
 * 正しいコンテキスト占有率を自前算出できなくなった（SDK の Query.getContextUsage() に相当する
 * 手段が CLI 標準出力からは得られないため）。本フィールドは linux/macos との型パリティのために
 * 残すが、Windows では常に undefined のまま（＝コンテキスト警告は Windows では当面表示されない。
 * 壊れた指標を出し続けるより安全という判断。詳細 `doc/devlog/` 参照）。
 */
type OutputCallback = (output: string, isComplete: boolean, usageData?: AiUsageData, extractedSessionId?: string, stopReason?: string, contextUsage?: ContextUsage) => void;

/**
 * Find the full path to claude command on Windows
 */
function findClaudePath(): string | null {
  try {
    // Use 'where' command on Windows to find claude
    const result = execSync('where claude', { encoding: 'utf-8', stdio: ['pipe', 'pipe', 'pipe'] });
    const paths = result.trim().split('\r\n');
    // Return the first found path (usually claude.cmd or claude.exe)
    return paths[0] || null;
  } catch {
    return null;
  }
}

export async function startAiSession(
  sessionId: string,
  projectPath: string,
  aiTool: AiTool,
  config: AgentConfig,
  onOutput: OutputCallback
): Promise<void> {
  // Check if session already exists
  if (activeSessions.has(sessionId)) {
    throw new Error(`Session already exists: ${sessionId}`);
  }

  // Get AI tool command
  const command = getAiCommand(aiTool, config);
  if (!command) {
    throw new Error(`AI tool not configured: ${aiTool}`);
  }

  log.info(`Starting session for ${aiTool} in ${projectPath}`);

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

export interface SendPromptOptions {
  /** Claude session ID to resume (from previous execution) */
  resumeSessionId?: string;
  /**
   * 2026-10-27 サイクル2（plan→exec resume）: `resumeSessionId` の出所（`decideResume()` の判定結果）。
   * gemini 分岐は `resumeSource === 'explicit'`（= サーバーが approve_implementation 等で明示指定した ID）
   * のときのみ `--resume` に使う。claude/codex/devin には影響しない（既存の `resumeSessionId` 読み取りのまま）。
   */
  resumeSource?: ResumeSource;
  /** Use plan mode (--permission-mode plan) instead of skip-permissions */
  usePlanMode?: boolean;
  /** プランモード中に許可する読み取り専用ツール（--allowedTools） */
  allowedTools?: string[];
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
   * AI モデル指定（#309: claude/codex/gemini/devin 共通）。`l` コマンド／Settings で設定される。
   * claude: `--model` で渡す（例: 'sonnet', 'opus'）
   * codex: `-c model="..."` で渡す（例: 'gpt-5.5'）
   * gemini: `-m` で渡す（例: 'gemini-3.1-pro-preview'。pro 系は -preview サフィックス必須、2026-10-27 実測）
   * devin: `--model` で渡す（fuzzy 名可、例: 'opus'）
   * 未指定なら各 CLI のデフォルト
   */
  model?: string;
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
   * core#336: MCP submission 単位のスコープ識別子。指定時は `.devrelay/sessions/<agentScopeId>/` を
   * セッションストア／会話履歴ストアの読み書き先として使う（対話経路は未指定のまま = 従来どおり）。
   */
  agentScopeId?: string;
  /**
   * core#336: サーバーが発行するターン相関 ID。Agent 側では内容を解釈せず、完了報告
   * （`agent:ai:output` の `isComplete=true`）にそのままエコーバックする（server 側で
   * `Session.planAiSessionId` を紐付けるため）。
   */
  turnId?: string;
  /**
   * core#336: true の場合、ストア済みセッション ID があっても resume せず新規セッションとして開始する
   * （MCP submit_instruction の初回ターン等）。
   */
  forceNewSession?: boolean;
}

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
  log.info(`Sending prompt to ${aiTool}: ${prompt.substring(0, 50)}...`);

  // #316: チャット表示言語が 'en' の場合のみ、AI への指示文言語（日本語のまま）はそのままに
  // 「ユーザーへの返答は英語で」という指示を末尾に追加する。
  // 'ja'（既定）の場合は何も付与せず、既存挙動を完全に維持する（回帰リスクを避けるため）。
  if (options.language === 'en') {
    prompt = `${prompt}\n\n---\nIMPORTANT: Respond to the user in English from now on, regardless of the language used in any instructions above.`;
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
  // #364 Phase1（1-A-3）: `endedWithoutAnswer` 時に読み取る拒否根拠（observation 抜粋、300文字まで）。
  // close ハンドラでのみ代入されるため devinAtifEndedWithoutAnswer と同じ理由で関数スコープの let。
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
  // #308: Codex 用の関数スコープ状態（resume 空振り検出・進捗表示・turn.failed 検出用）
  let codexResumedThreadId: string | null = null; // resume 起動時に渡した thread_id（空振り検出用）
  let codexThreadId: string | null = null;          // thread.started で取得した現在のスレッド ID
  let codexHeartbeatTimer: ReturnType<typeof setInterval> | null = null;
  const codexProgressReported = new Map<string, number>(); // 同一進捗メッセージ10秒スロットル
  let codexTurnFailed = false;
  let codexTurnFailedMessage = '';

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

  if (aiTool === 'claude') {
    // On Windows, use claude directly (claude.cmd will be found in PATH)
    const claudePath = findClaudePath() || 'claude';
    const args = [
      '-p',
      '--output-format', 'stream-json',
      '--verbose'
    ];

    // Add permission mode based on options
    if (options.usePlanMode) {
      args.push('--permission-mode', 'plan');
      // #303: ExitPlanMode はプランモードの正規の脱出ハッチ。対話版 CLI なら人間が確認するが、
      // -p（非対話）でモデルが自発的に呼ぶと確認なしで通ってしまうケースがあるため、
      // ツール自体を CLI レベルで除去する（mimamori-server 2026-08-15 の事故対策、SDK 版と同一方針）。
      args.push('--disallowedTools', 'ExitPlanMode');
      // プランモードで読み取り専用コマンドを許可（カンマ区切りで1つの --allowedTools に渡す）
      if (options.allowedTools && options.allowedTools.length > 0) {
        args.push('--allowedTools', options.allowedTools.join(','));
        log.info(`Using plan mode with ${options.allowedTools.length} allowed tools`);
      } else {
        log.info(`Using plan mode (--permission-mode plan)`);
      }
    } else {
      args.push('--dangerously-skip-permissions');
      log.info(`Using exec mode (--dangerously-skip-permissions)`);
    }

    // Add resume option if we have a previous session ID
    // core#336: forceNewSession 指定時は resumeSessionId があっても resume しない（二重防御）
    if (options.resumeSessionId && !options.forceNewSession) {
      args.push('--resume', options.resumeSessionId);
      log.info(`Resuming session: ${options.resumeSessionId.substring(0, 8)}...`);
    }

    // #309: plan/exec モデル分離（Windows は従来 CLI 直起動のみで model 未配線だった欠落分を追加）
    const claudeModel = safeModelArg(options.model);
    if (claudeModel) {
      args.push('--model', claudeModel);
    }

    log.info(`Running: ${claudePath} ${args.join(' ')}`);

    // プロキシ環境変数を追加（自動起動時には process.env に含まれていないことがある）
    const proxyEnv: Record<string, string> = {};
    if (config.proxy?.url) {
      proxyEnv.HTTP_PROXY = config.proxy.url;
      proxyEnv.HTTPS_PROXY = config.proxy.url;
      proxyEnv.http_proxy = config.proxy.url;
      proxyEnv.https_proxy = config.proxy.url;
      // noProxy があれば AI CLI 側にも引き渡す（社内 Server は直結、外部 API はプロキシ経由）
      if (config.proxy.noProxy?.length) {
        proxyEnv.NO_PROXY = toNoProxyEnvValue(config.proxy.noProxy);
        proxyEnv.no_proxy = proxyEnv.NO_PROXY;
      }
      log.info(`Setting proxy env for Claude: ${config.proxy.url}`);
    }

    proc = spawn(claudePath, args, {
      cwd: projectPath,
      shell: true,  // Windows needs shell: true to execute .cmd files (claude.cmd)
      stdio: ['pipe', 'pipe', 'pipe'],
      env: {
        ...process.env,
        ...proxyEnv,
        DEVRELAY: '1',
        DEVRELAY_SESSION_ID: sessionId,
        DEVRELAY_PROJECT: projectPath,
      },
    });

    // Write prompt to stdin (secure - not visible in process list)
    proc.stdin?.write(prompt);
    proc.stdin?.end();
  } else if (aiTool === 'gemini') {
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

    log.info(`Running: ${command} ${args.join(' ')} (prompt via stdin)`);

    // Extract directory from gemini command path and add to PATH
    // This ensures node can be found when running as a Windows service
    // #344: command がベース名のみ（例: 'gemini'）だと dirname が '.' になり、
    // プロジェクトの cwd が PATH の先頭に積まれる（PATH 汚染）ため、'.' の場合は追加しない。
    const geminiDir = path.dirname(command);
    const envPath = geminiDir === '.'
      ? (process.env.PATH ?? geminiDir)
      : (process.env.PATH ? `${geminiDir};${process.env.PATH}` : geminiDir);

    // プロキシ環境変数を追加（Gemini 用）
    const geminiProxyEnv: Record<string, string> = {};
    if (config.proxy?.url) {
      geminiProxyEnv.HTTP_PROXY = config.proxy.url;
      geminiProxyEnv.HTTPS_PROXY = config.proxy.url;
      geminiProxyEnv.http_proxy = config.proxy.url;
      geminiProxyEnv.https_proxy = config.proxy.url;
      // noProxy があれば AI CLI 側にも引き渡す（社内 Server は直結、外部 API はプロキシ経由）
      if (config.proxy.noProxy?.length) {
        geminiProxyEnv.NO_PROXY = toNoProxyEnvValue(config.proxy.noProxy);
        geminiProxyEnv.no_proxy = geminiProxyEnv.NO_PROXY;
      }
    }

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
      shell: true,  // Windows needs shell: true for .cmd files
      stdio: ['pipe', 'pipe', 'pipe'],
      env: {
        ...process.env,
        ...geminiProxyEnv,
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
    // #347: --agent-config は廃止済み（#346）。後継の --config を優先し、
    // 古い CLI のために --agent-config へのフォールバックも残す。
    const devinHasConfig = devinCaps.config && !devinDropped.has('--config');
    const devinHasAgentConfig = devinCaps.agentConfig && !devinDropped.has('--agent-config');
    const devinHasPermissionMode = devinCaps.permissionMode && !devinDropped.has('--permission-mode');
    const devinHasPromptFile = devinCaps.promptFile && !devinDropped.has('--prompt-file');
    const devinHasRespectWorkspaceTrust = devinCaps.respectWorkspaceTrust && !devinDropped.has('--respect-workspace-trust');
    // #329/#344: 読み取り専用強制がプロンプト指示のみに劣化した場合、静かなフォールバック禁止の方針に従い1行警告する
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
    // フォールバック時（#274）は resume しない（壊れたセッション回避）。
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
        log.info(`Resuming Devin session: ${devinSessionId} (scope: ${options.agentScopeId ?? 'default'})`);
      } else {
        log.info(`[devin] Model changed (${devinSavedModel || '(default)'} → ${devinCurrentModelForResume || '(default)'}), starting a new session instead of resuming ${devinSessionId}`);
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
      log.info(`Devin exec mode: --permission-mode unsupported, running with -p only`);
    }

    // #276: 途中経過表示。対応版なら --export で ATIF をファイル書き出しさせ、後段でポーリングして進捗を出す。
    // stdout ではなく別ファイルへ出るため、最終保存メッセージ（responseText）を汚染しない。
    if (probeDevinExportSupport(command)) {
      devinExportPath = path.join(os.tmpdir(), `devrelay-devin-export-${sessionId}.jsonl`);
      args.push('--export', devinExportPath);
      log.info(`Devin --export enabled: ${devinExportPath}`);
    }

    // #309: plan/exec モデル分離。旧 CLI で `--model` 非対応の場合は引数を付けずデフォルトへ劣化させる。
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

    // #344: 位置引数（`-- <prompt>`）フォールバックは Node の shell:true が引数をクォートしないため
    // シェルコマンド注入経路になっていた（DevRelay は毎回 ~170 行の Agreement/plan 指示をプロンプトに
    // 前置しており `\n\n` やバッククォートを含む）。安全性のため削除し、常に --prompt-file を使う。
    // Devin は stdin パイプ非対応（panic at repl_mode.rs）のため --prompt-file が唯一の安全な経路。
    let promptFilePath: string | null = null;
    if (devinHasPromptFile) {
      promptFilePath = path.join(os.tmpdir(), `devrelay-prompt-${sessionId}.txt`);
      // サイクルG（G-9）: 質問全文（クロスユーザー ask ではクロス ask の質問文も含む）が
      // 他ユーザーにも読めるパーミッションで一時ディレクトリに残る既存の情報露出を根治する。
      // writeFileSync の mode は既存ファイルには効かないため、先に unlink してから 0600 で作り直す。
      try { fs.unlinkSync(promptFilePath); } catch {}
      fs.writeFileSync(promptFilePath, prompt, { encoding: 'utf-8', mode: 0o600 });
      args.push('--prompt-file', promptFilePath);
    } else {
      log.error(`[devin] --prompt-file unsupported, aborting (unsafe argv fallback removed in #344)`);
      onOutput(tChat(options.language ?? DEFAULT_CHAT_LANGUAGE, 'devin.promptFileUnsupported'), true);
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

    log.info(`Running: ${command} ${args.join(' ').replace(promptFilePath, '...')}`);

    // Devin コマンドのディレクトリを PATH に追加
    // #344: command がベース名のみ（例: 'devin'）だと dirname が '.' になり、
    // プロジェクトの cwd が PATH の先頭に積まれる（PATH 汚染）ため、'.' の場合は追加しない。
    const devinDir = path.dirname(command);
    const devinEnvPath = devinDir === '.'
      ? (process.env.PATH ?? devinDir)
      : (process.env.PATH ? `${devinDir};${process.env.PATH}` : devinDir);

    // プロキシ環境変数を追加（Devin 用）
    const devinProxyEnv: Record<string, string> = {};
    if (config.proxy?.url) {
      devinProxyEnv.HTTP_PROXY = config.proxy.url;
      devinProxyEnv.HTTPS_PROXY = config.proxy.url;
      devinProxyEnv.http_proxy = config.proxy.url;
      devinProxyEnv.https_proxy = config.proxy.url;
      // noProxy があれば AI CLI 側にも引き渡す（社内 Server は直結、外部 API はプロキシ経由）
      if (config.proxy.noProxy?.length) {
        devinProxyEnv.NO_PROXY = toNoProxyEnvValue(config.proxy.noProxy);
        devinProxyEnv.no_proxy = devinProxyEnv.NO_PROXY;
      }
    }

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
      shell: true,  // Windows needs shell: true for .cmd files
      stdio: ['pipe', 'pipe', 'pipe'],
      env: {
        ...process.env,
        ...devinProxyEnv,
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
    // （約8191文字）で確実に壊れるため、gemini/devin と同じ stdin 方式を使う。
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

    // #309: plan/exec モデル分離。`resume` に `-m` が無いため `-c model="..."` を使い新規/resume で共通化する。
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
      log.info(`Resuming Codex thread: ${codexThreadIdToResume}`);
    }
    args.push('-'); // プロンプトは stdin から読む（必ず最後の引数）

    log.info(`Running: ${command} ${args.join(' ')}`);

    // Codex コマンドのディレクトリを PATH に追加（gemini/devin と同様）
    const codexDir = path.dirname(command);
    const codexEnvPath = process.env.PATH ? `${codexDir};${process.env.PATH}` : codexDir;

    // プロキシ環境変数を追加（Codex 用）
    const codexProxyEnv: Record<string, string> = {};
    if (config.proxy?.url) {
      codexProxyEnv.HTTP_PROXY = config.proxy.url;
      codexProxyEnv.HTTPS_PROXY = config.proxy.url;
      codexProxyEnv.http_proxy = config.proxy.url;
      codexProxyEnv.https_proxy = config.proxy.url;
      // noProxy があれば AI CLI 側にも引き渡す（社内 Server は直結、外部 API はプロキシ経由）
      if (config.proxy.noProxy?.length) {
        codexProxyEnv.NO_PROXY = toNoProxyEnvValue(config.proxy.noProxy);
        codexProxyEnv.no_proxy = codexProxyEnv.NO_PROXY;
      }
    }

    // npm がグローバルインストールする codex は Windows では `codex.cmd` シムになるため、
    // Node の spawn は shell 経由でないとバッチファイルを直接実行できない（gemini/devin と同じ既存方針）。
    proc = spawn(command, args, {
      cwd: projectPath,
      shell: true,  // Windows needs shell: true for .cmd files
      stdio: ['pipe', 'pipe', 'pipe'],
      env: {
        ...process.env,
        ...codexProxyEnv,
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

    log.info(`Running: ${command} ${args.join(' ')}`);

    // #344 と同じ PATH 汚染ガード: dirname が '.' のときは PATH に前置しない
    const opencodeDir = path.dirname(command);
    const opencodeEnvPath = opencodeDir === '.'
      ? process.env.PATH
      : (process.env.PATH ? `${opencodeDir};${process.env.PATH}` : opencodeDir);

    // プロキシ環境変数を追加（opencode 用、codex と同じ方式）
    const opencodeProxyEnv: Record<string, string> = {};
    if (config.proxy?.url) {
      opencodeProxyEnv.HTTP_PROXY = config.proxy.url;
      opencodeProxyEnv.HTTPS_PROXY = config.proxy.url;
      opencodeProxyEnv.http_proxy = config.proxy.url;
      opencodeProxyEnv.https_proxy = config.proxy.url;
      if (config.proxy.noProxy?.length) {
        opencodeProxyEnv.NO_PROXY = toNoProxyEnvValue(config.proxy.noProxy);
        opencodeProxyEnv.no_proxy = opencodeProxyEnv.NO_PROXY;
      }
    }

    // npm がグローバルインストールする opencode は Windows では `opencode.cmd` シムになるため、
    // Node の spawn は shell 経由でないとバッチファイルを直接実行できない（codex と同じ既存方針）。
    proc = spawn(command, args, {
      cwd: projectPath,
      shell: true,  // Windows needs shell: true for .cmd files
      stdio: ['pipe', 'pipe', 'pipe'],
      env: {
        ...process.env,
        ...opencodeProxyEnv,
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
    const escapedPrompt = prompt.replace(/"/g, '\\"');
    const fullCommand = `${command} "${escapedPrompt}"`;

    log.info(`Running: ${fullCommand.substring(0, 100)}...`);

    proc = spawn(fullCommand, [], {
      cwd: projectPath,
      shell: true,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: process.env,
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
    log.info(`[${aiTool}] kill stage=${stage}: ${plan.note}`);
    if (plan.command) {
      const killer = spawn(plan.command.file, plan.command.args, { stdio: 'ignore', windowsHide: true });
      killer.on('error', (err) => {
        log.warn(`[${aiTool}] taskkill failed to start (${err.message}), falling back to proc.kill(${plan.fallbackSignal})`);
        try { proc.kill(plan.fallbackSignal); } catch {}
      });
      killer.on('close', (code) => {
        log.info(`[${aiTool}] taskkill exited with code ${code}`);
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
    log.info(`[${aiTool}] kill requested (reason=${reason})`);
    runKillPlan('term');
    killForceTimer = setTimeout(() => {
      if (turnEnded || proc.exitCode !== null) return;
      killStage = 'force';
      runKillPlan('force');
    }, killTimings.forceDelayMs);
    killGiveUpTimer = setTimeout(() => {
      if (turnEnded) return;
      log.warn(`[${aiTool}] process still alive after kill escalation, forcing turn finalize (pid=${proc.pid ?? '?'})`);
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
      log.warn(`[${aiTool}] previous process still alive (pid=${prevProcess.pid}), killing its tree before overwriting`);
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
        log.info(`[devin] Runtime limit ${devinMaxRuntimeMin}min reached, killing process (cost guard)`);
        devinRuntimeLimitHit = true;
        requestKill('runtimeLimit');
      }, devinMaxRuntimeMin * 60_000);
    }

    // Devin モデル選択サイクル・サイクル B（変更4）: `maxSteps` は ATIF 経由では原理的に
    // 機能しない（ATIF はターン終了時に一括書き出しされるため、書き込み途中のファイルは
    // parse に成功せずポーラーは毎回 null を返す）。有効時は 1 回だけ警告し、
    // 実効的なコストガードとして `maxRuntimeMinutes` を使うよう案内する（#325 静かなフォールバック禁止）。
    if (devinMaxSteps > 0 && !devinMaxStepsWarned) {
      devinMaxStepsWarned = true;
      log.info(`[devin] maxSteps is not enforceable with ATIF export (written at turn end).`);
      log.info(`        Use maxRuntimeMinutes (current: ${devinMaxRuntimeMin}) as the effective cost guard.`);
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
      // recursive fs.watch 非対応環境は黙ってスキップ（Windows はネイティブ対応だが保険）
      log.warn(`[devin] fs.watch unavailable, file activity display disabled: ${(err as Error).message}`);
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
                    log.info(`[devin] Step limit ${devinMaxSteps} exceeded, killing process (cost guard)`);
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
          log.warn(`[devin] export poll error: ${(err as Error).message}`);
        }
      }, 3_000);
    }
  }

  // #308: Codex は長考中に JSONL イベントが途切れることがあるため、devin と同じ 30 秒ハートビートを送る
  // （サーバー側 5 分無出力タイムアウトの誤爆防止 + 進捗ボックスの生存表示）。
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

  return new Promise<AiRunResult>((resolve) => {
    proc.stdout?.on('data', (data) => {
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
                log.info(`[codex] Thread ID: ${threadId}`);
                // サイクルG（G-5）: isolated/legacy の一時セッションは所有者の codex-session-id を書かない。
                if (options.persistProjectState !== false) {
                  saveCodexSessionId(projectPath, threadId, options.agentScopeId).catch(err => {
                    log.error(`Failed to save Codex session ID: ${err}`);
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
                log.info(`[codex] Usage captured: input=${mappedUsage.input_tokens}, output=${mappedUsage.output_tokens}, cached=${mappedUsage.cache_read_input_tokens}`);
              }
              break;
            }
            case 'turn.failed': {
              codexTurnFailed = true;
              codexTurnFailedMessage = codexJson.error?.message || 'unknown error';
              log.error(`[codex] turn.failed: ${codexTurnFailedMessage}`);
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
            log.info(`[opencode] Session ID: ${parsedEvent.sessionId}`);
            if (options.persistProjectState !== false) {
              saveOpencodeSessionId(projectPath, parsedEvent.sessionId, options.agentScopeId).catch((err) => {
                log.error(`Failed to save opencode session ID:`, err);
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
              log.error(`[opencode] error: ${parsedEvent.message}`);
              log.error(`[opencode] error event: ${parsedEvent.rawLine}`);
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
            log.info(`[${aiTool}] Raw usage: input_tokens=${json.usage.input_tokens}, cache_read=${json.usage.cache_read_input_tokens}, cache_creation=${json.usage.cache_creation_input_tokens}`);
          }
          if (parsed.sessionId) {
            result.extractedSessionId = parsed.sessionId;
            log.info(`[${aiTool}] Session ID: ${parsed.sessionId.substring(0, 8)}...`);
            // Save session ID for future resumption
            // R-B2: 3引数形にすると agentScopeId が mode に誤って入る。必ず undefined を明示した4引数形にする
            // #348: persistProjectState===false（一時セッション）なら projectPath 上には書かない
            if (options.persistProjectState !== false) {
              saveClaudeSessionId(projectPath, parsed.sessionId, undefined, options.agentScopeId).catch(err => {
                log.error(`Failed to save session ID:`, err);
              });
            }
          }
          if (parsed.contextUsage) {
            result.contextUsage = parsed.contextUsage;
            log.info(`[${aiTool}] ${formatContextUsage(parsed.contextUsage)}`);
            // Save context usage for display at start of next prompt
            // #348: persistProjectState===false（一時セッション）なら projectPath 上には書かない
            if (options.persistProjectState !== false) {
              saveContextUsage(projectPath, parsed.contextUsage, options.agentScopeId).catch(err => {
                log.error(`Failed to save context usage:`, err);
              });
            }
          }
          // usageData をそのまま保存（DB 格納用）
          if (parsed.usageData) {
            result.usageData = parsed.usageData;
            log.info(`[${aiTool}] Usage data captured: duration=${parsed.usageData.durationMs}ms, models=${Object.keys(parsed.usageData.modelUsage || {}).join(', ')}`);
          }

          // Extract text from assistant messages (new format)
          if (json.type === 'assistant' && json.message?.content) {
            for (const block of json.message.content) {
              if (block.type === 'text' && block.text) {
                // "Prompt is too long" が通常の応答テキストとして出力される場合を検出
                // ストリーミングせず、close ハンドラで日本語警告に変換する
                if (block.text.trim() === 'Prompt is too long') {
                  log.info(`[${aiTool}] ⚠️ "Prompt is too long" detected in stdout, suppressing`);
                  promptTooLong = true;
                  continue;
                }
                // Claude Code 未ログイン検出（Devin 専用マシン等で claude 未ログインのまま呼ばれた場合）
                if (/^not logged in.*please run \/login/i.test(block.text.trim())) {
                  log.info(`[${aiTool}] 🔑 Claude Code is not logged in`);
                  onOutput(
                    '⚠️ Claude Code が未ログインです。\n' +
                    '対象マシンで `claude` を起動してログインするか、`a` コマンドで別の AI ツール（devin 等）に切り替えてください。',
                    false
                  );
                  continue;
                }
                fullOutput += block.text;
                log.info(`[${aiTool}] +${block.text.length} chars`);
                onOutput(block.text, false);
              } else if (block.type === 'tool_use' && block.name) {
                log.info(`[${aiTool}] 🔧 Using tool: ${block.name}`);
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
            log.info(`[${aiTool}] +${deltaText.length} chars`);
            onOutput(deltaText, false);
          }
          // Also capture tool use for visibility (legacy format)
          else if (json.type === 'stream_event' &&
                   json.event?.type === 'content_block_start' &&
                   json.event?.content_block?.type === 'tool_use') {
            const toolName = json.event.content_block.name;
            log.info(`[${aiTool}] 🔧 Using tool: ${toolName}`);
            onOutput(`\n${tChat(options.language ?? DEFAULT_CHAT_LANGUAGE, 'progress.usingTool', { tool: toolName })}\n`, false);
          }
          // Capture result for final output
          else if (json.type === 'result') {
            log.info(`[${aiTool}] ✅ Complete (${json.duration_ms}ms)`);
          }
        } catch {
          // JSON パース失敗 → プレーンテキスト出力（Devin/Gemini/Aider/Codex）
          const trimmed = line.trim();
          // #347: devin の初回起動バナー（--config に shell.setup_complete が無いと出る）は
          // AI の回答ではないため fullOutput に積まない（#274/#329の「出力ゼロ」安全網を守るため）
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
          log.info(`[devin] 🔒 tool rejection detected in log (untimestamped): ${line.trim()}`);
          return;
        }
        // タイムスタンプなし行: ログ外のプレーン stderr と ERROR の継続行のみ stderrOutput に残す
        // （WARN/INFO の継続行 = "Caused by:" 等のノイズは捨てる）
        if (devinLastLogLevel === '' && line.trim()) {
          stderrOutput += line + '\n';
          log.error(`[devin] stderr: ${line}`);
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
        log.info(`[devin] 🔒 tool rejection detected in log: ${message}`);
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
        log.error(`[${aiTool}] stderr: ${text}`);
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
      log.info(`[${aiTool}] 'exit' received (code=${code}, signal=${signal}), waiting for stdio close`);
      if (turnEnded) return;
      exitFlushTimer = setTimeout(() => {
        if (turnEnded) return;
        log.warn(`[${aiTool}] 'close' not fired ${killTimings.exitFlushGraceMs}ms after exit, destroying stdio`);
        try { proc.stdin?.destroy(); } catch {}
        try { proc.stdout?.destroy(); } catch {}
        try { proc.stderr?.destroy(); } catch {}
        syntheticCloseTimer = setTimeout(() => {
          if (turnEnded) return;
          log.warn(`[${aiTool}] 'close' still not fired after stdio destroy, synthesizing close`);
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
        log.info(`[${aiTool}] duplicate close ignored (code=${code}, signal=${signal})`);
        return;
      }
      turnEnded = true;
      clearTurnTimers();
      log.info(`[${aiTool}] Process exited with code ${code}, signal ${signal}`);

      // 2026-10-27 サイクル2（plan→exec resume）: gemini は claude SDK/codex と異なり JSONL 出力から
      // セッション ID を拾えないため、このターンで実際に --session-id / --resume に渡した ID から
      // 確定する。以降の全完了経路（onOutput(..., result.extractedSessionId)）が自動的に運ぶ。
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
                log.info(`[devin] usage mode=${turnUsage.mode} turn(in=${turnUsage.usage.input_tokens}, out=${turnUsage.usage.output_tokens}) cumulative(in=${digest.usage.input_tokens}, out=${digest.usage.output_tokens})`);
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
              // permission_mode はチャットには出さずログのみ（診断用）
              log.info(`[devin] permission_mode=${digest.permissionMode}`);
            }
          }
        } catch {}
      }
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
      if (aiTool !== 'codex' && lineBuffer.trim()) {
        const leftover = lineBuffer.trim();
        lineBuffer = '';
        let isJsonMeta = false;
        try { JSON.parse(leftover); isJsonMeta = true; } catch {}
        if (!isJsonMeta) {
          log.info(`[${aiTool}] 📦 Flushing ${leftover.length} chars from line buffer at close`);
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
        // #368 Phase1-4: 「出力ゼロ + exit 0」も失敗扱いに含める（無言終了時に一時ファイル
        // ・export を残し検証可能にするため）。
        const devinTurnFailed =
          code !== 0 ||
          isDevinToolRejectionText(stderrOutput) ||
          devinToolRejectedInLog ||
          (devinAtifRejectionEvidence !== null && isDevinToolRejectionText(devinAtifRejectionEvidence)) ||
          (fullOutput.trim().length === 0 && code === 0);
        const devinPromptTempPath = path.join(os.tmpdir(), `devrelay-prompt-${sessionId}.txt`);
        // サイクルG（G-9）: 一時セッション（isolated/legacy とも）は失敗ターンでも調査用に
        // 残さず必ず消す（借り手の質問文を所有者機の一時ディレクトリに残さない）。対話セッションのみ
        // 従来どおり事後調査のために残す。
        if (devinTurnFailed && options.persistProjectState !== false) {
          log.info(`[devin] ⚠️ Turn failed, keeping temp files for inspection: ${devinPromptTempPath}${devinExportPath ? ` / ${devinExportPath}` : ''}`);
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
                cwd: projectPath, encoding: 'utf-8', timeout: 10000,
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
                log.info(`[devin] Session ID decided: ${pick.id} (reason=${pick.reason}, scope=${currentScopeKey})`);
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
                log.warn(`[devin] ⚠️ Skipped saving session ID (reason=${pick.reason}, scope=${currentScopeKey})`);
              }
            }
          }
        } catch (err) {
          log.warn(`[devin] Could not retrieve session ID: ${(err as Error).message}`);
        }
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
        log.info(`[devin] Stopped by ${reason}`);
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
        log.info(`[${aiTool}] Process was cancelled`);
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
          log.info(`[devin] Unknown flag '${droppedFlag}' rejected by CLI (code ${code}), retrying without it`);
          completionSent = true;
          onOutput(`${tChat(lang, 'devin.unknownFlagRetry', { flag: droppedFlag })}\n`, false);
          const fallbackOptions: SendPromptOptions = {
            ...options,
            devinDroppedFlags: [...alreadyDropped, droppedFlag],
          };
          sendPromptToAi(sessionId, prompt, projectPath, aiTool, claudeSessionId, config, onOutput, fallbackOptions)
            .then((fallbackResult) => resolve(fallbackResult))
            .catch((err) => {
              log.error(`[devin] unknown-flag retry failed: ${(err as Error).message}`);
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
            log.info(`[gemini] Unknown flag '${droppedFlag}' rejected by CLI (code ${code}), retrying without it`);
            completionSent = true;
            onOutput(`${tChat(lang, 'gemini.unknownFlagRetry', { flag: droppedFlag })}\n`, false);
            const fallbackOptions: SendPromptOptions = {
              ...options,
              geminiDroppedFlags: [...alreadyDropped, droppedFlag],
            };
            sendPromptToAi(sessionId, prompt, projectPath, aiTool, claudeSessionId, config, onOutput, fallbackOptions)
              .then((fallbackResult) => resolve(fallbackResult))
              .catch((err) => {
                log.error(`[gemini] unknown-flag retry failed: ${(err as Error).message}`);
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
        log.info(`[devin] ⚠️ Resumed session produced no output (code ${code}), clearing session ID and retrying fresh`);
        result.resumeFailed = true;
        // クリア完了後に resolve（後続リトライの loadDevinSessionId と競合させない）。onOutput は呼ばずリトライに完了通知を任せる
        // このサイクル(S1): セッションIDとモデルは常に対で扱う不変条件のため、モデルも一緒にクリアする
        // #365: ATIF 累計ステップ数オフセットも三つ目の要素として同時にクリアする（新規セッションでは0から数え直す）
        // サイクルG（G-5）: isolated/legacy の一時セッションは所有者の Devin 状態を削除しない。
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
        log.info(`[codex] Resumed thread produced no output (code ${code}), clearing session ID and retrying fresh`);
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
          log.info(`[opencode] Resumed session not found, clearing session ID and retrying fresh`);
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
        log.info(`[${aiTool}] ⚠️ Prompt too long error detected (stdout=${promptTooLong}, stderr=${stderrOutput.includes('Prompt is too long')})`);
        if (options.resumeSessionId) {
          // --resume でセッションが長すぎる → retry に任せる（新規セッションで再試行）
          log.info(`[${aiTool}] ⚠️ --resume session too long, flagging for retry without session ID`);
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
        log.info(`[${aiTool}] ⚠️ --resume failed, flagging for retry without session ID`);
        result.resumeFailed = true;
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
          // 欠陥1対策: プランモードで無言（または前置き1文のみ）のまま終わった場合、
          // 黙ったまま終わらせず理由を明示する（#325 静かなフォールバック禁止）。
          // #364 Phase1（1-A, Q2-b）: devinPlanToolRejected（上記）のリトライは
          // fullOutput が空のときだけ発火するため、ここに到達するのは
          // 「前置き1文＋拒否」「前置きすらなく exit 0」「拒否ではないが無言終了」の
          // いずれか。自動リトライはしない（config を外すと読み取り専用保証が緩むため、
          // #347 の設計意図に反する）。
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
      log.error(`[${aiTool}] Process error:`, err);
      if (!completionSent) {
        completionSent = true;
        // 2026-10-27 `chatgpt-user` 障害の根治: spawn 自体が失敗した場合（CLI が PATH に無い等）、
        // 従来は生の `Error: spawn codex ENOENT` がそのままユーザーに届いていた。
        const lang = options.language ?? DEFAULT_CHAT_LANGUAGE;
        const message = (err as NodeJS.ErrnoException).code === 'ENOENT'
          ? tChat(lang, 'ai.cliNotFound', { tool: aiTool, command })
          : `Error: ${err.message}`;
        onOutput(message, true);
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

  log.info(`Stopping AI session: ${sessionId}`);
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
  const session = activeSessions.get(sessionId);
  if (!session || !session.process || session.process.exitCode !== null) {
    return false;
  }

  log.info(`Cancelling AI session: ${sessionId}`);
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
