// 要約スイッチサイクル（2026-11-28）: Project.replySummaryEnabled による3箇所のゲートの静的ガード
// （node:fs、dist/ には依存しない。response-split-service-wiring.test.mjs と同じ手口）。
//
// これが無いと、将来のリファクタで以下が黙って崩れても気づけない:
// - services/reply-summary.ts が「最後の砦」の判定を失い、呼び出し側のミスで OFF のプロジェクトでも
//   課金される要約 AI 呼び出しが発生してしまう
// - services/agent-manager.ts が AI 回答契約の前置文を、要約しないプロジェクトにも送り続け
//   （実態と異なる指示を送る）、かつスレッド状態バッジ用の印の前置とゲートが混線する

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const serverRoot = path.resolve(__dirname, '..');
const readSource = (relPath) => readFileSync(path.join(serverRoot, relPath), 'utf8');

describe('reply-summary.ts: 最後の砦', () => {
  const source = readSource('src/services/reply-summary.ts');

  test('generateReplySummary は projectReplySummaryEnabled を最初に見て false なら即 null を返す', () => {
    const fnStart = source.indexOf('export async function generateReplySummary');
    assert.ok(fnStart > 0, 'generateReplySummary が見つからない');
    const fnBody = source.slice(fnStart, fnStart + 400);
    assert.match(fnBody, /if \(!input\.projectReplySummaryEnabled\) return null;/);
  });
});

describe('agent-manager.ts: AI 回答契約の前置は replySummaryEnabled がある場合のみ', () => {
  const source = readSource('src/services/agent-manager.ts');

  test('session クエリで project.replySummaryEnabled を取得している（新規 DB 問い合わせを増やさない）', () => {
    assert.match(source, /replySummaryEnabled: true/);
  });

  test('BRIEF_REPLY_PROMPT_LINE の前置条件に replySummaryEnabled が含まれる', () => {
    const idx = source.indexOf('promptToSend = `${BRIEF_REPLY_PROMPT_LINE}');
    assert.ok(idx > 0, 'BRIEF_REPLY_PROMPT_LINE の前置箇所が見つからない');
    const before = source.slice(Math.max(0, idx - 400), idx);
    assert.match(before, /replySummaryEnabled &&/, 'replySummaryEnabled がゲート条件に入っていない');
  });

  test('スレッド状態バッジの PLAN_MARKER_PROMPT_LINE 前置は replySummaryEnabled の影響を受けない（別機能のため）', () => {
    const idx = source.indexOf('promptToSend = `${PLAN_MARKER_PROMPT_LINE}');
    assert.ok(idx > 0, 'PLAN_MARKER_PROMPT_LINE の前置箇所が見つからない');
    const before = source.slice(Math.max(0, idx - 400), idx);
    assert.ok(!before.includes('replySummaryEnabled &&'), 'スレッド状態バッジの前置に replySummaryEnabled を混線させないこと');
  });
});
