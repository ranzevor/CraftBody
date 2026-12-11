import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import protocol from 'minecraft-protocol';
import minecraftData from 'minecraft-data';
import { createWireEncoder } from '../../../src/adapters/minecraft/wireEncoder.js';
import { createWirePreflight } from '../../../src/adapters/minecraft/wirePreflight.js';
import { createPacketBoundary } from '../../../src/adapters/minecraft/packetBoundary.js';

const version = '1.21.1';
const data = minecraftData(version);
const schemaBefore = JSON.stringify(data.protocol);
const uuid = '01234567-89ab-4cde-8123-456789abcdef';
const secondUuid = 'fedcba98-7654-4321-8123-456789abcdef';
const text = value => ({ type: 'string', value });
const emptyItem = () => ({ itemCount: 0 });
const plainItem = () => ({ itemCount: 1, itemId: data.itemsByName.stone.id, addedComponentCount: 0, removedComponentCount: 0, components: [], removeComponents: [] });
const states = ['handshaking', 'status', 'login', 'configuration', 'play'];
const directions = ['toServer', 'toClient'];
const counts = { 'handshaking/toServer': 2, 'handshaking/toClient': 0, 'status/toServer': 2, 'status/toClient': 2, 'login/toServer': 5, 'login/toClient': 6, 'configuration/toServer': 10, 'configuration/toClient': 17, 'play/toServer': 58, 'play/toClient': 124 };

function catalog(state, direction) {
  const local = data.protocol[state][direction].types;
  const fields = local.packet[1];
  const mapping = fields.find(field => field.name === 'name').type[1].mappings;
  const branches = fields.find(field => field.name === 'params').type[1].fields;
  return { types: { ...data.protocol.types, ...local }, mapping, branches };
}

function mappedId(mapping, name) {
  const pair = Object.entries(mapping).find(([, value]) => value === name);
  assert.ok(pair, '公开映射缺少名称：' + name);
  return Number(pair[0]);
}

function varint(value) {
  value >>>= 0;
  const bytes = [];
  do { const byte = value & 127; value >>>= 7; bytes.push(value ? byte | 128 : byte); } while (value);
  return Buffer.from(bytes);
}

function expectedPacket(port, name, paramsHex) {
  return Buffer.concat([varint(mappedId(port.mapping, name)), Buffer.from(paramsHex.replaceAll(' ', ''), 'hex')]);
}

function withFilledAllocation(fill, run) {
  const previous = Buffer.allocUnsafe;
  Buffer.allocUnsafe = size => Buffer.alloc(size, fill);
  try { return run(); } finally { Buffer.allocUnsafe = previous; }
}

function ports(state = 'play', direction = 'toClient') {
  const { types, mapping, branches } = catalog(state, direction);
  const writer = createWireEncoder({ types, root: 'packet' });
  const grammar = createWirePreflight({ types, root: 'packet' });
  const boundary = createPacketBoundary({ state, direction, data, createDeserializer: protocol.createDeserializer });
  const serializer = protocol.createSerializer({ state, isServer: direction === 'toClient', version });
  const parser = protocol.createDeserializer({ state, isServer: direction === 'toServer', version, noErrorLogging: true });
  function encode(packet) {
    const before = structuredClone(packet);
    const body = writer.encode(packet);
    let canonical=packet;
    if(state==='play'&&direction==='toClient'&&['initialize_world_border','world_border_lerp_size'].includes(packet.name)){
      assert.equal(packet.params.speed,0,'原公开VarInt目录只参与零时长基线；非零时长使用官方VarLong参考。');
      canonical={...packet,params:{...packet.params,speed:0n}};
    }
    assert.deepEqual(boundary.encode(canonical), body, '默认包体边界使用自有编码器。');
    assert.ok(Buffer.isBuffer(body));
    assert.deepEqual(structuredClone(packet), before);
    assert.deepEqual(writer.encode(packet), body, '同一输入重复编码应产生相同字节。');
    assert.equal(grammar.validate(body).size, body.length);
    return body;
  }
  function decode(body) { return parser.parsePacketBuffer(Buffer.from(body)); }
  function compare(packet) {
    const body = encode(packet);
    // 原候选内联 holder 没有写00；这里只以零填充获得其已知合法wire字节。
    let referencePacket = packet;
    if (packet.name === 'entity_metadata') {
      referencePacket = { ...packet, params: { ...packet.params, metadata: packet.params.metadata.map(entry => {
        if (entry.type !== 'long' || typeof entry.value !== 'bigint') return entry;
        assert.ok(entry.value >= 0n && entry.value <= 2147483647n, '候选仅参与正32位VarLong基线比较；其他值使用独立字节夹具。');
        return { ...entry, value: Number(entry.value) };
      }) } };
    }
    const global=packet.name==='entity_metadata'&&packet.params.metadata.some(entry=>entry.type==='optional_global_pos'&&entry.value!==undefined&&entry.value!==null);
    if(global){
      const keep=entry=>entry.type!=='optional_global_pos'||entry.value===undefined||entry.value===null;
      const baseline={...packet,params:{...packet.params,metadata:packet.params.metadata.filter(keep)}};
      const referenceBaseline={...referencePacket,params:{...referencePacket.params,metadata:referencePacket.params.metadata.filter(keep)}};
      assert.deepEqual(writer.encode(baseline),withFilledAllocation(0,()=>serializer.createPacketBuffer(referenceBaseline)));
    }else{const reference=withFilledAllocation(0,()=>serializer.createPacketBuffer(referencePacket));assert.deepEqual(body,reference,packet.name);}
    const parsed=global?boundary.decode(body):decode(body);
    if(global)for(const [index,row] of packet.params.metadata.entries())if(row.type==='optional_global_pos'&&row.value!==undefined&&row.value!==null)assert.deepEqual(parsed.data.params.metadata[index].value,row.value);
    assert.equal(parsed.data.name, packet.name);
    assert.equal(parsed.metadata.size, body.length, packet.name);
    return { body, parsed };
  }
  return { types, mapping, branches, writer, grammar, encode, decode, compare, rawEncode: packet => serializer.createPacketBuffer(packet), dispose: () => { writer.dispose(); boundary.dispose(); serializer.destroy(); parser.destroy(); } };
}

function withPorts(run, state = 'play', direction = 'toClient') { const port = ports(state, direction); try { return run(port); } finally { port.dispose(); } }
function slotPacket(item) { return { name: 'set_slot', params: { windowId: 0, stateId: 1, slot: 2, item } }; }

function nativeSample(name) {
  if (['i64', 'varlong'].includes(name)) return 0n;
  if (name === 'UUID') return '01234567-89ab-4cde-8123-456789abcdef';
  if (name === 'bool') return false;
  if (name === 'string') return '';
  if (name === 'restBuffer') return Buffer.alloc(0);
  if (name === 'anonymousNbt') return { type: 'compound', value: {} };
  if (name === 'packedChunkPos') return { x: 0, z: 0 };
  if (['void', 'anonOptionalNbt'].includes(name)) return undefined;
  if (['u8', 'i8', 'i16', 'u16', 'i32', 'f32', 'f64', 'varint', 'optvarint'].includes(name)) return 0;
  throw new Error('没有明确原生类型夹具：' + name);
}

function scopeValue(path, scopes) {
  const fields = String(path).split('/');
  let level = 0;
  while (fields[0] === '..') { level += 1; fields.shift(); }
  let value = scopes[level];
  for (const field of fields) value = value?.[field];
  return value;
}

// 默认夹具覆盖全部具名包；非空集合、可选分支和业务条件另行验证。
function sample(type, types, scopes = [], depth = 0) {
  if (depth > 64) throw new Error('夹具类型递归超过上限。');
  if (typeof type === 'string') {
    if (types[type] === 'native' || !Object.hasOwn(types, type)) return nativeSample(type);
    return sample(types[type], types, scopes, depth + 1);
  }
  if (!type) return undefined;
  const [kind, args] = type;
  if (kind === 'container') {
    const value = {};
    const inner = [value, ...scopes];
    for (const field of args) {
      const generated = sample(field.type, types, inner, depth + 1);
      if (field.anon) { if (generated && typeof generated === 'object') Object.assign(value, generated); }
      else value[field.name] = generated;
    }
    return value;
  }
  if (kind === 'mapper') return Object.values(args.mappings)[0];
  if (kind === 'switch') {
    const key = String(scopeValue(args.compareTo, scopes));
    return sample(Object.hasOwn(args.fields, key) ? args.fields[key] : args.default, types, scopes, depth + 1);
  }
  if (kind === 'option') return undefined;
  if (kind === 'array' || kind === 'buffer') {
    const count = typeof args.count === 'number' ? args.count : args.count ? Number(scopeValue(args.count, scopes) ?? 0) : 0;
    if (!Number.isSafeInteger(count) || count < 0 || count > (kind === 'array' ? 16 : 4096)) throw new Error('夹具集合长度超过上限。');
    return kind === 'buffer' ? Buffer.alloc(count) : Array.from({ length: count }, () => sample(args.type, types, scopes, depth + 1));
  }
  if (kind === 'pstring') return '';
  if (kind === 'bitfield') return Object.fromEntries(args.map(field => [field.name, 0]));
  if (kind === 'bitflags') return { _value: 0 };
  if (kind === 'entityMetadataLoop') return [];
  if (kind === 'topBitSetTerminatedArray') return [sample(args.type, types, scopes, depth + 1)];
  if (kind === 'registryEntryHolder') return { [args.baseName]: 0 };
  if (kind === 'registryEntryHolderSet') return { [args.otherwise.name]: [] };
  throw new Error('没有明确结构夹具：' + kind);
}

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

after(() => { assert.equal(JSON.stringify(data.protocol), schemaBefore, '自有编码器及组合codec不能修改公开schema。'); });

test('全部226默认包在九个有效方向与公开serializer精确字节一致且parser完整消费', async t => {
  let covered = 0;
  let scopes = 0;
  for (const state of states) for (const direction of directions) {
    const declared = catalog(state, direction);
    const names = Object.values(declared.mapping);
    assert.equal(names.length, counts[state + '/' + direction]);
    if (!names.length) continue;
    await t.test(state + '/' + direction, () => withPorts(port => {
      for (const name of names) {
        const packet = { name, params: sample(port.branches[name], port.types) ?? {} };
        const { parsed } = port.compare(packet);
        assert.equal(mappedId(port.mapping, parsed.data.name), mappedId(port.mapping, name));
        covered += 1;
      }
      scopes += 1;
    }, state, direction));
  }
  assert.equal(covered, 226);
  assert.equal(scopes, 9);
});

test('握手的版本、UTF8主机、u16端口与状态具有独立固定字节', () => withPorts(port => {
  const packet = { name: 'set_protocol', params: { protocolVersion: 767, serverHost: 'localhost', serverPort: 25565, nextState: 2 } };
  const body = port.compare(packet).body;
  assert.deepEqual(body, Buffer.from('00ff05096c6f63616c686f737463dd02', 'hex'));
}, 'handshaking', 'toServer'));

test('状态ping的signed64定宽整数具有独立固定字节', () => {
  for (const direction of directions) withPorts(port => {
    const { body } = port.compare({ name: 'ping', params: { time: -2n } });
    assert.deepEqual(body, expectedPacket(port, 'ping', 'fffffffffffffffe'));
  }, 'status', direction);
});

test('登录玩家与属性的非空及缺失签名分支在两个方向组合', () => {
  withPorts(port => {
    const { parsed } = port.compare({ name: 'login_start', params: { username: 'PlayerOne', playerUUID: uuid } });
    assert.equal(parsed.data.params.username, 'PlayerOne');
    assert.equal(parsed.data.params.playerUUID, uuid);
  }, 'login', 'toServer');
  withPorts(port => {
    const { parsed } = port.compare({ name: 'success', params: { uuid, username: 'PlayerOne', properties: [{ name: 'textures', value: 'value', signature: 'signed' }, { name: 'label', value: '值', signature: undefined }], strictErrorHandling: true } });
    assert.equal(parsed.data.params.properties.length, 2);
    assert.equal(parsed.data.params.strictErrorHandling, true);
  }, 'login', 'toClient');
});

test('configuration两方向自定义载荷及客户端非空注册NBT可由公开parser消费', () => {
  for (const direction of directions) withPorts(port => {
    const { parsed } = port.compare({ name: 'custom_payload', params: { channel: 'minecraft:test', data: Buffer.from([1, 2, 3, 255]) } });
    assert.deepEqual(parsed.data.params.data, Buffer.from([1, 2, 3, 255]));
  }, 'configuration', direction);
  withPorts(port => {
    const { parsed } = port.compare({ name: 'registry_data', params: { id: 'minecraft:dimension_type', entries: [{ key: 'minecraft:overworld', value: { type: 'compound', value: { height: { type: 'int', value: 384 } } } }, { key: 'minecraft:test', value: undefined }] } });
    assert.equal(parsed.data.params.entries.length, 2);
    assert.equal(parsed.data.params.entries[0].value.value.height.value, 384);
  }, 'configuration', 'toClient');
});

test('play服务端普通UTF8与窗口Slot在非空请求中保持协议内容', () => withPorts(port => {
  const { body, parsed } = port.compare({ name: 'chat_command', params: { command: 'A\0😀' } });
  assert.deepEqual(body, expectedPacket(port, 'chat_command', '064100f09f9880'));
  assert.equal(parsed.data.params.command, 'A\0😀');
  const click = port.compare({ name: 'window_click', params: { windowId: 0, stateId: 1, slot: 2, mouseButton: 0, mode: 0, changedSlots: [{ location: 2, item: richItem() }, { location: 3, item: emptyItem() }], cursorItem: plainItem() } });
  assert.equal(click.parsed.data.params.changedSlots.length, 2);
}, 'play', 'toServer'));

test('player_info行级相对action、非空聊天缓冲与未知标记位正确编码', () => withPorts(port => {
  const action = Object.fromEntries(['add_player', 'initialize_chat', 'update_game_mode', 'update_listed', 'update_latency', 'update_display_name'].map(name => [name, true]));
  const { parsed } = port.compare({ name: 'player_info', params: { action, data: [
    { uuid, player: { name: 'PlayerOne', properties: [{ name: 'textures', value: 'first', signature: 'signed' }] }, chatSession: { uuid: secondUuid, publicKey: { expireTime: -123n, keyBytes: Buffer.from([1, 2, 3]), keySignature: Buffer.from([4, 5]) } }, gamemode: 1, listed: 1, latency: 12, displayName: text('玩家一') },
    { uuid: secondUuid, player: { name: 'PlayerTwo', properties: [] }, chatSession: undefined, gamemode: 0, listed: 0, latency: 34, displayName: undefined },
  ] } });
  assert.equal(parsed.data.params.data[0].player.name, 'PlayerOne');
  assert.equal(parsed.data.params.data[1].latency, 34);
  const unknown = port.compare({ name: 'player_info', params: { action: { _value: 0xc8, update_listed: true }, data: [{ uuid, listed: 1 }] } });
  assert.equal(unknown.parsed.data.params.action._value, 0xc8);
}));

test('commands保留两层flags、redirect、数值边界与合法无properties parser', () => withPorts(port => {
  const nodes = [{ flags: { unused: 0, has_custom_suggestions: 0, has_redirect_node: 0, has_command: 0, command_node_type: 0 }, children: [1] }];
  for (const [parser, min, max] of [['brigadier:float', -1.25, 4.5], ['brigadier:double', -2.5, 8.125], ['brigadier:integer', -3, 10], ['brigadier:long', -4n, 12n]]) {
    nodes.push({ flags: { unused: 0, has_custom_suggestions: 1, has_redirect_node: 1, has_command: 1, command_node_type: 2 }, children: [], redirectNode: 0, extraNodeData: { name: 'argument', parser, properties: { flags: { unused: 0, max_present: 1, min_present: 1 }, min, max }, suggestionType: 'minecraft:ask_server' } });
  }
  for (const parser of ['minecraft:style', 'minecraft:nbt_tag', 'minecraft:item_slots', 'minecraft:loot_table', 'minecraft:loot_predicate', 'minecraft:loot_modifier']) {
    nodes.push({ flags: { unused: 0, has_custom_suggestions: 1, has_redirect_node: 0, has_command: 0, command_node_type: 2 }, children: [], extraNodeData: { name: 'argument', parser, suggestionType: 'minecraft:ask_server' } });
  }
  const { parsed } = port.compare({ name: 'declare_commands', params: { nodes, rootIndex: 0 } });
  assert.equal(parsed.data.params.nodes.length, 11);
  assert.equal(parsed.data.params.nodes[10].extraNodeData.suggestionType, 'minecraft:ask_server');
}));

test('匿名Slot的九类复杂组件、内联/引用holder、header1空集合及移除计数完整编码', () => withPorts(port => {
  const { parsed } = port.compare(slotPacket(richItem()));
  assert.equal(parsed.data.params.item.components.length, 9);
  assert.equal(parsed.data.params.item.removeComponents.length, 2);
  assert.deepEqual(parsed.data.params.item.components[0].data.rules[1].blocks.ids, []);
  assert.deepEqual(parsed.data.params.item.components[1].data.predicates[0].blockSet.blockIds, []);
  for (const song of [{ hasHolder: false, song: 'minecraft:test', showInTooltip: true }, { hasHolder: true, song: { songId: 0 }, showInTooltip: false }]) {
    const components = [{ type: 'trim', data: { material: { materialId: 0 }, pattern: { patternId: 1 }, showInTooltip: false } }, { type: 'instrument', data: { instrumentId: 0 } }, { type: 'jukebox_playable', data: song }];
    port.compare(slotPacket({ ...plainItem(), addedComponentCount: 3, components }));
  }
}));

for (const [type, value] of metadataValues) test('metadata编码的非空分支：' + type, () => withPorts(port => {
  const { body, parsed } = port.compare({ name: 'entity_metadata', params: { entityId: 7, metadata: [{ key: 1, type, value }] } });
  assert.equal(parsed.data.params.metadata[0].type, type);
  assert.equal(body[body.length - 1], 255);
}));

test('31种metadata、缺失options与holder引用组成一个完整终止数组', () => withPorts(port => {
  assert.equal(metadataValues.length, 31);
  const declared = Object.values(data.protocol.types.entityMetadataEntry[1].find(field => field.name === 'type').type[1].mappings);
  assert.deepEqual(metadataValues.map(([type]) => type).sort(), declared.sort());
  const metadata = metadataValues.map(([type, value], key) => ({ key, type, value }));
  for (const type of ['optional_component', 'optional_block_pos', 'optional_uuid', 'optional_global_pos']) metadata.push({ key: metadata.length, type, value: undefined });
  metadata.push({ key: metadata.length, type: 'wolf_variant', value: { variantId: 0 } });
  metadata.push({ key: metadata.length, type: 'painting_variant', value: { variantId: 0 } });
  const { body, parsed } = port.compare({ name: 'entity_metadata', params: { entityId: 8, metadata } });
  assert.equal(parsed.data.params.metadata.length, metadata.length);
  assert.equal(body[body.length - 1], 255);
}));

test('equipment高位、空Slot与终止槽位具有独立字节，复杂装备保持输入不变', () => withPorts(port => {
  const simple = { name: 'entity_equipment', params: { entityId: 7, equipments: [{ slot: 0, item: emptyItem() }, { slot: 5, item: emptyItem() }] } };
  const { body } = port.compare(simple);
  assert.deepEqual(body, Buffer.from('5b0780000500', 'hex'));
  const rich = port.compare({ name: 'entity_equipment', params: { entityId: 7, equipments: [{ slot: 0, item: richItem() }, { slot: 5, item: emptyItem() }] } });
  assert.deepEqual(rich.parsed.data.params.equipments.map(entry => entry.slot), [0, 5]);
}));

test('非空shaped recipe按宽高、每格ingredient及复杂结果编码', () => withPorts(port => {
  const { parsed } = port.compare({ name: 'declare_recipes', params: { recipes: [{ name: 'minecraft:test', type: 'minecraft:crafting_shaped', data: { group: 'test', category: 1, gridWidth: 2, gridHeight: 2, ingredients: [[[plainItem(), emptyItem()], [plainItem()]], [[emptyItem()], [plainItem()]]], result: richItem(), showNotification: true } }] } });
  assert.equal(parsed.data.params.recipes[0].data.ingredients[0][0].length, 2);
}));

test('自有内联holder显式写00，在0x55分配下字节稳定；原候选缺陷独立保留', t => withPorts(port => {
  const components = [{ type: 'instrument', data: { data: { soundEvent: { soundId: 0 }, useDuration: 1, range: 2, description: text('x') } } }];
  const packet = slotPacket({ ...plainItem(), itemId: 1, addedComponentCount: 1, components });
  const expected = Buffer.from('1500010002010101002800013f8000004000000008000178', 'hex');
  const own = withFilledAllocation(0x55, () => port.writer.encode(packet));
  assert.deepEqual(own, expected);
  assert.equal(port.decode(own).metadata.size, own.length);
  const raw = withFilledAllocation(0x55, () => port.rawEncode(packet));
  const headerOffset = 10;
  assert.equal(own[headerOffset], 0);
  assert.equal(raw[headerOffset], 0x55);
  assert.notDeepEqual(raw, expected);
  t.diagnostic(JSON.stringify({ caseId: 'inline-holder-own-vs-candidate', candidateAccepted: false, ownHeader: own[headerOffset], rawHeader: raw[headerOffset] }));
}));

test('metadata后接字段的合成root具有独立00ff7f字节，终止标记不跳过尾字段', () => {
  const types = { ...data.protocol.types, packet: ['container', [{ name: 'entityId', type: 'varint' }, { name: 'metadata', type: 'entityMetadata' }, { name: 'tail', type: 'u8' }]] };
  const writer = createWireEncoder({ types, root: 'packet' });
  assert.deepEqual(writer.encode({ entityId: 0, metadata: [], tail: 127 }), Buffer.from('00ff7f', 'hex'));
  assert.deepEqual(writer.encode({ entityId: 0, metadata: [{ key: 2, type: 'byte', value: -1 }], tail: 127 }), Buffer.from('000200ffff7f', 'hex'));
});

test('signed64 VarLong实际包具有独立固定字节，原parser丢位与边界正确值分开核验', t => withPorts(port => {
  const boundary = createPacketBoundary({ state: 'play', direction: 'toClient', data, createDeserializer: protocol.createDeserializer });
  const observations = [];
  try {
    for (const [value, payload] of [[1n << 40n, '808080808020'], [-123n, '85ffffffffffffffff01'], [-(1n << 63n), '80808080808080808001'], [(1n << 63n) - 1n, 'ffffffffffffffff7f']]) {
      const body = port.encode({ name: 'entity_metadata', params: { entityId: 0, metadata: [{ key: 0, type: 'long', value }] } });
      assert.deepEqual(body, Buffer.from('58000002' + payload + 'ff', 'hex'));
      const raw = port.decode(body).data.params.metadata[0].value;
      assert.notEqual(BigInt(raw), value);
      const corrected = boundary.decode(body).data.params.metadata[0].value;
      assert.equal(corrected, value);
      observations.push({ expected: String(value), raw: String(raw), corrected: String(corrected) });
    }
  } finally { boundary.dispose(); }
  t.diagnostic(JSON.stringify({ caseId: 'varlong-own-vs-candidate', candidateAccepted: false, observations }));
}));

const nbtCases = [
  [{ type: 'byte', value: -128 }, '0180'],
  [{ type: 'short', value: -2 }, '02fffe'],
  [{ type: 'int', value: -3 }, '03fffffffd'],
  [{ type: 'long', value: -4n }, '04fffffffffffffffc'],
  [{ type: 'float', value: 1.5 }, '053fc00000'],
  [{ type: 'double', value: -2.5 }, '06c004000000000000'],
  [{ type: 'byteArray', value: [-128, -1, 0, 127] }, '070000000480ff007f'],
  [text('x'), '08000178'],
  [{ type: 'list', value: { type: 'int', value: [1, -2] } }, '09030000000200000001fffffffe'],
  [{ type: 'compound', value: { x: { type: 'byte', value: 1 } } }, '0a010001780100'],
  [{ type: 'intArray', value: [1, -2] }, '0b0000000200000001fffffffe'],
  [{ type: 'longArray', value: [1n, -2n] }, '0c000000020000000000000001fffffffffffffffe'],
];

for (const [nbt, bytes] of nbtCases) test('NBT载荷的独立字节：' + nbt.type, () => withPorts(port => {
  const { body } = port.compare({ name: 'nbt_query_response', params: { transactionId: 0, nbt } });
  assert.deepEqual(body, Buffer.from('6e00' + bytes, 'hex'));
}));

test('NBT modified UTF8的NUL、补充字符与孤立代理项具有独立字节', () => withPorts(port => {
  for (const [value, payload] of [['\0', '080002c080'], ['😀', '080006eda0bdedb880'], ['A\0😀', '08000941c080eda0bdedb880'], ['\ud800', '080003eda080']]) {
    const body = port.encode({ name: 'nbt_query_response', params: { transactionId: 0, nbt: text(value) } });
    assert.deepEqual(body, Buffer.from('6e00' + payload, 'hex'));
  }
  const nbt = { type: 'compound', value: { ['A\0😀']: text('é\0😀') } };
  const body = port.encode({ name: 'nbt_query_response', params: { transactionId: 0, nbt } });
  assert.deepEqual(body, Buffer.from('6e000a08000941c080eda0bdedb880000ac3a9c080eda0bdedb88000', 'hex'));
}));

test('原候选NBT普通UTF8与Java modified UTF8文本差异单独表征', t => withPorts(port => {
  const packet = { name: 'nbt_query_response', params: { transactionId: 0, nbt: text('😀') } };
  const body = port.encode(packet);
  const raw = withFilledAllocation(0, () => port.rawEncode(packet));
  assert.deepEqual(raw, Buffer.from('6e00080004f09f9880', 'hex'));
  assert.deepEqual(body, Buffer.from('6e00080006eda0bdedb880', 'hex'));
  assert.notEqual(port.decode(body).data.params.nbt.value, packet.params.nbt.value);
  t.diagnostic(JSON.stringify({ caseId: 'candidate-nbt-standard-utf8', candidateAccepted: false, expectedHex: body.toString('hex'), candidateHex: raw.toString('hex') }));
}));

test('原候选NBT名称解码碰撞覆盖不同wire字段，完整消费不能证明文本保真', t => withPorts(port => {
  const nbt = { type: 'compound', value: { ['\ud800']: { type: 'byte', value: 1 }, ['\udc00']: { type: 'byte', value: 2 } } };
  const packet = { name: 'nbt_query_response', params: { transactionId: 0, nbt } };
  const body = port.encode(packet);
  assert.deepEqual(body, Buffer.from('6e000a010003eda08001010003edb0800200', 'hex'));
  const parsed = port.decode(body);
  assert.equal(parsed.metadata.size, body.length);
  const fields = parsed.data.params.nbt.value;
  assert.deepEqual(Object.keys(fields), ['\ufffd'.repeat(3)]);
  assert.equal(fields['\ufffd'.repeat(3)].value, 2);
  assert.deepEqual(Object.keys(nbt.value), ['\ud800', '\udc00']);
  t.diagnostic(JSON.stringify({ caseId: 'candidate-nbt-name-collision', candidateAccepted: false, wireNames: Object.keys(nbt.value), parsedNames: Object.keys(fields) }));
}));

test('必需NBT缺失拒绝，显式end与optional缺失按独立00字节编码', () => {
  const required = createWireEncoder({ types: data.protocol.types, root: 'anonymousNbt' });
  const optional = createWireEncoder({ types: data.protocol.types, root: 'anonOptionalNbt' });
  for (const value of [null, undefined]) assert.throws(() => required.encode(value));
  assert.deepEqual(required.encode({ type: 'end', value: undefined }), Buffer.from([0]));
  assert.deepEqual(optional.encode(undefined), Buffer.from([0]));
  assert.deepEqual(optional.encode(null), Buffer.from([0]));
});

test('packed position的signed26/12位与bitflags未知位有独立固定字节', () => {
  const position = createWireEncoder({ types: data.protocol.types, root: 'position' });
  assert.deepEqual(position.encode({ x: -1, y: -3, z: 2 }), Buffer.from('ffffffc000002ffd', 'hex'));
  withPorts(port => {
    const packet = { name: 'position', params: { x: 0, y: 0, z: 0, yaw: 0, pitch: 0, flags: { _value: 0x85, x: true, z: true }, teleportId: 1 } };
    const { body, parsed } = port.compare(packet);
    assert.equal(body[body.length - 2], 0x85);
    assert.equal(parsed.data.params.flags._value, 0x85);
  });
});

test('数组局部计数不一致、负计数、空equipment与越界标量编码拒绝', () => withPorts(port => {
  for (const item of [{ ...plainItem(), addedComponentCount: -1 }, { ...plainItem(), removedComponentCount: -1 }, { ...plainItem(), addedComponentCount: 1 }, { ...plainItem(), removedComponentCount: 1 }]) assert.throws(() => port.writer.encode(slotPacket(item)));
  assert.throws(() => port.writer.encode({ name: 'entity_equipment', params: { entityId: 0, equipments: [] } }));
  assert.throws(() => port.writer.encode({ name: 'entity_metadata', params: { entityId: 0, metadata: [{ key: 0, type: 'byte', value: 128 }] } }));
  assert.throws(() => port.writer.encode({ name: 'entity_metadata', params: { entityId: 0, metadata: [{ key: 255, type: 'byte', value: 1 }] } }));
}));

test('空方向及跨状态名称不能借用其他方向的编码声明', () => {
  for (const [state, direction, names] of [
    ['handshaking', 'toClient', ['set_protocol', 'legacy_server_list_ping']],
    ['status', 'toServer', ['server_info']],
    ['login', 'toClient', ['login_start']],
    ['configuration', 'toServer', ['teleport_confirm']],
    ['play', 'toClient', ['teleport_confirm']],
  ]) withPorts(port => {
    for (const name of names) assert.throws(() => port.writer.encode({ name, params: {} }));
  }, state, direction);
});
