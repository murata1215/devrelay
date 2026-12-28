/**
 * ブラウザ保存名（localStorage のキー）を公開ベースパスごとに分ける純関数。
 *
 * localStorage はオリジン単位で共有されるため、同じドメインの別パスに DevRelay を 2 つ置くと、
 * 同じ名前の保存値を互いに上書きする（片方のログインが他方を消す）。
 * DOM / `import.meta.env` に依存しないので node:test で検証する（tests/storage-key-rules.test.mjs）。
 *
 * 防げるのは上書き事故だけで、同じオリジンからは互いの保存値を読める（隔離ではない）。
 */

/**
 * 保存名を返す。
 *
 * - ルート配信（`/`）は `name` のまま（既存利用者をログアウトさせない）
 * - サブパス配信はパス全体を接尾辞にする（`/a/devrelay/` と `/b/devrelay/` を区別する）
 *
 * `/` を `-` に置き換えるため、`/a-b/` と `/a/b/` は同じ名前になる。
 *
 * @param name 元の保存名
 * @param base 公開ベースパス（`import.meta.env.BASE_URL`）
 */
export function buildStorageKey(name: string, base: string): string {
  const path = base.replace(/^\/+|\/+$/g, '');
  return path ? `${name}-${path.replace(/\/+/g, '-')}` : name;
}
