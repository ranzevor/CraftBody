import test from 'node:test';
import assert from 'node:assert/strict';
import { createEventStream, EventStreamError, eventCursorCondition } from '../src/application/eventStream.js';
import { FakeClock } from './helpers/fakeClock.js';
/** @param {{maxRetained?:number,retentionMs?:number,maxSubscriptions?:number}} [options] */
function fixture(options = {}) {
  const clock = new FakeClock(), subject = {}, scope = { subject, botNames: ['A'] };
  const stream = createEventStream({ clock, botNames: ['A', 'B'], snapshot: names => Object.freeze({ roles: [...names] }), ...options });
  stream.registerSource('queue-A', 'A'); stream.registerSource('queue-B', 'B');
  /** @param {number} sequence @param {string} [bot] @param {string} [type] */
  const publish = (sequence, bot = 'A', type = 'ACTION_SETTLED') => stream.publish({ sourceRef: 'queue-' + bot, sourceSequence: sequence,
    sessionRef: 'private-session-' + bot, epoch: 1, type, data: { role: bot, operation: 'op-' + sequence } });
  return { clock, stream, scope, publish };
}
/** @param {string} code */
const error = code => /** @param {unknown} value */ value => value instanceof EventStreamError && value.code === code;

test('补发边界无缺口，转实时；源重复/乱序不生成第二个终态', async t => {
  const f = fixture(); t.after(() => f.stream.close());
  const first = f.stream.open(f.scope); assert.equal(first.status, 'snapshot');
  f.publish(1, 'A', 'ACTION_STARTED'); f.publish(3);
  assert.equal(f.publish(3).accepted, false); assert.equal(f.publish(2).accepted, false);
  const replay = f.stream.open(f.scope, { cursor: first.cursor });
  assert.equal(replay.status, 'resumed');
  assert.equal((await replay.subscription?.next())?.value.type, 'ACTION_STARTED');
  assert.equal((await replay.subscription?.next())?.value.type, 'ACTION_SETTLED');
  const pending = replay.subscription?.next(); f.publish(4);
  assert.equal((await pending)?.value.data.operation, 'op-4');
  assert.equal(f.stream.inspect().sequence, 3);
  replay.subscription?.close(); first.subscription?.close(); assert.equal(f.stream.inspect().subscriptions, 0);
});

test('主体、Bot筛选、事件流绑定不可互借；秘密和内部序号不在公开事件中', async t => {
  const f = fixture(); t.after(() => f.stream.close());
  const original = f.stream.open(f.scope), own = original.subscription;
  assert.throws(() => f.stream.open({ subject: {}, botNames: ['A'] }, { cursor: original.cursor }), error('invalidCursor'));
  assert.throws(() => f.stream.open({ subject: f.scope.subject, botNames: ['B'] }, { cursor: original.cursor }), error('invalidCursor'));
  assert.throws(() => f.stream.open({ subject: {}, botNames: ['C'] }), error('forbidden'));
  f.publish(1, 'B'); f.publish(1);
  const event = (await own?.next())?.value;
  assert.deepEqual(Object.keys(event), ['type', 'data', 'cursor']); assert.equal(event.data.role, 'A');
  assert.equal(JSON.stringify(event).includes('private-session'), false);
  const empty = f.stream.open({ subject: {}, botNames: [] });
  assert.deepEqual(/** @type {any} */ (empty).snapshot.roles, []); empty.subscription?.close();
  const rebuilt = fixture(); t.after(() => rebuilt.stream.close());
  const recovery = rebuilt.stream.open(rebuilt.scope, { cursor: original.cursor });
  assert.equal(recovery.status, 'recovery'); assert.equal(recovery.reason, 'streamChanged'); assert.equal(recovery.subscription, null);
  own?.close();
});

test('容量128边界淘汰后快照恢复，不把缺失终态当完整补发', t => {
  const f = fixture({ maxRetained: 128 }); t.after(() => f.stream.close());
  const before = f.stream.snapshot(f.scope);
  for (let i = 1; i <= 128; i++) f.publish(i);
  assert.equal(f.stream.inspect().retained, 128);
  const legal = f.stream.open(f.scope, { cursor: before.cursor, maxBuffered: 128 }); assert.equal(legal.status, 'resumed'); legal.subscription?.close();
  f.publish(129);
  const expired = f.stream.open(f.scope, { cursor: before.cursor, maxBuffered: 128 });
  assert.equal(expired.status, 'recovery'); assert.equal(expired.reason, 'cursorExpired'); assert.equal(expired.subscription, null);
  assert.deepEqual(/** @type {any} */ (expired).snapshot.roles, ['A']);
  const recovered = f.stream.open(f.scope, { cursor: expired.cursor }); assert.equal(recovered.status, 'resumed'); recovered.subscription?.close();
  assert.equal(f.stream.inspect().retained, 128); assert.equal(f.stream.inspect().prunedThrough, 1);
});

test('默认4096/900000真正生效；精确保留期限无人访问也释放记录', t => {
  const f = fixture(); t.after(() => f.stream.close());
  assert.equal(f.stream.inspect().maxRetained, 4096); assert.equal(f.stream.inspect().retentionMs, 900000);
  const before = f.stream.snapshot(f.scope);
  for (let i = 1; i <= 4097; i++) f.publish(i);
  assert.equal(f.stream.inspect().retained, 4096); assert.equal(f.stream.inspect().prunedThrough, 1);
  f.clock.advanceTo(899999); assert.equal(f.stream.inspect().retained, 4096);
  f.clock.advanceTo(900000); assert.equal(f.stream.inspect().retained, 0); assert.equal(f.clock.pendingCount, 0);
  assert.equal(f.stream.open(f.scope, { cursor: before.cursor }).reason, 'cursorExpired');
});

test('慢消费者和超长补发显式恢复；取消和关闭释放待读及缓冲', async t => {
  const f = fixture({ maxRetained: 128 }); t.after(() => f.stream.close());
  const opened = f.stream.open(f.scope, { maxBuffered: 1 });
  f.publish(1); f.publish(2); assert.equal(f.stream.inspect().subscriptions, 0);
  await assert.rejects(opened.subscription?.next() ?? Promise.resolve(), value => {
    assert.ok(value instanceof EventStreamError); assert.equal(value.code, 'recoveryRequired');
    assert.equal(/** @type {any} */ (value.recovery).reason, 'bufferOverflow'); return true;
  });
  assert.equal(f.stream.open(f.scope, { cursor: opened.cursor, maxBuffered: 1 }).reason, 'bufferOverflow');
  const controller = new AbortController(), active = f.stream.open(f.scope, { signal: controller.signal });
  const pending = active.subscription?.next(); controller.abort(); assert.equal((await pending)?.done, true);
  assert.equal(f.stream.inspect().subscriptions, 0); assert.throws(() => f.stream.open(f.scope, { signal: controller.signal }), error('cancelled'));
  const normal = f.stream.open(f.scope); const read = normal.subscription?.next();
  f.stream.close(); assert.equal((await read)?.done, true); assert.equal(f.clock.pendingCount, 0);
});

test('过期、未来及被改写游标拒绝；旧缓冲不跨过保留期限重播', async t => {
  const f = fixture({ retentionMs: 60000 }); t.after(() => f.stream.close());
  const initial = f.stream.open(f.scope);
  const boundary = { sequence: 10, prunedThrough: 4, now: 70000, retentionMs: 60000 };
  assert.equal(eventCursorCondition({ sequence: 11, issued: 20000 }, boundary), 'invalidCursor');
  assert.equal(eventCursorCondition({ sequence: 5, issued: 70001 }, boundary), 'invalidCursor');
  assert.equal(eventCursorCondition({ sequence: 3, issued: 20000 }, boundary), 'cursorExpired');
  assert.equal(eventCursorCondition({ sequence: 4, issued: 10000 }, boundary), 'cursorExpired');
  assert.equal(eventCursorCondition({ sequence: 4, issued: 10001 }, boundary), null);
  const [owner, bytes] = initial.cursor.split('.');
  const changed = Buffer.from(bytes, 'base64url'); changed[30] ^= 1;
  assert.throws(() => f.stream.open(f.scope, { cursor: owner + '.' + changed.toString('base64url') }), error('invalidCursor'));
  f.publish(1); f.clock.advanceTo(60000);
  await assert.rejects(initial.subscription?.next() ?? Promise.resolve(), error('recoveryRequired'));
});

test('订阅容量、并行next及坏时钟封闭，不影响另一事件流', async t => {
  const f = fixture({ maxSubscriptions: 1 }), other = fixture(); t.after(() => other.stream.close());
  const a = f.stream.open(f.scope); assert.throws(() => f.stream.open(f.scope), error('capacity'));
  const pending = a.subscription?.next();
  await assert.rejects(a.subscription?.next() ?? Promise.resolve(), error('concurrentRead'));
  f.clock.time = -1;
  assert.throws(() => f.publish(1), error('unavailable'));
  await assert.rejects(pending ?? Promise.resolve(), error('unavailable'));
  assert.equal(f.stream.inspect().closed, true); assert.equal(f.stream.inspect().subscriptions, 0);
  assert.equal(other.publish(1).accepted, true); assert.equal(other.stream.inspect().closed, false);
});
