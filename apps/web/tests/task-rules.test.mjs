// タスク画面の純関数と、入口を出す条件。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { taskConversationPath, splitTasksByAttention, taskOutcomeLabel } from '../dist-test/lib/task-rules.js';

const read = (rel) => readFileSync(new URL(rel, import.meta.url), 'utf8');

test('会話を開くパス', () => {
  assert.equal(taskConversationPath('p 1', 's1'), '/lite?project=p%201&session=s1');
});

test('要確認のタスクを上にまとめる', () => {
  const r = splitTasksByAttention([{ id: 1, needsAttention: false }, { id: 2, needsAttention: true }]);
  assert.deepEqual([r.attention.map((t) => t.id), r.normal.map((t) => t.id)], [[2], [1]]);
  assert.equal(taskOutcomeLabel(null), 'まだ実行していません');
});

test('入口はサーバーが enabled:true と答えたときだけ（404・通信失敗では出さない）', () => {
  const layout = read('../src/components/Layout.tsx');
  assert.match(layout, /useState\(false\);\s*useEffect\(\(\) => \{\s*void tasksApi\.isEnabled\(\)\.then\(setTasksEnabled\)/);
  assert.match(layout, /\.\.\.\(tasksEnabled \? \[\{ name: t\('nav\.tasks'\)/);
  const api = read('../src/lib/api.ts');
  assert.match(api, /'\/tasks\/status'\)\)\.enabled === true;\s*\} catch \{\s*return false;/);
});
