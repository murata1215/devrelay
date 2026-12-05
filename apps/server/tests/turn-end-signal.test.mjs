// ゴースト進捗ボックス根治サイクル（2026-12-03）: `sessionParticipants` 登録に依存しない
// ターン終了シグナル（`web:turn:ended`）の送信可否ロジックの単体テスト。
// 外部 import ゼロの純粋関数（apps/server/src/services/turn-end-signal.ts）を
// コンパイル済み dist から直接 import する（late-output-rules.test.mjs と同じ流儀）。

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { isTurnEndSignalEnabled, decideTurnEndEmit } from '../dist/services/turn-end-signal.js';

describe('isTurnEndSignalEnabled', () => {
  test('未設定なら既定 ON', () => {
    assert.equal(isTurnEndSignalEnabled(undefined), true);
  });

  test('"0" のときだけ OFF', () => {
    assert.equal(isTurnEndSignalEnabled('0'), false);
  });

  test('"1" や他の値は ON のまま', () => {
    assert.equal(isTurnEndSignalEnabled('1'), true);
    assert.equal(isTurnEndSignalEnabled('yes'), true);
  });
});

describe('decideTurnEndEmit', () => {
  test('キルスイッチ OFF なら suppressed に関わらず常に skip', () => {
    assert.equal(decideTurnEndEmit({ enabled: false, suppressed: false }), 'skip');
    assert.equal(decideTurnEndEmit({ enabled: false, suppressed: true }), 'skip');
  });

  test('キルスイッチ ON かつ suppressed=true（startProgressTracking 冒頭の掃除）は skip', () => {
    assert.equal(decideTurnEndEmit({ enabled: true, suppressed: true }), 'skip');
  });

  test('キルスイッチ ON かつ suppressed=false（本来のターン終了）は emit', () => {
    assert.equal(decideTurnEndEmit({ enabled: true, suppressed: false }), 'emit');
  });
});
