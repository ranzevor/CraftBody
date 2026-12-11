import test from 'node:test';
import assert from 'node:assert/strict';
import { createPacketBoundary, PacketBoundaryError } from '../src/adapters/minecraft/packetBoundary.js';
import { createWirePreflight } from '../src/adapters/minecraft/wirePreflight.js';

/** @param {any[]} fields @param {()=>any} params */
function fixture(fields, params) {
  const local = {
    packet:['container',[
      {name:'name',type:['mapper',{type:'varint',mappings:{1:'sample'}}]},
      {name:'params',type:['switch',{compareTo:'name',fields:{sample:'payload'}}]},
    ]],
    payload:['container',fields],
  };
  const data = {version:{minecraftVersion:'1.21.1',version:767,dataVersion:3955},protocol:{status:{toServer:{types:local}}}};
  let parses = 0;
  const boundary = createPacketBoundary({state:'status',direction:'toServer',data,createDeserializer:()=>({
    parsePacketBuffer:body=>{parses++;return {data:{name:'sample',params:params()},metadata:{size:body.length}};},
    destroy:()=>{},
  })});
  return {boundary,get parses(){return parses;}};
}

const nbtField = {name:'nbt',type:'anonymousNbt'};
const body = Buffer.from('010a010001610700','hex');
const expected = {type:'compound',value:{a:{type:'byte',value:7}}};

/** @param {()=>unknown} run @param {string} code */
function rejected(run,code) {
  assert.throws(run,error=>error instanceof PacketBoundaryError && error.code===code);
}

test('整棵NBT替换在候选Proxy、存取器、循环和异常原型的任何遍历之前',()=>{
  let calls=0;
  const handler={get(){calls++;throw new Error('NBT代理不应执行');},getPrototypeOf(){calls++;throw new Error('NBT原型不应执行');},ownKeys(){calls++;throw new Error('NBT键不应执行');}};
  const proxy=new Proxy({},handler);
  const revoked=Proxy.revocable({},handler);revoked.revoke();
  const cycle={};Object.assign(cycle,{self:cycle});
  const accessor={};Object.defineProperty(accessor,'value',{get(){calls++;throw new Error('NBT存取器不应执行');}});
  for(const damaged of [proxy,revoked.proxy,cycle,accessor,Object.create({unexpected:true}),Symbol('损坏候选'),null]) {
    const original={nbt:damaged};
    const port=fixture([nbtField],()=>original);
    try {
      const decoded=port.boundary.decode(body);
      assert.deepEqual(decoded.data.params.nbt,expected);
      assert.equal(original.nbt,damaged);
    } finally {port.boundary.dispose();}
  }
  const params={};Object.defineProperty(params,'nbt',{get(){calls++;throw new Error('根字段存取器不应执行');}});
  const port=fixture([nbtField],()=>params);
  try {assert.deepEqual(port.boundary.decode(body).data.params.nbt,expected);} finally {port.boundary.dispose();}
  assert.equal(calls,0);
});

test('权威NBT只能替换预检路径的字段，其他候选参数的存取器仍拒绝',()=>{
  let calls=0;
  const params={nbt:null};Object.defineProperty(params,'extra',{get(){calls++;return 42;}});
  const port=fixture([nbtField],()=>params);
  try {rejected(()=>port.boundary.decode(body),'invalidValue');assert.equal(calls,0);} finally {port.boundary.dispose();}
});

test('缺失NBT根、容器或数组项明确失败，候选失败后可再次正常解码',()=>{
  let params=/** @type {any} */({});
  const port=fixture([nbtField],()=>params);
  try {
    rejected(()=>port.boundary.decode(body),'invalidNbtPath');
    params={nbt:null};assert.deepEqual(port.boundary.decode(body).data.params.nbt,expected);
  } finally {port.boundary.dispose();}
  const fields=[{name:'items',type:['array',{countType:'varint',type:['container',[nbtField]]}]}];
  const bytes=Buffer.from('01010107','hex');
  for(const params of [{},{items:[]},{items:[{}]}]) {
    const nested=fixture(fields,()=>params);
    try {rejected(()=>nested.boundary.decode(bytes),'invalidNbtPath');} finally {nested.boundary.dispose();}
  }
});

test('option、匿名合并与holder内联的NBT在候选复制前沿完整路径替换',()=>{
  const fields=[
    {anon:true,type:['container',[{name:'first',type:['option','anonymousNbt']}]]},
    {name:'holder',type:['registryEntryHolder',{baseName:'id',otherwise:{name:'inline',type:['container',[nbtField]]}}]},
  ];
  const candidate={first:null,holder:{inline:{nbt:Object.create({damaged:true})}}};
  const original=candidate.holder.inline.nbt;
  const port=fixture(fields,()=>candidate);
  try {
    assert.deepEqual(port.boundary.decode(Buffer.from('01010107000108','hex')).data.params,{
      first:{type:'byte',value:7},holder:{inline:{nbt:{type:'byte',value:8}}},
    });
    assert.equal(candidate.first,null);assert.equal(candidate.holder.inline.nbt,original);
  } finally {port.boundary.dispose();}
});

test('多个NBT根和binary彼此隔离，调用方修改及后续失败不污染新结果',()=>{
  const fields=[nbtField,{name:'second',type:'anonymousNbt'},{name:'bytes',type:['buffer',{count:2}]}];
  const binary=Buffer.from([5,6]);
  const candidate={nbt:null,second:null,bytes:binary};
  const bytes=Buffer.from('010b0000000200000001ffffffff070000000201ffaabb','hex');
  const saved=Buffer.from(bytes);
  const port=fixture(fields,()=>candidate);
  try {
    const first=port.boundary.decode(bytes).data.params;
    assert.deepEqual(first,{nbt:{type:'intArray',value:[1,-1]},second:{type:'byteArray',value:[1,-1]},bytes:binary});
    first.nbt.value[0]=42;first.second.value[0]=42;first.bytes.fill(0);
    const next=port.boundary.decode(bytes).data.params;
    assert.deepEqual(next.nbt.value,[1,-1]);assert.deepEqual(next.second.value,[1,-1]);
    assert.deepEqual(binary,Buffer.from([5,6]));assert.deepEqual(bytes,saved);
    rejected(()=>port.boundary.decode(bytes.subarray(0,-1)),'fieldPreflight');
    assert.deepEqual(port.boundary.decode(bytes).data.params.nbt.value,[1,-1]);
  } finally {port.boundary.dispose();}
});

test('坏MUTF8和节点超量在候选parser之前拒绝，正确输入仍能恢复',()=>{
  const port=fixture([nbtField],()=>({nbt:null}));
  try {
    for(const hex of ['0108000480','01080004f09f9880','010a010001800700']) rejected(()=>port.boundary.decode(Buffer.from(hex,'hex')),'fieldPreflight');
    const large=Buffer.alloc(262149);large[0]=1;large[1]=7;large.writeInt32BE(262143,2);
    rejected(()=>port.boundary.decode(large),'fieldPreflight');assert.equal(port.parses,0);
    assert.deepEqual(port.boundary.decode(body).data.params.nbt,expected);assert.equal(port.parses,1);
  } finally {port.boundary.dispose();}
});

test('NBT路径物化进入共享预算并冻结快照，每次读取具有独立树',()=>{
  const leaf=['array',{countType:'varint',type:'anonymousNbt'}];
  let root=/** @type {any} */(leaf);
  const names=[];
  for(let index=0;index<64;index++){const name=`level${index}`;names.unshift(name);root=['container',[{name,type:root}]];}
  const port=createWirePreflight({types:{},root});
  const input=Buffer.concat([Buffer.from([128,1]),Buffer.from(Array.from({length:128},()=>[1,7]).flat())]);
  assert.throws(()=>port.validate(input,{maxNodes:512}),{code:'nodeLimit'});
  assert.throws(()=>port.validate(input,{maxSteps:512}),{code:'stepLimit'});
  const result=port.validate(input);
  assert.equal(result.nbts.length,128);assert.deepEqual(result.nbts[0].path,[...names,0]);
  assert.ok(Object.isFrozen(result.nbts));assert.ok(Object.isFrozen(result.nbts[0]));assert.ok(Object.isFrozen(result.nbts[0].path));
  assert.ok(result.nodes>=64+1+128+128*65);
  /** @type {any} */(result.nbts[0].value).value=42;
  assert.equal(/** @type {any} */(port.validate(input).nbts[0].value).value,7);
});
