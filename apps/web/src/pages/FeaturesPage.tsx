/**
 * 機能一覧（システム管理者限定）。全機能と利用状況を見て、残す/やめる/保留を記録する。
 * 記録するだけで、機能の動作は変わらない。
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { features as featuresApi, type FeatureDecision, type FeatureDecisionValue, type FeatureRow } from '../lib/api';

const DECISIONS: { value: FeatureDecisionValue; label: string; active: string }[] = [
  { value: 'keep', label: '残す', active: 'bg-green-600 text-white border-green-600' },
  { value: 'drop', label: 'やめる', active: 'bg-red-600 text-white border-red-600' },
  { value: 'hold', label: '保留', active: 'bg-yellow-600 text-white border-yellow-600' },
];

type DecisionFilter = 'all' | 'undecided' | FeatureDecisionValue;

const INPUT_CLASS = 'bg-[var(--bg-base)] border border-[var(--border-color)] rounded px-2 py-1 text-sm text-[var(--text-primary)]';

/** 利用状況の列 */
function UsageCell({ row, windowDays }: { row: FeatureRow; windowDays: number }) {
  if (row.usageError) return <span className="text-[var(--text-faint)]">取得失敗</span>;
  const u = row.usage;
  if (!u) return <span className="text-[var(--text-faint)]">記録なし</span>;
  return (
    <div>
      <div className="text-[var(--text-primary)]">
        {u.recent === null ? `現在 ${u.total.toLocaleString()}` : `${windowDays}日 ${u.recent.toLocaleString()} 件`}
      </div>
      <div className="text-xs text-[var(--text-muted)]">{u.label}</div>
      {u.recent !== null && (
        <div className="text-xs text-[var(--text-faint)]">
          累計 {u.total.toLocaleString()}
          {u.lastAt && ` / 最終 ${new Date(u.lastAt).toLocaleDateString('ja-JP')}`}
        </div>
      )}
    </div>
  );
}

/** 使う場所の列 */
function SurfaceCell({ row }: { row: FeatureRow }) {
  const lines: [string, string | undefined][] = [
    ['画面', row.screens?.join(' ')],
    ['コマンド', row.commandLabel],
    ['MCP', row.mcpTools?.join(', ')],
    ['スキル', row.skills?.join(', ')],
  ];
  return (
    <div className="text-xs space-y-0.5 break-all">
      {lines.filter(([, v]) => v).map(([k, v]) => (
        <div key={k}>
          <span className="text-[var(--text-faint)]">{k}: </span>
          <span className="text-[var(--text-secondary)]">{v}</span>
        </div>
      ))}
    </div>
  );
}

/** 関連設定の列（数が多いので折りたたむ） */
function SettingsCell({ row }: { row: FeatureRow }) {
  const names = [...(row.env ?? []), ...(row.settingKeys ?? [])];
  if (names.length === 0) return <span className="text-[var(--text-faint)]">—</span>;
  return (
    <details className="text-xs">
      <summary className="cursor-pointer text-[var(--text-secondary)]">{names.length} 個</summary>
      <ul className="mt-1 space-y-0.5 break-all text-[var(--text-muted)]">
        {names.map((n) => <li key={n}>{n}</li>)}
      </ul>
    </details>
  );
}

export function FeaturesPage() {
  const [rows, setRows] = useState<FeatureRow[]>([]);
  const [decisions, setDecisions] = useState<Record<string, FeatureDecision>>({});
  const [windowDays, setWindowDays] = useState(30);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [category, setCategory] = useState('all');
  const [filter, setFilter] = useState<DecisionFilter>('all');
  const [query, setQuery] = useState('');
  const [copyText, setCopyText] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    featuresApi.list()
      .then((res) => {
        setRows(res.features);
        setDecisions(res.decisions);
        setWindowDays(res.windowDays);
      })
      .catch((e: Error) => setError(e.message))
      .finally(() => setLoading(false));
  }, []);

  const save = useCallback(async (id: string, patch: { decision?: FeatureDecisionValue | null; memo?: string }) => {
    setError('');
    try {
      const { decision } = await featuresApi.saveDecision(id, patch);
      setDecisions((prev) => {
        const next = { ...prev };
        if (decision) next[id] = decision;
        else delete next[id];
        return next;
      });
    } catch (e) {
      setError(`保存できませんでした: ${(e as Error).message}`);
    }
  }, []);

  const categories = useMemo(() => [...new Set(rows.map((r) => r.category))], [rows]);

  const visible = rows.filter((r) => {
    const d = decisions[r.id]?.decision ?? null;
    if (category !== 'all' && r.category !== category) return false;
    if (filter === 'undecided' && d !== null) return false;
    if (filter !== 'all' && filter !== 'undecided' && d !== filter) return false;
    if (query) {
      const hay = [r.name, r.description, r.commandLabel, ...(r.env ?? []), ...(r.settingKeys ?? []), ...(r.screens ?? [])]
        .join(' ').toLowerCase();
      if (!hay.includes(query.toLowerCase())) return false;
    }
    return true;
  });

  const count = (value: FeatureDecisionValue) => rows.filter((r) => decisions[r.id]?.decision === value).length;
  const undecided = rows.length - count('keep') - count('drop') - count('hold');

  /** 判断またはメモのある機能を、チャットに貼れる形にまとめる */
  const copySummary = async () => {
    const section = (title: string, value: FeatureDecisionValue | null) => {
      const lines = rows
        .filter((r) => decisions[r.id] && decisions[r.id].decision === value)
        .map((r) => `- ${r.name}（${r.id}）${decisions[r.id].memo ? `: ${decisions[r.id].memo}` : ''}`);
      return lines.length ? `## ${title}\n${lines.join('\n')}\n` : '';
    };
    const text = [
      '# 機能の棚卸し結果',
      section('やめる', 'drop'),
      section('保留', 'hold'),
      section('残す', 'keep'),
      section('未定（メモあり）', null),
      `未定は ${undecided} 件`,
    ].filter(Boolean).join('\n');
    setCopyText(text);
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
    } catch {
      setCopied(false); // クリップボードが使えない環境では下の欄から手でコピーする
    }
  };

  if (loading) return <div className="text-[var(--text-muted)]">読み込み中...</div>;

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-2xl font-bold text-[var(--text-primary)]">機能一覧</h1>
        <p className="text-sm text-[var(--text-muted)]">
          判断は記録されるだけで、機能は止まりません。件数は全ユーザーの合算です。
        </p>
      </div>
      {error && <div className="text-sm text-[var(--text-danger)]">{error}</div>}
      <div className="flex flex-wrap items-center gap-2">
        <select aria-label="分類" className={INPUT_CLASS} value={category} onChange={(e) => setCategory(e.target.value)}>
          <option value="all">すべての分類</option>
          {categories.map((c) => <option key={c} value={c}>{c}</option>)}
        </select>
        <select aria-label="判断" className={INPUT_CLASS} value={filter} onChange={(e) => setFilter(e.target.value as DecisionFilter)}>
          <option value="all">すべての判断</option>
          <option value="undecided">未定（{undecided}）</option>
          {DECISIONS.map((d) => <option key={d.value} value={d.value}>{d.label}（{count(d.value)}）</option>)}
        </select>
        <input aria-label="検索" className={INPUT_CLASS} placeholder="検索" value={query} onChange={(e) => setQuery(e.target.value)} />
        <span className="text-sm text-[var(--text-muted)]">{visible.length} / {rows.length} 件</span>
        <button type="button" onClick={copySummary} className="ml-auto px-3 py-1 rounded text-sm bg-[var(--accent-blue)] text-white">
          判断結果をコピー
        </button>
      </div>
      {copyText !== null && (
        <div className="space-y-1">
          <div className="flex items-center gap-2 text-xs text-[var(--text-muted)]">
            <span>{copied ? 'コピーしました' : '下の欄を選択してコピーしてください'}</span>
            <button type="button" className="underline" onClick={() => setCopyText(null)}>閉じる</button>
          </div>
          <textarea readOnly aria-label="判断結果" className={`${INPUT_CLASS} w-full h-40`} value={copyText} onFocus={(e) => e.target.select()} />
        </div>
      )}
      <div className="overflow-x-auto bg-[var(--bg-secondary)] rounded-lg">
        <table className="w-full min-w-[960px] text-sm">
          <thead>
            <tr className="text-left text-xs text-[var(--text-muted)] border-b border-[var(--border-color)]">
              <th className="p-3 w-[24%]">機能</th>
              <th className="p-3 w-[20%]">使う場所</th>
              <th className="p-3 w-[17%]">利用状況</th>
              <th className="p-3 w-[9%]">状態</th>
              <th className="p-3 w-[10%]">関連設定</th>
              <th className="p-3 w-[20%]">判断</th>
            </tr>
          </thead>
          <tbody>
            {visible.map((row) => {
              const current = decisions[row.id];
              return (
                <tr key={row.id} className="align-top border-b border-[var(--border-color)]">
                  <td className="p-3">
                    <div className="text-xs text-[var(--text-faint)]">{row.category}</div>
                    <div className="font-medium text-[var(--text-primary)]">{row.name}</div>
                    <div className="text-xs text-[var(--text-muted)]">{row.description}</div>
                  </td>
                  <td className="p-3"><SurfaceCell row={row} /></td>
                  <td className="p-3"><UsageCell row={row} windowDays={windowDays} /></td>
                  <td className="p-3">
                    <div className={row.state.status === 'off' ? 'text-[var(--text-faint)]' : 'text-[var(--text-primary)]'}>
                      {row.state.status === 'on' ? 'ON' : row.state.status === 'off' ? 'OFF' : '常時'}
                    </div>
                    {row.state.note && <div className="text-xs text-[var(--text-muted)]">{row.state.note}</div>}
                  </td>
                  <td className="p-3"><SettingsCell row={row} /></td>
                  <td className="p-3 space-y-2">
                    <div className="flex gap-1">
                      {DECISIONS.map((d) => {
                        const selected = current?.decision === d.value;
                        return (
                          <button
                            key={d.value}
                            type="button"
                            aria-pressed={selected}
                            onClick={() => save(row.id, { decision: selected ? null : d.value })}
                            className={`px-2 py-1 rounded border text-xs whitespace-nowrap ${selected ? d.active : 'border-[var(--border-color)] text-[var(--text-secondary)]'}`}
                          >
                            {d.label}
                          </button>
                        );
                      })}
                    </div>
                    <input
                      aria-label={`${row.name}のメモ`}
                      className={`${INPUT_CLASS} w-full`}
                      placeholder="メモ"
                      maxLength={500}
                      defaultValue={current?.memo ?? ''}
                      onBlur={(e) => {
                        if (e.target.value.trim() !== (current?.memo ?? '')) save(row.id, { memo: e.target.value });
                      }}
                    />
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
