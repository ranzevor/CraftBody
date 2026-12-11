/** @typedef {ReturnType<typeof import('./registryCodecValues.js').createRegistryCodecValues>} Values */

/** @param {Values} value @param {unknown} input @param {Record<string,import('./registryCodecValues.js').Reader>} [fields] */
function interval(value, input, fields = {}) {
  const result = value.record(input, { min_inclusive: value.int, max_inclusive: value.int, ...fields });
  if (result.min_inclusive > result.max_inclusive) value.fail('整数供应范围的下界不能高于上界。');
  return result;
}

/** @param {Values} value @param {unknown} input
 * @returns {Readonly<Record<string,any>>&{minimum:number,maximum:number}} */
export function decodeRegistryIntProvider(value, input) {
  const release = value.ops.budget.enter();
  try {
    const tag = /** @type {import('../../contracts/nbt-data.js').NbtData} */ (input);
    if (tag && ['byte', 'short', 'int', 'long', 'float', 'double'].includes(tag.type)) {
      const number = value.int(input);
      return Object.freeze({ type: 'minecraft:constant', value: number, minimum: number, maximum: number });
    }
    const type = value.ops.control.required(value.ops.readField(input, 'type'), value.resource);
    if (type === 'minecraft:constant') {
      const constant = value.record(input, { value: value.int });
      return Object.freeze({ type, ...constant, minimum: constant.value, maximum: constant.value });
    }
    if (type === 'minecraft:uniform' || type === 'minecraft:biased_to_bottom') {
      const range = interval(value, input);
      return Object.freeze({ type, ...range, minimum: range.min_inclusive, maximum: range.max_inclusive });
    }
    if (type === 'minecraft:clamped') {
      const range = interval(value, input, { source: field => decodeRegistryIntProvider(value, field) });
      return Object.freeze({ type, ...range, minimum: Math.max(range.min_inclusive, range.source.minimum),
        maximum: Math.min(range.max_inclusive, range.source.maximum) });
    }
    if (type === 'minecraft:clamped_normal') {
      const range = interval(value, input, { mean: value.float, deviation: value.float });
      return Object.freeze({ type, ...range, minimum: range.min_inclusive, maximum: range.max_inclusive });
    }
    if (type === 'minecraft:weighted_list') {
      const fields = value.record(input, { distribution: value.list(field => value.record(field, {
        data: source => decodeRegistryIntProvider(value, source), weight: value.range(value.int, 0, 2147483647)
      })) });
      if (fields.distribution.length === 0) value.fail('加权整数供应器需要至少一个条目。');
      let weight = 0, minimum = Infinity, maximum = -Infinity;
      for (const entry of fields.distribution) {
        weight += entry.weight;
        if (weight > 2147483647) value.fail('加权整数供应器的总权重超过范围。');
        minimum = Math.min(minimum, entry.data.minimum);
        maximum = Math.max(maximum, entry.data.maximum);
      }
      return Object.freeze({ type, ...fields, minimum, maximum });
    }
    return value.unsupported(type);
  } finally { release(); }
}

/** @param {Values} value @param {unknown} input */
function spawnLight(value, input) {
  const provider = decodeRegistryIntProvider(value, input);
  if (provider.minimum < 0 || provider.maximum > 15) value.fail('怪物生成光照必须在零至十五之间。');
  return provider;
}

/** @param {Values} value @param {unknown} input */
export function decodeDimensionRegistryEntry(value, input) {
  const result = value.record(input, {
    fixed_time: value.lenient(value.long),
    has_skylight: value.boolean,
    has_ceiling: value.boolean,
    ultrawarm: value.boolean,
    natural: value.boolean,
    coordinate_scale: value.range(value.double, 9.999999747378752e-6, 30000000),
    bed_works: value.boolean,
    respawn_anchor_works: value.boolean,
    min_y: value.range(value.int, -2032, 2031),
    height: value.range(value.int, 16, 4064),
    logical_height: value.range(value.int, 0, 4064),
    infiniburn: value.taggedBlock,
    effects: value.fallback(value.resource, 'minecraft:overworld'),
    ambient_light: value.float,
    piglin_safe: value.boolean,
    has_raids: value.boolean,
    monster_spawn_light_level: field => spawnLight(value, field),
    monster_spawn_block_light_limit: value.range(value.int, 0, 15)
  });
  if (result.min_y % 16 !== 0 || result.height % 16 !== 0 || result.min_y + result.height > 2032 || result.logical_height > result.height) {
    value.fail('维度高度、对齐或逻辑高度关系无效。');
  }
  return result;
}
