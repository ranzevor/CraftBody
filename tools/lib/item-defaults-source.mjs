import { minecraftBuiltInRegistryCatalog } from '../../src/adapters/minecraft/builtInRegistryData.js';
/** @param {any} value @returns {any} */
export function canonicalItemData(value) {
  if (Array.isArray(value)) return value.map(canonicalItemData);
  if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonicalItemData(value[key])]));
  return value;
}
/** @param {any} observed */
export function itemDefaultsSnapshot(observed) {
  const names = minecraftBuiltInRegistryCatalog.entriesByRegistry('minecraft:item');
  if (observed.gameVersion !== '1.21.1' || observed.protocolVersion !== 767 || observed.dataVersion !== 3955 ||
      !Array.isArray(observed.errors) || observed.errors.length || !names || observed.items?.length !== names.length ||
      observed.items.some((/** @type {any} */ item, /** @type {number} */ index) => item.networkId !== index || item.id !== names[index])) throw new Error('官方原型未完整成功或注册身份不一致。');
  return Buffer.from(JSON.stringify(canonicalItemData({ gameVersion: '1.21.1', protocolVersion: 767, dataVersion: 3955, items: observed.items })) + '\n');
}
