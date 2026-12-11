import { isParsedComponentWireNbtSource,readComponentWireNbtCompoundOrigin } from './wireNbt.js';
import { readComponentSnbtCompoundOrigin, isParsedComponentSnbtSource } from './componentSnbt.js';
import { deriveDefaultNbtEncounter, ComponentNbtEncounterError } from './componentNbtEncounter.js';
import { Buffer } from 'node:buffer';
import { types } from 'node:util';
import { NbtDataError,nbtDataLimits,snapshotNbtData } from '../../contracts/nbt-data.js';
import { ComponentDecodeBudgetError,requireComponentDecodeBudget,componentDecodeWorkBudget,componentWorkError } from './componentDecodeBudget.js';

/** @typedef {import('../../contracts/nbt-data.js').NbtData} NbtTag */
/** @typedef {Readonly<{type:'byte'|'short'|'int'|'long'|'float'|'double',value:number|bigint}>} NumericTag */
/** @typedef {{maxNodes?:number,maxTextBytes?:number}} ComponentNbtOpsOptions */

const rootTypes=Object.freeze(['end','byte','short','int','long','float','double','byteArray','string','list','compound','intArray','longArray']);
const numericTypes=Object.freeze(['byte','short','int','long','float','double']);
const minLong=-(1n<<63n);
const maxLong=(1n<<63n)-1n;

export { ComponentNbtOpsError, componentNbtMismatchMessage } from './componentNbtError.js';
import { ComponentNbtOpsError } from './componentNbtError.js';

/** @param {string} code @param {string} message @returns {never} */
function reject(code,message) {throw new ComponentNbtOpsError(code,message);}

/** @param {ComponentNbtOpsOptions} options */
function readOptions(options) {
  if(!options||typeof options!=='object'||types.isProxy(options)||Array.isArray(options)
    ||![Object.prototype,null].includes(Object.getPrototypeOf(options))) {
    reject('invalidNbtLimits','NBT Ops 预算需要普通数据对象。');
  }
  const keys=Reflect.ownKeys(options);
  /** @type {ComponentNbtOpsOptions} */const result={};
  for(const key of keys) {
    if(key!=='maxNodes'&&key!=='maxTextBytes')reject('invalidNbtLimits','NBT Ops 预算包含未知字段。');
    const field=Object.getOwnPropertyDescriptor(options,key);
    if(!field||!Object.hasOwn(field,'value'))reject('invalidNbtLimits','NBT Ops 预算不能包含访问器。');
    const value=field.value;
    if(typeof value!=='number'||!Number.isSafeInteger(value)||value<0||value>nbtDataLimits[key]) {
      reject('invalidNbtLimits','NBT 快照预算必须为固定上限以内的非负安全整数。');
    }
    Object.defineProperty(result,key,{value,enumerable:true});
  }
  return result;
}

/** @param {number} value */
function intCast(value) {
  if(Number.isNaN(value))return 0;
  if(value>=2147483647)return 2147483647;
  if(value<=-2147483648)return -2147483648;
  return Math.trunc(value)||0;
}

/** @param {number} value */
function longCast(value) {
  if(Number.isNaN(value))return 0n;
  if(value>=2**63)return maxLong;
  if(value<=-(2**63))return minLong;
  return BigInt(Math.trunc(value));
}

/** @param {bigint} value */
function longToFloat(value) {
  const negative=value<0n;
  const absolute=negative?-value:value;
  let bits=0;
  for(let remaining=absolute;remaining>0n;remaining>>=1n)bits++;
  if(bits<=24)return Number(value);
  const shift=BigInt(bits-24);
  let significand=absolute>>shift;
  const remainder=absolute-(significand<<shift),half=1n<<(shift-1n);
  // JVM l2f 直接按目标精度舍入，避免先转 double 在半值附近产生二次舍入。
  if(remainder>half||remainder===half&&(significand&1n)===1n)significand++;
  const result=Number(significand)*2**Number(shift);
  return negative?-result:result;
}

/**
 * 按固定 1.21.1 NbtOps 读取完整隔离树。类型不匹配供 CODEC 处理，结构与预算错误必须传播。
 * 返回列表视图中的包装节点和索引文本与源树共用预算；重复读取同一列表复用冻结视图。
 * @param {unknown} source
 * @param {ComponentNbtOpsOptions} [options]
 * @param {unknown} [sharedBudget]
 */
export function createComponentNbtOps(source,options={},sharedBudget) {
  const requested=readOptions(options);
  const shared=sharedBudget===undefined?null:requireComponentDecodeBudget(sharedBudget);
  const work=shared?componentDecodeWorkBudget(shared):undefined;
  const remaining=shared?.remaining();
  const dataNodeLimit=remaining?Math.min(requested.maxNodes??nbtDataLimits.maxNodes,remaining.maxNodes):nbtDataLimits.maxNodes;
  const snapshotLimits=remaining?{
    maxNodes:dataNodeLimit,
    maxTextBytes:Math.min(requested.maxTextBytes??nbtDataLimits.maxTextBytes,remaining.maxTextBytes),
  }:requested;
  /** @type {ReturnType<typeof snapshotNbtData>} */let snapshot;
  try {
    snapshot=snapshotNbtData(source,{rootTypes,...snapshotLimits},work);
  } catch(error) {
    if(error instanceof NbtDataError) {
      throw new ComponentNbtOpsError(error.code,error.message);
    }
    throw componentWorkError(error);
  }
  const limits={maxNodes:requested.maxNodes??nbtDataLimits.maxNodes,maxTextBytes:requested.maxTextBytes??nbtDataLimits.maxTextBytes};
  let nodes=snapshot.usage.nodes,textBytes=snapshot.usage.textBytes;
  const trusted=new WeakSet();
  /** @type {WeakMap<object,number>} */const containerHeights=new WeakMap();
  /** @type {WeakMap<object,boolean>} */const singleEmptyFields=new WeakMap();
  trusted.add(snapshot.value);
  /** @type {{type:string|number,value:any}[]} */const pending=[snapshot.value];
  /** @type {{type:string|number,value:any}[]} */const containers=[];
  while(pending.length) {
    shared?.step();
    const current=/** @type {NonNullable<ReturnType<typeof pending.pop>>} */(pending.pop());
    const {type,value}=current;
    if(type==='compound'||type==='list')containers.push(current);
    if(type==='compound') {
      let count=0,empty=false;
      for(const key in value) {
        shared?.step();if(!Object.hasOwn(value,key))continue;
        count++;empty=key==='';
        const child=Object.getOwnPropertyDescriptor(value,key)?.value;
        trusted.add(child);pending.push(child);
      }
      shared?.step();singleEmptyFields.set(value,count===1&&empty);
    } else if(type==='list') {
      for(const item of value.value) {shared?.step();pending.push({type:value.type,value:item});}
    }
  }
  // 高度是已签发容器的派生属性；前序收集、逆序计算只累计计算工作量。
  for(let index=containers.length-1;index>=0;index--) {
    shared?.step();const {type,value}=containers[index];let height=1;
    if(type==='compound') {
      for(const key in value) {
        shared?.step();if(Object.hasOwn(value,key))height=Math.max(height,1+tagHeight(value[key]));
      }
    } else if(value.type==='compound'||value.type==='list') {
      for(const child of value.value) {
        shared?.step();const childHeight=containerHeights.get(child);
        if(childHeight===undefined)reject('invalidNbtHeight','NBT 源容器缺少已计算的子树高度。');
        height=Math.max(height,1+childHeight);
      }
    }
    containerHeights.set(value,height);
  }
  shared?.reserve(snapshot.usage.nodes,snapshot.usage.textBytes);
  /** @type {WeakMap<NbtTag,readonly NbtTag[]>} */const lists=new WeakMap();
  const wireSource=isParsedComponentWireNbtSource(source,shared??undefined);
  const transfer=shared&&(isParsedComponentSnbtSource(source)||wireSource);
  if(transfer)reserve(1,0);
  /** @type {WeakMap<object,readonly string[]>|null} */const origins=transfer?new WeakMap():null;
  /** @type {WeakMap<object,readonly Readonly<{key:string,value:NbtTag}>[]>|null} */let mapEntries=null;
  if(transfer) {
    // 快照校验后按同名自有数据字段匹配，不能按枚举位置zip。
    reserve(5,13);const pairs=[{source,target:snapshot.value}];
    while(pairs.length) {
      shared.step();const pair=/** @type {{source:any,target:any}} */(pairs.pop());
      const origin=wireSource?readComponentWireNbtCompoundOrigin(pair.source,shared):readComponentSnbtCompoundOrigin(pair.source,shared);
      if(origin){reserve(1,0);origins?.set(pair.target,origin.keys);}
      for(const key in pair.target) {
        shared.step();if(!Object.hasOwn(pair.target,key))continue;
        const target=Object.getOwnPropertyDescriptor(pair.target,key)?.value;
        if(target&&typeof target==='object') {
          const original=Object.getOwnPropertyDescriptor(pair.source,key)?.value;
          let digits=1;for(let rest=pairs.length;rest>=10;rest=Math.floor(rest/10)){shared.step();digits++;}
          reserve(4,12+digits);pairs.push({source:original,target});
        }
      }
    }
  }


  /** @param {unknown} value @returns {NbtTag} */
  function tag(value) {
    if(!value||typeof value!=='object'||types.isProxy(value)||!trusted.has(value)) {
      reject('foreignNbtTag','NBT Ops 只能读取本实例的冻结 Tag。');
    }
    shared?.step();
    return /** @type {NbtTag} */(value);
  }
  /** @param {number} index */
  function indexWidth(index) {
    let width=1;
    for(let value=index;value>=10;value=Math.floor(value/10)) {shared?.step();width++;}
    return width;
  }
  /** @param {NbtTag} item */
  function tagHeight(item) {
    if(item.type!=='compound'&&item.type!=='list')return 0;
    const height=containerHeights.get(item.value);
    if(height===undefined)reject('invalidNbtHeight','NBT 标记缺少所属实例的子树高度。');
    return height;
  }
  /** @param {unknown} value */
  function readString(value) {
    const item=tag(value);
    if(item.type!=='string')reject('nbtTypeMismatch','NBT 字段需要 StringTag。');
    return /** @type {string} */(item.value);
  }
  /**
   * 返回保留包体值的原始冻结 Tag；CODEC 数值解释须经 numberTo* 或 readBoolean，不能直接使用 value。
   * @param {unknown} value @returns {NumericTag}
   */
  function readNumber(value) {
    const item=tag(value);
    if(!numericTypes.includes(item.type))reject('nbtTypeMismatch','NBT 字段需要数值 Tag。');
    return /** @type {NumericTag} */(item);
  }
  /** @param {NumericTag} value */
  function numericValue(value) {
    if(value.type==='long')return Number(value.value);
    const number=/** @type {number} */(value.value);
    if(value.type==='float') {
      const loaded=Math.fround(number);
      return loaded===0?0:loaded;
    }
    // FloatTag/DoubleTag.valueOf 在网络加载时把正负零都归一为 ZERO；原树仍保留包体值。
    return value.type==='double'?(number===0?0:number):number||0;
  }
  /** @param {unknown} value */
  function numberToInt(value) {
    const item=readNumber(value);
    return item.type==='long'?Number(BigInt.asIntN(32,/** @type {bigint} */(item.value))):intCast(numericValue(item));
  }
  /** @param {unknown} value */
  function numberToByte(value) {return (numberToInt(value)<<24)>>24;}
  /** @param {unknown} value */
  function numberToShort(value) {return (numberToInt(value)<<16)>>16;}
  /** @param {unknown} value */
  function numberToLong(value) {
    const item=readNumber(value);
    return item.type==='long'?/** @type {bigint} */(item.value):longCast(numericValue(item));
  }
  /** @param {unknown} value */
  function numberToFloat(value) {
    const item=readNumber(value);
    return item.type==='long'?longToFloat(/** @type {bigint} */(item.value)):Math.fround(numericValue(item));
  }
  /** @param {unknown} value */
  function numberToDouble(value) {return numericValue(readNumber(value));}
  /** @param {unknown} value */
  function readBoolean(value) {return numberToByte(value)!==0;}
  /** @param {unknown} value @returns {Readonly<Record<string,NbtTag>>} */
  function readMap(value) {
    const item=tag(value);
    if(item.type!=='compound')reject('nbtTypeMismatch','NBT 字段需要 CompoundTag。');
    return item.value;
  }
  /** 实际Compound源序视图仅由本Ops快照签发，未知来源不能猜序。
   * @param {unknown} value @returns {readonly Readonly<{key:string,value:NbtTag}>[]} */
  function readMapEntries(value) {
    const map=readMap(value);shared?.step();
    const cached=mapEntries?.get(map);if(cached)return cached;
    let empty=true;for(const key in map){shared?.step();if(Object.hasOwn(map,key)){empty=false;break;}}
    const history=origins?.get(map);
    if(!empty&&(!history||!shared))throw new ComponentNbtEncounterError('missingOrigin');
    const keys=empty?null:deriveDefaultNbtEncounter(/** @type {readonly string[]} */(history),shared,reserve);
    reserve(1,0);/** @type {Readonly<{key:string,value:NbtTag}>[]} */const result=[];
    if(keys)for(const key of keys) {
      shared?.step();let digits=1;for(let rest=result.length;rest>=10;rest=Math.floor(rest/10)){shared?.step();digits++;}
      reserve(4,8+digits);result.push(Object.freeze({key,value:map[key]}));
    }
    shared?.step(result.length+1);Object.freeze(result);reserve(mapEntries?1:2,0);mapEntries??=new WeakMap();mapEntries.set(map,result);return result;
  }
  /** @param {unknown} value @param {string} name @returns {NbtTag|undefined} */
  function readField(value,name) {
    if(typeof name!=='string')reject('invalidNbtField','NBT 字段名必须为字符串。');
    const map=readMap(value);
    return Object.hasOwn(map,name)?map[name]:undefined;
  }
  /** CompoundTag.getString只接受StringTag，缺失及其他Tag返回空字符串。
   * @param {unknown} value @param {string} name */
  function readCompoundString(value,name) {
    const field=readField(value,name);shared?.step();return field?.type==='string'?field.value:'';
  }
  /** @param {number} count @param {number} bytes */
  function reserve(count,bytes) {
    if(nodes+count>limits.maxNodes)reject('nbtNodeLimit','NBT Ops 生成数据节点超过预算。');
    if(textBytes+bytes>limits.maxTextBytes)reject('nbtTextLimit','NBT Ops 生成数据文本超过预算。');
    shared?.reserve(count,bytes);
    nodes+=count;textBytes+=bytes;
  }
  /** @param {NbtTag} item @param {number} index */
  function element(item,index) {
    if(item.type!=='list') {
      return {type:item.type==='byteArray'?'byte':item.type==='intArray'?'int':'long',value:item.value[index],existing:null};
    }
    const type=item.value.type,payload=item.value.value[index];
    // 签发分类复用已有字段扫描，读取视图不再枚举整个 Compound。
    if(type==='compound'&&singleEmptyCompound(payload)) {
      return {type:null,value:null,existing:payload['']};
    }
    return {type,value:payload,existing:null};
  }
  /** @param {unknown} value @returns {readonly NbtTag[]} */
  function readList(value) {
    const item=tag(value);
    if(!['list','byteArray','intArray','longArray'].includes(item.type)) {
      reject('nbtTypeMismatch','NBT 字段需要 ListTag 或 byte/int/long 数组。');
    }
    const cached=lists.get(item);
    if(cached)return cached;
    const length=item.type==='list'?item.value.value.length:item.value.length;
    shared?.step(length+1);
    let addedNodes=1+length,addedText=0;
    for(let index=0;index<length;index++) {
      const entry=element(item,index);
      addedText+=Buffer.byteLength(String(index),'utf8');
      if(!entry.existing) {
        addedNodes+=2;addedText+=9+Buffer.byteLength(entry.type,'utf8');
      }
    }
    reserve(addedNodes,addedText);
    /** @type {NbtTag[]} */const result=new Array(length);
    for(let index=0;index<length;index++) {
      const entry=element(item,index);
      const child=entry.existing??Object.freeze({type:entry.type,value:entry.value});
      trusted.add(child);result[index]=child;
    }
    const frozen=Object.freeze(result);lists.set(item,frozen);
    return frozen;
  }

  /** createList 的 End 元素属于硬失败；End 根仍按源端口准入。 */
  class ListEndElementError extends Error {
    /** @param {boolean} initial */
    constructor(initial) {
      super(initial?'NbtOps 不能以 EndTag 创建列表。':'生成的 NBT 列表载荷不能包含 EndTag。');
      this.name='ComponentNbtListEndError';this.code='nbtListEndElement';
      this.reason=initial?'initialEnd':'nestedEnd';
      this.javaClass=initial?'java.lang.UnsupportedOperationException':undefined;
    }
  }
  /** @param {number} length */
  function listIndexText(length) {
    let count=0,start=0,width=1,end=10;
    while(start<length) {
      shared?.step();const boundary=Math.min(length,end);
      count+=(boundary-start)*width;start=boundary;width++;end*=10;
    }
    return count;
  }
  /** @param {object} payload */
  function singleEmptyCompound(payload) {
    shared?.step();const classified=singleEmptyFields.get(payload);
    if(classified===undefined)reject('invalidNbtClassification','NBT Compound 缺少本实例的空名称签发分类。');
    return classified;
  }
  /** 只有恰好一个空名称字段的 Compound 才与 NbtOps 包装标记冲突。
   * @param {NbtTag} item */
  function listWrapperRequired(item) {
    return item.type!=='compound'||singleEmptyCompound(item.value);
  }
  /** 物化 ListCodec 的原始余项；新表示和引用预占本 Ops 的累计预算。
   * @param {readonly NbtTag[]} input @returns {NbtTag} */
  function createList(input) {
    shared?.step();
    if(types.isProxy(input)||!Array.isArray(input)||Object.getPrototypeOf(input)!==Array.prototype) {
      reject('invalidNbtList','NBT 列表物化需要普通连续数组。');
    }
    const length=input.length,indexText=listIndexText(length);
    shared?.step(length+2);
    // ownKeys 和引用快照先预占，后续数据字段读取不能执行访问器。
    const lengthDigits=indexWidth(length);
    reserve(length*2+3,indexText*3+6+lengthDigits);
    const keys=Reflect.ownKeys(input);
    if(keys.length!==length+1)reject('invalidNbtList','NBT 列表物化数组不能包含空缺或额外字段。');
    /** @type {NbtTag[]} */const prepared=new Array(length);
    let homogeneous=true;
    /** @type {string|undefined} */let firstType;
    for(let index=0;index<length;index++) {
      shared?.step(2);const descriptor=Object.getOwnPropertyDescriptor(input,String(index));
      if(!descriptor||!Object.hasOwn(descriptor,'value')) {
        reject('invalidNbtList','NBT 列表物化元素不能包含访问器。');
      }
      const item=tag(descriptor.value);
      if(item.type==='end')throw new ListEndElementError(index===0);
      if(firstType===undefined)firstType=item.type;
      else homogeneous=homogeneous&&firstType===item.type;
      prepared[index]=item;
    }
    const primitive=homogeneous&&(firstType==='byte'||firstType==='int'||firstType==='long');
    const arrayType=firstType==='byte'?'byteArray':firstType==='int'?'intArray':'longArray';
    const elementType=length===0?'end':homogeneous&&firstType!=='compound'?firstType:'compound';
    let wrappers=0,height=primitive?0:1;
    for(const item of prepared) {
      shared?.step();const childHeight=tagHeight(item);
      if(elementType==='compound'&&listWrapperRequired(item)) {
        wrappers++;height=Math.max(height,2+childHeight);
      } else if(!primitive)height=Math.max(height,1+childHeight);
    }
    if(height>nbtDataLimits.maxContainerDepth)reject('nbtDepthLimit','生成的 NBT 容器深度超过 512 层。');
    if(shared&&height>shared.limits.maxDepth-shared.usage().depth) {
      throw new ComponentDecodeBudgetError('componentDepthLimit','生成的 NBT 子树与当前递归层级超过组件解码深度预算。');
    }
    reserve((primitive?3:5)+length+wrappers*2,
      (primitive?9+arrayType.length:22+/** @type {string} */(elementType).length)+indexText);
    /** @type {any[]} */const payload=new Array(length);
    for(let index=0;index<length;index++) {
      shared?.step(3);const item=prepared[index];
      if(elementType==='compound') {
        if(listWrapperRequired(item)) {
          const wrapper=Object.create(null);
          Object.defineProperty(wrapper,'',{value:item,enumerable:true});
          shared?.step();payload[index]=Object.freeze(wrapper);
          containerHeights.set(wrapper,1+tagHeight(item));singleEmptyFields.set(wrapper,true);
        } else payload[index]=item.value;
      } else payload[index]=item.value;
    }
    shared?.step(length+4);Object.freeze(payload);
    const output=primitive
      ?Object.freeze({type:arrayType,value:payload})
      :Object.freeze({type:'list',value:Object.freeze({type:elementType,value:payload})});
    if(!primitive)containerHeights.set(output.value,height);
    trusted.add(output);return output;
  }
  /** @typedef {import('./componentJsonOps.js').ComponentJavaValue} JavaValue */
  /** @param {JavaValue['type']} type @param {any} payload @param {boolean} [reused] @returns {JavaValue} */
  function javaScalar(type,payload,reused=false) {
    const budget=requireComponentDecodeBudget(shared);
    reserve(reused?2:3,9+type.length);budget.step(3);
    return /** @type {JavaValue} */(Object.freeze({type,value:payload}));
  }
  /** NbtOps.convertTo 保留源数值宽度；数组使用对应 JavaOps primitive List。
   * @param {unknown} input @returns {JavaValue} */
  function convertToJava(input) {
    const budget=requireComponentDecodeBudget(shared),item=tag(input);
    budget.step(3);
    if(item.type==='end')return javaScalar('null',null);
    if(item.type==='string')return javaScalar('string',item.value,true);
    if(numericTypes.includes(item.type)) {
      const type=/** @type {NumericTag['type']} */(item.type);
      const payload=type==='long'?item.value:numericValue(/** @type {NumericTag} */(item));
      return javaScalar(type,payload);
    }
    const release=budget.enter();
    try {
      if(item.type==='byteArray'||item.type==='intArray'||item.type==='longArray') {
        const type=item.type==='byteArray'?'byteList':item.type==='intArray'?'intList':'longList';
        reserve(3,9+type.length);
        /** @type {(number|bigint)[]} */const result=[];
        for(const payload of item.value) {
          budget.step(2);const index=String(result.length);reserve(1,index.length);
          budget.step(2);result.push(typeof payload==='number'?(payload||0):payload);
        }
        budget.step(result.length+4);Object.freeze(result);
        return /** @type {JavaValue} */(Object.freeze({type,value:result}));
      }
      if(item.type==='list') {
        reserve(3,13);
        /** @type {JavaValue[]} */const result=[];
        for(const child of readList(item)) {
          const converted=convertToJava(child);
          budget.step();const index=String(result.length);reserve(1,index.length);
          budget.step();result.push(converted);
        }
        budget.step(result.length+4);Object.freeze(result);
        return Object.freeze({type:'list',value:result});
      }
      reserve(3,12);
      const map=readMap(item);
      /** @type {{key:string,value:JavaValue}[]} */const result=[];
      for(const key in map) {
        budget.step();if(!Object.hasOwn(map,key))continue;
        const converted=convertToJava(map[key]);
        budget.step();const index=String(result.length);reserve(4,8+index.length);
        budget.step();result.push({key,value:converted});
      }
      for(const entry of result) {budget.step(3);Object.freeze(entry);}
      budget.step(result.length+4);Object.freeze(result);
      return Object.freeze({type:'map',value:result});
    } finally {release();}
  }
  function usage() {return Object.freeze({nodes,textBytes});}
  return Object.freeze({root:snapshot.value,readString,readNumber,readBoolean,readMap,readMapEntries,readField,readCompoundString,readList,
    numberToByte,numberToShort,numberToInt,numberToLong,numberToFloat,numberToDouble,convertToJava,createList,usage});
}

