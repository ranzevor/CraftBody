import { isItemFrame } from './interactionBounds.js';
import { isMinecartType } from '../contracts/entity-client.js';

/** @typedef {import('../contracts/kernel.js').Position} Position */
/** @typedef {import('../contracts/block-rules.js').CollisionBox} Box */
/** @typedef {import('../contracts/entity-client.js').EntityClientSnapshot} Client */
/** @typedef {import('../contracts/entity-network.js').EntityNetworkSnapshot} Network */
/** @typedef {(eye:Position,point:Position,subjectId?:number,direction?:Position)=>'entityOccluded'|'entityCoverageUnavailable'|null} EntityTest */

const invisibleToPick=new Set(['minecraft:item','minecraft:experience_orb','minecraft:area_effect_cloud','minecraft:lightning_bolt',
  'minecraft:marker','minecraft:block_display','minecraft:item_display','minecraft:text_display']);
const axes=/** @type {const} */(['x','y','z']);

/** @param {string} type */
export function excludedFromPick(type){return invisibleToPick.has(type);}

/** 隐形实体仍可能阻挡玩家实际选取。只有观察实体可见性时才过滤它们。
 * @param {Network['entities'][number]} row */
export function displayState(row){
  const flags=row.metadata.find(entry=>entry.key===0);
  if(!flags)return 'visible';
  const value=flags.value;
  if(flags.type!=='byte'||typeof value!=='number'||!Number.isInteger(value)||value< -128||value>127)return 'unknown';
  return value&32?'hidden':'visible';
}

/** 射线起点贴面时，只有朝盒内的方向会立刻进入这一轴的内部。
 * @param {number} value @param {number} direction @param {number} min @param {number} max */
export function entersAxisAtOrigin(value,direction,min,max){
  return min<max&&(value>min&&value<max||value===min&&direction>0||value===max&&direction<0);
}

/** AABB.clip 的开区间将与方块同距离的实体留给方块，眼睛在盒内时距离为零。
 * @param {Position} eye @param {Position} point @param {Box} box @param {boolean} sameVehicle @param {boolean} visual @param {boolean} includeEnd
 * @param {Position} [direction] */
function nearer(eye,point,box,sameVehicle,visual,includeEnd,direction){
  const start=axes.map(k=>eye[k]),delta=axes.map(k=>point[k]-eye[k]);
  const lo=[box.minX,box.minY,box.minZ],hi=[box.maxX,box.maxY,box.maxZ];
  // 眼位恰好贴在目标表面时，交点与起点重合，只用原视向判断是否也进入其他盒，不延长射线。
  if(includeEnd&&direction&&delta.every(v=>v===0))
    return start.every((v,i)=>entersAxisAtOrigin(v,direction[axes[i]],lo[i],hi[i]));
  if(start.every((v,i)=>entersAxisAtOrigin(v,delta[i],lo[i],hi[i])))return includeEnd||delta.some(v=>v!==0);
  if(sameVehicle)return false;
  for(let i=0;i<3;i++){
    const d=delta[i];if(visual?d===0:Math.abs(d)<=1e-7)continue;
    const t=((d>0?lo:hi)[i]-start[i])/d;
    if(t<=0||t>1||t===1&&!includeEnd)continue;
    const j=(i+1)%3,k=(i+2)%3,u=start[j]+t*delta[j],v=start[k]+t*delta[k];
    if(u>lo[j]-1e-7&&u<hi[j]+1e-7&&v>lo[k]-1e-7&&v<hi[k]+1e-7)return true;
  }
  return false;
}

/** 原版只从本世界、非旁观且可选的实体中取最近者；硬碰撞资格与选取资格独立。
 * @param {Network|null} network @param {Client|null} client @param {number} localId
 * @param {import('../contracts/kernel.js').WorldReadContext} context @param {(uuid:string)=>number|null} mode @returns {EntityTest|null} */
export function createEntityPickTest(network,client,localId,context,mode){
  const sight=prepareSight(network,client,localId,context,mode,false);
  return sight?(eye,point,subjectId,direction)=>sight(eye,point,subjectId,direction):null;
}

/** @typedef {EntitySightTest & {obstruction:(intersects:(box:Box)=>boolean)=>ReturnType<EntityTest>}} SurfaceTest */
/** 同一次观察共享遮挡候选，检查具体实体时只排除该实体自身。
 * @typedef {EntityTest} EntitySightTest */
/** @param {Network|null} network @param {Client|null} client @param {number} localId
 * @param {import('../contracts/kernel.js').WorldReadContext} context @param {(uuid:string)=>number|null} mode @returns {SurfaceTest|null} */
export function createEntitySightTest(network,client,localId,context,mode){
  return prepareSight(network,client,localId,context,mode,true);
}

/** @param {Network|null} network @param {Client|null} client @param {number} localId
 * @param {import('../contracts/kernel.js').WorldReadContext} context @param {(uuid:string)=>number|null} mode
 * @param {boolean} visual @returns {SurfaceTest|null} */
function prepareSight(network,client,localId,context,mode,visual){
  if(!network||!client||!Number.isInteger(localId)||network.lastSequence!==client.lastSequence||network.entities.length!==client.entities.length)return null;
  const scope=network.binding,b=client.binding;
  if(!scope||!b||scope.sessionRef!==context.sessionRef||scope.epoch!==context.epoch||scope.dimensionEpoch!==context.dimensionEpoch||
    b.sessionRef!==scope.sessionRef||b.epoch!==scope.epoch||b.configurationEpoch!==scope.configurationEpoch||
    b.dimensionEpoch!==scope.dimensionEpoch||b.worldRevision!==scope.worldRevision)return null;
  const rows=new Map(network.entities.map(row=>[row.entityId,row]));
  if(rows.size!==network.entities.length)return null;
  const ownRoot=client.localVehicleId===null?localId:client.entities.find(row=>row.entityId===client.localVehicleId)?.rootVehicleId;
  if(ownRoot===undefined)return null;
  /** @type {{id:number,box:Box,sameVehicle:boolean,known:boolean}[]} */const candidates=[];
  let incomplete=false;
  for(const body of client.entities){
    const row=rows.get(body.entityId);
    if(!row||body.incarnation!==row.incarnation||body.type!==row.type.name)return null;
    rows.delete(body.entityId);
    if(body.entityId===localId||excludedFromPick(body.type)||body.armorStandMarker===true||visual&&displayState(row)==='hidden')continue;
    const player=body.type==='minecraft:player',gameMode=player&&row.uuid?mode(row.uuid):null;
    if(player&&gameMode===3)continue;
    const exact=player||isItemFrame(body.type)||body.armorStandMarker===false||body.type==='minecraft:boat'||body.type==='minecraft:chest_boat'||
      isMinecartType(body.type)||body.type==='minecraft:shulker';
    const box=exact?body.bounds:body.possiblePickBounds;
    if(!box||!Object.values(box).every(Number.isFinite)){incomplete=true;continue;}
    const sameVehicle=body.rootVehicleId===ownRoot;
    candidates.push({id:body.entityId,box,sameVehicle,known:exact&&(!player||gameMode===0||gameMode===1||gameMode===2)});
    // 观察只描述当前身体。交互还要排除已收到的缩放与插值带来的潜在遮挡，不能把它判为确定命中。
    const possible=body.possiblePickBounds;
    if(!visual&&exact&&possible&&possible!==box){
      if(!Object.values(possible).every(Number.isFinite)){incomplete=true;continue;}
      if(possible.minX<box.minX||possible.minY<box.minY||possible.minZ<box.minZ||
        possible.maxX>box.maxX||possible.maxY>box.maxY||possible.maxZ>box.maxZ)
        candidates.push({id:body.entityId,box:possible,sameVehicle,known:false});
    }
  }
  /** @type {SurfaceTest['obstruction']} */
  function obstruction(intersects){
    let unknown=incomplete;
    for(const candidate of candidates){
      if(!intersects(candidate.box))continue;
      if(candidate.known)return 'entityOccluded';
      unknown=true;
    }
    return unknown?'entityCoverageUnavailable':null;
  }
  /** @type {EntitySightTest} */
  const ray=(eye,point,subjectId,direction)=>{
    let unknown=incomplete;
    for(const candidate of candidates){
      // 点实体时同距的其他身体也会使首命中不唯一；点方块时维持原有的方块平局优先。
      if(candidate.id===subjectId||!nearer(eye,point,candidate.box,candidate.sameVehicle,visual,!visual&&subjectId!==undefined,direction))continue;
      if(candidate.known)return 'entityOccluded';
      unknown=true;
    }
    return unknown?'entityCoverageUnavailable':null;
  };
  return Object.assign(ray,{obstruction});
}
