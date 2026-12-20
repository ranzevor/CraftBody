import { createActionResult } from '../contracts/action-result.js';
import { isWalkingTarget, walkingHeightTolerance } from '../contracts/walking.js';
import { horizontallyStill } from '../physics/walkingSteering.js';
import { atWalkingGoal } from '../world/walkingPath.js';
import { walkingPolicy } from './walkingControl.js';

/** @typedef {import('../contracts/patrol.js').PatrolTarget} Goal */
/** @typedef {import('../contracts/walking.js').Point} Point */
/** @typedef {import('../contracts/kernel.js').ActionContext} Context */
/** @typedef {import('../contracts/action-result.js').ActionResult} Result */
/** @typedef {typeof import('./walkingControl.js').createWalkingControl} Walking */
/** @typedef {Pick<Parameters<Walking>[0],'player'|'getSession'|'motion'|'validate'|'planner'>&
 * Pick<ReturnType<Walking>,'reach'>} Ports */

const unsynced='当前脚位或移动状态未同步，请站稳后重试。';
const outside='角色已在巡逻范围外，请核对中心和半径。';
const uncertain='移动写入或收尾未确认，请先检查角色位置。';
const blocked='未能在巡逻点站稳，请检查地面和路线。';

/** @param {import('../contracts/player-position.js').PlayerVelocityBaseline} p @returns {p is Point} */
function complete(p){return Number.isFinite(p.x)&&Number.isFinite(p.y)&&Number.isFinite(p.z);}

/** 从西北角出发，四边向内取格心，给转向和停稳留出空间。
 * @param {Point} center @param {Goal} goal */
function waypoints(center,goal){
  const half=goal.radius/2,y=Math.round(center.y*2)/2;
  const west=Math.ceil(center.x-half-0.5)+0.5,east=Math.floor(center.x+half-0.5)+0.5;
  const north=Math.ceil(center.z-half-0.5)+0.5,south=Math.floor(center.z+half-0.5)+0.5;
  const nw={x:west,y,z:north},ne={x:east,y,z:north},se={x:east,y,z:south},sw={x:west,y,z:south};
  return goal.route==='clockwise'?[nw,ne,se,sw]:[nw,sw,se,ne];
}

/** @param {Ports} ports */
export function createPatrolControl(ports){
  /** @param {Goal} goal @param {Context} context @returns {Promise<Result>} */
  async function patrol(goal,context){
    const {signal,clock,deadlineMonoMs}=context;
    /** @type {Point|null} */let position=null;
    /** @type {string|null} */let failure=null;
    let sent=false,moved=false,stepping=false,legs=0;
    /** @param {string|null} message @param {boolean} [unknown] */
    function finish(message,unknown=false){
      const point=position;
      const progress=legs?'已巡逻 '+Math.floor(legs/4)+' 圈'+(legs%4?'，本圈已走完 '+(legs%4)+'/4 段':'')+'。':'';
      /** @param {boolean} lost */
      function report(lost){
        const arrived=!lost&&message===null;
        return createActionResult(lost?'unknown':arrived?'achieved':moved?'partial':'unmet',
          {arrived,position:point,sentToServer:sent,message:progress+(lost?uncertain:message??'')});
      }
      const first=report(unknown);
      return createActionResult(first.outcome,first.data,cleanup=>report(unknown||cleanup.status!=='settled'||
        cleanup.unknownEffects===null||cleanup.unknownEffects.length>0));
    }
    function endReason(){
      if(clock.nowMonoMs()>=deadlineMonoMs||signal.reason==='deadline')return '巡逻已到期，请查看最后的位置。';
      if(signal.aborted||!ports.validate(context).valid)return '巡逻已停止。';
      return null;
    }
    try{
      const reason=endReason();
      if(reason)return finish(reason);
      const start=ports.player(),dimension=ports.getSession().dimensionRef;
      if(!start?.scope||!dimension||!complete(start.position.position))return finish(unsynced);
      const {scope,position:initial}=start,origin=start.position.position;
      const center={x:goal.centerX??origin.x,y:goal.centerY??origin.y,z:goal.centerZ??origin.z};
      /** @param {Point} p */
      const within=p=>Math.hypot(p.x-center.x,p.y-center.y,p.z-center.z)<=goal.radius;
      const route=waypoints(center,goal);
      if(Math.abs(route[0].y-center.y)>walkingHeightTolerance||!route.every(isWalkingTarget))
        return finish('巡逻点超出可步行范围，请核对中心位置。');

      function observe(){
        failure??=endReason();
        if(failure)return null;
        const actor=ports.player(),session=ports.getSession(),motion=ports.motion();
        if(motion.uncertain){failure=uncertain;return null;}
        if(!actor||actor.scope!==scope||actor.deathObserved||!actor.coverage.player||
          session.isolated||session.state!=='ready'||session.dimensionRef!==dimension||
          actor.position.lastCorrection!==initial.lastCorrection||actor.position.lastVelocityInput!==initial.lastVelocityInput||
          actor.position.source!=='physics'||!actor.position.replyCompleted||!complete(actor.position.position)||
          motion.disposed||!motion.lastSent||!complete(motion.lastSent)){
          position=null;failure=unsynced;return null;
        }
        const feet=actor.position.position,{x,y,z}=motion.lastSent;
        position={x,y,z};
        if(!within(feet)||!within(position)){failure=outside;return null;}
        return {feet,written:position,motion,physical:actor.position};
      }
      const current=()=>observe()!==null;
      function standing(){
        const sample=observe();
        if(!sample)return null;
        const {motion,physical}=sample,{velocity,sampledMonoMs:stamp}=physical,now=clock.nowMonoMs();
        if(stamp===null||stamp>now||now-stamp>=walkingPolicy.sampleLifetimeMs||
          !motion.lastSent?.onGround||motion.lastSentSneaking||motion.lastSentSprinting||
          motion.pending&&!motion.stationaryReminder||!complete(velocity)||!horizontallyStill(velocity)){
          failure=unsynced;return null;
        }
        return {...sample,stamp};
      }
      let sample=standing();
      if(!sample||sample.physical.revision!==initial.revision)return finish(failure??unsynced,failure===uncertain);
      // 到达首角只完成进场。每段都由原上下文步行并独立确认，折返原位不能代替走完四段。
      for(let index=0;;index++){
        const target=route[index%route.length];
        const atStart=index===0&&atWalkingGoal(sample.feet,target);
        if(!atStart){
          stepping=true;
          const step=await ports.reach(target,context,{range:0,within,current,
            accept:p=>p.x===target.x&&p.y===target.y&&p.z===target.z});
          const data=/** @type {{arrived:boolean,position:Point|null,sentToServer:boolean,message:string|null}} */(step.data);
          sent||=data.sentToServer;
          position=data.position;
          stepping=false;
          if(step.outcome==='unknown'||failure===uncertain)return finish(uncertain,true);
          moved||=step.outcome==='partial'||data.sentToServer&&!!position&&
            (position.x!==sample.written.x||position.y!==sample.written.y||position.z!==sample.written.z);
          const issue=endReason()??failure;
          if(issue)return finish(issue);
          if(step.outcome!=='achieved')return finish(data.message??blocked);
          if(!data.arrived||!data.sentToServer||!data.position||!atWalkingGoal(data.position,target))return finish(blocked);
        }
        if(!current()||!ports.planner.arrived(target,context))return finish(endReason()??failure??blocked,failure===uncertain);
        const after=standing();
        if(!after)return finish(failure??unsynced,failure===uncertain);
        if(!atWalkingGoal(after.feet,target)||!atWalkingGoal(after.written,target)||
          !atStart&&(after.physical.revision<=sample.physical.revision||after.stamp<=sample.stamp))return finish(blocked);
        sample=after;
        legs=index;
        if(goal.laps!==undefined&&legs===goal.laps*route.length)return finish(null);
      }
    }catch{return finish(endReason()??failure??unsynced,stepping||failure===uncertain);}
  }
  return Object.freeze({patrol});
}
