/**
 * ログイン/登録の試行回数制限（外部 import ゼロ、メモリ内の固定窓カウンタ）。
 *
 * 試行は検証の**前**に数える（並列で大量に送って bcrypt 完了前にすり抜けるのを防ぐ）。
 * 成功したら呼び出し側が取り消す。サーバー再起動でカウンタは消える。
 */

export const LOGIN_LIMIT = 10;
export const LOGIN_WINDOW_MS = 15 * 60 * 1000;

/** これを超えたら期限切れのキーを掃除する */
const SWEEP_THRESHOLD = 10_000;

export class AttemptLimiter {
  private readonly hits = new Map<string, number[]>();

  constructor(
    private readonly limit = LOGIN_LIMIT,
    private readonly windowMs = LOGIN_WINDOW_MS,
  ) {}

  private live(key: string, now: number): number[] {
    return (this.hits.get(key) ?? []).filter((t) => t > now - this.windowMs);
  }

  /**
   * 全キーに余裕があれば 1 回分を記録して 0 を返す。
   * どれかが上限なら何も記録せず、再試行できるまでの秒数を返す。
   */
  tryAcquire(keys: string[], now = Date.now()): number {
    let retryAfterMs = 0;
    for (const key of keys) {
      const list = this.live(key, now);
      if (list.length >= this.limit) {
        retryAfterMs = Math.max(retryAfterMs, list[0] + this.windowMs - now);
      }
    }
    if (retryAfterMs > 0) return Math.ceil(retryAfterMs / 1000);

    if (this.hits.size > SWEEP_THRESHOLD) {
      for (const key of [...this.hits.keys()]) {
        if (this.live(key, now).length === 0) this.hits.delete(key);
      }
    }
    for (const key of keys) this.hits.set(key, [...this.live(key, now), now]);
    return 0;
  }

  /** 直近の 1 回分を取り消す（成功した試行を数えない） */
  release(key: string): void {
    this.hits.get(key)?.pop();
  }

  /** そのキーの記録を消す */
  reset(key: string): void {
    this.hits.delete(key);
  }
}

/** 既定 ON。`DEVRELAY_LOGIN_RATE_LIMIT=0` で無効 */
export function isLoginRateLimitEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return env.DEVRELAY_LOGIN_RATE_LIMIT !== '0';
}
