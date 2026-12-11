import test from 'node:test';
import assert from 'node:assert/strict';
import { createComponentDecodeBudget } from '../src/adapters/minecraft/componentDecodeBudget.js';
import { readComponentSnbtValue } from '../src/adapters/minecraft/componentSnbt.js';
import { createComponentDomainOps } from '../src/adapters/minecraft/componentDomainOps.js';
import { createRegistryCodecValues } from '../src/adapters/minecraft/registryCodecValues.js';
import { decodeEnchantmentEntityEffect } from '../src/adapters/minecraft/registryEntityEffect.js';
import { isComponentCodecDataError } from '../src/adapters/minecraft/componentCodecControl.js';

/** @param {string} source @param {'entity'|'location'} [kind] */
function decode(source, kind = 'entity') {
  const budget = createComponentDecodeBudget();
  const tag = readComponentSnbtValue(source, budget).tag;
  const ops = createComponentDomainOps('nbt', tag, budget);
  return decodeEnchantmentEntityEffect(createRegistryCodecValues(ops, () => true), ops.root, kind);
}

test('实体效果保留各自字段和嵌套，普通等级数值不附加正数条件', () => {
  const combined = decode('{type:"all_of",effects:[{type:"ignite",duration:-1f},' +
    '{type:"damage_item",amount:2f},{type:"damage_entity",min_damage:1f,max_damage:5f,damage_type:"thorns"},' +
    '{type:"run_function",function:"craftbody:apply"},{type:"summon_entity",entity:"lightning_bolt"}]}');
  assert.equal(combined.effects.length, 5);
  assert.equal(combined.effects[0].duration, -1);
  assert.equal(combined.effects[2].damage_type, 'minecraft:thorns');
  assert.equal(combined.effects[3].function, 'craftbody:apply');
  assert.equal(combined.effects[4].join_team, false);
});

test('生物效果使用四个明确等级字段，缺少任一字段失败', () => {
  const source = '{type:"apply_mob_effect",to_apply:"slowness",min_duration:1f,max_duration:3f,min_amplifier:0f,max_amplifier:2f}';
  const value = decode(source);
  assert.equal(value.to_apply.entries[0], 'minecraft:slowness');
  assert.equal(value.max_amplifier, 2);
  assert.throws(() => decode(source.replace(',max_amplifier:2f', '')), isComponentCodecDataError);
});

test('属性效果限定位置分派并规范化操作与属性引用', () => {
  const source = '{type:"attribute",id:"craftbody:speed",attribute:"generic.movement_speed",amount:0.1f,operation:"add_value"}';
  const value = decode(source, 'location');
  assert.equal(value.attribute, 'minecraft:generic.movement_speed');
  assert.equal(value.amount, Math.fround(0.1));
  assert.throws(() => decode(source), isComponentCodecDataError);
});

test('声音常量和供应器使用volume与pitch的独立范围', () => {
  const source = '{type:"play_sound",sound:"ambient.cave",volume:10f,pitch:2f}';
  assert.equal(decode(source).volume.value, 10);
  assert.throws(() => decode(source.replace('volume:10f', 'volume:0f')), isComponentCodecDataError);
  assert.throws(() => decode(source.replace('pitch:2f', 'pitch:2.1f')), isComponentCodecDataError);
  assert.equal(decode(source.replace('pitch:2f', 'pitch:{type:"uniform",min_inclusive:0.5f,max_exclusive:1f}')).pitch.maximum, 1);
});
