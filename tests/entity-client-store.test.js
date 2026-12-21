import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createEntityClientStore } from '../src/physics/entityClientStore.js';
import { createAttributeSet } from '../src/world/playerAttributes.js';
import { entityTarget,entityVisibility } from '../src/world/entityVisibility.js';
import { createEntityPickTest, createEntitySightTest } from '../src/world/entityPickRay.js';
import { minecraftBlockRules } from '../src/adapters/minecraft/blockRulesData.js';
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

test('玩家缩放和三帧插值同时到达时保留两端占用，身体刷新后才收缩，乘车不沿用原位置',t=>{
  const f=fixture(),entityId=91;
  t.after(()=>f.store.dispose());
  f.spawn(entityId,'player',{x:1.5,y:64,z:0.5});
  const row=()=>f.row(entityId);
  /** @param {number} value */
  const scale=value=>f.send('entity_update_attributes',{entityId,properties:[{key:'generic.scale',value,modifiers:[]}]});
  const before=row(),half=Math.fround(0.6),height=2*Math.fround(1.8);
  scale(2);
  const pending=row();
  assert.equal(pending.bounds,before.bounds);
  assert.equal(pending.possiblePickBounds?.minX,1.5-half);
  assert.equal(pending.possiblePickBounds?.maxY,64+height);
  assert.ok(Object.isFrozen(pending.possiblePickBounds));
  f.send('entity_teleport',{entityId,x:4.5,y:67,z:-2.5,yaw:0,pitch:0,onGround:true});
  assert.deepEqual(row().possiblePickBounds,box([1.5-half,64,-2.5-half,4.5+half,67+height,0.5+half]));
  f.client.tick();
  assert.equal(row().bounds?.minX,2.5-half);
  scale(0.5);
  assert.deepEqual(row().possiblePickBounds,box([2.5-half,65,-2.5-half,4.5+half,67+height,-0.5+half]));
  f.client.tick();
  assert.equal(row().possiblePickBounds?.maxX,4.5+half/4);
  f.client.tick();
  assert.deepEqual(row().possiblePickBounds,row().bounds);
  assert.equal(pending.possiblePickBounds?.minX,1.5-half);
  assert.deepEqual(f.query.query(f.bounds,f.context).shapes,[]);
  f.spawn(11,'minecart');
  f.send('set_passengers',{entityId:11,passengers:[entityId]});
  assert.equal(row().possiblePickBounds,null);
  f.send('set_passengers',{entityId:11,passengers:[]});
  assert.equal(row().possiblePickBounds,null);
});

test('按玩家实际姿势计算待刷新范围，睡眠与死亡尺寸固定，退出姿态后采用有效缩放',t=>{
  for(const [pose,width,height] of [[0,1.2,3.6],[5,1.2,3],[3,1.2,1.2],[2,0.2,0.2],[7,0.2,0.2]]){
    const f=fixture(),entityId=68;
    t.after(()=>f.store.dispose());
    f.spawn(entityId,'player');
    f.send('entity_metadata',{entityId,metadata:[{key:6,type:'pose',value:pose}]});
    const old=f.row(entityId).bounds;
    f.send('entity_update_attributes',{entityId,properties:[{key:'generic.scale',value:2,modifiers:[]}]});
    const pending=f.row(entityId);
    assert.equal(pending.bounds,old);
    assert.equal(pending.possiblePickBounds?.minX,1.5-Math.fround(width)/2);
    assert.equal(pending.possiblePickBounds?.maxY,64+Math.fround(height));
    f.client.tick();
    assert.deepEqual(f.row(entityId).bounds,pending.possiblePickBounds);
    f.send('entity_metadata',{entityId,metadata:[{key:6,type:'pose',value:0}]});
    assert.equal(f.row(entityId).possiblePickBounds?.maxY,64+Math.fround(3.6));
  }
});

test('小型盔甲架待应用的缩放仍保留小型尺寸，标记不产生选取范围',t=>{
  const f=fixture(),entityId=61;
  t.after(()=>f.store.dispose());
  f.spawn(entityId,'armor_stand');
  const flags=/** @param {number} value */value=>f.send('entity_metadata',{entityId,metadata:[{key:15,type:'byte',value}]});
  const full=f.row(entityId).bounds;
  flags(1);
  const small=f.row(entityId).bounds;
  assert.notDeepEqual(small,full);
  f.send('entity_update_attributes',{entityId,properties:[{key:'generic.scale',value:2,modifiers:[]}]});
  assert.equal(f.row(entityId).bounds,small);assert.deepEqual(f.row(entityId).possiblePickBounds,full);
  f.client.tick();assert.deepEqual(f.row(entityId).bounds,full);
  flags(16);assert.equal(f.row(entityId).possiblePickBounds,null);
  assert.deepEqual(f.query.query(f.bounds,f.context).shapes,[]);
});

test('船和矿车的待插值区间只供占道判断，尚未驶入的格子不提前产生硬碰撞',t=>{
  for(const type of ['boat','chest_boat','minecart']){
    const f=fixture(),entityId=55;
    t.after(()=>f.store.dispose());
    f.spawn(entityId,type);
    const at=f.row(entityId).bounds;assert.ok(at);
    const target={...f.bounds,minX:6,maxX:7};
    f.send('entity_teleport',{entityId,x:6.5,y:64,z:0.5,yaw:0,pitch:0,onGround:false});
    const swept=f.row(entityId).possiblePickBounds;
    assert.equal(swept?.minX,at.minX);assert.equal(swept?.maxX,at.maxX+5);
    assert.deepEqual(f.query.query(target,f.context).shapes,[]);
    for(let remaining=f.row(entityId).lerpSteps;remaining>0;remaining--)f.client.tick();
    assert.deepEqual(f.row(entityId).possiblePickBounds,f.row(entityId).bounds);
    assert.equal(f.query.query(target,f.context).shapes?.length,type==='minecart'?0:1);
  }
});

test('潜影贝待刷新缩放和开合沿真实附着面展开，当前硬碰撞保留到物理刻',t=>{
  const f=fixture(),entityId=88;
  t.after(()=>f.store.dispose());
  f.spawn(entityId,'shulker');
  f.send('entity_metadata',{entityId,metadata:[{key:16,type:'direction',value:5},{key:17,type:'byte',value:100}]});
  const before=f.row(entityId).bounds;assert.ok(before);
  f.send('entity_update_attributes',{entityId,properties:[{key:'generic.scale',value:2,modifiers:[]}]});
  const region=f.row(entityId).possiblePickBounds;
  assert.ok(region&&region.minX<0.5&&region.maxX===2.5&&region.maxY===66);
  assert.equal(f.row(entityId).bounds,before);
  const outer={...f.bounds,minX:0.6,maxX:0.8};
  assert.deepEqual(f.query.query(outer,f.context).shapes,[]);
  f.client.tick();
  assert.deepEqual(f.row(entityId).bounds,region);
  assert.equal(f.query.query(outer,f.context).shapes?.length,1);
});

test('玩家的待刷新范围只阻止不确定的交互，视觉采用当前盒，精确命中、主体和旁观过滤各自生效',t=>{
  const f=fixture(),entityId=91;
  t.after(()=>f.store.dispose());
  f.spawn(entityId,'player',{x:1,y:64,z:2.5});
  const eye={x:0.5,y:65,z:0.5},point={...eye,z:4.5};
  const pick=(mode=0)=>createEntityPickTest(f.store.snapshot(),f.client.snapshot(),7,f.context,()=>mode)??assert.fail();
  const sight=()=>createEntitySightTest(f.store.snapshot(),f.client.snapshot(),7,f.context,()=>0)??assert.fail();
  assert.equal(pick()(eye,point),null);
  f.send('entity_update_attributes',{entityId,properties:[{key:'generic.scale',value:2,modifiers:[]}]});
  assert.equal(pick()(eye,point),'entityCoverageUnavailable');
  assert.equal(pick()({...eye,x:1},{...point,x:1}),'entityOccluded');
  assert.equal(pick()({...eye,x:0.25},{...point,x:0.25}),null);
  assert.equal(pick()(eye,point,entityId),null);
  assert.equal(pick(3)(eye,point),null);
  assert.equal(sight()(eye,point),null);
  assert.equal(sight().obstruction(box=>box.minX<eye.x&&box.maxX>eye.x),null);
  f.client.tick();
  assert.equal(pick()(eye,point),'entityOccluded');
  assert.equal(sight()(eye,point),'entityOccluded');
  f.send('entity_metadata',{entityId,metadata:[{key:0,type:'byte',value:32}]});
  f.send('entity_update_attributes',{entityId,properties:[{key:'generic.scale',value:1,modifiers:[]}]});
  assert.equal(pick()(eye,point),'entityOccluded');
  assert.equal(sight()(eye,point),null);
  f.client.tick();
  assert.equal(pick()(eye,point),null);
});

test('玩家横穿视线时只把实际身体判作遮挡，插值走过的范围不再阻止交互',t=>{
  const f=fixture(),entityId=90;
  t.after(()=>f.store.dispose());
  f.spawn(entityId,'player',{x:-0.5,y:64,z:2.5});
  const eye={x:0.5,y:65,z:0.5},point={...eye,z:4.5};
  f.send('entity_teleport',{entityId,x:2.5,y:64,z:2.5,yaw:0,pitch:0,onGround:true});
  for(const result of ['entityCoverageUnavailable','entityOccluded',null,null]){
    const client=f.client.snapshot(),network=f.store.snapshot();
    const pick=createEntityPickTest(network,client,7,f.context,()=>0);
    const sight=createEntitySightTest(network,client,7,f.context,()=>0);
    assert.ok(pick&&sight);
    assert.equal(pick(eye,point),result);
    assert.equal(sight(eye,point),result==='entityOccluded'?result:null);
    f.client.tick();
  }
});

test('潜影贝预测盒在归约时生成，读取快照不能重入步进并缓存旧版本',t=>{
  /** @type {()=>void} */let onSin=()=>{};
  const f=fixture({math:{sin(value){onSin();return minecraftEntityMath.sin(value);}}});
  t.after(()=>f.store.dispose());
  f.spawn(88,'shulker');
  f.send('entity_metadata',{entityId:88,metadata:[{key:17,type:'byte',value:100}]});
  onSin=()=>{onSin=()=>{};f.client.tick();};
  const snapshot=f.client.snapshot();
  assert.ok(f.client.isRevisionCurrent(snapshot.revision));
  assert.equal(f.client.snapshot(),snapshot);
  onSin=()=>{};
  f.client.tick();
  assert.notEqual(f.client.snapshot(),snapshot);
});

test('村民和流浪商人只提供选取范围，缩放跨帧保留较大尺寸，幼体和睡眠不产生硬碰撞',t=>{
  for(const type of ['villager','wandering_trader']){
    const f=fixture(),entityId=21;
    t.after(()=>{f.store.dispose();});
    f.spawn(entityId,type);
    const body=()=>f.row(entityId),half=Math.fround(0.6)/2,height=Math.fround(1.95);
    const adult=box([1.5-half,64,0.5-half,1.5+half,64+height,0.5+half]);
    assert.equal(body().bounds,null);assert.equal(body().collisionEligible,false);
    assert.deepEqual(body().possiblePickBounds,adult);
    if(type==='villager')f.send('entity_metadata',{entityId,metadata:[{key:16,type:'boolean',value:true}]});
    f.send('entity_update_attributes',{entityId,properties:[{key:'generic.scale',value:0.0625,modifiers:[]}]});
    assert.deepEqual(body().possiblePickBounds,adult);
    f.client.tick();
    f.send('entity_metadata',{entityId,metadata:[{key:6,type:'pose',value:2},
      {key:14,type:'optional_block_pos',value:{x:2,y:64,z:4}}]});
    const size=Math.fround(0.2);
    assert.deepEqual(body().possiblePickBounds,box([2.5-size/2,64.6875,4.5-size/2,2.5+size/2,64.6875+size,4.5+size/2]));
    f.send('entity_update_attributes',{entityId,properties:[{key:'generic.scale',value:2,modifiers:[]}]});
    assert.equal(body().possiblePickBounds?.minX,2.5-2*half);
    assert.equal(body().possiblePickBounds?.maxY,64.6875+2*height);
    assert.equal(body().bounds,null);
  }
});

test('普通生物给出保守选取范围和无遮挡脚位，不把范围当作精确身体或硬碰撞',t=>{
  const f=fixture(),id=81;
  t.after(()=>{f.store.dispose();});
  const air=minecraftBlockRules.stateByName?.('air'),stone=minecraftBlockRules.stateByName?.('stone');
  assert.ok(air&&stone);
  const eye=point([1.5,65.5,-3.5]);
  const species=[
    'cat','wolf','rabbit','goat','ocelot','fox','panda','armadillo','parrot','bee','turtle','frog','sniffer',
    'horse','donkey','mule','skeleton_horse','zombie_horse','llama','trader_llama','camel','strider',
    'axolotl','tadpole','cod','salmon','tropical_fish','pufferfish','dolphin','guardian','elder_guardian',
    'iron_golem','snow_golem','allay','evoker','vindicator','illusioner','pillager','ravager','witch','vex',
    'spider','cave_spider','silverfish','endermite','enderman','giant','piglin','piglin_brute','hoglin','zoglin',
    'blaze','breeze','ghast','wither','slime','magma_cube','phantom','warden'
  ];
  for(const speciesName of species){
    f.spawn(id,speciesName);
    const body=f.row(id),network=f.store.snapshot(),row=network.entities[0],at=body.position;
    assert.ok(at,speciesName);
    const half=row.type.width/2;
    assert.deepEqual(body.possiblePickBounds,box([at.x-half,at.y,at.z-half,at.x+half,at.y+row.type.height,at.z+half]),speciesName);
    assert.equal(body.bounds,null);assert.equal(body.collisionEligible,false);
    assert.deepEqual(f.query.query(f.bounds,f.context).shapes,[]);
    const target=entityTarget(row,body,null);assert.ok(target);
    assert.equal(target.exact,false);assert.equal(target.facts?.category,'mob');
    assert.equal(target.facts?.species,'minecraft:'+speciesName);
    const sight=createEntitySightTest(network,f.client.snapshot(),7,f.context,()=>null);assert.ok(sight);
    assert.equal(entityVisibility(eye,target,()=>({stateId:air.stateId,rule:air}),sight),null,speciesName);
    /** @type {import('../src/world/blockInteractionRay.js').ReadBlock} */
    const wall=p=>p.z===-3?{stateId:stone.stateId,rule:stone}:{stateId:air.stateId,rule:air};
    assert.equal(entityVisibility(eye,target,wall,sight),'not_visible',speciesName);
    assert.equal(entityVisibility(eye,target,()=>null,sight),'not_loaded',speciesName);
  }
});

test('猫、狼、兔和山羊在三帧插值和幼体缩放期间包住目标，不能穿过未确定的身体',t=>{
  const f=fixture(),entityId=81;
  t.after(()=>{f.store.dispose();});
  for(const [name,width,height] of /** @type {const} */([['cat',0.6,0.7],['wolf',0.6,0.85],['rabbit',0.4,0.5],['goat',0.9,1.3]])){
    f.spawn(entityId,name);
    f.send('entity_metadata',{entityId,metadata:[{key:16,type:'boolean',value:true}]});
    f.send('entity_update_attributes',{entityId,properties:[{key:'generic.scale',value:2,modifiers:[]}]});
    f.send('entity_teleport',{entityId,x:4.5,y:64,z:0.5,yaw:0,pitch:0,onGround:true});
    const half=Math.fround(width),high=64+Math.fround(height)*2;
    for(const [step,x] of [1.5,2.5,3.5,4.5].entries()){
      if(step)f.client.tick();
      const body=f.row(entityId);
      assert.equal(body.position?.x,x);assert.equal(body.lerpSteps,3-step);
      assert.deepEqual(body.possiblePickBounds,box([x-half,64,0.5-half,4.5+half,high,0.5+half]));
      const sight=createEntitySightTest(f.store.snapshot(),f.client.snapshot(),7,f.context,()=>null);assert.ok(sight);
      assert.equal(sight(point([4.5,64.1,-2]),point([4.5,64.1,2])),'entityCoverageUnavailable');
      assert.equal(sight(point([4.5,high+0.01,-2]),point([4.5,high+0.01,2])),null);
    }
    f.send('entity_update_attributes',{entityId,properties:[{key:'generic.scale',value:1,modifiers:[]}]});
    assert.equal(f.row(entityId).possiblePickBounds?.maxY,high);
    f.client.tick();
    assert.equal(f.row(entityId).possiblePickBounds?.maxY,64+Math.fround(height));
  }
});

test('史莱姆、岩浆怪与幻翼按大小和属性顺序缩放，三帧内只用包围盒排除遮挡',t=>{
  const f=fixture(),entityId=81;
  t.after(()=>f.store.dispose());
  for(const name of ['slime','magma_cube','phantom']){
    const phantom=name==='phantom',size=phantom?13:7;
    const width=phantom?3.4514999389648438:4.73199987411499,height=phantom?1.9175000190734863:4.73199987411499;
    f.spawn(entityId,name);
    f.send('entity_update_attributes',{entityId,properties:[{key:'generic.scale',value:1.3,modifiers:[]}]});
    f.send('entity_metadata',{entityId,metadata:[{key:16,type:'int',value:size}]});
    f.send('entity_teleport',{entityId,x:4.5,y:64,z:0.5,yaw:0,pitch:0,onGround:true});
    for(const [step,x] of [1.5,2.5,3.5,4.5].entries()){
      if(step)f.client.tick();
      const row=f.row(entityId);
      assert.equal(row.position?.x,x,name);assert.equal(row.lerpSteps,3-step);
      assert.equal(row.bounds,null);assert.equal(row.collisionEligible,false);
      assert.deepEqual(row.possiblePickBounds,box([x-width/2,64,0.5-width/2,4.5+width/2,64+height,0.5+width/2]),name);
      const sight=createEntitySightTest(f.store.snapshot(),f.client.snapshot(),7,f.context,()=>null);assert.ok(sight);
      assert.equal(sight(point([4.5,64+height-0.01,-4]),point([4.5,64+height-0.01,4])),'entityCoverageUnavailable');
      assert.equal(sight(point([4.5,64+height+0.01,-4]),point([4.5,64+height+0.01,4])),null);
    }
    f.send('entity_update_attributes',{entityId,properties:[{key:'generic.scale',value:1,modifiers:[]}]});
    assert.equal(f.row(entityId).possiblePickBounds?.maxY,64+height);
    f.client.tick();
    assert.equal(f.row(entityId).possiblePickBounds?.maxY,64+(phantom?1.475000023841858:3.6399998664855957));
    f.send('entity_metadata',{entityId,metadata:[{key:16,type:'int',value:phantom?64:127}]});
    assert.equal(f.row(entityId).possiblePickBounds?.maxY,64+(phantom?5.300000190734863:66.04000091552734));
    f.send('entity_metadata',{entityId,metadata:[{key:16,type:'int',value:phantom?0:1}]});
    assert.equal(f.row(entityId).possiblePickBounds?.maxY,64+Math.fround(phantom?0.5:0.52));
  }
});

test('动态尺寸字段越界或类型不符时既不报告物种也不排除遮挡，只有正确的字段能恢复',t=>{
  const f=fixture(),entityId=81;
  t.after(()=>f.store.dispose());
  for(const name of ['slime','magma_cube','phantom','polar_bear','warden']){
    f.spawn(entityId,name);
    const target=()=>entityTarget(f.store.snapshot().entities[0],f.row(entityId),null);
    const bear=name==='polar_bear',key=bear?17:16,type=bear?'boolean':'int';
    const invalid=name==='phantom'?[-1,65,1.5]:name==='warden'?[1.5]:bear?[1]:[0,128,1.5];
    for(const entry of [{key,type:'byte',value:1},...invalid.map(value=>({key,type,value}))]){
      f.send('entity_metadata',{entityId,metadata:[entry]});
      f.send('entity_metadata',{entityId,metadata:[{key:6,type:'pose',value:0}]});
      f.client.tick();
      assert.equal(f.row(entityId).possiblePickBounds,null,name);assert.equal(target()?.facts,null,name);
      const sight=createEntitySightTest(f.store.snapshot(),f.client.snapshot(),7,f.context,()=>null);assert.ok(sight);
      assert.equal(sight(point([20,64,-3]),point([20,64,3])),'entityCoverageUnavailable');
      f.send('entity_metadata',{entityId,metadata:[{key,type,value:bear?false:1}]});
      assert.equal(target()?.facts?.species,'minecraft:'+name);
    }
  }
});

test('动态尺寸回包夹在两次缩放之间仍保留刷新过的较大范围，换代不能继承旧尺寸',t=>{
  const f=fixture(),entityId=81;
  t.after(()=>f.store.dispose());
  /** @param {number} value */
  const scale=value=>f.send('entity_update_attributes',{entityId,properties:[{key:'generic.scale',value,modifiers:[]}]});
  for(const name of ['slime','magma_cube','phantom']){
    const tall=name==='phantom'?1.475000023841858:3.6399998664855957;
    f.spawn(entityId,name);scale(3);
    f.send('entity_metadata',{entityId,metadata:[{key:16,type:'int',value:name==='phantom'?13:7}]});
    scale(1);
    assert.equal(f.row(entityId).possiblePickBounds?.maxY,64+Math.fround(tall*3));
    f.client.tick();assert.equal(f.row(entityId).possiblePickBounds?.maxY,64+tall);
    f.spawn(entityId,name);
    assert.equal(f.row(entityId).possiblePickBounds?.maxY,64+Math.fround(name==='phantom'?0.5:0.52));
  }
  f.spawn(entityId,'polar_bear');
  f.send('entity_metadata',{entityId,metadata:[{key:16,type:'int',value:1}]});
  f.send('entity_metadata',{entityId,metadata:[{key:17,type:'boolean',value:true}]});
  assert.equal(f.row(entityId).possiblePickBounds,null);
  f.send('entity_metadata',{entityId,metadata:[{key:16,type:'boolean',value:false}]});
  assert.equal(f.row(entityId).possiblePickBounds?.maxY,64+Math.fround(2.8));
});

test('北极熊起立和回落保留两倍身高，监守者怒气不改变外形，特殊姿态与骑乘不确认身份',t=>{
  const f=fixture(),entityId=81;
  t.after(()=>f.store.dispose());
  const target=()=>entityTarget(f.store.snapshot().entities.find(row=>row.entityId===entityId)??assert.fail(),f.row(entityId),null);
  f.spawn(entityId,'polar_bear');
  const width=Math.fround(1.4);
  for(const value of [false,true,false]){
    f.send('entity_metadata',{entityId,metadata:[{key:16,type:'boolean',value:true},{key:17,type:'boolean',value}]});
    f.client.tick();
    assert.deepEqual(f.row(entityId).possiblePickBounds,box([1.5-width/2,64,0.5-width/2,1.5+width/2,64+width*2,0.5+width/2]));
    assert.equal(target()?.facts?.species,'minecraft:polar_bear');
    const sight=createEntitySightTest(f.store.snapshot(),f.client.snapshot(),7,f.context,()=>null);assert.ok(sight);
    assert.equal(sight(point([1.5,66,-2]),point([1.5,66,2])),'entityCoverageUnavailable');
  }
  f.spawn(entityId,'warden');
  f.send('entity_metadata',{entityId,metadata:[{key:16,type:'int',value:150}]});
  assert.equal(f.row(entityId).possiblePickBounds?.maxY,64+Math.fround(2.9));
  for(const pose of [13,14]){
    f.send('entity_metadata',{entityId,metadata:[{key:6,type:'pose',value:pose}]});
    assert.equal(target()?.facts,null);assert.ok(f.row(entityId).possiblePickBounds);
  }
  f.spawn(82,'boat');
  for(const name of ['slime','magma_cube','phantom','polar_bear','warden']){
    f.spawn(entityId,name);
    f.send('entity_metadata',{entityId,metadata:[{key:6,type:'pose',value:2}]});
    assert.equal(target()?.facts,null);
    f.send('entity_metadata',{entityId,metadata:[{key:6,type:'pose',value:0}]});
    assert.equal(target()?.facts?.species,'minecraft:'+name);
    f.send('set_passengers',{entityId:82,passengers:[entityId]});
    assert.equal(target()?.facts,null);assert.equal(f.row(entityId).possiblePickBounds,null);
    f.send('set_passengers',{entityId:82,passengers:[]});
    assert.equal(target()?.facts,null);
  }
});

test('独立客户端运动、多部件和未还原的骑乘或特殊姿态不能提供可见实体事实',t=>{
  const f=fixture(),entityId=81;
  t.after(()=>{f.store.dispose();});
  const target=()=>entityTarget(f.store.snapshot().entities[0],f.row(entityId),null);
  for(const name of ['bat','squid','glow_squid','ender_dragon']){
    f.spawn(entityId,name);
    assert.equal(f.row(entityId).possiblePickBounds,null,name);
    assert.equal(target()?.facts,null,name);
  }
  f.send('spawn_entity',{entityId,objectUUID:uuid,type:minecraftEntityTypes.typeCount,x:1.5,y:64,z:0.5,
    yaw:0,pitch:0,headPitch:0,objectData:0,velocity:{x:0,y:0,z:0}});
  assert.equal(f.row(entityId).type,'minecraft:pig');
  assert.equal(f.row(entityId).possiblePickBounds,null);assert.equal(target()?.facts,null);
  f.spawn(entityId,'pig');assert.equal(target()?.facts?.species,'minecraft:pig');
  for(const [name,pose] of /** @type {const} */([['goat',6],['camel',10]])){
    f.spawn(entityId,name);
    f.send('entity_metadata',{entityId,metadata:[{key:6,type:'pose',value:pose}]});
    assert.ok(f.row(entityId).possiblePickBounds);assert.equal(target()?.facts,null);
    f.send('entity_metadata',{entityId,metadata:[{key:6,type:'pose',value:0}]});
    assert.equal(target()?.facts?.species,'minecraft:'+name);
  }
  f.spawn(entityId,'horse');
  f.send('set_passengers',{entityId,passengers:[7]});
  assert.equal(f.row(entityId).possiblePickBounds,null);assert.equal(target()?.facts,null);
  f.send('set_passengers',{entityId,passengers:[]});
  assert.equal(target()?.facts,null);
  f.spawn(entityId,'horse');assert.equal(target()?.facts?.species,'minecraft:horse');
});

test('普通马按原实例累计移速与缩放，只有成年、健康且已驯服装鞍的标准站姿具备精确命中盒',()=>{
  const f=fixture(),entityId=72;
  f.spawn(entityId,'horse');
  const body=()=>f.row(entityId);
  const target=()=>entityTarget(f.store.snapshot().entities.find(row=>row.entityId===entityId)??assert.fail(),body(),null);
  /** @param {number} key @param {string} type @param {unknown} value */
  const metadata=(key,type,value)=>f.send('entity_metadata',{entityId,metadata:[{key,type,value}]});
  assert.equal(body().horse?.speed,null);
  assert.equal(body().horse?.jumpStrength,null);
  assert.equal(body().horse?.eligible,false);
  assert.equal(target()?.exact,false);
  metadata(9,'float',20);metadata(17,'byte',6);
  const horse=body().horse;assert.ok(horse?.eligible);
  assert.equal(horse.width,1.396484375);assert.equal(horse.height,Math.fround(1.6));
  assert.equal(horse.gravity,0.08);assert.equal(horse.stepHeight,1);
  assert.equal(target()?.exact,true);
  assert.equal(target()?.facts?.category,'mob');
  assert.equal(target()?.box?.maxY,64+Math.fround(1.6));
  f.send('entity_update_attributes',{entityId,properties:[{key:'generic.movement_speed',value:0.2,
    modifiers:[{uuid:'test:bonus',amount:0.25,operation:2}]},{key:'generic.jump_strength',value:0.75,modifiers:[]}]});
  assert.equal(body().horse?.speed,0.25);
  assert.equal(body().horse?.jumpStrength,0.75);
  f.send('entity_update_attributes',{entityId,properties:[{key:'generic.gravity',value:0.12,modifiers:[]},
    {key:'generic.scale',value:2,modifiers:[]}]});
  assert.equal(body().horse?.speed,0.25);assert.equal(body().horse?.jumpStrength,0.75);assert.equal(body().horse?.gravity,0.12);
  assert.equal(body().horse?.scale,null);assert.equal(target()?.exact,false);
  f.client.tick();assert.equal(body().horse?.scale,2);assert.equal(body().horse?.eligible,false);
  f.send('entity_update_attributes',{entityId,properties:[{key:'generic.scale',value:1,modifiers:[]}]});
  assert.equal(body().horse?.scale,null);f.client.tick();
  assert.equal(target()?.exact,true);
  f.send('entity_teleport',{entityId,x:3.5,y:64,z:0.5,yaw:0,pitch:0,onGround:true});
  assert.equal(target()?.exact,false);
  for(let i=0;i<3;i++)f.client.tick();
  assert.equal(target()?.exact,true);
  for(const [key,type,value,restore] of /** @type {const} */([
    [0,'byte',32,0],[6,'pose',5,0],[9,'float',0,20],[16,'boolean',true,false],
    [17,'byte',2,6],[17,'byte',4,6],[17,'byte',22,6],[17,'byte',38,6]
  ])){
    metadata(key,type,value);
    assert.equal(body().horse?.eligible,false);
    assert.ok(!target()?.exact);
    metadata(key,type,restore);
    assert.equal(target()?.exact,true);
  }
  metadata(17,'int',6);assert.equal(body().horse?.eligible,false);
  metadata(17,'byte',14);assert.equal(body().horse?.eligible,true);
  metadata(16,'int',0);assert.equal(body().horse?.adult,false);
  f.spawn(entityId,'horse');
  assert.equal(body().horse?.speed,null);assert.equal(body().horse?.jumpStrength,null);assert.equal(body().horse?.tamed,false);
});

test('乘马后保留有效属性，卸鞍、隐形、乘客换代或重新上马都不能恢复旧驾驶凭据',()=>{
  const f=fixture(),entityId=73;
  f.spawn(entityId,'horse');
  /** @param {number[]} passengers */
  const seat=passengers=>f.send('set_passengers',{entityId,passengers});
  /** @param {number} key @param {number} value */
  const flags=(key,value)=>f.send('entity_metadata',{entityId,metadata:[{key,type:'byte',value}]});
  const control=f.client.horseControl;
  f.send('entity_metadata',{entityId,metadata:[{key:9,type:'float',value:10},{key:17,type:'byte',value:6}]});
  f.send('entity_update_attributes',{entityId,properties:[{key:'generic.movement_speed',value:0.25,modifiers:[]}]});
  seat([7]);
  const first=control(),ride=f.client.passenger().ride;assert.ok(first&&ride);
  assert.equal(first.sequence,ride.sequence);assert.equal(first.afterDeparture,undefined);
  assert.equal(f.client.boatControl(),null);
  assert.equal(f.row(entityId).locallyControlled,true);
  assert.equal(f.row(entityId).bounds,null);assert.equal(f.row(entityId).position,null);
  assert.equal(f.row(entityId).horse?.eligible,true);assert.equal(f.row(entityId).horse?.speed,0.25);
  f.client.tick();seat([7]);assert.equal(control(),first);
  for(const [lose,restore] of [
    [()=>flags(17,2),()=>flags(17,6)],
    [()=>seat([7,777]),()=>seat([7])],[()=>seat([777,7]),()=>seat([7])]
  ]){
    const old=control();assert.ok(old);
    lose();assert.equal(control(),null);assert.equal(f.client.passenger().ride,ride);
    restore();assert.ok(control());assert.notEqual(control(),old);
    assert.equal(control()?.afterDeparture,undefined);
  }
  const standingControl=control();assert.ok(standingControl);
  flags(17,38);
  assert.equal(f.row(entityId).horse?.rideEligible,true);assert.equal(f.row(entityId).horse?.eligible,false);
  assert.equal(control(),standingControl);
  flags(17,6);assert.equal(control(),standingControl);
  const old=control();
  f.send('entity_update_attributes',{entityId,properties:[{key:'generic.movement_speed',value:0.28,modifiers:[]}]});
  assert.notEqual(control(),old);assert.equal(f.row(entityId).horse?.speed,0.28);
  const previous=control();
  seat([]);assert.equal(control(),null);
  const departure=f.client.passenger().sequence;
  seat([7]);assert.ok(control());assert.notEqual(control(),previous);
  assert.equal(control()?.afterDeparture,departure);
  assert.equal(control()?.sequence,f.client.passenger().ride?.sequence);
  f.spawn(entityId,'horse');assert.equal(control(),null);
  seat([7]);assert.equal(control(),null);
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
test('下车证据绑定本人、原载具和原次乘坐，移除或复用编号不能代替乘客列表',()=>{
  const f=fixture();f.spawn(55);f.spawn(66);f.spawn(77,'pig');
  const read=f.client.passenger;
  assert.deepEqual(read(),{ride:null,departed:null,sequence:0});
  f.send('set_passengers',{entityId:55,passengers:[7]});
  const first=read().ride;assert.ok(first);assert.equal(first.incarnation,f.row(55).incarnation);
  f.send('set_passengers',{entityId:55,passengers:[77,7]});
  f.send('set_passengers',{entityId:66,passengers:[]});
  assert.equal(read().ride,first);
  f.send('set_passengers',{entityId:55,passengers:[77]});
  assert.equal(read().departed,first);assert.equal(read().ride,null);assert.ok(read().sequence>first.sequence);
  const departure=read().sequence;
  f.send('set_passengers',{entityId:55,passengers:[7]});
  const second=read().ride;assert.ok(second);assert.notEqual(second,first);assert.equal(read().departed,null);
  assert.equal(second.afterDeparture,departure);
  f.send('set_passengers',{entityId:66,passengers:[7]});
  assert.equal(read().ride?.entityId,66);assert.equal(read().departed,null);
  assert.equal(read().ride?.afterDeparture,read().sequence);
  f.send('entity_destroy',{entityIds:[66]});
  assert.equal(read().ride,null);assert.equal(read().departed,null);
  f.send('set_passengers',{entityId:55,passengers:[7]});f.spawn(55);
  assert.equal(read().ride,null);assert.equal(read().departed,null);
  f.store.dispose();assert.throws(read);
});

test('单人驾驶凭据与乘坐凭据分离，同船换座、多人、未知乘客和重复编号都不能复活旧驾驶',()=>{
  const f=fixture();f.spawn(55);f.spawn(66);f.spawn(77,'pig');
  const read=f.client.boatControl;
  /** @param {number[]} passengers */
  const list=passengers=>f.send('set_passengers',{entityId:55,passengers});
  assert.equal(read(),null);
  list([7]);
  const ride=f.client.passenger().ride,first=read();
  assert.ok(ride&&first&&Object.isFrozen(first));
  assert.deepEqual(first,ride);
  assert.equal(f.row(55).position,null);
  f.client.tick();list([7]);f.send('set_passengers',{entityId:66,passengers:[]});
  assert.equal(read(),first);
  let previous=first;
  for(const roster of [[77,7],[7,77],[99,7],[7,99],[7,7]]){
    list(roster);
    assert.equal(read(),null);
    assert.equal(f.client.passenger().ride,ride);
    f.client.tick();assert.equal(read(),null);
    list([7]);
    const next=read();
    assert.ok(next&&Object.isFrozen(next));
    assert.notEqual(next,previous);assert.ok(next.sequence>previous.sequence);
    assert.equal(next.entityId,ride.entityId);assert.equal(next.incarnation,ride.incarnation);
    assert.equal(f.client.passenger().ride,ride);
    assert.equal(f.row(55).position,null);
    previous=next;
  }
  f.send('set_passengers',{entityId:66,passengers:[55]});
  assert.equal(read(),null);
  f.send('set_passengers',{entityId:66,passengers:[]});
  assert.equal(read(),null);
  list([7]);
  const independent=read();assert.ok(independent&&independent!==previous);
  f.spawn(55);assert.equal(read(),null);
  list([7]);const replaced=read();assert.ok(replaced&&replaced.incarnation!==independent.incarnation);
  f.send('entity_destroy',{entityIds:[55]});assert.equal(read(),null);
  f.store.dispose();assert.throws(read);
});

test('运输船只认独占座位，额外乘客使旧资格失效，换成矿车或生物也不给驾驶权限',()=>{
  const f=fixture();
  f.spawn(55,'chest_boat');f.send('set_passengers',{entityId:55,passengers:[7]});
  const first=f.client.boatControl();assert.ok(first);
  assert.equal(first.entityId,55);
  assert.equal(f.client.passenger().ride?.incarnation,first.incarnation);
  f.send('set_passengers',{entityId:55,passengers:[7,999]});
  assert.equal(f.client.boatControl(),null);
  f.send('set_passengers',{entityId:55,passengers:[7]});
  const later=f.client.boatControl();assert.ok(later&&later!==first);
  assert.equal(f.client.snapshot().vehicleUpdates?.control,later);
  for(const type of ['chest_minecart','minecart','pig']){
    f.spawn(55,type);f.send('set_passengers',{entityId:55,passengers:[7]});
    assert.equal(f.client.passenger().ride?.entityId,55);
    assert.equal(f.client.boatControl(),null);
  }
  f.store.dispose();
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
test('下船后恢复已同步的碰撞查询，乘客的独立身体也要等脱离后的绝对位置收敛',()=>{
  const f=fixture();f.spawn(55);f.spawn(66,'pig');
  f.send('set_passengers',{entityId:55,passengers:[7,66]});
  f.send('set_passengers',{entityId:55,passengers:[]});
  const move=(/** @type {number} */ entityId)=>f.send('entity_teleport',{entityId,x:2.5,y:64,z:1.5,yaw:0,pitch:0,onGround:true});
  move(55);move(66);
  f.client.tick();f.client.tick();assert.equal(f.row(66).position,null);
  f.client.tick();assert.equal(f.row(66).position?.x,2.5);
  for(let i=0;i<6;i++)f.client.tick();
  assert.equal(f.query.query(f.bounds,f.context).shapes,null);
  f.client.tick();assert.equal(f.query.query(f.bounds,f.context).shapes?.length,1);
  assert.equal(f.row(55).bounds?.maxX,2.5+Math.fround(1.375)/2);
  f.store.dispose();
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
  assert.equal(f.client.snapshot(),before);assert.equal(f.store.snapshot(),network);
  f.spawn(55);const selected=f.store.snapshot();assert.throws(()=>f.send('entity_update_attributes',{entityId:55,properties:[]}),EntityClientError);assert.deepEqual(f.store.snapshot(),selected);
});
test('客户端和网络分别按修订复用冻结快照，插值帧只替换客户端，空命中的新包同时更新两端',t=>{
  const f=fixture();t.after(()=>{f.store.dispose();});
  f.spawn(55);f.spawn(77,'pig');
  f.send('set_passengers',{entityId:55,passengers:[77]});
  f.send('entity_teleport',{entityId:55,x:11.5,y:64,z:0.5,yaw:64,pitch:0,onGround:false});
  const client=f.client.snapshot(),network=f.store.snapshot(),read=f.client.readSnapshot(f.context);
  const boat=client.entities[0];
  assert.equal(f.client.snapshot(),client);assert.equal(read.value,client);
  assert.ok(Object.isFrozen(client)&&Object.isFrozen(client.entities)&&Object.isFrozen(boat));
  assert.ok(Object.isFrozen(boat.passengers)&&Object.isFrozen(boat.position)&&Object.isFrozen(boat.bounds));
  assert.equal(boat.position?.x,1.5);assert.deepEqual(boat.passengers,[77]);
  f.clock.advanceTo(15);
  const repeated=f.client.readSnapshot(f.context);
  assert.equal(repeated.value,client);assert.notEqual(repeated,read);
  assert.equal(repeated.sampledMonoMs,15);assert.equal(read.sampledMonoMs,0);
  f.client.tick();
  const stepped=f.client.snapshot();
  assert.notEqual(stepped,client);assert.equal(stepped.ticks,client.ticks+1);
  assert.equal(stepped.lastSequence,client.lastSequence);assert.equal(stepped.entities[0].position?.x,2.5);
  assert.equal(f.client.readSnapshot(f.context).value,stepped);
  assert.equal(f.store.snapshot(),network);
  f.send('entity_velocity',{entityId:999,velocity:{x:0,y:0,z:0}});
  const updated=f.client.snapshot();
  assert.notEqual(updated,stepped);assert.equal(updated.lastSequence,stepped.lastSequence+1);
  assert.equal(updated.ticks,stepped.ticks);assert.notEqual(f.store.snapshot(),network);
  f.send('set_passengers',{entityId:55,passengers:[]});
  assert.deepEqual(f.row(55).passengers,[]);
  assert.deepEqual(boat.passengers,[77]);assert.equal(boat.position?.x,1.5);
});
test('复用客户端快照时归约仍不能重入，末次资格检查中的步进、关闭和超时不得发布旧观测',()=>{
  let checking=false;
  const f=fixture({isCurrent:()=>{
    if(checking){
      checking=false;
      assert.throws(()=>f.client.snapshot(),e=>e instanceof EntityClientError&&e.code==='concurrentClientRead');
      assert.throws(()=>f.client.tick(),e=>e instanceof EntityClientError&&e.code==='concurrentClientUpdate');
    }
    return true;
  }});
  f.spawn(55);
  const prior=f.client.snapshot();
  checking=true;f.client.tick();
  assert.equal(checking,false);assert.notEqual(f.client.snapshot(),prior);
  f.store.dispose();
  for(const phase of ['tick','dispose','deadline']){
    let checks=0;
    const g=fixture({validateRead:()=>{
      if(++checks===4){
        if(phase==='tick')g.client.tick();
        if(phase==='dispose')g.store.dispose();
        if(phase==='deadline')g.clock.advanceTo(g.context.deadlineMonoMs);
      }
      return true;
    }});
    g.spawn(55);
    const first=g.client.snapshot();
    assert.equal(g.client.readSnapshot(g.context).reason,'stale',phase);
    if(phase==='tick'){
      const current=g.client.readSnapshot(g.context);
      assert.notEqual(current.value,first);assert.equal(current.value?.ticks,first.ticks+1);
    }
    if(phase==='dispose')assert.throws(()=>g.client.snapshot(),EntityClientError);
    g.store.dispose();
  }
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
