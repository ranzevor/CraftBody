import { Buffer } from 'node:buffer';
import { types } from 'node:util';
import { readDataRecord } from '../../contracts/data-record.js';
import { WorldStateError } from '../../contracts/world-state.js';
import { createWireCursor } from './wireCursor.js';

/** @typedef {import('../../contracts/world-state.js').WorldDimension} Dimension */
/** @typedef {import('../../contracts/world-state.js').WorldLightSectionInput} LightSection */
/** @param {string} code @param {string} message @returns {never} */
function reject(code,message){throw new WorldStateError(code,message);}
/** @param {unknown} value @param {number} min @param {number} max @returns {number} */
function integer(value,min,max) {
  if(typeof value!=='number'||!Number.isSafeInteger(value)||value<min||value>max)reject('invalidWorldInput','世界字段超出整数范围。');
  return value;
}
/** @param {unknown} input @param {number} limit @returns {unknown[]} */
function array(input,limit) {
  if(!Array.isArray(input)||types.isProxy(input)||Object.getPrototypeOf(input)!==Array.prototype||input.length>limit)reject('invalidWorldInput','世界数组必须为有界连续数据。');
  const keys=Reflect.ownKeys(input);
  if(keys.length!==input.length+1||keys[input.length]!=='length')reject('invalidWorldInput','世界数组不能包含空缺或额外字段。');
  return Array.from({length:input.length},(_,index)=>{
    const field=Object.getOwnPropertyDescriptor(input,String(index));
    if(!field||!Object.hasOwn(field,'value'))reject('invalidWorldInput','世界数组不能包含访问器。');
    return field.value;
  });
}
/** @param {unknown} value */
function position(value) {
  const input=readDataRecord(value,['x','y','z']);
  return Object.freeze({x:integer(input.x,-33554432,33554431),y:integer(input.y,-2048,2047),z:integer(input.z,-33554432,33554431)});
}
/** @param {Dimension} dimension */
function sectionCount(dimension) {
  const minY=integer(dimension.minY,-2032,2031),height=integer(dimension.worldHeight,16,4064);
  if(minY%16!==0||height%16!==0||minY+height>2032)reject('invalidWorldGeometry','区块需要当前维度的对齐高度。');
  return height/16;
}
/** @param {ReturnType<typeof createWireCursor>} cursor @param {number} count @param {number} registryCount @param {boolean} blocks */
function palette(cursor,count,registryCount,blocks) {
  const requested=cursor.readInt8(),localMaximum=blocks?8:3;
  const single=requested===0,indirect=requested>0&&requested<=localMaximum;
  const bits=single?0:indirect?(blocks?Math.max(4,requested):requested):Math.ceil(Math.log2(registryCount));
  const output=new Uint32Array(count);
  /** @param {number} value */
  function known(value) {
    if(value<0||value>=registryCount)reject('unknownWorldRegistryId','区块包含当前规则或注册表不存在的序号。');
    return value;
  }
  if(single) {
    const value=known(cursor.readVarInt());
    if(cursor.readVarInt()!==0)reject('invalidChunkStorage','单值区块容器不能携带long数组。');
    output.fill(value);return output;
  }
  if(bits<1||bits>31)reject('invalidChunkStorage','全局区块容器的注册位宽无效。');
  /** @type {number[]|null} */let entries=null;
  if(indirect) {
    const length=cursor.readVarInt();
    if(length<1||length>2**bits)reject('invalidChunkPalette','区块局部调色板大小与位宽不匹配。');
    entries=Array.from({length},()=>known(cursor.readVarInt()));
  }
  const perWord=Math.floor(64/bits),wordCount=Math.ceil(count/perWord);
  if(cursor.readVarInt()!==wordCount)reject('invalidChunkStorage','区块long数组大小与当前注册位宽不匹配。');
  const mask=(1n<<BigInt(bits))-1n;
  for(let wordIndex=0,index=0;wordIndex<wordCount;wordIndex++) {
    const word=BigInt.asUintN(64,cursor.readBigInt64());
    for(let offset=0;offset<perWord&&index<count;offset++,index++) {
      const value=Number((word>>BigInt(offset*bits))&mask);
      if(entries&&value>=entries.length)reject('invalidChunkPaletteIndex','区块局部索引超出调色板。');
      output[index]=entries?entries[value]:known(value);
    }
  }
  return output;
}
/** @param {unknown} source @param {unknown} empty @param {unknown} arrays @param {number} count @returns {readonly LightSection[]} */
function light(source,empty,arrays,count) {
  /** @param {unknown} input */
  function mask(input) {
    const values=array(input,Math.ceil(count/64));
    let bits=0n;
    for(let index=0;index<values.length;index++) {
      const value=values[index];
      if(typeof value!=='bigint'||BigInt.asIntN(64,value)!==value)reject('invalidLightMask','光照掩码必须保留完整signed64。');
      bits|=BigInt.asUintN(64,value)<<BigInt(index*64);
    }
    if(bits>>BigInt(count))reject('invalidLightMask','光照掩码超出维度区段。');
    return bits;
  }
  const populated=mask(source),cleared=mask(empty);
  if(populated&cleared)reject('invalidLightMask','同一光照区段不能同时有数据和空标记。');
  const payloads=array(arrays,count);
  /** @type {LightSection[]} */const sections=[];
  let ordinal=0;
  for(let sectionIndex=0;sectionIndex<count;sectionIndex++) {
    const bit=1n<<BigInt(sectionIndex);
    if(populated&bit) {
      if(ordinal>=payloads.length)reject('invalidLightData','光照数组缺少掩码对应的区段。');
      const values=array(payloads[ordinal++],2048);
      if(values.length!==2048)reject('invalidLightData','光照区段需要2048字节。');
      sections.push(Object.freeze({sectionIndex,data:Uint8Array.from(values.map(value=>integer(value,0,255)))}));
    }else if(cleared&bit)sections.push(Object.freeze({sectionIndex,data:null}));
  }
  if(ordinal!==payloads.length)reject('invalidLightData','光照数组存在掩码未引用的区段。');
  return Object.freeze(sections);
}
/** @param {Record<string,unknown>} input @param {Dimension} dimension */
function lightPair(input,dimension) {
  const count=sectionCount(dimension)+2;
  return Object.freeze({sky:light(input.skyLightMask,input.emptySkyLightMask,input.skyLight,count),
    block:light(input.blockLightMask,input.emptyBlockLightMask,input.blockLight,count)});
}
const lightFields=Object.freeze(['skyLightMask','blockLightMask','emptySkyLightMask','emptyBlockLightMask','skyLight','blockLight']);

/** 原版重载区段时可能把流体另计一次。替换熔岩后头部仍可保留重载时的流体计数，
 * 因此按调色板重算非空气格，只允许头部多出至多一个区段的历史计数。
 * @param {number} count @param {Uint32Array} states @param {import('../../contracts/block-rules.js').BlockRulesPort|undefined} rules
 * @param {Uint8Array|null} kinds */
function sectionOccupancy(count,states,rules,kinds){
  if(!rules||!kinds)return integer(count,0,states.length);
  let occupied=0;
  for(let i=0;i<states.length;i++){
    const id=states[i];
    if(!kinds[id])kinds[id]=rules.stateById(id).isAir?1:2;
    if(kinds[id]===2)occupied++;
  }
  if(count<occupied||count-occupied>states.length)reject('invalidWorldInput','区段计数与实际非空气格数不符。');
  return occupied;
}

/** 固定1.21.1区块格式，动态生物群系序号数量由当前配置提供。
 * @param {{blockStateCount:number,blockRules?:import('../../contracts/block-rules.js').BlockRulesPort}} options */
export function createChunkPacketInput({blockStateCount,blockRules}) {
  integer(blockStateCount,1,2147483647);
  const kinds=blockRules&&blockStateCount===blockRules.stateCount&&blockStateCount===26684?new Uint8Array(blockStateCount):null;
  /** @param {unknown} params @param {Dimension} dimension @param {number} biomeCount @returns {import('../../contracts/world-state.js').WorldColumnInput} */
  function column(params,dimension,biomeCount) {
    integer(biomeCount,1,131072);
    const input=readDataRecord(params,['x','z','heightmaps','chunkData','blockEntities',...lightFields]);
    const x=integer(input.x,-2097152,2097151),z=integer(input.z,-2097152,2097151),count=sectionCount(dimension);
    if(!Buffer.isBuffer(input.chunkData)||types.isProxy(input.chunkData))reject('invalidWorldInput','区块数据需要具名包中的Buffer。');
    const cursor=createWireCursor(input.chunkData);
    const sections=Array.from({length:count},()=>{
      const count=integer(cursor.readInt16(),0,8192);
      const blockStates=palette(cursor,4096,blockStateCount,true);
      const nonAirBlockCount=sectionOccupancy(count,blockStates,blockRules,kinds);
      return Object.freeze({nonAirBlockCount,blockStates,biomes:palette(cursor,64,biomeCount,false)});
    });
    cursor.expectEnd();
    const blockEntities=array(input.blockEntities,262144).map(raw=>{
      const value=readDataRecord(raw,['x','z','y','type','nbtData']);
      const px=integer(value.x,0,15),pz=integer(value.z,0,15),y=integer(value.y,dimension.minY,dimension.minY+dimension.worldHeight-1);
      return Object.freeze({position:Object.freeze({x:x*16+px,y,z:z*16+pz}),typeId:integer(value.type,0,2147483647),nbt:value.nbtData===undefined?null:/** @type {import('../../contracts/nbt-data.js').NbtData} */(value.nbtData)});
    });
    return Object.freeze({x,z,sections:Object.freeze(sections),heightmaps:/** @type {import('../../contracts/nbt-data.js').NbtData} */(input.heightmaps),blockEntities:Object.freeze(blockEntities),light:lightPair(input,dimension)});
  }
  /** @param {unknown} params @param {Dimension} dimension */
  function updateLight(params,dimension) {
    const input=readDataRecord(params,['chunkX','chunkZ',...lightFields]);
    return Object.freeze({x:integer(input.chunkX,-2097152,2097151),z:integer(input.chunkZ,-2097152,2097151),light:lightPair(input,dimension)});
  }
  /** @param {unknown} params @param {Dimension} dimension @param {number} biomeCount
   * @returns {readonly import('../../contracts/world-state.js').WorldBiomeColumnInput[]} */
  function biomes(params,dimension,biomeCount) {
    integer(biomeCount,1,131072);
    const input=readDataRecord(params,['biomes']),count=sectionCount(dimension);
    return Object.freeze(array(input.biomes,4096).map(raw=>{
      const value=readDataRecord(raw,['position','data']),position=readDataRecord(value.position,['x','z']);
      const x=integer(position.x,-2097152,2097151),z=integer(position.z,-2097152,2097151);
      if(!Buffer.isBuffer(value.data)||types.isProxy(value.data))reject('invalidWorldInput','生物群系更新需要具名包中的Buffer。');
      const cursor=createWireCursor(value.data);
      const sections=Array.from({length:count},()=>palette(cursor,64,biomeCount,false));
      cursor.expectEnd();
      return Object.freeze({x,z,biomes:Object.freeze(sections)});
    }));
  }
  /** @param {unknown} params */
  function blockChange(params) {
    const input=readDataRecord(params,['location','type']);
    return Object.freeze([Object.freeze({position:position(input.location),stateId:integer(input.type,0,blockStateCount-1)})]);
  }
  /** @param {unknown} params */
  function sectionChanges(params) {
    const input=readDataRecord(params,['chunkCoordinates','records']),section=readDataRecord(input.chunkCoordinates,['x','z','y']);
    const x=integer(section.x,-2097152,2097151),z=integer(section.z,-2097152,2097151),y=integer(section.y,-128,127);
    return Object.freeze(array(input.records,4096).map(raw=>{
      const value=integer(raw,0,2147483647),local=value%4096,stateId=integer(Math.floor(value/4096),0,blockStateCount-1);
      return Object.freeze({position:Object.freeze({x:x*16+(local>>8),y:y*16+(local&15),z:z*16+((local>>4)&15)}),stateId});
    }));
  }
  /** @param {unknown} params */
  function blockEntity(params) {
    const input=readDataRecord(params,['location','action','nbtData']);
    return Object.freeze({position:position(input.location),typeId:integer(input.action,0,2147483647),nbt:input.nbtData===undefined?null:/** @type {import('../../contracts/nbt-data.js').NbtData} */(input.nbtData)});
  }
  /** @param {unknown} params */
  function unload(params) {
    const input=readDataRecord(params,['chunkZ','chunkX']);
    return Object.freeze({x:integer(input.chunkX,-2097152,2097151),z:integer(input.chunkZ,-2097152,2097151)});
  }
  return Object.freeze({column,updateLight,biomes,blockChange,sectionChanges,blockEntity,unload});
}
