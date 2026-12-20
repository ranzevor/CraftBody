import { possibleReach } from './container-contents.js';
import { resourceLocation } from './resource-location.js';

/** @typedef {import('./player-application.js').CraftActionRequest} Request */
/** @typedef {import('./kernel.js').Position} Position */
/** @typedef {Omit<import('./inventory-transaction.js').CraftResult,'status'|'clicks'> & {
 * recipeRef:string|null,workstation:Position|null,windowRef:string|null,windowClosed:boolean|null,
 * approach?:{arrived:boolean,position:Position|null,sentToServer:boolean}}} CutResult */

/** 1.21.1 每次切石只消耗一件原料。产物已取出与背包已收齐分别判断。
 * @param {unknown} facts @param {string} outcome @param {Request} request */
export function matchesCutResult(facts,outcome,request){
  if(!facts||typeof facts!=='object')return false;
  const data=/** @type {CutResult} */(facts);
  const {item,recipeId,recipeRef,workstation,windowRef,windowClosed,approach,
    requestedBatches,completedBatches,storedCount,craftedCount,consumed,remainders,reason}=data;
  if(item!==resourceLocation(request.item)||recipeId!==null&&request.recipeId!==undefined&&recipeId!==resourceLocation(request.recipeId)||
     recipeRef!==null&&(!recipeId||request.recipeRef!==undefined&&request.recipeRef!==recipeRef)||
     windowRef!==null&&(windowClosed!==false||request.windowRef!==undefined&&windowRef!==request.windowRef)||
     windowClosed===true&&request.windowRef!==undefined)return false;
  if(workstation&&request.x!==undefined&&(workstation.x!==request.x||workstation.y!==request.y||workstation.z!==request.z))return false;
  if(approach?.arrived&&(!workstation||!approach.position||!possibleReach(approach.position,workstation)))return false;
  if(!Array.isArray(consumed)||!Array.isArray(remainders)||remainders.length||
     ![requestedBatches,completedBatches,storedCount,craftedCount].every(value=>Number.isSafeInteger(value)&&value>=0)||
     completedBatches>requestedBatches||storedCount>craftedCount||
     request.craftBatches!==undefined&&requestedBatches!==request.craftBatches||
     consumed.some(row=>!row||!Number.isSafeInteger(row.count)||row.count<1||!row.item)||
     consumed.reduce((sum,row)=>sum+row.count,0)!==completedBatches)return false;
  if(completedBatches===0)return craftedCount===0&&outcome!=='achieved'&&reason!==null;
  if(!recipeId||outcome==='unmet'||request.x!==undefined&&!workstation)return false;
  const perBatch=craftedCount/completedBatches,planned=perBatch*requestedBatches;
  if(!Number.isInteger(perBatch)||perBatch<1||perBatch>99||!Number.isSafeInteger(planned)||planned>2147483647)return false;
  if(request.minOutputCount!==undefined&&
     (planned<request.minOutputCount||planned-request.minOutputCount>(request.maxExtraOutput??0)))return false;
  if(request.craftBatches===undefined&&requestedBatches!==(request.minOutputCount===undefined?1:Math.ceil(request.minOutputCount/perBatch)))return false;
  if(outcome!=='achieved')return true;
  return reason===null&&completedBatches===requestedBatches&&craftedCount===storedCount&&
    (!request.recipeRef||recipeRef===request.recipeRef)&&(windowClosed===true||!!windowRef);
}
