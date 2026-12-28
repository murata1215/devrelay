import { apiUrl, storageKey, withBase } from './base';

// 開発環境では Vite のプロキシ、本番ではリバースプロキシ（Caddy / IIS+ARR）が
// `<base>api/*` をサーバーへ転送する。サブパス配信に追従させるため `lib/base` 経由で
// 組み立てる（ルート配信なら従来どおり `/api` になる）。
const API_BASE = apiUrl('');

// サイクルP1: Capability 配布基盤の型は純ロジックモジュール側に定義済みのものを再利用する
import type { CapabilityConfigLike, CapabilitySyncStatusLike } from './capability-config-rules';
// 2026-10-23: FCM プッシュ通知診断の型も同様に純ロジックモジュール側で定義済みのものを再利用する
import type { PushDevicesResponse, PushTestResponse } from './push-device-rules';
// Usage（コスト集計）サイクル: 集計行の型はサーバーと共通（@devrelay/shared）
import type { UsageThreadRow } from '@devrelay/shared';
// 2026-11-08: リクエストヘッダの組み立てを純関数に切り出す（body 無し POST が常に
// Content-Type: application/json を付けて Fastify に 400 で弾かれていたバグの修正）
import { buildRequestHeaders } from './request-headers-rules';

// トークンをlocalStorageに保存（公開パスごとに別の名前。旧 `token` は別の DevRelay のものかも
// しれないので、引き継がず削除もしない）
const TOKEN_KEY = storageKey('token');

export function getToken(): string | null {
  return localStorage.getItem(TOKEN_KEY);
}

export function setToken(token: string): void {
  localStorage.setItem(TOKEN_KEY, token);
}

export function clearToken(): void {
  localStorage.removeItem(TOKEN_KEY);
}

// APIリクエストのヘルパー
async function request<T>(
  method: string,
  path: string,
  body?: object
): Promise<T> {
  const token = getToken();
  const headers = buildRequestHeaders({ token, hasBody: body !== undefined });

  const response = await fetch(`${API_BASE}${path}`, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
  });

  if (!response.ok) {
    const error = await response.json().catch(() => ({ error: 'Unknown error' }));
    // セッション期限切れ → 自動ログアウト＆ログイン画面にリダイレクト
    if (response.status === 401 && error.error === 'Session expired') {
      clearToken();
      window.location.href = withBase('/login');
      throw new Error('Session expired');
    }
    // スレッド宛先バグ根治サイクル（2026-11-30）: HTTP ステータスを `.status` に乗せる（純加算。
    // 既存の catch ブロックは `.message` しか読んでいないため無影響）。
    // `project-connect-rules.ts` の `planAfterSwitchFailure()` が 404 とそれ以外を区別するのに使う。
    const err = new Error(error.error || `HTTP ${response.status}`) as Error & { status?: number };
    err.status = response.status;
    throw err;
  }

  return response.json();
}

// 認証API
export interface User {
  id: string;
  email: string | null;
  name: string | null;
  isSystemAdmin?: boolean;
}

export interface AuthResponse {
  user: User;
  token: string;
}

export const auth = {
  async register(email: string, password: string, name?: string): Promise<AuthResponse> {
    return request('POST', '/auth/register', { email, password, name });
  },

  async login(email: string, password: string): Promise<AuthResponse> {
    return request('POST', '/auth/login', { email, password });
  },

  async logout(): Promise<void> {
    await request('POST', '/auth/logout', {});
    clearToken();
  },

  async me(): Promise<{ user: User }> {
    return request('GET', '/auth/me');
  },

  /** 利用可能なログイン方式（認証不要）。旧サーバーで 404 の場合は Google 有りとみなす */
  async providers(): Promise<{ google: boolean }> {
    try {
      const res = await fetch(`${API_BASE}/auth/providers`);
      if (!res.ok) return { google: true };
      const data = await res.json();
      return { google: data?.google !== false };
    } catch {
      return { google: true };
    }
  },
};

// Personal Access Token（#271）
export interface PersonalAccessTokenInfo {
  id: string;
  name: string;
  createdAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
}

export const tokens = {
  /** PAT 一覧（トークン本体は含まない） */
  async list(): Promise<{ tokens: PersonalAccessTokenInfo[] }> {
    return request('GET', '/auth/tokens');
  },

  /** PAT 発行（平文トークンは発行時の1回のみ返却される） */
  async create(name: string): Promise<{ id: string; name: string; token: string; createdAt: string }> {
    return request('POST', '/auth/tokens', { name });
  },

  /** PAT 失効（ソフトリボーク） */
  async revoke(id: string): Promise<void> {
    await request('DELETE', `/auth/tokens/${id}`);
  },
};

// 管理コマンド型
export interface ManagementCommand {
  type: string;
  label: string;
  command: string;
}

export interface ManagementInfo {
  os: string;
  installType: string;
  commands: ManagementCommand[];
}

/** チャットサーバー（タブグループ）定義 */
export interface ChatServer {
  id: string;
  name: string;
  projectIds: string[];
}

// マシンAPI
export interface Machine {
  id: string;
  name: string;
  displayName?: string | null;  // ホスト名エイリアスから自動計算された表示名
  status: 'online' | 'offline';
  lastSeenAt: string | null;
  managementInfo?: ManagementInfo | null;
  // #299: バージョン更新状態（Agents ページの色分け表示用）
  localCommit?: string | null;
  localCommitDate?: string | null;
  remoteCommit?: string | null;
  remoteCommitDate?: string | null;
  versionCheckedAt?: string | null;
  upToDate?: boolean | null;  // true=最新 / false=古い / null=不明（未チェック）
  // #302: 実行中コードの鮮度（stale dist 可視化用）。旧 Agent は null（判定不能）
  runningCodeMtime?: string | null;
  runningCodeStale?: boolean | null;
  // Claude ログイン切れ検知（リモート再ログイン中継 Phase1）。旧 Agent は null（判定不能）
  claudeAuthOk?: boolean | null;
  claudeAuthCheckedAt?: string | null;
  claudeAuthAccount?: string | null;
  projectCount: number;
  projects: Project[];
}

export interface Project {
  id: string;
  name: string;
  displayName?: string | null;  // ユーザーが設定する表示名（null なら name を使用）
  path: string;
  lastUsedAt: string | null;
  /** 高辻ナレッジ サイクル3 D9: この案件で始まる会話の既定機密度（null = level 0・壁なし継承） */
  defaultLevel?: number | null;
  defaultCompartment?: string | null;
  machine?: {
    id: string;
    name: string;
    displayName?: string | null;
    online: boolean;
  };
  latestBuild?: {
    buildNumber: number;
    summary: string;
    createdAt: string;
  } | null;
}

/** ビルドログ一覧の各エントリ */
export interface BuildLogItem {
  buildNumber: number;
  summary: string;
  prompt?: string | null;
  createdAt: string;
  machineName: string;
}

export interface MachineCreateResponse {
  id: string;
  name: string;
  token: string;
  createdAt: string;
}

/** プロジェクト設定サイクル（2026-12-05）: Agent Settings モーダルの「プロジェクト設定」セクション用。 */
export interface MachineProjectSettingsItem {
  id: string;
  name: string;
  displayName?: string | null;
  terminalMode: boolean;
  sandboxEnabled: boolean;
  replySummaryEnabled: boolean;
  /** 共用調査モードサイクル（2026-12-05） */
  sharedInvestigation: boolean;
  /** 改行区切りの `Bash(cmd *)` 形式ルール文字列（空文字 = 未設定） */
  sharedInvestigationTools: string;
  /** プロジェクト AI 選択サイクル（2026-12-06）: このプロジェクトの既定 AI（= 新しいスレッドの AI）。 */
  defaultAi: string;
  /** プロジェクトモデル固定サイクル（2026-12-07）: 固定モデル ID（null = 個人設定に従う） */
  aiModel?: string | null;
}

export interface MachineProjectSettings {
  /** プロジェクトモデル固定サイクル（2026-12-07）: DEVRELAY_PROJECT_MODEL が有効か（無効なら列を出さない） */
  projectModelEnabled?: boolean;
  sandboxSupported: boolean;
  sandboxReason: 'ok' | 'offline' | 'unsupported';
  replySummaryKeyConfigured: boolean;
  /** 共用調査モードサイクル（2026-12-05）: 宛先 Agent が cross-ask-shared-investigation-strict capability を申告しているか */
  sharedInvestigationSupported: boolean;
  /** プロジェクト AI 選択サイクル（2026-12-06）: マシン単位で選べる AI 一覧（Agent 未接続なら空配列） */
  availableAiTools: string[];
  projects: MachineProjectSettingsItem[];
}

export const machines = {
  async list(): Promise<Machine[]> {
    return request('GET', '/machines');
  },

  /** エージェントを作成（名前はオプション、省略時はサーバーが仮名を自動生成） */
  async create(name?: string): Promise<MachineCreateResponse> {
    return request('POST', '/machines', name ? { name } : {});
  },

  async delete(id: string): Promise<void> {
    await request('DELETE', `/machines/${id}`);
  },

  /**
   * 既存エージェントのトークンを取得。
   * - agentRepoUrl: 会社 private リポジトリ等への clone 先。未設定時は null
   * - agentRepoTokenConfigured: 読取PATのサーバー配布サイクル: サーバー env に読取PATが設定済みか
   *   （値そのものは含まれない。インストール時に自動取得されるため WebUI の案内文言を出し分けるためだけに使う）
   */
  async getToken(id: string): Promise<{ token: string; agentRepoUrl?: string | null; agentRepoTokenConfigured?: boolean }> {
    return request('GET', `/machines/${id}/token`);
  },

  /** ホスト名エイリアスを設定（同じホスト名の全マシンに一括適用） */
  async setHostnameAlias(hostname: string, alias: string): Promise<{ success: boolean; updatedCount: number }> {
    return request('PUT', '/machines/hostname-alias', { hostname, alias });
  },

  /** プロジェクト検索パスを取得（localProjectsDirs は Agent ローカル設定の参照値） */
  async getProjectsDirs(id: string): Promise<{ projectsDirs: string[] | null; localProjectsDirs: string[] | null }> {
    return request('GET', `/machines/${id}/projects-dirs`);
  },

  /** プロジェクト検索パスを更新し、Agent にリアルタイム配信 */
  async setProjectsDirs(id: string, projectsDirs: string[] | null): Promise<{ success: boolean }> {
    return request('PUT', `/machines/${id}/projects-dirs`, { projectsDirs });
  },

  /** Agent を再起動（WebSocket 経由でリスタート指示を送信） */
  async restart(id: string): Promise<{ success: boolean; message: string }> {
    return request('POST', `/machines/${id}/restart`, {});
  },

  /** サイクルP1: Capability 配布設定 + 直近の同期結果を取得 */
  async getCapabilityConfig(id: string): Promise<{
    capabilityConfig: CapabilityConfigLike | null;
    capabilitySyncStatus: CapabilitySyncStatusLike | null;
    capabilitySyncSupported: boolean | null;
  }> {
    return request('GET', `/machines/${id}/capability-config`);
  },

  /** サイクルP1: Capability 配布設定を更新（同一ホスト名の全マシンに一括適用） */
  async setCapabilityConfig(id: string, capabilityConfig: CapabilityConfigLike | null): Promise<{ success: boolean; capabilityConfig: CapabilityConfigLike | null; updatedCount: number }> {
    return request('PUT', `/machines/${id}/capability-config`, { capabilityConfig });
  },

  /** サイクルP1: Capability 同期を即時実行（Sync now） */
  async syncCapability(id: string): Promise<{ success: boolean; message: string }> {
    return request('POST', `/machines/${id}/capability-sync`, {});
  },

  /**
   * プロジェクト設定サイクル（2026-12-05）: このマシンに属する全プロジェクトの
   * 端末/Sandbox/要約をまとめて取得する（読み取り専用。個別 GET をプロジェクト数分呼ぶのを避ける）。
   */
  async getProjectSettings(id: string): Promise<MachineProjectSettings> {
    return request('GET', `/machines/${id}/project-settings`);
  },
};

export const projects = {
  async list(): Promise<Project[]> {
    return request('GET', '/projects');
  },

  /** プロジェクトのビルドログ一覧を取得（降順、最大50件） */
  async getBuildLogs(projectId: string): Promise<{ builds: BuildLogItem[] }> {
    return request('GET', `/projects/${projectId}/builds`);
  },

  /** プロジェクト内ファイルを Agent 経由で読み取り */
  async readFile(projectId: string, filePath: string): Promise<{ content: string | null }> {
    return request('GET', `/projects/${projectId}/file?filePath=${encodeURIComponent(filePath)}`);
  },

  /** 最新プランファイルを Agent 経由で取得 */
  async getLatestPlan(projectId: string): Promise<{ filename: string | null; content: string | null }> {
    return request('GET', `/projects/${projectId}/plan`);
  },

  /** プロジェクト横断メッセージ履歴を取得（全セッション横断、カーソルベースページネーション） */
  async getMessages(projectId: string, opts?: { before?: string; limit?: number }): Promise<{ messages: SessionMessage[]; hasMore: boolean }> {
    const params = new URLSearchParams();
    if (opts?.before) params.set('before', opts.before);
    if (opts?.limit) params.set('limit', String(opts.limit));
    const q = params.toString() ? `?${params.toString()}` : '';
    return request('GET', `/projects/${projectId}/messages${q}`);
  },

  /** プロジェクトのツール承認履歴を取得（カーソルベースページネーション） */
  async getApprovals(projectId: string, opts?: { before?: string; limit?: number }): Promise<{ approvals: ApprovalRecord[]; hasMore: boolean }> {
    const params = new URLSearchParams();
    if (opts?.before) params.set('before', opts.before);
    if (opts?.limit) params.set('limit', String(opts.limit));
    const q = params.toString() ? `?${params.toString()}` : '';
    return request('GET', `/projects/${projectId}/approvals${q}`);
  },

  /** プロジェクト設定サイクル（2026-12-05）: 端末インタフェースモードを更新（Agent Settings モーダル用） */
  async setTerminalMode(projectId: string, terminalMode: boolean): Promise<{ success: boolean; terminalMode: boolean }> {
    return request('PUT', `/projects/${projectId}/terminal-mode`, { terminalMode });
  },

  /** プロジェクト設定サイクル（2026-12-05）: Sandbox 実行対象を更新（非対応なら 409） */
  async setSandboxEnabled(projectId: string, sandboxEnabled: boolean): Promise<{ success: boolean; sandboxEnabled: boolean }> {
    return request('PUT', `/projects/${projectId}/sandbox`, { sandboxEnabled });
  },

  /** プロジェクト設定サイクル（2026-12-05）: 要約スイッチを更新 */
  async setReplySummaryEnabled(projectId: string, replySummaryEnabled: boolean): Promise<{ success: boolean; replySummaryEnabled: boolean }> {
    return request('PUT', `/projects/${projectId}/reply-summary`, { replySummaryEnabled });
  },

  /** 共用調査モードサイクル（2026-12-05）: トグルを更新 */
  async setSharedInvestigation(projectId: string, sharedInvestigation: boolean): Promise<{ success: boolean; sharedInvestigation: boolean }> {
    return request('PUT', `/projects/${projectId}/shared-investigation`, { sharedInvestigation });
  },

  /** プロジェクト AI 選択サイクル（2026-12-06）: プロジェクトの既定 AI（= 新しいスレッドの AI）を更新 */
  async setDefaultAi(projectId: string, defaultAi: string): Promise<{ success: boolean; defaultAi: string }> {
    return request('PUT', `/projects/${projectId}/default-ai`, { defaultAi });
  },

  /** プロジェクトモデル固定サイクル（2026-12-07）: プロジェクトのモデル固定を更新（null で解除） */
  async setAiModel(projectId: string, aiModel: string | null): Promise<{ success: boolean; aiModel: string | null }> {
    return request('PUT', `/projects/${projectId}/ai-model`, { aiModel });
  },

  /** 共用調査モードサイクル（2026-12-05）: 許可コマンドルール（改行区切りの Bash(cmd *) 形式）を更新 */
  async setSharedInvestigationTools(projectId: string, sharedInvestigationTools: string): Promise<{ success: boolean; sharedInvestigationTools: string }> {
    return request('PUT', `/projects/${projectId}/shared-investigation`, { sharedInvestigationTools });
  },

  /** エージェントにプロジェクト概要を聞いて保存 */
  async askDescription(projectId: string): Promise<{ description: string }> {
    return request('POST', `/projects/${projectId}/ask-description`, {});
  },

  /** プロジェクト表示名を更新（null でリセット） */
  async updateDisplayName(projectId: string, displayName: string | null): Promise<{ success: boolean; displayName: string | null }> {
    return request('PUT', `/projects/${projectId}/display-name`, { displayName });
  },
};

/** ツール承認履歴レコード（API レスポンス型） */
export interface ApprovalRecord {
  id: string;
  requestId: string | null;
  toolName: string;
  toolInput: Record<string, unknown>;
  status: string;
  createdAt: string;
  resolvedAt: string | null;
}

// 設定API
export const settings = {
  async get(): Promise<Record<string, string>> {
    return request('GET', '/settings');
  },

  async update(key: string, value: string): Promise<void> {
    await request('PUT', `/settings/${key}`, { value });
  },

  async delete(key: string): Promise<void> {
    await request('DELETE', `/settings/${key}`);
  },

  /** サーバーからチャット表示設定を取得（chat_display キー） */
  async getChatDisplay(): Promise<string | null> {
    const all = await this.get();
    return all['chat_display'] ?? null;
  },

  /** チャット表示設定をサーバーに保存 */
  async saveChatDisplay(json: string): Promise<void> {
    await this.update('chat_display', json);
  },

  /** サーバーからピン止めタブ一覧を取得 */
  async getPinnedTabs(): Promise<string[]> {
    const all = await this.get();
    const raw = all['pinned_tabs'];
    if (!raw) return [];
    try { return JSON.parse(raw); } catch { return []; }
  },

  /** ピン止めタブ一覧をサーバーに保存 */
  async savePinnedTabs(projectIds: string[]): Promise<void> {
    await this.update('pinned_tabs', JSON.stringify(projectIds));
  },

  /** サーバーからタブ表示順序を取得 */
  async getTabOrder(): Promise<string[]> {
    const all = await this.get();
    const raw = all['tab_order'];
    if (!raw) return [];
    try { return JSON.parse(raw); } catch { return []; }
  },

  /** タブ表示順序をサーバーに保存 */
  async saveTabOrder(projectIds: string[]): Promise<void> {
    await this.update('tab_order', JSON.stringify(projectIds));
  },

  /** サーバーからタブカスタム名を取得 */
  async getTabNames(): Promise<Record<string, string>> {
    const all = await this.get();
    const raw = all['tab_names'];
    if (!raw) return {};
    try { return JSON.parse(raw); } catch { return {}; }
  },

  /** タブカスタム名をサーバーに保存 */
  async saveTabNames(names: Record<string, string>): Promise<void> {
    await this.update('tab_names', JSON.stringify(names));
  },

  /** チャットサーバー定義を取得 */
  async getServers(): Promise<ChatServer[]> {
    const all = await this.get();
    const raw = all['chat_servers'];
    if (!raw) return [];
    try { return JSON.parse(raw); } catch { return []; }
  },

  /** チャットサーバー定義を保存 */
  async saveServers(servers: ChatServer[]): Promise<void> {
    await this.update('chat_servers', JSON.stringify(servers));
  },

  /** アクティブサーバー ID を取得 */
  async getActiveServer(): Promise<string | null> {
    const all = await this.get();
    return all['active_server'] || null;
  },

  /** アクティブサーバー ID を保存 */
  async saveActiveServer(id: string | null): Promise<void> {
    await this.update('active_server', id || '');
  },
};

// FCM プッシュ通知 診断 API（2026-10-23: 無音故障の再発防止。設定画面の端末一覧 + テスト送信用）
export const pushDevices = {
  /** 登録済み端末一覧 + 健全性サマリ + プロセス寿命メトリクスを取得 */
  async list(): Promise<PushDevicesResponse> {
    return request('GET', '/push/fcm/devices');
  },

  /** 自分の全端末にテスト通知を送り、端末ごとの成否を取得（削除は一切行われない） */
  async test(): Promise<PushTestResponse> {
    return request('POST', '/push/fcm/test');
  },

  /** 死んだ端末を手動削除（トークン先頭の前方一致） */
  async remove(tokenPrefix: string): Promise<void> {
    await request('DELETE', `/push/fcm/devices/${encodeURIComponent(tokenPrefix)}`);
  },
};

// Allowed Tools API（プランモード許可ツール）
export interface AllowedToolsOsData {
  tools: string[] | null;  // null = デフォルト使用
  defaults: string[];
}

export interface AllowedToolsResponse {
  linux: AllowedToolsOsData;
  windows: AllowedToolsOsData;
}

export const allowedTools = {
  /** 両 OS の allowedTools 設定を取得（カスタム値 + デフォルト値） */
  async get(): Promise<AllowedToolsResponse> {
    return request('GET', '/settings/allowed-tools');
  },

  /** 特定 OS の allowedTools を保存（null = デフォルトにリセット） */
  async update(os: 'linux' | 'windows', tools: string[] | null): Promise<{ success: boolean }> {
    return request('PUT', '/settings/allowed-tools', { os, tools });
  },
};



// Agreement テンプレート API
export interface AgreementTemplateResponse {
  template: string;
  isCustom: boolean;
  defaultTemplate: string;
}

export const agreementTemplate = {
  /** 現在のテンプレートを取得（カスタムまたはデフォルト） */
  async get(): Promise<AgreementTemplateResponse> {
    return request('GET', '/agreement-template');
  },

  /** カスタムテンプレートを保存 */
  async update(template: string): Promise<void> {
    await request('PUT', '/agreement-template', { template });
  },

  /** デフォルトにリセット */
  async reset(): Promise<{ success: boolean; template: string }> {
    return request('DELETE', '/agreement-template');
  },
};

// ダッシュボードAPI
export interface DashboardStats {
  machines: { total: number; online: number };
  projects: number;
  sessions: number;
  recentSessions: {
    id: string;
    projectName: string;
    machineName: string;
    machineDisplayName?: string | null;
    aiTool: string;
    status: string;
    startedAt: string;
    endedAt: string | null;
  }[];
}

export const dashboard = {
  async stats(): Promise<DashboardStats> {
    return request('GET', '/dashboard/stats');
  },
};

// プラットフォーム連携API
export interface LinkedPlatform {
  platform: string;
  platformUserId: string;
  platformName: string | null;
  linkedAt: string;
}

export interface LinkResult {
  success: boolean;
  platform: string;
  platformName?: string;
}

export const platforms = {
  async list(): Promise<LinkedPlatform[]> {
    return request('GET', '/platforms');
  },

  async link(code: string): Promise<LinkResult> {
    return request('POST', '/platforms/link', { code });
  },

  async unlink(platform: string): Promise<void> {
    await request('DELETE', `/platforms/${platform}`);
  },
};

// サービス管理API（システム管理者のみ、#367。Agent は pm2 に登録してはいけない機体のため
// agent フィールド・restartAgent() は廃止済み）
export interface ServiceStatus {
  server: 'active' | 'inactive';
}

export const services = {
  async status(): Promise<ServiceStatus> {
    return request('GET', '/services/status');
  },

  async restartServer(): Promise<{ success: boolean; message: string }> {
    return request('POST', '/services/restart/server', {});
  },
};

// 会話一覧API（Conversations ページ用）
/** メッセージに紐づくファイルのメタデータ（content は含まない） */
export interface MessageFileMeta {
  id: string;
  filename: string;
  mimeType: string;
  size: number;
  direction: 'input' | 'output';
}

export interface ConversationItem {
  messageId: string;
  sessionId: string;
  projectName: string;
  machineName: string;
  userMessage: string;
  aiMessage: string;
  model: string | null;
  durationMs: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheCreationTokens: number;
  /** 推定/実測コスト（USD）。単価不明・データ無しの場合は null（0 と区別する） */
  costUsd: number | null;
  /** コストの出所: 'sdk'=Claude実額 / 'estimate'=Devin等の推定 / 'unknown'=不明 */
  costSource: 'sdk' | 'estimate' | 'enterprise' | 'unknown';
  createdAt: string;
  inputFiles: MessageFileMeta[];
  outputFiles: MessageFileMeta[];
  isCrossQuery?: boolean;
  sourceProjectName?: string;
}

export interface ConversationsResponse {
  conversations: ConversationItem[];
  total: number;
  offset: number;
  limit: number;
}

export const conversations = {
  // targetUserId 指定時は該当ユーザーの会話履歴を取得（admin/担当 manager のみ許可）
  async list(offset = 0, limit = 50, targetUserId?: string): Promise<ConversationsResponse> {
    const userParam = targetUserId ? `&userId=${encodeURIComponent(targetUserId)}` : '';
    return request('GET', `/conversations?offset=${offset}&limit=${limit}${userParam}`);
  },
};

// Usage（コスト集計）API
/** 案件タグ組織設定サイクル（2026-12-05）: 案件タグの扱い（表示の有無・必須の有無）。 */
export type UsageCaseMode = 'hidden' | 'optional' | 'required';

/** 機能設定の組織単位化（2026-12-08）: サーバーの `org-feature-defaults.ts` と同じキー */
export type OrgFeatureKey =
  | 'crossTeam' | 'crossTeamPublish' | 'crossAskResume' | 'sharedInvestigation' | 'responseShare'
  | 'crossAskResumeTtlDays' | 'crossAskResumeMaxTurns' | 'shareTtlDays';

export interface OrgFeaturesResponse {
  /** 組織の明示設定（キーが無ければ「サーバー既定に従う」） */
  orgValues: Partial<Record<OrgFeatureKey, boolean | number>>;
  /** 実際の適用値 */
  effective: Record<OrgFeatureKey, boolean | number>;
  /** 組織単位の指定がサーバーで有効か（`DEVRELAY_ORG_FEATURE_DEFAULTS`） */
  controlEnabled: boolean;
}

export interface UsageMember {
  userId: string;
  userName: string;
  group: string | null;
}

export interface UsageResponse {
  month: string;
  prevMonth: string;
  currentMonth: string;
  timeZone: string;
  myUserId: string;
  isAdmin: boolean;
  inOrganization: boolean;
  rows: UsageThreadRow[];
  prevRows: UsageThreadRow[];
  groupOptions: string[];
  caseOptions: string[];
  members: UsageMember[];
  /** admin のときだけ返る（null = サイネージ停止中） */
  signageToken?: string | null;
}

export const usage = {
  async get(month?: string): Promise<UsageResponse> {
    return request('GET', `/usage${month ? `?month=${encodeURIComponent(month)}` : ''}`);
  },
  async setGroup(userId: string, group: string | null): Promise<{ userId: string; group: string | null }> {
    return request('PUT', `/usage/groups/${encodeURIComponent(userId)}`, { group });
  },
  /** スレッド未作成でも使える設定（必須か・候補）。mode は案件タグ組織設定サイクル（2026-12-05）で追加 */
  async getCaseSettings(): Promise<{ options: string[]; required: boolean; mode: UsageCaseMode }> {
    return request('GET', '/usage/case-settings');
  },
  /** チャット入力欄の上の案件欄用（required = mode === 'required'） */
  async getCase(sessionId: string): Promise<{ sessionId: string; caseName: string | null; options: string[]; required: boolean; mode: UsageCaseMode; editable: boolean }> {
    return request('GET', `/usage/sessions/${encodeURIComponent(sessionId)}/case`);
  },
  async setCase(sessionId: string, caseName: string | null): Promise<{ sessionId: string; caseName: string | null }> {
    return request('PUT', `/usage/cases/${encodeURIComponent(sessionId)}`, { caseName });
  },
  async issueSignageToken(): Promise<{ signageToken: string }> {
    return request('POST', '/usage/signage-token', {});
  },
  async stopSignage(): Promise<{ signageToken: null }> {
    return request('DELETE', '/usage/signage-token');
  },
};

// ========================================
// Backlog 連携（2026-11-21）
// ========================================
export interface BacklogPhaseMap { start: number | null; test: number | null; done: number | null }
export interface BacklogProjectSetting { projectId: number; projectKey: string; name: string; map: BacklogPhaseMap }
export interface BacklogStatus { id: number; name: string; color: string; displayOrder: number }
/** 課題一覧の担当者の絞り込み（既定 mine_unassigned = 自分＋担当なし） */
export type BacklogAssigneeScope = 'mine_unassigned' | 'mine' | 'unassigned' | 'everyone';
/** 1 つの接続 = 1 つの Backlog スペース（API キーは返らない） */
export interface BacklogConnection {
  id: string;
  space: string;
  hasKey: boolean;
  projects: BacklogProjectSetting[];
}
export interface BacklogConfig {
  enabled: boolean;
  configured?: boolean;
  /** 組織既定のスペース（接続追加時の初期値。未設定なら null） */
  defaultSpace?: string | null;
  connections?: BacklogConnection[];
}
export interface BacklogIssueSummary {
  issueKey: string;
  projectKey: string;
  summary: string;
  status: { id: number; name: string; color: string };
  issueType: { name: string; color: string } | null;
  assignee: string | null;
  assigneeId: number | null;
  priority: string | null;
  dueDate: string | null;
  updated: string | null;
  url: string;
  space: string;
}
export interface BacklogIssueBrief {
  issueKey: string;
  summary: string;
  status: { id: number; name: string; color: string };
  assignee: string | null;
  url: string;
  space: string;
  statuses: BacklogStatus[];
}
export interface BacklogIssueDetail extends BacklogIssueBrief {
  description: string;
  issueType: { name: string; color: string } | null;
  createdUser: string | null;
  created: string | null;
  dueDate: string | null;
}

/** 課題キー（例: ATG_39_P_0002-1167）か */
export function isBacklogIssueKey(v: unknown): v is string {
  return typeof v === 'string' && /^[A-Z][A-Z0-9_]*-\d+$/.test(v);
}

export const backlog = {
  async getConfig(): Promise<BacklogConfig> {
    return request('GET', '/backlog/config');
  },
  async addConnection(space: string, apiKey: string): Promise<BacklogConnection> {
    return request('POST', '/backlog/connections', { space, apiKey });
  },
  async updateConnection(id: string, input: { space?: string; apiKey?: string; projects?: BacklogProjectSetting[] }): Promise<BacklogConnection> {
    return request('PUT', `/backlog/connections/${encodeURIComponent(id)}`, input);
  },
  async deleteConnection(id: string): Promise<{ success: boolean }> {
    return request('DELETE', `/backlog/connections/${encodeURIComponent(id)}`);
  },
  async listProjects(connId: string): Promise<{ projects: { projectId: number; projectKey: string; name: string }[]; me: string }> {
    return request('GET', `/backlog/connections/${encodeURIComponent(connId)}/projects`);
  },
  async getStatuses(connId: string, projectKey: string): Promise<{ statuses: BacklogStatus[]; guessed: BacklogPhaseMap }> {
    return request('GET', `/backlog/connections/${encodeURIComponent(connId)}/projects/${encodeURIComponent(projectKey)}/statuses`);
  },
  async listIssues(q: { conn?: string; project?: string; status?: string; assignee?: BacklogAssigneeScope; keyword?: string }): Promise<{ issues: BacklogIssueSummary[]; projects: string[]; statusLabel: string; assigneeLabel: string; errors: string[]; spaces: string[] }> {
    const p = new URLSearchParams();
    if (q.conn) p.set('conn', q.conn);
    if (q.project) p.set('project', q.project);
    if (q.status) p.set('status', q.status);
    if (q.assignee) p.set('assignee', q.assignee);
    if (q.keyword) p.set('keyword', q.keyword);
    const qs = p.toString();
    return request('GET', `/backlog/issues${qs ? `?${qs}` : ''}`);
  },
  async getIssue(issueKey: string): Promise<BacklogIssueBrief> {
    return request('GET', `/backlog/issues/${encodeURIComponent(issueKey)}`);
  },
  /** スレッド一覧用: 最後に分かった課題の状態（DevRelay の控え。Backlog には問い合わせない） */
  async getKnownStatuses(): Promise<{ statuses: Record<string, { name: string; color: string; summary: string; at: string }> }> {
    return request('GET', '/backlog/known-statuses');
  },
  /** 課題一覧で行を開いたときの中身（本文・種別・登録者・期限付き） */
  async getIssueDetail(issueKey: string): Promise<BacklogIssueDetail> {
    return request('GET', `/backlog/issues/${encodeURIComponent(issueKey)}?detail=1`);
  },
  async setStatus(issueKey: string, statusId: number): Promise<{ to: { id: number; name: string; color: string } }> {
    return request('POST', `/backlog/issues/${encodeURIComponent(issueKey)}/status`, { statusId });
  },
};

// セッション履歴API（Chat タブ復元・メッセージ履歴用）
export interface ActiveSession {
  sessionId: string;
  projectId: string;
  projectName: string;
  machineId: string;
  machineDisplayName: string;
  machineOnline: boolean;
  messageCount: number;
  startedAt: string;
}

export interface SessionMessage {
  id: string;
  role: 'user' | 'ai' | 'system';
  content: string;
  createdAt: string;
  files: MessageFileMeta[];
  sourceProjectName?: string;  // クロスプロジェクトクエリの送信元プロジェクト名
  /** クロスタブ専用: resume が成立した世代番号（`crossask-<base>-g<N>` の N）。
   *  通常スレッドのメッセージ、または resume 未成立のクロスメッセージには付かない。 */
  generation?: number;
  /** AI 回答契約サイクル（2026-11-23）: AI が「詳細」を分けて書いた場合の詳細ページ URL
   *  （ログイン不要・新しいタブで開く。無ければ undefined/null＝詳細なし/機能OFF）。 */
  shareUrl?: string | null;
}

export const sessions = {
  /** アクティブセッション一覧を取得（タブ復元用） */
  async getActive(limit?: number): Promise<{ sessions: ActiveSession[] }> {
    const q = limit ? `?limit=${limit}` : '';
    return request('GET', `/sessions/active${q}`);
  },

  /** セッションのメッセージ履歴を取得（カーソルベースページネーション） */
  async getMessages(sessionId: string, opts?: { before?: string; limit?: number }): Promise<{ messages: SessionMessage[]; hasMore: boolean }> {
    const params = new URLSearchParams();
    if (opts?.before) params.set('before', opts.before);
    if (opts?.limit) params.set('limit', String(opts.limit));
    const q = params.toString() ? `?${params.toString()}` : '';
    return request('GET', `/sessions/${sessionId}/messages${q}`);
  },

  /** Claude セッション推定情報を取得（5時間ギャップベース） */
  async getClaudeSession(sessionId: string): Promise<ClaudeSessionInfo> {
    return request('GET', `/sessions/${sessionId}/claude-session`);
  },

  /** スレッドの表示名を変更する（PATCH /api/sessions/:id） */
  async rename(sessionId: string, title: string): Promise<{ sessionId: string; title: string }> {
    return request('PATCH', `/sessions/${sessionId}`, { title });
  },

  /** 指定タブ(tabId)の current スレッドを切り替える（POST /api/sessions/:id/switch） */
  async switchThread(sessionId: string, tabId: string): Promise<ThreadSwitchResult> {
    return request('POST', `/sessions/${sessionId}/switch`, { tabId });
  },

  /** スレッドを既読にする（POST /api/sessions/:id/seen）。
   * body は不要（サーバー側が現在の lastAiAt を読んで書くため、クライアントからは値を渡さない）。
   * 戻り値の `seenAt` はサーバーが実際に書き込んだ値（`null` = まだ AI 応答が無いスレッド）。 */
  async markSeen(sessionId: string): Promise<{ seenAt: string | null }> {
    // body は `{}`（空オブジェクト）を明示的に送る。`undefined` にすると Content-Type: application/json
    // ヘッダーだけが残り、Fastify の JSON パーサーが空ボディを 400 にする事故
    // （`POST /api/notifications/read-all` で踏んだものと同種）を避けるため。
    return request('POST', `/sessions/${sessionId}/seen`, {});
  },
};

/** スレッド管理 サイクル3: スレッド一覧の1件分（server の GET /api/threads レスポンス要素と同一） */
export interface ThreadSummary {
  sessionId: string;
  title: string | null;
  projectId: string;
  projectName: string;
  machineName: string;
  machineOnline: boolean;
  aiTool: string;
  /** 作成元。旧サーバー応答では未定義のため UI は interactive として扱う。 */
  origin?: 'interactive' | 'mcp';
  status: 'active' | 'ended';
  lastActiveAt: string;
  firstUserMessage: string | null;
  /** 「(無題)」大量発生の根治 サイクルB: `[exec]`/`[w]`/`[teamexec]` タグを剥がしたユーザーメッセージ（先頭60字）。
   * サーバー都度導出・DB非永続化。旧サーバー応答には無いため `thread-list-rules.ts` 側で `??` フォールバックする。 */
  labelFromUser?: string | null;
  /** 「(無題)」大量発生の根治 サイクルB: 📊 contextInfo / 🔧 進捗マーカー行を除いた AI 応答の先頭60字。
   * サーバー都度導出・DB非永続化。 */
  labelFromAi?: string | null;
  /** スレッドタイトル自動命名（0033）: AI が付けた題名（表示は title > autoTitle）。旧サーバー・キルスイッチ OFF 時は無い。 */
  autoTitle?: string | null;
  /** スレッドタイトル自動命名（0033）: 引継ぎ元スレッドの題名（引継ぎスレッドのみ）。 */
  handoverFromTitle?: string | null;
  messageCount: number;
  isScoped: boolean;
  /** MCP ask サイクル: 'instruction'（従来の submit_instruction 経由）| 'question'（ask_project の質問）。
   * 旧サーバー応答には無いため `thread-list-rules.ts` 側で未定義時は 'instruction' 扱いにする。 */
  kind?: string;
  /** MCP ask サイクル: cancel_submission で取り消し済みかどうか。旧サーバー応答には無い。 */
  cancelled?: boolean;
  /** 会話履歴レール: 実行中判定（`isSessionRunning()` OR `inFlightTurns` の30分以内）。
   * 旧サーバー応答・キルスイッチ OFF 時には無い（undefined は `conversation-rail-rules.ts` の
   * `resolveConversationStatus` 側で false 相当に扱われる）。 */
  running?: boolean;
  /** 会話履歴レール: `role='ai'` の最新メッセージ時刻（未確認=緑✓ 判定用）。
   * まだ AI 応答が無いスレッドは `null`。旧サーバー応答・キルスイッチ OFF 時にはキー自体が無い
   * （`undefined`）。`conversation-rail-rules.ts` の `resolveConversationStatus` が
   * `undefined` のときだけ `lastActiveAt` にフォールバックする。 */
  lastAiAt?: string | null;
  /** 会話既読状態のサーバー管理化: このスレッドを最後に既読にした時点の `lastAiAt`
   * （= サーバー側 `Session.lastSeenAiAt`）。端末・ブラウザをまたいで同期するための出どころ。
   * まだ一度も既読化されていない／AI 応答が無いスレッドは `null`。
   * 旧サーバー応答・キルスイッチ OFF 時にはキー自体が無い（`undefined`）。
   * `running`/`lastAiAt` と同じ流儀で `conversation-rail-rules.ts` 側が解釈する。 */
  seenAt?: string | null;
  /** Usage 案件必須サイクル: スレッドの案件名（null = 案件なし。旧サーバーは undefined） */
  usageCase?: string | null;
  /** スレッド状態バッジ: 'executed'（exec 実行済み）| 'planned'（プラン提示済み・exec 待ち）|
   * 'answered'（質問に答えただけ）。AI 応答が1件も無ければ `null`（バッジなし）。
   * 旧サーバー応答・キルスイッチ OFF 時にはキー自体が無い（`undefined`）。 */
  turnState?: 'executed' | 'planned' | 'answered' | null;
}

/** POST /api/sessions/:id/switch のレスポンス */
export interface ThreadSwitchResult {
  sessionId: string;
  projectId: string;
  projectName: string;
  machineId: string;
  machineDisplayName: string;
  title: string | null;
}

/** POST /api/threads のレスポンス */
export interface ThreadCreateResult {
  sessionId: string;
  projectId: string;
  projectName: string;
  title: string | null;
}

// スレッド管理 サイクル3: /api/threads（一覧・新規作成）
export const threads = {
  /** スレッド一覧を取得（projectId 省略時はユーザーの全スレッド。Lite シェル v2 で使用） */
  async list(projectId?: string, limit?: number, origin?: 'interactive' | 'mcp'): Promise<{ threads: ThreadSummary[] }> {
    const params = new URLSearchParams();
    if (projectId) params.set('projectId', projectId);
    if (limit) params.set('limit', String(limit));
    if (origin) params.set('origin', origin);
    const q = params.toString() ? `?${params.toString()}` : '';
    return request('GET', `/threads${q}`);
  },

  /** 新規スレッド（= Session 行）を作成する。tabId を渡すとそのタブの current スレッドをこの新規スレッドに差し替える */
  async create(opts: { projectId: string; tabId?: string; title?: string }): Promise<ThreadCreateResult> {
    return request('POST', '/threads', opts);
  },
};

/** Claude セッション推定情報 */
export interface ClaudeSessionInfo {
  sessionStart: string | null;
  messageCount: number;
  totalInputTokens: number;
  totalOutputTokens: number;
  totalCacheReadTokens: number;
  totalCacheCreationTokens: number;
  elapsedMinutes: number;
  remainingMinutes: number;
}

// 履歴エクスポートAPI
export const history = {
  async getDates(projectId: string): Promise<{ dates: string[] }> {
    return request('GET', `/projects/${projectId}/history/dates`);
  },

  getDownloadUrl(projectId: string, date: string): string {
    const token = getToken();
    return `${API_BASE}/projects/${projectId}/history/${date}/download?token=${token}`;
  },
};

// エージェントドキュメント API
export interface AgentDocMeta {
  id: string;
  filename: string;
  mimeType: string;
  size: number;
  embeddingStatus: string;
  createdAt: string;
  updatedAt: string;
}

export const agentDocuments = {
  /** ドキュメント一覧を取得 */
  async list(machineId: string): Promise<{ documents: AgentDocMeta[] }> {
    return request('GET', `/machines/${machineId}/documents`);
  },

  /** ドキュメントをアップロード */
  async upload(machineId: string, files: Array<{ filename: string; content: string; mimeType: string; size: number }>): Promise<{ documents: Array<{ id: string; filename: string; size: number }> }> {
    return request('POST', `/machines/${machineId}/documents`, { files });
  },

  /** ドキュメントを削除 */
  async remove(machineId: string, docId: string): Promise<void> {
    await request('DELETE', `/machines/${machineId}/documents/${docId}`);
  },

  /** ダウンロード URL を取得 */
  getDownloadUrl(machineId: string, docId: string): string {
    const token = getToken();
    return `${API_BASE}/machines/${machineId}/documents/${docId}/download?token=${token}`;
  },
};

// ========================================
// チーム API
// ========================================

export interface TeamMemberInfo {
  id: string;
  projectId: string;
  projectName: string;
  description?: string;
  machineName: string;
  machineId: string;
  machineStatus: string;
  isReviewer: boolean;
  // クロスユーザー Team（Phase 1: ask のみ）: DEVRELAY_CROSS_TEAM が OFF、または同一ユーザーの
  // 行では一切付与されない（既存レスポンスと構造的に同一）。
  crossUser?: boolean;
  ownerUserId?: string;
  ownerName?: string;
  askAllowed?: boolean;
  execAllowed?: boolean;
}

export interface TeamInfo {
  id: string;
  name: string;
  createdAt: string;
  // 公開型 Team（Phase B）: DEVRELAY_CROSS_TEAM_PUBLISH が OFF の環境では一切付与されない
  // （既存レスポンスと構造的に同一）。付与時は 'private' | 'organization'。
  visibility?: 'private' | 'organization';
  subscriberCount?: number;
  members: TeamMemberInfo[];
}

export interface TeamsResponse {
  teams: TeamInfo[];
}

export interface OrgCandidate {
  userId: string;
  name: string;
  email: string | null;
}

export interface CrossTeamInviteInfo {
  id: string;
  teamId: string;
  teamName: string;
  status: 'pending' | 'accepted' | 'declined' | 'revoked';
  askRequested: boolean;
  createdAt: string;
}

export interface CrossTeamInboxInvite extends CrossTeamInviteInfo {
  inviterUserId: string;
  inviterName: string;
}

export interface CrossTeamOutboxInvite extends CrossTeamInviteInfo {
  inviteeUserId: string;
  inviteeName: string;
}

/** クロスユーザー Team（Phase 1）: 自分が公開している（grantee 側の）プロジェクト 1 件 */
export interface CrossTeamShare {
  teamMemberId: string;
  teamId: string; // #複数選択対応: 招待ピッカーで公開済みプロジェクトを除外するためのキー
  projectId: string; // 同上
  teamName: string;
  requesterName: string;
  projectName: string;
  machineName: string;
  askAllowed: boolean;
  execAllowed: boolean;
  createdAt: string;
}

/** 公開型 Team（Phase B）: `GET /api/teams/published` の 1 件 */
export interface PublishedTeam {
  teamId: string;
  teamName: string;
  publisherName: string;
  /** 公開可能メンバーの件数（又貸し防止で絞り込んだ後の件数。プロジェクト名は含まない） */
  projectCount: number;
  subscribed: boolean;
}

/** 公開型 Team（Phase B）: `GET /api/teams/:teamId/subscribers` の 1 件 */
export interface TeamSubscriber {
  userId: string;
  name: string;
  createdAt: string;
}

export const teams = {
  /** チーム一覧 */
  async list(): Promise<TeamsResponse> {
    return request('GET', '/teams');
  },

  /** チーム作成 */
  async create(name: string): Promise<{ id: string; name: string }> {
    return request('POST', '/teams', { name });
  },

  /** チーム削除 */
  async remove(teamId: string): Promise<void> {
    await request('DELETE', `/teams/${teamId}`);
  },

  /** メンバー追加 */
  async addMember(teamId: string, projectId: string): Promise<{ id: string }> {
    return request('POST', `/teams/${teamId}/members`, { projectId });
  },

  /** メンバー削除 */
  async removeMember(teamId: string, memberId: string): Promise<void> {
    await request('DELETE', `/teams/${teamId}/members/${memberId}`);
  },

  /** Team の一回レビュー担当を設定する（memberId=null で解除） */
  async setReviewer(teamId: string, memberId: string | null): Promise<void> {
    await request('PUT', `/teams/${teamId}/reviewer`, { memberId });
  },

  // --- クロスユーザー Team（Phase 1: ask のみ）。DEVRELAY_CROSS_TEAM が OFF の環境では
  // サーバー側が全て 404 を返すため、呼び出し側（TeamPage.tsx）は 404 を「機能無効」として扱う ---

  /** 同一組織内の招待候補ユーザー一覧（プロジェクト名は返らない） */
  async orgCandidates(): Promise<{ candidates: OrgCandidate[] }> {
    return request('GET', '/teams/org-candidates');
  },

  /** 自分宛・自分発のクロスユーザー Team 招待一覧 */
  async listInvites(): Promise<{ inbox: CrossTeamInboxInvite[]; outbox: CrossTeamOutboxInvite[] }> {
    return request('GET', '/teams/invites');
  },

  /** チームオーナーが同一組織内の別ユーザーを招待する */
  async invite(teamId: string, inviteeUserId: string): Promise<{ id: string; status: string }> {
    return request('POST', `/teams/${teamId}/invites`, { inviteeUserId });
  },

  /** 受入側が招待を承認し、自分のプロジェクトを（複数）選ぶ */
  async acceptInvite(inviteId: string, projectIds: string[]): Promise<{ teamMemberIds: string[]; skipped: number }> {
    return request('POST', `/teams/invites/${inviteId}/accept`, { projectIds });
  },

  /** 受入側が招待を辞退する */
  async declineInvite(inviteId: string): Promise<void> {
    await request('POST', `/teams/invites/${inviteId}/decline`);
  },

  /** 送信側が未承認の招待を取り消す */
  async revokeInvite(inviteId: string): Promise<void> {
    await request('DELETE', `/teams/invites/${inviteId}`);
  },

  /** クロスユーザー Team の同意を取り消す（Team オーナー・grantee どちらからでも） */
  async revokeGrant(memberId: string): Promise<void> {
    await request('DELETE', `/teams/members/${memberId}/grant`);
  },

  /** 自分が公開している（grantee 側の）プロジェクト一覧（「誰に何を公開しているか」の確認用） */
  async sharedByMe(): Promise<{ shares: CrossTeamShare[] }> {
    return request('GET', '/teams/shared-by-me');
  },

  // --- 公開型 Team（Phase B: WebUI）。DEVRELAY_CROSS_TEAM_PUBLISH が OFF の環境では
  // サーバー側が全て 404 を返すため、呼び出し側（TeamPage.tsx）は 404 を「機能無効」として扱う ---

  /** チームの公開設定を変更する（Team オーナーのみ） */
  async setVisibility(teamId: string, visibility: 'private' | 'organization'): Promise<{ visibility: string; publishableCount: number }> {
    return request('PATCH', `/teams/${teamId}/visibility`, { visibility });
  },

  /** 同一組織内で公開されているチーム一覧（自分が所有するチームは除く） */
  async listPublished(): Promise<{ teams: PublishedTeam[] }> {
    return request('GET', '/teams/published');
  },

  /** チームを購読する */
  async subscribe(teamId: string): Promise<{ subscriptionId: string }> {
    return request('POST', `/teams/${teamId}/subscribe`);
  },

  /** 自分の購読を解除する */
  async unsubscribe(teamId: string): Promise<void> {
    await request('DELETE', `/teams/${teamId}/subscribe`);
  },

  /** 購読者一覧（Team オーナーのみ） */
  async listSubscribers(teamId: string): Promise<{ subscribers: TeamSubscriber[] }> {
    return request('GET', `/teams/${teamId}/subscribers`);
  },

  /** Team オーナーが特定の購読者を強制的に取り消す */
  async removeSubscriber(teamId: string, userId: string): Promise<void> {
    await request('DELETE', `/teams/${teamId}/subscribers/${userId}`);
  },
};

// ========================================
// クロスユーザー Team Phase C（購読/借用プロジェクトへの質問）API
// ========================================

/** サイクルC3a-1: `GET /api/cross-team/ask-targets` の project 行に乗る記憶状態。
 *  `DEVRELAY_CROSS_ASK_RESET` が OFF のサーバーではキー自体が付かない（省略時は「未提供」扱い）。 */
export interface CrossAskMemory {
  /** resume が効く見込み（宛先が覚えている） */
  remembers: boolean;
  reason?: 'featureOff' | 'isolationOff' | 'agentOutdated' | 'aiUnsafe';
  /** false = 質問自体が断られる見込み */
  askable: boolean;
  askDenyReason?: 'agent_outdated' | 'ai_unsafe';
  /** 現世代の往復数。世代が無ければ 0 */
  turns?: number;
  /** 自動リセットの目安（`DEVRELAY_CROSS_ASK_RESUME_MAX_TURNS` の解決値） */
  maxTurns?: number;
}

/** `GET /api/cross-team/ask-targets` の 1 プロジェクト分。 */
export interface CrossAskProject {
  projectId: string;
  label: string;
  teamId: string;
  teamName: string;
  origin: 'invite' | 'subscription';
  execAllowed: false;
  memory?: CrossAskMemory;
}

export interface CrossAskMachineGroup {
  machineId: string;
  machineName: string;
  status: 'online' | 'offline';
  projects: CrossAskProject[];
}

export interface CrossAskOwnerGroup {
  ownerLabel: string;
  machines: CrossAskMachineGroup[];
}

export const crossTeamChat = {
  /** 購読/借用プロジェクト一覧（Agents ツリー用）。機能 OFF なら 404（呼び出し側で catch して空扱いにする）。 */
  async listTargets(): Promise<{ groups: CrossAskOwnerGroup[] }> {
    return request('GET', '/cross-team/ask-targets');
  },

  /** クロス ask の履歴（自分が投げた質問と自分に返ってきた回答だけ）。既存 getMessages と同形。 */
  async getMessages(projectId: string, opts?: { before?: string; limit?: number }): Promise<{ messages: SessionMessage[]; hasMore: boolean }> {
    const params = new URLSearchParams();
    if (opts?.before) params.set('before', opts.before);
    if (opts?.limit) params.set('limit', String(opts.limit));
    const q = params.toString() ? `?${params.toString()}` : '';
    return request('GET', `/cross-team/projects/${projectId}/messages${q}`);
  },

  /**
   * クロス ask の記憶をリセットする（新しい会話を始める）。body なし POST のため
   * 第三引数（body）を渡さないこと（`request()` が `hasBody` を自動判定するため、渡すと
   * 空オブジェクトでも Content-Type が付き、body 無し POST の規約から外れる）。
   * 機能 OFF（`DEVRELAY_CROSS_ASK_RESET=0`）なら 404。
   */
  async resetMemory(projectId: string): Promise<{ success: true; hadMemory: boolean; purgedGenerations: number }> {
    return request('POST', `/cross-team/projects/${projectId}/reset`);
  },
};

// ========================================
// 組織（エンタープライズモード）API
// ========================================

/** 組織内ロール（統制 v2 で manager を追加） */
export type OrgRole = 'admin' | 'manager' | 'member';

/** 自分の所属組織情報。member には orgCode が含まれない */
export interface OrgInfo {
  name: string;
  role: OrgRole;
  hasLogo: boolean;
  orgCode?: string; // admin のみ
}

/** 組織メンバー情報（admin 閲覧用） */
export interface OrgMember {
  userId: string;
  email: string | null;
  name: string | null;
  role: OrgRole;
  createdAt: string;
  isSelf: boolean;
  /** 割り当てられた manager 数（member のみ、それ以外 null）。0 ならコマンド発行不可 */
  managerCount: number | null;
  /** 組織AIデフォルトのロックを個別解除されているか（#372。admin は常に実質 true 扱いだが値はそのまま） */
  canOverrideAiSettings: boolean;
}

/** 組織AIデフォルトのキー（<tool>_model_<plan|exec>）→ モデル ID のマップ */
export type OrgAiModelDefaults = Record<string, string>;

/** メンバーアクティビティ（監視用） */
export interface OrgActivity {
  userId: string;
  email: string | null;
  name: string | null;
  role: OrgRole;
  sessionCount: number;
  buildCount: number;
  onlineMachines: number;
  lastActiveAt: string | null;
}

/** 監督対象ユーザー（my-members 用の簡易情報） */
export interface OrgSupervisedMember {
  userId: string;
  email: string | null;
  name: string | null;
}

/** メンバーの活動セッション（統制 v3 #270、要約付き） */
export interface OrgMemberSession {
  id: string;
  aiTool: string;
  status: string;
  startedAt: string;
  endedAt: string | null;
  summary: string | null;
  summarizedAt: string | null;
  projectName: string;
  machineName: string;
  messageCount: number;
  preview: string;
}

/** セッションの会話メッセージ（全文表示用） */
export interface OrgSessionMessage {
  id: string;
  role: string;
  content: string;
  platform: string;
  createdAt: string;
}

/** 会話全文レスポンス */
export interface OrgSessionMessagesResponse {
  session: {
    id: string;
    startedAt: string;
    endedAt: string | null;
    summary: string | null;
    projectName: string;
    machineName: string;
  };
  messages: OrgSessionMessage[];
}

/** 監視監査ログの1件（統制 v3 #270） */
export interface OrgAuditLogEntry {
  id: string;
  action: string;
  detail: string | null;
  createdAt: string;
  viewerUserId: string;
  targetUserId: string;
  viewer: { email: string | null; name: string | null };
  target: { email: string | null; name: string | null };
}

export const org = {
  /** 自分の所属組織を取得（未所属なら organization: null） */
  async me(): Promise<{ organization: OrgInfo | null }> {
    return request('GET', '/org/me');
  },

  /** 組織作成（作成者が admin になる） */
  async create(name: string, joinPassword: string): Promise<{ organization: OrgInfo }> {
    return request('POST', '/org', { name, joinPassword, makeMeAdmin: true });
  },

  /** 組織に参加（組織ID + 参加パスワード） */
  async join(orgCode: string, joinPassword: string): Promise<{ organization: OrgInfo }> {
    return request('POST', '/org/join', { orgCode, joinPassword });
  },

  /** 組織から脱退 */
  async leave(): Promise<void> {
    await request('POST', '/org/leave');
  },

  /** 参加パスワード変更（admin） */
  async changePassword(joinPassword: string): Promise<void> {
    await request('PATCH', '/org/password', { joinPassword });
  },

  /** ロゴ画像 URL（token 付き。左上表示用） */
  getLogoUrl(): string {
    const token = getToken();
    return `${API_BASE}/org/logo${token ? `?token=${token}` : ''}`;
  },

  /** ロゴ登録（admin。dataUrl は base64 data URL） */
  async uploadLogo(dataUrl: string): Promise<{ ok: boolean; hasLogo: boolean }> {
    return request('PUT', '/org/logo', { dataUrl });
  },

  /** ロゴ削除（admin） */
  async removeLogo(): Promise<{ ok: boolean; hasLogo: boolean }> {
    return request('DELETE', '/org/logo');
  },

  /** メンバー一覧（admin） */
  async listMembers(): Promise<{ members: OrgMember[] }> {
    return request('GET', '/org/members');
  },

  /** メンバー削除（admin） */
  async removeMember(userId: string): Promise<void> {
    await request('DELETE', `/org/members/${userId}`);
  },

  /** メンバー role 変更（admin） */
  async updateRole(userId: string, role: OrgRole): Promise<void> {
    await request('PATCH', `/org/members/${userId}`, { role });
  },

  /** メンバーの組織AIデフォルト個別上書き許可を切替（admin、#372） */
  async updateMemberAiOverride(userId: string, allowed: boolean): Promise<void> {
    await request('PATCH', `/org/members/${userId}`, { canOverrideAiSettings: allowed });
  },

  /** メンバーアクティビティ監視（admin=全員 / manager=担当のみ） */
  async activity(): Promise<{ activity: OrgActivity[] }> {
    return request('GET', '/org/activity');
  },

  /** 指定 member の担当 manager 一覧（admin） */
  async getManagers(userId: string): Promise<{ managerUserIds: string[] }> {
    return request('GET', `/org/members/${userId}/managers`);
  },

  /** 指定 member の担当 manager を全置換（admin） */
  async setManagers(userId: string, managerUserIds: string[]): Promise<{ ok: boolean; managerUserIds: string[] }> {
    return request('PUT', `/org/members/${userId}/managers`, { managerUserIds });
  },

  /** 自分が監督するユーザー一覧（admin=組織全 member / manager=担当のみ） */
  async myMembers(): Promise<{ members: OrgSupervisedMember[] }> {
    return request('GET', '/org/my-members');
  },

  /** 対象メンバーのセッション一覧（統制 v3 #270、要約付き・検索/期間絞り込み対応） */
  async memberSessions(
    userId: string,
    opts: { offset?: number; limit?: number; q?: string; from?: string; to?: string; includeEmpty?: boolean } = {},
  ): Promise<{ total: number; sessions: OrgMemberSession[] }> {
    const params = new URLSearchParams();
    if (opts.offset) params.set('offset', String(opts.offset));
    if (opts.limit) params.set('limit', String(opts.limit));
    if (opts.q) params.set('q', opts.q);
    if (opts.from) params.set('from', opts.from);
    if (opts.to) params.set('to', opts.to);
    if (opts.includeEmpty) params.set('includeEmpty', '1');
    const qs = params.toString();
    return request('GET', `/org/members/${userId}/sessions${qs ? `?${qs}` : ''}`);
  },

  /** 未要約セッションを閲覧者のキーで一括 AI 要約（最大10件/回） */
  async summarizeSessions(
    userId: string,
    sessionIds: string[],
  ): Promise<{ results: { sessionId: string; summary: string | null }[] }> {
    return request('POST', `/org/members/${userId}/sessions/summarize`, { sessionIds });
  },

  /** セッションの会話全文を取得 */
  async sessionMessages(sessionId: string): Promise<OrgSessionMessagesResponse> {
    return request('GET', `/org/sessions/${sessionId}/messages`);
  },

  /** 監視監査ログ一覧（admin のみ） */
  async auditLog(offset = 0, limit = 50): Promise<{ total: number; logs: OrgAuditLogEntry[] }> {
    return request('GET', `/org/audit-log?offset=${offset}&limit=${limit}`);
  },

  /** 許可 IP レンジ取得（admin、#285）。現在の接続元 IP も返る */
  async getIpRanges(): Promise<{ allowedIpRanges: string[]; currentIp: string }> {
    return request('GET', '/org/ip-ranges');
  },

  /**
   * 許可 IP レンジ設定（admin、#285）。
   * force=true で「現在 IP がレンジ外」の締め出し警告を無視して強制保存。
   * 締め出し警告時はサーバーが 400 { error:'lockout_warning', message, currentIp } を返すため
   * 呼び出し側で捕捉して確認ダイアログを出すこと。
   */
  async setIpRanges(
    allowedIpRanges: string[],
    force = false,
  ): Promise<{ ok: boolean; allowedIpRanges: string[]; currentIp: string }> {
    return request('PUT', '/org/ip-ranges', { allowedIpRanges, force });
  },

  /** 組織AIデフォルト取得（メンバー全員が閲覧可、#372）。自分がロック中かどうかも返る。
   * 組織プロバイダー強制サイクル: `providerControlEnabled` が false のときはキルスイッチ OFF
   * なので、プロバイダー側のロック表示（🔒 組織既定・disabled）を一切出してはいけない。 */
  async getAiDefaults(): Promise<{
    aiModelDefaults: OrgAiModelDefaults;
    canOverrideAiSettings: boolean;
    role: OrgRole;
    providerControlEnabled: boolean;
  }> {
    return request('GET', '/org/ai-defaults');
  },

  /** 組織AIデフォルト設定（admin のみ、#372。プロバイダー7キーにも対応）。値を空文字にするとそのキーをクリアする */
  async updateAiDefaults(
    aiModelDefaults: OrgAiModelDefaults,
  ): Promise<{ ok: boolean; aiModelDefaults: OrgAiModelDefaults; providerControlEnabled: boolean }> {
    return request('PUT', '/org/ai-defaults', { aiModelDefaults });
  },

  /** 案件タグ組織設定取得（メンバー全員が閲覧可、2026-12-05）。orgMode が null なら「サーバー既定に従う」 */
  async getUsageCase(): Promise<{ orgMode: UsageCaseMode | null; mode: UsageCaseMode; role: OrgRole }> {
    return request('GET', '/org/usage-case');
  },

  /** 案件タグ組織設定変更（admin のみ、2026-12-05）。mode に null を渡すと未設定（サーバー既定）に戻す */
  async setUsageCase(mode: UsageCaseMode | null): Promise<{ ok: boolean; orgMode: UsageCaseMode | null; mode: UsageCaseMode }> {
    return request('PUT', '/org/usage-case', { mode });
  },

  /** 機能設定の組織単位化: 取得（メンバー全員。未所属は 404） */
  async getFeatures(): Promise<OrgFeaturesResponse> {
    return request('GET', '/org/features');
  },

  /** 機能設定の組織単位化: 指定キーのみ更新（admin のみ。null で未設定に戻す） */
  async setFeatures(values: Partial<Record<OrgFeatureKey, boolean | number | null>>): Promise<OrgFeaturesResponse> {
    return request('PUT', '/org/features', { values });
  },
};

// DevRelay Sites Phase 1-A: 公開 site 一覧・ヘルス（システム管理者限定・read-only）
export type SiteConfidence = 'confirmed' | 'conditional' | 'inferred' | 'unknown';
export type SiteKind = 'testflight' | 'reverse_proxy' | 'file_server' | 'php' | 'other';
export type SiteHealthState = 'up' | 'degraded' | 'down' | 'unknown';

export interface SiteEvidence<T> {
  value: T | null;
  confidence: SiteConfidence;
  source: string;
  note?: string;
}

export interface SiteWarning {
  code: string;
  severity: 'error' | 'warn' | 'info';
  message: string;
}

export interface SiteProjectCandidate {
  id: string;
  name: string;
  displayName: string | null;
  path: string;
  machineName: string;
  confidence: SiteConfidence;
  reason: string;
}

export interface SiteHealth {
  state: SiteHealthState;
  httpStatus: number | null;
  latencyMs: number | null;
  checkedAt: string | null;
  error: string | null;
}

export interface SiteRecord {
  host: string;
  aliases: string[];
  kind: SiteKind;
  configSource: string | null;
  upstream: SiteEvidence<{ dial: string; port: number | null }>;
  staticRoot: SiteEvidence<string>;
  hasAccessLog: boolean;
  listen: SiteEvidence<{ bind: string; uid: number; unixUser: string | null; cgroupUnit: string | null }>;
  process: SiteEvidence<{ pid: number; cwd: string | null; cmdline: string }>;
  testflight: SiteEvidence<{
    id: string;
    name: string;
    port: number;
    directory: string;
    status: string;
    template: string | null;
    ownerUserId: string;
    createdAt: string;
  }>;
  directories: {
    registered: SiteEvidence<string>;
    runtime: SiteEvidence<string>;
    candidates: SiteProjectCandidate[];
  };
  project: SiteEvidence<{ id: string; name: string; displayName: string | null; path: string; machineName: string }>;
  machine: SiteEvidence<{ id: string; name: string; online: boolean }>;
  git: SiteEvidence<{ branch: string | null; head: string | null; remote: string | null }>;
  health: SiteHealth;
  warnings: SiteWarning[];
  /** Phase 1-B: アクセス解析統計。ログ未導入 site や集計未完了時は null。 */
  stats: SiteStats | null;
}

// DevRelay Sites Phase 1-B: アクセス解析（PV/UU/Referer/UTM/bot/4xx5xx）
export interface SiteStatsCoverage {
  requestedDays: 30;
  oldestCoveredDate: string | null;
  coveredDays: number;
  complete: boolean;
  truncated: boolean;
  truncatedReason: 'byte_budget' | 'log_retention' | 'gap_detected' | null;
  measuredSince: string | null;
  /** day bucket 集計の基準タイムゾーン（B2-0 修正3。常に 'Asia/Tokyo'）。 */
  timeZone: 'Asia/Tokyo';
}

export interface SiteDailyPv {
  date: string;
  count: number | null;
}

export interface SiteStatsCountEntry {
  key: string;
  count: number;
}

export interface SiteStats {
  today: { pv: number; uu: number | null; uuTruncated: boolean };
  last7d: { pv: number };
  last30d: { pv: number; daily: SiteDailyPv[] };
  topPaths: SiteStatsCountEntry[];
  referers: SiteStatsCountEntry[];
  utm: { source: SiteStatsCountEntry[]; medium: SiteStatsCountEntry[]; campaign: SiteStatsCountEntry[] };
  botRatio: number | null;
  status4xx: number;
  status5xx: number;
  detailTruncated: boolean;
  coverage: SiteStatsCoverage;
  excludedByRules: boolean;
}

export interface SitesMeta {
  caddyAdminReachable: boolean;
  ssAvailable: boolean;
  hostname: string;
  healthEnabled: boolean;
  lastHealthRunAt: string | null;
  counts: { up: number; degraded: number; down: number; unknown: number; withoutAccessLog: number };
  orphans: Array<{ kind: 'testflight-row-no-caddy' | 'directory-only'; name: string; path: string; status?: string }>;
  unmeasuredCount: number;
  statsReady: boolean;
  /** day bucket 集計の基準タイムゾーン（B2-0 修正3。常に 'Asia/Tokyo'）。 */
  timeZone: 'Asia/Tokyo';
}

export const sites = {
  /** 一覧取得。`refresh:true` でサーバー側 60 秒キャッシュを無視して再取得する。 */
  async list(refresh = false): Promise<{ sites: SiteRecord[]; generatedAt: string; meta: SitesMeta }> {
    return request('GET', `/sites${refresh ? '?refresh=1' : ''}`);
  },

  /** 1 site の詳細（Git・process・Project 候補一覧など、一覧より詳しい情報を含む）。 */
  async get(host: string): Promise<SiteRecord> {
    return request('GET', `/sites/${encodeURIComponent(host)}`);
  },

  /** 即時ヘルスチェック（読み取り専用の外向き HTTP GET を 1 回打つだけ）。 */
  async healthCheck(host: string): Promise<SiteHealth> {
    return request('POST', `/sites/${encodeURIComponent(host)}/health-check`);
  },

  /** 全体メタ情報（Caddy Admin API 到達性・ヘルスチェック有効状態・orphan 一覧等）。 */
  async meta(): Promise<SitesMeta> {
    return request('GET', '/sites/_meta');
  },

  /** Phase 1-B: 1 site のアクセス解析統計。ログ未導入・集計未完了時は `stats: null`。 */
  async stats(host: string): Promise<{ host: string; stats: SiteStats | null }> {
    return request('GET', `/sites/${encodeURIComponent(host)}/stats`);
  },
};

// ========================================
// 高辻ナレッジ サイクル3 — 検索 / スレッド閲覧 API（WebUI）
// ========================================

/** `GET /api/knowledge/search` の viewer（自分の権限）。組織なしでも 200（readLevel:0 等）。 */
export interface KnowledgeSearchViewer {
  readLevel: number;
  compartments: string[];
  /** 組織に所属しているか。false なら「自分の会話のみ検索されます」表示に使う。 */
  organization: boolean;
}

export interface KnowledgeCoverage {
  keyword: boolean;
  vector: boolean;
  vectorSkippedReason?: string;
}

/**
 * 検索結果 1 件。`id` は無い（同一性は `sessionId` + `aiMessageId`）。
 * 日時フィールドは `occurredAt`（`createdAt` ではない）。
 */
export interface KnowledgeSearchResultItem {
  rank: number;
  score: number;
  matchedBy: Array<'keyword' | 'vector'>;
  sessionId: string;
  threadTitle: string | null;
  kind: string | null;
  projectId: string;
  projectName: string;
  aiTool: string;
  aiMessageId: string;
  userMessageId: string | null;
  occurredAt: string;
  snippet: string;
  chunkIndex: number;
  chunkCount: number;
  ownerUserId: string;
  ownerName: string;
  isOwn: boolean;
  level: number;
  compartment: string | null;
}

/** `GET /api/knowledge/search` の 200 レスポンス。`hint` は無い（MCP `search_knowledge` 専用）。 */
export interface KnowledgeSearchResponse {
  viewer: KnowledgeSearchViewer;
  query: string;
  mode: 'hybrid' | 'keyword' | 'vector';
  coverage: KnowledgeCoverage;
  total: number;
  results: KnowledgeSearchResultItem[];
}

/** `GET /api/knowledge/threads/:sessionId` の `messages[]` 1 件。日時フィールドは `timestamp`。 */
export interface KnowledgeThreadMessage {
  id: string;
  role: string;
  content: string;
  truncated: boolean;
  truncatedSide?: 'head' | 'tail';
  timestamp: string;
}

export interface KnowledgeThread {
  sessionId: string;
  threadTitle: string | null;
  kind: string | null;
  projectId: string;
  projectName: string;
  ownerUserId: string;
  ownerName: string;
  isOwn: boolean;
  level: number;
  compartment: string | null;
  messages: KnowledgeThreadMessage[];
  count: number;
  hasMore: boolean;
}

export const knowledge = {
  /**
   * `buildKnowledgeSearchQuery()`（`lib/knowledge-search-rules.ts`）の出力をそのまま渡す
   * （空値を出さない組み立てを 1 箇所に集約しているため、ここでは文字列操作をしない）。
   * killswitch（`DEVRELAY_KNOWLEDGE=0`）時は 404 `{error: 'Knowledge search is disabled...'}`
   * が `Error` として throw される（`isKnowledgeDisabledError()` で判定する）。
   */
  async search(queryEntries: Array<[string, string]>): Promise<KnowledgeSearchResponse> {
    const params = new URLSearchParams(queryEntries);
    return request('GET', `/knowledge/search?${params.toString()}`);
  },

  /**
   * `buildThreadPageRequest()`（`lib/knowledge-search-rules.ts`）の出力をそのまま渡す。
   * 不可視・不存在のどちらも 404 `{error: 'Thread not found or not visible'}`（同一文言）。
   */
  async getThread(
    sessionId: string,
    page: { limit?: number; before?: string; after?: string; tail?: boolean }
  ): Promise<KnowledgeThread> {
    const params = new URLSearchParams();
    if (page.limit !== undefined) params.set('limit', String(page.limit));
    if (page.before) params.set('before', page.before);
    if (page.after) params.set('after', page.after);
    if (page.tail) params.set('tail', 'true');
    const qs = params.toString();
    return request('GET', `/knowledge/threads/${encodeURIComponent(sessionId)}${qs ? `?${qs}` : ''}`);
  },

  /**
   * 高辻ナレッジ サイクル4: `POST /api/knowledge/answer`。
   * killswitch（`DEVRELAY_KNOWLEDGE_ANSWER=0`）時は 404 `{error: 'Knowledge answer is disabled...'}`
   * が `Error` として throw される（`isKnowledgeAnswerDisabledError()` で判定する）。鍵未設定時は
   * 200 で返るが `delivery:'http'` のレスポンス自体がエラー文言を含むのではなく、サーバーが
   * 503 を返す（`isKnowledgeAnswerKeyMissingError()` で判定する）。
   * レスポンスは常にステータス 200（`delivery` で分岐）。`stream:true` かつ利用者の WS が接続中なら
   * `{ delivery: 'ws', answerId }` を即返し、以降は WS の `knowledge:answer:*` で配信される。
   */
  async answer(req: KnowledgeAnswerRequest): Promise<KnowledgeAnswerResponse> {
    return request('POST', '/knowledge/answer', req);
  },
};

/** `POST /api/knowledge/answer` のリクエストボディ。`searchKnowledge` と同形のフィルタを渡す。 */
export interface KnowledgeAnswerRequest {
  answerId: string;
  question: string;
  stream: boolean;
  /** WS 配信先の特定に使う（`useWebSocket` が張っているソケットと同じ tabId を渡すこと）。 */
  tabId?: string;
  mode?: string;
  scope?: string;
  projectId?: string;
  kind?: string;
  compartment?: string;
  maxLevel?: number;
  since?: string;
  until?: string;
  limit?: number;
  /** サイクル4.5: 追い質問（会話継続）。`lib/knowledge-answer-rules.ts` の `buildFollowUpRequest` が組み立てる。 */
  history?: { question: string; answer: string }[];
  knownSources?: { sourceType: string; sourceId: string; sessionId: string; ref: number }[];
  previousQuestion?: string;
}

/**
 * `POST /api/knowledge/answer` の 1 件の根拠ソース。カード番号（`rank`）＝本文中の [n]。
 * サイクル4.5: `ref`（会話一意の番号。会話でないときは `rank` と同値）/`projectId`/`isOwn` を追加。
 */
export interface KnowledgeAnswerSource {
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

/** `POST /api/knowledge/answer` の完成結果（`delivery:'http'` のレスポンス本体、または WS `knowledge:answer:done` の payload と同形）。 */
export interface KnowledgeAnswerDoneResult {
  answerId: string;
  answer: string;
  sources: KnowledgeAnswerSource[];
  model: string;
  provider: string;
  usage?: { input: number; output: number };
  context: { items: number; omitted: number; chars: number };
  elapsedMs: number;
  audited: boolean;
}

/** `POST /api/knowledge/answer` のレスポンス（`delivery` で分岐する判別可能ユニオン）。 */
export type KnowledgeAnswerResponse =
  | { delivery: 'ws'; answerId: string }
  | ({ delivery: 'http' } & KnowledgeAnswerDoneResult);

// ========================================
// 高辻ナレッジ サイクル3 — 人の権限 / 案件・スレッドの機密度 API（WebUI）
// ========================================

/** `GET /api/org/clearance` の 1 行（admin / manager のみ閲覧可）。 */
export interface ClearanceMember {
  userId: string;
  email: string | null;
  name: string | null;
  role: OrgRole;
  readLevel: number;
  writeLevel: number;
  compartments: string[];
}

/** `GET/PUT /api/org/members/:userId/clearance` のボディ（自分自身は組織なしでも 200）。 */
export interface MemberClearance {
  userId: string;
  readLevel: number;
  writeLevel: number;
  compartments: string[];
}

/** 案件/スレッドの機密度（raw 値のみ。`null` = 継承）。 */
export interface ClassificationValue {
  level: number | null;
  compartment: string | null;
}

/** スレッドの機密度（raw 値 + 実効値）。 */
export interface ThreadClassification extends ClassificationValue {
  effectiveLevel: number;
  effectiveCompartment: string | null;
}

/** 機密度 PUT のレスポンス（変更前後のスナップショット）。 */
export interface ClassificationChangeResult<T> {
  before: T;
  after: T;
}

export const clearance = {
  /** admin / manager のみ（member は 403 `管理者またはマネージャー権限が必要です`）。 */
  async listOrg(): Promise<{ members: ClearanceMember[] }> {
    return request('GET', '/org/clearance');
  },

  /**
   * 自分自身は常に 200（組織なしでも `{readLevel:0, writeLevel:0, compartments:[]}`）。
   * 他人は同組織 admin のみ（それ以外は 403 `管理者権限が必要です`）。
   */
  async getMember(userId: string): Promise<MemberClearance> {
    return request('GET', `/org/members/${encodeURIComponent(userId)}/clearance`);
  },

  /** admin のみ。3 フィールドとも必須（省略不可。`validateClearanceDraft()` が常に揃えて返す）。 */
  async setMember(
    userId: string,
    body: { readLevel: number; writeLevel: number; compartments: string[] }
  ): Promise<MemberClearance> {
    return request('PUT', `/org/members/${encodeURIComponent(userId)}/clearance`, body);
  },

  /** 組織内で使われている案件名の一覧（組織なしは 404 `組織に所属していません`）。 */
  async compartments(): Promise<{ compartments: string[] }> {
    return request('GET', '/org/compartments');
  },

  async getProjectClassification(projectId: string): Promise<ClassificationValue> {
    return request('GET', `/projects/${encodeURIComponent(projectId)}/classification`);
  },

  /**
   * 省略 = 変更なし、`null` = 継承へ戻す（`buildClassificationPatch()` が組み立てる）。
   * 権限エラーは 403 ではなく 400 で返る点に注意（呼び出し側はステータスで分岐しないこと）。
   */
  async setProjectClassification(
    projectId: string,
    patch: { level?: number | null; compartment?: string | null }
  ): Promise<ClassificationChangeResult<ClassificationValue>> {
    return request('PUT', `/projects/${encodeURIComponent(projectId)}/classification`, patch);
  },

  async getThreadClassification(sessionId: string): Promise<ThreadClassification> {
    return request('GET', `/threads/${encodeURIComponent(sessionId)}/classification`);
  },

  /** 省略 = 変更なし、`null` = 継承へ戻す。権限エラーは 403 ではなく 400 で返る点に注意。 */
  async setThreadClassification(
    sessionId: string,
    patch: { level?: number | null; compartment?: string | null }
  ): Promise<ClassificationChangeResult<ThreadClassification>> {
    return request('PUT', `/threads/${encodeURIComponent(sessionId)}/classification`, patch);
  },
};

// ポータル サイクル P1: 資料・ニュース・全体課題（ログイン不要）と自分の TODO（ログイン必須）
export interface PortalTodo {
  id: string;
  text: string;
  done: boolean;
  doneAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export const portal = {
  /** 応答は portal-rules の normalize* で正規化して使う */
  async docs(): Promise<unknown> {
    return request('GET', '/portal/docs');
  },
  async news(): Promise<unknown> {
    return request('GET', '/portal/news');
  },
  async issues(): Promise<unknown> {
    return request('GET', '/portal/issues');
  },
  async listTodos(): Promise<{ items: PortalTodo[] }> {
    return request('GET', '/portal/todos');
  },
  async addTodo(text: string): Promise<{ item: PortalTodo }> {
    return request('POST', '/portal/todos', { text });
  },
  async updateTodo(id: string, patch: { text?: string; done?: boolean }): Promise<{ item: PortalTodo }> {
    return request('PATCH', `/portal/todos/${encodeURIComponent(id)}`, patch);
  },
  async deleteTodo(id: string): Promise<{ ok: boolean }> {
    return request('DELETE', `/portal/todos/${encodeURIComponent(id)}`);
  },
};

// 機能一覧（システム管理者限定）
export type FeatureDecisionValue = 'keep' | 'drop' | 'hold';

export interface FeatureDecision {
  decision: FeatureDecisionValue | null;
  memo: string;
  updatedAt: string;
}

export interface FeatureRow {
  id: string;
  category: string;
  name: string;
  description: string;
  screens?: string[];
  commandLabel?: string;
  mcpTools?: string[];
  skills?: string[];
  env?: string[];
  settingKeys?: string[];
  usage: { recent: number | null; total: number; lastAt: string | null; label: string } | null;
  usageError: boolean;
  state: { status: 'on' | 'off' | 'always'; note?: string };
}

export const features = {
  async list(): Promise<{ features: FeatureRow[]; decisions: Record<string, FeatureDecision>; windowDays: number }> {
    return request('GET', '/features');
  },
  async saveDecision(
    id: string,
    patch: { decision?: FeatureDecisionValue | null; memo?: string },
  ): Promise<{ decision: FeatureDecision | null }> {
    return request('PUT', `/features/${encodeURIComponent(id)}/decision`, patch);
  },
};

// ---------------------------------------------------------------------------
// タスク（定期実行）
// ---------------------------------------------------------------------------

export interface ScheduledTaskItem {
  id: string;
  name: string;
  description: string;
  prompt: string;
  cron: string;
  timezone: string;
  projectId: string;
  /** 実行先の表示名。null = 実行先なし */
  targetName: string | null;
  /** 実行先の機体で AI の質問が有効か（注意書き用） */
  askEnabled: boolean;
  graceMinutes: number;
  timeoutMinutes: number;
  enabled: boolean;
  /** MCP から登録して未確認。確認するまで有効化も実行もできない */
  needsReview?: boolean;
  autoStoppedAt: string | null;
  nextRunAt: string | null;
  activeState: 'waiting' | 'running' | null;
  activeReason: string | null;
  lastOutcome: string | null;
  lastRunAt: string | null;
  needsAttention: boolean;
}

export interface ScheduledTaskRunItem {
  id: string;
  scheduledFor: string;
  trigger: 'schedule' | 'manual';
  state: 'pending' | 'sending' | 'running' | 'done';
  outcome: string | null;
  reason: string | null;
  sentAt: string | null;
  startedAt: string | null;
  endedAt: string | null;
  machineName: string | null;
  projectId: string | null;
  projectName: string | null;
  sessionId: string | null;
  promptSent: string | null;
  responseHead: string | null;
}

export interface ScheduledTaskForm {
  name: string;
  description: string;
  prompt: string;
  cron: string;
  timezone: string;
  projectId: string;
  graceMinutes: number;
  timeoutMinutes: number;
}

export interface TaskTargetOption {
  projectId: string;
  label: string;
  selectable: boolean;
  reason: string | null;
  askEnabled: boolean;
}

export const tasks = {
  /** 機能が使えるか。旧サーバー（404）や通信失敗は「使えない」扱い */
  async isEnabled(): Promise<boolean> {
    try {
      return (await request<{ enabled: boolean }>('GET', '/tasks/status')).enabled === true;
    } catch {
      return false;
    }
  },
  list(): Promise<{ tasks: ScheduledTaskItem[] }> {
    return request('GET', '/tasks');
  },
  targets(): Promise<{ targets: TaskTargetOption[] }> {
    return request('GET', '/tasks/targets');
  },
  preview(cron: string, timezone: string): Promise<{ next: string[] }> {
    return request('POST', '/tasks/preview', { cron, timezone });
  },
  create(form: ScheduledTaskForm): Promise<{ task: ScheduledTaskItem }> {
    return request('POST', '/tasks', form);
  },
  update(id: string, patch: Partial<ScheduledTaskForm> & { enabled?: boolean }): Promise<{ task: ScheduledTaskItem }> {
    return request('PATCH', `/tasks/${id}`, patch);
  },
  remove(id: string): Promise<{ ok: boolean }> {
    return request('DELETE', `/tasks/${id}`);
  },
  /** MCP から登録されたタスクの指示文を確認したと記録する（有効にはしない） */
  review(id: string): Promise<{ task: ScheduledTaskItem }> {
    return request('POST', `/tasks/${id}/review`);
  },
  runNow(id: string): Promise<{ runId: string; result: string }> {
    return request('POST', `/tasks/${id}/run`);
  },
  runs(id: string): Promise<{ runs: ScheduledTaskRunItem[] }> {
    return request('GET', `/tasks/${id}/runs`);
  },
};
