import { minecraftBlockRules } from './blockRulesData.js';
import { decodeRegistryIntProvider } from './registryDimensionCodec.js';

/** @typedef {ReturnType<typeof import('./registryCodecValues.js').createRegistryCodecValues>} Values */
const origin = Object.freeze([0, 0, 0]);

/** @param {Values} value @param {unknown} input @param {boolean} [bounded] */
export function decodeRegistryOffset(value, input, bounded = false) {
  const result = /** @type {readonly number[]} */ (value.list(value.int)(input));
  if (result.length !== 3) value.fail('方块偏移需要三个整数。');
  if (bounded && result.some(number => (number === -2147483648 ? number : Math.abs(number)) >= 16)) value.fail('方块谓词偏移超出范围。');
  return result;
}

/** @param {Values} value @param {unknown} input @param {boolean} [allowName] */
export function decodeRegistryBlockState(value, input, allowName = false) {
  const tag = /** @type {import('../../contracts/nbt-data.js').NbtData} */ (input);
  if (allowName && tag?.type === 'string') {
    const name = value.reference('minecraft:block')(input), state = minecraftBlockRules.stateByName?.(name);
    if (!state) return value.unsupported('minecraft:block_state');
    return Object.freeze({ name, properties: state.properties, stateId: state.stateId });
  }
  const name = value.ops.control.required(value.ops.readField(input, 'Name'), value.reference('minecraft:block'));
  const initial = minecraftBlockRules.stateByName?.(name), options = minecraftBlockRules.propertiesByName?.(name);
  if (!initial || !options) return value.unsupported('minecraft:block_state');
  const names = Object.keys(options);
  if (names.length === 0) return Object.freeze({ name, properties: initial.properties, stateId: initial.stateId });
  const properties = value.lenient(field => value.record(field, Object.fromEntries(names.map(property => [property,
    value.fallback(value.enumeration(options[property]), initial.properties[property])]))), initial.properties)(value.ops.readField(input, 'Properties'));
  let ordinal = 0, initialOrdinal = 0;
  for (const property of names) {
    ordinal = ordinal * options[property].length + options[property].indexOf(properties[property]);
    initialOrdinal = initialOrdinal * options[property].length + options[property].indexOf(initial.properties[property]);
  }
  const selected = minecraftBlockRules.stateById(initial.stateId + ordinal - initialOrdinal);
  return Object.freeze({ name, properties: selected.properties, stateId: selected.stateId });
}

/** @param {Values} value @param {unknown} input @returns {Readonly<Record<string,any>>} */
export function decodeRegistryBlockPredicate(value, input) {
  const release = value.ops.budget.enter();
  try {
    const type = value.ops.control.required(value.ops.readField(input, 'type'), value.resource);
    const offset = value.optional(field => decodeRegistryOffset(value, field, true), origin);
    switch (type) {
      case 'minecraft:matching_blocks': return Object.freeze({ type, ...value.record(input, { blocks: value.holderSet('minecraft:block'), offset }) });
      case 'minecraft:matching_block_tag': return Object.freeze({ type, ...value.record(input, { tag: value.resource, offset }) });
      case 'minecraft:matching_fluids': return Object.freeze({ type, ...value.record(input, { fluids: value.holderSet('minecraft:fluid'), offset }) });
      case 'minecraft:has_sturdy_face': return Object.freeze({ type, ...value.record(input, {
        direction: value.enumeration(['down', 'up', 'north', 'south', 'west', 'east']), offset
      }) });
      case 'minecraft:solid':
      case 'minecraft:replaceable':
      case 'minecraft:inside_world_bounds': return Object.freeze({ type, ...value.record(input, { offset }) });
      case 'minecraft:unobstructed': return Object.freeze({ type, ...value.record(input, {
        offset: value.optional(field => decodeRegistryOffset(value, field), origin)
      }) });
      case 'minecraft:would_survive': return Object.freeze({ type, ...value.record(input, { state: field => decodeRegistryBlockState(value, field), offset }) });
      case 'minecraft:any_of':
      case 'minecraft:all_of': return Object.freeze({ type, ...value.record(input, { predicates: value.list(field => decodeRegistryBlockPredicate(value, field)) }) });
      case 'minecraft:not': return Object.freeze({ type, ...value.record(input, { predicate: field => decodeRegistryBlockPredicate(value, field) }) });
      case 'minecraft:true': return Object.freeze({ type });
      default: return value.fail('方块谓词类型无效。');
    }
  } finally { release(); }
}

/** @param {Values} value @param {unknown} input */
function variety(value, input) {
  const tag = /** @type {import('../../contracts/nbt-data.js').NbtData} */ (input);
  let min, max;
  if (['byte', 'short', 'int', 'long', 'float', 'double'].includes(tag.type)) min = max = value.int(input);
  else if (tag.type === 'compound') {
    const fields = value.record(input, { min_inclusive: value.int, max_inclusive: value.int });
    min = fields.min_inclusive; max = fields.max_inclusive;
  } else [min, max] = value.vector(value.int, 2)(input);
  if (min > max || min < 1 || max > 64) value.fail('噪声状态种类范围必须位于一至六十四。');
  return Object.freeze({ min, max });
}

/** @param {Values} value */
function noiseFields(value) {
  return { seed: value.long, noise: /** @param {unknown} field */ field => value.record(field, {
    firstOctave: value.int, amplitudes: value.list(value.double)
  }), scale: value.positiveFloat };
}

/** @param {Values} value @param {unknown} input @returns {Readonly<Record<string,any>>} */
export function decodeRegistryBlockProvider(value, input) {
  const release = value.ops.budget.enter();
  try {
    const type = value.ops.control.required(value.ops.readField(input, 'type'), value.resource);
    switch (type) {
      case 'minecraft:simple_state_provider':
      case 'minecraft:rotated_block_provider': return Object.freeze({ type, ...value.record(input, { state: field => decodeRegistryBlockState(value, field) }) });
      case 'minecraft:randomized_int_state_provider': return Object.freeze({ type, ...value.record(input, {
        source: field => decodeRegistryBlockProvider(value, field), property: value.string, values: field => decodeRegistryIntProvider(value, field)
      }) });
      case 'minecraft:weighted_state_provider': {
        const fields = value.record(input, { entries: value.list(field => value.record(field, {
          data: state => decodeRegistryBlockState(value, state), weight: value.range(value.int, 0, 2147483647)
        })) });
        if (fields.entries.length === 0) value.fail('加权方块供应器需要至少一个条目。');
        let weight = 0;
        for (const entry of fields.entries) weight += entry.weight;
        if (weight > 2147483647) value.fail('加权方块供应器总权重超出范围。');
        return Object.freeze({ type, ...fields });
      }
      case 'minecraft:noise_provider': return Object.freeze({ type, ...value.record(input, {
        ...noiseFields(value), states: value.list(field => decodeRegistryBlockState(value, field))
      }) });
      case 'minecraft:noise_threshold_provider': return Object.freeze({ type, ...value.record(input, {
        ...noiseFields(value), threshold: value.range(value.float, -1, 1), high_chance: value.range(value.float, 0, 1),
        default_state: field => decodeRegistryBlockState(value, field), low_states: value.list(field => decodeRegistryBlockState(value, field)),
        high_states: value.list(field => decodeRegistryBlockState(value, field))
      }) });
      case 'minecraft:dual_noise_provider': return Object.freeze({ type, ...value.record(input, {
        ...noiseFields(value), states: value.list(field => decodeRegistryBlockState(value, field)), variety: field => variety(value, field),
        slow_noise: field => value.record(field, { firstOctave: value.int, amplitudes: value.list(value.double) }), slow_scale: value.positiveFloat
      }) });
      default: return value.unsupported(type);
    }
  } finally { release(); }
}
