import { types } from 'node:util';
import { readDataRecord } from '../contracts/data-record.js';
import { WorldStateError } from '../contracts/world-state.js';

/** @typedef {import('../contracts/world-border.js').WorldBorderSnapshot} Snapshot */
/** @typedef {Readonly<{fromDiameter:number,toDiameter:number,durationMs:bigint,beganMonoMs:number}>} Transition */
const fields=Object.freeze({
  initialize:['kind','centerX','centerZ','fromDiameter','toDiameter','durationMs','maxCoordinate','warningBlocks','warningTime'],
  center:['kind','centerX','centerZ'],size:['kind','diameter'],
  lerp:['kind','fromDiameter','toDiameter','durationMs'],warningTime:['kind','warningTime'],warningBlocks:['kind','warningBlocks']
});
/** @param {string} code @param {string} message @returns {never} */
function reject(code,message){throw new WorldStateError(code,message);}
/** @param {unknown} value @param {boolean} [nonnegative] @returns {number} */
function scalar(value,nonnegative=false) {
  if(typeof value!=='number'||!Number.isFinite(value)||nonnegative&&value<0)reject('invalidWorldBorder','边界坐标或尺寸无效。');
  return value;
}
/** @param {unknown} value @returns {number} */
function integer(value) {
  if(typeof value!=='number'||!Number.isInteger(value)||value<0||value>2147483647)reject('invalidWorldBorder','边界范围与警告值需要非负32位整数。');
  return value;
}
/** @param {unknown} value @returns {bigint} */
function duration(value) {
  if(typeof value!=='bigint'||value< -9223372036854775808n||value>9223372036854775807n)reject('invalidWorldBorder','边界时长需要有符号64位整数。');
  return value;
}
/** @param {unknown} raw */
function change(raw) {
  if(!raw||typeof raw!=='object'||types.isProxy(raw))reject('invalidWorldBorder','边界变化需要普通数据对象。');
  const kind=Object.getOwnPropertyDescriptor(raw,'kind')?.value;
  if(typeof kind!=='string'||!Object.hasOwn(fields,kind))reject('invalidWorldBorder','边界变化类别无效。');
  const keys=/** @type {Record<string,readonly string[]>} */(fields)[kind];
  if(!keys)reject('invalidWorldBorder','边界变化类别无效。');
  const input=readDataRecord(raw,keys);
  for(const name of keys) {
    if(name==='kind')continue;
    if(['centerX','centerZ'].includes(name))scalar(input[name]);
    else if(['diameter','fromDiameter','toDiameter'].includes(name))scalar(input[name],true);
    else if(name==='durationMs')duration(input[name]);
    else integer(input[name]);
  }
  return /** @type {import('../contracts/world-border.js').WorldBorderChange} */(/** @type {unknown} */(input));
}

/** 保留服务器变化；形状采样与过渡结束由当前实例时钟驱动。
 * @param {{clock:import('../contracts/kernel.js').ClockPort,isCurrent:()=>boolean}} options @returns {import('../contracts/world-border.js').WorldBorderPort} */
export function createWorldBorder({clock,isCurrent}) {
  if(!clock||typeof clock.nowMonoMs!=='function'||typeof isCurrent!=='function')throw new TypeError('世界边界需要当前时钟和范围。');
  let disposed=false,busy=false,initialized=false,lastTime=-1;
  let centerX=0,centerZ=0,maxCoordinate=29999984,warningBlocks=5,warningTime=15,diameter=59999968;
  /** @type {Transition|null} */let transition=null;
  function current(){if(disposed||isCurrent()!==true||disposed)reject('staleWorldBorder','当前世界边界已失效。');}
  function time() {
    const value=clock.nowMonoMs();
    if(typeof value!=='number'||!Number.isFinite(value)||value<lastTime||value<0||!Number.isSafeInteger(Math.floor(value)))reject('invalidWorldBorderClock','边界时钟无效或倒退。');
    lastTime=value;return Math.floor(value);
  }
  /** @param {number} now */
  function currentSize(now) {
    if(!transition)return diameter;
    const factor=Number(BigInt(now)-BigInt(transition.beganMonoMs))/Number(transition.durationMs);
    return factor<1?transition.fromDiameter+factor*(transition.toDiameter-transition.fromDiameter):transition.toDiameter;
  }
  /** @returns {Snapshot|null} */
  function snapshot() {
    current();const sampledMonoMs=time();current();if(!initialized)return null;
    const size=currentSize(sampledMonoMs),half=size/2;
    const clamp=/** @param {number} value */value=>Math.min(maxCoordinate,Math.max(-maxCoordinate,value));
    const bounds=Object.freeze({minX:clamp(centerX-half),minZ:clamp(centerZ-half),maxX:clamp(centerX+half),maxZ:clamp(centerZ+half)});
    const collisionBounds=Object.freeze({minX:Math.floor(bounds.minX),minZ:Math.floor(bounds.minZ),maxX:Math.ceil(bounds.maxX),maxZ:Math.ceil(bounds.maxZ)});
    const result=Object.freeze({centerX,centerZ,diameter:size,maxCoordinate,warningBlocks,warningTime,
      status:/** @type {Snapshot['status']} */(!transition?'stationary':transition.toDiameter<transition.fromDiameter?'shrinking':'growing'),bounds,collisionBounds,
      transition:transition?Object.freeze({...transition,remainingMs:BigInt.asIntN(64,transition.durationMs-(BigInt(sampledMonoMs)-BigInt(transition.beganMonoMs)))}):null,sampledMonoMs});
    current();return result;
  }
  /** @param {unknown} raw */
  function apply(raw) {
    if(busy)reject('concurrentWorldBorder','边界变化不能重入。');busy=true;
    try {
      current();const input=change(raw),now=time();current();
      if(input.kind==='initialize') {
        centerX=input.centerX;centerZ=input.centerZ;maxCoordinate=input.maxCoordinate;warningBlocks=input.warningBlocks;warningTime=input.warningTime;
        diameter=input.toDiameter;transition=input.durationMs>0n&&input.fromDiameter!==input.toDiameter?Object.freeze({fromDiameter:input.fromDiameter,toDiameter:input.toDiameter,durationMs:input.durationMs,beganMonoMs:now}):null;initialized=true;
      }else if(input.kind==='center'){centerX=input.centerX;centerZ=input.centerZ;}
      else if(input.kind==='size'){diameter=input.diameter;transition=null;}
      else if(input.kind==='lerp'){diameter=input.toDiameter;transition=input.fromDiameter===input.toDiameter?null:Object.freeze({fromDiameter:input.fromDiameter,toDiameter:input.toDiameter,durationMs:input.durationMs,beganMonoMs:now});}
      else if(input.kind==='warningTime')warningTime=input.warningTime;
      else warningBlocks=input.warningBlocks;
    }finally{busy=false;}
  }
  function tick() {
    if(busy)reject('concurrentWorldBorder','边界更新不能重入。');busy=true;
    try {
      current();const now=time();current();
      if(transition&&BigInt.asIntN(64,transition.durationMs-(BigInt(now)-BigInt(transition.beganMonoMs)))<=0n){diameter=transition.toDiameter;transition=null;return true;}
      return false;
    }finally{busy=false;}
  }
  function dispose(){if(disposed)return false;disposed=true;transition=null;return true;}
  return Object.freeze({apply,snapshot,tick,dispose});
}
