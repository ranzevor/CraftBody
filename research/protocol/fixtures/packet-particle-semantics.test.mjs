import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import protocol from 'minecraft-protocol';
import minecraftData from 'minecraft-data';
import { createWirePreflight } from '../../../src/adapters/minecraft/wirePreflight.js';
import { createWireEncoder } from '../../../src/adapters/minecraft/wireEncoder.js';
import { createPacketBoundary } from '../../../src/adapters/minecraft/packetBoundary.js';

const data=minecraftData('1.21.1');
const names=Object.freeze(["angry_villager","block","block_marker","bubble","cloud","crit","damage_indicator","dragon_breath","dripping_lava","falling_lava","landing_lava","dripping_water","falling_water","dust","dust_color_transition","effect","elder_guardian","enchanted_hit","enchant","end_rod","entity_effect","explosion_emitter","explosion","gust","small_gust","gust_emitter_large","gust_emitter_small","sonic_boom","falling_dust","firework","fishing","flame","infested","cherry_leaves","sculk_soul","sculk_charge","sculk_charge_pop","soul_fire_flame","soul","flash","happy_villager","composter","heart","instant_effect","item","vibration","item_slime","item_cobweb","item_snowball","large_smoke","lava","mycelium","note","poof","portal","rain","smoke","white_smoke","sneeze","spit","squid_ink","sweep_attack","totem_of_undying","underwater","splash","witch","bubble_pop","current_down","bubble_column_up","nautilus","dolphin","campfire_cosy_smoke","campfire_signal_smoke","dripping_honey","falling_honey","landing_honey","falling_nectar","falling_spore_blossom","ash","crimson_spore","warped_spore","spore_blossom_air","dripping_obsidian_tear","falling_obsidian_tear","landing_obsidian_tear","reverse_portal","white_ash","small_flame","snowflake","dripping_dripstone_lava","falling_dripstone_lava","dripping_dripstone_water","falling_dripstone_water","glow_squid_ink","glow","wax_on","wax_off","electric_spark","scrape","shriek","egg_crack","dust_plume","trial_spawner_detection","trial_spawner_detection_ominous","vault_connection","dust_pillar","ominous_spawning","raid_omen","trial_omen"]);
const payloadIds=new Set([1,2,13,14,20,28,35,44,45,99,105]);
const transition=Buffer.from('0e3f80000040000000404000004080000040a0000040c000003f000000','hex');
const transitionValue={type:'dust_color_transition',data:{fromRed:1,fromGreen:2,fromBlue:3,toRed:4,toGreen:5,toBlue:6,scale:0.5}};
function varint(value){const parts=[];do{const part=value&127;value>>>=7;parts.push(part|(value?128:0));}while(value);return Buffer.from(parts);}
function position({x,y,z}){const bytes=Buffer.alloc(8);bytes.writeBigUInt64BE((BigInt.asUintN(26,BigInt(x))<<38n)|(BigInt.asUintN(26,BigInt(z))<<12n)|BigInt.asUintN(12,BigInt(y)));return bytes;}
function plain(value){if(Array.isArray(value))return value.map(plain);if(value&&typeof value==='object')return Object.fromEntries(Object.entries(value).map(([key,item])=>[key,plain(item)]));return value;}
function vector(id){
  if([1,2,28,105].includes(id))return {wire:Buffer.concat([varint(id),varint(1)]),value:{type:names[id],data:1}};
  if(id===13)return {wire:Buffer.from('0d3f80000040000000404000003f000000','hex'),value:{type:'dust',data:{red:1,green:2,blue:3,scale:0.5}}};
  if(id===14)return {wire:transition,value:transitionValue};
  if(id===20)return {wire:Buffer.from('14ff112233','hex'),value:{type:'entity_effect',data:-15654349}};
  if(id===35)return {wire:Buffer.from('233fc00000','hex'),value:{type:'sculk_charge',data:1.5}};
  if(id===44)return {wire:Buffer.from('2c01010000','hex'),value:{type:'item',data:{itemCount:1,itemId:1,addedComponentCount:0,removedComponentCount:0,components:[],removeComponents:[]}}};
  if(id===45)return {wire:Buffer.from('2d01073f80000001','hex'),value:{type:'vibration',data:{positionType:'entity',position:{entityId:7,entityEyeHeight:1},ticks:1}}};
  if(id===99)return {wire:Buffer.concat([varint(99),varint(-1)]),value:{type:'shriek',data:-1}};
  return {wire:varint(id),value:{type:names[id],data:undefined}};
}
function packetWire(name,particle){
  if(name==='entity_metadata')return Buffer.concat([Buffer.from([88,1,10,18,1]),particle,Buffer.from([255])]);
  if(name==='world_particles')return Buffer.concat([Buffer.from([41]),Buffer.alloc(45),particle]);
  return Buffer.concat([Buffer.from([32]),Buffer.alloc(28),Buffer.from([0]),Buffer.alloc(12),Buffer.from([0]),particle,Buffer.from([0,1])]);
}
function boundary(injected=false){
  let parserCalls=0,writerCalls=0;
  const port=createPacketBoundary({data,state:'play',direction:'toClient',createDeserializer:options=>{
    const parser=protocol.createDeserializer(options);
    return {parsePacketBuffer:bytes=>{parserCalls++;return parser.parsePacketBuffer(bytes);},destroy:()=>parser.destroy()};
  },...(injected?{createSerializer:options=>{
    const writer=protocol.createSerializer(options);
    return {createPacketBuffer:packet=>{writerCalls++;return writer.createPacketBuffer(packet);},destroy:()=>writer.destroy()};
  }}:{})});
  return {port,counts:()=>({parserCalls,writerCalls})};
}

test('固定公开1.21.1来源表保持摘要及109项布局，官方名称由独立目录验证',()=>{
  const bytes=readFileSync(new URL('../node_modules/minecraft-data/minecraft-data/data/pc/1.21.1/protocol.json',import.meta.url));
  assert.equal(bytes.length,247587);assert.equal(createHash('sha256').update(bytes).digest('hex'),'1f5f23d1d1425a12d1b46d78dbc2b79038ea456cc1be11c942a79bebd8d3f43a');
  const read=createWirePreflight({types:data.protocol.types,root:'Particle',materialize:true}),write=createWireEncoder({types:data.protocol.types,root:'Particle'}),source=structuredClone(data.protocol);
  let units=0;assert.equal(names.length,109);assert.equal(payloadIds.size,11);
  for(let id=0;id<109;id++){
    const {wire,value}=vector(id);assert.deepEqual(plain(read.validate(wire).value),value);assert.deepEqual(write.encode(value),wire);
    assert.deepEqual(write.encode({...value,type:id}),wire);if(!payloadIds.has(id))units++;
  }
  assert.equal(units,98);assert.deepEqual(data.protocol,source);
});

test('固定公开依赖组合对metadata全部109粒子使用自有物化结果',()=>{
  const {port,counts}=boundary(),source=structuredClone(data.protocol);
  try{for(let id=0;id<109;id++){
    const {wire,value}=vector(id),packetBody=packetWire('entity_metadata',wire),packet=port.decode(packetBody);
    assert.equal(packet.metadata.size,packetBody.length);assert.deepEqual(packet.data.params.metadata,[{key:10,type:'particles',value:[value]}]);
    assert.deepEqual(port.encode({name:'entity_metadata',params:packet.data.params}),packetBody);
  }
  assert.equal(counts().parserCalls,0);assert.deepEqual(data.protocol,source);
  }finally{port.dispose();}
});

test('原公开parser独立复现transition错序、两个旧名称、未知目录和空物品差异',()=>{
  const parser=protocol.createDeserializer({version:'1.21.1',state:'play',isServer:false,noErrorLogging:true}),{port}=boundary();
  try{
    const body=Buffer.from('58010a12010e3f80000040000000404000004080000040a0000040c000003f000000ff','hex');
    const raw=parser.parsePacketBuffer(body).data.params.metadata[0].value[0];
    assert.deepEqual(raw.data,{fromRed:1,fromGreen:2,fromBlue:3,scale:4,toRed:5,toGreen:6,toBlue:0.5});
    assert.deepEqual(port.decode(body).data.params.metadata[0].value[0],transitionValue);
    for(const [id,oldName] of [[102,'trial_spawner_detected_player'],[103,'trial_spawner_detected_player_ominous']]){
      const wire=packetWire('entity_metadata',varint(id));assert.equal(parser.parsePacketBuffer(wire).data.params.metadata[0].value[0].type,oldName);
      assert.equal(port.decode(wire).data.params.metadata[0].value[0].type,names[id]);
    }
    for(const hex of ['58010a12016dff','58010a12012d0201ff','58010a12012c00ff','58010a12012c01000000ff']){
      const wire=Buffer.from(hex,'hex');assert.equal(parser.parsePacketBuffer(wire).data.params.metadata[0].value.length,1);
      assert.throws(()=>port.decode(wire),error=>error.code==='fieldPreflight');
    }
  }finally{parser.destroy();port.dispose();}
});

test('metadata、world_particles与explosion的候选parser隔离同时保持普通包解析',()=>{
  const {port,counts}=boundary();
  try{for(const name of ['entity_metadata','world_particles','explosion']){
    const wire=packetWire(name,transition),packet=port.decode(wire),params=packet.data.params;
    assert.equal(packet.metadata.size,wire.length);
    const particle=name==='entity_metadata'?params.metadata[0].value[0]:name==='world_particles'?params.particle:params.small_explosion_particle;
    assert.deepEqual(particle,transitionValue);assert.deepEqual(port.encode({name,params}),wire);
    if(name==='explosion'){assert.deepEqual(params.large_explosion_particle,{type:'angry_villager',data:undefined});assert.deepEqual(params.sound,{soundId:0});}
  }
  assert.equal(counts().parserCalls,0);
  const health=port.decode(Buffer.from('5d41a000001440a00000','hex'));assert.equal(health.data.name,'update_health');assert.equal(counts().parserCalls,1);
  }finally{port.dispose();}
});

test('注入公开serializer的transition错序产物在相同长度下拒绝，正确分支仍可编码',()=>{
  const writer=protocol.createSerializer({version:'1.21.1',state:'play',isServer:true}),{port,counts}=boundary(true);
  try{
    const request={name:'entity_metadata',params:{entityId:1,metadata:[{key:10,type:'particles',value:[transitionValue]}]}};
    const old=writer.createPacketBuffer(request);assert.equal(old.length,packetWire('entity_metadata',transition).length);
    assert.notDeepEqual(old,packetWire('entity_metadata',transition));
    assert.throws(()=>port.encode(request),error=>error.code==='packetParameterMismatch');assert.equal(counts().writerCalls,1);
    for(const id of [0,1,13,20,35,44,45,99,108]){
      const {wire,value}=vector(id),params={entityId:1,metadata:[{key:10,type:'particles',value:[value]}]};
      assert.deepEqual(port.encode({name:'entity_metadata',params}),packetWire('entity_metadata',wire));
    }
    assert.equal(counts().parserCalls,0);
  }finally{writer.destroy();port.dispose();}
});

test('三种真实包表的未知粒子、未知振动、空物品、负块编号及截断失败后可恢复',()=>{
  const {port,counts}=boundary();
  try{for(const name of ['entity_metadata','world_particles','explosion']){
    for(const particle of [Buffer.from([109]),Buffer.from([45,2]),Buffer.from([44,0]),Buffer.concat([Buffer.from([1]),varint(-1)])])
      assert.throws(()=>port.decode(packetWire(name,particle)),error=>error.code==='fieldPreflight');
    const wire=packetWire(name,transition);
    for(let length=1;length<wire.length;length++)assert.throws(()=>port.decode(wire.subarray(0,length)));
    assert.equal(port.decode(wire).data.name,name);
  }
  assert.equal(counts().parserCalls,0);
  }finally{port.dispose();}
});

test('公开描述符组合保留signed VarInt及raw浮点，累计预算失败不改变恢复结果',()=>{
  const read=createWirePreflight({types:data.protocol.types,root:'Particle',materialize:true}),write=createWireEncoder({types:data.protocol.types,root:'Particle'});
  for(const signed of [-2147483648,-1,0,2147483647]){
    const wire=Buffer.concat([Buffer.from([99]),varint(signed)]);assert.equal(read.validate(wire).value.data,signed);assert.deepEqual(write.encode({type:'shriek',data:signed}),wire);
  }
  const dust=Buffer.from('0d7fc000007f80000080000000ff800000','hex'),raw=read.validate(dust).value;
  assert.ok(Number.isNaN(raw.data.red));assert.equal(raw.data.green,Infinity);assert.ok(Object.is(raw.data.blue,-0));assert.equal(raw.data.scale,-Infinity);
  assert.deepEqual(write.encode(raw),dust);
  const vibration=Buffer.concat([Buffer.from([45,0]),position({x:-33554432,y:-2048,z:33554431}),varint(-1)]);
  assert.equal(read.validate(vibration).value.data.position.y,-2048);assert.equal(read.validate(vibration).value.data.ticks,-1);
  const array=createWirePreflight({types:data.protocol.types,root:['array',{countType:'varint',type:'Particle'}],materialize:true});
  const body=Buffer.concat([varint(100),Buffer.alloc(100)]);
  assert.throws(()=>array.validate(body,{maxNodes:200}),error=>error.code==='nodeLimit');
  assert.throws(()=>array.validate(body,{maxSteps:10}),error=>error.code==='stepLimit');
  assert.equal(array.validate(body).value.length,100);
});
