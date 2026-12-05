import { useEffect, useMemo, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useLanguage } from '../contexts/LanguageContext';
import { portal as portalApi } from '../lib/api';
import {
  findNewsNeighbors,
  mergeNoticesIntoNews,
  normalizePortalNews,
  portalNewsPagePath,
  type PortalNewsItem,
} from '../lib/portal-rules';
import { MarkdownBody } from '../components/MarkdownBody';
import { NewsEmojiTile, NewsMeta, PortalHeader, usePortalConfig } from './PortalPage';

/**
 * ポータルの更新情報 詳細ページ（/portal/news/:id、ログイン不要）— 2026-11-25。
 * 一覧は 1 行の見出しだけにし、使い方などの詳しい説明はここで読ませる。
 * データは一覧と同じ `GET /api/portal/news`（+ portal.json のお知らせ）を使い、id で引く。
 */
export function PortalNewsPage() {
  const { t } = useLanguage();
  const { id = '' } = useParams<{ id: string }>();
  const config = usePortalConfig();
  const [news, setNews] = useState<PortalNewsItem[] | null>(null);

  useEffect(() => {
    let alive = true;
    portalApi
      .news()
      .then((r) => alive && setNews(normalizePortalNews(r)))
      .catch(() => alive && setNews([]));
    return () => {
      alive = false;
    };
  }, []);

  const all = useMemo(() => mergeNoticesIntoNews(config.notices, news ?? []), [config.notices, news]);
  const found = news ? findNewsNeighbors(all, id) : null;

  useEffect(() => {
    window.scrollTo(0, 0);
  }, [id]);

  return (
    <div className="min-h-screen bg-[var(--bg-base)] text-[var(--text-primary)]">
      <PortalHeader title={config.title} back />

      <div className="max-w-3xl mx-auto px-3 sm:px-5 py-6">
        {!news ? (
          <p className="text-sm text-[var(--text-muted)]">{t('portal.newsLoading')}</p>
        ) : !found ? (
          <div className="rounded-xl border border-[var(--border-color)] bg-[var(--bg-secondary)] px-6 py-8 text-center space-y-3">
            <p className="text-sm text-[var(--text-muted)]">{t('portal.newsNotFound')}</p>
            <Link to="/portal" className="text-sm text-[var(--text-link)] hover:underline">
              {t('portal.newsBackToList')}
            </Link>
          </div>
        ) : (
          <>
            <article className="rounded-2xl border border-[var(--border-color)] bg-[var(--bg-secondary)] overflow-hidden">
              <header className="px-6 sm:px-8 pt-7 pb-5 bg-gradient-to-br from-sky-500/10 via-emerald-500/5 to-amber-500/10 border-b border-[var(--border-color)]">
                <div className="flex items-start gap-4">
                  <NewsEmojiTile item={found.item} size="xl" />
                  <div className="min-w-0 flex-1">
                    <NewsMeta item={found.item} />
                    <h1 className="mt-2 text-2xl font-bold leading-snug tracking-tight break-words">{found.item.title}</h1>
                    {found.item.summary && <p className="mt-2 text-[var(--text-secondary)]">{found.item.summary}</p>}
                  </div>
                </div>
              </header>
              <div className="px-6 sm:px-8 py-6 leading-7">
                {found.item.body ? <MarkdownBody text={found.item.body} /> : null}
                {found.item.link && (
                  <p className="mt-6">
                    <a
                      href={found.item.link}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-block px-4 py-2 rounded-lg bg-[var(--accent-blue)] hover:bg-[var(--accent-blue-hover)] text-white text-sm font-semibold"
                    >
                      {t('portal.newsOpenLink')} ↗
                    </a>
                  </p>
                )}
              </div>
            </article>

            <nav className="mt-5 grid grid-cols-2 gap-3 text-sm">
              <div>
                {found.newer && <NeighborLink item={found.newer} label={t('portal.newsNewer')} />}
              </div>
              <div className="text-right">
                {found.older && <NeighborLink item={found.older} label={t('portal.newsOlder')} align="right" />}
              </div>
            </nav>
            <p className="mt-6 text-center">
              <Link to="/portal" className="text-sm text-[var(--text-link)] hover:underline">
                {t('portal.newsBackToList')}
              </Link>
            </p>
          </>
        )}
      </div>
    </div>
  );
}

function NeighborLink({ item, label, align }: { item: PortalNewsItem; label: string; align?: 'right' }) {
  return (
    <Link
      to={portalNewsPagePath(item.id)}
      className={`block rounded-xl border border-[var(--border-color)] bg-[var(--bg-secondary)] hover:bg-[var(--bg-hover)] px-4 py-3 ${
        align === 'right' ? 'text-right' : ''
      }`}
    >
      <span className="block text-xs text-[var(--text-muted)]">{label}</span>
      <span className="block font-medium truncate">
        {item.emoji ? `${item.emoji} ` : ''}
        {item.title}
      </span>
    </Link>
  );
}
