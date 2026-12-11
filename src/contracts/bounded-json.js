import {types} from 'node:util';

/** 从内部执行结果投影有界JSON快照；不执行getter、toJSON或内建集合的可变方法。
 * 键枚举使用原生ownKeys；调用方仍须约束任意外部对象的构造入口。
 * @param {unknown} input @param {{maxNodes?:number,maxDepth?:number,maxBytes?:number}} [limits] */
export function snapshotBoundedJson(input,{maxNodes=4096,maxDepth=32,maxBytes=262144}={}){
 if(![maxNodes,maxDepth,maxBytes].every(value=>Number.isSafeInteger(value)&&value>=0)||maxNodes>4096||maxDepth>64||maxBytes>262144)throw new RangeError('JSON快照限额无效。');
 let nodes=0,bytes=0;
 /** @type {WeakSet<object>} */const active=new WeakSet();
 /** @param {number} count */
 function reserve(count){bytes+=count;if(bytes>maxBytes)throw new RangeError('结果字节超过上限。');}
 /** @param {string} value */
 function textBytes(value){
  if(value.length>maxBytes)throw new RangeError('结果字符串超过上限。');
  let length=2;
  for(let i=0;i<value.length;i++){
   const c=value.charCodeAt(i);
   if(c===34||c===92)length+=2;
   else if(c<32)length+=[8,9,10,12,13].includes(c)?2:6;
   else if(c<128)length++;
   else if(c<2048)length+=2;
   else if(c>=0xd800&&c<=0xdbff&&i+1<value.length&&value.charCodeAt(i+1)>=0xdc00&&value.charCodeAt(i+1)<=0xdfff){length+=4;i++;}
   else length+=c>=0xd800&&c<=0xdfff?6:3;
   if(length>maxBytes)throw new RangeError('结果字符串编码超过上限。');
  }
  reserve(length);
 }
 /** @typedef {{source:any,target:any,keys:string[],cursor:number,depth:number}} Frame */
 /** @param {any} value @param {number} depth @returns {{value:any,frame:Frame|null}} */
 function allocate(value,depth){
  if(++nodes>maxNodes||depth>maxDepth)throw new RangeError('结果节点或深度超过上限。');
  if(value===null){reserve(4);return {value:null,frame:null};}
  if(typeof value==='string'){textBytes(value);return {value,frame:null};}
  if(typeof value==='number'){if(!Number.isFinite(value))throw new TypeError('结果数字必须有限。');reserve(String(value).length);return {value,frame:null};}
  if(typeof value==='boolean'){reserve(value?4:5);return {value,frame:null};}
  if(typeof value!=='object'||types.isProxy(value)||active.has(value))throw new TypeError('结果必须是无环普通JSON数据。');
  const array=Array.isArray(value),prototype=Object.getPrototypeOf(value);
  if(array?prototype!==Array.prototype:prototype!==Object.prototype&&prototype!==null)throw new TypeError('结果不能包含可变内建对象或异常原型。');
  if(array&&value.length>maxNodes-nodes)throw new RangeError('结果数组超过节点上限。');
  const own=Reflect.ownKeys(value);
  if(own.length>maxNodes+1||own.some(key=>typeof key!=='string'))throw new TypeError('结果字段数量超限或包含符号。');
  const keys=/** @type {string[]} */(own);
  if(array){
   if(keys.length!==value.length+1||keys.at(-1)!=='length'||keys.some((key,index)=>index<value.length&&key!==String(index)))throw new TypeError('结果数组不能有空洞或额外字段。');
   keys.pop();
  }
  reserve(2);active.add(value);
  return {value:array?[]:{},frame:{source:value,target:array?[]:{},keys,cursor:0,depth}};
 }
 const root=allocate(input,0);
 if(root.frame)root.value=root.frame.target;
 /** @type {Frame[]} */const stack=root.frame?[root.frame]:[];
 while(stack.length){
  const frame=stack[stack.length-1];
  if(frame.cursor===frame.keys.length){Object.freeze(frame.target);active.delete(frame.source);stack.pop();continue;}
  const index=frame.cursor++,key=frame.keys[index];
  const descriptor=Object.getOwnPropertyDescriptor(frame.source,key);
  if(!descriptor||!Object.hasOwn(descriptor,'value')||!descriptor.enumerable)throw new TypeError('结果字段必须是可枚举数据属性。');
  if(index)reserve(1);if(!Array.isArray(frame.target)){textBytes(key);reserve(1);}
  const child=allocate(descriptor.value,frame.depth+1);const projected=child.frame?child.frame.target:child.value;
  Object.defineProperty(frame.target,key,{value:projected,enumerable:true,writable:false,configurable:false});
  if(child.frame)stack.push(child.frame);
 }
 return root.value;
}
