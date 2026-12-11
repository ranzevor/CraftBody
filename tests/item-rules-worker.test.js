import test from 'node:test';
import assert from 'node:assert/strict';
import { createWorkerSupervisor } from '../src/workers/supervisor.js';
import { createWorkerPlayerApplication } from '../src/application/workerPlayer.js';
import { createMonotonicClock } from '../src/sessions/clock.js';
import { normalizeConfigurationContract, createWorkerConfigurationContract } from '../src/bootstrap/configuration.js';

test('实际主进程与worker都从固定原型查询，角色游标留在自有应用且未创建游戏连接', { timeout: 20000 }, async () => {
  const clock = createMonotonicClock(), supervisor = createWorkerSupervisor({ clock, environment: process.env, maxBots: 1, startupTimeoutMs: 15000, shutdownTimeoutMs: 5000 });
  const config = normalizeConfigurationContract({ schemaVersion: 1, bots: [{ name: 'A', username: 'CraftBody_A' }], scheduler: { cleanupTimeoutMs: 1000 } }, process.cwd());
  /** @type {ReturnType<typeof createWorkerPlayerApplication>|null} */ let app = null, other = null;
  try {
    const worker = await supervisor.start(createWorkerConfigurationContract(config, 'A'));
    app = createWorkerPlayerApplication({ workers: [worker], allowedBotNames: ['A'], defaultBotName: null });
    other = createWorkerPlayerApplication({ workers: [worker], allowedBotNames: ['A'], defaultBotName: null });
    let sequence = 0;
    const call = async (/** @type {ReturnType<typeof createWorkerPlayerApplication>} */ application, /** @type {string} */ name, /** @type {Record<string,unknown>} */ args) =>
      /** @type {any} */ (await application.call(name, args, { requestKey: 'rules-' + ++sequence, signal: new AbortController().signal }));
    const roles = await call(app, 'get_game_context', { intent: 'roles' }), roleRef = roles.data.roles[0].roleRef;
    assert.equal((await call(app, 'query_rules', { intent: 'item', item: 'crossbow' })).data.item.defaultComponents['minecraft:charged_projectiles'].length, 0);
    const first = await call(app, 'query_rules', { intent: 'items', limit: 10, roleRef });
    const page = await call(app, 'query_rules', { intent: 'items', cursor: first.data.nextCursor, roleRef });
    assert.equal(page.data.items.length, 10); assert.notDeepEqual(first.data.items, page.data.items);
    await assert.rejects(call(app, 'query_rules', { intent: 'items', cursor: first.data.nextCursor }), error => /** @type {any} */ (error).code === 'cursorExpired');
    const otherRef = (await call(other, 'get_game_context', { intent: 'roles' })).data.roles[0].roleRef;
    await assert.rejects(call(other, 'query_rules', { intent: 'items', cursor: first.data.nextCursor, roleRef: otherRef }), error => /** @type {any} */ (error).code === 'cursorExpired');
    const observed = await worker.invoke('bot.inspect', {}); assert.equal(observed.connections, 0); assert.equal(observed.session.state, 'idle');
    const closing = app.dispose(); assert.equal(app.dispose(), closing); assert.equal((await closing).status, 'closed');
    assert.equal((await worker.invoke('bot.inspect', {})).channel.applications, 1);
  } finally { await app?.dispose(); await other?.dispose(); await supervisor.dispose(); clock.dispose(); }
});
