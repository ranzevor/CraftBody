import { Buffer } from 'node:buffer';
import { types as runtimeTypes } from 'node:util';
import { frameTransportLimits } from './frameTransport.js';
import { createWirePreflight } from './wirePreflight.js';
import { createWireEncoder } from './wireEncoder.js';
import { createSlotParameterValidator } from './slotParameters.js';
import { prepareAttributeWireCatalog, readAttributeWire } from './attributeWire.js';
import { validateMetadataPacket } from './metadataWire.js';
import { validateParticlePacket } from './particleWire.js';
import { prepareBorderWireCatalog } from './borderWire.js';
import { fromWirePacketParameters, toWirePacketParameters, validatePacketSemanticsCatalog } from './packetSemantics.js';
import { isNetworkItemWriteReference } from './networkItemEncoding.js';

/** @typedef {'handshaking'|'status'|'login'|'configuration'|'play'} ProtocolState */
/** @typedef {'toServer'|'toClient'} PacketDirection */
/** @typedef {{name:string,params:Record<string,any>}} NamedPacket */
/** @typedef {{createPacketBuffer:(packet:NamedPacket)=>Buffer,destroy:()=>unknown}} SerializerPort */
/** @typedef {{parsePacketBuffer:(body:Buffer)=>any,destroy:()=>unknown}} DeserializerPort */
/** @typedef {ReturnType<ReturnType<typeof createWirePreflight>['validate']>['nbts']} NbtReads */
/** @typedef {ReturnType<ReturnType<typeof createWirePreflight>['validate']>['emptySlots']} EmptySlotReads */
/** @typedef {{path:readonly (string|number)[],value:any,errorCode:string}} Replacement */
/** @typedef {{children:Map<string,ReplacementNode>,item?:Replacement}} ReplacementNode */
/** @typedef {{version:'1.21.1',state:ProtocolState,isServer:boolean,noErrorLogging?:boolean}} CodecOptions */
/** @typedef {Readonly<{disposed:true,requestsComplete:boolean,failedPorts:readonly string[]}>} DisposalSnapshot */

const states = Object.freeze(['handshaking','status','login','configuration','play']);
const directions = Object.freeze(['toServer','toClient']);
export const packetBoundaryLimits = Object.freeze({ maxBodyBytes:frameTransportLimits.maxBodyBytes, maxValueNodes:262144 });

export class PacketBoundaryError extends Error {
  /** @param {string} code @param {string} message @param {unknown} [cause] @param {DisposalSnapshot|null} [cleanup] */
  constructor(code,message,cause,cleanup=null) {super(message,{cause});this.cleanup=cleanup;this.name='PacketBoundaryError';this.code=code;}
}

/** @param {Buffer} body */
export function readPacketId(body) {
  if(runtimeTypes.isProxy(body)||!Buffer.isBuffer(body)||!ArrayBuffer.isView(body))throw new PacketBoundaryError('invalidBody','包体必须为非空且不超过上限的 Buffer。');
  const length=Reflect.get(Uint8Array.prototype,'length',body);
  if(!length||length>packetBoundaryLimits.maxBodyBytes)throw new PacketBoundaryError('invalidBody','包体必须为非空且不超过上限的 Buffer。');
  let value=0;
  for(let index=0;index<5;index++) {
    if(index>=length)throw new PacketBoundaryError('truncatedPacketId','包体缺少完整的包编号。');
    const byte=body[index];
    if(index===4&&(byte&240))throw new PacketBoundaryError('invalidPacketId','包编号超出32位 VarInt 范围。');
    value+=(byte&127)*2**(7*index);
    if(!(byte&128)) {
      if(value>2147483647)throw new PacketBoundaryError('invalidPacketId','包编号必须为非负32位整数。');
      return Object.freeze({value,size:index+1});
    }
  }
  throw new PacketBoundaryError('invalidPacketId','包编号超过五字节。');
}

/** @param {Buffer} value */
function copyBytes(value) {
  const result=Buffer.alloc(Reflect.get(Uint8Array.prototype,'length',value));
  result.set(value);
  return result;
}

/** @param {any} data @param {ProtocolState} state @param {PacketDirection} direction */
function mappings(data,state,direction) {
  if(data?.version?.minecraftVersion!=='1.21.1'||data.version.version!==767||data.version.dataVersion!==3955)throw new PacketBoundaryError('versionMismatch','包体端口只接受 Java 1.21.1 / 767 / 3955。');
  if(!states.includes(state)||!directions.includes(direction))throw new PacketBoundaryError('invalidScope','协议状态或包方向无效。');
  const types=data.protocol?.[state]?.[direction]?.types;
  const definition=types?.packet;
  if(definition?.[0]!=='container'||!Array.isArray(definition[1]))throw new PacketBoundaryError('invalidCatalog','公开包表缺少包容器。');
  const name=definition[1].find(/** @param {any} field */field=>field.name==='name');
  const params=definition[1].find(/** @param {any} field */field=>field.name==='params');
  if(name?.type?.[0]!=='mapper'||name.type[1]?.type!=='varint'||params?.type?.[0]!=='switch'||params.type[1]?.compareTo!=='name')throw new PacketBoundaryError('invalidCatalog','公开包表的编号和参数映射不匹配。');
  const declared=name.type[1].mappings;
  const fields=params.type[1].fields;
  if(!declared||typeof declared!=='object'||Array.isArray(declared)||!fields||typeof fields!=='object'||Array.isArray(fields))throw new PacketBoundaryError('invalidCatalog','公开包映射必须为对象。');
  /** @type {Map<number,string>} */const byId=new Map();
  /** @type {Map<string,number>} */const byName=new Map();
  const voidPackets=new Set();
  /** @type {Map<string,string>} */const parameterTypes=new Map();
  for(const [key,packetName] of Object.entries(declared)) {
    const id=/^(?:0x[0-9a-f]+|[0-9]+)$/i.test(key)?Number(key):NaN;
    if(!Number.isSafeInteger(id)||id<0||id>2147483647||typeof packetName!=='string'||!/^\w+$/.test(packetName)||byId.has(id)||byName.has(packetName)||!Object.hasOwn(fields,packetName)||typeof fields[packetName]!=='string'||fields[packetName]!=='void'&&!Object.hasOwn(types,fields[packetName])&&!Object.hasOwn(data.protocol.types??{},fields[packetName]))throw new PacketBoundaryError('invalidCatalog','公开包表存在无效或重复的编号、名称或参数定义。');
    byId.set(id,packetName);byName.set(packetName,id);parameterTypes.set(packetName,fields[packetName]);if(fields[packetName]==='void')voidPackets.add(packetName);
  }
  if(Object.keys(fields).length!==byId.size)throw new PacketBoundaryError('invalidCatalog','公开包名和参数定义数量不一致。');
  return {byId,byName,voidPackets,parameterTypes};
}

/** @param {Replacement[]} items */
function parameterReplacements(items) {
  /** @type {ReplacementNode} */const root={children:new Map()};
  for(const item of items) {
    if(item.path[0]!=='params'||item.path.length<2)throw new PacketBoundaryError(item.errorCode,'权威字段路径没有对应包参数。');
    let current=root;
    for(let index=1;index<item.path.length;index++) {
      if(current.item)throw new PacketBoundaryError(item.errorCode,'权威字段根路径不能互相包含。');
      const key=String(item.path[index]);
      let child=current.children.get(key);
      if(!child){child={children:new Map()};current.children.set(key,child);}
      current=child;
    }
    if(current.item||current.children.size)throw new PacketBoundaryError(item.errorCode,'权威字段根路径重复或相互包含。');
    current.item=item;
  }
  return root;
}

/** @param {unknown} value @param {NbtReads} [nbts] @param {EmptySlotReads} [emptySlots] @param {ReturnType<typeof import('./networkItemEncoding.js').createNetworkItemEncoding>['writer']} [itemWriter] */
function copyValue(value,nbts=[],emptySlots=[],itemWriter) {
  let nodes=0;
  let bytes=0;
  const items=[...nbts.map(item=>({path:item.path,value:item.value,errorCode:'invalidNbtPath'})),...emptySlots.map(item=>({path:item.path,value:{itemCount:0},errorCode:'invalidSlotPath'}))];
  const replaced=new Set();
  const replacements=items.length?parameterReplacements(items):null;
  const active=new WeakSet();
  /** @typedef {{source:object,target:any,keys:string[],cursor:number,replacements:ReplacementNode|null}} Frame */
  /** @param {any} item @param {ReplacementNode|null} [selection] @returns {{value:any,frame:Frame|null}} */
  function allocate(item,selection=null) {
    if(selection?.item){item=selection.item.value;replaced.add(selection.item);selection=null;}
    if(++nodes>packetBoundaryLimits.maxValueNodes)throw new PacketBoundaryError('valueLimit','包参数的节点数量超过上限。');
    if(runtimeTypes.isProxy(item))throw new PacketBoundaryError('invalidValue','包参数不能包含代理对象。');
    if(isNetworkItemWriteReference(item)) {
      if(!itemWriter)throw new PacketBoundaryError('unboundItemWriter','物品编码引用缺少当前连接写端。');
      return {value:itemWriter.preserve(item),frame:null};
    }
    if(item===null||item===undefined||['boolean','number','bigint'].includes(typeof item))return {value:item,frame:null};
    if(typeof item==='string') {bytes+=Buffer.byteLength(item,'utf8');if(bytes>packetBoundaryLimits.maxBodyBytes)throw new PacketBoundaryError('valueLimit','包参数字节超过上限。');return {value:item,frame:null};}
    if(Buffer.isBuffer(item)) {if(!ArrayBuffer.isView(item))throw new PacketBoundaryError('invalidValue','包参数字节必须为有效 Buffer。');bytes+=Reflect.get(Uint8Array.prototype,'length',item);if(bytes>packetBoundaryLimits.maxBodyBytes)throw new PacketBoundaryError('valueLimit','包参数字节超过上限。');return {value:copyBytes(item),frame:null};}
    if(typeof item!=='object'||active.has(item))throw new PacketBoundaryError('invalidValue','包参数包含不支持的值或循环引用。');
    const prototype=Object.getPrototypeOf(item);
    const array=Array.isArray(item);
    if(array&&item.length>packetBoundaryLimits.maxValueNodes)throw new PacketBoundaryError('valueLimit','数组长度超过节点上限。');
    let signedBigInt=false;
    if(array&&prototype!==Array.prototype) {
      if(!prototype||runtimeTypes.isProxy(prototype))throw new PacketBoundaryError('invalidValue','包参数包含未适配的数组原型。');
      const constructorDescriptor=Object.getOwnPropertyDescriptor(prototype,'constructor');
      const constructor=constructorDescriptor&&Object.hasOwn(constructorDescriptor,'value')?constructorDescriptor.value:undefined;
      if(typeof constructor!=='function'||runtimeTypes.isProxy(constructor)||Object.getOwnPropertyDescriptor(constructor,'name')?.value!=='SignedBigInt'||Object.getOwnPropertyDescriptor(constructor,'prototype')?.value!==prototype||Object.getPrototypeOf(prototype)!==Array.prototype)throw new PacketBoundaryError('invalidValue','包参数包含未适配的数组原型。');
      signedBigInt=true;
    }
    if(!array&&prototype!==Object.prototype&&prototype!==null)throw new PacketBoundaryError('invalidValue','包参数包含未适配的对象类型。');
    const ownKeys=Reflect.ownKeys(item);
    if(ownKeys.some(key=>typeof key!=='string'))throw new PacketBoundaryError('invalidValue','包参数不能包含符号字段。');
    const keys=/** @type {string[]} */(ownKeys);
    if(signedBigInt) {
      const parts=[Object.getOwnPropertyDescriptor(item,'0'),Object.getOwnPropertyDescriptor(item,'1')];
      if(item.length!==2||!parts.every(part=>part&&Object.hasOwn(part,'value')&&typeof part.value==='number'&&Number.isInteger(part.value)&&part.value>=-2147483648&&part.value<=2147483647))throw new PacketBoundaryError('invalidI64','i64 必须包含完整的高低32位。');
      if(keys.length!==3||keys[0]!=='0'||keys[1]!=='1'||keys[2]!=='length')throw new PacketBoundaryError('invalidValue','i64 数组不能包含额外字段。');
      return {value:BigInt.asIntN(64,(BigInt(parts[0]?.value)<<32n)|BigInt(parts[1]?.value>>>0)),frame:null};
    }
    if(array) {
      if(keys.length!==item.length+1||keys[item.length]!=='length'||keys.some((key,index)=>index<item.length&&key!==String(index)))throw new PacketBoundaryError('invalidValue','数组必须为连续且没有额外字段的序列。');
      keys.pop();
    }
    if(nodes+keys.length>packetBoundaryLimits.maxValueNodes)throw new PacketBoundaryError('valueLimit','包参数的节点数量超过上限。');
    active.add(item);
    /** @type {any} */const target=array?[]:{};
    return {value:target,frame:{source:item,target,keys,cursor:0,replacements:selection}};
  }
  const root=allocate(value,replacements);
  /** @type {Frame[]} */const stack=root.frame?[root.frame]:[];
  while(stack.length) {
    const frame=stack[stack.length-1];
    if(frame.cursor===frame.keys.length) {active.delete(frame.source);stack.pop();continue;}
    const key=frame.keys[frame.cursor++];
    const descriptor=Object.getOwnPropertyDescriptor(frame.source,key);
    const selection=frame.replacements?.children.get(key)??null;
    if(!descriptor||!selection?.item&&!Object.hasOwn(descriptor,'value'))throw new PacketBoundaryError('invalidValue','包参数不能包含存取器。');
    // 权威子树在遍历候选值之前替换，避免空物品残留字段及 NBT 文本损失。
    const child=allocate(selection?.item?undefined:descriptor.value,selection);
    if(key==='__proto__')Object.defineProperty(frame.target,key,{value:child.value,enumerable:true,writable:true,configurable:true});
    else frame.target[key]=child.value;
    if(child.frame)stack.push(child.frame);
  }
  for(const item of items)if(!replaced.has(item))throw new PacketBoundaryError(item.errorCode,'解码结果缺少权威字段的容器或根字段。');
  return root.value;
}

/** 比较已隔离物化的线值，Compound键序不参与相等判定。 @param {any} left @param {any} right */
function sameWireValues(left,right) {
  const stack=[[left,right]];let nodes=0;
  while(stack.length) {
    if(++nodes>packetBoundaryLimits.maxValueNodes)throw new PacketBoundaryError('valueLimit','编码参数比较的节点数量超过上限。');
    const [expected,actual]=/** @type {any[]} */(stack.pop());
    if(Object.is(expected,actual))continue;
    if(expected===null||actual===null||typeof expected!=='object'||typeof actual!=='object')return false;
    if(Buffer.isBuffer(expected)||Buffer.isBuffer(actual)) {
      if(!Buffer.isBuffer(expected)||!Buffer.isBuffer(actual)||!expected.equals(actual))return false;
      continue;
    }
    if(Array.isArray(expected)!==Array.isArray(actual)||Array.isArray(expected)&&expected.length!==actual.length)return false;
    const keys=Object.keys(expected);if(keys.length!==Object.keys(actual).length)return false;
    for(const key of keys) {if(!Object.hasOwn(actual,key))return false;stack.push([expected[key],actual[key]]);}
  }
  return true;
}

/** @param {Record<string,any>} params @param {{path:readonly (string|number)[]}} item @param {string} [code] */
function parameterField(params,item,code='invalidVarLong') {
  const path=item.path;
  if(path[0]!=='params'||path.length<2)throw new PacketBoundaryError(code,'权威字段路径没有对应包参数。');
  let parent=params;
  for(let index=1;index<path.length-1;index++) {
    if(!parent||typeof parent!=='object'||!Object.hasOwn(parent,path[index]))throw new PacketBoundaryError(code,'权威字段的容器路径缺失。');
    parent=parent[path[index]];
  }
  const key=path[path.length-1];
  if(!parent||typeof parent!=='object'||!Object.hasOwn(parent,key))throw new PacketBoundaryError(code,'权威字段缺失。');
  return {parent,key};
}

/**
 * @param {{state:ProtocolState,direction:PacketDirection,data:any,createSerializer?:(options:CodecOptions)=>SerializerPort,createDeserializer?:(options:CodecOptions)=>DeserializerPort,slotSources?:ReturnType<typeof import('./networkItemSources.js').createNetworkItemSources>}} options
 */
export function createPacketBoundary({state,direction,data,createSerializer,createDeserializer,slotSources}) {
  const catalog=mappings(data,state,direction);
  let types={...data.protocol.types,...data.protocol[state][direction].types};
  const attributeType=catalog.parameterTypes.get('entity_update_attributes');
  const attributeScope=state==='play'&&direction==='toClient'&&attributeType!==undefined;
  const metadataType=state==='play'&&direction==='toClient'?catalog.parameterTypes.get('entity_metadata'):undefined;
  /** @type {Map<string,ReturnType<typeof createWirePreflight>>} */const directFields=new Map();
  /** @type {ReturnType<typeof createWirePreflight>} */let fields;
  try {
    validatePacketSemanticsCatalog(state,direction,types,attributeType);
    if(attributeScope)types=prepareAttributeWireCatalog(types,attributeType);
    if(state==='play'&&direction==='toClient') {
      const borders=prepareBorderWireCatalog(types,catalog.parameterTypes);types=borders.types;
      for(const [name,root] of borders.roots)directFields.set(name,createWirePreflight({types,root,materialize:true}));
    }
    fields=createWirePreflight({types,root:'packet',materialize:createDeserializer===undefined,captureSlots:slotSources!==undefined});
    if(metadataType!==undefined)validateMetadataPacket(types,metadataType);
    if(state==='play'&&direction==='toClient')for(const name of ['entity_metadata','world_particles','explosion','declare_recipes',
      'open_window','open_horse_window','craft_progress_bar','close_window']) {
      const root=catalog.parameterTypes.get(name);if(root!==undefined) {
        if(name==='world_particles'||name==='explosion')validateParticlePacket(types,root,name);
        directFields.set(name,name==='declare_recipes'?(createDeserializer===undefined?fields:
          createWirePreflight({types,root:'packet',materialize:true,captureSlots:slotSources!==undefined})):
          createWirePreflight({types,root,materialize:true}));
      }
    }
  }catch(error){throw new PacketBoundaryError('invalidCatalog','公开包表字段描述符无效。',error);}
  if(createSerializer!==undefined&&typeof createSerializer!=='function'||createDeserializer!==undefined&&typeof createDeserializer!=='function')throw new PacketBoundaryError('invalidFactory','可选包体编解码工厂必须可调用。');
  let disposed=false;
  /** @type {SerializerPort|null} */let serializer=null;
  /** @type {DeserializerPort|null} */let deserializer=null;
  /** @type {ReturnType<typeof createSlotParameterValidator>|null} */let slotValidator=null;
  /** @type {ReturnType<typeof createWireEncoder>|null} */let referenceEncoder=null;
  /** @type {Readonly<{disposed:true,requestsComplete:boolean,failedPorts:readonly string[]}>|null} */let disposal=null;
  function dispose() {
    if(disposal)return disposal;
    disposed=true;
    /** @type {string[]} */const failedPorts=[];
    disposal=Object.freeze({disposed:true,requestsComplete:false,failedPorts:Object.freeze([])});
    referenceEncoder?.dispose();
    for(const [name,port] of /** @type {const} */([['serializer',serializer],['deserializer',deserializer]])) {
      try {const result=port?.destroy();if(result&&typeof /** @type {any} */(result).then==='function'){failedPorts.push(name);void Promise.resolve(result).catch(()=>{});}}catch{failedPorts.push(name);}
    }
    disposal=Object.freeze({disposed:true,requestsComplete:true,failedPorts:Object.freeze(failedPorts)});
    return disposal;
  }
  try {
    if(createSerializer===undefined) {
      const encoder=createWireEncoder({types,root:'packet',itemWriter:slotSources?.itemWriter});
      serializer={createPacketBuffer:packet=>encoder.encode(packet),destroy:()=>encoder.dispose()};
    } else {
      slotValidator=createSlotParameterValidator({types,root:'packet',itemWriter:slotSources?.itemWriter});
      if(directFields.size)referenceEncoder=createWireEncoder({types,root:'packet',itemWriter:slotSources?.itemWriter});
      serializer=createSerializer({version:'1.21.1',state,isServer:direction==='toClient'});
    }
    if(createDeserializer!==undefined)deserializer=createDeserializer({version:'1.21.1',state,isServer:direction==='toServer',noErrorLogging:true});
    if(typeof serializer?.createPacketBuffer!=='function'||typeof serializer.destroy!=='function'||createDeserializer!==undefined&&
       (typeof deserializer?.parsePacketBuffer!=='function'||typeof deserializer.destroy!=='function'))throw new TypeError('公开编解码端口形状无效。');
  }catch(error){const cleanup=dispose();throw new PacketBoundaryError('codecConstruction','包体编解码端口创建失败。',error,cleanup);}
  function current() {if(disposed)throw new PacketBoundaryError('disposed','包体端口已关闭。');}
  /** @param {Buffer} body */
  function decode(body) {
    current();
    const id=readPacketId(body);
    const input=copyBytes(body);
    const expected=catalog.byId.get(id.value);
    if(!expected)throw new PacketBoundaryError('unknownPacketId','当前状态和方向没有该包编号。');
    const direct=directFields.get(expected);
    if(direct) {
      let decoded;
      const recipe=expected==='declare_recipes';
      try {decoded=direct.validate(recipe?input:input.subarray(id.size));}catch(error){throw new PacketBoundaryError('fieldPreflight','包字段读取失败。',error);}
      const params=copyValue(recipe?decoded.value.params:decoded.value);
      let slotCapture=null;
      if(slotSources&&['entity_metadata','declare_recipes'].includes(expected)) {
        let validated;
        try {validated=recipe?decoded:fields.validate(input);}catch(error){throw new PacketBoundaryError('fieldPreflight','物品来源包字段读取失败。',error);}
        slotCapture=slotSources.capture(validated,input,state,direction,expected);
        slotSources.project(slotCapture,params);
      }
      current();
      const packet=Object.freeze({data:Object.freeze({name:expected,params}),metadata:Object.freeze({size:input.length}),packetId:id.value,state,direction});
      slotSources?.bindPacket(slotCapture,/** @type {import('./protocolLifecycle.js').IncomingPacket} */(packet));return packet;
    }
    /** @type {ReturnType<typeof fields.validate>} */let validated;
    try {validated=fields.validate(input);}catch(error){throw new PacketBoundaryError('fieldPreflight','包体字段未通过独立预检。',error);}
    const slotCapture=slotSources?.capture(validated,input,state,direction,expected)??null;
    if(attributeScope&&expected==='entity_update_attributes') {
      let attribute;
      try {attribute=readAttributeWire(input,id.value);}catch(error){throw new PacketBoundaryError('fieldPreflight','属性包字段读取失败。',error);}
      let params=copyValue(attribute.params);
      try {params=fromWirePacketParameters(state,direction,expected,params);}catch(error){throw new PacketBoundaryError('packetSemantics','入站包字段不符合 Java 1.21.1 语义。',error);}
      current();
      return Object.freeze({data:Object.freeze({name:expected,params}),metadata:Object.freeze({size:attribute.size}),packetId:id.value,state,direction});
    }
    let parsed;
    if(deserializer===null) {
      // 自有物化结果已完成严格消费、Slot和NBT归一，不借用外部候选对象。
      parsed={data:validated.value,metadata:{size:validated.size}};
    } else {
      // 仅适配候选解析副本；同长度零 VarInt 保持全部后续字段偏移。
      for(const item of validated.emptySlots)if(item.count<0) {
        input.fill(128,item.offset,item.offset+item.size-1);
        input[item.offset+item.size-1]=0;
      }
      try {parsed=deserializer.parsePacketBuffer(input);}catch(error){throw new PacketBoundaryError('decodeFailed','包体解析失败。',error);}
    }
    current();
    if(parsed?.data?.name!==expected)throw new PacketBoundaryError('packetNameMismatch','解码包名与当前包编号不一致。');
    if(!Number.isSafeInteger(parsed?.metadata?.size)||parsed.metadata.size!==input.length)throw new PacketBoundaryError('incompleteConsumption','包体未被完整消费。');
    const rawParams=catalog.voidPackets.has(expected)&&parsed.data.params===undefined?{}:parsed.data.params;
    if(runtimeTypes.isProxy(rawParams))throw new PacketBoundaryError('invalidValue','包参数不能包含代理对象。');
    if(!rawParams||typeof rawParams!=='object'||Array.isArray(rawParams))throw new PacketBoundaryError('invalidParameters','解码包参数必须为对象。');
    let params=copyValue(rawParams,validated.nbts,validated.emptySlots);
    if(catalog.voidPackets.has(expected)&&Object.keys(params).length)throw new PacketBoundaryError('invalidParameters','void 包不能包含参数字段。');
    for(const item of validated.varLongs) {
      const {parent,key}=parameterField(params,item);
      if(typeof parent[key]!=='bigint'&&!(typeof parent[key]==='number'&&Number.isInteger(parent[key])))throw new PacketBoundaryError('invalidVarLong','解码 VarLong 没有整数结果。');
      parent[key]=item.value;
    }
    try {params=fromWirePacketParameters(state,direction,expected,params);}catch(error){throw new PacketBoundaryError('packetSemantics','入站包字段不符合 Java 1.21.1 语义。',error);}
    slotSources?.project(slotCapture,params);
    current();
    const packet=Object.freeze({data:Object.freeze({name:expected,params}),metadata:Object.freeze({size:input.length}),packetId:id.value,state,direction});
    slotSources?.bindPacket(slotCapture,/** @type {import('./protocolLifecycle.js').IncomingPacket} */(packet));return packet;
  }
  /** @param {NamedPacket} packet */
  function encode(packet) {
    current();
    if(runtimeTypes.isProxy(packet))throw new PacketBoundaryError('invalidValue','具名包不能为代理对象。');
    if(!packet||Object.getPrototypeOf(packet)!==Object.prototype||Reflect.ownKeys(packet).some(key=>!['name','params'].includes(/** @type {string} */(key))))throw new PacketBoundaryError('unknownPacketName','具名包必须为只含名称和参数的普通对象。');
    const name=Object.getOwnPropertyDescriptor(packet,'name');
    const params=Object.getOwnPropertyDescriptor(packet,'params');
    if(name&&!Object.hasOwn(name,'value')||params&&!Object.hasOwn(params,'value'))throw new PacketBoundaryError('invalidValue','具名包不能包含存取器。');
    if(!name||!catalog.byName.has(name.value))throw new PacketBoundaryError('unknownPacketName','当前状态和方向没有该具名包。');
    if(runtimeTypes.isProxy(params?.value))throw new PacketBoundaryError('invalidValue','包参数不能包含代理对象。');
    if(!params?.value||typeof params.value!=='object'||Array.isArray(params.value))throw new PacketBoundaryError('invalidParameters','编码包参数必须为对象。');
    const packetParams=copyValue(params.value,[],[],slotSources?.itemWriter);
    let wireParams;
    try {wireParams=toWirePacketParameters(state,direction,name.value,copyValue(packetParams,[],[],slotSources?.itemWriter));}catch(error){throw new PacketBoundaryError('packetSemantics','出站包参数不符合 Java 1.21.1 语义。',error);}
    const value={name:name.value,params:wireParams};
    const attributeRequested=attributeScope&&value.name==='entity_update_attributes'?copyValue(wireParams):null;
    current();
    if(catalog.voidPackets.has(value.name)&&Object.keys(value.params).length)throw new PacketBoundaryError('invalidParameters','void 包不能包含参数字段。');
    const expectedId=catalog.byName.get(value.name);
    let result;
    /** @type {ReturnType<ReturnType<typeof createSlotParameterValidator>['validate']>|null} */let requestedEmptySlots=null;
    const direct=directFields.get(value.name);
    let directRequested=null;
    try {
      requestedEmptySlots=slotValidator?.validate(value)??null;
      // 候选回调前独立生成归一参数；参考树不与候选参数共享对象。
      if(direct&&referenceEncoder) {
        const reference=referenceEncoder.encode(value),referenceId=readPacketId(reference);
        const validated=direct.validate(value.name==='declare_recipes'?reference:reference.subarray(referenceId.size));
        directRequested=copyValue(value.name==='declare_recipes'?validated.value.params:validated.value);
      }
      result=serializer?.createPacketBuffer(value);
    }catch(error){throw new PacketBoundaryError('encodeFailed','包体编码失败。',error);}
    current();
    const id=readPacketId(/** @type {Buffer} */(result));
    if(expectedId!==id.value)throw new PacketBoundaryError('packetIdMismatch','编码包编号与请求名称不一致。');
    const output=copyBytes(/** @type {Buffer} */(result));
    /** @type {ReturnType<typeof fields.validate>} */let validated;
    try {validated=fields.validate(output);}catch(error){throw new PacketBoundaryError('fieldPreflight','编码产物字段未通过独立预检。',error);}
    if(direct&&directRequested!==null) {
      let actual;
      try {
        const checked=direct.validate(value.name==='declare_recipes'?output:output.subarray(id.size));
        actual=copyValue(value.name==='declare_recipes'?checked.value.params:checked.value);
      }catch(error){throw new PacketBoundaryError('fieldPreflight','编码产物字段读取失败。',error);}
      if(!sameWireValues(directRequested,actual))throw new PacketBoundaryError('packetParameterMismatch','编码产物与自有线序归一后的请求不一致。');
    }
    if(attributeRequested) {
      let attribute;
      try {attribute=readAttributeWire(output,/** @type {number} */(expectedId));}catch(error){throw new PacketBoundaryError('fieldPreflight','属性编码产物读取失败。',error);}
      const properties=attribute.params.properties;
      if(attribute.operationReads.some(item=>item.raw<0||item.raw>2||item.size!==1)||attribute.params.entityId!==attributeRequested.entityId||
        properties.length!==attributeRequested.properties.length||properties.some((property,index)=>{
          const requested=attributeRequested.properties[index];
          return property.key!==requested.key||!Object.is(property.value,requested.value)||property.modifiers.length!==requested.modifiers.length||
            property.modifiers.some((modifier,item)=>{
              const expected=requested.modifiers[item];
              return modifier.uuid!==expected.uuid||!Object.is(modifier.amount,expected.amount)||modifier.operation!==expected.operation;
            });
        }))throw new PacketBoundaryError('attributeMismatch','属性编码产物与规范请求不一致。');
    }
    if(requestedEmptySlots) {
      const paths=new Set(validated.emptySlots.map(item=>JSON.stringify(item.path)));
      if(paths.size!==requestedEmptySlots.length||requestedEmptySlots.some(path=>!paths.has(JSON.stringify(path))))throw new PacketBoundaryError('slotMismatch','编码产物改变了空物品路径。');
    }
    for(const item of validated.emptySlots) {
      const {parent,key}=parameterField(packetParams,item,'invalidSlotPath');
      const requested=parent[key];
      if(isNetworkItemWriteReference(requested)&&slotSources?.itemWriter.count(requested)===0)continue;
      if(item.size!==1||item.count!==0||!requested||typeof requested!=='object'||Array.isArray(requested)||Reflect.ownKeys(requested).length!==1||requested.itemCount!==0)throw new PacketBoundaryError('slotMismatch','空物品编码与规范请求不一致。');
    }
    for(const item of validated.varLongs) {
      const {parent,key}=parameterField(packetParams,item);
      const requested=parent[key];
      if(typeof requested!=='bigint'&&!(typeof requested==='number'&&Number.isSafeInteger(requested))||BigInt(requested)!==item.value)throw new PacketBoundaryError('varLongMismatch','编码 VarLong 与请求的64位整数不一致。');
    }
    current();
    return output;
  }
  return Object.freeze({encode,decode,dispose,inspect:()=>Object.freeze({state,direction,version:'1.21.1',packetCount:catalog.byId.size,disposed,failedPorts:disposal?.failedPorts??Object.freeze([])})});
}
