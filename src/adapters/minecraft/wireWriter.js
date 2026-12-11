import { Buffer } from 'node:buffer';
import { types as runtimeTypes } from 'node:util';

export const wireWriterLimits = Object.freeze({ maxBodyBytes: 2097151, maxSteps: 1048576, maxNodes: 262144 });

export class WireWriteError extends Error {
  /** @param {string} code @param {string} message @param {unknown} [cause] */
  constructor(code, message, cause) {
    super(message, { cause });
    this.name = 'WireWriteError';
    this.code = code;
  }
}

/** @param {number} value @param {number} maximum */
function validLimit(value, maximum) {
  return Number.isSafeInteger(value) && value >= 0 && value <= maximum;
}

/** @param {{maxSteps?:number,maxNodes?:number}} [options] */
export function createWireWriter(options = {}) {
  if (!options || typeof options !== 'object' || Array.isArray(options)) {
    throw new WireWriteError('invalidLimit', '写入预算配置必须为对象。');
  }
  const maxSteps = options.maxSteps === undefined ? wireWriterLimits.maxSteps : options.maxSteps;
  const maxNodes = options.maxNodes === undefined ? wireWriterLimits.maxNodes : options.maxNodes;
  if (!validLimit(maxSteps, wireWriterLimits.maxSteps) || !validLimit(maxNodes, wireWriterLimits.maxNodes)) {
    throw new WireWriteError('invalidLimit', '写入预算必须为非负安全整数且不能超过固定上限。');
  }
  let position = 0;
  let steps = 0;
  let nodes = 0;
  let buffer = Buffer.alloc(0);

  /** @param {number} amount @param {number} used @param {number} maximum @param {string} code */
  function budget(amount, used, maximum, code) {
    if (!Number.isSafeInteger(amount) || amount < 0) {
      throw new WireWriteError('invalidBudget', '预算增量必须为非负安全整数。');
    }
    if (amount > maximum - used) {
      throw new WireWriteError(code, code === 'stepLimit' ? '包体写入步骤超过上限。' : '包体节点数量超过上限。');
    }
    return used + amount;
  }

  /** @param {number} [amount] */
  function step(amount = 1) { steps = budget(amount, steps, maxSteps, 'stepLimit'); }

  /** @param {number} [amount] */
  function node(amount = 1) { nodes = budget(amount, nodes, maxNodes, 'nodeLimit'); }

  /** @param {number} required */
  function capacity(required) {
    if (required <= buffer.length) return;
    let length = Math.max(buffer.length, 256);
    while (length < required) length = Math.min(wireWriterLimits.maxBodyBytes, length * 2);
    try {
      const next = Buffer.alloc(length);
      buffer.copy(next, 0, 0, position);
      buffer = next;
    } catch (cause) {
      throw new WireWriteError('allocationFailed', '包体写入缓冲区分配失败。', cause);
    }
  }

  /** @param {number} width @param {number} cost @param {(offset:number)=>unknown} write */
  function append(width, cost, write) {
    if (!Number.isSafeInteger(width) || width < 0) {
      throw new WireWriteError('invalidLength', '写入长度必须为非负安全整数。');
    }
    if (width > wireWriterLimits.maxBodyBytes - position) {
      throw new WireWriteError('bodyLimit', '写入后的包体超过字节上限。');
    }
    const nextSteps = budget(cost, steps, maxSteps, 'stepLimit');
    capacity(position + width);
    write(position);
    position += width;
    steps = nextSteps;
  }

  /** @param {unknown} value @param {number} minimum @param {number} maximum */
  function integer(value, minimum, maximum) {
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < minimum || value > maximum) {
      throw new WireWriteError('invalidInteger', '整数类型或范围不符合字段宽度。');
    }
    return value;
  }

  /** @param {unknown} value */
  function signed64(value) {
    if (typeof value !== 'bigint' || value < -(1n << 63n) || value > (1n << 63n) - 1n) {
      throw new WireWriteError('invalidI64', '64位整数必须为有符号范围内的 BigInt。');
    }
    return value;
  }

  /** @param {unknown} value @param {boolean} single */
  function floating(value, single) {
    if (typeof value !== 'number' || single && Number.isFinite(value) && !Number.isFinite(Math.fround(value))) {
      throw new WireWriteError('invalidFloat', '浮点类型或范围不符合字段宽度。');
    }
    return value;
  }

  /** @param {unknown} value @param {number} minimum @param {number} maximum @param {number} width @param {(value:number,offset:number)=>unknown} write */
  function fixedInteger(value, minimum, maximum, width, write) {
    const valid = integer(value, minimum, maximum);
    append(width, 1, offset => write(valid, offset));
  }

  /** @param {unknown} value */
  function writeBigInt64(value) {
    const valid = signed64(value);
    append(8, 1, offset => buffer.writeBigInt64BE(valid, offset));
  }

  /** @param {unknown} value */
  function writeFloat32(value) {
    const valid = floating(value, true);
    append(4, 1, offset => buffer.writeFloatBE(valid, offset));
  }

  /** @param {unknown} value */
  function writeFloat64(value) {
    const valid = floating(value, false);
    append(8, 1, offset => buffer.writeDoubleBE(valid, offset));
  }

  /** @param {number[]} bytes */
  function variable(bytes) {
    append(bytes.length, bytes.length, offset => {
      for (let index = 0; index < bytes.length; index += 1) buffer[offset + index] = bytes[index];
    });
  }

  /** @param {unknown} value */
  function writeVarInt(value) {
    let remaining = integer(value, -2147483648, 2147483647) >>> 0;
    const bytes = [];
    do {
      const byte = remaining & 127;
      remaining >>>= 7;
      bytes.push(remaining ? byte | 128 : byte);
    } while (remaining);
    variable(bytes);
  }

  /** @param {unknown} value */
  function writeVarLong(value) {
    let remaining = BigInt.asUintN(64, signed64(value));
    const bytes = [];
    do {
      const byte = Number(remaining & 127n);
      remaining >>= 7n;
      bytes.push(remaining ? byte | 128 : byte);
    } while (remaining);
    variable(bytes);
  }

  /** @param {unknown} value */
  function writeBoolean(value) {
    if (typeof value !== 'boolean') throw new WireWriteError('invalidBoolean', '布尔字段必须为 boolean。');
    append(1, 1, offset => buffer.writeUInt8(value ? 1 : 0, offset));
  }

  /** @param {unknown} value */
  function writeBytes(value) {
    if (runtimeTypes.isProxy(value) || !Buffer.isBuffer(value) || !ArrayBuffer.isView(value)) throw new WireWriteError('invalidBytes', '字节字段必须为 Buffer。');
    const length = Reflect.get(Uint8Array.prototype, 'length', value);
    append(length, 1, offset => buffer.set(value, offset));
  }

  /** @param {unknown} offset @param {unknown} value */
  function patchUInt8(offset, value) {
    if (typeof offset !== 'number' || !Number.isSafeInteger(offset) || offset < 0 || offset >= position) {
      throw new WireWriteError('invalidOffset', '字节修订位置必须位于已写入包体内。');
    }
    const valid = integer(value, 0, 255);
    const nextSteps = budget(1, steps, maxSteps, 'stepLimit');
    buffer.writeUInt8(valid, offset);
    steps = nextSteps;
  }

  /** @param {unknown} value */
  function count(value) {
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0 || value > maxNodes) {
      throw new WireWriteError('invalidCount', '字段计数必须为非负安全整数且不能超过节点上限。');
    }
    step();
    return value;
  }

  function finish() {
    const nextSteps = budget(1, steps, maxSteps, 'stepLimit');
    let result;
    try { result = Buffer.from(buffer.subarray(0, position)); }
    catch (cause) { throw new WireWriteError('allocationFailed', '包体输出缓冲区分配失败。', cause); }
    steps = nextSteps;
    return result;
  }

  return Object.freeze({
    get position() { return position; },
    get remaining() { return wireWriterLimits.maxBodyBytes - position; },
    writeUInt8: /** @param {unknown} value */ value => fixedInteger(value, 0, 255, 1, (number, offset) => buffer.writeUInt8(number, offset)),
    writeInt8: /** @param {unknown} value */ value => fixedInteger(value, -128, 127, 1, (number, offset) => buffer.writeInt8(number, offset)),
    writeUInt16: /** @param {unknown} value */ value => fixedInteger(value, 0, 65535, 2, (number, offset) => buffer.writeUInt16BE(number, offset)),
    writeInt16: /** @param {unknown} value */ value => fixedInteger(value, -32768, 32767, 2, (number, offset) => buffer.writeInt16BE(number, offset)),
    writeInt32: /** @param {unknown} value */ value => fixedInteger(value, -2147483648, 2147483647, 4, (number, offset) => buffer.writeInt32BE(number, offset)),
    writeBigInt64,
    writeFloat32,
    writeFloat64,
    writeVarInt,
    writeVarLong,
    writeBoolean,
    writeBytes,
    patchUInt8,
    step,
    node,
    count,
    inspect: () => Object.freeze({ position, remaining: wireWriterLimits.maxBodyBytes - position, steps, nodes }),
    finish,
  });
}
