import { Buffer } from 'node:buffer';
import { types } from 'node:util';
import { requireComponentDomainOps } from './componentDomainOps.js';
import { ComponentCodecDataError } from './componentCodecControl.js';

/** @typedef {import('./componentDomainOps.js').ComponentDomainOps} Ops */
/** @typedef {Readonly<{raw:string,filtered:string|null}>} FilterablePage */
/** @typedef {Readonly<{pages:readonly FilterablePage[]}>} WritableBookContent */
/** @type {WeakMap<object,Ops>} */const issued=new WeakMap();

/** @param {Ops} ops @param {unknown} input */
function pageText(ops,input) {
  const value=ops.readString(input);ops.budget.step();
  // Java String.length 按 UTF-16 单元，不按码点或 UTF-8 字节。
  if(value.length>1024) {
    const message='可编辑书页文本超过1024个UTF-16单元。';
    ops.budget.reserve(1,Buffer.byteLength(message,'utf8'));
    throw new ComponentCodecDataError(message);
  }
  return value;
}
/** @param {Ops} ops @param {string} raw @param {string|null} filtered @returns {FilterablePage} */
function page(ops,raw,filtered) {
  ops.budget.step(3);ops.budget.reserve(3,11);return Object.freeze({raw,filtered});
}
/** Filterable先现代记录，后简单字符串；严格filtered失败保留partial但不成为成功。
 * @param {Ops} ops @param {unknown} input @returns {FilterablePage} */
function readPage(ops,input) {
  const control=ops.control;
  return control.withAlternative(()=>{
    ops.readMap(input);
    return control.record([
      ()=>control.required(ops.readField(input,'raw'),value=>pageText(ops,value)),
      ()=>control.strictOptional(ops.readField(input,'filtered'),value=>pageText(ops,value)),
    ],(raw,filtered)=>page(ops,raw,control.unwrapOptional(filtered)??null));
  },()=>page(ops,pageText(ops,input),null));
}
/** 非递归String叶值使用共享同步ListCodec，保留100项上限、失败余项与partial。
 * @param {Ops} ops @param {unknown} input @returns {readonly FilterablePage[]} */
function readPages(ops,input) {
  return ops.control.map(()=>ops.control.list(()=>{
    const values=ops.readList(input);
    return (/** @type {(value:unknown)=>void} */accept)=>{
      for(const value of values){ops.budget.step();accept(value);}
    };
  },value=>ops.control.map(()=>readPage(ops,value),decoded=>{
    ops.budget.step(2);ops.budget.reserve(2,5);return Object.freeze({value:decoded});
  }),failed=>ops.createList(failed),{max:100}),pair=>pair.values);
}
/** @param {Ops} ops @returns {readonly FilterablePage[]} */
function emptyPages(ops) {ops.budget.step();ops.budget.reserve(1,0);return Object.freeze([]);}
/** @param {Ops} ops @param {readonly FilterablePage[]} pages @returns {WritableBookContent} */
function book(ops,pages) {
  ops.budget.step(2);ops.budget.reserve(2,5);
  const value=Object.freeze({pages});issued.set(value,ops);return value;
}
/** minecraft:writable_book_content 的持久化CODEC，不签发完整ItemStack。
 * @param {unknown} domainOps @param {unknown} input @returns {Readonly<object>} */
export function decodeWritableBookContentTask(domainOps,input) {
  const ops=requireComponentDomainOps(domainOps),program=ops.control.program();
  return program.nested(()=>{
    ops.readMap(input);
    return program.map(()=>program.strictOptional(ops.readField(input,'pages'),value=>readPages(ops,value)),
      token=>book(ops,ops.control.unwrapOptional(token)??emptyPages(ops)));
  });
}
/** @param {unknown} domainOps @param {unknown} input @returns {WritableBookContent} */
export function decodeWritableBookContent(domainOps,input) {
  const ops=requireComponentDomainOps(domainOps);
  return requireWritableBookContent(ops.control.program().run(decodeWritableBookContentTask(ops,input)),ops);
}
/** @param {unknown} value @param {unknown} domainOps @returns {WritableBookContent} */
export function requireWritableBookContent(value,domainOps) {
  const ops=requireComponentDomainOps(domainOps);ops.budget.step();
  if(!value||typeof value!=='object'||types.isProxy(value)||issued.get(value)!==ops)
    throw new TypeError('可编辑书内容需要同一领域源签发的值。');
  return /** @type {WritableBookContent} */(value);
}
