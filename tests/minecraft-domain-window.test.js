import test from 'node:test';
import assert from 'node:assert/strict';
import { createMinecraftDomain } from '../src/adapters/minecraft/minecraftDomain.js';
import { createNetworkItemSources } from '../src/adapters/minecraft/networkItemSources.js';
import { createPacketBoundary } from '../src/adapters/minecraft/packetBoundary.js';
import { createProtocolLifecycle, offlinePlayerUuid } from '../src/adapters/minecraft/protocolLifecycle.js';
import { minecraftProtocolData } from '../src/adapters/minecraft/protocolData.js';
import { synchronizedRegistryIds } from '../src/adapters/minecraft/configurationRegistry.js';
import { createBotSession } from '../src/sessions/botSession.js';
import { createPlayerEntity } from '../src/world/playerEntity.js';
import { createPlayerInventory } from '../src/inventory/playerInventory.js';
import { createWindowInventory } from '../src/inventory/windowInventory.js';
import { builtinItemDefaults, readBuiltinItemNames } from '../src/rules/itemRules.js';
import { FakeClock } from './helpers/fakeClock.js';
import { createPlayerObservations } from '../src/adapters/minecraft/playerObservation.js';
import { createPlayerApplication } from '../src/application/playerTools.js';
import { playerApplicationFixture } from './helpers/playerApplication.js';

/** @param {import('node:test').TestContext} t */
async function fixture(t) {
  const clock=new FakeClock();
  /** @type {ReturnType<typeof createMinecraftDomain>|null} */let domain=null;
  /** @type {ReturnType<typeof createProtocolLifecycle>|null} */let protocol=null;
  /** @type {Promise<void>|null} */let started=null;
  const sources=createNetworkItemSources({getScope:()=>domain?.inventoryPort.scope()??null});
  const boundary=createPacketBoundary({state:'play',direction:'toClient',data:minecraftProtocolData,slotSources:sources});
  const session=createBotSession({sessionRef:'domain-window',clock,connectionKey:'test',connectTimeoutMs:10000,cleanupTimeoutMs:100,
    driver:{createConnection(options){
      const scope=options.sessionPort.read();assert.ok(scope);
      const current=createMinecraftDomain({context:options.context,sessionEpoch:scope.epoch,clock,sessionPort:options.sessionPort,
        createPlayer:createPlayerEntity,createInventory:createPlayerInventory,createWindowInventory,itemDefaults:builtinItemDefaults,wireSources:sources});
      domain=current;
      const lifecycle=createProtocolLifecycle({signal:options.context.signal,clock,isCurrent:()=>options.sessionPort.read()!==null,
        endpoint:{host:'127.0.0.1',port:25565},username:'WindowDomain',
        clientSettings:{locale:'zh_cn',viewDistance:8,chatFlags:0,chatColors:true,skinParts:127,mainHand:1,enableTextFiltering:false,enableServerListing:true},
        sendPacket:(_packet,guard)=>{assert.equal(guard(),true);},setCompressionThreshold:()=>true,getChunkRate:()=>1,onError(){},
        onConfiguration(event){assert.ok(options.sessionPort.beginConfiguration(event));current.beginConfiguration(event);},
        onPacket:(packet,stamp)=>current.reduce(packet,stamp)});
      protocol=lifecycle;
      return {start:()=>{started=lifecycle.start();return started;},close:deadline=>{lifecycle.close();current.close(deadline);}};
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
  const receive=(name,params)=>lifecycle.receive(/** @type {import('../src/adapters/minecraft/protocolLifecycle.js').IncomingPacket} */(boundary.decode(boundary.encode({name,params}))));
  return {domain:selected,receive,
    respawn:()=>lifecycle.receive({state:'play',direction:'toClient',data:{name:'respawn',params:{worldState,copyMetadata:0}}})};
}

/** @param {number} [id] */
function item(id) {
  return id===undefined?{itemCount:0}:{itemCount:1,itemId:id,addedComponentCount:0,removedComponentCount:0,components:[],removeComponents:[]};
}

test('窗口事件从完整协议进入领域，与玩家槽位共同发布并在重生时失效',async t=>{
  const {domain,receive,respawn}=await fixture(t);
  const owned=playerApplicationFixture();t.after(owned.close);
  const application=createPlayerApplication({bots:[{...owned.bots[0],observations:createPlayerObservations({domain,readItemName:id=>readBuiltinItemNames(id)?.zh_cn??null})}],allowedBotNames:['A'],defaultBotName:'A'});
  t.after(()=>application.dispose());
  let requestId=0;
  /** @param {Record<string,unknown>} [page] */
  const query=(page={})=>application.call('inspect_inventory',{intent:'window',...page},{requestKey:'window-'+ ++requestId,signal:new AbortController().signal});
  await receive('window_items',{windowId:0,stateId:1,items:Array.from({length:46},()=>item()),carriedItem:item()});
  await receive('open_window',{windowId:1,inventoryType:0,windowTitle:{type:'string',value:'箱子'}});
  assert.equal(domain.inventoryPort.window()?.window?.layout.slotCount,45);
  assert.equal(domain.inventoryPort.snapshot().complete,false);
  const partial=await query();assert.ok('data' in partial);assert.equal(partial.data?.status,'partial');
  const slots=Array.from({length:45},()=>item());slots[0]=item(1);slots[36]=item(2);
  await receive('window_items',{windowId:1,stateId:2,items:slots,carriedItem:item()});
  const window=domain.inventoryPort.window()?.window;assert.ok(window);
  assert.equal(window.complete,true);assert.equal(domain.inventoryPort.snapshot().slots[36],window.slots[36]);
  const page=/** @type {any} */(await query({offset:0,limit:2}));
  assert.equal(page.kind,'result');assert.equal(page.data.status,'observed');assert.equal(page.data.window.slots.length,2);
  assert.equal(page.data.window.hasMore,true);assert.equal(page.data.window.titleStatus,'observed');
  assert.equal(page.data.window.slots[0].item.displayName,'石头');
  assert.equal(page.data.window.title.content.text,'箱子');
  const rest=/** @type {any} */(await query({offset:36,limit:45}));
  assert.equal(rest.data.window.slots[0].slot,36);assert.equal(rest.data.window.hasMore,false);
  const serialized=JSON.stringify(rest);
  for(const field of ['stateId','entityRevision','sessionRef','generation','source'])assert.equal(serialized.includes(field),false,field);
  await receive('craft_progress_bar',{windowId:1,property:0,value:6});
  assert.deepEqual(domain.inventoryPort.window()?.window?.properties,[{property:0,value:6}]);
  await receive('set_slot',{windowId:-2,stateId:3,slot:0,item:item(3)});
  assert.equal(domain.inventoryPort.window()?.window?.slots[36],domain.inventoryPort.snapshot().slots[36]);
  await receive('close_window',{windowId:1});
  assert.equal(domain.inventoryPort.window()?.window,null);
  assert.equal(domain.inventoryPort.snapshot().complete,false);
  const closed=await query();assert.ok('data' in closed);assert.deepEqual(closed.data,{status:'closed',window:null});
  await respawn();
  assert.equal(domain.inventoryPort.window()?.scope.entityRevision,2);
  assert.equal(domain.inventoryPort.window()?.window,null);
  assert.equal(window.complete,true);assert.equal(window.stateId,2);
});
