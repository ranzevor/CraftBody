import { resourceLocation } from '../contracts/resource-location.js';
import { inventoryStackState, sameInventoryItem } from './inventoryItem.js';

/** @typedef {import('../contracts/inventory-transaction.js').InventoryTransactionSnapshot} Snapshot */
/** @typedef {import('../contracts/inventory-transaction.js').InventoryStack} Stack */
/** @typedef {import('../contracts/craft-materials.js').CraftMaterials} Materials */
/** @typedef {import('../contracts/recipes.js').Recipe} Recipe */
/** @typedef {import('../contracts/recipes.js').RecipeIngredient & {sample?:Stack}} BoundIngredient */
/** @typedef {ReadonlyMap<number,Stack>} Samples */

/** 按工作站输入区长度换算玩家槽号，不接受成品、工作站输入或无来源的样本。
 * @param {Snapshot} state @param {number} slot */
function sampleAt(state,slot){
  if(!Number.isInteger(slot)||slot<9||slot>44||state.stateId===null||state.lastFullSequence===null)return null;
  const index=state.layout.kind==='player'?slot:state.layout.type==='minecraft:crafting'&&
    state.layout.playerSlotOffset===10?slot+1:state.layout.type==='minecraft:stonecutter'&&state.layout.playerSlotOffset===2?slot-7:-1;
  const cell=state.slots[index];
  const source=cell?.source;
  if(!cell||cell.kind!=='resolved'||!source||source.slot!==index||
     !Number.isSafeInteger(source.sequence)||source.sequence<state.lastFullSequence||source.sequence>state.lastSequence||
     !(source.kind==='windowItems'&&source.windowId===state.windowId&&source.sequence===state.lastFullSequence||
       source.kind==='setSlot'&&(source.windowId===state.windowId||state.windowId===0&&source.windowId===-2)))return null;
  return inventoryStackState(cell).stack;
}

/** @param {Materials} materials @param {Snapshot} state @returns {Samples|null} */
export function captureCraftSamples(materials,state){
  const result=new Map();
  for(const {likeSlot,item} of Object.values(materials)){
    if(likeSlot===undefined)continue;
    const stack=sampleAt(state,likeSlot);
    if(!stack||item!==undefined&&stack.id!==resourceLocation(item))return null;
    result.set(likeSlot,stack);
  }
  return result;
}

/** 在开始加工时复核原样本。后续批次只保留物品身份，不要求已经消耗的格子始终有货。
 * @param {Snapshot} state @param {Samples} samples */
export function craftSamplesCurrent(state,samples){
  for(const [slot,original] of samples)if(!sameInventoryItem(original,sampleAt(state,slot)))return false;
  return true;
}

/** 先把限定绑定到声明顺序的配方原料，再由排布器决定网格位置或镜像。不改动服务器原配方。
 * @param {Recipe} recipe @param {Materials|undefined} materials @param {Samples} [samples] @returns {Recipe|null} */
export function filterCraftRecipe(recipe,materials,samples){
  if(!materials)return recipe;
  if(!recipe.ingredients)return null;
  /** @type {BoundIngredient[]} */const ingredients=[...recipe.ingredients];
  for(const [key,rule] of Object.entries(materials)){
    const ingredient=ingredients[Number(key)];
    if(!ingredient?.itemIds.length)return null;
    const sample=rule.likeSlot===undefined?undefined:samples?.get(rule.likeSlot);
    if(rule.likeSlot!==undefined&&!sample)return null;
    const id=rule.item===undefined?sample?.id:resourceLocation(rule.item);
    if(!id||!ingredient.itemIds.includes(id)||sample&&sample.id!==id)return null;
    ingredients[Number(key)]={...ingredient,itemIds:[id],sample};
  }
  return {...recipe,ingredients};
}
