// タスク（定期実行）の配線の固定（ソース検査）。承認なしで実行を始める入口が増えないようにする。
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const src = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../src');
const read = (rel) => readFileSync(path.join(src, rel), 'utf8');
const files = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
  const p = path.join(dir, e.name);
  return e.isDirectory() ? files(p) : p.endsWith('.ts') ? [path.relative(src, p).split(path.sep).join('/')] : [];
});
const using = (pattern) => files(src).filter((f) => pattern.test(read(f))).sort();

describe('送信の入口', () => {
  test('専用の実行経路は持たず、既存の execConversation を通す', () => {
    assert.deepEqual(using(/server:task:run|agent:task:/), []);
    assert.match(read('services/task-dispatch.ts'), /await execConversation\(/);
  });

  test('機体の設定を書き換えない', () => {
    for (const f of ['services/task-dispatch.ts', 'services/task-scheduler.ts', 'services/task-finalize.ts', 'services/task-store.ts', 'services/task-target.ts', 'mcp/task-tools.ts', 'routes/tasks-api.ts']) {
      assert.doesNotMatch(read(f), /prisma\.machine\.(update|upsert)|pushConfigUpdate/, f);
    }
  });

  test('dispatchTaskRun を使うのはスケジューラと今すぐ実行の API だけ', () => {
    assert.deepEqual(using(/\bdispatchTaskRun\b/), ['routes/tasks-api.ts', 'services/task-dispatch.ts', 'services/task-scheduler.ts']);
  });

  test('引数は実行 ID だけ（指示文を渡せない）', () => {
    assert.match(read('services/task-dispatch.ts'), /export async function dispatchTaskRun\(runId: string\)/);
  });

  test('チャット・MCP・agent-manager は task-dispatch / task-scheduler を参照しない', () => {
    for (const f of ['mcp/tools.ts', 'mcp/task-tools.ts', 'services/task-store.ts', 'services/task-target.ts', 'services/command-handler.ts', 'services/agent-manager.ts', 'platforms/web.ts']) {
      assert.doesNotMatch(read(f), /task-dispatch|task-scheduler/, f);
    }
  });
});

describe('完了・取消・切断の受け口と無効時の安全', () => {
  test('受け口は、OFF の間は DB に触れない', () => {
    const finalize = read('services/task-finalize.ts');
    for (const name of ['handleTaskTurnCompleted', 'handleTaskCancelled', 'handleTaskAgentDisconnected', 'handleTaskAgentConnected']) {
      const start = finalize.indexOf(`function ${name}(`);
      const firstLine = finalize.slice(finalize.indexOf('\n', start) + 1).split('\n')[0];
      assert.match(firstLine, /if \(!isTasksEnabled\(process\.env\.DEVRELAY_TASKS\)\) return;/, name);
    }
  });

  test('切断は再接続の猶予を過ぎてから扱う', () => {
    const source = read('services/agent-manager.ts');
    const body = source.slice(source.indexOf('async function handleAgentDisconnect('), source.indexOf('async function handleProjectsUpdate('));
    assert.ok(body.indexOf('handleTaskAgentDisconnected(machineId)') > body.indexOf('setTimeout(async'));
  });

  test('タスクの会話は通常の会話として扱う', () => {
    for (const f of ['services/thread-scope.ts', 'services/turn-recovery.ts', 'routes/api.ts', 'routes/organization.ts']) {
      assert.doesNotMatch(read(f), /task_|excludeTaskSessions/, f);
    }
  });

  test('ユーザー統合のタスク移行は失敗しても統合を続ける', () => {
    const link = read('services/platform-link.ts');
    assert.match(link, /try \{[\s\S]{0,200}prisma\.scheduledTask\.updateMany[\s\S]{0,300}\} catch/);
  });

  test('既存のモデルにタスク表へのリレーションを足していない', () => {
    const schema = readFileSync(path.join(src, '../prisma/schema.prisma'), 'utf8');
    assert.doesNotMatch(schema, /ScheduledTask(Run|Edit)?(\[\]|\?)|ScheduledTask\s+@relation/);
  });
});
