// =============================================================================
// DevRelay Shared Types
// =============================================================================

import type { ModelSelectableAiTool } from './constants.js';
import type { Language } from './i18n.js';

// -----------------------------------------------------------------------------
// Protocol Version（Agent/Server 間の互換性管理）
// -----------------------------------------------------------------------------

/**
 * プロトコルバージョン（Agent がビルド時に焼き込む整数値）
 *
 * バージョン履歴:
 * - 1: protocolVersion フィールド導入（2026-03-20）
 *
 * バージョンを上げるタイミング:
 * - Agent/Server 間のメッセージフォーマットに後方互換性のない変更を加えた場合
 * - Agent 側に必須の新機能（ハンドラ等）を追加した場合
 *
 * サーバー側の MIN_PROTOCOL_VERSION を上げると、それ未満の Agent は接続拒否される。
 */
export const PROTOCOL_VERSION = 1;

/**
 * Agent が接続時に申告する機能フラグ（スレッド管理 cycle2）。
 * 'scoped-clear' = `server:conversation:clear` の `agentScopeId` を解釈し、
 * そのスレッドの scope dir だけをクリアできる（handleConversationClear が対応済み）。
 *
 * `PROTOCOL_VERSION` とは別軸。protocolVersion は「ワイヤフォーマットに追従できるか」、
 * capabilities は「個々の機能に対応しているか」を表す（後方互換な機能追加ごとに
 * protocolVersion を上げずに済ませるための仕組み）。
 *
 * 'cross-ask-isolation' = サイクルG: `resolveSessionStatePolicy()` が `'isolated'` を解釈し、
 * クロスユーザー ask で所有者プロジェクトの状態を隔離できる（session-scope.ts 参照）。
 * サーバーはこの capability を未申告の宛先 Agent へはクロスユーザー ask 自体を断る
 * （`statePolicy:'isolated'` を解釈できない旧 Agent を黙らせて通さないため。fail-open ではなく
 * fail-closed — クロスユーザー ask のみが対象で、同一ユーザーの ask は影響を受けない）。
 *
 * 'cross-ask-resume' は C1（本サイクルの前段）が申告した名前だが、サーバー側の resume 認可ゲート
 * としては**使わない**（C1 時点の `RESUMABLE_SCOPED_STATE_POLICY` は `refuseUnsafeAiTool:false` の
 * ままで、C2 の `refuseUnsafeAiTool:true` 化より緩いポリシーしか保証しないため）。
 * 'cross-ask-resume-strict' = サイクルC2: `refuseUnsafeAiTool:true` 化・retry 時の
 * `projectStateRead` 引き継ぎ修正を含む版であることをサーバーに保証する。サーバーの resume 判定
 * （`decideCrossAskSessionPlan()`）はこちらの capability のみを見る（fail-closed。'cross-ask-isolation'
 * と同じ理由で新設した）。
 *
 * 'plan-gate-hook' = サイクルS1（2026-11-12）: plan モードの strictReadonly ゲートを
 * PreToolUse フック（SDK 0.3 系の auto-mode classifier が canUseTool より前に Bash を
 * allow/deny してしまう既知の回帰、2026-09-20〜2026-11-12 への対策）で実装している版であることを
 * サーバーに保証する。`agents/linux`・`agents/macos` のみ申告する（Agent SDK を使い
 * `hooks.PreToolUse` を実装できるため）。`agents/windows` は `claude` CLI を直接 spawn する構造の
 * ため in-process フックを実装できず、申告しない（'cross-ask-isolation' と同じ fail-closed 方針で、
 * サーバーは未申告 Agent へのクロスユーザー ask を断る。`cross-ask-isolation-rules.ts` 参照）。
 *
 * 'sandbox-host' = サイクルSB-1b（2026-11-23）: Sandbox 実行（Claude Agent SDK の
 * `spawnClaudeCodeProcess` で起動を Windows サービス `NT SERVICE\devrelay-sandbox` に委譲し、
 * 外向き通信を許可リストに限定する機能、SB-1a-1/1a-2）に対応していることをサーバーに保証する。
 * **実行時に `process.platform === 'win32'` のときだけ申告する**（`agents/linux` パッケージは
 * Linux でもビルド・実行されるため、他の capability と異なりパッケージ単位の固定リストでは
 * 表現できない。`shouldDeclareSandboxHostCapability()` 参照）。`agents/macos`・`agents/windows`
 * （Electron 版）は常に申告しない（Sandbox Host 自体が Windows + `agents/linux` 専用のため）。
 * サーバーは `Project.sandboxEnabled=true` のプロジェクトへの指示を、宛先 Agent が本 capability を
 * 未申告の場合は送信せず拒否する（'cross-ask-isolation' と同じ fail-closed 方針。制限なしで
 * 実行してしまう事故を防ぐため）。
 *
 * 'cross-ask-shared-investigation' = 共用調査モードサイクル（2026-12-05）: クロスユーザー ask で
 * `Project.sharedInvestigation=true` のプロジェクトに限り、所有者が明示列挙した Bash コマンド
 * （`Project.sharedInvestigationTools`）だけを許可する（`cross-ask-scope-rules.ts` の
 * `decideCrossAskToolPermission()` が `isBashCommandAllowed` コールバックを使って判定）。
 * `agents/linux`・`agents/macos` のみ申告する（`agents/windows` は `cross-ask-scope-rules.ts` 相当が
 * 存在せず PreToolUse フックも実装できないため）。サーバーは `Project.sharedInvestigation=true` かつ
 * 宛先 Agent が本 capability 未申告の場合、Bash を許可せず従来どおり `'isolated'`（Read/Grep/Glob のみ）
 * に縮退する（'cross-ask-isolation' と同じ fail-closed 方針。縮退であって拒否ではない点が他の
 * capability と異なる — フラグ OFF の宛先に送っても ask 自体は通常どおり成立する）。
 *
 * 'cross-ask-shared-investigation-strict' = 共用調査の Bash を `parseShellCommand()` で解析して判定する版。
 * サーバーは共用調査の Bash 許可をこの capability がある場合にだけ送る。未申告の Agent は
 * Read/Grep/Glob のみに縮退する。申告する Agent は 'cross-ask-shared-investigation' と同じ。
 *
 * 'task-run' = タスク（定期実行、2026-12-27）: `server:task:run` を解釈し、指定ツールだけを許可する
 * ゲート（`task-run-rules.ts`）で承認なしの実行ができる。`agents/linux`・`agents/macos` のみ申告する
 * （`agents/windows` は CLI を直接 spawn する構造でゲートを実装できないため除外）。未申告の Agent の
 * プロジェクトはタスクの実行先にできない。
 */
export type AgentCapability = 'scoped-clear' | 'capability-sync' | 'raw-completion' | 'raw-completion-codex' | 'raw-completion-effort' | 'cross-ask-resume' | 'cross-ask-isolation' | 'cross-ask-resume-strict' | 'plan-gate-hook' | 'thread-handover' | 'thread-handover-make' | 'sandbox-host' | 'cross-ask-shared-investigation' | 'cross-ask-shared-investigation-strict' | 'task-run';

/** この版の Agent が申告する capability 一覧（agent/server 双方が参照する単一情報源）。
 *  'sandbox-host' は実行時条件付きのため、ここには含めず各 Agent の接続処理側で個別に扱う。 */
export const AGENT_CAPABILITIES: readonly AgentCapability[] = ['scoped-clear', 'capability-sync', 'raw-completion', 'raw-completion-codex', 'raw-completion-effort', 'cross-ask-resume', 'cross-ask-isolation', 'cross-ask-resume-strict', 'plan-gate-hook', 'thread-handover', 'thread-handover-make', 'cross-ask-shared-investigation', 'cross-ask-shared-investigation-strict', 'task-run'];

/**
 * 案C′（クロス ask のセッション継続）サイクルC1: 一時セッションの状態ポリシー。
 * 未指定 = 従来挙動（完全な使い捨て。conversation.json 等を一切読み書きしない）。
 * 'resumable-scoped' = crossQuery セッションに限り、scope dir（`.devrelay/sessions/<agentScopeId>/`）
 * 内の会話状態（conversation.json / claude-session-id / context-usage）だけを読み書きしてよい。
 * `clearOutputDir`/`savePlanFile`/work state/storageContext 等、projectPath 直下への副作用は
 * このポリシーだけでは一切解禁しない（session-scope.ts の `resolveSessionStatePolicy()` 参照）。
 * サーバーがこのフィールドを送らない限り Agent の挙動は完全に不変（C1 単体では無効化のまま）。
 *
 * 'isolated' = サイクルG（クロス ask の既存バグ修正）: クロスユーザー ask（別ユーザーの
 * プロジェクトへの質問）に限り送る値。所有者プロジェクトの状態を一切読み書きせず
 * （storageContext 注入 / 成果物添付 / Codex・Devin セッション resume を全て deny）、
 * 読み取り専用を権限で強制できない実効 AI（devin / gemini / claude+terminalMode）への
 * ターンは Agent 側で開始前に拒否する。同一ユーザーの ask（スキル / MCP / `ask` コマンド）には
 * 送らない（既存の添付・storageContext の使い方を壊さないため）。
 */
export type EphemeralStatePolicy = 'resumable-scoped' | 'isolated';

// -----------------------------------------------------------------------------
// Capability 配布基盤（サイクルP1）
//
// 注意: この節の「Capability」は上記の `AgentCapability`（Agent の機能フラグ、
// protocolVersion とは別軸で「対応しているか」を表すもの）とは全くの別概念。
// こちらは「特定の AI ランナー（provider）に DevRelay が導入・同期できる追加能力
// （kind）」を指す（例: provider=claude, kind=plugin）。'scoped-clear' 同様
// 'capability-sync' を AgentCapability に追加したのは、この節の Capability 配布に
// 対応済みかどうかを Server が判別するため（Web の「未同期」表示の根拠）。
// v1 で有効な組み合わせは provider=claude / kind=plugin のみ。Server・共通層は
// 未知の provider/kind を受けても Agent を落とさず failed に記録する。
// -----------------------------------------------------------------------------

/** Claude adapter が使う設定（v1 で唯一実装される provider） */
export interface CapabilityClaudeProviderConfig {
  /** `claude plugin marketplace add` で登録する索引名（`marketplace list` の name と一致させる） */
  marketplaceName: string;
  /** マーケットプレイスの取得元（`owner/repo` 形式の GitHub リポジトリ） */
  marketplaceSource: string;
}

/**
 * 配布対象の論理宣言（provider/kind を必ず明示。将来 providers.codex を追加できる）。
 *
 * サイクル P3-C（T4）: `providers.devin`（`CapabilityDevinProviderConfig`、サイクル P3-B で @deprecated
 * 化していた型）を削除した。DB に残りうる旧値は SQL で 0 rows を確認済み。旧 `items[].provider==='devin'`
 * （legacy items）は本削除の影響を受けず、引き続き Agent 側 `normalizeCapabilityItems()` が読み替えて吸収する。
 */
export interface CapabilityConfig {
  providers: {
    claude?: CapabilityClaudeProviderConfig;
  };
  items: Array<{
    provider: string;
    kind: string;
    /** bare 名（例: 'unity'）。マーケットプレイス修飾子は adapter 側で付与する */
    id: string;
  }>;
}

/** provider/kind 1 組ぶんの reconcile 結果 */
export interface CapabilityResult {
  provider: string;
  kind: string;
  /** 例: `claude --version` の出力。取得できない場合は null */
  runtimeVersion: string | null;
  installed: string[];
  updated: string[];
  present: string[];
  failed: Array<{ id: string; reason: string }>;
  /** 索引外の ID（宣言はされたが devrelay 索引に無いため無視した） */
  notAllowed: string[];
  /**
   * 撤去した管理下 ID（サイクルP3-A、承認ノート #1）。
   * P1.3 の「`CapabilityResult` は凍結、導出は純関数で」原則に対する初の例外。
   * `updated[]` へ相乗りさせると UI が誤表示するため独立フィールドとして追加した。
   * **純加算**: 非空のときだけキーを生やす（既存の `deepEqual` アサーションを壊さないため）。
   */
  removed?: string[];
}

/** Agent → Server: Capability 同期の結果報告 */
export interface AgentCapabilitySyncPayload {
  machineId: string;
  status: 'done' | 'error' | 'skipped';
  results: CapabilityResult[];
  durationMs: number;
  trigger: 'connect' | 'config' | 'idle' | 'manual' | 'prelaunch';
}

// -----------------------------------------------------------------------------
// Machine & Project
// -----------------------------------------------------------------------------

export interface Machine {
  id: string;
  name: string;
  displayName?: string | null;  // ユーザーが設定した表示名（ホスト名エイリアスから自動計算）
  status: 'online' | 'offline';
  lastSeen: Date;
  projects: Project[];
}

export interface Project {
  name: string;
  path: string;
  defaultAi: AiTool;
  lastUsed?: Date;
}

export type AiTool = 'claude' | 'gemini' | 'codex' | 'aider' | 'devin' | 'opencode';

/** AI API プロバイダー（API キー管理・機能別プロバイダー選択で使用） */
export type AiProvider = 'openai' | 'anthropic' | 'gemini' | 'none';

// Agreement ステータス
// 'latest' = 最新版あり, 'outdated' = 旧版あり（更新推奨）, 'none' = なし
export type AgreementStatus = 'latest' | 'outdated' | 'none';

// -----------------------------------------------------------------------------
// Proxy Configuration
// -----------------------------------------------------------------------------

export interface ProxyConfig {
  url: string;          // Proxy URL (http://, https://, socks4://, socks5://)
  username?: string;    // Optional: username for authentication
  password?: string;    // Optional: password for authentication
  /**
   * プロキシをバイパスするホスト（`NO_PROXY` 記法。`proxy-bypass.ts` 参照）。
   *
   * 社内に DevRelay Server を置き、AI API だけ社内プロキシ経由で外に出す構成では、
   * ここに Server のホストを入れないと **Server への WebSocket 接続まで社内プロキシへ
   * 送られて接続できない**（社内プロキシは社内アドレスへ到達できないのが通常）。
   */
  noProxy?: string[];
}

// -----------------------------------------------------------------------------
// Session
// -----------------------------------------------------------------------------

export interface Session {
  id: string;
  machineId: string;
  machineName: string;
  projectName: string;
  projectPath: string;
  aiTool: AiTool;
  aiStatus: 'starting' | 'running' | 'stopped';
  participants: Participant[];
  startedAt: Date;
}

export interface Participant {
  userId: string;
  platform: Platform;
  chatId: string;
  joinedAt: Date;
}

export type Platform = 'discord' | 'telegram' | 'line' | 'slack' | 'web';

// -----------------------------------------------------------------------------
// Messages (WebSocket Protocol - Agent)
// -----------------------------------------------------------------------------

// Agent -> Server
export type AgentMessage =
  | { type: 'agent:connect'; payload: AgentConnectPayload }
  | { type: 'agent:disconnect'; payload: { machineId: string } }
  | { type: 'agent:projects'; payload: { machineId: string; projects: Project[] } }
  | { type: 'agent:ai:output'; payload: AiOutputPayload }
  | { type: 'agent:ai:status'; payload: AiStatusPayload }
  | { type: 'agent:session:restore'; payload: SessionRestorePayload }
  | { type: 'agent:storage:saved'; payload: StorageSavedPayload }
  | { type: 'agent:ping'; payload: AgentPingPayload }
  | { type: 'agent:history:dates'; payload: HistoryDatesPayload }
  | { type: 'agent:history:export'; payload: HistoryExportPayload }
  | { type: 'agent:ai:list'; payload: AiListResponsePayload }
  | { type: 'agent:ai:switched'; payload: AiSwitchedPayload }
  | { type: 'agent:session:aiTool'; payload: SessionAiToolPayload }
  | { type: 'agent:ai:cancelled'; payload: AiCancelledPayload }
  | { type: 'agent:config:ack'; payload: { machineId: string } }
  | { type: 'agent:version:info'; payload: AgentVersionInfoPayload }
  | { type: 'agent:update:status'; payload: AgentUpdateStatusPayload }
  | { type: 'agent:project:file:content'; payload: ProjectFileContentPayload }
  | { type: 'agent:tool:approval:request'; payload: ToolApprovalRequestPayload }
  | { type: 'agent:tool:approval:auto'; payload: ToolApprovalAutoPayload }
  | { type: 'agent:plan:content'; payload: PlanContentPayload }
  | { type: 'agent:scaffold:created'; payload: ScaffoldCreatedPayload }
  | { type: 'agent:screen:analyze'; payload: ScreenAnalyzeRequestPayload }
  | { type: 'agent:response:summarize'; payload: ResponseSummarizeRequestPayload }
  | { type: 'agent:claude:auth:status'; payload: ClaudeAuthStatusPayload }
  | { type: 'agent:claude:login:url'; payload: ClaudeLoginUrlPayload }
  | { type: 'agent:claude:login:result'; payload: ClaudeLoginResultPayload }
  | { type: 'agent:capability:sync'; payload: AgentCapabilitySyncPayload }
  | { type: 'agent:raw:result'; payload: RawResultPayload }
  | { type: 'agent:repo:auth:request'; payload: RepoAuthRequestPayload }
  | { type: 'agent:handover:applied'; payload: HandoverAppliedPayload }
  | { type: 'agent:task:ack'; payload: TaskAckPayload }
  | { type: 'agent:task:result'; payload: TaskResultPayload };

export interface SessionRestorePayload {
  machineId: string;
  projectPath: string;
  projectName: string;
  agreementStatus: AgreementStatus | boolean;  // Agreement の状態（後方互換性のため boolean も可）
}

export interface AgentPingPayload {
  machineId: string;
  timestamp: string;
}

export interface HistoryDatesPayload {
  machineId: string;
  projectPath: string;
  requestId: string;
  dates: string[];  // Array of dates in YYYY-MM-DD format
}

export interface HistoryExportPayload {
  machineId: string;
  projectPath: string;
  requestId: string;
  date: string;  // YYYY-MM-DD format
  zipContent: string;  // Base64 encoded ZIP file
  error?: string;  // Error message if export failed
}

/**
 * 管理コマンドの1項目
 * Agent の環境に応じたシェルコマンドを保持する
 */
export interface ManagementCommand {
  /** コマンドの種類 */
  type: 'logs' | 'stop' | 'restart' | 'status' | 'crontab' | 'auto-start-disable';
  /** 表示ラベル（例: 「ログ」「停止」） */
  label: string;
  /** 実行するコマンド文字列（マシン固有のパスを含む） */
  command: string;
}

/**
 * Agent の管理情報
 * OS・インストール方法に応じた管理コマンドの一覧を構造化して保持
 */
export interface ManagementInfo {
  /** OS 種別: linux, win32, darwin */
  os: string;
  /** インストール方式 */
  installType: 'systemd' | 'pm2' | 'nohup' | 'launchd' | 'windows-startup' | 'manual';
  /** 管理コマンド一覧 */
  commands: ManagementCommand[];
}

export interface AgentConnectPayload {
  machineId: string;
  machineName: string;
  token: string;
  projects: Project[];
  availableAiTools: AiTool[];
  /** Agent の管理コマンド情報（環境固有のパスを含む） */
  managementInfo?: ManagementInfo;
  /** Agent ローカルの検索パス（Server 側で参照用） */
  projectsDirs?: string[];
  /** プロトコルバージョン（未送信の旧 Agent は 0 として扱う） */
  protocolVersion?: number;
  /** スレッド管理 cycle2: この Agent が対応する機能一覧（未送信の旧 Agent は空扱い） */
  capabilities?: AgentCapability[];
  /** タスク（定期実行）: 再接続時点でこの Agent がまだ実行中のタスク実行 ID */
  runningTaskRunIds?: string[];
}

/** タスク（定期実行）: Server → Agent。承認なしの実行 1 回分（`server:task:run`） */
export interface TaskRunPayload {
  runId: string;
  /** 会話 ID（`task_<runId>`） */
  sessionId: string;
  projectPath: string;
  /** 送る指示文（結果行の指定はサーバーが付加済み） */
  prompt: string;
  /** 自動で許可するツール（Allowed Tools の書式）。空配列ならすべて拒否 */
  allowedTools: string[];
  /** Agent 側で打ち切るまでの時間（ms） */
  timeoutMs: number;
  model?: string;
}

/** タスク（定期実行）: Agent → Server。受け付けたかどうか（`agent:task:ack`） */
export interface TaskAckPayload {
  machineId: string;
  runId: string;
  accepted: boolean;
  /** 受け付けない理由 */
  reason?: string;
}

/** タスク（定期実行）: Agent → Server。実行の終了報告（`agent:task:result`） */
export interface TaskResultPayload {
  machineId: string;
  runId: string;
  sessionId: string;
  status: 'completed' | 'error' | 'forbidden_tool' | 'timeout';
  /** AI の最終返答（結果行の判定に使う。completed のときのみ） */
  finalText?: string;
  /** 会話に保存する本文（途中の発言を含む） */
  text?: string;
  errorMessage?: string;
  /** 拒否した許可外ツール名（status='forbidden_tool'） */
  forbiddenTool?: string;
  /** 実際に許可して使ったツール名 */
  toolsUsed?: string[];
  usageData?: AiUsageData;
}

export interface FileAttachment {
  filename: string;
  content: string; // base64 encoded
  mimeType: string;
  size: number;
}

/** Claude Code 実行時の使用量データ（result メッセージから取得してそのまま保存） */
export interface AiUsageData {
  /** per-request トークン情報: { input_tokens, output_tokens, cache_read_input_tokens, cache_creation_input_tokens } */
  usage?: Record<string, number>;
  /**
   * モデル別トークン: { "claude-opus-4-6": { contextWindow, input, output, cacheRead, cacheCreation, costUSD } }
   * 【2026-11-26 再訂正】旧コメント（料金可視化サイクル）は「ターン単位・メッセージ横断で単純合算してよい」
   * としていたが、これも誤り。正しくは**セッション（= Claude Code のレジューム単位の会話トランスクリプト）
   * 累計**で、単調増加する。前の訂正は単純なチャット往復（1 外部ターン = SDK 内部の応答 1 回）でしか
   * 検証しておらず、その場合はたまたま「累計の差分」と「そのターンの `usage.output_tokens`」が一致して
   * 「ターン単位に見えた」だけだった。ツール呼び出しを何度も挟む exec ターン（SDK 内部で複数回の
   * assistant 応答が走る）では `usage.output_tokens` が最後の内部ターンの分しか反映しないため、
   * 累計の差分の方がずっと大きくなることを実 DB で確認済み（`resolveMessageCost()` の JSDoc・
   * `doc/devlog/` 参照）。**単純合算せず**、1 ターンの実費は「このメッセージの累計 − 同一セッション内で
   * 直前の AI ターンの累計」で求める（`resolveMessageCost(usageData, previousUsageData)`）。
   */
  modelUsage?: Record<string, any>;
  /** 実行時間（ミリ秒） */
  durationMs?: number;
  /** 使用モデル名（modelUsage の最初のキーから取得。例: "claude-opus-4-6"） */
  model?: string;
  /**
   * このターンを実行した AI ツール（料金可視化サイクルで追加）。
   * `Session.aiTool` は `l` コマンドでセッション横断で上書きされる可変値のため、ツール切替後の
   * セッションでは過去ターンの実ツールを判別できない（例: devin セッションに旧 claude ターンが残る）。
   * ここに実行時点のツールを都度明示することで、将来のメッセージはこの値から正しく帰属できる。
   * optional のため旧 Agent（未設定）との後方互換は維持される。
   */
  tool?: AiTool;
  /**
   * Usage 累計補正サイクル（Devin のみ）: `usage` の求め方。
   * 'total' = ATIF の final_metrics そのまま / 'steps' = 今回ターンのステップ metrics 合計 /
   * 'delta' = 累計 − 前ターン終了時の累計。未設定 = 旧 Agent（'total' 相当）。
   * サーバーの `devin:cumulative-fix` で補正した行は 'delta-fixed'。
   */
  usageMode?: 'total' | 'steps' | 'delta' | 'delta-fixed';
  /** 'total' 以外のとき、補正前の累計値（final_metrics をそのままマップしたもの。監査・再計算用） */
  cumulativeUsage?: Record<string, number>;
  /** レートリミット情報（Agent SDK の rate_limit_event から取得） */
  rateLimits?: {
    fiveHour?: { utilization: number; resetsAt?: number; status: string };
    sevenDay?: { utilization: number; resetsAt?: number; status: string };
  };
}

export interface AiOutputPayload {
  machineId: string;
  sessionId: string;
  output: string;
  isComplete: boolean;
  files?: FileAttachment[];
  /** AI 実行の使用量データ（isComplete: true 時のみ） */
  usageData?: AiUsageData;
  /** exec モードで実行された場合 true（BuildLog 作成用） */
  isExec?: boolean;
  /** exec 実行時のプロンプト（BuildLog AI 要約のコンテキスト用） */
  execPrompt?: string;
  /**
   * core#336: このターンで使用/生成された AI ツール側のセッション ID（例: Claude SDK の session_id）。
   * plan→exec の明示 resume に使う。取得できない場合は省略する（既存挙動は変わらない）。
   */
  aiSessionId?: string;
  /** core#336: aiSessionId が属するツール種別（'claude' | 'devin' | 'codex' 等）。aiSessionId とセットで送る */
  aiTool?: string;
  /**
   * core#336: server から送られた turnId をそのままエコーバックする（Agent 側では解釈しない）。
   * サーバー側が plan ターン送信時の turnId と完了報告の turnId を突き合わせて対応付けに使う。
   */
  turnId?: string;
  /**
   * #377: AI 実行の終了理由。'success' | 'max_turns' | 'error' | 'aborted'。
   * 未指定（旧 agent）は 'success' 扱いとしてサーバー側で正規化する。
   */
  stopReason?: string;
}

export interface AiStatusPayload {
  machineId: string;
  sessionId: string;
  status: 'starting' | 'running' | 'stopped' | 'error';
  error?: string;
  agreementStatus?: AgreementStatus | boolean;  // Agreement の状態（後方互換性のため boolean も可）
  hasStorageContext?: boolean;  // Whether storage context exists for this project
}

// Server -> Agent
export type ServerToAgentMessage =
  | { type: 'server:connect:ack'; payload: ServerConnectAckPayload }
  | { type: 'server:task:run'; payload: TaskRunPayload }
  | { type: 'server:session:start'; payload: SessionStartPayload }
  | { type: 'server:session:end'; payload: { sessionId: string } }
  | { type: 'server:ai:prompt'; payload: AiPromptPayload }
  | { type: 'server:conversation:clear'; payload: {
      sessionId: string;
      projectPath: string;
      /**
       * スレッド管理 cycle2: 指定時は `.devrelay/sessions/<agentScopeId>/` 配下だけをクリアする。
       * 未指定（従来どおり）は `.devrelay/` 直下（既定スレッド）をクリアする。
       * 'scoped-clear' capability を申告していない Agent はこのフィールドを無視して従来動作になる
       * （server 側は capability 未申告の Agent には scoped スレッドの `x` 自体を送らない）。
       */
      agentScopeId?: string;
    } }
  | { type: 'server:conversation:exec'; payload: ConversationExecPayload }
  | { type: 'server:workstate:save'; payload: WorkStateSavePayload }
  | { type: 'server:agreement:apply'; payload: AgreementApplyPayload }
  | { type: 'server:session:restored'; payload: SessionRestoredPayload }
  | { type: 'server:storage:save'; payload: StorageSavePayload }
  | { type: 'server:storage:clear'; payload: StorageClearPayload }
  | { type: 'server:pong'; payload: ServerPongPayload }
  | { type: 'server:history:dates'; payload: HistoryDatesRequestPayload }
  | { type: 'server:history:export'; payload: HistoryExportRequestPayload }
  | { type: 'server:ai:list'; payload: AiListPayload }
  | { type: 'server:ai:switch'; payload: AiSwitchPayload }
  | { type: 'server:ai:cancel'; payload: AiCancelPayload }
  | { type: 'server:config:update'; payload: ServerConfigUpdatePayload }
  | { type: 'server:agent:version-check'; payload: {} }
  | { type: 'server:agent:update'; payload: {} }
  | { type: 'server:doc:sync'; payload: DocSyncPayload }
  | { type: 'server:doc:delete'; payload: DocDeletePayload }
  | { type: 'server:project:file:read'; payload: ProjectFileReadPayload }
  | { type: 'server:tool:approval:response'; payload: ToolApprovalResponsePayload }
  | { type: 'server:plan:latest'; payload: PlanLatestRequestPayload }
  | { type: 'server:agent:restart'; payload: {} }
  | { type: 'server:scaffold:create'; payload: ScaffoldCreatePayload }
  | { type: 'server:screen:analyzed'; payload: ScreenAnalyzeResponsePayload }
  | { type: 'server:response:summarized'; payload: ResponseSummarizeResponsePayload }
  | { type: 'server:claude:login:start'; payload: ClaudeLoginStartPayload }
  | { type: 'server:claude:login:code'; payload: ClaudeLoginCodePayload }
  | { type: 'server:claude:login:cancel'; payload: ClaudeLoginCancelPayload }
  | { type: 'server:capability:sync'; payload: { trigger?: 'idle' | 'manual' } }
  | { type: 'server:raw:prompt'; payload: RawPromptPayload }
  | { type: 'server:repo:auth'; payload: RepoAuthResponsePayload }
  | { type: 'server:handover:apply'; payload: HandoverApplyPayload }
  | { type: 'server:restarting'; payload: ServerRestartingPayload };

/**
 * サーバー再起動の予告（再起動資産性サイクル、2026-11-25）。
 * サーバーがまだ正常稼働しているうち（停止信号を受ける前）に送る best-effort な予告で、
 * Agent はこれを受けて次の再接続を早める（バックオフをリセットし、初回待ちを短くする）。
 * 届かなくても実害はない（Agent の既存の無期限リトライが代わりに復帰させる）ため、
 * 新しい capability は設けない（未対応の旧 Agent は単に無視する）。
 */
export interface ServerRestartingPayload {
  /** 予告からプロセス終了までのおおよその待ち時間（ms）。Agent 側の表示用（UI は持たないため現状未使用） */
  noticeMs: number;
}

/**
 * スレッド引継ぎ（`n` コマンド）: 引継ぎ書を `<projectPath>/doc/handover/` に置き、
 * 引継ぎ先スレッドの scope dir に「使用中の引継ぎ」ポインタ（handover.json）を書く。
 *
 * ファイル名（全桁のスレッド ID、要約は入れない）:
 * - 未使用: `<stamp>_<sourceSessionId>.md`
 * - 使用中: `<stamp>_<sourceSessionId>_<targetSessionId>.md`
 *
 * `'thread-handover'` capability を申告した Agent にのみ送る。同じ payload を 2 回受けても結果は同じ（冪等）。
 */
export interface HandoverApplyPayload {
  requestId: string;
  projectPath: string;
  /** 引継ぎ元スレッド（= 引継ぎ書を書いたスレッド）の Session.id */
  sourceSessionId: string;
  /**
   * 引継ぎ先スレッド（= `n 1` を打ったスレッド）の Session.id。
   * 省略時は「元スレッドで `n make` した引継ぎ書を未使用ファイルとして保存する」だけ
   * （ポインタは書かない。`'thread-handover-make'` capability を申告した Agent のみ対応）。
   */
  targetSessionId?: string;
  /** 引継ぎ先スレッドの agentScopeId（null の旧スレッドは未指定 = `.devrelay/` 直下） */
  targetAgentScopeId?: string;
  /** 引継ぎ書の作成日時（`YYYYMMDD_HHmmss`、サーバーがローカル時刻で採番） */
  stamp: string;
  /** 引継ぎ書の本文（Markdown） */
  content: string;
  /** 差し替え前に使っていた引継ぎ（あれば未使用名に戻す／削除する） */
  previous?: { sourceSessionId: string; stamp: string };
}

/** `server:handover:apply` の結果 */
export interface HandoverAppliedPayload {
  machineId: string;
  requestId: string;
  ok: boolean;
  /** 書き込んだ使用中ファイル名（`doc/handover/` からの相対） */
  fileName?: string;
  error?: string;
}

/**
 * 読取PATのサーバー配布サイクル: Agent が自分の origin URL（`.git/config` の `remote.origin.url`）を
 * 添えてサーバーに読取PATを要求する（要求ドリブン＝PAT が不要な機体は一度もこの型を送らない）。
 */
export interface RepoAuthRequestPayload {
  requestId: string;
  /** Agent 自身が `git remote get-url origin` で読んだ値（秘密は含まない） */
  originUrl: string;
}

/**
 * 読取PATのサーバー配布サイクル: `agent:repo:auth:request` への応答。
 *
 * **`authHeader` は秘密情報**（`Authorization: Basic <base64(x-access-token:PAT)>` 形式）。
 * ログ・DB・WebUI には絶対に出さないこと（サーバー側は `console.*` に出さず machineId のみ記録、
 * Agent 側は `.git/config` への書き込み以外に一切出力しない）。
 * サーバー env（`DEVRELAY_AGENT_REPO_TOKEN`）未設定時・リクエストした `originUrl` が配布対象の
 * `repoUrl` と一致しない場合は `repoUrl`/`authHeader` ともに `null`。
 */
export interface RepoAuthResponsePayload {
  requestId: string;
  repoUrl: string | null;
  authHeader: string | null;
}

export interface HistoryDatesRequestPayload {
  projectPath: string;
  requestId: string;
}

export interface HistoryExportRequestPayload {
  projectPath: string;
  requestId: string;
  date: string;  // YYYY-MM-DD format
}

export interface ServerConnectAckPayload {
  success: boolean;
  machineId?: string;  // DB machine ID (only on success)
  error?: string;
  projectsDirs?: string[] | null;  // Server 管理のプロジェクト検索パス（null = ローカル設定を使用）
  allowedTools?: string[] | null;  // プランモード許可ツール（null = デフォルト使用）
  /** true の場合、Agent の更新が必要（プロトコルバージョン不足で接続拒否） */
  updateRequired?: boolean;
  /** サーバーが要求する最小プロトコルバージョン */
  minProtocolVersion?: number;
  /** 全ツール自動許可モード（Agent の exec モードで承認をスキップ） */
  skipPermissions?: boolean;
  /** AskUserQuestion 無効化（SDK disallowedTools で除去） */
  disableAsk?: boolean;
  /** サイクルP1: Capability 配布設定（null = 未設定 = 機能OFF。未対応の旧 Agent はこのフィールドを無視する） */
  capabilityConfig?: CapabilityConfig | null;
}

/** Server → Agent: 設定更新の配信（リアルタイム） */
export interface ServerConfigUpdatePayload {
  projectsDirs?: string[] | null;  // プロジェクト検索パスの更新（null = ローカル設定に戻す）
  allowedTools?: string[] | null;  // プランモード許可ツールの更新（null = デフォルトに戻す）
  skipPermissions?: boolean;  // 全ツール自動許可モードの更新
  disableAsk?: boolean;  // AskUserQuestion 無効化の更新
  /** サイクルP1: Capability 配布設定の更新（null = 機能OFFに戻す。未対応の旧 Agent はこのフィールドを無視する） */
  capabilityConfig?: CapabilityConfig | null;
}

/** ドキュメント同期ペイロード（サーバー → Agent、ファイル追加） */
export interface DocSyncPayload {
  filename: string;
  content: string;  // base64 エンコード
  mimeType: string;
}

/** ドキュメント削除ペイロード（サーバー → Agent） */
export interface DocDeletePayload {
  filename: string;
}

/** Server → Agent: プロジェクト内ファイル読み取り要求 */
export interface ProjectFileReadPayload {
  projectPath: string;
  filePath: string;      // 相対パス（例: "doc/issues.md"）
  requestId: string;
}

/** Agent → Server: プロジェクト内ファイル読み取り結果 */
export interface ProjectFileContentPayload {
  machineId: string;
  requestId: string;
  content: string | null;  // ファイル内容（null = 未存在）
  error?: string;
}

/** Server → Agent: 最新プランファイル読み取り要求 */
export interface PlanLatestRequestPayload {
  requestId: string;
  /** #375: 対象プロジェクトの絶対パス。指定時は .devrelay/plans/ を最優先で探す。
   *  未指定（旧サーバー）のときは従来どおり ~/.claude/plans/ のみを見る。 */
  projectPath?: string;
}

/** Agent → Server: プランファイル内容 */
export interface PlanContentPayload {
  machineId: string;
  requestId: string;
  filename: string | null;   // ファイル名（null = プランなし）
  content: string | null;    // ファイル内容
  error?: string;
}

export interface ServerPongPayload {
  timestamp: string;
}

export interface ConversationExecPayload {
  sessionId: string;
  projectPath: string;
  userId: string;
  /** exec コマンドに付加されたカスタムプロンプト（例: "exec, コミットして"） */
  prompt?: string;
  /** exec 開始時に最新の skipPermissions を同期（config:update 配信失敗のフォールバック） */
  skipPermissions?: boolean;
  /** exec 開始時に最新の disableAsk を同期（config:update 配信失敗のフォールバック） */
  disableAsk?: boolean;
  /** 端末インタフェースモード（PTY 経由で claude --continue 起動、Project 単位） */
  terminalMode?: boolean;
  /** サイクルSB-1b: Sandbox 実行対象かどうか（Project.sandboxEnabled をサーバーが転送、Project 単位） */
  sandboxEnabled?: boolean;
  /** Claude SDK モデル指定（例: 'sonnet', 'opus', 'haiku'） */
  model?: string;
  /**
   * #307: DB の Session.aiTool を Agent に伝搬する。
   * Agent 再起動等で sessionInfoMap が消えている場合、この値が無いと
   * Agent はハードコードされたデフォルト（'claude'）にフォールバックしてしまう。
   */
  aiTool?: AiTool;
  /**
   * w コマンド（ドキュメント更新 + git commit/push）フラグ（#312）。
   * Codex の workspace-write サンドボックスは .git を read-only にし commit が失敗するため、
   * true の場合 Agent 側で Codex の sandbox_mode を danger-full-access に切り替える。
   */
  isWCommand?: boolean;
  /** #316: チャット表示言語。Agent 側の進捗表示・AI へ渡すプロンプトの言語選択に使う */
  language?: Language;
  /**
   * #332: plan モードの権限ポリシー。forceNewSession（resume 抑止）とは独立の概念。
   * - 'interactive'（既定・未指定時）: Machine.skipPermissions に従う（従来挙動）
   * - 'strictReadonly': plan モードで allowedTools 外のツールを聞かずに deny する
   * - 'skip': 全許可（将来用。現状どこからも送信しない）
   * enum ではなく string（Agent 側の後方互換のため、未知の値は 'interactive' 相当にフォールバック）
   */
  permissionPolicy?: string;
  /**
   * core#336: 会話セッションのスコープ ID。未指定はプロジェクト単位（従来 = 対話経路）。
   * 指定時、Agent は `<projectPath>/.devrelay/sessions/<agentScopeId>/` 配下の状態ファイルを使う。
   * 現時点では MCP submissionId と同値だが、契約上は独立の識別子として扱う（Agent は submissionId を直接キーにしない）。
   */
  agentScopeId?: string;
  /**
   * core#336: exec 時に resume する AI ツール側のセッション ID。指定時は forceNewSession より優先し、
   * Agent はスコープ内保存済み ID を参照しない（plan→exec の明示 resume）。
   */
  resumeSessionId?: string;
  /** core#336: サーバーが plan/exec 送信時に採番する correlation ID。Agent は完了報告にそのまま返す */
  turnId?: string;
}

export interface SessionRestoredPayload {
  sessionId: string;
  projectPath: string;
  chatId: string;
  platform: string;
}

export interface WorkStateSavePayload {
  sessionId: string;
  projectPath: string;
  workState: WorkState;
}

export interface AgreementApplyPayload {
  sessionId: string;
  projectPath: string;
  userId: string;
  /** Server から配信される Agreement 適用プロンプト（Agent のローカルテンプレートより優先） */
  agreementPrompt?: string;
}

export interface StorageSavePayload {
  sessionId: string;
  projectPath: string;
  content: string;
}

export interface StorageClearPayload {
  sessionId: string;
  projectPath: string;
}

export interface StorageSavedPayload {
  machineId: string;
  sessionId: string;
  projectPath: string;
  contentLength: number;
}

export interface SessionStartPayload {
  sessionId: string;
  projectName: string;
  projectPath: string;
  aiTool: AiTool;
  /** core#336: 会話セッションのスコープ ID。ConversationExecPayload.agentScopeId の JSDoc を参照 */
  agentScopeId?: string;
  /**
   * 案C′ サイクルC1: 一時セッションの状態ポリシー。未指定 = 従来挙動。詳細は `EphemeralStatePolicy` の JSDoc参照。
   * 'cross-ask-resume' capability を申告していない Agent はこのフィールドを無視して従来動作になる。
   */
  statePolicy?: EphemeralStatePolicy;
  /**
   * 共用調査モードサイクル（2026-12-05）: クロスユーザー ask で Bash を許可する場合、所有者が
   * 明示列挙したコマンドルール（`UserSettings.allowedTools` と同じ `Bash(cmd *)` 形式の文字列配列）。
   * `statePolicy` とは意図的に別フィールド（1つのフラグに複数の意味を載せない。`session-scope.ts` の
   * `crossAskScope`/`refuseUnsafeAiTool` 分離と同じ理由）。未指定 = 従来どおり Bash は一切開かない。
   */
  crossAskBashAllow?: string[];
}

// AI ツール切り替え関連
export interface AiListPayload {
  sessionId: string;
  requestId: string;
}

export interface AiListResponsePayload {
  machineId: string;
  sessionId: string;
  requestId: string;
  available: AiTool[];
  defaultTool: AiTool;
  currentTool: AiTool;
}

export interface AiSwitchPayload {
  sessionId: string;
  aiTool: AiTool;
}

/** Server → Agent: AI プロセスのキャンセル要求 */
export interface AiCancelPayload {
  sessionId: string;
}

/** Agent → Server: AI プロセスのキャンセル完了通知 */
export interface AiCancelledPayload {
  machineId: string;
  sessionId: string;
  /** #355: `cancelAiSession()` の実際の戻り値。true=実際に停止できた、false=対象プロセスが
   *  見つからず停止できなかった（Claude SDK 経路で abortController が未登録だった等）。
   *  未指定（旧 Agent）は従来どおり成功扱い（fail-open、後方互換のため）。 */
  cancelled?: boolean;
}

/** Agent → Server: バージョン情報の応答 */
export interface AgentVersionInfoPayload {
  machineId: string;
  localCommit: string;
  localDate: string;
  remoteCommit: string;
  remoteDate: string;
  hasUpdate: boolean;
  /** 開発リポジトリから実行中の場合 true */
  isDevRepo?: boolean;
  /** 実行中エントリファイル（process.argv[1]）の最終更新時刻（ISO文字列）。ビルド鮮度判定用（#256） */
  runningCodeMtime?: string;
  /** 実行中コードがローカルコミットより古い（再ビルド漏れの可能性）(#256) */
  runningCodeStale?: boolean;
  /**
   * サイクル3.1: Agent が自己把握している実行中 AI ターン数（`sendPromptToAi()` の in-flight カウンタ）。
   * 省略時（旧 Agent）はサーバー側の台帳・既存 2 判定のみで busy を判定する（fail-open、非退行）。
   */
  activeAiTurns?: number;
  error?: string;
}

/** Agent → Server: 更新処理の進捗・結果 */
export interface AgentUpdateStatusPayload {
  machineId: string;
  /**
   * サイクル3.1: `'deferred'` を追加。実行中 AI ターンがあるため Agent 側で更新を保留したことを示す
   * （D2。旧 Agent は送らない。サーバー側は未知 status を受けても attempts を増やさず warn ログのみ）。
   */
  status: 'started' | 'error' | 'deferred';
  error?: string;
  /** `status === 'deferred'` のときの保留理由（実行中 AI ターン数） */
  activeAiTurns?: number;
}

/**
 * Claude ログイン切れ検知の通知（リモート再ログイン中継 Phase1）。
 * `claude auth status` 相当のヘルスチェック結果を Agent が定期送信する。
 * 状態が変化したときだけ送る想定（毎回送るとノイズになるため）。
 */
export interface ClaudeAuthStatusPayload {
  machineId: string;
  /** true=ログイン済み / false=切れている / undefined=判定不能（誤検知防止のため通知しない用途） */
  ok: boolean;
  account?: string;
  /**
   * #338 続き（`login` コマンド、BUG A 対策）: この報告がどの経路から来たかを示す。
   * サーバー側 claude-auth-precedence.ts の優先度判定に使う。省略時（旧 Agent）は
   * 'undefined' として扱い、従来どおり ok の値をそのまま採用する（fail-open、非退行）。
   * - 'runtime': ai-runner.ts が実際の AI ターンの成否から検知（最も信頼できる）
   * - 'poll': 15分間隔の `claude auth status --json` ポーリング（資格情報の有無しか見ていない弱い根拠）
   * - 'login': `login` コマンドによる再ログインフローの結果（成功時のみ送信）
   */
  source?: 'runtime' | 'poll' | 'login';
}

/**
 * Agent → Server: `login` フロー開始時に取得した OAuth 認証 URL の中継。
 * `manualUrl` のみを保持する（`automaticUrl` はリモート機の localhost を指すため
 * Agent 側で意図的に破棄し、このペイロードにも含めない。§3.3 参照）。
 */
export interface ClaudeLoginUrlPayload {
  machineId: string;
  requestId: string;
  manualUrl: string;
}

/** Agent → Server: `login` フローの最終結果（成功/失敗） */
export interface ClaudeLoginResultPayload {
  machineId: string;
  requestId: string;
  ok: boolean;
  /** 成功時のアカウント表示用文字列（例: "you@example.com / Max"） */
  account?: string;
  error?: string;
}

/** Server → Agent: `login` フロー開始要求 */
export interface ClaudeLoginStartPayload {
  requestId: string;
}

/** Server → Agent: `login <code#state>` で投入された認可コードの中継 */
export interface ClaudeLoginCodePayload {
  requestId: string;
  authorizationCode: string;
  state: string;
}

/** Server → Agent: `login cancel` によるフロー中断要求 */
export interface ClaudeLoginCancelPayload {
  requestId: string;
}

export interface AiSwitchedPayload {
  machineId: string;
  sessionId: string;
  aiTool: AiTool;
  success: boolean;
  error?: string;
}

export interface SessionAiToolPayload {
  machineId: string;
  sessionId: string;
  aiTool: AiTool;
}

// Missed messages (messages between last mention and current mention)
export interface MissedMessage {
  role: 'user' | 'assistant';
  content: string;
  timestamp: Date;
}

export interface AiPromptPayload {
  sessionId: string;
  prompt: string;
  userId: string;
  files?: FileAttachment[];
  missedMessages?: MissedMessage[];
  /** Agent 再起動時の自動セッション初期化用（server:session:start を受け取れなかった場合のフォールバック） */
  projectPath?: string;
  aiTool?: AiTool;
  /** 端末インタフェースモード（Project.terminalMode をサーバーが転送、Project 単位の設定） */
  terminalMode?: boolean;
  /** サイクルSB-1b: Sandbox 実行対象かどうか（Project.sandboxEnabled をサーバーが転送、Project 単位の設定） */
  sandboxEnabled?: boolean;
  /** MCP 経由の新規 submit: 前回セッションの JSONL 注入・resume をスキップ */
  forceNewSession?: boolean;
  /** Claude SDK モデル指定（例: 'sonnet', 'opus', 'haiku'）。省略時は SDK デフォルト */
  model?: string;
  /** #316: チャット表示言語。Agent 側の進捗表示・AI へ渡すプロンプトの言語選択に使う */
  language?: Language;
  /**
   * #332: plan モードの権限ポリシー。詳細は ConversationExecPayload.permissionPolicy の JSDoc を参照。
   * MCP submit_instruction は 'strictReadonly' を送る。チャット/exec 経路は 'interactive' を明示送信する。
   */
  permissionPolicy?: string;
  /** core#336: 会話セッションのスコープ ID。ConversationExecPayload.agentScopeId の JSDoc を参照 */
  agentScopeId?: string;
  /** core#336: resume する AI ツール側のセッション ID。ConversationExecPayload.resumeSessionId の JSDoc を参照 */
  resumeSessionId?: string;
  /** core#336: correlation ID。ConversationExecPayload.turnId の JSDoc を参照 */
  turnId?: string;
  /**
   * スレッド引継ぎ（`n`）: 引継ぎ書を書かせる裏ターン。true のとき Agent は
   * `.devrelay-output/` を消さない（他スレッドの成果物を巻き込まないため）・引継ぎブロックを注入しない。
   */
  handoverTurn?: boolean;
  /**
   * 案C′ サイクルC1: 一時セッションの状態ポリシー。SessionStartPayload.statePolicy と同じ意味。
   * `server:session:start` と `server:ai:prompt` の両方に載せるが、片方欠落でも整合するよう
   * Agent 側は `payload.statePolicy ?? sessionInfo.statePolicy` で解決する。
   */
  statePolicy?: EphemeralStatePolicy;
  /** 共用調査モードサイクル（2026-12-05）: SessionStartPayload.crossAskBashAllow と同じ意味。
   *  `server:session:start`/`server:ai:prompt` の両方に載せ、片方欠落でも
   *  `payload.crossAskBashAllow ?? sessionInfo.crossAskBashAllow` で解決する。 */
  crossAskBashAllow?: string[];
}

// -----------------------------------------------------------------------------
// raw-completion（ゲーム席用の素の completion API、`POST /api/agent/raw-completion`）
//
// `AiPromptPayload`（対話セッション用）とは完全に分離した専用チャネル。既存の
// `handleAiPrompt` / `sendPromptToAgent` / `handleAiOutput` を一切経由しない構造的バイパスで、
// `archiveWorkState()` / `loadStorageContext()` / `saveConversation` / `clearOutputDir` といった
// 対話セッション向けの副作用（対象プロジェクトの pending work state 消費・system prompt 完全置換
// 契約の汚染など）を踏まない設計にするための独立したメッセージ型（実装プラン D2 参照）。
// `AiPromptPayload` はこの型のために一切変更していない（不正 payload で対話セッションを
// system prompt 置換モードへ倒せないようにするため）。
// -----------------------------------------------------------------------------

/**
 * raw-completion がリクエストで受け付ける思考量（Claude SDK `Options.effort` / Codex
 * `-c model_reasoning_effort=` へそのまま渡す）。SDK の `EffortLevel`（`sdk.d.ts`）と同一の 5 値。
 * `thinking`/`maxThinkingTokens`（deprecated）は使わない — effort 1本に統一する設計判断
 * （`rules/project.md` の raw-completion 節参照）。
 */
export type RawEffort = 'low' | 'medium' | 'high' | 'xhigh' | 'max';

/** `RawEffort` として許可する値の一覧（サーバー側検証・Agent 側テストへ注入する単一情報源） */
export const RAW_EFFORTS: readonly RawEffort[] = ['low', 'medium', 'high', 'xhigh', 'max'];

/**
 * raw-completion の Server → Agent プロンプト送信ペイロード。
 * `sessionId` は `raw_` プレフィックス固定（`apps/server/src/services/raw-completion-guard.ts` の
 * `buildRawSessionId` で生成）。
 */
export interface RawPromptPayload {
  /** この送受信ペアを対応付ける correlation ID（Agent は解釈せず `agent:raw:result` でそのままエコーバックする） */
  requestId: string;
  /** raw-completion セッション ID（`raw_` プレフィックス固定） */
  sessionId: string;
  /** 対象プロジェクトの絶対パス（SDK query() の cwd） */
  projectPath: string;
  /** system prompt（完全置換。DevRelay の前置き・Agreement 文言・プランモード指示を一切付与しない） */
  system: string;
  /** user prompt（完全置換。composeRawPrompt() は恒等関数のため実質そのまま SDK へ渡る） */
  prompt: string;
  /** Claude SDK モデル指定。省略時は SDK デフォルト */
  model?: string;
  /**
   * Phase 2: 使用する AI（省略時 `'claude'`、旧サーバーとの後方互換のため optional）。
   * `'codex'` の場合、Agent は `raw-codex-mode.ts`/`raw-codex-runner.ts` 経由で `codex exec` を実行する
   * （`connection.ts` の `handleRawPrompt` が分岐。`ai-runner.ts` は 0 行変更）。
   */
  ai?: 'claude' | 'codex';
  /**
   * 思考量（省略時は何も指定しない＝従来どおりの挙動）。`ai==='claude'` なら SDK
   * `Options.effort` へ、`ai==='codex'` なら `-c model_reasoning_effort="<値>"` へそのまま渡る。
   * 未対応の旧 Agent は capability `raw-completion-effort` 未申告としてサーバー側で弾かれるため、
   * この値が Agent に届く時点で対応済みであることが保証されている。
   */
  effort?: RawEffort;
  /**
   * Agent 側のタイムアウト予算（ミリ秒）。Server 側の `timeoutS` より短く設定し
   * （実装プランの「timeout の歪み」対策、目安 90%）、Agent の `finally` 応答が
   * Server 側 timeout より先に確定するようにする。
   */
  timeoutMs: number;
}

/**
 * raw-completion の Agent → Server 結果報告ペイロード。`RawPromptPayload` の対。
 */
export interface RawResultPayload {
  /** `RawPromptPayload.requestId` のエコーバック */
  requestId: string;
  /** raw-completion セッション ID（`RawPromptPayload.sessionId` のエコーバック） */
  sessionId: string;
  /** true: 正常応答（`text` に本文）。false: SDK 実行自体が失敗（`errorMessage` を参照） */
  ok: boolean;
  /**
   * @deprecated 旧サーバー（Phase 1.1 より前）との後方互換のためだけに残す別名。
   * 新 Agent は `text` と同値を載せる。サーバー側は `text ?? output` の順で解決すること。
   */
  output?: string;
  /**
   * AI の応答本文（連結済み）。Phase 1.1 より前の Agent（`u` 未実行）はこのフィールドを送らない。
   * `undefined` であること自体が「Agent が `u` 未実行（旧バージョン）」の検知シグナルになる。
   */
  text?: string;
  /** 使用量データ（DB の `Message.usageData` に保存） */
  usageData?: AiUsageData;
  /**
   * 終了理由。'success' | 'max_turns' | 'error' | 'aborted' | 'timeout' 等。
   * 無言の切り詰めを検知可能にするため必ず設定する（#325 静かなフォールバック禁止の踏襲）。
   */
  stopReason?: string;
  /** `ok: false` 時のエラーメッセージ */
  errorMessage?: string;
  /**
   * `canUseTool`（D1 第3層・無条件 deny）が実際に deny したツール名（重複除去済み）。
   * 空配列 = deny 発生なし（`tools:[]` 等の前段防御が効いている正常状態）。
   * `undefined` = Phase 1.1 より前の Agent（この報告機能自体が無い）。
   */
  deniedTools?: string[];
  /** SDK 実測の実行時間（ミリ秒）。ルート側で計測する `latencyMs`（クライアント体感値）とは別軸 */
  agentDurationMs?: number;
}

// -----------------------------------------------------------------------------
// Commands (User -> Server via Platform)
// -----------------------------------------------------------------------------

export type UserCommand =
  | { type: 'machine:list' }
  | { type: 'machine:connect'; machineName: string }
  | { type: 'project:list' }
  | { type: 'project:connect'; projectName: string }
  // プロジェクト AI 選択サイクル（2026-12-06、追補 2026-12-07）: scope='thread' は `a!` 経由
  // （このスレッドだけ選択）、scope='project' は `a` 経由（プロジェクトの既定も書き換える）。
  // どちらもコマンド自身が持つ scope を lastListType より優先する（`a!` の後に `a <番号>` の
  // 短縮形を使っても、直前の `a!` が残した lastListType='ai:thread' に引きずられないようにするため）。
  // 省略時（裸の番号 `1` 等）のみ lastListType にフォールバックする
  | { type: 'select'; number: number; scope?: 'project' | 'thread' }
  | { type: 'status' }
  | { type: 'recent' }
  | { type: 'review' }  // Team のレビュアーへ一度だけ ask し、元の AI に再考させる
  | { type: 'continue' }  // 前回の接続先に再接続
  | { type: 'clear' }     // 会話履歴をクリア
  // プラン実行（会話履歴リセットポイント）。prompt 付きで直接指示も可
  // #334: promptOrigin は prompt の由来。'human' = チャット `e,<指示>` 等の人間入力（長さ検証・fence 対象）、
  // 'system' = `w` コマンド等 DevRelay 自身が生成した固定プロンプト（検証・fence の対象外）。
  // prompt が未指定（素の e/exec）の場合は promptOrigin も未指定でよい。
  | { type: 'exec'; prompt?: string; promptOrigin?: string }
  | { type: 'link' }      // プラットフォームリンクコード生成
  | { type: 'agreement' } // DevRelay Agreement を CLAUDE.md に追加
  | { type: 'session' }   // 現在のセッション情報を表示
  | { type: 'log'; count?: number }
  | { type: 'summary'; period?: string }
  | { type: 'build' }     // ビルドログ表示
  | { type: 'quit' }
  | { type: 'help' }
  // プロジェクト AI 選択サイクル（2026-12-06）: scope='thread' は `a!` 経由（このスレッドだけ）。
  // 省略時 = 'project'（`a` 経由。プロジェクトの既定 AI も変更する）
  | { type: 'ai:list'; scope?: 'thread' }   // AI ツール一覧
  | { type: 'handover:make' }                  // スレッド引継ぎ: 今のスレッドの引継ぎ書を作る（`n make`、元スレッドで）
  | { type: 'handover:list' }                  // スレッド引継ぎ: 作成済み引継ぎ書の一覧（`n`、新スレッドで）
  | { type: 'handover:pick'; number: number }  // スレッド引継ぎ: 候補を選んで引継ぐ（`n 1`）
  // プロジェクト AI 選択サイクル（2026-12-06）: scope='thread' は `a!` 経由（Session.aiTool のみ変更、
  // Project.defaultAi は変更しない）。省略時 = 'project'（`a` 経由。従来どおり両方変更する）
  | { type: 'ai:switch'; tool: AiTool; scope?: 'thread' }
  // AI モデル一覧（#309: tool 省略時は現在セッションのツール）。scope='thread' は `l!`
  | { type: 'model:list'; tool?: ModelSelectableAiTool; scope?: 'thread' }
  // 個人設定のモデル変更（#309。`l me:…`）。legacy=true は `me:` 無しの旧書式（`l plan:haiku` 等）
  | { type: 'model:set'; target: 'both' | 'plan' | 'exec'; model: string; tool?: ModelSelectableAiTool; legacy?: boolean }
  // プロジェクトモデル固定サイクル（2026-12-07）: `l <値>`（project）/ `l! <値>`（thread）。value=null は固定解除
  | { type: 'model:pin'; scope: 'project' | 'thread'; value: string | null }
  | { type: 'ai:prompt'; text: string }
  | { type: 'kill' }     // 実行中の AI プロセスを強制停止
  | { type: 'update'; force?: boolean }   // Agent バージョン確認・更新（サイクル3.1: force=true で busy 保留を無視）
  | { type: 'testflight'; subcommand: 'list' }
  | { type: 'testflight'; subcommand: 'create'; name: string; template?: string }
  | { type: 'testflight'; subcommand: 'remove'; name: string }
  | { type: 'testflight'; subcommand: 'info'; name: string }
  | { type: 'testflight'; subcommand: 'copy'; srcName: string; destName: string }
  | { type: 'testflight'; subcommand: 'help' }
  | { type: 'ask:member'; targetProject: string; question: string }
  | { type: 'ask:reset'; targetProject: string }   // クロス ask の記憶リセット（サイクルC3a-1）
  | { type: 'teamexec:member'; targetProject: string; instruction: string }
  | { type: 'disconnect' }  // 接続プロジェクト解除（Manager 用）
  // Claude リモート再ログイン（#326 Phase2）。platform === 'web' 以外は command-handler.ts で即拒否する
  | { type: 'login' }               // 再ログインフロー開始
  | { type: 'login:code'; code: string }  // 認可コード投入（"code#state" 形式、生のまま渡し検証は claude-login-code.ts で行う）
  | { type: 'login:cancel' };       // 再ログインフロー中断

// -----------------------------------------------------------------------------
// User Context (for command parsing)
// -----------------------------------------------------------------------------

export interface UserContext {
  userId: string;
  platform: Platform;
  chatId: string;
  // プロジェクト AI 選択サイクル（2026-12-06）: 'ai:thread' は `a!` で出した一覧（選択時にスレッドのみ変更）
  lastListType?: 'machine' | 'project' | 'recent' | 'ai' | 'ai:thread' | 'handover' | 'model' | 'model:thread';
  lastListItems?: string[];
  currentMachineId?: string;
  currentMachineName?: string;
  currentSessionId?: string;
  currentProjectName?: string;
  lastProjectId?: string;  // 前回接続したプロジェクトID（再接続用）
  lastRemoteProjectId?: string;  // 直近の teamexec 先プロジェクトID（接続プロジェクト方式）
  lastRemoteProjectName?: string;  // 直近の teamexec 先プロジェクト表示名
  /** #316: チャット表示言語（UserSettings.language から解決、未設定時は DEFAULT_CHAT_LANGUAGE） */
  language?: Language;
}

// -----------------------------------------------------------------------------
// History
// -----------------------------------------------------------------------------

export interface ChatMessage {
  id: string;
  sessionId: string;
  userId: string;
  role: 'user' | 'ai' | 'system';
  content: string;
  platform: Platform;
  timestamp: Date;
}

export interface SessionSummary {
  sessionId: string;
  machineName: string;
  projectName: string;
  startedAt: Date;
  endedAt?: Date;
  messageCount: number;
  lastMessage?: string;
  platform: Platform;
}

// -----------------------------------------------------------------------------
// Work State (作業状態の保存・継続)
// -----------------------------------------------------------------------------

export interface WorkStateTodo {
  task: string;
  status: 'pending' | 'in_progress' | 'completed';
}

export interface WorkState {
  createdAt: string;
  status: 'pending_restart' | 'completed';
  summary: string;
  todoList: WorkStateTodo[];
  restartInfo?: {
    reason: string;
    commands: string[];
  };
  context: {
    lastMessage: string;
    filesModified: string[];
  };
}

// -----------------------------------------------------------------------------
// Messages (Tool Approval Protocol)
// -----------------------------------------------------------------------------

/** ツール承認リクエスト（Agent → Server） */
export interface ToolApprovalRequestPayload {
  machineId: string;
  sessionId: string;
  requestId: string;
  toolName: string;
  toolInput: Record<string, unknown>;
  title?: string;
  description?: string;
  decisionReason?: string;
  /** AskUserQuestion の場合 true（UI を質問カード表示に切り替える） */
  isQuestion?: boolean;
}

/**
 * 自動承認/自動拒否通知（Agent → Server、approveAllMode 時 or #332 plan strictReadonly 時の通知）
 * status 省略時は従来どおり 'auto'（後方互換）。
 */
export interface ToolApprovalAutoPayload {
  machineId: string;
  sessionId: string;
  toolName: string;
  toolInput: Record<string, unknown>;
  /** 'auto'（既定・省略時） | 'deny'（#332: plan strictReadonly で allowlist 外を拒否した場合） */
  status?: string;
  /** deny の理由（例: 'planPolicy'）。status='auto' の場合は未使用 */
  reason?: string;
}

/** ツール承認レスポンス（Server → Agent） */
export interface ToolApprovalResponsePayload {
  requestId: string;
  behavior: 'allow' | 'deny';
  message?: string;
  /** true の場合、以降の全ツール実行を自動許可する */
  approveAll?: boolean;
  /** セッション内で常時許可するツールルール（例: "Edit", "Bash(git *)"） */
  alwaysAllowRule?: string;
  /** AskUserQuestion の回答（question → selected label のマップ） */
  answers?: Record<string, string>;
}

/** ツール承認 UI 表示用（Server → Web/Discord/Telegram） */
export interface ToolApprovalPromptPayload {
  requestId: string;
  toolName: string;
  toolInput: Record<string, unknown>;
  title?: string;
  description?: string;
  projectId?: string;
  /** AskUserQuestion の場合 true */
  isQuestion?: boolean;
}

// -----------------------------------------------------------------------------
// Messages (WebSocket Protocol - Web Client)
// -----------------------------------------------------------------------------

/** ブラウザ → サーバー */
export type WebClientMessage =
  // スレッド宛先バグ根治サイクル（2026-11-30）: sessionId は任意。未指定の旧クライアントは
  // 従来どおりサーバーの ChannelSession.currentSessionId で宛先が決まる（完全後方互換）。
  // 指定された場合は「クライアントが見ているスレッドが正」として検証・優先される
  // （services/thread-target-guard.ts 参照）。
  | { type: 'web:command'; payload: { text: string; files?: FileAttachment[]; projectId?: string; sessionId?: string } }
  | { type: 'web:tool:approval:response'; payload: { requestId: string; behavior: 'allow' | 'deny'; approveAll?: boolean; alwaysAllow?: boolean; answers?: Record<string, string> } }
  | { type: 'web:assist'; payload: VoiceAssistRequestPayload }
  | { type: 'web:ping' }
  // クロスユーザー Team Phase C: 購読/借用プロジェクトへの質問専用フレーム。
  // `web:command` とは意図的に別種にする（executeCommand()/parseCommandWithNLP()/
  // handleProjectConnect() を一切通さないことで e/k/a/testflight/`//connect` を構造的に
  // 到達不能にする。files を持たない＝クロス ask はファイル添付非対応）。
  | { type: 'web:cross:ask'; payload: { projectId: string; text: string } };

/**
 * サーバー → ブラウザ（projectId: タブルーティング用、省略時はアクティブタブに表示。
 * sessionId: スレッドルーティング用、apps/web/src/lib/thread-routing-client.ts の
 * shouldRouteToTab がこれを使って表示中スレッドと照合する。2026-09-30: 実装が既に
 * 送信していた sessionId / title / agentScopeId フィールドが型に宣言されておらず
 * apps/web/src/hooks/useWebSocket.ts 側で独自に再宣言されていた型ドリフトを解消）
 */
export type ServerToWebMessage =
  | { type: 'web:response'; payload: { message: string; files?: FileAttachment[]; projectId?: string; sessionId?: string; messageId?: string; shareUrl?: string } }
  | { type: 'web:progress'; payload: { output: string; elapsed: number; projectId?: string; sessionId?: string } }
  | { type: 'web:session_info'; payload: { projectId: string; sessionId: string; title?: string; agentScopeId?: string } }
  | { type: 'web:user_message'; payload: { content: string; files?: FileAttachment[]; projectId?: string; sessionId?: string; messageId?: string } }
  | { type: 'web:tool:approval'; payload: ToolApprovalPromptPayload }
  | { type: 'web:tool:approval:resolved'; payload: { requestId: string; behavior: 'allow' | 'deny'; projectId?: string } }
  | { type: 'web:tool:approval:auto'; payload: { toolName: string; toolInput: Record<string, unknown>; projectId?: string; status?: string; reason?: string } }
  // スレッド宛先バグ根治サイクル（2026-11-30）: projectId/sessionId は任意。送信拒否
  // （例: 宛先スレッドが見つからない・他人のもの）を正しいタブに表示するために使う。
  // 省略時は従来どおり現在アクティブなタブに表示する（fail-open）。
  | { type: 'web:error'; payload: { error: string; projectId?: string; sessionId?: string } }
  | { type: 'web:assist:response'; payload: VoiceAssistResponsePayload }
  | { type: 'web:pong' }
  // 高辻ナレッジ サイクル4: ナレッジ回答（RAG）のストリーミング配信。answerId で複数の進行中
  // 回答（新しい検索で前の回答が破棄される場合等）を区別する。
  | { type: 'knowledge:answer:delta'; payload: { answerId: string; text: string } }
  | { type: 'knowledge:answer:done'; payload: KnowledgeAnswerDonePayload }
  | { type: 'knowledge:answer:error'; payload: { answerId: string; message: string } }
  | { type: 'web:server:restarting'; payload: ServerRestartingPayload }
  // ゴースト進捗ボックス根治サイクル（2026-12-03）: `sessionParticipants` 登録に依存しない
  // ターン終了シグナル。`web:response` が参加者不在等で届かなかった場合でも、セッション
  // 所有者の全タブへこのフレームが届けば `Tab.progress` を確実にクリアできる（negative ack）。
  // `reason` は診断用（UI 分岐には使わない）。
  | { type: 'web:turn:ended'; payload: { sessionId: string; projectId?: string; reason: 'completed' | 'stopped' | 'not-running' } };

/**
 * `knowledge:answer:done` の payload（1 件の根拠ソース）。`sourceType` は D7: ソース非依存の契約。
 * サイクル4.5: `ref`（会話一意の番号。会話でないときは `rank` と同値）/`projectId`/`isOwn` を追加。
 */
export interface KnowledgeAnswerSourcePayload {
  rank: number;
  ref: number;
  sourceType: string;
  sessionId: string;
  aiMessageId: string;
  projectId: string;
  title: string | null;
  projectName: string;
  ownerName: string;
  isOwn: boolean;
  occurredAt: string;
  level: number;
  compartment: string | null;
}

/** `knowledge:answer:done` の payload。`audited`: 他人のターンを context に含んだため監査ログに記録したか。 */
export interface KnowledgeAnswerDonePayload {
  answerId: string;
  answer: string;
  sources: KnowledgeAnswerSourcePayload[];
  model: string;
  provider: string;
  usage?: { input: number; output: number };
  context: { items: number; omitted: number; chars: number };
  elapsedMs: number;
  audited: boolean;
}

// -----------------------------------------------------------------------------
// Scaffold（Manager → Agent プロジェクト雛形展開）
// -----------------------------------------------------------------------------

/** Server → Agent: プロジェクト雛形作成指示 */
export interface ScaffoldCreatePayload {
  /** プロジェクト名（英小文字・数字・ハイフン） */
  name: string;
  /** テンプレート名（例: 'vite-react-web'） */
  template: string;
  /** 雛形展開先ディレクトリ（未指定なら projectsDirs[0]） */
  scaffoldDir?: string;
}

/** Agent → Server: プロジェクト雛形作成結果 */
export interface ScaffoldCreatedPayload {
  machineId: string;
  /** プロジェクト名 */
  name: string;
  /** 作成されたプロジェクトのフルパス */
  path: string;
  /** 成功/失敗 */
  ok: boolean;
  /** 失敗時のエラーメッセージ */
  error?: string;
}

/** 利用可能なテンプレート名 */
export type ScaffoldTemplate =
  | 'vite-react-web'
  | 'flutter-app'
  | 'android-kotlin'
  | 'xcode-swiftui'
  | 'empty';

// === AI Screen Analysis（Terminal Mode フォールバック） ===

/** 画面解析の状態 */
export type ScreenState = 'input_waiting' | 'processing' | 'completed' | 'error' | 'choice_prompt';

/** 画面解析の推奨アクション */
export type ScreenAction = 'send_enter' | 'wait' | 'select_option' | 'retry' | 'abort';

/** Agent → Server: 画面解析リクエスト */
export interface ScreenAnalyzeRequestPayload {
  /** リクエスト識別子（レスポンスとの紐付け） */
  requestId: string;
  /** Agent のマシンID */
  machineId: string;
  /** 現在のセッションID */
  sessionId: string;
  /** PTY 仮想画面のテキスト（末尾 2000 文字程度） */
  screenText: string;
  /** 解析コンテキスト（どの段階で失敗したか） */
  context: string;
}

/** Server → Agent: 画面解析レスポンス */
export interface ScreenAnalyzeResponsePayload {
  /** リクエスト識別子 */
  requestId: string;
  /** 解析結果 */
  analysis: ScreenAnalysis;
}

/** AI による画面解析結果 */
export interface ScreenAnalysis {
  /** 画面の状態 */
  state: ScreenState;
  /** 推奨アクション */
  action: ScreenAction;
  /** select_option 時のオプション番号（0-indexed） */
  optionIndex?: number;
  /** 判断理由（ログ用） */
  reason: string;
}

// === Response Summarization（Terminal Mode 完了時の応答要約） ===

/** Agent → Server: 応答要約リクエスト */
export interface ResponseSummarizeRequestPayload {
  /** リクエスト識別子 */
  requestId: string;
  /** Agent のマシンID */
  machineId: string;
  /** JSONL から抽出した最終 assistant テキスト */
  assistantText: string;
}

/** Server → Agent: 応答要約レスポンス */
export interface ResponseSummarizeResponsePayload {
  /** リクエスト識別子 */
  requestId: string;
  /** 要約テキスト */
  summary: string;
}

// === Voice Assist（音声会話モード） ===

/** ブラウザ → サーバー: 音声アシストリクエスト */
export interface VoiceAssistRequestPayload {
  /** 会話セッション ID（"voice-<uuid>"） */
  sessionId: string;
  /** 対象プロジェクト ID（推定済みの場合） */
  targetProjectId?: string;
  /** 前ターンまでの下書き全文 */
  draft: string;
  /** 会話履歴 */
  history: { role: 'user' | 'assistant'; content: string }[];
  /** 今回のユーザー発話 */
  utterance: string;
}

/** サーバー → ブラウザ: 音声アシストレスポンス */
export interface VoiceAssistResponsePayload {
  /** 会話セッション ID */
  sessionId: string;
  /** TTS 用の短い応答（1-2文） */
  spoken: string;
  /** 更新後の下書き全文（Markdown） */
  draft: string;
  /** 確認質問（0-1個） */
  questions: string[];
  /** 会話の意図 */
  intent: 'refining' | 'question' | 'ready_to_submit';
  /** 推定されたプロジェクト名（null = 未確定） */
  targetProject: string | null;
  /** Web 検索結果（2ホップ時のみ） */
  lookups?: { query: string; summary: string }[];
}
