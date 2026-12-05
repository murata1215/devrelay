// 要約スイッチサイクル（2026-11-28）: decideReplySummaryToggle() の単体テスト。
// 鍵未設定なら ON/OFF に関わらず案内を優先することを固定する。

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { decideReplySummaryToggle } from '../dist-test/lib/reply-summary-toggle-rules.js';

describe('decideReplySummaryToggle', () => {
  test('keyConfigured=true・replySummaryEnabled=false → chat.replySummaryOff', () => {
    const decision = decideReplySummaryToggle({ replySummaryEnabled: false, keyConfigured: true });
    assert.deepEqual(decision, { titleKey: 'chat.replySummaryOff' });
  });

  test('keyConfigured=true・replySummaryEnabled=true → chat.replySummaryOn', () => {
    const decision = decideReplySummaryToggle({ replySummaryEnabled: true, keyConfigured: true });
    assert.deepEqual(decision, { titleKey: 'chat.replySummaryOn' });
  });

  test('keyConfigured=false・replySummaryEnabled=false → chat.replySummaryNoKey（ON/OFFより案内を優先）', () => {
    const decision = decideReplySummaryToggle({ replySummaryEnabled: false, keyConfigured: false });
    assert.deepEqual(decision, { titleKey: 'chat.replySummaryNoKey' });
  });

  test('keyConfigured=false・replySummaryEnabled=true → chat.replySummaryNoKey（ON のまま鍵が無くなった場合も案内）', () => {
    const decision = decideReplySummaryToggle({ replySummaryEnabled: true, keyConfigured: false });
    assert.deepEqual(decision, { titleKey: 'chat.replySummaryNoKey' });
  });
});
