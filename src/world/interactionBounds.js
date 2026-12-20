import { isMeleeMob } from '../contracts/combat.js';

/** @typedef {import('../contracts/entity-network.js').EntityNetworkRecord} RecordRow */
/** @typedef {import('../contracts/entity-client.js').EntityClientRecord} Body */
/** @typedef {import('../contracts/block-rules.js').CollisionBox} Box */

const zombies=new Set(['minecraft:zombie','minecraft:husk','minecraft:drowned']);
const halfSizeYoung=new Set(['minecraft:cow','minecraft:sheep','minecraft:pig','minecraft:wolf','minecraft:cat','minecraft:villager']);
/** @param {string} type */
export function isCareMob(type){
  return halfSizeYoung.has(type)||type==='minecraft:parrot'||type==='minecraft:wandering_trader';
}
/** @param {string} type */
export function isItemFrame(type){return type==='minecraft:item_frame'||type==='minecraft:glow_item_frame';}

/** 只为同一实例的交互重放建立选取盒。观察时的保守包围范围可能同时覆盖两帧，不能作为命中依据。
 * @param {RecordRow} row @param {Body} body @returns {Box|null} */
export function livingInteractionBounds(row,body){
  const {scale,position:p}=body;
  if(!isCareMob(body.type)&&!isMeleeMob(body.type)||body.type!==row.type.name||row.wireTypeId!==row.type.typeId||
     body.entityId!==row.entityId||body.incarnation!==row.incarnation||
     // 转头也会启动插值，但站立生物的选取盒与朝向无关。脚位必须已与服务端三轴重合。
     !p||body.vehicleId!==null||body.bodyReason!==null||
     p.x!==row.targetPosition.x||p.y!==row.targetPosition.y||p.z!==row.targetPosition.z||
     scale===null||!Number.isFinite(scale)||scale<=0)return null;
  const pose=row.metadata.find(e=>e.key===6),health=row.metadata.find(e=>e.key===9);
  const bed=row.metadata.find(e=>e.key===14);
  // 16 号字段的含义随物种变化。僵尸的幼体姿态单独拒绝，不能把苦力怕的引爆方向当成年龄。
  const young=isCareMob(body.type)||zombies.has(body.type)?row.metadata.find(e=>e.key===16):null;
  if(pose&&(pose.type!=='pose'||pose.value!==0)||
     health&&(health.type!=='float'||typeof health.value!=='number'||!Number.isFinite(health.value)||health.value<=0)||
     bed&&(bed.type!=='optional_block_pos'||bed.value!==null)||
     young&&(young.type!=='boolean'||typeof young.value!=='boolean'||young.value&&!halfSizeYoung.has(body.type)))return null;
  const factor=young?.value?Math.fround(scale*0.5):scale;
  const half=Math.fround(row.type.width*factor)/2,height=Math.fround(row.type.height*factor);
  return Object.freeze({minX:p.x-half,maxX:p.x+half,minY:p.y,maxY:p.y+height,minZ:p.z-half,maxZ:p.z+half});
}

/** 展示框生成坐标是悬挂格的整数锚点。方向编号依次为下、上、北、南、西、东。
 * @param {RecordRow} row */
export function frameGeometry(row){
  const {spawnData:face,targetPosition:p}=row;
  if(!isItemFrame(row.type.name)||row.wireTypeId!==row.type.typeId||
     face===null||!Number.isInteger(face)||face<0||face>5||![p.x,p.y,p.z].every(Number.isInteger))return null;
  const shift=face%2===0?15/32:-15/32;
  const normalY=face<2,normalZ=face===2||face===3,normalX=face>=4;
  const x=p.x+0.5+(normalX?shift:0),y=p.y+0.5+(normalY?shift:0),z=p.z+0.5+(normalZ?shift:0);
  const dx=normalX?1/32:3/8,dy=normalY?1/32:3/8,dz=normalZ?1/32:3/8;
  return {position:Object.freeze({x,y,z}),
    box:Object.freeze({minX:x-dx,maxX:x+dx,minY:y-dy,maxY:y+dy,minZ:z-dz,maxZ:z+dz})};
}
