import { equipmentIndex } from './equipment.js';
import { inventoryMaxStackSize, inventoryStackState, sameInventoryItem } from './inventoryItem.js';

/** @typedef {import('../contracts/sustain.js').SustainRequest} Request */
/** @typedef {import('../contracts/inventory-transaction.js').InventoryTransactionSnapshot} Snapshot */
/** @typedef {import('../contracts/inventory-transaction.js').InventoryStack} Stack */
/** @typedef {import('../contracts/player-inventory.js').HotbarSelection} Selection */
/** @typedef {{item:string,hand?:'main'|'off',from?:number,currentHand?:boolean}} HandInput */
/** @typedef {Pick<import('./eating.js').FoodChoice,'stack'|'hand'|'from'|'slot'|'spare'|'before'|'selection'>} SustainedChoice */

const hotbar=Array.from({length:9},(_,i)=>36+i);
const bag=Array.from({length:27},(_,i)=>9+i);
const appearance=new Set(['minecraft:rarity','minecraft:repair_cost','minecraft:lore','minecraft:item_name',
  'minecraft:custom_name','minecraft:custom_model_data','minecraft:enchantment_glint_override',
  'minecraft:hide_additional_tooltip','minecraft:hide_tooltip']);

/** 核对已应用差量后的有效组件。保留外观，拒绝带额外食用、工具或装备行为的物品。
 * @param {Stack} stack @param {1|16} maximum */
function ordinary(stack,maximum){
  if(!Number.isSafeInteger(stack.count)||stack.count<1||stack.count>maximum)return false;
  const shield=stack.id==='minecraft:shield',durability=shield?336:stack.id==='minecraft:fishing_rod'?64:0;
  const seen=new Set();
  let wear=-1,capacity=0;
  for(const {type,value} of stack.components){
    if(seen.has(type))return false;
    seen.add(type);
    if(type==='minecraft:max_stack_size'){
      if(value!==maximum)return false;
    }else if(durability&&type==='minecraft:damage'){
      if(typeof value!=='number'||!Number.isSafeInteger(value))return false;
      wear=value;
    }else if(durability&&type==='minecraft:max_damage'){
      if(value!==durability)return false;
      capacity=durability;
    }else if(shield&&(type==='minecraft:banner_patterns'||type==='minecraft:base_color')){
      continue;
    }else if(type==='minecraft:enchantments'||type==='minecraft:attribute_modifiers'){
      const list=value&&typeof value==='object'&&Reflect.get(value,type==='minecraft:enchantments'?'levels':'modifiers');
      if(!Array.isArray(list)||list.length)return false;
    }else if(!appearance.has(type))return false;
  }
  return seen.has('minecraft:max_stack_size')&&(!durability||wear>=0&&wear<capacity);
}

/** @param {Stack|null} stack */
function movable(stack){
  return !stack||stack.id!=='minecraft:bundle'&&stack.count<=Math.min(99,inventoryMaxStackSize(stack));
}

/** 只选取来源及临时手位，切换和归还统一由 prepareHand 使用同一份快照执行。
 * @param {Request} input @param {Snapshot} before @param {Selection} selection
 * @returns {{ok:true,choice:SustainedChoice}|{ok:false,reason:string}} */
export function chooseSustainedItem(input,before,selection){
  if(input.item!=='minecraft:spyglass'&&input.item!=='minecraft:shield')return {ok:false,reason:'unsupportedItem'};
  return chooseOrdinaryItem(input,before,selection,1);
}

/** @param {HandInput} input
 * @param {Snapshot} before @param {Selection} selection @param {1|16} maximum
 * @returns {{ok:true,choice:SustainedChoice}|{ok:false,reason:string}} */
export function chooseOrdinaryItem(input,before,selection,maximum){
  if(!(maximum===1&&(input.item==='minecraft:spyglass'||input.item==='minecraft:shield'||input.item==='minecraft:fishing_rod')||maximum===16&&input.item==='minecraft:ender_pearl'))
    return {ok:false,reason:'unsupportedItem'};
  return chooseHandItem(input,before,selection,stack=>ordinary(stack,maximum));
}

/** 由各物品动作核对有效组件，来源、手位和暂存格共用同一套选择规则。
 * @param {HandInput} input @param {Snapshot} before @param {Selection} selection
 * @param {(stack:Stack)=>boolean} accepts @returns {{ok:true,choice:SustainedChoice}|{ok:false,reason:string}} */
export function chooseHandItem(input,before,selection,accepts){
  if(input.from!==undefined&&(input.currentHand||!Number.isInteger(input.from)||input.from<9||input.from>45))
    return {ok:false,reason:'invalidSlots'};
  if(before.windowId!==0||before.windowRef!=null||before.layout.kind!=='player')return {ok:false,reason:'externalWindowActive'};
  if(before.stateId===null||before.lastFullSequence===null||before.slots.length!==46)return {ok:false,reason:'inventoryUnavailable'};
  if(selection.scope!==before.scope)return {ok:false,reason:'selectionUnknown'};
  const main=selection.source==='uncertain'||input.currentHand&&selection.source==='initial'||selection.selected===null||!Number.isInteger(selection.selected)||
    selection.selected<0||selection.selected>8?null:equipmentIndex('main',selection.selected);
  if(main===null&&input.hand==='main')return {ok:false,reason:'selectionUnknown'};
  try{
    if(inventoryStackState(before.cursor).count)return {ok:false,reason:'cursorOccupied'};
    const items=Array.from({length:37},(_,i)=>inventoryStackState(before.slots[9+i]).stack);
    const at=(/** @type {number} */ slot)=>items[slot-9];
    const current=main===null?[45]:[main,45];
    const sources=input.from!==undefined?[input.from]:input.currentHand?current:
      new Set(input.hand==='off'?[45,...bag,...hotbar]:[...current,...hotbar,...bag]);
    /** @type {SustainedChoice|null} */let best=null;
    let cost=Infinity,reason=main===null&&input.currentHand&&!input.hand?'selectionUnknown':'itemNotFound';
    for(const from of sources){
      if(input.currentHand&&input.hand&&from!==(input.hand==='main'?main:45))continue;
      const stack=at(from);
      if(!stack||stack.id!==input.item)continue;
      if(!accepts(stack)){
        if(reason==='itemNotFound')reason='unsupportedItem';
        continue;
      }
      /** @param {number[]} indices */
      const staging=indices=>indices.find(i=>!at(i))??indices.find(i=>movable(at(i))&&!sameInventoryItem(at(i),stack))??null;
      /** @type {SustainedChoice['hand'][]} */
      const hands=input.hand?[input.hand]:from===45||main===null?['off']:['main','off'];
      for(const hand of hands){
        let slot=hand==='off'?45:hotbar.includes(from)?from:main;
        if(slot===null||input.currentHand&&slot!==from)continue;
        reason='noEquipmentStorage';
        if(hand==='main'&&slot!==from&&(!movable(at(slot))||sameInventoryItem(at(slot),stack)))
          slot=staging(hotbar)??slot;
        const held=at(slot);
        if(!movable(held))continue;
        let spare=null;
        if(slot!==from&&sameInventoryItem(held,stack)){
          // 同组件的另一件不能替代精确来源。主手装入快捷栏物品只会切槽，不能用它暂存原物。
          spare=staging(hand==='main'?bag:[...bag,...hotbar]);
          if(spare===null)continue;
        }
        // 已在手中、切快捷栏、移入空手、交换占用物，依次增加所需操作。
        const effort=(slot===from?0:held?3:2)+Number(hand==='main'&&slot!==main)+(spare===null?0:4);
        if(effort>=cost)continue;
        best=Object.freeze({stack,hand,from,slot,spare,before,selection});
        if(!effort)return {ok:true,choice:best};
        cost=effort;
      }
    }
    return best?{ok:true,choice:best}:{ok:false,reason};
  }catch{return {ok:false,reason:'itemStackUnavailable'};}
}
