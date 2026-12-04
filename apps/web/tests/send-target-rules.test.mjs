import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { decideSendTarget, sendBlockedMessageKey } from '../dist-test/lib/send-target-rules.js';

describe('decideSendTarget', () => {
  test("enabled:false は常に send（sessionId プロパティを持たない）", () => {
    const r = decideSendTarget({ enabled: false, tabSessionId: 's1', historySessionId: 's2', loadingHistory: false });
    assert.deepEqual(r, { kind: 'send' });
    assert.ok(!('sessionId' in r));
  });

  test('tabSessionId 未確定（null/undefined）は send（sessionId 無し）', () => {
    for (const tabSessionId of [null, undefined]) {
      const r = decideSendTarget({ enabled: true, tabSessionId, historySessionId: 's2', loadingHistory: false });
      assert.deepEqual(r, { kind: 'send' });
    }
  });

  test('historySessionId:undefined（未ロード）はハイライトを正として送る', () => {
    const r = decideSendTarget({ enabled: true, tabSessionId: 's1', historySessionId: undefined, loadingHistory: false });
    assert.deepEqual(r, { kind: 'send', sessionId: 's1' });
  });

  test('historySessionId:null（横断表示）はハイライトを正として送る', () => {
    const r = decideSendTarget({ enabled: true, tabSessionId: 's1', historySessionId: null, loadingHistory: false });
    assert.deepEqual(r, { kind: 'send', sessionId: 's1' });
  });

  test('一致していれば送る', () => {
    const r = decideSendTarget({ enabled: true, tabSessionId: 's1', historySessionId: 's1', loadingHistory: false });
    assert.deepEqual(r, { kind: 'send', sessionId: 's1' });
  });

  test('不一致 & loadingHistory:false は blocked thread-desync', () => {
    const r = decideSendTarget({ enabled: true, tabSessionId: 's1', historySessionId: 's2', loadingHistory: false });
    assert.deepEqual(r, { kind: 'blocked', reason: 'thread-desync' });
    assert.ok(!('sessionId' in r));
  });

  test('不一致 & loadingHistory:true は blocked history-loading', () => {
    const r = decideSendTarget({ enabled: true, tabSessionId: 's1', historySessionId: 's2', loadingHistory: true });
    assert.deepEqual(r, { kind: 'blocked', reason: 'history-loading' });
    assert.ok(!('sessionId' in r));
  });
});

describe('sendBlockedMessageKey', () => {
  test('理由ごとに異なる i18n キーを返す', () => {
    assert.equal(sendBlockedMessageKey('thread-desync'), 'chat.sendBlockedDesync');
    assert.equal(sendBlockedMessageKey('history-loading'), 'chat.sendBlockedLoading');
  });
});
