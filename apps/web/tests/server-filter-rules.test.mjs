import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  decideServerFollow,
  selectVisibleTabs,
} from '../dist-test/lib/server-filter-rules.js';

describe('decideServerFollow', () => {
  const servers = [
    { id: 's1', projectIds: ['a', 'b'] },
    { id: 's2', projectIds: ['c'] },
    { id: 'empty', projectIds: [] },
  ];

  test("intent: 'preview' は常に keep（アクティブサーバーがあっても属さないプロジェクトでも）", () => {
    const result = decideServerFollow({ activeServerId: 's1', servers, projectId: 'c', intent: 'preview' });
    assert.deepEqual(result, { action: 'keep' });
  });

  test("intent: 'explicit' でアクティブサーバーが無いなら keep", () => {
    const result = decideServerFollow({ activeServerId: null, servers, projectId: 'c', intent: 'explicit' });
    assert.deepEqual(result, { action: 'keep' });
  });

  test("intent: 'explicit' でアクティブサーバーが空（絞り込み意図なし）なら keep", () => {
    const result = decideServerFollow({ activeServerId: 'empty', servers, projectId: 'c', intent: 'explicit' });
    assert.deepEqual(result, { action: 'keep' });
  });

  test("intent: 'explicit' でプロジェクトが既にアクティブサーバーに属するなら keep", () => {
    const result = decideServerFollow({ activeServerId: 's1', servers, projectId: 'a', intent: 'explicit' });
    assert.deepEqual(result, { action: 'keep' });
  });

  test("intent: 'explicit' で属さないがプロジェクトを含む別サーバーがあれば switch", () => {
    const result = decideServerFollow({ activeServerId: 's1', servers, projectId: 'c', intent: 'explicit' });
    assert.deepEqual(result, { action: 'switch', serverId: 's2' });
  });

  test("intent: 'explicit' で属さずどのサーバーにも含まれないなら switch(null)（すべて）", () => {
    const result = decideServerFollow({ activeServerId: 's1', servers, projectId: 'z', intent: 'explicit' });
    assert.deepEqual(result, { action: 'switch', serverId: null });
  });
});

describe('selectVisibleTabs', () => {
  function tab(projectId, overrides = {}) {
    return { projectId, ...overrides };
  }

  test('絞り込みなし（null）なら全タブを返す', () => {
    const tabs = [tab('a'), tab('b'), tab('c')];
    const result = selectVisibleTabs({ tabs, activeServerProjectIds: null, activeTabId: 'a' });
    assert.strictEqual(result, tabs);
  });

  test('絞り込みなし（空配列＝絞り込み意図なし）なら全タブを返す', () => {
    const tabs = [tab('a'), tab('b')];
    const result = selectVisibleTabs({ tabs, activeServerProjectIds: [], activeTabId: 'a' });
    assert.strictEqual(result, tabs);
  });

  test('絞り込みありなら所属タブのみを返す', () => {
    const tabs = [tab('a'), tab('b'), tab('c')];
    const result = selectVisibleTabs({ tabs, activeServerProjectIds: ['a', 'c'], activeTabId: 'a' });
    assert.deepEqual(result.map(t => t.projectId), ['a', 'c']);
  });

  test('絞り込みありでもプレビュータブ（preview:true）は例外的に含まれる', () => {
    const tabs = [tab('a'), tab('b'), tab('preview-one', { preview: true })];
    const result = selectVisibleTabs({ tabs, activeServerProjectIds: ['a'], activeTabId: 'preview-one' });
    assert.deepEqual(result.map(t => t.projectId), ['a', 'preview-one']);
  });

  test('プレビュータブが昇格（preview:false）した後は絞り込みで隠れる', () => {
    const tabs = [tab('a'), tab('promoted', { preview: false })];
    const result = selectVisibleTabs({ tabs, activeServerProjectIds: ['a'], activeTabId: 'a' });
    assert.deepEqual(result.map(t => t.projectId), ['a']);
  });

  test('所属タブが1枚も無くてもプレビュータブだけは表示される（Pulse 覗き見で空に見えない）', () => {
    const tabs = [tab('preview-only', { preview: true })];
    const result = selectVisibleTabs({ tabs, activeServerProjectIds: ['a'], activeTabId: 'preview-only' });
    assert.deepEqual(result.map(t => t.projectId), ['preview-only']);
  });
});
