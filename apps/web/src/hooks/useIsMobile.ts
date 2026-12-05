import { useEffect, useState } from 'react';
import { MOBILE_MEDIA_QUERY, isMobileWidth } from '../lib/mobile-layout-rules';

/**
 * 画面幅がスマホ扱い（768px 未満＝Tailwind の `md:` の外側）かを返す。
 * 画面の回転・ウィンドウの幅変更に追従する。見た目だけの切替は Tailwind の `md:` で行い、
 * このフックは「描画するかどうか」「閉じるかどうか」など JS で分岐が必要な箇所だけで使う。
 */
export function useIsMobile(): boolean {
  const [mobile, setMobile] = useState<boolean>(() =>
    typeof window === 'undefined' ? false : isMobileWidth(window.innerWidth),
  );

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mql = window.matchMedia(MOBILE_MEDIA_QUERY);
    const update = () => setMobile(mql.matches);
    update();
    mql.addEventListener('change', update);
    return () => mql.removeEventListener('change', update);
  }, []);

  return mobile;
}
