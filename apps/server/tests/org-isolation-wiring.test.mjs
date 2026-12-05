// サイクルO1 段階0（組織越境経路の封鎖）: 各修正箇所の配線をソースの静的ガードで固定する
// （thread-target-wiring.test.mjs / inflight-state-file-wiring.test.mjs と同じ流儀。
// DB/ネットワークを叩く関数のため import せず、ソースコードの文字列を検査する）。

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const serverRoot = join(__dirname, '..');

const agentManagerSource = readFileSync(join(serverRoot, 'src/services/agent-manager.ts'), 'utf-8');
const webTsSource = readFileSync(join(serverRoot, 'src/platforms/web.ts'), 'utf-8');
const mcpToolsSource = readFileSync(join(serverRoot, 'src/mcp/tools.ts'), 'utf-8');
const botSupervisorSource = readFileSync(join(serverRoot, 'src/services/bot-supervisor.ts'), 'utf-8');
const inflightBusyDetailSource = readFileSync(join(serverRoot, 'src/services/inflight-busy-detail.ts'), 'utf-8');

function firstIndexOf(source, needle, label) {
  const idx = source.indexOf(needle);
  assert.notEqual(idx, -1, `ソース中に "${needle}" が見つかりません${label ? ` (${label})` : ''}`);
  return idx;
}

describe('項目2: agent-manager.ts の Agent WS 認証ゲート', () => {
  test('decideAgentFrame の呼び出しが switch (message.type) より前にある', () => {
    const decideIdx = firstIndexOf(agentManagerSource, 'decideAgentFrame(');
    const switchIdx = firstIndexOf(agentManagerSource, 'switch (message.type) {');
    assert.ok(decideIdx < switchIdx, 'decideAgentFrame は dispatch switch より前に呼ぶこと');
  });

  test('await authPromise が decideAgentFrame より前にある（認証中のレース対策）', () => {
    const awaitIdx = firstIndexOf(agentManagerSource, 'await authPromise;');
    const decideIdx = firstIndexOf(agentManagerSource, 'decideAgentFrame(');
    assert.ok(awaitIdx < decideIdx, 'await authPromise は decideAgentFrame より前にあること');
  });

  test('未認証/不一致フレームは reject されると return する（switch に到達しない）', () => {
    assert.match(agentManagerSource, /if \(decision\.action === 'reject'\) \{\s*console\.warn\([^)]*\);\s*return;\s*\}/);
  });
});

describe('項目1-a: ツール承認の actor 検証', () => {
  test('handleToolApprovalUserResponse が actorUserId を受け取り decideApprovalActor を使う', () => {
    assert.match(agentManagerSource, /export function handleToolApprovalUserResponse\(\s*requestId: string,\s*response: \{[^}]*\},\s*actorUserId\?: string\s*\): boolean \{/s);
    const fnIdx = firstIndexOf(agentManagerSource, 'export function handleToolApprovalUserResponse(');
    const decideIdx = firstIndexOf(agentManagerSource, 'decideApprovalActor(');
    assert.ok(fnIdx < decideIdx, 'decideApprovalActor は handleToolApprovalUserResponse の中で呼ぶこと');
  });

  test('actor 不一致は deny で false を返す（pending を消さず、Agent にも転送しない）', () => {
    const idx = firstIndexOf(agentManagerSource, "if (actorDecision.action === 'deny') {");
    const snippet = agentManagerSource.slice(idx, idx + 400);
    assert.match(snippet, /console\.warn\(/);
    assert.match(snippet, /return false;/);
    // この return より前に clearTimeout/delete が無いこと（pending を消さないこと）の確認
    const deleteIdx = agentManagerSource.indexOf('pendingToolApprovalRequests.delete(requestId);', idx);
    const returnFalseIdx = snippet.indexOf('return false;') + idx;
    assert.ok(deleteIdx === -1 || deleteIdx > returnFalseIdx, 'deny 時は pending を削除しないこと');
  });

  test('web.ts の呼び出しに userId が渡っている', () => {
    assert.match(webTsSource, /handleToolApprovalUserResponse\(msg\.payload\.requestId, \{[\s\S]*?\}, userId\);/);
  });

  test('web.ts の getPendingToolApprovalsForSession 呼び出し 2 箇所に userId が渡っている（再接続復元の絞り込み）', () => {
    const matches = [...webTsSource.matchAll(/getPendingToolApprovalsForSession\([^)]*\)/g)];
    assert.equal(matches.length, 2, '呼び出しは2箇所（初回接続復元・//connect後復元）であること');
    for (const m of matches) {
      assert.match(m[0], /,\s*userId\)$/, `userId を渡すこと: ${m[0]}`);
    }
  });

  test('web.ts に broadcastWebRawMessageToUser が export されている', () => {
    assert.match(webTsSource, /export function broadcastWebRawMessageToUser\(userId: string, message: ServerToWebMessage\): number \{/);
  });

  test('Discord/Telegram 側の呼び出しには actorUserId を渡していない（bot 経路は無改造）', () => {
    const discordSource = readFileSync(join(serverRoot, 'src/platforms/discord.ts'), 'utf-8');
    const telegramSource = readFileSync(join(serverRoot, 'src/platforms/telegram.ts'), 'utf-8');
    for (const source of [discordSource, telegramSource]) {
      const calls = [...source.matchAll(/handleToolApprovalUserResponse\(requestId, \{[^}]*\}\);/g)];
      assert.equal(calls.length, 2, '呼び出しは2箇所（AskUserQuestion応答・allow/deny等）で、どちらも第3引数を渡さず }); で終わること');
    }
  });
});

describe('項目1-b: 承認フォールバックブロードキャストの限定', () => {
  test('broadcastToolApprovalToWeb が ownerUserId を受け取る', () => {
    assert.match(agentManagerSource, /function broadcastToolApprovalToWeb\(sessionId: string, message: ServerToWebMessage, ownerUserId\?: string \| null\)/);
  });

  test('decideApprovalFallbackTargets の判定が参加者 0 件の分岐内にある', () => {
    // JSDoc コメント中の言及（`decideApprovalFallbackTargets()`）を拾わないよう、
    // 関数本体の開始位置より後ろだけを検索する
    const fnIdx = firstIndexOf(agentManagerSource, 'function broadcastToolApprovalToWeb(');
    const participantsReturnIdx = agentManagerSource.indexOf('return;', fnIdx);
    const decideIdx = agentManagerSource.indexOf('decideApprovalFallbackTargets(', fnIdx);
    assert.ok(participantsReturnIdx !== -1 && decideIdx !== -1 && participantsReturnIdx < decideIdx, 'decideApprovalFallbackTargets は参加者ありの早期 return より後ろにあること');
  });

  test("mode:'broadcast' のときだけ broadcastWebRawMessage を呼ぶ（無条件呼び出しが復活していないこと）", () => {
    assert.match(agentManagerSource, /if \(plan\.mode === 'broadcast'\) \{\s*const sent = broadcastWebRawMessage\(message\);/);
  });

  test("mode:'owner' のときは broadcastWebRawMessageToUser を呼ぶ", () => {
    assert.match(agentManagerSource, /const sent = broadcastWebRawMessageToUser\(ownerUserId as string, message\);/);
  });

  test('4 箇所の呼び出しすべてに ownerUserId 相当の第3引数が渡っている', () => {
    // 関数定義 1 箇所 + 呼び出し 4 箇所 = 5 回出現する
    const occurrences = agentManagerSource.split('broadcastToolApprovalToWeb(').length - 1;
    assert.equal(occurrences, 5, `関数定義+呼び出し4箇所の合計5回が出現すること（実際: ${occurrences}）`);
    // タイムアウト（pending.userId）
    assert.match(agentManagerSource, /payload: \{ requestId, behavior: 'deny', projectId \},\s*\}, pending\.userId\);/);
    // 新規承認カード（userId）
    assert.match(agentManagerSource, /payload: approvalPayload,\s*\}, userId\);/);
    // 自動承認通知（session\?\.userId）
    assert.match(agentManagerSource, /payload: \{ toolName, toolInput, projectId, status, reason \},\s*\}, session\?\.userId\);/);
    // 応答の resolved 通知（pending.userId）
    assert.match(agentManagerSource, /payload: \{ requestId, behavior: response\.behavior, projectId: pending\.projectId \},\s*\}, pending\.userId\);/);
  });
});

describe('項目3: MCP get_build_status の所有者チェック', () => {
  test("'get_build_status' ツール本体に userId: true の select と所有者比較がある", () => {
    const toolIdx = firstIndexOf(mcpToolsSource, "'get_build_status'");
    const nextToolIdx = mcpToolsSource.indexOf('server.tool(', toolIdx + 1);
    const section = mcpToolsSource.slice(toolIdx, nextToolIdx === -1 ? undefined : nextToolIdx);
    assert.match(section, /select: \{ userId: true, approvedAt: true \}/);
    assert.match(section, /session\.userId !== userId/);
  });
});

describe('項目4: bot トークン所有者解決', () => {
  test('resolveBotToken が decideBotTokenSource を使う', () => {
    assert.match(botSupervisorSource, /decideBotTokenSource\(/);
  });

  test("findFirst\\(\\{ where: \\{ key \\} \\}\\) はキルスイッチ OFF 分岐（getBotTokenFromSettings）にしかない", () => {
    const matches = [...botSupervisorSource.matchAll(/findFirst\(\{ where: \{ key \} \}\)/g)];
    assert.equal(matches.length, 1, '旧実装の無条件 findFirst は getBotTokenFromSettings 内の 1 箇所のみであること');
    const fnStart = botSupervisorSource.indexOf('async function getBotTokenFromSettings');
    const fnEnd = botSupervisorSource.indexOf('\n}', fnStart);
    assert.ok(matches[0].index > fnStart && matches[0].index < fnEnd, 'findFirst は getBotTokenFromSettings 関数内にあること');
    const callIdx = botSupervisorSource.indexOf('await getBotTokenFromSettings(settingKey)');
    const enabledCheckIdx = botSupervisorSource.indexOf('if (!isOrgIsolationFixesEnabled(process.env.DEVRELAY_ORG_ISOLATION_FIXES)) {');
    assert.ok(enabledCheckIdx !== -1 && enabledCheckIdx < callIdx, 'getBotTokenFromSettings の呼び出しはキルスイッチ OFF 分岐の中であること');
  });
});

describe('項目5: inflight の見出し混入対策', () => {
  test('resolveSessionLabels の select に userId が含まれる', () => {
    assert.match(inflightBusyDetailSource, /select: \{\s*id: true,\s*userId: true,/);
  });

  test('decideLabelVisible が visible 判定に使われ、false の行は needsFallbackLabel に積まない', () => {
    assert.match(inflightBusyDetailSource, /const visible = decideLabelVisible\(/);
    assert.match(inflightBusyDetailSource, /if \(visible && !label\) needsFallbackLabel\.push\(r\.id\);/);
  });
});
