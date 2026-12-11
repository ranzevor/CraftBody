import test from 'node:test';
import assert from 'node:assert/strict';
import { createPlayerBody } from '../src/world/playerBody.js';
import { PlayerStateError } from '../src/contracts/player-state.js';

/** @param {Partial<Parameters<typeof createPlayerBody>[0]>} [ports] */
function fixture(ports={}) {
  const scope={sessionRef:'body-a',epoch:1,configurationEpoch:1,dimensionEpoch:1,entityRevision:1};
  let active=true,scale=1;
  /** @type {import('../src/contracts/player-position.js').PlayerPositionBaseline} */let position={x:null,y:null,z:null,yaw:0,pitch:0};
  const body=createPlayerBody({scope,isCurrent:()=>active,readScale:()=>scale,readPosition:()=>position,sequenceFloor:1,...ports});
  return {body,scope,stop(){active=false;},
    /** @param {number} value */scale(value){scale=value;},
    /** @param {typeof position} value */position(value){position=value;}};
}
/** @param {string} code */
function error(code){return /** @param {unknown} value */value=>value instanceof PlayerStateError&&value.code===code;}

test('18个客户端姿态采用1.21.1尺寸，f32缩放与固定睡眠及死亡尺寸分别保留',t=>{
  const f=fixture();t.after(()=>f.body.dispose());f.scale(2);
  const standing=[1.2000000476837158,3.5999999046325684,3.240000009536743,false];
  const flat=[1.2000000476837158,1.2000000476837158,0.800000011920929,false];
  const sleeping=[0.20000000298023224,0.20000000298023224,0.20000000298023224,true];
  const crouching=[1.2000000476837158,3,2.5399999618530273,false];
  const dying=[0.20000000298023224,0.20000000298023224,1.6200000047683716,true];
  const values=[standing,flat,sleeping,flat,flat,crouching,standing,dying,...Array(10).fill(standing)];
  for(let pose=0;pose<18;pose++){
    const state=f.body.applyMetadataPose({sequence:2,entryOrdinal:pose,pose}),d=state.dimensions;
    assert.deepEqual([d.width,d.height,d.eyeHeight,d.fixed],values[pose]);assert.equal(state.pose,pose);
    assert.equal(state.boundingBox,null);assert.equal(state.eyePosition,null);
  }
  assert.equal(f.body.snapshot().revision,18);
});

test('每条服务器pose都刷新尺寸，来源、旧快照与当前坐标的碰撞箱和眼位独立',t=>{
  const f=fixture();t.after(()=>f.body.dispose());const initial=f.body.snapshot();
  f.position({x:10,y:64,z:-2,yaw:90,pitch:0});
  const first=f.body.applyMetadataPose({sequence:2,entryOrdinal:0,pose:0});
  const second=f.body.applyMetadataPose({sequence:2,entryOrdinal:1,pose:0});
  assert.equal(second.revision,first.revision+1);assert.equal(second.source,'metadata');
  assert.deepEqual(second.lastPoseInput,{sequence:2,entryOrdinal:1,pose:0});
  assert.deepEqual(second.boundingBox,{minX:9.699999988079071,minY:64,minZ:-2.300000011920929,maxX:10.300000011920929,maxY:65.79999995231628,maxZ:-1.699999988079071});
  assert.deepEqual(second.eyePosition,{x:10,y:65.62000000476837,z:-2});assert.equal(initial.boundingBox,null);
  f.position({x:20,y:70,z:3,yaw:90,pitch:0});assert.equal(f.body.snapshot().boundingBox?.minY,70);
  assert.equal(second.boundingBox?.minY,64);assert.ok(Object.isFrozen(second.dimensions));assert.ok(Object.isFrozen(second.boundingBox));
});

test('睡眠直接取固定尺寸而不读取scale，物理scale检查不替代或伪造pose输入',t=>{
  let reads=0;
  const sleep=fixture({readScale:()=>{reads++;throw new Error('scale getter');}});t.after(()=>sleep.body.dispose());
  const result=sleep.body.applyMetadataPose({sequence:2,entryOrdinal:0,pose:2});
  assert.equal(reads,0);assert.equal(result.scale,null);assert.equal(result.dimensions.fixed,true);
  assert.throws(()=>sleep.body.applyMetadataPose({sequence:3,entryOrdinal:0,pose:7}),/scale getter/);
  assert.equal(sleep.body.snapshot().pose,2);
  const f=fixture();t.after(()=>f.body.dispose());f.scale(2);
  const first=f.body.applyMetadataPose({sequence:2,entryOrdinal:0,pose:5});
  const tick=f.body.physicalPort.refreshScale();assert.equal(tick.revision,first.revision+1);
  assert.equal(tick.source,'physicsScale');assert.deepEqual(tick.lastPoseInput,first.lastPoseInput);
  assert.equal(f.body.physicalPort.refreshScale().revision,tick.revision);
  f.scale(3);assert.equal(f.body.physicalPort.refreshScale().dimensions.height,4.5);
});

test('非法输入、重放、失效与重入不会改写已保存的身体几何',t=>{
  const f=fixture();t.after(()=>f.body.dispose());f.body.applyMetadataPose({sequence:2,entryOrdinal:0,pose:3});
  const before=f.body.snapshot();
  assert.throws(()=>f.body.applyMetadataPose({sequence:2,entryOrdinal:0,pose:0}),error('stalePlayerSequence'));
  assert.throws(()=>f.body.applyMetadataPose({sequence:3,entryOrdinal:0,pose:18}),error('invalidPlayerInteger'));
  f.scale(NaN);assert.throws(()=>f.body.applyMetadataPose({sequence:3,entryOrdinal:0,pose:0}),error('invalidPlayerScale'));
  assert.deepEqual(f.body.snapshot(),before);f.scale(1);
  f.stop();assert.throws(()=>f.body.snapshot(),error('stalePlayerBody'));assert.throws(()=>f.body.physicalPort.refreshScale(),error('stalePlayerBody'));
  const reentrant=fixture({readScale:()=>{assert.throws(()=>reentrant.body.physicalPort.refreshScale(),error('concurrentBodyUpdate'));return 1;}});
  t.after(()=>reentrant.body.dispose());assert.equal(reentrant.body.applyMetadataPose({sequence:2,entryOrdinal:0,pose:5}).pose,5);
});

test('读取期间撤销范围、访问器坐标与异步资格被拒绝，其他Bot保持独立',t=>{
  const a=fixture({readScale:()=>{a.stop();return 2;}}),b=fixture();t.after(()=>{a.body.dispose();b.body.dispose();});
  assert.throws(()=>a.body.applyMetadataPose({sequence:2,entryOrdinal:0,pose:5}),error('stalePlayerBody'));
  assert.equal(b.body.snapshot().pose,0);
  let reads=0;const raw={y:64,z:0,yaw:0,pitch:0};Object.defineProperty(raw,'x',{get(){reads++;return 0;}});
  const hidden=fixture({readPosition:()=>/** @type {any} */(raw)});t.after(()=>hidden.body.dispose());
  assert.throws(()=>hidden.body.snapshot(),error('invalidPlayerState'));assert.equal(reads,0);
  const asyncScope=fixture({isCurrent:/** @type {any} */(()=>Promise.resolve(true))});t.after(()=>asyncScope.body.dispose());
  assert.throws(()=>asyncScope.body.snapshot(),error('stalePlayerBody'));
});

test('异步读取在源边界拒绝并处理拒绝结果，不执行外来资格返回值的then访问器',async t=>{
  const a=fixture({readScale:/** @type {any} */(()=>Promise.reject(new Error('scale failure')))}),b=fixture({readPosition:/** @type {any} */(()=>Promise.reject(new Error('position failure')))});
  t.after(()=>{a.body.dispose();b.body.dispose();});
  assert.throws(()=>a.body.applyMetadataPose({sequence:2,entryOrdinal:0,pose:0}),error('asynchronousBodyRead'));
  assert.throws(()=>b.body.snapshot(),error('asynchronousBodyRead'));
  let reads=0;const raw={};Object.defineProperty(raw,'then',{get(){reads++;throw new Error('hidden then');}});
  const hidden=fixture({isCurrent:/** @type {any} */(()=>raw)});t.after(()=>hidden.body.dispose());
  assert.throws(()=>hidden.body.snapshot(),error('stalePlayerBody'));assert.equal(reads,0);
  await new Promise(resolve=>setImmediate(resolve));
});
