/**
 * タスク（定期実行）のスケジュールと入力の判定（DB に触れない純関数。現在時刻は引数で渡す）。
 */
import { Cron } from 'croner';

/** 機能全体のスイッチ。既定 OFF（`DEVRELAY_TASKS=1` のときだけ有効） */
export function isTasksEnabled(raw: string | undefined): boolean {
  return raw === '1';
}

export const TASK_DEFAULT_TIMEZONE = 'Asia/Tokyo';
export const TASK_DEFAULT_GRACE_MINUTES = 180;
export const TASK_DEFAULT_TIMEOUT_MINUTES = 30;
/** 制限時間の上限（Agent の実行時間ガード 120 分より短くする） */
export const TASK_MAX_TIMEOUT_MINUTES = 110;
export const TASK_MAX_GRACE_MINUTES = 24 * 60;
export const TASK_MAX_PROMPT_LENGTH = 4000;
/** MCP から登録して未確認のままにできる数（1 人あたり） */
export const TASK_MAX_UNREVIEWED = 20;
/** 停止していた間の予定をさかのぼって記録する上限 */
export const TASK_MAX_BACKFILL_SLOTS = 20;

/** MCP から登録して、持ち主が画面で確認していないタスクか。この間は有効化も実行もしない */
export function isUnreviewedTask(task: { createdVia?: string; reviewedAt?: Date | null }): boolean {
  return task.createdVia === 'mcp' && !task.reviewedAt;
}

/** MCP のタスクツールを登録するか。機能本体が有効なときだけ（`DEVRELAY_MCP_TASKS=0` で MCP だけ止める） */
export function isMcpTasksEnabled(tasks: string | undefined, mcpTasks: string | undefined): boolean {
  return isTasksEnabled(tasks) && mcpTasks !== '0';
}

export type CronCheck = { ok: true; next: Date[] } | { ok: false; error: string };

function buildCron(expr: string, timezone: string): Cron {
  return new Cron(expr, { timezone, paused: true, mode: '5-part' });
}

/** IANA タイムゾーン名か */
export function isValidTimezone(timezone: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: timezone });
    return true;
  } catch {
    return false;
  }
}

/**
 * cron 式を検査し、`now` より後の予定を `count` 件返す。
 * 分の欄は単一の数字に限る（2 つ以上の分を指定すると 1 時間未満の間隔ができるため）。
 */
export function checkCron(expr: string, timezone: string, now: Date, count = 3): CronCheck {
  const fields = expr.trim().split(/\s+/);
  if (fields.length !== 5) return { ok: false, error: 'cron 式は「分 時 日 月 曜日」の 5 項目で書いてください' };
  if (!/^\d{1,2}$/.test(fields[0]) || Number(fields[0]) > 59) {
    return { ok: false, error: '実行間隔は 1 時間以上にしてください（分の欄は 0〜59 の数字 1 つ）' };
  }
  if (!isValidTimezone(timezone)) return { ok: false, error: 'タイムゾーンが正しくありません' };
  try {
    const next = buildCron(fields.join(' '), timezone).nextRuns(count, now);
    if (next.length === 0) return { ok: false, error: 'この式には実行される日がありません' };
    return { ok: true, next };
  } catch (err) {
    return { ok: false, error: `cron 式を解釈できません: ${(err as Error).message}` };
  }
}

/** `after` より後の最初の予定。無ければ null */
export function nextRunAfter(expr: string, timezone: string, after: Date): Date | null {
  return buildCron(expr, timezone).nextRuns(1, after)[0] ?? null;
}

/**
 * `from`（保存済みの次回予定）から `now` までに来た予定と、その先の次回予定。
 * 古いものは捨てて直近 `TASK_MAX_BACKFILL_SLOTS` 件だけ返す。
 */
export function dueSlots(expr: string, timezone: string, from: Date, now: Date): { slots: Date[]; next: Date | null } {
  const slots: Date[] = [];
  let cursor: Date | null = from;
  // 1 時間以上の間隔なので、上限は約 1 年分の毎時実行に相当する（暴走の保険）
  for (let i = 0; cursor && cursor.getTime() <= now.getTime() && i < 10000; i++) {
    slots.push(cursor);
    if (slots.length > TASK_MAX_BACKFILL_SLOTS) slots.shift();
    cursor = nextRunAfter(expr, timezone, cursor);
  }
  if (cursor && cursor.getTime() <= now.getTime()) cursor = nextRunAfter(expr, timezone, now);
  return { slots, next: cursor };
}

/** 送信を待つ期限: 予定 + 猶予。次の予定のほうが早ければそこまで */
export function graceDeadline(scheduledFor: Date, graceMinutes: number, nextScheduled: Date | null): Date {
  const byGrace = scheduledFor.getTime() + graceMinutes * 60_000;
  return new Date(nextScheduled ? Math.min(byGrace, nextScheduled.getTime()) : byGrace);
}

export interface TaskInput {
  name: string;
  description: string;
  prompt: string;
  cron: string;
  timezone: string;
  projectId: string;
  graceMinutes: number;
  timeoutMinutes: number;
}

export type TaskInputCheck = { ok: true; value: TaskInput } | { ok: false; error: string };

/** 登録・編集の入力を検査して正規化する（編集時は現在値に上書きしてから渡す） */
export function checkTaskInput(raw: Record<string, unknown>, now: Date): TaskInputCheck {
  const text = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
  const fail = (error: string): TaskInputCheck => ({ ok: false, error });

  const name = text(raw.name);
  if (!name || name.length > 100) return fail('名前は 1〜100 文字で入力してください');
  const description = text(raw.description);
  if (description.length > 500) return fail('説明は 500 文字以内にしてください');
  const prompt = text(raw.prompt);
  // `e,指示文` と同じ上限
  if (!prompt || prompt.length > TASK_MAX_PROMPT_LENGTH) return fail(`指示文は 1〜${TASK_MAX_PROMPT_LENGTH} 文字で入力してください`);
  const timezone = text(raw.timezone) || TASK_DEFAULT_TIMEZONE;
  const cron = text(raw.cron).split(/\s+/).join(' ');
  const cronCheck = checkCron(cron, timezone, now, 1);
  if (!cronCheck.ok) return fail(cronCheck.error);
  const projectId = text(raw.projectId);
  if (!projectId) return fail('実行先を選んでください');

  const integer = (v: unknown, fallback: number, max: number) => {
    const n = v === undefined || v === null || v === '' ? fallback : Number(v);
    return Number.isInteger(n) && n >= 1 && n <= max ? n : null;
  };
  const graceMinutes = integer(raw.graceMinutes, TASK_DEFAULT_GRACE_MINUTES, TASK_MAX_GRACE_MINUTES);
  if (graceMinutes === null) return fail(`猶予は 1〜${TASK_MAX_GRACE_MINUTES} 分で指定してください`);
  const timeoutMinutes = integer(raw.timeoutMinutes, TASK_DEFAULT_TIMEOUT_MINUTES, TASK_MAX_TIMEOUT_MINUTES);
  if (timeoutMinutes === null) return fail(`制限時間は 1〜${TASK_MAX_TIMEOUT_MINUTES} 分で指定してください`);

  return {
    ok: true,
    value: { name, description, prompt, cron, timezone, projectId, graceMinutes, timeoutMinutes },
  };
}

export interface TaskTargetState {
  /** Project.defaultAi */
  defaultAi: string;
  terminalMode: boolean;
  connected: boolean;
  outdated: boolean;
  /** このマシンで `defaultAi` が使えるか（接続中でないと分からない） */
  aiAvailable: boolean;
}

/**
 * 実行先として使えない理由。使えるなら null。
 * Agent の申告は接続中でないと分からないため、`offline` は別扱いにする。
 * 「全ツール自動許可」は送信の直前に別に確かめる（結果の区分が違うため）。
 */
export function taskTargetProblem(t: TaskTargetState): string | null {
  // Claude の端末モードは長い返答が要約・切り詰めに置き換わり、結果行が消える
  if (t.terminalMode && t.defaultAi === 'claude') return '端末モードの Claude のプロジェクトは使えません';
  if (!t.connected) return 'offline';
  if (t.outdated) return 'Agent の更新が必要です（u で更新してください）';
  if (!t.aiAvailable) return `このマシンで ${t.defaultAi} が使えません`;
  return null;
}

export const TASK_PERMISSION_PROBLEM = '実行先の機体の「全ツール自動許可」が OFF です';
