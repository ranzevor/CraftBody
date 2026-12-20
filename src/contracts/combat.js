import { createActionResult } from './action-result.js';

/** @typedef {Readonly<{entityId:number,sequence:number,kind:string|null,cause:number|null,direct:number|null,atPosition:boolean}>} DamageEvent */
/** @typedef {Readonly<{intent:'attack'|'fight',entityRef?:string,nearest?:string,radius:number,weapon?:string,from?:number,
 * currentHand:boolean,fixedPosition:boolean,count?:number,targetDamage?:number}>} MeleeRequest */
/** @typedef {{entityRef:string|null,weapon:string|null,approach:import('./rest.js').Approach|null,
 * attackCount:number,hitCount:number,damage:number|null,dead:boolean|null,defeated:boolean|null,
 * sentToServer:boolean|null,durabilityUsed:number|null,handStatus:import('./sustain.js').SustainData['handStatus'],
 * hand:'main',item:string|null,consumedCount:number|null,hitPoint:Readonly<import('./kernel.js').Position>|null,
 * started:boolean|null,charged:boolean|null,loaded:boolean|null,released:boolean|null,reason:string|null,message:string|null}} CombatData */
/** @typedef {CombatData} MeleeData */

export const meleeSpecies=Object.freeze(['zombie','husk','drowned','skeleton','stray','wither_skeleton','creeper','spider','cave_spider','cow','sheep','pig']);
const species=new Set(meleeSpecies.map(name=>'minecraft:'+name));
/** @param {string} name */
export function isMeleeMob(name){return species.has(name);}

export const meleeWeapons=Object.freeze(['netherite','diamond','iron','stone','golden','wooden']
  .flatMap(material=>['minecraft:'+material+'_axe','minecraft:'+material+'_sword']));
export const unarmed='empty_hand';

/** @param {string} item */
export function wearPerHit(item){return meleeWeapons.includes(item)?item.endsWith('_axe')?2:1:0;}

/** @param {Record<string,any>} args @returns {MeleeRequest} */
export function meleeRequest(args){
  const {intent,entityRef,nearest,radius=8,weapon,from,currentHand=false,fixedPosition=false,targetDamage}=args;
  return Object.freeze({intent,entityRef,nearest,radius,from,currentHand,fixedPosition,
    count:intent==='attack'?1:args.count,targetDamage,
    weapon:weapon===undefined||weapon===unarmed||weapon.includes(':')?weapon:'minecraft:'+weapon});
}

/** @param {MeleeRequest} request @returns {MeleeData} */
export function initialMelee(request){
  return {entityRef:request.entityRef??null,weapon:request.weapon??null,approach:null,attackCount:0,hitCount:0,damage:0,
    hand:'main',item:null,consumedCount:0,hitPoint:null,started:null,charged:null,loaded:null,released:null,
    dead:null,defeated:null,sentToServer:false,durabilityUsed:0,handStatus:'unchanged',reason:null,message:null};
}

const messages=Object.freeze({
  changed:'原目标、角色或乘坐状态已变化，请重新观察。',
  unavailable:'尚未取得角色和目标的完整状态，请等候同步。',
  unsupported:'请指定可攻击的站立生物。',
  notFound:'指定范围内没有可见目标，请先观察附近生物。',
  ambiguous:'最近的目标不唯一，请指定实体引用。',
  incomplete:'无法核对全部候选，请缩小半径或指定可见实体。',
  outOfReach:'目标在近战距离外，请靠近或允许自动接近。',
  outside:'原目标已离开限定范围，已停止追击。',
  occluded:'目标被遮挡，请调整位置后重新观察。',
  occupied:'目标有乘客或正在乘坐，请选择其他目标。',
  approachFailed:'未能到达近战位置，请核对目标位置与周围地形。',
  sweep:'剑的横扫范围内可能还有其他生物，请改用斧或空手，或等目标分开。',
  busy:'请先结束潜行、疾跑或正在进行的手部动作。',
  windowChanged:'背包或窗口已变化，请重新检查。',
  itemNotFound:'没有找到符合条件的武器，请检查主手和指定来源槽。',
  unsupportedItem:'请选择空手或装备普通剑、斧，确认物品组件与剩余耐久。',
  emptyHandRequired:'请腾出主手或解除当前手持限制。',
  equipmentChanged:'武器、来源槽或快捷栏选择已变化，请重新检查。',
  equipmentFailed:'未能装备所选武器，请查看背包和快捷栏。',
  cooldown:'本次期限不足以等待攻击冷却。',
  notSent:'本次攻击没有发出，请重新核对目标和主手。',
  selectionUnknown:'尚未确认当前快捷栏，请先明确选择主手槽。',
  originalSelectionUnknown:'原快捷栏选槽未同步，已保留本次选槽。请核对当前主手。',
  noEquipmentStorage:'请在背包或快捷栏腾出可用的换装位置。',
  cursorOccupied:'请先放下光标上的物品。',
  externalWindowActive:'请先关闭当前容器。',
  inventoryUnavailable:'请等待背包同步。',
  itemStackUnavailable:'请检查背包中的物品组件。',
  unconfirmed:'尚未确认本次攻击的完整效果，请查询原操作和目标状态。',
  lost:'原目标已离开观测范围，无法确认后续伤害或死亡。',
  competing:'目标还受到其他来源的伤害，无法确定本次攻击造成的生命损失。',
  ended:'原目标已死亡，未完成其余攻击目标。',
  broken:'当前武器已损坏，未继续攻击。',
  stopped:'战斗已停止，请查看原操作的已确认结果。',
  restoreFailed:'原手持未能恢复，请查看背包和快捷栏。',
  cleanup:'战斗结束时仍有变化未确认，请查询原操作。'
});
/** @param {string} value @returns {keyof typeof messages} */
function reasonFor(value){
  if(value==='expired'||value==='cancelled'||value==='interrupted')return 'stopped';
  return Object.hasOwn(messages,value)?/** @type {keyof typeof messages} */(value):'unavailable';
}

/** @param {MeleeRequest} request @param {MeleeData} data */
export function meleeGoal(request,data){
  if(!data.hitCount||data.hitCount!==data.attackCount||data.sentToServer!==true||
    data.dead!==false&&data.defeated!==true&&!(request.count!==undefined&&
      data.dead===null&&data.defeated===null&&data.damage===null))return false;
  if(request.count!==undefined)return data.attackCount===request.count;
  if(request.targetDamage!==undefined)return data.damage!==null&&data.damage>=request.targetDamage;
  return data.defeated===true;
}

/** @param {MeleeData} data */
function outcomeFor(data){
  if(data.reason==='cleanup'||data.reason==='unconfirmed'||data.sentToServer===null||data.handStatus==='unknown'||
    data.attackCount>data.hitCount||data.durabilityUsed===null||data.approach?.sentToServer===null)return 'unknown';
  if(!data.reason)return 'achieved';
  return data.attackCount||data.approach?.sentToServer||data.handStatus==='changed'?'partial':'unmet';
}

/** @param {MeleeData} facts @param {string|null} cause */
export function meleeResult(facts,cause){
  const reason=cause?reasonFor(cause):null;
  const data={...facts,reason,message:reason?messages[reason]:null};
  const result=createActionResult(outcomeFor(data),data,cleanup=>{
    if(cleanup.status==='settled'&&cleanup.unknownEffects?.length===0)return result;
    return createActionResult('unknown',{...data,reason:'cleanup',message:messages.cleanup});
  });
  return result;
}

/** @param {MeleeData} data @param {string} outcome @param {MeleeRequest} [request] */
export function matchesMelee(data,outcome,request){
  if(!data||outcomeFor(data)!==outcome||data.hand!=='main'||data.item!==null||data.consumedCount!==0||
    data.hitPoint!==null||data.started!==null||data.charged!==null||data.loaded!==null||data.released!==null)return false;
  const {attackCount,hitCount,entityRef,weapon,damage,dead,defeated,sentToServer,durabilityUsed,handStatus,approach,reason,message}=data;
  if(reason===null?message!==null||outcome!=='achieved':!Object.hasOwn(messages,reason)||messages[reasonFor(reason)]!==message)return false;
  if(reason==='originalSelectionUnknown'&&(!entityRef||weapon!==unarmed||handStatus!=='unknown'||request?.currentHand||
    sentToServer===null||attackCount!==hitCount))return false;
  if(entityRef!==null&&(!entityRef||[...entityRef].length>64)||weapon!==null&&weapon!==unarmed&&!meleeWeapons.includes(weapon)||
    !Number.isSafeInteger(hitCount)||!Number.isSafeInteger(attackCount)||hitCount<0||hitCount>attackCount||
    attackCount-hitCount>1||hitCount<attackCount&&damage!==null||attackCount>0&&sentToServer!==true||sentToServer===true&&!attackCount||
    sentToServer!==false&&(!entityRef||!weapon)||damage!==null&&(!Number.isFinite(damage)||damage<0||damage>0&&!hitCount)||
    defeated===true&&(dead!==true||!hitCount)||dead===false&&defeated!==false)return false;
  if(approach&&(!entityRef||approach.arrived&&(!approach.position||!approach.sentToServer)||
    outcome==='achieved'&&!approach.arrived))return false;
  if(sentToServer===false&&(attackCount||hitCount||damage!==0||durabilityUsed!==0||defeated===true))return false;
  const cost=wearPerHit(weapon??'');
  if(!cost&&durabilityUsed!==0||durabilityUsed!==null&&(durabilityUsed>attackCount*cost||
    cost&&hitCount&&durabilityUsed<cost*(hitCount-1)+1))return false;
  if(sentToServer!==false&&!hitCount&&(damage!==null||defeated===true))return false;
  if(sentToServer===null&&cost&&durabilityUsed!==null)return false;
  if(request&&(request.entityRef&&entityRef!==request.entityRef||request.weapon&&weapon!==request.weapon||
    request.from!==undefined&&weapon===unarmed||request.fixedPosition&&approach||
    request.count!==undefined&&attackCount>request.count))return false;
  return outcome!=='achieved'||!!hitCount&&attackCount===hitCount&&reason===null&&
    (dead===false||dead===true&&defeated===true||dead===null&&defeated===null&&damage===null)&&
    (handStatus==='unchanged'&&(request?.from===undefined||request.from>=36&&request.from<45)||
      handStatus==='restored'&&!request?.currentHand)&&(!request||meleeGoal(request,data));
}
