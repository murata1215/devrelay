// MCP 承認待ちプランサイクル（2026-12-21）: 配線（wiring）のソース静的ガード
// （node:fs のみ。mcp-list-projects-wiring.test.mjs と同じ手口）。
//
// これが無いと、将来のリファクタで以下が黙って外れても気づけない:
// - 3 ツールがキルスイッチ DEVRELAY_MCP_PENDING_PLANS の内側から出る
// - list_pending_plans が自分のスレッド（userId）・一時セッション除外から外れ、他人のプランや内部セッションが混ざる
// - 承認待ちを消す処理が sendPromptToAgent / execConversation のどちらかから外れ、e 実行後も承認できてしまう（二重承認）
// - approve_implementation の引数・文言が変わり、既存クライアントの後方互換が壊れる

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const serverRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => readFileSync(path.join(serverRoot, rel), 'utf8');

describe('tools.ts: 3 ツールの登録', () => {
  const src = read('src/mcp/tools.ts');

  test('3 ツールが登録され、キルスイッチの if の内側にある', () => {
    for (const name of ['list_pending_plans', 'approve_plan', 'reject_plan']) {
      const at = src.indexOf(`'${name}'`);
      assert.ok(at > 0, `${name} not found`);
      const guardAt = src.lastIndexOf('isPendingPlansEnabled(process.env.DEVRELAY_MCP_PENDING_PLANS)', at);
      assert.ok(guardAt > 0 && at - guardAt < 12000, `${name} がキルスイッチの内側にない`);
    }
  });

  test('list_pending_plans は参照系（readOnlyHint）で「書き込み系ツール」より前、approve/reject は後', () => {
    const writeSection = src.indexOf('書き込み系ツール（readOnlyHint');
    assert.ok(src.indexOf("'list_pending_plans'") < writeSection);
    assert.ok(src.indexOf("'approve_plan'") > writeSection);
    assert.ok(src.indexOf("'reject_plan'") > writeSection);
    const listBlock = src.slice(src.indexOf("'list_pending_plans'"), src.indexOf("'list_pending_plans'") + 4500);
    assert.match(listBlock, /readOnlyHint: true/);
  });

  test('一覧のクエリは userId と一時セッション除外を通っている', () => {
    const at = src.indexOf("'list_pending_plans'");
    const block = src.slice(at, at + 4500);
    assert.match(block, /where: \{\s*userId,/);
    assert.match(block, /buildEphemeralSessionIdExclusion\(\)/);
  });

  test('approve_plan / reject_plan は decidePendingPlanTarget（所有者・状態判定）を必ず通る', () => {
    assert.ok(src.includes('decidePendingPlanTarget('));
    assert.equal((src.match(/resolvePendingPlanTarget\(planId, sessionId/g) ?? []).length, 2);
  });

  test('MCP 発の承認は approve_implementation と同じ approveMcpSubmission を呼ぶ', () => {
    assert.match(src, /return approveMcpSubmission\(session!\.projectId, session!\.id, note\)/);
    assert.match(src, /async \(\{ projectId, submissionId, note \}\) => approveMcpSubmission\(projectId, submissionId, note\)/);
  });
});

describe('tools.ts: approve_implementation の後方互換', () => {
  const src = read('src/mcp/tools.ts');
  test('引数・説明文・主要なエラー文言が変わっていない', () => {
    const at = src.indexOf("'approve_implementation',");
    const block = src.slice(at, at + 1100);
    assert.match(block, /Approve the implementation plan and start execution\. IMPORTANT: Always confirm with the user before calling this\. The AI agent will begin making code changes\./);
    assert.match(block, /projectId: z\.string\(\)\.describe\('The project ID'\)/);
    assert.match(block, /submissionId: z\.string\(\)\.describe\('The submission ID from submit_instruction'\)/);
    assert.ok(src.includes("'This submission has already been approved.'"));
    assert.ok(src.includes("'Failed to start execution. Please try again.'"));
    assert.ok(src.includes('evaluateApproveGuard({'));
  });
});

describe('agent-manager.ts: 承認待ちの記録と消去', () => {
  const src = read('src/services/agent-manager.ts');
  test('消去は sendPromptToAgent と execConversation の両方にある', () => {
    const send = src.indexOf('export async function sendPromptToAgent(');
    const exec = src.indexOf('export async function execConversation(');
    assert.ok(send > 0 && exec > 0);
    const clearCalls = [...src.matchAll(/await clearPendingPlan\(sessionId\)/g)].map((m) => m.index);
    assert.equal(clearCalls.length, 2);
    assert.ok(clearCalls.some((i) => i > send && i < exec), 'sendPromptToAgent に消去が無い');
    assert.ok(clearCalls.some((i) => i > exec), 'execConversation に消去が無い');
  });
  test('記録は shouldRecordPendingPlan（!isExec && 印あり）を条件にして aiMessage.id を書く', () => {
    assert.match(src, /shouldRecordPendingPlan\(\{[\s\S]{0,300}isExec: !!isExec,[\s\S]{0,100}planMarkerPresent,/);
    assert.match(src, /pendingPlanMessageId: aiMessage\.id/);
  });
  test('消去はキルスイッチ OFF で何もしない', () => {
    const at = src.indexOf('async function clearPendingPlan(');
    assert.match(src.slice(at, at + 300), /if \(!isPendingPlansEnabled\(process\.env\.DEVRELAY_MCP_PENDING_PLANS\)\) return;/);
  });
});

describe('interactive-plan-approval.ts', () => {
  const src = read('src/services/interactive-plan-approval.ts');
  test('承認は atomic claim（buildInteractiveClaimWhere）→ 失敗時は claim 解放と exec Message 削除', () => {
    assert.match(src, /updateMany\(\{\s*where: buildInteractiveClaimWhere\(sessionId, planId\)/);
    assert.match(src, /buildInteractiveClaimReleaseWhere\(sessionId, claimedAt\)/);
    assert.match(src, /prisma\.message\.delete\(\{ where: \{ id: execMessageId \} \}\)/);
  });
  test('exec Message の content は get_build_status のアンカー用に "exec" 完全一致', () => {
    assert.match(src, /content: 'exec',/);
  });
});

describe('スキーマ・DB 変更', () => {
  test('schema.prisma に 2 列と index、0045 SQL に ADD COLUMN がある', () => {
    const schema = read('prisma/schema.prisma');
    assert.match(schema, /pendingPlanMessageId String\?/);
    assert.match(schema, /pendingPlanAt\s+DateTime\?/);
    assert.match(schema, /@@index\(\[userId, pendingPlanAt\]\)/);
    const sql = read('db/changes/0045_session_pending_plan.sql');
    assert.match(sql, /ADD COLUMN IF NOT EXISTS "pendingPlanMessageId" TEXT/);
    assert.match(sql, /ADD COLUMN IF NOT EXISTS "pendingPlanAt" TIMESTAMP\(3\)/);
  });
});
