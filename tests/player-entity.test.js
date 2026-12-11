import test from 'node:test';
import assert from 'node:assert/strict';
import { createPlayerEntity } from '../src/world/playerEntity.js';
import { PlayerStateError } from '../src/contracts/player-state.js';
import { FakeClock } from './helpers/fakeClock.js';
import { playerLogin } from './helpers/playerIdentity.js';

/** @param {Record<string,any>} [change] @param {Pick<import('../src/contracts/player-entity.js').PlayerEntityPorts,'onMetadataEntry'>} [ports] */
function fixture(change={},ports={}) {
  const clock=new FakeClock(),input=playerLogin(change);
  let scope=input.scope,invalidations=0,deaths=0;
  const state=createPlayerEntity({identityInput:input,clock,
    isCurrent:binding=>Object.keys(binding).every(key=>binding[/** @type {keyof typeof binding} */(key)]===scope[/** @type {keyof typeof binding} */(key)]),
    onPositionInvalidation:()=>{invalidations++;return true;},onDeath:()=>{deaths++;return true;},...ports});
  return {clock,input,state,get invalidations(){return invalidations;},get deaths(){return deaths;},
    /** @param {typeof input.scope} next */setScope(next){scope=next;}};
}
/** @param {number} sequence @param {Record<string,any>} [changes] */
function health(sequence,changes={}){return {sequence,health:20,food:20,saturation:5,...changes};}
/** @param {number} sequence @param {Record<string,any>} [changes] */
function abilities(sequence,changes={}){return {sequence,flags:0,flyingSpeed:Math.fround(0.05),walkingSpeed:Math.fround(0.1),...changes};}
/** @param {number} sequence @param {Record<string,any>} [changes] */
function position(sequence,changes={}){return {sequence,teleportId:7,flags:0,x:1,y:64,z:2,yaw:0,pitch:0,...changes};}
/** @param {string} code */
function error(code){return /** @param {unknown} value */(value)=>value instanceof PlayerStateError&&value.code===code;}

test('服务器效果覆盖旧实例，完整有符号等级钳制且四个标志独立保留',t=>{
  const f=fixture();t.after(()=>f.state.dispose());
  f.state.applyEffect({sequence:2,effect:'minecraft:jump_boost',amplifier:2147483647,durationTicks:-1,flags:255});
  const first=f.state.snapshot().effects.effects[0];
  assert.equal(first.rawAmplifier,2147483647);assert.equal(first.amplifier,255);
  assert.equal(first.ambient,true);assert.equal(first.visible,true);assert.equal(first.showIcon,true);assert.equal(first.blend,true);
  f.state.applyEffect({sequence:3,effect:'minecraft:jump_boost',amplifier:-2147483648,durationTicks:1,flags:0});
  f.state.tickEffects();f.state.tickEffects();
  const current=f.state.snapshot().effects.effects;
  assert.equal(current.length,1);assert.equal(current[0].amplifier,0);assert.equal(current[0].durationTicks,0);
  assert.equal(current[0].blend,false);assert.equal(first.durationTicks,-1);
  f.state.removeEffect({sequence:4,effect:'minecraft:jump_boost'});assert.deepEqual(f.state.snapshot().effects.effects,[]);
  f.state.removeEffect({sequence:5,effect:'minecraft:jump_boost'});assert.deepEqual(f.state.snapshot().effects.effects,[]);
});

test('无限与其他负时长保留原值，重生创建空效果集合并撤销旧实体',t=>{
  const f=fixture();t.after(()=>f.state.dispose());
  f.state.applyEffect({sequence:2,effect:'minecraft:slow_falling',amplifier:1,durationTicks:-1,flags:2});
  f.state.applyEffect({sequence:3,effect:'minecraft:levitation',amplifier:2,durationTicks:-2,flags:4});
  f.state.tickEffects();assert.deepEqual(f.state.snapshot().effects.effects.map(value=>value.durationTicks),[-1,-2]);
  const scope={...f.input.scope,dimensionEpoch:f.input.scope.dimensionEpoch+1,entityRevision:f.input.scope.entityRevision+1};
  const next=f.state.respawn({scope,sequence:4,spawnInfo:f.input.spawnInfo,resolvedDimension:f.input.resolvedDimension,copyFlags:3});
  t.after(()=>next.dispose());f.setScope(scope);
  assert.deepEqual(next.snapshot().effects.effects,[]);
  assert.throws(()=>f.state.tickEffects(),error('stalePlayerEffects'));
});

test('玩家原语在同一实体范围组合，真实健康能力和校正回复分别建立覆盖',t=>{
  const f=fixture();t.after(()=>f.state.dispose());
  const initial=f.state.snapshot();assert.equal(initial.identity.spawnInfo.hashedBiomeSeed,0n);
  assert.deepEqual(initial.coverage,{healthInput:false,abilitiesInput:false,player:false,position:false});
  assert.deepEqual(initial.position.position,{x:null,y:null,z:null,yaw:0,pitch:0});
  f.state.applyAbilities(abilities(2));assert.equal(f.state.snapshot().coverage.player,false);
  f.state.applyAttributes({sequence:3,properties:[{key:'generic.max_health',value:12,modifiers:[]}]});
  f.state.applyHealth(health(4,{health:50}));assert.equal(f.state.snapshot().vitals.client.health,12);
  const reply=f.state.applyPosition(position(5,{flags:24,yaw:10,pitch:5}));
  assert.equal(f.invalidations,1);assert.equal(f.state.snapshot().coverage.player,true);assert.equal(f.state.snapshot().coverage.position,false);
  assert.deepEqual(reply.position,{x:1,y:64,z:2,yaw:10,pitch:5,onGround:false});reply.complete();
  assert.equal(f.state.snapshot().coverage.position,true);assert.equal(Object.hasOwn(f.state.snapshot().position,'coverage'),false);
  f.clock.advanceTo(20);f.state.physicalPort.update({position:{x:2,y:64,z:2,yaw:10,pitch:5},velocity:{x:0.2,y:0,z:0}});
  assert.equal(f.state.snapshot().position.source,'physics');assert.equal(initial.position.position.x,null);
});

test('metadata健康保留包内位置与已应用前缀，不能补齐食物输入，死亡转换只触发一次',t=>{
  const f=fixture();t.after(()=>f.state.dispose());f.state.applyAbilities(abilities(2));
  f.state.applyMetadataHealth({sequence:3,entryOrdinal:2,health:50});assert.equal(f.state.snapshot().coverage.healthInput,false);
  f.state.applyMetadataHealth({sequence:3,entryOrdinal:5,health:0});assert.equal(f.deaths,1);
  assert.throws(()=>f.state.applyMetadataHealth({sequence:3,entryOrdinal:4,health:8}),error('stalePlayerSequence'));
  assert.equal(f.state.snapshot().vitals.client.health,0);
  f.state.applyMetadataHealth({sequence:3,entryOrdinal:8,health:5});
  assert.deepEqual(f.state.snapshot().vitals.lastMetadataHealthInput,{sequence:3,entryOrdinal:8,health:5});
  f.state.applyHealth(health(4,{health:0}));assert.equal(f.deaths,1);
  f.state.applyHealth(health(5));assert.equal(f.state.snapshot().deathObserved,true);assert.equal(f.state.snapshot().coverage.player,false);
});

test('同名世界重生预建新所有者，保留base和适用能力来源而恢复构造速度与食物',t=>{
  for(const oldMode of [1,3]) {
    const spawnInfo={...playerLogin().spawnInfo,rawGamemode:oldMode};
    const f=fixture({spawnInfo});t.after(()=>f.state.dispose());f.state.applyAbilities(abilities(2,{flags:15,walkingSpeed:Math.fround(0.4)}));
    f.state.applyAttributes({sequence:3,properties:[{key:'generic.max_health',value:40,modifiers:[{uuid:'bonus',amount:2,operation:0}]}]});
    f.state.applyHealth(health(4,{health:5,food:3,saturation:1}));f.state.applyPosition(position(5)).complete();
    const before=f.state.snapshot(),binding={...before.scope,dimensionEpoch:before.scope.dimensionEpoch+1,entityRevision:before.scope.entityRevision+1};
    const next=f.state.respawn({scope:binding,sequence:6,spawnInfo:{...f.input.spawnInfo,rawGamemode:1},resolvedDimension:f.input.resolvedDimension,copyFlags:0});
    t.after(()=>next.dispose());assert.throws(()=>next.snapshot(),error('stalePlayerEntity'));
    f.setScope(binding);f.state.dispose();const result=next.snapshot();
    assert.equal(result.identity.entityId,before.identity.entityId);assert.equal(result.attributes.attributes.find(row=>row.key==='generic.max_health')?.value,40);
    assert.equal(result.vitals.client.health,40);assert.equal(result.vitals.client.food,20);assert.equal(result.vitals.lastHealthInput,null);
    assert.equal(result.abilities.lastAbilitiesInput?.origin,'previousEntity');assert.equal(result.abilities.client.walkingSpeed,Math.fround(0.1));
    assert.equal(result.abilities.client.flying,oldMode===3);assert.equal(result.position.position.yaw,-180);assert.equal(result.position.position.x,null);
    assert.equal(result.coverage.player,false);assert.equal(result.coverage.position,false);
    assert.throws(()=>next.applyHealth(health(5)),error('stalePlayerSequence'));
    next.applyHealth(health(7));assert.equal(next.snapshot().coverage.player,true);
    next.applyAbilities(abilities(8,{walkingSpeed:Math.fround(0.2)}));assert.equal(next.snapshot().abilities.lastAbilitiesInput?.origin,'server');
    assert.equal(before.vitals.client.food,3);
  }
});

test('modifier保留按bit1解释，后置能力输入建立本实体来源而不重放旧镜像',t=>{
  const f=fixture();t.after(()=>f.state.dispose());f.state.applyAttributes({sequence:2,properties:[{key:'generic.max_health',value:30,modifiers:[{uuid:'plus',amount:5,operation:0}]}]});
  const binding={...f.input.scope,dimensionEpoch:f.input.scope.dimensionEpoch+1,entityRevision:2};
  const next=f.state.respawn({scope:binding,sequence:3,spawnInfo:f.input.spawnInfo,resolvedDimension:f.input.resolvedDimension,copyFlags:1});t.after(()=>next.dispose());f.setScope(binding);f.state.dispose();
  assert.equal(next.snapshot().vitals.client.health,35);assert.equal(next.snapshot().coverage.abilitiesInput,false);
  next.applyHealth(health(4));assert.equal(next.snapshot().coverage.player,false);
  next.applyAbilities(abilities(5));assert.equal(next.snapshot().coverage.player,true);
});

test('异常标量保存真实输入但不开放玩家覆盖，后续有效包按线序恢复',t=>{
  const f=fixture();t.after(()=>f.state.dispose());f.state.applyHealth(health(2,{health:NaN,food:-1,saturation:Infinity}));
  f.state.applyAbilities(abilities(3,{walkingSpeed:NaN}));assert.equal(f.state.snapshot().coverage.player,false);
  assert.ok(Number.isNaN(f.state.snapshot().vitals.lastHealthInput?.health));assert.equal(f.state.snapshot().vitals.client.food,-1);
  f.state.applyHealth(health(4));f.state.applyAbilities(abilities(5));assert.equal(f.state.snapshot().coverage.player,true);
});

test('实体撤销拒绝旧原语与回复，关闭不改变已发布快照或另一玩家',t=>{
  const a=fixture(),b=fixture();t.after(()=>{a.state.dispose();b.state.dispose();});
  const reply=a.state.applyPosition(position(2)),before=a.state.snapshot();a.setScope({...a.input.scope,entityRevision:2});
  assert.equal(reply.isCurrent(),false);assert.throws(()=>a.state.applyHealth(health(3)),error('stalePlayerEntity'));
  assert.throws(()=>a.state.physicalPort.update({}),error('stalePlayerEntity'));assert.throws(()=>reply.complete(),error('stalePlayerPosition'));
  assert.equal(b.state.snapshot().position.position.x,null);a.state.dispose();assert.equal(a.state.dispose(),false);
  assert.throws(()=>a.state.applyAbilities(null),error('stalePlayerEntity'));assert.equal(before.position.position.x,1);
});

test('重复pose逐项回调且先赋值后回调，原始ZERO值与同步范围均可核验',t=>{
  /** @type {import('../src/contracts/player-metadata.js').PlayerMetadataReceipt[]} */const observed=[];
  const f=fixture({}, {onMetadataEntry:(scope,receipt)=>{assert.deepEqual(scope,f.input.scope);observed.push(receipt);return true;}});
  t.after(()=>f.state.dispose());f.state.applyAbilities(abilities(2));f.state.applyHealth(health(3));
  f.state.applyMetadataEntry({sequence:4,entryOrdinal:0,key:6,type:'pose',value:-1});
  f.state.applyMetadataEntry({sequence:4,entryOrdinal:1,key:6,type:'pose',value:18});
  f.state.applyMetadataEntry({sequence:4,entryOrdinal:2,key:6,type:'pose',value:0});
  f.state.applyMetadataEntry({sequence:4,entryOrdinal:3,key:1,type:'int',value:250});
  f.state.applyMetadataEntry({sequence:4,entryOrdinal:4,key:9,type:'float',value:50});
  assert.equal(observed.length,3);assert.deepEqual(observed.map(receipt=>receipt.entry.value),[0,0,0]);
  assert.deepEqual(observed.map(receipt=>receipt.entry.lastInput?.value),[-1,18,0]);
  assert.deepEqual(observed.map(receipt=>receipt.entry.source.entryOrdinal),[0,1,2]);
  assert.equal(f.state.snapshot().metadata.entries[9].value,50);assert.equal(f.state.snapshot().vitals.client.health,50);
  assert.equal(f.state.snapshot().coverage.player,true);
});

test('回调拒绝或异步完成均保留已赋值项，实体玩家覆盖不能由后续健康包重新打开',async t=>{
  for(const callback of [()=>false,()=>Promise.reject(new Error('callback failed'))]) {
    const f=fixture({}, {onMetadataEntry:/** @type {any} */(callback)});t.after(()=>f.state.dispose());
    f.state.applyAbilities(abilities(2));f.state.applyHealth(health(3));
    assert.throws(()=>f.state.applyMetadataEntry({sequence:4,entryOrdinal:0,key:8,type:'byte',value:1}),error('metadataCallbackFailed'));
    assert.equal(f.state.snapshot().metadata.entries[8].value,1);assert.equal(f.state.snapshot().metadata.lastSequence,4);
    assert.equal(f.state.snapshot().vitals.client.health,20);assert.equal(f.state.snapshot().coverage.player,false);
    const before=f.state.snapshot();
    for(const apply of [()=>f.state.applyHealth(health(4)),()=>f.state.applyAbilities(abilities(4)),()=>f.state.applyPosition(position(4)),
      ()=>f.state.applyAttributes({sequence:4,properties:[]})]) {assert.throws(apply,error('stalePlayerSequence'));assert.deepEqual(f.state.snapshot(),before);}
    f.state.applyHealth(health(5));assert.equal(f.state.snapshot().coverage.player,false);
  }
  await new Promise(resolve=>setImmediate(resolve));
});

test('回调在执行期间撤销实体时，已失效归约不能发布当前玩家覆盖',t=>{
  const f=fixture({}, {onMetadataEntry:()=>{f.setScope({...f.input.scope,entityRevision:2});return true;}});
  t.after(()=>f.state.dispose());f.state.applyAbilities(abilities(2));f.state.applyHealth(health(3));
  assert.throws(()=>f.state.applyMetadataEntry({sequence:4,entryOrdinal:0,key:6,type:'pose',value:3}),error('stalePlayerEntity'));
  assert.throws(()=>f.state.snapshot(),error('stalePlayerEntity'));
});

test('真实姿态与睡眠回调在同一实体应用，身体刷新不重建身份或制造位置回复',t=>{
  const f=fixture();t.after(()=>f.state.dispose());f.state.applyAbilities(abilities(2));f.state.applyHealth(health(3));f.state.applyPosition(position(4)).complete();
  const before=f.state.snapshot();f.state.applyAttributes({sequence:5,properties:[{key:'generic.scale',value:2,modifiers:[]}]});
  assert.equal(f.state.snapshot().body.dimensions.height,1.7999999523162842);
  f.state.applyMetadataEntry({sequence:6,entryOrdinal:0,key:6,type:'pose',value:5});
  let state=f.state.snapshot();assert.equal(state.body.dimensions.height,3);assert.equal(state.body.eyePosition?.y,66.53999996185303);
  f.state.applyMetadataEntry({sequence:6,entryOrdinal:1,key:6,type:'pose',value:2});
  f.state.applyMetadataEntry({sequence:6,entryOrdinal:2,key:14,type:'optional_block_pos',value:{x:7,y:64,z:-2}});
  state=f.state.snapshot();assert.deepEqual(state.position.position,{x:7.5,y:64.6875,z:-1.5,yaw:0,pitch:0});
  assert.equal(state.body.dimensions.height,0.20000000298023224);assert.equal(state.body.eyePosition?.y,64.88750000298023);
  assert.equal(state.scope,before.scope);assert.equal(state.position.lastCorrection,before.position.lastCorrection);
  assert.equal(state.position.replyCompleted,true);assert.equal(state.coverage.player,true);assert.equal(f.invalidations,2);
  f.state.applyMetadataEntry({sequence:6,entryOrdinal:3,key:14,type:'optional_block_pos',value:null});
  assert.equal(f.state.snapshot().position.position.y,64.6875);
  const readyBody=f.state.physicalPort.prepareBody();assert.equal(readyBody.scale,2);assert.equal(readyBody.pose,2);
});

test('身体按当前物理点建立几何，重生只建立新构造状态并撤销旧身体端口',t=>{
  const f=fixture();t.after(()=>f.state.dispose());f.state.applyPosition(position(2)).complete();
  f.state.applyAttributes({sequence:3,properties:[{key:'generic.scale',value:2,modifiers:[]}]});
  f.state.physicalPort.update({position:{x:20,y:70,z:30,yaw:45,pitch:0},velocity:{x:0.1,y:0,z:0}});
  const old=f.state.snapshot();assert.equal(old.body.dimensions.height,3.5999999046325684);assert.equal(old.body.boundingBox?.minY,70);
  const binding={...old.scope,dimensionEpoch:old.scope.dimensionEpoch+1,entityRevision:old.scope.entityRevision+1};
  const next=f.state.respawn({scope:binding,sequence:4,spawnInfo:f.input.spawnInfo,resolvedDimension:f.input.resolvedDimension,copyFlags:0});
  t.after(()=>next.dispose());f.setScope(binding);f.state.dispose();
  assert.equal(next.snapshot().body.pose,0);assert.equal(next.snapshot().body.boundingBox,null);
  assert.equal(next.snapshot().body.dimensions.height,1.7999999523162842);
  assert.equal(next.physicalPort.prepareBody().dimensions.height,3.5999999046325684);
  assert.throws(()=>f.state.physicalPort.prepareBody(),error('stalePlayerEntity'));assert.equal(old.body.boundingBox?.minY,70);
});


test('共享标志与物品使用标志保留signed byte原值，无库存时不声明实际使用',t=>{
  const f=fixture();t.after(()=>f.state.dispose());f.state.applyAbilities(abilities(2));f.state.applyHealth(health(3));
  f.state.applyMetadataEntry({sequence:4,entryOrdinal:0,key:0,type:'byte',value:-1});
  f.state.applyMetadataEntry({sequence:4,entryOrdinal:1,key:8,type:'byte',value:7});
  const result=f.state.snapshot();
  assert.equal(result.metadataFlags.shared.raw,-1);
  assert.deepEqual([result.metadataFlags.shared.onFire,result.metadataFlags.shared.crouching,result.metadataFlags.shared.sprinting,
    result.metadataFlags.shared.swimming,result.metadataFlags.shared.invisible,result.metadataFlags.shared.glowing,result.metadataFlags.shared.fallFlying],
  [true,true,true,true,true,true,true]);
  assert.deepEqual([result.metadataFlags.living.usingItemRequested,result.metadataFlags.living.offHandFlag,
    result.metadataFlags.living.spinAttacking,result.metadataFlags.living.requestedHand,result.metadataFlags.living.clientUsingItem],
  [true,true,true,'off',null]);
  assert.equal(result.coverage.player,true);
  f.state.applyMetadataEntry({sequence:5,entryOrdinal:0,key:8,type:'byte',value:2});
  assert.equal(f.state.snapshot().metadataFlags.living.clientUsingItem,false);
  assert.equal(f.state.snapshot().metadataFlags.living.requestedHand,null);
});

test('重生bit2只在新实体激活后重放0/8回调一次，复制来源不会冒充服务器输入',t=>{
  /** @type {import('../src/contracts/player-metadata.js').PlayerMetadataReceipt[]} */const callbacks=[];
  const f=fixture({}, {onMetadataEntry:(_scope,receipt)=>{callbacks.push(receipt);return true;}});
  t.after(()=>f.state.dispose());f.state.applyAbilities(abilities(2));f.state.applyHealth(health(3));
  f.state.applyMetadataEntry({sequence:4,entryOrdinal:0,key:0,type:'byte',value:8});
  f.state.applyMetadataEntry({sequence:4,entryOrdinal:1,key:8,type:'byte',value:3});
  assert.equal(callbacks.length,2);
  const binding={...f.input.scope,dimensionEpoch:f.input.scope.dimensionEpoch+1,entityRevision:f.input.scope.entityRevision+1};
  const next=f.state.respawn({scope:binding,sequence:5,spawnInfo:f.input.spawnInfo,resolvedDimension:f.input.resolvedDimension,copyFlags:2});
  t.after(()=>next.dispose());assert.throws(()=>next.activateCopiedMetadata(),error('stalePlayerEntity'));
  f.setScope(binding);f.state.dispose();
  assert.equal(next.snapshot().coverage.player,false);
  assert.equal(next.activateCopiedMetadata(),true);assert.equal(next.activateCopiedMetadata(),true);
  assert.deepEqual(callbacks.map(row=>row.entry.key),[0,8,0,8]);
  assert.deepEqual(callbacks.slice(2).map(row=>row.previous.value),[0,0]);
  assert.deepEqual(callbacks.slice(2).map(row=>row.entry.source.kind),['previousEntity','previousEntity']);
  assert.equal(next.snapshot().metadataFlags.shared.sprinting,true);
  assert.equal(next.snapshot().metadataFlags.living.requestedHand,'off');
  assert.equal(next.snapshot().metadataFlags.living.clientUsingItem,null);
  assert.equal(next.snapshot().metadata.entries[0].lastInput,null);
  assert.throws(()=>f.state.snapshot(),error('stalePlayerEntity'));
});

test('复制回调失败不得重放，尚未完成的pose与睡眠resetPos过程保持拒绝',t=>{
  let calls=0,failed=false;
  const f=fixture({}, {onMetadataEntry:()=>{calls++;return !failed;}});
  t.after(()=>f.state.dispose());f.state.applyMetadataEntry({sequence:2,entryOrdinal:0,key:0,type:'byte',value:1});
  const binding={...f.input.scope,dimensionEpoch:f.input.scope.dimensionEpoch+1,entityRevision:f.input.scope.entityRevision+1},next=f.state.respawn({scope:binding,sequence:3,spawnInfo:f.input.spawnInfo,resolvedDimension:f.input.resolvedDimension,copyFlags:2});
  t.after(()=>next.dispose());f.setScope(binding);f.state.dispose();failed=true;
  assert.throws(()=>next.activateCopiedMetadata(),error('metadataCallbackFailed'));assert.equal(calls,2);
  assert.throws(()=>next.activateCopiedMetadata(),error('metadataCallbackFailed'));assert.equal(calls,2);
  assert.equal(next.snapshot().coverage.player,false);
  const p=fixture();t.after(()=>p.state.dispose());p.state.applyMetadataEntry({sequence:2,entryOrdinal:0,key:6,type:'pose',value:5});
  assert.throws(()=>p.state.respawn({scope:{...p.input.scope,dimensionEpoch:p.input.scope.dimensionEpoch+1,entityRevision:p.input.scope.entityRevision+1},sequence:3,spawnInfo:p.input.spawnInfo,resolvedDimension:p.input.resolvedDimension,copyFlags:2}),error('metadataRespawnCallbackMissing'));
});
