import test from 'node:test';
import assert from 'node:assert/strict';
import { playerSpawnInput, PlayerSpawnInputError } from '../src/adapters/minecraft/playerSpawnInput.js';
import { createPlayerIdentity } from '../src/world/playerIdentity.js';
import { playerLogin } from './helpers/playerIdentity.js';

/** @param {Record<string,any>} [overrides] */
function raw(overrides={}) {return {dimension:0,name:'overworld',hashedSeed:0n,gamemode:'survival',previousGamemode:-1,isDebug:false,isFlat:false,death:undefined,portalCooldown:0,...overrides};}

test('固定SpawnInfo四个mapper名称反查raw字节，其余signed byte保持原值',()=>{
  for(const [index,name] of ['survival','creative','adventure','spectator'].entries())assert.equal(playerSpawnInput(raw({gamemode:name})).rawGamemode,index);
  for(let value=-128;value<=127;value++) {
    const input=playerSpawnInput(raw({gamemode:value,previousGamemode:value}));
    assert.equal(input.rawGamemode,value);assert.equal(input.rawPreviousGamemode,value);
  }
  for(const value of ['unknown','Creative','1',-129,128,255,0.5,NaN,null,{}])assert.throws(()=>playerSpawnInput(raw({gamemode:value})),PlayerSpawnInputError);
});

test('option absent的自有undefined转为null，死亡位置字段转为独立领域数据',()=>{
  const input=raw();assert.equal(Object.hasOwn(input,'death'),true);assert.equal(playerSpawnInput(input).deathLocation,null);
  const death={dimensionName:'the_end',location:{x:-33554432,y:-2048,z:33554431}};
  const output=playerSpawnInput(raw({death,hashedSeed:-9223372036854775808n,portalCooldown:-2147483648}));
  assert.deepEqual(output.deathLocation,{dimensionRef:'the_end',position:{x:-33554432,y:-2048,z:33554431}});
  assert.equal(output.hashedBiomeSeed,-9223372036854775808n);assert.equal(output.portalCooldown,-2147483648);
  assert.ok(Object.isFrozen(output));assert.ok(Object.isFrozen(output.deathLocation));assert.ok(Object.isFrozen(output.deathLocation?.position));
  death.location.x=0;assert.equal(output.deathLocation?.position.x,-33554432);
});

test('具名转换与身份原语组合使用当前解析维度，映射保留原始模式和混淆种子',t=>{
  const request={...playerLogin(),spawnInfo:playerSpawnInput(raw({gamemode:'creative',previousGamemode:-2,hashedSeed:9007199254740993n}))};
  const state=createPlayerIdentity(request);t.after(()=>{state.dispose();});const info=state.snapshot().spawnInfo;
  assert.equal(info.gamemode,1);assert.equal(info.rawGamemode,1);assert.equal(info.previousGamemode,0);assert.equal(info.rawPreviousGamemode,-2);
  assert.equal(info.hashedBiomeSeed,9007199254740993n);assert.equal(info.deathLocation,null);
});

test('具名转换拒绝畸形数值、布尔与死亡位置，不把JSON形状当成有效包体',()=>{
  const rows=[
    {dimension:-1},{dimension:2147483648},{name:'a:b:c'},{name:'a'.repeat(32768)},
    {hashedSeed:0},{hashedSeed:9223372036854775808n},{previousGamemode:255},
    {isDebug:1},{isFlat:'false'},{portalCooldown:2147483648},{portalCooldown:0.5},
    {death:null},{death:{dimensionName:'other',location:{x:33554432,y:0,z:0}}},
    {death:{dimensionName:'other',location:{x:0,y:2048,z:0}}}
  ];
  for(const change of rows)assert.throws(()=>playerSpawnInput(raw(change)),PlayerSpawnInputError);
});

test('具名转换各层拒绝访问器及Proxy，隐藏读取为零且输入不受冻结改写',()=>{
  for(const path of [[],['death'],['death','location']])for(const kind of ['accessor','proxy','hidden']) {
    const input=raw({death:{dimensionName:'other',location:{x:1,y:2,z:3}}});
    let original=/** @type {any} */(input);for(const key of path)original=original[key];
    let reads=0;const get=()=>{reads++;throw new Error('隐藏读取不得执行');};let replacement;
    if(kind==='proxy')replacement=new Proxy(original,{get,ownKeys:get,getPrototypeOf:get,getOwnPropertyDescriptor:get});
    else if(kind==='accessor'){replacement={...original};Object.defineProperty(replacement,Object.keys(original)[0],{get,enumerable:true});}
    else replacement=Object.defineProperty({...original},'extra',{value:1});
    let request=/** @type {any} */(input);
    if(!path.length)request=replacement;else{let parent=request;for(const key of path.slice(0,-1))parent=parent[key];parent[path[path.length-1]]=replacement;}
    assert.throws(()=>playerSpawnInput(request),PlayerSpawnInputError);assert.equal(reads,0);
  }
  const input=raw();const before=structuredClone(input);playerSpawnInput(input);assert.deepEqual(input,before);assert.equal(Object.isFrozen(input),false);
});
