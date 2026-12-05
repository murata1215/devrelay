import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { decideSessionInfoAction } from '../dist-test/lib/session-info-rules.js';

describe('decideSessionInfoAction（現行の表引き: !historyLoaded && !loadingHistory のときだけ adopt-and-load）', () => {
  const table = [
    { historyLoaded: false, loadingHistory: false, expect: 'adopt-and-load' },
    { historyLoaded: false, loadingHistory: true, expect: 'adopt' },
    { historyLoaded: true, loadingHistory: false, expect: 'adopt' },
    { historyLoaded: true, loadingHistory: true, expect: 'adopt' },
  ];

  for (const row of table) {
    test(`enabled:false, historyLoaded:${row.historyLoaded}, loadingHistory:${row.loadingHistory} → ${row.expect}`, () => {
      const r = decideSessionInfoAction({
        enabled: false,
        tabSessionId: 's-old',
        incomingSessionId: 's-new',
        historyLoaded: row.historyLoaded,
        loadingHistory: row.loadingHistory,
      });
      assert.deepEqual(r, { kind: row.expect });
    });

    test(`enabled:true かつ同一セッション(historyLoaded:${row.historyLoaded}, loadingHistory:${row.loadingHistory}) → ${row.expect}（現行同一）`, () => {
      const r = decideSessionInfoAction({
        enabled: true,
        tabSessionId: 's-same',
        incomingSessionId: 's-same',
        historyLoaded: row.historyLoaded,
        loadingHistory: row.loadingHistory,
      });
      assert.deepEqual(r, { kind: row.expect });
    });
  }
});

describe('decideSessionInfoAction（異なる sessionId、本バグの核）', () => {
  test('既ロードで異なる sessionId → adopt-and-replace（赤→緑になる本丸のケース）', () => {
    const r = decideSessionInfoAction({
      enabled: true,
      tabSessionId: 's-old',
      incomingSessionId: 's-new',
      historyLoaded: true,
      loadingHistory: false,
    });
    assert.deepEqual(r, { kind: 'adopt-and-replace' });
  });

  test('loadingHistory:true でも異なる sessionId なら adopt-and-replace（stale ガードに収束させる）', () => {
    const r = decideSessionInfoAction({
      enabled: true,
      tabSessionId: 's-old',
      incomingSessionId: 's-new',
      historyLoaded: false,
      loadingHistory: true,
    });
    assert.deepEqual(r, { kind: 'adopt-and-replace' });
  });

  test('historySessionId === incoming は adopt（既に表示済み、二重ロード回避）', () => {
    const r = decideSessionInfoAction({
      enabled: true,
      tabSessionId: 's-old',
      incomingSessionId: 's-new',
      historyLoaded: true,
      loadingHistory: false,
      historySessionId: 's-new',
    });
    assert.deepEqual(r, { kind: 'adopt' });
  });

  test('pendingSwitchSessionId === incoming は adopt（ユーザー起点切替に譲る）', () => {
    const r = decideSessionInfoAction({
      enabled: true,
      tabSessionId: 's-old',
      incomingSessionId: 's-new',
      historyLoaded: true,
      loadingHistory: false,
      pendingSwitchSessionId: 's-new',
    });
    assert.deepEqual(r, { kind: 'adopt' });
  });

  test('tabSessionId が null（初回バインド）かつ異なる扱いでも adopt-and-replace にはならず現行表引きに従う', () => {
    const r = decideSessionInfoAction({
      enabled: true,
      tabSessionId: null,
      incomingSessionId: 's-new',
      historyLoaded: false,
      loadingHistory: false,
    });
    assert.deepEqual(r, { kind: 'adopt-and-load' });
  });
});
