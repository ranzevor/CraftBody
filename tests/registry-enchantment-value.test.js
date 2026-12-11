import test from 'node:test';
import assert from 'node:assert/strict';
import { createComponentDecodeBudget } from '../src/adapters/minecraft/componentDecodeBudget.js';
import { readComponentSnbtValue } from '../src/adapters/minecraft/componentSnbt.js';
import { createComponentDomainOps } from '../src/adapters/minecraft/componentDomainOps.js';
import { createRegistryCodecValues } from '../src/adapters/minecraft/registryCodecValues.js';
import { decodeEnchantmentLevel, decodeEnchantmentValueEffect } from '../src/adapters/minecraft/registryEnchantmentValue.js';
import { isComponentCodecDataError } from '../src/adapters/minecraft/componentCodecControl.js';

/** @param {string} source @param {'level'|'effect'} [kind] */
function decode(source, kind = 'level') {
  const budget = createComponentDecodeBudget();
  const nbt = readComponentSnbtValue(source, budget).tag;
  const ops = createComponentDomainOps('nbt', nbt, budget);
  const value = createRegistryCodecValues(ops, () => true);
  return kind === 'level' ? decodeEnchantmentLevel(value, ops.root) : decodeEnchantmentValueEffect(value, ops.root);
}

test('附魔等级函数覆盖常量、linear、平方、fraction、lookup和clamped', () => {
  assert.equal(decode('-3.5d'), -3.5);
  const linear = /** @type {any} */ (decode('{type:"linear",base:1f,per_level_above_first:2f}'));
  assert.equal(linear.base, 1);
  assert.equal(linear.per_level_above_first, 2);
  assert.equal(/** @type {any} */ (decode('{type:"levels_squared",added:1f}')).added, 1);
  const fraction = /** @type {any} */ (decode('{type:"fraction",numerator:2f,denominator:0f}'));
  assert.equal(fraction.denominator, 0);
  assert.deepEqual(/** @type {any} */ (decode('{type:"lookup",values:[],fallback:1f}')).values, []);
  assert.equal(/** @type {any} */ (decode('{type:"clamped",value:2f,min:0f,max:3f}')).value, 2);
});

test('附魔等级函数拒绝缺字段、未知constant对象及相等clamped边界', () => {
  for (const source of ['{type:"linear",base:1f}', '{type:"constant",value:2f}',
    '{type:"clamped",value:2f,min:1f,max:1f}', '{type:"lookup",values:[1f]}']) {
    assert.throws(() => decode(source), isComponentCodecDataError);
  }
});

test('五类附魔数值效果使用各自字段，组合支持空列表与递归', () => {
  assert.equal(/** @type {any} */ (decode('{type:"add",value:-1f}', 'effect')).value, -1);
  assert.equal(/** @type {any} */ (decode('{type:"multiply",factor:2f}', 'effect')).factor, 2);
  assert.equal(/** @type {any} */ (decode('{type:"set",value:0f}', 'effect')).value, 0);
  assert.equal(/** @type {any} */ (decode('{type:"remove_binomial",chance:2f}', 'effect')).chance, 2);
  const all = /** @type {any} */ (decode('{type:"all_of",effects:[{type:"multiply",factor:2f},{type:"all_of",effects:[]}]}', 'effect'));
  assert.equal(all.effects.length, 2);
  assert.deepEqual(all.effects[1].effects, []);
  assert.throws(() => decode('{type:"multiply",value:2f}', 'effect'), isComponentCodecDataError);
});
