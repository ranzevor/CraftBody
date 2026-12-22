import { swimFrame } from '../physics/swimSteering.js';
import { canEstimateDive, canFloat, lowSwimAir, swimAir, swimFrameMs, swimLift, swimSettleTicks } from '../world/swimPath.js';
import { walkingStops } from '../contracts/walking.js';
import { createMotionReceipts } from '../application/motionActions.js';
import { createActionResult } from '../contracts/action-result.js';
import { approaching, upstreamGlide, coastMultiplier, coastPosition, horizontallyStill, reachedWaypoint, walkDirection, walkingSteering, wadingProfile } from '../physics/walkingSteering.js';
import { createMovementPolicy } from '../safety/movement.js';
import { createMovementWatchdog } from '../safety/movementWatchdog.js';
import { atWalkingGoal } from '../world/walkingPath.js';

/** @typedef {import('../contracts/kernel.js').ActionContext} Context */
/** @typedef {import('../contracts/kernel.js').PositionObservation} Observation */
/** @typedef {import('../contracts/player-entity.js').PlayerEntitySnapshot} Player */
/** @typedef {import('../contracts/walking.js').Point} Point */
/** @typedef {import('../contracts/action-result.js').ActionResult} Result */
/** @typedef {Readonly<{result:import('../contracts/player-physics.js').PlayerPhysicsTickResult,sendPromise:Promise<import('../application/motionActions.js').MotionReceipt>|null}>} Tick */
/** @typedef {Readonly<{
 * planner:import('../contracts/walking.js').WalkingPlanner & {waterSpeed?:(player:Player)=>number|null},
 * getSession:()=>import('../contracts/kernel.js').SessionSnapshot,player:()=>Player|null,
 * motion:ReturnType<typeof import('../physics/playerMotionSamples.js').createPlayerMotionSamples>['inspect'],
 * validate:(context:Context)=>import('../contracts/kernel.js').ContextValidationResult,
 * controls:Pick<ReturnType<typeof import('../scheduler/controlArbiter.js').createControlArbiter>['controlPort'],'acquire'|'applyFor'|'release'|'validateLease'>,
 * subscribe:(listener:(note:Tick)=>void)=>()=>void,
 * contributed:ReturnType<typeof import('../physics/playerControlInput.js').createPlayerControlInput>['contributed'],
 * nextRevision:()=>number,maxInputDurationMs:number,
 * own:(context:Context,release:()=>void)=>void,disown:(context:Context)=>void
 * }>} Ports */

// 每个输入仅供一次 20 Hz 物理步进。三个周期无可信样本即停止，不追补缺失的帧。
export const walkingPolicy=Object.freeze({
  frameMs:swimFrameMs,sampleLifetimeMs:150,stableFrames:swimSettleTicks,...walkingSteering,
  travel:createMovementPolicy({windowMs:1500,minimumDisplacementBlocks:0.25}),
  swimming:createMovementPolicy({windowMs:2000,minimumDisplacementBlocks:0.16}),
  wading:createMovementPolicy({windowMs:2000,minimumDisplacementBlocks:0.2}),
  approach:createMovementPolicy({windowMs:2000,minimumDisplacementBlocks:0.05})
});
const resources=Object.freeze(/** @type {const} */(['motion','view']));
const interrupted='步行已停止，请查看角色位置。';
const uncertain='步行写入或收尾未确认，请先查看角色位置。';
const unavailable='当前脚位或移动状态未同步，请站稳后重试。';
const elapsed='步行已到期限，请检查剩余路程并调整时限。';
const {gap,noInput,noWrite,noSample,correction,pushed,noGround,blocked,stalled}=walkingStops;
const noWork={activeIntervals:()=>[],currentActivity:()=>({active:false,hardDeadlineMonoMs:null})};

/** @param {Point} position */
function point({x,y,z}){return {x,y,z};}

/** @param {Player['position']['velocity']} vector @returns {vector is Point} */
function complete(vector){return [vector.x,vector.y,vector.z].every(Number.isFinite);}

/** @param {Ports} ports */
export function createWalkingControl(ports){
  const {controls,planner}=ports;
  /** @type {null|(()=>void)} */let active=null;

  /** @param {import('../contracts/walking.js').WalkingTarget} target @param {Context} context
   * @param {import('../contracts/walking.js').WalkingStance} [stance] @returns {Promise<Result>} */
  async function reach(target,context,stance){
    /** @param {string} message */
    const refused=message=>createActionResult('unmet',{arrived:false,position:null,sentToServer:false,message});
    if(active||!ports.validate(context).valid)return refused(interrupted);
    const actor=ports.player();
    if(!actor)return refused(unavailable);
    const {scope,position:start}=actor;
    if(target.mode==='rail'||target.mode==='boat'||target.mode==='horse'||target.mode==='camel')return refused(unavailable);
    let crossing=target.mode&&target.mode!=='walk'?target.mode:null;
    if(crossing&&!planner.wadingStep)return refused('当前角色没有浅水路线入口。');
    const plan=planner.plan(target,context,stance);
    if(!plan.route&&(crossing==='water'||crossing==='water_only')){
      if(plan.waterIssue==='lowAir')return refused('剩余氧气不足，请先浮出水面换气，再查看路线。');
      if(plan.waterIssue==='breathingTime')return refused('下潜所需的水下呼吸或潮涌能量时长不足，请补足效果后重试。');
    }
    if(!plan.route)return refused(plan.reason==='not_loaded'?'路线所在区块未加载，请靠近后重试。':
      plan.reason==='expired'||plan.reason==='not_synced'?unavailable:crossing?
        '未找到符合到达条件的水路，请检查水深、水流、呼吸效果和停靠脚位。':'未找到可通行的地面路线，请调整目标。');
    const within=stance?.within,stages=plan.stages,stream=plan.upstream,channelLevel=stream?.surface;
    const bend=plan.bend;
    if(bend&&(!crossing||stages||stance||stream||!planner.bendStep))return refused(unavailable);
    let stageIndex=0,level=plan.surface,route=plan.route;
    if(stages){
      if(!stages.length||stream||!planner.advanceWaterStage||!planner.swimStep||!crossing||crossing==='wade'||stance||
        crossing==='water_only'&&stages.some(stage=>stage.target.mode!=='water_only'))return refused(unavailable);
      const first=stages[0];
      target=first.target;crossing=first.target.mode;level=first.surface;route=first.route;
    }
    if(level!==undefined&&(!crossing||!planner.swimStep))return refused(unavailable);
    if(stance){
      const end=route.at(-1);
      if(!end||!stance.current())return refused('交互目标或窗口已改变，请重新查看。');
      target=end;
    }
    const baseline=ports.motion();
    if(!baseline.lastSent||baseline.uncertain||baseline.disposed||
      start.source!=='physics'||!start.replyCompleted)return refused(unavailable);
    if(baseline.pending&&(!baseline.stationaryReminder||!complete(start.velocity)||!horizontallyStill(start.velocity)))
      return refused('上一帧移动还未确认，请检查角色位置。');
    const initial=baseline.lastSent;
    /** @type {Point} */let stageStart=initial;
    let stageMoved=false;
    const acquired=controls.acquire(resources,context);
    if(acquired.status!=='granted')return refused('移动或视角正在使用，请稍后重试。');
    const {lease}=acquired,{clock}=context;
    // 规划交互站位可能跨越多个物理周期。先在原脚位取得新的着地样本，再开始有输入的移动阶段。
    const syncOrigin=route.length>0&&(!!stance||baseline.stationaryReminder||
      complete(start.velocity)&&horizontallyStill(start.velocity)&&start.sampledMonoMs!==null&&
      clock.nowMonoMs()>=start.sampledMonoMs+walkingPolicy.frameMs);
    const receipts=createMotionReceipts();
    return new Promise(resolve=>{
      let ended=false,owned=false,inFlight=false,issued=false,forward=false,precision=false;
      let index=0,stable=0,moved=false,rescuing=false,returning=false,needsAir=false;
      let bypass=false,replanned=false;
      /** @type {typeof baseline|null} */let lastMotion=null;
      /** @type {Point|null} */let position=point(initial);
      /** @type {Observation} */let sample;
      /** @type {ReturnType<typeof createMovementWatchdog>|null} */let watchdog=null;
      /** @type {()=>void} */let unsubscribe=()=>{};
      const cancel=()=>finish(clock.nowMonoMs()>=context.deadlineMonoMs?elapsed:interrupted);
      /** @param {string|null} message @param {boolean} [unknown] */
      function finish(message,unknown=false){
        if(ended)return;
        ended=true;
        active=null;
        context.signal.removeEventListener('abort',cancel);
        watchdog?.writePort.dispose();
        unsubscribe();
        const released=controls.release(lease,context);
        if(owned)ports.disown(context);
        unknown||=inFlight||receipts.uncertain()||'reason' in released&&released.reason==='writeUncertain';
        /** @param {boolean} lost @returns {Result} */
        function result(lost){
          const arrived=!lost&&message===null;
          return createActionResult(lost?'unknown':arrived?'achieved':moved?'partial':'unmet',
            {arrived,position,sentToServer:receipts.sent(),message:lost?uncertain:message});
        }
        const first=result(unknown);
        resolve(createActionResult(first.outcome,first.data,cleanup=>
          result(unknown||cleanup.status!=='settled'||cleanup.unknownEffects===null||cleanup.unknownEffects.length>0)));
      }
      function targetCurrent(){
        if(!stance||stance.current())return true;
        finish('交互目标或窗口已改变，请重新查看。');
        return false;
      }
      /** @returns {Player|null} */
      function current(checkTarget=true){
        if(ended)return null;
        const player=ports.player(),session=ports.getSession();
        if(!player||player.scope!==scope||player.deathObserved||!player.coverage.player||session.state!=='ready'||session.isolated||
          !ports.validate(context).valid||!controls.validateLease(lease,context,resources).valid){
          position=null;
          cancel();
          return null;
        }
        if(player.position.lastCorrection!==start.lastCorrection||!player.position.replyCompleted||
          player.position.lastVelocityInput!==start.lastVelocityInput){
          position=null;
          finish(player.position.lastCorrection!==start.lastCorrection||!player.position.replyCompleted?correction:pushed);
          return null;
        }
        return !checkTarget||targetCurrent()?player:null;
      }
      /** 只使用已写出的坐标。位置时效始于物理采样，写出等待不延长时效。
       * @param {Player} player */
      function record(player){
        const now=clock.nowMonoMs(),motion=ports.motion(),physical=player.position;
        const next=motion.prediction;
        if(!motion.lastSent||motion.uncertain||motion.pending||motion.disposed||physical.source!=='physics'||
          physical.sampledMonoMs===null||physical.sampledMonoMs>now){
          finish(unavailable,motion.uncertain||motion.pending);
          return false;
        }
        if(now>=physical.sampledMonoMs+walkingPolicy.sampleLifetimeMs||sample&&now>=(sample.coverage?.validUntilMonoMs??0)){
          finish(now>=context.deadlineMonoMs?elapsed:gap);
          return false;
        }
        if(!next||next===lastMotion?.prediction||next.x!==physical.position.x||next.y!==physical.position.y||
          next.z!==physical.position.z||sample&&physical.revision<=sample.stateRevision||
          !sample&&lastMotion&&physical.revision<=start.revision){
          finish(noSample);
          return false;
        }
        // 未生成包的静止步也应被本帧签发器实际采过，不能沿用失效输入的旧预测。
        lastMotion=motion;
        position=point(motion.lastSent);
        moved||=position.x!==initial.x||position.y!==initial.y||position.z!==initial.z;
        stageMoved||=position.x!==stageStart.x||position.y!==stageStart.y||position.z!==stageStart.z;
        sample={value:position,reason:null,sampledMonoMs:now,stateRevision:physical.revision,
          epoch:context.epoch,dimensionEpoch:context.dimensionEpoch,coverage:{
            validFromMonoMs:now,validUntilMonoMs:Math.min(context.deadlineMonoMs,physical.sampledMonoMs+walkingPolicy.sampleLifetimeMs),
            continuityRef:context.operationRef}};
        if(watchdog&&!watchdog.writePort.recordPosition(sample).valid){finish(unavailable);return false;}
        return true;
      }
      function monitor(){
        watchdog?.writePort.dispose();
        watchdog=createMovementWatchdog({policy:precision?walkingPolicy.approach:
          level!==undefined||channelLevel!==undefined||bend?walkingPolicy.swimming:crossing?walkingPolicy.wading:walkingPolicy.travel,
          clock,getScope:ports.getSession,validateContext:ports.validate,currentPosition:()=>sample,
          workPort:noWork,canFinish:()=>ended,onFailure:reason=>finish(
            reason==='movementExpired'||clock.nowMonoMs()>=context.deadlineMonoMs?elapsed:
            reason==='insufficientDisplacement'?stalled:reason==='positionCoverageMissing'||
            reason==='positionCoverageEnded'?gap:unavailable)});
        if(!watchdog.writePort.start(context).valid)cancel();
      }
      // 路面复核本身也需要时间，跨过旧窗口或采样期限后不能重新开始微调。
      function live(){
        if(!watchdog?.readPort.check().valid)return false;
        const player=current();
        if(!player)return false;
        if(player.position.revision!==sample.stateRevision){finish(noSample);return false;}
        return true;
      }
      // 氧气回包可能夹在控制帧与移动写出回执之间。先锁存自救，不能再把到达原水底记为成功。
      /** @param {Player} player */
      function ascend(player,obstruction=false){
        if(!obstruction)bypass=false;
        needsAir||=swimAir(player)!==null;
        if(rescuing)return true;
        if(watchdog&&!live())return false;
        rescuing=true;precision=false;stable=0;
        if(watchdog)monitor();
        return !ended;
      }
      /** @param {Point} sent */
      function turnStep(sent){
        const step=planner.bendStep?.(context,route,sent,returning);
        if(!step||!live()||returning&&!step.returning)return null;
        if(step.returning&&!returning){
          if(!moved||!receipts.sent())return null;
          returning=true;precision=false;stable=0;
          monitor();
        }
        if(!step.forward&&!step.jump&&!precision&&!ended){precision=true;monitor();}
        return ended?null:step;
      }
      /** 仅在原行动仍然有效时沿已核准的下游通道撤回。每次发帧和回执都重新核对水柱与挡块。
       * @param {Point} sent */
      function retreatStep(sent){
        if(channelLevel===undefined||!moved||!receipts.sent()||!live())return null;
        const step=planner.streamRetreat?.(context,route,sent);
        if(!step||!live())return null;
        if(!returning){
          returning=true;precision=false;stable=0;
          monitor();
        }
        return ended?null:step;
      }
      /** @param {Point} p @param {Point} velocity @param {import('../contracts/player-motion.js').MotionPosition} sent @param {number} pitch */
      function withdraw(p,velocity,sent,pitch){
        const step=retreatStep(sent);
        if(!step||channelLevel===undefined)return finish(blocked);
        const jump=!step.bank&&!sent.onGround&&swimLift(p.y,velocity.y,channelLevel,true);
        forward=!step.bank;
        return apply({forward,back:false,left:false,right:false,jump,sprint:false,sneak:false},{yaw:step.yaw,pitch});
      }
      /** 首个物理步进前，接纳时已有的静止重报可以仍在等待，也可以刚写出。
       * 写出会更新 lastSent 对象，但不能改变预测、脚位、视角或姿态。
       * @param {typeof baseline} motion */
      function unchanged(motion){
        if(!lastMotion||motion.uncertain||motion.disposed||motion.prediction!==lastMotion.prediction||
          motion.lastSentSneaking!==lastMotion.lastSentSneaking||motion.lastSentSprinting!==lastMotion.lastSentSprinting)return false;
        if(!motion.pending&&motion.lastSent===lastMotion.lastSent)return true;
        if(watchdog||lastMotion!==baseline||!baseline.stationaryReminder||motion.lastServerCorrection!==baseline.lastServerCorrection)return false;
        const sent=motion.lastSent;
        if(motion.pending)return motion.stationaryReminder&&sent===initial;
        return !!sent&&motion.positionReminder===0&&sent.onGround===initial.onGround&&
          sent.x===initial.x&&sent.y===initial.y&&sent.z===initial.z&&sent.yaw===initial.yaw&&sent.pitch===initial.pitch;
      }
      function drive(){
        const player=current();
        if(!player||watchdog&&!watchdog.readPort.check().valid)return;
        if(inFlight||issued)return finish(noInput,inFlight);
        const {position:p,velocity}=player.position;
        const motion=ports.motion();
        if(!complete(p)||!complete(velocity)||p.pitch===null||p.yaw===null||
          (motion.pending||!watchdog&&baseline.stationaryReminder)&&!unchanged(motion)||
          motion.uncertain||!motion.lastSent||(sample?.stateRevision??start.revision)!==player.position.revision)return finish(unavailable,motion.uncertain);
        if(within&&(!within(p)||!within(motion.lastSent)))return finish(blocked);
        if(!watchdog){
          if(!horizontallyStill(velocity)||!syncOrigin&&(!atWalkingGoal(p,target)||!atWalkingGoal(motion.lastSent,target)))return finish(blocked);
          issued=true;
          return;
        }
        if(bend){
          const step=turnStep(motion.lastSent);
          if(!step)return finish(blocked);
          forward=step.forward||step.jump;
          return apply({forward:step.forward,back:false,left:false,right:false,jump:step.jump,sprint:false,sneak:false},
            {yaw:step.forward?step.yaw:p.yaw,pitch:p.pitch});
        }
        if(level!==undefined&&crossing&&route.length){
          const mode=crossing,swimLevel=level;
          const frame=swimFrame(player,p,velocity,motion.lastSent.onGround,route,index,target,level,rescuing,
            at=>planner.swimStep?.(at,context,mode,swimLevel,true)===null,planner.waterSpeed?.(player));
          if(!frame||!planner.swimStep)return finish(blocked);
          // 从下潜改为上浮时净位移会反向。旧窗口仍有效时才能开始独立的换气阶段。
          if(returning&&frame.mustExit&&p.y>=level&&!canFloat(player))
            return finish('已上浮，当前重力无法让角色在浅水处落脚。');
          if(frame.mustExit&&!ascend(player))return;
          index=frame.index;
          const obstacle=!rescuing&&planner.swimStep(frame.waypoint,context,crossing,level,frame.final)||
            planner.swimStep(frame.sweep??frame.coast,context,crossing,level,false,rescuing?{route,onGround:motion.lastSent.onGround}:undefined);
          if(obstacle){
            if(rescuing||returning||!stageMoved||!receipts.sent()||!planner.swimExit||
              obstacle!=='unsafe_ground'&&obstacle!=='obstructed'||!live())return finish(blocked);
            // 只撤去水平输入并复核原水柱。前方阻塞可尝试绕行；缺氧或呼吸效果失效永不恢复原目标。
            bypass=!replanned&&!!planner.swimBypass;
            if(ascend(player,true))drive();
            return;
          }
          if(!live())return;
          if(!rescuing&&frame.diveMs&&clock.nowMonoMs()+frame.diveMs>=Math.min(lease.expiresAtMonoMs,context.deadlineMonoMs)){
            if(ascend(player))drive();
            return;
          }
          if(rescuing&&frame.surfaced&&motion.lastSent.y>=level&&(!needsAir||swimAir(player)!==null)){
            if(bypass){
              if(!horizontallyStill(velocity)){
                forward=frame.keys.jump;
                return apply(frame.keys,frame.view);
              }
              const path=planner.swimBypass?.(context,route,index,motion.lastSent);
              bypass=false;replanned=true;
              if(!live())return;
              if(path?.route?.length&&path.surface===level){
                route=path.route;index=stable=0;rescuing=precision=false;
                monitor();
                if(!ended)drive();
                return;
              }
              if(path?.reason==='expired'||path?.reason==='not_synced')return finish(blocked);
            }
            const escape=!returning?planner.swimExit?.(context,route):null;
            if(!live())return;
            const exit=escape?.route?.at(-1);
            if(!exit||!escape?.route?.length||escape.surface!==level||exit.y!==level)
              return finish('已上浮，但未找到可达的浅水停靠处。');
            target={...exit,mode:'water_only'};crossing='water_only';route=escape.route;index=stable=0;
            rescuing=precision=false;returning=true;
            monitor();
            // 选定出口时仍没有向下的重力，只松键并等待下一次物理采样，不能直接横移。
            if(!ended&&!canFloat(player)){
              forward=false;
              return apply({...frame.keys,jump:false},frame.view);
            }
            if(!ended)drive();
            return;
          }
          if(frame.landing&&!precision){precision=true;monitor();}
          if(ended)return;
          forward=frame.keys.forward||frame.keys.jump;
          return apply(frame.keys,frame.view);
        }
        if(channelLevel!==undefined&&(returning||lowSwimAir(swimAir(player),p.y,channelLevel)))
          return withdraw(p,velocity,motion.lastSent,p.pitch);
        // 深槽仍按水面路点推进。实际脚位单独用于检查浸水、升力和最终落脚。
        const flat=channelLevel===undefined?p:{...p,y:channelLevel};
        while(index<route.length-1&&(reachedWaypoint(flat,route[index])||
          stream&&(p[stream.axis]-route[index][stream.axis])*stream.sign>=0))index++;
        const next=route[index],final=index>=route.length-1;
        if(!next){
          if(!planner.arrived(target,context,motion.lastSent,level)||!horizontallyStill(velocity))return finish(blocked);
          issued=true;
          return;
        }
        const water=crossing?planner.wadingStep?.(next,context,crossing,final):null;
        if(channelLevel!==undefined&&(water?.reason==='unsafe_ground'||water?.reason==='obstructed'))
          return withdraw(p,velocity,motion.lastSent,p.pitch);
        if(within&&!within(next)||(crossing?!water||water.reason:planner.check(next,context)))return finish(blocked);
        if(!live())return;
        // 半径可覆盖两种地表，不能在尚未进入指定介质时就松键。最后一段以选出的合格脚位为准。
        const goal=crossing&&final?{...next,distance:walkingSteering.wadingDistance}:target;
        if(final&&!precision&&approaching(p,goal)){
          precision=true;
          monitor();
        }
        if(ended)return;
        const onGround=motion.lastSent.onGround;
        const waterMode=crossing,profile=waterMode?wadingProfile(player,false,onGround,planner.waterSpeed?.(player)):null;
        if(crossing&&(!profile||!onGround&&channelLevel===undefined))return finish(blocked);
        const float=channelLevel!==undefined&&water?.upstreamYaw!==undefined&&swimLift(p.y,velocity.y,channelLevel);
        const wet=water?.contact&&profile;
        const multiplier=wet?1/(1-wet.drag):coastMultiplier(p,velocity,next,onGround,player.attributes,player.effects);
        if(stream&&profile&&waterMode&&!motion.lastSentSprinting){
          // 高速时先尝试松键。上溯的最后一刻也可能只需要一次潜行输入。
          const yaw=water?.upstreamYaw??p.yaw;
          for(const nudge of [false,true]){
            if(nudge&&(water?.upstreamYaw===undefined||channelLevel!==undefined))break;
            const keys={forward:nudge,back:false,left:false,right:false,jump:float,sprint:false,sneak:nudge};
            const impulse=nudge?coastPosition(p,{x:0,y:0,z:0},p,keys,yaw,player.attributes,true,1,profile.acceleration):null;
            const pulse=impulse?(impulse[stream.axis]-p[stream.axis])*stream.sign:0;
            const drift=upstreamGlide(flat,velocity,stream,profile,pulse);
            if(!drift||!atWalkingGoal(drift,target))continue;
            const check=planner.wadingStep?.(drift,context,waterMode,true);
            if(!live())return;
            if(!check||check.reason)return finish(blocked);
            forward=nudge||float;
            return apply(keys,{yaw,pitch:p.pitch});
          }
        }
        // 流动格上的潜行推力可能小于水推力。松键不能滑到停靠点时保持上溯方向。
        const direction=motion.lastSentSprinting?null:water?.upstreamYaw!==undefined?{yaw:water.upstreamYaw,sneak:false}:
          walkDirection(flat,velocity,next,target,final,precision,onGround,multiplier,
            waterMode?coast=>planner.wadingStep?.(coast,context,waterMode,true)?.reason===null:undefined);
        if(crossing&&!live())return;
        forward=direction!==null;
        const keys={forward,back:false,left:false,right:false,jump:float,sprint:false,sneak:direction?.sneak??false};
        const view={yaw:direction?.yaw??p.yaw,pitch:p.pitch};
        for(;;){
          // 从干地进入水面后阻尼可能变小，仍按最长滑行距离复核支撑。
          const coastFactor=profile&&!wet?Math.max(multiplier,1+(1-1/multiplier)/(1-profile.drag)):multiplier;
          const coast=coastPosition(p,velocity,next,keys,view.yaw,player.attributes,onGround,coastFactor,
            wet?wet.acceleration:undefined);
          if(!coast){if(within)return finish(blocked);break;}
          // 台阶两侧都可能发生水平滑行，边界复核覆盖当前层和目标层。
          if(within&&(!within(coast)||p.y!==next.y&&(!within({...coast,y:p.y})||!within({...p,y:next.y}))))return finish(blocked);
          if(coast.x>=Math.min(p.x,next.x)&&coast.x<=Math.max(p.x,next.x)&&
            coast.z>=Math.min(p.z,next.z)&&coast.z<=Math.max(p.z,next.z))break;
          let reason=crossing?planner.wadingStep?.(coast,context,crossing)?.reason:planner.check(coast,context);
          if(crossing&&reason!==null){
            if(!live())return;
            if(!forward||water?.upstreamYaw!==undefined)return finish(blocked);
            if(!keys.sneak){keys.sneak=true;continue;}
            if(horizontallyStill(velocity))return finish(blocked);
            forward=false;keys.forward=false;keys.sneak=false;view.yaw=p.yaw;
            continue;
          }
          // 转弯时横向惯性可能先越出路段，而沿行进方向尚未到达半阶。原层脚位也必须整段可通行。
          if(reason==='unsafe_ground'&&onGround&&p.y!==next.y&&
            (coast.x-next.x)*(next.x-p.x)+(coast.z-next.z)*(next.z-p.z)<0){
            if(!live())return;
            reason=planner.check({...coast,y:p.y},context);
          }
          if(!live())return;
          if(!reason)break;
          // 下阶时仍可提前松键。只复核一次无输入滑行，不发出会把角色带出安全支撑的前进帧。
          if(reason!=='unsafe_ground'||!forward||p.y<=next.y||horizontallyStill(velocity))return finish(blocked);
          forward=false;
          keys.forward=false;
          keys.sneak=false;
          view.yaw=p.yaw;
        }
        apply(keys,view);
      }
      /** @param {import('../contracts/kernel.js').ControlKeys} keys @param {{yaw:number,pitch:number}} view */
      function apply(keys,view){
        const applied=controls.applyFor(lease,{keys,view,frameRevision:ports.nextRevision()},
          Math.min(walkingPolicy.frameMs,ports.maxInputDurationMs),context);
        if(applied.status!=='accepted')return finish(clock.nowMonoMs()>=context.deadlineMonoMs?elapsed:noInput,
          'reason' in applied&&applied.reason==='writeUncertain');
        issued=true;
      }
      /** @param {Tick['result']} tick */
      function settled(tick){
        inFlight=false;
        // 目标可能与移动写出同时变化。先核对原连接和校正，再按实际回执记录位移。
        const player=current(false);
        if(!player)return;
        if(receipts.dropped()||receipts.uncertain())return finish(noWrite,receipts.uncertain());
        if(!record(player)||ended||!targetCurrent())return;
        if(within&&(!position||!within(position)||!complete(player.position.position)||!within(player.position.position)))return finish(blocked);
        if(level!==undefined&&route.length&&complete(player.position.position)&&
          (lowSwimAir(swimAir(player),player.position.position.y,level)||!canEstimateDive(player,level,target.y)||
            !returning&&!canFloat(player))&&
          !ascend(player))return;
        if(!watchdog&&syncOrigin){
          const {position:p,velocity}=player.position;
          if(level===undefined&&(moved||!tick.step?.onGround||!lastMotion?.lastSent?.onGround||p.y!==start.position.y)||
            !complete(velocity)||!horizontallyStill(velocity)||p.x!==start.position.x||p.z!==start.position.z)return finish(unavailable);
          if(crossing&&level!==undefined&&(!complete(p)||
            planner.swimStep?.({...p,y:level},context,crossing,level,false,rescuing?{route}:undefined)!==null))
            return finish(blocked);
          monitor();
          return;
        }
        if(!watchdog)monitor();
        if(ended)return;
        const {position:p,velocity}=player.position,motion=ports.motion();
        if(bend){
          const step=motion.lastSent&&turnStep(motion.lastSent);
          if(!step)return finish(blocked);
          stable=step.landed&&moved&&receipts.sent()&&!forward&&tick.step?.onGround&&motion.lastSent?.onGround&&
            !motion.lastSentSneaking&&!motion.lastSentSprinting?stable+1:0;
          if(stable>=walkingPolicy.stableFrames&&live())finish(returning?'原水路未完成，已退回下游浅台并停稳。':null);
          return;
        }
        if(crossing&&complete(p)){
          const reason=channelLevel!==undefined&&returning?null:level===undefined?
            planner.wadingStep?.(channelLevel===undefined?p:{...p,y:channelLevel},context,crossing)?.reason:
            planner.swimStep?.({...p,y:level},context,crossing,level,false,rescuing?{route}:undefined);
          if(channelLevel!==undefined&&(returning||reason==='unsafe_ground'||reason==='obstructed'||
             lowSwimAir(swimAir(player),p.y,channelLevel))){
            const step=motion.lastSent&&retreatStep(motion.lastSent);
            if(!step)return finish(blocked);
            stable=step.landed&&tick.step?.onGround&&motion.lastSent?.onGround&&complete(velocity)&&
              horizontallyStill(velocity)&&!forward&&!motion.lastSentSneaking&&!motion.lastSentSprinting?stable+1:0;
            if(stable>=walkingPolicy.stableFrames&&live())finish('原水路未完成，已退回下游浅台并停稳。');
            return;
          }
          if(reason!==null)return finish(blocked);
        }
        const arrived=!rescuing&&!forward&&tick.step?.onGround===true&&motion.lastSent?.onGround===true&&
          !motion.lastSentSneaking&&!motion.lastSentSprinting&&complete(velocity)&&horizontallyStill(velocity)&&
          complete(p)&&atWalkingGoal(p,target)&&atWalkingGoal(motion.lastSent,target)&&
          (!route.length||receipts.sent()&&(stages?stageMoved:moved))&&planner.arrived(target,context,crossing?motion.lastSent:undefined,level);
        stable=arrived?stable+1:0;
        if(stable<walkingPolicy.stableFrames||!live())return;
        const next=stages?.[stageIndex+1];
        if(!returning&&stages&&next){
          // 在同一租约内交接，上一段停稳和下一段运动均须有各自的实际脚位。
          if(!motion.lastSent||!planner.advanceWaterStage?.(context,stages[stageIndex],next,motion.lastSent))
            return finish('已到达浅台，下一段水路或呼吸时间已变化，请重新查看路线。');
          if(!live())return;
          stageIndex++;target=next.target;crossing=next.target.mode;level=next.surface;route=next.route;
          stageStart=motion.lastSent;stageMoved=false;forward=false;precision=false;index=stable=0;
          monitor();
          return;
        }
        finish(returning?'原水路未完成，已上浮并在浅水处停稳。':null);
      }
      /** @param {Tick} note */
      function observe({result,sendPromise}){
        if(ended||!issued)return;
        issued=false;
        // 调度可能错过一帧。仅当未改变物理位置、未签发移动且原样本仍连续时，
        // 允许下个节拍重新检查路线。当前节拍不计进度，也不更新任何期限。
        if(result.status==='skipped'&&(result.reason==='notDue'||result.reason==='stale')&&
          !result.motionToken&&!result.step&&!sendPromise){
          if(watchdog&&!watchdog.readPort.check().valid)return;
          const player=current();
          if(!player)return;
          const motion=ports.motion();
          if(!unchanged(motion))return finish(noSample,motion.pending||motion.uncertain);
          if(player.position.revision!==(sample?.stateRevision??start.revision))return finish(noSample);
          if(result.reason==='stale')stable=0;
          return;
        }
        if(result.status!=='stepped'||result.step?.status!=='applied'){
          const reason=result.reason;
          return finish(reason==='unloaded'||reason==='worldUnknown'?noGround:
            reason==='controlUnavailable'?noInput:unavailable,!!sendPromise);
        }
        if(route.length&&watchdog&&(!ports.contributed(result.inputFrame,lease,'view')||
          forward&&!ports.contributed(result.inputFrame,lease,'motion'))){
          return finish(noInput,!!sendPromise);
        }
        if(!sendPromise)return settled(result);
        inFlight=true;
        const written=route.length&&watchdog?receipts.observe(sendPromise):sendPromise;
        void written.then(()=>settled(result)).catch(()=>finish(uncertain,true));
      }
      try{
        ports.own(context,cancel);
        owned=true;
        context.signal.addEventListener('abort',cancel,{once:true});
        const player=current();
        if(!player)return;
        if(route.length&&!syncOrigin){
          if(!record(player))return;
          monitor();
        }else lastMotion=baseline;
        if(ended)return;
        unsubscribe=ports.subscribe(note=>{try{observe(note);}catch{finish(uncertain,true);}});
        active=()=>{try{drive();}catch{finish(uncertain,true);}};
      }catch{finish(uncertain,true);}
    });
  }
  // 中途拾取会立即撤销输入，下一段必须等实际脚位停止滑动。
  function readyForNextLeg(){
    const player=ports.player(),motion=ports.motion();
    return !!player&&!active&&player.position.source==='physics'&&player.position.replyCompleted&&
      complete(player.position.velocity)&&horizontallyStill(player.position.velocity)&&
      !motion.disposed&&!motion.uncertain&&!!motion.lastSent?.onGround&&!motion.lastSentSneaking&&!motion.lastSentSprinting&&
      (!motion.pending||motion.stationaryReminder);
  }
  return Object.freeze({reach,readyForNextLeg,beforeTick:()=>active?.()});
}
