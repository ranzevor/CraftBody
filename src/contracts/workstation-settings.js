import { recipeOutputSchema } from './recipe-query.js';
import { possibleReach } from './container-contents.js';

/** @typedef {Readonly<{levels:number,primary:string|null,secondary:string|null}>} BeaconSettings */
/** @typedef {Readonly<{scope:'window_options',workstation:'beacon',operationRef:string}> & BeaconSettings} BeaconReport */
/** @typedef {Readonly<{item:string,count:number,hasComponentChanges:boolean}>|null} MenuItem */
/** @typedef {Readonly<{grid:readonly MenuItem[],disabledSlots:readonly number[],powered:boolean,preview:MenuItem}>} CrafterSettings */
/** @typedef {Readonly<{scope:'window_options',workstation:'crafter',operationRef:string}> & CrafterSettings} CrafterReport */
/** @typedef {BeaconReport|CrafterReport} StationReport */
/** @typedef {(settings:BeaconSettings|CrafterSettings)=>boolean} ReceiveSettings */

export const beaconPowers=Object.freeze(['minecraft:speed','minecraft:haste','minecraft:resistance',
  'minecraft:jump_boost','minecraft:strength','minecraft:regeneration']);
const power={enum:[...beaconPowers,null]};
export const beaconReportSchema={type:'object',additionalProperties:false,minProperties:6,properties:{
  scope:{const:'window_options'},workstation:{const:'beacon'},operationRef:{type:'string',minLength:1,maxLength:200},
  levels:{enum:[0,1,2,3,4]},primary:power,secondary:power
}};

const stack={anyOf:[recipeOutputSchema,{type:'null'}]};
export const crafterReportSchema={type:'object',additionalProperties:false,minProperties:7,properties:{
  scope:{const:'window_options'},workstation:{const:'crafter'},operationRef:{type:'string',minLength:1,maxLength:200},
  grid:{type:'array',items:stack,minItems:9,maxItems:9},
  disabledSlots:{type:'array',items:{type:'integer',minimum:0,maximum:8},uniqueItems:true,maxItems:9},
  powered:{type:'boolean'},preview:stack
}};

/** @param {MenuItem} item */
function validItem(item){
  return item===null||!!item&&typeof item.item==='string'&&item.item.length<=200&&
    /^[a-z0-9_.-]+:[a-z0-9/._-]+$/.test(item.item)&&typeof item.hasComponentChanges==='boolean'&&
    Number.isInteger(item.count)&&item.count>=1&&item.count<=2147483647;
}

/** 槽位禁用时不能再持有原料。 @param {CrafterSettings} value */
export function validCrafterSettings({grid,disabledSlots,powered,preview}){
  if(!Array.isArray(grid)||grid.length!==9||!Array.isArray(disabledSlots)||disabledSlots.length>9||
    typeof powered!=='boolean'||!validItem(preview))return false;
  for(const slot of grid)if(!validItem(slot))return false;
  let previous=-1;
  for(const slot of disabledSlots){
    if(!Number.isInteger(slot)||slot<=previous||slot>8||grid[slot]!==null)return false;
    previous=slot;
  }
  return true;
}

/** 读取窗口中保存的设置。金字塔残缺时仍可保留之前的选择。
 * @param {BeaconSettings} settings */
export function validBeaconSettings(settings){
  return Number.isInteger(settings.levels)&&settings.levels>=0&&settings.levels<=4&&
    [settings.primary,settings.secondary].every(power=>power===null||beaconPowers.includes(power));
}

/** @param {import('./container-contents.js').ContainerData} facts @param {string} outcome
 * @param {import('./kernel.js').Position} target @param {boolean} recorded @param {StationReport['workstation']|null} station */
export function matchesStationAccess(facts,outcome,target,recorded,station){
  const {position,access,sentToServer,reason,confirmation,hitPoint,face,block}=facts;
  if(position.x!==target.x||position.y!==target.y||position.z!==target.z||
    facts.hand!=='main'||facts.windowRef!==null||facts.contents!==undefined||
    (reason===null)!==recorded||reason!==null&&!stationMessage(reason,station))return false;
  const {approach}=facts;
  if(approach?.arrived&&(!approach.position||!possibleReach(approach.position,target)))return false;
  const opened=access==='open'||access==='closed'||access==='changed';
  if(!hitPoint||!face||!block){
    if(hitPoint!==null||face!==null||block!==null||sentToServer)return false;
  }else{
    const side=['west','down','north','east','up','south'].indexOf(face);
    const local=[hitPoint.x-position.x,hitPoint.y-position.y,hitPoint.z-position.z];
    if((station?block!=='minecraft:'+station:!['minecraft:beacon','minecraft:crafter'].includes(block))||side<0||Math.abs(local[side%3]-(side<3?0:1))>1e-5||
      local.some(value=>value< -1e-5||value>1.00001))return false;
  }
  if(opened||recorded){
    if(!sentToServer||confirmation!=='ownMenuAtValidTarget'||!opened&&access!=='unconfirmed')return false;
  }else if(confirmation!=null&&!(access==='unconfirmed'&&confirmation==='ownMenuAtValidTarget'&&sentToServer))return false;
  if(access==='unconfirmed'&&outcome!=='unknown')return false;
  return outcome==='unknown'||outcome===(recorded&&access==='closed'?'achieved':sentToServer||facts.approach?.sentToServer?'partial':'unmet');
}

const messages=Object.freeze({
  windowChanged:'窗口已经变化，请核对当前窗口。',
  inventoryUnavailable:'尚未取得完整的工作站设置，请核对目标和当前窗口。',
  cursorOccupied:'光标上有物品，请先放回库存。',
  invalidSlots:'请核对工作站类型和坐标。',
  modeUnsupported:'请在生存模式且手部空闲时访问工作站。',
  expired:'访问期限已到，请核对工作站窗口。',
  cancelled:'访问已中断，请核对工作站窗口。'
});
/** @param {string|null} reason @param {StationReport['workstation']|null} station */
export function stationMessage(reason,station){
  if(reason==='invalidSlots'&&station)return station==='beacon'?'请指定已放置的信标。':'请指定已放置的自动合成器。';
  return reason&&Object.hasOwn(messages,reason)?messages[/** @type {keyof typeof messages} */(reason)]:null;
}
