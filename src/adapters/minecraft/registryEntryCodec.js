import { createComponentDecodeBudget } from './componentDecodeBudget.js';
import { createComponentDomainOps } from './componentDomainOps.js';
import { createRegistryCodecValues, UnsupportedRegistryCodecError } from './registryCodecValues.js';
import { componentStyleEmpty } from './componentStyle.js';
import { decodeDimensionRegistryEntry } from './registryDimensionCodec.js';
import { decodeBiomeRegistryEntry } from './registryBiomeCodec.js';
import { decodeEnchantmentRegistryEntry } from './registryEnchantmentCodec.js';
import { decodeItemRegistryEntry } from './registryItemCodecs.js';
export { UnsupportedRegistryCodecError } from './registryCodecValues.js';

/** @typedef {ReturnType<typeof createRegistryCodecValues>} Values */
/** @typedef {import('./registryCodecValues.js').ResolveReference} ResolveReference */

export const supportedRegistryCodecs = Object.freeze([
  'minecraft:chat_type', 'minecraft:trim_pattern', 'minecraft:trim_material', 'minecraft:wolf_variant',
  'minecraft:painting_variant', 'minecraft:damage_type', 'minecraft:banner_pattern', 'minecraft:jukebox_song',
  'minecraft:dimension_type', 'minecraft:worldgen/biome', 'minecraft:enchantment'
]);

/** @param {Values} value @param {unknown} input */
function chatDecoration(value, input) {
  return value.record(input, {
    translation_key: value.string,
    parameters: value.list(value.enumeration(['sender', 'target', 'content'])),
    style: value.optional(value.style, componentStyleEmpty(value.ops.budget))
  });
}

/** @param {Values} value @param {unknown} input @param {string} registryRef */
function decodeEntry(value, input, registryRef) {
  switch (registryRef) {
    case 'minecraft:enchantment': return decodeEnchantmentRegistryEntry(value, input);
    case 'minecraft:worldgen/biome': return decodeBiomeRegistryEntry(value, input);
    case 'minecraft:dimension_type': return decodeDimensionRegistryEntry(value, input);
    case 'minecraft:chat_type':
      return value.record(input, {
        chat: field => chatDecoration(value, field), narration: field => chatDecoration(value, field)
      });
    case 'minecraft:trim_pattern':
    case 'minecraft:trim_material':
    case 'minecraft:banner_pattern':
    case 'minecraft:jukebox_song': return decodeItemRegistryEntry(value, input, registryRef);
    case 'minecraft:wolf_variant':
      return value.record(input, { wild_texture: value.resource, tame_texture: value.resource,
        angry_texture: value.resource, biomes: value.holderSet('minecraft:worldgen/biome') });
    case 'minecraft:painting_variant':
      return value.record(input, { width: value.range(value.int, 1, 16), height: value.range(value.int, 1, 16), asset_id: value.resource });
    case 'minecraft:damage_type':
      return value.record(input, { message_id: value.string,
        scaling: value.enumeration(['never', 'when_caused_by_living_non_player', 'always']), exhaustion: value.float,
        effects: value.optional(value.enumeration(['hurt', 'thorns', 'drowning', 'burning', 'poking', 'freezing']), 'hurt'),
        death_message_type: value.optional(value.enumeration(['default', 'fall_variants', 'intentional_game_design']), 'default') });
    default: throw new UnsupportedRegistryCodecError(registryRef);
  }
}

/** @param {string} registryRef @param {unknown} input @param {ResolveReference} resolveReference
 * @param {ReturnType<typeof createComponentDecodeBudget>} [budget] @param {Parameters<typeof createRegistryCodecValues>[2]} [options] */
export function decodeRegistryEntry(registryRef, input, resolveReference, budget = createComponentDecodeBudget(), options) {
  if (!supportedRegistryCodecs.includes(registryRef)) throw new UnsupportedRegistryCodecError(registryRef);
  const ops = createComponentDomainOps('nbt', input, budget);
  const value = createRegistryCodecValues(ops, resolveReference, options);
  return decodeEntry(value, ops.root, registryRef);
}
