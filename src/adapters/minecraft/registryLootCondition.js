import { decodeRegistryNumberProvider, decodeRegistryIntRange, mergeProviderParameters, lootEntityParameters } from './registryNumberProvider.js';
import { decodeEnchantmentLevel } from './registryEnchantmentValue.js';
import { decodeRegistryDamagePredicate, decodeRegistryEntityPredicate, decodeRegistryItemPredicate,
  decodeRegistryLocationPredicate, decodeRegistryStateProperties, validateRegistryBlockProperties } from './registryPredicates.js';

/** @typedef {ReturnType<typeof import('./registryCodecValues.js').createRegistryCodecValues>} Values */
const targets = Object.keys(lootEntityParameters);

/** @param {Values} value @param {ReadonlySet<string>} available @param {readonly string[]} required */
function requireParameters(value, available, required) {
  if (required.some(parameter => !available.has(parameter))) value.fail('附魔条件引用了当前效果上下文没有的参数。');
}

/** @param {Values} value @param {unknown} input */
function scores(value, input) {
  const source = value.ops.readMap(input);
  /** @type {Record<string,ReturnType<typeof decodeRegistryIntRange>>} */ const result = Object.create(null);
  for (const name of Object.keys(source)) {
    value.ops.budget.reserve(1, name.length);
    result[name] = decodeRegistryIntRange(value, value.ops.readField(input, name));
  }
  return Object.freeze(result);
}

/** @param {Values} value @param {unknown} input @param {ReadonlySet<string>} available
 * @returns {Readonly<Record<string,any>>} */
export function decodeRegistryLootCondition(value, input, available) {
  const release = value.ops.budget.enter();
  try {
    const tag = /** @type {import('../../contracts/nbt-data.js').NbtData} */ (input);
    if (tag && ['list', 'byteArray', 'intArray', 'longArray'].includes(tag.type)) return Object.freeze({ condition: 'minecraft:all_of',
      terms: value.list(field => decodeRegistryLootCondition(value, field, available))(input) });
    const condition = value.ops.control.required(value.ops.readField(input, 'condition'), value.resource);
    switch (condition) {
      case 'minecraft:all_of':
      case 'minecraft:any_of': return Object.freeze({ condition, ...value.record(input, {
        terms: value.list(field => decodeRegistryLootCondition(value, field, available))
      }) });
      case 'minecraft:inverted': return Object.freeze({ condition, ...value.record(input, {
        term: field => decodeRegistryLootCondition(value, field, available)
      }) });
      case 'minecraft:random_chance': return Object.freeze({ condition, ...value.record(input, {
        chance: field => decodeRegistryNumberProvider(value, field)
      }) });
      case 'minecraft:damage_source_properties': {
        const fields = value.record(input, { predicate: value.optional(field => decodeRegistryDamagePredicate(value, field)) });
        requireParameters(value, available, ['ORIGIN', 'DAMAGE_SOURCE']);
        return Object.freeze({ condition, ...fields });
      }
      case 'minecraft:entity_properties': {
        const fields = value.record(input, { entity: value.enumeration(targets),
          predicate: value.optional(field => decodeRegistryEntityPredicate(value, field)) });
        requireParameters(value, available, ['ORIGIN', lootEntityParameters[fields.entity]]);
        return Object.freeze({ condition, ...fields });
      }
      case 'minecraft:entity_scores': {
        const fields = value.record(input, { entity: value.enumeration(targets), scores: field => scores(value, field) });
        const references = mergeProviderParameters(Object.values(fields.scores).map((/** @type {any} */ range) => range.contextParameters));
        requireParameters(value, available, [lootEntityParameters[fields.entity], ...references]);
        return Object.freeze({ condition, ...fields });
      }
      case 'minecraft:match_tool': {
        const fields = value.record(input, { predicate: value.optional(field => decodeRegistryItemPredicate(value, field)) });
        requireParameters(value, available, ['TOOL']);
        return Object.freeze({ condition, ...fields });
      }
      case 'minecraft:block_state_property': {
        const fields = value.record(input, { block: value.reference('minecraft:block'),
          properties: value.optional(field => decodeRegistryStateProperties(value, field)) });
        validateRegistryBlockProperties(value, fields.block, fields.properties);
        requireParameters(value, available, ['BLOCK_STATE']);
        return Object.freeze({ condition, ...fields });
      }
      case 'minecraft:table_bonus': {
        const fields = value.record(input, { enchantment: value.reference('minecraft:enchantment'), chances: value.list(value.float) });
        if (fields.chances.length === 0) value.fail('附魔概率表需要至少一个值。');
        requireParameters(value, available, ['TOOL']);
        return Object.freeze({ condition, ...fields });
      }
      case 'minecraft:location_check': {
        const fields = value.record(input, { predicate: value.optional(field => decodeRegistryLocationPredicate(value, field)),
          offsetX: value.optional(value.int, 0), offsetY: value.optional(value.int, 0), offsetZ: value.optional(value.int, 0) });
        requireParameters(value, available, ['ORIGIN']);
        return Object.freeze({ condition, ...fields });
      }
      case 'minecraft:weather_check': return Object.freeze({ condition, ...value.record(input, {
        raining: value.optional(value.boolean), thundering: value.optional(value.boolean)
      }) });
      case 'minecraft:enchantment_active_check': {
        const fields = value.record(input, { active: value.boolean });
        requireParameters(value, available, ['ENCHANTMENT_ACTIVE']);
        return Object.freeze({ condition, ...fields });
      }
      case 'minecraft:time_check': {
        const fields = value.record(input, { period: value.optional(value.long), value: field => decodeRegistryIntRange(value, field) });
        requireParameters(value, available, fields.value.contextParameters);
        return Object.freeze({ condition, ...fields });
      }
      case 'minecraft:value_check': {
        const fields = value.record(input, { value: field => decodeRegistryNumberProvider(value, field), range: field => decodeRegistryIntRange(value, field) });
        requireParameters(value, available, mergeProviderParameters([fields.value.contextParameters, fields.range.contextParameters]));
        return Object.freeze({ condition, ...fields });
      }
      case 'minecraft:killed_by_player':
        requireParameters(value, available, ['LAST_DAMAGE_PLAYER']);
        return Object.freeze({ condition });
      case 'minecraft:survives_explosion':
        requireParameters(value, available, ['EXPLOSION_RADIUS']);
        return Object.freeze({ condition });
      case 'minecraft:reference':
        value.record(input, { name: value.resource });
        return value.fail('附魔条件不能引用外部战利品谓词。');
      case 'minecraft:random_chance_with_enchanted_bonus': {
        const fields = value.record(input, { unenchanted_chance: value.range(value.float, 0, 1),
          enchanted_chance: field => decodeEnchantmentLevel(value, field), enchantment: value.reference('minecraft:enchantment') });
        requireParameters(value, available, ['ATTACKING_ENTITY']);
        return Object.freeze({ condition, ...fields });
      }
      default: return value.fail('战利品条件类型无效。');
    }
  } finally { release(); }
}
