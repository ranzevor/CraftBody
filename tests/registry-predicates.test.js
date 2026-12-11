import test from 'node:test';
import assert from 'node:assert/strict';
import { createComponentDecodeBudget } from '../src/adapters/minecraft/componentDecodeBudget.js';
import { createComponentDomainOps } from '../src/adapters/minecraft/componentDomainOps.js';
import { readComponentSnbtValue } from '../src/adapters/minecraft/componentSnbt.js';
import { createRegistryCodecValues } from '../src/adapters/minecraft/registryCodecValues.js';
import { minecraftBuiltInRegistryCatalog } from '../src/adapters/minecraft/builtInRegistryData.js';
import { decodeRegistryEntityPredicate, decodeRegistryItemPredicate, decodeRegistryLocationPredicate } from '../src/adapters/minecraft/registryPredicates.js';
import { isComponentCodecDataError } from '../src/adapters/minecraft/componentCodecControl.js';

/** @typedef {ReturnType<typeof createRegistryCodecValues>} Values */
/** @param {string} source @param {(value:Values,input:unknown)=>any} read
 * @param {(registry:string)=>boolean} [available] */
function decode(source, read, available = () => true) {
  const budget = createComponentDecodeBudget();
  const tag = readComponentSnbtValue(source, budget).tag;
  const ops = createComponentDomainOps('nbt', tag, budget);
  const value = createRegistryCodecValues(ops, (registry, key) => {
    const entries = minecraftBuiltInRegistryCatalog.entriesByRegistry(registry);
    return entries ? entries.includes(key) : ['minecraft:sharpness', 'minecraft:sentry', 'minecraft:amethyst', 'minecraft:cat'].includes(key);
  }, {hasRegistry: available});
  return read(value, ops.root);
}
/** @param {string} source */
function entity(source) { return decode('{type_specific:' + source + '}', decodeRegistryEntityPredicate).type_specific; }
/** @param {string} type @param {string} source */
function item(type, source) { return decode('{predicates:{"' + type + '":' + source + '}}', decodeRegistryItemPredicate).predicates['minecraft:' + type]; }

test('全部枚举变种要求准确字符串且variant必需', () => {
  const examples = { axolotl: 'blue', boat: 'bamboo', fox: 'snow', mooshroom: 'brown', rabbit: 'evil',
    horse: 'dark_brown', llama: 'gray', parrot: 'yellow_blue', tropical_fish: 'clayfish' };
  for (const [type, variant] of Object.entries(examples)) {
    assert.equal(entity('{type:"' + type + '",variant:"' + variant + '"}').variant, variant);
    for (const suffix of ['', ',variant:[]', ',variant:"invalid"']) {
      assert.throws(() => entity('{type:"' + type + '"' + suffix + '}'), isComponentCodecDataError);
    }
  }
  assert.equal(entity('{type:"villager",variant:"plains"}').variant, 'minecraft:plains');
  assert.throws(() => entity('{type:"villager",variant:["plains"]}'), isComponentCodecDataError);
});

test('HolderSet变种保留标签与空集合，缺少variant拒绝', () => {
  for (const type of ['cat', 'painting', 'frog', 'wolf']) {
    assert.equal(entity('{type:"' + type + '",variant:"#craftbody:new"}').variant.kind, 'tag');
    assert.deepEqual(entity('{type:"' + type + '",variant:[]}').variant.entries, []);
    assert.throws(() => entity('{type:"' + type + '"}'), isComponentCodecDataError);
  }
});

test('玩家谓词保留默认模式、空列表、重复模式和倒序Bounds', () => {
  assert.deepEqual(entity('{type:"player"}').gamemode, ['survival', 'creative', 'adventure', 'spectator']);
  assert.deepEqual(entity('{type:"player",gamemode:[]}').gamemode, []);
  assert.deepEqual(entity('{type:"player",gamemode:["survival","survival"]}').gamemode, ['survival', 'survival']);
  assert.equal(entity('{type:"player",level:{min:20,max:1}}').level.max, 1);
  for (const source of ['{type:"player",gamemode:"survival"}', '{type:"player",gamemode:["invalid"]}']) {
    assert.throws(() => entity(source), isComponentCodecDataError);
  }
});

test('玩家统计按类型解析注册引用，配方与进度只核资源语法', () => {
  const player = entity('{type:"player",stats:[{type:"mined",stat:"stone",value:{min:1}},{type:"custom",stat:"jump"}],recipes:{"craftbody:absent":1b},advancements:{"craftbody:absent":{criterion:0b},stone:1b}}');
  assert.equal(player.stats[0].stat, 'minecraft:stone');
  assert.equal(player.stats[1].stat, 'minecraft:jump');
  assert.equal(player.recipes['craftbody:absent'], true);
  assert.equal(player.advancements['craftbody:absent'].criterion, false);
  assert.equal(player.advancements['minecraft:stone'], true);
  for (const field of ['stats:[{type:"mined"}]', 'stats:[{type:"mined",stat:"diamond_sword"}]',
    'stats:[{type:"used",stat:"#tools"}]', 'recipes:{stone:"true"}', 'advancements:{stone:[]}',
    'recipes:{stone:1b,"minecraft:stone":0b}', 'advancements:{stone:1b,"minecraft:stone":0b}']) {
    assert.throws(() => entity('{type:"player",' + field + '}'), isComponentCodecDataError);
  }
});

test('structures依据注册getter存在性处理空集合、标签与实体引用', () => {
  for (const source of ['[]', '[B;]', '[I;]', '[L;]']) {
    const result = decode('{structures:' + source + '}', decodeRegistryLocationPredicate, () => false);
    assert.deepEqual(result.structures.entries, []);
  }
  for (const source of ['"stone"', '["stone"]', '"#village"', '{type:"jigsaw"}']) {
    assert.throws(() => decode('{structures:' + source + '}', decodeRegistryLocationPredicate, () => false), isComponentCodecDataError);
  }
  assert.equal(decode('{structures:"#craftbody:new"}', decodeRegistryLocationPredicate).structures.registryRef, 'minecraft:worldgen/structure');
});

test('十四类物品子谓词沿用各自载荷与缺省约束', () => {
  assert.equal(item('damage', '{damage:{min:5,max:1}}').damage.min, 5);
  assert.equal(item('enchantments', '[{enchantments:"sharpness",levels:3}]')[0].levels.max, 3);
  assert.deepEqual(item('stored_enchantments', '[]'), []);
  assert.deepEqual(item('potion_contents', '[]').entries, []);
  assert.equal(item('custom_data', '{key:1}').type, 'compound');
  assert.equal(item('container', '{items:{contains:[{items:"stone"}]}}').items.contains[0].items.entries[0], 'minecraft:stone');
  assert.deepEqual(item('bundle_contents', '{items:{contains:[],count:[],size:0}}').items.count, []);
  assert.equal(item('firework_explosion', '{shape:"star",has_trail:0b}').has_trail, false);
  assert.equal(item('firework_explosion', '{}').has_trail, null);
  assert.equal(item('fireworks', '{explosions:{count:[{test:{has_twinkle:1b},count:2}]},flight_duration:3}').flight_duration.min, 3);
  assert.deepEqual(item('writable_book_content', '{pages:{contains:["one","two"]}}').pages.contains, ['one', 'two']);
  assert.equal(item('written_book_content', '{pages:{contains:["page"]},generation:2}').pages.contains[0].contents.text, 'page');
  assert.equal(item('written_book_content', '{}').resolved, null);
  assert.equal(item('attribute_modifiers', '{modifiers:{contains:[{attribute:"generic.attack_damage",id:"base",operation:"add_value",slot:"mainhand"}]}}').modifiers.contains[0].id, 'minecraft:base');
  assert.equal(item('trim', '{material:"amethyst",pattern:"sentry"}').material.entries[0], 'minecraft:amethyst');
  assert.equal(item('jukebox_playable', '{song:"cat"}').song.entries[0], 'minecraft:cat');
});

test('物品子谓词严格校验字段、集合计数、注册引用与规范化重复', () => {
  for (const [type, source] of [['enchantments', '{}'], ['custom_data', '[1]'], ['firework_explosion', '{shape:"invalid"}'],
    ['firework_explosion', '{has_trail:"false"}'], ['fireworks', '{explosions:{count:[{test:{}}]}}'],
    ['writable_book_content', '{pages:{contains:[{raw:"x"}]}}'], ['attribute_modifiers', '{modifiers:{contains:[{slot:"all"}]}}'],
    ['trim', '{material:"missing"}'], ['container', '{items:{contains:[{count:"invalid"}]}}']]) {
    assert.throws(() => item(type, source), isComponentCodecDataError);
  }
  assert.throws(() => decode('{predicates:{damage:{},"minecraft:damage":{}}}', decodeRegistryItemPredicate), isComponentCodecDataError);
  assert.throws(() => item('unknown', '{}'), isComponentCodecDataError);
  assert.equal(decode('{items:"stone",predicates:{damage:{durability:{min:1}}}}', decodeRegistryItemPredicate).items.entries[0], 'minecraft:stone');
});

test('组件精确谓词复用真实NBT组件语义并拒绝重复规范键', () => {
  const result = decode('{components:{damage:7,unbreakable:{},custom_name:"工具"}}', decodeRegistryItemPredicate);
  assert.equal(result.components['minecraft:damage'], 7);
  assert.equal(result.components['minecraft:custom_name'].contents.text, '工具');
  for (const source of ['{components:{damage:-1}}', '{components:{damage:1,"minecraft:damage":2}}', '{components:{unknown:{}}}']) {
    assert.throws(() => decode(source, decodeRegistryItemPredicate), isComponentCodecDataError);
  }
});
