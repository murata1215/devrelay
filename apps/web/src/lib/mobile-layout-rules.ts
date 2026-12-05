/**
 * スマホ対応（2026-11-22）: チャット画面をスマホ幅で見やすくするための判定・クラス組み立て。
 * PC 表示（md = 768px 以上）は従来と同じ見た目のまま、768px 未満だけを変える。
 * React に依存しない純関数だけを置く（`tests/mobile-layout-rules.test.mjs` で検証）。
 */

/** Tailwind の `md:` と同じ境界（768px 未満をスマホとみなす） */
export const MOBILE_BREAKPOINT_PX = 768;

/** `window.matchMedia` に渡すスマホ判定のクエリ（`md:` の外側＝767.98px 以下） */
export const MOBILE_MEDIA_QUERY = `(max-width: ${MOBILE_BREAKPOINT_PX - 0.02}px)`;

/** 画面幅がスマホ扱いか（幅が取れない環境＝SSR・テストでは PC 扱い） */
export function isMobileWidth(width: number | null | undefined): boolean {
  if (typeof width !== 'number' || !Number.isFinite(width) || width <= 0) return false;
  return width < MOBILE_BREAKPOINT_PX;
}

/**
 * チャット画面の外枠の高さクラス。
 * `100vh` はスマホのアドレスバー分だけ実際の表示領域より高く、入力欄が画面外へ押し出されるため、
 * 表示領域に追従する `100dvh` を使う（dvh 非対応ブラウザ向けの vh フォールバックは index.css 側）。
 * `4rem` はグローバルナビ（Layout の h-16）の高さ。最大化時はナビが隠れるので全高。
 */
export function resolveChatShellHeightClass(maximized: boolean): string {
  return maximized ? 'chat-shell-full' : 'chat-shell-below-nav';
}

/**
 * 入力欄のプレースホルダーを選ぶ。スマホは入力欄が狭く長い案内文が 2 行に折れるため短い方を使う。
 * 未選択・未接続の案内はどちらでも同じ（元から短い）。
 */
export function pickComposerPlaceholder(opts: {
  hasActiveTab: boolean;
  connected: boolean;
  enterLocked: boolean;
  mobile: boolean;
  labels: { selectProject: string; connecting: string; enterMessage: string; enterLock: string; mobileShort: string };
}): string {
  const { hasActiveTab, connected, enterLocked, mobile, labels } = opts;
  if (!hasActiveTab) return labels.selectProject;
  if (!connected) return labels.connecting;
  if (mobile) return labels.mobileShort;
  return enterLocked ? labels.enterLock : labels.enterMessage;
}
