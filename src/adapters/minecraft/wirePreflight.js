import { createWireCursor, WireReadError } from './wireCursor.js';
import { readWireNbt } from './wireNbt.js';
import { compileWireSchema, selectWireField } from './wireSchema.js';

/** @typedef {ReturnType<typeof import('./wireCursor.js').createWireCursor>} WireCursor */
/** @typedef {{kind:string,[key:string]:any}} Node */
/** @typedef {{value:Record<string,any>,parent:Scope|null,slotCapture?:any}} Scope */
/** @type {WeakMap<object,Buffer>} */const capturedResults=new WeakMap();
/** @param {object} result @param {Buffer} body */
export function requireCapturedWireSlots(result,body){if(capturedResults.get(result)!==body)throw new WireReadError('foreignSlotCapture','Slot来源必须来自同一次真实预检。');return /** @type {any} */(result).slots;}
/** @typedef {{position:number,mask:number}} ByteMask */
/** @typedef {{parent:ValuePath|null,key:string|number}} ValuePath */
/** @typedef {{kind:string,[key:string]:any}} Task */

/** @param {unknown} value @param {WireCursor} cursor */
function byteLength(value,cursor) {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0 || value > cursor.remaining) throw new WireReadError('invalidLength','字节字段长度为负数或超过剩余包体。');
  return value;
}
/** @param {Node} type @returns {number|null} */
function fixedWidth(type) {
  const seen = new Set();
  let node = type;
  while (node.kind === 'ref' || node.kind === 'mapper') {
    if (seen.has(node)) return null;
    seen.add(node); node = node.kind === 'ref' ? node.target : node.type;
  }
  if (node.kind === 'bitfield') return node.bits/8;
  return /** @type {Record<string,number>} */ ({i8:1,u8:1,i16:2,u16:2,i32:4,i64:8,f32:4,f64:8,bool:1,UUID:16,void:0})[node.kind] ?? null;
}
/** @param {WireCursor} cursor */
function boolean(cursor) {
  const value = cursor.readUInt8();
  return value !== 0;
}

/**
 * 从固定公开 types 复制并编译可达描述符；不调用候选编解码器。
 * @param {{types:Record<string,any>,root:any,materialize?:boolean,captureSlots?:boolean}} options
 */
export function createWirePreflight({types,root,materialize=false,captureSlots=false}) {
  const entry = compileWireSchema(types,root);
  /** @param {Buffer} body @param {{maxSteps?:number,maxNodes?:number}} [limits] */
  function validate(body,limits) {
    const cursor = createWireCursor(body,limits);
    /** @type {any} */let result;
    /** @type {Task[]} */ const stack = [{kind:'read',type:entry,scope:null,path:null,charged:false,assign:/** @param {any} value */value=>{result=value;}}];
    /** @type {Readonly<{path:readonly (string|number)[],value:bigint,offset:number,size:number}>[]} */ const varLongs = [];
    /** @type {Readonly<{path:readonly (string|number)[],value:ReturnType<typeof readWireNbt>,offset:number,size:number}>[]} */ const nbts = [];
    /** @type {Readonly<{path:readonly (string|number)[],count:number,offset:number,size:number}>[]} */ const emptySlots = [];
    /** @type {any[]} */ const slots=[];
    /** @param {Scope|null} scope */function containingSlot(scope){for(let current=scope;current;current=current.parent)if(current.slotCapture)return current.slotCapture;return null;}
    /** @type {ByteMask|null} */ let mask = null;
    /** @param {Node} type @param {Scope|null} scope @param {(value:any)=>void} assign @param {boolean} [charged] @param {ValuePath|null} [path] */
    function read(type,scope,assign,charged=false,path=null) { stack.push({kind:'read',type,scope,assign,charged,path}); }
    /** @param {ValuePath|null} path */
    function valuePath(path) {
      let depth=0;
      for (let current=path;current;current=current.parent) {cursor.step();cursor.node();depth++;}
      const result=new Array(depth);
      for (let current=path,index=depth-1;current;current=current.parent,index--) result[index]=current.key;
      return Object.freeze(result);
    }
    /** @param {Node} node @param {Scope|null} scope */
    function count(node,scope) {
      return node.lengthKind === 'varint' ? cursor.readVarInt() : node.lengthKind === 'fixed' ? node.count : selectWireField(scope,node.path);
    }
    while (stack.length) {
      cursor.step();
      const task = /** @type {Task} */ (stack.pop());
      if (task.kind === 'container') {
        if (task.index === task.type.fields.length) { task.assign(task.scope.value); continue; }
        const field = task.type.fields[task.index++];
        stack.push(task);
        read(field.type,task.scope,value => {
          if (field.name === null) {
            if (value !== undefined && value !== null) {
              if (typeof value !== 'object' || Array.isArray(value)) throw new WireReadError('invalidAnonymousField','匿名协议字段需要容器结果。');
              for (const key of Object.keys(value)) task.scope.value[key] = value[key];
            }
          } else {
            task.scope.value[field.name] = value;
            if(captureSlots&&field.name==='data'&&typeof value==='number'){
              const owner=containingSlot(task.scope),target=valuePath(task.path);
              if(owner&&target.length===owner.path.length+2&&target.slice(0,owner.path.length).every((key,index)=>key===owner.path[index])&&target[owner.path.length]==='components'){
                const component=owner.components[/** @type {number} */(target.at(-1))];
                if(component&&component.index===target.at(-1)&&component.typeId===1)component.payload=value;
              }
            }
          }
        },false,field.name===null ? task.path : {parent:task.path,key:field.name});
        continue;
      }
      if (task.kind === 'array') {
        if (task.index === task.count) { task.assign(task.values); continue; }
        const index=task.index++;stack.push(task);
        read(task.type,task.scope,value=>{if(materialize)task.values.push(value);},true,{parent:task.path,key:index});continue;
      }
      if (task.kind === 'loop') {
        if (task.start !== undefined) {
          if (cursor.position <= task.start) throw new WireReadError('noProgress','终止数组的一项没有消费字节。');
          if (mask !== null) throw new WireReadError('invalidEquipment','装备项没有读取槽位字节。');
          if (!task.more && task.equipment) { task.assign(task.values); continue; }
        }
        const first = cursor.peekUInt8();
        if (!task.equipment && first === 255) { cursor.readUInt8(); task.assign(task.values); continue; }
        task.start = cursor.position;
        if (task.equipment) { task.more = Boolean(first & 128); mask = {position:cursor.position,mask:127}; }
        const index=task.index++;stack.push(task);read(task.type,task.scope,value=>{if(materialize)task.values.push(value);},false,{parent:task.path,key:index});continue;
      }
      let node = /** @type {Node} */ (task.type);
      while (node.kind === 'ref') { cursor.step(); node = node.target; }
      if (!task.charged) cursor.node();
      const scope = /** @type {Scope|null} */ (task.scope);
      const path = /** @type {ValuePath|null} */ (task.path);
      const assign = /** @type {(value:any)=>void} */ (task.assign);
      if(node.kind==='requiredItem') {
        read(node.type,scope,value=>{if(!value||value.itemCount<=0||value.itemId<=0)throw new WireReadError(node.errorCode,node.message);assign(value);},true,path);continue;
      }
      if (node.kind === 'slot') {
        const offset=cursor.position; const itemCount=cursor.readVarInt();
        if(materialize)cursor.node();
        const captured=captureSlots?{path:valuePath(path),offset,count:itemCount,itemId:null,components:/** @type {any[]} */([]),removals:/** @type {any[]} */([])}:null;
        const slotValue=Object.create(null);slotValue.itemCount=itemCount;
        const slotScope=captured?{value:slotValue,parent:scope,slotCapture:captured}:{value:slotValue,parent:scope};
        /** @param {any} value */const finish=value=>{
          if(captured){cursor.node(2+captured.components.length+captured.removals.length);cursor.step();slots.push(Object.freeze({...captured,itemId:value.itemId??null,size:cursor.position-offset,components:Object.freeze(captured.components.map(/** @param {any} value */value=>Object.freeze(value))),removals:Object.freeze(captured.removals.map(/** @param {any} value */value=>Object.freeze(value)))}));}
          assign(value);
        };
        if(itemCount<=0) {
          emptySlots.push(Object.freeze({path:valuePath(path),count:itemCount,offset,size:cursor.position-offset}));
          finish({itemCount:0});
        } else read(node.type,slotScope,value=>finish(Object.assign(slotScope.value,value)),true,path);
        continue;
      }
      if (node.kind === 'container') { stack.push({kind:'container',type:node,scope:{value:Object.create(null),parent:scope},path,index:0,assign}); continue; }
      if (node.kind === 'switch') {
        const key = String(selectWireField(scope,node.path));
        read(Object.hasOwn(node.fields,key) ? node.fields[key] : node.default,scope,assign,true,path); continue;
      }
      if (node.kind === 'mapper') {
        const mapperStart=cursor.position;
        read(node.type,scope,value=>{
          const known=Object.hasOwn(node.mappings,String(value));
          if(node.rejectUnknown&&!known)throw new WireReadError(node.unknownErrorCode,'严格映射使用未注册的编号。');
          const mapped=known?node.mappings[String(value)]:value;
          if(captureSlots){const owner=containingSlot(scope),target=valuePath(path);
            if(owner&&target.length===owner.path.length+3&&target.slice(0,owner.path.length).every((key,index)=>key===owner.path[index])&&['components','removeComponents'].includes(/** @type {string} */(target[owner.path.length]))&&typeof target[owner.path.length+1]==='number'&&target.at(-1)==='type'){
              cursor.node(7);(target[owner.path.length]==='components'?owner.components:owner.removals).push({index:target[owner.path.length+1],typeId:value,name:mapped,offset:mapperStart,size:cursor.position-mapperStart});
            }
          }
          assign(mapped);
        },true,path);continue;
      }
      if (node.kind === 'option') { if (boolean(cursor)) read(node.type,scope,assign,true,path); else assign(undefined); continue; }
      if (node.kind === 'array') {
        const size = cursor.count(count(node,scope)); cursor.node(size);
        const width = fixedWidth(node.type);
        if (width !== null && (!Number.isSafeInteger(size*width) || size*width > cursor.remaining)) throw new WireReadError('truncated','固定宽度集合缺少完整字段。');
        stack.push({kind:'array',type:node.type,scope,path,count:size,index:0,values:materialize?[]:undefined,assign}); continue;
      }
      if (node.kind === 'buffer' || node.kind === 'pstring') {
        const bytes = cursor.readBytes(byteLength(count(node,scope),cursor));
        assign(node.kind === 'pstring' ? bytes.toString('utf8') : materialize ? Buffer.from(bytes) : undefined); continue;
      }
      if (node.kind === 'registryEntryHolder' || node.kind === 'registryEntryHolderSet') {
        const header = cursor.readVarInt();
        if (header < 0) throw new WireReadError('invalidHolder','注册引用的头计数不能为负数。');
        if (header === 0) { if(materialize)cursor.node();read(node.kind === 'registryEntryHolder' ? node.type : node.baseType,scope,value=>assign({[node.kind === 'registryEntryHolder' ? node.otherwiseName : node.baseName]:value}),true,{parent:path,key:node.kind === 'registryEntryHolder' ? node.otherwiseName : node.baseName}); }
        else if (node.kind === 'registryEntryHolder') {if(materialize)cursor.node();assign({[node.baseName]:header-1});}
        else {
          const size = cursor.count(header-1); cursor.node(size);if(materialize)cursor.node();
          stack.push({kind:'array',type:node.type,scope,path:{parent:path,key:node.otherwiseName},count:size,index:0,values:materialize?[]:undefined,
            assign:/** @param {any} values */values=>assign(materialize?{[node.otherwiseName]:values}:undefined)});
        }
        continue;
      }
      if (node.kind === 'entityMetadataLoop' || node.kind === 'topBitSetTerminatedArray') { stack.push({kind:'loop',equipment:node.kind==='topBitSetTerminatedArray',type:node.type,scope,path,index:0,values:materialize?[]:undefined,assign}); continue; }
      if (node.kind === 'bitflags') {
        const value = cursor.readUInt8();if(materialize)cursor.node(node.flags.length+1);
        const flags = Object.create(null); flags._value = value;
        for (let index=0;index<node.flags.length;index+=1) flags[node.flags[index]] = Boolean(value & 2**index);
        assign(flags); continue;
      }
      if (node.kind === 'bitfield') {
        const bytes = cursor.readBytes(node.bits/8); let packed = 0n;
        for (const byte of bytes) packed = (packed << 8n) | BigInt(byte);
        if(materialize)cursor.node(node.fields.length);
        const value = Object.create(null); let remaining = node.bits;
        for (const field of node.fields) {
          remaining -= field.size;
          let part = (packed >> BigInt(remaining)) & ((1n << BigInt(field.size))-1n);
          if (field.signed) part = BigInt.asIntN(field.size,part);
          value[field.name] = field.size > 53 ? part : Number(part);
        }
        assign(value); continue;
      }
      let value;
      switch (node.kind) {
        case 'i8': case 'u8': {
          if (mask?.position === cursor.position) { value = cursor.readUInt8() & mask.mask; mask=null; }
          else value = node.kind === 'i8' ? cursor.readInt8() : cursor.readUInt8();
          break;
        }
        case 'i16': value=cursor.readInt16(); break;
        case 'u16': value=cursor.readUInt16(); break;
        case 'i32': value=cursor.readInt32(); break;
        case 'i64': value=cursor.readBigInt64(); break;
        case 'f32': value=cursor.readFloat32(); break;
        case 'f64': value=cursor.readFloat64(); break;
        case 'varint': value=cursor.readVarInt(); break;
        case 'particleBlockState':value=cursor.readVarInt();if(value<0)throw new WireReadError('invalidParticleBlockState','块粒子状态编号不能为负数。');break;
        case 'varlong': {
          const offset=cursor.position; value=cursor.readVarLong();
          varLongs.push(Object.freeze({path:valuePath(path),value,offset,size:cursor.position-offset})); break;
        }
        case 'bool': value=boolean(cursor); break;
        case 'UUID': {
          const bytes=cursor.readBytes(16);
          if(materialize){const hex=bytes.toString('hex');value=hex.slice(0,8)+'-'+hex.slice(8,12)+'-'+hex.slice(12,16)+'-'+hex.slice(16,20)+'-'+hex.slice(20);}break;
        }
        case 'restBuffer': {const bytes=cursor.readBytes(cursor.remaining);if(materialize)value=Buffer.from(bytes);break;}
        case 'anonymousNbt': case 'anonOptionalNbt': case 'compoundNbt': {
          const offset=cursor.position; value=readWireNbt(cursor,{optional:node.kind==='anonOptionalNbt',materialize:true,accountValues:materialize});
          if(node.kind==='compoundNbt'&&value?.type!=='compound')throw new WireReadError('invalidNbtRoot','metadata Compound字段需要Compound根。');
          nbts.push(Object.freeze({path:valuePath(path),value,offset,size:cursor.position-offset})); break;
        }
        case 'void': break;
        default: throw new WireReadError('invalidSchema','编译后的协议节点无效。');
      }
      assign(value);
    }
    cursor.expectEnd();
    const snapshot = cursor.inspect();
    const output=Object.freeze({size:snapshot.position,steps:snapshot.steps,nodes:snapshot.nodes,varLongs:Object.freeze(varLongs),nbts:Object.freeze(nbts),emptySlots:Object.freeze(emptySlots),...(captureSlots?{slots:Object.freeze(slots)}:{}),...(materialize?{value:result}:{})});
    if(captureSlots)capturedResults.set(output,body);return output;
  }
  return Object.freeze({validate});
}
