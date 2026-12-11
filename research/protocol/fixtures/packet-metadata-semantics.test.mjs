import test from 'node:test';
import assert from 'node:assert/strict';
import protocol from 'minecraft-protocol';
import minecraftData from 'minecraft-data';
import { createPacketBoundary } from '../../../src/adapters/minecraft/packetBoundary.js';

const data=minecraftData('1.21.1');
function boundary() {
  let parserCalls=0;
  const port=createPacketBoundary({data,state:'play',direction:'toClient',createDeserializer:options=>{
    const decoder=protocol.createDeserializer(options);
    return {parsePacketBuffer:bytes=>{parserCalls++;return decoder.parsePacketBuffer(bytes);},destroy:()=>decoder.destroy()};
  }});
  return {port,calls:()=>parserCalls};
}
function varint(value) {const bytes=[];do{const part=value&127;value>>>=7;bytes.push(value?part|128:part);}while(value);return Buffer.from(bytes);}
function position({x,y,z}) {const b=Buffer.alloc(8);b.writeBigUInt64BE((BigInt.asUintN(26,BigInt(x))<<38n)|(BigInt.asUintN(26,BigInt(z))<<12n)|BigInt.asUintN(12,BigInt(y)));return b;}
function global(pos) {return Buffer.concat([Buffer.from('5801001901136d696e6563726166743a6f766572776f726c64','hex'),position(pos),Buffer.from([255])]);}

test('固定公开metadata表与项目边界按解码层拒绝未知serializer、非Compound根及坏计数',()=>{
  const {port,calls}=boundary(),before=JSON.stringify(data.protocol);
  try{for(const [hex,code] of [
    ['5801001fff','unknownMetadataSerializer'],['580100ffffffff0fff','unknownMetadataSerializer'],
    ['58011310030000002aff','invalidNbtRoot'],['5801131000ff','invalidNbtRoot'],
    ['58010a12ffffffff0fff','invalidCount'],['5801ff000001','trailingBytes']
  ])assert.throws(()=>port.decode(Buffer.from(hex,'hex')),e=>e.code==='fieldPreflight'&&e.cause.code===code);
  assert.equal(calls(),0);assert.deepEqual(port.decode(Buffer.from('5801ff','hex')).data.params.metadata,[]);
  }finally{port.dispose();}assert.equal(JSON.stringify(data.protocol),before);
});

test('玩家index和type匹配留在领域层，全部signed pose原值由自有wire读取保留',()=>{
  const {port,calls}=boundary();
  try{assert.deepEqual(port.decode(Buffer.from('5801150101ff','hex')).data.params.metadata,[{key:21,type:'int',value:1}]);
    assert.deepEqual(port.decode(Buffer.from('5801090132ff','hex')).data.params.metadata,[{key:9,type:'int',value:50}]);
    for(const value of [-2147483648,-1,0,17,18,2147483647]) {
      const wire=Buffer.concat([Buffer.from([88,1,6,21]),varint(value),Buffer.from([255])]);
      assert.deepEqual(port.decode(wire).data.params.metadata,[{key:6,type:'pose',value}]);
    }
    assert.equal(calls(),0);
  }finally{port.dispose();}
});

test('serializer25独立packed坐标向量覆盖signed26/12边界，完整读取不产生伪条目',()=>{
  const {port,calls}=boundary();
  try{for(const pos of [{x:1,y:64,z:2},{x:-33554432,y:-2048,z:33554431},{x:33554431,y:2047,z:-33554432}]) {
    const wire=global(pos),packet=port.decode(wire);
    assert.equal(packet.metadata.size,wire.length);assert.deepEqual(packet.data.params.metadata,[{key:0,type:'optional_global_pos',value:{dimension:'minecraft:overworld',position:{x:pos.x,z:pos.z,y:pos.y}}}]);
    assert.deepEqual(port.encode({name:'entity_metadata',params:packet.data.params}),wire);
  }assert.equal(calls(),0);}finally{port.dispose();}
});

test('serializer25缺失及截断坐标不能代替完整GlobalPos，失败后合法输入可复读',()=>{
  const {port,calls}=boundary(),wire=global({x:1,y:64,z:2});
  try{for(let length=1;length<wire.length;length++)assert.throws(()=>port.decode(wire.subarray(0,length)));
    assert.throws(()=>port.decode(Buffer.from('5801001901136d696e6563726166743a6f766572776f726c64ff','hex')),e=>e.code==='fieldPreflight'&&e.cause.code==='truncated');
    assert.equal(port.decode(wire).data.params.metadata.length,1);assert.equal(calls(),0);
  }finally{port.dispose();}
});

test('原公开parser的GlobalPos字符串缺口独立复现，自有端口保留原输入与完整值',()=>{
  const decoder=protocol.createDeserializer({version:'1.21.1',state:'play',isServer:false,noErrorLogging:true}),{port}=boundary();
  const complete=global({x:1,y:64,z:2}),original=Buffer.from(complete);
  try{const parsed=decoder.parsePacketBuffer(complete);
    assert.equal(parsed.data.params.metadata.length,4);assert.equal(parsed.data.params.metadata[0].value,'minecraft:overworld');
    assert.equal(port.decode(complete).data.params.metadata.length,1);
    const absent=Buffer.from('5801001901136d696e6563726166743a6f766572776f726c64ff','hex');
    assert.equal(decoder.parsePacketBuffer(absent).data.params.metadata.length,1);
    assert.throws(()=>port.decode(absent));assert.deepEqual(complete,original);
  }finally{decoder.destroy();port.dispose();}
});

test('Optional缺省、重复线序、完整signed64与NBT特殊字符在自有metadata读取中保持',()=>{
  const {port,calls}=boundary();
  const wire=Buffer.from('58010000ff0000010206000e0b0013100a080002c080000361c080000002ffffffffffffffffff01ff','hex');
  try{const rows=port.decode(wire).data.params.metadata;
    assert.deepEqual(rows.slice(0,2),[{key:0,type:'byte',value:-1},{key:0,type:'byte',value:1}]);
    for(const row of rows.slice(2,4)){assert.equal(Object.hasOwn(row,'value'),true);assert.equal(row.value,undefined);}
    assert.deepEqual(rows[4].value,{type:'compound',value:{'\0':{type:'string',value:'a\0'}}});
    assert.equal(rows[5].value,-1n);assert.equal(calls(),0);
    const other=port.decode(Buffer.from(wire));rows[4].value.value['\0'].value='changed';assert.equal(other.data.params.metadata[4].value.value['\0'].value,'a\0');
  }finally{port.dispose();}
});

test('metadata健康float、吸收负零与粒子数组保留字段数值和载荷，不做玩家夹取',()=>{
  const {port,calls}=boundary();
  try{const rows=port.decode(Buffer.from('58010903424800000f03800000000a1201000f037fc00000ff','hex')).data.params.metadata;
    assert.equal(rows[0].value,50);assert.ok(Object.is(rows[1].value,-0));
    assert.deepEqual(rows[2].value,[{type:'angry_villager',data:undefined}]);assert.ok(Number.isNaN(rows[3].value));
    assert.equal(calls(),0);
  }finally{port.dispose();}
});

test('固定公开mapper的已知数字与名称可编码，字符串数字和BigInt不能作为serializer编号',()=>{
  const {port}=boundary();
  try{for(const type of [0,'byte'])assert.deepEqual(port.encode({name:'entity_metadata',params:{entityId:1,metadata:[{key:0,type,value:1}]}}),Buffer.from('5801000001ff','hex'));
    for(const type of ['0',0n,false,31,-1])assert.throws(()=>port.encode({name:'entity_metadata',params:{entityId:1,metadata:[{key:0,type,value:1}]}}),e=>e.code==='encodeFailed'&&e.cause.code==='unknownMetadataSerializer');
  }finally{port.dispose();}
});
