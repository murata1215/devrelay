import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useLanguage } from '../contexts/LanguageContext';
import { portal as portalApi } from '../lib/api';
import { storageKey } from '../lib/base';
import { hasUnseenPortalNews, normalizePortalNews, PORTAL_NEWS_SEEN_KEY } from '../lib/portal-rules';

/** 公開パスごとの既読の保存名 */
const SEEN_KEY = storageKey(PORTAL_NEWS_SEEN_KEY);

/** 既読にする（ポータルを開いたとき・✨ を押したとき）。最新記事の id を覚える */
export function markPortalNewsSeen(latestId: string | null | undefined) {
  if (!latestId) return;
  try {
    localStorage.setItem(SEEN_KEY, latestId);
  } catch {
    /* プライベートモード等は無視 */
  }
}

function readSeen(): string | null {
  try {
    return localStorage.getItem(SEEN_KEY);
  } catch {
    return null;
  }
}

/**
 * ヘッダー右の ✨ ボタン（2026-11-25）。押すとポータルへ。
 * まだ見ていない新着（7 日以内）の更新情報があれば赤い点を付ける。ニュースはページ読み込みごとに 1 回だけ取る。
 * 既読管理はブラウザの localStorage のみ（サーバー変更なし）。取得失敗時は点を出さないだけ。
 */
export function PortalNewsButton() {
  const { t } = useLanguage();
  const [latestId, setLatestId] = useState<string | null>(null);
  const [unseen, setUnseen] = useState(false);

  useEffect(() => {
    let alive = true;
    portalApi
      .news()
      .then((r) => {
        if (!alive) return;
        const items = normalizePortalNews(r);
        setLatestId(items[0]?.id ?? null);
        setUnseen(hasUnseenPortalNews(items, readSeen(), new Date()));
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);

  const title = unseen ? t('nav.portalNewsUnseen') : t('nav.toPortal');
  return (
    <Link
      to="/portal"
      onClick={() => {
        markPortalNewsSeen(latestId);
        setUnseen(false);
      }}
      title={title}
      aria-label={title}
      className="relative p-1.5 rounded-md text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-tertiary)] transition-colors"
    >
      {/* きらめき（sparkles） */}
      <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" strokeWidth="1.5" stroke="currentColor" aria-hidden="true">
        <path
          strokeLinecap="round"
          strokeLinejoin="round"
          d="M9.813 15.904 9 18.75l-.813-2.846a4.5 4.5 0 0 0-3.09-3.09L2.25 12l2.846-.813a4.5 4.5 0 0 0 3.09-3.09L9 5.25l.813 2.846a4.5 4.5 0 0 0 3.09 3.09L15.75 12l-2.846.813a4.5 4.5 0 0 0-3.09 3.09ZM18.259 8.715 18 9.75l-.259-1.035a3.375 3.375 0 0 0-2.455-2.456L14.25 6l1.036-.259a3.375 3.375 0 0 0 2.455-2.456L18 2.25l.259 1.035a3.375 3.375 0 0 0 2.456 2.456L21.75 6l-1.035.259a3.375 3.375 0 0 0-2.456 2.456ZM16.894 20.567 16.5 21.75l-.394-1.183a2.25 2.25 0 0 0-1.423-1.423L13.5 18.75l1.183-.394a2.25 2.25 0 0 0 1.423-1.423l.394-1.183.394 1.183a2.25 2.25 0 0 0 1.423 1.423l1.183.394-1.183.394a2.25 2.25 0 0 0-1.423 1.423Z"
        />
      </svg>
      {unseen && (
        <span className="absolute top-0.5 right-0.5 flex h-2.5 w-2.5" aria-hidden="true">
          <span className="absolute inline-flex h-full w-full rounded-full bg-rose-400 opacity-75 animate-ping" />
          <span className="relative inline-flex h-2.5 w-2.5 rounded-full bg-rose-500" />
        </span>
      )}
    </Link>
  );
}
