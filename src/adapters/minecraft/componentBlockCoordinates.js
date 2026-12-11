import { createComponentExpressionCursor,ComponentExpressionSyntaxError,componentExpressionSyntaxDetails } from './componentExpressionCursor.js';

/** @typedef {ReturnType<typeof createComponentExpressionCursor>} Cursor */
/** @typedef {Readonly<{relative:boolean,value:number}>} CoordinateAxis */
/** @typedef {Readonly<{kind:'world',x:CoordinateAxis,y:CoordinateAxis,z:CoordinateAxis}>} WorldCoordinates */
/** @typedef {Readonly<{kind:'local',left:CoordinateAxis,up:CoordinateAxis,forwards:CoordinateAxis}>} LocalCoordinates */
/** @typedef {WorldCoordinates|LocalCoordinates} BlockCoordinates */

/** @param {Cursor} reader @param {string} reason @param {string} message @returns {never} */
function fail(reader,reason,message) {
  reader.budget.step(3);reader.budget.reserve(1,reason.length+Buffer.byteLength(message,'utf8'));
  throw new ComponentExpressionSyntaxError(reason,reader.position(),message);
}
/** @param {Cursor} reader @param {boolean} relative @param {number} value @returns {CoordinateAxis} */
function axis(reader,relative,value) {
  reader.budget.step(5);reader.budget.reserve(5,13);
  return Object.freeze({relative,value});
}
/** @param {Cursor} reader @param {number} start */
function separator(reader,start) {
  if(!reader.canRead()||reader.peek()!==' ') {
    reader.move(start);fail(reader,'incompleteCoordinates','方块坐标需要三个以空格分隔的坐标。');
  }
  reader.skip();
}
/** @param {Cursor} reader @returns {CoordinateAxis} */
function worldAxis(reader) {
  if(reader.canRead()&&reader.peek()==='^') {
    fail(reader,'mixedCoordinates','方块坐标不能混用世界坐标与局部坐标。');
  }
  if(!reader.canRead())fail(reader,'expectedWorldCoordinate','方块坐标缺少当前世界坐标。');
  const relative=reader.peek()==='~';
  if(relative)reader.skip();
  const value=reader.canRead()&&reader.peek()!==' '?(relative?reader.readDouble():reader.readInt()):0;
  return axis(reader,relative,value);
}
/** @param {Cursor} reader @param {number} start @returns {CoordinateAxis} */
function localAxis(reader,start) {
  if(!reader.canRead())fail(reader,'expectedLocalCoordinate','方块坐标缺少当前局部坐标。');
  if(reader.peek()!=='^') {
    reader.move(start);fail(reader,'mixedCoordinates','方块坐标不能混用世界坐标与局部坐标。');
  }
  reader.skip();
  return axis(reader,true,reader.canRead()&&reader.peek()!==' '?reader.readDouble():0);
}
/** @param {Cursor} reader @returns {WorldCoordinates} */
function worldCoordinates(reader) {
  const start=reader.position(),x=worldAxis(reader);
  separator(reader,start);const y=worldAxis(reader);
  separator(reader,start);const z=worldAxis(reader);
  reader.budget.step(6);reader.budget.reserve(6,12);
  return Object.freeze({kind:'world',x,y,z});
}
/** @param {Cursor} reader @returns {LocalCoordinates} */
function localCoordinates(reader) {
  const start=reader.position(),left=localAxis(reader,start);
  separator(reader,start);const up=localAxis(reader,start);
  separator(reader,start);const forwards=localAxis(reader,start);
  reader.budget.step(6);reader.budget.reserve(6,23);
  return Object.freeze({kind:'local',left,up,forwards});
}
/** @param {Cursor} reader @returns {BlockCoordinates} */
function coordinates(reader) {
  return reader.canRead()&&reader.peek()==='^'?localCoordinates(reader):worldCoordinates(reader);
}
/** raw 与 consumed 的文本均经共享游标预占，语法失败尝试不返还预算。
 * @template {BlockCoordinates|null} T @param {Cursor} reader @param {number} start @param {string} raw @param {T} compiled */
function result(reader,start,raw,compiled) {
  const cursor=reader.position(),consumed=reader.slice(start,cursor);
  reader.budget.step(8);reader.budget.reserve(compiled===null?9:8,30);
  return Object.freeze({raw,start,cursor,consumed,compiled});
}

/** 方块坐标前缀解析；语法与资源错误按签发类型向调用端传播。
 * @param {unknown} raw @param {unknown} sharedBudget @param {number} [start] */
export function readComponentBlockCoordinates(raw,sharedBudget,start=0) {
  const reader=createComponentExpressionCursor(raw,sharedBudget,start);
  const retainedRaw=reader.slice(0,reader.source.length);
  return result(reader,start,retainedRaw,coordinates(reader));
}

/** 构造器仅将已签发语法失败保留为 compiled=null；位置求值由后续端口承担。
 * @param {unknown} raw @param {unknown} sharedBudget @param {number} [start] */
export function compileComponentBlockCoordinates(raw,sharedBudget,start=0) {
  const reader=createComponentExpressionCursor(raw,sharedBudget,start);
  const retainedRaw=reader.slice(0,reader.source.length);
  /** @type {BlockCoordinates|null} */let compiled=null;
  try {compiled=coordinates(reader);} catch(error) {
    if(!componentExpressionSyntaxDetails(error))throw error;
  }
  return result(reader,start,retainedRaw,compiled);
}
