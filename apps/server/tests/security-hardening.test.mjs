// 脆弱性診断対応（2026-12-08）: 設定の暗号化・接続元 IP 判定・試行回数制限の単体テスト。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {
  PUBLIC_DEFAULT_KEY, encryptValue, decryptValue, inspectValue,
} from '../dist/services/settings-crypto.js';
import { isPrivateIp, normalizeIp, resolveClientIp } from '../dist/services/client-ip-rules.js';
import { AttemptLimiter, isLoginRateLimitEnabled } from '../dist/services/login-rate-limit-rules.js';

/** 導入前の実装と同じ形式で暗号化する */
function legacyEncrypt(text, passphrase) {
  const iv = crypto.randomBytes(16);
  const cipher = crypto.createCipheriv('aes-256-cbc', crypto.scryptSync(passphrase, 'salt', 32), iv);
  return iv.toString('hex') + ':' + cipher.update(text, 'utf8', 'hex') + cipher.final('hex');
}

const VALUE = '{"apiKey":"sk-test","note":"日本語\\n"}';

test('鍵未設定: 従来形式で書き、読める', () => {
  const stored = encryptValue(VALUE, undefined);
  assert.match(stored, /^[0-9a-f]{32}:[0-9a-f]+$/);
  assert.equal(decryptValue(stored, undefined), VALUE);
});

test('鍵を後から設定しても、既定鍵で書かれた旧データを読める', () => {
  const found = inspectValue(legacyEncrypt(VALUE, PUBLIC_DEFAULT_KEY), 'new-secret');
  assert.deepEqual(found, { text: VALUE, source: 'legacy-default' });
});

test('すでに鍵を設定していた環境の旧データを読める', () => {
  const found = inspectValue(legacyEncrypt(VALUE, 'company-secret'), 'company-secret');
  assert.deepEqual(found, { text: VALUE, source: 'legacy-secret' });
});

test('鍵あり: v2 で書き、別の鍵・鍵なし・改ざんでは読めない', () => {
  const stored = encryptValue(VALUE, 's1');
  assert.ok(stored.startsWith('v2:'));
  assert.deepEqual(inspectValue(stored, 's1'), { text: VALUE, source: 'v2' });
  assert.throws(() => decryptValue(stored, 's2'));
  assert.throws(() => decryptValue(stored, undefined));
  const last = stored.at(-1) === '0' ? '1' : '0';
  assert.throws(() => decryptValue(stored.slice(0, -1) + last, 's1'));
});

test('接続元 IP: 偽の X-Forwarded-For を信じない', () => {
  // プロキシ経由は末尾（プロキシが追記した値）
  assert.equal(resolveClientIp('127.0.0.1', '127.0.0.1, 203.0.113.9'), '203.0.113.9');
  // 直接接続はソケットの相手
  assert.equal(resolveClientIp('203.0.113.9', '127.0.0.1'), '203.0.113.9');
  // IIS ARR の ip:port
  assert.equal(resolveClientIp('::1', '192.168.1.5:51234'), '192.168.1.5');
  assert.equal(resolveClientIp('::ffff:127.0.0.1', undefined), '127.0.0.1');
});

test('プライベート IP の判定', () => {
  for (const ip of ['127.0.0.1', '::1', '10.1.2.3', '172.16.0.1', '192.168.0.1', 'fd00::1']) {
    assert.ok(isPrivateIp(ip), ip);
  }
  for (const ip of ['203.0.113.9', '172.32.0.1', '2001:db8::1', '']) assert.ok(!isPrivateIp(ip), ip);
  assert.equal(normalizeIp('[2001:db8::1]:443'), '2001:db8::1');
});

test('試行回数: 上限で止まり、窓が過ぎると戻る', () => {
  const limiter = new AttemptLimiter(3, 1000);
  for (let i = 0; i < 3; i++) assert.equal(limiter.tryAcquire(['ip:a'], 0), 0);
  assert.equal(limiter.tryAcquire(['ip:a'], 0), 1);
  assert.equal(limiter.tryAcquire(['ip:a'], 1001), 0);
});

test('試行回数: どれか 1 つが上限なら他のキーは消費しない', () => {
  const limiter = new AttemptLimiter(1, 1000);
  limiter.tryAcquire(['email:x'], 0);
  assert.ok(limiter.tryAcquire(['ip:b', 'email:x'], 0) > 0);
  assert.equal(limiter.tryAcquire(['ip:b'], 0), 0);
});

test('試行回数: 成功分は取り消せる / キルスイッチ', () => {
  const limiter = new AttemptLimiter(1, 1000);
  limiter.tryAcquire(['ip:c'], 0);
  limiter.release('ip:c');
  assert.equal(limiter.tryAcquire(['ip:c'], 0), 0);
  limiter.reset('ip:c');
  assert.equal(limiter.tryAcquire(['ip:c'], 0), 0);
  assert.equal(isLoginRateLimitEnabled({}), true);
  assert.equal(isLoginRateLimitEnabled({ DEVRELAY_LOGIN_RATE_LIMIT: '0' }), false);
});
