import { walkingStops } from './walking.js';
import { createActionResult } from './action-result.js';
import { blockStatePattern,isPlainFullBlock,isReferenceBlock,parseBlockState } from './block-work.js';

/** @typedef {Readonly<import('./kernel.js').Position>} Point */
/** @typedef {Readonly<{position:Point,item:string,state:import('./block-work.js').BlockStateFilter}>} BuildCell */
/** @typedef {Readonly<{kind:'blueprint'|'shelter'|'fence',cells:readonly BuildCell[],clear:readonly Point[],
 * foundation:readonly Point[],protect:readonly Point[],fixedPosition:boolean,maxBlocks:number}>} BuildRequest */
/** @typedef {Readonly<{item:string|null,position:Point|null,requestedCount:number,confirmedCount:number,
 * placedCount:number,remainingCount:number,consumedCount:number|null,sentToServer:boolean|null,message:string|null}>} BuildData */
/** @typedef {keyof typeof messages} BuildReason */

const horizontal={type:'integer',minimum:-30000000,maximum:29999999};
const coordinates={x:horizontal,y:{type:'integer',minimum:-2048,maximum:2047},z:horizontal};
const absolute=['x','y','z'];
const dimension={type:'integer',minimum:3,maximum:6};
const relative={type:'integer',minimum:-15,maximum:15};
const block={type:'string',minLength:1,maxLength:200,pattern:blockStatePattern};
const protect={type:'array',minItems:1,maxItems:128,uniqueItems:true,
  items:{type:'object',properties:coordinates,required:absolute,additionalProperties:false}};
const blocks={type:'array',minItems:1,maxItems:128,uniqueItems:true,
  items:{type:'object',properties:{dx:relative,dy:relative,dz:relative,block},required:['dx','dy','dz','block'],additionalProperties:false}};
const material={type:'string',minLength:1,maxLength:200,pattern:'^(?:minecraft:)?[a-z0-9_]+$'};
const slabs=/^minecraft:(?:stone|cobblestone|oak|spruce|birch|brick|smooth_stone)_slab$/;
const fenceNames=new Set('oak spruce birch jungle acacia cherry dark_oak mangrove bamboo crimson warped'.split(' ').map(s=>'minecraft:'+s+'_fence'));

/** @param {string} name */
export function buildSupport(name){
  return name!=='minecraft:crafting_table'&&name!=='minecraft:magma_block'&&
    (isPlainFullBlock(name)||name==='minecraft:grass_block'||isReferenceBlock(name));
}

/** @param {string} name */
export function isBuildingItem(name){
  return woodenFence(name)||slabs.test(name)||isPlainFullBlock(name)&&name!=='minecraft:bedrock';
}

/** @param {string} name */
export function woodenFence(name){return fenceNames.has(name);}

/** @param {{type:string,minimum:number,maximum:number}} timeoutMs */
export function buildParameters(timeoutMs){
  const base={...coordinates,protect,maxBlocks:{type:'integer',minimum:1,maximum:128},fixedPosition:{type:'boolean'},timeoutMs};
  const rectangle={...base,width:dimension,length:dimension,item:material};
  return {
    blueprint:{properties:{...base,blocks},required:[...absolute,'blocks']},
    shelter:{properties:{...rectangle,height:{type:'integer',minimum:3,maximum:5},
      entrance:{type:'string',minLength:4,maxLength:5,enum:['north','south','west','east']}},required:[...absolute,'width','length','item']},
    fence:{properties:rectangle,required:[...absolute,'width','length','item']}
  };
}

/** @param {Point} point */
export function buildKey(point){return point.x+','+point.y+','+point.z;}

/** @param {unknown} value @param {{minimum:number,maximum:number}} bounds */
function within(value,bounds){
  return typeof value==='number'&&Number.isSafeInteger(value)&&value>=bounds.minimum&&value<=bounds.maximum;
}

/** @param {Point} p */
function legal(p){return within(p.x,horizontal)&&within(p.y,coordinates.y)&&within(p.z,horizontal);}

export { legal as legalBuildPoint };

/** @param {unknown} value */
export function buildProtection(value){
  /** @type {Point[]} */const protectedCells=[];
  const locked=new Set();
  if(value!==undefined){
    if(!Array.isArray(value)||!value.length||value.length>protect.maxItems)return null;
    for(const p of value){
      if(!p||typeof p!=='object'||Array.isArray(p)||Object.keys(p).length!==3||!legal(p)||locked.has(buildKey(p)))return null;
      locked.add(buildKey(p));protectedCells.push(Object.freeze({x:p.x,y:p.y,z:p.z}));
    }
  }
  return Object.freeze(protectedCells);
}

/** 蓝图只描述目标方块。模板从西北下角起算，门洞、内部空间及地基只做核对。
 * @param {Record<string,any>} args @returns {BuildRequest|null} */
export function structureRequest(args){
  if(!legal({x:args.x,y:args.y,z:args.z}))return null;
  const {intent:kind,x,y,z,width,length,height=3,entrance='north'}=args;
  /** @type {BuildCell[]} */const cells=[];
  /** @type {Point[]} */const clear=[],foundation=[];
  /** @type {Set<string>} */const seen=new Set();
  /** @param {number} dx @param {number} dy @param {number} dz */
  const point=(dx,dy,dz)=>Object.freeze({x:x+dx,y:y+dy,z:z+dz});
  const protectedCells=buildProtection(args.protect);
  if(!protectedCells)return null;
  /** @param {Point} position @param {string} name */
  function add(position,name){
    const key=buildKey(position);
    if(!legal(position)||seen.has(key)||cells.length>=blocks.maxItems||typeof name!=='string'||name.length>200)return false;
    const target=parseBlockState(name);
    if(!target)return false;
    const item=target.name;
    if(kind==='shelter'&&!buildSupport(item))return false;
    if(kind==='fence'){
      if(!woodenFence(item)||Object.keys(target.properties).length)return false;
    }else if(!isPlainFullBlock(item)||item==='minecraft:bedrock'||Object.keys(target.properties).length){
      if(kind!=='blueprint'||!slabs.test(item)||
        Object.keys(target.properties).some(k=>k!=='type'&&k!=='waterlogged')||
        target.properties.type!==undefined&&target.properties.type!=='bottom'||
        target.properties.waterlogged!==undefined&&target.properties.waterlogged!=='false')return false;
    }
    const properties=woodenFence(item)?{waterlogged:'false'}:item.endsWith('_slab')?{type:'bottom',waterlogged:'false'}:{};
    const state=Object.freeze({name:item,properties:Object.freeze(/** @type {Record<string,string>} */(properties))});
    seen.add(key);cells.push(Object.freeze({position,item,state}));return true;
  }
  if(kind==='blueprint'){
    const list=args.blocks;
    if(!Array.isArray(list)||!list.length||list.length>blocks.maxItems)return null;
    for(const row of list){
      if(!row||typeof row!=='object'||Array.isArray(row)||Object.keys(row).length!==4||
        !within(row.dx,relative)||!within(row.dy,relative)||!within(row.dz,relative)||!add(point(row.dx,row.dy,row.dz),row.block))return null;
    }
  }else if(kind==='shelter'||kind==='fence'){
    if(!within(width,dimension)||!within(length,dimension)||!within(height,{minimum:3,maximum:5})||
      !['north','south','east','west'].includes(entrance)||typeof args.item!=='string'||!new RegExp(material.pattern).test(args.item))return null;
    for(let dz=0;dz<length;dz++)for(let dx=0;dx<width;dx++){
      const edge=dx===0||dz===0||dx===width-1||dz===length-1;
      if(kind==='fence'&&!edge)continue;
      const base=point(dx,-1,dz);
      if(!legal(base))return null;
      foundation.push(base);
      if(kind==='fence'){
        if(!add(point(dx,0,dz),args.item))return null;
        continue;
      }
      const door=entrance==='west'||entrance==='east'?
        dx===(entrance==='west'?0:width-1)&&dz===Math.floor(length/2):
        dz===(entrance==='north'?0:length-1)&&dx===Math.floor(width/2);
      for(let dy=0;dy<height;dy++){
        const target=point(dx,dy,dz);
        if(dy===height-1||edge&&(!door||dy>1)){
          if(!add(target,args.item))return null;
        }else clear.push(target);
      }
    }
  }else return null;
  const limit=args.maxBlocks??cells.length;
  if(!within(limit,{minimum:1,maximum:128}))return null;
  cells.sort((a,b)=>a.position.y-b.position.y||a.position.z-b.position.z||a.position.x-b.position.x);
  return Object.freeze({kind,cells:Object.freeze(cells),clear:Object.freeze(clear),foundation:Object.freeze(foundation),
    protect:protectedCells,maxBlocks:limit,fixedPosition:args.fixedPosition===true});
}

const messages=Object.freeze({
  ...walkingStops,
  unavailable:'需要生存角色和已同步的施工区域，请核对角色、地形和当前窗口。',
  changed:'施工区域、窗口或角色已变化，请查看现场后重新核对目标。',
  protected:'目标涉及受保护的位置，请调整范围或保留原状。',
  occupied:'目标格已有其他方块，或门洞和室内空间被占用，请先检查现场。',
  foundation:'地基不完整，请先检查模板下方的支撑方块。',
  support:'找不到可用的放置面，请检查地基和目标方块之间的连接。',
  unreachable:'当前无法安全地到达施工站位，请检查距离、遮挡和路径。',
  missing:'缺少可用的建筑材料，请补充指定物品。',
  budget:'已达到本次放置上限，请核对剩余目标。',
  equipment:'原手或建筑材料未能归位，请检查装备和背包。',
  connection:'围栏连接尚未满足目标，请检查相邻的栅栏。',
  stopped:'施工已停止，请检查现场和剩余材料。',
  unknown:'尚未核实全部放置或扣料，请查询原操作后核对现场和库存。',
  cleanup:'施工收尾未确认，请核对角色位置、原手和背包。'
});
const known=/** @type {ReadonlySet<string>} */(new Set(Object.values(messages)));

/** @param {BuildRequest} request @param {BuildReason|null} reason
 * @param {{confirmedCount:number,placedCount:number,consumedCount:number|null,sentToServer:boolean|null,
 * next:BuildCell|null,unknown?:boolean}} [progress] */
export function buildResult(request,reason,progress){
  const requestedCount=request.cells.length;
  const {confirmedCount,placedCount,consumedCount,sentToServer,next,unknown}=progress??{
    confirmedCount:0,placedCount:0,consumedCount:0,sentToServer:false,next:request.cells[0],unknown:false};
  const data={item:next?.item??null,position:next?.position??null,requestedCount,confirmedCount,placedCount,
    remainingCount:requestedCount-confirmedCount,consumedCount,sentToServer,message:reason?messages[reason]:null};
  const result=createActionResult(unknown?'unknown':reason?placedCount||confirmedCount?'partial':'unmet':'achieved',data,cleanup=>{
    if(cleanup.status==='settled'&&cleanup.unknownEffects?.length===0)return result;
    return createActionResult('unknown',{...data,message:messages.cleanup});
  });
  return result;
}

/** @param {BuildData} data @param {string} outcome @param {BuildRequest} [request] */
export function matchesBuild(data,outcome,request){
  if(!data)return false;
  const {requestedCount,confirmedCount,placedCount,remainingCount,consumedCount,sentToServer,item,position,message}=data;
  if(![requestedCount,confirmedCount,placedCount,remainingCount].every(n=>Number.isSafeInteger(n)&&n>=0)||
     requestedCount<1||requestedCount>128||request&&request.cells.length!==requestedCount||
     confirmedCount+remainingCount!==requestedCount||placedCount>(request?.maxBlocks??requestedCount)||placedCount>requestedCount||
     placedCount&&sentToServer!==true||sentToServer===false&&consumedCount!==0||
     consumedCount!==null&&(!Number.isSafeInteger(consumedCount)||consumedCount<placedCount||consumedCount>Math.min(requestedCount,placedCount+1,request?.maxBlocks??128))||
     (position===null)!==(item===null)||remainingCount===0&&position!==null||remainingCount>0&&!position)return false;
  if(position&&(!legal(position)||!item||!isBuildingItem(item)||
    request&&!request.cells.some(c=>buildKey(c.position)===buildKey(position)&&c.item===item)))return false;
  if(outcome==='achieved')return !remainingCount&&message===null&&consumedCount===placedCount&&sentToServer===(placedCount>0);
  if(!message||!known.has(message))return false;
  return outcome==='unknown'||consumedCount===placedCount&&sentToServer===(placedCount>0)&&
    (outcome==='partial'?!!(placedCount||confirmedCount):outcome==='unmet'&&!placedCount&&!confirmedCount);
}
