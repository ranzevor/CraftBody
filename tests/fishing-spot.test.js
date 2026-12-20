import test from 'node:test';
import assert from 'node:assert/strict';
import { minecraftBlockRules as rules } from '../src/adapters/minecraft/blockRulesData.js';
import { findFishingSpot, matchesFishingSpot } from '../src/world/fishingSpot.js';

/** @typedef {Parameters<typeof findFishingSpot>[0]} View */
/** @param {string} name */
function state(name){
  const rule=rules.stateByName?.('minecraft:'+name);
  assert.ok(rule,name);
  return rule;
}
const water=state('water'),air=state('air'),stone=state('stone');
const eye={x:8.5,y:18.62,z:8.5},target={x:8,y:16,z:13};
/** @type {View['read']} */
function pond({x,y,z}){
  if(y>16)return air;
  return y===16&&x>=4&&x<=12&&z>=10&&z<=18?water:stone;
}
/** @type {View} */
const view={eye,target,read:pond,entities:[],bounds:{minX:-32,minZ:-32,maxX:32,maxZ:32}};
/** @param {Partial<View>} changes */
const cast=changes=>findFishingSpot({...view,...changes});
/** @param {number} y @param {number} z @param {ReturnType<View['read']>} value */
const change=(y,z,value)=>cast({read:p=>p.x===8&&p.y===y&&p.z===z?value:pond(p)});

test('站在池边脚位 8.5、17、8.5 时可指定或自动瞄准南侧水面',()=>{
  const selected=findFishingSpot(view);
  assert.ok(selected.ok);
  assert.deepEqual(selected.point,target);
  assert.equal(selected.yaw,0);
  assert.ok(selected.pitch>0&&selected.pitch<Math.atan2(eye.y-17,5)*180/Math.PI);
  assert.equal(selected.pitch,Math.fround(selected.pitch));
  assert.deepEqual(cast({target:null}),selected);
  for(const z of [11,16])assert.equal(cast({target:{...target,z}}).ok,true);
  const east=cast({target:{...target,x:11,z:12}});
  assert.ok(east.ok);assert.ok(east.yaw<0&&east.yaw>-90);
});

test('指定钓点不改选相邻水格，拒绝流动水、非水源、遮挡与未加载格',()=>{
  const flowing=rules.stateById(water.stateId+1);
  assert.equal(flowing.name,'minecraft:water');assert.equal(flowing.fluid?.source,false);
  for(const rule of [flowing,stone,air,state('kelp'),state('lava')]){
    assert.deepEqual(change(16,13,rule),{ok:false,reason:'water'},rule.name);
  }
  for(const [y,z] of [[17,13],[18,13],[17,11]]){
    assert.deepEqual(change(y,z,stone),{ok:false,reason:'blocked'});
    assert.deepEqual(change(y,z,null),{ok:false,reason:'unloaded'});
  }
  assert.deepEqual(change(16,13,null),{ok:false,reason:'unloaded'});
  assert.equal(change(17,15,stone).ok,true);
  assert.deepEqual(cast({target:null,read:()=>air}),{ok:false,reason:'water'});
});

test('抛竿避开视线、弧线和落水点上的实体，只有自动选点可绕开',()=>{
  const obstacle={minX:8.4,maxX:8.6,minY:17,maxY:18,minZ:11,maxZ:11.1};
  const above={...obstacle,minY:18.5,maxY:18.6};
  const bobber={...obstacle,minY:16.8,maxY:17.1,minZ:13.4,maxZ:13.6};
  for(const box of [obstacle,above,bobber]){
    assert.deepEqual(cast({entities:[box]}),{ok:false,reason:'entity'});
  }
  const behind={...bobber,minZ:12.05,maxZ:12.15};
  assert.deepEqual(cast({target:{...target,z:11},entities:[behind]}),{ok:false,reason:'entity'});
  assert.equal(cast({entities:[{...obstacle,minX:9.1,maxX:9.4}]}).ok,true);
  const alternate=cast({target:null,entities:[bobber]});
  assert.ok(alternate.ok);assert.notDeepEqual(alternate.point,target);
  assert.equal(pond(alternate.point),water);
});

test('抛竿核对水格、水平距离和世界边界',()=>{
  for(const point of [{...target,z:10},{...target,z:17},{...target,x:8.5},{...target,y:16.5}]){
    assert.deepEqual(cast({target:point}),{ok:false,reason:'invalid'});
  }
  assert.deepEqual(cast({bounds:{...view.bounds,maxZ:13.6}}),{ok:false,reason:'border'});
  assert.equal(cast({bounds:{...view.bounds,maxZ:14}}).ok,true);
});

test('浮漂位置按水格中心的水平距离与垂向范围核对',()=>{
  const center={x:8.5,y:16.9,z:13.5};
  for(const position of [center,{...center,x:9.5,y:16},{...center,z:12.5,y:17.25}]){
    assert.equal(matchesFishingSpot(target,position),true);
  }
  for(const position of [{...center,x:9.3,z:14.3},{...center,x:9.51},{...center,y:15.99},{...center,y:17.26}]){
    assert.equal(matchesFishingSpot(target,position),false);
  }
});
