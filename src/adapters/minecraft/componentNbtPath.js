import { Buffer } from 'node:buffer';
import { createComponentExpressionCursor,ComponentExpressionSyntaxError,componentExpressionSyntaxDetails } from './componentExpressionCursor.js';

/** @typedef {ReturnType<typeof createComponentExpressionCursor>} Cursor */
/** @typedef {ReturnType<Cursor['readCompound']>} Pattern */
/** @typedef {Readonly<{kind:'allElements'}>|Readonly<{kind:'compoundChild',name:string}>|Readonly<{kind:'indexedElement',index:number}>|Readonly<{kind:'matchElement',pattern:Pattern}>|Readonly<{kind:'matchObject',name:string,pattern:Pattern}>|Readonly<{kind:'matchRootObject',pattern:Pattern}>} NbtPathNode */
/** @typedef {{nodes:NbtPathNode[],positions:Map<NbtPathNode,number>}} Parts */
/** @typedef {Readonly<{node:NbtPathNode,position:number}>} Position */
/** @typedef {Readonly<{original:string,nodes:readonly NbtPathNode[],positions:readonly Position[]}>} NbtPath */

const allElements=/** @type {Readonly<{kind:'allElements'}>} */(Object.freeze({kind:'allElements'}));

/** @param {Cursor} reader @returns {never} */
function invalidNode(reader) {
  const message='NBT 路径缺少有效的当前节点。';
  reader.budget.step(3);reader.budget.reserve(1,14+Buffer.byteLength(message,'utf8'));
  throw new ComponentExpressionSyntaxError('invalidNbtPath',reader.position(),message);
}
/** @param {string} character */
function bare(character) {
  return character!==' '&&character!=='"'&&character!=="'"&&character!=='['
    &&character!==']'&&character!=='.'&&character!=='{'&&character!=='}';
}
/** @param {Cursor} reader */
function readName(reader) {
  const start=reader.position();
  while(reader.canRead()&&bare(reader.peek()))reader.skip();
  const end=reader.position();if(start===end)invalidNode(reader);
  return reader.slice(start,end);
}
/** @param {Cursor} reader @param {string} name @returns {NbtPathNode} */
function objectNode(reader,name) {
  if(reader.canRead()&&reader.peek()==='{') {
    const pattern=reader.readCompound();reader.budget.step(5);reader.budget.reserve(5,26);
    return Object.freeze({kind:'matchObject',name,pattern});
  }
  reader.budget.step(4);reader.budget.reserve(4,21);
  return Object.freeze({kind:'compoundChild',name});
}
/** @param {Cursor} reader @param {boolean} first @returns {NbtPathNode} */
function readNode(reader,first) {
  const marker=reader.peek();
  if(marker==='{') {
    if(!first)invalidNode(reader);
    const pattern=reader.readCompound();reader.budget.step(4);reader.budget.reserve(4,26);
    return Object.freeze({kind:'matchRootObject',pattern});
  }
  if(marker==='[') {
    reader.skip();
    // 官方在消费 [ 后直接 peek；末端 [ 保留 bounds 硬异常。
    const indexMarker=reader.peek();
    if(indexMarker==='{') {
      const pattern=reader.readCompound();reader.expect(']');
      reader.budget.step(4);reader.budget.reserve(4,23);
      return Object.freeze({kind:'matchElement',pattern});
    }
    if(indexMarker===']') {
      reader.skip();reader.budget.step(3);reader.budget.reserve(3,15);return allElements;
    }
    const index=reader.readInt();reader.expect(']');
    reader.budget.step(5);reader.budget.reserve(5,23);
    return Object.freeze({kind:'indexedElement',index});
  }
  return objectNode(reader,marker==='"'||marker==="'"?reader.readString():readName(reader));
}
/** @param {Cursor} reader @param {number} index */
function arrayIndexCharge(reader,index) {
  let digits=1;
  for(let remaining=index;remaining>=10;remaining=Math.floor(remaining/10)) {reader.budget.step();digits++;}
  reader.budget.step(2);reader.budget.reserve(1,digits);
}
/** 平面节点按引用计费，只有 Compound matcher 使用父预算递归层级。
 * @param {Cursor} reader @param {number} start @returns {Parts} */
function parse(reader,start) {
  reader.budget.step(5);reader.budget.reserve(5,14);
  /** @type {NbtPathNode[]} */const nodes=[];
  /** @type {Map<NbtPathNode,number>} */const positions=new Map();
  let first=true;
  while(reader.canRead()&&reader.peek()!==' ') {
    const node=readNode(reader,first),position=reader.position()-start;
    arrayIndexCharge(reader,nodes.length);nodes.push(node);
    reader.budget.step(3);if(!positions.has(node))reader.budget.reserve(2,0);
    positions.set(node,position);first=false;
    if(reader.canRead()) {
      const next=reader.peek();
      if(next!==' '&&next!=='['&&next!=='{')reader.expect('.');
    }
  }
  return {nodes,positions};
}
/** @param {Cursor} reader @param {Parts} parts @param {string} original @returns {NbtPath} */
function path(reader,parts,original) {
  reader.budget.step(2);reader.budget.reserve(2,0);
  /** @type {Position[]} */const positions=[];
  for(const node of parts.positions.keys()) {
    reader.budget.step(4);reader.budget.reserve(4,12);
    const position=/** @type {number} */(parts.positions.get(node));
    arrayIndexCharge(reader,positions.length);positions.push(Object.freeze({node,position}));
  }
  reader.budget.step(parts.nodes.length+positions.length+5);reader.budget.reserve(4,22);
  Object.freeze(parts.nodes);Object.freeze(positions);
  return Object.freeze({original,nodes:parts.nodes,positions});
}
/** @param {Cursor} reader @param {number} start @param {string} raw @param {Parts|null} parts */
function result(reader,start,raw,parts) {
  const cursor=reader.position(),consumed=reader.slice(start,cursor);
  const compiled=parts===null?null:path(reader,parts,consumed);
  reader.budget.step(8);reader.budget.reserve(compiled===null?9:8,30);
  return Object.freeze({raw,start,cursor,consumed,compiled});
}
/** 路径前缀解析；零节点有效，语法、bounds 与资源错误保持签发类型。
 * @param {unknown} raw @param {unknown} sharedBudget @param {number} [start] */
export function readComponentNbtPath(raw,sharedBudget,start=0) {
  const reader=createComponentExpressionCursor(raw,sharedBudget,start),retainedRaw=reader.slice(0,reader.source.length);
  return result(reader,start,retainedRaw,parse(reader,start));
}
/** 构造器仅将私有签发语法失败归为 compiled=null，其他错误直接传播。
 * @param {unknown} raw @param {unknown} sharedBudget @param {number} [start] */
export function compileComponentNbtPath(raw,sharedBudget,start=0) {
  const reader=createComponentExpressionCursor(raw,sharedBudget,start),retainedRaw=reader.slice(0,reader.source.length);
  /** @type {Parts|null} */let parts=null;
  try {parts=parse(reader,start);} catch(error) {if(!componentExpressionSyntaxDetails(error))throw error;}
  return result(reader,start,retainedRaw,parts);
}
