// Usage（コスト集計）サイクル: services/usage-rules.ts の単体テスト（dist を直接 import）。

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  isUsageEnabled,
  isPlausibleSignageToken,
  parseSignageInnerAxis,
  usageDisplayName,
  usageThreadTitle,
  isUsageSubscriptionExcluded,
  decideUsageCaseMode,
} from '../dist/services/usage-rules.js';

test('isUsageEnabled: 既定 ON、"0" のときだけ OFF', () => {
  assert.equal(isUsageEnabled(undefined), true);
  assert.equal(isUsageEnabled('1'), true);
  assert.equal(isUsageEnabled(''), true);
  assert.equal(isUsageEnabled('0'), false);
});

test('isPlausibleSignageToken: base64url 32 文字以上のみ', () => {
  assert.equal(isPlausibleSignageToken('a'.repeat(32)), true);
  assert.equal(isPlausibleSignageToken('Ab-_'.repeat(8)), true);
  assert.equal(isPlausibleSignageToken('short'), false);
  assert.equal(isPlausibleSignageToken("x' OR 1=1 --".padEnd(40, 'x')), false);
  assert.equal(isPlausibleSignageToken(undefined), false);
});

test('parseSignageInnerAxis: 既定は案件別', () => {
  assert.equal(parseSignageInnerAxis(undefined), 'case');
  assert.equal(parseSignageInnerAxis('user'), 'user');
  assert.equal(parseSignageInnerAxis('project'), 'project');
  assert.equal(parseSignageInnerAxis('group'), 'case');
});

test('usageDisplayName: 名前 → メールの @ より前 → id（メール全体は出さない）', () => {
  assert.equal(usageDisplayName({ id: 'u1', name: ' 村田 ', email: 'murata-k@example.jp' }), '村田');
  assert.equal(usageDisplayName({ id: 'u1', name: null, email: 'murata-k@example.jp' }), 'murata-k');
  assert.equal(usageDisplayName({ id: 'u1', name: null, email: null }), 'u1');
});

test('usageThreadTitle: タイトル優先、無ければ先頭発言 + 開始日（JST）', () => {
  const started = new Date('2026-11-03T16:00:00.000Z'); // JST 11/04 01:00
  assert.equal(usageThreadTitle('スレッド名a', 'x', started), 'スレッド名a');
  assert.equal(usageThreadTitle(null, '  ログ画面の\n不具合を直して ', started), 'ログ画面の 不具合を直して (11/04)');
  assert.equal(usageThreadTitle('', null, started), '(無題) 11/04');
  assert.ok(usageThreadTitle(null, 'あ'.repeat(50), started).includes('…'));
});

test('isUsageSubscriptionExcluded: 既定 ON（サブスク除外）、"0" のときだけ従来どおり全合算', () => {
  assert.equal(isUsageSubscriptionExcluded(undefined), true);
  assert.equal(isUsageSubscriptionExcluded('1'), true);
  assert.equal(isUsageSubscriptionExcluded(''), true);
  assert.equal(isUsageSubscriptionExcluded('0'), false);
});

test('decideUsageCaseMode: 組織設定 > 新env > 旧env(1=required) > 既定optional', () => {
  // 1. 組織設定が最優先（他がどうであっても）
  assert.equal(
    decideUsageCaseMode({ orgMode: 'hidden', envMode: 'required', legacyRequired: '1' }),
    'hidden',
  );
  assert.equal(
    decideUsageCaseMode({ orgMode: 'required', envMode: undefined, legacyRequired: undefined }),
    'required',
  );

  // 2. 組織設定が無い（null/未設定/不正値）なら新 env
  assert.equal(
    decideUsageCaseMode({ orgMode: null, envMode: 'hidden', legacyRequired: '1' }),
    'hidden',
  );
  assert.equal(
    decideUsageCaseMode({ orgMode: undefined, envMode: 'optional', legacyRequired: undefined }),
    'optional',
  );
  // 組織設定が不正な文字列でも次段へ（fail-open）
  assert.equal(
    decideUsageCaseMode({ orgMode: 'invalid', envMode: 'required', legacyRequired: undefined }),
    'required',
  );

  // 3. 新 env も無ければ旧 env（'1' のときだけ required）
  assert.equal(
    decideUsageCaseMode({ orgMode: null, envMode: undefined, legacyRequired: '1' }),
    'required',
  );
  assert.equal(
    decideUsageCaseMode({ orgMode: null, envMode: undefined, legacyRequired: '0' }),
    'optional',
  );

  // 4. どれも無ければ既定 optional（本サイクル導入前と同じ挙動）
  assert.equal(
    decideUsageCaseMode({ orgMode: null, envMode: undefined, legacyRequired: undefined }),
    'optional',
  );
  assert.equal(
    decideUsageCaseMode({ orgMode: undefined, envMode: 'invalid', legacyRequired: undefined }),
    'optional',
  );
});
