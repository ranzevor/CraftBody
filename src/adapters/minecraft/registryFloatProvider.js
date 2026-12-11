/** @typedef {ReturnType<typeof import('./registryCodecValues.js').createRegistryCodecValues>} Values */

/** @param {Values} value @param {unknown} input @returns {Readonly<Record<string,any>>&{minimum:number,maximum:number}} */
function provider(value, input) {
  const tag = /** @type {import('../../contracts/nbt-data.js').NbtData} */ (input);
  if (tag && ['byte', 'short', 'int', 'long', 'float', 'double'].includes(tag.type)) {
    const number = value.float(input);
    return Object.freeze({ type: 'minecraft:constant', value: number, minimum: number, maximum: number });
  }
  const type = value.ops.control.required(value.ops.readField(input, 'type'), value.resource);
  switch (type) {
    case 'minecraft:constant': {
      const fields = value.record(input, { value: value.float });
      return Object.freeze({ type, ...fields, minimum: fields.value, maximum: fields.value });
    }
    case 'minecraft:uniform': {
      const fields = value.record(input, { min_inclusive: value.float, max_exclusive: value.float });
      if (fields.max_exclusive <= fields.min_inclusive) value.fail('均匀浮点供应器的上界必须大于下界。');
      return Object.freeze({ type, ...fields, minimum: fields.min_inclusive, maximum: fields.max_exclusive });
    }
    case 'minecraft:clamped_normal': {
      const fields = value.record(input, { mean: value.float, deviation: value.float, min: value.float, max: value.float });
      if (fields.max < fields.min) value.fail('正态浮点供应器的上界不能小于下界。');
      return Object.freeze({ type, ...fields, minimum: fields.min, maximum: fields.max });
    }
    case 'minecraft:trapezoid': {
      const fields = value.record(input, { min: value.float, max: value.float, plateau: value.float });
      if (fields.max < fields.min || fields.plateau > Math.fround(fields.max - fields.min)) value.fail('梯形浮点供应器的范围或平台长度无效。');
      return Object.freeze({ type, ...fields, minimum: fields.min, maximum: fields.max });
    }
    default: return value.fail('浮点供应器类型无效。');
  }
}

/** @param {Values} value @param {unknown} input @param {number} [minimum] @param {number} [maximum] */
export function decodeRegistryFloatProvider(value, input, minimum = -Infinity, maximum = Infinity) {
  const result = provider(value, input);
  if (result.minimum < minimum || result.maximum > maximum) value.fail('浮点供应器的声明范围超出当前字段限制。');
  return result;
}
