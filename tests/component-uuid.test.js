import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { JavaHexIntegerError,parseJavaHexInteger } from '../src/contracts/java-hex-integer.js';
import { ComponentUuidError,decodeComponentUuid,parseJavaUuid } from '../src/adapters/minecraft/componentUuid.js';
import { ComponentNbtOpsError,createComponentNbtOps } from '../src/adapters/minecraft/componentNbtOps.js';

const reference=JSON.parse(readFileSync(new URL('./fixtures/component-uuid-reference.json',import.meta.url),'utf8'));
/** @param {string} units */
function fromUnits(units) {
  return (units.match(/.{4}/g)??[]).map(unit=>String.fromCharCode(parseInt(unit,16))).join('');
}
/** @param {()=>unknown} operation @param {string} code */
function hardFailure(operation,code) {
  assert.throws(operation,error=>error instanceof ComponentNbtOpsError&&error.code===code);
}

test('Java21实际UUID.fromString的96组独立结果核验标准、短组、截位和Unicode输入',()=>{
  assert.equal(reference.javaVersion,'21.0.12.1+1-LTS');
  assert.equal(reference.archiveSha256,'d35f31e712f0fcf6ac5a093edc90204fbff22f720ba3950bd09d331d5e621636');
  assert.equal(createHash('sha256').update(readFileSync(new URL(
    '../research/protocol/probes/ComponentUuidProbe.java',import.meta.url))).digest('hex'),reference.sourceSha256);
  assert.equal(reference.cases.length,96);
  assert.equal(reference.cases.filter(/** @param {any} row */row=>row.uuid!==null).length,22);
  for(const row of reference.cases) {
    const input=fromUnits(row.inputUnits),ops=createComponentNbtOps({type:'string',value:input});
    if(row.uuid===null) {
      assert.throws(()=>parseJavaUuid(input),ComponentUuidError,row.inputUnits);
      assert.throws(()=>decodeComponentUuid(ops,ops.root),ComponentUuidError,row.inputUnits);
    } else {
      assert.equal(parseJavaUuid(input),row.uuid,row.inputUnits);
      assert.equal(decodeComponentUuid(ops,ops.root),row.uuid,row.inputUnits);
    }
  }
});

test('Java21 Character.digit(char,16)的全部65536个UTF16单元与公共整数解析一致',()=>{
  assert.equal(reference.digitRanges.length,41);
  let accepted=0;
  for(let unit=0;unit<=65535;unit++) {
    const range=reference.digitRanges.find(/** @param {number[]} range */range=>unit>=range[0]&&unit<=range[1]);
    const value=String.fromCharCode(unit);
    if(range) {assert.equal(parseJavaHexInteger(value,32),BigInt(range[2]+unit-range[0]));accepted++;}
    else assert.throws(()=>parseJavaHexInteger(value,32),JavaHexIntegerError);
  }
  assert.equal(accepted,394);
});

test('公共Java十六进制整数保持signed32/64边界、符号、前导零及对象拒绝',()=>{
  assert.equal(parseJavaHexInteger('7fffffff',32),2147483647n);
  assert.equal(parseJavaHexInteger('-80000000',32),-2147483648n);
  assert.equal(parseJavaHexInteger('7fffffffffffffff',64),(1n<<63n)-1n);
  assert.equal(parseJavaHexInteger('-8000000000000000',64),-(1n<<63n));
  assert.equal(parseJavaHexInteger('+0001',32),1n);
  assert.equal(parseJavaHexInteger('-0',32),0n);
  assert.equal(parseJavaHexInteger('0'.repeat(65535)+'1',32),1n);
  for(const [value,width] of [['80000000',32],['-80000001',32],
    ['8000000000000000',64],['-8000000000000001',64],['+',32],['-',64],
    ['0x1',32],[' 1',32],['1 ',32],['1_0',32],['++1',32],['',64],['1',16]]) {
    assert.throws(()=>parseJavaHexInteger(value,/** @type {32|64} */(width)),JavaHexIntegerError);
  }
  let calls=0;const trap=()=>{calls++;throw new Error('不得读取');};
  for(const input of [new String('1'),new Proxy({},{get:trap,ownKeys:trap}),{toString:trap},1,1n,null]) {
    assert.throws(()=>parseJavaHexInteger(input,32),JavaHexIntegerError);
    assert.throws(()=>parseJavaUuid(input),ComponentUuidError);
  }
  assert.equal(calls,0);
});

test('Component UUID接受四项byte/int/long数组并按Java intValue保留位次',()=>{
  /** @type {[string,any[],string][]} */const cases=[
    ['byteArray',[1,2,3,4],'00000001-0000-0002-0000-000300000004'],
    ['intArray',[-1,0,2147483647,-2147483648],'ffffffff-0000-0000-7fff-ffff80000000'],
    ['longArray',[(1n<<32n)+1n,-1n,-(1n<<63n),(1n<<63n)-1n],'00000001-ffff-ffff-0000-0000ffffffff'],
  ];
  for(const [type,value,expected] of cases) {
    const ops=createComponentNbtOps({type,value}),first=decodeComponentUuid(ops,ops.root),usage=ops.usage();
    assert.equal(first,expected);assert.equal(decodeComponentUuid(ops,ops.root),expected);
    assert.deepEqual(ops.usage(),usage);
  }
});

test('Component UUID接受数值List与一次解包后的异质数值，浮点按boxed intValue',()=>{
  for(const type of ['float','double']) {
    const ops=createComponentNbtOps({type:'list',value:{type,value:[1.9,-0.9,Infinity,NaN]}});
    assert.equal(decodeComponentUuid(ops,ops.root),'00000001-0000-0000-7fff-ffff00000000');
  }
  const ops=createComponentNbtOps({type:'list',value:{type:'compound',value:[
    {'':{type:'byte',value:1}},{'':{type:'int',value:2}},
    {'':{type:'long',value:3n}},{'':{type:'float',value:4.9}},
  ]}});
  assert.equal(decodeComponentUuid(ops,ops.root),'00000001-0000-0002-0000-000300000004');
});

test('Component UUID错误数量及非数值列表整体拒绝，不生成无用途的大列表视图',()=>{
  for(const length of [0,1,3,5,90000]) {
    const ops=createComponentNbtOps({type:'intArray',value:Array(length).fill(0)}),before=ops.usage();
    assert.throws(()=>decodeComponentUuid(ops,ops.root),ComponentUuidError);
    assert.deepEqual(ops.usage(),before);
  }
  for(const input of [
    {type:'list',value:{type:'string',value:['1','2','3','4']}},
    {type:'list',value:{type:'compound',value:Array(4).fill({'':{type:'compound',value:{'':{type:'int',value:1}}}})}},
    {type:'compound',value:{}},{type:'int',value:1},{type:'end',value:undefined},
  ]) {
    const ops=createComponentNbtOps(input);assert.throws(()=>decodeComponentUuid(ops,ops.root),ComponentUuidError);
  }
});

test('Component UUID硬预算与外来Tag错误保持原类型，原树和后续读取仍完整',()=>{
  const source={type:'intArray',value:[1,2,3,4]};
  const root=createComponentNbtOps(source),baseline=root.usage();
  for(const [options,code] of [
    [{maxNodes:baseline.nodes},'nbtNodeLimit'],[{maxTextBytes:baseline.textBytes},'nbtTextLimit'],
  ]) {
    const ops=createComponentNbtOps(source,/** @type {any} */(options)),before=ops.usage();
    hardFailure(()=>decodeComponentUuid(ops,ops.root),/** @type {string} */(code));assert.deepEqual(ops.usage(),before);
    assert.deepEqual(ops.root,source);
  }
  const other=createComponentNbtOps({type:'string',value:'1-2-3-4-5'});
  hardFailure(()=>decodeComponentUuid(other,undefined),'foreignNbtTag');
  hardFailure(()=>decodeComponentUuid(root,other.root),'foreignNbtTag');
  let calls=0;const trap=()=>{calls++;throw new Error('不得读取');};
  const proxy=new Proxy(other.root,{get:trap,ownKeys:trap,getPrototypeOf:trap});
  hardFailure(()=>decodeComponentUuid(root,proxy),'foreignNbtTag');assert.equal(calls,0);
  const input=createComponentNbtOps(source);source.value[0]=99;
  assert.equal(decodeComponentUuid(input,input.root),'00000001-0000-0002-0000-000300000004');
});
