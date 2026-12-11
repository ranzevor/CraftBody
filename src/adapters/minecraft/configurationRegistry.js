import { Buffer } from 'node:buffer';
import { types } from 'node:util';
import { resourceLocation, ResourceLocationError } from '../../contracts/resource-location.js';
import { snapshotRegistryNbt, RegistryDataError } from './registryNbt.js';

/** @typedef {import('./protocolLifecycle.js').PacketStamp} PacketStamp */
/** @typedef {import('./registryNbt.js').RegistryNbt} RegistryNbt */
/** @typedef {{key:string,value:RegistryNbt}} RegistryEntry */
/** @typedef {{id:string,entries:readonly RegistryEntry[]}} RegistryTable */
/** @typedef {{sessionEpoch:number,configurationEpoch:number,sourceConfigurationEpoch:number,source:'received'|'previousConfiguration',stateRevision:number,tables:readonly RegistryTable[],coverage:{allTablesReceived:boolean,missingRegistryIds:readonly string[]}}} RegistrySnapshot */
/** @typedef {{chunks:(readonly RegistryEntry[])[],keys:Set<string>,count:number}} CollectedTable */

export const synchronizedRegistryIds = Object.freeze([
  'minecraft:worldgen/biome','minecraft:chat_type','minecraft:trim_pattern','minecraft:trim_material',
  'minecraft:wolf_variant','minecraft:painting_variant','minecraft:dimension_type','minecraft:damage_type',
  'minecraft:banner_pattern','minecraft:enchantment','minecraft:jukebox_song',
]);
export const configurationRegistryLimits = Object.freeze({ maxEntries:131072, maxNodes:1048576, maxTextBytes:16777216 });
const requiredNonEmpty = Object.freeze(['minecraft:wolf_variant','minecraft:painting_variant']);

/** @param {string} code @param {string} message @returns {never} */
function reject(code,message) { throw new RegistryDataError(code,message); }
/** @param {unknown} source @param {string[]} required @param {boolean} [exact] */
function fields(source,required,exact=true) {
  if(!source||typeof source!=='object'||types.isProxy(source)||Array.isArray(source)||![Object.prototype,null].includes(Object.getPrototypeOf(source)))reject('invalidRegistryData','注册端口需要明确的数据字段。');
  const keys=Reflect.ownKeys(source);
  if(keys.some(key=>typeof key!=='string')||exact&&(keys.length!==required.length||keys.some(key=>!required.includes(/** @type {string} */(key)))))reject('invalidRegistryData','注册端口字段不匹配。');
  /** @type {Record<string,any>} */const result={};
  for(const key of required) {
    const descriptor=Object.getOwnPropertyDescriptor(source,key);
    if(!descriptor||!Object.hasOwn(descriptor,'value'))reject('invalidRegistryData','注册端口缺少必要数据字段或包含访问器。');
    Object.defineProperty(result,key,{value:descriptor.value,enumerable:true});
  }
  return result;
}
/** @param {any} source */
function elements(source) {
  if(types.isProxy(source)||!Array.isArray(source)||Object.getPrototypeOf(source)!==Array.prototype||source.length>configurationRegistryLimits.maxEntries)reject('invalidRegistryData','注册条目必须为有界连续数组。');
  const keys=Reflect.ownKeys(source);
  if(keys.length!==source.length+1||keys[source.length]!=='length'||keys.some((key,index)=>index<source.length&&key!==String(index)))reject('invalidRegistryData','注册数组不能含空缺或额外字段。');
  for(let index=0;index<source.length;index++) {
    const descriptor=Object.getOwnPropertyDescriptor(source,String(index));
    if(!descriptor||!Object.hasOwn(descriptor,'value'))reject('invalidRegistryData','注册数组不能包含访问器。');
  }
  return /** @type {any[]} */(source);
}
/** @param {unknown} value */
export function registryResourceLocation(value) {
  try{return resourceLocation(value);}
  catch(error) {
    if(error instanceof ResourceLocationError)reject('invalidResourceLocation',error.message);
    throw error;
  }
}

/** @param {RegistryNbt|undefined} tag */
function codecInt(tag) {
  if(!tag||!['byte','short','int','long','float','double'].includes(tag.type))reject('invalidDimensionGeometry','维度几何需要数值NBT字段。');
  if(tag.type==='long')return Number(BigInt.asIntN(32,tag.value));
  const number=tag.type==='float'?Math.fround(tag.value):tag.value;
  // Codec.INT使用Number.intValue；长整数取低32位，浮点按Java转换截断并饱和。
  return Number.isNaN(number)?0:(Math.max(-2147483648,Math.min(2147483647,Math.trunc(number)))||0);
}
/** @param {RegistryNbt} value */
function dimensionGeometry(value) {
  if(value.type!=='compound')reject('invalidDimensionGeometry','维度几何需要compound NBT。');
  const minY=codecInt(Object.hasOwn(value.value,'min_y')?value.value.min_y:undefined);
  const worldHeight=codecInt(Object.hasOwn(value.value,'height')?value.value.height:undefined);
  const logicalHeight=codecInt(Object.hasOwn(value.value,'logical_height')?value.value.logical_height:undefined);
  if(minY< -2032||minY>2031||worldHeight<16||worldHeight>4064||logicalHeight<0||logicalHeight>4064||minY%16!==0||worldHeight%16!==0||minY+worldHeight>2032||logicalHeight>worldHeight)reject('invalidDimensionGeometry','维度几何超出1.21.1范围、未对齐或高度关系无效。');
  return Object.freeze({minY,worldHeight,logicalHeight});
}

/**
 * 每连接一个实例；仅接收同连接严格包体和生命周期签发的当前stamp。
 * 结构基线不代表所有注册codec/引用已验证，也不发布游戏ready。
 * @param {{sessionEpoch:number,signal:AbortSignal,isCurrent:()=>boolean}} options
 */
export function createConfigurationRegistry({sessionEpoch,signal,isCurrent}) {
  if(!Number.isSafeInteger(sessionEpoch)||sessionEpoch<1||!(signal instanceof AbortSignal)||typeof isCurrent!=='function')throw new TypeError('动态注册状态需要连接代次与资格端口。');
  let configurationEpoch=0;let revision=0;let received=false;let disposed=false;
  let nodeCount=0;let textBytes=0;let entryCount=0;
  /** @type {Map<string,CollectedTable>} */const collected=new Map();
  /** @type {RegistrySnapshot|null} */let baseline=null;
  /** @type {RegistrySnapshot|null} */let published=null;
  /** @type {RegistryDataError|null} */let failure=null;
  /** @param {()=>unknown} check */
  function accepted(check) {
    const result=check();
    if(result&&typeof /** @type {any} */(result).then==='function'){void Promise.resolve(result).catch(()=>{});return false;}
    return result===true;
  }
  function current() {
    const captured=revision;
    if(disposed||signal.aborted||!accepted(isCurrent)||disposed||signal.aborted||revision!==captured)reject('staleRegistry','当前连接的注册状态已失效。');
  }
  /** @param {PacketStamp} stamp @param {'configuration'|'play'} [state] */
  function requireStamp(stamp,state) {
    current();const captured=revision;
    const checked=fields(stamp,['configurationEpoch','incomingState','isCurrent'],false);
    if(configurationEpoch<1||checked.configurationEpoch!==configurationEpoch||!['configuration','play'].includes(checked.incomingState)||state&&checked.incomingState!==state||typeof checked.isCurrent!=='function'||!accepted(checked.isCurrent))reject('staleRegistry','注册包不属于当前配置代次与协议阶段。');
    current();
    if(revision!==captured||checked.configurationEpoch!==configurationEpoch)reject('staleRegistry','注册包处理期间配置资格发生变化。');
  }
  /** @param {{configurationEpoch:number,initial:boolean}} event */
  function beginConfiguration(event) {
    current();const next=fields(event,['configurationEpoch','initial']);
    if(!Number.isSafeInteger(next.configurationEpoch)||next.configurationEpoch!==configurationEpoch+1||next.initial!==(configurationEpoch===0))reject('invalidConfigurationEpoch','配置代次必须连续递增并正确标记首次配置。');
    configurationEpoch=next.configurationEpoch;revision++;published=null;collected.clear();
    received=false;nodeCount=0;textBytes=0;entryCount=0;failure=null;
    return /** @type {const} */(true);
  }
  /** @param {unknown} data @param {PacketStamp} stamp */
  function appendRegistry(data,stamp) {
    requireStamp(stamp,'configuration');
    if(published)reject('registryFinalized','本次配置注册表已经封存。');
    const captured=revision;const packet=fields(data,['id','entries']);
    const id=registryResourceLocation(packet.id);
    if(!synchronizedRegistryIds.includes(id))reject('unsupportedRegistry','注册表不属于1.21.1同步注册范围。');
    const incoming=elements(packet.entries);
    if(entryCount+incoming.length>configurationRegistryLimits.maxEntries)reject('registryEntryLimit','配置注册条目总数超过上限。');
    const previous=collected.get(id);const newKeys=new Set();
    /** @type {RegistryEntry[]} */const batch=[];
    let addedNodes=0;let addedTextBytes=previous?0:Buffer.byteLength(id,'utf8');
    for(const raw of incoming) {
      const entry=fields(raw,['key','value']);const key=registryResourceLocation(entry.key);
      if(previous?.keys.has(key)||newKeys.has(key))reject('duplicateRegistryEntry','同一注册表包含重复条目资源位置。');
      if(entry.value===undefined||entry.value===null)reject('missingRegistryValue','空known packs选择无法解释省略的注册NBT。');
      const snapshot=snapshotRegistryNbt(entry.value);
      if(id==='minecraft:dimension_type')dimensionGeometry(snapshot.value);
      addedNodes+=snapshot.usage.nodes;addedTextBytes+=snapshot.usage.textBytes+Buffer.byteLength(key,'utf8');
      if(nodeCount+addedNodes>configurationRegistryLimits.maxNodes||textBytes+addedTextBytes>configurationRegistryLimits.maxTextBytes)reject('registryBudgetExceeded','配置注册数据超过总节点或文本预算。');
      newKeys.add(key);batch.push(Object.freeze({key,value:snapshot.value}));
    }
    if(textBytes+addedTextBytes>configurationRegistryLimits.maxTextBytes)reject('registryBudgetExceeded','配置注册数据超过总文本预算。');
    requireStamp(stamp,'configuration');
    if(captured!==revision)reject('staleRegistry','注册复制期间配置资格发生变化。');
    const table=previous??{chunks:[],keys:new Set(),count:0};
    if(batch.length)table.chunks.push(Object.freeze(batch));
    for(const key of newKeys)table.keys.add(key);
    table.count+=batch.length;collected.set(id,table);
    nodeCount+=addedNodes;textBytes+=addedTextBytes;entryCount+=batch.length;received=true;revision++;
    return Object.freeze({accepted:true,stateRevision:revision,entryCount});
  }
  /** @param {unknown} data @param {PacketStamp} stamp */
  function acceptRegistry(data,stamp) {
    requireStamp(stamp,'configuration');
    if(published)reject('registryFinalized','本次配置注册表已经封存。');
    if(failure)throw failure;
    const capturedEpoch=configurationEpoch;const capturedRevision=revision;
    try{return appendRegistry(data,stamp);}
    catch(error) {
      // 归约失败不能再作为无新数据继承旧表，也不能污染回调已建立的新配置。
      if(!disposed&&!published&&configurationEpoch===capturedEpoch&&revision===capturedRevision) {
        const known=!types.isProxy(error)&&error instanceof RegistryDataError;
        const code=known?Object.getOwnPropertyDescriptor(error,'code')?.value:undefined;
        const message=known?Object.getOwnPropertyDescriptor(error,'message')?.value:undefined;
        failure=Object.freeze(new RegistryDataError(typeof code==='string'?code:'registryReductionFailed',typeof message==='string'?message:'动态注册归约未完成。'));revision++;
      }
      throw error;
    }
  }
  /** @param {PacketStamp} stamp @returns {RegistrySnapshot} */
  function finishConfiguration(stamp) {
    requireStamp(stamp,'configuration');
    if(failure)throw failure;
    if(published)return published;
    const captured=revision;
    /** @type {readonly RegistryTable[]} */let tables;
    let sourceConfigurationEpoch;
    /** @type {RegistrySnapshot['source']} */let source;
    if(!received) {
      if(!baseline)reject('registryBaselineUnavailable','首次配置没有供游戏使用的动态注册基线。');
      tables=baseline.tables;sourceConfigurationEpoch=baseline.sourceConfigurationEpoch;source='previousConfiguration';
    } else {
      for(const id of requiredNonEmpty)if(!collected.get(id)?.count)reject('requiredRegistryEmpty','1.21.1要求wolf_variant与painting_variant注册表非空。');
      tables=Object.freeze(synchronizedRegistryIds.filter(id=>collected.has(id)).map(id=>Object.freeze({id,entries:Object.freeze(/** @type {CollectedTable} */(collected.get(id)).chunks.flat())})));
      sourceConfigurationEpoch=configurationEpoch;source='received';
    }
    const missingRegistryIds=Object.freeze(synchronizedRegistryIds.filter(id=>!tables.some(table=>table.id===id)));
    const candidate=Object.freeze({sessionEpoch,configurationEpoch,sourceConfigurationEpoch,source,stateRevision:revision+1,tables,coverage:Object.freeze({allTablesReceived:missingRegistryIds.length===0,missingRegistryIds})});
    requireStamp(stamp,'configuration');
    if(captured!==revision)reject('staleRegistry','注册封存期间配置资格发生变化。');
    published=candidate;baseline=candidate;revision++;collected.clear();
    return published;
  }
  /** @param {PacketStamp} stamp */
  function snapshot(stamp) {
    requireStamp(stamp);
    if(failure)throw failure;
    if(!published)reject('registryNotFinalized','当前配置尚未封存动态注册状态。');
    return published;
  }
  /** @param {unknown} worldState @param {PacketStamp} stamp */
  function resolveDimensionGeometry(worldState,stamp) {
    const active=snapshot(stamp);const captured=revision;
    const input=fields(worldState,['dimension','name'],false);
    if(!Number.isSafeInteger(input.dimension)||input.dimension<0||input.dimension>2147483647)reject('invalidDimensionReference','维度类型引用必须为非负注册序号。');
    const dimensionRef=registryResourceLocation(input.name);
    const table=active.tables.find(table=>table.id==='minecraft:dimension_type');
    const entry=table?.entries[input.dimension];
    if(!entry)reject('missingDimensionType','当前注册表没有世界引用的维度类型序号。');
    const geometry=dimensionGeometry(entry.value);
    requireStamp(stamp);
    if(revision!==captured)reject('staleRegistry','维度解析期间配置资格发生变化。');
    return Object.freeze({sessionEpoch,configurationEpoch,dimensionRef,dimensionTypeRef:entry.key,dimensionTypeId:input.dimension,...geometry});
  }
  function dispose() {
    if(!disposed){disposed=true;revision++;collected.clear();baseline=null;published=null;failure=null;nodeCount=0;textBytes=0;entryCount=0;}
    return /** @type {const} */(true);
  }
  return Object.freeze({beginConfiguration,acceptRegistry,finishConfiguration,snapshot,resolveDimensionGeometry,dispose,
    inspect:()=>Object.freeze({sessionEpoch,configurationEpoch,stateRevision:revision,received,finalized:published!==null,hasBaseline:baseline!==null,entryCount,nodeCount,textBytes,failureCode:failure?.code??null,disposed})});
}
