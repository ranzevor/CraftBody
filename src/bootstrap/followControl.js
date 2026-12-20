import { createActionResult } from '../contracts/action-result.js';
import { defaultWalkingDistance, isWalkingTarget } from '../contracts/walking.js';
import { horizontallyStill } from '../physics/walkingSteering.js';
import { walkingPolicy } from './walkingControl.js';

/** @typedef {import('../contracts/follow.js').FollowTarget} Goal */
/** @typedef {import('../contracts/follow.js').FollowObservations} Observations */
/** @typedef {import('../contracts/walking.js').Point} Point */
/** @typedef {import('../contracts/kernel.js').ActionContext} Context */
/** @typedef {import('../contracts/action-result.js').ActionResult} Result */
/** @typedef {typeof import('./walkingControl.js').createWalkingControl} Walking */
/** @typedef {Pick<Parameters<Walking>[0],'player'|'getSession'|'motion'|'validate'|'planner'>&
 * Pick<ReturnType<Walking>,'reach'>} Ports */

const lost='当前无法确认原目标的位置，请重新观察。';
const expired='原实体引用已失效，请重新选择跟随目标。';
const stopped='跟随已停止。';
const timedOut='跟随已到期，请查看最后的位置。';
const unsynced='当前脚位、着地或移动状态尚未同步。';
const uncertain='移动写入或收尾未确认，请先检查角色位置。';

/** @param {Point} a @param {Point} b */
const gap=(a,b)=>Math.hypot(a.x-b.x,a.y-b.y,a.z-b.z);

/** 最近选择只执行一次。后续各段仅通过原引用重新观察，不能换成另一只同名生物。
 * @param {Goal} goal @param {Observations} observations @param {Context} context */
function resolveTarget(goal,observations,context){
  if(goal.entityRef)return goal.entityRef;
  if(!goal.nearest)return null;
  const {signal,clock,deadlineMonoMs}=context;
  let cursor;
  const visited=new Set();
  do{
    if(signal.aborted||clock.nowMonoMs()>=deadlineMonoMs)return null;
    const page=observations.list({shape:'sphere',species:goal.nearest,radius:goal.range,limit:1,
      ...(goal.name!==undefined?{name:goal.name}:{}),
      ...(cursor?{cursor}:{})},signal,'feet');
    const first=page.entities[0];
    if(first)return first.species===goal.nearest&&(goal.name===undefined||first.name===goal.name)?first.entityRef:null;
    cursor=page.nextCursor;
    if(!cursor||visited.has(cursor))return null;
    visited.add(cursor);
  }while(cursor);
  return null;
}

/** @param {Ports} ports */
export function createFollowControl(ports){
  /** @param {Goal} goal @param {Context} context @param {Observations} observations @returns {Promise<Result>} */
  async function follow(goal,context,observations){
    const {signal,clock,deadlineMonoMs}=context;
    const start=ports.player(),scope=start?.scope;
    const dimension=ports.getSession().dimensionRef;
    /** @type {Point|null} */let position=null;
    /** @type {string|null} */let failure=null;
    let sent=false,moved=false,stepping=false;
    /** @param {string|null} message @param {boolean} [unknown] */
    function finish(message,unknown=false){
      const point=position;
      /** @param {boolean} unconfirmed */
      function report(unconfirmed){
        const arrived=!unconfirmed&&message===null;
        return createActionResult(unconfirmed?'unknown':arrived?'achieved':moved?'partial':'unmet',
          {arrived,position:point,sentToServer:sent,message:unconfirmed?uncertain:arrived?'已在保持距离内连续站稳 '+goal.holdMs+' 毫秒。':message});
      }
      const initial=report(unknown);
      return createActionResult(initial.outcome,initial.data,cleanup=>report(unknown||cleanup.status!=='settled'||
        cleanup.unknownEffects===null||cleanup.unknownEffects.length>0));
    }
    function endReason(){
      if(clock.nowMonoMs()>=deadlineMonoMs||signal.reason==='deadline')return timedOut;
      if(signal.aborted||!ports.validate(context).valid)return stopped;
      return null;
    }
    try{
      const reason=endReason();
      if(reason||!scope||!dimension)return finish(reason??unsynced);
      const ref=resolveTarget(goal,observations,context);
      if(!ref)return finish(endReason()??lost);
      /** @type {string|null} */let species=null;
      function target(){
        if(failure)return null;
        failure=endReason();
        if(failure)return null;
        const actor=ports.player(),session=ports.getSession();
        if(!actor||actor.scope!==scope||actor.deathObserved||!actor.coverage.player||!actor.position.replyCompleted||
          session.isolated||session.state!=='ready'||session.dimensionRef!==dimension){
          failure=unsynced;position=null;return null;
        }
        const seen=observations.read(/** @type {string} */(ref),signal),row=seen.entity;
        if(seen.status!=='observed'||seen.dimension!==dimension||!row||row.entityRef!==ref||
          !['mob','player','vehicle'].includes(row.category)||species!==null&&row.species!==species||
          goal.nearest&&row.species!==goal.nearest){
          failure=seen.status==='expired'?expired:lost;return null;
        }
        species=row.species;
        const p=actor.position.position;
        if(p.x===null||p.y===null||p.z===null||![p.x,p.y,p.z,row.position.x,row.position.y,row.position.z].every(Number.isFinite)){
          failure=unsynced;return null;
        }
        const feet={x:p.x,y:p.y,z:p.z};
        if(gap(feet,row.position)>goal.range){failure='目标已超过本次跟随范围。';return null;}
        return {actor,feet,point:row.position};
      }
      let since=0,lastSample=-Infinity;
      while(true){
        const sample=target();
        if(!sample)return finish(failure??lost);
        const {actor,feet,point}=sample,motion=ports.motion();
        if(!motion.lastSent||motion.disposed||motion.uncertain)return finish(unsynced,motion.uncertain);
        position={x:motion.lastSent.x,y:motion.lastSent.y,z:motion.lastSent.z};
        const velocity=actor.position.velocity,now=clock.nowMonoMs(),stamp=actor.position.sampledMonoMs;
        if(actor.position.source!=='physics'||stamp===null||!Number.isFinite(stamp)||now<stamp||now-stamp>=walkingPolicy.sampleLifetimeMs)
          return finish(unsynced);
        const stable=motion.lastSent.onGround&&!motion.lastSentSneaking&&!motion.lastSentSprinting&&(!motion.pending||motion.stationaryReminder)&&
          velocity.x!==null&&velocity.y!==null&&velocity.z!==null&&
          horizontallyStill({x:velocity.x,y:velocity.y,z:velocity.z});
        if(!stable||gap(feet,point)<=goal.distance){
          if(stable&&gap(position,point)<=goal.distance&&isWalkingTarget(feet)&&ports.planner.arrived(feet,context)){
            const issue=endReason();
            if(issue)return finish(issue);
            if(stamp<lastSample||clock.nowMonoMs()-stamp>=walkingPolicy.sampleLifetimeMs)return finish(unsynced);
            if(stamp-lastSample>=walkingPolicy.sampleLifetimeMs)since=now;
            lastSample=stamp;
            if(goal.holdMs!==undefined&&stamp-since>=goal.holdMs)return finish(null);
          }else lastSample=-Infinity;
          await clock.waitUntil(Math.min(deadlineMonoMs,now+walkingPolicy.frameMs),signal);
          continue;
        }
        lastSample=-Infinity;
        let shifted=false;
        const allowance=goal.distance-defaultWalkingDistance;
        const current=()=>{
          if(shifted)return false;
          const observed=target();
          if(!observed)return false;
          const shift=gap(observed.point,point);
          shifted=shift>allowance||shift>0&&gap(observed.feet,observed.point)<=goal.distance;
          return !shifted;
        };
        stepping=true;
        const step=await ports.reach({...point,y:Math.round(point.y*2)/2},context,{
          range:goal.distance,accept:p=>gap(p,point)<=allowance,current});
        const result=/** @type {{position:Point|null,sentToServer:boolean,message:string|null}} */(step.data);
        sent||=result.sentToServer;
        position=result.position;
        moved||=result.sentToServer&&!!position&&gap(feet,position)>0;
        stepping=false;
        if(step.outcome==='unknown')return finish(uncertain,true);
        const issue=endReason()??failure;
        if(issue)return finish(issue);
        if(!shifted&&step.outcome!=='achieved')return finish(result.message??unsynced);
        await clock.waitUntil(Math.min(deadlineMonoMs,clock.nowMonoMs()+walkingPolicy.frameMs),signal);
      }
    }catch{return finish(endReason()??failure??lost,stepping);}
  }
  return Object.freeze({follow});
}
