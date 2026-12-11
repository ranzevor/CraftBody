import { Buffer } from 'node:buffer';
import { createComponentExpressionCursor,ComponentExpressionSyntaxError,componentExpressionSyntaxDetails } from './componentExpressionCursor.js';
import { readComponentExpressionRange } from './componentExpressionRanges.js';
import { parseJavaUuid,ComponentUuidError } from './componentUuid.js';
import { parseResourceLocation,ResourceLocationError } from '../../contracts/resource-location.js';
import { componentSelectorEntityTypes } from './componentSelectorEntityTypes.js';

/** @typedef {ReturnType<typeof createComponentExpressionCursor>} Cursor */
/** @typedef {ReturnType<typeof readComponentExpressionRange>} Range */
/** @typedef {Readonly<Record<string,any>>} Condition */
/** @typedef {Readonly<{kind:'selector'|'name'|'uuid',selectorType:string|null,name:string|null,uuid:string|null,maxResults:number,includesEntities:boolean,worldLimited:boolean,currentEntity:boolean,usesSelector:boolean,order:string,exactType:string|null,distance:Range|null,level:Range|null,coordinates:Readonly<{x:number|null,y:number|null,z:number|null}>,deltas:Readonly<{x:number|null,y:number|null,z:number|null}>,rotations:Readonly<{x:Range|null,y:Range|null}>,relativeBox:Readonly<{minX:number,minY:number,minZ:number,maxX:number,maxY:number,maxZ:number}>|null,conditions:readonly Condition[]}>} Selector */

const optionNames=Object.freeze(['name','distance','level','x','y','z','dx','dy','dz','x_rotation','y_rotation',
  'limit','sort','gamemode','team','type','tag','nbt','scores','advancements','predicate']);
const messages=Object.freeze({
  invalidEntity:'实体目标需要有效名称或 UUID。',missingSelector:'实体选择器缺少种类。',
  unknownSelector:'实体选择器种类无效。',unknownOption:'实体选择器包含未知选项。',
  inapplicableOption:'该选项不能在当前实体选择器中继续使用。',
  expectedValue:'实体选择器选项缺少等号。',unterminatedOptions:'实体选择器选项尚未闭合。',
  negativeDistance:'实体距离范围不能为负数。',negativeLevel:'玩家等级范围不能为负数。',
  tooSmallLimit:'实体选择数量必须大于零。',invalidSort:'实体排序方式无效。',
  invalidGamemode:'玩家游戏模式无效。',invalidEntityType:'实体类型未在 Java 1.21.1 注册。',
  invalidResource:'实体条件资源名称无效。',expectedBoolean:'实体条件缺少布尔值。',
  invalidBoolean:'实体条件布尔值无效。',
});
/** @param {Cursor} reader @param {keyof typeof messages} reason @returns {never} */
function fail(reader,reason) {
  const message=messages[reason];reader.budget.step(3);reader.budget.reserve(1,reason.length+Buffer.byteLength(message,'utf8'));
  throw new ComponentExpressionSyntaxError(reason,reader.position(),message);
}
/** @param {number} code */
function unquoted(code) {
  return code>=48&&code<=57||code>=65&&code<=90||code>=97&&code<=122
    ||code===95||code===46||code===43||code===45;
}
/** @param {Cursor} reader */
function readUnquoted(reader) {
  const start=reader.position();
  while(reader.canRead()&&unquoted(reader.peek().charCodeAt(0)))reader.skip();
  return reader.slice(start,reader.position());
}
/** @param {Cursor} reader */
function readResource(reader) {
  const start=reader.position();
  while(reader.canRead()) {
    const code=reader.peek().charCodeAt(0);
    if(!(code>=48&&code<=57||code>=97&&code<=122||code===95||code===46||code===45||code===47||code===58))break;
    reader.skip();
  }
  const value=reader.slice(start,reader.position());
  reader.budget.step(value.length*2+12);
  reader.budget.reserve(1,value.length+10);
  try {
    return parseResourceLocation(value);
  } catch(error) {
    if(!(error instanceof ResourceLocationError))throw error;
    reader.move(start);fail(reader,'invalidResource');
  }
}
/** @param {Cursor} reader */
function readBoolean(reader) {
  if(!reader.canRead())fail(reader,'expectedBoolean');
  const start=reader.position(),value=reader.readString();
  reader.budget.step(value.length+2);
  if(value==='true')return true;
  if(value==='false')return false;
  reader.move(start);fail(reader,'invalidBoolean');
}
/** @param {Cursor} reader @param {string} symbol */
function marker(reader,symbol) {
  reader.skipWhitespace();
  if(reader.canRead()&&reader.peek()===symbol) {
    reader.skip();reader.skipWhitespace();return true;
  }
  return false;
}
/** 已扫描值浅复用；固定形状记录的字段与标量节点在生成前预占。
 * @template {Record<string,any>} T @param {Cursor} reader @param {T} fields @returns {Readonly<T>} */
function record(reader,fields) {
  const keys=Object.keys(fields);let bytes=0;
  reader.budget.step(keys.length*2+1);
  for(const key of keys)bytes+=key.length;
  reader.budget.reserve(keys.length*2+1,bytes);
  return Object.freeze(fields);
}
/** @param {Cursor} reader @param {Condition[]} conditions @param {string} kind @param {Record<string,any>} [fields] */
function append(reader,conditions,kind,fields={}) {
  reader.budget.step(conditions.length.toString().length+3);
  reader.budget.reserve(1,conditions.length.toString().length+kind.length);
  conditions.push(record(reader,{kind,...fields}));
}
/** @param {Cursor} reader @param {Range['type']} kind @param {boolean} [rotation] */
function range(reader,kind,rotation=false) {
  try {
    const value=readComponentExpressionRange(reader.source,reader.budget,kind,reader.position(),rotation);
    reader.move(value.cursor);return value;
  } catch(error) {
    const details=componentExpressionSyntaxDetails(error);
    if(details)reader.move(details.cursor);
    throw error;
  }
}
/** @param {Cursor} reader @param {Map<string,Condition>} map @param {string} key @param {Condition} value */
function put(reader,map,key,value) {
  reader.budget.step(key.length+3);
  if(!map.has(key))reader.budget.reserve(2,0);
  map.set(key,value);
}
/** @param {Cursor} reader @param {Map<string,Condition>} map */
function entries(reader,map) {
  reader.budget.step(map.size*4+1);reader.budget.reserve(map.size+1,0);
  /** @type {Condition[]} */const output=[];
  for(const [key,value] of map)output.push(record(reader,{key,value}));
  return Object.freeze(output);
}
/** scores/advancements 的键为 AND map，唯一最终值不承诺迭代次序。 @param {Cursor} reader */
function scores(reader) {
  reader.budget.step(2);reader.budget.reserve(1,0);
  /** @type {Map<string,Condition>} */const values=new Map();
  reader.expect('{');reader.skipWhitespace();
  while(reader.canRead()&&reader.peek()!=='}') {
    reader.skipWhitespace();const key=readUnquoted(reader);
    reader.skipWhitespace();reader.expect('=');reader.skipWhitespace();
    const value=range(reader,'int');put(reader,values,key,value);
    reader.skipWhitespace();
    if(reader.canRead()&&reader.peek()===',')reader.skip();
  }
  reader.expect('}');return entries(reader,values);
}
/** @param {Cursor} reader */
function advancements(reader) {
  reader.budget.step(2);reader.budget.reserve(1,0);
  /** @type {Map<string,Condition>} */const values=new Map();
  reader.expect('{');reader.skipWhitespace();
  while(reader.canRead()&&reader.peek()!=='}') {
    reader.skipWhitespace();const key=readResource(reader);
    reader.skipWhitespace();reader.expect('=');reader.skipWhitespace();
    /** @type {Condition} */let value;
    if(reader.canRead()&&reader.peek()==='{') {
      reader.budget.step(2);reader.budget.reserve(1,0);
      /** @type {Map<string,Condition>} */const criteria=new Map();
      reader.skipWhitespace();reader.expect('{');reader.skipWhitespace();
      while(reader.canRead()&&reader.peek()!=='}') {
        reader.skipWhitespace();const criterion=readUnquoted(reader);
        reader.skipWhitespace();reader.expect('=');reader.skipWhitespace();
        put(reader,criteria,criterion,record(reader,{kind:'criterion',done:readBoolean(reader)}));
        reader.skipWhitespace();
        if(reader.canRead()&&reader.peek()===',')reader.skip();
      }
      reader.skipWhitespace();reader.expect('}');reader.skipWhitespace();
      value=record(reader,{kind:'criteria',entries:entries(reader,criteria)});
    } else value=record(reader,{kind:'done',done:readBoolean(reader)});
    put(reader,values,key,value);
    reader.skipWhitespace();
    if(reader.canRead()&&reader.peek()===',')reader.skip();
  }
  reader.expect('}');return entries(reader,values);
}
/** @param {Cursor} reader @returns {Selector} */
function parse(reader) {
  reader.budget.step(45);reader.budget.reserve(48,239);
  /** @type {'selector'|'name'|'uuid'} */let kind='selector';
  /** @type {string|null} */let selectorType=null;
  /** @type {string|null} */let name=null;
  /** @type {string|null} */let uuid=null;
  /** @type {string|null} */let exactType=null;
  let maxResults=1,includesEntities=false,worldLimited=false,currentEntity=false,usesSelector=false,order='arbitrary';
  /** @type {{x:number|null,y:number|null,z:number|null}} */const coordinates={x:null,y:null,z:null};
  /** @type {{x:number|null,y:number|null,z:number|null}} */const deltas={x:null,y:null,z:null};
  /** @type {Range|null} */let distance=null;
  /** @type {Range|null} */let level=null;
  /** @type {Range|null} */let rotX=null;
  /** @type {Range|null} */let rotY=null;
  const used={name:false,nameInverse:false,gamemode:false,gamemodeInverse:false,team:false,typeInverse:false,
    limit:false,sort:false,scores:false,advancements:false};
  /** @type {Condition[]} */const conditions=[];
  /** @param {string} option */
  function canUse(option) {
    reader.budget.step(5);
    switch(option) {
      case 'name':return !used.name;
      case 'distance':return distance===null;
      case 'level':return level===null;
      case 'x':case 'y':case 'z':return coordinates[option]===null;
      case 'dx':case 'dy':case 'dz':return deltas[/** @type {'x'|'y'|'z'} */(option.charAt(1))]===null;
      case 'x_rotation':return rotX===null;
      case 'y_rotation':return rotY===null;
      case 'limit':return !currentEntity&&!used.limit;
      case 'sort':return !currentEntity&&!used.sort;
      case 'gamemode':return !used.gamemode;
      case 'team':return !used.team;
      case 'type':return exactType===null;
      case 'scores':return !used.scores;
      case 'advancements':return !used.advancements;
      default:return true;
    }
  }
  /** @param {string} option */
  function handle(option) {
    const start=reader.position();
    switch(option) {
      case 'name': {
        const inverse=marker(reader,'!'),value=reader.readString();
        if(used.nameInverse&&!inverse){reader.move(start);fail(reader,'inapplicableOption');}
        if(inverse)used.nameInverse=true;else used.name=true;
        append(reader,conditions,'name',{inverse,value});break;
      }
      case 'distance':case 'level': {
        const value=range(reader,option==='distance'?'double':'int');
        if(value.min!==null&&value.min<0||value.max!==null&&value.max<0) {
          reader.move(start);fail(reader,option==='distance'?'negativeDistance':'negativeLevel');
        }
        if(option==='distance'){distance=value;worldLimited=true;}else{level=value;includesEntities=false;}
        break;
      }
      case 'x':case 'y':case 'z': {
        worldLimited=true;coordinates[option]=reader.readDouble();break;
      }
      case 'dx':case 'dy':case 'dz': {
        worldLimited=true;deltas[/** @type {'x'|'y'|'z'} */(option.charAt(1))]=reader.readDouble();break;
      }
      case 'x_rotation':rotX=range(reader,'wrappedFloat',true);break;
      case 'y_rotation':rotY=range(reader,'wrappedFloat',true);break;
      case 'limit': {
        const value=reader.readInt();
        if(value<1){reader.move(start);fail(reader,'tooSmallLimit');}
        maxResults=value;used.limit=true;break;
      }
      case 'sort': {
        const value=readUnquoted(reader);reader.budget.step(5);
        if(!['nearest','furthest','random','arbitrary'].includes(value)) {
          reader.move(start);fail(reader,'invalidSort');
        }
        order=value;used.sort=true;break;
      }
      case 'gamemode': {
        const inverse=marker(reader,'!');
        if(used.gamemodeInverse&&!inverse){reader.move(start);fail(reader,'inapplicableOption');}
        const value=readUnquoted(reader);reader.budget.step(5);
        if(!['survival','creative','adventure','spectator'].includes(value)) {
          reader.move(start);fail(reader,'invalidGamemode');
        }
        includesEntities=false;if(inverse)used.gamemodeInverse=true;else used.gamemode=true;
        append(reader,conditions,'gamemode',{inverse,value});break;
      }
      case 'team':case 'tag': {
        const inverse=marker(reader,'!'),value=readUnquoted(reader);
        if(option==='team'&&!inverse)used.team=true;
        append(reader,conditions,option,{inverse,value});break;
      }
      case 'type': {
        const inverse=marker(reader,'!');
        if(used.typeInverse&&!inverse){reader.move(start);fail(reader,'inapplicableOption');}
        if(inverse)used.typeInverse=true;
        const tag=marker(reader,'#'),value=readResource(reader);
        if(!tag) {
          reader.budget.step(value.length+componentSelectorEntityTypes.length*40+2);
          if(!componentSelectorEntityTypes.includes(value)) {
            reader.move(start);fail(reader,'invalidEntityType');
          }
        }
        if(!tag&&!inverse){exactType=value;if(value==='minecraft:player')includesEntities=false;}
        append(reader,conditions,tag?'typeTag':'type',{inverse,value});break;
      }
      case 'nbt': {
        const inverse=marker(reader,'!'),pattern=reader.readCompound();
        append(reader,conditions,'nbt',{inverse,pattern});break;
      }
      case 'scores': {
        const values=scores(reader);if(values.length)append(reader,conditions,'scores',{entries:values});
        used.scores=true;break;
      }
      case 'advancements': {
        const values=advancements(reader);
        if(values.length){append(reader,conditions,'advancements',{entries:values});includesEntities=false;}
        used.advancements=true;break;
      }
      case 'predicate': {
        const inverse=marker(reader,'!'),value=readResource(reader);
        append(reader,conditions,'predicate',{inverse,value});break;
      }
    }
  }
  const origin=reader.position();
  if(reader.canRead()&&reader.peek()==='@') {
    reader.skip();usesSelector=true;
    if(!reader.canRead())fail(reader,'missingSelector');
    const typeStart=reader.position(),type=reader.read();reader.budget.step(7);
    if(!['p','a','r','s','e','n'].includes(type)){reader.move(typeStart);fail(reader,'unknownSelector');}
    selectorType=type;
    if(type==='p'||type==='a'||type==='r')exactType='minecraft:player';
    includesEntities=type==='s'||type==='e'||type==='n';
    maxResults=type==='a'||type==='e'?2147483647:1;
    order=type==='p'||type==='n'?'nearest':type==='r'?'random':'arbitrary';
    currentEntity=type==='s';
    if(type==='e'||type==='n')append(reader,conditions,'alive');
    if(reader.canRead()&&reader.peek()==='[') {
      reader.skip();reader.skipWhitespace();
      while(reader.canRead()&&reader.peek()!==']') {
        reader.skipWhitespace();const keyStart=reader.position(),option=reader.readString();
        reader.budget.step(optionNames.length+1);
        if(!optionNames.includes(option)){reader.move(keyStart);fail(reader,'unknownOption');}
        if(!canUse(option))fail(reader,'inapplicableOption');
        reader.skipWhitespace();
        if(!reader.canRead()||reader.peek()!=='='){reader.move(keyStart);fail(reader,'expectedValue');}
        reader.skip();reader.skipWhitespace();handle(option);reader.skipWhitespace();
        if(reader.canRead()) {
          if(reader.peek()===',')reader.skip();
          else if(reader.peek()===']')break;
          else fail(reader,'unterminatedOptions');
        }
      }
      if(!reader.canRead())fail(reader,'unterminatedOptions');
      reader.skip();
    }
  } else {
    const value=reader.readString();reader.budget.step(value.length+60);
    try {
      reader.budget.reserve(1,36);uuid=parseJavaUuid(value);kind='uuid';includesEntities=true;
    } catch(error) {
      if(!(error instanceof ComponentUuidError))throw error;
      if(value.length===0||value.length>16){reader.move(origin);fail(reader,'invalidEntity');}
      name=value;kind='name';
    }
  }
  /** @param {Range|null} rotation @param {'x'|'y'} axis */
  function finalizeRotation(rotation,axis) {
    if(rotation===null)return;
    /** @param {number} value */
    function degrees(value) {
      reader.budget.step(5);let result=Math.fround(value%360);
      if(result>=180)result=Math.fround(result-360);
      if(result< -180)result=Math.fround(result+360);
      return Number.isNaN(result)?NaN:result;
    }
    const min=degrees(rotation.min??0),max=degrees(rotation.max??359);
    append(reader,conditions,'rotation',{axis,range:rotation,min,max});
  }
  finalizeRotation(rotX,'x');finalizeRotation(rotY,'y');
  if(level!==null)append(reader,conditions,'level',{range:level});
  const finalDistance=/** @type {Range|null} */(distance);
  /** @type {Selector['relativeBox']} */let relativeBox=null;
  if(deltas.x!==null||deltas.y!==null||deltas.z!==null) {
    const x=deltas.x??0,y=deltas.y??0,z=deltas.z??0;reader.budget.step(13);
    relativeBox=record(reader,{minX:x<0?x:0,minY:y<0?y:0,minZ:z<0?z:0,
      maxX:(x<0?0:x)+1,maxY:(y<0?0:y)+1,maxZ:(z<0?0:z)+1});
  } else if(finalDistance?.max!==null&&finalDistance?.max!==undefined) {
    const value=finalDistance.max;reader.budget.step(7);
    relativeBox=record(reader,{minX:-value,minY:-value,minZ:-value,maxX:value+1,maxY:value+1,maxZ:value+1});
  }
  const rotations=record(reader,{x:rotX,y:rotY});
  record(reader,coordinates);record(reader,deltas);reader.budget.step(conditions.length+1);Object.freeze(conditions);
  return record(reader,{kind,selectorType,name,uuid,maxResults,includesEntities,worldLimited,currentEntity,usesSelector,
    order,exactType,distance,level,coordinates,deltas,rotations,relativeBox,conditions});
}
/** @param {Cursor} reader @param {number} start @param {string} raw @param {Selector|null} compiled */
function result(reader,start,raw,compiled) {
  const cursor=reader.position(),consumed=reader.slice(start,cursor);
  return record(reader,{raw,start,cursor,consumed,compiled});
}
/** EntitySelectorParser 的原文前缀构造；不执行实体查询。
 * @param {unknown} raw @param {unknown} sharedBudget @param {number} [start] */
export function readComponentEntitySelector(raw,sharedBudget,start=0) {
  const reader=createComponentExpressionCursor(raw,sharedBudget,start),retainedRaw=reader.slice(0,reader.source.length);
  return result(reader,start,retainedRaw,parse(reader));
}
/** 仅签发语法异常产生 compiled:null；NBT预算、bounds 与工程错误保持硬传播。
 * @param {unknown} raw @param {unknown} sharedBudget @param {number} [start] */
export function compileComponentEntitySelector(raw,sharedBudget,start=0) {
  const reader=createComponentExpressionCursor(raw,sharedBudget,start),retainedRaw=reader.slice(0,reader.source.length);
  /** @type {Selector|null} */let compiled=null;
  try{compiled=parse(reader);}catch(error){if(!componentExpressionSyntaxDetails(error))throw error;}
  return result(reader,start,retainedRaw,compiled);
}
