/** @typedef {ReturnType<typeof import('./registryCodecValues.js').createRegistryCodecValues>} Values */

/** @param {Values} value @param {unknown} input @returns {number|Readonly<Record<string,any>>} */
export function decodeEnchantmentLevel(value, input) {
  const release = value.ops.budget.enter();
  try {
    const tag = /** @type {import('../../contracts/nbt-data.js').NbtData} */ (input);
    if (tag && ['byte', 'short', 'int', 'long', 'float', 'double'].includes(tag.type)) return value.float(input);
    const type = value.ops.control.required(value.ops.readField(input, 'type'), value.resource);
    switch (type) {
      case 'minecraft:linear':
        return Object.freeze({ type, ...value.record(input, { base: value.float, per_level_above_first: value.float }) });
      case 'minecraft:levels_squared':
        return Object.freeze({ type, ...value.record(input, { added: value.float }) });
      case 'minecraft:fraction':
        return Object.freeze({ type, ...value.record(input, {
          numerator: field => decodeEnchantmentLevel(value, field), denominator: field => decodeEnchantmentLevel(value, field)
        }) });
      case 'minecraft:lookup':
        return Object.freeze({ type, ...value.record(input, {
          values: value.list(value.float), fallback: field => decodeEnchantmentLevel(value, field)
        }) });
      case 'minecraft:clamped': {
        const fields = value.record(input, { value: field => decodeEnchantmentLevel(value, field), min: value.float, max: value.float });
        if (fields.max <= fields.min) value.fail('附魔等级函数的上界必须大于下界。');
        return Object.freeze({ type, ...fields });
      }
      default: return value.fail('附魔等级函数类型无效。');
    }
  } finally { release(); }
}

/** @param {Values} value @param {unknown} input @returns {Readonly<Record<string,any>>} */
export function decodeEnchantmentValueEffect(value, input) {
  const release = value.ops.budget.enter();
  try {
    const type = value.ops.control.required(value.ops.readField(input, 'type'), value.resource);
    switch (type) {
      case 'minecraft:add':
      case 'minecraft:set':
        return Object.freeze({ type, ...value.record(input, { value: field => decodeEnchantmentLevel(value, field) }) });
      case 'minecraft:multiply':
        return Object.freeze({ type, ...value.record(input, { factor: field => decodeEnchantmentLevel(value, field) }) });
      case 'minecraft:remove_binomial':
        return Object.freeze({ type, ...value.record(input, { chance: field => decodeEnchantmentLevel(value, field) }) });
      case 'minecraft:all_of':
        return Object.freeze({ type, ...value.record(input, { effects: value.list(field => decodeEnchantmentValueEffect(value, field)) }) });
      default: return value.fail('附魔数值效果类型无效。');
    }
  } finally { release(); }
}
