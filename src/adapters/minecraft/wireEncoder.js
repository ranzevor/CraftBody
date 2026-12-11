import { Buffer } from 'node:buffer';
import { types as runtimeTypes } from 'node:util';
import { compileWireSchema, selectWireField } from './wireSchema.js';
import { createWireWriter, WireWriteError, wireWriterLimits } from './wireWriter.js';
import { writeWireNbt } from './wireNbtWriter.js';
import { isNetworkItemWriteReference, requireNetworkItemWriter } from './networkItemEncoding.js';

/** @typedef {import('./wireSchema.js').WireSchemaNode} Node */
/** @typedef {import('./wireSchema.js').WireScope} Scope */
/** @typedef {{kind:string,[key:string]:any}} Task */
/** @typedef {ReturnType<typeof createWireWriter>} Writer */

/** @param {string} code @param {string} message @returns {never} */
function fail(code,message) {throw new WireWriteError(code,message);}
/** @param {any} value */
function object(value) {
  if(!value||typeof value!=='object'||runtimeTypes.isProxy(value)||Array.isArray(value)||Buffer.isBuffer(value)||(Object.getPrototypeOf(value)!==Object.prototype&&Object.getPrototypeOf(value)!==null))fail('invalidValue','协议容器需要普通对象。');
  return /** @type {Record<string,any>} */(value);
}
/** @param {Record<string,any>} value @param {string} key */
function own(value,key) {return Object.getOwnPropertyDescriptor(value,key)?.value;}
/** @param {any} value @returns {number} */
function bufferLength(value) {
  if(!Buffer.isBuffer(value)||!ArrayBuffer.isView(value))fail('invalidValue','协议字节字段需要Buffer。');
  return Reflect.get(Uint8Array.prototype,'length',value);
}
/** @param {any} value @param {Writer} writer */
function sourceGraph(value,writer) {
  /** @type {Task[]} */const stack=[{kind:'value',value}];
  const active=new WeakSet();let nodes=0;let bytes=0;
  while(stack.length) {
    writer.step();const task=/** @type {Task} */(stack.pop());
    if(task.kind==='exit') {active.delete(task.value);continue;}
    if(++nodes>wireWriterLimits.maxNodes)fail('valueLimit','编码参数节点超过上限。');
    const item=task.value;
    if(runtimeTypes.isProxy(item))fail('invalidValue','编码参数不能包含Proxy。');
    if(item===undefined||item===null||['boolean','number','bigint'].includes(typeof item))continue;
    if(typeof item==='string'||Buffer.isBuffer(item)) {
      bytes+=typeof item==='string'?Buffer.byteLength(item,'utf8'):bufferLength(item);
      if(bytes>wireWriterLimits.maxBodyBytes)fail('valueLimit','编码参数字节超过上限。');continue;
    }
    if(typeof item!=='object'||active.has(item))fail('invalidValue','编码参数包含循环或不支持的值。');
    if(Array.isArray(item)) {if(Object.getPrototypeOf(item)!==Array.prototype)fail('invalidValue','编码数组需要普通数组。');if(item.length>wireWriterLimits.maxNodes)fail('valueLimit','编码数组长度超过上限。');}
    else object(item);
    const keys=Reflect.ownKeys(item);
    if(Array.isArray(item)) {
      if(keys.length!==item.length+1||keys.some((key,index)=>index<item.length?key!==String(index):key!=='length'))fail('invalidValue','编码数组必须连续且没有额外字段。');
      keys.pop();
    }
    if(nodes+keys.length>wireWriterLimits.maxNodes)fail('valueLimit','编码参数字段超过上限。');
    active.add(item);stack.push({kind:'exit',value:item});
    for(let index=keys.length-1;index>=0;index--) {
      const key=keys[index];
      if(typeof key!=='string')fail('invalidValue','编码对象不能包含Symbol字段。');
      bytes+=Buffer.byteLength(key,'utf8');if(bytes>wireWriterLimits.maxBodyBytes)fail('valueLimit','编码参数字段字节超过上限。');
      const descriptor=Object.getOwnPropertyDescriptor(item,key);
      if(!descriptor||!Object.hasOwn(descriptor,'value'))fail('invalidValue','编码参数不能包含存取器。');
      stack.push({kind:'value',value:descriptor.value});
    }
  }
}
/** @param {Scope|null} scope @param {readonly string[]} path */
function selected(scope,path) {
  try{return selectWireField(scope,path);}catch(error){throw new WireWriteError('missingSelector','编码条件引用了尚未读取的字段。',error);}
}
/** @param {any} value @param {number} min @param {number} max */
function integer(value,min,max) {
  if(typeof value!=='number'||!Number.isSafeInteger(value)||value<min||value>max)fail('invalidInteger','整数值超出协议字段范围。');
  return /** @type {number} */(value);
}
/** @param {Writer} writer @param {any} value */
function pstring(writer,value) {
  if(typeof value!=='string'||/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(value))fail('invalidString','字符串需要可无损编码的UTF-8文本。');
  const size=Buffer.byteLength(value,'utf8');if(size>writer.remaining)fail('bodyLimit','字符串超过剩余包体容量。');
  writer.writeVarInt(size);writer.writeBytes(Buffer.from(value,'utf8'));
}
/** @param {Writer} writer @param {any} value */
function uuid(writer,value) {
  if(typeof value!=='string'||!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(value))fail('invalidUuid','UUID需要完整的标准十六进制形式。');
  writer.writeBytes(Buffer.from(value.replaceAll('-',''),'hex'));
}

/** @param {{types:Record<string,any>,root:any,itemWriter?:ReturnType<typeof import('./networkItemEncoding.js').createNetworkItemEncoding>['writer']}} options */
export function createWireEncoder({types,root,itemWriter}) {
  if(itemWriter!==undefined)requireNetworkItemWriter(itemWriter);
  const entry=compileWireSchema(types,root);let disposed=false;
  /** @param {any} input @param {{maxSteps?:number,maxNodes?:number}} [limits] */
  function encode(input,limits) {
    if(disposed)fail('disposed','包体编码器已关闭。');
    const writer=createWireWriter(limits);sourceGraph(input,writer);
    /** @type {Task[]} */const stack=[{kind:'write',type:entry,value:input,scope:null,charged:false,assign:()=>{}}];
    /** @param {Node} type @param {any} value @param {Scope|null} scope @param {(value:any)=>void} assign @param {boolean} [charged] @param {boolean} [anonymous] */
    function write(type,value,scope,assign,charged=false,anonymous=false) {stack.push({kind:'write',type,value,scope,assign,charged,anonymous});}
    /** @param {Node} type @param {Scope|null} scope @param {number} size */
    function length(type,scope,size) {
      if(type.lengthKind==='varint')writer.writeVarInt(size);
      else if((type.lengthKind==='fixed'?type.count:selected(scope,type.path))!==size)fail('countMismatch','集合长度与声明计数不一致。');
    }
    while(stack.length) {
      writer.step();const task=/** @type {Task} */(stack.pop());
      if(task.kind==='container') {
        if(task.index===task.type.fields.length) {task.assign(task.scope.value);continue;}
        const field=task.type.fields[task.index++];stack.push(task);
        const value=field.name===null?task.value:own(task.value,field.name);
        write(field.type,value,task.scope,normalized=>{
          if(field.name===null) {if(normalized!==undefined&&normalized!==null){object(normalized);for(const key of Object.keys(normalized))task.scope.value[key]=normalized[key];}}
          else task.scope.value[field.name]=normalized;
        },false,field.name===null);continue;
      }
      if(task.kind==='array') {
        if(task.index===task.value.length) {task.assign(task.value);continue;}
        const index=task.index++;stack.push(task);write(task.type,task.value[index],task.scope,()=>{},true);continue;
      }
      if(task.kind==='loop') {
        if(task.start!==undefined) {
          if(writer.position<=task.start)fail('noProgress','终止数组的一项没有编码字节。');
          if(task.equipment)writer.patchUInt8(task.start,integer(task.value[task.index-1].slot,0,127)|(task.index<task.value.length?128:0));
        }
        if(task.index===task.value.length) {if(!task.equipment)writer.writeUInt8(255);task.assign(task.value);continue;}
        const value=object(task.value[task.index++]);
        if(task.equipment)integer(own(value,'slot'),0,127);else integer(own(value,'key'),0,254);
        task.start=writer.position;stack.push(task);write(task.type,value,task.scope,()=>{},true);continue;
      }
      let node=/** @type {Node} */(task.type);while(node.kind==='ref'){writer.step();node=node.target;}
      if(!task.charged)writer.node();
      const scope=/** @type {Scope|null} */(task.scope);const value=task.value;const assign=/** @type {(value:any)=>void} */(task.assign);
      if(node.kind==='slot') {
        if(isNetworkItemWriteReference(value)) {
          if(!itemWriter)fail('unboundItemWriter','物品编码器没有当前连接写端。');
          itemWriter.write(value,writer);assign(value);continue;
        }
        const slot=object(value);const itemCount=integer(own(slot,'itemCount'),0,2147483647);
        if(itemCount===0&&Reflect.ownKeys(slot).some(key=>key!=='itemCount'))fail('invalidSlot','空物品只接受 itemCount=0。');
        writer.writeVarInt(itemCount);
        const slotScope={value:Object.assign(Object.create(null),{itemCount}),parent:scope};
        if(itemCount===0)assign(slotScope.value);
        else write(node.type,slot,slotScope,normalized=>assign(Object.assign(slotScope.value,normalized)),true);
        continue;
      }
      if(node.kind==='container') {stack.push({kind:'container',type:node,value:object(value),scope:{value:Object.create(null),parent:scope},index:0,assign});continue;}
      if(node.kind==='switch') {
        const selector=selected(scope,node.path);
        if(selector!==null&&!['string','number','boolean','bigint','undefined'].includes(typeof selector))fail('invalidSelector','条件字段需要标量值。');
        const key=String(selector);write(Object.hasOwn(node.fields,key)?node.fields[key]:node.default,value,scope,assign,true,task.anonymous);continue;
      }
      if(node.kind==='requiredItem') {
        const item=object(value);
        if(!Number.isInteger(item.itemCount)||item.itemCount<=0||item.itemCount>2147483647||!Number.isInteger(item.itemId)||item.itemId<=0||item.itemId>2147483647)fail(node.errorCode,node.message);
        write(node.type,item,scope,assign,true,task.anonymous);continue;
      }
      if(node.kind==='mapper') {
        if(node.rejectUnknown&&!(typeof value==='number'&&Number.isInteger(value)&&Object.hasOwn(node.mappings,String(value)))
          &&!(typeof value==='string'&&Object.values(node.mappings).includes(value)))fail(node.unknownErrorCode,'严格映射使用未注册的编号或名称。');
        if(!['string','number','boolean'].includes(typeof value))fail('invalidMapping','映射字段需要标量值。');
        let encoded=value;let mapped=value;
        const entries=Object.entries(node.mappings);const match=entries.find(([,target])=>target===value);
        if(match) {encoded=/^-?[0-9]+$/.test(match[0])?Number(match[0]):match[0];mapped=match[1];}
        else if(Object.hasOwn(node.mappings,String(value)))mapped=node.mappings[String(value)];
        else if(typeof value==='string')fail('invalidMapping','映射字段没有该名称。');
        write(node.type,encoded,scope,()=>assign(mapped),true,task.anonymous);continue;
      }
      if(node.kind==='option') {const present=value!==undefined&&value!==null;writer.writeBoolean(present);if(present)write(node.type,value,scope,assign,true,task.anonymous);else assign(undefined);continue;}
      if(node.kind==='array') {
        if(!Array.isArray(value))fail('invalidValue','协议数组需要连续数组。');
        const size=writer.count(value.length);writer.node(size);length(node,scope,size);
        stack.push({kind:'array',type:node.type,value,scope,index:0,assign});continue;
      }
      if(node.kind==='buffer') {
        if(!Buffer.isBuffer(value))fail('invalidValue','协议字节字段需要Buffer。');
        length(node,scope,bufferLength(value));writer.writeBytes(value);assign(value);continue;
      }
      if(node.kind==='pstring') {pstring(writer,value);assign(value);continue;}
      if(node.kind==='registryEntryHolder') {
        const holder=object(value);const id=own(holder,node.baseName);const inline=own(holder,node.otherwiseName);
        if(id!==undefined&&inline!==undefined)fail('invalidHolder','注册引用不能同时包含编号与内联值。');
        if(id!==undefined) {writer.writeVarInt(integer(id,0,2147483646)+1);assign({[node.baseName]:id});}
        else {if(inline===undefined||inline===null)fail('invalidHolder','注册引用缺少编号或内联值。');writer.writeVarInt(0);write(node.type,inline,scope,normalized=>assign({[node.otherwiseName]:normalized}),true);}
        continue;
      }
      if(node.kind==='registryEntryHolderSet') {
        const holder=object(value);const name=own(holder,node.baseName);const ids=own(holder,node.otherwiseName);
        if(name!==undefined&&ids!==undefined)fail('invalidHolder','注册集合不能同时包含标签与编号列表。');
        if(name!==undefined) {writer.writeVarInt(0);write(node.baseType,name,scope,normalized=>assign({[node.baseName]:normalized}),true);}
        else {if(!Array.isArray(ids))fail('invalidHolder','注册集合缺少标签或编号列表。');const size=writer.count(ids.length);writer.node(size);writer.writeVarInt(size+1);stack.push({kind:'array',type:node.type,value:ids,scope,index:0,assign:()=>assign({[node.otherwiseName]:ids})});}
        continue;
      }
      if(node.kind==='entityMetadataLoop'||node.kind==='topBitSetTerminatedArray') {
        if(!Array.isArray(value)||node.kind==='topBitSetTerminatedArray'&&!value.length)fail('invalidValue','终止数组需要合法项序列，装备数组至少一项。');
        writer.node(writer.count(value.length));stack.push({kind:'loop',equipment:node.kind==='topBitSetTerminatedArray',type:node.type,value,scope,index:0,assign});continue;
      }
      if(node.kind==='bitflags') {
        const flags=object(value);let bits=own(flags,'_value');
        if(bits===undefined) {bits=0;for(let index=0;index<node.flags.length;index++) {const flag=own(flags,node.flags[index]);if(flag!==undefined&&typeof flag!=='boolean')fail('invalidValue','位标记需要布尔值。');if(flag)bits|=2**index;}}
        bits=integer(bits,0,255);const normalized=Object.create(null);normalized._value=bits;
        for(let index=0;index<node.flags.length;index++) {const flag=Boolean(bits&2**index);const requested=own(flags,node.flags[index]);if(requested!==undefined&&requested!==flag)fail('flagMismatch','位标记与原始位值不一致。');normalized[node.flags[index]]=flag;}
        writer.writeUInt8(bits);assign(normalized);continue;
      }
      if(node.kind==='bitfield') {
        const fields=object(value);const normalized=Object.create(null);let bits=0n;
        for(const field of node.fields) {
          const part=own(fields,field.name);let integerValue;
          if(typeof part==='bigint')integerValue=part;else if(typeof part==='number'&&Number.isSafeInteger(part))integerValue=BigInt(part);else fail('invalidInteger','位字段需要精确整数。');
          const width=BigInt(field.size);const min=field.signed?-(1n<<(width-1n)):0n;const max=field.signed?(1n<<(width-1n))-1n:(1n<<width)-1n;
          if(integerValue<min||integerValue>max)fail('invalidInteger','位字段整数超出声明宽度。');
          bits=(bits<<width)|BigInt.asUintN(field.size,integerValue);normalized[field.name]=field.size>53?integerValue:Number(integerValue);
        }
        const bytes=Buffer.alloc(node.bits/8);for(let index=bytes.length-1;index>=0;index--){bytes[index]=Number(bits&255n);bits>>=8n;}
        writer.writeBytes(bytes);assign(normalized);continue;
      }
      switch(node.kind) {
        case 'i8':writer.writeInt8(value);break;case 'u8':writer.writeUInt8(value);break;
        case 'i16':writer.writeInt16(value);break;case 'u16':writer.writeUInt16(value);break;
        case 'i32':writer.writeInt32(value);break;case 'i64':writer.writeBigInt64(value);break;
        case 'f32':writer.writeFloat32(value);break;case 'f64':writer.writeFloat64(value);break;
        case 'particleBlockState':if(typeof value!=='number'||!Number.isInteger(value)||value<0||value>2147483647)fail('invalidParticleBlockState','块粒子状态需要非负signed32编号。');writer.writeVarInt(value);break;
        case 'varint':writer.writeVarInt(value);break;case 'varlong':writer.writeVarLong(value);break;
        case 'bool':writer.writeBoolean(value);break;case 'UUID':uuid(writer,value);break;
        case 'restBuffer':if(!Buffer.isBuffer(value))fail('invalidValue','剩余载荷需要Buffer。');writer.writeBytes(value);break;
        case 'compoundNbt':if(!value||value.type!=='compound')fail('invalidNbtRoot','metadata Compound字段需要Compound根。');writeWireNbt(writer,value,{optional:false});break;
        case 'anonymousNbt':writeWireNbt(writer,value,{optional:false});break;
        case 'anonOptionalNbt':writeWireNbt(writer,value,{optional:true});break;
        case 'void':if(!task.anonymous&&value!==undefined&&value!==null&&!(typeof value==='object'&&!Array.isArray(value)&&!Buffer.isBuffer(value)&&Reflect.ownKeys(value).length===0))fail('unexpectedValue','无载荷分支不能包含值。');break;
        default:fail('invalidSchema','编码描述符无效。');
      }
      assign(node.kind==='void'?undefined:value);
    }
    return writer.finish();
  }
  return Object.freeze({encode,dispose:()=>{disposed=true;},inspect:()=>Object.freeze({disposed})});
}
