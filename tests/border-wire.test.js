import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createPacketBoundary, PacketBoundaryError } from '../src/adapters/minecraft/packetBoundary.js';
const reference=JSON.parse(readFileSync(new URL('./fixtures/world-border-java-1.21.1.json',import.meta.url),'utf8'));
/** @returns {any} */
function data() {
  return {version:{minecraftVersion:'1.21.1',version:767,dataVersion:3955},protocol:{types:{varint:'native',varlong:'native',f64:'native'},play:{toClient:{types:{
    packet:['container',[{name:'name',type:['mapper',{type:'varint',mappings:{'0x01':'initialize_world_border','0x02':'world_border_lerp_size'}}]},
      {name:'params',type:['switch',{compareTo:'name',fields:{initialize_world_border:'packet_initialize_world_border',world_border_lerp_size:'packet_world_border_lerp_size'}}]}]],
    packet_initialize_world_border:['container',[{name:'x',type:'f64'},{name:'z',type:'f64'},{name:'oldDiameter',type:'f64'},{name:'newDiameter',type:'f64'},
      {name:'speed',type:'varint'},{name:'portalTeleportBoundary',type:'varint'},{name:'warningBlocks',type:'varint'},{name:'warningTime',type:'varint'}]],
    packet_world_border_lerp_size:['container',[{name:'oldDiameter',type:'f64'},{name:'newDiameter',type:'f64'},{name:'speed',type:'varint'}]]
  }}}}};
}
/** @param {any} [catalog] @param {(packet:any)=>Buffer} [encode] */
function boundary(catalog=data(),encode) {
  let parses=0;
  const value=createPacketBoundary({data:catalog,state:'play',direction:'toClient',
    ...(encode?{createSerializer:()=>({createPacketBuffer:encode,destroy(){}})}:{}),
    createDeserializer:()=>({parsePacketBuffer(){parses++;throw Error('public VarInt parser must not read border');},destroy(){}})});
  return {value,get parses(){return parses;}};
}
test('48个官方边界包体逐字节读写，VarLong保留超过signed32与安全整数的精度',()=>{
  const catalog=data(),before=JSON.stringify(catalog),b=boundary(catalog);
  for(const row of reference) {
    for(const name of ['initialize_world_border','world_border_lerp_size']) {
      const id=name==='initialize_world_border'?1:2,hex=id===1?row.initializeHex:row.lerpHex;
      const bytes=Buffer.concat([Buffer.from([id]),Buffer.from(hex,'hex')]),packet=b.value.decode(bytes);
      assert.equal(packet.data.name,name);
      const params=packet.data.params,expected=row.samples[0].beforeTick;
      assert.equal(params.oldDiameter,expected.diameter);assert.equal(params.newDiameter,row.toDiameter);
      assert.equal(params.speed,BigInt(expected.remainingMs));
      if(id===1){assert.equal(params.x,row.centerX);assert.equal(params.z,row.centerZ);assert.equal(params.portalTeleportBoundary,row.maxCoordinate);assert.equal(params.warningTime,7);assert.equal(params.warningBlocks,3);}
      assert.deepEqual(b.value.encode({name,params}),bytes);
    }
  }
  assert.equal(b.parses,0);assert.equal(JSON.stringify(catalog),before);b.value.dispose();
});

test('边界VarLong截断、尾随和溢出拒绝；编码不得改变请求时长',()=>{
  const b=boundary(),row=reference.find(/** @param {any} row */row=>row.durationMs==='9007199254740993'&&row.fromDiameter!==row.toDiameter);
  assert.ok(row);
  const bytes=Buffer.concat([Buffer.from([2]),Buffer.from(row.lerpHex,'hex')]);
  for(const body of [bytes.subarray(0,bytes.length-1),Buffer.concat([bytes,Buffer.from([0])]),
    Buffer.concat([bytes.subarray(0,17),Buffer.from([128,128,128,128,128,128,128,128,128,2])])])
    assert.throws(()=>b.value.decode(body),value=>value instanceof PacketBoundaryError&&value.code==='fieldPreflight');
  const params={oldDiameter:10,newDiameter:8,speed:9007199254740993n};
  assert.throws(()=>b.value.encode({name:'world_border_lerp_size',params:{...params,speed:9007199254740992}}),PacketBoundaryError);
  const wrong=boundary(data(),()=>Buffer.concat([bytes.subarray(0,17),Buffer.from([0])]));
  assert.throws(()=>wrong.value.encode({name:'world_border_lerp_size',params}),value=>value instanceof PacketBoundaryError&&value.code==='packetParameterMismatch');
  b.value.dispose();wrong.value.dispose();
});

test('边界适配仅接受固定公开布局，其他字段和专用名称冲突要求重新准入',()=>{
  const malformed=data();malformed.protocol.play.toClient.types.packet_world_border_lerp_size[1][2].type='i64';
  assert.throws(()=>boundary(malformed),value=>value instanceof PacketBoundaryError&&value.code==='invalidCatalog');
  const occupied=data();occupied.protocol.play.toClient.types.craftBodyBorder_world_border_lerp_size='void';
  assert.throws(()=>boundary(occupied),PacketBoundaryError);
});
