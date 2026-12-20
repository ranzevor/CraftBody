import { parseBlockState } from './block-work.js';
import { recipeStations } from './recipe-query.js';

/** @typedef {import('./block-observation.js').BlockObservation} Observation */
export const visibleStations=Object.freeze([...recipeStations,'brewing_stand','crafter','anvil','grindstone',
  'loom','beacon','cartography_table','enchanting_table']);
/** @typedef {Readonly<{observation:Observation,workstation:string|null,lit:boolean|null,
 * bottleCount:number|null,crafting:boolean|null,triggered:boolean|null}>} VisibleStation */

const empty={workstation:null,lit:null,bottleCount:null,crafting:null,triggered:null};
const direction=['north','south','west','east'];
const bit=['true','false'];
const furnace={facing:direction,lit:bit};
const horizontal={facing:direction};
/** @type {Readonly<Record<string,Readonly<Record<string,readonly string[]>>>>} */
const fields={
  crafting_table:{},smithing_table:{},beacon:{},cartography_table:{},enchanting_table:{},
  furnace,smoker:furnace,blast_furnace:furnace,stonecutter:horizontal,anvil:horizontal,loom:horizontal,
  campfire:{...furnace,signal_fire:bit,waterlogged:bit},
  grindstone:{...horizontal,face:['floor','wall','ceiling']},
  brewing_stand:{has_bottle_0:bit,has_bottle_1:bit,has_bottle_2:bit},
  crafter:{triggered:bit,crafting:bit,orientation:direction.flatMap(side=>['up_'+side,'down_'+side,side+'_up'])}
};

/** 工作站类别与动态外观只取同一次可见方块观察。炉火不代表加工进度，瓶位也不表明瓶内物品。
 * @param {Observation} observation @returns {VisibleStation} */
export function stationObservation(observation){
  if(observation.reason!==null)return {observation,...empty};
  const state=parseBlockState(observation.block);
  if(!state||!observation.coverage.complete)throw new TypeError('工作站所在方块状态不完整。');
  const name=state.name.replace(/^minecraft:/,'');
  const workstation=name==='soul_campfire'?'campfire':['chipped_anvil','damaged_anvil'].includes(name)?'anvil':name;
  if(!visibleStations.includes(workstation))return {observation:{...observation,block:state.name},...empty};
  if(!observation.face)throw new TypeError('未取得工作站可见面。');
  const base={observation,...empty,workstation},p=state.properties;
  const expected=fields[workstation];
  if(!expected||Object.keys(p).length!==Object.keys(expected).length||
    Object.entries(expected).some(([key,values])=>!Object.hasOwn(p,key)||!values.includes(p[key])))
    throw new TypeError('工作站属性与固定版本不符。');
  if(workstation==='brewing_stand'){
    const bottles=[p.has_bottle_0,p.has_bottle_1,p.has_bottle_2];
    return {...base,bottleCount:bottles.filter(v=>v==='true').length};
  }
  if(workstation==='crafter')return {...base,crafting:p.crafting==='true',triggered:p.triggered==='true'};
  if(['furnace','smoker','blast_furnace','campfire'].includes(workstation))return {...base,lit:p.lit==='true'};
  return base;
}

/** @param {VisibleStation} result */
export function matchesStationObservation(result){
  const expected=stationObservation(result.observation);
  return expected.observation.block===result.observation.block&&expected.workstation===result.workstation&&expected.lit===result.lit&&expected.bottleCount===result.bottleCount&&
    expected.crafting===result.crafting&&expected.triggered===result.triggered;
}
