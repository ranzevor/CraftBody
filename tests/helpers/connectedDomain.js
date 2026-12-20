import assert from 'node:assert/strict';
import { createMinecraftDomain } from '../../src/adapters/minecraft/minecraftDomain.js';
import { createNetworkItemSources } from '../../src/adapters/minecraft/networkItemSources.js';
import { createPacketBoundary } from '../../src/adapters/minecraft/packetBoundary.js';
import { createProtocolLifecycle, offlinePlayerUuid } from '../../src/adapters/minecraft/protocolLifecycle.js';
import { minecraftProtocolData } from '../../src/adapters/minecraft/protocolData.js';
import { synchronizedRegistryIds } from '../../src/adapters/minecraft/configurationRegistry.js';
import { createBotSession } from '../../src/sessions/botSession.js';
import { createPlayerEntity } from '../../src/world/playerEntity.js';
import { createPlayerInventory } from '../../src/inventory/playerInventory.js';
import { createWindowInventory } from '../../src/inventory/windowInventory.js';
import { minecraftEntityTypes } from '../../src/adapters/minecraft/entityTypeData.js';
import { builtinItemDefaults } from '../../src/rules/itemRules.js';
import { createEntityNetworkStore } from '../../src/world/entityNetworkStore.js';
import { createChunkWorld } from '../../src/world/chunkWorld.js';
import { FakeClock } from './fakeClock.js';

/** @param {import('node:test').TestContext} t @param {()=>void} [observe] @param {(seq?:number)=>void} [onItemUseEvent]
 * @param {string} [sessionRef] */
export async function connectedDomain(t,observe,onItemUseEvent,sessionRef='domain-window') {
  const clock=new FakeClock();
  /** @type {ReturnType<typeof createMinecraftDomain>|null} */let domain=null;
  /** @type {ReturnType<typeof createProtocolLifecycle>|null} */let protocol=null;
  /** @type {Promise<void>|null} */let started=null;
  const sources=createNetworkItemSources({getScope:()=>domain?.inventoryPort.scope()??null});
  const boundary=createPacketBoundary({state:'play',direction:'toClient',data:minecraftProtocolData,slotSources:sources});
  const session=createBotSession({sessionRef,clock,connectionKey:'test',connectTimeoutMs:10000,cleanupTimeoutMs:100,
    driver:{createConnection(options){
      const scope=options.sessionPort.read();assert.ok(scope);
      const current=createMinecraftDomain({context:options.context,sessionEpoch:scope.epoch,clock,sessionPort:options.sessionPort,
        createPlayer:createPlayerEntity,createInventory:createPlayerInventory,createWindowInventory,itemDefaults:builtinItemDefaults,wireSources:sources,
        createWorld:createChunkWorld,blockStateCount:26684,createEntities:createEntityNetworkStore,entityTypes:minecraftEntityTypes,
        onInventoryChange:observe,onEatingChange:observe,onItemUseEvent});
      domain=current;
      const lifecycle=createProtocolLifecycle({signal:options.context.signal,clock,isCurrent:()=>options.sessionPort.read()!==null,
        endpoint:{host:'127.0.0.1',port:25565},username:'WindowDomain',
        clientSettings:{locale:'zh_cn',viewDistance:8,chatFlags:0,chatColors:true,skinParts:127,mainHand:1,enableTextFiltering:false,enableServerListing:true},
        sendPacket:(_packet,guard)=>{assert.equal(guard(),true);},setCompressionThreshold:()=>true,getChunkRate:()=>1,onError(){},
        onConfiguration(event){assert.ok(options.sessionPort.beginConfiguration(event));current.beginConfiguration(event);},
        onPacket:(packet,stamp)=>current.reduce(packet,stamp)});
      protocol=lifecycle;
      return {start:()=>{started=lifecycle.start();return started;},requestRespawn:async()=>/** @type {const} */('written'),close:deadline=>{lifecycle.close();current.close(deadline);}};
    }}});
  t.after(async()=>{await session.dispose();boundary.dispose();sources.dispose();assert.equal(clock.pendingCount,0);});
  session.connect();
  await started;
  const active=/** @type {unknown} */(protocol),current=/** @type {unknown} */(domain);
  const lifecycle=/** @type {ReturnType<typeof createProtocolLifecycle>} */(active);
  const selected=/** @type {ReturnType<typeof createMinecraftDomain>} */(current);
  await lifecycle.receive({state:'login',direction:'toClient',data:{name:'success',params:{username:'WindowDomain',uuid:offlinePlayerUuid('WindowDomain'),properties:[]}}});
  for(const id of synchronizedRegistryIds) {
    const value=id==='minecraft:dimension_type'?{min_y:{type:'int',value:-64},height:{type:'int',value:384},logical_height:{type:'int',value:384}}:{};
    await lifecycle.receive({state:'configuration',direction:'toClient',data:{name:'registry_data',params:{id,
      entries:[{key:id==='minecraft:dimension_type'?'craftbody:geometry':'minecraft:entry',value:{type:'compound',value}}]}}});
  }
  await lifecycle.receive({state:'configuration',direction:'toClient',data:{name:'finish_configuration',params:{}}});
  const worldState={dimension:0,name:'craftbody:world',hashedSeed:0n,gamemode:'survival',previousGamemode:-1,isDebug:false,isFlat:false,death:undefined,portalCooldown:0};
  await lifecycle.receive({state:'play',direction:'toClient',data:{name:'login',params:{entityId:7,isHardcore:false,worldNames:['craftbody:world'],
    maxPlayers:20,viewDistance:8,simulationDistance:8,reducedDebugInfo:false,enableRespawnScreen:true,doLimitedCrafting:false,worldState,enforcesSecureChat:false}}});
  /** @param {string} name @param {Record<string,any>} params */
  const receive=(name,params)=>lifecycle.receive(/** @type {import('../../src/adapters/minecraft/protocolLifecycle.js').IncomingPacket} */(boundary.decode(boundary.encode({name,params}))));
  return {domain:selected,session,receive,
    respawn:()=>lifecycle.receive({state:'play',direction:'toClient',data:{name:'respawn',params:{worldState,copyMetadata:0}}})};
}
