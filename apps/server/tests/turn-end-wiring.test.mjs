// ゴースト進捗ボックス根治サイクル（2026-12-03）: ターン終了シグナル（`web:turn:ended`）の
// 配線（wiring）ソース静的ガード（node:fs のみ、dist/ には依存しない。
// late-output-wiring.test.mjs と同じ手口）。
//
// これが無いと、将来のリファクタで以下が黙って外れても気づけない:
// - `stopProgressTracking()` / `finalizeProgress()` が tracker を回収しても
//   `emitTurnEnded()` を呼ばなくなり、本サイクルの根治（`sessionParticipants` に依存しない
//   負のシグナル）が無言で後退する
// - `startProgressTracking()` 冒頭の「新しいターン開始前の既存 tracker 掃除」が
//   `{ emitTurnEnd: false }` を渡さなくなり、新ターン開始のたびに無関係な `web:turn:ended`
//   （reason:'stopped'）が余計に飛ぶ

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const serverRoot = path.resolve(__dirname, '..');

function readServerSource(relPath) {
  return readFileSync(path.join(serverRoot, relPath), 'utf8');
}

describe('session-manager.ts: stopProgressTracking が emitTurnEnded を呼ぶ', () => {
  const source = readServerSource('src/services/session-manager.ts');

  test('stopProgressTracking() 本体に emitTurnEnded(sessionId, \'stopped\' がある', () => {
    const fnIdx = source.indexOf('export function stopProgressTracking');
    assert.ok(fnIdx > 0, 'stopProgressTracking not found');
    const body = source.slice(fnIdx, fnIdx + 800);
    assert.match(body, /emitTurnEnded\(sessionId,\s*'stopped'/, 'stopProgressTracking が emitTurnEnded(\'stopped\') を呼んでいない');
  });
});

describe('session-manager.ts: finalizeProgress の finally が emitTurnEnded を呼ぶ', () => {
  const source = readServerSource('src/services/session-manager.ts');

  test('finally ブロックで progressTrackers.delete の後に emitTurnEnded(sessionId, \'completed\' がある', () => {
    const fnIdx = source.indexOf('export async function finalizeProgress');
    assert.ok(fnIdx > 0, 'finalizeProgress not found');
    const body = source.slice(fnIdx, fnIdx + 6000);
    const finallyIdx = body.indexOf('} finally {');
    assert.ok(finallyIdx > 0, 'finally block not found inside finalizeProgress');
    const deleteIdx = body.indexOf('progressTrackers.delete(sessionId);', finallyIdx);
    const emitIdx = body.indexOf("emitTurnEnded(sessionId, 'completed')", finallyIdx);
    assert.ok(deleteIdx > finallyIdx, 'progressTrackers.delete not found in finally');
    assert.ok(emitIdx > deleteIdx, 'emitTurnEnded(\'completed\') must come after progressTrackers.delete in finally');
  });
});

describe('session-manager.ts: startProgressTracking の掃除呼び出しはシグナルを抑止する', () => {
  const source = readServerSource('src/services/session-manager.ts');

  test('startProgressTracking() 冒頭の stopProgressTracking 呼び出しに { emitTurnEnd: false } が付く', () => {
    const fnIdx = source.indexOf('export async function startProgressTracking');
    assert.ok(fnIdx > 0, 'startProgressTracking not found');
    const body = source.slice(fnIdx, fnIdx + 400);
    assert.match(body, /stopProgressTracking\(sessionId,\s*\{\s*emitTurnEnd:\s*false\s*\}\)/,
      'startProgressTracking が既存 tracker 掃除で emitTurnEnd:false を渡していない（無関係な web:turn:ended が新ターン開始のたびに飛ぶ）');
  });
});

describe('emitTurnEnded(): decideTurnEndEmit を経由する', () => {
  const source = readServerSource('src/services/session-manager.ts');

  test('emitTurnEnded 内で decideTurnEndEmit の判定後にだけ配信する', () => {
    const fnIdx = source.indexOf('function emitTurnEnded(');
    assert.ok(fnIdx > 0, 'emitTurnEnded not found');
    const body = source.slice(fnIdx, fnIdx + 800);
    assert.ok(body.includes('decideTurnEndEmit('), 'emitTurnEnded が decideTurnEndEmit を呼んでいない');
    assert.ok(body.includes('broadcastWebRawMessageToUser('), 'emitTurnEnded が broadcastWebRawMessageToUser を使っていない（所有者スコープ配信の逸脱）');
    assert.ok(body.includes("type: 'web:turn:ended'"), 'emitTurnEnded が web:turn:ended フレームを送っていない');
  });
});
