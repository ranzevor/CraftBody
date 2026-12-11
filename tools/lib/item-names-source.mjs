import { canonicalItemData } from './item-defaults-source.mjs';
/** 由官方基础物品translationKey读取语言标签，不推断动态物品堆栈名称。
 * @param {any} prototypes @param {any} english @param {any} chinese */
export function itemNamesSnapshot(prototypes, english, chinese) {
  if (prototypes.gameVersion !== '1.21.1' || prototypes.protocolVersion !== 767 || prototypes.dataVersion !== 3955 || prototypes.items?.length !== 1333) throw new Error('名称生成需要固定版本的全部物品原型。');
  const ids = new Set();
  const items = prototypes.items.map((/** @type {any} */ item, /** @type {number} */ index) => {
    if (item.networkId !== index || typeof item.id !== 'string' || ids.has(item.id) || typeof item.descriptionId !== 'string') throw new Error('物品原型名称身份不完整。');
    ids.add(item.id); const en_us = english[item.descriptionId], zh_cn = chinese[item.descriptionId];
    if ([en_us, zh_cn].some(value => typeof value !== 'string' || !value || [...value].length > 256)) throw new Error('官方名称资源缺少物品标签：' + item.id);
    return { id: item.id, translationKey: item.descriptionId, names: { en_us, zh_cn } };
  });
  return Buffer.from(JSON.stringify(canonicalItemData({ gameVersion: '1.21.1', protocolVersion: 767, dataVersion: 3955, items })) + '\n');
}
