import test from 'node:test';
import assert from 'node:assert/strict';
import { createComponentDecodeBudget } from '../src/adapters/minecraft/componentDecodeBudget.js';
import { readComponentSnbtValue } from '../src/adapters/minecraft/componentSnbt.js';
import { decodeRegistryEntry, UnsupportedRegistryCodecError } from '../src/adapters/minecraft/registryEntryCodec.js';
import { isComponentCodecDataError } from '../src/adapters/minecraft/componentCodecControl.js';
import { builtinItemDefaults } from '../src/rules/itemRules.js';
import { minecraftBuiltInRegistryCatalog } from '../src/adapters/minecraft/builtInRegistryData.js';
import { generatedItemDataAvailable } from '../tools/lib/item-defaults-checks.mjs';

/** @param {string} source @param {ReturnType<typeof createComponentDecodeBudget>} budget */
function nbt(source, budget) {
  const parsed = readComponentSnbtValue(source, budget);
  assert.equal(source.slice(parsed.cursor).trim(), '');
  return parsed.tag;
}
/** @param {string} registry @param {string} source @param {(registryRef:string,entryRef:string)=>boolean} [resolve]
 * @param {import('../src/contracts/item-rules.js').BuiltinItemDefaultsPort} [itemDefaults] */
function decode(registry, source, resolve = () => true, itemDefaults = builtinItemDefaults) {
  const budget = createComponentDecodeBudget();
  return decodeRegistryEntry('minecraft:' + registry, nbt(source, budget), resolve, budget, {itemDefaults});
}

test('动态注册标量按原生数值转换，忽略未消费字段并保留默认值', () => {
  const painting = decode('painting_variant', '{width:4294967298L,height:3.9d,asset_id:"custom:art",extra:7}');
  assert.equal(painting.width, 2);
  assert.equal(painting.height, 3);
  assert.equal(painting.asset_id, 'custom:art');
  assert.equal(Object.hasOwn(painting, 'extra'), false);
  assert.ok(Object.isFrozen(painting));
  const damage = decode('damage_type', '{message_id:"",scaling:"always",exhaustion:-2.5f}');
  assert.equal(damage.message_id, '');
  assert.equal(damage.exhaustion, -2.5);
  assert.equal(damage.effects, 'hurt');
  assert.equal(damage.death_message_type, 'default');
});

test('动态注册的范围、严格可选和枚举失败保持为数据错误', () => {
  for (const source of ['{width:0,height:1,asset_id:"x"}', '{width:1,height:17,asset_id:"x"}', '{width:1,height:1,asset_id:"INVALID"}']) {
    assert.throws(() => decode('painting_variant', source), isComponentCodecDataError);
  }
  assert.throws(() => decode('damage_type', '{message_id:"x",scaling:"other",exhaustion:0f}'), isComponentCodecDataError);
  assert.throws(() => decode('damage_type', '{message_id:"x",scaling:"never",exhaustion:0f,effects:5}'), isComponentCodecDataError);
  assert.throws(() => decode('damage_type', '{message_id:"x",scaling:"never"}'), isComponentCodecDataError);
});

test('盔甲纹样复用Component，decal使用原生orElse回退并解析固定注册引用', () => {
  const value = decode('trim_pattern', '{asset_id:"x",template_item:"iron_ingot",description:"图案",decal:"invalid"}');
  assert.equal(value.asset_id, 'minecraft:x');
  assert.equal(value.template_item, 'minecraft:iron_ingot');
  assert.equal(value.description.contents.text, '图案');
  assert.equal(value.decal, false);
  assert.throws(() => decode('trim_pattern', '{asset_id:"x",template_item:"missing",description:"图案"}', () => false), isComponentCodecDataError);
});

test('盔甲材质映射验证键引用，资源路径与普通float沿原生语义', () => {
  const value = decode('trim_material', '{asset_name:"",ingredient:"iron_ingot",item_model_index:-4f,override_armor_materials:{"iron":"darker"},description:"材质"}');
  assert.equal(value.asset_name, '');
  assert.equal(value.item_model_index, -4);
  assert.equal(value.override_armor_materials['minecraft:iron'], 'darker');
  assert.throws(() => decode('trim_material', '{asset_name:"bad:name",ingredient:"iron_ingot",item_model_index:1f,description:"材质"}'), isComponentCodecDataError);
});

test('盔甲材质映射拒绝规范化重名并保留不同材质', () => {
  const prefix = '{asset_name:"iron",ingredient:"iron_ingot",item_model_index:1f,description:"材质",override_armor_materials:';
  assert.throws(() => decode('trim_material', prefix + '{iron:"a","minecraft:iron":"b"}}'), isComponentCodecDataError);
  const value = decode('trim_material', prefix + '{iron:"a",gold:"b"}}');
  assert.equal(value.override_armor_materials['minecraft:iron'], 'a');
  assert.equal(value.override_armor_materials['minecraft:gold'], 'b');
});

test('配置注册的隔离NBT快照无需原始映射遍历来源即可解析盔甲材质', () => {
  const budget=createComponentDecodeBudget();
  const input=structuredClone(nbt('{asset_name:"iron",ingredient:"iron_ingot",item_model_index:1f,description:"material",override_armor_materials:{iron:"dark"}}',budget));
  const value=decodeRegistryEntry('minecraft:trim_material',input,()=>true);
  assert.equal(value.override_armor_materials['minecraft:iron'],'dark');
});

test('狼变种保持命名标签与直接成员列表的区别', () => {
  const prefix = '{wild_texture:"wolf/wild",tame_texture:"wolf/tame",angry_texture:"wolf/angry",biomes:';
  const named = decode('wolf_variant', prefix + '"#minecraft:is_forest"}');
  assert.deepEqual(named.biomes, { kind: 'tag', registryRef: 'minecraft:worldgen/biome', tagRef: 'minecraft:is_forest' });
  const direct = decode('wolf_variant', prefix + '["plains","forest"]}');
  assert.deepEqual(direct.biomes.entries, ['minecraft:plains', 'minecraft:forest']);
});

test('聊天类型使用Component Style与固定参数，未知参数拒绝', () => {
  const source = '{chat:{translation_key:"chat.type.text",parameters:["sender","content"]},narration:{translation_key:"chat.type.text.narrate",parameters:["sender","content"],style:{italic:1b}}}';
  const value = decode('chat_type', source);
  assert.deepEqual(value.chat.parameters, ['sender', 'content']);
  assert.equal(value.narration.style.italic, true);
  assert.ok(value.chat.style);
  assert.throws(() => decode('chat_type', source.replace('"sender"', '"invented"')), isComponentCodecDataError);
});

test('唱片支持注册声音与内联声音，range按宽松可选解码', () => {
  const prefix = '{description:"唱片",length_in_seconds:12.5f,comparator_output:15,sound_event:';
  assert.deepEqual(decode('jukebox_song', prefix + '"music_disc.cat"}').sound_event, { kind: 'reference', id: 'minecraft:music_disc.cat' });
  const inline = decode('jukebox_song', prefix + '{sound_id:"custom:sound",range:"invalid"}}');
  assert.equal(inline.sound_event.sound_id, 'custom:sound');
  assert.equal(inline.sound_event.range, null);
  assert.throws(() => decode('jukebox_song', prefix.replace('12.5f', '0f') + '"music_disc.cat"}'), isComponentCodecDataError);
});

test('未知注册Codec具有独立状态', () => {
  assert.throws(() => decode('missing_registry', '{}'), error => error instanceof UnsupportedRegistryCodecError && error.type === 'minecraft:missing_registry');
});

const dimensionFields = 'has_skylight:1b,has_ceiling:0b,ultrawarm:0b,natural:1b,coordinate_scale:1d,' +
  'bed_works:1b,respawn_anchor_works:0b,min_y:-64,height:384,logical_height:384,infiniburn:"#infiniburn_overworld",' +
  'ambient_light:3.5f,piglin_safe:0b,has_raids:1b,monster_spawn_block_light_limit:0';

test('完整维度规则保留几何、普通float与宽松字段语义', () => {
  const value = decode('dimension_type', '{' + dimensionFields + ',fixed_time:"invalid",effects:7,monster_spawn_light_level:7}');
  assert.equal(value.min_y, -64);
  assert.equal(value.height, 384);
  assert.equal(value.ambient_light, 3.5);
  assert.equal(value.fixed_time, null);
  assert.equal(value.effects, 'minecraft:overworld');
  assert.equal(value.infiniburn, 'minecraft:infiniburn_overworld');
  assert.equal(value.monster_spawn_light_level.minimum, 7);
  assert.equal(value.monster_spawn_light_level.maximum, 7);
});

test('维度整数供应器验证范围、几何及缩放，支持数值和uniform', () => {
  const body = '{' + dimensionFields + ',monster_spawn_light_level:{type:"uniform",min_inclusive:0,max_inclusive:15}}';
  const value = decode('dimension_type', body);
  assert.equal(value.monster_spawn_light_level.type, 'minecraft:uniform');
  for (const invalid of [body.replace('max_inclusive:15', 'max_inclusive:16'), body.replace('height:384', 'height:383'),
    body.replace('coordinate_scale:1d', 'coordinate_scale:0d'), body.replace('"#infiniburn_overworld"', '"infiniburn_overworld"')]) {
    assert.throws(() => decode('dimension_type', invalid), isComponentCodecDataError);
  }
});

test('clamped保留原生声明范围公式，normal不附加deviation正值条件', () => {
  const prefix = '{' + dimensionFields + ',monster_spawn_light_level:';
  const clamped = decode('dimension_type', prefix + '{type:"clamped",source:20,min_inclusive:0,max_inclusive:15}}');
  assert.equal(clamped.monster_spawn_light_level.minimum, 20);
  assert.equal(clamped.monster_spawn_light_level.maximum, 15);
  const normal = decode('dimension_type', prefix + '{type:"clamped_normal",mean:7f,deviation:-1f,min_inclusive:0,max_inclusive:15}}');
  assert.equal(normal.monster_spawn_light_level.deviation, -1);
  assert.throws(() => decode('dimension_type', prefix + '{type:"clamped",source:-1,min_inclusive:-1,max_inclusive:10}}'), isComponentCodecDataError);
});

test('加权整数供应器允许零权重，声明范围包含零权重项且总量有界', () => {
  const prefix = '{' + dimensionFields + ',monster_spawn_light_level:{type:"weighted_list",distribution:';
  const valid = decode('dimension_type', prefix + '[{data:0,weight:0},{data:15,weight:2}]}}');
  assert.equal(valid.monster_spawn_light_level.minimum, 0);
  assert.equal(valid.monster_spawn_light_level.maximum, 15);
  assert.equal(decode('dimension_type', prefix + '[{data:7,weight:0}]}}').monster_spawn_light_level.minimum, 7);
  for (const distribution of ['[]', '[{data:20,weight:0},{data:7,weight:1}]',
    '[{data:7,weight:-1}]', '[{data:1,weight:2147483647},{data:2,weight:1}]']) {
    assert.throws(() => decode('dimension_type', prefix + distribution + '}}'), isComponentCodecDataError);
  }
});

const biomeFields = 'has_precipitation:1b,temperature:-2f,downfall:2f,';
const biomeColors = 'fog_color:-1,water_color:4294967297L,water_fog_color:3,sky_color:4';

test('生物群系网络规则只要求气候与效果，颜色及气候保留原生数值', () => {
  const value = decode('worldgen/biome', '{' + biomeFields + 'effects:{' + biomeColors + '}}');
  assert.equal(value.temperature, -2);
  assert.equal(value.downfall, 2);
  assert.equal(value.temperature_modifier, 'none');
  assert.equal(value.effects.fog_color, -1);
  assert.equal(value.effects.water_color, 1);
  assert.equal(value.effects.music, null);
  assert.equal(value.effects.grass_color_modifier, 'none');
});

test('生物群系环境声音、音乐与无参数粒子完整保留字段', () => {
  const value = decode('worldgen/biome', '{' + biomeFields + 'effects:{' + biomeColors +
    ',particle:{options:{type:"ash"},probability:2f},ambient_sound:"ambient.cave",' +
    'mood_sound:{sound:"ambient.cave",tick_delay:6000,block_search_extent:8,offset:2d},' +
    'additions_sound:{sound:"ambient.cave",tick_chance:0.02d},' +
    'music:{sound:"music.overworld.plains",min_delay:12000,max_delay:24000,replace_current_music:0b}}}');
  assert.equal(value.effects.particle.options.type, 'minecraft:ash');
  assert.equal(value.effects.particle.probability, 2);
  assert.equal(value.effects.mood_sound.block_search_extent, 8);
  assert.equal(value.effects.music.max_delay, 24000);
  assert.equal(value.effects.music.replace_current_music, false);
});

/** @param {import('../src/contracts/item-rules.js').BuiltinItemDefaultsPort} itemDefaults */
function assertBiomeItemParticle(itemDefaults) {
  const data = '{' + biomeFields + 'effects:{' + biomeColors + ',particle:{options:{type:"item",item:{id:"diamond_sword",components:{damage:7}}},probability:1f}}}';
  const value = decode('worldgen/biome', data, undefined, itemDefaults);
  assert.equal(value.effects.particle.options.item.id, 'minecraft:diamond_sword');
  assert.equal(value.effects.particle.options.item.count, 1);
  assert.equal(value.effects.particle.options.item.components.find(/** @param {any} component */ component => component.type === 'minecraft:damage').value, 7);
}

test('生物群系严格可选字段与物品粒子必需字段均拒绝非法输入', () => {
  assert.throws(() => decode('worldgen/biome', '{' + biomeFields + 'effects:{' + biomeColors + ',grass_color:"bad"}}'), isComponentCodecDataError);
  assert.throws(() => decode('worldgen/biome', '{' + biomeFields + 'effects:{' + biomeColors + ',particle:{options:{type:"item"},probability:1f}}}'),
    isComponentCodecDataError);
  const id = 'minecraft:diamond_sword';
  const networkId = minecraftBuiltInRegistryCatalog.entriesByRegistry('minecraft:item')?.indexOf(id) ?? -1;
  assert.ok(networkId >= 0);
  const prototype = { id, networkId, maxStackSize:1, descriptionId:'test.particle', craftingRemainder:null, components:{'minecraft:damage':2} };
  assertBiomeItemParticle({read:index=>index===networkId ? prototype : null});
});

test('生物群系物品粒子的显式损伤覆盖本地官方默认值', {
  skip: generatedItemDataAvailable(false) ? false : '需要本地 npm run rules:generate 才能核对官方原型。'
}, () => assertBiomeItemParticle(builtinItemDefaults));

const enchantmentFields = 'description:"附魔",supported_items:"#minecraft:enchantable/sword",weight:5,max_level:3,' +
  'min_cost:{base:1,per_level_above_first:10},max_cost:{base:20,per_level_above_first:10},anvil_cost:2,slots:["mainhand"]';

test('附魔定义复用文本、HolderSet和成本语义，缺省效果与互斥集合为空', () => {
  const value = decode('enchantment', '{' + enchantmentFields + '}');
  assert.equal(value.description.contents.text, '附魔');
  assert.equal(value.supported_items.tagRef, 'minecraft:enchantable/sword');
  assert.equal(value.primary_items, null);
  assert.deepEqual(value.exclusive_set.entries, []);
  assert.deepEqual(value.effects, {});
  for (const fields of [enchantmentFields.replace('weight:5', 'weight:0'), enchantmentFields.replace('max_level:3', 'max_level:256')]) {
    assert.throws(() => decode('enchantment', '{' + fields + '}'), isComponentCodecDataError);
  }
});

test('附魔效果按真实直接值和条件列表分派，条件校验对应上下文', () => {
  const value = decode('enchantment', '{' + enchantmentFields + ',effects:{"minecraft:damage":[{effect:{type:"add",value:2f}}],' +
    '"minecraft:crossbow_charge_time":{type:"multiply",factor:0.5f},"minecraft:trident_sound":["item.trident.riptide_1"]}}');
  assert.equal(value.effects['minecraft:damage'][0].effect.value, 2);
  assert.equal(value.effects['minecraft:crossbow_charge_time'].factor, 0.5);
  assert.equal(value.effects['minecraft:trident_sound'][0].id, 'minecraft:item.trident.riptide_1');
  assert.throws(() => decode('enchantment', '{' + enchantmentFields + ',effects:{"minecraft:damage":[{effect:{type:"add",value:2f},requirements:{condition:"match_tool"}}]}}'), isComponentCodecDataError);
});
