import { Duplex } from 'node:stream';
import { writeSync } from 'node:fs';
import { setImmediate as nextTurn, setTimeout as delay } from 'node:timers/promises';
import { deflateSync, inflateSync } from 'node:zlib';
import protocol from 'minecraft-protocol';

export const { Client, createSerializer, createDeserializer, states } = protocol;
export const version = '1.21.1';
let readyReported = false;

export function int64(value) {
  if (typeof value === 'bigint') return value;
  if (!Array.isArray(value) || value.length !== 2 || !value.every(Number.isInteger)) {
    throw new Error('夹具收到不支持的 i64 表达');
  }
  return BigInt.asIntN(64, (BigInt(value[0] >>> 0) << 32n) | BigInt(value[1] >>> 0));
}

export class MemorySocket extends Duplex {
  constructor() {
    super({ allowHalfOpen: true });
    this.writes = [];
  }

  _read() {}

  _write(chunk, encoding, callback) {
    this.writes.push(Buffer.from(chunk));
    callback();
  }

  receive(chunk) {
    this.push(Buffer.from(chunk));
  }
}

export function varint(value) {
  const bytes = [];
  let rest = value >>> 0;
  do {
    const byte = rest & 0x7f;
    rest >>>= 7;
    bytes.push(rest === 0 ? byte : byte | 0x80);
  } while (rest !== 0);
  return Buffer.from(bytes);
}

export function readVarint(buffer, offset = 0) {
  let value = 0;
  for (let index = 0; index < 5; index += 1) {
    if (offset + index >= buffer.length) throw new Error('夹具 VarInt 数据不足');
    const byte = buffer[offset + index];
    value |= (byte & 0x7f) << (index * 7);
    if ((byte & 0x80) === 0) return { value, size: index + 1 };
  }
  throw new Error('夹具 VarInt 长度超限');
}

export function packetBody(state, name, params, isServer = true) {
  const serializer = createSerializer({ state, isServer, version });
  try {
    return serializer.createPacketBuffer({ name, params });
  } finally {
    serializer.destroy();
  }
}

export function parseBody(state, buffer, isServer = false) {
  const parser = createDeserializer({ state, isServer, version, noErrorLogging: true });
  try {
    return parser.parsePacketBuffer(buffer);
  } finally {
    parser.destroy();
  }
}

export function frame(body) {
  return Buffer.concat([varint(body.length), body]);
}

export function compressedFrame(body, declaredLength = body.length) {
  return frame(Buffer.concat([varint(declaredLength), deflateSync(body)]));
}

export function uncompressedFrame(body) {
  return frame(Buffer.concat([varint(0), body]));
}

export function decodeWrittenFrames(chunks, compressed = false) {
  const buffer = Buffer.concat(chunks);
  const frames = [];
  let offset = 0;
  while (offset < buffer.length) {
    const length = readVarint(buffer, offset);
    const start = offset + length.size;
    const end = start + length.value;
    if (end > buffer.length) throw new Error('夹具输出帧不完整');
    const payload = buffer.subarray(start, end);
    if (compressed) {
      const declared = readVarint(payload);
      const data = payload.subarray(declared.size);
      frames.push({ declaredLength: declared.value, body: declared.value === 0 ? data : inflateSync(data) });
    } else {
      frames.push({ body: payload });
    }
    offset = end;
  }
  return frames;
}

export function fixture(state = states.STATUS) {
  const socket = new MemorySocket();
  const client = new Client(false, version, undefined, true);
  const packets = [];
  const errors = [];
  const ends = [];
  client.on('packet', (data, metadata, buffer, fullBuffer) => {
    packets.push({ data, name: metadata.name, state: metadata.state, size: metadata.size, length: fullBuffer.length });
  });
  client.on('error', error => errors.push({ name: error.name, message: error.message }));
  client.on('end', reason => ends.push(reason));
  client.state = state;
  client.setSocket(socket);
  if (!readyReported && process.env.CRAFTBODY_STREAM_PROBE_FD === '3') {
    readyReported = true;
    writeSync(3, 'ready\n');
  }
  return { client, socket, packets, errors, ends };
}

export async function settle() {
  await nextTurn();
  await nextTurn();
  await delay(10);
}

export async function closeFixture(value) {
  if (value.socket.closed) return;
  const closed = new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('内存连接关闭超时')), 250);
    value.socket.once('close', () => {
      clearTimeout(timeout);
      resolve();
    });
  });
  if (!value.socket.destroyed && value.ends.length === 0) value.client.end('fixtureCleanup');
  value.socket.destroy();
  await closed;
}

export async function captured(action) {
  const stdout = [];
  const stderr = [];
  const originalOut = process.stdout.write;
  const originalErr = process.stderr.write;
  const collect = target => function (chunk, encoding, callback) {
    target.push(Buffer.isBuffer(chunk) ? chunk.toString() : String(chunk));
    const done = typeof encoding === 'function' ? encoding : callback;
    if (typeof done === 'function') done();
    return true;
  };
  process.stdout.write = collect(stdout);
  process.stderr.write = collect(stderr);
  try {
    return { value: await action(), stdout: stdout.join(''), stderr: stderr.join('') };
  } finally {
    process.stdout.write = originalOut;
    process.stderr.write = originalErr;
  }
}

export async function observeIncoming(bytes, options = {}) {
  const value = fixture();
  try {
    if (options.threshold !== undefined) value.client.compressionThreshold = options.threshold;
    value.socket.receive(bytes);
    if (options.endIncoming) value.socket.push(null);
    await settle();
    return { packets: [...value.packets], errors: [...value.errors], endedBeforeCleanup: value.ends.length };
  } finally {
    await closeFixture(value);
  }
}
