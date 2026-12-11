import { Buffer } from 'node:buffer';
import { types } from 'node:util';
import { readDataRecord } from '../../contracts/data-record.js';
import { resourceLocation } from '../../contracts/resource-location.js';
import { ServerTagError } from '../../contracts/server-tags.js';
import { synchronizedRegistryIds } from './configurationRegistry.js';

/** @typedef {import('./protocolLifecycle.js').PacketStamp} Stamp */
/** @typedef {import('../../contracts/kernel.js').WorldReadContext} WorldReadContext */
/** @typedef {import('../../contracts/server-tags.js').BuiltInRegistryCatalog} Catalog */
/** @typedef {{maxRegistries:number,maxTags:number,maxMembers:number,maxTextBytes:number}} TagLimits */
/** @typedef {Map<string,readonly number[]>} TagMap */
/** @typedef {{entries:readonly string[],tags:TagMap|null,dynamic:boolean}} TagTable */
/** @typedef {{tables:Map<string,TagTable>,binding:import('../../contracts/server-tags.js').TagBinding}} Publication */
/** @type {Readonly<TagLimits>} */
export const serverTagLimits=Object.freeze({maxRegistries:4096,maxTags:131072,maxMembers:1048576,maxTextBytes:16777216});
/** @type {readonly number[]} */const empty=Object.freeze([]);
/** @param {string} code @param {string} message @returns {never} */
function reject(code,message){throw new ServerTagError(code,message);}
/** @param {unknown} value */
function accepted(value){if(types.isPromise(value)){void Promise.resolve(value).catch(()=>{});return false;}return value===true;}
/** @param {unknown} value @param {number} limit */
function array(value,limit){
  if(types.isProxy(value)||!Array.isArray(value)||Object.getPrototypeOf(value)!==Array.prototype||value.length>limit)reject('invalidTagArray','标签需要有界连续数组。');
  const keys=Reflect.ownKeys(value);
  if(keys.length!==value.length+1||keys.some((key,index)=>key!==(index<value.length?String(index):'length')))reject('invalidTagArray','标签数组不能包含空缺或额外字段。');
  /** @type {unknown[]} */const result=[];
  for(let index=0;index<value.length;index++){const item=Object.getOwnPropertyDescriptor(value,String(index));if(!item||!Object.hasOwn(item,'value'))reject('invalidTagArray','标签数组不能包含访问器。');result.push(item.value);}
  return result;
}

/** 当前TCP连接的Holder标签成员关系；不复用命名HolderSet可能遗留的旧列表。
 * @param {{sessionRef:string,sessionEpoch:number,signal:AbortSignal,clock:import('../../contracts/kernel.js').ClockPort,isCurrent:()=>boolean,validateRead:(context:WorldReadContext)=>boolean,catalog:Catalog,limits?:Partial<TagLimits>}} options */
export function createServerTagState({sessionRef,sessionEpoch,signal,clock,isCurrent,validateRead,catalog,limits:overrides={}}){
  if(typeof sessionRef!=='string'||!sessionRef||!Number.isSafeInteger(sessionEpoch)||sessionEpoch<1||!(signal instanceof AbortSignal)
    ||!clock||typeof clock.nowMonoMs!=='function'||typeof isCurrent!=='function'||typeof validateRead!=='function'
    ||!catalog||catalog.gameVersion!=='1.21.1'||catalog.protocolVersion!==767||catalog.dataVersion!==3955||typeof catalog.entriesByRegistry!=='function')
    throw new TypeError('服务器标签需要当前连接、固定注册目录与读取资格。');
  const limits={...serverTagLimits,...overrides};
  if(Object.keys(limits).some(key=>!Object.hasOwn(serverTagLimits,key))||Object.entries(limits).some(([key,value])=>!Number.isSafeInteger(value)||value<1||value>serverTagLimits[/** @type {keyof TagLimits} */(key)]))
    throw new TypeError('标签预算只能降低固定上限。');
  let configurationEpoch=0,revision=0,disposed=false,failed=false,received=false;
  /** @type {Map<string,TagMap>} */let pending=new Map();
  /** @type {Publication|null} */let published=null;
  /** @type {Publication|null} */let baseline=null;
  function current(){
    const captured=revision;
    if(disposed||signal.aborted||!accepted(isCurrent())||disposed||signal.aborted||captured!==revision)reject('staleServerTags','当前连接的服务器标签已失效。');
  }
  /** @param {Stamp} stamp @param {'configuration'|'play'} [state] */
  function requireStamp(stamp,state){
    current();const captured=revision,input=readDataRecord(stamp,['revision','configurationEpoch','incomingState','outgoingState','isCurrent']);
    if(input.configurationEpoch!==configurationEpoch||configurationEpoch<1||!['configuration','play'].includes(/** @type {string} */(input.incomingState))
      ||state&&input.incomingState!==state||typeof input.isCurrent!=='function'||!accepted(input.isCurrent()))reject('staleServerTags','标签包不属于当前配置代次与协议阶段。');
    current();if(revision!==captured||input.configurationEpoch!==configurationEpoch)reject('staleServerTags','标签包处理期间配置已改变。');
  }
  /** @param {Map<string,TagMap>} values */
  function checkUsage(values){
    let tags=0,members=0,text=0;
    if(values.size>limits.maxRegistries)reject('tagBudgetExceeded','持有标签注册表数量超过预算。');
    for(const [ref,rows] of values){text+=Buffer.byteLength(ref,'utf8');tags+=rows.size;
      for(const [name,ids] of rows){text+=Buffer.byteLength(name,'utf8');members+=ids.length;}
    }
    if(tags>limits.maxTags||members>limits.maxMembers||text>limits.maxTextBytes)reject('tagBudgetExceeded','标签成员或资源位置超过总预算。');
  }
  /** @param {unknown} params */
  function packet(params){
    const input=readDataRecord(params,['tags']),tables=new Map();let tagCount=0,memberCount=0,text=0;
    for(const raw of array(input.tags,limits.maxRegistries)){
      const source=readDataRecord(raw,['tagType','tags']),ref=resourceLocation(source.tagType),rows=new Map();text+=Buffer.byteLength(ref,'utf8');
      const tags=array(source.tags,limits.maxTags);tagCount+=tags.length;
      if(tagCount>limits.maxTags||text>limits.maxTextBytes)reject('tagBudgetExceeded','标签包超过总标签或文本预算。');
      for(const rawTag of tags){
        const tag=readDataRecord(rawTag,['tagName','entries']),name=resourceLocation(tag.tagName),ids=array(tag.entries,limits.maxMembers);
        memberCount+=ids.length;text+=Buffer.byteLength(name,'utf8');
        if(memberCount>limits.maxMembers||text>limits.maxTextBytes)reject('tagBudgetExceeded','标签包超过总成员或文本预算。');
        const values=ids.map(id=>{if(typeof id!=='number'||!Number.isInteger(id)||id< -2147483648||id>2147483647)reject('invalidTagMember','标签成员需要signed32注册序号。');return id||0;});
        rows.set(name,Object.freeze(values));
      }
      tables.set(ref,rows);
    }
    return /** @type {Map<string,TagMap>} */(tables);
  }
  /** @param {Map<string,TagTable>} source @param {Map<string,TagMap>} updates */
  function apply(source,updates){
    const result=new Map(source);
    // TCP采用原生远端语义：每个TagCollector都先清空内置注册表成员关系。
    for(const [ref,table] of result)if(!table.dynamic)result.set(ref,{...table,tags:new Map()});
    for(const [ref,rows] of updates){
      const table=result.get(ref);if(!table)reject('tagRegistryUnavailable','标签引用的注册表不属于当前游戏目录。');
      if(rows.size===0)continue;
      const tags=new Map();
      for(const [name,ids] of rows)tags.set(name,Object.freeze([...new Set(ids.filter(id=>id>=0&&id<table.entries.length))].sort((a,b)=>a-b)));
      result.set(ref,{...table,tags});
    }
    checkUsage(new Map([...result].filter(([,table])=>table.tags!==null).map(([ref,table])=>[ref,/** @type {TagMap} */(table.tags)])));
    return result;
  }
  /** @param {{configurationEpoch:number,initial:boolean}} event */
  function beginConfiguration(event){
    current();const input=readDataRecord(event,['configurationEpoch','initial']);
    if(input.configurationEpoch!==configurationEpoch+1||input.initial!==(configurationEpoch===0))reject('invalidTagConfiguration','标签配置代次需要连续递增。');
    configurationEpoch=/** @type {number} */(input.configurationEpoch);revision++;pending=new Map();published=null;received=false;failed=false;return true;
  }
  /** @param {unknown} params @param {Stamp} stamp */
  function acceptPacket(params,stamp){
    requireStamp(stamp);if(failed)reject('tagReductionFailed','当前配置的标签归约已经失败。');
    const captured=revision,epoch=configurationEpoch;
    try{
      const rows=packet(params);
      if(stamp.incomingState==='configuration'){
        if(published)reject('tagsFinalized','当前配置的标签已封存。');
        const next=new Map(pending);for(const [ref,value] of rows)next.set(ref,value);checkUsage(next);
        requireStamp(stamp,'configuration');if(revision!==captured)reject('staleServerTags','标签复制期间配置已改变。');
        pending=next;received=true;
      }else{
        if(!published)reject('tagsNotFinalized','游戏标签需要当前配置基线。');
        const next=apply(published.tables,rows);requireStamp(stamp,'play');if(revision!==captured)reject('staleServerTags','标签更新期间配置已改变。');
        published={...published,tables:next};baseline=published;
      }
      revision++;return true;
    }catch(error){if(!disposed&&configurationEpoch===epoch&&revision===captured){failed=true;revision++;}throw error;}
  }
  /** @param {import('./configurationRegistry.js').RegistrySnapshot} registries @param {Stamp} stamp */
  function finishConfiguration(registries,stamp){
    requireStamp(stamp,'configuration');if(failed)reject('tagReductionFailed','当前配置的标签归约已经失败。');if(published)return true;
    const captured=revision,epoch=configurationEpoch;
    try{
      if(registries.source==='previousConfiguration'&&!baseline)reject('invalidTagRegistryScope','继承标签需要前一配置基线。');
      if(registries.sessionEpoch!==sessionEpoch||registries.configurationEpoch!==configurationEpoch||!['received','previousConfiguration'].includes(registries.source))reject('invalidTagRegistryScope','标签需要当前配置封存的注册目录。');
      /** @type {Map<string,TagTable>} */let tables=new Map();
      for(const ref of catalog.registryRefs){const entries=catalog.entriesByRegistry(ref);if(!entries)reject('invalidTagCatalog','内置注册目录不完整。');tables.set(ref,{entries,tags:baseline?.tables.get(ref)?.tags??null,dynamic:false});}
      for(const table of registries.tables){
        if(!synchronizedRegistryIds.includes(table.id))reject('invalidTagCatalog','动态标签目录不属于固定同步注册范围。');
        const entries=Object.freeze(table.entries.map(entry=>entry.key));
        const prior=baseline?.tables.get(table.id);
        if(registries.source==='previousConfiguration'&&prior&&(entries.length!==prior.entries.length||entries.some((ref,index)=>ref!==prior.entries[index])))reject('invalidTagRegistryScope','继承配置改变了动态注册序号。');
        tables.set(table.id,{entries,tags:registries.source==='received'?new Map():prior?.tags??null,dynamic:true});
      }
      if(received)tables=apply(tables,pending);
      requireStamp(stamp,'configuration');if(revision!==captured)reject('staleServerTags','标签封存期间配置已改变。');
      published={tables,binding:Object.freeze({sessionRef,epoch:sessionEpoch,configurationEpoch})};baseline=published;pending=new Map();revision++;return true;
    }catch(error){if(!disposed&&configurationEpoch===epoch&&revision===captured){failed=true;revision++;}throw error;}
  }
  /** @param {import('../../contracts/server-tags.js').TagQuery} raw @param {WorldReadContext} context @returns {import('../../contracts/server-tags.js').TagReadResult} */
  function read(raw,context){
    const request=readDataRecord(raw,['registryRef','tagRef']),registryRef=resourceLocation(request.registryRef),tagRef=resourceLocation(request.tagRef);
    const captured=revision,active=published,sampledMonoMs=clock.nowMonoMs();
    function fresh(){
      const now=clock.nowMonoMs();
      if(!active||disposed||failed||signal.aborted||context.clock!==clock||context.signal.aborted||context.sessionRef!==sessionRef||context.epoch!==sessionEpoch
        ||!Number.isFinite(now)||!Number.isFinite(context.deadlineMonoMs)||now>=context.deadlineMonoMs||!accepted(validateRead(context))||!accepted(isCurrent())||!accepted(validateRead(context)))return false;
      return !disposed&&!failed&&!signal.aborted&&!context.signal.aborted&&published===active&&revision===captured&&active.binding.configurationEpoch===configurationEpoch;
    }
    const table=active?.tables.get(registryRef);let value=null;
    const valid=active!==null&&fresh();
    if(valid&&table?.tags){const ids=table.tags.get(tagRef)??empty;value=Object.freeze({registryRef,tagRef,memberIds:ids,memberRefs:Object.freeze(ids.map(id=>table.entries[id]))});}
    return Object.freeze({value,binding:active?.binding??null,stateRevision:captured,sampledMonoMs,
      reason:value?null:disposed||signal.aborted?'stale':failed?'reductionFailed':!active?'uninitialized':!valid?'stale':!table?'registryUnavailable':'uninitialized',isCurrent:fresh});
  }
  function dispose(){if(!disposed){disposed=true;revision++;pending.clear();published=null;baseline=null;}return true;}
  function inspect(){return Object.freeze({configurationEpoch,stateRevision:revision,received,finalized:published!==null,failed,disposed});}
  return Object.freeze({beginConfiguration,acceptPacket,finishConfiguration,read,dispose,inspect});
}
