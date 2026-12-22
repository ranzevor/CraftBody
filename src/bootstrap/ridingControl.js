import { confirmVehicleStop, sameVehiclePosition, headingMatches, pitchMatches, rememberUnconfirmedPose, riddenPose, vehicleResult } from './vehicleNavigation.js';
import { createMovementPolicy } from '../safety/movement.js';
import { createMovementWatchdog } from '../safety/movementWatchdog.js';

/** @typedef {import('../contracts/kernel.js').ActionContext} Context */
/** @typedef {import('../contracts/kernel.js').PositionObservation} Observation */
/** @typedef {import('../contracts/walking.js').WalkingTarget} Goal */
/** @typedef {import('../contracts/walking.js').Point} Point */
/** @typedef {import('../contracts/action-result.js').ActionResult} Result */
/** @typedef {import('../contracts/player-control.js').PlayerControlFrame} Frame */
/** @typedef {import('../contracts/player-physics.js').VehicleDrive} Drive */
/** @typedef {import('../contracts/player-physics.js').VehicleCommand} Command */
/** @typedef {import('../contracts/entity-client.js').Ride} Ride */
/** @typedef {import('./walkingPreview.js').WalkingDomain} Domain */
/** @typedef {Parameters<typeof import('./walkingControl.js').createWalkingControl>[0]} WalkingPorts */
/** @typedef {Pick<WalkingPorts,'getSession'|'validate'|'own'|'disown'|'subscribe'|'contributed'|'motion'|'nextRevision'|'maxInputDurationMs'>
 * & {controls:Pick<ReturnType<typeof import('../scheduler/controlArbiter.js').createControlArbiter>['controlPort'],
 * 'acquire'|'apply'|'release'|'validateLease'>,revokeVehicle:(token:object)=>boolean,
 * discardExpiredVehicle:(token:object,queueExpired:boolean)=>boolean,getDomain:()=>Domain|null}} Ports */
/** @typedef {Readonly<{position:Point,sequence:number,ticks:number,revision:number,moved:boolean,inRange:boolean,quiet:boolean,
 * heading:number|null,headingSequence:number,clear:()=>boolean,unchanged?:()=>boolean}>} Reading */
/** @typedef {Readonly<{view:{yaw:number,pitch:number},command:Command,stageStart?:boolean}>} Input */
/** @typedef {Readonly<{origin:import('./vehicleNavigation.js').VehicleObservation,start:Point,end:Point,
 * inputs:readonly Input[],read:(written:number,revisionDeadline:number|null)=>Reading|null}>} Journey */
/** @typedef {Readonly<{mode:'boat'|'horse'|'camel',mount:string,changed:string,blocked:string,stalled:string,
 * control:(domain:Domain)=>Ride|null,plan:(domain:Domain,ride:Ride,goal:Goal,context:Context)=>Journey|{reason:string,position?:Point,species?:string}}>} Vehicle */

export const ridingFrameMs=50,ridingStopTicks=8;
// 1.21.1 ServerEntity.sendChanges 对微小位移每 60 刻补送位置。等候仍受原期限约束。
const positionRefreshTicks=60;
const resources=Object.freeze(/** @type {const} */(['motion','view']));
const travel=createMovementPolicy({windowMs:2400,minimumDisplacementBlocks:0.12});
const noWork={activeIntervals:()=>[],currentActivity:()=>({active:false,hardDeadlineMonoMs:null})};
const interrupted='驾驶已中断，请核对当前位置与余速。';
const unconfirmed='行程尚未取得完整确认，请先查询本次操作和当前位置。';

/** @param {Point} a @param {Point} b */
export function gap(a,b){return Math.hypot(a.x-b.x,a.y-b.y,a.z-b.z);}

/** @param {Command} command */
function controls(command){
  const forward=command.kind==='horse'?command.step.forward:command.step.nextForward;
  const turn=command.kind==='horse'?0:command.step.nextTurn;
  return {forward:forward===1,back:forward===-1,left:turn===-1,right:turn===1,jump:false,sprint:false,sneak:false};
}

/** 每帧只消费一组完整写出的输入，乘客资格与目标在排队前绑定。载具导航各自负责物理与服务端回包核对。
 * @param {Ports} ports @param {Vehicle} vehicle */
export function createRidingControl(ports,vehicle){
  /** @type {{drive:(scheduled?:number)=>void,read:(input:Frame|null)=>Drive|null}|null} */let active=null;
  const {mode,changed,blocked}=vehicle;
  /** @param {Command} command */
  function packetNames(command){
    if(mode==='boat')return ['steer_boat','look','steer_vehicle','vehicle_move'];
    return command.kind==='horse'&&command.step.jumpPower!==undefined?
      ['entity_action','entity_action','look','steer_vehicle','vehicle_move']:['look','steer_vehicle','vehicle_move'];
  }

  /** @param {Goal} goal */
  function prepare(goal){
    const domain=ports.getDomain(),ride=domain&&vehicle.control(domain);
    /** @param {Context} context @returns {Promise<Result>} */
    return async function rideTo(context){
      let sent=false,moved=false;
      /** @type {string|undefined} */let species;
      /** @type {Point|null} */let position=null;
      /** @param {string|null} message @param {boolean} [unknown] */
      const result=(message,unknown=false)=>vehicleResult(mode,sent,moved,position,message,unknown,species);
      if(!domain||!ride||goal.mode!==mode||active||ports.getDomain()!==domain||!ports.validate(context).valid)
        return result(vehicle.mount);
      const plan=vehicle.plan(domain,ride,goal,context);
      if('reason' in plan){position=plan.position??null;species=plan.species;return result(plan.reason);}
      species=plan.origin.raw.type.name;
      position=plan.start;
      const {clock}=context;
      const held=ports.controls.acquire(resources,context);
      if(held.status!=='granted')return result('移动或视角正在使用，请稍后重试。');
      const lease=held.lease;
      const deadline=Math.min(lease.expiresAtMonoMs,context.deadlineMonoMs);
      const seat=ride,source=domain,course=plan;
      return new Promise(resolve=>{
        let owned=false,ended=false,inFlight=false,frameIndex=0,stable=0,lastTick=-1;
        /** @type {object|null} */let token=null;
        let prior=course.start,lastSample=clock.nowMonoMs(),previousSample=lastSample,issuedUntil=0,endedAt=0;
        // 每次改变载具位置都要等更新的原车回包。静止重报沿用最近一次实际位移的线序。
        let positionAfter=0,issuedAfter=0,headingAfter=0,issuedHeadingAfter=0;
        /** @type {number|null} */let priorYaw=null;
        /** @type {()=>void} */let unsubscribe=()=>{};
        /** @type {Observation} */let sample;
        /** @type {Drive|null} */let issued=null;
        /** @type {ReturnType<typeof createMovementWatchdog>|null} */let watchdog=null;
        /** @param {string|null} message @param {boolean} [unknown] */
        function finish(message,unknown=false){
          if(ended)return;
          ended=true;active=null;issued=null;
          const attempted=token&&ports.revokeVehicle(token);
          token=null;
          const pending=course.inputs[attempted?frameIndex:frameIndex-1];
          if(pending&&(message!==null||unknown||inFlight))
            rememberUnconfirmedPose(course.origin,pending.command.kind==='horse'?riddenPose(pending.command.step,pending.view):
              pending.command.step,attempted?issuedAfter:positionAfter,attempted?issuedHeadingAfter:headingAfter);
          context.signal.removeEventListener('abort',cancel);
          unsubscribe();watchdog?.writePort.dispose();
          if(owned)ports.disown(context);
          const release=ports.controls.release(lease,context);
          unknown||=inFlight||'reason' in release&&release.reason==='writeUncertain';
          if(!unknown&&message===null)confirmVehicleStop(course.origin);
          if(unknown&&!sent){resolve(vehicleResult(mode,null,false,null,unconfirmed,true));return;}
          resolve(result(unknown?unconfirmed:message,unknown));
        }
        function cancel(){finish(interrupted);}
        function live(){
          return !ended&&!context.signal.aborted&&clock.nowMonoMs()<deadline&&ports.getDomain()===source&&
            ports.validate(context).valid&&ports.controls.validateLease(lease,context,resources).valid;
        }
        function current(){
          if(!live()||vehicle.control(source)!==seat)return null;
          // 已签发的驾驶帧只能原样提交或撤销。仅在两次完整写出之间允许调整尚未签发的输入。
          const value=course.read(frameIndex,issued||inFlight?null:deadline);
          if(value){position=value.position;moved||=value.moved;}
          return value;
        }
        /** @param {Frame|null} input */
        function read(input){
          if(!issued||!input||!ports.contributed(input,lease,'view'))return null;
          const keys=controls(issued);
          if((keys.forward||keys.back||keys.left||keys.right)&&!ports.contributed(input,lease,'motion')||
            input.keys.forward!==keys.forward||input.keys.back!==keys.back||input.keys.left!==keys.left||
            input.keys.right!==keys.right||input.keys.sneak||input.keys.sprint||input.keys.jump)return null;
          return issued;
        }
        function drive(scheduled=clock.nowMonoMs()){
          if(!live())return cancel();
          if(inFlight||issued)return finish(unconfirmed,true);
          const observed=current();
          if(!observed)return finish(changed);
          const {ticks,position:p}=observed;
          if(!observed.clear())return finish(blocked);
          const now=clock.nowMonoMs();
          if(now-lastSample>=200||ticks<=lastTick)return finish('驾驶位置采样中断，请核对当前位置。');
          // 改道或扫掠可能用尽本帧。未签发输入时保留原游标，下一刻重新取样，不续期或补发。
          const validUntilMonoMs=Math.min(scheduled+ridingFrameMs,deadline,now+ports.maxInputDurationMs);
          if(now+1>validUntilMonoMs)return;
          previousSample=lastSample;lastSample=now;
          if(course.inputs.length&&!observed.inRange){
            sample={value:p,reason:null,sampledMonoMs:now,stateRevision:observed.revision,epoch:context.epoch,
              dimensionEpoch:context.dimensionEpoch,coverage:{validFromMonoMs:now,validUntilMonoMs:Math.min(deadline,now+200),
                continuityRef:context.operationRef}};
            if(!watchdog){
              watchdog=createMovementWatchdog({policy:travel,clock,getScope:ports.getSession,validateContext:ports.validate,
                currentPosition:()=>sample,workPort:noWork,canFinish:()=>ended,onFailure:()=>finish(vehicle.stalled)});
              if(!watchdog.writePort.start(context).valid)return cancel();
            }else if(!watchdog.writePort.recordPosition(sample).valid)return cancel();
          }else if(watchdog){watchdog.writePort.dispose();watchdog=null;}
          if(ended)return;
          const next=course.inputs[frameIndex];
          if(!next){
            if(!endedAt)endedAt=now;
            // 旧回包即使已在目标半径内也只能证明到过那里，不能结清之后的滑行或转向。
            /** @param {Reading} latest */
            const confirmed=latest=>!course.inputs.length||moved&&sent&&latest.sequence>positionAfter&&
              latest.headingSequence>headingAfter&&sameVehiclePosition(latest.position,course.end);
            const close=observed.inRange&&gap(p,course.end)<0.025;
            const stopped=observed.quiet&&close&&confirmed(observed)&&observed.heading===priorYaw&&gap(p,prior)<0.001;
            stable=stopped&&ticks===lastTick+1?stable+1:0;
            lastTick=ticks;prior=p;priorYaw=observed.heading;
            if(stable>=ridingStopTicks&&live()){
              const last=current();
              if(last?.inRange&&last.quiet&&confirmed(last)&&last.heading===priorYaw&&last.ticks===ticks&&
                gap(last.position,p)<0.001&&last.clear()&&live())return finish(null);
              return finish(changed);
            }
            const wait=sent&&moved&&close?(positionRefreshTicks+ridingStopTicks+1)*ridingFrameMs:2000;
            if(now-endedAt>=wait)return finish(unconfirmed,sent);
            return;
          }
          // 仍在完整台面时检查余程和最后停稳所需的物理刻，不能在已知时间不足时迈出下一步。
          if(next.stageStart&&now+(course.inputs.length-frameIndex+ridingStopTicks)*ridingFrameMs>=deadline)
            return finish('剩余时间不足以完成上下台阶并停稳，请核对蹄位和行程。');
          lastTick=ticks;prior=p;priorYaw=observed.heading;
          const motion=ports.motion();
          const commandKind=mode==='camel'?'horse':mode;
          if(!motion.lastSent||motion.pending||motion.disposed||motion.uncertain||motion.lastSentSneaking||
            motion.lastSentSprinting||next.command.kind!==commandKind)return finish(changed,motion.uncertain);
          const keys=controls(next.command);
          const applied=ports.controls.apply(lease,{keys,view:next.view,frameRevision:ports.nextRevision(),validUntilMonoMs},context);
          if(applied.status==='rejected'&&applied.reason==='invalidFrameDeadline'&&clock.nowMonoMs()+1>validUntilMonoMs){
            lastSample=previousSample;return;
          }
          if(applied.status!=='accepted')return finish(interrupted,'reason' in applied&&applied.reason==='writeUncertain');
          const frame=frameIndex;
          const priorPose=frame?course.inputs[frame-1].command.step:course.start;
          const changes=gap(priorPose,next.command.step)>0;
          issuedAfter=changes?observed.sequence:positionAfter;
          // 原地转头或首次单桨偏转时，旧朝向即使量化后碰巧匹配也不能充作回包。
          const step=next.command.step,original=course.origin.heading;
          const turned=next.command.kind==='horse'?riddenPose(step,next.view):null;
          const priorAngle=frame?course.inputs[frame-1].command.step.yaw:original?.yaw;
          const rotates=turned?turned.yaw!==step.yaw||turned.pitch!==step.pitch||!frame&&
            (original?.yaw==null||original.pitch==null||!headingMatches(original.yaw,step.yaw)||!pitchMatches(original.pitch,step.pitch)):
            priorAngle!==step.yaw&&(!headingAfter||observed.heading===null||!headingMatches(observed.heading,step.yaw));
          issuedHeadingAfter=rotates?observed.headingSequence:headingAfter;
          issuedUntil=validUntilMonoMs;
          issued={...next.command,current:()=>{
            if(frameIndex!==frame||!live()||clock.nowMonoMs()>=validUntilMonoMs)return false;
            if(observed.unchanged)return observed.unchanged()&&live()&&clock.nowMonoMs()<validUntilMonoMs;
            const latest=current();
            if(!latest||gap(latest.position,p)>=0.003||!latest.clear()||!live())return false;
            if(changes)issuedAfter=latest.sequence;
            if(rotates)issuedHeadingAfter=latest.headingSequence;
            return clock.nowMonoMs()<validUntilMonoMs;
          }};
        }
        /** @param {Parameters<Parameters<Ports['subscribe']>[0]>[0]} tick */
        function observe({result:tick,sendPromise}){
          if(!issued||ended||inFlight)return;
          const expected=packetNames(issued);
          // 调度过期发生在按键接纳之后、物理采样之前。未签发样本也未交给发送器，下一刻可从原游标重新核对。
          if(tick.status==='skipped'&&tick.reason==='stale'&&tick.motionToken===null&&sendPromise===null&&
             clock.nowMonoMs()>=issuedUntil&&live()){
            issued=null;lastSample=previousSample;return;
          }
          token=tick.status==='driving'?tick.motionToken:null;
          if(!token||!sendPromise)return finish('本帧驾驶输入未生效，请检查乘坐位置与采样状态。',!!sendPromise);
          inFlight=true;
          void sendPromise.then(receipt=>{
            if(ended)return;
            const n=receipt.packets??0;
            inFlight=false;issued=null;
            sent||=n>0;
          const ordered=receipt.packetNames?.length===expected.length&&expected.every((name,i)=>receipt.packetNames?.[i]===name);
            // 队列等待、校验样本或首次读取都可能先用完本刻。只消费未触及首包写端的到期凭据。
            const empty=receipt.reason==='staleSample'&&receipt.packets===undefined&&receipt.packetNames===undefined||
              ordered&&receipt.packets===0&&['expired','staleMotionSample','cancelled'].includes(receipt.reason??'');
            if(receipt.status==='dropped'&&empty&&token&&live()&&ports.discardExpiredVehicle(token,receipt.reason==='expired')){
              token=null;lastSample=previousSample;return;
            }
            if(receipt.status!=='sent'||n!==expected.length||!ordered){
              return finish(n>0?'本帧只发出了部分驾驶数据，请核对当前位置。':'本次驾驶输入未写出，请确认乘坐位置与控制状态。',
                receipt.reason==='writeUncertain'||receipt.reason==='sendFailed'||ports.motion().uncertain);
            }
            positionAfter=issuedAfter;headingAfter=issuedHeadingAfter;
            token=null;frameIndex++;
            // 真实回包可能先于写队列结清。立即记住已观察到的进度，下一刻不能回退到旧位置。
            if(!current())finish(changed);
          }).catch(()=>finish(unconfirmed,true));
        }
        try{
          ports.own(context,cancel);owned=true;
          context.signal.addEventListener('abort',cancel,{once:true});
          if(!live())return cancel();
          unsubscribe=ports.subscribe(observe);
          active={drive:scheduled=>{try{drive(scheduled);}catch{finish(changed,inFlight);}},read};
        }catch{finish(interrupted,true);}
      });
    };
  }
  return Object.freeze({prepare,beforeTick:/** @param {number} [scheduled] */ scheduled=>active?.drive(scheduled),
    read:/** @param {Frame|null} input */input=>active?.read(input)??null});
}
