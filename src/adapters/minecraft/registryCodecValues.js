import { ComponentCodecDataError } from './componentCodecControl.js';
import { decodeComponentDomain } from './componentDomain.js';
import { decodeComponentStyle } from './componentStyle.js';
import { parseResourceLocation, ResourceLocationError } from '../../contracts/resource-location.js';
import { requireComponentDomainOps } from './componentDomainOps.js';

/** @typedef {import('./componentDomainOps.js').ComponentDomainOps} Ops */
/** @typedef {(input:unknown)=>any} Reader */
/** @typedef {(registryRef:string,entryRef:string)=>boolean} ResolveReference */

export class UnsupportedRegistryCodecError extends Error {
  /** @param {string} type */
  constructor(type) { super('注册类型的语义解码尚未实现。'); this.name = 'UnsupportedRegistryCodecError'; this.type = type; }
}

/** 同一注册条目的字段、文本和引用共享源与解码预算。
 * @param {Ops} ops @param {ResolveReference} resolveReference
 * @param {{hasRegistry?:(registryRef:string)=>boolean,itemDefaults?:import('../../contracts/item-rules.js').BuiltinItemDefaultsPort}} [options] */
export function createRegistryCodecValues(ops, resolveReference, {hasRegistry = () => true, itemDefaults} = {}) {
  const { budget, control } = ops;
  /** @param {Ops} nextOps @returns {any} */
  function rebind(nextOps) {
    const next = requireComponentDomainOps(nextOps);
    if (next.budget !== budget) throw new TypeError('嵌套注册值必须沿用同一解码预算。');
    return createRegistryCodecValues(next, resolveReference, {hasRegistry, itemDefaults});
  }
  /** @type {WeakSet<Reader>} */ const optionalReaders = new WeakSet();
  /** @param {string} message @returns {never} */
  function fail(message) { throw new ComponentCodecDataError(message); }
  /** @param {string} type @returns {never} */
  function unsupported(type) { throw new UnsupportedRegistryCodecError(type); }
  /** @param {string} value */
  function resourceKey(value) {
    budget.step(value.length + 1);
    budget.reserve(1, value.length + 10);
    try { return parseResourceLocation(value); }
    catch (error) {
      if (error instanceof ResourceLocationError) fail('注册条目的资源位置无效。');
      throw error;
    }
  }
  /** @param {unknown} input */
  function resource(input) { return resourceKey(ops.readString(input)); }
  /** @param {unknown} input */
  function resourcePath(input) {
    const value = ops.readString(input);
    budget.step(value.length + 1);
    if (/[^a-z0-9/._-]/.test(value)) fail('注册条目的资源路径无效。');
    return value;
  }
  /** @param {readonly string[]} values @returns {Reader} */
  function enumeration(values) {
    return input => {
      const value = ops.readString(input);
      if (!values.includes(value)) fail('注册条目的枚举值无效。');
      return value;
    };
  }
  /** @param {Reader} read @param {number} minimum @param {number} maximum @returns {Reader} */
  function range(read, minimum, maximum) {
    return input => {
      const value = read(input);
      if (!(value >= minimum && value <= maximum)) fail('注册条目的数值超出范围。');
      return value;
    };
  }
  /** @param {unknown} input */
  function positiveFloat(input) {
    const number = ops.numberToFloat(input);
    if (!(number > 0) || number > 3.4028234663852886e38) fail('注册条目需要有限正浮点数。');
    return number;
  }
  /** @param {Reader} read @param {any} [defaultValue] @returns {Reader} */
  function optional(read, defaultValue = null) {
    /** @type {Reader} */ const reader = input => control.unwrapOptional(control.strictOptional(input, read)) ?? defaultValue;
    optionalReaders.add(reader);
    return reader;
  }
  /** @param {Reader} read @param {any} [defaultValue] @returns {Reader} */
  function lenient(read, defaultValue = null) {
    /** @type {Reader} */ const reader = input => control.lenientOptional(input, read, defaultValue);
    optionalReaders.add(reader);
    return reader;
  }
  /** @param {Reader} read @param {any} defaultValue @returns {Reader} */
  function fallback(read, defaultValue) {
    /** @type {Reader} */ const reader = input => control.orElse(() => control.required(input, read), defaultValue);
    optionalReaders.add(reader);
    return reader;
  }
  /** @param {Reader} read @returns {Reader} */
  function list(read) {
    return input => {
      const values = ops.readList(input);
      budget.reserve(values.length + 1, 0);
      return Object.freeze(values.map(value => control.attempt(() => read(value))));
    };
  }
  /** @param {Reader} read @param {number} length @returns {Reader} */
  function vector(read, length) {
    const readValues = list(read);
    return input => {
      const values = readValues(input);
      if (values.length !== length) fail('注册向量的分量数量无效。');
      return values;
    };
  }
  /** @param {unknown} input @param {Record<string,Reader>} fields */
  function record(input, fields) {
    ops.readMap(input);
    const names = Object.keys(fields);
    budget.reserve(names.length + 1, names.reduce((total, name) => total + name.length, 0));
    /** @type {Record<string,any>} */ const value = Object.create(null);
    for (let start = 0; start < names.length; start += 16) {
      const group = names.slice(start, start + 16);
      const decoded = control.record(group.map(name => () => {
        const field = ops.readField(input, name), read = fields[name];
        budget.reserve(2, 5);
        return { value: optionalReaders.has(read) ? read(field) : control.required(field, read) };
      }), (...entries) => entries);
      group.forEach((name, index) => { value[name] = decoded[index].value; });
    }
    return Object.freeze(value);
  }
  /** @param {string} registryRef @returns {Reader} */
  function reference(registryRef) {
    return input => referenceKey(registryRef, ops.readString(input));
  }
  /** @param {string} registryRef @param {string} key */
  function referenceKey(registryRef, key) {
    const entryRef = resourceKey(key);
    if (resolveReference(registryRef, entryRef) !== true) fail('注册条目引用的对象不存在。');
    return entryRef;
  }
  /** @param {string} registryRef @returns {Reader} */
  function holderSet(registryRef) {
    const entry = reference(registryRef);
    return input => {
      if (!hasRegistry(registryRef)) {
        return Object.freeze({ kind: 'direct', registryRef, entries: list(() => fail('注册集合缺少对应注册表。'))(input) });
      }
      const tag = /** @type {import('../../contracts/nbt-data.js').NbtData} */ (input);
      if (tag?.type === 'string' || ops.kind === 'json' && /** @type {import('./componentJson.js').ComponentJsonValue} */ (input)?.kind === 'string') {
        const text = ops.readString(input);
        if (text.startsWith('#')) {
          const tagRef = resourceKey(text.slice(1));
          budget.reserve(4, registryRef.length + tagRef.length);
          return Object.freeze({ kind: 'tag', registryRef, tagRef });
        }
        return Object.freeze({ kind: 'direct', registryRef, entries: Object.freeze([entry(input)]) });
      }
      return Object.freeze({ kind: 'direct', registryRef, entries: list(entry)(input) });
    };
  }
  /** @param {unknown} input */
  function sound(input) {
    const tag = /** @type {import('../../contracts/nbt-data.js').NbtData} */ (input);
    if (tag?.type === 'string' || ops.kind === 'json' && /** @type {import('./componentJson.js').ComponentJsonValue} */ (input)?.kind === 'string') return Object.freeze({ kind: 'reference', id: reference('minecraft:sound_event')(input) });
    return Object.freeze({ kind: 'inline', ...record(input, { sound_id: resource, range: lenient(ops.numberToFloat) }) });
  }
  /** @param {unknown} input */
  function taggedBlock(input) {
    const text = ops.readString(input);
    if (!text.startsWith('#')) fail('方块标签引用需要井号前缀。');
    return resourceKey(text.slice(1));
  }
  return Object.freeze({ ops, itemDefaults, rebind, fail, unsupported, resource, resourceKey, resourcePath, enumeration, range, positiveFloat, optional, lenient, fallback, list, vector, record,
    reference, referenceKey, holderSet, sound, taggedBlock, text: /** @param {unknown} input */ input => decodeComponentDomain(ops, input),
    style: /** @param {unknown} input */ input => decodeComponentStyle(ops, input),
    string: ops.readString, boolean: ops.readBoolean, int: ops.numberToInt, long: ops.numberToLong,
    float: ops.numberToFloat, double: ops.numberToDouble });
}
