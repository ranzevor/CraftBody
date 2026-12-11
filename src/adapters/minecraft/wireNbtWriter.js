import { Buffer } from 'node:buffer';
import { types as runtimeTypes } from 'node:util';
import { createWireWriter, WireWriteError } from './wireWriter.js';

/** @typedef {ReturnType<typeof createWireWriter>} WireWriter */
/** @typedef {{kind:string,[key:string]:any}} Task */

const tagNames = Object.freeze(['end','byte','short','int','long','float','double','byteArray','string','list','compound','intArray','longArray']);
const maxContainerDepth = 512;

/** @param {string} message @returns {never} */
function invalidValue(message) {
  throw new WireWriteError('invalidNbtValue', message);
}

/** @param {unknown} value @param {readonly string[]|null} [fields] @returns {Record<string,any>} */
function plainRecord(value, fields = null) {
  if (!value || typeof value !== 'object' || runtimeTypes.isProxy(value)) invalidValue('NBT 对象必须为普通记录。');
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) invalidValue('NBT 对象必须为普通记录。');
  const result = /** @type {Record<string,any>} */ (value);
  if (fields === null) return result;
  for (const key of Reflect.ownKeys(result)) {
    if (typeof key !== 'string' || fields !== null && !fields.includes(key)) invalidValue('NBT 对象包含不支持的字段。');
    const descriptor = Object.getOwnPropertyDescriptor(result, key);
    if (!descriptor || !Object.hasOwn(descriptor, 'value')) invalidValue('NBT 对象不能包含存取器。');
  }
  return result;
}

/** @param {Record<string,any>} value @param {string} key @param {boolean} [optional] */
function ownValue(value, key, optional = false) {
  const descriptor = Object.getOwnPropertyDescriptor(value, key);
  if (!descriptor) {
    if (optional) return undefined;
    return invalidValue('NBT 对象缺少必要字段。');
  }
  if (!Object.hasOwn(descriptor, 'value')) invalidValue('NBT 对象不能包含存取器。');
  return descriptor.value;
}

/** @param {unknown} name */
function namedType(name) {
  if (typeof name !== 'string') throw new WireWriteError('invalidNbtTag', 'NBT 类型必须为已定义的名称。');
  const id = tagNames.indexOf(name);
  if (id < 0) throw new WireWriteError('invalidNbtTag', 'NBT 类型名称未定义。');
  return id;
}

/**
 * 私有缓冲完成整棵树后一次追加；错误不向调用方写入部分 NBT。
 * @param {WireWriter} writer
 * @param {unknown} value
 * @param {{optional?:boolean}} [options]
 * @returns {undefined}
 */
export function writeWireNbt(writer, value, options = {}) {
  const settings = plainRecord(options, ['optional']);
  const declaredOptional = ownValue(settings, 'optional', true);
  const optional = declaredOptional === undefined ? false : declaredOptional;
  if (typeof optional !== 'boolean') invalidValue('NBT optional 参数必须为 boolean。');
  const stage = createWireWriter();
  const remaining = writer.inspect().remaining;
  const active = new WeakSet();
  /** @type {Task[]} */
  const stack = [];

  /** @param {number} width */
  function room(width) {
    if (width > remaining - stage.position) throw new WireWriteError('bodyLimit', 'NBT 编码超过包体剩余字节。');
  }

  /** @param {number} width @param {()=>unknown} write */
  function emit(width, write) {
    writer.step();
    room(width);
    write();
  }

  /** @param {object} object */
  function enter(object) {
    if (active.has(object)) invalidValue('NBT 内容不能包含循环引用。');
    active.add(object);
    stack.push({kind:'leave',object});
  }

  /** @param {unknown} input @returns {unknown[]} */
  function sequence(input) {
    if (!Array.isArray(input) || runtimeTypes.isProxy(input) || Object.getPrototypeOf(input) !== Array.prototype) invalidValue('NBT 集合必须为普通数组。');
    const array = /** @type {unknown[]} */ (input);
    const length = writer.count(array.length);
    writer.node(length);
    writer.step(length);
    const keys = Reflect.ownKeys(array);
    if (keys.length !== length + 1 || keys[length] !== 'length') invalidValue('NBT 数组必须连续且不能包含额外字段。');
    for (let index = 0; index < length; index += 1) {
      if (keys[index] !== String(index)) invalidValue('NBT 数组必须连续且不能包含额外字段。');
      const descriptor = Object.getOwnPropertyDescriptor(array, String(index));
      if (!descriptor || !Object.hasOwn(descriptor, 'value')) invalidValue('NBT 数组不能包含存取器。');
    }
    return array;
  }

  /** @param {unknown} text */
  function string(text) {
    if (typeof text !== 'string') invalidValue('NBT 名称与字符串必须为 string。');
    const input = /** @type {string} */ (text);
    let length = 0;
    for (let index = 0; index < input.length; index += 1) {
      writer.step();
      const unit = input.charCodeAt(index);
      length += unit >= 1 && unit <= 127 ? 1 : unit <= 2047 ? 2 : 3;
      if (length > 65535) throw new WireWriteError('nbtStringLength', 'NBT 字符串编码超过65535字节。');
    }
    room(2 + length);
    const bytes = Buffer.alloc(length);
    let offset = 0;
    for (let index = 0; index < input.length; index += 1) {
      writer.step();
      const unit = input.charCodeAt(index);
      if (unit >= 1 && unit <= 127) {
        bytes[offset++] = unit;
      } else if (unit <= 2047) {
        bytes[offset++] = 192 | unit >> 6;
        bytes[offset++] = 128 | unit & 63;
      } else {
        bytes[offset++] = 224 | unit >> 12;
        bytes[offset++] = 128 | unit >> 6 & 63;
        bytes[offset++] = 128 | unit & 63;
      }
    }
    emit(2, () => stage.writeUInt16(length));
    emit(length, () => stage.writeBytes(bytes));
  }

  /** @param {number} type @param {unknown} payload */
  function scalar(type, payload) {
    switch (type) {
      case 1: emit(1, () => stage.writeInt8(payload)); break;
      case 2: emit(2, () => stage.writeInt16(payload)); break;
      case 3: emit(4, () => stage.writeInt32(payload)); break;
      case 4: emit(8, () => stage.writeBigInt64(payload)); break;
      case 5: emit(4, () => stage.writeFloat32(payload)); break;
      case 6: emit(8, () => stage.writeFloat64(payload)); break;
      default: throw new WireWriteError('invalidNbtTag', 'NBT 标量类型未定义。');
    }
  }

  if (value === null || value === undefined) {
    if (!optional) invalidValue('普通匿名 NBT 不能缺少根值。');
    emit(1, () => stage.writeUInt8(0));
  } else {
    stack.push({kind:'tag',value,depth:0,charged:false,root:true});
  }

  while (stack.length) {
    writer.step();
    const task = /** @type {Task} */ (stack.pop());
    if (task.kind === 'leave') {
      active.delete(task.object);
      continue;
    }
    if (task.kind === 'tag') {
      const tag = plainRecord(task.value, ['type','value']);
      const type = namedType(ownValue(tag, 'type'));
      if (type === 0) {
        if (!task.root) throw new WireWriteError('invalidNbtTag', '结束类型不能作为命名 NBT 载荷。');
        if (ownValue(tag, 'value', true) !== undefined) invalidValue('NBT 结束类型不能包含载荷。');
        emit(1, () => stage.writeUInt8(0));
        continue;
      }
      const payload = ownValue(tag, 'value');
      enter(tag);
      emit(1, () => stage.writeUInt8(type));
      if (task.name !== undefined) string(task.name);
      stack.push({kind:'payload',type,value:payload,depth:task.depth,charged:task.charged});
      continue;
    }
    if (task.kind === 'compound') {
      if (task.index === task.keys.length) {
        emit(1, () => stage.writeUInt8(0));
        continue;
      }
      const name = task.keys[task.index++];
      if (typeof name !== 'string') invalidValue('NBT Compound 名称必须为字符串。');
      const tag = ownValue(task.value, name);
      stack.push(task);
      stack.push({kind:'tag',name,value:tag,depth:task.depth,charged:true,root:false});
      continue;
    }
    if (task.kind === 'elements') {
      if (task.index === task.value.length) continue;
      const payload = ownValue(task.value, String(task.index++));
      stack.push(task);
      if (task.type <= 6) scalar(task.type, payload);
      else stack.push({kind:'payload',type:task.type,value:payload,depth:task.depth,charged:true});
      continue;
    }

    if (!task.charged) writer.node();
    const type = task.type;
    if (type <= 6) {
      scalar(type, task.value);
      continue;
    }
    if (type === 8) {
      string(task.value);
      continue;
    }
    if (type === 7 || type === 11 || type === 12) {
      const array = sequence(task.value);
      enter(array);
      emit(4, () => stage.writeInt32(array.length));
      stack.push({kind:'elements',type:type === 7 ? 1 : type === 11 ? 3 : 4,value:array,index:0,depth:task.depth});
      continue;
    }
    if (task.depth >= maxContainerDepth) throw new WireWriteError('nbtDepthLimit', 'NBT 容器嵌套超过 Java 1.21.1 的512层上限。');
    const depth = task.depth + 1;
    if (type === 10) {
      const compound = plainRecord(task.value);
      enter(compound);
      const keys = Reflect.ownKeys(compound);
      writer.count(keys.length);
      writer.node(keys.length);
      writer.step(keys.length);
      stack.push({kind:'compound',value:compound,keys,index:0,depth});
      continue;
    }
    if (type === 9) {
      const list = plainRecord(task.value, ['type','value']);
      enter(list);
      const array = sequence(ownValue(list, 'value'));
      enter(array);
      const declared = ownValue(list, 'type');
      const elementType = array.length === 0 && typeof declared === 'number' && Number.isInteger(declared) && declared >= 0 && declared <= 255 ? declared : namedType(declared);
      if (array.length && elementType === 0) throw new WireWriteError('invalidNbtList', '非空 NBT 列表不能使用结束类型。');
      emit(1, () => stage.writeUInt8(elementType));
      emit(4, () => stage.writeInt32(array.length));
      stack.push({kind:'elements',type:elementType,value:array,index:0,depth});
      continue;
    }
    throw new WireWriteError('invalidNbtTag', 'NBT 载荷类型未定义。');
  }

  writer.step();
  const encoded = stage.finish();
  writer.writeBytes(encoded);
}
