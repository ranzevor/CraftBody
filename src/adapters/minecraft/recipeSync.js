import { readDataRecord } from '../../contracts/data-record.js';
import { resourceLocation } from '../../contracts/resource-location.js';
import { createComponentDecodeBudget } from './componentDecodeBudget.js';
import { requireNetworkItemSources } from './networkItemSources.js';
import { decodeNetworkItemStack, requireNetworkItemStack } from './networkItemStack.js';
import { minecraftBuiltInRegistryCatalog } from './builtInRegistryData.js';

/** @typedef {import('./componentDecodeBudget.js').ComponentDecodeBudget} Budget */
/** @typedef {import('../../contracts/player-inventory.js').SyncedItemStack} Item */
/** @typedef {import('../../contracts/recipes.js').RecipeIngredient} RecipeIngredient */
/** @typedef {{scope:import('../../contracts/player-inventory.js').InventoryScope,isCurrent:(scope:import('../../contracts/player-inventory.js').InventoryScope)=>boolean,sequence:number}} Source */
/** @typedef {import('../../contracts/recipes.js').Recipe} Recipe */
const serializers=minecraftBuiltInRegistryCatalog.entriesByRegistry('minecraft:recipe_serializer')??[];
const serializerSet=new Set(serializers);
const craftingCategories=Object.freeze(['building','redstone','equipment','misc']);
const cookingCategories=Object.freeze(['food','blocks','misc']);

export class RecipeSyncError extends Error {
  /** @param {string} code @param {string} message */
  constructor(code,message){super(message);this.name='RecipeSyncError';this.code=code;}
}
/** @param {string} code @param {string} message @returns {never} */
function reject(code,message){throw new RecipeSyncError(code,message);}
/** @param {unknown} value @param {Budget} budget */
function array(value,budget) {
  if(!Array.isArray(value)||!Object.isFrozen(value))reject('invalidRecipeInput','配方列表需要原包的冻结数据。');
  budget.step(value.length+1);budget.reserve(value.length+1,0);return value;
}
/** @param {unknown} value @param {Budget} budget */
function integer(value,budget) {
  budget.step();if(typeof value!=='number'||!Number.isInteger(value)||value< -2147483648||value>2147483647)
    reject('invalidRecipeInput','配方整数超出signed32。');
  return value;
}
/** @param {unknown} value @param {Budget} budget */
function group(value,budget) {
  if(typeof value!=='string'||value.length>32767)reject('invalidRecipeInput','配方分组需要合法字符串。');
  budget.step(value.length+1);budget.reserve(1,value.length*3);return value;
}
/** @param {unknown} value @param {Budget} budget @param {boolean} [cooking] */
function category(value,budget,cooking=false) {
  const index=integer(value,budget),names=cooking?cookingCategories:craftingCategories;
  if(cooking&&(index<0||index>=names.length))reject('invalidRecipeCategory','烧炼配方分类序号无效。');
  return names[index]??names[0];
}

/** 每连接一个实例；完整替换声明集，配置重入清空当前配方资格。
 * @param {{sessionEpoch:number,signal:AbortSignal,isCurrent:()=>boolean,wireSources:ReturnType<typeof import('./networkItemSources.js').createNetworkItemSources>,
 * itemDefaults:import('../../contracts/item-rules.js').BuiltinItemDefaultsPort,registryEntries?:import('./networkItemStack.js').RegistryEntries}} options */
export function createRecipeSync({sessionEpoch,signal,isCurrent,wireSources,itemDefaults,registryEntries}) {
  if(!Number.isSafeInteger(sessionEpoch)||sessionEpoch<1||!(signal instanceof AbortSignal)||typeof isCurrent!=='function')
    throw new TypeError('配方状态需要连接代次、取消信号和当前资格。');
  const sources=requireNetworkItemSources(wireSources);
  let configurationEpoch=0,revision=0,disposed=false,received=false;
  /** @type {readonly Readonly<Recipe>[]} */let recipes=Object.freeze([]);
  /** @type {readonly string[]} */let unresolved=Object.freeze([]);
  /** @type {import('../../contracts/recipes.js').RecipeBudgetUsage|null} */let budgetUsage=null;
  function current() {
    if(disposed||signal.aborted||isCurrent()!==true)reject('staleRecipes','当前连接的配方状态已失效。');
  }
  /** @param {{configurationEpoch:number,initial:boolean}} event */
  function beginConfiguration(event) {
    current();
    if(event.configurationEpoch!==configurationEpoch+1||event.initial!==(configurationEpoch===0))
      reject('invalidRecipeConfiguration','配方配置代次必须连续递增。');
    configurationEpoch=event.configurationEpoch;revision++;received=false;recipes=Object.freeze([]);unresolved=Object.freeze([]);budgetUsage=null;
  }
  /** @param {import('./protocolLifecycle.js').IncomingPacket} packet @param {import('./protocolLifecycle.js').PacketStamp} stamp @param {Source} source */
  function accept(packet,stamp,source) {
    current();const generation=revision;
    if(packet.data.name!=='declare_recipes'||packet.state!=='play'||packet.direction!=='toClient'||
      stamp.configurationEpoch!==configurationEpoch||source.scope.configurationEpoch!==configurationEpoch||
      source.scope.epoch!==sessionEpoch)reject('staleRecipes','配方声明不属于当前连接与配置。');
    const input=readDataRecord(packet.data.params,['recipes']);
    sources.admit(packet,stamp,source.scope,source.sequence);
    const initial=createComponentDecodeBudget(),token=sources.beginUpdate({sequence:source.sequence,recipes:input.recipes},source.scope,source.isCurrent,initial);
    /** @type {Readonly<Recipe>[]} */const next=[];
    /** @type {string[]} */const missing=[];
    const seen=new Set();
    try {
      const declared=array(input.recipes,initial);
      for(let index=0;index<declared.length;index++) {
        const budget=sources.useRecipeBudget(token,index),raw=readDataRecord(declared[index],['name','type','data']);
        budget.step();const id=resourceLocation(raw.name),type=resourceLocation(raw.type);
        budget.reserve(3,id.length+type.length);
        if(seen.has(id))reject('duplicateRecipe','配方声明包含重复名称。');
        if(!serializerSet.has(type))reject('invalidRecipeSerializer','配方类型未注册。');
        seen.add(id);
        let incomplete=false;
        /** @param {unknown} value @param {boolean} [result] */
        function item(value,result=false) {
          sources.requireRecord(token,/** @type {object} */(value),budget);
          const record=/** @type {Readonly<Record<string,unknown>>} */(value);
          if(record.itemCount===0||record.itemId===0) {
            if(result)reject('emptyRecipeResult','配方静态产物不能为空。');
            reject('emptyRecipeIngredient','配方原料候选不能为空，网格空位使用零项列表。');
          }
          const stack=decodeNetworkItemStack(/** @type {Readonly<Record<string,unknown>>} */(value),budget,sources,token,itemDefaults,registryEntries);
          if(stack===null){incomplete=true;return null;}
          return requireNetworkItemStack(stack,record,budget,sources,token,itemDefaults,registryEntries);
        }
        /** @param {unknown} value @returns {RecipeIngredient} */
        function ingredient(value) {
          const alternatives=array(value,budget).map(value=>item(value));
          const itemIds=[...new Set(alternatives.filter(value=>value!==null).map(value=>value.id))];
          budget.reserve(3+itemIds.length,22);
          return Object.freeze({alternatives:Object.freeze(alternatives),itemIds:Object.freeze(itemIds)});
        }
        /** @type {Recipe} */let decoded;
        const header={id,type};
        if(type==='minecraft:crafting_shaped') {
          const data=readDataRecord(raw.data,['group','category','gridWidth','gridHeight','ingredients','result','showNotification']);
          const width=integer(data.gridWidth,budget),height=integer(data.gridHeight,budget);
          if(width<0||height<0)reject('invalidRecipeGrid','配方网格尺寸不能为负数。');
          const rows=array(data.ingredients,budget);
          if(rows.length!==width||rows.some(row=>!Array.isArray(row)||row.length!==height))reject('invalidRecipeGrid','配方网格与声明尺寸不一致。');
          if(typeof data.showNotification!=='boolean')reject('invalidRecipeInput','配方通知字段需要Boolean。');
          decoded={...header,kind:'shaped',group:group(data.group,budget),category:category(data.category,budget),width,height,
            ingredients:Object.freeze(rows.flatMap(row=>array(row,budget).map(ingredient))),result:/** @type {Item} */(item(data.result,true)),
            showNotification:data.showNotification};
        }else if(type==='minecraft:crafting_shapeless') {
          const data=readDataRecord(raw.data,['group','category','ingredients','result']);
          decoded={...header,kind:'shapeless',group:group(data.group,budget),category:category(data.category,budget),
            ingredients:Object.freeze(array(data.ingredients,budget).map(ingredient)),result:/** @type {Item} */(item(data.result,true))};
        }else if(['minecraft:smelting','minecraft:blasting','minecraft:smoking','minecraft:campfire_cooking'].includes(type)) {
          const data=readDataRecord(raw.data,['group','category','ingredient','result','experience','cookTime']);
          if(typeof data.experience!=='number')reject('invalidRecipeInput','配方经验需要Float。');
          decoded={...header,kind:'cooking',group:group(data.group,budget),category:category(data.category,budget,true),
            ingredients:Object.freeze([ingredient(data.ingredient)]),result:/** @type {Item} */(item(data.result,true)),
            experience:Math.fround(data.experience),cookingTime:integer(data.cookTime,budget)};
        }else if(type==='minecraft:stonecutting') {
          const data=readDataRecord(raw.data,['group','ingredient','result']);
          decoded={...header,kind:'stonecutting',group:group(data.group,budget),ingredients:Object.freeze([ingredient(data.ingredient)]),
            result:/** @type {Item} */(item(data.result,true))};
        }else if(type==='minecraft:smithing_transform'||type==='minecraft:smithing_trim') {
          const transform=type==='minecraft:smithing_transform';
          const data=readDataRecord(raw.data,transform?['template','base','addition','result']:['template','base','addition']);
          decoded={...header,kind:transform?'smithingTransform':'smithingTrim',template:ingredient(data.template),
            base:ingredient(data.base),addition:ingredient(data.addition),...(transform?{result:/** @type {Item} */(item(data.result,true))}:{})};
        }else {
          const data=readDataRecord(raw.data,['category']);
          decoded={...header,kind:'special',category:category(data.category,budget)};
        }
        budget.reserve(14,104);
        if(incomplete)missing.push(id);else next.push(Object.freeze(decoded));
        current();if(generation!==revision||stamp.isCurrent()!==true||source.isCurrent(source.scope)!==true)
          reject('staleRecipes','解码期间配方所属连接或配置发生变化。');
      }
      budgetUsage=sources.recipeBudgetUsage(token);
      current();if(generation!==revision)reject('staleRecipes','发布前配方所属配置发生变化。');
      recipes=Object.freeze(next);unresolved=Object.freeze(missing);received=true;revision++;
      return snapshot();
    } finally {sources.endUpdate(token);}
  }
  /** @returns {import('../../contracts/recipes.js').RecipeSnapshot} */
  function snapshot() {
    current();return Object.freeze({sessionEpoch,configurationEpoch,revision,received,complete:received&&unresolved.length===0,
      recipes,unresolvedRecipeIds:unresolved,budgetUsage});
  }
  function dispose() {if(disposed)return false;disposed=true;recipes=Object.freeze([]);unresolved=Object.freeze([]);budgetUsage=null;return true;}
  return Object.freeze({beginConfiguration,accept,snapshot,dispose});
}
