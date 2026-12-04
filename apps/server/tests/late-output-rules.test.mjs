// 再起動耐性サイクル 追補（2026-12-02）: 「AI実行完了後に届いた遅延出力でゴーストの進捗トラッカーが
// 作られてしまう」既存バグの根治ロジックの単体テスト。
// 外部 import ゼロの純粋関数（apps/server/src/services/late-output-rules.ts）を
// コンパイル済み dist から直接 import する（progress-timeout.test.mjs と同じ流儀）。

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { isRearmRequireInFlightEnabled, shouldRearmTracker } from '../dist/services/late-output-rules.js';

describe('isRearmRequireInFlightEnabled', () => {
  test('未設定なら既定 ON', () => {
    assert.equal(isRearmRequireInFlightEnabled(undefined), true);
  });

  test('"0" のときだけ OFF', () => {
    assert.equal(isRearmRequireInFlightEnabled('0'), false);
  });

  test('"1" や他の値は ON のまま', () => {
    assert.equal(isRearmRequireInFlightEnabled('1'), true);
    assert.equal(isRearmRequireInFlightEnabled('yes'), true);
  });
});

describe('shouldRearmTracker', () => {
  test('キルスイッチ OFF なら台帳の状態に関わらず常に許可（従来挙動）', () => {
    assert.equal(shouldRearmTracker({
      requireInFlightEnabled: false,
      inFlightTurnsTracked: true,
      turnInFlight: false,
    }), true);
  });

  test('台帳自体が populate されていない（DEVRELAY_UPDATE_BUSY_GUARD=0）なら常に許可（誤連動防止）', () => {
    assert.equal(shouldRearmTracker({
      requireInFlightEnabled: true,
      inFlightTurnsTracked: false,
      turnInFlight: false,
    }), true);
  });

  test('台帳が有効かつ in-flight エントリが無い（＝ターン完了済み）なら再武装を拒否（本来の根治対象）', () => {
    assert.equal(shouldRearmTracker({
      requireInFlightEnabled: true,
      inFlightTurnsTracked: true,
      turnInFlight: false,
    }), false);
  });

  test('台帳が有効かつ in-flight エントリがある（再起動復元等）なら再武装を許可', () => {
    assert.equal(shouldRearmTracker({
      requireInFlightEnabled: true,
      inFlightTurnsTracked: true,
      turnInFlight: true,
    }), true);
  });
});
