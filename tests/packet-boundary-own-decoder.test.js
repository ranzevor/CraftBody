import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createPacketBoundary } from '../src/adapters/minecraft/packetBoundary.js';
import { minecraftProtocolData } from '../src/adapters/minecraft/protocolData.js';

test('运行协议快照固定1.21.1/767/3955，来源和许可随数据完整保留', () => {
  const source = JSON.parse(readFileSync(new URL('../research/protocol/reference/runtime-protocol-java-1.21.1-sources.json', import.meta.url), 'utf8'));
  const upstream = JSON.parse(readFileSync(new URL('../' + source.source.path, import.meta.url), 'utf8'));
  const output = JSON.parse(readFileSync(new URL('../' + source.output.path, import.meta.url), 'utf8'));
  assert.deepEqual(Object.keys(output), source.output.fields);assert.deepEqual(output.version, source.version);assert.deepEqual(output.protocol, upstream);
  const retained = readFileSync(new URL('../' + source.license.retained.path, import.meta.url), 'utf8');
  assert.deepEqual(source.license.retained.sections, source.license.notices);
  for (const path of source.license.notices) {
    assert.ok(retained.includes('===== ' + path + ' ====='));
    const notice = readFileSync(new URL('../research/protocol/license-notices/' + path, import.meta.url), 'utf8');
    assert.ok(notice.trim().length > 0 && retained.includes(notice));
  }
  assert.deepEqual(minecraftProtocolData.version, { minecraftVersion: '1.21.1', version: 767, dataVersion: 3955 });
  assert.equal(Object.isFrozen(minecraftProtocolData.protocol.play.toClient.types), true);
});

test('默认包体入口用自有字段物化器读取signed64并逐字节往返，关闭后拒绝', () => {
  const port = createPacketBoundary({ state: 'status', direction: 'toServer', data: minecraftProtocolData });
  try {
    // 独立给定的协议包编号1与big endian signed64，超过JS精确整数范围。
    const wire = Buffer.from('010020000000000001', 'hex'), packet = port.decode(wire);
    assert.equal(packet.data.name, 'ping'); assert.equal(packet.data.params.time, 9007199254740993n);
    assert.deepEqual(port.encode({ name: packet.data.name, params: packet.data.params }), wire);
    for (let n = 0; n < wire.length; n++) assert.throws(() => port.decode(wire.subarray(0, n)));
    assert.throws(() => port.decode(Buffer.concat([wire, Buffer.from([0])])));
    assert.throws(() => port.decode(Buffer.from([127])));
    assert.equal(port.decode(wire).metadata.size, wire.length);
  } finally { assert.equal(port.dispose().requestsComplete, true); }
  assert.throws(() => port.decode(Buffer.from([0])), { code: 'disposed' });
});

test('默认包体入口直接读取官方custom_name addition Slot整包及双槽窗口', () => {
  const port = createPacketBoundary({ state: 'play', direction: 'toClient', data: minecraftProtocolData });
  try {
    const groups = ['', '-display', '-display-depth', '-window'];
    let checked = 0;
    for (const group of groups) {
      const rows = readFileSync(new URL('../research/protocol/reference/network-item-java-1.21.1' + group + '-observations.jsonl', import.meta.url), 'utf8').trim().split('\n').map(line => JSON.parse(line));
      for (const row of rows.filter(value => ['network', 'window'].includes(value.kind))) {
        assert.equal(row.success, true); assert.equal(row.packetRemaining, 0);
        const wire = Buffer.from((row.kind === 'window' ? '13' : '15') + row.packetBodyHex, 'hex');
        const packet = port.decode(wire);
        assert.equal(packet.data.name, row.kind === 'window' ? 'window_items' : 'set_slot');
        const item = row.kind === 'window' ? packet.data.params.items[0] : packet.data.params.item;
        assert.equal(item.components[0].type, 'custom_name');
        assert.deepEqual(port.encode({ name: packet.data.name, params: packet.data.params }), wire);
        checked++;
      }
    }
    assert.equal(checked, 14);
  } finally { port.dispose(); }
});


test('默认入口全部十个协议作用域独立创建，空方向和错误版本不能借用', () => {
  let total = 0;
  for (const state of /** @type {const} */ (['handshaking', 'status', 'login', 'configuration', 'play'])) {
    for (const direction of /** @type {const} */ (['toServer', 'toClient'])) {
      const port = createPacketBoundary({ state, direction, data: minecraftProtocolData });
      total += port.inspect().packetCount;
      if (state === 'handshaking' && direction === 'toClient') {
        assert.equal(port.inspect().packetCount, 0); assert.throws(() => port.decode(Buffer.from([0])));
        assert.throws(() => port.encode({ name: 'set_protocol', params: {} }));
      }
      assert.equal(port.dispose().requestsComplete, true); assert.deepEqual(port.dispose(), port.dispose());
    }
  }
  assert.equal(total, 226);
  for (const change of [{ minecraftVersion: '1.21.2' }, { version: 768 }, { dataVersion: 3956 }]) {
    assert.throws(() => createPacketBoundary({ state: 'play', direction: 'toClient', data: { ...minecraftProtocolData, version: { ...minecraftProtocolData.version, ...change } } }), { code: 'versionMismatch' });
  }
});

test('官方Slot非法向量进入默认完整SetSlot入口，拒绝后可继续读取合法邻例', () => {
  const inputs = readFileSync(new URL('../research/protocol/reference/network-item-java-1.21.1-negative-inputs.jsonl', import.meta.url), 'utf8').trim().split('\n').map(line => JSON.parse(line));
  const port = createPacketBoundary({ state: 'play', direction: 'toClient', data: minecraftProtocolData });
  try {
    assert.equal(inputs.length, 78);
    for (const row of inputs) assert.throws(() => port.decode(Buffer.concat([Buffer.from('15002a0024', 'hex'), Buffer.from(row.hex, 'hex')])), row.name);
    const valid = Buffer.from('15002a002400', 'hex');
    assert.deepEqual(port.decode(valid).data.params.item, { itemCount: 0 });
    assert.deepEqual(port.encode(port.decode(valid).data), valid);
  } finally { port.dispose(); }
});
