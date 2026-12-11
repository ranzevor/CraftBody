import test from 'node:test';
import assert from 'node:assert/strict';
import protocol from 'minecraft-protocol';
import minecraftData from 'minecraft-data';
import { createPacketBoundary } from '../../../src/adapters/minecraft/packetBoundary.js';
import { createConfigurationRegistry,synchronizedRegistryIds } from '../../../src/adapters/minecraft/configurationRegistry.js';
import { createProtocolLifecycle,offlinePlayerUuid } from '../../../src/adapters/minecraft/protocolLifecycle.js';

const data=minecraftData('1.21.1');
function compound(value={}) {return {type:'compound',value};}
function geometry(minY=-64,height=512) {return compound({min_y:{type:'int',value:minY},height:{type:'int',value:height},logical_height:{type:'int',value:height}});}
function boundary(state) {return createPacketBoundary({state,direction:'toClient',data,createDeserializer:protocol.createDeserializer});}
function fixture() {
  const controller=new AbortController();let epoch=0;
  const registry=createConfigurationRegistry({sessionEpoch:1,signal:controller.signal,isCurrent:()=>true});
  const stamp=(state='configuration')=>({revision:0,configurationEpoch:epoch,incomingState:state,outgoingState:state,isCurrent:()=>!controller.signal.aborted});
  const begin=()=>{epoch++;registry.beginConfiguration({configurationEpoch:epoch,initial:epoch===1});};
  return {controller,registry,stamp,begin};
}

test('固定公开registry_data经过wire/NBT重建后冻结，signed64及空列表不丢义',()=>{
  const port=boundary('configuration');const f=fixture();f.begin();
  try {
    const raw=compound({long:{type:'long',value:9007199254740993n},bytes:{type:'byteArray',value:[-128,-1,127]},empty:{type:'list',value:{type:255,value:[]}}});
    Object.defineProperty(raw.value,'__proto__',{value:{type:'string',value:'规则\0😀'},enumerable:true});
    for(const id of synchronizedRegistryIds) {
      const value=id==='minecraft:dimension_type'?geometry():raw;
      const decoded=port.decode(port.encode({name:'registry_data',params:{id,entries:[{key:'craftbody:entry',value}]}}));
      f.registry.acceptRegistry(decoded.data.params,f.stamp());
      decoded.data.params.entries[0].value.value.changed={type:'int',value:1};
    }
    const snapshot=f.registry.finishConfiguration(f.stamp());
    const entry=snapshot.tables.find(table=>table.id==='minecraft:damage_type').entries[0];
    assert.equal(entry.value.value.long.value,9007199254740993n);
    assert.deepEqual(entry.value.value.bytes.value,[-128,-1,127]);assert.equal(entry.value.value.empty.value.type,255);
    assert.equal(entry.value.value.__proto__.value,'规则\0😀');assert.equal('changed' in entry.value.value,false);
    assert.ok(Object.isFrozen(entry.value.value.bytes.value));
  } finally {f.registry.dispose();port.dispose();}
});

test('原始wire省略value合法解码但空known packs基线不能据此完成',()=>{
  const port=boundary('configuration');const f=fixture();f.begin();
  try {
    const decoded=port.decode(port.encode({name:'registry_data',params:{id:'minecraft:chat_type',entries:[{key:'minecraft:chat',value:undefined}]}}));
    assert.equal(decoded.data.params.entries[0].value,undefined);
    assert.throws(()=>f.registry.acceptRegistry(decoded.data.params,f.stamp()),error=>error.code==='missingRegistryValue');
    assert.equal(f.registry.inspect().received,false);
  }finally {f.registry.dispose();port.dispose();}
});

test('公开包、生命周期和动态注册组合保持配置重入语义与真实维度ordinal',async()=>{
  const controller=new AbortController();const registry=createConfigurationRegistry({sessionEpoch:1,signal:controller.signal,isCurrent:()=>true});
  const boundaries=new Map();const sent=[];const dimensions=[];let currentSnapshot=null;
  const lifecycle=createProtocolLifecycle({signal:controller.signal,clock:{nowMonoMs:()=>0},isCurrent:()=>true,endpoint:{host:'localhost',port:25565},username:'RegistryFixture',
    clientSettings:{locale:'zh_cn',viewDistance:8,chatFlags:0,chatColors:true,skinParts:127,mainHand:1,enableTextFiltering:false,enableServerListing:false},
    sendPacket:(packet,guard)=>{assert.equal(guard(),true);sent.push(packet);},setCompressionThreshold:()=>true,
    onConfiguration:event=>registry.beginConfiguration(event),
    onPacket:(packet,stamp)=>{
      if(packet.data.name==='registry_data')registry.acceptRegistry(packet.data.params,stamp);
      else if(packet.data.name==='finish_configuration')currentSnapshot=registry.finishConfiguration(stamp);
      else if(packet.state==='play'&&packet.data.name==='login')dimensions.push(registry.resolveDimensionGeometry(packet.data.params.worldState,stamp));
    },getChunkRate:()=>1,onError:()=>{}});
  async function receive(state,name,params={}) {
    let port=boundaries.get(state);if(!port){port=boundary(state);boundaries.set(state,port);}
    const packet=port.decode(port.encode({name,params}));
    await lifecycle.receive({state,direction:'toClient',data:packet.data});
  }
  function login(dimension,name) {return {entityId:7,isHardcore:false,worldNames:[name],maxPlayers:20,viewDistance:8,simulationDistance:8,reducedDebugInfo:false,enableRespawnScreen:true,doLimitedCrafting:false,worldState:{dimension,name,hashedSeed:0n,gamemode:'survival',previousGamemode:-1,isDebug:false,isFlat:false,death:undefined,portalCooldown:0},enforcesSecureChat:false};}
  try {
    await lifecycle.start();await receive('login','success',{uuid:offlinePlayerUuid('RegistryFixture'),username:'RegistryFixture',properties:[],strictErrorHandling:false});
    await receive('configuration','select_known_packs',{packs:[]});assert.deepEqual(sent.find(packet=>packet.name==='select_known_packs').params,{packs:[]});
    for(const id of synchronizedRegistryIds)await receive('configuration','registry_data',{id,entries:[{key:'craftbody:base',value:id==='minecraft:dimension_type'?geometry():compound()}]});
    await receive('configuration','registry_data',{id:'minecraft:dimension_type',entries:[{key:'craftbody:upper',value:geometry(2016,16)}]});
    await receive('configuration','finish_configuration');const first=currentSnapshot;
    await receive('play','login',login(1,'craftbody:independent_world'));
    assert.equal(dimensions[0].dimensionTypeRef,'craftbody:upper');assert.equal(dimensions[0].minY,2016);
    await receive('play','start_configuration');assert.equal(registry.inspect().finalized,false);
    await receive('configuration','finish_configuration');assert.equal(currentSnapshot.tables,first.tables);assert.equal(currentSnapshot.configurationEpoch,2);
    await receive('play','login',login(0,'minecraft:the_nether'));assert.equal(dimensions[1].worldHeight,512);
    await receive('play','start_configuration');
    for(const id of ['minecraft:wolf_variant','minecraft:painting_variant'])await receive('configuration','registry_data',{id,entries:[{key:'craftbody:new',value:compound()}]});
    await receive('configuration','finish_configuration');
    assert.equal(currentSnapshot.tables.length,2);assert.ok(currentSnapshot.coverage.missingRegistryIds.includes('minecraft:dimension_type'));
    await assert.rejects(receive('play','login',login(0,'minecraft:overworld')),error=>error.code==='packetHandlerFailed');
    assert.equal(lifecycle.inspect().terminal.reason,'packetHandlerFailed');assert.equal(dimensions.length,2);
    assert.equal('ready' in registry,false);
  } finally {lifecycle.close();registry.dispose();for(const port of boundaries.values())port.dispose();}
});
