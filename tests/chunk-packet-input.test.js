import test from 'node:test';
import assert from 'node:assert/strict';
import { createChunkPacketInput } from '../src/adapters/minecraft/chunkPacketInput.js';
import { WorldStateError } from '../src/contracts/world-state.js';
import { minecraftBlockRules } from '../src/adapters/minecraft/blockRulesData.js';
import { WireReadError } from '../src/adapters/minecraft/wireCursor.js';
import { createPacketBoundary } from '../src/adapters/minecraft/packetBoundary.js';
import { minecraftProtocolData } from '../src/adapters/minecraft/protocolData.js';

/** @param {number} value */
function varint(value){const bytes=[];let number=value>>>0;do{const byte=number&127;number>>>=7;bytes.push(byte|(number?128:0));}while(number);return Buffer.from(bytes);}
/** @param {number} bits @param {number[]} values @param {number[]|null} entries */
function container(bits,values,entries=null) {
  const chunks=[Buffer.from([bits&255])];
  if(bits===0)return Buffer.concat([...chunks,varint(values[0]),varint(0)]);
  if(entries)chunks.push(varint(entries.length),...entries.map(varint));
  const effective=bits<0||!entries?(values.length===4096?15:8):values.length===4096?Math.max(4,bits):bits;
  const perWord=Math.floor(64/effective),count=Math.ceil(values.length/perWord);chunks.push(varint(count));
  for(let word=0;word<count;word++){let number=0n;for(let local=0;local<perWord;local++){const index=word*perWord+local;if(index<values.length)number|=BigInt(values[index])<<BigInt(local*effective);}const bytes=Buffer.alloc(8);bytes.writeBigUInt64BE(number);chunks.push(bytes);}
  return Buffer.concat(chunks);
}
const dimension=Object.freeze({sessionEpoch:1,configurationEpoch:1,dimensionRef:'craftbody:world',dimensionTypeRef:'craftbody:type',dimensionTypeId:0,minY:-16,worldHeight:16,logicalHeight:16});
const decoder=createChunkPacketInput({blockStateCount:26684});
/** @param {Buffer} bytes @param {Record<string,unknown>} [change] */
function packet(bytes,change={}){return {x:-1,z:-2,heightmaps:{type:'compound',value:{}},chunkData:bytes,blockEntities:[],skyLightMask:[],blockLightMask:[],emptySkyLightMask:[],emptyBlockLightMask:[],skyLight:[],blockLight:[],...change};}
/** @param {number} [block] @param {number} [biome] */
function singleton(block=1,biome=0){return Buffer.concat([Buffer.from([0,0]),container(0,[block]),container(0,[biome])]);}
/** @param {string} code */
function error(code){return /** @param {unknown} value */value=>value instanceof WorldStateError&&value.code===code;}

test('单值区块使用真实维度；精确消费并拒绝不存在的方块和动态biome序号',()=>{
  const value=decoder.column(packet(singleton(26683,129)),dimension,130);
  assert.equal(value.sections.length,1);assert.equal(value.sections[0].blockStates[4095],26683);assert.equal(value.sections[0].biomes[63],129);
  assert.throws(()=>decoder.column(packet(Buffer.concat([singleton(),Buffer.from([0])])),dimension,130),value=>value instanceof WireReadError&&value.code==='trailingBytes');
  assert.throws(()=>decoder.column(packet(singleton().subarray(0,-1)),dimension,130),value=>value instanceof WireReadError&&value.code==='truncated');
  assert.throws(()=>decoder.column(packet(singleton(26684)),dimension,130),error('unknownWorldRegistryId'));
  assert.throws(()=>decoder.column(packet(singleton(1,130)),dimension,130),error('unknownWorldRegistryId'));
  const wrong=singleton();wrong[4]=1;assert.throws(()=>decoder.column(packet(wrong),dimension,130),error('invalidChunkStorage'));
});

test('重载后的下界区段依据当前格子计算占用，流体变化保留的旧计数仍有上界',()=>{
  const lava=minecraftBlockRules.stateByName?.('minecraft:lava');
  const air=minecraftBlockRules.stateByName?.('minecraft:cave_air');
  assert.ok(lava?.fluid&&air?.isAir);
  const real=createChunkPacketInput({blockStateCount:minecraftBlockRules.stateCount,blockRules:minecraftBlockRules});
  /** @param {number} header @param {number} liquid @param {number} [empty] */
  function input(header,liquid,empty=0){
    const count=Buffer.alloc(2);count.writeInt16BE(header);
    const ids=Array.from({length:4096},(_,i)=>i<liquid?1:i<liquid+empty?2:0);
    return packet(Buffer.concat([count,container(4,ids,[1,liquidId,emptyId]),container(0,[0])]));
  }
  const liquidId=lava.stateId,emptyId=air.stateId;
  const sample=input(6544,2448);
  const full=real.column(sample,dimension,130).sections[0];
  assert.equal(full.nonAirBlockCount,4096);assert.equal(full.blockStates[2447],liquidId);
  assert.equal(full.blockStates[2448],1);
  assert.equal(real.column(input(4097,2,1),dimension,130).sections[0].nonAirBlockCount,4095);
  assert.equal(real.column(input(8192,4096),dimension,130).sections[0].nonAirBlockCount,4096);
  assert.equal(real.column(input(4096,4096),dimension,130).sections[0].nonAirBlockCount,4096);
  // 熔岩流动之后，原版已有的区段头可只包含部分流体计数。
  assert.equal(real.column(input(3167,12,937),dimension,130).sections[0].nonAirBlockCount,3159);
  assert.equal(real.column(input(6543,2448),dimension,130).sections[0].nonAirBlockCount,4096);
  assert.throws(()=>decoder.column(sample,dimension,130),error('invalidWorldInput'));
  // 回填岩浆池并没有清零历史流体计数，不能按剩余流体数拒绝合法区段。
  assert.equal(real.column(input(4799,0),dimension,130).sections[0].nonAirBlockCount,4096);
  assert.equal(real.column(input(4097,0,4095),dimension,130).sections[0].nonAirBlockCount,1);
  assert.equal(real.column(input(4096,0,4096),dimension,130).sections[0].nonAirBlockCount,0);
  for(const bad of [input(6543,0,1650),input(6545,2448,1648),input(4097,0,4096),input(4098,0,4095),
    input(3158,12,937),input(8193,4096),input(-1,0)])
    assert.throws(()=>real.column(bad,dimension,130),error('invalidWorldInput'));
});

test('局部4位非跨long索引与1–3位规范化；255按客户端全局策略解释',()=>{
  const values=Array.from({length:4096},(_,index)=>index%2);
  for(const bits of [1,4,8]) {
    const raw=Buffer.concat([Buffer.from([0x10,0]),container(bits,values,[0,1]),container(0,[0])]);
    const value=decoder.column(packet(raw),dimension,130).sections[0];
    for(const index of [0,1,15,16,4094,4095])assert.equal(value.blockStates[index],index%2);
  }
  for(const bits of [9,15,-1]){
    const raw=Buffer.concat([Buffer.from([0x10,0]),container(bits,Array(4096).fill(26683)),container(0,[129])]);
    assert.equal(decoder.column(packet(raw),dimension,130).sections[0].blockStates[4095],26683);
  }
  const bad=values.slice();bad[4095]=2;
  assert.throws(()=>decoder.column(packet(Buffer.concat([Buffer.from([0,0]),container(4,bad,[0,1]),container(0,[0])])),dimension,130),error('invalidChunkPaletteIndex'));
});

test('动态biome全局位宽依据130项当前目录，并保留x最快、z次之、y最后顺序',()=>{
  const biomes=Array.from({length:64},(_,index)=>index+64);
  const raw=Buffer.concat([Buffer.from([0,0]),container(0,[0]),container(4,biomes)]);
  const value=decoder.column(packet(raw),dimension,130);
  assert.equal(value.sections[0].biomes[0],64);assert.equal(value.sections[0].biomes[63],127);
  assert.throws(()=>decoder.column(packet(raw),dimension,64),error('invalidChunkStorage'));
  const high={...dimension,minY:16,worldHeight:32,logicalHeight:32};
  assert.equal(decoder.column(packet(Buffer.concat([singleton(),singleton(2)])),high,130).sections[1].blockStates[0],2);
  assert.throws(()=>decoder.column(packet(singleton()),{...dimension,worldHeight:17},130),error('invalidWorldGeometry'));
});

test('生物群系更新按具名包的Z/X线序与当前维度精确读取全部区段',()=>{
  const boundary=createPacketBoundary({state:'play',direction:'toClient',data:minecraftProtocolData});
  try {
    const data=Buffer.concat([container(0,[129]),container(0,[3])]);
    const wire=boundary.encode({name:'chunk_biomes',params:{biomes:[{position:{x:-1,z:2},data}]}});
    const packet=boundary.decode(wire);
    const result=decoder.biomes(packet.data.params,{...dimension,worldHeight:32,logicalHeight:32},130);
    assert.equal(result[0].x,-1);assert.equal(result[0].z,2);
    assert.equal(result[0].biomes[0][63],129);assert.equal(result[0].biomes[1][0],3);
    assert.throws(()=>decoder.biomes(packet.data.params,dimension,130),value=>value instanceof WireReadError&&value.code==='trailingBytes');
    assert.throws(()=>decoder.biomes({biomes:[{position:{x:0,z:0},data:container(0,[130])}]},dimension,130),error('unknownWorldRegistryId'));
  } finally {boundary.dispose();}
});

test('光照掩码与数组严格对应；空标记、未覆盖以及边界区段分别保留',()=>{
  const input=packet(singleton(),{skyLightMask:[2n],emptySkyLightMask:[1n],skyLight:[Array(2048).fill(0x9f)],emptyBlockLightMask:[4n]});
  const value=decoder.column(input,dimension,130);
  assert.equal(value.light.sky[0].data,null);assert.equal(value.light.sky[1].data?.[0],0x9f);assert.equal(value.light.block[0].sectionIndex,2);
  assert.throws(()=>decoder.column({...input,emptySkyLightMask:[2n]},dimension,130),error('invalidLightMask'));
  assert.throws(()=>decoder.column({...input,skyLightMask:[8n]},dimension,130),error('invalidLightMask'));
  assert.throws(()=>decoder.column({...input,skyLight:[]},dimension,130),error('invalidLightData'));
  assert.throws(()=>decoder.column({...input,skyLight:[Array(2047).fill(0)]},dimension,130),error('invalidLightData'));
  assert.throws(()=>decoder.column({...input,skyLight:[Array(2048).fill(256)]},dimension,130),error('invalidWorldInput'));
  assert.throws(()=>decoder.column({...input,skyLightMask:[],emptySkyLightMask:[]},dimension,130),error('invalidLightData'));
});

test('方块增量与实体使用绝对坐标；区块卸载字段顺序按1.21.1',()=>{
  assert.deepEqual(decoder.blockChange({location:{x:-1,y:-16,z:-17},type:1}),[{position:{x:-1,y:-16,z:-17},stateId:1}]);
  assert.deepEqual(decoder.sectionChanges({chunkCoordinates:{x:-1,z:-2,y:-1},records:[1*4096+(15<<8)+(14<<4)+13]}),
    [{position:{x:-1,y:-3,z:-18},stateId:1}]);
  assert.deepEqual(decoder.unload({chunkZ:-2,chunkX:-1}),{x:-1,z:-2});
  const value=decoder.column(packet(singleton(),{blockEntities:[{x:15,z:14,y:-3,type:1,nbtData:undefined}]}),dimension,130);
  assert.deepEqual(value.blockEntities[0],{position:{x:-1,y:-3,z:-18},typeId:1,nbt:null});
  assert.throws(()=>decoder.column(packet(singleton(),{blockEntities:[{x:16,z:0,y:-16,type:1,nbtData:undefined}]}),dimension,130),error('invalidWorldInput'));
});

test('世界数组和包字段拒绝访问器、空缺、Proxy和额外字段',()=>{
  /** @type {unknown[]} */const unsafe=[];Object.defineProperty(unsafe,'0',{get(){throw Error('must not invoke');},enumerable:true});
  assert.throws(()=>decoder.column(packet(singleton(),{skyLightMask:unsafe}),dimension,130));
  assert.throws(()=>decoder.column(packet(singleton(),{blockEntities:new Proxy([],{} )}),dimension,130));
  assert.throws(()=>decoder.column({...packet(singleton()),extra:true},dimension,130));
});
