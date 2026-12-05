// ゴースト進捗ボックス根治サイクル（2026-12-03）: 進捗ボックス（`Tab.progress`）が
// 「回答は届いているのに消えない」既存バグへの対策ロジックの単体テスト。
// 外部 import ゼロの純粋関数（apps/web/src/lib/progress-lifecycle-rules.ts）を
// コンパイル済み dist-test から直接 import する（session-info-rules.test.mjs と同じ流儀）。

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  isConnectAckMessage,
  isProgressHealEnabled,
  decideProgressClear,
  decideTurnEndedClear,
  isProgressStale,
  DEFAULT_PROGRESS_STALE_AFTER_MS,
} from '../dist-test/lib/progress-lifecycle-rules.js';

describe('isConnectAckMessage', () => {
  test('「〜に接続」を含む本文は true', () => {
    assert.equal(isConnectAckMessage('📦 devrelay-server/opencode に接続しました'), true);
  });
  test('「〜に再接続」を含む本文は true', () => {
    assert.equal(isConnectAckMessage('devrelay-server/opencode に再接続しました'), true);
  });
  test('通常の AI 回答は false', () => {
    assert.equal(isConnectAckMessage('ローソンが調理ロボを導入しました。'), false);
  });
  test('空文字は false', () => {
    assert.equal(isConnectAckMessage(''), false);
  });
});

describe('isProgressHealEnabled', () => {
  test('未設定なら既定 ON', () => {
    assert.equal(isProgressHealEnabled(undefined), true);
    assert.equal(isProgressHealEnabled(null), true);
  });
  test('"0" のときだけ OFF', () => {
    assert.equal(isProgressHealEnabled('0'), false);
  });
});

describe('decideProgressClear', () => {
  test('routeDrop が最優先: suppressConnect/enabled に関わらず false', () => {
    const r = decideProgressClear({ enabled: true, suppressConnect: false, messageContent: 'ok', routeDrop: true });
    assert.deepEqual(r, { clear: false, reason: 'route-drop' });
  });

  test('キルスイッチ OFF: suppressConnect=true なら本文の種類を見ず無条件で false（旧実装と同一）', () => {
    const r = decideProgressClear({ enabled: false, suppressConnect: true, messageContent: 'ローソンが調理ロボを導入しました。', routeDrop: false });
    assert.deepEqual(r, { clear: false, reason: 'connect-ack-suppressed' });
  });

  test('キルスイッチ ON: suppressConnect=true だが本文が本物の回答なら clear する（本サイクルの根治本体）', () => {
    const r = decideProgressClear({ enabled: true, suppressConnect: true, messageContent: 'ローソンが調理ロボを導入しました。', routeDrop: false });
    assert.deepEqual(r, { clear: true });
  });

  test('キルスイッチ ON: suppressConnect=true かつ本文が接続応答なら false（//connect 直後の誤クリア防止は維持）', () => {
    const r = decideProgressClear({ enabled: true, suppressConnect: true, messageContent: 'devrelay-server/opencode に接続しました', routeDrop: false });
    assert.deepEqual(r, { clear: false, reason: 'connect-ack-suppressed' });
  });

  test('suppressConnect=false なら本文に関わらず clear する', () => {
    const r = decideProgressClear({ enabled: true, suppressConnect: false, messageContent: undefined, routeDrop: false });
    assert.deepEqual(r, { clear: true });
  });
});

describe('decideTurnEndedClear', () => {
  test('キルスイッチ OFF なら常に false', () => {
    assert.equal(decideTurnEndedClear({ enabled: false, progressSessionId: 's1', payloadSessionId: 's1' }), false);
  });

  test('progressSessionId が無い（進捗自体が無い/sessionId 不明）なら false', () => {
    assert.equal(decideTurnEndedClear({ enabled: true, progressSessionId: null, payloadSessionId: 's1' }), false);
    assert.equal(decideTurnEndedClear({ enabled: true, payloadSessionId: 's1' }), false);
  });

  test('sessionId が一致すれば true（shouldRouteToTab/suppressConnectRef を経由しない負のシグナル）', () => {
    assert.equal(decideTurnEndedClear({ enabled: true, progressSessionId: 's1', payloadSessionId: 's1' }), true);
  });

  test('sessionId が不一致なら false（無関係な進捗を誤って消さない）', () => {
    assert.equal(decideTurnEndedClear({ enabled: true, progressSessionId: 's1', payloadSessionId: 's2' }), false);
  });
});

describe('isProgressStale', () => {
  const base = { enabled: true, connected: true, lastProgressAtMs: 0, nowMs: 100_000, staleAfterMs: DEFAULT_PROGRESS_STALE_AFTER_MS };

  test('キルスイッチ OFF なら常に false', () => {
    assert.equal(isProgressStale({ ...base, enabled: false }), false);
  });

  test('WS 切断中は失効させない（ローカル経過タイマーが切断中もカウントを続ける設計を壊さない）', () => {
    assert.equal(isProgressStale({ ...base, connected: false, nowMs: base.lastProgressAtMs + DEFAULT_PROGRESS_STALE_AFTER_MS + 1 }), false);
  });

  test('staleAfterMs<=0 なら判定を行わない', () => {
    assert.equal(isProgressStale({ ...base, staleAfterMs: 0, nowMs: base.lastProgressAtMs + 1_000_000 }), false);
  });

  test('しきい値以内なら false', () => {
    assert.equal(isProgressStale({ ...base, nowMs: base.lastProgressAtMs + DEFAULT_PROGRESS_STALE_AFTER_MS - 1000 }), false);
  });

  test('しきい値を超えたら true', () => {
    assert.equal(isProgressStale({ ...base, nowMs: base.lastProgressAtMs + DEFAULT_PROGRESS_STALE_AFTER_MS + 1000 }), true);
  });
});
