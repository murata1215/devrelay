// サイクルO1 段階0（組織越境経路の封鎖）: org-isolation-guard.ts の単体テスト。
// 外部 import ゼロの純関数をコンパイル済み dist から直接 import する
// （thread-target-guard.ts / system-admin.ts と同じ流儀）。

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  isOrgIsolationFixesEnabled,
  decideApprovalActor,
  parseClientChatIdUserId,
  decideApprovalFallbackTargets,
  resolveAgentFrameMismatchPolicy,
  decideAgentFrame,
  decideBotTokenSource,
  decideLabelVisible,
} from '../dist/services/org-isolation-guard.js';

describe('isOrgIsolationFixesEnabled', () => {
  test('未設定（undefined）は有効', () => {
    assert.equal(isOrgIsolationFixesEnabled(undefined), true);
  });
  test("'0' は無効", () => {
    assert.equal(isOrgIsolationFixesEnabled('0'), false);
  });
  test("未知の値（'x' 等）は有効（'0' のときだけ無効という既存キルスイッチと同じ流儀）", () => {
    assert.equal(isOrgIsolationFixesEnabled('x'), true);
  });
});

describe('decideApprovalActor', () => {
  test('pendingUserId と actorUserId が一致 → proceed', () => {
    assert.deepEqual(decideApprovalActor({ enabled: true, pendingUserId: 'u1', actorUserId: 'u1' }), { action: 'proceed' });
  });
  test('pendingUserId と actorUserId が不一致 → deny', () => {
    assert.deepEqual(decideApprovalActor({ enabled: true, pendingUserId: 'u1', actorUserId: 'u2' }), { action: 'deny' });
  });
  test('actorUserId 未指定（Discord/Telegram 等）→ proceed', () => {
    assert.deepEqual(decideApprovalActor({ enabled: true, pendingUserId: 'u1', actorUserId: undefined }), { action: 'proceed' });
  });
  test('pendingUserId が未解決（machine.userId が取れなかった）→ proceed（fail-open）', () => {
    assert.deepEqual(decideApprovalActor({ enabled: true, pendingUserId: null, actorUserId: 'u2' }), { action: 'proceed' });
  });
  test('enabled:false → 不一致でも常に proceed', () => {
    assert.deepEqual(decideApprovalActor({ enabled: false, pendingUserId: 'u1', actorUserId: 'u2' }), { action: 'proceed' });
  });
});

describe('parseClientChatIdUserId', () => {
  test("'web:u1:tab1' → 'u1'", () => {
    assert.equal(parseClientChatIdUserId('web:u1:tab1'), 'u1');
  });
  test("'mcp:u1:s1' → 'u1'", () => {
    assert.equal(parseClientChatIdUserId('mcp:u1:s1'), 'u1');
  });
  test("'mcpask:u1:a1' → 'u1'", () => {
    assert.equal(parseClientChatIdUserId('mcpask:u1:a1'), 'u1');
  });
  test("Discord の chatId（channelId そのもの）→ null", () => {
    assert.equal(parseClientChatIdUserId('123456789012345678'), null);
  });
  test('不正な形式（プレフィックスのみ・userId 部分が空）→ null', () => {
    assert.equal(parseClientChatIdUserId('web:'), null);
  });
});

describe('decideApprovalFallbackTargets', () => {
  test('enabled:false → 常に broadcast（全 chatId を対象、従来どおり）', () => {
    const result = decideApprovalFallbackTargets({ enabled: false, ownerUserId: 'u1', allChatIds: ['web:u1:t1', 'web:u2:t2'] });
    assert.deepEqual(result, { mode: 'broadcast', targets: ['web:u1:t1', 'web:u2:t2'] });
  });
  test('ownerUserId 不明 → none（誰にも送らない）', () => {
    assert.deepEqual(decideApprovalFallbackTargets({ enabled: true, ownerUserId: null, allChatIds: ['web:u1:t1'] }), { mode: 'none', targets: [] });
  });
  test('ownerUserId のタブだけを抽出', () => {
    const result = decideApprovalFallbackTargets({
      enabled: true,
      ownerUserId: 'u1',
      allChatIds: ['web:u1:t1', 'web:u2:t2', 'web:u1:t3'],
    });
    assert.equal(result.mode, 'owner');
    assert.deepEqual(result.targets, ['web:u1:t1', 'web:u1:t3']);
  });
});

describe('resolveAgentFrameMismatchPolicy', () => {
  test('未設定（undefined）は normalize', () => {
    assert.equal(resolveAgentFrameMismatchPolicy(undefined), 'normalize');
  });
  test("'reject' は reject", () => {
    assert.equal(resolveAgentFrameMismatchPolicy('reject'), 'reject');
  });
  test("未知の値は normalize（安全側のデフォルト）", () => {
    assert.equal(resolveAgentFrameMismatchPolicy('x'), 'normalize');
  });
});

describe('decideAgentFrame', () => {
  test('未認証 + agent:connect → accept（唯一の認証入口）', () => {
    const result = decideAgentFrame({
      enabled: true, frameType: 'agent:connect', authenticatedMachineId: null,
      payloadMachineId: '', mismatchPolicy: 'normalize',
    });
    assert.deepEqual(result, { action: 'accept', machineId: null, mismatched: false });
  });
  test('未認証 + agent:connect 以外 → reject(unauthenticated)', () => {
    const result = decideAgentFrame({
      enabled: true, frameType: 'agent:ai:output', authenticatedMachineId: null,
      payloadMachineId: 'm1', mismatchPolicy: 'normalize',
    });
    assert.deepEqual(result, { action: 'reject', reason: 'unauthenticated' });
  });
  test("payloadMachineId が空文字 → 認証済み値で補完", () => {
    const result = decideAgentFrame({
      enabled: true, frameType: 'agent:ai:output', authenticatedMachineId: 'm1',
      payloadMachineId: '', mismatchPolicy: 'normalize',
    });
    assert.deepEqual(result, { action: 'accept', machineId: 'm1', mismatched: false });
  });
  test('payloadMachineId が未指定（undefined） → 認証済み値で補完', () => {
    const result = decideAgentFrame({
      enabled: true, frameType: 'agent:ai:output', authenticatedMachineId: 'm1',
      payloadMachineId: undefined, mismatchPolicy: 'normalize',
    });
    assert.deepEqual(result, { action: 'accept', machineId: 'm1', mismatched: false });
  });
  test('一致 → accept、mismatched:false', () => {
    const result = decideAgentFrame({
      enabled: true, frameType: 'agent:ai:output', authenticatedMachineId: 'm1',
      payloadMachineId: 'm1', mismatchPolicy: 'normalize',
    });
    assert.deepEqual(result, { action: 'accept', machineId: 'm1', mismatched: false });
  });
  test('不一致 + normalize（既定） → 認証済み値で上書きして accept、mismatched:true', () => {
    const result = decideAgentFrame({
      enabled: true, frameType: 'agent:ai:output', authenticatedMachineId: 'm1',
      payloadMachineId: 'm2', mismatchPolicy: 'normalize',
    });
    assert.deepEqual(result, { action: 'accept', machineId: 'm1', mismatched: true });
  });
  test('不一致 + reject → reject(machine-mismatch)', () => {
    const result = decideAgentFrame({
      enabled: true, frameType: 'agent:ai:output', authenticatedMachineId: 'm1',
      payloadMachineId: 'm2', mismatchPolicy: 'reject',
    });
    assert.deepEqual(result, { action: 'reject', reason: 'machine-mismatch' });
  });
  test('enabled:false → 常に accept、payload の値をそのまま使う', () => {
    const result = decideAgentFrame({
      enabled: false, frameType: 'agent:ai:output', authenticatedMachineId: 'm1',
      payloadMachineId: '', mismatchPolicy: 'reject',
    });
    assert.deepEqual(result, { action: 'accept', machineId: '', mismatched: false });
  });
});

describe('decideBotTokenSource', () => {
  test('enabled:false → 常に legacy', () => {
    assert.deepEqual(
      decideBotTokenSource({ enabled: false, ownerEmailConfigured: true, ownerTokenFound: true, candidateUserCount: 5, hasEnvToken: true }),
      { source: 'legacy', warn: null }
    );
  });
  test('owner 設定あり・その人の設定あり → owner-setting', () => {
    assert.deepEqual(
      decideBotTokenSource({ enabled: true, ownerEmailConfigured: true, ownerTokenFound: true, candidateUserCount: 0, hasEnvToken: false }),
      { source: 'owner-setting', warn: null }
    );
  });
  test('owner 設定あり・その人の設定なし・env あり → env（owner-token-missing 警告）', () => {
    assert.deepEqual(
      decideBotTokenSource({ enabled: true, ownerEmailConfigured: true, ownerTokenFound: false, candidateUserCount: 0, hasEnvToken: true }),
      { source: 'env', warn: 'owner-token-missing' }
    );
  });
  test('owner 設定あり・その人の設定なし・env もなし → none', () => {
    assert.deepEqual(
      decideBotTokenSource({ enabled: true, ownerEmailConfigured: true, ownerTokenFound: false, candidateUserCount: 0, hasEnvToken: false }),
      { source: 'none', warn: 'owner-token-missing' }
    );
  });
  test('owner 未設定・候補0人・env あり → env（警告なし、現行と同一）', () => {
    assert.deepEqual(
      decideBotTokenSource({ enabled: true, ownerEmailConfigured: false, ownerTokenFound: false, candidateUserCount: 0, hasEnvToken: true }),
      { source: 'env', warn: null }
    );
  });
  test('owner 未設定・候補1人 → sole-setting（現行と同一結果、owner 設定を促す警告）', () => {
    assert.deepEqual(
      decideBotTokenSource({ enabled: true, ownerEmailConfigured: false, ownerTokenFound: false, candidateUserCount: 1, hasEnvToken: false }),
      { source: 'sole-setting', warn: 'implicit-sole-owner' }
    );
  });
  test('owner 未設定・候補2人以上・env あり → env（DB は使わない、ambiguous-candidates 警告）', () => {
    assert.deepEqual(
      decideBotTokenSource({ enabled: true, ownerEmailConfigured: false, ownerTokenFound: false, candidateUserCount: 2, hasEnvToken: true }),
      { source: 'env', warn: 'ambiguous-candidates' }
    );
  });
  test('owner 未設定・候補2人以上・env もなし → none', () => {
    assert.deepEqual(
      decideBotTokenSource({ enabled: true, ownerEmailConfigured: false, ownerTokenFound: false, candidateUserCount: 3, hasEnvToken: false }),
      { source: 'none', warn: 'ambiguous-candidates' }
    );
  });
});

describe('decideLabelVisible', () => {
  test('allowedUserIds に含まれる → true', () => {
    assert.equal(decideLabelVisible({ enabled: true, sessionUserId: 'u1', allowedUserIds: ['u1', 'u2'] }), true);
  });
  test('allowedUserIds に含まれない → false', () => {
    assert.equal(decideLabelVisible({ enabled: true, sessionUserId: 'u3', allowedUserIds: ['u1', 'u2'] }), false);
  });
  test('allowedUserIds が空 → false（fail-closed）', () => {
    assert.equal(decideLabelVisible({ enabled: true, sessionUserId: 'u1', allowedUserIds: [] }), false);
  });
  test('sessionUserId が null → false', () => {
    assert.equal(decideLabelVisible({ enabled: true, sessionUserId: null, allowedUserIds: ['u1'] }), false);
  });
  test('enabled:false → 常に true（従来どおり全セッションの見出しを表示）', () => {
    assert.equal(decideLabelVisible({ enabled: false, sessionUserId: null, allowedUserIds: [] }), true);
  });
});
