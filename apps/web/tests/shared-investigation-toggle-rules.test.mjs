// 共用調査モードサイクル（2026-12-05）: decideSharedInvestigationToggle() の単体テスト。
// Agent 非対応なら ON/OFF に関わらず案内を優先することを固定する（Sandbox と異なり
// 常にクリック可能＝行き止まりを作る判定自体が無いことも固定する）。

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { decideSharedInvestigationToggle } from '../dist-test/lib/shared-investigation-toggle-rules.js';

describe('decideSharedInvestigationToggle', () => {
  test('supported=true・sharedInvestigation=false → chat.sharedInvestigationOff', () => {
    const decision = decideSharedInvestigationToggle({ sharedInvestigation: false, supported: true });
    assert.deepEqual(decision, { titleKey: 'chat.sharedInvestigationOff' });
  });

  test('supported=true・sharedInvestigation=true → chat.sharedInvestigationOn', () => {
    const decision = decideSharedInvestigationToggle({ sharedInvestigation: true, supported: true });
    assert.deepEqual(decision, { titleKey: 'chat.sharedInvestigationOn' });
  });

  test('supported=false・sharedInvestigation=false → chat.sharedInvestigationUnsupported（ON/OFFより案内を優先）', () => {
    const decision = decideSharedInvestigationToggle({ sharedInvestigation: false, supported: false });
    assert.deepEqual(decision, { titleKey: 'chat.sharedInvestigationUnsupported' });
  });

  test('supported=false・sharedInvestigation=true でも chat.sharedInvestigationUnsupported（ON の既存状態でも案内を優先）', () => {
    const decision = decideSharedInvestigationToggle({ sharedInvestigation: true, supported: false });
    assert.deepEqual(decision, { titleKey: 'chat.sharedInvestigationUnsupported' });
  });
});
