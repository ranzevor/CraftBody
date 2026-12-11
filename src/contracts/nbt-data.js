import { Buffer } from 'node:buffer';
import { types } from 'node:util';
import { requireDecodeWorkBudget } from './decode-work-budget.js';

/** @typedef {import('./decode-work-budget.js').DecodeWorkBudget} DecodeWorkBudget */

/** @typedef {{type:string,value:any}} NbtData */
/** @typedef {{nodes:number,textBytes:number}} NbtUsage */
/** @typedef {{rootTypes?:readonly string[],maxNodes?:number,maxTextBytes?:number}} NbtSnapshotOptions */

export const nbtDataLimits = Object.freeze({
  maxNodes:262144,
  maxTextBytes:2097151,
  maxObjectDepth:2048,
  maxContainerDepth:512,
});
const names = Object.freeze(['end','byte','short','int','long','float','double','byteArray','string','list','compound','intArray','longArray']);

export class NbtDataError extends Error {
  /** @param {string} code @param {string} message */
  constructor(code,message) {super(message);this.name='NbtDataError';this.code=code;}
}

/** @param {string} code @param {string} message @returns {never} */
function reject(code,message) {throw new NbtDataError(code,message);}

/** @param {any} value @param {boolean} [array] @param {string} [code] @param {DecodeWorkBudget|null} [work] */
function keysOf(value,array=false,code='invalidNbtData',work=null) {
  work?.step();
  if(!value||typeof value!=='object'||types.isProxy(value)
    ||Object.getPrototypeOf(value)!==(array?Array.prototype:Object.prototype)
      &&!(Object.getPrototypeOf(value)===null&&!array)||Array.isArray(value)!==array) {
    reject(code,'NBT 数据必须使用普通数据对象与连续数组。');
  }
  if(array)work?.requireRemaining(value.length+1);
  const keys=Reflect.ownKeys(value);
  work?.requireRemaining(keys.length);
  if(array&&(value.length>nbtDataLimits.maxNodes||keys.length!==value.length+1||keys[value.length]!=='length')) {
    reject(code,'NBT 数组必须连续且不含额外字段。');
  }
  for(let index=0;index<keys.length;index++) {
    work?.step();
    const key=keys[index];
    if(typeof key!=='string')reject(code,'NBT 数据不能包含符号字段。');
    if(array&&index<value.length&&key!==String(index))reject(code,'NBT 数组必须连续且不含额外字段。');
    const field=Object.getOwnPropertyDescriptor(value,key);
    if(!field||!Object.hasOwn(field,'value'))reject(code,'NBT 数据不能包含访问器。');
  }
  if(array)keys.pop();
  return /** @type {string[]} */(keys);
}

/** @param {any} value @param {string[]} expected @param {DecodeWorkBudget|null} [work] */
function exactFields(value,expected,work=null) {
  const keys=keysOf(value,false,'invalidNbtData',work);
  if(keys.length!==expected.length||expected.some(key=>!Object.hasOwn(value,key))) {
    reject('invalidNbtTag','NBT 标签缺少必要字段或包含额外字段。');
  }
}

/** @param {NbtSnapshotOptions} options */
function readOptions(options) {
  const keys=keysOf(options,false,'invalidNbtLimits');
  if(keys.some(key=>!['rootTypes','maxNodes','maxTextBytes'].includes(key))) {
    reject('invalidNbtLimits','NBT 快照选项包含未知字段。');
  }
  /** @param {'maxNodes'|'maxTextBytes'} name */
  function limit(name) {
    const value=Object.hasOwn(options,name)?Object.getOwnPropertyDescriptor(options,name)?.value:nbtDataLimits[name];
    if(typeof value!=='number'||!Number.isSafeInteger(value)||value<0||value>nbtDataLimits[name]) {
      reject('invalidNbtLimits','NBT 快照预算必须为固定上限以内的非负安全整数。');
    }
    return /** @type {number} */(value);
  }
  const maxNodes=limit('maxNodes');
  const maxTextBytes=limit('maxTextBytes');
  const rootTypes=Object.hasOwn(options,'rootTypes')?Object.getOwnPropertyDescriptor(options,'rootTypes')?.value:['compound'];
  if(!rootTypes||typeof rootTypes!=='object'||types.isProxy(rootTypes)||!Array.isArray(rootTypes)
    ||Object.getPrototypeOf(rootTypes)!==Array.prototype||rootTypes.length<1||rootTypes.length>names.length) {
    reject('invalidNbtLimits','NBT 根类型需要非空合法类型数组。');
  }
  const rootKeys=keysOf(rootTypes,true,'invalidNbtLimits');
  const accepted=new Set();
  for(const key of rootKeys) {
    const type=Object.getOwnPropertyDescriptor(rootTypes,key)?.value;
    if(typeof type!=='string'||!names.includes(type)||accepted.has(type)) {
      reject('invalidNbtLimits','NBT 根类型必须为互不重复的合法类型名称。');
    }
    accepted.add(type);
  }
  return {maxNodes,maxTextBytes,rootTypes:accepted};
}

/** @param {number} value @param {number} min @param {number} max */
function integer(value,min,max) {
  if(typeof value!=='number'||!Number.isInteger(value)||value<min||value>max) {
    reject('invalidNbtTag','NBT 整数超出相应有符号范围。');
  }
}

/** @param {any} value */
function signedLong(value) {
  if(typeof value!=='bigint'||BigInt.asIntN(64,value)!==value) {
    reject('invalidNbtTag','NBT long 必须保留完整 signed64 整数。');
  }
}

/** @param {NbtData} root @param {Set<string>} rootTypes @param {DecodeWorkBudget|null} work */
function validateNbt(root,rootTypes,work) {
  exactFields(root,['type','value'],work);
  if(typeof root.type!=='string'||!rootTypes.has(root.type)) {
    reject('invalidNbtTag','NBT 根类型不在调用方接受的范围内。');
  }
  if(root.type==='end') {
    if(root.value!==undefined)reject('invalidNbtTag','NBT 结束根必须保留 undefined 载荷。');
    return;
  }
  /** @type {{type:string|number,value:any,depth:number}[]} */
  const stack=[{type:root.type,value:root.value,depth:0}];
  while(stack.length) {
    work?.step();
    const {type,value,depth}=/** @type {NonNullable<ReturnType<typeof stack.pop>>} */(stack.pop());
    switch(type) {
      case 'byte': integer(value,-128,127); break;
      case 'short': integer(value,-32768,32767); break;
      case 'int': integer(value,-2147483648,2147483647); break;
      case 'long': signedLong(value); break;
      case 'float': case 'double':
        if(typeof value!=='number')reject('invalidNbtTag','NBT 浮点载荷必须为数值。');
        break;
      case 'string':
        if(typeof value!=='string')reject('invalidNbtTag','NBT 文本载荷必须为字符串。');
        break;
      case 'byteArray': case 'intArray': case 'longArray':
        keysOf(value,true,'invalidNbtData',work);
        for(const element of value) {
          work?.step();
          if(type==='longArray')signedLong(element);
          else integer(element,type==='byteArray'?-128:-2147483648,type==='byteArray'?127:2147483647);
        }
        break;
      case 'compound':
        if(depth>=nbtDataLimits.maxContainerDepth)reject('nbtDepthLimit','NBT 容器嵌套超过 512 层。');
        for(const key of keysOf(value,false,'invalidNbtData',work)) {
          work?.step();
          const tag=value[key];exactFields(tag,['type','value'],work);
          stack.push({type:tag.type,value:tag.value,depth:depth+1});
        }
        break;
      case 'list': {
        if(depth>=nbtDataLimits.maxContainerDepth)reject('nbtDepthLimit','NBT 容器嵌套超过 512 层。');
        exactFields(value,['type','value'],work);keysOf(value.value,true,'invalidNbtData',work);
        const elementType=value.type;
        if(typeof elementType!=='string'&&!Number.isInteger(elementType)
          ||typeof elementType==='number'&&(elementType<0||elementType>255)
          ||typeof elementType==='string'&&!names.includes(elementType)) {
          reject('invalidNbtTag','NBT 列表元素类型无效。');
        }
        if(value.value.length&&(typeof elementType!=='string'||elementType==='end')) {
          reject('invalidNbtTag','非空 NBT 列表需要有效的载荷类型。');
        }
        for(const element of value.value) {
          work?.step();stack.push({type:elementType,value:element,depth:depth+1});
        }
        break;
      }
      default: reject('invalidNbtTag','NBT 载荷类型无效。');
    }
  }
}

/**
 * 完整验证后返回独立冻结树；UTF-8 预算包含自有字段名及文本值，数组 length 不计费。
 * float/double 保留输入数值，不归一化 NaN、无穷值、负零或精度；undefined 仅用于显式准入的 End 根载荷。
 * @param {unknown} source
 * @param {NbtSnapshotOptions} [options]
 * @param {unknown} [workBudget]
 * @returns {Readonly<{value:NbtData,usage:Readonly<NbtUsage>}>}
 */
export function snapshotNbtData(source,options={},workBudget) {
  const limits=readOptions(options);
  const work=workBudget===undefined?null:requireDecodeWorkBudget(workBudget);
  let nodes=0;let textBytes=0;
  const active=new WeakSet();
  /** @typedef {{source:any,target:any,keys:string[],index:number,depth:number}} Frame */
  /** @param {any} item @param {number} depth @param {boolean} [allowEndValue] @returns {{value:any,frame:Frame|null}} */
  function allocate(item,depth,allowEndValue=false) {
    if(++nodes>limits.maxNodes)reject('nbtNodeLimit','NBT 数据节点超过调用方预算。');
    if(types.isProxy(item))reject('invalidNbtData','NBT 数据不能包含代理对象。');
    if(typeof item==='string') {
      textBytes+=Buffer.byteLength(item,'utf8');
      if(textBytes>limits.maxTextBytes)reject('nbtTextLimit','NBT 数据文本超过调用方预算。');
      return {value:item,frame:null};
    }
    if(typeof item==='number'||typeof item==='bigint')return {value:item,frame:null};
    if(item===undefined) {
      if(allowEndValue)return {value:item,frame:null};
      reject('invalidNbtData','NBT 数据不能包含未定义载荷。');
    }
    if(depth>nbtDataLimits.maxObjectDepth||active.has(item)) {
      reject('nbtDepthLimit','NBT 数据循环引用或嵌套超过上限。');
    }
    const array=Array.isArray(item);const keys=keysOf(item,array,'invalidNbtData',work);
    if(nodes+keys.length>limits.maxNodes)reject('nbtNodeLimit','NBT 数据节点超过调用方预算。');
    for(const key of keys) {
      work?.step();
      textBytes+=Buffer.byteLength(key,'utf8');
      if(textBytes>limits.maxTextBytes)reject('nbtTextLimit','NBT 数据文本超过调用方预算。');
    }
    active.add(item);
    return {value:array?[]:{},frame:{source:item,target:null,keys,index:0,depth}};
  }
  work?.step();
  const root=allocate(source,0);
  const mayEndRoot=root.frame!==null&&limits.rootTypes.has('end')&&root.frame.keys.length===2
    &&root.frame.keys.includes('type')&&root.frame.keys.includes('value');
  if(mayEndRoot)work?.step();
  const allowEndRoot=mayEndRoot&&Object.getOwnPropertyDescriptor(root.frame?.source,'type')?.value==='end';
  if(root.frame)root.frame.target=root.value;
  /** @type {Frame[]} */const stack=root.frame?[root.frame]:[];
  while(stack.length) {
    const frame=stack[stack.length-1];
    if(frame.index===frame.keys.length) {
      Object.freeze(frame.target);active.delete(frame.source);stack.pop();continue;
    }
    const key=frame.keys[frame.index++];
    work?.step();
    const child=allocate(Object.getOwnPropertyDescriptor(frame.source,key)?.value,frame.depth+1,
      allowEndRoot&&frame===root.frame&&key==='value');
    Object.defineProperty(frame.target,key,{value:child.value,enumerable:true,writable:false,configurable:false});
    if(child.frame){child.frame.target=child.value;stack.push(child.frame);}
  }
  validateNbt(root.value,limits.rootTypes,work);
  return Object.freeze({value:root.value,usage:Object.freeze({nodes,textBytes})});
}
