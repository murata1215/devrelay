// アクティブサーバー絞り込みの退行防止ソースガード（2026-12-02、Pulse 覗き見でタブバーが
// 広がるバグの根治）。ChatPage.tsx を文字列検査する（tab-preview-source-guards.test.mjs と同じ流儀）。

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const webRoot = path.resolve(__dirname, '..');
const readSrc = (relPath) => readFileSync(path.join(webRoot, relPath), 'utf8');

describe('ソースガード: visibleTabs の絞り込みは selectVisibleTabs 一本化', () => {
  test('生の tabs.filter(t => activeServer...) パターンが復活していない', () => {
    const source = readSrc('src/pages/ChatPage.tsx');
    assert.equal(/tabs\.filter\(t\s*=>\s*activeServer/.test(source), false,
      'visibleTabs が selectVisibleTabs を経由せず生の filter に戻っている（プレビュー例外表示が壊れる）');
  });

  test('visibleTabs は selectVisibleTabs を使っている', () => {
    const source = readSrc('src/pages/ChatPage.tsx');
    assert.ok(/const visibleTabs = selectVisibleTabs\(/.test(source), 'visibleTabs が selectVisibleTabs を呼んでいない');
    assert.ok(source.includes("from '../lib/server-filter-rules'"));
  });
});

describe('ソースガード: Pulse の覗き見はアクティブサーバー絞り込みに追従しない', () => {
  test("handleSelectPreviewProject は followActiveServerForProject に 'preview' を渡す", () => {
    const source = readSrc('src/pages/ChatPage.tsx');
    const start = source.indexOf('const handleSelectPreviewProject');
    assert.notEqual(start, -1, 'handleSelectPreviewProject が見当たらない');
    const end = source.indexOf('\n  }, [', start);
    const body = source.slice(start, end);
    assert.ok(/followActiveServerForProject\([^)]*'preview'/.test(body),
      "handleSelectPreviewProject が followActiveServerForProject に 'preview' を渡していない（Pulse 覗き見で絞り込みが外れるバグの再発）");
  });

  test('followActiveServerForProject の追従判定は decideServerFollow を使っている（直書き判定の復活防止）', () => {
    const source = readSrc('src/pages/ChatPage.tsx');
    const start = source.indexOf('const followActiveServerForProject');
    assert.notEqual(start, -1, 'followActiveServerForProject が見当たらない');
    const end = source.indexOf('\n  }, []);', start);
    const body = source.slice(start, end);
    assert.ok(body.includes('decideServerFollow('), 'followActiveServerForProject が decideServerFollow を呼んでいない');
  });
});
