import { dyeColors as colors, parseBlockState } from './block-work.js';

/** @typedef {Readonly<import('./kernel.js').Position>} Position */
/** @typedef {import('./block-work.js').BlockStateFilter|string|null} Block */
/** @typedef {readonly [number,number,number,number,number,number]} Box */
const beds=new Set(colors.map(color=>'minecraft:'+color+'_bed'));
const offsets=/** @type {const} */({north:[0,-1],south:[0,1],west:[-1,0],east:[1,0]});
const opposite=/** @type {const} */({north:'south',south:'north',west:'east',east:'west'});
/** @typedef {typeof colors[number]} BedColor */
/** @typedef {`minecraft:${BedColor}_bed`} BedName */
/** @typedef {keyof typeof offsets} BedFacing */
/** @typedef {Readonly<{name:BedName,facing:BedFacing,part:'head'|'foot',occupied:boolean}>} BedState */
/** @typedef {0|1|2|3|4} AnchorCharges */

/** @param {Block} block @returns {BedState|null} */
export function bedState(block){
  const state=typeof block==='string'?parseBlockState(block):block;
  if(!state||!beds.has(state.name)||Object.keys(state.properties).length!==3)return null;
  const {facing,part,occupied}=state.properties;
  if(!Object.hasOwn(offsets,facing)||part!=='head'&&part!=='foot'||occupied!=='true'&&occupied!=='false')return null;
  return Object.freeze({name:/** @type {BedName} */(state.name),facing:/** @type {BedFacing} */(facing),part,occupied:occupied==='true'});
}

/** 只按已观察到的一半推算对应坐标，另一半的存在、状态与可见性须另行核实。
 * @param {Position} position @param {BedState} state */
export function bedPositions({x,y,z},{facing,part}){
  const [dx,dz]=offsets[facing];
  const point=Object.freeze({x,y,z});
  const head=part==='head'?point:Object.freeze({x:x+dx,y,z:z+dz});
  const foot=part==='foot'?point:Object.freeze({x:x-dx,y,z:z-dz});
  return Object.freeze({head,foot});
}

/** @param {Block} block @returns {AnchorCharges|null} */
export function anchorCharges(block){
  const state=typeof block==='string'?parseBlockState(block):block;
  if(!state||state.name!=='minecraft:respawn_anchor'||Object.keys(state.properties).length!==1)return null;
  const {charges}=state.properties;
  if(typeof charges!=='string'||charges.length!==1||!/[0-4]/.test(charges))return null;
  return /** @type {AnchorCharges} */(Number(charges));
}

// 1.21.1 的两半床各占一格。床面覆盖整个水平截面，外端两角才有接地的床腿。
const legWidth=3/16,far=1-legWidth;
/** @type {Box} */const mattress=Object.freeze([0,3/16,0,1,9/16,1]);
/** @param {number} x @param {number} z @returns {Box} */
function leg(x,z){return Object.freeze(/** @type {const} */([x,0,z,x+legWidth,3/16,z+legWidth]));}
const nw=leg(0,0),ne=leg(far,0),sw=leg(0,far),se=leg(far,far);
const shapes={
  north:Object.freeze([mattress,nw,ne]),south:Object.freeze([mattress,sw,se]),
  west:Object.freeze([mattress,nw,sw]),east:Object.freeze([mattress,ne,se])
};

/** @param {BedState} state @returns {readonly Box[]} */
export function bedOutline({facing,part}){
  return shapes[part==='head'?facing:opposite[facing]];
}
