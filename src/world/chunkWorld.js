import { types } from 'node:util';
import { readDataRecord } from '../contracts/data-record.js';
import { snapshotNbtData, nbtDataLimits } from '../contracts/nbt-data.js';
import { resourceLocation } from '../contracts/resource-location.js';
import { WorldStateError } from '../contracts/world-state.js';
import { createWorldBorder } from './worldBorder.js';

/** @typedef {import('../contracts/world-state.js').ChunkWorldOptions} Options */
/** @typedef {import('../contracts/world-state.js').WorldColumnInput} ColumnInput */
/** @typedef {import('../contracts/world-state.js').WorldLightInput} LightInput */
/** @typedef {import('../contracts/world-state.js').WorldBlockEntityInput} BlockEntity */
/** @typedef {import('../contracts/kernel.js').Position} Position */
/** @typedef {{blockRevision:number,lightRevision:number,staleBlockLight:bigint,sections:{blockStates:Uint32Array,biomes:Uint32Array}[],heightmaps:import('../contracts/nbt-data.js').NbtData,entities:Map<string,BlockEntity>,entityBytes:Map<string,number>,unknownEntities:Set<string>,sky:(Uint8Array|null|undefined)[],block:(Uint8Array|null|undefined)[],bytes:number}} Column */

export const chunkWorldLimits=Object.freeze({maxColumns:4096,maxBytes:536870912});
/** @param {string} code @param {string} message @returns {never} */
function reject(code,message){throw new WorldStateError(code,message);}
/** @param {unknown} value @param {number} min @param {number} max @returns {number} */
function integer(value,min,max) {
  if(typeof value!=='number'||!Number.isSafeInteger(value)||value<min||value>max)reject('invalidWorldInput','世界字段超出整数范围。');
  return value;
}
/** @param {Position} input */
function checkedPosition(input) {
  const value=readDataRecord(input,['x','y','z']);
  return Object.freeze({x:integer(value.x,-33554432,33554431),y:integer(value.y,-2048,2047),z:integer(value.z,-33554432,33554431)});
}
/** @param {number} x @param {number} z */
function columnKey(x,z){return x+','+z;}
/** @param {Position} position */
function positionKey(position){return position.x+','+position.y+','+position.z;}
/** @param {unknown} raw @param {number} maximum @returns {unknown[]} */
function dataArray(raw,maximum) {
  if(!Array.isArray(raw)||types.isProxy(raw)||Object.getPrototypeOf(raw)!==Array.prototype||raw.length>maximum)reject('invalidWorldInput','世界输入需要有界连续数组。');
  const keys=Reflect.ownKeys(raw);
  if(keys.length!==raw.length+1||keys[raw.length]!=='length')reject('invalidWorldInput','世界数组不能含空缺或额外字段。');
  return Array.from({length:raw.length},(_,index)=>{
    const value=Object.getOwnPropertyDescriptor(raw,String(index));
    if(!value||!Object.hasOwn(value,'value'))reject('invalidWorldInput','世界数组不能包含访问器。');
    return value.value;
  });
}
/** @param {unknown} raw @param {number} length @param {number} maximum */
function stateArray(raw,length,maximum) {
  if(types.isProxy(raw)||!types.isUint32Array(raw)||Object.getPrototypeOf(raw)!==Uint32Array.prototype||raw.length!==length)reject('invalidWorldInput','区块状态需要固定长度Uint32Array。');
  const copied=new Uint32Array(raw);
  if(copied.some(value=>value>=maximum))reject('unknownWorldRegistryId','区块状态包含当前注册范围外的序号。');
  return copied;
}

/** 实例独占可变区块；读端只返回当前范围内的值快照。 @param {Options} options @returns {import('../contracts/world-state.js').ChunkWorldPort} */
export function createChunkWorld(options) {
  const {clock,isCurrent,validateRead}=options;
  const rawBinding=readDataRecord(options.binding,['sessionRef','epoch','configurationEpoch','dimensionEpoch','worldRevision']);
  if(typeof rawBinding.sessionRef!=='string'||!rawBinding.sessionRef.length)reject('invalidWorldBinding','世界状态需要会话引用。');
  for(const name of ['epoch','configurationEpoch','dimensionEpoch','worldRevision'])integer(rawBinding[name],name==='dimensionEpoch'?0:1,Number.MAX_SAFE_INTEGER);
  const binding=Object.freeze(/** @type {import('../contracts/world-state.js').WorldBinding} */(/** @type {unknown} */(rawBinding)));
  const source=readDataRecord(options.dimension,['sessionEpoch','configurationEpoch','dimensionRef','dimensionTypeRef','dimensionTypeId','minY','worldHeight','logicalHeight']);
  const dimension=Object.freeze(/** @type {import('../contracts/world-state.js').WorldDimension} */(/** @type {unknown} */(source)));
  const minY=integer(dimension.minY,-2032,2031),height=integer(dimension.worldHeight,16,4064);
  if(height%16!==0||minY%16!==0||minY+height>2032||dimension.sessionEpoch!==binding.epoch||dimension.configurationEpoch!==binding.configurationEpoch)reject('invalidWorldGeometry','世界几何与当前连接配置不匹配。');
  resourceLocation(dimension.dimensionRef);resourceLocation(dimension.dimensionTypeRef);
  integer(dimension.dimensionTypeId,0,2147483647);integer(dimension.logicalHeight,0,height);
  const biomeRefs=Object.freeze(dataArray(options.biomeRefs,131072).map(resourceLocation));
  if(!biomeRefs.length||new Set(biomeRefs).size!==biomeRefs.length)reject('invalidWorldBiomes','世界需要当前配置的非空生物群系注册目录。');
  const blockStateCount=integer(options.blockStateCount,1,2147483647),blockRules=options.blockRules;
  if(blockRules&&(blockRules.gameVersion!=='1.21.1'||blockRules.protocolVersion!==767||blockRules.stateCount!==blockStateCount||typeof blockRules.stateById!=='function'))reject('invalidBlockRules','世界方块规则与固定版本和状态目录不匹配。');
  if(!clock||typeof clock.nowMonoMs!=='function'||typeof isCurrent!=='function'||typeof validateRead!=='function')reject('invalidWorldBinding','世界状态需要时钟和范围验证端口。');
  const maxColumns=integer(options.maxColumns??chunkWorldLimits.maxColumns,1,chunkWorldLimits.maxColumns);
  const maxBytes=integer(options.maxBytes??chunkWorldLimits.maxBytes,1,chunkWorldLimits.maxBytes);
  const sectionCount=height/16;
  /** @type {Map<string,Column>} */const columns=new Map();
  /** @type {Map<string,{states:Uint32Array,biomes:Uint32Array,sky:Uint8Array|null|undefined,block:Uint8Array|null|undefined,revision:number}>} */const capturedSections=new Map();
  /** @type {WeakMap<Uint32Array,number>} */const biomeRevisions=new WeakMap();
  let revision=0,lastSequence=0,storedBytes=0,disposed=false,lastTime=-1;
  const border=createWorldBorder({clock,isCurrent:current});
  function current(){return !disposed&&isCurrent(binding)===true&&!disposed;}
  function requireCurrent(){if(!current())reject('staleWorld','当前世界状态已失效。');}
  function time() {
    const value=clock.nowMonoMs();
    if(!Number.isFinite(value)||value<lastTime||value<0)reject('invalidWorldClock','世界采样时钟不能倒退。');
    lastTime=value;return value;
  }
  /** @param {number} sequence */
  function begin(sequence){requireCurrent();integer(sequence,1,Number.MAX_SAFE_INTEGER);if(sequence<=lastSequence)reject('staleWorldInput','世界输入线序必须严格递增。');}
  /** @param {number} sequence @param {null|'unloaded'} [reason] */
  function finish(sequence,reason=null){requireCurrent();lastSequence=sequence;revision++;return Object.freeze({sequence,accepted:reason===null,reason,revision});}
  /** @param {Position} position */
  function inside(position){return position.y>=minY&&position.y<minY+height;}
  /** @param {Position} position */
  function indexes(position) {
    const x=position.x-Math.floor(position.x/16)*16,z=position.z-Math.floor(position.z/16)*16,y=(position.y-minY)%16;
    return {section:Math.floor((position.y-minY)/16),block:y*256+z*16+x,biome:Math.floor(y/4)*16+Math.floor(z/4)*4+Math.floor(x/4)};
  }
  function nbtBudget(){return {nodes:nbtDataLimits.maxNodes,textBytes:nbtDataLimits.maxTextBytes,bytes:0};}
  /** @param {unknown} raw @param {ReturnType<typeof nbtBudget>} budget */
  function nbt(raw,budget) {
    const copied=snapshotNbtData(/** @type {import('../contracts/nbt-data.js').NbtData} */(raw),{rootTypes:['compound'],maxNodes:budget.nodes,maxTextBytes:budget.textBytes});
    budget.nodes-=copied.usage.nodes;budget.textBytes-=copied.usage.textBytes;budget.bytes+=copied.usage.nodes*32+copied.usage.textBytes;
    return copied.value;
  }
  /** @param {unknown} raw @param {ReturnType<typeof nbtBudget>} budget */
  function entity(raw,budget) {
    const input=readDataRecord(raw,['position','typeId','nbt']),position=checkedPosition(/** @type {Position} */(input.position));
    if(!inside(position))reject('outOfBoundsWorldInput','方块实体超出当前维度高度。');
    return Object.freeze({position,typeId:integer(input.typeId,0,2147483647),nbt:input.nbt===null?null:nbt(input.nbt,budget)});
  }
  /** @param {unknown} raw */
  function light(raw) {
    const input=readDataRecord(raw,['sky','block']);
    /** @param {unknown} values */
    function sections(values) {
      const seen=new Set();
      return dataArray(values,sectionCount+2).map(raw=>{
        const value=readDataRecord(raw,['sectionIndex','data']),sectionIndex=integer(value.sectionIndex,0,sectionCount+1);
        if(seen.has(sectionIndex))reject('invalidLightData','光照更新包含重复区段。');
        seen.add(sectionIndex);
        if(value.data===null)return {sectionIndex,data:null};
        if(types.isProxy(value.data)||!types.isUint8Array(value.data)||Object.getPrototypeOf(value.data)!==Uint8Array.prototype||value.data.length!==2048)reject('invalidLightData','光照更新需要2048字节Uint8Array。');
        return {sectionIndex,data:new Uint8Array(value.data)};
      });
    }
    return {sky:sections(input.sky),block:sections(input.block)};
  }
  /** @param {Column} column @param {ReturnType<typeof light>} update */
  function applyLight(column,update) {
    for(const key of /** @type {const} */(['sky','block']))for(const item of update[key]) {
      const previous=column[key][item.sectionIndex],next=item.data;
      if(key==='block'&&column.staleBlockLight){
        const bit=1n<<BigInt(item.sectionIndex);
        if(column.staleBlockLight&bit){
          column.staleBlockLight&=~bit;
          column.lightRevision=revision+1;
        }
      }
      if(previous!==next&&(!previous||!next||previous.length!==next.length||previous.some((value,index)=>value!==next[index])))
        column.lightRevision=revision+1;
      column.bytes-=previous?.byteLength??0;
      column[key][item.sectionIndex]=item.data;column.bytes+=item.data?.byteLength??0;
    }
  }
  /** @param {number} replacement @param {number} previous */
  function budget(replacement,previous) {
    if(storedBytes-previous+replacement>maxBytes)reject('worldStorageLimit','世界区块存储超过已配置容量。');
  }
  /** @param {number} x @param {number} z */
  function coordinates(x,z){integer(x,-2097152,2097151);integer(z,-2097152,2097151);}
  // 光源或遮挡变化不保证同批收到新区段光照。保留上次原始值，分析时只用再次确认过的区段。
  // 方块光最大 15，每格至少衰减 1。范围取整至区段，不读取相邻区段的隐藏方块。
  /** @param {Map<string,bigint>} stale @param {Position} low */
  function invalidateLight(stale,low){
    const first=Math.max(0,Math.floor((low.y-minY-14)/16))+1;
    const last=Math.min(sectionCount-1,Math.floor((low.y-minY+14)/16))+1;
    const mask=(1n<<BigInt(last+1))-(1n<<BigInt(first));
    for(let i=Math.floor((low.x-14)/16);i<=Math.floor((low.x+14)/16);i++)
      for(let j=Math.floor((low.z-14)/16);j<=Math.floor((low.z+14)/16);j++){
        const key=columnKey(i,j);
        if(columns.has(key))stale.set(key,(stale.get(key)??0n)|mask);
      }
  }
  /** @param {Map<string,bigint>} stale */
  function applyInvalidations(stale){
    for(const [key,bits] of stale){
      const column=columns.get(key);
      if(!column||!(bits&~column.staleBlockLight))continue;
      column.staleBlockLight|=bits;
      column.lightRevision=revision+1;
    }
  }
  /** 已知列被整体替换时，只按实际改变的格子界定相邻区段。新列随包携带的光照仍有效。
   * @param {number} x @param {number} z @param {Column} previous @param {Column} next */
  function adjacentLight(x,z,previous,next){
    /** @type {Map<string,bigint>} */const stale=new Map();
    // 每轴 0–1、2–13、14–15 三段各自覆盖相同的邻区段。逐点合并，不能用分散改动的外接长方体。
    /** @param {number} offset */
    const band=offset=>offset<2?0:offset<14?1:2;
    for(let n=0;n<sectionCount;n++){
      const before=previous.sections[n].blockStates,after=next.sections[n].blockStates;
      let covered=0;
      for(let i=0;i<after.length;i++){
        if(before[i]===after[i])continue;
        const u=i&15,v=i>>8,w=(i>>4)&15;
        const bit=1<<(band(u)+3*band(v)+9*band(w));
        if(covered&bit)continue;
        invalidateLight(stale,{x:x*16+u,y:minY+n*16+v,z:z*16+w});
        covered|=bit;
      }
    }
    stale.delete(columnKey(x,z));
    applyInvalidations(stale);
  }
  /** @param {ColumnInput} raw @param {number} sequence */
  function replaceColumn(raw,sequence) {
    begin(sequence);const input=readDataRecord(raw,['x','z','sections','heightmaps','blockEntities','light']);
    const x=integer(input.x,-2097152,2097151),z=integer(input.z,-2097152,2097151),key=columnKey(x,z),previous=columns.get(key);
    if(!previous&&columns.size===maxColumns)reject('worldStorageLimit','世界区块数量超过已配置容量。');
    const sections=dataArray(input.sections,sectionCount);
    if(sections.length!==sectionCount)reject('invalidWorldGeometry','区块区段数量与维度高度不匹配。');
    const copied=sections.map(raw=>{
      const value=readDataRecord(raw,['nonAirBlockCount','blockStates','biomes']);
      integer(value.nonAirBlockCount,0,4096);
      return {blockStates:stateArray(value.blockStates,4096,blockStateCount),biomes:stateArray(value.biomes,64,biomeRefs.length)};
    });
    const usage=nbtBudget(),heightmaps=nbt(input.heightmaps,usage);
    /** @type {Map<string,BlockEntity>} */const entities=new Map();
    /** @type {Map<string,number>} */const entityBytes=new Map();
    for(const raw of dataArray(input.blockEntities,262144)) {
      const priorBytes=usage.bytes,value=entity(raw,usage),entityKey=positionKey(value.position);
      if(Math.floor(value.position.x/16)!==x||Math.floor(value.position.z/16)!==z||entities.has(entityKey))reject('invalidWorldBlockEntity','方块实体位置不属于本区块或重复。');
      entities.set(entityKey,value);entityBytes.set(entityKey,usage.bytes-priorBytes+64);
    }
    const lights=light(input.light);
    const bytes=copied.reduce((n,section)=>n+section.blockStates.byteLength+section.biomes.byteLength,usage.bytes+entities.size*64);
    /** @type {Column} */const candidate={blockRevision:revision+1,lightRevision:revision+1,staleBlockLight:0n,sections:copied,heightmaps,entities,entityBytes,unknownEntities:new Set(),sky:Array(sectionCount+2),block:Array(sectionCount+2),bytes};
    applyLight(candidate,lights);budget(candidate.bytes,previous?.bytes??0);requireCurrent();
    if(previous)adjacentLight(x,z,previous,candidate);
    columns.set(key,candidate);storedBytes+=candidate.bytes-(previous?.bytes??0);return finish(sequence);
  }
  /** @param {number} x @param {number} z @param {LightInput} raw @param {number} sequence */
  function updateLight(x,z,raw,sequence) {
    begin(sequence);coordinates(x,z);const update=light(raw),column=columns.get(columnKey(x,z));
    if(!column)return finish(sequence,'unloaded');
    const candidate={...column,sky:column.sky.slice(),block:column.block.slice()};
    applyLight(candidate,update);budget(candidate.bytes,column.bytes);requireCurrent();
    columns.set(columnKey(x,z),candidate);storedBytes+=candidate.bytes-column.bytes;return finish(sequence);
  }
  /** @param {readonly import('../contracts/world-state.js').WorldBiomeColumnInput[]} raw @param {number} sequence */
  function updateBiomes(raw,sequence) {
    begin(sequence);
    const updates=dataArray(raw,chunkWorldLimits.maxColumns).map(raw=>{
      const input=readDataRecord(raw,['x','z','biomes']);
      const x=integer(input.x,-2097152,2097151),z=integer(input.z,-2097152,2097151),sections=dataArray(input.biomes,sectionCount);
      if(sections.length!==sectionCount)reject('invalidWorldGeometry','生物群系区段数量与维度高度不匹配。');
      return {x,z,biomes:sections.map(section=>stateArray(section,64,biomeRefs.length))};
    });
    /** @type {Map<string,Column>} */const replacements=new Map();
    let appliedCount=0,unloadedCount=0;
    for(const update of updates){
      const key=columnKey(update.x,update.z),column=columns.get(key);
      if(!column){unloadedCount++;continue;}
      replacements.set(key,{...column,sections:column.sections.map((section,index)=>({...section,biomes:update.biomes[index]}))});
      appliedCount++;
    }
    requireCurrent();
    for(const [key,column] of replacements)columns.set(key,column);
    return Object.freeze({...finish(sequence,unloadedCount?'unloaded':null),appliedCount,unloadedCount});
  }
  /** @param {readonly import('../contracts/world-state.js').WorldBlockChange[]} raw @param {number} sequence
   * @param {import('../contracts/world-state.js').WorldBlockChangeObserver} [onChangedBlocks] */
  function changeBlocks(raw,sequence,onChangedBlocks) {
    begin(sequence);
    const changes=dataArray(raw,4096).map(raw=>{
      const value=readDataRecord(raw,['position','stateId']),position=checkedPosition(/** @type {Position} */(value.position));
      if(!inside(position))reject('outOfBoundsWorldInput','方块变化超出当前维度高度。');
      return {position,stateId:integer(value.stateId,0,blockStateCount-1)};
    });
    let appliedCount=0,unloadedCount=0;
    /** @type {Map<string,Column>} */const replacements=new Map();
    /** @type {Map<string,Set<number>>} */const copiedSections=new Map();
    /** @type {Map<string,import('../contracts/world-state.js').WorldBlockChange>|null} */
    const changed=onChangedBlocks?new Map():null;
    /** @type {Map<string,bigint>} */const stale=new Map();
    for(const {position,stateId} of changes) {
      const key=columnKey(Math.floor(position.x/16),Math.floor(position.z/16)),original=columns.get(key);
      if(!original){invalidateLight(stale,position);unloadedCount++;continue;}
      appliedCount++;
      let candidate=replacements.get(key);
      if(!candidate){candidate={...original,sections:original.sections.slice(),entities:new Map(original.entities),entityBytes:new Map(original.entityBytes),unknownEntities:new Set(original.unknownEntities)};replacements.set(key,candidate);copiedSections.set(key,new Set());}
      const index=indexes(position),cloned=copiedSections.get(key);
      if(!cloned?.has(index.section)){candidate.sections[index.section]={...candidate.sections[index.section],blockStates:candidate.sections[index.section].blockStates.slice()};cloned?.add(index.section);}
      const states=candidate.sections[index.section].blockStates;
      if(states[index.block]!==stateId){
        candidate.blockRevision=revision+1;
        invalidateLight(stale,position);
        const entityKey=positionKey(position);candidate.bytes-=candidate.entityBytes.get(entityKey)??0;
        candidate.entities.delete(entityKey);candidate.entityBytes.delete(entityKey);
        if(!candidate.unknownEntities.has(entityKey)){candidate.unknownEntities.add(entityKey);candidate.bytes+=64;}
        // 同一位置的中间变化仍撤销旧方块实体，通知只比较本批初值和终值。
        if(changed){
          if(original.sections[index.section].blockStates[index.block]===stateId)changed.delete(entityKey);
          else changed.set(entityKey,Object.freeze({position,stateId}));
        }
      }
      states[index.block]=stateId;
    }
    let difference=0;
    for(const [key,candidate] of replacements)difference+=candidate.bytes-(columns.get(key)?.bytes??0);
    budget(difference,0);requireCurrent();
    for(const [key,candidate] of replacements)columns.set(key,candidate);
    applyInvalidations(stale);
    storedBytes+=difference;
    const receipt=Object.freeze({...finish(sequence,unloadedCount?'unloaded':null),appliedCount,unloadedCount});
    if(changed?.size)onChangedBlocks?.(Object.freeze([...changed.values()]));
    return receipt;
  }
  /** @param {BlockEntity} raw @param {number} sequence */
  function updateBlockEntity(raw,sequence) {
    begin(sequence);const usage=nbtBudget(),value=entity(raw,usage),position=value.position;
    const column=columns.get(columnKey(Math.floor(position.x/16),Math.floor(position.z/16)));
    if(!column)return finish(sequence,'unloaded');
    if(value.nbt!==null) {
      // 可空更新不清除原载荷；新载荷保留原输入，类型专属归约另行消费。
      const key=positionKey(position),bytes=usage.bytes+64,prior=(column.entityBytes.get(key)??0)+(column.unknownEntities.has(key)?64:0);
      budget(column.bytes+bytes-prior,column.bytes);requireCurrent();
      column.entities.set(key,value);column.entityBytes.set(key,bytes);column.unknownEntities.delete(key);
      column.bytes+=bytes-prior;storedBytes+=bytes-prior;
    }
    return finish(sequence);
  }
  /** @param {number} x @param {number} z @param {number} sequence */
  function unloadColumn(x,z,sequence) {
    begin(sequence);coordinates(x,z);const key=columnKey(x,z),column=columns.get(key);
    if(column){columns.delete(key);storedBytes-=column.bytes;}
    return finish(sequence);
  }
  /** @param {Position} raw @param {import('../contracts/kernel.js').WorldReadContext} context @returns {import('../contracts/kernel.js').Observation<import('../contracts/world-state.js').WorldBlockValue,unknown>} */
  function readBlock(raw,context) {
    const position=checkedPosition(raw);let sampledMonoMs=time();const captured=revision;
    /** @param {import('../contracts/world-state.js').WorldBlockValue|null} value @param {import('../contracts/kernel.js').ObservationReason} reason @param {unknown} [coverage] */
    function result(value,reason,coverage=null){return Object.freeze({value,reason,coverage,stateRevision:revision,sampledMonoMs,epoch:binding.epoch,dimensionEpoch:binding.dimensionEpoch});}
    if(!current()||!context||context.sessionRef!==binding.sessionRef||context.epoch!==binding.epoch||context.dimensionEpoch!==binding.dimensionEpoch
      ||context.clock!==clock||!(context.signal instanceof AbortSignal)||context.signal.aborted||sampledMonoMs>=context.deadlineMonoMs||validateRead(context)!==true||context.signal.aborted||!current()||time()>=context.deadlineMonoMs)return result(null,'stale');
    sampledMonoMs=time();
    if(!inside(position))return result(null,'outOfBounds');
    const column=columns.get(columnKey(Math.floor(position.x/16),Math.floor(position.z/16)));
    if(!column)return result(null,'unloaded');
    const index=indexes(position),section=column.sections[index.section],biomeId=section.biomes[index.biome],key=positionKey(position);
    /** @param {(Uint8Array|null|undefined)[]} light */
    function level(light) {
      const data=light[index.section+1];
      if(data===undefined)return null;
      if(data===null)return 0;
      return (data[index.block>>1]>>((index.block&1)*4))&15;
    }
    const stateId=section.blockStates[index.block],rule=blockRules?.stateById(stateId)??null;
    if(!current()||context.signal.aborted||time()>=context.deadlineMonoMs||validateRead(context)!==true||!current()||context.signal.aborted||time()>=context.deadlineMonoMs||revision!==captured)return result(null,'stale');
    const value=Object.freeze({position,stateId,rule,biomeId,biomeRef:biomeRefs[biomeId],
      ...(column.staleBlockLight&&(column.staleBlockLight&(1n<<BigInt(index.section+1)))?
        {blockLightStale:/** @type {const} */(true)}:{}),
      skyLight:level(column.sky),blockLight:level(column.block),blockEntityInput:column.entities.get(key)??null,blockEntityInputCoverage:/** @type {'received'|'notListed'|'invalidated'} */(column.unknownEntities.has(key)?'invalidated':column.entities.has(key)?'received':'notListed')});
    return result(value,null,Object.freeze({dimensionRef:dimension.dimensionRef,blockRulesKnown:rule!==null,skyLightKnown:value.skyLight!==null,blockLightKnown:value.blockLight!==null}));
  }
  /** @param {import('../contracts/kernel.js').WorldReadContext} context @returns {import('../contracts/kernel.js').Observation<import('../contracts/world-state.js').WorldDimension,unknown>} */
  function readDimension(context) {
    const sampledMonoMs=time(),captured=revision;
    const valid=current()&&!!context&&context.sessionRef===binding.sessionRef&&context.epoch===binding.epoch&&context.dimensionEpoch===binding.dimensionEpoch
      &&context.clock===clock&&context.signal instanceof AbortSignal&&!context.signal.aborted&&sampledMonoMs<context.deadlineMonoMs&&validateRead(context)===true
      &&current()&&!context.signal.aborted&&time()<context.deadlineMonoMs&&revision===captured;
    return Object.freeze({value:valid?dimension:null,reason:valid?null:'stale',coverage:valid?Object.freeze({dimensionRef:dimension.dimensionRef,binding}):null,
      stateRevision:revision,sampledMonoMs,epoch:binding.epoch,dimensionEpoch:binding.dimensionEpoch});
  }
  /** @param {import('../contracts/world-border.js').WorldBorderChange} input @param {number} sequence */
  function applyBorder(input,sequence){begin(sequence);border.apply(input);return finish(sequence);}
  function tickBorder(){requireCurrent();const changed=border.tick();if(changed)revision++;return changed;}
  /** @param {import('../contracts/kernel.js').WorldReadContext} context @returns {import('../contracts/kernel.js').Observation<import('../contracts/world-border.js').WorldBorderSnapshot,unknown>} */
  function readBorder(context) {
    const before=readDimension(context);if(!before.value)return Object.freeze({...before,value:null});
    const value=border.snapshot(),after=readDimension(context);
    if(!after.value||after.stateRevision!==before.stateRevision)return Object.freeze({...after,value:null,reason:'stale'});
    return Object.freeze({...after,value,reason:value?null:'uninitialized'});
  }
  function snapshot(){requireCurrent();const captured=revision,sampledBorder=border.snapshot();requireCurrent();if(revision!==captured)reject('staleWorld','世界快照读取期间状态已改变。');return Object.freeze({binding,dimension,revision,columnCount:columns.size,storedBytes,border:sampledBorder,disposed});}
  /** 有界只读捕获保留区段的同一修订；数组在单页读取时复制，世界更新不会改变已捕获页。
   * @param {Position} center @param {number} maxSections @returns {import('../contracts/world-state.js').WorldSectionCapture} */
  function captureSections(center,maxSections) {
    requireCurrent();integer(maxSections,1,512);
    const origin=/** @type {Position} */(/** @type {unknown} */(readDataRecord(center,['x','y','z'])));
    if(Object.values(origin).some(value=>typeof value!=='number'||!Number.isFinite(value)))reject('invalidViewCenter','区段读取中心必须是有限坐标。');
    const cx=Math.floor(origin.x/16),cy=Math.floor(origin.y/16),cz=Math.floor(origin.z/16);
    const ordered=[...columns].map(([key,column])=>{
      const [x,z]=key.split(',').map(Number);return {x,z,column,distance:(x-cx)**2+(z-cz)**2};
    }).sort((a,b)=>a.distance-b.distance||a.x-b.x||a.z-b.z).slice(0,Math.ceil(maxSections/sectionCount));
    const candidates=ordered.flatMap(({x,z,column})=>column.sections.map((section,index)=>({x,y:minY/16+index,z,
      states:section.blockStates,biomes:section.biomes,sky:column.sky[index+1],block:column.block[index+1],distance:(x-cx)**2+(z-cz)**2+(minY/16+index-cy)**2})));
    candidates.sort((a,b)=>a.distance-b.distance||a.x-b.x||a.y-b.y||a.z-b.z);
    const selected=candidates.slice(0,maxSections),keys=new Set();
    const sections=selected.map(section=>{
      const key=section.x+','+section.y+','+section.z;keys.add(key);
      let prior=capturedSections.get(key);
      if(!prior||prior.states!==section.states||prior.biomes!==section.biomes||prior.sky!==section.sky||prior.block!==section.block){
        prior={states:section.states,biomes:section.biomes,sky:section.sky,block:section.block,revision};capturedSections.set(key,prior);
      }
      return Object.freeze({x:section.x,y:section.y,z:section.z,revision:prior.revision});
    });
    for(const key of capturedSections.keys())if(!keys.has(key))capturedSections.delete(key);
    const capturedRevision=revision;
    /** @type {Map<string,{x:number,y:number,z:number,revision:number,ids:Uint32Array}>} */const biomeSections=new Map();
    /** @param {number} x @param {number} y @param {number} z */
    function addBiome(x,y,z){
      const key=x+','+y+','+z;
      if(biomeSections.has(key)||biomeSections.size>=4096)return;
      const ids=columns.get(columnKey(x,z))?.sections[y-minY/16]?.biomes;
      if(!ids)return;
      let version=biomeRevisions.get(ids);
      if(version===undefined){version=revision;biomeRevisions.set(ids,version);}
      biomeSections.set(key,{x,y,z,revision:version,ids});
    }
    for(const section of selected)addBiome(section.x,section.y,section.z);
    for(const section of selected)for(let x=-1;x<=1;x++)for(let y=-1;y<=1;y++)for(let z=-1;z<=1;z++){
      addBiome(section.x+x,section.y+y,section.z+z);
    }
    const biomeSources=[...biomeSections.values()];
    const biomes=Object.freeze({revision:capturedRevision,sections:Object.freeze(biomeSources.map(({x,y,z,revision})=>Object.freeze({x,y,z,revision}))),
      read(/** @type {number} */ index){
        requireCurrent();integer(index,0,biomeSources.length-1);
        const {x,y,z,revision,ids}=biomeSources[index];
        return Object.freeze({x,y,z,revision,biomeIds:Object.freeze(Array.from(ids))});
      }});
    return Object.freeze({revision:capturedRevision,sections:Object.freeze(sections),biomes,read(index){
      requireCurrent();integer(index,0,selected.length-1);
      const source=selected[index];
      /** @param {Uint8Array|null|undefined} value */
      const light=value=>value===undefined?null:Object.freeze(value===null?Array(2048).fill(0):Array.from(value));
      return Object.freeze({...sections[index],blockStates:Object.freeze(Array.from(source.states)),biomeIds:Object.freeze(Array.from(source.biomes)),skyLight:light(source.sky),blockLight:light(source.block)});
    }});
  }
  function dispose(){if(!disposed){disposed=true;border.dispose();columns.clear();capturedSections.clear();storedBytes=0;revision++;}return true;}
  return Object.freeze({binding,replaceColumn,updateLight,updateBiomes,changeBlocks,updateBlockEntity,unloadColumn,applyBorder,tickBorder,captureSections,readPort:Object.freeze({readBlock,readDimension,readBorder,
    blockColumnRevision:/** @param {number} x @param {number} z @param {boolean} [light] */(x,z,light=false)=>{
      requireCurrent();coordinates(x,z);
      const column=columns.get(columnKey(x,z));
      return !column?null:light?Math.max(column.blockRevision,column.lightRevision):column.blockRevision;
    },
    hasColumn:/** @param {number} x @param {number} z */(x,z)=>{requireCurrent();coordinates(x,z);return columns.has(columnKey(x,z));}}),snapshot,dispose});
}
