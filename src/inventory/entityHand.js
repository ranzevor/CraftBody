import { verifiedDamage, verifiedMeleeWear } from './eating.js';
import { wearPerHit } from '../contracts/combat.js';
import { countMatchingInventory, inventoryMaxStackSize, inventoryStackState, sameInventoryItem, sameInventoryStackState } from './inventoryItem.js';
import { pickupInventoryReady, playerSource } from './pickup.js';
import { chooseHandItem } from './sustainedItem.js';

/** @typedef {import('../contracts/inventory-transaction.js').InventoryStack} Stack */
/** @typedef {import('../contracts/inventory-transaction.js').InventoryTransactionSnapshot} Snapshot */
/** @typedef {import('../contracts/player-inventory.js').HotbarSelection} Selection */
/** @typedef {import('./sustainedItem.js').SustainedChoice} Choice */
/** @typedef {Readonly<{confirmed:boolean,invalid:boolean,worn:Stack|null,consumed:0|1|null,broken:boolean}>} HandFacts */

const shears='minecraft:shears';
const supported=new Set(['shears','saddle','wheat','bone','wheat_seeds','carrot','apple','stone','dirt','bread','torch','poppy']
  .map(name=>'minecraft:'+name));
const cosmetic=new Set(['minecraft:custom_name','minecraft:item_name','minecraft:lore','minecraft:custom_model_data',
  'minecraft:enchantment_glint_override','minecraft:hide_additional_tooltip','minecraft:hide_tooltip','minecraft:rarity']);
/** @type {WeakSet<Choice>} */const issued=new WeakSet();

/** @param {Stack} stack @param {string} type */
function component(stack,type){return stack.components.find(c=>c.type===type)?.value;}

/** 采用当前版本已解析的默认组件。只在选料时略去外观，选定后的换装和消耗仍按完整组件核对。
 * @param {Stack} stack @param {Stack} official */
function matches(stack,official){
  if(!Number.isSafeInteger(stack.count)||stack.count<1||stack.count>inventoryMaxStackSize(official))return false;
  const types=new Set(stack.components.map(c=>c.type));
  if(types.size!==stack.components.length||official.components.some(c=>!types.has(c.type)))return false;
  const tool=stack.id===shears||!!wearPerHit(stack.id);
  if(tool){
    const damage=component(stack,'minecraft:damage'),limit=component(official,'minecraft:max_damage');
    if(typeof damage!=='number'||!Number.isSafeInteger(damage)||damage<0||typeof limit!=='number'||damage>=limit)return false;
  }
  const filtered=(/** @type {Stack} */ value)=>({...value,components:value.components.filter(c=>
    !cosmetic.has(c.type)&&!(tool&&c.type==='minecraft:damage'))});
  return sameInventoryItem(filtered(stack),filtered(official));
}

/** @param {import('./sustainedItem.js').HandInput} input @param {Snapshot} before
 * @param {Selection} selection @param {Stack|null} official */
export function chooseEntityItem(input,before,selection,official){
  if(!supported.has(input.item)||!official||official.id!==input.item||official.count!==1)
    return {ok:/** @type {const} */(false),reason:'unsupportedItem'};
  const result=chooseHandItem(input,before,selection,stack=>matches(stack,official));
  if(result.ok)issued.add(result.choice);
  return result;
}

/** 近战只能用主手。物品选择仍按完整默认组件检查，逐击核对实际磨损。
 * @param {import('./sustainedItem.js').HandInput} input @param {Snapshot} before
 * @param {Selection} selection @param {Stack|null} official */
export function chooseMeleeItem(input,before,selection,official){
  if(!wearPerHit(input.item)||input.hand==='off'||!official||official.id!==input.item||official.count!==1)
    return {ok:/** @type {const} */(false),reason:'unsupportedItem'};
  const result=chooseHandItem({...input,hand:'main'},before,selection,stack=>matches(stack,official));
  if(result.ok)issued.add(result.choice);
  return result;
}

/** @param {Snapshot} state @param {number} index */
const at=(state,index)=>inventoryStackState(state.slots[index]);

/** 手槽与背包分包更新。收齐其他实体回执前继续核对，防止把跨槽转移误作消耗。
 * @param {Choice} choice @param {Snapshot} before */
export function createEntityHand(choice,before){
  const {before:original,stack,slot,from,spare,hand,selection}=choice;
  const watched=new Set([slot,from,spare]);
  if(hand==='main'&&selection.selected!==null)watched.add(36+selection.selected);
  /** @type {HandFacts} */let facts=Object.freeze({confirmed:false,invalid:false,worn:null,consumed:null,broken:false});
  let latest=before,total=0;
  function invalidate(){
    facts=Object.freeze({confirmed:false,invalid:true,worn:null,consumed:null,broken:false});
    return false;
  }
  /** @param {Snapshot} base @param {Snapshot} state @param {boolean} preparing */
  function unchanged(base,state,preparing){
    for(let i=0;i<46;i++){
      if(!preparing&&i===slot)continue;
      const origin=preparing?(i===slot?from:i===from?spare??slot:i===spare?slot:i):i;
      if(origin!==i&&(!playerSource(state,i)||(state.slots[i]?.source.sequence??0)<=base.lastSequence))return false;
      if(origin===i&&base.slots[i]===state.slots[i])continue;
      const prior=at(base,origin),next=at(state,i);
      if((watched.has(i)||sameInventoryItem(stack,prior.stack)||sameInventoryItem(stack,next.stack))&&
         !sameInventoryStackState(prior,next))return false;
    }
    return true;
  }
  try{
    if(!issued.has(choice)||!pickupInventoryReady(before,original)||!playerSource(before,slot)||
       !unchanged(original,before,true))invalidate();
    else total=countMatchingInventory(before,stack);
  }catch{invalidate();}

  /** @param {Snapshot} state @param {boolean} writing */
  function check(state,writing){
    if(facts.invalid||writing&&facts.confirmed)return false;
    try{
      const held=state.slots[slot];
      if(!pickupInventoryReady(state,latest)||!held||!playerSource(state,slot)||
         writing&&(held!==before.slots[slot]||state.cursor!==before.cursor)||
         held!==latest.slots[slot]&&held.source.sequence<=latest.lastSequence||
         !unchanged(before,state,false))return invalidate();
      const next=at(state,slot);
      if(facts.worn&&countMatchingInventory(state,facts.worn)!==countMatchingInventory(before,facts.worn)+1)
        return invalidate();
      if(!sameInventoryStackState(at(latest,slot),next)){
        if(writing||facts.confirmed||held.source.sequence<=before.lastSequence||
           countMatchingInventory(state,stack)!==total-1)return invalidate();
        const cost=wearPerHit(stack.id);
        if(stack.id===shears||cost){
          const damage=component(stack,'minecraft:damage'),limit=component(stack,'minecraft:max_damage');
          const broken=!next.stack&&typeof damage==='number'&&typeof limit==='number'&&damage+(cost||1)>=limit;
          if(!broken&&(!next.stack||!(cost?verifiedMeleeWear(stack,next.stack,1):verifiedDamage(stack,next.stack))||
            countMatchingInventory(state,next.stack)!==countMatchingInventory(before,next.stack)+1))return invalidate();
          facts=Object.freeze({confirmed:true,invalid:false,worn:next.stack,consumed:broken?1:0,broken});
        }else{
          if(next.count!==stack.count-1||next.stack&&!sameInventoryItem(stack,next.stack))return invalidate();
          facts=Object.freeze({confirmed:true,invalid:false,worn:null,consumed:1,broken:false});
        }
      }
      latest=state;
      return true;
    }catch{return invalidate();}
  }
  return Object.freeze({valid:(/** @type {Snapshot} */ state)=>check(state,true),
    observe:(/** @type {Snapshot} */ state)=>{check(state,false);},status:()=>facts});
}
