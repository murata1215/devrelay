/**
 * AuthSession に入るトークンの種類の判定（純関数）。
 *
 * OAuth（MCP クライアント向け）で渡したトークンはログイン用と同じ表に入るため、
 * 「画面にログインした本人だけ」に限る操作では接頭辞で区別して拒否する。
 */

/** OAuth で発行するアクセストークンの接頭辞 */
export const OAUTH_ACCESS_TOKEN_PREFIX = 'oauth_';
/** OAuth のリフレッシュトークンの接頭辞 */
export const OAUTH_REFRESH_TOKEN_PREFIX = 'refresh_';

/** 外部のクライアントに渡した（OAuth 由来の）トークンか */
export function isDelegatedToken(token: string): boolean {
  return token.startsWith(OAUTH_ACCESS_TOKEN_PREFIX) || token.startsWith(OAUTH_REFRESH_TOKEN_PREFIX);
}
