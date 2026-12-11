import test from 'node:test';
import assert from 'node:assert/strict';
import { createPacketBoundary, PacketBoundaryError } from '../src/adapters/minecraft/packetBoundary.js';
import { fromWirePacketParameters, toWirePacketParameters } from '../src/adapters/minecraft/packetSemantics.js';

/** @typedef {{name:string,params:Record<string,any>}} NamedPacket */
/** @returns {any} */
function publicData() {
  const names={'1':'set_slot','2':'window_items','3':'login','4':'respawn','5':'unrelated'};
  const types={
    packet:['container',[{name:'name',type:['mapper',{type:'varint',mappings:names}]},{name:'params',type:['switch',{compareTo:'name',fields:{set_slot:'packet_set_slot',window_items:'packet_window_items',login:'packet_login',respawn:'packet_respawn',unrelated:'packet_unrelated'}}]}]],
    packet_set_slot:['container',[{name:'windowId',type:'ContainerID'},{name:'stateId',type:'varint'},{name:'slot',type:'i16'},{name:'item',type:'EmptySlotFixture'}]],
    packet_window_items:['container',[{name:'windowId',type:'ContainerID'},{name:'stateId',type:'varint'},{name:'items',type:['array',{countType:'varint',type:'EmptySlotFixture'}]},{name:'carriedItem',type:'EmptySlotFixture'}]],
    packet_login:['container',[{name:'entityId',type:'i32'},{name:'worldState',type:'SpawnInfo'}]],
    packet_respawn:['container',[{name:'worldState',type:'SpawnInfo'},{name:'copyMetadata',type:'u8'}]],
    packet_unrelated:['container',[{name:'windowId',type:'ContainerID'},{name:'worldState',type:'SpawnInfo'}]],
  };
  return {version:{minecraftVersion:'1.21.1',version:767,dataVersion:3955},protocol:{types:{ContainerID:'u8',EmptySlotFixture:['container',[{name:'itemCount',type:'varint'}]],SpawnInfo:['container',[{name:'previousGamemode',type:'u8'},{name:'gamemode',type:'u8'},{name:'dimension',type:'varint'}]]},play:{toClient:{types}}}};
}
/** @param {Buffer} body @returns {NamedPacket} */
function parse(body) {
  const id=body[0];
  if(id===1)return {name:'set_slot',params:{windowId:body[1],stateId:body[2],slot:body.readInt16BE(3),item:{itemCount:body[5]}}};
  if(id===2)return {name:'window_items',params:{windowId:body[1],stateId:body[2],items:[],carriedItem:{itemCount:body[4]}}};
  if(id===3)return {name:'login',params:{entityId:body.readInt32BE(1),worldState:{previousGamemode:body[5],gamemode:body[6],dimension:body[7]}}};
  if(id===4)return {name:'respawn',params:{worldState:{previousGamemode:body[1],gamemode:body[2],dimension:body[3]},copyMetadata:body[4]}};
  return {name:'unrelated',params:{windowId:body[1],worldState:{previousGamemode:body[2],gamemode:body[3],dimension:body[4]}}};
}
/** @param {{data?:any,serialize?:(packet:NamedPacket)=>Buffer,decode?:(body:Buffer)=>NamedPacket}} [options] */
function fixture(options={}) {
  return createPacketBoundary({data:options.data??publicData(),state:'play',direction:'toClient',
    createSerializer:options.serialize?()=>({createPacketBuffer:/** @type {(packet:NamedPacket)=>Buffer} */(options.serialize),destroy:()=>{}}):undefined,
    createDeserializer:()=>({parsePacketBuffer:body=>({data:options.decode?options.decode(body):parse(body),metadata:{size:body.length}}),destroy:()=>{}})});
}

test('set_slot全部256种wire字节归一为signed范围并以同一参数契约往返',()=>{
  const data=publicData(),before=JSON.stringify(data),port=fixture({data});
  try {for(let raw=0;raw<256;raw++){
    const body=Buffer.from([1,raw,0,255,255,0]),decoded=port.decode(body),value=raw<128?raw:raw-256;
    assert.equal(decoded.data.params.windowId,value);assert.equal(decoded.data.params.slot,-1);
    assert.deepEqual(port.encode(decoded.data),body);assert.equal(decoded.data.params.windowId,value);
  }assert.equal(JSON.stringify(data),before);assert.equal(data.protocol.types.ContainerID,'u8');}finally{port.dispose();}
});
test('login与respawn各worldState全部signed字节往返，不解释GameType也不改其他字段',()=>{
  const port=fixture();try{for(let raw=0;raw<256;raw++)for(const name of ['login','respawn']){
    const body=name==='login'?Buffer.from([3,0,0,0,7,raw,3,0]):Buffer.from([4,raw,3,0,255]);
    const packet=port.decode(body).data;assert.equal(packet.params.worldState.previousGamemode,raw<128?raw:raw-256);
    assert.equal(packet.params.worldState.gamemode,3);if(name==='login')assert.equal(packet.params.entityId,7);else assert.equal(packet.params.copyMetadata,255);
    assert.deepEqual(port.encode(packet),body);
  }}finally{port.dispose();}
});
test('window_items和非目标具名包保留unsigned值，状态与方向也不借用适配',()=>{
  const port=fixture();try{for(const raw of [127,128,254,255]){
    const contents=Buffer.from([2,raw,0,0,0]),unrelated=Buffer.from([5,raw,raw,3,0]);
    assert.equal(port.decode(contents).data.params.windowId,raw);assert.deepEqual(port.encode(port.decode(contents).data),contents);
    const packet=port.decode(unrelated).data;assert.equal(packet.params.windowId,raw);assert.equal(packet.params.worldState.previousGamemode,raw);assert.deepEqual(port.encode(packet),unrelated);
  }}finally{port.dispose();}
  const params={windowId:255,worldState:{previousGamemode:255}};
  for(const state of /** @type {const} */(['login','configuration','status','handshaking']))for(const name of ['set_slot','login','respawn']){
    assert.equal(fromWirePacketParameters(state,'toClient',name,params),params);assert.equal(toWirePacketParameters(state,'toClient',name,params),params);
  }
  for(const name of ['set_slot','login','respawn']){
    assert.equal(fromWirePacketParameters('play','toServer',name,params),params);assert.equal(toWirePacketParameters('play','toServer',name,params),params);
  }
});
test('canonical越界小数缺字段和错误wire结果在发布或serializer调用前明确拒绝',()=>{
  let writes=0;const port=fixture({serialize:()=>{writes++;return Buffer.from([1,0,0,0,0,0]);}});
  try{for(const value of [-129,128,254,255,1.5,NaN,Infinity,undefined,'-1',null])for(const name of ['set_slot','login','respawn']){
    const params=name==='set_slot'?{windowId:value,stateId:0,slot:0,item:{itemCount:0}}:{worldState:{previousGamemode:value,gamemode:0,dimension:0},entityId:7,copyMetadata:0};
    assert.throws(()=>port.encode({name,params}),error=>error instanceof PacketBoundaryError&&error.code==='packetSemantics');
  }assert.equal(writes,0);}finally{port.dispose();}
  const bad=fixture({decode:()=>({name:'set_slot',params:{windowId:256}})});
  try{assert.throws(()=>bad.decode(Buffer.from([1,255,0,255,255,0])),error=>error instanceof PacketBoundaryError&&error.code==='packetSemantics');}finally{bad.dispose();}
});
test('注入serializer收到恢复后的unsigned wire参数，原参数和后续解码保持signed',()=>{
  /** @type {NamedPacket[]} */const calls=[];
  const port=fixture({serialize:packet=>{calls.push(structuredClone(packet));return Buffer.from([1,packet.params.windowId,0,255,255,0]);}});
  const source={name:'set_slot',params:{windowId:-2,stateId:0,slot:-1,item:{itemCount:0}}};
  try{const body=port.encode(source);assert.deepEqual(body,Buffer.from([1,254,0,255,255,0]));assert.equal(calls[0].params.windowId,254);assert.equal(source.params.windowId,-2);assert.equal(port.decode(body).data.params.windowId,-2);}finally{port.dispose();}
});
