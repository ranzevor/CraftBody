import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { normalizeConfigurationContract, createWorkerConfigurationContract } from '../src/bootstrap/configuration.js';
import { workerChannelLimits } from '../src/contracts/worker-channel.js';
import { startWorkerChannelPeer } from './helpers/workerChannelPeer.js';

function projection() {
  const config = normalizeConfigurationContract({ schemaVersion: 1, bots: [{ name: 'A', username: 'CraftBody_A' }], scheduler: { cleanupTimeoutMs: 1000 } }, process.cwd());
  return createWorkerConfigurationContract(config, 'A');
}

test('公开IPC批量发送同一应用open只有一份所有者', { timeout: 20000 }, async t => {
  const worker = await startWorkerChannelPeer({ projection: projection() }); t.after(worker.close);
  const ref = randomUUID(), replies = await Promise.all(Array.from({ length: 16 }, () => worker.call('player.open', { applicationRef: ref })));
  assert.equal(replies.filter(reply => reply.ok).length, 1);
  const closed = await worker.close(); assert.equal(closed.code, 0); assert.equal(worker.inspect().pending, 0);
});

test('公开IPC同批open/close的撤销不能被await后的提交覆盖', { timeout: 20000 }, async t => {
  const worker = await startWorkerChannelPeer({ projection: projection() }); t.after(worker.close);
  for (let i = 0; i < 8; i++) {
    const ref = randomUUID();
    const results = await Promise.all([worker.call('player.open', { applicationRef: ref }), worker.call('player.close', { applicationRef: ref })]);
    assert.equal(results[1].ok, true); assert.equal(results[1].data.closed, true);
    const denied = await worker.call('player.call', { name: 'get_game_context', arguments: { intent: 'roles' }, requestKey: 'revoked-' + i }, ref);
    assert.equal(denied.ok, false);
  }
});

test('公开IPC接近应用上限时批量open先预留，不能越过512', { timeout: 30000 }, async t => {
  const worker = await startWorkerChannelPeer({ projection: projection() }); t.after(worker.close);
  const existing = workerChannelLimits.applications - 12;
  for (let i = 0; i < existing; i++) assert.equal((await worker.call('player.open', { applicationRef: randomUUID() })).ok, true);
  const burst = await Promise.all(Array.from({ length: workerChannelLimits.pending }, () => worker.call('player.open', { applicationRef: randomUUID() })));
  assert.equal(burst.filter(reply => reply.ok).length, 12);
  const observed = await worker.call('bot.inspect', {}); assert.equal(observed.data.channel.applications, workerChannelLimits.applications);
});
