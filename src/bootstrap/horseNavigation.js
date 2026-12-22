import { camelPoseStable, ridingOffset } from '../world/horseState.js';
import { createRidingControl, gap } from './ridingControl.js';
import { readDrivenVehicle, vehiclePositionReady, riderScale, seatHeight, unobstructed, headingMatches, pitchMatches, riddenPose, trackVehicleFrames } from './vehicleNavigation.js';
import { planHorseTravel, planHorseDescent, planHorseJumpTravel } from '../physics/horseTravel.js';
import { hoofLevel, horseBends, horseJumpBarriers, horsePath, horsePathCurrent, horseBorderCurrent, horseGrades, turningGrades } from '../world/horsePath.js';
import { defaultWalkingDistance, horseTravel } from '../contracts/walking.js';
import { atWalkingGoal } from '../world/walkingPath.js';
import { playerPoseDimensions } from '../world/playerBody.js';

/** @typedef {import('./walkingPreview.js').WalkingDomain} Domain */
/** @typedef {import('../contracts/entity-client.js').Ride} Ride */
/** @typedef {import('../contracts/kernel.js').WorldReadContext} Read */
/** @typedef {import('../contracts/walking.js').WalkingTarget} Goal */
/** @typedef {import('../contracts/walking.js').Point} Point */
/** @typedef {import('./vehicleNavigation.js').VehicleObservation} Observation */
/** @typedef {import('../world/horsePath.js').Ground} Ground */
/** @typedef {import('../world/horsePath.js').Barrier} Barrier */

const changed='坐骑、乘客、鞍具或位置校正已变化，请重新查看乘坐状态。';
const blocked='请检查沿途整块地面、坐骑两侧和骑手头顶的净空。';

/** @param {Point} v */
function unforced(v){return v.x===0&&v.z===0&&v.y<=0&&v.y>=-0.08;}

/** 受本地骑手控制时服务器可将马的水平速度置零。只用它排除外力，不能用它代替实际马位。
 * @param {Observation} read */
function quiet(read){
  const velocity=read.raw.velocity,horse=read.body.horse;
  return !!horse?.eligible&&horse.gravity===0.08&&horse.speed!==null&&horse.speed>0&&horse.scale===1&&
    !!velocity&&unforced(velocity);
}

/** @param {Domain} domain @param {Read} context @param {Observation} read @param {Goal} goal
 * @param {Ground} ground @param {{yaw:number|null,pitch:number|null}} [view] @param {'horse'|'camel'} [mode] */
function chartHorse(domain,context,read,goal,ground,view=read.actor.position.position,mode='horse'){
  const {actor,position:start,heading,body}=read;
  const {yaw:riderYaw,pitch:riderPitch}=view,horse=body.horse;
  if(!quiet(read)||!horse?.speed||!horse.width||riderScale(actor)!==1||!Number.isInteger(start.y)||
    heading?.yaw==null||heading.pitch==null||riderYaw===null||riderPitch===null)return null;
  const offset=seatHeight(mode,read.passenger,actor,start);
  const expectedSeat=ridingOffset(read.raw.type.name);
  if(offset===null||expectedSeat===null||Math.abs(offset-expectedSeat)>0.01)return null;
  const alreadyThere=atWalkingGoal(start,goal);
  if(mode==='camel'&&(!camelPoseStable(horse,domain.readWorldAge?.()?.age??null)||Math.fround(horse.speed)!==Math.fround(0.09)||
    start.y!==goal.y||!read.raw.velocity||read.raw.velocity.x!==0||read.raw.velocity.y!==0||read.raw.velocity.z!==0))return null;
  if(mode==='camel'&&!alreadyThere&&(Math.hypot(goal.x-start.x,goal.z-start.z)>3||riderPitch!==0||heading.pitch!==0||
    !headingMatches(riderYaw,heading.yaw)||Math.hypot(goal.x-start.x,goal.z-start.z)>0&&
      !headingMatches(Math.atan2(-(goal.x-start.x),goal.z-start.z)*180/Math.PI,heading.yaw)))return null;
  const horseHeight=horse?.height??0,riderOffset=(offset??0)+0.15;
  const live=()=>!context.signal.aborted&&context.clock.nowMonoMs()<context.deadlineMonoMs&&
    domain.entityPort.horseControl?.()===read.ride;
  const initial={...start,yaw:heading.yaw,pitch:heading.pitch,riderYaw,riderPitch};
  const {width,speed,jumpStrength}=horse;
  /** @param {readonly (import('../world/horsePath.js').Rise|null)[]} stages
   * @param {readonly Point[]} bends @param {(walls:readonly Barrier[])=>void} [blocked]
   * @param {readonly import('../physics/horseTravel.js').HorseFrame[]|null} [movementOverride]
   * @param {readonly Barrier[]} [jumpWalls] */
  function testRoute(stages,bends,blocked,movementOverride,jumpWalls){
    /** @type {import('../physics/horseTravel.js').HorseFrame[]} */const frames=[];
    /** @type {{path:NonNullable<ReturnType<typeof horsePath>>,through:number}[]} */const legs=[];
    let current=initial,distance=0;
    for(const [index,rise] of stages.entries()){
      if(!live())return null;
      const next=stages[index+1],down=rise&&current.y===rise.level+1;
      // 中途在相邻台沿之间滑停。下一段沿用真实的预计停点和末次骑手视角，不能吸附到格心。
      const waypoint=rise&&next?{x:current.x,y:down?rise.level:rise.level+1,z:current.z,
        distance:rise.axis===next.axis?defaultWalkingDistance:Math.min(goal.distance??defaultWalkingDistance,defaultWalkingDistance),
        [rise.axis]:rise.turnAt??(rise.edge+next.edge)/2}:goal;
      const target=rise?{...waypoint,[rise.axis==='x'?'z':'x']:current[rise.axis==='x'?'z':'x']}:waypoint;
      const movement=movementOverride&&index===0?movementOverride:down&&rise?planHorseDescent(current,target,speed,live,{...rise,half:width/2},waypoint):
        planHorseTravel(current,rise?{...target,y:current.y}:target,speed,live,bends,!!rise,waypoint);
      if(!movement||frames.length+movement.length>horseTravel.ticks)return null;
      if(mode==='camel'&&movement.some(frame=>!headingMatches(frame.state.yaw,initial.yaw)||
        !headingMatches(frame.yaw,initial.riderYaw)))return null;
      const segment=rise&&!down?movement.map(frame=>({...frame,state:{...frame.state,y:hoofLevel(rise,frame.state,width/2)}})):movement;
      const points=segment.map(frame=>frame.state),stop=points.at(-1)??current;
      if(!atWalkingGoal(stop,waypoint))return null;
      const from={x:current.x,y:current.y,z:current.z},end={x:stop.x,y:stop.y,z:stop.z};
      const jumped=segment.some(frame=>frame.jumpPower!==undefined),rider=playerPoseDimensions(0,1);
      const clearance={height:horseHeight,offset:riderOffset,riderHeight:rider.height,riderHalf:rider.width/2};
      const path=horsePath(domain.worldPort,context,from,end,points,width,ground,rise?undefined:blocked,rise,jumped,clearance);
      if(!path)return null;
      for(const frame of segment){
        const prior=frames.at(-1)?.state??start;
        distance+=Math.hypot(frame.state.x-prior.x,frame.state.z-prior.z);
        if(distance>horseTravel.range)return null;
        frames.push(frame);
      }
      legs.push({path,through:frames.length});
      const last=segment.at(-1);
      if(last)current={...last.state,riderYaw:last.yaw,riderPitch:last.pitch};
    }
    const end={x:current.x,y:current.y,z:current.z};
    const trace=frames.map(frame=>frame.state),levels=[start.y,...trace.map(p=>p.y)];
    const range={low:Math.min(...levels),high:Math.max(...levels),trace};
    if(!legs.length||!atWalkingGoal(end,goal)||!unobstructed(domain,context,read,end,range)||!live())return null;
    return {start,end,range,legs,frames};
  }
  /** 试算别的转向点时，之前选中的路段可能已经过时。交付预览和驾驶共用同一次复核。
   * @param {ReturnType<typeof testRoute>} course */
  function current(course){
    if(!course||!live())return null;
    const dim=domain.worldPort.readDimension(context);
    if(!dim.value||dim.reason||dim.epoch!==context.epoch||dim.dimensionEpoch!==context.dimensionEpoch||
      !course.legs.every(({path})=>path.revision===dim.stateRevision&&
        horseBorderCurrent(domain.worldPort,context,path.lane,start,path.revision)))return null;
    return live()&&domain.entityPort.vehicleFrameCurrent?.(context,read.ride,read.correction,read.client.revision,
      read.client.binding.worldRevision,dim.stateRevision)===true?course:null;
  }
  /** @type {readonly Barrier[]} */let walls=[];
  if(start.y===goal.y){
    const direct=testRoute([null],[],obstacles=>{walls=obstacles;});
    if(direct||!live()||atWalkingGoal(start,goal))return current(direct);
  }
  // A failed Camel direct path cannot fall through to the horse's grade, jump, or bend planner.
  if(mode==='camel')return null;
  const edges=horseGrades(domain.worldPort,context,start,goal,width,ground);
  let best=edges?testRoute(edges,[]):null;
  for(const slopes of turningGrades(domain.worldPort,context,start,goal,width,ground)){
    if(!live())return null;
    const candidate=testRoute(slopes,[]);
    if(candidate&&(!best||candidate.frames.length<best.frames.length))best=candidate;
  }
  let jumped=false;
  const jumpWalls=horseJumpBarriers(domain.worldPort,context,start,goal,width,ground);
  if(jumpWalls?.length&&horse.jumpStrength!==null){
    for(let launch=0;launch<horseTravel.ticks-2;launch++){
      if(!live())return null;
      const movement=planHorseJumpTravel(initial,goal,speed,horse.jumpStrength,live,launch);
      const candidate=movement&&testRoute([null],[],undefined,movement,jumpWalls);
      if(candidate&&(!best||candidate.frames.length<best.frames.length)){best=candidate;jumped=true;break;}
    }
  }
  for(const bends of jumped?[]:horseBends(start,goal,width,walls)){
    if(!live())return null;
    const candidate=testRoute([null],bends);
    if(candidate&&(!best||candidate.frames.length<best.frames.length))best=candidate;
  }
  return current(best);
}

/** @param {Domain} domain @param {Goal} goal @param {Read} context
 * @param {Ground} ground @returns {import('../contracts/walking.js').WalkingPlan} */
/** @param {Domain} domain @param {Goal} goal @param {Read} context @param {Ground} ground @param {'horse'|'camel'} mode
 * @returns {import('../contracts/walking.js').WalkingPlan} */
function previewRidingMount(domain,goal,context,ground,mode){
  try{
    const ride=domain.entityPort.horseControl?.();
    if(!ride)return {route:null,reason:'unsupported'};
    const read=readDrivenVehicle(domain,ride,context,mode);
    if(!read||!vehiclePositionReady(read)||read.body.horse?.speed==null||
      mode==='camel'&&!camelPoseStable(read.body.horse,domain.readWorldAge?.()?.age??null))return {route:null,reason:'not_synced'};
    const plan=chartHorse(domain,context,read,goal,ground,undefined,mode);
    if(!plan)return {route:null,reason:'obstructed'};
    const route=[];
    // 直角转向或途中改变升降方向时，保留起点和各段真正的停点，供预览核对落脚距离。
    const first=plan.legs[0].path.lane.rise;
    const marked=plan.frames.some(frame=>frame.jumpPower!==undefined)||plan.legs.some(({path})=>path.lane.rise?.axis!==first?.axis||path.lane.rise?.sign!==first?.sign);
    if(marked)route.push(Object.freeze({...plan.start}));
    let last=plan.start,previous=plan.start;
    let leg=0;
    for(const [i,p] of plan.range.trace.entries()){
      if(i>=plan.legs[leg].through){
        leg++;
        if(marked&&gap(previous,last)>0){
          route.push(Object.freeze({x:previous.x,y:previous.y,z:previous.z}));
          last=previous;
        }
      }
      const {rise,half,from,to}=plan.legs[leg].path.lane;
      // 预览只列台沿和落地后的蹄位，执行仍使用全部空中帧。
      if(!Number.isInteger(p.y))continue;
      // 后缘已过台沿而 Y 尚未下降时，水平速度可能已经归零。预览保留最后有支撑的位置。
      if(rise&&from.y>to.y&&p.y===from.y&&hoofLevel(rise,p,half)!==p.y)continue;
      const landing=p.y<previous.y;
      if(p.y!==previous.y&&(!route.length||gap(previous,last)>0)){
        route.push(Object.freeze({x:previous.x,y:previous.y,z:previous.z}));
        last=previous;
      }
      previous=p;
      if(landing?gap(p,plan.end)===0:gap(p,last)<0.5||gap(p,plan.end)<0.25)continue;
      route.push(Object.freeze({x:p.x,y:p.y,z:p.z}));
      last=p;
    }
    if(plan.frames.length)route.push(Object.freeze(plan.end));
    return {route:Object.freeze(route),reason:null};
  }catch{return {route:null,reason:'not_synced'};}
}

/** @param {Domain} domain @param {Goal} goal @param {Read} context
 * @param {Ground} ground @returns {import('../contracts/walking.js').WalkingPlan} */
export function previewHorse(domain,goal,context,ground){return previewRidingMount(domain,goal,context,ground,'horse');}
/** @param {Domain} domain @param {Goal} goal @param {Read} context
 * @param {Ground} ground @returns {import('../contracts/walking.js').WalkingPlan} */
export function previewCamel(domain,goal,context,ground){return previewRidingMount(domain,goal,context,ground,'camel');}

/** @param {import('./ridingControl.js').Ports & {ground:Ground}} ports @param {'horse'|'camel'} mode */
function createRidingMountNavigation(ports,mode){
  return createRidingControl(ports,{
    mode,changed,blocked,
    mount:mode==='camel'?'请先独自骑上已装鞍且站稳的成年骆驼。':'请先独自骑上已驯服且装鞍的成年普通马、驴、骡、骷髅马或僵尸马。',
    stalled:'坐骑没有持续前进，请核对原坐骑和前方地面。',
    control:domain=>domain.entityPort.horseControl?.()??null,
    plan(domain,ride,goal,context){
      const first=readDrivenVehicle(domain,ride,context,mode);
      if(!first)return {reason:mode==='camel'?'原骆驼、单人乘坐和坐骑校正尚未同时同步，请重新查看。':changed};
      const species=first.raw.type.name;
      if(!vehiclePositionReady(first))return {species,reason:'上次骑行的位置尚未确认，请等待原坐骑同步。'};
      if(mode==='camel'&&!camelPoseStable(first.body.horse,domain.readWorldAge?.()?.age??null))
        return {species,reason:'骆驼站姿转场尚未结束，请等待服务端时间和姿态同步。'};
      // 上一帧可能只更新了玩家预测，马头必须使用实际已提交的骑手视角。
      const {lastSent,pending,uncertain,disposed}=ports.motion();
      if(!lastSent||pending||uncertain||disposed)return {species,reason:mode==='camel'?'骑手视角或运动回执尚未同步，请稍后重新查看。':changed};
      const course=chartHorse(domain,context,first,goal,ports.ground,lastSent,mode);
      if(!course)return {species,reason:first.body.horse?.speed==null?'坐骑移速尚未同步，请稍后再试。':mode==='camel'?
        '骆驼仅支持站稳、未冲刺、同高且已对准的直线路线，长度不超过 3 格。':
        '请在普通整块上停稳，检查路线、逐级落脚处、净空与到达半径，行程最多 12 格。',position:first.position};
      const {start,end,legs,range,frames}=course;
      /** @param {Point} position @param {number} index */
      const borders=(position,index)=>legs.every(({path,through})=>through<index||
        horseBorderCurrent(domain.worldPort,context,path.remaining,position,path.revision));
      /** @type {import('./ridingControl.js').Input[]} */
      const inputs=frames.map(({state,yaw,pitch,forward,jumpPower},i)=>({view:{yaw,pitch},
        stageStart:jumpPower!==undefined||!!legs[0].path.lane.rise&&(!i||legs.some(leg=>leg.through===i)),
        command:{kind:'horse',step:{...state,forward,...(jumpPower===undefined?{}:{jumpPower})}}}));
      /** @param {Observation} read @param {Point} position @param {number} index @param {boolean} relative */
      function clear(read,position,index,relative){
        const expected=index?frames[index-1].state:start;
        const active=legs.find(leg=>leg.through>=index);
        if(!active)return false;
        const confirmed=index-(active.through-active.path.lane.trace.length);
        if(!horsePathCurrent(domain.worldPort,context,active.path,position,expected,frames[index]?.state??end,relative,confirmed))
          return false;
        for(const {path,through} of legs){
          if(through<index||path.revision===active.path.revision)continue;
          const p=path.lane.from;
          if(!horsePathCurrent(domain.worldPort,context,path,p,p,p)||path.revision!==active.path.revision)return false;
        }
        return unobstructed(domain,context,{...read,position},end,range,index)&&borders(position,index);
      }
      // 每次实际写出先对应 vehicle_move，再对应服务端以本刻骑手视角更新的同一马位。
      // 两个阶段都只核准本步位置，按线序归约后不允许方向回退。
      const poses=frames.flatMap(frame=>[frame.state,riddenPose(frame.state,frame)]);
      const mount=first.body.horse,jumpIndex=frames.findIndex(frame=>frame.jumpPower!==undefined),jumping=jumpIndex>=0,
        landingIndex=jumping?frames.findIndex((frame,index)=>index>jumpIndex&&frame.state.y===start.y):-1,
        jumpStrength=mount?.jumpStrength??null,speed=mount?.speed??0;
      /** @param {Point} velocity @param {number} written */
      const allowedVelocity=(velocity,written)=>{
        const frameIndex=Math.floor((written-1)/2),airborne=jumping&&frameIndex>=jumpIndex&&(landingIndex<0||frameIndex<landingIndex);
        return unforced(velocity)||airborne&&jumpStrength!==null&&
        [velocity.x,velocity.y,velocity.z].every(Number.isFinite)&&Math.hypot(velocity.x,velocity.z)<=speed*1.5+0.01&&
        velocity.y>=-1&&velocity.y<=jumpStrength+0.2;
      };
      const progress=trackVehicleFrames(first,poses,allowedVelocity,
        (read,position,stage,relative)=>clear(read,position,Math.ceil(stage/2),relative),position=>atWalkingGoal(position,goal));
      return {origin:first,start,end,inputs,read(written){
        const read=readDrivenVehicle(domain,ride,context,mode);
        if(!read)return null;
        if(read.raw.type.name!==first.raw.type.name)return null;
        if(read.actor.scope!==first.actor.scope)return null;
        if(read.passenger!==first.passenger)return null;
        if(read.correction&&('unresolved' in read.correction||read.correction.ride!==read.passenger))return null;
        if(read.actor.position.lastCorrection!==first.actor.position.lastCorrection)return null;
        if(read.actor.position.lastVelocityInput!==first.actor.position.lastVelocityInput)return null;
        if(riderScale(read.actor)!==1)return null;
        if(read.body.horse?.speed!==speed)return null;
        if(read.body.horse?.jumpStrength!==jumpStrength)return null;
        const currentHorse=read.body.horse;
        if(mode==='camel'&&(currentHorse?.poseChangeTick!==mount?.poseChangeTick||
          !camelPoseStable(currentHorse,domain.readWorldAge?.()?.age??null)))return null;
        if(jumping?!currentHorse?.rideEligible||currentHorse?.rearing&&written<=jumpIndex:!quiet(read)){
          return null;
        }
        if(read.position.y<range.low-0.003||read.position.y>range.high+0.003)return null;
        const match=progress(read,written*2);
        if(!match)return null;
        const index=Math.ceil(match.index/2);
        const {client,position}=read;
        const heading=read.heading?.yaw??null,final=frames.at(-1);
        return {position,sequence:read.sequence,heading,headingSequence:read.headingSequence,ticks:client.ticks,revision:client.revision,
          moved:index>0&&read.sequence>first.sequence&&gap(position,start)>0.003,
          quiet:match.steady&&(!final||heading!==null&&read.heading?.pitch!=null&&headingMatches(heading,final.state.yaw)&&
            pitchMatches(read.heading.pitch,final.state.pitch)),
          inRange:match.inRange,
          clear:()=>clear(read,position,index,match.relative),
          unchanged:()=>{
            const latest=domain.entityPort.readClientSnapshot(context),currentHorse=latest.value?.entities.find(row=>row.entityId===ride.entityId)?.horse;
            return !latest.reason&&currentHorse?.rideEligible===true&&
              (mode!=='camel'||currentHorse.poseChangeTick===mount?.poseChangeTick&&
                camelPoseStable(currentHorse,domain.readWorldAge?.()?.age??null))&&
              currentHorse.speed===speed&&currentHorse.jumpStrength===jumpStrength&&
              riderScale(domain.playerPort.snapshot())===1&&
              domain.entityPort.vehicleFrameCurrent?.(context,ride,first.correction,client.revision,
                client.binding.worldRevision,legs[legs.length-1].path.revision)===true&&borders(position,index);
          }};
      }};
    }
  });
}

/** @param {import('./ridingControl.js').Ports & {ground:Ground}} ports */
export function createHorseNavigation(ports){return createRidingMountNavigation(ports,'horse');}
/** @param {import('./ridingControl.js').Ports & {ground:Ground}} ports */
export function createCamelNavigation(ports){return createRidingMountNavigation(ports,'camel');}
