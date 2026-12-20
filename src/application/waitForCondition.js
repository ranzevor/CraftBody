import { createActionResult } from '../contracts/action-result.js';
import { conditionMet } from '../contracts/game-condition.js';
import { resourceLocation } from '../contracts/resource-location.js';

/** @typedef {import('../contracts/game-condition.js').GameCondition} Goal */
/** @typedef {import('../contracts/game-condition.js').Reading} Reading */
/** @typedef {import('../contracts/kernel.js').ActionContext} Context */
/** @typedef {import('../contracts/kernel.js').SessionSnapshot} Session */
/** @typedef {import('../contracts/player-application.js').PlayerObservationPort} Observations */
/** @typedef {{getSession:()=>Session,observations:Observations,
 * entity:(ref:string,signal:AbortSignal)=>import('../contracts/entity-observation.js').EntityResult,
 * inventoryCount:(item:string)=>number|null}} Ports */

const expired=Symbol('expired');

/** 每次只取一个已获授权的游戏读数。未同步的字段不得满足零值或否定条件。
 * @param {Goal} goal @param {Ports} ports @param {string|null} dimension @param {AbortSignal} signal @returns {Reading|typeof expired} */
function observe(goal,{observations,inventoryCount,entity},dimension,signal){
  switch(goal.condition){
    case 'block_state':{
      const {x,y,z}=goal;
      const block=observations.block?.({x,y,z},signal);
      if(!block||block.position.x!==x||block.position.y!==y||block.position.z!==z||block.dimension!==dimension||
        block.reason!==null||!block.coverage.complete||block.coverage.strategy!=='direct_line_of_sight')return null;
      return block.block;
    }
    case 'entity_visible':{
      const result=entity(goal.entityRef,signal);
      if(result.status==='expired')return expired;
      if(result.dimension!==dimension)return null;
      if(result.status==='not_visible')return false;
      return result.status==='observed'&&result.entity?.entityRef===goal.entityRef?true:null;
    }
    case 'inventory_count':return inventoryCount(resourceLocation(goal.item));
    case 'day_time':case 'rain':{
      const world=/** @type {{dimension?:string,time?:{dayTick:number}|null,weather?:{raining:boolean|null}}|null} */(observations.world().world);
      if(!world||world.dimension!==dimension)return null;
      if(goal.condition==='rain')return typeof world.weather?.raining==='boolean'?world.weather.raining:null;
      return world.time?.dayTick??null;
    }
    default:{
      const survival=/** @type {{foodObserved:boolean,healthObserved:boolean,food:number|null,health:number|null,
        experience?:{level:number}|null,dead:boolean}|null} */(observations.survival().survival);
      if(!survival||survival.dead)return null;
      if(goal.condition==='experience_level')return survival.experience?.level??null;
      if(goal.condition==='food')return survival.foodObserved?survival.food:null;
      return survival.healthObserved?survival.health:null;
    }
  }
}

/** 在当前操作的绝对期限内等待持有的游戏事实。只检查当下状态，不消费事件历史。
 * @param {Goal} goal @param {Context} context @param {Session} admitted @param {Ports} ports */
export async function waitForCondition(goal,context,admitted,ports){
  const {clock,signal,deadlineMonoMs}=context,start=clock.nowMonoMs();
  let checkedAt=start;
  function current(){
    const session=ports.getSession();
    checkedAt=clock.nowMonoMs();
    return !signal.aborted&&checkedAt<deadlineMonoMs&&session.state==='ready'&&!session.isolated&&
      session.sessionRef===admitted.sessionRef&&session.epoch===admitted.epoch&&session.dimensionRef===admitted.dimensionRef&&
      session.dimensionEpoch===admitted.dimensionEpoch&&session.executionGeneration===admitted.executionGeneration&&
      session.sessionRef===context.sessionRef&&session.epoch===context.epoch&&
      session.dimensionEpoch===context.dimensionEpoch&&session.executionGeneration===context.executionGeneration;
  }
  /** @param {'met'|'expired'|'session_changed'|'interrupted'|'timed_out'} conditionStatus @param {Reading} [observed] */
  function result(conditionStatus,observed=null){
    return createActionResult(conditionStatus==='met'?'achieved':'unmet',{condition:goal.condition,conditionStatus,observed,
      waitedMs:Math.max(0,Math.floor(Math.min(deadlineMonoMs,checkedAt)-start))});
  }
  while(current()){
    const value=observe(goal,ports,admitted.dimensionRef,signal);
    const met=value!==expired&&conditionMet(goal,value);
    if(!current())break;
    if(value===expired)return result('expired');
    if(met)return result('met',value);
    const next=Math.min(deadlineMonoMs,checkedAt+50);
    try{await clock.waitUntil(next,signal);}
    catch(error){if(!signal.aborted)throw error;checkedAt=clock.nowMonoMs();break;}
  }
  return result(checkedAt>=deadlineMonoMs?'timed_out':signal.aborted?'interrupted':'session_changed');
}
