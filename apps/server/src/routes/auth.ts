import { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import bcrypt from 'bcryptjs';
import crypto from 'crypto';
import { prisma } from '../db/client.js';
import { checkIpAllowed } from '../services/org-control.js';
import { isSystemAdminEmail, getSystemAdminAllowlist } from '../services/system-admin.js';
import { AttemptLimiter, isLoginRateLimitEnabled } from '../services/login-rate-limit-rules.js';
import { resolveClientIp } from '../services/client-ip-rules.js';
import { resolveBearerIdentity } from '../mcp/auth.js';
import { isWhoamiEnabled, buildWhoamiPayload } from '../services/whoami-rules.js';

/** PAT プレフィクス */
const PAT_PREFIX = 'devrelay_pat_';

// トークン生成
function generateToken(): string {
  return crypto.randomBytes(32).toString('hex');
}

// セッション有効期限（30日）
const SESSION_EXPIRES_DAYS = 30;

// セッションのスライド延長閾値（残り期限がこの日数未満なら再延長する）
// 毎リクエストで UPDATE を走らせないための閾値。利用し続ける限りログアウトされない
const SESSION_RENEW_THRESHOLD_DAYS = 15;

/**
 * セッションのスライド延長。
 * 残り有効期限が閾値未満のとき expiresAt を now+30日 に延長する。
 * fire-and-forget（await しない）でレイテンシに影響を与えず、失敗しても認証は継続する。
 * @param sessionId 対象セッションの ID
 * @param currentExpiresAt 現在の有効期限
 */
function maybeExtendSession(sessionId: string, currentExpiresAt: Date): void {
  const now = Date.now();
  const renewThresholdMs = SESSION_RENEW_THRESHOLD_DAYS * 24 * 60 * 60 * 1000;
  // 残り期限が閾値以上あれば何もしない
  if (currentExpiresAt.getTime() - now >= renewThresholdMs) {
    return;
  }
  const newExpiresAt = new Date();
  newExpiresAt.setDate(newExpiresAt.getDate() + SESSION_EXPIRES_DAYS);
  // fire-and-forget: UPDATE 完了を待たずに認証を続行。失敗は握りつぶす
  prisma.authSession
    .update({ where: { id: sessionId }, data: { expiresAt: newExpiresAt } })
    .catch(() => {
      /* 延長失敗は致命的でない（既存 expiresAt までは有効） */
    });
}

// 認証ミドルウェア
export async function authenticate(request: FastifyRequest, reply: FastifyReply) {
  // まずヘッダーからトークンを取得
  let token: string | undefined;
  const authHeader = request.headers.authorization;
  if (authHeader && authHeader.startsWith('Bearer ')) {
    token = authHeader.substring(7);
  }

  // ヘッダーになければクエリパラメータから取得（ダウンロード用）
  if (!token) {
    const query = request.query as { token?: string };
    token = query.token;
  }

  if (!token) {
    return reply.status(401).send({ error: 'Unauthorized' });
  }

  const session = await prisma.authSession.findUnique({
    where: { token },
    include: { user: true },
  });

  if (!session || session.expiresAt < new Date()) {
    return reply.status(401).send({ error: 'Session expired' });
  }

  // 利用中のセッションはスライド延長する（残り15日未満なら+30日）
  maybeExtendSession(session.id, session.expiresAt);

  // 組織 IP アクセス制限（#285）: 許可レンジ外からの接続は 403 で拒否
  const ipCheck = await checkIpAllowed(session.user.id, request.ip);
  if (!ipCheck.allowed) {
    return reply.status(403).send({ error: ipCheck.reason });
  }

  // @ts-ignore - Fastify リクエストにユーザー情報を追加
  request.user = session.user;
}

// ユーザー情報のレスポンス形式
function formatUser(user: { id: string; email: string | null; name: string | null }) {
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    isSystemAdmin: isSystemAdminEmail(user.email, getSystemAdminAllowlist()),
  };
}

const loginLimiter = new AttemptLimiter();
const registerLimiter = new AttemptLimiter();

/** 試行回数の判定に使う接続元 IP */
function clientIp(request: FastifyRequest): string {
  return resolveClientIp(request.socket.remoteAddress, request.headers['x-forwarded-for']);
}

/** 上限超過の応答 */
function tooManyAttempts(reply: FastifyReply, retryAfterSec: number) {
  return reply
    .header('Retry-After', String(retryAfterSec))
    .status(429)
    .send({ error: `Too many attempts. Try again in ${Math.ceil(retryAfterSec / 60)} minutes.` });
}

export async function authRoutes(app: FastifyInstance) {
  // 登録
  app.post('/api/auth/register', async (request, reply) => {
    const { email, password, name } = request.body as {
      email: string;
      password: string;
      name?: string;
    };

    if (!email || !password) {
      return reply.status(400).send({ error: 'Email and password are required' });
    }

    if (isLoginRateLimitEnabled()) {
      const retryAfter = registerLimiter.tryAcquire([`ip:${clientIp(request)}`]);
      if (retryAfter > 0) return tooManyAttempts(reply, retryAfter);
    }

    // 既存ユーザーチェック
    const existingUser = await prisma.user.findUnique({ where: { email } });
    if (existingUser) {
      return reply.status(400).send({ error: 'Email already registered' });
    }

    // パスワードハッシュ化
    const passwordHash = await bcrypt.hash(password, 10);

    // ユーザー作成
    const user = await prisma.user.create({
      data: {
        email,
        passwordHash,
        name: name || email.split('@')[0],
      },
    });

    // セッション作成
    const token = generateToken();
    const expiresAt = new Date();
    expiresAt.setDate(expiresAt.getDate() + SESSION_EXPIRES_DAYS);

    await prisma.authSession.create({
      data: {
        userId: user.id,
        token,
        expiresAt,
      },
    });

    return {
      user: formatUser(user),
      token,
    };
  });

  // ログイン
  app.post('/api/auth/login', async (request, reply) => {
    const { email, password } = request.body as {
      email: string;
      password: string;
    };

    if (!email || !password) {
      return reply.status(400).send({ error: 'Email and password are required' });
    }

    // 試行回数制限（IP 単位とメール単位）。検証の前に数え、成功したら取り消す
    const ipKey = `ip:${clientIp(request)}`;
    const emailKey = `email:${String(email).trim().toLowerCase()}`;
    if (isLoginRateLimitEnabled()) {
      const retryAfter = loginLimiter.tryAcquire([ipKey, emailKey]);
      if (retryAfter > 0) return tooManyAttempts(reply, retryAfter);
    }

    // ユーザー検索
    const user = await prisma.user.findUnique({ where: { email } });
    if (!user || !user.passwordHash) {
      return reply.status(401).send({ error: 'Invalid credentials' });
    }

    // パスワード検証
    const valid = await bcrypt.compare(password, user.passwordHash);
    if (!valid) {
      return reply.status(401).send({ error: 'Invalid credentials' });
    }

    loginLimiter.release(ipKey);
    loginLimiter.reset(emailKey);

    // セッション作成
    const token = generateToken();
    const expiresAt = new Date();
    expiresAt.setDate(expiresAt.getDate() + SESSION_EXPIRES_DAYS);

    await prisma.authSession.create({
      data: {
        userId: user.id,
        token,
        expiresAt,
      },
    });

    return {
      user: formatUser(user),
      token,
    };
  });

  // ログアウト
  app.post('/api/auth/logout', { preHandler: authenticate }, async (request, reply) => {
    const authHeader = request.headers.authorization;
    if (authHeader && authHeader.startsWith('Bearer ')) {
      const token = authHeader.substring(7);
      await prisma.authSession.delete({ where: { token } }).catch(() => {});
    }
    return { success: true };
  });

  // 現在のユーザー情報
  app.get('/api/auth/me', { preHandler: authenticate }, async (request) => {
    // @ts-ignore
    const user = request.user;
    return { user: formatUser(user) };
  });

  /**
   * トークンの持ち主の確認口（2026-12-21 whoami）。
   * PAT（devrelay_pat_…）でもログイントークンでも、そのトークンの持ち主と認証方式を返す。
   * - Authorization ヘッダーのみ受け付ける（`?token=` は読まない＝PAT を URL・ログに残さない）
   * - 無効・失効 → 401、組織 IP 制限 → 403、キルスイッチ DEVRELAY_WHOAMI=0 → 404
   * - トークン値・ハッシュ・パスワードハッシュ等は返さない（buildWhoamiPayload が項目を固定）
   * `/api/auth/me` は無変更。
   */
  app.get('/api/auth/whoami', async (request, reply) => {
    if (!isWhoamiEnabled(process.env.DEVRELAY_WHOAMI)) {
      return reply.status(404).send({ error: 'Not Found' });
    }
    const identity = await resolveBearerIdentity(request);
    if (!identity.ok) {
      return identity.reason === 'ip_denied'
        ? reply.status(403).send({ error: 'Forbidden' })
        : reply.status(401).send({ error: 'Unauthorized' });
    }
    const user = await prisma.user.findUnique({
      where: { id: identity.userId },
      select: { id: true, name: true, email: true },
    });
    if (!user) {
      return reply.status(401).send({ error: 'Unauthorized' });
    }
    return buildWhoamiPayload(user, { method: identity.method, pat: identity.pat });
  });

  // ========================================
  // Google OAuth
  // ========================================

  const GOOGLE_CLIENT_ID = process.env.GOOGLE_CLIENT_ID;
  const GOOGLE_CLIENT_SECRET = process.env.GOOGLE_CLIENT_SECRET;

  /**
   * 利用可能なログイン方式（認証不要）。
   * WebUI のログイン画面が Google ボタンを出すか判定するのに使う。
   * 社内オンプレ等 Google OAuth 未設定の環境では押しても 501 になるボタンを隠すため。
   */
  app.get('/api/auth/providers', async () => {
    return { google: Boolean(GOOGLE_CLIENT_ID && GOOGLE_CLIENT_SECRET) };
  });

  /**
   * リダイレクト URI を動的に構築（リクエストの Host ヘッダーから）
   * Caddy プロキシ経由の場合は X-Forwarded-Proto/Host を考慮
   */
  function getGoogleCallbackUrl(request: FastifyRequest): string {
    const host = request.headers['x-forwarded-host'] || request.headers.host || 'localhost:3005';
    const proto = request.headers['x-forwarded-proto'] === 'https' || String(host).includes('devrelay.io') ? 'https' : 'http';
    return `${proto}://${host}/api/auth/google/callback`;
  }

  /** Google 認可 URL にリダイレクト */
  app.get('/api/auth/google', async (request, reply) => {
    if (!GOOGLE_CLIENT_ID || !GOOGLE_CLIENT_SECRET) {
      return reply.status(501).send({ error: 'Google OAuth is not configured. Set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET in .env' });
    }

    const query = request.query as Record<string, string>;
    const callbackUrl = getGoogleCallbackUrl(request);
    const authUrl = new URL('https://accounts.google.com/o/oauth2/v2/auth');
    authUrl.searchParams.set('client_id', GOOGLE_CLIENT_ID);
    authUrl.searchParams.set('redirect_uri', callbackUrl);
    authUrl.searchParams.set('response_type', 'code');
    authUrl.searchParams.set('scope', 'openid email profile');
    authUrl.searchParams.set('access_type', 'offline');
    authUrl.searchParams.set('prompt', 'select_account');

    // MCP 認可フローから来た場合: mcp_redirect を state に埋め込む
    // Google OAuth コールバック後に MCP 認可画面に戻すため
    if (query.mcp_redirect) {
      authUrl.searchParams.set('state', `mcp:${query.mcp_redirect}`);
    }

    return reply.redirect(authUrl.toString());
  });

  /** Google OAuth コールバック: code → token 交換 → userinfo → ユーザー作成/検索 → セッション発行 */
  app.get('/api/auth/google/callback', async (request, reply) => {
    if (!GOOGLE_CLIENT_ID || !GOOGLE_CLIENT_SECRET) {
      return reply.status(501).send({ error: 'Google OAuth is not configured' });
    }

    const { code, error: oauthError, state } = request.query as { code?: string; error?: string; state?: string };

    // ユーザーが承認を拒否した場合
    if (oauthError) {
      return reply.redirect('/login?error=google_denied');
    }

    if (!code) {
      return reply.redirect('/login?error=google_no_code');
    }

    try {
      const callbackUrl = getGoogleCallbackUrl(request);

      // 1. code → access_token 交換
      const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          code,
          client_id: GOOGLE_CLIENT_ID,
          client_secret: GOOGLE_CLIENT_SECRET,
          redirect_uri: callbackUrl,
          grant_type: 'authorization_code',
        }),
      });

      if (!tokenRes.ok) {
        console.error('Google token exchange failed:', await tokenRes.text());
        return reply.redirect('/login?error=google_token_failed');
      }

      const tokenData = await tokenRes.json() as { access_token: string };

      // 2. access_token → userinfo 取得
      const userinfoRes = await fetch('https://www.googleapis.com/oauth2/v2/userinfo', {
        headers: { Authorization: `Bearer ${tokenData.access_token}` },
      });

      if (!userinfoRes.ok) {
        console.error('Google userinfo failed:', await userinfoRes.text());
        return reply.redirect('/login?error=google_userinfo_failed');
      }

      const userinfo = await userinfoRes.json() as {
        id: string;       // Google のユーザー ID
        email: string;
        name?: string;
        picture?: string;
      };

      // 3. ユーザー検索/作成
      // 3a. googleId で検索
      let user = await prisma.user.findUnique({ where: { googleId: userinfo.id } });

      if (!user && userinfo.email) {
        // 3b. email で検索 → googleId を紐付け
        user = await prisma.user.findUnique({ where: { email: userinfo.email } });
        if (user) {
          user = await prisma.user.update({
            where: { id: user.id },
            data: { googleId: userinfo.id },
          });
          console.log(`🔗 Google account linked to existing user: ${userinfo.email}`);
        }
      }

      if (!user) {
        // 3c. 新規ユーザー作成
        user = await prisma.user.create({
          data: {
            email: userinfo.email,
            googleId: userinfo.id,
            name: userinfo.name || userinfo.email.split('@')[0],
            // passwordHash は null（Google 認証のみ）
          },
        });
        console.log(`✅ New user created via Google OAuth: ${userinfo.email}`);
      }

      // 4. セッション作成
      const token = generateToken();
      const expiresAt = new Date();
      expiresAt.setDate(expiresAt.getDate() + SESSION_EXPIRES_DAYS);

      await prisma.authSession.create({
        data: {
          userId: user.id,
          token,
          expiresAt,
        },
      });

      // 5. MCP 認可フロー経由の場合は MCP 認可画面に auth_token 付きで戻す
      if (state && state.startsWith('mcp:')) {
        const mcpRedirect = state.slice(4);  // "mcp:" プレフィクスを除去
        // mcp_redirect は /oauth/authorize?client_id=...&... の形式
        const separator = mcpRedirect.includes('?') ? '&' : '?';
        console.log(`🔐 [OAuth] Google login → MCP redirect: ${mcpRedirect.slice(0, 50)}...`);
        return reply.redirect(`${mcpRedirect}${separator}auth_token=${token}`);
      }

      // 通常の WebUI にリダイレクト（token をクエリパラメータで渡す）
      return reply.redirect(`/auth/callback?token=${token}`);
    } catch (err) {
      console.error('Google OAuth error:', err);
      return reply.redirect('/login?error=google_error');
    }
  });

  /**
   * Flutter ネイティブ認証用: Google ID Token を検証してセッション発行
   * google_sign_in パッケージで取得した ID Token をサーバーで検証し、
   * DevRelay セッショントークンを発行する
   */
  app.post('/api/auth/google/token', async (request, reply) => {
    if (!GOOGLE_CLIENT_ID || !GOOGLE_CLIENT_SECRET) {
      return reply.status(501).send({
        error: 'Google OAuth is not configured. Set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET in .env',
      });
    }

    const { idToken } = request.body as { idToken?: string };
    if (!idToken) {
      return reply.status(400).send({ error: 'idToken is required' });
    }

    try {
      // 1. Google の tokeninfo エンドポイントで ID Token を検証
      const verifyRes = await fetch(
        `https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(idToken)}`
      );

      if (!verifyRes.ok) {
        console.error('Google ID token verification failed:', await verifyRes.text());
        return reply.status(401).send({ error: 'Invalid Google ID token' });
      }

      const payload = await verifyRes.json() as {
        sub: string;      // Google ユーザー ID
        email?: string;
        name?: string;
        aud: string;       // audience（Client ID）
      };

      // 2. aud（audience）が自分の Client ID であることを検証
      if (payload.aud !== GOOGLE_CLIENT_ID) {
        console.error(`Google ID token aud mismatch: expected ${GOOGLE_CLIENT_ID}, got ${payload.aud}`);
        return reply.status(401).send({ error: 'Invalid Google ID token audience' });
      }

      const googleId = payload.sub;
      const email = payload.email;
      const name = payload.name || (email ? email.split('@')[0] : 'User');

      // 3. ユーザー検索/作成（既存コールバックと同じロジック）
      // 3a. googleId で検索
      let user = await prisma.user.findUnique({ where: { googleId } });

      if (!user && email) {
        // 3b. email で検索 → googleId を紐付け
        user = await prisma.user.findUnique({ where: { email } });
        if (user) {
          user = await prisma.user.update({
            where: { id: user.id },
            data: { googleId },
          });
          console.log(`🔗 Google account linked to existing user via ID token: ${email}`);
        }
      }

      if (!user) {
        // 3c. 新規ユーザー作成
        user = await prisma.user.create({
          data: {
            email,
            googleId,
            name,
            // passwordHash は null（Google 認証のみ）
          },
        });
        console.log(`✅ New user created via Google ID token: ${email}`);
      }

      // 4. セッション作成
      const token = generateToken();
      const expiresAt = new Date();
      expiresAt.setDate(expiresAt.getDate() + SESSION_EXPIRES_DAYS);

      await prisma.authSession.create({
        data: {
          userId: user.id,
          token,
          expiresAt,
        },
      });

      // 5. login/register と同じ形式でレスポンス
      return {
        user: formatUser(user),
        token,
      };
    } catch (err) {
      console.error('Google ID token auth error:', err);
      return reply.status(500).send({ error: 'Internal server error' });
    }
  });

  // ── Personal Access Token 管理 API（#271）──────────────────────────

  /** PAT 発行（平文トークンは発行時の1回のみ返す） */
  app.post('/api/auth/tokens', { preHandler: authenticate }, async (request, reply) => {
    const user = (request as any).user;
    const { name } = request.body as { name?: string };

    if (!name || !name.trim()) {
      return reply.status(400).send({ error: 'トークン名を入力してください' });
    }

    // トークン生成: プレフィクス + ランダム 32 バイト hex
    const rawToken = PAT_PREFIX + crypto.randomBytes(32).toString('hex');
    const tokenHash = crypto.createHash('sha256').update(rawToken).digest('hex');

    const pat = await prisma.personalAccessToken.create({
      data: {
        userId: user.id,
        name: name.trim(),
        tokenHash,
      },
    });

    console.log(`🔑 [PAT] Token created: ${pat.name} for user ${user.email || user.id}`);

    return {
      id: pat.id,
      name: pat.name,
      token: rawToken, // 平文はこのレスポンスのみ
      createdAt: pat.createdAt,
    };
  });

  /** PAT 一覧（トークン本体は返さない） */
  app.get('/api/auth/tokens', { preHandler: authenticate }, async (request) => {
    const user = (request as any).user;

    const tokens = await prisma.personalAccessToken.findMany({
      where: { userId: user.id },
      select: { id: true, name: true, createdAt: true, lastUsedAt: true, revokedAt: true },
      orderBy: { createdAt: 'desc' },
    });

    return { tokens };
  });

  /** PAT 失効（ソフトリボーク: revokedAt を設定） */
  app.delete('/api/auth/tokens/:id', { preHandler: authenticate }, async (request, reply) => {
    const user = (request as any).user;
    const { id } = request.params as { id: string };

    const pat = await prisma.personalAccessToken.findUnique({
      where: { id },
      select: { userId: true, name: true, revokedAt: true },
    });

    if (!pat || pat.userId !== user.id) {
      return reply.status(404).send({ error: 'トークンが見つかりません' });
    }

    if (pat.revokedAt) {
      return reply.status(400).send({ error: 'このトークンは既に失効済みです' });
    }

    await prisma.personalAccessToken.update({
      where: { id },
      data: { revokedAt: new Date() },
    });

    console.log(`🔑 [PAT] Token revoked: ${pat.name} for user ${user.id}`);

    return { success: true };
  });
}
