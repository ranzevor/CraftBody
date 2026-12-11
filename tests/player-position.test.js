import test from 'node:test';
import assert from 'node:assert/strict';
import { createPlayerPosition } from '../src/world/playerPosition.js';
import { playerPositionInput } from '../src/adapters/minecraft/playerPositionInput.js';
import { PlayerStateError } from '../src/contracts/player-state.js';
import { FakeClock } from './helpers/fakeClock.js';

/** @typedef {import('../src/contracts/player-identity.js').PlayerEntityScope} Scope */
/** @param {{onInvalidate?:()=>boolean}} [options] */
function fixture(options={}) {
  const clock=new FakeClock();
  /** @type {Scope} */let currentScope={sessionRef:'position-a',epoch:1,configurationEpoch:1,dimensionEpoch:1,entityRevision:1};
  let invalidations=0;
  const state=createPlayerPosition({scope:currentScope,clock,isCurrent:scope=>Object.keys(scope).every(key=>scope[/** @type {keyof Scope} */(key)]===currentScope[/** @type {keyof Scope} */(key)]),
    onInvalidate:()=>{invalidations++;return options.onInvalidate?.()??true;}});
  return {clock,state,get invalidations(){return invalidations;},
    /** @param {Partial<Scope>} update */
    changeScope(update){currentScope={...currentScope,...update};}};
}
/** @param {number} sequence @param {Record<string,any>} [change] */
function correction(sequence,change={}) {return {sequence,teleportId:sequence,flags:0,x:1,y:64,z:2,yaw:450,pitch:120,...change};}
/** @param {string} code */
function error(code) {return /** @param {unknown} value */(value)=>value instanceof PlayerStateError&&value.code===code;}

test('首次全绝对校正不借用构造坐标，建立瞬时状态和实际PosRot后才允许物理更新',()=>{
  const f=fixture();assert.deepEqual(f.state.snapshot().position,{x:null,y:null,z:null,yaw:null,pitch:null});
  const reply=f.state.applyCorrection(correction(1));assert.equal(f.invalidations,1);
  assert.deepEqual(reply.position,{x:1,y:64,z:2,yaw:450,pitch:120,onGround:false});assert.equal(reply.isCurrent(),true);
  const point=f.state.snapshot();assert.equal(point.source,'correction');assert.equal(point.sampledMonoMs,0);assert.equal(point.replyCompleted,false);assert.equal(Object.hasOwn(point,'coverage'),false);
  assert.deepEqual(point.velocity,{x:0,y:0,z:0});assert.throws(()=>f.state.physicalPort.update({}),error('positionReplyPending'));
  assert.equal(reply.complete(),true);assert.equal(reply.isCurrent(),false);assert.equal(f.state.snapshot().replyCompleted,true);
  assert.throws(()=>reply.complete(),error('stalePositionReply'));f.state.dispose();
});

test('相对轴需要本实体的坐标和速度基准，首次相对角度与非有限角度不得补零',()=>{
  for(const flags of [1,2,4,8,16,31]) {
    const f=fixture();assert.throws(()=>f.state.applyCorrection(correction(1,{flags})),error('missingPositionBaseline'));
    assert.equal(f.invalidations,0);assert.equal(f.state.snapshot().revision,0);f.state.dispose();
  }
  for(const yaw of [NaN,Infinity,-Infinity]) {
    const f=fixture();assert.throws(()=>f.state.applyCorrection(correction(1,{yaw})),error('missingPositionBaseline'));assert.equal(f.invalidations,0);f.state.dispose();
  }
});

test('全部32种相对组合使用当前物理基准，绝对轴清零而相对轴保留速度',()=>{
  for(let flags=0;flags<32;flags++) {
    const f=fixture();f.state.applyCorrection(correction(1)).complete();
    f.clock.advanceTo(10);f.state.physicalPort.update({position:{x:30,y:70,z:-40,yaw:16777216,pitch:10},velocity:{x:0.25,y:-0.5,z:-0}});
    const reply=f.state.applyCorrection(correction(2,{flags,x:1.75,y:2,z:3,yaw:1,pitch:0.5}));
    assert.deepEqual(reply.position,{x:flags&1?31.75:1.75,y:flags&2?72:2,z:flags&4?-37:3,yaw:flags&8?Math.fround(16777216+1):1,pitch:flags&16?10.5:0.5,onGround:false},String(flags));
    const speed=f.state.snapshot().velocity;assert.equal(speed.x,flags&1?0.25:0);assert.equal(speed.y,flags&2?-0.5:0);assert.ok(Object.is(speed.z,flags&4?-0:0));
    reply.complete();f.state.dispose();
  }
});

test('非有限旋转按官方setter保留原角度，有限绝对值不做归一化或pitch夹取',()=>{
  const f=fixture();f.state.applyCorrection(correction(1)).complete();
  for(const raw of [NaN,Infinity,-Infinity]) {
    const reply=f.state.applyCorrection(correction((f.state.snapshot().lastCorrection?.sequence??0)+1,{yaw:raw,pitch:raw}));
    assert.equal(reply.position.yaw,450);assert.equal(reply.position.pitch,120);reply.complete();
  }
  const maximum=Math.fround(3.4028234663852886e38);
  f.state.applyCorrection(correction(5,{yaw:maximum,pitch:maximum})).complete();
  const overflow=f.state.applyCorrection(correction(6,{flags:24,yaw:maximum,pitch:maximum}));
  assert.equal(overflow.position.yaw,maximum);assert.equal(overflow.position.pitch,maximum);overflow.complete();f.state.dispose();
});

test('同刻多次校正按接收线序保留最新点，不能静默丢弃或重放旧回复',()=>{
  const f=fixture();const first=f.state.applyCorrection(correction(1));first.complete();
  const second=f.state.applyCorrection(correction(2,{x:100}));assert.equal(f.state.snapshot().sampledMonoMs,0);assert.equal(f.state.snapshot().position.x,100);
  assert.equal(f.state.snapshot().lastCorrection?.sequence,2);assert.equal(f.state.snapshot().revision,2);
  assert.equal(first.isCurrent(),false);assert.equal(second.isCurrent(),true);
  assert.throws(()=>f.state.applyCorrection(correction(1)),error('stalePlayerSequence'));second.complete();f.state.dispose();
});

test('范围重建或关闭使旧实体回复和物理端口失效',()=>{
  for(const update of [{epoch:2},{configurationEpoch:2},{dimensionEpoch:2},{entityRevision:2}]) {
    const f=fixture();const reply=f.state.applyCorrection(correction(1));f.changeScope(update);
    assert.equal(reply.isCurrent(),false);assert.throws(()=>reply.complete(),error('stalePlayerPosition'));assert.throws(()=>f.state.physicalPort.update({}),error('stalePlayerPosition'));f.state.dispose();
  }
  const f=fixture();const reply=f.state.applyCorrection(correction(1));f.state.dispose();assert.equal(reply.isCurrent(),false);assert.equal(f.state.dispose(),false);
});

test('失效和时钟回调中撤销实体不能发布捕获的旧位置，嵌套更新受控拒绝',()=>{
  /** @type {ReturnType<typeof fixture>} */let f;
  f=fixture({onInvalidate:()=>{f.changeScope({entityRevision:2});return true;}});
  const before=f.state.snapshot();assert.throws(()=>f.state.applyCorrection(correction(1)),error('stalePlayerPosition'));assert.equal(before.revision,0);f.state.dispose();
  /** @type {ReturnType<typeof fixture>} */let nested;
  nested=fixture({onInvalidate:()=>{assert.throws(()=>nested.state.applyCorrection(correction(2)),error('concurrentPositionUpdate'));return true;}});
  nested.state.applyCorrection(correction(1)).complete();nested.state.dispose();
  const g=fixture();const original=g.clock.nowMonoMs.bind(g.clock);g.clock.nowMonoMs=()=>{g.changeScope({epoch:2});return original();};
  assert.throws(()=>g.state.applyCorrection(correction(1)),error('stalePlayerPosition'));g.state.dispose();
});

test('输入结构、非有限坐标、非法flags和非f32旋转在失效通知前拒绝',()=>{
  const variants=[{x:NaN},{x:Infinity},{flags:-1},{flags:256},{yaw:0.1},{teleportId:2147483648}];
  for(const change of variants) {
    const f=fixture();assert.throws(()=>f.state.applyCorrection(correction(1,change)),PlayerStateError);assert.equal(f.invalidations,0);f.state.dispose();
  }
  const f=fixture();let reads=0;const raw=correction(1);Object.defineProperty(raw,'x',{get:()=>{reads++;return 1;}});
  assert.throws(()=>f.state.applyCorrection(raw),error('invalidPlayerState'));assert.equal(reads,0);assert.equal(f.invalidations,0);f.state.dispose();
});

test('严格包flags的原mask进入领域，适配不重写参数或预设同步资格',()=>{
  const raw={teleportId:-1,flags:{_value:31,x:true,y:true,z:true,yaw:true,pitch:true},x:1,y:2,z:3,yaw:4,pitch:5};
  assert.deepEqual(playerPositionInput(raw,7),{sequence:7,teleportId:-1,flags:31,x:1,y:2,z:3,yaw:4,pitch:5});
  assert.equal(raw.flags._value,31);const params={...raw};let reads=0;Object.defineProperty(params,'flags',{get:()=>{reads++;return raw.flags;}});
  assert.throws(()=>playerPositionInput(params,8));assert.equal(reads,0);
});

test('实际客户端构造角度只提供本实体旋转基准，不构造xyz或伪服务器校正',()=>{
  const clock=new FakeClock(),scope={sessionRef:'constructor',epoch:1,configurationEpoch:1,dimensionEpoch:2,entityRevision:2};
  const state=createPlayerPosition({scope,clock,isCurrent:()=>true,onInvalidate:()=>true,initialRotation:{yaw:-180,pitch:0}});
  assert.equal(state.snapshot().source,'construction');assert.deepEqual(state.snapshot().position,{x:null,y:null,z:null,yaw:-180,pitch:0});
  assert.equal(state.snapshot().lastCorrection,null);assert.equal(state.snapshot().replyCompleted,false);assert.equal(state.snapshot().sampledMonoMs,null);
  assert.throws(()=>state.applyCorrection(correction(1,{flags:1})),error('missingPositionBaseline'));
  const reply=state.applyCorrection(correction(1,{flags:24,yaw:10,pitch:5}));assert.deepEqual(reply.position,{x:1,y:64,z:2,yaw:-170,pitch:5,onGround:false});reply.complete();state.dispose();
});

test('睡眠位置按客户端偏移设置坐标，保留速度视角和已有回复；空值不回到旧位置',()=>{
  const f=fixture();const reply=f.state.applyCorrection(correction(1));reply.complete();
  f.clock.advanceTo(10);f.state.physicalPort.update({position:{x:3,y:65,z:4,yaw:45,pitch:20},velocity:{x:0.25,y:-0.5,z:-0}});
  const before=f.state.snapshot(),bed={x:7,y:64,z:-2};
  const moved=f.state.applySleepingPosition({sequence:2,entryOrdinal:0,position:bed});bed.y=70;
  assert.deepEqual(moved.position,{x:7.5,y:64.6875,z:-1.5,yaw:45,pitch:20});
  assert.deepEqual(moved.velocity,before.velocity);assert.equal(moved.replyCompleted,true);assert.equal(moved.lastCorrection,before.lastCorrection);
  assert.deepEqual(moved.lastSleepingMove,{sequence:2,entryOrdinal:0,blockPosition:{x:7,y:64,z:-2}});
  assert.equal(moved.source,'metadata');assert.equal(f.invalidations,2);
  const emptied=f.state.applySleepingPosition({sequence:2,entryOrdinal:1,position:null});
  assert.deepEqual(emptied.position,moved.position);assert.equal(emptied.revision,moved.revision);assert.equal(f.invalidations,2);
  const again=f.state.applySleepingPosition({sequence:2,entryOrdinal:3,position:{x:7,y:64,z:-2}});
  assert.equal(again.revision,moved.revision+1);
  assert.throws(()=>f.state.applySleepingPosition({sequence:2,entryOrdinal:2,position:null}),error('stalePlayerSequence'));
  assert.throws(()=>f.state.applyCorrection(correction(2)),error('stalePlayerSequence'));f.state.dispose();
});

test('睡眠位置不创建校正回复，未完成的唯一回复保持原确认编号与原位置',()=>{
  const f=fixture(),reply=f.state.applyCorrection(correction(1));
  f.state.applySleepingPosition({sequence:2,entryOrdinal:0,position:{x:0,y:70,z:0}});
  assert.equal(reply.isCurrent(),true);assert.equal(reply.position.x,1);assert.equal(reply.teleportId,1);
  assert.equal(f.state.snapshot().replyCompleted,false);assert.throws(()=>f.state.physicalPort.update({}),error('positionReplyPending'));
  reply.complete();assert.equal(f.state.snapshot().replyCompleted,true);assert.equal(f.state.snapshot().position.x,0.5);f.state.dispose();
});

test('睡眠畸形输入、异步撤销和失效实例均不发布坐标',async()=>{
  const f=fixture();const before=f.state.snapshot();
  assert.throws(()=>f.state.applySleepingPosition({sequence:1,entryOrdinal:0,position:{x:0,y:2048,z:0}}),error('invalidPlayerInteger'));
  assert.deepEqual(f.state.snapshot(),before);assert.equal(f.invalidations,0);
  f.changeScope({entityRevision:2});assert.throws(()=>f.state.applySleepingPosition({sequence:1,entryOrdinal:0,position:null}),error('stalePlayerPosition'));f.state.dispose();
  const asyncInvalidation=fixture({onInvalidate:/** @type {any} */(()=>Promise.reject(new Error('invalidation')))});
  assert.throws(()=>asyncInvalidation.state.applySleepingPosition({sequence:1,entryOrdinal:0,position:{x:0,y:64,z:0}}),error('positionInvalidationFailed'));
  assert.equal(asyncInvalidation.state.snapshot().position.x,null);asyncInvalidation.state.dispose();
  await new Promise(resolve=>setImmediate(resolve));
});
