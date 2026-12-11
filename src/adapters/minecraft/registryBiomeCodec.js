/** @typedef {ReturnType<typeof import('./registryCodecValues.js').createRegistryCodecValues>} Values */
import { decodeRegistryBlockState } from './registryBlockCodec.js';
import { javaFloor } from '../../contracts/java-numbers.js';
import { decodeItemNbtStack } from './itemNbtComponent.js';

const parameterizedParticles = new Set([
  'minecraft:block', 'minecraft:block_marker', 'minecraft:falling_dust', 'minecraft:dust_pillar',
  'minecraft:dust', 'minecraft:dust_color_transition', 'minecraft:entity_effect', 'minecraft:item',
  'minecraft:sculk_charge', 'minecraft:shriek', 'minecraft:vibration'
]);

/** @param {Values} value @param {unknown} input */
export function decodeRegistryParticle(value, input) {
  const options = value.record(input, { type: value.reference('minecraft:particle_type') });
  switch (options.type) {
    case 'minecraft:block':
    case 'minecraft:block_marker':
    case 'minecraft:falling_dust':
    case 'minecraft:dust_pillar': return Object.freeze({ ...options, ...value.record(input, {
      block_state: state => decodeRegistryBlockState(value, state, true)
    }) });
    case 'minecraft:dust': return Object.freeze({ ...options, ...value.record(input, {
      color: value.vector(value.float, 3), scale: value.range(value.float, Math.fround(0.01), 4)
    }) });
    case 'minecraft:dust_color_transition': return Object.freeze({ ...options, ...value.record(input, {
      from_color: value.vector(value.float, 3), to_color: value.vector(value.float, 3), scale: value.range(value.float, Math.fround(0.01), 4)
    }) });
    case 'minecraft:entity_effect': return Object.freeze({ ...options, ...value.record(input, { color: input => {
      const tag = /** @type {import('../../contracts/nbt-data.js').NbtData} */ (input);
      if (['byte', 'short', 'int', 'long', 'float', 'double'].includes(tag.type)) return value.int(input);
      const rgba = /** @type {number[]} */ (value.vector(value.float, 4)(input));
      const [red, green, blue, alpha] = rgba.map(channel => javaFloor(Math.fround(channel * 255)));
      return (alpha << 24) | (red << 16) | (green << 8) | blue;
    } }) });
    case 'minecraft:sculk_charge': return Object.freeze({ ...options, ...value.record(input, { roll: value.float }) });
    case 'minecraft:shriek': return Object.freeze({ ...options, ...value.record(input, { delay: value.int }) });
    case 'minecraft:item': return Object.freeze({ ...options, ...value.record(input, {
      item: field => value.itemDefaults ? decodeItemNbtStack(value, field, value.itemDefaults, 'single') : value.unsupported('minecraft:item_defaults')
    }) });
    case 'minecraft:vibration': {
      const fields = value.record(input, { destination: source => value.record(source, {
        type: value.resource, pos: value.vector(value.int, 3)
      }), arrival_in_ticks: value.int });
      if (fields.destination.type !== 'minecraft:block') value.fail('振动粒子目的地需要方块位置。');
      return Object.freeze({ ...options, ...fields });
    }
    default: if (parameterizedParticles.has(options.type)) value.unsupported(options.type);
  }
  return options;
}

/** @param {Values} value @param {unknown} input */
function effects(value, input) {
  return value.record(input, {
    fog_color: value.int,
    water_color: value.int,
    water_fog_color: value.int,
    sky_color: value.int,
    foliage_color: value.optional(value.int),
    grass_color: value.optional(value.int),
    grass_color_modifier: value.optional(value.enumeration(['none', 'dark_forest', 'swamp']), 'none'),
    particle: value.optional(field => value.record(field, {
      options: options => decodeRegistryParticle(value, options), probability: value.float
    })),
    ambient_sound: value.optional(value.sound),
    mood_sound: value.optional(field => value.record(field, {
      sound: value.sound, tick_delay: value.int, block_search_extent: value.int, offset: value.double
    })),
    additions_sound: value.optional(field => value.record(field, { sound: value.sound, tick_chance: value.double })),
    music: value.optional(field => value.record(field, {
      sound: value.sound, min_delay: value.int, max_delay: value.int, replace_current_music: value.boolean
    }))
  });
}

/** Biome.NETWORK_CODEC只包含气候与环境效果。
 * @param {Values} value @param {unknown} input */
export function decodeBiomeRegistryEntry(value, input) {
  return value.record(input, {
    has_precipitation: value.boolean,
    temperature: value.float,
    temperature_modifier: value.optional(value.enumeration(['none', 'frozen']), 'none'),
    downfall: value.float,
    effects: field => effects(value, field)
  });
}
