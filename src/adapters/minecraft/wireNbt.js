import { types } from 'node:util';
import { requireComponentDecodeBudget,ComponentDecodeBudgetError } from './componentDecodeBudget.js';
import { createWireCursor, WireReadError } from './wireCursor.js';
import { readWireMutf8 } from './wireMutf8.js';

/** @typedef {ReturnType<typeof import('./wireCursor.js').createWireCursor>} WireCursor */
/** @typedef {{type:string,value:any}} NbtTag */
/** @typedef {import('./componentDecodeBudget.js').ComponentDecodeBudget} Budget */
/** @typedef {{budget:Budget,exits:(()=>void)[]}} Context */
/** @typedef {{kind:'compound',value:Record<string,NbtTag>|undefined,keys?:string[]}|{kind:'list',elementType:number,remaining:number,value:any[]|undefined}} NbtContainer */
/** @type {WeakMap<object,Budget>} */const roots=new WeakMap();
/** @type {WeakMap<object,Readonly<{keys:readonly string[],budget:Budget,kind:'java-default-put-only'}>>} */const origins=new WeakMap();
/** @param {unknown} value @param {unknown} [sharedBudget] */
export function isParsedComponentWireNbtSource(value,sharedBudget){
 if(!value||typeof value!=='object'||types.isProxy(value))return false;
 const sourceBudget=roots.get(value);if(sourceBudget&&sharedBudget!==undefined&&sourceBudget!==requireComponentDecodeBudget(sharedBudget))throw new ComponentDecodeBudgetError('foreignWireNbtOrigin','wire根需要同一解析预算。');return Boolean(sourceBudget);
}
/** @param {unknown} value @param {unknown} sharedBudget */
export function readComponentWireNbtCompoundOrigin(value,sharedBudget){const budget=requireComponentDecodeBudget(sharedBudget);budget.step();if(!value||typeof value!=='object'||types.isProxy(value))return undefined;const origin=origins.get(value);if(origin&&origin.budget!==budget)throw new ComponentDecodeBudgetError('foreignWireNbtOrigin','wire来源需要同一解析预算。');return origin;}
/** @param {Budget|undefined} budget @param {number} index */
function indexBytes(budget,index){let digits=1;budget?.step();for(let n=index;n>=10;n=Math.floor(n/10)){budget?.step();digits++;}return digits;}
/** 完整匿名wire根；无cursor、回调或外部顺序注入。 @param {import('node:buffer').Buffer} bytes @param {unknown} sharedBudget */
export function readComponentWireNbt(bytes,sharedBudget){
 const budget=requireComponentDecodeBudget(sharedBudget);
 // 固定cursor/上下文开销预占；实例Buffer方法不参与读取。
 const cursor=createWireCursor(bytes,undefined,budget);
 budget.reserve(3,11);const context={budget,exits:/** @type {(()=>void)[]} */([])};
 try {
  const result=readNbt(cursor,{materialize:true},context);cursor.expectEnd();
  if(!result)throw new WireReadError('invalidNbtRoot','缺少匿名NBT根。');
  // 仅遍历本解析器私有创建的数据；所有节点已完成，尾字节检查在根签发前。
  budget.reserve(2,1);const stack=[result];
  while(stack.length){budget.step();const value=stack.pop();if(!value||typeof value!=='object')continue;
   for(const key in value){budget.step();if(!Object.hasOwn(value,key))continue;const child=/** @type {any} */(value)[key];if(child&&typeof child==='object'){budget.reserve(1,indexBytes(budget,stack.length));stack.push(child);}}
   Object.freeze(value);
  }
  budget.reserve(1,0);roots.set(result,budget);return result;
 } finally {while(context.exits.length)context.exits.pop()?.();}
}

/** @typedef {{type:number,assign:(value:any)=>void}} Payload */

const maxNbtContainerDepth = 512;
const scalarWidths = Object.freeze([0, 1, 2, 4, 8, 4, 8]);
const tagNames = Object.freeze(['end','byte','short','int','long','float','double','byteArray','string','list','compound','intArray','longArray']);

/** @param {number} type */
function requirePayloadType(type) {
  if (!Number.isInteger(type) || type < 1 || type > 12) {
    throw new WireReadError('invalidNbtTag', 'NBT 载荷类型必须在 1 至 12 之间。');
  }
}

/** @param {WireCursor} cursor @param {number} type */
function readScalar(cursor, type) {
  switch (type) {
    case 1: return cursor.readInt8();
    case 2: return cursor.readInt16();
    case 3: return cursor.readInt32();
    case 4: return cursor.readBigInt64();
    case 5: return cursor.readFloat32();
    case 6: return cursor.readFloat64();
    default: throw new WireReadError('invalidNbtTag', 'NBT 标量类型无效。');
  }
}

/** @param {WireCursor} cursor @param {number} count @param {number} type @param {boolean} materialize @param {Context} [context] */
function fixedElements(cursor, count, type, materialize, context) {
  const width = scalarWidths[type];
  const length = count * width;
  if (!Number.isSafeInteger(length) || length > cursor.remaining) {
    throw new WireReadError('truncated', 'NBT 固定长度元素缺少完整载荷。');
  }
  cursor.node(count);
  cursor.step(count);
  const bytes = cursor.readBytes(length);
  if (!materialize) return undefined;
  let indices=0;if(context)for(let i=0;i<count;i++)indices+=indexBytes(context.budget,i);
  context?.budget.reserve(count+1,indices);const result = new Array(count);
  for (let index = 0; index < count; index += 1) {
    const offset = index * width;
    switch (type) {
      case 1: result[index] = bytes.readInt8(offset); break;
      case 2: result[index] = bytes.readInt16BE(offset); break;
      case 3: result[index] = bytes.readInt32BE(offset); break;
      case 4: result[index] = bytes.readBigInt64BE(offset); break;
      case 5: result[index] = bytes.readFloatBE(offset); break;
      case 6: result[index] = bytes.readDoubleBE(offset); break;
    }
  }
  return result;
}

/**
 * 两种模式均验证 Java modified UTF8；物化结果使用独立树，不引用包体。
 * 根 00 的领域必需性由包归约器判定。
 * @param {WireCursor} cursor
 * @param {{optional?:boolean,materialize?:boolean,accountValues?:boolean}} [options]
 * @returns {NbtTag|undefined}
 */
export function readWireNbt(cursor, options = {}) {return readNbt(cursor,options);}
/** @param {WireCursor} cursor @param {{optional?:boolean,materialize?:boolean,accountValues?:boolean}} options @param {Context} [context] @returns {NbtTag|undefined} */
function readNbt(cursor, options, context) {
  const budget=context?.budget;
  /** @param {number} nodes @param {number} [text] */const charge=(nodes,text=0)=>budget?.reserve(nodes,text);
  function enter(){if(context){charge(1,indexBytes(budget,context.exits.length));const leave=context.budget.enter();context.exits.push(leave);}}
  function leave(){context?.exits.pop()?.();}
  const materialize = options.materialize === true;
  /** @param {number} amount */
  function reserve(amount) {if(materialize&&options.accountValues)cursor.node(amount);}
  const rootType = cursor.readUInt8();
  if (rootType === 0) {if(materialize&&!options.optional)charge(3,12);if(materialize&&!options.optional)reserve(3);return materialize && !options.optional ? { type:'end', value:undefined } : undefined;}
  requirePayloadType(rootType);reserve(3);charge(3,9+tagNames[rootType].length);
  /** @type {NbtTag|undefined} */
  const result = materialize ? { type:tagNames[rootType], value:undefined } : undefined;
  charge(5,10);
  /** @type {NbtContainer[]} */
  const containers = [];
  /** @type {Payload|null} */
  let next = { type:rootType, assign:value => { if (result) result.value = value; } };
  while (next !== null || containers.length) {
    cursor.step();
    if (next !== null) {
      const { type, assign } = next;
      next = null;
      cursor.node();
      if (type <= 6) {
        if (materialize) assign(readScalar(cursor, type));
        else cursor.skip(scalarWidths[type]);
        continue;
      }
      if (type === 7) {
        const length = cursor.readInt32();
        if (length < 0) throw new WireReadError('invalidCount', 'NBT 字节数组长度不能为负数。');
        assign(fixedElements(cursor, length, 1, materialize,context));
        continue;
      }
      if (type === 8) {
        const value = readWireMutf8(cursor,budget);
        if (materialize) assign(value);
        continue;
      }
      if (type === 9 || type === 10) {
        // Java 1.21.1 仅在 List/Compound 入口计深度，空容器也计入。
        if (containers.length >= maxNbtContainerDepth) {
          throw new WireReadError('nbtDepthLimit', 'NBT 容器嵌套超过 Java 1.21.1 的 512 层上限。');
        }
        if (type === 10) {
          charge(7,21+indexBytes(budget,containers.length));enter();
          const value = materialize ? {} : undefined;
          assign(value);
          containers.push(context?{kind:'compound',value,keys:[]}:{kind:'compound',value});
          continue;
        }
        const elementType = cursor.readUInt8();
        const count = cursor.count(cursor.readInt32());
        // 空列表不加载元素，保留任意 u8 类型的官方读取语义。
        if (count !== 0) {
          if (elementType === 0) throw new WireReadError('invalidNbtList', '非空 NBT 列表不能使用结束类型作为元素。');
          requirePayloadType(elementType);
        }
        reserve(3);charge(4,9+(tagNames[elementType]?.length??0));enter();
        const value = materialize ? { type:tagNames[elementType] ?? elementType, value:/** @type {any[]} */([]) } : undefined;
        if (count > 0 && elementType <= 6) {
          const elements = fixedElements(cursor, count, elementType, materialize,context);
          if (value) value.value = /** @type {any[]} */(elements);
        } else if (count > 0) {
          charge(6,33+indexBytes(budget,containers.length));containers.push({ kind:'list', elementType, remaining:count, value:value?.value });
        }
        assign(value);if(count===0||elementType<=6)leave();
        continue;
      }
      const count = cursor.count(cursor.readInt32());
      assign(fixedElements(cursor, count, type === 11 ? 3 : 4, materialize,context));
      continue;
    }
    const container = containers[containers.length - 1];
    if (container.kind === 'list') {
      if (container.remaining === 0) {containers.pop();leave();}
      else {
        charge(3,10);if(container.value)charge(1,indexBytes(budget,container.value.length));container.remaining -= 1;
        next = { type:container.elementType, assign:value => { container.value?.push(value); } };
      }
      continue;
    }
    const type = cursor.readUInt8();
    if (type === 0) {
      if(context&&container.value&&container.keys){charge(4,34);origins.set(container.value,Object.freeze({keys:Object.freeze(container.keys),budget:context.budget,kind:'java-default-put-only'}));}
      containers.pop();leave();
    }
    else {
      requirePayloadType(type);
      const name = readWireMutf8(cursor,budget);
      reserve(3);charge(6,19+tagNames[type].length);
      if(container.value&&!Object.hasOwn(container.value,name)){charge(1,0);if(container.keys){charge(1,indexBytes(budget,container.keys.length));container.keys.push(name);}}
      const tag = materialize ? { type:tagNames[type], value:undefined } : undefined;
      if (container.value && tag) Object.defineProperty(container.value, name, { value:tag, enumerable:true, writable:true, configurable:true });
      next = { type, assign:value => { if (tag) tag.value = value; } };
    }
  }
  return result;
}
