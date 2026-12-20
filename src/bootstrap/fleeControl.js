import { createActionResult } from '../contracts/action-result.js';
import { fleeFields } from '../contracts/flee.js';
import { defaultWalkingDistance, isWalkingTarget } from '../contracts/walking.js';
import { horizontallyStill } from '../physics/walkingSteering.js';
import { walkingPolicy } from './walkingControl.js';

/** @typedef {import('../contracts/flee.js').FleeTarget} Goal */
/** @typedef {import('../contracts/flee.js').FleeObservations} Observations */
/** @typedef {import('../contracts/entity-observation.js').ObservedEntity} Entity */
/** @typedef {import('../contracts/walking.js').Point} Point */
/** @typedef {import('../contracts/kernel.js').ActionContext} Context */
/** @typedef {import('../contracts/action-result.js').ActionResult} Result */
/** @typedef {Parameters<typeof import('./followControl.js').createFollowControl>[0]} Ports */

const lost='无法确认全部原目标的当前位置，请重新观察。';
const incomplete='当前范围内的可见目标未能完整确认，请缩小范围或指定实体引用。';
const unsynced='脚位或移动状态尚未同步，请站稳后重试。';
const uncertain='移动写入或收尾未确认，请先核对角色位置。';
const maxTargets=fleeFields.entityRefs.maxItems;
const legRange=5,probeDistance=3,probeCount=32;

/** @param {Point} a @param {Point} b */
const gap=(a,b)=>Math.hypot(a.x-b.x,a.y-b.y,a.z-b.z);

/** @param {Point} point @param {readonly Point[]} targets */
const clearance=(point,targets)=>Math.min(...targets.map(target=>gap(point,target)));

/** @typedef {{x:number,z:number,initial:number,minimum:number}} Exit */
const directions=Array.from({length:probeCount},(_,i)=>({x:Math.cos(i*2*Math.PI/probeCount),z:Math.sin(i*2*Math.PI/probeCount)}));

/** 被多个目标围住时，短距离内可能无法立即增大最小间距。选一条与途中各目标最近距离最大的射线。
 * @param {Point} feet @param {Point[]} targets @param {number} initial @returns {Exit} */
function findExit(feet,targets,initial){
  let best={x:0,z:0,initial,minimum:-1};
  for(const {x,z} of directions){
    let minimum=Infinity;
    for(const point of targets){
      const dx=point.x-feet.x,dz=point.z-feet.z;
      const along=Math.max(0,dx*x+dz*z);
      minimum=Math.min(minimum,Math.hypot(dx-along*x,point.y-feet.y,dz-along*z));
    }
    if(minimum>best.minimum)best={x,z,initial,minimum};
  }
  return best;
}

/** 每段由实际地形和旅行成本选择脚位。穿出包围前保持方向，避免回到原点。
 * @param {Point} feet @param {Point[]} targets @param {number} distance @param {Exit|null} previous */
function landing(feet,targets,distance,previous){
  const safe=distance+defaultWalkingDistance,start=clearance(feet,targets);
  let best=start;
  for(const {x,z} of directions){
    best=Math.max(best,clearance({x:feet.x+probeDistance*x,y:feet.y,z:feet.z+probeDistance*z},targets));
  }
  const exit=previous&&start<=previous.initial&&start>=previous.minimum-Math.SQRT1_2?previous:
    best===start?findExit(feet,targets,start):null;
  // 给格心和绕行留出四分之一余量，最终距离仍按原值核实。
  const required=Math.min(safe,start+(best-start)*0.75);
  return {
    exit,range:legRange,
    // 任意水平点到最近格心的最大偏差是半个格面对角线。
    ...(exit?{within:(/** @type {Point} */ point)=>clearance(point,targets)>=exit.minimum-Math.SQRT1_2}:{}),
    /** @param {Point} point */
    accept(point){
      if(gap(feet,point)>legRange)return false;
      const next=clearance(point,targets);
      if(next>=safe)return true;
      if(exit)return (point.x-feet.x)*exit.x+(point.z-feet.z)*exit.z>=probeDistance*0.75;
      return next>start&&next>=required;
    }
  };
}

/** @param {Ports} ports */
export function createFleeControl(ports){
  /** @param {Goal} goal @param {Context} context @param {Observations} observations @returns {Promise<Result>} */
  async function flee(goal,context,observations){
    const {signal,clock,deadlineMonoMs}=context;
    const scope=ports.player()?.scope,dimension=ports.getSession().dimensionRef;
    /** @type {Map<string,string>} */const selected=new Map();
    /** @type {Point|null} */let position=null;
    /** @type {string|null} */let failure=null;
    /** @type {Exit|null} */let previous=null;
    let sent=false,moved=false,stepping=false;
    /** @param {string|null} message @param {boolean} [unknown] */
    function finish(message,unknown=false){
      const point=position;
      /** @param {boolean} unconfirmed */
      function report(unconfirmed){
        const arrived=!unconfirmed&&message===null;
        return createActionResult(unconfirmed?'unknown':arrived?'achieved':moved?'partial':'unmet',
          {arrived,position:point,sentToServer:sent,message:unconfirmed?uncertain:
            arrived?'已站稳，与全部目标的距离均达到 '+goal.distance+' 格。':message});
      }
      const first=report(unknown);
      return createActionResult(first.outcome,first.data,cleanup=>report(unknown||cleanup.status!=='settled'||
        cleanup.unknownEffects===null||cleanup.unknownEffects.length>0));
    }
    function endReason(){
      if(clock.nowMonoMs()>=deadlineMonoMs||signal.reason==='deadline')return '逃离已到期，请查看角色位置。';
      if(signal.aborted||!ports.validate(context).valid)return '逃离已停止。';
      return null;
    }
    /** @param {string} reason */
    function stop(reason){failure=reason;return null;}

    // 种类查询可以补入新成员。已选实例离开查询球后仍按原引用核实，不能从集合中悄悄移除。
    function sample(){
      if(failure)return null;
      const reason=endReason();
      if(reason)return stop(reason);
      const actor=ports.player(),session=ports.getSession();
      if(!scope||!dimension||!actor||actor.scope!==scope||actor.deathObserved||!actor.coverage.player||
        !actor.position.replyCompleted||session.state!=='ready'||session.isolated||session.dimensionRef!==dimension){
        position=null;return stop(unsynced);
      }
      const {x,y,z}=actor.position.position;
      if(x===null||y===null||z===null||![x,y,z].every(Number.isFinite))return stop(unsynced);
      const feet={x,y,z};
      /** @type {Map<string,Entity>} */const rows=new Map();
      if(goal.species){
        const cursors=new Set();
        let cursor;
        do{
          const issue=endReason();
          if(issue)return stop(issue);
          const page=observations.list({shape:'sphere',radius:goal.range,species:goal.species,limit:maxTargets,
            ...(cursor?{cursor}:{})},signal,'feet');
          // 空页可能只检查了其他种类。只有截断本身造成的未决才可以继续读。
          const more=page.nextCursor&&page.coverage.truncated&&page.coverage.reasons.length===1&&
            page.coverage.reasons[0]==='truncated';
          if(page.dimension!==dimension||page.status==='inconclusive'&&!more)return stop(incomplete);
          for(const row of page.entities){
            if(row.species!==goal.species||rows.has(row.entityRef)||rows.size>=maxTargets)return stop(incomplete);
            rows.set(row.entityRef,row);
          }
          cursor=page.nextCursor;
          if(!cursor){
            if(!page.coverage.complete||page.coverage.truncated)return stop(incomplete);
            break;
          }
          if(cursors.has(cursor)||cursors.size>=maxTargets)return stop(incomplete);
          cursors.add(cursor);
        }while(cursor);
      }
      for(const ref of goal.entityRefs??selected.keys()){
        if(rows.has(ref))continue;
        const issue=endReason();
        if(issue)return stop(issue);
        const seen=observations.read(ref,signal);
        if(seen.status!=='observed'||seen.dimension!==dimension||seen.entity?.entityRef!==ref)return stop(lost);
        rows.set(ref,seen.entity);
      }
      if(!rows.size)return stop('范围内没有可确认的目标，请重新观察。');
      if(rows.size>maxTargets)return stop(incomplete);
      for(const [ref,row] of rows){
        const distance=gap(feet,row.position);
        if(!Number.isFinite(distance)||!['mob','player','vehicle'].includes(row.category)||
          selected.has(ref)&&selected.get(ref)!==row.species)return stop(lost);
        if(goal.entityRefs&&!selected.has(ref)&&distance>goal.range)return stop('指定目标超出本次选取范围。');
        selected.set(ref,row.species);
      }
      const issue=endReason();
      return issue?stop(issue):{feet,actor,rows};
    }

    try{
      while(true){
        const observed=sample();
        if(!observed)return finish(failure??lost);
        const {feet,actor,rows}=observed,targets=[...rows.values()].map(row=>row.position);
        const motion=ports.motion(),last=motion.lastSent;
        if(!last||motion.disposed||motion.uncertain||![last.x,last.y,last.z].every(Number.isFinite))return finish(unsynced,motion.uncertain);
        position={x:last.x,y:last.y,z:last.z};
        const {velocity,sampledMonoMs:stamp,source}=actor.position,now=clock.nowMonoMs();
        if(source!=='physics'||stamp===null||!Number.isFinite(stamp)||now<stamp||
          now-stamp>=walkingPolicy.sampleLifetimeMs)return finish(unsynced);
        const stable=last.onGround&&!motion.lastSentSneaking&&!motion.lastSentSprinting&&(!motion.pending||motion.stationaryReminder)&&
          velocity.x!==null&&velocity.y!==null&&velocity.z!==null&&Number.isFinite(velocity.y)&&
          horizontallyStill({x:velocity.x,y:velocity.y,z:velocity.z});
        if(stable){
          if(!isWalkingTarget(feet)||gap(feet,position)>defaultWalkingDistance||
            !ports.planner.arrived(feet,context))return finish(endReason()??unsynced);
          const issue=endReason();
          if(issue)return finish(issue);
          if(clock.nowMonoMs()-stamp>=walkingPolicy.sampleLifetimeMs)return finish(unsynced);
          if(clearance(feet,targets)>=goal.distance&&clearance(position,targets)>=goal.distance)return finish(null);
          let shifted=false;
          function current(){
            if(shifted)return false;
            const next=sample();
            if(!next)return false;
            shifted=next.rows.size!==rows.size||[...rows].some(([ref,row])=>{
              const updated=next.rows.get(ref);
              return !updated||gap(row.position,updated.position)>1;
            });
            return !shifted;
          }
          const {exit,...stance}=landing(feet,targets,goal.distance,previous);
          stepping=true;
          const step=await ports.reach(feet,context,{...stance,current});
          const result=/** @type {{position:Point|null,sentToServer:boolean,message:string|null}} */(step.data);
          sent||=result.sentToServer;
          position=result.position;
          moved||=result.sentToServer&&!!position&&gap(feet,position)>0;
          stepping=false;
          if(step.outcome==='unknown')return finish(uncertain,true);
          const stopped=endReason()??failure;
          if(stopped)return finish(stopped);
          if(!shifted&&step.outcome!=='achieved')return finish(result.message??unsynced);
          previous=shifted?null:exit;
        }
        await clock.waitUntil(Math.min(deadlineMonoMs,clock.nowMonoMs()+walkingPolicy.frameMs),signal);
      }
    }catch{return finish(endReason()??failure??lost,stepping);}
  }
  return Object.freeze({flee});
}
