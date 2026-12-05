import { apiUrl } from '../lib/base';
import { outputFileBaseName } from '@devrelay/shared';
import { useState, useRef, useEffect, useCallback, useMemo, memo, Fragment, type KeyboardEvent, type ClipboardEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { useWebSocket, type ChatMessage, type ProgressInfo, type ToolApprovalPrompt, type ToolApprovalResolved, type ToolApprovalAuto } from '../hooks/useWebSocket';
import { machines as machinesApi, sessions as sessionsApi, projects as projectsApi, settings as settingsApi, agentDocuments, getToken, type Machine, type AgentDocMeta, type ChatServer } from '../lib/api';
import { useAuth } from '../contexts/AuthContext';
import { playNotificationSound } from '../utils/notification-sound';
import { getDocPanelSettings, isAnyDocPanelTabEnabled, DOC_PANEL_SETTINGS_EVENT, type DocPanelSettings } from '../utils/doc-panel-settings';
import { useLanguage } from '../contexts/LanguageContext';
import { formatMessageTime, formatMessageTimeFull } from '../i18n/format';
import { shouldRouteToTab, resolveHistorySource, resolveOlderMessagesSource, pickOlderCursorId, isSameHistorySource } from '../lib/thread-routing-client';
import { buildThreadSwitchPatch } from '../lib/thread-switch-rules';
import { resolveCancelPhase, decideCancelClick, type CancelUiState, type CancelPhase } from '../lib/cancel-request-rules';
import { ThreadList } from '../components/ThreadList';
import { ThreadPane } from '../components/ThreadPane';
import { MarkdownBody } from '../components/MarkdownBody';
import { ReviewMessageBody } from '../components/ReviewMessageBody';
import type { ThreadSwitchResult, ThreadCreateResult } from '../lib/api';
import { RightRail } from '../components/RightRail';
import { RAIL_COLLAPSED_STORAGE_KEY, readRailCollapsed, serializeRailCollapsed, countPendingApprovals, resolveSidebarShellClass } from '../lib/right-rail-rules';
import { ConversationRail } from '../components/ConversationRail';
import { useConversationFeed, type ConversationFeedItem } from '../hooks/useConversationFeed';
import { SIDEBAR_MODE_STORAGE_KEY, readSidebarMode, type SidebarMode } from '../lib/conversation-rail-rules';
import { getTabId } from '../lib/tab-id';
// Usage 案件必須サイクル: 入力欄の上の案件欄と、案件が空なら AI プロンプトを止める判定
import { CaseTagBar, useThreadCase } from '../components/CaseTagBar';
import { decideCaseGuard } from '../lib/usage-case-rules';
import { isTraditionalCommand } from '@devrelay/shared';
import { crossTeamChat, type CrossAskOwnerGroup } from '../lib/api';
import {
  isCrossTab,
  shouldSendConnect,
  decideComposerCapabilities,
  buildCrossTabBanner,
  buildCrossMemoryLabel,
  shouldShowGenerationDivider,
  buildCrossTabBadge,
  resolveCrossHistorySource,
  flattenCrossAskGroups,
} from '../lib/cross-ask-rules';
import { isAtBottom, decideHistoryRefresh, resolveRestoredScrollTop } from '../lib/chat-scroll-rules';
import { reorderTabsById, resolveDropSide, type DropSide } from '../lib/tab-order-rules';
import { openPreviewTab, promoteTabById, collectPersistedTabIds } from '../lib/tab-preview-rules';
import { decideServerFollow, selectVisibleTabs, type SelectIntent } from '../lib/server-filter-rules';
import { parkAndRestoreDraft, appendDraftFiles, removeDraftFile, DEFAULT_DRAFT_LIMITS, type ComposerDraft } from '../lib/composer-draft-rules';
import { resolveTabClose, clampContextMenuPosition, type CloseScope } from '../lib/tab-close-rules';
import { decideEnterAction } from '../lib/enter-send-rules';
import { useEnterSendLock } from '../lib/useEnterSendLock';
import { EnterLockToggle } from '../components/EnterLockToggle';
import { useIsMobile } from '../hooks/useIsMobile';
import { isMobileWidth, resolveChatShellHeightClass, pickComposerPlaceholder } from '../lib/mobile-layout-rules';
import { decideProjectSwitchPlan, planAfterSwitchFailure, type ProjectSwitchPlan, type ProjectSwitchTrigger } from '../lib/project-connect-rules';
import { decideSendTarget, sendBlockedMessageKey } from '../lib/send-target-rules';
import { decideSessionInfoAction } from '../lib/session-info-rules';
import {
  isConnectAckMessage,
  isProgressHealEnabled,
  decideProgressClear,
  decideTurnEndedClear,
  isProgressStale,
  DEFAULT_PROGRESS_STALE_AFTER_MS,
} from '../lib/progress-lifecycle-rules';

/** 1タブあたりの最大メッセージ保持数（超過分は古い方から除去） */
const MAX_MESSAGES = 50;

/**
 * スレッド宛先バグ根治サイクル（2026-11-30）: WebUI 側キルスイッチ（localStorage）。
 * `'0'` で OFF（本サイクル導入前と完全に同一の挙動に戻る）。再ビルド不要で切り替えられるよう
 * サーバー側の環境変数キルスイッチとは別に localStorage で持つ（Vite の静的ビルドに
 * 運用時フラグの前例が無いため）。
 */
function isThreadTargetFlagEnabled(): boolean {
  try {
    return localStorage.getItem('devrelay-thread-target') !== '0';
  } catch {
    return true;
  }
}

/**
 * Pulse 覗き見タブバー広がりバグ根治（2026-12-02）: WebUI 側キルスイッチ（localStorage）。
 * `'0'` で OFF（Pulse の覗き見でもアクティブサーバー絞り込みに追従する旧挙動に戻る）。
 * 上記 `isThreadTargetFlagEnabled` と同じ流儀（再ビルド不要）。
 */
function isServerFilterKeepEnabled(): boolean {
  try {
    return localStorage.getItem('devrelay-server-filter-keep') !== '0';
  } catch {
    return true;
  }
}

/**
 * ゴースト進捗ボックス根治サイクル（2026-12-03）: WebUI 側キルスイッチ（localStorage）。
 * `'0'` で OFF（本サイクル導入前と完全に同一の挙動に戻る）。上記 `isThreadTargetFlagEnabled` と
 * 同じ流儀（再ビルド不要）。
 */
function isProgressHealFlagEnabled(): boolean {
  try {
    return isProgressHealEnabled(localStorage.getItem('devrelay-progress-heal'));
  } catch {
    return true;
  }
}

/** 添付ファイル型 */
interface FileAttachment {
  filename: string;
  content: string;
  mimeType: string;
  size: number;
}

/** タブデータ */
interface Tab {
  projectId: string;
  projectName: string;
  machineDisplayName: string;
  /** ユーザーが設定したカスタムタブ名 */
  customName?: string;
  messages: ChatMessage[];
  progress: ProgressInfo | null;
  sessionId: string | null;
  historyLoaded: boolean;
  hasMoreHistory: boolean;
  loadingHistory: boolean;
  pinned: boolean;
  /** Claude の処理が完了した状態 */
  completed: boolean;
  /** タブごとの入力テキスト（タブ切り替え時に保持。2026-11-30 以降はスレッド単位の下書きの
   *  うち「いま見えている分」を指す。スレッド切替時の退避・復元は composer-draft-rules.ts 参照）。 */
  inputText: string;
  /** いま見えている下書きの添付ファイル（旧: ChatPage 全体のグローバル state `pendingFiles`。
   *  2026-11-30: スレッドを切り替えても画像がついてくる既存バグの根治でタブ単位へ移動）。 */
  pendingFiles: FileAttachment[];
  /** このタブで開いていた「いま見えていない」他スレッドの退避下書き（sessionId → draft。
   *  未確定スレッドのキーは ''、composer-draft-rules.ts の buildDraftKey で正規化する）。 */
  composerDrafts?: Record<string, ComposerDraft>;
  /** いま `inputText`/`pendingFiles` に見えている下書きが、どのスレッドのものか。
   *  `sessionId` とは意図的に独立させている: `sessionId` はサーバー主導（`//connect` の
   *  応答・他ブラウザからの切替のファンアウト・REST 応答より先に届く WS push）で
   *  下書きと無関係に書き換わることがあるため、これをキーにすると到着順次第で
   *  下書きの退避・復元が空振りになる（composer-draft-rules.ts 冒頭のコメント参照）。
   *  `handleSessionInfo` はこのフィールドを一切動かさない（初回の null→実値のみ埋める）。 */
  draftSessionId?: string | null;
  /** スレッド管理 サイクル3: 現在のスレッドのタイトル（未設定なら null） */
  title?: string | null;
  /** スレッド管理 サイクル3: 現在のスレッドの agentScopeId（既定スレッドなら undefined） */
  agentScopeId?: string;
  /** スレッド管理 サイクル3: 直前に履歴取得した対象（sessionId 優先・無ければ projectId）。
   * `loadHistory('replace')` 後にどの取得元で読み込んだかを記録し、二重ロード判定に使う */
  historySessionId?: string | null;
  /** 停止ボタンの操作状態（null = 未操作）。cancel-request-rules.ts の sessionId 照合で
   *  スレッド切替時に自動無効化される（2026-09-30 停止手段の発見可能性改善サイクル） */
  cancel?: CancelUiState;
  /** クロスユーザー Team Phase C: 購読/借用プロジェクトの質問専用タブか（省略時 'own' = 自分の
   *  タブと同じ扱い。既存タブとの互換性のため省略可能にしている、cross-ask-rules.ts 参照）。 */
  kind?: 'own' | 'cross';
  /** `kind === 'cross'` のときのみ有効。ツリー表示・バナー文言に使う。 */
  crossMeta?: { ownerLabel: string; teamName: string; origin: 'invite' | 'subscription' };
  /** VS Code のプレビュータブ相当（2026-11-22、Pulse タブ増殖バグの根治）。true の間は
   *  Pulse（会話履歴レール）から別の会話を開くと差し替えられ、tab_order にも保存されない
   *  （= リロードで消える）。入力・送信・ピン止め・リネーム・D&D・サイドバーからの明示的な
   *  再選択のいずれかで通常タブへ昇格する（tab-preview-rules.ts 参照）。省略時は通常タブ扱い。 */
  preview?: boolean;
}

/** File → base64 FileAttachment 変換 */
async function fileToAttachment(file: File): Promise<FileAttachment> {
  const buffer = await file.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return {
    filename: file.name,
    content: btoa(binary),
    mimeType: file.type || 'application/octet-stream',
    size: file.size,
  };
}

function formatFileSize(base64: string): string {
  const bytes = Math.ceil(base64.length * 3 / 4);
  if (bytes < 1024) return `${bytes}B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)}KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)}MB`;
}

/** バイト数を人間が読める形式に変換 */
function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** テキストとしてプレビュー可能なファイルか判定 */
const TEXT_EXTENSIONS = new Set([
  'ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'py', 'rb', 'go', 'rs',
  'java', 'kt', 'swift', 'c', 'cpp', 'h', 'hpp', 'cs', 'md', 'mdx',
  'yml', 'yaml', 'json', 'toml', 'ini', 'cfg', 'conf', 'sh', 'bash',
  'zsh', 'sql', 'graphql', 'vue', 'svelte', 'prisma', 'env', 'log',
  'diff', 'patch', 'txt', 'csv', 'xml', 'html', 'css', 'scss', 'less',
]);

function isTextPreviewable(mimeType: string, filename: string): boolean {
  if (mimeType.startsWith('text/')) return true;
  if (['application/json', 'application/xml', 'application/yaml',
       'application/x-yaml', 'application/javascript', 'application/typescript',
       'application/x-sh'].includes(mimeType)) return true;
  const ext = filename.split('.').pop()?.toLowerCase() ?? '';
  return TEXT_EXTENSIONS.has(ext);
}

let messageIdCounter = 0;
function nextMessageId(): string {
  return `msg_${Date.now()}_${++messageIdCounter}`;
}

// ---------------------------------------------------------------------------
// ピン止めタブの永続化（localStorage 管理）
// ---------------------------------------------------------------------------

const PINNED_TABS_KEY = 'devrelay-pinned-tabs';

/** ピン止め中のタブ projectId 一覧を取得 */
function getPinnedTabIds(): Set<string> {
  try {
    const raw = localStorage.getItem(PINNED_TABS_KEY);
    if (raw) return new Set(JSON.parse(raw));
  } catch { /* ignore */ }
  return new Set();
}

/** ピン止め状態を localStorage に保存 */
function savePinnedTabIds(tabs: Tab[]) {
  const pinned = tabs.filter(t => t.pinned).map(t => t.projectId);
  localStorage.setItem(PINNED_TABS_KEY, JSON.stringify(pinned));
}

// ---------------------------------------------------------------------------
// タブカスタム名の永続化（localStorage 管理）
// ---------------------------------------------------------------------------

const TAB_NAMES_KEY = 'devrelay-tab-names';

/** カスタムタブ名のマッピングを取得（projectId → customName） */
function getTabNames(): Record<string, string> {
  try {
    const raw = localStorage.getItem(TAB_NAMES_KEY);
    if (raw) return JSON.parse(raw);
  } catch { /* ignore */ }
  return {};
}

/** カスタムタブ名を localStorage に保存 */
function saveTabNames(tabs: Tab[]) {
  const names: Record<string, string> = {};
  for (const t of tabs) {
    if (t.customName) names[t.projectId] = t.customName;
  }
  localStorage.setItem(TAB_NAMES_KEY, JSON.stringify(names));
}

// ---------------------------------------------------------------------------
// チャット表示設定（localStorage 管理）
// ---------------------------------------------------------------------------

/** チャット表示設定型 */
interface ChatDisplaySettings {
  userName: string;
  userColor: string;
  userAvatar?: string;
  aiName: string;
  aiColor: string;
  aiAvatar?: string;
}

const CHAT_DISPLAY_KEY = 'devrelay-chat-display';
const DEFAULT_USER_COLOR = '#5865f2';
const DEFAULT_AI_COLOR = '#57f287';

/** localStorage からチャット表示設定を取得 */
function getChatDisplaySettings(fallbackUserName: string): ChatDisplaySettings {
  try {
    const raw = localStorage.getItem(CHAT_DISPLAY_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      return {
        userName: parsed.userName || fallbackUserName,
        userColor: parsed.userColor || DEFAULT_USER_COLOR,
        userAvatar: parsed.userAvatar || undefined,
        aiName: parsed.aiName || 'DevRelay',
        aiColor: parsed.aiColor || DEFAULT_AI_COLOR,
        aiAvatar: parsed.aiAvatar || undefined,
      };
    }
  } catch { /* ignore */ }
  return {
    userName: fallbackUserName,
    userColor: DEFAULT_USER_COLOR,
    aiName: 'DevRelay',
    aiColor: DEFAULT_AI_COLOR,
  };
}

// ---------------------------------------------------------------------------
// サブコンポーネント
// ---------------------------------------------------------------------------

/** アバター（画像があれば画像、なければ色付き頭文字1文字） */
function Avatar({ name, color, image }: { name: string; color: string; image?: string }) {
  if (image) {
    return (
      <img
        src={image}
        alt={name}
        className="w-8 h-8 rounded-full object-cover shrink-0 mt-0.5"
      />
    );
  }
  const initial = name.charAt(0).toUpperCase();
  return (
    <div
      className="w-8 h-8 rounded-full flex items-center justify-center text-sm font-semibold text-white shrink-0 mt-0.5"
      style={{ backgroundColor: color }}
    >
      {initial}
    </div>
  );
}

/** テキストファイルプレビューカード（最大18行 + 展開） */
function TextPreviewCard({ file, fileUrl }: {
  file: { id?: string; filename: string; content?: string; mimeType: string; size?: number };
  fileUrl: string;
}) {
  const MAX_PREVIEW_LINES = 18;
  const [previewText, setPreviewText] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(false);
  const [expanded, setExpanded] = useState(false);

  useEffect(() => {
    // リアルタイムメッセージ: base64 デコード
    if (file.content) {
      try {
        const decoded = new TextDecoder().decode(
          Uint8Array.from(atob(file.content), c => c.charCodeAt(0))
        );
        setPreviewText(decoded);
      } catch {
        setError(true);
      }
      return;
    }
    // 履歴メッセージ: API から遅延取得
    if (file.id) {
      setLoading(true);
      fetch(apiUrl(`/files/${file.id}?token=${getToken()}`))
        .then(res => {
          if (!res.ok) throw new Error('fetch failed');
          return res.text();
        })
        .then(text => { setPreviewText(text); setLoading(false); })
        .catch(() => { setError(true); setLoading(false); });
    }
  }, [file.content, file.id]);

  const lines = previewText?.split('\n') ?? [];
  const truncated = lines.length > MAX_PREVIEW_LINES;
  const displayText = (expanded ? lines : lines.slice(0, MAX_PREVIEW_LINES)).join('\n');

  const sizeStr = file.size
    ? formatBytes(file.size)
    : file.content ? formatFileSize(file.content) : '';

  return (
    <div className="max-w-md rounded-lg border border-[var(--border-color)] bg-[var(--bg-secondary)] overflow-hidden">
      {/* プレビュー本体 */}
      <div className="relative">
        {loading && (
          <div className="p-4 text-xs text-[var(--text-muted)]">読み込み中...</div>
        )}
        {error && (
          <div className="p-4 text-xs text-red-400">プレビューを読み込めませんでした</div>
        )}
        {previewText !== null && (
          <pre className="p-3 text-xs leading-relaxed text-[var(--text-primary)] bg-[var(--bg-base)] overflow-x-auto max-h-80 overflow-y-auto font-mono">
            <code>{displayText}</code>
          </pre>
        )}
        {/* 切り詰めグラデーション + 展開ボタン */}
        {truncated && !expanded && previewText !== null && (
          <div
            className="absolute bottom-0 left-0 right-0 h-8 bg-gradient-to-t from-[var(--bg-base)] to-transparent cursor-pointer flex items-end justify-center pb-1"
            onClick={() => setExpanded(true)}
          >
            <span className="text-xs text-[var(--text-link)]">
              さらに {lines.length - MAX_PREVIEW_LINES} 行を表示
            </span>
          </div>
        )}
      </div>
      {/* フッター: ファイル名 + サイズ + ダウンロード */}
      <div className="flex items-center gap-2 px-3 py-2 border-t border-[var(--border-color)]">
        <svg className="w-4 h-4 text-[var(--text-muted)] shrink-0" fill="none" viewBox="0 0 24 24" strokeWidth="1.5" stroke="currentColor">
          <path strokeLinecap="round" strokeLinejoin="round" d="M19.5 14.25v-2.625a3.375 3.375 0 0 0-3.375-3.375h-1.5A1.125 1.125 0 0 1 13.5 7.125v-1.5a3.375 3.375 0 0 0-3.375-3.375H8.25m2.25 0H5.625c-.621 0-1.125.504-1.125 1.125v17.25c0 .621.504 1.125 1.125 1.125h12.75c.621 0 1.125-.504 1.125-1.125V11.25a9 9 0 0 0-9-9Z" />
        </svg>
        <span className="text-sm text-[var(--text-link)] truncate flex-1">{file.filename}</span>
        {sizeStr && <span className="text-xs text-[var(--text-faint)] shrink-0">{sizeStr}</span>}
        <a
          href={fileUrl}
          download={outputFileBaseName(file.filename)}
          className="text-[var(--text-muted)] hover:text-[var(--text-primary)] transition-colors shrink-0"
          title="ダウンロード"
          onClick={(e) => e.stopPropagation()}
        >
          <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" strokeWidth="1.5" stroke="currentColor">
            <path strokeLinecap="round" strokeLinejoin="round" d="M3 16.5v2.25A2.25 2.25 0 0 0 5.25 21h13.5A2.25 2.25 0 0 0 21 18.75V16.5M16.5 12 12 16.5m0 0L7.5 12m4.5 4.5V3" />
          </svg>
        </a>
      </div>
    </div>
  );
}

/** バイナリファイルダウンロードカード */
function BinaryFileCard({ file, fileUrl }: {
  file: { id?: string; filename: string; content?: string; mimeType: string; size?: number };
  fileUrl: string;
}) {
  const sizeStr = file.size
    ? formatBytes(file.size)
    : file.content ? formatFileSize(file.content) : '';

  return (
    <a
      href={fileUrl}
      download={outputFileBaseName(file.filename)}
      className="flex items-center gap-3 max-w-md rounded-lg border border-[var(--border-color)] bg-[var(--bg-secondary)] px-3 py-2 hover:bg-[var(--bg-hover)] transition-colors no-underline"
    >
      <svg className="w-8 h-8 text-[var(--text-muted)] shrink-0" fill="none" viewBox="0 0 24 24" strokeWidth="1.5" stroke="currentColor">
        <path strokeLinecap="round" strokeLinejoin="round" d="M19.5 14.25v-2.625a3.375 3.375 0 0 0-3.375-3.375h-1.5A1.125 1.125 0 0 1 13.5 7.125v-1.5a3.375 3.375 0 0 0-3.375-3.375H8.25m2.25 0H5.625c-.621 0-1.125.504-1.125 1.125v17.25c0 .621.504 1.125 1.125 1.125h12.75c.621 0 1.125-.504 1.125-1.125V11.25a9 9 0 0 0-9-9Z" />
      </svg>
      <div className="min-w-0 flex-1">
        <div className="text-sm text-[var(--text-link)] truncate">{file.filename}</div>
        {sizeStr && <div className="text-xs text-[var(--text-faint)]">{sizeStr}</div>}
      </div>
      <svg className="w-5 h-5 text-[var(--text-muted)] shrink-0" fill="none" viewBox="0 0 24 24" strokeWidth="1.5" stroke="currentColor">
        <path strokeLinecap="round" strokeLinejoin="round" d="M3 16.5v2.25A2.25 2.25 0 0 0 5.25 21h13.5A2.25 2.25 0 0 0 21 18.75V16.5M16.5 12 12 16.5m0 0L7.5 12m4.5 4.5V3" />
      </svg>
    </a>
  );
}

/** ファイル種別に応じてプレビューカードを振り分け */
function FilePreviewCard({ file, onImageClick }: {
  file: { id?: string; filename: string; content?: string; mimeType: string; size?: number };
  onImageClick?: (src: string) => void;
}) {
  const isImage = file.mimeType.startsWith('image/');
  const isVideo = !isImage && file.mimeType.startsWith('video/');
  const isAudio = !isImage && !isVideo && file.mimeType.startsWith('audio/');
  const isText = !isImage && !isVideo && !isAudio && isTextPreviewable(file.mimeType, file.filename);

  const fileUrl = file.content
    ? URL.createObjectURL(
        new Blob([Uint8Array.from(atob(file.content), c => c.charCodeAt(0))], { type: file.mimeType })
      )
    : file.id ? apiUrl(`/files/${file.id}?token=${getToken()}`) : '';

  if (!fileUrl) return null;

  /* 画像: 既存のサムネ + ライトボックス */
  if (isImage) {
    return (
      <div>
        <img
          src={fileUrl}
          alt={file.filename}
          className="max-w-[min(20rem,100%)] max-h-60 rounded-lg border border-[var(--border-color)] cursor-pointer hover:opacity-90 transition-opacity"
          onClick={() => onImageClick?.(fileUrl)}
        />
        <span className="block text-xs text-[var(--text-faint)] mt-0.5">{file.filename}</span>
      </div>
    );
  }

  // 2026-11-22: 動画・音声（.devrelay-output の MIME 追加に伴い WebUI でもインライン再生できるようにする）
  if (isVideo) {
    return (
      <div>
        <video src={fileUrl} controls className="max-w-md rounded-lg border border-[var(--border-color)]" />
        <span className="block text-xs text-[var(--text-faint)] mt-0.5">{file.filename}</span>
      </div>
    );
  }
  if (isAudio) {
    return (
      <div>
        <audio src={fileUrl} controls className="max-w-md" />
        <span className="block text-xs text-[var(--text-faint)] mt-0.5">{file.filename}</span>
      </div>
    );
  }

  /* テキスト系: プレビューカード */
  if (isText) {
    return <TextPreviewCard file={file} fileUrl={fileUrl} />;
  }

  /* バイナリ/不明: ダウンロードカード */
  return <BinaryFileCard file={file} fileUrl={fileUrl} />;
}

/** ツール承認カード（exec モード時にインライン表示） */
function ToolApprovalCard({
  approval,
  onRespond,
}: {
  approval: {
    requestId: string;
    toolName: string;
    toolInput: Record<string, unknown>;
    title?: string;
    description?: string;
    status: 'pending' | 'allow' | 'deny';
  };
  onRespond: (requestId: string, behavior: 'allow' | 'deny', approveAll?: boolean, alwaysAllow?: boolean) => void;
}) {
  /** ツール入力を人が読める形式で表示 */
  const formatInput = () => {
    if (approval.toolName === 'Bash' && approval.toolInput.command) {
      return String(approval.toolInput.command);
    }
    if ((approval.toolName === 'Read' || approval.toolName === 'Write' || approval.toolName === 'Edit') && approval.toolInput.file_path) {
      return String(approval.toolInput.file_path);
    }
    if (approval.toolName === 'Glob' && approval.toolInput.pattern) {
      return String(approval.toolInput.pattern);
    }
    if (approval.toolName === 'Grep' && approval.toolInput.pattern) {
      return `${approval.toolInput.pattern}${approval.toolInput.path ? ` in ${approval.toolInput.path}` : ''}`;
    }
    // その他: JSON 表示（短縮）
    const json = JSON.stringify(approval.toolInput);
    return json.length > 120 ? json.substring(0, 120) + '...' : json;
  };

  const statusColors = {
    pending: 'border-amber-500/30 bg-amber-900/10 dark:bg-amber-500/5',
    allow: 'border-green-500/30 bg-green-900/10 dark:bg-green-500/5',
    deny: 'border-red-500/30 bg-red-900/10 dark:bg-red-500/5',
  };

  const statusIcons = {
    pending: '🔧',
    allow: '✅',
    deny: '❌',
  };

  return (
    <div className={`rounded-lg border p-3 my-2 transition-colors ${statusColors[approval.status]}`}>
      <div className="flex items-center gap-2 mb-1">
        <span>{statusIcons[approval.status]}</span>
        <span className="font-semibold text-sm text-[var(--text-primary)]">{approval.toolName}</span>
        {approval.status !== 'pending' && (
          <span className="text-xs text-[var(--text-muted)]">
            {approval.status === 'allow' ? '許可済み' : '拒否済み'}
          </span>
        )}
      </div>
      <div className="text-xs font-mono text-[var(--text-secondary)] bg-black/5 dark:bg-white/10 rounded px-2 py-1 mb-2 break-all whitespace-pre-wrap">
        {formatInput()}
      </div>
      {approval.status === 'pending' && (
        <div className="flex flex-wrap gap-2">
          <button
            onClick={() => onRespond(approval.requestId, 'allow')}
            className="px-3 py-1 text-xs font-medium rounded bg-green-600/90 text-white hover:bg-green-600 transition-colors"
          >
            ✅ 許可
          </button>
          <button
            onClick={() => onRespond(approval.requestId, 'deny')}
            className="px-3 py-1 text-xs font-medium rounded bg-red-600/90 text-white hover:bg-red-600 transition-colors"
          >
            ❌ 拒否
          </button>
          <button
            onClick={() => onRespond(approval.requestId, 'allow', true)}
            className="px-3 py-1 text-xs font-medium rounded bg-slate-600 text-white hover:bg-slate-500 transition-colors"
          >
            🔓 以降すべて許可
          </button>
          <button
            onClick={() => onRespond(approval.requestId, 'allow', false, true)}
            className="px-3 py-1 text-xs font-medium rounded bg-violet-600/90 text-white hover:bg-violet-600 transition-colors"
          >
            📌 常に許可
          </button>
        </div>
      )}
    </div>
  );
}

/** AskUserQuestion 質問カード */
function QuestionCard({
  approval,
  onRespond,
}: {
  approval: {
    requestId: string;
    toolName: string;
    toolInput: Record<string, unknown>;
    status: 'pending' | 'allow' | 'deny';
  };
  onRespond: (requestId: string, behavior: 'allow' | 'deny', approveAll?: boolean, alwaysAllow?: boolean, answers?: Record<string, string>) => void;
}) {
  const questions = (approval.toolInput as any).questions as Array<{
    question: string;
    header?: string;
    multiSelect?: boolean;
    options: Array<{ label: string; description?: string }>;
  }> || [];

  const [selectedAnswers, setSelectedAnswers] = useState<Record<string, string>>({});
  /** 「その他」モードの質問（テキスト入力表示中） */
  const [otherMode, setOtherMode] = useState<Record<string, boolean>>({});
  /** 「その他」のテキスト入力値 */
  const [otherText, setOtherText] = useState<Record<string, string>>({});

  /** 選択肢をクリック（「その他」モードを解除） */
  const handleSelect = (question: string, label: string) => {
    setSelectedAnswers(prev => ({ ...prev, [question]: label }));
    setOtherMode(prev => ({ ...prev, [question]: false }));
  };

  /** 「その他」ボタンをクリック → テキスト入力モードに切替 */
  const handleOtherClick = (question: string) => {
    setOtherMode(prev => ({ ...prev, [question]: true }));
    setSelectedAnswers(prev => { const n = { ...prev }; delete n[question]; return n; });
  };

  /** 「その他」テキスト確定 */
  const handleOtherConfirm = (question: string) => {
    const text = (otherText[question] || '').trim();
    if (text) {
      setSelectedAnswers(prev => ({ ...prev, [question]: text }));
    }
  };

  /** 回答を送信 */
  const handleSubmit = () => {
    onRespond(approval.requestId, 'allow', false, false, selectedAnswers);
  };

  /** 全質問に回答済みかチェック */
  const allAnswered = questions.every(q => {
    const answer = selectedAnswers[q.question];
    return answer && answer.trim().length > 0;
  });

  const statusColors = {
    pending: 'border-sky-300 bg-sky-50',
    allow: 'border-emerald-300 bg-emerald-50',
    deny: 'border-slate-300 bg-slate-100',
  };

  return (
    <div className={`rounded-lg border-2 p-4 my-2 transition-colors ${statusColors[approval.status]}`}>
      {questions.map((q, qi) => (
        <div key={qi} className="mb-3">
          <div className="flex items-center gap-2 mb-3">
            <span className="text-lg">❓</span>
            <span className="font-semibold text-sm text-slate-800">{q.question}</span>
          </div>
          {approval.status === 'pending' ? (
            <div>
              <div className="flex flex-wrap gap-2">
                {q.options.map((opt, oi) => (
                  <button
                    key={oi}
                    onClick={() => handleSelect(q.question, opt.label)}
                    className={`px-4 py-2 text-sm font-medium rounded-lg transition-all ${
                      selectedAnswers[q.question] === opt.label && !otherMode[q.question]
                        ? 'bg-sky-500 text-white shadow-md ring-2 ring-sky-300'
                        : 'bg-white text-slate-800 border border-slate-300 hover:bg-sky-50 hover:border-sky-400'
                    }`}
                    title={opt.description}
                  >
                    {opt.label}
                  </button>
                ))}
                <button
                  onClick={() => handleOtherClick(q.question)}
                  className={`px-4 py-2 text-sm font-medium rounded-lg transition-all ${
                    otherMode[q.question]
                      ? 'bg-amber-500 text-white shadow-md ring-2 ring-amber-300'
                      : 'bg-white text-slate-500 border border-dashed border-slate-300 hover:bg-amber-50 hover:border-amber-400 hover:text-slate-700'
                  }`}
                >
                  その他...
                </button>
              </div>
              {otherMode[q.question] && (
                <div className="flex gap-2 mt-2">
                  <input
                    type="text"
                    value={otherText[q.question] || ''}
                    onChange={(e) => setOtherText(prev => ({ ...prev, [q.question]: e.target.value }))}
                    onKeyDown={(e) => { if (e.key === 'Enter') handleOtherConfirm(q.question); }}
                    placeholder="回答を入力..."
                    className="flex-1 px-3 py-1.5 text-sm rounded-lg border border-slate-300 bg-white text-slate-800 focus:outline-none focus:ring-2 focus:ring-sky-300 focus:border-sky-400"
                    autoFocus
                  />
                  <button
                    onClick={() => handleOtherConfirm(q.question)}
                    disabled={!(otherText[q.question] || '').trim()}
                    className={`px-3 py-1.5 text-xs font-medium rounded-lg transition-all ${
                      (otherText[q.question] || '').trim()
                        ? 'bg-sky-500 text-white hover:bg-sky-400'
                        : 'bg-slate-200 text-slate-400 cursor-not-allowed'
                    }`}
                  >
                    OK
                  </button>
                </div>
              )}
            </div>
          ) : (
            <div className="text-sm text-slate-600">
              回答: <span className="font-medium text-slate-800">{selectedAnswers[q.question] || '(スキップ)'}</span>
            </div>
          )}
          {q.options.some(o => o.description) && approval.status === 'pending' && selectedAnswers[q.question] && (
            <div className="text-xs text-slate-500 mt-2 ml-1 italic">
              💡 {q.options.find(o => o.label === selectedAnswers[q.question])?.description}
            </div>
          )}
        </div>
      ))}
      {approval.status === 'pending' && (
        <div className="flex gap-2 mt-3 pt-2 border-t border-slate-200">
          <button
            onClick={handleSubmit}
            disabled={!allAnswered}
            className={`px-4 py-1.5 text-xs font-medium rounded-lg transition-all ${
              allAnswered
                ? 'bg-sky-500 text-white hover:bg-sky-400 shadow-sm'
                : 'bg-slate-200 text-slate-400 cursor-not-allowed'
            }`}
          >
            📩 回答を送信
          </button>
          <button
            onClick={() => onRespond(approval.requestId, 'deny')}
            className="px-4 py-1.5 text-xs font-medium rounded-lg bg-slate-200 text-slate-600 hover:bg-slate-300 transition-colors"
          >
            スキップ
          </button>
        </div>
      )}
      {approval.status !== 'pending' && (
        <div className="text-xs text-slate-500">
          {approval.status === 'allow' ? '✅ 回答済み' : '⏭️ スキップ'}
        </div>
      )}
    </div>
  );
}

/**
 * Discord 風メッセージ行。
 * 性能（2026-11-21）: ChatPage は入力 1 文字・進捗 1 秒ごとに再描画されるため memo で包み、
 * props（message オブジェクト・表示名/色・setLightboxImage）が同じ行は描き直さない。
 */
const MessageRow = memo(function MessageRow({
  message,
  userName,
  userColor,
  userAvatar,
  aiName,
  aiColor,
  aiAvatar,
  onImageClick,
}: {
  message: ChatMessage;
  userName: string;
  userColor: string;
  userAvatar?: string;
  aiName: string;
  aiColor: string;
  aiAvatar?: string;
  onImageClick?: (src: string) => void;
}) {
  const { locale } = useLanguage();
  const isUser = message.role === 'user';
  const displayName = isUser ? userName : aiName;
  const displayColor = isUser ? userColor : aiColor;
  const displayAvatar = isUser ? userAvatar : aiAvatar;

  return (
    <div className="flex gap-3 px-1 md:px-2 py-1 hover:bg-[var(--bg-hover)] rounded group">
      {/* スマホでは本文の幅を優先してアイコンを出さない（名前の行は残る） */}
      <div className="hidden md:block shrink-0">
        <Avatar name={displayName} color={displayColor} image={displayAvatar} />
      </div>
      <div className="min-w-0 flex-1">
        <div className="flex items-baseline gap-2">
          <span className="font-semibold text-sm" style={{ color: displayColor }}>
            {displayName}
          </span>
          {message.sourceProjectName && (
            <span className="text-xs px-1.5 py-0.5 rounded bg-blue-500/20 text-blue-400" title={`from ${message.sourceProjectName}`}>
              🔗 {message.sourceProjectName}
            </span>
          )}
          {/* 今日以外のメッセージは日付も付ける（過去の会話がどの日か分かるように）。
              マウスを乗せると曜日・秒まで出す */}
          <span className="text-xs text-[var(--text-faint)]" title={formatMessageTimeFull(message.timestamp, locale)}>
            {formatMessageTime(message.timestamp, locale)}
          </span>
        </div>
        <div className="text-sm text-[var(--text-primary)] leading-relaxed">
          {isUser ? <ReviewMessageBody text={message.content} /> : <MarkdownBody text={message.content} />}
        </div>
        {message.files && message.files.length > 0 && (
          <div className="mt-2 space-y-2">
            {message.files.map((f, i) => (
              <FilePreviewCard key={i} file={f} onImageClick={onImageClick} />
            ))}
          </div>
        )}
      </div>
    </div>
  );
});

/**
 * Discord 風進捗インジケーター。
 * 2026-09-30: 停止ボタンを追加。`cancel` state は呼び出し元（ChatPage の Tab.cancel）に持たせ、
 * このコンポーネントはアンマウント/再マウントされうる（`k` 直後、進捗表示は一度消えて最大30秒
 * 再出現しうる）ため、停止ボタンの状態をこのコンポーネントのローカル state には一切持たない。
 * `cancelPhase` は render のたびに `resolveCancelPhase()` で再計算し（既存の1秒タイマーが
 * 再レンダーのトリガーを兼ねるため、確認状態の自動解除もこの再計算だけで成立する）。
 */
function ProgressIndicator({ output, elapsed, aiName, aiColor, aiAvatar, cancel, sessionId, connected, onCancelClick }: {
  output: string;
  elapsed: number;
  aiName: string;
  aiColor: string;
  aiAvatar?: string;
  cancel: CancelUiState;
  sessionId: string | null;
  connected: boolean;
  onCancelClick: () => void;
}) {
  const { locale, t } = useLanguage();
  /** ローカル経過タイマー（WS 切断中もカウント継続） */
  const [localElapsed, setLocalElapsed] = useState(elapsed);
  const startTimeRef = useRef(Date.now() - elapsed * 1000);

  // サーバーから新しい elapsed を受信したら基準時刻を同期
  useEffect(() => {
    startTimeRef.current = Date.now() - elapsed * 1000;
  }, [elapsed]);

  // 1秒間隔でローカルカウントアップ（停止ボタンの confirm 猶予切れ等の再計算も兼ねる）
  useEffect(() => {
    const timer = setInterval(() => {
      setLocalElapsed(Math.floor((Date.now() - startTimeRef.current) / 1000));
    }, 1000);
    return () => clearInterval(timer);
  }, []);

  const cancelPhase: CancelPhase = resolveCancelPhase({ state: cancel, sessionId, nowMs: Date.now() });
  const cancelLabel = cancelPhase === 'confirm' ? t('chat.stopConfirm')
    : cancelPhase === 'requesting' ? t('chat.stopRequesting')
    : cancelPhase === 'stalled' ? t('chat.stopStalled')
    : t('chat.stop');
  const cancelDisabled = !connected || cancelPhase === 'requesting';

  return (
    <div className="flex gap-3 px-2 py-1 hover:bg-[var(--bg-hover)] rounded">
      <Avatar name={aiName} color={aiColor} image={aiAvatar} />
      <div className="min-w-0 flex-1">
        <div className="flex items-baseline gap-2">
          <span className="font-semibold text-sm" style={{ color: aiColor }}>
            {aiName}
          </span>
          <span className="text-xs text-[var(--text-faint)]">
            {new Date().toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' })}
          </span>
        </div>
        <div className="flex items-center gap-2 text-sm text-[var(--text-link)]">
          <span className="animate-pulse">●</span>
          <span>{t('chat.processing')} ({localElapsed}s)</span>
          <button
            type="button"
            onClick={onCancelClick}
            disabled={cancelDisabled}
            title={t('chat.stopTitle')}
            aria-label={t('chat.stopTitle')}
            className={`ml-1 px-2 py-0.5 rounded text-xs border transition-colors ${
              cancelPhase === 'confirm'
                ? 'border-red-500 text-red-500 bg-red-500/10 hover:bg-red-500/20'
                : cancelPhase === 'stalled'
                ? 'border-amber-500 text-amber-500 bg-amber-500/10 hover:bg-amber-500/20'
                : 'border-[var(--border-default)] text-[var(--text-muted)] hover:text-[var(--text-primary)]'
            } ${cancelDisabled ? 'opacity-50 cursor-not-allowed' : ''}`}
          >
            ⛔ {cancelLabel}
          </button>
        </div>
        {output && (
          <pre className="text-xs text-[var(--text-secondary)] bg-[var(--bg-base)] rounded p-2 mt-1 overflow-x-auto max-h-48 overflow-y-auto">
            {output}
          </pre>
        )}
      </div>
    </div>
  );
}

/** 画像ライトボックス（クリックで全画面表示） */
function ImageLightbox({ src, onClose }: { src: string; onClose: () => void }) {
  useEffect(() => {
    const handleKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', handleKey);
    return () => document.removeEventListener('keydown', handleKey);
  }, [onClose]);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/80"
      onClick={onClose}
    >
      <button
        onClick={onClose}
        className="absolute top-4 right-4 text-white/70 hover:text-white text-2xl leading-none p-2"
        title="閉じる"
      >
        <svg className="w-6 h-6" fill="none" viewBox="0 0 24 24" strokeWidth="2" stroke="currentColor">
          <path strokeLinecap="round" strokeLinejoin="round" d="M6 18 18 6M6 6l12 12" />
        </svg>
      </button>
      <img
        src={src}
        alt="拡大画像"
        className="max-w-[90vw] max-h-[90vh] object-contain rounded"
        onClick={e => e.stopPropagation()}
      />
    </div>
  );
}

/** 添付ファイルプレビュー。画像は大きめサムネ＋クリック拡大、ファイルはファイル名+サイズ表示 */
function AttachmentPreview({ files, onRemove, onImageClick }: { files: FileAttachment[]; onRemove: (i: number) => void; onImageClick?: (src: string) => void }) {
  if (files.length === 0) return null;
  return (
    <div className="flex flex-wrap gap-2 px-4 py-2 bg-[var(--bg-secondary)] border-t border-[var(--border-color)]">
      {files.map((file, i) => {
        const isImage = file.mimeType.startsWith('image/');
        if (isImage) {
          const dataUrl = `data:${file.mimeType};base64,${file.content}`;
          return (
            <div key={i} className="relative group">
              <img
                src={dataUrl}
                alt={file.filename}
                className="max-h-40 max-w-xs object-contain rounded-lg border border-[var(--border-color)] cursor-pointer hover:opacity-90 transition-opacity"
                onClick={() => onImageClick?.(dataUrl)}
              />
              <button
                onClick={() => onRemove(i)}
                className="absolute -top-1.5 -right-1.5 w-5 h-5 bg-red-500 text-white rounded-full flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity"
                title="削除"
              >
                <svg className="w-3 h-3" fill="none" viewBox="0 0 24 24" strokeWidth="2.5" stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M6 18 18 6M6 6l12 12" />
                </svg>
              </button>
            </div>
          );
        }
        return (
          <div key={i} className="relative flex items-center gap-2 bg-[var(--bg-tertiary)] rounded-lg px-3 py-1.5 text-sm text-[var(--text-secondary)]">
            <svg className="w-4 h-4 text-[var(--text-muted)]" fill="none" viewBox="0 0 24 24" strokeWidth="1.5" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" d="M19.5 14.25v-2.625a3.375 3.375 0 0 0-3.375-3.375h-1.5A1.125 1.125 0 0 1 13.5 7.125v-1.5a3.375 3.375 0 0 0-3.375-3.375H8.25m2.25 0H5.625c-.621 0-1.125.504-1.125 1.125v17.25c0 .621.504 1.125 1.125 1.125h12.75c.621 0 1.125-.504 1.125-1.125V11.25a9 9 0 0 0-9-9Z" />
            </svg>
            <span className="max-w-[120px] truncate">{file.filename}</span>
            <span className="text-xs text-[var(--text-faint)]">{formatFileSize(file.content)}</span>
            <button onClick={() => onRemove(i)} className="ml-1 text-[var(--text-faint)] hover:text-red-400" title="削除">
              <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" strokeWidth="2" stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" d="M6 18 18 6M6 6l12 12" />
              </svg>
            </button>
          </div>
        );
      })}
    </div>
  );
}

// ---------------------------------------------------------------------------
// タブバー
// ---------------------------------------------------------------------------

/** 右クリックメニューの推定サイズ（`clampContextMenuPosition` の画面内クランプ計算用）。
 *  実測ではなく固定値だが、4項目・compact な行高のメニューには十分な余裕を持たせてある。 */
const TAB_CONTEXT_MENU_WIDTH = 200;
const TAB_CONTEXT_MENU_HEIGHT = 170;

function TabBar({
  tabs,
  activeTabId,
  onSelectTab,
  onCloseTab,
  onCloseTabs,
  onTogglePin,
  onReorder,
  onDoubleClickTab,
  onRenameTab,
}: {
  tabs: Tab[];
  activeTabId: string | null;
  onSelectTab: (projectId: string) => void;
  onCloseTab: (projectId: string) => void;
  /** 一括クローズ（右クリックメニュー）。scopeIds には現在表示中のタブ（= この `tabs` prop
   *  そのもの）の projectId 列を渡す（サーバー絞り込み中に隠れたタブを巻き込まないため）。 */
  onCloseTabs: (scope: CloseScope, targetId: string, scopeIds: string[]) => void;
  onTogglePin: (projectId: string) => void;
  onReorder: (fromId: string, toId: string, side: DropSide) => void;
  onDoubleClickTab: () => void;
  onRenameTab: (projectId: string, newName: string) => void;
}) {
  /** ドラッグ中のタブ projectId */
  const dragIdRef = useRef<string | null>(null);
  /** ドロップ先のタブ projectId + どちら側（前/後ろ）に入るか。
   *  青い棒の表示にもこの判定結果をそのまま使うため、線の位置と実際の着地点が必ず一致する
   *  （旧実装は方向から挿入位置を推測し、ハイライトは常に左端固定だったため不一致が起きていた）。 */
  const [dragOver, setDragOver] = useState<{ id: string; side: DropSide } | null>(null);
  /** 編集中のタブ projectId */
  const [editingTabId, setEditingTabId] = useState<string | null>(null);
  const editInputRef = useRef<HTMLInputElement | null>(null);
  const tabBarRef = useRef<HTMLDivElement | null>(null);

  // スマホ対応: タブが画面幅に収まらないとき、選択中のタブを常に見える位置へ寄せる
  // （PC は flex-wrap で折り返すため主にスマホの横幅で効く。多段折り返し時は縦スクロールにも効く）
  useEffect(() => {
    if (!activeTabId || !tabBarRef.current) return;
    const el = tabBarRef.current.querySelector<HTMLElement>(`[data-tab-id="${CSS.escape(activeTabId)}"]`);
    el?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [activeTabId]);

  /** 右クリックメニュー（他のタブ/以降のタブ/すべて閉じる）。多段折り返し・画面端に対応するため
   *  `position: fixed` + クリック座標で開く（`clampContextMenuPosition` で画面内に収める）。 */
  const [menu, setMenu] = useState<{ projectId: string; left: number; top: number } | null>(null);

  /** 編集確定 */
  const commitEdit = useCallback((projectId: string) => {
    const value = editInputRef.current?.value.trim() ?? '';
    onRenameTab(projectId, value);
    setEditingTabId(null);
  }, [onRenameTab]);

  // 右クリックメニューを外側クリック・Escape・リサイズ・タブバーのスクロールで閉じる。
  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(null);
    const onKeyDown = (e: globalThis.KeyboardEvent) => { if (e.key === 'Escape') close(); };
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', onKeyDown);
    window.addEventListener('resize', close);
    window.addEventListener('scroll', close, true);
    return () => {
      document.removeEventListener('mousedown', close);
      document.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('resize', close);
      window.removeEventListener('scroll', close, true);
    };
  }, [menu]);

  if (tabs.length === 0) return null;

  // 並び順は保存済み tab_order（= tabs 配列そのもの）のみで決める。
  // ★（pinned）は並び順には一切関与しない（「閉じられない」印としてのみ機能する。
  // 旧実装はここでピン優先に再ソートしており、D&D の結果が毎描画で巻き戻る既存バグの真因だった）。

  return (
    <>
    {/* タブは1行固定の横スクロールではなく、右端まで来たら次の段へ折り返す（flex-wrap）。
       旧実装は overflow-x-auto で、タブが増えると右端のタブが画面外に出たまま
       アクティブタブへの自動スクロールも無く、事実上到達できないタブが生まれていた。
       max-h + overflow-y-auto は「タブが極端に多いときにチャット本文を潰さない」ための
       安全弁であり、通常のタブ数（〜30個程度）では発動しない。 */}
    <div ref={tabBarRef} className="flex flex-wrap items-center content-start shrink-0 max-h-[30vh] overflow-y-auto bg-[var(--bg-secondary)] border-b border-[var(--border-color)]">
      {tabs.map((tab) => {
        const isActive = tab.projectId === activeTabId;
        const isEditing = editingTabId === tab.projectId;
        const displayName = tab.customName || tab.projectName;
        return (
          <div
            key={tab.projectId}
            data-tab-id={tab.projectId}
            draggable={!isEditing}
            onDragStart={(e) => {
              dragIdRef.current = tab.projectId;
              e.dataTransfer.setData('text/x-devrelay-project', tab.projectId);
            }}
            onDragOver={(e) => {
              e.preventDefault();
              const side = resolveDropSide(e.clientX, e.currentTarget.getBoundingClientRect());
              // side/id が変わらない限り setState しない（dragover は高頻度で発火するため）
              setDragOver(prev => (prev?.id === tab.projectId && prev.side === side) ? prev : { id: tab.projectId, side });
            }}
            onDrop={(e) => {
              if (dragIdRef.current !== null && dragIdRef.current !== tab.projectId) {
                const side = resolveDropSide(e.clientX, e.currentTarget.getBoundingClientRect());
                onReorder(dragIdRef.current, tab.projectId, side);
              }
              dragIdRef.current = null;
              setDragOver(null);
            }}
            onDragEnd={() => { dragIdRef.current = null; setDragOver(null); }}
            onContextMenu={(e) => {
              e.preventDefault();
              e.stopPropagation();
              const { left, top } = clampContextMenuPosition({
                x: e.clientX, y: e.clientY,
                width: TAB_CONTEXT_MENU_WIDTH, height: TAB_CONTEXT_MENU_HEIGHT,
                viewportWidth: window.innerWidth, viewportHeight: window.innerHeight,
                margin: 8,
              });
              setMenu({ projectId: tab.projectId, left, top });
            }}
            className={`
              group flex items-center gap-1 md:gap-1.5 px-2 md:px-3 py-1.5 text-xs md:text-sm cursor-pointer border-b-2 shrink-0 select-none
              border-l-2 border-r-2
              ${isActive
                ? 'border-b-blue-500 text-[var(--text-primary)] bg-[var(--bg-hover)]'
                : 'border-b-transparent text-[var(--text-muted)] hover:text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]'
              }
              ${dragOver?.id === tab.projectId && dragIdRef.current !== tab.projectId
                ? (dragOver.side === 'before' ? 'border-l-blue-400 border-r-transparent' : 'border-l-transparent border-r-blue-400')
                : 'border-l-transparent border-r-transparent'
              }
            `}
            onClick={() => onSelectTab(tab.projectId)}
            onDoubleClick={onDoubleClickTab}
          >
            {/* ピン止めアイコン（ピン済み時は常時表示、未ピン時はホバーで表示） */}
            <button
              onClick={(e) => { e.stopPropagation(); onTogglePin(tab.projectId); }}
              className={`shrink-0 transition-opacity ${
                tab.pinned
                  ? 'text-[var(--text-link)] opacity-100'
                  : 'text-[var(--text-faint)] opacity-0 group-hover:opacity-60 hover:!opacity-100'
              }`}
              title={tab.pinned ? 'ピン止め解除' : 'ピン止め'}
            >
              <svg className="w-3 h-3" viewBox="0 0 16 16" fill="currentColor">
                <path d="M4.456.734a1.75 1.75 0 0 1 2.826.504l.613 1.327a3.1 3.1 0 0 0 2.084 1.707l2.454.584c1.332.317 1.8 1.972.78 2.748L11.06 9.3a3.1 3.1 0 0 0-1.088 2.39l.06 1.9c.04 1.32-1.283 2.24-2.4 1.67L5.4 14.14a3.1 3.1 0 0 0-2.7-.09L1.28 14.75c-1.097.53-2.348-.43-2.27-1.74l.12-1.96a3.1 3.1 0 0 0-.97-2.44L-3.38 7.14c-.98-.87-.42-2.5.93-2.71l2.5-.4a3.1 3.1 0 0 0 2.16-1.56z" transform="translate(3, 1) scale(0.8)" />
              </svg>
            </button>
            {/* 状態アイコン: 実行中 → スピナー、完了 → チェック、通常 → # */}
            {tab.progress ? (
              <span className="w-3 h-3 border-2 border-[var(--accent-blue)] border-t-transparent rounded-full animate-spin inline-block shrink-0" />
            ) : tab.completed ? (
              <span className="text-green-500 text-xs shrink-0">✓</span>
            ) : (
              <span className="text-[var(--text-faint)]">#</span>
            )}
            {/* タブ名: ダブルクリックでインライン編集 */}
            {isEditing ? (
              <input
                ref={editInputRef}
                defaultValue={displayName}
                className="bg-[var(--bg-base)] text-[var(--text-primary)] border border-[var(--border-color)] rounded px-1 text-sm w-24 outline-none focus:border-blue-500"
                onClick={(e) => e.stopPropagation()}
                onDoubleClick={(e) => e.stopPropagation()}
                onKeyDown={(e) => {
                  e.stopPropagation();
                  if (e.key === 'Enter') commitEdit(tab.projectId);
                  if (e.key === 'Escape') setEditingTabId(null);
                }}
                onBlur={() => commitEdit(tab.projectId)}
                autoFocus
              />
            ) : (
              <span
                className={`${isActive ? 'font-semibold' : ''} ${tab.preview ? 'italic' : ''}`}
                onDoubleClick={(e) => {
                  e.stopPropagation();
                  setEditingTabId(tab.projectId);
                }}
                title={tab.preview
                  ? 'プレビュー: 別の会話を開くと置き換わります。入力・送信・ピン止め等で固定されます'
                  : 'ダブルクリックで名前を変更'}
              >
                {displayName}
              </span>
            )}
            {/* 閉じるボタン: ピン止め時は非表示 */}
            {!tab.pinned && (
              <button
                onClick={(e) => { e.stopPropagation(); onCloseTab(tab.projectId); }}
                className={`ml-1 text-[var(--text-faint)] hover:text-red-400 opacity-0 group-hover:opacity-100 transition-opacity ${isActive ? 'max-md:opacity-100' : ''}`}
                title="タブを閉じる"
              >
                <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" strokeWidth="2" stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M6 18 18 6M6 6l12 12" />
                </svg>
              </button>
            )}
          </div>
        );
      })}
    </div>
    {/* 右クリックメニュー: このタブ/他のタブ/以降のタブ/すべて閉じる（ピン止めは常に除外）。
        `position: fixed` で開く（多段折り返し・`overflow-y-auto` のタブ行コンテナ内に絶対配置で
        差し込むとスクロールで一緒に流れクリップされるため、タブ行コンテナの兄弟として置く）。 */}
    {menu && (() => {
      const scopeIds = tabs.map(t => t.projectId);
      const idx = scopeIds.indexOf(menu.projectId);
      const targetTab = tabs.find(t => t.projectId === menu.projectId);
      const hasOthers = tabs.some(t => t.projectId !== menu.projectId && !t.pinned);
      const hasRight = idx !== -1 && tabs.slice(idx + 1).some(t => !t.pinned);
      const hasAnyClosable = tabs.some(t => !t.pinned);
      const run = (scope: CloseScope) => { onCloseTabs(scope, menu.projectId, scopeIds); setMenu(null); };
      const itemClass = 'w-full text-left px-3 py-1.5 hover:bg-[var(--bg-hover)] disabled:opacity-40 disabled:cursor-not-allowed text-[var(--text-primary)]';
      return (
        <div
          className="fixed z-50 py-1 rounded border border-[var(--border-color)] bg-[var(--bg-secondary)] shadow-lg text-sm min-w-[180px]"
          style={{ left: menu.left, top: menu.top }}
          onMouseDown={(e) => e.stopPropagation()}
        >
          <button className={itemClass} disabled={!!targetTab?.pinned} onClick={() => run('self')}>
            タブを閉じる
          </button>
          <button className={itemClass} disabled={!hasOthers} onClick={() => run('others')}>
            他のタブを閉じる
          </button>
          <button className={itemClass} disabled={!hasRight} onClick={() => run('right')}>
            以降のタブを閉じる
          </button>
          <button className={itemClass} disabled={!hasAnyClosable} onClick={() => run('all')}>
            すべてのタブを閉じる
          </button>
        </div>
      );
    })()}
    </>
  );
}

// ---------------------------------------------------------------------------
// サイドバー
// ---------------------------------------------------------------------------

function Sidebar({
  machineList,
  openTabIds,
  activeTabId,
  onSelectProject,
  collapsed,
  onToggle,
  mode,
  onChangeMode,
  servers,
  activeServerId,
  onSelectServer,
  onCreateServer,
  onRenameServer,
  onDeleteServer,
  onRemoveProject,
  onAddProjectToServer,
  tabCustomNames,
  onReorderServerProjects,
  variant,
  headerAction,
  conversationsSlot,
  crossGroups,
  onSelectCrossProject,
}: {
  machineList: Machine[];
  openTabIds: Set<string>;
  activeTabId: string | null;
  onSelectProject: (projectId: string, registerToActiveServer?: boolean) => void;
  collapsed: boolean;
  onToggle: () => void;
  mode: SidebarMode;
  onChangeMode: (mode: SidebarMode) => void;
  servers: ChatServer[];
  activeServerId: string | null;
  onSelectServer: (id: string | null) => void;
  onCreateServer: (name: string) => void;
  onRenameServer: (id: string, name: string) => void;
  onDeleteServer: (id: string) => void;
  onRemoveProject: (serverId: string, projectId: string) => void;
  onAddProjectToServer: (serverId: string, projectId: string) => void;
  /** タブのカスタム名マップ（projectId → customName） */
  tabCustomNames: Record<string, string>;
  onReorderServerProjects: (serverId: string, fromIndex: number, toIndex: number) => void;
  /** 'drawer': モバイル専用の左端固定ドロワー（従来位置） / 'rail': 右レール内（幅・スクロールは親が管理） */
  variant: 'drawer' | 'rail';
  /** rail インスタンスのみ: 右レールの折りたたみボタン等をヘッダー行に追加表示する */
  headerAction?: React.ReactNode;
  /** Pulse モードで表示する会話一覧。取得は ChatPage 側で一度だけ行う。 */
  conversationsSlot?: React.ReactNode;
  /** クロスユーザー Team Phase C: 購読/借用プロジェクト一覧（Agents モード末尾に表示。
   *  0 件ならセクションごと非表示。取得は ChatPage 側で1つだけ行い両インスタンスに渡す
   *  （独立 30 秒ポーリング、machinesApi.list() の 10 秒ポーリングには混ぜない）。 */
  crossGroups: CrossAskOwnerGroup[];
  /** クロス行クリック（`//connect` を送らず質問専用タブを開く）。 */
  onSelectCrossProject: (projectId: string, meta: { label: string; ownerLabel: string; machineName: string; teamName: string; origin: 'invite' | 'subscription' }) => void;
}) {
  const { t } = useLanguage();
  const [expandedMachines, setExpandedMachines] = useState<Set<string>>(new Set());
  /** サーバー内プロジェクトの展開状態 */
  const [expandedServers, setExpandedServers] = useState<Set<string>>(new Set());
  /** サーバー名のインライン編集中 ID */
  const [editingServerId, setEditingServerId] = useState<string | null>(null);
  /** 新規サーバー作成入力中 */
  const [creatingServer, setCreatingServer] = useState(false);
  /** サーバー内プロジェクト並べ替え用 ref */
  const projDragIdxRef = useRef<{ serverId: string; index: number } | null>(null);
  const projDragOverIdxRef = useRef<number | null>(null);
  /** ドラッグオーバー中のサーバー ID（ハイライト用） */
  const [dragOverServerId, setDragOverServerId] = useState<string | null>(null);
  const editServerInputRef = useRef<HTMLInputElement>(null);
  const newServerInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (machineList.length > 0 && expandedMachines.size === 0) {
      const onlineIds = machineList.filter(m => m.status === 'online').map(m => m.id);
      setExpandedMachines(new Set(onlineIds.length > 0 ? onlineIds : [machineList[0].id]));
    }
  }, [machineList, expandedMachines.size]);

  /** サーバー作成入力にフォーカス */
  useEffect(() => {
    if (creatingServer) newServerInputRef.current?.focus();
  }, [creatingServer]);

  /** サーバー名編集入力にフォーカス */
  useEffect(() => {
    if (editingServerId) editServerInputRef.current?.focus();
  }, [editingServerId]);

  const toggleMachine = (id: string) => {
    setExpandedMachines(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  };

  const toggleServer = (id: string) => {
    setExpandedServers(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  };

  const sorted = [...machineList].sort((a, b) => {
    if (a.status === 'online' && b.status !== 'online') return -1;
    if (a.status !== 'online' && b.status === 'online') return 1;
    return (a.displayName ?? a.name).localeCompare(b.displayName ?? b.name);
  });

  /** projectId → プロジェクト表示名の逆引きマップ（displayName 優先） */
  const projectNameMap = new Map<string, string>();
  for (const m of machineList) {
    for (const p of m.projects) {
      projectNameMap.set(p.id, p.displayName ?? p.name);
    }
  }

  /** drawer インスタンスのみ、開いている間はモバイルオーバーレイを出す（rail インスタンスは常に非表示） */
  const showMobileOverlay = variant === 'drawer' && !collapsed;
  /** transform は variant='drawer' のときのみ collapsed に応じて切り替える（rail は常に translate なし） */
  const drawerTranslateClass = variant === 'drawer' ? (collapsed ? '-translate-x-full' : 'translate-x-0') : '';

  return (
    <>
      {showMobileOverlay && (
        <div className="fixed inset-0 bg-black/50 z-20 md:hidden" onClick={onToggle} />
      )}

      <aside className={`${drawerTranslateClass} ${resolveSidebarShellClass(variant)}`}>
        {/* ヘッダー: Agents / Servers / Pulse 切り替え。 */}
        <div className="flex items-center justify-between px-2 py-2 border-b border-[var(--border-color)] min-w-0">
          <div className="flex gap-0.5 min-w-0 overflow-hidden">
            <button
              onClick={() => onChangeMode('servers')}
              className={`text-xs px-1.5 py-1 rounded shrink-0 ${
                mode === 'servers'
                  ? 'bg-[var(--bg-selected)] text-[var(--text-primary)] font-semibold'
                  : 'text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]'
              }`}
            >Servers</button>
            <button
              onClick={() => onChangeMode('agents')}
              className={`text-xs px-1.5 py-1 rounded shrink-0 ${
                mode === 'agents'
                  ? 'bg-[var(--bg-selected)] text-[var(--text-primary)] font-semibold'
                  : 'text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]'
              }`}
            >Agents</button>
            <button
              onClick={() => onChangeMode('conversations')}
              className={`text-xs px-1.5 py-1 rounded shrink-0 ${
                mode === 'conversations'
                  ? 'bg-[var(--bg-selected)] text-[var(--text-primary)] font-semibold'
                  : 'text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]'
              }`}
            >{t('sidebar.conversations')}</button>
          </div>
          <div className="flex items-center gap-1">
            <button onClick={onToggle} className="md:hidden text-[var(--text-muted)] hover:text-[var(--text-primary)]">
              <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" strokeWidth="1.5" stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" d="M6 18 18 6M6 6l12 12" />
              </svg>
            </button>
            {headerAction}
          </div>
        </div>

        {mode === 'conversations' && conversationsSlot}
        <div className={`flex-1 overflow-y-auto py-1 ${mode === 'conversations' ? 'hidden' : ''}`}>
          {/* ===== Agents モード ===== */}
          {mode === 'agents' && (
            <>
              {sorted.length === 0 && (
                <div className="px-3 py-4 text-xs text-[var(--text-faint)] text-center">
                  エージェントがありません
                </div>
              )}
              {sorted.map(machine => {
                const displayName = machine.displayName ?? machine.name;
                const isOnline = machine.status === 'online';
                const isExpanded = expandedMachines.has(machine.id);

                return (
                  <div key={machine.id}>
                    <button
                      onClick={() => toggleMachine(machine.id)}
                      className="w-full flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)] hover:text-[var(--text-secondary)]"
                    >
                      <svg
                        className={`w-3 h-3 transition-transform ${isExpanded ? 'rotate-90' : ''}`}
                        fill="none" viewBox="0 0 24 24" strokeWidth="2" stroke="currentColor"
                      >
                        <path strokeLinecap="round" strokeLinejoin="round" d="m8.25 4.5 7.5 7.5-7.5 7.5" />
                      </svg>
                      <span className={`w-2 h-2 rounded-full ${isOnline ? 'bg-green-500' : 'bg-[var(--bg-selected)]'}`} />
                      <span className="truncate">{displayName}</span>
                    </button>

                    {isExpanded && (
                      <div className="ml-2">
                        {machine.projects.length === 0 ? (
                          <div className="px-3 py-1 text-xs text-[var(--text-faint)] italic">プロジェクトなし</div>
                        ) : (
                          machine.projects.map(project => {
                            const hasTab = openTabIds.has(project.id);
                            const isActive = project.id === activeTabId;
                            return (
                              <button
                                key={project.id}
                                onClick={() => {
                                  onSelectProject(project.id, true);
                                  if (variant === 'drawer' && isMobileWidth(window.innerWidth)) onToggle();
                                }}
                                disabled={!isOnline}
                                className={`
                                  w-full text-left flex items-center gap-1.5 px-3 py-1 rounded-md mx-1 text-sm
                                  ${isActive
                                    ? 'bg-[var(--bg-selected)] text-[var(--text-primary)] font-semibold'
                                    : hasTab
                                      ? 'text-[var(--text-primary)] font-semibold hover:bg-[var(--bg-hover)]'
                                      : isOnline
                                        ? 'text-[var(--text-muted)] hover:text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]'
                                        : 'text-[var(--text-faint)] cursor-not-allowed'
                                  }
                                `}
                                title={project.path}
                              >
                                <span className={hasTab ? 'text-yellow-400' : 'text-[var(--text-faint)]'}>
                                  {hasTab ? '★' : '#'}
                                </span>
                                <span className="truncate">{project.displayName ?? project.name}</span>
                              </button>
                            );
                          })
                        )}
                      </div>
                    )}
                  </div>
                );
              })}

              {/* クロスユーザー Team Phase C: 購読・共有されたプロジェクト（0 件なら非表示、
                  既存ツリーの見た目は 1px も変えない）。owner → machine → project の 3 段。 */}
              {crossGroups.length > 0 && (
                <div className="mt-2 pt-2 border-t border-[var(--border-color)]">
                  <div className="px-3 py-1.5 text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                    🔗 購読・共有されたプロジェクト
                  </div>
                  {crossGroups.map(owner => (
                    <div key={owner.ownerLabel} className="ml-1">
                      <div className="px-3 py-1 text-xs text-[var(--text-muted)] truncate">{owner.ownerLabel}</div>
                      {owner.machines.map(machine => (
                        <div key={machine.machineId} className="ml-2">
                          <div className="px-3 py-0.5 flex items-center gap-1.5 text-[11px] text-[var(--text-faint)]">
                            <span className={`w-1.5 h-1.5 rounded-full ${machine.status === 'online' ? 'bg-green-500' : 'bg-[var(--bg-selected)]'}`} />
                            <span className="truncate">{machine.machineName}</span>
                          </div>
                          {machine.projects.map(project => {
                            const isActive = project.projectId === activeTabId;
                            const hasTab = openTabIds.has(project.projectId);
                            return (
                              <button
                                key={project.projectId}
                                onClick={() => {
                                  onSelectCrossProject(project.projectId, {
                                    label: project.label,
                                    ownerLabel: owner.ownerLabel,
                                    machineName: machine.machineName,
                                    teamName: project.teamName,
                                    origin: project.origin,
                                  });
                                  if (variant === 'drawer' && isMobileWidth(window.innerWidth)) onToggle();
                                }}
                                disabled={machine.status !== 'online'}
                                className={`
                                  w-full text-left flex items-center gap-1.5 px-3 py-1 rounded-md mx-1 text-sm
                                  ${isActive
                                    ? 'bg-[var(--bg-selected)] text-[var(--text-primary)] font-semibold'
                                    : hasTab
                                      ? 'text-[var(--text-primary)] font-semibold hover:bg-[var(--bg-hover)]'
                                      : machine.status === 'online'
                                        ? 'text-[var(--text-muted)] hover:text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]'
                                        : 'text-[var(--text-faint)] cursor-not-allowed'
                                  }
                                `}
                                title={`${project.teamName} 経由`}
                              >
                                <span className={hasTab ? 'text-yellow-400' : 'text-[var(--text-faint)]'}>
                                  {hasTab ? '★' : '#'}
                                </span>
                                <span className="truncate flex-1">{project.label}</span>
                                <span className="text-[10px] text-[var(--text-faint)] shrink-0">
                                  {buildCrossTabBadge(project.origin)}
                                </span>
                              </button>
                            );
                          })}
                        </div>
                      ))}
                    </div>
                  ))}
                </div>
              )}
            </>
          )}

          {/* ===== Servers モード ===== */}
          {mode === 'servers' && (
            <>
              {/* 「すべて」ボタン */}
              <button
                onClick={() => onSelectServer(null)}
                className={`
                  w-full text-left flex items-center gap-1.5 px-3 py-1.5 text-sm
                  ${!activeServerId
                    ? 'bg-[var(--bg-selected)] text-[var(--text-primary)] font-semibold'
                    : 'text-[var(--text-muted)] hover:text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]'
                  }
                `}
              >
                <span className="text-[var(--text-faint)]">#</span>
                <span>すべて</span>
              </button>

              {/* サーバー一覧 */}
              {servers.map(server => {
                const isActive = server.id === activeServerId;
                const isExpanded = expandedServers.has(server.id);
                const isEditing = editingServerId === server.id;

                return (
                  <div key={server.id}>
                    <div
                      className={`group flex items-center transition-colors ${
                        dragOverServerId === server.id ? 'bg-[var(--accent-blue)] bg-opacity-15 rounded' : ''
                      }`}
                      onDragOver={(e) => {
                        if (e.dataTransfer.types.includes('text/x-devrelay-project')) {
                          e.preventDefault();
                          setDragOverServerId(server.id);
                        }
                      }}
                      onDragLeave={() => setDragOverServerId(null)}
                      onDrop={(e) => {
                        const pid = e.dataTransfer.getData('text/x-devrelay-project');
                        if (pid) {
                          e.preventDefault();
                          onAddProjectToServer(server.id, pid);
                        }
                        setDragOverServerId(null);
                      }}
                    >
                      <button
                        onClick={() => {
                          onSelectServer(server.id);
                          if (!isExpanded) toggleServer(server.id);
                        }}
                        onDoubleClick={(e) => {
                          e.stopPropagation();
                          setEditingServerId(server.id);
                        }}
                        className={`
                          flex-1 text-left flex items-center gap-1.5 px-3 py-1.5 text-sm
                          ${isActive
                            ? 'text-[var(--text-primary)] font-semibold'
                            : 'text-[var(--text-muted)] hover:text-[var(--text-secondary)]'
                          }
                        `}
                      >
                        <svg
                          className={`w-3 h-3 transition-transform shrink-0 ${isExpanded ? 'rotate-90' : ''}`}
                          fill="none" viewBox="0 0 24 24" strokeWidth="2" stroke="currentColor"
                        >
                          <path strokeLinecap="round" strokeLinejoin="round" d="m8.25 4.5 7.5 7.5-7.5 7.5" />
                        </svg>
                        {isEditing ? (
                          <input
                            ref={editServerInputRef}
                            defaultValue={server.name}
                            className="bg-[var(--input-bg)] text-[var(--text-primary)] text-sm px-1 rounded w-full outline-none"
                            onBlur={(e) => {
                              const v = e.target.value.trim();
                              if (v && v !== server.name) onRenameServer(server.id, v);
                              setEditingServerId(null);
                            }}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
                              if (e.key === 'Escape') setEditingServerId(null);
                            }}
                            onClick={(e) => e.stopPropagation()}
                          />
                        ) : (
                          <span className="truncate">{server.name}</span>
                        )}
                      </button>
                      {/* 削除ボタン */}
                      <button
                        onClick={(e) => { e.stopPropagation(); onDeleteServer(server.id); }}
                        className="opacity-0 group-hover:opacity-100 text-[var(--text-faint)] hover:text-red-400 px-1 mr-1 text-xs"
                        title="サーバーを削除"
                      >
                        <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" strokeWidth="1.5" stroke="currentColor">
                          <path strokeLinecap="round" strokeLinejoin="round" d="M6 18 18 6M6 6l12 12" />
                        </svg>
                      </button>
                    </div>

                    {/* サーバー内プロジェクト一覧 */}
                    {isExpanded && (
                      <div className="ml-2">
                        {server.projectIds.length === 0 ? (
                          <div className="px-3 py-1 text-xs text-[var(--text-faint)] italic">
                            このサーバーを選択した状態で Agents タブのプロジェクトをクリック、
                            またはタブバーからここへドラッグして追加
                          </div>
                        ) : (
                          server.projectIds.map((pid, pidIdx) => {
                            const name = tabCustomNames[pid] || projectNameMap.get(pid) || pid;
                            const isTabActive = pid === activeTabId;
                            const hasTab = openTabIds.has(pid);
                            return (
                              <div
                                key={pid}
                                className="group/proj flex items-center"
                                draggable
                                onDragStart={(e) => {
                                  projDragIdxRef.current = { serverId: server.id, index: pidIdx };
                                  e.dataTransfer.setData('text/x-devrelay-project', pid);
                                }}
                                onDragOver={(e) => {
                                  e.preventDefault();
                                  projDragOverIdxRef.current = pidIdx;
                                }}
                                onDrop={() => {
                                  if (projDragIdxRef.current && projDragIdxRef.current.serverId === server.id && projDragOverIdxRef.current !== null && projDragIdxRef.current.index !== projDragOverIdxRef.current) {
                                    onReorderServerProjects(server.id, projDragIdxRef.current.index, projDragOverIdxRef.current);
                                  }
                                  projDragIdxRef.current = null;
                                  projDragOverIdxRef.current = null;
                                }}
                                onDragEnd={() => { projDragIdxRef.current = null; projDragOverIdxRef.current = null; }}
                              >
                                <button
                                  onClick={() => {
                                    onSelectProject(pid);
                                    if (variant === 'drawer' && isMobileWidth(window.innerWidth)) onToggle();
                                  }}
                                  className={`
                                    flex-1 text-left flex items-center gap-1.5 px-3 py-1 rounded-md mx-1 text-sm
                                    ${isTabActive
                                      ? 'bg-[var(--bg-selected)] text-[var(--text-primary)] font-semibold'
                                      : hasTab
                                        ? 'text-[var(--text-primary)] font-semibold hover:bg-[var(--bg-hover)]'
                                        : 'text-[var(--text-muted)] hover:text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]'
                                    }
                                  `}
                                >
                                  <span className={hasTab ? 'text-yellow-400' : 'text-[var(--text-faint)]'}>
                                    {hasTab ? '★' : '#'}
                                  </span>
                                  <span className="truncate">{name}</span>
                                </button>
                                {/* サーバーからプロジェクトを除去 */}
                                <button
                                  onClick={(e) => { e.stopPropagation(); onRemoveProject(server.id, pid); }}
                                  className="opacity-0 group-hover/proj:opacity-100 text-[var(--text-faint)] hover:text-red-400 px-1 mr-1 text-xs"
                                  title="サーバーから除去"
                                >
                                  <svg className="w-3 h-3" fill="none" viewBox="0 0 24 24" strokeWidth="1.5" stroke="currentColor">
                                    <path strokeLinecap="round" strokeLinejoin="round" d="M6 18 18 6M6 6l12 12" />
                                  </svg>
                                </button>
                              </div>
                            );
                          })
                        )}
                      </div>
                    )}
                  </div>
                );
              })}

              {/* + サーバー追加ボタン */}
              {creatingServer ? (
                <div className="px-3 py-1.5">
                  <input
                    ref={newServerInputRef}
                    placeholder="サーバー名..."
                    className="w-full bg-[var(--input-bg)] text-[var(--text-primary)] text-sm px-2 py-1 rounded outline-none focus:ring-1 focus:ring-blue-500"
                    onBlur={(e) => {
                      const v = e.target.value.trim();
                      if (v) onCreateServer(v);
                      setCreatingServer(false);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
                      if (e.key === 'Escape') setCreatingServer(false);
                    }}
                  />
                </div>
              ) : (
                <button
                  onClick={() => setCreatingServer(true)}
                  className="w-full text-left flex items-center gap-1.5 px-3 py-1.5 text-sm text-[var(--text-faint)] hover:text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                >
                  <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" strokeWidth="1.5" stroke="currentColor">
                    <path strokeLinecap="round" strokeLinejoin="round" d="M12 4.5v15m7.5-7.5h-15" />
                  </svg>
                  <span>サーバー追加</span>
                </button>
              )}
            </>
          )}
        </div>
      </aside>
    </>
  );
}

// ---------------------------------------------------------------------------
// ドキュメントパネル（右サイド）
// ---------------------------------------------------------------------------

/** ファイルサイズをフォーマット（1024B → 1.0KB） */
function formatDocSize(bytes: number): string {
  if (bytes < 1024) return `${bytes}B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)}KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)}MB`;
}

/** マークダウン簡易レンダリング（Issues 表示用） */
function renderMarkdown(content: string) {
  const lines = content.split('\n');
  const elements: React.ReactNode[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    // コードブロック
    if (line.startsWith('```')) {
      const codeLines: string[] = [];
      i++;
      while (i < lines.length && !lines[i].startsWith('```')) {
        codeLines.push(lines[i]);
        i++;
      }
      i++; // skip closing ```
      elements.push(
        <pre key={elements.length} className="bg-[var(--bg-base)] rounded p-2 my-1 overflow-x-auto text-xs">
          <code>{codeLines.join('\n')}</code>
        </pre>
      );
      continue;
    }

    // 見出し
    const headingMatch = line.match(/^(#{1,3})\s+(.+)/);
    if (headingMatch) {
      const level = headingMatch[1].length;
      const text = headingMatch[2];
      const cls = level === 1 ? 'text-sm font-bold mt-3 mb-1' : level === 2 ? 'text-xs font-bold mt-2 mb-1' : 'text-xs font-semibold mt-1.5 mb-0.5';
      elements.push(<div key={elements.length} className={`${cls} text-[var(--text-primary)]`}>{renderInline(text)}</div>);
      i++;
      continue;
    }

    // チェックボックス行
    const checkMatch = line.match(/^[-*]\s+\[([ x~])\]\s*(.*)/);
    if (checkMatch) {
      const status = checkMatch[1];
      const text = checkMatch[2];
      const icon = status === 'x' ? '✅' : status === '~' ? '🔄' : '⬜';
      const textCls = status === 'x' ? 'line-through text-[var(--text-muted)]' : 'text-[var(--text-secondary)]';
      elements.push(
        <div key={elements.length} className="flex gap-1 py-0.5 text-xs">
          <span className="shrink-0">{icon}</span>
          <span className={textCls}>{renderInline(text)}</span>
        </div>
      );
      i++;
      continue;
    }

    // 通常のリスト項目
    const listMatch = line.match(/^[-*]\s+(.*)/);
    if (listMatch) {
      elements.push(
        <div key={elements.length} className="flex gap-1 py-0.5 text-xs text-[var(--text-secondary)]">
          <span className="shrink-0">•</span>
          <span>{renderInline(listMatch[1])}</span>
        </div>
      );
      i++;
      continue;
    }

    // 区切り線
    if (/^---+$/.test(line.trim())) {
      elements.push(<hr key={elements.length} className="border-[var(--border-color)] my-2" />);
      i++;
      continue;
    }

    // 空行
    if (line.trim() === '') {
      elements.push(<div key={elements.length} className="h-1" />);
      i++;
      continue;
    }

    // 通常テキスト
    elements.push(<div key={elements.length} className="text-xs text-[var(--text-secondary)] py-0.5">{renderInline(line)}</div>);
    i++;
  }

  return elements;
}

/** インラインマークダウン（太字、インラインコード、リンク） */
function renderInline(text: string): React.ReactNode {
  const parts = text.split(/(`[^`]+`|\*\*[^*]+\*\*|\[[^\]]+\]\([^)]+\))/g);
  return parts.map((part, i) => {
    if (part.startsWith('`') && part.endsWith('`')) {
      return <code key={i} className="bg-[var(--bg-tertiary)] px-1 rounded text-xs">{part.slice(1, -1)}</code>;
    }
    if (part.startsWith('**') && part.endsWith('**')) {
      return <strong key={i}>{part.slice(2, -2)}</strong>;
    }
    const linkMatch = part.match(/^\[([^\]]+)\]\(([^)]+)\)$/);
    if (linkMatch) {
      return <a key={i} href={linkMatch[2]} target="_blank" rel="noopener noreferrer" className="text-[var(--accent-blue)] hover:underline">{linkMatch[1]}</a>;
    }
    return part;
  });
}

type DocPanelTab = 'approvals' | 'docs' | 'issues' | 'plan';

/** ツール承認履歴の1エントリ */
interface ApprovalHistoryEntry {
  requestId: string;
  toolName: string;
  toolInput: Record<string, unknown>;
  status: 'pending' | 'allow' | 'deny' | 'auto';
  timestamp: Date;
}

/** エージェントドキュメントパネル（右サイドバー） */
function DocPanel({ machineId, projectId, approvalHistory, tabSettings }: { machineId: string | null; machineDisplayName: string; projectId: string | null; approvalHistory: ApprovalHistoryEntry[]; tabSettings: DocPanelSettings }) {
  // 有効なタブのみを表示順で列挙する
  const enabledTabs = (['approvals', 'docs', 'issues', 'plan'] as DocPanelTab[]).filter((t) => tabSettings[t]);
  const [documents, setDocuments] = useState<AgentDocMeta[]>([]);
  const [loading, setLoading] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const dragCounterRef = useRef(0);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // タブ状態（初期値は最初の有効タブ）
  const [activePanel, setActivePanel] = useState<DocPanelTab>(enabledTabs[0] ?? 'approvals');
  // 現在のタブが無効化されたら最初の有効タブへフォールバック
  useEffect(() => {
    if (enabledTabs.length > 0 && !enabledTabs.includes(activePanel)) {
      setActivePanel(enabledTabs[0]);
    }
  }, [enabledTabs, activePanel]);
  /** 承認履歴の展開中エントリ ID（クリックで全文表示） */
  const [expandedApprovalId, setExpandedApprovalId] = useState<string | null>(null);

  // Issues 状態
  const [issuesContent, setIssuesContent] = useState<string | null>(null);
  const [issuesLoading, setIssuesLoading] = useState(false);
  const [issuesError, setIssuesError] = useState<string | null>(null);

  // Plan 状態
  const [planContent, setPlanContent] = useState<string | null>(null);
  const [planFilename, setPlanFilename] = useState<string | null>(null);
  const [planLoading, setPlanLoading] = useState(false);
  const [planError, setPlanError] = useState<string | null>(null);

  /** ドキュメント一覧を取得 */
  const fetchDocuments = useCallback(async () => {
    if (!machineId) { setDocuments([]); return; }
    setLoading(true);
    try {
      const res = await agentDocuments.list(machineId);
      setDocuments(res.documents);
    } catch (err) {
      console.error('Failed to fetch documents:', err);
    } finally {
      setLoading(false);
    }
  }, [machineId]);

  useEffect(() => { fetchDocuments(); }, [fetchDocuments]);

  /** Issues を Agent 経由で取得 */
  const fetchIssues = useCallback(async () => {
    if (!projectId) { setIssuesContent(null); return; }
    setIssuesLoading(true);
    setIssuesError(null);
    try {
      const res = await projectsApi.readFile(projectId, 'doc/issues.md');
      setIssuesContent(res.content);
    } catch (err: any) {
      // 503 = Agent offline, それ以外はエラー表示
      setIssuesError(err.message || 'Failed to load issues');
      setIssuesContent(null);
    } finally {
      setIssuesLoading(false);
    }
  }, [projectId]);

  // Issues タブ選択時または projectId 変更時に取得
  useEffect(() => {
    if (activePanel === 'issues') {
      fetchIssues();
    }
  }, [activePanel, fetchIssues]);

  /** 最新プランファイルを取得 */
  const fetchPlan = useCallback(async () => {
    if (!projectId) { setPlanContent(null); setPlanFilename(null); return; }
    setPlanLoading(true);
    setPlanError(null);
    try {
      const res = await projectsApi.getLatestPlan(projectId);
      setPlanFilename(res.filename);
      setPlanContent(res.content);
    } catch (err: any) {
      setPlanError(err.message || 'Failed to load plan');
      setPlanContent(null);
      setPlanFilename(null);
    } finally {
      setPlanLoading(false);
    }
  }, [projectId]);

  // Plan タブ選択時または projectId 変更時に取得
  useEffect(() => {
    if (activePanel === 'plan') {
      fetchPlan();
    }
  }, [activePanel, fetchPlan]);

  /** ファイルをアップロード */
  const handleUpload = useCallback(async (files: FileList | File[]) => {
    if (!machineId || files.length === 0) return;
    setUploading(true);
    try {
      const filePayloads = await Promise.all(
        Array.from(files).map(async (file) => {
          const buffer = await file.arrayBuffer();
          const bytes = new Uint8Array(buffer);
          let binary = '';
          for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
          return {
            filename: file.name,
            content: btoa(binary),
            mimeType: file.type || 'application/octet-stream',
            size: file.size,
          };
        })
      );
      await agentDocuments.upload(machineId, filePayloads);
      await fetchDocuments();
    } catch (err) {
      console.error('Failed to upload documents:', err);
    } finally {
      setUploading(false);
    }
  }, [machineId, fetchDocuments]);

  /** ドキュメントを削除 */
  const handleDelete = useCallback(async (docId: string) => {
    if (!machineId) return;
    try {
      await agentDocuments.remove(machineId, docId);
      setDocuments(prev => prev.filter(d => d.id !== docId));
    } catch (err) {
      console.error('Failed to delete document:', err);
    }
  }, [machineId]);

  // ドラッグ&ドロップハンドラ
  const handleDragEnter = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    dragCounterRef.current++;
    if (dragCounterRef.current === 1) setDragOver(true);
  }, []);

  const handleDragLeave = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    dragCounterRef.current--;
    if (dragCounterRef.current === 0) setDragOver(false);
  }, []);

  const handleDragOver = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
  }, []);

  const handleDrop = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    dragCounterRef.current = 0;
    setDragOver(false);
    if (e.dataTransfer.files.length > 0) {
      handleUpload(e.dataTransfer.files);
    }
  }, [handleUpload]);

  return (
      <div
        className="flex-1 min-h-0 flex flex-col"
        onDragEnter={activePanel === 'docs' ? handleDragEnter : undefined}
        onDragLeave={activePanel === 'docs' ? handleDragLeave : undefined}
        onDragOver={activePanel === 'docs' ? handleDragOver : undefined}
        onDrop={activePanel === 'docs' ? handleDrop : undefined}
      >
        {/* タブヘッダー（有効なタブのみ表示） */}
        <div className="flex items-center border-b border-[var(--border-color)]">
          {tabSettings.approvals && (
            <button
              onClick={() => setActivePanel('approvals')}
              className={`flex-1 text-xs py-2 text-center transition-colors ${
                activePanel === 'approvals'
                  ? 'text-[var(--text-primary)] border-b-2 border-[var(--accent-blue)]'
                  : 'text-[var(--text-muted)] hover:text-[var(--text-secondary)]'
              }`}
            >
              Approvals
            </button>
          )}
          {tabSettings.docs && (
            <button
              onClick={() => setActivePanel('docs')}
              className={`flex-1 text-xs py-2 text-center transition-colors ${
                activePanel === 'docs'
                  ? 'text-[var(--text-primary)] border-b-2 border-[var(--accent-blue)]'
                  : 'text-[var(--text-muted)] hover:text-[var(--text-secondary)]'
              }`}
            >
              Docs
            </button>
          )}
          {tabSettings.issues && (
            <button
              onClick={() => setActivePanel('issues')}
              className={`flex-1 text-xs py-2 text-center transition-colors ${
                activePanel === 'issues'
                  ? 'text-[var(--text-primary)] border-b-2 border-[var(--accent-blue)]'
                  : 'text-[var(--text-muted)] hover:text-[var(--text-secondary)]'
              }`}
            >
              Issues
            </button>
          )}
          {tabSettings.plan && (
            <button
              onClick={() => setActivePanel('plan')}
              className={`flex-1 text-xs py-2 text-center transition-colors ${
                activePanel === 'plan'
                  ? 'text-[var(--text-primary)] border-b-2 border-[var(--accent-blue)]'
                  : 'text-[var(--text-muted)] hover:text-[var(--text-secondary)]'
              }`}
            >
              Plan
            </button>
          )}
          {activePanel === 'docs' && (
            <button
              onClick={() => fileInputRef.current?.click()}
              disabled={!machineId || uploading}
              className="text-xs px-1.5 py-0.5 mr-1 rounded bg-[var(--bg-tertiary)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--border-color)] disabled:opacity-50 transition-colors"
              title="ファイルを追加"
            >
              +
            </button>
          )}
          {activePanel === 'issues' && (
            <button
              onClick={fetchIssues}
              disabled={!projectId || issuesLoading}
              className="text-xs px-1.5 py-0.5 mr-1 rounded bg-[var(--bg-tertiary)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--border-color)] disabled:opacity-50 transition-colors"
              title="更新"
            >
              ↻
            </button>
          )}
          {activePanel === 'plan' && (
            <button
              onClick={fetchPlan}
              disabled={!projectId || planLoading}
              className="text-xs px-1.5 py-0.5 mr-1 rounded bg-[var(--bg-tertiary)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--border-color)] disabled:opacity-50 transition-colors"
              title="更新"
            >
              ↻
            </button>
          )}
          <input
            ref={fileInputRef}
            type="file"
            multiple
            className="hidden"
            onChange={(e) => { if (e.target.files) { handleUpload(e.target.files); e.target.value = ''; } }}
          />
        </div>

        {/* Approvals タブ */}
        {activePanel === 'approvals' ? (
          <div className="flex-1 overflow-y-auto p-2">
            {approvalHistory.length === 0 ? (
              <p className="text-xs text-[var(--text-muted)] text-center mt-4">No approval history yet</p>
            ) : (
              <div className="space-y-1">
                {[...approvalHistory].reverse().map(entry => {
                  const statusIcon = entry.status === 'auto' ? '🔓' : entry.status === 'allow' ? '✅' : entry.status === 'deny' ? '❌' : '⏳';
                  const statusColor = entry.status === 'auto' ? 'text-purple-500' : entry.status === 'allow' ? 'text-green-500' : entry.status === 'deny' ? 'text-red-500' : 'text-yellow-500';
                  const timeStr = entry.timestamp.toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
                  const isExpanded = expandedApprovalId === entry.requestId;
                  // ツール入力の詳細テキスト（全文保持）
                  let detail = '';
                  if (entry.toolName === 'Bash' && entry.toolInput.command) {
                    detail = String(entry.toolInput.command);
                  } else if (entry.toolInput.file_path) {
                    detail = String(entry.toolInput.file_path);
                  } else if (entry.toolInput.pattern) {
                    detail = String(entry.toolInput.pattern);
                  }
                  return (
                    <div
                      key={entry.requestId}
                      className="flex items-start gap-1.5 px-1 py-0.5 rounded hover:bg-[var(--bg-tertiary)] transition-colors cursor-pointer"
                      onClick={() => setExpandedApprovalId(isExpanded ? null : entry.requestId)}
                    >
                      <span className={`text-xs ${statusColor} flex-shrink-0 mt-0.5`}>{statusIcon}</span>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1">
                          <span className="text-xs font-medium text-[var(--text-primary)]">{entry.toolName}</span>
                          <span className="text-[10px] text-[var(--text-muted)]">{timeStr}</span>
                        </div>
                        {detail && (
                          <p className={`text-[10px] text-[var(--text-muted)] font-mono ${isExpanded ? 'whitespace-pre-wrap break-all' : 'truncate'}`}>{detail}</p>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        ) : activePanel === 'issues' ? (
          <div className="flex-1 overflow-y-auto p-2">
            {!projectId ? (
              <p className="text-xs text-[var(--text-muted)] text-center mt-4">タブを選択してください</p>
            ) : issuesLoading ? (
              <p className="text-xs text-[var(--text-muted)] text-center mt-4">読み込み中...</p>
            ) : issuesError ? (
              <p className="text-xs text-red-400 text-center mt-4">{issuesError}</p>
            ) : issuesContent === null ? (
              <p className="text-xs text-[var(--text-muted)] text-center mt-4">doc/issues.md が見つかりません</p>
            ) : (
              <div className="leading-relaxed">{renderMarkdown(issuesContent)}</div>
            )}
          </div>
        ) : activePanel === 'plan' ? (
          <div className="flex-1 overflow-y-auto p-2">
            {!projectId ? (
              <p className="text-xs text-[var(--text-muted)] text-center mt-4">タブを選択してください</p>
            ) : planLoading ? (
              <p className="text-xs text-[var(--text-muted)] text-center mt-4">読み込み中...</p>
            ) : planError ? (
              <p className="text-xs text-red-400 text-center mt-4">{planError}</p>
            ) : planContent === null ? (
              <p className="text-xs text-[var(--text-muted)] text-center mt-4">プランファイルがありません</p>
            ) : (
              <>
                {planFilename && (
                  <p className="text-[10px] text-[var(--text-muted)] mb-2 font-mono truncate" title={planFilename}>📋 {planFilename}</p>
                )}
                <div className="leading-relaxed">{renderMarkdown(planContent)}</div>
              </>
            )}
          </div>
        ) : (
          /* Docs タブ */
          <div className="flex-1 overflow-y-auto p-2">
            {!machineId ? (
              <p className="text-xs text-[var(--text-muted)] text-center mt-4">タブを選択してください</p>
            ) : loading ? (
              <p className="text-xs text-[var(--text-muted)] text-center mt-4">読み込み中...</p>
            ) : documents.length === 0 ? (
              <div className={`flex items-center justify-center h-full text-xs text-center transition-colors rounded ${
                dragOver ? 'text-[var(--text-primary)] bg-[var(--accent-blue)] bg-opacity-10 border border-dashed border-[var(--accent-blue)]' : 'text-[var(--text-muted)]'
              }`}>
                {uploading ? 'アップロード中...' : 'ドロップで\nファイル追加'}
              </div>
            ) : (
              <>
                {dragOver && (
                  <div className="text-xs text-center py-2 mb-2 rounded bg-[var(--accent-blue)] bg-opacity-10 border border-dashed border-[var(--accent-blue)] text-[var(--text-primary)]">
                    ドロップでアップロード
                  </div>
                )}
                {uploading && (
                  <div className="text-xs text-center py-1 mb-2 text-[var(--text-muted)]">アップロード中...</div>
                )}
                {documents.map(doc => (
                  <div
                    key={doc.id}
                    className="group flex items-center gap-1 px-1.5 py-1 rounded hover:bg-[var(--bg-tertiary)] transition-colors"
                  >
                    <a
                      href={agentDocuments.getDownloadUrl(machineId, doc.id)}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="flex-1 min-w-0 text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)] truncate"
                      title={`${doc.filename} (${formatDocSize(doc.size)})`}
                    >
                      {doc.filename}
                    </a>
                    <button
                      onClick={() => handleDelete(doc.id)}
                      className="opacity-0 group-hover:opacity-100 text-[var(--text-muted)] hover:text-red-400 text-xs transition-opacity shrink-0"
                      title="削除"
                    >
                      ×
                    </button>
                  </div>
                ))}
              </>
            )}
          </div>
        )}
      </div>
  );
}

// ---------------------------------------------------------------------------
// メインコンポーネント
// ---------------------------------------------------------------------------

export function ChatPage() {
  const { t } = useLanguage();
  const { user } = useAuth();
  const navigate = useNavigate();
  const [tabs, setTabs] = useState<Tab[]>([]);
  const [activeTabId, setActiveTabId] = useState<string | null>(null);
  const [machineList, setMachineList] = useState<Machine[]>([]);
  /** クロスユーザー Team Phase C: 購読・借用プロジェクト一覧（Agents ツリー末尾用）。
   *  machineList とは独立した state・independent try/catch で持つ（Phase B の教訓:
   *  同じ Promise.all/try に混ぜると片方のキルスイッチ OFF で両方消える）。404 は
   *  「機能 OFF」として空配列に握り潰す。 */
  const [crossAskGroups, setCrossAskGroups] = useState<CrossAskOwnerGroup[]>([]);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(true);
  /** サーバー（タブグループ）定義 */
  const [servers, setServers] = useState<ChatServer[]>([]);
  /** アクティブサーバー ID（null = 「すべて」表示） */
  const [activeServerId, setActiveServerId] = useState<string | null>(null);
  /** サイドバーモード切り替え。Pulse を含めて端末内に保持する。 */
  const [sidebarMode, setSidebarModeRaw] = useState<SidebarMode>(() => {
    try {
      return readSidebarMode(localStorage.getItem(SIDEBAR_MODE_STORAGE_KEY));
    } catch {
      return 'servers';
    }
  });
  const setSidebarMode = useCallback((mode: SidebarMode) => {
    setSidebarModeRaw(mode);
    try {
      localStorage.setItem(SIDEBAR_MODE_STORAGE_KEY, mode);
    } catch {
      // localStorage 不可でも画面内の切り替えは継続する
    }
  }, []);
  /** ライトボックス表示用の画像 URL */
  const [lightboxImage, setLightboxImage] = useState<string | null>(null);
  /** 添付の上限超過を案内する1行（`appendDraftFiles` が rejected を返したときだけ出す。無音の破棄はしない） */
  const [attachNotice, setAttachNotice] = useState<string | null>(null);
  /** Machine ごとの skipPermissions キャッシュ（machineId → boolean） */
  const [skipPermissionsMap, setSkipPermissionsMap] = useState<Record<string, boolean>>({});
  /** Machine ごとの disableAsk キャッシュ（machineId → boolean） */
  const [disableAskMap, setDisableAskMap] = useState<Record<string, boolean>>({});
  /** セッション情報パネル再取得トリガー（将来の拡張用） */
  const [, setSessionRefreshCount] = useState(0);
  /** スレッド管理 サイクル3: ThreadList 再取得トリガー（session_info 受信時等にインクリメント） */
  const [threadRefreshToken, setThreadRefreshToken] = useState(0);
  /** スレッド管理 サイクル3: スレッド一覧パネルの折りたたみ状態（localStorage 永続化） */
  const [threadPanelCollapsed, setThreadPanelCollapsed] = useState<boolean>(() => {
    try {
      return localStorage.getItem('devrelay-thread-panel-collapsed') === '1';
    } catch {
      return false;
    }
  });
  const toggleThreadPanelCollapsed = useCallback(() => {
    setThreadPanelCollapsed(prev => {
      const next = !prev;
      try {
        localStorage.setItem('devrelay-thread-panel-collapsed', next ? '1' : '0');
      } catch {
        // localStorage 不可（プライベートモード等）でも動作を継続
      }
      return next;
    });
  }, []);
  /** スマホ対応（2026-11-22）: 768px 未満か。スレッド一覧をドロワーにする・メニューを出す等の分岐に使う */
  const isMobile = useIsMobile();
  /** スマホ: スレッド一覧ドロワーの開閉（PC の折りたたみ状態 threadPanelCollapsed とは別。保存しない） */
  const [mobileThreadOpen, setMobileThreadOpen] = useState(false);
  /** スマホ: ヘッダー「⋯」メニュー（自動承認等のトグル・承認/Docs 表示）の開閉 */
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  /** スマホ: 承認・Docs・Plan（DocPanel）を全画面シートで表示中か */
  const [mobileDocOpen, setMobileDocOpen] = useState(false);
  useEffect(() => {
    // PC 幅に戻ったらスマホ専用の開閉状態は畳む（回転・ウィンドウ幅変更時に残らないように）
    if (!isMobile) {
      setMobileThreadOpen(false);
      setMobileMenuOpen(false);
      setMobileDocOpen(false);
    }
  }, [isMobile]);
  /** 右レール（Servers/Agents + DocPanel）の折りたたみ状態。既定は展開（false） */
  const [railCollapsed, setRailCollapsed] = useState<boolean>(() => {
    try {
      return readRailCollapsed(localStorage.getItem(RAIL_COLLAPSED_STORAGE_KEY));
    } catch {
      return false;
    }
  });
  const toggleRailCollapsed = useCallback(() => {
    setRailCollapsed(prev => {
      const next = !prev;
      try {
        localStorage.setItem(RAIL_COLLAPSED_STORAGE_KEY, serializeRailCollapsed(next));
      } catch {
        // localStorage 不可（プライベートモード等）でも動作を継続
      }
      return next;
    });
  }, []);
  /** チャットエリア最大化（サイドバー・右パネル・ナビバー非表示） */
  const [maximized, setMaximized] = useState(false);
  /** 右パネル（DocPanel）のタブ表示設定。Settings から変更されたらイベントで即時反映 */
  const [docPanelSettings, setDocPanelSettings] = useState<DocPanelSettings>(getDocPanelSettings);
  useEffect(() => {
    const handler = () => setDocPanelSettings(getDocPanelSettings());
    window.addEventListener(DOC_PANEL_SETTINGS_EVENT, handler);
    return () => window.removeEventListener(DOC_PANEL_SETTINGS_EVENT, handler);
  }, []);
  /** ツール承認リクエスト: requestId → 承認情報 */
  const [toolApprovals, setToolApprovals] = useState<Map<string, {
    requestId: string;
    toolName: string;
    toolInput: Record<string, unknown>;
    title?: string;
    description?: string;
    projectId?: string;
    status: 'pending' | 'allow' | 'deny';
    isQuestion?: boolean;
    originProjectId?: string;
  }>>(new Map());
  /** ツール承認履歴（右パネルの Approvals タブに表示） */
  const [approvalHistory, setApprovalHistory] = useState<ApprovalHistoryEntry[]>([]);
  /** 承認履歴の DB ロード済みフラグ（二重ロード防止） */
  const approvalHistoryLoadedRef = useRef<Set<string>>(new Set());

  // 最大化時に body にクラスを付与してナビバーを CSS で隠す
  useEffect(() => {
    if (maximized) {
      document.body.classList.add('chat-maximized');
    } else {
      document.body.classList.remove('chat-maximized');
    }
    return () => document.body.classList.remove('chat-maximized');
  }, [maximized]);

  /** チャット表示設定（localStorage 管理、storage イベントで他タブと同期） */
  const fallbackName = user?.name || user?.email || 'User';
  const [chatDisplay, setChatDisplay] = useState<ChatDisplaySettings>(() => getChatDisplaySettings(fallbackName));

  useEffect(() => {
    setChatDisplay(getChatDisplaySettings(fallbackName));
    // サーバーからチャット表示設定を取得して localStorage を更新
    settingsApi.getChatDisplay().then(json => {
      if (json) {
        try {
          const server = JSON.parse(json);
          const merged: ChatDisplaySettings = {
            userName: server.userName || fallbackName,
            userColor: server.userColor || DEFAULT_USER_COLOR,
            userAvatar: server.userAvatar || undefined,
            aiName: server.aiName || 'DevRelay',
            aiColor: server.aiColor || DEFAULT_AI_COLOR,
            aiAvatar: server.aiAvatar || undefined,
          };
          setChatDisplay(merged);
          localStorage.setItem(CHAT_DISPLAY_KEY, JSON.stringify(merged));
        } catch { /* ignore */ }
      }
    }).catch(() => { /* ignore */ });
    const handleStorage = (e: StorageEvent) => {
      if (e.key === CHAT_DISPLAY_KEY) setChatDisplay(getChatDisplaySettings(fallbackName));
    };
    window.addEventListener('storage', handleStorage);
    return () => window.removeEventListener('storage', handleStorage);
  }, [fallbackName]);
  /** タブ切り替え由来の //connect レスポンスを抑制するフラグ */
  const suppressConnectRef = useRef(false);
  /** スレッド宛先バグ根治サイクル（2026-11-30）: ユーザー起点のスレッド切替（ThreadList 行クリック・
   *  Pulse 選択）が REST 応答待ちの間、対象 sessionId を保持する。`handleSessionInfo` が
   *  サーバー主導の「不意の変更」と区別するために参照する（session-info-rules.ts 参照）。
   *  `switchTabToThread` 到達時にクリアする（その切替が完了した時点で役目を終えるため）。 */
  const pendingSwitchSessionIdRef = useRef<string | null>(null);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const messagesContainerRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  /** Enter 送信ロック（2026-11-21、localStorage 永続化） */
  const [enterLocked, toggleEnterLock] = useEnterSendLock();
  /** tabs/activeTabId の最新値を参照する ref */
  const tabsRef = useRef(tabs);
  tabsRef.current = tabs;
  const activeTabIdRef = useRef(activeTabId);
  activeTabIdRef.current = activeTabId;
  /** servers/activeServerId の最新値を参照する ref（handleSelectProject の stale closure 対策） */
  const serversRef = useRef(servers);
  serversRef.current = servers;

  /** tab_order をサーバーへ保存する唯一の経路（2026-11-22、Pulse タブ増殖バグの根治）。
   *  プレビュータブ（preview: true）は常に除外する（collectPersistedTabIds 参照）。
   *  旧実装は `updated.map(t => t.projectId)` を複数箇所に重複させており、新しい除外条件を
   *  1箇所書き忘れるとプレビュータブが永続化され増殖が再発する構造だった。
   *  呼び出し側は `setTabs` の外（updater の外）でこれを呼ぶこと。 */
  const persistTabOrder = useCallback((next: Tab[]) => {
    settingsApi.saveTabOrder(collectPersistedTabIds(next)).catch(() => {});
  }, []);

  /** プレビュータブを通常タブへ昇格させる（ユーザーが「このタブを使う」と意思表示した瞬間に呼ぶ）。
   *  対象がプレビューでなければ完全な no-op（setState も保存も発生しない）。
   *  `setTabs` は関数更新（`prev => ...`）で行うため、同じハンドラ内で先に発行した
   *  別の `setTabs` 呼び出し（例: handleSend のメッセージ追加）を上書きしない。 */
  const promoteTab = useCallback((projectId: string | null) => {
    if (!projectId) return;
    if (!tabsRef.current.some(t => t.projectId === projectId && t.preview)) return;
    setTabs(prev => promoteTabById(prev, projectId));
    persistTabOrder(promoteTabById(tabsRef.current, projectId));
    // 2026-12-02: プレビュータブが通常タブへ昇格した瞬間＝「このタブを使う」と決めた瞬間に
    // 初めて、アクティブサーバー（絞り込み）への追従を行う（followActiveServerForProject は
    // このファイル後方で定義されるが、promoteTab の呼び出しは常に render 完了後のイベント
    // ハンドラ経由のため、呼び出し時点では既に初期化済み）。
    followActiveServerForProject(projectId, false, 'explicit');
  }, [persistTabOrder]);
  const activeServerIdRef = useRef(activeServerId);
  activeServerIdRef.current = activeServerId;
  /** 初回タブ復元済みフラグ */
  const restoredRef = useRef(false);

  /** アクティブタブ変更時にツール承認履歴を DB からロード */
  useEffect(() => {
    if (!activeTabId) return;
    // 既にロード済みならスキップ
    if (approvalHistoryLoadedRef.current.has(activeTabId)) return;
    approvalHistoryLoadedRef.current.add(activeTabId);

    projectsApi.getApprovals(activeTabId, { limit: 100 }).then(res => {
      if (res.approvals.length > 0) {
        const loaded: ApprovalHistoryEntry[] = res.approvals.map(a => ({
          requestId: a.requestId || `db_${a.id}`,
          toolName: a.toolName,
          toolInput: a.toolInput,
          status: a.status as ApprovalHistoryEntry['status'],
          timestamp: new Date(a.createdAt),
        }));
        setApprovalHistory(prev => {
          // DB から取得した履歴と既存のリアルタイム履歴をマージ（重複排除）
          const existingIds = new Set(prev.map(e => e.requestId));
          const newEntries = loaded.filter(e => !existingIds.has(e.requestId));
          if (newEntries.length === 0) return prev;
          // DB 履歴（古い順）を先頭に、リアルタイム履歴を後ろに
          return [...newEntries, ...prev];
        });
      }
    }).catch(err => console.error('Failed to load approval history:', err));
  }, [activeTabId]);

  /**
   * セッションIDからタブにメッセージ履歴を読み込む
   *
   * スレッド管理 サイクル3: `sessionId` が分かっていれば `resolveHistorySource()` により
   * `/api/sessions/:id/messages`（スレッド単位）を使い、無ければ従来通り
   * `/api/projects/:id/messages`（プロジェクト横断）にフォールバックする（後方互換）。
   *
   * @param mode 'initial'=スクロールバック用に既存メッセージの前に prepend（既定・従来の refresh=false と同一動作）
   *             'refresh'=最新メッセージで既存メッセージと時系列マージ（WS 再接続時用・従来の refresh=true と同一動作）
   *             'replace'=既存メッセージを丸ごと置換（スレッド切替時専用。他モードの重複排除ロジックを一切通さない）
   * @param scrollPolicy 'stick-bottom'（既定・従来の挙動）=完了後に無条件で最下部へ強制スクロール。
   *             'keep-position'=ユーザーが読んでいた位置を保持する（最下部へは飛ばさない）。
   *             alt+tab 復帰・WS 再接続時に、ユーザーが上をスクロールして読んでいる最中の
   *             位置喪失を防ぐために使う（`decideHistoryRefresh()` 参照）。
   */
  const loadHistory = useCallback(async (
    projectId: string,
    sessionId?: string | null,
    mode: 'initial' | 'refresh' | 'replace' = 'initial',
    scrollPolicy: 'stick-bottom' | 'keep-position' = 'stick-bottom',
  ) => {
    // 履歴読み込み中はスクロールを抑制
    shouldAutoScrollRef.current = false;
    // レースガード用スナップショット: リクエスト開始時点の historySessionId を保持する。
    // 応答到着時にこれが変わっていれば、フェッチ中に別の loadHistory（スレッド切替の 'replace' 等）
    // が先に完了したということなので stale response として破棄する（'replace' 自身は対象外）。
    const requestHistorySessionId = tabsRef.current.find(t => t.projectId === projectId)?.historySessionId;
    // スレッド切替時は initialLoadCompleteRef をリセットし、新スレッドで loadOlderMessages の
    // 連鎖発火ガードを再び有効化する（旧スレッドで一度 true になった後ずっと true のままだった）
    if (mode === 'replace') {
      initialLoadCompleteRef.current = false;
    }
    // 読み込み中フラグを立てる
    setTabs(prev => prev.map(t =>
      t.projectId === projectId ? { ...t, loadingHistory: true } : t
    ));

    // クロスタブ（購読/借用プロジェクトの質問専用タブ）: /api/cross-team/projects/:id/messages
    // から読む。resolveHistorySource()（自分のタブ専用）は使わない。
    const isCrossHistory = isCrossTab(tabsRef.current.find(t => t.projectId === projectId));
    const source = isCrossHistory ? resolveCrossHistorySource({ projectId }) : resolveHistorySource({ sessionId, projectId });

    try {
      const { messages, hasMore } = isCrossHistory
        ? await crossTeamChat.getMessages(projectId, { limit: 10 })
        : source.kind === 'session'
          ? await sessionsApi.getMessages(source.id, { limit: 10 })
          : source.kind === 'project'
            ? await projectsApi.getMessages(source.id, { limit: 10 })
            // 到達しないはずの分岐（isCrossHistory=false のときは起き得ない）。TS の網羅性のため。
            : await crossTeamChat.getMessages(projectId, { limit: 10 });
      const chatMessages: ChatMessage[] = messages.map(m => ({
        id: m.id,
        role: m.role === 'ai' ? 'system' as const : m.role,
        content: m.content,
        timestamp: new Date(m.createdAt),
        files: m.files && m.files.length > 0 ? m.files : undefined,
        sourceProjectName: m.sourceProjectName,
        generation: m.generation,
        shareUrl: m.shareUrl ?? undefined,
      }));
      console.log(`[loadHistory] projectId=${projectId.substring(0, 8)}, source=${source.kind}, mode=${mode}, scrollPolicy=${scrollPolicy}, msgs=${chatMessages.length}, range=${chatMessages[0]?.timestamp.toISOString() ?? 'N/A'} ~ ${chatMessages.at(-1)?.timestamp.toISOString() ?? 'N/A'}`);

      // 自動スクロールガードを setTabs より前に同期セット
      // React の DOM 更新で handleScroll が発火 → loadOlderMessages の連鎖発火を防止
      if (activeTabIdRef.current === projectId) {
        autoScrollingUntilRef.current = Date.now() + 1000;
      }

      // keep-position: DOM 更新（setTabs）前に現在のスクロール位置を記録しておく
      // （更新後に scrollHeight の変化分を差し引いて復元するため）
      let restoreScroll: { prevScrollTop: number; prevScrollHeight: number } | null = null;
      if (scrollPolicy === 'keep-position' && activeTabIdRef.current === projectId) {
        const container = messagesContainerRef.current;
        if (container) {
          restoreScroll = { prevScrollTop: container.scrollTop, prevScrollHeight: container.scrollHeight };
        }
      }

      // クロスタブは historySessionId を常に null 扱いにする（セッション概念が無いため）。
      const historySessionId = !isCrossHistory && source.kind === 'session' ? source.id : null;

      setTabs(prev => prev.map(t => {
        if (t.projectId !== projectId) return t;
        // レースガード（'replace' 以外）: フェッチ中に別の loadHistory が先に完了していたら
        // （代表例: スレッド切替の 'replace'）stale response として破棄する
        if (mode !== 'replace' && t.historySessionId !== requestHistorySessionId) {
          console.log(`[loadHistory] discarded stale response: mode=${mode}, requestHistorySessionId=${requestHistorySessionId}, current=${t.historySessionId}`);
          return { ...t, loadingHistory: false };
        }
        // 診断ログ: setTabs 時点での既存メッセージ状態（古いメッセージ混入経路の特定用）
        console.log(`[loadHistory:setTabs] tab=${t.projectId.substring(0, 8)}, existing=${t.messages.length}, historyLoaded=${t.historyLoaded}, mode=${mode}${t.messages.length > 0 ? `, oldest=${t.messages[0].content.substring(0, 40).replace(/\n/g, ' ')}` : ''}`);
        if (mode === 'replace') {
          // スレッド切替: 他モードのマージ/重複排除を一切通さず丸ごと置換（リスクB対策）
          console.log(`[loadHistory] replace: api=${chatMessages.length}`);
          return {
            ...t,
            messages: chatMessages,
            historyLoaded: true,
            hasMoreHistory: hasMore,
            loadingHistory: false,
            historySessionId,
          };
        }
        if (mode === 'refresh') {
          // リフレッシュモード: API メッセージ + API 最古以降の WS メッセージのみ保持
          // API 最古より古い stale メッセージを除外（再接続時の古いメッセージ蓄積防止）
          const apiIds = new Set(chatMessages.map(m => m.id));
          const oldestApiTime = chatMessages.length > 0 ? chatMessages[0].timestamp.getTime() : Date.now();
          const wsOnlyMsgs = t.messages.filter(m => {
            if (apiIds.has(m.id)) return false;  // ID 一致 → API にある
            if (m.timestamp.getTime() < oldestApiTime) return false;  // 古すぎる → stale
            // コンテンツ重複排除: クライアント生成 ID と DB ID が異なる場合でも、
            // 同じ role+content のメッセージが API にあればスキップ（タブ切替時の重複防止）
            const isContentDup = chatMessages.some(api =>
              api.role === m.role && api.content === m.content &&
              Math.abs(api.timestamp.getTime() - m.timestamp.getTime()) < 60000
            );
            return !isContentDup;
          });
          const merged = [...chatMessages, ...wsOnlyMsgs].sort(
            (a, b) => a.timestamp.getTime() - b.timestamp.getTime()
          );
          console.log(`[loadHistory] refresh: api=${chatMessages.length}, tab=${t.messages.length}, wsOnly=${wsOnlyMsgs.length}, merged=${merged.length}, oldest=${chatMessages[0]?.timestamp.toISOString() ?? 'N/A'}`);
          return {
            ...t,
            messages: merged,
            historyLoaded: true,
            hasMoreHistory: hasMore,
            loadingHistory: false,
            historySessionId,
          };
        }
        // 通常モード（初回・スクロールバック）: 既存メッセージの前に prepend
        if (t.messages.length > 0) {
          console.warn(`[loadHistory:prepend] tab=${t.projectId.substring(0, 8)} has ${t.messages.length} existing msgs BEFORE prepend! historyLoaded=${t.historyLoaded}`, t.messages.map(m => `${m.role}:${m.content.substring(0, 40)}`));
        }
        const existingIds = new Set(t.messages.map(m => m.id));
        const newMsgs = chatMessages.filter(m => !existingIds.has(m.id));
        return {
          ...t,
          messages: [...newMsgs, ...t.messages],
          historyLoaded: true,
          hasMoreHistory: hasMore,
          loadingHistory: false,
          historySessionId,
        };
      }));

      // 履歴読み込み完了後の処理（アクティブタブの場合のみ）
      if (activeTabIdRef.current === projectId) {
        if (scrollPolicy === 'keep-position' && restoreScroll) {
          // ユーザーが読んでいた位置を保持する（最下部へは飛ばさない）。
          // shouldAutoScrollRef/historyJustLoadedRef は変更しない
          // （既存の「下端にいるか」の状態を壊さないため）。
          const snapshot = restoreScroll;
          const restorePosition = () => {
            autoScrollingUntilRef.current = Date.now() + 500;
            const container = messagesContainerRef.current;
            if (!container) return;
            container.scrollTop = resolveRestoredScrollTop({
              prevScrollTop: snapshot.prevScrollTop,
              prevScrollHeight: snapshot.prevScrollHeight,
              nextScrollHeight: container.scrollHeight,
            });
          };
          requestAnimationFrame(restorePosition);
          setTimeout(restorePosition, 100);
        } else {
          // rAF 内だと React の useEffect より後に実行されるため、同期的にセットする
          historyJustLoadedRef.current = true;
          shouldAutoScrollRef.current = true;
          // DOM 更新後に直接スクロール（複数タイミングで試行して確実にスクロール）
          const scrollToBottom = () => {
            autoScrollingUntilRef.current = Date.now() + 500;
            const container = messagesContainerRef.current;
            if (container) container.scrollTop = container.scrollHeight;
          };
          requestAnimationFrame(scrollToBottom);
          setTimeout(scrollToBottom, 100);
          setTimeout(scrollToBottom, 500);
          setTimeout(scrollToBottom, 1000);
          // auto-scroll が確実に完了してから loadOlderMessages を許可
          setTimeout(() => {
            initialLoadCompleteRef.current = true;
            console.log('[loadHistory] initialLoadComplete set to true');
          }, 2000);
        }
      }
    } catch {
      setTabs(prev => prev.map(t =>
        t.projectId === projectId ? { ...t, historyLoaded: true, loadingHistory: false } : t
      ));

      // エラー時もスクロール復元（keep-position の場合は位置を保持したいので何もしない）
      if (activeTabIdRef.current === projectId && scrollPolicy !== 'keep-position') {
        historyJustLoadedRef.current = true;
        shouldAutoScrollRef.current = true;
      }
    }
  }, []);

  /**
   * メッセージをタブに追加（projectId で対象タブを特定、省略時はアクティブタブ）
   * projectId が指定されているのに該当タブがない場合は破棄する
   * （異なるプロジェクトの出力がアクティブタブに漏れるのを防止 — #247）
   */
  const addMessageToTab = useCallback((msg: Omit<ChatMessage, 'id' | 'timestamp'> & { messageId?: string }, projectId?: string, sessionId?: string) => {
    // projectId 指定あり → 該当タブが存在する場合のみルーティング（フォールバックしない）
    // projectId 省略 → アクティブタブに追加（従来動作）
    const targetId = projectId
      ? (tabsRef.current.some(t => t.projectId === projectId) ? projectId : null)
      : activeTabIdRef.current;
    if (!targetId) {
      if (projectId) {
        console.log(`[addMessageToTab] dropped: no tab for projectId=${projectId.substring(0, 8)}, content=${msg.content.substring(0, 60).replace(/\n/g, ' ')}`);
      }
      return;
    }

    // スレッド管理 サイクル3: fail-open ゲート（既存の projectId ルーティングより後、重複排除より前）。
    // payload と tab の両方に sessionId があって不一致の場合だけ drop（背景スレッドの出力混入防止）
    {
      const tab = tabsRef.current.find(t => t.projectId === targetId);
      const decision = shouldRouteToTab({ payloadSessionId: sessionId, tabSessionId: tab?.sessionId });
      if (decision.route === 'drop') {
        console.log(`[addMessageToTab] dropped by shouldRouteToTab: reason=${decision.reason}, payloadSessionId=${sessionId?.substring(0, 8)}, tabSessionId=${tab?.sessionId?.substring(0, 8)}`);
        return;
      }
    }

    // 診断ログ: 全メッセージ追加を記録（古いメッセージ混入の原因特定用）
    console.log(`[addMessageToTab] role=${msg.role}, projectId=${projectId?.substring(0, 8) ?? 'none'}, target=${targetId.substring(0, 8)}, content=${msg.content.substring(0, 60).replace(/\n/g, ' ')}`);

    // //connect 応答を抑制（タブ切り替え由来）— 再接続メッセージも含む
    if (suppressConnectRef.current) {
      suppressConnectRef.current = false;
      if (msg.role === 'system' && isConnectAckMessage(msg.content)) {
        return;
      }
    }

    // メッセージ重複防止
    {
      const tab = tabsRef.current.find(t => t.projectId === targetId);
      if (tab && tab.messages.length > 0) {
        // ID ベース重複排除: サーバーから DB messageId が送られてきた場合、既存メッセージと完全一致チェック
        if (msg.messageId && tab.messages.some(m => m.id === msg.messageId)) {
          console.log(`[addMessageToTab] dedup: skipped by messageId (${msg.messageId.substring(0, 12)}...)`);
          return;
        }
        // フォールバック: コンテンツベース重複排除（messageId がない場合）
        const recentMsgs = tab.messages.slice(-5);
        const isDuplicate = recentMsgs.some(m =>
          m.role === msg.role && m.content === msg.content &&
          Math.abs(Date.now() - m.timestamp.getTime()) < 30000
        );
        if (isDuplicate) {
          console.log(`[addMessageToTab] dedup: skipped ${msg.role} message (${msg.content.substring(0, 40)}...)`);
          return;
        }
      }
    }

    // 新メッセージ受信時は smooth スクロールを有効に（アクティブタブの場合のみ）
    if (targetId === activeTabIdRef.current) {
      shouldAutoScrollRef.current = true;
    }
    const newMsg: ChatMessage = { ...msg, id: msg.messageId || nextMessageId(), timestamp: new Date() };
    setTabs(prev => prev.map(t => {
      if (t.projectId !== targetId) return t;
      const updated = [...t.messages, newMsg];
      // 上限を超えた古いメッセージを除去（スクロールバックで再読み込み可能）
      if (updated.length > MAX_MESSAGES) {
        return { ...t, messages: updated.slice(updated.length - MAX_MESSAGES), hasMoreHistory: true };
      }
      return { ...t, messages: updated };
    }));
  }, []);

  /**
   * 進捗を更新（projectId で対象タブを特定、省略時はアクティブタブ）
   * projectId が指定されているのに該当タブがない場合は破棄する（#247）
   */
  const updateProgressOnTab = useCallback((info: ProgressInfo, projectId?: string, sessionId?: string) => {
    const targetId = projectId
      ? (tabsRef.current.some(t => t.projectId === projectId) ? projectId : null)
      : activeTabIdRef.current;
    if (!targetId) return;

    // スレッド管理 サイクル3: fail-open ゲート（addMessageToTab と同じ判定基準）
    {
      const tab = tabsRef.current.find(t => t.projectId === targetId);
      const decision = shouldRouteToTab({ payloadSessionId: sessionId, tabSessionId: tab?.sessionId });
      if (decision.route === 'drop') return;
    }

    // ゴースト進捗ボックス根治サイクル（2026-12-03）: 進捗自身に sessionId/受信時刻を埋め込む。
    // `decideTurnEndedClear()`（`web:turn:ended` 照合）と `isProgressStale()`（自己修復ウォッチドッグ）
    // がこれを使う。
    setTabs(prev => prev.map(t =>
      t.projectId === targetId ? { ...t, progress: { ...info, sessionId: sessionId ?? null, receivedAt: Date.now() } } : t
    ));
  }, []);

  /**
   * 進捗をクリア（projectId で対象タブを特定、省略時はアクティブタブ）
   * //connect レスポンスは projectId 付きで新タブを対象にするため、旧タブの進捗に影響しない
   *
   * ゴースト進捗ボックス根治サイクル（2026-12-03）: `suppressConnectRef` が立っている間に
   * 本物の回答（`//connect` 応答ではない `web:response`）が割り込むと、従来は無条件で
   * クリアを抑止しており「回答は表示されたのに進捗ボックスだけ残る」事故の原因になっていた。
   * `decideProgressClear()` で「本文が実際に接続応答のときだけ抑止する」よう修正する。
   */
  const clearProgressOnTab = useCallback((projectId?: string, sessionId?: string, messageContent?: string) => {
    const targetId = projectId
      ? (tabsRef.current.some(t => t.projectId === projectId) ? projectId : null)
      : activeTabIdRef.current;
    if (!targetId) return;

    const tab = tabsRef.current.find(t => t.projectId === targetId);
    const routeDecision = shouldRouteToTab({ payloadSessionId: sessionId, tabSessionId: tab?.sessionId });
    const decision = decideProgressClear({
      enabled: isProgressHealFlagEnabled(),
      suppressConnect: suppressConnectRef.current,
      messageContent,
      routeDrop: routeDecision.route === 'drop',
    });
    if (!decision.clear) {
      console.log(`[clearProgressOnTab] kept: reason=${decision.reason}, payloadSessionId=${sessionId?.substring(0, 8)}, tabSessionId=${tab?.sessionId?.substring(0, 8)}`);
      return;
    }

    setTabs(prev => prev.map(t => {
      if (t.projectId !== targetId) return t;
      // progress が null でない = AI が動いていた → 通知音を再生
      if (t.progress !== null) playNotificationSound();
      return { ...t, progress: null, completed: t.progress !== null };
    }));
    // AI 応答完了 → セッション情報パネルを再取得
    setSessionRefreshCount(c => c + 1);
  }, []);

  /**
   * ゴースト進捗ボックス根治サイクル（2026-12-03）: `web:turn:ended`（`sessionParticipants`
   * 登録に依存しないターン終了シグナル）受信時のハンドラ。`shouldRouteToTab`/`suppressConnectRef`
   * を一切通さず、進捗自身が持つ sessionId（`t.progress.sessionId`）とシグナルの sessionId が
   * 一致するタブだけをクリアする。`payload.projectId` があればそのタブに絞るが、無くても
   * （WS 接続時の復元等）全タブを sessionId 照合だけで走査できる。
   */
  const handleTurnEnded = useCallback((payload: { sessionId: string; projectId?: string }) => {
    const enabled = isProgressHealFlagEnabled();
    setTabs(prev => prev.map(t => {
      if (payload.projectId && t.projectId !== payload.projectId) return t;
      if (!decideTurnEndedClear({ enabled, progressSessionId: t.progress?.sessionId, payloadSessionId: payload.sessionId })) return t;
      console.log(`[handleTurnEnded] cleared ghost progress: projectId=${t.projectId.substring(0, 8)}, sessionId=${payload.sessionId.substring(0, 8)}`);
      playNotificationSound();
      return { ...t, progress: null, completed: true, cancel: null };
    }));
  }, []);

  /**
   * セッション情報受信: sessionId/title/agentScopeId をタブに保存し、履歴未読み込みなら読み込み開始する。
   *
   * リスクC対策: 副作用（`loadHistory` 呼び出し・ThreadList 再取得トリガー）は `setTabs` の
   * updater 内では実行しない（React 19 で updater が複数回呼ばれることがあり二重ロードしうる既存バグ）。
   * `tabsRef.current` を見て判定 → `setTabs` → その後に副作用、の順で行う。
   */
  const handleSessionInfo = useCallback((projectId: string, sessionId: string, title?: string, agentScopeId?: string) => {
    const tab = tabsRef.current.find(t => t.projectId === projectId);
    if (!tab) return;

    // スレッド宛先バグ根治サイクル（2026-11-30）: 左のハイライト（tab.sessionId）と窓の中身
    // （表示中の本文）を食い違わせない。`decideSessionInfoAction()` が「サーバー主導の不意の
    // スレッド変更」を検知したときは adopt-and-replace を返し、本文を loadHistory('replace') で
    // 入れ直す（doc/devlog/2026-11-30_thread_target.md 参照）。
    // 下書き（inputText/pendingFiles/composerDrafts）は一切動かさない。sessionId はここで
    // サーバー主導に書き換わるが、それとは独立に draftSessionId は「初回の null→実値」だけ
    // 埋める（composer-draft-rules.ts 冒頭のコメント・Tab.draftSessionId の JSDoc 参照）。
    const action = decideSessionInfoAction({
      enabled: isThreadTargetFlagEnabled(),
      tabSessionId: tab.sessionId,
      incomingSessionId: sessionId,
      historyLoaded: tab.historyLoaded,
      loadingHistory: tab.loadingHistory,
      historySessionId: tab.historySessionId,
      pendingSwitchSessionId: pendingSwitchSessionIdRef.current,
    });

    // ゴースト進捗ボックス根治サイクル（2026-12-03）: sessionId が別スレッドへ切り替わるとき、
    // 今保持している進捗が「切替前の別スレッドのもの」なら一緒に捨てる。そのまま残すと、
    // 以後そのスレッド宛の `web:response` は `shouldRouteToTab` の sessionId 不一致で永久に drop され、
    // 回収する手段が無くなる（`web:turn:ended` は projectId 一致でも sessionId 不一致なら効かない）。
    const tabBefore = tabsRef.current.find(t => t.projectId === projectId);
    const progressFromOldSession = isProgressHealFlagEnabled()
      && tabBefore?.sessionId !== sessionId
      && !!tabBefore?.progress
      && tabBefore.progress.sessionId !== sessionId;

    setTabs(prev => prev.map(t =>
      t.projectId === projectId
        ? {
            ...t,
            sessionId,
            title: title ?? t.title,
            agentScopeId,
            draftSessionId: t.draftSessionId ?? sessionId,
            ...(progressFromOldSession ? { progress: null, completed: false, cancel: null } : {}),
          }
        : t
    ));

    // 副作用は setTabs の外（updater の外）で実行する
    if (action.kind === 'adopt-and-load') {
      loadHistory(projectId, sessionId);
    } else if (action.kind === 'adopt-and-replace') {
      loadHistory(projectId, sessionId, 'replace');
    }
    // スレッド一覧パネルを再取得（新規スレッド作成・切替直後の反映用）
    setThreadRefreshToken(c => c + 1);
  }, [loadHistory]);

  /**
   * スレッド管理 サイクル3: タブの current スレッドを切り替える（`ThreadList` の switch/create 成功後に呼ばれる）。
   * `loadHistory(..., 'replace')` を使うため他モードの重複排除/マージを一切通さず丸ごと置換する（リスクB対策）。
   * `suppressConnectRef` は `//connect` 経路専用のため、ここでは立てない（リスクF対策）。
   */
  const switchTabToThread = useCallback((projectId: string, sessionId: string, title: string | null) => {
    const nowMs = Date.now(); // updater の外で確定する（純粋性のため、parkAndRestoreDraft に渡す）
    // スレッド宛先バグ根治サイクル（2026-11-30）: この切替が完了した時点で pendingSwitchSessionId の
    // 役目は終わる（ここが呼ばれた sessionId についてはクリアする。一致しない場合は他の切替が
    // 進行中の可能性があるため触らない）。
    if (pendingSwitchSessionIdRef.current === sessionId) {
      pendingSwitchSessionIdRef.current = null;
    }
    setTabs(prev => prev.map(t => {
      if (t.projectId !== projectId) return t;
      // 下書きの退避・復元は draftSessionId（= いま見えている下書きの所属スレッド）を
      // キーに行う。t.sessionId ではない（handleSessionInfo がサーバー主導で先に書き換えて
      // いることがあり、t.sessionId をキーにすると退避・復元が空振りになる既存バグの再発防止）。
      const moved = parkAndRestoreDraft({
        drafts: t.composerDrafts ?? {},
        draftSessionId: t.draftSessionId,
        nextSessionId: sessionId,
        currentText: t.inputText,
        currentFiles: t.pendingFiles,
        nowMs,
      });
      return {
        ...t,
        ...buildThreadSwitchPatch(sessionId, title),
        inputText: moved.text,
        pendingFiles: moved.files,
        composerDrafts: moved.drafts,
        draftSessionId: sessionId,
      };
    }));
    loadHistory(projectId, sessionId, 'replace');
    setThreadRefreshToken(c => c + 1);
  }, [loadHistory]);

  /** ThreadList: スレッド切替成功後のハンドラ */
  const handleThreadSelect = useCallback((result: ThreadSwitchResult) => {
    switchTabToThread(result.projectId, result.sessionId, result.title);
  }, [switchTabToThread]);

  /** ThreadList: 新規スレッド作成成功後のハンドラ */
  const handleThreadCreate = useCallback((result: ThreadCreateResult) => {
    switchTabToThread(result.projectId, result.sessionId, result.title);
  }, [switchTabToThread]);

  /**
   * スレッド宛先バグ根治サイクル（2026-11-30）: `decideProjectSwitchPlan()` の結果を実行する。
   * `rest-switch`（宛先スレッドが一意に決まっている場合）は fire-and-forget の REST 呼び出し
   * （`switchTabToThread` は呼ばない＝同一スレッドの再確認に過ぎず、ローカルの tab state
   * （messages/progress 等）を不要に作り直さない）。404 のときだけ `//connect` にフォールバックする
   * （削除済みスレッドを抱えたタブが participant 未登録のまま取り残されないため）。
   * `ws-connect`/`none` はそれぞれ従来どおりの `//connect` 送信／何もしないに対応する。
   * `sendConnectFn` を引数で受け取る（`sendCommand`/`sendCommandRef.current` のどちらの
   * 呼び出し元からも使えるようにするため。クロージャで `sendCommand` を直接参照しない）。
   */
  const executeProjectSwitchPlan = useCallback((plan: ProjectSwitchPlan, sendConnectFn: (text: string) => void) => {
    if (plan.kind === 'none') return;
    if (plan.kind === 'ws-connect') {
      suppressConnectRef.current = true;
      sendConnectFn(`//connect ${plan.projectId}`);
      return;
    }
    // rest-switch
    sessionsApi.switchThread(plan.sessionId, getTabId()).catch((err) => {
      const status = typeof (err as { status?: number })?.status === 'number' ? (err as { status: number }).status : null;
      const fallback = planAfterSwitchFailure(plan, status);
      if (fallback.kind === 'ws-connect') {
        suppressConnectRef.current = true;
        sendConnectFn(`//connect ${fallback.projectId}`);
      }
      // 'none'（switch-failed）: 再試行しない。次のユーザー操作（行クリック等）に委ねる。
    });
  }, []);

  /** `decideProjectSwitchPlan` に渡す `tab` 引数を組み立てる（タブ未確定時は `projectId` のみで構築）。 */
  const buildSwitchTabLike = useCallback((projectId: string, fallbackTab?: { sessionId?: string | null; kind?: 'own' | 'cross' }) => {
    const found = tabsRef.current.find(t => t.projectId === projectId);
    if (found) return { projectId: found.projectId, sessionId: found.sessionId, kind: found.kind };
    return { projectId, sessionId: fallbackTab?.sessionId ?? null, kind: fallbackTab?.kind };
  }, []);

  /** 5 箇所の `//connect` 送出を一本化するための共通呼び出し（trigger ごとの判定は呼び出し側が指定）。 */
  const planAndExecuteProjectSwitch = useCallback((
    projectId: string,
    trigger: ProjectSwitchTrigger,
    sendConnectFn: (text: string) => void,
    fallbackTab?: { sessionId?: string | null; kind?: 'own' | 'cross' },
  ) => {
    const tab = buildSwitchTabLike(projectId, fallbackTab);
    const plan = decideProjectSwitchPlan({ enabled: isThreadTargetFlagEnabled(), tab, trigger });
    executeProjectSwitchPlan(plan, sendConnectFn);
  }, [buildSwitchTabLike, executeProjectSwitchPlan]);

  /** ツール承認リクエスト受信時のハンドラ */
  const handleToolApproval = useCallback((prompt: ToolApprovalPrompt) => {
    setToolApprovals(prev => {
      const next = new Map(prev);
      next.set(prompt.requestId, { ...prompt, status: 'pending' });
      return next;
    });
    // 承認履歴に追加（pending 状態で）
    setApprovalHistory(prev => [...prev, {
      requestId: prompt.requestId,
      toolName: prompt.toolName,
      toolInput: prompt.toolInput,
      status: 'pending',
      timestamp: new Date(),
    }]);
  }, []);

  /** ツール承認解決（自分 or 他ブラウザからの応答）受信時のハンドラ */
  /** ツール承認解決（自分 or 他ブラウザからの応答）→ 2秒後に自動非表示 */
  const handleToolApprovalResolved = useCallback((resolved: ToolApprovalResolved) => {
    setToolApprovals(prev => {
      const next = new Map(prev);
      const existing = next.get(resolved.requestId);
      if (existing) {
        next.set(resolved.requestId, { ...existing, status: resolved.behavior });
      }
      return next;
    });
    // 承認履歴のステータスを更新
    setApprovalHistory(prev => prev.map(entry =>
      entry.requestId === resolved.requestId ? { ...entry, status: resolved.behavior } : entry
    ));
    // 2秒後にカードを削除（許可済み/拒否済みの表示が邪魔にならないように）
    setTimeout(() => {
      setToolApprovals(prev => {
        const next = new Map(prev);
        next.delete(resolved.requestId);
        return next;
      });
    }, 2000);
  }, []);

  /** 自動承認通知受信時のハンドラ（approveAllMode 時、履歴にのみ追加） */
  const handleToolApprovalAuto = useCallback((info: ToolApprovalAuto) => {
    setApprovalHistory(prev => [...prev, {
      requestId: `auto_${Date.now()}_${Math.random().toString(36).substring(2, 8)}`,
      toolName: info.toolName,
      toolInput: info.toolInput,
      status: 'auto',
      timestamp: new Date(),
    }]);
  }, []);

  /** sendCommand の最新値を保持する ref（再接続ハンドラから参照するため） */
  const sendCommandRef = useRef<(text: string) => void>(() => {});

  /**
   * WS 接続状態の最新値を保持する ref（visibilitychange/再接続ハンドラから参照するため）。
   * sendCommandRef と同じ流儀＝ useCallback の依存配列に state を入れず、古いクロージャで
   * 判定しないようにする。
   */
  const connectedRef = useRef(false);

  /**
   * タブが非表示（hidden）になった時点で下端にいたかを記録する。
   * 復帰直後は環境によって DOM 計測（scrollTop/scrollHeight/clientHeight）が不安定なことがあり
   * （iOS Safari 等）、その場合の保険として使う（`decideHistoryRefresh` の `atBottom` 引数）。
   */
  const wasAtBottomOnHideRef = useRef<boolean | null>(null);

  /**
   * 現在のアクティブタブのスクロールコンテナが下端にいるかを計測する。
   * コンテナが無ければ（未マウント等）null を返す（`decideHistoryRefresh` が安全側に扱う）。
   */
  const readActiveTabAtBottom = (): boolean | null => {
    const container = messagesContainerRef.current;
    if (!container) return null;
    return isAtBottom({
      scrollTop: container.scrollTop,
      scrollHeight: container.scrollHeight,
      clientHeight: container.clientHeight,
    });
  };

  /** WS 再接続時: セッション参加者を再登録し、最新メッセージをリフレッシュ */
  const handleReconnect = useCallback(() => {
    console.log(`[handleReconnect] triggered! activeTab=${activeTabIdRef.current?.substring(0, 8) ?? 'null'}`);
    const activeId = activeTabIdRef.current;
    if (!activeId) return;

    // 最新メッセージでリフレッシュ（DB から再取得してマージ）
    const activeTab = tabsRef.current.find(t => t.projectId === activeId);

    // クロスタブは //connect を送らない（その projectId は他人のマシンのもので、
    // 自分の machine token/userId のセッション再登録という概念自体が無いため）。
    // 履歴は kind === 'cross' の分岐（loadHistory 内）が自前で再取得する
    // （`decideProjectSwitchPlan` の cross-tab ガードが同じ結論を返す）。
    // trigger:'reconnect' は participant 再登録・Agent 再確立が目的のため常に //connect を送る
    // （sessionId が既知ならサーバー側の検証に通す形で同送し、無言フォールバックを防ぐ）。
    planAndExecuteProjectSwitch(activeId, 'reconnect', (text) => sendCommandRef.current(text), { sessionId: activeTab?.sessionId, kind: activeTab?.kind });

    // WS が切れていた可能性があるため refresh は必須。ユーザーが上を読んでいた場合は
    // 最下部へは飛ばさず位置を保持する（decideHistoryRefresh の 'reconnect' 分岐）。
    const decision = decideHistoryRefresh({
      trigger: 'reconnect',
      hasActiveTab: true,
      atBottom: readActiveTabAtBottom(),
      wsConnected: connectedRef.current,
    });
    console.log(`[handleReconnect] decision=${decision.kind}${decision.kind === 'refresh' ? `/${decision.scroll}` : ''}`);
    if (decision.kind === 'refresh') {
      loadHistory(activeId, activeTab?.sessionId, 'refresh', decision.scroll);
    }
  }, [loadHistory, planAndExecuteProjectSwitch]);

  // スレッドタイトル自動命名（0033）: AI 応答の後にサーバーが裏で題名を付けるため、
  // 応答受信から少し待ってスレッド一覧を 1 回だけ取り直す（連続受信はまとめる）。
  const autoTitleRefreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {
    if (autoTitleRefreshTimerRef.current) clearTimeout(autoTitleRefreshTimerRef.current);
  }, []);
  const handleWsMessage = useCallback((msg: Omit<ChatMessage, 'id' | 'timestamp'> & { messageId?: string }, projectId?: string, sessionId?: string) => {
    addMessageToTab(msg, projectId, sessionId);
    if (msg.role === 'system') {
      if (autoTitleRefreshTimerRef.current) clearTimeout(autoTitleRefreshTimerRef.current);
      autoTitleRefreshTimerRef.current = setTimeout(() => {
        autoTitleRefreshTimerRef.current = null;
        setThreadRefreshToken(c => c + 1);
      }, 8000);
    }
  }, [addMessageToTab]);

  // 再起動耐性サイクル（2026-11-25）: サーバー再起動予告バナー表示状態。
  // 再接続（onReconnect）が成立したら消す（handleReconnect の後に自分で false にする）。
  const [serverRestarting, setServerRestarting] = useState(false);

  const { connected, sendCommand, sendToolApprovalResponse, sendCrossAsk } = useWebSocket({
    onMessage: handleWsMessage,
    onProgress: updateProgressOnTab,
    onProgressClear: clearProgressOnTab,
    onTurnEnded: handleTurnEnded,
    onSessionInfo: handleSessionInfo,
    onToolApproval: handleToolApproval,
    onToolApprovalResolved: handleToolApprovalResolved,
    onToolApprovalAuto: handleToolApprovalAuto,
    onReconnect: () => {
      setServerRestarting(false);
      handleReconnect();
    },
    onServerRestarting: () => setServerRestarting(true),
  });

  // sendCommand/connected が確定したら ref を更新（handleReconnect/visibilitychange から参照可能にする）
  sendCommandRef.current = sendCommand;
  connectedRef.current = connected;

  // ページ復帰時にメッセージ履歴をリフレッシュ（iOS Safari 等でタブがバックグラウンドから戻った際に対応）。
  //
  // 既存バグ: 以前はここで無条件に loadHistory('refresh')（最新10件のみ取得）を呼び、かつ完了後に
  // 無条件で最下部へ強制スクロールしていたため、alt+tab 等でタブを離れて戻ると、上にスクロールして
  // 読んでいた過去メッセージが画面から消え、表示が最下部へスナップしていた。
  // WS が生きている限り hidden 中の新着は WS 経由で既に state に入っているため、
  // 「visible かつ WS 生存」の場合は refresh 自体を行わない（= 再描画が起きず、スクロール位置が
  // 完全に保持される）。WS が切れていた場合のみ refresh するが、上を読んでいたなら位置を復元する
  // （`decideHistoryRefresh` 参照）。
  useEffect(() => {
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        // 離脱時点の下端判定を記録しておく（復帰直後の DOM 計測が不安定な環境の保険）
        wasAtBottomOnHideRef.current = readActiveTabAtBottom();
        return;
      }
      if (document.visibilityState !== 'visible') return;
      const activeId = activeTabIdRef.current;
      if (!activeId) return;
      const measured = readActiveTabAtBottom();
      const atBottom = measured !== null ? measured : wasAtBottomOnHideRef.current;
      const decision = decideHistoryRefresh({
        trigger: 'visible',
        hasActiveTab: true,
        atBottom,
        wsConnected: connectedRef.current,
      });
      console.log(`[visibilitychange] page visible, decision=${decision.kind}${decision.kind === 'refresh' ? `/${decision.scroll}` : ''} (atBottom=${atBottom}, wsConnected=${connectedRef.current})`);
      if (decision.kind === 'skip') return;
      const activeTab = tabsRef.current.find(t => t.projectId === activeId);
      loadHistory(activeId, activeTab?.sessionId, 'refresh', decision.scroll);
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => document.removeEventListener('visibilitychange', handleVisibilityChange);
  }, [loadHistory]);

  /**
   * ゴースト進捗ボックス根治サイクル（2026-12-03）自己修復ウォッチドッグ: `web:response` も
   * `web:turn:ended` も届かないまま一定時間（既定90秒）経過した進捗表示を失効させる、最後の安全網。
   * WS 切断中はカウントしない（`isProgressStale()` 参照。切断中もローカル経過タイマーで
   * 見せ続ける既存の設計意図を壊さないため）。`connectedRef` を使うことで依存配列を `[]` に保つ
   * （他の periodic effect と同じ流儀）。
   */
  useEffect(() => {
    if (!isProgressHealFlagEnabled()) return;
    const timer = setInterval(() => {
      const nowMs = Date.now();
      setTabs(prev => {
        let changed = false;
        const next = prev.map(t => {
          if (!t.progress) return t;
          const stale = isProgressStale({
            enabled: true,
            connected: connectedRef.current,
            lastProgressAtMs: t.progress.receivedAt ?? nowMs,
            nowMs,
            staleAfterMs: DEFAULT_PROGRESS_STALE_AFTER_MS,
          });
          if (!stale) return t;
          changed = true;
          console.log(`[progress watchdog] cleared stale progress: projectId=${t.projectId.substring(0, 8)}`);
          return { ...t, progress: null, completed: true, cancel: null };
        });
        return changed ? next : prev;
      });
    }, 5000);
    return () => clearInterval(timer);
  }, []);

  /** ユーザーがツール承認ボタンをクリックした時のハンドラ */
  const handleToolApprovalRespond = useCallback((requestId: string, behavior: 'allow' | 'deny', approveAll?: boolean, alwaysAllow?: boolean, answers?: Record<string, string>) => {
    sendToolApprovalResponse(requestId, behavior, approveAll, alwaysAllow, answers);
    // 即座にローカルの状態を更新（Server からの resolved を待たずに UI 反映）
    setToolApprovals(prev => {
      const next = new Map(prev);
      const existing = next.get(requestId);
      if (existing) {
        next.set(requestId, { ...existing, status: behavior });
      }
      // 「以降すべて許可」→ 保留中のカードも全て許可済みに
      if (approveAll) {
        for (const [id, a] of next) {
          if (a.status === 'pending') {
            next.set(id, { ...a, status: 'allow' });
          }
        }
      }
      return next;
    });
    // 承認履歴のステータスを即座に更新
    setApprovalHistory(prev => prev.map(entry =>
      entry.requestId === requestId ? { ...entry, status: behavior } : entry
    ));
    // 2秒後にカードを削除
    setTimeout(() => {
      setToolApprovals(prev => {
        const next = new Map(prev);
        next.delete(requestId);
        return next;
      });
    }, 2000);
  }, [sendToolApprovalResponse]);

  // マシン一覧取得 + ポーリング（10秒）
  useEffect(() => {
    let active = true;
    const load = async () => {
      try {
        const list = await machinesApi.list();
        if (active) setMachineList(list);
      } catch {
        // ポーリングエラーは無視
      }
    };
    load();
    const interval = setInterval(load, 10000);
    return () => { active = false; clearInterval(interval); };
  }, []);

  // クロスユーザー Team Phase C: 購読・借用プロジェクト一覧取得 + 独立ポーリング（30秒）。
  // machineList のポーリングとは意図的に別の useEffect/try-catch にする（Phase B の教訓を踏襲）。
  // 件数が少なく変化も遅いため 10 秒より長い間隔にする。404（キルスイッチ OFF）は
  // セクション非表示として扱うだけでエラー表示はしない。
  // `refreshCrossAskGroups` は「新しい会話を始める」実行直後にも呼ぶ（ポーリング30秒を待たずに
  // 記憶状態バナーを即時更新するため）。
  const refreshCrossAskGroups = useCallback(async () => {
    try {
      const { groups } = await crossTeamChat.listTargets();
      setCrossAskGroups(groups);
    } catch {
      setCrossAskGroups([]);
    }
  }, []);

  useEffect(() => {
    let active = true;
    const load = async () => {
      try {
        const { groups } = await crossTeamChat.listTargets();
        if (active) setCrossAskGroups(groups);
      } catch {
        if (active) setCrossAskGroups([]);
      }
    };
    load();
    const interval = setInterval(load, 30000);
    return () => { active = false; clearInterval(interval); };
  }, []);

  // マウント時にアクティブセッションを取得してタブを復元
  useEffect(() => {
    if (restoredRef.current) return;
    restoredRef.current = true;

    (async () => {
      try {
        const { sessions: activeSessions } = await sessionsApi.getActive();

        // サーバーからタブ状態を一括取得
        let pinnedIds: Set<string>;
        let tabOrder: string[] = [];
        let savedNames: Record<string, string> = {};
        // 復元したサーバー定義（#371: 初期アクティブタブの選定に使うため外側スコープへ持ち出す）
        let restoredServers: ChatServer[] = [];
        let restoredActiveServerId: string | null = null;
        try {
          const [serverPinned, serverOrder, serverNames, savedServers, savedActiveServer] = await Promise.all([
            settingsApi.getPinnedTabs(),
            settingsApi.getTabOrder(),
            settingsApi.getTabNames(),
            settingsApi.getServers(),
            settingsApi.getActiveServer(),
          ]);
          pinnedIds = serverPinned.length > 0 ? new Set(serverPinned) : getPinnedTabIds();
          tabOrder = serverOrder;
          savedNames = Object.keys(serverNames).length > 0 ? serverNames : getTabNames();
          // localStorage を同期
          if (serverPinned.length > 0) {
            localStorage.setItem('devrelay-pinned-tabs', JSON.stringify(serverPinned));
          }
          // サーバー定義を復元
          if (savedServers.length > 0) {
            setServers(savedServers);
            if (savedActiveServer) setActiveServerId(savedActiveServer);
          }
          restoredServers = savedServers;
          restoredActiveServerId = savedActiveServer;
        } catch {
          pinnedIds = getPinnedTabIds();
          savedNames = getTabNames();
        }

        // セッション検索用マップ
        const sessionMap = new Map(activeSessions.map(s => [s.projectId, s]));

        // プロジェクト名解決用: machinesApi からプロジェクト一覧を取得
        // TAB_ORDER にあるがセッションがないプロジェクト（サーバー再起動でセッション ended 化）も復元するため
        let projectInfoMap = new Map<string, { name: string; machineDisplayName: string }>();
        try {
          const machines = await machinesApi.list();
          for (const m of machines) {
            for (const p of m.projects) {
              projectInfoMap.set(p.id, { name: p.displayName ?? p.name, machineDisplayName: m.displayName ?? m.name });
            }
          }
        } catch { /* ignore */ }

        // クロスユーザー Team Phase C: 購読/借用プロジェクトも TAB_ORDER から復元できるよう
        // マージする（projectInfoMap に無い projectId を単に捨てる従来実装のままだと、
        // リロードのたびにクロスタブが消える）。機能 OFF（404）は catch して空扱いにする。
        let crossProjectInfoMap = new Map<string, { name: string; machineDisplayName: string; ownerLabel: string; teamName: string; origin: 'invite' | 'subscription' }>();
        try {
          const { groups } = await crossTeamChat.listTargets();
          for (const row of flattenCrossAskGroups(groups)) {
            crossProjectInfoMap.set(row.projectId, {
              name: row.label,
              machineDisplayName: row.machineName,
              ownerLabel: row.ownerLabel,
              teamName: row.teamName,
              origin: row.origin,
            });
          }
        } catch { /* 404 = DEVRELAY_CROSS_TEAM_CHAT が OFF。機能を単に使わないだけ */ }

        // TAB_ORDER がある場合: 保存された順序でタブを復元（セッションがなくてもプロジェクトが存在すれば復元）
        // TAB_ORDER がない場合: 従来通りピン止めタブのみ復元
        type RestorableEntry = {
          projectId: string; projectName: string; machineDisplayName: string; sessionId?: string; messageCount: number;
          kind?: 'own' | 'cross';
          crossMeta?: { ownerLabel: string; teamName: string; origin: 'invite' | 'subscription' };
        };
        let restorable: RestorableEntry[];
        if (tabOrder.length > 0) {
          restorable = tabOrder
            .map(id => {
              const session = sessionMap.get(id);
              if (session && session.messageCount > 0) return session;
              // セッションがなくてもプロジェクトが存在すれば空タブとして復元
              const info = projectInfoMap.get(id);
              if (info) return { projectId: id, projectName: info.name, machineDisplayName: info.machineDisplayName, messageCount: 0 };
              // own 側に無ければクロス側を見る（購読/借用プロジェクト）
              const crossInfo = crossProjectInfoMap.get(id);
              if (crossInfo) {
                return {
                  projectId: id,
                  projectName: crossInfo.name,
                  machineDisplayName: crossInfo.machineDisplayName,
                  messageCount: 0,
                  kind: 'cross' as const,
                  crossMeta: { ownerLabel: crossInfo.ownerLabel, teamName: crossInfo.teamName, origin: crossInfo.origin },
                };
              }
              return null;
            })
            .filter((s): s is NonNullable<typeof s> => s != null);
          // TAB_ORDER にないがピン止めされているセッションも末尾に追加
          for (const s of activeSessions) {
            if (!tabOrder.includes(s.projectId) && pinnedIds.has(s.projectId) && s.messageCount > 0) {
              restorable.push(s);
            }
          }
        } else {
          // 従来互換: ピン止めタブのみ
          restorable = activeSessions.filter(
            s => s.messageCount > 0 && pinnedIds.has(s.projectId)
          );
        }
        if (restorable.length === 0) return;
        console.log(`[mount] restoring ${restorable.length} tabs:`, restorable.map(s => `${s.projectName}(${s.messageCount}msgs,${('projectId' in s ? s.projectId : '').substring(0, 8)})`));

        const newTabs: Tab[] = restorable.map(s => {
          const restoredSessionId = 'sessionId' in s ? (s as any).sessionId : undefined;
          return {
            projectId: s.projectId,
            projectName: s.projectName,
            machineDisplayName: s.machineDisplayName,
            customName: savedNames[s.projectId],
            messages: [],
            progress: null,
            sessionId: restoredSessionId,
            historyLoaded: false,
            hasMoreHistory: true,
            loadingHistory: false,
            pinned: pinnedIds.has(s.projectId),
            completed: false,
            inputText: '',
            pendingFiles: [],
            draftSessionId: restoredSessionId ?? null,
            cancel: null,
            kind: 'kind' in s ? s.kind : undefined,
            crossMeta: 'crossMeta' in s ? s.crossMeta : undefined,
          };
        });

        setTabs(newTabs);

        // 復元したアクティブサーバーに属する最初のタブをアクティブにする（#371）。
        // 属するタブが無い/サーバーが空/「すべて」の場合は従来どおり先頭タブにフォールバック。
        const restoredServer = restoredActiveServerId
          ? restoredServers.find(s => s.id === restoredActiveServerId)
          : undefined;
        const initialTab =
          (restoredServer && restoredServer.projectIds.length > 0
            ? newTabs.find(t => restoredServer.projectIds.includes(t.projectId))
            : undefined) ?? newTabs[0];

        setActiveTabId(initialTab.projectId);
        activeTabIdRef.current = initialTab.projectId;

        // 最初のタブの履歴を読み込み + サーバーコンテキスト同期
        // クロスタブは //connect を送らない（他人のマシンの projectId のため、
        // 自分のセッション再登録という概念自体が無い。decideProjectSwitchPlan の cross-tab
        // ガードが同じ結論を返す）。tabsRef はこの時点でまだ setTabs 前の値のため、
        // fallbackTab に initialTab 自身を渡す（buildSwitchTabLike 参照）。
        planAndExecuteProjectSwitch(initialTab.projectId, 'mount-restore', sendCommand, { sessionId: initialTab.sessionId, kind: initialTab.kind });
        loadHistory(initialTab.projectId, initialTab.sessionId ?? undefined);
      } catch {
        // 復元失敗は無視
      }
    })();
  }, [sendCommand, loadHistory, planAndExecuteProjectSwitch]);

  // アクティブタブ取得
  const activeTab = tabs.find(t => t.projectId === activeTabId) ?? null;

  /** アクティブタブ（クロスタブのみ）の記憶状態。`crossAskGroups` から projectId で引く。 */
  const activeCrossMemory = useMemo(() => {
    if (!activeTab || !isCrossTab(activeTab)) return undefined;
    for (const owner of crossAskGroups) {
      for (const machine of owner.machines) {
        const project = machine.projects.find(p => p.projectId === activeTab.projectId);
        if (project) return project.memory;
      }
    }
    return undefined;
  }, [activeTab, crossAskGroups]);

  /** 「新しい会話を始める」ボタンのハンドラ。確認ダイアログ → reset API → 記憶状態と履歴を更新。 */
  const handleCrossMemoryReset = useCallback(async () => {
    if (!activeTabId || !activeTab) return;
    const ownerLabel = activeTab.crossMeta?.ownerLabel ?? '相手';
    const confirmed = window.confirm(
      `${ownerLabel} さんはここまでの会話を忘れます。これまでの履歴はあなたの画面に残ります。新しい会話を始めますか？`
    );
    if (!confirmed) return;
    try {
      await crossTeamChat.resetMemory(activeTabId);
    } catch (err) {
      console.error('[handleCrossMemoryReset] failed', err);
      return;
    }
    await refreshCrossAskGroups();
    // 履歴を再読み込みして区切り線を反映する（次に取得するメッセージから新しい世代になる）。
    loadHistory(activeTabId, undefined, 'replace');
  }, [activeTabId, activeTab, refreshCrossAskGroups, loadHistory]);

  const localRunningSessionIds = new Set(
    tabs.filter((tab) => tab.progress !== null && tab.sessionId).map((tab) => tab.sessionId as string),
  );
  const conversationFeed = useConversationFeed({
    refreshToken: threadRefreshToken,
    localRunningSessionIds,
    activeSessionId: activeTab?.sessionId ?? null,
    enabled: sidebarMode === 'conversations',
  });
  const { markConversationSeen } = conversationFeed;

  /** タブごとの入力テキスト（グローバル state ではなくタブデータから派生） */
  const input = activeTab?.inputText ?? '';
  const setInput = useCallback((text: string) => {
    // 入力欄に何か打った = 「このタブを使う」という意思表示（プレビュータブの昇格条件①）
    if (text.trim()) promoteTab(activeTabId);
    setTabs(prev => prev.map(t => {
      if (t.projectId !== activeTabId) return t;
      // 空→非空の遷移時に draftSessionId を確定させる（未確定のまま打ち始めた場合の帰属先）。
      const draftSessionId = text.trim() && t.draftSessionId == null ? t.sessionId : t.draftSessionId;
      return { ...t, inputText: text, draftSessionId };
    }));
  }, [activeTabId, promoteTab]);
  // 入力欄の自動伸長（onInput）は入力時にしか縮まないため、送信等で空になったら 1 行の高さへ戻す
  // （複数行を送った後に入力欄が大きいまま残り、スマホでは会話の表示領域を圧迫していた）
  useEffect(() => {
    if (input === '' && inputRef.current) inputRef.current.style.height = '40px';
  }, [input]);

  /** いま見えている下書きの添付ファイル（旧: ChatPage 全体のグローバル state。
   *  2026-11-30: タブ（スレッド）単位の下書きへ移動、composer-draft-rules.ts 参照）。 */
  const pendingFiles = activeTab?.pendingFiles ?? [];

  // アクティブタブの machineId を machineList から導出（DocPanel 用）
  const activeMachineId = (() => {
    if (!activeTab) return null;
    for (const m of machineList) {
      if (m.projects.some(p => p.id === activeTab.projectId)) return m.id;
    }
    return null;
  })();

  // activeMachineId 変更時に skipPermissions / disableAsk を取得（キャッシュがなければ）
  useEffect(() => {
    if (!activeMachineId) return;
    if (skipPermissionsMap[activeMachineId] === undefined) {
      fetch(apiUrl(`/machines/${activeMachineId}/skip-permissions`), {
        headers: { 'Authorization': `Bearer ${localStorage.getItem('token')}` }
      }).then(r => r.json()).then(data => {
        setSkipPermissionsMap(prev => ({ ...prev, [activeMachineId]: data.skipPermissions }));
      }).catch(() => {});
    }
    if (disableAskMap[activeMachineId] === undefined) {
      fetch(apiUrl(`/machines/${activeMachineId}/disable-ask`), {
        headers: { 'Authorization': `Bearer ${localStorage.getItem('token')}` }
      }).then(r => r.json()).then(data => {
        setDisableAskMap(prev => ({ ...prev, [activeMachineId]: data.disableAsk }));
      }).catch(() => {});
    }
  }, [activeMachineId]);

  /** Skip Permissions トグル（チャットヘッダーの ⚡ ボタン用） */
  const handleToggleSkipPermissions = async () => {
    if (!activeMachineId) return;
    const newValue = !skipPermissionsMap[activeMachineId];
    setSkipPermissionsMap(prev => ({ ...prev, [activeMachineId]: newValue }));
    try {
      await fetch(apiUrl(`/machines/${activeMachineId}/skip-permissions`), {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${localStorage.getItem('token')}` },
        body: JSON.stringify({ skipPermissions: newValue }),
      });
    } catch {
      // 失敗時はロールバック
      setSkipPermissionsMap(prev => ({ ...prev, [activeMachineId]: !newValue }));
    }
  };

  /** Disable AskUserQuestion トグル */
  const handleToggleDisableAsk = async () => {
    if (!activeMachineId) return;
    const newValue = !disableAskMap[activeMachineId];
    setDisableAskMap(prev => ({ ...prev, [activeMachineId]: newValue }));
    try {
      await fetch(apiUrl(`/machines/${activeMachineId}/disable-ask`), {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${localStorage.getItem('token')}` },
        body: JSON.stringify({ disableAsk: newValue }),
      });
    } catch {
      // 失敗時はロールバック
      setDisableAskMap(prev => ({ ...prev, [activeMachineId]: !newValue }));
    }
  };

  /** 端末インタフェースモードトグル（Project 単位） */
  // メッセージ追加時に自動スクロール（上スクロール読み込み中・タブ切替時は抑制）
  const shouldAutoScrollRef = useRef(true);
  /** handleSend の二重送信防止フラグ */
  const sendingRef = useRef(false);
  // Usage 案件必須サイクル: アクティブなスレッドの案件（sessionId が変わるたびに取り直す）
  const { state: caseState, save: saveCase } = useThreadCase(activeTab && !isCrossTab(activeTab) ? (activeTab.sessionId ?? null) : null);
  const caseInputRef = useRef<HTMLTextAreaElement>(null);
  const [caseHighlight, setCaseHighlight] = useState(false);
  useEffect(() => { setCaseHighlight(false); }, [activeTab?.sessionId, caseState.caseName]);
  /** プログラムによるスムーズスクロール中のガードタイムスタンプ */
  const autoScrollingUntilRef = useRef(0);
  /** 初回 loadHistory + auto-scroll 完了フラグ（loadOlderMessages の連鎖発火防止） */
  const initialLoadCompleteRef = useRef(false);
  /** 履歴ロード直後フラグ（instant スクロール用） */
  const historyJustLoadedRef = useRef(false);
  useEffect(() => {
    if (shouldAutoScrollRef.current) {
      const useInstant = historyJustLoadedRef.current;
      historyJustLoadedRef.current = false;
      // instant/smooth 両方にガードを設定（handleScroll の干渉を防ぐ）
      autoScrollingUntilRef.current = Date.now() + 500;
      if (useInstant) {
        // 履歴ロード直後: scrollTop 直接操作（scrollIntoView はモバイルで不安定）
        const container = messagesContainerRef.current;
        if (container) container.scrollTop = container.scrollHeight;
      } else {
        // 通常の新メッセージ到着時は smooth スクロール
        messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
      }
    }
  }, [activeTab?.messages, activeTab?.progress]);

  // タブ切替時は instant で最下部に移動（アニメーションなし）
  useEffect(() => {
    shouldAutoScrollRef.current = false;
    // handleScroll の干渉を防ぐガード
    autoScrollingUntilRef.current = Date.now() + 500;
    const container = messagesContainerRef.current;
    if (container) container.scrollTop = container.scrollHeight;
    // タッチデバイスでは focus しない（キーボードが開くのを防ぐ）
    if (!('ontouchstart' in window)) {
      inputRef.current?.focus();
    }
  }, [activeTabId]);

  /** 古いメッセージを追加読み込み（ページネーション） */
  const loadOlderMessages = useCallback(() => {
    // 初回 loadHistory + auto-scroll 完了まではブロック（loadOlderMessages 連鎖発火防止）
    if (!initialLoadCompleteRef.current) {
      console.log('[loadOlderMessages] blocked: initial load not complete');
      return;
    }
    // 自動スクロール中もブロック
    if (Date.now() < autoScrollingUntilRef.current) return;
    console.log(`[loadOlderMessages] triggered!`);
    const container = messagesContainerRef.current;
    if (!container) return;
    const tabId = activeTabIdRef.current;
    if (!tabId) return;
    const tab = tabsRef.current.find(t => t.projectId === tabId);
    if (!tab || !tab.hasMoreHistory || tab.loadingHistory) return;

    // クロスタブ（購読/借用プロジェクトの質問専用タブ）: historySessionId は常に null 相当として
    // 扱い、resolveOlderMessagesSource()/isSameHistorySource()（自分のタブ専用のロジック）を
    // 通さない。projectId は不変（クロスタブは 1 プロジェクト = 1 固定会話、スレッド切替が
    // 無い）ため、レースガードは「このタブが依然クロスタブのままか」だけで十分。
    const isCrossHistory = isCrossTab(tab);

    // バグ修正: スクロールバック時は、表示中の履歴と同じ取得元（スレッド単位 or プロジェクト横断）
    // を踏襲する。以前は常にプロジェクト横断で取得しており、スレッド表示中に上スクロールすると
    // 別スレッドのメッセージが混入していた（スレッド表示中に上スクロール→下に戻ると別スレッドの
    // 内容が表示されるバグの直接原因）。
    const source = isCrossHistory
      ? resolveCrossHistorySource({ projectId: tabId })
      : resolveOlderMessagesSource({
          historySessionId: tab.historySessionId,
          tabSessionId: tab.sessionId,
          projectId: tabId,
        });

    // before カーソルは DB 由来 ID のみ有効（クライアント生成 ID だとサーバがカーソル条件を
    // 無視して最新 N 件を返してしまう）。見つからなければページネーションを打ち切る。
    const cursorId = pickOlderCursorId(tab.messages);
    if (!cursorId) {
      console.log('[loadOlderMessages] blocked: no DB-origin cursor id available');
      setTabs(prev => prev.map(t =>
        t.projectId === tabId ? { ...t, loadingHistory: false } : t
      ));
      return;
    }

    // 診断ログ: loadOlderMessages 発火（スクロールバックで古いメッセージ読み込み）
    console.log(`[loadOlderMessages] triggered! tabId=${tabId.substring(0, 8)}, source=${source.kind}, msgs=${tab.messages.length}, cursor=${cursorId.substring(0, 12)}`);

    const prevScrollHeight = container.scrollHeight;
    shouldAutoScrollRef.current = false;

    setTabs(prev => prev.map(t =>
      t.projectId === tabId ? { ...t, loadingHistory: true } : t
    ));

    const fetchPromise = isCrossHistory
      ? crossTeamChat.getMessages(tabId, { before: cursorId, limit: 20 })
      : source.kind === 'session'
        ? sessionsApi.getMessages(source.id, { before: cursorId, limit: 20 })
        : source.kind === 'project'
          ? projectsApi.getMessages(source.id, { before: cursorId, limit: 20 })
          // 到達しないはずの分岐（isCrossHistory=false なのに source.kind==='cross' は起き得ない）。
          // TS の網羅性のためだけに残す。仮に起きても呼び先は正しい（クロス取得にフォールバック）。
          : crossTeamChat.getMessages(tabId, { before: cursorId, limit: 20 });

    fetchPromise.then(({ messages, hasMore }) => {
      const chatMessages: ChatMessage[] = messages.map(m => ({
        id: m.id,
        role: m.role === 'ai' ? 'system' as const : m.role,
        content: m.content,
        timestamp: new Date(m.createdAt),
        files: m.files && m.files.length > 0 ? m.files : undefined,
        sourceProjectName: m.sourceProjectName,
        generation: m.generation,
        shareUrl: m.shareUrl ?? undefined,
      }));

      setTabs(prev => prev.map(t => {
        if (t.projectId !== tabId) return t;
        // レースガード: フェッチ中にスレッドが切り替わっていたら stale response を破棄
        // （別スレッドへの流し込み防止）。クロスタブは projectId が不変のタブ単位固定会話
        // なので、依然クロスタブのままであることだけを確認する。
        if (isCrossHistory) {
          if (!isCrossTab(t)) {
            console.log('[loadOlderMessages] discarded stale response: tab is no longer cross');
            return { ...t, loadingHistory: false };
          }
        } else {
          const current = resolveOlderMessagesSource({
            historySessionId: t.historySessionId,
            tabSessionId: t.sessionId,
            projectId: t.projectId,
          });
          if (source.kind !== 'cross' && !isSameHistorySource(current, source)) {
            console.log(`[loadOlderMessages] discarded stale response: requested=${source.kind}:${'id' in source ? source.id.substring(0, 8) : ''}, current=${current.kind}:${current.id.substring(0, 8)}`);
            return { ...t, loadingHistory: false };
          }
        }
        const existingIds = new Set(t.messages.map(m => m.id));
        const newMsgs = chatMessages.filter(m => !existingIds.has(m.id));
        const merged = [...newMsgs, ...t.messages];
        // 上限を超えた新しい方（末尾）を除去（ユーザーは上部を見ている）
        const trimmed = merged.length > MAX_MESSAGES ? merged.slice(0, MAX_MESSAGES) : merged;
        return {
          ...t,
          messages: trimmed,
          hasMoreHistory: hasMore,
          loadingHistory: false,
        };
      }));

      // スクロール位置を保持（新しいメッセージ分だけスクロール）
      requestAnimationFrame(() => {
        if (container) {
          container.scrollTop = container.scrollHeight - prevScrollHeight;
        }
      });
    }).catch(() => {
      // エラー時は hasMoreHistory も false にしてリトライループを防止（401 無限ループ対策）
      setTabs(prev => prev.map(t =>
        t.projectId === tabId ? { ...t, loadingHistory: false, hasMoreHistory: false } : t
      ));
    });
  }, []);

  /** 無限スクロール: 上にスクロールしたら古いメッセージを追加読み込み */
  const handleScroll = useCallback(() => {
    const container = messagesContainerRef.current;
    if (!container) return;
    // プログラムによるスムーズスクロールアニメーション中は shouldAutoScrollRef を変更しない
    if (Date.now() < autoScrollingUntilRef.current) return;
    // ユーザーが下端から離れたら自動スクロールを無効化（Agent 実行中の snap-back 防止）。
    // 逆に手動で下端まで戻した場合も true に復帰させる（従来は片方向のみで、新着受信
    // （addMessageToTab）まで無効のままだった）。
    const atBottom = isAtBottom({
      scrollTop: container.scrollTop,
      scrollHeight: container.scrollHeight,
      clientHeight: container.clientHeight,
    });
    shouldAutoScrollRef.current = atBottom;

    const tabId = activeTabIdRef.current;
    if (!tabId) return;

    const tab = tabsRef.current.find(t => t.projectId === tabId);
    if (!tab || !tab.sessionId) return;

    // 履歴未読み込みかつ読み込み中でない → loadHistory で初期読み込み
    if (!tab.historyLoaded && !tab.loadingHistory) {
      loadHistory(tab.projectId, tab.sessionId);
      return;
    }

    // スクロール位置が上端近くにいる場合 → ページネーション
    if (container.scrollTop < 100) {
      loadOlderMessages();
    }
  }, []);

  // コンテナが非スクロール（メッセージ少）かつ追加履歴ありなら自動で追加読み込み
  useEffect(() => {
    if (!activeTab?.historyLoaded || !activeTab?.hasMoreHistory || activeTab?.loadingHistory) return;
    // DOM 更新後にコンテナサイズをチェック
    requestAnimationFrame(() => {
      const container = messagesContainerRef.current;
      if (!container) return;
      if (container.scrollHeight <= container.clientHeight) {
        loadOlderMessages();
      }
    });
  }, [activeTab?.historyLoaded, activeTab?.hasMoreHistory, activeTab?.loadingHistory, loadOlderMessages]);

  /** プロジェクトの表示名・マシン表示名を machineList から解決する（タブ新規作成時の共通処理）。 */
  const resolveProjectLabel = useCallback((projectId: string): { projectName: string; machineDisplayName: string } => {
    for (const m of machineList) {
      const p = m.projects.find(p => p.id === projectId);
      if (p) {
        return { projectName: p.displayName ?? p.name, machineDisplayName: m.displayName ?? m.name };
      }
    }
    return { projectName: projectId, machineDisplayName: '' };
  }, [machineList]);

  /** アクティブサーバーへの自動登録（#370）・タブグループへの追従（#371）。
   *  早期return・新規タブ判定より前に必ず呼ぶこと（ref から最新値を読み stale closure を回避）。
   *  `intent`（2026-12-02）: 'preview'（Pulse の覗き見）では絞り込みの追従（switch/null化）を
   *  一切行わない。Pulse はどのグループにも属さないプロジェクトを頻繁に覗くため、従来は
   *  ここで絞り込みが解除され、`tab_order` に溜まった無関係な全タブが一斉に表示されていた
   *  （`server-filter-rules.ts` 冒頭のコメント参照）。 */
  const followActiveServerForProject = useCallback((projectId: string, registerToActiveServer: boolean, intent: SelectIntent = 'explicit') => {
    // アクティブサーバーがある場合はプロジェクトを自動登録。
    // 既にタブが開いている（★）場合やアクティブタブ自身のクリックでも登録されるよう、
    // 呼び出し元の早期return・新規タブ判定より前に必ず実行される想定。
    const currentServerId = activeServerIdRef.current;
    if (registerToActiveServer && currentServerId) {
      const currentServers = serversRef.current;
      const targetServer = currentServers.find(s => s.id === currentServerId);
      if (targetServer && !targetServer.projectIds.includes(projectId)) {
        const next = currentServers.map(s =>
          s.id === currentServerId
            ? { ...s, projectIds: [...s.projectIds, projectId] }
            : s
        );
        setServers(next);
        settingsApi.saveServers(next).catch(() => {});
      }
    }

    // 選択したプロジェクトが現在のアクティブサーバー（非空）に属さない場合、
    // そのプロジェクトを含むサーバーへ切り替える（無ければ「すべて」に落とす）。
    // これがないと visibleTabs（#371）から即座に消えるタブがアクティブになってしまう。
    // 直前の自動登録処理（registerToActiveServer）が実行された場合、serversRef.current は
    // 同一レンダー内ではまだ更新前の値のため、ここでの追従判定はスキップする
    // （今まさに追加したプロジェクトを「属していない」と誤判定してしまうため）。
    if (!(registerToActiveServer && currentServerId)) {
      const effectiveIntent: SelectIntent = isServerFilterKeepEnabled() ? intent : 'explicit';
      const decision = decideServerFollow({
        activeServerId: activeServerIdRef.current,
        servers: serversRef.current,
        projectId,
        intent: effectiveIntent,
      });
      if (decision.action === 'switch') {
        setActiveServerId(decision.serverId);
        activeServerIdRef.current = decision.serverId;
        settingsApi.saveActiveServer(decision.serverId).catch(() => {});
      }
    }
  }, []);

  /** プロジェクト選択（サイドバー or タブクリック）。
   *  registerToActiveServer=true のときのみ、アクティブサーバーへの自動登録を行う（#370）。
   *  Servers タブの行クリックや TabBar のタブ切り替えは「開く／切り替える」だけで登録は行わず、
   *  Agents タブの行クリック（onSelectProject(project.id, true)）だけが登録の起点となる。
   */
  const handleSelectProject = useCallback((projectId: string, registerToActiveServer = false, opts?: { skipConnect?: boolean }) => {
    followActiveServerForProject(projectId, registerToActiveServer);

    if (activeTabIdRef.current === projectId) return;

    const existingTab = tabsRef.current.find(t => t.projectId === projectId);
    if (!existingTab) {
      const { projectName, machineDisplayName } = resolveProjectLabel(projectId);
      const newTab: Tab = {
        projectId,
        projectName,
        machineDisplayName,
        customName: getTabNames()[projectId],
        messages: [],
        progress: null,
        sessionId: null,
        historyLoaded: false,
        hasMoreHistory: false,
        loadingHistory: false,
        pinned: false,
        completed: false,
        inputText: '',
        pendingFiles: [],
        draftSessionId: null,
        cancel: null,
      };
      const next = [...tabsRef.current, newTab];
      setTabs(next);
      persistTabOrder(next);
    }

    setActiveTabId(projectId);

    // 既存のクロスタブ（購読/借用プロジェクト）が TabBar 等から再選択された場合、このまま進むと
    // `//connect` を他人のプロジェクトへ送ってしまう（最もこぼれやすい穴。#370 由来の汎用ハンドラが
    // クロスタブと自分のタブを区別しないため、ここで必ずガードする）。
    if (!shouldSendConnect(existingTab)) {
      if (!existingTab!.historyLoaded && !existingTab!.loadingHistory) {
        loadHistory(projectId, undefined);
      }
      return;
    }

    // サーバーにコンテキスト切り替えを通知（Pulse のプレビュー選択中は切り替えない）。
    // tabsRef はこの関数内の setTabs(next) 直後でまだ更新前のため、新規タブ作成時
    // （existingTab が undefined）は fallbackTab に newTab 相当（sessionId:null）を渡す。
    if (!opts?.skipConnect) {
      planAndExecuteProjectSwitch(projectId, 'tab-select', sendCommand, existingTab ? undefined : { sessionId: null, kind: undefined });
    }

    // 既存タブでセッションIDがあり、履歴未読み込みなら読み込み開始
    if (existingTab?.sessionId && !existingTab.historyLoaded && !existingTab.loadingHistory) {
      loadHistory(projectId, existingTab.sessionId);
    }
  }, [followActiveServerForProject, resolveProjectLabel, persistTabOrder, sendCommand, loadHistory, planAndExecuteProjectSwitch]);

  /** Pulse から会話を開くためのプレビュータブ。別の会話を選ぶまで通常タブには保存しない。
   *  `'preview'` を渡すため、アクティブサーバーの絞り込みはここでは一切変わらない
   *  （server-filter-rules.ts 参照。覗いただけでタブバーが広がる既存バグの根治）。 */
  const handleSelectPreviewProject = useCallback((projectId: string) => {
    followActiveServerForProject(projectId, false, 'preview');
    const { projectName, machineDisplayName } = resolveProjectLabel(projectId);
    const newTab: Tab = {
      projectId,
      projectName,
      machineDisplayName,
      customName: getTabNames()[projectId],
      messages: [],
      progress: null,
      sessionId: null,
      historyLoaded: false,
      hasMoreHistory: false,
      loadingHistory: false,
      pinned: false,
      completed: false,
      inputText: '',
      pendingFiles: [],
      draftSessionId: null,
      cancel: null,
      preview: true,
    };
    const { tabs: next, mode, promotedId } = openPreviewTab(tabsRef.current, newTab);
    if (mode !== 'focus') setTabs(next);
    if (promotedId) persistTabOrder(next);
    setActiveTabId(projectId);
    activeTabIdRef.current = projectId;
  }, [followActiveServerForProject, resolveProjectLabel, persistTabOrder]);

  /** サイドバー（Agents/Servers）からの明示的な選択。クリック対象のタブがプレビューであれば
   *  先に昇格させる（「サイドバーから明示的に開いた」はプレビューを使う意思表示とみなす、
   *  昇格条件⑥、tab-preview-rules.ts 参照）。対象がまだタブとして存在しない場合は
   *  `promoteTab` が no-op になり、`handleSelectProject` が通常タブとして新規作成する。 */
  const handleSelectProjectExplicit = useCallback((projectId: string, registerToActiveServer?: boolean) => {
    promoteTab(projectId);
    handleSelectProject(projectId, registerToActiveServer);
  }, [promoteTab, handleSelectProject]);

  /**
   * クロスユーザー Team Phase C: 購読/借用プロジェクトの質問専用タブを開く。
   * `handleSelectProject` と意図的に別関数にする（`//connect` を一切送らない・
   * アクティブサーバーへの自動登録もしない＝クロスタブは Servers タブのグループ化対象外）。
   */
  const handleSelectCrossProject = useCallback((
    projectId: string,
    meta: { label: string; ownerLabel: string; machineName: string; teamName: string; origin: 'invite' | 'subscription' },
  ) => {
    if (activeTabIdRef.current === projectId) return;

    const existingTab = tabsRef.current.find(t => t.projectId === projectId);
    if (!existingTab) {
      const newTab: Tab = {
        projectId,
        projectName: meta.label,
        machineDisplayName: meta.machineName,
        customName: getTabNames()[projectId],
        messages: [],
        progress: null,
        sessionId: null,
        historyLoaded: false,
        hasMoreHistory: false,
        loadingHistory: false,
        pinned: false,
        completed: false,
        inputText: '',
        pendingFiles: [],
        draftSessionId: null,
        cancel: null,
        kind: 'cross',
        crossMeta: { ownerLabel: meta.ownerLabel, teamName: meta.teamName, origin: meta.origin },
      };
      const next = [...tabsRef.current, newTab];
      setTabs(next);
      persistTabOrder(next);
    }

    setActiveTabId(projectId);

    // //connect は送らない。履歴は crossTeamChat.getMessages 経由（loadHistory 内の
    // isCrossTab 分岐が自動的に正しいエンドポイントを選ぶ）。
    if (!existingTab?.historyLoaded && !existingTab?.loadingHistory) {
      loadHistory(projectId, undefined);
    }
  }, [loadHistory, persistTabOrder]);

  /** Pulse の会話をプレビュータブで開き、対象スレッドへ切り替える。 */
  const handleConversationSelect = useCallback(async (item: ConversationFeedItem) => {
    handleSelectPreviewProject(item.projectId);
    // スレッド宛先バグ根治サイクル（2026-11-30）: REST 応答より先に届きうる `web:session_info`
    // （ChannelSession push、composer-draft-rules.ts 冒頭のコメント参照）を、ユーザー起点の
    // 切替として handleSessionInfo に認識させる（session-info-rules.ts の pendingSwitchSessionId）。
    pendingSwitchSessionIdRef.current = item.sessionId;
    try {
      const result = await sessionsApi.switchThread(item.sessionId, getTabId());
      switchTabToThread(result.projectId, result.sessionId, result.title);
    } catch {
      // 切り替え失敗時も Pulse の既読化は行う
    }
    markConversationSeen(item.sessionId);
  }, [handleSelectPreviewProject, switchTabToThread, markConversationSeen]);

  /** クローズ後のアクティブタブ確定と付随する副作用（`//connect` または履歴ロード）。
   *  `handleCloseTab` / `handleCloseTabs` の両方から呼ぶ唯一の経路（クロスタブへ `//connect` を
   *  送らない `shouldSendConnect` ガードもここ1箇所に集約される）。 */
  const activateTabAfterClose = useCallback((nextTab: Tab | null) => {
    const nextId = nextTab?.projectId ?? null;
    setActiveTabId(nextId);
    activeTabIdRef.current = nextId;
    if (!nextId || !nextTab) return;
    if (shouldSendConnect(nextTab)) {
      planAndExecuteProjectSwitch(nextId, 'after-close', sendCommand, { sessionId: nextTab.sessionId, kind: nextTab.kind });
    } else if (!nextTab.historyLoaded && !nextTab.loadingHistory) {
      loadHistory(nextId, undefined);
    }
  }, [sendCommand, loadHistory, planAndExecuteProjectSwitch]);

  /** タブを閉じる（ピン止めタブは閉じない）。一括クローズ（`handleCloseTabs`）と同じ
   *  `resolveTabClose` 判定・`activateTabAfterClose` 副作用を共有する。 */
  const handleCloseTab = useCallback((projectId: string) => {
    const current = tabsRef.current;
    const result = resolveTabClose({
      tabs: current,
      scopeIds: current.map(t => t.projectId),
      scope: 'self',
      targetId: projectId,
      activeTabId: activeTabIdRef.current,
    });
    if (result.closedIds.length === 0) return;
    setTabs(result.tabs);
    persistTabOrder(result.tabs);
    if (result.nextActiveTabId !== activeTabIdRef.current) {
      activateTabAfterClose(result.tabs.find(t => t.projectId === result.nextActiveTabId) ?? null);
    }
  }, [persistTabOrder, activateTabAfterClose]);

  /** タブの一括クローズ（右クリックメニュー: このタブ/他のタブ/以降のタブ/すべて閉じる）。
   *  ピン止めは常に除外する。`scopeIds` は TabBar が表示していたタブ（= visibleTabs）の
   *  projectId 列を渡してもらう（サーバー絞り込み中に隠れたタブを巻き込まない WYSIWYG のため）。 */
  const handleCloseTabs = useCallback((scope: CloseScope, targetId: string, scopeIds: string[]) => {
    const current = tabsRef.current;
    const result = resolveTabClose({
      tabs: current,
      scopeIds,
      scope,
      targetId,
      activeTabId: activeTabIdRef.current,
    });
    if (result.closedIds.length === 0) return;
    setTabs(result.tabs);
    persistTabOrder(result.tabs);
    if (result.nextActiveTabId !== activeTabIdRef.current) {
      activateTabAfterClose(result.tabs.find(t => t.projectId === result.nextActiveTabId) ?? null);
    }
  }, [persistTabOrder, activateTabAfterClose]);

  /** タブのピン止めを切り替え（サーバーにも永続化）。ピン止め＝「このタブを使う」の
   *  意思表示でもあるため、同時にプレビュー状態も解除する（昇格条件③）。 */
  const handleTogglePin = useCallback((projectId: string) => {
    const wasPreview = tabsRef.current.find(t => t.projectId === projectId)?.preview === true;
    const updated = tabsRef.current.map(t =>
      t.projectId === projectId ? { ...t, pinned: !t.pinned, preview: false } : t
    );
    setTabs(updated);
    savePinnedTabIds(updated);
    // サーバーにも保存（fire-and-forget）
    const pinnedIds = updated.filter(t => t.pinned).map(t => t.projectId);
    settingsApi.savePinnedTabs(pinnedIds).catch(() => {});
    persistTabOrder(updated);
    // 2026-12-02: プレビュータブへの★＝昇格でもあるため、ここで初めてアクティブサーバーへ追従する
    if (wasPreview) followActiveServerForProject(projectId, false, 'explicit');
  }, [persistTabOrder]);

  /** タブ名の変更（空文字の場合はリセット）。リネーム＝「このタブを使う」の意思表示でもある
   *  ため、同時にプレビュー状態も解除する（昇格条件④）。 */
  const handleRenameTab = useCallback((projectId: string, newName: string) => {
    const wasPreview = tabsRef.current.find(t => t.projectId === projectId)?.preview === true;
    const updated = tabsRef.current.map(t =>
      t.projectId === projectId
        ? { ...t, customName: newName || undefined, preview: false }
        : t
    );
    setTabs(updated);
    saveTabNames(updated);
    // サーバーにもカスタム名を保存（fire-and-forget）
    const names: Record<string, string> = {};
    for (const t of updated) {
      if (t.customName) names[t.projectId] = t.customName;
    }
    settingsApi.saveTabNames(names).catch(() => {});
    // プレビュー解除が tab_order に反映されるよう保存する
    persistTabOrder(updated);
    // 2026-12-02: リネームもプレビュー昇格の一種のため、ここで初めてアクティブサーバーへ追従する
    if (wasPreview) followActiveServerForProject(projectId, false, 'explicit');
  }, [persistTabOrder]);

  /** タブの並べ替え（ドラッグ&ドロップ）。
   *  projectId ベースで並べ替えるため、TabBar が絞り込み表示（visibleTabs）中でも
   *  全タブ配列（tabs state）に対して正しい位置へ移動できる（#386 index 不一致バグの根治）。
   *  side（対象タブの前/後ろ）は TabBar 側でカーソル位置から明示的に判定したものを
   *  そのまま受け取る（方向からの推測をやめ、青い棒の表示と着地点を一致させる）。
   *  D&D で動かした＝「このタブを使う」の意思表示でもあるため、同時にプレビュー状態も
   *  解除する（昇格条件⑤）。 */
  const handleReorderTabs = useCallback((fromId: string, toId: string, side: DropSide) => {
    const reordered = reorderTabsById(tabsRef.current, fromId, toId, side);
    if (reordered === tabsRef.current) return;
    const wasPreview = tabsRef.current.find(t => t.projectId === fromId)?.preview === true;
    const updated = promoteTabById(reordered, fromId);
    setTabs(updated);
    persistTabOrder(updated);
    // 2026-12-02: D&D で動かした＝昇格でもあるため、ここで初めてアクティブサーバーへ追従する
    if (wasPreview) followActiveServerForProject(fromId, false, 'explicit');
  }, [persistTabOrder]);

  // -----------------------------------------------------------------------
  // サーバー（タブグループ）管理
  // -----------------------------------------------------------------------

  /** サーバー定義を保存（state + バックエンド） */
  const persistServers = useCallback((next: ChatServer[]) => {
    setServers(next);
    settingsApi.saveServers(next).catch(() => {});
  }, []);

  /** アクティブサーバーを切り替え。
   *  選択したサーバーに現在のアクティブタブが属していない場合、そのサーバーに属する
   *  最初の「開いているタブ」へアクティブタブを貼り替える（#371、他サーバーのタブが
   *  タブバーに残り続ける不具合の修正）。開いているタブが無ければ何もしない
   *  （サーバー選択だけでタブを新規に開くと saveTabOrder 等の永続状態が書き変わってしまうため）。 */
  const handleSelectServer = useCallback((id: string | null) => {
    setActiveServerId(id);
    settingsApi.saveActiveServer(id).catch(() => {});

    // 「すべて」または空サーバーは絞り込み意図がないためアクティブタブを動かさない
    if (!id) return;
    const target = serversRef.current.find(s => s.id === id);
    if (!target || target.projectIds.length === 0) return;

    // 現在のアクティブタブが選択サーバーに属していれば何もしない
    const currentTabId = activeTabIdRef.current;
    if (currentTabId && target.projectIds.includes(currentTabId)) return;

    // 選択サーバーに属する最初の「開いているタブ」へ貼り替える
    const nextTab = tabsRef.current.find(t => target.projectIds.includes(t.projectId));
    if (!nextTab) return;   // 開いているタブが無ければ何もしない（勝手にタブを開かない）

    setActiveTabId(nextTab.projectId);
    activeTabIdRef.current = nextTab.projectId;
    // クロスタブは構造的に Server グループへ登録されない想定だが、念のため同じガードを通す
    // （#370 由来の汎用ハンドラ群のうち `//connect` を撃つ 5 箇所は全てガードする方針）。
    if (shouldSendConnect(nextTab)) {
      planAndExecuteProjectSwitch(nextTab.projectId, 'server-select', sendCommand, { sessionId: nextTab.sessionId, kind: nextTab.kind });
      if (nextTab.sessionId && !nextTab.historyLoaded && !nextTab.loadingHistory) {
        loadHistory(nextTab.projectId, nextTab.sessionId);
      }
    } else if (!nextTab.historyLoaded && !nextTab.loadingHistory) {
      loadHistory(nextTab.projectId, undefined);
    }
  }, [sendCommand, loadHistory, planAndExecuteProjectSwitch]);

  /** サーバーを新規作成 */
  const handleCreateServer = useCallback((name: string) => {
    const newServer: ChatServer = {
      id: crypto.randomUUID(),
      name,
      projectIds: [],
    };
    const next = [...servers, newServer];
    persistServers(next);
    handleSelectServer(newServer.id);
    setSidebarMode('servers');
  }, [servers, persistServers, handleSelectServer, setSidebarMode]);

  /** サーバー名を変更 */
  const handleRenameServer = useCallback((id: string, name: string) => {
    persistServers(servers.map(s => s.id === id ? { ...s, name } : s));
  }, [servers, persistServers]);

  /** サーバーを削除（タブ自体は残る） */
  const handleDeleteServer = useCallback((id: string) => {
    persistServers(servers.filter(s => s.id !== id));
    if (activeServerId === id) handleSelectServer(null);
  }, [servers, activeServerId, persistServers, handleSelectServer]);

  /** プロジェクトを指定サーバーから除去 */
  const handleRemoveProjectFromServer = useCallback((serverId: string, projectId: string) => {
    persistServers(servers.map(s =>
      s.id === serverId
        ? { ...s, projectIds: s.projectIds.filter(pid => pid !== projectId) }
        : s
    ));
  }, [servers, persistServers]);

  /** 指定サーバーにプロジェクトを追加（D&D 用） */
  const handleAddProjectToServer = useCallback((serverId: string, projectId: string) => {
    persistServers(servers.map(s =>
      s.id === serverId && !s.projectIds.includes(projectId)
        ? { ...s, projectIds: [...s.projectIds, projectId] }
        : s
    ));
  }, [servers, persistServers]);

  /** サーバー内プロジェクトの並べ替え */
  const handleReorderServerProjects = useCallback((serverId: string, fromIndex: number, toIndex: number) => {
    persistServers(servers.map(s => {
      if (s.id !== serverId) return s;
      const ids = [...s.projectIds];
      const [moved] = ids.splice(fromIndex, 1);
      ids.splice(toIndex, 0, moved);
      return { ...s, projectIds: ids };
    }));
  }, [servers, persistServers]);

  /** アクティブサーバー */
  const activeServer = servers.find(s => s.id === activeServerId) ?? null;

  /** タブバーに表示するタブ（サーバーでフィルタ）。判定本体は `selectVisibleTabs`（server-filter-rules.ts）。
   *  空のサーバー（projectIds が空）は絞り込み意図を持たないため、フィルタせず全タブを表示する
   *  （新規作成直後の空サーバーが自動選択されてタブバーが消え、D&D の唯一のドラッグ元を失う問題への対処、#369）。
   *  絞り込み中でもプレビュータブ（Pulse の覗き見）1枚だけは例外的に表示する
   *  （2026-12-02: 覗いただけでタブバーが広がるバグの対策として絞り込み追従自体を止めたため、
   *  覗いたタブ自体が隠れないようにする側のケア。#369 の「他グループのタブが残る」退行は、
   *  プレビューが不変条件として最大1枚である限り構造的に再発しない）。
   *  activeServerId / activeTabId の整合は handleSelectServer / handleSelectProject / マウント時復元の
   *  3 経路で貼り替えることで担保する（#371）。 */
  const visibleTabs = selectVisibleTabs({
    tabs,
    activeServerProjectIds: activeServerId && activeServer ? activeServer.projectIds : null,
    activeTabId,
  });

  /** ファイルをアクティブタブの下書き添付に追加（クロスタブは添付非対応。decideComposerCapabilities 参照）。
   *  2026-11-30: 下書きのスレッド単位化に伴い、グローバル state ではなく Tab.pendingFiles に書く。
   *  `await` を挟むため、変換中にタブが切り替わっても正しいタブへ入るよう projectId を先に捕まえる
   *  （sessionId まで厳密一致を求めると「切替中に貼った画像が黙って捨てられる」無言のデータ損失に
   *  なるため、v1 は projectId 一致のみで妥協する）。 */
  const addFiles = async (fileList: File[]) => {
    if (!decideComposerCapabilities(activeTab).allowFiles) return;
    const targetProjectId = activeTabId;
    if (!targetProjectId) return;
    const attachments = await Promise.all(fileList.map(fileToAttachment));
    let rejectedCount = 0;
    let reason: 'count' | 'bytes' | undefined;
    setTabs(prev => prev.map(t => {
      if (t.projectId !== targetProjectId) return t;
      const result = appendDraftFiles(t.pendingFiles, attachments);
      rejectedCount = result.rejected.length;
      reason = result.reason;
      return { ...t, pendingFiles: result.files };
    }));
    if (rejectedCount > 0) {
      setAttachNotice(
        reason === 'count'
          ? `添付は1件の下書きにつき最大${DEFAULT_DRAFT_LIMITS.maxFilesPerDraft}枚までです（${rejectedCount}件を追加できませんでした）`
          : `添付の合計サイズが上限を超えるため、${rejectedCount}件を追加できませんでした`
      );
    } else {
      setAttachNotice(null);
    }
    // 画像を貼るのも「このタブを使う」意思表示（プレビュータブの昇格条件）
    promoteTab(targetProjectId);
  };

  const handleSend = () => {
    // 二重送信防止（React の state 更新バッチにより input がクリアされる前に再呼び出しされるのを防止）
    if (sendingRef.current) return;
    const text = input.trim();
    const isCross = isCrossTab(activeTab);
    // クロスタブはファイル添付非対応（decideComposerCapabilities().allowFiles=false で UI 側は
    // 既に添付ボタンを無効化しているが、念のため送信側でも hasFiles を見ない）。
    const hasFiles = !isCross && pendingFiles.length > 0;
    if ((!text && !hasFiles) || !connected) return;
    // Usage 案件必須サイクル: 必須モードで案件が空のスレッドには AI プロンプトを送らない（コマンドは通す）。
    // 入力した文章は消さず、案件欄を赤枠にしてフォーカスを移す。
    // クロスタブ（他人のプロジェクトへの質問）のスレッドは所有者のもので案件を付けられないため止めない。
    const caseGuard = decideCaseGuard({
      required: !isCross && caseState.required && !caseState.unavailable,
      loaded: caseState.loaded,
      caseName: caseState.caseName,
      text,
      hasFiles,
      isCommand: isTraditionalCommand,
    });
    if (caseGuard !== 'ok') {
      setCaseHighlight(true);
      if (caseGuard === 'need-case') caseInputRef.current?.focus();
      return;
    }

    // スレッド宛先バグ根治サイクル（2026-11-30）: 左のハイライト（tab.sessionId）と窓の中身
    // （tab.historySessionId）が食い違っている間は、どちらかを推測して送らず拒否する
    // （誤配送より送信拒否を優先。doc/devlog/2026-11-30_thread_target.md 参照）。
    // クロスタブ（web:cross:ask、専用フレーム）は対象外（sessionId の概念自体が無い）。
    let sendTargetSessionId: string | undefined;
    if (!isCross) {
      const sendTarget = decideSendTarget({
        enabled: isThreadTargetFlagEnabled(),
        tabSessionId: activeTab?.sessionId,
        historySessionId: activeTab?.historySessionId,
        loadingHistory: activeTab?.loadingHistory ?? false,
      });
      if (sendTarget.kind === 'blocked') {
        setAttachNotice(t(sendBlockedMessageKey(sendTarget.reason)));
        // 自己修復: 窓を現在のハイライト先スレッドの最新状態へ合わせ直す
        if (activeTabId && activeTab?.sessionId) {
          loadHistory(activeTabId, activeTab.sessionId, 'replace');
        }
        return;
      }
      sendTargetSessionId = sendTarget.sessionId;
    }

    sendingRef.current = true;
    const sendText = text || pendingFiles.map(f => f.filename).join(', ');

    if (activeTabId) {
      // 送信時は自動スクロールを再有効化（手動スクロール中でも最下部に戻す）
      shouldAutoScrollRef.current = true;
      const userMsg: ChatMessage = {
        id: nextMessageId(),
        role: 'user',
        content: sendText,
        timestamp: new Date(),
        files: hasFiles ? pendingFiles : undefined,
      };
      setTabs(prev => prev.map(t =>
        t.projectId === activeTabId ? { ...t, messages: [...t.messages, userMsg], completed: false, cancel: null } : t
      ));
      // 送信した＝「このタブを使う」の意思表示（プレビュータブの昇格条件②）
      promoteTab(activeTabId);
    }

    playNotificationSound();
    if (isCross && activeTabId) {
      // クロスタブ: web:cross:ask（専用フレーム）で送る。parseCommandWithNLP/executeCommand を
      // 一切通らないため e/k/a/testflight/`//connect` 等は文字列として宛先に渡るだけになる。
      sendCrossAsk(activeTabId, sendText);
    } else {
      sendCommand(sendText, hasFiles ? pendingFiles : undefined, activeTabId || undefined, sendTargetSessionId);
    }
    // inputText/pendingFiles のクリアは1回の setTabs にまとめる（旧実装はグローバル添付 state の
    // クリアと入力欄クリアの2回に分かれていたが、添付がタブ単位になったため統合する）。
    setTabs(prev => prev.map(t =>
      t.projectId === activeTabId ? { ...t, inputText: '', pendingFiles: [] } : t
    ));
    setAttachNotice(null);
    // 次フレームで送信ガードを解除
    requestAnimationFrame(() => { sendingRef.current = false; });
  };

  /**
   * 進捗表示の停止ボタンのクリックハンドラ（2026-09-30、停止手段の発見可能性改善サイクル）。
   * `decideCancelClick()` の判定に従い、1回目のクリックでは送らず「確認」状態に武装するだけ、
   * 確認状態での2回目のクリックで実際に `k` コマンドを送信する。状態は Tab.cancel に保持し、
   * `k` 直後に進捗表示が最大30秒再出現しても「停止要求中」が維持されるようにする（F1 対策）。
   */
  const handleCancelClick = () => {
    if (!activeTabId || !activeTab?.progress) return;
    // クロスタブは停止ボタンを提供しない（他人のマシンへの制御コマンドは exec と同格のレビュー対象。
    // v1 では 15 分タイムアウトで打ち切る設計、decideComposerCapabilities().allowCancel も false）。
    if (!decideComposerCapabilities(activeTab).allowCancel) return;
    const decision = decideCancelClick({
      state: activeTab.cancel ?? null,
      sessionId: activeTab.sessionId,
      nowMs: Date.now(),
      connected,
    });
    if (decision.send) {
      // スレッド宛先バグ根治サイクル（2026-11-30）: handleSend と同じ fail-closed 判定を通す。
      const sendTarget = decideSendTarget({
        enabled: isThreadTargetFlagEnabled(),
        tabSessionId: activeTab.sessionId,
        historySessionId: activeTab.historySessionId,
        loadingHistory: activeTab.loadingHistory,
      });
      if (sendTarget.kind === 'blocked') {
        setAttachNotice(t(sendBlockedMessageKey(sendTarget.reason)));
        return;
      }
      const ok = sendCommand('k', undefined, activeTabId, sendTarget.sessionId);
      if (!ok) return; // WS 断で送れなかった場合は state を進めない
    }
    setTabs(prev => prev.map(t =>
      t.projectId === activeTabId ? { ...t, cancel: decision.next } : t
    ));
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    // Enter 送信ロック（2026-11-21）: ロック中は Enter=改行、送信はボタンか Ctrl/⌘+Enter。IME 変換中は送らない
    const action = decideEnterAction({
      key: e.key, shiftKey: e.shiftKey, ctrlKey: e.ctrlKey, metaKey: e.metaKey,
      isComposing: e.nativeEvent.isComposing, keyCode: e.keyCode,
    }, enterLocked);
    if (action === 'send') {
      e.preventDefault();
      handleSend();
    }
  };

  const handlePaste = async (e: ClipboardEvent<HTMLTextAreaElement>) => {
    const items = e.clipboardData?.items;
    if (!items) return;
    const files: File[] = [];
    for (let i = 0; i < items.length; i++) {
      if (items[i].kind === 'file') {
        const file = items[i].getAsFile();
        if (file) files.push(file);
      }
    }
    if (files.length > 0) {
      e.preventDefault();
      await addFiles(files);
      return;
    }

    // 長文テキストのペースト → ファイル添付に変換（1000文字以上）
    const text = e.clipboardData?.getData('text/plain');
    if (text && text.length >= 1000) {
      e.preventDefault();
      const blob = new Blob([text], { type: 'text/plain' });
      const file = new File([blob], 'pasted-text.txt', { type: 'text/plain' });
      await addFiles([file]);
    }
  };

  const handleFileSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || []);
    if (files.length > 0) await addFiles(files);
    e.target.value = '';
  };

  /** ドラッグオーバー中フラグ（視覚フィードバック用） */
  const [dragOver, setDragOver] = useState(false);
  const dragCounterRef = useRef(0);

  const handleDragEnter = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    dragCounterRef.current++;
    if (e.dataTransfer.types.includes('Files')) setDragOver(true);
  }, []);

  const handleDragLeave = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    dragCounterRef.current--;
    if (dragCounterRef.current === 0) setDragOver(false);
  }, []);

  const handleDragDrop = useCallback(async (e: React.DragEvent) => {
    e.preventDefault();
    dragCounterRef.current = 0;
    setDragOver(false);
    const files = Array.from(e.dataTransfer.files);
    if (files.length > 0) await addFiles(files);
  }, [addFiles]);

  const openTabIds = new Set(tabs.map(t => t.projectId));
  const conversationProjectNameMap = new Map<string, string>();
  for (const machine of machineList) {
    for (const project of machine.projects) {
      conversationProjectNameMap.set(project.id, project.displayName ?? project.name);
    }
  }
  const resolveConversationProjectLabel = (projectId: string, fallbackName: string) => {
    const tab = tabsRef.current.find(t => t.projectId === projectId);
    return tab?.customName || conversationProjectNameMap.get(projectId) || fallbackName;
  };
  const conversationsSlot = (
    <ConversationRail
      items={conversationFeed.items}
      loading={conversationFeed.loading}
      error={conversationFeed.error}
      onRetry={conversationFeed.refetch}
      currentSessionId={activeTab?.sessionId ?? null}
      onSelect={handleConversationSelect}
      resolveProjectLabel={resolveConversationProjectLabel}
    />
  );

  /** 承認待ちの件数（右レールの折りたたみバッジ・スマホの「⋯」メニューのバッジで共用） */
  const pendingApprovalCount = countPendingApprovals(Array.from(toolApprovals.values()));

  /**
   * ヘッダーのトグル（自動承認・Ask無効）。
   * プロジェクト設定サイクル（2026-12-05）で端末/Sandbox/要約（Project 単位）は Agent Settings
   * モーダルへ移設されたため、ここに残るのは Machine 単位の2トグルのみ。
   * 'inline' = PC のヘッダー横並び（従来と同じ DOM）、'menu' = スマホの「⋯」メニュー内の縦並び（行全体がタップ範囲）。
   */
  const renderHeaderToggles = (layout: 'inline' | 'menu') => {
    const items: Array<{ key: string; text: string; title: string; on: boolean; onToggle: () => void }> = [];
    if (activeMachineId && skipPermissionsMap[activeMachineId] !== undefined) {
      // Skip Permissions トグルスイッチ（Agent 単位）
      const on = skipPermissionsMap[activeMachineId];
      items.push({ key: 'skip', text: t('chat.autoApprove'), title: `Skip Permissions: ${on ? 'ON' : 'OFF'}`, on, onToggle: handleToggleSkipPermissions });
    }
    if (activeMachineId && disableAskMap[activeMachineId] !== undefined) {
      // Disable AskUserQuestion トグルスイッチ（Agent 単位）
      const on = disableAskMap[activeMachineId];
      items.push({ key: 'ask', text: t('chat.disableAsk'), title: `Disable Ask: ${on ? 'ON' : 'OFF'}`, on, onToggle: handleToggleDisableAsk });
    }
    return items.map(({ key, text, title, on, onToggle }) => {
      const knob = (
        <div className="relative" onClick={layout === 'inline' ? onToggle : undefined}>
          <div className={`w-8 h-4 rounded-full transition-colors ${on ? 'bg-slate-500' : 'bg-slate-300 dark:bg-slate-600'}`}></div>
          <div className={`absolute left-[2px] top-[2px] bg-white w-3 h-3 rounded-full transition-transform ${on ? 'translate-x-4' : ''}`}></div>
        </div>
      );
      if (layout === 'inline') {
        return (
          <label key={key} className="flex items-center gap-1 cursor-pointer ml-1" title={title}>
            <span className={`text-xs ${on ? 'text-[var(--text-secondary)]' : 'text-[var(--text-faint)]'}`}>{text}</span>
            {knob}
          </label>
        );
      }
      return (
        <button
          key={key}
          type="button"
          onClick={onToggle}
          title={title}
          className="flex items-center justify-between w-full px-3 py-2.5 rounded text-sm text-left text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
        >
          <span>{text}</span>
          {knob}
        </button>
      );
    });
  };

  return (
    <div className={`flex ${resolveChatShellHeightClass(maximized)}`}>
      {/* サイドバー（最大化時は非表示） */}
      {!maximized && (
        <Sidebar
          machineList={machineList}
          openTabIds={openTabIds}
          activeTabId={activeTabId}
          onSelectProject={handleSelectProjectExplicit}
          collapsed={sidebarCollapsed}
          onToggle={() => setSidebarCollapsed(prev => !prev)}
          mode={sidebarMode}
          onChangeMode={setSidebarMode}
          servers={servers}
          activeServerId={activeServerId}
          onSelectServer={handleSelectServer}
          onCreateServer={handleCreateServer}
          onRenameServer={handleRenameServer}
          onDeleteServer={handleDeleteServer}
          onRemoveProject={handleRemoveProjectFromServer}
          onAddProjectToServer={handleAddProjectToServer}
          tabCustomNames={Object.fromEntries(tabs.filter(t => t.customName).map(t => [t.projectId, t.customName!]))}
          onReorderServerProjects={handleReorderServerProjects}
          variant="drawer"
          conversationsSlot={conversationsSlot}
          crossGroups={crossAskGroups}
          onSelectCrossProject={handleSelectCrossProject}
        />
      )}

      {/* チャットエリア（ドロップゾーン） */}
      <div
        className="flex-1 flex flex-col min-w-0 relative"
        onDragEnter={handleDragEnter}
        onDragLeave={handleDragLeave}
        onDragOver={(e) => e.preventDefault()}
        onDrop={handleDragDrop}
      >
        {/* ヘッダー */}
        <div className="flex items-center justify-between gap-2 px-2 md:px-4 py-2 bg-[var(--bg-secondary)] border-b border-[var(--border-color)]">
          <div className="flex items-center gap-2 min-w-0 flex-1 md:flex-none">
            <button
              onClick={() => setSidebarCollapsed(prev => !prev)}
              className="md:hidden text-[var(--text-muted)] hover:text-[var(--text-primary)] p-1 shrink-0"
            >
              <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" strokeWidth="1.5" stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" d="M3.75 6.75h16.5M3.75 12h16.5m-16.5 5.25h16.5" />
              </svg>
            </button>
            {/* スマホ: スレッド一覧ドロワーを開くボタン（PC は一覧の折りたたみストリップから開く） */}
            {activeTab && !isCrossTab(activeTab) && (
              <button
                onClick={() => setMobileThreadOpen(true)}
                className="md:hidden text-[var(--text-muted)] hover:text-[var(--text-primary)] p-1 shrink-0"
                title={t('chat.mobileThreads')}
                aria-label={t('chat.mobileThreads')}
              >
                <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" strokeWidth="1.5" stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M8.625 12a.375.375 0 1 1-.75 0 .375.375 0 0 1 .75 0Zm0 0H8.25m4.125 0a.375.375 0 1 1-.75 0 .375.375 0 0 1 .75 0Zm0 0H12m4.125 0a.375.375 0 1 1-.75 0 .375.375 0 0 1 .75 0Zm0 0h-.375M21 12c0 4.556-4.03 8.25-9 8.25a9.764 9.764 0 0 1-2.555-.337A5.972 5.972 0 0 1 5.41 20.97a5.969 5.969 0 0 1-.474-.065 4.48 4.48 0 0 0 .978-2.025c.09-.457-.133-.901-.467-1.226C3.93 16.178 3 14.189 3 12c0-4.556 4.03-8.25 9-8.25s9 3.694 9 8.25Z" />
                </svg>
              </button>
            )}
            <span className={`w-2 h-2 rounded-full shrink-0 ${connected ? 'bg-green-500' : 'bg-red-500'}`} />
            {(() => {
              // 「マシン名/プロジェクト名」を表示（同名プロジェクトが別マシンにあっても区別できるように）。
              // マシン名が無いタブ（古い保存データ等）は従来どおりプロジェクト名のみ。
              // マシン名は Agent 既定で「ホスト名/OSユーザー名」なので、MachinesPage と同じく '/' より前（ホスト名）だけを使う。
              const machineHost = (activeTab?.machineDisplayName ?? '').split('/')[0];
              const headerLabel = activeTab
                ? `# ${machineHost ? `${machineHost}/` : ''}${activeTab.customName || activeTab.projectName}`
                : connected ? t('chat.connected') : t('chat.disconnected');
              return (
                <span className="text-sm text-[var(--text-muted)] truncate min-w-0 md:max-w-[40vw]" title={headerLabel}>
                  {headerLabel}
                </span>
              );
            })()}
            {/* PC: トグルを横並びで表示（従来どおり）。スマホは右端の「⋯」メニューに入れる */}
            <div className="hidden md:flex items-center gap-2">
              {renderHeaderToggles('inline')}
            </div>
          </div>
          <div className="flex items-center gap-2">
            {/*
              プロジェクト設定サイクル（2026-12-05）: 端末/Sandbox/要約（Project 単位）は常時表示の
              トグルをやめ、Agent Settings モーダル（/machines）の「プロジェクト設定」セクションへ
              移設した。自動承認/Ask無効（Machine 単位、上の renderHeaderToggles の2トグル）は変更していない。
            */}
            {activeMachineId && (
              <button
                onClick={() => navigate(`/machines?settings=${activeMachineId}`)}
                title={t('chat.openAgentSettings')}
                className="text-[var(--text-muted)] hover:text-[var(--text-primary)] p-1"
              >
                <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" strokeWidth="1.5" stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M9.594 3.94c.09-.542.56-.94 1.11-.94h2.593c.55 0 1.02.398 1.11.94l.213 1.281c.063.374.313.686.645.87.074.04.147.083.22.127.324.196.72.257 1.075.124l1.217-.456a1.125 1.125 0 0 1 1.37.49l1.296 2.247a1.125 1.125 0 0 1-.26 1.431l-1.003.827c-.293.24-.438.613-.431.992a6.759 6.759 0 0 1 0 .255c-.007.378.138.75.43.99l1.005.828c.424.35.534.955.26 1.43l-1.298 2.247a1.125 1.125 0 0 1-1.369.491l-1.217-.456c-.355-.133-.75-.072-1.076.124a6.47 6.47 0 0 1-.22.128c-.331.183-.581.495-.644.869l-.213 1.281c-.09.543-.56.94-1.11.94h-2.594c-.55 0-1.019-.398-1.11-.94l-.213-1.281c-.062-.374-.312-.686-.644-.87a6.52 6.52 0 0 1-.22-.127c-.325-.196-.72-.257-1.076-.124l-1.217.456a1.125 1.125 0 0 1-1.369-.49l-1.297-2.247a1.125 1.125 0 0 1 .26-1.431l1.004-.827c.292-.24.437-.613.43-.992a6.932 6.932 0 0 1 0-.255c.007-.378-.138-.75-.43-.99l-1.004-.828a1.125 1.125 0 0 1-.26-1.43l1.297-2.247a1.125 1.125 0 0 1 1.37-.491l1.216.456c.356.133.751.072 1.076-.124.072-.044.146-.087.22-.128.332-.183.582-.495.644-.869l.214-1.28Z" />
                  <path strokeLinecap="round" strokeLinejoin="round" d="M15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z" />
                </svg>
              </button>
            )}
            {/* スマホ: 自動承認・Ask無効のトグルと、承認・Docs・Plan を開く項目をまとめたメニュー */}
            {activeTab && (
              <div className="relative md:hidden">
                <button
                  type="button"
                  onClick={() => setMobileMenuOpen(prev => !prev)}
                  className="relative text-[var(--text-muted)] hover:text-[var(--text-primary)] p-1"
                  title={t('chat.mobileMenu')}
                  aria-label={t('chat.mobileMenu')}
                  aria-expanded={mobileMenuOpen}
                >
                  <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" strokeWidth="1.5" stroke="currentColor">
                    <path strokeLinecap="round" strokeLinejoin="round" d="M6.75 12a.75.75 0 1 1-1.5 0 .75.75 0 0 1 1.5 0ZM12.75 12a.75.75 0 1 1-1.5 0 .75.75 0 0 1 1.5 0ZM18.75 12a.75.75 0 1 1-1.5 0 .75.75 0 0 1 1.5 0Z" />
                  </svg>
                  {pendingApprovalCount > 0 && (
                    <span className="absolute -top-0.5 -right-0.5 min-w-[1rem] h-4 px-1 rounded-full bg-red-500 text-white text-[10px] leading-4 text-center">
                      {pendingApprovalCount}
                    </span>
                  )}
                </button>
                {mobileMenuOpen && (
                  <>
                    <div className="fixed inset-0 z-30" onClick={() => setMobileMenuOpen(false)} />
                    <div className="absolute right-0 top-full mt-1 z-40 w-60 max-w-[calc(100vw-1rem)] rounded-lg border border-[var(--border-color)] bg-[var(--bg-secondary)] shadow-lg p-1 flex flex-col">
                      {renderHeaderToggles('menu')}
                      {isAnyDocPanelTabEnabled(docPanelSettings) && (
                        <button
                          type="button"
                          onClick={() => { setMobileMenuOpen(false); setMobileDocOpen(true); }}
                          className="flex items-center justify-between w-full px-3 py-2.5 rounded text-sm text-left text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                        >
                          <span>{t('chat.mobileDocPanel')}</span>
                          {pendingApprovalCount > 0 && (
                            <span className="min-w-[1.25rem] h-5 px-1.5 rounded-full bg-red-500 text-white text-xs leading-5 text-center">
                              {pendingApprovalCount}
                            </span>
                          )}
                        </button>
                      )}
                    </div>
                  </>
                )}
              </div>
            )}
          </div>
        </div>

        {/* 再起動耐性サイクル（2026-11-25）: サーバー再起動予告バナー。再接続が成立したら消える。 */}
        {serverRestarting && (
          <div className="px-4 py-1.5 bg-amber-100 dark:bg-amber-900/40 text-amber-800 dark:text-amber-200 text-xs text-center border-b border-[var(--border-color)]">
            {t('chat.serverRestarting')}
          </div>
        )}

        {/* タブバー */}
        <TabBar
          tabs={visibleTabs}
          activeTabId={activeTabId}
          onSelectTab={handleSelectProject}
          onCloseTab={handleCloseTab}
          onCloseTabs={handleCloseTabs}
          onTogglePin={handleTogglePin}
          onReorder={handleReorderTabs}
          onDoubleClickTab={() => setMaximized(prev => !prev)}
          onRenameTab={handleRenameTab}
        />

        {/* スレッド管理 サイクル3: TabBar 下に flex 行を挿入し ThreadList を左に配置（単独ステップ）。
            クロスタブ（購読/借用プロジェクトの質問専用タブ）は会話が 1 本固定でスレッド切替の
            概念が無いため ThreadPane/ThreadList ごと非表示にする（`/api/threads?projectId=` は
            他人のプロジェクトに対して所有者チェックで 404 になるため、呼んでも無意味）。 */}
        <div className="flex-1 flex min-h-0">
          {!isCrossTab(activeTab) && !isMobile && (
            <ThreadPane collapsed={threadPanelCollapsed}>
              <ThreadList
                projectId={activeTab?.projectId}
                currentSessionId={activeTab?.sessionId ?? null}
                displayedSessionId={activeTab?.historySessionId ?? null}
                onSwitchStart={(sessionId) => { pendingSwitchSessionIdRef.current = sessionId; }}
                onSelect={handleThreadSelect}
                onCreate={handleThreadCreate}
                refreshToken={threadRefreshToken}
                collapsed={threadPanelCollapsed}
                onToggleCollapse={toggleThreadPanelCollapsed}
              />
            </ThreadPane>
          )}
          {/* スマホ: スレッド一覧は本文の横に並べず、左から出るドロワーにする（ヘッダーの吹き出しアイコンで開く）。
              PC の折りたたみ状態（threadPanelCollapsed・localStorage）は触らない。選択・新規作成で自動的に閉じる */}
          {!isCrossTab(activeTab) && isMobile && mobileThreadOpen && (
            <>
              <div className="fixed inset-0 bg-black/50 z-40" onClick={() => setMobileThreadOpen(false)} />
              <div className="fixed left-0 top-0 bottom-0 z-50 flex shadow-xl">
                <ThreadList
                  projectId={activeTab?.projectId}
                  currentSessionId={activeTab?.sessionId ?? null}
                  onSelect={(r) => { setMobileThreadOpen(false); handleThreadSelect(r); }}
                  onCreate={(r) => { setMobileThreadOpen(false); handleThreadCreate(r); }}
                  refreshToken={threadRefreshToken}
                  collapsed={false}
                  onToggleCollapse={() => setMobileThreadOpen(false)}
                />
              </div>
            </>
          )}
          <div className="flex-1 flex flex-col min-w-0">
            {/* クロスタブの常時バナー */}
            {isCrossTab(activeTab) && activeTab?.crossMeta && (
              <div className="px-4 py-1.5 text-xs text-[var(--text-muted)] bg-[var(--bg-secondary)] border-b border-[var(--border-color)] flex items-center justify-between gap-2">
                <span>{buildCrossTabBanner(activeTab.crossMeta.ownerLabel)}</span>
                {buildCrossMemoryLabel(activeCrossMemory) && (
                  <span className="whitespace-nowrap">{buildCrossMemoryLabel(activeCrossMemory)}</span>
                )}
                {decideComposerCapabilities(activeTab).allowMemoryReset && activeCrossMemory?.remembers && (
                  <button
                    type="button"
                    onClick={handleCrossMemoryReset}
                    className="whitespace-nowrap underline hover:no-underline text-[var(--text-muted)]"
                  >
                    新しい会話を始める
                  </button>
                )}
              </div>
            )}
            {/* メッセージエリア */}
            <div
              ref={messagesContainerRef}
              className="flex-1 overflow-y-auto px-2 py-3 md:px-4 md:py-4"
              onScroll={handleScroll}
            >
              {/* 履歴読み込み中インジケーター */}
              {activeTab?.loadingHistory && (
                <div className="flex justify-center py-2 mb-2">
                  <span className="text-xs text-[var(--text-faint)] animate-pulse">{t('chat.historyLoading')}</span>
                </div>
              )}
              {!activeTab && (
                <div className="flex items-center justify-center h-full">
                  <div className="text-center text-[var(--text-faint)]">
                    <p className="text-lg mb-2 text-[var(--text-muted)]">DevRelay Chat</p>
                    <p className="text-sm">
                      {machineList.length > 0
                        ? t('chat.chooseProject')
                        : t('chat.showAgents')}
                    </p>
                    <p className="text-xs mt-1">
                      {t('chat.keyboardHint')}
                    </p>
                  </div>
                </div>
              )}
              {activeTab && activeTab.messages.length === 0 && !activeTab.progress && !activeTab.loadingHistory && (
                <div className="flex items-center justify-center h-full">
                  <div className="text-center text-[var(--text-faint)]">
                    <p className="text-sm">
                      <span className="text-[var(--text-muted)] font-semibold"># {activeTab.customName || activeTab.projectName}</span> に接続中
                    </p>
                    <p className="text-xs mt-1">
                      {t('chat.sendMessage')}
                    </p>
                  </div>
                </div>
              )}
              {activeTab?.messages.map((msg, idx) => {
                // 会話の区切り可視化: クロスタブの履歴にのみ `generation` が付く（通常スレッドは
                // 常に undefined のため shouldShowGenerationDivider が常に false を返す＝無害）。
                const prevGeneration = idx > 0 ? activeTab.messages[idx - 1].generation : undefined;
                const showGenerationDivider = shouldShowGenerationDivider(prevGeneration, msg.generation);
                return (
                  <Fragment key={msg.id}>
                    {showGenerationDivider && (
                      <div className="flex items-center gap-2 my-3 text-xs text-[var(--text-faint)]">
                        <div className="flex-1 border-t border-[var(--border-color)]" />
                        <span>── ここから新しい会話 ──</span>
                        <div className="flex-1 border-t border-[var(--border-color)]" />
                      </div>
                    )}
                    <MessageRow
                      message={msg}
                      userName={chatDisplay.userName}
                      userColor={chatDisplay.userColor}
                      userAvatar={chatDisplay.userAvatar}
                      aiName={chatDisplay.aiName}
                      aiColor={chatDisplay.aiColor}
                      aiAvatar={chatDisplay.aiAvatar}
                      onImageClick={setLightboxImage}
                    />
                  </Fragment>
                );
              })}
              {/* ツール承認カード / 質問カード（アクティブタブの projectId に一致するもののみ表示） */}
              {Array.from(toolApprovals.values())
                .filter(a => !a.projectId || a.projectId === activeTabId || a.originProjectId === activeTabId)
                .map(approval => (
                  approval.isQuestion ? (
                    <QuestionCard
                      key={approval.requestId}
                      approval={approval}
                      onRespond={handleToolApprovalRespond}
                    />
                  ) : (
                    <ToolApprovalCard
                      key={approval.requestId}
                      approval={approval}
                      onRespond={handleToolApprovalRespond}
                    />
                  )
                ))}
              {activeTab?.progress && (
                <ProgressIndicator
                  key={activeTab.sessionId ?? 'none'}
                  output={activeTab.progress.output}
                  elapsed={activeTab.progress.elapsed}
                  aiName={chatDisplay.aiName}
                  aiColor={chatDisplay.aiColor}
                  aiAvatar={chatDisplay.aiAvatar}
                  cancel={activeTab.cancel ?? null}
                  sessionId={activeTab.sessionId}
                  connected={connected}
                  onCancelClick={handleCancelClick}
                />
              )}
              <div ref={messagesEndRef} />
            </div>

            {/* 添付の上限超過案内（無音で捨てない） */}
            {attachNotice && (
              <p className="px-4 pt-2 text-xs text-red-400 bg-[var(--bg-secondary)]">{attachNotice}</p>
            )}

            {/* 添付プレビュー */}
            <AttachmentPreview
              files={pendingFiles}
              onRemove={(i) => {
                const targetProjectId = activeTabId;
                if (!targetProjectId) return;
                setTabs(prev => prev.map(t =>
                  t.projectId === targetProjectId ? { ...t, pendingFiles: removeDraftFile(t.pendingFiles, i) } : t
                ));
              }}
              onImageClick={setLightboxImage}
            />

            {/* 入力エリア */}
            <div className="px-2 pt-2 md:px-4 md:pt-3 safe-bottom bg-[var(--bg-secondary)] border-t border-[var(--border-color)]">
              <input ref={fileInputRef} type="file" multiple className="hidden" onChange={handleFileSelect} />
              {activeTab && !isCrossTab(activeTab) && (
                <CaseTagBar state={caseState} onSave={saveCase} highlight={caseHighlight} inputRef={caseInputRef} disabled={!connected} />
              )}
              <div className="flex gap-1.5 md:gap-2 items-end">
                <button
                  onClick={() => fileInputRef.current?.click()}
                  disabled={!connected || !activeTab || !decideComposerCapabilities(activeTab).allowFiles}
                  className="p-1.5 md:p-2 shrink-0 text-[var(--text-muted)] hover:text-[var(--text-primary)] disabled:opacity-50 transition-colors"
                  title={t('chat.attachFile')}
                >
                  <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" strokeWidth="1.5" stroke="currentColor">
                    <path strokeLinecap="round" strokeLinejoin="round" d="m18.375 12.739-7.693 7.693a4.5 4.5 0 0 1-6.364-6.364l10.94-10.94A3 3 0 1 1 19.5 7.372L8.552 18.32m.009-.01-.01.01m5.699-9.941-7.81 7.81a1.5 1.5 0 0 0 2.112 2.13" />
                  </svg>
                </button>
                <textarea
                  ref={inputRef}
                  value={input}
                  onChange={(e) => setInput(e.target.value)}
                  onKeyDown={handleKeyDown}
                  onPaste={handlePaste}
                  placeholder={pickComposerPlaceholder({
                    hasActiveTab: !!activeTab,
                    connected,
                    enterLocked,
                    mobile: isMobile,
                    labels: {
                      selectProject: t('chat.selectProject'),
                      connecting: t('chat.connecting'),
                      enterMessage: t('chat.enterMessage'),
                      enterLock: t('chat.enterLockPlaceholder'),
                      mobileShort: t('chat.mobilePlaceholder'),
                    },
                  })}
                  disabled={!connected || !activeTab}
                  rows={1}
                  className="flex-1 min-w-0 bg-[var(--input-bg)] text-[var(--text-primary)] rounded-lg px-3 md:px-4 py-2 resize-none focus:outline-none focus:ring-2 focus:ring-blue-500 disabled:opacity-50 placeholder-[var(--text-faint)]"
                  style={{ minHeight: '40px', maxHeight: '120px' }}
                  onInput={(e) => {
                    const target = e.target as HTMLTextAreaElement;
                    target.style.height = '40px';
                    target.style.height = `${Math.min(target.scrollHeight, 120)}px`;
                  }}
                />
                <EnterLockToggle locked={enterLocked} onToggle={toggleEnterLock} compact={isMobile} />
                <button
                  onClick={handleSend}
                  disabled={!connected || !activeTab || (!input.trim() && pendingFiles.length === 0)}
                  title={t('chat.send')}
                  aria-label={t('chat.send')}
                  className="shrink-0 px-3 md:px-4 py-2 max-md:h-10 bg-[var(--accent-blue)] text-white rounded-lg hover:bg-[var(--accent-blue-hover)] disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
                >
                  {/* スマホは幅を取らない紙飛行機アイコン、PC は従来どおり文字 */}
                  <svg className="w-5 h-5 md:hidden" fill="none" viewBox="0 0 24 24" strokeWidth="1.8" stroke="currentColor" aria-hidden="true">
                    <path strokeLinecap="round" strokeLinejoin="round" d="M6 12 3.269 3.125A59.769 59.769 0 0 1 21.485 12 59.768 59.768 0 0 1 3.27 20.875L5.999 12Zm0 0h7.5" />
                  </svg>
                  <span className="hidden md:inline">{t('chat.send')}</span>
                </button>
              </div>
            </div>
          </div>
        </div>

        {/* ドラッグ中オーバーレイ */}
        {dragOver && (
          <div className="absolute inset-0 z-10 bg-[var(--accent-blue)]/10 border-2 border-dashed border-[var(--accent-blue)] rounded-lg flex items-center justify-center pointer-events-none">
            <div className="bg-[var(--bg-secondary)] rounded-lg px-6 py-4 shadow-lg border border-[var(--border-color)]">
              <p className="text-sm text-[var(--text-primary)] font-semibold">ファイルをドロップして添付</p>
            </div>
          </div>
        )}
      </div>

      {/* 右レール（Servers/Agents + DocPanel の縦積み、最大化時は非表示）。
          Servers は docPanelSettings（ユーザーが OFF にできる設定）に結合しないため常に渡す。
          DocPanel 側は有効タブが1つも無い場合のみ null（レール自体は Servers のために残す） */}
      {!maximized && (
        <RightRail
          collapsed={railCollapsed}
          onToggle={toggleRailCollapsed}
          pendingApprovalCount={pendingApprovalCount}
          serversSlot={
            <Sidebar
              machineList={machineList}
              openTabIds={openTabIds}
              activeTabId={activeTabId}
              onSelectProject={handleSelectProjectExplicit}
              collapsed={false}
              onToggle={() => {}}
              mode={sidebarMode}
              onChangeMode={setSidebarMode}
              servers={servers}
              activeServerId={activeServerId}
              onSelectServer={handleSelectServer}
              onCreateServer={handleCreateServer}
              onRenameServer={handleRenameServer}
              onDeleteServer={handleDeleteServer}
              onRemoveProject={handleRemoveProjectFromServer}
              onAddProjectToServer={handleAddProjectToServer}
              tabCustomNames={Object.fromEntries(tabs.filter(t => t.customName).map(t => [t.projectId, t.customName!]))}
              onReorderServerProjects={handleReorderServerProjects}
              variant="rail"
              conversationsSlot={conversationsSlot}
              crossGroups={crossAskGroups}
              onSelectCrossProject={handleSelectCrossProject}
              headerAction={
                <button
                  onClick={toggleRailCollapsed}
                  title={t('rail.collapse')}
                  className="text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                >
                  <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" strokeWidth="2" stroke="currentColor">
                    <path strokeLinecap="round" strokeLinejoin="round" d="M9 6l6 6-6 6" />
                  </svg>
                </button>
              }
            />
          }
          docPanelSlot={
            isAnyDocPanelTabEnabled(docPanelSettings) ? (
              <DocPanel
                machineId={activeMachineId}
                machineDisplayName={activeTab?.machineDisplayName ?? ''}
                projectId={activeTab?.projectId ?? null}
                approvalHistory={approvalHistory}
                tabSettings={docPanelSettings}
              />
            ) : null
          }
        />
      )}

      {/* スマホ: 承認・Docs・Plan（右レール下段の DocPanel）を全画面シートで表示。
          右レールは 768px 未満で出ず、DocPanel は 1024px 未満で出ないため、スマホからはここでしか見られない */}
      {isMobile && mobileDocOpen && isAnyDocPanelTabEnabled(docPanelSettings) && (
        <div className="fixed inset-0 z-50 flex flex-col bg-[var(--bg-base)]">
          <div className="flex items-center justify-between px-3 py-2 border-b border-[var(--border-color)] bg-[var(--bg-secondary)]">
            <span className="text-sm font-semibold text-[var(--text-primary)]">{t('chat.mobileDocPanel')}</span>
            <button
              type="button"
              onClick={() => setMobileDocOpen(false)}
              className="text-[var(--text-muted)] hover:text-[var(--text-primary)] p-1"
              title={t('chat.mobileClose')}
              aria-label={t('chat.mobileClose')}
            >
              <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" strokeWidth="2" stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" d="M6 18 18 6M6 6l12 12" />
              </svg>
            </button>
          </div>
          <div className="flex-1 min-h-0 flex flex-col safe-bottom">
            <DocPanel
              machineId={activeMachineId}
              machineDisplayName={activeTab?.machineDisplayName ?? ''}
              projectId={activeTab?.projectId ?? null}
              approvalHistory={approvalHistory}
              tabSettings={docPanelSettings}
            />
          </div>
        </div>
      )}

      {/* 画像ライトボックス */}
      {lightboxImage && (
        <ImageLightbox src={lightboxImage} onClose={() => setLightboxImage(null)} />
      )}
    </div>
  );
}
