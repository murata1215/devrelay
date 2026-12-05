// プロジェクト設定サイクル（2026-12-05）: buildProjectSettingRows() の単体テスト。
// 端末は常に押せる、Sandbox/要約は既存の sandbox-toggle-rules / reply-summary-toggle-rules の
// 判定をそのまま引き継いでいることを固定する。

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { buildProjectSettingRows } from '../dist-test/lib/project-settings-rules.js';

describe('buildProjectSettingRows', () => {
  test('空プロジェクト一覧 → 空配列', () => {
    const rows = buildProjectSettingRows({
      sandboxSupported: true,
      sandboxReason: 'ok',
      replySummaryKeyConfigured: true,
      projects: [],
    });
    assert.deepEqual(rows, []);
  });

  test('displayName があればそちらを label に使う（無ければ name）', () => {
    const rows = buildProjectSettingRows({
      sandboxSupported: true,
      sandboxReason: 'ok',
      replySummaryKeyConfigured: true,
      projects: [
        { id: 'p1', name: 'devrelay', displayName: 'DevRelay 本体', terminalMode: false, sandboxEnabled: false, replySummaryEnabled: false },
        { id: 'p2', name: 'pixblog', displayName: null, terminalMode: false, sandboxEnabled: false, replySummaryEnabled: false },
      ],
    });
    assert.equal(rows[0].label, 'DevRelay 本体');
    assert.equal(rows[1].label, 'pixblog');
  });

  test('端末は Agent の対応状況によらず常に押せる', () => {
    const rows = buildProjectSettingRows({
      sandboxSupported: false,
      sandboxReason: 'unsupported',
      replySummaryKeyConfigured: false,
      projects: [
        { id: 'p1', name: 'devrelay', terminalMode: true, sandboxEnabled: false, replySummaryEnabled: false },
      ],
    });
    assert.deepEqual(rows[0].terminal, { enabled: true, clickable: true, titleKey: 'chat.terminalOn' });
  });

  test('Sandbox: マシン非対応・OFF → 押せない・chat.sandboxUnsupported', () => {
    const rows = buildProjectSettingRows({
      sandboxSupported: false,
      sandboxReason: 'unsupported',
      replySummaryKeyConfigured: true,
      projects: [
        { id: 'p1', name: 'devrelay', terminalMode: false, sandboxEnabled: false, replySummaryEnabled: false },
      ],
    });
    assert.deepEqual(rows[0].sandbox, { enabled: false, clickable: false, titleKey: 'chat.sandboxUnsupported' });
  });

  test('Sandbox: マシン非対応だが ON のプロジェクト → 押せる（行き止まりを作らない、既存ロジックの再利用）', () => {
    const rows = buildProjectSettingRows({
      sandboxSupported: false,
      sandboxReason: 'offline',
      replySummaryKeyConfigured: true,
      projects: [
        { id: 'p1', name: 'devrelay', terminalMode: false, sandboxEnabled: true, replySummaryEnabled: false },
      ],
    });
    assert.deepEqual(rows[0].sandbox, { enabled: true, clickable: true, titleKey: 'chat.sandboxOn' });
  });

  test('Sandbox: マシン対応・OFF → 押せる・chat.sandboxOff', () => {
    const rows = buildProjectSettingRows({
      sandboxSupported: true,
      sandboxReason: 'ok',
      replySummaryKeyConfigured: true,
      projects: [
        { id: 'p1', name: 'devrelay', terminalMode: false, sandboxEnabled: false, replySummaryEnabled: false },
      ],
    });
    assert.deepEqual(rows[0].sandbox, { enabled: false, clickable: true, titleKey: 'chat.sandboxOff' });
  });

  test('要約: 鍵未設定 → 常に押せる・chat.replySummaryNoKey（既存ロジックの再利用）', () => {
    const rows = buildProjectSettingRows({
      sandboxSupported: true,
      sandboxReason: 'ok',
      replySummaryKeyConfigured: false,
      projects: [
        { id: 'p1', name: 'devrelay', terminalMode: false, sandboxEnabled: false, replySummaryEnabled: true },
      ],
    });
    assert.deepEqual(rows[0].summary, { enabled: true, clickable: true, titleKey: 'chat.replySummaryNoKey' });
  });

  test('要約: 鍵設定済み・ON → 押せる・chat.replySummaryOn', () => {
    const rows = buildProjectSettingRows({
      sandboxSupported: true,
      sandboxReason: 'ok',
      replySummaryKeyConfigured: true,
      projects: [
        { id: 'p1', name: 'devrelay', terminalMode: false, sandboxEnabled: false, replySummaryEnabled: true },
      ],
    });
    assert.deepEqual(rows[0].summary, { enabled: true, clickable: true, titleKey: 'chat.replySummaryOn' });
  });

  test('複数プロジェクトを順序どおり変換する', () => {
    const rows = buildProjectSettingRows({
      sandboxSupported: true,
      sandboxReason: 'ok',
      replySummaryKeyConfigured: true,
      projects: [
        { id: 'p1', name: 'alpha', terminalMode: false, sandboxEnabled: false, replySummaryEnabled: false },
        { id: 'p2', name: 'beta', terminalMode: true, sandboxEnabled: true, replySummaryEnabled: true },
      ],
    });
    assert.equal(rows.length, 2);
    assert.equal(rows[0].projectId, 'p1');
    assert.equal(rows[1].projectId, 'p2');
  });
});
