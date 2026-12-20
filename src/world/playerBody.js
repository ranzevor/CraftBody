import { types } from 'node:util';
import { playerStateRecord, playerStateSequence, playerInteger, rejectPlayerState } from './playerStateData.js';

/** @typedef {import('../contracts/player-identity.js').PlayerEntityScope} Scope */
/** @typedef {import('../contracts/player-body.js').PlayerDimensions} Dimensions */
/** @typedef {import('../contracts/player-body.js').PlayerBodySnapshot} Snapshot */
/** @param {number} width @param {number} height @param {number} eyeHeight @param {boolean} [fixed] @returns {Dimensions} */
function dimensions(width,height,eyeHeight,fixed=false){return Object.freeze({width:Math.fround(width),height:Math.fround(height),eyeHeight:Math.fround(eyeHeight),fixed});}
const standing=dimensions(0.6,1.8,1.62),flat=dimensions(0.6,0.6,0.4);
const byPose=Object.freeze({0:standing,1:flat,2:dimensions(0.2,0.2,0.2,true),3:flat,4:flat,5:dimensions(0.6,1.5,1.27),7:dimensions(0.2,0.2,1.62,true)});
/** @param {number} pose @param {number} scale */
function sized(pose,scale){
  const base=/** @type {Record<number,Dimensions>} */(byPose)[pose]??standing;
  return base.fixed||scale===1?base:dimensions(base.width*scale,base.height*scale,base.eyeHeight*scale);
}
export { sized as playerPoseDimensions };

/** 上车校正早于乘客包时，步行防夹可能暂时压低身体。仅物理推导且无服务端潜行或游泳标志时，下一乘客刻会恢复站姿。
 * @param {Pick<import('../contracts/player-entity.js').PlayerEntitySnapshot,'body'|'metadataFlags'>} actor */
export function restoringPassengerPose(actor){
  const {pose,source}=actor.body;
  return (pose===3||pose===5)&&(source==='physicsPose'||source==='physicsScale')&&
    !actor.metadataFlags.shared.swimming&&!actor.metadataFlags.shared.crouching;
}
/** @param {unknown} input @returns {Scope} */
function bindScope(input) {
  const data=playerStateRecord(input,['sessionRef','epoch','configurationEpoch','dimensionEpoch','entityRevision']);
  if(typeof data.sessionRef!=='string'||!data.sessionRef)rejectPlayerState('invalidPlayerScope','身体状态需要当前玩家实体范围。');
  return Object.freeze({sessionRef:data.sessionRef,epoch:playerInteger(data.epoch,'连接代次',1,Number.MAX_SAFE_INTEGER),
    configurationEpoch:playerInteger(data.configurationEpoch,'配置代次',1,Number.MAX_SAFE_INTEGER),
    dimensionEpoch:playerInteger(data.dimensionEpoch,'世界代次',0,Number.MAX_SAFE_INTEGER),entityRevision:playerInteger(data.entityRevision,'实体代次',1,Number.MAX_SAFE_INTEGER)});
}
/** 客户端尺寸刷新只建立当前几何；碰撞可容纳性由世界端口另行判断。
 * @param {{scope:Scope,isCurrent:(scope:Scope)=>boolean,readScale:()=>number,readPosition:()=>import('../contracts/player-position.js').PlayerPositionBaseline,sequenceFloor?:number}} options */
export function createPlayerBody({scope:rawScope,isCurrent,readScale,readPosition,sequenceFloor=0}) {
  const scope=bindScope(rawScope);
  if(typeof isCurrent!=='function'||typeof readScale!=='function'||typeof readPosition!=='function')throw new TypeError('身体状态需要范围、缩放和当前位置端口。');
  let disposed=false,busy=false,revision=0,pose=0,lastTickScale=1;
  /** @type {number|null} */let scale=1;
  let lastSequence=playerInteger(sequenceFloor,'身体线序下界',0,Number.MAX_SAFE_INTEGER);
  /** @type {number|null} */let lastOrdinal=null;
  /** @type {Snapshot['source']} */let source='construction';
  /** @type {Snapshot['lastPoseInput']} */let lastPoseInput=null;
  let currentDimensions=standing;
  /** @param {unknown} value */
  function synchronousRead(value){
    if(types.isPromise(value)){void Promise.resolve(value).catch(()=>{});rejectPlayerState('asynchronousBodyRead','身体状态读取必须同步完成。');}
    return value;
  }
  function current(){
    if(disposed)rejectPlayerState('stalePlayerBody','当前身体状态已失效。');
    const accepted=/** @type {unknown} */(isCurrent(scope));
    if(types.isPromise(accepted)){void Promise.resolve(accepted).catch(()=>{});rejectPlayerState('stalePlayerBody','身体范围不能异步确认。');}
    if(accepted!==true||disposed)rejectPlayerState('stalePlayerBody','当前身体状态已失效。');
  }
  function effectiveScale(){
    const value=synchronousRead(readScale());current();
    if(typeof value!=='number'||!Number.isFinite(value)||value<0.0625||value>16)rejectPlayerState('invalidPlayerScale','身体缩放需要当前scale属性的有效值。');
    return Math.fround(value);
  }
  /** @returns {Snapshot} */
  function snapshot() {
    current();const position=playerStateRecord(synchronousRead(readPosition()),['x','y','z','yaw','pitch']);current();
    /** @type {Record<'x'|'y'|'z',number|null>} */const coords={x:null,y:null,z:null};
    for(const axis of /** @type {const} */(['x','y','z'])){const value=position[axis];if(value!==null&&(typeof value!=='number'||!Number.isFinite(value)))rejectPlayerState('invalidBodyPosition','身体几何需要有限当前位置。');coords[axis]=/** @type {number|null} */(value);}
    let boundingBox=null,eyePosition=null;
    if(coords.x!==null&&coords.y!==null&&coords.z!==null){
      const halfWidth=currentDimensions.width/2;
      boundingBox=Object.freeze({minX:coords.x-halfWidth,minY:coords.y,minZ:coords.z-halfWidth,maxX:coords.x+halfWidth,maxY:coords.y+currentDimensions.height,maxZ:coords.z+halfWidth});
      eyePosition=Object.freeze({x:coords.x,y:coords.y+currentDimensions.eyeHeight,z:coords.z});
    }
    return Object.freeze({scope,revision,pose,scale,dimensions:currentDimensions,source,lastPoseInput,boundingBox,eyePosition});
  }
  /** @param {unknown} input */
  function applyMetadataPose(input) {
    current();if(busy)rejectPlayerState('concurrentBodyUpdate','身体刷新不能重入。');busy=true;
    try {
      const data=playerStateRecord(input,['sequence','entryOrdinal','pose']),ordinal=playerInteger(data.entryOrdinal,'姿态条目位置',0,Number.MAX_SAFE_INTEGER);
      const sequence=data.sequence===lastSequence&&lastOrdinal!==null&&ordinal>lastOrdinal?lastSequence:playerStateSequence(data.sequence,lastSequence);
      const nextPose=playerInteger(data.pose,'已解释姿态',0,17),nextScale=nextPose===2?null:effectiveScale();
      const nextDimensions=nextScale===null?byPose[2]:sized(nextPose,nextScale);current();
      pose=nextPose;scale=nextScale;currentDimensions=nextDimensions;lastSequence=sequence;lastOrdinal=ordinal;
      lastPoseInput=Object.freeze({sequence,entryOrdinal:ordinal,pose});source='metadata';revision++;
      return snapshot();
    }finally{busy=false;}
  }
  function refreshScale() {
    current();if(busy)rejectPlayerState('concurrentBodyUpdate','身体刷新不能重入。');busy=true;
    try{
      const nextScale=effectiveScale();current();
      if(nextScale!==lastTickScale){scale=nextScale;currentDimensions=sized(pose,nextScale);source='physicsScale';revision++;}
      lastTickScale=nextScale;return snapshot();
    }finally{busy=false;}
  }
  /** @param {unknown} rawPose */
  function setPose(rawPose) {
    current();if(busy)rejectPlayerState('concurrentBodyUpdate','身体刷新不能重入。');busy=true;
    try{
      const nextPose=playerInteger(rawPose,'物理姿态',0,17),nextScale=nextPose===2?null:effectiveScale();
      const nextDimensions=nextScale===null?byPose[2]:sized(nextPose,nextScale);current();
      if(nextPose!==pose||nextScale!==scale){pose=nextPose;scale=nextScale;currentDimensions=nextDimensions;source='physicsPose';revision++;}
      if(nextScale!==null)lastTickScale=nextScale;
      return snapshot();
    }finally{busy=false;}
  }
  function dispose(){if(disposed)return false;disposed=true;return true;}
  return Object.freeze({snapshot,applyMetadataPose,physicalPort:Object.freeze({refreshScale,setPose}),dispose});
}
