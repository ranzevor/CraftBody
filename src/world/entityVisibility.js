import { traceEntitySight } from './blockInteractionRay.js';
import { displayState } from './entityPickRay.js';
import { horseBounds } from './horseState.js';
import { isObservedVehicle } from '../contracts/entity-observation.js';

/** @typedef {import('../contracts/entity-network.js').EntityNetworkRecord} RecordRow */
/** @typedef {import('../contracts/entity-client.js').EntityClientRecord} Body */
/** @typedef {import('../contracts/kernel.js').Position} Position */
/** @typedef {import('../contracts/entity-observation.js').EntityCategory} Category */
/** @typedef {import('../contracts/entity-observation.js').ObservedEntity} Observed */
/** @typedef {{contents:{type:string,text?:string},style?:{obfuscated?:boolean|null},siblings:readonly Component[]}} Component */
/** @typedef {Readonly<{id:number,incarnation:number,position:Position,box:Body['bounds'],exact:boolean,
 * facts:Omit<Observed,'entityRef'>|null,nameUnknown:boolean}>} Target */

/** 只读取确实展示的字面名称。样式中的交互、选择器、记分板与 NBT 不作为名称文本。
 * @param {RecordRow} row */
function displayedName(row){
  const label=row.metadata.find(entry=>entry.key===2),shown=row.metadata.find(entry=>entry.key===3);
  if(!shown||shown.value===false||!label||label.value===null)return null;
  if(shown.type!=='boolean'||shown.value!==true||label.type!=='optional_component')return undefined;
  const pending=[/** @type {Component} */(label.value)];
  let text='',count=0;
  while(pending.length){
    const part=pending.pop();
    if(!part||part.contents?.type!=='text'||typeof part.contents.text!=='string'||part.style?.obfuscated||
      !Array.isArray(part.siblings)||++count+pending.length+part.siblings.length>64)return undefined;
    text+=part.contents.text;
    if(text.length>128)return undefined;
    for(let i=part.siblings.length-1;i>=0;i--)pending.push(part.siblings[i]);
  }
  if(!text)return null;
  return [...text].length<=64&&!/[\u0000-\u001f\u007f-\u009f\u00a7]/u.test(text)?text:undefined;
}

/** @param {Body} body @returns {Category|null} */
function categoryOf(body){
  if(isObservedVehicle(body.type))return 'vehicle';
  switch(body.type){
    case 'minecraft:player':return 'player';
    case 'minecraft:item_frame':case 'minecraft:glow_item_frame':case 'minecraft:armor_stand':return 'decoration';
    case 'minecraft:item':return 'item';
    case 'minecraft:experience_orb':return 'experience';
    case 'minecraft:shulker':return 'mob';
    default:return body.possiblePickBounds?'mob':null;
  }
}

/** 仅有网络坐标的普通掉落实体以同步位置为准。未归约的生物、骑乘与缺失的姿态不能冒用注册表尺寸。
 * @param {RecordRow} row @param {Body} body @param {number|null} mode @returns {Target|null} */
export function entityTarget(row,body,mode){
  const display=displayState(row),pose=row.metadata.find(entry=>entry.key===6);
  if(body.armorStandMarker||body.type==='minecraft:marker'||mode===3||display==='hidden')return null;
  const category=categoryOf(body),loose=category==='item'||category==='experience';
  const p=body.position??row.targetPosition;
  const position=Object.freeze({x:p.x,y:p.y,z:p.z});
  const identity={id:body.entityId,incarnation:body.incarnation,position};
  const precise=body.bounds??(body.horse?horseBounds(row,body):null);
  const box=precise??body.possiblePickBounds??null,exact=!!precise;
  const unsupported={...identity,box,exact:false,facts:null,nameUnknown:true};
  if(box&&(!Object.values(box).every(Number.isFinite)||box.maxX<=box.minX||box.maxY<=box.minY||box.maxZ<=box.minZ||
    p.x<box.minX||p.x>box.maxX||p.y<box.minY||p.y>box.maxY||p.z<box.minZ||p.z>box.maxZ))return {...unsupported,box:null};
  if(display==='unknown'||!category||body.vehicleId!==null||body.bodyReason!==null||row.wireTypeId!==row.type.typeId||
    !loose&&!body.position||category==='player'&&(mode===null||![0,1,2].includes(mode))||
    pose&&(pose.type!=='pose'||typeof pose.value!=='number'||!Number.isInteger(pose.value)||pose.value<0||pose.value>17))return unsupported;
  if(!exact&&!loose&&(!box||pose&&pose.value!==0))return unsupported;
  let item=null;
  if(category==='item'){
    const stack=row.metadata.find(entry=>entry.key===8);
    const value=/** @type {{id?:string,count?:number}|null} */(stack?.value);
    if(stack?.type!=='item_stack'||!value||typeof value.id!=='string'||!/^minecraft:[a-z0-9_./-]+$/.test(value.id)||
      value.id.length>64||value.id==='minecraft:air'||typeof value.count!=='number'||value.count<1||!Number.isInteger(value.count))return unsupported;
    item=value.id;
  }
  const name=displayedName(row);
  return {...identity,box,exact,nameUnknown:name===undefined||category==='player'&&!name,
    facts:{category,species:row.type.name,name:name??null,item,position}};
}

/** 未知成年/幼体尺寸时，只有贴近当前脚位的点代表已确认的身体。其余点只用来识别可能露出的部分。
 * @param {Target} target */
export function* sightPoints({position,box,exact}){
  if(!exact)yield {x:position.x,y:position.y+0.001,z:position.z,confirmed:true};
  if(!box)return;
  const {minX,maxX,minY,maxY,minZ,maxZ}=box;
  const x=(minX+maxX)/2,z=(minZ+maxZ)/2;
  const dx=Math.min(0.01,(maxX-minX)/20),dy=Math.min(0.001,(maxY-minY)/20),dz=Math.min(0.01,(maxZ-minZ)/20);
  const levels=[(minY+maxY)/2,maxY-dy,minY+dy];
  for(const y of levels)yield {x,y,z,confirmed:exact};
  for(const y of levels){
    for(const sideX of [minX+dx,maxX-dx]){
      yield {x:sideX,y,z,confirmed:exact};
      for(const sideZ of [minZ+dz,maxZ-dz])yield {x:sideX,y,z:sideZ,confirmed:exact};
    }
    for(const sideZ of [minZ+dz,maxZ-dz])yield {x,y,z:sideZ,confirmed:exact};
  }
}

/** @param {Position} eye @param {Target} target @param {import('./blockInteractionRay.js').ReadBlock} read
 * @param {import('./entityPickRay.js').EntitySightTest} test
 * @returns {'not_visible'|'not_synced'|'unsupported'|'not_loaded'|null} */
export function entityVisibility(eye,target,read,test){
  /** @type {'not_visible'|'not_synced'|'unsupported'|'not_loaded'} */let reason='not_visible';
  for(const point of sightPoints(target)){
    const obstruction=traceEntitySight(eye,point,read);
    if(obstruction==='occluded'||obstruction==='rangeUnavailable')continue;
    const entity=test(eye,point,target.id);
    if(entity==='entityOccluded')continue;
    if(obstruction==='unavailableBlock'){reason='not_loaded';continue;}
    if(obstruction){reason='unsupported';continue;}
    if(!point.confirmed||!target.facts)return 'unsupported';
    if(entity!==null){reason='not_synced';continue;}
    return null;
  }
  return reason;
}
