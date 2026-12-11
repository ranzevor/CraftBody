import test from 'node:test';
import assert from 'node:assert/strict';
import { createWirePreflight } from '../src/adapters/minecraft/wirePreflight.js';
import { createWireEncoder } from '../src/adapters/minecraft/wireEncoder.js';
import { createPacketBoundary } from '../src/adapters/minecraft/packetBoundary.js';
import { WireReadError } from '../src/adapters/minecraft/wireCursor.js';
import { WireWriteError } from '../src/adapters/minecraft/wireWriter.js';
import { particleTypes } from './helpers/particleWire.js';
import { metadataData, metadataVarInt as varint } from './helpers/metadataWire.js';

const names=Object.freeze(["angry_villager","block","block_marker","bubble","cloud","crit","damage_indicator","dragon_breath","dripping_lava","falling_lava","landing_lava","dripping_water","falling_water","dust","dust_color_transition","effect","elder_guardian","enchanted_hit","enchant","end_rod","entity_effect","explosion_emitter","explosion","gust","small_gust","gust_emitter_large","gust_emitter_small","sonic_boom","falling_dust","firework","fishing","flame","infested","cherry_leaves","sculk_soul","sculk_charge","sculk_charge_pop","soul_fire_flame","soul","flash","happy_villager","composter","heart","instant_effect","item","vibration","item_slime","item_cobweb","item_snowball","large_smoke","lava","mycelium","note","poof","portal","rain","smoke","white_smoke","sneeze","spit","squid_ink","sweep_attack","totem_of_undying","underwater","splash","witch","bubble_pop","current_down","bubble_column_up","nautilus","dolphin","campfire_cosy_smoke","campfire_signal_smoke","dripping_honey","falling_honey","landing_honey","falling_nectar","falling_spore_blossom","ash","crimson_spore","warped_spore","spore_blossom_air","dripping_obsidian_tear","falling_obsidian_tear","landing_obsidian_tear","reverse_portal","white_ash","small_flame","snowflake","dripping_dripstone_lava","falling_dripstone_lava","dripping_dripstone_water","falling_dripstone_water","glow_squid_ink","glow","wax_on","wax_off","electric_spark","scrape","shriek","egg_crack","dust_plume","trial_spawner_detection","trial_spawner_detection_ominous","vault_connection","dust_pillar","ominous_spawning","raid_omen","trial_omen"]);
const payloadIds=new Set([1,2,13,14,20,28,35,44,45,99,105]);
const transition=Buffer.from('0e3f80000040000000404000004080000040a0000040c000003f000000','hex');
const transitionValue={type:'dust_color_transition',data:{fromRed:1,fromGreen:2,fromBlue:3,toRed:4,toGreen:5,toBlue:6,scale:0.5}};
/** @param {number} value */
function f32(value){const bytes=Buffer.alloc(4);bytes.writeFloatBE(value);return bytes;}
/** @param {{x:number,y:number,z:number}} value */
function position(value){const bytes=Buffer.alloc(8);bytes.writeBigUInt64BE((BigInt.asUintN(26,BigInt(value.x))<<38n)|(BigInt.asUintN(26,BigInt(value.z))<<12n)|BigInt.asUintN(12,BigInt(value.y)));return bytes;}
/** @param {number} id */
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
function ports(){const types=/** @type {Record<string,any>} */(particleTypes());return {types,read:createWirePreflight({types,root:'Particle',materialize:true}),write:createWireEncoder({types,root:'Particle'})};}
/** @param {()=>unknown} action @param {string} code */
function rejectsRead(action,code){assert.throws(action,error=>error instanceof WireReadError&&error.code===code);}
/** @param {()=>unknown} action @param {string} code */
function rejectsWrite(action,code){assert.throws(action,error=>error instanceof WireWriteError&&error.code===code);}
/** @param {any} value @returns {any} */
function plain(value){if(Array.isArray(value))return value.map(plain);if(value&&typeof value==='object')return Object.fromEntries(Object.entries(value).map(([key,item])=>[key,plain(item)]));return value;}
function packetData(){
  const data=metadataData(),types=/** @type {Record<string,any>} */(data.protocol.play.toClient.types);
  types.packetWorld=['container',[{name:'longDistance',type:'bool'},...['x','y','z'].map(name=>({name,type:'f64'})),
    ...['offsetX','offsetY','offsetZ','velocityOffset'].map(name=>({name,type:'f32'})),{name:'amount',type:'i32'},{name:'particle',type:'Particle'}]];
  types.packetExplosion=['container',[...['x','y','z'].map(name=>({name,type:'f64'})),{name:'radius',type:'f32'},
    {name:'affectedBlockOffsets',type:['array',{countType:'varint',type:['container',['x','y','z'].map(name=>({name,type:'i8'}))]}]},
    ...['playerMotionX','playerMotionY','playerMotionZ'].map(name=>({name,type:'f32'})),{name:'block_interaction_type',type:'varint'},
    {name:'small_explosion_particle',type:'Particle'},{name:'large_explosion_particle',type:'Particle'},
    {name:'sound',type:'ItemSoundHolder'}]];
  types.ItemSoundHolder=['registryEntryHolder',{baseName:'soundId',otherwise:{name:'data',type:'ItemSoundEvent'}}];
  types.ItemSoundEvent=['container',[{name:'soundName',type:'string'},{name:'fixedRange',type:['option','f32']}]];
  types.packet[1][0].type[1].mappings[41]='world_particles';types.packet[1][0].type[1].mappings[32]='explosion';
  types.packet[1][1].type[1].fields.world_particles='packetWorld';types.packet[1][1].type[1].fields.explosion='packetExplosion';
  return data;
}
/** @param {string} name @param {Buffer} particle */
function packetWire(name,particle){
  if(name==='entity_metadata')return Buffer.concat([Buffer.from([88,1,10,18,1]),particle,Buffer.from([255])]);
  if(name==='world_particles')return Buffer.concat([Buffer.from([41]),Buffer.alloc(45),particle]);
  return Buffer.concat([Buffer.from([32]),Buffer.alloc(28),Buffer.from([0]),Buffer.alloc(12),Buffer.from([0]),particle,Buffer.from([0,1])]);
}
function boundary(data=packetData()){
  let parserCalls=0;
  const port=createPacketBoundary({data,state:'play',direction:'toClient',createDeserializer:()=>({
    parsePacketBuffer:/** @param {Buffer} body */body=>{parserCalls++;assert.deepEqual(body,Buffer.from([1,9]));return {data:{name:'echo',params:{value:9}},metadata:{size:2}};},destroy:()=>{}
  })});
  return {port,calls:()=>parserCalls};
}

test('官方109项粒子目录覆盖98个unit和11个参数类型，来源描述符不被改写',()=>{
  const {types,read,write}=ports(),source=structuredClone(types);assert.equal(names.length,109);assert.equal(payloadIds.size,11);
  let units=0;
  for(let id=0;id<109;id++){
    const {wire,value}=vector(id),decoded=read.validate(wire);assert.equal(decoded.size,wire.length);assert.deepEqual(plain(decoded.value),value);
    assert.deepEqual(write.encode(value),wire);assert.deepEqual(write.encode({...value,type:id}),wire);
    if(!payloadIds.has(id)){units++;assert.equal(Object.hasOwn(decoded.value,'data'),true);assert.equal(decoded.value.data,undefined);}
  }
  assert.equal(units,98);assert.deepEqual(types,source);assert.equal(types.Particle[1][0].type[1].mappings[102],'trial_spawner_detected_player');
});

test('transition独立官方字节按fromRGB、toRGB、scale读取及编码',()=>{
  const {read,write}=ports();assert.deepEqual(plain(read.validate(transition).value),transitionValue);assert.deepEqual(write.encode(transitionValue),transition);
  const data={...transitionValue.data};delete /** @type {any} */(data).scale;
  assert.throws(()=>write.encode({type:'dust_color_transition',data}));
});

test('振动两种来源按packed坐标及signed32/f32完整保留，后续字段不被吞并',()=>{
  const {read,write}=ports(),pos={x:-33554432,y:-2048,z:33554431};
  const block=Buffer.concat([Buffer.from([45,0]),position(pos),varint(-2147483648)]);
  const value={type:'vibration',data:{positionType:'block',position:{x:pos.x,z:pos.z,y:pos.y},ticks:-2147483648}};
  assert.deepEqual(plain(read.validate(block).value),value);assert.deepEqual(write.encode(value),block);
  const entity=Buffer.concat([Buffer.from([45,1]),varint(-2147483648),f32(-0),varint(2147483647)]);
  const current=read.validate(entity).value;assert.equal(current.data.position.entityId,-2147483648);
  assert.ok(Object.is(current.data.position.entityEyeHeight,-0));assert.equal(current.data.ticks,2147483647);assert.deepEqual(write.encode(current),entity);
});

test('未知粒子和振动来源在读写端拒绝，数字字符串和BigInt不能绕过目录',()=>{
  const {read,write}=ports();
  for(const id of [-2147483648,-1,109,2147483647])rejectsRead(()=>read.validate(varint(id)),'unknownParticleType');
  for(const type of [-1,109,2147483647,'0',0n,false,'trial_spawner_detected_player'])rejectsWrite(()=>write.encode({type,data:undefined}),'unknownParticleType');
  for(const id of [-1,2,2147483647])rejectsRead(()=>read.validate(Buffer.concat([Buffer.from([45]),varint(id)])),'unknownVibrationSource');
  for(const positionType of [-1,2,'0',0n,false])rejectsWrite(()=>write.encode({type:'vibration',data:{positionType,position:{x:0,y:0,z:0},ticks:0}}),'unknownVibrationSource');
  assert.deepEqual(plain(read.validate(Buffer.from([0])).value),{type:'angry_villager',data:undefined});
});

test('物品粒子拒绝空数量、负数量、AIR及负编号，非空Slot保留完整字段',()=>{
  const {read,write}=ports();
  for(const wire of [Buffer.from([44,0]),Buffer.concat([Buffer.from([44]),varint(-1)]),Buffer.from('2c01000000','hex'),Buffer.concat([Buffer.from([44,1]),varint(-1),Buffer.from([0,0])])])
    rejectsRead(()=>read.validate(wire),'invalidParticleItem');
  for(const data of [{itemCount:0},{itemCount:-1},{itemCount:1,itemId:0},{itemCount:1,itemId:-1}])
    rejectsWrite(()=>write.encode({type:'item',data}),'invalidParticleItem');
  assert.deepEqual(plain(read.validate(vector(44).wire).value),vector(44).value);
});

test('块粒子负signed32编号拒绝，非负wire编号的读取不替代注册表绑定',()=>{
  const {read,write}=ports();
  for(const id of [1,2,28,105])for(const state of [-1,-2147483648]){
    rejectsRead(()=>read.validate(Buffer.concat([varint(id),varint(state)])),'invalidParticleBlockState');
    rejectsWrite(()=>write.encode({type:names[id],data:state}),'invalidParticleBlockState');
  }
  for(const type of ['block','block_marker','falling_dust','dust_pillar'])assert.equal(plain(read.validate(write.encode({type,data:0})).value).data,0);
});

test('粒子wire保留NaN、Infinity和负零原值，raw scale不进行ParticleOptions构造夹取',()=>{
  const {read,write}=ports();
  const dust=Buffer.from('0d7fc000007f80000080000000ff800000','hex'),value=read.validate(dust).value;
  assert.ok(Number.isNaN(value.data.red));assert.equal(value.data.green,Infinity);assert.ok(Object.is(value.data.blue,-0));assert.equal(value.data.scale,-Infinity);
  assert.deepEqual(write.encode(value),dust);
  for(const signed of [-2147483648,-1,0,2147483647]){
    const wire=Buffer.concat([Buffer.from([99]),varint(signed)]);assert.equal(read.validate(wire).value.data,signed);assert.deepEqual(write.encode({type:'shriek',data:signed}),wire);
  }
  for(const scale of [-10,0,10,Infinity,-Infinity,NaN]){
    const wire=Buffer.concat([Buffer.from([13]),f32(1),f32(2),f32(3),f32(scale)]),raw=read.validate(wire).value.data.scale;
    assert.ok(Number.isNaN(scale)?Number.isNaN(raw):Object.is(raw,scale));
  }
});

test('截断、超长VarInt及尾部字节失败后，同一粒子端口可继续完整读取',()=>{
  const {read}=ports();for(let length=0;length<transition.length;length++)assert.throws(()=>read.validate(transition.subarray(0,length)));
  rejectsRead(()=>read.validate(Buffer.from('8080808080','hex')),'invalidVarInt');
  rejectsRead(()=>read.validate(Buffer.concat([transition,Buffer.from([0])])),'trailingBytes');
  assert.deepEqual(plain(read.validate(transition).value),transitionValue);
  const copy=Buffer.from(transition),saved=read.validate(copy).value;copy.fill(0);assert.equal(saved.data.fromRed,1);saved.data.fromRed=9;
  assert.equal(read.validate(transition).value.data.fromRed,1);
});

test('粒子集合及坐标物化沿用累计节点与步骤预算，预算失败不污染后续读取',()=>{
  const types=/** @type {Record<string,any>} */(particleTypes()),root=['array',{countType:'varint',type:'Particle'}],read=createWirePreflight({types,root,materialize:true});
  const units=Buffer.concat([varint(100),Buffer.alloc(100)]);
  rejectsRead(()=>read.validate(units,{maxNodes:200}),'nodeLimit');rejectsRead(()=>read.validate(units,{maxSteps:10}),'stepLimit');
  assert.equal(read.validate(units).value.length,100);
  const vibration=Buffer.concat([Buffer.from([45,0]),position({x:1,y:64,z:2}),varint(1)]),body=Buffer.concat([varint(20),...Array(20).fill(vibration)]);
  rejectsRead(()=>read.validate(body,{maxNodes:100}),'nodeLimit');assert.equal(read.validate(body).value[19].data.position.y,64);
});

test('粒子来源目录及参数描述符漂移在构造前拒绝，访问器和隐藏转换不执行',()=>{
  /** @type {((types:any)=>void)[]} */
  const changes=[t=>{t.Particle[1][0].type[1].mappings[109]='extra';},t=>{t.Particle[1][0].type[1].mappings[102]='trial_spawner_detection';},
    t=>{t.Particle[1][1].type[1].fields.dust_color_transition[1][3].name='toRed';},t=>{t.Particle[1][1].type[1].fields.item='varint';},
    t=>{t.Particle[1][1].type[1].fields.vibration[1][0].type[1].mappings[2]='extra';},
    t=>{t.position='i64';},t=>{t.position[1][0].name='z';},t=>{t.position[1][1].signed=false;},t=>{t.position[1][2].size=13;},
    t=>{t.Particle[1].length=3;},t=>{t.Particle[1][1].type[1].fields.dust[1].length=5;}];
  for(const change of changes){const types=/** @type {Record<string,any>} */(particleTypes());change(types);rejectsRead(()=>createWirePreflight({types,root:'Particle'}),'invalidParticleCatalog');}
  for(const kind of ['proxy','accessor','toJSON']){
    const types=/** @type {Record<string,any>} */(particleTypes());let calls=0;const get=()=>{calls++;return 'f32';};
    const dust=types.Particle[1][1].type[1].fields.dust;
    if(kind==='proxy')types.Particle[1][1].type[1].fields.dust=new Proxy(dust,{get,ownKeys:()=>{calls++;return [];}});
    if(kind==='accessor')Object.defineProperty(dust,'0',{get});
    if(kind==='toJSON')Object.defineProperty(dust,'toJSON',{value:()=>{calls++;return ['container',[]];}});
    rejectsRead(()=>createWirePreflight({types,root:'Particle'}),'invalidParticleCatalog');assert.equal(calls,0);
  }
});

test('metadata、world_particles与explosion完整采用自有读取，候选parser只处理其他包',t=>{
  const {port,calls}=boundary();t.after(()=>port.dispose());
  for(const name of ['entity_metadata','world_particles','explosion']){
    const wire=packetWire(name,transition),source=Buffer.from(wire),packet=port.decode(wire);
    assert.equal(packet.data.name,name);assert.equal(packet.metadata.size,wire.length);assert.deepEqual(wire,source);
    const params=packet.data.params,particle=name==='entity_metadata'?params.metadata[0].value[0]:name==='world_particles'?params.particle:params.small_explosion_particle;
    assert.deepEqual(particle,transitionValue);assert.deepEqual(port.encode({name,params}),wire);
    if(name==='explosion'){assert.deepEqual(params.large_explosion_particle,{type:'angry_villager',data:undefined});assert.deepEqual(params.sound,{soundId:0});}
  }
  assert.equal(calls(),0);assert.equal(port.decode(Buffer.from([1,9])).data.params.value,9);assert.equal(calls(),1);
});

test('三种粒子包的未知编号和后项失败在候选parser前拒绝，随后合法包恢复',t=>{
  const {port,calls}=boundary();t.after(()=>port.dispose());
  for(const name of ['entity_metadata','world_particles','explosion']){
    for(const particle of [Buffer.from([109]),Buffer.from([45,2]),Buffer.from([44,0])])assert.throws(()=>port.decode(packetWire(name,particle)),/** @param {any} error */error=>error.code==='fieldPreflight');
    const good=packetWire(name,Buffer.from([0]));assert.equal(port.decode(good).data.name,name);
  }
  const wire=Buffer.concat([Buffer.from([88,1,0,0,7,10,18,1,109,255])]);
  assert.throws(()=>port.decode(wire),/** @param {any} error */error=>error.code==='fieldPreflight'&&error.cause.code==='unknownParticleType');assert.equal(calls(),0);
});

test('world_particles和explosion固定入口拒绝内联Particle与字段漂移',()=>{
  /** @type {((data:any)=>void)[]} */
  const changes=[
    d=>{d.protocol.play.toClient.types.packetWorld[1][9].type=d.protocol.types.Particle;},
    d=>{d.protocol.play.toClient.types.packetExplosion[1][9].type=d.protocol.types.Particle;},
    d=>{d.protocol.play.toClient.types.packetWorld[1][8].type='varint';},
    d=>{d.protocol.play.toClient.types.packetExplosion[1][4].type[1].type[1][0].type='u8';},
    d=>{d.protocol.play.toClient.types.packetExplosion[1][11].type='varint';},
    d=>{d.protocol.play.toClient.types.ItemSoundHolder='void';},
    d=>{d.protocol.play.toClient.types.ItemSoundHolder[1].otherwise.name='wrong';},
    d=>{d.protocol.play.toClient.types.ItemSoundEvent[1].pop();}
  ];
  for(const change of changes){const data=packetData();change(data);assert.throws(()=>boundary(data),
    /** @param {any} error */error=>error.code==='invalidCatalog'&&error.cause.code==='invalidParticleCatalog');}
});

/** @param {number} value */
function f64(value){const bytes=Buffer.alloc(8);bytes.writeDoubleBE(value);return bytes;}

test('粒子包的世界坐标、signed爆炸偏移和内联声音保留全参数及特殊浮点',t=>{
  const {port,calls}=boundary();t.after(()=>port.dispose());
  const world=Buffer.concat([Buffer.from([41,1]),f64(1.25),f64(-64),f64(-0),f32(0.25),f32(-0.5),f32(NaN),f32(Infinity),
    Buffer.from('80000000','hex'),transition]);
  const current=port.decode(world).data.params;
  assert.deepEqual(current,{longDistance:true,x:1.25,y:-64,z:-0,offsetX:0.25,offsetY:-0.5,offsetZ:NaN,velocityOffset:Infinity,amount:-2147483648,particle:transitionValue});
  assert.deepEqual(port.encode({name:'world_particles',params:current}),world);
  const explosion=Buffer.concat([Buffer.from([32]),f64(-2),f64(64.5),f64(Infinity),f32(NaN),Buffer.from([2,128,127,255,0,1,2]),
    f32(-0),f32(NaN),f32(Infinity),varint(-1),transition,Buffer.from('14ff112233','hex'),Buffer.from([0,2,97,0,1]),f32(-0)]);
  const exploded=port.decode(explosion).data.params;
  assert.deepEqual(exploded,{x:-2,y:64.5,z:Infinity,radius:NaN,affectedBlockOffsets:[{x:-128,y:127,z:-1},{x:0,y:1,z:2}],
    playerMotionX:-0,playerMotionY:NaN,playerMotionZ:Infinity,block_interaction_type:-1,
    small_explosion_particle:transitionValue,large_explosion_particle:{type:'entity_effect',data:-15654349},
    sound:{data:{soundName:'a\0',fixedRange:-0}}});
  assert.deepEqual(port.encode({name:'explosion',params:exploded}),explosion);assert.equal(calls(),0);
});

test('world_particles与explosion候选产物的普通字段变化也在语义比较中拒绝',()=>{
  for(const name of ['world_particles','explosion']) {
    const data=packetData(),types={...data.protocol.types,...data.protocol.play.toClient.types};
    const writer=createWireEncoder({types,root:'packet'});let alter=true;
    const port=createPacketBoundary({data,state:'play',direction:'toClient',
      createSerializer:()=>({createPacketBuffer:value=>{
        if(alter) {if(name==='world_particles')value.params.x=1;else value.params.playerMotionY=1;}
        return writer.encode(value);
      },destroy:()=>writer.dispose()}),
      createDeserializer:()=>({parsePacketBuffer:()=>{throw new Error('目标包不调用候选parser。');},destroy:()=>{}})
    });
    try {
      const wire=packetWire(name,transition),request=port.decode(wire).data,before=structuredClone(request);
      assert.throws(()=>port.encode(request),/** @param {any} error */error=>error.code==='packetParameterMismatch');
      assert.deepEqual(request,before);alter=false;assert.deepEqual(port.encode(request),wire);
    } finally {port.dispose();}
  }
});
