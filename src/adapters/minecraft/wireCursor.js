import { Buffer } from 'node:buffer';
import { types } from 'node:util';
import { requireComponentDecodeBudget } from './componentDecodeBudget.js';
const typedArrayPrototype=Object.getPrototypeOf(Uint8Array.prototype);
const nativeBuffer=/** @type {()=>ArrayBuffer} */(Object.getOwnPropertyDescriptor(typedArrayPrototype,'buffer')?.get);
const nativeOffset=/** @type {()=>number} */(Object.getOwnPropertyDescriptor(typedArrayPrototype,'byteOffset')?.get);
const nativeLength=/** @type {()=>number} */(Object.getOwnPropertyDescriptor(typedArrayPrototype,'byteLength')?.get);

const emptyWireOptions=Object.freeze({});

export const wireCursorLimits = Object.freeze({ maxBodyBytes: 2097151, maxSteps: 1048576, maxNodes: 262144 });

export class WireReadError extends Error {
  /** @param {string} code @param {string} message @param {unknown} [cause] */
  constructor(code, message, cause) {
    super(message, { cause });
    this.name = 'WireReadError';
    this.code = code;
  }
}

/** @param {number} value @param {number} maximum */
function validLimit(value, maximum) {
  return Number.isSafeInteger(value) && value >= 0 && value <= maximum;
}

/**
 * @param {Buffer} body
 * @param {{maxSteps?:number,maxNodes?:number}} [options]
 * @param {unknown} [sharedBudget]
 */
export function createWireCursor(body, options = emptyWireOptions, sharedBudget) {
  const shared=sharedBudget===undefined?null:requireComponentDecodeBudget(sharedBudget);
  if(!body||typeof body!=='object')throw new WireReadError('invalidBody','包体需要真实Buffer。');
  // Buffer.isBuffer可能沿原型链执行instanceof；逐节点先拒Proxy，不能先触发getPrototypeOf trap。
  let prototype=/** @type {object|null} */(body),prototypeDepth=0;
  while(prototype!==null){
    if(types.isProxy(prototype)||prototypeDepth++>=2048)throw new WireReadError('invalidBody','包体原型链不能包含Proxy或超出上限。');
    shared?.step();prototype=Object.getPrototypeOf(prototype);
  }
  if(!Buffer.isBuffer(body))throw new WireReadError('invalidBody','包体需要真实Buffer。');
  const backing=nativeBuffer.call(body),offset=nativeOffset.call(body),length=nativeLength.call(body);
  if (types.isSharedArrayBuffer(backing))throw new WireReadError('invalidBody','包体不能使用共享可变内存。');
  if (length > wireCursorLimits.maxBodyBytes) {
    throw new WireReadError('invalidBody', '包体必须为不超过上限的 Buffer。');
  }
  if (!options || typeof options !== 'object' || Array.isArray(options)) {
    throw new WireReadError('invalidLimit', '读取预算配置必须为对象。');
  }
  const maxSteps = options.maxSteps === undefined ? wireCursorLimits.maxSteps : options.maxSteps;
  const maxNodes = options.maxNodes === undefined ? wireCursorLimits.maxNodes : options.maxNodes;
  if (!validLimit(maxSteps, wireCursorLimits.maxSteps) || !validLimit(maxNodes, wireCursorLimits.maxNodes)) {
    throw new WireReadError('invalidLimit', '读取预算必须为非负安全整数且不能超过固定上限。');
  }
  // 受限组件入口的固定cursor/View/方法与字段上界；验证输入后、分配前。
  shared?.reserve(48,512);
  const view=new DataView(backing,offset,length);
  let position = 0;
  let steps = 0;
  let nodes = 0;

  /** @param {number} amount @param {number} used @param {number} maximum @param {string} code */
  function budget(amount, used, maximum, code) {
    if (!Number.isSafeInteger(amount) || amount < 0) {
      throw new WireReadError('invalidBudget', '预算增量必须为非负安全整数。');
    }
    if (amount > maximum - used) {
      throw new WireReadError(code, code === 'stepLimit' ? '包体读取步骤超过上限。' : '包体节点数量超过上限。');
    }
    return used + amount;
  }

  /** @param {number} [amount] */
  function step(amount = 1) { const next=budget(amount, steps, maxSteps, 'stepLimit');shared?.step(amount);steps=next; }

  /** @param {number} [amount] */
  function node(amount = 1) { nodes = budget(amount, nodes, maxNodes, 'nodeLimit'); }

  /** @param {number} count */
  function need(count) {
    if (!Number.isSafeInteger(count) || count < 0) {
      throw new WireReadError('invalidLength', '读取长度必须为非负安全整数。');
    }
    if (count > length - position) {
      throw new WireReadError('truncated', '包体缺少完整字段。');
    }
  }

  /** @param {number} length */
  function advance(length) {
    need(length);
    step();
    const start = position;
    position += length;
    return start;
  }

  /** @template T @param {number} length @param {(offset:number)=>T} read @returns {T} */
  function fixed(length, read) { return read(advance(length)); }

  function readUInt8() { return fixed(1, offset => view.getUint8(offset)); }
  function peekUInt8() { need(1); step(); return view.getUint8(position); }

  function readVarInt() {
    let value = 0;
    for (let index = 0; index < 5; index += 1) {
      const byte = readUInt8();
      if (index === 4 && (byte & 240)) {
        throw new WireReadError('invalidVarInt', 'VarInt 超过32位或五字节范围。');
      }
      value += (byte & 127) * 2 ** (7 * index);
      if (!(byte & 128)) return value >= 2147483648 ? value - 4294967296 : value;
    }
    throw new WireReadError('invalidVarInt', 'VarInt 超过五字节。');
  }

  function readVarLong() {
    let value = 0n;
    for (let index = 0; index < 10; index += 1) {
      const byte = readUInt8();
      if (index === 9 && (byte & 254)) {
        throw new WireReadError('invalidVarLong', 'VarLong 超过64位或十字节范围。');
      }
      value |= BigInt(byte & 127) << BigInt(7 * index);
      if (!(byte & 128)) return BigInt.asIntN(64, value);
    }
    throw new WireReadError('invalidVarLong', 'VarLong 超过十字节。');
  }

  /** @param {unknown} value */
  function count(value) {
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0 || value > maxNodes) {
      throw new WireReadError('invalidCount', '字段计数必须为非负安全整数且不能超过节点上限。');
    }
    step();
    return value;
  }

  /** @param {number} length */
  function readBytes(length) {
    const start = advance(length);
    shared?.reserve(1,0);return Buffer.from(backing,offset+start,position-start);
  }

  /** @param {number} length */
  function skip(length) { advance(length); }

  function expectEnd() {
    step();
    if (position !== length) throw new WireReadError('trailingBytes', '包体存在未消费字段。');
  }

  return Object.freeze({
    get position() { return position; },
    get remaining() { return length - position; },
    readUInt8,
    readInt8: () => fixed(1, offset => view.getInt8(offset)),
    readUInt16: () => fixed(2, offset => view.getUint16(offset)),
    readInt16: () => fixed(2, offset => view.getInt16(offset)),
    readInt32: () => fixed(4, offset => view.getInt32(offset)),
    readBigInt64: () => fixed(8, offset => view.getBigInt64(offset)),
    readFloat32: () => fixed(4, offset => view.getFloat32(offset)),
    readFloat64: () => fixed(8, offset => view.getFloat64(offset)),
    readVarInt,
    readVarLong,
    peekUInt8,
    readBytes,
    skip,
    step,
    node,
    count,
    expectEnd,
    inspect: () => Object.freeze({ position, remaining: length - position, steps, nodes }),
  });
}
