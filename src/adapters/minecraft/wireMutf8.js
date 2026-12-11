import { WireReadError } from './wireCursor.js';
import { requireComponentDecodeBudget } from './componentDecodeBudget.js';

/** @typedef {ReturnType<typeof import('./wireCursor.js').createWireCursor>} WireCursor */

/** @param {string} message @returns {never} */
function malformed(message) {
  throw new WireReadError('invalidMutf8', message);
}

/**
 * 按 Java DataInputStream.readUTF 读取 u16 字节长度及 UTF-16 单元。
 * @param {WireCursor} cursor
 * @param {unknown} [sharedBudget]
 * @returns {string}
 */
export function readWireMutf8(cursor,sharedBudget) {
  const shared=sharedBudget===undefined?null:requireComponentDecodeBudget(sharedBudget);
  const bytes = cursor.readBytes(cursor.readUInt16());
  shared?.reserve(1,0);
  /** @type {string[]} */
  const chunks = [];
  let units=0;
  function append(){let digits=1;for(let n=chunks.length;n>=10;n=Math.floor(n/10)){shared?.step();digits++;}shared?.reserve(1,digits);chunks.push(chunk);}
  let chunk = '';
  let index = 0;

  function byte() {
    if (index >= bytes.length) malformed('modified UTF-8 字符缺少完整字节。');
    cursor.step();
    return bytes[index++];
  }

  function continuation() {
    const value = byte();
    if ((value & 192) !== 128) malformed('modified UTF-8 后续字节无效。');
    return value & 63;
  }

  while (index < bytes.length) {
    const first = byte();
    let unit;
    if (first <= 127) unit = first;
    else if (first >= 192 && first <= 223) unit = ((first & 31) << 6) | continuation();
    else if (first >= 224 && first <= 239) unit = ((first & 15) << 12) | (continuation() << 6) | continuation();
    else malformed('modified UTF-8 起始字节无效。');
    cursor.step();
    // 每UTF16单元预占字符及builder各最多3 UTF8字节；join另计，保守且不退款。
    shared?.reserve(1,6);units++;chunk += String.fromCharCode(unit);
    if (chunk.length === 1024) {
      append();
      chunk = '';
    }
  }
  if (chunk.length) append();
  shared?.reserve(1,units*3);
  return chunks.join('');
}
