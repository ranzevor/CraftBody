import { confirmedInteraction, createActionResult } from './action-result.js';
import { anchorCharges, bedState } from './bed.js';

/** @typedef {Readonly<import('./kernel.js').Position>} Point */
/** @typedef {'sleep'|'day'|'set'|'charge'} RestGoal */
/** @typedef {Readonly<{x?:number,y?:number,z?:number,radius?:number,fixedPosition?:boolean,goal:RestGoal}>} RestRequest */
/** @typedef {Readonly<{arrived:boolean,position:Point|null,sentToServer:boolean,message:string|null}>} Approach */
/** @typedef {{goal:RestGoal,position:Point|null,block:string|null,approach:Approach|null,hand:'main'|'off'|null,
 * face:import('./block-work.js').Face|null,hitPoint:Point|null,sentToServer:boolean|null,
 * slept:boolean|null,awake:boolean|null,daylight:boolean|null,spawnSet:boolean|null,
 * chargesBefore:number|null,chargesAfter:number|null,consumedCount:number|null,reason:string|null}} RestData */

/** @param {RestRequest} input @returns {RestData} */
export function initialRest(input){
  const {goal,x,y,z}=input;
  return {goal,position:x!==undefined&&y!==undefined&&z!==undefined?{x,y,z}:null,block:null,approach:null,
    hand:null,face:null,hitPoint:null,sentToServer:false,slept:null,awake:null,daylight:null,spawnSet:null,
    chargesBefore:null,chargesAfter:null,consumedCount:0,reason:null};
}

/** @param {RestData} facts */
function achieved(facts){
  if(facts.sentToServer!==true)return false;
  switch(facts.goal){
    case 'sleep':return facts.slept===true;
    case 'day':return facts.slept===true&&facts.daylight===true&&facts.awake===true;
    case 'set':return facts.spawnSet===true;
    case 'charge':return facts.chargesBefore!==null&&facts.chargesAfter===facts.chargesBefore+1&&facts.consumedCount===1;
  }
}

/** @param {RestData} facts @param {string|null} reason @param {boolean} [uncertain] */
export function restResult(facts,reason,uncertain=false){
  if(!reason&&!uncertain&&achieved(facts))return confirmedInteraction(facts);
  const partial=facts.slept||facts.spawnSet||facts.approach?.sentToServer||facts.consumedCount===1||
    facts.chargesAfter!==null&&facts.chargesBefore!==facts.chargesAfter;
  return createActionResult(uncertain?'unknown':partial?'partial':'unmet',{...facts,reason:reason??'unconfirmed'});
}

const reasons=new Set(['unknown','wrong_dimension','wrong_target','inconsistent_bed','occupied','uncharged','fully_charged',
  'not_found','not_visible','out_of_reach','approach_failed','changed','stopped','invalid','not_ready','window_changed',
  'invalid_time','already_sleeping','hand_changed','glowstone_required','glowstone_held','not_sent','unconfirmed',
  'day_pending','woke_early','no_charges','sleep_rejected','spawn_unconfirmed','charge_unconfirmed','equipment_unknown',
  'equipment_changed']);

/** @param {RestData} data @param {string} outcome @param {RestRequest} [input] */
export function matchesRest(data,outcome,input){
  const {position,approach,goal,block,hand,face,hitPoint,chargesBefore,chargesAfter,consumedCount,reason,sentToServer}=data;
  if(input&&(goal!==input.goal||input.fixedPosition&&approach||input.x!==undefined&&
    (!position||input.x!==position.x||input.y!==position.y||input.z!==position.z)))return false;
  if(reason!==null&&!reasons.has(reason)||!reason!==(outcome==='achieved')||outcome==='achieved'&&!achieved(data))return false;
  if(approach&&(approach.arrived&&(!approach.position||!approach.sentToServer)||!approach.arrived&&sentToServer!==false||
    approach.sentToServer&&outcome==='unmet'))return false;
  if(sentToServer!==false){
    if(!position||!block||!hand||!face||!hitPoint||sentToServer===null&&outcome!=='unknown')return false;
    if(['x','y','z'].some(key=>{
      const axis=/** @type {keyof Point} */(key);
      return hitPoint[axis]<position[axis]-1e-6||hitPoint[axis]>position[axis]+1.000001;
    }))return false;
  }else if(data.slept!==null||data.spawnSet!==null||data.awake!==null||data.daylight!==null||
    chargesAfter!==null||consumedCount!==0)return false;
  const bed=bedState(block),charges=anchorCharges(block);
  if(block&&!bed&&charges===null||chargesBefore!==charges||bed?.occupied)return false;
  if(goal!=='charge'&&consumedCount!==0||goal==='charge'&&sentToServer!==false&&
    (charges===null||charges===4||consumedCount===0||chargesAfter!==null&&chargesAfter!==charges+1))return false;
  if(charges!==null){
    if(goal!=='set'&&goal!=='charge'||data.slept!==null||data.awake!==null||data.daylight!==null||
      goal==='set'&&(charges===0||chargesAfter!==null&&chargesAfter!==charges)||
      goal==='charge'&&data.spawnSet!==null)return false;
  }else if(chargesAfter!==null||bed&&goal==='charge')return false;
  if(data.slept===true&&(!bed||sentToServer!==true)||data.spawnSet===true&&sentToServer!==true||
    data.awake!==null&&data.slept!==true||data.daylight!==null&&data.slept!==true)return false;
  return true;
}
