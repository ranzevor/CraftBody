import { decodeEnchantmentLevel } from './registryEnchantmentValue.js';
import { decodeRegistryFloatProvider } from './registryFloatProvider.js';
import { decodeRegistryParticle } from './registryBiomeCodec.js';
import { decodeRegistryBlockProvider, decodeRegistryBlockPredicate, decodeRegistryOffset } from './registryBlockCodec.js';

/** @typedef {ReturnType<typeof import('./registryCodecValues.js').createRegistryCodecValues>} Values */
const zeroVector = Object.freeze([0, 0, 0]);
const zeroFloat = Object.freeze({ type: 'minecraft:constant', value: 0, minimum: 0, maximum: 0 });

/** @param {Values} value @param {unknown} input */
function positionSource(value, input) {
  const source = value.record(input, { type: value.enumeration(['entity_position', 'in_bounding_box']),
    offset: value.optional(value.float, 0), scale: value.optional(value.positiveFloat, 1) });
  if (source.type === 'entity_position' && source.scale !== 1) value.fail('实体位置粒子不能缩放包围盒。');
  return source;
}

/** @param {Values} value @param {unknown} input */
function velocitySource(value, input) {
  return value.record(input, { movement_scale: value.optional(value.float, 0),
    base: value.optional(field => decodeRegistryFloatProvider(value, field), zeroFloat) });
}

/** @param {Values} value */
function blockChangeFields(value) {
  return { offset: value.optional(field => decodeRegistryOffset(value, field), zeroVector),
    trigger_game_event: value.optional(value.reference('minecraft:game_event')) };
}

/** @param {Values} value @param {unknown} input */
function blockProperties(value, input) {
  const source = value.ops.readMap(input);
  /** @type {Record<string,string>} */ const properties = Object.create(null);
  for (const name of Object.keys(source)) {
    value.ops.budget.reserve(1, name.length);
    properties[name] = value.string(value.ops.readField(input, name));
  }
  return Object.freeze(properties);
}

/** @param {Values} value @param {unknown} input */
export function decodeEnchantmentAttribute(value, input) {
  return value.record(input, { id: value.resource, attribute: value.reference('minecraft:attribute'),
    amount: field => decodeEnchantmentLevel(value, field),
    operation: value.enumeration(['add_value', 'add_multiplied_base', 'add_multiplied_total']) });
}

/** @param {Values} value @param {unknown} input @param {'entity'|'location'} [kind]
 * @returns {Readonly<Record<string,any>>} */
export function decodeEnchantmentEntityEffect(value, input, kind = 'entity') {
  const release = value.ops.budget.enter();
  try {
    const type = value.ops.control.required(value.ops.readField(input, 'type'), value.resource);
    switch (type) {
      case 'minecraft:all_of':
        return Object.freeze({ type, ...value.record(input, {
          effects: value.list(field => decodeEnchantmentEntityEffect(value, field, kind))
        }) });
      case 'minecraft:apply_mob_effect':
        return Object.freeze({ type, ...value.record(input, {
          to_apply: value.holderSet('minecraft:mob_effect'),
          min_duration: field => decodeEnchantmentLevel(value, field),
          max_duration: field => decodeEnchantmentLevel(value, field),
          min_amplifier: field => decodeEnchantmentLevel(value, field),
          max_amplifier: field => decodeEnchantmentLevel(value, field)
        }) });
      case 'minecraft:damage_entity':
        return Object.freeze({ type, ...value.record(input, {
          min_damage: field => decodeEnchantmentLevel(value, field),
          max_damage: field => decodeEnchantmentLevel(value, field), damage_type: value.reference('minecraft:damage_type')
        }) });
      case 'minecraft:damage_item':
        return Object.freeze({ type, ...value.record(input, { amount: field => decodeEnchantmentLevel(value, field) }) });
      case 'minecraft:ignite':
        return Object.freeze({ type, ...value.record(input, { duration: field => decodeEnchantmentLevel(value, field) }) });
      case 'minecraft:run_function':
        return Object.freeze({ type, ...value.record(input, { function: value.resource }) });
      case 'minecraft:summon_entity':
        return Object.freeze({ type, ...value.record(input, {
          entity: value.holderSet('minecraft:entity_type'), join_team: value.optional(value.boolean, false)
        }) });
      case 'minecraft:play_sound':
        return Object.freeze({ type, ...value.record(input, { sound: value.sound,
          volume: field => decodeRegistryFloatProvider(value, field, Math.fround(0.00001), 10),
          pitch: field => decodeRegistryFloatProvider(value, field, Math.fround(0.00001), 2)
        }) });
      case 'minecraft:explode':
        return Object.freeze({ type, ...value.record(input, {
          attribute_to_user: value.optional(value.boolean, false), damage_type: value.optional(value.reference('minecraft:damage_type')),
          knockback_multiplier: value.optional(field => decodeEnchantmentLevel(value, field)),
          immune_blocks: value.optional(value.holderSet('minecraft:block')), offset: value.optional(value.vector(value.double, 3), zeroVector),
          radius: field => decodeEnchantmentLevel(value, field), create_fire: value.optional(value.boolean, false),
          block_interaction: value.enumeration(['none', 'block', 'mob', 'tnt', 'trigger']),
          small_particle: field => decodeRegistryParticle(value, field), large_particle: field => decodeRegistryParticle(value, field), sound: value.sound
        }) });
      case 'minecraft:replace_block':
        return Object.freeze({ type, ...value.record(input, { ...blockChangeFields(value),
          block_state: field => decodeRegistryBlockProvider(value, field), predicate: value.optional(field => decodeRegistryBlockPredicate(value, field))
        }) });
      case 'minecraft:replace_disk':
        return Object.freeze({ type, ...value.record(input, { ...blockChangeFields(value),
          block_state: field => decodeRegistryBlockProvider(value, field), predicate: value.optional(field => decodeRegistryBlockPredicate(value, field)),
          radius: field => decodeEnchantmentLevel(value, field), height: field => decodeEnchantmentLevel(value, field)
        }) });
      case 'minecraft:set_block_properties':
        return Object.freeze({ type, ...value.record(input, { ...blockChangeFields(value), properties: field => blockProperties(value, field) }) });
      case 'minecraft:spawn_particles':
        return Object.freeze({ type, ...value.record(input, { particle: field => decodeRegistryParticle(value, field),
          horizontal_position: field => positionSource(value, field), vertical_position: field => positionSource(value, field),
          horizontal_velocity: field => velocitySource(value, field), vertical_velocity: field => velocitySource(value, field),
          speed: value.optional(field => decodeRegistryFloatProvider(value, field), zeroFloat)
        }) });
      case 'minecraft:attribute':
        if (kind !== 'location') return value.fail('属性效果只适用于位置效果。');
        return Object.freeze({ type, ...decodeEnchantmentAttribute(value, input) });
      default: return value.unsupported(type);
    }
  } finally { release(); }
}
