import test from 'node:test';
import assert from 'node:assert/strict';
import { createRuntimeTick, runClientFrame } from '../src/bootstrap/runtimeTick.js';
import { FakeClock } from './helpers/fakeClock.js';
import { createPhysicsContexts } from '../src/physics/physicsContext.js';
import { createBotSession } from '../src/sessions/botSession.js';
import { createMinecraftDomain, MinecraftDomainError } from '../src/adapters/minecraft/minecraftDomain.js';
import { synchronizedRegistryIds } from '../src/adapters/minecraft/configurationRegistry.js';
import { createEntityClientStore } from '../src/physics/entityClientStore.js';
import { minecraftEntityMath, minecraftShulkerSupplier } from '../src/adapters/minecraft/entityCollisionData.js';
import { minecraftEntityTypes } from '../src/adapters/minecraft/entityTypeData.js';
import { createChunkWorld } from '../src/world/chunkWorld.js';
import { createPlayerEntity } from '../src/world/playerEntity.js';
import { createPlayerInventory } from '../src/inventory/playerInventory.js';

test('客户端节拍只有当前会话活动时按20Hz执行，重复refresh不增加计时器',()=>{
  const clock=new FakeClock();let current=false,ticks=0;
  const ticker=createRuntimeTick({clock,isCurrent:()=>current,tick:()=>{ticks++;},onFailure:error=>{throw error;}});
  ticker.refresh();assert.equal(clock.pendingCount,0);
  current=true;ticker.refresh();ticker.refresh();assert.equal(clock.pendingCount,1);
  clock.advanceTo(100);assert.equal(ticks,2);assert.equal(clock.pendingCount,1);
  current=false;ticker.refresh();assert.equal(clock.pendingCount,0);
  current=true;ticker.refresh();clock.advanceTo(150);assert.equal(ticks,3);
  ticker.dispose();ticker.dispose();clock.advanceTo(1000);assert.equal(ticks,3);assert.equal(clock.pendingCount,0);
});

test('错过的节拍直接跳过，重入关闭使原代次不能续排',()=>{
  const clock=new FakeClock();let ticks=0;
  const ticker=createRuntimeTick({clock,isCurrent:()=>true,tick:()=>{ticks++;if(ticks===2)ticker.dispose();},onFailure:error=>{throw error;}});
  ticker.refresh();clock.advanceTo(500,{deferCallbacks:true});clock.flush();
  assert.equal(ticks,1);assert.equal(clock.pendingCount,1);
  clock.advanceTo(550);assert.equal(ticks,2);assert.equal(clock.pendingCount,0);
});

test('调度携带目标节拍，晚到不足一拍保持相位，跨过整拍只运行一次',()=>{
  const clock=new FakeClock(), targets=/** @type {number[]} */([]);
  const ticker=createRuntimeTick({clock,isCurrent:()=>true,tick:target=>targets.push(target),onFailure:error=>{throw error;}});
  ticker.refresh();
  for (const actual of [78,102,500,550]) {
    clock.advanceTo(actual,{deferCallbacks:true});clock.flush();
  }
  assert.deepEqual(targets,[50,100,500,550]);
  ticker.dispose();assert.equal(clock.pendingCount,0);
});

test('节拍执行失败停止当前循环并交回故障处理',()=>{
  const clock=new FakeClock();
  /** @type {unknown[]} */const errors=[];
  const failure=new Error('tick');
  const ticker=createRuntimeTick({clock,isCurrent:()=>true,tick:()=>{throw failure;},onFailure:error=>{errors.push(error);}});
  ticker.refresh();clock.advanceTo(50);
  assert.deepEqual(errors,[failure]);assert.equal(clock.pendingCount,0);
  ticker.dispose();
});

test('资格回调同步关闭后不执行物理节拍，首次调度读时钟也复核关闭',()=>{
  const clock=new FakeClock();let checks=0,ticks=0;
  const ticker=createRuntimeTick({clock,isCurrent:()=>{if(++checks===2)ticker.dispose();return true;},
    tick:()=>{ticks++;},onFailure:error=>{throw error;}});
  ticker.refresh();clock.advanceTo(50);assert.equal(ticks,0);assert.equal(clock.pendingCount,0);
  const another=createRuntimeTick({clock:{...clock,nowMonoMs:()=>{another.dispose();return 50;},scheduleAt:clock.scheduleAt.bind(clock),waitUntil:clock.waitUntil.bind(clock)},
    isCurrent:()=>true,tick:()=>{ticks++;},onFailure:error=>{throw error;}});
  another.refresh();assert.equal(clock.pendingCount,0);assert.equal(ticks,0);
});

test('旧资格检查重入建立新循环后抛错，保留新代次计时器',()=>{
  const clock=new FakeClock();let checks=0,ticks=0,failures=0;
  const ticker=createRuntimeTick({clock,isCurrent:()=>{if(++checks===1){ticker.refresh();throw new Error('old-refresh');}return true;},
    tick:()=>{ticks++;},onFailure:()=>{failures++;}});
  ticker.refresh();assert.equal(clock.pendingCount,1);assert.equal(failures,0);
  clock.advanceTo(50);assert.equal(ticks,1);assert.equal(clock.pendingCount,1);
  ticker.dispose();assert.equal(clock.pendingCount,0);
});

/** 在同一 JS 回调内推进单调时钟，模拟耗时跨过帧期限但计时器尚未执行。
 * @param {import('node:test').TestContext} t @param {'issue'|'dimension'} stage @param {number} delay
 * @param {'revoke'|'entity'|'reject'} [fault] */
function clientFixture(t,stage,delay,fault) {
  const clock=new FakeClock();
  /** @type {import('../src/contracts/connection.js').ConnectionOptions[]} */const connections=[];
  const session=createBotSession({sessionRef:'tick',clock,connectionKey:'tick',connectTimeoutMs:5000,cleanupTimeoutMs:1000,
    driver:{createConnection(options){connections.push(options);return {start(){},close(){}};}}});
  assert.equal(session.connect().status,'accepted');
  const {context,sessionPort,onReady}=connections[0];
  let delayed=false,scopeReads=0;
  /** @param {'issue'|'dimension'} point */
  function pause(point){
    if(delayed||stage!==point)return;
    delayed=true;
    clock.advanceTo(clock.nowMonoMs()+delay,{deferCallbacks:true});
    if(fault==='revoke')contexts.invalidate();
  }
  /** @type {ReturnType<typeof createPhysicsContexts>} */let contexts;
  const domain=createMinecraftDomain({context,sessionEpoch:session.inspect().epoch,sessionPort,clock,createPlayer:createPlayerEntity,
    createInventory:createPlayerInventory,createWorld:createChunkWorld,blockStateCount:26684,entityTypes:minecraftEntityTypes,
    createEntities:options=>createEntityClientStore({...options,localEntityId:7,math:minecraftEntityMath,shulkerSupplier:minecraftShulkerSupplier}),
    validateWorldRead:frame=>{const result=contexts.validate(frame);pause('dimension');return fault!=='reject'&&result.valid;}});
  const event={configurationEpoch:1,initial:true};
  assert.ok(sessionPort.beginConfiguration(event));domain.beginConfiguration(event);
  /** @param {'configuration'|'play'} state @param {string} name @param {Record<string,any>} params */
  function receive(state,name,params){
    domain.reduce({state,direction:'toClient',data:{name,params}},{configurationEpoch:1,revision:1,incomingState:state,outgoingState:state,isCurrent:()=>true});
  }
  for(const id of synchronizedRegistryIds){
    const geometry=id==='minecraft:dimension_type';
    const value=geometry?{min_y:{type:'int',value:-64},height:{type:'int',value:384},logical_height:{type:'int',value:384}}:{};
    receive('configuration','registry_data',{id,entries:[{key:geometry?'craftbody:geometry':'minecraft:entry',value:{type:'compound',value}}]});
  }
  receive('configuration','finish_configuration',{});
  const dimensionRef='craftbody:world';
  receive('play','login',{entityId:7,isHardcore:false,worldNames:[dimensionRef],maxPlayers:1,viewDistance:2,simulationDistance:3,
    reducedDebugInfo:false,enableRespawnScreen:true,doLimitedCrafting:false,enforcesSecureChat:false,
    worldState:{dimension:0,name:dimensionRef,hashedSeed:1n,gamemode:'survival',previousGamemode:-1,isDebug:false,isFlat:true,death:undefined,portalCooldown:0}});
  const {dimensionEpoch,executionGeneration}=session.inspect();
  onReady({dimensionRef,dimensionEpoch,executionGeneration,synchronized:{rules:true,world:true,player:true,position:true,inventory:true}});
  assert.equal(session.inspect().state,'ready');
  contexts=createPhysicsContexts({clock,getSession:session.inspect,getEntityScope:()=>{
    if(++scopeReads===2)pause('issue');
    const scope=domain.inventoryPort.scope();
    return delayed&&fault==='entity'?{...scope,entityRevision:scope.entityRevision+1}:scope;
  }});
  /** @type {unknown[]} */const errors=[];
  /** @type {number[]} */const applied=[];
  const ticker=createRuntimeTick({clock,isCurrent:()=>session.inspect().state==='ready',
    tick:target=>runClientFrame(contexts,domain,frame=>{assert.ok(contexts.validate(frame).valid);applied.push(target);}),
    onFailure:error=>{errors.push(error);session.isolate('clientTickFailed');}});
  t.after(async()=>{
    ticker.dispose();contexts.dispose();domain.close(clock.nowMonoMs()+1000);await session.dispose();assert.equal(clock.pendingCount,0);
  });
  ticker.refresh();
  return {clock,session,errors,applied};
}

for(const stage of /** @type {const} */(['issue','dimension'])){
  test('帧在'+(stage==='issue'?'签发复核':'实体维度读取')+'时到期，只跳过此帧并保留会话',t=>{
    const f=clientFixture(t,stage,50);
    f.clock.advanceTo(100);
    assert.deepEqual(f.errors,[]);assert.equal(f.session.inspect().state,'ready');
    assert.deepEqual(f.applied,[]);assert.equal(f.clock.pendingCount,1);
    f.clock.advanceTo(150);
    assert.deepEqual(f.applied,[150]);assert.equal(f.clock.pendingCount,1);
  });
  test('帧在'+(stage==='issue'?'签发复核':'实体维度读取')+'时尚有1毫秒，继续按原相位执行',t=>{
    const f=clientFixture(t,stage,49);
    f.clock.advanceTo(100);
    assert.deepEqual(f.errors,[]);assert.deepEqual(f.applied,[50,100]);
    assert.equal(f.clock.pendingCount,1);
  });
  test('帧在'+(stage==='issue'?'签发复核':'实体维度读取')+'时同时撤销或换代，不能当作普通过期跳过',t=>{
    for(const fault of /** @type {const} */(['revoke','entity'])){
      const f=clientFixture(t,stage,50,fault);
      f.clock.advanceTo(100);
      assert.equal(f.errors.length,1);assert.equal(f.session.inspect().isolated,true);
      assert.deepEqual(f.applied,[]);
      if(stage==='dimension')assert.ok(f.errors[0] instanceof MinecraftDomainError&&f.errors[0].code==='staleEntityTick');
    }
  });
}

test('实体维度拒绝仍在期限内的帧时，隔离会话',t=>{
  const f=clientFixture(t,'dimension',0,'reject');
  f.clock.advanceTo(50);
  assert.equal(f.errors.length,1);assert.equal(f.session.inspect().isolated,true);
  assert.ok(f.errors[0] instanceof MinecraftDomainError&&f.errors[0].code==='staleEntityTick');
  assert.deepEqual(f.applied,[]);
});
