import { ridingSpecies } from '../world/horseState.js';
import { isMeleeMob } from '../contracts/combat.js';
import { traceEntityView } from '../world/blockInteractionRay.js';
import { createEntityPickTest, displayState } from '../world/entityPickRay.js';
import { entityTarget, sightPoints } from '../world/entityVisibility.js';
import { isCareMob, isItemFrame, livingInteractionBounds } from '../world/interactionBounds.js';

/** @typedef {import('./blockInteractionTransport.js').Domain} Domain */
/** @typedef {import('../contracts/mount.js').MountTarget} Target */
/** @typedef {import('../contracts/kernel.js').ActionContext} Context */
/** @typedef {import('../world/blockInteractionRay.js').Trig} Trig */
/** @typedef {Readonly<import('../contracts/kernel.js').Position>} Point */
/** @typedef {'vehicle'|'care'|'melee'} Purpose */
/** @typedef {Readonly<{yaw:number,pitch:number}>} View */
/** @typedef {'changed'|'unsupported'|'occupied'|'occluded'|'unavailable'} Failure */
/** @typedef {Readonly<{ok:true,position:Point,range:number,yaw:number,pitch:number}|
 * {ok:false,reason:'outOfReach',position:Point,range:number}|
 * {ok:false,reason:Failure,position?:Point,range?:number}>} VehiclePick */

/** @param {Failure} reason */
function failed(reason){return {ok:/** @type {const} */(false),reason};}

/** 先尝试身体中心和距眼位最近的点，再检查外缘。每一项都要按实际 Float 视角重放射线。
 * @param {Point} eye @param {NonNullable<ReturnType<typeof entityTarget>>} subject */
function* angles(eye,subject){
  const box=subject.box;
  if(!box)return;
  const x=Math.max(box.minX,Math.min(eye.x,box.maxX)),y=Math.max(box.minY,Math.min(eye.y,box.maxY));
  const z=Math.max(box.minZ,Math.min(eye.z,box.maxZ));
  /** @param {Point} p */
  function aim(p){
    const dx=p.x-eye.x,dy=p.y-eye.y,dz=p.z-eye.z;
    return {yaw:Math.fround(Math.atan2(-dx,dz)*180/Math.PI),pitch:Math.fround(Math.atan2(-dy,Math.hypot(dx,dz))*180/Math.PI)};
  }
  let first=true;
  for(const p of sightPoints(subject)){
    yield aim(p);
    if(first){first=false;yield aim({x,y,z});}
  }
}

/** 原船的服务端位置与客户端插值可能相差半个船身。瞄准和上船校正均须使用写出时同一原船的范围。
 * @param {import('../contracts/entity-network.js').EntityNetworkRecord} row */
export function chestBoatBounds(row){
  const {x,y,z}=row.targetPosition,half=row.type.width/2;
  return Object.freeze({minX:x-half,maxX:x+half,minY:y,maxY:y+row.type.height,minZ:z-half,maxZ:z+half});
}

/** 1.21.1 运输船无空位或眼位浸水时，交互可能打开货箱。只在原船和插值船位能共同确认未浸水时登船。
 * @param {Domain} domain @param {Context} context @param {Point} p @param {Point} target @param {number} height
 * @param {number} revision @param {import('../contracts/world-state.js').WorldBinding} binding */
function chestBoatReady(domain,context,p,target,height,revision,binding){
  if(height!==0.5625)return false;
  const x=Math.floor(p.x),z=Math.floor(p.z),eye=Math.min(p.y,target.y)+height,y=Math.floor(eye);
  if(x!==Math.floor(target.x)||z!==Math.floor(target.z)||y!==Math.floor(Math.max(p.y,target.y)+height))return false;
  const cell={x,y,z},world=domain.worldPort,row=world.readBlock(cell,context),v=row.value;
  if(!v?.rule||row.reason||row.stateRevision!==revision||row.epoch!==context.epoch||
    row.dimensionEpoch!==context.dimensionEpoch||v.rule.stateId!==v.stateId||
    v.position.x!==x||v.position.y!==y||v.position.z!==z)return false;
  if(v.rule.isAir&&v.rule.name!=='minecraft:void_air'&&!v.rule.fluid)return true;
  if(v.rule.name!=='minecraft:water')return false;
  const water=world.readFluid(cell,context),c=water.cell;
  return !!c&&water.status==='calculated'&&water.stateRevision===revision&&water.binding?.sessionRef===context.sessionRef&&
    water.binding.epoch===context.epoch&&water.binding.dimensionEpoch===context.dimensionEpoch&&
    water.binding.worldRevision===binding.worldRevision&&water.binding.configurationEpoch===binding.configurationEpoch&&
    c.stateId===v.stateId&&c.position.x===x&&c.position.y===y&&c.position.z===z&&
    c.rule.fluid?.kind==='water'&&!c.rule.fluid.falling&&c.height===c.rule.fluid.ownHeight&&
    Math.fround(y+c.height)<=eye&&water.isCurrent();
}

/** @param {Domain} domain @param {Target} target @param {Context} context @param {Trig} trig @param {Purpose} purpose */
function capture(domain,target,context,trig,purpose){
  const {id,incarnation,species}=target,entity=purpose!=='vehicle';
  if(purpose==='melee'?!isMeleeMob(species):entity?!isCareMob(species)&&!isItemFrame(species):
    species!=='minecraft:boat'&&species!=='minecraft:chest_boat'&&species!=='minecraft:minecart'&&!ridingSpecies(species))
    return failed('unsupported');
  const live=()=>!context.signal.aborted&&context.clock.nowMonoMs()<context.deadlineMonoMs;
  if(!live())return failed('changed');
  const {entityPort:entities,worldPort:world,playerPort}=domain;
  const sequence=world.receiveSequence(),player=playerPort.snapshot(),{scope}=player,eye=player.body.eyePosition;
  if(scope.sessionRef!==context.sessionRef||scope.epoch!==context.epoch||scope.dimensionEpoch!==context.dimensionEpoch||
    player.deathObserved)return failed('changed');
  const range=player.attributes.attributes.find(a=>a.key==='player.entity_interaction_range')?.value;
  if(!player.coverage.player||!player.position.replyCompleted||!eye||range===undefined||
    !Number.isFinite(range)||range<0||range>64)return failed('unavailable');
  const network=entities.readSnapshot(context).value,client=entities.readClientSnapshot(context).value;
  if(!network||!client||network.binding.configurationEpoch!==scope.configurationEpoch)return failed('unavailable');
  const row=network.entities.find(e=>e.entityId===id),body=client.entities.find(e=>e.entityId===id);
  if(!row||!body||row.incarnation!==incarnation||body.incarnation!==incarnation||
    row.type.name!==species||body.type!==species)return failed('changed');
  if(displayState(row)==='hidden')return failed('occluded');
  if(ridingSpecies(species)&&!body.horse?.eligible)return failed('changed');
  if(body.vehicleId!==null||body.rootVehicleId!==id)return failed('unsupported');
  if(client.localVehicleId!==null||body.passengers.length>=(species==='minecraft:boat'?2:1)||
     entity&&client.entities.some(other=>other.vehicleId===player.identity.entityId))return failed('occupied');
  if(row.passengerInput&&(row.passengerInput.length!==body.passengers.length||
    row.passengerInput.some((passenger,i)=>passenger!==body.passengers[i])))return failed('unavailable');
  const observed=entityTarget(row,body,null);
  if(!observed?.facts)return failed('unavailable');
  const subject=purpose==='melee'||entity&&isCareMob(species)?{...observed,box:livingInteractionBounds(row,body),exact:true}:observed;
  if(!subject.exact||!subject.box)return failed('unavailable');
  const {position,box}=subject;
  const border=world.readBorder(context),bounds=border.value?.bounds;
  if(!bounds||Math.floor(position.x)+1<=bounds.minX||Math.floor(position.x)>=bounds.maxX||
    Math.floor(position.z)+1<=bounds.minZ||Math.floor(position.z)>=bounds.maxZ)return failed('unavailable');
  if(species==='minecraft:chest_boat'&&(!body.position||!chestBoatReady(domain,context,body.position,
    row.targetPosition,row.type.height,border.stateRevision,network.binding)))return failed('unavailable');
  const serverBox=species==='minecraft:chest_boat'?chestBoatBounds(row):null;
  const obstructed=createEntityPickTest(network,client,player.identity.entityId,context,entities.readPlayerMode);
  if(!obstructed)return failed('unavailable');
  const current=()=>{
    if(!live()||world.receiveSequence()!==sequence)return false;
    const now=playerPort.snapshot();
    return now.scope===scope&&now.coverage.player&&!now.deathObserved&&now.position.replyCompleted&&
      now.position.revision===player.position.revision&&now.body.revision===player.body.revision;
  };
  /** @type {Map<string,import('../world/blockInteractionRay.js').Cell|null>} */const cells=new Map();
  /** @param {Point} p */
  const read=p=>{
    const key=p.x+','+p.y+','+p.z;
    if(!cells.has(key)){
      const sample=world.readBlock(p,context),value=sample.value;
      cells.set(key,sample.stateRevision===border.stateRevision&&value?.rule&&value.rule.stateId===value.stateId?value:null);
    }
    return cells.get(key)??null;
  };
  /** @param {Point} from @param {number} distance @param {View} [view] @returns {VehiclePick} */
  const pick=(from,distance,view)=>{
    if(![from.x,from.y,from.z].every(Number.isFinite))return failed('unavailable');
    const dx=Math.max(box.minX-from.x,from.x-box.maxX,0);
    const dy=Math.max(box.minY-from.y,from.y-box.maxY,0);
    const dz=Math.max(box.minZ-from.z,from.z-box.maxZ,0);
    if(Math.hypot(dx,dy,dz)>=distance)return {ok:false,reason:'outOfReach',position,range};
    /** @type {Failure} */let reason='occluded';
    for(const {yaw,pitch} of view===undefined?angles(from,subject):[view]){
      if(!live())return failed('changed');
      const line=traceEntityView(from,yaw,pitch,distance,box,read,trig);
      if(!line.point){
        if(line.reason==='unavailableBlock'||line.reason==='unsupportedOutline'||line.reason==='rangeUnavailable')reason='unavailable';
        continue;
      }
      if(serverBox){
        const actual=traceEntityView(from,yaw,pitch,distance,serverBox,read,trig);
        if(!actual.point)continue;
        const hidden=obstructed(from,actual.point,id,actual.direction);
        if(hidden==='entityCoverageUnavailable')reason='unavailable';
        if(hidden!==null)continue;
      }
      const obstacle=obstructed(from,line.point,id,line.direction);
      if(obstacle==='entityCoverageUnavailable')reason='unavailable';
      if(obstacle===null)return {ok:true,position,range,yaw:Math.fround(yaw),pitch:Math.fround(pitch)};
    }
    return {ok:false,position,range,reason};
  };
  return {ok:/** @type {const} */(true),eye,range,current,pick,revision:client.revision};
}

/** @param {Purpose} purpose @param {Domain} domain @param {Target} target @param {Context} context @param {Trig} trig
 * @param {View} [view] @returns {VehiclePick} */
function select(purpose,domain,target,context,trig,view){
  try{
    const scene=capture(domain,target,context,trig,purpose);
    if(!scene.ok)return scene;
    const result=scene.pick(scene.eye,scene.range,view);
    return domain.entityPort.readClientSnapshot(context).value?.revision===scene.revision&&scene.current()?result:failed('changed');
  }catch{return failed('unavailable');}
}

/** 仅给本次同步步行搜索复用候选身体和方块。到达后须按真实眼位重新选取。
 * @param {Purpose} purpose @param {Domain} domain @param {Target} target @param {Context} context @param {Trig} trig
 * @param {number} [allowance] @returns {((eye:Point)=>boolean)|null} */
function stance(purpose,domain,target,context,trig,allowance=0){
  try{
    const scene=capture(domain,target,context,trig,purpose);
    if(!scene.ok||!Number.isFinite(allowance)||allowance<0||allowance>=scene.range)return null;
    return eye=>{
      try{return scene.current()&&scene.pick(eye,scene.range-allowance).ok&&
        (purpose==='vehicle'||domain.entityPort.readClientSnapshot(context).value?.revision===scene.revision)&&scene.current();}
      catch{return false;}
    };
  }catch{return null;}
}

/** @param {Domain} domain @param {Target} target @param {Context} context @param {Trig} trig @param {View} [view] */
export function pickVehicle(domain,target,context,trig,view){return select('vehicle',domain,target,context,trig,view);}
/** @type {typeof pickVehicle} */
export const pickEntity=(domain,target,context,trig,view)=>select('care',domain,target,context,trig,view);
/** @type {typeof pickVehicle} */
export const pickMelee=(domain,target,context,trig,view)=>select('melee',domain,target,context,trig,view);

/** @param {Domain} domain @param {Target} target @param {Context} context @param {Trig} trig @param {number} [allowance] */
export function vehicleStance(domain,target,context,trig,allowance=0){return stance('vehicle',domain,target,context,trig,allowance);}
/** @type {typeof vehicleStance} */
export const entityStance=(domain,target,context,trig,allowance=0)=>stance('care',domain,target,context,trig,allowance);
/** @type {typeof vehicleStance} */
export const meleeStance=(domain,target,context,trig,allowance=0)=>stance('melee',domain,target,context,trig,allowance);
