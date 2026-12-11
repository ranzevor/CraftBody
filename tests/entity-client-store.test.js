import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createEntityClientStore } from '../src/physics/entityClientStore.js';
import { createAttributeSet } from '../src/world/playerAttributes.js';
import { minecraftEntityTypes } from '../src/adapters/minecraft/entityTypeData.js';
import { minecraftShulkerSupplier,minecraftEntityMath,minecraftSinTableSha256 } from '../src/adapters/minecraft/entityCollisionData.js';
import { interpolateEntityStep,nextShulkerPeek,shulkerBounds,shulkerPhysicalPeek,snapShulkerPosition,boxCollisionShape } from '../src/physics/entityCollisionGeometry.js';
import { createEntityCollisionQuery } from '../src/physics/entityCollisionQuery.js';
import { createVoxelMovementResolver } from '../src/physics/voxelMovementResolver.js';
import { entityNetworkPacketInput } from '../src/adapters/minecraft/entityNetworkPacketInput.js';
import { EntityClientError } from '../src/contracts/entity-client.js';
import { javaInt32 } from '../src/contracts/java-numbers.js';
import { FakeClock } from './helpers/fakeClock.js';

const reference=JSON.parse(readFileSync(new URL('./fixtures/entity-collision-java-1.21.1.json',import.meta.url),'utf8'));
const uuid='01234567-89ab-4cde-8123-456789abcdef';
/** @param {number[]} numbers */
function point(numbers){return {x:numbers[0],y:numbers[1],z:numbers[2]};}
/** @param {number[]} b */
function box(b){return {minX:b[0],minY:b[1],minZ:b[2],maxX:b[3],maxY:b[4],maxZ:b[5]};}
/** @param {Partial<import('../src/contracts/entity-client.js').EntityClientOptions>} [options] */
function fixture(options={}){
  const clock=new FakeClock(),controller=new AbortController(),issued=new WeakSet();
  const binding={sessionRef:'client-world',epoch:1,configurationEpoch:1,dimensionEpoch:1,worldRevision:1};
  let valid=true,worldRevision=0,sequence=0;
  const store=createEntityClientStore({binding,types:minecraftEntityTypes,clock,isCurrent:()=>valid,validateRead:ctx=>issued.has(ctx),localEntityId:7,math:minecraftEntityMath,shulkerSupplier:minecraftShulkerSupplier,...options});
  const context={...binding,clock,signal:controller.signal,executionGeneration:1,contextRef:'client-read',operationRef:'read',parentContextRef:null,authorizationScope:{botRef:'bot',permissions:['read']},deadlineMonoMs:10000,operationDeadlineMonoMs:10000};issued.add(context);
  const client=store.clientPort;assert.ok(client);
  const world={readDimension:()=>({value:valid?/** @type {any} */({dimensionRef:'world'}):null,coverage:{binding,dimensionRef:'world'},stateRevision:worldRevision,reason:valid?null:/** @type {const} */('stale'),sampledMonoMs:0,epoch:1,dimensionEpoch:1})};
  const query=createEntityCollisionQuery({binding,world,entities:client,localEntityId:7,clock});
  /** @param {string} name @param {Record<string,unknown>} params */
  const send=(name,params)=>store.apply(entityNetworkPacketInput(name,params,++sequence));
  /** @param {number} id @param {string} [type] @param {{x:number,y:number,z:number}} [position] */
  const spawn=(id,type='boat',position={x:1.5,y:64,z:0.5})=>{
    const entry=Array.from({length:130},(_,id)=>minecraftEntityTypes.typeById(id)).find(row=>row.name==='minecraft:'+type);assert.ok(entry);
    send('spawn_entity',{entityId:id,objectUUID:uuid,type:entry.typeId,...position,yaw:0,pitch:0,headPitch:0,objectData:0,velocity:{x:0,y:0,z:0}});
  };
  /** @param {number} id */
  function row(id){const row=client?.snapshot().entities.find(row=>row.entityId===id);assert.ok(row);return row;}
  const bounds={minX:-2,minY:60,minZ:-2,maxX:5,maxY:70,maxZ:5};
  return {store,client,context,controller,clock,issued,world,query,send,spawn,row,bounds,
    invalidate:()=>{valid=false;},updateWorld:()=>{worldRevision++;}};
}
test('远端玩家的选取身体按三帧插值、姿态和缩放更新，并继续使用原有硬碰撞资格',()=>{
  const f=fixture(),id=91;f.spawn(id,'player',{x:0.5,y:0,z:0.5});
  const initial=f.row(id);assert.equal(initial.collisionEligible,false);assert.equal(initial.bounds?.minX,0.5-Math.fround(0.6)/2);assert.equal(initial.bounds?.maxY,Math.fround(1.8));
  f.send('entity_teleport',{entityId:id,x:3.5,y:0,z:0.5,yaw:0,pitch:0,onGround:true});
  assert.equal(f.row(id).position?.x,0.5);assert.equal(f.row(id).lerpSteps,3);
  for(const x of [1.5,2.5,3.5]){f.client.tick();assert.equal(f.row(id).position?.x,x);}
  f.send('entity_metadata',{entityId:id,metadata:[{key:6,type:'pose',value:5}]});assert.equal(f.row(id).bounds?.maxY,1.5);
  f.send('entity_update_attributes',{entityId:id,properties:[{key:'generic.scale',value:2,modifiers:[]}]});f.client.tick();assert.equal(f.row(id).bounds?.maxY,3);
  f.spawn(11,'boat');f.send('set_passengers',{entityId:11,passengers:[id]});assert.equal(f.row(id).bounds,null);f.store.dispose();
});

test('官方插值、signed byte开合、六向缩放身体及网格吸附逐项一致',()=>{
  assert.equal(javaInt32(-0.5),0);assert.equal(javaInt32(-0),0);
  assert.equal(boxCollisionShape({minX:-1e-8,minY:0,minZ:0,maxX:0.5,maxY:1,maxZ:1}).boxes[0].minX,0);
  assert.equal(minecraftSinTableSha256,'cdfaec6870788e193dff3f1ddfa3ca7d3f1a897042d78365a1fe3a433be3627d');
  assert.deepEqual(Object.fromEntries(minecraftShulkerSupplier.map(row=>['minecraft:'+row.key,row.base])),reference.supplier);
  for(const row of reference.interpolations){
    let p=point(row.input.start),r={yaw:Math.fround(row.input.yaw),pitch:Math.fround(row.input.pitch)};
    for(let i=0;i<row.ticks.length;i++){
      const value=interpolateEntityStep(p,r,point(row.input.target),{yaw:row.input.targetYaw,pitch:row.input.targetPitch},row.input.steps-i);
      assert.deepEqual(value.position,point(row.ticks[i].position),row.input.id);assert.deepEqual(value.rotation,{yaw:row.ticks[i].yaw,pitch:row.ticks[i].pitch},row.input.id);p=value.position;r=value.rotation;
    }
  }
  for(const row of reference.peeks){
    let current=Math.fround(row.input.start);
    for(const expected of row.ticks){const value=nextShulkerPeek(current,row.input.raw);assert.equal(value.current,expected.current,row.input.id);assert.equal(value.changed,expected.changed);assert.equal(shulkerPhysicalPeek(value.current,minecraftEntityMath),expected.physical);current=value.current;}
  }
  for(const row of reference.boxes){const bounds=shulkerBounds(point(row.input.position),row.input.scale,row.input.attachFace,Math.fround(row.input.peek),minecraftEntityMath,row.input.sleeping?Math.fround(0.2):Math.min(Math.fround(row.input.scale),3));
    assert.deepEqual(bounds,box(row.bounds),row.input.id);assert.deepEqual(boxCollisionShape(bounds),{coordinates:row.shape.coordinates,boxes:row.shape.boxes.map(box)},row.input.id);}
  for(const row of reference.mathValues){const input=typeof row.input==='string'?Number(row.input):row.input;assert.equal(minecraftEntityMath.sin(input),row.sin);assert.equal(minecraftEntityMath.cos(input),row.cos);}
  for(const [raw,expected] of Object.entries(reference.directionIds)){const f=fixture();f.spawn(88,'shulker');f.send('entity_metadata',{entityId:88,metadata:[{key:16,type:'direction',value:Number(raw)}]});assert.equal(f.row(88).attachFace,expected);}
  for(const row of reference.rawShapes)assert.deepEqual(boxCollisionShape(box(row.input)),{coordinates:row.shape.coordinates,boxes:row.shape.boxes.map(box)});
  for(const row of reference.snaps)assert.deepEqual(snapShulkerPosition(point(row.input)),point(row.position));
});
test('网络目标与当前船体分离，每次方向输入重新建立10帧插值',()=>{
  const f=fixture();f.spawn(55);
  f.send('entity_teleport',{entityId:55,x:11.5,y:64,z:0.5,yaw:127,pitch:0,onGround:false});
  assert.equal(f.store.snapshot().entities[0].targetPosition.x,11.5);assert.equal(f.row(55).position?.x,1.5);assert.equal(f.row(55).lerpSteps,10);
  f.client.tick();assert.equal(f.row(55).position?.x,2.5);assert.equal(f.row(55).lerpSteps,9);
  f.send('entity_look',{entityId:55,yaw:127,pitch:0,onGround:false});assert.equal(f.row(55).lerpSteps,10);
  f.client.tick();assert.equal(f.row(55).position?.x,3.4);assert.equal(f.row(55).lerpSteps,9);
  for(let i=0;i<9;i++)f.client.tick();assert.equal(f.row(55).position?.x,11.5);
});
test('开合、附着面、死亡和属性累计影响当前潜影贝身体',()=>{
  const f=fixture();f.spawn(88,'shulker');assert.equal(f.row(88).health,30);assert.equal(f.row(88).bounds?.maxY,65);
  f.send('entity_metadata',{entityId:88,metadata:[{key:17,type:'byte',value:100}]});assert.equal(f.row(88).peek,0);
  f.client.tick();assert.equal(f.row(88).peek,Math.fround(0.05));assert.ok(/** @type {number} */(f.row(88).bounds?.maxY)>65);
  const opened=f.row(88).bounds;
  f.send('entity_update_attributes',{entityId:88,properties:[{key:'generic.scale',value:4,modifiers:[]}]});
  assert.equal(f.row(88).scale,3);assert.deepEqual(f.row(88).bounds,opened);
  f.send('entity_update_attributes',{entityId:88,properties:[{key:'generic.max_health',value:12,modifiers:[]}]});assert.equal(f.row(88).scale,3);
  f.client.tick();assert.equal(f.row(88).bounds?.minX,0);
  f.send('entity_metadata',{entityId:88,metadata:[{key:16,type:'direction',value:5}]});assert.ok(/** @type {number} */(f.row(88).bounds?.minX)<0);
  f.send('entity_metadata',{entityId:88,metadata:[{key:9,type:'float',value:0}]});assert.equal(f.row(88).collisionEligible,false);assert.deepEqual(f.query.query(f.bounds,f.context).shapes,[]);
  f.send('entity_metadata',{entityId:88,metadata:[{key:9,type:'float',value:NaN}]});assert.equal(f.row(88).collisionEligible,true);
});
test('实体属性复用注册计算，supplier限定、逐项替换与分组运算保持来源',()=>{
  const attributes=createAttributeSet(minecraftShulkerSupplier);
  attributes.apply({sequence:1,properties:[{key:'generic.scale',value:2,modifiers:[{uuid:'test:base',amount:0.25,operation:0},{uuid:'test:add',amount:0.5,operation:1},{uuid:'test:total',amount:1,operation:2}]}]});
  assert.equal(attributes.read('generic.scale').value,6.75);
  attributes.apply({sequence:2,properties:[{key:'generic.max_health',value:12,modifiers:[]}]});assert.equal(attributes.read('generic.scale').value,6.75);
  const copy=attributes.fork();copy.apply({sequence:3,properties:[{key:'generic.scale',value:NaN,modifiers:[]}]});assert.equal(copy.read('generic.scale').value,0.0625);assert.equal(attributes.read('generic.scale').value,6.75);
  assert.throws(()=>attributes.read('player.block_interaction_range'));
});
test('骑乘按逐包顺序建立，缺失乘客不迟到挂接，重复和循环不改变有效关系',()=>{
  const f=fixture();f.spawn(55);f.spawn(66);f.spawn(77,'pig');
  f.send('set_passengers',{entityId:55,passengers:[77,77,66,999]});assert.deepEqual(f.row(55).passengers,[77,66]);assert.equal(f.row(66).rootVehicleId,55);
  f.spawn(999,'pig');assert.equal(f.row(999).vehicleId,null);
  f.send('set_passengers',{entityId:66,passengers:[55]});assert.deepEqual(f.row(66).passengers,[]);assert.equal(f.row(55).vehicleId,null);
  f.send('set_passengers',{entityId:55,passengers:[]});assert.equal(f.row(66).vehicleId,null);
  f.send('set_passengers',{entityId:55,passengers:[7]});assert.equal(f.row(55).locallyControlled,true);assert.equal(f.row(55).bodyReason,'localBodyUnavailable');assert.deepEqual(f.query.query(f.bounds,f.context).shapes,null);
  f.send('entity_destroy',{entityIds:[66]});assert.deepEqual(f.query.query(f.bounds,f.context).shapes,[]);
  f.send('set_passengers',{entityId:55,passengers:[]});assert.equal(f.query.query(f.bounds,f.context).shapes,null);
});
test('玩家作为载具建立同根排除，编号复用移除原乘客与属性',()=>{
  const f=fixture();f.spawn(55);f.spawn(88,'shulker');
  f.send('set_passengers',{entityId:7,passengers:[55]});assert.equal(f.row(55).rootVehicleId,7);
  const scan=f.query.query(f.bounds,f.context);assert.equal(scan.shapes?.length,1);
  f.send('set_passengers',{entityId:55,passengers:[88]});assert.equal(f.row(88).rootVehicleId,7);assert.deepEqual(f.query.query(f.bounds,f.context).shapes,[]);
  const incarnation=f.row(55).incarnation;f.spawn(55);assert.ok(f.row(55).incarnation>incarnation);assert.equal(f.row(88).vehicleId,null);assert.equal(f.row(55).vehicleId,null);
});
test('metadata与非生物属性错误不发布网络或客户端前缀',()=>{
  const f=fixture();f.spawn(88,'shulker');const before=f.client.snapshot(),network=f.store.snapshot();
  assert.throws(()=>f.send('entity_metadata',{entityId:88,metadata:[{key:17,type:'byte',value:100},{key:16,type:'byte',value:0}]}),EntityClientError);
  assert.deepEqual(f.client.snapshot(),before);assert.deepEqual(f.store.snapshot(),network);
  f.spawn(55);const selected=f.store.snapshot();assert.throws(()=>f.send('entity_update_attributes',{entityId:55,properties:[]}),EntityClientError);assert.deepEqual(f.store.snapshot(),selected);
});
test('硬碰撞筛选、deflate边界与真实Voxel位移匹配，移除释放阻挡',()=>{
  const f=fixture();f.spawn(55);f.spawn(88,'pig');f.spawn(99,'minecart');
  const body={minX:0,minY:64,minZ:0,maxX:0.6,maxY:65.8,maxZ:0.6},scan={...body,maxX:2};
  const shapes=f.query.query(scan,f.context).shapes;assert.equal(shapes?.length,1);
  const resolver=createVoxelMovementResolver();assert.ok(shapes);
  const result=resolver.resolve({bounds:body,movement:{x:1,y:0,z:0},shapes,stepShapes:[],stepHeight:0,onGround:false});assert.equal(result.movement?.x,1.5-0.6875-0.6);
  const touches=f.query.query({...scan,maxX:0.8125},f.context);assert.deepEqual(touches.shapes,[]);
  f.send('entity_destroy',{entityIds:[55]});assert.deepEqual(f.query.query(scan,f.context).shapes,[]);
});
test('世界、帧修订、签发、取消、期限与多Bot实例隔离',()=>{
  const a=fixture(),b=fixture();a.spawn(55);assert.equal(b.client.snapshot().entities.length,0);
  const read=a.query.query(a.bounds,a.context);assert.equal(read.isCurrent(),true);a.client.tick();assert.equal(read.isCurrent(),false);
  const next=a.query.query(a.bounds,a.context);a.updateWorld();assert.equal(next.isCurrent(),false);
  assert.equal(a.client.readSnapshot({...a.context}).reason,'stale');
  a.controller.abort();assert.equal(a.client.readSnapshot(a.context).reason,'stale');
  const expired=fixture();expired.clock.advanceTo(10000);assert.equal(expired.client.readSnapshot(expired.context).reason,'stale');
  const stale=fixture();stale.invalidate();assert.equal(stale.query.query(stale.bounds,stale.context).isCurrent(),false);
  assert.equal(a.store.dispose(),true);assert.equal(a.store.dispose(),false);assert.throws(()=>a.client.snapshot());assert.equal(b.client.snapshot().revision,0);
});

test('最后时钟回调改变客户端帧或世界修订时，碰撞资格不能返回有效',()=>{
  for(const kind of ['client','world']){
    const baseline=fixture();baseline.spawn(55);const known=baseline.query.query(baseline.bounds,baseline.context);let count=0;
    baseline.clock.nowMonoMs=()=>{count++;return 0;};assert.equal(known.isCurrent(),true);
    for(let target=1;target<=count;target++){
      const f=fixture();f.spawn(55);const result=f.query.query(f.bounds,f.context);let calls=0;
      f.clock.nowMonoMs=()=>{if(++calls===target){if(kind==='client')f.client.tick();else f.updateWorld();}return 0;};
      assert.equal(result.isCurrent(),false,kind+':'+target);
    }
  }
});
test('客户端有效属性跨旧包累计受预算约束，失败保持两种状态与修订',()=>{
  const f=fixture();for(const id of [81,82,83])f.spawn(id,'shulker');
  const keys=['generic.scale','generic.max_health','generic.armor'];
  const modifiers=Array.from({length:200},(_,index)=>({uuid:'test:'+index+'_'+('a'.repeat(2490)),amount:0,operation:0}));
  let rejected=false;
  for(const id of [81,82,83])for(const key of keys){
    const before=f.client.snapshot(),network=f.store.snapshot();
    try{f.send('entity_update_attributes',{entityId:id,properties:[{key,value:1,modifiers}]});}
    catch(error){assert.ok(error instanceof EntityClientError);assert.equal(error.code,'clientAttributeBudget');assert.deepEqual(f.client.snapshot(),before);assert.deepEqual(f.store.snapshot(),network);rejected=true;break;}
  }
  assert.equal(rejected,true);f.send('entity_destroy',{entityIds:[81,82,83]});assert.equal(f.client.snapshot().entities.length,0);
});
test('睡眠姿态更新实际宽度，后续姿态与缩放回调保持正确身体偏移',()=>{
  const f=fixture();f.spawn(88,'shulker');
  f.send('entity_metadata',{entityId:88,metadata:[{key:6,type:'pose',value:2}]});
  assert.equal(f.row(88).bounds?.minX,1.5-Math.fround(Math.fround(0.2)/2));
  f.send('entity_update_attributes',{entityId:88,properties:[{key:'generic.scale',value:2,modifiers:[]}]});f.client.tick();
  assert.equal(f.row(88).bounds?.minX,1.5-Math.fround(Math.fround(0.2)/2));assert.equal(f.row(88).bounds?.maxX,1.5-Math.fround(Math.fround(0.2)/2)+2);
  f.send('entity_metadata',{entityId:88,metadata:[{key:6,type:'pose',value:-1}]});assert.equal(f.row(88).bounds?.minX,0.5);
});

test('睡眠位置回调执行床位偏移和潜影贝吸附，骑乘未知不会由新位置伪造完整身体',()=>{
  const f=fixture();f.spawn(88,'shulker');f.client.tick();
  f.send('entity_metadata',{entityId:88,metadata:[{key:17,type:'byte',value:100},{key:14,type:'optional_block_pos',value:{x:-2,y:10,z:3}}]});
  assert.deepEqual(f.row(88).position,{x:-1.5,y:11,z:3.5});assert.equal(f.row(88).rawPeek,0);
  f.send('entity_metadata',{entityId:88,metadata:[{key:14,type:'optional_block_pos',value:null}]});assert.deepEqual(f.row(88).position,{x:-1.5,y:11,z:3.5});
  f.spawn(55);f.send('set_passengers',{entityId:55,passengers:[88]});f.client.tick();assert.equal(f.row(88).position,null);assert.equal(f.row(88).peek,null);
  f.send('set_passengers',{entityId:55,passengers:[]});
  f.send('entity_teleport',{entityId:88,x:4.5,y:64,z:0.5,yaw:0,pitch:0,onGround:false});
  assert.deepEqual(f.row(88).position,{x:4.5,y:64,z:0.5});assert.equal(f.row(88).bounds,null);assert.equal(f.row(88).rawPeek,null);assert.equal(f.query.query(f.bounds,f.context).shapes,null);
});
