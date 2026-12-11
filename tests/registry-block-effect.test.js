import test from 'node:test';
import assert from 'node:assert/strict';
import { createComponentDecodeBudget } from '../src/adapters/minecraft/componentDecodeBudget.js';
import { createComponentDomainOps } from '../src/adapters/minecraft/componentDomainOps.js';
import { readComponentSnbtValue } from '../src/adapters/minecraft/componentSnbt.js';
import { createRegistryCodecValues } from '../src/adapters/minecraft/registryCodecValues.js';
import { decodeRegistryBlockState, decodeRegistryBlockPredicate } from '../src/adapters/minecraft/registryBlockCodec.js';
import { decodeRegistryParticle } from '../src/adapters/minecraft/registryBiomeCodec.js';
import { decodeEnchantmentEntityEffect } from '../src/adapters/minecraft/registryEntityEffect.js';
import { isComponentCodecDataError } from '../src/adapters/minecraft/componentCodecControl.js';

/** @param {string} source @param {(value:ReturnType<typeof createRegistryCodecValues>,input:unknown)=>any} read */
function decode(source, read) {
  const budget = createComponentDecodeBudget();
  const ops = createComponentDomainOps('nbt', readComponentSnbtValue(source, budget).tag, budget);
  return read(createRegistryCodecValues(ops, () => true), ops.root);
}

test('BlockState属性逐项保留合法值，错误值、未知键和错误Properties沿用默认', () => {
  const selected = decode('{Name:"oak_log",Properties:{axis:"x",unknown:"value"}}', decodeRegistryBlockState);
  assert.equal(selected.properties.axis, 'x');
  const fallback = decode('{Name:"oak_log",Properties:{axis:"invalid"}}', decodeRegistryBlockState);
  assert.equal(fallback.properties.axis, 'y');
  assert.equal(decode('{Name:"oak_log",Properties:7}', decodeRegistryBlockState).stateId, fallback.stateId);
  assert.deepEqual(decode('{Name:"stone",Properties:7}', decodeRegistryBlockState).properties, {});
});

test('方块谓词区分受限偏移和unobstructed，保留Java绝对值溢出行为', () => {
  assert.deepEqual(decode('{type:"solid",offset:[I;-2147483648,0,15]}', decodeRegistryBlockPredicate).offset, [-2147483648, 0, 15]);
  assert.throws(() => decode('{type:"solid",offset:[I;16,0,0]}', decodeRegistryBlockPredicate), isComponentCodecDataError);
  assert.deepEqual(decode('{type:"unobstructed",offset:[I;100,0,0]}', decodeRegistryBlockPredicate).offset, [100, 0, 0]);
  const all = decode('{type:"all_of",predicates:[{type:"matching_fluids",fluids:"water"},{type:"true",unused:1}]}', decodeRegistryBlockPredicate);
  assert.equal(all.predicates.length, 2);
});

test('粒子消费方块、颜色、滚动、延迟和振动字段，拒绝错误范围与实体目的地', () => {
  assert.equal(decode('{type:"block",block_state:"stone"}', decodeRegistryParticle).block_state.name, 'minecraft:stone');
  assert.equal(decode('{type:"dust",color:[1f,0f,0f],scale:1f}', decodeRegistryParticle).scale, 1);
  assert.equal(decode('{type:"sculk_charge",roll:-1f}', decodeRegistryParticle).roll, -1);
  assert.equal(decode('{type:"shriek",delay:-2}', decodeRegistryParticle).delay, -2);
  assert.equal(decode('{type:"vibration",destination:{type:"block",pos:[I;1,2,3]},arrival_in_ticks:-1}', decodeRegistryParticle).arrival_in_ticks, -1);
  assert.throws(() => decode('{type:"dust",color:[1f,0f,0f],scale:5f}', decodeRegistryParticle), isComponentCodecDataError);
  assert.throws(() => decode('{type:"vibration",destination:{type:"entity",pos:[I;1,2,3]},arrival_in_ticks:1}', decodeRegistryParticle), isComponentCodecDataError);
});

test('替换圆盘与爆炸效果保留方块供应器、条件、默认值和实际字段', () => {
  const disk = decode('{type:"replace_disk",radius:3f,height:1f,block_state:{type:"simple_state_provider",state:{Name:"frosted_ice",Properties:{age:"0"}}},' +
    'predicate:{type:"all_of",predicates:[{type:"matching_blocks",blocks:"water"},{type:"unobstructed"}]},trigger_game_event:"block_place"}', decodeEnchantmentEntityEffect);
  assert.equal(disk.block_state.state.name, 'minecraft:frosted_ice');
  assert.deepEqual(disk.offset, [0, 0, 0]);
  const explosion = decode('{type:"explode",radius:3.5f,block_interaction:"trigger",small_particle:{type:"gust_emitter_small"},' +
    'large_particle:{type:"gust_emitter_large"},sound:"entity.wind_charge.wind_burst"}', decodeEnchantmentEntityEffect);
  assert.equal(explosion.attribute_to_user, false);
  assert.equal(explosion.damage_type, null);
  assert.equal(explosion.create_fire, false);
});

test('粒子实体效果的源、速度和可选speed使用独立默认值', () => {
  const value = decode('{type:"spawn_particles",particle:{type:"soul"},horizontal_position:{type:"in_bounding_box"},' +
    'vertical_position:{type:"entity_position",offset:0.1f},horizontal_velocity:{movement_scale:-0.2f},vertical_velocity:{base:0.1f}}', decodeEnchantmentEntityEffect);
  assert.equal(value.speed.value, 0);
  assert.equal(value.horizontal_position.scale, 1);
  assert.equal(value.vertical_velocity.base.value, Math.fround(0.1));
});
