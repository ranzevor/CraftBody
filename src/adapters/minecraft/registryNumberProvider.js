import { decodeEnchantmentLevel } from './registryEnchantmentValue.js';
import { compileComponentNbtPath } from './componentNbtPath.js';

/** @typedef {ReturnType<typeof import('./registryCodecValues.js').createRegistryCodecValues>} Values */
/** @type {Readonly<Record<string,string>>} */
export const lootEntityParameters = Object.freeze({
  this: 'THIS_ENTITY', attacker: 'ATTACKING_ENTITY', direct_attacker: 'DIRECT_ATTACKING_ENTITY', attacking_player: 'LAST_DAMAGE_PLAYER'
});

/** @param {readonly (readonly string[])[]} lists */
export function mergeProviderParameters(lists) { return Object.freeze([...new Set(lists.flat())]); }

/** @param {Values} value @param {unknown} input */
function scoreboardTarget(value, input) {
  const entity = value.enumeration(Object.keys(lootEntityParameters));
  const tag = /** @type {import('../../contracts/nbt-data.js').NbtData} */ (input);
  if (tag?.type === 'string') {
    const target = entity(input);
    return Object.freeze({ type: 'minecraft:context', target, contextParameters: Object.freeze([lootEntityParameters[target]]) });
  }
  const type = value.ops.control.required(value.ops.readField(input, 'type'), value.resource);
  if (type === 'minecraft:fixed') return Object.freeze({ type, ...value.record(input, { name: value.string }), contextParameters: Object.freeze([]) });
  if (type === 'minecraft:context') {
    const fields = value.record(input, { target: entity });
    return Object.freeze({ type, ...fields, contextParameters: Object.freeze([lootEntityParameters[fields.target]]) });
  }
  return value.fail('计分板名称供应器类型无效。');
}

/** @param {Values} value @param {unknown} input */
function uniform(value, input) {
  const fields = value.record(input, { min: field => decodeRegistryNumberProvider(value, field), max: field => decodeRegistryNumberProvider(value, field) });
  return Object.freeze({ type: 'minecraft:uniform', ...fields, contextParameters: mergeProviderParameters([fields.min.contextParameters, fields.max.contextParameters]) });
}

/** @param {Values} value @param {unknown} input */
function typed(value, input) {
  const type = value.ops.control.required(value.ops.readField(input, 'type'), value.resource);
  switch (type) {
    case 'minecraft:constant':
      return Object.freeze({ type, ...value.record(input, { value: value.float }), contextParameters: Object.freeze([]) });
    case 'minecraft:uniform': return uniform(value, input);
    case 'minecraft:binomial': {
      const fields = value.record(input, { n: field => decodeRegistryNumberProvider(value, field), p: field => decodeRegistryNumberProvider(value, field) });
      return Object.freeze({ type, ...fields, contextParameters: mergeProviderParameters([fields.n.contextParameters, fields.p.contextParameters]) });
    }
    case 'minecraft:score': {
      const fields = value.record(input, { target: field => scoreboardTarget(value, field), score: value.string, scale: value.fallback(value.float, 1) });
      return Object.freeze({ type, ...fields, contextParameters: fields.target.contextParameters });
    }
    case 'minecraft:storage': {
      const fields = value.record(input, { storage: value.resource, path: value.string });
      const compiledPath = compileComponentNbtPath(fields.path, value.ops.budget).compiled;
      return Object.freeze({ type, ...fields, compiledPath, contextParameters: Object.freeze([]) });
    }
    case 'minecraft:enchantment_level':
      return Object.freeze({ type, ...value.record(input, { amount: field => decodeEnchantmentLevel(value, field) }), contextParameters: Object.freeze([]) });
    default: return value.fail('数字供应器类型无效。');
  }
}

/** @param {Values} value @param {unknown} input @returns {Readonly<Record<string,any>>&{contextParameters:readonly string[]}} */
export function decodeRegistryNumberProvider(value, input) {
  const release = value.ops.budget.enter();
  try {
    const tag = /** @type {import('../../contracts/nbt-data.js').NbtData} */ (input);
    if (tag && ['byte', 'short', 'int', 'long', 'float', 'double'].includes(tag.type)) {
      return Object.freeze({ type: 'minecraft:constant', value: value.float(input), contextParameters: Object.freeze([]) });
    }
    return value.ops.control.withAlternative(() => typed(value, input), () => uniform(value, input));
  } finally { release(); }
}

/** @param {Values} value @param {unknown} input */
export function decodeRegistryIntRange(value, input) {
  const tag = /** @type {import('../../contracts/nbt-data.js').NbtData} */ (input);
  if (tag && ['byte', 'short', 'int', 'long', 'float', 'double'].includes(tag.type)) {
    const number = Object.freeze({ type: 'minecraft:constant', value: value.int(input), contextParameters: Object.freeze([]) });
    return Object.freeze({ min: number, max: number, contextParameters: Object.freeze([]) });
  }
  const fields = value.record(input, { min: value.optional(field => decodeRegistryNumberProvider(value, field)), max: value.optional(field => decodeRegistryNumberProvider(value, field)) });
  return Object.freeze({ ...fields, contextParameters: mergeProviderParameters([fields.min?.contextParameters ?? [], fields.max?.contextParameters ?? []]) });
}
