import { apiUrl } from '../lib/base';
import { useState, useEffect, useCallback } from 'react';
import { useLanguage } from '../contexts/LanguageContext';
import { getToken } from '../lib/api';

/** プロジェクト別の未処理会話数 */
interface ProjectCount {
  projectName: string;
  count: number;
}

/** レポート一覧アイテム */
interface ReportItem {
  id: string;
  projectName: string;
  title: string;
  status: 'generating' | 'completed' | 'failed';
  error: string | null;
  createdAt: string;
  entryCount: number;
}

/** API リクエスト用ヘルパー */
function getAuthHeaders(): HeadersInit {
  const token = getToken();
  return {
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json',
  };
}

export function DevReportsPage() {
  const { locale, t } = useLanguage();
  const [projects, setProjects] = useState<ProjectCount[]>([]);
  const [reports, setReports] = useState<ReportItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [generating, setGenerating] = useState<Set<string>>(new Set());
  const [error, setError] = useState<string | null>(null);

  /** データ取得 */
  const fetchData = useCallback(async () => {
    try {
      const headers = getAuthHeaders();
      const [projRes, repRes] = await Promise.all([
        fetch(apiUrl('/dev-reports/projects'), { headers }),
        fetch(apiUrl('/dev-reports'), { headers }),
      ]);

      if (projRes.ok) {
        const projData = await projRes.json();
        setProjects(projData.projects);
      }
      if (repRes.ok) {
        const repData = await repRes.json();
        setReports(repData.reports);
      }
    } catch {
      setError(t('reports.failedToLoad'));
    } finally {
      setLoading(false);
    }
  }, [t]);

  useEffect(() => {
    fetchData();
  }, [fetchData]);

  /** 生成中のレポートをポーリング（5秒間隔） */
  useEffect(() => {
    const generatingReports = reports.filter((r) => r.status === 'generating');
    if (generatingReports.length === 0) return;

    const interval = setInterval(() => {
      fetchData();
    }, 5000);

    return () => clearInterval(interval);
  }, [reports, fetchData]);

  /** レポート生成を開始 */
  const handleCreate = async (projectName: string) => {
    setGenerating((prev) => new Set([...prev, projectName]));
    setError(null);

    try {
      const res = await fetch(apiUrl('/dev-reports'), {
        method: 'POST',
        headers: getAuthHeaders(),
        body: JSON.stringify({ projectName }),
      });

      if (!res.ok) {
        const data = await res.json();
        setError(data.error || t('reports.failedToStart'));
        return;
      }

      // データを再取得してリストに反映
      await fetchData();
    } catch {
      setError(t('reports.failedToStart'));
    } finally {
      setGenerating((prev) => {
        const next = new Set(prev);
        next.delete(projectName);
        return next;
      });
    }
  };

  /** レポートを削除 */
  const handleDelete = async (reportId: string) => {
    if (!confirm(t('reports.confirmDelete'))) return;

    try {
      const res = await fetch(apiUrl(`/dev-reports/${reportId}`), {
        method: 'DELETE',
        headers: getAuthHeaders(),
      });

      if (res.ok) {
        await fetchData();
      }
    } catch {
      setError(t('reports.failedToDelete'));
    }
  };

  /** ZIP ダウンロード */
  const handleDownload = async (reportId: string) => {
    const token = getToken();
    window.open(apiUrl(`/dev-reports/${reportId}/download?token=${token}`), '_blank');
  };

  /** 日時フォーマット */
  const formatDate = (iso: string) => {
    const d = new Date(iso);
    return d.toLocaleDateString(locale, {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    });
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center h-64">
        <div className="text-[var(--text-muted)]">{t('common.loading')}</div>
      </div>
    );
  }

  return (
    <div>
      <h1 className="text-2xl font-bold text-[var(--text-primary)] mb-6">{t('reports.title')}</h1>

      {error && (
        <div className="bg-[var(--bg-danger)] border border-[var(--border-danger)] rounded-lg p-4 mb-6">
          <p className="text-[var(--text-danger)] text-sm">{error}</p>
        </div>
      )}

      {/* プロジェクトカード */}
      <div className="mb-8">
        <h2 className="text-lg font-semibold text-[var(--text-secondary)] mb-4">Projects</h2>
        {projects.length === 0 ? (
          <p className="text-[var(--text-faint)] text-sm">{t('reports.noConversations')}</p>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            {projects.map((proj) => (
              <div
                key={proj.projectName}
                className="bg-[var(--bg-secondary)] border border-[var(--border-color)] rounded-lg p-4"
              >
                <h3 className="text-[var(--text-primary)] font-medium mb-2 truncate" title={proj.projectName}>
                  {proj.projectName}
                </h3>
                <p className="text-[var(--text-muted)] text-sm mb-3">
                  Unprocessed: <span className="text-yellow-400 font-medium">{proj.count}</span> conversations
                </p>
                <button
                  onClick={() => handleCreate(proj.projectName)}
                  disabled={proj.count === 0 || generating.has(proj.projectName)}
                  className={`w-full px-4 py-2 rounded-md text-sm font-medium transition-colors ${
                    proj.count === 0
                      ? 'bg-[var(--bg-tertiary)] text-[var(--text-faint)] cursor-not-allowed'
                      : generating.has(proj.projectName)
                        ? 'bg-[var(--accent-blue-hover)] text-[var(--text-link)] cursor-wait'
                        : 'bg-[var(--accent-blue)] hover:bg-[var(--accent-blue-hover)] text-white'
                  }`}
                >
                  {generating.has(proj.projectName) ? 'Starting...' : 'Create Report'}
                </button>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* レポート一覧 */}
      <div>
        <h2 className="text-lg font-semibold text-[var(--text-secondary)] mb-4">Reports</h2>
        {reports.length === 0 ? (
          <p className="text-[var(--text-faint)] text-sm">No reports yet. Create one from the project cards above.</p>
        ) : (
          <div className="space-y-3">
            {reports.map((report) => (
              <div
                key={report.id}
                className="bg-[var(--bg-secondary)] border border-[var(--border-color)] rounded-lg p-4"
              >
                <div className="flex items-start justify-between gap-4">
                  <div className="min-w-0 flex-1">
                    <h3 className="text-[var(--text-primary)] font-medium truncate" title={report.title}>
                      {report.title}
                    </h3>
                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 mt-1 text-sm text-[var(--text-muted)]">
                      <span className="text-[var(--text-faint)]">{report.projectName}</span>
                      <span>{formatDate(report.createdAt)}</span>
                      <span>{report.entryCount} conversations</span>
                      {report.status === 'generating' && (
                        <span className="text-yellow-400 flex items-center gap-1">
                          <svg className="animate-spin h-3 w-3" viewBox="0 0 24 24">
                            <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" fill="none" />
                            <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
                          </svg>
                          Generating...
                        </span>
                      )}
                      {report.status === 'completed' && (
                        <span className="text-[var(--text-success)]">Completed</span>
                      )}
                      {report.status === 'failed' && (
                        <span className="text-[var(--text-danger)]" title={report.error || ''}>
                          Failed
                        </span>
                      )}
                    </div>
                    {report.status === 'failed' && report.error && (
                      <p className="text-[var(--text-danger)] text-xs mt-1 truncate" title={report.error}>
                        {report.error}
                      </p>
                    )}
                  </div>

                  <div className="flex items-center gap-2 flex-shrink-0">
                    {report.status === 'completed' && (
                      <button
                        onClick={() => handleDownload(report.id)}
                        className="px-3 py-1.5 bg-green-700 hover:bg-green-600 text-white text-sm rounded-md transition-colors"
                      >
                        Download ZIP
                      </button>
                    )}
                    <button
                      onClick={() => handleDelete(report.id)}
                      className="px-3 py-1.5 bg-[var(--bg-tertiary)] hover:bg-red-700 text-[var(--text-secondary)] hover:text-white text-sm rounded-md transition-colors"
                    >
                      Delete
                    </button>
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
