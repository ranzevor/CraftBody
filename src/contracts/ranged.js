import { createActionResult } from './action-result.js';
import { meleeSpecies } from './combat.js';

/** @typedef {import('./block-work.js').Face} Face */
/** @typedef {Readonly<import('./kernel.js').Position>} Point */
/** @typedef {'load'|'charge'|'release'|'projectile'} RangedIntent */
/** @typedef {Readonly<{intent:RangedIntent,weapon?:string,from?:number,currentHand:boolean,ammoSlot?:number,
 * entityRef?:string,nearest?:string,radius:number,point?:Point,face?:Face,fixedPosition:boolean,operationRef?:string,
 * leaseMs?:number,goal:'launch'|'hit',returnHand?:'unchanged'|'restored'}>} RangedRequest */
/** @typedef {import('./combat.js').CombatData} Data */
const bow='minecraft:bow',crossbow='minecraft:crossbow',trident='minecraft:trident';
const items=[bow,crossbow,trident],arrow='minecraft:arrow';
export const rangedIntents=Object.freeze(/** @type {const} */(['load','charge','release','projectile']));
/** @param {string} key @returns {key is RangedIntent} */
export function isRangedIntent(key){return rangedIntents.some(value=>value===key);}

/** @param {string} value */
const qualify=value=>value.includes(':')?value:'minecraft:'+value;
/** @param {readonly string[]} names */
const choices=names=>({type:'string',minLength:3,maxLength:32,enum:names.flatMap(s=>[s,s.slice(10)])});
const slot={type:'integer',minimum:9,maximum:45},flag={type:'boolean'};
const ref={type:'string',minLength:1,maxLength:200},timeoutMs={type:'integer',minimum:2,maximum:120000};
const coordinate={type:'number',minimum:-30000000,maximum:30000000};
const shooting={entityRef:{...ref,maxLength:64},nearest:{type:'string',minLength:3,maxLength:16,enum:meleeSpecies},
  x:coordinate,y:{type:'number',minimum:-2048,maximum:2047},z:coordinate,
  face:{type:'string',minLength:2,maxLength:5,enum:['up','down','north','south','east','west']},
  radius:{type:'integer',minimum:1,maximum:16},goal:{type:'string',minLength:3,maxLength:6,enum:['launch','hit']}};
const shared={hand:{const:'main'},currentHand:flag,from:slot,timeoutMs};
const ammo={ammunition:choices([arrow]),ammoSlot:slot};
export const launcherParameters=Object.freeze({
  load:{properties:{...shared,...ammo,weapon:choices([crossbow])}},
  charge:{properties:{...shared,...ammo,weapon:choices([bow,trident]),leaseMs:{type:'integer',minimum:1,maximum:120000}}},
  release:{properties:{...shared,...shooting,operationRef:ref,weapon:choices(items)}},
  projectile:{properties:{...shared,...ammo,...shooting,weapon:choices(items),fixedPosition:flag}}
});
const source={from:{properties:{currentHand:{const:false}}}};
const noAmmo={if:{properties:{weapon:choices([trident])},required:['weapon']},
  then:{properties:{ammoSlot:false,ammunition:false}}};
const exactPoint={type:'integer'};
const aims={oneOf:['entityRef','nearest','x'].map(key=>({properties:{[key]:{}},required:[key]})),
  dependentRequired:{x:['y','z'],y:['x'],z:['x'],face:['x']},
  if:{properties:{face:{}},required:['face']},then:{properties:{x:exactPoint,y:exactPoint,z:exactPoint}}};
/** @param {RangedIntent} intent */
export function launcherConditions(intent){
  if(intent==='release')return {...aims,dependentSchemas:{...source,
    operationRef:{properties:{from:false,currentHand:false,weapon:choices([bow,trident])}},
    x:{properties:{goal:{const:'launch'}}}},
    allOf:[{if:{properties:{operationRef:false}},then:{properties:{weapon:choices([crossbow])}}}]};
  if(intent==='projectile')return {...aims,allOf:[noAmmo],
    dependentSchemas:{...source,x:{properties:{goal:{const:'launch'}}}}};
  return {dependentSchemas:source,...(intent==='charge'?noAmmo:{})};
}

/** @param {Record<string,any>} args */
export function launcherError(args){
  const {intent,from,currentHand,ammunition,ammoSlot,operationRef,entityRef,nearest,x,y,z,face,goal}=args;
  const weapon=args.weapon===undefined?undefined:qualify(args.weapon);
  if(from!==undefined&&currentHand)return '指定武器来源槽时请取消仅用当前主手。';
  if(weapon===trident&&(ammunition!==undefined||ammoSlot!==undefined))return '投掷三叉戟时请留空弹药与箭槽。';
  if(intent==='release'){
    if(operationRef!==undefined&&(from!==undefined||currentHand!==undefined||weapon===crossbow))
      return '按蓄力操作出手时沿用原主手和原武器。';
    if(operationRef===undefined&&weapon&&weapon!==crossbow)return '弓和三叉戟出手需要本角色原蓄力操作的引用。';
  }
  if(intent==='release'||intent==='projectile'){
    const count=[entityRef,nearest,x].filter(v=>v!==undefined).length;
    if(count!==1||[y,z].some(v=>(v===undefined)!==(x===undefined)))return '请指定实体引用、最近的一种生物，或完整的目标坐标。';
    if(face!==undefined&&(x===undefined||![x,y,z].every(Number.isInteger)))return '指定表面时请填入目标方块的整数坐标。';
    if(x!==undefined&&goal==='hit')return '只有实体目标能以确认命中为目标。';
  }
  return null;
}

/** @param {Record<string,any>} args @returns {RangedRequest} */
export function rangedRequest(args){
  const {intent,entityRef,nearest,x,y,z,face,from,currentHand=false,ammoSlot,radius=16,operationRef,leaseMs}=args;
  const weapon=args.weapon?qualify(args.weapon):intent==='charge'?bow:intent==='load'||intent==='release'&&!operationRef?crossbow:undefined;
  return Object.freeze({intent,entityRef,nearest,point:x===undefined?undefined:Object.freeze({x,y,z}),face,weapon,from,
    currentHand,ammoSlot,radius,operationRef,leaseMs,fixedPosition:intent!=='projectile'||args.fixedPosition===true,
    goal:args.goal??(intent==='projectile'&&x===undefined?'hit':'launch')});
}

/** 出手的参数不重复指定武器来源。只将原选择对归还的要求带入回执校验。
 * @param {RangedRequest} input @param {RangedRequest} charge @returns {RangedRequest} */
export function inheritCharge(input,charge){
  const temporary=charge.from!==undefined&&(charge.from<36||charge.from===45);
  return Object.freeze({...input,weapon:charge.weapon,
    returnHand:charge.currentHand?'unchanged':temporary?'restored':undefined});
}

/** @param {RangedRequest} input @returns {Data} */
export function initialRanged(input){
  return {entityRef:input.entityRef??null,weapon:input.weapon??null,item:null,hand:'main',approach:null,
    started:false,charged:false,loaded:null,released:false,consumedCount:0,hitPoint:null,attackCount:0,hitCount:0,
    damage:0,dead:null,defeated:null,sentToServer:false,durabilityUsed:0,handStatus:'unchanged',reason:null,message:null};
}

const messages=Object.freeze({
  changed:'角色、原武器或目标已变化，请重新观察。',
  unavailable:'角色还未同步可用的装备与使用状态。',
  windowChanged:'背包或当前窗口有变化，请检查后再操作。',
  busy:'请先结束本角色的手部动作或已保留的蓄力。',
  stance:'请在生存模式下落地站稳后使用远程武器。',
  staleCharge:'蓄力已经结束或原主手失效，请先核对原操作。',
  itemNotFound:'没有合适的武器，请检查主手、来源槽和背包。',
  unsupportedItem:'请核对武器种类、剩余耐久、装填状态与附魔。',
  notLoaded:'弩中没有一支普通箭，请先装填。',
  ammoMismatch:'实际会选中的弹药与请求不符，请检查副手、快捷栏和背包中的箭。',
  ammoMissing:'没有找到可用的普通箭。',
  selectionUnknown:'当前主手槽尚未确认，请等待同步或先选定快捷栏。',
  originalSelectionUnknown:'原快捷栏选槽未同步，已保留本次选槽。请核对当前主手。',
  equipmentChanged:'主手、快捷栏或箭槽已经变化，请检查背包。',
  equipmentFailed:'未能按要求装备武器，请检查主手和原物品槽。',
  restoreFailed:'装备未能完整归还，请查看主手及原来源槽。',
  target:'目标位置或姿态无法确认，请重新观察。',
  notFound:'指定范围内没有可见的目标生物。',
  ambiguous:'最近的生物不唯一，请填写实体引用。',
  incomplete:'附近目标信息不全，请缩小半径或指定实体引用。',
  unsupported:'当前无法对这个目标使用远程武器。',
  outOfReach:'请在射程内选择目标或允许步行接近。',
  approachFailed:'未能在本次范围内走到出手位置。',
  unsafe:'弹道经过其他实体、障碍或未知区域，请更换站位。',
  stopped:'已停止，请核对当前主手与操作结果。',
  expired:'期限不足以完成本次蓄力和出手。',
  notSent:'出手前条件发生变化，请检查目标和武器。',
  unconfirmed:'尚不能确认武器、弹药或发射的变化，请查询原操作。',
  impact:'已确认发射，尚未确认命中原目标。',
  competing:'目标还受到其他伤害，无法确认本次射击的全部效果。',
  cleanup:'本次使用仍有未确认的变化，请查询原操作和当前装备。'
});
/** @param {string} value @returns {keyof typeof messages} */
function reasonFor(value){
  return Object.hasOwn(messages,value)?/** @type {keyof typeof messages} */(value):'unavailable';
}
/** @param {Data} data */
function outcomeFor(data){
  if(data.reason==='cleanup'||data.reason==='unconfirmed'||data.sentToServer===null||
    data.handStatus==='unknown'||data.released===null||data.approach?.sentToServer===null)return 'unknown';
  if(data.reason===null)return 'achieved';
  return data.sentToServer||data.approach?.sentToServer||data.handStatus==='changed'?'partial':'unmet';
}

/** @param {Data} facts @param {string|null} cause */
export function rangedResult(facts,cause){
  const reason=cause?reasonFor(cause):null;
  const data={...facts,reason,message:reason?messages[reason]:null};
  const result=createActionResult(outcomeFor(data),data,cleanup=>{
    if(cleanup.status==='settled'&&cleanup.unknownEffects?.length===0)return result;
    return createActionResult('unknown',{...data,reason:'cleanup',message:messages.cleanup});
  });
  return result;
}

/** @param {Data} data @param {string} outcome @param {RangedRequest} [input] @param {RangedIntent} [stage] */
export function matchesRanged(data,outcome,input,stage=input?.intent){
  if(!data||outcomeFor(data)!==outcome)return false;
  const {weapon,entityRef,approach,hand,handStatus,started,loaded,charged,released,item,consumedCount,attackCount,
    hitCount,sentToServer,damage,dead,defeated,reason,message,durabilityUsed}=data;
  if(reason===null?message!==null||outcome!=='achieved':!Object.hasOwn(messages,reason)||messages[reasonFor(reason)]!==message)return false;
  if(hand!=='main'||weapon!==null&&!items.includes(weapon)||item!==null&&item!==(weapon===trident?trident:arrow)||
    entityRef!==null&&(!entityRef||[...entityRef].length>64)||data.hitPoint!==null||
    weapon!==crossbow&&loaded!==null||sentToServer!==false&&(!weapon||!item)||
    ![0,1].includes(attackCount)||![0,1].includes(hitCount)||hitCount>attackCount||attackCount&&sentToServer!==true||
    ![0,1,null].includes(consumedCount)||![0,1,null].includes(durabilityUsed))return false;
  if(!hitCount&&(dead!==null||defeated!==null)||
    hitCount&&(!entityRef||!released)||released===true&&(!attackCount||!charged)||
    defeated===true&&(!hitCount||!dead)||dead===false&&defeated!==false||
    damage!==null&&(!Number.isFinite(damage)||damage<0||damage>0&&!hitCount||!!attackCount&&!hitCount))return false;
  if(sentToServer===false&&(attackCount||hitCount||released!==false||started!==false||consumedCount!==0||durabilityUsed!==0))return false;
  if(reason==='originalSelectionUnknown'&&(handStatus!=='unknown'||input?.currentHand))return false;
  if(approach&&(!entityRef||approach.arrived&&(!approach.position||!approach.sentToServer)||outcome==='achieved'&&!approach.arrived))return false;
  if((stage==='load'||stage==='charge')&&(attackCount||entityRef||released!==false||approach||durabilityUsed!==0)||
    stage==='load'&&weapon!==crossbow||stage==='charge'&&(!weapon||weapon===crossbow||consumedCount!==0)||
    stage==='release'&&(started!==false||approach)||
    stage==='projectile'&&attackCount&&weapon!==crossbow&&started!==true)return false;
  if(input&&(input.weapon&&input.weapon!==weapon||input.entityRef&&input.entityRef!==entityRef||input.point&&entityRef||
    input.fixedPosition&&approach||input.currentHand&&handStatus==='restored'||input.operationRef&&weapon===crossbow||
    input.intent==='projectile'&&!input.weapon&&weapon===trident||input.ammoSlot!==undefined&&weapon===trident))return false;
  if(outcome!=='achieved')return true;
  const moved=input?.from!==undefined&&(input.from<36||input.from===45);
  if(!weapon||!charged||!item||started===null||handStatus==='unknown'||
    !attackCount&&(entityRef!==null||approach!==null||damage!==0)||
    stage==='charge'&&(handStatus==='restored'||moved&&handStatus!=='changed')||
    stage==='load'&&moved&&started&&handStatus!=='restored'||
    input?.currentHand&&handStatus!=='unchanged'||input?.returnHand&&handStatus!==input.returnHand||
    input?.ammoSlot!==undefined&&input.from===input.ammoSlot||
    input?.ammoSlot!==undefined&&!started||stage==='load'&&attackCount||
    (stage==='release'||stage==='projectile')&&!attackCount)return false;
  if(attackCount)return released===true&&consumedCount===1&&sentToServer===true&&handStatus!=='changed'&&
    (weapon===trident?durabilityUsed===null:durabilityUsed===1)&&(weapon!==crossbow||loaded===false)&&
    (input?.goal!=='hit'||hitCount===1)&&(!input||input.intent==='release'||input.intent==='projectile')&&
    (!moved||handStatus==='restored')&&
    (!input?.nearest||!!entityRef);
  if(weapon===crossbow)return (!stage||stage==='load')&&loaded===true&&handStatus!=='changed'&&
    sentToServer===started&&consumedCount===Number(started)&&durabilityUsed===0&&released===false;
  return (!stage||stage==='charge')&&sentToServer===true&&started===true&&released===false&&
    consumedCount===0&&durabilityUsed===0&&!entityRef;
}
