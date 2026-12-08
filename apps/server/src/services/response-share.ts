/**
 * 応答の書式サイクル（2026-11-23）: AI 応答の公開共有リンクの DB 書き込み・トークン発行・
 * 期限切れ掃除を担うサービス。純粋な判定ロジックは `response-share-rules.ts` に分離してある。
 */

import crypto from 'crypto';
import { prisma } from '../db/client.js';
import { getUserSetting, SettingKeys } from './user-settings.js';
import { resolveShareTtlDays, isResponseShareEnabled } from './response-share-rules.js';
import { resolveOrgFeatureDefaults, decideOrgFlag } from './org-feature-defaults.js';

/** 新規トークン文字列を発行する（Usage サイネージの `crypto.randomBytes(24).toString('base64url')` と同じ形式）。 */
function generateShareToken(): string {
  return crypto.randomBytes(24).toString('base64url');
}

/**
 * 指定メッセージに共有トークンが無ければ新規発行して DB に保存し、トークンを返す。
 * 既にトークンがある場合はそれをそのまま返す（再試行しても新しいトークンを発行しない＝
 * 一度配布した URL を変えない）。失敗時は null を返す（呼び出し側はリンクを付けずに続行する）。
 */
export async function ensureShareToken(messageId: string, ttlDays: number): Promise<string | null> {
  try {
    const existing = await prisma.message.findUnique({ where: { id: messageId }, select: { shareToken: true } });
    if (existing?.shareToken) return existing.shareToken;

    const token = generateShareToken();
    const shareExpiresAt = new Date(Date.now() + ttlDays * 24 * 60 * 60 * 1000);
    await prisma.message.update({ where: { id: messageId }, data: { shareToken: token, shareExpiresAt } });
    return token;
  } catch (err) {
    console.error('[ResponseShare] ensureShareToken failed:', (err as Error).message);
    return null;
  }
}

/** 公開共有リンクの方針（発行してよいか・有効日数） */
export interface SharePolicy {
  enabled: boolean;
  ttlDays: number;
}

/**
 * セッションの持ち主（= 宛先プロジェクトの所有者）の組織設定・個人設定から共有リンクの方針を決める。
 * - 発行可否: 組織設定 → `DEVRELAY_RESPONSE_SHARE`
 * - 有効日数: 組織設定 → 個人設定 → `DEVRELAY_SHARE_TTL_DAYS` → 30 日
 * 失敗時は安全側（環境変数のみ）にフォールバックする。
 */
export async function resolveSharePolicyForSession(sessionId: string): Promise<SharePolicy> {
  const envEnabled = isResponseShareEnabled(process.env.DEVRELAY_RESPONSE_SHARE);
  try {
    const session = await prisma.session.findUnique({ where: { id: sessionId }, select: { userId: true } });
    const [userRaw, features] = session
      ? await Promise.all([
          getUserSetting(session.userId, SettingKeys.RESPONSE_SHARE_TTL_DAYS),
          resolveOrgFeatureDefaults(session.userId),
        ])
      : [null, {} as Awaited<ReturnType<typeof resolveOrgFeatureDefaults>>];
    return {
      enabled: decideOrgFlag(features.responseShare, envEnabled),
      ttlDays: resolveShareTtlDays(process.env.DEVRELAY_SHARE_TTL_DAYS, userRaw, features.shareTtlDays),
    };
  } catch (err) {
    console.error('[ResponseShare] resolveSharePolicyForSession failed:', (err as Error).message);
    return { enabled: envEnabled, ttlDays: resolveShareTtlDays(process.env.DEVRELAY_SHARE_TTL_DAYS, null) };
  }
}

/**
 * 期限切れの共有トークンを無効化する定期清掃。`shareExpiresAt` を過ぎた行の
 * `shareToken`/`shareExpiresAt` を null に戻す（= リンクが失効する）。
 * `Message.content` 本体は一切書き換えない（会話履歴・ナレッジ・コスト集計を保つため）。
 */
export async function cleanupExpiredShareTokens(): Promise<number> {
  const result = await prisma.message.updateMany({
    where: { shareToken: { not: null }, shareExpiresAt: { lt: new Date() } },
    data: { shareToken: null, shareExpiresAt: null },
  });
  return result.count;
}
