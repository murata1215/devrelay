import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  validateThreadTarget,
  rejectionMessageKey,
  planWebCommandTarget,
  decideValidatedTarget,
  shouldApplyProjectHint,
  decideConnectExplicit,
  isWebCommandTargetEnabled,
  isSessionInfoSelfOnlyEnabled,
} from '../dist/services/thread-target-guard.js';

const mkSession = (overrides = {}) => ({
  id: 'sess-1',
  userId: 'user-1',
  projectId: 'proj-1',
  machineId: 'mach-1',
  status: 'active',
  ...overrides,
});

describe('validateThreadTarget', () => {
  test('存在しない session は not-found', () => {
    const r = validateThreadTarget({ requestedSessionId: 'x', session: null, requestUserId: 'user-1' });
    assert.deepEqual(r, { ok: false, reason: 'not-found' });
  });

  test('他人の session は not-owner', () => {
    const r = validateThreadTarget({
      requestedSessionId: 'sess-1',
      session: mkSession({ userId: 'other-user' }),
      requestUserId: 'user-1',
    });
    assert.deepEqual(r, { ok: false, reason: 'not-owner' });
  });

  test('not-found と not-owner は同じ i18n キーを返す（存在の漏洩防止）', () => {
    assert.equal(rejectionMessageKey('not-found'), rejectionMessageKey('not-owner'));
  });

  for (const prefix of ['teamexec_', 'crossquery_', 'askdesc_', 'raw_']) {
    test(`一時セッション ID (${prefix}) は ephemeral`, () => {
      const r = validateThreadTarget({
        requestedSessionId: `${prefix}abc`,
        session: mkSession({ id: `${prefix}abc` }),
        requestUserId: 'user-1',
      });
      assert.deepEqual(r, { ok: false, reason: 'ephemeral' });
    });
  }

  test('expectedProjectId 不一致は project-mismatch', () => {
    const r = validateThreadTarget({
      requestedSessionId: 'sess-1',
      session: mkSession({ projectId: 'proj-other' }),
      requestUserId: 'user-1',
      expectedProjectId: 'proj-1',
    });
    assert.deepEqual(r, { ok: false, reason: 'project-mismatch' });
  });

  test('expectedProjectId 未指定なら project 検証しない', () => {
    const r = validateThreadTarget({
      requestedSessionId: 'sess-1',
      session: mkSession({ projectId: 'proj-other' }),
      requestUserId: 'user-1',
    });
    assert.deepEqual(r, { ok: true, sessionId: 'sess-1' });
  });

  test('expectedMachineId 不一致は machine-mismatch', () => {
    const r = validateThreadTarget({
      requestedSessionId: 'sess-1',
      session: mkSession({ machineId: 'mach-other' }),
      requestUserId: 'user-1',
      expectedMachineId: 'mach-1',
    });
    assert.deepEqual(r, { ok: false, reason: 'machine-mismatch' });
  });

  test('status:ended でも reject しない', () => {
    const r = validateThreadTarget({
      requestedSessionId: 'sess-1',
      session: mkSession({ status: 'ended' }),
      requestUserId: 'user-1',
    });
    assert.deepEqual(r, { ok: true, sessionId: 'sess-1' });
  });

  test('判定順: 所有チェックより前に project 不一致を見ない（他人のセッションは project-mismatch にならず not-owner）', () => {
    const r = validateThreadTarget({
      requestedSessionId: 'sess-1',
      session: mkSession({ userId: 'other-user', projectId: 'proj-other' }),
      requestUserId: 'user-1',
      expectedProjectId: 'proj-1',
    });
    assert.deepEqual(r, { ok: false, reason: 'not-owner' });
  });

  test('すべて正当なら ok:true', () => {
    const r = validateThreadTarget({
      requestedSessionId: 'sess-1',
      session: mkSession(),
      requestUserId: 'user-1',
      expectedProjectId: 'proj-1',
      expectedMachineId: 'mach-1',
    });
    assert.deepEqual(r, { ok: true, sessionId: 'sess-1' });
  });
});

describe('planWebCommandTarget（キルスイッチ OFF は常に use-context = 旧クライアント互換）', () => {
  test('enabled:false は sessionId 指定があっても use-context', () => {
    const r = planWebCommandTarget({ enabled: false, requestedSessionId: 'sess-2', contextSessionId: 'sess-1' });
    assert.deepEqual(r, { action: 'use-context' });
  });

  test('requestedSessionId 未指定は use-context', () => {
    const r = planWebCommandTarget({ enabled: true, requestedSessionId: undefined, contextSessionId: 'sess-1' });
    assert.deepEqual(r, { action: 'use-context' });
  });

  test('requestedSessionId が空白のみは use-context', () => {
    const r = planWebCommandTarget({ enabled: true, requestedSessionId: '   ', contextSessionId: 'sess-1' });
    assert.deepEqual(r, { action: 'use-context' });
  });

  test('requested === context は already-current（DB を見ない）', () => {
    const r = planWebCommandTarget({ enabled: true, requestedSessionId: 'sess-1', contextSessionId: 'sess-1' });
    assert.deepEqual(r, { action: 'already-current' });
  });

  test('requested !== context は validate', () => {
    const r = planWebCommandTarget({ enabled: true, requestedSessionId: 'sess-2', contextSessionId: 'sess-1' });
    assert.deepEqual(r, { action: 'validate', sessionId: 'sess-2' });
  });

  test('contextSessionId が null で requested がある場合は validate', () => {
    const r = planWebCommandTarget({ enabled: true, requestedSessionId: 'sess-2', contextSessionId: null });
    assert.deepEqual(r, { action: 'validate', sessionId: 'sess-2' });
  });
});

describe('decideValidatedTarget', () => {
  test('検証 OK なら switch', () => {
    const r = decideValidatedTarget({
      requestedSessionId: 'sess-1',
      session: mkSession(),
      requestUserId: 'user-1',
    });
    assert.deepEqual(r, { action: 'switch', sessionId: 'sess-1' });
  });

  test('hintProjectId 不一致なら reject project-mismatch', () => {
    const r = decideValidatedTarget({
      requestedSessionId: 'sess-1',
      session: mkSession({ projectId: 'proj-1' }),
      requestUserId: 'user-1',
      hintProjectId: 'proj-other',
    });
    assert.deepEqual(r, { action: 'reject', reason: 'project-mismatch' });
  });

  test('存在しない session は reject not-found', () => {
    const r = decideValidatedTarget({
      requestedSessionId: 'sess-404',
      session: null,
      requestUserId: 'user-1',
    });
    assert.deepEqual(r, { action: 'reject', reason: 'not-found' });
  });

  test('status:ended でも switch（拒否しない）', () => {
    const r = decideValidatedTarget({
      requestedSessionId: 'sess-1',
      session: mkSession({ status: 'ended' }),
      requestUserId: 'user-1',
    });
    assert.deepEqual(r, { action: 'switch', sessionId: 'sess-1' });
  });
});

describe('shouldApplyProjectHint', () => {
  test('use-context のときだけ true', () => {
    assert.equal(shouldApplyProjectHint('use-context'), true);
    assert.equal(shouldApplyProjectHint('already-current'), false);
    assert.equal(shouldApplyProjectHint('validate'), false);
    assert.equal(shouldApplyProjectHint('switch'), false);
    assert.equal(shouldApplyProjectHint('reject'), false);
  });
});

describe('decideConnectExplicit', () => {
  test('enabled:false は常に proceed + explicitSessionId:null', () => {
    const r = decideConnectExplicit({
      enabled: false,
      requestedSessionId: 'sess-1',
      session: mkSession(),
      requestUserId: 'user-1',
      projectId: 'proj-1',
      projectMachineId: 'mach-1',
    });
    assert.deepEqual(r, { action: 'proceed', explicitSessionId: null });
  });

  test('requestedSessionId 未指定は proceed + null（現行の //connect 経路に委譲）', () => {
    const r = decideConnectExplicit({
      enabled: true,
      requestedSessionId: undefined,
      session: null,
      requestUserId: 'user-1',
      projectId: 'proj-1',
      projectMachineId: 'mach-1',
    });
    assert.deepEqual(r, { action: 'proceed', explicitSessionId: null });
  });

  test('検証 OK なら proceed + sessionId', () => {
    const r = decideConnectExplicit({
      enabled: true,
      requestedSessionId: 'sess-1',
      session: mkSession(),
      requestUserId: 'user-1',
      projectId: 'proj-1',
      projectMachineId: 'mach-1',
    });
    assert.deepEqual(r, { action: 'proceed', explicitSessionId: 'sess-1' });
  });

  test('project 不一致は reject', () => {
    const r = decideConnectExplicit({
      enabled: true,
      requestedSessionId: 'sess-1',
      session: mkSession({ projectId: 'proj-other' }),
      requestUserId: 'user-1',
      projectId: 'proj-1',
      projectMachineId: 'mach-1',
    });
    assert.deepEqual(r, { action: 'reject', reason: 'project-mismatch' });
  });

  test('machine 不一致は reject', () => {
    const r = decideConnectExplicit({
      enabled: true,
      requestedSessionId: 'sess-1',
      session: mkSession({ machineId: 'mach-other' }),
      requestUserId: 'user-1',
      projectId: 'proj-1',
      projectMachineId: 'mach-1',
    });
    assert.deepEqual(r, { action: 'reject', reason: 'machine-mismatch' });
  });

  test('他人の session は reject not-owner', () => {
    const r = decideConnectExplicit({
      enabled: true,
      requestedSessionId: 'sess-1',
      session: mkSession({ userId: 'other-user' }),
      requestUserId: 'user-1',
      projectId: 'proj-1',
      projectMachineId: 'mach-1',
    });
    assert.deepEqual(r, { action: 'reject', reason: 'not-owner' });
  });

  test('検証を通った ID は必ず project+machine 一致 かつ 所有者一致（無言フォールバック不能の結合保証）', () => {
    const session = mkSession({ projectId: 'proj-1', machineId: 'mach-1', userId: 'user-1' });
    const r = decideConnectExplicit({
      enabled: true,
      requestedSessionId: 'sess-1',
      session,
      requestUserId: 'user-1',
      projectId: 'proj-1',
      projectMachineId: 'mach-1',
    });
    assert.equal(r.action, 'proceed');
    // proceed した場合、session は必ず projectId/machineId が一致している
    // （= handleProjectConnect の candidates クエリの絞り込み条件と同一）
    assert.equal(session.projectId, 'proj-1');
    assert.equal(session.machineId, 'mach-1');
  });
});

describe('キルスイッチ（既定 ON、\'0\' のみ OFF）', () => {
  test('isWebCommandTargetEnabled', () => {
    assert.equal(isWebCommandTargetEnabled(undefined), true);
    assert.equal(isWebCommandTargetEnabled('1'), true);
    assert.equal(isWebCommandTargetEnabled('0'), false);
  });

  test('isSessionInfoSelfOnlyEnabled', () => {
    assert.equal(isSessionInfoSelfOnlyEnabled(undefined), true);
    assert.equal(isSessionInfoSelfOnlyEnabled('1'), true);
    assert.equal(isSessionInfoSelfOnlyEnabled('0'), false);
  });
});
