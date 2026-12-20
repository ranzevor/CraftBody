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

/** 玩家存储槽 9 至 44 以及副手。同名不同有效组件不互相抵消。
 * @param {Pick<import('../contracts/player-inventory.js').PlayerInventorySnapshot,'slots'>} inventory @param {Stack} stack */
export function countMatchingInventory(inventory,stack){
  let total=0;
  for(let index=9;index<=45;index++){
    const item=inventoryStackState(inventory.slots[index]);
    if(sameInventoryItem(item.stack,stack))total+=item.count;
  }
  return total;
}

/** 原型和玩家精确条件允许省略原版默认字段。只在对应组件里按 1.21.1 的字段类型解释，
 * 保留原型的十进制值和实际网络值，不修改底层物品及其来源。
 * @typedef {'food'|'effects'|'chance'|'effect'} FoodField */
const foodDefaults=Object.freeze({can_always_eat:false,eat_seconds:Math.fround(1.6),using_converts_to:null,effects:Object.freeze([])});
const effectDefaults=Object.freeze({amplifier:0,duration:0,ambient:false,show_particles:true,hidden_effect:null});
/** @param {any} value @param {FoodField} kind @param {ReturnType<typeof createDecodeWorkBudget>} budget */
function foodFields(value,kind,budget){
  if(kind==='effects'||Array.isArray(value))return value;
  const keys=Reflect.ownKeys(value);
  budget.step(keys.length+1);
  /** @type {Record<PropertyKey,any>} */ const fields=Object.assign(Object.create(null),
    kind==='food'?foodDefaults:kind==='chance'?{probability:1}:effectDefaults);
  for(const key of keys){
    const property=Object.getOwnPropertyDescriptor(value,key);
    if(!property||!Object.hasOwn(property,'value'))throw new TypeError('食物组件字段不是数据值。');
    let field=property.value;
    if(typeof field==='number'&&(kind==='food'&&(key==='saturation'||key==='eat_seconds')||kind==='chance'&&key==='probability')){
      const encoded=Math.fround(field);
      if(Number.isFinite(encoded))field=encoded;
    }
    fields[key]=field;
  }
  if(kind==='effect'&&!Object.hasOwn(fields,'show_icon'))fields.show_icon=fields.show_particles;
  return fields;
}

/** 完整有效组件按类型比较，差量记录不参与物品等价判定。
 * @param {Stack|null} left @param {Stack|null} right */
export function sameInventoryItem(left, right) {
  if (left === right) return true;
  if (left === null || right === null || left.id !== right.id) return false;
  const budget = createDecodeWorkBudget();
  /** @type {[any,any,FoodField?][]} */ const pending = [];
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
      } else pending.push([entry.value, other,entry.type==='minecraft:food'?'food':undefined]);
    }
    return true;
  }
  if (!components(left.components, right.components)) return false;
  while (pending.length) {
    budget.step();
    let [first, second,kind] = /** @type {[any,any,FoodField?]} */ (pending.pop());
    if (Object.is(first, second)) continue;
    if (!first || !second || typeof first !== 'object' || typeof second !== 'object' || types.isProxy(first) || types.isProxy(second)) return false;
    if(kind){
      first=foodFields(first,kind,budget);
      second=foodFields(second,kind,budget);
    }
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
      const child=kind==='food'&&key==='effects'?'effects':kind==='effects'&&firstArray&&key!=='length'?'chance':
        kind==='chance'&&key==='effect'||kind==='effect'&&key==='hidden_effect'?'effect':undefined;
      pending.push([a.value, b.value,child]);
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
