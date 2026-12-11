import { resourceLocation } from '../contracts/resource-location.js';
import { inventoryStackState, inventoryMaxStackSize, sameInventoryItem } from '../inventory/inventoryItem.js';
import { furnaceRecipeType } from '../rules/furnaceRules.js';

/** @typedef {import('../contracts/player-application.js').SmeltActionRequest} Request */
/** @typedef {import('../contracts/inventory-window.js').WindowState} Menu */
/** @typedef {import('../contracts/recipes.js').Recipe} Recipe */
/** @typedef {import('../contracts/inventory-transaction.js').InventoryStack} Stack */
/** @typedef {import('../rules/furnaceRules.js').FurnaceType} Type */
/** @typedef {NonNullable<ReturnType<typeof import('../rules/furnaceRules.js').furnaceFuels>>} Fuels */
/** @typedef {{item:string,stack:Stack,count:number}} Supply */
/** @typedef {{input:string,inputStack:Stack,output:Stack,recipeId:string|null,fuel:string|null,fuelStack:Stack|null,fuelCount:number,
 * inputBefore:number,outputBefore:number,outputGain:number,cookTime:number}} Plan */

/** @param {Menu} menu @param {number} slot */
export function furnaceSlot(menu,slot){return inventoryStackState(menu.slots[slot]);}
/** @param {Menu} menu @param {number} index */
export function furnaceProperty(menu,index){return menu.properties.find(entry=>entry.property===index)?.value??null;}

/** 同一目的格只能合并完整有效组件相同的栈。 @param {Menu} menu */
function supplies(menu){
  /** @type {Supply[]} */ const rows=[];
  for(const entry of menu.slots.slice(3)){
    if(entry?.kind!=='resolved')continue;
    const {stack,count}=inventoryStackState(entry);
    if(!stack)continue;
    const group=rows.find(row=>sameInventoryItem(row.stack,stack));
    if(group)group.count+=count;
    else rows.push({item:stack.id,stack,count});
  }
  return rows;
}
/** @param {Recipe} recipe @param {string} input */
function accepts(recipe,input){return recipe.ingredients?.[0]?.itemIds.includes(input)===true;}

/** 选择可实际装入的单一燃料类型。已有火焰和炉格燃料计入可用时长。
 * @param {Request} request @param {Type} type @param {Menu} menu @param {Fuels|null} fuels
 * @param {Supply[]} stock @param {Supply|null} input @param {number} units @param {number} cookTime */
function selectFuel(request,type,menu,fuels,stock,input,units,cookTime){
  const stage=request.stage??'start',specified=request.fuel?resourceLocation(request.fuel):null;
  if(stage==='load'&&!specified&&request.fuelCount===undefined)return {fuel:null,fuelCount:0,fuelStack:null};
  const burning=furnaceProperty(menu,0),progress=furnaceProperty(menu,2),old=furnaceSlot(menu,1);
  if(burning===null||progress===null)return 'furnacePropertiesUnavailable';
  const explicit=specified!==null||request.fuelCount!==undefined;
  const needed=stage==='until_output'?Math.max(1,cookTime*units-(furnaceSlot(menu,0).stack?progress:0)):1;
  // 老燃料在本 tick 处理原料前先减一，新点燃的一份从点燃 tick 起按全长加工。
  const heat=Math.max(0,burning-1);
  if(!explicit&&heat>=needed)return {fuel:null,fuelCount:0,fuelStack:null};
  if(!fuels)return 'fuelRulesUnavailable';
  const present=old.stack?fuels.duration(old.stack.id,type):0;
  const remaining=Math.max(0,needed-heat-present*old.count);
  if(!explicit&&remaining===0)return {fuel:null,fuelCount:0,fuelStack:null};
  if(specified&&fuels.duration(specified,type)===0)return 'invalidFuel';
  if(old.stack&&(!present||specified&&old.stack.id!==specified))return 'furnaceFuelOccupied';
  /** @type {{fuel:string,fuelCount:number,excess:number,fuelStack:Stack}|null} */ let best=null;
  for(const supply of stock){
    if(specified&&supply.item!==specified||old.stack&&!sameInventoryItem(old.stack,supply.stack))continue;
    const duration=fuels.duration(supply.item,type);
    if(!duration)continue;
    const count=request.fuelCount??(stage==='load'?1:Math.max(1,Math.ceil(remaining/duration)));
    const available=supply.count-(supply===input?units:0);
    const space=inventoryMaxStackSize(supply.stack)-old.count;
    if(count>available||count>space||stage==='until_output'&&count*duration<remaining)continue;
    const excess=count*duration-remaining;
    if(!best||excess<best.excess)best={fuel:supply.item,fuelCount:count,excess,fuelStack:supply.stack};
  }
  return best??'fuelUnavailable';
}

/** 装入原料期间可能消耗燃料或产出成品，按当前快照补足尚需的燃料。
 * @param {Request} request @param {Type} type @param {Menu} menu @param {Fuels|null} fuels @param {Plan} plan @param {number} units */
export function remainingFuel(request,type,menu,fuels,plan,units){
  return selectFuel(request,type,menu,fuels,supplies(menu),null,units,plan.cookTime);
}

/** @param {readonly Recipe[]} recipes @param {Type} type @param {Request} request */
export function hasSmeltingRecipe(recipes,type,request){
  const result=resourceLocation(request.item),pinned=request.recipeId?resourceLocation(request.recipeId):null;
  const input=request.input?resourceLocation(request.input):null;
  return recipes.some(row=>row.kind==='cooking'&&row.type===furnaceRecipeType(type)&&row.result?.id===result&&
    (!pinned||row.id===pinned)&&(!input||accepts(row,input)));
}

/** 同输入的候选可能由炉内既有配方缓存选中，发送顺序不能证明真实配方身份。
 * @param {readonly Recipe[]} recipes @param {Type} type @param {Request} request @param {Menu} menu @param {Fuels|null} fuels
 * @returns {Plan|string} */
export function planSmelting(recipes,type,request,menu,fuels){
  const target=resourceLocation(request.item),input=request.input?resourceLocation(request.input):null;
  const pinned=request.recipeId?resourceLocation(request.recipeId):null,units=request.itemCount??1;
  const raw=furnaceSlot(menu,0),out=furnaceSlot(menu,2),stock=supplies(menu),stage=request.stage??'start';
  const options=recipes.filter(row=>row.kind==='cooking'&&row.type===furnaceRecipeType(type));
  let reason='inputUnavailable';
  for(const supply of stock){
    if(input&&supply.item!==input||supply.count<units)continue;
    const possible=options.filter(row=>accepts(row,supply.item));
    const chosen=possible.find(row=>row.result?.id===target&&(!pinned||row.id===pinned));
    const result=chosen?.result;
    if(!chosen||!result)continue;
    if(raw.stack&&!sameInventoryItem(raw.stack,supply.stack)){reason='furnaceInputOccupied';continue;}
    if(inventoryMaxStackSize(supply.stack)-raw.count<units){reason='inputCapacity';continue;}
    if(possible.length>1&&(pinned||possible.some(row=>!row.result||row.result.count!==result.count||!sameInventoryItem(row.result,result)))){
      reason='ambiguousRecipe';continue;
    }
    // 原版空结果格复制完整配方栈，已有同组件产物时每次只加一。
    const outputGain=out.count===0?result.count+units-1:units;
    if(stage!=='load'&&(out.stack&&!sameInventoryItem(out.stack,result)||
        out.count+(stage==='until_output'?outputGain:out.count?1:result.count)>Math.min(99,inventoryMaxStackSize(result)))){
      reason='furnaceOutputBlocked';continue;
    }
    const cookTime=possible.reduce((time,row)=>Math.max(time,row.cookingTime??0),0);
    if(!Number.isSafeInteger(cookTime)||cookTime<1){reason='recipeUnavailable';continue;}
    const fuel=selectFuel(request,type,menu,fuels,stock,supply,units,cookTime);
    if(typeof fuel==='string'){reason=fuel;continue;}
    return {input:supply.item,inputStack:supply.stack,recipeId:possible.length===1?chosen.id:null,output:result,
      fuel:fuel.fuel,fuelStack:fuel.fuelStack,fuelCount:fuel.fuelCount,inputBefore:raw.count,outputBefore:out.count,outputGain,cookTime};
  }
  return reason;
}
