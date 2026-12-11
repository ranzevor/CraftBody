import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import { normalizeConfigurationContract, createWorkerConfigurationContract } from '../src/bootstrap/configuration.js';
import { createRuntimeBot } from '../src/bootstrap/runtimeBot.js';
import { createPlayerApplication, PlayerToolError } from '../src/application/playerTools.js';
import { createManagementApplication } from '../src/management/application.js';
import { WebAuthorizationError } from '../src/management/webAuthorization.js';

/** @param {number} [port] */
function config(port = 25565) {
  return normalizeConfigurationContract({ schemaVersion: 1, minecraft: { host: '127.0.0.1', port },
    bots: [{ name: 'A', username: 'CraftBody_A' }, { name: 'B', username: 'CraftBody_B' }],
    scheduler: { cleanupTimeoutMs: 1000 }, mcp: { allowedBotNames: ['A', 'B'], defaultBotName: 'A' }
  }, process.cwd());
}
let requestSequence = 0;
function request() { return { requestKey: 'runtime-' + ++requestSequence, signal: new AbortController().signal }; }
/** @param {()=>boolean} predicate */
async function until(predicate) {
  const deadline = Date.now() + 5000;
  while (!predicate()) { if (Date.now() >= deadline) throw new Error('运行装配未在期限内收敛。'); await new Promise(resolve => setTimeout(resolve, 5)); }
}
/** @param {number} value */
function vi(value) { const result = []; do { const byte = value & 127; value >>>= 7; result.push(value ? byte | 128 : byte); } while (value); return Buffer.from(result); }
/** @param {Buffer} input */
function length(input) {
  let value = 0;
  for (let index = 0; index < Math.min(5, input.length); index++) {
    value += (input[index] & 127) * 2 ** (index * 7);
    if (!(input[index] & 128)) { assert.ok(value <= 4096); return { value, size: index + 1 }; }
  }
  assert.ok(input.length < 5); return null;
}
/** 只提供独立初始帧与登录断开；不是Minecraft游戏服务器或完整同步夹具。
 * @param {boolean} silent */
async function peerServer(silent) {
  /** @type {Set<import('node:net').Socket>} */ const sockets = new Set();
  /** @type {string[]} */ const users = [];
  /** @type {unknown[]} */ const errors = [];
  const server = createServer(socket => {
    sockets.add(socket); socket.on('error', () => {}); socket.once('close', () => sockets.delete(socket));
    let pending = Buffer.alloc(0), state = 'handshaking';
    socket.on('data', chunk => {
      try {
        pending = Buffer.concat([pending, chunk]); assert.ok(pending.length <= 8192);
        for (;;) {
          const head = length(pending); if (!head || pending.length < head.size + head.value) return;
          const body = pending.subarray(head.size, head.size + head.value); pending = pending.subarray(head.size + head.value);
          if (state === 'handshaking') { assert.deepEqual(body.subarray(0, 3), Buffer.from([0, 255, 5])); state = 'login'; continue; }
          assert.equal(body[0], 0);
          const size = body[1], user = body.subarray(2, size + 2).toString('utf8');
          assert.match(user, /^CraftBody_[AB]$/); assert.equal(body.length, 2 + size + 16); users.push(user);
          if (!silent) {
            const text = Buffer.from('{"text":"runtime fixture only"}'), payload = Buffer.concat([Buffer.from([0]), vi(text.length), text]);
            socket.end(Buffer.concat([vi(payload.length), payload]));
          }
        }
      } catch (error) { errors.push(error); socket.destroy(); }
    });
  });
  await new Promise(/** @param {(value?:void)=>void} resolve */ (resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  const address = server.address(); assert.ok(address && typeof address === 'object');
  return { port: address.port, users, errors, sockets, close: async () => {
    for (const socket of sockets) socket.destroy();
    await new Promise(resolve => server.close(resolve));
  } };
}

test('实际运行Bot仅接受完整单Bot投影，拒绝父进程权限、缺省字段与变更版本', () => {
  const projection = createWorkerConfigurationContract(config(), 'A');
  for (const change of [
    { ...projection, authorization: { principals: [] } },
    { ...projection, mcp: { allowedBotNames: ['A', 'B'] } },
    { ...projection, minecraft: { ...projection.minecraft, gameVersion: '1.21.2' } },
    { ...projection, minecraft: { port: 25565, gameVersion: '1.21.1', auth: 'offline' } },
    { ...projection, storage: { ...projection.storage, dataRoot: 'relative' } },
    { ...projection, bot: { ...projection.bot, username: 'invalid username' } }
  ]) assert.throws(() => createRuntimeBot({ configuration: change }));
  let calls = 0;
  assert.throws(() => createRuntimeBot({ configuration: new Proxy(projection, { ownKeys() { calls++; return []; } }) }));
  assert.equal(calls, 0);
});

test('两个实际运行Bot初始未知、独立角色与队列，不伪造ready或等待成功', async t => {
  const configuration = config();
  /** @type {ReturnType<typeof createRuntimeBot>[]} */ const bots = configuration.bots.map(/** @param {any} bot */ bot => createRuntimeBot({ configuration: createWorkerConfigurationContract(configuration, bot.name) }));
  t.after(async () => { await Promise.all(bots.map(bot => bot.dispose())); });
  const application = createPlayerApplication({ bots, allowedBotNames: ['A', 'B'], defaultBotName: 'A' });
  const roles = /** @type {any} */ (await application.call('get_game_context', { intent: 'roles' }, request()));
  assert.equal(roles.data.roles.length, 2); assert.notEqual(roles.data.roles[0].roleRef, roles.data.roles[1].roleRef);
  for (const role of roles.data.roles) { assert.equal(role.state, 'idle'); assert.equal(role.ready, false); }
  const player = /** @type {any} */ (await application.call('get_game_context', { intent: 'player' }, request()));
  assert.equal(player.data.status, 'unobserved'); assert.equal(player.data.player, null);
  const survival = /** @type {any} */ (await application.call('get_game_context', { intent: 'survival' }, request()));
  assert.equal(survival.data.survival, null);
  await assert.rejects(application.call('wait_for', { intent: 'duration', durationMs: 1 }, request()), error => error instanceof PlayerToolError && error.code === 'sessionNotReady');
  assert.equal(bots[0].queue.inspect().retained, 0); assert.equal(bots[1].queue.inspect().retained, 0);
  const first = bots[0].dispose(); assert.equal(bots[0].dispose(), first);
  assert.deepEqual(await first, { status: 'closed', connections: 0 });
  assert.equal(bots[1].session.inspect().state, 'idle');
});

test('运行装配经玩家application连接真实本机TCP，登录断开归约与双Bot资源闭环', { timeout: 10000 }, async t => {
  const peer = await peerServer(false), configuration = config(peer.port);
  /** @type {ReturnType<typeof createRuntimeBot>[]} */ const bots = configuration.bots.map(/** @param {any} bot */ bot => createRuntimeBot({ configuration: createWorkerConfigurationContract(configuration, bot.name) }));
  t.after(async () => { await Promise.all(bots.map(bot => bot.dispose())); await peer.close(); });
  const application = createPlayerApplication({ bots, allowedBotNames: ['A', 'B'], defaultBotName: 'A' });
  const roles = /** @type {any} */ (await application.call('get_game_context', { intent: 'roles' }, request()));
  for (const role of roles.data.roles) {
    const response = await application.call('control_session', { intent: 'connect', roleRef: role.roleRef }, request());
    assert.equal(response.kind, 'accepted');
  }
  await until(() => peer.users.length === 2 && bots.every(bot => bot.session.inspect().state === 'idle' && bot.inspect().connections === 0));
  assert.deepEqual(peer.users.sort(), ['CraftBody_A', 'CraftBody_B']); assert.deepEqual(peer.errors, []);
  for (const bot of bots) assert.deepEqual(await bot.dispose(), { status: 'closed', connections: 0 });
  await until(() => peer.sockets.size === 0);
});

test('运行装配关闭静默连接，重复关闭不留Socket或影响另一Bot', { timeout: 10000 }, async t => {
  const peer = await peerServer(true), configuration = config(peer.port);
  const a = createRuntimeBot({ configuration: createWorkerConfigurationContract(configuration, 'A') });
  const b = createRuntimeBot({ configuration: createWorkerConfigurationContract(configuration, 'B') });
  t.after(async () => { await Promise.all([a.dispose(), b.dispose()]); await peer.close(); });
  assert.equal(a.session.connect().status, 'accepted'); assert.equal(a.session.connect().status, 'accepted');
  assert.equal(b.session.connect().status, 'accepted');
  await until(() => peer.users.length === 2);
  const closing = a.dispose(); assert.equal(a.dispose(), closing); assert.deepEqual(await closing, { status: 'closed', connections: 0 });
  assert.equal(b.inspect().connections, 1); assert.equal(b.session.inspect().isolated, false);
  assert.equal(b.session.disconnect().status, 'accepted');
  await until(() => b.session.inspect().state === 'idle' && b.inspect().connections === 0 && peer.sockets.size === 0);
  assert.deepEqual(await b.dispose(), { status: 'closed', connections: 0 }); assert.deepEqual(peer.errors, []);
});

test('首错安全诊断锁存首次异常并在管理开发视图呈现、重连后清空且不透传玩家端', { timeout: 10000 }, async t => {
  /** @type {Set<import('node:net').Socket>} */ const sockets = new Set();
  let mode = 'malformed';
  const server = createServer(socket => {
    sockets.add(socket); socket.on('error', () => {}); socket.once('close', () => sockets.delete(socket));
    let pending = Buffer.alloc(0), state = 'handshaking';
    socket.on('data', chunk => {
      pending = Buffer.concat([pending, chunk]);
      for (;;) {
        const head = length(pending); if (!head || pending.length < head.size + head.value) return;
        const body = pending.subarray(head.size, head.size + head.value); pending = pending.subarray(head.size + head.value);
        if (state === 'handshaking') { state = 'login'; continue; }
        assert.equal(body[0], 0);
        if (mode === 'malformed') socket.write(Buffer.from([0x80, 0x80, 0x80, 0x80, 0x80]));
        else {
          const text = Buffer.from('{"text":"clean disconnect"}'), payload = Buffer.concat([Buffer.from([0]), vi(text.length), text]);
          socket.end(Buffer.concat([vi(payload.length), payload]));
        }
      }
    });
  });
  await new Promise(/** @param {(value?:void)=>void} resolve */ (resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  const address = server.address(); assert.ok(address && typeof address === 'object');
  const configuration = config(address.port), bot = createRuntimeBot({ configuration: createWorkerConfigurationContract(configuration, 'A') });
  /** @type {ReturnType<typeof createPlayerApplication>|undefined} */ let playerApp;
  t.after(async () => { await playerApp?.dispose(); await bot.dispose(); for (const socket of sockets) socket.destroy(); await new Promise(resolve => server.close(resolve)); });
  const developer = { role: 'developer' }, manager = { role: 'manager' };
  const management = createManagementApplication({ bots: [bot], configuration, authorization: /** @type {any} */ ({
    /** @param {unknown} identity */
    describe(identity) {
      if (identity === developer) return { roles: ['developer'], botNames: ['A'] };
      if (identity === manager) return { roles: ['manager'], botNames: ['A'] };
      throw new WebAuthorizationError('unauthorized');
    },
    /** @param {unknown} identity @param {string} role @param {string|null} botName */
    requireRole(identity, role, botName) {
      const scope = this.describe(identity);
      if (botName !== null && !scope.botNames.includes(botName)) throw new WebAuthorizationError('forbidden');
      if (!scope.roles.includes(role)) throw new WebAuthorizationError('forbidden');
    }
  }) });
  playerApp = createPlayerApplication({ bots: [bot], allowedBotNames: ['A'], defaultBotName: 'A' });
  assert.equal(bot.session.connect().status, 'accepted');
  await until(() => bot.session.inspect().state === 'idle' && bot.inspect().connections === 0);
  const firstFailure = bot.inspect().failureDiagnostic;
  assert.ok(firstFailure);
  assert.equal(firstFailure.schemaVersion, 1);
  assert.equal(firstFailure.code, 'framingFailed');
  assert.equal(firstFailure.protocol?.incomingState, 'login');
  const diag1 = /** @type {any} */ (await management.call(developer, 'diagnostics.read', { botName: 'A' }));
  assert.deepEqual(diag1.connectionFailure, firstFailure);
  const status1 = /** @type {any} */ (await management.call(manager, 'bot.status', { botName: 'A' }));
  assert.equal('connectionFailure' in status1, false);
  assert.throws(() => management.call(manager, 'diagnostics.read', { botName: 'A' }), error => error instanceof WebAuthorizationError && error.code === 'forbidden');
  const playerRole = /** @type {any} */ (await playerApp.call('get_game_context', { intent: 'roles' }, request()));
  assert.equal('connectionFailure' in playerRole.data.roles[0], false);
  mode = 'disconnect';
  assert.equal(bot.session.connect().status, 'accepted');
  await until(() => bot.session.inspect().state === 'idle' && bot.inspect().connections === 0);
  assert.equal(bot.inspect().failureDiagnostic, null);
  const diag2 = /** @type {any} */ (await management.call(developer, 'diagnostics.read', { botName: 'A' }));
  assert.equal(diag2.connectionFailure, null);
});
