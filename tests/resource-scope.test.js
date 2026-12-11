import test from 'node:test';
import assert from 'node:assert/strict';
import { createResourceScope } from '../src/sessions/resourceScope.js';
import { FakeClock } from './helpers/fakeClock.js';

function deferred() {
  /** @type {()=>void} */
  let resolve = () => {};
  /** @type {(error:unknown)=>void} */
  let reject = () => {};
  const promise = new Promise(/** @param {(value?:void)=>void} done */ (done, fail) => {
    resolve = done; reject = fail;
  });
  return { promise, resolve, reject };
}

async function flush() { await new Promise(resolve => setImmediate(resolve)); }

function fixture() {
  const clock = new FakeClock();
  return { clock, scope: createResourceScope({ clock }) };
}

test('资源已按时释放后延迟关闭空作用域，保留完成状态且不创建计时器', async () => {
  const { clock, scope } = fixture();
  const owner = {};
  let calls = 0;
  scope.register(owner, () => { calls++; });
  assert.equal((await scope.settle(owner, { deadlineMonoMs: 20 })).status, 'settled');
  clock.advanceTo(100);
  const disposing = scope.dispose({ deadlineMonoMs: 20 });
  assert.deepEqual(await disposing, { status: 'settled', issues: [], released: [], pending: [] });
  assert.equal(scope.dispose(), disposing);
  assert.equal(calls, 1);
  assert.equal(clock.pendingCount, 0);
});

test('按所有者对象隔离，释放顺序为 LIFO，终结后拒绝重新登记', async () => {
  const { clock, scope } = fixture();
  const owner = {}; const otherOwner = {};
  /** @type {string[]} */
  const closed = [];
  const first = scope.register(owner, () => { closed.push('first'); });
  const second = scope.register(owner, () => { closed.push('second'); });
  const other = scope.register(otherOwner, () => { closed.push('other'); });
  assert.throws(() => scope.settle({}, { deadlineMonoMs: 100 }), /未登记/);
  const result = await scope.settle(owner, { deadlineMonoMs: 100 });
  assert.deepEqual(closed, ['second', 'first']);
  assert.deepEqual(result.released, [second, first]);
  assert.deepEqual(result.pending, []);
  assert.equal(result.status, 'settled');
  assert.throws(() => scope.register(owner, () => {}), /开始清理/);
  const disposed = await scope.dispose({ deadlineMonoMs: 100 });
  assert.deepEqual(disposed.released, [other]);
  assert.deepEqual(closed, ['second', 'first', 'other']);
  assert.equal(clock.pendingCount, 0);
});

test('相同关闭函数允许不同资源，明确 identity 跨所有者也只能登记一次', async () => {
  const { scope } = fixture();
  const owner = {}; const identityA = {}; const identityB = {};
  /** @type {object[]} */
  const resources = [];
  /** @param {object} resource */
  const disposeResource = resource => { resources.push(resource); };
  const refA = scope.register(owner, disposeResource, identityA);
  const refB = scope.register(owner, disposeResource, identityB);
  assert.throws(() => scope.register({}, disposeResource, identityA), /重复登记/);
  const result = await scope.dispose({ deadlineMonoMs: 100 });
  assert.deepEqual(resources, [identityB, identityA]);
  assert.deepEqual(result.released, [refB, refA]);
  assert.notEqual(refA, identityA);
  assert.equal(Object.isFrozen(refA), true);
  assert.equal(Object.isFrozen(identityA), false);
});

test('重复 settle/dispose 返回原 Promise、原期限与稳定不可变结果', async () => {
  const { clock, scope } = fixture(); const owner = {};
  let calls = 0;
  scope.register(owner, () => { calls++; });
  const promise = scope.settle(owner, { deadlineMonoMs: 10 });
  assert.equal(scope.settle(owner, { deadlineMonoMs: 1000 }), promise);
  assert.equal(scope.settle(owner), promise);
  const result = await promise;
  assert.equal(await scope.settle(owner), result);
  assert.equal(calls, 1);
  assert.equal(Object.isFrozen(result), true);
  assert.equal(Object.isFrozen(result.released), true);
  assert.equal(Object.isFrozen(result.pending), true);
  assert.equal(Object.isFrozen(result.issues), true);
  const disposed = scope.dispose({ deadlineMonoMs: 20 });
  assert.equal(scope.dispose({ deadlineMonoMs: 1000 }), disposed);
  assert.equal(scope.dispose(), disposed);
  await disposed;
  assert.equal(clock.pendingCount, 0);
  assert.throws(() => scope.register({}, () => {}), /开始关闭/);
});

test('关闭函数同步抛错及异步拒绝后仍释放其余资源，诊断消费者失败不影响收尾', async () => {
  const clock = new FakeClock(); const owner = {};
  const failure = new Error('内部诊断字符串');
  /** @type {unknown[]} */
  const observed = [];
  /** @type {string[]} */
  const closed = [];
  const scope = createResourceScope({ clock, onIssue: (_issue, error) => {
    observed.push(error);
    if (observed.length === 1) throw new Error('接收器失败');
    return Promise.reject(new Error('接收器失败'));
  } });
  const base = scope.register(owner, () => { closed.push('base'); });
  const syncFailure = scope.register(owner, () => { closed.push('sync'); throw failure; });
  const asyncFailure = scope.register(owner, () => { closed.push('async'); return Promise.reject(failure); });
  const top = scope.register(owner, () => { closed.push('top'); });
  const result = await scope.dispose({ deadlineMonoMs: 100 });
  assert.deepEqual(closed, ['top', 'async', 'sync', 'base']);
  assert.equal(result.status, 'settled');
  assert.deepEqual(result.released, [top, base]);
  assert.deepEqual(result.pending, [asyncFailure, syncFailure]);
  assert.deepEqual(result.issues.map(issue => issue.code), ['releaseFailed', 'releaseFailed']);
  assert.equal(result.issues.every(Object.isFrozen), true);
  assert.deepEqual(observed, [failure, failure]);
  assert.equal(JSON.stringify(result).includes('内部诊断字符串'), false);
  await scope.dispose();
  await flush();
  assert.equal(closed.length, 4);
  assert.equal(clock.pendingCount, 0);
});

test('挂起的高层资源到期后不再启动底层关闭，迟到成功不改变终态', async () => {
  const { clock, scope } = fixture(); const owner = {}; const waiting = deferred();
  let baseCalls = 0; let topCalls = 0;
  const base = scope.register(owner, () => { baseCalls++; });
  const top = scope.register(owner, () => { topCalls++; return waiting.promise; });
  const promise = scope.settle(owner, { deadlineMonoMs: 10 });
  clock.advanceTo(10);
  const result = await promise;
  assert.equal(result.status, 'timeout');
  assert.deepEqual(result.issues.map(issue => issue.code), ['deadlineExpired']);
  assert.deepEqual(result.pending, [top, base]);
  assert.deepEqual(result.released, []);
  assert.equal(baseCalls, 0); assert.equal(topCalls, 1);
  assert.equal(scope.settle(owner, { deadlineMonoMs: 1000 }), promise);
  waiting.resolve();
  await flush();
  assert.equal(await promise, result);
  assert.deepEqual(result.pending, [top, base]);
  assert.equal(baseCalls, 0);
  assert.equal(clock.pendingCount, 0);
});

test('取消有界返回，迟到拒绝被消费且不重开清理', async () => {
  const { clock, scope } = fixture(); const waiting = deferred(); const controller = new AbortController();
  let calls = 0;
  scope.register({}, () => { calls++; return waiting.promise; });
  const promise = scope.dispose({ deadlineMonoMs: 100, signal: controller.signal });
  controller.abort();
  const result = await promise;
  assert.equal(result.status, 'timeout');
  assert.deepEqual(result.issues.map(issue => issue.code), ['aborted']);
  waiting.reject(new Error('迟到关闭失败'));
  await flush();
  assert.equal(await scope.dispose({ deadlineMonoMs: 1000 }), result);
  assert.equal(calls, 1);
  assert.equal(clock.pendingCount, 0);
});

test('已到期和已取消的首轮不启动关闭，终结回调重入得到同一 Promise', async () => {
  const clock = new FakeClock(10); const owner = {};
  /** @type {Promise<import('../src/sessions/resourceScope.js').ScopeResult>|undefined} */
  let nested;
  const scope = createResourceScope({ clock, onIssue: () => { nested = scope.settle(owner); } });
  let calls = 0;
  scope.register(owner, () => { calls++; });
  const promise = scope.settle(owner, { deadlineMonoMs: 10 });
  assert.equal(nested, promise);
  assert.equal((await promise).status, 'timeout');
  assert.equal(calls, 0);
  const other = fixture(); const controller = new AbortController(); controller.abort();
  other.scope.register({}, () => { calls++; });
  const disposed = await other.scope.dispose({ deadlineMonoMs: 10, signal: controller.signal });
  assert.deepEqual(disposed.issues.map(issue => issue.code), ['aborted']);
  assert.equal(calls, 0);
  assert.equal(other.clock.pendingCount, 0);
});

test('延迟期限回调按实际时刻检查，期限之后的完成仍为 pending', async () => {
  const { clock, scope } = fixture(); const waiting = deferred();
  let baseCalls = 0;
  const base = scope.register({}, () => { baseCalls++; });
  const top = scope.register({}, () => waiting.promise);
  const promise = scope.dispose({ deadlineMonoMs: 10 });
  clock.advanceTo(20, { deferCallbacks: true });
  waiting.resolve();
  const result = await promise;
  assert.equal(result.status, 'timeout');
  assert.deepEqual(result.pending, [top, base]);
  assert.deepEqual(result.released, []);
  assert.equal(baseCalls, 0);
  clock.flush();
  assert.equal(clock.pendingCount, 0);
  assert.equal(await promise, result);
});

test('全域 dispose 接管已开始的 owner 清理，跨所有者维持全域 LIFO', async () => {
  const { clock, scope } = fixture(); const ownerA = {}; const ownerB = {};
  const topWaiting = deferred(); const middleWaiting = deferred();
  /** @type {string[]} */
  const closed = [];
  const base = scope.register(ownerA, () => { closed.push('base'); });
  const middle = scope.register(ownerB, () => { closed.push('middle'); return middleWaiting.promise; });
  const top = scope.register(ownerA, () => { closed.push('top'); return topWaiting.promise; });
  const ownerPromise = scope.settle(ownerA, { deadlineMonoMs: 100 });
  const scopePromise = scope.dispose({ deadlineMonoMs: 100 });
  assert.deepEqual(closed, ['top']);
  topWaiting.resolve(); await flush();
  assert.deepEqual(closed, ['top', 'middle']);
  middleWaiting.resolve();
  const [ownerResult, scopeResult] = await Promise.all([ownerPromise, scopePromise]);
  assert.deepEqual(closed, ['top', 'middle', 'base']);
  assert.deepEqual(ownerResult.released, [top, base]);
  assert.deepEqual(scopeResult.released, [top, middle, base]);
  assert.equal(clock.pendingCount, 0);
});

test('后来的 dispose 不能延长先开始的 owner 期限', async () => {
  const { clock, scope } = fixture(); const owner = {}; const waiting = deferred();
  let baseCalls = 0;
  scope.register(owner, () => { baseCalls++; });
  scope.register(owner, () => waiting.promise);
  const ownerPromise = scope.settle(owner, { deadlineMonoMs: 10 });
  const scopePromise = scope.dispose({ deadlineMonoMs: 100 });
  clock.advanceTo(10);
  const [ownerResult, scopeResult] = await Promise.all([ownerPromise, scopePromise]);
  assert.equal(ownerResult.status, 'timeout');
  assert.equal(scopeResult.status, 'timeout');
  assert.equal(baseCalls, 0);
  assert.equal(scope.dispose({ deadlineMonoMs: 1000 }), scopePromise);
  waiting.resolve(); await flush();
  assert.equal(baseCalls, 0);
  assert.equal(clock.pendingCount, 0);
});

test('独立所有者可并行清理，清理器重入不会重复关闭', async () => {
  const { scope } = fixture(); const waiting = deferred(); const ownerA = {}; const ownerB = {};
  /** @type {Promise<import('../src/sessions/resourceScope.js').ScopeResult>|undefined} */
  let nested;
  let calls = 0;
  scope.register(ownerA, () => waiting.promise);
  scope.register(ownerB, () => { calls++; nested = scope.settle(ownerB); });
  const pending = scope.settle(ownerA, { deadlineMonoMs: 100 });
  const other = scope.settle(ownerB, { deadlineMonoMs: 100 });
  assert.equal(nested, other);
  assert.equal((await other).status, 'settled');
  assert.equal(calls, 1);
  waiting.resolve();
  assert.equal((await pending).status, 'settled');
});

test('资源身份和首次期限须有效，两个 scope 不共享登记或关闭状态', async () => {
  const first = fixture(); const second = fixture(); const owner = {}; const identity = {};
  assert.throws(() => first.scope.register(/** @type {object} */ (/** @type {unknown} */ ('owner')), () => {}), /对象 identity/);
  first.scope.register(owner, () => {}, identity);
  second.scope.register(owner, () => {}, identity);
  assert.throws(() => first.scope.settle(owner), /首次清理/);
  assert.throws(() => first.scope.settle(owner, { deadlineMonoMs: Infinity }), /有限/);
  assert.throws(() => first.scope.dispose(), /首次关闭/);
  assert.equal((await first.scope.dispose({ deadlineMonoMs: 100 })).released.length, 1);
  assert.equal((await second.scope.settle(owner, { deadlineMonoMs: 100 })).released.length, 1);
});
