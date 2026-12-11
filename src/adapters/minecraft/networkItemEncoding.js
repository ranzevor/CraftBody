import { Buffer } from 'node:buffer';
import { types } from 'node:util';
import { requireComponentDecodeBudget } from './componentDecodeBudget.js';
import { createWireCursor } from './wireCursor.js';

/** @typedef {import('../../contracts/player-inventory.js').InventoryScope} Scope */
/** @typedef {ReturnType<typeof import('./wireWriter.js').createWireWriter>} Writer */
/** @type {WeakMap<object,{owner:object,source:object,count:number}>} */const references=new WeakMap();
/** @type {WeakSet<object>} */const writers=new WeakSet();

/** @param {unknown} value @returns {ReturnType<typeof createNetworkItemEncoding>['writer']} */
export function requireNetworkItemWriter(value) {
  if(!value||typeof value!=='object'||types.isProxy(value)||!writers.has(value))throw new TypeError('物品写端需要当前来源模块签发。');
  return /** @type {ReturnType<typeof createNetworkItemEncoding>['writer']} */(value);
}

/** @param {unknown} value */
export function isNetworkItemWriteReference(value) {
  return !!value&&typeof value==='object'&&!types.isProxy(value)&&references.has(value);
}

/** 捕获端仅交给网络来源桥，写端仅交给同连接的包编码器。
 * @param {{isCurrent:(scope:Scope)=>boolean}} options */
export function createNetworkItemEncoding({isCurrent}) {
  if(typeof isCurrent!=='function')throw new TypeError('物品编码需要当前连接校验。');
  const owner=Object.freeze({});
  /** @type {WeakMap<object,{scope:Scope,tail:Buffer}>} */const sources=new WeakMap();
  /** @param {unknown} value */
  function requireReference(value) {
    if(!isNetworkItemWriteReference(value))throw new TypeError('物品编码需要已签发的引用。');
    const reference=references.get(/** @type {object} */(value));
    if(!reference||reference.owner!==owner)throw new TypeError('物品编码引用不属于当前连接。');
    const source=sources.get(reference.source);
    if(!source||isCurrent(source.scope)!==true)throw new TypeError('物品编码来源已经失效。');
    return {reference,source};
  }
  /** @param {Buffer} bytes @param {unknown} sharedBudget @param {Scope} scope */
  function capture(bytes,sharedBudget,scope) {
    const budget=requireComponentDecodeBudget(sharedBudget);
    if(types.isProxy(bytes)||!Buffer.isBuffer(bytes)||bytes.length<4||bytes.length>2097151)
      throw new TypeError('物品编码捕获需要完整且有界的非空Slot。');
    if(isCurrent(scope)!==true)throw new TypeError('物品编码捕获来源已经失效。');
    const cursor=createWireCursor(bytes,{},budget),count=cursor.readVarInt();
    if(count<1||cursor.remaining<3)throw new TypeError('物品编码捕获需要非空完整Slot。');
    const tailBytes=cursor.remaining;budget.reserve(4,tailBytes);
    const tail=Buffer.alloc(tailBytes);bytes.copy(tail,0,cursor.position);
    const token=Object.freeze({});sources.set(token,{scope,tail});return token;
  }
  /** @param {object} source @param {number} count */
  function reference(source,count) {
    const data=sources.get(source);
    if(!data||isCurrent(data.scope)!==true)throw new TypeError('物品编码来源已经失效。');
    if(!Number.isInteger(count)||count<0||count>2147483647)throw new TypeError('物品编码数量需要非负signed32。');
    const value=Object.freeze({});references.set(value,{owner,source,count});return value;
  }
  /** @param {unknown} value */
  function preserve(value) {requireReference(value);return value;}
  /** @param {unknown} value @param {Writer} writer */
  function write(value,writer) {
    const {reference,source}=requireReference(value);
    writer.writeVarInt(reference.count);
    if(reference.count!==0)writer.writeBytes(source.tail);
  }
  /** @param {unknown} value */
  function count(value) {return requireReference(value).reference.count;}
  const writer=Object.freeze({preserve,write,count});writers.add(writer);
  return Object.freeze({capture,reference,writer});
}
