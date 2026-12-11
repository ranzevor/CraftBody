import test from 'node:test';
import assert from 'node:assert/strict';
import original from '../src/adapters/minecraft/data/protocol-1.21.1.json' with { type: 'json' };
import { minecraftProtocolData } from '../src/adapters/minecraft/protocolData.js';
import { createPacketBoundary } from '../src/adapters/minecraft/packetBoundary.js';

/** @param {boolean} populated */
function packet(populated) {
  const prefix = Buffer.from([0x15, 0, 1, 0, 36, 1, 1, 2, 0, 31]);
  const contents = populated ? Buffer.from([1, 3, 1, 0, 0x12, 0x34, 0x56, 1, 0, 1, 0xc8, 1, 0, 1, 1, 0]) : Buffer.from([0, 0, 0]);
  const next = Buffer.from([13, 7]);
  const bytes = Buffer.concat([prefix, contents, next]);
  const data = populated ? { potionId: 3, customColor: 0x123456, customEffects: [{ id: 0, details: {
    amplifier: 1, duration: 200, ambient: false, showParticles: true, showIcon: true, hiddenEffect: undefined
  } }] } : { potionId: undefined, customColor: undefined, customEffects: [] };
  return { bytes, data };
}

test('1.21.1药水的三个字段保持整包读写与后续组件对齐', () => {
  const boundary = createPacketBoundary({ state: 'play', direction: 'toClient', data: minecraftProtocolData });
  try {
    for (const populated of [false, true]) {
      const example = packet(populated), decoded = boundary.decode(example.bytes);
      assert.deepEqual(decoded.data.params.item.components, [{ type: 'potion_contents', data: example.data }, { type: 'custom_model_data', data: 7 }]);
      assert.deepEqual(boundary.encode(decoded.data), example.bytes);
    }
  } finally { boundary.dispose(); }
});

test('药水截断和多余尾字节被拒绝，完整邻例正常读取', () => {
  const boundary = createPacketBoundary({ state: 'play', direction: 'toClient', data: minecraftProtocolData });
  try {
    const example = packet(true);
    for (let length = 1; length < example.bytes.length; length++) assert.throws(() => boundary.decode(example.bytes.subarray(0, length)));
    assert.throws(() => boundary.decode(Buffer.concat([example.bytes, Buffer.from([0])])));
    assert.equal(boundary.decode(example.bytes).data.params.item.components[1].data, 7);
  } finally { boundary.dispose(); }
});

test('药水修正保留原始快照并发布冻结的三个字段', () => {
  const raw = /** @type {any} */ (original).protocol.types.SlotComponent[1][1].type[1].fields.potion_contents[1];
  const corrected = /** @type {any} */ (minecraftProtocolData).protocol.types.SlotComponent[1][1].type[1].fields.potion_contents[1];
  assert.equal(raw.length, 4);
  assert.equal(raw[3].name, 'customName');
  assert.deepEqual(corrected.map((/** @type {any} */ field) => field.name), ['potionId', 'customColor', 'customEffects']);
  assert.ok(Object.isFrozen(corrected));
});
