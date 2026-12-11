import test from 'node:test';
import assert from 'node:assert/strict';
import { createPlayerVitals } from '../src/world/playerVitals.js';
import { PlayerStateError } from '../src/contracts/player-state.js';

/** @param {number} value */
function bits(value) {const data=Buffer.alloc(4);data.writeFloatBE(value);return data.toString('hex');}
/** @param {ReturnType<typeof createPlayerVitals>} state @param {number} sequence @param {number} health @param {number} [food] @param {number} [saturation] @param {number} [maxHealth] */
function health(state,sequence,health,food=20,saturation=5,maxHealth=20) {return state.applyHealth({sequence,health,food,saturation,maxHealth});}

test('健康初态使用玩家maxHealth与FoodData默认，不创建服务器输入来源',t=>{
  const state=createPlayerVitals();t.after(()=>{state.dispose();});
  assert.deepEqual(state.snapshot(),{lastSequence:0,client:{health:20,food:20,saturation:5,healthSource:{kind:'default',sequence:null}},lastHealthInput:null,lastMetadataHealthInput:null});
  const custom=createPlayerVitals(23.123456789);t.after(()=>{custom.dispose();});
  assert.equal(bits(custom.snapshot().client.health),bits(Math.fround(23.123456789)));
  assert.equal(custom.snapshot().lastHealthInput,null);
});

test('health夹取与Java下界比较和Math.min一致，NaN、Infinity与范围内负零保留原始输入',t=>{
  const state=createPlayerVitals();t.after(()=>{state.dispose();});
  const cases=[[12,12],[50,20],[-1,0],[Infinity,20],[-Infinity,0],[NaN,NaN],[-0,-0]];
  for(const [index,[received,expected]] of cases.entries()) {
    const result=health(state,index+1,received);
    assert.ok(Object.is(result.client.health,expected));
    assert.ok(Object.is(result.lastHealthInput?.health,received));
    assert.deepEqual(result.client.healthSource,{kind:'serverHealth',sequence:index+1,maxHealth:20});
  }
  const maximum=23.123456789;
  const result=health(state,100,Infinity,20,5,maximum);
  assert.equal(result.client.health,Math.fround(maximum));
  assert.equal(bits(result.client.health),'41b8fcd7');
});

test('food保留signed32边界和负数，saturation直接保留完整f32，不能按普通游戏范围夹取',t=>{
  const state=createPlayerVitals();t.after(()=>{state.dispose();});
  const cases=[[-2147483648,NaN],[2147483647,Infinity],[-1,-Infinity],[25,-0],[0,Math.fround(-123.125)]];
  for(const [index,[food,saturation]] of cases.entries()) {
    const result=health(state,index+1,10,food,saturation);
    assert.equal(result.client.food,food);
    assert.ok(Object.is(result.client.saturation,saturation));
    assert.equal(result.lastHealthInput?.food,food);assert.ok(Object.is(result.lastHealthInput?.saturation,saturation));
  }
});

test('metadata健康直接覆盖，不补齐饥饿来源；后续health包重新执行setter',t=>{
  const state=createPlayerVitals();t.after(()=>{state.dispose();});
  const first=state.applyMetadataHealth({sequence:1,health:50});
  assert.equal(first.client.health,50);assert.equal(first.lastHealthInput,null);
  assert.equal(first.client.food,20);assert.equal(first.client.saturation,5);
  assert.deepEqual(first.client.healthSource,{kind:'serverMetadata',sequence:1});
  const second=health(state,2,50,3,Math.fround(0.25));
  assert.equal(second.client.health,20);const received=second.lastHealthInput;
  for(const [index,value] of [-5,Infinity,-Infinity,NaN,-0].entries()) {
    const next=state.applyMetadataHealth({sequence:index+3,health:value});
    assert.ok(Object.is(next.client.health,value));assert.deepEqual(next.lastHealthInput,received);
    assert.equal(next.client.food,3);assert.equal(next.client.saturation,Math.fround(0.25));
  }
});

test('health与metadata共享线序，失败不占用线序或发布部分状态',t=>{
  const state=createPlayerVitals();t.after(()=>{state.dispose();});health(state,4,9,2,1);
  const before=state.snapshot();
  assert.throws(()=>state.applyMetadataHealth({sequence:4,health:30}),e=>e instanceof PlayerStateError&&e.code==='stalePlayerSequence');
  assert.throws(()=>health(state,5,1,2147483648),e=>e instanceof PlayerStateError&&e.code==='invalidPlayerInteger');
  assert.deepEqual(state.snapshot(),before);state.applyMetadataHealth({sequence:5,health:30});
  assert.equal(state.snapshot().lastSequence,5);assert.equal(state.snapshot().client.health,30);
});

test('重生重建健康和FoodData，新镜像与旧输入隔离且保留线序下界',t=>{
  const state=createPlayerVitals(),other=createPlayerVitals();t.after(()=>{state.dispose();other.dispose();});
  health(state,9,2,1,0);state.applyMetadataHealth({sequence:10,health:50});
  const next=state.respawn(31.123456789);t.after(()=>{next.dispose();});
  const initial=next.snapshot();
  assert.equal(initial.client.health,Math.fround(31.123456789));assert.equal(initial.client.food,20);assert.equal(initial.client.saturation,5);
  assert.equal(initial.lastHealthInput,null);assert.equal(initial.lastMetadataHealthInput,null);assert.equal(initial.lastSequence,10);
  assert.equal(initial.client.healthSource.kind,'default');
  assert.throws(()=>health(next,10,20),e=>e instanceof PlayerStateError&&e.code==='stalePlayerSequence');
  health(next,11,8,4,1,31.123456789);assert.equal(state.snapshot().client.health,50);
  assert.equal(other.snapshot().lastSequence,0);state.dispose();assert.equal(next.snapshot().client.health,8);
});

test('健康输入、冻结结果和幂等关闭保持隔离，关闭后所有入口拒绝',t=>{
  const state=createPlayerVitals();t.after(()=>{state.dispose();});
  const input={sequence:1,health:8,food:9,saturation:Math.fround(1.25),maxHealth:20};
  const result=state.applyHealth(input);input.health=19;input.food=20;
  assert.equal(result.client.health,8);assert.equal(result.lastHealthInput?.food,9);
  assert.ok(Object.isFrozen(result));assert.ok(Object.isFrozen(result.client));assert.ok(Object.isFrozen(result.client.healthSource));assert.ok(Object.isFrozen(result.lastHealthInput));
  assert.throws(()=>{/** @type {any} */(result.client).health=30;},TypeError);
  health(state,2,4);assert.equal(result.client.health,8);
  assert.equal(state.dispose(),true);assert.equal(state.dispose(),false);
  for(const run of [()=>state.snapshot(),()=>health(state,3,1),()=>state.applyMetadataHealth({sequence:3,health:1}),()=>state.respawn(20)]) {
    assert.throws(run,e=>e instanceof PlayerStateError&&e.code==='disposedPlayerVitals');
  }
  assert.equal(result.client.health,8);
});
