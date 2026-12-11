import test from 'node:test';
import assert from 'node:assert/strict';
import protocol from 'minecraft-protocol';
import minecraftData from 'minecraft-data';
import { createPacketBoundary } from '../../../src/adapters/minecraft/packetBoundary.js';
import { createConfigurationRegistry } from '../../../src/adapters/minecraft/configurationRegistry.js';
import { playerSpawnInput } from '../../../src/adapters/minecraft/playerSpawnInput.js';
import { createPlayerIdentity } from '../../../src/world/playerIdentity.js';

const data=minecraftData('1.21.1'),mappings=data.protocol.play.toClient.types.packet[1][0].type[1].mappings;
const id=name=>Number(Object.keys(mappings).find(key=>mappings[key]===name));
const signed=byte=>byte<128?byte:byte-256;
function varint(value){const bytes=[];do{const part=value&127;value>>>=7;bytes.push(value?part|128:part);}while(value);return Buffer.from(bytes);}
function string(value){const bytes=Buffer.from(value,'utf8');return Buffer.concat([varint(bytes.length),bytes]);}
function packet(name,entityId=7,current=0,previous=255,seed=0n){const entity=Buffer.alloc(4);entity.writeInt32BE(entityId);const hashed=Buffer.alloc(8);hashed.writeBigInt64BE(seed);
  const spawn=Buffer.concat([Buffer.from([0]),string('overworld'),hashed,Buffer.from([current,previous,0,0,0,0])]);
  return name==='login'?Buffer.concat([varint(id(name)),entity,Buffer.from([0,0,1,2,3,0,1,0]),spawn,Buffer.from([0])]):Buffer.concat([varint(id(name)),spawn,Buffer.from([3])]);}
function boundary(state='play'){return createPacketBoundary({data,state,direction:'toClient',createDeserializer:protocol.createDeserializer});}
function binding(revision=1){return {sessionRef:'identity-fixture',epoch:1,configurationEpoch:1,dimensionEpoch:revision-1,entityRevision:revision};}
function dimension(name='minecraft:overworld',key='minecraft:overworld'){return {sessionEpoch:1,configurationEpoch:1,dimensionRef:name,dimensionTypeRef:key,dimensionTypeId:0,minY:-64,worldHeight:384,logicalHeight:384};}

test('固定公开login/respawn包经具名转换核验全部256模式字节，原ID和seed来源保持',{timeout:10000},()=>{
  const before=JSON.stringify(data.protocol),port=boundary(),known=new Map([[0,0],[1,1],[2,2],[3,3]]);
  try{for(const name of ['login','respawn'])for(let byte=0;byte<256;byte++){
    const wire=packet(name,-2147483648,byte,byte,-9223372036854775808n),decoded=port.decode(wire),spawnInfo=playerSpawnInput(decoded.data.params.worldState);
    assert.equal(decoded.metadata.size,wire.length);assert.equal(spawnInfo.rawGamemode,signed(byte));assert.equal(spawnInfo.rawPreviousGamemode,signed(byte));
    assert.equal(Object.hasOwn(decoded.data.params.worldState,'death'),true);assert.equal(decoded.data.params.worldState.death,undefined);
    assert.equal(spawnInfo.deathLocation,null);assert.equal(spawnInfo.hashedBiomeSeed,-9223372036854775808n);
    if(name==='login')assert.equal(decoded.data.params.entityId,-2147483648);
    const base=createPlayerIdentity({scope:binding(),sequence:1,entityId:name==='login'?decoded.data.params.entityId:-2147483648,spawnInfo,resolvedDimension:dimension()});
    const state=name==='respawn'?base.respawn({scope:binding(2),sequence:2,spawnInfo,resolvedDimension:dimension()}):base;
    try{const info=state.snapshot().spawnInfo;assert.equal(info.gamemode,known.get(signed(byte))??0);assert.equal(info.previousGamemode,signed(byte)===-1?null:known.get(signed(byte))??0);
      assert.equal(state.snapshot().entityId,-2147483648);assert.equal(state.snapshot().source.kind,name);}
    finally{state.dispose();base.dispose();}
  }}finally{port.dispose();}
  assert.equal(JSON.stringify(data.protocol),before);
});

test('自有编码与公开解析保留死亡世界packed坐标、seed及signed32 cooldown，再接入身份',()=>{
  const port=boundary();try{
    const params={entityId:2147483647,isHardcore:false,worldNames:['overworld'],maxPlayers:1,viewDistance:8,simulationDistance:8,reducedDebugInfo:false,enableRespawnScreen:true,doLimitedCrafting:false,
      worldState:{dimension:0,name:'overworld',hashedSeed:9223372036854775807n,gamemode:'creative',previousGamemode:-2,isDebug:true,isFlat:true,
        death:{dimensionName:'the_end',location:{x:-33554432,y:-2048,z:33554431}},portalCooldown:-2147483648},enforcesSecureChat:false};
    const before=structuredClone(params),packet=port.decode(port.encode({name:'login',params})),spawnInfo=playerSpawnInput(packet.data.params.worldState);
    const state=createPlayerIdentity({scope:binding(),sequence:1,entityId:packet.data.params.entityId,spawnInfo,resolvedDimension:dimension()});
    try{const value=state.snapshot();assert.equal(value.entityId,2147483647);assert.equal(value.spawnInfo.hashedBiomeSeed,9223372036854775807n);
      assert.deepEqual(value.spawnInfo.deathLocation,{dimensionRef:'minecraft:the_end',receivedDimensionRef:'the_end',position:{x:-33554432,y:-2048,z:33554431}});
      assert.equal(value.spawnInfo.portalCooldown,-2147483648);assert.equal(value.spawnInfo.gamemode,1);assert.equal(value.spawnInfo.previousGamemode,0);}
    finally{state.dispose();}assert.deepEqual(params,before);
  }finally{port.dispose();}
});

test('真实注册表长键经解析后进入身份及重生，canonical32777不会被二次raw校验拒绝',()=>{
  const raw='a'.repeat(32767),canonical='minecraft:'+raw,config=boundary('configuration'),play=boundary();
  const controller=new AbortController(),registry=createConfigurationRegistry({sessionEpoch:1,signal:controller.signal,isCurrent:()=>true});
  const stamp={revision:0,configurationEpoch:1,incomingState:'configuration',outgoingState:'configuration',isCurrent:()=>true};
  const geometry={type:'compound',value:{min_y:{type:'int',value:-64},height:{type:'int',value:384},logical_height:{type:'int',value:384}}};
  try{
    registry.beginConfiguration({configurationEpoch:1,initial:true});
    for(const [id,value] of [['minecraft:wolf_variant',{type:'compound',value:{}}],['minecraft:painting_variant',{type:'compound',value:{}}],['minecraft:dimension_type',geometry]]){
      const decoded=config.decode(config.encode({name:'registry_data',params:{id,entries:[{key:raw,value}]}}));registry.acceptRegistry(decoded.data.params,stamp);
    }
    registry.finishConfiguration(stamp);
    const worldState={dimension:0,name:raw,hashedSeed:0n,gamemode:'survival',previousGamemode:-1,isDebug:false,isFlat:false,death:undefined,portalCooldown:0};
    const playStamp={...stamp,incomingState:'play',outgoingState:'play'};
    const resolvedDimension=registry.resolveDimensionGeometry(worldState,playStamp);
    assert.equal(resolvedDimension.dimensionRef,canonical);assert.equal(resolvedDimension.dimensionTypeRef,canonical);
    const decoded=play.decode(play.encode({name:'respawn',params:{worldState,copyMetadata:3}})),spawnInfo=playerSpawnInput(decoded.data.params.worldState);
    const base=createPlayerIdentity({scope:binding(),sequence:1,entityId:1,spawnInfo,resolvedDimension});
    const next=base.respawn({scope:binding(2),sequence:2,spawnInfo,resolvedDimension});
    try{assert.equal(next.snapshot().resolvedDimension.dimensionTypeRef,canonical);assert.equal(next.snapshot().spawnInfo.receivedDimensionRef,raw);}
    finally{base.dispose();next.dispose();}
  }finally{registry.dispose();config.dispose();play.dispose();}
});
