/**
 * whoami（トークンの持ち主の確認口）の純粋ロジック（2026-12-21）
 *
 * PAT でもログイントークンでも、そのトークンの持ち主と認証方式を返す
 * `GET /api/auth/whoami` と MCP ツール `whoami` が共有する。
 * 返す項目をここで固定し、トークン値・ハッシュ・パスワードハッシュ等が
 * 混ざらないようにする（ユーザー行を丸ごと渡されても許可項目だけ拾う）。
 */

/** 認証方式。session はログイントークンと OAuth アクセストークン（同じ AuthSession 表）の両方を指す。 */
export type WhoamiAuthMethod = 'pat' | 'session';

/** whoami が返す JSON の形（これ以外のキーは返さない）。 */
export interface WhoamiPayload {
  user: { id: string; name: string | null; email: string | null };
  auth: { method: WhoamiAuthMethod; tokenName: string | null; tokenId: string | null };
}

/** buildWhoamiPayload に渡す認証結果（PAT のときだけ pat を持つ）。 */
export interface WhoamiIdentity {
  method: WhoamiAuthMethod;
  pat?: { id: string; name: string } | null;
}

/**
 * `DEVRELAY_WHOAMI` 環境変数を解釈する。既定 ON（'0' が明示されたときのみ無効）。
 */
export function isWhoamiEnabled(raw: string | undefined): boolean {
  return raw !== '0';
}

/**
 * whoami の返却 JSON を組み立てる。
 * user には余計なプロパティ（passwordHash 等）が付いていても、id/name/email しか出さない。
 * session のとき tokenName/tokenId は必ず null（AuthSession の行 ID も出さない）。
 */
export function buildWhoamiPayload(
  user: { id: string; name?: string | null; email?: string | null },
  identity: WhoamiIdentity,
): WhoamiPayload {
  const isPat = identity.method === 'pat' && !!identity.pat;
  return {
    user: {
      id: user.id,
      name: user.name ?? null,
      email: user.email ?? null,
    },
    auth: {
      method: isPat ? 'pat' : 'session',
      tokenName: isPat ? identity.pat!.name : null,
      tokenId: isPat ? identity.pat!.id : null,
    },
  };
}
