// プロジェクト AI 選択サイクル（2026-12-06）: project-ai-rules.ts の単体テスト。
// 外部 import ゼロの純粋関数をコンパイル済み dist から直接 import する
// （既存 shared-investigation-rules.test.mjs と同じ流儀）。

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  isProjectAiEnabled,
  decideNewThreadAi,
  decideAiSwitchScope,
  decideAiToolSubstitutionWrite,
  normalizeDefaultAi,
} from '../dist/services/project-ai-rules.js';

describe('isProjectAiEnabled: 既定 ON（"0" のときだけ無効）', () => {
  test('未設定・"1"・その他の値は有効', () => {
    assert.equal(isProjectAiEnabled(undefined), true);
    assert.equal(isProjectAiEnabled('1'), true);
    assert.equal(isProjectAiEnabled('true'), true);
  });
  test('"0" のみ無効', () => {
    assert.equal(isProjectAiEnabled('0'), false);
  });
});

describe('decideNewThreadAi: 新スレッドの AI 決定', () => {
  test('有効時は常に projectDefaultAi（lastSessionAiTool を無視する）', () => {
    const result = decideNewThreadAi({
      projectDefaultAi: 'codex',
      lastSessionAiTool: 'claude',
      enabled: true,
    });
    assert.deepEqual(result, { aiTool: 'codex', source: 'project' });
  });

  test('有効時・lastSessionAiTool が null でも projectDefaultAi', () => {
    const result = decideNewThreadAi({
      projectDefaultAi: 'codex',
      lastSessionAiTool: null,
      enabled: true,
    });
    assert.deepEqual(result, { aiTool: 'codex', source: 'project' });
  });

  test('無効時（キルスイッチ OFF）は従来どおり lastSessionAiTool を優先', () => {
    const result = decideNewThreadAi({
      projectDefaultAi: 'codex',
      lastSessionAiTool: 'claude',
      enabled: false,
    });
    assert.deepEqual(result, { aiTool: 'claude', source: 'lastThread' });
  });

  test('無効時・lastSessionAiTool が null なら projectDefaultAi にフォールバック', () => {
    const result = decideNewThreadAi({
      projectDefaultAi: 'codex',
      lastSessionAiTool: null,
      enabled: false,
    });
    assert.deepEqual(result, { aiTool: 'codex', source: 'project' });
  });
});

describe('decideAiSwitchScope: a（project）/ a!（thread）の書き込み範囲', () => {
  test('scope 未指定 = project（従来の a と同じ、両方書く）', () => {
    assert.deepEqual(decideAiSwitchScope({ scope: undefined }), {
      writeSession: true,
      writeProjectDefault: true,
    });
  });
  test("scope='project' は両方書く", () => {
    assert.deepEqual(decideAiSwitchScope({ scope: 'project' }), {
      writeSession: true,
      writeProjectDefault: true,
    });
  });
  test("scope='thread' はセッションのみ（プロジェクトの既定は変えない）", () => {
    assert.deepEqual(decideAiSwitchScope({ scope: 'thread' }), {
      writeSession: true,
      writeProjectDefault: false,
    });
  });
});

describe('decideAiToolSubstitutionWrite: Agent の無断差し替え報告で席を書き換えるか', () => {
  test('有効時（既定）は書き換えない', () => {
    assert.equal(decideAiToolSubstitutionWrite({ enabled: true }), false);
  });
  test('無効時（キルスイッチ OFF）は従来どおり書き換える', () => {
    assert.equal(decideAiToolSubstitutionWrite({ enabled: false }), true);
  });
});

describe('normalizeDefaultAi: REST 入力検証', () => {
  test('有効な名前・在庫チェック対象外（availableAiTools 空）なら ok', () => {
    assert.deepEqual(normalizeDefaultAi('codex', []), { ok: true, aiTool: 'codex' });
  });

  test('有効な名前・在庫にあれば ok', () => {
    assert.deepEqual(normalizeDefaultAi('codex', ['claude', 'codex']), { ok: true, aiTool: 'codex' });
  });

  test('有効な名前だが在庫に無ければ unavailable', () => {
    assert.deepEqual(normalizeDefaultAi('codex', ['claude']), { ok: false, reason: 'unavailable' });
  });

  test('未知の名前は invalid（在庫チェックより先に判定する）', () => {
    assert.deepEqual(normalizeDefaultAi('chatgpt', []), { ok: false, reason: 'invalid' });
    assert.deepEqual(normalizeDefaultAi('chatgpt', ['chatgpt']), { ok: false, reason: 'invalid' });
  });

  test('文字列以外は invalid', () => {
    assert.deepEqual(normalizeDefaultAi(123, []), { ok: false, reason: 'invalid' });
    assert.deepEqual(normalizeDefaultAi(undefined, []), { ok: false, reason: 'invalid' });
    assert.deepEqual(normalizeDefaultAi(null, []), { ok: false, reason: 'invalid' });
  });
});
