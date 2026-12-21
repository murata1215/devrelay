// MCP スレッド続き書き込みサイクル（2026-12-21）: services/thread-continue-rules.ts の単体テスト
// （DB 非接続。dist から直接 import する）。

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  isThreadContinueEnabled,
  decideThreadWrite,
  deriveThreadTurnState,
  clampThreadListLimit,
  acquireThreadWriteLock,
  releaseThreadWriteLock,
  THREAD_NOT_FOUND_MESSAGE,
  QUESTION_NO_PLAN_MARKER_LINE,
} from '../dist/services/thread-continue-rules.js';

const ME = 'user-me';
const OTHER = 'user-other';

function sess(over = {}) {
  return { id: 'sess-1', userId: ME, origin: 'interactive', kind: null, status: 'active', cancelledAt: null, approvedAt: null, ...over };
}
function decide(over = {}) {
  return decideThreadWrite({
    session: sess(), requestedUserId: ME, mode: 'instruction',
    running: false, agentConnected: true, agentOutdated: false, ...over,
  });
}

describe('isThreadContinueEnabled', () => {
  test('既定 ON、0 のときだけ OFF', () => {
    assert.equal(isThreadContinueEnabled(undefined), true);
    assert.equal(isThreadContinueEnabled('1'), true);
    assert.equal(isThreadContinueEnabled('0'), false);
  });
});

describe('decideThreadWrite', () => {
  test('通常のスレッドは許可（active は reactivate=false）', () => {
    assert.deepEqual(decide(), { ok: true, reactivate: false });
  });

  test('ended のスレッドは拒否せず reactivate=true', () => {
    assert.deepEqual(decide({ session: sess({ status: 'ended' }) }), { ok: true, reactivate: true });
  });

  test('notFound: 存在しない・他人・一時セッション・削除済みは全部同一文言', () => {
    const cases = [
      decide({ session: null }),
      decide({ session: sess({ userId: OTHER }) }),
      decide({ session: sess({ id: 'crossquery_abc' }) }),
      decide({ deleted: true }),
    ];
    for (const d of cases) {
      assert.equal(d.ok, false);
      assert.equal(d.code, 'notFound');
      assert.equal(d.message, THREAD_NOT_FOUND_MESSAGE);
    }
  });

  test('cancelled', () => {
    const d = decide({ session: sess({ cancelledAt: new Date() }) });
    assert.equal(d.code, 'cancelled');
    assert.match(d.message, /cancelled and cannot be continued/);
  });

  test('questionThread: ask_project のスレッドへ instruction は不可、question は可', () => {
    const q = sess({ kind: 'question', origin: 'mcp' });
    assert.equal(decide({ session: q, mode: 'instruction' }).code, 'questionThread');
    assert.equal(decide({ session: q, mode: 'question' }).ok, true);
  });

  test('awaitingApproval: 未承認の MCP 投入への instruction は不可、question は可、承認済みは可', () => {
    const m = sess({ origin: 'mcp' });
    assert.equal(decide({ session: m, mode: 'instruction' }).code, 'awaitingApproval');
    assert.equal(decide({ session: m, mode: 'question' }).ok, true);
    assert.equal(decide({ session: sess({ origin: 'mcp', approvedAt: new Date() }) }).ok, true);
  });

  test('busy: 処理中は不可', () => {
    const d = decide({ running: true });
    assert.equal(d.code, 'busy');
    assert.match(d.message, /still processing/);
  });

  test('agentOffline: オフライン・古い Agent', () => {
    assert.equal(decide({ agentConnected: false }).message, 'Agent is offline');
    const o = decide({ agentOutdated: true });
    assert.equal(o.code, 'agentOffline');
    assert.match(o.message, /needs update/);
  });

  test('判定順: notFound > cancelled > questionThread > awaitingApproval > busy > agentOffline', () => {
    assert.equal(decide({ session: sess({ userId: OTHER, cancelledAt: new Date() }) }).code, 'notFound');
    assert.equal(decide({ session: sess({ cancelledAt: new Date(), kind: 'question' }), running: true }).code, 'cancelled');
    assert.equal(decide({ session: sess({ kind: 'question' }), running: true }).code, 'questionThread');
    assert.equal(decide({ session: sess({ origin: 'mcp' }), running: true }).code, 'awaitingApproval');
    assert.equal(decide({ running: true, agentConnected: false }).code, 'busy');
  });
});

describe('deriveThreadTurnState', () => {
  const base = { hasAiReplyAfter: false, running: false, hasLaterUserMessage: false, elapsedMs: 1000, timeoutMs: 60000 };
  test('answered は他より優先', () => {
    assert.equal(deriveThreadTurnState({ ...base, hasAiReplyAfter: true, running: true, hasLaterUserMessage: true }), 'answered');
  });
  test('running / superseded / failed / queued', () => {
    assert.equal(deriveThreadTurnState({ ...base, running: true }), 'running');
    assert.equal(deriveThreadTurnState({ ...base, hasLaterUserMessage: true }), 'superseded');
    assert.equal(deriveThreadTurnState({ ...base, elapsedMs: 60000 }), 'failed');
    assert.equal(deriveThreadTurnState(base), 'queued');
  });
});

describe('clampThreadListLimit', () => {
  test('既定 20、1〜50 に収める', () => {
    assert.equal(clampThreadListLimit(undefined), 20);
    assert.equal(clampThreadListLimit(NaN), 20);
    assert.equal(clampThreadListLimit(0), 1);
    assert.equal(clampThreadListLimit(999), 50);
    assert.equal(clampThreadListLimit(7.9), 7);
  });
});

describe('スレッド書き込みロック', () => {
  test('取得中は同じ sessionId を取得できず、解放後は取得できる。別 sessionId は独立', () => {
    assert.equal(acquireThreadWriteLock('lock-a'), true);
    assert.equal(acquireThreadWriteLock('lock-a'), false);
    assert.equal(acquireThreadWriteLock('lock-b'), true);
    releaseThreadWriteLock('lock-a');
    assert.equal(acquireThreadWriteLock('lock-a'), true);
    releaseThreadWriteLock('lock-a');
    releaseThreadWriteLock('lock-b');
  });
});

test('question 用の固定文はプランの印の記法そのものを含まない（誤検出されない）', () => {
  assert.ok(!QUESTION_NO_PLAN_MARKER_LINE.includes('<!--'));
});
