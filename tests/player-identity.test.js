import test from 'node:test';
import assert from 'node:assert/strict';
import { createPlayerIdentity } from '../src/world/playerIdentity.js';
import { PlayerStateError } from '../src/contracts/player-state.js';
import { playerLogin, playerRespawn } from './helpers/playerIdentity.js';

/** @param {()=>unknown} run @param {string} code */
function reject(run,code) {assert.throws(run,error=>error instanceof PlayerStateError&&error.code===code);}
/** @param {unknown} value */
function frozen(value) {if(value&&typeof value==='object'){assert.ok(Object.isFrozen(value));for(const child of Object.values(value))frozen(child);}}

test('身份绑定解析维度与独立世界名，保留原始名字、模式、混淆种子和login来源',t=>{
  const input=playerLogin();input.resolvedDimension.dimensionTypeRef='minecraft:overworld_caves';
  input.spawnInfo.hashedBiomeSeed=9007199254740993n;
  const state=createPlayerIdentity(input);t.after(()=>{state.dispose();});const value=state.snapshot();
  assert.equal(value.entityId,7);assert.deepEqual(value.source,{kind:'login',sequence:1});
  assert.deepEqual(value.entityIdSource,{kind:'login',loginSequence:1,loginScope:input.scope});
  assert.equal(value.spawnInfo.dimensionRef,'minecraft:overworld');assert.equal(value.spawnInfo.receivedDimensionRef,'overworld');
  assert.equal(value.resolvedDimension.dimensionTypeRef,'minecraft:overworld_caves');
  assert.equal(value.spawnInfo.hashedBiomeSeed,9007199254740993n);
  assert.equal(value.spawnInfo.gamemode,0);assert.equal(value.spawnInfo.previousGamemode,null);
  assert.equal(value.spawnInfo.deathLocation,null);frozen(value);
});

test('自身entityId保留完整signed32，不能收窄为正数或无符号值',t=>{
  for(const entityId of [-2147483648,-1,0,2147483647]) {
    const state=createPlayerIdentity(playerLogin({entityId}));t.after(()=>{state.dispose();});assert.equal(state.snapshot().entityId,entityId);
  }
  for(const entityId of [-2147483649,2147483648,1.5,NaN,Infinity,'7',7n,null])reject(()=>createPlayerIdentity(playerLogin({entityId})),'invalidPlayerInteger');
});

test('混淆生物群系种子保留signed64 BigInt两端，不转Number或回绕',t=>{
  for(const seed of [-9223372036854775808n,-9007199254740993n,0n,9007199254740993n,9223372036854775807n]) {
    const input=playerLogin();input.spawnInfo.hashedBiomeSeed=seed;const state=createPlayerIdentity(input);t.after(()=>{state.dispose();});
    assert.equal(state.snapshot().spawnInfo.hashedBiomeSeed,seed);
  }
  for(const seed of [-9223372036854775809n,9223372036854775808n,0,9007199254740992,'0',null,undefined]) {
    const input=playerLogin();/** @type {any} */(input.spawnInfo).hashedBiomeSeed=seed;
    reject(()=>createPlayerIdentity(input),'invalidHashedBiomeSeed');
  }
});

test('256个current与previous signed byte按GameType ZERO和唯一-1 null规则解释',()=>{
  const known=new Map([[0,0],[1,1],[2,2],[3,3]]);
  for(let raw=-128;raw<=127;raw++) {
    const input=playerLogin();input.spawnInfo.rawGamemode=raw;input.spawnInfo.rawPreviousGamemode=raw;
    const state=createPlayerIdentity(input);const value=state.snapshot().spawnInfo;
    assert.equal(value.rawGamemode,raw);assert.equal(value.rawPreviousGamemode,raw);
    assert.equal(value.gamemode,known.get(raw)??0);assert.equal(value.previousGamemode,raw===-1?null:known.get(raw)??0);
    state.dispose();
  }
  for(const raw of [-129,128,255,0.5,NaN,Infinity,'creative'])for(const key of ['rawGamemode','rawPreviousGamemode']) {
    const input=playerLogin();/** @type {any} */(input.spawnInfo)[key]=raw;reject(()=>createPlayerIdentity(input),'invalidPlayerInteger');
  }
});

test('维度序号和canonical世界名必须对应当前解析结果，类型名不会替代世界名',t=>{
  const original=playerLogin();
  for(const field of ['dimensionTypeId','dimensionRef']) {
    const input=structuredClone(original);
    /** @type {any} */(input.spawnInfo)[field]=field==='dimensionTypeId'?1:'other';
    reject(()=>createPlayerIdentity(input),'mismatchedPlayerDimension');
  }
  for(const key of ['sessionEpoch','configurationEpoch']) {
    const input=structuredClone(original);/** @type {any} */(input.resolvedDimension)[key]=2;
    reject(()=>createPlayerIdentity(input),'stalePlayerDimension');
  }
  const alias=playerLogin();alias.spawnInfo.dimensionRef=':overworld';
  const state=createPlayerIdentity(alias);t.after(()=>{state.dispose();});assert.equal(state.snapshot().resolvedDimension.dimensionRef,'minecraft:overworld');
  const empty=playerLogin();empty.spawnInfo.dimensionRef='';empty.resolvedDimension.dimensionRef='minecraft:';
  const zero=createPlayerIdentity(empty);t.after(()=>{zero.dispose();});assert.equal(zero.snapshot().spawnInfo.dimensionRef,'minecraft:');
});

test('规范化长世界名和维度类型键保留32777长度，重生不二次套用raw上限',t=>{
  const raw='a'.repeat(32767),canonical='minecraft:'+raw,input=playerLogin();
  input.spawnInfo.dimensionRef=raw;input.resolvedDimension.dimensionRef=canonical;input.resolvedDimension.dimensionTypeRef=canonical;
  const state=createPlayerIdentity(input),next=state.respawn(playerRespawn(input));t.after(()=>{state.dispose();next.dispose();});
  for(const value of [state.snapshot(),next.snapshot()]) {
    assert.equal(value.spawnInfo.dimensionRef,canonical);assert.equal(value.spawnInfo.receivedDimensionRef,raw);
    assert.equal(value.resolvedDimension.dimensionRef,canonical);assert.equal(value.resolvedDimension.dimensionTypeRef,canonical);
  }
  for(const field of ['dimensionRef','dimensionTypeRef']) {
    const invalid=playerLogin();/** @type {any} */(invalid.resolvedDimension)[field]='overworld';
    reject(()=>createPlayerIdentity(invalid),'invalidPlayerResource');
  }
});

test('身份几何保持官方范围与对齐约束，logicalHeight可以是零或未对齐值',t=>{
  for(const geometry of [{minY:-2032,worldHeight:4064,logicalHeight:4064},{minY:2016,worldHeight:16,logicalHeight:0},{minY:0,worldHeight:16,logicalHeight:7}]) {
    const input=playerLogin();Object.assign(input.resolvedDimension,geometry);
    const state=createPlayerIdentity(input);t.after(()=>{state.dispose();});
    assert.equal(state.snapshot().resolvedDimension.logicalHeight,geometry.logicalHeight);
  }
  const cases=[{minY:-2033},{minY:2032},{minY:-63},{worldHeight:0},{worldHeight:15},{worldHeight:4065},{worldHeight:17},{minY:2031},{minY:2016,worldHeight:32},{logicalHeight:-1},{logicalHeight:385}];
  for(const change of cases) {
    const input=playerLogin();Object.assign(input.resolvedDimension,change);
    assert.throws(()=>createPlayerIdentity(input),error=>error instanceof PlayerStateError);
  }
  for(const value of [-1,2147483648,0.5,NaN,Infinity]) {
    const input=playerLogin();input.resolvedDimension.dimensionTypeId=value;reject(()=>createPlayerIdentity(input),'invalidPlayerInteger');
  }
});

test('死亡位置保留独立世界和signed26/signed12边界，不按当前几何裁剪',t=>{
  for(const position of [{x:-33554432,y:-2048,z:33554431},{x:33554431,y:2047,z:-33554432}]) {
    const input=playerLogin();/** @type {any} */(input.spawnInfo).deathLocation={dimensionRef:'the_nether',position};
    const state=createPlayerIdentity(input);t.after(()=>{state.dispose();});const death=state.snapshot().spawnInfo.deathLocation;
    assert.deepEqual(death,{dimensionRef:'minecraft:the_nether',receivedDimensionRef:'the_nether',position});
  }
  for(const [key,value] of [['x',-33554433],['x',33554432],['z',-33554433],['z',33554432],['y',-2049],['y',2048],['x',0.5],['y',NaN]]) {
    const input=playerLogin();/** @type {any} */(input.spawnInfo).deathLocation={dimensionRef:'other',position:{x:0,y:0,z:0,[key]:value}};
    reject(()=>createPlayerIdentity(input),'invalidPlayerInteger');
  }
});

test('portalCooldown保留signed32负值，debug/flat不接受未解码数字',t=>{
  for(const portalCooldown of [-2147483648,-1,0,2147483647]) {
    const input=playerLogin();input.spawnInfo.portalCooldown=portalCooldown;input.spawnInfo.isDebug=true;input.spawnInfo.isFlat=true;
    const state=createPlayerIdentity(input);t.after(()=>{state.dispose();});const info=state.snapshot().spawnInfo;
    assert.equal(info.portalCooldown,portalCooldown);assert.equal(info.isDebug,true);assert.equal(info.isFlat,true);
  }
  for(const value of [-2147483649,2147483648,0.5,NaN]) {
    const input=playerLogin();input.spawnInfo.portalCooldown=value;reject(()=>createPlayerIdentity(input),'invalidPlayerInteger');
  }
  for(const key of ['isDebug','isFlat'])for(const value of [0,1,'false',null,undefined]) {
    const input=playerLogin();/** @type {any} */(input.spawnInfo)[key]=value;reject(()=>createPlayerIdentity(input),'invalidPlayerBoolean');
  }
});

test('同ID同世界respawn建立独立范围和来源，原身份保持可读',t=>{
  const input=playerLogin(),state=createPlayerIdentity(input);t.after(()=>{state.dispose();});const before=state.snapshot();
  const request=playerRespawn(input,20),next=state.respawn(request);t.after(()=>{next.dispose();});const value=next.snapshot();
  assert.equal(value.entityId,before.entityId);assert.equal(value.spawnInfo.dimensionRef,before.spawnInfo.dimensionRef);
  assert.equal(value.scope.dimensionEpoch,1);assert.equal(value.scope.entityRevision,2);assert.deepEqual(value.source,{kind:'respawn',sequence:20});
  assert.deepEqual(value.entityIdSource,{kind:'previousEntity',loginSequence:1,loginScope:before.scope});
  assert.deepEqual(state.snapshot(),before);assert.notEqual(value.resolvedDimension,before.resolvedDimension);
  const again=next.respawn({...request,sequence:21,scope:{...request.scope,dimensionEpoch:2,entityRevision:3}});t.after(()=>{again.dispose();});
  assert.equal(again.snapshot().entityIdSource.loginSequence,1);assert.equal(again.snapshot().entityIdSource.loginScope.entityRevision,1);
  state.dispose();assert.equal(next.snapshot().entityId,7);next.dispose();assert.equal(again.snapshot().entityId,7);frozen(again.snapshot());
});

test('跨维度respawn与配置重入分别建立正确来源，重生接口拒绝连接或配置切换',t=>{
  const input=playerLogin(),state=createPlayerIdentity(input);t.after(()=>{state.dispose();});
  const request=playerRespawn(input);request.spawnInfo.dimensionTypeId=1;request.spawnInfo.dimensionRef='the_nether';
  Object.assign(request.resolvedDimension,{dimensionRef:'minecraft:the_nether',dimensionTypeRef:'minecraft:the_nether',dimensionTypeId:1,minY:0,worldHeight:256,logicalHeight:128});
  const next=state.respawn(request);t.after(()=>{next.dispose();});assert.equal(next.snapshot().spawnInfo.dimensionRef,'minecraft:the_nether');
  for(const key of ['sessionRef','epoch','configurationEpoch','dimensionEpoch','entityRevision']) {
    const invalid=playerRespawn(input);/** @type {any} */(invalid.scope)[key]=key==='sessionRef'?'bot-b':/** @type {any} */(input.scope)[key];
    if(key==='epoch'||key==='configurationEpoch')/** @type {any} */(invalid.scope)[key]=2;
    reject(()=>state.respawn(invalid),'stalePlayerRespawn');
  }
  const renewed=playerLogin({sequence:30,scope:{...input.scope,configurationEpoch:2,dimensionEpoch:2,entityRevision:3},resolvedDimension:{...input.resolvedDimension,configurationEpoch:2}});
  const configured=createPlayerIdentity(renewed);t.after(()=>{configured.dispose();});assert.equal(configured.snapshot().source.kind,'login');assert.equal(configured.snapshot().entityIdSource.loginSequence,30);
});

test('失败的重生不占线序或修改原身份，同一合法输入可重试创建副本',t=>{
  const input=playerLogin(),state=createPlayerIdentity(input);t.after(()=>{state.dispose();});const before=state.snapshot();
  const invalid=playerRespawn(input,10);invalid.spawnInfo.rawGamemode=128;
  reject(()=>state.respawn(invalid),'invalidPlayerInteger');assert.deepEqual(state.snapshot(),before);
  const next=state.respawn(playerRespawn(input,10));t.after(()=>{next.dispose();});assert.equal(next.snapshot().source.sequence,10);
  reject(()=>next.respawn({...playerRespawn(input,10),scope:{...next.snapshot().scope,dimensionEpoch:2,entityRevision:3}}),'stalePlayerSequence');
});

test('输入与冻结快照隔离，关闭后先拒绝恶意输入且其他Bot不受影响',t=>{
  const input=playerLogin(),state=createPlayerIdentity(input),other=createPlayerIdentity(playerLogin({scope:{...input.scope,sessionRef:'bot-b'}}));
  t.after(()=>{state.dispose();other.dispose();});const value=state.snapshot();frozen(value);
  input.entityId=99;input.scope.epoch=2;input.spawnInfo.hashedBiomeSeed=3n;input.resolvedDimension.minY=0;
  assert.equal(value.entityId,7);assert.equal(value.scope.epoch,1);assert.equal(value.spawnInfo.hashedBiomeSeed,0n);assert.equal(value.resolvedDimension.minY,-64);
  assert.throws(()=>{/** @type {any} */(value.spawnInfo).dimensionRef='other';},TypeError);
  assert.equal(state.dispose(),true);assert.equal(state.dispose(),false);reject(()=>state.snapshot(),'disposedPlayerIdentity');
  let reads=0;const proxy=new Proxy({}, {get(){reads++;throw new Error('不得读取');},ownKeys(){reads++;throw new Error('不得读取');}});
  reject(()=>state.respawn(proxy),'disposedPlayerIdentity');assert.equal(reads,0);assert.equal(value.entityId,7);assert.equal(other.snapshot().scope.sessionRef,'bot-b');
});
