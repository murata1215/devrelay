import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { buildStorageKey } from '../dist-test/lib/storage-key-rules.js';

describe('buildStorageKey', () => {
  test('ルート配信では現行と完全に同じ名前になる', () => {
    for (const name of ['token', 'devrelay-pinned-tabs', 'devrelay.portalNewsSeenId']) {
      assert.equal(buildStorageKey(name, '/'), name);
    }
  });

  test('サブパス配信ではパス全体が接尾辞になる', () => {
    assert.equal(buildStorageKey('token', '/tsinternal/devrelay-ss/'), 'token-tsinternal-devrelay-ss');
  });

  test('末尾の要素が同じでもパスが違えば別の名前になる', () => {
    assert.notEqual(buildStorageKey('token', '/a/devrelay/'), buildStorageKey('token', '/b/devrelay/'));
  });
});
