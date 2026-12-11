import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { builtinItemDefaults } from '../src/rules/itemRules.js';
import { minecraftProtocolData } from '../src/adapters/minecraft/protocolData.js';
import { createPacketBoundary } from '../src/adapters/minecraft/packetBoundary.js';
import { createNetworkItemSources, NetworkItemSourceError } from '../src/adapters/minecraft/networkItemSources.js';
import { createMinecraftInventory } from '../src/adapters/minecraft/minecraftInventory.js';
import { createPlayerInventory } from '../src/inventory/playerInventory.js';
import { createProtocolLifecycle, offlinePlayerUuid } from '../src/adapters/minecraft/protocolLifecycle.js';
import { createMonotonicClock } from '../src/sessions/clock.js';
import { isComponentDecodeBudgetError } from '../src/adapters/minecraft/componentDecodeBudget.js';
import { networkItemWriteReference } from '../src/adapters/minecraft/networkItemStack.js';

/** @type {{items:import('../src/contracts/item-rules.js').BuiltinItemPrototype[]}} */
const defaultsSource = JSON.parse(readFileSync(new URL('../var/item-rules/1.21.1/items-1.21.1.json', import.meta.url), 'utf8'));

const scope = Object.freeze({ sessionRef: 'all-item-defaults', epoch: 1, configurationEpoch: 1, dimensionEpoch: 1, entityRevision: 1 });

/** @param {number} itemId @param {any[]} [components] @param {string[]} [removals] @param {number} [count] */
function item(itemId, components = [], removals = [], count = 1) {
  return { itemCount: count, itemId, addedComponentCount: components.length, removedComponentCount: removals.length,
    components, removeComponents: removals.map(type => ({ type })) };
}

/** @param {{limits?:import('../src/adapters/minecraft/componentDecodeBudget.js').ComponentBudgetOptions,mutate?:((parsed:any)=>void)|null,mutateCatalog?:((catalog:any)=>void)|null,registryEntries?:import('../src/adapters/minecraft/networkItemStack.js').RegistryEntries}} [options] */
async function setup({ limits = {}, mutate = null, mutateCatalog = null, registryEntries } = {}) {
  let active = true, sequence = 0;
  const sources = createNetworkItemSources({ getScope: () => active ? scope : null });
  const original = createPacketBoundary({ state: 'play', direction: 'toClient', data: minecraftProtocolData });
  const catalog = mutateCatalog ? structuredClone(minecraftProtocolData) : minecraftProtocolData;
  mutateCatalog?.(catalog);
  const boundary = mutate ? createPacketBoundary({ state: 'play', direction: 'toClient', data: catalog, slotSources: sources,
    createDeserializer: () => ({ destroy() {}, parsePacketBuffer(bytes) {
      const decoded = original.decode(bytes);
      const parsed = { data: decoded.data, metadata: { size: bytes.length } };
      mutate(parsed);
      return parsed;
    } }) }) : createPacketBoundary({ state: 'play', direction: 'toClient', data: catalog, slotSources: sources });
  const inventory = createMinecraftInventory(createPlayerInventory, { scope, isCurrent: () => active, wireSources: sources,
    itemDefaults: builtinItemDefaults, registryEntries }, limits);
  const clock = createMonotonicClock(), controller = new AbortController();
  const protocol = createProtocolLifecycle({ signal: controller.signal, clock, isCurrent: () => active,
    endpoint: { host: '127.0.0.1', port: 25565 }, username: 'DefaultsProbe',
    clientSettings: { locale: 'zh_cn', viewDistance: 8, chatFlags: 0, chatColors: true, skinParts: 127, mainHand: 1, enableTextFiltering: false, enableServerListing: true },
    sendPacket: (_packet, guard) => { assert.equal(guard(), true); }, setCompressionThreshold: () => true,
    onConfiguration() {}, getChunkRate: () => 1, onError() {},
    onPacket(packet, stamp) {
      sequence++;
      if (!['set_slot', 'window_items'].includes(packet.data.name)) return;
      sources.admit(packet, stamp, scope, sequence);
      const raw = { sequence, ...packet.data.params };
      if (packet.data.name === 'set_slot') inventory.applySetSlot(raw);
      else inventory.applyWindowItems(raw);
    }
  });
  await protocol.start();
  await protocol.receive({ state: 'login', direction: 'toClient', data: { name: 'success', params: {
    username: 'DefaultsProbe', uuid: offlinePlayerUuid('DefaultsProbe'), properties: [] } } });
  await protocol.receive({ state: 'configuration', direction: 'toClient', data: { name: 'finish_configuration', params: {} } });
  return {
    inventory, sources, boundary,
    /** @param {any} value @param {number} [slot] */
    async set(value, slot = 36) {
      const bytes = original.encode({ name: 'set_slot', params: { windowId: 0, stateId: sequence, slot, item: value } });
      await protocol.receive(/** @type {import('../src/adapters/minecraft/protocolLifecycle.js').IncomingPacket} */ (boundary.decode(bytes)));
    },
    /** @param {any[]} values */
    async window(values) {
      const bytes = original.encode({ name: 'window_items', params: {
        windowId: 0, stateId: sequence, items: values, carriedItem: { itemCount: 0 } } });
      await protocol.receive(/** @type {import('../src/adapters/minecraft/protocolLifecycle.js').IncomingPacket} */ (boundary.decode(bytes)));
    },
    close() {
      active = false;
      protocol.close(); controller.abort(); inventory.dispose(); boundary.dispose(); original.dispose(); sources.dispose(); clock.dispose();
    }
  };
}

/** @param {ReturnType<typeof createPlayerInventory>} inventory @param {number} [index] @returns {any} */
function model(inventory, index = 36) {
  const slot = inventory.snapshot().slots[index];
  assert.ok(slot); assert.equal(slot.kind, 'resolved');
  return slot.value;
}

/** @param {any} model @param {string} name */
function component(model, name) {
  return model.components.find((/** @type {any} */ entry) => entry.type === 'minecraft:' + name)?.value;
}

test('完整固定默认目录经实际包体、来源桥和库存生产入口物化全部非空气物品', async () => {
  const value = await setup();
  try {
    for (const expected of defaultsSource.items.slice(1)) {
      await value.set(item(expected.networkId));
      const actual = model(value.inventory);
      assert.equal(actual.id, expected.id);
      assert.equal(actual.count, 1);
      assert.equal(component(actual, 'max_stack_size'), expected.maxStackSize);
      assert.deepEqual(actual.components.map((/** @type {any} */ entry) => entry.type).sort(), Object.keys(expected.components).sort());
      assert.ok(Object.isFrozen(actual));
      assert.ok(Object.isFrozen(actual.components));
      const slot = value.inventory.snapshot().slots[36];
      assert.ok(slot); assert.ok(value.sources.observation(slot, scope));
    }
    await value.set(item(838));
    assert.equal(component(model(value.inventory), 'max_damage'), 1561);
    assert.equal(component(model(value.inventory), 'attribute_modifiers').modifiers[0].amount, 6);
    await value.set(item(1192));
    assert.equal(component(model(value.inventory), 'max_damage'), 465);
    assert.deepEqual(component(model(value.inventory), 'charged_projectiles'), { items: [] });
    await value.set(item(800));
    assert.equal(component(model(value.inventory), 'food').nutrition, 4);
    assert.equal(component(model(value.inventory), 'food').saturation, 2.4);
  } finally { value.close(); }
});

test('真实标量差量保留signed32、布尔和移除语义，重复添加按最后值归一', async () => {
  const value = await setup();
  try {
    for (const damage of [-2147483648, 0, 17, 2147483647]) {
      await value.set(item(838, [{ type: 'damage', data: damage }, { type: 'repair_cost', data: 4 },
        { type: 'max_damage', data: 999 }, { type: 'unbreakable', data: true }, { type: 'enchantment_glint_override', data: false }]));
      const actual = model(value.inventory);
      assert.equal(component(actual, 'damage'), damage);
      assert.equal(component(actual, 'repair_cost'), 4);
      assert.equal(component(actual, 'max_damage'), 999);
      assert.deepEqual(component(actual, 'unbreakable'), { showInTooltip: true });
      assert.equal(component(actual, 'enchantment_glint_override'), false);
    }
    await value.set(item(838, [{ type: 'damage', data: 12 }, { type: 'damage', data: 0 }]));
    assert.equal(component(model(value.inventory), 'damage'), 0);
    assert.equal(model(value.inventory).patch.length, 0);
    await value.set(item(838, [{ type: 'damage', data: 12 }], ['damage', 'max_damage']));
    const removed = model(value.inventory);
    assert.equal(component(removed, 'damage'), undefined);
    assert.equal(component(removed, 'max_damage'), undefined);
    assert.deepEqual(removed.patch.map((/** @type {any} */ entry) => [entry.type, entry.removed]), [
      ['minecraft:damage', true], ['minecraft:max_damage', true]
    ]);
  } finally { value.close(); }
});

test('全部默认物品上的custom_name与item_name由捕获NBT独立解码', async () => {
  const value = await setup();
  try {
    await value.set(item(838, [{ type: 'custom_name', data: { type: 'string', value: '探路者' } },
      { type: 'item_name', data: { type: 'string', value: '钻石剑' } }]));
    const actual = model(value.inventory);
    assert.equal(component(actual, 'custom_name').contents.text, '探路者');
    assert.equal(component(actual, 'item_name').contents.text, '钻石剑');
    assert.equal(component(actual, 'max_damage'), 1561);
  } finally { value.close(); }
});

test('候选解码器改写标量值时实际库存保持捕获字节值', async () => {
  const value = await setup({ mutate: parsed => {
    parsed.data.params.item.components[0].data = 999;
  } });
  try {
    await value.set(item(838, [{ type: 'damage', data: 7 }]));
    assert.equal(component(model(value.inventory), 'damage'), 7);
  } finally { value.close(); }
});

test('缺失动态引用和未知注册序号明确保留unresolved，后续有效更新恢复', async () => {
  const value = await setup();
  try {
    await value.set(item(838, [{ type: 'enchantments', data: { enchantments: [{ id: 0, level: 1 }], showTooltip: true } }]));
    assert.equal(value.inventory.snapshot().slots[36]?.kind, 'unresolved');
    await value.set(item(1333));
    assert.equal(value.inventory.snapshot().slots[36]?.kind, 'unresolved');
    await value.set(item(838));
    assert.equal(model(value.inventory).id, 'minecraft:diamond_sword');
  } finally { value.close(); }
});

test('附魔和储存附魔读取当前注册引用，重复条目取最后值并保留提示设置', async () => {
  const entries = Object.freeze(['minecraft:sharpness', 'minecraft:mending']);
  const value = await setup({ registryEntries: { entriesByRegistry: registry => {
    assert.equal(registry, 'minecraft:enchantment'); return entries;
  } } });
  try {
    await value.set(item(838, [{ type: 'enchantments', data: {
      enchantments: [{ id: 0, level: 1 }, { id: 1, level: 255 }, { id: 0, level: 5 }], showTooltip: false
    } }]));
    assert.deepEqual(component(model(value.inventory), 'enchantments'), {
      levels: [{ id: 'minecraft:sharpness', level: 5 }, { id: 'minecraft:mending', level: 255 }], showInTooltip: false
    });
    await value.set(item(1114, [{ type: 'stored_enchantments', data: {
      enchantments: [{ id: 1, level: 1 }], showInTooltip: true
    } }]));
    assert.deepEqual(component(model(value.inventory), 'stored_enchantments'), {
      levels: [{ id: 'minecraft:mending', level: 1 }], showInTooltip: true
    });
    await value.set(item(838, [{ type: 'enchantments', data: {
      enchantments: [{ id: 2, level: 1 }], showTooltip: true
    } }]));
    assert.equal(value.inventory.snapshot().slots[36]?.kind, 'unresolved');
  } finally { value.close(); }
});

test('附魔缺少注册索引保留未知，空引用列表可完整解码', async () => {
  const value = await setup();
  try {
    await value.set(item(838, [{ type: 'enchantments', data: {
      enchantments: [{ id: 0, level: 1 }], showTooltip: true
    } }]));
    assert.equal(value.inventory.snapshot().slots[36]?.kind, 'unresolved');
    await value.set(item(838, [{ type: 'enchantments', data: { enchantments: [], showTooltip: true } }]));
    assert.deepEqual(component(model(value.inventory), 'enchantments'), { levels: [], showInTooltip: true });
  } finally { value.close(); }
});

test('附魔等级以捕获字节为准，候选嵌套值不能覆盖来源', async () => {
  const value = await setup({ registryEntries: { entriesByRegistry: () => ['minecraft:sharpness'] },
    mutate: parsed => { parsed.data.params.item.components[0].data.enchantments[0].level = 255; } });
  try {
    await value.set(item(838, [{ type: 'enchantments', data: {
      enchantments: [{ id: 0, level: 3 }], showTooltip: true
    } }]));
    assert.deepEqual(component(model(value.inventory), 'enchantments').levels, [{ id: 'minecraft:sharpness', level: 3 }]);
  } finally { value.close(); }
});

test('标量映射名称与实际组件注册序号不一致时拒绝物化', async () => {
  const value = await setup({ mutateCatalog: catalog => {
    catalog.protocol.types.SlotComponentType[1].mappings['3'] = 'max_damage';
  } });
  try {
    await assert.rejects(value.set(item(838, [{ type: 'damage', data: 7 }])), error =>
      error instanceof Error && error.cause instanceof NetworkItemSourceError);
    assert.equal(value.inventory.snapshot().slots[36], null);
  } finally { value.close(); }
});

test('属性差量从当前属性注册表解析类型并保留操作、部位和提示设置', async () => {
  const value = await setup({ registryEntries: { entriesByRegistry: registry => {
    assert.equal(registry, 'minecraft:attribute');
    return ['minecraft:generic.attack_damage', 'minecraft:generic.attack_speed'];
  } } });
  try {
    await value.set(item(838, [{ type: 'attribute_modifiers', data: { attributes: [
      { typeId: 0, name: 'minecraft:extra_damage', value: 4.25, operation: 'add', slot: 'main_hand' },
      { typeId: 1, name: 'minecraft:extra_speed', value: -0.15, operation: 'multiply_base', slot: 'off_hand' },
      { typeId: 0, name: 'fallback', value: 2, operation: 9, slot: 99 }
    ], showTooltip: false } }]));
    assert.deepEqual(component(model(value.inventory), 'attribute_modifiers'), { modifiers: [
      { type: 'minecraft:generic.attack_damage', id: 'minecraft:extra_damage', amount: 4.25, operation: 'add_value', slot: 'mainhand' },
      { type: 'minecraft:generic.attack_speed', id: 'minecraft:extra_speed', amount: -0.15, operation: 'add_multiplied_base', slot: 'offhand' },
      { type: 'minecraft:generic.attack_damage', id: 'minecraft:fallback', amount: 2, operation: 'add_value', slot: 'any' }
    ], showInTooltip: false });
    await value.set(item(838, [{ type: 'attribute_modifiers', data: { attributes: [
      { typeId: 2, name: 'minecraft:missing', value: 1, operation: 'add', slot: 'any' }
    ], showTooltip: true } }]));
    assert.equal(value.inventory.snapshot().slots[36]?.kind, 'unresolved');
  } finally { value.close(); }
});

test('属性列表缺少注册索引保留未知，空列表独立完成并清除默认修饰符', async () => {
  const value = await setup();
  try {
    await value.set(item(838, [{ type: 'attribute_modifiers', data: { attributes: [
      { typeId: 0, name: 'minecraft:damage', value: 1, operation: 'add', slot: 'any' }
    ], showTooltip: true } }]));
    assert.equal(value.inventory.snapshot().slots[36]?.kind, 'unresolved');
    await value.set(item(838, [{ type: 'attribute_modifiers', data: { attributes: [], showTooltip: true } }]));
    assert.deepEqual(component(model(value.inventory), 'attribute_modifiers'), { modifiers: [], showInTooltip: true });
  } finally { value.close(); }
});

test('属性差量的候选名称和值被改写时仍消费原始字段', async () => {
  const value = await setup({ registryEntries: { entriesByRegistry: () => ['minecraft:generic.attack_damage'] },
    mutate: parsed => {
      parsed.data.params.item.components[0].data.attributes[0].name = 'minecraft:forged';
      parsed.data.params.item.components[0].data.attributes[0].value = 999;
    } });
  try {
    await value.set(item(838, [{ type: 'attribute_modifiers', data: { attributes: [
      { typeId: 0, name: 'minecraft:actual', value: 2.5, operation: 'multiply_total', slot: 'hand' }
    ], showTooltip: true } }]));
    assert.deepEqual(component(model(value.inventory), 'attribute_modifiers').modifiers, [
      { type: 'minecraft:generic.attack_damage', id: 'minecraft:actual', amount: 2.5, operation: 'add_multiplied_total', slot: 'hand' }
    ]);
  } finally { value.close(); }
});

test('可编辑书网络页保留原文与过滤文本，并以UTF-16长度验证合法边界', async () => {
  const value = await setup();
  try {
    const boundary = '😀'.repeat(512);
    await value.set(item(1091, [{ type: 'writable_book_content', data: { pages: [
      { content: '第一章', filteredContent: '过滤后的第一章' },
      { content: boundary, filteredContent: undefined }
    ] } }]));
    assert.deepEqual(component(model(value.inventory), 'writable_book_content'), { pages: [
      { raw: '第一章', filtered: '过滤后的第一章' }, { raw: boundary, filtered: null }
    ] });
    await value.set(item(1091, [{ type: 'writable_book_content', data: {
      pages: Array.from({ length: 100 }, () => ({ content: '', filteredContent: undefined }))
    } }]));
    assert.equal(component(model(value.inventory), 'writable_book_content').pages.length, 100);
  } finally { value.close(); }
});

test('可编辑书拒绝超量页或超长原文及过滤文本，保留原库存', async () => {
  for (const pages of [
    Array.from({ length: 101 }, () => ({ content: '', filteredContent: undefined })),
    [{ content: 'a'.repeat(1025), filteredContent: undefined }],
    [{ content: '', filteredContent: 'a'.repeat(1025) }]
  ]) {
    const value = await setup();
    try {
      await value.set(item(1091));
      const before = value.inventory.snapshot();
      await assert.rejects(value.set(item(1091, [{ type: 'writable_book_content', data: { pages } }])), error =>
        error instanceof Error && error.cause instanceof NetworkItemSourceError);
      assert.equal(value.inventory.snapshot(), before);
    } finally { value.close(); }
  }
});

test('可编辑书内容只从捕获字段读取', async () => {
  const value = await setup({ mutate: parsed => {
    parsed.data.params.item.components[0].data.pages[0].content = '被篡改的内容';
  } });
  try {
    await value.set(item(1091, [{ type: 'writable_book_content', data: {
      pages: [{ content: '实际书页', filteredContent: undefined }]
    } }]));
    assert.deepEqual(component(model(value.inventory), 'writable_book_content').pages, [{ raw: '实际书页', filtered: null }]);
  } finally { value.close(); }
});

test('自定义和实体数据组件保留完整CompoundTag及64位整数', async () => {
  const value = await setup();
  try {
    for (const type of ['custom_data', 'entity_data', 'bucket_entity_data', 'block_entity_data']) {
      await value.set(item(838, [{ type, data: { type: 'compound', value: {
        counter: { type: 'long', value: 9223372036854775807n },
        label: { type: 'string', value: '原始数据' }
      } } }]));
      const tag = component(model(value.inventory), type);
      assert.equal(tag.type, 'compound');
      assert.equal(tag.value.counter.value, 9223372036854775807n);
      assert.equal(tag.value.label.value, '原始数据');
      assert.ok(Object.isFrozen(tag.value));
    }
    const bucket = defaultsSource.items.find(entry => 'minecraft:bucket_entity_data' in entry.components);
    assert.ok(bucket);
    await value.set(item(bucket.networkId));
    assert.deepEqual(component(model(value.inventory), 'bucket_entity_data'), { type: 'compound', value: {} });
  } finally { value.close(); }
});

test('自定义数据的非CompoundTag不能发布为完整物品', async () => {
  const value = await setup();
  try {
    await value.set(item(838));
    const before = value.inventory.snapshot();
    await assert.rejects(value.set(item(838, [{ type: 'custom_data', data: { type: 'string', value: '错误根' } }])), error =>
      error instanceof Error && error.cause instanceof TypeError);
    assert.equal(value.inventory.snapshot(), before);
  } finally { value.close(); }
});

test('染色组件保留网络signed32与提示位，音符盒声音按资源名称读取', async () => {
  const value = await setup();
  try {
    for (const color of [-2147483648, -1, 0, 0xffffff, 2147483647]) {
      await value.set(item(838, [{ type: 'dyed_color', data: { color, showTooltip: false } },
        { type: 'note_block_sound', data: 'block.note_block.pling' }]));
      assert.deepEqual(component(model(value.inventory), 'dyed_color'), { rgb: color, showInTooltip: false });
      assert.equal(component(model(value.inventory), 'note_block_sound'), 'minecraft:block.note_block.pling');
    }
  } finally { value.close(); }
});

test('染色和声音的候选字段不能覆盖实际组件字节', async () => {
  const value = await setup({ mutate: parsed => {
    parsed.data.params.item.components[0].data.color = 999;
    parsed.data.params.item.components[1].data = 'minecraft:forged';
  } });
  try {
    await value.set(item(838, [{ type: 'dyed_color', data: { color: 123, showTooltip: true } },
      { type: 'note_block_sound', data: 'minecraft:block.note_block.bell' }]));
    assert.deepEqual(component(model(value.inventory), 'dyed_color'), { rgb: 123, showInTooltip: true });
    assert.equal(component(model(value.inventory), 'note_block_sound'), 'minecraft:block.note_block.bell');
  } finally { value.close(); }
});

test('音符盒声音的非法资源名称使当前更新失败并保留原库存', async () => {
  const value = await setup();
  try {
    await value.set(item(838));
    const before = value.inventory.snapshot();
    await assert.rejects(value.set(item(838, [{ type: 'note_block_sound', data: 'INVALID SOUND' }])));
    assert.equal(value.inventory.snapshot(), before);
  } finally { value.close(); }
});

test('工具规则解析方块索引与标签，保留零速度、false条件和空集合', async () => {
  const value = await setup({ registryEntries: { entriesByRegistry: registry => {
    assert.equal(registry, 'minecraft:block'); return ['minecraft:stone', 'minecraft:cobweb'];
  } } });
  try {
    await value.set(item(838, [{ type: 'tool', data: { rules: [
      { blocks: { ids: [0, 1] }, speed: 0, correctDropForBlocks: false },
      { blocks: { name: 'minecraft:mineable/pickaxe' }, speed: 4, correctDropForBlocks: true },
      { blocks: { ids: [] }, speed: undefined, correctDropForBlocks: undefined }
    ], defaultMiningSpeed: 2.5, damagePerBlock: 0 } }]));
    assert.deepEqual(component(model(value.inventory), 'tool'), { rules: [
      { blocks: ['minecraft:stone', 'minecraft:cobweb'], speed: 0, correct_for_drops: false },
      { blocks: '#minecraft:mineable/pickaxe', speed: 4, correct_for_drops: true },
      { blocks: [] }
    ], default_mining_speed: 2.5, damage_per_block: 0 });
  } finally { value.close(); }
});

test('工具数值引用缺失时保留未知，标签和空规则独立完成', async () => {
  const value = await setup();
  try {
    await value.set(item(838, [{ type: 'tool', data: { rules: [
      { blocks: { ids: [0] }, speed: undefined, correctDropForBlocks: undefined }
    ], defaultMiningSpeed: 1, damagePerBlock: 1 } }]));
    assert.equal(value.inventory.snapshot().slots[36]?.kind, 'unresolved');
    await value.set(item(838, [{ type: 'tool', data: { rules: [
      { blocks: { name: 'mineable/axe' }, speed: undefined, correctDropForBlocks: undefined }
    ], defaultMiningSpeed: 1, damagePerBlock: 1 } }]));
    assert.deepEqual(component(model(value.inventory), 'tool').rules, [{ blocks: '#minecraft:mineable/axe' }]);
    await value.set(item(838, [{ type: 'tool', data: { rules: [], defaultMiningSpeed: 1, damagePerBlock: 1 } }]));
    assert.deepEqual(component(model(value.inventory), 'tool'), { rules: [], default_mining_speed: 1, damage_per_block: 1 });
  } finally { value.close(); }
});

test('工具规则消费捕获方块与速度，候选嵌套改写不会改变结果', async () => {
  const value = await setup({ registryEntries: { entriesByRegistry: () => ['minecraft:stone'] },
    mutate: parsed => {
      parsed.data.params.item.components[0].data.rules[0].blocks.ids[0] = 999;
      parsed.data.params.item.components[0].data.rules[0].speed = 999;
    } });
  try {
    await value.set(item(838, [{ type: 'tool', data: { rules: [
      { blocks: { ids: [0] }, speed: 4, correctDropForBlocks: true }
    ], defaultMiningSpeed: 1, damagePerBlock: 1 } }]));
    assert.deepEqual(component(model(value.inventory), 'tool').rules, [
      { blocks: ['minecraft:stone'], speed: 4, correct_for_drops: true }
    ]);
  } finally { value.close(); }
});

test('容器、收纳袋和装填弹射物复用同预算递归物品解码', async () => {
  const value = await setup();
  try {
    const arrow = defaultsSource.items.find(entry => entry.id === 'minecraft:arrow');
    const bundle = defaultsSource.items.find(entry => entry.id === 'minecraft:bundle');
    assert.ok(arrow && bundle);
    const namedArrow = item(arrow.networkId, [{ type: 'custom_name', data: { type: 'string', value: '嵌套箭' } }], [], 2);
    await value.set(item(1192, [{ type: 'charged_projectiles', data: { projectiles: [namedArrow] } }]));
    const projectile = component(model(value.inventory), 'charged_projectiles').items[0];
    assert.equal(projectile.id, 'minecraft:arrow');
    assert.equal(projectile.count, 2);
    assert.equal(component(projectile, 'custom_name').contents.text, '嵌套箭');
    await value.set(item(1, [{ type: 'container', data: { contents: [{ itemCount: 0 },
      item(bundle.networkId, [{ type: 'bundle_contents', data: { contents: [namedArrow] } }])
    ] } }]));
    const stored = component(model(value.inventory), 'container').items;
    assert.equal(stored[0], null);
    assert.equal(stored[1].id, 'minecraft:bundle');
    assert.equal(component(component(stored[1], 'bundle_contents').items[0], 'custom_name').contents.text, '嵌套箭');
  } finally { value.close(); }
});

test('未知子物品保持整个集合未解析，不能当作空槽提交', async () => {
  const value = await setup();
  try {
    await value.set(item(1, [{ type: 'container', data: { contents: [item(838, [
      { type: 'enchantments', data: { enchantments: [{ id: 0, level: 1 }], showTooltip: true } }
    ])] } }]));
    assert.equal(value.inventory.snapshot().slots[36]?.kind, 'unresolved');
    await value.set(item(1, [{ type: 'container', data: { contents: [{ itemCount: 0 }] } }]));
    assert.deepEqual(component(model(value.inventory), 'container'), { items: [null] });
  } finally { value.close(); }
});

test('子Slot候选数据被改写后仍从父来源的捕获边界解码', async () => {
  const value = await setup({ mutate: parsed => {
    parsed.data.params.item.components[0].data.projectiles[0].itemId = 800;
    parsed.data.params.item.components[0].data.projectiles[0].itemCount = 64;
  } });
  try {
    await value.set(item(1192, [{ type: 'charged_projectiles', data: { projectiles: [item(838, [{ type: 'damage', data: 7 }])] } }]));
    const child = component(model(value.inventory), 'charged_projectiles').items[0];
    assert.equal(child.id, 'minecraft:diamond_sword');
    assert.equal(child.count, 1);
    assert.equal(component(child, 'damage'), 7);
  } finally { value.close(); }
});

test('递归物品深度受同一组件预算控制，失败不发布部分集合', async () => {
  const value = await setup({ limits: { maxDepth: 1 } });
  try {
    await value.set(item(1));
    const before = value.inventory.snapshot();
    await assert.rejects(value.set(item(1, [{ type: 'container', data: { contents: [item(838)] } }])), error =>
      error instanceof Error && isComponentDecodeBudgetError(error.cause));
    assert.equal(value.inventory.snapshot(), before);
  } finally { value.close(); }
});

test('食物组件保留转换物品、完整效果链和原生放大等级钳制', async () => {
  const value = await setup({ registryEntries: { entriesByRegistry: registry => {
    assert.equal(registry, 'minecraft:mob_effect'); return ['minecraft:speed'];
  } } });
  try {
    await value.set(item(800, [{ type: 'food', data: { nutrition: 4, saturationModifier: 2.5,
      canAlwaysEat: true, secondsToEat: 1.5,
      usingConvertsTo: item(1, [{ type: 'custom_name', data: { type: 'string', value: '转换产物' } }]),
      effects: [{ effect: { id: 0, details: { amplifier: 256, duration: 120, ambient: false,
        showParticles: true, showIcon: false, hiddenEffect: { amplifier: -1, duration: 80,
          ambient: true, showParticles: false, showIcon: true, hiddenEffect: undefined } } }, probability: 0.5 }]
    } }]));
    const actual = component(model(value.inventory), 'food');
    assert.equal(actual.nutrition, 4);
    assert.equal(actual.saturation, 2.5);
    assert.equal(actual.can_always_eat, true);
    assert.equal(actual.eat_seconds, 1.5);
    assert.equal(actual.using_converts_to.id, 'minecraft:stone');
    assert.equal(component(actual.using_converts_to, 'custom_name').contents.text, '转换产物');
    assert.deepEqual(actual.effects, [{ effect: { id: 'minecraft:speed', amplifier: 255, duration: 120,
      ambient: false, show_particles: true, show_icon: false, hidden_effect: { id: 'minecraft:speed',
        amplifier: 0, duration: 80, ambient: true, show_particles: false, show_icon: true, hidden_effect: null } }, probability: 0.5 }]);
  } finally { value.close(); }
});

test('无转换和无效果的食物完整解析，未知效果注册引用保留未解析', async () => {
  const value = await setup();
  try {
    const data = { nutrition: 4, saturationModifier: 1, canAlwaysEat: false, secondsToEat: 2,
      usingConvertsTo: undefined, effects: /** @type {any[]} */ ([]) };
    await value.set(item(800, [{ type: 'food', data }]));
    assert.deepEqual(component(model(value.inventory), 'food'), { nutrition: 4, saturation: 1, can_always_eat: false,
      eat_seconds: 2, using_converts_to: null, effects: [] });
    data.effects.push({ effect: { id: 0, details: { amplifier: 0, duration: 20, ambient: false,
      showParticles: true, showIcon: true, hiddenEffect: undefined } }, probability: 1 });
    await value.set(item(800, [{ type: 'food', data }]));
    assert.equal(value.inventory.snapshot().slots[36]?.kind, 'unresolved');
  } finally { value.close(); }
});

test('食物转换物品和效果的候选改写不改变捕获来源', async () => {
  const value = await setup({ registryEntries: { entriesByRegistry: () => ['minecraft:speed'] },
    mutate: parsed => {
      const food = parsed.data.params.item.components[0].data;
      food.usingConvertsTo.itemId = 800;
      food.effects[0].effect.details.duration = 999;
    } });
  try {
    await value.set(item(800, [{ type: 'food', data: { nutrition: 4, saturationModifier: 1, canAlwaysEat: false,
      secondsToEat: 1, usingConvertsTo: item(1), effects: [{ effect: { id: 0,
        details: { amplifier: 0, duration: 20, ambient: false, showParticles: true, showIcon: true, hiddenEffect: undefined } }, probability: 1 }] } }]));
    const actual = component(model(value.inventory), 'food');
    assert.equal(actual.using_converts_to.id, 'minecraft:stone');
    assert.equal(actual.effects[0].effect.duration, 20);
  } finally { value.close(); }
});

test('食物拒绝空转换物品并对效果递归应用共享深度预算', async () => {
  for (const limited of [false, true]) {
    const value = await setup({ ...(limited ? { limits: { maxDepth: 2 } } : {}) });
    try {
      await value.set(item(800));
      const before = value.inventory.snapshot();
      const data = { nutrition: 4, saturationModifier: 1, canAlwaysEat: false, secondsToEat: 1,
        usingConvertsTo: limited ? undefined : { itemCount: 0 }, effects: limited ? [{ effect: { id: 0, details: {
          amplifier: 0, duration: 20, ambient: false, showParticles: true, showIcon: true, hiddenEffect: {
            amplifier: 0, duration: 10, ambient: false, showParticles: false, showIcon: false, hiddenEffect: undefined
          } } }, probability: 1 }] : [] };
      await assert.rejects(value.set(item(800, [{ type: 'food', data }])), error => error instanceof Error &&
        (limited ? isComponentDecodeBudgetError(error.cause) : error.cause instanceof NetworkItemSourceError));
      assert.equal(value.inventory.snapshot(), before);
    } finally { value.close(); }
  }
});

test('药水与炖菜引用当前注册表，药水保留颜色和完整效果', async () => {
  const value = await setup({ registryEntries: { entriesByRegistry: registry =>
    registry === 'minecraft:potion' ? ['minecraft:water', 'minecraft:healing'] : ['minecraft:speed'] } });
  try {
    await value.set(item(1, [{ type: 'potion_contents', data: { potionId: 1, customColor: 0x123456,
      customEffects: [{ id: 0, details: { amplifier: 300, duration: -1, ambient: false,
        showParticles: true, showIcon: false, hiddenEffect: undefined } }] } }]));
    assert.deepEqual(component(model(value.inventory), 'potion_contents'), {
      potion: 'minecraft:healing', custom_color: 0x123456, custom_effects: [{ id: 'minecraft:speed', amplifier: 255,
        duration: -1, ambient: false, show_particles: true, show_icon: false, hidden_effect: null }]
    });
    await value.set(item(1, [{ type: 'suspicious_stew_effects', data: { effects: [{ effect: 0, duration: 200 }] } }]));
    assert.deepEqual(component(model(value.inventory), 'suspicious_stew_effects'), [{ id: 'minecraft:speed', duration: 200 }]);
  } finally { value.close(); }
});

test('空药水和炖菜无需注册引用，缺失的具体引用保持未知', async () => {
  const value = await setup();
  try {
    await value.set(item(1, [{ type: 'potion_contents', data: {
      potionId: undefined, customColor: undefined, customEffects: []
    } }, { type: 'suspicious_stew_effects', data: { effects: [] } }]));
    assert.deepEqual(component(model(value.inventory), 'potion_contents'), { potion: null, custom_color: null, custom_effects: [] });
    assert.deepEqual(component(model(value.inventory), 'suspicious_stew_effects'), []);
    await value.set(item(1, [{ type: 'potion_contents', data: { potionId: 0, customColor: undefined, customEffects: [] } }]));
    assert.equal(value.inventory.snapshot().slots[36]?.kind, 'unresolved');
    await value.set(item(1, [{ type: 'suspicious_stew_effects', data: { effects: [{ effect: 0, duration: 20 }] } }]));
    assert.equal(value.inventory.snapshot().slots[36]?.kind, 'unresolved');
  } finally { value.close(); }
});

test('药水候选字段改写不改变原始颜色和药水引用', async () => {
  const value = await setup({ registryEntries: { entriesByRegistry: () => ['minecraft:water', 'minecraft:healing'] },
    mutate: parsed => {
      parsed.data.params.item.components[0].data.potionId = 0;
      parsed.data.params.item.components[0].data.customColor = 999;
    } });
  try {
    await value.set(item(1, [{ type: 'potion_contents', data: { potionId: 1, customColor: 123, customEffects: [] } }]));
    assert.equal(component(model(value.inventory), 'potion_contents').potion, 'minecraft:healing');
    assert.equal(component(model(value.inventory), 'potion_contents').custom_color, 123);
  } finally { value.close(); }
});

test('容器组件的原生256槽上限拒绝超量并保持已有库存', async () => {
  const value = await setup();
  try {
    await value.set(item(1, [{ type: 'container', data: { contents: Array.from({ length: 256 }, () => ({ itemCount: 0 })) } }]));
    const before = value.inventory.snapshot();
    assert.equal(before.slots[36]?.kind, 'resolved');
    await assert.rejects(value.set(item(1, [{ type: 'container', data: {
      contents: Array.from({ length: 257 }, () => ({ itemCount: 0 }))
    } }])), error => error instanceof Error && error.cause instanceof NetworkItemSourceError);
    assert.equal(value.inventory.snapshot(), before);
  } finally { value.close(); }
});

test('Lore由真实NBT子字段解析并继承紫色斜体，显式样式保持', async () => {
  const value = await setup();
  try {
    await value.set(item(838, [{ type: 'lore', data: [
      { type: 'string', value: '第一行' },
      { type: 'compound', value: { text: { type: 'string', value: '第二行' },
        color: { type: 'string', value: 'red' }, italic: { type: 'byte', value: 0 } } }
    ] }]));
    const actual = component(model(value.inventory), 'lore');
    assert.equal(actual.lines[0].contents.text, '第一行');
    assert.equal(actual.lines[0].style.color, null);
    assert.equal(actual.styledLines[0].style.color.name, 'dark_purple');
    assert.equal(actual.styledLines[0].style.italic, true);
    assert.equal(actual.styledLines[1].style.color.name, 'red');
    assert.equal(actual.styledLines[1].style.italic, false);
  } finally { value.close(); }
});

test('Lore合法256行可读，257行拒绝且不改动库存', async () => {
  const value = await setup();
  try {
    await value.set(item(838, [{ type: 'lore', data: Array.from({ length: 256 }, () => ({ type: 'string', value: '' })) }]));
    const before = value.inventory.snapshot();
    assert.equal(component(model(value.inventory), 'lore').lines.length, 256);
    await assert.rejects(value.set(item(838, [{ type: 'lore', data: Array.from({ length: 257 }, () => ({ type: 'string', value: '' })) }])), error =>
      error instanceof Error && error.cause instanceof NetworkItemSourceError);
    assert.equal(value.inventory.snapshot(), before);
  } finally { value.close(); }
});

test('签名书保留标题、作者、代数和原始及过滤Component页', async () => {
  const value = await setup();
  try {
    await value.set(item(1, [{ type: 'written_book_content', data: { rawTitle: '签名书', filteredTitle: '过滤标题',
      author: 'Writer', generation: 2, pages: [
        { content: { type: 'string', value: '正文' }, filteredContent: { type: 'string', value: '过滤正文' } },
        { content: { type: 'string', value: '第二页' }, filteredContent: undefined }
      ], resolved: true } }]));
    const actual = component(model(value.inventory), 'written_book_content');
    assert.deepEqual(actual.title, { raw: '签名书', filtered: '过滤标题' });
    assert.equal(actual.author, 'Writer');
    assert.equal(actual.generation, 2);
    assert.equal(actual.pages[0].raw.contents.text, '正文');
    assert.equal(actual.pages[0].filtered.contents.text, '过滤正文');
    assert.equal(actual.pages[1].filtered, null);
    assert.equal(actual.resolved, true);
  } finally { value.close(); }
});

test('签名书网络页采用实际列表边界，标题遵守32个UTF-16单元', async () => {
  const value = await setup();
  try {
    const data = { rawTitle: '😀'.repeat(16), filteredTitle: undefined, author: 'Writer', generation: 3,
      pages: Array.from({ length: 101 }, () => ({ content: { type: 'string', value: '' }, filteredContent: undefined })), resolved: false };
    await value.set(item(1, [{ type: 'written_book_content', data }]));
    const before = value.inventory.snapshot();
    assert.equal(component(model(value.inventory), 'written_book_content').pages.length, 101);
    data.rawTitle += 'a';
    await assert.rejects(value.set(item(1, [{ type: 'written_book_content', data }])), error =>
      error instanceof Error && error.cause instanceof NetworkItemSourceError);
    assert.equal(value.inventory.snapshot(), before);
  } finally { value.close(); }
});

test('签名书与Lore的候选NBT被改写时仍读取原始字段', async () => {
  const value = await setup({ mutate: parsed => {
    parsed.data.params.item.components[0].data[0] = { type: 'string', value: '伪造Lore' };
    parsed.data.params.item.components[1].data.pages[0].content = { type: 'string', value: '伪造正文' };
  } });
  try {
    await value.set(item(1, [{ type: 'lore', data: [{ type: 'string', value: '真实Lore' }] },
      { type: 'written_book_content', data: { rawTitle: '标题', filteredTitle: undefined, author: 'Writer', generation: 0,
        pages: [{ content: { type: 'string', value: '真实正文' }, filteredContent: undefined }], resolved: false } }]));
    assert.equal(component(model(value.inventory), 'lore').lines[0].contents.text, '真实Lore');
    assert.equal(component(model(value.inventory), 'written_book_content').pages[0].raw.contents.text, '真实正文');
  } finally { value.close(); }
});

test('枚举差量保留全部合法值及原生越界归零语义，创造槽锁为单位组件', async () => {
  const value = await setup();
  try {
    const rarities = ['common', 'uncommon', 'rare', 'epic'];
    const colors = ['white', 'orange', 'magenta', 'light_blue', 'yellow', 'lime', 'pink', 'gray',
      'light_gray', 'cyan', 'purple', 'blue', 'brown', 'green', 'red', 'black'];
    for (let index = -1; index <= 16; index++) {
      await value.set(item(1, [{ type: 'rarity', data: index }, { type: 'base_color', data: index },
        { type: 'map_post_processing', data: index }, { type: 'creative_slot_lock', data: undefined }]));
      const actual = model(value.inventory);
      assert.equal(component(actual, 'rarity'), rarities[index] ?? 'common');
      assert.equal(component(actual, 'base_color'), colors[index] ?? 'white');
      assert.equal(component(actual, 'map_post_processing'), index === 1 ? 'scale' : 'lock');
      assert.deepEqual(component(actual, 'creative_slot_lock'), {});
    }
  } finally { value.close(); }
});

test('方块状态差量采用最后值并保留任意属性名的安全数据语义', async () => {
  const value = await setup();
  try {
    await value.set(item(1, [{ type: 'block_state', data: { properties: [
      { property: 'facing', value: 'north' }, { property: '__proto__', value: 'state' },
      { property: 'facing', value: 'south' }, { property: 'powered', value: 'false' }
    ] } }]));
    const state = component(model(value.inventory), 'block_state');
    assert.equal(state.facing, 'south');
    assert.equal(state.__proto__, 'state');
    assert.equal(state.powered, 'false');
    assert.equal(Object.getPrototypeOf(state), null);
    assert.ok(Object.isFrozen(state));
  } finally { value.close(); }
});

test('磁石目标保留带符号坐标与维度名，缺省目标和false跟踪可独立读取', async () => {
  const value = await setup();
  try {
    const position = { x: -33554432, y: -2048, z: 33554431 };
    await value.set(item(1, [{ type: 'lodestone_tracker', data: { globalPosition: { dimension: 'overworld', position }, tracked: false } }]));
    assert.deepEqual(component(model(value.inventory), 'lodestone_tracker'), {
      target: { dimension: 'minecraft:overworld', position }, tracked: false
    });
    await value.set(item(1, [{ type: 'lodestone_tracker', data: { globalPosition: undefined, tracked: true } }]));
    assert.deepEqual(component(model(value.inventory), 'lodestone_tracker'), { target: null, tracked: true });
  } finally { value.close(); }
});

test('玩家资料保留名字UUID和签名属性，空Optional按null表示', async () => {
  const value = await setup();
  try {
    const uuid = '12345678-9abc-def0-1234-56789abcdef0';
    await value.set(item(1, [{ type: 'profile', data: { name: 'PlayerName123456', uuid,
      properties: [{ name: 'textures', value: 'encoded', signature: 'signed' }, { name: 'custom', value: '', signature: undefined }] } }]));
    assert.deepEqual(component(model(value.inventory), 'profile'), { name: 'PlayerName123456', id: uuid,
      properties: [{ name: 'textures', value: 'encoded', signature: 'signed' }, { name: 'custom', value: '', signature: null }] });
    await value.set(item(1, [{ type: 'profile', data: { name: undefined, uuid: undefined, properties: [] } }]));
    assert.deepEqual(component(model(value.inventory), 'profile'), { name: null, id: null, properties: [] });
  } finally { value.close(); }
});

test('玩家资料数量及文本遵守原生上限，非法更新保留已有快照', async () => {
  const property = { name: 'x'.repeat(64), value: '', signature: 's'.repeat(1024) };
  for (const data of [
      { name: 'x'.repeat(17), uuid: undefined, properties: [] },
      { name: undefined, uuid: undefined, properties: Array(17).fill(property) },
      { name: undefined, uuid: undefined, properties: [{ ...property, name: 'x'.repeat(65) }] },
      { name: undefined, uuid: undefined, properties: [{ ...property, signature: 's'.repeat(1025) }] }
  ]) {
    const value = await setup();
    try {
      await value.set(item(1, [{ type: 'profile', data: { name: undefined, uuid: undefined, properties: Array(16).fill(property) } }]));
      const before = value.inventory.snapshot();
      await assert.rejects(value.set(item(1, [{ type: 'profile', data }])), error =>
        error instanceof Error && error.cause instanceof NetworkItemSourceError);
      assert.equal(value.inventory.snapshot(), before);
    } finally { value.close(); }
  }
});

test('方块状态与磁石玩家资料的候选改写不改变捕获组件', async () => {
  const value = await setup({ mutate: parsed => {
    const changes = parsed.data.params.item.components;
    changes[0].data.properties[0].value = 'forged';
    changes[1].data.globalPosition.position.x = 90;
    changes[2].data.name = 'Forged';
  } });
  try {
    await value.set(item(1, [
      { type: 'block_state', data: { properties: [{ property: 'facing', value: 'north' }] } },
      { type: 'lodestone_tracker', data: { globalPosition: { dimension: 'minecraft:overworld', position: { x: 1, y: 2, z: 3 } }, tracked: false } },
      { type: 'profile', data: { name: 'Player', uuid: undefined, properties: [] } }
    ]));
    const actual = model(value.inventory);
    assert.equal(component(actual, 'block_state').facing, 'north');
    assert.equal(component(actual, 'lodestone_tracker').target.position.x, 1);
    assert.equal(component(actual, 'profile').name, 'Player');
  } finally { value.close(); }
});

test('持久化NBT组件解析锁、配方、地图装饰、调试棒和战利品信息', async () => {
  const value = await setup();
  try {
    await value.set(item(1, [
      { type: 'intangible_projectile', data: { type: 'compound', value: {} } },
      { type: 'lock', data: { type: 'string', value: '钥匙' } },
      { type: 'recipes', data: { type: 'list', value: { type: 'string', value: ['bread', 'minecraft:torch'] } } },
      { type: 'map_decorations', data: { type: 'compound', value: { marker: { type: 'compound', value: {
        type: { type: 'string', value: 'player' }, x: { type: 'double', value: -12.5 }, z: { type: 'int', value: 30 }, rotation: { type: 'float', value: 1.25 }
      } } } } },
      { type: 'debug_stick_state', data: { type: 'compound', value: { 'minecraft:oak_log': { type: 'string', value: 'axis' } } } },
      { type: 'container_loot', data: { type: 'compound', value: { loot_table: { type: 'string', value: 'chests/simple_dungeon' }, seed: { type: 'long', value: -9223372036854775808n } } } }
    ]));
    const actual = model(value.inventory);
    assert.deepEqual(component(actual, 'intangible_projectile'), {});
    assert.equal(component(actual, 'lock'), '钥匙');
    assert.deepEqual(component(actual, 'recipes'), ['minecraft:bread', 'minecraft:torch']);
    assert.deepEqual({ ...component(actual, 'map_decorations').marker }, { type: 'minecraft:player', x: -12.5, z: 30, rotation: 1.25 });
    assert.equal(component(actual, 'debug_stick_state')['minecraft:oak_log'], 'axis');
    assert.deepEqual({ ...component(actual, 'container_loot') }, { loot_table: 'minecraft:chests/simple_dungeon', seed: -9223372036854775808n });
  } finally { value.close(); }
});

test('NBT物品组件拒绝无效类型和不存在的方块属性并保留库存', async () => {
  const invalid = [
    { type: 'lock', data: { type: 'int', value: 1 } },
    { type: 'recipes', data: { type: 'list', value: { type: 'int', value: [1] } } },
    { type: 'debug_stick_state', data: { type: 'compound', value: { 'minecraft:oak_log': { type: 'string', value: 'age' } } } }
  ];
  for (const addition of invalid) {
    const value = await setup();
    try {
      await value.set(item(1));const before = value.inventory.snapshot();
      await assert.rejects(value.set(item(1, [addition])));assert.equal(value.inventory.snapshot(), before);
    } finally { value.close(); }
  }
});

test('烟花组件保留颜色、有符号时长和原生枚举回退', async () => {
  const value = await setup();
  try {
    const data = { shape: 9, colors: [0x123456, -1], fadeColors: [-2147483648], hasTrail: false, hasTwinkle: true };
    await value.set(item(1, [{ type: 'firework_explosion', data }, { type: 'fireworks', data: { flightDuration: -2, explosions: [data] } }]));
    const actual = model(value.inventory), expected = { shape: 'small_ball', colors: data.colors, fade_colors: data.fadeColors, has_trail: false, has_twinkle: true };
    assert.deepEqual(component(actual, 'firework_explosion'), expected);
    assert.deepEqual(component(actual, 'fireworks'), { flight_duration: -2, explosions: [expected] });
  } finally { value.close(); }
});

test('烟花合法256项与陶罐合法四面均可读，超量原子拒绝', async () => {
  for (const type of ['fireworks', 'pot_decorations']) {
    const value = await setup();
    try {
      const explosion = { shape: 'star', colors: [], fadeColors: [], hasTrail: false, hasTwinkle: false };
      const valid = type === 'fireworks' ? { flightDuration: 1, explosions: Array(256).fill(explosion) } : { decorations: [1, 1, 1, 1] };
      const invalid = type === 'fireworks' ? { flightDuration: 1, explosions: Array(257).fill(explosion) } : { decorations: [1, 1, 1, 1, 1] };
      await value.set(item(1, [{ type, data: valid }]));const before = value.inventory.snapshot();
      if (type === 'fireworks') assert.equal(component(model(value.inventory), type).explosions.length, 256);
      else assert.deepEqual(component(model(value.inventory), type), Array(4).fill('minecraft:stone'));
      await assert.rejects(value.set(item(1, [{ type, data: invalid }])));assert.equal(value.inventory.snapshot(), before);
    } finally { value.close(); }
  }
});

test('蜜蜂组件保留Compound数据和有符号计时，空蜂群正常完成', async () => {
  const value = await setup();
  try {
    const nbtData = { type: 'compound', value: { id: { type: 'string', value: 'minecraft:bee' }, Age: { type: 'int', value: -24000 } } };
    await value.set(item(1, [{ type: 'bees', data: { bees: [{ nbtData, ticksInHive: -1, minTicksInHive: 20 }] } }]));
    const bees = component(model(value.inventory), 'bees');
    assert.equal(bees[0].entity_data.value.Age.value, -24000);assert.equal(bees[0].ticks_in_hive, -1);assert.equal(bees[0].min_ticks_in_hive, 20);
    await value.set(item(1, [{ type: 'bees', data: { bees: [] } }]));assert.deepEqual(component(model(value.inventory), 'bees'), []);
  } finally { value.close(); }
});

test('纹饰和旗帜的注册引用与内联定义均完整解析', async () => {
  const value = await setup({ registryEntries: { entriesByRegistry: registry => registry === 'minecraft:trim_material' ? ['minecraft:gold'] :
    registry === 'minecraft:trim_pattern' ? ['minecraft:sentry'] : registry === 'minecraft:banner_pattern' ? ['minecraft:base'] : null } });
  try {
    await value.set(item(1, [{ type: 'trim', data: { material: { materialId: 0 }, pattern: { patternId: 0 }, showInTooltip: false } },
      { type: 'banner_patterns', data: { layers: [{ pattern: { patternId: 0 }, colorId: 14 }] } }]));
    assert.deepEqual(component(model(value.inventory), 'trim'), { material: { kind: 'reference', id: 'minecraft:gold' }, pattern: { kind: 'reference', id: 'minecraft:sentry' }, showInTooltip: false });
    assert.equal(component(model(value.inventory), 'banner_patterns')[0].color, 'red');
    await value.set(item(1, [{ type: 'trim', data: {
      material: { data: { assetName: 'custom_gold', ingredientId: 1, itemModelIndex: 0.25,
        overrideArmorAssets: [{ key: 0, value: 'custom_leather' }], description: { type: 'string', value: '材料' } } },
      pattern: { data: { assetId: 'sentry', templateItemId: 1, description: { type: 'string', value: '纹样' }, decal: true } }, showInTooltip: true
    } }, { type: 'banner_patterns', data: { layers: [{ pattern: { data: { assetId: 'base', translationKey: 'block.custom.pattern' } }, colorId: -1 }] } }]));
    const trim = component(model(value.inventory), 'trim');
    assert.equal(trim.material.value.ingredient, 'minecraft:stone');assert.equal(trim.material.value.item_model_index, 0.25);
    assert.equal(trim.material.value.override_armor_materials['minecraft:leather'], 'custom_leather');
    assert.equal(trim.material.value.description.contents.text, '材料');assert.equal(trim.pattern.value.description.contents.text, '纹样');
    assert.equal(component(model(value.inventory), 'banner_patterns')[0].color, 'white');
  } finally { value.close(); }
});

test('乐器按整数tick读取，唱片保留注册引用、资源键和完整内联定义', async () => {
  const value = await setup({ registryEntries: { entriesByRegistry: registry => registry === 'minecraft:jukebox_song' ? ['minecraft:cat'] : null } });
  try {
    await value.set(item(1, [{ type: 'instrument', data: { instrumentId: 0 } },
      { type: 'jukebox_playable', data: { hasHolder: true, song: { songId: 0 }, showInTooltip: true } }]));
    assert.equal(component(model(value.inventory), 'instrument').id, 'minecraft:ponder_goat_horn');
    assert.equal(component(model(value.inventory), 'jukebox_playable').song.id, 'minecraft:cat');
    await value.set(item(1, [{ type: 'instrument', data: { data: { soundEvent: { data: { soundName: 'custom:horn', fixedRange: 10 } }, useDuration: 140, range: 256 } } },
      { type: 'jukebox_playable', data: { hasHolder: true, song: { data: { soundEvent: { soundId: 0 }, description: { type: 'string', value: '唱片' }, lengthInSeconds: 123.5, comparatorOutput: 15 } }, showInTooltip: false } }]));
    const instrument = component(model(value.inventory), 'instrument').value, song = component(model(value.inventory), 'jukebox_playable').song.value;
    assert.equal(instrument.use_duration, 140);assert.equal(instrument.range, 256);assert.equal(instrument.sound_event.sound_id, 'custom:horn');
    assert.equal(song.description.contents.text, '唱片');assert.equal(song.length_in_seconds, 123.5);assert.equal(song.comparator_output, 15);
    await value.set(item(1, [{ type: 'jukebox_playable', data: { hasHolder: false, song: 'custom:disc', showInTooltip: false } }]));
    assert.deepEqual(component(model(value.inventory), 'jukebox_playable'), { song: { kind: 'key', id: 'custom:disc' }, showInTooltip: false });
  } finally { value.close(); }
});

test('可放置和可破坏谓词保留方块集合、重复属性和独立可选界限', async () => {
  const value = await setup();
  try {
    const nbt = { type: 'compound', value: { CustomName: { type: 'string', value: 'box' } } };
    await value.set(item(1, [{ type: 'can_place_on', data: { predicates: [{ blockSet: { name: 'minecraft:logs' }, properties: [
      { name: 'axis', isExactMatch: true, value: { exactValue: 'x' } },
      { name: 'axis', isExactMatch: false, value: { minValue: undefined, maxValue: 'z' } }
    ], nbt }], showTooltip: false } }, { type: 'can_break', data: { predicates: [{ blockSet: { blockIds: [0, 1] }, properties: undefined, nbt: undefined }], showTooltip: true } }]));
    const actual = model(value.inventory), place = component(actual, 'can_place_on');
    assert.deepEqual(place.predicates[0].blocks, { kind: 'tag', tag: 'minecraft:logs' });
    assert.deepEqual(place.predicates[0].state, [{ name: 'axis', exact: 'x' }, { name: 'axis', min: null, max: 'z' }]);
    assert.equal(place.predicates[0].nbt.value.CustomName.value, 'box');assert.equal(place.showInTooltip, false);
    assert.deepEqual(component(actual, 'can_break').predicates[0].blocks, { kind: 'direct', entries: ['minecraft:air', 'minecraft:stone'] });
  } finally { value.close(); }
});

test('完整窗口共享预算，失败不发布部分槽位或改变既有快照', async () => {
  const value = await setup({ limits: { maxNodes: 128 } });
  try {
    await value.window(Array.from({ length: 46 }, () => ({ itemCount: 0 })));
    const before = value.inventory.snapshot();
    await assert.rejects(value.set(item(838)), error => error instanceof Error && isComponentDecodeBudgetError(error.cause));
    assert.equal(value.inventory.snapshot(), before);
  } finally { value.close(); }
  const recovered = await setup({ limits: { maxNodes: 128 } });
  try {
    await recovered.set(item(1));
    assert.equal(model(recovered.inventory).id, 'minecraft:stone');
  } finally { recovered.close(); }
});

test('不同物品的完整46槽与光标形成完整库存，来源不可跨连接使用', async () => {
  const value = await setup(), other = await setup();
  try {
    await value.window(Array.from({ length: 46 }, (_, index) => item([838, 800, 1192, 1091][index % 4])));
    const snapshot = value.inventory.snapshot();
    assert.equal(snapshot.complete, true);
    assert.deepEqual(snapshot.unresolvedSlots, []);
    assert.equal(snapshot.cursor?.kind, 'empty');
    const slot = snapshot.slots[36]; assert.ok(slot);
    assert.equal(other.sources.observation(slot, scope), null);
    assert.throws(() => other.inventory.applySetSlot({ sequence: 10, windowId: 0, stateId: 1, slot: 36, item: item(838) }), NetworkItemSourceError);
  } finally { value.close(); other.close(); }
});

test('实际Slot字节中的名称Hover解析完整物品，并沿父预算递归名称',async()=>{
  const value=await setup();
  /** @param {string} text */const string=text=>({type:'string',value:text});
  /** @param {Record<string,any>} fields */const compound=fields=>({type:'compound',value:fields});
  const child=JSON.stringify({text:'子物品',hoverEvent:{action:'show_item',contents:'golden_apple'}});
  const name=compound({text:string('展示'),hoverEvent:compound({action:string('show_item'),contents:compound({
    id:string('diamond_sword'),count:{type:'int',value:3},components:compound({damage:{type:'int',value:8},custom_name:string(child)})
  })})});
  try {
    await value.set(item(1,[{type:'custom_name',data:name}]));
    const outer=component(model(value.inventory),'custom_name').style.hoverEvent.value;
    assert.equal(outer.id,'minecraft:diamond_sword');assert.equal(outer.count,3);
    const values=new Map(outer.components.map((/** @type {any} */ entry)=>[entry.type,entry.value]));
    assert.equal(values.get('minecraft:damage'),8);
    assert.equal(values.get('minecraft:custom_name').style.hoverEvent.value.id,'minecraft:golden_apple');
    const before=value.inventory.snapshot();
    const invalid=compound({text:string('bad'),hoverEvent:compound({action:string('show_item'),contents:string('missing:item')})});
    await assert.rejects(value.set(item(1,[{type:'custom_name',data:invalid}])));
    assert.equal(value.inventory.snapshot(),before);
  } finally {value.close();}
});

test('名称Hover缺少动态注册表时保留未解析，补齐后完整解码',async()=>{
  const name={type:'compound',value:{text:{type:'string',value:'附魔展示'},hoverEvent:{type:'compound',value:{
    action:{type:'string',value:'show_item'},contents:{type:'compound',value:{id:{type:'string',value:'diamond_sword'},
      components:{type:'compound',value:{enchantments:{type:'compound',value:{sharpness:{type:'int',value:5}}}}}}}
  }}}};
  const unavailable=await setup(),available=await setup({registryEntries:{entriesByRegistry:registry=>registry==='minecraft:enchantment'?['minecraft:sharpness']:null}});
  try {
    await unavailable.window(Array.from({length:46},()=>({itemCount:0})));
    await unavailable.set(item(1,[{type:'custom_name',data:name}]));
    assert.deepEqual(unavailable.inventory.snapshot().unresolvedSlots,[36]);
    await available.set(item(1,[{type:'custom_name',data:name}]));
    const shown=component(model(available.inventory),'custom_name').style.hoverEvent.value;
    assert.equal(component(shown,'enchantments').levels[0].level,5);
  } finally {unavailable.close();available.close();}
});

test('真实库存Slot出站只重写count，候选值、跨Bot与过期来源不能改写组件字节',async()=>{
  const value=await setup({mutate(parsed){
    if(parsed.data.name==='set_slot')parsed.data.params.item.components[0].data={type:'string',value:'候选改写'};
  }}),other=await setup();
  const output=createPacketBoundary({state:'play',direction:'toServer',data:minecraftProtocolData,slotSources:value.sources});
  const foreign=createPacketBoundary({state:'play',direction:'toServer',data:minecraftProtocolData,slotSources:other.sources});
  const reader=createPacketBoundary({state:'play',direction:'toServer',data:minecraftProtocolData});
  try {
    await value.set(item(838,[{type:'custom_name',data:{type:'string',value:'原始名字'}},{type:'damage',data:7}],[],5));
    const observed=model(value.inventory),encoded=networkItemWriteReference(observed,128),empty=networkItemWriteReference(observed,0);
    const packet={name:'window_click',params:{windowId:0,stateId:0,slot:36,mouseButton:0,mode:0,
      changedSlots:[{location:36,item:encoded}],cursorItem:empty}};
    const result=reader.decode(output.encode(packet)).data.params;
    assert.equal(result.changedSlots[0].item.itemCount,128);
    assert.deepEqual(result.changedSlots[0].item.components,[{type:'custom_name',data:{type:'string',value:'原始名字'}},{type:'damage',data:7}]);
    assert.deepEqual(result.cursorItem,{itemCount:0});
    assert.throws(()=>foreign.encode(packet));
    assert.throws(()=>networkItemWriteReference({...observed},1));
    value.close();assert.throws(()=>output.encode(packet));
  } finally {value.close();other.close();output.dispose();foreign.dispose();reader.dispose();}
});
