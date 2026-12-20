import { readDataRecord } from '../../contracts/data-record.js';
import { EntityNetworkError } from '../../contracts/entity-network.js';
/** 伤害类型序号来自本连接本次配置。线上的可选实体编号以 0 表示缺失，其他值为原编号加一。
 * @param {unknown} params @param {readonly string[]|null} types @param {number} sequence
 * @returns {import('../../contracts/combat.js').DamageEvent|null} */
export function damageEventInput(params,types,sequence){
  const {entityId,sourceTypeId,sourceCauseId,sourceDirectId,sourcePosition}=readDataRecord(params,
    ['entityId','sourceTypeId','sourceCauseId','sourceDirectId','sourcePosition']);
  /** @param {unknown} n @returns {n is number} */
  const int=n=>typeof n==='number'&&Number.isInteger(n)&&n>=-2147483648&&n<=2147483647;
  if(!int(entityId)||!int(sourceTypeId)||!int(sourceCauseId)||!int(sourceDirectId)||!Number.isSafeInteger(sequence)||sequence<=0)return null;
  return Object.freeze({entityId,sequence,kind:sourceTypeId>=0?types?.[sourceTypeId]??null:null,
    cause:sourceCauseId===0?null:(sourceCauseId-1)|0,direct:sourceDirectId===0?null:(sourceDirectId-1)|0,
    atPosition:sourcePosition!=null});
}

export const entityNetworkPacketNames=Object.freeze(['spawn_entity','spawn_entity_experience_orb','rel_entity_move','entity_move_look','entity_look','entity_head_rotation','entity_teleport','entity_velocity','entity_destroy','set_passengers','entity_update_attributes']);
/** @param {string} name @param {unknown} params @param {number} sequence */
export function entityNetworkPacketInput(name,params,sequence) {
  if(name==='spawn_entity'){
    const p=readDataRecord(params,['entityId','objectUUID','type','x','y','z','pitch','yaw','headPitch','objectData','velocity']);
    return {kind:'spawn',sequence,entityId:p.entityId,uuid:p.objectUUID,typeId:p.type,position:{x:p.x,y:p.y,z:p.z},rotation:{yaw:p.yaw,pitch:p.pitch,headYaw:p.headPitch},velocity:p.velocity,spawnData:p.objectData,experience:null};
  }
  if(name==='spawn_entity_experience_orb'){
    const p=readDataRecord(params,['entityId','x','y','z','count']);
    return {kind:'spawn',sequence,entityId:p.entityId,uuid:null,typeId:38,position:{x:p.x,y:p.y,z:p.z},rotation:null,velocity:null,spawnData:null,experience:p.count};
  }
  if(name==='rel_entity_move'||name==='entity_move_look'||name==='entity_look'){
    const move=name!=='entity_look',turn=name!=='rel_entity_move';
    const p=readDataRecord(params,['entityId',...(move?['dX','dY','dZ']:[]),...(turn?['yaw','pitch']:[]),'onGround']);
    return {kind:'move',sequence,entityId:p.entityId,delta:move?{x:p.dX,y:p.dY,z:p.dZ}:null,rotation:turn?{yaw:p.yaw,pitch:p.pitch}:null,onGround:p.onGround};
  }
  if(name==='entity_teleport'){
    const p=readDataRecord(params,['entityId','x','y','z','yaw','pitch','onGround']);
    return {kind:'teleport',sequence,entityId:p.entityId,position:{x:p.x,y:p.y,z:p.z},rotation:{yaw:p.yaw,pitch:p.pitch},onGround:p.onGround};
  }
  if(name==='entity_velocity'){const p=readDataRecord(params,['entityId','velocity']);return {kind:'velocity',sequence,...p};}
  if(name==='entity_head_rotation'){const p=readDataRecord(params,['entityId','headYaw']);return {kind:'head',sequence,...p};}
  if(name==='entity_destroy'){const p=readDataRecord(params,['entityIds']);return {kind:'remove',sequence,entityIds:p.entityIds};}
  if(name==='set_passengers'){const p=readDataRecord(params,['entityId','passengers']);return {kind:'passengers',sequence,...p};}
  if(name==='entity_metadata'){const p=readDataRecord(params,['entityId','metadata']);return {kind:'metadata',sequence,...p};}
  if(name==='entity_update_attributes'){const p=readDataRecord(params,['entityId','properties']);return {kind:'attributes',sequence,...p};}
  throw new EntityNetworkError('unsupportedEntityPacket','该包不属于实体网络状态输入。');
}
