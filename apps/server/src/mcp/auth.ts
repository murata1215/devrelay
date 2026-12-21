/**
 * MCP エンドポイントの認証
 *
 * OAuth トークンも通常の AuthSession も、全て AuthSession テーブルで検証。
 * OAuth トークン発行時に AuthSession に永続化するため、メモリ Map は不要。
 */

import type { FastifyRequest } from 'fastify';
import crypto from 'crypto';
import { prisma } from '../db/client.js';
import { checkIpAllowed } from '../services/org-control.js';

/** PAT プレフィクス（devrelay_pat_ で始まるトークンは PAT として検証） */
const PAT_PREFIX = 'devrelay_pat_';

/** lastUsedAt 更新の最小間隔（5分） — 高頻度アクセスで毎回 UPDATE しないための閾値 */
const LAST_USED_UPDATE_INTERVAL_MS = 5 * 60 * 1000;

// セッションのスライド延長設定（auth.ts と同一ポリシー）
const SESSION_EXPIRES_DAYS = 30;
const SESSION_RENEW_THRESHOLD_DAYS = 15;

/**
 * セッションのスライド延長（MCP 経路用）。
 * 残り有効期限が閾値未満のとき expiresAt を now+30日 に延長する。
 * fire-and-forget で認証レイテンシに影響を与えない。
 */
function maybeExtendSession(sessionId: string, currentExpiresAt: Date): void {
  const now = Date.now();
  const renewThresholdMs = SESSION_RENEW_THRESHOLD_DAYS * 24 * 60 * 60 * 1000;
  if (currentExpiresAt.getTime() - now >= renewThresholdMs) {
    return;
  }
  const newExpiresAt = new Date();
  newExpiresAt.setDate(newExpiresAt.getDate() + SESSION_EXPIRES_DAYS);
  prisma.authSession
    .update({ where: { id: sessionId }, data: { expiresAt: newExpiresAt } })
    .catch(() => {
      /* 延長失敗は致命的でない */
    });
}

/**
 * Bearer トークンの判定結果（whoami と MCP 認証の共通結果）。
 * - ok:true  … userId と認証方式（PAT のときは行 ID と名前も）
 * - ok:false … invalid（無効・失効・期限切れ・ヘッダー無し）/ ip_denied（組織 IP 制限）
 */
export type BearerIdentityResult =
  | { ok: true; userId: string; method: 'pat' | 'session'; pat: { id: string; name: string } | null }
  | { ok: false; reason: 'invalid' | 'ip_denied' };

/**
 * Authorization: Bearer ヘッダーのトークンを検証し、持ち主と認証方式を返す（2026-12-21 whoami 対応）。
 * - devrelay_pat_ プレフィクス → PersonalAccessToken テーブルで SHA-256 検証（#271）
 * - それ以外 → AuthSession テーブルで検証（OAuth トークンも通常 Bearer も同一テーブル。method は 'session'）
 * 判定順・IP 制限・lastUsedAt 更新・セッション延長は従来の authenticateMcp と同一。
 */
export async function resolveBearerIdentity(request: FastifyRequest): Promise<BearerIdentityResult> {
  const authHeader = request.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return { ok: false, reason: 'invalid' };
  }

  const token = authHeader.substring(7);
  if (!token) return { ok: false, reason: 'invalid' };

  try {
    let userId: string | null;
    let method: 'pat' | 'session';
    let pat: { id: string; name: string } | null = null;

    // PAT（Personal Access Token）の場合
    if (token.startsWith(PAT_PREFIX)) {
      method = 'pat';
      const found = await authenticateWithPat(token);
      userId = found?.userId ?? null;
      pat = found ? { id: found.id, name: found.name } : null;
    } else {
      method = 'session';
      // 既存の AuthSession 検証
      const session = await prisma.authSession.findUnique({
        where: { token },
        include: { user: true },
      });

      if (!session || session.expiresAt < new Date()) {
        return { ok: false, reason: 'invalid' };
      }

      // 利用中のセッションはスライド延長する
      maybeExtendSession(session.id, session.expiresAt);
      userId = session.user.id;
    }

    if (!userId) return { ok: false, reason: 'invalid' };

    // 組織 IP アクセス制限（#285）: 許可レンジ外なら認証失敗として扱う
    const ipCheck = await checkIpAllowed(userId, request.ip);
    if (!ipCheck.allowed) {
      return { ok: false, reason: 'ip_denied' };
    }

    return { ok: true, userId, method, pat };
  } catch {
    return { ok: false, reason: 'invalid' };
  }
}

/**
 * MCP リクエストの Bearer トークンを検証し、userId を返す（従来の戻り値のまま）。
 * 実体は resolveBearerIdentity()。IP 制限による拒否も従来どおり null。
 */
export async function authenticateMcp(request: FastifyRequest): Promise<string | null> {
  const result = await resolveBearerIdentity(request);
  return result.ok ? result.userId : null;
}

/**
 * Personal Access Token を SHA-256 ハッシュで検証し、userId を返す。
 * lastUsedAt は前回更新から 5 分以上経過時のみ fire-and-forget で更新。
 */
async function authenticateWithPat(token: string): Promise<{ id: string; userId: string; name: string } | null> {
  const tokenHash = crypto.createHash('sha256').update(token).digest('hex');

  const pat = await prisma.personalAccessToken.findUnique({
    where: { tokenHash },
    select: { id: true, userId: true, name: true, revokedAt: true, lastUsedAt: true },
  });

  if (!pat || pat.revokedAt) {
    return null;
  }

  // lastUsedAt を閾値方式で更新（fire-and-forget）
  const now = Date.now();
  const lastUsed = pat.lastUsedAt?.getTime() ?? 0;
  if (now - lastUsed >= LAST_USED_UPDATE_INTERVAL_MS) {
    prisma.personalAccessToken
      .update({ where: { id: pat.id }, data: { lastUsedAt: new Date() } })
      .catch(() => { /* 更新失敗は致命的でない */ });
  }

  return { id: pat.id, userId: pat.userId, name: pat.name };
}
