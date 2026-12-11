import { createHash } from 'node:crypto';
import { minecraftBuiltInRegistryCatalog } from '../../src/adapters/minecraft/builtInRegistryData.js';

const itemIds = minecraftBuiltInRegistryCatalog.entriesByRegistry('minecraft:item');

// Java 1.21.1 本地生成物、官方语言输入和输入客户端的实际字节身份。
const localBytes = new Set([
  'ada21fd4d7621c1ce16ba6d304ab48cc851af74f8477f42a75250e590e3796e2',
  '81e50338fd96e5e8f01174ba4d72c9398c5c0ed98eb647c40609b31bf93d1a14',
  '2f3814abe107e4cd84c1c97c3e5823438f8c0aa4f123fc26972450172ac232be',
  '0e124270d9beb3fa80ef98a0d8eefaecee6b87db6416ab55ba286f2525ae0201',
  'f3d1ae6e1a16655739f8e2ae28ba77c31b2f7138d725abf7979d044b3235ad2f',
  'c0a798d26747e8b81cce2a7bc6ff3e945acd50bb70520132d15bd3ca58de70b6',
  '04e511de254d02f345a8dfeb8e0fcbafe8511c7c415f178243fd63d4b4963c65',
  '499f6897d1837516680f3114072d8106e11c9adcd933fe5cf051b551089b0c99',
  '61fe7ee15c2a4165f6f05a63f32c6f8626ca461d4724b9a7cf846a8e40ca5828'
]);
const retiredPaths = new Set([
  'src/rules/data/items-1.21.1.json', 'src/rules/data/item-names-1.21.1.json',
  'research/protocol/reference/item-defaults-java-1.21.1.json',
  'tests/fixtures/component-default-language-observed-java-1.21.1.json'
]);
// 将每种完整字典按标识排序后取摘要；路径、JSON 缩进、对象键和物品顺序均不参与身份。
const localDictionaries = new Set([
  '1320c56cefd99436c05c5952973fc1bd5f133b1d647d0a850b188325e920194f', // 物品 ID → 默认组件
  'ec3c9beebf788e58359880eca114c94736c3dd088e81502de5bb3d179a9895c9', // 物品 ID → 英文名称
  'bbbc1570c251720a022b778032af39d15849e208693cba7e15f2b0409b6e35bc', // 物品 ID → 中文名称
  '38529a371adef2d2d68e7e70ded0fc6f0eaca38f257fcb3446faeff5ede216e7', // 翻译键 → 英文名称
  '9221fdeb7e2afa1d4737144f678acf4412eaba25d51453d97f39524525a8d828'  // 翻译键 → 中文名称
]);

/** @param {any} value @returns {any} */
function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]));
  return value;
}
/** @param {[string,any][]} pairs */
function restrictedDictionary(pairs) {
  pairs.sort(([a],[b]) => a < b ? -1 : a > b ? 1 : 0);
  return localDictionaries.has(createHash('sha256').update(JSON.stringify(canonical(pairs))).digest('hex'));
}
/** @param {any} value */
function containsDictionary(value) {
  if (!itemIds) return false;
  if (Array.isArray(value)) {
    if (value.length < itemIds.length) return false;
    if (value.every(row => Array.isArray(row) && row.length === 2 && typeof row[0] === 'string')) value = Object.fromEntries(value);
    else if (value.every(row => typeof row?.id === 'string')) value = Object.fromEntries(value.map(row => [row.id,row]));
    else return false;
  }
  if (Object.keys(value).length < itemIds.length) return false;
  if ('block.minecraft.air' in value || 'item.minecraft.air' in value) {
    /** @type {[string,string][]} */ const labels = [];
    for (const id of itemIds) {
      const name = id.slice('minecraft:'.length);
      const label = value['item.minecraft.' + name] ?? value['block.minecraft.' + name];
      if (typeof label !== 'string') break;
      labels.push([id,label]);
    }
    if (labels.length === itemIds.length && restrictedDictionary(labels)) return true;
  }
  if (!itemIds.every(id => Object.hasOwn(value,id))) return false;
  /** @type {[string,any][]} */ const entries = itemIds.map(id => [id,value[id]]);
  if (restrictedDictionary(entries)) return true;
  if (entries.every(([,row]) => row?.components ?? row?.defaultComponents) &&
      restrictedDictionary(entries.map(([key,row]) => [key,row.components ?? row.defaultComponents]))) return true;
  return ['en_us','zh_cn'].some(locale => entries.every(([,row]) => typeof (row?.names ?? row)?.[locale] === 'string') &&
    restrictedDictionary(entries.map(([key,row]) => [key,(row.names ?? row)[locale]])));
}
/** @param {string} path */
export function assertPublicItemPath(path) {
  if (retiredPaths.has(path.toLowerCase())) throw new Error('源码发行包含仅限本地生成的物品数据：' + path);
}
/** 既检查归档实际字节，也识别更名、重排行与键、包装或按语言拆出的完整 JSON 表。
 * @param {string} path @param {Buffer} bytes @param {string} [actualSha256] */
export function assertPublicItemContent(path, bytes, actualSha256) {
  assertPublicItemPath(path);
  if (bytes.length < 16384 && bytes.length !== 39) return;
  if (localBytes.has(actualSha256 ?? createHash('sha256').update(bytes).digest('hex'))) throw new Error('源码发行包含本地官方资源副本：' + path);
  const text = bytes.toString('utf8').trim().replace(/^export\s+default\s+|^module\.exports\s*=\s*/, '').replace(/;$/, '');
  if (!text.startsWith('{') && !text.startsWith('[')) return;
  let data;
  try { data = JSON.parse(text); } catch { return; }
  const pending = [data];
  while (pending.length) {
    const node = pending.pop();
    if (!node || typeof node !== 'object') continue;
    if (containsDictionary(node)) throw new Error('源码发行包含本地物品数据的完整字典：' + path);
    for (const child of Object.values(node)) if (child && typeof child === 'object') pending.push(child);
  }
}
