// 共用調査モードサイクル（2026-12-05）: shared-investigation-rules.ts の単体テスト。
// 外部 import ゼロの純粋関数をコンパイル済み dist から直接 import する
// （既存 sandbox-dispatch-rules.test.mjs / cross-ask-isolation-rules.test.mjs と同じ流儀）。

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  decideSharedInvestigation,
  parseSharedInvestigationTools,
  isSharedInvestigationEnabled,
} from '../dist/services/shared-investigation-rules.js';

describe('isSharedInvestigationEnabled: 既定 OFF（DEVRELAY_CROSS_TEAM と同じ方向）', () => {
  test('"1" のみ有効', () => {
    assert.equal(isSharedInvestigationEnabled('1'), true);
  });
  test('未設定・"0"・その他の値は無効', () => {
    assert.equal(isSharedInvestigationEnabled(undefined), false);
    assert.equal(isSharedInvestigationEnabled('0'), false);
    assert.equal(isSharedInvestigationEnabled('true'), false);
  });
});

describe('parseSharedInvestigationTools: 改行区切りのパース', () => {
  test('null/undefined/空文字は空配列', () => {
    assert.deepEqual(parseSharedInvestigationTools(null), []);
    assert.deepEqual(parseSharedInvestigationTools(undefined), []);
    assert.deepEqual(parseSharedInvestigationTools(''), []);
  });

  test('空行・前後空白を除去する', () => {
    const raw = '\nBash(node .tools/dbq/q.js *)\n\n  Bash(echo hi)  \n';
    assert.deepEqual(parseSharedInvestigationTools(raw), [
      'Bash(node .tools/dbq/q.js *)',
      'Bash(echo hi)',
    ]);
  });

  test('1行だけでも配列になる', () => {
    assert.deepEqual(parseSharedInvestigationTools('Bash(ls *)'), ['Bash(ls *)']);
  });
});

describe('decideSharedInvestigation: 4条件の AND（1つでも欠ければ bashAllowed:false）', () => {
  const base = {
    envEnabled: true,
    projectEnabled: true,
    toolsRaw: 'Bash(node .tools/dbq/q.js *)',
    capabilityDeclared: true,
  };

  test('全部揃えば bashAllowed:true、rules はパース結果', () => {
    const decision = decideSharedInvestigation(base);
    assert.deepEqual(decision, { bashAllowed: true, rules: ['Bash(node .tools/dbq/q.js *)'] });
  });

  test('envEnabled=false → bashAllowed:false', () => {
    const decision = decideSharedInvestigation({ ...base, envEnabled: false });
    assert.deepEqual(decision, { bashAllowed: false });
  });

  test('projectEnabled=false → bashAllowed:false', () => {
    const decision = decideSharedInvestigation({ ...base, projectEnabled: false });
    assert.deepEqual(decision, { bashAllowed: false });
  });

  test('capabilityDeclared=false → bashAllowed:false（ask 自体の拒否ではなく縮退）', () => {
    const decision = decideSharedInvestigation({ ...base, capabilityDeclared: false });
    assert.deepEqual(decision, { bashAllowed: false });
  });

  test('toolsRaw が空/null → フラグ全部 ON でも bashAllowed:false（fail-closed）', () => {
    assert.deepEqual(decideSharedInvestigation({ ...base, toolsRaw: null }), { bashAllowed: false });
    assert.deepEqual(decideSharedInvestigation({ ...base, toolsRaw: '' }), { bashAllowed: false });
    assert.deepEqual(decideSharedInvestigation({ ...base, toolsRaw: '\n\n  \n' }), { bashAllowed: false });
  });

  test('複数ルールも正しく配列になる', () => {
    const decision = decideSharedInvestigation({
      ...base,
      toolsRaw: 'Bash(node .tools/dbq/q.js *)\nBash(ls *)',
    });
    assert.deepEqual(decision, {
      bashAllowed: true,
      rules: ['Bash(node .tools/dbq/q.js *)', 'Bash(ls *)'],
    });
  });

  test('判定順序: capabilityDeclared が true でも envEnabled/projectEnabled が false なら、ツール欄の中身を見ずに false', () => {
    // toolsRaw が不正（null）でも、envEnabled/projectEnabled の時点で先に false 確定することを固定する
    const decision = decideSharedInvestigation({ ...base, envEnabled: false, toolsRaw: null });
    assert.deepEqual(decision, { bashAllowed: false });
  });
});
