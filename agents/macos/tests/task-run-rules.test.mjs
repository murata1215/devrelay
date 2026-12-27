// タスク（定期実行）の許可ツール判定。`pnpm build` 後の dist を import する。
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { decideTaskToolPermission, buildTaskSdkTools } from '../dist/services/task-run-rules.js';
import { decideOutboxAction } from '../dist/services/outbox-rules.js';
import { classifySessionScope } from '../dist/services/session-scope.js';

const allow = (tool, input, allowed) => decideTaskToolPermission(tool, input, allowed).allow;
const bash = (command, allowed) => allow('Bash', { command }, allowed);

describe('許可ツール', () => {
  test('1 つも指定が無ければ、読み取りや ToolSearch も含めてすべて拒否', () => {
    for (const tool of ['Read', 'Bash', 'ToolSearch', 'WaitForMcpServers', 'mcp__a__b']) assert.equal(allow(tool, {}, []), false, tool);
    assert.deepEqual(buildTaskSdkTools([]), []);
  });

  test('指定したツールだけ許可する', () => {
    const rules = ['Read', 'mcp__vidiq__vidiq_balance'];
    assert.equal(allow('Read', {}, rules), true);
    assert.equal(allow('mcp__vidiq__vidiq_balance', {}, rules), true);
    assert.equal(allow('mcp__vidiq__vidiq_generate_video', {}, rules), false);
    for (const tool of ['Write', 'Edit', 'Bash', 'Agent', 'WebFetch']) assert.equal(allow(tool, {}, rules), false, tool);
  });

  test('ToolSearch / WaitForMcpServers は 1 つでも許可があれば使える。質問・プラン切替は常に拒否', () => {
    assert.equal(allow('ToolSearch', {}, ['Read']), true);
    assert.equal(allow('WaitForMcpServers', {}, ['Read']), true);
    for (const tool of ['AskUserQuestion', 'ExitPlanMode', 'EnterPlanMode']) assert.equal(allow(tool, {}, [tool]), false, tool);
  });

  test('SDK の tools には組み込みツールだけを渡す', () => {
    assert.deepEqual(buildTaskSdkTools(['Read', 'Bash(ls *)', 'mcp__a__b']).sort(), ['Bash', 'Read', 'ToolSearch', 'WaitForMcpServers']);
  });
});

describe('Bash ルール', () => {
  const rules = ['Bash(git status *)', 'Bash(echo *)', 'Bash(git push *)'];

  test('一致するコマンドは許可（書き込み系でも指定されていれば許可）', () => {
    for (const c of ['git status', 'git status --short', 'echo a && echo b', 'git push origin main', 'echo a 2>&1']) assert.equal(bash(c, rules), true, c);
  });

  test('ルールに無いコマンドを後ろに足せない', () => {
    for (const c of [
      'git status; rm -rf x', 'git status && rm x', 'git status | sh', 'git status & rm -rf x', 'git status &rm x',
      "git status #'\nrm -rf x #'", 'git status\nrm x', 'git status $(rm x)', 'git status `rm x`',
      'echo a > /tmp/x', 'echo \\"; rm x', 'LD_PRELOAD=/tmp/x.so git status', 'export A=1; git status',
      'git -C /other status', '',
    ]) assert.equal(bash(c, rules), false, JSON.stringify(c));
  });

  test('Backlog スキルの例外はタスクでは使えない', () => {
    assert.equal(bash('bash ~/.claude/skills/devrelay-backlog/scripts/backlog.sh list', rules), false);
  });

  test('裸の Bash は全コマンドを許可する', () => {
    assert.equal(bash('rm x', ['Bash']), true);
  });
});

test('受領と終了報告は切断中でも捨てない。task_ は一時セッション', () => {
  assert.equal(decideOutboxAction({ type: 'agent:task:result' }), 'queue-must');
  assert.equal(decideOutboxAction({ type: 'agent:task:ack' }), 'queue-must');
  assert.equal(classifySessionScope('task_abc'), 'task');
});
