import { playerPoseDimensions, restoringPassengerPose } from '../world/playerBody.js';
import { chestBoatSeat, readDrivenVehicle, seatHeight, riderScale, vehicleResult } from './vehicleNavigation.js';
import { atRailStop, railMaxWidth } from '../contracts/walking.js';
import { track, railPathCurrent } from '../world/railPath.js';
import { railOccupied, railProgress } from '../physics/railTravel.js';
import { createMovementPolicy } from '../safety/movement.js';
import { createMovementWatchdog } from '../safety/movementWatchdog.js';

/** @typedef {import('./walkingPreview.js').WalkingDomain} Domain */
/** @typedef {import('../contracts/kernel.js').ActionContext} Context */
/** @typedef {import('../contracts/kernel.js').WorldReadContext} Read */
/** @typedef {import('../contracts/walking.js').WalkingTarget} Goal */
/** @typedef {import('../contracts/walking.js').Point} Point */
/** @typedef {NonNullable<import('../contracts/entity-client.js').PassengerState['ride']>} Ride */
/** @typedef {import('../contracts/action-result.js').ActionResult} Result */
/** @typedef {import('../contracts/kernel.js').PositionObservation} Observation */
/** @typedef {Pick<Parameters<typeof import('./walkingControl.js').createWalkingControl>[0],
 * 'getSession'|'controls'|'validate'|'own'|'disown'> & {getDomain:()=>Domain|null,
 * operateRedstone:(request:import('../contracts/redstone.js').RedstoneRequest,context:Context,permit:()=>boolean)=>Promise<Result>}} Ports */

const policy=createMovementPolicy({windowMs:2400,minimumDisplacementBlocks:0.12});
const resources=Object.freeze(/** @type {const} */(['motion']));
const noWork={activeIntervals:()=>[],currentActivity:()=>({active:false,hardDeadlineMonoMs:null})};
const cancelled='矿车导航已停止，请核对当前位置。';
const changed='乘坐关系或轨道已改变，请重新查看矿车和车站。';
const occupied='前方轨道已被其他矿车占用，请核对车距和车站。';
/** @type {Record<string,string>} */
const launchProblems={
  viewUnavailable:'无法转向发车按钮，请检查视角与控制。',faceUnavailable:'看不到发车按钮的可用面。',
  unsupportedTarget:'发车按钮不支持此操作。',handOccupied:'发车前请腾出主手。',targetChanged:'发车按钮已改变。',
  entityCoverageUnavailable:'无法核对按钮前的实体。',entityOccluded:'发车按钮被实体遮挡。',
  unavailableBlock:'无法读取发车按钮。',noOutline:'无法定位发车按钮的轮廓。',occluded:'发车按钮被方块遮挡。',
  notReady:'车站交互尚未就绪。',notSent:'发车前条件已变化，未按下按钮。',
  unsupportedOutline:'无法识别发车按钮的形状。',outOfReach:'发车按钮超出触及范围。'
};

/** 空值表示未乘坐。已乘坐但位置未同步时暂停步行物理。坐高取自上车时服务器的绝对校正。
 * @param {Domain} domain @param {import('../physics/boatTravel.js').BoatMath} [trig] */
export function passengerSeat(domain,trig){
  /** @param {Read} context */
  return function seat(context){
    const boat=domain.entityPort.boatControl?.(),horse=domain.entityPort.horseControl?.(),pilot=boat??horse;
    // 驾驶资格随同船乘客变化。本人未离船时，乘坐关系和上船时的坐高仍然有效。
    const ride=domain.entityPort.passenger?.()?.ride;
    if(!ride)return null;
    if(pilot&&(ride.entityId!==pilot.entityId||ride.incarnation!==pilot.incarnation))return undefined;
    const mount=horse?domain.entityPort.readClientSnapshot(context).value?.entities.find(row=>
      row.entityId===horse.entityId&&row.incarnation===horse.incarnation):null;
    const mode=boat?'boat':mount?.type==='minecraft:camel'?'camel':'horse';
    const vehicle=pilot?readDrivenVehicle(domain,pilot,context,mode):null;
    const read=pilot?vehicle:cart(domain,ride,context),point=vehicle?.position??read?.body.position;
    if(!read||!point)return undefined;
    // 首次坐高取同一车次的服务端坐标。客户端插值只能用于后续跟随。
    const offset=seatHeight(vehicle?mode:'rail',ride,domain.playerPort.snapshot(),read.position,true);
    if(offset===null)return undefined;
    if(vehicle?.raw.type.name==='minecraft:chest_boat'){
      const yaw=vehicle.heading?.yaw;
      if(!trig||yaw==null||!Number.isFinite(yaw))return undefined;
      const seat=chestBoatSeat(yaw,trig);
      return {x:point.x+seat.x,y:point.y+offset,z:point.z+seat.z};
    }
    return {x:point.x,y:point.y+offset,z:point.z};
  };
}

/** 使用服务器的实体目标坐标，客户端插值和上车回执均不能证明到站。
 * @param {Domain} domain @param {Ride} ride @param {Read} context */
function cart(domain,ride,context){
  const port=domain.entityPort,actor=domain.playerPort.snapshot();
  if(port.passenger?.()?.ride!==ride||!actor.coverage.player||actor.deathObserved||actor.abilities.gamemode!==0||
    actor.scope.sessionRef!==context.sessionRef||actor.scope.epoch!==context.epoch||
    actor.scope.dimensionEpoch!==context.dimensionEpoch)return null;
  const network=port.readSnapshot?.(context),view=port.readClientSnapshot(context);
  if(network?.reason||view.reason)return null;
  const source=network?.value,client=view.value;
  if(!source||!client||client.localVehicleId!==ride.entityId||client.binding.worldRevision!==source.binding.worldRevision||
    [source.binding,client.binding].some(b=>b.sessionRef!==context.sessionRef||b.epoch!==context.epoch||
      b.dimensionEpoch!==context.dimensionEpoch||b.configurationEpoch!==actor.scope.configurationEpoch))return null;
  const raw=source.entities.find(r=>r.entityId===ride.entityId),body=client.entities.find(r=>r.entityId===ride.entityId);
  if(raw?.type.name!=='minecraft:minecart'||raw.incarnation!==ride.incarnation||body?.type!=='minecraft:minecart'||
    body.incarnation!==ride.incarnation||body.vehicleId!==null||body.passengers.length!==1||
    body.passengers[0]!==actor.identity.entityId||raw.passengerInput?.length!==1||
    raw.passengerInput[0]!==actor.identity.entityId||raw.lastSequence<ride.sequence)return null;
  const {x,y,z}=raw.targetPosition;
  if(![x,y,z].every(Number.isFinite))return null;
  const pos=actor.position.position;
  const seat=seatHeight('rail',ride,actor,raw.targetPosition);
  const seated=actor.body.pose===0&&seat!==null&&pos.x!==null&&pos.y!==null&&pos.z!==null&&
    Math.hypot(pos.x-x,pos.z-z)<=0.5&&Math.abs(pos.y-y)<=1;
  // 乘客位置跟随与准许发车分别判断。乘客超出车宽时不能沿用原车的水平扫掠。
  const scale=riderScale(actor),rider=scale!==null&&scale>0&&actor.body.pose===0?playerPoseDimensions(0,scale):null;
  // 最高占用格是头顶以下最后一格，恰好接触的顶板不占用身体内部。
  const clearance=rider&&rider.width<=railMaxWidth&&seat!==null?
    Math.max(2,Math.ceil(1/16+seat+rider.height)-1):null;
  const wide=rider&&rider.width>raw.type.width?rider.width:0;
  const syncing=seat!==null&&scale!==null&&restoringPassengerPose(actor);
  return {raw,body,source,client,seated,scale,clearance,wide,syncing,position:{x,y,z},sequence:raw.lastSequence,tick:client.ticks,revision:client.revision,
    quiet:!!raw.velocity&&Math.hypot(raw.velocity.x,raw.velocity.y,raw.velocity.z)<0.001};
}

/** @param {Domain} domain @param {Goal} goal @param {Read} context @returns {import('../contracts/walking.js').WalkingPlan} */
export function previewRail(domain,goal,context){
  try{
    const ride=domain.entityPort.passenger?.()?.ride;
    if(!ride)return {route:null,reason:'unsupported'};
    const source=cart(domain,ride,context);
    if(!source)return {route:null,reason:'not_synced'};
    if(source.clearance===null)return {route:null,reason:'unsupported'};
    const path=track(domain,context,source.position,goal,false,source.clearance,source.wide);
    const from=path&&railProgress(path,source.position);
    if(!path||from===null||railOccupied(path,from,source)||!path.length&&(!atRailStop(source.position,goal)||!source.quiet))
      return {route:null,reason:'obstructed'};
    return {route:path.route,reason:null};
  }catch{return {route:null,reason:'not_synced'};}
}

/** @param {Ports} ports */
export function createRailNavigation(ports){
  /** @param {Goal} goal @param {boolean} launch */
  return function prepare(goal,launch){
    const domain=ports.getDomain(),ride=domain?.entityPort.passenger?.()?.ride;
    /** @param {Context} context @returns {Promise<Result>} */
    return async function travel(context){
      /** @type {boolean|null} */let sent=false;
      let moved=false,stopped=false;
      /** @type {Point|null} */let position=null;
      /** @param {string|null} message @param {boolean} [unknown] */
      const finish=(message,unknown=false)=>vehicleResult('rail',sent,moved,position,message,unknown);
      if(!domain||!ride||!ports.validate(context).valid||ports.getDomain()!==domain)
        return finish('请先乘坐普通矿车，并在原乘坐关系内选择轨道车站。');
      const {clock}=context;
      /** @type {import('../contracts/kernel.js').ControlLease|null} */let lease=null;
      /** @type {ReturnType<typeof createMovementWatchdog>|null} */let watch=null;
      let owned=false;
      try{
        ports.own(context,()=>{stopped=true;});owned=true;
        const valid=()=>!stopped&&ports.getDomain()===domain&&ports.validate(context).valid&&
          (!lease||ports.controls.validateLease(lease,context,resources).valid)&&!context.signal.aborted&&
          clock.nowMonoMs()<Math.min(context.deadlineMonoMs,lease?.expiresAtMonoMs??Infinity);
        const first=cart(domain,ride,context);
        if(!first)return finish(changed);
        let pending=first;
        // 防夹临时降低的坐姿只能在同车原地等候刷新，与后续座位同步共用三刻。
        while(launch&&pending.syncing&&valid()&&pending.tick-first.tick<3){
          await clock.waitUntil(Math.min(context.deadlineMonoMs,clock.nowMonoMs()+25),context.signal);
          const next=cart(domain,ride,context);
          if(!next||next.scale!==first.scale||!next.quiet||Math.hypot(next.position.x-first.position.x,
            next.position.y-first.position.y,next.position.z-first.position.z)>=0.001)return finish(changed);
          pending=next;
        }
        if(!valid())return finish(cancelled);
        const initial=pending;
        if(initial.clearance===null)return finish('请检查乘客体型和矿车座位是否已同步。');
        const start=initial.position,path=track(domain,context,start,goal,launch,initial.clearance,initial.wide);
        /** @param {NonNullable<ReturnType<typeof cart>>} current */
        const fits=current=>current.scale===initial.scale&&current.clearance===initial.clearance&&current.wide===initial.wide;
        position=start;
        const origin=path&&railProgress(path,start);
        if(!path||origin===null||!path.length&&!atRailStop(start,goal))
          return finish('请检查轨道衔接、断电制动轨和发车按钮。');
        if(railOccupied(path,origin,initial))return finish(occupied);
        if(launch&&path.length){
          // 上车校正与乘客包可能跨物理帧；等待本车座位同步后再按实际眼位瞄准。
          let current=initial;
          while(!current.seated&&valid()&&current.tick-first.tick<3){
            await clock.waitUntil(Math.min(context.deadlineMonoMs,clock.nowMonoMs()+25),context.signal);
            const state=cart(domain,ride,context);
            if(!state||!fits(state))return finish(changed);
            current=state;
          }
          if(!valid())return finish(cancelled);
          if(!current.seated)return finish('上车后视角尚未同步，请确认乘坐位置。');
          let departureIssue='';
          const permit=()=>{
            if(departureIssue)return false;
            try{
              const now=valid()?cart(domain,ride,context):null;
              if(!now?.seated||!fits(now))departureIssue='乘坐关系或移动控制已失效。';
              else if(!now.quiet||Math.hypot(now.position.x-start.x,now.position.y-start.y,now.position.z-start.z)>=0.001)
                departureIssue='请在发车站停稳后重试。';
              else if(!railPathCurrent(domain,context,path,false))departureIssue='发车站或前方轨道已改变。';
              else if(railOccupied(path,origin,now))departureIssue=occupied;
            }catch{departureIssue='发车前无法复核车站。';}
            return !departureIssue;
          };
          if(!permit())return finish(departureIssue);
          sent=null;
          const result=await ports.operateRedstone({...path.button,operation:'set_state',state:true},context,permit);
          const facts=/** @type {import('../contracts/redstone.js').RedstoneData} */(result.data);
          sent=facts.sentToServer;
          if(result.outcome!=='achieved'||!sent||facts.confirmedInteractions!==1)
            return finish(departureIssue||launchProblems[facts.reason??'']||'未确认发车按钮的本次动作，请先核对车站。',result.outcome==='unknown'||facts.sentToServer===null);
        }
        // 发车阶段持有合并租约，按键动作结束后只为剩余行程保留移动控制。
        const held=ports.controls.acquire(resources,context);
        if(held.status!=='granted')return finish('移动控制正在使用，请检查矿车和车站。',sent);
        lease=held.lease;
        /** @type {Observation} */let sample;
        let lastTick=-1,resting=0,prior=start,progress=origin,through=initial.client.lastSequence;
        if(!Number.isSafeInteger(through)||initial.client.vehicleUpdates?.control!==ride)return finish(changed);
        while(valid()){
          const read=cart(domain,ride,context);
          if(!read||!fits(read))return finish(changed);
          const p=read.position;
          position=p;
          moved||=read.sequence>initial.sequence&&Math.hypot(p.x-start.x,p.y-start.y,p.z-start.z)>0.001;
          // 两次轮询之间可能收到多份同车位置或速度。短暂越界、加速和回退都不能被最后一包抹掉。
          const updates=read.client.vehicleUpdates;
          if(!updates||updates.control!==ride||updates.discardedThrough>through||read.client.lastSequence<through)return finish(changed);
          let quiet=read.quiet;
          for(const update of updates.updates){
            const {sequence,position:point,velocity}=update;
            if(sequence<=through)continue;
            if(velocity&&!(Math.hypot(velocity.x,velocity.y,velocity.z)<0.001))quiet=false;
            if(!point)continue;
            const at=railProgress(path,point);
            if(at===null||at<progress-0.03)return finish(changed);
            if(railOccupied(path,at,read,update))return finish(occupied);
            progress=Math.max(progress,at);
            if(at<path.length||!atRailStop(point,goal)||point.x!==prior.x||point.y!==prior.y||point.z!==prior.z)quiet=false;
          }
          through=read.client.lastSequence;
          const along=railProgress(path,p);
          if(along===null||along<progress-0.03||!railPathCurrent(domain,context,path,true))return finish(changed);
          if(railOccupied(path,along,read))return finish(occupied);
          progress=Math.max(progress,along);
          const stable=along>=path.length&&atRailStop(p,goal)&&quiet&&(!path.length||moved)&&
            p.x===prior.x&&p.y===prior.y&&p.z===prior.z;
          if(!stable)resting=0;
          if(read.tick>lastTick){
            const now=clock.nowMonoMs();
            sample={value:p,reason:null,sampledMonoMs:now,stateRevision:read.revision,epoch:context.epoch,dimensionEpoch:context.dimensionEpoch,
              coverage:{validFromMonoMs:now,validUntilMonoMs:Math.min(context.deadlineMonoMs,now+200),continuityRef:context.operationRef}};
            if(!watch){
              watch=createMovementWatchdog({policy,clock,getScope:ports.getSession,validateContext:ports.validate,currentPosition:()=>sample,
                workPort:noWork,canFinish:()=>stopped,onFailure:()=>{stopped=true;}});
              if(!watch.writePort.start(context).valid)return finish(cancelled);
            }else if(!watch.writePort.recordPosition(sample).valid)return finish(cancelled);
            if(stopped)return finish(cancelled);
            resting=stable&&read.tick===lastTick+1?resting+1:0;
            lastTick=read.tick;prior=p;
            if(resting>=6&&valid()&&domain.entityPort.passenger?.()?.ride===ride)return finish(null);
          }
          await clock.waitUntil(Math.min(context.deadlineMonoMs,clock.nowMonoMs()+25),context.signal);
        }
        return finish(stopped?'矿车没有持续前进，请检查轨道供电和制动位置。':cancelled);
      }catch{return sent===null?finish('未确认发车按钮是否已按下，请先核对车站。',true):finish(cancelled);}
      finally{
        watch?.writePort.dispose();
        if(owned)ports.disown(context);
        if(lease)ports.controls.release(lease,context);
      }
    };
  };
}
