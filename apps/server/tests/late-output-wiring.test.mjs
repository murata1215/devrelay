// 再起動耐性サイクル 追補（2026-12-02）のゴーストtracker根治の配線（wiring）ソース静的ガード
// （node:fs のみ、dist/ には依存しない。cross-ask-isolation-wiring.test.mjs と同じ手口）。
//
// これが無いと、将来のリファクタで以下が黙って外れても気づけない:
// - `ensureTrackerForLateOutput()` が `shouldRearmTracker()` の判定を経由せず、
//   再び「完了後の遅延出力で無条件に再武装」する既存バグへ逆戻りする
// - `turn-recovery.ts`（再起動復元）の `inFlightTurns.start()` が
//   `ensureTrackerForLateOutput()` より後に呼ばれるよう入れ替わり、
//   復元直後の再武装が常に拒否されてしまう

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

describe('session-manager.ts: ensureTrackerForLateOutput が shouldRearmTracker を経由する', () => {
  const source = readServerSource('src/services/session-manager.ts');

  test('shouldRearmTracker( の呼び出しが tracker.updateInterval = setInterval より前にある', () => {
    const fnIdx = source.indexOf('export async function ensureTrackerForLateOutput');
    assert.ok(fnIdx > 0, 'ensureTrackerForLateOutput not found');
    const body = source.slice(fnIdx, fnIdx + 2000);
    const gateIdx = body.indexOf('shouldRearmTracker(');
    const armIdx = body.indexOf('tracker.updateInterval = setInterval(');
    assert.ok(gateIdx > 0, 'shouldRearmTracker call not found inside ensureTrackerForLateOutput');
    assert.ok(armIdx > gateIdx, 'shouldRearmTracker must precede tracker arming');
  });

  test('拒否時は null を返し progressTrackers.set を呼ばない', () => {
    const fnIdx = source.indexOf('export async function ensureTrackerForLateOutput');
    const body = source.slice(fnIdx, fnIdx + 2000);
    const gateIdx = body.indexOf('if (!shouldRearmTracker(');
    assert.ok(gateIdx > 0, 'negative-branch gate not found');
    const gateBlock = body.slice(gateIdx, gateIdx + 500);
    assert.match(gateBlock, /return null;/);
  });
});

describe('turn-recovery.ts: inFlightTurns.start が ensureTrackerForLateOutput より前', () => {
  const source = readServerSource('src/services/turn-recovery.ts');

  test('recoverInFlightTurns() 内で start( が ensureTrackerForLateOutput( より前に呼ばれる', () => {
    const fnIdx = source.indexOf('export async function recoverInFlightTurns');
    assert.ok(fnIdx > 0, 'recoverInFlightTurns not found');
    const body = source.slice(fnIdx);
    const startIdx = body.indexOf('inFlightTurns.start(');
    const rearmIdx = body.indexOf('ensureTrackerForLateOutput(');
    assert.ok(startIdx > 0 && rearmIdx > 0, 'expected calls not found');
    assert.ok(rearmIdx > startIdx, 'ensureTrackerForLateOutput must come after inFlightTurns.start so recovery still re-arms');
  });
});
