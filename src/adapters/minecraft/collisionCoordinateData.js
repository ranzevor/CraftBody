import data from './data/collision-coordinates-1.21.1.json' with {type:'json'};
import { BlockRulesError } from '../../contracts/block-rules.js';

/** @param {{x:number[],y:number[],z:number[]}} raw @returns {import('../../contracts/movement-collision.js').VoxelCoordinates} */
function grid(raw) {
  /** @type {Record<'x'|'y'|'z',readonly number[]>} */const result={x:[],y:[],z:[]};
  for(const axis of /** @type {const} */(['x','y','z'])){
    const values=raw[axis];
    if(!Array.isArray(values)||values.length<1||values.length>4096||values.some((value,index)=>!Number.isFinite(value)||value< -1||value>2||index>0&&value<=values[index-1]))
      throw new BlockRulesError('invalidCollisionCoordinateData','固定碰撞网格无效。');
    result[axis]=Object.freeze(values.slice());
  }
  return Object.freeze(result);
}
if(data.gameVersion!=='1.21.1'||data.protocolVersion!==767||data.dataVersion!==3955||data.stateCount!==26684||data.stateCoordinates.length!==26684)
  throw new BlockRulesError('invalidCollisionCoordinateData','固定碰撞网格的版本或状态数量不匹配。');
const sets=Object.freeze(data.coordinateSets.map(grid)),references=Object.freeze(data.stateCoordinates.slice());
if(references.some(index=>!Number.isInteger(index)||index<0||index>=sets.length))throw new BlockRulesError('invalidCollisionCoordinateData','固定碰撞网格索引无效。');
export const fixedCollisionCoordinates=Object.freeze({stateCount:data.stateCount,
  special:Object.freeze({empty:grid(data.special.empty),cube:grid(data.special.cube),powderFall:grid(data.special.powderFall),scaffoldingBottom:grid(data.special.scaffoldingBottom),liquidSurface:grid(data.special.liquidSurface)}),
  /** @param {number} stateId */
  state:stateId=>{if(!Number.isInteger(stateId)||stateId<0||stateId>=references.length)throw new BlockRulesError('invalidCollisionState','碰撞网格状态序号无效。');return sets[references[stateId]];}
});
/** @param {import('../../contracts/movement-collision.js').VoxelCoordinates} grid @param {number} x @param {number} y @param {number} z */
export function translatedCollisionCoordinates(grid,x,y,z) {
  return Object.freeze({x:Object.freeze(grid.x.map(value=>value+x)),y:Object.freeze(grid.y.map(value=>value+y)),z:Object.freeze(grid.z.map(value=>value+z))});
}
