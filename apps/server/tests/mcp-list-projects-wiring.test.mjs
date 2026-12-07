// MCP list_projects 最近使った順サイクル（2026-12-06）: 配線（wiring）のソース静的ガード
// （node:fs のみ、dist/ には依存しない。knowledge-wiring.test.mjs / late-output-wiring.test.mjs
// と同じ手口）。
//
// これが無いと、将来のリファクタで以下が黙って外れても気づけない:
// - sortBy/limit 引数が list_projects の inputSchema から外れる（後方互換のための分岐自体が消える）
// - normalizeListProjectsOptions() を経由せず素朴な if 分岐に書き換えられ、
//   キルスイッチ DEVRELAY_MCP_LIST_RECENT のクランプ・無効化ロジックが分裂する
// - Session 集約 (groupBy) が buildEphemeralSessionIdExclusion() を経由しなくなり、
//   teamexec_/crossquery_ 等の一時セッションが「最終アクティビティ」に混入する
// - lastActivityAt 等の新フィールドが sortBy==='recent' の条件を外れて無条件に出るようになり、
//   引数なし呼び出しの後方互換（旧レスポンスとの構造的同一性）が崩れる
// - list_projects が「書き込み系ツール」セクションへ移動する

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

describe('tools.ts: list_projects の引数・配線', () => {
  const source = readServerSource('src/mcp/tools.ts');
  const start = source.indexOf("'list_projects'");
  const end = source.indexOf("'search_project_context'");

  test('list_projects ツールが登録されている', () => {
    assert.ok(start > 0, 'list_projects not found');
  });

  test('list_projects は「書き込み系ツール」セクションより前（参照系）に置かれている', () => {
    const writeSectionIndex = source.indexOf('書き込み系ツール');
    assert.ok(writeSectionIndex > 0, '書き込み系ツール セクションコメントが見つからない');
    assert.ok(start < writeSectionIndex, 'list_projects は「書き込み系ツール」セクションより前に置くこと');
  });

  test('inputSchema に sortBy / limit の任意引数がある', () => {
    const body = source.slice(start, end);
    assert.match(body, /sortBy:\s*z\.enum\(\['name',\s*'recent'\]\)\.optional\(\)/);
    assert.match(body, /limit:\s*z\.number\(\)\.optional\(\)/);
  });

  test('normalizeListProjectsOptions() を経由してキルスイッチ判定する', () => {
    const body = source.slice(start, end);
    assert.match(body, /normalizeListProjectsOptions\(\{/);
    assert.match(body, /isListProjectsRecentEnabled\(process\.env\.DEVRELAY_MCP_LIST_RECENT\)/);
  });

  test('recent 分岐の Session 集約が buildEphemeralSessionIdExclusion() を経由する（一時セッション混入防止）', () => {
    const body = source.slice(start, end);
    const groupByIdx = body.indexOf('prisma.session.groupBy(');
    assert.ok(groupByIdx > 0, 'prisma.session.groupBy( not found in list_projects body');
    const groupByBlock = body.slice(groupByIdx, groupByIdx + 400);
    assert.match(groupByBlock, /buildEphemeralSessionIdExclusion\(\)/);
  });

  test('直近スレッド取得（distinct projectId）も buildEphemeralSessionIdExclusion() を経由する', () => {
    const body = source.slice(start, end);
    const findManyIdx = body.indexOf("distinct: ['projectId']");
    assert.ok(findManyIdx > 0, "distinct: ['projectId'] not found");
    const block = body.slice(Math.max(0, findManyIdx - 400), findManyIdx);
    assert.match(block, /buildEphemeralSessionIdExclusion\(\)/);
  });

  test('新フィールド lastActivityAt は sortBy===\'recent\' 分岐の中にのみ出現する（name 分岐には出ない）', () => {
    const body = source.slice(start, end);
    const nameModeIdx = body.indexOf("if (options.sortBy === 'name')");
    const recentModeIdx = body.indexOf("// sortBy === 'recent'");
    assert.ok(nameModeIdx > 0 && recentModeIdx > nameModeIdx, 'expected two branches in order');
    const nameBranch = body.slice(nameModeIdx, recentModeIdx);
    const recentBranch = body.slice(recentModeIdx);
    assert.ok(!/lastActivityAt/.test(nameBranch), 'lastActivityAt leaked into the name-mode branch (breaks backward compatibility)');
    assert.match(recentBranch, /lastActivityAt:/);
    assert.match(recentBranch, /lastThreadTitle:/);
    assert.match(recentBranch, /lastBuildSummary:/);
    assert.match(recentBranch, /lastThreadId:/);
  });

  test('name 分岐の返却キーは従来の7つのみ（id/name/path/machine/machineId/online/aiTool）', () => {
    const body = source.slice(start, end);
    const nameModeIdx = body.indexOf("if (options.sortBy === 'name')");
    const recentModeIdx = body.indexOf("// sortBy === 'recent'");
    const nameBranch = body.slice(nameModeIdx, recentModeIdx);
    const mapIdx = nameBranch.indexOf('const result = projects.map(p => ({');
    assert.ok(mapIdx > 0, 'result map not found in name branch');
    const mapBlock = nameBranch.slice(mapIdx, mapIdx + 400);
    for (const key of ['id:', 'name:', 'path:', 'machine:', 'machineId:', 'online:', 'aiTool:']) {
      assert.ok(mapBlock.includes(key), `expected key ${key} in name-mode result map`);
    }
    assert.ok(!mapBlock.includes('lastActivityAt'), 'name-mode result map must not include new recent-only fields');
  });
});
