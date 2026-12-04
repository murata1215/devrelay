import { useState, useEffect, useRef, useCallback, type MouseEvent } from 'react';
import { threads as threadsApi, sessions as sessionsApi, backlog as backlogApi, type ThreadSummary, type ThreadSwitchResult, type ThreadCreateResult } from '../lib/api';
import { getTabId } from '../lib/tab-id';
import { sortThreadsDesc, deriveThreadLabel, isDefaultThread, isQuestionThread, isCancelledThread, applyThreadRename, upsertThread, resolveCreateTargetProjectId } from '../lib/thread-list-rules';
import { decideThreadRowAction, decideThreadCreateButton } from './lite/lite-shell-rules';
import { useLanguage } from '../contexts/LanguageContext';
import { ThreadStateBadge } from './ThreadStateBadge';

type ThreadOriginFilter = 'interactive' | 'mcp';

/**
 * スレッド管理 サイクル3（WebUI）: プロジェクト内（または `projectId` 省略時はユーザーの全プロジェクト
 * 横断、Lite シェル v2 用）のスレッド一覧パネル。
 *
 * API 呼び出し（一覧取得・新規作成・切替・改名）はすべて本コンポーネントが持つ（ホスト側 `ChatPage` に
 * 分岐を散らさない）。全 API 呼び出しは try/catch で握り、例外を親へ伝播させない
 * （一覧取得が失敗してもチャット本体は壊さない）。
 */

type KnownStatus = { name: string; color: string; summary: string; at: string };

/**
 * Backlog 連携: 最後に分かった課題の状態（課題キー → 状態）。
 * DevRelay サーバーの控えを読むだけで Backlog には問い合わせない（一覧表示のたびに外部 API を叩かないため）。
 * 一覧の再取得（refreshToken）・画面に戻ったとき・1 分ごと（表示中のみ）に読み直す。未設定・無効なら空。
 */
function useKnownBacklogStatuses(refreshToken: unknown): Record<string, KnownStatus> {
  const [statuses, setStatuses] = useState<Record<string, KnownStatus>>({});
  useEffect(() => {
    let alive = true;
    const load = () => {
      backlogApi
        .getKnownStatuses()
        .then((r) => alive && setStatuses(r.statuses ?? {}))
        .catch(() => {});
    };
    load();
    const onFocus = () => load();
    window.addEventListener('focus', onFocus);
    const t = setInterval(() => {
      if (document.visibilityState === 'visible') load();
    }, 60_000);
    return () => {
      alive = false;
      window.removeEventListener('focus', onFocus);
      clearInterval(t);
    };
  }, [refreshToken]);
  return statuses;
}

/** 背景色に対して読みやすい文字色 */
function textOnColor(hex: string): string {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex);
  if (!m) return '#fff';
  const n = parseInt(m[1], 16);
  const r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
  return (r * 299 + g * 587 + b * 114) / 1000 > 150 ? '#222' : '#fff';
}

/** 相対時刻表示（`Intl.RelativeTimeFormat` を使用。純モジュール `thread-list-rules.ts` には
 * i18n 補間の都合で置けないため、このコンポーネント内だけの非純関数として保持する）。
 * `ConversationRail.tsx`（会話履歴レール）でも同じ表示形式を使うため export する
 * （実装を複製しない。`ThreadList` のロジック自体は無変更）。 */
export function formatRelativeTime(iso: string, locale: 'en-US' | 'ja-JP', justNowLabel: string): string {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return '';
  const diffSec = Math.round((Date.now() - ms) / 1000);
  if (diffSec < 60) return justNowLabel;
  const units: Array<[Intl.RelativeTimeFormatUnit, number]> = [
    ['year', 60 * 60 * 24 * 365],
    ['month', 60 * 60 * 24 * 30],
    ['day', 60 * 60 * 24],
    ['hour', 60 * 60],
    ['minute', 60],
  ];
  const rtf = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' });
  for (const [unit, secInUnit] of units) {
    if (diffSec >= secInUnit) {
      return rtf.format(-Math.floor(diffSec / secInUnit), unit);
    }
  }
  return justNowLabel;
}

/** 「(無題)」大量発生の根治 サイクルB: `deriveThreadLabel()` が `kind:'fallback'`（title 無し・
 * ラベルの材料になるメッセージも無し）を返したときの表示文字列を「プロジェクト名 + 日時」で
 * 合成する。`thread-list-rules.ts` は i18n・`Intl` 補間の都合で置けないため、`formatRelativeTime`
 * と同じ理由でこのコンポーネント内だけの非純関数として保持する。 */
function formatFallbackLabel(projectName: string, iso: string, locale: 'en-US' | 'ja-JP'): string {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return projectName;
  const formatted = new Intl.DateTimeFormat(locale, { dateStyle: 'short', timeStyle: 'short' }).format(new Date(ms));
  return `${projectName} ${formatted}`;
}

export interface ThreadListProps {
  /** 省略時はユーザーの全スレッド（Lite シェル v2 用）。v1（ChatPage内）はタブの projectId を渡す */
  projectId?: string;
  /**
   * Lite シェル用: 一覧は `projectId` 省略時と同じ横断表示のまま、「＋新規」の作成先だけを指定する。
   * `projectId` が指定されている場合はそちらが優先される（`resolveCreateTargetProjectId` で導出）。
   */
  createProjectId?: string;
  /** ハイライト対象の現在スレッド */
  currentSessionId: string | null;
  /** switch 成功後に呼ばれる */
  onSelect: (r: ThreadSwitchResult) => void;
  /** 新規作成成功後に呼ばれる */
  onCreate?: (r: ThreadCreateResult) => void;
  /** これが変化したら一覧を再取得する（session_info 受信時等） */
  refreshToken?: number;
  collapsed?: boolean;
  onToggleCollapse?: () => void;
  /**
   * Lite シェル L2 用（B1）: true のとき行クリック・「＋新規」・改名がサーバー操作
   * （`switchThread`/`create`/`rename` の POST/PATCH）を一切発行しなくなる。
   * 判定は `decideThreadRowAction()` に集約する（未指定時は従来どおり false = 全て有効）。
   */
  readOnly?: boolean;
  /** `readOnly` のとき、行クリックで呼ばれる（サーバー switch の代わり）。ローカル state 更新専用 */
  onLocalSelect?: (item: ThreadSummary) => void;
  /**
   * F3: `item.projectName` はサーバー側で `project.name`（`displayName` ではない）。
   * 指定するとプロジェクトバッジの表示に使う（Lite シェルの横断一覧用）。未指定時は従来どおり
   * `item.projectName` をそのまま表示する。
   */
  resolveProjectLabel?: (projectId: string, fallbackName: string) => string;
  /**
   * Lite シェル L4 B4: 指定時、「＋新規」ボタンは classic の `handleCreate`（`getTabId()` 由来の
   * tabId を使う）の代わりにこの関数を呼ぶ（Lite は自前の tabId で作成する必要があるため、
   * tabId 絶対規則を守るには呼び出し元が作成を行う必要がある）。指定すると `readOnly` は
   * 「＋新規」ボタンの disabled 判定に限り無視され、`createInFlight` が使われる
   * （`decideThreadCreateButton()` 参照）。未指定時は従来どおり（classic の非退行）。
   */
  onRequestCreate?: (projectId: string) => void;
  /** `onRequestCreate` 使用時の作成中フラグ（呼び出し側が管理。classic の内部 `creating` の代わり） */
  createInFlight?: boolean;
  /**
   * スレッド宛先バグ根治サイクル（2026-11-30）: いまチャット窓が実際に表示しているスレッド
   * （`Tab.historySessionId` 等）。`currentSessionId`（ハイライト）と食い違っている行をクリックした
   * ときだけ再同期を許す（`decideThreadRowAction` 参照）。未指定なら従来どおりの判定
   * （`/lite` の `readOnly` 経路は渡さないため挙動は不変）。
   */
  displayedSessionId?: string | null;
  /**
   * スレッド宛先バグ根治サイクル（2026-11-30）: サーバー switch を開始した瞬間（REST 応答を
   * 待つ前）に呼ばれる。`web:session_info` が REST 応答より先に届くレースに対し、呼び出し側が
   * 「ユーザー起点の切替である」と判定できるようにする（session-info-rules.ts の
   * pendingSwitchSessionId）。未指定なら何もしない（後方互換）。
   */
  onSwitchStart?: (sessionId: string) => void;
}

export function ThreadList({ projectId, createProjectId, currentSessionId, onSelect, onCreate, refreshToken, collapsed, onToggleCollapse, readOnly = false, onLocalSelect, resolveProjectLabel, onRequestCreate, createInFlight = false, displayedSessionId, onSwitchStart }: ThreadListProps) {
  /** 「＋新規」の作成先。`projectId` が無ければ `createProjectId` にフォールバックする（Lite シェル用）。
   * 一覧取得（横断表示かどうか）は生の `projectId` のまま判定するため、ここでは分けて扱う。 */
  const createTargetProjectId = resolveCreateTargetProjectId(projectId, createProjectId);
  const { t, locale } = useLanguage();
  // Backlog 連携: 案件が課題キーのスレッドに、最後に分かった状態を出す（DevRelay の控えを読むだけ。Backlog には問い合わせない）
  const knownStatuses = useKnownBacklogStatuses(refreshToken);
  const [items, setItems] = useState<ThreadSummary[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(false);
  const [creating, setCreating] = useState(false);
  const [switchingId, setSwitchingId] = useState<string | null>(null);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState('');
  /** 通常スレッドと MCP 経由スレッドをプロジェクト内で切り替える。 */
  const [originFilter, setOriginFilter] = useState<ThreadOriginFilter>('interactive');
  const renameInputRef = useRef<HTMLInputElement>(null);
  /** stale closure 防止（並行フェッチ時に古い projectId の結果を捨てる） */
  const requestSeqRef = useRef(0);

  /** スレッド一覧を取得する（失敗しても例外を投げない） */
  const fetchThreads = useCallback(async () => {
    const seq = ++requestSeqRef.current;
    setLoading(true);
    setError(false);
    try {
      const { threads } = await threadsApi.list(projectId, undefined, originFilter);
      if (requestSeqRef.current !== seq) return; // stale response
      setItems(sortThreadsDesc(threads));
    } catch {
      if (requestSeqRef.current !== seq) return;
      setError(true);
    } finally {
      if (requestSeqRef.current === seq) setLoading(false);
    }
  }, [projectId, originFilter]);

  useEffect(() => {
    fetchThreads();
  }, [fetchThreads, refreshToken]);

  useEffect(() => {
    if (renamingId) renameInputRef.current?.focus();
  }, [renamingId]);

  /** 新規スレッド作成（readOnly のときは発火しない。B1） */
  const handleCreate = useCallback(async () => {
    if (!createTargetProjectId || creating || readOnly) return;
    setCreating(true);
    try {
      const tabId = getTabId();
      const result = await threadsApi.create({ projectId: createTargetProjectId, tabId });
      setItems((prev) => upsertThread(prev, {
        sessionId: result.sessionId,
        title: result.title,
        projectId: result.projectId,
        projectName: result.projectName,
        machineName: '',
        machineOnline: true,
        aiTool: '',
        origin: 'interactive',
        status: 'active',
        lastActiveAt: new Date().toISOString(),
        firstUserMessage: null,
        messageCount: 0,
        isScoped: true,
      }));
      onCreate?.(result);
      fetchThreads();
    } catch {
      // 一覧を壊さない。ChatPage 側に例外を伝播させない。
    } finally {
      setCreating(false);
    }
  }, [createTargetProjectId, creating, readOnly, onCreate, fetchThreads]);

  /** L4 B4: 「＋新規」ボタンのクリック先を決める。`onRequestCreate` が指定されていればそちらを呼ぶ
   * （Lite: 自前の tabId で作成する必要があるため）。未指定なら従来どおり `handleCreate`。 */
  const handleCreateClick = useCallback(() => {
    if (!createTargetProjectId) return;
    if (onRequestCreate) {
      onRequestCreate(createTargetProjectId);
      return;
    }
    handleCreate();
  }, [createTargetProjectId, onRequestCreate, handleCreate]);

  /** `disabled`/ラベルの決定を `decideThreadCreateButton()` に一本化する（B4: classic の
   * 既存挙動 `!createTargetProjectId || creating || readOnly` を真理値表テストで不変に固定済み）。 */
  const createButtonState = decideThreadCreateButton({
    createTargetProjectId: createTargetProjectId ?? null,
    creating,
    readOnly,
    hasRequestCreate: Boolean(onRequestCreate),
    createInFlight,
  });

  /**
   * スレッド行クリック時の行動を決める。B1: `readOnly` のときは `decideThreadRowAction()` が
   * 'server-switch' を返さないことで、`sessionsApi.switchThread()`（POST）に絶対に到達しない
   * （この分岐自体を type-level に固定するのではなく decideThreadRowAction の結果分岐に一本化する）。
   */
  const handleSelect = useCallback(async (item: ThreadSummary) => {
    const action = decideThreadRowAction({
      sessionId: item.sessionId,
      currentSessionId,
      displayedSessionId,
      readOnly,
      switching: switchingId !== null,
    });
    if (action.kind === 'noop') return;
    if (action.kind === 'local-select') {
      onLocalSelect?.(item);
      return;
    }
    setSwitchingId(item.sessionId);
    onSwitchStart?.(item.sessionId);
    try {
      const tabId = getTabId();
      const result = await sessionsApi.switchThread(item.sessionId, tabId);
      onSelect(result);
    } catch {
      // 失敗時は何もしない（切替前の状態を維持）
    } finally {
      setSwitchingId(null);
    }
  }, [currentSessionId, displayedSessionId, switchingId, readOnly, onLocalSelect, onSelect, onSwitchStart]);

  /** 改名開始 */
  const startRename = useCallback((e: MouseEvent, sessionId: string, currentTitle: string | null) => {
    e.stopPropagation();
    setRenamingId(sessionId);
    setRenameValue(currentTitle ?? '');
  }, []);

  /** 改名確定 */
  const commitRename = useCallback(async (sessionId: string) => {
    const title = renameValue.trim();
    setRenamingId(null);
    if (!title) return;
    const prevItems = items;
    setItems((prev) => applyThreadRename(prev, sessionId, title));
    try {
      await sessionsApi.rename(sessionId, title);
    } catch {
      setItems(prevItems); // ロールバック
    }
  }, [renameValue, items]);

  if (collapsed) {
    return (
      <div className="hidden md:flex flex-col items-center w-8 shrink-0 border-r border-[var(--border-color)] bg-[var(--bg-secondary)] pt-2">
        <button
          onClick={onToggleCollapse}
          title={t('thread.expand')}
          className="text-[var(--text-muted)] hover:text-[var(--text-primary)] p-1"
        >
          <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" strokeWidth="1.5" stroke="currentColor">
            <path strokeLinecap="round" strokeLinejoin="round" d="M9 6l6 6-6 6" />
          </svg>
        </button>
      </div>
    );
  }

  return (
    <div className="w-56 h-full shrink-0 border-r border-[var(--border-color)] bg-[var(--bg-secondary)] flex flex-col z-[35] md:z-auto">
      <div className="flex items-center justify-between px-3 py-2 border-b border-[var(--border-color)]">
        <div className="flex items-center gap-1 min-w-0">
          <button
            onClick={() => setOriginFilter('interactive')}
            className={`text-xs font-semibold px-1 py-0.5 rounded ${originFilter === 'interactive' ? 'bg-[var(--bg-selected)] text-[var(--text-primary)]' : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'}`}
          >{t('thread.panelTitle')}</button>
          <button
            onClick={() => setOriginFilter('mcp')}
            className={`text-xs font-semibold px-1 py-0.5 rounded ${originFilter === 'mcp' ? 'bg-[var(--bg-selected)] text-[var(--text-primary)]' : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'}`}
          >MCP</button>
        </div>
        <div className="flex items-center gap-1">
          {originFilter === 'interactive' && (
            <button
              onClick={handleCreateClick}
              disabled={createButtonState.disabled}
              className="text-xs px-2 py-1 rounded text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-50"
            >
              {createButtonState.label === 'creating' ? t('thread.creating') : t('thread.new')}
            </button>
          )}
          {onToggleCollapse && (
            <button onClick={onToggleCollapse} title={t('thread.collapse')} className="text-[var(--text-muted)] hover:text-[var(--text-primary)] p-1">
              <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" strokeWidth="1.5" stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" d="M15 6l-6 6 6 6" />
              </svg>
            </button>
          )}
        </div>
      </div>

      <div className="flex-1 overflow-y-auto">
        {loading && items.length === 0 && (
          <div className="px-3 py-4 text-xs text-[var(--text-faint)] text-center">{t('common.loading')}</div>
        )}
        {error && (
          <div className="px-3 py-4 text-xs text-center">
            <div className="text-[var(--text-faint)] mb-1">{t('thread.loadFailed')}</div>
            <button onClick={fetchThreads} className="text-[var(--text-muted)] hover:text-[var(--text-primary)] underline">
              {t('thread.retry')}
            </button>
          </div>
        )}
        {!loading && !error && items.length === 0 && (
          <div className="px-3 py-4 text-xs text-[var(--text-faint)] text-center">{t('thread.empty')}</div>
        )}
        {items.map((item) => {
          const label = deriveThreadLabel(item);
          // 「(無題)」大量発生の根治 サイクルB: fallback（title 無し・材料になるメッセージも無し）を
          // 「プロジェクト名 + 日時」に変更（従来は `t('thread.untitled')` 固定文字列だった）。
          const displayText = label.kind === 'fallback'
            ? formatFallbackLabel(item.projectName, item.lastActiveAt, locale)
            : label.text;
          const isActive = item.sessionId === currentSessionId;
          const isRenaming = renamingId === item.sessionId;
          return (
            <div
              key={item.sessionId}
              onClick={() => !isRenaming && handleSelect(item)}
              className={`
                group px-3 py-2 border-b border-[var(--border-color)] cursor-pointer
                ${isActive ? 'bg-[var(--bg-selected)]' : 'hover:bg-[var(--bg-hover)]'}
                ${switchingId === item.sessionId ? 'opacity-60' : ''}
              `}
            >
              <div className="flex items-center justify-between gap-1">
                {isRenaming ? (
                  <input
                    ref={renameInputRef}
                    value={renameValue}
                    onChange={(e) => setRenameValue(e.target.value)}
                    onClick={(e) => e.stopPropagation()}
                    onBlur={() => commitRename(item.sessionId)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') { e.preventDefault(); commitRename(item.sessionId); }
                      if (e.key === 'Escape') { e.preventDefault(); setRenamingId(null); }
                    }}
                    placeholder={t('thread.renamePlaceholder')}
                    className="flex-1 text-xs bg-[var(--bg-primary)] border border-[var(--border-color)] rounded px-1 py-0.5 text-[var(--text-primary)] min-w-0"
                  />
                ) : (
                  <span
                    className={`text-xs truncate flex-1 ${isActive ? 'font-semibold text-[var(--text-primary)]' : 'text-[var(--text-secondary)]'}`}
                    title={label.kind === 'autoTitle' ? t('thread.autoTitleHint') : undefined}
                  >
                    {label.kind === 'autoTitle' && <span className="mr-0.5 opacity-60" aria-hidden="true">✨</span>}
                    {displayText}
                  </span>
                )}
                {!isRenaming && !readOnly && (
                  <button
                    onClick={(e) => startRename(e, item.sessionId, item.title ?? item.autoTitle ?? null)}
                    title={t('thread.rename')}
                    className="opacity-0 group-hover:opacity-100 text-[var(--text-faint)] hover:text-[var(--text-primary)] shrink-0"
                  >
                    <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" strokeWidth="1.5" stroke="currentColor">
                      <path strokeLinecap="round" strokeLinejoin="round" d="M16.862 4.487l1.687-1.688a1.875 1.875 0 112.652 2.652L10.582 16.07a4.5 4.5 0 01-1.897 1.13L6 18l.8-2.685a4.5 4.5 0 011.13-1.897l8.932-8.931z" />
                    </svg>
                  </button>
                )}
              </div>
              <div className="flex items-center gap-1.5 mt-1">
                {isDefaultThread(item) && (
                  <span className="text-[10px] px-1 rounded bg-[var(--bg-hover)] text-[var(--text-faint)]">{t('thread.default')}</span>
                )}
                {isQuestionThread(item) && (
                  <span className="text-[10px] px-1 rounded bg-[var(--bg-hover)] text-[var(--text-faint)]">{t('thread.question')}</span>
                )}
                {isCancelledThread(item) && (
                  <span className="text-[10px] px-1 rounded bg-[var(--bg-hover)] text-[var(--text-faint)]">{t('thread.cancelled')}</span>
                )}
                <ThreadStateBadge item={item} />
                {item.usageCase && (
                  // Usage 案件必須サイクル: スレッドの案件（コスト集計用）
                  <span className="text-[10px] px-1 rounded bg-sky-500/15 text-sky-600 truncate max-w-[8rem]" title={`案件: ${item.usageCase}`}>
                    🏷 {item.usageCase}
                  </span>
                )}
                {item.usageCase && knownStatuses[item.usageCase] && (() => {
                  const s = knownStatuses[item.usageCase];
                  const at = new Date(s.at).toLocaleString('ja-JP', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
                  return (
                    <span
                      className="text-[10px] px-1.5 rounded-full whitespace-nowrap"
                      style={{ backgroundColor: s.color, color: textOnColor(s.color) }}
                      title={`${s.summary}（${at} 時点の Backlog の状態）`}
                    >
                      {s.name}
                    </span>
                  );
                })()}
                {!projectId && (
                  <span className="text-[10px] px-1 rounded bg-[var(--bg-hover)] text-[var(--text-faint)] truncate">
                    {resolveProjectLabel ? resolveProjectLabel(item.projectId, item.projectName) : item.projectName}
                  </span>
                )}
                <span className="text-[10px] text-[var(--text-faint)] ml-auto shrink-0">
                  {formatRelativeTime(item.lastActiveAt, locale, t('thread.timeJustNow'))}
                </span>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
