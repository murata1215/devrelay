// MCP スレッド続き書き込みサイクル（2026-12-21）: 配線（wiring）のソース静的ガード。
// 将来のリファクタで以下が黙って外れても気づけるようにする:
// - 3 ツールがキルスイッチの内側にある
// - submit_instruction / ask_project のスキーマに sessionId が無いまま（後方互換）
// - post_to_thread が既存スレッドの文脈を続ける（forceNewSession=false・scope 解決）／WebUI のタブを奪わない

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const serverRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = readFileSync(path.join(serverRoot, 'src/mcp/tools.ts'), 'utf8');

/** 'name', で始まる server.tool 定義の本文（次の server.tool までの範囲）を返す */
function toolBody(name) {
  const at = src.indexOf(`'${name}',\n`);
  assert.ok(at > 0, `${name} not found`);
  const next = src.indexOf('server.tool(', at + 10);
  return src.slice(at, next > 0 ? next : src.length);
}

describe('tools.ts: 3 ツールの登録', () => {
  test('3 ツールがキルスイッチの if の内側にある', () => {
    const guardAt = src.indexOf('if (isThreadContinueEnabled(process.env.DEVRELAY_MCP_THREAD_CONTINUE))');
    assert.ok(guardAt > 0);
    for (const name of ['list_threads', 'post_to_thread', 'get_thread_turn']) {
      const at = src.indexOf(`'${name}',\n`);
      assert.ok(at > guardAt && at - guardAt < 30000, `${name} がキルスイッチの内側にない`);
    }
  });
});

describe('後方互換: 既存ツールに sessionId を足していない', () => {
  test('submit_instruction / ask_project のスキーマに sessionId が無い', () => {
    const submitHead = toolBody('submit_instruction').split('async (')[0];
    const askHead = toolBody('ask_project').split('async (')[0];
    assert.ok(!/sessionId\s*:/.test(submitHead), 'submit_instruction に sessionId が追加されている');
    assert.ok(!/sessionId\s*:/.test(askHead), 'ask_project に sessionId が追加されている');
    assert.ok(/projectId: z\.string\(\)/.test(submitHead));
  });
});

describe('post_to_thread の配線', () => {
  const body = toolBody('post_to_thread');
  test('既存スレッドの文脈を続ける（forceNewSession=false・scope 解決）', () => {
    assert.match(body, /false, \/\/ forceNewSession/);
    assert.match(body, /resolveScopeOptionsForSession\(sessionId\)/);
    assert.ok(!/createSession\(/.test(body), '新しい Session を作ってはいけない');
  });
  test('ChannelSession（WebUI のタブ）を更新しない', () => {
    assert.ok(!/channelSession/i.test(body));
  });
  test('状態変更の前に権限判定・ロックを行う', () => {
    assert.ok(body.indexOf('decideThreadWrite(') < body.indexOf('prisma.message.create('));
    assert.ok(body.indexOf('acquireThreadWriteLock(') < body.indexOf('decideThreadWrite('));
    assert.match(body, /releaseThreadWriteLock\(sessionId\)/);
  });
  test('question は読み取り専用ポリシー、instruction は chat ポリシー', () => {
    assert.match(body, /resolvePermissionPolicy\('ask'\)/);
    assert.match(body, /resolvePermissionPolicy\('chat'/);
  });
});

describe('list_threads / get_thread_turn の配線', () => {
  test('list_threads は自分のスレッド・一時セッション除外', () => {
    const body = toolBody('list_threads');
    assert.match(body, /userId,\n\s+status:/);
    assert.match(body, /buildEphemeralSessionIdExclusion\(\)/);
  });
  test('get_thread_turn は所有者チェックをする', () => {
    const body = toolBody('get_thread_turn');
    assert.match(body, /session\.userId !== userId/);
  });
});

describe('list_pending_plans: 承認済み MCP スレッドの追記プラン', () => {
  test('OR 条件に承認済み + pendingPlanMessageId を含む', () => {
    assert.match(src, /origin: 'mcp', approvedAt: \{ not: null \}, pendingPlanMessageId: \{ not: null \}/);
  });
});
