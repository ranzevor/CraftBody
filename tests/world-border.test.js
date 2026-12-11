import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createWorldBorder } from '../src/world/worldBorder.js';
import { createChunkWorld } from '../src/world/chunkWorld.js';
import { WorldStateError } from '../src/contracts/world-state.js';
import { worldBorderPacketInput } from '../src/adapters/minecraft/worldBorderPacketInput.js';
import { FakeClock } from './helpers/fakeClock.js';
const reference=JSON.parse(readFileSync(new URL('./fixtures/world-border-java-1.21.1.json',import.meta.url),'utf8'));
/** @param {Partial<import('../src/contracts/world-border.js').WorldBorderChange>} [change] */
function initial(change={}) {return {kind:'initialize',centerX:0,centerZ:0,fromDiameter:10,toDiameter:10,durationMs:0n,maxCoordinate:29999984,warningBlocks:3,warningTime:7,...change};}

test('24组官方参考逐项对照120次过渡、中心裁剪、结束时刻与tick',()=>{
  assert.equal(reference.length,24);
  for(const row of reference) {
    const clock=new FakeClock(),border=createWorldBorder({clock,isCurrent:()=>true});
    border.apply(initial({centerX:row.centerX,centerZ:row.centerZ,maxCoordinate:row.maxCoordinate,fromDiameter:row.fromDiameter,toDiameter:row.fromDiameter}));
    border.apply({kind:'lerp',fromDiameter:row.fromDiameter,toDiameter:row.toDiameter,durationMs:BigInt(row.durationMs)});
    for(const sample of row.samples) {
      clock.advanceTo(sample.time);
      for(const phase of ['beforeTick','afterTick']) {
        if(phase==='afterTick')border.tick();
        const expected=sample[phase],actual=border.snapshot();assert.ok(actual);
        assert.equal(actual.centerX,expected.centerX);assert.equal(actual.centerZ,expected.centerZ);assert.equal(actual.diameter,expected.diameter);
        assert.equal(actual.transition?.remainingMs??0n,BigInt(expected.remainingMs));assert.equal(actual.status,expected.status);
        assert.equal(actual.warningBlocks,expected.warningBlocks);assert.equal(actual.warningTime,expected.warningTime);
        assert.deepEqual(actual.bounds,{minX:expected.minX,minZ:expected.minZ,maxX:expected.maxX,maxZ:expected.maxZ});
        assert.deepEqual(actual.collisionBounds,{minX:Math.floor(expected.minX),minZ:Math.floor(expected.minZ),maxX:Math.ceil(expected.maxX),maxZ:Math.ceil(expected.maxZ)});
      }
    }
  }
});

test('初始化前增量保持未知，完整初始化、中心、尺寸与警告更新保留只读快照',()=>{
  const clock=new FakeClock(),border=createWorldBorder({clock,isCurrent:()=>true});
  border.apply({kind:'center',centerX:1,centerZ:2});border.apply({kind:'size',diameter:16});
  assert.equal(border.snapshot(),null);
  border.apply(initial({centerX:1.25,centerZ:-3.75,fromDiameter:9.5,toDiameter:17.25,durationMs:1000n}));
  const original=border.snapshot();assert.ok(original);assert.equal(original.diameter,9.5);
  clock.advanceTo(500.9);assert.equal(border.snapshot()?.diameter,13.375);
  border.apply({kind:'center',centerX:4,centerZ:5});assert.equal(border.snapshot()?.centerX,4);
  border.apply({kind:'warningBlocks',warningBlocks:8});border.apply({kind:'warningTime',warningTime:9});
  assert.equal(border.snapshot()?.warningBlocks,8);assert.equal(border.snapshot()?.warningTime,9);
  border.apply({kind:'size',diameter:20});assert.equal(border.snapshot()?.transition,null);
  assert.equal(original.centerX,1.25);assert.equal(original.diameter,9.5);assert.ok(Object.isFrozen(original.bounds));
  assert.throws(()=>{/** @type {any} */(original.bounds).minX=0;},TypeError);
  for(const time of [0n,-1n]){border.apply(initial({fromDiameter:3,toDiameter:8,durationMs:time}));assert.equal(border.snapshot()?.diameter,8);assert.equal(border.snapshot()?.transition,null);}
});

test('边界输入损坏、访问器和非64位时长不会改变已保存的边界',()=>{
  const clock=new FakeClock(),border=createWorldBorder({clock,isCurrent:()=>true});border.apply(initial());const before=border.snapshot();
  for(const change of [initial({centerX:NaN}),initial({maxCoordinate:-1}),{kind:'lerp',fromDiameter:10,toDiameter:8,durationMs:9007199254740992},
    {kind:'lerp',fromDiameter:10,toDiameter:8,durationMs:9223372036854775808n},{kind:'size',diameter:-1},{kind:'toString'},
    {kind:{toString(){throw Error('must not run');}}}]) {
    assert.throws(()=>border.apply(change),WorldStateError);assert.deepEqual(border.snapshot(),before);
  }
  const accessor=initial();Object.defineProperty(accessor,'centerX',{get(){throw Error('must not run');}});
  assert.throws(()=>border.apply(accessor),TypeError);assert.deepEqual(border.snapshot(),before);
  assert.equal(border.dispose(),true);assert.equal(border.dispose(),false);assert.throws(()=>border.snapshot(),WorldStateError);
});

test('实例时钟、旧读取资格与世界修订绑定，未知边界不会产生默认可用值',()=>{
  const clock=new FakeClock(),controller=new AbortController(),issued=new WeakSet();
  const binding={sessionRef:'border-world',epoch:1,configurationEpoch:1,dimensionEpoch:1,worldRevision:1};
  const world=createChunkWorld({binding,dimension:{sessionEpoch:1,configurationEpoch:1,dimensionRef:'craftbody:world',dimensionTypeRef:'craftbody:type',dimensionTypeId:0,minY:0,worldHeight:16,logicalHeight:16},
    biomeRefs:['craftbody:biome'],blockStateCount:1,clock,isCurrent:()=>true,validateRead:context=>issued.has(context)});
  const context=Object.freeze({...binding,executionGeneration:1,contextRef:'ctx',operationRef:'op',parentContextRef:null,authorizationScope:{botRef:'bot',permissions:['read']},
    clock,signal:controller.signal,deadlineMonoMs:2000,operationDeadlineMonoMs:2000});issued.add(context);
  assert.equal(world.readPort.readBorder(context).reason,'uninitialized');
  world.applyBorder(/** @type {any} */(initial({fromDiameter:10,toDiameter:8,durationMs:1000n})),1);
  const first=world.readPort.readBorder(context);assert.equal(first.value?.diameter,10);
  assert.equal(world.readPort.readBorder({...context}).reason,'stale');
  clock.advanceTo(1000);assert.equal(world.tickBorder(),true);assert.equal(world.tickBorder(),false);
  const final=world.readPort.readBorder(context);assert.equal(final.value?.diameter,8);assert.equal(final.stateRevision,first.stateRevision+1);
  controller.abort();assert.equal(world.readPort.readBorder(context).reason,'stale');
  world.dispose();assert.equal(world.readPort.readBorder(context).reason,'stale');
});

test('六种具名包严格归一化，错误字段与访问器不进入世界边界',()=>{
  assert.deepEqual(worldBorderPacketInput('world_border_center',{x:1,z:2}),{kind:'center',centerX:1,centerZ:2});
  assert.deepEqual(worldBorderPacketInput('world_border_lerp_size',{oldDiameter:10,newDiameter:8,speed:9007199254740993n}),{kind:'lerp',fromDiameter:10,toDiameter:8,durationMs:9007199254740993n});
  assert.deepEqual(worldBorderPacketInput('world_border_size',{diameter:8}),{kind:'size',diameter:8});
  assert.deepEqual(worldBorderPacketInput('world_border_warning_delay',{warningTime:7}),{kind:'warningTime',warningTime:7});
  assert.deepEqual(worldBorderPacketInput('world_border_warning_reach',{warningBlocks:3}),{kind:'warningBlocks',warningBlocks:3});
  assert.deepEqual(worldBorderPacketInput('initialize_world_border',{x:0,z:0,oldDiameter:10,newDiameter:10,speed:0n,portalTeleportBoundary:29999984,warningBlocks:3,warningTime:7}),initial());
  assert.throws(()=>worldBorderPacketInput('unknown',{}),TypeError);
  assert.throws(()=>worldBorderPacketInput('world_border_size',{diameter:8,extra:1}),TypeError);
});
