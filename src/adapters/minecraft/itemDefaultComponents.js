import { Buffer } from 'node:buffer';
import { minecraftBuiltInRegistryCatalog } from './builtInRegistryData.js';
import { requireComponentDecodeBudget } from './componentDecodeBudget.js';

/** @typedef {import('./componentDecodeBudget.js').ComponentDecodeBudget} Budget */

/** @param {any} value @param {Budget} budget @returns {any} */
function copy(value,budget) {
  budget.step();budget.reserve(1,typeof value==='string'?Buffer.byteLength(value,'utf8'):0);
  if(value===null||typeof value!=='object')return value;
  const result=Array.isArray(value)?[]:{};
  for(const key of Object.keys(value)){
    budget.step();budget.reserve(0,Buffer.byteLength(key,'utf8'));
    Object.defineProperty(result,key,{value:copy(value[key],budget),enumerable:true});
  }
  return Object.freeze(result);
}

/** @typedef {import('../../contracts/item-rules.js').BuiltinItemDefaultsPort} Defaults */
const itemIds=minecraftBuiltInRegistryCatalog.entriesByRegistry('minecraft:item')??[];

/** 原型中的转换物只写物品名。与网络和 NBT 一样，按一件、无差量的完整物品比较。
 * @param {string} id @param {Defaults|undefined} defaults @param {Budget} budget */
function conversionItem(id,defaults,budget){
  const index=itemIds.indexOf(id);
  const source=index<0?null:defaults?.read(index);
  if(!source||source.id!==id||source.networkId!==index)throw new TypeError('食物转换物缺少对应的默认组件。');
  const entries=Object.entries(source.components);
  budget.step(entries.length+1);
  budget.reserve(5+entries.length,24+Buffer.byteLength(id,'utf8'));
  const components=entries.map(([type,raw])=>{
    budget.reserve(4,9+Buffer.byteLength(type,'utf8'));
    // 1.21.1 的默认转换物自身不再发生转换。
    return Object.freeze({type,value:materializeItemDefaultComponent(type,raw,budget)});
  });
  return Object.freeze({id,count:1,components:Object.freeze(components),patch:Object.freeze([])});
}

/** 固定默认组件按当前预算物化为与网络和NBT入口一致的领域形状。
 * @param {string} type @param {any} value @param {unknown} sharedBudget @param {Defaults} [defaults] @returns {any} */
export function materializeItemDefaultComponent(type,value,sharedBudget,defaults) {
  const budget=requireComponentDecodeBudget(sharedBudget);
  switch(type){
    case 'minecraft:lore':
      budget.reserve(3,16);return Object.freeze({lines:Object.freeze([]),styledLines:Object.freeze([])});
    case 'minecraft:enchantments':case 'minecraft:stored_enchantments':
      budget.reserve(3,19);return Object.freeze({levels:Object.freeze([]),showInTooltip:true});
    case 'minecraft:attribute_modifiers':
      budget.reserve(2,22);return Object.freeze({modifiers:copy(value.modifiers,budget),showInTooltip:true});
    case 'minecraft:charged_projectiles':case 'minecraft:bundle_contents':case 'minecraft:container':
      budget.reserve(2,5);return Object.freeze({items:Object.freeze([])});
    case 'minecraft:writable_book_content':
      budget.reserve(2,5);return Object.freeze({pages:Object.freeze([])});
    case 'minecraft:bucket_entity_data':
      budget.reserve(3,17);return Object.freeze({type:'compound',value:Object.freeze({})});
    case 'minecraft:food':{
      if(!value.using_converts_to)return copy(value,budget);
      const {using_converts_to:converted,...fields}=value;
      budget.reserve(2,17);
      return Object.freeze({...copy(fields,budget),using_converts_to:conversionItem(converted.id,defaults,budget)});
    }
    case 'minecraft:tool':{
      budget.step(value.rules.length);
      budget.reserve(4,41);
      const rules=value.rules.map((/** @type {any} */ rule)=>typeof rule.blocks==='string'&&!rule.blocks.startsWith('#')?
        {...rule,blocks:[rule.blocks]}:rule);
      return Object.freeze({rules:copy(rules,budget),default_mining_speed:value.default_mining_speed??1,
        damage_per_block:value.damage_per_block??1});
    }
    case 'minecraft:potion_contents':
      budget.reserve(5,33);return Object.freeze({potion:null,custom_color:null,custom_effects:Object.freeze([])});
    case 'minecraft:fireworks':
      budget.reserve(3,25);return Object.freeze({flight_duration:value.flight_duration??0,explosions:Object.freeze([])});
    case 'minecraft:jukebox_playable':
      budget.reserve(5,35);return Object.freeze({song:Object.freeze({kind:'key',id:copy(value.song,budget)}),showInTooltip:value.show_in_tooltip??true});
    default:return copy(value,budget);
  }
}
