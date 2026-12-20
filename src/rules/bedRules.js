import { anchorCharges, bedPositions, bedState } from '../contracts/bed.js';

/** @typedef {Readonly<import('../contracts/kernel.js').Position>} Point */
/** @typedef {(point:Point)=>import('../contracts/block-work.js').BlockStateFilter|null} Read */
/** @typedef {Readonly<{bedWorks:boolean|null,respawnAnchorWorks:boolean|null}>} Dimension */
/** @typedef {'sleep'|'set'|'charge'} RestAction */
/** @typedef {'unknown'|'wrong_dimension'|'wrong_target'|'inconsistent_bed'|'occupied'|'uncharged'|'fully_charged'} RestReason */
/** @typedef {Readonly<{ok:false,reason:RestReason}|
 * {ok:true,kind:'bed',action:'sleep'|'set',target:Point,head:Point,foot:Point,
 * name:import('../contracts/bed.js').BedName,facing:import('../contracts/bed.js').BedFacing}|
 * {ok:true,kind:'anchor',action:'set'|'charge',target:Point,charges:import('../contracts/bed.js').AnchorCharges}>} RestPlan */

/** @param {RestReason} reason */
function denied(reason){return Object.freeze({ok:false,reason});}

/** @param {Point} point */
function inBounds({x,y,z}){
  return [x,y,z].every(Number.isInteger)&&x>=-33554432&&x<=33554431&&z>=-33554432&&z<=33554431&&y>=-2048&&y<=2047;
}

/** 保留点击格，睡眠元数据另与床头核对。当前维度必须明确允许目标对应的交互。
 * @param {Point} target @param {Read} read @param {Dimension|null} dimension
 * @param {RestAction} action @returns {RestPlan} */
export function planRest(target,read,dimension,action){
  if(!dimension||!inBounds(target))return denied('unknown');
  const point=Object.freeze({x:target.x,y:target.y,z:target.z});
  const state=read(point);
  if(!state?.properties||typeof state.name!=='string')return denied('unknown');
  if(state.name==='minecraft:respawn_anchor'){
    if(action!=='set'&&action!=='charge')return denied('wrong_target');
    if(dimension.respawnAnchorWorks!==true)return denied(dimension.respawnAnchorWorks===false?'wrong_dimension':'unknown');
    const charges=anchorCharges(state);
    if(charges===null)return denied('unknown');
    if(action==='set'&&charges===0)return denied('uncharged');
    if(action==='charge'&&charges===4)return denied('fully_charged');
    return Object.freeze({ok:true,kind:'anchor',action,target:point,charges});
  }

  const bed=bedState(state);
  if(!bed)return denied(state.name.endsWith('_bed')?'unknown':'wrong_target');
  if(action!=='sleep'&&action!=='set')return denied('wrong_target');
  if(dimension.bedWorks!==true)return denied(dimension.bedWorks===false?'wrong_dimension':'unknown');
  const {head,foot}=bedPositions(point,bed);
  const other=bed.part==='head'?foot:head;
  if(!inBounds(other))return denied('unknown');
  const opposite=read(other);
  if(!opposite?.properties)return denied('unknown');
  if(opposite.name!==bed.name)return denied('inconsistent_bed');
  const mate=bedState(opposite);
  if(!mate)return denied('unknown');
  if(mate.part===bed.part||mate.facing!==bed.facing||mate.occupied!==bed.occupied)return denied('inconsistent_bed');
  if(bed.occupied)return denied('occupied');
  return Object.freeze({ok:true,kind:'bed',action,target:point,head,foot,name:bed.name,facing:bed.facing});
}
