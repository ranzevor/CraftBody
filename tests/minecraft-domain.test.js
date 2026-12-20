import {inventoryWireFixture} from './helpers/inventoryWire.js';
import { connectedDomain } from './helpers/connectedDomain.js';
import {Buffer} from 'node:buffer';
import {createPacketBoundary} from '../src/adapters/minecraft/packetBoundary.js';
import { minecraftProtocolData } from '../src/adapters/minecraft/protocolData.js';
import { createProtocolLifecycle, offlinePlayerUuid, ProtocolLifecycleError } from '../src/adapters/minecraft/protocolLifecycle.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createMinecraftDomain, MinecraftDomainError } from '../src/adapters/minecraft/minecraftDomain.js';
import { synchronizedRegistryIds } from '../src/adapters/minecraft/configurationRegistry.js';
import { createBotSession } from '../src/sessions/botSession.js';
import { FakeClock } from './helpers/fakeClock.js';
import { createPlayerEntity } from '../src/world/playerEntity.js';
import { createPlayerInventory } from '../src/inventory/playerInventory.js';
import { createChunkWorld } from '../src/world/chunkWorld.js';
import { createEntityNetworkStore } from '../src/world/entityNetworkStore.js';
import { createEntityClientStore } from '../src/physics/entityClientStore.js';
import { createEntityCollisionQuery } from '../src/physics/entityCollisionQuery.js';
import { minecraftEntityMath,minecraftShulkerSupplier } from '../src/adapters/minecraft/entityCollisionData.js';
import { minecraftEntityTypes } from '../src/adapters/minecraft/entityTypeData.js';
import { minecraftBlockRules } from '../src/adapters/minecraft/blockRulesData.js';
import { minecraftBlockMotion } from '../src/adapters/minecraft/blockMotionData.js';
import { createFluidEnvironmentQuery } from '../src/physics/fluidEnvironmentQuery.js';
import { PlayerStateError } from '../src/contracts/player-state.js';
import { requireCompleteComponentDomain } from '../src/adapters/minecraft/componentDomain.js';

/** @typedef {import('../src/adapters/minecraft/protocolLifecycle.js').ProtocolState} State */
/** @typedef {readonly import('../src/contracts/world-state.js').WorldBlockChange[]} BlockChanges */
/** @typedef {{options:import('../src/contracts/connection.js').ConnectionOptions,domain:ReturnType<typeof createMinecraftDomain>}} Connection */
/** @param {string} [sessionRef] @param {boolean} [withWorld] @param {boolean} [withClient] @param {boolean} [withFluids] @param {boolean} [withInventory] @param {import('../src/contracts/player-entity.js').PlayerEntityPorts['onMetadataEntry']} [onMetadataEntry] @param {(revision:number)=>void} [onWorldDispose] @param {(revision:number)=>void} [onInventoryDispose] @param {(x:number,z:number)=>void} [onBlockColumn] */
function fixture(sessionRef='domain-a',withWorld=false,withClient=false,withFluids=false,withInventory=false,onMetadataEntry,onWorldDispose,onInventoryDispose,onBlockColumn) {
  const clock=new FakeClock(),worldReads=new WeakSet(),clientTicks=new WeakSet();
  /** @type {import('../src/contracts/player-inventory.js').ItemStackDecoder[]} */const inventoryDecoders=[];
  /** @type {import('../src/contracts/world-state.js').ChunkWorldPort[]} */const worlds=[];
  /** @type {{changes:BlockChanges,sequence:number}[]} */const blockInputs=[];
  /** @type {BlockChanges[]} */const changedBlocks=[];
  /** @type {Connection[]} */const connections=[];
  const session=createBotSession({sessionRef,clock,connectionKey:'fixture',connectTimeoutMs:10000,cleanupTimeoutMs:100,
    driver:{createConnection:options=>{
      const scope=options.sessionPort.read();assert.ok(scope);
      const domain=createMinecraftDomain({context:options.context,sessionEpoch:scope.epoch,sessionPort:options.sessionPort,clock,createPlayer:onMetadataEntry?/** @param {Parameters<typeof createPlayerEntity>[0]} ports */ports=>createPlayerEntity({...ports,onMetadataEntry}):createPlayerEntity,
        createInventory:withInventory?options=>{if(options.decodeItem)inventoryDecoders.push(options.decodeItem);const port=createPlayerInventory(options);return onInventoryDispose?Object.freeze({...port,dispose:()=>{onInventoryDispose(options.scope.entityRevision);return port.dispose();}}):port;}:undefined,
        createWorld:withWorld?options=>{const world=createChunkWorld(options);const tracked=onWorldDispose?Object.freeze({...world,dispose:()=>{onWorldDispose(world.binding.worldRevision);return world.dispose();}}):world;worlds.push(tracked);return tracked;}:undefined,
        blockRules:onBlockColumn?minecraftBlockRules:undefined,onBlockColumn,
        blockStateCount:withWorld?26684:undefined,blockMotion:withFluids?minecraftBlockMotion:undefined,createFluidEnvironment:withFluids?createFluidEnvironmentQuery:undefined,createEntityCollisions:withClient?createEntityCollisionQuery:undefined,createEntities:withWorld?(withClient?options=>createEntityClientStore({...options,localEntityId:/** @type {number} */(options.localEntityId),math:minecraftEntityMath,shulkerSupplier:minecraftShulkerSupplier}):createEntityNetworkStore):undefined,entityTypes:withWorld?minecraftEntityTypes:undefined,validateWorldRead:context=>worldReads.has(context),
        onBlockChanges:(changes,sequence)=>{blockInputs.push({changes,sequence});},
        onChangedBlocks:changes=>{changedBlocks.push(changes);},
        validateClientTick:context=>clientTicks.has(context)});
      connections.push({options,domain});return {start(){},close:deadline=>{domain.close(deadline);}};
    }}});
  assert.equal(session.connect().status,'accepted');
  function active(){const result=connections.at(-1);assert.ok(result);return result;}
  /** @param {State} [state] */
  function stamp(state='play') {
    const current=active(),configurationEpoch=current.domain.inspect().configurationEpoch;
    return Object.freeze({configurationEpoch,revision:configurationEpoch,incomingState:state,outgoingState:state,
      isCurrent:()=>!current.options.context.signal.aborted&&current.options.sessionPort.read()?.configurationEpoch===configurationEpoch});
  }
  /** @param {string} name @param {Record<string,any>} [params] @param {State} [state] */
  function receive(name,params={},state='play'){
    const current=active(),packet={state,direction:/** @type {const} */('toClient'),data:{name,params}};
    if(name==='disconnect'||name==='kick_disconnect'){
      if(state==='handshaking')throw new Error('握手阶段不能接收终止理由');
      const scope=current.options.sessionPort.read();assert.ok(scope);
      return current.domain.reduceTerminal(packet,{sessionRef:scope.sessionRef,sessionEpoch:scope.epoch,configurationEpoch:scope.configurationEpoch,state,
        isCurrent:()=>!current.options.context.signal.aborted&&current.options.sessionPort.read()?.epoch===scope.epoch});
    }
    return current.domain.reduce(packet,stamp(state));
  }
  function begin() {
    const current=active(),configurationEpoch=current.domain.inspect().configurationEpoch+1,event={configurationEpoch,initial:configurationEpoch===1};
    assert.ok(current.options.sessionPort.beginConfiguration(event));assert.equal(current.domain.beginConfiguration(event),true);
  }
  function configure(full=true) {
    begin();
    for(const id of (full?synchronizedRegistryIds:['minecraft:wolf_variant','minecraft:painting_variant','minecraft:dimension_type'])) {
      const value=id==='minecraft:dimension_type'?{min_y:{type:'int',value:-64},height:{type:'int',value:384},logical_height:{type:'int',value:384}}:{};
      receive('registry_data',{id,entries:[{key:id==='minecraft:dimension_type'?'craftbody:geometry':'minecraft:entry',value:{type:'compound',value}}]},'configuration');
    }
    receive('finish_configuration',{},'configuration');
  }
  /** @param {Record<string,any>} [change] */
  function world(change={}){return {dimension:0,name:'craftbody:world',hashedSeed:-9223372036854775807n,gamemode:'survival',previousGamemode:-1,isDebug:false,isFlat:false,death:undefined,portalCooldown:0,...change};}
  /** @param {Record<string,any>} [change] */
  function login(change={}) {
    receive('login',{entityId:7,isHardcore:false,worldNames:['craftbody:world'],maxPlayers:20,viewDistance:8,simulationDistance:8,
      reducedDebugInfo:false,enableRespawnScreen:true,doLimitedCrafting:false,worldState:world(change),enforcesSecureChat:false});
  }
  /** @param {Record<string,any>} [change] */
  function position(change={}){const result=receive('position',{teleportId:7,flags:{_value:0,x:false,y:false,z:false,yaw:false,pitch:false},x:1,y:64,z:2,yaw:0,pitch:0,...change});assert.ok(result);return result;}
  function scalars(){receive('abilities',{flags:0,flyingSpeed:Math.fround(0.05),walkingSpeed:Math.fround(0.1)});receive('update_health',{health:20,food:20,foodSaturation:5});}
  function controlledReady(){const scope=session.inspect();active().options.onReady({dimensionEpoch:scope.dimensionEpoch,executionGeneration:scope.executionGeneration,dimensionRef:'craftbody:world',synchronized:{rules:true,world:true,player:true,position:true,inventory:true}});assert.equal(session.inspect().state,'ready');}
  function player(){const value=active().domain.inspect().player;assert.ok(value);return value;}
  async function cleanup(){await session.dispose();assert.equal(clock.pendingCount,0);}
  function issueWorldRead(){const scope=session.inspect(),context=Object.freeze({...scope,clock,contextRef:'world-read',operationRef:'read',parentContextRef:null,
    authorizationScope:{botRef:'fixture',permissions:['read']},signal:new AbortController().signal,deadlineMonoMs:100000,operationDeadlineMonoMs:100000});worldReads.add(context);return context;}
  return {clock,session,connections,active,stamp,receive,begin,configure,world,login,position,scalars,controlledReady,player,cleanup,issueWorldRead,clientTicks,worlds,inventoryDecoders,blockInputs,changedBlocks};
}
/** @param {string} code */
function error(code){return /** @param {unknown} value */(value)=>value instanceof MinecraftDomainError&&value.code===code;}

test('时间、天气与经验来自本次绑定的服务器输入，跨角色和重生后不沿用',async t=>{
  const a=fixture('facts-a',true),b=fixture('facts-b',true);
  for(const f of [a,b]){t.after(f.cleanup);f.configure();f.login();}
  const empty={experience:null,time:null,weather:{raining:null,rainLevel:null,thunderLevel:null}};
  const facts=()=>a.active().domain.inspect().gameStatus;
  assert.deepEqual(facts(),empty);
  a.receive('update_time',{age:17n,time:-48001n});
  a.receive('experience',{level:4,experienceBar:Math.fround(.2),totalExperience:907});
  a.receive('game_state_change',{reason:'start_raining',gameMode:0});
  a.receive('game_state_change',{reason:'rain_level_change',gameMode:.5});
  a.receive('game_state_change',{reason:'thunder_level_change',gameMode:1});
  assert.deepEqual(facts(),{time:{dayTick:1,daylightCycle:false},experience:{level:4,progress:Math.fround(.2),totalReported:907},
    weather:{raining:true,rainLevel:.5,thunderLevel:1}});
  assert.deepEqual(b.active().domain.inspect().gameStatus,empty);
  a.receive('update_time',{age:18n,time:9223372036854775807n});
  a.receive('game_state_change',{reason:'stop_raining',gameMode:0});
  assert.equal(facts()?.weather.raining,false);
  assert.deepEqual(facts()?.time,{dayTick:Number(9223372036854775807n%24000n),daylightCycle:true});
  a.receive('experience',{level:0,experienceBar:0,totalExperience:0});
  assert.deepEqual(facts()?.experience,{progress:0,level:0,totalReported:0});
  a.receive('game_state_change',{reason:'thunder_level_change',gameMode:NaN});
  assert.equal(facts()?.weather.thunderLevel,null);
  a.receive('experience',{level:0,experienceBar:Infinity,totalExperience:0});
  assert.equal(facts()?.experience,null);
  a.receive('respawn',{worldState:a.world(),copyMetadata:0});
  assert.deepEqual(facts(),empty);
});

test('自行构造的接收标记不能替代玩家列表的真实协议收据',async t=>{
  const f=fixture('entity-mode-invalid',true);
  t.after(f.cleanup);f.configure();f.login();
  assert.throws(()=>f.receive('player_remove',{players:['01234567-89ab-4cde-8123-456789abcdef']}),{code:'foreignPacketStamp'});
});

test('远端玩家模式来自本连接玩家列表，更新与移除只作用于对应 UUID',async t=>{
  const a=await connectedDomain(t,undefined,undefined,'entity-mode-a');
  const b=await connectedDomain(t,undefined,undefined,'entity-mode-b');
  const uuid='01234567-89ab-4cde-8123-456789abcdef';
  const update=(/** @type {typeof a} */ f,/** @type {boolean} */ add,/** @type {number} */ gamemode)=>f.receive('player_info',{
    action:{_value:add?5:4,add_player:add,initialize_chat:false,update_game_mode:true,update_listed:false,update_latency:false,update_display_name:false},
    data:[{uuid,player:add?{name:'Remote',properties:[]}:undefined,chatSession:undefined,gamemode,listed:undefined,latency:undefined,displayName:undefined}]});
  const mode=(/** @type {typeof a} */ f)=>f.domain.entityPort.readPlayerMode(uuid);
  await update(a,true,0);await update(b,true,3);assert.equal(mode(a),0);assert.equal(mode(b),3);
  await update(a,false,3);assert.equal(mode(a),3);await b.receive('player_remove',{players:[uuid]});assert.equal(mode(b),null);
  await update(b,false,0);assert.equal(mode(b),null);assert.equal(mode(a),3);
});

test('观看投影使用当前实体的64位生物群系种子，重生后切换来源',async t=>{
  const f=fixture('viewer-seed',true,false,false,true);t.after(f.cleanup);
  f.configure();f.login();f.scalars();f.position().complete();f.controlledReady();
  const before=f.active().domain.viewerPort.capture();assert.ok(before);
  assert.equal(before.scope.hashedBiomeSeed,'8000000000000001');
  f.receive('respawn',{worldState:f.world({hashedSeed:5n}),copyMetadata:0});
  assert.equal(before.isCurrent(),false);
  f.scalars();f.position().complete();f.controlledReady();
  const after=f.active().domain.viewerPort.capture();assert.ok(after);
  assert.equal(after.scope.hashedBiomeSeed,'0000000000000005');
});

test('生物群系更新经当前连接归约，损坏的后续区块不发布前缀',async t=>{
  const f=fixture('biome-update',true);t.after(f.cleanup);f.configure();f.login();
  f.receive('map_chunk',{x:0,z:0,heightmaps:{type:'compound',value:{}},
    chunkData:Buffer.concat(Array.from({length:24},()=>Buffer.from([0,0,0,0,0,0,0,0]))),
    blockEntities:[],skyLightMask:[],blockLightMask:[],emptySkyLightMask:[],emptyBlockLightMask:[],skyLight:[],blockLight:[]});
  const data=Buffer.concat(Array.from({length:24},()=>Buffer.from([0,0,0]))),domain=f.active().domain;
  const before=domain.inspect().world?.revision;
  f.receive('chunk_biomes',{biomes:[{position:{x:0,z:0},data}]});
  assert.equal(domain.inspect().world?.revision,Number(before)+1);
  const stable=domain.inspect().world;
  assert.throws(()=>f.receive('chunk_biomes',{biomes:[{position:{x:0,z:0},data},{position:{x:1,z:0},data:data.subarray(0,-1)}]}));
  assert.deepEqual(domain.inspect().world,stable);
});

test('状态效果按本版本零基序号路由到自身，客户端到期成员等待服务器移除',async t=>{
  const f=fixture('effects-a'),other=fixture('effects-b');t.after(f.cleanup);t.after(other.cleanup);
  f.configure();f.login();other.configure();other.login();
  const packet={entityId:7,effectId:7,amplifier:2,duration:1,flags:8};
  f.receive('entity_effect',packet);assert.equal(f.player().effects.effects[0].effect,'minecraft:jump_boost');
  f.active().domain.playerPort.tickEffects();assert.equal(f.player().effects.effects[0].durationTicks,0);
  f.receive('entity_effect',{...packet,entityId:8,effectId:24});assert.equal(f.player().effects.effects.length,1);
  assert.deepEqual(other.player().effects.effects,[]);
  f.receive('remove_entity_effect',{entityId:7,effectId:7});assert.deepEqual(f.player().effects.effects,[]);
  assert.throws(()=>f.receive('entity_effect',{...packet,effectId:39}),error('unknownPlayerEffect'));
});

test('配置注册、会话和玩家真实端口装配，结构全表与瞬时点不伪造世界或库存同步',async t=>{
  const f=fixture();t.after(f.cleanup);f.configure();f.login();const domain=f.active().domain;
  assert.equal(domain.inspect().registry.finalized,true);assert.equal(f.player().identity.resolvedDimension.dimensionTypeRef,'craftbody:geometry');
  assert.equal(f.player().identity.spawnInfo.dimensionRef,'craftbody:world');assert.equal(f.player().identity.spawnInfo.hashedBiomeSeed,-9223372036854775807n);
  f.scalars();f.receive('entity_update_attributes',{entityId:7,properties:[{key:'generic.max_health',value:12,modifiers:[]}]});
  f.receive('update_health',{health:50,food:8,foodSaturation:3});const reply=f.position();
  assert.equal(domain.synchronization()?.synchronized.position,false);reply.complete();
  assert.deepEqual(domain.synchronization()?.synchronized,{rules:false,world:false,player:true,position:true,inventory:false});
  assert.equal(f.player().vitals.client.health,12);assert.equal(f.player().vitals.lastHealthInput?.health,50);
  assert.notEqual(f.session.inspect().state,'ready');
});

test('仅自身实体归约属性与健康metadata，重复健康按原条目位置应用且不替代食物包',async t=>{
  const f=fixture();t.after(f.cleanup);f.configure(false);f.login();
  f.receive('entity_metadata',{entityId:8,metadata:[{key:21,type:'int',value:2}]});
  f.receive('entity_update_attributes',{entityId:8,properties:[{key:'generic.max_health',value:100,modifiers:[]}]});
  assert.equal(f.player().vitals.client.health,20);
  f.receive('entity_metadata',{entityId:7,metadata:[{key:9,type:'float',value:50},{key:9,type:'float',value:5}]});
  assert.equal(f.player().vitals.client.health,5);assert.equal(f.player().coverage.healthInput,false);
  assert.equal(f.player().attributes.attributes.find(row=>row.key==='generic.max_health')?.value,20);
  assert.deepEqual(f.player().vitals.lastMetadataHealthInput,{sequence:f.active().domain.inspect().sequence,entryOrdinal:1,health:5});
  f.scalars();assert.equal(f.player().coverage.player,true);
});

test('自身metadata的索引或serializer应用失败保留已生效健康前缀',async t=>{
  const f=fixture();t.after(f.cleanup);f.configure();f.login();
  for(const sample of [
    {entry:{key:9,type:'int',value:2},code:'mismatchedPlayerMetadata'},
    {entry:{key:21,type:'int',value:2},code:'invalidPlayerMetadataIndex'}
  ]) {
    assert.throws(()=>f.receive('entity_metadata',{entityId:7,metadata:[{key:9,type:'float',value:5},sample.entry]}),error(sample.code));
    assert.equal(f.player().vitals.client.health,5);
  }
});

test('死亡等待不创建新期限，同世界重生重建实体并保留前置能力来源',async t=>{
  const f=fixture();t.after(f.cleanup);f.configure();f.login({gamemode:'creative'});f.scalars();const oldReply=f.position();oldReply.complete();f.controlledReady();
  const before=f.player();f.clock.advanceTo(10);f.receive('update_health',{health:0,food:20,foodSaturation:5});
  assert.equal(f.session.inspect().state,'waitingRespawn');assert.equal(f.clock.pendingCount,0);
  f.receive('abilities',{flags:15,flyingSpeed:Math.fround(0.2),walkingSpeed:Math.fround(0.3)});assert.equal(f.clock.pendingCount,0);
  f.receive('respawn',{worldState:f.world({gamemode:'creative',previousGamemode:1}),copyMetadata:0});
  const next=f.player();assert.equal(next.identity.entityId,before.identity.entityId);
  assert.equal(next.scope.dimensionEpoch,before.scope.dimensionEpoch+1);assert.equal(next.scope.entityRevision,before.scope.entityRevision+1);
  assert.equal(next.abilities.lastAbilitiesInput?.origin,'previousEntity');assert.equal(next.abilities.client.flying,false);
  assert.equal(next.abilities.client.walkingSpeed,Math.fround(0.1));assert.equal(next.vitals.lastHealthInput,null);
  assert.equal(next.position.position.yaw,-180);assert.equal(oldReply.isCurrent(),false);
  assert.equal(f.session.inspect().state,'synchronizing');assert.equal(f.clock.pendingCount,1);
  f.receive('update_health',{health:20,food:20,foodSaturation:5});
  const reply=f.position({flags:{_value:24,x:false,y:false,z:false,yaw:true,pitch:true},yaw:10,pitch:5});
  assert.equal(reply.position.yaw,-170);reply.complete();assert.equal(f.active().domain.synchronization()?.synchronized.player,true);
});

test('跨世界重生后能力包成为新实体来源，旧位置和物理基准不能沿用',async t=>{
  const f=fixture();t.after(f.cleanup);f.configure();f.login();f.scalars();f.position().complete();const old=f.player();
  f.receive('respawn',{worldState:f.world({name:'craftbody:second'}),copyMetadata:3});
  assert.equal(f.player().identity.spawnInfo.dimensionRef,'craftbody:second');assert.equal(f.player().position.position.x,null);
  f.receive('update_health',{health:20,food:20,foodSaturation:5});
  f.receive('abilities',{flags:0,flyingSpeed:Math.fround(0.05),walkingSpeed:Math.fround(0.2)});
  assert.equal(f.player().abilities.lastAbilitiesInput?.origin,'server');assert.equal(f.player().scope.dimensionEpoch,old.scope.dimensionEpoch+1);
  assert.throws(()=>f.active().domain.playerPort.physicalPort.update({}),/** @param {any} value */value=>value.code==='positionReplyPending');
});

test('配置重入清除玩家与旧回复，无新注册沿用基线，旧stamp拒绝写入新配置',async t=>{
  const f=fixture();t.after(f.cleanup);f.configure();f.login();f.scalars();const reply=f.position(),oldStamp=f.stamp(),before=f.player();
  f.begin();assert.equal(f.active().domain.inspect().player,null);assert.equal(reply.isCurrent(),false);
  const sequence=f.active().domain.inspect().sequence;
  assert.throws(()=>f.active().domain.reduce({state:'play',direction:'toClient',data:{name:'update_health',params:{health:1,food:1,foodSaturation:0}}},oldStamp),error('staleDomainPacket'));
  assert.equal(f.active().domain.inspect().sequence,sequence);
  f.receive('finish_configuration',{},'configuration');f.login();const next=f.player();
  assert.equal(next.scope.configurationEpoch,2);assert.equal(next.scope.dimensionEpoch,before.scope.dimensionEpoch+1);
  assert.ok(next.scope.entityRevision>before.scope.entityRevision+1);assert.equal(next.vitals.lastHealthInput,null);
  assert.equal(next.position.position.x,null);assert.equal(f.active().domain.inspect().registry.hasBaseline,true);
});

test('关闭与后继连接隔离，双Bot使用独立玩家范围和注册实例',async t=>{
  const a=fixture('a'),b=fixture('b');t.after(a.cleanup);t.after(b.cleanup);
  for(const f of [a,b]){f.configure();f.login();f.scalars();}
  const old=a.active().domain,oldStamp=a.stamp();a.session.disconnect();await a.session.whenClosed();assert.equal(a.session.connect().status,'accepted');a.configure();a.login();
  const next=a.player();assert.equal(next.scope.epoch,2);assert.equal(b.player().scope.epoch,1);
  assert.throws(()=>old.reduce({state:'play',direction:'toClient',data:{name:'position',params:{}}},oldStamp),error('staleMinecraftDomain'));
  assert.equal(a.player().position.position.x,null);assert.equal(b.player().vitals.client.health,20);
  assert.equal(old.close(100),true);assert.equal(old.inspect().disposed,true);
});

test('玩家输入访问器在读取前拒绝，原断开理由单独冻结且不进入玩家镜像',async t=>{
  const f=fixture();t.after(f.cleanup);f.configure();f.login();
  let reads=0;const raw={health:20,food:20};Object.defineProperty(raw,'foodSaturation',{get(){reads++;return 5;}});
  assert.throws(()=>f.receive('update_health',raw));assert.equal(reads,0);assert.equal(f.player().vitals.lastHealthInput,null);
  const reason={type:'string',value:'连接结束'};f.receive('kick_disconnect',{reason});reason.value='changed';
  assert.deepEqual(f.active().domain.inspect().disconnectInput,{state:'play',reason:{type:'string',value:'连接结束'}});
  assert.equal(Object.hasOwn(f.player(),'disconnectInput'),false);
});

test('终止接收资格与游戏资格分离，拒绝伪造、异步、重复及已关闭连接的输入',async t=>{
  const f=fixture();t.after(f.cleanup);f.configure();f.login();
  const domain=f.active().domain,packet={state:/** @type {const} */('play'),direction:/** @type {const} */('toClient'),data:{name:'kick_disconnect',params:{reason:{type:'string',value:'结束'}}}};
  const scope={sessionRef:'domain-a',sessionEpoch:1,configurationEpoch:1,state:/** @type {const} */('play'),isCurrent:()=>true};
  assert.throws(()=>domain.reduce(packet,f.stamp()),error('terminalInputPortRequired'));
  for(const change of [{sessionRef:'b'},{sessionEpoch:2},{configurationEpoch:2},{isCurrent:()=>false},{isCurrent:()=>Promise.resolve(true)}])
    assert.throws(()=>domain.reduceTerminal(packet,/** @type {any} */({...scope,...change})),error('staleTerminalInput'));
  const sequence=domain.inspect().sequence;
  assert.throws(()=>domain.reduce(/** @type {any} */({...packet,direction:'toServer'}),f.stamp()),error('invalidDomainDirection'));
  assert.equal(domain.inspect().sequence,sequence);assert.equal(domain.inspect().disconnectInput,null);
  domain.reduceTerminal(packet,scope);assert.deepEqual(domain.inspect().disconnectInput,{state:'play',reason:{type:'string',value:'结束'}});
  assert.throws(()=>domain.reduceTerminal(packet,scope),error('duplicateDisconnectInput'));
  domain.close(100);assert.throws(()=>domain.reduceTerminal(packet,scope),error('staleTerminalInput'));
});

test('模式事件按Java取整更新当前玩家能力，动作撤销不重建实体，其他事件不覆盖模式',async t=>{
  const f=fixture();t.after(f.cleanup);f.configure();f.login({gamemode:'creative'});f.scalars();
  f.receive('abilities',{flags:15,flyingSpeed:Math.fround(0.05),walkingSpeed:Math.fround(0.1)});
  const before=f.player();assert.equal(before.abilities.client.flying,true);
  f.receive('game_state_change',{reason:'change_game_mode',gameMode:1.5});
  assert.equal(f.player().abilities.gamemode,2);assert.equal(f.player().abilities.client.mayBuild,false);assert.equal(f.player().abilities.client.flying,false);
  assert.deepEqual(f.player().lastModeEvent,{sequence:f.active().domain.inspect().sequence,rawValue:1.5,roundedId:2,gamemode:2});
  f.receive('game_state_change',{reason:'rain_level_change',gameMode:0});assert.equal(f.player().abilities.gamemode,2);
  assert.ok(f.active().options.sessionPort.correctPosition());f.receive('game_state_change',{reason:'change_game_mode',gameMode:1});
  assert.equal(f.player().abilities.gamemode,1);assert.equal(f.player().abilities.client.instabuild,true);assert.equal(f.player().abilities.client.flying,false);
  assert.deepEqual(f.player().scope,before.scope);f.receive('game_state_change',{reason:'change_game_mode',gameMode:Infinity});
  assert.equal(f.player().abilities.gamemode,0);assert.equal(f.player().lastModeEvent?.roundedId,2147483647);
});

test('通用metadata在当前连接应用数据字段，名称、空Optional与肩膀值保持准确来源',async t=>{
  const f=fixture();t.after(f.cleanup);f.configure();f.login();
  const entries=[
    {key:1,type:'int',value:-1},{key:2,type:'optional_component',value:{type:'string',value:'名字'}},
    {key:3,type:'boolean',value:true},{key:4,type:'boolean',value:true},{key:5,type:'boolean',value:true},
    {key:7,type:'int',value:140},{key:9,type:'float',value:50},{key:10,type:'particles',value:[]},
    {key:11,type:'boolean',value:true},{key:12,type:'int',value:2},{key:13,type:'int',value:3},
    {key:15,type:'float',value:-0},{key:16,type:'int',value:-5},{key:17,type:'byte',value:-1},
    {key:18,type:'byte',value:-1},{key:19,type:'compound_tag',value:{type:'compound',value:{id:{type:'string',value:'parrot'}}}},
    {key:20,type:'compound_tag',value:{type:'compound',value:{}}},{key:9,type:'float',value:5}
  ];
  f.receive('entity_metadata',{entityId:7,metadata:entries});
  const state=f.player(),metadata=state.metadata;
  assert.equal(metadata.entries[1].value,-1);assert.equal(metadata.entries[7].value,140);
  assert.deepEqual(requireCompleteComponentDomain(metadata.entries[2].value).contents,{type:'text',text:'名字'});
  assert.equal(metadata.entries[9].value,5);assert.equal(state.vitals.client.health,5);assert.equal(state.vitals.client.food,20);
  assert.equal(state.coverage.healthInput,false);assert.equal(metadata.lastOrdinal,17);assert.equal(metadata.entries[9].source.entryOrdinal,17);
  assert.ok(Object.is(metadata.entries[15].value,-0));assert.equal(metadata.entries[18].value,-1);
  const left=/** @type {import('../src/contracts/nbt-data.js').NbtData} */(metadata.entries[19].value);
  /** @type {any} */(entries[15].value).value.id.value='changed';assert.equal(left.value.id.value,'parrot');
  f.receive('entity_metadata',{entityId:7,metadata:[{key:2,type:'optional_component',value:undefined}]});
  assert.equal(f.player().metadata.entries[2].value,null);
  f.receive('update_health',{health:100,food:4,foodSaturation:2});
  assert.equal(f.player().metadata.entries[9].value,20);assert.equal(f.player().metadata.entries[9].source.kind,'serverHealth');
});

test('复杂域解码失败发生在自身或未知实体匹配前，整包不发布前缀',async t=>{
  const f=fixture();t.after(f.cleanup);f.configure();f.login();f.scalars();
  const before=f.player();
  for(const entityId of [7,8]) {
    for(const entry of [
      {key:2,type:'optional_component',value:{type:'int',value:1}},
      {key:10,type:'particles',value:[{type:0,data:undefined}]},
      {key:19,type:'compound_tag',value:{type:'string',value:'错误'}}
    ]) {
      assert.throws(()=>f.receive('entity_metadata',{entityId,metadata:[{key:9,type:'float',value:5},entry]}));
      assert.deepEqual(f.player(),before);
    }
  }
  f.receive('entity_metadata',{entityId:8,metadata:[{key:254,type:'int',value:2}]});
  assert.deepEqual(f.player(),before);
  f.receive('entity_metadata',{entityId:7,metadata:[{key:1,type:'int',value:250},{key:9,type:'float',value:8}]});
  assert.equal(f.player().metadata.entries[1].value,250);assert.equal(f.player().vitals.client.health,8);
});

test('自身使用标志不因缺少可选回调丢弃同包后续项，物品动作保持未知',async t=>{
  const f=fixture();t.after(f.cleanup);f.configure();f.login();f.scalars();assert.equal(f.player().coverage.player,true);
  f.receive('entity_metadata',{entityId:7,metadata:[
    {key:9,type:'float',value:5},{key:1,type:'int',value:250},{key:8,type:'byte',value:1},{key:16,type:'int',value:7}
  ]});
  const state=f.player();assert.equal(state.metadata.entries[9].value,5);assert.equal(state.vitals.client.health,5);
  assert.equal(state.metadata.entries[1].value,250);assert.equal(state.metadata.entries[8].value,1);
  assert.equal(state.metadata.entries[8].source.entryOrdinal,2);assert.equal(state.metadata.entries[16].value,7);
  assert.equal(state.metadataFlags.living.requestedHand,'main');assert.equal(state.metadataFlags.living.clientUsingItem,null);
  assert.equal(state.coverage.player,true);assert.equal(f.active().domain.synchronization()?.synchronized.inventory,false);
});

test('重生bit2复制非默认数据后重置健康，Component来源复用且Compound重新隔离',async t=>{
  for(const copyFlags of [0,2,3]) {
    const f=fixture();t.after(f.cleanup);f.configure();f.login({gamemode:'creative'});f.scalars();
    f.receive('entity_update_attributes',{entityId:7,properties:[{key:'generic.max_health',value:40,modifiers:[]}]});
    f.receive('entity_metadata',{entityId:7,metadata:[
      {key:19,type:'compound_tag',value:{type:'compound',value:{id:{type:'string',value:'parrot'}}}},
      {key:17,type:'byte',value:-1},{key:18,type:'byte',value:0},
      {key:2,type:'optional_component',value:{type:'string',value:'名字'}},
      {key:1,type:'int',value:250},{key:9,type:'float',value:5}
    ]});
    const old=f.player(),previous=old.metadata;
    f.receive('respawn',{worldState:f.world({gamemode:'creative',previousGamemode:1}),copyMetadata:copyFlags});
    const next=f.player(),metadata=next.metadata;
    assert.equal(next.vitals.client.health,40);assert.equal(metadata.entries[9].value,40);
    assert.equal(metadata.entries[9].source.kind,'reset');assert.equal(metadata.entries[9].lastInput,null);
    assert.equal(next.vitals.lastHealthInput,null);assert.equal(next.coverage.player,false);assert.equal(next.position.position.x,null);
    if(copyFlags&2) {
      assert.equal(metadata.entries[1].value,250);assert.equal(metadata.entries[17].value,-1);assert.equal(metadata.entries[18].value,0);
      assert.equal(metadata.entries[2].value,previous.entries[2].value);
      assert.equal(metadata.entries[19].source.kind,'previousEntity');assert.equal(metadata.entries[19].lastInput,null);
      assert.deepEqual(metadata.entries[19].source.previous?.scope,old.scope);
      assert.equal(metadata.entries[19].source.previous?.sequence,previous.entries[19].source.sequence);
      assert.notEqual(metadata.entries[19].value,previous.entries[19].value);
      assert.deepEqual(metadata.entries[19].value,previous.entries[19].value);
      f.receive('respawn',{worldState:f.world({gamemode:'creative',previousGamemode:1}),copyMetadata:2});
      assert.deepEqual(f.player().metadata.entries[19].source.previous?.scope,next.scope);
    } else {
      assert.equal(metadata.entries[1].value,300);assert.equal(metadata.entries[17].value,0);assert.equal(metadata.entries[18].value,1);
      assert.equal(metadata.entries[2].value,null);
      assert.equal(metadata.entries[19].source.kind,'default');
    }
  }
});

test('bit2重生将0/8标志复制到新实体，领域不伪造库存或物品使用',async t=>{
  const f=fixture();t.after(f.cleanup);f.configure();f.login();f.scalars();
  f.receive('entity_metadata',{entityId:7,metadata:[{key:0,type:'byte',value:-128},{key:8,type:'byte',value:3}]});
  const before=f.player();assert.equal(before.metadataFlags.shared.fallFlying,true);
  f.receive('respawn',{worldState:f.world(),copyMetadata:2});
  const after=f.player();
  assert.equal(after.metadata.entries[0].source.kind,'previousEntity');
  assert.equal(after.metadata.entries[8].source.kind,'previousEntity');
  assert.equal(after.metadataFlags.shared.fallFlying,true);
  assert.equal(after.metadataFlags.living.requestedHand,'off');
  assert.equal(after.metadataFlags.living.clientUsingItem,null);
  assert.equal(after.coverage.player,false);assert.equal(f.active().domain.synchronization()?.synchronized.inventory,false);
  assert.notEqual(after.scope.dimensionEpoch,before.scope.dimensionEpoch);
});

test('连接消费姿态和睡眠真实回调，ZERO解释、尺寸、坐标与游戏资格来源保持独立',async t=>{
  const f=fixture();t.after(f.cleanup);f.configure();f.login();f.scalars();f.position().complete();
  const before=f.player();f.receive('entity_update_attributes',{entityId:7,properties:[{key:'generic.scale',value:2,modifiers:[]}]});
  f.receive('entity_metadata',{entityId:7,metadata:[
    {key:6,type:'pose',value:5},{key:14,type:'optional_block_pos',value:{x:7,y:64,z:-2}},{key:6,type:'pose',value:2}
  ]});
  const sleeping=f.player();assert.deepEqual(sleeping.scope,before.scope);
  assert.equal(sleeping.body.pose,2);assert.equal(sleeping.body.dimensions.height,0.20000000298023224);
  assert.equal(sleeping.body.eyePosition?.y,64.88750000298023);assert.equal(sleeping.position.position.x,7.5);
  assert.equal(sleeping.position.lastCorrection,before.position.lastCorrection);assert.equal(sleeping.coverage.position,true);
  assert.deepEqual(f.active().domain.synchronization()?.synchronized,{rules:false,world:false,player:true,position:true,inventory:false});
  f.receive('entity_metadata',{entityId:7,metadata:[{key:14,type:'optional_block_pos',value:undefined},{key:6,type:'pose',value:18}]});
  const awake=f.player();assert.equal(awake.body.pose,0);assert.equal(awake.metadata.entries[6].lastInput?.value,18);
  assert.equal(awake.body.dimensions.height,3.5999999046325684);assert.equal(awake.position.position.y,64.6875);
  f.receive('entity_update_attributes',{entityId:7,properties:[{key:'generic.scale',value:3,modifiers:[]}]});
  assert.equal(f.active().domain.playerPort.physicalPort.prepareBody().dimensions.height,5.399999618530273);
});

test('其他实体姿态不改自身，新配置和关闭后的旧身体准备端口失效',async t=>{
  const f=fixture();t.after(f.cleanup);f.configure();f.login();const before=f.player();
  f.receive('entity_metadata',{entityId:8,metadata:[{key:6,type:'pose',value:2},{key:14,type:'optional_block_pos',value:{x:1,y:64,z:1}}]});
  assert.deepEqual(f.player(),before);const domain=f.active().domain;
  f.begin();assert.throws(()=>domain.playerPort.physicalPort.prepareBody(),error('playerNotBound'));
  f.receive('finish_configuration',{},'configuration');f.login();assert.equal(f.player().body.pose,0);
  assert.equal(f.player().body.boundingBox,null);f.session.disconnect();await f.session.whenClosed();
  assert.throws(()=>domain.playerPort.physicalPort.prepareBody(),error('staleMinecraftDomain'));
});

/** @param {number} [x] @param {number} [z] */
function worldColumnPacket(x=0,z=0) {
  return {x,z,heightmaps:{type:'compound',value:{}},chunkData:Buffer.concat(Array.from({length:24},()=>Buffer.from([0x10,0,0,1,0,0,0,0]))),
    blockEntities:[],skyLightMask:[],blockLightMask:[],emptySkyLightMask:[],emptyBlockLightMask:[],skyLight:[],blockLight:[]};
}

test('重新载入且流体已回填的区段按实际格接收，末区段超界时不发布半列或观察通知',t=>{
  /** @type {number[][]} */const notified=[];
  const f=fixture('reload-fluid',true,false,false,false,undefined,undefined,undefined,(x,z)=>notified.push([x,z]));
  t.after(f.cleanup);f.configure();f.login();f.position().complete();
  const valid=worldColumnPacket();
  valid.chunkData.writeInt16BE(6544,0);
  f.receive('map_chunk',valid);
  assert.deepEqual(notified,[[0,0]]);
  const domain=f.active().domain,prior=domain.inspect().world;
  const invalid=worldColumnPacket();
  invalid.chunkData[3]=2;
  invalid.chunkData.writeInt16BE(8193,invalid.chunkData.length-8);
  assert.throws(()=>f.receive('map_chunk',invalid));
  assert.deepEqual(domain.inspect().world,prior);assert.deepEqual(notified,[[0,0]]);
});

test('方块确认保留原始记录和线序，通知排除同值纠正、批内还原与卸载区块',async t=>{
  const f=fixture('world-blocks',true);t.after(f.cleanup);f.configure();f.login();
  const port=f.active().domain.worldPort,a={x:1,y:64,z:2},b={...a,x:2};
  f.receive('map_chunk',worldColumnPacket());
  f.receive('block_change',{location:a,type:1});
  const first=port.receiveSequence();
  f.receive('block_change',{location:a,type:2});
  f.receive('multi_block_change',{chunkCoordinates:{x:0,z:0,y:4},records:[
    3*4096+0x120,4*4096+0x220,2*4096+0x120,5*4096+0x220,5*4096+0x220
  ]});
  f.receive('block_change',{location:b,type:5});
  f.receive('unload_chunk',{chunkX:0,chunkZ:0});
  f.receive('block_change',{location:a,type:3});
  assert.deepEqual(f.blockInputs.map(row=>[row.sequence,row.changes.map(c=>c.stateId)]),
    [[first,[1]],[first+1,[2]],[first+2,[3,4,2,5,5]],[first+3,[5]]]);
  assert.deepEqual(f.changedBlocks,[[{position:a,stateId:2}],[{position:b,stateId:5}]]);
});

test('当前连接归约完整区块、光照、方块变化及卸载；原始世界覆盖不替代规则和库存',async t=>{
  const f=fixture('world-domain',true);t.after(f.cleanup);f.configure();f.login();f.scalars();f.position().complete();
  const domain=f.active().domain,target={x:1,y:64,z:2},read=f.issueWorldRead();
  assert.equal(domain.worldPort.readBlock(target,read).reason,'unloaded');
  f.receive('map_chunk',worldColumnPacket());
  assert.deepEqual(domain.synchronization()?.synchronized,{rules:false,world:true,player:true,position:true,inventory:false});
  assert.equal(f.session.inspect().state,'synchronizing');
  assert.equal(domain.worldPort.readBlock(target,read).value?.stateId,1);
  f.receive('block_change',{location:target,type:2});assert.equal(domain.worldPort.readBlock(target,read).value?.stateId,2);
  f.receive('multi_block_change',{chunkCoordinates:{x:0,z:0,y:4},records:[3*4096+(1<<8)+(2<<4)]});
  assert.equal(domain.worldPort.readBlock(target,read).value?.stateId,3);
  f.receive('update_light',{chunkX:0,chunkZ:0,skyLightMask:[512n],blockLightMask:[],emptySkyLightMask:[],emptyBlockLightMask:[512n],skyLight:[Array(2048).fill(0xf2)],blockLight:[]});
  const observed=domain.worldPort.readBlock(target,read).value;assert.equal(observed?.skyLight,15);assert.equal(observed?.blockLight,0);
  f.receive('tile_entity_data',{location:target,action:1,nbtData:{type:'compound',value:{label:{type:'string',value:'标记'}}}});
  assert.equal(domain.worldPort.readBlock(target,read).value?.blockEntityInput?.nbt?.value.label.value,'标记');
  f.receive('tile_entity_data',{location:target,action:1,nbtData:undefined});
  assert.equal(domain.worldPort.readBlock(target,read).value?.blockEntityInput?.nbt?.value.label.value,'标记');
  f.receive('unload_chunk',{chunkZ:0,chunkX:0});assert.equal(domain.worldPort.readBlock(target,read).reason,'unloaded');
  assert.equal(domain.synchronization()?.synchronized.world,false);assert.equal(domain.inspect().world?.storedBytes,0);
});

test('重生、配置重入与后继连接重建世界，旧scope、stamp和读取资格不能复用',async t=>{
  const f=fixture('same-ref',true);t.after(f.cleanup);f.configure();f.login();f.position().complete();f.receive('map_chunk',worldColumnPacket());
  const domain=f.active().domain,read=f.issueWorldRead(),oldWorld=f.worlds[0],target={x:1,y:64,z:2};
  f.receive('respawn',{worldState:f.world(),copyMetadata:0});
  assert.equal(oldWorld.readPort.readBlock(target,read).reason,'stale');assert.equal(domain.worldPort.readBlock(target,read).reason,'stale');
  const next=f.issueWorldRead();assert.equal(domain.worldPort.readBlock(target,next).reason,'unloaded');
  f.position().complete();f.receive('map_chunk',worldColumnPacket());assert.equal(domain.worldPort.readBlock(target,next).reason,'stale');
  assert.equal(domain.worldPort.readBlock(target,f.issueWorldRead()).value?.stateId,1);
  const oldStamp=f.stamp(),old=f.worlds.at(-1);f.begin();assert.equal(old?.readPort.readBlock(target,next).reason,'stale');
  assert.throws(()=>domain.reduce({state:'play',direction:'toClient',data:{name:'map_chunk',params:worldColumnPacket()}},oldStamp),error('staleDomainPacket'));
  f.receive('finish_configuration',{},'configuration');f.login();const latest=f.issueWorldRead();
  assert.equal(domain.worldPort.readBlock(target,latest).reason,'unloaded');
  assert.equal(f.session.disconnect().status,'accepted');await f.session.whenClosed();
  assert.equal(f.session.inspect().state,'idle');assert.equal(f.session.connect().status,'accepted');
  f.configure();f.login();assert.equal(f.active().domain.worldPort.readBlock(target,f.issueWorldRead()).reason,'unloaded');
});

test('缺少当前biome注册表拒绝世界装配；未知与损坏区块不会发布部分替换',async t=>{
  const missing=fixture('missing-biomes',true);t.after(missing.cleanup);missing.configure(false);
  assert.throws(()=>missing.login(),error('missingWorldBiomes'));assert.equal(missing.active().domain.inspect().player,null);
  const f=fixture('chunk-integrity',true);t.after(f.cleanup);f.configure();f.login();f.position().complete();f.receive('map_chunk',worldColumnPacket());
  const prior=f.active().domain.inspect().world;
  const raw=worldColumnPacket();raw.chunkData=Buffer.concat([raw.chunkData,Buffer.from([0])]);
  assert.throws(()=>f.receive('map_chunk',raw));assert.deepEqual(f.active().domain.inspect().world,prior);
  f.receive('unload_chunk',{chunkZ:0,chunkX:0});f.receive('block_change',{location:{x:1,y:64,z:2},type:2});
  assert.equal(f.active().domain.worldPort.readBlock({x:1,y:64,z:2},f.issueWorldRead()).reason,'unloaded');
});


test('世界边界随当前连接归约，重生和重新配置清除基线与旧读取资格',async t=>{
  const a=fixture('border-domain-a',true),b=fixture('border-domain-b',true);t.after(a.cleanup);t.after(b.cleanup);
  for(const f of [a,b]){f.configure();f.login();}
  const domain=a.active().domain,old=a.issueWorldRead(),readB=b.issueWorldRead();
  assert.equal(domain.worldPort.readBorder(old).reason,'uninitialized');
  a.receive('initialize_world_border',{x:0,z:0,oldDiameter:10,newDiameter:8,speed:1000n,portalTeleportBoundary:29999984,warningBlocks:3,warningTime:7});
  assert.equal(domain.worldPort.readBorder(old).value?.diameter,10);
  assert.equal(b.active().domain.worldPort.readBorder(readB).reason,'uninitialized');
  a.clock.advanceTo(500);assert.equal(domain.worldPort.readBorder(old).value?.diameter,9);
  a.clock.advanceTo(1000);assert.equal(domain.worldPort.tickBorder(),true);assert.equal(domain.worldPort.readBorder(old).value?.status,'stationary');
  a.receive('respawn',{worldState:a.world(),copyMetadata:0});
  assert.equal(domain.worldPort.readBorder(old).reason,'stale');assert.equal(domain.worldPort.readBorder(a.issueWorldRead()).reason,'uninitialized');
  const respawned=a.issueWorldRead();
  a.receive('initialize_world_border',{x:2,z:3,oldDiameter:8,newDiameter:8,speed:0n,portalTeleportBoundary:29999984,warningBlocks:1,warningTime:2});
  assert.equal(domain.worldPort.readBorder(respawned).value?.centerX,2);
  a.begin();a.receive('finish_configuration',{},'configuration');a.login();
  assert.equal(domain.worldPort.readBorder(respawned).reason,'stale');assert.equal(domain.worldPort.readBorder(a.issueWorldRead()).reason,'uninitialized');
  assert.equal(b.active().domain.inspect().configurationEpoch,1);
});


test('建造高度外的位置保留当前维度及已加载区块依据，不能把飞行误判为世界失效',async t=>{
  const f=fixture('outside-height',true);t.after(f.cleanup);f.configure();f.login();f.scalars();f.receive('map_chunk',worldColumnPacket());
  f.position({y:3000}).complete();
  assert.equal(f.active().domain.synchronization()?.synchronized.world,true);
  assert.equal(f.active().domain.worldPort.readBlock({x:1,y:0,z:2},f.issueWorldRead()).value?.stateId,1);
});

test('实体网络镜像在真实世界绑定中生成、更新和移除，重生及配置撤销原来源',async t=>{
  const f=fixture('network-a',true),other=fixture('network-b',true);t.after(f.cleanup);t.after(other.cleanup);f.configure();f.login();other.configure();other.login();
  const params={entityId:55,objectUUID:'01234567-89ab-4cde-8123-456789abcdef',type:10,x:0.1,y:64.123,z:-0.1,yaw:-128,pitch:64,headPitch:127,objectData:0,velocity:{x:8000,y:0,z:0}};
  f.receive('spawn_entity',params);
  const port=f.active().domain.entityPort,context=f.issueWorldRead();
  assert.equal(port.readSnapshot(context).value?.entities.length,1);assert.equal(other.active().domain.inspect().entities?.entities.length,0);
  f.receive('entity_move_look',{entityId:55,dX:1,dY:-1,dZ:0,yaw:127,pitch:0,onGround:true});
  assert.deepEqual(port.readSnapshot(context).value?.entities[0].targetPosition,{x:0.100341796875,y:64.122802734375,z:-0.1});
  f.receive('entity_metadata',{entityId:55,metadata:[{key:0,type:'byte',value:1}]});
  assert.equal(port.readSnapshot(context).value?.entities[0].metadata[0].value,1);
  f.receive('entity_update_attributes',{entityId:55,properties:[{key:'generic.scale',value:2,modifiers:[]}]});
  assert.equal(/** @type {any} */(port.readSnapshot(context).value?.entities[0].attributeInput)[0].value,2);
  f.receive('entity_destroy',{entityIds:[55]});assert.equal(port.readSnapshot(context).value?.entities.length,0);
  f.receive('spawn_entity',params);
  f.receive('respawn',{worldState:f.world(),copyMetadata:0});
  assert.equal(port.readSnapshot(context).reason,'stale');assert.equal(f.active().domain.inspect().entities?.entities.length,0);
  const fresh=f.issueWorldRead();f.receive('spawn_entity',params);assert.equal(port.readSnapshot(fresh).value?.entities.length,1);
  f.configure();f.login();assert.equal(port.readSnapshot(fresh).reason,'stale');assert.equal(f.active().domain.inspect().entities?.entities.length,0);
});
test('自身网络速度不移动坐标或代替位置回复，其他实体速度不改变玩家',async t=>{
  const f=fixture('network-velocity',true);t.after(f.cleanup);f.configure();f.login();f.scalars();
  const reply=f.position(),before=f.active().domain.inspect().player?.position;assert.ok(reply&&before);
  f.receive('entity_velocity',{entityId:7,velocity:{x:8000,y:-32768,z:32767}});
  const after=f.active().domain.inspect().player?.position;assert.ok(after);
  assert.deepEqual(after.position,before.position);assert.equal(after.replyCompleted,false);assert.equal(after.sampledMonoMs,before.sampledMonoMs);
  assert.deepEqual(after.velocity,{x:1,y:-4.096,z:4.095875});assert.equal(after.lastVelocityInput?.velocity.x,1);
  reply.complete();assert.equal(f.active().domain.inspect().player?.position.replyCompleted,true);
  f.receive('entity_velocity',{entityId:999,velocity:{x:0,y:0,z:0}});
  assert.deepEqual(f.active().domain.inspect().player?.position.velocity,after.velocity);
  assert.throws(()=>f.receive('entity_velocity',{entityId:7,velocity:{x:32768,y:0,z:0}}),MinecraftDomainError);
  assert.deepEqual(f.active().domain.inspect().player?.position.velocity,after.velocity);
});

test('已装配实体工厂时，世界绑定前的实体包不能被记为已接收镜像',async t=>{
  const f=fixture('premature-entity',true);t.after(f.cleanup);f.configure();
  assert.throws(()=>f.receive('spawn_entity',{entityId:55,objectUUID:'01234567-89ab-4cde-8123-456789abcdef',type:10,x:1,y:64,z:2,yaw:0,pitch:0,headPitch:0,objectData:0,velocity:{x:0,y:0,z:0}}),value=>value instanceof MinecraftDomainError&&value.code==='entitiesNotBound');
  assert.equal(f.active().domain.inspect().entities,null);
});
test('767 载具校正要求收到时具备驾驶权，连续乘坐换座保留坐标，下车、重生和换配置后失效',async t=>{
  const f=fixture('boat-world',true,true),{options,domain}=f.active(),port=domain.entityPort;
  const wire=createPacketBoundary({state:'play',direction:'toClient',data:minecraftProtocolData});
  const username='BoatDomain';
  const protocol=createProtocolLifecycle({signal:options.context.signal,clock:f.clock,isCurrent:()=>options.sessionPort.read()!==null,
    endpoint:{host:'127.0.0.1',port:25565},username,
    clientSettings:{locale:'zh_cn',viewDistance:8,chatFlags:0,chatColors:true,skinParts:127,mainHand:1,enableTextFiltering:false,enableServerListing:true},
    sendPacket:(_packet,guard)=>{assert.equal(guard(),true);},setCompressionThreshold:()=>true,getChunkRate:()=>1,onError(){},
    onConfiguration:()=>f.begin(),onPacket:(packet,stamp)=>domain.reduce(packet,stamp)});
  t.after(async()=>{protocol.close();wire.dispose();await f.cleanup();});
  await protocol.start();
  await protocol.receive({state:'login',direction:'toClient',data:{name:'success',params:{username,uuid:offlinePlayerUuid(username),properties:[]}}});
  for(const id of synchronizedRegistryIds){
    const value=id==='minecraft:dimension_type'?{min_y:{type:'int',value:-64},height:{type:'int',value:384},logical_height:{type:'int',value:384}}:{};
    await protocol.receive({state:'configuration',direction:'toClient',data:{name:'registry_data',params:{id,
      entries:[{key:id==='minecraft:dimension_type'?'craftbody:geometry':'minecraft:entry',value:{type:'compound',value}}]}}});
  }
  await protocol.receive({state:'configuration',direction:'toClient',data:{name:'finish_configuration',params:{}}});
  await protocol.receive({state:'play',direction:'toClient',data:{name:'login',params:{entityId:7,isHardcore:false,
    worldNames:['craftbody:world'],maxPlayers:20,viewDistance:8,simulationDistance:8,reducedDebugInfo:false,
    enableRespawnScreen:true,doLimitedCrafting:false,worldState:f.world(),enforcesSecureChat:false}}});
  /** @param {Buffer} bytes */
  const receive=bytes=>protocol.receive(/** @type {import('../src/adapters/minecraft/protocolLifecycle.js').IncomingPacket} */(wire.decode(bytes)));
  const spawn=()=>receive(wire.encode({name:'spawn_entity',params:{entityId:55,objectUUID:'01234567-89ab-4cde-8123-456789abcdef',
    type:10,x:2,y:64,z:2,yaw:0,pitch:0,headPitch:0,objectData:0,velocity:{x:0,y:0,z:0}}}));
  /** @param {number[]} passengers */
  const board=passengers=>receive(wire.encode({name:'set_passengers',params:{entityId:55,passengers}}));
  const params={x:2.125,y:64.75,z:-2.5,yaw:91.125,pitch:-1.25};
  const bytes=wire.encode({name:'vehicle_move',params});
  assert.equal(bytes[0],0x31);assert.equal(bytes.length,33);
  await spawn();await receive(bytes);await board([7]);
  const driver=port.boatControl(),ride=port.passenger()?.ride;
  assert.ok(driver&&ride);assert.equal(port.vehicleCorrection(),null);
  await receive(bytes);
  const first=port.vehicleCorrection();
  assert.ok(first&&Object.isFrozen(first));assert.equal(first.ride,ride);assert.notEqual(ride,driver);
  assert.deepEqual(first,{ride,sequence:domain.inspect().sequence,...params});
  assert.equal(port.readClientSnapshot(f.issueWorldRead()).value?.entities[0].position,null);
  assert.deepEqual(port.readSnapshot(f.issueWorldRead()).value?.entities[0].targetPosition,{x:2,y:64,z:2});
  await board([7]);assert.equal(port.vehicleCorrection(),first);
  await receive(bytes);
  const repeated=port.vehicleCorrection();
  assert.ok(repeated&&repeated!==first&&repeated.sequence>first.sequence);
  await board([88,7]);assert.equal(port.boatControl(),null);assert.equal(port.vehicleCorrection(),null);
  await board([7,88]);await board([7]);
  assert.equal(port.passenger()?.ride,ride);assert.notEqual(port.boatControl(),driver);
  assert.equal(port.vehicleCorrection(),repeated);assert.notEqual(port.vehicleCorrection()?.ride,port.boatControl());
  await board([88,7]);await receive(bytes);
  const unassigned=domain.inspect().sequence;
  assert.equal(port.vehicleCorrection(),null);
  await board([7]);assert.equal(port.passenger()?.ride,ride);
  assert.deepEqual(port.vehicleCorrection(),{ride,sequence:unassigned,unresolved:true});
  await receive(bytes);assert.equal(port.vehicleCorrection()?.ride,ride);
  await board([]);await board([7]);
  assert.notEqual(port.passenger()?.ride,ride);assert.equal(port.vehicleCorrection(),null);
  await receive(bytes);assert.equal(port.vehicleCorrection()?.ride,port.passenger()?.ride);
  await protocol.receive({state:'play',direction:'toClient',data:{name:'respawn',params:{worldState:f.world(),copyMetadata:0}}});
  assert.equal(port.boatControl(),null);assert.equal(port.vehicleCorrection(),null);
  await spawn();await board([7]);assert.equal(port.vehicleCorrection(),null);
  await receive(bytes);assert.ok(port.vehicleCorrection());
  f.controlledReady();
  await protocol.receive({state:'play',direction:'toClient',data:{name:'start_configuration',params:{}}});
  assert.equal(port.boatControl(),null);assert.equal(port.vehicleCorrection(),null);
});

test('同名普通对象不能代替本次连接中正在接收的载具校正包',t=>{
  const f=fixture('boat-stamp',true,true);t.after(f.cleanup);f.configure();f.login();
  f.receive('spawn_entity',{entityId:55,objectUUID:'01234567-89ab-4cde-8123-456789abcdef',type:10,x:2,y:64,z:2,
    yaw:0,pitch:0,headPitch:0,objectData:0,velocity:{x:0,y:0,z:0}});
  f.receive('set_passengers',{entityId:55,passengers:[7]});
  const port=f.active().domain.entityPort;assert.ok(port.boatControl());
  assert.throws(()=>f.receive('vehicle_move',{x:0,y:0,z:0,yaw:0,pitch:0}),
    value=>value instanceof ProtocolLifecycleError&&value.code==='foreignPacketStamp');
  assert.equal(port.vehicleCorrection(),null);
});

test('连接领域使用当前客户端碰撞，重生和重新配置撤销身体来源',async t=>{
  const f=fixture('client-domain',true,true);t.after(f.cleanup);f.configure();f.login();
  f.receive('spawn_entity',{entityId:55,objectUUID:'01234567-89ab-4cde-8123-456789abcdef',type:10,x:2,y:64,z:2,yaw:0,pitch:0,headPitch:0,objectData:0,velocity:{x:0,y:0,z:0}});
  const port=f.active().domain.entityPort,context=f.issueWorldRead(),bounds={minX:0,minY:60,minZ:0,maxX:5,maxY:70,maxZ:5};
  assert.equal(port.readCollisions(bounds,context).shapes?.length,1);
  f.receive('entity_teleport',{entityId:55,x:3,y:64,z:2,yaw:0,pitch:0,onGround:false});
  assert.equal(port.readClientSnapshot(context).value?.entities[0].position?.x,2);
  assert.throws(()=>port.tickClient(context),error('staleEntityTick'));
  assert.equal(port.readClientSnapshot(context).value?.entities[0].position?.x,2);
  f.clientTicks.add(context);port.tickClient(context);f.clientTicks.delete(context);
  assert.equal(port.readClientSnapshot(context).value?.entities[0].position?.x,2.1);
  assert.throws(()=>port.tickClient(context),error('staleEntityTick'));
  assert.throws(()=>port.tickClient({...context}),value=>value instanceof MinecraftDomainError&&value.code==='staleEntityTick');
  const read=port.readCollisions(bounds,context);f.receive('respawn',{worldState:f.world(),copyMetadata:0});
  assert.equal(read.isCurrent(),false);assert.equal(port.readClientSnapshot(context).reason,'stale');
  assert.equal(port.readClientSnapshot(f.issueWorldRead()).value?.entities.length,0);
  f.configure();f.login();assert.equal(port.readClientSnapshot(context).reason,'stale');
});

test('当前连接的流体高度与接触计算绑定实际区块，重生撤销旧环境资格',async t=>{
  const f=fixture('fluid-domain',true,false,true),other=fixture('fluid-other',true,false,true);t.after(f.cleanup);t.after(other.cleanup);
  f.configure();f.login();other.configure();other.login();
  const empty={heightmaps:{type:'compound',value:{}},chunkData:Buffer.concat(Array.from({length:24},()=>Buffer.from([0,0,0,0,0,0,0,0]))),
    blockEntities:[],skyLightMask:[],blockLightMask:[],emptySkyLightMask:[],emptyBlockLightMask:[],skyLight:[],blockLight:[]};
  for(const x of [-1,0])for(const z of [-1,0])f.receive('map_chunk',{...empty,x,z});
  const context=f.issueWorldRead(),port=f.active().domain.worldPort;
  const water=Array.from({length:26684},(_,id)=>id).find(id=>minecraftBlockMotion.stateById(id).fluid?.typeId===2);assert.notEqual(water,undefined);
  const flowing=Array.from({length:26684},(_,id)=>id).find(id=>minecraftBlockMotion.stateById(id).fluid?.typeId===1&&minecraftBlockMotion.stateById(id).fluid?.amount===2);assert.notEqual(flowing,undefined);
  f.receive('block_change',{location:{x:1,y:64,z:2},type:water});f.receive('block_change',{location:{x:2,y:64,z:2},type:flowing});
  const read=port.readFluid({x:1,y:64,z:2},context);assert.equal(read.cell?.height,Math.fround(8/9));assert.deepEqual(read.cell?.flow,{x:1,y:0,z:0});
  assert.equal(other.active().domain.worldPort.readFluid({x:1,y:64,z:2},other.issueWorldRead()).reason,'unloaded');
  const input={bounds:{minX:.7,minY:64,minZ:1.7,maxX:1.3,maxY:65.8,maxZ:2.3},velocity:{x:0,y:0,z:0},fluidTypeIds:[1,2],flowFactor:.014,pushAllowed:true,player:true};
  const selected=port.readFluidContact(input,context);assert.equal(selected.touching,true);assert.deepEqual(selected.velocity,{x:.014,y:0,z:0});
  f.receive('respawn',{worldState:f.world(),copyMetadata:0});assert.equal(read.isCurrent(),false);assert.equal(selected.isCurrent(),false);assert.equal(port.readFluid({x:1,y:64,z:2},context).reason,'stale');
  assert.equal(port.readFluid({x:1,y:64,z:2},f.issueWorldRead()).reason,'unloaded');
});

test('服务器标签在配置末次替换、游戏更新与双Bot来源中只读发布',async t=>{
  const f=fixture('tags-domain',true),other=fixture('tags-other',true);t.after(f.cleanup);t.after(other.cleanup);f.begin();
  for(const id of synchronizedRegistryIds){const value=id==='minecraft:dimension_type'?{min_y:{type:'int',value:-64},height:{type:'int',value:384},logical_height:{type:'int',value:384}}:{};
    f.receive('registry_data',{id,entries:[{key:id==='minecraft:dimension_type'?'craftbody:geometry':'minecraft:entry',value:{type:'compound',value}}]},'configuration');}
  const tags=/** @param {number[]} entries */entries=>({tags:[{tagType:'minecraft:fluid',tags:[{tagName:'minecraft:water',entries}]}]});
  f.receive('tags',tags([1,2]),'configuration');f.receive('tags',tags([2,2,-1,2147483647]),'configuration');f.receive('finish_configuration',{},'configuration');f.login();other.configure();other.login();
  const context=f.issueWorldRead(),port=f.active().domain.worldPort,request={registryRef:'minecraft:fluid',tagRef:'minecraft:water'},first=port.readTag(request,context);
  assert.deepEqual(first.value?.memberIds,[2]);assert.deepEqual(first.value?.memberRefs,['minecraft:water']);assert.equal(first.isCurrent(),true);
  assert.equal(other.active().domain.worldPort.readTag(request,other.issueWorldRead()).reason,'uninitialized');
  const before=f.player();f.receive('tags',tags([1,2]));assert.equal(first.isCurrent(),false);assert.deepEqual(port.readTag(request,context).value?.memberIds,[1,2]);assert.deepEqual(f.player(),before);
  const current=port.readTag(request,context);f.receive('respawn',{worldState:f.world(),copyMetadata:0});assert.equal(current.isCurrent(),false);
  assert.equal(port.readTag(request,context).reason,'stale');assert.deepEqual(port.readTag(request,f.issueWorldRead()).value?.memberIds,[1,2]);assert.notEqual(f.session.inspect().state,'ready');
  f.configure();f.login();assert.deepEqual(port.readTag(request,f.issueWorldRead()).value?.memberIds,[1,2]);
  f.receive('tags',{tags:[]});assert.deepEqual(port.readTag(request,f.issueWorldRead()).value?.memberIds,[]);
});
test('标签归约失败撤销旧规则读取，配置重建后恢复当前范围',async t=>{
  const f=fixture('tags-failure',true);t.after(f.cleanup);f.configure();f.login();
  const request={registryRef:'minecraft:fluid',tagRef:'minecraft:water'},port=f.active().domain.worldPort,context=f.issueWorldRead();
  f.receive('tags',{tags:[{tagType:'minecraft:fluid',tags:[{tagName:'minecraft:water',entries:[2]}]}]});const prior=port.readTag(request,context);assert.deepEqual(prior.value?.memberIds,[2]);
  assert.throws(()=>f.receive('tags',{tags:[{tagType:'craftbody:missing',tags:[]}]}));assert.equal(prior.isCurrent(),false);assert.equal(port.readTag(request,context).reason,'reductionFailed');
  f.configure();f.login();assert.deepEqual(port.readTag(request,f.issueWorldRead()).value?.memberIds,[2]);
});

test('玩家46槽与光标由真正window_items建立；非空缺少ItemStack领域时保持未知',async t=>{
  const f=fixture('inventory-domain',false,false,false,true);t.after(f.cleanup);f.configure();f.login();f.scalars();
  const inv=f.active().domain.inventoryPort;
  assert.equal(inv.snapshot().complete,false);assert.equal(f.active().domain.synchronization()?.synchronized.inventory,false);
  const empty=()=>({itemCount:0}),items=Array.from({length:46},empty);
  f.receive('window_items',{windowId:4,stateId:7,items:[],carriedItem:empty()});
  assert.equal(inv.snapshot().lastFullSequence,null);
  f.receive('held_item_slot',{slot:6});assert.equal(inv.snapshot().selected,6);
  f.receive('window_items',{windowId:0,stateId:32767,items,carriedItem:empty()});
  assert.equal(inv.snapshot().complete,true);assert.equal(inv.snapshot().selected,6);
  assert.equal(f.active().domain.synchronization()?.synchronized.inventory,true);
  assert.equal(f.active().domain.synchronization()?.synchronized.rules,false);
  assert.notEqual(f.session.inspect().state,'ready');
  f.receive('set_slot',{windowId:254,stateId:0,slot:36,item:{itemCount:1,itemId:2,addedComponentCount:0,removedComponentCount:0,components:[],removeComponents:[]}});
  assert.equal(inv.snapshot().slots[8]?.kind,'unresolved');assert.equal(inv.snapshot().complete,false);
  f.receive('set_slot',{windowId:0,stateId:0,slot:8,item:empty()});
  assert.equal(inv.snapshot().complete,true);assert.equal(inv.snapshot().stateId,0);
});

test('玩家库存按重生和配置代次隔离，另一Bot完整窗口不受影响',async t=>{
  const a=fixture('inventory-A',false,false,false,true),b=fixture('inventory-B',false,false,false,true);
  t.after(a.cleanup);t.after(b.cleanup);a.configure();b.configure();a.login();b.login();
  const full={windowId:0,stateId:1,items:Array.from({length:46},()=>({itemCount:0})),carriedItem:{itemCount:0}};
  a.receive('window_items',full);b.receive('window_items',full);
  const old=a.active().domain.inventoryPort.snapshot();
  a.receive('respawn',{worldState:a.world(),copyMetadata:0});
  assert.equal(a.active().domain.inventoryPort.snapshot().complete,false);
  assert.equal(a.active().domain.synchronization()?.synchronized.inventory,false);
  assert.equal(b.active().domain.inventoryPort.snapshot().complete,true);
  a.receive('window_items',full);
  assert.equal(a.active().domain.inventoryPort.snapshot().complete,true);
  a.begin();assert.equal(a.active().domain.inspect().inventory,null);
  assert.equal(b.active().domain.inventoryPort.snapshot().complete,true);
  assert.equal(old.complete,true);
});

test('非玩家窗口不取代46槽来源，并阻断外部菜单期间陈旧的玩家库存ready',async t=>{
  const f=fixture('external-window',false,false,false,true);t.after(f.cleanup);f.configure();f.login();
  const full={windowId:0,stateId:2,items:Array.from({length:46},()=>({itemCount:0})),carriedItem:{itemCount:0}};
  f.receive('window_items',full);assert.equal(f.active().domain.synchronization()?.synchronized.inventory,true);
  f.receive('window_items',{windowId:7,stateId:1,items:[{itemCount:0}],carriedItem:{itemCount:1,itemId:2,addedComponentCount:0,removedComponentCount:0,components:[],removeComponents:[]}});
  assert.equal(f.active().domain.inspect().inventory?.externalWindowId,7);
  assert.equal(f.active().domain.synchronization()?.synchronized.inventory,false);
  f.receive('set_slot',{windowId:255,stateId:3,slot:-1,item:{itemCount:0}});
  assert.equal(f.active().domain.synchronization()?.synchronized.inventory,false);
  f.receive('window_items',{...full,stateId:4});assert.equal(f.active().domain.synchronization()?.synchronized.inventory,true);
});

test('真实自身装备入口读取服务器确认的快捷栏与护甲槽，未知ItemStack不开放装备完整状态',async t=>{
  const f=fixture('equipment-domain',false,false,false,true);t.after(f.cleanup);f.configure();f.login();
  f.receive('held_item_slot',{slot:1});
  /** @type {Record<string,unknown>[]} */const items=Array.from({length:46},()=>({itemCount:0}));
  items[37]={itemCount:1,itemId:2,addedComponentCount:0,removedComponentCount:0,components:[],removeComponents:[]};f.receive('window_items',{windowId:0,stateId:1,items,carriedItem:{itemCount:0}});
  let observed=f.active().domain.inventoryPort.equipment();
  assert.equal(observed.status,'partial');assert.equal(observed.slots?.main?.slot,37);
  assert.equal(observed.slots?.main?.item.reason,'itemStackUnavailable');
  f.receive('set_slot',{windowId:0,stateId:2,slot:37,item:{itemCount:0}});
  observed=f.active().domain.inventoryPort.equipment();assert.equal(observed.status,'complete');
  assert.equal(observed.slots?.main?.item.kind,'empty');
  f.receive('respawn',{worldState:f.world(),copyMetadata:0});
  assert.equal(f.active().domain.inventoryPort.equipment().status,'unknown');
});

test('重生复制回调失败后撤销新旧实体、库存和世界，所有者不能恢复旧代次',async t=>{
  /** @type {number[]} */const calls=[];
  /** @type {number[]} */const releasedWorlds=[];
  /** @type {number[]} */const releasedInventory=[];
  const f=fixture('inventory-respawn-failure',true,false,false,true,(_scope,receipt)=>{
    calls.push(receipt.entry.key);
    return receipt.entry.source.kind!=='previousEntity'||receipt.entry.key!==8;
  },rev=>releasedWorlds.push(rev),rev=>releasedInventory.push(rev));
  t.after(f.cleanup);f.configure();f.login();f.scalars();
  f.receive('window_items',{windowId:0,stateId:0,items:Array.from({length:46},()=>({itemCount:0})),carriedItem:{itemCount:0}});
  assert.equal(f.active().domain.inspect().inventory?.complete,true);
  f.receive('entity_metadata',{entityId:7,metadata:[{key:0,type:'byte',value:8},{key:8,type:'byte',value:3}]});
  const oldWorld=f.worlds[0];assert.ok(oldWorld);
  assert.throws(()=>f.receive('respawn',{worldState:f.world(),copyMetadata:2}),
    value=>value instanceof PlayerStateError&&value.code==='metadataCallbackFailed');
  const domain=f.active().domain,inspection=domain.inspect();
  assert.deepEqual(calls,[0,8,0,8]);
  assert.equal(inspection.player,null);assert.equal(inspection.world,null);
  assert.equal(inspection.entities,null);assert.equal(inspection.inventory,null);
  assert.equal(domain.synchronization(),null);
  assert.equal(f.worlds.length,2);
  assert.deepEqual(releasedWorlds,[oldWorld.binding.worldRevision+1,oldWorld.binding.worldRevision]);
  assert.deepEqual(releasedInventory,[2,1]);
  assert.throws(()=>domain.inventoryPort.snapshot(),error('inventoryNotBound'));
  assert.throws(()=>domain.playerPort.snapshot(),error('playerNotBound'));
  assert.throws(()=>f.receive('update_health',{health:20,food:20,foodSaturation:5}),error('playerNotBound'));
  assert.deepEqual(calls,[0,8,0,8]);
});

test('真实packetBoundary窗口/增量经当前domain工厂解析三ID，未知双向降级及respawn旧decoder失效',async t=>{
 const boundary=createPacketBoundary({state:'play',direction:'toClient',...inventoryWireFixture()});t.after(()=>boundary.dispose());
 const f=fixture('real-slot-wire',false,false,false,true);t.after(f.cleanup);f.configure();f.login();
 /** @param {number} value */function vi(value){let bits=value>>>0;const out=[];do{const next=bits&127;bits>>>=7;out.push(bits?next|128:next);}while(bits);return Buffer.from(out);}
 /** @param {number} id @param {number} count */const wireSlot=(id,count)=>Buffer.concat([vi(count),vi(id),vi(0),vi(0)]);
 /** @param {Buffer} bytes */function receiveWire(bytes){const packet=boundary.decode(bytes);return f.active().domain.reduce({...packet,state:'play',direction:'toClient'},f.stamp('play'));}
 const items=Array.from({length:46},()=>Buffer.from([0]));items[36]=wireSlot(1,1);items[37]=wireSlot(993,128);items[38]=wireSlot(766,2147483647);
 const full=Buffer.concat([Buffer.from([0x13,0,1,46]),...items,wireSlot(766,2147483647)]);receiveWire(full);
 const inv=f.active().domain.inventoryPort;assert.equal(inv.snapshot().complete,true);assert.equal(f.active().domain.synchronization()?.synchronized.inventory,true);assert.equal(/** @type {any} */(inv.snapshot().slots[37]?.value).count,128);assert.equal(/** @type {any} */(inv.snapshot().cursor?.value).count,2147483647);assert.equal(inv.equipment().status,'complete');
 receiveWire(Buffer.concat([Buffer.from([0x15,0,2,0,36]),wireSlot(2,1)]));assert.equal(inv.snapshot().slots[36]?.kind,'unresolved');assert.equal(f.active().domain.synchronization()?.synchronized.inventory,false);
 receiveWire(Buffer.concat([Buffer.from([0x15,0,3,0,36]),wireSlot(993,128)]));assert.equal(inv.snapshot().complete,true);assert.equal(/** @type {any} */(inv.equipment().slots?.main?.item.value).id,'minecraft:ender_pearl');
 const captured=f.inventoryDecoders[0];assert.ok(captured);const raw={itemCount:1,itemId:1,addedComponentCount:0,removedComponentCount:0,components:[],removeComponents:[]};assert.throws(()=>captured(raw));
 f.receive('respawn',{worldState:f.world(),copyMetadata:0});assert.equal(f.inventoryDecoders.length,2);assert.throws(()=>captured(raw));assert.equal(inv.snapshot().complete,false);receiveWire(full);assert.equal(inv.snapshot().complete,true);assert.throws(()=>captured(raw));
});

 test('真实网络removal mapper经packet/domain/wrapper成栈，unknown双向切换',async t=>{
 const boundary=createPacketBoundary({state:'play',direction:'toClient',...inventoryWireFixture()});t.after(()=>boundary.dispose());
 const f=fixture('real-removal-wire',false,false,false,true);t.after(f.cleanup);f.configure();f.login();
 /** @param {Buffer} bytes */function receive(bytes){const packet=boundary.decode(bytes);f.active().domain.reduce({...packet,state:'play',direction:'toClient'},f.stamp('play'));return packet;}
 const slots=Array.from({length:46},()=>Buffer.from([0]));slots[36]=Buffer.from('80010100020101','hex');
 receive(Buffer.concat([Buffer.from([0x13,0,1,46]),...slots,Buffer.from('800101000105','hex')]));
 const inv=f.active().domain.inventoryPort;assert.equal(inv.snapshot().complete,true);
 const main=/** @type {any} */(inv.snapshot().slots[36]?.value);assert.equal(main.count,128);assert.equal(main.components.some((/** @type {any} */e)=>e.type==='minecraft:max_stack_size'),false);assert.equal(main.patch.length,1);
 assert.equal(/** @type {any} */(inv.snapshot().cursor?.value).patch.length,0);
 const packet=receive(Buffer.from('1500020024800101000105','hex'));assert.equal(/** @type {any} */(packet.data.params).item.removeComponents[0].type,'custom_name');assert.equal(/** @type {any} */(inv.snapshot().slots[36]?.value).components.length,6);
 receive(Buffer.from('1500030024800101000102','hex'));assert.equal(inv.snapshot().complete,false);
 receive(Buffer.from('1500040024800101000101','hex'));assert.equal(inv.snapshot().complete,true);assert.equal(inv.equipment().status,'complete');
 const old=f.inventoryDecoders[0];assert.ok(old);f.receive('respawn',{worldState:f.world(),copyMetadata:0});assert.throws(()=>old({itemCount:128,itemId:1,addedComponentCount:0,removedComponentCount:1,components:[],removeComponents:[{type:'max_stack_size'}]}));
});

test('真实网络max addition含0及signed两端，经mapper/domain库存保真',async t=>{
 const boundary=createPacketBoundary({state:'play',direction:'toClient',...inventoryWireFixture()});t.after(()=>boundary.dispose());
 const f=fixture('real-max-wire',false,false,false,true);t.after(f.cleanup);f.configure();f.login();
 /** @param {Buffer} bytes */function receive(bytes){const packet=boundary.decode(bytes);f.active().domain.reduce({...packet,state:'play',direction:'toClient'},f.stamp('play'));return packet;}
 const slots=Array.from({length:46},()=>Buffer.from([0]));slots[36]=Buffer.from('80010101000100','hex');
 receive(Buffer.concat([Buffer.from([0x13,0,1,46]),...slots,Buffer.from([0])]));const inv=f.active().domain.inventoryPort;assert.equal(inv.snapshot().complete,true);
 /** @type {[string,number][]} */const cases=[['80010101000100',0],['80010101000164',100],['8001010100018080808008',-2147483648],['800101010001ffffffff07',2147483647],['800101020001020103',3],['8001010101016401',1]];
 let state=2;for(const [hex,expected] of cases){const packet=receive(Buffer.concat([Buffer.from([0x15,0,state++,0,36]),Buffer.from(hex,'hex')]));const value=/** @type {any} */(inv.snapshot().slots[36]?.value);assert.equal(value.count,128);assert.equal(value.components.find((/** @type {any} */e)=>e.type==='minecraft:max_stack_size')?.value??1,expected);assert.equal(packet.data.params.item.components[0].type,'max_stack_size');assert.equal(inv.snapshot().complete,true);}
 // 未支持addition在本夹具按type拒绝，不能void假解析payload。
 assert.throws(()=>boundary.decode(Buffer.from('1500090024800101000200','hex')));
 receive(Buffer.from('15000a00248001020000','hex'));assert.equal(inv.snapshot().complete,false);
 receive(Buffer.from('15000b002480010101000100','hex'));assert.equal(inv.snapshot().complete,true);
 const old=f.inventoryDecoders[0];assert.ok(old);f.receive('respawn',{worldState:f.world(),copyMetadata:0});assert.throws(()=>old({itemCount:128,itemId:1,addedComponentCount:1,removedComponentCount:0,components:[{type:'max_stack_size',data:0}],removeComponents:[]}));
});
