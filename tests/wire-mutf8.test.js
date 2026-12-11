import test from 'node:test';
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { createWireCursor, WireReadError } from '../src/adapters/minecraft/wireCursor.js';
import { readWireMutf8 } from '../src/adapters/minecraft/wireMutf8.js';

/** @param {string} hex @param {string} expected */
function accepted(hex, expected) {
  const input = Buffer.from(hex, 'hex');
  const saved = Buffer.from(input);
  const cursor = createWireCursor(input);
  assert.equal(readWireMutf8(cursor), expected);
  assert.equal(cursor.position, input.length);
  assert.equal(cursor.inspect().steps, 2 + input.length - 2 + expected.length);
  assert.equal(cursor.inspect().nodes, 0);
  cursor.expectEnd();
  assert.deepEqual(input, saved);
}

test('空值、ASCII和二三字节边界逐字节匹配独立UTF16结果', () => {
  for (const [hex, expected] of [
    ['0000', ''], ['000100', '\u0000'], ['000141', 'A'], ['00017f', '\u007f'],
    ['0002c280', '\u0080'], ['0002dfbf', '\u07ff'], ['0003e0a080', '\u0800'],
    ['0003efbfbf', '\uffff'], ['0006e4bda0e5a5bd', '你好'],
  ]) accepted(hex, expected);
});

test('Java readUTF接受普通NUL、modified NUL及形状正确的非最短二三字节', () => {
  for (const [hex, expected] of [
    ['0002c080', '\u0000'], ['0002c081', '\u0001'], ['0002c1bf', '\u007f'],
    ['0003e08080', '\u0000'], ['0003e08081', '\u0001'], ['0003e09fbf', '\u07ff'],
    ['000a00c080e08080c081c1bf', '\u0000\u0000\u0000\u0001\u007f'],
  ]) accepted(hex, expected);
});

test('代理项逐UTF16单元保留，补充字符使用两个三字节载荷', () => {
  for (const [hex, expected] of [
    ['0003eda080', '\ud800'], ['0003edb080', '\udc00'], ['0003edbfbf', '\udfff'],
    ['0006eda0bdedb880', '😀'], ['0006edb080eda080', '\udc00\ud800'],
    ['000aeda08041edb08000c080', '\ud800A\udc00\u0000\u0000'],
  ]) accepted(hex, expected);
});

test('坏起始字节、缺失或坏后续字节拒绝，普通四字节UTF8不替换为字符串', () => {
  for (const hex of ['000180','0001bf','0001f0','0001ff','0004f09f9880','0001c0','0001df','0001e0','0002e080','0002c000','0002c0c0','0003e00080','0003e08000','0003e080c0']) {
    const bytes = Buffer.from(hex, 'hex');
    const cursor = createWireCursor(bytes);
    assert.throws(() => readWireMutf8(cursor), error => error instanceof WireReadError && error.code === 'invalidMutf8');
    assert.equal(cursor.position, bytes.length);
  }
});

test('声明片段先完整读取，长度截断保留受控truncated而字符截断属于invalidMutf8', () => {
  for (const [hex, position] of /** @type {[string,number][]} */ ([['',0],['00',0],['000241',2],['0003c080',2]])) {
    const cursor = createWireCursor(Buffer.from(hex,'hex'));
    assert.throws(() => readWireMutf8(cursor), {code:'truncated'});
    assert.equal(cursor.position, position);
  }
  const cursor = createWireCursor(Buffer.from('0001c000017a','hex'));
  assert.throws(() => readWireMutf8(cursor), {code:'invalidMutf8'});
  assert.equal(cursor.position,3);
  assert.equal(readWireMutf8(cursor),'z');
  cursor.expectEnd();
});

test('只消费u16声明字节并支持相邻字符串与尾字段', () => {
  const cursor = createWireCursor(Buffer.from('0000410001000002c0807f','hex'));
  assert.equal(readWireMutf8(cursor),'');
  assert.equal(cursor.readUInt8(),65);
  assert.equal(readWireMutf8(cursor),'\u0000');
  assert.equal(readWireMutf8(cursor),'\u0000');
  assert.equal(cursor.readUInt8(),127);
  cursor.expectEnd();
});

test('最大u16字节片段分块生成字符串，ASCII与三字节载荷均不使用巨大调用栈', () => {
  const ascii = Buffer.concat([Buffer.from([255,255]),Buffer.alloc(65535,65)]);
  const asciiCursor = createWireCursor(ascii);
  assert.equal(readWireMutf8(asciiCursor),'A'.repeat(65535));
  assert.equal(asciiCursor.inspect().steps,131072);
  asciiCursor.expectEnd();
  const surrogate = Buffer.alloc(65537);
  surrogate.writeUInt16BE(65535,0);
  for (let index=2;index<surrogate.length;index+=3) surrogate.set([237,160,128],index);
  const surrogateCursor=createWireCursor(surrogate);
  assert.equal(readWireMutf8(surrogateCursor),'\ud800'.repeat(21845));
  surrogateCursor.expectEnd();
});

test('逐字节及UTF16单元使用共享步骤预算，预算失败不返回部分字符串', () => {
  const bytes=Buffer.from('000aeda08041edb08000c080','hex');
  const complete=createWireCursor(bytes,{maxSteps:17,maxNodes:0});
  assert.equal(readWireMutf8(complete),'\ud800A\udc00\u0000\u0000');
  assert.equal(complete.inspect().steps,17);
  const short=createWireCursor(bytes,{maxSteps:16});
  assert.throws(()=>readWireMutf8(short),{code:'stepLimit'});
  assert.equal(short.position,bytes.length);
  const zero=createWireCursor(Buffer.from([0,0]),{maxSteps:0});
  assert.throws(()=>readWireMutf8(zero),{code:'stepLimit'});assert.equal(zero.position,0);
  const one=createWireCursor(Buffer.from([0,0]),{maxSteps:1});
  assert.throws(()=>readWireMutf8(one),{code:'stepLimit'});assert.equal(one.position,2);
});
