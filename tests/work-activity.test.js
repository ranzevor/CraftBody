import test from 'node:test';
import assert from 'node:assert/strict';
import { createWorkActivity } from '../src/safety/workActivity.js';
import { FakeClock } from './helpers/fakeClock.js';

/** @typedef {import('../src/contracts/kernel.js').WorkTransaction} WorkTransaction */
/** @typedef {import('../src/contracts/kernel.js').ContextValidationResult} Validity */

/** @param {()=>unknown} [onChange] */
function fixture(onChange) {
  const clock = new FakeClock();
  const movementRef = Object.freeze({});
  /** @type {object|null} */
  let currentMovement = movementRef;
  /** @type {WeakMap<object,WorkTransaction>} */
  const descriptions = new WeakMap();
  /** @type {WeakMap<object,object>} */
  const evidence = new WeakMap();
  /** @type {WeakMap<object,Validity>} */
  const validations = new WeakMap();
  /** @type {Validity} */
  let movementValidity = { valid: true };
  let movementChecks = 0;
  /** @type {()=>void} */
  let onMovementCheck = () => {};
  const service = createWorkActivity({ clock,
    describeTransaction: txnRef => descriptions.get(txnRef) ?? null,
    validateTransaction: txnRef => validations.get(txnRef) ?? { valid: false, reason: 'unissuedTransaction' },
    verifyActualEvidence: (txnRef, evidenceRef) => evidence.get(evidenceRef) === txnRef,
    getMovementRef: () => currentMovement,
    checkMovement: () => { movementChecks++; onMovementCheck(); return movementValidity; }, onChange });
  let serial = 0;
  /** @param {{kind?:'dig'|'place',hardDeadlineMonoMs?:number,contextDeadlineMonoMs?:number,evidenceRef?:object}} [options] */
  function issue({ kind = 'dig', hardDeadlineMonoMs = 10000, contextDeadlineMonoMs = 20000,
    evidenceRef = Object.freeze({}) } = {}) {
    const txnRef = Object.freeze({});
    const controller = new AbortController();
    /** @type {import('../src/contracts/kernel.js').ActionContext} */
    const context = Object.freeze({ contextRef: 'ctx:' + ++serial, sessionRef: 'session', epoch: 1,
      dimensionEpoch: 1, executionGeneration: 1, operationRef: 'op:' + serial, parentContextRef: null,
      authorizationScope: Object.freeze({ botRef: 'bot', permissions: Object.freeze(['dig', 'place']) }),
      signal: controller.signal, clock, deadlineMonoMs: contextDeadlineMonoMs, operationDeadlineMonoMs: contextDeadlineMonoMs });
    descriptions.set(txnRef, Object.freeze({ txnRef, kind, context, lease: Object.freeze({}), targetRef: 'block:' + serial,
      targetRevision: 1, acceptedMonoMs: clock.nowMonoMs(), hardDeadlineMonoMs }));
    evidence.set(evidenceRef, txnRef);
    validations.set(txnRef, { valid: true });
    return { txnRef, evidenceRef, controller, context };
  }
  return { clock, movementRef, read: service.readPort, write: service.writePort, issue,
    get movementChecks() { return movementChecks; },
    evidenceFor:/** @param {object} txn */txn=>{const sample=Object.freeze({});evidence.set(sample,txn);return sample;},
    revokeEvidence: /** @param {object} evidenceRef */ evidenceRef => evidence.delete(evidenceRef),
    setValidity: /** @param {object} txnRef @param {Validity} validity */ (txnRef, validity) => validations.set(txnRef, validity),
    updateDescription: /** @param {object} txnRef @param {Partial<WorkTransaction>} change */ (txnRef, change) => {
      const previous = descriptions.get(txnRef);
      if (!previous) throw new Error('夹具事务不存在。');
      descriptions.set(txnRef, Object.freeze({ ...previous, ...change }));
    },
    setMovement: /** @param {object|null} ref */ ref => { currentMovement = ref; },
    failMovement: /** @param {string} reason */ reason => { movementValidity = { valid: false, reason }; },
    onMovementCheck: /** @param {()=>void} callback */ callback => { onMovementCheck = callback; },
  };
}

/** @param {readonly {startMonoMs:number,endMonoMs:number}[]} intervals */
function duration(intervals) { return intervals.reduce((sum, interval) => sum + interval.endMonoMs - interval.startMonoMs, 0); }

const flush = async () => { await new Promise(resolve => setImmediate(resolve)); };

test('暂停的挖掘只凭同一事务的新观察续记；旧证据、目标变化、失效和期限均不能重新开启',()=>{
  for(const reason of ['ended','invalidated','target','expired','valid']){
    const f=fixture(),work=f.issue({hardDeadlineMonoMs:500});
    assert.ok(f.write.beginActualWork(work.txnRef,work.evidenceRef).accepted);
    f.clock.advanceTo(100);assert.equal(f.write.pauseActualWork(work.txnRef),true);
    const next=f.evidenceFor(work.txnRef);
    assert.equal(f.write.beginActualWork(work.txnRef,next).accepted,false);
    assert.equal(f.write.resumeActualWork(work.txnRef,work.evidenceRef).accepted,false);
    if(reason==='ended')f.write.endActualWork(work.txnRef);
    if(reason==='invalidated')f.write.invalidate();
    if(reason==='target')f.updateDescription(work.txnRef,{targetRevision:2});
    f.clock.advanceTo(reason==='expired'?500:300);
    assert.equal(f.write.resumeActualWork(work.txnRef,next).accepted,reason==='valid',reason);
    f.clock.advanceTo(500);
    assert.deepEqual(f.read.activeIntervals(f.movementRef),reason==='valid'?[{startMonoMs:0,endMonoMs:100},{startMonoMs:300,endMonoMs:500}]:[{startMonoMs:0,endMonoMs:100}]);
  }
});

test('同一挖掘多次暂停后，每次续记仍需未使用过的真实观察',()=>{
  const f=fixture(),work=f.issue(),second=f.evidenceFor(work.txnRef),third=f.evidenceFor(work.txnRef);
  assert.ok(f.write.beginActualWork(work.txnRef,work.evidenceRef).accepted);
  f.clock.advanceTo(50);assert.ok(f.write.pauseActualWork(work.txnRef));
  f.clock.advanceTo(75);assert.ok(f.write.resumeActualWork(work.txnRef,second).accepted);
  f.clock.advanceTo(100);assert.ok(f.write.pauseActualWork(work.txnRef));
  f.clock.advanceTo(150);
  assert.equal(f.write.resumeActualWork(work.txnRef,work.evidenceRef).accepted,false);
  assert.equal(f.write.resumeActualWork(work.txnRef,second).accepted,false);
  f.clock.advanceTo(180);assert.ok(f.write.resumeActualWork(work.txnRef,third).accepted);
  f.clock.advanceTo(200);f.write.endActualWork(work.txnRef);
  assert.deepEqual(f.read.activeIntervals(f.movementRef),[{startMonoMs:0,endMonoMs:50},{startMonoMs:75,endMonoMs:100},{startMonoMs:180,endMonoMs:200}]);
});

test('K14 只从可信实际证据与当前时刻开始，不把接受时刻或证据时间倒填为工作时间', () => {
  const f = fixture(); const work = f.issue({ evidenceRef: Object.freeze({ actualStartedMonoMs: 0 }) });
  f.clock.advanceTo(1000);
  assert.deepEqual(f.write.beginActualWork(work.txnRef, work.evidenceRef), { accepted: true });
  assert.deepEqual(f.read.activeIntervals(f.movementRef), []);
  assert.deepEqual(f.read.currentActivity(f.movementRef), { active: true, hardDeadlineMonoMs: 10000 });
  f.clock.advanceTo(1500);
  const snapshot = f.read.activeIntervals(f.movementRef);
  assert.deepEqual(snapshot, [{ startMonoMs: 1000, endMonoMs: 1500 }]);
  assert.equal(Object.isFrozen(snapshot), true); assert.equal(Object.isFrozen(snapshot[0]), true);
  f.clock.advanceTo(2000); f.write.endActualWork(work.txnRef);
  assert.deepEqual(f.read.activeIntervals(f.movementRef), [{ startMonoMs: 1000, endMonoMs: 2000 }]);
  assert.deepEqual(snapshot, [{ startMonoMs: 1000, endMonoMs: 1500 }]);
  assert.deepEqual(f.read.currentActivity(f.movementRef), { active: false, hardDeadlineMonoMs: null });
  assert.equal(f.clock.pendingCount, 0);
});

test('按采样上界读取只裁剪返回区间，不改写历史、填补暂停或预支未来作业', () => {
  const f = fixture(), work = f.issue();
  const read = (/** @type {number} */ at) => f.read.activeIntervals(f.movementRef, at);
  assert.deepEqual(read(0), []);
  f.clock.advanceTo(1000);
  assert.ok(f.write.beginActualWork(work.txnRef, work.evidenceRef).accepted);
  f.clock.advanceTo(1250);
  assert.ok(f.write.pauseActualWork(work.txnRef));
  f.clock.advanceTo(1500);
  assert.ok(f.write.resumeActualWork(work.txnRef, f.evidenceFor(work.txnRef)).accepted);
  f.clock.advanceTo(2000);
  const first = { startMonoMs: 1000, endMonoMs: 1250 };
  assert.deepEqual(read(1000), []);
  assert.deepEqual(read(1100.012), [{ startMonoMs: 1000, endMonoMs: 1100.012 }]);
  assert.deepEqual(read(1500), [first]);
  const partial = read(1700.012);
  assert.deepEqual(partial, [first, { startMonoMs: 1500, endMonoMs: 1700.012 }]);
  assert.deepEqual(read(3000), [first, { startMonoMs: 1500, endMonoMs: 2000 }]);
  assert.deepEqual(f.read.activeIntervals({}, 1800), []);
  for (const invalid of [NaN, Infinity, -1]) assert.throws(() => read(invalid), RangeError);
  f.clock.advanceTo(2200);
  work.controller.abort();
  assert.deepEqual(read(1700.012), partial);
  assert.deepEqual(f.read.activeIntervals(f.movementRef), [first, { startMonoMs: 1500, endMonoMs: 2200 }]);
  assert.equal(f.read.currentActivity(f.movementRef).active, false);
  assert.equal(f.clock.pendingCount, 0);
});

test('回读较早采样时仍按当前事务资格、证据和期限结束活动', () => {
  for (const reason of ['deadline', 'parent', 'lease', 'evidence']) {
    const f = fixture(), work = f.issue({ hardDeadlineMonoMs: reason === 'deadline' ? 1500 : 3000,
      contextDeadlineMonoMs: reason === 'parent' ? 1500 : 5000 });
    f.clock.advanceTo(1000);
    assert.ok(f.write.beginActualWork(work.txnRef, work.evidenceRef).accepted);
    f.clock.advanceTo(1600, { deferCallbacks: true });
    if (reason === 'lease') f.setValidity(work.txnRef, { valid: false, reason: 'leaseExpired' });
    if (reason === 'evidence') f.revokeEvidence(work.evidenceRef);
    assert.deepEqual(f.read.activeIntervals(f.movementRef, 1400), [{ startMonoMs: 1000, endMonoMs: 1400 }]);
    assert.equal(f.clock.pendingCount, 0);
    assert.deepEqual(f.read.currentActivity(f.movementRef), { active: false, hardDeadlineMonoMs: null });
    assert.deepEqual(f.read.activeIntervals(f.movementRef), [{ startMonoMs: 1000,
      endMonoMs: reason === 'deadline' || reason === 'parent' ? 1500 : 1600 }]);
  }
});

test('K15 请求、digging 标志、伪造事务和克隆证据不产生豁免', () => {
  const f = fixture(); const work = f.issue();
  assert.equal(f.write.beginActualWork({}, work.evidenceRef).accepted, false);
  assert.equal(f.write.beginActualWork(work.txnRef, { digging: true }).accepted, false);
  assert.equal(f.write.beginActualWork(work.txnRef, { ...work.evidenceRef }).accepted, false);
  assert.deepEqual(f.read.activeIntervals(f.movementRef), []);
  assert.equal(f.movementChecks, 0);
  assert.deepEqual(f.write.beginActualWork(work.txnRef, work.evidenceRef), { accepted: true });
  f.write.dispose();
});

test('K15 未知、空气目标、工具、视线和租约不合法时拒绝，保留具体原因', () => {
  for (const reason of ['unknownTarget', 'airTarget', 'toolUnavailable', 'lineOfSightBlocked', 'leaseExpired']) {
    const f = fixture(); const work = f.issue();
    f.setValidity(work.txnRef, { valid: false, reason });
    assert.deepEqual(f.write.beginActualWork(work.txnRef, work.evidenceRef), { accepted: false, reason });
    assert.equal(f.read.currentActivity(f.movementRef).active, false);
    assert.equal(f.clock.pendingCount, 0);
  }
});

test('K15 已满而不合格的移动窗口不能被新作业豁免，无运动周期也不创建豁免', () => {
  const f = fixture(); const work = f.issue();
  f.clock.advanceTo(3000); f.failMovement('insufficientDisplacement');
  assert.deepEqual(f.write.beginActualWork(work.txnRef, work.evidenceRef), { accepted: false, reason: 'insufficientDisplacement' });
  assert.deepEqual(f.read.activeIntervals(f.movementRef), []);
  const standalone = fixture(); const dig = standalone.issue(); standalone.setMovement(null);
  assert.deepEqual(standalone.write.beginActualWork(dig.txnRef, dig.evidenceRef), { accepted: false, reason: 'noMovement' });
  assert.equal(standalone.movementChecks, 0);
});

test('K15 重复事务不重建区间，重叠作业按并集计时，结束后确认等待不扣时间', () => {
  const f = fixture(); const first = f.issue(); const second = f.issue({ kind: 'place' });
  f.clock.advanceTo(1000); f.write.beginActualWork(first.txnRef, first.evidenceRef);
  assert.equal(f.write.beginActualWork(first.txnRef, first.evidenceRef).accepted, false);
  f.clock.advanceTo(1500); f.write.beginActualWork(second.txnRef, second.evidenceRef);
  f.clock.advanceTo(2000); f.write.endActualWork(first.txnRef, 'actualEnded');
  f.clock.advanceTo(2600); f.write.endActualWork(second.txnRef, 'awaitingConfirmation');
  assert.deepEqual(f.read.activeIntervals(f.movementRef), [{ startMonoMs: 1000, endMonoMs: 2600 }]);
  assert.equal(duration(f.read.activeIntervals(f.movementRef)), 1600);
  f.clock.advanceTo(5000);
  assert.equal(duration(f.read.activeIntervals(f.movementRef)), 1600);
  assert.deepEqual(f.write.beginActualWork(first.txnRef, first.evidenceRef), { accepted: false, reason: 'duplicateTransaction' });
  assert.equal(f.read.currentActivity(f.movementRef).active, false);
});

test('取消信号同步结束真实作业，移除计时器且不复活', () => {
  const f = fixture(); const work = f.issue();
  f.clock.advanceTo(1000); f.write.beginActualWork(work.txnRef, work.evidenceRef);
  f.clock.advanceTo(1500); work.controller.abort();
  assert.equal(f.read.currentActivity(f.movementRef).active, false);
  assert.deepEqual(f.read.activeIntervals(f.movementRef), [{ startMonoMs: 1000, endMonoMs: 1500 }]);
  assert.equal(f.clock.pendingCount, 0);
  f.clock.advanceTo(5000); work.controller.abort();
  assert.equal(duration(f.read.activeIntervals(f.movementRef)), 500);
  assert.equal(f.write.endActualWork(work.txnRef).ended, false);
});

test('硬期限主动截断，当前期限取仍在工作的最早边界，结束在 now 的历史不算当前工作', () => {
  const f = fixture(); const first = f.issue({ hardDeadlineMonoMs: 1500 });
  const second = f.issue({ kind: 'place', hardDeadlineMonoMs: 2000 });
  f.clock.advanceTo(1000); f.write.beginActualWork(first.txnRef, first.evidenceRef);
  f.write.beginActualWork(second.txnRef, second.evidenceRef);
  assert.equal(f.read.currentActivity(f.movementRef).hardDeadlineMonoMs, 1500);
  f.clock.advanceTo(1500);
  assert.deepEqual(f.read.currentActivity(f.movementRef), { active: true, hardDeadlineMonoMs: 2000 });
  f.clock.advanceTo(2000);
  assert.deepEqual(f.read.currentActivity(f.movementRef), { active: false, hardDeadlineMonoMs: null });
  assert.deepEqual(f.read.activeIntervals(f.movementRef), [{ startMonoMs: 1000, endMonoMs: 2000 }]);
  assert.equal(f.clock.pendingCount, 0);
});

test('延迟期限回调不能把延迟部分计为豁免，父动作期限也形成硬上限', () => {
  const f = fixture(); const work = f.issue({ hardDeadlineMonoMs: 5000, contextDeadlineMonoMs: 1500 });
  f.clock.advanceTo(1000); f.write.beginActualWork(work.txnRef, work.evidenceRef);
  f.clock.advanceTo(2000, { deferCallbacks: true });
  assert.deepEqual(f.read.currentActivity(f.movementRef), { active: false, hardDeadlineMonoMs: null });
  assert.deepEqual(f.read.activeIntervals(f.movementRef), [{ startMonoMs: 1000, endMonoMs: 1500 }]);
  f.clock.flush(); assert.equal(f.clock.pendingCount, 0);
});

test('目标或租约失效经 refresh 即结束，签发描述修订变化也不能延长作业', () => {
  const f = fixture(); const work = f.issue();
  f.clock.advanceTo(1000); f.write.beginActualWork(work.txnRef, work.evidenceRef);
  f.clock.advanceTo(1500); f.setValidity(work.txnRef, { valid: false, reason: 'targetChanged' });
  assert.equal(f.write.refresh(), true);
  assert.equal(f.write.refresh(), false);
  f.clock.advanceTo(3000); assert.equal(duration(f.read.activeIntervals(f.movementRef)), 500);
  const changed = f.issue({ kind: 'place' }); f.write.beginActualWork(changed.txnRef, changed.evidenceRef);
  f.clock.advanceTo(3100); f.updateDescription(changed.txnRef, { hardDeadlineMonoMs: 15000 });
  assert.equal(f.write.refresh(), true);
  assert.equal(f.read.currentActivity(f.movementRef).active, false);
  assert.equal(f.clock.pendingCount, 0);
});

test('读端再次核验并保留首次发现的结束时刻，静默核验不递归触发 onChange', () => {
  let changes = 0; const f = fixture(() => { changes++; }); const work = f.issue();
  f.clock.advanceTo(1000); f.write.beginActualWork(work.txnRef, work.evidenceRef);
  assert.equal(changes, 1);
  f.clock.advanceTo(1500); f.setValidity(work.txnRef, { valid: false, reason: 'leaseRevoked' });
  assert.equal(f.read.currentActivity(f.movementRef).active, false);
  f.clock.advanceTo(2000);
  assert.deepEqual(f.read.activeIntervals(f.movementRef), [{ startMonoMs: 1000, endMonoMs: 1500 }]);
  assert.equal(changes, 1);
  assert.equal(f.clock.pendingCount, 0);
});

test('K14 真实挖掘仅扣1000毫秒，目标提前失效只扣500毫秒', () => {
  const full = fixture(); const work = full.issue();
  full.clock.advanceTo(1000); full.write.beginActualWork(work.txnRef, work.evidenceRef);
  full.clock.advanceTo(2000); full.write.endActualWork(work.txnRef);
  full.clock.advanceTo(3999); assert.equal(full.clock.nowMonoMs() - duration(full.read.activeIntervals(full.movementRef)), 2999);
  full.clock.advanceTo(4000); assert.equal(full.clock.nowMonoMs() - duration(full.read.activeIntervals(full.movementRef)), 3000);
  const changed = fixture(); const digging = changed.issue();
  changed.clock.advanceTo(1000); changed.write.beginActualWork(digging.txnRef, digging.evidenceRef);
  changed.clock.advanceTo(1500); changed.setValidity(digging.txnRef, { valid: false, reason: 'airTarget' }); changed.write.refresh();
  changed.clock.advanceTo(3500); assert.equal(changed.clock.nowMonoMs() - duration(changed.read.activeIntervals(changed.movementRef)), 3000);
});

test('最终核验拒绝检查期间已过期的事务，未来接受时刻和已取消事务也不能开始', () => {
  const f = fixture(); const work = f.issue({ hardDeadlineMonoMs: 10 });
  f.onMovementCheck(() => { f.clock.advanceTo(10, { deferCallbacks: true }); });
  assert.equal(f.write.beginActualWork(work.txnRef, work.evidenceRef).accepted, false);
  assert.equal(f.read.currentActivity(f.movementRef).active, false);
  const future = fixture(); const upcoming = future.issue(); future.updateDescription(upcoming.txnRef, { acceptedMonoMs: 100 });
  assert.equal(future.write.beginActualWork(upcoming.txnRef, upcoming.evidenceRef).accepted, false);
  const cancelled = future.issue(); cancelled.controller.abort();
  assert.equal(future.write.beginActualWork(cancelled.txnRef, cancelled.evidenceRef).accepted, false);
  assert.equal(future.clock.pendingCount, 0);
});

test('失效和 dispose 关闭全部当前作业，重复关闭幂等且实例不串线', () => {
  const f = fixture(); const first = f.issue(); const second = f.issue();
  f.clock.advanceTo(1000); f.write.beginActualWork(first.txnRef, first.evidenceRef); f.write.beginActualWork(second.txnRef, second.evidenceRef);
  f.clock.advanceTo(1500); assert.equal(f.write.invalidate('dimensionChanged').changed, true);
  assert.equal(f.write.invalidate().changed, false);
  assert.equal(f.clock.pendingCount, 0);
  const other = fixture(); assert.deepEqual(other.read.activeIntervals(f.movementRef), []);
  assert.equal(other.write.beginActualWork(first.txnRef, first.evidenceRef).accepted, false);
  const next = f.issue(); f.write.beginActualWork(next.txnRef, next.evidenceRef);
  f.clock.advanceTo(2000); f.write.dispose(); f.write.dispose();
  assert.deepEqual(f.write.beginActualWork(f.issue().txnRef, {}), { accepted: false, reason: 'disposed' });
  assert.equal(f.read.currentActivity(f.movementRef).active, false);
  assert.equal(f.clock.pendingCount, 0);
});

test('onChange 的同步异常和异步拒绝不阻止结束，回调可读取冻结区间', async () => {
  let calls = 0;
  const f = fixture(() => {
    calls++;
    const intervals = f.read.activeIntervals(f.movementRef); assert.equal(Object.isFrozen(intervals), true);
    if (calls === 1) throw new Error('消费者失败');
    return Promise.reject(new Error('异步消费者失败'));
  });
  const work = f.issue(); f.clock.advanceTo(1000);
  assert.equal(f.write.beginActualWork(work.txnRef, work.evidenceRef).accepted, true);
  f.clock.advanceTo(1500); assert.equal(f.write.endActualWork(work.txnRef).ended, true);
  await flush();
  assert.equal(calls, 2); assert.equal(f.clock.pendingCount, 0);
  assert.equal(duration(f.read.activeIntervals(f.movementRef)), 500);
});

test('同步 onChange 重入 begin 不重复签发，重入 end 已能观察到登记完成', () => {
  /** @type {{txnRef:object,evidenceRef:object}|null} */
  let work = null; let nestedAccepted = true;
  const f = fixture(() => {
    if (!work) return;
    nestedAccepted = f.write.beginActualWork(work.txnRef, work.evidenceRef).accepted;
    f.write.endActualWork(work.txnRef);
  });
  work = f.issue();
  assert.equal(f.write.beginActualWork(work.txnRef, work.evidenceRef).accepted, true);
  assert.equal(nestedAccepted, false);
  assert.equal(f.read.currentActivity(f.movementRef).active, false);
  assert.equal(f.clock.pendingCount, 0);
});

test('真实工作证据撤销后停止豁免，不把等待确认当作继续工作', () => {
  const f = fixture(); const work = f.issue({ kind: 'place' });
  f.clock.advanceTo(1000); f.write.beginActualWork(work.txnRef, work.evidenceRef);
  f.clock.advanceTo(1200); f.revokeEvidence(work.evidenceRef);
  assert.equal(f.write.refresh(), true);
  f.clock.advanceTo(5000);
  assert.deepEqual(f.read.activeIntervals(f.movementRef), [{ startMonoMs: 1000, endMonoMs: 1200 }]);
  assert.equal(f.read.currentActivity(f.movementRef).active, false);
  assert.equal(f.clock.pendingCount, 0);
});
