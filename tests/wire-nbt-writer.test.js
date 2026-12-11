import test from 'node:test';
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { createWireWriter, WireWriteError, wireWriterLimits } from '../src/adapters/minecraft/wireWriter.js';
import { createWireCursor } from '../src/adapters/minecraft/wireCursor.js';
import { readWireNbt } from '../src/adapters/minecraft/wireNbt.js';
import { writeWireNbt } from '../src/adapters/minecraft/wireNbtWriter.js';

/** @param {string} type @param {unknown} value */
function tag(type, value) { return {type,value}; }

/** @param {unknown} value @param {{optional?:boolean}} [options] @param {Parameters<typeof createWireWriter>[0]} [limits] */
function encode(value, options = {}, limits = {}) {
  const writer = createWireWriter(limits);
  assert.equal(writeWireNbt(writer, value, options), undefined);
  const bytes = writer.finish();
  const cursor = createWireCursor(bytes);
  readWireNbt(cursor);
  cursor.expectEnd();
  return {bytes,snapshot:writer.inspect()};
}

/** @param {unknown} value @param {string|string[]} code @param {{optional?:boolean}} [options] */
function rejected(value, code, options = {}) {
  const writer = createWireWriter();
  writer.writeUInt8(42);
  assert.throws(() => writeWireNbt(writer, value, options), error => error instanceof WireWriteError && (Array.isArray(code) ? code.includes(error.code) : error.code === code));
  assert.equal(writer.position, 1);
  assert.deepEqual(writer.finish(), Buffer.from([42]));
}

/** @param {number} depth @param {unknown} [leaf] */
function compounds(depth, leaf = tag('byte', 7)) {
  let value = leaf;
  for (let index = 0; index < depth; index += 1) value = tag('compound', {x:value});
  return value;
}

/** @param {number} depth */
function lists(depth) {
  let value = tag('list', {type:'byte',value:[7]});
  for (let index = 1; index < depth; index += 1) value = tag('list', {type:'list',value:[value.value]});
  return value;
}

test('十二种匿名根载荷逐字节匹配独立固定夹具', () => {
  const samples = [
    [tag('byte', -128), '0180'],
    [tag('short', -32768), '028000'],
    [tag('int', -2147483648), '0380000000'],
    [tag('long', -(1n << 63n)), '048000000000000000'],
    [tag('float', 1.5), '053fc00000'],
    [tag('double', -0), '068000000000000000'],
    [tag('byteArray', [0,-1,127,-128]), '070000000400ff7f80'],
    [tag('string', '你好'), '080006e4bda0e5a5bd'],
    [tag('list', {type:'int',value:[1,-1]}), '09030000000200000001ffffffff'],
    [tag('compound', {a:tag('byte',7)}), '0a010001610700'],
    [tag('intArray', [2147483647,-2147483648]), '0b000000027fffffff80000000'],
    [tag('longArray', [(1n << 63n)-1n,-(1n << 63n)]), '0c000000027fffffffffffffff8000000000000000'],
  ];
  for (const [value,hex] of samples) assert.deepEqual(encode(value).bytes, Buffer.from(/** @type {string} */ (hex),'hex'));
});

test('缺失仅在optional写00，显式EndTag可表达普通根结束', () => {
  for (const value of [undefined,null]) {
    assert.deepEqual(encode(value,{optional:true}).bytes,Buffer.from([0]));
    rejected(value,'invalidNbtValue');
  }
  for (const value of [{type:'end'},{type:'end',value:undefined}]) {
    assert.deepEqual(encode(value).bytes,Buffer.from([0]));
    assert.deepEqual(encode(value,{optional:true}).bytes,Buffer.from([0]));
  }
  rejected({type:'end',value:0},'invalidNbtValue');
  rejected(tag('compound',{a:{type:'end'}}),'invalidNbtTag');
  rejected(tag('byte',1),'invalidNbtValue',/** @type {any} */ ({optional:null}));
});

test('所有整数类型拒绝错型、非整数与越界，Long严格使用BigInt', () => {
  for (const [type,minimum,maximum] of [['byte',-128,127],['short',-32768,32767],['int',-2147483648,2147483647]]) {
    for (const value of [/** @type {number} */(minimum)-1,/** @type {number} */(maximum)+1,1.5,NaN,Infinity,'1',1n]) rejected(tag(/** @type {string} */(type),value),'invalidInteger');
  }
  for (const value of [1,1.5,'1',-(1n << 63n)-1n,1n << 63n]) rejected(tag('long',value),'invalidI64');
  assert.deepEqual(encode(tag('long',9007199254740993n)).bytes,Buffer.from('040020000000000001','hex'));
});

test('浮点保留NaN、无穷和负零，有限f32溢出拒绝', () => {
  for (const type of ['float','double']) {
    for (const value of [NaN,Infinity,-Infinity,-0]) {
      const bytes=encode(tag(type,value)).bytes;
      const parsed=type==='float'?bytes.readFloatBE(1):bytes.readDoubleBE(1);
      assert.ok(Object.is(parsed,value));
    }
    rejected(tag(type,'1'),'invalidFloat');
  }
  rejected(tag('float',1e100),'invalidFloat');
});

test('modified UTF-8精确保留NUL、各编码边界、成对与独立代理项', () => {
  const value='\u0000\u007f\u0080\u07ff\u0800\ud800\udc00';
  const encoded='c0807fc280dfbfe0a080eda080edb080';
  assert.deepEqual(encode(tag('string',value)).bytes,Buffer.from('080010'+encoded,'hex'));
  assert.deepEqual(encode(tag('string','😀')).bytes,Buffer.from('080006eda0bdedb880','hex'));
  assert.deepEqual(encode(tag('string','\ud800')).bytes,Buffer.from('080003eda080','hex'));
  assert.deepEqual(encode(tag('string','\udc00')).bytes,Buffer.from('080003edb080','hex'));
  const named=tag('compound',{[value]:tag('byte',7)});
  assert.deepEqual(encode(named).bytes,Buffer.from('0a010010'+encoded+'0700','hex'));
});

test('字符串与名称u16上限按modified UTF-8字节计数，失败保留原输出', () => {
  const value='a'.repeat(65533)+'\u0000';
  const encoded=encode(tag('string',value)).bytes;
  assert.equal(encoded.readUInt16BE(1),65535);
  assert.equal(encoded.length,65538);
  assert.deepEqual(encoded.subarray(-2),Buffer.from([192,128]));
  assert.equal(encode(tag('compound',{[value]:tag('byte',1)})).bytes.readUInt16BE(2),65535);
  rejected(tag('string',value+'a'),'nbtStringLength');
  rejected(tag('compound',{[value+'a']:tag('byte',1)}),'nbtStringLength');
  rejected(tag('string','😀'.repeat(10923)),'nbtStringLength');
});

test('空列表保留全部合法元素名称和未知数字类型，非空结束类型拒绝', () => {
  const names=['end','byte','short','int','long','float','double','byteArray','string','list','compound','intArray','longArray'];
  for(let type=0;type<names.length;type++) {
    assert.deepEqual(encode(tag('list',{type:names[type],value:[]})).bytes,Buffer.from([9,type,0,0,0,0]));
  }
  for (const type of [13,127,255]) assert.deepEqual(encode(tag('list',{type,value:[]})).bytes,Buffer.from([9,type,0,0,0,0]));
  rejected(tag('list',{type:'end',value:[0]}),'invalidNbtList');
  for (const type of ['unknown',-1,256,1.5]) rejected(tag('list',{type,value:[]}),'invalidNbtTag');
  rejected(tag('list',{type:13,value:[0]}),'invalidNbtTag');
});

test('List的元素是同类型原始载荷，复合、列表及数组按层级编码', () => {
  const compoundList=tag('list',{type:'compound',value:[{a:tag('int',1)}]});
  assert.deepEqual(encode(compoundList).bytes,Buffer.from('090a00000001030001610000000100','hex'));
  const listList=tag('list',{type:'list',value:[{type:'string',value:['a','b']}]});
  assert.deepEqual(encode(listList).bytes,Buffer.from('0909000000010800000002000161000162','hex'));
  const arrayList=tag('list',{type:'longArray',value:[[1n,-1n],[]]});
  assert.deepEqual(encode(arrayList).bytes,Buffer.from('090c00000002000000020000000000000001ffffffffffffffff00000000','hex'));
});

test('List全部十二种非空元素、空数组及空Compound均完整消费', () => {
  const values=[
    ['byte',1],['short',2],['int',3],['long',4n],['float',1.25],['double',-1.5],
    ['byteArray',[1,-1]],['string','a'],['list',{type:'byte',value:[1]}],
    ['compound',{a:tag('byte',1)}],['intArray',[1,-1]],['longArray',[1n,-1n]],
  ];
  for(const [type,value] of values) encode(tag('list',{type,value:[value,value]}));
  for(const type of ['byteArray','intArray','longArray']) assert.equal(encode(tag(type,[])).bytes.length,5);
  assert.deepEqual(encode(tag('compound',{})).bytes,Buffer.from([10,0]));
});

test('Compound支持空名称、中文、null原型与特殊属性名，不丢字段', () => {
  const compound=Object.create(null);
  compound['']=tag('byte',1);
  compound.__proto__=tag('byte',2);
  compound.constructor=tag('byte',3);
  const bytes=encode(tag('compound',compound)).bytes;
  assert.deepEqual(bytes,Buffer.from('0a010000010100095f5f70726f746f5f5f0201000b636f6e7374727563746f720300','hex'));
  const nonenumerable={};
  Object.defineProperty(nonenumerable,'a',{value:tag('byte',4)});
  assert.deepEqual(encode(tag('compound',nonenumerable)).bytes,Buffer.from('0a010001610400','hex'));
});

test('共享子树允许重复编码，真实循环拒绝且不追加部分根', () => {
  const shared=tag('compound',{x:tag('long',1n)});
  encode(tag('compound',{a:shared,b:shared}));
  const root=tag('compound',/** @type {any} */({}));
  /** @type {any} */(root.value).self=root;
  rejected(root,'invalidNbtValue');
  const recursive={type:'list',value:/** @type {unknown[]} */([])};
  recursive.value.push(recursive);
  rejected(tag('list',recursive),'invalidNbtValue');
});

test('根、list、Compound和数组存取器均拒绝，不调用getter', () => {
  let calls=0;
  const getter=()=>{calls++;return 1;};
  const root={value:1};
  Object.defineProperty(root,'type',{get:getter,enumerable:true});
  rejected(root,'invalidNbtValue');
  const compound={};
  Object.defineProperty(compound,'a',{get:getter,enumerable:true});
  rejected(tag('compound',compound),'invalidNbtValue');
  const list={type:'byte'};
  Object.defineProperty(list,'value',{get:getter,enumerable:true});
  rejected(tag('list',list),'invalidNbtValue');
  const array=[1];
  Object.defineProperty(array,'0',{get:getter,enumerable:true});
  rejected(tag('byteArray',array),'invalidNbtValue');
  assert.equal(calls,0);
});

test('稀疏、额外字段、符号、TypedArray和自定义原型拒绝', () => {
  const extra=Object.assign([1],{extra:2});
  const symbolArray=[1];
  Object.defineProperty(symbolArray,Symbol('x'),{value:2});
  for(const value of [new Array(2),extra,symbolArray,Buffer.from([1]),new Uint8Array([1]),Object.setPrototypeOf([1],null)]) {
    rejected(tag('byteArray',value),'invalidNbtValue');
  }
  const compound={[Symbol('x')]:tag('byte',1)};
  rejected(tag('compound',compound),'invalidNbtValue');
  rejected(Object.assign(tag('byte',1),{extra:true}),'invalidNbtValue');
  rejected(tag('compound',new Date()),'invalidNbtValue');
  let traps=0;
  const proxy=new Proxy(tag('byte',1),{getPrototypeOf(){traps++;return Object.prototype;}});
  rejected(proxy,'invalidNbtValue');
  assert.equal(traps,0);
});

test('Byte/Int/Long数组逐元素保持原始类型与有符号边界', () => {
  rejected(tag('byteArray',[128]),'invalidInteger');
  rejected(tag('intArray',[2147483648]),'invalidInteger');
  rejected(tag('longArray',[1]),'invalidI64');
  rejected(tag('list',{type:'int',value:[tag('int',1)]}),'invalidInteger');
  rejected(tag('string',1),'invalidNbtValue');
  rejected({type:'byte'},'invalidNbtValue');
  rejected(tag('unknown',1),'invalidNbtTag');
  rejected({type:1,value:1},'invalidNbtTag');
});

test('显式栈接受512层List/Compound，513层拒绝，空容器也计深度', () => {
  encode(compounds(512));
  encode(lists(512));
  rejected(compounds(513),'nbtDepthLimit');
  rejected(lists(513),'nbtDepthLimit');
  encode(compounds(511,tag('list',{type:'end',value:[]})));
  rejected(compounds(512,tag('list',{type:'end',value:[]})),'nbtDepthLimit');
});

test('数字ByteArray与List实际元素进入共享节点预算，先拒绝再追加', () => {
  assert.equal(encode(undefined,{optional:true},{maxNodes:0}).snapshot.nodes,0);
  assert.equal(encode(tag('byteArray',[1,2]),{}, {maxNodes:3}).snapshot.nodes,3);
  assert.equal(encode(tag('list',{type:'byte',value:[1,2]}),{}, {maxNodes:3}).snapshot.nodes,3);
  for(const type of ['byteArray','intArray','longArray']) {
    const writer=createWireWriter({maxNodes:2});
    writer.writeUInt8(42);
    assert.throws(()=>writeWireNbt(writer,tag(type,type==='longArray'?[1n,2n]:[1,2])),{code:'nodeLimit'});
    assert.equal(writer.position,1);
    assert.deepEqual(writer.finish(),Buffer.from([42]));
  }
  const shared=createWireWriter({maxNodes:2});
  writeWireNbt(shared,tag('byte',1));
  writeWireNbt(shared,tag('byte',2));
  assert.throws(()=>writeWireNbt(shared,tag('byte',3)),{code:'nodeLimit'});
  assert.deepEqual(shared.finish(),Buffer.from([1,1,1,2]));
});

test('最大ByteArray数字序列在固定节点及步骤预算内编码', () => {
  const length=wireWriterLimits.maxNodes-1;
  const result=encode(tag('byteArray',Array(length).fill(-1)));
  assert.equal(result.snapshot.nodes,wireWriterLimits.maxNodes);
  assert.equal(result.bytes.length,length+5);
  assert.equal(result.bytes.at(-1),255);
});

test('精确步骤预算通过，少一步与零预算失败不改变已有字节', () => {
  const value=tag('compound',{a:tag('string','a\u0000😀'),b:tag('intArray',[1,2])});
  const expected=encode(value);
  assert.deepEqual(encode(value,{}, {maxSteps:expected.snapshot.steps,maxNodes:expected.snapshot.nodes}).bytes,expected.bytes);
  const writer=createWireWriter({maxSteps:expected.snapshot.steps-2});
  assert.throws(()=>writeWireNbt(writer,value),{code:'stepLimit'});
  assert.equal(writer.position,0);
  const zero=createWireWriter({maxSteps:0});
  assert.throws(()=>writeWireNbt(zero,undefined,{optional:true}),{code:'stepLimit'});
  assert.equal(zero.position,0);
});

test('调用方包体余量不足有限失败，NBT错误与写入均保护先前字段', () => {
  const writer=createWireWriter();
  writer.writeBytes(Buffer.alloc(wireWriterLimits.maxBodyBytes-2,42));
  const position=writer.position;
  assert.throws(()=>writeWireNbt(writer,tag('string','a')),{code:'bodyLimit'});
  assert.equal(writer.position,position);
  assert.equal(writer.finish().at(-1),42);
  rejected(tag('compound',{first:tag('byte',1),last:tag('int','bad')}),'invalidInteger');
});

test('输入树和数组保持不变，结果复制不共享内部缓冲', () => {
  const value=tag('compound',{a:tag('list',{type:'compound',value:[{b:tag('long',9007199254740993n)}]}),c:tag('byteArray',[1,-1])});
  const saved=structuredClone(value);
  const writer=createWireWriter();
  writeWireNbt(writer,value);
  const first=writer.finish();
  first.fill(0);
  const second=writer.finish();
  assert.equal(second[0],10);
  assert.deepEqual(value,saved);
});
