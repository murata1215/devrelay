// タスク（定期実行）の配線の固定（ソース検査）。承認なしで実行する経路が増えないようにする。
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
  test('server:task:run を送るのは task-dispatch.ts だけ', () => {
    assert.deepEqual(using(/type: 'server:task:run'/), ['services/task-dispatch.ts']);
  });

  test('dispatchTaskRun を使うのはスケジューラと今すぐ実行の API だけ', () => {
    assert.deepEqual(using(/\bdispatchTaskRun\b/), ['routes/tasks-api.ts', 'services/task-dispatch.ts', 'services/task-scheduler.ts']);
  });

  test('引数は実行 ID だけ（指示文や許可ツールを渡せない）', () => {
    assert.match(read('services/task-dispatch.ts'), /export async function dispatchTaskRun\(runId: string\)/);
  });

  test('チャット・MCP・agent-manager は task-dispatch / task-scheduler を参照しない', () => {
    for (const f of ['mcp/tools.ts', 'services/command-handler.ts', 'services/agent-manager.ts', 'platforms/web.ts']) {
      assert.doesNotMatch(read(f), /task-dispatch|task-scheduler/, f);
    }
  });
});

describe('会話の分離と無効時の安全', () => {
  test('task_ は再起動時の会話復元から除く', () => {
    assert.ok(read('services/turn-recovery.ts').includes(String.raw`s.id NOT LIKE 'task\\_%'`));
  });

  test('接続・タブ復元・直近の会話はタスクの会話を拾わない', () => {
    for (const f of ['routes/api.ts', 'services/command-handler.ts', 'services/session-manager.ts', 'services/agent-manager.ts']) {
      assert.match(read(f), /\.\.\.excludeTaskSessions\(\)/, f);
    }
  });

  test('管理者の閲覧から他人のタスクの会話を除く', () => {
    const org = read('routes/organization.ts');
    assert.equal((org.match(/excludeTaskSessions\(\)/g) ?? []).length, 2);
    assert.match(org, /session\.id\.startsWith\('task_'\)/);
    assert.match(read('routes/api.ts'), /targetUserId === userId \? \{ userId: targetUserId \} : \{ userId: targetUserId, \.\.\.excludeTaskSessions\(\) \}/);
  });

  test('Agent からの報告の受け口は、OFF の間は DB に触れない', () => {
    const finalize = read('services/task-finalize.ts');
    for (const name of ['handleTaskAck', 'handleTaskResult', 'handleTaskAgentDisconnected', 'handleTaskAgentConnected']) {
      const start = finalize.indexOf(`function ${name}(`);
      const firstLine = finalize.slice(finalize.indexOf('\n', start) + 1).split('\n')[0];
      assert.match(firstLine, /if \(!isTasksEnabled\(process\.env\.DEVRELAY_TASKS\)\) return;/, name);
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
