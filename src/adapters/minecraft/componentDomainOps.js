import { types } from 'node:util';
import { createComponentJsonOps } from './componentJsonOps.js';
import { createComponentNbtOps } from './componentNbtOps.js';
import { requireComponentDecodeBudget } from './componentDecodeBudget.js';
import { createComponentCodecControl } from './componentCodecControl.js';

/** @typedef {ReturnType<typeof createComponentDomainOps>} ComponentDomainOps */
/** @type {WeakSet<object>} */const issued=new WeakSet();

/** JSON源树沿原签发预算读取，NBT源树在同预算下建立隔离快照；领域不接受外来Ops方法。
 * @param {'json'|'nbt'} kind @param {unknown} source @param {unknown} sharedBudget */
export function createComponentDomainOps(kind,source,sharedBudget) {
  if(kind!=='json'&&kind!=='nbt')throw new TypeError('组件领域源需要 JSON 或 NBT。');
  const budget=requireComponentDecodeBudget(sharedBudget),control=createComponentCodecControl(budget);
  budget.step();
  const sourceOps=kind==='json'?createComponentJsonOps(source,budget):createComponentNbtOps(source,{},budget);
  /** @template T @param {()=>T} read @returns {T} */
  function typed(read) {return kind==='nbt'?control.nbt(read):control.attempt(read);}
  /** @param {unknown} input */
  function readString(input) {return typed(()=>sourceOps.readString(input));}
  /** @param {unknown} input */
  function readBoolean(input) {return typed(()=>sourceOps.readBoolean(input));}
  /** @param {unknown} input */
  function readNumber(input) {return typed(()=>sourceOps.readNumber(input));}
  /** @param {unknown} input */
  function readMap(input) {return typed(()=>sourceOps.readMap(input));}
  /** 同Ops真实MapLike遇见序；NBT未知来源为硬能力缺口。 @param {unknown} input */
  function readMapEntries(input) {return typed(()=>kind==='json'?/** @type {ReturnType<typeof createComponentJsonOps>} */(sourceOps).readMap(input):/** @type {ReturnType<typeof createComponentNbtOps>} */(sourceOps).readMapEntries(input));}
  /** @param {unknown} input @param {string} name */
  function readField(input,name) {return typed(()=>sourceOps.readField(input,name));}
  /** legacy CompoundTag读取保持缺失及非StringTag的空串语义。 @param {unknown} input @param {string} name */
  function readCompoundString(input,name) {
    if(!('readCompoundString' in sourceOps))throw new TypeError('CompoundTag文本读取需要NBT源。');
    return typed(()=>sourceOps.readCompoundString(input,name));
  }
  /** @param {unknown} input */
  function readList(input) {return typed(()=>sourceOps.readList(input));}
  /** @param {readonly any[]} input */
  function createList(input) {return typed(()=>sourceOps.createList(input));}
  /** @param {unknown} input */
  function numberToByte(input) {return typed(()=>sourceOps.numberToByte(input));}
  /** @param {unknown} input */
  function numberToShort(input) {return typed(()=>sourceOps.numberToShort(input));}
  /** @param {unknown} input */
  function numberToInt(input) {return typed(()=>sourceOps.numberToInt(input));}
  /** @param {unknown} input */
  function numberToLong(input) {return typed(()=>sourceOps.numberToLong(input));}
  /** @param {unknown} input */
  function numberToFloat(input) {return typed(()=>sourceOps.numberToFloat(input));}
  /** @param {unknown} input */
  function numberToDouble(input) {return typed(()=>sourceOps.numberToDouble(input));}
  /** @param {unknown} input */
  function convertToJava(input) {return typed(()=>sourceOps.convertToJava(input));}
  const ops=Object.freeze({kind,root:sourceOps.root,budget,control,readString,readBoolean,readNumber,readMap,readMapEntries,readField,readCompoundString,readList,
    createList,numberToByte,numberToShort,numberToInt,numberToLong,numberToFloat,numberToDouble,convertToJava});
  issued.add(ops);return ops;
}
/** 私有签发检查先于任何字段读取或方法调用。 @param {unknown} value @returns {ComponentDomainOps} */
export function requireComponentDomainOps(value) {
  if(!value||typeof value!=='object'||types.isProxy(value)||!issued.has(value)) {
    throw new TypeError('组件领域需要已签发的 Ops 实例。');
  }
  return /** @type {ComponentDomainOps} */(value);
}
