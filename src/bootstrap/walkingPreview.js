import { streamBend, checkBend } from '../world/streamBend.js';
import { bendFrame, bendProfile, bendTicks } from '../physics/streamBendSteering.js';
import { upstreamPath, checkUpstream } from '../world/upstreamPath.js';
import { previewRail } from './railNavigation.js';
import { previewHorse, previewCamel } from './horseNavigation.js';
import { previewBoat } from './boatNavigation.js';
import { canEstimateAscent, canFloat, canEstimateDive, lowSwimAir, swimAir, swimPath, swimDepthLimit, breathingTicks,
  swimTicks, swimFrameMs, swimBreathingReserve, swimSettleTicks } from '../world/swimPath.js';
import { horizontallyStill, walkingSteering, wadingProfile } from '../physics/walkingSteering.js';
import { ascentPoint } from '../physics/swimSteering.js';
import { walkingPortal } from './portalControl.js';
import { defaultWalkingDistance, isWalkingTarget, walkingHeightTolerance, walkingRouteLimit } from '../contracts/walking.js';
import { atWalkingGoal, findWalkingPath, walkingLimits } from '../world/walkingPath.js';
import { createWalkingSurface, WalkingStopped } from '../world/walkingSurface.js';
import { playerPoseDimensions } from '../world/playerBody.js';

/** @typedef {import('../contracts/walking.js').Point} Point */
/** @typedef {import('../contracts/walking.js').WalkingTarget} Target */
/** @typedef {import('../contracts/walking.js').WalkingReason} Reason */
/** @typedef {import('../contracts/walking.js').WalkingPlan} Plan */
/** @typedef {{route:readonly Point[],level:number,mode:Target['mode'],domain:WalkingDomain,scope:object,
 * course:Crossing,flow?:{read:FluidRead,revision:number,values:Map<string,ReturnType<FluidRead>>},preferred:readonly Target[],
 * surfaced?:{x:number,z:number,revision:number,world:number,sequence:number}}} Swim */
/** @typedef {import('../contracts/walking.js').StreamRetreat} Retreat */
/** @typedef {import('../contracts/walking.js').WaterStage} Stage */
/** @typedef {{domain:WalkingDomain,scope:object,stages:readonly Stage[],index:number,detoured?:boolean}} Crossing */
/** @typedef {{domain:WalkingDomain,scope:object,path:import('../world/upstreamPath.js').Stream,flow?:Swim['flow']}} Channel */
/** @typedef {{domain:WalkingDomain,scope:object,path:import('../world/streamBend.js').StreamBend,flow?:Swim['flow']}} Bend */
/** @typedef {import('../contracts/walking.js').BendStep} BendStep */
/** @typedef {Domain['worldPort']['readFluid']} FluidRead */
/** @typedef {import('../contracts/kernel.js').WorldReadContext} Context */
/** @typedef {import('../contracts/kernel.js').SessionSnapshot} Session */
/** @typedef {ReturnType<typeof import('../adapters/minecraft/minecraftDomain.js').createMinecraftDomain>} Domain */
/** @typedef {{worldPort:Pick<Domain['worldPort'],'readBlock'|'readDimension'|'readBorder'|'receiveSequence'>&Partial<Pick<Domain['worldPort'],'readFluid'>>,
 * playerPort:Pick<Domain['playerPort'],'snapshot'>&{physicalPort?:Pick<Domain['playerPort']['physicalPort'],'readMovementSpeed'>},
 * entityPort:Pick<Domain['entityPort'],'readCollisions'|'readClientSnapshot'>&Partial<Pick<Domain['entityPort'],'passenger'|'readSnapshot'|'boatControl'|'horseControl'|'vehicleCorrection'|'vehicleFrameCurrent'>>,
 * readWorldAge?:Domain['readWorldAge']}} WalkingDomain */
/** @typedef {{getDomain:()=>WalkingDomain|null,getSession:()=>Session,clock:import('../contracts/kernel.js').ClockPort,
 * rules:import('../contracts/block-rules.js').BlockRulesPort,motion:import('../contracts/block-motion.js').BlockMotionData,boatMath?:import('../physics/boatTravel.js').BoatMath}} WalkingPorts */

/** @param {Reason} reason @returns {Plan} */
function failure(reason){return Object.freeze({route:null,reason});}

/** @param {Context} context @param {Session} session */
function bound(context,session){
  return session.state==='ready'&&!session.isolated&&session.gameVersion==='1.21.1'&&session.sessionRef===context.sessionRef&&
    session.epoch===context.epoch&&session.dimensionEpoch===context.dimensionEpoch&&session.executionGeneration===context.executionGeneration;
}

/** 同一次游泳或逆流移动会在发帧前和回执后多次核对同一水柱。
 * 只复用同一世界修订的流体读数，调用方仍逐格匹配方块状态并检查 isCurrent。
 * @param {Swim|Channel|Bend} swim @param {FluidRead} read @param {number} revision @returns {FluidRead} */
function swimFlow(swim,read,revision){
  if(swim.flow?.read!==read||swim.flow.revision!==revision)swim.flow={read,revision,values:new Map()};
  const {values}=swim.flow;
  return (p,context)=>{
    const key=p.x+','+p.y+','+p.z;
    const known=values.get(key);
    if(known)return known;
    const result=read(p,context);
    if(result.status==='calculated'&&result.stateRevision===revision){
      if(values.size>=48)values.clear();
      values.set(key,result);
    }
    return result;
  };
}

/** @param {WalkingPorts} ports */
export function createWalkingPreview({getDomain,getSession,clock,rules,motion,boatMath}){
  /** @type {{context:Context,domain:WalkingDomain}|null} */let active=null;
  /** @type {WeakMap<Context,Swim>} */
  const swims=new WeakMap();
  /** @type {WeakMap<Context,Channel>} */const streams=new WeakMap();
  /** @type {WeakMap<Context,Bend>} */const bends=new WeakMap();
  /** @type {WeakMap<Context,Crossing>} */const crossings=new WeakMap();
  /** 仅给当前游泳段登记撤离入口。上岸后不能再用前一段的读数或起点。
   * @param {Context} context @param {Crossing} crossing @param {Point} start */
  function enter(context,crossing,start){
    swims.delete(context);
    const {domain,scope,stages,index}=crossing;
    const {surface,route,target}=stages[index];
    if(surface===undefined)return;
    const preferred=[];
    if(start.y===surface)preferred.push(start);
    if(target.y===surface)preferred.push(target);
    swims.set(context,{route,level:surface,mode:target.mode,domain,scope,preferred,course:crossing});
  }
  /** 水路不发起冲刺。物理所有者会移除服务器同步的同名冲刺修饰，不能用修饰后的值计算行程。
   * @param {import('../contracts/player-entity.js').PlayerEntitySnapshot} player */
  function waterSpeed(player){
    const speed=player.attributes.attributes.find(a=>a.key==='generic.movement_speed');
    if(!speed?.modifiers?.some(row=>row.id==='minecraft:sprinting'))return speed?.value??null;
    const port=getDomain()?.playerPort;
    return port?.snapshot().scope===player.scope?port.physicalPort?.readMovementSpeed(false)??null:null;
  }
  /** 预览不签发操作、控制帧或手部资格。执行时使用调用方原有的动作上下文。
   * @param {Context} context */
  function validate(context){
    return !!active&&active.context===context&&!context.signal.aborted&&active.domain===getDomain()&&
      bound(context,getSession())&&clock.nowMonoMs()<context.deadlineMonoMs;
  }

  /** @param {Target} target @param {Context} context @param {'plan'|'check'|'arrived'} mode
   * @param {import('../contracts/walking.js').WalkingStance} [stance]
   * @param {{terminal?:boolean,sent?:Point,level?:number,ascent?:import('../contracts/walking.js').SwimAscent,exit?:Swim,bypass?:Swim,retreat?:readonly Point[],bend?:Bend,returning?:boolean}} [end]
   * @returns {Plan & {contact?:boolean,upstreamYaw?:number,retreat?:Retreat,steering?:BendStep}} */
  function inspect(target,context,mode,stance,end){
    if(!isWalkingTarget(target))return failure('out_of_bounds');
    if(target.mode==='rail'||target.mode==='boat'||target.mode==='horse'||target.mode==='camel')return failure('unsupported');
    const domain=getDomain(),session=getSession();
    if(!domain||!session.dimensionRef)return failure('not_synced');
    if(context.clock!==clock||!bound(context,session))return failure('expired');
    const {worldPort:world,entityPort:entities,playerPort}=domain;
    const began=clock.nowMonoMs();
    function live(){
      const now=clock.nowMonoMs();
      if(context.signal.aborted||!Number.isFinite(now)||now<began||now>=context.deadlineMonoMs)throw new WalkingStopped('expired');
    }
    try{
      live();
      const sequence=world.receiveSequence(),dimension=world.readDimension(context),dim=dimension.value;
      if(!dim)return failure(dimension.reason==='stale'?'expired':'not_synced');
      const border=world.readBorder(context),bounds=border.value?.bounds;
      if(!bounds)return failure(border.reason==='stale'?'expired':'not_synced');
      const revision=dimension.stateRevision,player=playerPort.snapshot(),scope=player.scope;
      if(border.stateRevision!==revision||scope.sessionRef!==context.sessionRef||scope.epoch!==context.epoch||
        scope.dimensionEpoch!==context.dimensionEpoch||scope.configurationEpoch!==dim.configurationEpoch||
        dim.sessionEpoch!==scope.epoch||dim.dimensionRef!==session.dimensionRef)return failure('expired');
      const {minY}=dim,maxY=minY+dim.worldHeight;
      if(target.y<minY||target.y>=maxY||target.x<bounds.minX||target.x>=bounds.maxX||
        target.z<bounds.minZ||target.z>=bounds.maxZ)return failure('out_of_bounds');
      const {x,y,z}=player.position.position,body=player.body.boundingBox;
      if(!body||x===null||y===null||z===null||!player.coverage.player||player.deathObserved||
        !player.position.replyCompleted||![x,y,z].every(Number.isFinite))return failure('not_synced');
      let width=body.maxX-body.minX,height=body.maxY-body.minY;
      if(Math.abs(body.minY-y)>walkingHeightTolerance||Math.abs((body.minX+body.maxX)/2-x)>walkingHeightTolerance||
        Math.abs((body.minZ+body.maxZ)/2-z)>walkingHeightTolerance||Math.abs(body.maxZ-body.minZ-width)>walkingHeightTolerance)return failure('not_synced');
      if(mode==='check'&&player.body.pose===5){
        if(player.body.scale===null)return failure('not_synced');
        const upright=playerPoseDimensions(0,player.body.scale);
        width=Math.max(width,upright.width);height=Math.max(height,upright.height);
      }else if(player.body.pose!==0)return failure('unsupported');
      if(!(width>0&&width<1&&height>0&&height<=2)||player.abilities.client.flying||
        player.abilities.gamemode===3||player.metadataFlags.shared.fallFlying)return failure('unsupported');
      const start={x,y,z},distance=target.distance??defaultWalkingDistance;
      if(Math.hypot(x-target.x,z-target.z)>walkingLimits.range+(stance?.range??distance))return failure('budget_exhausted');
      const crossing=target.mode&&target.mode!=='walk'?target.mode:null;
      const speed=crossing?waterSpeed(player):player.attributes.attributes.find(a=>a.key==='generic.movement_speed')?.value;
      const stepHeight=player.attributes.attributes.find(a=>a.key==='generic.step_height')?.value;
      if(speed==null||!Number.isFinite(speed)||stepHeight===undefined||!Number.isFinite(stepHeight))return failure('not_synced');
      if(speed<=0||stepHeight<0)return failure('unsupported');
      const stamp=crossing?{sequence:player.metadata.lastSequence,ordinal:player.metadata.lastOrdinal,
        attributes:player.attributes.lastSequence,effects:player.effects.revision}:null;
      const swim=swims.get(context),channel=streams.get(context),bend=bends.get(context);
      if(bend!==end?.bend||bend&&(bend.domain!==domain||bend.scope!==scope||mode!=='check'||!end?.sent))return failure('expired');
      if(channel&&(channel.domain!==domain||channel.scope!==scope||channel.path.mode!==crossing||end?.level!==undefined))
        return failure('expired');
      if(end?.retreat&&(mode!=='check'||!end.sent||channel?.path.surface===undefined||channel.path.route!==end.retreat))
        return failure('expired');
      if(end?.ascent){
        if(mode!=='check'||end.terminal||end.level===undefined||!swim||swim.domain!==domain||swim.scope!==scope||
          swim.route!==end.ascent.route||swim.mode!==crossing||swim.level!==end.level)return failure('expired');
        const drift=ascentPoint(player,start,end.level,end.ascent.onGround,speed);
        if(!drift||target.x!==drift.x||target.z!==drift.z||target.y!==end.level)return failure('unsafe_ground');
      }
      if(end?.bypass){
        const v=player.position.velocity,sent=end.sent;
        if(!swim||end.bypass!==swim||swim.domain!==domain||swim.scope!==scope||swim.mode!==crossing||
          end.level!==swim.level||swim.surfaced?.revision!==player.position.revision||swim.surfaced.world!==revision||
          swim.surfaced.sequence!==sequence||start.y<swim.level||lowSwimAir(swimAir(player),start.y,swim.level)||
          v.x===null||v.y===null||v.z===null||!horizontallyStill({x:v.x,y:v.y,z:v.z})||
          !sent||sent.y<swim.level||Math.hypot(sent.x-start.x,sent.z-start.z)>0.0002)return failure('expired');
      }
      if(end?.exit&&(!swim||end.exit!==swim||swim.domain!==domain||swim.scope!==scope||
        swim.surfaced?.revision!==player.position.revision||start.y<swim.level||
        lowSwimAir(swimAir(player),start.y,swim.level)))return failure('expired');
      const sameLevel=Number.isInteger(y)&&target.y===y;
      const grounded=end?.level===undefined&&sameLevel;
      if(mode==='plan'&&!end&&(crossing==='water'||crossing==='water_only')){
        const air=swimAir(player);
        if(air!==null&&air<=0)return {route:null,reason:'unsupported',waterIssue:'lowAir'};
      }
      const profile=crossing?wadingProfile(player,!!end?.ascent||!!end?.retreat||!!bend,grounded,speed):null;
      const afloat=crossing&&grounded&&mode==='plan'?wadingProfile(player,false,false,speed):profile;
      const streamProfile=afloat&&(mode==='plan'||bend||channel?.path.surface!==undefined)&&
        canEstimateAscent(player)&&canEstimateDive(player,y,y-1)?afloat:null;
      const waterway=channel??bend??(swim&&end?.level===swim.level&&swim.domain===domain&&swim.scope===scope?swim:null);
      const readFluid=world.readFluid&&waterway?swimFlow(waterway,world.readFluid,revision):world.readFluid;
      if(crossing&&(!profile||!readFluid||stance||!Number.isInteger(target.y)||player.body.scale===null||
        !(playerPoseDimensions(5,player.body.scale).eyeHeight>1)))return failure('unsupported');
      const client=entities.readClientSnapshot(context);
      if(!client.value)return failure(client.reason==='stale'?'expired':'not_synced');
      if(client.value.localVehicleId!==null)return failure('unsupported');
      const radius=mode==='plan'||channel||bend?walkingLimits.range+2:3;
      const snapshot=entities.readCollisions({minX:x-radius,maxX:x+radius,minZ:z-radius,maxZ:z+radius,
        minY:y-radius-(crossing?swimDepthLimit:0),maxY:y+radius+height+(crossing?swimDepthLimit:0)},context);
      const {worldRevision}=client.value.binding;
      /** @param {import('../contracts/world-state.js').WorldBinding|null} b */
      const inWorld=b=>b?.sessionRef===context.sessionRef&&b.epoch===context.epoch&&
        b.configurationEpoch===scope.configurationEpoch&&b.dimensionEpoch===context.dimensionEpoch&&b.worldRevision===worldRevision;
      if(snapshot.stateRevision!==revision||!inWorld(client.value.binding)||!inWorld(snapshot.binding)||!snapshot.isCurrent())
        return failure('expired');
      if(!snapshot.shapes)return failure('not_synced');
      // 区块修订号在换世界后可以相同。主水路、邻格支流和本次行程的流向缓存都要与当前碰撞世界一致。
      const wading=crossing&&profile&&readFluid?{mode:crossing,profile,
        readFluid:/** @type {FluidRead} */((point,ctx)=>{
          const reading=readFluid(point,ctx);
          if(reading.status==='calculated'&&!inWorld(reading.binding))throw new WalkingStopped('expired');
          return reading;
        })}:undefined;
      const costPerBlock=wading?Math.min(wading.profile.dryTicks,wading.profile.waterTicks):1/speed;
      const entityBoxes=snapshot.shapes.flatMap(shape=>shape.boxes);
      const terrain={context,readBlock:world.readBlock,rules,motion,bounds,entityBoxes,revision,
        minY,maxY,width,height,speed,stepHeight,wading,portal:walkingPortal(context),check:live};
      const graph=createWalkingSurface(terrain);
      /** @param {Bend} owner @param {Point} sent @returns {Plan & {steering?:BendStep}} */
      function steer(owner,sent){
        const {path}=owner,{velocity:v}=player.position;
        if(v.x===null||v.y===null||v.z===null||!streamProfile||!bendProfile(streamProfile)||
          player.metadataFlags.shared.sprinting||player.metadataFlags.shared.crouching)return failure('unsupported');
        const velocity={x:v.x,y:v.y,z:v.z};
        let returning=end?.returning||lowSwimAir(swimAir(player),start.y,path.origin.y);
        for(;;){
          const frame=bendFrame(path,start,velocity,returning);
          if(!frame)return failure('unsafe_ground');
          const blocked=checkBend(terrain,path,start,sent,frame.coast,returning);
          if(!blocked){
            const {yaw,forward,jump,landing}=frame,goal=returning?path.back:path.goal;
            const landed=landing&&horizontallyStill(velocity)&&[start,sent].every(p=>
              Math.abs(p.y-goal.y)<=walkingHeightTolerance&&Math.hypot(p.x-goal.x,p.z-goal.z)<=walkingSteering.wadingDistance);
            return {route:[],reason:null,steering:{yaw,forward,jump,returning,landed}};
          }
          if(returning||blocked!=='unsafe_ground'&&blocked!=='obstructed')return failure(blocked);
          returning=true;
        }
      }
      let searched=false;
      /** @param {boolean} fromBank */
      function searchWater(fromBank){
        searched=true;
        const bank=wading?wadingProfile(player,false,true,speed):null;
        const shore=bank&&wading?{graph:grounded?graph:createWalkingSurface({...terrain,wading:{...wading,profile:bank}}),
          lowerBound:Math.min(bank.dryTicks,bank.waterTicks)}:undefined;
        return swimPath({...terrain,wading:wading&&afloat?{...wading,profile:afloat}:undefined},player,start,target,{shore,fromBank});
      }
      /** @returns {Plan & {contact?:boolean,upstreamYaw?:number,retreat?:Retreat}} */
      function examine(){
        if(channel&&mode==='check'){
          if(!end?.retreat&&lowSwimAir(swimAir(player),start.y,start.y))return failure('unsafe_ground');
          if(channel.path.surface!==undefined&&!streamProfile)return failure('unsupported');
          let retreat;
          if(end?.retreat){
            const {x,y,z}=player.position.velocity;
            if(!end.sent||x===null||y===null||z===null)return failure('not_synced');
            retreat={sent:end.sent,velocity:{x,y,z}};
          }
          const result=checkUpstream(terrain,channel.path,start,target,!!end?.terminal,undefined,retreat);
          return result.reason?failure(result.reason):{...result,route:[],reason:null};
        }
        if(mode==='check'){
          const descending=player.position.source==='physics'&&(player.position.velocity.y??0)<0&&y!==null&&y>target.y;
          const edge=graph.step(start,target.x,target.z,descending?target.y:undefined);
          if(typeof edge==='string')return failure(edge);
          if(end?.terminal&&!graph.permitsEnd(edge.point))return failure('unsafe_ground');
          return edge.point.y===target.y?{route:[],reason:null,contact:edge.contact}:failure('unsafe_ground');
        }
        const stand=graph.step(start,start.x,start.z);
        if(typeof stand==='string')return failure(stand);
        if(!stance&&atWalkingGoal(start,target)&&graph.permitsEnd(start)){
          const sent=end?.sent;
          if(wading&&sent&&(sent.x!==x||sent.y!==y||sent.z!==z)){
            if(!atWalkingGoal(sent,target))return failure('obstructed');
            const edge=graph.step(start,sent.x,sent.z);
            if(typeof edge==='string'||edge.point.y!==sent.y||!graph.permitsEnd(sent))return failure('unsafe_ground');
          }
          return {route:[],reason:null};
        }
        if(mode==='arrived')return failure('obstructed');
        // 岸上和浅台也能直接选择游泳边。不能等地面绕路失败后才比较穿越深槽的旅行时间。
        if(mode==='plan'&&grounded&&(crossing==='water'||crossing==='water_only')&&afloat&&
          canFloat(player)&&!lowSwimAir(swimAir(player),start.y,start.y))return searchWater(true);
        return findWalkingPath({start:stand.point,costPerBlock,stance,step:graph.step,permitsEnd:graph.permitsEnd,finish:graph.finish,check:live},target);
      }
      /** @type {Plan & {contact?:boolean,upstreamYaw?:number,retreat?:Retreat,steering?:BendStep}} */
      let result=bend&&end?.sent?steer(bend,end.sent):end?.level!==undefined?swimPath(terrain,player,start,target,{level:end.level,sent:end.sent,
        terminal:end.terminal,arriving:mode==='arrived',exits:end.exit?.preferred,bypass:!!end.bypass}):
        crossing&&!sameLevel&&!(mode==='check'&&channel?.path.surface===target.y)?failure('unsupported'):examine();
      const stream=mode==='plan'&&sameLevel&&!end?.exit&&!end?.bypass&&result.reason==='unsafe_ground'&&
        (crossing==='water'||crossing==='water_only')&&!lowSwimAir(swimAir(player),y,y)
        ?upstreamPath(terrain,start,target,streamProfile):null;
      if(stream)result={route:stream.route,reason:null,upstream:stream.upstream};
      const curve=mode==='plan'&&sameLevel&&!end?.exit&&!end?.bypass&&!stance&&result.reason==='unsafe_ground'&&
        (crossing==='water'||crossing==='water_only')&&streamProfile&&bendProfile(streamProfile)&&
        !lowSwimAir(swimAir(player),y,y)&&!player.metadataFlags.shared.sprinting&&!player.metadataFlags.shared.crouching?
        streamBend(terrain,start,target):null;
      if(curve){
        const {x:vx,y:vy,z:vz}=player.position.velocity;
        const ticks=vx===null||vy===null||vz===null?null:bendTicks(curve,start,{x:vx,y:vy,z:vz});
        if(ticks===null)return failure('unsafe_ground');
        if(clock.nowMonoMs()+(ticks+swimSettleTicks)*swimFrameMs>=context.deadlineMonoMs)
          return failure('budget_exhausted');
        result={route:curve.route,reason:null,bend:true};
      }
      if(!searched&&mode==='plan'&&!end?.exit&&!end?.bypass&&crossing&&crossing!=='wade'&&!result.route&&result.reason!=='expired'&&result.reason!=='not_synced'){
        const swim=searchWater(false);
        if(swim.route||swim.reason==='expired'||swim.reason==='budget_exhausted'||!sameLevel)result=swim;
        // 邻墙可阻断浅水搜索，但深槽还可能单独受换气条件限制。保留原预览原因。
        else if(swim.waterIssue&&(result.reason==='unsafe_ground'||result.reason==='obstructed'))
          result={...result,waterIssue:swim.waterIssue};
      }
      live();
      const latest=playerPort.snapshot(),final=world.readDimension(context);
      if(!final.value||final.stateRevision!==revision||latest.scope!==scope||latest.position.revision!==player.position.revision||
        latest.body.revision!==player.body.revision||latest.deathObserved||!snapshot.isCurrent()||domain!==getDomain()||
        stamp&&(latest.metadata.lastSequence!==stamp.sequence||latest.metadata.lastOrdinal!==stamp.ordinal||
          latest.attributes.lastSequence!==stamp.attributes||latest.effects.revision!==stamp.effects)||
        world.receiveSequence()!==sequence||!bound(context,getSession()))return failure('expired');
      if(end?.ascent?.onGround!==undefined&&swim&&result.route&&y>=swim.level&&!lowSwimAir(swimAir(player),y,swim.level))
        swim.surfaced={x,z,revision:player.position.revision,world:revision,sequence};
      if(stream&&!active)streams.set(context,{path:stream,domain,scope});
      if(curve&&!active)bends.set(context,{path:curve,domain,scope});
      if(mode==='plan'&&!active&&!end?.bypass&&result.route?.length&&(result.stages||result.surface!==undefined)){
        if(crossing!=='water'&&crossing!=='water_only')return failure('unsupported');
        /** @type {readonly Stage[]} */
        const stages=result.stages??[{route:result.route,target:{...target,mode:crossing},surface:result.surface}];
        const course={domain,scope,stages,index:0};
        if(result.stages)crossings.set(context,course);
        enter(context,course,start);
      }
      return result;
    }catch(error){
      return failure(error instanceof WalkingStopped?error.reason:context.signal.aborted?'expired':'not_synced');
    }
  }

  /** @param {Target} target @param {AbortSignal} signal @returns {import('../contracts/walking.js').WalkingPreview} */
  function preview(target,signal){
    const {x,y,z,distance=defaultWalkingDistance}=target;
    const goal=Object.freeze({target:Object.freeze({x,y,z}),distance,mode:target.mode??'walk',
      terrainChanges:/** @type {const} */(false),materials:Object.freeze([])});
    if(active||signal.aborted)return {...goal,...failure('expired')};
    const session=getSession(),domain=getDomain();
    if(!domain||session.state!=='ready'||session.isolated)return {...goal,...failure('not_synced')};
    const {sessionRef,epoch,dimensionEpoch,executionGeneration}=session;
    const context=Object.freeze({sessionRef,epoch,dimensionEpoch,executionGeneration,clock,signal,deadlineMonoMs:Number.MAX_SAFE_INTEGER});
    active={context,domain};
    try{
      const {route,reason}=target.mode==='rail'?previewRail(domain,target,context):
        target.mode==='horse'?previewHorse(domain,target,context,{rules,motion}):
        target.mode==='camel'?previewCamel(domain,target,context,{rules,motion}):
        target.mode==='boat'?previewBoat(domain,target,context,boatMath):inspect(target,context,'plan');
      return Object.freeze(route?{...goal,route,reason:null}:{...goal,route:null,reason});
    }
    finally{active=null;}
  }
  /** @type {import('../contracts/walking.js').WalkingPlanner} */
  const planner={
    plan(target,context,stance){
      swims.delete(context);streams.delete(context);crossings.delete(context);bends.delete(context);
      return inspect(target,context,'plan',stance);
    },
    check:(next,context)=>inspect(next,context,'check').reason,
    wadingStep(next,context,mode,terminal){
      const step=inspect({...next,mode},context,'check',undefined,{terminal});
      return {reason:step.reason,contact:step.contact===true,...(step.upstreamYaw===undefined?{}:{upstreamYaw:step.upstreamYaw})};
    },
    swimStep:(next,context,mode,level,terminal,ascent)=>inspect({...next,mode},context,'check',undefined,{level,terminal,ascent}).reason,
    advanceWaterStage(context,previous,next,position){
      const course=crossings.get(context);
      if(!course||active||course.domain!==getDomain()||course.stages[course.index]!==previous||
        course.stages[course.index+1]!==next||!atWalkingGoal(position,previous.target)||
        !bound(context,getSession())||context.signal.aborted||context.clock!==clock||clock.nowMonoMs()>=context.deadlineMonoMs)return false;
      const player=course.domain.playerPort.snapshot();
      if(player.scope!==course.scope||!player.coverage.player||player.deathObserved||!player.position.replyCompleted)return false;
      const {x,y,z}=player.position.position;
      if(x===null||y===null||z===null||!atWalkingGoal({x,y,z},previous.target)||
        Math.hypot(x-position.x,y-position.y,z-position.z)>0.0002)return false;
      const level=next.surface;
      if(level!==undefined){
        const profile=wadingProfile(player,false,false,waterSpeed(player));
        if(!profile||!canFloat(player)||!canEstimateDive(player,level,next.target.y)||
          lowSwimAir(swimAir(player),position.y,level))return false;
        const ticks=swimTicks(position,next.route,0,level,profile.waterTicks,false,player.position.velocity.y??0);
        if(next.target.y+player.body.dimensions.eyeHeight<=level+Math.fround(8/9)&&
          breathingTicks(player)<ticks+swimBreathingReserve)return false;
        if(clock.nowMonoMs()+(ticks+swimSettleTicks)*swimFrameMs>=context.deadlineMonoMs)return false;
      }
      course.index++;
      enter(context,course,position);
      return true;
    },
    bendStep(context,route,sent,returning){
      const bend=bends.get(context);
      if(active||!bend||bend.path.route!==route)return null;
      const {goal,mode}=bend.path;
      return inspect({...goal,mode},context,'check',undefined,{bend,sent,returning}).steering??null;
    },
    streamRetreat(context,route,sent){
      const channel=streams.get(context);
      if(active||!channel||channel.path.surface===undefined||channel.path.route!==route)return null;
      const {origin,mode}=channel.path;
      return inspect({...origin,mode},context,'check',undefined,{sent,retreat:route}).retreat??null;
    },
    swimBypass(context,route,index,sent){
      // 仅原行程遇阻时允许一次水中绕行。原目标、陆水交接点与出口不随新脚位改变。
      const swim=swims.get(context),course=swim?.course;
      if(active||!swim?.surfaced||!course||course.detoured||swim.route!==route||
        !Number.isInteger(index)||index<0||index>=route.length)return failure('expired');
      const stage=course.stages[course.index];
      if(stage.route!==route||stage.surface!==swim.level)return failure('expired');
      const plan=inspect(stage.target,context,'plan',undefined,{sent,level:swim.level,bypass:swim});
      if(plan.reason==='expired')return plan;
      course.detoured=true;
      if(!plan.route?.length||plan.surface!==swim.level)return failure(plan.reason??'obstructed');
      const retained=course.stages.reduce((n,s)=>n+(s===stage?index:s.route.length),0);
      if(plan.route.length+retained>walkingRouteLimit)return failure('budget_exhausted');
      swim.route=plan.route;
      delete swim.surfaced;
      return plan;
    },
    swimExit(context,route){
      const exit=swims.get(context);
      if(active||!exit?.surfaced||exit.route!==route)return failure('expired');
      const {x,z}=exit.surfaced;
      try{return inspect({x,y:exit.level,z,mode:'water_only'},context,'plan',undefined,{level:exit.level,exit});}
      finally{if(swims.get(context)===exit)swims.delete(context);}
    },
    arrived:(target,context,sent,level)=>inspect(target,context,'arrived',undefined,{sent,level}).reason===null
  };
  return Object.freeze({...planner,preview,validate,waterSpeed});
}
