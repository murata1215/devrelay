// タスク画面の純関数と、入口を出す条件。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseAllowedToolLines, splitTasksByAttention, taskOutcomeLabel } from '../dist-test/lib/task-rules.js';

const read = (rel) => readFileSync(new URL(rel, import.meta.url), 'utf8');

test('許可ツールの入力は空行と重複を除く', () => {
  assert.deepEqual(parseAllowedToolLines(' Read \n\nRead\nBash(ls *)\n'), ['Read', 'Bash(ls *)']);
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
