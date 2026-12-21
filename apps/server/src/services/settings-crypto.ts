/**
 * UserSettings の暗号化（外部 import は node:crypto のみの純関数）。
 *
 * - v2 形式 `v2:<iv>:<tag>:<ciphertext>`: AES-256-GCM。SETTINGS_ENCRYPTION_KEY がある環境の書き込み形式
 * - 旧形式 `<iv>:<ciphertext>`: AES-256-CBC。鍵未設定の環境は今もこの形式で書く（挙動不変）
 *
 * 旧形式の読み出しは「設定鍵 → 公開既定鍵」の順に試すため、稼働中の環境に後から鍵を設定しても
 * 既存データは読める。設定後に `settings:rekey` で v2 へ書き直す。
 */
import crypto from 'node:crypto';

/** 鍵未設定時のフォールバック（公開リポジトリに載っている値。秘密ではない） */
export const PUBLIC_DEFAULT_KEY = 'devrelay-default-key-change-me!';

const V2_PREFIX = 'v2:';

/** 保存値をどの鍵で読めたか */
export type KeySource = 'v2' | 'legacy-secret' | 'legacy-default';

const derivedKeys = new Map<string, Buffer>();

/** パスフレーズから 32 バイト鍵を導出（scrypt は重いのでキャッシュ） */
function deriveKey(passphrase: string): Buffer {
  let key = derivedKeys.get(passphrase);
  if (!key) {
    key = crypto.scryptSync(passphrase, 'salt', 32);
    derivedKeys.set(passphrase, key);
  }
  return key;
}

/** 値を暗号化する。secret があれば v2、無ければ従来形式 */
export function encryptValue(text: string, secret: string | undefined): string {
  if (secret) {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', deriveKey(secret), iv);
    const body = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
    return `${V2_PREFIX}${iv.toString('hex')}:${cipher.getAuthTag().toString('hex')}:${body.toString('hex')}`;
  }
  const iv = crypto.randomBytes(16);
  const cipher = crypto.createCipheriv('aes-256-cbc', deriveKey(PUBLIC_DEFAULT_KEY), iv);
  const body = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
  return `${iv.toString('hex')}:${body.toString('hex')}`;
}

/**
 * 旧形式を 1 本の鍵で復号する。
 * CBC は誤った鍵でも約 1/256 でパディング検査を通るため、不正な UTF-8 や制御文字は失敗扱いにする。
 */
function decryptLegacy(stored: string, passphrase: string): string {
  const [ivHex, bodyHex] = stored.split(':');
  const decipher = crypto.createDecipheriv('aes-256-cbc', deriveKey(passphrase), Buffer.from(ivHex, 'hex'));
  const raw = Buffer.concat([decipher.update(Buffer.from(bodyHex, 'hex')), decipher.final()]);
  const text = new TextDecoder('utf-8', { fatal: true }).decode(raw);
  if (/[\x00-\x08\x0B\x0C\x0E-\x1F]/.test(text)) throw new Error('decrypted value is not text');
  return text;
}

/** 復号し、どの鍵で読めたかも返す。読めなければ throw */
export function inspectValue(stored: string, secret: string | undefined): { text: string; source: KeySource } {
  if (stored.startsWith(V2_PREFIX)) {
    if (!secret) throw new Error('SETTINGS_ENCRYPTION_KEY が未設定のため v2 形式の値を復号できません');
    const [ivHex, tagHex, bodyHex] = stored.slice(V2_PREFIX.length).split(':');
    const tag = Buffer.from(tagHex, 'hex');
    if (tag.length !== 16) throw new Error('invalid auth tag');
    const decipher = crypto.createDecipheriv('aes-256-gcm', deriveKey(secret), Buffer.from(ivHex, 'hex'));
    decipher.setAuthTag(tag);
    const text = Buffer.concat([decipher.update(Buffer.from(bodyHex, 'hex')), decipher.final()]).toString('utf8');
    return { text, source: 'v2' };
  }
  if (secret) {
    try {
      return { text: decryptLegacy(stored, secret), source: 'legacy-secret' };
    } catch {
      // 鍵を後から設定した環境: 既存データは公開既定鍵で暗号化されている
    }
  }
  return { text: decryptLegacy(stored, PUBLIC_DEFAULT_KEY), source: 'legacy-default' };
}

/** 復号する。読めなければ throw */
export function decryptValue(stored: string, secret: string | undefined): string {
  return inspectValue(stored, secret).text;
}
