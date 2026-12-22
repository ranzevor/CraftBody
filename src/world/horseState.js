import { displayState } from './entityPickRay.js';

/** @typedef {import('../contracts/entity-network.js').EntityNetworkRecord} Raw */
/** @typedef {import('../contracts/entity-client.js').HorseState} Horse */
/** @typedef {import('../contracts/entity-client.js').EntityClientRecord} Body */
/** @typedef {ReturnType<typeof import('./playerAttributes.js').createAttributeSet>} Attributes */

/** 供应器初值只用于属性归约。驾驶必须读到原坐骑实际同步的速度。
 * @param {number} speed */
function attributesFor(speed){
  return Object.freeze([
    {key:'generic.scale',base:1},{key:'generic.movement_speed',base:Math.fround(speed)},
    {key:'generic.jump_strength',base:0.5},
    {key:'generic.gravity',base:0.08},{key:'generic.step_height',base:1}
  ]);
}

export const horseAttributes=attributesFor(0.225);
const packAttributes=attributesFor(0.175),undeadAttributes=attributesFor(0.2);
const camelAttributes=attributesFor(0.09);
// 马科成年坐骑使用各自首乘挂点，骑手挂点离脚底 0.6 格。骆驼覆写挂点计算，稳定首座偏移按 1.21.1 专服读数登记。
const mounts=new Map([
  ['minecraft:horse',{name:'马',height:1.44375,attributes:horseAttributes}],
  ['minecraft:donkey',{name:'驴',height:1.1125,attributes:packAttributes}],
  ['minecraft:mule',{name:'骡',height:1.2125,attributes:packAttributes}],
  ['minecraft:skeleton_horse',{name:'骷髅马',height:1.31875,attributes:undeadAttributes}],
  ['minecraft:zombie_horse',{name:'僵尸马',height:1.31875,attributes:undeadAttributes}],
  ['minecraft:camel',{name:'骆驼',height:2.375,attributes:camelAttributes,offset:1.4,requiresTame:false}]
]);

/** @param {string} species */
export function ridingSpecies(species){return mounts.has(species);}
/** @param {string} species */
export function ridingName(species){return mounts.get(species)?.name;}
/** @param {string} species */
export function ridingOffset(species){
  const mount=mounts.get(species);
  return mount?Math.fround(mount.offset??mount.height-0.6):null;
}
/** @param {string} species */
export function ridingAttributes(species){
  const mount=mounts.get(species);
  if(!mount)throw new TypeError('未知的坐骑。');
  return mount.attributes;
}

/** 驾驶状态不依赖骑乘后的插值位置。只读当前实例已合并的元数据和已生效的属性。
 * @param {Raw} row @param {Attributes} attributes @param {number|null} scale @returns {Horse} */
export function horseState(row,attributes,scale){
  const fields=new Map(row.metadata.map(entry=>[entry.key,entry]));
  const age=fields.get(16),flags=fields.get(17),health=fields.get(9),pose=fields.get(6);
  const bed=fields.get(14),floating=fields.get(5);
  const mount=mounts.get(row.type.name),requiresTame=mount?.requiresTame!==false;
  const dash=fields.get(18),poseChange=fields.get(19),camel=row.type.name==='minecraft:camel';
  const poseChangeTick=camel?(poseChange?(poseChange.type==='varlong'||poseChange.type==='long')&&
    typeof poseChange.value==='bigint'&&poseChange.value>=0n?poseChange.value:null:0n):null;
  const bits=flags?.type==='byte'&&typeof flags.value==='number'&&Number.isInteger(flags.value)&&
    flags.value>=-128&&flags.value<=127?flags.value:flags?null:0;
  const metadataValid=bits!==null&&(!age||age.type==='boolean'&&typeof age.value==='boolean')&&
    (!camel||(!dash||dash.type==='boolean'&&typeof dash.value==='boolean')&&poseChangeTick!==null);
  const mask=bits??0;
  const tamed=!!(mask&2),saddled=!!(mask&4),eating=!!(mask&16),rearing=!!(mask&32);
  const dashing=camel&&dash?.type==='boolean'&&dash.value===true;
  const adult=!age||age.type==='boolean'&&age.value===false;
  const healthy=health?.type==='float'&&typeof health.value==='number'&&Number.isFinite(health.value)&&health.value>0;
  const standing=(!pose||pose.type==='pose'&&pose.value===0)&&(!bed||bed.type==='optional_block_pos'&&bed.value===null);
  const visible=displayState(row)==='visible';
  const size=adult?scale:null;
  const movement=attributes.read('generic.movement_speed');
  const speed=movement.source.kind==='server'?movement.value:null;
  const jump=attributes.read('generic.jump_strength');
  const jumpStrength=jump.source.kind==='server'?jump.value:null;
  const gravity=floating?.value===true?0:attributes.read('generic.gravity').value;
  const stepHeight=attributes.read('generic.step_height').value;
  const rideEligible=metadataValid&&adult&&(!requiresTame||tamed)&&saddled&&healthy&&standing&&visible&&!eating&&!dashing&&scale===1&&
    (!floating||floating.type==='boolean'&&typeof floating.value==='boolean');
  const eligible=rideEligible&&!rearing;
  return Object.freeze({speed,jumpStrength,scale,width:size===null?null:Math.fround(row.type.width*size),
    height:size===null?null:Math.fround(row.type.height*size),gravity,stepHeight,
    adult,tamed,saddled,healthy,standing,eating,rearing,visible,rideEligible,eligible,metadataValid,
    requiresTame,dashing,...(camel?{poseChangeTick}: {})});
}

/** Camel.pose change time is server game time. Both sit and stand transitions must finish before mounting or driving.
 * @param {Horse|null|undefined} state @param {bigint|null} worldAge */
export function camelPoseStable(state,worldAge){
  return !!state&&state.poseChangeTick!==null&&state.poseChangeTick!==undefined&&worldAge!==null&&
    worldAge>=state.poseChangeTick+52n;
}

/** 选取只使用同一头已停稳、已刷新尺寸的成年坐骑；骑乘后没有独立客户端位置，不补造命中盒。
 * @param {Raw} row @param {Body} body @returns {Body['bounds']} */
export function horseBounds(row,body){
  const h=body.horse,p=body.position,q=row.targetPosition;
  if(!h?.eligible||h.width===null||h.height===null||!p||body.bodyReason!==null||body.vehicleId!==null||
    !ridingSpecies(row.type.name)||body.type!==row.type.name||row.wireTypeId!==row.type.typeId||
    row.entityId!==body.entityId||row.incarnation!==body.incarnation||p.x!==q.x||p.y!==q.y||p.z!==q.z)return null;
  const half=h.width/2;
  return Object.freeze({minX:p.x-half,minY:p.y,minZ:p.z-half,maxX:p.x+half,maxY:p.y+h.height,maxZ:p.z+half});
}
