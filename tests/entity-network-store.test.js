import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { minecraftEntityTypes } from '../src/adapters/minecraft/entityTypeData.js';
import { entityNetworkPacketInput } from '../src/adapters/minecraft/entityNetworkPacketInput.js';
import { createEntityNetworkStore } from '../src/world/entityNetworkStore.js';
import { decodeEntityDelta,encodeEntityCoordinate } from '../src/world/entityDeltaCodec.js';
import { EntityNetworkError } from '../src/contracts/entity-network.js';
import { FakeClock } from './helpers/fakeClock.js';
const reference=JSON.parse(readFileSync(new URL('./fixtures/entity-deltas-java-1.21.1.json',import.meta.url),'utf8'));
const uuid='01234567-89AB-4CDE-8123-456789ABCDEF';
/** @param {number} [entityId] @param {number} [sequence] */
function spawn(entityId=55,sequence=1){return entityNetworkPacketInput('spawn_entity',{entityId,objectUUID:uuid,type:10,x:0.1,y:64.123,z:-0.1,yaw:-128,pitch:64,headPitch:127,objectData:0,velocity:{x:8000,y:-8000,z:1}},sequence);}
/** @param {Partial<import('../src/contracts/entity-network.js').EntityNetworkOptions>} [options] */
function fixture(options={}){
  const clock=new FakeClock(),controller=new AbortController(),issued=new WeakSet();let valid=true;
  const binding={sessionRef:'entity-world',epoch:1,configurationEpoch:1,dimensionEpoch:1,worldRevision:1};
  const store=createEntityNetworkStore({binding,types:minecraftEntityTypes,clock,isCurrent:()=>valid,validateRead:ctx=>issued.has(ctx),...options});
  const context={...binding,executionGeneration:1,contextRef:'ctx',operationRef:'op',parentContextRef:null,authorizationScope:{botRef:'bot',permissions:['read']},
    clock,signal:controller.signal,deadlineMonoMs:1000,operationDeadlineMonoMs:1000};issued.add(context);
  return {store,clock,controller,context,issued,invalidate:()=>{valid=false;}};
}
test('130类原生类型冻结，8组官方VecDeltaCodec保留零轴、近半值及signed64溢出',()=>{
  assert.equal(minecraftEntityTypes.typeCount,130);assert.equal(minecraftEntityTypes.defaultTypeId,77);
  for(const typeId of [-1,130,2147483647]){const f=fixture();f.store.apply({...spawn(),typeId});const row=f.store.snapshot().entities[0];assert.equal(row.type.name,'minecraft:pig');assert.equal(row.wireTypeId,typeId);}
  for(let id=0;id<130;id++){const row=minecraftEntityTypes.typeById(id);assert.equal(row.typeId,id);assert.ok(Object.isFrozen(row));assert.equal(row.width,Math.fround(row.width));}
  assert.equal(reference.length,8);
  for(const row of reference){const [x,y,z]=row.input.base,[dx,dy,dz]=row.input.delta;
    assert.deepEqual([x,y,z].map(value=>encodeEntityCoordinate(value).toString()),row.encodedBase,row.id);
    const value=decodeEntityDelta({x,y,z},{x:dx,y:dy,z:dz});assert.deepEqual([value.x,value.y,value.z],row.target,row.id);
  }
  assert.throws(()=>decodeEntityDelta({x:0,y:0,z:0},{x:32768,y:0,z:0}),EntityNetworkError);
});
test('实体生成、signed byte视角、网络速度、相对移动和传送维护独立基线',()=>{
  const f=fixture();assert.equal(f.store.apply(spawn()).changed,true);
  let entity=f.store.snapshot().entities[0];assert.equal(entity.uuid,uuid.toLowerCase());assert.equal(entity.type.name,'minecraft:boat');
  assert.deepEqual(entity.rotation,{yaw:-180,pitch:90,headYaw:178.59375});assert.deepEqual(entity.velocity,{x:1,y:-1,z:0.000125});assert.equal(entity.onGround,null);
  f.store.apply(entityNetworkPacketInput('entity_move_look',{entityId:55,dX:1,dY:-1,dZ:0,yaw:127,pitch:-64,onGround:true},2));
  entity=f.store.snapshot().entities[0];assert.deepEqual(entity.targetPosition,{x:0.100341796875,y:64.122802734375,z:-0.1});assert.deepEqual(entity.deltaBase,entity.targetPosition);
  f.store.apply(entityNetworkPacketInput('entity_look',{entityId:55,yaw:0,pitch:0,onGround:false},3));
  assert.deepEqual(f.store.snapshot().entities[0].deltaBase,entity.deltaBase);
  f.store.apply(entityNetworkPacketInput('entity_teleport',{entityId:55,x:9.123456,y:65.123456,z:-5.123456,yaw:64,pitch:0,onGround:false},4));
  f.store.apply(entityNetworkPacketInput('entity_head_rotation',{entityId:55,headYaw:-128},5));
  f.store.apply(entityNetworkPacketInput('entity_velocity',{entityId:55,velocity:{x:-32768,y:32767,z:0}},6));
  entity=f.store.snapshot().entities[0];assert.equal(entity.rotation?.headYaw,-180);assert.deepEqual(entity.deltaBase,{x:9.123456,y:65.123456,z:-5.123456});
  assert.deepEqual(entity.velocity,{x:-4.096,y:4.095875,z:0});assert.equal(entity.incarnation,1);
  assert.throws(()=>f.store.apply(spawn(55,6)),EntityNetworkError);
});
test('原始元数据和属性保真复制，重复条目按线序保留最后值，失败不发布前缀',()=>{
  const f=fixture();f.store.apply({...spawn(),typeId:128});
  const data={type:'compound',value:{text:{type:'string',value:'实体\0😀'},large:{type:'longArray',value:[9223372036854775807n]}}};
  const packet={entityId:55,metadata:[{key:0,type:'byte',value:1},{key:19,type:'compound_tag',value:data},{key:0,type:'byte',value:-1}]};
  f.store.apply(entityNetworkPacketInput('entity_metadata',packet,2));data.value.text.value='changed';
  const entries=f.store.snapshot().entities[0].metadata;assert.equal(entries.find(e=>e.key===0)?.value,-1);assert.equal(entries.find(e=>e.key===0)?.entryOrdinal,2);
  assert.equal(/** @type {any} */(entries.find(e=>e.key===19)?.value).value.text.value,'实体\0😀');
  const properties=[{key:'generic.scale',value:2,modifiers:[]}];f.store.apply(entityNetworkPacketInput('entity_update_attributes',{entityId:55,properties},3));properties[0].value=9;
  assert.equal(/** @type {any} */(f.store.snapshot().entities[0].attributeInput)[0].value,2);
  const before=f.store.snapshot(),bad={};Object.defineProperty(bad,'x',{get(){assert.fail('getter invoked');},enumerable:true});
  assert.throws(()=>f.store.apply({kind:'metadata',sequence:4,entityId:55,metadata:[{key:0,type:'byte',value:2},{key:19,type:'compound_tag',value:bad}]}),EntityNetworkError);
  assert.equal(f.store.snapshot(),before);
  const cycle=/** @type {any} */({});cycle.self=cycle;assert.throws(()=>f.store.apply({kind:'attributes',sequence:4,entityId:55,properties:cycle}),EntityNetworkError);
});
test('同修订复用冻结的网络快照，重新采样时间和资格，未跟踪实体的有效包也更新线序',t=>{
  const f=fixture();t.after(()=>{f.store.dispose();});
  const empty=f.store.snapshot();
  assert.equal(f.store.snapshot(),empty);
  f.store.apply(spawn());
  const first=f.store.snapshot(),read=f.store.readSnapshot(f.context);
  assert.notEqual(first,empty);assert.equal(read.value,first);
  assert.ok(Object.isFrozen(first)&&Object.isFrozen(first.entities)&&Object.isFrozen(first.entities[0]));
  f.clock.advanceTo(12);
  const next=f.store.readSnapshot(f.context);
  assert.notEqual(next,read);assert.equal(next.value,first);
  assert.equal(next.sampledMonoMs,12);assert.equal(read.sampledMonoMs,0);
  f.issued.delete(f.context);assert.equal(f.store.readSnapshot(f.context).value,null);
  f.issued.add(f.context);assert.equal(f.store.readSnapshot(f.context).value,first);
  assert.throws(()=>f.store.apply(spawn(55,1)),EntityNetworkError);
  assert.equal(f.store.snapshot(),first);
  const receipt=f.store.apply(entityNetworkPacketInput('entity_velocity',{entityId:999,velocity:{x:0,y:0,z:0}},2));
  assert.equal(receipt.changed,false);
  const second=f.store.snapshot();
  assert.notEqual(second,first);assert.equal(second.revision,first.revision+1);
  assert.equal(second.lastSequence,2);assert.equal(first.lastSequence,1);
  assert.deepEqual(second.entities,first.entities);
  f.store.apply({kind:'remove',sequence:3,entityIds:[55]});
  assert.equal(second.entities.length,1);assert.equal(f.store.snapshot().entities.length,0);
  f.invalidate();
  assert.throws(()=>f.store.snapshot(),EntityNetworkError);
  assert.equal(f.store.readSnapshot(f.context).value,null);
});

test('网络快照命中时仍复核世界，末次校验中的新修订不能被旧快照覆盖',()=>{
  let checks=0,armed=false;
  const f=fixture({isCurrent:()=>{
    if(armed&&++checks===2){armed=false;f.store.apply(spawn(66,2));}
    return true;
  }});
  f.store.apply(spawn());
  const first=f.store.snapshot();
  armed=true;
  f.store.snapshot();
  assert.equal(checks,2);
  const next=f.store.snapshot();
  assert.notEqual(next,first);assert.equal(next.entities.length,2);
  assert.equal(f.store.readSnapshot(f.context).value,next);
  assert.equal(f.store.dispose(),true);
  assert.throws(()=>f.store.snapshot(),EntityNetworkError);
  assert.equal(f.store.readSnapshot(f.context).value,null);
});
test('乘客原始输入、经验球、未跟踪更新和编号复用保持来源差异',()=>{
  const f=fixture();f.store.apply(spawn());
  f.store.apply(entityNetworkPacketInput('set_passengers',{entityId:55,passengers:[7,9]},2));
  assert.deepEqual(f.store.snapshot().entities[0].passengerInput,[7,9]);
  const missing=f.store.apply(entityNetworkPacketInput('entity_velocity',{entityId:999,velocity:{x:1,y:2,z:3}},3));assert.equal(missing.changed,false);assert.equal(missing.missingCount,1);
  const removed=f.store.apply(entityNetworkPacketInput('entity_destroy',{entityIds:[55,999,55]},4));assert.equal(removed.missingCount,1);assert.equal(f.store.snapshot().entities.length,0);
  f.store.apply(entityNetworkPacketInput('spawn_entity_experience_orb',{entityId:55,x:1,y:2,z:3,count:-1},5));
  const entity=f.store.snapshot().entities[0];assert.equal(entity.incarnation,2);assert.equal(entity.uuid,null);assert.equal(entity.type.name,'minecraft:experience_orb');
  assert.equal(entity.experience,-1);assert.equal(entity.velocity,null);assert.equal(entity.rotation,null);assert.equal(entity.passengerInput,null);assert.deepEqual(entity.metadata,[]);
});
test('实体数量与全实例持有量有界，容量失败保持来源并在移除后释放',()=>{
  const f=fixture({maxEntities:1,maxMetadataTextBytes:160});f.store.apply(spawn());
  const before=f.store.snapshot();assert.throws(()=>f.store.apply(spawn(56,2)),EntityNetworkError);assert.deepEqual(f.store.snapshot(),before);
  f.store.apply({kind:'attributes',sequence:2,entityId:55,properties:'a'.repeat(90)});
  const held=f.store.snapshot();assert.throws(()=>f.store.apply({kind:'metadata',sequence:3,entityId:55,metadata:[{key:0,type:'string',value:'b'.repeat(90)}]}),EntityNetworkError);
  assert.deepEqual(f.store.snapshot(),held);
  f.store.apply({kind:'remove',sequence:3,entityIds:[55]});f.store.apply(spawn(56,4));
  f.store.apply({kind:'attributes',sequence:5,entityId:56,properties:'c'.repeat(90)});
  assert.equal(f.store.snapshot().entities.length,1);
});
test('读取核验签发、取消、期限和实例范围，资格回调使数据改变时丢弃混合快照',()=>{
  const f=fixture();f.store.apply(spawn());const read=f.store.readSnapshot(f.context);assert.equal(read.value?.entities.length,1);assert.ok(Object.isFrozen(read.value?.entities[0].targetPosition));
  assert.equal(f.store.readSnapshot({...f.context}).reason,'stale');f.clock.advanceTo(1000);assert.equal(f.store.readSnapshot(f.context).reason,'stale');
  const cancelled=fixture();cancelled.controller.abort();assert.equal(cancelled.store.readSnapshot(cancelled.context).reason,'stale');
  const changed=fixture();changed.invalidate();assert.equal(changed.store.readSnapshot(changed.context).reason,'stale');assert.throws(()=>changed.store.apply(spawn()),EntityNetworkError);
  let checks=0;
  const late=fixture({validateRead:()=>{if(++checks===2)late.store.apply(spawn(66,2));return true;}});late.store.apply(spawn());
  const prior=late.store.snapshot();
  assert.equal(late.store.readSnapshot(late.context).reason,'stale');
  const latest=late.store.readSnapshot(late.context);
  assert.notEqual(latest.value,prior);assert.equal(latest.value?.lastSequence,2);
  assert.equal(f.store.dispose(),true);assert.equal(f.store.dispose(),false);assert.equal(f.store.readSnapshot(f.context).reason,'stale');
});
test('两Bot独立持有网络镜像，Proxy、访问器和输入版本错误拒绝执行',()=>{
  const a=fixture(),b=fixture();a.store.apply(spawn());assert.equal(b.store.snapshot().entities.length,0);
  const raw=spawn();Object.defineProperty(raw,'kind',{get(){assert.fail('kind getter invoked');}});assert.throws(()=>a.store.apply(raw),EntityNetworkError);
  assert.throws(()=>a.store.apply(new Proxy(spawn(),{get(){assert.fail('proxy invoked');}})),EntityNetworkError);
  assert.throws(()=>entityNetworkPacketInput('unknown',{},1),EntityNetworkError);
  assert.throws(()=>minecraftEntityTypes.typeById(130),EntityNetworkError);
});

test('单包复制工作跨重复metadata条目累计，耗尽时不提交最后值或线序',()=>{
  const f=fixture();f.store.apply(spawn());const before=f.store.snapshot(),entry={key:0,type:'byte',value:1};
  assert.throws(()=>f.store.apply({kind:'metadata',sequence:2,entityId:55,metadata:Array(220000).fill(entry)}),value=>value instanceof EntityNetworkError&&value.code==='entityInputBudget');
  assert.deepEqual(f.store.snapshot(),before);
  f.store.apply({kind:'metadata',sequence:2,entityId:55,metadata:[entry]});assert.equal(f.store.snapshot().entities[0].metadata[0].value,1);
});
test('经验球未收到的旋转轴保持未知，头部输入不制造yaw或pitch来源',()=>{
  const f=fixture();f.store.apply(entityNetworkPacketInput('spawn_entity_experience_orb',{entityId:55,x:1,y:2,z:3,count:1},1));
  f.store.apply(entityNetworkPacketInput('entity_head_rotation',{entityId:55,headYaw:64},2));
  assert.deepEqual(f.store.snapshot().entities[0].rotation,{yaw:null,pitch:null,headYaw:90});
});
