import test from 'node:test';
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { RegistryDataError,snapshotRegistryNbt,registryNbtLimits } from '../src/adapters/minecraft/registryNbt.js';
import { nbtDataLimits,snapshotNbtData } from '../src/contracts/nbt-data.js';

/** @param {Record<string,any>} [value] */
function compound(value={}) { return {type:'compound',value}; }
/** @param {unknown} value @param {string} code */
function rejected(value,code) { assert.throws(()=>snapshotRegistryNbt(value),error=>/** @type {any} */(error).code===code); }

test('注册NBT复制保留signed64、有符号数组、特殊键与空列表原始类型',()=>{
  const value=compound({
    large:{type:'long',value:9007199254740993n},
    longs:{type:'longArray',value:[-(1n<<63n),(1n<<63n)-1n]},
    bytes:{type:'byteArray',value:[-128,-1,0,127]},
    ints:{type:'intArray',value:[-2147483648,2147483647]},
    empty:{type:'list',value:{type:255,value:[]}},
    floats:{type:'list',value:{type:'float',value:[NaN,Infinity,-Infinity]}},
  });
  Object.defineProperty(value.value,'__proto__',{value:{type:'string',value:'原样保留'},enumerable:true,writable:true});
  Object.defineProperty(value.value,'constructor',{value:{type:'string',value:'名字'},enumerable:true,writable:true});
  const snapshot=snapshotRegistryNbt(value);
  assert.deepEqual(snapshot.value,value);
  assert.equal(snapshot.value.value.__proto__.value,'原样保留');
  assert.ok(Object.isFrozen(snapshot.value.value.longs.value));
  assert.ok(Object.isFrozen(snapshot.value.value.empty.value.value));
  assert.ok(Object.isFrozen(snapshot.value.value.floats.value.value));
  value.value.large.value=0n;value.value.bytes.value[0]=0;
  assert.equal(snapshot.value.value.large.value,9007199254740993n);
  assert.equal(snapshot.value.value.bytes.value[0],-128);
  assert.equal(Object.isFrozen(value.value),false);
  assert.ok(snapshot.usage.nodes>0);assert.ok(snapshot.usage.textBytes>0);
});

test('NBT列表原始载荷与共享输入子树复制成独立不可变数据',()=>{
  const leaf={type:'string',value:'值'};
  const value=compound({
    a:leaf,b:leaf,
    list:{type:'list',value:{type:'compound',value:[{x:{type:'int',value:1}},{x:{type:'short',value:2}}]}},
    nested:{type:'list',value:{type:'list',value:[{type:'end',value:[]},{type:'byte',value:[-1,1]}]}},
  });
  const result=snapshotRegistryNbt(value).value;
  assert.deepEqual(result,value);assert.notEqual(result.value.a,result.value.b);
  assert.ok(Object.isFrozen(result.value.list.value.value[0].x));
  assert.throws(()=>{result.value.list.value.value.push({});},TypeError);
});

test('注册NBT拒绝Proxy、访问器、库对象和额外字段且不调用getter/trap',()=>{
  let calls=0;const getter=Object.defineProperty({},'type',{get(){calls++;return 'compound';}});
  const proxy=new Proxy(compound(),{ownKeys(){calls++;return [];}});
  /** @type {unknown[]} */const array=Object.defineProperty([],0,{get(){calls++;return 1;}});
  for(const value of [proxy,getter,compound({x:{type:'int',value:array}}),new Map(),Buffer.from([0]),compound({x:{type:'byteArray',value:Buffer.from([1])}}),{...compound(),extra:1}])assert.throws(()=>snapshotRegistryNbt(value));
  assert.equal(calls,0);
});

test('注册NBT拒绝缺失、非法标量、空缺数组和循环而不产生快照',()=>{
  /** @type {any} */const cycle=compound();cycle.value.x=cycle;
  for(const value of [
    undefined,null,1,'nbt',compound({x:{type:'byte',value:128}}),compound({x:{type:'short',value:32768}}),
    compound({x:{type:'int',value:2147483648}}),compound({x:{type:'long',value:9007199254740992}}),
    compound({x:{type:'long',value:1n<<63n}}),compound({x:{type:'string',value:true}}),
    compound({x:{type:'byteArray',value:[-129]}}),compound({x:{type:'intArray',value:[1.1]}}),
    compound({x:{type:'longArray',value:[1]}}),compound({x:{type:'list',value:{type:'end',value:[1]}}}),
    compound({x:{type:'list',value:{type:256,value:[]}}}),compound({x:{type:'list',value:{type:'invalid',value:[]}}}),
    compound({x:{type:'intArray',value:[,1]}}),compound({x:{type:'int',value:1,name:'x'}}),cycle,
  ])assert.throws(()=>snapshotRegistryNbt(value));
});

test('注册NBT按512容器深度检查，迭代复制不由JavaScript调用栈决定',()=>{
  /** @type {any} */let value={type:'int',value:1};
  for(let depth=0;depth<512;depth++)value=compound({x:value});
  const result=snapshotRegistryNbt(value).value;
  assert.ok(Object.isFrozen(result));
  rejected(compound({x:value}),'registryDepthLimit');
});

test('注册NBT节点与文本预算在边界拒绝，不裁剪树或返回部分值',()=>{
  rejected(compound({x:{type:'string',value:'x'.repeat(registryNbtLimits.maxTextBytes+1)}}),'registryTextLimit');
  rejected(compound({x:{type:'intArray',value:Array(registryNbtLimits.maxNodes).fill(0)}}),'registryNodeLimit');
  const value=compound({x:{type:'string',value:'x'.repeat(registryNbtLimits.maxTextBytes-64)}});
  assert.equal(snapshotRegistryNbt(value).value.value.x.value.length,registryNbtLimits.maxTextBytes-64);
});

test('注册NBT共享默认预算与计费，返回值仍为独立冻结完整Tag',()=>{
  assert.equal(registryNbtLimits,nbtDataLimits);
  const input=compound({a:{type:'intArray',value:Array.from({length:12},(_,index)=>index-6)}});
  const result=snapshotRegistryNbt(input),shared=snapshotNbtData(input);
  assert.deepEqual(result.usage,{nodes:18,textBytes:49});
  assert.deepEqual(result,shared);assert.notEqual(result.value,shared.value);
  assert.ok(Object.isFrozen(result));assert.ok(Object.isFrozen(result.usage));
  input.value.a.value[11]=999;
  assert.equal(result.value.value.a.value[11],5);
});

test('注册NBT保留原浮点精度、负零与孤立代理文本，不采用MUTF8预算',()=>{
  const input=compound({
    float:{type:'float',value:0.1},
    zero:{type:'double',value:-0},
    nan:{type:'float',value:NaN},
    inf:{type:'double',value:Infinity},
    text:{type:'string',value:'\0😀\ud800'},
  });
  const result=snapshotRegistryNbt(input);
  assert.deepEqual(result.value,input);assert.equal(result.value.value.float.value,0.1);
  assert.ok(Object.is(result.value.value.zero.value,-0));assert.ok(Number.isNaN(result.value.value.nan.value));
  assert.equal(result.value.value.inf.value,Infinity);assert.equal(result.value.value.text.value,'\0😀\ud800');
  assert.deepEqual(result.usage,snapshotNbtData(input).usage);
});

test('注册NBT保留Compound根与undefined的旧错误码，共享End准入不扩散到注册条目',()=>{
  const end={type:'end',value:undefined};
  assert.deepEqual(snapshotNbtData(end,{rootTypes:['end']}).value,end);
  for(const input of [
    end,undefined,null,compound({x:{type:undefined,value:1}}),
    compound({x:{type:'byte',value:undefined}}),compound({x:{type:'intArray',value:[undefined]}}),
    compound({x:{type:'list',value:{type:undefined,value:[]}}}),
    Object.assign(compound(),{extra:undefined}),
  ])rejected(input,'invalidRegistryData');
  for(const input of [{type:'end',value:0},{type:'int',value:1},compound({x:{type:'end',value:1}})]) {
    rejected(input,'invalidRegistryNbt');
  }
});

test('注册NBT保持RegistryDataError及五类旧错误码，不泄漏领域错误对象',()=>{
  /** @type {any} */const cycle=compound();cycle.value.self=cycle;
  const cases=[
    [new Proxy(compound(),{}),'invalidRegistryData'],
    [compound({x:{type:'byte',value:128}}),'invalidRegistryNbt'],
    [compound({x:{type:'intArray',value:Array(registryNbtLimits.maxNodes).fill(0)}}),'registryNodeLimit'],
    [compound({x:{type:'string',value:'x'.repeat(registryNbtLimits.maxTextBytes+1)}}),'registryTextLimit'],
    [cycle,'registryDepthLimit'],
  ];
  for(const [input,code] of cases) {
    assert.throws(()=>snapshotRegistryNbt(input),error=>{
      assert.ok(error instanceof RegistryDataError);assert.equal(error.name,'RegistryDataError');
      assert.equal(error.code,code);assert.equal(typeof error.message,'string');
      assert.ok(error.message.length>0);return true;
    });
  }
});
