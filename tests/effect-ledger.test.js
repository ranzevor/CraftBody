import test from 'node:test';
import assert from 'node:assert/strict';
import { createEffectLedger } from '../src/sessions/effectLedger.js';

/** @typedef {import('../src/sessions/effectLedger.js').EffectRef} EffectRef */
/** @typedef {import('../src/sessions/effectLedger.js').EffectChange} EffectChange */
/** @typedef {import('../src/sessions/effectLedger.js').EffectDescription} EffectDescription */
/** @typedef {import('../src/sessions/sendGuard.js').EffectKind} EffectKind */

function fixture() {
  /** @type {WeakMap<object,{effectRef:EffectRef,change:EffectChange}>} */
  const evidence = new WeakMap();
  const calls = { count: 0 };
  const ledger = createEffectLedger({ sessionRef: 'session', verifyEvidence: (effectRef, evidenceRef) => { calls.count++; const proof = evidence.get(evidenceRef); return proof?.effectRef === effectRef ? proof.change : null; } });
  /** @param {EffectRef} effectRef @param {EffectChange} change */
  function issueEvidence(effectRef, change) { const token = Object.freeze({}); evidence.set(token, { effectRef, change }); return token; }
  return { ledger, issueEvidence, calls };
}

test('提交接受和潜在已发都不直接确认服务端变化或目标完成', () => {
  const f = fixture();
  const accepted = f.ledger.trustedPort.register('operation', { kind: 'dig', targetRef: 'block' }, 'accepted');
  const uncertain = f.ledger.trustedPort.register('operation', { kind: 'window', targetRef: 'window' }, 'uncertain');
  const observed = f.ledger.readPort.inspect('operation');
  assert.deepEqual(observed.effects.map(effect => effect.submission), ['accepted', 'uncertain']);
  assert.ok(observed.effects.every(effect => effect.confirmedChanges.length === 0));
  const result = f.ledger.readPort.settle('operation');
  assert.equal(result.confirmedChanges.length, 0);
  assert.deepEqual(result.unknownEffects.map(effect => effect.effectRef), [accepted, uncertain]);
  assert.deepEqual(Object.keys(result), ['operationRef', 'confirmedChanges', 'unknownEffects']);
});

test('证据与效果的实例身份核验，其他会话或复制的引用不能确认', () => {
  const f = fixture();
  const other = fixture();
  const effect = f.ledger.trustedPort.register('operation', { kind: 'place', targetRef: 'block' }, 'accepted');
  const foreign = other.ledger.trustedPort.register('operation', { kind: 'place', targetRef: 'block' }, 'accepted');
  const proof = f.issueEvidence(effect, { objectRef: 'block', stateRevision: 2 });
  assert.equal(other.ledger.trustedPort.confirm(effect, proof).status, 'rejected');
  assert.equal(f.ledger.trustedPort.confirm(foreign, proof).status, 'rejected');
  assert.equal(f.ledger.trustedPort.confirm({ ...effect }, proof).status, 'rejected');
  assert.equal(f.calls.count, 0);
  assert.equal(f.ledger.trustedPort.confirm(effect, { ...proof }).status, 'rejected');
  assert.equal(f.ledger.trustedPort.confirm(effect, proof).status, 'confirmed');
  assert.equal(f.ledger.readPort.settle('operation').confirmedChanges.length, 1);
  assert.equal(other.ledger.readPort.settle('operation').confirmedChanges.length, 0);
});

test('重复证据稳定，重复事实去重，事实值复制而非引用可变核验对象', () => {
  const f = fixture();
  const effect = f.ledger.trustedPort.register('operation', { kind: 'equipment', targetRef: 'hand' }, 'accepted');
  const change = { objectRef: 'hand', stateRevision: 4 };
  const proof = f.issueEvidence(effect, change);
  const first = f.ledger.trustedPort.confirm(effect, proof);
  change.stateRevision = 999;
  assert.equal(f.ledger.trustedPort.confirm(effect, proof), first);
  assert.equal(f.calls.count, 1);
  f.ledger.trustedPort.confirm(effect, f.issueEvidence(effect, { objectRef: 'hand', stateRevision: 4 }));
  const result = f.ledger.readPort.settle('operation');
  assert.equal(result.confirmedChanges.length, 1);
  assert.deepEqual(result.confirmedChanges[0].change, { objectRef: 'hand', stateRevision: 4 });
  assert.ok(Object.isFrozen(result.confirmedChanges[0].change));
});

test('取消收尾保留已确认变化与未知效果，终态深层冻结并重复稳定', () => {
  const f = fixture();
  const known = f.ledger.trustedPort.register('operation', { kind: 'dig', targetRef: 'a' }, 'accepted');
  const unknown = f.ledger.trustedPort.register('operation', { kind: 'place', targetRef: 'b' }, 'uncertain');
  f.ledger.trustedPort.confirm(known, f.issueEvidence(known, { objectRef: 'a', stateRevision: 3 }));
  const result = f.ledger.readPort.settle('operation');
  assert.equal(f.ledger.readPort.settle('operation'), result);
  assert.equal(result.confirmedChanges[0].effectRef, known);
  assert.equal(result.unknownEffects[0].effectRef, unknown);
  assert.ok(Object.isFrozen(result) && Object.isFrozen(result.confirmedChanges) && Object.isFrozen(result.unknownEffects));
  assert.ok(Object.isFrozen(result.confirmedChanges[0]) && Object.isFrozen(result.unknownEffects[0].description));
  assert.throws(() => { /** @type {any} */ (result.confirmedChanges).push({}); }, TypeError);
  assert.throws(() => f.ledger.trustedPort.register('operation', { kind: 'dig', targetRef: 'late' }, 'accepted'), /已收尾/);
});

test('迟到证据只更新原效果内部记录，不修改旧终态或新操作', () => {
  const f = fixture();
  const old = f.ledger.trustedPort.register('old', { kind: 'window', targetRef: 'old-window' }, 'uncertain');
  const terminal = f.ledger.readPort.settle('old');
  const current = f.ledger.trustedPort.register('new', { kind: 'window', targetRef: 'new-window' }, 'accepted');
  const late = f.issueEvidence(old, { objectRef: 'old-window', stateRevision: 8 });
  assert.equal(f.ledger.trustedPort.confirm(old, late).status, 'confirmed');
  assert.equal(f.ledger.trustedPort.confirm(current, late).status, 'rejected');
  assert.equal(f.ledger.readPort.inspect('old').effects[0].confirmedChanges.length, 1);
  assert.equal(f.ledger.readPort.inspect('new').effects[0].confirmedChanges.length, 0);
  assert.equal(f.ledger.readPort.settle('old'), terminal);
  assert.equal(terminal.confirmedChanges.length, 0);
  assert.equal(terminal.unknownEffects[0].effectRef, old);
  assert.equal(f.ledger.readPort.settle('new').unknownEffects[0].effectRef, current);
});

test('没有提交的操作生成空终态并保持相同实例', () => {
  const f = fixture();
  assert.deepEqual(f.ledger.readPort.inspect('empty'), { operationRef: 'empty', effects: [] });
  const result = f.ledger.readPort.settle('empty');
  assert.deepEqual(result, { operationRef: 'empty', confirmedChanges: [], unknownEffects: [] });
  assert.equal(f.ledger.readPort.settle('empty'), result);
  assert.ok(Object.isFrozen(result.confirmedChanges) && Object.isFrozen(result.unknownEffects));
});

test('效果描述仅接受有限数据字段，拒绝异常、秘密字段、访问器及额外符号', () => {
  const f = fixture();
  let accessed = false;
  const getter = { get kind() { accessed = true; return 'dig'; }, targetRef: 'a' };
  const bad = [new Error('秘密错误详情'), { kind: 'dig', targetRef: 'a', password: 'secret' }, { kind: 'dig', targetRef: 'a', [Symbol('secret')]: true }, getter, { kind: 'unknown', targetRef: null }, { kind: 'dig', targetRef: '' }, { kind: 'dig', targetRef: {} }];
  for (const description of bad) assert.throws(() => f.ledger.trustedPort.register('operation', /** @type {EffectDescription} */ (/** @type {unknown} */ (description)), 'accepted'), /有限/);
  assert.equal(accessed, false);
  assert.equal(f.ledger.readPort.inspect('operation').effects.length, 0);
});

test('确认只保留精确变化字段，拒绝无效修订、原始异常和访问器', () => {
  let accessed = false;
  const getter = { objectRef: 'a', get stateRevision() { accessed = true; return 1; } };
  const values = [undefined, new Error('秘密错误详情'), { objectRef: 'a', stateRevision: 1, token: 'secret' }, getter, { objectRef: 'a', stateRevision: -1 }, { objectRef: 'a', stateRevision: 1.5 }, { objectRef: 'a', stateRevision: NaN }, { objectRef: 'a', stateRevision: Infinity }, { objectRef: 'a', stateRevision: Number.MAX_SAFE_INTEGER + 1 }, { objectRef: '', stateRevision: 1 }, { objectRef: {}, stateRevision: 1 }];
  for (const value of values) {
    const ledger = createEffectLedger({ sessionRef: 'session', verifyEvidence: () => /** @type {EffectChange|null} */ (/** @type {unknown} */ (value)) });
    const effect = ledger.trustedPort.register('operation', { kind: 'interact', targetRef: 'a' }, 'accepted');
    assert.equal(ledger.trustedPort.confirm(effect, {}).status, 'rejected');
    assert.equal(ledger.readPort.settle('operation').confirmedChanges.length, 0);
  }
  assert.equal(accessed, false);
});

test('证据核验异常仅返回有限拒绝原因，不传播原始错误内容', () => {
  const ledger = createEffectLedger({ sessionRef: 'session', verifyEvidence: () => { throw new Error('secret stack and token'); } });
  const effect = ledger.trustedPort.register('operation', { kind: 'itemUse', targetRef: null }, 'uncertain');
  assert.deepEqual(ledger.trustedPort.confirm(effect, {}), { status: 'rejected', reason: 'verificationFailed' });
  const result = ledger.readPort.settle('operation');
  assert.equal(result.unknownEffects.length, 1);
  assert.ok(!JSON.stringify(result).includes('secret'));
});

test('异步证据结果拒绝且消费 Promise 拒绝，不生成变化事实', async () => {
  const ledger = createEffectLedger({ sessionRef: 'session', verifyEvidence: () => /** @type {EffectChange|null} */ (/** @type {unknown} */ (Promise.reject(new Error('夹具异步核验失败。')))) });
  const effect = ledger.trustedPort.register('operation', { kind: 'motion', targetRef: null }, 'accepted');
  assert.deepEqual(ledger.trustedPort.confirm(effect, {}), { status: 'rejected', reason: 'invalidEvidence' });
  await Promise.resolve(); await Promise.resolve();
  assert.equal(ledger.readPort.settle('operation').confirmedChanges.length, 0);
});

test('所有具名效果类型均可记录，提交状态及操作引用按契约检查', () => {
  const f = fixture();
  const kinds = /** @type {EffectKind[]} */ (['motion', 'view', 'dig', 'place', 'equipment', 'itemUse', 'window', 'interact', 'chat', 'wake', 'dismount']);
  for (const kind of kinds) f.ledger.trustedPort.register('operation', { kind, targetRef: null }, 'accepted');
  assert.equal(f.ledger.readPort.inspect('operation').effects.length, kinds.length);
  assert.throws(() => f.ledger.trustedPort.register('', { kind: 'motion', targetRef: null }, 'accepted'), /非空字符串/);
  assert.throws(() => f.ledger.trustedPort.register('operation', { kind: 'motion', targetRef: null }, /** @type {any} */ ('rejected')), /提交状态/);
  assert.throws(() => createEffectLedger({ sessionRef: '', verifyEvidence: () => null }), /会话引用/);
  assert.throws(() => createEffectLedger({ sessionRef: 'session', verifyEvidence: /** @type {any} */ (null) }), /核验端口/);
  assert.equal('register' in f.ledger.readPort, false);
  assert.equal('confirm' in f.ledger.readPort, false);
});

test('有限字段复制使用已检查的数据值，不执行 Proxy 字段读取', () => {
  let fieldReads = 0;
  const description = new Proxy({ kind: /** @type {EffectKind} */ ('dig'), targetRef: 'block' }, { get: () => { fieldReads++; return { token: 'secret' }; } });
  const change = new Proxy({ objectRef: 'block', stateRevision: 4 }, { get: (target, key) => { if (key === 'then') return undefined; fieldReads++; return { token: 'secret' }; } });
  const ledger = createEffectLedger({ sessionRef: 'session', verifyEvidence: () => change });
  const effect = ledger.trustedPort.register('operation', description, 'accepted');
  assert.equal(ledger.trustedPort.confirm(effect, {}).status, 'confirmed');
  const result = ledger.readPort.settle('operation');
  assert.deepEqual(result.confirmedChanges[0].description, { kind: 'dig', targetRef: 'block' });
  assert.deepEqual(result.confirmedChanges[0].change, { objectRef: 'block', stateRevision: 4 });
  assert.equal(fieldReads, 0);
  assert.ok(!JSON.stringify(result).includes('secret'));
});
