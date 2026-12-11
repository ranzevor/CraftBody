import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import protocol from 'minecraft-protocol';
import minecraftData from 'minecraft-data';
import { createWirePreflight } from '../../../src/adapters/minecraft/wirePreflight.js';
import { createPacketBoundary } from '../../../src/adapters/minecraft/packetBoundary.js';
import { WireReadError } from '../../../src/adapters/minecraft/wireCursor.js';
import { WireWriteError } from '../../../src/adapters/minecraft/wireWriter.js';
import { createWireEncoder } from '../../../src/adapters/minecraft/wireEncoder.js';

const version = '1.21.1';
const data = minecraftData(version);
const sourceSchema = JSON.stringify(data.protocol);
const uuid = '01234567-89ab-4cde-8123-456789abcdef';
const secondUuid = 'fedcba98-7654-4321-8123-456789abcdef';
const text = value => ({ type: 'string', value });
const emptyItem = () => ({ itemCount: 0 });
const plainItem = () => ({ itemCount: 1, itemId: data.itemsByName.stone.id, addedComponentCount: 0, removedComponentCount: 0, components: [], removeComponents: [] });

function varint(value) {
  value >>>= 0;
  const bytes = [];
  do { const byte = value & 127; value >>>= 7; bytes.push(value ? byte | 128 : byte); } while (value);
  return Buffer.from(bytes);
}

function string(value) {
  const bytes = Buffer.from(value, 'utf8');
  return Buffer.concat([varint(bytes.length), bytes]);
}

function mappedId(mapping, name) {
  const pair = Object.entries(mapping).find(([, value]) => value === name);
  assert.ok(pair, '公开映射缺少夹具名称：' + name);
  return Number(pair[0]);
}

function varlong(value) {
  value = BigInt.asUintN(64, value);
  const bytes = [];
  do { const byte = Number(value & 127n); value >>= 7n; bytes.push(value ? byte | 128 : byte); } while (value);
  return Buffer.from(bytes);
}

function withFilledAllocation(fill, run) {
  const previous = Buffer.allocUnsafe;
  Buffer.allocUnsafe = size => Buffer.alloc(size, fill);
  try { return run(); } finally { Buffer.allocUnsafe = previous; }
}

function ports() {
  const state = 'play';
  const direction = 'toClient';
  const local = data.protocol[state][direction].types;
  const names = local.packet[1].find(field => field.name === 'name').type[1].mappings;
  const grammar = createWirePreflight({ types: { ...data.protocol.types, ...local }, root: 'packet' });
  const serializer = protocol.createSerializer({ state, isServer: true, version });
  const metadataWriter=createWireEncoder({types:{...data.protocol.types,...local},root:'packet'});
  const publicParser = protocol.createDeserializer({ state, isServer: false, version, noErrorLogging: true });
  const metrics = { parses: 0 };
  const boundary = createPacketBoundary({ state, direction, data,
    createSerializer: protocol.createSerializer,
    createDeserializer: options => {
      const parser = protocol.createDeserializer(options);
      return { parsePacketBuffer: body => { metrics.parses += 1; return parser.parsePacketBuffer(body); }, destroy: () => parser.destroy() };
    },
  });
  function body(name, parts) { return Buffer.concat([varint(mappedId(names, name)), ...parts]); }
  // 候选内联 holder 省略00写入；合法夹具使用明确零填充分配，缺陷另行注入验证。
  function encode(packet) { return packet.name==='entity_metadata'?metadataWriter.encode(packet):withFilledAllocation(0, () => serializer.createPacketBuffer(packet)); }
  function accepted(packet) {
    const source = structuredClone(packet);
    const encoded = encode(packet);
    const original = Buffer.from(encoded);
    const snapshot = grammar.validate(encoded);
    assert.equal(snapshot.size, encoded.length);
    assert.ok(snapshot.steps > 0 && snapshot.nodes > 0);
    assert.ok(Object.isFrozen(snapshot));
    assert.deepEqual(encoded, original);
    const parsed = boundary.decode(encoded);
    assert.equal(parsed.data.name, packet.name);
    assert.equal(parsed.metadata.size, encoded.length);
    assert.deepEqual(encoded, original);
    assert.equal((packet.name==='entity_metadata'?metadataWriter.encode(packet):withFilledAllocation(0, () => boundary.encode(packet))).length, encoded.length);
    assert.deepEqual(structuredClone(packet), source);
    return { body: encoded, parsed };
  }
  function rejected(encoded, code) {
    const original = Buffer.from(encoded);
    assert.throws(() => grammar.validate(encoded), error => error instanceof WireReadError && error.code === code);
    const calls = metrics.parses;
    assert.throws(() => boundary.decode(encoded), error => error.code === 'fieldPreflight' && error.cause instanceof WireReadError && error.cause.code === code);
    assert.equal(metrics.parses, calls, '非法字段不能进入公开 parser。');
    assert.deepEqual(encoded, original);
  }
  return { grammar, boundary, metrics, body, encode, publicEncode: packet => serializer.createPacketBuffer(packet), publicDecode: body => publicParser.parsePacketBuffer(Buffer.from(body)), accepted, rejected, dispose: () => { metadataWriter.dispose();serializer.destroy(); publicParser.destroy(); boundary.dispose(); } };
}

function withPorts(run) { const port = ports(); try { return run(port); } finally { port.dispose(); } }

function slotPacket(item) { return { name: 'set_slot', params: { windowId: 0, stateId: 1, slot: 2, item } }; }

function slotPrefix(port) {
  const body = port.encode(slotPacket(emptyItem()));
  assert.equal(body[body.length - 1], 0);
  return body.subarray(0, -1);
}

function componentId(name) { return mappedId(data.protocol.types.SlotComponentType[1].mappings, name); }

function richItem() {
  const components = [
    { type: 'tool', data: { rules: [
      { blocks: { name: 'minecraft:mineable/pickaxe' }, speed: 2.5, correctDropForBlocks: true },
      { blocks: { ids: [] }, speed: undefined, correctDropForBlocks: undefined },
      { blocks: { ids: [0, 1] }, speed: 0.5, correctDropForBlocks: false },
    ], defaultMiningSpeed: 1, damagePerBlock: 1 } },
    { type: 'can_place_on', data: { predicates: [
      { blockSet: { blockIds: [] }, properties: [
        { name: 'axis', isExactMatch: true, value: { exactValue: 'y' } },
        { name: 'age', isExactMatch: false, value: { minValue: '0', maxValue: '7' } },
      ], nbt: { type: 'compound', value: { count: { type: 'int', value: 3 } } } },
      { blockSet: { name: 'minecraft:logs' }, properties: undefined, nbt: undefined },
      { blockSet: undefined, properties: [], nbt: undefined },
      { blockSet: { blockIds: [1, 2] }, properties: undefined, nbt: undefined },
    ], showTooltip: true } },
    { type: 'trim', data: {
      material: { data: { assetName: 'quartz', ingredientId: 1, overrideArmorAssets: [{ key: 'minecraft:iron', value: 'quartz_darker' }], description: text('材质') } },
      pattern: { data: { assetId: 'minecraft:sentry', templateItemId: 2, description: text('纹样'), decal: true } }, showInTooltip: true,
    } },
    { type: 'instrument', data: { data: { soundEvent: { data: { soundName: 'minecraft:block.note_block.harp', fixedRange: 16 } }, useDuration: 1, range: 32, description: text('乐器') } } },
    { type: 'jukebox_playable', data: { hasHolder: true, song: { data: { soundEvent: { soundId: 0 }, description: text('唱片'), lengthInSeconds: 3, comparatorOutput: 2 } }, showInTooltip: false } },
    { type: 'lore', data: [text('第一行'), undefined, text('第三行')] },
    { type: 'enchantments', data: { enchantments: [{ id: 0, level: 2 }, { id: 1, level: 3 }], showTooltip: true } },
    { type: 'container', data: { contents: [plainItem(), emptyItem()] } },
    { type: 'custom_data', data: { type: 'compound', value: { label: text('非空数据'), enabled: { type: 'byte', value: 1 } } } },
  ];
  return { itemCount: 1, itemId: data.itemsByName.stone.id, addedComponentCount: components.length, removedComponentCount: 2, components, removeComponents: [{ type: 'damage' }, { type: 'custom_name' }] };
}

after(() => { assert.equal(JSON.stringify(data.protocol), sourceSchema, '公开静态描述符不能被预检或候选编解码改写。'); });

test('player_info 的六项动作从行作用域返回包级，非空属性和聊天缓冲完整消费', () => withPorts(port => {
  const action = Object.fromEntries(['add_player', 'initialize_chat', 'update_game_mode', 'update_listed', 'update_latency', 'update_display_name'].map(name => [name, true]));
  const { parsed } = port.accepted({ name: 'player_info', params: { action, data: [
    { uuid, player: { name: 'PlayerOne', properties: [{ name: 'textures', value: 'first', signature: 'signed' }, { name: 'label', value: '值', signature: undefined }] }, chatSession: { uuid: secondUuid, publicKey: { expireTime: 123n, keyBytes: Buffer.from([1, 2, 3]), keySignature: Buffer.from([4, 5]) } }, gamemode: 1, listed: 1, latency: 12, displayName: text('玩家一') },
    { uuid: secondUuid, player: { name: 'PlayerTwo', properties: [] }, chatSession: undefined, gamemode: 0, listed: 0, latency: 34, displayName: undefined },
  ] } });
  assert.equal(parsed.data.params.data.length, 2);
  assert.equal(parsed.data.params.data[0].player.properties.length, 2);
  assert.deepEqual(parsed.data.params.data[0].chatSession.publicKey.keyBytes, Buffer.from([1, 2, 3]));
  assert.equal(parsed.data.params.data[1].latency, 34);
}));

test('player_info 保留未知位并只消费明确启用的 update_listed 分支', () => withPorts(port => {
  const { parsed } = port.accepted({ name: 'player_info', params: { action: { _value: 0xc8, update_listed: true }, data: [{ uuid, listed: 1 }, { uuid: secondUuid, listed: 0 }] } });
  assert.equal(parsed.data.params.action._value, 0xc8);
  assert.deepEqual(parsed.data.params.data.map(row => row.listed), [1, 0]);
}));

test('command_node 的节点 flags 与 properties flags 独立，redirect 与 suggestion 均按正确作用域消费', () => withPorts(port => {
  const nodes = [{ flags: { unused: 0, has_custom_suggestions: 0, has_redirect_node: 0, has_command: 0, command_node_type: 0 }, children: [1, 2, 3, 4] }];
  for (const [index, parser, min, max] of [[1, 'brigadier:float', -1.25, 4.5], [2, 'brigadier:double', -2.5, 8.125], [3, 'brigadier:integer', -3, 10], [4, 'brigadier:long', -4n, 12n]]) {
    nodes.push({ flags: { unused: 0, has_custom_suggestions: index % 2, has_redirect_node: 1, has_command: 1, command_node_type: 2 }, children: [], redirectNode: 0,
      extraNodeData: { name: 'argument' + index, parser, properties: { flags: { unused: 0, max_present: 1, min_present: 1 }, min, max }, suggestionType: index % 2 ? 'minecraft:ask_server' : undefined } });
  }
  const { parsed } = port.accepted({ name: 'declare_commands', params: { nodes, rootIndex: 0 } });
  assert.equal(parsed.data.params.nodes[1].extraNodeData.suggestionType, 'minecraft:ask_server');
  assert.equal(parsed.data.params.nodes[2].extraNodeData.suggestionType, undefined);
  assert.equal(parsed.data.params.nodes[4].extraNodeData.properties.min, -4n);
}));

test('command parser 六个合法无 properties 分支按 void 处理并继续消费 suggestion', () => withPorts(port => {
  const parsers = ['minecraft:style', 'minecraft:nbt_tag', 'minecraft:item_slots', 'minecraft:loot_table', 'minecraft:loot_predicate', 'minecraft:loot_modifier'];
  for (const parser of parsers) {
    const { parsed } = port.accepted({ name: 'declare_commands', params: { nodes: [{ flags: { unused: 0, has_custom_suggestions: 1, has_redirect_node: 0, has_command: 0, command_node_type: 2 }, children: [], extraNodeData: { name: 'argument', parser, suggestionType: 'minecraft:ask_server' } }], rootIndex: 0 } });
    assert.equal(parsed.data.params.nodes[0].extraNodeData.parser, parser);
    assert.equal(parsed.data.params.nodes[0].extraNodeData.suggestionType, 'minecraft:ask_server');
  }
}));

test('匿名 Slot 局部组件计数与非空复杂 holder、predicate、option、递归 container 分支完整消费', () => withPorts(port => {
  const { parsed } = port.accepted(slotPacket(richItem()));
  const item = parsed.data.params.item;
  assert.equal(item.components.length, 9);
  assert.equal(item.removeComponents.length, 2);
  assert.deepEqual(item.components[0].data.rules[1].blocks.ids, []);
  assert.deepEqual(item.components[1].data.predicates[0].blockSet.blockIds, []);
  assert.equal(item.components[1].data.predicates[0].properties[1].value.maxValue, '7');
  assert.equal(item.components[3].data.data.soundEvent.data.fixedRange, 16);
}));

test('trim、instrument 与 jukebox 引用、字符串及内联 sound 缺失 option 分支完整消费', () => withPorts(port => {
  for (const song of [
    { hasHolder: false, song: 'minecraft:test', showInTooltip: true },
    { hasHolder: true, song: { songId: 0 }, showInTooltip: false },
    { hasHolder: true, song: { data: { soundEvent: { data: { soundName: 'minecraft:test', fixedRange: undefined } }, description: text('唱片'), lengthInSeconds: 1, comparatorOutput: 1 } }, showInTooltip: true },
  ]) {
    const components = [
      { type: 'trim', data: { material: { materialId: 0 }, pattern: { patternId: 1 }, showInTooltip: false } },
      { type: 'instrument', data: { instrumentId: 0 } },
      { type: 'jukebox_playable', data: song },
    ];
    port.accepted(slotPacket({ ...plainItem(), addedComponentCount: 3, components }));
  }
}));

const metadataValues = [
  ['byte', -7], ['int', -123], ['long', 123n], ['float', 1.25], ['string', '非空文本'],
  ['component', text('消息')], ['optional_component', text('可选消息')], ['item_stack', richItem()], ['boolean', true],
  ['rotations', { pitch: 1, yaw: 2, roll: 3 }], ['block_pos', { x: -2, y: 64, z: 3 }], ['optional_block_pos', { x: 4, y: -32, z: -5 }],
  ['direction', 2], ['optional_uuid', uuid], ['block_state', 1], ['optional_block_state', 2],
  ['compound_tag', { type: 'compound', value: { value: { type: 'long', value: 13n } } }],
  ['particle', { type: 'vibration', data: { positionType: 'entity', position: { entityId: 7, entityEyeHeight: 1.5 }, ticks: 9 } }],
  ['particles', [{ type: 'angry_villager' }, { type: 'dust', data: { red: 1, green: 0.5, blue: 0.25, scale: 2 } }, { type: 'vibration', data: { positionType: 'block', position: { x: 1, y: 65, z: -2 }, ticks: 2 } }]],
  ['villager_data', { villagerType: 1, villagerProfession: 2, level: 3 }], ['optional_unsigned_int', 3], ['pose', 1], ['cat_variant', 2],
  ['wolf_variant', { variantData: { wildTexture: 'minecraft:wild', tameTexture: 'minecraft:tame', angryTexture: 'minecraft:angry', biome: { ids: [0, 1] } } }],
  ['frog_variant', 1], ['optional_global_pos', {dimension:'minecraft:overworld',position:{x:1,y:64,z:2}}],
  ['painting_variant', { variantData: { width: 2, height: 3, assetId: 'minecraft:painting', title: text('画作'), author: text('作者') } }],
  ['sniffer_state', 1], ['armadillo_state', 1], ['vector3', { x: 1, y: -2, z: 3 }], ['quaternion', { x: 0.1, y: 0.2, z: 0.3, w: 1 }],
];

for (const [type, value] of metadataValues) test('实体 metadata 非空分支：' + type, () => withPorts(port => {
  const { parsed, body } = port.accepted({ name: 'entity_metadata', params: { entityId: 7, metadata: [{ key: 1, type, value }] } });
  assert.equal(parsed.data.params.metadata[0].type, type);
  port.rejected(body.subarray(0, -1), 'truncated');
}));

test('31种 metadata 连续记录、尾随终止标记及缺失 option 互不污染', () => withPorts(port => {
  assert.equal(metadataValues.length, 31);
  const declared = Object.values(data.protocol.types.entityMetadataEntry[1].find(field => field.name === 'type').type[1].mappings);
  assert.deepEqual(metadataValues.map(([type]) => type).sort(), declared.sort());
  const metadata = metadataValues.map(([type, value], key) => ({ key, type, value }));
  for (const type of ['optional_component', 'optional_block_pos', 'optional_uuid', 'optional_global_pos']) metadata.push({ key: metadata.length, type, value: undefined });
  metadata.push({ key: metadata.length, type: 'wolf_variant', value: { variantId: 0 } });
  metadata.push({ key: metadata.length, type: 'wolf_variant', value: { variantData: { wildTexture: 'wild', tameTexture: 'tame', angryTexture: 'angry', biome: { name: 'minecraft:is_forest' } } } });
  metadata.push({ key: metadata.length, type: 'wolf_variant', value: { variantData: { wildTexture: 'wild', tameTexture: 'tame', angryTexture: 'angry', biome: { ids: [] } } } });
  metadata.push({ key: metadata.length, type: 'painting_variant', value: { variantId: 0 } });
  metadata.push({ key: metadata.length, type: 'painting_variant', value: { variantData: { width: 1, height: 1, assetId: 'painting', title: undefined, author: undefined } } });
  const { body, parsed } = port.accepted({ name: 'entity_metadata', params: { entityId: 8, metadata } });
  assert.equal(parsed.data.params.metadata.length, metadata.length);
  assert.equal(body[body.length - 1], 255);
  port.rejected(Buffer.concat([body, Buffer.from([0])]), 'trailingBytes');
}));

test('equipment 首项高位保持输入不变，非空 Slot 与空 Slot 连续读取后终止', () => withPorts(port => {
  const { body, parsed } = port.accepted({ name: 'entity_equipment', params: { entityId: 7, equipments: [{ slot: 0, item: richItem() }, { slot: 5, item: emptyItem() }] } });
  const prefixSize = varint(mappedId(data.protocol.play.toClient.types.packet[1][0].type[1].mappings, 'entity_equipment')).length + varint(7).length;
  assert.equal(body[prefixSize], 128);
  assert.deepEqual(parsed.data.params.equipments.map(item => item.slot), [0, 5]);
  port.rejected(body.subarray(0, -1), 'truncated');
  const single = port.encode({ name: 'entity_equipment', params: { entityId: 7, equipments: [{ slot: 0, item: emptyItem() }] } });
  single[prefixSize] |= 128;
  port.rejected(single, 'truncated');
  port.rejected(port.body('entity_equipment', [varint(0)]), 'truncated');
}));

test('非空 shaped recipe 的二维网格、每格 ingredient 及结果组件按局部宽高读取', () => withPorts(port => {
  const { parsed } = port.accepted({ name: 'declare_recipes', params: { recipes: [{ name: 'minecraft:test', type: 'minecraft:crafting_shaped', data: {
    group: 'test', category: 1, gridWidth: 2, gridHeight: 2,
    ingredients: [[[plainItem(), emptyItem()], [plainItem()]], [[emptyItem()], [plainItem()]]], result: richItem(), showNotification: true,
  } }] } });
  assert.equal(parsed.data.params.recipes[0].data.ingredients.length, 2);
  assert.equal(parsed.data.params.recipes[0].data.ingredients[0][0].length, 2);
}));

test('普通数组与匿名 Slot 的负组件计数在进入候选 parser 前拒绝', () => withPorts(port => {
  port.rejected(port.body('entity_destroy', [varint(-1)]), 'invalidCount');
  const prefix = slotPrefix(port);
  for (const [added, removed] of [[-1, 0], [0, -1], [-1, -1]]) {
    port.rejected(Buffer.concat([prefix, varint(1), varint(1), varint(added), varint(removed)]), 'invalidCount');
  }
  port.rejected(Buffer.concat([prefix, varint(1), varint(1), varint(1), varint(0)]), 'truncated');
}));

test('holder 与 holderSet 的负 header 在内联结构读取和候选 parser 前拒绝', () => withPorts(port => {
  const prefix = Buffer.concat([slotPrefix(port), varint(1), varint(1), varint(1), varint(0)]);
  for (const name of ['instrument', 'trim']) port.rejected(Buffer.concat([prefix, varint(componentId(name)), varint(-1)]), 'invalidHolder');
  port.rejected(Buffer.concat([prefix, varint(componentId('tool')), varint(1), varint(-1)]), 'invalidHolder');
  port.rejected(port.body('entity_metadata', [varint(0), Buffer.from([0]), varint(23), varint(-1), Buffer.from([255])]), 'invalidHolder');
}));

test('shaped recipe 已遍历的负宽高与巨大零高网格均在预算内拒绝', () => withPorts(port => {
  const prefix = [varint(1), string('minecraft:test'), varint(0), string(''), varint(0)];
  for (const [width, height] of [[-1, 0], [1, -1], [262145, 0]]) port.rejected(port.body('declare_recipes', [...prefix, varint(width), varint(height)]), 'invalidCount');
  port.rejected(port.body('declare_recipes', [...prefix, varint(262144), varint(0), varint(0), Buffer.from([0])]), 'nodeLimit');
  const limited = port.body('declare_recipes', [...prefix, varint(512), varint(0), varint(0), Buffer.from([0])]);
  assert.throws(() => port.grammar.validate(limited, { maxSteps: 128 }), error => error instanceof WireReadError && error.code === 'stepLimit');
}));

test('metadata 非零 boolean 与 option 按 Java 1.21.1 真值消费，未提供 true 分支载荷拒绝', () => withPorts(port => {
  for (const marker of [2, 255]) {
    const booleanBody = port.body('entity_metadata', [varint(0), Buffer.from([0]), varint(8), Buffer.from([marker, 255])]);
    assert.equal(port.grammar.validate(booleanBody).size, booleanBody.length);
    assert.equal(port.boundary.decode(booleanBody).data.params.metadata[0].value, true);
    const optionalBody = port.body('entity_metadata', [varint(0), Buffer.from([0]), varint(6), Buffer.from([marker, 8, 0, 1, 120, 255])]);
    assert.equal(port.grammar.validate(optionalBody).size, optionalBody.length);
    assert.deepEqual(port.boundary.decode(optionalBody).data.params.metadata[0].value, text('x'));
    port.rejected(port.body('entity_metadata', [varint(0), Buffer.from([0]), varint(6), Buffer.from([marker])]), 'truncated');
  }
}));

test('metadata 字符串负长度、缺失布尔与截断固定宽字段在候选前拒绝', () => withPorts(port => {
  port.rejected(port.body('entity_metadata', [varint(0), Buffer.from([0]), varint(4), varint(-1), Buffer.from([255])]), 'invalidLength');
  port.rejected(port.body('entity_metadata', [varint(0), Buffer.from([0]), varint(8)]), 'truncated');
  port.rejected(port.body('entity_metadata', [varint(0), Buffer.from([0]), varint(29), Buffer.alloc(11)]), 'truncated');
}));

test('合法非最短 VarInt 与浮点 NaN 不采用全包重编码相等判据', () => withPorts(port => {
  const body = port.body('entity_destroy', [varint(1), Buffer.from([128, 0])]);
  assert.equal(port.grammar.validate(body).size, body.length);
  assert.deepEqual(port.boundary.decode(body).data.params.entityIds, [0]);
  const { parsed } = port.accepted({ name: 'entity_metadata', params: { entityId: 0, metadata: [{ key: 0, type: 'float', value: NaN }] } });
  assert.ok(Number.isNaN(parsed.data.params.metadata[0].value));
}));

test('真实64位 metadata VarLong 完整预检并按路径恢复 BigInt，公开候选的截断与错编码单独拒绝', t => withPorts(port => {
  const observations = [];
  for (const value of [1n << 40n, -123n, -(1n << 63n), (1n << 63n) - 1n]) {
    const payload = varlong(value);
    const body = port.body('entity_metadata', [varint(0), Buffer.from([0]), varint(2), payload, Buffer.from([255])]);
    const original = Buffer.from(body);
    const snapshot = port.grammar.validate(body);
    assert.equal(snapshot.size, body.length);
    assert.equal(snapshot.varLongs.length, 1);
    assert.deepEqual(snapshot.varLongs[0].path, ['params', 'metadata', 0, 'value']);
    assert.equal(snapshot.varLongs[0].value, value);
    assert.equal(snapshot.varLongs[0].size, payload.length);
    port.rejected(port.body('entity_metadata',[varint(0),Buffer.from([0]),varint(2),payload.subarray(0,-1)]),'truncated');
    assert.deepEqual(body.subarray(snapshot.varLongs[0].offset, snapshot.varLongs[0].offset + payload.length), payload);
    const raw = port.publicDecode(body).data.params.metadata[0].value;
    assert.notEqual(BigInt(raw), value);
    const parsed = port.boundary.decode(body).data.params.metadata[0].value;
    assert.equal(parsed, value);
    assert.deepEqual(body, original);
    observations.push({ wireValue: String(value), candidateValue: String(raw), boundaryValue: String(parsed) });
  }
  const longPacket = value => ({ name: 'entity_metadata', params: { entityId: 0, metadata: [{ key: 0, type: 'long', value }] } });
  assert.throws(() => port.publicEncode(longPacket(1n << 40n)), TypeError);
  assert.throws(() => port.boundary.encode(longPacket(1n << 40n)), error => error.code === 'encodeFailed' && error.cause instanceof TypeError);
  for(const [value,hex,encodedValue] of [[2**40+128,'580000028001ff',128n],[-123,'5800000285ffffff0fff',4294967173n]]) {
    const candidate=port.publicEncode(longPacket(value));
    assert.deepEqual(candidate,Buffer.from(hex,'hex'));
    assert.equal(port.grammar.validate(candidate).varLongs[0].value,encodedValue);
    assert.notEqual(encodedValue,BigInt(value));
    assert.throws(()=>port.boundary.encode(longPacket(value)),error=>error.code==='encodeFailed'&&error.cause instanceof WireWriteError&&error.cause.code==='invalidI64');
  }
  const recovered=port.encode(longPacket(123n));
  assert.equal(port.boundary.decode(recovered).data.params.metadata[0].value,123n);
  assert.deepEqual(port.encode(longPacket(123n)),recovered);
  t.diagnostic(JSON.stringify({ caseId: 'candidate-varlong-32-bit', admissionAccepted: false, observations }));
}));

test('候选内联 holder 缺口：非零分配揭示遗漏00，预检在编码产物及 parser 前拒绝', t => withPorts(port => {
  const component = { type: 'instrument', data: { data: { soundEvent: { soundId: 0 }, useDuration: 1, range: 2, description: text('x') } } };
  const packet = slotPacket({ ...plainItem(), addedComponentCount: 1, components: [component] });
  const prefix = Buffer.concat([slotPrefix(port), varint(1), varint(data.itemsByName.stone.id), varint(1), varint(0), varint(componentId('instrument'))]);
  const good = port.encode(packet);
  assert.equal(good[prefix.length], 0);
  assert.equal(port.grammar.validate(good).size, good.length);
  const poisoned = withFilledAllocation(0x55, () => port.publicEncode(packet));
  assert.equal(poisoned.length, good.length);
  assert.equal(poisoned[prefix.length], 0x55);
  assert.deepEqual(poisoned.subarray(prefix.length + 1), good.subarray(prefix.length + 1));
  port.rejected(poisoned, 'trailingBytes');
  assert.throws(() => withFilledAllocation(0x55, () => port.boundary.encode(packet)), error => error.code === 'fieldPreflight' && error.cause.code === 'trailingBytes');
  t.diagnostic(JSON.stringify({ caseId: 'candidate-inline-holder-unwritten-header', admissionAccepted: false, expectedHeader: 0, allocatedHeader: 0x55 }));
}));
