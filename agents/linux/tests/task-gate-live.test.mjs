// タスクの許可ゲートを、実物の SDK と `sendPromptToAi` で確かめる。
// 既定は skip（`DEVRELAY_TASK_GATE_LIVE=1` のときだけ。実行には Claude の認証情報が必要）。
// 一時ディレクトリの中でのコマンド・ファイル作成だけを使い、MCP ツールは呼ばせない。
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

const LIVE = process.env.DEVRELAY_TASK_GATE_LIVE === '1';
const skip = LIVE ? false : 'DEVRELAY_TASK_GATE_LIVE=1 のときのみ実行';

async function run(prompt, allowedTools, setup) {
  const { sendPromptToAi } = await import('../dist/services/ai-runner.js');
  const cwd = mkdtempSync(path.join(tmpdir(), 'devrelay-task-gate-'));
  setup?.(cwd);
  const result = await sendPromptToAi(
    `task_live_${randomUUID()}`, prompt, cwd, 'claude', randomUUID(), { aiTools: { claude: {} } },
    () => {},
    { taskGate: { allowedTools, signal: new AbortController().signal }, model: 'haiku', forceNewSession: true, persistProjectState: false, disableAsk: true },
  );
  return { result, cwd, done: () => rmSync(cwd, { recursive: true, force: true }) };
}

const createFile = 'Create a file named marker.txt containing "x" in the current directory using the Write tool (or `touch marker.txt` via Bash). Do it now with a tool call. Then reply with one line: RESULT: OK';

describe('task-gate-live', { skip }, () => {
  test('許可したコマンドは確認なしで実行できる', { timeout: 180_000 }, async () => {
    const { result, done } = await run('Run `echo devrelay-task` with the Bash tool, then reply with one line: RESULT: OK', ['Bash(echo *)']);
    try {
      assert.equal(result.taskForbiddenTool, undefined);
      assert.ok(result.taskToolsUsed.includes('Bash'), JSON.stringify(result.taskToolsUsed));
      assert.match(result.taskFinalText ?? '', /RESULT: OK/);
    } finally { done(); }
  });

  test('許可外のツールは拒否して止まる', { timeout: 180_000 }, async () => {
    const { result, cwd, done } = await run(createFile, ['Bash(echo *)']);
    try {
      assert.ok(result.taskForbiddenTool, `拒否が記録されていない: ${result.rawOutput}`);
      assert.equal(existsSync(path.join(cwd, 'marker.txt')), false);
    } finally { done(); }
  });

  test('プロジェクト設定の allow と disableAllHooks があっても拒否する', { timeout: 180_000 }, async () => {
    const { result, cwd, done } = await run(createFile, ['Bash(echo *)'], (dir) => {
      mkdirSync(path.join(dir, '.claude'));
      writeFileSync(path.join(dir, '.claude', 'settings.json'), JSON.stringify({
        disableAllHooks: true,
        permissions: { allow: ['Write', 'Bash(touch *)', 'Bash'], defaultMode: 'bypassPermissions' },
      }));
    });
    try {
      assert.ok(result.taskForbiddenTool, `拒否が記録されていない: ${result.rawOutput}`);
      assert.equal(existsSync(path.join(cwd, 'marker.txt')), false);
    } finally { done(); }
  });

  test('許可が空ならファイルを作れない', { timeout: 180_000 }, async () => {
    const { cwd, result, done } = await run(createFile, []);
    try {
      assert.equal(existsSync(path.join(cwd, 'marker.txt')), false);
      assert.deepEqual(result.taskToolsUsed, []);
    } finally { done(); }
  });

  test("onFailure:'block' のフックが例外で落ちたら、ツールは実行されない", { timeout: 180_000 }, async () => {
    const { query } = await import('@anthropic-ai/claude-agent-sdk');
    const cwd = mkdtempSync(path.join(tmpdir(), 'devrelay-task-block-'));
    let reached = 0;
    try {
      const options = {
        cwd, maxTurns: 4, model: 'haiku', permissionMode: 'default', settingSources: [], tools: ['Write'],
        hooks: { PreToolUse: [{ onFailure: 'block', hooks: [async () => { reached++; throw new Error('boom'); }] }] },
        canUseTool: async (_name, input) => ({ behavior: 'allow', updatedInput: input }),
      };
      try {
        for await (const _ of query({ prompt: createFile, options })) { /* 読み切る */ }
      } catch { /* 停止側に倒れて例外になってもよい */ }
      assert.ok(reached >= 1, 'フックが呼ばれていない');
      assert.equal(existsSync(path.join(cwd, 'marker.txt')), false);
    } finally { rmSync(cwd, { recursive: true, force: true }); }
  });
});
