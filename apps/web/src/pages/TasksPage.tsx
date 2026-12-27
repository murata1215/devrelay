/**
 * タスク（定期実行）の画面。自分のタスクの登録・編集・停止・今すぐ実行・実行履歴。
 * サーバーが無効（DEVRELAY_TASKS OFF・未対応）のときはトップへ戻す。
 */
import { useCallback, useEffect, useState } from 'react';
import { Navigate } from 'react-router-dom';
import {
  tasks as tasksApi,
  sessions as sessionsApi,
  type ScheduledTaskItem,
  type ScheduledTaskRunItem,
  type ScheduledTaskForm,
  type TaskTargetOption,
} from '../lib/api';
import { parseAllowedToolLines, splitTasksByAttention, taskOutcomeLabel } from '../lib/task-rules';
import { MarkdownBody } from '../components/MarkdownBody';

const INPUT_CLASS = 'w-full bg-[var(--bg-base)] border border-[var(--border-color)] rounded px-2 py-1 text-sm text-[var(--text-primary)]';
const BUTTON_CLASS = 'px-3 py-1 text-sm rounded border border-[var(--border-color)] text-[var(--text-primary)] hover:bg-[var(--bg-base)] disabled:opacity-50';
const CARD_CLASS = 'border border-[var(--border-color)] rounded-lg p-3';

const EMPTY_FORM: ScheduledTaskForm = {
  name: '', description: '', prompt: '', cron: '5 9 * * *', timezone: 'Asia/Tokyo',
  projectId: '', allowedTools: [], graceMinutes: 180, timeoutMinutes: 30,
};

function formatTime(value: string | null, timezone: string): string {
  return value ? new Date(value).toLocaleString('ja-JP', { timeZone: timezone }) : '—';
}

const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** 登録・編集フォーム */
function TaskForm({ task, onSaved, onCancel }: {
  task: ScheduledTaskItem | null;
  onSaved: (saved: ScheduledTaskItem) => void;
  onCancel: () => void;
}) {
  const [form, setForm] = useState<ScheduledTaskForm>(task ?? EMPTY_FORM);
  const [toolText, setToolText] = useState((task?.allowedTools ?? []).join('\n'));
  const [targets, setTargets] = useState<TaskTargetOption[]>([]);
  const [preview, setPreview] = useState<{ next: string[] } | { error: string } | null>(null);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const set = <K extends keyof ScheduledTaskForm>(key: K, value: ScheduledTaskForm[K]) =>
    setForm((f) => ({ ...f, [key]: value }));

  useEffect(() => {
    tasksApi.targets().then((r) => setTargets(r.targets)).catch((e) => setError(errorText(e)));
  }, []);

  useEffect(() => {
    let stale = false;
    const timer = setTimeout(() => {
      tasksApi.preview(form.cron, form.timezone)
        .then((r) => { if (!stale) setPreview(r); })
        .catch((e) => { if (!stale) setPreview({ error: errorText(e) }); });
    }, 300);
    return () => { stale = true; clearTimeout(timer); };
  }, [form.cron, form.timezone]);

  const submit = async () => {
    setSaving(true);
    setError('');
    try {
      const body: ScheduledTaskForm = {
        name: form.name, description: form.description, prompt: form.prompt, cron: form.cron,
        timezone: form.timezone, projectId: form.projectId, allowedTools: parseAllowedToolLines(toolText),
        graceMinutes: form.graceMinutes, timeoutMinutes: form.timeoutMinutes,
      };
      const res = task ? await tasksApi.update(task.id, body) : await tasksApi.create(body);
      onSaved(res.task);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className={`${CARD_CLASS} space-y-3`}>
      <label className="block text-sm">名前
        <input className={INPUT_CLASS} value={form.name} onChange={(e) => set('name', e.target.value)} />
      </label>
      <label className="block text-sm">説明（任意）
        <input className={INPUT_CLASS} value={form.description} onChange={(e) => set('description', e.target.value)} />
      </label>
      <label className="block text-sm">指示文（結果行の指定はサーバーが足します）
        <textarea className={INPUT_CLASS} rows={5} value={form.prompt} onChange={(e) => set('prompt', e.target.value)} />
      </label>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="block text-sm">スケジュール（分 時 日 月 曜日）
          <input className={`${INPUT_CLASS} font-mono`} value={form.cron} onChange={(e) => set('cron', e.target.value)} />
        </label>
        <label className="block text-sm">タイムゾーン
          <input className={INPUT_CLASS} value={form.timezone} onChange={(e) => set('timezone', e.target.value)} />
        </label>
      </div>
      {preview && (
        <div className="text-xs text-[var(--text-muted)]">
          {'error' in preview
            ? <span className="text-red-500">{preview.error}</span>
            : <>次回の予定: {preview.next.map((d) => formatTime(d, form.timezone)).join(' / ')}</>}
        </div>
      )}
      <label className="block text-sm">実行先
        <select className={INPUT_CLASS} value={form.projectId} onChange={(e) => set('projectId', e.target.value)}>
          <option value="">選んでください</option>
          {targets.map((t) => (
            <option key={t.projectId} value={t.projectId} disabled={!t.selectable && t.projectId !== task?.projectId}>
              {t.label}{t.reason ? `（${t.reason}）` : ''}
            </option>
          ))}
        </select>
      </label>
      <label className="block text-sm">許可ツール（1 行 1 件。指定が無ければすべて拒否）
        <textarea
          className={`${INPUT_CLASS} font-mono`} rows={4} value={toolText} onChange={(e) => setToolText(e.target.value)}
          placeholder={'mcp__サーバー名__ツール名\nBash(git status *)'}
        />
        <span className="text-xs text-[var(--text-muted)]">
          指定したツールだけを確認なしで実行します。Read はマシン内のどのファイルも読め、Bash だけの指定は全コマンドを許可します。
        </span>
      </label>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="block text-sm">猶予（分）
          <input type="number" min={1} max={1440} className={INPUT_CLASS} value={form.graceMinutes}
            onChange={(e) => set('graceMinutes', Number(e.target.value))} />
        </label>
        <label className="block text-sm">制限時間（分）
          <input type="number" min={1} max={110} className={INPUT_CLASS} value={form.timeoutMinutes}
            onChange={(e) => set('timeoutMinutes', Number(e.target.value))} />
        </label>
      </div>
      {error && <div className="text-sm text-red-500">{error}</div>}
      <div className="flex gap-2">
        <button className={BUTTON_CLASS} disabled={saving} onClick={submit}>保存</button>
        <button className={BUTTON_CLASS} onClick={onCancel}>キャンセル</button>
      </div>
    </div>
  );
}

/** 実行 1 回分 */
function RunItem({ run, timezone }: { run: ScheduledTaskRunItem; timezone: string }) {
  const [messages, setMessages] = useState<{ id: string; role: string; content: string }[] | null>(null);
  const [error, setError] = useState('');
  const status = run.state === 'done' ? taskOutcomeLabel(run.outcome) : run.state === 'pending' ? '待機中' : '実行中';

  const toggle = async () => {
    if (messages) return setMessages(null);
    try {
      setMessages((await sessionsApi.getMessages(run.sessionId!)).messages);
    } catch (e) {
      setError(errorText(e));
    }
  };

  return (
    <div className={`${CARD_CLASS} text-sm space-y-1`}>
      <div className="flex flex-wrap gap-x-3">
        <span>{formatTime(run.scheduledFor, timezone)}</span>
        <span className="text-[var(--text-muted)]">{run.trigger === 'manual' ? '今すぐ実行' : '予定'}</span>
        <span className="font-semibold">{status}</span>
      </div>
      {run.reason && <div className="text-[var(--text-secondary)] break-words">{run.reason}</div>}
      {run.machineName && (
        <div className="text-xs text-[var(--text-muted)]">
          {run.machineName} / {run.projectName}　開始 {formatTime(run.startedAt ?? run.sentAt, timezone)}　終了 {formatTime(run.endedAt, timezone)}
        </div>
      )}
      {run.responseHead && <div className="whitespace-pre-wrap break-words">{run.responseHead}</div>}
      {run.promptSent && (
        <details className="text-xs">
          <summary className="cursor-pointer text-[var(--text-muted)]">送った指示文</summary>
          <pre className="whitespace-pre-wrap break-words">{run.promptSent}</pre>
        </details>
      )}
      {run.sessionId && <button className="text-xs underline text-[var(--text-secondary)]" onClick={toggle}>{messages ? '会話を閉じる' : '会話を開く'}</button>}
      {error && <div className="text-xs text-red-500">{error}</div>}
      {messages?.map((m) => (
        <div key={m.id} className="border-t border-[var(--border-color)] pt-2 break-words">
          <div className="text-xs text-[var(--text-muted)]">{m.role === 'user' ? '指示' : 'AI'}</div>
          <MarkdownBody text={m.content} />
        </div>
      ))}
    </div>
  );
}

/** 持ち主向けの詳細 */
function TaskDetail({ task, onChanged, onEdit, onBack }: {
  task: ScheduledTaskItem;
  onChanged: () => void;
  onEdit: () => void;
  onBack: () => void;
}) {
  const [runs, setRuns] = useState<ScheduledTaskRunItem[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const loadRuns = useCallback(() => {
    tasksApi.runs(task.id).then((r) => setRuns(r.runs)).catch((e) => setError(errorText(e)));
  }, [task.id]);

  useEffect(loadRuns, [loadRuns, task]);
  useEffect(() => {
    const timer = setInterval(() => { loadRuns(); onChanged(); }, 10_000);
    return () => clearInterval(timer);
  }, [loadRuns, onChanged]);

  const act = async (action: () => Promise<unknown>) => {
    setBusy(true);
    setError('');
    try {
      await action();
      onChanged();
      loadRuns();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-3">
      <button className={BUTTON_CLASS} onClick={onBack}>← 一覧へ</button>
      <div className={`${CARD_CLASS} space-y-1 text-sm`}>
        <h2 className="text-lg font-semibold">{task.name}</h2>
        {task.description && <div className="text-[var(--text-secondary)]">{task.description}</div>}
        <div>スケジュール: <code>{task.cron}</code>（{task.timezone}）</div>
        <div>実行先: {task.targetName ?? '実行先なし'}</div>
        <div>状態: {task.enabled ? '有効' : task.autoStoppedAt ? '自動停止' : '停止'}　次回: {formatTime(task.nextRunAt, task.timezone)}</div>
        <div>猶予 {task.graceMinutes} 分 / 制限時間 {task.timeoutMinutes} 分</div>
        <div className="break-all">許可ツール: {task.allowedTools.join(', ') || 'なし（すべて拒否）'}</div>
        <pre className="whitespace-pre-wrap break-words text-[var(--text-secondary)]">{task.prompt}</pre>
        <div className="flex flex-wrap gap-2 pt-2">
          <button className={BUTTON_CLASS} disabled={busy || !!task.activeState} onClick={() => act(() => tasksApi.runNow(task.id))}>今すぐ実行</button>
          <button className={BUTTON_CLASS} disabled={busy} onClick={onEdit}>編集</button>
          <button className={BUTTON_CLASS} disabled={busy} onClick={() => act(() => tasksApi.update(task.id, { enabled: !task.enabled }))}>
            {task.enabled ? '停止' : '再開'}
          </button>
          <button className={BUTTON_CLASS} disabled={busy} onClick={() => {
            if (window.confirm(`「${task.name}」を削除しますか？`)) void act(() => tasksApi.remove(task.id)).then(onBack);
          }}>削除</button>
        </div>
        {error && <div className="text-red-500">{error}</div>}
      </div>
      <h3 className="font-semibold">実行履歴</h3>
      {runs.length === 0 && <div className="text-sm text-[var(--text-muted)]">まだありません</div>}
      {runs.map((run) => <RunItem key={run.id} run={run} timezone={task.timezone} />)}
    </div>
  );
}

function TaskCard({ task, onOpen }: { task: ScheduledTaskItem; onOpen: () => void }) {
  const state = task.activeState === 'waiting' ? '待機中' : task.activeState === 'running' ? '実行中'
    : task.enabled ? '有効' : task.autoStoppedAt ? '自動停止' : '停止';
  return (
    <button className={`${CARD_CLASS} w-full text-left text-sm ${task.needsAttention ? 'border-red-500' : ''}`} onClick={onOpen}>
      <div className="flex flex-wrap justify-between gap-x-3">
        <span className="font-semibold">{task.name}</span>
        <span>{state}</span>
      </div>
      <div className="text-[var(--text-secondary)] break-words"><code>{task.cron}</code>　{task.targetName ?? '実行先なし'}</div>
      <div className="text-xs text-[var(--text-muted)]">
        前回: {taskOutcomeLabel(task.lastOutcome)}{task.lastRunAt && `（${formatTime(task.lastRunAt, task.timezone)}）`}
        　次回: {formatTime(task.nextRunAt, task.timezone)}
      </div>
    </button>
  );
}

export function TasksPage() {
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [items, setItems] = useState<ScheduledTaskItem[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [editing, setEditing] = useState<'new' | 'edit' | null>(null);
  const [error, setError] = useState('');

  const load = useCallback(() => {
    tasksApi.list().then((r) => { setItems(r.tasks); setError(''); }).catch((e) => setError(errorText(e)));
  }, []);

  useEffect(() => {
    tasksApi.isEnabled().then((ok) => {
      setEnabled(ok);
      if (ok) load();
    });
  }, [load]);

  if (enabled === null) return null;
  if (!enabled) return <Navigate to="/" replace />;

  const selected = items.find((t) => t.id === selectedId) ?? null;
  const { attention, normal } = splitTasksByAttention(items);

  return (
    <div className="max-w-3xl mx-auto space-y-3 text-[var(--text-primary)]">
      <h1 className="text-xl font-bold">タスク</h1>
      {error && <div className="text-sm text-red-500">{error}</div>}
      {editing ? (
        <TaskForm
          task={editing === 'edit' ? selected : null}
          onSaved={(saved) => { setEditing(null); setSelectedId(saved.id); load(); }}
          onCancel={() => setEditing(null)}
        />
      ) : selected ? (
        <TaskDetail task={selected} onChanged={load} onEdit={() => setEditing('edit')} onBack={() => { setSelectedId(null); load(); }} />
      ) : (
        <>
          <button className={BUTTON_CLASS} onClick={() => setEditing('new')}>＋ 新しいタスク</button>
          {attention.length > 0 && <h2 className="font-semibold text-red-500">確認が必要</h2>}
          {attention.map((t) => <TaskCard key={t.id} task={t} onOpen={() => setSelectedId(t.id)} />)}
          {attention.length > 0 && normal.length > 0 && <h2 className="font-semibold">そのほか</h2>}
          {normal.map((t) => <TaskCard key={t.id} task={t} onOpen={() => setSelectedId(t.id)} />)}
          {items.length === 0 && <div className="text-sm text-[var(--text-muted)]">タスクはまだありません</div>}
        </>
      )}
    </div>
  );
}
