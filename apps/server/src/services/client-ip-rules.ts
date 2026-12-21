/**
 * 接続元 IP の判定（外部 import ゼロの純関数）。
 *
 * Fastify の `request.ip`（trustProxy: true）は X-Forwarded-For の**先頭**を返すため、
 * クライアントが偽れる経路がある。ここではプロキシ（Caddy / IIS ARR）が自分で追記する
 * **末尾**だけを信じ、直接接続のときはソケットの相手を使う。
 */

/** `::ffff:` 接頭辞と `ip:port` / `[v6]:port` のポートを落とす */
export function normalizeIp(raw: string): string {
  let ip = raw.trim().toLowerCase();
  const bracket = ip.match(/^\[(.+)\](:\d+)?$/);
  if (bracket) ip = bracket[1];
  else if (/^\d+\.\d+\.\d+\.\d+:\d+$/.test(ip)) ip = ip.slice(0, ip.indexOf(':'));
  return ip.startsWith('::ffff:') ? ip.slice(7) : ip;
}

/** ループバックまたはプライベートアドレスか */
export function isPrivateIp(raw: string): boolean {
  const ip = normalizeIp(raw);
  if (ip === '::1') return true;
  if (/^f[cd][0-9a-f]{2}:/.test(ip)) return true;
  const m = ip.match(/^(\d+)\.(\d+)\.\d+\.\d+$/);
  if (!m) return false;
  const [a, b] = [Number(m[1]), Number(m[2])];
  return a === 127 || a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

/** 実クライアント IP。ソケットの相手がローカル（＝プロキシ）のときだけ XFF の末尾を使う */
export function resolveClientIp(socketIp: string | undefined, forwardedFor: string | string[] | undefined): string {
  const peer = normalizeIp(socketIp ?? '');
  if (!isPrivateIp(peer)) return peer;
  const header = Array.isArray(forwardedFor) ? forwardedFor.join(',') : forwardedFor ?? '';
  const last = header.split(',').map((s) => s.trim()).filter(Boolean).pop();
  return last ? normalizeIp(last) : peer;
}
