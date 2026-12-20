import { isBuildingItem } from '../contracts/build.js';
import { treatmentForItem } from '../contracts/treatment.js';
import { sameInventoryItem } from './inventoryItem.js';

/** @typedef {import('../contracts/inventory-transaction.js').InventoryStack} Stack */
/** @typedef {import('../contracts/treatment.js').Treatment} Treatment */
/** @typedef {Readonly<{consumedCount:number|null,durabilityUsed:number|null,broken:boolean|null}>} TreatmentCost */

/** 只认实际物品的有效组件，不能用原型最大耐久补齐手中缺失的状态。
 * @param {Stack|null} stack @param {boolean} [dig] @param {boolean} [place] */
function profile(stack,dig=false,place=false){
  if(!stack||!Array.isArray(stack.components)||!Number.isInteger(stack.count)||stack.count<1)return null;
  const operation=place?(isBuildingItem(stack.id)||stack.id==='minecraft:torch'?'place':null):dig&&stack.components.some(c=>c.type==='minecraft:tool')?'dig':treatmentForItem(stack.id);
  if(!operation)return null;
  /** @type {Map<string,unknown>} */const map=new Map();
  for(const entry of stack.components){
    if(!entry||typeof entry.type!=='string'||map.has(entry.type))return null;
    map.set(entry.type,entry.value);
  }
  const capacity=map.get('minecraft:max_stack_size');
  if(typeof capacity!=='number'||!Number.isInteger(capacity)||
    capacity>99||capacity<stack.count)return null;
  if(operation==='place'&&['minecraft:block_state','minecraft:block_entity_data','minecraft:max_damage','minecraft:food'].some(k=>map.has(k)))return null;
  if(operation==='insert'&&(capacity!==64||stack.patch?.length||
    ['minecraft:food','minecraft:tool','minecraft:damage','minecraft:max_damage'].some(k=>map.has(k))))return null;
  if(operation==='fertilize'||operation==='insert'||operation==='place')return {operation,damage:null,maximum:null,unbreakable:false};
  const damage=map.get('minecraft:damage'),maximum=map.get('minecraft:max_damage');
  if(capacity!==1||typeof maximum!=='number'||!Number.isInteger(maximum)||maximum<1||maximum>2147483647||
    typeof damage!=='number'||!Number.isInteger(damage)||damage<0||damage>=maximum)return null;
  const unbreakable=map.has('minecraft:unbreakable'),flag=map.get('minecraft:unbreakable');
  if(unbreakable&&(!flag||typeof flag!=='object'||typeof Reflect.get(flag,'showInTooltip')!=='boolean'))return null;
  return {operation,damage,maximum,unbreakable};
}

/** @param {Treatment|'dig'|'place'} operation @param {readonly (Stack|null)[]} stacks @param {string} [item] */
export function chooseTreatmentItem(operation,stacks,item){
  if(item!==undefined&&typeof item!=='string')return null;
  const exact=item===undefined?null:item.includes(':')?item:'minecraft:'+item;
  const index=stacks.findIndex(stack=>(exact===null||stack?.id===exact)&&profile(stack,operation==='dig',operation==='place')?.operation===operation);
  return index<0?null:index;
}

/** @param {Stack} stack */
function exceptDamage(stack){
  return {...stack,components:stack.components.filter(c=>c.type!=='minecraft:damage')};
}

/** 空槽必须已确认；发送归属和全背包净变化由持有事务的调用方另行核实。
 * @param {Stack|null} before @param {Stack|null} after @param {boolean} [dig] @param {boolean} [place] @returns {TreatmentCost} */
export function treatmentCost(before,after,dig=false,place=false){
  const unknown={consumedCount:null,durabilityUsed:null,broken:null};
  if(!before||after===undefined)return unknown;
  const start=profile(before,dig,place);
  if(!start)return unknown;
  if(start.operation==='fertilize'||start.operation==='insert'||start.operation==='place'){
    if(after&&(!profile(after,false,place)||!sameInventoryItem(before,after)))return unknown;
    const used=before.count-(after?.count??0);
    return used===0||used===1?{...unknown,consumedCount:used}:unknown;
  }
  if(start.damage===null||start.maximum===null)return unknown;
  if(!after)return !start.unbreakable&&start.damage+1===start.maximum?
    {consumedCount:1,durabilityUsed:1,broken:true}:unknown;
  const end=profile(after,dig);
  if(end?.damage==null||!sameInventoryItem(exceptDamage(before),exceptDamage(after)))return unknown;
  const used=end.damage-start.damage;
  if(used!==0&&(used!==1||start.unbreakable))return unknown;
  return {consumedCount:0,durabilityUsed:used,broken:false};
}
