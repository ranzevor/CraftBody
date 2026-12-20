import { buildProtection,buildParameters,legalBuildPoint } from './build.js';
import { lightingColumns,lightingFields } from './lighting-preview.js';
import { createActionResult } from './action-result.js';

/** @typedef {import('./build.js').Point} Point */
/** @typedef {Readonly<{center?:Point,station?:Point,radius:number,verticalRadius:number,minLight:number,
 * minDistanceBetweenTorches:number,fixedPosition:boolean,autoCraft:boolean,maxBlocks:number,
 * maxBatches:number,protect:readonly Point[],requestedCount:number}>} IlluminationRequest */
/** @typedef {{checkedCount:number,confirmedCount:number,darkCount:number,unknownCount:number,blockLight:number|null,
 * position:Point|null}} LightReadings */
/** @typedef {{placedCount:number,consumedCount:number|null,craftedCount:number|null,sentToServer:boolean|null}} LightWork */
/** @typedef {import('./build.js').BuildData & LightReadings & LightWork} IlluminationData */
/** @typedef {keyof typeof messages} IlluminationReason */

export const torch='minecraft:torch';

/** @param {{type:string,minimum:number,maximum:number}} timeoutMs */
export function illuminationParameters(timeoutMs){
  const base=buildParameters(timeoutMs).blueprint.properties;
  return {properties:{x:base.x,y:base.y,z:base.z,radius:lightingFields.radius,
    verticalRadius:{type:'integer',minimum:0,maximum:6},minLight:{type:'integer',minimum:1,maximum:14},
    minDistanceBetweenTorches:lightingFields.minDistanceBetweenTorches,
    item:{type:'string',minLength:5,maxLength:15,enum:['torch',torch]},autoCraft:{type:'boolean'},
    stationX:base.x,stationY:base.y,stationZ:base.z,maxBatches:{type:'integer',minimum:1,maximum:32},
    fixedPosition:base.fixedPosition,maxBlocks:base.maxBlocks,protect:base.protect,timeoutMs},required:[]};
}

export const stationDependencies={stationX:['stationY','stationZ'],stationY:['stationX','stationZ'],stationZ:['stationX','stationY']};
export const lightingCraftRule={if:{properties:{autoCraft:{const:false}},required:['autoCraft']},
  then:{properties:{stationX:false,stationY:false,stationZ:false,maxBatches:false}}};

/** @param {Point} center @param {number} radius @param {number} vertical */
export function inBuildBounds(center,radius,vertical){
  return [-1,1].every(side=>legalBuildPoint({x:center.x+side*radius,y:center.y+side*(vertical+1),z:center.z+side*radius}));
}

/** @param {Record<string,any>} args @returns {IlluminationRequest|null} */
export function illuminationRequest(args){
  const {radius=8,verticalRadius=6,minDistanceBetweenTorches=5,minLight=1,autoCraft=true,maxBlocks=128}=args;
  const protect=buildProtection(args.protect);
  const center=[args.x,args.y,args.z].some(v=>v!==undefined)?Object.freeze({x:args.x,y:args.y,z:args.z}):undefined;
  const station=[args.stationX,args.stationY,args.stationZ].some(v=>v!==undefined)?
    Object.freeze({x:args.stationX,y:args.stationY,z:args.stationZ}):undefined;
  if(!protect||center&&(!legalBuildPoint(center)||!inBuildBounds(center,radius,verticalRadius))||
    station&&!legalBuildPoint(station)||!autoCraft&&(station||args.maxBatches!==undefined))return null;
  const requestedCount=lightingColumns({x:0,y:0,z:0},radius).length*(2*verticalRadius+1);
  return Object.freeze({center,station,radius,verticalRadius,minDistanceBetweenTorches,minLight,maxBlocks,
    autoCraft,fixedPosition:args.fixedPosition===true,maxBatches:args.maxBatches??32,protect,requestedCount});
}

const messages=Object.freeze({
  unavailable:'需要生存角色和已同步的区域、光照与背包，请核对当前角色。',
  bounds:'照明范围超出边界，请调整中心、半径或高度。',
  changed:'施工区域、窗口或角色已变化，请核对现场。',
  surface:'没有确认可站立的表面，请核对地面和净空。',
  coverage:'部分位置或方块光尚未确认，请接近后查看照明预览。',
  spacing:'仍有暗点，当前间距、保护格、站位或支撑条件不允许继续布设。',
  missing:'缺少可用的普通火把，请准备火把或允许制作。',
  recipe:'未确认每批一份煤或木炭加一根木棍产出四支普通火把的配方。',
  craft:'制作未完成，请核对煤、木炭、木棍、工作台和背包。',
  batches:'已用完允许的制作批数，请核对剩余暗点。',
  budget:'已达到本次布设上限，请查看剩余暗点。',
  blocked:'无法继续布设，请核对可达站位、支撑和原手。',
  stopped:'照明已停止，请核对布设位置、方块光与库存。',
  unknown:'布设或制作效果尚未确认，请先查询原操作并检查现场。',
  cleanup:'照明收尾未确认，请核对窗口、原手和背包。'
});
const known=/** @type {ReadonlySet<string>} */(new Set(Object.values(messages)));

/** @param {IlluminationRequest} request @returns {LightReadings} */
export function unmeasured(request){
  return {checkedCount:0,confirmedCount:0,darkCount:0,unknownCount:request.requestedCount,blockLight:null,position:null};
}

/** @param {IlluminationRequest} request @param {IlluminationReason|null} reason
 * @param {LightReadings} [readings] @param {LightWork} [work] @param {boolean} [uncertain] */
export function illuminationResult(request,reason,readings=unmeasured(request),work={
  placedCount:0,consumedCount:0,craftedCount:0,sentToServer:false
},uncertain=false){
  const {checkedCount,confirmedCount,darkCount,unknownCount,blockLight,position}=readings;
  const data={item:torch,position,requestedCount:request.requestedCount,checkedCount,confirmedCount,darkCount,unknownCount,
    remainingCount:darkCount+unknownCount,blockLight,...work,message:reason?messages[reason]:null};
  const progress=!!(work.placedCount||work.craftedCount||confirmedCount);
  const result=createActionResult(uncertain?'unknown':reason?progress?'partial':'unmet':'achieved',data,cleanup=>
    cleanup.status==='settled'&&cleanup.unknownEffects?.length===0?result:
      createActionResult('unknown',{...data,message:messages.cleanup}));
  return result;
}

/** @param {IlluminationData} data @param {string} outcome @param {IlluminationRequest} [request] */
export function matchesIllumination(data,outcome,request){
  if(!data||data.item!==torch)return false;
  const {position,requestedCount,checkedCount,confirmedCount,darkCount,unknownCount,remainingCount,blockLight,
    placedCount,consumedCount,craftedCount,sentToServer,message}=data;
  if(![requestedCount,checkedCount,confirmedCount,darkCount,unknownCount,remainingCount,placedCount].every(n=>Number.isSafeInteger(n)&&n>=0)||
     requestedCount<29||requestedCount>23309||request&&requestedCount!==request.requestedCount||
     checkedCount+unknownCount>requestedCount||confirmedCount+darkCount!==checkedCount||darkCount+unknownCount!==remainingCount||
     (blockLight===null)!==(checkedCount===0)||blockLight!==null&&(!Number.isInteger(blockLight)||blockLight<0||blockLight>15||
       (request?(blockLight<request.minLight)!==(darkCount>0):!darkCount&&blockLight===0||darkCount&&blockLight>=14))||
     placedCount>Math.min(requestedCount,request?.maxBlocks??128)||placedCount>0&&sentToServer!==true||
     typeof sentToServer!=='boolean'&&sentToServer!==null||sentToServer===false&&consumedCount!==0||
     consumedCount!==null&&consumedCount!==placedCount||request&&!request.autoCraft&&craftedCount!==0||
     craftedCount!==null&&(!Number.isInteger(craftedCount)||craftedCount<0||craftedCount%4||craftedCount>4*(request?.maxBatches??32)))return false;
  if(position){
    const center=request?.center;
    if(!remainingCount||!legalBuildPoint(position)||request&&center&&
      (Math.abs(position.y-center.y)>request.verticalRadius||(position.x-center.x)**2+(position.z-center.z)**2>request.radius**2))return false;
  }else if(darkCount)return false;
  if(outcome!=='unknown'&&(consumedCount===null||craftedCount===null||sentToServer!==(placedCount>0)))return false;
  if(outcome==='achieved')return checkedCount>0&&!remainingCount&&message===null;
  if(!message||!known.has(message))return false;
  const progress=!!(placedCount||craftedCount||confirmedCount);
  return outcome==='unknown'||(outcome==='partial'?progress:outcome==='unmet'&&!progress);
}
