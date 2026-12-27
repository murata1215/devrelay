import WebSocket from 'ws';
import { v4 as uuidv4 } from 'uuid';
import { HttpsProxyAgent } from 'https-proxy-agent';
import { SocksProxyAgent } from 'socks-proxy-agent';
import type { Agent } from 'http';
import {
  PROTOCOL_VERSION,
  AGENT_CAPABILITIES,
  shouldBypassProxy,
} from '@devrelay/shared';
import type {
  TaskRunPayload,
  AgentMessage,
  ServerToAgentMessage,
  Project,
  AiTool,
  FileAttachment,
  MissedMessage,
  ProxyConfig,
  AgreementApplyPayload,
  StorageSavePayload,
  StorageClearPayload,
  HistoryDatesRequestPayload,
  HistoryExportRequestPayload,
  AiListPayload,
  AiSwitchPayload,
  AiCancelPayload,
  DocSyncPayload,
  DocDeletePayload,
  ProjectFileReadPayload,
  PlanLatestRequestPayload,
  ScaffoldCreatePayload,
  RawPromptPayload,
  RawResultPayload,
  AiUsageData,
  RepoAuthResponsePayload,
  HandoverApplyPayload,
  ServerRestartingPayload,
} from '@devrelay/shared';
import archiver from 'archiver';
import { PassThrough } from 'stream';
import { readdirSync, mkdirSync, writeFileSync, existsSync, appendFileSync } from 'fs';
import { chmod } from 'fs/promises';
import { DEFAULTS, DEFAULT_ALLOWED_TOOLS_LINUX, tChat, DEFAULT_CHAT_LANGUAGE, computeReconnectDelay, CONNECT_TIMEOUT_MS, CONNECT_WATCHDOG_MS } from '@devrelay/shared';
import { saveConfig, getConfigDir, getBinDir, type AgentConfig } from './config.js';
import { startAiSession, sendPromptToAi, stopAiSession, cancelAiSession, resolveToolApproval, resolveScreenAnalysis, registerScreenAnalysisResolver, unregisterScreenAnalysisResolver, resolveResponseSummary, registerResponseSummaryResolver, unregisterResponseSummaryResolver, resetApproveAllMode, getActiveAiTurnCount, type SendPromptOptions } from './ai-runner.js';
import { writeFileAtomic } from './atomic-write.js';
import { writeVbsFile, writePs1File } from './win-script-file.js';
import { decideAgentUpdateAction } from './update-guard-rules.js';
import { runTask, getRunningTaskRunIds } from './task-runner.js';
import { decideOutboxAction, trimOutbox, type OutboxEntry } from './outbox-rules.js';
import { buildFixCrontabCommand } from './crontab-fix-rules.js';
import { prependBinDir } from './node-bin-path.js';
import { buildCheckedBuildSteps, buildRecordPrevHead, buildRestartGate, buildRollbackOnBuildFailure, buildRunAndLog } from './update-script-rules.js';
import { GIT_NONINTERACTIVE_ENV, classifyGitRemoteFailure, buildRepoAuthFailureMessage, redactSecrets, shouldRequestServerRepoAuth, readExtraHeaderFromGitConfig, upsertExtraHeaderInGitConfig } from './repo-auth-rules.js';
import { composeRawPrompt, resolveRawCompletionResult, onRawTimeout } from './raw-completion-mode.js';
import { ensureRawCwd } from './raw-cwd.js';
import { runRawCodex } from './raw-codex-runner.js';
import { loadClaudeSessionId, clearClaudeSessionId, clearDevinSessionId, clearDevinModel, clearDevinAtifStepOffset, clearDevinPermissionMode, clearCodexSessionId, clearOpencodeSessionId, loadSessionMeta } from './session-store.js';
import { savePlanFile, loadLatestPlanFile } from './plan-file-store.js';
import { decideResume } from './resume-priority.js';
import { buildDevinPlanPreamble } from './devin-plan-prompt.js';
import { isGitRepo, captureBaseline, restoreToBaseline, type PorcelainEntry } from './git-guard.js';
import { extractLastAssistantText } from './terminal-parser.js';
import { appendApprovalLog, rotateApprovalLog } from './approval-logger.js';
import { setupLogRotation } from './log-rotator.js';
import { loadLastAiTool, saveLastAiTool } from './agent-state.js';
import { filterPresentAiTools } from './ai-tool-presence.js';
import { isAiToolPresent } from './ai-tool-probe.js';
import { saveReceivedFiles, buildPromptWithFiles } from './file-handler.js';
import {
  beginOutputTurn,
  collectTurnOutputFiles,
  buildOutputDirInstruction,
  buildSkippedOutputNotice,
  PLAN_MODE_INSTRUCTION,
  EXEC_MODE_INSTRUCTION,
  DEVRELAY_AGREEMENT_MARKER,
  DEVRELAY_AGREEMENT_OLD_MARKERS,
  AGREEMENT_APPLY_PROMPT
} from './output-collector.js';
import { ensureSkillFiles } from './skill-manager.js';
import {
  stripProgressMarkers,
  claudeMemoryIndexPath,
  shouldWarnMemoryIndex,
  MEMORY_INDEX_WARN_BYTES,
} from './history-compaction.js';
import { exec as execCallback, spawn } from 'child_process';
import { promisify } from 'util';
import { homedir } from 'os';
import { readFile, writeFile, unlink, mkdir, readdir, stat, access } from 'fs/promises';
import { join, dirname, resolve } from 'path';
import { fileURLToPath } from 'url';
const execAsync = promisify(execCallback);
import {
  loadConversation,
  saveConversation,
  getConversationContext,
  clearConversation,
  archiveConversation,
  markExecPoint,
  type ConversationEntry
} from './conversation-store.js';
import { canReuseSessionInfo } from './session-info-reuse.js';
import {
  loadWorkState,
  saveWorkState,
  archiveWorkState,
  formatWorkStateForPrompt
} from './work-state-store.js';
import type { WorkState, WorkStateSavePayload, Language } from '@devrelay/shared';
import { generateManagementInfo } from './management-info.js';
// #291-B: コンテキスト使用率の予兆警告に使用（関数は既存・connection.ts からは未配線だった）
import { isContextWarning, type ContextUsage } from './output-parser.js';
import { autoDiscoverProjects, loadProjects } from './projects.js';
// Claude ログイン切れ検知（リモート再ログイン中継 Phase1）
import { checkClaudeAuth } from './claude-auth.js';
// #326 Phase2: Claude OAuth リモート再ログイン本体
import { startClaudeLogin, submitClaudeLoginCode, cancelClaudeLogin } from './claude-login.js';
// #348: 一時セッション（ask-member/teamexec-member/WebUI プロジェクト説明生成）が
// projectPath 上の永続状態（conversation.json / claude-session-id / .devrelay-output）を
// 読み書きしないようにするための判定（層 B: Agent 側の直交化）
// 案C′ サイクルC1: resolveSessionStatePolicy() は第3区分（resumable-scoped）の許可リストを返す
// （サーバーが statePolicy を送らない限り isEphemeral の二値判定と完全に同じ結果になる）
import { isEphemeralSession, resolveSessionStatePolicy, isAiToolReadOnlyEnforceable } from './session-scope.js';
import { shouldDeclareSandboxHostCapability } from './sandbox-target.js';
import { setServerSandboxEnabled, clearServerSandboxEnabled } from './sandbox-session-flag.js';
// サイクルS2a: クロス ask スコープのプロジェクトルート realpath 解決 + CLAUDE.md 安全注入
import { resolveProjectRootReal } from './cross-ask-path-guard.js';
import { buildCrossAskClaudeMdPrompt } from './cross-ask-claude-md.js';
import { applyHandover, loadActiveHandover, markHandoverInjected, formatHandoverForPrompt } from './handover-store.js';
import { buildDependencyProbeBlock, buildArtifactFreshnessGate, buildPnpmInstallCommand, AGENT_INSTALL_FILTER } from './update-script.js';
import { decideRunningCodeStale, buildRunningCodeTargets, type RunningCodeFile } from './running-code-stale.js';
// サイクルP1: Capability 配布基盤（共通層への配線。connection.ts は Claude 固有処理を一切知らない）
import { setCapabilityConfig, setCapabilitySyncSender, requestReconcile, registerCapabilityAdapter } from './capability-sync.js';
import { claudePluginAdapter } from './capabilities/claude-plugin-adapter.js';
// サイクルP3-B: devin:skill から agent-skills:standard へ昇格（配布フォーマット単位の adapter）
import { agentSkillsAdapter, setAiToolsSnapshot } from './capabilities/agent-skills-adapter.js';
// サイクルP4-A: Devin CLI 公式 plugin 機能向け adapter（agent-skills:standard とは併存。
// `DEVRELAY_DEVIN_PLUGIN=0` で no-op になるキルスイッチは adapter 内部で判定するため、
// registry への登録はキルスイッチに関わらず無条件で行う）
import { devinPluginAdapter } from './capabilities/devin-plugin-adapter.js';
import type { AgentCapabilitySyncPayload } from '@devrelay/shared';

// Capability adapter の登録（起動時 1 回。将来 Codex adapter を足すときはここに 1 行追加するだけでよい）
registerCapabilityAdapter(claudePluginAdapter);
registerCapabilityAdapter(agentSkillsAdapter);
registerCapabilityAdapter(devinPluginAdapter);

let ws: WebSocket | null = null;
let reconnectTimer: NodeJS.Timeout | null = null;
let pingTimer: NodeJS.Timeout | null = null;
let appPingTimer: NodeJS.Timeout | null = null; // Application-level ping (agent:ping)
let claudeAuthCheckTimer: NodeJS.Timeout | null = null;
/** 直前に送信した Claude ログイン状態（'unknown' は未送信扱い。状態が変化したときだけ通知するため） */
let lastReportedClaudeAuthOk: boolean | null = null;
let pongCheckInterval: NodeJS.Timeout | null = null;
/** 接続タイムアウトの自前監視タイマー（原因A: handshakeTimeout が効かない場合の保険） */
let connectWatchdogTimer: NodeJS.Timeout | null = null;
/** 安定接続判定タイマー（open から60秒 OPEN を維持できたら reconnectAttempts をリセット） */
let stableConnectionTimer: NodeJS.Timeout | null = null;
/** 最後の砦: ws が死んでいて reconnectTimer も無い状態を検出する常駐監視（60秒間隔） */
let supervisorTimer: NodeJS.Timeout | null = null;
/** disconnect() 呼び出し後（SIGINT 等）は supervisor / scheduleReconnect を一切発動しない */
let shuttingDown = false;
let currentConfig: AgentConfig | null = null;
let currentMachineId: string | null = null;
/** Server から配信されたプランモード許可ツール（null = デフォルト使用） */
let serverAllowedTools: string[] | null = null;
/** Server から配信された全許可モード（true = 全ツール自動承認） */
let serverSkipPermissions = false;
/** Server から配信された AskUserQuestion 無効化フラグ */
let serverDisableAsk = false;

// サイクルP1: capability-sync.ts（共通層）からの結果送信を DI で受け取る。
// connection.ts → capability-sync.ts への一方向 import に留め、逆方向の直接 import による
// 循環を避けるための注入（capability-sync.ts 冒頭のコメント参照）。
setCapabilitySyncSender((outcome) => {
  if (!currentMachineId) return; // 認証未完了時は送りようがない（reconcile 側も currentConfig 無ければ動かない想定）
  const payload: AgentCapabilitySyncPayload = { ...outcome, machineId: currentMachineId };
  sendMessage({ type: 'agent:capability:sync', payload });
});

/** serverSkipPermissions の現在値を返すゲッター（セッション中の動的参照用） */
export function getServerSkipPermissions(): boolean {
  return serverSkipPermissions;
}

/** serverDisableAsk の現在値を返すゲッター（SDK disallowedTools 用） */
export function getServerDisableAsk(): boolean {
  return serverDisableAsk;
}

// 再接続状態（バックオフ管理）
let reconnectAttempts = 0;
/** 最後に WebSocket 接続が確立した時刻（ログの接続継続時間表示用） */
let lastConnectedAt = 0;
/** サーバーがプロトコルバージョン不足で接続拒否した場合 true（再接続ループを停止） */
let protocolUpdateRequired = false;
/**
 * 再起動耐性サイクル（2026-11-25）: `server:restarting` を受けたら true にし、次の close で
 * 指数バックオフを使わず短い固定待ちで再接続する（サーバーはもう予告どおり落ちることが
 * 分かっているため、通常の切断と違って「少し待って様子を見る」必要が無い）。
 */
let expectRestart = false;

/** 接続監視タイマーを解除する（open / close / error / disconnect の各経路で呼ぶ） */
function clearConnectWatchdog() {
  if (connectWatchdogTimer) {
    clearTimeout(connectWatchdogTimer);
    connectWatchdogTimer = null;
  }
}

/** 安定接続判定タイマーを解除する（close / error / disconnect の各経路で呼ぶ） */
function clearStableConnectionTimer() {
  if (stableConnectionTimer) {
    clearTimeout(stableConnectionTimer);
    stableConnectionTimer = null;
  }
}

/** 最後に更新を開始した時刻（二重更新防止用、60秒で自動解除） */
let updateStartedAt = 0;

/**
 * サイクル3.1 (D2): 実行中 AI ターンのため更新を保留中か。
 * プロセス寿命内だけのフラグ（永続化しない。サーバー側は次スイープで `server:agent:update` を
 * 再送するので、Agent 再起動等で失われても問題ない）。30 秒間隔の再確認タイマーが動いている間 true。
 */
let pendingUpdate = false;
/** 保留を開始した時刻（`PENDING_UPDATE_GIVE_UP_MS` 超過の判定に使う） */
let pendingUpdateSince = 0;
/** 保留中の再確認タイマー（`clearInterval` 用に保持） */
let pendingUpdateRecheckTimer: ReturnType<typeof setInterval> | null = null;
/** 保留してからこの時間を超えたら諦める（サーバーが次スイープで再送するため失っても問題ない） */
const PENDING_UPDATE_GIVE_UP_MS = 2 * 60 * 60 * 1000;
/** 再確認の間隔 */
const PENDING_UPDATE_RECHECK_MS = 30 * 1000;

/**
 * サイクル3.1 (D2): 保留中の再確認タイマーを起動する（既に動いていれば何もしない）。
 * `activeSdkAborts`/`activeSessions` と違い ai-runner.ts の状態には触れず、
 * `handleAgentUpdate()` を再入させて判定し直すだけ（判定ロジックの単一情報源を保つため）。
 */
function armPendingUpdateRecheck(): void {
  if (pendingUpdateRecheckTimer) return;
  pendingUpdateRecheckTimer = setInterval(() => {
    if (Date.now() - pendingUpdateSince > PENDING_UPDATE_GIVE_UP_MS) {
      console.warn(`⏰ Agent update deferred for over ${PENDING_UPDATE_GIVE_UP_MS / 60000}min, giving up (server will resend on next sweep)`);
      clearPendingUpdateRecheck();
      return;
    }
    void handleAgentUpdate();
  }, PENDING_UPDATE_RECHECK_MS);
}

/** サイクル3.1 (D2): 保留状態を解除する（更新を実際に開始する直前、または諦めるときに呼ぶ） */
function clearPendingUpdateRecheck(): void {
  if (pendingUpdateRecheckTimer) {
    clearInterval(pendingUpdateRecheckTimer);
    pendingUpdateRecheckTimer = null;
  }
  pendingUpdate = false;
}

// Pong timeout detection
const PONG_TIMEOUT = 45000; // 45 seconds
let lastPongReceived = Date.now();

/** Claude ログイン状態チェックの間隔（15分）。頻繁すぎると子プロセス起動コストが無視できないため長めに設定 */
const CLAUDE_AUTH_CHECK_INTERVAL = 15 * 60 * 1000;

// Application-level heartbeat interval (30 seconds)
const APP_PING_INTERVAL = 30000;

// #291-B: コンテキスト使用率の警告閾値（%）。超過で `x` による履歴クリアを促し、1M 上限突破を予防する。
const CONTEXT_WARN_THRESHOLD = 85;
const CONTEXT_HARD_THRESHOLD = 95;

// Store session info for prompt handling
interface SessionInfo {
  projectPath: string;
  aiTool: AiTool;
  claudeSessionId: string; // UUID for Claude Code --session-id (legacy, not used with --resume)
  claudeResumeSessionId?: string; // Session ID from Claude Code for --resume
  history: ConversationEntry[]; // Conversation history (persisted to file)
  pendingWorkState?: WorkState; // Work state to include in next prompt
  /** 端末インタフェースモード（Project 単位、ai:prompt / exec payload から最新値を反映） */
  terminalMode?: boolean;
  contextWarned?: boolean; // #291-B: コンテキスト警告を既に送信済みか（スパム防止。閾値未満に戻ると解除）
  /** #372: Claude 自動メモリ（MEMORY.md）肥大の警告を既に送信済みか（1 セッション 1 回まで） */
  memoryIndexWarned?: boolean;
  /** core#336: MCP submission 単位のスコープ識別子。指定時は `.devrelay/sessions/<agentScopeId>/` を使う（対話経路は未指定のまま = 従来どおり） */
  agentScopeId?: string;
  /**
   * 案C′ サイクルC1: 一時セッションの状態ポリシー（wire 上の `EphemeralStatePolicy` と同じ値）。
   * `server:session:start` で受け取った値を保持し、以降のターン（`server:ai:prompt`）で
   * payload 側が省略された場合のフォールバックに使う（`resolveSessionStatePolicy()` に渡す）。
   */
  statePolicy?: string;
  /** 共用調査モードサイクル（2026-12-05）: `statePolicy` と同じ仕組みで保持する `crossAskBashAllow`。 */
  crossAskBashAllow?: string[];
}
const sessionInfoMap = new Map<string, SessionInfo>();

/** クロスプロジェクトクエリの開始時刻（タイミング追跡用） */
const sessionTimings = new Map<string, number>();

/**
 * Build a proxy URL with optional authentication credentials
 */
function buildProxyUrl(proxy: ProxyConfig): string {
  const url = new URL(proxy.url);
  if (proxy.username) {
    url.username = proxy.username;
    url.password = proxy.password || '';
  }
  return url.toString();
}

/**
 * Create an HTTP/SOCKS proxy agent based on the proxy URL scheme
 */
function createProxyAgent(proxyConfig: ProxyConfig): Agent {
  const proxyUrl = buildProxyUrl(proxyConfig);

  if (proxyUrl.startsWith('socks4://') || proxyUrl.startsWith('socks5://') || proxyUrl.startsWith('socks://')) {
    return new SocksProxyAgent(proxyUrl);
  } else {
    // HTTP/HTTPS proxy
    return new HttpsProxyAgent(proxyUrl);
  }
}

export async function connectToServer(config: AgentConfig, projects: Project[]) {
  currentConfig = config;
  // サイクルP3-B §5-6: Codex の診断（設定有無ベース、spawn ゼロ）用に aiTools スナップショットを注入
  setAiToolsSnapshot(config.aiTools as unknown as Record<string, unknown>);
  // Agent 起動時にログローテーション（agent.log + 承認ログ）
  setupLogRotation().catch(err => console.error('Log rotation setup failed:', err));
  rotateApprovalLog().catch(err => console.error('Approval log rotation failed:', err));
  // 最後の砦: ws が死んでいて reconnectTimer も無い状態を検出する常駐監視を起動する
  // （通常は不要だが、何らかの経路でタイマーが1つも残らず沈黙する状態に落ちた場合の保険）
  startReconnectSupervisor(config, projects);

  return new Promise<void>((resolve, reject) => {
    // Build WebSocket options with optional proxy
    // handshakeTimeout（原因A）: ws 自身のタイムアウトで CONNECTING のまま止まるのを防ぐ
    const wsOptions: WebSocket.ClientOptions = { handshakeTimeout: CONNECT_TIMEOUT_MS };

    if (config.proxy?.url && shouldBypassProxy(config.serverUrl, config.proxy.noProxy)) {
      // noProxy に一致 → サーバー接続だけ直結する。社内に Server を置き AI API だけ
      // 社内プロキシ経由にする構成では、ここを直結にしないと接続できない
      // （社内プロキシは社内アドレスへ到達できないのが通常）。
      console.log(`🔌 Connecting to ${config.serverUrl} directly (noProxy match, proxy bypassed)...`);
    } else if (config.proxy?.url) {
      wsOptions.agent = createProxyAgent(config.proxy);
      console.log(`🔌 Connecting to ${config.serverUrl} via proxy ${config.proxy.url}...`);
    } else {
      console.log(`🔌 Connecting to ${config.serverUrl}...`);
    }

    // 旧 WebSocket が残っていればクリーンアップ（close ハンドラの誤発火防止）
    if (ws) {
      ws.removeAllListeners();
      if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
        ws.terminate();
      }
    }

    ws = new WebSocket(config.serverUrl, wsOptions);
    // 以降のハンドラは全て thisWs に対して登録する（close/error の「置き換え済みなら無視」判定と
    // 揃えるため。ここから handler 登録までは同期的なので ws と thisWs は常に同一オブジェクト）。
    const thisWs = ws;

    // 自前の接続監視タイマー（原因A の保険）: handshakeTimeout が何らかの理由で効かず
    // CONNECTING のまま止まった場合に terminate() する。terminate() は ws v8 では
    // CONNECTING 中でも abortHandshake() 経由で error → close を必ず発火するため、
    // 既存の close → scheduleReconnect の経路にそのまま戻る。
    clearConnectWatchdog();
    connectWatchdogTimer = setTimeout(() => {
      connectWatchdogTimer = null;
      if (thisWs.readyState === WebSocket.CONNECTING) {
        console.error(`⚠️ Connect watchdog fired (stuck CONNECTING for ${CONNECT_WATCHDOG_MS}ms), terminating...`);
        thisWs.terminate();
      }
    }, CONNECT_WATCHDOG_MS);

    thisWs.on('open', () => {
      clearConnectWatchdog();
      console.log('✅ Connected to server');

      // 接続時刻を記録（ログ表示用）
      lastConnectedAt = Date.now();

      // 安定接続判定（原因B の修正）: open した瞬間に reconnectAttempts を 0 に戻すと、
      // Agent 二重起動によるホットループ（サーバーが新接続のたびに旧 WS を切断する既知の事故。
      // doc/agent_noresponse_20260814.md）で 2 秒間隔のまま無限に接続嵐を起こしてしまう。
      // そのため「60秒 OPEN を維持できたら」リセットする（長時間安定していた接続が切れた
      // 直後は 0 のままなので、正しくバックオフが効く）。
      clearStableConnectionTimer();
      stableConnectionTimer = setTimeout(() => {
        stableConnectionTimer = null;
        reconnectAttempts = 0;
      }, DEFAULTS.reconnectStableThreshold);

      // Note: currentMachineId will be set when server:connect:ack is received

      // Send connect message
      sendMessage({
        type: 'agent:connect',
        payload: {
          machineId: config.machineId,
          machineName: config.machineName,
          token: config.token,
          projects,
          availableAiTools: getAvailableAiTools(config),
          managementInfo: generateManagementInfo(),
          projectsDirs: config.projectsDirs,
          protocolVersion: PROTOCOL_VERSION,
          runningTaskRunIds: getRunningTaskRunIds(),
          // サイクルSB-1b: 'sandbox-host' は実行時に process.platform === 'win32' のときだけ加える
          // （agents/linux パッケージは Linux でも動くため、固定リストでは表現できない）。
          capabilities: shouldDeclareSandboxHostCapability(process.platform)
            ? [...AGENT_CAPABILITIES, 'sandbox-host']
            : [...AGENT_CAPABILITIES],
        },
      });

      // Start ping (both WebSocket-level and application-level) and pong timeout check
      startPing();
      startAppPing();
      startClaudeAuthCheck();
      lastPongReceived = Date.now();
      pongCheckInterval = setInterval(() => {
        const timeSinceLastPong = Date.now() - lastPongReceived;
        if (timeSinceLastPong > PONG_TIMEOUT) {
          console.error(`⚠️ Pong timeout detected (${timeSinceLastPong}ms since last pong), reconnecting...`);
          ws?.terminate();
        }
      }, 15000);
      resolve();
    });

    thisWs.on('pong', () => {
      lastPongReceived = Date.now();
    });

    thisWs.on('message', (data) => {
      try {
        const message: ServerToAgentMessage = JSON.parse(data.toString());
        // デバッグ: pong 以外の受信メッセージタイプをログ出力
        if (message.type !== 'server:pong') {
          console.log(`📩 Received message: ${message.type}`);
        }
        handleServerMessage(message, config);
      } catch (err) {
        console.error('Error parsing server message:', err);
      }
    });

    // close ハンドラ: この WS が既に置き換えられていたら再接続をスキップ
    thisWs.on('close', () => {
      if (ws !== thisWs) {
        console.log('🔌 Old WebSocket closed (replaced), skipping reconnect');
        return;
      }
      clearConnectWatchdog();
      clearStableConnectionTimer();
      const connectedForMs = lastConnectedAt > 0 ? Date.now() - lastConnectedAt : null;
      const connectedForSuffix = connectedForMs !== null ? ` (was connected for ${(connectedForMs / 1000).toFixed(1)}s)` : '';
      console.log(`🔌 Disconnected from server${connectedForSuffix}`);
      stopPing();
      stopAppPing();
      stopClaudeAuthCheck();
      // pongCheckInterval をクリア（再接続時に新規作成されるため、古いものが残るとリーク）
      if (pongCheckInterval) {
        clearInterval(pongCheckInterval);
        pongCheckInterval = null;
      }
      scheduleReconnect(config, projects);
    });

    thisWs.on('error', (err) => {
      clearConnectWatchdog();
      console.error('WebSocket error:', err.message);
      reject(err);
    });
  });
}

/**
 * 最後の砦: 60秒ごとに「ws が生きていない（OPEN/CONNECTING でない）のに reconnectTimer も無い」
 * 状態を検出し、復帰のために scheduleReconnect() を呼ぶ常駐監視ループ。
 *
 * 通常の経路（close → scheduleReconnect、watchdog → terminate → close → scheduleReconnect）で
 * 必ず再接続に戻るはずだが、将来の改修でその経路が壊れた場合でも「タイマーが1つも残らず
 * 永久に沈黙する」という 2026-11-11 の事故の型を構造的に防ぐための二重の保険。
 * disconnect() 後（shuttingDown）やプロトコル不足での意図した停止では発動しない。
 */
function startReconnectSupervisor(config: AgentConfig, projects: Project[]) {
  if (supervisorTimer) return; // 多重起動しない
  shuttingDown = false;
  supervisorTimer = setInterval(() => {
    if (shuttingDown || protocolUpdateRequired) return;
    const wsAlive = ws !== null && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING);
    if (!wsAlive && !reconnectTimer) {
      console.error('⚠️ Reconnect supervisor: no live connection and no pending reconnect timer, recovering...');
      scheduleReconnect(config, projects);
    }
  }, 60000);
}

function stopReconnectSupervisor() {
  if (supervisorTimer) {
    clearInterval(supervisorTimer);
    supervisorTimer = null;
  }
}

function handleServerMessage(message: ServerToAgentMessage, config: AgentConfig) {
  switch (message.type) {
    case 'server:connect:ack':
      if (message.payload.success) {
        // Use machineId from server (DB ID) for heartbeat
        if (message.payload.machineId) {
          currentMachineId = message.payload.machineId;
          console.log(`✅ Authentication successful (machineId: ${currentMachineId})`);
          // machineId が確定した時点で初回チェックを実行（appPing と違い、ここまで待たないと常にスキップされるため）
          checkAndReportClaudeAuth().catch((err) => console.error('[claude-auth] check failed:', err));
          // 再起動耐性サイクル: サーバーが参加者を復元済み（agent-manager.ts の
          // restoreSessionParticipantsForMachine()）になったこの時点で、切断中に積んだ
          // outbox をフラッシュする（完了報告・ツール承認要求がここで初めて再送される）。
          flushOutbox();
        } else {
          console.log('✅ Authentication successful');
        }
        // Server 管理のプロジェクト検索パスが設定されていれば再スキャン
        if (message.payload.projectsDirs) {
          handleProjectsDirsUpdate(message.payload.projectsDirs, config).catch(err =>
            console.error('❌ projectsDirs update failed:', err)
          );
        }
        // Server 管理の allowedTools を受信（null = デフォルト使用）
        if (message.payload.allowedTools !== undefined) {
          serverAllowedTools = message.payload.allowedTools;
          const count = serverAllowedTools ? serverAllowedTools.length : 'default';
          console.log(`🔧 Allowed tools from server: ${count}`);
        }
        // 全許可モードの受信
        if (message.payload.skipPermissions !== undefined) {
          serverSkipPermissions = message.payload.skipPermissions;
          console.log(`${serverSkipPermissions ? '⚡' : '🔐'} Skip permissions mode: ${serverSkipPermissions}`);
        }
        // AskUserQuestion 無効化の受信
        if (message.payload.disableAsk !== undefined) {
          serverDisableAsk = message.payload.disableAsk;
          console.log(`${serverDisableAsk ? '🚫' : '❓'} Disable AskUserQuestion: ${serverDisableAsk}`);
        }
        // プロトコルバージョン不足の警告（接続は成功しているが会話は制限される）
        if (message.payload.updateRequired) {
          console.warn('⚠️ Agent の更新が必要です。会話は制限されます。`u` コマンドで更新してください。');
        }
        // Claude Code スキルファイルを作成・更新（ドキュメント検索用）
        ensureSkillFiles(config).catch(err =>
          console.error('❌ Skill files update failed:', err.message));
        // サイクルP1: Capability 配布設定を受信 → 初回 reconcile を machine スコープキューに積む
        if (message.payload.capabilityConfig !== undefined) {
          setCapabilityConfig(message.payload.capabilityConfig);
          console.log(`🧩 Capability config received: ${message.payload.capabilityConfig ? 'enabled' : 'disabled'}`);
          void requestReconcile('connect');
        }
      } else {
        console.error('❌ Authentication failed:', message.payload.error);
        if (message.payload.updateRequired) {
          console.error('🔄 Agent の更新が必要です。`u` コマンドで更新するか、再インストールしてください。');
          protocolUpdateRequired = true;
        }
        ws?.close();
      }
      break;

    case 'server:task:run':
      void handleTaskRun(message.payload);
      break;

    case 'server:session:start':
      handleSessionStart(message.payload, config);
      break;

    case 'server:session:end':
      handleSessionEnd(message.payload.sessionId);
      break;

    case 'server:ai:prompt':
      handleAiPrompt(message.payload);
      break;

    case 'server:raw:prompt':
      // raw-completion（ゲーム席用の素の completion API）専用の受信ハンドラ。
      // `handleAiPrompt` とは完全に独立した経路（実装プラン D2）。
      handleRawPrompt(message.payload);
      break;

    case 'server:conversation:clear':
      handleConversationClear(message.payload);
      break;

    case 'server:conversation:exec':
      handleConversationExec(message.payload);
      break;

    case 'server:workstate:save':
      handleWorkStateSave(message.payload);
      break;

    case 'server:agreement:apply':
      handleAgreementApply(message.payload);
      break;

    case 'server:storage:save':
      handleStorageSave(message.payload);
      break;

    case 'server:storage:clear':
      handleStorageClear(message.payload);
      break;

    case 'server:pong':
      // Application-level pong received, update last pong time
      lastPongReceived = Date.now();
      break;

    case 'server:history:dates':
      handleHistoryDates(message.payload);
      break;

    case 'server:history:export':
      handleHistoryExport(message.payload);
      break;

    case 'server:ai:list':
      handleAiList(message.payload, config);
      break;

    case 'server:ai:switch':
      handleAiSwitch(message.payload, config);
      break;

    case 'server:ai:cancel':
      handleAiCancel(message.payload);
      break;

    case 'server:config:update':
      if (message.payload.projectsDirs !== undefined) {
        handleProjectsDirsUpdate(message.payload.projectsDirs, config).catch(err =>
          console.error('❌ projectsDirs update failed:', err)
        );
      }
      if (message.payload.allowedTools !== undefined) {
        serverAllowedTools = message.payload.allowedTools;
        const count = serverAllowedTools ? serverAllowedTools.length : 'default';
        console.log(`🔧 Allowed tools updated from server: ${count}`);
      }
      // 全許可モードの更新
      if (message.payload.skipPermissions !== undefined) {
        serverSkipPermissions = message.payload.skipPermissions;
        console.log(`${serverSkipPermissions ? '⚡' : '🔐'} Skip permissions mode updated: ${serverSkipPermissions}`);
      }
      // AskUserQuestion 無効化の更新
      if (message.payload.disableAsk !== undefined) {
        serverDisableAsk = message.payload.disableAsk;
        console.log(`${serverDisableAsk ? '🚫' : '❓'} Disable AskUserQuestion updated: ${serverDisableAsk}`);
      }
      // サイクルP1: Capability 配布設定の更新（null = 機能OFFに戻す）
      if (message.payload.capabilityConfig !== undefined) {
        setCapabilityConfig(message.payload.capabilityConfig);
        console.log(`🧩 Capability config updated: ${message.payload.capabilityConfig ? 'enabled' : 'disabled'}`);
        void requestReconcile('config');
      }
      // ack を送信（pending リトライを停止させる）。capabilityConfig を条件から漏らすと
      // ack が返らず pendingConfigUpdates が MAX_CONFIG_RETRIES まで再送し続けるため必ず含める
      if (currentMachineId && (message.payload.allowedTools !== undefined || message.payload.projectsDirs !== undefined || message.payload.skipPermissions !== undefined || message.payload.disableAsk !== undefined || message.payload.capabilityConfig !== undefined)) {
        sendMessage({
          type: 'agent:config:ack',
          payload: { machineId: currentMachineId },
        });
      }
      break;

    case 'server:agent:version-check':
      handleVersionCheck();
      break;

    case 'server:agent:update':
      handleAgentUpdate();
      break;

    case 'server:capability:sync':
      // busy でも受理し machine スコープの直列化キューに積む（未指定 = 'manual' 扱いで後方互換）
      void requestReconcile(message.payload.trigger ?? 'manual');
      break;

    case 'server:agent:restart':
      console.log('🔄 Restart command received from server. Restarting...');
      if (process.platform === 'win32') {
        // Windows: 遅延リスタート VBS でログファイルロックを回避
        // start-agent.cmd が >> agent.log で排他ロックを保持するため、
        // 旧プロセスが exit してロック解放された後に新プロセスを起動する必要がある。
        // WScript.Sleep 2000 で 2 秒待機してから start-agent.cmd を起動する。
        // cmd.exe /c "ping ... & wscript" 方式は spawn の引数クォーティングで壊れるため、
        // VBS ファイルに Sleep を組み込む（update ハンドラと同じ VBS 実績パターン）
        try {
          const cmdPath = join(getBinDir(), 'start-agent.cmd');
          if (existsSync(cmdPath)) {
            const restartVbsPath = join(getConfigDir(), 'logs', 'restart-agent.vbs');
            // UTF-16LE + BOM で書く（日本語ユーザー名のパスが wscript で化けないように、2026-11-25）
            writeVbsFile(restartVbsPath,
              `WScript.Sleep 2000\r\n` +
              `Set WshShell = CreateObject("WScript.Shell")\r\n` +
              `WshShell.Run """${cmdPath}""", 0, False\r\n`
            );
            const child = spawn('wscript.exe', [restartVbsPath], {
              detached: true,
              stdio: 'ignore',
              windowsHide: true,
            });
            child.unref();
            console.log(`✅ Scheduled delayed restart via VBS: ${restartVbsPath}`);
          } else {
            console.error(`❌ start-agent.cmd not found at ${cmdPath} — agent will stop without restart`);
          }
        } catch (err) {
          console.error(`❌ Failed to relaunch Windows agent: ${err}`);
        }
        // 即座に exit（VBS が 2 秒後に新プロセスを起動する）
        setTimeout(() => process.exit(0), 100);
      } else {
        // Linux/macOS は PM2/systemd/launchd が自動再起動する
        setTimeout(() => process.exit(0), 500);
      }
      break;

    case 'server:doc:sync':
      handleDocSync(message.payload);
      break;

    case 'server:doc:delete':
      handleDocDelete(message.payload);
      break;

    case 'server:project:file:read':
      handleProjectFileRead(message.payload);
      break;

    case 'server:plan:latest':
      handlePlanLatest(message.payload);
      break;

    case 'server:tool:approval:response':
      // Server からのツール承認レスポンスを ai-runner の pendingToolApprovals に転送
      resolveToolApproval(message.payload.requestId, message.payload);
      break;

    case 'server:scaffold:create':
      handleScaffoldCreate(message.payload, config);
      break;

    case 'server:screen:analyzed':
      // Server からの画面解析レスポンスを terminal-runner の pending resolver に転送
      resolveScreenAnalysis(message.payload.requestId, message.payload.analysis);
      break;

    case 'server:response:summarized':
      // Server からの応答要約レスポンスを terminal-runner の pending resolver に転送
      resolveResponseSummary(message.payload.requestId, message.payload.summary);
      break;

    case 'server:claude:login:start':
      handleClaudeLoginStart(message.payload.requestId);
      break;

    case 'server:claude:login:code':
      handleClaudeLoginCode(message.payload.requestId, message.payload.authorizationCode, message.payload.state);
      break;

    case 'server:claude:login:cancel':
      cancelClaudeLogin(message.payload.requestId, 'cancelled by server');
      break;

    case 'server:repo:auth':
      // 読取PATのサーバー配布サイクル: `refreshRepoAuthFromServer()` が待っている Promise を解決する
      resolveRepoAuthRequest(message.payload);
      break;

    case 'server:handover:apply':
      // スレッド引継ぎ（`n`）: doc/handover/ への保存と使用中ポインタの書き込み
      void handleHandoverApply(message.payload);
      break;

    case 'server:restarting':
      // 再起動耐性サイクル: サーバーがまだ正常稼働しているうちに届く予告。次の close で
      // 即再接続する（バックオフを進めない）。届かなくても無期限リトライが代わりに復帰させる。
      console.log(`📢 Server is restarting (notice=${(message.payload as ServerRestartingPayload).noticeMs}ms), will reconnect promptly`);
      expectRestart = true;
      break;
  }
}

/**
 * スレッド引継ぎ（`n`）: 引継ぎ書を doc/handover/ に保存し、引継ぎ先スレッドの scope dir に
 * 使用中ポインタ（handover.json）を書いて、結果をサーバーへ返す。
 */
async function handleHandoverApply(payload: HandoverApplyPayload): Promise<void> {
  if (!currentConfig) return;
  try {
    const { fileName } = await applyHandover({
      projectPath: payload.projectPath,
      sourceSessionId: payload.sourceSessionId,
      targetSessionId: payload.targetSessionId,
      targetAgentScopeId: payload.targetAgentScopeId,
      stamp: payload.stamp,
      content: payload.content,
      previous: payload.previous,
    });
    sendMessage({
      type: 'agent:handover:applied',
      payload: { machineId: currentConfig.machineId, requestId: payload.requestId, ok: true, fileName },
    });
  } catch (err) {
    console.error(`❌ Handover apply failed:`, (err as Error).message);
    sendMessage({
      type: 'agent:handover:applied',
      payload: { machineId: currentConfig.machineId, requestId: payload.requestId, ok: false, error: (err as Error).message },
    });
  }
}

/**
 * タスク（定期実行）の受信ハンドラ。承認カードも質問も出さず、指定ツールだけを許可して実行する。
 * 実行本体は `task-runner.ts`。結果は `agent:task:result` で返す。
 */
async function handleTaskRun(payload: TaskRunPayload) {
  const config = currentConfig;
  if (!config) return;
  const machineId = () => currentMachineId || config.machineId;
  console.log(`⏰ Task run received: ${payload.runId}`);
  await runTask(payload, {
    isClaudeAvailable: () => getAvailableAiTools(config).includes('claude'),
    projectExists: async (path) => {
      try {
        return (await stat(path)).isDirectory();
      } catch {
        return false;
      }
    },
    runAi: (task, signal, onMessage) => sendPromptToAi(
      task.sessionId,
      task.prompt,
      task.projectPath,
      'claude',
      uuidv4(),
      config,
      (output, isComplete) => onMessage(output, isComplete),
      {
        taskGate: { allowedTools: task.allowedTools, signal },
        model: task.model,
        forceNewSession: true,
        persistProjectState: false,
        disableAsk: true,
      },
    ),
    sendAck: (ack) => sendMessage({ type: 'agent:task:ack', payload: { ...ack, machineId: machineId() } }),
    sendResult: (result) => sendMessage({ type: 'agent:task:result', payload: { ...result, machineId: machineId() } }),
  });
}

/**
 * raw-completion（ゲーム席用の素の completion API）の Server → Agent プロンプト受信ハンドラ。
 * `handleAiPrompt`（対話セッション向け）とは完全に独立した専用経路（実装プラン D2）。
 * `sessionInfoMap` / `conversation-store` / `.devrelay-output` など対話セッション向けの永続状態は
 * 一切読み書きしない。`sendPromptToAi` の `rawMode: true` により以下が適用される:
 *   - system prompt 完全置換（DevRelay の前置き・Agreement・プランモード指示を一切付与しない）
 *   - tools:[] + disallowedTools + canUseTool 無条件 deny + permissionMode:'plan' の4層防御
 *   - `reconcileForRunner()`（最大3分ブロック）と言語指示付与をスキップ
 *
 * Phase 1.1（空レスポンス根治）: `onOutput` は `isComplete` の観測に徹し、**連結は一切しない**。
 * 理由は `sendPromptToAiSdk` の最終 `onOutput` 呼び出しが本文を渡さない仕様（出力ありなら空文字、
 * 無しなら `'(No response from AI)'`）であることに加え、同じコールバックにツール使用マーカーや
 * auto-compact 通知等の進捗ノイズが将来混入しうるため（4層防御が破れた際にゲーム応答へ
 * 進捗ノイズが紛れ込む構造的な穴を、連結ロジックを持たないことで塞ぐ）。
 * 本文は `sendPromptToAi()` の戻り値（`AiRunResult.rawOutput`）が唯一の正であり、
 * `resolveRawCompletionResult()`（外部 import ゼロの純関数、`raw-completion-mode.ts`）に
 * 判定を委譲する。deny されたツール名（`AiRunResult.rawDeniedTools`）も同様にここで受け取り、
 * 非空なら `console.warn` で可観測にする（`agent.log` が読めない問題の恒久対策）。
 * `sent` ラッチで `agent:raw:result` の二重送信を防ぎ、`finally` で必ず応答する
 * （サーバー側 timeout に頼らない設計）。
 *
 * Phase 1.4: SDK の query() には `payload.projectPath`（対象プロジェクトのパス）ではなく
 * `ensureRawCwd()`（`raw-cwd.ts`、中立な固定ディレクトリ `/tmp/seat` 等）を渡す。
 * SDK が自動注入する `type:"environment"` アタッチメント（cwd・OS・シェル・日付）に
 * プロジェクトパス・ユーザー名・プロジェクト名が載る事故を防ぐため（`payload.projectPath` は
 * 既存経路の cwd 決定ロジックには一切影響しない。raw 経路内でのみ未使用のまま残す）。
 *
 * Phase 2: `payload.ai === 'codex'` は `handleRawPromptCodex()`（`raw-codex-mode.ts`/
 * `raw-codex-runner.ts` 経由で `codex exec` を実行）へ分岐する。以下の Claude SDK 経路
 * （`sendPromptToAi(...,'claude',...)`）は `payload.ai` が未指定または `'claude'` のときのみ実行され、
 * Phase 2 で 1 行も変更していない。
 */
async function handleRawPrompt(payload: RawPromptPayload) {
  if (payload.ai === 'codex') {
    return handleRawPromptCodex(payload);
  }

  const { requestId, sessionId, system, prompt, model, timeoutMs, effort } = payload;
  if (!currentMachineId || !currentConfig) return;

  let sent = false;
  const send = (result: Omit<RawResultPayload, 'requestId' | 'sessionId'>) => {
    if (sent) return;
    sent = true;
    sendMessage({
      type: 'agent:raw:result',
      payload: { requestId, sessionId, ...result },
    });
  };

  // Agent 側タイムアウト（Server 側 timeoutS より短い予算。実装プランの「timeout の歪み」対策で
  // Agent の finally 応答が Server 側 timeout より先に確定するようにする）。
  // 09-25: 504 相当の結果を送った直後に、実行中の SDK query を cancelAiSession() で abort する
  // （504 を返した後もサブスク枠を消費し続ける問題の対策。onRawTimeout() 参照）。
  const timeoutHandle = setTimeout(() => {
    onRawTimeout({
      sessionId,
      send: () => send({ ok: false, stopReason: 'timeout', errorMessage: 'raw-completion timed out on agent side', deniedTools: [] }),
      cancel: cancelAiSession,
    });
  }, timeoutMs);

  const startedAt = Date.now();
  try {
    // isComplete=true の onOutput 呼び出しの観測結果（本文の連結はしない。上記 JSDoc 参照）
    let completionText = '';
    let completionSeen = false;
    let usageData: AiUsageData | undefined;
    let observedStopReason: string | undefined;

    const runResult = await sendPromptToAi(
      sessionId,
      composeRawPrompt(prompt),
      ensureRawCwd(),
      'claude',
      sessionId,
      currentConfig,
      (output, isComplete, usage, _extractedSessionId, reason) => {
        if (!isComplete) return;
        completionSeen = true;
        completionText = output;
        usageData = usage;
        observedStopReason = reason;
      },
      {
        rawMode: true,
        systemPrompt: system,
        model,
        forceNewSession: true,
        persistProjectState: false,
        terminalMode: false,
        rawEffort: effort,
      }
    );

    const resolved = resolveRawCompletionResult({
      rawOutput: runResult.rawOutput,
      completionText,
      completionSeen,
      stopReason: observedStopReason,
      deniedTools: runResult.rawDeniedTools,
    });

    if (resolved.deniedTools.length > 0) {
      console.warn(`🛑 raw mode: ${resolved.deniedTools.length} 件のツール呼び出しを deny しました (session=${sessionId}): ${resolved.deniedTools.join(', ')}`);
    }

    send({
      ok: resolved.ok,
      text: resolved.text,
      output: resolved.text, // @deprecated 旧サーバー互換の別名
      usageData,
      stopReason: resolved.stopReason,
      errorMessage: resolved.errorMessage,
      deniedTools: resolved.deniedTools,
      agentDurationMs: Date.now() - startedAt,
    });
  } catch (err) {
    send({
      ok: false,
      stopReason: 'error',
      errorMessage: err instanceof Error ? err.message : String(err),
      deniedTools: [],
      agentDurationMs: Date.now() - startedAt,
    });
  } finally {
    clearTimeout(timeoutHandle);
  }
}

/**
 * raw-completion Phase 2: `payload.ai === 'codex'` 用のプロンプト受信ハンドラ（`handleRawPrompt()` から
 * 分岐）。`sessionInfoMap`/`conversation-store`/`.devrelay-output` 等の対話セッション向け永続状態は
 * 一切読み書きしない点は Claude 経路と同じ。
 *
 * Claude 経路との違い:
 *   - system prompt の「完全置換」相当の手段が Codex に無いため、`raw-codex-mode.ts` の
 *     `buildRawCodexArgs()` が `-c developer_instructions=` へ system を渡す（ファイル冒頭 JSDoc 参照）
 *   - ツールの deny は事前ブロックではなく事後検出（`sandbox_mode="read-only"` + `approval_policy="never"`
 *     で書き込み・ネットワークは失敗するが、読み取り系シェルコマンドは cwd 内で成立しうる。
 *     `resolveRawCodexResult()` が `item.completed` の実行系アイテムを検出したらエラーにする）
 *   - `codex` コマンドが未設定（`currentConfig.aiTools.codex` 無し）の場合はエラー応答する
 *     （サーバー側 `decideRawAiGate()` が capability/availableAiTools で事前に弾く設計だが、
 *     Agent 側でも二重に防御する）
 *
 * cwd は Claude 経路と同じ `ensureRawCwd()`（`/tmp/seat` 等、中立ディレクトリ）を使う。
 */
async function handleRawPromptCodex(payload: RawPromptPayload) {
  const { requestId, sessionId, system, prompt, model, timeoutMs, effort } = payload;
  if (!currentMachineId || !currentConfig) return;

  let sent = false;
  const send = (result: Omit<RawResultPayload, 'requestId' | 'sessionId'>) => {
    if (sent) return;
    sent = true;
    sendMessage({
      type: 'agent:raw:result',
      payload: { requestId, sessionId, ...result },
    });
  };

  const codexCommand = currentConfig.aiTools.codex?.command;
  if (!codexCommand) {
    send({ ok: false, stopReason: 'error', errorMessage: 'codex is not configured on this agent', deniedTools: [] });
    return;
  }

  // Agent 側タイムアウト（Server 側 timeoutS より短い予算。Claude 経路と同じ「timeout の歪み」対策の
  // 保険。実際のプロセス kill は `runRawCodex()` 内部の timeoutMs で行われるため、ここは二重の安全網）。
  const timeoutHandle = setTimeout(() => {
    send({ ok: false, stopReason: 'timeout', errorMessage: 'raw-completion (codex) timed out on agent side', deniedTools: [] });
  }, timeoutMs);

  const startedAt = Date.now();
  const proxyEnv: Record<string, string> = {};
  if (currentConfig.proxy?.url) {
    const proxyUrl = buildProxyUrl(currentConfig.proxy);
    proxyEnv.HTTP_PROXY = proxyUrl;
    proxyEnv.HTTPS_PROXY = proxyUrl;
    proxyEnv.http_proxy = proxyUrl;
    proxyEnv.https_proxy = proxyUrl;
  }

  try {
    const result = await runRawCodex({
      command: codexCommand,
      cwd: ensureRawCwd(),
      system,
      prompt,
      model,
      timeoutMs,
      proxyEnv,
      effort,
    });

    if (result.deniedTools.length > 0) {
      console.warn(`🛑 raw mode (codex): ${result.deniedTools.length} 件のツール呼び出しを deny しました (session=${sessionId}): ${result.deniedTools.join(', ')}`);
    }

    send({
      ok: result.ok,
      text: result.text,
      output: result.text, // @deprecated 旧サーバー互換の別名
      usageData: result.usageData,
      stopReason: result.stopReason,
      errorMessage: result.errorMessage,
      deniedTools: result.deniedTools,
      agentDurationMs: Date.now() - startedAt,
    });
  } catch (err) {
    send({
      ok: false,
      stopReason: 'error',
      errorMessage: err instanceof Error ? err.message : String(err),
      deniedTools: [],
      agentDurationMs: Date.now() - startedAt,
    });
  } finally {
    clearTimeout(timeoutHandle);
  }
}

/**
 * #326 Phase2: `login` フロー開始要求を受けて `claude-login.ts` の `startClaudeLogin()` を呼び出し、
 * 結果（`manualUrl` または失敗理由）を `agent:claude:login:url` / `agent:claude:login:result` で
 * サーバーへ返す。
 */
async function handleClaudeLoginStart(requestId: string) {
  if (!currentMachineId) return;
  const result = await startClaudeLogin(requestId);
  if (result.ok) {
    sendMessage({
      type: 'agent:claude:login:url',
      payload: { machineId: currentMachineId, requestId, manualUrl: result.manualUrl },
    });
  } else {
    sendMessage({
      type: 'agent:claude:login:result',
      payload: { machineId: currentMachineId, requestId, ok: false, error: result.error },
    });
  }
}

/**
 * #326 Phase2: `login <code#state>` で投入された認可コードを `claude-login.ts` の
 * `submitClaudeLoginCode()` に渡し、結果を `agent:claude:login:result` でサーバーへ返す。
 */
async function handleClaudeLoginCode(requestId: string, authorizationCode: string, state: string) {
  if (!currentMachineId) return;
  const result = await submitClaudeLoginCode(requestId, authorizationCode, state);
  if (result.ok) {
    sendMessage({
      type: 'agent:claude:login:result',
      payload: { machineId: currentMachineId, requestId, ok: true, account: result.account },
    });
  } else {
    sendMessage({
      type: 'agent:claude:login:result',
      payload: { machineId: currentMachineId, requestId, ok: false, error: result.error },
    });
  }
}

async function handleSessionStart(
  payload: { sessionId: string; projectName: string; projectPath: string; aiTool: AiTool; agentScopeId?: string; statePolicy?: string; crossAskBashAllow?: string[] },
  config: AgentConfig
) {
  const { sessionId, projectName, projectPath, aiTool: requestedAiTool, agentScopeId } = payload;

  // #348: crossquery_/teamexec_/askdesc_ は一時セッション（projectPath 上の状態を読み書きしない）。
  // 旧 isCrossQuery（crossquery_/teamexec_ のみ）は askdesc_ を含んでいなかったが、
  // WebUI のプロジェクト説明生成も同じ理由で一時扱いにすべきため isEphemeralSession に統一する。
  const isEphemeral = isEphemeralSession(sessionId);
  // 案C′ サイクルC1 + サイクルG: 一時セッションが projectPath 上の状態をどこまで読み書きしてよいか、
  // および機体グローバル状態（approve-all）・サーバーへの報告（Project.defaultAi）を触ってよいかの
  // 許可リスト。サーバーが statePolicy を送らない限り（isolated 未配線の経路）、
  // isEphemeral の二値判定と完全に同じ結果になる。resolveEffectiveAiTool/resetApproveAllMode の
  // ガードに使うため、両方より前に計算する（サイクルG: 計算順序を前倒し）。
  const statePolicy = resolveSessionStatePolicy(sessionId, {
    statePolicy: payload.statePolicy,
    agentScopeId,
    crossAskBashAllow: payload.crossAskBashAllow,
  });

  // Devin 専用端末等でサーバー指定の AI が未インストールなら、実際に使えるツールへ差し替える
  const aiTool = await resolveEffectiveAiTool(requestedAiTool, config);
  if (aiTool !== requestedAiTool) {
    console.log(`⚠️ AI ${requestedAiTool} not installed on this machine → using ${aiTool} instead`);
    // 2026-10-02 修正: 差し替えをサーバーへ報告する（既存の agent:session:aiTool メッセージ・
    // handleSessionAiTool() を利用）。これが無いと Session.aiTool / Project.defaultAi が
    // 要求値（例: claude）のまま残り、サーバーは要求ツール用のモデル設定を解決し続けてしまい、
    // 実際に動くツール（例: devin）へモデル未指定のまま渡ってしまう（組織 AI デフォルト無視事故）。
    // サイクルG: isolated（クロスユーザー ask）では報告しない — 他人の質問 1 通で所有者の
    // Project.defaultAi が書き換わる既存バグ（`handleSessionAiTool` 参照）を再発させないため。
    if (statePolicy.reportAiToolSubstitution) {
      sendMessage({
        type: 'agent:session:aiTool',
        payload: { machineId: config.machineId, sessionId, aiTool },
      });
    }
  }

  // 新セッション開始時に「以降すべて許可」モードをリセット（前セッションの状態を引き継がない）。
  // サイクルG（G-8）: 一時セッション全般（legacy/isolated とも）ではこの機体グローバル状態に
  // 触らない（一時セッションの開始/終了が対話セッションの「以降すべて許可」を消す既存バグの根治）。
  if (statePolicy.approveAllState) {
    resetApproveAllMode();
  }

  const crossLabel = sessionId.startsWith('teamexec_') ? 'TEAM-EXEC' : sessionId.startsWith('askdesc_') ? 'ASK-DESC' : 'CROSS-QUERY';
  console.log(`🚀 Starting session: ${sessionId}${isEphemeral ? ` [${crossLabel}]` : ''}`);
  console.log(`   Project: ${projectName} (${projectPath})`);
  console.log(`   AI Tool: ${aiTool}`);
  if (isEphemeral) {
    // クロスプロジェクトクエリのタイミング追跡開始
    sessionTimings.set(sessionId, Date.now());
  }

  // 2026-10-29 Devin 記憶喪失事故: WS 再接続後の server:session:start 再送で、メモリ上の履歴が
  // 「書きかけファイルから読んだ空の履歴」に置き換わった。同じ会話の SessionInfo が既にあれば
  // 置き換えずに使い回す（ファイルも読み直さない）。判定は session-info-reuse.ts。
  const existingSessionInfo = sessionInfoMap.get(sessionId);
  const reuseSessionInfo = canReuseSessionInfo(existingSessionInfo, { projectPath, agentScopeId, isEphemeral });

  // #348: 一時セッションは conversation.json を読まない（全セッション共有の resume/履歴汚染を防ぐ）
  // core#336: agentScopeId 指定時はスコープ専用ディレクトリを読む（対話経路は agentScopeId 未指定 = 従来どおり）
  // 案C′: resumable（statePolicy.scopedConversation）なら scope dir から読む
  // 2026-10-29: 同じ会話の SessionInfo を使い回すときはファイルを読み直さない（reuseSessionInfo）
  const loadedHistory = !reuseSessionInfo && statePolicy.scopedConversation ? await loadConversation(projectPath, agentScopeId) : [];
  // 案C′ 二段防御（④）: forcePlanTurn のときは load 時点で exec マーカーを取り除き、
  // isExecTriggered 系の判定（rescanProjectsAndSync 等）に一切影響させない。
  const history = statePolicy.forcePlanTurn ? loadedHistory.filter(h => h.role !== 'exec') : loadedHistory;

  // Check for pending work state (auto-continue feature)
  // G-2（Phase C 既存バグ修正）: 一時セッション（crossquery_ 等）は所有者の作業途中メモを
  // 読んではならない。無条件に読むと、借り手向けのプロンプトに所有者のメモが混入し
  // （クロスユーザーのデータ露出）、かつ下の handleAiPrompt 側で archiveWorkState() が
  // 呼ばれて所有者の auto-continue が消費されてしまう（ask は何度でも繰り返せるため、
  // 最初の ask で auto-continue が「使われた」ことになり、対話セッション側で本来
  // 続くはずだった work state が失われる）。
  // サイクルG（Q5）: 静的ガード（apps/server/tests/cross-team-chat-wiring.test.mjs）も
  // statePolicy.workState の判定へ更新したため、`isEphemeral` 直書きから切り替える
  // （legacy/resumable/isolated は全て workState:false のため挙動は不変）。
  const pendingWorkState = statePolicy.workState ? await loadWorkState(projectPath) : null;
  if (pendingWorkState) {
    console.log(`📂 Found pending work state: ${pendingWorkState.summary}`);
  }

  // Check DevRelay Agreement status（詳細な状態を取得）
  const agreementStatus = await getAgreementStatusType(projectPath);
  const statusLabels = { latest: '最新版', outdated: '旧版（更新推奨）', none: '未対応' };
  console.log(`📋 DevRelay Agreement: ${statusLabels[agreementStatus]}`);

  // Check for storage context
  const hasStorageContext = await loadStorageContext(projectPath) !== null;
  if (hasStorageContext) {
    console.log(`📂 Storage context found for project`);
  }

  if (reuseSessionInfo && existingSessionInfo) {
    // 履歴・resume ID・端末モード等はメモリ上の値をそのまま引き継ぐ（並行中のターンが同じオブジェクトを使っているため）。
    // サーバー指定の AI ツールと保留中の作業状態だけ最新に合わせる。
    existingSessionInfo.aiTool = aiTool;
    existingSessionInfo.statePolicy = payload.statePolicy;
    existingSessionInfo.crossAskBashAllow = payload.crossAskBashAllow;
    if (pendingWorkState) {
      existingSessionInfo.pendingWorkState = pendingWorkState;
    }
    console.log(`📋 Session ${sessionId} already in memory, reusing (history: ${existingSessionInfo.history.length} entries)`);
  } else {
    // Load existing Claude session ID for --resume
    // #348: 一時セッションは resume しない（対話セッションと同じ --resume を共有すると輻輳の原因になる）
    // core#336: agentScopeId 指定時はスコープ専用ディレクトリから読む
    // 案C′: resumable（statePolicy.scopedConversation）なら scope dir から resume できる
    const claudeResumeSessionId = statePolicy.scopedConversation ? await loadClaudeSessionId(projectPath, agentScopeId) : undefined;
    if (claudeResumeSessionId) {
      console.log(`📋 Found existing Claude session: ${claudeResumeSessionId.substring(0, 8)}...`);
    }

    // Generate UUID for Claude Code session and store session info
    const claudeSessionId = uuidv4();
    sessionInfoMap.set(sessionId, {
      projectPath,
      aiTool,
      claudeSessionId,
      claudeResumeSessionId: claudeResumeSessionId || undefined,
      history,
      pendingWorkState: pendingWorkState || undefined,
      agentScopeId,
      statePolicy: payload.statePolicy,
      crossAskBashAllow: payload.crossAskBashAllow
    });
    console.log(`📋 Session ${sessionId} -> Claude Session ${claudeSessionId}`);
  }

  try {
    await startAiSession(sessionId, projectPath, aiTool, config, (output, isComplete) => {
      sendMessage({
        type: 'agent:ai:output',
        payload: {
          machineId: config.machineId,
          sessionId,
          output,
          isComplete,
        },
      });
    });

    sendMessage({
      type: 'agent:ai:status',
      payload: {
        machineId: config.machineId,
        sessionId,
        status: 'running',
        agreementStatus,
        hasStorageContext,
      },
    });
  } catch (err: any) {
    console.error('Failed to start AI session:', err);
    sendMessage({
      type: 'agent:ai:status',
      payload: {
        machineId: config.machineId,
        sessionId,
        status: 'error',
        error: err.message,
      },
    });
  }
}

async function handleSessionEnd(sessionId: string) {
  console.log(`⏹️ Ending session: ${sessionId}`);
  await stopAiSession(sessionId);
  // サイクルSB-1b: セッション終了時にサーバー伝達の Sandbox フラグも消す（次回同じ sessionId が
  // 再利用される場合に古い値が残らないようにする。消しても次ターンの payload で再設定される）
  clearServerSandboxEnabled(sessionId);
  // #348: 一時セッション（ask-member/teamexec-member/askDesc）は二度と再利用されないため、
  // sessionInfoMap に残したままだとメモリリークになる（対話セッションは同じ sessionId を
  // 再利用し続けるため削除しない）
  if (isEphemeralSession(sessionId)) {
    sessionInfoMap.delete(sessionId);
  }
}

/** 実行中の AI プロセスをキャンセルし、Server に完了通知を送信 */
async function handleAiCancel(payload: AiCancelPayload) {
  const { sessionId } = payload;
  console.log(`⛔ Cancel requested for session ${sessionId}`);

  const cancelled = cancelAiSession(sessionId);

  if (currentConfig) {
    sendMessage({
      type: 'agent:ai:cancelled',
      payload: {
        machineId: currentConfig.machineId,
        sessionId,
        // #355: 従来は cancelAiSession() の戻り値を無視して常に「キャンセルしました」と
        // 送信していた（Claude SDK 経路は必ず false を返すため嘘の成功表示になっていた）。
        // 実際の戻り値をそのまま載せ、サーバー側で正直に判定できるようにする。
        cancelled,
      },
    });
  }

  if (!cancelled) {
    console.log(`⚠️ No running process to cancel for session ${sessionId}`);
  }
}

/**
 * スレッド管理 cycle2: `agentScopeId` を解決してそのスレッドの scope dir 配下だけをクリアする。
 * payload に `agentScopeId` が無い場合は sessionInfoMap に記録済みの値にフォールバックする
 * （旧サーバー × 新 Agent の組み合わせでも既定スレッドを巻き添えにしない防御）。
 * どちらも無ければ従来どおり `.devrelay/` 直下（既定スレッド）をクリアする。
 *
 * 例外安全: `resolveScopeDir()`（呼び出し先の各 clear/archive 関数経由）は不正な agentScopeId で
 * throw するが、このハンドラは await されずに呼ばれる（server:conversation:clear のディスパッチ側）ため、
 * 捕捉しないと unhandled rejection で Agent プロセスが落ちうる。必ず try/catch で囲む。
 */
export async function handleConversationClear(payload: { sessionId: string; projectPath: string; agentScopeId?: string }) {
  const { sessionId, projectPath } = payload;
  const agentScopeId = payload.agentScopeId ?? sessionInfoMap.get(sessionId)?.agentScopeId;
  console.log(`🗑️ Clearing conversation for session ${sessionId} (scope: ${agentScopeId ?? 'default'})`);

  try {
    // 1. 現在の履歴をロードしてアーカイブ保存（アーカイブ先も scope 配下）
    const history = await loadConversation(projectPath, agentScopeId);
    if (history.length > 0) {
      await archiveConversation(projectPath, history, agentScopeId);
    }

    // 2. 会話履歴ファイルをクリア
    await clearConversation(projectPath, agentScopeId);

    // 3. Claude / Devin / Codex セッション ID をクリア（次回プロンプトで新規セッション開始）
    await clearClaudeSessionId(projectPath, agentScopeId);
    await clearDevinSessionId(projectPath, agentScopeId);
    await clearDevinModel(projectPath, agentScopeId); // このサイクル: モデル情報もセッションIDと一緒にクリア
    await clearDevinAtifStepOffset(projectPath, agentScopeId); // #365: ATIF累計ステップ数オフセットも三つ目の要素として同時にクリアする
    await clearDevinPermissionMode(projectPath, agentScopeId); // #368 Phase2a: パーミッションモード記録も四つ目の要素として同時にクリアする
    await clearCodexSessionId(projectPath, agentScopeId); // #308
    await clearOpencodeSessionId(projectPath, agentScopeId); // opencode CLI 統合サイクル（2026-12-02）

    // 4. メモリ内の履歴とセッション ID もクリア
    const sessionInfo = sessionInfoMap.get(sessionId);
    if (sessionInfo) {
      sessionInfo.history = [];
      sessionInfo.claudeResumeSessionId = undefined;
      console.log(`📋 In-memory history and Claude session ID cleared for session ${sessionId}`);
    }
  } catch (err) {
    // 不正な agentScopeId 等で resolveScopeDir() が throw してもプロセスを落とさない
    console.error(`❌ Failed to clear conversation for session ${sessionId} (scope: ${agentScopeId ?? 'default'}):`, (err as Error).message);
  }
}

/**
 * `markExecPoint`（conversation-store.ts）のメモリ内専用版（#348）。
 * 一時セッション（ask-member/teamexec-member）は projectPath 上の conversation.json を
 * 読み書きしないため、exec マーカーもディスクに書かずメモリ内の history にのみ追加する。
 */
function markExecPointInMemory(history: ConversationEntry[]): ConversationEntry[] {
  return [...history, {
    role: 'exec',
    content: '--- EXEC: Implementation Started ---',
    timestamp: new Date().toISOString()
  }];
}

async function handleConversationExec(payload: { sessionId: string; projectPath: string; userId: string; prompt?: string; skipPermissions?: boolean; disableAsk?: boolean; terminalMode?: boolean; sandboxEnabled?: boolean; model?: string; aiTool?: AiTool; isWCommand?: boolean; language?: Language; permissionPolicy?: string; agentScopeId?: string; resumeSessionId?: string; turnId?: string }) {
  const { sessionId, projectPath, userId, prompt: customPrompt } = payload;
  console.log(`🚀 Marking exec point for session ${sessionId}${customPrompt ? ` (custom prompt: ${customPrompt})` : ''}`);

  // #348: 一時セッションは exec マーカーも projectPath 上のファイルに書かない
  // （対話セッションと conversation.json を共有しているため、書くと相互汚染する）
  const isEphemeral = isEphemeralSession(sessionId);

  // exec = 新しい会話の開始 → 「以降すべて許可」モードをリセット。
  // サイクルG（G-8）: 一時セッション（teamexec_ 等）ではこの機体グローバル状態に触らない
  // （teamexec の exec 1 回が対話セッションの「以降すべて許可」を消す既存バグの根治。
  // cross ask は本関数自体を呼ばないため isolated はここに到達しない）。
  if (!isEphemeral) {
    resetApproveAllMode();
  }

  // exec 開始時に skipPermissions / disableAsk を同期（server:config:update 配信失敗のフォールバック）
  if (payload.skipPermissions !== undefined) {
    serverSkipPermissions = payload.skipPermissions;
    console.log(`⚡ Skip permissions synced on exec: ${serverSkipPermissions}`);
  }
  if (payload.disableAsk !== undefined) {
    serverDisableAsk = payload.disableAsk;
    console.log(`🚫 Disable AskUserQuestion synced on exec: ${serverDisableAsk}`);
  }

  let sessionInfo = sessionInfoMap.get(sessionId);

  if (sessionInfo) {
    // #307: Server から aiTool が送られてきていて既存の sessionInfo と異なる場合は
    // DB (Session.aiTool) を正として上書きする（`a` での切り替え直後の exec 等）。
    if (payload.aiTool && payload.aiTool !== sessionInfo.aiTool && currentConfig) {
      const resolved = await resolveEffectiveAiTool(payload.aiTool, currentConfig);
      if (resolved !== sessionInfo.aiTool) {
        console.log(`🔄 [exec] aiTool synced from server: ${sessionInfo.aiTool} -> ${resolved}`);
        sessionInfo.aiTool = resolved;
      }
    }
    // core#336: 通常は plan の server:session:start で既に agentScopeId が入っているが、
    // Agent 再起動等で欠けているケースに備えて payload 側の値で補完する（既存値は上書きしない）。
    if (payload.agentScopeId && !sessionInfo.agentScopeId) {
      sessionInfo.agentScopeId = payload.agentScopeId;
    }
    // Mark exec point in history (this becomes the reset point)
    sessionInfo.history = isEphemeral
      ? markExecPointInMemory(sessionInfo.history)
      : await markExecPoint(projectPath, sessionInfo.history, sessionInfo.agentScopeId);
    console.log(`📋 Exec point marked, history now has ${sessionInfo.history.length} entries`);
  } else {
    // Session not in memory (e.g., after server restart), initialize from file
    console.log(`📋 Session not found in memory, initializing from file...`);
    const history = isEphemeral ? [] : await loadConversation(projectPath, payload.agentScopeId);
    const claudeSessionId = uuidv4();
    // #307: Server から渡された aiTool（DB の Session.aiTool）を優先する。
    // ここでハードコードの config 既定値にフォールバックすると、`a` で選択した AI ツール
    // （例: Devin CLI）が Agent 再起動後の exec で無視され claude に戻ってしまう。
    const requestedAiTool: AiTool = payload.aiTool || currentConfig?.aiTools?.default || 'claude';
    const aiTool: AiTool = currentConfig
      ? await resolveEffectiveAiTool(requestedAiTool, currentConfig)
      : requestedAiTool;

    // Create session info and add to map
    sessionInfo = { projectPath, aiTool, claudeSessionId, history, agentScopeId: payload.agentScopeId };
    sessionInfoMap.set(sessionId, sessionInfo);
    console.log(`📋 Session ${sessionId} initialized with ${history.length} history entries (aiTool=${aiTool})`);

    // Mark exec point in history
    sessionInfo.history = isEphemeral
      ? markExecPointInMemory(sessionInfo.history)
      : await markExecPoint(projectPath, sessionInfo.history, sessionInfo.agentScopeId);
    console.log(`📋 Exec point marked, history now has ${sessionInfo.history.length} entries`);
  }

  // exec 時に terminalMode を sessionInfo に反映（Project 単位設定の最新値）
  if (sessionInfo && payload.terminalMode !== undefined) {
    sessionInfo.terminalMode = payload.terminalMode;
    if (payload.terminalMode) {
      console.log(`🖥️ Terminal mode enabled on exec for session ${sessionId}`);
    }
  }

  // カスタムプロンプトがあればそれを使用、なければデフォルトのプラン実行プロンプト
  const execPrompt = customPrompt || 'プランに従って実装を開始してください。';
  console.log(`🚀 Auto-starting with prompt: ${execPrompt}`);
  await handleAiPrompt({
    sessionId,
    prompt: execPrompt,
    userId,
    files: undefined,
    execPrompt,  // BuildLog AI 要約のコンテキスト用に exec プロンプトを伝搬
    terminalMode: payload.terminalMode,  // 端末モード継承
    sandboxEnabled: payload.sandboxEnabled,  // サイクルSB-1b: Sandbox 対象フラグ継承
    model: payload.model,  // Claude SDK モデル継承
    isWCommand: payload.isWCommand,  // #312: Codex w コマンドのサンドボックス切替判定に使用
    language: payload.language,  // #316: チャット表示言語を継承
    permissionPolicy: payload.permissionPolicy,  // #332: 権限ポリシーを継承（exec は常に 'interactive'）
    // core#336: MCP submission 単位のスコープと明示 resume 指定を exec 実行へ伝搬
    agentScopeId: sessionInfo?.agentScopeId ?? payload.agentScopeId,
    resumeSessionId: payload.resumeSessionId,
    turnId: payload.turnId,
  });
}

async function handleWorkStateSave(payload: WorkStateSavePayload) {
  const { sessionId, projectPath, workState } = payload;
  console.log(`💾 Saving work state for session ${sessionId}`);

  try {
    await saveWorkState(projectPath, workState);
    console.log(`✅ Work state saved: ${workState.summary}`);
  } catch (err) {
    console.error(`❌ Failed to save work state:`, (err as Error).message);
  }
}

async function handleAiPrompt(payload: { sessionId: string; prompt: string; userId: string; files?: FileAttachment[]; missedMessages?: MissedMessage[]; execPrompt?: string; projectPath?: string; aiTool?: AiTool; terminalMode?: boolean; sandboxEnabled?: boolean; forceNewSession?: boolean; model?: string; isWCommand?: boolean; language?: Language; permissionPolicy?: string; agentScopeId?: string; resumeSessionId?: string; turnId?: string; statePolicy?: string; crossAskBashAllow?: string[]; handoverTurn?: boolean }) {
  const { sessionId, prompt, userId, files, missedMessages, execPrompt: callerExecPrompt } = payload;
  // #348/案C′: 一時セッションが projectPath 上の状態をどこまで読み書きしてよいかは、
  // sessionInfo 確定後に statePolicy（resolveSessionStatePolicy）として解決する（下記参照）。
  const crossQueryStart = sessionTimings.get(sessionId);
  console.log(`📝 Received prompt for session ${sessionId}: ${prompt.slice(0, 50)}...`);
  if (crossQueryStart) {
    console.log(`⏱️ [CROSS-QUERY] Prompt received ${Date.now() - crossQueryStart}ms after session start`);
  }
  if (files && files.length > 0) {
    console.log(`📎 Received ${files.length} file(s): ${files.map(f => f.filename).join(', ')}`);
  }
  if (missedMessages && missedMessages.length > 0) {
    console.log(`📨 Received ${missedMessages.length} missed message(s) from Discord`);
  }

  // sessionInfoMap の登録を待機（session:start との race condition 対策）
  let sessionInfo = sessionInfoMap.get(sessionId);
  if (!sessionInfo) {
    console.log(`⏳ Waiting for session info registration: ${sessionId}`);
    for (let i = 0; i < 30; i++) {
      await new Promise(resolve => setTimeout(resolve, 500));
      sessionInfo = sessionInfoMap.get(sessionId);
      if (sessionInfo) break;
    }
  }

  // Agent 再起動で sessionInfoMap が消失した場合、payload の projectPath/aiTool で自動初期化
  if (!sessionInfo && payload.projectPath && payload.aiTool && currentConfig) {
    console.log(`🔄 Auto-initializing session ${sessionId} (agent may have restarted)`);
    // 案C′ サイクルC1: sessionInfoMap 消失時は payload 側の statePolicy/agentScopeId から再解決する
    // （正常経路の statePolicy は下の guard 後に sessionInfo から改めて解決する）
    const autoInitStatePolicy = resolveSessionStatePolicy(sessionId, { statePolicy: payload.statePolicy, agentScopeId: payload.agentScopeId, crossAskBashAllow: payload.crossAskBashAllow });
    const autoInitLoadedHistory = autoInitStatePolicy.scopedConversation ? await loadConversation(payload.projectPath, payload.agentScopeId) : [];
    // 案C′ 二段防御（④）: forcePlanTurn のときは load 時点で exec マーカーを取り除く
    const history = autoInitStatePolicy.forcePlanTurn ? autoInitLoadedHistory.filter(h => h.role !== 'exec') : autoInitLoadedHistory;
    const claudeResumeSessionId = autoInitStatePolicy.scopedConversation ? await loadClaudeSessionId(payload.projectPath, payload.agentScopeId) : undefined;
    if (claudeResumeSessionId) {
      console.log(`📋 Found existing Claude session: ${claudeResumeSessionId.substring(0, 8)}...`);
    }
    sessionInfo = {
      projectPath: payload.projectPath,
      aiTool: payload.aiTool,
      claudeSessionId: uuidv4(),
      claudeResumeSessionId: claudeResumeSessionId || undefined,
      history,
      // core#336: MCP submission 単位のスコープ識別子（未指定 = 対話経路 = 従来どおり）
      agentScopeId: payload.agentScopeId,
      statePolicy: payload.statePolicy,
      crossAskBashAllow: payload.crossAskBashAllow,
    };
    sessionInfoMap.set(sessionId, sessionInfo);

    // AI セッション（activeSessions）も初期化
    await startAiSession(sessionId, payload.projectPath, payload.aiTool, currentConfig, (output, isComplete) => {
      sendMessage({
        type: 'agent:ai:output',
        payload: {
          machineId: currentConfig!.machineId,
          sessionId,
          output,
          isComplete,
        },
      });
    });
    console.log(`✅ Session auto-initialized: ${sessionId}`);
  }

  // payload で terminalMode が指定されていれば sessionInfo に反映
  // （Project 単位の設定がメッセージごとにサーバーから配信される）
  if (sessionInfo && payload.terminalMode !== undefined) {
    sessionInfo.terminalMode = payload.terminalMode;
    if (payload.terminalMode) {
      console.log(`🖥️ Terminal mode enabled for session ${sessionId}`);
    }
  }

  // サイクルSB-1b: サーバーが伝えた Sandbox 対象フラグを sessionId 単位のレジストリに反映
  // （SendPromptOptions/retryOptions には乗せない。sandbox-session-flag.ts 参照）。
  setServerSandboxEnabled(sessionId, payload.sandboxEnabled);

  if (!sessionInfo || !currentConfig) {
    console.error(`Session info not found for ${sessionId} after waiting`);
    // エラーメッセージをサーバーに送信（ユーザーに表示されるようにする）
    if (currentConfig) {
      sendMessage({
        type: 'agent:ai:output',
        payload: {
          machineId: currentConfig.machineId,
          sessionId,
          output: '⚠️ セッションの初期化がタイムアウトしました。もう一度お試しください。',
          isComplete: true,
        },
      });
    }
    return;
  }

  // 案C′ サイクルC1: handleSessionStart が解決した statePolicy を引き継ぐ
  // （payload 側が省略された場合は sessionInfo に保存済みの値へフォールバックする）。
  const statePolicy = resolveSessionStatePolicy(sessionId, {
    statePolicy: payload.statePolicy ?? sessionInfo.statePolicy,
    agentScopeId: sessionInfo.agentScopeId,
    crossAskBashAllow: payload.crossAskBashAllow ?? sessionInfo.crossAskBashAllow,
  });

  // サイクルG（G-7 の一般化）: isolated（クロスユーザー ask）は、読み取り専用を権限で
  // 強制できない実効 AI（devin / gemini、または claude+terminalMode）への質問を AI を一切
  // 起動せずに拒否する。サーバー側（cross-ask-runner.ts/document-api.ts）の事前拒否が主防御、
  // これは resolveEffectiveAiTool 等で実効 AI が変わった場合の最後の砦のため、
  // statePolicy 解決の直後・他の一時セッション副作用（saveReceivedFiles 以降）より前に置く。
  if (statePolicy.refuseUnsafeAiTool && !isAiToolReadOnlyEnforceable(sessionInfo.aiTool, !!sessionInfo.terminalMode)) {
    console.log(`🚫 [isolated] Refusing cross-user ask: aiTool=${sessionInfo.aiTool} terminalMode=${!!sessionInfo.terminalMode} is not read-only enforceable`);
    sendMessage({
      type: 'agent:ai:output',
      payload: {
        machineId: currentConfig.machineId,
        sessionId,
        output: tChat(payload.language ?? DEFAULT_CHAT_LANGUAGE, 'ask.crossUserUnsafeAiRefused', { aiTool: sessionInfo.aiTool }),
        isComplete: true,
      },
    });
    return;
  }

  // Save received files and get their paths
  // サイクルG（G-4 相当）: isolated では所有者プロジェクトへの添付保存を一切行わない。
  let promptWithFiles = prompt;
  if (statePolicy.receivedFiles && files && files.length > 0) {
    const savedPaths = await saveReceivedFiles(sessionInfo.projectPath, files);
    if (savedPaths.length > 0) {
      promptWithFiles = buildPromptWithFiles(prompt, savedPaths);
      console.log(`📁 Files saved to: ${savedPaths.join(', ')}`);
    }
  }

  // Add missed messages to history (messages between last mention and current mention)
  if (missedMessages && missedMessages.length > 0) {
    for (const msg of missedMessages) {
      sessionInfo.history.push({
        role: msg.role === 'assistant' ? 'assistant' : 'user',
        content: msg.content,
        timestamp: new Date(msg.timestamp).toISOString()
      });
    }
    console.log(`📋 Added ${missedMessages.length} missed messages to history`);
  }

  // Add user message to history and save
  sessionInfo.history.push({
    role: 'user',
    content: prompt,
    timestamp: new Date().toISOString()
  });
  // #348: 一時セッションは conversation.json を書かない（メモリ内 history のみで完結させる）
  // 案C′: resumable（statePolicy.scopedConversation）なら scope dir に書く
  if (statePolicy.scopedConversation) {
    await saveConversation(sessionInfo.projectPath, sessionInfo.history, sessionInfo.agentScopeId);
  }

  // 出力フォルダの準備（ターン専用フォルダ `.devrelay-output/turn_<turnId>/` を作る）
  // 以前は共通の `.devrelay-output/` を丸ごと消していたため、同じプロジェクトで並行して動く別スレッドの
  // 作りかけ成果物まで消え、完了時には別スレッドのファイルまで送ってしまっていた。ターンごとにフォルダを分け、
  // 直下を消す処理はやめる（24 時間以上前の古いものだけ片付ける）。
  // #348: 一時セッション・スレッド引継ぎ（`n`）の裏ターンは片付け（prune）をしない
  // （対話セッションの成果物を巻き込まないため）。ただし自分専用フォルダは作るので混線もしない。
  // 案C′/サイクルG: 成果物の案内も回収もしない区分（resumable/isolated）は所有者プロジェクトにフォルダを作らない。
  // 片付け（prune）は対話セッション（statePolicy.outputDirClear）かつ引継ぎの裏ターン以外のときだけ。
  const outputTurn = statePolicy.outputDirInstruction || statePolicy.outputFileCollect
    ? await beginOutputTurn(
    sessionInfo.projectPath,
    payload.turnId || `${Date.now().toString(36)}_${payload.sessionId}`,
    { prune: statePolicy.outputDirClear && !payload.handoverTurn },
      )
    : null;
  // 案C′: resumable では成果物フォルダの案内文を付けない（所有者プロジェクトへの書き込みを勧めない）
  const outputDirInstruction = outputTurn && statePolicy.outputDirInstruction ? buildOutputDirInstruction(outputTurn) : '';

  // Check if the last entry (before current user message) is an exec marker
  // This means exec was just sent, so this prompt should run in exec mode
  // After one exec-mode prompt, subsequent prompts return to plan mode
  const historyBeforeThisMessage = sessionInfo.history.slice(0, -1);
  const lastEntry = historyBeforeThisMessage[historyBeforeThisMessage.length - 1];
  const isExecTriggered = lastEntry?.role === 'exec';
  // Plan モード: permissionMode 'plan' + allowedTools、Exec モード: canUseTool コールバックで承認
  // 案C′ 二段防御（④）: forcePlanTurn のときは履歴の exec マーカーを無視して plan ターンに固定する
  // （strictReadonly が必ず効くことの構造的保証。resumable 以外では従来どおり isExecTriggered で判定）
  const isPlanTurn = statePolicy.forcePlanTurn ? true : !isExecTriggered;
  console.log(`📋 Mode: ${isExecTriggered ? 'EXEC (canUseTool approval)' : 'PLAN (permissionMode plan)'}`);

  // Check for pending work state (auto-continue feature)
  let workStatePrompt = '';
  if (sessionInfo.pendingWorkState) {
    console.log(`📂 Including work state in prompt: ${sessionInfo.pendingWorkState.summary}`);
    workStatePrompt = '\n\n' + formatWorkStateForPrompt(sessionInfo.pendingWorkState);

    // Archive the work state file and clear from session
    await archiveWorkState(sessionInfo.projectPath);
    sessionInfo.pendingWorkState = undefined;
  }

  // Load storage context if exists
  // サイクルG（G-3）: isolated では所有者の storage-context.md をプロンプトに注入しない
  // （クロスユーザーの情報漏れ）。同一ユーザーの ask（legacy）は既存どおり注入する。
  let storageContextPrompt = '';
  const storageContext = statePolicy.storageContext ? await loadStorageContext(sessionInfo.projectPath) : null;
  if (storageContext) {
    console.log(`📂 Including storage context in prompt (${storageContext.length} chars)`);
    storageContextPrompt = '\n\n--- Storage Context ---\n' + storageContext + '\n--- End Storage Context ---';
  }

  // サイクルS2a: クロス ask スコープは `settingSources: []` のため SDK 自身はプロジェクトの
  // CLAUDE.md を読まない（`cross-ask-sdk-overrides` 参照）。代わりに Agent 側で安全化（パスゲート
  // 通過・`@` 取り込み行の除去・サイズ上限 ${CROSS_ASK_CLAUDE_MD_MAX_CHARS} 文字）して注入する。
  let claudeMdPrompt = '';
  if (statePolicy.crossAskScope) {
    const crossAskRootReal = resolveProjectRootReal(sessionInfo.projectPath);
    claudeMdPrompt = buildCrossAskClaudeMdPrompt(crossAskRootReal);
    if (claudeMdPrompt) {
      console.log(`📄 [cross-ask-scope] Including project CLAUDE.md in prompt (${claudeMdPrompt.length} chars)`);
    }
  }

  // Devin 専用端末等でサーバー指定の AI が未インストールなら、実行直前に使えるツールへ差し替える
  // （新規セッションの defaultAi 継承や古い active セッションの再利用で claude が渡されるケースを救済）
  if (currentConfig) {
    const resolvedAiTool = await resolveEffectiveAiTool(sessionInfo.aiTool, currentConfig);
    if (resolvedAiTool !== sessionInfo.aiTool) {
      console.log(`⚠️ AI ${sessionInfo.aiTool} not installed on this machine → using ${resolvedAiTool} instead`);
      sessionInfo.aiTool = resolvedAiTool;
      // 2026-10-02 修正: handleSessionStart と同じ理由でサーバーへ報告する（既存の
      // agent:session:aiTool メッセージを利用。Session.aiTool / Project.defaultAi を実態に揃える）
      // サイクルG: isolated では報告しない（所有者の Project.defaultAi を書き換えないため）。
      if (statePolicy.reportAiToolSubstitution) {
        sendMessage({
          type: 'agent:session:aiTool',
          payload: { machineId: currentConfig.machineId, sessionId, aiTool: resolvedAiTool },
        });
      }
    }
  }

  // サイクルG: 直前の実行直前差し替えで実効 AI が変わった場合の二段目の拒否チェック
  // （冒頭の判定は handleSessionStart 時点の aiTool を見ているため、ここで初めて devin 等へ
  // 化けるケースを取り落とさないための最後の砦）。AI プロセスはまだ起動していない。
  if (statePolicy.refuseUnsafeAiTool && !isAiToolReadOnlyEnforceable(sessionInfo.aiTool, !!sessionInfo.terminalMode)) {
    console.log(`🚫 [isolated] Refusing cross-user ask after late aiTool substitution: aiTool=${sessionInfo.aiTool}`);
    sendMessage({
      type: 'agent:ai:output',
      payload: {
        machineId: currentConfig!.machineId,
        sessionId,
        output: tChat(payload.language ?? DEFAULT_CHAT_LANGUAGE, 'ask.crossUserUnsafeAiRefused', { aiTool: sessionInfo.aiTool }),
        isComplete: true,
      },
    });
    return;
  }

  // #368 Phase2a-C: Devin はプランモードを使わない（常に dangerous で起動し、
  // プランの規律は前置きプロンプト、安全性は git 自動復元ガードで担保する）
  const isDevin = sessionInfo.aiTool === 'devin';
  const usePlanMode = isPlanTurn && !isDevin;

  // Add plan/exec mode instruction to prompt
  const modeInstruction = isPlanTurn ? PLAN_MODE_INSTRUCTION : EXEC_MODE_INSTRUCTION;
  const devinPlanPreamble = isDevin && isPlanTurn ? buildDevinPlanPreamble() : '';
  const effectiveModeInstruction = devinPlanPreamble
    ? `${devinPlanPreamble}\n\n${modeInstruction}`
    : modeInstruction;
  const isClaudeTerminalMode = sessionInfo.aiTool === 'claude' && !!sessionInfo.terminalMode;

  // === exec→plan 切替時の前回作業内容注入（Terminal Mode 用） ===
  // Terminal mode では history 注入をスキップするため、exec→plan 切替時に
  // 前回 exec の JSONL テキストを要約してプロンプトに含める。
  // forceNewSession（MCP 経由）の場合はスキップ（前回文脈の汚染防止）
  let prevExecSummary = '';
  if (isClaudeTerminalMode && isPlanTurn && !payload.forceNewSession) {
    try {
      const meta = await loadSessionMeta(sessionInfo.projectPath, sessionInfo.agentScopeId);
      if (meta && meta.mode === 'exec') {
        console.log(`📝 [exec→plan] previous exec session: ${meta.sessionId.slice(0, 8)}...`);
        const prevText = extractLastAssistantText(sessionInfo.projectPath, meta.sessionId);
        if (prevText) {
          // 要約は Haiku に任せるのが理想だが、ここでは同期的に処理するため
          // テキストを切り詰めてプロンプトに注入（Haiku は非同期 WS 経路が必要で複雑化するため）
          const truncated = prevText.length > 500 ? prevText.slice(0, 500) + '\n...(以下省略)' : prevText;
          prevExecSummary = `\n【前回の実行内容】\n${truncated}\n`;
          console.log(`📝 [exec→plan] injecting previous exec summary (${truncated.length} chars)`);
        }
      }
    } catch (err) {
      console.warn(`⚠️ [exec→plan] failed to load previous exec:`, (err as Error).message);
    }
  }

  // 会話履歴のサイズを記録（ログ出力用）
  let historyContextSize = 0;

  // #291-A: fullPrompt 構築を関数化。retry-without-resume 時に履歴（＝プラン）を再注入するため
  // includeHistory を切り替えられるようにする。
  // - includeHistory=false: プラン無し（Claude SDK の --resume 依存の通常経路。挙動不変）
  // - includeHistory=true : exec マーカー直前のプランを含む会話履歴を注入
  // 履歴注入の判定条件（元コードと同一）:
  //   1. Claude SDK: resumeSessionId がない（SDK の --resume でセッション引き継ぎするため通常は不要）
  //   2. Claude SDK: missed messages がある（SDK 内部履歴にない新規メッセージ）
  //   3. 非 Claude（Devin/Gemini 等）: 常に含める（--resume が効かずプロンプトが唯一のコンテキスト）
  //   Claude terminal mode は除外: Claude CLI 自身が JSONL でセッション管理するため注入不要
  //   （注入すると過去文脈に引きずられ新規質問を無視する症状。2026-05-27 実機 mviewer で確認）
  // スレッド引継ぎ（`n`）: このスレッドに使用中の引継ぎがあれば【前スレッドからの引継ぎ】ブロックを作る。
  // 付ける条件は「履歴を注入する条件（includeHistory）」または pending（引継ぎ直後・差し替え直後の 1 回）。
  // conversation.json には混ぜないので exec マーカーで消えない。引継ぎ書を書かせる裏ターン自身には付けない。
  let handoverBlock = '';
  let handoverPending = false;
  if (!isEphemeralSession(payload.sessionId) && !statePolicy.crossAskScope && !payload.handoverTurn && !isClaudeTerminalMode) {
    const activeHandover = await loadActiveHandover(sessionInfo.projectPath, sessionInfo.agentScopeId);
    if (activeHandover) {
      handoverBlock = formatHandoverForPrompt(activeHandover, payload.language);
      handoverPending = activeHandover.pending || activeHandover.replaced;
    }
  }
  let handoverInjected = false;

  const composeFullPrompt = (includeHistory: boolean): string => {
    const handoverPart = handoverBlock && (includeHistory || handoverPending) ? handoverBlock : '';
    if (handoverPart) handoverInjected = true;
    const basePrompt = effectiveModeInstruction + prevExecSummary + handoverPart + '\n\n' + promptWithFiles + workStatePrompt + storageContextPrompt + claudeMdPrompt + outputDirInstruction;
    if (!(sessionInfo.history.length > 1 && includeHistory)) {
      historyContextSize = 0;
      return basePrompt;
    }
    const historyForContext = sessionInfo.history.slice(0, -1); // exclude current message
    let execIndex = -1;
    for (let i = historyForContext.length - 1; i >= 0; i--) {
      if (historyForContext[i].role === 'exec') {
        execIndex = i;
        break;
      }
    }
    const messagesAfterExec = execIndex >= 0 ? historyForContext.slice(execIndex + 1) : historyForContext;
    const isFirstMessageAfterExec = isExecTriggered && messagesAfterExec.filter(h => h.role === 'user' || h.role === 'assistant').length === 0;

    // If this is the first message after exec, include the plan context
    const historyContext = getConversationContext(
      historyForContext,
      undefined,
      { includePlanBeforeExec: isFirstMessageAfterExec }
    );
    historyContextSize = historyContext.length;
    return `${effectiveModeInstruction}${handoverPart}\n\nPrevious conversation:\n${historyContext}\n\nUser: ${promptWithFiles}${workStatePrompt}${claudeMdPrompt}${outputDirInstruction}`;
  };

  const hasMissedMessages = missedMessages && missedMessages.length > 0;
  const isClaudeSdk = sessionInfo.aiTool === 'claude' && !sessionInfo.terminalMode;
  const needsHistoryInPrompt = !isClaudeTerminalMode && (
    !isClaudeSdk || !sessionInfo.claudeResumeSessionId || hasMissedMessages
  );
  // 通常実行は従来どおり（needsHistoryInPrompt に従う）。挙動は不変。
  let fullPrompt = composeFullPrompt(!!needsHistoryInPrompt);

  // 引継ぎ（pending）を注入したら印を落とす（以後は履歴を注入する条件のときだけ付く）
  if (handoverInjected && handoverPending) {
    await markHandoverInjected(sessionInfo.projectPath, sessionInfo.agentScopeId).catch((err) =>
      console.warn(`⚠️ Could not update handover pointer:`, (err as Error).message));
  }
  if (handoverInjected) {
    console.log(`📋 Including thread handover in prompt (${handoverBlock.length} chars${handoverPending ? ', pending' : ''})`);
  }

  // #291-B: コンテキスト使用率が閾値超過なら1回だけ警告（x で履歴クリア誘導）。
  // 使用率が閾値未満に戻ったら（x 後など）フラグをリセットして再警告を許可する。
  //
  // 2026-12-02 根治: 従来はここで sendMessage() を直接呼び、完了メッセージ（isComplete:true）の
  // **後**に独立した isComplete:false の出力として送っていた。サーバー側は完了時点で進捗トラッカーを
  // 破棄済みのため、この遅れた出力が `ensureTrackerForLateOutput()`（再起動耐性サイクル）によって
  // ゴーストの進捗トラッカーとして再武装され、「処理中... N分経過」がハードタイムアウト
  // （既定150分）まで延々と表示され続ける事故があった（実機で確認）。
  // ここでは sendMessage を呼ばず文字列（空文字=警告なし）を返すだけにし、呼び出し側が
  // **完了メッセージ本文に連結**する（新しいメッセージを一切作らない）。
  const buildContextWarningSuffix = (usage?: ContextUsage): string => {
    if (!usage) return '';
    if (isContextWarning(usage, CONTEXT_WARN_THRESHOLD)) {
      if (sessionInfo.contextWarned) return ''; // 既に警告済みならスパム防止
      sessionInfo.contextWarned = true;
      const isHard = usage.percentage >= CONTEXT_HARD_THRESHOLD;
      const warnBody = isHard
        ? `⚠️ コンテキスト ${usage.percentage}%（上限間近）。次の指示で上限超過・応答劣化の恐れがあります。今すぐ \`x\` で履歴をクリアしてください（作業状況は CLAUDE.md に記録済みか確認）。`
        : `⚠️ コンテキスト ${usage.percentage}%。作業状況を CLAUDE.md に記録し、\`x\` で履歴クリアを推奨します。`;
      console.warn(`⚠️ Context warning appended to completion (${usage.percentage}%, hard=${isHard})`);
      return `\n\n${warnBody}`;
    } else if (usage.percentage < CONTEXT_WARN_THRESHOLD && sessionInfo.contextWarned) {
      sessionInfo.contextWarned = false;
    }
    return '';
  };

  // #372: Claude Code の自動メモリ索引（`~/.claude/projects/<slug>/memory/MEMORY.md`）は
  // 毎セッション全文がコンテキストに載る。2026-09-07 に 330KB（約 118,000 トークン）まで肥大し、
  // セッション開始時点で auto-compact しきい値の目前まで埋まって exec が機能しなくなった。
  // プロンプト側のルール（EXEC_MODE_INSTRUCTION の【記憶の引き継ぎ】）は風化しうるので、
  // Agent 側でもサイズを見て 1 セッション 1 回だけ警告する。自動削除・自動編集は行わない。
  const maybeWarnMemoryIndex = async (): Promise<void> => {
    if (sessionInfo.aiTool !== 'claude') return;
    if (sessionInfo.memoryIndexWarned) return;
    const configDir = process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude');
    const memoryPath = claudeMemoryIndexPath(configDir, sessionInfo.projectPath);
    let bytes = 0;
    try {
      bytes = (await stat(memoryPath)).size;
    } catch {
      return; // 未作成なら何もしない
    }
    if (!shouldWarnMemoryIndex(bytes, !!sessionInfo.memoryIndexWarned)) return;
    sessionInfo.memoryIndexWarned = true;
    const kb = Math.round(bytes / 1024);
    const limitKb = Math.round(MEMORY_INDEX_WARN_BYTES / 1024);
    const warnBody =
      `⚠️ Claude の自動メモリが肥大しています（${kb}KB / 目安 ${limitKb}KB）: \`${memoryPath}\`\n` +
      `このファイルは毎セッション全文がコンテキストに載ります。Recent Changes の本文を ` +
      `同ディレクトリの \`archive_worklog_YYYY-MM.md\` へ退避し、MEMORY.md は 1 行 1 件の索引に戻してください。` +
      `放置すると auto-compact ループでセッションが応答しなくなります。`;
    sendMessage({
      type: 'agent:ai:output',
      payload: {
        machineId: currentConfig!.machineId,
        sessionId,
        output: warnBody,
        isComplete: false,
      },
    });
    console.warn(`⚠️ Claude memory index warning sent (${bytes} bytes): ${memoryPath}`);
  };
  await maybeWarnMemoryIndex();

  // プロンプトサイズの詳細ログ（原因特定用）
  console.log(`📊 Prompt size breakdown:`);
  console.log(`   - Mode instruction: ${modeInstruction.length} chars`);
  console.log(`   - User prompt: ${promptWithFiles.length} chars`);
  console.log(`   - Work state: ${workStatePrompt.length} chars`);
  console.log(`   - Storage context: ${storageContextPrompt.length} chars`);
  console.log(`   - Project CLAUDE.md (cross-ask): ${claudeMdPrompt.length} chars`);
  console.log(`   - Output instruction: ${outputDirInstruction.length} chars`);
  if (historyContextSize > 0) {
    console.log(`   - History context: ${historyContextSize} chars`);
  }
  console.log(`   📦 TOTAL: ${fullPrompt.length} chars (~${Math.round(fullPrompt.length / 4)} tokens)`);

  console.log(`📜 History length: ${sessionInfo.history.length}`);

  // 会話履歴件数を Discord/Telegram に表示
  const historyMessage = `📝 History: ${sessionInfo.history.length} messages`;

  // 履歴件数を先頭メッセージとして送信（contextInfo として検出される）
  sendMessage({
    type: 'agent:ai:output',
    payload: {
      machineId: currentConfig!.machineId,
      sessionId,
      output: historyMessage,
      isComplete: false,
    },
  });
  if (sessionInfo.claudeResumeSessionId) {
    console.log(`🔄 Using --resume with session: ${sessionInfo.claudeResumeSessionId.substring(0, 8)}...`);
  }

  // #332: forceNewSession（resume 抑止）と権限ポリシーを分離する。
  // permissionPolicy 未指定（旧サーバー/未配線経路）の場合は 'interactive'（従来どおり serverSkipPermissions に従う）
  const permissionPolicy = payload.permissionPolicy ?? 'interactive';
  // strictReadonly は plan モードでのみ意味を持つ（exec には一切影響しない）
  const strictReadonly = permissionPolicy === 'strictReadonly' && usePlanMode;

  // サイクルS2b（新発見④）: statePolicy.crossAskScope が true なのに strictReadonly が立たない
  // 経路（permissionPolicy 未配線・旧サーバー・Devin 等で usePlanMode=false）では、
  // ai-runner.ts の新ゲート（`options.crossAskScope` 条件で発火）も decidePlanPermission も
  // 作用しない。`refuseUnsafeAiTool` と同じ「AI を起動せず拒否する」形でここで検出する
  // （strictReadonly/usePlanMode という別系統の値に statePolicy.crossAskScope の実効性を
  // 依存させないための最終防衛線）。
  if (statePolicy.crossAskScope && !strictReadonly) {
    console.log(`🚫 [cross-ask-scope] Refusing: strictReadonly did not activate (permissionPolicy=${permissionPolicy}, usePlanMode=${usePlanMode})`);
    sendMessage({
      type: 'agent:ai:output',
      payload: {
        machineId: currentConfig!.machineId,
        sessionId,
        output: 'この質問には応答できません（安全設定を有効化できませんでした）。プロジェクトの所有者に確認してください。',
        isComplete: true,
      },
    });
    return;
  }

  // core#336: resume 優先順位（PTY 経路・SDK 経路と統一）。判定ロジックは resume-priority.ts に集約。
  const resumeDecision = decideResume({
    explicitResumeSessionId: payload.resumeSessionId,
    forceNewSession: payload.forceNewSession,
    storedSessionId: sessionInfo.claudeResumeSessionId,
  });
  const effectiveResumeSessionId = resumeDecision.resumeSessionId;

  // Prepare send options
  const sendOptions: SendPromptOptions = {
    resumeSessionId: effectiveResumeSessionId,
    // 2026-10-27 サイクル2（D2、plan→exec resume）: gemini 分岐は resumeSource === 'explicit'
    // （サーバーが approve_implementation 等で明示指定した ID）のときのみ --resume に使う。
    // claude/codex/devin は resumeSessionId のみ参照し resumeSource を見ないため無影響。
    resumeSource: resumeDecision.source,
    usePlanMode,
    allowedTools: usePlanMode ? (serverAllowedTools ?? DEFAULT_ALLOWED_TOOLS_LINUX) : undefined,
    // #332: skipPermissions は permissionPolicy から導出する（forceNewSession はもう使わない）。
    // 'skip' なら常に true、strictReadonly なら false（allowlist で厳格に判定するため）、
    // それ以外（'interactive' 等）は従来どおり serverSkipPermissions に従う
    skipPermissions: permissionPolicy === 'skip' ? true : (strictReadonly ? false : serverSkipPermissions),
    strictReadonly,
    disableAsk: serverDisableAsk,
    terminalMode: sessionInfo.terminalMode,
    forceNewSession: payload.forceNewSession,
    model: payload.model,
    // #312: Codex の w コマンド実行時のみ danger-full-access サンドボックスに切り替える
    isWCommand: payload.isWCommand,
    // #316: チャット表示言語（'en' の場合のみ AI への英語応答指示が付与される）
    language: payload.language,
    // #348: 一時セッションは claude-session-id / context-usage を projectPath 上に書かない
    // 案C′: resumable（statePolicy.scopedConversation）なら scope dir には書いてよい
    persistProjectState: statePolicy.scopedConversation,
    // サイクルG（G-5b）: Codex/Devin のセッション ID 等の読み出しを許可するか
    // （書き込み・削除は persistProjectState が別途ガードする。既存の仕組みと対にする）
    projectStateRead: statePolicy.projectStateRead,
    // core#336: MCP submission 単位のスコープ識別子 / plan-exec 対応付け correlation ID
    agentScopeId: sessionInfo.agentScopeId,
    turnId: payload.turnId,
    // サイクルS2a: クロス ask スコープの読める範囲・使えるツール制限ゲートを有効化するか。
    // `statePolicy.crossAskScope` をそのまま渡す（`strictReadonly`/`usePlanMode` には依存しない）。
    crossAskScope: statePolicy.crossAskScope,
    // 共用調査モードサイクル（2026-12-05）: crossAskScope が true のときだけ ai-runner.ts 側で参照される。
    crossAskBashAllow: statePolicy.crossAskBashAllow,
    // サイクル SB-1a-2: Sandbox 実行の拒否条件（引継ぎ書生成ターンは対象外）に使う。
    handoverTurn: payload.handoverTurn,
  };

  // ツール承認リクエストのコールバック（plan/exec 両モードで設定。plan モードでは AskUserQuestion のみ使用）
  sendOptions.onToolApprovalRequest = (request) => {
    const emoji = request.isQuestion ? '❓' : '🔐';
    console.log(`${emoji} Sending ${request.isQuestion ? 'question' : 'tool approval'} request: ${request.toolName} (${request.requestId.substring(0, 8)}...)`);
    sendMessage({
      type: 'agent:tool:approval:request',
      payload: {
        ...request,
        machineId: currentMachineId || currentConfig!.machineId,
        sessionId,
      },
    });
    // JSONL ファイルログ
    appendApprovalLog({ timestamp: new Date().toISOString(), sessionId, toolName: request.toolName, toolInput: request.toolInput, status: 'pending' });
  };

  // 自動承認通知（exec モードの approveAllMode、#332 の plan strictReadonly、または
  // strictReadonly=false の plan allow で WebUI の Approvals タブに履歴表示する用。
  // プランモード書き込みゲート穴の根治サイクルで無条件配線に変更: 09:41 の Write 無承認成功が
  // 「Approvals タブにも一切残らず不可視だった」問題（旧 !usePlanMode || strictReadonly ガードにより
  // 非strict plan の allow だけが観測対象から漏れていた）を解消する。
  sendOptions.onAutoApproved = (info) => {
    sendMessage({
      type: 'agent:tool:approval:auto',
      payload: {
        ...info,
        machineId: currentMachineId || currentConfig!.machineId,
        sessionId,
      },
    });
    // JSONL ファイルログ
    appendApprovalLog({ timestamp: new Date().toISOString(), sessionId, toolName: info.toolName, toolInput: info.toolInput, status: 'auto' });
  };

  // #332: strictReadonly で allowlist 外のツールが deny された際の監査通知
  if (strictReadonly) {
    sendOptions.onPolicyDenied = (info) => {
      sendMessage({
        type: 'agent:tool:approval:auto',
        payload: {
          toolName: info.toolName,
          toolInput: info.toolInput,
          status: 'deny',
          reason: info.reason,
          machineId: currentMachineId || currentConfig!.machineId,
          sessionId,
        },
      });
      // JSONL ファイルログ
      appendApprovalLog({ timestamp: new Date().toISOString(), sessionId, toolName: info.toolName, toolInput: info.toolInput, status: 'deny' });
    };
  }

  // AI 画面解析リクエストコールバック（Terminal Mode 用）
  // Server 経由で Claude Haiku を呼び出し、画面状態を解釈させる
  sendOptions.onScreenAnalyzeRequest = (screenText: string, context: string, sid: string) => {
    return new Promise((resolve) => {
      const requestId = `screen_${sid}_${Date.now()}`;
      // タイムアウト（15秒）: AI が応答しなければ null を返して現行動作を維持
      const timeout = setTimeout(() => {
        unregisterScreenAnalysisResolver(requestId);
        console.warn(`⏱️ [screen-analyze] timeout for ${requestId.slice(0, 16)}`);
        resolve(null);
      }, 15_000);

      registerScreenAnalysisResolver(requestId, (analysis) => {
        clearTimeout(timeout);
        resolve(analysis);
      });

      sendMessage({
        type: 'agent:screen:analyze',
        payload: {
          requestId,
          machineId: currentMachineId || currentConfig!.machineId,
          sessionId: sid,
          screenText,
          context,
        },
      });
    });
  };

  // 応答要約リクエストコールバック（Terminal Mode 用）
  sendOptions.onResponseSummarizeRequest = (assistantText: string, sid: string) => {
    return new Promise((resolve) => {
      const requestId = `summary_${sid}_${Date.now()}`;
      const timeout = setTimeout(() => {
        unregisterResponseSummaryResolver(requestId);
        resolve('');
      }, 30_000);  // 要約は少し長めに30秒

      registerResponseSummaryResolver(requestId, (summary) => {
        clearTimeout(timeout);
        resolve(summary);
      });

      sendMessage({
        type: 'agent:response:summarize',
        payload: {
          requestId,
          machineId: currentMachineId || currentConfig!.machineId,
          assistantText,
        },
      });
    });
  };

  // #368 Phase2a-C: Devin のプランターンのみ、ターン前の作業ツリー状態を記録する。
  // dangerous で走らせる代わりに、書き込みが起きたらターン後に自動で巻き戻す。
  const lang = payload.language ?? DEFAULT_CHAT_LANGUAGE;
  const sendGuardNotice = (output: string) => sendMessage({
    type: 'agent:ai:output',
    payload: {
      machineId: currentConfig!.machineId,
      sessionId,
      output,
      isComplete: false,
    },
  });
  // #375: プランターンの回答本文をプロジェクト内 .devrelay/plans/ に保存する（全 AI ツール共通）。
  // DevRelay では ExitPlanMode を禁止しているため、プラン本文はプランターンの回答テキストそのもの。
  // Claude 以外（Devin/Codex/Gemini/Aider）はプランファイルが一切残らず、Claude も
  // ~/.claude/plans/ の機体グローバル走査で別プロジェクトのプランを掴む穴があった（#246）ため、
  // 全ツール共通でここに保存する。保存失敗は savePlanFile 内部で握り潰される
  // （プラン保存の失敗で AI 応答自体を壊さないため throw しない設計）。
  const persistPlanFile = async (text: string) => {
    // 案C′: resumable でも planFile は常に false（`.devrelay/plans/` は scope 分離されておらず
    // 他スレッドと共有されているため、一時セッションには一切書かせない）
    if (!isPlanTurn || !statePolicy.planFile) return;
    const body = stripProgressMarkers(text).trim();
    const saved = await savePlanFile(sessionInfo.projectPath, body);
    if (saved) console.log(`📋 Plan file saved: ${saved}`);
  };
  let devinGuardBaseline: PorcelainEntry[] | null = null;
  if (isDevin && isPlanTurn) {
    if (await isGitRepo(sessionInfo.projectPath)) {
      devinGuardBaseline = await captureBaseline(sessionInfo.projectPath);
    } else {
      // 非 git ではガードが効かない。毎ターンのチャット警告はノイズになるためユーザー判断で廃止し、
      // Agent ログにのみ残す（ガードが効かない事実は rules/project.md に明記）。
      console.log(`ℹ️ Devin plan guard skipped (not a git repo): ${sessionInfo.projectPath}`);
    }
  }

  // AI実行をtry/catchで囲む（Claude Code未インストール等のエラーでプロセスがクラッシュしないようにする）
  try {
    let responseText = '';
    // isComplete=true の二重送信防止ガード（error+close 競合、resumeFailed 等の対策）
    let completionSent = false;
    const aiResult = await sendPromptToAi(
      sessionId,
      fullPrompt,
      sessionInfo.projectPath,
      sessionInfo.aiTool,
      sessionInfo.claudeSessionId,
      currentConfig,
      async (output, isComplete, usageData, extractedSessionId, stopReason, contextUsage) => {
        // #276: ⏳ 始まりは進捗専用チャンク。サーバーへは流す（進捗ボックス表示 + タイムアウトリセット）が、
        // 最終保存メッセージ responseText には含めない（最終回答の汚染防止）。
        if (!output.startsWith('⏳')) {
          responseText += output;
        }

        if (isComplete) {
          // 二重完了送信を防止（DB に重複 Message が作成されるのを防ぐ）
          if (completionSent) {
            console.log(`⚠️ Duplicate completion ignored for session ${sessionId}`);
            return;
          }
          completionSent = true;

          // レートリミット情報を contextInfo として先送り（📊行としてサーバーにキャプチャされる）
          // utilization が null の場合は非表示（SDK が値を返さない環境では誤表示を防ぐ）
          if (usageData?.rateLimits) {
            const parts: string[] = [];
            if (usageData.rateLimits.fiveHour?.utilization != null) {
              parts.push(`5h: ${Math.round(usageData.rateLimits.fiveHour.utilization * 100)}%`);
            }
            if (usageData.rateLimits.sevenDay?.utilization != null) {
              parts.push(`7d: ${Math.round(usageData.rateLimits.sevenDay.utilization * 100)}%`);
            }
            if (parts.length > 0) {
              const rateLimitText = `📊 Rate Limit: ${parts.join(' | ')}\n`;
              sendMessage({
                type: 'agent:ai:output',
                payload: {
                  machineId: currentConfig!.machineId,
                  sessionId,
                  output: rateLimitText,
                  isComplete: false,
                },
              });
            }
          }

          // クロスプロジェクトクエリの完了タイミングを記録
          const crossQueryStartTime = sessionTimings.get(sessionId);
          if (crossQueryStartTime) {
            const elapsed = Date.now() - crossQueryStartTime;
            console.log(`⏱️ [CROSS-QUERY] Completed in ${elapsed}ms (${(elapsed / 1000).toFixed(1)}s)`);
            sessionTimings.delete(sessionId);
          }

          // Collect files from the output directory
          // サイクルG（G-4）: isolated では所有者の .devrelay-output/ を一切添付しない
          // （クロスユーザーの成果物漏洩。同一ユーザー ask は既存どおり添付する）。
          let files: FileAttachment[] = [];
          // 2026-11-22: 上限超過・サブフォルダ深すぎ等でスキップされたファイルを、
          // AI応答本文の末尾に注意文として追記する（以前は console.log のみで無言の失敗だった）
          let skippedOutputNotice = '';
          if (outputTurn && statePolicy.outputFileCollect) {
            const collected = await collectTurnOutputFiles(outputTurn);
            files = collected.attachments;
            skippedOutputNotice = buildSkippedOutputNotice(collected.skipped);
          }
          if (files.length > 0) {
            console.log(`📎 Sending ${files.length} file(s) from output directory`);
          }

          sendMessage({
            type: 'agent:ai:output',
            payload: {
              machineId: currentConfig!.machineId,
              sessionId,
              // #291-B: コンテキスト警告は完了後の別メッセージとして追送せず、同じ完了メッセージの
              // 末尾に連結する（根治の詳細は buildContextWarningSuffix() の JSDoc 参照）。
              output: responseText + skippedOutputNotice + buildContextWarningSuffix(contextUsage),
              isComplete,
              files: files.length > 0 ? files : undefined,
              usageData,  // AI 使用量データ（DB 保存用）
              isExec: isExecTriggered || undefined,  // exec モードフラグ（BuildLog 作成用）
              execPrompt: isExecTriggered ? callerExecPrompt : undefined,  // exec プロンプト（AI 要約用）
              // core#336: plan 完了報告に AI セッション ID / ツール / turnId をエコーバック
              // （サーバー側が Session.planTurnId と突き合わせて planAiSessionId を保存する）
              // 注意: この時点では sendPromptToAi() 自体はまだ resolve していない
              // （このコールバックは sendPromptToAi 内部から isComplete=true で呼ばれる）ため、
              // 後で代入される aiResult 変数（const）は参照できない（TDZ）。
              // コールバック引数の extractedSessionId（ai-runner.ts 側で同一の result オブジェクトから
              // 渡される値）を使う。
              aiSessionId: extractedSessionId,
              aiTool: sessionInfo.aiTool,
              turnId: payload.turnId,
              // #377: AI 実行の終了理由（'success' | 'max_turns' | 'error' | 'aborted'）。
              // Claude SDK 経路のみ実値。他ツールは undefined のままサーバー側で 'success' 正規化。
              stopReason,
            },
          });

          // Save response to history and persist to file
          // #348: 一時セッションは conversation.json を書かない（メモリ内 history のみで完結させる）
          if (responseText.trim()) {
            await persistPlanFile(responseText);
            sessionInfo.history.push({
              role: 'assistant',
              // #372: 進捗マーカー（🔧 ...を使用中...）は表示用の装飾で、次ターンの文脈としては
              // 価値ゼロなのに conversation.json の 26.6% を占めていた。保存時に落とす。
              // 全文が進捗マーカーだった場合だけ従来どおり原文を残す（空文字を保存しない）。
              content: stripProgressMarkers(responseText).trim() || responseText.trim(),
              timestamp: new Date().toISOString()
            });
            // 案C′: resumable（statePolicy.scopedConversation）なら scope dir に書く
            if (statePolicy.scopedConversation) {
              await saveConversation(sessionInfo.projectPath, sessionInfo.history, sessionInfo.agentScopeId);
              console.log(`💾 Conversation saved (${sessionInfo.history.length} messages)`);
            }
          }

          // exec 完了時はプロジェクトを再スキャンして一覧を同期（#255）
          // 生の `flutter create` 等で作られた新規プロジェクトを即座に DevRelay へ反映する
          // 案C′: resumable では projectRescan は常に false（所有者の CLAUDE.md / projects.yaml を
          // 一時セッションが書き換えないよう、isExecTriggered に加えて policy でも二重に防ぐ）
          if (isExecTriggered && statePolicy.projectRescan) {
            await rescanProjectsAndSync(currentConfig!);
          }
        } else {
          // Stream intermediate output without files
          console.log(`📤 Streaming output (${output.length} chars): ${output.substring(0, 50)}...`);
          sendMessage({
            type: 'agent:ai:output',
            payload: {
              machineId: currentConfig!.machineId,
              sessionId,
              output,
              isComplete,
            },
          });
        }
      },
      sendOptions
    );

    // If --resume failed, clear session ID and retry without it
    if (aiResult.resumeFailed) {
      console.log(`🔄 Retrying without --resume due to session failure...`);
      sessionInfo.claudeResumeSessionId = undefined;
      // #348: 一時セッションは projectPath 上の claude-session-id ファイルを消さない
      // （そもそも読んでいないため = undefined のはずだが、念のため書き込み経路も揃えておく）
      // 案C′: resumable（statePolicy.scopedConversation）なら scope dir のファイルは消してよい
      if (statePolicy.scopedConversation) {
        await clearClaudeSessionId(sessionInfo.projectPath, sessionInfo.agentScopeId);
      }

      // Retry without resume session ID（completionSent をリセットして retry の完了を受け付ける）
      responseText = '';
      completionSent = false;
      const retryOptions: SendPromptOptions = {
        resumeSessionId: undefined,  // Don't use --resume
        usePlanMode,
        allowedTools: sendOptions.allowedTools,
        skipPermissions: sendOptions.skipPermissions,
        // #332: strictReadonly は retry でも引き継ぐ（引き継がないと resume 失敗時に全許可へ後退してしまう）
        strictReadonly: sendOptions.strictReadonly,
        onToolApprovalRequest: sendOptions.onToolApprovalRequest,
        onAutoApproved: sendOptions.onAutoApproved,
        onPolicyDenied: sendOptions.onPolicyDenied,
        // 2026-10-13: model / isWCommand / disableAsk も retry で引き継ぐ（Windows/macOS 版はパリティ済みで
        // Linux 版のみ継承漏れ）。漏れていると Devin の resume 空振り（devinResumeEmpty）→ retry で
        // --model が付かず、組織 AI デフォルト（例: claude-opus-5.5）を無視して Devin 既定モデル
        // （swe-2 等）で走り「モデルが指定されていないため…」通知が出ていた。exec 直後のプランターンで実発生。
        // ※ Windows 機も scripts/install-agent.ps1 経由でこの agents/linux を実行するため同じく影響を受ける。
        model: sendOptions.model,
        isWCommand: sendOptions.isWCommand,
        disableAsk: sendOptions.disableAsk,
        // #316: チャット表示言語は retry でも引き継ぐ
        language: sendOptions.language,
        // #348: persistProjectState も retry で引き継ぐ
        persistProjectState: sendOptions.persistProjectState,
        // サイクルC2（A-2）: projectStateRead が retry で引き継がれていなかった既存バグの修正。
        // 未指定だと ai-runner.ts 側で `!== false` 判定により true 扱いになり、isolated
        // （projectStateRead:false）のターンが resume 失敗 retry に入った際に Codex/Devin の
        // セッション状態読み出しガードが外れてしまう（agentScopeId が無指定だと
        // resolveScopeDir() が所有者の projectPath 直下を指すため実害になる）。
        projectStateRead: sendOptions.projectStateRead,
        // core#336: スコープ識別子 / turnId も retry で引き継ぐ（resumeSessionId は意図的に undefined のまま）
        agentScopeId: sendOptions.agentScopeId,
        turnId: sendOptions.turnId,
        // サイクル SB-1a-2: handoverTurn も retry で引き継ぐ（新規フィールドを最初から落とさない。
        // 既存の crossAskScope/terminalMode の取りこぼしには手を入れない）。
        handoverTurn: sendOptions.handoverTurn,
        // 2026-10-27 サイクル2（D2）: resumeSource は意図的に渡さない（undefined = 新規セッション扱い）。
        // resumeSessionId: undefined と対で、gemini 分岐が壊れた ID を --resume に使わないようにする。
      };

      // #291-A: retry は --resume を捨てるため、履歴（＝プラン）を含めて再構築する。
      // 通常経路で needsHistoryInPrompt=false（resume 依存）だとプランが resume 内にしか無く、
      // resume 破棄で失われる（=「プランの内容が見当たりません」で停止）。ここで
      // composeFullPrompt(true) により exec マーカー直前のプランを再注入し、新セッションでも保持する。
      const retryPrompt = composeFullPrompt(true);
      console.log(`📏 Retry prompt size: ${retryPrompt.length} chars (history context: ${historyContextSize} chars)`);

      const retryResult = await sendPromptToAi(
        sessionId,
        retryPrompt,
        sessionInfo.projectPath,
        sessionInfo.aiTool,
        sessionInfo.claudeSessionId,
        currentConfig,
        async (output, isComplete, usageData, extractedSessionId, stopReason, contextUsage) => {
          // #276: ⏳ 始まりは進捗専用チャンク（最終保存メッセージには含めない）。
          if (!output.startsWith('⏳')) {
            responseText += output;
          }

          if (isComplete) {
            if (completionSent) {
              console.log(`⚠️ Duplicate completion ignored for retry session ${sessionId}`);
              return;
            }
            completionSent = true;

            // サイクルG（G-4）: isolated では所有者の .devrelay-output/ を一切添付しない。
            let files: FileAttachment[] = [];
            // 2026-11-22: 上限超過等でスキップされたファイルを本文末尾に注意文として追記
            let skippedOutputNotice = '';
            if (outputTurn && statePolicy.outputFileCollect) {
              const collected = await collectTurnOutputFiles(outputTurn);
              files = collected.attachments;
              skippedOutputNotice = buildSkippedOutputNotice(collected.skipped);
            }
            if (files.length > 0) {
              console.log(`📎 Sending ${files.length} file(s) from output directory`);
            }

            sendMessage({
              type: 'agent:ai:output',
              payload: {
                machineId: currentConfig!.machineId,
                sessionId,
                // #291-B: コンテキスト警告は完了後の別メッセージとして追送せず、同じ完了メッセージの
                // 末尾に連結する（通常経路と同じ理由）。
                output: responseText + skippedOutputNotice + buildContextWarningSuffix(contextUsage),
                isComplete,
                files: files.length > 0 ? files : undefined,
                usageData,  // AI 使用量データ（DB 保存用）
                isExec: isExecTriggered || undefined,  // exec モードフラグ（BuildLog 作成用）
                execPrompt: isExecTriggered ? callerExecPrompt : undefined,  // exec プロンプト（AI 要約用）
                // core#336: retry 完了報告にも同様にエコーバック（理由は通常経路の注釈と同じ）
                aiSessionId: extractedSessionId,
                aiTool: sessionInfo.aiTool,
                turnId: payload.turnId,
                // #377: AI 実行の終了理由（'success' | 'max_turns' | 'error' | 'aborted'）。
                // Claude SDK 経路のみ実値。他ツールは undefined のままサーバー側で 'success' 正規化。
                stopReason,
              },
            });

            // #348: 一時セッションは conversation.json を書かない（メモリ内 history のみで完結させる）
            if (responseText.trim()) {
              await persistPlanFile(responseText);
              sessionInfo.history.push({
                role: 'assistant',
                // #372: 進捗マーカーを落として保存（上の通常経路と同じ理由）
                content: stripProgressMarkers(responseText).trim() || responseText.trim(),
                timestamp: new Date().toISOString()
              });
              // 案C′: resumable（statePolicy.scopedConversation）なら scope dir に書く
              if (statePolicy.scopedConversation) {
                await saveConversation(sessionInfo.projectPath, sessionInfo.history, sessionInfo.agentScopeId);
                console.log(`💾 Conversation saved (${sessionInfo.history.length} messages)`);
              }
            }

            // exec 完了時はプロジェクトを再スキャンして一覧を同期（#255）
            // 案C′: resumable では projectRescan は常に false（二段防御、理由は通常経路と同じ）
            if (isExecTriggered && statePolicy.projectRescan) {
              await rescanProjectsAndSync(currentConfig!);
            }
          } else {
            console.log(`📤 Streaming output (${output.length} chars): ${output.substring(0, 50)}...`);
            sendMessage({
              type: 'agent:ai:output',
              payload: {
                machineId: currentConfig!.machineId,
                sessionId,
                output,
                isComplete,
              },
            });
          }
        },
        retryOptions
      );

      // #355: loop-guard がループを検知しセッションを破棄した場合、ファイル側は既に
      // clearClaudeSessionId() 済みだが、メモリ上の sessionInfo.claudeResumeSessionId は
      // 従来 truthiness ガード（if extractedSessionId）のため一切クリアされず、次ターンで
      // 肥大化したセッションが resume され即座にループが再発する穴があった。
      // extractedSessionId を見る前に sessionDiscarded を必ずチェックする。
      if (retryResult.sessionDiscarded) {
        sessionInfo.claudeResumeSessionId = undefined;
        console.log(`🛑 [loop-guard] Claude session discarded (after retry), resume session id cleared`);
      } else if (retryResult.extractedSessionId) {
        sessionInfo.claudeResumeSessionId = retryResult.extractedSessionId;
        console.log(`📋 Updated Claude session ID (after retry): ${retryResult.extractedSessionId.substring(0, 8)}...`);
      }
      return;
    }

    // #355: sessionDiscarded を extractedSessionId より前にチェックする（上記と同じ理由）。
    if (aiResult.sessionDiscarded) {
      sessionInfo.claudeResumeSessionId = undefined;
      console.log(`🛑 [loop-guard] Claude session discarded, resume session id cleared`);
    } else if (aiResult.extractedSessionId) {
      sessionInfo.claudeResumeSessionId = aiResult.extractedSessionId;
      console.log(`📋 Updated Claude session ID: ${aiResult.extractedSessionId.substring(0, 8)}...`);
    }
  } catch (error) {
    // AI実行エラー（Claude Code未インストール、パス解決失敗等）をキャッチしてDiscord/Telegramに通知
    const errorMessage = error instanceof Error ? error.message : String(error);
    console.error(`❌ AI実行エラー: ${errorMessage}`);
    sendMessage({
      type: 'agent:ai:output',
      payload: {
        machineId: currentConfig!.machineId,
        sessionId,
        output: `❌ エラー: ${errorMessage}`,
        isComplete: true,
      },
    });
  } finally {
    if (devinGuardBaseline) {
      const r = await restoreToBaseline(sessionInfo.projectPath, devinGuardBaseline);
      if (r.restored.length || r.quarantined.length) {
        sendGuardNotice(tChat(lang, 'devin.planGuardRestored', {
          restored: r.restored.length, quarantined: r.quarantined.length, dir: '.devrelay/reverted/',
        }));
      }
      if (r.failed.length) {
        sendGuardNotice(tChat(lang, 'devin.planGuardFailed', {
          failed: r.failed.length, detail: r.failed.slice(0, 3).join(', '),
        }));
      }
    }
  }
}

/**
 * 再起動耐性サイクル（2026-11-25）: WS 非 OPEN 時に黙って捨てていたメッセージを outbox に積む。
 * `server:connect:ack`（machineId 確定）受信後にフラッシュする（`flushOutbox()`）。
 *
 * 重複送信は構造的に起きない: ここで積むのは「OPEN でなかった」場合だけであり、OPEN なら
 * 即座に送信して outbox には積まない。同じメッセージが2回積まれる経路も無い。
 */
const outbox: OutboxEntry[] = [];
/** outbox の上限（既定200件・50MB）。溢れたら outbox-rules.ts の優先順位で間引く。 */
const OUTBOX_MAX_ENTRIES = 200;
const OUTBOX_MAX_BYTES = 50 * 1024 * 1024;

function sendMessage(message: AgentMessage) {
  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(message));
    return;
  }

  const isComplete = message.type === 'agent:ai:output'
    ? (message as { payload: { isComplete?: boolean } }).payload.isComplete
    : undefined;
  const decision = decideOutboxAction({ type: message.type, isComplete });
  if (decision === 'drop') return;

  const json = JSON.stringify(message);
  outbox.push({ json, sizeBytes: Buffer.byteLength(json, 'utf8'), mustKeep: decision === 'queue-must' });
  const { kept, droppedMust, droppedBestEffort } = trimOutbox(outbox, { maxEntries: OUTBOX_MAX_ENTRIES, maxBytes: OUTBOX_MAX_BYTES });
  outbox.length = 0;
  outbox.push(...kept);
  if (droppedBestEffort > 0) {
    console.warn(`⚠️ Outbox full: dropped ${droppedBestEffort} best-effort message(s)`);
  }
  if (droppedMust > 0) {
    console.error(`❌ Outbox full even after dropping best-effort messages: dropped ${droppedMust} must-keep message(s) (completion report / tool approval may be lost)`);
  }
  console.log(`📥 Queued message (ws not open): type=${message.type}, outbox size=${outbox.length}`);
}

/**
 * `server:connect:ack` 受信後（machineId 確定 = サーバー側の参加者復元も完了済み）に呼ぶ。
 * outbox に積まれた全メッセージを順番に送信する（届かなかったものは再度 outbox に積み直される。
 * `sendMessage()` を再利用するため、送信失敗時の扱いは通常のメッセージと完全に同じ）。
 */
function flushOutbox(): void {
  if (outbox.length === 0) return;
  const pending = outbox.splice(0, outbox.length);
  console.log(`📤 Flushing ${pending.length} queued message(s) after reconnect`);
  for (const entry of pending) {
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(entry.json);
    } else {
      // 送信できなければそのまま戻す（mustKeep は維持される）
      outbox.push(entry);
    }
  }
}

// 2026-10-27 `chatgpt-user` 障害の根治（#325 静かなフォールバック禁止）: 下記 getAvailableAiTools()
// の fail-open（1つも実在しないため config のまま返す）が発動したことを、プロセス寿命中 1 回だけ
// 警告ログに出す（devinProbeFailedWarned 等と同じ流儀）。
let aiToolsFailOpenWarned = false;

/**
 * この端末で使える AI ツール一覧（サーバーへの申告と `resolveEffectiveAiTool()` の両方で使う）。
 * config.yaml にエントリがあるだけでなく、実体が見つかるものに絞る（`ai-tool-presence.ts` 冒頭の背景参照。
 * インストーラが残した実体の無い `claude:` エントリのせいで Devin 専用端末でも claude が選ばれ `a 1` が必要に
 * なっていた）。1 つも実在しない場合は従来どおり config の全エントリを返す（fail-open）。
 */
function getAvailableAiTools(config: AgentConfig): AiTool[] {
  const tools: AiTool[] = [];
  if (config.aiTools.claude) tools.push('claude');
  if (config.aiTools.gemini) tools.push('gemini');
  if (config.aiTools.codex) tools.push('codex');
  if (config.aiTools.aider) tools.push('aider');
  if (config.aiTools.devin) tools.push('devin');
  if (config.aiTools.opencode) tools.push('opencode');
  const isPresent = (t: AiTool) => isAiToolPresent(t, config.aiTools[t]?.command);
  // 2026-10-27: fail-open 検知。isAiToolPresent は 10 分キャッシュされるため、ここでの
  // 再チェック（tools.some）はコスト上問題ない。
  if (tools.length > 0 && !aiToolsFailOpenWarned && !tools.some(isPresent)) {
    aiToolsFailOpenWarned = true;
    console.warn(`⚠️ [ai-tools] None of the configured AI tools (${tools.join(', ')}) could be verified present on this machine. Reporting all of them as available anyway (fail-open) — a 'command' entry in config.yaml is likely stale/wrong. Check config.yaml.`);
  }
  return filterPresentAiTools(tools, isPresent);
}

/**
 * サーバー指定の AI ツールが実際にはこの端末に入っていない場合に、
 * 利用可能なツールへ差し替える（Devin 専用端末で claude が要求されて
 * 「Claude Code 未ログイン」で止まる問題の救済）。
 * - 指定ツールがインストール済み → そのまま尊重（claude ログイン切れ等はここでは触らない）
 * - 未インストール → 最後に手動選択したツール → config 既定 → 先頭の利用可能ツール の順で採用
 */
async function resolveEffectiveAiTool(requested: AiTool, config: AgentConfig): Promise<AiTool> {
  const available = getAvailableAiTools(config);
  if (available.length === 0) return requested;        // 何も入っていない → 従来どおり（エラー表示）
  if (available.includes(requested)) return requested; // 指定ツールは実在 → 尊重
  const last = await loadLastAiTool();
  if (last && available.includes(last)) return last;
  if (config.aiTools.default && available.includes(config.aiTools.default)) return config.aiTools.default;
  return available[0];
}

function startPing() {
  pingTimer = setInterval(() => {
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.ping();
    }
  }, DEFAULTS.websocketPingInterval);
}

function stopPing() {
  if (pingTimer) {
    clearInterval(pingTimer);
    pingTimer = null;
  }
}

// Application-level ping for server-side lastSeenAt tracking
// 初回は server:connect:ack 受信後に machineId が設定されてから送信される
// （接続直後は machineId が null のため即時送信しても常にスキップされる）
function startAppPing() {
  appPingTimer = setInterval(() => {
    sendAppPing();
  }, APP_PING_INTERVAL);
}

function sendAppPing() {
  if (ws && ws.readyState === WebSocket.OPEN && currentMachineId) {
    console.log(`💓 Sending app ping (machineId: ${currentMachineId})`);
    sendMessage({
      type: 'agent:ping',
      payload: {
        machineId: currentMachineId,
        timestamp: new Date().toISOString(),
      },
    });
  } else {
    // Debug: log why ping was skipped
    const wsState = ws ? ws.readyState : 'null';
    console.log(`⏳ App ping skipped (ws: ${wsState}, machineId: ${currentMachineId || 'null'})`);
  }
}

function stopAppPing() {
  if (appPingTimer) {
    clearInterval(appPingTimer);
    appPingTimer = null;
  }
}

/**
 * Claude ログイン状態を確認し、状態が変化したときだけサーバーへ通知する。
 * 'unknown'（判定不能）は誤検知防止のため送信しない。
 */
async function checkAndReportClaudeAuth() {
  if (!ws || ws.readyState !== WebSocket.OPEN || !currentMachineId) return;
  const result = await checkClaudeAuth();
  if (result.state === 'unknown') return; // 判定不能 → 何もしない（現状維持）
  const ok = result.state === 'ok';
  if (lastReportedClaudeAuthOk === ok) return; // 状態が変化していない → 送信しない
  lastReportedClaudeAuthOk = ok;
  console.log(`🔑 Claude auth status changed: ${ok ? 'ok' : 'expired'}`);
  sendMessage({
    type: 'agent:claude:auth:status',
    payload: {
      machineId: currentMachineId,
      ok,
      account: result.account,
      // #338 続き（BUG A 最小修正）: poll の ok:true はサーバー側で previousOk===false を解除しない弱い証拠として扱われる
      source: 'poll',
    },
  });
}

function startClaudeAuthCheck() {
  // 初回チェックは server:connect:ack で machineId が確定した時点で実行される（上記参照）。
  // ここでは以降の定期チェックのみ設定する。
  claudeAuthCheckTimer = setInterval(() => {
    checkAndReportClaudeAuth().catch((err) => console.error('[claude-auth] check failed:', err));
  }, CLAUDE_AUTH_CHECK_INTERVAL);
}

/**
 * 実行時に実際の 401 OAuth 期限切れ応答を検知したときに、15分ポーリングを待たず即座にサーバーへ報告する。
 *
 * `checkAndReportClaudeAuth()` が使う `claude auth status --json` はローカルの資格情報ファイルの
 * 有無しか見ておらず、トークン自体がサーバー側で期限切れになっているケース（本件で実際に発生）を
 * 検出できない。そのため実際の API 呼び出しで 401 を受け取った瞬間（ai-runner.ts の
 * `sendPromptToAiSdk` から呼ばれる）が、このケースを検知できる唯一確実な経路になる。
 * `checkAndReportClaudeAuth` と同じ「状態が変化したときだけ送信する」ガードを共有する
 * （`lastReportedClaudeAuthOk` を単一情報源として使う）。
 */
export function reportClaudeAuthExpiredFromRuntime() {
  if (!ws || ws.readyState !== WebSocket.OPEN || !currentMachineId) return;
  if (lastReportedClaudeAuthOk === false) return; // 既に報告済み → 重複送信しない
  lastReportedClaudeAuthOk = false;
  console.log(`🔑 Claude auth status changed: expired (detected via runtime API error)`);
  sendMessage({
    type: 'agent:claude:auth:status',
    payload: {
      machineId: currentMachineId,
      ok: false,
      source: 'runtime',
    },
  });
}

/**
 * `reportClaudeAuthExpiredFromRuntime()` の対称形（#326 Phase2、BUG A 最小修正）。
 * 実際の AI ターンが成功した瞬間に呼び出し、`source:'runtime'` として報告する。
 * runtime の ok:true はサーバー側の優先度判定で常に採用される（実際の成功という直接証拠のため）。
 * これが無いと `poll`（弱い証拠）が `previousOk===false` を解除できなくなった結果、
 * SSH で手動再ログインしたマシンの赤バッジが永久に残ってしまう。
 */
export function reportClaudeAuthOkFromRuntime() {
  if (!ws || ws.readyState !== WebSocket.OPEN || !currentMachineId) return;
  if (lastReportedClaudeAuthOk === true) return; // 既に報告済み → 重複送信しない
  lastReportedClaudeAuthOk = true;
  console.log(`🔑 Claude auth status changed: ok (detected via successful runtime turn)`);
  sendMessage({
    type: 'agent:claude:auth:status',
    payload: {
      machineId: currentMachineId,
      ok: true,
      source: 'runtime',
    },
  });
}

function stopClaudeAuthCheck() {
  if (claudeAuthCheckTimer) {
    clearInterval(claudeAuthCheckTimer);
    claudeAuthCheckTimer = null;
  }
  // 再接続時に前回状態を引きずらないようリセット（切断中に手動でログインし直した可能性があるため）
  lastReportedClaudeAuthOk = null;
}

function scheduleReconnect(config: AgentConfig, projects: Project[]) {
  if (reconnectTimer) return;

  // プロトコルバージョン不足で拒否された場合は再接続しない（意図した停止）
  if (protocolUpdateRequired) {
    console.log('⛔ Agent の更新が必要です。再接続をスキップします。`u` コマンドで更新するか、再インストールしてください。');
    return;
  }

  // 再起動耐性サイクル: `server:restarting` 予告を受けていた切断は、通常のバックオフを
  // 使わず短い固定待ちで即再接続する（reconnectAttempts は進めない。予告無しの切断と
  // 区別するため、消費したらすぐにリセットする）。
  if (expectRestart) {
    expectRestart = false;
    const delay = 1000;
    console.log(`🔄 Reconnecting in ${(delay / 1000).toFixed(1)}s (server restart notice)...`);
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      connectToServer(config, projects).catch((err) => {
        console.error('Reconnection failed:', err.message);
      });
    }, delay);
    return;
  }

  const { baseDelay, maxDelay, jitterRange } = DEFAULTS.reconnect;

  // 2026-11-14: 旧実装はここで「前回接続からの経過時間」でバックオフカウンタをリセットしていたが、
  // lastConnectedAt は最後に成功した接続時刻のままなので、長時間安定した接続が切れた後は
  // 毎回この判定が真になり reconnectAttempts が毎回0に戻り、バックオフが一切効かなかった
  // （常に attempt 1・2秒固定で再接続嵐）。安定判定は connectToServer() の open ハンドラ側
  // （60秒 OPEN を維持できたらリセット）に移したので、ここでは何もしない。

  // 2026-11-14: maxAttempts による打ち切りを撤廃した（無期限リトライ）。旧実装は上限到達で
  // ログを出して return するだけで process.exit もせず、プロセスが生きたまま永久に沈黙し、
  // systemd の Restart=always も crontab @reboot も効かない事故（3日間沈黙）があったため。
  // 遅延は maxDelay(30秒) で頭打ちになるので無限にリトライし続けても問題ない。
  const delay = computeReconnectDelay({ attempt: reconnectAttempts + 1, baseDelay, maxDelay, jitterRange });

  reconnectAttempts++;
  console.log(`🔄 Reconnecting in ${(delay / 1000).toFixed(1)}s (attempt ${reconnectAttempts})...`);

  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    connectToServer(config, projects).catch((err) => {
      console.error('Reconnection failed:', err.message);
      // scheduleReconnect will be called from the 'close' event
    });
  }, delay);
}

// Storage context functions
const STORAGE_CONTEXT_FILENAME = 'storage-context.md';

function getStorageContextPath(projectPath: string): string {
  return join(projectPath, '.devrelay', STORAGE_CONTEXT_FILENAME);
}

async function loadStorageContext(projectPath: string): Promise<string | null> {
  try {
    const content = await readFile(getStorageContextPath(projectPath), 'utf-8');
    return content;
  } catch {
    return null;
  }
}

async function saveStorageContext(projectPath: string, content: string): Promise<void> {
  const filePath = getStorageContextPath(projectPath);
  await mkdir(dirname(filePath), { recursive: true });
  await writeFile(filePath, content, 'utf-8');
}

async function clearStorageContext(projectPath: string): Promise<void> {
  try {
    await unlink(getStorageContextPath(projectPath));
  } catch {
    // Ignore if file doesn't exist
  }
}

async function handleStorageSave(payload: StorageSavePayload) {
  const { sessionId, projectPath, content } = payload;
  console.log(`💾 Saving storage context for session ${sessionId}`);

  try {
    await saveStorageContext(projectPath, content);
    console.log(`✅ Storage context saved (${content.length} chars)`);

    // Notify server that storage context was saved
    if (currentConfig) {
      sendMessage({
        type: 'agent:storage:saved',
        payload: {
          machineId: currentConfig.machineId,
          sessionId,
          projectPath,
          contentLength: content.length,
        },
      });
    }
  } catch (err) {
    console.error(`❌ Failed to save storage context:`, (err as Error).message);
  }
}

async function handleStorageClear(payload: StorageClearPayload) {
  const { sessionId, projectPath } = payload;
  console.log(`🗑️ Clearing storage context for session ${sessionId}`);

  try {
    await clearStorageContext(projectPath);
    console.log(`✅ Storage context cleared`);
  } catch (err) {
    console.error(`❌ Failed to clear storage context:`, (err as Error).message);
  }
}

export function disconnect() {
  // 意図した切断（SIGINT 等）: supervisor / scheduleReconnect を一切発動しない
  shuttingDown = true;
  stopReconnectSupervisor();
  stopPing();
  stopAppPing();
  stopClaudeAuthCheck();
  clearConnectWatchdog();
  clearStableConnectionTimer();
  if (pongCheckInterval) {
    clearInterval(pongCheckInterval);
    pongCheckInterval = null;
  }
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  if (ws) {
    ws.close();
    ws = null;
  }
}

/**
 * Send updated project list to server (for use after scanning)
 */
export function sendProjectsUpdate(projects: Project[]) {
  if (!ws || ws.readyState !== WebSocket.OPEN || !currentConfig) {
    console.log('⚠️ Cannot send projects update: not connected');
    return;
  }

  sendMessage({
    type: 'agent:projects',
    payload: {
      machineId: currentMachineId || currentConfig.machineId,
      projects,
    },
  });
  console.log(`📤 Sent projects update: ${projects.length} projects`);
}

/**
 * projectsDirs を再スキャンして最新のプロジェクト一覧を Server に同期する（#255）。
 * exec 完了時に呼び出し、生の `flutter create` 等で作られた新規プロジェクトを
 * Agent 再起動を待たずに DevRelay の一覧へ反映する。失敗は warn ログのみ（非致命的）。
 */
export async function rescanProjectsAndSync(config: AgentConfig): Promise<void> {
  try {
    for (const dir of config.projectsDirs) {
      try {
        await autoDiscoverProjects(dir, 5, config.aiTools?.default || 'claude');
      } catch (err) {
        console.warn(`⚠️ rescan: failed to scan ${dir}: ${(err as Error).message}`);
      }
    }
    const projects = await loadProjects(config);
    sendProjectsUpdate(projects);
  } catch (err) {
    console.warn(`⚠️ rescanProjectsAndSync failed: ${(err as Error).message}`);
  }
}

// Agreement のステータスを表す型
// 'latest' = 最新版あり, 'outdated' = 旧版あり（更新推奨）, 'none' = なし
export type AgreementStatusType = 'latest' | 'outdated' | 'none';

// Check if CLAUDE.md has DevRelay Agreement
// 戻り値: boolean（後方互換性のため）- 最新版または旧版があれば true
export async function checkAgreementStatus(projectPath: string): Promise<boolean> {
  const status = await getAgreementStatusType(projectPath);
  return status !== 'none';
}

// Agreement の詳細ステータスを取得
// v4+: rules/devrelay.md を優先チェック → なければ CLAUDE.md にフォールバック
export async function getAgreementStatusType(projectPath: string): Promise<AgreementStatusType> {
  try {
    // v4+: rules/devrelay.md に最新版マーカーがあるか確認
    const rulesPath = join(projectPath, 'rules', 'devrelay.md');
    try {
      const rulesContent = await readFile(rulesPath, 'utf-8');
      if (rulesContent.includes(DEVRELAY_AGREEMENT_MARKER)) {
        return 'latest';
      }
    } catch {
      // rules/devrelay.md が存在しない → CLAUDE.md にフォールバック
    }

    // v3以前: CLAUDE.md のマーカーを確認
    const claudeMdPath = join(projectPath, 'CLAUDE.md');
    const content = await readFile(claudeMdPath, 'utf-8');

    // CLAUDE.md に最新版マーカーがある場合（v4 マーカーが CLAUDE.md に直接ある場合も対応）
    if (content.includes(DEVRELAY_AGREEMENT_MARKER)) {
      return 'latest';
    }

    // 旧版のマーカーがあるか確認
    for (const oldMarker of DEVRELAY_AGREEMENT_OLD_MARKERS) {
      if (content.includes(oldMarker)) {
        return 'outdated';
      }
    }

    return 'none';
  } catch (err: any) {
    // CLAUDE.md が存在しない
    return 'none';
  }
}

// Handle agreement apply command - run Claude Code to update CLAUDE.md
// Server から agreementPrompt が送られてくればそれを優先使用（Server 側でテンプレート管理）
// 送られてこない場合（旧 Server）はローカルの AGREEMENT_APPLY_PROMPT にフォールバック
async function handleAgreementApply(payload: AgreementApplyPayload) {
  const { sessionId, projectPath, userId, agreementPrompt } = payload;
  console.log(`📝 Applying DevRelay Agreement for session ${sessionId}`);

  let sessionInfo = sessionInfoMap.get(sessionId);

  if (!sessionInfo || !currentConfig) {
    // Session not in memory, initialize from file
    console.log(`📋 Session not found in memory, initializing...`);
    const history = await loadConversation(projectPath);
    const claudeSessionId = uuidv4();
    const aiTool: AiTool = currentConfig?.aiTools?.default || 'claude';

    sessionInfo = { projectPath, aiTool, claudeSessionId, history, pendingWorkState: undefined };
    sessionInfoMap.set(sessionId, sessionInfo);
  }

  // Server 配信プロンプトを優先、なければローカルフォールバック
  const prompt = agreementPrompt || AGREEMENT_APPLY_PROMPT;
  if (agreementPrompt) {
    console.log(`📡 Using server-provided agreement prompt`);
  } else {
    console.log(`📦 Using local agreement prompt (fallback)`);
  }

  await handleAiPrompt({
    sessionId,
    prompt,
    userId,
    files: undefined,
  });
}

// -----------------------------------------------------------------------------
// History Export Functions
// -----------------------------------------------------------------------------

async function handleHistoryDates(payload: HistoryDatesRequestPayload) {
  const { projectPath, requestId } = payload;
  console.log(`📅 Getting history dates for ${projectPath}`);

  try {
    // Load conversation history
    const history = await loadConversation(projectPath);

    // Extract unique dates from timestamps
    const dates = new Set<string>();
    for (const message of history) {
      if (message.timestamp) {
        const date = message.timestamp.split('T')[0];  // YYYY-MM-DD
        dates.add(date);
      }
    }

    // Sort dates descending (newest first)
    const sortedDates = Array.from(dates).sort((a, b) => b.localeCompare(a));

    console.log(`📅 Found ${sortedDates.length} dates with history`);

    if (currentConfig) {
      sendMessage({
        type: 'agent:history:dates',
        payload: {
          machineId: currentConfig.machineId,
          projectPath,
          requestId,
          dates: sortedDates,
        },
      });
    }
  } catch (err) {
    console.error(`❌ Failed to get history dates:`, (err as Error).message);
  }
}

async function handleHistoryExport(payload: HistoryExportRequestPayload) {
  const { projectPath, requestId, date } = payload;
  console.log(`📦 Exporting history for ${projectPath} on ${date}`);

  try {
    // Load conversation history
    const history = await loadConversation(projectPath);

    // Filter messages for the specified date
    const dayMessages = history.filter(m => m.timestamp?.startsWith(date));

    if (dayMessages.length === 0) {
      console.log(`📦 No messages found for ${date}`);
      if (currentConfig) {
        sendMessage({
          type: 'agent:history:export',
          payload: {
            machineId: currentConfig.machineId,
            projectPath,
            requestId,
            date,
            zipContent: '',
            error: 'No messages found for this date',
          },
        });
      }
      return;
    }

    // Generate Markdown content
    let markdown = `# 会話履歴 - ${date}\n\n`;

    // Get files for this date from .devrelay-files/
    const filesDir = join(projectPath, '.devrelay-files');
    const imageFiles: { originalName: string; newName: string }[] = [];

    try {
      const files = readdirSync(filesDir);
      // Filter files that match the date (YYYYMMDD_ prefix)
      const datePrefix = date.replace(/-/g, '') + '_';
      let imageIndex = 1;

      for (const file of files) {
        if (file.startsWith(datePrefix)) {
          const ext = file.split('.').pop()?.toLowerCase();
          if (['png', 'jpg', 'jpeg', 'gif', 'webp'].includes(ext || '')) {
            const newName = `image${imageIndex}.${ext}`;
            imageFiles.push({ originalName: file, newName });
            imageIndex++;
          }
        }
      }
    } catch {
      // .devrelay-files directory doesn't exist
    }

    console.log(`📦 Processing ${dayMessages.length} messages for ${date}`);
    console.log(`📦 Found ${imageFiles.length} images for ${date}`);

    // Build markdown content
    for (const message of dayMessages) {
      const time = message.timestamp ? new Date(message.timestamp).toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit' }) : '';
      const role = message.role === 'user' ? 'ユーザー' : message.role === 'assistant' ? 'アシスタント' : message.role;

      markdown += `## ${time} - ${role}\n\n`;
      markdown += message.content + '\n\n';
    }

    // Add image references at the end if any
    if (imageFiles.length > 0) {
      markdown += `## 添付ファイル\n\n`;
      for (const img of imageFiles) {
        markdown += `![${img.newName}](./images/${img.newName})\n`;
      }
    }

    console.log(`📦 Markdown generated: ${markdown.length} chars`);

    // Create ZIP file in memory
    const archive = archiver('zip', { zlib: { level: 9 } });
    const chunks: Buffer[] = [];

    const passThrough = new PassThrough();
    passThrough.on('data', (chunk: Buffer) => chunks.push(chunk));

    // Promise を先に作成してから finalize() を呼ぶ
    const endPromise = new Promise<void>((resolve, reject) => {
      passThrough.on('end', resolve);
      passThrough.on('error', reject);
      archive.on('error', reject);
    });

    archive.pipe(passThrough);

    // Add conversation.md
    archive.append(markdown, { name: 'conversation.md' });

    // Add images
    for (const img of imageFiles) {
      const filePath = join(filesDir, img.originalName);
      archive.file(filePath, { name: `images/${img.newName}` });
    }

    console.log(`📦 Starting ZIP finalization...`);
    await archive.finalize();

    // Wait for all chunks
    await endPromise;

    const zipBuffer = Buffer.concat(chunks);
    const zipContent = zipBuffer.toString('base64');

    console.log(`📦 ZIP created: ${zipBuffer.length} bytes, ${imageFiles.length} images`);

    if (currentConfig) {
      sendMessage({
        type: 'agent:history:export',
        payload: {
          machineId: currentConfig.machineId,
          projectPath,
          requestId,
          date,
          zipContent,
        },
      });
    }
  } catch (err) {
    console.error(`❌ Failed to export history:`, (err as Error).message);
    if (currentConfig) {
      sendMessage({
        type: 'agent:history:export',
        payload: {
          machineId: currentConfig.machineId,
          projectPath,
          requestId,
          date,
          zipContent: '',
          error: (err as Error).message,
        },
      });
    }
  }
}

// -----------------------------------------------------------------------------
// AI Tool Switching Functions
// -----------------------------------------------------------------------------

async function handleAiList(payload: AiListPayload, config: AgentConfig) {
  const { sessionId, requestId } = payload;
  console.log(`🤖 AI list requested for session ${sessionId}`);

  const available = getAvailableAiTools(config);
  const defaultTool = config.aiTools.default || 'claude';

  // Get current tool from session info or load from state
  const sessionInfo = sessionInfoMap.get(sessionId);
  let currentTool = sessionInfo?.aiTool || await loadLastAiTool() || defaultTool;

  console.log(`🤖 Available: ${available.join(', ')}, Current: ${currentTool}, Default: ${defaultTool}`);

  sendMessage({
    type: 'agent:ai:list',
    payload: {
      machineId: currentMachineId || config.machineId,
      sessionId,
      requestId,
      available,
      defaultTool,
      currentTool,
    },
  });
}

/**
 * Server から配信されたプロジェクト検索パスでプロジェクトを再スキャン
 * 各パスを autoDiscoverProjects でスキャンし、更新後のプロジェクト一覧を Server に送信
 */
async function handleProjectsDirsUpdate(dirs: string[] | null, config: AgentConfig) {
  if (!dirs || dirs.length === 0) {
    console.log(`📂 projectsDirs is empty/null, skipping`);
    return;
  }

  console.log(`📂 Server-managed projectsDirs received: ${JSON.stringify(dirs)}`);

  try {
    // config.yaml の projectsDirs を Server 設定で上書き・永続化
    config.projectsDirs = dirs;
    await saveConfig(config);
    console.log(`💾 config.yaml updated with server projectsDirs: ${JSON.stringify(dirs)}`);
  } catch (err) {
    console.error(`❌ Failed to save config.yaml:`, (err as Error).message);
  }

  // 各パスをスキャン（新規プロジェクトを検出）
  let totalAdded = 0;
  for (const dir of dirs) {
    try {
      const added = await autoDiscoverProjects(dir, 5, config.aiTools?.default || 'claude');
      totalAdded += added;
    } catch (err) {
      console.error(`❌ Failed to scan ${dir}:`, (err as Error).message);
    }
  }

  // 変更有無に関わらず、現在のプロジェクト一覧を Server に送信（同期目的）
  const projects = await loadProjects(config);
  sendProjectsUpdate(projects);
  console.log(`📤 Projects synced: ${projects.length} projects (${totalAdded} new)`);

  // Server に設定更新の適用完了を通知（pending リトライを停止させる）
  if (currentMachineId) {
    sendMessage({
      type: 'agent:config:ack',
      payload: { machineId: currentMachineId },
    });
    console.log(`📤 Sent config:ack to server`);
  }
}

async function handleAiSwitch(payload: AiSwitchPayload, config: AgentConfig) {
  const { sessionId, aiTool } = payload;
  console.log(`🔄 Switching AI to ${aiTool} for session ${sessionId}`);

  try {
    // Verify the tool is available
    const available = getAvailableAiTools(config);
    if (!available.includes(aiTool)) {
      console.error(`❌ AI tool ${aiTool} is not available`);
      sendMessage({
        type: 'agent:ai:switched',
        payload: {
          machineId: currentMachineId || config.machineId,
          sessionId,
          aiTool,
          success: false,
          error: `AI tool ${aiTool} is not configured`,
        },
      });
      return;
    }

    // Update session info if exists
    const sessionInfo = sessionInfoMap.get(sessionId);
    if (sessionInfo) {
      sessionInfo.aiTool = aiTool;
      console.log(`📋 Updated session ${sessionId} to use ${aiTool}`);
    }

    // Save to state file for persistence across restarts
    await saveLastAiTool(aiTool);

    sendMessage({
      type: 'agent:ai:switched',
      payload: {
        machineId: currentMachineId || config.machineId,
        sessionId,
        aiTool,
        success: true,
      },
    });

    console.log(`✅ AI switched to ${aiTool}`);
  } catch (err) {
    console.error(`❌ Failed to switch AI:`, (err as Error).message);
    sendMessage({
      type: 'agent:ai:switched',
      payload: {
        machineId: currentMachineId || config.machineId,
        sessionId,
        aiTool,
        success: false,
        error: (err as Error).message,
      },
    });
  }
}

// -----------------------------------------------------------------------------
// Agent Version Check / Update
// -----------------------------------------------------------------------------

/**
 * Agent のルートディレクトリを取得する
 * process.argv[1] = <root>/agents/linux/dist/index.js → 3階層上がルート
 */
function getAgentRootDir(): string {
  return resolve(dirname(process.argv[1]), '..', '..', '..');
}

/**
 * インストール済み Agent かどうかを判定する
 * ~/.devrelay/agent/ 配下にあればインストール済み、それ以外は開発リポジトリ
 */
function isInstalledAgent(agentDir: string): boolean {
  // Windows: %APPDATA%\devrelay\agent, Linux: ~/.devrelay/agent
  const installedDir = join(getConfigDir(), 'agent');
  return agentDir.startsWith(installedDir);
}

// =============================================================================
// 読取PATのサーバー配布サイクル: `server:repo:auth` の要求ドリブン往復（Agent → Server → Agent）
// =============================================================================

/** `agent:repo:auth:request` の応答待ちリゾルバ（requestId → resolve/timeout）。*/
const pendingRepoAuthRequests = new Map<string, { resolve: (payload: RepoAuthResponsePayload | null) => void; timeout: NodeJS.Timeout }>();

/** この機体がサーバーから PAT を受け取った実績（プロセス寿命内のみ保持。失敗文言の分岐に使う）。 */
let serverDistributedRepoAuth = false;

/** 直近のサーバー問い合わせ時刻（ms epoch）。`handleVersionCheck`→`handleAgentUpdate` の連続呼び出しで二重送信しないためのクールダウン。 */
let lastRepoAuthRefreshAt = 0;
const REPO_AUTH_REFRESH_COOLDOWN_MS = 60 * 1000;

/**
 * `server:repo:auth` 受信ハンドラ。`refreshRepoAuthFromServer()` が待っている Promise を解決する。
 */
function resolveRepoAuthRequest(payload: RepoAuthResponsePayload) {
  const pending = pendingRepoAuthRequests.get(payload.requestId);
  if (!pending) return;
  clearTimeout(pending.timeout);
  pendingRepoAuthRequests.delete(payload.requestId);
  pending.resolve(payload);
}

/**
 * `u`/バージョン確認の前に、サーバーから読取PATを取得し、必要なら `.git/config` の
 * `http.<repoUrl>.extraHeader` を更新する（読取PATのサーバー配布サイクル）。
 *
 * **後方互換の要**: origin が公開既定 URL（`DEFAULT_AGENT_REPO_URL`）の機体、または
 * `config.serverUrl` が HTTPS/WSS 相当でない機体は `shouldRequestServerRepoAuth()` が false を
 * 返し、**新しい WS メッセージを一度も送らない**（個人 devrelay.io を含む既存の全環境は無変更）。
 *
 * サーバーが無応答・タイムアウト（5秒）・PAT 未配布のいずれでも、**ローカルの `.git/config` は
 * 一切変更しない**（手入力 PAT 運用の機体を壊さないため）。値（PAT/authHeader）は一切
 * `console.*`/`update.log` に出さない。
 */
async function refreshRepoAuthFromServer(agentDir: string): Promise<'applied' | 'unchanged' | 'skipped' | 'failed'> {
  try {
    const execOpts = { cwd: agentDir, env: getExecEnv(), timeout: 10000 };
    const { stdout } = await execAsync('git remote get-url origin', execOpts);
    const originUrl = stdout.trim();
    const serverUrl = currentConfig?.serverUrl || '';

    if (!shouldRequestServerRepoAuth({ originUrl, serverUrl })) {
      return 'skipped';
    }

    const now = Date.now();
    if (now - lastRepoAuthRefreshAt < REPO_AUTH_REFRESH_COOLDOWN_MS) {
      return 'skipped';
    }
    lastRepoAuthRefreshAt = now;

    const requestId = `repoauth_${now}_${Math.random().toString(36).slice(2, 9)}`;
    const response = await new Promise<RepoAuthResponsePayload | null>((resolve) => {
      const timeout = setTimeout(() => {
        pendingRepoAuthRequests.delete(requestId);
        resolve(null);
      }, 5000);
      pendingRepoAuthRequests.set(requestId, { resolve, timeout });
      sendMessage({ type: 'agent:repo:auth:request', payload: { requestId, originUrl } });
    });

    // 旧サーバー（本メッセージ型未対応）・無応答・タイムアウト・PAT 未配布のいずれも
    // 「何もしない」に倒す（ローカルの手入力 PAT 設定を壊さない）
    if (!response || !response.repoUrl || !response.authHeader) {
      return 'skipped';
    }
    if (response.repoUrl !== originUrl) {
      console.warn('[repo-auth] server repoUrl does not match local origin, skipping');
      return 'skipped';
    }

    const gitConfigPath = join(agentDir, '.git', 'config');
    let configText: string;
    try {
      configText = await readFile(gitConfigPath, 'utf8');
    } catch {
      return 'failed';
    }

    const existing = readExtraHeaderFromGitConfig(configText, originUrl);
    if (existing === response.authHeader) {
      serverDistributedRepoAuth = true;
      return 'unchanged';
    }

    const updatedConfigText = upsertExtraHeaderInGitConfig(configText, originUrl, response.authHeader);
    await writeFileAtomic(gitConfigPath, updatedConfigText);

    // `writeFileAtomic()` は rename でファイルを作り直すため、親ディレクトリの ACL を継承して
    // 緩くなりうる。インストーラーと同じ権限（POSIX: chmod 600 / Windows: icacls）を再適用する。
    try {
      if (process.platform === 'win32') {
        await execAsync(`icacls "${gitConfigPath}" /inheritance:r /grant:r "%USERDOMAIN%\\%USERNAME%:(R,W)"`, { timeout: 10000 });
      } else {
        await chmod(gitConfigPath, 0o600);
      }
    } catch {
      // 権限再適用の失敗は非致命的（書き込み自体は成功している）
    }

    serverDistributedRepoAuth = true;
    return 'applied';
  } catch (err) {
    console.warn(`[repo-auth] refresh failed: ${(err as Error).message}`);
    return 'failed';
  }
}

/**
 * プロキシ設定を含む環境変数オブジェクトを構築する
 * Agent の config.yaml にプロキシが設定されている場合、git/pnpm にも適用
 *
 * 会社 private リポジトリ clone 対応サイクル: 非対話 git を強制する env
 * （`GIT_NONINTERACTIVE_ENV` = `GIT_TERMINAL_PROMPT=0`/`GCM_INTERACTIVE=never`、非 win32 のみ
 * `GIT_ASKPASS=/bin/true`）も常に注入する。呼び出し元は `handleVersionCheck()`・`u` の更新スクリプト
 * spawn・`commandExists()`・`getScaffoldEnv()` の 4 箇所のみで、AI CLI（claude/gemini/devin 等）の
 * spawn はここを経由しない（プロジェクトリポジトリでの git 操作には影響しない）。
 */
function getExecEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, ...GIT_NONINTERACTIVE_ENV };
  if (process.platform !== 'win32') {
    env.GIT_ASKPASS = '/bin/true';
  }
  if (currentConfig?.proxy?.url) {
    const proxyUrl = buildProxyUrl(currentConfig.proxy);
    env.HTTP_PROXY = proxyUrl;
    env.HTTPS_PROXY = proxyUrl;
    env.http_proxy = proxyUrl;
    env.https_proxy = proxyUrl;
  }
  return env;
}

/**
 * リモートのデフォルトブランチを動的検出（origin/main, origin/master 等）
 * git symbolic-ref → origin/main → origin/master の順で試行
 */
async function detectRemoteBranch(execOpts: { cwd: string; env: NodeJS.ProcessEnv; timeout: number }): Promise<string> {
  // 1. git symbolic-ref で origin/HEAD を確認
  try {
    const { stdout } = await execAsync('git symbolic-ref refs/remotes/origin/HEAD', execOpts);
    const branch = stdout.trim().replace('refs/remotes/', '');
    if (branch) return branch;
  } catch {}
  // 2. フォールバック: origin/main → origin/master の順で確認
  for (const candidate of ['origin/main', 'origin/master']) {
    try {
      await execAsync(`git rev-parse --verify ${candidate}`, execOpts);
      return candidate;
    } catch {}
  }
  throw new Error('Remote default branch not found (tried origin/HEAD, origin/main, origin/master)');
}

/**
 * Server からバージョン確認リクエストを受信
 * ローカル/リモートの git コミットを比較して結果を返す
 */
async function handleVersionCheck() {
  const agentDir = getAgentRootDir();
  const isDevRepo = !isInstalledAgent(agentDir);
  const machineId = currentMachineId || currentConfig?.machineId || '';

  console.log(`📦 Version check requested (dir: ${agentDir}, isDevRepo: ${isDevRepo})`);

  // 読取PATのサーバー配布サイクル: `git fetch`（下記）より前に、サーバーから最新 PAT を取得して
  // `.git/config` を更新しておく（失効 PAT のまま fetch に失敗する事故を防ぐ）。public 既定 URL の
  // 機体は `refreshRepoAuthFromServer()` 内の判定で何もせず即 return する。
  if (!isDevRepo) {
    const repoAuthResult = await refreshRepoAuthFromServer(agentDir);
    console.log(`[repo-auth] version-check refresh: ${repoAuthResult}`);
  }

  try {
    const execEnv = getExecEnv();
    const execOpts = { cwd: agentDir, env: execEnv, timeout: 30000 };

    // ローカルコミット情報を取得
    const { stdout: localRaw } = await execAsync('git log -1 --format="%H %ai"', execOpts);
    const localParts = localRaw.trim().split(' ');
    const localCommit = localParts[0];
    const localDate = localParts.slice(1).join(' ');

    // リモートの最新コミットを取得（fetch してから確認）
    await execAsync('git fetch origin --quiet', execOpts);
    const remoteBranch = await detectRemoteBranch(execOpts);
    const { stdout: remoteRaw } = await execAsync(`git log ${remoteBranch} -1 --format="%H %ai"`, execOpts);
    const remoteParts = remoteRaw.trim().split(' ');
    const remoteCommit = remoteParts[0];
    const remoteDate = remoteParts.slice(1).join(' ');

    const hasUpdate = localCommit !== remoteCommit;
    console.log(`📦 Local: ${localCommit.slice(0, 7)} (${localDate}), Remote: ${remoteCommit.slice(0, 7)} (${remoteDate}), hasUpdate: ${hasUpdate}`);

    // 実行中エントリファイル（process.argv[1]）の mtime を取得してビルド鮮度を判定（#256、#354で複数ファイル化）
    // git reset は成功したのに dist が再ビルドされない「stale dist デッドロック」を検出するため、
    // 実行中コードがローカルコミット日時より古ければ「再ビルド漏れ」の可能性として警告する。
    // #354: entry（index.js）だけでなく services/ 配下の主要ファイルも見る（partial build 対策）。
    // 判定ロジック自体は running-code-stale.ts の純関数に集約（DB・WS payload の形は変えない）。
    let runningCodeMtime: string | undefined;
    let runningCodeStale = false;
    try {
      const entryPath = process.argv[1];
      if (entryPath) {
        const entryStat = await stat(entryPath);
        runningCodeMtime = entryStat.mtime.toISOString();

        const targetPaths = buildRunningCodeTargets(entryPath);
        const files: RunningCodeFile[] = await Promise.all(
          targetPaths.map(async (p): Promise<RunningCodeFile> => {
            try {
              const s = await stat(p);
              return { path: p, mtimeMs: s.mtime.getTime() };
            } catch {
              // ファイル不在は無視（fail-open、判定順2）
              return { path: p, mtimeMs: null };
            }
          }),
        );
        const commitMs = Date.parse(localDate);
        const result = decideRunningCodeStale(files, commitMs);
        runningCodeStale = result.stale;

        const oldestSuffix = result.stale
          ? `, oldest: ${result.oldestPath} @ ${new Date(result.oldestMtimeMs!).toISOString()}`
          : '';
        console.log(`📦 Running code: ${runningCodeMtime} (entry: ${entryPath}, stale: ${runningCodeStale}${oldestSuffix})`);
      }
    } catch (mtimeErr) {
      // mtime 取得失敗は非致命的（バージョン確認自体は成功させる）
      console.warn(`⚠️ Running code mtime check failed: ${(mtimeErr as Error).message}`);
    }

    sendMessage({
      type: 'agent:version:info',
      payload: {
        machineId,
        localCommit,
        localDate,
        remoteCommit,
        remoteDate,
        hasUpdate,
        isDevRepo,
        runningCodeMtime,
        runningCodeStale,
        // サイクル3.1 (D2 連携): サーバー側台帳が見落とした場合の追加の安全網として busy 判定に使える
        activeAiTurns: getActiveAiTurnCount(),
      },
    });
  } catch (err) {
    console.error(`❌ Version check failed:`, (err as Error).message);
    // 会社 private リポジトリ clone 対応サイクル: PAT 失効等の認証失敗は、生の git stderr
    // （万一 PAT が混入していても漏らさないよう）ではなく固定の案内文に差し替えてチャット/ログに出す
    const stderr = (err as NodeJS.ErrnoException & { stderr?: string }).stderr || '';
    const kind = classifyGitRemoteFailure(stderr || (err as Error).message);
    const errorMessage = kind === 'auth' ? redactSecrets(buildRepoAuthFailureMessage(kind, { serverDistributed: serverDistributedRepoAuth })) : (err as Error).message;
    sendMessage({
      type: 'agent:version:info',
      payload: {
        machineId,
        localCommit: '',
        localDate: '',
        remoteCommit: '',
        remoteDate: '',
        hasUpdate: false,
        isDevRepo,
        error: errorMessage,
      },
    });
  }
}

/**
 * Server から更新実行リクエストを受信
 * detached プロセスで git pull + ビルド + 再起動を実行
 * Agent 自身が再起動対象なので、親プロセスが終了してもスクリプトは継続する
 */
async function handleAgentUpdate() {
  const agentDir = getAgentRootDir();
  const machineId = currentMachineId || currentConfig?.machineId || '';

  // 二重更新防止（60秒以内の連打をブロック、それ以降は自動解除）
  const UPDATE_GUARD_MS = 60 * 1000;
  if (Date.now() - updateStartedAt < UPDATE_GUARD_MS) {
    sendMessage({
      type: 'agent:update:status',
      payload: { machineId, status: 'error', error: '更新が既に実行中です（60秒以内の再実行は不可）。' },
    });
    return;
  }

  // 開発リポジトリからは更新不可
  if (!isInstalledAgent(agentDir)) {
    sendMessage({
      type: 'agent:update:status',
      payload: {
        machineId,
        status: 'error',
        error: '開発リポジトリから実行中のため、リモート更新は不可。pnpm deploy-agent を使用してください。',
      },
    });
    return;
  }

  // 管理コマンドからリスタートコマンドを取得
  const mgmtInfo = generateManagementInfo();
  const restartCmd = mgmtInfo.commands.find(c => c.type === 'restart');

  if (!restartCmd) {
    sendMessage({
      type: 'agent:update:status',
      payload: {
        machineId,
        status: 'error',
        error: '再起動コマンドが見つかりません。',
      },
    });
    return;
  }

  // サイクル3.1 (D2): 実行中 AI ターンがあれば更新を保留する（最後の砦。サーバー側の busy 判定の
  // 穴が再発した場合でも、Agent が自分の子プロセスを見て確実に止める）。
  const activeAiTurns = getActiveAiTurnCount();
  const action = decideAgentUpdateAction({ activeAiTurns, pendingUpdate });
  if (action === 'defer') {
    pendingUpdate = true;
    pendingUpdateSince = Date.now();
    console.log(`⏸️ Agent update deferred: ${activeAiTurns} AI turn(s) in progress`);
    sendMessage({
      type: 'agent:update:status',
      payload: { machineId, status: 'deferred', activeAiTurns },
    });
    armPendingUpdateRecheck();
    return;
  }
  if (action === 'wait') {
    // 既に保留中・再確認タイマーが動いている。'deferred' を再送しない
    // （サーバー側のログ・lastAutoUpdateAt を無駄に上書きしないため）
    return;
  }

  // action === 'start': 保留していた場合は解除してから進める
  if (pendingUpdate) {
    console.log('▶️ Agent update resuming: AI turns finished');
    clearPendingUpdateRecheck();
  }

  // 読取PATのサーバー配布サイクル: pre-flight 認証チェック（直後）より前に、サーバーから
  // 最新 PAT を取得して `.git/config` を更新しておく（ローテーション直後の `u` でも
  // 失効済みの古い PAT で pre-flight に失敗しないようにする）。
  const repoAuthResult = await refreshRepoAuthFromServer(agentDir);
  console.log(`[repo-auth] update refresh: ${repoAuthResult}`);

  // 会社 private リポジトリ clone 対応サイクル: detached スクリプトを spawn する前に、
  // 認証（PAT 失効等）だけを軽く検証する。detached プロセスは WS を持たないため、
  // スクリプト内で失敗してもチャットには届かない（update.log にしか出ない）。ここで事前に
  // 認証失敗を検出してチャットに返し、ハング・古い dist での「静かな成功」を防ぐ
  // （network/other の失敗はここでは止めず、後続の fetch/reset 失敗チェックに委ねる）。
  try {
    await execAsync('git ls-remote --exit-code origin HEAD', { cwd: agentDir, env: getExecEnv(), timeout: 30000 });
  } catch (preflightErr) {
    const stderr = (preflightErr as NodeJS.ErrnoException & { stderr?: string }).stderr || (preflightErr as Error).message || '';
    if (classifyGitRemoteFailure(stderr) === 'auth') {
      const message = redactSecrets(buildRepoAuthFailureMessage('auth', { serverDistributed: serverDistributedRepoAuth }));
      console.error(`❌ Agent update aborted (pre-flight auth check failed): ${message}`);
      try {
        const preflightLogsDir = join(getConfigDir(), 'logs');
        mkdirSync(preflightLogsDir, { recursive: true });
        appendFileSync(join(preflightLogsDir, 'update.log'), `[${new Date().toISOString()}] !! pre-flight auth check failed, aborting update (agent kept alive): ${message}\n`);
      } catch {
        // ログ書き込み失敗は非致命的（チャット通知は既に行う）
      }
      sendMessage({
        type: 'agent:update:status',
        payload: { machineId, status: 'error', error: message },
      });
      return;
    }
  }

  updateStartedAt = Date.now();
  console.log(`🔄 Starting agent update (dir: ${agentDir}, installType: ${mgmtInfo.installType})`);

  // 更新開始を Server に通知
  sendMessage({
    type: 'agent:update:status',
    payload: {
      machineId,
      status: 'started',
    },
  });

  // ログディレクトリを事前作成（存在しないと bash の >> が失敗する）
  // Windows: %APPDATA%\devrelay\logs, Linux: ~/.devrelay/logs
  const logsDir = join(getConfigDir(), 'logs');
  mkdirSync(logsDir, { recursive: true });
  const updateLogFile = join(logsDir, 'update.log');

  /** タイムスタンプ付きログ出力ヘルパー（bash 用） */
  const ts = `date '+%Y-%m-%d %H:%M:%S'`;
  const log = (msg: string) => `echo "[\$(${ts})] ${msg}" >> "${updateLogFile}"`;
  /**
   * コマンド実行 + exit code ログ記録ヘルパー。
   * 2026-10-26: 旧実装は `$?` を `$(date ...)` の後に評価しており常に exit=0 を記録していたため、
   * runAndLogChecked と同じく `RC` に退避してから記録する（詳細は update-script-rules.ts）。
   */
  const runAndLog = (label: string, cmd: string) => buildRunAndLog(updateLogFile, label, cmd);
  /**
   * #329 Part B: 終了コードを $RC に保存する版（分岐判定に使う）。
   */
  const runAndLogChecked = (label: string, cmd: string) => buildRunAndLog(updateLogFile, label, cmd);

  if (process.platform === 'win32') {
    // Windows: PowerShell スクリプトで更新
    // ビルド失敗でもリスタートは必ず実行（旧 dist/ コードで復帰）
    // 各ステップの $LASTEXITCODE を個別にログ記録し、障害時の原因特定を容易にする
    /** タイムスタンプ付きログ出力ヘルパー（PowerShell 用） */
    const psTs = `Get-Date -Format 'yyyy-MM-dd HH:mm:ss'`;
    const psLog = (msg: string) =>
      `"[$(${psTs})] ${msg}" | Out-File -Append "${updateLogFile}"`;
    /**
     * コマンド実行 + exit code ログ記録ヘルパー（PowerShell 用）。
     * #351 欠陥⑤: PowerShell はコマンドが見つからない（CommandNotFoundException）場合
     * `$LASTEXITCODE` を更新せず直前の値（例: git reset の 0）が残ってしまうため、
     * 実行直前に必ず `$global:LASTEXITCODE = 0` でリセットする
     * （install-agent.ps1:426-427 の #328 と同じ手当てを `u` にも適用）。
     */
    const psRunAndLog = (label: string, cmd: string) =>
      `$global:LASTEXITCODE = 0; ${psLog(label)}; ${cmd} 2>&1 | Out-File -Append "${updateLogFile}"; ${psLog(`${label} exit=$LASTEXITCODE`)}`;
    /**
     * #329 Part B: 終了コードを PowerShell 変数に保存する版（分岐判定に使う）。
     * `$LASTEXITCODE` はパイプの直後にしか読めないため、判定に使う場合はここで変数へ退避する。
     * #351 欠陥⑤: こちらも実行直前に `$global:LASTEXITCODE = 0` でリセットする。
     */
    const psRunAndLogChecked = (label: string, cmd: string, varName: string) =>
      `$global:LASTEXITCODE = 0; ${cmd} 2>&1 | Out-File -Append "${updateLogFile}"; $${varName} = $LASTEXITCODE; ${psLog(`${label} exit=$${varName}`)}`;

    // PowerShell 更新スクリプトを .ps1 に書き出し、VBS ラッパー経由で実行（#116）
    // 直接 spawn('powershell') だと DETACHED_PROCESS でサイレント終了するため
    // start-agent.vbs と同じ wscript.exe + VBS .Run パターンで起動する
    const stopCmd = mgmtInfo.commands.find(c => c.type === 'stop');
    const scriptLines = [
      `$ErrorActionPreference = 'Continue'`,
      // install-agent.ps1 が Node 未検出端末に自動インストールするポータブル Node
      // （%APPDATA%\devrelay\node）を使っている場合、この PowerShell プロセスは
      // ユーザー PATH を引き継がないため pnpm/node が見つからず更新が無音で失敗する。
      // Linux/macOS 分岐の `export PATH="${nodeBinDir}:$PATH"` と同じ意図で PATH を補う。
      `$env:Path = "$env:APPDATA\\devrelay\\node;$env:APPDATA\\npm;$env:Path"`,
      psLog('=== Update started ==='),
      // #352 Fix A（本丸）: #351 欠陥⑥の Get-Command による存在チェックは
      // 「解決できるか」しか見ておらず、裸の `pnpm` は PowerShell の優先順位
      // （Alias > Function > Cmdlet > ExternalScript > Application）により必ず
      // pnpm.ps1（ExternalScript）を指すため常に成功してしまう（実測: DESKTOP-1JR1NLL/c-shiraki）。
      // この pnpm.ps1 は「起動はするが無音・$LASTEXITCODE も更新しない」状態になり得るため、
      // 判定を「解決できるか」から「.cmd/.exe を明示指定して実際に実行し、版番号が返るか」に変える。
      // git reset より前に実施し、いずれかが失敗したら作業ツリーを一切進めず
      // （git fetch/reset も実行しない）中止する。旧 Agent は kill せず生かしたままにする。
      buildDependencyProbeBlock(updateLogFile, {
        timeoutMs: Number(process.env.DEVRELAY_UPDATE_PROBE_TIMEOUT_MS) || 60_000,
        commands: [
          { name: 'git', versionArg: '--version', preferredPaths: [] },
          { name: 'node', versionArg: '--version', preferredPaths: ['$env:APPDATA\\devrelay\\node\\node.exe'] },
          { name: 'pnpm', versionArg: '-v', preferredPaths: ['$env:APPDATA\\devrelay\\node\\pnpm.cmd'] },
        ],
      }),
      `cd "${agentDir}"`,
      // #356 B4: git fetch/reset の終了コードを実際に判定する（従来は psRunAndLog で
      // 終了コードを捨てており、reset 失敗のまま古いソースでビルド→成果物鮮度ゲートは
      // 通過→同一コミットのまま restart する経路が残っていた）
      psRunAndLogChecked('git fetch', 'git fetch origin', 'fetchExit'),
      [
        `if ($fetchExit -ne 0) {`,
        `  ${psLog('!! git fetch failed, aborting update (agent kept alive)')}`,
        `  return`,
        `}`,
      ].join('\n'),
      `$remoteBranch = try { (git symbolic-ref refs/remotes/origin/HEAD 2>$null) -replace 'refs/remotes/', '' } catch { 'origin/main' }`,
      `if (-not $remoteBranch) { $remoteBranch = 'origin/main' }`,
      psRunAndLogChecked('git reset', 'git reset --hard $remoteBranch', 'resetExit'),
      [
        `if ($resetExit -ne 0) {`,
        `  ${psLog('!! git reset failed, aborting update (agent kept alive)')}`,
        `  return`,
        `}`,
      ].join('\n'),
      // #329 Part B: --frozen-lockfile が失敗したら（lockfile 不整合等）
      // --frozen-lockfile 無しで1回だけ再試行する（#328 の tier2 と同じ方針）
      // #352 Fix A: 直前のプローブで検証済みの $pnpmResolved（.cmd/.exe、.ps1 を通らない）を
      // 明示的に呼ぶ。裸の `pnpm` に戻すと再び ExternalScript（pnpm.ps1）に化ける可能性がある。
      // #cmurfdjgu0b2rjhjhjqdo4zux 案2: --filter で Agent パッケージ + その依存のみに絞る
      // （Electron/Prisma/Vite 等を除外）。リトライ段でも filter は外さない（外すと失敗時にだけ
      // 全部入りに戻り、新規インストール側の絞り込みが初回 `u` で無効化されてしまう）。
      psRunAndLogChecked(
        'pnpm install',
        buildPnpmInstallCommand({ pnpmCommand: '& $pnpmResolved', frozen: true, filter: AGENT_INSTALL_FILTER }),
        'installExit',
      ),
      [
        `if ($installExit -ne 0) {`,
        psLog('pnpm install (frozen-lockfile) failed, retrying without --frozen-lockfile'),
        `  ${psRunAndLogChecked(
          'pnpm install (retry)',
          buildPnpmInstallCommand({ pnpmCommand: '& $pnpmResolved', frozen: false, filter: AGENT_INSTALL_FILTER }),
          'installExit',
        )}`,
        `}`,
      ].join('\n'),
      // 端末モード用に PTY プリビルドをダウンロード（失敗しても継続）
      // 引数は引用符で囲む: PowerShell の `@homebridge` を splat operator として誤解釈されないように
      psRunAndLog('rebuild PTY', '& $pnpmResolved rebuild "@homebridge/node-pty-prebuilt-multiarch"'),
      // pnpm rebuild が Windows で conpty.node を配置しない既知問題のフォールバック
      // build/Release/conpty.node が無ければ GitHub Releases から ABI 別 tarball を手動展開
      // インデント付き複数行 PowerShell スクリプト（バッククォートで改行継続せず素直に書く）
      [
        psLog('ensure conpty.node start'),
        `$ptyDirs = Get-ChildItem -Path "${agentDir}\\node_modules\\.pnpm" -Filter "@homebridge+node-pty-prebuilt-multiarch@*" -Directory -ErrorAction SilentlyContinue`,
        `foreach ($d in $ptyDirs) {`,
        `  $verMatch = [regex]::Match($d.Name, '@([0-9.]+)$')`,
        `  if (-not $verMatch.Success) { continue }`,
        `  $version = $verMatch.Groups[1].Value`,
        `  $ptyPkg = Join-Path $d.FullName "node_modules\\@homebridge\\node-pty-prebuilt-multiarch"`,
        `  if (-not (Test-Path "$ptyPkg\\build\\Release\\conpty.node")) {`,
        `    $abi = & node -e "process.stdout.write(process.versions.modules)"`,
        `    $url = "https://github.com/homebridge/node-pty-prebuilt-multiarch/releases/download/v$version/node-pty-prebuilt-multiarch-v$version-node-v$abi-win32-x64.tar.gz"`,
        `    $tmp = "$env:TEMP\\node-pty-prebuild-$abi.tar.gz"`,
        `    "[$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss')] conpty.node missing, fetching: $url" | Out-File -Append "${updateLogFile}"`,
        `    try {`,
        `      Invoke-WebRequest -Uri $url -OutFile $tmp -UseBasicParsing -ErrorAction Stop`,
        `      & tar -xzf $tmp -C $ptyPkg 2>&1 | Out-File -Append "${updateLogFile}"`,
        `      Remove-Item $tmp -Force -ErrorAction SilentlyContinue`,
        `      if (Test-Path "$ptyPkg\\build\\Release\\conpty.node") {`,
        `        "[$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss')] conpty.node extracted successfully" | Out-File -Append "${updateLogFile}"`,
        `      } else {`,
        `        "[$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss')] conpty.node still missing after extract" | Out-File -Append "${updateLogFile}"`,
        `      }`,
        `    } catch {`,
        `      "[$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss')] PTY prebuild download failed: $($_.Exception.Message)" | Out-File -Append "${updateLogFile}"`,
        `    }`,
        `  }`,
        `}`,
        psLog('ensure conpty.node end'),
      ].join('\n'),
      // #351 欠陥⑥: ビルド開始時刻を記録し、成果物の mtime と比較して「本当にビルドが
      // 走ったか」を判定する（存在チェックだけでは古い dist を誤って正常扱いしてしまう）
      `$buildStart = Get-Date`,
      // #351 欠陥⑤: build ステップも psRunAndLogChecked にして exit code を実際に判定する
      // （Fix 1 で $LASTEXITCODE が正しくリセットされるようになって初めて意味を持つ）
      // #352 Fix A: ここも $pnpmResolved（.cmd/.exe）を明示的に呼ぶ
      psRunAndLogChecked('shared build', '& $pnpmResolved --filter @devrelay/shared build', 'sharedBuildExit'),
      psRunAndLogChecked('agent build', '& $pnpmResolved --filter @devrelay/agent build', 'agentBuildExit'),
      psLog('Build done, checking artifact...'),
      // #352 Fix B: 成果物の鮮度ゲートを packages/shared と agents/linux の 2 ファイル AND に強化
      // （shared build だけ無音失敗して agent build が古い shared を参照する組み合わせを弾く）
      buildArtifactFreshnessGate(
        [
          `${agentDir}\\packages\\shared\\dist\\index.js`,
          `${agentDir}\\agents\\linux\\dist\\index.js`,
        ],
        updateLogFile,
      ),
      // #329 Part B → #351 欠陥⑥ → #352 Fix B で強化: build の exit code + 2 ファイルの
      // 存在・鮮度（$artifactsFresh）の全てを満たさない限り、旧 Agent を kill せず
      // スクリプトを終了する（壊れたビルド・stale dist で動いている Agent を殺さない）
      [
        `if ($sharedBuildExit -eq 0 -and $agentBuildExit -eq 0 -and $artifactsFresh) {`,
        psLog('artifact OK, restarting...'),
        `  Start-Sleep -Seconds 2`,
        // 旧 Agent プロセスを停止（Get-CimInstance で node.exe + devrelay を検出して kill）
        ...(stopCmd ? [`  ${psRunAndLog('stop old agent', stopCmd.command)}`, '  Start-Sleep -Seconds 2'] : []),
        `  ${restartCmd.command}`,
        `} else {`,
        `  ${psLog('!! build failed or artifact stale, keeping current agent (sharedBuildExit=$sharedBuildExit agentBuildExit=$agentBuildExit artifactsFresh=$artifactsFresh)')}`,
        `}`,
      ].join('\n'),
    ];

    const scriptPath = join(logsDir, 'update.ps1');
    // UTF-8 + BOM で書く（Windows PowerShell 5.1 が日本語パスを ANSI と誤読しないように、2026-11-25）
    writePs1File(scriptPath, scriptLines.join('\n'));

    // VBS ラッパーで PowerShell を起動（DETACHED_PROCESS 問題を回避）
    // .Run の第2引数 0 = 非表示、第3引数 False = 完了を待たない
    const vbsContent = [
      'Set objShell = CreateObject("Wscript.Shell")',
      `objShell.Run "powershell -ExecutionPolicy Bypass -NoProfile -File ""${scriptPath}""", 0, False`,
    ].join('\r\n');
    const vbsPath = join(logsDir, 'update.vbs');
    writeVbsFile(vbsPath, vbsContent);

    console.log(`📝 Update script: ${scriptPath}`);
    console.log(`📝 Update VBS wrapper: ${vbsPath}`);
    const child = spawn('wscript.exe', [vbsPath], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
    });
    child.on('error', (err) => {
      console.error(`❌ Update script spawn failed: ${err.message}`);
      updateStartedAt = 0;
      sendMessage({
        type: 'agent:update:status',
        payload: { machineId, status: 'error', error: `スクリプト起動失敗: ${err.message}` },
      });
    });
    child.unref();
  } else {
    // Linux/macOS: bash スクリプトで更新
    // 各ステップの exit code を個別にログ記録し、障害時の原因特定を容易にする
    //
    // 2026-10-26 `spawn codex ENOENT` 障害の根治: 旧実装は Windows ポータブル node 想定の固定パス
    // `~/.devrelay/node/bin` を無条件・非冪等に前置していた（この機体には存在せず、`u` を実行するたびに
    // 同じ無効パスが重複して積み上がっていた）。`process.execPath`（このスクリプトを生成している現行
    // Agent 自身を起動している node）の bin を冪等に前置する方式に変える。nvm 等でグローバルインストール
    // した AI CLI（codex 等）はこの bin にしかないため、`u` 後も見えなくならない（詳細は node-bin-path.ts）。
    // 旧パスも存在する場合のみ後方互換で追加する。
    const execNodeBinDir = dirname(process.execPath);
    const legacyNodeBinDir = join(homedir(), '.devrelay', 'node', 'bin');
    let updatePath = prependBinDir(process.env.PATH, legacyNodeBinDir, ':', existsSync);
    updatePath = prependBinDir(updatePath, execNodeBinDir, ':', existsSync);
    const agentBuildSteps = [
      { label: 'shared build', cmd: 'pnpm --filter @devrelay/shared build' },
      { label: 'agent build', cmd: 'pnpm --filter @devrelay/agent build' },
    ];
    const buildSteps = [
      `export PATH="${updatePath}"`,
      `cd "${agentDir}"`,
      log('=== Update started ==='),
      // 会社 private リポジトリ clone 対応サイクル: fetch/reset の exit code を実際に判定する
      // （従来は runAndLog で終了コードを捨てており、PAT 失効等で fetch/reset が失敗したまま
      // 古いソース/dist で restart し、サーバーには update.completed が返ってしまう穴があった。
      // Windows 分岐（#356 B4）と同じ「失敗したら中止・既存 Agent を維持」に揃える）
      runAndLogChecked('git fetch', 'git fetch origin'),
      `if [ "$RC" != "0" ]; then ${log('!! git fetch failed, aborting update (agent kept alive)')}; exit 0; fi`,
      // ビルド失敗時のロールバック先（buildRollbackOnBuildFailure）として更新前のコミットを記録
      buildRecordPrevHead(),
      `REMOTE_BRANCH=$(git symbolic-ref refs/remotes/origin/HEAD 2>/dev/null | sed 's@^refs/remotes/@@' || echo "origin/main")`,
      `[ -z "$REMOTE_BRANCH" ] && REMOTE_BRANCH="origin/main"`,
      runAndLogChecked('git reset', 'git reset --hard $REMOTE_BRANCH'),
      `if [ "$RC" != "0" ]; then ${log('!! git reset failed, aborting update (agent kept alive)')}; exit 0; fi`,
      // #329 Part B: --frozen-lockfile が失敗したら --frozen-lockfile 無しで1回だけ再試行
      // （#328 の tier2 と同じ方針）
      // #cmurfdjgu0b2rjhjhjqdo4zux 案2: --filter で Agent パッケージ + その依存のみに絞る
      // （Electron/Prisma/Vite 等を除外）。リトライ段でも filter は外さない（外すと失敗時にだけ
      // 全部入りに戻り、新規インストール側の絞り込みが初回 `u` で無効化されてしまう）。
      runAndLogChecked('pnpm install', buildPnpmInstallCommand({ pnpmCommand: 'pnpm', frozen: true, filter: AGENT_INSTALL_FILTER })),
      `if [ "$RC" != "0" ]; then ${log('pnpm install (frozen-lockfile) failed, retrying without --frozen-lockfile')}; ${runAndLogChecked('pnpm install (retry)', buildPnpmInstallCommand({ pnpmCommand: 'pnpm', frozen: false, filter: AGENT_INSTALL_FILTER }))}; fi`,
      // 端末モード用に PTY プリビルドをダウンロード（ビルドツール不要、失敗しても継続）
      runAndLog('rebuild PTY', 'pnpm rebuild @homebridge/node-pty-prebuilt-multiarch || true'),
      // 2026-10-26: ビルド結果を BUILD_OK で判定する。従来は判定しておらず、tsc は型エラーでも
      // dist を出力するため壊れた dist で再起動して Agent が停止していた（詳細は update-script-rules.ts）。
      // 失敗時は更新前のコミットに戻して再ビルドし、dist を稼働中の旧 Agent のコードに戻す。
      buildCheckedBuildSteps(updateLogFile, agentBuildSteps),
      buildRollbackOnBuildFailure(updateLogFile, [
        { label: 'pnpm install', cmd: buildPnpmInstallCommand({ pnpmCommand: 'pnpm', frozen: false, filter: AGENT_INSTALL_FILTER }) },
        ...agentBuildSteps,
      ]),
      // crontab の PATH= → export PATH= 修正（reboot 後に環境変数が子プロセスに継承されない問題）
      // 2026-10-18: 旧 sed が冪等でなく `u` を実行するたびに crontab が壊れる障害があったため
      // crontab-fix-rules.ts に切り出して修正済み（詳細は同ファイルの JSDoc 参照）
      runAndLog('fix crontab', buildFixCrontabCommand()),
    ].join('; ');

    // nohup の場合: restartCmd.command をそのまま使うと、bash -c の cmdline に
    // .devrelay.*index.js が含まれ、pgrep が自身の bash プロセスもマッチして
    // スクリプトが自殺する。専用リスタートコマンドを構築して $$ で自 PID を除外する。
    let actualRestartCmd: string;
    if (mgmtInfo.installType === 'nohup') {
      const agentIndex = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'index.js');
      const agentLogFile = join(logsDir, 'agent.log');
      actualRestartCmd = [
        // 絶対パス(.devrelay含む) + 相対パス(node index.js) の両方を検出
        '{ pgrep -u $(whoami) -f "\\.devrelay.*index\\.js"; pgrep -u $(whoami) -fx "node index\\.js"; } 2>/dev/null | sort -u | grep -v "^$$\\$" | xargs kill 2>/dev/null || true',
        'sleep 1',
        // disown でバックグラウンドジョブを bash から切り離し、bash -c が即終了するようにする
        // 2026-10-26: 裸の `node` ではなく `process.execPath`（このスクリプトを生成している現行
        // Agent 自身を起動している node の絶対パス）を使う。従来は裸の `node` で起動していたため、
        // crontab が nvm 等の特定バージョンの node を絶対パスで指定していても `u` 後は
        // システム標準の node（PATH 上の別バージョン）に差し替わってしまい、その node 専用の
        // グローバル bin（nvm 配下の codex 等）が見えなくなっていた（真因A、詳細は node-bin-path.ts）。
        `cd "${dirname(agentIndex)}" ; nohup "${process.execPath}" "${agentIndex}" < /dev/null >> "${agentLogFile}" 2>&1 & disown`,
      ].join('; ');
    } else {
      actualRestartCmd = restartCmd.command;
    }

    // #329 Part B: build 後・kill 前に成果物ゲート。ビルド失敗（BUILD_OK!=1）または dist/index.js が
    // 無ければ旧 Agent を kill せずスクリプトを終了する（壊れたビルドで動いている Agent を殺さない）
    const distIndexPath = join(agentDir, 'agents', 'linux', 'dist', 'index.js');
    const script = `${buildSteps}; ${buildRestartGate(updateLogFile, distIndexPath, actualRestartCmd)}`;

    const child = spawn('bash', ['-c', script], {
      detached: true,
      stdio: 'ignore',
      env: getExecEnv(),
    });
    child.on('error', (err) => {
      console.error(`❌ Update script spawn failed: ${err.message}`);
      updateStartedAt = 0;
      sendMessage({
        type: 'agent:update:status',
        payload: { machineId, status: 'error', error: `スクリプト起動失敗: ${err.message}` },
      });
    });
    child.unref();
  }

  console.log(`🔄 Update script spawned (detached). Agent will restart shortly.`);
}

/** ドキュメント保存ディレクトリ（~/.devrelay/docs/） */
function getDocsDir(): string {
  return join(getConfigDir(), 'docs');
}

/**
 * サーバーから送信されたドキュメントをローカルに保存
 * ファイル名にパストラバーサルが含まれる場合は拒否
 */
async function handleDocSync(payload: DocSyncPayload) {
  const { filename, content, mimeType } = payload;

  // パストラバーサル防止
  if (filename.includes('/') || filename.includes('\\') || filename.includes('..')) {
    console.error(`❌ Doc sync rejected (unsafe filename): ${filename}`);
    return;
  }

  const docsDir = getDocsDir();
  await mkdir(docsDir, { recursive: true });
  const filePath = join(docsDir, filename);

  try {
    const buffer = Buffer.from(content, 'base64');
    await writeFile(filePath, buffer);
    console.log(`📁 Doc synced: ${filename} (${buffer.length} bytes) → ${filePath}`);
  } catch (err: any) {
    console.error(`❌ Doc sync failed for ${filename}:`, err.message);
  }
}

/**
 * サーバーから通知されたドキュメントをローカルから削除
 */
async function handleDocDelete(payload: DocDeletePayload) {
  const { filename } = payload;

  // パストラバーサル防止
  if (filename.includes('/') || filename.includes('\\') || filename.includes('..')) {
    console.error(`❌ Doc delete rejected (unsafe filename): ${filename}`);
    return;
  }

  const filePath = join(getDocsDir(), filename);

  try {
    await unlink(filePath);
    console.log(`📁 Doc deleted: ${filename}`);
  } catch (err: any) {
    if (err.code !== 'ENOENT') {
      console.error(`❌ Doc delete failed for ${filename}:`, err.message);
    }
  }
}

/**
 * agent:plan:content を送信する（handlePlanLatest の各分岐で共通利用）
 */
function replyPlan(
  requestId: string,
  filename: string | null,
  content: string | null,
  error?: string,
) {
  if (!currentMachineId) return;
  sendMessage({
    type: 'agent:plan:content',
    payload: { machineId: currentMachineId, requestId, filename, content, error },
  });
}

/**
 * 最新のプランファイルを読み取って返す
 * #375: 優先順位は
 *   1. <projectPath>/.devrelay/plans/ の最新（DevRelay が全 AI ツール共通で保存。プロジェクトスコープ確定）
 *   2. ~/.claude/plans/ の最新（Claude Code ハーネスが書く。機体グローバルなので後方互換のフォールバック）
 * projectPath 未指定（旧サーバー）の場合は従来どおり 2 のみを見る。
 * 1 を優先する理由: ~/.claude/plans/ は機体グローバルのため、同一マシンに複数プロジェクトが
 * あると別プロジェクトのプランを返してしまう「ゴーストプラン」バグがあった（#246）。
 */
async function handlePlanLatest(payload: PlanLatestRequestPayload) {
  const { requestId, projectPath } = payload;

  // 1. プロジェクト内の .devrelay/plans/ を最優先
  if (projectPath) {
    const local = await loadLatestPlanFile(projectPath);
    if (local) {
      console.log(`📋 Plan file read (project-scoped): ${local.filename} (${local.content.length} chars)`);
      replyPlan(requestId, `plans/${local.filename}`, local.content);
      return;
    }
  }

  // 2. 従来の ~/.claude/plans/ フォールバック（Claude Code ハーネスが書くファイル）
  const plansDir = join(homedir(), '.claude', 'plans');

  try {
    const entries = await readdir(plansDir);
    const mdFiles = entries.filter(f => f.endsWith('.md'));

    if (mdFiles.length === 0) {
      replyPlan(requestId, null, null);
      return;
    }

    // 更新日時が最も新しいファイルを選択
    let latestFile = mdFiles[0];
    let latestMtime = 0;
    for (const file of mdFiles) {
      const s = await stat(join(plansDir, file));
      if (s.mtimeMs > latestMtime) {
        latestMtime = s.mtimeMs;
        latestFile = file;
      }
    }

    const content = await readFile(join(plansDir, latestFile), 'utf-8');
    console.log(`📋 Plan file read: ${latestFile} (${content.length} chars)`);
    replyPlan(requestId, latestFile, content);
  } catch (err: any) {
    const notFound = err.code === 'ENOENT';
    if (!notFound) {
      console.error(`❌ Plan file read failed:`, err.message);
    }
    replyPlan(requestId, null, null, notFound ? undefined : err.message);
  }
}

/**
 * サーバーからのプロジェクトファイル読み取り要求を処理
 * パストラバーサル攻撃を防止し、プロジェクトディレクトリ内のファイルのみ読み取り可能
 */
async function handleProjectFileRead(payload: ProjectFileReadPayload) {
  const { projectPath, filePath, requestId } = payload;

  // パストラバーサル防止: resolve して projectPath 内に収まるか確認
  const fullPath = resolve(projectPath, filePath);
  if (!fullPath.startsWith(resolve(projectPath) + '/')) {
    console.error(`❌ Project file read rejected (path traversal): ${filePath}`);
    if (currentMachineId) {
      sendMessage({
        type: 'agent:project:file:content',
        payload: { machineId: currentMachineId, requestId, content: null, error: 'Path traversal rejected' },
      });
    }
    return;
  }

  try {
    const content = await readFile(fullPath, 'utf-8');
    console.log(`📄 Project file read: ${filePath} (${content.length} chars)`);
    if (currentMachineId) {
      sendMessage({
        type: 'agent:project:file:content',
        payload: { machineId: currentMachineId, requestId, content },
      });
    }
  } catch (err: any) {
    const notFound = err.code === 'ENOENT';
    if (!notFound) {
      console.error(`❌ Project file read failed for ${filePath}:`, err.message);
    }
    if (currentMachineId) {
      sendMessage({
        type: 'agent:project:file:content',
        payload: { machineId: currentMachineId, requestId, content: null, error: notFound ? undefined : err.message },
      });
    }
  }
}

/**
 * CLI ツールが利用可能かを検出する（which / where）
 * @param cmd - 検出するコマンド名
 * @param env - 検出に使う環境変数（省略時は getExecEnv()）
 * @returns 検出できれば true
 */
async function commandExists(cmd: string, env: NodeJS.ProcessEnv = getExecEnv()): Promise<boolean> {
  const probe = process.platform === 'win32' ? `where ${cmd}` : `which ${cmd}`;
  try {
    await execAsync(probe, { timeout: 5000, env });
    return true;
  } catch {
    return false;
  }
}

/**
 * scaffold 実行専用の環境変数を構築する。
 *
 * getExecEnv() の PATH 末尾に、実在する既知ツールディレクトリ（candidates）を追加する。
 * 末尾に追加するため、既存 PATH 上にあるツールは常にそちらが優先される（意図しないバージョン
 * 違いのツールを誤って掴む事故を防ぐ）。launchd/systemd 起動で PATH が最小構成になり、
 * ユーザーが手動配置した SDK（Flutter 等）を検出できない問題への対策（scaffold 専用。
 * getExecEnv() 自体は他の用途（`u` の再起動スクリプト等）でも使われるため変更しない）。
 * Windows（このファイルは Windows CLI Agent としても使われる）では候補が Unix パス想定のため
 * existsSync が false になり無害にスキップされる。
 * @param candidates - ツール名 → 候補ディレクトリ一覧（scaffold-templates.ts の TOOL_PATH_CANDIDATES）
 */
function getScaffoldEnv(candidates: Record<string, string[]>): NodeJS.ProcessEnv {
  const env = getExecEnv();
  const sep = process.platform === 'win32' ? ';' : ':';
  const extra: string[] = [];
  for (const dirs of Object.values(candidates)) {
    for (const d of dirs) {
      const abs = d.startsWith('~/') ? join(homedir(), d.slice(2)) : d;
      if (!extra.includes(abs) && existsSync(abs)) extra.push(abs);
    }
  }
  if (extra.length > 0) {
    env.PATH = env.PATH ? `${env.PATH}${sep}${extra.join(sep)}` : extra.join(sep);
    console.log(`📦 Scaffold: PATH augmented with ${extra.join(', ')}`);
  }
  return env;
}

/**
 * Server からのプロジェクト雛形作成指示を処理する
 *
 * テンプレートの kind に応じて処理を分岐:
 * - 'files':   静的ファイル群を {{NAME}} 置換して展開
 * - 'command': CLI ジェネレータ（flutter create 等）を実行
 * 共通で CLAUDE.md（必須）と rules/devrelay.md を配置し、プロジェクトを再スキャンして Server に通知する。
 */
async function handleScaffoldCreate(payload: ScaffoldCreatePayload, config: AgentConfig) {
  const { name, template, scaffoldDir } = payload;
  const baseDir = scaffoldDir || config.projectsDirs[0] || homedir();
  const projectDir = join(baseDir, name);

  console.log(`📦 Scaffold: creating ${name} (${template}) in ${baseDir}`);

  try {
    // テンプレート実体定義を取得（Agent ビルドに内蔵、動的 import）
    const { SCAFFOLD_TEMPLATES, TOOL_PATH_CANDIDATES } = await import('./scaffold-templates.js');
    const tmpl = SCAFFOLD_TEMPLATES[template];
    if (!tmpl) {
      throw new Error(`テンプレート '${template}' は Agent 側で定義されていません`);
    }

    // scaffold 実行専用の環境（PATH に既知ツールディレクトリを補完済み）
    const scaffoldEnv = getScaffoldEnv(TOOL_PATH_CANDIDATES);

    // ディレクトリが既に存在するかチェック
    try {
      await access(projectDir);
      throw new Error(`ディレクトリ '${projectDir}' は既に存在します`);
    } catch (err: any) {
      if (err.code !== 'ENOENT') throw err;
      // ENOENT は期待どおり（存在しない）
    }

    // 必須 CLI ツールの事前検出（未検出なら致命的エラー）
    if (tmpl.requiredTool) {
      const ok = await commandExists(tmpl.requiredTool, scaffoldEnv);
      if (!ok) {
        const searched = (TOOL_PATH_CANDIDATES[tmpl.requiredTool] || []).join(', ');
        throw new Error(
          (tmpl.missingToolHint || `必須ツール '${tmpl.requiredTool}' が見つかりません`) +
          (searched ? `\n（PATH に加えて次も探索しました: ${searched}）` : ''),
        );
      }
    }

    // ディレクトリ作成
    await mkdir(projectDir, { recursive: true });

    if (tmpl.kind === 'command') {
      // CLI ジェネレータ実行（cwd = projectDir）
      const cmd = tmpl.buildCommand ? tmpl.buildCommand(name) : '';
      if (!cmd) throw new Error(`テンプレート '${template}' に生成コマンドが定義されていません`);
      console.log(`📦 Scaffold: running generator: ${cmd}`);
      await execAsync(cmd, { cwd: projectDir, timeout: tmpl.commandTimeout || 300000, env: scaffoldEnv });
      console.log(`📦 Scaffold: generator completed`);
    } else {
      // 静的ファイル展開（{{NAME}} を置換）
      const files = tmpl.files || {};
      for (const [relPath, content] of Object.entries(files)) {
        const fullPath = join(projectDir, relPath);
        const dir = dirname(fullPath);
        await mkdir(dir, { recursive: true });
        await writeFile(fullPath, content.replace(/\{\{NAME\}\}/g, name), 'utf-8');
      }
      console.log(`📦 Scaffold: template files written (${Object.keys(files).length} files)`);
    }

    // 生成後の追加コマンド（致命的。例: xcodegen generate）
    if (tmpl.postCommand) {
      const postCmd = tmpl.postCommand(name);
      console.log(`📦 Scaffold: running post-command: ${postCmd}`);
      await execAsync(postCmd, { cwd: projectDir, timeout: tmpl.postCommandTimeout || 60000, env: scaffoldEnv });
      console.log(`📦 Scaffold: post-command completed`);
    }

    // CLAUDE.md 配置（全テンプレート必須。これが無いと Agent がプロジェクトとして認識しない）
    const claudeMd = (tmpl.claudeMd || `# ${name}\n\n新しいプロジェクトです。\n`).replace(/\{\{NAME\}\}/g, name);
    await writeFile(join(projectDir, 'CLAUDE.md'), claudeMd, 'utf-8');

    // rules/devrelay.md 配置（Agent 起動後に agreement:apply で上書きされる placeholder）
    const rulesDir = join(projectDir, 'rules');
    await mkdir(rulesDir, { recursive: true });
    await writeFile(
      join(rulesDir, 'devrelay.md'),
      '<!-- DevRelay Agreement -->\nSee DevRelay WebUI for agreement management.\n<!-- /DevRelay Agreement -->\n',
      'utf-8',
    );

    // 生成後の非致命的な依存インストール（npm install / gradle wrapper 等）
    if (tmpl.postInstall) {
      const { tool, command, timeout } = tmpl.postInstall;
      if (await commandExists(tool, scaffoldEnv)) {
        try {
          console.log(`📦 Scaffold: running post-install: ${command}`);
          await execAsync(command, { cwd: projectDir, timeout, env: scaffoldEnv });
          console.log(`📦 Scaffold: post-install completed`);
        } catch (installErr: any) {
          console.warn(`⚠️ Scaffold: post-install failed (non-critical): ${installErr.message}`);
        }
      } else {
        console.log(`📦 Scaffold: post-install skipped ('${tool}' not found)`);
      }
    }

    // プロジェクト再スキャン → Server に通知
    await autoDiscoverProjects(baseDir, 5, config.aiTools?.default || 'claude');
    const projects = await loadProjects(config);
    sendProjectsUpdate(projects);
    console.log(`📦 Scaffold: project list synced (${projects.length} projects)`);

    // 完了通知
    if (currentMachineId) {
      sendMessage({
        type: 'agent:scaffold:created',
        payload: { machineId: currentMachineId, name, path: projectDir, ok: true },
      });
    }
    console.log(`✅ Scaffold completed: ${name} → ${projectDir}`);
  } catch (err: any) {
    console.error(`❌ Scaffold failed: ${err.message}`);
    if (currentMachineId) {
      sendMessage({
        type: 'agent:scaffold:created',
        payload: { machineId: currentMachineId, name, path: '', ok: false, error: err.message },
      });
    }
  }
}
