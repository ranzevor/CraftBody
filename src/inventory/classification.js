import { classificationSlotLimit } from '../contracts/inventory-classification.js';
import { createDecodeWorkBudget, DecodeWorkBudgetError } from '../contracts/decode-work-budget.js';
import { resourceLocation } from '../contracts/resource-location.js';
import { inventoryMaxStackSize, inventoryStackState, sameInventoryItem } from './inventoryItem.js';
import { isStorageLayout, ordinarySlot } from './inventoryTransactions.js';
import { inventoryTransactionSnapshot } from './inventoryTransactionSnapshot.js';

/** @typedef {import('../contracts/inventory-transaction.js').InventoryStack} Stack */
/** @typedef {import('../contracts/inventory-transaction.js').InventoryTransactionSnapshot} Snapshot */
/** @typedef {import('../contracts/inventory-classification.js').ClassificationData} ClassificationData */
/** @typedef {import('../contracts/inventory-classification.js').ClassifiedStack} ClassifiedStack */

/** @param {import('../contracts/inventory-classification.js').ClassificationUnavailable} reason @returns {ClassificationData} */
function unavailable(reason) {
  return Object.freeze({status:'unavailable',reason,windowRef:null,groups:null,emptySlots:null,unknownSlots:null});
}

/** 同名变体可能需要多次深比较。只在发生比较时估算工作量，整次读取共享预算。
 * 相等性仍由库存事务的有效组件规则判定，不把组件正文或差量带到结果中。 */
function comparison() {
  const budget = createDecodeWorkBudget();
  /** @type {Map<Stack['components'],number>} */ const costs = new Map();
  /** @param {Stack['components']} components */
  function cost(components) {
    const known = costs.get(components);
    if (known !== undefined) return known;
    const start = budget.usage();
    /** @type {unknown[]} */ const pending = [components];
    while (pending.length) {
      const value = pending.pop();
      budget.step(typeof value === 'string' ? value.length + 1 : 1);
      if (!value || typeof value !== 'object') continue;
      if (Array.isArray(value)) budget.requireRemaining(value.length);
      const keys = Reflect.ownKeys(value);
      budget.step(keys.length);
      for (const key of keys) {
        if (typeof key === 'string') budget.step(key.length);
        const field = Object.getOwnPropertyDescriptor(value,key);
        if (!field || !Object.hasOwn(field,'value')) throw new TypeError('组件字段尚未解析。');
        pending.push(field.value);
      }
    }
    const steps = budget.usage() - start;
    costs.set(components,steps);
    return steps;
  }
  /** @param {Stack} left @param {Stack} right */
  return (left,right) => {
    if (left.components === right.components) return left.id === right.id;
    budget.step(cost(left.components) + cost(right.components));
    return sameInventoryItem(left,right);
  };
}

/** @param {Stack} stack @param {number} maxStackSize */
function groupFor(stack,maxStackSize) {
  const components = new Map(stack.components.map(entry => [entry.type,entry.value]));
  if (components.size !== stack.components.length) throw new TypeError('物品含有重复的有效组件。');
  const damage = components.get('minecraft:damage'), maximum = components.get('minecraft:max_damage');
  const durable = typeof maximum === 'number' && maximum > 0 && typeof damage === 'number' &&
    !components.has('minecraft:unbreakable');
  /** @type {ClassifiedStack[]} */ const stacks = [];
  return {
    item:stack.id,likeSlot:/** @type {number|null} */(null),count:0,maxStackSize,stacks,
    food:components.has('minecraft:food'),stackable:maxStackSize > 1 && !(durable && damage > 0),durable,
    container:components.has('minecraft:container') || components.has('minecraft:bundle_contents')
  };
}

/** @param {Snapshot} snapshot @param {number} first @param {number} end @param {string|undefined} item
 * @returns {ClassificationData} */
function classify(snapshot,first,end,item) {
  const same = comparison();
  /** @typedef {ReturnType<typeof groupFor>} Group */
  /** @type {Map<string,{stack:Stack,group:Group}[]>} */ const variants = new Map();
  /** @type {Group[]} */ const groups = [];
  /** @type {number[]} */ const emptySlots = [];
  /** @type {number[]} */ const unknownSlots = [];
  let limited = false;
  for (let slot = first; slot < end; slot++) {
    try {
      const {stack,count} = inventoryStackState(snapshot.slots[slot]);
      if (!stack) { emptySlots.push(slot); continue; }
      if (stack.id.length > 200 || !/^[a-z0-9_.-]+:[a-z0-9/._-]+$/.test(stack.id)) {
        unknownSlots.push(slot);
        continue;
      }
      if (item !== undefined && stack.id !== item) continue;
      const maxStackSize = inventoryMaxStackSize(stack);
      if (count > 2147483647 || maxStackSize > 2147483647) { unknownSlots.push(slot); continue; }
      const entries = variants.get(stack.id) ?? [];
      let group = entries.find(entry => same(entry.stack,stack))?.group;
      if (!group) {
        group = groupFor(stack,maxStackSize);
        entries.push({stack,group});
        variants.set(stack.id,entries);
        groups.push(group);
      }
      // 副手也计入随身物品；只把可参与排列的普通槽作为样本。
      if (group.likeSlot === null && ordinarySlot(snapshot,slot) && count <= Math.min(99,maxStackSize) &&
          !(snapshot.layout.type === 'minecraft:shulker_box' && stack.id.endsWith('shulker_box'))) group.likeSlot = slot;
      group.count += count;
      group.stacks.push(Object.freeze({slot,count}));
    } catch (error) {
      if (error instanceof DecodeWorkBudgetError) limited = true;
      else if (!(error instanceof TypeError)) throw error;
      unknownSlots.push(slot);
    }
  }
  for (const group of groups) { Object.freeze(group.stacks); Object.freeze(group); }
  const fields = {windowRef:snapshot.windowRef ?? null,groups:Object.freeze(groups),
    emptySlots:Object.freeze(emptySlots),unknownSlots:Object.freeze(unknownSlots)};
  return unknownSlots.length ?
    Object.freeze({...fields,status:'partial',reason:limited ? 'classificationLimit' : 'itemStackUnavailable'}) :
    Object.freeze({...fields,status:'complete',reason:null});
}

/** 只读同一角色当前同步的槽位，窗口内的背包映射、工作站和光标不属于容器内容。
 * @param {import('../contracts/inventory-classification.js').ClassificationRequest} request
 * @param {import('../contracts/player-inventory.js').PlayerInventorySnapshot|null} player
 * @param {import('../contracts/inventory-window.js').WindowSnapshot|null} windows
 * @param {(snapshot:Snapshot)=>boolean} [hasUnconfirmedClick]
 * @returns {ClassificationData} */
export function classifyInventory(request,player,windows,hasUnconfirmedClick) {
  if (!player || !windows) return unavailable('inventoryUnavailable');
  const opened = windows.window;
  if (request.windowRef === undefined) {
    if (opened || player.externalWindowId !== null) return unavailable('externalWindowActive');
  } else if (!opened || request.windowRef !== opened.windowRef || player.externalWindowId !== opened.windowId ||
             opened.layout.kind === 'player') return unavailable('windowChanged');

  let snapshot;
  try { snapshot = inventoryTransactionSnapshot(player,windows); }
  catch { return unavailable('windowChanged'); }
  const {layout} = snapshot;
  if (!isStorageLayout(layout)) return unavailable('unsupportedWindow');
  if (hasUnconfirmedClick?.(snapshot)) return unavailable('inventoryBusy');
  const first = layout.kind === 'player' ? 9 : layout.kind === 'horse' ? 2 : 0;
  const end = layout.kind === 'player' ? 46 : layout.containerSlots;
  if (end - first > classificationSlotLimit) return unavailable('windowTooLarge');
  if (snapshot.lastFullSequence === null || snapshot.stateId === null || snapshot.slots.length !== layout.slotCount) {
    return unavailable('inventoryUnavailable');
  }
  return classify(snapshot,first,end,request.item === undefined ? undefined : resourceLocation(request.item));
}
