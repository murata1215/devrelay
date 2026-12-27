// タスク 1 回分の実行（`task-runner.ts`）。AI 実行は差し替える。
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { runTask, getRunningTaskRunIds } from '../dist/services/task-runner.js';

const payload = (extra = {}) => ({ runId: 'r1', sessionId: 'task_r1', projectPath: '/p', prompt: 'x', allowedTools: [], timeoutMs: 60_000, ...extra });

function deps(runAi, overrides = {}) {
  const acks = [];
  const results = [];
  return {
    acks, results,
    isClaudeAvailable: () => true,
    projectExists: async () => true,
    runAi,
    sendAck: (a) => acks.push(a),
    sendResult: (r) => results.push(r),
    ...overrides,
  };
}

describe('runTask', () => {
  test('完了: 受領して、最終返答と使ったツールを報告する', async () => {
    const d = deps(async () => {
      assert.deepEqual(getRunningTaskRunIds(), ['r1']);
      return { taskFinalText: 'RESULT: OK', rawOutput: 'a\nRESULT: OK', taskToolsUsed: ['Read'] };
    });
    await runTask(payload(), d);
    assert.deepEqual(d.acks, [{ runId: 'r1', accepted: true }]);
    assert.equal(d.results[0].status, 'completed');
    assert.equal(d.results[0].finalText, 'RESULT: OK');
    assert.deepEqual(d.results[0].toolsUsed, ['Read']);
    assert.deepEqual(getRunningTaskRunIds(), []);
  });

  test('許可外ツールは、返答があっても forbidden_tool', async () => {
    const d = deps(async () => ({ taskForbiddenTool: 'Write', taskFinalText: 'RESULT: OK' }));
    await runTask(payload(), d);
    assert.equal(d.results[0].status, 'forbidden_tool');
    assert.equal(d.results[0].forbiddenTool, 'Write');
  });

  test('成功の返答が無ければ error（途中の本文は残す）', async () => {
    const d = deps(async (_p, _s, onMessage) => { onMessage('⚠️ 未ログイン', true); return {}; });
    await runTask(payload(), d);
    assert.equal(d.results[0].status, 'error');
    assert.equal(d.results[0].errorMessage, '⚠️ 未ログイン');
  });

  test('例外も error として報告する', async () => {
    const d = deps(async () => { throw new Error('boom'); });
    await runTask(payload(), d);
    assert.equal(d.results[0].status, 'error');
    assert.equal(d.results[0].errorMessage, 'boom');
  });

  test('制限時間で abort して timeout', async () => {
    const d = deps((_p, signal) => new Promise((resolve) => signal.addEventListener('abort', () => resolve({}))));
    await runTask(payload({ timeoutMs: 20 }), d);
    assert.equal(d.results[0].status, 'timeout');
  });

  test('claude が無い・ディレクトリが無いときは受け付けず、AI を起動しない', async () => {
    for (const override of [{ isClaudeAvailable: () => false }, { projectExists: async () => false }]) {
      let called = false;
      const d = deps(async () => { called = true; return {}; }, override);
      await runTask(payload(), d);
      assert.equal(d.acks[0].accepted, false);
      assert.equal(d.results.length, 0);
      assert.equal(called, false);
    }
  });

  test('実行中の同じ実行 ID は無視する', async () => {
    let release;
    let calls = 0;
    const d = deps(() => new Promise((resolve) => { calls++; release = () => resolve({ taskFinalText: 'ok' }); }));
    const first = runTask(payload(), d);
    await new Promise((r) => setImmediate(r));
    await runTask(payload(), d);
    release();
    await first;
    assert.equal(calls, 1);
    assert.equal(d.results.length, 1);
  });
});
