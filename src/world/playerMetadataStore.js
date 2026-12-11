import { types } from 'node:util';
import { snapshotNbtData } from '../contracts/nbt-data.js';
import { playerStateRecord, playerStateSequence, playerFloat32, playerInteger, playerMaxHealth, rejectPlayerState } from './playerStateData.js';

/** @typedef {import('../contracts/player-identity.js').PlayerEntityScope} Scope */
/** @typedef {import('../contracts/player-metadata.js').PlayerMetadataUsage} Usage */
/** @typedef {import('../contracts/player-metadata.js').PlayerMetadataSource} Source */
/** @typedef {import('../contracts/player-metadata.js').PlayerMetadataEntry} Entry */
/** @typedef {import('../contracts/player-metadata.js').PlayerMetadataComplexPorts} ComplexPorts */
export const playerMetadataLimits=Object.freeze({maxNodes:1048576,maxTextBytes:16777216});
const names=Object.freeze(['sharedFlags','airSupply','customName','customNameVisible','silent','noGravity','pose','frozenTicks','livingFlags','health','effectParticles','effectAmbient','arrowCount','stingerCount','sleepingPosition','absorption','score','skinParts','mainHand','leftShoulder','rightShoulder']);
const serializers=Object.freeze(['byte','int','optional_component','boolean','boolean','boolean','pose','int','byte','float','particles','boolean','int','int','optional_block_pos','float','int','byte','byte','compound_tag','compound_tag']);
// 健康的DataItem比较基线为1；客户端构造镜像另取当前maxHealth。
const scalars=Object.freeze([0,300,null,false,false,false,0,0,0,1,null,false,0,0,null,0,0,0,1,null,null]);

/** @param {unknown} value */
function accepted(value) {
  if(value&&(typeof value==='object'||typeof value==='function')&&typeof /** @type {any} */(value).then==='function'){void Promise.resolve(value).catch(()=>{});return false;}
  return value===true;
}
/** @param {unknown} value @returns {Scope} */
function bindScope(value) {
  const input=playerStateRecord(value,['sessionRef','epoch','configurationEpoch','dimensionEpoch','entityRevision']);
  if(typeof input.sessionRef!=='string'||!input.sessionRef)rejectPlayerState('invalidPlayerScope','metadata需要当前玩家实体范围。');
  return Object.freeze({sessionRef:input.sessionRef,epoch:playerInteger(input.epoch,'连接代次',1,Number.MAX_SAFE_INTEGER),
    configurationEpoch:playerInteger(input.configurationEpoch,'配置代次',1,Number.MAX_SAFE_INTEGER),dimensionEpoch:playerInteger(input.dimensionEpoch,'世界代次',0,Number.MAX_SAFE_INTEGER),
    entityRevision:playerInteger(input.entityRevision,'实体代次',1,Number.MAX_SAFE_INTEGER)});
}
/** @param {unknown} value */
function position(value) {
  if(value===null)return null;
  const input=playerStateRecord(value,['x','y','z']);
  return Object.freeze({x:playerInteger(input.x,'睡眠位置x',-33554432,33554431),y:playerInteger(input.y,'睡眠位置y',-2048,2047),z:playerInteger(input.z,'睡眠位置z',-33554432,33554431)});
}
/** 每实体保存21项数据镜像；回调副作用由玩家领域按返回条目顺序执行。
 * @param {{scope:Scope,isCurrent:(scope:Scope)=>boolean,maxHealth?:number,sequenceFloor?:number,complex?:ComplexPorts,copyFrom?:Readonly<{scope:Scope,entries:readonly Entry[]}>,resetHealth?:boolean}} options */
export function createPlayerMetadataStore({scope:rawScope,isCurrent,maxHealth=20,sequenceFloor=0,complex,copyFrom,resetHealth=false}) {
  const scope=bindScope(rawScope);
  if(typeof isCurrent!=='function')throw new TypeError('metadata需要实体资格端口。');
  let disposed=false,busy=false,lastSequence=playerInteger(sequenceFloor,'metadata线序下界',0,Number.MAX_SAFE_INTEGER);
  /** @type {number|null} */let lastOrdinal=null;
  /** @type {Entry[]} */const rows=[];
  /** @type {Usage[]} */const usage=[];
  const initial=Object.freeze({kind:/** @type {const} */('default'),sequence:null,entryOrdinal:null});
  for(let key=0;key<names.length;key++) {
    /** @type {unknown} */let value=scalars[key];
    /** @type {Usage} */let cost=Object.freeze({nodes:1,textBytes:0});
    if(key===10)value=Object.freeze([]);
    if(key===19||key===20){const snap=snapshotNbtData({type:'compound',value:{}});value=/** @type {any} */(snap.value);cost=snap.usage;}
    if(key===9)value=playerMaxHealth(maxHealth);
    rows.push(Object.freeze({key,name:names[key],type:serializers[key],value,lastInput:null,source:initial,nonDefault:key===9&&!Object.is(value,1)}));
    usage.push(cost);
  }
  function current() {
    if(disposed||!accepted(isCurrent(scope))||disposed)rejectPlayerState('stalePlayerMetadata','当前玩家metadata范围已失效。');
  }
  /** @param {number|string} key */
  function index(key) {
    const value=typeof key==='string'?names.indexOf(key):key;
    return playerInteger(value,'玩家metadata索引',0,names.length-1);
  }
  /** @param {number} key @param {unknown} value */
  function nonDefault(key,value) {
    if(key===10)return Array.isArray(value)&&value.length!==0;
    if(key===19||key===20)return Reflect.ownKeys(/** @type {import('../contracts/nbt-data.js').NbtData} */(value).value).length!==0;
    return !Object.is(value,scalars[key]);
  }
  /** @param {unknown} value @param {'component'|'particles'} kind */
  function complexUsage(value,kind) {
    const validate=kind==='component'?complex?.validateComponent:complex?.validateParticles;
    if(typeof validate!=='function'||typeof complex?.usage!=='function')rejectPlayerState('metadataComplexPortMissing','metadata复杂值尚未接入完整领域端口。');
    if(!accepted(validate(value)))rejectPlayerState('invalidMetadataComplexValue','metadata复杂值缺少完整领域来源。');
    const input=playerStateRecord(complex.usage(value),['nodes','textBytes']);
    return Object.freeze({nodes:playerInteger(input.nodes,'metadata持有节点',1,playerMetadataLimits.maxNodes),textBytes:playerInteger(input.textBytes,'metadata持有文本',0,playerMetadataLimits.maxTextBytes)});
  }
  /** @param {number} key @param {unknown} raw @param {boolean} [verifyCurrent] */
  function normalize(key,raw,verifyCurrent=true) {
    let value=raw;
    /** @type {Usage} */let cost=Object.freeze({nodes:1,textBytes:0});
    switch(serializers[key]) {
      case 'byte':value=playerInteger(raw,names[key],-128,127);break;
      case 'int':value=playerInteger(raw,names[key],-2147483648,2147483647);break;
      case 'float':value=playerFloat32(raw,names[key]);break;
      case 'boolean':if(typeof raw!=='boolean')rejectPlayerState('invalidPlayerBoolean','metadata布尔字段需要已解码布尔值。');break;
      case 'pose':{const id=playerInteger(raw,'原始pose',-2147483648,2147483647);value=id>=0&&id<18?id:0;break;}
      case 'optional_block_pos':value=position(raw);cost=Object.freeze({nodes:value===null?1:4,textBytes:0});break;
      case 'compound_tag':{const snap=snapshotNbtData(raw);value=snap.value;cost=snap.usage;break;}
      case 'optional_component':
        if(raw!==null){if(!raw||typeof raw!=='object'||types.isProxy(raw)||!Object.isFrozen(raw))rejectPlayerState('invalidMetadataComplexValue','metadata名称需要已解码的组件。');cost=complexUsage(raw,'component');}
        break;
      case 'particles':
        if(types.isProxy(raw)||!Array.isArray(raw)||Object.getPrototypeOf(raw)!==Array.prototype)rejectPlayerState('invalidMetadataComplexValue','metadata粒子需要已解码列表。');
        if(raw.length===0){if(Reflect.ownKeys(raw).length!==1)rejectPlayerState('invalidMetadataComplexValue','空粒子列表存在额外字段。');value=Object.freeze([]);}
        else {if(!Object.isFrozen(raw))rejectPlayerState('invalidMetadataComplexValue','粒子列表缺少不可变领域来源。');cost=complexUsage(raw,'particles');}
        break;
    }
    if(verifyCurrent)current();return {value,cost,receivedValue:key===6?playerInteger(raw,'原始pose',-2147483648,2147483647):value};
  }
  /** @param {number} key @param {Usage} cost */
  function checkHeld(key,cost) {
    let nodes=cost.nodes,textBytes=cost.textBytes;
    for(let i=0;i<usage.length;i++)if(i!==key){nodes+=usage[i].nodes;textBytes+=usage[i].textBytes;}
    if(nodes>playerMetadataLimits.maxNodes||textBytes>playerMetadataLimits.maxTextBytes)rejectPlayerState('metadataHeldBudget','玩家metadata持有状态超过预算。');
  }
  /** @param {unknown} input */
  function applyEntry(input) {
    if(busy)rejectPlayerState('concurrentMetadataUpdate','metadata归约不能重入。');
    busy=true;
    try {
      current();const record=playerStateRecord(input,['sequence','entryOrdinal','key','type','value']),key=playerInteger(record.key,'玩家metadata索引',0,names.length-1);
      const ordinal=playerInteger(record.entryOrdinal,'metadata条目位置',0,Number.MAX_SAFE_INTEGER);
      const continuation=record.sequence===lastSequence&&lastOrdinal!==null&&ordinal>lastOrdinal;
      const sequence=continuation?lastSequence:playerStateSequence(record.sequence,lastSequence);
      if(record.type!==serializers[key])rejectPlayerState('mismatchedPlayerMetadata','自身玩家metadata的serializer不匹配。');
      const normalized=normalize(key,record.value);checkHeld(key,normalized.cost);current();
      const previous=rows[key],source=Object.freeze({kind:/** @type {const} */('serverMetadata'),sequence,entryOrdinal:ordinal});
      const next=Object.freeze({key,name:names[key],type:serializers[key],value:normalized.value,lastInput:Object.freeze({sequence,entryOrdinal:ordinal,value:normalized.receivedValue}),source,nonDefault:nonDefault(key,normalized.value)});
      rows[key]=next;usage[key]=normalized.cost;lastSequence=sequence;lastOrdinal=ordinal;
      return Object.freeze({entry:next,previous});
    }finally{busy=false;}
  }
  /** 健康包setter的最终值同步进入相同数据镜像，不制造metadata包来源。 @param {{sequence:number,health:number}} input */
  function setHealth(input) {
    if(busy)rejectPlayerState('concurrentMetadataUpdate','metadata归约不能重入。');busy=true;
    try {current();const data=playerStateRecord(input,['sequence','health']),sequence=playerStateSequence(data.sequence,lastSequence),health=playerFloat32(data.health,'健康setter结果');
      const source=Object.freeze({kind:/** @type {const} */('serverHealth'),sequence,entryOrdinal:null}),previous=rows[9];current();
      rows[9]=Object.freeze({...previous,value:health,source,nonDefault:!Object.is(health,1)});lastSequence=sequence;lastOrdinal=null;return rows[9];
    }finally{busy=false;}
  }
  /** @param {number|string} key */
  function read(key){current();return rows[index(key)];}
  function snapshot(){current();return Object.freeze({scope,lastSequence,lastOrdinal,entries:Object.freeze([...rows])});}
  function nonDefaultEntries(){current();return Object.freeze(rows.filter(row=>row.nonDefault));}
  function dispose(){if(disposed)return false;disposed=true;rows.length=0;usage.length=0;return true;}
  if(copyFrom!==undefined) {
    const previous=playerStateRecord(copyFrom,['scope','entries']),origin=bindScope(previous.scope);
    if(origin.sessionRef!==scope.sessionRef||origin.epoch!==scope.epoch||origin.configurationEpoch!==scope.configurationEpoch
      ||origin.entityRevision>=scope.entityRevision||origin.dimensionEpoch>=scope.dimensionEpoch)rejectPlayerState('invalidMetadataCopyScope','metadata复制需要同连接内的前一玩家实体。');
    const copiedEntries=previous.entries;
    if(types.isProxy(copiedEntries)||!Array.isArray(copiedEntries)||Object.getPrototypeOf(copiedEntries)!==Array.prototype||!Object.isFrozen(copiedEntries)||copiedEntries.length>21)rejectPlayerState('invalidMetadataCopy','metadata复制需要已冻结的升序条目。');
    const keys=Reflect.ownKeys(copiedEntries);
    if(keys.length!==copiedEntries.length+1||keys.some((key,i)=>key!==(i<copiedEntries.length?String(i):'length')))rejectPlayerState('invalidMetadataCopy','metadata复制条目不能包含空缺或额外字段。');
    let lastKey=-1;
    for(let ordinal=0;ordinal<copiedEntries.length;ordinal++) {
      const descriptor=Object.getOwnPropertyDescriptor(copiedEntries,String(ordinal));
      if(!descriptor||!Object.hasOwn(descriptor,'value'))rejectPlayerState('invalidMetadataCopy','metadata复制条目不能读取访问器。');
      const item=descriptor.value;
      const entry=playerStateRecord(item,['key','name','type','value','lastInput','source','nonDefault']),key=playerInteger(entry.key,'复制条目索引',0,names.length-1);
      if(key<=lastKey||entry.type!==serializers[key]||entry.name!==names[key]||entry.nonDefault!==true)rejectPlayerState('invalidMetadataCopy','metadata复制条目需按有效索引升序排列。');
      if(!entry.source||typeof entry.source!=='object'||types.isProxy(entry.source))rejectPlayerState('invalidMetadataCopy','metadata复制缺少数据来源。');
      const prior=playerStateRecord(entry.source,['kind','sequence','entryOrdinal',...(Object.hasOwn(entry.source,'previous')?['previous']:[])]);
      if(!['default','serverMetadata','serverHealth','previousEntity','reset'].includes(/** @type {string} */(prior.kind)))rejectPlayerState('invalidMetadataCopy','metadata复制来源类型无效。');
      if(prior.sequence!==null)playerInteger(prior.sequence,'复制来源线序',0,lastSequence);
      if(prior.entryOrdinal!==null)playerInteger(prior.entryOrdinal,'复制来源条目位置',0,Number.MAX_SAFE_INTEGER);
      const normalized=normalize(key,entry.value,false);
      if(!nonDefault(key,normalized.value))rejectPlayerState('invalidMetadataCopy','metadata复制包含默认值。');
      checkHeld(key,normalized.cost);
      const source=Object.freeze({kind:/** @type {const} */('previousEntity'),sequence:lastSequence,entryOrdinal:null,
        previous:Object.freeze({scope:origin,kind:/** @type {Source['kind']} */(prior.kind),sequence:/** @type {number|null} */(prior.sequence),entryOrdinal:/** @type {number|null} */(prior.entryOrdinal)})});
      rows[key]=Object.freeze({key,name:names[key],type:serializers[key],value:normalized.value,lastInput:null,source,nonDefault:nonDefault(key,normalized.value)});
      usage[key]=normalized.cost;lastKey=key;
    }
  }
  if(resetHealth){const health=playerMaxHealth(maxHealth);rows[9]=Object.freeze({...rows[9],value:health,lastInput:null,
    source:Object.freeze({kind:/** @type {const} */('reset'),sequence:lastSequence,entryOrdinal:null}),nonDefault:!Object.is(health,1)});}
  return Object.freeze({applyEntry,setHealth,read,snapshot,nonDefaultEntries,dispose});
}
