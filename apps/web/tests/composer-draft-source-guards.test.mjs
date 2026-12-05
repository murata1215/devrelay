// チャット入力欄の下書き（テキスト＋添付）をスレッド単位で覚える機能（2026-11-30）の
// 退行防止ソースガード。ChatPage.tsx を文字列検査する
// （tab-order-rules.test.mjs / tab-preview-source-guards.test.mjs と同じ流儀）。

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const webRoot = path.resolve(__dirname, '..');
const readSrc = (relPath) => readFileSync(path.join(webRoot, relPath), 'utf8');

describe('ソースガード: 添付のグローバル state が復活していない', () => {
  test('setPendingFiles( の呼び出しが無い（Tab.pendingFiles への移行が崩れていない）', () => {
    const source = readSrc('src/pages/ChatPage.tsx');
    assert.equal(source.includes('setPendingFiles('), false,
      'setPendingFiles( が復活している（グローバル添付 state に戻ってしまっている）');
  });

  test('useState<FileAttachment[]> が無い（グローバル pendingFiles state の宣言が復活していない）', () => {
    const source = readSrc('src/pages/ChatPage.tsx');
    assert.equal(source.includes('useState<FileAttachment[]>'), false,
      'useState<FileAttachment[]> が復活している');
  });
});

describe('ソースガード: 下書きの退避・復元は switchTabToThread のみが行う', () => {
  test('switchTabToThread 本体に parkAndRestoreDraft( がある', () => {
    const source = readSrc('src/pages/ChatPage.tsx');
    const start = source.indexOf('const switchTabToThread');
    assert.notEqual(start, -1, 'switchTabToThread が見当たらない');
    const end = source.indexOf('\n  }, [', start);
    const body = source.slice(start, end);
    assert.ok(body.includes('parkAndRestoreDraft('), 'switchTabToThread が parkAndRestoreDraft を呼んでいない');
  });

  test('handleSessionInfo 本体に parkAndRestoreDraft( が無い（サーバー主導の sessionId 付け替えで下書きを動かさない、本バグ再発防止の核）', () => {
    const source = readSrc('src/pages/ChatPage.tsx');
    const start = source.indexOf('const handleSessionInfo');
    assert.notEqual(start, -1, 'handleSessionInfo が見当たらない');
    const end = source.indexOf('\n  }, [', start);
    const body = source.slice(start, end);
    assert.equal(body.includes('parkAndRestoreDraft('), false,
      'handleSessionInfo が parkAndRestoreDraft を呼んでいる（サーバー主導の sessionId 変更で下書きが動いてしまう、到着順レースの再発）');
    assert.ok(body.includes('draftSessionId'), 'handleSessionInfo が draftSessionId の初回確定を行っていない');
  });
});

describe('ソースガード: 添付の上限超過は無音で捨てない', () => {
  test('addFiles 本体に appendDraftFiles( がある（上限バイパス防止）', () => {
    const source = readSrc('src/pages/ChatPage.tsx');
    const start = source.indexOf('const addFiles');
    assert.notEqual(start, -1, 'addFiles が見当たらない');
    const end = source.indexOf('\n  };', start);
    const body = source.slice(start, end);
    assert.ok(body.includes('appendDraftFiles('), 'addFiles が appendDraftFiles を呼んでいない');
  });

  test('handleSend が送信後に pendingFiles をタブ単位でクリアしている', () => {
    const source = readSrc('src/pages/ChatPage.tsx');
    const start = source.indexOf('const handleSend');
    assert.notEqual(start, -1, 'handleSend が見当たらない');
    const end = source.indexOf('\n  };', start);
    const body = source.slice(start, end);
    assert.ok(body.includes('pendingFiles: []'), 'handleSend が送信後に pendingFiles をクリアしていない');
  });
});
