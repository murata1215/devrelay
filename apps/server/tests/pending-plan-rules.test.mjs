// MCP 承認待ちプランサイクル（2026-12-21）: services/pending-plan-rules.ts の単体テスト
// （DB 非接続。submission-guard.test.mjs と同じくコンパイル済み dist から直接 import する）。

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  isPendingPlansEnabled,
  decidePendingPlanTarget,
  buildInteractiveClaimWhere,
  buildInteractiveClaimReleaseWhere,
  shouldRecordPendingPlan,
  resolvePlanSource,
  summarizeForList,
  clampPendingPlansLimit,
  usesInteractiveRoute,
} from '../dist/services/pending-plan-rules.js';

const ME = 'user-me';
const OTHER = 'user-other';

/** WebUI 発（interactive）の承認待ちスレッド。planAiSessionId は構造的に null */
function webSession(over = {}) {
  return {
    userId: ME, projectId: 'p1', origin: 'interactive', kind: null,
    cancelledAt: null, approvedAt: null, pendingPlanMessageId: 'msg-plan-1',
    planAiSessionId: null, aiTool: 'claude', ...over,
  };
}
/** MCP 発（submit_instruction）の未承認 submission */
function mcpSession(over = {}) {
  return {
    userId: ME, projectId: 'p1', origin: 'mcp', kind: null,
    cancelledAt: null, approvedAt: null, pendingPlanMessageId: null,
    planAiSessionId: 'ai-sess-1', aiTool: 'claude', ...over,
  };
}
const decide = (over) => decidePendingPlanTarget({
  session: webSession(), requestedUserId: ME, sessionId: 's1', latestAiMessageId: 'msg-plan-1', needsResumeId: true, ...over,
});

describe('キルスイッチ', () => {
  test('既定 ON、"0" のときだけ OFF', () => {
    assert.equal(isPendingPlansEnabled(undefined), true);
    assert.equal(isPendingPlansEnabled('1'), true);
    assert.equal(isPendingPlansEnabled('0'), false);
  });
});

describe('権限チェック', () => {
  test('他人のセッションは notFound（存在しない場合と同一文言）', () => {
    const other = decide({ session: webSession({ userId: OTHER }) });
    const missing = decide({ session: null });
    assert.equal(other.ok, false);
    assert.equal(other.code, 'notFound');
    assert.equal(missing.code, 'notFound');
    assert.equal(other.message, missing.message);
  });
  test('他人の MCP 発も notFound', () => {
    const r = decide({ session: mcpSession({ userId: OTHER }) });
    assert.equal(r.code, 'notFound');
  });
});

describe('ID 指定', () => {
  test('planId と sessionId の両方 → ambiguousId', () => {
    assert.equal(decide({ planId: 'msg-plan-1', sessionId: 's1' }).code, 'ambiguousId');
  });
  test('どちらも未指定 → ambiguousId', () => {
    assert.equal(decide({ planId: undefined, sessionId: undefined }).code, 'ambiguousId');
  });
  test('ambiguousId は存在確認より先（session が null でも ambiguousId）', () => {
    assert.equal(decide({ session: null, planId: 'a', sessionId: 'b' }).code, 'ambiguousId');
  });
});

describe('状態違いの拒否', () => {
  test('取消済み → cancelled', () => {
    assert.equal(decide({ session: webSession({ cancelledAt: new Date() }) }).code, 'cancelled');
    assert.equal(decide({ session: mcpSession({ cancelledAt: new Date() }) }).code, 'cancelled');
  });
  test('質問ターン → question', () => {
    assert.equal(decide({ session: mcpSession({ kind: 'question' }) }).code, 'question');
  });
  test('MCP 発で承認済み → alreadyApproved', () => {
    assert.equal(decide({ session: mcpSession({ approvedAt: new Date() }) }).code, 'alreadyApproved');
  });
  test('MCP 発で AI メッセージがまだ無い → planNotReady', () => {
    assert.equal(decide({ session: mcpSession(), latestAiMessageId: null }).code, 'planNotReady');
  });
  test('WebUI 発で承認待ちが無い（e 済み・却下済み・続きの発言あり）→ notPending', () => {
    assert.equal(decide({ session: webSession({ pendingPlanMessageId: null }) }).code, 'notPending');
    assert.equal(decide({ session: webSession({ pendingPlanMessageId: null }), planId: 'msg-plan-1', sessionId: undefined }).code, 'notPending');
  });
  test('planId が古い（新しいプランに差し替わった）→ superseded（WebUI 発・MCP 発とも）', () => {
    const w = decide({ planId: 'msg-old', sessionId: undefined });
    assert.equal(w.code, 'superseded');
    const m = decide({ session: mcpSession(), planId: 'msg-old', sessionId: undefined, latestAiMessageId: 'msg-new' });
    assert.equal(m.code, 'superseded');
  });
});

describe('承認できるもの', () => {
  test('WebUI 発の承認待ちプランは planAiSessionId が無くても通る', () => {
    const r = decide({});
    assert.equal(r.ok, true);
    assert.equal(r.route, 'interactive');
    assert.equal(r.planId, 'msg-plan-1');
  });
  test('WebUI 発: planId 指定で一致すれば通る', () => {
    const r = decide({ planId: 'msg-plan-1', sessionId: undefined });
    assert.equal(r.ok, true);
    assert.equal(r.route, 'interactive');
  });
  test('MCP 発は従来の評価（planAiSessionId あり）で通り、route は mcp', () => {
    const r = decide({ session: mcpSession() });
    assert.equal(r.ok, true);
    assert.equal(r.route, 'mcp');
    assert.equal(r.planId, 'msg-plan-1');
  });
  test('MCP 発で planAiSessionId が無ければ planAiSessionMissing（evaluateApproveGuard と同じ文言）', () => {
    const r = decide({ session: mcpSession({ planAiSessionId: null }) });
    assert.equal(r.ok, false);
    assert.equal(r.code, 'planAiSessionMissing');
    assert.match(r.message, /plan のセッション ID が記録されていません/);
  });
  test('reject（needsResumeId=false）は MCP 発で planAiSessionId が無くても通る', () => {
    const r = decide({ session: mcpSession({ planAiSessionId: null }), needsResumeId: false });
    assert.equal(r.ok, true);
    assert.equal(r.route, 'mcp');
  });
});

describe('claim の where 句', () => {
  test('承認 claim は承認待ち ID の一致と未取消を必ず含む', () => {
    assert.deepEqual(buildInteractiveClaimWhere('s1', 'msg-plan-1'), { id: 's1', pendingPlanMessageId: 'msg-plan-1', cancelledAt: null });
  });
  test('claim 解放は自要求が立てた approvedAt と pendingPlanMessageId=null の一致が必須', () => {
    const at = new Date();
    assert.deepEqual(buildInteractiveClaimReleaseWhere('s1', at), { id: 's1', approvedAt: at, pendingPlanMessageId: null });
  });
});

describe('shouldRecordPendingPlan', () => {
  const base = { enabled: true, isComplete: true, isExec: false, planMarkerPresent: true, sessionId: 'cabc123' };
  test('印付きのプランターン完了だけが対象', () => {
    assert.equal(shouldRecordPendingPlan(base), true);
    assert.equal(shouldRecordPendingPlan({ ...base, planMarkerPresent: false }), false);
    assert.equal(shouldRecordPendingPlan({ ...base, isExec: true }), false);
    assert.equal(shouldRecordPendingPlan({ ...base, isComplete: false }), false);
    assert.equal(shouldRecordPendingPlan({ ...base, enabled: false }), false);
  });
  test('一時セッションは対象外', () => {
    for (const id of ['teamexec_x', 'crossquery_x', 'askdesc_x', 'raw_x']) {
      assert.equal(shouldRecordPendingPlan({ ...base, sessionId: id }), false);
    }
  });
});

describe('resolvePlanSource / 補助', () => {
  test('mcp / web / discord / telegram / line、不明は web', () => {
    assert.equal(resolvePlanSource({ origin: 'mcp', instructionPlatform: 'web' }), 'mcp');
    assert.equal(resolvePlanSource({ origin: 'interactive', instructionPlatform: 'web' }), 'web');
    assert.equal(resolvePlanSource({ origin: 'interactive', instructionPlatform: 'discord' }), 'discord');
    assert.equal(resolvePlanSource({ origin: 'interactive', instructionPlatform: 'telegram' }), 'telegram');
    assert.equal(resolvePlanSource({ origin: 'interactive', instructionPlatform: 'line' }), 'line');
    assert.equal(resolvePlanSource({ origin: 'interactive', instructionPlatform: null }), 'web');
    assert.equal(resolvePlanSource({ origin: 'interactive', instructionPlatform: 'zzz' }), 'web');
  });
  test('summarizeForList', () => {
    assert.equal(summarizeForList(null, 10), null);
    assert.equal(summarizeForList('  \n ', 10), null);
    assert.equal(summarizeForList('a\n b   c', 10), 'a b c');
    assert.equal(summarizeForList('abcdefghijkl', 5), 'abcde…');
  });
  test('clampPendingPlansLimit', () => {
    assert.equal(clampPendingPlansLimit(undefined), 20);
    assert.equal(clampPendingPlansLimit(0), 1);
    assert.equal(clampPendingPlansLimit(999), 100);
    assert.equal(clampPendingPlansLimit(7.9), 7);
    assert.equal(clampPendingPlansLimit(NaN), 20);
  });
});

// MCP スレッド続き書き込みサイクル（2026-12-21）: 承認・実行済みの MCP 発スレッドに追記して出た新プラン
describe('承認済み MCP スレッドの追記プラン（interactive 経路）', () => {
  test('usesInteractiveRoute: mcp は承認済み + 承認待ちありのときだけ interactive', () => {
    assert.equal(usesInteractiveRoute({ origin: 'interactive', approvedAt: null, pendingPlanMessageId: null }), true);
    assert.equal(usesInteractiveRoute({ origin: 'mcp', approvedAt: null, pendingPlanMessageId: 'x' }), false);
    assert.equal(usesInteractiveRoute({ origin: 'mcp', approvedAt: new Date(), pendingPlanMessageId: null }), false);
    assert.equal(usesInteractiveRoute({ origin: 'mcp', approvedAt: new Date(), pendingPlanMessageId: 'x' }), true);
  });

  test('承認済み mcp + 承認待ちあり → interactive 経路で承認できる', () => {
    const d = decidePendingPlanTarget({
      session: mcpSession({ approvedAt: new Date(), pendingPlanMessageId: 'msg-new', planAiSessionId: 'ai-old' }),
      requestedUserId: ME, sessionId: 's1', latestAiMessageId: 'msg-new', needsResumeId: true,
    });
    assert.deepEqual(d, { ok: true, route: 'interactive', planId: 'msg-new' });
  });

  test('承認済み mcp + 承認待ち無し → 従来どおり alreadyApproved（退行防止）', () => {
    const d = decidePendingPlanTarget({
      session: mcpSession({ approvedAt: new Date(), pendingPlanMessageId: null }),
      requestedUserId: ME, sessionId: 's1', latestAiMessageId: 'msg-1', needsResumeId: true,
    });
    assert.equal(d.ok, false);
    assert.equal(d.code, 'alreadyApproved');
  });

  test('未承認 mcp は承認待ちの記録があっても mcp 経路のまま（退行防止）', () => {
    const d = decidePendingPlanTarget({
      session: mcpSession({ pendingPlanMessageId: 'msg-x', planAiSessionId: 'ai-1' }),
      requestedUserId: ME, sessionId: 's1', latestAiMessageId: 'msg-1', needsResumeId: true,
    });
    assert.equal(d.ok, true);
    assert.equal(d.route, 'mcp');
  });
});
