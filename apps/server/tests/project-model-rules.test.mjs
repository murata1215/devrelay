// プロジェクトモデル固定サイクル（2026-12-07）: 固定モデルの優先順位・値の解決・`l` の解析を固定する。

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { isProjectModelEnabled, decideScopedModel, resolvePinValue } from '../dist/services/project-model-rules.js';
import { parseCommand } from '../dist/services/command-parser.js';

const pins = { enabled: true, resolvedAiTool: 'opencode', sessionAiTool: 'opencode', projectAiTool: 'opencode' };

describe('decideScopedModel', () => {
  test('スレッド固定がプロジェクト固定より優先', () => {
    assert.deepEqual(decideScopedModel({ ...pins, sessionModel: 't', projectModel: 'p' }), { model: 't', source: 'thread' });
    assert.deepEqual(decideScopedModel({ ...pins, projectModel: 'p' }), { model: 'p', source: 'project' });
    assert.equal(decideScopedModel(pins), null);
  });

  test('実際に動く AI が違う固定は使わない（a! や無断差し替え）', () => {
    assert.equal(decideScopedModel({ ...pins, resolvedAiTool: 'claude', sessionModel: 't', projectModel: 'p' }), null);
    assert.deepEqual(
      decideScopedModel({ ...pins, resolvedAiTool: 'claude', sessionAiTool: 'claude', sessionModel: 'opus', projectModel: 'p' }),
      { model: 'opus', source: 'thread' },
    );
  });

  test('キルスイッチ', () => {
    assert.equal(isProjectModelEnabled(undefined), true);
    assert.equal(isProjectModelEnabled('0'), false);
    assert.equal(decideScopedModel({ ...pins, enabled: false, projectModel: 'p' }), null);
  });
});

describe('resolvePinValue', () => {
  const ids = ['opencode-go/glm-5.3-flash', 'opencode-go/glm-5.3', 'opencode-go/kimi-k3.1-pro'];

  test('番号・完全一致・後ろ部分・前方一致', () => {
    assert.equal(resolvePinValue('3', ids).model, ids[2]);
    assert.equal(resolvePinValue('opencode-go/glm-5.3', ids).model, ids[1]);
    assert.equal(resolvePinValue('glm-5.3', ids).model, ids[1]);
    assert.equal(resolvePinValue('kimi', ids).model, ids[2]);
  });

  test('複数一致・範囲外・危険文字・個人設定の書式は拒否', () => {
    assert.equal(resolvePinValue('glm', ids).reason, 'ambiguous');
    assert.equal(resolvePinValue('9', ids).reason, 'outOfRange');
    assert.equal(resolvePinValue('a;b', ids).reason, 'unsafe');
    assert.equal(resolvePinValue('plan:haiku', ids).reason, 'scopedSyntax');
  });

  test('一覧外の ID は inCatalog=false で許可', () => {
    assert.deepEqual(resolvePinValue('opencode-go/new-model', ids), { ok: true, model: 'opencode-go/new-model', inCatalog: false });
  });
});

describe('parseCommand: l / l!', () => {
  const ctx = { userId: 'u', platform: 'web', chatId: 'c' };
  const p = (s) => parseCommand(s, ctx);

  test('固定と解除', () => {
    assert.deepEqual(p('l 3'), { type: 'model:pin', scope: 'project', value: '3' });
    assert.deepEqual(p('l sonnet'), { type: 'model:pin', scope: 'project', value: 'sonnet' });
    assert.deepEqual(p('l off'), { type: 'model:pin', scope: 'project', value: null });
    assert.deepEqual(p('l! glm-5.3'), { type: 'model:pin', scope: 'thread', value: 'glm-5.3' });
    assert.deepEqual(p('l! off'), { type: 'model:pin', scope: 'thread', value: null });
    assert.deepEqual(p('l!'), { type: 'model:list', scope: 'thread' });
  });

  test('個人設定は l me:、旧書式は legacy 付きで個人設定のまま', () => {
    assert.deepEqual(p('l me:sonnet'), { type: 'model:set', target: 'both', model: 'sonnet' });
    assert.deepEqual(p('l me:plan:haiku'), { type: 'model:set', target: 'plan', model: 'haiku' });
    assert.deepEqual(p('l plan:haiku'), { type: 'model:set', target: 'plan', model: 'haiku', legacy: true });
    assert.equal(p('l codex:gpt-6-sol').legacy, true);
    assert.deepEqual(p('l codex'), { type: 'model:list', tool: 'codex' });
  });

  test('DEVRELAY_PROJECT_MODEL=0 は従来どおり個人設定', () => {
    process.env.DEVRELAY_PROJECT_MODEL = '0';
    try {
      assert.deepEqual(p('l sonnet'), { type: 'model:set', target: 'both', model: 'sonnet' });
    } finally {
      delete process.env.DEVRELAY_PROJECT_MODEL;
    }
  });
});
