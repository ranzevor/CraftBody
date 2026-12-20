import test from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough, Writable } from 'node:stream';
import { createPlayerApplication, PlayerToolError } from '../src/application/playerTools.js';
import { createMcpStdioServer } from '../src/adapters/mcp/stdio.js';
import { createBotSession } from '../src/sessions/botSession.js';
import { playerApplicationFixture } from './helpers/playerApplication.js';
import { FakeClock } from './helpers/fakeClock.js';
const signal = new AbortController().signal;
const flush = async () => { for (let i = 0; i < 100; i++) await Promise.resolve(); await new Promise(resolve => setImmediate(resolve)); };
/** @param {import('../src/contracts/player-application.js').PlayerApplicationPort} application @param {FakeClock} clock @param {string} name @param {any} args */
async function wireCall(application, clock, name, args) {
  const input = new PassThrough();
  /** @type {any[]} */ const messages = [];
  const output = new Writable({ write(bytes, _encoding, done) { messages.push(JSON.parse(bytes.toString('utf8'))); done(); } });
  const server = createMcpStdioServer({ application, clock, input, output, onClose: async () => {} });
  /** @param {any} value */ const send = value => { input.write(Buffer.from(JSON.stringify(value) + '\n')); };
  try {
    send({ jsonrpc: '2.0', id: 'init', method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'facts-probe', version: '1' } } });
    send({ jsonrpc: '2.0', method: 'notifications/initialized' }); await flush();
    send({ jsonrpc: '2.0', id: 'call', method: 'tools/call', params: { name, arguments: args } });
    for (let i = 0; i < 30; i++) { await flush(); const row = messages.find(row => row.id === 'call'); if (row) return row; }
    throw Error('MCP response absent');
  } finally { await server.dispose(); input.destroy(); output.destroy(); }
}
test('真实玩家实体尚无健康输入时公开null，不把客户端默认满值当生存事实', async t => {
  const clock = new FakeClock(), f = playerApplicationFixture({ clock, observeHealth: false }); t.after(f.close);
  const before = /** @type {any} */ (await f.application.call('get_game_context', { intent: 'survival' }, { requestKey: 'unknown', signal }));
  const survival = /** @type {any} */ (before.data.survival);
  assert.equal(before.data.status, 'partial');
  assert.equal(survival.health, null); assert.equal(survival.food, null); assert.equal(survival.saturation, null);
  assert.equal(survival.healthObserved, false); assert.equal(survival.foodObserved, false);
  f.bots[0].player.applyMetadataHealth({ sequence: 4, entryOrdinal: 0, health: 11 });
  const metadata = /** @type {any} */ (await f.application.call('get_game_context', { intent: 'survival' }, { requestKey: 'metadata', signal }));
  assert.equal(metadata.data.status, 'partial'); assert.equal(/** @type {any} */ (metadata.data.survival).health, 11);
  assert.equal(/** @type {any} */ (metadata.data.survival).food, null); assert.equal(/** @type {any} */ (metadata.data.survival).healthObserved, true);
  f.bots[0].player.applyHealth({ sequence: 5, health: 8, food: 7, saturation: 2 });
  const after = /** @type {any} */ (await f.application.call('get_game_context', { intent: 'survival' }, { requestKey: 'observed', signal }));
  assert.equal(after.data.status, 'observed');
  assert.deepEqual([/** @type {any} */ (after.data.survival).health, /** @type {any} */ (after.data.survival).food, /** @type {any} */ (after.data.survival).saturation], [8, 7, 2]);
  assert.equal(/** @type {any} */ (after.data.survival).healthObserved, true); assert.equal(/** @type {any} */ (after.data.survival).foodObserved, true);
});
test('MCP实际字节入口保留未观察生命与饥饿，查询本身正常成功', async t => {
  const clock = new FakeClock(), f = playerApplicationFixture({ clock, observeHealth: false }); t.after(f.close);
  const response = await wireCall(f.application, clock, 'get_game_context', { intent: 'survival' });
  assert.equal(response.result.isError, false);
  assert.equal(response.result.structuredContent.data.survival.health, null);
  assert.equal(response.result.structuredContent.data.survival.food, null);
  assert.deepEqual(JSON.parse(response.result.content[0].text), response.result.structuredContent);
});
for (const mode of ['disposed', 'isolated']) test('真实BotSession的' + mode + '拒绝经玩家应用与MCP保留，不能变成正常连接回执', async t => {
  const clock = new FakeClock(), f = playerApplicationFixture({ clock }); t.after(f.close);
  let connections = 0;
  const session = createBotSession({ sessionRef: 'private-real-session', connectionKey: 'fixture', clock, connectTimeoutMs: 100, cleanupTimeoutMs: 100,
    driver: { createConnection: () => { connections++; throw Error('network must not start'); } } });
  t.after(() => session.dispose());
  if (mode === 'disposed') await session.dispose(); else session.isolate('test-isolation');
  const app = createPlayerApplication({ bots: [{ ...f.bots[0], session }], allowedBotNames: ['A'], defaultBotName: 'A' });
  const code = mode === 'disposed' ? 'sessionDisposed' : 'sessionIsolated';
  await assert.rejects(app.call('control_session', { intent: 'connect' }, { requestKey: 'direct', signal }),
    error => error instanceof PlayerToolError && error.code === code);
  const response = await wireCall(app, clock, 'control_session', { intent: 'connect' });
  assert.equal(response.result.isError, true); assert.equal(response.result.structuredContent.error.code, mode === 'disposed' ? 'SESSION_DISPOSED' : 'SESSION_ISOLATED');
  assert.equal(JSON.stringify(response).includes('private-real-session'), false); assert.equal(connections, 0);
});

test('真实实体构造尚无位置时公开未知，合法服务端校正未完成回复仍保留已收到的坐标', async t => {
  const f = playerApplicationFixture(); t.after(f.close);
  const initial = /** @type {any} */ (await f.application.call('get_game_context', { intent: 'player' }, { requestKey: 'initial-position', signal }));
  assert.equal(initial.kind, 'result'); assert.equal(initial.data.player.position, null);
  assert.equal(initial.data.player.pose,null);
  assert.equal(initial.data.player.positionReason, 'not_synced'); assert.equal(initial.data.player.positionConfirmed, false);
  const reply = f.bots[0].player.applyPosition({ sequence: 4, teleportId: 1, flags: 0, x: 12, y: 70, z: -3, yaw: 45, pitch: -15 });
  const pending = /** @type {any} */ (await f.application.call('get_game_context', { intent: 'player' }, { requestKey: 'pending-position', signal }));
  assert.deepEqual(pending.data.player.position, { x: 12, y: 70, z: -3, yaw: 45, pitch: -15 });
  assert.equal(pending.data.player.positionConfirmed, false); assert.equal(Object.hasOwn(pending.data.player, 'positionReason'), false);
  reply.complete();
  const complete = /** @type {any} */ (await f.application.call('get_game_context', { intent: 'player' }, { requestKey: 'complete-position', signal }));
  assert.equal(complete.data.player.positionConfirmed, true); assert.deepEqual(complete.data.player.position, pending.data.player.position);
  const player=f.bots[0].player;
  player.applyAbilities({sequence:5,flags:0,flyingSpeed:Math.fround(0.05),walkingSpeed:Math.fround(0.1)});
  player.physicalPort.setPose(0);
  player.physicalPort.update({position:player.snapshot().position.position,velocity:{x:0,y:0,z:0}});
  const read=async()=>/** @type {any} */(await f.application.call('get_game_context',{intent:'player'},{requestKey:'stance',signal}));
  assert.equal((await read()).data.player.pose,0);
  player.physicalPort.setPose(5);
  assert.equal((await read()).data.player.pose,5);
});
