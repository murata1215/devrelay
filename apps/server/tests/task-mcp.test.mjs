// MCP からのタスク登録: 本物の /mcp を PAT で呼び、停止・未確認でしか作れないことを固定する。
// DB はメモリ上の代用品（DATABASE_URL は到達不能な値に固定し、実 DB には触れない）。`pnpm build` 後の dist を使う。
import { test, describe, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { readFileSync } from 'node:fs';

process.env.DATABASE_URL = 'postgresql://test:test@127.0.0.1:1/devrelay_test_unreachable';
process.env.DEVRELAY_TASKS = '1';
delete process.env.DEVRELAY_MCP_TASKS;
process.env.DEVRELAY_KNOWLEDGE = '0';
for (const level of ['log', 'warn', 'error']) console[level] = () => {};

const { prisma } = await import('../dist/db/client.js');

// ---------------- メモリ上の DB ----------------
const db = {};
let seq = 0;

function matches(row, where = {}) {
  return Object.entries(where).every(([key, cond]) => {
    const value = row[key] ?? null;
    if (cond === null) return value === null;
    if (cond instanceof Date || typeof cond !== 'object') return value === cond;
    return Object.entries(cond).every(([op, v]) => {
      if (op === 'not') return value !== v;
      if (op === 'in') return v.includes(value);
      if (op === 'notIn') return !v.includes(value);
      if (op === 'lt') return value !== null && value < v;
      if (op === 'lte') return value !== null && value <= v;
      return matches(value ?? {}, { [op]: v });
    });
  });
}

function table(name, { defaults = () => ({}), include } = {}) {
  db[name] = [];
  const rows = () => db[name];
  const view = (row) => (include ? { ...row, ...include(row) } : row);
  const out = (row, args) => (row ? { ...(args?.include ? view(row) : row) } : null);
  const api = {
    async findUnique(args) { return out(rows().find((r) => matches(r, args.where)), args); },
    async findFirst(args = {}) { return out(rows().find((r) => matches(view(r), args.where)), args); },
    async findMany(args = {}) { return rows().filter((r) => matches(view(r), args.where)).map((r) => out(r, args)); },
    async count(args = {}) { return rows().filter((r) => matches(r, args.where)).length; },
    async create({ data }) {
      const row = { id: data.id ?? `${name}${++seq}`, createdAt: new Date(), ...defaults(), ...data };
      rows().push(row);
      return { ...row };
    },
    async createMany({ data }) { for (const d of data) await api.create({ data: d }); return { count: data.length }; },
    async update({ where, data }) {
      const row = rows().find((r) => matches(r, where));
      Object.assign(row, data);
      return { ...row };
    },
    async updateMany({ where, data }) {
      const hit = rows().filter((r) => matches(r, where));
      hit.forEach((r) => Object.assign(r, data));
      return { count: hit.length };
    },
  };
  Object.defineProperty(prisma, name, { value: api, configurable: true, writable: true });
}

const pat = 'devrelay_pat_test';
const future = () => new Date(Date.now() + 40 * 86400_000);

function seed() {
  table('machine');
  table('project', { include: (p) => ({ machine: db.machine.find((m) => m.id === p.machineId) }) });
  table('authSession', { include: (s) => ({ user: { id: s.userId } }) });
  table('personalAccessToken');
  for (const name of ['session', 'message', 'notification', 'organizationMember', 'managerAssignment', 'userSettings']) table(name);
  // DB の既定値（enabled は true）のまま。MCP 側が明示して止めることを確かめる
  table('scheduledTask', {
    defaults: () => ({ description: '', enabled: true, createdVia: 'web', reviewedAt: null, autoStoppedAt: null, consecutiveFailures: 0, nextRunAt: null, activeRunId: null, deletedAt: null }),
  });
  table('scheduledTaskRun', { defaults: () => ({ state: 'pending', outcome: null, reason: null }) });
  table('scheduledTaskEdit', { defaults: () => ({ via: 'web' }) });
  for (const [u, m, p] of [['u1', 'm1', 'p1'], ['u2', 'm2', 'p2']]) {
    db.machine.push({ id: m, userId: u, name: `${u}/host`, displayName: null, deletedAt: null, skipPermissions: true, disableAsk: true });
    db.project.push({ id: p, machineId: m, name: 'tasks', displayName: null, defaultAi: 'claude', terminalMode: false, deletedAt: null });
  }
  db.personalAccessToken.push({ id: 'pat1', userId: 'u1', name: 't', tokenHash: crypto.createHash('sha256').update(pat).digest('hex'), revokedAt: null, lastUsedAt: new Date() });
  db.authSession.push({ id: 'a1', userId: 'u1', token: 'owner', expiresAt: future() });
  db.authSession.push({ id: 'a2', userId: 'u1', token: 'oauth_client', expiresAt: future() });
}
Object.defineProperty(prisma, '$transaction', { configurable: true, value: async (fn) => fn(prisma) });
seed();

const { mcpRoutes } = await import('../dist/mcp/server.js');
const { tasksApiRoutes } = await import('../dist/routes/tasks-api.js');
const { tickTaskScheduler } = await import('../dist/services/task-scheduler.js');
const { dispatchTaskRun } = await import('../dist/services/task-dispatch.js');
const { default: Fastify } = await import('fastify');

let app;
let base;

async function rpc(method, params, token = pat) {
  const res = await fetch(`${base}/mcp`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  });
  const body = await res.text();
  const data = body.split('\n').find((l) => l.startsWith('data: '));
  return JSON.parse(data ? data.slice(6) : body);
}

async function tool(name, args = {}, token = pat) {
  const { result } = await rpc('tools/call', { name, arguments: args }, token);
  const value = result.content[0].text;
  return { isError: !!result.isError, text: value, data: value.startsWith('{') ? JSON.parse(value) : null };
}

const api = (method, url, token = 'owner', payload) =>
  app.inject({ method, url, headers: { authorization: `Bearer ${token}` }, payload });

const input = { name: 'daily', prompt: 'claim', cron: '5 9 * * *', projectId: 'p1' };
const register = (extra = {}) => tool('register_scheduled_task', { ...input, ...extra });

before(async () => {
  app = Fastify();
  await app.register(mcpRoutes);
  await app.register(tasksApiRoutes);
  base = await app.listen({ port: 0, host: '127.0.0.1' });
  app.server.unref();
});
beforeEach(seed);

const taskToolNames = async () =>
  (await rpc('tools/list', {})).result.tools.map((t) => t.name).filter((n) => /task/i.test(n)).sort();

describe('MCP のタスクツール', () => {
  test('タスク関連のツールは登録・一覧・停止の 3 つだけ', async () => {
    assert.deepEqual(await taskToolNames(), ['list_scheduled_tasks', 'register_scheduled_task', 'stop_scheduled_task']);
  });

  test('機能が OFF、または DEVRELAY_MCP_TASKS=0 なら出さない', async () => {
    for (const [name, value] of [['DEVRELAY_TASKS', '0'], ['DEVRELAY_MCP_TASKS', '0']]) {
      const before = process.env[name];
      process.env[name] = value;
      try {
        assert.deepEqual(await taskToolNames(), [], name);
      } finally {
        if (before === undefined) delete process.env[name];
        else process.env[name] = before;
      }
    }
  });

  test('enabled などを混ぜても、停止・未確認・持ち主はトークンのユーザーで作る', async () => {
    const res = await register({ enabled: true, reviewedAt: new Date().toISOString(), createdVia: 'web', userId: 'u2' });
    assert.equal(res.isError, false, res.text);
    assert.equal(res.data.state, 'unreviewed');
    assert.equal(res.data.nextRunAt, null);
    assert.equal(res.data.nextRunsIfEnabled.length, 3);
    const [task] = db.scheduledTask;
    assert.deepEqual(
      [task.userId, task.enabled, task.createdVia, task.reviewedAt, task.nextRunAt],
      ['u1', false, 'mcp', null, null],
    );
    assert.deepEqual(db.scheduledTaskEdit.map((e) => [e.field, e.via]), [['registered', 'mcp']]);
    assert.equal(db.notification.length, 1);
    assert.match(db.notification[0].title, /MCP からタスクが登録/);
    await tickTaskScheduler(new Date(Date.now() + 3 * 86400_000));
    assert.equal(db.scheduledTaskRun.length, 0);
  });

  test('入力の検査は画面と同じ。他人のプロジェクトは使えない', async () => {
    for (const extra of [{ cron: '*/5 * * * *' }, { prompt: 'a'.repeat(4001) }, { projectId: 'p2' }]) {
      assert.equal((await register(extra)).isError, true, JSON.stringify(extra).slice(0, 40));
    }
    db.machine[0].skipPermissions = false;
    assert.equal((await register()).isError, true);
    db.machine[0].skipPermissions = true;
    db.project[0].terminalMode = true;
    assert.equal((await register()).isError, true);
    assert.equal(db.scheduledTask.length, 0);
  });

  test('未確認は 20 件まで。同時に登録しても超えない。確認すると枠が空く', async () => {
    const results = await Promise.all(Array.from({ length: 23 }, () => register()));
    assert.equal(results.filter((r) => !r.isError).length, 20);
    assert.equal(db.scheduledTask.length, 20);
    await api('POST', `/api/tasks/${db.scheduledTask[0].id}/review`);
    assert.equal((await register()).isError, false);
    assert.equal((await register()).isError, true);
  });

  test('一覧は自分の分だけ。停止は自分の有効なタスクだけで、MCP 経由と記録して通知しない', async () => {
    db.scheduledTask.push(
      { ...input, id: 'mine', userId: 'u1', timezone: 'Asia/Tokyo', enabled: true, createdVia: 'web', activeRunId: null, deletedAt: null, autoStoppedAt: null, nextRunAt: new Date() },
      { ...input, id: 'theirs', userId: 'u2', projectId: 'p2', timezone: 'Asia/Tokyo', enabled: true, createdVia: 'web', deletedAt: null },
    );
    db.scheduledTaskRun.push({ id: 'r1', taskId: 'mine', userId: 'u1', state: 'pending', outcome: null });
    assert.deepEqual((await tool('list_scheduled_tasks')).data.tasks.map((t) => [t.taskId, t.state]), [['mine', 'enabled']]);
    assert.equal((await tool('stop_scheduled_task', { taskId: 'theirs' })).isError, true);
    assert.equal(db.scheduledTask[1].enabled, true);

    const stopped = await tool('stop_scheduled_task', { taskId: 'mine' });
    assert.equal(stopped.data.state, 'stopped');
    assert.equal(db.scheduledTaskRun[0].outcome, 'cancelled');
    assert.deepEqual(db.scheduledTaskEdit.map((e) => [e.field, e.via, e.after]), [['enabled', 'mcp', 'false']]);
    assert.match((await tool('stop_scheduled_task', { taskId: 'mine' })).data.note, /すでに停止/);
    assert.equal(db.scheduledTaskEdit.length, 1);
    assert.equal(db.notification.length, 0);
  });
});

describe('MCP で登録したタスクは、ログインした持ち主が確認するまで動かせない', () => {
  beforeEach(async () => { await register(); });
  const id = () => db.scheduledTask[0].id;

  test('PAT・OAuth のトークンでは、確認・有効化・実行・編集・削除のすべてが拒否される', async () => {
    for (const token of [pat, 'oauth_client']) {
      for (const [method, path, payload] of [
        ['POST', '/review'], ['PATCH', '', { enabled: true }], ['PATCH', '', { prompt: 'x' }], ['POST', '/run'], ['DELETE', ''],
      ]) {
        const res = await api(method, `/api/tasks/${id()}${path}`, token, payload);
        assert.ok([401, 403].includes(res.statusCode), `${token} ${method} ${path} → ${res.statusCode}`);
      }
    }
    assert.deepEqual(
      [db.scheduledTask[0].enabled, db.scheduledTask[0].reviewedAt, db.scheduledTask[0].prompt, db.scheduledTask[0].deletedAt],
      [false, null, 'claim', null],
    );
  });

  test('持ち主も、確認前は有効化と今すぐ実行が 409。確認しても有効にはならない', async () => {
    const detail = (await api('GET', `/api/tasks/${id()}`)).json().task;
    assert.deepEqual([detail.needsReview, detail.needsAttention, detail.createdVia], [true, true, 'mcp']);
    assert.equal((await api('PATCH', `/api/tasks/${id()}`, 'owner', { enabled: true })).statusCode, 409);
    assert.equal((await api('POST', `/api/tasks/${id()}/run`)).statusCode, 409);
    // 画面で中身を直しても確認済みにはならない（reviewedAt を送っても無視）
    assert.equal((await api('PATCH', `/api/tasks/${id()}`, 'owner', { name: 'x', reviewedAt: new Date().toISOString() })).statusCode, 200);
    assert.equal(db.scheduledTask[0].reviewedAt, null);

    const reviewed = (await api('POST', `/api/tasks/${id()}/review`)).json().task;
    assert.deepEqual([reviewed.needsReview, reviewed.enabled], [false, false]);
    assert.equal((await api('PATCH', `/api/tasks/${id()}`, 'owner', { enabled: true })).statusCode, 200);
    assert.ok(db.scheduledTask[0].nextRunAt);
  });

  test('何かの原因で有効になっていても、未確認なら送らない', async () => {
    Object.assign(db.scheduledTask[0], { enabled: true });
    for (const trigger of ['schedule', 'manual']) {
      db.scheduledTaskRun.push({ id: trigger, taskId: id(), userId: 'u1', trigger, state: 'pending', scheduledFor: new Date(), graceDeadline: new Date(Date.now() + 60_000) });
      assert.equal(await dispatchTaskRun(trigger), 'finished');
    }
    assert.deepEqual(db.scheduledTaskRun.map((r) => r.outcome), ['cancelled', 'cancelled']);
    assert.equal(db.session.length, 0);
  });
});

describe('配線の固定（ソース検査）', () => {
  const read = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');

  test('MCP 側は送信処理を参照せず、有効化と確認済みの書き込みを持たない', () => {
    for (const f of ['src/mcp/task-tools.ts', 'src/services/task-store.ts']) {
      const source = read(f);
      assert.doesNotMatch(source, /task-dispatch|task-scheduler|dispatchTaskRun/, f);
      assert.doesNotMatch(source, /data: \{[^}]*enabled: true|reviewedAt: new Date/, f);
    }
    assert.doesNotMatch(read('src/mcp/task-tools.ts'), /prisma\./);
  });

  test('0047 は未確認の MCP 登録分が有効になることを DB でも拒否する', () => {
    assert.match(
      read('db/changes/0047_scheduled_task_review.sql'),
      /CHECK \(NOT \("createdVia" = 'mcp' AND "reviewedAt" IS NULL AND "enabled"\)\)/,
    );
  });
});
