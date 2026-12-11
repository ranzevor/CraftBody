import test from 'node:test';
import assert from 'node:assert/strict';
import { createRegistryRules } from '../src/adapters/minecraft/registryRules.js';
import { minecraftBuiltInRegistryCatalog } from '../src/adapters/minecraft/builtInRegistryData.js';
import { snapshotNbtData } from '../src/contracts/nbt-data.js';
import { createComponentDecodeBudget } from '../src/adapters/minecraft/componentDecodeBudget.js';
import { readComponentSnbtValue } from '../src/adapters/minecraft/componentSnbt.js';

/** @param {string} id @param {string} body */
function snapshot(id, body) {
  const value = snapshotNbtData(readComponentSnbtValue(body, createComponentDecodeBudget()).tag).value;
  return Object.freeze({ sessionEpoch: 1, configurationEpoch: 1, sourceConfigurationEpoch: 1,
    source: /** @type {const} */ ('received'), stateRevision: 1,
    tables: Object.freeze([{ id, entries: Object.freeze([{ key: 'craftbody:entry', value }]) }]),
    coverage: Object.freeze({ allTablesReceived: false, missingRegistryIds: Object.freeze([]) }) });
}

test('注册语义覆盖按实际成功条目生成，索引独立保留且冻结', () => {
  const rules = createRegistryRules(snapshot('minecraft:painting_variant', '{width:2,height:1,asset_id:"craftbody:art"}'), minecraftBuiltInRegistryCatalog);
  assert.equal(rules.coverage.complete, false);
  assert.equal(rules.coverage.validated, 1);
  assert.equal(rules.coverage.invalid, 0);
  assert.deepEqual(rules.entriesByRegistry('minecraft:painting_variant'), ['craftbody:entry']);
  assert.ok(Object.isFrozen(rules.entriesByRegistry('minecraft:painting_variant')));
  assert.ok(rules.entriesByRegistry('minecraft:item')?.includes('minecraft:diamond_sword'));
  assert.equal(rules.entriesByRegistry('craftbody:missing'), null);
  assert.equal(/** @type {any} */ (rules.read('minecraft:painting_variant', 'craftbody:entry')).width, 2);
});

test('非法已支持字段与未实现Codec分别报告，不误计为已验证规则', () => {
  const invalid = createRegistryRules(snapshot('minecraft:painting_variant', '{width:0,height:1,asset_id:"x"}'), minecraftBuiltInRegistryCatalog);
  assert.equal(invalid.coverage.invalid, 1);
  assert.equal(invalid.coverage.validated, 0);
  assert.equal(invalid.coverage.unsupported, 0);
  assert.equal(invalid.read('minecraft:painting_variant', 'craftbody:entry'), null);
  const missing = createRegistryRules(snapshot('craftbody:custom_registry', '{}'), minecraftBuiltInRegistryCatalog);
  assert.equal(missing.coverage.invalid, 0);
  assert.equal(missing.coverage.unsupported, 1);
  assert.equal(missing.coverage.complete, false);
});

test('资源引用使用当前动态目录与固定内置目录', () => {
  const valid = createRegistryRules(snapshot('minecraft:trim_pattern', '{asset_id:"x",template_item:"iron_ingot",description:"图案"}'), minecraftBuiltInRegistryCatalog);
  assert.equal(valid.coverage.validated, 1);
  const invalid = createRegistryRules(snapshot('minecraft:trim_pattern', '{asset_id:"x",template_item:"craftbody:missing",description:"图案"}'), minecraftBuiltInRegistryCatalog);
  assert.equal(invalid.coverage.invalid, 1);
});
