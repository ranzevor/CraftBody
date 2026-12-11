import { readDataRecord } from '../contracts/data-record.js';
import { EntityClientError } from '../contracts/entity-client.js';
import { boxCollisionShape } from './entityCollisionGeometry.js';
/** @typedef {import('../contracts/block-rules.js').CollisionBox} Box */
/** @typedef {import('../contracts/world-state.js').WorldBinding} Binding */
/** @typedef {import('../contracts/entity-collision.js').EntityCollisionSnapshot} Result */
/** @param {import('../contracts/entity-collision.js').EntityCollisionOptions} options @returns {import('../contracts/entity-collision.js').EntityCollisionPort} */
export function createEntityCollisionQuery({binding,world,entities,localEntityId,clock}){
  if(!world||typeof world.readDimension!=='function'||!entities||typeof entities.readSnapshot!=='function'||typeof entities.snapshot!=='function'||typeof entities.isRevisionCurrent!=='function'||!clock||typeof clock.nowMonoMs!=='function'||!Number.isInteger(localEntityId))
    throw new TypeError('实体碰撞查询需要客户端身体、玩家编号与当前世界来源。');
  /** @param {Box} raw @param {import('../contracts/kernel.js').WorldReadContext} context @returns {Result} */
  function query(raw,context){
    const fields=readDataRecord(raw,['minX','minY','minZ','maxX','maxY','maxZ']),bounds=/** @type {Box} */(/** @type {unknown} */(fields));
    if(Object.values(fields).some(value=>typeof value!=='number'||!Number.isFinite(value))||bounds.minX>bounds.maxX||bounds.minY>bounds.maxY||bounds.minZ>bounds.maxZ)
      throw new EntityClientError('invalidEntityQuery','实体碰撞扫描需要有限有序边界。');
    const initial=world.readDimension(context);
    if(!initial.value||!initial.coverage)return Object.freeze({binding,stateRevision:initial.stateRevision,shapes:null,isCurrent:()=>false});
    const revision=initial.stateRevision,entity=entities.readSnapshot(context);
    const selected=entity.stateRevision;
    function alive(){const sampled=clock.nowMonoMs();return context&&context.clock===clock&&context.signal instanceof AbortSignal&&!context.signal.aborted&&sampled<context.deadlineMonoMs;}
    function isCurrent(){
      if(!alive())return false;
      const client=entities.readSnapshot(context);if(!client.value||client.stateRevision!==selected||!alive())return false;
      const current=world.readDimension(context);
      if(!current.value||current.stateRevision!==revision||context.signal.aborted||current.sampledMonoMs>=context.deadlineMonoMs)return false;
      const selection=readDataRecord(current.coverage,['dimensionRef','binding']),now=readDataRecord(selection.binding,['sessionRef','epoch','configurationEpoch','dimensionEpoch','worldRevision']);
      return Object.keys(binding).every(key=>now[key]===binding[/** @type {keyof Binding} */(key)]
        &&client.coverage?.[/** @type {keyof Binding} */(key)]===binding[/** @type {keyof Binding} */(key)])&&entities.isRevisionCurrent(selected)===true&&!context.signal.aborted;
    }
    /** @param {readonly import('../contracts/movement-collision.js').CollisionShape[]|null} shapes */
    const result=shapes=>Object.freeze({binding,stateRevision:revision,shapes,isCurrent});
    if(!entity.value||!isCurrent())return result(null);
    if((bounds.maxX-bounds.minX+bounds.maxY-bounds.minY+bounds.maxZ-bounds.minZ)/3<1e-7)return result(Object.freeze([]));
    const scan={minX:Math.min(bounds.minX+1e-7,bounds.maxX-1e-7),minY:Math.min(bounds.minY+1e-7,bounds.maxY-1e-7),minZ:Math.min(bounds.minZ+1e-7,bounds.maxZ-1e-7),
      maxX:Math.max(bounds.minX+1e-7,bounds.maxX-1e-7),maxY:Math.max(bounds.minY+1e-7,bounds.maxY-1e-7),maxZ:Math.max(bounds.minZ+1e-7,bounds.maxZ-1e-7)};
    const own=entity.value.entities.find(row=>row.entityId===entity.value?.localVehicleId),ownRoot=own?.rootVehicleId??localEntityId;
    const shapes=[];
    for(const row of entity.value.entities){
      if(!row.collisionEligible||row.entityId===localEntityId||row.rootVehicleId===ownRoot)continue;
      if(row.bodyReason!==null||!row.bounds)return result(null);
      const b=row.bounds;
      if(!(b.minX<scan.maxX&&b.maxX>scan.minX&&b.minY<scan.maxY&&b.maxY>scan.minY&&b.minZ<scan.maxZ&&b.maxZ>scan.minZ))continue;
      shapes.push(boxCollisionShape(b));
    }
    return result(isCurrent()?Object.freeze(shapes):null);
  }
  return Object.freeze({query});
}
