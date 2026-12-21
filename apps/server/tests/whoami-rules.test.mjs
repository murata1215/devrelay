import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { isWhoamiEnabled, buildWhoamiPayload } from '../dist/services/whoami-rules.js';

/**
 * whoami（2026-12-21）: `whoami-rules.ts` の純粋な単体テスト。
 */

describe('isWhoamiEnabled', () => {
  test('既定 ON、"0" のときだけ無効', () => {
    assert.equal(isWhoamiEnabled(undefined), true);
    assert.equal(isWhoamiEnabled('1'), true);
    assert.equal(isWhoamiEnabled('0'), false);
  });
});

describe('buildWhoamiPayload', () => {
  const user = { id: 'u1', name: '山田', email: 'a@example.com' };

  test('PAT: method=pat と tokenName/tokenId が入る', () => {
    const p = buildWhoamiPayload(user, { method: 'pat', pat: { id: 'pat1', name: 'CI用' } });
    assert.deepEqual(p, {
      user: { id: 'u1', name: '山田', email: 'a@example.com' },
      auth: { method: 'pat', tokenName: 'CI用', tokenId: 'pat1' },
    });
  });

  test('ログイントークン: method=session、tokenName/tokenId は null', () => {
    const p = buildWhoamiPayload(user, { method: 'session' });
    assert.equal(p.auth.method, 'session');
    assert.equal(p.auth.tokenName, null);
    assert.equal(p.auth.tokenId, null);
  });

  test('method=pat でも pat 情報が無ければ session 扱い（偽の PAT 表示をしない）', () => {
    const p = buildWhoamiPayload(user, { method: 'pat', pat: null });
    assert.equal(p.auth.method, 'session');
  });

  test('name/email 未設定は null', () => {
    const p = buildWhoamiPayload({ id: 'u2' }, { method: 'session' });
    assert.equal(p.user.name, null);
    assert.equal(p.user.email, null);
  });

  test('ユーザー行に余計な項目が付いていても返さない（ハッシュ・鍵の混入防止）', () => {
    const dirty = {
      ...user,
      passwordHash: 'secret-hash',
      apiKey: 'sk-secret',
      googleId: 'g-123',
      tokenHash: 'abc',
    };
    const p = buildWhoamiPayload(dirty, { method: 'pat', pat: { id: 'pat1', name: 'n' } });
    const json = JSON.stringify(p);
    for (const bad of ['secret-hash', 'sk-secret', 'g-123', 'tokenHash', 'passwordHash', 'apiKey', 'googleId']) {
      assert.ok(!json.includes(bad), `${bad} が返却 JSON に含まれている`);
    }
    assert.deepEqual(Object.keys(p.user).sort(), ['email', 'id', 'name']);
    assert.deepEqual(Object.keys(p.auth).sort(), ['method', 'tokenId', 'tokenName']);
  });
});
