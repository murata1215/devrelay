/**
 * 機能一覧（`/features`）の定義。DevRelay にある機能の単一情報源（2026-12-26）。
 *
 * 画面・コマンド・MCP ツール・スキル・環境変数を追加したら、必ずこのファイルのどれかの機能に
 * 載せること（`tests/feature-catalog.test.mjs` が載せ忘れを失敗にする）。
 * 細かい不具合対策は機能として数えず、関係する機能の `env` にまとめる。
 *
 * 外部 import ゼロの純データ + 純関数（dist を直接 `node --test` から import するため）。
 */

/** 1 機能の定義 */
export interface FeatureDefinition {
  /** 判断の保存キー。一度決めたら変えない */
  id: string;
  category: string;
  name: string;
  /** 何ができるかの 1 行説明 */
  description: string;
  /** WebUI のパス（App.tsx の Route と一致させる） */
  screens?: string[];
  /** チャットコマンドの表示用表記 */
  commandLabel?: string;
  /** command-parser.ts が返す type（載せ忘れ検査用） */
  commandTypes?: string[];
  mcpTools?: string[];
  skills?: string[];
  /** 関連する環境変数 */
  env?: string[];
  /** 関連する UserSettings のキー */
  settingKeys?: string[];
}

export const FEATURE_CATALOG: readonly FeatureDefinition[] = [
  // ---------------- 会話 ----------------
  { id: 'chat', category: '会話', name: 'チャット', description: 'WebUI からプロジェクトの AI に指示・質問する（中心の画面）',
    screens: ['/chat'], commandLabel: 'p / m / c / x / h / s / q / d / recent / session / status / 数字',
    commandTypes: ['ai:prompt', 'project:list', 'machine:list', 'continue', 'clear', 'help', 'session', 'status', 'quit', 'disconnect', 'recent', 'select'],
    env: ['DEVRELAY_WEB_COMMAND_PERSIST', 'DEVRELAY_WEB_COMMAND_TARGET', 'DEVRELAY_SESSION_INFO_SELF_ONLY', 'DEVRELAY_CHAT_CTX_PER_USER'],
    settingKeys: ['chat_display', 'pinned_tabs', 'tab_order', 'tab_names', 'chat_servers', 'active_server'] },
  { id: 'lite', category: '会話', name: 'Lite 画面', description: '軽量版のチャット画面', screens: ['/lite'] },
  { id: 'progress', category: '会話', name: '進捗表示と停止', description: '実行中の進捗表示と、途中で止める操作',
    commandLabel: 'k / kill', commandTypes: ['kill'],
    env: ['DEVRELAY_PROGRESS_CANCEL_HINT', 'DEVRELAY_PROGRESS_REARM', 'DEVRELAY_REARM_REQUIRE_INFLIGHT', 'DEVRELAY_TURN_END_SIGNAL', 'DEVRELAY_PROGRESS_TIMEOUT_MS', 'DEVRELAY_PROGRESS_HARD_TIMEOUT_MS'] },
  { id: 'threads', category: '会話', name: 'スレッド管理', description: '1 プロジェクトで複数の会話を分けて持つ',
    env: ['DEVRELAY_THREADS_HIDE_EMPTY_ENDED', 'DEVRELAY_THREADS_SCOPE_INTERACTIVE'] },
  { id: 'thread-title', category: '会話', name: 'スレッド自動命名', description: 'AI がスレッドに短い題名を付ける', env: ['DEVRELAY_THREAD_AUTO_TITLE'] },
  { id: 'handover', category: '会話', name: 'スレッド引継ぎ', description: '引継ぎ書を作って次のスレッドに渡す',
    commandLabel: 'n make / n / n 1', commandTypes: ['handover:make', 'handover:list', 'handover:pick'], env: ['DEVRELAY_THREAD_HANDOVER'] },
  { id: 'thread-badge', category: '会話', name: 'スレッド状態バッジ', description: '実行済・プラン・回答済を色で表示', env: ['DEVRELAY_THREAD_STATE_BADGE'] },
  { id: 'pulse', category: '会話', name: 'Pulse（右レール）', description: '直近の会話と実行中の会話を横断表示',
    env: ['DEVRELAY_CONVERSATION_RAIL', 'DEVRELAY_RAIL_RUNNING_FIRST', 'DEVRELAY_RAIL_RUNNING_TTL_MS'] },
  { id: 'history', category: '会話', name: '会話履歴画面', description: '過去の会話を一覧・コスト付きで振り返る', screens: ['/conversations'] },
  { id: 'log-summary', category: '会話', name: '履歴ログ・期間要約コマンド', description: 'チャットから直近のやり取りや期間の要約を出す',
    commandLabel: 'log / sum', commandTypes: ['log', 'summary'] },
  { id: 'attachments', category: '会話', name: '添付と成果物送信', description: '画像やファイルを AI に渡し、成果物を受け取る' },
  { id: 'voice', category: '会話', name: '音声会話モード', description: '話しかけて指示を組み立てる', settingKeys: ['voice_assist_provider'] },
  { id: 'nlp', category: '会話', name: '自然文でのコマンド解釈', description: '普通の文章からコマンドを推測する', settingKeys: ['natural_language_enabled', 'chat_ai_provider'] },
  { id: 'language-theme', category: '会話', name: '表示言語・テーマ', description: '日本語/英語と配色の切替', screens: ['/settings'], settingKeys: ['language', 'theme'] },

  // ---------------- AI実行 ----------------
  { id: 'plan-exec', category: 'AI実行', name: 'プラン → 実行', description: '読み取り専用で計画し、承認後に実装する',
    commandLabel: 'e / exec / w', commandTypes: ['exec'], mcpTools: ['submit_instruction', 'get_plan', 'approve_implementation', 'get_build_status', 'cancel_submission'],
    env: ['DEVRELAY_PLAN_STRICT_CHAT', 'DEVRELAY_PLAN_GATE_CAPABILITY'] },
  { id: 'tool-approval', category: 'AI実行', name: 'ツール承認', description: 'AI の操作や質問を画面で承認・回答する', settingKeys: ['allowedTools:linux', 'allowedTools:windows'] },
  { id: 'ai-switch', category: 'AI実行', name: 'AI の切替', description: 'Claude / Codex / Gemini / Devin / opencode を選ぶ',
    commandLabel: 'a / a!', commandTypes: ['ai:list', 'ai:switch'], env: ['DEVRELAY_PROJECT_AI'] },
  { id: 'model-pin', category: 'AI実行', name: 'モデルの選択と固定', description: 'スレッド・プロジェクト・個人でモデルを指定', screens: ['/settings'],
    commandLabel: 'l / l! / l me:', commandTypes: ['model:list', 'model:set', 'model:pin'], env: ['DEVRELAY_PROJECT_MODEL'],
    settingKeys: ['claude_model_plan', 'claude_model_exec', 'codex_model_plan', 'codex_model_exec', 'gemini_model_plan', 'gemini_model_exec', 'devin_model_plan', 'devin_model_exec', 'opencode_model_plan', 'opencode_model_exec'] },
  { id: 'review', category: 'AI実行', name: 'レビュー依頼', description: 'Team のレビュー担当に 1 回レビューさせる', commandLabel: 'r', commandTypes: ['review'] },
  { id: 'agreement', category: 'AI実行', name: '共通ルール（Agreement）適用', description: 'プロジェクトに作業ルールを配置する',
    commandLabel: 'ag', commandTypes: ['agreement'], settingKeys: ['agreement_template'] },
  { id: 'build-log', category: 'AI実行', name: 'ビルド履歴', description: '実行のたびに番号と要約を記録する', commandLabel: 'b', commandTypes: ['build'], screens: ['/projects'] },
  { id: 'terminal-mode', category: 'AI実行', name: '端末モード', description: 'Claude を端末（PTY）経由で動かす', screens: ['/machines'], settingKeys: ['terminal_ai_provider'] },
  { id: 'sandbox', category: 'AI実行', name: 'Sandbox 実行', description: '外向き通信を制限して実行する（Windows）', screens: ['/machines'] },
  { id: 'tasks', category: 'AI実行', name: 'タスク（定期実行）', description: '決めた時刻に持ち主の指示として実行し、成否を記録する（段階 1）', screens: ['/tasks'], mcpTools: ['register_scheduled_task', 'list_scheduled_tasks', 'stop_scheduled_task'], env: ['DEVRELAY_TASKS', 'DEVRELAY_MCP_TASKS'] },
  { id: 'raw-completion', category: 'AI実行', name: '素の補完 API', description: '他のプログラムから AI を 1 回だけ呼ぶ' },

  // ---------------- AIによる補助 ----------------
  { id: 'build-summary', category: 'AI補助', name: 'ビルド要約', description: 'ビルド履歴の要約を AI が作る', settingKeys: ['build_summary_provider'] },
  { id: 'reply-summary', category: 'AI補助', name: '返事の要約', description: '長い返事を短くして本文に出す',
    env: ['DEVRELAY_REPLY_SUMMARY', 'DEVRELAY_REPLY_SUMMARY_MIN_CHARS', 'DEVRELAY_BRIEF_REPLY'], settingKeys: ['reply_summary_provider'] },
  { id: 'response-share', category: 'AI補助', name: '回答の共有リンク', description: 'ログイン不要の URL で回答全文を見せる',
    screens: ['/s/:token'], env: ['DEVRELAY_RESPONSE_SHARE', 'DEVRELAY_SHARE_TTL_DAYS'], settingKeys: ['response_share_ttl_days'] },
  { id: 'dev-reports', category: 'AI補助', name: '開発レポート', description: '会話履歴から開発レポートを作る', screens: ['/dev-reports'], settingKeys: ['dev_report_provider'] },

  // ---------------- ナレッジ ----------------
  { id: 'knowledge-search', category: 'ナレッジ', name: 'ナレッジ検索', description: '過去の会話を全プロジェクト横断で検索',
    screens: ['/knowledge'], mcpTools: ['search_knowledge', 'get_knowledge_thread'], env: ['DEVRELAY_KNOWLEDGE', 'DEVRELAY_EMBEDDING_API_KEY'], settingKeys: ['openai_api_key'] },
  { id: 'knowledge-answer', category: 'ナレッジ', name: 'ナレッジ AI 回答', description: '出典付きの答えを返す',
    screens: ['/knowledge'], mcpTools: ['ask_knowledge'], env: ['DEVRELAY_KNOWLEDGE_ANSWER', 'DEVRELAY_ANSWER_API_KEY', 'DEVRELAY_ANSWER_MODEL'] },
  { id: 'clearance', category: 'ナレッジ', name: '機密度と閲覧権限', description: '会話に機密度を付け、見られる人を絞る', screens: ['/settings'], mcpTools: ['set_thread_classification'] },
  { id: 'doc-search', category: 'ナレッジ', name: '文書検索', description: '添付ファイルを意味で検索する', skills: ['devrelay-docs'] },
  { id: 'agent-docs', category: 'ナレッジ', name: 'エージェント文書', description: 'マシンごとの資料を登録して AI に参照させる', screens: ['/machines'] },

  // ---------------- チーム ----------------
  { id: 'team', category: 'チーム', name: 'チーム', description: 'プロジェクトをまとめて連携相手にする', screens: ['/team'] },
  { id: 'ask-member', category: 'チーム', name: '他プロジェクトへの質問', description: '別プロジェクトの AI に読み取り専用で聞く',
    commandLabel: 'ask / ask reset', commandTypes: ['ask:member', 'ask:reset'], skills: ['devrelay-ask-member', 'devrelay-read-messages', 'devrelay-list-inventory'] },
  { id: 'teamexec', category: 'チーム', name: '他プロジェクトへの実行依頼', description: '別プロジェクトの AI に実装を頼む', commandLabel: 'teamexec', commandTypes: ['teamexec:member'] },
  { id: 'cross-team', category: 'チーム', name: '他ユーザーとの共有（招待型）', description: '他の人のプロジェクトを招待して質問する', screens: ['/team'],
    env: ['DEVRELAY_CROSS_TEAM', 'DEVRELAY_CROSS_TEAM_EXEC', 'DEVRELAY_CROSS_TEAM_CHAT', 'DEVRELAY_CROSS_TEAM_CHAT_CONTEXT', 'DEVRELAY_CROSS_ASK_ISOLATION', 'DEVRELAY_CROSS_ASK_RESUME', 'DEVRELAY_CROSS_ASK_RESUME_TTL_DAYS', 'DEVRELAY_CROSS_ASK_RESUME_MAX_TURNS', 'DEVRELAY_CROSS_ASK_RESET'] },
  { id: 'cross-team-publish', category: 'チーム', name: '他ユーザーとの共有（公開型）', description: 'チームを公開し、組織の人が購読して質問する', screens: ['/team'], env: ['DEVRELAY_CROSS_TEAM_PUBLISH'] },
  { id: 'shared-investigation', category: 'チーム', name: '共用調査モード', description: '共有相手に限られたコマンドの実行を許す', screens: ['/machines'], env: ['DEVRELAY_SHARED_INVESTIGATION'] },

  // ---------------- 組織 ----------------
  { id: 'organization', category: '組織', name: '組織管理', description: '組織の作成・参加・メンバー・ロゴ', screens: ['/settings'] },
  { id: 'supervision', category: '組織', name: 'メンバー監視と監査ログ', description: '管理者がメンバーの会話を閲覧・要約する', screens: ['/activity'], settingKeys: ['org_summary_provider'] },
  { id: 'ip-limit', category: '組織', name: 'IP アクセス制限', description: '許可した IP からだけ使えるようにする', screens: ['/settings'] },
  { id: 'org-ai-policy', category: '組織', name: '組織の AI 設定強制', description: 'モデルと AI プロバイダーを組織で決める', screens: ['/settings'], env: ['DEVRELAY_ORG_PROVIDER_DEFAULTS'] },
  { id: 'org-features', category: '組織', name: '組織の機能設定', description: '共有系の機能を組織ごとに ON/OFF', screens: ['/settings'], env: ['DEVRELAY_ORG_FEATURE_DEFAULTS'] },

  // ---------------- 費用 ----------------
  { id: 'usage', category: '費用', name: '利用料の集計', description: '人・グループ・案件ごとの費用を見る', screens: ['/usage'], env: ['DEVRELAY_USAGE', 'DEVRELAY_USAGE_EXCLUDE_SUBSCRIPTION'] },
  { id: 'usage-case', category: '費用', name: '案件タグ', description: 'スレッドに案件名を付けて集計する', screens: ['/usage', '/settings'], env: ['DEVRELAY_USAGE_CASE_MODE', 'DEVRELAY_USAGE_CASE_REQUIRED'] },
  { id: 'signage', category: '費用', name: '利用料サイネージ', description: 'ログイン不要の掲示用画面', screens: ['/signage/usage'] },

  // ---------------- Agent ----------------
  { id: 'machines', category: 'Agent', name: 'マシン管理', description: 'Agent の追加・接続状況・インストール', screens: ['/machines', '/'],
    env: ['DEVRELAY_AGENT_REPO_URL', 'DEVRELAY_ORG_ISOLATION_FIXES', 'DEVRELAY_AGENT_FRAME_MISMATCH'] },
  { id: 'agent-update', category: 'Agent', name: 'Agent の更新（手動・自動）', description: 'Agent を最新版にする',
    commandLabel: 'u / update', commandTypes: ['update'], settingKeys: ['auto_update_enabled'],
    env: ['DEVRELAY_AUTO_UPDATE_DISABLED', 'DEVRELAY_AUTO_UPDATE_DRY_RUN', 'DEVRELAY_AUTO_UPDATE_ONLY', 'DEVRELAY_AUTO_UPDATE_BAKE_MIN', 'DEVRELAY_AUTO_UPDATE_SWEEP_MIN', 'DEVRELAY_AUTO_UPDATE_INITIAL_SWEEP_MIN', 'DEVRELAY_UPDATE_BUSY_GUARD'] },
  { id: 'capability', category: 'Agent', name: '設定・スキルの一括配布', description: '各マシンへ共通の設定を配る', screens: ['/machines'], env: ['DEVRELAY_CAPABILITY_SWEEP_MIN', 'DEVRELAY_CAPABILITY_SWEEP_INITIAL_MIN'] },
  { id: 'claude-login', category: 'Agent', name: 'Claude の再ログイン', description: '離れたマシンの Claude にチャットからログイン', commandLabel: 'login', commandTypes: ['login', 'login:code', 'login:cancel'] },
  { id: 'windows-tray', category: 'Agent', name: 'Windows トレイ版 Agent', description: 'Electron 製の GUI 版 Agent（CLI 版とは別実装）' },

  // ---------------- 外部連携 ----------------
  { id: 'discord', category: '外部連携', name: 'Discord', description: 'Discord のボットから操作する',
    env: ['DEVRELAY_BOT_SUPERVISOR', 'DEVRELAY_BOT_LOGIN_TIMEOUT_MS', 'DEVRELAY_BOT_RETRY_MAX_MS', 'DEVRELAY_BOT_OWNER_EMAIL'], settingKeys: ['discord_bot_token'] },
  { id: 'telegram', category: '外部連携', name: 'Telegram', description: 'Telegram のボットから操作する', settingKeys: ['telegram_bot_token'] },
  { id: 'platform-link', category: '外部連携', name: 'チャットアプリのアカウント連携', description: 'Discord/Telegram の利用者を WebUI の本人と結び付ける', screens: ['/settings'], commandLabel: 'link', commandTypes: ['link'] },
  { id: 'line', category: '外部連携', name: 'LINE', description: '名前だけ残っていて、実装は無い' },
  { id: 'mcp', category: '外部連携', name: '外部 AI からの操作（MCP）', description: 'claude.ai などから調査・投入・承認する',
    mcpTools: ['whoami', 'list_projects', 'search_project_context', 'get_conversation_history', 'get_attachment'], env: ['DEVRELAY_WHOAMI', 'DEVRELAY_MCP_LIST_RECENT'] },
  { id: 'mcp-ask', category: '外部連携', name: 'MCP からの質問', description: '外部 AI がプロジェクトに質問して回答を受け取る', mcpTools: ['ask_project', 'get_answer'], env: ['DEVRELAY_MCP_ASK', 'DEVRELAY_MCP_ANSWER_RAW'] },
  { id: 'mcp-plans', category: '外部連携', name: 'MCP で承認待ちプランを処理', description: 'どこで出たプランも外部 AI から承認・却下', mcpTools: ['list_pending_plans', 'approve_plan', 'reject_plan'], env: ['DEVRELAY_MCP_PENDING_PLANS'] },
  { id: 'mcp-threads', category: '外部連携', name: 'MCP でスレッドの続きを書く', description: '既存スレッドに外部 AI から指示・質問', mcpTools: ['list_threads', 'post_to_thread', 'get_thread_turn'], env: ['DEVRELAY_MCP_THREAD_CONTINUE'] },
  { id: 'backlog', category: '外部連携', name: 'Backlog 連携', description: '課題の一覧・状態変更を会話からする', screens: ['/settings'], skills: ['devrelay-backlog'],
    env: ['DEVRELAY_BACKLOG', 'DEVRELAY_BACKLOG_SPACE'], settingKeys: ['backlog_connections', 'backlog_api_key', 'backlog_space', 'backlog_projects', 'backlog_status_cache'] },
  { id: 'access-token', category: '外部連携', name: 'アクセストークン', description: '外部プログラム用の鍵を発行する', screens: ['/settings'] },

  // ---------------- 通知 ----------------
  { id: 'push-mobile', category: '通知', name: 'スマホ通知（FCM）', description: '完了や承認待ちをスマホに知らせる', screens: ['/settings'],
    env: ['DEVRELAY_PUSH_DIAG', 'DEVRELAY_FCM_STRICT_DELETE', 'DEVRELAY_FCM_TEST_API'], settingKeys: ['fcm_tokens'] },
  { id: 'push-web', category: '通知', name: 'ブラウザ通知', description: '完了をブラウザに知らせる', settingKeys: ['push_subscriptions'] },
  { id: 'notifications', category: '通知', name: '通知の履歴', description: 'アプリ向けの通知一覧と未読数' },

  // ---------------- 公開・運用 ----------------
  { id: 'testflight', category: '公開・運用', name: 'testflight', description: 'サブドメイン付きの試作サイトを作る（Phaser ひな形含む）',
    commandLabel: 'testflight', commandTypes: ['testflight'], env: ['DEVRELAY_TESTFLIGHT', 'DEVRELAY_TESTFLIGHT_PORT_START'] },
  { id: 'scaffold', category: '公開・運用', name: 'プロジェクトの新規作成', description: '指定マシンに雛形を作る', skills: ['devrelay-create-project'] },
  { id: 'flutter-deploy', category: '公開・運用', name: 'Flutter 実機配備', description: 'USB 接続の端末にアプリを入れる', skills: ['devrelay-flutter-deploy'] },
  { id: 'sites', category: '公開・運用', name: 'Sites', description: '公開サイトの死活とアクセス数を見る', screens: ['/sites'], env: ['DEVRELAY_SITES', 'DEVRELAY_SITES_HEALTH', 'DEVRELAY_SITES_ACCESS_LOG'] },
  { id: 'portal', category: '公開・運用', name: 'ポータル', description: '社内向けの資料・ニュース・TODO の入口', screens: ['/portal', '/portal/docs', '/portal/news/:id'],
    env: ['DEVRELAY_PORTAL', 'DEVRELAY_PORTAL_DIR', 'DEVRELAY_PORTAL_NEWS_REPO'], settingKeys: ['managerRedirect'] },
  { id: 'restart', category: '公開・運用', name: 'サーバー再起動の保護', description: '会話中の応答を失わずに再起動する', screens: ['/settings'],
    env: ['DEVRELAY_RESTART_GATE', 'DEVRELAY_RESTART_NOTICE', 'DEVRELAY_RESTART_NOTICE_WAIT_MS', 'DEVRELAY_RESTART_IDLE_COOLDOWN_MS', 'DEVRELAY_RESTART_WAIT_MAX_MS', 'DEVRELAY_SHUTDOWN_GRACE_MS', 'DEVRELAY_SHUTDOWN_MARKER', 'DEVRELAY_TURN_RECOVERY', 'DEVRELAY_INFLIGHT_STATE_FILE', 'DEVRELAY_INFLIGHT_DETAIL', 'DEVRELAY_SERVICE_RESTART_CMD', 'DEVRELAY_SERVICE_STATUS_CMD'] },
  { id: 'ops', category: '公開・運用', name: '運用・保守の土台', description: 'ログイン保護、DB 変更の検査、診断など',
    env: ['DEVRELAY_SYSTEM_ADMIN_EMAILS', 'DEVRELAY_LOGIN_RATE_LIMIT', 'DEVRELAY_HEALTH_DETAIL', 'DEVRELAY_DB_CHANGE_WARN', 'DEVRELAY_DEBUG_TURNS'] },
  { id: 'feature-inventory', category: '公開・運用', name: '機能一覧（この画面）', description: '全機能と利用状況を見て、要否を記録する', screens: ['/features'] },
];

/** 要否の判断。null は未定 */
export type FeatureDecisionValue = 'keep' | 'drop' | 'hold';
export const FEATURE_DECISION_VALUES: readonly FeatureDecisionValue[] = ['keep', 'drop', 'hold'];
export const FEATURE_MEMO_MAX = 500;

export interface FeatureDecision {
  decision: FeatureDecisionValue | null;
  memo: string;
  updatedAt: string;
}

export type FeatureDecisionMap = Record<string, FeatureDecision>;

/** 保存済み JSON を読む。壊れた値は空扱い */
export function parseFeatureDecisions(raw: string | null | undefined): FeatureDecisionMap {
  if (!raw) return {};
  try {
    const obj = JSON.parse(raw);
    return obj && typeof obj === 'object' && !Array.isArray(obj) ? (obj as FeatureDecisionMap) : {};
  } catch {
    return {};
  }
}

/**
 * 1 機能の判断を更新する。判断もメモも空になれば項目ごと消す。
 * 不明な機能・不正な値は ok:false。
 */
export function applyFeatureDecision(
  current: FeatureDecisionMap,
  featureId: string,
  input: { decision?: unknown; memo?: unknown },
  now: Date,
): { ok: true; next: FeatureDecisionMap } | { ok: false; error: string } {
  if (!FEATURE_CATALOG.some((f) => f.id === featureId)) return { ok: false, error: 'unknown feature' };
  const prev = current[featureId] ?? { decision: null, memo: '', updatedAt: '' };
  let { decision, memo } = prev;
  if (input.decision !== undefined) {
    if (input.decision !== null && !FEATURE_DECISION_VALUES.includes(input.decision as FeatureDecisionValue)) {
      return { ok: false, error: 'invalid decision' };
    }
    decision = input.decision as FeatureDecisionValue | null;
  }
  if (input.memo !== undefined) {
    if (typeof input.memo !== 'string' || input.memo.length > FEATURE_MEMO_MAX) return { ok: false, error: 'invalid memo' };
    memo = input.memo.trim();
  }
  const next = { ...current };
  if (decision === null && memo === '') delete next[featureId];
  else next[featureId] = { decision, memo, updatedAt: now.toISOString() };
  return { ok: true, next };
}
