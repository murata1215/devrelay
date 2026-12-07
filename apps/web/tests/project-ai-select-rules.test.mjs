// プロジェクト AI 選択サイクル（2026-12-06）: decideProjectAiSelect() の単体テスト。
// 「行き止まりを作らない」方針（在庫チェックできない/現在値が候補に無い場合でも必ず選択肢に入れる）
// を固定する（shared-investigation-toggle-rules.test.mjs と同じ流儀）。

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { decideProjectAiSelect } from '../dist-test/lib/project-ai-select-rules.js';

const KNOWN = ['claude', 'gemini', 'codex', 'aider', 'devin', 'opencode'];

describe('decideProjectAiSelect', () => {
  test('availableAiTools が非空なら、それを選択肢にする（現在値が含まれていれば追加しない）', () => {
    const decision = decideProjectAiSelect({
      defaultAi: 'codex',
      availableAiTools: ['claude', 'codex'],
      knownAiTools: KNOWN,
    });
    assert.deepEqual(decision, {
      options: ['claude', 'codex'],
      availabilityUnknown: false,
      titleKey: 'chat.defaultAiHint',
    });
  });

  test('availableAiTools が非空で現在値が含まれていなければ、先頭に追加する（行き止まり防止）', () => {
    const decision = decideProjectAiSelect({
      defaultAi: 'claude',
      availableAiTools: ['codex', 'gemini'],
      knownAiTools: KNOWN,
    });
    assert.deepEqual(decision, {
      options: ['claude', 'codex', 'gemini'],
      availabilityUnknown: false,
      titleKey: 'chat.defaultAiHint',
    });
  });

  test('availableAiTools が空（オフライン等）なら既知の全ツールを選択肢にする', () => {
    const decision = decideProjectAiSelect({
      defaultAi: 'claude',
      availableAiTools: [],
      knownAiTools: KNOWN,
    });
    assert.deepEqual(decision, {
      options: KNOWN,
      availabilityUnknown: true,
      titleKey: 'chat.defaultAiHintUnknown',
    });
  });

  test('availableAiTools が空でも現在値が knownAiTools に無ければ先頭に追加する', () => {
    const decision = decideProjectAiSelect({
      defaultAi: 'mystery-ai',
      availableAiTools: [],
      knownAiTools: KNOWN,
    });
    assert.deepEqual(decision.options[0], 'mystery-ai');
    assert.equal(decision.availabilityUnknown, true);
  });
});
