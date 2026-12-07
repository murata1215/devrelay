// プロジェクト設定サイクル（2026-12-05）: buildProjectSettingRows() の単体テスト。
// 端末は常に押せる、Sandbox/要約/共用調査は既存の sandbox-toggle-rules /
// reply-summary-toggle-rules / shared-investigation-toggle-rules の判定をそのまま引き継いでいることを固定する。
// プロジェクト AI 選択サイクル（2026-12-06）: `ai` 列（decideProjectAiSelect() の結果）も固定する。

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { buildProjectSettingRows } from '../dist-test/lib/project-settings-rules.js';

const KNOWN_AI_TOOLS = ['claude', 'gemini', 'codex', 'aider', 'devin', 'opencode'];

describe('buildProjectSettingRows', () => {
  test('空プロジェクト一覧 → 空配列', () => {
    const rows = buildProjectSettingRows({
      sandboxSupported: true,
      sandboxReason: 'ok',
      replySummaryKeyConfigured: true,
      sharedInvestigationSupported: true,
      availableAiTools: ['claude'],
      knownAiTools: KNOWN_AI_TOOLS,
      projects: [],
    });
    assert.deepEqual(rows, []);
  });

  test('displayName があればそちらを label に使う（無ければ name）', () => {
    const rows = buildProjectSettingRows({
      sandboxSupported: true,
      sandboxReason: 'ok',
      replySummaryKeyConfigured: true,
      sharedInvestigationSupported: true,
      availableAiTools: ['claude'],
      knownAiTools: KNOWN_AI_TOOLS,
      projects: [
        { id: 'p1', name: 'devrelay', displayName: 'DevRelay 本体', terminalMode: false, sandboxEnabled: false, replySummaryEnabled: false, sharedInvestigation: false, sharedInvestigationTools: '', defaultAi: 'claude' },
        { id: 'p2', name: 'pixblog', displayName: null, terminalMode: false, sandboxEnabled: false, replySummaryEnabled: false, sharedInvestigation: false, sharedInvestigationTools: '', defaultAi: 'claude' },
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
      sharedInvestigationSupported: false,
      availableAiTools: [],
      knownAiTools: KNOWN_AI_TOOLS,
      projects: [
        { id: 'p1', name: 'devrelay', terminalMode: true, sandboxEnabled: false, replySummaryEnabled: false, sharedInvestigation: false, sharedInvestigationTools: '', defaultAi: 'claude' },
      ],
    });
    assert.deepEqual(rows[0].terminal, { enabled: true, clickable: true, titleKey: 'chat.terminalOn' });
  });

  test('Sandbox: マシン非対応・OFF → 押せない・chat.sandboxUnsupported', () => {
    const rows = buildProjectSettingRows({
      sandboxSupported: false,
      sandboxReason: 'unsupported',
      replySummaryKeyConfigured: true,
      sharedInvestigationSupported: true,
      availableAiTools: ['claude'],
      knownAiTools: KNOWN_AI_TOOLS,
      projects: [
        { id: 'p1', name: 'devrelay', terminalMode: false, sandboxEnabled: false, replySummaryEnabled: false, sharedInvestigation: false, sharedInvestigationTools: '', defaultAi: 'claude' },
      ],
    });
    assert.deepEqual(rows[0].sandbox, { enabled: false, clickable: false, titleKey: 'chat.sandboxUnsupported' });
  });

  test('Sandbox: マシン非対応だが ON のプロジェクト → 押せる（行き止まりを作らない、既存ロジックの再利用）', () => {
    const rows = buildProjectSettingRows({
      sandboxSupported: false,
      sandboxReason: 'offline',
      replySummaryKeyConfigured: true,
      sharedInvestigationSupported: true,
      availableAiTools: [],
      knownAiTools: KNOWN_AI_TOOLS,
      projects: [
        { id: 'p1', name: 'devrelay', terminalMode: false, sandboxEnabled: true, replySummaryEnabled: false, sharedInvestigation: false, sharedInvestigationTools: '', defaultAi: 'claude' },
      ],
    });
    assert.deepEqual(rows[0].sandbox, { enabled: true, clickable: true, titleKey: 'chat.sandboxOn' });
  });

  test('Sandbox: マシン対応・OFF → 押せる・chat.sandboxOff', () => {
    const rows = buildProjectSettingRows({
      sandboxSupported: true,
      sandboxReason: 'ok',
      replySummaryKeyConfigured: true,
      sharedInvestigationSupported: true,
      availableAiTools: ['claude'],
      knownAiTools: KNOWN_AI_TOOLS,
      projects: [
        { id: 'p1', name: 'devrelay', terminalMode: false, sandboxEnabled: false, replySummaryEnabled: false, sharedInvestigation: false, sharedInvestigationTools: '', defaultAi: 'claude' },
      ],
    });
    assert.deepEqual(rows[0].sandbox, { enabled: false, clickable: true, titleKey: 'chat.sandboxOff' });
  });

  test('要約: 鍵未設定 → 常に押せる・chat.replySummaryNoKey（既存ロジックの再利用）', () => {
    const rows = buildProjectSettingRows({
      sandboxSupported: true,
      sandboxReason: 'ok',
      replySummaryKeyConfigured: false,
      sharedInvestigationSupported: true,
      availableAiTools: ['claude'],
      knownAiTools: KNOWN_AI_TOOLS,
      projects: [
        { id: 'p1', name: 'devrelay', terminalMode: false, sandboxEnabled: false, replySummaryEnabled: true, sharedInvestigation: false, sharedInvestigationTools: '', defaultAi: 'claude' },
      ],
    });
    assert.deepEqual(rows[0].summary, { enabled: true, clickable: true, titleKey: 'chat.replySummaryNoKey' });
  });

  test('要約: 鍵設定済み・ON → 押せる・chat.replySummaryOn', () => {
    const rows = buildProjectSettingRows({
      sandboxSupported: true,
      sandboxReason: 'ok',
      replySummaryKeyConfigured: true,
      sharedInvestigationSupported: true,
      availableAiTools: ['claude'],
      knownAiTools: KNOWN_AI_TOOLS,
      projects: [
        { id: 'p1', name: 'devrelay', terminalMode: false, sandboxEnabled: false, replySummaryEnabled: true, sharedInvestigation: false, sharedInvestigationTools: '', defaultAi: 'claude' },
      ],
    });
    assert.deepEqual(rows[0].summary, { enabled: true, clickable: true, titleKey: 'chat.replySummaryOn' });
  });

  test('共用調査: Agent 非対応・OFF → 押せる（常時クリック可）・chat.sharedInvestigationUnsupported', () => {
    const rows = buildProjectSettingRows({
      sandboxSupported: true,
      sandboxReason: 'ok',
      replySummaryKeyConfigured: true,
      sharedInvestigationSupported: false,
      availableAiTools: ['claude'],
      knownAiTools: KNOWN_AI_TOOLS,
      projects: [
        { id: 'p1', name: 'devrelay', terminalMode: false, sandboxEnabled: false, replySummaryEnabled: false, sharedInvestigation: false, sharedInvestigationTools: '', defaultAi: 'claude' },
      ],
    });
    assert.deepEqual(rows[0].sharedInvestigation, { enabled: false, clickable: true, titleKey: 'chat.sharedInvestigationUnsupported' });
  });

  test('共用調査: Agent 対応・ON → 押せる・chat.sharedInvestigationOn', () => {
    const rows = buildProjectSettingRows({
      sandboxSupported: true,
      sandboxReason: 'ok',
      replySummaryKeyConfigured: true,
      sharedInvestigationSupported: true,
      availableAiTools: ['claude'],
      knownAiTools: KNOWN_AI_TOOLS,
      projects: [
        { id: 'p1', name: 'devrelay', terminalMode: false, sandboxEnabled: false, replySummaryEnabled: false, sharedInvestigation: true, sharedInvestigationTools: 'Bash(node .tools/dbq/q.js *)', defaultAi: 'claude' },
      ],
    });
    assert.deepEqual(rows[0].sharedInvestigation, { enabled: true, clickable: true, titleKey: 'chat.sharedInvestigationOn' });
    assert.equal(rows[0].sharedInvestigationTools, 'Bash(node .tools/dbq/q.js *)');
  });

  test('共用調査: Agent 対応・OFF → 押せる・chat.sharedInvestigationOff', () => {
    const rows = buildProjectSettingRows({
      sandboxSupported: true,
      sandboxReason: 'ok',
      replySummaryKeyConfigured: true,
      sharedInvestigationSupported: true,
      availableAiTools: ['claude'],
      knownAiTools: KNOWN_AI_TOOLS,
      projects: [
        { id: 'p1', name: 'devrelay', terminalMode: false, sandboxEnabled: false, replySummaryEnabled: false, sharedInvestigation: false, sharedInvestigationTools: '', defaultAi: 'claude' },
      ],
    });
    assert.deepEqual(rows[0].sharedInvestigation, { enabled: false, clickable: true, titleKey: 'chat.sharedInvestigationOff' });
  });

  test('AI: availableAiTools が非空なら、それが選択肢になる（現在値を含む）', () => {
    const rows = buildProjectSettingRows({
      sandboxSupported: true,
      sandboxReason: 'ok',
      replySummaryKeyConfigured: true,
      sharedInvestigationSupported: true,
      availableAiTools: ['claude', 'codex'],
      knownAiTools: KNOWN_AI_TOOLS,
      projects: [
        { id: 'p1', name: 'devrelay', terminalMode: false, sandboxEnabled: false, replySummaryEnabled: false, sharedInvestigation: false, sharedInvestigationTools: '', defaultAi: 'codex' },
      ],
    });
    assert.deepEqual(rows[0].ai, {
      value: 'codex',
      options: ['claude', 'codex'],
      availabilityUnknown: false,
      titleKey: 'chat.defaultAiHint',
    });
  });

  test('AI: availableAiTools が空（オフライン）なら既知の全ツールが選択肢になる', () => {
    const rows = buildProjectSettingRows({
      sandboxSupported: true,
      sandboxReason: 'offline',
      replySummaryKeyConfigured: true,
      sharedInvestigationSupported: true,
      availableAiTools: [],
      knownAiTools: KNOWN_AI_TOOLS,
      projects: [
        { id: 'p1', name: 'devrelay', terminalMode: false, sandboxEnabled: false, replySummaryEnabled: false, sharedInvestigation: false, sharedInvestigationTools: '', defaultAi: 'claude' },
      ],
    });
    assert.deepEqual(rows[0].ai, {
      value: 'claude',
      options: KNOWN_AI_TOOLS,
      availabilityUnknown: true,
      titleKey: 'chat.defaultAiHintUnknown',
    });
  });

  test('複数プロジェクトを順序どおり変換する', () => {
    const rows = buildProjectSettingRows({
      sandboxSupported: true,
      sandboxReason: 'ok',
      replySummaryKeyConfigured: true,
      sharedInvestigationSupported: true,
      availableAiTools: ['claude'],
      knownAiTools: KNOWN_AI_TOOLS,
      projects: [
        { id: 'p1', name: 'alpha', terminalMode: false, sandboxEnabled: false, replySummaryEnabled: false, sharedInvestigation: false, sharedInvestigationTools: '', defaultAi: 'claude' },
        { id: 'p2', name: 'beta', terminalMode: true, sandboxEnabled: true, replySummaryEnabled: true, sharedInvestigation: true, sharedInvestigationTools: 'Bash(ls *)', defaultAi: 'codex' },
      ],
    });
    assert.equal(rows.length, 2);
    assert.equal(rows[0].projectId, 'p1');
    assert.equal(rows[1].projectId, 'p2');
  });
});
