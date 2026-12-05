import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import {
  MOBILE_BREAKPOINT_PX,
  MOBILE_MEDIA_QUERY,
  isMobileWidth,
  resolveChatShellHeightClass,
  pickComposerPlaceholder,
} from '../dist-test/lib/mobile-layout-rules.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const webRoot = path.resolve(__dirname, '..');
const readSrc = (relPath) => readFileSync(path.join(webRoot, relPath), 'utf8');

describe('isMobileWidth（Tailwind md = 768px と同じ境界）', () => {
  test('767px 以下はスマホ', () => {
    assert.equal(isMobileWidth(375), true);
    assert.equal(isMobileWidth(767), true);
  });
  test('768px 以上は PC', () => {
    assert.equal(isMobileWidth(768), false);
    assert.equal(isMobileWidth(1280), false);
  });
  test('幅が取れない値は PC 扱い（誤ってスマホ表示にしない）', () => {
    assert.equal(isMobileWidth(undefined), false);
    assert.equal(isMobileWidth(null), false);
    assert.equal(isMobileWidth(0), false);
    assert.equal(isMobileWidth(Number.NaN), false);
  });
  test('境界値は md と一致し、メディアクエリも同じ境界を使う', () => {
    assert.equal(MOBILE_BREAKPOINT_PX, 768);
    assert.match(MOBILE_MEDIA_QUERY, /^\(max-width: 767\.98px\)$/);
  });
});

describe('resolveChatShellHeightClass', () => {
  test('通常はナビの下（dvh 版クラス）、最大化は全高', () => {
    assert.equal(resolveChatShellHeightClass(false), 'chat-shell-below-nav');
    assert.equal(resolveChatShellHeightClass(true), 'chat-shell-full');
  });
  test('index.css に両クラスが dvh と vh フォールバック付きで定義されている', () => {
    const css = readSrc('src/index.css');
    assert.match(css, /\.chat-shell-below-nav\s*\{[^}]*100vh - 4rem[^}]*100dvh - 4rem/);
    assert.match(css, /\.chat-shell-full\s*\{[^}]*100vh;[^}]*100dvh/);
  });
});

describe('pickComposerPlaceholder', () => {
  const labels = {
    selectProject: 'SELECT',
    connecting: 'CONNECTING',
    enterMessage: 'LONG',
    enterLock: 'LOCK',
    mobileShort: 'SHORT',
  };
  const base = { hasActiveTab: true, connected: true, enterLocked: false, mobile: false, labels };
  test('PC は従来どおり（ロック有無で切替）', () => {
    assert.equal(pickComposerPlaceholder(base), 'LONG');
    assert.equal(pickComposerPlaceholder({ ...base, enterLocked: true }), 'LOCK');
  });
  test('スマホは短い文言', () => {
    assert.equal(pickComposerPlaceholder({ ...base, mobile: true }), 'SHORT');
    assert.equal(pickComposerPlaceholder({ ...base, mobile: true, enterLocked: true }), 'SHORT');
  });
  test('未選択・未接続の案内はスマホでも同じ', () => {
    assert.equal(pickComposerPlaceholder({ ...base, hasActiveTab: false, mobile: true }), 'SELECT');
    assert.equal(pickComposerPlaceholder({ ...base, connected: false, mobile: true }), 'CONNECTING');
  });
});

describe('ChatPage のスマホ対応（ソース検査）', () => {
  const src = readSrc('src/pages/ChatPage.tsx');
  test('外枠の高さは 100vh 直書きをやめ resolveChatShellHeightClass を使う', () => {
    assert.ok(!src.includes("h-[calc(100vh-4rem)]"));
    assert.ok(src.includes('resolveChatShellHeightClass(maximized)'));
  });
  test('スマホではスレッド一覧をインライン表示せずドロワーにする', () => {
    assert.ok(src.includes('!isCrossTab(activeTab) && !isMobile &&'));
    assert.ok(src.includes('isMobile && mobileThreadOpen'));
  });
  test('ヘッダーのトグルは PC で横並び・スマホでメニュー', () => {
    assert.ok(src.includes("renderHeaderToggles('inline')"));
    assert.ok(src.includes("renderHeaderToggles('menu')"));
  });
  test('innerWidth < 768 の直書きが残っていない', () => {
    assert.ok(!src.includes('window.innerWidth < 768'));
  });
});
