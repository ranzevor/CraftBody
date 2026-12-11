import test from 'node:test';
import assert from 'node:assert/strict';
import { createComponentDecodeBudget } from '../src/adapters/minecraft/componentDecodeBudget.js';
import { createComponentDomainOps } from '../src/adapters/minecraft/componentDomainOps.js';
import { readComponentSnbtValue } from '../src/adapters/minecraft/componentSnbt.js';
import { createRegistryCodecValues } from '../src/adapters/minecraft/registryCodecValues.js';
import { decodeRegistryNumberProvider, decodeRegistryIntRange } from '../src/adapters/minecraft/registryNumberProvider.js';
import { decodeRegistryFloatProvider } from '../src/adapters/minecraft/registryFloatProvider.js';
import { decodeRegistryLootCondition } from '../src/adapters/minecraft/registryLootCondition.js';
import { decodeRegistryEntityPredicate } from '../src/adapters/minecraft/registryPredicates.js';
import { decodeEnchantmentLevel } from '../src/adapters/minecraft/registryEnchantmentValue.js';
import { decodeRegistryEntry } from '../src/adapters/minecraft/registryEntryCodec.js';
import { isComponentCodecDataError } from '../src/adapters/minecraft/componentCodecControl.js';

/** @typedef {(value:ReturnType<typeof createRegistryCodecValues>,input:unknown)=>any} Decode */
/** @param {string} source @param {Decode} read */
function decode(source, read) {
  const budget = createComponentDecodeBudget();
  const tag = readComponentSnbtValue(source, budget).tag;
  const ops = createComponentDomainOps('nbt', tag, budget);
  return read(createRegistryCodecValues(ops, () => true), ops.root);
}
/** @param {string} source @param {readonly string[]} parameters */
function condition(source, parameters) {
  return decode(source, (value, input) => decodeRegistryLootCondition(value, input, new Set(parameters)));
}

test('数字供应器保留typed失败后的uniform备选、引用集合及原生宽松scale', () => {
  const uniform = decode('{type:"unknown",min:5f,max:1f}', decodeRegistryNumberProvider);
  assert.equal(uniform.type, 'minecraft:uniform');
  assert.equal(uniform.min.value, 5);
  assert.equal(uniform.max.value, 1);
  const score = decode('{type:"score",target:"attacker",score:"kills",scale:"invalid"}', decodeRegistryNumberProvider);
  assert.deepEqual(score.contextParameters, ['ATTACKING_ENTITY']);
  assert.equal(score.scale, 1);
  assert.deepEqual(decode('{type:"enchantment_level",amount:2f}', decodeRegistryNumberProvider).contextParameters, []);
  assert.equal(decode('{type:"binomial",n:-1f,p:2f}', decodeRegistryNumberProvider).n.value, -1);
  assert.ok(decode('{type:"storage",storage:"craftbody:data",path:"counter"}', decodeRegistryNumberProvider).compiledPath);
});

test('动态IntRange与实体数值范围接受倒序边界和空范围', () => {
  const range = decode('{min:5,max:1}', decodeRegistryIntRange);
  assert.equal(range.min.value, 5);
  assert.equal(range.max.value, 1);
  assert.equal(decode('{}', decodeRegistryIntRange).min, null);
  const entity = decode('{movement:{horizontal_speed:{min:2d,max:1d}},flags:{is_on_ground:1b},periodic_tick:5}', decodeRegistryEntityPredicate);
  assert.equal(entity.movement.horizontal_speed.min, 2);
  assert.equal(entity.movement.horizontal_speed.max, 1);
  assert.equal(entity.flags.is_on_ground, true);
  assert.throws(() => decode('{periodic_tick:0}', decodeRegistryEntityPredicate), isComponentCodecDataError);
});

test('条件分别校验附魔上下文，复合与隐式all_of可为空', () => {
  assert.deepEqual(condition('[]', []).terms, []);
  assert.deepEqual(condition('{condition:"all_of",terms:[]}', []).terms, []);
  assert.equal(condition('{condition:"match_tool",predicate:{items:"#enchantable/armor"}}', ['TOOL']).predicate.items.kind, 'tag');
  assert.throws(() => condition('{condition:"match_tool"}', ['ORIGIN', 'THIS_ENTITY']), isComponentCodecDataError);
  assert.throws(() => condition('{condition:"reference",name:"craftbody:predicate"}', []), isComponentCodecDataError);
  assert.throws(() => condition('{condition:"killed_by_player"}', ['THIS_ENTITY']), isComponentCodecDataError);
  assert.throws(() => condition('{condition:"enchantment_active_check",active:1b}', ['THIS_ENTITY']), isComponentCodecDataError);
  assert.equal(condition('{condition:"enchantment_active_check",active:1b}', ['ENCHANTMENT_ACTIVE']).active, true);
});

test('隐式all_of接受NBT空数值数组，非条件元素仍拒绝', () => {
  for (const source of ['[B;]', '[I;]', '[L;]']) assert.deepEqual(condition(source, []).terms, []);
  for (const source of ['[B;1b]', '[I;1]', '[L;1L]']) assert.throws(() => condition(source, []), isComponentCodecDataError);
});

test('NBT谓词接受直接CompoundTag和SNBT，非法根保持拒绝', () => {
  const direct = decode('{nbt:{Health:20f,Tags:["test"]}}', decodeRegistryEntityPredicate);
  const text = decode('{nbt:"{Health:20f,Tags:[\\\"test\\\"]}"}', decodeRegistryEntityPredicate);
  assert.deepEqual(direct.nbt, text.nbt);
  assert.ok(Object.isFrozen(direct.nbt));
  const location = condition('{condition:"location_check",predicate:{block:{nbt:{x:1}}}}', ['ORIGIN']);
  assert.equal(location.predicate.block.nbt.type, 'compound');
  assert.throws(() => decode('{nbt:[1,2]}', decodeRegistryEntityPredicate), isComponentCodecDataError);
});

test('伤害与位置条件保留标签、主体和驼峰偏移字段', () => {
  const damage = condition('{condition:"damage_source_properties",predicate:{tags:[{id:"is_fall",expected:1b}],is_direct:0b}}', ['DAMAGE_SOURCE', 'ORIGIN']);
  assert.equal(damage.predicate.tags[0].id, 'minecraft:is_fall');
  assert.equal(damage.predicate.is_direct, false);
  assert.equal(condition('{condition:"entity_properties",entity:"this"}', ['THIS_ENTITY', 'ORIGIN']).predicate, null);
  const location = condition('{condition:"location_check",offsetX:3,offsetY:-1,predicate:{can_see_sky:1b}}', ['ORIGIN']);
  assert.equal(location.offsetX, 3);
  assert.equal(location.offsetZ, 0);
  assert.equal(location.predicate.can_see_sky, true);
});

test('方块状态条件只验证属性名，概率条件保留自身原生引用规则', () => {
  const block = condition('{condition:"block_state_property",block:"oak_log",properties:{axis:"impossible"}}', ['BLOCK_STATE']);
  assert.equal(block.properties.axis, 'impossible');
  assert.throws(() => condition('{condition:"block_state_property",block:"stone",properties:{axis:"y"}}', ['BLOCK_STATE']), isComponentCodecDataError);
  const chance = condition('{condition:"random_chance",chance:{type:"score",target:"attacker",score:"x"}}', []);
  assert.deepEqual(chance.chance.contextParameters, ['ATTACKING_ENTITY']);
  assert.throws(() => condition('{condition:"value_check",value:{type:"score",target:"attacker",score:"x"},range:{}}', []), isComponentCodecDataError);
});

test('浮点供应器保留NaN比较与梯形负平台语义', () => {
  assert.equal(decode('{type:"trapezoid",min:0f,max:2f,plateau:-1f}', decodeRegistryFloatProvider).plateau, -1);
  assert.throws(() => decode('{type:"trapezoid",min:0f,max:2f,plateau:3f}', decodeRegistryFloatProvider), isComponentCodecDataError);
  const budget = createComponentDecodeBudget();
  const source = { type: 'compound', value: { type: { type: 'string', value: 'clamped' },
    value: { type: 'float', value: 1 }, min: { type: 'float', value: NaN }, max: { type: 'float', value: 2 } } };
  const ops = createComponentDomainOps('nbt', source, budget);
  assert.ok(Number.isNaN(/** @type {any} */ (decodeEnchantmentLevel(createRegistryCodecValues(ops, () => true), ops.root)).min));
  const second = createComponentDecodeBudget();
  const floatOps = createComponentDomainOps('nbt', { type: 'float', value: NaN }, second);
  assert.ok(Number.isNaN(decodeRegistryFloatProvider(createRegistryCodecValues(floatOps, () => true), floatOps.root, 0, 1).value));
});

test('Unit附魔组件消费compound并忽略额外键，拒绝标量', () => {
  const prefix = '{description:"附魔",supported_items:[],weight:1,max_level:1,min_cost:{base:1,per_level_above_first:0},' +
    'max_cost:{base:1,per_level_above_first:0},anvil_cost:0,slots:[],effects:{"minecraft:prevent_armor_change":';
  const read = /** @param {string} source */ source => {
    const budget = createComponentDecodeBudget();
    const tag = readComponentSnbtValue(source, budget).tag;
    return decodeRegistryEntry('minecraft:enchantment', tag, () => true, budget);
  };
  assert.deepEqual(read(prefix + '{extra:1}}}').effects['minecraft:prevent_armor_change'], {});
  assert.throws(() => read(prefix + '1}}'), isComponentCodecDataError);
});
