import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import protocol from 'minecraft-protocol';
import minecraftData from 'minecraft-data';
import { createPacketBoundary } from '../../../src/adapters/minecraft/packetBoundary.js';
import { createWirePreflight } from '../../../src/adapters/minecraft/wirePreflight.js';
import { minecraftProtocolData } from '../../../src/adapters/minecraft/protocolData.js';

const version = '1.21.1';
const data = minecraftData(version);
const schemaBefore = JSON.stringify(data.protocol);
const itemBefore = JSON.stringify(data.itemsByName.stone);
const packetIds = {
  toClient: { set_slot: 0x15, window_items: 0x13, world_particles: 0x29, trade_list: 0x2d, entity_metadata: 0x58, entity_equipment: 0x5b, advancements: 0x74, declare_recipes: 0x77 },
  toServer: { window_click: 0x0e, set_creative_slot: 0x32 },
};
const componentIds = { custom_data: 0, food: 20, charged_projectiles: 29, bundle_contents: 30, container: 52 };
const emptyItem = () => ({ itemCount: 0 });
const plainItem = () => ({ itemCount: 1, itemId: 1, addedComponentCount: 0, removedComponentCount: 0, components: [], removeComponents: [] });
const nulTag = Buffer.from('080002c080', 'hex');
const nulValue = () => ({ type: 'string', value: '\0' });

function join(...parts) { return Buffer.concat(parts.map(part => Buffer.isBuffer(part) ? part : Buffer.from(part))); }
function varint(value) {
  assert.ok(Number.isInteger(value) && value >= -2147483648 && value <= 2147483647);
  let bits = value >>> 0;
  const bytes = [];
  do { const byte = bits & 127; bits >>>= 7; bytes.push(bits ? byte | 128 : byte); } while (bits);
  return Buffer.from(bytes);
}
function varlong(value) {
  let bits = BigInt.asUintN(64, value);
  const bytes = [];
  do { const byte = Number(bits & 127n); bits >>= 7n; bytes.push(bits ? byte | 128 : byte); } while (bits);
  return Buffer.from(bytes);
}
function fixed(value, size, method) { const result = Buffer.alloc(size); result[method](value); return result; }
const i16 = value => fixed(value, 2, 'writeInt16BE');
const i32 = value => fixed(value, 4, 'writeInt32BE');
const i64 = value => fixed(value, 8, 'writeBigInt64BE');
const f32 = value => fixed(value, 4, 'writeFloatBE');
const f64 = value => fixed(value, 8, 'writeDoubleBE');
function string(value) { const bytes = Buffer.from(value); return join(varint(bytes.length), bytes); }
function wire(name, direction, ...parts) { return join(varint(packetIds[direction][name]), ...parts); }
function zero(size) { return join(Buffer.alloc(size - 1, 128), [0]); }
function plainWire() { return Buffer.from([1, 1, 0, 0]); }
function slotWire(components) {
  return join(varint(1), varint(1), varint(components.length), varint(0), ...components.map(row => join(varint(componentIds[row.type]), row.bytes)));
}
function slotValue(components) {
  return { ...plainItem(), addedComponentCount: components.length, components: components.map(row => ({ type: row.type, data: row.value })) };
}
function setSlot(count) { return wire('set_slot', 'toClient', [0], varint(42), i16(2), count); }
function creative(count) { return wire('set_creative_slot', 'toServer', i16(2), count); }
function packetFor(direction, item) {
  return direction === 'toClient'
    ? { name: 'set_slot', params: { windowId: 0, stateId: 42, slot: 2, item } }
    : { name: 'set_creative_slot', params: { slot: 2, item } };
}
function ownAt(value, path) { for (const key of path) value = value[key]; return value; }

function ports(direction = 'toClient', injectedSerializer, catalog = data) {
  const local = catalog.protocol.play[direction].types;
  const grammar = createWirePreflight({ types: { ...catalog.protocol.types, ...local }, root: 'packet' });
  const traces = [];
  const metrics = { encodes: 0, decodes: 0 };
  const boundary = createPacketBoundary({
    state: 'play', direction, data: catalog,
    createSerializer: injectedSerializer ? () => ({ createPacketBuffer: packet => { metrics.encodes += 1; return injectedSerializer(packet); }, destroy: () => {} }) : undefined,
    createDeserializer: options => {
      const parser = protocol.createDeserializer(options);
      return {
        parsePacketBuffer: body => {
          metrics.decodes += 1;
          const received = Buffer.from(body);
          const parsed = parser.parsePacketBuffer(body);
          traces.push({ body, received, parsed, before: structuredClone(parsed) });
          return parsed;
        },
        destroy: () => parser.destroy(),
      };
    },
  });
  function decode(body) {
    const original = Buffer.from(body);
    const snapshot = grammar.validate(body);
    const calls=metrics.decodes;
    const result = boundary.decode(body);
    const direct=['entity_metadata','world_particles','explosion','declare_recipes'].includes(result.data.name);
    const trace=direct?null:traces.at(-1);
    assert.equal(metrics.decodes,direct?calls:calls+1,'公开 parser 只应接收由候选读取的包。');
    if(!direct)assert.ok(trace);
    assert.equal(result.metadata.size, original.length);
    assert.deepEqual(body, original, '调用方原包体不被候选适配改写。');
    if(trace){assert.deepEqual(structuredClone(trace.parsed), trace.before, '权威投影不改写候选结果。');assert.notEqual(trace.body, body);}
    const adapted = Buffer.from(original);
    for (const row of snapshot.emptySlots) {
      if (row.count < 0) zero(row.size).copy(adapted, row.offset);
      assert.deepEqual(ownAt(result.data, row.path), emptyItem());
      assert.ok(Object.isFrozen(row) && Object.isFrozen(row.path));
    }
    if(trace)assert.deepEqual(trace.received, adapted, '只对预检记录的负 Slot count 进行同长度适配。');
    assert.ok(Object.isFrozen(snapshot.emptySlots));
    return { result, snapshot, trace };
  }
  function reject(body, causeCode) {
    const before = Buffer.from(body);
    const calls = metrics.decodes;
    assert.throws(() => boundary.decode(body), error => (!causeCode || error.code === 'fieldPreflight' && error.cause?.code === causeCode));
    assert.equal(metrics.decodes, calls, '非法包不能进入公开 parser。');
    assert.deepEqual(body, before);
  }
  return { boundary, grammar, traces, metrics, decode, reject, dispose: () => boundary.dispose() };
}
function withPorts(run, direction = 'toClient', serializer, catalog = data) {
  const port = ports(direction, serializer, catalog);
  try { return run(port); } finally { port.dispose(); }
}

after(() => {
  assert.equal(JSON.stringify(data.protocol), schemaBefore, '固定公开描述符不被修改。');
  assert.equal(JSON.stringify(data.itemsByName.stone), itemBefore, '固定物品数据不被修改。');
});

test('固定 1.21.1 / 767 / 3955 包编号、组件编号与石头物品编号', () => {
  assert.equal(data.version.minecraftVersion, version);
  assert.equal(data.version.version, 767);
  assert.equal(data.version.dataVersion, 3955);
  assert.equal(data.itemsByName.stone.id, 1);
  for (const [direction, names] of Object.entries(packetIds)) {
    const mappings = data.protocol.play[direction].types.packet[1].find(field => field.name === 'name').type[1].mappings;
    for (const [name, id] of Object.entries(names)) assert.equal(mappings['0x' + id.toString(16).padStart(2, '0')], name);
  }
  for (const [name, id] of Object.entries(componentIds)) assert.equal(data.protocol.types.SlotComponentType[1].mappings[id], name);
});

function negativeCounts() {
  const values = new Set([-1, -2147483648, -2147483647]);
  for (let bit = 0; bit <= 30; bit += 1) {
    const magnitude = 2 ** bit;
    values.add(-magnitude);
    values.add(-magnitude - 1);
    if (magnitude > 1) values.add(-magnitude + 1);
  }
  let state = 0x71c0ffee;
  for (let index = 0; index < 128; index += 1) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    values.add((state | 0x80000000) | 0);
  }
  return [...values];
}

test('负 count 覆盖 signed int 全位边界及固定采样，完整5字节只归一为空', () => withPorts(port => {
  const counts = negativeCounts();
  assert.ok(counts.length > 180);
  for (const count of counts) {
    const bytes = varint(count);
    assert.equal(bytes.length, 5);
    const body = setSlot(bytes);
    const { result, snapshot } = port.decode(body);
    assert.deepEqual(snapshot.emptySlots.map(row => [row.path, row.count, row.size]), [[['params', 'item'], count, 5]]);
    assert.deepEqual(result.data, packetFor('toClient', emptyItem()));
    assert.deepEqual(port.boundary.encode(result.data), setSlot(Buffer.from([0])));
  }
}));

test('非最短零 count 的1至5字节合法入站保持长度，规范出站仅一个零字节', () => {
  for (const direction of ['toClient', 'toServer']) withPorts(port => {
    for (let size = 1; size <= 5; size += 1) {
      const body = direction === 'toClient' ? setSlot(zero(size)) : creative(zero(size));
      const { result, snapshot } = port.decode(body);
      assert.equal(snapshot.emptySlots[0].size, size);
      assert.equal(snapshot.emptySlots[0].count, 0);
      assert.deepEqual(result.data, packetFor(direction, emptyItem()));
      assert.deepEqual(port.boundary.encode(result.data), direction === 'toClient' ? setSlot(zero(1)) : creative(zero(1)));
    }
  }, direction);
});

test('固定公开 parser 原始负 count 不能表示 Java EMPTY，端口修正且不污染下一次解析', () => withPorts(port => {
  const parser = protocol.createDeserializer({ state: 'play', isServer: false, version, noErrorLogging: true });
  try {
    const source = setSlot(varint(-1));
    assert.deepEqual(parser.parsePacketBuffer(setSlot(zero(1))).data.params.item, emptyItem());
    assert.throws(() => parser.parsePacketBuffer(Buffer.from(source)), error => error.name === 'PartialReadError' && /Unexpected buffer end while reading VarInt/.test(error.message));
    const first = port.decode(source);
    assert.equal(first.result.data.params.item.itemCount, 0);
    const second = port.decode(setSlot(plainWire()));
    assert.deepEqual(second.result.data.params.item, plainItem());
    assert.equal(second.snapshot.emptySlots.length, 0);
    first.result.data.params.item.itemCount = 7;
    assert.deepEqual(structuredClone(first.trace.parsed), first.trace.before);
    assert.deepEqual(port.decode(source).result.data.params.item, emptyItem());
  } finally { parser.destroy(); }
}));

test('window_items 中负、非最短零、正 Slot 及末尾 cursor 各自消费准确', () => withPorts(port => {
  const body = wire('window_items', 'toClient', [255], varint(32767), varint(4), varint(-2147483648), plainWire(), zero(3), varint(-1), zero(5));
  const { result, snapshot } = port.decode(body);
  assert.deepEqual(result.data, { name: 'window_items', params: { windowId: 255, stateId: 32767, items: [emptyItem(), plainItem(), emptyItem(), emptyItem()], carriedItem: emptyItem() } });
  assert.deepEqual(snapshot.emptySlots.map(row => row.path), [['params', 'items', 0], ['params', 'items', 2], ['params', 'items', 3], ['params', 'carriedItem']]);
  assert.deepEqual(port.boundary.encode(result.data), wire('window_items', 'toClient', [255], varint(32767), varint(4), [0], plainWire(), [0, 0, 0]));
}));

test('window_click changedSlots 的位置、item 与后继 cursor 不错位', () => withPorts(port => {
  const body = wire('window_click', 'toServer', [7], varint(32767), i16(10), [1], varint(0), varint(3),
    i16(10), varint(-1), i16(11), plainWire(), i16(12), zero(4), varint(-2147483648));
  const { result, snapshot } = port.decode(body);
  assert.deepEqual(result.data, { name: 'window_click', params: { windowId: 7, stateId: 32767, slot: 10, mouseButton: 1, mode: 0,
    changedSlots: [{ location: 10, item: emptyItem() }, { location: 11, item: plainItem() }, { location: 12, item: emptyItem() }], cursorItem: emptyItem() } });
  assert.deepEqual(snapshot.emptySlots.map(row => row.path), [['params', 'changedSlots', 0, 'item'], ['params', 'changedSlots', 2, 'item'], ['params', 'cursorItem']]);
  assert.equal(port.decode(port.boundary.encode(result.data)).result.data.params.changedSlots[1].location, 11);
}, 'toServer'));

test('creative 空 Slot 使用完整负 count，而槽位索引保持有符号', () => withPorts(port => {
  const body = wire('set_creative_slot', 'toServer', i16(-1), varint(-17));
  const { result } = port.decode(body);
  assert.deepEqual(result.data, { name: 'set_creative_slot', params: { slot: -1, item: emptyItem() } });
  assert.deepEqual(port.boundary.encode(result.data), wire('set_creative_slot', 'toServer', i16(-1), [0]));
}, 'toServer'));

test('equipment 连续项高位终止与负 count 相互独立，正 item 和末尾槽位保持', () => withPorts(port => {
  const body = wire('entity_equipment', 'toClient', varint(17), [128], varint(-1), [129], plainWire(), [5], zero(4));
  const { result, snapshot, trace } = port.decode(body);
  assert.equal(trace.received[2], 128);
  assert.equal(trace.body[2], 0, '公开 parser 只清除自身副本的装备终止高位。');
  assert.equal(body[2], 128);
  assert.deepEqual(result.data, { name: 'entity_equipment', params: { entityId: 17, equipments: [{ slot: 0, item: emptyItem() }, { slot: 1, item: plainItem() }, { slot: 5, item: emptyItem() }] } });
  assert.deepEqual(snapshot.emptySlots.map(row => row.path), [['params', 'equipments', 0, 'item'], ['params', 'equipments', 2, 'item']]);
  assert.deepEqual(port.boundary.encode(result.data), wire('entity_equipment', 'toClient', varint(17), [128, 0, 129], plainWire(), [5, 0]));
}));

test('metadata item_stack、Particle.item、NBT、精确 VarLong 与后继字段独立投影', () => withPorts(port => {
  const value = -(1n << 63n);
  const body = wire('entity_metadata', 'toClient', varint(17),
    [0], varint(7), varint(-1),
    [1], varint(5), nulTag,
    [2], varint(2), varlong(value),
    [3], varint(17), varint(44), plainWire(),
    [4], varint(1), varint(-9),
    [255]);
  const { result, snapshot } = port.decode(body);
  assert.deepEqual(result.data, { name: 'entity_metadata', params: { entityId: 17, metadata: [
    { key: 0, type: 'item_stack', value: emptyItem() },
    { key: 1, type: 'component', value: nulValue() },
    { key: 2, type: 'long', value },
    { key: 3, type: 'particle', value: { type: 'item', data: plainItem() } },
    { key: 4, type: 'int', value: -9 },
  ] } });
  assert.deepEqual(snapshot.emptySlots.map(row => row.path), [['params', 'metadata', 0, 'value']]);
  assert.deepEqual(snapshot.nbts.map(row => row.path), [['params', 'metadata', 1, 'value']]);
  assert.deepEqual(snapshot.varLongs.map(row => [row.path, row.value]), [[['params', 'metadata', 2, 'value'], value]]);
  for(const count of [varint(-1),zero(1),zero(3)])port.reject(wire('entity_metadata','toClient',varint(17),
    [0],varint(7),varint(-1),[3],varint(17),varint(44),count,[4],varint(1),varint(-9),[255]),'invalidParticleItem');
  assert.deepEqual(port.decode(port.boundary.encode(result.data)).result.data, result.data);
}));

function recursiveComponent(type, child, emptyBytes) {
  if (type === 'food') {
    return { type, bytes: join(varint(2), f32(0.5), [1], f32(1.5), child.bytes, varint(1), varint(3), f32(0.25)),
      value: { nutrition: 2, saturationModifier: 0.5, canAlwaysEat: true, secondsToEat: 1.5, usingConvertsTo: child.value, effects: [{ effect: 3, probability: 0.25 }] } };
  }
  const key = type === 'charged_projectiles' ? 'projectiles' : 'contents';
  return { type, bytes: join(varint(3), emptyBytes, child.bytes, zero(3)), value: { [key]: [emptyItem(), child.value, emptyItem()] } };
}
function recursiveItem(type, depth, emptyBytes) {
  let child = { bytes: emptyBytes, value: emptyItem() };
  for (let level = 0; level < depth; level += 1) {
    const components = [recursiveComponent(type, child, emptyBytes), { type: 'custom_data', bytes: nulTag, value: nulValue() }];
    child = { bytes: slotWire(components), value: slotValue(components) };
  }
  return child;
}

for (const type of ['food', 'charged_projectiles', 'bundle_contents', 'container']) {
  test(type + ' 的1、8、24层递归 Slot 与同层 NBT 保持字段作用域和返回结构', () => withPorts(port => {
    for (const depth of [1, 8, 24]) {
      const child = recursiveItem(type, depth, varint(depth === 8 ? -2147483648 : -1));
      const { result, snapshot } = port.decode(setSlot(child.bytes));
      assert.deepEqual(result.data.params.item, child.value);
      assert.ok(snapshot.emptySlots.length >= 1);
      assert.equal(snapshot.nbts.length, depth);
      assert.deepEqual(port.decode(port.boundary.encode(result.data)).result.data, result.data);
      const prefix = ['params', 'item'];
      for (let level = 0; level < depth; level += 1) {
        assert.deepEqual(snapshot.nbts.find(row => JSON.stringify(row.path) === JSON.stringify([...prefix, 'components', 1, 'data']))?.value, nulValue());
        prefix.push('components', 0, 'data', type === 'food' ? 'usingConvertsTo' : type === 'charged_projectiles' ? 'projectiles' : 'contents');
        if (type !== 'food') prefix.push(1);
      }
      assert.deepEqual(snapshot.emptySlots.find(row => JSON.stringify(row.path) === JSON.stringify(prefix))?.count, depth === 8 ? -2147483648 : -1);
    }
  }));
}

test('shaped、shapeless 与 smelting 配方的 ingredient 别名和结果 Slot 连续读取', () => withPorts(port => {
  const granite = { ...plainItem(), itemId: 2 }, graniteWire = Buffer.from([1, 2, 0, 0]);
  const body = wire('declare_recipes', 'toClient', varint(3),
    string('minecraft:shaped'), varint(0), string(''), varint(0), varint(2), varint(1),
    varint(2), plainWire(), graniteWire, varint(0), graniteWire, [1],
    string('minecraft:shapeless'), varint(1), string('group'), varint(1), varint(1),
    varint(2), graniteWire, plainWire(), plainWire(),
    string('minecraft:smelting'), varint(15), string(''), varint(0), varint(2),
    plainWire(), graniteWire, graniteWire, f32(0.5), varint(200));
  const { result, snapshot } = port.decode(body);
  assert.deepEqual(result.data.params.recipes, [
    { name: 'minecraft:shaped', type: 'minecraft:crafting_shaped', data: { group: '', category: 0, gridWidth: 2, gridHeight: 1, ingredients: [[[plainItem(), granite]], [[]]], result: granite, showNotification: true } },
    { name: 'minecraft:shapeless', type: 'minecraft:crafting_shapeless', data: { group: 'group', category: 1, ingredients: [[granite, plainItem()]], result: plainItem() } },
    { name: 'minecraft:smelting', type: 'minecraft:smelting', data: { group: '', category: 0, ingredient: [plainItem(), granite], result: granite, experience: 0.5, cookTime: 200 } },
  ]);
  assert.deepEqual(snapshot.emptySlots, []);
  assert.deepEqual(port.boundary.encode(result.data), body);
  assert.deepEqual(port.decode(body).result.data, result.data);
  assert.equal(port.metrics.decodes, 0);

  // 固定公开包表多一个 banneraddpattern，且其 Slot 描述允许空值。
  const legacy = wire('declare_recipes', 'toClient', varint(3),
    string('minecraft:shaped'), varint(0), string(''), varint(0), varint(2), varint(1),
    varint(2), varint(-1), plainWire(), varint(1), zero(2), varint(-2147483648), [1],
    string('minecraft:shapeless'), varint(1), string('group'), varint(1), varint(1),
    varint(2), zero(4), plainWire(), plainWire(),
    string('minecraft:smelting'), varint(16), string(''), varint(0), varint(2),
    varint(-2), plainWire(), zero(5), f32(0.5), varint(200));
  const publicGrammar = createWirePreflight({ types: { ...data.protocol.types, ...data.protocol.play.toClient.types }, root: 'packet' });
  const emptySlots = publicGrammar.validate(legacy).emptySlots;
  assert.deepEqual(emptySlots.map(row => row.count), [-1, 0, -2147483648, 0, -2, 0]);
  const adapted = Buffer.from(legacy);
  for (const row of emptySlots) if (row.count < 0) zero(row.size).copy(adapted, row.offset);
  const parser = protocol.createDeserializer({ version, state: 'play', isServer: false });
  try {
    const parsed = parser.parsePacketBuffer(adapted);
    assert.equal(parsed.metadata.size, legacy.length);
    assert.deepEqual(parsed.data.params.recipes, [
      { name: 'minecraft:shaped', type: 'minecraft:crafting_shaped', data: { group: '', category: 0, gridWidth: 2, gridHeight: 1, ingredients: [[[emptyItem(), plainItem()]], [[emptyItem()]]], result: emptyItem(), showNotification: true } },
      { name: 'minecraft:shapeless', type: 'minecraft:crafting_shapeless', data: { group: 'group', category: 1, ingredients: [[emptyItem(), plainItem()]], result: plainItem() } },
      { name: 'minecraft:smelting', type: 'minecraft:smelting', data: { group: '', category: 0, ingredient: [emptyItem(), plainItem()], result: emptyItem(), experience: 0.5, cookTime: 200 } },
    ]);
    const mismatch = parser.parsePacketBuffer(body);
    assert.equal(mismatch.data.params.recipes[2].type, 'minecraft:crafting_special_repairitem');
    assert.ok(mismatch.metadata.size < body.length);
  } finally { parser.destroy(); }
  port.reject(legacy, 'invalidRecipeItem');
}, 'toClient', undefined, minecraftProtocolData));

test('trade_list 可空 outputItem 与非 Slot 交易成本、选项及后继数值各自保持', () => withPorts(port => {
  const body = wire('trade_list', 'toClient', [2], varint(1),
    varint(1), varint(2), varint(0), varint(-1), [1], varint(1), varint(3), varint(0),
    [0], i32(2), i32(5), i32(7), i32(-1), f32(0.125), i32(4), varint(2), varint(8), [1, 1]);
  const { result, snapshot } = port.decode(body);
  assert.deepEqual(result.data.params, { windowId: 2, trades: [{ inputItem1: { itemId: 1, itemCount: 2, addedComponentCount: 0, components: [] }, outputItem: emptyItem(),
    inputItem2: { itemId: 1, itemCount: 3, addedComponentCount: 0, components: [] }, tradeDisabled: false, nbTradeUses: 2, maximumNbTradeUses: 5, xp: 7, specialPrice: -1, priceMultiplier: 0.125, demand: 4 }],
    villagerLevel: 2, experience: 8, isRegularVillager: true, canRestock: true });
  assert.deepEqual(snapshot.emptySlots.map(row => row.path), [['params', 'trades', 0, 'outputItem']]);
  assert.deepEqual(port.decode(port.boundary.encode(result.data)).result.data, result.data);
}));

test('advancements 可选 display 图标后仍读取 flags、坐标、要求与进度', () => withPorts(port => {
  const body = wire('advancements', 'toClient', [0], varint(1), string('minecraft:test'), [0, 1],
    nulTag, Buffer.from('08000178', 'hex'), varint(-1), varint(0), i32(0), f32(1.5), f32(2.5),
    varint(1), varint(1), string('test'), [0], varint(1), string('minecraft:removed'),
    varint(1), string('minecraft:test'), varint(1), string('test'), [1], i64(3n));
  const { result, snapshot } = port.decode(body);
  const params = result.data.params;
  assert.equal(params.reset, false);
  const display = params.advancementMapping[0].value.displayData;
  assert.deepEqual(display.title, nulValue());
  assert.deepEqual(display.description, { type: 'string', value: 'x' });
  assert.deepEqual(display.icon, emptyItem());
  assert.deepEqual(display.flags, { unused: 0, hidden: 0, show_toast: 0, has_background_texture: 0 });
  assert.equal(display.xCord, 1.5);
  assert.equal(display.yCord, 2.5);
  assert.deepEqual(params.advancementMapping[0].value.requirements, [['test']]);
  assert.deepEqual(params.identifiers, ['minecraft:removed']);
  assert.equal(params.progressMapping[0].value[0].criterionProgress, 3n);
  assert.deepEqual(snapshot.emptySlots.map(row => row.path), [['params', 'advancementMapping', 0, 'value', 'displayData', 'icon']]);
  assert.deepEqual(port.decode(port.boundary.encode(result.data)).result.data, result.data);
}));

test('world_particles 的非空 item 数据、浮点字段与数量独立读取，空和负物品数量拒绝', () => withPorts(port => {
  const prefix = wire('world_particles', 'toClient', [0], f64(1), f64(2), f64(3), f32(0.125), f32(0.25), f32(0.5), f32(1), i32(2), varint(44));
  const body = join(prefix,plainWire());
  const { result, snapshot } = port.decode(body);
  assert.deepEqual(result.data.params, { longDistance: false, x: 1, y: 2, z: 3, offsetX: 0.125, offsetY: 0.25, offsetZ: 0.5, velocityOffset: 1, amount: 2, particle: { type: 'item', data: plainItem() } });
  assert.deepEqual(snapshot.emptySlots,[]);
  for(const count of [varint(-1),zero(1),zero(3)])port.reject(join(prefix,count),'invalidParticleItem');
  assert.deepEqual(port.boundary.encode(result.data),body);
  assert.deepEqual(port.decode(body).result.data,result.data);
}));

test('负 count 的所有截断、六字节、溢出、尾随 payload 均在公开 parser 前拒绝', () => withPorts(port => {
  const body = setSlot(varint(-1));
  for (let length = 0; length < body.length; length += 1) port.reject(body.subarray(0, length));
  for (const count of [Buffer.from([128, 128, 128, 128, 128, 0]), Buffer.from([128, 128, 128, 128, 16]), Buffer.from([255, 255, 255, 255, 255])]) port.reject(setSlot(count), 'invalidVarInt');
  for (const count of [varint(-1), zero(1), zero(5)]) port.reject(join(setSlot(count), [1]), 'trailingBytes');
  for (const partial of [Buffer.from([1]), Buffer.from([1, 1]), Buffer.from([1, 1, 0])]) port.reject(setSlot(partial), 'truncated');
  const { result } = port.decode(setSlot(varint(-2147483648)));
  assert.deepEqual(result.data.params.item, emptyItem());
}));

test('普通数组与正 Slot 组件的负长度继续拒绝，不套用 EMPTY 规则', () => withPorts(port => {
  const entityDestroyId = Object.entries(data.protocol.play.toClient.types.packet[1][0].type[1].mappings).find(([, name]) => name === 'entity_destroy')[0];
  port.reject(join(varint(Number(entityDestroyId)), varint(-1)), 'invalidCount');
  for (const [added, removed] of [[-1, 0], [0, -1], [-1, -1]]) port.reject(setSlot(join([1, 1], varint(added), varint(removed))), 'invalidCount');
  port.reject(wire('window_items', 'toClient', [0], varint(0), varint(-1)), 'invalidCount');
}));

for (const direction of ['toClient', 'toServer']) {
  test(direction + ' 规范空与正 Slot 精确编码，原参数保持独立', () => withPorts(port => {
    for (const [item, bytes] of [[emptyItem(), zero(1)], [plainItem(), plainWire()]]) {
      const packet = packetFor(direction, item);
      const original = structuredClone(packet);
      assert.deepEqual(port.boundary.encode(packet), direction === 'toClient' ? setSlot(bytes) : creative(bytes));
      assert.deepEqual(packet, original);
    }
  }, direction));

  test(direction + ' 负 count、非整数及空 payload 在公开 serializer 前拒绝', () => {
    const serializer = protocol.createSerializer({ state: 'play', isServer: direction === 'toClient', version });
    try {
      withPorts(port => {
        for (const item of [{ itemCount: -1 }, { itemCount: -2147483648 }, { itemCount: 0, itemId: 1 }, { itemCount: 0, components: [] }, { itemCount: 0, removeComponents: [] }, { itemCount: 0.5 }, { itemCount: NaN }, { itemCount: 0n }]) {
          const calls = port.metrics.encodes;
          assert.throws(() => port.boundary.encode(packetFor(direction, item)));
          assert.equal(port.metrics.encodes, calls, '非法 Slot 参数不能进入公开 serializer。');
        }
        assert.deepEqual(port.boundary.encode(packetFor(direction, emptyItem())), direction === 'toClient' ? setSlot(zero(1)) : creative(zero(1)));
      }, direction, packet => serializer.createPacketBuffer(packet));
    } finally { serializer.destroy(); }
  });

  for (const [label, requested, produced] of [
    ['空转正', emptyItem(), plainWire()],
    ['正转空', plainItem(), zero(1)],
    ['负空产物', emptyItem(), varint(-1)],
    ['非最短空产物', emptyItem(), zero(5)],
  ]) test(direction + ' 注入 serializer 的' + label + '不能通过 Slot 语义门禁', () => withPorts(port => {
    const packet = packetFor(direction, requested);
    const before = structuredClone(packet);
    assert.throws(() => port.boundary.encode(packet));
    assert.equal(port.metrics.encodes, 1);
    assert.deepEqual(packet, before);
  }, direction, () => direction === 'toClient' ? setSlot(produced) : creative(produced)));
}
