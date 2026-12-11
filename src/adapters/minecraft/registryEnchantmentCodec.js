import { decodeEnchantmentValueEffect } from './registryEnchantmentValue.js';
import { decodeEnchantmentAttribute, decodeEnchantmentEntityEffect } from './registryEntityEffect.js';
import { decodeRegistryLootCondition } from './registryLootCondition.js';

/** @typedef {ReturnType<typeof import('./registryCodecValues.js').createRegistryCodecValues>} Values */
const valueLists = new Set([
  'minecraft:damage_protection', 'minecraft:damage', 'minecraft:smash_damage_per_fallen_block',
  'minecraft:knockback', 'minecraft:armor_effectiveness', 'minecraft:item_damage', 'minecraft:ammo_use',
  'minecraft:projectile_piercing', 'minecraft:projectile_spread', 'minecraft:projectile_count',
  'minecraft:trident_return_acceleration', 'minecraft:fishing_time_reduction', 'minecraft:fishing_luck_bonus',
  'minecraft:block_experience', 'minecraft:mob_experience', 'minecraft:repair_with_xp'
]);
const slots = ['any', 'mainhand', 'offhand', 'hand', 'feet', 'legs', 'chest', 'head', 'armor', 'body'];
/** @type {Map<string,ReadonlySet<string>>} */ const conditionScopes = new Map();
/** @param {readonly string[]} types @param {readonly string[]} parameters */
function scope(types, parameters) {
  const available = new Set(parameters);
  for (const type of types) conditionScopes.set('minecraft:' + type, available);
}
scope(['damage_protection', 'damage_immunity', 'damage', 'smash_damage_per_fallen_block', 'knockback', 'armor_effectiveness', 'post_attack', 'equipment_drops'],
  ['THIS_ENTITY', 'ENCHANTMENT_LEVEL', 'ORIGIN', 'DAMAGE_SOURCE', 'ATTACKING_ENTITY', 'DIRECT_ATTACKING_ENTITY']);
scope(['item_damage', 'ammo_use', 'projectile_piercing', 'block_experience', 'repair_with_xp'], ['TOOL', 'ENCHANTMENT_LEVEL']);
scope(['location_changed'], ['THIS_ENTITY', 'ENCHANTMENT_LEVEL', 'ORIGIN', 'ENCHANTMENT_ACTIVE']);
scope(['tick', 'projectile_spawned', 'projectile_spread', 'projectile_count', 'trident_return_acceleration', 'fishing_time_reduction', 'fishing_luck_bonus', 'mob_experience'],
  ['THIS_ENTITY', 'ENCHANTMENT_LEVEL', 'ORIGIN']);
scope(['hit_block'], ['THIS_ENTITY', 'ENCHANTMENT_LEVEL', 'ORIGIN', 'BLOCK_STATE']);

/** @param {Values} value @param {string} type */
function requirements(value, type) {
  const parameters = conditionScopes.get(type);
  if (!parameters) throw new TypeError('附魔条件缺少对应效果的上下文集合。');
  return value.optional(field => decodeRegistryLootCondition(value, field, parameters));
}

/** @param {Values} value @param {unknown} input */
function unit(value, input) {
  value.ops.readMap(input);
  value.ops.budget.reserve(1, 0);
  return Object.freeze({});
}

/** @param {Values} value @param {unknown} input @param {(input:unknown)=>any} effect @param {string} type */
function conditional(value, input, effect, type) {
  return value.record(input, { effect, requirements: requirements(value, type) });
}

/** @param {Values} value @param {string} type @param {unknown} input */
function effectComponent(value, type, input) {
  if (valueLists.has(type)) return value.list(field => conditional(value, field, input => decodeEnchantmentValueEffect(value, input), type))(input);
  switch (type) {
    case 'minecraft:crossbow_charge_time':
    case 'minecraft:trident_spin_attack_strength': return decodeEnchantmentValueEffect(value, input);
    case 'minecraft:prevent_equipment_drop':
    case 'minecraft:prevent_armor_change':
      return unit(value, input);
    case 'minecraft:attributes': return value.list(field => decodeEnchantmentAttribute(value, field))(input);
    case 'minecraft:damage_immunity': return value.list(field => conditional(value, field, effect => unit(value, effect), type))(input);
    case 'minecraft:hit_block':
    case 'minecraft:tick':
    case 'minecraft:projectile_spawned':
      return value.list(field => conditional(value, field, effect => decodeEnchantmentEntityEffect(value, effect), type))(input);
    case 'minecraft:location_changed':
      return value.list(field => conditional(value, field, effect => decodeEnchantmentEntityEffect(value, effect, 'location'), type))(input);
    case 'minecraft:post_attack':
      return value.list(field => value.record(field, {
        enchanted: value.enumeration(['attacker', 'damaging_entity', 'victim']),
        affected: value.enumeration(['attacker', 'damaging_entity', 'victim']),
        effect: effect => decodeEnchantmentEntityEffect(value, effect),
        requirements: requirements(value, type)
      }))(input);
    case 'minecraft:equipment_drops':
      return value.list(field => Object.freeze({ ...value.record(field, {
        enchanted: value.enumeration(['attacker', 'victim']), effect: effect => decodeEnchantmentValueEffect(value, effect),
        requirements: requirements(value, type)
      }), affected: 'victim' }))(input);
    case 'minecraft:crossbow_charging_sounds': return value.list(field => value.record(field, {
      start: value.optional(value.sound), mid: value.optional(value.sound), end: value.optional(value.sound)
    }))(input);
    case 'minecraft:trident_sound': return value.list(value.sound)(input);
    default: return value.unsupported(type);
  }
}

/** @param {Values} value @param {unknown} input */
function effects(value, input) {
  const fields = value.ops.readMap(input);
  /** @type {Record<string,unknown>} */ const result = Object.create(null);
  for (const name of Object.keys(fields)) {
    const type = value.referenceKey('minecraft:enchantment_effect_component_type', name);
    if (Object.hasOwn(result, type)) value.fail('附魔效果包含重复的规范资源名称。');
    value.ops.budget.reserve(1, type.length);
    result[type] = effectComponent(value, type, value.ops.readField(input, name));
  }
  return Object.freeze(result);
}

/** @param {Values} value @param {unknown} input */
export function decodeEnchantmentRegistryEntry(value, input) {
  const cost = /** @param {unknown} field */ field => value.record(field, { base: value.int, per_level_above_first: value.int });
  return value.record(input, {
    description: value.text,
    supported_items: value.holderSet('minecraft:item'),
    primary_items: value.optional(value.holderSet('minecraft:item')),
    weight: value.range(value.int, 1, 1024),
    max_level: value.range(value.int, 1, 255),
    min_cost: cost,
    max_cost: cost,
    anvil_cost: value.range(value.int, 0, 2147483647),
    slots: value.list(value.enumeration(slots)),
    exclusive_set: value.optional(value.holderSet('minecraft:enchantment'),
      Object.freeze({ kind: 'direct', registryRef: 'minecraft:enchantment', entries: Object.freeze([]) })),
    effects: value.optional(field => effects(value, field), Object.freeze({}))
  });
}
