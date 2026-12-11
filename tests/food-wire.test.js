import test from 'node:test';
import assert from 'node:assert/strict';
import original from '../src/adapters/minecraft/data/protocol-1.21.1.json' with { type: 'json' };
import { minecraftProtocolData } from '../src/adapters/minecraft/protocolData.js';
import { createPacketBoundary } from '../src/adapters/minecraft/packetBoundary.js';

/** @param {number} value */
function varint(value) {
  const bytes = [];
  let unsigned = value >>> 0;
  do {
    const next = unsigned & 127;
    unsigned >>>= 7;
    bytes.push(unsigned ? next | 128 : next);
  } while (unsigned);
  return Buffer.from(bytes);
}

/** @param {number} value */
function float(value) {
  const bytes = Buffer.alloc(4);
  bytes.writeFloatBE(value);
  return bytes;
}

/** @param {boolean} conversion @param {boolean} recursive */
function packet(conversion, recursive) {
  const details = { amplifier: 2, duration: 120, ambient: false, showParticles: true, showIcon: false, hiddenEffect: undefined };
  const nested = { amplifier: 0, duration: 20, ambient: false, showParticles: true, showIcon: true,
    hiddenEffect: { amplifier: 1, duration: 5, ambient: false, showParticles: false, showIcon: false, hiddenEffect: undefined } };
  const effectBytes = [varint(1), varint(2), varint(120), Buffer.from([0, 1, 0, 0]), float(0.75)];
  if (recursive) effectBytes.push(varint(3), varint(0), varint(20), Buffer.from([0, 1, 1, 1]),
    varint(1), varint(5), Buffer.from([0, 0, 0, 0]), float(0.25));
  const converted = { itemCount: 1, itemId: 1, addedComponentCount: 0, removedComponentCount: 0, components: [], removeComponents: [] };
  const bytes = Buffer.concat([
    Buffer.from([0x15, 0, 1, 0, 36]),
    varint(1), varint(800), varint(2), varint(0), varint(20),
    varint(4), float(0.5), Buffer.from([1]), float(1.5), Buffer.from([Number(conversion)]),
    ...(conversion ? [varint(1), varint(1), varint(0), varint(0)] : []),
    varint(recursive ? 2 : 1), ...effectBytes,
    varint(1), varint(32)
  ]);
  return { bytes, expected: { windowId: 0, stateId: 1, slot: 36, item: {
    itemCount: 1, itemId: 800, addedComponentCount: 2, removedComponentCount: 0,
    components: [{ type: 'food', data: { nutrition: 4, saturationModifier: 0.5, canAlwaysEat: true, secondsToEat: 1.5,
      usingConvertsTo: conversion ? converted : undefined,
      effects: [{ effect: { id: 1, details }, probability: 0.75 },
        ...(recursive ? [{ effect: { id: 3, details: nested }, probability: 0.25 }] : [])]
    } }, { type: 'max_stack_size', data: 32 }], removeComponents: []
  } } };
}

test('食物Optional物品与完整递归状态效果按原生字段顺序读写，后继组件保持对齐', () => {
  const boundary = createPacketBoundary({ state: 'play', direction: 'toClient', data: minecraftProtocolData });
  try {
    for (const conversion of [false, true]) for (const recursive of [false, true]) {
      const example = packet(conversion, recursive);
      const decoded = boundary.decode(example.bytes);
      assert.equal(decoded.data.name, 'set_slot');
      assert.deepEqual(decoded.data.params, example.expected);
      assert.deepEqual(boundary.encode(decoded.data), example.bytes);
    }
  } finally { boundary.dispose(); }
});

test('食物包体的截断与尾随字段被拒绝，完整邻例可继续解码', () => {
  const boundary = createPacketBoundary({ state: 'play', direction: 'toClient', data: minecraftProtocolData });
  try {
    const example = packet(true, true);
    for (let length = 1; length < example.bytes.length; length++) assert.throws(() => boundary.decode(example.bytes.subarray(0, length)));
    assert.throws(() => boundary.decode(Buffer.concat([example.bytes, Buffer.from([0])])));
    assert.deepEqual(boundary.decode(example.bytes).data.params, example.expected);
  } finally { boundary.dispose(); }
});

test('食物修正作用于运行副本，原始协议快照保持原字段', () => {
  const fields = /** @type {any} */ (original).protocol.types.SlotComponent[1][1].type[1].fields.food[1];
  assert.equal(fields.find((/** @type {any} */ field) => field.name === 'usingConvertsTo').type, 'Slot');
  assert.equal(fields.find((/** @type {any} */ field) => field.name === 'effects').type[1].type[1][0].type, 'varint');
  assert.ok(Object.isFrozen(minecraftProtocolData.protocol));
});
