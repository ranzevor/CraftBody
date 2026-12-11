import { resourceLocation, canonicalResourceLocation, ResourceLocationError } from '../contracts/resource-location.js';
import { playerStateRecord, playerStateSequence, playerInteger, rejectPlayerState } from './playerStateData.js';

/** @typedef {import('../contracts/player-identity.js').PlayerEntityScope} Scope */
/** @typedef {import('../contracts/player-identity.js').ResolvedPlayerDimension} Dimension */
/** @typedef {import('../contracts/player-identity.js').PlayerSpawnInfo} Spawn */
/** @typedef {import('../contracts/player-identity.js').PlayerIdentitySnapshot} Snapshot */
/** @typedef {import('../contracts/player-identity.js').PlayerEntityIdSource} EntitySource */
/** @typedef {import('../contracts/player-state.js').PlayerGamemode} Gamemode */

/** @param {unknown} value @param {boolean} [canonical] */
function resource(value,canonical=false) {
  try{return canonical?canonicalResourceLocation(value):resourceLocation(value);}
  catch(error) {
    if(error instanceof ResourceLocationError)rejectPlayerState('invalidPlayerResource',error.message);
    throw error;
  }
}
/** @param {unknown} value @param {number} minimum */
function revision(value,minimum) {
  if(typeof value!=='number'||!Number.isSafeInteger(value)||value<minimum)rejectPlayerState('invalidPlayerScope','玩家实体范围需要合法代次。');
  return value===0?0:value;
}
/** @param {unknown} value @returns {Scope} */
function scope(value) {
  const input=playerStateRecord(value,['sessionRef','epoch','configurationEpoch','dimensionEpoch','entityRevision']);
  if(typeof input.sessionRef!=='string'||!input.sessionRef.length)rejectPlayerState('invalidPlayerScope','玩家实体需要会话标识。');
  return Object.freeze({sessionRef:input.sessionRef,epoch:revision(input.epoch,1),configurationEpoch:revision(input.configurationEpoch,1),
    dimensionEpoch:revision(input.dimensionEpoch,0),entityRevision:revision(input.entityRevision,1)});
}
/** @param {unknown} value @param {Scope} binding @returns {Dimension} */
function dimension(value,binding) {
  const input=playerStateRecord(value,['sessionEpoch','configurationEpoch','dimensionRef','dimensionTypeRef','dimensionTypeId','minY','worldHeight','logicalHeight']);
  const sessionEpoch=revision(input.sessionEpoch,1),configurationEpoch=revision(input.configurationEpoch,1);
  if(sessionEpoch!==binding.epoch||configurationEpoch!==binding.configurationEpoch)rejectPlayerState('stalePlayerDimension','维度解析不属于当前玩家连接及配置。');
  const dimensionRef=resource(input.dimensionRef,true),dimensionTypeRef=resource(input.dimensionTypeRef,true),
    dimensionTypeId=playerInteger(input.dimensionTypeId,'维度类型序号',0,2147483647),
    minY=playerInteger(input.minY,'最低高度',-2032,2031),worldHeight=playerInteger(input.worldHeight,'世界高度',16,4064),
    logicalHeight=playerInteger(input.logicalHeight,'逻辑高度',0,4064);
  if(minY%16!==0||worldHeight%16!==0||minY+worldHeight>2032||logicalHeight>worldHeight)rejectPlayerState('invalidPlayerDimension','维度几何未对齐或高度关系无效。');
  return Object.freeze({sessionEpoch,configurationEpoch,dimensionRef,dimensionTypeRef,dimensionTypeId,minY,worldHeight,logicalHeight});
}
/** @param {unknown} value */
function boolean(value) {if(typeof value!=='boolean')rejectPlayerState('invalidPlayerBoolean','玩家标志必须为已解码布尔值。');return value;}
/** @param {number} value @returns {Gamemode} */
function mode(value) {return value>=0&&value<=3?/** @type {Gamemode} */(value):0;}
/** @param {unknown} value @returns {import('../contracts/player-identity.js').PlayerDeathLocation|null} */
function deathLocation(value) {
  if(value===null)return null;
  const input=playerStateRecord(value,['dimensionRef','position']),position=playerStateRecord(input.position,['x','y','z']);
  const receivedDimensionRef=input.dimensionRef,dimensionRef=resource(receivedDimensionRef);
  return Object.freeze({dimensionRef,receivedDimensionRef:/** @type {string} */(receivedDimensionRef),position:Object.freeze({
    x:playerInteger(position.x,'死亡位置x',-33554432,33554431),y:playerInteger(position.y,'死亡位置y',-2048,2047),
    z:playerInteger(position.z,'死亡位置z',-33554432,33554431)})});
}
/** @param {unknown} value @param {Dimension} resolved @returns {Spawn} */
function spawn(value,resolved) {
  const input=playerStateRecord(value,['dimensionTypeId','dimensionRef','hashedBiomeSeed','rawGamemode','rawPreviousGamemode','isDebug','isFlat','deathLocation','portalCooldown']);
  const dimensionTypeId=playerInteger(input.dimensionTypeId,'出生维度类型序号',0,2147483647),dimensionRef=resource(input.dimensionRef);
  if(dimensionTypeId!==resolved.dimensionTypeId||dimensionRef!==resolved.dimensionRef)rejectPlayerState('mismatchedPlayerDimension','出生信息与当前解析维度不一致。');
  const hashedBiomeSeed=input.hashedBiomeSeed;
  if(typeof hashedBiomeSeed!=='bigint'||BigInt.asIntN(64,hashedBiomeSeed)!==hashedBiomeSeed)rejectPlayerState('invalidHashedBiomeSeed','生物群系混淆种子需要完整signed64整数。');
  const rawGamemode=playerInteger(input.rawGamemode,'原始模式',-128,127),rawPreviousGamemode=playerInteger(input.rawPreviousGamemode,'原始前一模式',-128,127);
  return Object.freeze({dimensionTypeId,dimensionRef,receivedDimensionRef:/** @type {string} */(input.dimensionRef),hashedBiomeSeed,
    gamemode:mode(rawGamemode),rawGamemode,previousGamemode:rawPreviousGamemode===-1?null:mode(rawPreviousGamemode),rawPreviousGamemode,
    isDebug:boolean(input.isDebug),isFlat:boolean(input.isFlat),deathLocation:deathLocation(input.deathLocation),
    portalCooldown:playerInteger(input.portalCooldown,'传送门冷却',-2147483648,2147483647)});
}
/** @param {Record<string,unknown>} input @param {'login'|'respawn'} kind @param {EntitySource|null} origin @returns {Snapshot} */
function build(input,kind,origin) {
  const binding=scope(input.scope),sequence=playerStateSequence(input.sequence,0),entityId=playerInteger(input.entityId,'玩家实体编号',-2147483648,2147483647);
  const resolvedDimension=dimension(input.resolvedDimension,binding),spawnInfo=spawn(input.spawnInfo,resolvedDimension);
  const entityIdSource=origin??Object.freeze({kind:/** @type {const} */('login'),loginSequence:sequence,loginScope:binding});
  return Object.freeze({scope:binding,entityId,entityIdSource,source:Object.freeze({kind,sequence}),spawnInfo,resolvedDimension});
}
/** @param {Snapshot} initial */
function state(initial) {
  /** @type {Snapshot|null} */let active=initial;
  function current() {if(!active)rejectPlayerState('disposedPlayerIdentity','玩家身份实例已关闭。');return active;}
  function snapshot() {return current();}
  /** @param {unknown} input */
  function respawn(input) {
    const previous=current(),record=playerStateRecord(input,['scope','sequence','spawnInfo','resolvedDimension']);
    const sequence=playerStateSequence(record.sequence,previous.source.sequence),binding=scope(record.scope),old=previous.scope;
    if(binding.sessionRef!==old.sessionRef||binding.epoch!==old.epoch||binding.configurationEpoch!==old.configurationEpoch
      ||binding.dimensionEpoch!==old.dimensionEpoch+1||binding.entityRevision!==old.entityRevision+1) {
      rejectPlayerState('stalePlayerRespawn','重生需要原连接配置及新的世界和实体代次。');
    }
    const origin=Object.freeze({...previous.entityIdSource,kind:/** @type {const} */('previousEntity')});
    const next=build({...record,scope:binding,sequence,entityId:previous.entityId},'respawn',origin);
    current();return state(next);
  }
  function dispose() {if(!active)return false;active=null;return true;}
  return Object.freeze({snapshot,respawn,dispose});
}

/** 每实体持有独立身份；范围及已解析维度由当前连接装配方签发。 @param {unknown} input */
export function createPlayerIdentity(input) {
  return state(build(playerStateRecord(input,['scope','sequence','entityId','spawnInfo','resolvedDimension']),'login',null));
}
