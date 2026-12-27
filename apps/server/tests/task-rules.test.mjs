// タスク（定期実行）の純関数テスト。時刻はすべて引数で渡す。`pnpm build` 後の dist を import する。
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  isTasksEnabled, checkCron, dueSlots, graceDeadline, isValidAllowedTool, checkTaskInput, taskTargetProblem,
} from '../dist/services/task-schedule-rules.js';
import {
  parseResultLine, decideOutcome, decideTaskAfterRun, buildTaskPrompt, shouldNotifyOutcome,
} from '../dist/services/task-result-rules.js';

const at = (iso) => new Date(iso);
const iso = (dates) => dates.map((d) => d.toISOString());

describe('スケジュール', () => {
  test('DEVRELAY_TASKS は 1 のときだけ有効（既定 OFF）', () => {
    for (const v of [undefined, '', '0', 'true']) assert.equal(isTasksEnabled(v), false);
    assert.equal(isTasksEnabled('1'), true);
  });

  test('Asia/Tokyo の 9:05 を次回 3 回分返す', () => {
    const r = checkCron('5 9 * * *', 'Asia/Tokyo', at('2026-12-27T00:00:00Z'));
    assert.ok(r.ok);
    assert.deepEqual(iso(r.next), ['2026-12-27T00:05:00.000Z', '2026-12-28T00:05:00.000Z', '2026-12-29T00:05:00.000Z']);
  });

  test('予定ちょうどの時刻からは次の予定を返す', () => {
    const r = checkCron('5 9 * * *', 'Asia/Tokyo', at('2026-12-27T00:05:00Z'), 1);
    assert.deepEqual(iso(r.next), ['2026-12-28T00:05:00.000Z']);
  });

  test('1 時間より短い間隔・解釈できない式・秒の指定は拒否する', () => {
    const now = at('2026-12-27T00:00:00Z');
    for (const expr of ['* * * * *', '*/30 * * * *', '0,30 * * * *', '0-5 9 * * *', '5 9 * * * *', '@daily', '0 99 * * *', '0 9 31 2 *', 'abc']) {
      assert.equal(checkCron(expr, 'Asia/Tokyo', now).ok, false, expr);
    }
    assert.equal(checkCron('0 * * * *', 'Asia/Tokyo', now).ok, true);
    assert.equal(checkCron('5 9 * * *', 'Foo/Bar', now).ok, false);
  });

  test('停止していた間の予定と、その先の次回予定', () => {
    const r = dueSlots('0 * * * *', 'Asia/Tokyo', at('2026-12-27T00:00:00Z'), at('2026-12-27T02:30:00Z'));
    assert.deepEqual(iso(r.slots), ['2026-12-27T00:00:00.000Z', '2026-12-27T01:00:00.000Z', '2026-12-27T02:00:00.000Z']);
    assert.equal(r.next.toISOString(), '2026-12-27T03:00:00.000Z');
  });

  test('長い停止では直近 20 件だけ残す', () => {
    const r = dueSlots('0 * * * *', 'Asia/Tokyo', at('2026-12-01T00:00:00Z'), at('2026-12-10T00:00:00Z'));
    assert.equal(r.slots.length, 20);
    assert.equal(r.slots.at(-1).toISOString(), '2026-12-10T00:00:00.000Z');
    assert.equal(r.next.toISOString(), '2026-12-10T01:00:00.000Z');
  });

  test('猶予は次の予定より後に伸びない', () => {
    const slot = at('2026-12-27T00:05:00Z');
    assert.equal(graceDeadline(slot, 1380, at('2026-12-28T00:05:00Z')).toISOString(), '2026-12-27T23:05:00.000Z');
    assert.equal(graceDeadline(slot, 180, at('2026-12-27T01:05:00Z')).toISOString(), '2026-12-27T01:05:00.000Z');
    assert.equal(graceDeadline(slot, 180, null).toISOString(), '2026-12-27T03:05:00.000Z');
  });
});

describe('入力の検査', () => {
  test('許可ツールの書式', () => {
    for (const ok of ['Read', 'WebSearch', 'Bash', 'Bash(git status *)', 'mcp__vidiq__vidiq_balance', 'mcp__claude_ai_vidIQ__vidiq_daily_credits_claim']) {
      assert.equal(isValidAllowedTool(ok), true, ok);
    }
    for (const ng of ['', '*', 'mcp__vidiq', 'mcp__vidiq__*', 'mcp__*', 'Read(/etc/*)', 'Bash()', 'Bash(a\nb)']) {
      assert.equal(isValidAllowedTool(ng), false, JSON.stringify(ng));
    }
  });

  test('既定値を補い、重複を除く', () => {
    const r = checkTaskInput({ name: ' n ', prompt: 'p', cron: '5  9 * * *', projectId: 'x', allowedTools: ['Read', 'Read', ' '] }, new Date());
    assert.ok(r.ok, r.error);
    assert.deepEqual(r.value, {
      name: 'n', description: '', prompt: 'p', cron: '5 9 * * *', timezone: 'Asia/Tokyo', projectId: 'x',
      allowedTools: ['Read'], graceMinutes: 180, timeoutMinutes: 30,
    });
  });

  test('不正な値は拒否する', () => {
    const base = { name: 'n', prompt: 'p', cron: '5 9 * * *', projectId: 'x' };
    for (const patch of [{ name: '' }, { prompt: '' }, { projectId: '' }, { allowedTools: 'Read' }, { allowedTools: ['mcp__*'] }, { graceMinutes: 0 }, { timeoutMinutes: 111 }]) {
      assert.equal(checkTaskInput({ ...base, ...patch }, new Date()).ok, false, JSON.stringify(patch));
    }
  });

  test('実行先にできるのは claude・端末モードなし・Sandbox なし・対応 Agent だけ', () => {
    const ok = { defaultAi: 'claude', terminalMode: false, sandboxEnabled: false, connected: true, outdated: false, hasTaskCapability: true, claudeAvailable: true };
    assert.equal(taskTargetProblem(ok), null);
    for (const patch of [{ defaultAi: 'devin' }, { terminalMode: true }, { sandboxEnabled: true }, { outdated: true }, { hasTaskCapability: false }, { claudeAvailable: false }]) {
      assert.notEqual(taskTargetProblem({ ...ok, ...patch }), null, JSON.stringify(patch));
    }
    assert.equal(taskTargetProblem({ ...ok, connected: false }), 'offline');
  });
});

describe('結果行', () => {
  test('装飾・前後の空行・後ろの一言があっても読める', () => {
    for (const text of [
      '受け取りました。\nRESULT: OK',
      '**RESULT: OK**\n\n',
      '> `RESULT: OK`\nお疲れさまでした。',
      '- ✅ RESULT：OK',
      'RESULT: OK です',
    ]) assert.deepEqual(parseResultLine(text), { verdict: 'OK' }, text);
    assert.deepEqual(parseResultLine('RESULT: NG ログイン切れ'), { verdict: 'NG', reason: 'ログイン切れ' });
    assert.deepEqual(parseResultLine('**RESULT: NG** - 残高が取れません'), { verdict: 'NG', reason: '残高が取れません' });
  });

  test('定型文の引用・文中の言及・6 行以上前は結果行にしない', () => {
    assert.equal(parseResultLine('`RESULT: OK` か `RESULT: NG 理由` を書きます'), null);
    assert.equal(parseResultLine('指示の RESULT: OK は書けません'), null);
    assert.equal(parseResultLine('RESULT: OKAY'), null);
    assert.equal(parseResultLine('RESULT: OK\n1\n2\n3\n4\n5'), null);
    assert.equal(parseResultLine(''), null);
  });

  test('後ろの行が優先', () => {
    assert.equal(parseResultLine('RESULT: OK\nやはり失敗でした\nRESULT: NG x').verdict, 'NG');
  });

  test('報告から結果を決める', () => {
    assert.equal(decideOutcome({ status: 'completed', finalText: 'RESULT: OK' }).outcome, 'success');
    assert.equal(decideOutcome({ status: 'completed', finalText: 'RESULT: NG a' }).outcome, 'failed_ng');
    assert.equal(decideOutcome({ status: 'completed', finalText: 'done' }).outcome, 'failed_no_result');
    assert.equal(decideOutcome({ status: 'error', finalText: 'RESULT: OK' }).outcome, 'failed_error');
    assert.equal(decideOutcome({ status: 'forbidden_tool', forbiddenTool: 'Write' }).outcome, 'failed_tool');
    assert.equal(decideOutcome({ status: 'timeout' }).outcome, 'failed_timeout');
  });

  test('自動停止は予定実行の失敗 3 回', () => {
    const f = (outcome, n, trigger = 'schedule') => decideTaskAfterRun({ outcome, trigger, consecutiveFailures: n });
    assert.deepEqual(f('failed_ng', 2), { consecutiveFailures: 3, autoStop: true });
    assert.deepEqual(f('failed_ng', 1), { consecutiveFailures: 2, autoStop: false });
    for (const o of ['unknown', 'missed', 'skipped', 'cancelled']) assert.deepEqual(f(o, 2), { consecutiveFailures: 2, autoStop: false });
    assert.deepEqual(f('failed_ng', 2, 'manual'), { consecutiveFailures: 2, autoStop: false });
    assert.deepEqual(f('success', 2, 'manual'), { consecutiveFailures: 0, autoStop: false });
  });

  test('通知は失敗と結果不明だけ', () => {
    assert.equal(shouldNotifyOutcome('failed_tool'), true);
    assert.equal(shouldNotifyOutcome('unknown'), true);
    for (const o of ['success', 'missed', 'skipped', 'cancelled']) assert.equal(shouldNotifyOutcome(o), false);
  });

  test('送る文面は指示文に結果行の指定が足される（その引用は結果行にならない）', () => {
    const prompt = buildTaskPrompt('クレジットを受け取って');
    assert.match(prompt, /クレジットを受け取って/);
    assert.equal(parseResultLine(prompt), null);
  });
});
