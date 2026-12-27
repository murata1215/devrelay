// Electron 版はタスクの許可ゲートを持たないため、'task-run' を申告してはならない。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

test("agent:connect の capabilities から 'task-run' を除外している", () => {
  const src = readFileSync(new URL('../src/services/connection.ts', import.meta.url), 'utf8');
  const line = src.split('\n').find((l) => l.includes('capabilities: AGENT_CAPABILITIES.filter('));
  assert.ok(line?.includes("c !== 'task-run'"), line);
});
