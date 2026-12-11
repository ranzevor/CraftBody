import test from 'node:test';
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { NbtDataError,nbtDataLimits,snapshotNbtData } from '../src/contracts/nbt-data.js';

/** @param {Record<string,any>} [value] */
function compound(value={}) {return {type:'compound',value};}
/** @param {unknown} value @param {string} code @param {import('../src/contracts/nbt-data.js').NbtSnapshotOptions} [options] */
function rejected(value,code,options) {
  assert.throws(()=>snapshotNbtData(value,options),error=>error instanceof NbtDataError&&error.code===code);
}
/** @param {any} value */
function frozenTree(value) {
  const stack=[value];
  while(stack.length) {
    const item=stack.pop();
    if(item&&typeof item==='object') {
      assert.ok(Object.isFrozen(item));
      for(const key of Reflect.ownKeys(item)) {
        if(key!=='length')stack.push(Object.getOwnPropertyDescriptor(item,key)?.value);
      }
    }
  }
}

test('NBT 快照固定默认预算，调用方只可降低节点与 UTF-8 字节预算',()=>{
  assert.deepEqual(nbtDataLimits,{maxNodes:262144,maxTextBytes:2097151,maxObjectDepth:2048,maxContainerDepth:512});
  assert.ok(Object.isFrozen(nbtDataLimits));
  const result=snapshotNbtData(compound(),{maxNodes:3,maxTextBytes:17});
  assert.deepEqual(result.usage,{nodes:3,textBytes:17});frozenTree(result);
  rejected(compound(),'nbtNodeLimit',{maxNodes:0});
  rejected(compound(),'nbtTextLimit',{maxTextBytes:0});
  for(const options of [
    {maxNodes:nbtDataLimits.maxNodes+1},{maxTextBytes:nbtDataLimits.maxTextBytes+1},
    {maxNodes:-1},{maxTextBytes:-1},{maxNodes:1.5},{maxTextBytes:NaN},
    {maxNodes:Infinity},{maxTextBytes:1n},{maxNodes:'3'},{maxNodes:undefined},
    {maxTextBytes:null},{maxNodes:9007199254740992},{maxContainerDepth:1},
  ])rejected(compound(),'invalidNbtLimits',/** @type {any} */(options));
});

test('NBT 根默认只接受 Compound，显式准入全部载荷与 End 根',()=>{
  const payloads={
    byte:-128,short:32767,int:-2147483648,long:9007199254740993n,
    float:Math.fround(0.1),double:-0,byteArray:[-128,127],string:'值',
    list:{type:'int',value:[-1,1]},compound:{},intArray:[-2147483648,2147483647],
    longArray:[-(1n<<63n),(1n<<63n)-1n],
  };
  for(const [type,value] of Object.entries(payloads)) {
    const input={type,value};
    if(type!=='compound')rejected(input,'invalidNbtTag');
    const result=snapshotNbtData(input,{rootTypes:[type]});
    assert.deepEqual(result.value,input);frozenTree(result);
  }
  const end=snapshotNbtData({type:'end',value:undefined},{rootTypes:['end']});
  assert.deepEqual(end.value,{type:'end',value:undefined});assert.ok(Object.hasOwn(end.value,'value'));
  assert.deepEqual(end.usage,{nodes:3,textBytes:12});
  rejected({type:'end',value:0},'invalidNbtTag',{rootTypes:['end']});
  rejected(compound({x:{type:'end',value:undefined}}),'invalidNbtData',{rootTypes:['compound','end']});
  for(const input of [
    {type:'end',value:undefined},compound({x:{type:'int',value:undefined}}),
    compound({x:{type:undefined,value:1}}),compound({x:{type:'intArray',value:[undefined]}}),
    {type:'end',value:undefined,extra:1},
  ])rejected(input,'invalidNbtData');
});

test('NBT 所有有符号数值范围保留完整整数、负零及非有限浮点值',()=>{
  const input=compound({
    byte:{type:'list',value:{type:'byte',value:[-128,127,-0]}},
    short:{type:'list',value:{type:'short',value:[-32768,32767]}},
    int:{type:'list',value:{type:'int',value:[-2147483648,2147483647]}},
    long:{type:'list',value:{type:'long',value:[-(1n<<63n),(1n<<63n)-1n]}},
    float:{type:'list',value:{type:'float',value:[NaN,Infinity,-Infinity,-0,Math.fround(0.1),0.1]}},
    double:{type:'list',value:{type:'double',value:[NaN,Infinity,-Infinity,-0,Number.MIN_VALUE,Number.MAX_VALUE]}},
  });
  const result=snapshotNbtData(input).value;
  assert.deepEqual(result,input);
  assert.ok(Number.isNaN(result.value.float.value.value[0]));
  assert.ok(Object.is(result.value.float.value.value[3],-0));
  assert.ok(Object.is(result.value.double.value.value[3],-0));
  assert.equal(result.value.float.value.value[4],Math.fround(0.1));
  assert.equal(result.value.float.value.value[5],0.1);
});

test('NBT 拒绝标量越界、类型转换及混合整数数组',()=>{
  for(const tag of [
    {type:'byte',value:-129},{type:'byte',value:128},{type:'short',value:-32769},
    {type:'short',value:32768},{type:'int',value:-2147483649},{type:'int',value:2147483648},
    {type:'int',value:0.5},{type:'byte',value:NaN},{type:'int',value:Infinity},
    {type:'long',value:9007199254740992},{type:'long',value:-(1n<<63n)-1n},
    {type:'long',value:1n<<63n},{type:'float',value:'1'},{type:'double',value:1n},
    {type:'string',value:1},{type:'byteArray',value:[0,128]},
    {type:'intArray',value:[0,-2147483649]},{type:'intArray',value:[0,1.5]},
    {type:'longArray',value:[1n,1]},{type:'longArray',value:[0n,1n<<63n]},
  ])rejected(compound({x:tag}),'invalidNbtTag');
  for(const tag of [{type:'byte',value:true},{type:'string',value:null},{type:'float',value:new Number(1)}]) {
    rejected(compound({x:tag}),'invalidNbtData');
  }
});

test('NBT 空列表保留全部 u8 类型以及合法名称，非空列表需要合法载荷类型',()=>{
  for(let type=0;type<=255;type++) {
    const input={type:'list',value:{type,value:[]}};
    assert.deepEqual(snapshotNbtData(input,{rootTypes:['list']}).value,input);
  }
  for(const type of ['end','byte','short','int','long','float','double','byteArray','string','list','compound','intArray','longArray']) {
    const input={type:'list',value:{type,value:[]}};
    assert.deepEqual(snapshotNbtData(input,{rootTypes:['list']}).value,input);
  }
  for(const type of [-1,256,0.5,NaN,Infinity,'unknown',undefined,0n]) {
    rejected({type:'list',value:{type,value:[]}},type===undefined?'invalidNbtData':'invalidNbtTag',{rootTypes:['list']});
  }
  for(const type of [0,1,255,'end']) {
    rejected({type:'list',value:{type,value:[1]}},'invalidNbtTag',{rootTypes:['list']});
  }
});

test('NBT List 使用未包装载荷，递归列表与 Compound 元素完整隔离冻结',()=>{
  const input=compound({
    compounds:{type:'list',value:{type:'compound',value:[{x:{type:'int',value:1}},{x:{type:'short',value:2}}]}},
    lists:{type:'list',value:{type:'list',value:[{type:'end',value:[]},{type:'longArray',value:[[-1n],[1n]]}]}},
  });
  const result=snapshotNbtData(input);
  assert.deepEqual(result.value,input);frozenTree(result);
  input.value.compounds.value.value[0].x.value=8;
  input.value.lists.value.value[1].value[0][0]=5n;
  assert.equal(result.value.value.compounds.value.value[0].x.value,1);
  assert.equal(result.value.value.lists.value.value[1].value[0][0],-1n);
  rejected(compound({x:{type:'list',value:{type:'int',value:[{type:'int',value:1}]}}}),'invalidNbtTag');
});

test('NBT Compound 特殊字段名与孤立代理文本保持原始值和 UTF-8 计费',()=>{
  const payload=Object.create(null);
  for(const key of ['__proto__','constructor','prototype','toJSON']) {
    Object.defineProperty(payload,key,{value:{type:'string',value:key},enumerable:false,writable:true});
  }
  const result=snapshotNbtData(compound(payload));
  assert.equal(Object.getPrototypeOf(result.value.value),Object.prototype);
  for(const key of ['__proto__','constructor','prototype','toJSON']) {
    assert.ok(Object.hasOwn(result.value.value,key));assert.equal(result.value.value[key].value,key);
  }
  assert.equal(Object.getPrototypeOf({}),Object.prototype);
  const input=compound({['\udfff\0']:{type:'string',value:'\0😀\ud800'}});
  const text=snapshotNbtData(input,{maxNodes:6,maxTextBytes:44});
  assert.deepEqual(text.value,input);assert.deepEqual(text.usage,{nodes:6,textBytes:44});
  assert.equal(text.value.value['\udfff\0'].value,'\0😀\ud800');
  rejected(input,'nbtTextLimit',{maxTextBytes:43});
});

test('NBT 快照按原记录与数组字段计节点、字段名及文本字节',()=>{
  const input=compound({
    x:{type:'string',value:'猫'},
    a:{type:'intArray',value:[-1,0,1]},
  });
  const result=snapshotNbtData(input,{maxNodes:12,maxTextBytes:57});
  assert.deepEqual(result.usage,{nodes:12,textBytes:57});assert.deepEqual(result.value,input);
  rejected(input,'nbtNodeLimit',{maxNodes:11});
  rejected(input,'nbtTextLimit',{maxTextBytes:56});
  assert.ok(Object.isFrozen(result));assert.ok(Object.isFrozen(result.usage));
});

test('NBT 共享输入子树复制为彼此独立的快照，不冻结或改变输入',()=>{
  const leaf={type:'string',value:'原值'},input=compound({a:leaf,b:leaf});
  const first=snapshotNbtData(input),second=snapshotNbtData(input);
  assert.notEqual(first.value,input);assert.notEqual(first.value.value.a,leaf);
  assert.notEqual(first.value.value.a,first.value.value.b);
  assert.notEqual(first.value.value.a,second.value.value.a);
  assert.equal(Object.isFrozen(leaf),false);assert.equal(Object.isFrozen(input.value),false);
  leaf.value='变化';delete input.value.b;
  assert.equal(first.value.value.a.value,'原值');assert.equal(first.value.value.b.value,'原值');
  assert.throws(()=>{first.value.value.a.value='修改';},TypeError);frozenTree(first);
});

test('NBT 不执行 Proxy、撤销代理、访问器或隐藏转换',()=>{
  let reads=0;
  const trap=()=>{reads++;throw new Error('不得读取');};
  const proxy=new Proxy(compound(),{get:trap,ownKeys:trap,getPrototypeOf:trap,getOwnPropertyDescriptor:trap});
  const revoked=Proxy.revocable(compound(),{});revoked.revoke();
  const fieldGetter=Object.defineProperty({value:{}},'type',{get:trap});
  const compoundGetter=Object.defineProperty({},'x',{get:trap});
  /** @type {unknown[]} */const arrayGetter=Object.defineProperty([],0,{get:trap});
  const valueOf={valueOf:trap};
  const conversion={toJSON:trap,[Symbol.toPrimitive]:trap};
  for(const input of [
    proxy,revoked.proxy,fieldGetter,compound(compoundGetter),
    compound({x:{type:'intArray',value:arrayGetter}}),
    compound({x:{type:'int',value:valueOf}}),compound({x:{type:'string',value:conversion}}),
  ])rejected(input,'invalidNbtData');
  for(const input of [
    Object.assign(compound(),{toJSON:trap}),
    Object.assign({type:'int',value:1},{valueOf:trap}),
  ])assert.throws(()=>snapshotNbtData(input),NbtDataError);
  assert.equal(reads,0);
});

test('NBT 拒绝库对象、自定义原型、符号字段及 Tag 额外字段',()=>{
  class Tag {constructor(){this.type='compound';this.value={};}}
  for(const input of [new Map(),new Date(),new Tag(),Object.create(compound()),Buffer.from([0])]) {
    rejected(input,'invalidNbtData');
  }
  const symbol=Object.assign(compound(),{[Symbol('extra')]:1});
  rejected(symbol,'invalidNbtData');
  for(const input of [
    {...compound(),extra:1},{type:'compound'},{value:{}},
    compound({x:{type:'int',value:1,name:'x'}}),
    compound({x:{type:'list',value:{type:'int',value:[],extra:1}}}),
  ])rejected(input,'invalidNbtTag');
  const hidden=Object.defineProperty(compound(),'extra',{value:1});
  rejected(hidden,'invalidNbtTag');
});

test('NBT 数组必须连续，拒绝尾部空洞、额外字段、符号及非普通数组',()=>{
  const trailing=[1];trailing.length=2;
  const extra=Object.assign([1],{extra:1});
  const hidden=Object.defineProperty([1],'extra',{value:1});
  const symbol=Object.assign([1],{[Symbol('extra')]:1});
  class Values extends Array {}
  for(const values of [[,1],trailing,extra,hidden,symbol,new Values(1),new Int32Array([1]),Buffer.from([1])]) {
    rejected(compound({x:{type:'intArray',value:values}}),'invalidNbtData');
  }
  const maximum=new Array(nbtDataLimits.maxNodes);
  rejected(compound({x:{type:'intArray',value:maximum}}),'invalidNbtData');
  rejected(compound({x:{type:'intArray',value:Array(nbtDataLimits.maxNodes).fill(0)}}),'nbtNodeLimit');
});

test('NBT 根类型选项拒绝代理、访问器、空缺和未知字段，不执行读取',()=>{
  let reads=0;const trap=()=>{reads++;throw new Error('不得读取');};
  const proxy=new Proxy({rootTypes:['compound']},{get:trap,ownKeys:trap,getPrototypeOf:trap});
  const revoked=Proxy.revocable(['compound'],{});revoked.revoke();
  const rootGetter=Object.defineProperty({},'rootTypes',{get:trap});
  const numberGetter=Object.defineProperty({},'maxNodes',{get:trap});
  /** @type {unknown[]} */const listGetter=Object.defineProperty([],0,{get:trap});
  const extra=Object.assign(['compound'],{extra:1});
  for(const options of [
    proxy,rootGetter,numberGetter,null,[],new Map(),{rootTypes:revoked.proxy},
    {rootTypes:[]},{rootTypes:'compound'},{rootTypes:['unknown']},
    {rootTypes:['compound','compound']},{rootTypes:[, 'compound']},
    {rootTypes:listGetter},{rootTypes:extra},{rootTypes:[0]},{unknown:1},
    {rootTypes:Object.assign(['compound'],{[Symbol('extra')]:1})},
  ])rejected(compound(),'invalidNbtLimits',/** @type {any} */(options));
  assert.equal(reads,0);
  const options=Object.create(null);
  Object.defineProperty(options,'rootTypes',{value:['compound']});
  Object.defineProperty(options,'maxNodes',{value:3});
  assert.deepEqual(snapshotNbtData(compound(),options).usage,{nodes:3,textBytes:17});
});

test('NBT 循环检测覆盖 Compound、List 与数组，不误拒共享子树',()=>{
  /** @type {any} */const compoundCycle=compound();compoundCycle.value.x=compoundCycle;
  /** @type {any} */const listCycle={type:'list',value:{type:'list',value:[]}};listCycle.value.value.push(listCycle.value);
  /** @type {any[]} */const arrayCycle=[];arrayCycle.push(arrayCycle);
  rejected(compoundCycle,'nbtDepthLimit');
  rejected(listCycle,'nbtDepthLimit',{rootTypes:['list']});
  rejected(compound({x:{type:'intArray',value:arrayCycle}}),'nbtDepthLimit');
  const shared={type:'list',value:{type:'int',value:[1,2]}};
  assert.deepEqual(snapshotNbtData(compound({a:shared,b:shared})).value,compound({a:shared,b:shared}));
});

test('NBT 512 层容器可迭代复制，513 层在不同容器组合下被拒绝',()=>{
  for(const kind of ['compound','list','mixed']) {
    /** @type {any} */let value={type:'int',value:1};
    for(let depth=0;depth<512;depth++) {
      if(kind==='compound'||kind==='mixed'&&depth%2===0)value=compound({x:value});
      else value={type:'list',value:{type:value.type,value:[value.value]}};
    }
    const options={rootTypes:['compound','list']};
    const result=snapshotNbtData(value,options);frozenTree(result);
    rejected(compound({x:value}),'nbtDepthLimit',options);
  }
});

test('NBT 对象深度防护独立于容器验证，拒绝畸形超深树而不耗尽调用栈',()=>{
  /** @type {any} */let payload={};
  for(let depth=0;depth<2047;depth++)payload={x:payload};
  rejected(compound(payload),'invalidNbtTag');
  rejected(compound({x:payload}),'nbtDepthLimit');
});

test('NBT 超预算或后部畸形均整体失败，输入与既有快照保持完整',()=>{
  const input=compound({a:{type:'int',value:1},z:{type:'short',value:2}});
  const prior=snapshotNbtData(input);
  input.value.z.value=32768;
  /** @type {unknown} */let delivered=prior;
  assert.throws(()=>{delivered=snapshotNbtData(input);},NbtDataError);
  assert.equal(delivered,prior);assert.equal(prior.value.value.z.value,2);assert.equal(input.value.z.value,32768);
  const text=compound({x:{type:'string',value:'x'.repeat(nbtDataLimits.maxTextBytes+1)}});
  rejected(text,'nbtTextLimit');
  assert.equal(text.value.x.value.length,nbtDataLimits.maxTextBytes+1);
});
