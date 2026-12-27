// タスクの許可ゲートが実行経路に配線されていることを固定する（ソース検査）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (rel) => readFileSync(new URL(rel, import.meta.url), 'utf8');
const runner = read('../src/services/ai-runner.ts');
const branch = runner.slice(runner.indexOf('} else if (options.taskGate) {'), runner.indexOf('} else if (options.usePlanMode) {'));

test('タスク分岐はフック（失敗時は停止）と canUseTool の両方で判定する', () => {
  assert.match(branch, /onFailure: 'block'/);
  assert.match(branch, /hooks = \{\s*PreToolUse/);
  assert.match(branch, /sdkOptions\.canUseTool =/);
  assert.match(branch, /sdkOptions\.tools = buildTaskSdkTools\(allowedTools\)/);
  assert.match(branch, /disableAllHooks: false/);
  assert.doesNotMatch(branch, /getServerSkipPermissions|approveAllMode|sdkOptions\.allowedTools/, '全許可の設定をタスクに持ち込まない');
});

test('指示文の @パス 展開を止め、claude 以外では実行しない', () => {
  assert.match(runner, /options\.taskGate\s*\? buildSdkPromptStream\(prompt, true\)/);
  assert.match(runner, /options\.taskGate && \(aiTool !== 'claude'/);
});

test('受信ハンドラは承認の問い合わせを配線しない', () => {
  const connection = read('../src/services/connection.ts');
  const handler = connection.slice(connection.indexOf('async function handleTaskRun'), connection.indexOf('async function handleTaskRun') + 1500);
  assert.match(handler, /taskGate:/);
  assert.doesNotMatch(handler, /onToolApprovalRequest|serverSkipPermissions/);
  assert.match(connection, /runningTaskRunIds: getRunningTaskRunIds\(\)/);
});
