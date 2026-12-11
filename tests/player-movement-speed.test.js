import test from 'node:test';
import assert from 'node:assert/strict';
import { createAttributeSet, createPlayerAttributes, PlayerAttributesError } from '../src/world/playerAttributes.js';

/** @typedef {ReturnType<typeof createPlayerAttributes>} Attributes */
/** @typedef {{uuid:string,amount:number,operation:number}} Modifier */

/** @param {number} value */
function bits(value) {
  const bytes = Buffer.alloc(8);
  bytes.writeDoubleBE(value);
  return bytes.toString('hex');
}

/** @param {Attributes} attributes @param {number} base @param {Modifier[]} modifiers */
function applySpeed(attributes, base, modifiers) {
  return attributes.apply({ sequence: 1, properties: [{ key: 'generic.movement_speed', value: base, modifiers }] });
}

/** @param {number} count @param {boolean} includeSprint @returns {Modifier[]} */
function clusteredModifiers(count, includeSprint) {
  const modifiers = includeSprint ? [{ uuid: 'minecraft:sprinting', amount: 0.8, operation: 2 }] : [];
  modifiers.push(
    { uuid: 'minecraft:p52', amount: 1e14, operation: 2 },
    { uuid: 'minecraft:p341', amount: -0.9999999999999999, operation: 2 },
    { uuid: 'minecraft:p342', amount: 0.2345, operation: 2 }
  );
  for (let index = modifiers.length; index < count; index++) {
    modifiers.push({ uuid: `minecraft:k${index}`, amount: 0, operation: 2 });
  }
  return modifiers;
}

test('默认移动属性临时计算本地冲刺，读取后仍保留默认来源与零输入线序', t => {
  const attributes = createPlayerAttributes();
  t.after(() => { attributes.dispose(); });
  const before = attributes.snapshot();

  assert.equal(bits(attributes.readMovementSpeed(false)), '3fb99999a0000000');
  assert.equal(bits(attributes.readMovementSpeed(true)), '3fc0a3d710f5c290');
  assert.deepEqual(attributes.snapshot(), before);
  assert.equal(attributes.read('generic.movement_speed').instantiated, false);
  assert.equal(attributes.snapshot().lastSequence, 0);
});

test('本地冲刺替换服务器同ID的任意操作，三类其他修饰仍按原顺序计算', t => {
  const attributes = createPlayerAttributes();
  t.after(() => { attributes.dispose(); });

  for (const operation of [0, 1, 2]) {
    attributes.apply({ sequence: operation + 1, properties: [{ key: 'generic.movement_speed', value: 0.2, modifiers: [
      { uuid: 'minecraft:sprinting', amount: 0.8, operation },
      { uuid: 'minecraft:flat', amount: 0.125, operation: 0 },
      { uuid: 'minecraft:base', amount: 0.5, operation: 1 },
      { uuid: 'minecraft:total', amount: 0.25, operation: 2 }
    ] }] });
    const before = attributes.snapshot();

    assert.equal(bits(attributes.readMovementSpeed(false)), '3fe3800000000000');
    assert.equal(bits(attributes.readMovementSpeed(true)), '3fe959999d800000');
    assert.deepEqual(attributes.snapshot(), before);
    assert.equal(attributes.read('generic.movement_speed').source.sequence, operation + 1);
  }
});

test('临时删除移簇及重插沿用原生哈希槽布局，25和49项扩容保留逐次double结果', t => {
  // 固定 fastutil 8.5.12 的 Object2ObjectOpenHashMap.clone/remove/put 结果。
  // p52、p341、p342 和 sprinting 的 mix(hash)&127 同为23。
  const vectors = [
    { count: 4, includeSprint: true, expected: '3f5d312a4d07b80f' },
    { count: 25, includeSprint: true, expected: '3f5d312a4d07b80e' },
    { count: 49, includeSprint: true, expected: '3f5d312a4d07b80f' },
    { count: 24, includeSprint: false, expected: '3f5d312a4d07b80e' },
    { count: 48, includeSprint: false, expected: '3f5d312a4d07b80e' }
  ];
  for (const vector of vectors) {
    const attributes = createPlayerAttributes();
    t.after(() => { attributes.dispose(); });
    applySpeed(attributes, 0.1, clusteredModifiers(vector.count, vector.includeSprint));
    const before = attributes.snapshot();

    assert.equal(bits(attributes.readMovementSpeed(false)), '3f567496adf4003f');
    assert.equal(bits(attributes.readMovementSpeed(true)), vector.expected);
    assert.equal(bits(attributes.readMovementSpeed(true)), vector.expected);
    assert.deepEqual(attributes.snapshot(), before);
  }
});

test('移除或增加冲刺后按原始base与修饰计算再夹取，服务器已夹取值保持原样', t => {
  const attributes = createPlayerAttributes();
  t.after(() => { attributes.dispose(); });
  applySpeed(attributes, 1000, [{ uuid: 'minecraft:sprinting', amount: Math.fround(0.3), operation: 2 }]);
  const before = attributes.snapshot();

  assert.equal(attributes.read('generic.movement_speed').value, 1024);
  assert.equal(attributes.readMovementSpeed(false), 1000);
  assert.equal(attributes.readMovementSpeed(true), 1024);
  assert.deepEqual(attributes.snapshot(), before);

  attributes.apply({ sequence: 2, properties: [{ key: 'generic.movement_speed', value: -1, modifiers: [] }] });
  assert.equal(attributes.readMovementSpeed(false), 0);
  assert.equal(attributes.readMovementSpeed(true), 0);
  attributes.apply({ sequence: 3, properties: [{ key: 'generic.movement_speed', value: NaN, modifiers: [] }] });
  assert.equal(attributes.readMovementSpeed(false), 0);
  assert.equal(attributes.readMovementSpeed(true), 0);
  assert.ok(Number.isNaN(attributes.read('generic.movement_speed').base));
});

test('无冲刺同ID时保留原值，分支读取不改变fork和重生属性或其他属性', t => {
  const attributes = createPlayerAttributes();
  t.after(() => { attributes.dispose(); });
  applySpeed(attributes, 0.2, [{ uuid: 'minecraft:boost', amount: 0.5, operation: 1 }]);
  const fork = attributes.fork();
  const respawned = attributes.respawn(true);
  t.after(() => { fork.dispose(); respawned.dispose(); });
  const before = attributes.snapshot();
  const forkBefore = fork.snapshot();
  const respawnBefore = respawned.snapshot();

  assert.equal(attributes.readMovementSpeed(false), attributes.read('generic.movement_speed').value);
  attributes.readMovementSpeed(true);
  fork.readMovementSpeed(true);
  respawned.readMovementSpeed(true);
  assert.deepEqual(attributes.snapshot(), before);
  assert.deepEqual(fork.snapshot(), forkBefore);
  assert.deepEqual(respawned.snapshot(), respawnBefore);
});

test('冲刺投影拒绝非布尔状态、缺少移动属性的supplier和关闭后的调用', t => {
  const attributes = createPlayerAttributes();
  const other = createAttributeSet([{ key: 'generic.armor', base: 0 }]);
  t.after(() => { attributes.dispose(); other.dispose(); });
  const before = attributes.snapshot();
  for (const value of [undefined, null, 0, 1, 'true', {}, []]) {
    assert.throws(() => attributes.readMovementSpeed(/** @type {any} */ (value)),
      error => error instanceof PlayerAttributesError && error.code === 'invalidSprintingState');
  }
  assert.deepEqual(attributes.snapshot(), before);
  assert.throws(() => other.readMovementSpeed(true),
    error => error instanceof PlayerAttributesError && error.code === 'attributeNotInSupplier');
  attributes.dispose();
  assert.throws(() => attributes.readMovementSpeed(false),
    error => error instanceof PlayerAttributesError && error.code === 'disposedAttributes');
});
