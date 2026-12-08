// 機能設定の組織単位化（2026-12-08）: org-feature-defaults.ts の純関数テスト。

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseOrgFeatureDefaults,
  serializeOrgFeatureDefaults,
  isValidOrgFeatureValue,
  isOrgFeatureControlEnabled,
  decideOrgFlag,
  pickOrgNumberRaw,
  computeEffectiveOrgFeatures,
  applyOrgFeaturePatch,
} from '../dist/services/org-feature-defaults.js';

describe('parse / serialize', () => {
  test('null・壊れた JSON・配列は空（fail-open = 環境変数に従う）', () => {
    for (const raw of [null, undefined, '', '{', '[1]', '"x"']) {
      assert.deepEqual(parseOrgFeatureDefaults(raw), {});
    }
  });
  test('不明キー・型違い・範囲外は無視して残りを使う', () => {
    const raw = JSON.stringify({ crossTeam: true, crossTeamPublish: '1', unknown: true, shareTtlDays: 0, crossAskResumeTtlDays: 0, crossAskResumeMaxTurns: 1 });
    assert.deepEqual(parseOrgFeatureDefaults(raw), { crossTeam: true, crossAskResumeTtlDays: 0 });
  });
  test('何も無ければ null で保存する', () => {
    assert.equal(serializeOrgFeatureDefaults({}), null);
    assert.equal(serializeOrgFeatureDefaults({ unknown: 1 }), null);
    assert.equal(serializeOrgFeatureDefaults({ responseShare: false }), '{"responseShare":false}');
  });
});

describe('値の検証', () => {
  test('boolean キーは真偽値のみ', () => {
    assert.equal(isValidOrgFeatureValue('crossTeam', false), true);
    assert.equal(isValidOrgFeatureValue('crossTeam', 0), false);
  });
  test('数値キーは範囲内の整数のみ（0 は resume 系だけ）', () => {
    assert.equal(isValidOrgFeatureValue('shareTtlDays', 365), true);
    assert.equal(isValidOrgFeatureValue('shareTtlDays', 366), false);
    assert.equal(isValidOrgFeatureValue('shareTtlDays', 1.5), false);
    assert.equal(isValidOrgFeatureValue('shareTtlDays', 0), false);
    assert.equal(isValidOrgFeatureValue('crossAskResumeMaxTurns', 0), true);
    assert.equal(isValidOrgFeatureValue('crossAskResumeMaxTurns', 500), true);
  });
});

describe('優先順位', () => {
  test('組織の指定があれば環境変数より優先（false も指定扱い）', () => {
    assert.equal(decideOrgFlag(true, false), true);
    assert.equal(decideOrgFlag(false, true), false);
    assert.equal(decideOrgFlag(undefined, true), true);
  });
  test('数値は組織 → 環境変数の raw', () => {
    assert.equal(pickOrgNumberRaw(0, '14'), '0');
    assert.equal(pickOrgNumberRaw(undefined, '14'), '14');
  });
  test('キルスイッチは 0 のときだけ無効', () => {
    assert.equal(isOrgFeatureControlEnabled(undefined), true);
    assert.equal(isOrgFeatureControlEnabled('0'), false);
  });
  test('実際の適用値: 組織が env を上書きし、未指定は env/既定のまま', () => {
    const env = { DEVRELAY_CROSS_TEAM: '1', DEVRELAY_SHARE_TTL_DAYS: '3' };
    const eff = computeEffectiveOrgFeatures({ crossTeam: false, responseShare: true }, env);
    assert.equal(eff.crossTeam, false);
    assert.equal(eff.responseShare, true);
    assert.equal(eff.crossTeamPublish, false);
    assert.equal(eff.crossAskResumeTtlDays, 14);
    assert.equal(eff.crossAskResumeMaxTurns, 40);
    assert.equal(eff.shareTtlDays, 3);
    assert.equal(computeEffectiveOrgFeatures({ shareTtlDays: 7 }, env).shareTtlDays, 7);
  });
});

describe('部分更新', () => {
  test('指定キーだけ更新し、null は削除', () => {
    const r = applyOrgFeaturePatch({ crossTeam: true, shareTtlDays: 7 }, { shareTtlDays: null, responseShare: true });
    assert.deepEqual(r, { ok: true, next: { crossTeam: true, responseShare: true } });
  });
  test('不正値・不明キーは何も変えずにエラー', () => {
    assert.deepEqual(applyOrgFeaturePatch({}, { shareTtlDays: 999 }), { ok: false, key: 'shareTtlDays' });
    assert.deepEqual(applyOrgFeaturePatch({}, { foo: true }), { ok: false, key: 'foo' });
  });
});
