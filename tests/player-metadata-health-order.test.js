import test from 'node:test';
import assert from 'node:assert/strict';
import { createPlayerVitals } from '../src/world/playerVitals.js';
import { PlayerStateError } from '../src/contracts/player-state.js';

/** @param {ReturnType<typeof createPlayerVitals>} state @param {number} sequence @param {number} entryOrdinal @param {number} health */
function entry(state,sequence,entryOrdinal,health) {return state.applyMetadataEntry({sequence,entryOrdinal,health});}
/** @param {()=>unknown} run @param {string} code */
function rejects(run,code) {assert.throws(run,e=>e instanceof PlayerStateError&&e.code===code);}
/** @param {ReturnType<typeof createPlayerVitals>} state @param {number} sequence */
function health(state,sequence) {return state.applyHealth({sequence,health:50,food:3,saturation:Math.fround(0.25),maxHealth:20});}

test('同包重复健康按原条目顺序直接赋值，保存packet线序和条目来源',t=>{
  const state=createPlayerVitals();t.after(()=>{state.dispose();});const received=health(state,1).lastHealthInput;
  const first=entry(state,2,17,50),second=entry(state,2,20,5);
  assert.equal(first.client.health,50);assert.equal(second.client.health,5);assert.equal(second.lastSequence,2);
  assert.deepEqual(first.client.healthSource,{kind:'serverMetadata',sequence:2,entryOrdinal:17});
  assert.deepEqual(second.client.healthSource,{kind:'serverMetadata',sequence:2,entryOrdinal:20});
  assert.deepEqual(second.lastMetadataHealthInput,{sequence:2,entryOrdinal:20,health:5});
  assert.deepEqual(second.lastHealthInput,received);assert.equal(second.client.food,3);assert.equal(second.client.saturation,Math.fround(0.25));
  assert.equal(first.client.health,50);
});

test('metadata条目允许线序和ordinal跳号，后包从零重新计序；回退与重复不覆盖状态',t=>{
  const state=createPlayerVitals();t.after(()=>{state.dispose();});entry(state,5,2,30);entry(state,5,19,8);
  const before=state.snapshot();
  for(const [sequence,ordinal] of [[4,20],[5,19],[5,18],[0,20],[-1,20]]) {
    rejects(()=>entry(state,sequence,ordinal,1),'stalePlayerSequence');assert.deepEqual(state.snapshot(),before);
  }
  const next=entry(state,99,0,12);assert.deepEqual(next.lastMetadataHealthInput,{sequence:99,entryOrdinal:0,health:12});
  assert.equal(entry(state,99,Number.MAX_SAFE_INTEGER,11).client.health,11);
  rejects(()=>entry(state,99,Number.MAX_SAFE_INTEGER,9),'stalePlayerSequence');
});

test('普通健康和旧metadata入口保持严格packet线序，不形成同包续项资格',t=>{
  const state=createPlayerVitals();t.after(()=>{state.dispose();});
  health(state,1);rejects(()=>entry(state,1,1,9),'stalePlayerSequence');
  state.applyMetadataHealth({sequence:2,health:50});rejects(()=>entry(state,2,1,9),'stalePlayerSequence');
  entry(state,3,0,50);
  rejects(()=>health(state,3),'stalePlayerSequence');
  rejects(()=>state.applyMetadataHealth({sequence:3,health:5}),'stalePlayerSequence');
  assert.equal(health(state,4).client.health,20);
  rejects(()=>entry(state,4,99,5),'stalePlayerSequence');
  state.applyMetadataHealth({sequence:5,health:40});
  assert.deepEqual(state.snapshot().lastMetadataHealthInput,{sequence:5,health:40});
  assert.deepEqual(state.snapshot().client.healthSource,{kind:'serverMetadata',sequence:5});
  assert.equal(entry(state,6,0,50).client.health,50);
});

test('失败条目不消费tuple；完整f32的NaN、Infinity与负零逐项保留',t=>{
  const state=createPlayerVitals();t.after(()=>{state.dispose();});entry(state,2,4,10);
  const before=state.snapshot();
  rejects(()=>entry(state,2,8,0.1),'invalidPlayerFloat');assert.deepEqual(state.snapshot(),before);
  rejects(()=>entry(state,3,0,0.1),'invalidPlayerFloat');assert.deepEqual(state.snapshot(),before);
  rejects(()=>state.applyHealth({sequence:3,health:0.1,food:20,saturation:5,maxHealth:20}),'invalidPlayerFloat');
  rejects(()=>state.applyMetadataHealth({sequence:3,health:0.1}),'invalidPlayerFloat');
  rejects(()=>state.respawn(0),'invalidMaxHealth');assert.deepEqual(state.snapshot(),before);
  assert.equal(entry(state,2,8,5).client.health,5);
  for(const [ordinal,value] of [NaN,Infinity,-Infinity,-0].entries()) {
    const result=entry(state,3,ordinal,value);
    assert.ok(Object.is(result.client.health,value));assert.ok(Object.is(result.lastMetadataHealthInput?.health,value));
  }
  assert.equal(health(state,4).client.health,20);
});

test('条目输入拒绝隐藏读取、额外字段与非法ordinal，整数负零归零',t=>{
  const state=createPlayerVitals();t.after(()=>{state.dispose();});let calls=0;
  const getter={sequence:1,entryOrdinal:0};Object.defineProperty(getter,'health',{get(){calls++;return 5;}});
  const proxy=new Proxy({sequence:1,entryOrdinal:0,health:5},{get(){calls++;return 5;},ownKeys(){calls++;return [];}});
  for(const input of [getter,proxy,{sequence:1,entryOrdinal:0,health:5,extra:1},Object.create({sequence:1,entryOrdinal:0,health:5})]) {
    rejects(()=>state.applyMetadataEntry(input),'invalidPlayerState');
  }
  assert.equal(calls,0);assert.equal(state.snapshot().lastSequence,0);
  for(const ordinal of [-1,1.5,NaN,Infinity,Number.MAX_SAFE_INTEGER+1,'0',0n,false,null,undefined]) {
    rejects(()=>state.applyMetadataEntry({sequence:1,entryOrdinal:ordinal,health:5}),'invalidPlayerInteger');
  }
  for(const sequence of [NaN,Infinity,1.5,Number.MAX_SAFE_INTEGER+1,'1',1n,false,null,undefined]) {
    rejects(()=>state.applyMetadataEntry({sequence,entryOrdinal:0,health:5}),'stalePlayerSequence');
  }
  const input=Object.create(null);for(const [key,value] of Object.entries({sequence:1,entryOrdinal:-0,health:5}))Object.defineProperty(input,key,{value});
  const result=state.applyMetadataEntry(input);
  assert.ok(Object.is(/** @type {any} */(result.lastMetadataHealthInput).entryOrdinal,0));
  assert.deepEqual(result.lastMetadataHealthInput,{sequence:1,entryOrdinal:0,health:5});
});

test('重生保留下界并撤销旧包余项资格，其他实例与旧结果保持独立',t=>{
  const state=createPlayerVitals(),other=createPlayerVitals();t.after(()=>{state.dispose();other.dispose();});
  const previous=entry(state,7,3,50),next=state.respawn(31.123456789);t.after(()=>{next.dispose();});
  assert.equal(next.snapshot().lastSequence,7);assert.equal(next.snapshot().lastMetadataHealthInput,null);
  rejects(()=>entry(next,7,4,5),'stalePlayerSequence');
  assert.equal(next.snapshot().client.health,Math.fround(31.123456789));
  assert.equal(entry(state,7,4,5).client.health,5);
  assert.equal(entry(next,8,0,9).client.health,9);assert.equal(previous.client.health,50);
  assert.equal(other.snapshot().lastSequence,0);state.dispose();
  assert.equal(entry(next,8,1,10).client.health,10);
});

test('条目原始输入及来源冻结，关闭拒绝全部入口且幂等',t=>{
  const state=createPlayerVitals();t.after(()=>{state.dispose();});
  const input={sequence:1,entryOrdinal:2,health:50},result=state.applyMetadataEntry(input);
  input.sequence=9;input.entryOrdinal=8;input.health=1;
  assert.deepEqual(result.lastMetadataHealthInput,{sequence:1,entryOrdinal:2,health:50});
  assert.ok(Object.isFrozen(result.lastMetadataHealthInput));assert.ok(Object.isFrozen(result.client.healthSource));
  assert.throws(()=>{/** @type {any} */(result.client.healthSource).entryOrdinal=9;},TypeError);
  assert.equal(state.dispose(),true);assert.equal(state.dispose(),false);
  for(const run of [()=>entry(state,1,3,1),()=>state.applyMetadataHealth({sequence:2,health:1}),()=>health(state,2),()=>state.respawn(20),()=>state.snapshot()]) {
    rejects(run,'disposedPlayerVitals');
  }
  assert.equal(result.client.health,50);
});
