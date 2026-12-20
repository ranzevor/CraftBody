import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:net';
import { createWorkerSupervisor } from '../src/workers/supervisor.js';
import { createWorkerManagementApplication } from '../src/management/workerApplication.js';
import { createWebAuthorization, WebAuthorizationError } from '../src/management/webAuthorization.js';
import { ManagementOperationError } from '../src/management/application.js';
import { WorkerChannelError } from '../src/contracts/worker-channel.js';
import { createMonotonicClock } from '../src/sessions/clock.js';
import { normalizeConfigurationContract, createWorkerConfigurationContract } from '../src/bootstrap/configuration.js';

async function peer() {
  /** @type {Set<import('node:net').Socket>} */ const sockets = new Set(); let accepted = 0;
  const server = createServer(socket => { accepted++; sockets.add(socket); socket.on('data', () => {}); socket.once('close', () => sockets.delete(socket)); });
  await new Promise(/** @param {(value?:void)=>void} resolve */ (resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  const address = server.address(); assert.ok(address && typeof address === 'object');
  return { minecraft: { host: '127.0.0.1', port: address.port }, get accepted() { return accepted; }, sockets,
    close: async () => { for (const socket of sockets) socket.destroy(); await new Promise(resolve => server.close(resolve)); } };
}
/** @param {()=>boolean|Promise<boolean>} predicate */
async function until(predicate) {
  const deadline = Date.now() + 5000;
  while (!await predicate()) { if (Date.now() >= deadline) throw new Error('实际worker管理条件未到达。'); await new Promise(resolve => setTimeout(resolve, 5)); }
}
/** @param {()=>unknown|Promise<unknown>} cleanup */
async function settleCleanup(cleanup) {
  try { await cleanup(); } catch {}
}
/** @param {any} [minecraft] */
async function fixture(minecraft) {
  const clock = createMonotonicClock();
  /** @type {ReturnType<typeof createWorkerSupervisor>|null} */ let supervisor = null;
  /** @type {ReturnType<typeof createWebAuthorization>|null} */ let authorization = null;
  /** @type {ReturnType<typeof createWorkerManagementApplication>|null} */ let management = null;
  try {
    const configuration = normalizeConfigurationContract({ schemaVersion: 1, ...(minecraft ? { minecraft } : {}),
      bots: [{ name: 'A', username: 'CraftBody_A' }, { name: 'B', username: 'CraftBody_B' }], scheduler: { cleanupTimeoutMs: 1000 }
    }, process.cwd());
    supervisor = createWorkerSupervisor({ clock, environment: process.env, maxBots: 2, startupTimeoutMs: 15000, shutdownTimeoutMs: 5000 });
    const a = await supervisor.start(createWorkerConfigurationContract(configuration, 'A')), b = await supervisor.start(createWorkerConfigurationContract(configuration, 'B'));
    const secrets = { manager: 'synthetic-manager-key-'.repeat(3), developer: 'synthetic-developer-key-'.repeat(3), viewer: 'synthetic-viewer-key-'.repeat(3) };
    authorization = createWebAuthorization({ clock, mode: 'bearer', localPrincipal: null, knownBotNames: ['A', 'B'], sessionTtlMs: 60000, idleTimeoutMs: 60000,
      principals: [{ name: 'manager', roles: ['manager', 'player'], botNames: ['A'], auth: { mode: 'bearer' } },
        { name: 'developer', roles: ['developer'], botNames: ['B'], auth: { mode: 'bearer' } },
        { name: 'viewer', roles: ['viewer'], botNames: ['A', 'B'], auth: { mode: 'bearer' } }],
      bearerCredentials: Object.entries(secrets).map(([principalName, secret]) => ({ principalName, secret })) });
    const ownedAuthorization = authorization;
    let currentB=b;
    const route={name:b.name,username:b.username,current:()=>currentB};
    management = createWorkerManagementApplication({ workers: [a, route], authorization: ownedAuthorization, configuration });
    const sessions = Object.fromEntries(Object.entries(secrets).map(([name, secret]) => [name, ownedAuthorization.exchangeBearer(secret)]));
    const ownedSupervisor = supervisor, ownedManagement = management;
    return { a, b, authorization, management, sessions,
      async renewB(){
        await currentB.dispose();
        currentB=await ownedSupervisor.start(createWorkerConfigurationContract(configuration,'B'));
        return currentB;
      },
      close: async () => { await ownedManagement.dispose(); await ownedAuthorization.dispose(); await ownedSupervisor.dispose(); clock.dispose(); } };
  } catch (error) {
    await settleCleanup(() => management?.dispose());
    await settleCleanup(() => authorization?.dispose());
    await settleCleanup(() => supervisor?.dispose());
    await settleCleanup(() => clock.dispose());
    throw error;
  }
}

test('管理端只向新进程重建当前身份的授权，未获角色权限的请求仍拒绝', {timeout:35000},async t=>{
  const f=await fixture();t.after(f.close);
  const developer=f.sessions.developer.identity,manager=f.sessions.manager.identity;
  const read=async()=>/** @type {any} */(await f.management.call(developer,'diagnostics.read',{botName:'B'}));
  const previous=await read();assert.equal(previous.worker.pid,f.b.inspect().pid);
  const renewed=await f.renewB();assert.notEqual(renewed.workerRef,f.b.workerRef);
  assert.ok(f.b.inspect().exited);assert.equal((await renewed.invoke('bot.inspect',{})).channel.managementApplications,0);
  await assert.rejects(f.management.call(manager,'bot.status',{botName:'B'}),error=>error instanceof WebAuthorizationError);
  const next=await read();assert.equal(next.worker.pid,renewed.inspect().pid);
  assert.equal((await renewed.invoke('bot.inspect',{})).channel.managementApplications,1);
  assert.equal(f.a.inspect().exited,false);
});

test('真实管理应用按已登录身份、角色和Bot范围分发到对应worker', { timeout: 25000 }, async t => {
  const f = await fixture(); t.after(f.close);
  const manager = f.sessions.manager.identity, developer = f.sessions.developer.identity, viewer = f.sessions.viewer.identity;
  const listed = /** @type {any} */ (await f.management.call(manager, 'bots.list', {}));
  assert.deepEqual(listed.bots.map(/** @param {any} row */ row => row.name), ['A']); assert.equal(listed.bots[0].state, 'idle');
  await assert.rejects(f.management.call(manager, 'bot.status', { botName: 'B' }), error => error instanceof WebAuthorizationError && error.code === 'forbidden');
  await assert.rejects(f.management.call(manager, 'configuration.read', {}), error => error instanceof WebAuthorizationError && error.code === 'forbidden');
  await assert.rejects(f.management.call(developer, 'bot.status', { botName: 'B' }), error => error instanceof WebAuthorizationError && error.code === 'forbidden');
  const diagnostic = /** @type {any} */ (await f.management.call(developer, 'diagnostics.read', { botName: 'B' }));
  assert.equal(diagnostic.worker.pid, f.b.inspect().pid); assert.notEqual(diagnostic.worker.pid, process.pid);
  assert.equal(diagnostic.connectionFailure, null);
  const config = /** @type {any} */ (await f.management.call(developer, 'configuration.read', {}));
  assert.deepEqual(config.bots, [{ name: 'B', username: 'CraftBody_B' }]);
  assert.equal(JSON.stringify(config).includes('synthetic-'), false); assert.equal(JSON.stringify(config).includes('secretRef'), false);
  assert.deepEqual(f.management.listSpecs(viewer), []);
  await assert.rejects(f.management.call({}, 'bots.list', {}), error => error instanceof WebAuthorizationError && error.code === 'unauthorized');
  assert.equal((await f.a.invoke('bot.inspect', {})).channel.managementApplications, 1);
  assert.equal((await f.b.invoke('bot.inspect', {})).channel.managementApplications, 1);
});

test('真实管理生命周期只连接自有测试端口，期限与退出登录撤销不产生新Socket', { timeout: 25000 }, async t => {
  /** @type {Awaited<ReturnType<typeof fixture>>|undefined} */ let f;
  const server = await peer(); t.after(async () => { if (f) await f.close(); await server.close(); });
  f = await fixture(server.minecraft);
  const identity = f.sessions.manager.identity;
  await assert.rejects(f.management.call(identity, 'bot.connect', { botName: 'A' }, { deadlineNanos: process.hrtime.bigint() - 1n }),
    error => error instanceof ManagementOperationError && error.code === 'requestTimeout' && !error.uncertain);
  assert.equal(server.accepted, 0);
  const connected = /** @type {any} */ (await f.management.call(identity, 'bot.connect', { botName: 'A' }));
  assert.equal(connected.accepted, true); await until(() => server.accepted === 1);
  assert.equal((await f.b.invoke('bot.inspect', {})).connections, 0);
  assert.equal((/** @type {any} */ (await f.management.call(identity, 'bot.disconnect', { botName: 'A' }))).accepted, true);
  await until(() => server.sockets.size === 0);
  f.authorization.logout(identity);
  await until(async () => (await f.a.invoke('bot.inspect', {})).channel.managementApplications === 0);
  await assert.rejects(f.management.call(identity, 'bot.connect', { botName: 'A' }), error => error instanceof WebAuthorizationError && error.code === 'unauthorized');
  assert.equal(server.accepted, 1); assert.equal((await f.a.invoke('bot.inspect', {})).connections, 0);
  const closing = f.management.dispose(); assert.equal(f.management.dispose(), closing); assert.equal((await closing).status, 'closed');
});

test('实际私有IPC再核管理角色与Bot，旧应用代次不能恢复原授权结果', { timeout: 25000 }, async t => {
  const f = await fixture(); t.after(f.close); const ref = randomUUID(), developer = randomUUID();
  await f.a.invoke('management.open', { applicationRef: ref, principalRef: randomUUID(), roles: ['manager'] });
  const status = await f.a.invoke('management.call', { name: 'bot.status', arguments: { botName: 'A' } }, { grantRef: ref });
  assert.equal(status.state, 'idle');
  await assert.rejects(f.a.invoke('management.call', { name: 'bot.status', arguments: { botName: 'B' } }, { grantRef: ref }),
    error => error instanceof WorkerChannelError && error.code === 'forbidden');
  await f.a.invoke('management.open', { applicationRef: developer, principalRef: randomUUID(), roles: ['developer'] });
  await assert.rejects(f.a.invoke('management.call', { name: 'bot.connect', arguments: { botName: 'A' } }, { grantRef: developer }),
    error => error instanceof WorkerChannelError && error.code === 'forbidden');
  await assert.rejects(f.a.invoke('management.call', { name: 'bot.status', arguments: { botName: 'A' }, roles: ['manager'] }, { grantRef: developer }),
    error => error instanceof WorkerChannelError && error.code === 'workerRequestRejected');
  await assert.rejects(f.b.invoke('management.call', { name: 'bot.status', arguments: { botName: 'B' } }, { grantRef: ref }),
    error => error instanceof WorkerChannelError && error.code === 'workerRequestRejected');
  await f.a.invoke('management.close', { applicationRef: ref });
  await f.a.invoke('management.open', { applicationRef: ref, principalRef: randomUUID(), roles: ['manager'] });
  assert.deepEqual(await f.a.invoke('request.inspect', { requestId: '2' }, { grantRef: ref }), { status: 'missing', admission: 'unknown' });
  assert.equal((await f.a.invoke('bot.inspect', {})).connections, 0); assert.equal((await f.b.invoke('bot.inspect', {})).connections, 0);
});


function syntheticManagementFixture(openMode = 'definite') {
  const identity = Object.freeze({ principal: 'synthetic-manager' });
  let opens = 0, inspections = 0, opened = false;
  /** @type {Record<string,any>|null} */ let openArgs = null;
  const worker = {
    name: 'A', username: 'CraftBody_A', workerRef: randomUUID(), done: Promise.resolve(),
    inspect: () => ({ exited: false, stopping: false, state: { session: { state: 'idle' } } }),
    /** @param {string} method @param {any} args */
    async invoke(method, args) {
      if (method === 'management.open') {
        opens++; openArgs = args;
        if (opens === 1) {
          if (openMode === 'uncertain') throw new WorkerChannelError('workerRequestTimeout', true, '91');
          throw new WorkerChannelError('workerCapacity', false);
        }
        opened = true; return { opened: true };
      }
      if (method === 'request.inspect' && args.requestId === '91') {
        inspections++; opened = true; return { status: 'done', reply: { ok: true, data: { opened: true } } };
      }
      if (method === 'management.call') {
        if (!opened) throw new Error('management application not opened');
        return { name: 'A', username: 'CraftBody_A', state: 'idle', isolated: false };
      }
      if (method === 'management.close') { opened = false; return { closed: Boolean(openArgs) }; }
      throw new Error('unexpected method: ' + method);
    },
    dispose: async () => ({ status: 'closed', exited: true, pendingRequests: 0 })
  };
  const authorization = {
    /** @param {object} value */
    describe(value) { if (value !== identity) throw new WebAuthorizationError('unauthorized'); return { roles: ['manager'], botNames: ['A'] }; },
    /** @param {object} value @param {string} role @param {string} selected */
    requireRole(value, role, selected) { this.describe(value); if (role !== 'manager' || selected !== 'A') throw new WebAuthorizationError('forbidden'); },
    /** @param {object} value */
    subscribe(value) { this.describe(value); return () => {}; }
  };
  const configuration = normalizeConfigurationContract({ schemaVersion: 1, bots: [{ name: 'A', username: 'CraftBody_A' }] }, process.cwd());
  const application = createWorkerManagementApplication({ workers: [worker], authorization: /** @type {any} */ (authorization), configuration });
  return { application, identity, counters: () => ({ opens, inspections }) };
}

test('管理worker绑定明确未接纳后原身份可重试，不缓存失败Promise', async t => {
  const f = syntheticManagementFixture(); t.after(() => f.application.dispose());
  await assert.rejects(f.application.call(f.identity, 'bot.status', { botName: 'A' }), error => error instanceof ManagementOperationError && error.code === 'botUnavailable' && !error.uncertain);
  const result = /** @type {any} */ (await f.application.call(f.identity, 'bot.status', { botName: 'A' }));
  assert.equal(result.name, 'A'); assert.deepEqual(f.counters(), { opens: 2, inspections: 0 });
});

test('管理worker绑定接纳结果未知时恢复原请求，不重复创建application', async t => {
  const f = syntheticManagementFixture('uncertain'); t.after(() => f.application.dispose());
  const result = /** @type {any} */ (await f.application.call(f.identity, 'bot.status', { botName: 'A' }));
  assert.equal(result.name, 'A'); assert.deepEqual(f.counters(), { opens: 1, inspections: 1 });
});

test('实际worker经diagnostics.read仅向developer暴露连接首错诊断，重连后清空并隔离manager', { timeout: 25000 }, async t => {
  /** @type {Set<import('node:net').Socket>} */ const sockets = new Set();
  let sendMalformed = true;
  const server = createServer(socket => {
    sockets.add(socket); socket.on('error', () => {}); socket.once('close', () => sockets.delete(socket));
    let replied = false;
    socket.on('data', () => {
      if (replied) return; replied = true;
      if (sendMalformed) socket.write(Buffer.from([0x80, 0x80, 0x80, 0x80, 0x80]));
      else socket.end();
    });
  });
  await new Promise(/** @param {(value?:void)=>void} resolve */ (resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  const address = server.address(); assert.ok(address && typeof address === 'object');
  const clock = createMonotonicClock();
  /** @type {ReturnType<typeof createWorkerSupervisor>|null} */ let supervisor = null;
  /** @type {ReturnType<typeof createWebAuthorization>|null} */ let authorization = null;
  /** @type {ReturnType<typeof createWorkerManagementApplication>|null} */ let management = null;
  t.after(async () => {
    await settleCleanup(() => management?.dispose()); await settleCleanup(() => authorization?.dispose());
    await settleCleanup(() => supervisor?.dispose()); clock.dispose();
    for (const socket of sockets) socket.destroy(); await new Promise(resolve => server.close(resolve));
  });
  const configuration = normalizeConfigurationContract({ schemaVersion: 1, minecraft: { host: '127.0.0.1', port: address.port },
    bots: [{ name: 'A', username: 'CraftBody_A' }], scheduler: { cleanupTimeoutMs: 1000 } }, process.cwd());
  supervisor = createWorkerSupervisor({ clock, environment: process.env, maxBots: 1, startupTimeoutMs: 15000, shutdownTimeoutMs: 5000 });
  const worker = await supervisor.start(createWorkerConfigurationContract(configuration, 'A'));
  const operatorSecret = 'synthetic-operator-key-'.repeat(3), managerSecret = 'synthetic-manager-key-'.repeat(3);
  authorization = createWebAuthorization({ clock, mode: 'bearer', localPrincipal: null, knownBotNames: ['A'], sessionTtlMs: 60000, idleTimeoutMs: 60000,
    principals: [{ name: 'operator', roles: ['manager', 'developer'], botNames: ['A'], auth: { mode: 'bearer' } },
      { name: 'manager', roles: ['manager'], botNames: ['A'], auth: { mode: 'bearer' } }],
    bearerCredentials: [{ principalName: 'operator', secret: operatorSecret }, { principalName: 'manager', secret: managerSecret }] });
  management = createWorkerManagementApplication({ workers: [worker], authorization, configuration });
  const operator = authorization.exchangeBearer(operatorSecret).identity, manager = authorization.exchangeBearer(managerSecret).identity;
  assert.equal((/** @type {any} */ (await management.call(operator, 'bot.connect', { botName: 'A' }))).accepted, true);
  await until(async () => {
    const diag = /** @type {any} */ (await management?.call(operator, 'diagnostics.read', { botName: 'A' }));
    return diag?.session?.state === 'idle' && diag?.connectionFailure?.code === 'framingFailed';
  });
  const status = /** @type {any} */ (await management.call(manager, 'bot.status', { botName: 'A' }));
  assert.equal('connectionFailure' in status, false);
  await assert.rejects(management.call(manager, 'diagnostics.read', { botName: 'A' }), error => error instanceof WebAuthorizationError && error.code === 'forbidden');
  sendMalformed = false;
  assert.equal((/** @type {any} */ (await management.call(operator, 'bot.connect', { botName: 'A' }))).accepted, true);
  await until(async () => {
    const diag = /** @type {any} */ (await management?.call(operator, 'diagnostics.read', { botName: 'A' }));
    return diag?.session?.state === 'idle' && diag?.connectionFailure === null;
  });
});
