import { PassThrough, Writable } from 'node:stream';
import { compilePublishedPlayerSchema } from '../../../tests/helpers/publishedPlayerSchema.js';
import { createPlayerApplication, getPlayerToolSpecs } from '../../../src/application/playerTools.js';
import { createPlayerObservations } from '../../../src/adapters/minecraft/playerObservation.js';
import { createMcpStdioServer } from '../../../src/adapters/mcp/stdio.js';
import { createContextFactory } from '../../../src/application/actionContext.js';
import { createOperationScope } from '../../../src/application/operationScope.js';
import { createActionQueue } from '../../../src/scheduler/actionQueue.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:net';
import protocol from 'minecraft-protocol';
import minecraftData from 'minecraft-data';
import { createMinecraftConnectionDriver } from '../../../src/adapters/minecraft/minecraftConnectionDriver.js';
import {createNetworkItemSources} from '../../../src/adapters/minecraft/networkItemSources.js';
import { createPacketBoundary } from '../../../src/adapters/minecraft/packetBoundary.js';
import { minecraftProtocolData } from '../../../src/adapters/minecraft/protocolData.js';
import { createWireEncoder } from '../../../src/adapters/minecraft/wireEncoder.js';
import { createFrameTransport } from '../../../src/adapters/minecraft/frameTransport.js';
import { createMonotonicClock } from '../../../src/sessions/clock.js';
import { createBotSession } from '../../../src/sessions/botSession.js';
import { createSendGuard } from '../../../src/sessions/sendGuard.js';
import { createPlayerPosition } from '../../../src/world/playerPosition.js';
import { playerPositionInput } from '../../../src/adapters/minecraft/playerPositionInput.js';
import { createMinecraftDomain } from '../../../src/adapters/minecraft/minecraftDomain.js';
import { createPlayerEntity } from '../../../src/world/playerEntity.js';
import { createPlayerInventory } from '../../../src/inventory/playerInventory.js';
import { createChunkWorld } from '../../../src/world/chunkWorld.js';
import { createMinecraftBlockRules } from '../../../src/adapters/minecraft/blockRulesInput.js';
import { createBlockCollisionQuery } from '../../../src/physics/blockCollisionQuery.js';
import { createVoxelMovementResolver } from '../../../src/physics/voxelMovementResolver.js';
import { createWorldMovementQuery } from '../../../src/physics/worldMovementQuery.js';
import { createEntityNetworkStore } from '../../../src/world/entityNetworkStore.js';
import { createEntityClientStore } from '../../../src/physics/entityClientStore.js';
import { createEntityCollisionQuery } from '../../../src/physics/entityCollisionQuery.js';
import { minecraftEntityMath,minecraftShulkerSupplier } from '../../../src/adapters/minecraft/entityCollisionData.js';
import { minecraftEntityTypes } from '../../../src/adapters/minecraft/entityTypeData.js';
import { minecraftBlockMotion } from '../../../src/adapters/minecraft/blockMotionData.js';
import { createFluidEnvironmentQuery } from '../../../src/physics/fluidEnvironmentQuery.js';

const data=minecraftData('1.21.1');
const borderReference=JSON.parse(readFileSync(new URL('../../../tests/fixtures/world-border-java-1.21.1.json',import.meta.url),'utf8'));
const clientSettings={locale:'zh_cn',viewDistance:8,chatFlags:0,chatColors:true,skinParts:127,mainHand:1,enableTextFiltering:false,enableServerListing:true};
function deferred() {let resolve,reject;const promise=new Promise((done,fail)=>{resolve=done;reject=fail;});void promise.catch(()=>{});return {promise,resolve,reject};}
function createBoundary(state,direction,slotSources) {return createPacketBoundary({state,direction,data,slotSources,createDeserializer:settings=>{const parser=protocol.createDeserializer(settings);return {parsePacketBuffer:bytes=>parser.parsePacketBuffer(bytes),destroy:()=>parser.destroy()};}});}
function joinWorld() {return {entityId:7,isHardcore:false,worldNames:['minecraft:overworld'],maxPlayers:20,viewDistance:8,simulationDistance:8,reducedDebugInfo:false,enableRespawnScreen:true,doLimitedCrafting:false,worldState:{dimension:0,name:'minecraft:overworld',hashedSeed:0n,gamemode:'survival',previousGamemode:255,isDebug:false,isFlat:false,death:undefined,portalCooldown:0},enforcesSecureChat:false};}

async function harness({loginDisconnect=false,actualDomain=false,withWorld=false,withEntityClient=false,withFluids=false,withTags=false,withInventory=false,withItemSources=false,ownBoundary=false,onProjection}={}) {
  const blockRules=withWorld?createMinecraftBlockRules({version:data.version,blocks:data.blocksArray,collisionShapes:data.blockCollisionShapes}):undefined;
  const clock=createMonotonicClock();const failures=[];const peers=new Map();const accepted=new Map();
  const server=createServer(socket=>{
    // 本地对端逐帧同步时，下一帧不等待前一帧的 TCP 延迟确认。
    socket.setNoDelay(true);
    socket.on('error',()=>{});
    const boundaries=new Map();const encoders=new Map();const packets=[];const signals=new Map();
    let state='handshaking';let username;let batches=0;
    const getBoundary=()=>{if(!boundaries.has(state))boundaries.set(state,createBoundary(state,'toServer'));return boundaries.get(state);};
    const when=name=>{if(packets.some(packet=>packet.name===name))return Promise.resolve(packets.find(packet=>packet.name===name));if(!signals.has(name))signals.set(name,deferred());return signals.get(name).promise;};
    const frame=createFrameTransport({clock,packetTimeoutMs:3000,onError:error=>{failures.push(error);socket.destroy();for(const signal of signals.values())signal.reject(error);},onPacket:async bytes=>{
      const {data:packet}=getBoundary().decode(bytes);packets.push(packet);signals.get(packet.name)?.resolve(packet);
      if(packet.name==='set_protocol'){assert.equal(packet.params.protocolVersion,767);assert.equal(packet.params.serverHost,'127.0.0.1');assert.equal(packet.params.serverPort,endpoint.port);state='login';}
      else if(packet.name==='login_start'){
        username=packet.params.username;peers.set(username,peer);accepted.get(username)?.resolve(peer);
        if(loginDisconnect){
          const prefix=[];
          if(loginDisconnect==='compressed'){prefix.push(await encode('login','compress',{threshold:0}));frame.setCompressionThreshold(0);}
          socket.end(Buffer.concat([...prefix,await encode('login','disconnect',{reason:'{"text":"登录结束"}'})]));return;
        }
        socket.write(await encode('login','compress',{threshold:0}));frame.setCompressionThreshold(0);
        socket.write(await encode('login','success',{uuid:'01234567-89ab-4cde-8123-456789abcdef',username,properties:[],strictErrorHandling:true}));
      } else if(packet.name==='login_acknowledged'||packet.name==='configuration_acknowledged')state='configuration';
      else if(packet.name==='settings'){
        batches++;
        const registryPackets=[];
        if(actualDomain) {
          for(const id of ['minecraft:wolf_variant','minecraft:painting_variant','minecraft:dimension_type',...(withWorld?['minecraft:worldgen/biome']:[])]) {
            const value=id==='minecraft:dimension_type'?{min_y:{type:'int',value:-64},height:{type:'int',value:384},logical_height:{type:'int',value:384}}:{};
            registryPackets.push(await encode('configuration','registry_data',{id,entries:[{key:id==='minecraft:dimension_type'?'minecraft:overworld':'minecraft:entry',value:{type:'compound',value}}]}));
          }
        }else registryPackets.push(await encode('configuration','registry_data',{id:'minecraft:test',entries:[{key:'minecraft:entry',value:{type:'compound',value:{text:{type:'string',value:'规则\0😀'}}}}]}));
        if(withTags){
          const tags=entries=>({tags:[{tagType:'minecraft:fluid',tags:[{tagName:'minecraft:water',entries}]},{tagType:'minecraft:worldgen/biome',tags:[{tagName:'craftbody:category',entries:[0,0,-1,1]}]}]});
          if(username==='Alice')registryPackets.push(await encode('configuration','tags',tags([1,2])));
          registryPackets.push(await encode('configuration','tags',tags(username==='Alice'?(batches===1?[2,2,-1,2147483647]:[1,2]):[1])));
        }
        socket.write(Buffer.concat([
          await encode('configuration','select_known_packs',{packs:[{namespace:'minecraft',id:'core',version:'1.21.1'}]}),
          ...registryPackets,
          await encode('configuration','finish_configuration')
        ]));
      } else if(packet.name==='select_known_packs')assert.deepEqual(packet.params.packs,[]);
      else if(packet.name==='finish_configuration'){
        state='play';
        socket.write(Buffer.concat([
          await encode('play','login',joinWorld()),
          ...(actualDomain?[await encode('play','abilities',{flags:0,flyingSpeed:Math.fround(0.05),walkingSpeed:Math.fround(0.1)}),await encode('play','update_health',{health:20,food:20,foodSaturation:5})]:[]),
          await encode('play','position',{x:1,y:64,z:-2,yaw:90,pitch:0,flags:{_value:0},teleportId:batches}),
          await encode('play','window_items',{windowId:0,stateId:batches,items:withInventory?Array.from({length:46},()=>({itemCount:0})):[],carriedItem:{itemCount:0}})
        ]));
      }
    }});
    async function encode(packetState,name,params={}) {
      if(!encoders.has(packetState))encoders.set(packetState,createWireEncoder({types:{...data.protocol.types,...data.protocol[packetState].toClient.types},root:'packet'}));
      return frame.encode(encoders.get(packetState).encode({name,params}));
    }
    const peer={socket,frame,packets,when,sendRaw:async body=>socket.write(await frame.encode(body)),send:async(packetState,name,params)=>socket.write(await encode(packetState,name,params)),end:async(packetState,name,params)=>socket.end(await encode(packetState,name,params)),cleanup:async()=>{
      frame.cancel();await frame.idle();await frame.waitForNativeJobs(clock.nowMonoMs()+1000);
      for(const boundary of boundaries.values())assert.equal(boundary.dispose().requestsComplete,true);
      for(const encoder of encoders.values())encoder.dispose();
    }};
    socket.on('data',bytes=>frame.decode(bytes));socket.on('end',()=>frame.endInput());
  });
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
  const endpoint=server.address();assert.ok(endpoint&&typeof endpoint==='object');
  const bodies=[];
  function body(username) {
    accepted.set(username,deferred());const readyEvents=[];const readyWaiters=[];const received=[];const uncertain=[];const worldReads=new WeakSet();
    let sourceSessionPort=null;
    const itemSources=withItemSources?createNetworkItemSources({getScope:()=>playerDomain?.inventoryPort.scope()??null}):undefined;
    let session,connection,playerDomain=null;let flags={rules:false,world:false,player:false,position:false,inventory:false};let configurationEpoch=0;
    const driver=createMinecraftConnectionDriver({endpoint:{host:'127.0.0.1',port:endpoint.port},username,clientSettings:{...clientSettings},getSessionSnapshot:()=>session.inspect(),createBoundary:(state,direction)=>ownBoundary?createPacketBoundary({state,direction,data:minecraftProtocolData,slotSources:itemSources}):createBoundary(state,direction,itemSources),
      createDomain:options=>{
        sourceSessionPort=options.sessionPort;
        if(actualDomain){playerDomain=createMinecraftDomain({...options,clock,wireSources:itemSources,createPlayer:createPlayerEntity,createInventory:withInventory?createPlayerInventory:undefined,createWorld:withWorld?createChunkWorld:undefined,
          blockStateCount:withWorld?Math.max(...data.blocksArray.map(block=>block.maxStateId))+1:undefined,blockRules,blockMotion:withFluids?minecraftBlockMotion:undefined,createFluidEnvironment:withFluids?createFluidEnvironmentQuery:undefined,createEntityCollisions:withEntityClient?createEntityCollisionQuery:undefined,createEntities:withWorld?(withEntityClient?options=>createEntityClientStore({...options,math:minecraftEntityMath,shulkerSupplier:minecraftShulkerSupplier}):createEntityNetworkStore):undefined,entityTypes:withWorld?minecraftEntityTypes:undefined,validateWorldRead:ctx=>worldReads.has(ctx)});const domain=playerDomain;return {...domain,reduce:(packet,stamp)=>{received.push({name:packet.data.name,params:packet.data.params,stampCurrent:stamp.isCurrent()});const result=domain.reduce(packet,stamp);onProjection?.();return result;},reduceTerminal:(packet,scope)=>{received.push({name:packet.data.name,params:packet.data.params,stampCurrent:false,terminalCurrent:scope.isCurrent()});return domain.reduceTerminal(packet,scope);}};}
        const {sessionPort}=options;
        let positions=null,sequence=0,entityRevision=0;
        return {
          beginConfiguration:event=>{positions?.dispose();positions=null;configurationEpoch=event.configurationEpoch;flags={rules:false,world:false,player:false,position:false,inventory:false};return true;},
          reduce:(packet,stamp)=>{
            sequence++;received.push({name:packet.data.name,params:packet.data.params,stampCurrent:stamp.isCurrent()});
            if(packet.data.name==='registry_data'){assert.equal(packet.data.params.entries[0].value.value.text.value,'规则\0😀');flags.rules=true;}
            else if(packet.data.name==='login') {
              positions?.dispose();const bound=sessionPort.bindWorld('minecraft:overworld');assert.ok(bound);
              const scope={sessionRef:bound.sessionRef,epoch:bound.epoch,configurationEpoch:bound.configurationEpoch,dimensionEpoch:bound.dimensionEpoch,entityRevision:++entityRevision};
              positions=createPlayerPosition({scope,clock,isCurrent:scope=>{const live=sessionPort.read();return live!==null&&live.epoch===scope.epoch&&live.configurationEpoch===scope.configurationEpoch&&live.dimensionEpoch===scope.dimensionEpoch&&scope.entityRevision===entityRevision;},onInvalidate:()=>sessionPort.correctPosition()!==null});
              flags.world=true;flags.player=true;
            }
            else if(packet.data.name==='position')return positions.applyCorrection(playerPositionInput(packet.data.params,sequence));
            else if(packet.data.name==='window_items')flags.inventory=true;
          },
          synchronization:()=>{const snapshot=session.inspect();return {configurationEpoch,sessionEpoch:snapshot.epoch,dimensionEpoch:snapshot.dimensionEpoch,executionGeneration:snapshot.executionGeneration,dimensionRef:'minecraft:overworld',synchronized:{...flags,position:positions?.snapshot().replyCompleted===true}};},
          close:()=>{positions?.dispose();return true;}
        };
      },
      getChunkRate:()=>1,replyTimeoutMs:3000,cleanupTimeoutMs:1000,onFailure:error=>failures.push(error),
      createGameGuard:writer=>createSendGuard({clock,sessionRef:username,writer,validateContext:context=>{const current=session.inspect();return {valid:current.state==='ready'&&current.epoch===context.epoch&&current.executionGeneration===context.executionGeneration&&!context.signal.aborted,reason:'currentSession'};},validateLease:()=>({valid:true,reason:'lease'}),validateEffect:()=>({valid:true,reason:'effect'}),checkMovement:()=>({valid:true,reason:'view'}),validateClaim:()=>({valid:false,reason:'noConstruction'}),onUncertainEffect:()=>uncertain.push('uncertain')}),
      encodeEffect:intent=>{assert.equal(intent.kind,'view');return {name:'look',params:{yaw:45,pitch:0,onGround:true}};}
    });
    session=createBotSession({sessionRef:username,clock,driver:{createConnection:options=>{connection=driver.createConnection(options);return connection;}},connectionKey:'fixture',connectTimeoutMs:5000,cleanupTimeoutMs:1000,eventSink:event=>{
      if(event.type==='ready'){readyEvents.push(event.snapshot);readyWaiters.shift()?.resolve(event.snapshot);}
    }});
    function whenReady(count=1) {if(readyEvents.length>=count)return Promise.resolve(readyEvents[count-1]);const signal=deferred();readyWaiters.push(signal);return signal.promise;}
    function viewContext() {const current=session.inspect();const deadlineMonoMs=clock.nowMonoMs()+3000;return Object.freeze({contextRef:username+':view',operationRef:username+':view-operation',parentContextRef:null,sessionRef:username,epoch:current.epoch,dimensionEpoch:current.dimensionEpoch,executionGeneration:current.executionGeneration,clock,signal:new AbortController().signal,deadlineMonoMs,operationDeadlineMonoMs:deadlineMonoMs,authorizationScope:{botRef:username,permissions:['view']}});}
    async function look(context=viewContext()) {const game=connection.gamePort;const intent=game.issuerPort.issueIntent({kind:'view',targetRef:null,expectedRevision:null},context);return game.send(intent,context,{expiresAtMonoMs:context.deadlineMonoMs});}
    function worldContext(){const context=viewContext();worldReads.add(context);return context;}
    const result={session,itemSources,whenReady,viewContext,worldContext,look,received,uncertain,get connection(){return connection;},get domain(){return playerDomain;},get peer(){return peers.get(username);}};
    bodies.push(result);assert.equal(session.connect().status,'accepted');return result;
  }
  async function cleanup() {
    for(const value of bodies)await value.session.dispose();
    for(const peer of peers.values()){peer.socket.destroy();await peer.cleanup();}
    await new Promise(resolve=>server.close(resolve));clock.dispose();
  }
  return {body,cleanup,failures,accepted,endpoint,blockRules,clock};
}

test('完整驱动真实TCP：公开1.21.1包、即时压缩回复、五项同步、配置重入及双Bot隔离',{timeout:15000},async t=>{
  const value=await harness();t.after(value.cleanup);
  const a=value.body('Alice');const b=value.body('Bob');await Promise.all([a.whenReady(),b.whenReady()]);
  assert.equal(a.connection.inspect().protocol.configurationEpoch,1);assert.equal(b.connection.inspect().protocol.configurationEpoch,1);
  await Promise.all([a.peer.when('teleport_confirm'),b.peer.when('teleport_confirm'),a.peer.when('position_look'),b.peer.when('position_look')]);
  for(const body of [a,b])assert.deepEqual(body.peer.packets.find(packet=>packet.name==='position_look').params,{x:1,y:64,z:-2,yaw:90,pitch:0,onGround:false});
  assert.equal(a.peer.packets.find(packet=>packet.name==='teleport_confirm').params.teleportId,1);
  assert.equal((await a.look()).status,'accepted');assert.deepEqual((await a.peer.when('look')).params,{yaw:45,pitch:0,onGround:true});
  await a.session.dispose();assert.equal(a.connection.inspect().closed,true);assert.equal(b.session.inspect().state,'ready');
  const keepAliveId=9007199254740993n;await b.peer.send('play','keep_alive',{keepAliveId});
  assert.equal((await b.peer.when('keep_alive')).params.keepAliveId,keepAliveId);
  const old=b.viewContext();await b.peer.send('play','start_configuration',{});await b.whenReady(2);
  assert.equal(b.connection.inspect().protocol.configurationEpoch,2);assert.equal(b.session.inspect().state,'ready');
  await assert.rejects(b.look(old),/上下文无效/);assert.equal((await b.look()).status,'accepted');
  const reason={type:'string',value:'结束\0😀'};await b.peer.end('play','kick_disconnect',{reason});
  await new Promise(resolve=>b.peer.socket.once('close',resolve));
  await b.session.whenClosed();assert.equal(b.connection.inspect().closed,true);assert.equal(b.session.inspect().state,'idle');
  const final=b.received.find(packet=>packet.name==='kick_disconnect');assert.ok(final);assert.deepEqual(final.params.reason,reason);assert.equal(final.stampCurrent,false);
  assert.equal(b.connection.inspect().pendingProtocolWork,0);assert.equal(b.connection.inspect().connector.pendingConnectWork,0);
  assert.equal(b.connection.inspect().sender.pendingWriteCount,0);assert.equal(b.connection.inspect().frame.nativeJobs,0);
  assert.deepEqual(a.uncertain,[]);assert.deepEqual(b.uncertain,[]);assert.deepEqual(value.failures,[]);
});

for(const loginDisconnect of [true,'compressed'])test('完整驱动真实TCP：login断开与EOF保留原状态理由，不发布ready '+loginDisconnect,{timeout:10000},async t=>{
  const value=await harness({loginDisconnect});t.after(value.cleanup);const a=value.body('Alice');
  const peer=await value.accepted.get('Alice').promise;
  await new Promise(resolve=>peer.socket.once('close',resolve));await a.session.whenClosed();
  assert.equal(a.session.inspect().state,'idle');assert.equal(a.connection.inspect().closed,true);
  assert.equal(a.connection.inspect().protocol.incomingState,'login');assert.equal(a.connection.inspect().pendingProtocolWork,0);
  assert.deepEqual(a.received.map(packet=>[packet.name,packet.params]),[['disconnect',{reason:'{"text":"登录结束"}'}]]);
  assert.deepEqual(value.failures,[]);
});

for(const terminalDelivery of ['packet','packetAndEof'])test('领域装配真实TCP：通用metadata、玩家来源、唯一回复与重生复制 '+terminalDelivery,{timeout:15000},async t=>{
  const value=await harness({actualDomain:true});t.after(value.cleanup);const a=value.body('Alice');
  await value.accepted.get('Alice').promise;await a.peer.when('position_look');
  async function waitFor(predicate) {
    const deadline=Date.now()+3000;
    while(!predicate()){const failed=a.connection?.inspect().failure;if(failed)throw failed;if(Date.now()>=deadline)throw new Error('领域装配未在期限内收敛');await new Promise(resolve=>setTimeout(resolve,5));}
  }
  await waitFor(()=>a.domain?.inspect().player?.position.replyCompleted===true);
  const first=a.domain.inspect().player;assert.ok(first);
  assert.equal(first.identity.entityId,7);assert.equal(first.identity.resolvedDimension.minY,-64);
  assert.equal(first.identity.spawnInfo.hashedBiomeSeed,0n);assert.equal(first.vitals.lastHealthInput.health,20);
  assert.equal(first.abilities.lastAbilitiesInput.origin,'server');assert.equal(a.connection.inspect().correctionPending,false);
  assert.deepEqual(a.domain.synchronization().synchronized,{rules:false,world:false,player:true,position:true,inventory:false});
  assert.notEqual(a.session.inspect().state,'ready');
  await a.peer.send('play','entity_metadata',{entityId:7,metadata:[
    {key:1,type:'int',value:250},{key:2,type:'optional_component',value:{type:'string',value:'玩家\0😀'}},
    {key:19,type:'compound_tag',value:{type:'compound',value:{seed:{type:'long',value:-9223372036854775808n}}}},
    {key:18,type:'byte',value:-1},{key:10,type:'particles',value:[]},
    {key:9,type:'float',value:50},{key:9,type:'float',value:5}
  ]});
  await waitFor(()=>a.domain?.inspect().player?.metadata.lastOrdinal===6);
  const beforeRespawn=a.domain.inspect().player;
  assert.equal(beforeRespawn.metadata.entries[1].value,250);assert.equal(beforeRespawn.metadata.entries[9].value,5);
  assert.equal(beforeRespawn.vitals.client.health,5);assert.equal(beforeRespawn.vitals.client.food,20);
  assert.deepEqual(beforeRespawn.metadata.entries[2].value.contents,{type:'text',text:'玩家\0😀'});
  assert.equal(beforeRespawn.metadata.entries[19].value.value.seed.value,-9223372036854775808n);
  await a.peer.send('play','entity_metadata',{entityId:7,metadata:[
    {key:6,type:'pose',value:2},{key:14,type:'optional_block_pos',value:{x:7,y:64,z:-2}}
  ]});
  await waitFor(()=>a.domain?.inspect().player?.body.pose===2&&a.domain?.inspect().player?.position.position.x===7.5);
  const sleeping=a.domain.inspect().player;assert.equal(sleeping.body.dimensions.height,0.20000000298023224);
  assert.equal(sleeping.body.eyePosition.y,64.88750000298023);assert.equal(sleeping.position.replyCompleted,true);
  assert.equal(a.peer.packets.filter(packet=>packet.name==='teleport_confirm').length,1);
  await a.peer.send('play','entity_metadata',{entityId:7,metadata:[
    {key:14,type:'optional_block_pos',value:undefined},{key:6,type:'pose',value:18}
  ]});
  await waitFor(()=>a.domain?.inspect().player?.body.pose===0&&a.domain?.inspect().player?.metadata.entries[14].value===null);
  assert.equal(a.domain.inspect().player.metadata.entries[6].lastInput.value,18);
  assert.equal(a.domain.inspect().player.position.position.y,64.6875);
  await a.peer.send('play','game_state_change',{reason:'change_game_mode',gameMode:1.5});
  await waitFor(()=>a.domain?.inspect().player?.abilities.gamemode===2);
  assert.equal(a.domain.inspect().player.lastModeEvent.roundedId,2);assert.equal(a.domain.inspect().player.lastModeEvent.rawValue,1.5);
  assert.equal(a.domain.inspect().player.abilities.client.mayBuild,false);
  await a.peer.send('play','game_state_change',{reason:'change_game_mode',gameMode:1});
  await waitFor(()=>a.domain?.inspect().player?.abilities.gamemode===1);
  await a.peer.send('play','abilities',{flags:15,flyingSpeed:Math.fround(0.2),walkingSpeed:Math.fround(0.3)});
  await a.peer.send('play','respawn',{worldState:{...joinWorld().worldState,gamemode:'creative',previousGamemode:0},copyMetadata:2});
  await a.peer.send('play','update_health',{health:20,food:20,foodSaturation:5});
  await a.peer.send('play','position',{x:4,y:64,z:2,yaw:10,pitch:5,flags:{_value:24},teleportId:2});
  await waitFor(()=>a.peer.packets.filter(packet=>packet.name==='position_look').length===2&&a.domain?.inspect().player?.position.replyCompleted===true);
  const next=a.domain.inspect().player;assert.ok(next);
  assert.equal(next.scope.dimensionEpoch,first.scope.dimensionEpoch+1);assert.equal(next.scope.entityRevision,first.scope.entityRevision+1);
  assert.equal(next.identity.source.kind,'respawn');assert.equal(next.abilities.lastAbilitiesInput.origin,'previousEntity');
  assert.equal(next.abilities.client.walkingSpeed,Math.fround(0.1));assert.equal(next.abilities.client.flying,false);
  assert.equal(next.metadata.entries[1].value,250);assert.equal(next.metadata.entries[18].value,-1);
  assert.equal(next.metadata.entries[2].value,beforeRespawn.metadata.entries[2].value);
  assert.equal(next.metadata.entries[19].source.kind,'previousEntity');assert.deepEqual(next.metadata.entries[19].source.previous.scope,first.scope);
  assert.notEqual(next.metadata.entries[19].value,beforeRespawn.metadata.entries[19].value);
  assert.deepEqual(next.metadata.entries[19].value,beforeRespawn.metadata.entries[19].value);
  assert.equal(next.metadata.entries[9].value,20);assert.equal(next.metadata.entries[9].source.kind,'serverHealth');
  assert.deepEqual(a.peer.packets.filter(packet=>packet.name==='teleport_confirm').map(packet=>packet.params.teleportId),[1,2]);
  assert.deepEqual(a.peer.packets.filter(packet=>packet.name==='position_look').at(-1).params,{x:4,y:64,z:2,yaw:-170,pitch:5,onGround:false});
  const reason={type:'string',value:'领域结束\0😀'},closed=new Promise(resolve=>a.peer.socket.once('close',resolve));
  if(terminalDelivery==='packet')await a.peer.send('play','kick_disconnect',{reason});else await a.peer.end('play','kick_disconnect',{reason});
  await closed;await a.session.whenClosed();
  assert.equal(a.connection.inspect().closed,true);assert.equal(a.domain.inspect().disposed,true);
  assert.deepEqual({input:a.domain.inspect().disconnectInput,failures:value.failures,terminal:a.received.filter(packet=>packet.name==='kick_disconnect').map(packet=>packet.terminalCurrent)}, {input:{state:'play',reason},failures:[],terminal:[true]});
});

test('区块世界真实TCP：固定公开包、动态注册、负坐标、光照、增量、卸载与双Bot隔离',{timeout:15000},async t=>{
  const value=await harness({actualDomain:true,withWorld:true});t.after(value.cleanup);
  const a=value.body('Alice'),b=value.body('Bob');
  await Promise.all([value.accepted.get('Alice').promise,value.accepted.get('Bob').promise]);
  await Promise.all([a.peer.when('position_look'),b.peer.when('position_look')]);
  async function waitFor(body,predicate) {
    const deadline=Date.now()+3000;
    while(!predicate()){const failure=body.connection?.inspect().failure;if(failure)throw failure;if(Date.now()>=deadline)throw Error('区块领域未在期限内收敛');await new Promise(resolve=>setTimeout(resolve,5));}
  }
  await Promise.all([waitFor(a,()=>a.domain?.inspect().player?.position.replyCompleted),waitFor(b,()=>b.domain?.inspect().player?.position.replyCompleted)]);
  const target={x:1,y:64,z:-2};
  const column={x:0,z:-1,heightmaps:{type:'compound',value:{MOTION_BLOCKING:{type:'longArray',value:[-9223372036854775808n]}}},
    chunkData:Buffer.concat(Array.from({length:24},()=>Buffer.from([0x10,0,0,1,0,0,0,0]))),
    blockEntities:[{x:1,z:14,y:64,type:1,nbtData:{type:'compound',value:{name:{type:'string',value:'箱子\0😀'}}}}],
    skyLightMask:[512n],blockLightMask:[],emptySkyLightMask:[],emptyBlockLightMask:[512n],skyLight:[Array(2048).fill(0xf2)],blockLight:[]};
  await a.peer.send('play','map_chunk',column);await waitFor(a,()=>a.domain?.inspect().world?.columnCount===1);
  const current=a.worldContext(),read=a.domain.worldPort.readBlock(target,current);assert.ok(read.value);
  assert.equal(read.value.rule.name,'minecraft:stone');assert.equal(read.coverage.blockRulesKnown,true);
  const collision=createBlockCollisionQuery({world:a.domain.worldPort,rules:value.blockRules,clock:value.clock});
  const collisionResult=collision.query({minX:1.2,minY:64.1,minZ:-2.8,maxX:1.8,maxY:65.9,maxZ:-2.2},current,null);
  assert.equal(collisionResult.status,'blocked');assert.equal(collisionResult.complete,true);
  assert.equal(read.value.stateId,1);assert.equal(read.value.biomeRef,'minecraft:entry');assert.equal(read.value.skyLight,15);assert.equal(read.value.blockLight,0);
  assert.equal(read.value.blockEntityInput.nbt.value.name.value,'箱子\0😀');
  assert.equal(b.domain.worldPort.readBlock(target,b.worldContext()).reason,'unloaded');
  assert.deepEqual(a.domain.synchronization().synchronized,{rules:false,world:true,player:true,position:true,inventory:false});
  assert.notEqual(a.session.inspect().state,'ready');
  assert.equal(a.domain.worldPort.readBorder(current).reason,'uninitialized');
  async function sendBorder(name,row) {
    const mappings=data.protocol.play.toClient.types.packet[1][0].type[1].mappings;
    const id=Number(Object.entries(mappings).find(([,value])=>value===name)[0]);assert.ok(id<128);
    const hex=name==='initialize_world_border'?row.initializeHex:row.lerpHex;
    await a.peer.sendRaw(Buffer.concat([Buffer.from([id]),Buffer.from(hex,'hex')]));
  }
  const large=borderReference.find(row=>row.centerX===0&&row.fromDiameter!==row.toDiameter&&row.durationMs==='9007199254740993');
  await sendBorder('initialize_world_border',large);await waitFor(a,()=>a.domain.inspect().world.border?.transition?.durationMs===9007199254740993n);
  assert.equal(a.domain.worldPort.readBorder(current).value.transition.durationMs,9007199254740993n);
  assert.equal(b.domain.worldPort.readBorder(b.worldContext()).reason,'uninitialized');
  const wide=borderReference.find(row=>row.centerX===0&&row.fromDiameter!==row.toDiameter&&row.durationMs==='2147483648');
  await sendBorder('world_border_lerp_size',wide);await waitFor(a,()=>a.domain.inspect().world.border?.transition?.durationMs===2147483648n);
  await a.peer.send('play','world_border_center',{x:9.25,z:-3.5});
  await a.peer.send('play','world_border_warning_delay',{warningTime:2});
  await a.peer.send('play','world_border_warning_reach',{warningBlocks:4});
  await a.peer.send('play','world_border_size',{diameter:8});
  await waitFor(a,()=>a.domain.inspect().world.border?.diameter===8&&a.domain.inspect().world.border?.warningBlocks===4);
  const border=a.domain.worldPort.readBorder(current);assert.equal(border.value.centerX,9.25);assert.equal(border.value.centerZ,-3.5);
  assert.equal(border.value.warningTime,2);assert.equal(border.value.transition,null);
  assert.deepEqual(border.value.collisionBounds,{minX:5,minZ:-8,maxX:14,maxZ:1});
  await a.peer.send('play','multi_block_change',{chunkCoordinates:{x:0,z:-1,y:4},records:[2*4096+(1<<8)+(14<<4)]});
  await waitFor(a,()=>a.domain.worldPort.readBlock(target,current).value?.stateId===2);
  assert.equal(a.domain.worldPort.readBlock(target,current).value.blockEntityInputCoverage,'invalidated');
  await a.peer.send('play','update_light',{chunkX:0,chunkZ:-1,skyLightMask:[],blockLightMask:[512n],emptySkyLightMask:[512n],emptyBlockLightMask:[],skyLight:[],blockLight:[Array(2048).fill(0x43)]});
  await waitFor(a,()=>a.domain.worldPort.readBlock(target,current).value?.blockLight===4);
  assert.equal(a.domain.worldPort.readBlock(target,current).value.skyLight,0);
  await a.peer.send('play','tile_entity_data',{location:target,action:1,nbtData:{type:'compound',value:{count:{type:'long',value:9007199254740993n}}}});
  await waitFor(a,()=>a.domain.worldPort.readBlock(target,current).value?.blockEntityInput?.nbt?.value.count?.value===9007199254740993n);
  await a.peer.send('play','unload_chunk',{chunkZ:-1,chunkX:0});await waitFor(a,()=>a.domain?.inspect().world?.columnCount===0);
  assert.equal(a.domain.worldPort.readBlock(target,current).reason,'unloaded');assert.equal(a.domain.synchronization().synchronized.world,false);
  await a.peer.send('play','map_chunk',column);await waitFor(a,()=>a.domain?.inspect().world?.columnCount===1);
  await a.peer.send('play','start_configuration',{});await waitFor(a,()=>a.domain?.inspect().configurationEpoch===2&&a.domain?.inspect().player?.position.replyCompleted);
  assert.equal(a.domain.inspect().world.columnCount,0);assert.equal(a.domain.worldPort.readBlock(target,current).reason,'stale');
  assert.equal(a.domain.worldPort.readBlock(target,a.worldContext()).reason,'unloaded');
  assert.equal(a.domain.worldPort.readBorder(current).reason,'stale');
  assert.equal(a.domain.worldPort.readBorder(a.worldContext()).reason,'uninitialized');
  assert.equal(b.domain.inspect().configurationEpoch,1);assert.equal(b.domain.inspect().world.columnCount,0);
  await waitFor(a,()=>a.peer.packets.filter(packet=>packet.name==='teleport_confirm').length===2);
  assert.equal(a.peer.packets.filter(packet=>packet.name==='teleport_confirm').length,2);
  assert.deepEqual(value.failures,[]);
});

test('世界位移真实TCP：区块、玩家身体、受控实体快照与只读碰撞计算',{timeout:15000},async t=>{
  const value=await harness({actualDomain:true,withWorld:true});t.after(value.cleanup);
  const a=value.body('Alice');await value.accepted.get('Alice').promise;await a.peer.when('position_look');
  async function waitFor(predicate){
    const deadline=Date.now()+3000;
    while(!predicate()){const failure=a.connection?.inspect().failure;if(failure)throw failure;if(Date.now()>=deadline)throw Error('世界位移夹具未在期限内收敛');await new Promise(resolve=>setTimeout(resolve,5));}
  }
  await waitFor(()=>a.domain?.inspect().player?.position.replyCompleted);
  const empty={heightmaps:{type:'compound',value:{}},chunkData:Buffer.concat(Array.from({length:24},()=>Buffer.from([0,0,0,0,0,0,0,0]))),
    blockEntities:[],skyLightMask:[],blockLightMask:[],emptySkyLightMask:[],emptyBlockLightMask:[],skyLight:[],blockLight:[]};
  for(const x of [-1,0])await a.peer.send('play','map_chunk',{...empty,x,z:-1});
  await waitFor(()=>a.domain.inspect().world?.columnCount===2);
  const mappings=data.protocol.play.toClient.types.packet[1][0].type[1].mappings;
  const id=Number(Object.entries(mappings).find(([,name])=>name==='initialize_world_border')[0]);
  const border=borderReference.find(row=>row.centerX===0&&row.fromDiameter===10&&row.durationMs==='0');
  await a.peer.sendRaw(Buffer.concat([Buffer.from([id]),Buffer.from(border.initializeHex,'hex')]));
  await a.peer.send('play','block_change',{location:{x:1,y:63,z:-2},type:1});
  await waitFor(()=>a.domain.inspect().world?.border?.diameter===8&&a.domain.worldPort.readBlock({x:1,y:63,z:-2},a.worldContext()).value?.stateId===1);
  const context=a.worldContext(),world=a.domain.worldPort;
  const blocks=createBlockCollisionQuery({world,rules:value.blockRules,clock:value.clock}),resolver=createVoxelMovementResolver();
  const readEntities=(_bounds,context)=>{const current=world.readDimension(context);return {binding:current.coverage.binding,stateRevision:current.stateRevision,shapes:[],isCurrent:()=>a.domain.worldPort===world};};
  const movement=createWorldMovementQuery({world,blocks,resolver,clock:value.clock,readEntities});
  const player=a.domain.inspect().player,body=player.body.boundingBox;assert.ok(body);
  const {x,y,z}=player.position.position;
  const request={bounds:body,position:{x,y,z},movement:{x:0,y:-0.25,z:0},stepHeight:0.6,onGround:false};
  const before=a.peer.packets.filter(packet=>packet.name==='position_look').length;
  const floor=movement.query(request,context,null);
  assert.equal(floor.status,'calculated');assert.deepEqual(floor.movement,{x:0,y:0,z:0});assert.equal(floor.onGround,true);
  const slab=data.blocksByName.smooth_stone_slab;
  const state=Array.from({length:slab.maxStateId-slab.minStateId+1},(_,index)=>slab.minStateId+index).find(id=>value.blockRules.stateById(id).properties.type==='bottom'&&value.blockRules.stateById(id).properties.waterlogged==='false');
  assert.ok(state);
  await a.peer.send('play','block_change',{location:{x:2,y:64,z:-2},type:state});
  await waitFor(()=>world.readBlock({x:2,y:64,z:-2},context).value?.stateId===state);
  const step=movement.query({...request,movement:{x:1,y:0,z:0},onGround:true},context,null);
  assert.deepEqual(step.movement,{x:1,y:0.5,z:0});assert.equal(step.stepped,true);
  assert.deepEqual(a.domain.inspect().player,player);
  assert.equal(a.peer.packets.filter(packet=>packet.name==='position_look').length,before);
  assert.notEqual(a.session.inspect().state,'ready');
  const missing=createWorldMovementQuery({world,blocks,resolver,clock:value.clock});
  assert.equal(missing.query(request,context,null).reason,'entitiesUnavailable');
  await a.peer.send('play','unload_chunk',{chunkZ:-1,chunkX:0});await waitFor(()=>a.domain.inspect().world.columnCount===1);
  assert.equal(movement.query(request,context,null).reason,'unloaded');
  await a.peer.send('play','start_configuration',{});await waitFor(()=>a.domain.inspect().configurationEpoch===2&&a.domain.inspect().player?.position.replyCompleted);
  assert.equal(movement.query(request,context,null).reason,'stale');
  assert.deepEqual(value.failures,[]);
});

test('实体网络真实TCP：原生类型、相对位移、玩家速度、数据镜像及配置撤销',{timeout:15000},async t=>{
  const value=await harness({actualDomain:true,withWorld:true});t.after(value.cleanup);
  const a=value.body('Alice'),b=value.body('Bob');
  await Promise.all([value.accepted.get('Alice').promise,value.accepted.get('Bob').promise]);
  await Promise.all([a.peer.when('position_look'),b.peer.when('position_look')]);
  async function waitFor(predicate){const end=Date.now()+3000;while(!predicate()){const failure=a.connection?.inspect().failure;if(failure)throw failure;if(Date.now()>=end)throw Error('实体网络未在期限内收敛');await new Promise(resolve=>setTimeout(resolve,5));}}
  await waitFor(()=>a.domain?.inspect().player?.position.replyCompleted);
  const params={entityId:55,objectUUID:'01234567-89ab-4cde-8123-456789abcdef',type:10,x:0.1,y:64.123,z:-0.1,yaw:-128,pitch:64,headPitch:127,objectData:0,velocity:{x:8000,y:0,z:0}};
  await a.peer.send('play','spawn_entity',params);await waitFor(()=>a.domain.inspect().entities?.entities.length===1);
  const context=a.worldContext(),port=a.domain.entityPort;assert.equal(port.readSnapshot(context).value.entities[0].type.name,'minecraft:boat');
  assert.equal(b.domain.inspect().entities.entities.length,0);
  await a.peer.send('play','entity_move_look',{entityId:55,dX:1,dY:-1,dZ:0,yaw:127,pitch:0,onGround:true});
  await waitFor(()=>a.domain.inspect().entities.entities[0].targetPosition.x===0.100341796875);
  assert.deepEqual(port.readSnapshot(context).value.entities[0].deltaBase,{x:0.100341796875,y:64.122802734375,z:-0.1});
  await a.peer.send('play','entity_metadata',{entityId:55,metadata:[{key:0,type:'byte',value:1}]});
  await waitFor(()=>a.domain.inspect().entities.entities[0].metadata.length===1);
  assert.equal(port.readSnapshot(context).value.entities[0].metadata[0].value,1);
  const position=a.domain.inspect().player.position.position,confirmed=a.peer.packets.filter(packet=>packet.name==='teleport_confirm').length;
  await a.peer.send('play','entity_velocity',{entityId:7,velocity:{x:8000,y:-32768,z:32767}});
  await waitFor(()=>a.domain.inspect().player.position.velocity.x===1);
  assert.deepEqual(a.domain.inspect().player.position.position,position);assert.equal(a.domain.inspect().player.position.replyCompleted,true);
  assert.equal(a.peer.packets.filter(packet=>packet.name==='teleport_confirm').length,confirmed);assert.notEqual(a.session.inspect().state,'ready');
  await a.peer.send('play','entity_destroy',{entityIds:[55]});await waitFor(()=>a.domain.inspect().entities.entities.length===0);
  await a.peer.send('play','spawn_entity',params);await waitFor(()=>a.domain.inspect().entities.entities[0]?.incarnation===2);
  await a.peer.send('play','start_configuration',{});await waitFor(()=>a.domain.inspect().configurationEpoch===2&&a.domain.inspect().player?.position.replyCompleted);
  assert.equal(port.readSnapshot(context).reason,'stale');assert.equal(a.domain.inspect().entities.entities.length,0);
  assert.equal(b.domain.inspect().configurationEpoch,1);assert.deepEqual(value.failures,[]);
});

test('客户端实体真实TCP：船插值、潜影贝动态身体、骑乘排除与世界位移组合',{timeout:15000},async t=>{
  const value=await harness({actualDomain:true,withWorld:true,withEntityClient:true});t.after(value.cleanup);
  const a=value.body('Alice'),b=value.body('Bob');
  await Promise.all([value.accepted.get('Alice').promise,value.accepted.get('Bob').promise]);
  await Promise.all([a.peer.when('position_look'),b.peer.when('position_look')]);
  async function waitFor(predicate){const end=Date.now()+3000;while(!predicate()){const failure=a.connection?.inspect().failure;if(failure)throw failure;if(Date.now()>=end)throw Error('客户端实体未在期限内收敛');await new Promise(resolve=>setTimeout(resolve,5));}}
  await waitFor(()=>a.domain?.inspect().player?.position.replyCompleted);
  const empty={heightmaps:{type:'compound',value:{}},chunkData:Buffer.concat(Array.from({length:24},()=>Buffer.from([0,0,0,0,0,0,0,0]))),
    blockEntities:[],skyLightMask:[],blockLightMask:[],emptySkyLightMask:[],emptyBlockLightMask:[],skyLight:[],blockLight:[]};
  for(const x of [-1,0])await a.peer.send('play','map_chunk',{...empty,x,z:-1});
  const mappings=data.protocol.play.toClient.types.packet[1][0].type[1].mappings;
  const packetId=Number(Object.entries(mappings).find(([,name])=>name==='initialize_world_border')[0]);
  const border=borderReference.find(row=>row.centerX===0&&row.fromDiameter===10&&row.durationMs==='0');
  await a.peer.sendRaw(Buffer.concat([Buffer.from([packetId]),Buffer.from(border.initializeHex,'hex')]));
  await waitFor(()=>a.domain.inspect().world?.columnCount===2&&a.domain.inspect().world?.border?.diameter===8);
  const context=a.worldContext(),port=a.domain.entityPort;
  const row=id=>port.readClientSnapshot(context).value?.entities.find(row=>row.entityId===id);
  const spawn=async(entityId,type,x,z)=>a.peer.send('play','spawn_entity',{entityId,type,x,y:64,z,objectUUID:'01234567-89ab-4cde-8123-456789abcdef',yaw:0,pitch:0,headPitch:0,objectData:0,velocity:{x:0,y:0,z:0}});
  await spawn(55,10,2,-2);await spawn(77,77,2,-2);await waitFor(()=>row(55)&&row(77));
  assert.equal(b.domain.entityPort.readClientSnapshot(b.worldContext()).value.entities.length,0);
  const world=a.domain.worldPort,blocks=createBlockCollisionQuery({world,rules:value.blockRules,clock:value.clock}),resolver=createVoxelMovementResolver();
  const movement=createWorldMovementQuery({world,blocks,resolver,clock:value.clock,readEntities:port.readCollisions});
  const player=a.domain.inspect().player,body=player.body.boundingBox,p=player.position.position;
  const request={bounds:body,position:{x:p.x,y:p.y,z:p.z},movement:{x:1,y:0,z:0},stepHeight:0,onGround:false};
  assert.equal(movement.query(request,context,null).movement.x,2-0.6875-body.maxX);
  await a.peer.send('play','rel_entity_move',{entityId:55,dX:4096,dY:0,dZ:0,onGround:false});
  await waitFor(()=>port.readSnapshot(context).value.entities.find(row=>row.entityId===55).targetPosition.x===3);
  assert.throws(()=>port.tickClient(),{code:'staleEntityTick'});
  assert.equal(row(55).position.x,2);port.tickClient(a.worldContext());assert.equal(row(55).position.x,2.1);
  assert.equal(movement.query(request,context,null).movement.x,2.1-0.6875-body.maxX);
  await a.peer.send('play','set_passengers',{entityId:55,passengers:[7]});await waitFor(()=>row(55).locallyControlled);
  assert.deepEqual(movement.query(request,context,null).movement,{x:1,y:0,z:0});
  await spawn(88,88,2.5,-1.5);await waitFor(()=>row(88));
  assert.equal(movement.query(request,context,null).movement.x,2-body.maxX);
  await a.peer.send('play','entity_metadata',{entityId:88,metadata:[{key:16,type:'direction',value:5},{key:17,type:'byte',value:100}]});
  await waitFor(()=>row(88).rawPeek===100);port.tickClient(a.worldContext());
  assert.ok(movement.query(request,context,null).movement.x<2-body.maxX);
  const before=row(88).bounds;
  const attributePacketId=Number(Object.entries(mappings).find(([,name])=>name==='entity_update_attributes')[0]);assert.ok(attributePacketId<128);
  const attributes=Buffer.from([attributePacketId,88,1,24,0,0,0,0,0,0,0,0,0]);attributes.writeDoubleBE(2,4);
  await a.peer.sendRaw(attributes);
  await waitFor(()=>row(88).scale===2);assert.deepEqual(row(88).bounds,before);port.tickClient(a.worldContext());assert.ok(row(88).bounds.minX<before.minX);
  await a.peer.send('play','entity_metadata',{entityId:88,metadata:[{key:9,type:'float',value:0}]});await waitFor(()=>!row(88).collisionEligible);
  assert.deepEqual(movement.query(request,context,null).movement,{x:1,y:0,z:0});
  const selected=port.readCollisions({minX:0,minY:60,minZ:-4,maxX:5,maxY:70,maxZ:0},context);
  await a.peer.send('play','entity_destroy',{entityIds:[55,88]});await waitFor(()=>!row(55)&&!row(88));assert.equal(selected.isCurrent(),false);
  await a.peer.send('play','start_configuration',{});await waitFor(()=>a.domain.inspect().configurationEpoch===2&&a.domain.inspect().player?.position.replyCompleted);
  assert.equal(port.readClientSnapshot(context).reason,'stale');assert.equal(movement.query(request,context,null).reason,'stale');
  const current=a.worldContext(),ticksBefore=port.readClientSnapshot(current).value.ticks;
  assert.throws(()=>port.tickClient(context),{code:'staleEntityTick'});
  assert.equal(port.readClientSnapshot(current).value.ticks,ticksBefore);
  assert.equal(b.domain.inspect().configurationEpoch,1);assert.deepEqual(value.failures,[]);
});

test('流体环境真实TCP：液位、流向、身体推力、方块变化与读取撤销',{timeout:15000},async t=>{
  const value=await harness({actualDomain:true,withWorld:true,withFluids:true});t.after(value.cleanup);
  const a=value.body('Alice'),b=value.body('Bob');
  await Promise.all([value.accepted.get('Alice').promise,value.accepted.get('Bob').promise]);await Promise.all([a.peer.when('position_look'),b.peer.when('position_look')]);
  async function waitFor(predicate){const end=Date.now()+3000;while(!predicate()){const failure=a.connection?.inspect().failure;if(failure)throw failure;if(Date.now()>=end)throw Error('流体环境未在期限内收敛');await new Promise(resolve=>setTimeout(resolve,5));}}
  await waitFor(()=>a.domain?.inspect().player?.position.replyCompleted);
  const empty={heightmaps:{type:'compound',value:{}},chunkData:Buffer.concat(Array.from({length:24},()=>Buffer.from([0,0,0,0,0,0,0,0]))),
    blockEntities:[],skyLightMask:[],blockLightMask:[],emptySkyLightMask:[],emptyBlockLightMask:[],skyLight:[],blockLight:[]};
  for(const x of [-1,0])for(const z of [-1,0])await a.peer.send('play','map_chunk',{...empty,x,z});
  await waitFor(()=>a.domain.inspect().world?.columnCount===4);
  const water=Array.from({length:26684},(_,id)=>id).find(id=>minecraftBlockMotion.stateById(id).fluid?.typeId===2);
  const flowing=Array.from({length:26684},(_,id)=>id).find(id=>minecraftBlockMotion.stateById(id).fluid?.typeId===1&&minecraftBlockMotion.stateById(id).fluid?.amount===2);
  assert.notEqual(water,undefined);assert.notEqual(flowing,undefined);
  await a.peer.send('play','block_change',{location:{x:1,y:64,z:-2},type:water});await a.peer.send('play','block_change',{location:{x:2,y:64,z:-2},type:flowing});
  const context=a.worldContext(),port=a.domain.worldPort;
  await waitFor(()=>port.readBlock({x:2,y:64,z:-2},context).value?.stateId===flowing);
  const point=port.readFluid({x:1,y:64,z:-2},context);assert.equal(point.cell.height,Math.fround(8/9));assert.deepEqual(point.cell.flow,{x:1,y:0,z:0});
  assert.equal(b.domain.worldPort.readFluid({x:1,y:64,z:-2},b.worldContext()).reason,'unloaded');
  const player=a.domain.inspect().player,input={bounds:player.body.boundingBox,velocity:player.position.velocity,fluidTypeIds:[1,2],flowFactor:.014,pushAllowed:true,player:true};
  const contact=port.readFluidContact(input,context);assert.equal(contact.touching,true);assert.deepEqual(contact.velocity,{x:.014,y:0,z:0});
  assert.deepEqual(a.domain.inspect().player,player);assert.notEqual(a.session.inspect().state,'ready');
  await a.peer.send('play','block_change',{location:{x:2,y:64,z:-2},type:water});await waitFor(()=>port.readBlock({x:2,y:64,z:-2},context).value?.stateId===water);
  assert.equal(point.isCurrent(),false);assert.equal(contact.isCurrent(),false);
  assert.deepEqual(port.readFluid({x:1,y:64,z:-2},context).cell.flow,{x:0,y:0,z:0});
  await a.peer.send('play','block_change',{location:{x:1,y:65,z:-2},type:water});await waitFor(()=>port.readBlock({x:1,y:65,z:-2},context).value?.stateId===water);
  assert.equal(port.readFluid({x:1,y:64,z:-2},context).cell.height,1);
  await a.peer.send('play','unload_chunk',{chunkX:-1,chunkZ:-1});await waitFor(()=>a.domain.inspect().world?.columnCount===3);
  assert.equal(port.readFluidContact(input,context).reason,'unloaded');
  await a.peer.send('play','start_configuration',{});await waitFor(()=>a.domain.inspect().configurationEpoch===2&&a.domain.inspect().player?.position.replyCompleted);
  assert.equal(port.readFluid({x:1,y:64,z:-2},context).reason,'stale');assert.deepEqual(value.failures,[]);
});

test('服务器标签真实TCP：配置替换、signed序号、流体选择、重生与双Bot隔离',{timeout:15000},async t=>{
  const value=await harness({actualDomain:true,withWorld:true,withFluids:true,withTags:true});t.after(value.cleanup);
  const a=value.body('Alice'),b=value.body('Bob');
  await Promise.all([value.accepted.get('Alice').promise,value.accepted.get('Bob').promise]);await Promise.all([a.peer.when('position_look'),b.peer.when('position_look')]);
  async function waitFor(predicate){const end=Date.now()+3000;while(!predicate()){const failure=a.connection?.inspect().failure;if(failure)throw failure;if(Date.now()>=end)throw Error('服务器标签未在期限内收敛');await new Promise(resolve=>setTimeout(resolve,5));}}
  await waitFor(()=>a.domain?.inspect().player?.position.replyCompleted&&b.domain?.inspect().player?.position.replyCompleted);
  const port=a.domain.worldPort,context=a.worldContext(),query={registryRef:'minecraft:fluid',tagRef:'minecraft:water'},dynamic={registryRef:'minecraft:worldgen/biome',tagRef:'craftbody:category'};
  const first=port.readTag(query,context);assert.deepEqual(first.value.memberIds,[2]);assert.deepEqual(first.value.memberRefs,['minecraft:water']);
  assert.deepEqual(port.readTag(dynamic,context).value.memberIds,[0]);assert.deepEqual(port.readTag(dynamic,context).value.memberRefs,['minecraft:entry']);
  assert.deepEqual(b.domain.worldPort.readTag(query,b.worldContext()).value.memberIds,[1]);assert.notEqual(a.session.inspect().state,'ready');
  const configurationInput=a.received.filter(packet=>packet.name==='tags')[1];assert.deepEqual(configurationInput.params.tags[0].tags[0].entries,[2,2,-1,2147483647]);
  const empty={heightmaps:{type:'compound',value:{}},chunkData:Buffer.concat(Array.from({length:24},()=>Buffer.from([0,0,0,0,0,0,0,0]))),
    blockEntities:[],skyLightMask:[],blockLightMask:[],emptySkyLightMask:[],emptyBlockLightMask:[],skyLight:[],blockLight:[]};
  for(const x of [-1,0])for(const z of [-1,0])await a.peer.send('play','map_chunk',{...empty,x,z});
  await waitFor(()=>a.domain.inspect().world?.columnCount===4);
  await a.peer.send('play','block_change',{location:{x:1,y:64,z:-2},type:80});await a.peer.send('play','block_change',{location:{x:2,y:64,z:-2},type:86});
  await waitFor(()=>port.readBlock({x:2,y:64,z:-2},context).value?.stateId===86);
  const player=a.domain.inspect().player,body={bounds:player.body.boundingBox,velocity:player.position.velocity,flowFactor:.014,pushAllowed:true,player:true};
  assert.equal(port.readFluidContact({...body,fluidTypeIds:first.value.memberIds},context).touching,true);
  await a.peer.send('play','tags',{tags:[{tagType:'minecraft:fluid',tags:[{tagName:'minecraft:water',entries:[1]}]}]});
  await waitFor(()=>port.readTag(query,context).value?.memberIds.join(',')==='1');
  assert.equal(first.isCurrent(),false);assert.equal(port.readFluidContact({...body,fluidTypeIds:port.readTag(query,context).value.memberIds},context).touching,false);assert.deepEqual(a.domain.inspect().player,player);
  const prior=port.readTag(query,context);await a.peer.send('play','respawn',{worldState:joinWorld().worldState,copyMetadata:0});
  await waitFor(()=>a.domain.inspect().player?.scope.dimensionEpoch>player.scope.dimensionEpoch);assert.equal(prior.isCurrent(),false);
  assert.deepEqual(port.readTag(query,a.worldContext()).value.memberIds,[1]);
  await a.peer.send('play','start_configuration',{});await waitFor(()=>a.domain.inspect().configurationEpoch===2&&a.domain.inspect().player?.position.replyCompleted);
  assert.equal(port.readTag(query,context).reason,'stale');assert.deepEqual(port.readTag(query,a.worldContext()).value.memberIds,[1,2]);
  await a.peer.send('play','tags',{tags:[]});await waitFor(()=>port.readTag(query,a.worldContext()).value?.memberIds.length===0);
  assert.deepEqual(b.domain.worldPort.readTag(query,b.worldContext()).value.memberIds,[1]);assert.deepEqual(value.failures,[]);
});

test('玩家库存真实TCP入口：46槽/cursor/选中槽/增量与同服务器双Bot隔离',{timeout:15000},async t=>{
  const value=await harness({actualDomain:true,withInventory:true});t.after(value.cleanup);
  const a=value.body('Alice'),b=value.body('Bob');
  await Promise.all([value.accepted.get('Alice').promise,value.accepted.get('Bob').promise]);
  await Promise.all([a.peer.when('position_look'),b.peer.when('position_look')]);
  async function until(predicate){
    const deadline=Date.now()+3000;
    while(!predicate()){const failure=a.connection?.inspect().failure??b.connection?.inspect().failure;if(failure)throw failure;if(Date.now()>=deadline)throw Error('库存TCP来源未在期限内收敛');await new Promise(resolve=>setTimeout(resolve,5));}
  }
  await until(()=>a.domain?.inspect().inventory?.complete===true&&b.domain?.inspect().inventory?.complete===true);
  assert.equal(a.domain.inspect().inventory.lastFullSequence>0,true);
  assert.equal(a.domain.synchronization().synchronized.inventory,true);
  assert.equal(a.session.inspect().state,'synchronizing');
  await a.peer.send('play','held_item_slot',{slot:5});
  await until(()=>a.domain.inspect().inventory.selected===5);
  await a.peer.send('play','set_slot',{windowId:254,stateId:0,slot:36,item:{itemCount:1,itemId:1,addedComponentCount:0,removedComponentCount:0,components:[],removeComponents:[]}});
  await until(()=>a.domain.inspect().inventory.slots[8]?.kind==='resolved');
  assert.equal(a.domain.inspect().inventory.slots[8].value.id,'minecraft:stone');
  const knownSequence=a.domain.inspect().inventory.slots[8].source.sequence;
  await a.peer.send('play','set_slot',{windowId:254,stateId:0,slot:36,item:{itemCount:1,itemId:2,addedComponentCount:0,removedComponentCount:0,components:[],removeComponents:[]}});
  await until(()=>a.domain.inspect().inventory.slots[8]?.kind==='unresolved'&&a.domain.inspect().inventory.slots[8].source.sequence>knownSequence);
  assert.equal(a.domain.synchronization().synchronized.inventory,false);
  assert.equal(b.domain.synchronization().synchronized.inventory,true);
  await a.peer.send('play','set_slot',{windowId:0,stateId:1,slot:8,item:{itemCount:0}});
  await until(()=>a.domain.inspect().inventory.complete===true);
  assert.equal(a.domain.inspect().inventory.stateId,1);
  assert.deepEqual(value.failures,[]);
});

for(const ownBoundary of [false,true])test('官方custom_name整包经真实TCP驱动/domain/materialize：两槽来源与双Bot隔离 '+(ownBoundary?'自有默认解码':'公开解析对照'),{timeout:15000},async t=>{
 const value=await harness({actualDomain:true,withInventory:true,withItemSources:true,ownBoundary});t.after(value.cleanup);
 const a=value.body('Alice'),b=value.body('Bob');
 await Promise.all([value.accepted.get('Alice').promise,value.accepted.get('Bob').promise]);
 await Promise.all([a.peer.when('position_look'),b.peer.when('position_look')]);
 async function until(predicate){
  const deadline=Date.now()+3000;
  while(!predicate()){if(value.failures.length)throw value.failures[0];if(Date.now()>=deadline)throw Error('custom_name TCP未收敛');await new Promise(resolve=>setTimeout(resolve,5));}
 }
 await until(()=>a.domain?.inspect().inventory?.complete&&b.domain?.inspect().inventory?.complete);
 const row=JSON.parse(readFileSync(new URL('../reference/network-item-java-1.21.1-window-observations.jsonl',import.meta.url),'utf8').trim());
 await a.peer.sendRaw(Buffer.from('13'+row.packetBodyHex,'hex'));
 await until(()=>a.domain.inspect().inventory.stateId===42);
 const state=a.domain.inspect().inventory;
 assert.equal(state.complete,true);
 for(const index of [0,1]){
  assert.equal(state.slots[index].kind,'resolved');
  const name=state.slots[index].value.components.find(c=>c.type==='minecraft:custom_name');assert.equal(name.value.contents.text,'hello');
 }
 const first=a.itemSources.observation(state.slots[0],state.scope),second=a.itemSources.observation(state.slots[1],state.scope);
 assert.ok(first&&second);assert.notEqual(first.originRef,second.originRef);assert.equal(first.slot,0);assert.equal(second.slot,1);
 assert.equal(b.domain.inspect().inventory.slots[0].kind,'empty');assert.equal(b.itemSources.observation(state.slots[0],state.scope),null);
 await b.peer.sendRaw(Buffer.from('13'+row.packetBodyHex,'hex'));
 await until(()=>b.domain.inspect().inventory.stateId===42);
 const other=b.domain.inspect().inventory;const otherOrigin=b.itemSources.observation(other.slots[0],other.scope);
 assert.notEqual(otherOrigin.originRef,first.originRef);
 const unknown=Array.from({length:46},(_,index)=>index<2?{itemCount:1,itemId:2,addedComponentCount:0,removedComponentCount:0,components:[],removeComponents:[]}:{itemCount:0});
 await a.peer.send('play','window_items',{windowId:0,stateId:43,items:unknown,carriedItem:{itemCount:0}});
 await until(()=>a.domain.inspect().inventory.stateId===43);
 const unresolved=a.domain.inspect().inventory;
 for(const index of [0,1]){
  assert.equal(unresolved.slots[index].kind,'unresolved');assert.equal(unresolved.slots[index].value,null);
  assert.equal(unresolved.slots[index].source.slot,index);
 }
 assert.equal(unresolved.slots[0].source.sequence,unresolved.slots[1].source.sequence);
 const unknownFirst=a.itemSources.observation(unresolved.slots[0],unresolved.scope),unknownSecond=a.itemSources.observation(unresolved.slots[1],unresolved.scope);
 assert.ok(unknownFirst&&unknownSecond);assert.notEqual(unknownFirst.originRef,unknownSecond.originRef);
 assert.equal(unknownFirst.slot,0);assert.equal(unknownSecond.slot,1);
 assert.equal(unknownFirst.sequence,unresolved.slots[0].source.sequence);
 assert.equal(b.itemSources.observation(unresolved.slots[0],unresolved.scope),null);
 assert.equal(b.domain.inspect().inventory.stateId,42);
 const recovery=Buffer.from(row.packetBodyHex,'hex');assert.equal(recovery[1],42);recovery[1]=44;
 await a.peer.sendRaw(Buffer.concat([Buffer.from([0x13]),recovery]));
 await until(()=>a.domain.inspect().inventory.stateId===44);
 assert.equal(a.domain.inspect().inventory.slots[0].kind,'resolved');
 await a.session.dispose();assert.throws(()=>a.itemSources.observation(state.slots[0],state.scope));
 assert.equal(b.domain.inspect().inventory.complete,true);assert.deepEqual(value.failures,[]);
});

for(const ownBoundary of [false,true])test('MCP玩家读入口经真实TCP/domain/物品materialize，官方整包名称与两个Bot不串线 '+(ownBoundary?'自有默认解码':'公开解析对照'),{timeout:15000},async t=>{
  // 主服务在自动连接前装配 MCP 目录。此处也先构造目录，再启动两个独立的世界同步期限。
  const published=getPlayerToolSpecs();
  const observers=new Set();
  function onProjection(){for(const wake of [...observers])wake();}
  const value=await harness({actualDomain:true,withInventory:true,withItemSources:true,ownBoundary,onProjection});
  const a=value.body('Alice'),b=value.body('Bob');
  const resources=[];
  let mcp,closed=false;
  async function close(){
    if(closed)return;closed=true;
    if(mcp)await mcp.dispose();
    for(const entry of resources){await entry.queue.dispose();await entry.operations.dispose();entry.contexts.dispose();}
    await value.cleanup();
  }
  t.after(close);
  await Promise.all([value.accepted.get('Alice').promise,value.accepted.get('Bob').promise]);
  await Promise.all([a.peer.when('position_look'),b.peer.when('position_look')]);
  async function until(predicate){
    const deadline=Date.now()+3000;
    // 按实际包归约和 MCP 输出唤醒，避免为每一格、每次读取另等一个系统定时周期。
    while(!predicate()){
      if(value.failures.length)throw value.failures[0];
      const left=deadline-Date.now();
      if(left<=0)throw Error('MCP/TCP投影未收敛');
      await new Promise(resolve=>{
        function wake(){clearTimeout(timer);observers.delete(wake);resolve();}
        const timer=setTimeout(wake,Math.min(left,50));
        observers.add(wake);
      });
    }
  }
  await until(()=>a.domain?.inspect().inventory?.complete&&b.domain?.inspect().inventory?.complete);
  const row=JSON.parse(readFileSync(new URL('../reference/network-item-java-1.21.1-window-observations.jsonl',import.meta.url),'utf8').trim());
  await a.peer.sendRaw(Buffer.from('13'+row.packetBodyHex,'hex'));
  await a.peer.send('play','update_health',{health:12,food:10,foodSaturation:2});
  await until(()=>a.domain.inspect().inventory.stateId===42&&a.domain.inspect().player.vitals.client.health===12);
  const bots=[['Alice',a],['Bob',b]].map(([name,body])=>{
    const contexts=createContextFactory({sessionRef:name,botRef:name,clock:value.clock,getSnapshot:()=>body.session.inspect(),permissions:['observe'],cleanupTimeoutMs:100,
      advanceExecution:()=>{},settleExecution:async()=>true,isolate:()=>body.session.isolate('test')});
    const operations=createOperationScope({contexts,clock:value.clock,settleEffects:()=>({confirmedChanges:[],unknownEffects:[]}),isolate:()=>body.session.isolate('test')});
    const queue=createActionQueue({clock:value.clock,contexts,operations,maxQueued:3,maxRetained:8,defaultTimeoutMs:1000,isolate:()=>body.session.isolate('test')});
    resources.push({contexts,operations,queue});
    return {name,username:name,session:body.session,queue,actionAuthorization:{botRef:name,permissions:['observe']},observations:createPlayerObservations({domain:body.domain})};
  });
  const application=createPlayerApplication({bots,allowedBotNames:['Alice','Bob'],defaultBotName:null});
  const input=new PassThrough(),messages=[];
  const output=new Writable({write(chunk,encoding,callback){messages.push(JSON.parse(chunk.toString('utf8')));onProjection();callback();}});
  mcp=createMcpStdioServer({application,input,output,clock:value.clock});
  const send=message=>input.write(JSON.stringify(message)+'\n');
  send({jsonrpc:'2.0',id:'init',method:'initialize',params:{protocolVersion:'2025-06-18',capabilities:{},clientInfo:{name:'TCP-probe',version:'1'}}});
  send({jsonrpc:'2.0',method:'notifications/initialized'});
  send({jsonrpc:'2.0',id:'roles',method:'tools/call',params:{name:'get_game_context',arguments:{intent:'roles'}}});
  await until(()=>messages.some(row=>row.id==='roles'));
  const roles=messages.find(row=>row.id==='roles').result.structuredContent.data.roles;
  const first=roles.find(role=>role.name==='Alice').roleRef,second=roles.find(role=>role.name==='Bob').roleRef;
  for(const [id,roleRef]of [['first',first],['second',second]])send({jsonrpc:'2.0',id,method:'tools/call',params:{name:'inspect_inventory',arguments:{intent:'item',slot:0,roleRef}}});
  for(const [id,roleRef]of [['healthA',first],['healthB',second]])send({jsonrpc:'2.0',id,method:'tools/call',params:{name:'get_game_context',arguments:{intent:'survival',roleRef}}});
  await until(()=>messages.some(row=>row.id==='healthB'));
  const item=messages.find(row=>row.id==='first').result.structuredContent.data;
  assert.equal(item.status,'resolved');assert.equal(item.item.id,'minecraft:stone');assert.equal(item.item.customName.content.text,'hello');
  assert.equal(messages.find(row=>row.id==='second').result.structuredContent.data.status,'empty');
  assert.equal(messages.find(row=>row.id==='healthA').result.structuredContent.data.survival.health,12);
  assert.equal(messages.find(row=>row.id==='healthB').result.structuredContent.data.survival.health,20);
  const json=JSON.stringify(messages);
  for(const field of ['sessionRef','configurationEpoch','entityRevision','stateId','originRef','compiledSelector','authorizationScope'])assert.equal(json.includes(field),false,field);
  // 真正的TCP/生产领域/签发库存来源之后，再由独立客户端编译线上发布Schema。
  let requestSequence=0;
  async function rpc(method,params){
    const id='tcp-contract-'+requestSequence++;
    send({jsonrpc:'2.0',id,method,...(params===undefined?{}:{params})});
    await until(()=>messages.some(row=>row.id===id));
    const response=messages.find(row=>row.id===id);assert.equal(response.error,undefined);return response.result;
  }
  const tools=[];let cursor;
  for(let index=0;index<24;index++){
    const page=await rpc('tools/list',cursor===undefined?{}:{cursor});tools.push(...page.tools);cursor=page.nextCursor;if(cursor===undefined)break;
  }
  assert.equal(cursor,undefined);assert.equal(tools.length,24);
  const observed=[];
  async function playerRead(name,args,roleRef=first){
    const response=await rpc('tools/call',{name,arguments:{...args,roleRef}});
    assert.equal(response.isError,false,name+': '+JSON.stringify(response.structuredContent));
    assert.deepEqual(JSON.parse(response.content[0].text),response.structuredContent);
    observed.push({name,result:response.structuredContent});
    return response.structuredContent.data;
  }
  let stateId=50;
  for(const maximum of [0,100,-2147483648,2147483647,1,99,64])await t.test('网络max_stack_size的实际MCP观察 '+maximum,async()=>{
    const next=stateId++;
    await a.peer.send('play','set_slot',{windowId:0,stateId:next,slot:36,item:{itemCount:2,itemId:1,addedComponentCount:1,removedComponentCount:0,
      components:[{type:'max_stack_size',data:maximum}],removeComponents:[]}});
    await until(()=>a.domain.inspect().inventory.stateId===next);
    const state=a.domain.inspect().inventory,slot=state.slots[36];
    assert.equal(slot.kind,'resolved');assert.equal(slot.value.components.find(component=>component.type==='minecraft:max_stack_size').value,maximum);
    assert.equal(a.itemSources.observation(slot,state.scope).slot,36);
    const item=await playerRead('inspect_inventory',{intent:'item',slot:36});
    assert.equal(item.item.maximumStackSize,maximum);
    const inventory=await playerRead('inspect_inventory',{intent:'inventory'}),equipment=await playerRead('inspect_inventory',{intent:'equipment'});
    assert.equal(inventory.inventory.slots[36].item.maximumStackSize,maximum);assert.equal(equipment.equipment.main.item.maximumStackSize,maximum);
  });
  const displayRows=readFileSync(new URL('../reference/network-item-java-1.21.1-display-observations.jsonl',import.meta.url),'utf8').trim().split('\n').map(line=>JSON.parse(line));
  assert.equal(displayRows.length,3);
  for(const [index,row]of displayRows.entries())await t.test('官方完整Slot/SetSlot翻译参数的实际MCP显示 '+[255,256,257][index],async()=>{
    const count=[255,256,257][index],next=80+index,body=Buffer.from(row.packetBodyHex,'hex');
    assert.equal(row.success,true);assert.equal(row.slotRemaining,0);assert.equal(row.packetRemaining,0);
    assert.equal(row.slotHex,row.slotReencodedHex);assert.equal(row.packetBodyHex,row.packetReencodedHex);
    assert.equal(body[1],42);body[1]=next;
    await a.peer.sendRaw(Buffer.concat([Buffer.from([0x15]),body]));
    await until(()=>a.domain.inspect().inventory.stateId===next);
    const state=a.domain.inspect().inventory,slot=state.slots[36];
    assert.equal(slot.kind,'resolved');
    const name=slot.value.components.find(component=>component.type==='minecraft:custom_name');assert.equal(name.value.contents.with.length,count);
    assert.equal(a.itemSources.observation(slot,state.scope).componentTypes[0].typeId,5);
    const item=await playerRead('inspect_inventory',{intent:'item',slot:36}),expected=count===255?'observed':'unavailable';
    assert.equal(item.item.customNameStatus,expected);assert.equal(item.status,'resolved');assert.equal(item.item.id,'minecraft:stone');
    if(count===255)assert.equal(item.item.customName.content.arguments.length,count);else assert.equal(item.item.customName,null);
    const inventory=await playerRead('inspect_inventory',{intent:'inventory'}),equipment=await playerRead('inspect_inventory',{intent:'equipment'});
    assert.equal(inventory.inventory.slots[36].item.customNameStatus,expected);assert.equal(equipment.equipment.main.item.customNameStatus,expected);
  });

  for(const food of [-1,-2147483648,0,20,2147483647])await t.test('signed食物值经真实TCP和MCP观察 '+food,async()=>{
    await a.peer.send('play','update_health',{health:12,food,foodSaturation:2});
    await until(()=>a.domain.inspect().player.vitals.client.food===food);
    const result=await playerRead('get_game_context',{intent:'survival'});
    assert.equal(result.survival.food,food);assert.equal(result.survival.foodObserved,true);
  });
  for(const scenario of [
    {name:'health-NaN',health:NaN,saturation:2,expectedHealth:null,healthReason:'non_finite',expectedSaturation:2},
    {name:'saturation-NaN',health:12,saturation:NaN,expectedHealth:12,expectedSaturation:null,saturationReason:'non_finite'},
    {name:'saturation-Infinity',health:12,saturation:Infinity,expectedHealth:12,expectedSaturation:null,saturationReason:'non_finite'},
    {name:'saturation-negative-Infinity',health:12,saturation:-Infinity,expectedHealth:12,expectedSaturation:null,saturationReason:'non_finite'},
    {name:'health-Infinity-clamped',health:Infinity,saturation:2,expectedHealth:20,expectedSaturation:2},
    {name:'health-negative-Infinity-clamped',health:-Infinity,saturation:2,expectedHealth:0,expectedSaturation:2}
  ])await t.test('非有限输入按实际客户端归约后再投影 '+scenario.name,async()=>{
    const previous=a.domain.inspect().player.vitals.lastSequence;
    await a.peer.send('play','update_health',{health:scenario.health,food:10,foodSaturation:scenario.saturation});
    await until(()=>a.domain.inspect().player.vitals.lastSequence>previous);
    const result=await playerRead('get_game_context',{intent:'survival'});
    assert.equal(result.survival.health,scenario.expectedHealth);assert.equal(result.survival.saturation,scenario.expectedSaturation);
    assert.equal(result.survival.healthObserved,true);assert.equal(result.survival.foodObserved,true);
    assert.equal(result.survival.healthReason,scenario.healthReason);assert.equal(result.survival.saturationReason,scenario.saturationReason);
    assert.equal(result.status,scenario.healthReason||scenario.saturationReason?'partial':'observed');
  });
  const deepRows=readFileSync(new URL('../reference/network-item-java-1.21.1-display-depth-observations.jsonl',import.meta.url),'utf8').trim().split('\n').map(line=>JSON.parse(line));
  assert.equal(deepRows.length,8);
  for(const [index,row]of deepRows.entries())await t.test('官方深层或转义名称的完整公开封装 '+row.name,async()=>{
    const body=Buffer.from(row.packetBodyHex,'hex'),next=90+index;
    assert.equal(row.success,true);assert.equal(row.packetRemaining,0);assert.equal(row.packetBodyHex,row.packetReencodedHex);
    assert.equal(body[1],42);body[1]=next;
    await a.peer.sendRaw(Buffer.concat([Buffer.from([0x15]),body]));
    await until(()=>a.domain.inspect().inventory.stateId===next);
    assert.equal(a.domain.inspect().inventory.slots[36].kind,'resolved');
    const edges=Number(row.name.split('-').at(-1)),expected=row.name.includes('extra-chain')&&edges<=11?'observed':'unavailable';
    for(const [intent,pick]of [['item',value=>value],['inventory',value=>value.inventory.slots[36]],['equipment',value=>value.equipment.main]]){
      const result=pick(await playerRead('inspect_inventory',{intent,...(intent==='item'?{slot:36}:{})}));
      assert.equal(result.status,'resolved');assert.equal(result.item.customNameStatus,expected);
      if(expected==='unavailable')assert.equal(result.item.customName,null);
    }
  });
  await t.test('46个官方合法名称共享公开封装预算，各槽身份仍完整可查',async()=>{
    const body=Buffer.from(displayRows[0].packetBodyHex,'hex');assert.equal(body[1],42);
    function vi(value){const out=[];do{let byte=value&127;value>>>=7;if(value)byte|=128;out.push(byte);}while(value);return Buffer.from(out);}
    // 原版连续槽更新各有帧边界。按每次领域归约记录对应的状态与槽位，不能只核对最后一帧。
    const frames=[],updates=[];
    for(let slot=0;slot<46;slot++){
      const next=100+slot,header=Buffer.alloc(2);header.writeInt16BE(slot);
      frames.push(await a.peer.frame.encode(Buffer.concat([Buffer.from([0x15,0]),vi(next),header,body.subarray(4)])));
    }
    let sequence=a.domain.inspect().inventory.lastSequence;
    const observeSlot=()=>{
      const state=a.domain.inspect().inventory;
      if(!state||state.lastSequence===sequence)return;
      sequence=state.lastSequence;
      const slot=state.slots[updates.length];
      updates.push([state.stateId,slot?.source?.slot,slot?.source?.stateId,slot?.kind,slot?.value?.id]);
    };
    observers.add(observeSlot);
    try{
      a.peer.socket.write(Buffer.concat(frames));
      await until(()=>updates.length>=46);
      assert.deepEqual(updates,Array.from({length:46},(_,slot)=>[100+slot,slot,100+slot,'resolved','minecraft:stone']));
    }finally{observers.delete(observeSlot);}
    const state=a.domain.inspect().inventory;assert.equal(state.complete,true);
    for(const slot of state.slots)assert.equal(slot.kind,'resolved');
    const inventory=await playerRead('inspect_inventory',{intent:'inventory'}),equipment=await playerRead('inspect_inventory',{intent:'equipment'});
    assert.equal(inventory.inventory.slots.length,46);assert.ok(inventory.inventory.slots.some(slot=>slot.item.customNameStatus==='unavailable'));
    assert.equal(inventory.inventory.slots[0].item.customNameStatus,'observed');
    for(const slot of inventory.inventory.slots){assert.equal(slot.status,'resolved');assert.equal(slot.item.id,'minecraft:stone');}
    for(const slot of Object.values(equipment.equipment))assert.equal(slot.status,'resolved');
    assert.equal((await playerRead('inspect_inventory',{intent:'item',slot:45})).item.customNameStatus,'observed');
  });
  assert.equal(b.session.inspect().state,'synchronizing','第二名角色应仍处于原连接的世界同步阶段。');
  assert.equal((await playerRead('inspect_inventory',{intent:'item',slot:36},second)).status,'empty');
  for(const field of ['sessionRef','configurationEpoch','entityRevision','stateId','originRef','compiledSelector','authorizationScope'])assert.equal(JSON.stringify(messages).includes(field),false,field);
  assert.equal(a.session.inspect().state,'waitingRespawn');assert.equal(b.session.inspect().state,'synchronizing');
  assert.deepEqual(value.failures,[]);
  // 独立客户端的Schema编译在真实连接关闭后运行，不消耗未完成世界同步会话的连接期限。
  await close();
  assert.deepEqual(tools,published);
  const validators=new Map(tools.filter(tool=>['inspect_inventory','get_game_context'].includes(tool.name)).map(tool=>[tool.name,compilePublishedPlayerSchema(tool.outputSchema)]));
  for(const entry of observed){const validate=validators.get(entry.name);assert.ok(validate);assert.equal(validate(entry.result),true,JSON.stringify(validate.errors));}
});
