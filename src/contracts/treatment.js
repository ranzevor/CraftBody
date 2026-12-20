import { cropForBlock } from './crops.js';
import { confirmedInteraction, createActionResult } from './action-result.js';
import { dyeColors, matchesBlockState, parseBlockState } from './block-work.js';

/** @typedef {Readonly<import('./kernel.js').Position>} Point */
/** @typedef {'till'|'path'|'fertilize'|'insert'|'light'} Treatment */
/** @typedef {import('./block-work.js').Face} Face */
/** @typedef {import('./block-work.js').BlockStateFilter} State */
/** @typedef {'unknown'|'wrong_target'|'blocked_above'|'wrong_face'|'mature'} TreatmentReason */
/** @typedef {Readonly<{ok:true,operation:Treatment,before:State,expected:string,ageBefore:number|null,maxAge:number|null}>} TreatmentPlan */
/** @typedef {Readonly<{changed:boolean|null,ageAfter:number|null,mature:boolean|null}>} TreatmentEffect */
/** @typedef {Readonly<Point & {operation:Treatment,item?:string,from?:number,hand?:'main'|'off',face?:Face,
 * fixedPosition?:boolean,expectedState?:string}>} TreatmentRequest */
/** @typedef {{position:Point,beforeBlock:string|null,afterBlock:string|null,face:Face|null,hitPoint:Point|null,
 * hand:'main'|'off'|null,sentToServer:boolean|null,reason:string|null,item:string|null,
 * consumedCount:number|null,mature:boolean|null,changed:boolean|null,durabilityUsed:number|null,broken:boolean|null,
 * operation:Treatment,approach:import('./rest.js').Approach|null,handStatus:'unchanged'|'restored'|'changed'|'unknown'}} TreatmentData */

const soil=new Map([
  ['minecraft:grass_block','minecraft:farmland'],['minecraft:dirt','minecraft:farmland'],
  ['minecraft:dirt_path','minecraft:farmland'],['minecraft:coarse_dirt','minecraft:dirt'],
  ['minecraft:rooted_dirt','minecraft:dirt']
]);
const snowy=new Set(['minecraft:grass_block','minecraft:podzol','minecraft:mycelium']);
const paths=new Set([...snowy,'minecraft:dirt','minecraft:coarse_dirt','minecraft:rooted_dirt']);
const crops=new Set(['minecraft:wheat','minecraft:carrots','minecraft:potatoes','minecraft:beetroots']);

const directions=new Set(['north','south','west','east']);
const candles=new Set(['candle',...dyeColors.map(dye=>dye+'_candle')].map(id=>'minecraft:'+id));

/** 这些设施使用固定版本数据的逐状态静态选框。 @param {string} name */
export function hasTreatmentOutline(name){
  return name==='minecraft:end_portal_frame'||name==='minecraft:campfire'||name==='minecraft:soul_campfire'||candles.has(name);
}

/** 只在原版已放置设施上处理，不对相邻空气格请求点火。
 * @param {'insert'|'light'} operation @param {State} block @returns {TreatmentReason|null} */
function switchable(operation,block){
  const {name,properties:p}=block;
  const size=Object.keys(p).length;
  if(operation==='insert'){
    if(name!=='minecraft:end_portal_frame')return 'wrong_target';
    if(size!==2||!directions.has(p.facing)||!['true','false'].includes(p.eye))return 'unknown';
    return p.eye==='false'?null:'wrong_target';
  }
  if(candles.has(name)){
    if(size!==3||!['1','2','3','4'].includes(p.candles))return 'unknown';
  }else if(name==='minecraft:campfire'||name==='minecraft:soul_campfire'){
    if(size!==4||!directions.has(p.facing)||!['true','false'].includes(p.signal_fire))return 'unknown';
  }else return 'wrong_target';
  if(!['true','false'].includes(p.waterlogged)||!['true','false'].includes(p.lit))return 'unknown';
  return p.waterlogged==='false'&&p.lit==='false'?null:'wrong_target';
}

/** @param {Treatment} operation @param {string} name */
export function requiresAirAbove(operation,name){
  return operation==='path'||operation==='till'&&name!=='minecraft:rooted_dirt';
}

/** @param {State} block @param {string} key @param {number} max */
function level(block,key,max){
  const fields=block.properties,value=fields[key];
  if(Object.keys(fields).length!==1||!Object.hasOwn(fields,key)||typeof value!=='string'||
    !/^[0-7]$/.test(value)||Number(value)>max)return null;
  return Number(value);
}

/** @param {State} block */
function completeSoil(block){
  const props=block.properties;
  return snowy.has(block.name)?Object.keys(props).length===1&&Object.hasOwn(props,'snowy')&&
    (props.snowy==='true'||props.snowy==='false'):Object.keys(props).length===0;
}

/** @param {Treatment} operation @param {State|null} target @param {Face} face
 * @returns {TreatmentPlan|Readonly<{ok:false,reason:TreatmentReason}>} */
export function treatmentTarget(operation,target,face){
  if(!target?.properties)return {ok:false,reason:'unknown'};
  if(!['up','down','north','south','west','east'].includes(face))return {ok:false,reason:'wrong_face'};
  const {name}=target;
  let expected,ageBefore=null,maxAge=null;
  if(operation==='insert'||operation==='light'){
    const reason=switchable(operation,target);
    if(reason)return {ok:false,reason};
    expected=name;
  }else if(operation==='fertilize'){
    const rule=cropForBlock(name);
    if(!crops.has(name)||rule?.harvestAge==null)return {ok:false,reason:'wrong_target'};
    maxAge=rule.harvestAge;ageBefore=level(target,'age',maxAge);
    if(ageBefore===null)return {ok:false,reason:'unknown'};
    if(ageBefore===maxAge)return {ok:false,reason:'mature'};
    expected=name;
  }else{
    expected=operation==='till'?soil.get(name):operation==='path'&&paths.has(name)?'minecraft:dirt_path':null;
    if(!expected)return {ok:false,reason:'wrong_target'};
    if(!completeSoil(target))return {ok:false,reason:'unknown'};
    // 锄除缠根泥土的根不要求上方为空，也能从下方操作。
    if(requiresAirAbove(operation,name)&&face==='down')return {ok:false,reason:'wrong_face'};
  }
  const before=Object.freeze({name,properties:Object.freeze({...target.properties})});
  return Object.freeze({ok:true,operation,before,expected,ageBefore,maxAge});
}

/** 只比较已观察到的目标状态。年龄倒退或作物被替换时不能确认本次生长。
 * @param {TreatmentPlan} plan @param {State|null} after @returns {TreatmentEffect} */
export function treatmentEffect(plan,after){
  const unknown={changed:null,ageAfter:null,mature:null};
  if(!after?.properties)return unknown;
  if(plan.operation==='insert'||plan.operation==='light'){
    const key=plan.operation==='insert'?'eye':'lit';
    const initial=plan.before.properties,now=after.properties;
    if(after.name!==plan.expected||Object.keys(now).length!==Object.keys(initial).length||
      !['false','true'].includes(now[key])||Object.keys(initial).some(k=>k!==key&&now[k]!==initial[k]))return unknown;
    return {...unknown,changed:now[key]==='true'};
  }
  if(plan.operation==='fertilize'){
    if(after.name!==plan.expected||plan.maxAge===null||plan.ageBefore===null)return unknown;
    const ageAfter=level(after,'age',plan.maxAge);
    if(ageAfter===null)return unknown;
    return {changed:ageAfter<plan.ageBefore?null:ageAfter>plan.ageBefore,ageAfter,mature:ageAfter===plan.maxAge};
  }
  if(after.name===plan.before.name&&completeSoil(after))return {...unknown,changed:false};
  if(after.name!==plan.expected)return unknown;
  const complete=after.name==='minecraft:farmland'?level(after,'moisture',7)!==null:completeSoil(after);
  return complete?{...unknown,changed:true}:unknown;
}

const air=new Set(['minecraft:air','minecraft:cave_air','minecraft:void_air']);
/** @param {Treatment} operation @param {State|null} target @param {State|null} above @param {Face} face
 * @returns {TreatmentPlan|Readonly<{ok:false,reason:TreatmentReason}>} */
export function planTreatment(operation,target,above,face){
  const plan=treatmentTarget(operation,target,face);
  if(!plan.ok||!requiresAirAbove(operation,plan.before.name))return plan;
  if(!above?.properties)return {ok:false,reason:'unknown'};
  if(!air.has(above.name))return {ok:false,reason:'blocked_above'};
  return Object.keys(above.properties).length?{ok:false,reason:'unknown'}:plan;
}

/** @param {unknown} item @returns {Treatment|null} */
export function treatmentForItem(item){
  const state=parseBlockState(item);
  if(!state||Object.keys(state.properties).length)return null;
  if(state.name==='minecraft:bone_meal')return 'fertilize';
  if(state.name==='minecraft:ender_eye')return 'insert';
  if(state.name==='minecraft:flint_and_steel')return 'light';
  const tool=/^minecraft:(wooden|stone|iron|golden|diamond|netherite)_(hoe|shovel)$/.exec(state.name);
  return !tool?null:tool[2]==='hoe'?'till':'path';
}

/** @param {Record<string,any>} args @returns {TreatmentRequest} */
export function treatmentRequest(args){
  const operation=args.operation??treatmentForItem(args.item);
  if(!operation)throw new TypeError('缺少方块处理方式。');
  return Object.freeze({x:args.x,y:args.y,z:args.z,operation,fixedPosition:args.fixedPosition===true,
    ...(args.item===undefined?{}:{item:parseBlockState(args.item)?.name}),
    ...(args.from===undefined?{}:{from:args.from}),...(args.hand===undefined?{}:{hand:args.hand}),
    ...(args.face===undefined?{}:{face:args.face}),...(args.expectedState===undefined?{}:{expectedState:args.expectedState})});
}

/** @param {TreatmentRequest} input @returns {TreatmentData} */
export function initialTreatment(input){
  const {x,y,z,operation}=input,consumable=operation==='fertilize'||operation==='insert';
  return {position:{x,y,z},beforeBlock:null,afterBlock:null,face:null,hitPoint:null,hand:null,sentToServer:false,
    reason:null,item:input.item??null,consumedCount:0,mature:null,changed:null,durabilityUsed:consumable?null:0,
    broken:consumable?null:false,operation,approach:null,handStatus:'unchanged'};
}

/** @param {TreatmentData} data */
function costConfirmed(data){
  if(data.operation==='fertilize'||data.operation==='insert')return data.consumedCount===1&&data.durabilityUsed===null&&data.broken===null;
  return data.durabilityUsed!==null&&(data.broken===false&&data.consumedCount===0||
    data.broken===true&&data.consumedCount===1&&data.durabilityUsed===1);
}

/** @param {TreatmentData} data @param {string|null} reason @param {boolean} [unknown] */
export function treatmentResult(data,reason,unknown=false){
  if(!reason&&!unknown&&data.sentToServer===true&&data.changed===true&&costConfirmed(data))return confirmedInteraction(data);
  const partial=data.approach?.sentToServer||data.changed||data.durabilityUsed||data.consumedCount||data.handStatus==='changed';
  return createActionResult(unknown?'unknown':partial?'partial':'unmet',{...data,reason:reason??'unconfirmed'});
}

const reasons=new Set(['invalid','not_ready','changed','wrong_target','unknown','blocked_above','wrong_face','mature','not_visible',
  'out_of_reach','approach_failed','stopped','item_unavailable','window_changed','hand_changed','equipment_changed',
  'equipment_unknown','not_sent','unconfirmed','no_change','target_mismatch','cost_unconfirmed']);

/** @param {TreatmentData} data @param {string} outcome @param {TreatmentRequest} [input] */
export function matchesTreatment(data,outcome,input){
  const {position,operation,item,face,hitPoint,hand,sentToServer,changed,beforeBlock,afterBlock,approach,reason,
    consumedCount,durabilityUsed,broken,mature,handStatus}=data;
  const before=parseBlockState(beforeBlock),after=parseBlockState(afterBlock);
  if(input&&(position.x!==input.x||position.y!==input.y||position.z!==input.z||operation!==input.operation||
    input.fixedPosition&&approach||input.item&&item!==input.item||hand&&input.hand&&hand!==input.hand||
    face&&input.face&&face!==input.face||sentToServer!==false&&input.expectedState&&
      (!before||!matchesBlockState(/** @type {import('./block-work.js').BlockStateFilter} */(parseBlockState(input.expectedState)),before))))return false;
  if(beforeBlock&&!before||afterBlock&&!after||item&&treatmentForItem(item)!==operation||
    reason!==null&&!reasons.has(reason)||!reason!==(outcome==='achieved'))return false;
  if(approach&&(approach.arrived&&(!approach.position||!approach.sentToServer)||!approach.arrived&&sentToServer!==false||
    approach.sentToServer&&outcome==='unmet'))return false;
  if(sentToServer!==false){
    if(!before||!item||!hand||!face||!hitPoint||sentToServer===null&&outcome!=='unknown')return false;
    const plan=treatmentTarget(operation,before,face);
    if(!plan.ok)return false;
    const effect=treatmentEffect(plan,after);
    if(changed!==effect.changed||mature!==effect.mature||after&&effect.changed===null)return false;
    for(const axis of /** @type {const} */(['x','y','z']))
      if(hitPoint[axis]<position[axis]-1e-6||hitPoint[axis]>position[axis]+1.000001)return false;
  }else if(changed!==null||hitPoint||face||afterBlock||consumedCount!==0||durabilityUsed||broken||mature!==null)return false;
  if(operation==='fertilize'||operation==='insert'){
    if(durabilityUsed!==null||broken!==null||operation==='insert'&&mature!==null)return false;
  }else if(mature!==null||broken===true&&(consumedCount!==1||durabilityUsed!==1)||consumedCount===1&&broken!==true)return false;
  if(changed!==null&&(!before||!after)||changed===true&&(beforeBlock===afterBlock||sentToServer!==true))return false;
  if(handStatus==='unknown'&&outcome!=='unknown'||outcome==='achieved'&&
    (!costConfirmed(data)||changed!==true||handStatus==='changed'))return false;
  return true;
}
