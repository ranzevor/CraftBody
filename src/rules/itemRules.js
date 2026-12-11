import { readLocalItemTable } from './localItemData.js';
import { randomUUID } from 'node:crypto';
import { parseResourceLocation } from '../contracts/resource-location.js';
import { snapshotBoundedJson } from '../contracts/bounded-json.js';
import { builtinDefaultComponentTypes, ItemRulesError } from '../contracts/item-rules.js';

/** @typedef {Readonly<{id:string,networkId:number,maxStackSize:number,descriptionId:string,craftingRemainder:string|null,components:Readonly<Record<string,any>>}>} Prototype */
/** @param {string} value */
const normalize = value => value.normalize('NFKC').trim().toLowerCase().replace(/[_\s]+/gu, ' ');
/** 建立前已校验各运行表的完整摘要；只缓存完整成功的目录。 */
function loadCatalog() {
  const data = readLocalItemTable('defaults'), nameData = readLocalItemTable('names');
  for (const input of [data, nameData]) if (input.gameVersion !== '1.21.1' || input.protocolVersion !== 767 || input.dataVersion !== 3955 || !Array.isArray(input.items) || input.items.length !== 1333) throw new TypeError('物品规则必须来自固定Java 1.21.1目录。');
  /** @type {Map<string,Prototype>} */ const byId = new Map();
  /** @type {Prototype[]} */ const rows = [];
  /** @type {Map<string,Readonly<{en_us:string,zh_cn:string}>>} */ const names = new Map();
  for (let index = 0; index < data.items.length; index++) {
    const item = /** @type {Prototype} */ (snapshotBoundedJson(data.items[index], { maxNodes: 4096, maxDepth: 16, maxBytes: 32768 }));
    if (!item || Object.keys(item).sort().join(',') !== 'components,craftingRemainder,descriptionId,id,maxStackSize,networkId' ||
        item.networkId !== index || typeof item.id !== 'string' || parseResourceLocation(item.id) !== item.id || byId.has(item.id) ||
        ![1, 16, 64].includes(item.maxStackSize) || typeof item.descriptionId !== 'string' || !item.components || Array.isArray(item.components) ||
        item.components['minecraft:max_stack_size'] !== item.maxStackSize || !['common', 'uncommon', 'rare', 'epic'].includes(item.components['minecraft:rarity']) ||
        Object.keys(item.components).some(type => !builtinDefaultComponentTypes.includes(type)) ||
        item.craftingRemainder !== null && parseResourceLocation(item.craftingRemainder) !== item.craftingRemainder) throw new TypeError('物品原型目录或组件不属于固定注册数据。');
    const label = /** @type {any} */ (snapshotBoundedJson(nameData.items[index], { maxNodes: 8, maxDepth: 2, maxBytes: 2048 }));
    if (!label || Object.keys(label).sort().join(',') !== 'id,names,translationKey' || label.id !== item.id || label.translationKey !== item.descriptionId ||
        !label.names || Object.keys(label.names).sort().join(',') !== 'en_us,zh_cn' || Object.values(label.names).some(value => typeof value !== 'string' || !value || [...value].length > 256)) throw new TypeError('物品名称与官方原型身份不一致。');
    rows.push(item); byId.set(item.id, item); names.set(item.id, label.names);
  }
  for (const item of rows) if (item.craftingRemainder !== null && !byId.has(item.craftingRemainder)) throw new TypeError('物品制作剩余项不在固定目录。');
  const summaries = Object.freeze(rows.map(item => Object.freeze({ id: item.id, names: names.get(item.id), defaultMaxStackSize: item.maxStackSize,
    defaultMaxDamage: item.components['minecraft:max_damage'] ?? null, defaultRarity: item.components['minecraft:rarity'],
    componentTypes: Object.freeze(Object.keys(item.components).sort()) })));
  const aliases = rows.map(item => [...new Set([item.id, item.id.slice('minecraft:'.length), ...Object.values(/** @type {Readonly<{en_us:string,zh_cn:string}>} */ (names.get(item.id)))].map(normalize))]);
  return {rows, byId, names, summaries, aliases};
}
/** @type {ReturnType<typeof loadCatalog>|undefined} */
let loaded;
function catalog() { return loaded ??= loadCatalog(); }
/** 真实连接在占用网络与会话资源前检查所需数据。 */
export function requireLocalItemRules() { catalog(); }

function available() {
  try { requireLocalItemRules(); return true; }
  catch (error) {
    if (error instanceof ItemRulesError && error.code === 'observationUnavailable') return false;
    throw error;
  }
}
/** 固定版本的完整默认组件供运行装配按网络注册序号读取。
 * @type {import('../contracts/item-rules.js').BuiltinItemDefaultsPort} */
export const builtinItemDefaults = Object.freeze({
  read(networkId) {
    if (!Number.isSafeInteger(networkId) || networkId < 0 || networkId > 2147483647) {
      throw new RangeError('物品注册序号需要非负32位整数。');
    }
    return catalog().rows[networkId] ?? null;
  }
});
/** @param {string} id */
export function readBuiltinItemPrototype(id) { return catalog().byId.get(id) ?? null; }
/** @param {string} id */
export function readBuiltinItemNames(id) {return catalog().names.get(id)??null;}
const origin = Object.freeze({ scope: 'builtin_defaults', gameVersion: '1.21.1', serverOverrides: 'unobserved' });
/** 有界编辑距离只用于建议，不把相近名称升级为精确身份。
 * @param {string} a @param {string} b */
function distance(a, b) {
  const left = [...a], right = [...b], maximum = 2;
  if (Math.abs(left.length - right.length) > maximum) return maximum + 1;
  let previous = Array.from({ length: right.length + 1 }, (_, index) => index);
  for (let i = 1; i <= left.length; i++) {
    const current = Array(right.length + 1).fill(maximum + 1); current[0] = i; let minimum = maximum + 1;
    for (let j = Math.max(1, i - maximum); j <= Math.min(right.length, i + maximum); j++) {
      current[j] = Math.min(previous[j] + 1, current[j - 1] + 1, previous[j - 1] + (left[i - 1] === right[j - 1] ? 0 : 1)); minimum = Math.min(minimum, current[j]);
    }
    if (minimum > maximum) return maximum + 1;
    previous = current;
  }
  return previous[right.length];
}
/** @param {string} raw */
function search(raw) {
  const {summaries, aliases} = catalog();
  const query = normalize(raw);
  if (!query) return { match: 'all', values: summaries };
  let canonical = null;
  try { canonical = parseResourceLocation(raw.normalize('NFKC').trim().toLowerCase()); } catch {}
  const exact = summaries.filter((item, index) => item.id === canonical || aliases[index].includes(query));
  if (exact.length) return { match: 'exact', values: exact };
  const partial = summaries.filter((_, index) => aliases[index].some(value => value.includes(query)));
  if (partial.length) return { match: 'suggestions', values: partial };
  if ([...query].length < 3) return { match: 'not_found', values: [] };
  const nearby = summaries.map((item, index) => ({ item, index, distance: Math.min(...aliases[index].map(value => distance(query, value))) }))
    .filter(row => row.distance <= 2).sort((a, b) => a.distance - b.distance || a.index - b.index).map(row => row.item);
  return { match: nearby.length ? 'suggestions' : 'not_found', values: nearby };
}

/** 每个玩家应用持有独立的有界静态查询游标；查询不取得或改变游戏状态。 */
export function createItemRules() {
  /** @type {Map<string,{query:string,limit:number,offset:number,next:string|null|undefined}>} */ const pages = new Map();
  let disposed = false;
  function current() { if (disposed) throw new ItemRulesError('invalidRequest', '规则查询应用已经关闭。'); }
  /** @param {string} item */
  function get(item) {
    current(); let id;
    try { if (typeof item !== 'string' || item.length < 1 || item.length > 200) throw new Error(); id = parseResourceLocation(item); }
    catch { throw new ItemRulesError('invalidParameters', '物品名称需要有效资源位置。'); }
    const {byId, names} = catalog();
    const value = byId.get(id);
    return value ? { ...origin, status: 'known', requested: id, item: { id, names: names.get(id), defaultMaxStackSize: value.maxStackSize,
      craftingRemainder: value.craftingRemainder, defaultComponents: value.components } } :
      { ...origin, status: 'not_found', requested: id, item: null };
  }
  /** @param {{query?:string,limit?:number,cursor?:string}} [options] */
  function list(options = {}) {
    current(); let input;
    try { input = /** @type {any} */ (snapshotBoundedJson(options, { maxNodes: 8, maxDepth: 1, maxBytes: 2048 })); }
    catch { throw new ItemRulesError('invalidParameters', '规则查询需要限额内的普通参数。'); }
    if (!input || Array.isArray(input) || Object.keys(input).some(key => !['query', 'limit', 'cursor'].includes(key)) ||
        input.query !== undefined && (typeof input.query !== 'string' || [...input.query].length > 100) ||
        input.limit !== undefined && (!Number.isSafeInteger(input.limit) || input.limit < 1 || input.limit > 100) ||
        input.cursor !== undefined && (typeof input.cursor !== 'string' || [...input.cursor].length < 1 || [...input.cursor].length > 200)) throw new ItemRulesError('invalidParameters', '规则筛选、数量或游标参数无效。');
    let page = { query: input.query ?? '', limit: input.limit ?? 50, offset: 0, next: /** @type {string|null|undefined} */ (undefined) };
    if (input.cursor !== undefined) {
      const found = pages.get(input.cursor);
      if (!found) throw new ItemRulesError('cursorExpired', '规则游标已过期或不属于当前应用，请重新查询第一页。');
      if (input.query !== undefined && input.query !== found.query || input.limit !== undefined && input.limit !== found.limit) throw new ItemRulesError('invalidParameters', '规则续页须保持原筛选与数量。');
      page = found;
    }
    const matched = search(page.query), items = matched.values.slice(page.offset, page.offset + page.limit);
    if (page.next === undefined) {
      page.next = page.offset + items.length < matched.values.length ? randomUUID() : null;
      if (page.next !== null) {
        pages.set(page.next, { query: page.query, limit: page.limit, offset: page.offset + items.length, next: undefined });
        while (pages.size > 128) pages.delete(/** @type {string} */ (pages.keys().next().value));
      }
    }
    return { ...origin, query: page.query, match: matched.match, total: catalog().rows.length, matched: matched.values.length, items, nextCursor: page.next,
      complete: page.next === null, truncated: page.next !== null };
  }
  return Object.freeze({ get, list, available, dispose() { disposed = true; pages.clear(); } });
}
