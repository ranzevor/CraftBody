import { Buffer } from 'node:buffer';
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

/** 固定默认组件按当前预算物化为与网络和NBT入口一致的领域形状。
 * @param {string} type @param {any} value @param {unknown} sharedBudget @returns {any} */
export function materializeItemDefaultComponent(type,value,sharedBudget) {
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
    case 'minecraft:tool':
      budget.reserve(4,41);return Object.freeze({rules:copy(value.rules,budget),
        default_mining_speed:value.default_mining_speed??1,damage_per_block:value.damage_per_block??1});
    case 'minecraft:potion_contents':
      budget.reserve(5,33);return Object.freeze({potion:null,custom_color:null,custom_effects:Object.freeze([])});
    case 'minecraft:fireworks':
      budget.reserve(3,25);return Object.freeze({flight_duration:value.flight_duration??0,explosions:Object.freeze([])});
    case 'minecraft:jukebox_playable':
      budget.reserve(5,35);return Object.freeze({song:Object.freeze({kind:'key',id:copy(value.song,budget)}),showInTooltip:value.show_in_tooltip??true});
    default:return copy(value,budget);
  }
}
