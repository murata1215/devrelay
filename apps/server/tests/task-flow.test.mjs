// タスク（定期実行）の通し試験: 登録 API → 判定 → 送信 → Agent の報告 → 記録。
// DB はメモリ上の代用品に差し替える（DATABASE_URL は到達不能な値に固定し、実 DB には触れない）。
// Agent は本物の受け口 `setupAgentWebSocket` に偽の WebSocket で接続する。`pnpm build` 後の dist を使う。
import { test, describe, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';

process.env.DATABASE_URL = 'postgresql://test:test@127.0.0.1:1/devrelay_test_unreachable';
process.env.DEVRELAY_TASKS = '1';
// サーバーの大量のログ出力は node 20 のテストランナーの転送を壊すことがあるため止める
for (const level of ['log', 'warn', 'error']) console[level] = () => {};

const { prisma } = await import('../dist/db/client.js');

// ---------------- メモリ上の DB ----------------
const db = {};
let seq = 0;

function matches(row, where = {}) {
  return Object.entries(where).every(([key, cond]) => {
    if (key === 'AND') return cond.every((c) => matches(row, c));
    const value = row[key] ?? null;
    if (cond === null) return value === null;
    if (cond instanceof Date) return value?.getTime() === cond.getTime();
    if (typeof cond !== 'object') return value === cond;
    return Object.entries(cond).every(([op, v]) => {
      if (op === 'not') {
        if (v === null) return value !== null;
        return typeof v === 'object' ? !matches(row, { [key]: v }) : value !== v;
      }
      if (op === 'lt') return value !== null && value < v;
      if (op === 'lte') return value !== null && value <= v;
      if (op === 'gte') return value !== null && value >= v;
      if (op === 'in') return v.includes(value);
      if (op === 'notIn') return !v.includes(value);
      if (op === 'startsWith') return typeof value === 'string' && value.startsWith(v);
      return matches(value ?? {}, { [op]: v });
    });
  });
}

function table(name, { defaults = () => ({}), unique, include } = {}) {
  db[name] = [];
  const rows = () => db[name];
  // リレーション条件（project の machine）は結合してから判定する
  const view = (row) => (include ? { ...row, ...include(row) } : row);
  const out = (row, args) => (row ? { ...row, ...(args?.include && include ? include(row) : {}) } : null);
  const sorted = (list, orderBy) => {
    const [key, dir] = Object.entries([orderBy].flat()[0] ?? {})[0] ?? [];
    return key ? [...list].sort((a, b) => (a[key] > b[key] ? 1 : a[key] < b[key] ? -1 : 0) * (dir === 'desc' ? -1 : 1)) : list;
  };
  const api = {
    async findUnique(args) { return out(rows().find((r) => matches(r, args.where)), args); },
    async findFirst(args = {}) { return out(sorted(rows().filter((r) => matches(view(r), args.where)), args.orderBy)[0], args); },
    async findMany(args = {}) { return sorted(rows().filter((r) => matches(view(r), args.where)), args.orderBy).map((r) => out(r, args)); },
    async count(args = {}) { return rows().filter((r) => matches(r, args.where)).length; },
    async create({ data }) {
      const row = { id: data.id ?? `${name}${++seq}`, createdAt: new Date(), ...defaults(), ...data };
      if (unique && rows().some((r) => unique.every((k) => String(r[k]) === String(row[k])))) {
        throw Object.assign(new Error('Unique constraint failed'), { code: 'P2002' });
      }
      rows().push(row);
      return { ...row };
    },
    async createMany({ data }) { for (const d of data) await api.create({ data: d }); return { count: data.length }; },
    async update({ where, data }) {
      const row = rows().find((r) => matches(r, where));
      if (!row) throw new Error(`no row in ${name}`);
      Object.assign(row, data);
      return { ...row };
    },
    async updateMany({ where, data }) {
      const hit = rows().filter((r) => matches(r, where));
      hit.forEach((r) => Object.assign(r, data));
      return { count: hit.length };
    },
    async upsert() { return {}; },
    async deleteMany() { return { count: 0 }; },
  };
  Object.defineProperty(prisma, name, { value: api, configurable: true, writable: true });
}

function resetDb() {
  table('machine');
  table('project', { include: (p) => ({ machine: db.machine.find((m) => m.id === p.machineId) }) });
  table('session');
  table('message');
  table('notification');
  table('organizationMember');
  table('managerAssignment');
  table('userSettings');
  table('channelSession');
  table('buildLog');
  table('authSession', { include: (s) => ({ user: { id: s.userId } }) });
  table('scheduledTask', {
    defaults: () => ({ description: '', timezone: 'Asia/Tokyo', graceMinutes: 180, timeoutMinutes: 30, enabled: true, autoStoppedAt: null, consecutiveFailures: 0, nextRunAt: null, activeRunId: null, deletedAt: null }),
  });
  table('scheduledTaskRun', {
    unique: ['taskId', 'scheduledFor'],
    defaults: () => ({ state: 'pending', outcome: null, reason: null, deadlineAt: null, sentAt: null, sessionId: null, machineId: null }),
  });
  table('scheduledTaskEdit');
}
Object.defineProperty(prisma, '$transaction', {
  configurable: true,
  value: async (fn) => {
    const snapshot = Object.fromEntries(Object.entries(db).map(([k, v]) => [k, v.map((r) => ({ ...r }))]));
    try {
      return await fn(prisma);
    } catch (err) {
      for (const [k, v] of Object.entries(snapshot)) db[k] = v;
      throw err;
    }
  },
});

resetDb();

const agentManager = await import('../dist/services/agent-manager.js');
const { dispatchTaskRun } = await import('../dist/services/task-dispatch.js');
const { tickTaskScheduler, startTaskScheduler } = await import('../dist/services/task-scheduler.js');
const finalize = await import('../dist/services/task-finalize.js');
const { inFlightTurns } = await import('../dist/services/in-flight-turns.js');
const { tasksApiRoutes } = await import('../dist/routes/tasks-api.js');
const { default: Fastify } = await import('fastify');

const settle = () => new Promise((r) => setImmediate(() => setImmediate(r)));
const sent = [];

/** 偽の Agent を本物の受け口に接続する */
async function connectAgent({ machineId = 'm1', capabilities = ['task-run'], aiTools = ['claude'] } = {}) {
  const ws = new EventEmitter();
  Object.assign(ws, {
    OPEN: 1,
    readyState: 1,
    send: (json) => sent.push(JSON.parse(json)),
    close() {},
    terminate() {},
  });
  const original = globalThis.setTimeout;
  // 接続時の自動更新タイマーがテストの終了を引き延ばさないようにする
  globalThis.setTimeout = (...args) => { const t = original(...args); t.unref?.(); return t; };
  try {
    agentManager.setupAgentWebSocket({ socket: ws }, { ip: '127.0.0.1', protocol: 'https' });
    ws.emit('message', JSON.stringify({
      type: 'agent:connect',
      payload: { machineId: '', machineName: 'h/u', token: `token-${machineId}`, projects: [], availableAiTools: aiTools, capabilities, protocolVersion: 1 },
    }));
    for (let i = 0; i < 20; i++) await settle();
  } finally {
    globalThis.setTimeout = original;
  }
  return ws;
}

const taskSends = () => sent.filter((m) => m.type === 'server:task:run');
const runOf = (id) => db.scheduledTaskRun.find((r) => r.id === id);
const taskRow = () => db.scheduledTask[0];

async function seed({ online = true, task = {} } = {}) {
  resetDb();
  sent.length = 0;
  agentManager.getConnectedAgents().clear();
  inFlightTurns.clearMachine('m1');
  db.machine.push({ id: 'm1', userId: 'u1', name: 'h/u', displayName: null, token: 'token-m1', status: 'online', deletedAt: null, projectsDirs: null, skipPermissions: false, disableAsk: false });
  db.project.push({ id: 'p1', machineId: 'm1', name: 'tasks', displayName: null, path: '/srv/tasks', defaultAi: 'claude', aiModel: null, terminalMode: false, sandboxEnabled: false, deletedAt: null });
  db.authSession.push({ id: 'a1', userId: 'u1', token: 'owner', expiresAt: new Date(Date.now() + 40 * 86400_000) });
  db.authSession.push({ id: 'a2', userId: 'u2', token: 'other', expiresAt: new Date(Date.now() + 40 * 86400_000) });
  await prisma.scheduledTask.create({ data: { id: 't1', userId: 'u1', name: 'daily', prompt: 'do it', cron: '5 9 * * *', projectId: 'p1', allowedTools: ['Read'], ...task } });
  if (online) await connectAgent();
}

async function manualRun(id = 'r1', extra = {}) {
  await prisma.scheduledTaskRun.create({
    data: { id, taskId: 't1', userId: 'u1', scheduledFor: new Date(Date.now() - ++seq * 1000), trigger: 'manual', graceDeadline: new Date(Date.now() + 3600_000), ...extra },
  });
  return dispatchTaskRun(id);
}

const report = (runId, extra) => finalize.handleTaskResult({
  machineId: 'm1', runId, sessionId: `task_${runId}`, status: 'completed', finalText: 'RESULT: OK', text: 'RESULT: OK', toolsUsed: [], ...extra,
});

describe('送信と結果', () => {
  beforeEach(() => seed());

  test('保存済みの指示文と許可ツールを 1 回だけ送り、会話はタスクの印が付く', async () => {
    await prisma.scheduledTaskRun.create({ data: { id: 'r1', taskId: 't1', userId: 'u1', scheduledFor: new Date(), trigger: 'manual', graceDeadline: new Date(Date.now() + 1000_000) } });
    const results = await Promise.all([dispatchTaskRun('r1'), dispatchTaskRun('r1')]);
    assert.equal(results.filter((r) => r === 'sent').length, 1);
    assert.equal(taskSends().length, 1);
    const payload = taskSends()[0].payload;
    assert.equal(payload.sessionId, 'task_r1');
    assert.equal(payload.projectPath, '/srv/tasks');
    assert.deepEqual(payload.allowedTools, ['Read']);
    assert.match(payload.prompt, /do it[\s\S]*RESULT: OK/);
    assert.equal(db.session[0].userId, 'u1');
    assert.equal(db.session[0].title, 'daily');
    assert.equal(inFlightTurns.count('m1', Date.now()), 1);
  });

  test('成功: 記録して claim と実行中の台帳を解放する。通知しない', async () => {
    await manualRun();
    await finalize.handleTaskAck({ machineId: 'm1', runId: 'r1', accepted: true });
    assert.equal(runOf('r1').state, 'running');
    await report('r1', { usageData: { durationMs: 1 } });
    assert.equal(runOf('r1').outcome, 'success');
    assert.equal(taskRow().activeRunId, null);
    assert.equal(db.session[0].status, 'ended');
    assert.equal(db.message.filter((m) => m.role === 'ai').length, 1);
    assert.equal(inFlightTurns.count('m1', Date.now()), 0);
    assert.equal(db.notification.length, 0);
  });

  test('失敗は通知し、後から届いた結果で上書きしない。別のマシンの報告は無視する', async () => {
    await manualRun();
    await finalize.handleTaskResult({ machineId: 'm2', runId: 'r1', sessionId: 'task_r1', status: 'completed', finalText: 'RESULT: OK' });
    assert.equal(runOf('r1').state, 'sending');
    await report('r1', { finalText: 'RESULT: NG ログイン切れ' });
    assert.equal(runOf('r1').outcome, 'failed_ng');
    assert.equal(runOf('r1').reason, 'ログイン切れ');
    assert.equal(db.notification.length, 1);
    await report('r1');
    assert.equal(runOf('r1').outcome, 'failed_ng');
    assert.equal(db.notification.length, 1);
  });

  test('予定実行の失敗が 3 回続くと自動停止して通知する', async () => {
    for (const id of ['r1', 'r2', 'r3']) {
      await manualRun(id, { trigger: 'schedule' });
      await report(id, { status: 'forbidden_tool', forbiddenTool: 'Write' });
    }
    assert.equal(taskRow().enabled, false);
    assert.ok(taskRow().autoStoppedAt);
    assert.equal(taskRow().consecutiveFailures, 3);
    assert.equal(db.notification.length, 4);
    assert.match(db.notification.at(-1).title, /自動停止/);
  });

  test('受け付けられなければ失敗', async () => {
    await manualRun();
    await finalize.handleTaskAck({ machineId: 'm1', runId: 'r1', accepted: false, reason: 'claude is not available' });
    assert.equal(runOf('r1').outcome, 'failed_error');
  });

  test('切断・受領応答なし・制限時間超過', async () => {
    await manualRun();
    await finalize.handleTaskAgentDisconnected('m1');
    assert.equal(runOf('r1').outcome, 'unknown');

    await manualRun('r2');
    await tickTaskScheduler(new Date(Date.now() + 61_000));
    assert.equal(runOf('r2').outcome, 'unknown');

    await manualRun('r3');
    await finalize.handleTaskAck({ machineId: 'm1', runId: 'r3', accepted: true });
    await tickTaskScheduler(new Date(Date.now() + 36 * 60_000));
    assert.equal(runOf('r3').outcome, 'failed_timeout');
    assert.ok(sent.some((m) => m.type === 'server:ai:cancel'));
  });

  test('実行先が使えなければ送らない（未対応 Agent・持ち主違い・端末モード）', async () => {
    agentManager.getConnectedAgents().clear();
    await connectAgent({ capabilities: [] });
    await manualRun('r1');
    assert.equal(runOf('r1').outcome, 'failed_error');

    db.machine[0].userId = 'u2';
    await manualRun('r2');
    assert.equal(runOf('r2').outcome, 'missed');
    assert.equal(runOf('r2').reason, '実行先なし');

    db.machine[0].userId = 'u1';
    db.project[0].terminalMode = true;
    await manualRun('r3');
    assert.equal(runOf('r3').outcome, 'failed_error');
    assert.equal(taskSends().length, 0);
  });

  test('組織で指示の発行を止められている人のタスクは送らない', async () => {
    db.organizationMember.push({ userId: 'u1', role: 'member', organizationId: 'o1' });
    await manualRun();
    assert.equal(runOf('r1').outcome, 'failed_error');
    assert.equal(taskSends().length, 0);
  });

  test('実行先が別の指示を実行中なら待つ', async () => {
    db.session.push({ id: 'chat1', projectId: 'p1' });
    inFlightTurns.start('m1', 'chat1', Date.now());
    assert.equal(await manualRun(), 'waiting');
    inFlightTurns.end('m1', 'chat1');
    assert.equal(await dispatchTaskRun('r1'), 'sent');
  });
});

describe('予定の判定', () => {
  // 9:05 JST の予定
  const slot = new Date('2026-12-28T00:05:00Z');
  const afterSlot = (min) => new Date(slot.getTime() + min * 60_000);

  test('同じ予定は、再起動をまたいでも 1 回しか記録も送信もしない', async (t) => {
    await seed({ task: { nextRunAt: slot } });
    t.mock.timers.enable({ apis: ['Date'], now: afterSlot(1) });
    await tickTaskScheduler(afterSlot(1));
    assert.equal(taskSends().length, 1);
    // 次回予定を進める前に落ちた状況を再現する
    taskRow().nextRunAt = slot;
    await tickTaskScheduler(afterSlot(1));
    assert.equal(db.scheduledTaskRun.length, 1);
    assert.equal(taskSends().length, 1);
    assert.equal(taskRow().nextRunAt.toISOString(), '2026-12-29T00:05:00.000Z');
  });

  test('オフラインなら待機し、接続後に送る', async (t) => {
    await seed({ online: false, task: { nextRunAt: slot } });
    t.mock.timers.enable({ apis: ['Date'], now: afterSlot(1) });
    await tickTaskScheduler(afterSlot(1));
    assert.equal(db.scheduledTaskRun[0].state, 'pending');
    assert.equal(db.scheduledTaskRun[0].reason, '実行先がオフラインです');
    t.mock.timers.reset();
    db.scheduledTaskRun[0].graceDeadline = new Date(Date.now() + 3600_000);
    await connectAgent();
    await tickTaskScheduler(new Date());
    assert.equal(taskSends().length, 1);
  });

  test('猶予を過ぎたら未実行。連続失敗に数えず、通知もしない', async (t) => {
    await seed({ online: false, task: { nextRunAt: slot } });
    t.mock.timers.enable({ apis: ['Date'], now: afterSlot(1) });
    await tickTaskScheduler(afterSlot(1));
    await tickTaskScheduler(afterSlot(181));
    assert.equal(db.scheduledTaskRun[0].outcome, 'missed');
    assert.equal(taskRow().activeRunId, null);
    assert.equal(taskRow().consecutiveFailures, 0);
    assert.equal(db.notification.length, 0);
  });

  test('サーバーが止まっていた予定は、猶予内なら実行し、過ぎた分は未実行', async (t) => {
    await seed({ task: { nextRunAt: new Date('2026-12-26T00:05:00Z') } });
    t.mock.timers.enable({ apis: ['Date'], now: afterSlot(10) });
    await tickTaskScheduler(afterSlot(10));
    assert.deepEqual(db.scheduledTaskRun.map((r) => r.outcome ?? r.state), ['missed', 'missed', 'sending']);
    assert.equal(taskSends().length, 1);
  });

  test('前回が終わっていなければスキップ', async (t) => {
    await seed({ task: { nextRunAt: slot } });
    await manualRun();
    t.mock.timers.enable({ apis: ['Date'], now: new Date() });
    taskRow().nextRunAt = new Date(Date.now() - 1000);
    await tickTaskScheduler(new Date());
    assert.equal(db.scheduledTaskRun.at(-1).outcome, 'skipped');
    assert.equal(taskRow().activeRunId, 'r1');
    assert.equal(taskSends().length, 1);
  });

  test('起動時: 実行中のまま残った回は結果不明にし、待機中は残す', async () => {
    await seed();
    await manualRun('r1');
    await prisma.scheduledTaskRun.create({ data: { id: 'r2', taskId: 't1', userId: 'u1', scheduledFor: new Date(0), trigger: 'schedule', graceDeadline: new Date(Date.now() + 1000_000) } });
    await finalize.recoverTaskRunsOnStartup();
    assert.equal(runOf('r1').outcome, 'unknown');
    assert.equal(runOf('r2').state, 'pending');
  });

  test('DB 変更が未適用（起動時の後始末が失敗）ならスケジューラは例外を外に出さず始めない', async (t) => {
    await seed();
    prisma.scheduledTaskRun.findMany = async () => { throw new Error('relation does not exist'); };
    const interval = t.mock.method(globalThis, 'setInterval');
    await startTaskScheduler();
    assert.equal(interval.mock.callCount(), 0);
  });
});

describe('API', () => {
  let app;
  before(async () => {
    app = Fastify();
    await app.register(tasksApiRoutes);
    await app.ready();
  });
  beforeEach(() => seed());

  const call = (method, url, token = 'owner', payload) =>
    app.inject({ method, url, headers: token ? { authorization: `Bearer ${token}` } : {}, payload });
  const body = { name: 'n', prompt: 'p', cron: '5 9 * * *', projectId: 'p1', allowedTools: ['Read'] };

  test('OFF の間は status が false、ほかは 404', async () => {
    process.env.DEVRELAY_TASKS = '0';
    try {
      assert.deepEqual((await call('GET', '/api/tasks/status')).json(), { enabled: false });
      for (const [method, url] of [['GET', '/api/tasks'], ['POST', '/api/tasks'], ['GET', '/api/tasks/t1'], ['POST', '/api/tasks/t1/run'], ['DELETE', '/api/tasks/t1']]) {
        assert.equal((await call(method, url, 'owner', method === 'POST' ? body : undefined)).statusCode, 404, url);
      }
    } finally {
      process.env.DEVRELAY_TASKS = '1';
    }
  });

  test('ログインしていなければ 401', async () => {
    assert.equal((await call('GET', '/api/tasks', null)).statusCode, 401);
    assert.equal((await call('GET', '/api/tasks', 'drp_personal_token')).statusCode, 401);
  });

  test('持ち主以外は閲覧・編集・削除・今すぐ実行ができない', async () => {
    for (const [method, url, payload] of [
      ['GET', '/api/tasks/t1'], ['GET', '/api/tasks/t1/runs'], ['PATCH', '/api/tasks/t1', { name: 'x' }],
      ['DELETE', '/api/tasks/t1'], ['POST', '/api/tasks/t1/run'],
    ]) assert.equal((await call(method, url, 'other', payload)).statusCode, 404, `${method} ${url}`);
    assert.deepEqual((await call('GET', '/api/tasks', 'other')).json(), { tasks: [] });
    assert.equal(taskRow().deletedAt, null);
    assert.equal(taskRow().name, 'daily');
    assert.equal(taskSends().length, 0);
  });

  test('他人のプロジェクトは実行先にできない', async () => {
    assert.equal((await call('POST', '/api/tasks', 'other', body)).statusCode, 400);
    assert.deepEqual((await call('GET', '/api/tasks/targets', 'other')).json(), { targets: [] });
  });

  test('登録・次回予定・1 時間未満の拒否', async () => {
    const created = await call('POST', '/api/tasks', 'owner', body);
    assert.equal(created.statusCode, 200, created.body);
    assert.ok(created.json().task.nextRunAt);
    assert.equal((await call('POST', '/api/tasks', 'owner', { ...body, cron: '*/5 * * * *' })).statusCode, 400);
    assert.equal((await call('POST', '/api/tasks/preview', 'owner', { cron: '5 9 * * *' })).json().next.length, 3);
  });

  test('今すぐ実行は 1 回だけ受け付け、予定の代わりにしない', async () => {
    const next = new Date(Date.now() + 3600_000);
    taskRow().nextRunAt = next;
    assert.equal((await call('POST', '/api/tasks/t1/run')).json().result, 'sent');
    assert.equal((await call('POST', '/api/tasks/t1/run')).statusCode, 409);
    assert.equal(db.scheduledTaskRun.length, 1);
    assert.equal(taskRow().nextRunAt, next);
    assert.equal((await call('GET', '/api/tasks/t1/runs')).json().runs.length, 1);
  });

  test('停止で待機中は取り消し、実行中は残す。編集は履歴に残り、再開で失敗数を戻す', async () => {
    agentManager.getConnectedAgents().clear();
    assert.equal((await call('POST', '/api/tasks/t1/run')).json().result, 'waiting');
    Object.assign(taskRow(), { consecutiveFailures: 2 });
    assert.equal((await call('PATCH', '/api/tasks/t1', 'owner', { enabled: false, name: 'renamed' })).statusCode, 200);
    assert.equal(db.scheduledTaskRun[0].outcome, 'cancelled');
    assert.equal(taskRow().nextRunAt, null);
    assert.deepEqual(db.scheduledTaskEdit.map((e) => e.field).sort(), ['enabled', 'name']);
    await call('PATCH', '/api/tasks/t1', 'owner', { enabled: true });
    assert.equal(taskRow().consecutiveFailures, 0);
    assert.ok(taskRow().nextRunAt);
  });
});
