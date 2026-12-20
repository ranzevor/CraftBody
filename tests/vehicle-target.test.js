import assert from 'node:assert/strict';
import test from 'node:test';
import { EventEmitter } from 'node:events';
import { setImmediate as turn } from 'node:timers/promises';
import { minecraftBlockRules as blocks } from '../src/adapters/minecraft/blockRulesData.js';
import { minecraftEntityMath as trig,minecraftShulkerSupplier } from '../src/adapters/minecraft/entityCollisionData.js';
import { entityNetworkPacketInput } from '../src/adapters/minecraft/entityNetworkPacketInput.js';
import { minecraftEntityTypes as types } from '../src/adapters/minecraft/entityTypeData.js';
import { createOrderedPacketSender } from '../src/adapters/minecraft/orderedPacketSender.js';
import { createPacketBoundary } from '../src/adapters/minecraft/packetBoundary.js';
import { minecraftProtocolData } from '../src/adapters/minecraft/protocolData.js';
import { defaultPlayerStack } from '../src/bootstrap/defaultItemStack.js';
import { createMeleeControl } from '../src/bootstrap/meleeControl.js';
import { meleeRequest, matchesMelee } from '../src/contracts/combat.js';
import { createEntityCareControl } from '../src/bootstrap/entityCareControl.js';
import { createInventoryActionTransport } from '../src/bootstrap/inventoryActionTransport.js';
import { pickVehicle,vehicleStance,pickEntity,entityStance } from '../src/bootstrap/vehicleTarget.js';
import { entityRequest, matchesEntity } from '../src/contracts/entity-care.js';
import { validEntity } from '../src/contracts/entity-observation.js';
import { playerWindowLayout } from '../src/inventory/windowLayout.js';
import { createPlayerInventory } from '../src/inventory/playerInventory.js';
import { entityTarget } from '../src/world/entityVisibility.js';
import { createEntityClientStore } from '../src/physics/entityClientStore.js';
import { FakeClock } from './helpers/fakeClock.js';

/** @typedef {import('../src/contracts/kernel.js').Position} Point */
/** @typedef {import('../src/contracts/mount.js').MountTarget} Target */
/** @typedef {Parameters<typeof pickVehicle>[0]} Domain */
const forward={yaw:0,pitch:0},location={x:0.5,y:0,z:2.5};
/** @param {import('node:test').TestContext} t @param {string} [name] @param {Point} [position] @param {number} [direction] */
function fixture(t,name='boat',position=location,direction=0){
  const clock=new FakeClock(),abort=new AbortController();
  const binding={sessionRef:'vehicle',epoch:1,configurationEpoch:1,dimensionEpoch:1,worldRevision:1};
  const context={...binding,executionGeneration:1,contextRef:'mount',operationRef:'mount',parentContextRef:null,
    authorizationScope:{botRef:'rider',permissions:['interact']},clock,signal:abort.signal,deadlineMonoMs:1000,operationDeadlineMonoMs:1000};
  const network=createEntityClientStore({binding,localEntityId:7,types,math:trig,shulkerSupplier:minecraftShulkerSupplier,
    clock,isCurrent:()=>true,validateRead:ctx=>ctx===context});
  const client=network.clientPort;assert.ok(client);
  t.after(()=>{network.dispose();});
  const state={sequence:0,range:3,eye:{x:0.5,y:1.62,z:0.5},read:()=>{},missing:false};
  /** @param {string} packet @param {Record<string,unknown>} params */
  const send=(packet,params)=>network.apply(entityNetworkPacketInput(packet,params,++state.sequence));
  /** @param {number} id @param {string} species @param {Point} [p] @param {number} [objectData] @returns {Target} */
  function spawn(id,species,p=location,objectData=0){
    const entry=Array.from({length:types.typeCount},(_,i)=>types.typeById(i)).find(e=>e.name==='minecraft:'+species);
    assert.ok(entry);
    send('spawn_entity',{entityId:id,objectUUID:'01234567-89ab-4cde-8123-456789abcdef',type:entry.typeId,
      ...p,yaw:0,pitch:0,headPitch:0,objectData,velocity:{x:0,y:0,z:0}});
    const row=network.snapshot().entities.find(e=>e.entityId===id);assert.ok(row);
    return {id,species:row.type.name,entityRef:'ride-'+id,incarnation:row.incarnation};
  }
  const target=spawn(10,name,position,direction);
  /** @type {Map<string,string>} */const cells=new Map();
  const scope={sessionRef:binding.sessionRef,epoch:1,configurationEpoch:1,dimensionEpoch:1,entityRevision:1};
  const view={...forward,x:0.5,y:0,z:0.5};
  const domain=/** @type {Domain} */(/** @type {unknown} */({
    playerPort:{snapshot:()=>({scope,identity:{entityId:7},coverage:{player:true},position:{replyCompleted:true,revision:1,position:view},
      abilities:{gamemode:0},deathObserved:false,metadataFlags:{shared:{crouching:false},living:{usingItemRequested:false}},
      body:{eyePosition:state.eye,revision:1},attributes:{attributes:[{key:'player.entity_interaction_range',value:state.range},
        {key:'generic.attack_speed',value:4,modifiers:[],source:{kind:'server'}}]}})},
    worldPort:{receiveSequence:()=>state.sequence,readBorder:()=>({stateRevision:1,value:{bounds:{minX:-50,minZ:-50,maxX:50,maxZ:50}}}),
      readBlock(/** @type {Point} */ p){
        state.read();
        const rule=blocks.stateByName?.(cells.get(p.x+','+p.y+','+p.z)??'air');assert.ok(rule);
        return {stateRevision:1,reason:null,epoch:1,dimensionEpoch:1,value:state.missing?null:{position:p,rule,stateId:rule.stateId}};
      }},
    entityPort:{readSnapshot:network.readSnapshot,readClientSnapshot:client.readSnapshot,readPlayerMode:()=>0,riding:()=>false}
  }));
  /** @param {{yaw:number,pitch:number}} [view] */
  const pick=view=>pickVehicle(domain,target,context,trig,view);
  const stance=()=>vehicleStance(domain,target,context,trig,0.2);
  /** @param {{yaw:number,pitch:number}} [view] */
  const interact=view=>pickEntity(domain,target,context,trig,view);
  const approach=()=>entityStance(domain,target,context,trig,0.2);
  function vehicle(){const row=client?.snapshot().entities.find(e=>e.entityId===10);assert.ok(row);return row;}
  return {pick,stance,interact,approach,state,network,client,clock,abort,send,spawn,vehicle,cells,scope,view,domain,target,context};
}

test('普通船与轨道上的普通矿车都须按实际视角首命中，错误角度不会自动改瞄',t=>{
  for(const type of ['boat','minecart']){
    const f=fixture(t,type);
    if(type==='minecart')f.cells.set('0,0,2','rail');
    const aim=f.pick();assert.ok(aim.ok,JSON.stringify(aim));
    assert.deepEqual(aim.position,location);assert.equal(aim.range,3);
    assert.deepEqual(f.pick(aim),aim);
    assert.equal(f.pick({yaw:180,pitch:0}).ok,false);
    f.cells.set('0,0,1','stone');f.cells.set('0,1,1','stone');
    const wall=f.pick(aim);assert.ok(!wall.ok);assert.equal(wall.reason,'occluded');
    assert.equal(f.pick().ok,false);
  }
});

test('矿车采用独立选取尺寸和五步插值，载客后仍非玩家硬碰撞或本地驾驶船体',t=>{
  const f=fixture(t,'minecart');
  const initial=f.vehicle(),box=initial.bounds;assert.ok(box);
  assert.equal(box.maxX-box.minX,Math.fround(0.98));assert.equal(box.maxY-box.minY,Math.fround(0.7));
  assert.equal(initial.collisionEligible,false);
  f.send('entity_teleport',{entityId:10,x:5.5,y:0,z:2.5,yaw:0,pitch:0,onGround:false});
  assert.equal(f.vehicle().lerpSteps,5);assert.equal(f.vehicle().position?.x,0.5);
  f.client.tick();assert.equal(f.vehicle().position?.x,1.5);
  for(let i=0;i<4;i++)f.client.tick();
  assert.equal(f.vehicle().position?.x,5.5);
  f.send('set_passengers',{entityId:10,passengers:[7]});
  const ride=f.client.passenger().ride;
  assert.equal(ride?.entityId,10);assert.equal(ride?.incarnation,initial.incarnation);
  assert.equal(f.vehicle().locallyControlled,false);assert.ok(f.vehicle().bounds);
  f.send('set_passengers',{entityId:10,passengers:[]});
  assert.equal(f.client.passenger().departed,ride);
});

test('距离使用眼位到实际盒面，候选眼位留出停稳空间，不能代替当前位置复核',t=>{
  const distant={...location,z:4.5},f=fixture(t,'boat',distant);
  const result=f.pick();assert.ok(!result.ok);assert.equal(result.reason,'outOfReach');
  assert.deepEqual(result.position,distant);assert.equal(result.range,3);
  const test=f.stance();assert.ok(test);
  assert.ok(test({x:0.5,y:1.62,z:2.5}));assert.ok(!test({x:0.5,y:0.3,z:1}));
  assert.equal(f.pick().ok,false);
  f.state.eye={x:0.5,y:0.3,z:1};assert.equal(f.pick(forward).ok,true);
  f.state.range=2.8125;assert.equal(f.pick(forward).ok,false);
  f.state.range=2.82;assert.equal(f.pick(forward).ok,true);
  f.spawn(10,'boat',distant);assert.ok(!test({x:0.5,y:1.62,z:2.5}));
  const old=f.pick();assert.ok(!old.ok);assert.equal(old.reason,'changed');
});

test('普通船两座，运输船和矿车一座，占满或自身搭载于其他实体时不再选取',t=>{
  for(const type of ['boat','chest_boat','minecart']){
    const f=fixture(t,type);
    f.spawn(11,'item');f.spawn(12,'item');
    f.send('set_passengers',{entityId:10,passengers:[11]});
    assert.equal(f.pick().ok,type==='boat');
    if(type==='boat')f.send('set_passengers',{entityId:10,passengers:[11,12]});
    const full=f.pick();assert.ok(!full.ok);assert.equal(full.reason,'occupied');
    f.send('set_passengers',{entityId:10,passengers:[]});
    assert.ok(f.pick().ok);
    f.spawn(13,'boat',{x:5,y:0,z:2});f.send('set_passengers',{entityId:13,passengers:[10]});
    assert.ok(!f.pick().ok);
  }
  for(const type of ['chest_minecart','furnace_minecart']){
    const result=fixture(t,type).pick();assert.ok(!result.ok);assert.equal(result.reason,'unsupported');
  }
});

test('运输船单席只在船顶露出水面时交互，水位未知、插值中浸水、另一乘客未加载都拒绝',t=>{
  for(const above of [true,false]){
    const f=fixture(t,'chest_boat',{...location,y:above?0.4:0});
    assert.ok(f.pick().ok);
    f.cells.set('0,0,2','water');assert.equal(f.pick().ok,false);
    const water=blocks.stateByName?.('water');assert.ok(water);
    let current=true;
    Object.assign(f.domain.worldPort,{readFluid:(/** @type {Point} */ p)=>({
      status:'calculated',binding:{...f.scope,worldRevision:1},stateRevision:1,isCurrent:()=>current,
      cell:{position:p,stateId:water.stateId,rule:{fluid:{kind:'water',ownHeight:Math.fround(8/9),falling:false}},height:Math.fround(8/9)}
    })});
    assert.equal(f.pick().ok,above);
    current=false;assert.equal(f.pick().ok,false);current=true;
    f.send('entity_teleport',{entityId:10,...location,y:above?0:0.4,yaw:0,pitch:0,onGround:false});
    assert.equal(f.pick().ok,false);
    f.cells.clear();
    f.send('set_passengers',{entityId:10,passengers:[999]});assert.equal(f.pick().ok,false);
  }
});

test('运输船在同一格内移动也要用同一个视角命中插值船体和网络实位',t=>{
  const f=fixture(t,'chest_boat',{...location,z:2.1});
  const view={yaw:0,pitch:50};
  assert.ok(f.pick(view).ok);
  f.send('entity_teleport',{entityId:10,...location,z:2.9,yaw:0,pitch:0,onGround:true});
  assert.equal(f.vehicle().position?.z,2.1);
  assert.equal(f.pick(view).ok,false);
  const both=f.pick();assert.ok(both.ok);
  assert.ok(f.pick(both).ok);
});

test('眼位进入车体后，另一个同距的隐形可选车体也不能被忽略',t=>{
  const f=fixture(t,'minecart');
  f.state.eye={...location,y:0.3};
  assert.ok(f.pick(forward).ok);
  f.spawn(11,'minecart');
  f.send('entity_metadata',{entityId:11,metadata:[{key:0,type:'byte',value:32}]});
  const blocked=f.pick(forward);
  assert.ok(!blocked.ok);assert.equal(blocked.reason,'occluded');
  f.send('entity_destroy',{entityIds:[11]});assert.ok(f.pick(forward).ok);
});

test('眼位正贴两辆矿车前表面时向内仍同距，背向另一辆车时只命中目标',t=>{
  const f=fixture(t,'minecart'),body=f.vehicle().bounds;
  assert.ok(body);f.state.eye={...location,y:0.3,z:body.minZ};
  assert.ok(f.pick(forward).ok);
  f.spawn(11,'minecart');
  f.send('entity_metadata',{entityId:11,metadata:[{key:0,type:'byte',value:32}]});
  const blocked=f.pick(forward);
  assert.ok(!blocked.ok);assert.equal(blocked.reason,'occluded');
  f.send('entity_destroy',{entityIds:[11]});
  f.spawn(12,'minecart',{...location,z:location.z-(body.maxZ-body.minZ)});
  assert.ok(f.pick(forward).ok);
});

test('下船后只在新的绝对位置收敛后恢复同一船体，不复用接管前位置',t=>{
  const f=fixture(t),entityId=10;
  const teleport=()=>f.send('entity_teleport',{entityId,x:1,y:0,z:2.5,yaw:0,pitch:0,onGround:false});
  f.send('set_passengers',{entityId,passengers:[7]});
  teleport();f.send('set_passengers',{entityId,passengers:[]});
  f.send('entity_look',{entityId,yaw:1,pitch:0,onGround:true});
  for(let i=0;i<12;i++)f.client.tick();
  assert.equal(f.vehicle().bounds,null);assert.equal(f.pick().ok,false);
  teleport();
  for(let i=0;i<9;i++)f.client.tick();
  assert.equal(f.vehicle().bounds,null);
  f.client.tick();assert.equal(f.vehicle().bodyReason,null);assert.equal(f.vehicle().position?.x,1);
  assert.equal(f.pick().ok,true);
  f.send('set_passengers',{entityId,passengers:[7]});f.send('set_passengers',{entityId,passengers:[]});
  teleport();f.client.tick();f.send('set_passengers',{entityId,passengers:[7]});
  for(let i=0;i<12;i++)f.client.tick();
  assert.equal(f.vehicle().bounds,null);
});

test('遮挡实体包括隐形的可选车体；同距方块及同距其他车体不能算唯一首命中',t=>{
  const f=fixture(t);
  const aim=f.pick();assert.ok(aim.ok);
  f.spawn(12,'minecart',{x:0.5,y:0.8,z:1.4});
  f.send('entity_metadata',{entityId:12,metadata:[{key:0,type:'byte',value:32}]});
  const blocked=f.pick(aim);assert.ok(!blocked.ok);assert.equal(blocked.reason,'occluded');
  const edge=fixture(t,'boat',{...location,z:2.6875});edge.state.eye.y=0.3;
  assert.ok(edge.pick(forward).ok);
  edge.cells.set('0,0,2','stone');assert.equal(edge.pick(forward).ok,false);
  edge.cells.clear();edge.spawn(13,'boat',{...location,z:2.6875});
  assert.equal(edge.pick(forward).ok,false);
});

test('缺少路线格、角色已取消、截止或选取期间目标变化均不给交互凭据',t=>{
  const missing=fixture(t);missing.state.missing=true;assert.ok(!missing.pick().ok);
  const cancelled=fixture(t);cancelled.abort.abort();assert.ok(!cancelled.pick().ok);
  const expired=fixture(t);expired.clock.advanceTo(1000);assert.ok(!expired.pick().ok);
  const stale=fixture(t);stale.state.read=()=>{stale.state.sequence++;};
  const result=stale.pick();assert.ok(!result.ok);assert.equal(result.reason,'changed');
});

test('生活交互只对指定物种按实际视角重放选取，载具和其他物种不能混用',t=>{
  for(const species of ['sheep','cow','pig','wolf','cat','parrot','villager','wandering_trader']){
    const f=fixture(t,species);
    const aim=f.interact();assert.ok(aim.ok,species);
    assert.deepEqual(f.interact(aim),aim);
    assert.equal(f.interact({yaw:180,pitch:0}).ok,false);
    assert.equal(f.pick().ok,false);assert.equal(f.stance(),null);
    assert.equal(f.vehicle().bounds,null);assert.equal(f.vehicle().collisionEligible,false);
    f.cells.set('0,0,1','stone');f.cells.set('0,1,1','stone');
    assert.equal(f.interact().ok,false);assert.equal(f.interact(aim).ok,false);
  }
  for(const species of ['boat','minecart','chicken','mooshroom','armor_stand']){
    const f=fixture(t,species);
    assert.deepEqual(f.interact(),{ok:false,reason:'unsupported'});assert.equal(f.approach(),null);
  }
});

test('生活交互不借用成年或缩放前的保守身体，失效姿态和死亡不可选',t=>{
  const f=fixture(t,'cow');f.state.eye.y=1.1;
  assert.ok(f.interact(forward).ok);
  f.send('entity_metadata',{entityId:10,metadata:[{key:16,type:'boolean',value:true}]});
  assert.ok(f.interact().ok);assert.equal(f.interact(forward).ok,false);
  f.send('entity_update_attributes',{entityId:10,properties:[{key:'generic.scale',value:2,modifiers:[]}]});
  assert.equal(f.interact().ok,false);
  f.client.tick();assert.equal(f.interact(forward).ok,true);
  f.send('entity_metadata',{entityId:10,metadata:[{key:6,type:'pose',value:2}]});
  assert.equal(f.interact().ok,false);
  f.send('entity_metadata',{entityId:10,metadata:[{key:6,type:'pose',value:0},{key:9,type:'float',value:0}]});
  assert.equal(f.interact().ok,false);
});

test('生活交互拒绝载客、骑乘、隐形与同号替换，超距只能另选站位',t=>{
  const f=fixture(t,'pig');f.spawn(11,'item');
  f.send('set_passengers',{entityId:10,passengers:[11]});
  assert.equal(f.interact().ok,false);assert.equal(f.approach(),null);
  f.send('set_passengers',{entityId:10,passengers:[]});
  assert.equal(f.interact().ok,true);
  f.spawn(12,'boat',{x:4,y:0,z:1});
  f.send('set_passengers',{entityId:12,passengers:[7]});
  assert.equal(f.interact().ok,false);
  f.send('set_passengers',{entityId:12,passengers:[10]});
  assert.equal(f.interact().ok,false);
  const g=fixture(t,'cow',{...location,z:5.5}),far=g.interact();
  assert.ok(!far.ok);assert.equal(far.reason,'outOfReach');
  const accepts=g.approach();assert.ok(accepts);
  const near={...g.state.eye,z:2.5};
  assert.ok(accepts(near));assert.ok(!accepts(g.state.eye));
  g.client.tick();assert.ok(!accepts(near));
  g.state.eye=near;assert.ok(g.interact().ok);
  g.send('entity_metadata',{entityId:10,metadata:[{key:0,type:'byte',value:32}]});
  assert.deepEqual(g.interact(),{ok:false,reason:'occluded'});
  g.spawn(10,'cow');assert.deepEqual(g.interact(),{ok:false,reason:'changed'});
});

test('亲本只转头时选取盒保持有效，真实脚位移动后等待插值完成',t=>{
  for(const type of ['cow','sheep']){
    const f=fixture(t,type);
    assert.ok(f.interact().ok);
    f.send('entity_look',{entityId:10,yaw:0,pitch:-6,onGround:true});
    assert.equal(f.vehicle().lerpSteps,3);assert.ok(f.interact().ok);
    f.send('rel_entity_move',{entityId:10,dX:256,dY:0,dZ:0,onGround:true});
    assert.equal(f.interact().ok,false);
    f.client.tick();assert.equal(f.interact().ok,false);
    f.client.tick();f.client.tick();assert.ok(f.interact().ok);
  }
});

test('幼体的身体只有成年一半，未核实的幼体或仍在插值的脚位不能用于交互',t=>{
  for(const species of ['sheep','cow','pig','wolf','cat','villager','parrot','wandering_trader']){
    const f=fixture(t,species),row=f.network.snapshot().entities[0];
    f.state.eye.y=row.type.height*0.75;
    assert.ok(f.interact(forward).ok);
    f.send('entity_metadata',{entityId:10,metadata:[{key:16,type:'boolean',value:true}]});
    assert.equal(f.interact(forward).ok,false);
    f.state.eye.y=row.type.height*0.25;
    assert.equal(f.interact(forward).ok,species!=='parrot'&&species!=='wandering_trader');
  }
  const f=fixture(t,'sheep');
  f.send('entity_teleport',{entityId:10,x:0.5,y:0,z:2,yaw:0,pitch:0,onGround:true});
  for(let i=0;i<3;i++){assert.equal(f.interact().ok,false);f.client.tick();}
  assert.ok(f.interact().ok);
});

test('展示框六向锚点生成精确薄盒，观察为装饰且可选取，不产生玩家硬碰撞',t=>{
  const centers=[[0.5,1.96875,2.5],[0.5,1.03125,2.5],[0.5,1.5,2.96875],
    [0.5,1.5,2.03125],[0.96875,1.5,2.5],[0.03125,1.5,2.5]];
  for(const species of ['item_frame','glow_item_frame'])for(const [face,[x,y,z]] of centers.entries()){
    const f=fixture(t,species,{x:0,y:1,z:2},face),body=f.vehicle(),box=body.bounds;assert.ok(box);
    assert.equal(body.collisionEligible,false);assert.deepEqual(body.position,{x,y,z});
    assert.deepEqual([box.maxX-box.minX,box.maxY-box.minY,box.maxZ-box.minZ],
      face<2?[0.75,0.0625,0.75]:face<4?[0.75,0.75,0.0625]:[0.0625,0.75,0.75]);
    f.send('rel_entity_move',{entityId:10,dX:0,dY:0,dZ:0,onGround:false});
    assert.deepEqual(f.vehicle().position,body.position);assert.deepEqual(f.vehicle().bounds,box);
    const observed=entityTarget(f.network.snapshot().entities[0],body,null);
    assert.equal(observed?.facts?.category,'decoration');assert.equal(observed?.exact,true);
    const data={...observed.facts,entityRef:'frame'};
    assert.equal(validEntity(data),true);
    assert.equal(validEntity({...data,category:'mob'}),false);
    assert.equal(validEntity({...data,species:'minecraft:cow'}),false);
    const aim=f.interact();assert.ok(aim.ok,species+' '+face);
    assert.deepEqual(aim.position,{x,y,z});assert.deepEqual(f.interact(aim),aim);
    assert.equal(f.pick().ok,false);
  }
});

test('展示框拒绝无效方向、非锚点、移动和遮挡，隐形框仍能挡住身后的目标',t=>{
  const anchor={x:0,y:1,z:2};
  for(const f of [fixture(t,'item_frame',anchor,6),fixture(t,'glow_item_frame',location,2)]){
    assert.equal(f.vehicle().bounds,null);assert.equal(f.interact().ok,false);assert.equal(f.approach(),null);
  }
  const f=fixture(t,'item_frame',anchor,2);
  f.cells.set('0,1,3','stone');assert.ok(f.interact(forward).ok);
  f.cells.set('0,1,1','stone');assert.equal(f.interact().ok,false);
  f.cells.clear();
  const moved=fixture(t,'glow_item_frame',anchor,2);
  moved.send('rel_entity_move',{entityId:10,dX:1,dY:0,dZ:0,onGround:false});
  moved.send('rel_entity_move',{entityId:10,dX:-1,dY:0,dZ:0,onGround:false});
  assert.equal(moved.vehicle().bounds,null);assert.equal(moved.interact().ok,false);
  f.send('entity_teleport',{entityId:10,x:0,y:1,z:1,yaw:0,pitch:0,onGround:true});
  assert.equal(f.interact().ok,false);
  const g=fixture(t,'cow');g.state.eye.y=1.3;
  g.spawn(11,'glow_item_frame',{...anchor,z:1},3);
  g.send('entity_metadata',{entityId:11,metadata:[{key:0,type:'byte',value:32}]});
  const blocked=g.interact(forward);assert.ok(!blocked.ok);assert.equal(blocked.reason,'occluded');
  g.send('entity_destroy',{entityIds:[11]});assert.ok(g.interact(forward).ok);
});

/** @param {import('node:test').TestContext} t @param {ReturnType<typeof fixture>} f
 * @param {import('../src/contracts/inventory-transaction.js').InventoryStack|null} item
 * @param {string} mode @param {()=>void} [beforeCommit]
 * @param {import('../src/bootstrap/treatmentControl.js').Ports['reach']} [reach] */
function interactionSession(t,f,item,mode,beforeCommit=()=>{},reach=async()=>assert.fail()){
  const {domain,context,scope,clock,target,state,view}=f;
  const initial=mode==='initial'||mode==='initialHeld';
  const hotbar=createPlayerInventory({scope,isCurrent:()=>true});
  if(!initial)hotbar.applyHeldItemSlot({sequence:1,slot:2});
  t.after(()=>{hotbar.dispose();});
  const full=++state.sequence;
  /** @param {number} slot @param {number} count @returns {import('../src/contracts/player-inventory.js').InventorySlot} */
  function cell(slot,count){
    const sequence=state.sequence;
    return {kind:count?'resolved':'empty',value:count&&item?{...item,count}:null,reason:null,
      source:{kind:sequence===full?'windowItems':'setSlot',sequence,stateId:sequence,slot,windowId:0}};
  }
  /** @type {import('../src/contracts/inventory-transaction.js').InventoryTransactionSnapshot} */
  let inventory={scope:hotbar.snapshot().scope,generation:1,stateId:full,lastSequence:full,lastFullSequence:full,windowId:0,layout:playerWindowLayout,
    slots:Array.from({length:46},(_,i)=>cell(i,item?(i===(initial?36:38)?3:i===9?1:0):0)),cursor:cell(-1,0)};
  /** @type {import('../src/contracts/kernel.js').ControlLease} */
  const lease={...context,ownerOperationRef:context.operationRef,leaseRef:'display',leaseRevision:1,state:'granted',
    resources:['hand','view','window','equipment'],expiresAtMonoMs:context.deadlineMonoMs};
  const wire=createPacketBoundary({state:'play',direction:'toServer',data:minecraftProtocolData});
  /** @type {Buffer[]} */const writes=[];
  const socket=Object.assign(new EventEmitter(),{write(/** @type {Buffer} */ bytes,/** @type {()=>void} */ done){
    writes.push(Buffer.from(bytes));done();return true;
  }});
  const sender=createOrderedPacketSender({socket,clock,signal:f.abort.signal,isCurrent:()=>true,isConnected:()=>true,
    encode:async body=>{beforeCommit();return body;},onFailure:()=>{}});
  t.after(async()=>{f.abort.abort();sender.stop();await sender.settle(clock.time+100);wire.dispose();assert.equal(clock.pendingCount,0);});
  /** @type {import('../src/bootstrap/blockInteractionTransport.js').Game} */let game;
  /** @type {(()=>import('../src/adapters/minecraft/orderedPacketSender.js').WriteAcceptance)|null} */let writer=null;
  const effect={};
  /** @type {unknown[]} */const registrations=[];
  /** @type {unknown[]} */const confirmations=[];
  /** @type {Parameters<typeof createEntityCareControl>[0]} */
  const ports={getDomain:()=>domain,getGame:()=>game,trig,canUseHand:()=>true,valid:c=>c===context,
    validate:(c,l,resources)=>c===context&&l===lease&&resources.every(resource=>lease.resources.includes(resource)),
    snapshot:()=>inventory,selection:hotbar.selection.read,changeEquipment:async()=>assert.fail(),
    selectHotbar:(index,owner,valid)=>bridge.selectHotbar(index,owner,lease,valid),
    reach,orient:async(yaw,pitch)=>{Object.assign(view,{yaw,pitch});return true;},
    viewReady:(yaw,pitch)=>yaw===view.yaw&&pitch===view.pitch,
    withControls:async(c,run,resources)=>{assert.equal(c,context);assert.deepEqual(resources,lease.resources);await run(lease);},
    register:(intent,c,uncertain)=>{registrations.push([intent.kind,intent.targetRef,c===context,uncertain]);return effect;},
    confirm:(value,key,sequence)=>{confirmations.push([value===effect,key,sequence]);return mode!=='denied';}
  };
  const control=createEntityCareControl(ports),melee=createMeleeControl(ports);
  const bridge=createInventoryActionTransport({clock,sessionRef:context.sessionRef,getGamePort:()=>game,entityCare:control,melee,
    getHotbarSelection:()=>hotbar.selection,
    validateContext:c=>c===context?{valid:true}:{valid:false,reason:'wrongContext'},
    validateLease:(l,c)=>l===lease&&c===context?{valid:true}:{valid:false,reason:'wrongLease'},
    onSubmitted:()=>assert.fail(),onUncertain:()=>assert.fail()});
  const guard=bridge.createGameGuard(()=>{assert.ok(writer);return writer();});
  game={issuerPort:guard.issuerPort,transactionPort:guard.transactionPort,
    send:(intent,c,l)=>sender.enqueue(wire.encode(bridge.encodeEffect(intent,c)),{signal:c.signal,deadlineMonoMs:c.deadlineMonoMs,
      commit:write=>{
        writer=write;
        try{
          const receipt=guard.sendPort.commit(intent,c,l);
          if(receipt.status!=='accepted')throw new Error(receipt.reason);
          return receipt;
        }finally{writer=null;}
      }})};
  /** @param {number} index @param {number} count */
  function update(index,count){
    const sequence=++state.sequence;
    inventory={...inventory,lastSequence:sequence,stateId:sequence,
      slots:inventory.slots.map((entry,i)=>i===index?cell(index,count):entry)};
  }
  return {control,melee,wire,writes,registrations,confirmations,update};
}

test('展示框先更新，原手减少须核对同批库存净变化，账本拒绝时保留双方事实',async t=>{
  const apple=defaultPlayerStack('minecraft:apple')??assert.fail('缺少苹果原型。');
  for(const mode of ['consumed','transferred','denied']){
    const f=fixture(t,'item_frame',{x:0,y:1,z:2},2);
    const {domain,context,clock,target,state}=f;
    const {control,wire,writes,registrations,confirmations,update}=interactionSession(t,f,apple,mode);
    const request=entityRequest({intent:'display',entityRef:target.entityRef,item:apple.id,hand:'main',currentHand:true,fixedPosition:true});
    const pending=control.prepare(request)(context,{list:()=>assert.fail(),resolve:ref=>ref===target.entityRef?target:null});
    await turn();
    assert.deepEqual(writes,[wire.encode({name:'use_entity',params:{target:target.id,mouse:0,hand:0,sneaking:false}})]);
    assert.deepEqual(registrations,[['interact',target.entityRef,true,false]]);
    f.send('entity_metadata',{entityId:target.id,metadata:[{key:8,type:'item_stack',value:apple}]});
    control.observe(domain,target.id);
    // 一个归约批次内先扣主手，再把同组件物品记入另一槽。两包间不让出执行权。
    for(const index of mode==='transferred'?[38,9]:[38]){
      update(index,2);control.observe(domain);
    }
    assert.deepEqual(confirmations,[]);
    clock.advanceTo(25);
    const result=await pending,data=/** @type {import('../src/contracts/entity-care.js').EntityData} */(result.data);
    assert.equal(writes.length,1);
    assert.equal(matchesEntity(data,result.outcome,request),true,mode);
    assert.equal(result.outcome,mode==='consumed'?'achieved':'unknown',mode);
    assert.deepEqual([data.entityRef,data.hand,data.handStatus,data.sentToServer,data.changed],
      [target.entityRef,'main','unchanged',true,true],mode);
    assert.deepEqual([data.confirmedCount,data.consumedCount,data.durabilityUsed],
      mode==='transferred'?[0,null,null]:[mode==='consumed'?1:0,1,0],mode);
    assert.deepEqual(confirmations,mode==='transferred'?[]:[[true,target.entityRef,state.sequence]]);
  }
});

test('原选槽未同步时空副手可直接指令宠物，指定主手时保留坐下回执和原槽未知',async t=>{
  for(const main of [true,false]){
    const f=fixture(t,'wolf'),{domain,context,target,clock,state}=f;
    const owner='01234567-89ab-4cde-8123-456789abcdef';
    Object.assign(domain.entityPort,{ownedByPlayer:(/** @type {unknown} */ id)=>id===owner});
    f.send('entity_metadata',{entityId:target.id,metadata:[
      {key:17,type:'byte',value:4},{key:18,type:'optional_uuid',value:owner}]});
    if(main)context.authorizationScope.permissions.push('equipment');
    const {control,wire,writes,confirmations}=interactionSession(t,f,null,'initial');
    const request=entityRequest({intent:'interact',entityRef:target.entityRef,operation:'sit',fixedPosition:true,
      ...(main?{hand:'main'}:{})});
    const pending=control.prepare(request)(context,{list:()=>assert.fail(),resolve:ref=>ref===target.entityRef?target:null});
    await turn();
    const expected=[...(main?[wire.encode({name:'held_item_slot',params:{slotId:0}})]:[]),
      wire.encode({name:'use_entity',params:{target:target.id,mouse:0,hand:main?0:1,sneaking:false}})];
    assert.deepEqual(writes,expected);
    f.send('entity_metadata',{entityId:target.id,metadata:[{key:17,type:'byte',value:5}]});
    control.observe(domain,target.id);clock.advanceTo(25);
    const result=await pending,data=/** @type {import('../src/contracts/entity-care.js').EntityData} */(result.data);
    assert.ok(matchesEntity(data,result.outcome,request),JSON.stringify(result));
    assert.deepEqual([data.hand,data.changed,data.confirmedCount,data.consumedCount],[main?'main':'off',true,1,0]);
    assert.deepEqual(confirmations,[[true,target.entityRef,state.sequence]]);
    assert.deepEqual(writes,expected);
    assert.deepEqual([result.outcome,data.handStatus,data.reason],
      main?['unknown','unknown','originalSelectionUnknown']:['achieved','unchanged',null]);
    if(main){
      assert.equal(matchesEntity(data,result.outcome,{...request,currentHand:true}),false);
      assert.equal(matchesEntity({...data,hand:'off'},result.outcome,{...request,hand:'off'}),false);
      assert.equal(matchesEntity({...data,handStatus:'restored'},'partial',request),false);
    }
  }
});

test('未同步主手时锁定当前手或没有装备权限，均不切槽或攻击',async t=>{
  for(const currentHand of [true,false]){
    const f=fixture(t,'cow'),{context,target}=f;
    if(currentHand)context.authorizationScope.permissions.push('equipment');
    const {melee,writes,registrations}=interactionSession(t,f,null,'initial');
    const request=meleeRequest({intent:'attack',entityRef:target.entityRef,currentHand,weapon:'empty_hand',fixedPosition:true});
    const result=await melee.prepare(request)(context,{list:()=>assert.fail(),resolve:ref=>ref===target.entityRef?target:null});
    const data=/** @type {import('../src/contracts/combat.js').MeleeData} */(result.data);
    assert.ok(matchesMelee(data,result.outcome,request),JSON.stringify(result));
    assert.deepEqual([result.outcome,data.reason,data.handStatus,data.sentToServer],['unmet','selectionUnknown','unchanged',false]);
    assert.deepEqual(writes,[]);assert.deepEqual(registrations,[]);
  }
});

for(const mode of ['hit','initial','initialHeld','replaced','blocked','removed','newDeath','foreign','denied','stopped','noTicks']){
  test('近战从真实编码到提交才获一次出手资格，原对象与线序决定命中 '+mode,async t=>{
    const f=fixture(t,'cow'),{clock,context,target,domain,state}=f;
    const id=target.id;
    const health=(/** @type {number} */ value)=>f.send('entity_metadata',{entityId:id,metadata:[{key:9,type:'float',value}]});
    health(10);
    const initial=mode==='initial'||mode==='initialHeld';
    if(initial)context.authorizationScope.permissions.push('equipment');
    const item=mode==='initialHeld'?defaultPlayerStack('minecraft:apple')??assert.fail('缺少苹果原型。'):null;
    const session=interactionSession(t,f,item,mode,()=>{
      if(mode==='blocked'){f.cells.set('0,1,1','stone');f.cells.set('0,0,1','stone');}
      if(mode==='replaced'){f.send('entity_destroy',{entityIds:[id]});f.spawn(id,'cow');}
    });
    const {melee,wire,writes,registrations,confirmations}=session;
    const selections=initial?[wire.encode({name:'held_item_slot',params:{slotId:Number(!!item)}})]:[];
    const request=meleeRequest({intent:'attack',entityRef:target.entityRef,currentHand:!initial,weapon:'empty_hand',fixedPosition:true});
    const pending=melee.prepare(request)(context,{list:()=>assert.fail(),resolve:ref=>ref===target.entityRef?target:null});
    await turn();assert.deepEqual(writes,selections);
    if(mode!=='noTicks')for(let i=0;i<12;i++)f.client.tick();
    clock.advanceTo(599);await turn();assert.deepEqual(writes,selections);
    clock.advanceTo(624);await turn();
    if(mode==='noTicks')clock.advanceTo(1000);
    const sent=!['blocked','replaced','noTicks'].includes(mode);
    if(sent){
      assert.deepEqual(writes,[...selections,wire.encode({name:'use_entity',params:{target:id,mouse:1,sneaking:false}})]);
      assert.deepEqual(registrations,[['interact',target.entityRef,true,false]]);
      if(mode==='stopped')f.abort.abort();
      else if(mode==='removed'){
        f.send('entity_destroy',{entityIds:[id]});melee.removed(domain,[id]);f.spawn(id,'cow');
      }else{
        melee.damage(domain,{sequence:++state.sequence,entityId:id,kind:'minecraft:player_attack',
          cause:mode==='foreign'?8:7,direct:7,atPosition:false});
        if(mode==='newDeath'){
          // 同号生成可以直接替换旧实例，新的死亡包可能早于其首个元数据包。
          const other=f.spawn(id,'cow');
          assert.notEqual(other.incarnation,target.incarnation);
          melee.status(domain,id,3,++state.sequence);
        }else{health(9);melee.observe(domain,id);}
      }
      clock.advanceTo(650);
    }
    const result=await pending,data=/** @type {import('../src/contracts/combat.js').MeleeData} */(result.data);
    assert.ok(matchesMelee(data,result.outcome,request),JSON.stringify(result));
    assert.equal(data.sentToServer,sent,JSON.stringify(result));
    assert.equal(writes.length,Number(sent)+selections.length);assert.equal(registrations.length,Number(sent));
    const hit=mode==='hit'||mode==='denied'||initial;
    assert.deepEqual([data.attackCount,data.hitCount,data.damage,data.dead,data.defeated],
      [Number(sent),Number(hit||mode==='newDeath'),sent?hit?1:null:0,hit||mode==='foreign'?false:null,hit||mode==='foreign'?false:null]);
    assert.deepEqual(confirmations,hit?[[true,target.entityRef,state.sequence-1]]:[]);
    if(initial){
      assert.deepEqual([data.reason,data.handStatus],['originalSelectionUnknown','unknown']);
      assert.equal(matchesMelee(data,result.outcome,{...request,currentHand:true}),false);
      assert.equal(matchesMelee({...data,handStatus:'restored'},'partial',request),false);
    }
    assert.equal(result.outcome,mode==='hit'?'achieved':sent?'unknown':'unmet');
  });
}

test('原生物再次走远时保留首次发出的移动，第二次接近失败只报告最新脚位',async t=>{
  const f=fixture(t,'cow',{...location,z:5.5}),{clock,context,target,view,state}=f;
  context.authorizationScope.permissions.push('motion');
  let visits=0;
  const {melee,writes}=interactionSession(t,f,null,'pursuit',undefined,async(point,owner,stance)=>{
    assert.equal(owner,context);assert.ok(stance?.current());assert.ok(stance.within?.(point));
    assert.equal(stance.within?.({...point,z:9}),false);
    if(++visits===1){
      view.z=3.5;state.eye.z=view.z;
      return {outcome:'achieved',data:{arrived:true,sentToServer:true,position:{x:view.x,y:0,z:view.z},message:null}};
    }
    return {outcome:'unmet',data:{arrived:false,sentToServer:false,position:null,message:'无路可走。'}};
  });
  const request=meleeRequest({intent:'fight',entityRef:target.entityRef,weapon:'empty_hand',radius:8});
  const pending=melee.prepare(request)(context,{list:()=>assert.fail(),resolve:()=>target});
  await turn();assert.equal(visits,1);
  f.send('entity_teleport',{entityId:10,x:0.5,y:0,z:7.5,yaw:0,pitch:0,onGround:true});
  for(let i=0;i<12;i++)f.client.tick();
  clock.advanceTo(600);
  const result=await pending,data=/** @type {import('../src/contracts/combat.js').MeleeData} */(result.data);
  assert.equal(visits,2,JSON.stringify(data));assert.equal(writes.length,0);
  assert.equal(result.outcome,'partial');
  assert.equal(matchesMelee(data,result.outcome,request),true);
  assert.deepEqual(data.approach,{arrived:false,sentToServer:true,position:null,message:'无路可走。'});
  assert.equal(data.sentToServer,false);assert.equal(data.attackCount,0);
});
