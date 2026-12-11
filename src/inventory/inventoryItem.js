import { types } from 'node:util';
import { createDecodeWorkBudget } from '../contracts/decode-work-budget.js';

/** @typedef {import('../contracts/inventory-transaction.js').InventoryStack} Stack */
/** @typedef {import('../contracts/inventory-transaction.js').InventoryStackState} StackState */
/** @typedef {import('../contracts/player-inventory.js').InventorySlot} Slot */

/** @param {Slot|null|undefined} slot @returns {StackState} */
export function inventoryStackState(slot) {
  if (slot?.kind === 'empty') return Object.freeze({ stack: null, count: 0 });
  if (slot?.kind !== 'resolved') throw new TypeError('槽位物品尚未同步。');
  const stack = /** @type {Stack} */ (slot.value);
  if (!stack || typeof stack.id !== 'string' || !Number.isInteger(stack.count) || stack.count < 1 || !Array.isArray(stack.components)) {
    throw new TypeError('槽位需要完整物品与数量。');
  }
  return Object.freeze({ stack, count: stack.count });
}

/** 完整有效组件按类型比较，差量记录不参与物品等价判定。
 * @param {Stack|null} left @param {Stack|null} right */
export function sameInventoryItem(left, right) {
  if (left === right) return true;
  if (left === null || right === null || left.id !== right.id) return false;
  const budget = createDecodeWorkBudget();
  /** @type {[any,any][]} */ const pending = [];
  /** @param {readonly Readonly<{type:string,value:unknown}>[]} first @param {readonly Readonly<{type:string,value:unknown}>[]} second */
  function components(first, second) {
    budget.step(first.length + second.length + 1);
    if (first.length !== second.length) return false;
    const indexed = new Map(second.map(entry => [entry.type, entry.value]));
    if (indexed.size !== second.length || new Set(first.map(entry => entry.type)).size !== first.length) return false;
    for (const entry of first) {
      if (!indexed.has(entry.type)) return false;
      const other = indexed.get(entry.type);
      if (entry.type === 'minecraft:enchantments' || entry.type === 'minecraft:stored_enchantments') {
        const value = /** @type {{showInTooltip:boolean,levels:readonly {id:string,level:number}[]}} */ (entry.value);
        const expected = /** @type {typeof value} */ (other);
        if (value.showInTooltip !== expected.showInTooltip || value.levels.length !== expected.levels.length) return false;
        const levels = new Map(expected.levels.map(level => [level.id, level.level]));
        if (value.levels.some(level => levels.get(level.id) !== level.level)) return false;
      } else pending.push([entry.value, other]);
    }
    return true;
  }
  if (!components(left.components, right.components)) return false;
  while (pending.length) {
    budget.step();
    const [first, second] = /** @type {[any,any]} */ (pending.pop());
    if (Object.is(first, second)) continue;
    if (!first || !second || typeof first !== 'object' || typeof second !== 'object' || types.isProxy(first) || types.isProxy(second)) return false;
    if (typeof first.id === 'string' && typeof first.count === 'number' && Array.isArray(first.components) && Array.isArray(first.patch) &&
        typeof second.id === 'string' && typeof second.count === 'number' && Array.isArray(second.components) && Array.isArray(second.patch)) {
      if (first.id !== second.id || first.count !== second.count || !components(first.components, second.components)) return false;
      continue;
    }
    const firstArray = Array.isArray(first), secondArray = Array.isArray(second);
    if (firstArray !== secondArray || firstArray && first.length !== second.length) return false;
    const keys = Reflect.ownKeys(first), otherKeys = Reflect.ownKeys(second);
    budget.step(keys.length + otherKeys.length);
    if (keys.length !== otherKeys.length) return false;
    for (const key of keys) {
      const a = Object.getOwnPropertyDescriptor(first, key), b = Object.getOwnPropertyDescriptor(second, key);
      if (!a || !b || !Object.hasOwn(a, 'value') || !Object.hasOwn(b, 'value')) return false;
      pending.push([a.value, b.value]);
    }
  }
  return true;
}

/** @param {StackState} left @param {StackState} right */
export function sameInventoryStackState(left, right) {
  return left.count === right.count && sameInventoryItem(left.stack, right.stack);
}

/** @param {Stack} stack */
export function inventoryMaxStackSize(stack) {
  const maximum = stack.components.find(component => component.type === 'minecraft:max_stack_size')?.value ?? 1;
  if (typeof maximum !== 'number' || !Number.isInteger(maximum) || maximum < 1) throw new TypeError('物品缺少有效堆叠上限。');
  return maximum;
}
