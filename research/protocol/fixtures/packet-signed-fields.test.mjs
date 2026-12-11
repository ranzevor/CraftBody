import test from 'node:test';
import assert from 'node:assert/strict';
import protocol from 'minecraft-protocol';
import minecraftData from 'minecraft-data';
import { createPacketBoundary, PacketBoundaryError } from '../../../src/adapters/minecraft/packetBoundary.js';

const data=minecraftData('1.21.1');
const mappings=data.protocol.play.toClient.types.packet[1][0].type[1].mappings;
const id=name=>Number(Object.keys(mappings).find(key=>mappings[key]===name));
const signed=raw=>raw<128?raw:raw-256;
const rawParser=()=>protocol.createDeserializer({state:'play',isServer:false,version:'1.21.1',noErrorLogging:true});
function boundary(publicEncoder=false){return createPacketBoundary({data,state:'play',direction:'toClient',
  createSerializer:publicEncoder?protocol.createSerializer:undefined,createDeserializer:protocol.createDeserializer});}
function varint(value){const bytes=[];do{const part=value&127;value>>>=7;bytes.push(value?part|128:part);}while(value);return Buffer.from(bytes);}
function string(value){const bytes=Buffer.from(value,'utf8');return Buffer.concat([varint(bytes.length),bytes]);}
function spawn(raw){return Buffer.concat([Buffer.from([0]),string('minecraft:overworld'),Buffer.alloc(8),Buffer.from([0,raw,0,0,0,0])]);}
function login(raw){const entity=Buffer.alloc(4);entity.writeInt32BE(17);return Buffer.concat([varint(id('login')),entity,Buffer.from([0,0,1,2,3,0,1,0]),spawn(raw),Buffer.from([0])]);}
function respawn(raw){return Buffer.concat([varint(id('respawn')),spawn(raw),Buffer.from([3])]);}

test('真实公开set_slot解析器unsigned输出经边界对全部signed字节正确归一',{timeout:10000},async t=>{
  const before=JSON.stringify(data.protocol);assert.equal(data.protocol.types.ContainerID,'u8');
  for(const publicEncoder of [false,true])await t.test(publicEncoder?'公开serializer':'自有encoder',()=>{
    const port=boundary(publicEncoder),parser=rawParser();
    try{for(let raw=0;raw<256;raw++){
      const body=Buffer.concat([varint(id('set_slot')),Buffer.from([raw,0,255,255,0])]);
      assert.equal(parser.parsePacketBuffer(body).data.params.windowId,raw);
      const packet=port.decode(body);assert.equal(packet.data.params.windowId,signed(raw));assert.equal(packet.data.params.slot,-1);
      assert.equal(packet.metadata.size,body.length);assert.deepEqual(port.encode(packet.data),body);assert.equal(packet.data.params.windowId,signed(raw));
    }}finally{port.dispose();parser.destroy();}
  });
  assert.equal(JSON.stringify(data.protocol),before);
});
test('真实login和respawn的previousGamemode全部256字节在双编码路径保持signed契约',{timeout:10000},async t=>{
  const before=JSON.stringify(data.protocol);
  for(const publicEncoder of [false,true])await t.test(publicEncoder?'公开serializer':'自有encoder',()=>{
    const port=boundary(publicEncoder),parser=rawParser();
    try{for(const [name,bodyFor] of [['login',login],['respawn',respawn]])for(let raw=0;raw<256;raw++){
      const body=bodyFor(raw),original=parser.parsePacketBuffer(body);assert.equal(original.data.name,name);assert.equal(original.data.params.worldState.previousGamemode,raw);
      const decoded=port.decode(body),params=decoded.data.params;assert.equal(params.worldState.previousGamemode,signed(raw));assert.equal(params.worldState.gamemode,'survival');
      assert.equal(params.worldState.name,'minecraft:overworld');assert.equal(params.worldState.hashedSeed,0n);assert.equal(decoded.metadata.size,body.length);
      if(name==='login')assert.equal(params.entityId,17);else assert.equal(params.copyMetadata,3);
      const snapshot=structuredClone(decoded.data);assert.deepEqual(port.encode(decoded.data),body);assert.deepEqual(decoded.data,snapshot);
    }}finally{port.dispose();parser.destroy();}
  });
  assert.equal(JSON.stringify(data.protocol),before);
});
test('真实window_items的128至255仍为unsigned，完整槽与cursor不受signed适配影响',()=>{
  const port=boundary();try{for(const raw of [0,127,128,254,255]){
    const body=Buffer.concat([varint(id('window_items')),Buffer.from([raw,0,0,0])]),packet=port.decode(body);
    assert.equal(packet.data.params.windowId,raw);assert.deepEqual(packet.data.params.items,[]);assert.deepEqual(packet.data.params.carriedItem,{itemCount:0});assert.deepEqual(port.encode(packet.data),body);
  }}finally{port.dispose();}
});
test('真实边界编码拒绝unsigned别名和signed越界，不改变官方字段之外的参数',()=>{
  const port=boundary();try{
    for(const value of [-129,128,254,255,1.5,NaN])assert.throws(()=>port.encode({name:'set_slot',params:{windowId:value,stateId:0,slot:-1,item:{itemCount:0}}}),error=>error instanceof PacketBoundaryError&&error.code==='packetSemantics');
    for(const name of ['login','respawn']){const base=port.decode(name==='login'?login(0):respawn(0)).data;for(const value of [-129,128,254,255,1.5,NaN]){
      const params=structuredClone(base.params);params.worldState.previousGamemode=value;
      assert.throws(()=>port.encode({name,params}),error=>error instanceof PacketBoundaryError&&error.code==='packetSemantics');
    }}
  }finally{port.dispose();}
});
