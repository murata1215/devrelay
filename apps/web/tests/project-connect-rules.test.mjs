import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { decideProjectSwitchPlan, planAfterSwitchFailure } from '../dist-test/lib/project-connect-rules.js';

const TRIGGERS = ['tab-select', 'after-close', 'server-select', 'mount-restore', 'reconnect'];

describe('decideProjectSwitchPlan', () => {
  for (const trigger of TRIGGERS) {
    test(`tab:null は全 trigger(${trigger}) で none 'no-tab'`, () => {
      const r = decideProjectSwitchPlan({ enabled: true, tab: null, trigger });
      assert.deepEqual(r, { kind: 'none', reason: 'no-tab' });
    });

    test(`kind:'cross' は全 trigger(${trigger}) で none 'cross-tab'`, () => {
      const r = decideProjectSwitchPlan({
        enabled: true,
        tab: { projectId: 'p1', sessionId: 's1', kind: 'cross' },
        trigger,
      });
      assert.deepEqual(r, { kind: 'none', reason: 'cross-tab' });
    });

    test(`enabled:false は全 trigger(${trigger}) で ws-connect（sessionId 省略）`, () => {
      const r = decideProjectSwitchPlan({
        enabled: false,
        tab: { projectId: 'p1', sessionId: 's1' },
        trigger,
      });
      assert.deepEqual(r, { kind: 'ws-connect', projectId: 'p1' });
    });
  }

  test("trigger:'reconnect' は sessionId 既知でも常に ws-connect（+ sessionId 同送）", () => {
    const r = decideProjectSwitchPlan({
      enabled: true,
      tab: { projectId: 'p1', sessionId: 's1' },
      trigger: 'reconnect',
    });
    assert.deepEqual(r, { kind: 'ws-connect', projectId: 'p1', sessionId: 's1' });
  });

  test("trigger:'reconnect' かつ sessionId 未確定は ws-connect（sessionId 省略）", () => {
    const r = decideProjectSwitchPlan({
      enabled: true,
      tab: { projectId: 'p1', sessionId: null },
      trigger: 'reconnect',
    });
    assert.deepEqual(r, { kind: 'ws-connect', projectId: 'p1' });
  });

  test('sessionId あり & reconnect 以外は rest-switch', () => {
    for (const trigger of ['tab-select', 'after-close', 'server-select', 'mount-restore']) {
      const r = decideProjectSwitchPlan({
        enabled: true,
        tab: { projectId: 'p1', sessionId: 's1' },
        trigger,
      });
      assert.deepEqual(r, { kind: 'rest-switch', projectId: 'p1', sessionId: 's1' });
    }
  });

  test('sessionId が null/undefined/空文字は ws-connect（sessionId キー無し）', () => {
    for (const sessionId of [null, undefined, '']) {
      const r = decideProjectSwitchPlan({
        enabled: true,
        tab: { projectId: 'p1', sessionId },
        trigger: 'tab-select',
      });
      assert.deepEqual(r, { kind: 'ws-connect', projectId: 'p1' });
    }
  });
});

describe('planAfterSwitchFailure', () => {
  test('404 は ws-connect（sessionId 無し）にフォールバックする', () => {
    const plan = { kind: 'rest-switch', projectId: 'p1', sessionId: 's1' };
    const r = planAfterSwitchFailure(plan, 404);
    assert.deepEqual(r, { kind: 'ws-connect', projectId: 'p1' });
  });

  test('500 は再試行しない（none switch-failed）', () => {
    const plan = { kind: 'rest-switch', projectId: 'p1', sessionId: 's1' };
    const r = planAfterSwitchFailure(plan, 500);
    assert.deepEqual(r, { kind: 'none', reason: 'switch-failed' });
  });

  test('rest-switch 以外の plan は恒等（status に関わらず変化しない）', () => {
    const wsPlan = { kind: 'ws-connect', projectId: 'p1' };
    assert.deepEqual(planAfterSwitchFailure(wsPlan, 404), wsPlan);
    const nonePlan = { kind: 'none', reason: 'no-tab' };
    assert.deepEqual(planAfterSwitchFailure(nonePlan, 500), nonePlan);
  });
});
