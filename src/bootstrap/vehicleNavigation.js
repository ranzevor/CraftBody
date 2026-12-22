import { ridingName, ridingSpecies } from '../world/horseState.js';
import { playerPoseDimensions } from '../world/playerBody.js';
import { sweptAlong } from '../world/vehicleSweep.js';
import { headingDifference } from '../physics/boatTurning.js';
import { createActionResult } from '../contracts/action-result.js';

/** @typedef {import('../contracts/walking.js').Point} Point */
/** @typedef {import('../contracts/entity-client.js').Ride} Ride */
/** @typedef {import('../contracts/player-entity.js').PlayerEntitySnapshot} Player */
/** @typedef {'boat'|'rail'|'horse'|'camel'} Mode */

/** @type {WeakMap<object,{ride:Ride,offset:number,scale:number}>} */
const seats=new WeakMap();

// ChestBoat.getSinglePassengerXOffset 沿船头方向偏移单人座位。
const chestBoatPassengerOffset=Math.fround(0.15);

/** @param {number} yaw @param {import('../physics/boatTravel.js').BoatMath} trig */
export function chestBoatSeat(yaw,trig){
  const angle=Math.fround(-yaw*Math.fround(Math.PI/180));
  return {x:chestBoatPassengerOffset*trig.sin(angle),z:chestBoatPassengerOffset*trig.cos(angle)};
}

/** 上车校正可能早于乘客包。物理首次采用后，只允许同一次乘坐复用该校正。
 * @param {Mode} mode @param {Ride} ride @param {Player} player @param {Point} point @param {boolean} [capture] */
export function seatHeight(mode,ride,player,point,capture=false){
  const {lastCorrection:base,replyCompleted}=player.position;
  if(!base||!replyCompleted||base.flags!==0||base.sequence<=(ride.afterDeparture??0))return null;
  const held=seats.get(base),scale=player.body.scale;
  if(scale===null||!Number.isFinite(scale)||scale<=0)return null;
  // 玩家骑乘挂点在脚底上方 0.6 格，随身体缩放。保留原车的挂点，按本次乘客尺寸换算脚位。
  if(held)return held.ride===ride?held.offset+0.6*(held.scale-scale):null;
  const offset=base.y-point.y;
  const heightLimit=mode==='boat'?1.5:mode==='camel'?2.25:1;
  if(!(Math.abs(offset+0.6*(scale-1))<=heightLimit&&
    Math.hypot(base.x-point.x,base.z-point.z)<=(mode==='boat'?0.75:0.5)))return null;
  if(capture)seats.set(base,{ride,offset,scale});
  return offset;
}

/** 缩放属性到达后，下一次物理准备才会刷新身体。两者不同步时不能沿用原净空。
 * @param {Player} player */
export function riderScale(player){
  const scale=Math.fround(player.attributes.attributes.find(a=>a.key==='generic.scale')?.value??1);
  return player.body.scale===scale?scale:null;
}

/** @typedef {import('./walkingPreview.js').WalkingDomain} Domain */
/** @typedef {import('../contracts/kernel.js').WorldReadContext} Read */
/** @typedef {NonNullable<ReturnType<typeof readDrivenVehicle>>} VehicleObservation */

/** 原乘坐和本次驾驶资格均须连续。只有服务端目标或更新的原车校正能用于判定行程。
 * @param {Domain} domain @param {Ride} ride @param {Read} context @param {'boat'|'horse'|'camel'} mode */
export function readDrivenVehicle(domain,ride,context,mode){
  const port=domain.entityPort;
  const control=mode==='boat'?port.boatControl:port.horseControl;
  if(control?.()!==ride||!port.vehicleCorrection||!port.readSnapshot)return null;
  const actor=domain.playerPort.snapshot(),scope=actor.scope;
  if(!actor.coverage.player||actor.deathObserved||actor.abilities.gamemode!==0||!actor.position.replyCompleted||
    scope.sessionRef!==context.sessionRef||scope.epoch!==context.epoch||scope.dimensionEpoch!==context.dimensionEpoch)return null;
  const network=port.readSnapshot(context),view=port.readClientSnapshot(context);
  const source=network.value,client=view.value;
  if(network.reason||view.reason||!source||!client||client.localVehicleId!==ride.entityId||client.vehicleUpdates?.control!==ride||
    source.lastSequence!==client.lastSequence||source.entities.length!==client.entities.length||
    source.binding.worldRevision!==client.binding.worldRevision||
    [source.binding,client.binding].some(b=>b.sessionRef!==scope.sessionRef||b.epoch!==scope.epoch||
      b.dimensionEpoch!==scope.dimensionEpoch||b.configurationEpoch!==scope.configurationEpoch))return null;
  const raw=source.entities.find(r=>r.entityId===ride.entityId);
  const body=client.entities.find(r=>r.entityId===ride.entityId);
  if(!raw||(mode==='horse'?(!ridingSpecies(raw.type.name)||raw.type.name==='minecraft:camel'):
    mode==='camel'?raw.type.name!=='minecraft:camel':raw.type.name!=='minecraft:boat'&&raw.type.name!=='minecraft:chest_boat')||raw.incarnation!==ride.incarnation||raw.lastSequence<ride.sequence||
    body?.type!==raw.type.name||body.incarnation!==ride.incarnation||!body.locallyControlled||
    body.vehicleId!==null||body.rootVehicleId!==ride.entityId||
    body.passengers.length!==1||body.passengers[0]!==actor.identity.entityId||
    raw.passengerInput?.length!==1||raw.passengerInput[0]!==actor.identity.entityId)return null;
  const passenger=port.passenger?.()?.ride;
  if(!passenger||passenger.entityId!==ride.entityId||passenger.incarnation!==ride.incarnation)return null;
  const correction=port.vehicleCorrection();
  if(correction&&correction.ride!==passenger||control()!==ride)return null;
  const {x,y,z}=raw.targetPosition;
  const known=correction&&'unresolved' in correction?null:correction;
  if(correction&&!known&&Math.min(raw.positionSequence,raw.rotationSequence??0)<=correction.sequence)return null;
  const latest=known&&known.sequence>raw.positionSequence?known:null;
  const heading=known&&known.sequence>(raw.rotationSequence??0)?known:raw.rotation;
  const headingSequence=known&&heading===known?known.sequence:raw.rotationSequence??0;
  const position=latest?{x:latest.x,y:latest.y,z:latest.z}:{x,y,z};
  if(![position.x,position.y,position.z].every(Number.isFinite))return null;
  return {ride,passenger,raw,body,actor,position,source,client,correction,heading,headingSequence,sequence:latest?.sequence??raw.positionSequence};
}

/** @param {Domain} domain @param {Read} context @param {VehicleObservation} read @param {Point} to
 * @param {{low:number,high:number,trace:readonly Point[],seat?:{x:number,z:number,yaw:number}}} range @param {number} [confirmed]
 * @param {(box:import('../world/boatPath.js').Barrier,half:number)=>void} [blocked] */
export function unobstructed(domain,context,read,to,range,confirmed=0,blocked){
  const p=read.position,width=read.raw.type.width/2,horse=ridingSpecies(read.raw.type.name);
  const mode=read.raw.type.name==='minecraft:camel'?'camel':horse?'horse':'boat';
  const offset=seatHeight(mode,read.passenger,read.actor,p);
  if(offset===null)return false;
  const scale=riderScale(read.actor);
  if(scale===null)return false;
  const rider=playerPoseDimensions(0,scale);
  // 转向时运输船的座位绕船心转动。乘客通过整段航迹时给偏移量留出空间。
  const seat=rider.width/2+(read.raw.type.name==='minecraft:chest_boat'?chestBoatPassengerOffset:0);
  const yaw=read.heading?.yaw;
  const fixed=range.seat&&yaw!=null&&headingDifference(range.seat.yaw,yaw)===0?range.seat:null;
  const low=Math.min(p.y,range.low),high=Math.max(p.y,range.high);
  const deck=high+read.raw.type.height,feet=low+offset,head=high+offset+rider.height;
  const clearanceHeight=read.raw.type.name==='minecraft:camel'?4:3;
  // 方块净空覆盖车体、脚位和按本种坐骑实际坐高计算的骑手头顶。
  if(seat>width||feet<Math.floor(horse?range.low:to.y)||head>(horse?high:Math.floor(to.y))+clearanceHeight)return false;
  const points=[p,...range.trace.slice(confirmed),to],xs=points.map(q=>q.x),zs=points.map(q=>q.z);
  const bounds={minX:Math.min(...xs)-width,maxX:Math.max(...xs)+width,
    minZ:Math.min(...zs)-width,maxZ:Math.max(...zs)+width,minY:Math.min(low,feet),maxY:Math.max(deck,head)};
  /** @type {Map<import('../contracts/block-rules.js').CollisionBox,number>|null} */
  const occupied=blocked?new Map():null;
  /** @param {import('../contracts/block-rules.js').CollisionBox} b */
  const hit=b=>{
    if(b.minX>=bounds.maxX||b.maxX<=bounds.minX||b.minZ>=bounds.maxZ||b.maxZ<=bounds.minZ)return false;
    const hull=b.minY<deck&&b.maxY>low;
    const half=hull?width:b.minY<head&&b.maxY>feet?seat:0;
    if(!half)return false;
    // 直航时座位偏移不变。只高于船体的障碍按真实乘客中心平移，改道后再按转向净空复查。
    const riderOnly=!hull&&fixed?{minX:b.minX-fixed.x,maxX:b.maxX-fixed.x,
      minZ:b.minZ-fixed.z,maxZ:b.maxZ-fixed.z}:null;
    const crosses=points.some((q,i)=>{
      if(!i)return false;
      const prev=points[i-1];
      if(riderOnly)return sweptAlong(prev,q,rider.width/2,riderOnly);
      if(!horse||low===high)return sweptAlong(prev,q,half,b);
      // 全程高度只用于筛出附近实体。逐段按当刻蹄位分别检查马身和骑手。
      const base=Math.min(prev.y,q.y),top=Math.max(prev.y,q.y);
      if(b.minY<top+read.raw.type.height&&b.maxY>base)return sweptAlong(prev,q,width,b);
      return b.minY<top+offset+rider.height&&b.maxY>base+offset&&sweptAlong(prev,q,seat,b);
    });
    if(!crosses)return false;
    if(!occupied)return true;
    occupied.set(b,half);
    return false;
  };
  const collisions=domain.entityPort.readCollisions(bounds,context);
  if(!collisions.shapes||collisions.shapes.some(shape=>shape.boxes.some(hit))||!collisions.isCurrent()||
    collisions.binding.worldRevision!==read.client.binding.worldRevision)return false;
  // 网络目标无法覆盖插值中的身体，也不含属性缩放。两处都要留出通道。
  const bodies=new Map(read.client.entities.map(body=>[body.entityId,body]));
  for(const entity of read.source.entities){
    if(entity.entityId===read.ride.entityId||entity.entityId===read.actor.identity.entityId)continue;
    const body=bodies.get(entity.entityId),other=entity.targetPosition;
    if(!body||body.type!==entity.type.name||body.incarnation!==entity.incarnation)return false;
    if(body.armorStandMarker)continue;
    const box=body.possiblePickBounds;
    if(body.bounds&&hit(body.bounds)||box&&box!==body.bounds&&hit(box))return false;
    // 已包含目标的实际姿态和缩放盒优先。没有覆盖网络目标时仍检查注册表尺寸。
    if(box&&other.x>=box.minX&&other.x<=box.maxX&&other.z>=box.minZ&&other.z<=box.maxZ&&
      other.y>=box.minY&&other.y<=box.maxY)continue;
    const {width:w,height:h}=entity.type;
    if(w<=0||h<=0||entity.type.name==='minecraft:item'||entity.type.name==='minecraft:experience_orb')continue;
    if(hit({minX:other.x-w/2,maxX:other.x+w/2,minZ:other.z-w/2,maxZ:other.z+w/2,minY:other.y,maxY:other.y+h}))return false;
  }
  if(occupied?.size&&blocked){
    // 只有当前完整读数才能给出绕行候选。实体两端及插值过程中可能占据的范围都要绕开。
    if(!collisions.isCurrent()||context.signal.aborted||context.clock.nowMonoMs()>=context.deadlineMonoMs)return false;
    for(const [box,half] of occupied)blocked(box,half);
    return false;
  }
  return true;
}

/** 绝对角度可跨过整圈，实体角度包按整圈的 1/256 取整。
 * @param {number} actual @param {number} expected */
export function headingMatches(actual,expected){
  const code=Math.fround(Math.fround(expected*256)/360);
  return headingDifference(actual,expected)===0||
    headingDifference(actual,Math.floor(code)*360/256)===0||
    headingDifference(actual,Math.trunc(code)*360/256)===0;
}

/** @typedef {Point & {yaw:number,pitch:number}} VehiclePose */

/** 1.21.1 AbstractHorse.tickRidden 按已提交的骑手视角转头，马位不随转头前进。
 * @param {VehiclePose} pose @param {{yaw:number,pitch:number}} view */
export function riddenPose(pose,view){
  return {...pose,yaw:Math.fround(view.yaw)%360,pitch:Math.fround(Math.fround(view.pitch)*0.5)};
}

/** 俯仰角有上下限，不能通过加减整圈来解释越界的回包。
 * @param {number} actual @param {number} expected */
export function pitchMatches(actual,expected){
  return Math.abs(actual)<=90&&Math.abs(expected)<=90&&headingMatches(actual,expected);
}

/** 同包位姿共同定位到一个已发帧。后续单独的朝向或位置只推进自己的线序。
 * 同一条旧回包不能随着新帧写出而被重新解释。
 * @param {VehicleObservation} origin @param {readonly VehiclePose[]} frames
 * @param {(v:Point,written:number)=>boolean} allowedVelocity
 * @param {(read:VehicleObservation,point:Point,index:number,relative:boolean)=>boolean} allowedPosition
 * @param {(point:Point)=>boolean} withinGoal */
export function trackVehicleFrames(origin,frames,allowedVelocity,allowedPosition,withinGoal){
  const initial={...origin.position,yaw:origin.heading?.yaw,pitch:origin.heading?.pitch};
  let through=origin.client.lastSequence,lastPosition=origin.sequence,lastHeading=origin.headingSequence,confirmed=0,turned=0;
  let prior=origin.position,priorYaw=origin.heading?.yaw,relative=false;
  /** @param {number} first @param {number} written @param {Point|null} p
   * @param {{yaw:number|null,pitch:number|null}|null} orientation */
  function match(first,written,p,orientation){
    let best=0.003,index=-1;
    for(let i=first;i<=written;i++){
      const pose=i?frames[i-1]:initial;
      if(orientation&&(orientation.yaw==null||orientation.pitch==null||pose.yaw==null||pose.pitch==null||
        !headingMatches(orientation.yaw,pose.yaw)||!pitchMatches(orientation.pitch,pose.pitch)))continue;
      if(!p)return i;
      const gap=Math.hypot(p.x-pose.x,p.y-pose.y,p.z-pose.z);
      if(gap<best){best=gap;index=i;}
    }
    return index;
  }
  /** @param {VehicleObservation} read @param {number} written */
  return (read,written)=>{
    if(!read.heading||read.sequence<lastPosition||read.headingSequence<lastHeading||
      written<Math.max(confirmed,turned)||written>frames.length)return null;
    const window=read.client.vehicleUpdates;
    if(!window||window.control!==origin.ride||window.discardedThrough>through||read.client.lastSequence<through)return null;
    // 轨迹的量化容差大于停稳阈值。同一刻内往返或短暂加速仍要打断连续停稳。
    let steady=true,previous=prior;
    for(const {sequence,position,rotation,velocity,relative:delta} of window.updates){
      if(sequence<=through)continue;
      if(velocity){
        if(!allowedVelocity(velocity,written))return null;
        if((read.raw.type.name==='minecraft:boat'||read.raw.type.name==='minecraft:chest_boat')&&
          Math.hypot(velocity.x,velocity.y,velocity.z)>=0.001)steady=false;
      }
      if(!position&&!rotation)continue;
      const from=position&&rotation?Math.max(confirmed,turned):position?confirmed:turned;
      const index=match(from,written,position,rotation);
      if(index<0||position&&!allowedPosition(read,position,index,delta===true))return null;
      if(position){
        // 轨迹合法也可能短暂离开目标半径。即使本刻已返回，停稳仍须从下一刻重新累计。
        if(!withinGoal(position))steady=false;
        for(const base of [prior,previous])
          if(Math.hypot(position.x-base.x,position.y-base.y,position.z-base.z)>=0.001)steady=false;
        previous=position;confirmed=index;lastPosition=sequence;relative=delta===true;
      }
      if(rotation){
        if(rotation.yaw!==priorYaw)steady=false;
        turned=index;lastHeading=sequence;
      }
    }
    const correction=read.correction;
    if(correction&&correction.ride===origin.ride&&!('unresolved' in correction)&&
      correction.sequence>Math.max(lastPosition,lastHeading)){
      const position={x:correction.x,y:correction.y,z:correction.z},orientation={yaw:correction.yaw,pitch:correction.pitch};
      const index=match(Math.max(confirmed,turned),written,position,orientation);
      if(index<0||!allowedPosition(read,position,index,false))return null;
      if(!withinGoal(position))steady=false;
      for(const base of [prior,previous])
        if(Math.hypot(position.x-base.x,position.y-base.y,position.z-base.z)>=0.001)steady=false;
      previous=position;confirmed=index;turned=index;relative=false;
      lastPosition=correction.sequence;
      if(correction.sequence>=read.headingSequence)lastHeading=correction.sequence;
    }
    if(lastPosition<read.sequence){
      const index=match(confirmed,written,read.position,null);
      if(index<0||!allowedPosition(read,read.position,index,false))return null;
      if(!withinGoal(read.position))steady=false;
      for(const base of [prior,previous])
        if(Math.hypot(read.position.x-base.x,read.position.y-base.y,read.position.z-base.z)>=0.001)steady=false;
      previous=read.position;confirmed=index;lastPosition=read.sequence;relative=false;
    }
    if(lastHeading<read.headingSequence){
      if(!read.heading)return null;
      const orientation={yaw:read.heading.yaw,pitch:read.heading.pitch};
      const index=match(turned,written,null,orientation);
      if(index<0)return null;
      if(read.heading.yaw!==priorYaw)steady=false;
      turned=index;lastHeading=read.headingSequence;
    }
    if(lastPosition!==read.sequence||lastHeading!==read.headingSequence)return null;
    through=read.client.lastSequence;prior=read.position;priorYaw=read.heading.yaw;
    return {index:confirmed,direction:turned,steady,relative,inRange:withinGoal(read.position)};
  };
}

/** 相对位置包的零差量会保留上次绝对坐标的小数。三个轴都要与已发位置落在相同的协议档位。
 * @param {Point} current @param {Point} sent */
export function sameVehiclePosition(current,sent){
  return Math.round(current.x*4096)===Math.round(sent.x*4096)&&
    Math.round(current.y*4096)===Math.round(sent.y*4096)&&Math.round(current.z*4096)===Math.round(sent.z*4096);
}

/** @type {WeakMap<Ride,{after:number,positionAfter:number,headingAfter:number,pose:VehiclePose}>} */
const unresolved=new WeakMap();

/** 行程中断时，最后可能写出的车马位置不能被下一次请求当作从未发过。
 * @param {VehicleObservation} origin @param {VehiclePose} pose @param {number} positionAfter
 * @param {number} headingAfter */
export function rememberUnconfirmedPose(origin,pose,positionAfter,headingAfter){
  unresolved.set(origin.passenger,{after:Math.max(origin.sequence,origin.headingSequence,positionAfter,headingAfter),
    positionAfter,headingAfter,pose});
}

/** 后续查询可以采纳迟到的原车回包或新校正。原乘坐已结束时不会把旧行程带给新乘客。
 * @param {VehicleObservation} read */
export function vehiclePositionReady(read){
  const pending=unresolved.get(read.passenger);
  if(!pending)return true;
  const {after,pose}=pending,{correction,position:p,heading}=read;
  if(!correction||'unresolved' in correction||correction.sequence<=after){
    if(read.sequence<=pending.positionAfter||read.headingSequence<=pending.headingAfter||
      heading?.yaw==null||heading.pitch==null||!headingMatches(heading.yaw,pose.yaw)||!pitchMatches(heading.pitch,pose.pitch)||
      !sameVehiclePosition(p,pose))return false;
  }
  return true;
}

/** 只有新行程的停稳回执可以结清本次乘坐的未决位置，路线预览不写入状态。
 * @param {VehicleObservation} read */
export function confirmVehicleStop(read){
  unresolved.delete(read.passenger);
}

/** 收尾未确认时保留已知位置与发送事实，不能继续宣称已稳定到站。
 * @param {Mode} mode @param {boolean|null} sent @param {boolean} moved @param {Point|null} position
 * @param {string|null} message @param {boolean} [unknown] @param {string} [species]
 * @returns {import('../contracts/action-result.js').ActionResult} */
export function vehicleResult(mode,sent,moved,position,message,unknown=false,species){
  if(sent===null)return createActionResult('unknown',null);
  const animal=species?ridingName(species)??'马':'马';
  const prefix=mode==='boat'?'木船航行 · ':mode==='horse'||mode==='camel'?'骑'+animal+'行程 · ':'矿车行程 · ';
  const success=mode==='boat'?'原船已在目标水面停稳。':mode==='horse'||mode==='camel'?'原'+animal+'已在目标位置停稳。':'已在目标制动轨停稳。';
  const arrived=message===null&&!unknown;
  const data={arrived,position,sentToServer:sent,message:prefix+(message??success)};
  const result=createActionResult(unknown?'unknown':arrived?'achieved':sent||moved?'partial':'unmet',data,cleanup=>{
    if(cleanup.status==='settled'&&cleanup.unknownEffects?.length===0)return result;
    return createActionResult('unknown',{...data,arrived:false,message:prefix+'行程收尾未确认，请先查询原操作和当前位置。'});
  });
  return result;
}
