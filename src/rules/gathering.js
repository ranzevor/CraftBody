import { isPlainFullBlock } from '../contracts/block-work.js';
import { knownSolidSupport } from './blockWorkRules.js';

/** @typedef {import('../contracts/block-rules.js').BlockStateRule} Rule */
/** @typedef {import('../contracts/kernel.js').Position} Point */

/** 单格、固定一种普通掉落。容器、多格结构、附魔改变战利品和概率掉落另行处理。
 * @param {string} name */
export function ordinaryDrop(name){
  if(name==='minecraft:grass_block')return 'minecraft:dirt';
  if(name==='minecraft:stone')return 'minecraft:cobblestone';
  if(name==='minecraft:sand')return name;
  if(!isPlainFullBlock(name)||['minecraft:bedrock','minecraft:glass','minecraft:clay'].includes(name))return null;
  return name;
}

/** 不挖脚下的支撑，不让上方方块或侧面的流体进入目标格。
 * @param {Point} target @param {Point} feet @param {(p:Point)=>Rule|null} read */
export function safeRemoval(target,feet,read){
  const {x,y,z}=target;
  if(y<Math.floor(feet.y)&&feet.x>x-0.3&&feet.x<x+1.3&&feet.z>z-0.3&&feet.z<z+1.3)return false;
  const upper=read({x,y:y+1,z}),support=read({x,y:y-1,z});
  if(!upper?.isAir||!support||support.fluid||support.slabType||!knownSolidSupport(support)||
    support.name==='minecraft:magma_block'||support.collisionFamily!=='static')return false;
  for(const [dx,dz] of [[1,0],[-1,0],[0,1],[0,-1]]){
    const side=read({x:x+dx,y,z:z+dz});
    if(!side||side.fluid||!side.isAir&&!knownSolidSupport(side))return false;
  }
  return true;
}
