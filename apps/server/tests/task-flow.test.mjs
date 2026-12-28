// タスク（定期実行）の通し試験: 登録 API → 判定 → 既存の実行への送信 → Agent の完了報告 → 記録。
// DB はメモリ上の代用品に差し替える（DATABASE_URL は到達不能な値に固定し、実 DB には触れない）。
// Agent は本物の受け口 `setupAgentWebSocket` に偽の WebSocket で接続する。`pnpm build` 後の dist を使う。
import { test, describe, before, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';

process.env.DATABASE_URL = 'postgresql://test:test@127.0.0.1:1/devrelay_test_unreachable';
process.env.DEVRELAY_TASKS = '1';
process.env.DEVRELAY_KNOWLEDGE = '0';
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
  const out = (row, args) => (row ? { ...row, ...((args?.include || args?.select?.project) && include ? include(row) : {}) } : null);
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
  table('session', {
    defaults: () => ({ status: 'active', title: null, aiModel: null, agentScopeId: null, kind: null, cancelledAt: null, planTurnId: null, execCompletedAt: null, planReadyAt: null, pendingPlanMessageId: null }),
    include: (row) => ({ project: db.project.find((p) => p.id === row.projectId) }),
  });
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
    defaults: () => ({ state: 'pending', outcome: null, reason: null, deadlineAt: null, sentAt: null, sessionId: null, machineId: null, projectId: null, disconnectedAt: null }),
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
const sessionManager = await import('../dist/services/session-manager.js');
const { inFlightTurns } = await import('../dist/services/in-flight-turns.js');
const { tasksApiRoutes } = await import('../dist/routes/tasks-api.js');
const { default: Fastify } = await import('fastify');

const settle = () => new Promise((r) => setImmediate(() => setImmediate(r)));
const sent = [];

/** 偽の Agent を本物の受け口に接続する */
async function connectAgent({ machineId = 'm1', capabilities = [], aiTools = ['claude'] } = {}) {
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

const execSends = () => sent.filter((m) => m.type === 'server:conversation:exec');
const cancelSends = () => sent.filter((m) => m.type === 'server:ai:cancel');
const runOf = (id) => db.scheduledTaskRun.find((r) => r.id === id);
const taskRow = () => db.scheduledTask[0];
const sessionOf = (runId) => db.session.find((s) => s.id === runOf(runId).sessionId);
const taskNotices = () => db.notification.filter((n) => n.type === 'error');
const running = () => inFlightTurns.count('m1', Date.now());

let agent;

async function seed({ online = true, task = {}, machine = {} } = {}) {
  resetDb();
  sent.length = 0;
  agentManager.getConnectedAgents().clear();
  inFlightTurns.clearMachine('m1');
  db.machine.push({ id: 'm1', userId: 'u1', name: 'h/u', displayName: null, token: 'token-m1', status: 'online', deletedAt: null, projectsDirs: null, skipPermissions: true, disableAsk: true, ...machine });
  db.project.push({ id: 'p1', machineId: 'm1', name: 'tasks', displayName: null, path: '/srv/tasks', defaultAi: 'claude', aiModel: null, terminalMode: false, sandboxEnabled: false, deletedAt: null });
  db.authSession.push({ id: 'a1', userId: 'u1', token: 'owner', expiresAt: new Date(Date.now() + 40 * 86400_000) });
  db.authSession.push({ id: 'a2', userId: 'u2', token: 'other', expiresAt: new Date(Date.now() + 40 * 86400_000) });
  await prisma.scheduledTask.create({ data: { id: 't1', userId: 'u1', name: 'daily', prompt: 'do it', cron: '5 9 * * *', projectId: 'p1', ...task } });
  if (online) agent = await connectAgent();
}

function stopTrackers() {
  for (const t of sessionManager.listProgressTrackers(Date.now())) sessionManager.stopProgressTracking(t.sessionId);
}

async function manualRun(id = 'r1', extra = {}) {
  await prisma.scheduledTaskRun.create({
    data: { id, taskId: 't1', userId: 'u1', scheduledFor: new Date(Date.now() - ++seq * 1000), trigger: 'manual', graceDeadline: new Date(Date.now() + 3600_000), ...extra },
  });
  return dispatchTaskRun(id);
}

/** Agent からの 1 フレーム。非同期の後始末が終わるまで待つ */
async function fromAgent(type, payload) {
  agent.emit('message', JSON.stringify({ type, payload: { machineId: 'm1', ...payload } }));
  for (let i = 0; i < 60; i++) await settle();
}

/** 実行の完了報告（`turnId` は送られてきた値をそのまま返すのが Agent の動き） */
const complete = (runId, output = '受け取りました\nRESULT: OK', extra = {}) => fromAgent('agent:ai:output', {
  sessionId: runOf(runId).sessionId, output, isComplete: true, isExec: true, turnId: `task-${runId}`, ...extra,
});

describe('送信と結果', () => {
  beforeEach(() => seed());
  afterEach(stopTrackers);

  test('新しいスレッドを作り、持ち主の指示として既存の実行に 1 回だけ送る', async () => {
    await prisma.scheduledTaskRun.create({ data: { id: 'r1', taskId: 't1', userId: 'u1', scheduledFor: new Date('2026-12-28T00:05:00Z'), trigger: 'manual', graceDeadline: new Date(Date.now() + 1000_000) } });
    const results = await Promise.all([dispatchTaskRun('r1'), dispatchTaskRun('r1')]);
    assert.equal(results.filter((r) => r === 'sent').length, 1);
    assert.equal(execSends().length, 1);
    const payload = execSends()[0].payload;
    assert.equal(payload.projectPath, '/srv/tasks');
    assert.equal(payload.userId, 'u1');
    assert.equal(payload.turnId, 'task-r1');
    assert.equal(payload.skipPermissions, true);
    assert.match(payload.prompt, /<human-input kind="execInstruction">[\s\S]*do it[\s\S]*<\/human-input>[\s\S]*途中で質問せず[\s\S]*RESULT: OK/);
    const session = sessionOf('r1');
    assert.equal(payload.sessionId, session.id);
    assert.equal(payload.agentScopeId, session.id);
    assert.equal(session.userId, 'u1');
    assert.equal(session.title, '⏰ daily 12/28 09:05');
    assert.deepEqual(db.message.map((m) => [m.role, m.content]), [['user', '[exec] do it']]);
    assert.equal(runOf('r1').state, 'running');
    assert.equal(running(), 1);
    // session:start を先に送る
    assert.ok(sent.findIndex((m) => m.type === 'server:session:start') < sent.findIndex((m) => m.type === 'server:conversation:exec'));
  });

  test('成功: 記録して claim を解放し、会話は残してビルド履歴も作る。失敗の通知は出さない', async () => {
    await manualRun();
    await complete('r1', '手順\n🔧 Bash を使用中...\n残高は 10 です\n**RESULT: OK**', { stopReason: 'success' });
    assert.equal(runOf('r1').outcome, 'success');
    assert.equal(runOf('r1').responseHead, '残高は 10 です\n**RESULT: OK**');
    assert.equal(taskRow().activeRunId, null);
    assert.equal(sessionOf('r1').status, 'ended');
    assert.equal(db.buildLog.length, 1);
    assert.equal(running(), 0);
    assert.equal(taskNotices().length, 0);
  });

  test('NG・結果行なし・途中終了は失敗で、それぞれ通知する', async () => {
    await manualRun('r1');
    await complete('r1', 'RESULT: NG ログイン切れ');
    await manualRun('r2');
    await complete('r2', 'RESULT: OK\n🔧 Read を使用中...\n終わりました');
    await manualRun('r3');
    await complete('r3', 'RESULT: OK', { stopReason: 'max_turns' });
    assert.deepEqual(['r1', 'r2', 'r3'].map((id) => runOf(id).outcome), ['failed_ng', 'failed_no_result', 'failed_error']);
    assert.equal(runOf('r1').reason, 'ログイン切れ');
    assert.equal(taskNotices().length, 3);
  });

  test('別の turnId の返答は使わない', async () => {
    await manualRun();
    await complete('r1', 'RESULT: OK', { turnId: 'mcp-1' });
    assert.equal(runOf('r1').state, 'running');
    await complete('r1');
    assert.equal(runOf('r1').outcome, 'success');
  });

  test('起動失敗の報告（turnId も exec の印も無い）は失敗。人の発言が増えていれば使わない', async () => {
    await manualRun('r1');
    await complete('r1', '❌ エラー: boom', { turnId: undefined, isExec: undefined });
    assert.equal(runOf('r1').outcome, 'failed_error');
    assert.equal(runOf('r1').reason, '❌ エラー: boom');

    await manualRun('r2');
    db.message.push({ id: 'human', sessionId: runOf('r2').sessionId, role: 'user', content: '追加の質問', createdAt: new Date() });
    await complete('r2', '返事', { turnId: undefined, isExec: undefined });
    assert.equal(runOf('r2').state, 'running');
  });

  test('k で止めた回は「途中で止められました」。後から届く完了で上書きしない。別のマシンの取消は無視', async () => {
    await manualRun();
    const sessionId = runOf('r1').sessionId;
    await finalize.handleTaskCancelled('m2', sessionId);
    assert.equal(runOf('r1').state, 'running');
    await fromAgent('agent:ai:cancelled', { sessionId, cancelled: true });
    await complete('r1');
    assert.equal(runOf('r1').outcome, 'failed_error');
    assert.equal(runOf('r1').reason, '途中で止められました');
  });

  test('制限時間を超えたら時間切れと記録してから止める', async () => {
    await manualRun();
    await tickTaskScheduler(new Date(Date.now() + 29 * 60_000));
    assert.equal(runOf('r1').state, 'running');
    await tickTaskScheduler(new Date(Date.now() + 31 * 60_000));
    assert.equal(runOf('r1').outcome, 'failed_timeout');
    assert.equal(cancelSends()[0].payload.sessionId, runOf('r1').sessionId);
    await complete('r1');
    assert.equal(runOf('r1').outcome, 'failed_timeout');
  });

  test('接続し直した回は続行し、結果が届けば記録する', async () => {
    await manualRun();
    agent = await connectAgent();
    assert.ok(runOf('r1').disconnectedAt);
    assert.equal(runOf('r1').state, 'running');
    await complete('r1');
    assert.equal(runOf('r1').outcome, 'success');
  });

  test('接続し直したまま結果が届かなければ、時間切れではなく結果不明', async () => {
    await manualRun();
    agent = await connectAgent();
    await tickTaskScheduler(new Date(Date.now() + 31 * 60_000));
    assert.equal(runOf('r1').outcome, 'unknown');
  });

  test('猶予を過ぎても戻らない切断は結果不明', async () => {
    await manualRun();
    await finalize.handleTaskAgentDisconnected('m1');
    assert.equal(runOf('r1').outcome, 'unknown');
  });

  test('予定実行の失敗が 3 回続くと自動停止して通知する', async () => {
    for (const id of ['r1', 'r2', 'r3']) {
      await manualRun(id, { trigger: 'schedule' });
      await complete(id, 'RESULT: NG だめ');
    }
    assert.equal(taskRow().enabled, false);
    assert.ok(taskRow().autoStoppedAt);
    assert.equal(taskRow().consecutiveFailures, 3);
    assert.equal(taskNotices().length, 4);
    assert.match(taskNotices().at(-1).title, /自動停止/);
  });

  test('全ツール自動許可が OFF なら送らず、失敗（実行先の設定）。機体の設定は変えない', async () => {
    db.machine[0].skipPermissions = false;
    await manualRun();
    assert.equal(runOf('r1').outcome, 'failed_config');
    assert.equal(execSends().length, 0);
    assert.equal(db.session.length, 0);
    assert.equal(db.machine[0].skipPermissions, false);
    assert.equal(taskNotices().length, 1);
  });

  test('ほかの理由で送れない回は失敗（エラー）: 端末モードの Claude・AI が無い・Sandbox 未対応', async () => {
    db.project[0].terminalMode = true;
    await manualRun('r1');
    db.project[0].terminalMode = false;
    db.project[0].defaultAi = 'codex';
    await manualRun('r2');
    db.project[0].defaultAi = 'claude';
    db.project[0].sandboxEnabled = true;
    await manualRun('r3');
    assert.deepEqual(['r1', 'r2', 'r3'].map((id) => runOf(id).outcome), ['failed_error', 'failed_error', 'failed_error']);
    assert.equal(execSends().length, 0);
    assert.equal(running(), 0);
  });

  test('Claude 以外の AI も実行先にできる', async () => {
    db.project[0].defaultAi = 'codex';
    agent = await connectAgent({ aiTools: ['codex'] });
    assert.equal(await manualRun(), 'sent');
    assert.equal(execSends()[0].payload.aiTool, 'codex');
  });

  test('実行先なしは未実行。通知は最初の 1 回だけ', async () => {
    db.machine[0].userId = 'u2';
    await manualRun('r1');
    await finalize.flushMissedNotifications();
    await manualRun('r2', { scheduledFor: new Date(Date.now() + 1000) });
    await finalize.flushMissedNotifications();
    assert.deepEqual([runOf('r1').outcome, runOf('r2').outcome], ['missed', 'missed']);
    assert.equal(runOf('r2').reason, '実行先なし');
    assert.equal(taskNotices().length, 1);
    assert.equal(execSends().length, 0);
  });

  test('組織で指示の発行を止められている人のタスクは送らない', async () => {
    db.organizationMember.push({ userId: 'u1', role: 'member', organizationId: 'o1' });
    await manualRun();
    assert.equal(runOf('r1').outcome, 'failed_error');
    assert.equal(execSends().length, 0);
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
  afterEach(stopTrackers);

  test('同じ予定は、再起動をまたいでも 1 回しか記録も送信もしない', async (t) => {
    await seed({ task: { nextRunAt: slot } });
    t.mock.timers.enable({ apis: ['Date'], now: afterSlot(1) });
    await tickTaskScheduler(afterSlot(1));
    assert.equal(execSends().length, 1);
    // 次回予定を進める前に落ちた状況を再現する
    taskRow().nextRunAt = slot;
    await tickTaskScheduler(afterSlot(1));
    assert.equal(db.scheduledTaskRun.length, 1);
    assert.equal(execSends().length, 1);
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
    assert.equal(execSends().length, 1);
  });

  test('猶予を過ぎたら未実行で通知する。連続失敗には数えない', async (t) => {
    await seed({ online: false, task: { nextRunAt: slot } });
    t.mock.timers.enable({ apis: ['Date'], now: afterSlot(1) });
    await tickTaskScheduler(afterSlot(1));
    await tickTaskScheduler(afterSlot(181));
    assert.equal(db.scheduledTaskRun[0].outcome, 'missed');
    assert.equal(taskRow().activeRunId, null);
    assert.equal(taskRow().consecutiveFailures, 0);
    assert.equal(taskNotices().length, 1);
    assert.match(taskNotices()[0].title, /未実行/);
  });

  test('長い停止のあとの未実行は、通知を 1 回にまとめる', async (t) => {
    await seed({ online: false, task: { nextRunAt: new Date('2026-12-24T00:05:00Z') } });
    t.mock.timers.enable({ apis: ['Date'], now: afterSlot(600) });
    await tickTaskScheduler(afterSlot(600));
    assert.deepEqual(db.scheduledTaskRun.map((r) => r.outcome), ['missed', 'missed', 'missed', 'missed', 'missed']);
    assert.equal(taskNotices().length, 1);
    assert.match(taskNotices()[0].body, /5 回分/);
  });

  test('サーバーが止まっていた予定は、猶予内なら実行し、過ぎた分は未実行', async (t) => {
    await seed({ task: { nextRunAt: new Date('2026-12-26T00:05:00Z') } });
    t.mock.timers.enable({ apis: ['Date'], now: afterSlot(10) });
    await tickTaskScheduler(afterSlot(10));
    assert.deepEqual(db.scheduledTaskRun.map((r) => r.outcome ?? r.state), ['missed', 'missed', 'running']);
    assert.equal(execSends().length, 1);
    assert.equal(taskNotices().length, 1);
  });

  test('前回が終わっていなければスキップ', async (t) => {
    await seed({ task: { nextRunAt: slot } });
    await manualRun();
    t.mock.timers.enable({ apis: ['Date'], now: new Date() });
    taskRow().nextRunAt = new Date(Date.now() - 1000);
    await tickTaskScheduler(new Date());
    assert.equal(db.scheduledTaskRun.at(-1).outcome, 'skipped');
    assert.equal(taskRow().activeRunId, 'r1');
    assert.equal(execSends().length, 1);
  });

  test('起動時: 実行中の回は結果不明にし、待機中は残す。会話と実行中の台帳には触れない', async () => {
    await seed();
    await manualRun('r1');
    await prisma.scheduledTaskRun.create({ data: { id: 'r2', taskId: 't1', userId: 'u1', scheduledFor: new Date(0), trigger: 'schedule', graceDeadline: new Date(Date.now() + 1000_000) } });
    await finalize.recoverTaskRunsOnStartup();
    assert.equal(runOf('r1').outcome, 'unknown');
    assert.equal(runOf('r2').state, 'pending');
    assert.equal(sessionOf('r1').status, 'active');
    assert.equal(running(), 1);
    // 続きの返答は会話に残り、記録は結果不明のまま
    await complete('r1');
    assert.equal(runOf('r1').outcome, 'unknown');
    assert.equal(db.message.filter((m) => m.role === 'ai').length, 1);
  });

  test('0047 の列が無ければ、後始末もせずスケジューラを始めない', async (t) => {
    await seed();
    await manualRun('r1');
    prisma.scheduledTask.findFirst = async () => { throw new Error('column "createdVia" does not exist'); };
    const interval = t.mock.method(globalThis, 'setInterval');
    await startTaskScheduler();
    assert.equal(interval.mock.callCount(), 0);
    assert.equal(runOf('r1').state, 'running');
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
  afterEach(stopTrackers);

  const call = (method, url, token = 'owner', payload) =>
    app.inject({ method, url, headers: token ? { authorization: `Bearer ${token}` } : {}, payload });
  const body = { name: 'n', prompt: 'p', cron: '5 9 * * *', projectId: 'p1' };

  test('OFF の間は status が false、ほかは 404', async () => {
    process.env.DEVRELAY_TASKS = '0';
    try {
      assert.deepEqual((await call('GET', '/api/tasks/status')).json(), { enabled: false });
      for (const [method, url] of [['GET', '/api/tasks'], ['POST', '/api/tasks'], ['GET', '/api/tasks/t1'], ['POST', '/api/tasks/t1/run'], ['DELETE', '/api/tasks/t1']]) {
        assert.equal((await call(method, url, 'owner', method === 'POST' ? body : undefined)).statusCode, 404, url);
      }
    } finally {
      process.env.DEVRELAY_TASKS = '1';
process.env.DEVRELAY_KNOWLEDGE = '0';
    }
  });

  test('ログインしていなければ 401', async () => {
    assert.equal((await call('GET', '/api/tasks', null)).statusCode, 401);
    assert.equal((await call('GET', '/api/tasks', 'drp_personal_token')).statusCode, 401);
  });

  test('OAuth で渡したトークンは 403（ヘッダーでも ?token= でも）', async () => {
    for (const token of ['oauth_client', 'refresh_client']) {
      db.authSession.push({ id: token, userId: 'u1', token, expiresAt: new Date(Date.now() + 40 * 86400_000) });
      for (const [method, url, payload] of [
        ['GET', '/api/tasks'], ['POST', '/api/tasks', body], ['PATCH', '/api/tasks/t1', { enabled: true }],
        ['DELETE', '/api/tasks/t1'], ['POST', '/api/tasks/t1/run'],
      ]) assert.equal((await call(method, url, token, payload)).statusCode, 403, `${token} ${method} ${url}`);
      assert.equal((await call('GET', `/api/tasks?token=${token}`, null)).statusCode, 403);
    }
    assert.equal(db.scheduledTask.length, 1);
    assert.equal(execSends().length, 0);
  });

  test('持ち主以外は閲覧・編集・削除・今すぐ実行ができない', async () => {
    for (const [method, url, payload] of [
      ['GET', '/api/tasks/t1'], ['GET', '/api/tasks/t1/runs'], ['PATCH', '/api/tasks/t1', { name: 'x' }],
      ['DELETE', '/api/tasks/t1'], ['POST', '/api/tasks/t1/run'],
    ]) assert.equal((await call(method, url, 'other', payload)).statusCode, 404, `${method} ${url}`);
    assert.deepEqual((await call('GET', '/api/tasks', 'other')).json(), { tasks: [] });
    assert.equal(taskRow().deletedAt, null);
    assert.equal(taskRow().name, 'daily');
    assert.equal(execSends().length, 0);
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

  test('全ツール自動許可が OFF の機体と端末モードの Claude は選べない。オフラインは登録できる', async () => {
    db.machine[0].skipPermissions = false;
    assert.equal((await call('POST', '/api/tasks', 'owner', body)).statusCode, 400);
    assert.equal((await call('GET', '/api/tasks/targets')).json().targets[0].selectable, false);
    db.machine[0].skipPermissions = true;
    db.project[0].terminalMode = true;
    assert.equal((await call('POST', '/api/tasks', 'owner', body)).statusCode, 400);
    db.project[0].terminalMode = false;
    agentManager.getConnectedAgents().clear();
    assert.equal((await call('POST', '/api/tasks', 'owner', body)).statusCode, 200);
    assert.deepEqual((await call('GET', '/api/tasks/targets')).json().targets.map((t) => [t.selectable, t.reason]), [[true, 'オフライン']]);
  });

  test('指示文は 4000 文字まで', async () => {
    assert.equal((await call('POST', '/api/tasks', 'owner', { ...body, prompt: 'a'.repeat(4000) })).statusCode, 200);
    assert.equal((await call('POST', '/api/tasks', 'owner', { ...body, prompt: 'a'.repeat(4001) })).statusCode, 400);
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
