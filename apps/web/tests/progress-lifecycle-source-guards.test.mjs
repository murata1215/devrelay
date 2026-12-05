// ゴースト進捗ボックス根治サイクル（2026-12-03）のソースガード（ChatPage.tsx / useWebSocket.ts を
// 文字列検査する。server-filter-source-guards.test.mjs と同じ流儀）。

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const webRoot = path.resolve(__dirname, '..');
const readSrc = (relPath) => readFileSync(path.join(webRoot, relPath), 'utf8');

describe('ソースガード: clearProgressOnTab は生の suppressConnectRef 早期 return に戻っていない', () => {
  test('`if (isConnectResponse) return;` パターンが復活していない', () => {
    const source = readSrc('src/pages/ChatPage.tsx');
    assert.equal(/const isConnectResponse = suppressConnectRef\.current;\s*\n\s*if \(isConnectResponse\) return;/.test(source), false,
      'clearProgressOnTab が decideProgressClear を経由せず、本文を見ない無条件 suppress に戻っている');
  });

  test('clearProgressOnTab は decideProgressClear を使っている', () => {
    const source = readSrc('src/pages/ChatPage.tsx');
    const start = source.indexOf('const clearProgressOnTab = useCallback(');
    assert.notEqual(start, -1, 'clearProgressOnTab が見当たらない');
    const end = source.indexOf('\n  }, []);', start);
    const body = source.slice(start, end);
    assert.ok(body.includes('decideProgressClear('), 'clearProgressOnTab が decideProgressClear を呼んでいない');
    assert.ok(body.includes('isProgressHealFlagEnabled()'), 'clearProgressOnTab がキルスイッチを見ていない');
  });
});

describe('ソースガード: web:turn:ended の受信経路一式', () => {
  test('useWebSocket.ts: web:turn:ended ケースが onTurnEnded を呼んでいる', () => {
    const source = readSrc('src/hooks/useWebSocket.ts');
    assert.ok(/case 'web:turn:ended':\s*\n\s*cb\?\.onTurnEnded\?\.\(msg\.payload\);/.test(source),
      "useWebSocket.ts の 'web:turn:ended' ケースが onTurnEnded を呼んでいない");
  });

  test('ChatPage.tsx: handleTurnEnded が decideTurnEndedClear を使い、useWebSocket に配線されている', () => {
    const source = readSrc('src/pages/ChatPage.tsx');
    const start = source.indexOf('const handleTurnEnded = useCallback(');
    assert.notEqual(start, -1, 'handleTurnEnded が見当たらない');
    const end = source.indexOf('\n  }, []);', start);
    const body = source.slice(start, end);
    assert.ok(body.includes('decideTurnEndedClear('), 'handleTurnEnded が decideTurnEndedClear を呼んでいない');
    assert.ok(source.includes('onTurnEnded: handleTurnEnded,'), 'useWebSocket の callbacks に onTurnEnded が配線されていない');
  });
});

describe('ソースガード: 自己修復ウォッチドッグが isProgressStale を使っている', () => {
  test('ChatPage.tsx に isProgressStale を使う setInterval ウォッチドッグがある', () => {
    const source = readSrc('src/pages/ChatPage.tsx');
    assert.ok(source.includes('isProgressStale({'), '自己修復ウォッチドッグが isProgressStale を呼んでいない');
    assert.ok(source.includes('DEFAULT_PROGRESS_STALE_AFTER_MS'), 'ウォッチドッグがしきい値定数を使っていない');
  });
});

describe('ソースガード: handleSessionInfo がセッション切替時に古い進捗をリセットする', () => {
  test('handleSessionInfo が progressFromOldSession 判定を経由して progress をリセットする', () => {
    const source = readSrc('src/pages/ChatPage.tsx');
    const start = source.indexOf('const handleSessionInfo = useCallback(');
    assert.notEqual(start, -1, 'handleSessionInfo が見当たらない');
    const end = source.indexOf('\n  }, [loadHistory]);', start);
    const body = source.slice(start, end);
    assert.ok(body.includes('progressFromOldSession'), 'handleSessionInfo が古い進捗の判定をしていない（session-mismatch による永久残留の再発）');
  });
});
