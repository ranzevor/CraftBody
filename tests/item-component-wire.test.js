import test from 'node:test';
import assert from 'node:assert/strict';
import original from '../src/adapters/minecraft/data/protocol-1.21.1.json' with { type: 'json' };
import { minecraftProtocolData } from '../src/adapters/minecraft/protocolData.js';
import { createPacketBoundary } from '../src/adapters/minecraft/packetBoundary.js';

/** @param {number} value */
function varint(value) {
  const bytes=[];let unsigned=value>>>0;
  do {const byte=unsigned&127;unsigned>>>=7;bytes.push(unsigned?byte|128:byte);} while(unsigned);
  return Buffer.from(bytes);
}
/** @param {string} value */
function string(value) {const bytes=Buffer.from(value);return Buffer.concat([varint(bytes.length),bytes]);}
/** @param {number} value */
function float(value) {const bytes=Buffer.alloc(4);bytes.writeFloatBE(value);return bytes;}
/** @param {string} value */
function nbtString(value) {const bytes=Buffer.from(value),header=Buffer.alloc(3);header[0]=8;header.writeUInt16BE(bytes.length,1);return Buffer.concat([header,bytes]);}
/** @param {number} id @param {Buffer[]} body @param {any} component */
function fixture(id,body,component) {
  return {bytes:Buffer.concat([Buffer.from([0x15,0,1,0,36,1,1,2,0]),varint(id),...body,Buffer.from([1,64])]),
    item:{itemCount:1,itemId:1,addedComponentCount:2,removedComponentCount:0,
      components:[component,{type:'max_stack_size',data:64}],removeComponents:[]}};
}

const fixtures=[
  fixture(40,[Buffer.from([0,0]),string('custom:horn'),Buffer.from([1]),float(64),varint(140),float(256)],
    {type:'instrument',data:{data:{soundEvent:{data:{soundName:'custom:horn',fixedRange:64}},useDuration:140,range:256}}}),
  fixture(35,[Buffer.from([0]),string('custom_gold'),varint(1),float(0.25),varint(1),varint(0),string('custom_leather'),nbtString('Gold'),Buffer.from([1,1])],
    {type:'trim',data:{material:{data:{assetName:'custom_gold',ingredientId:1,itemModelIndex:0.25,
      overrideArmorAssets:[{key:0,value:'custom_leather'}],description:{type:'string',value:'Gold'}}},pattern:{patternId:0},showInTooltip:true}}),
  fixture(10,[Buffer.from([1,0,1,1]),string('axis'),Buffer.from([0,0,1]),string('z'),Buffer.from([1,10,0,1])],
    {type:'can_place_on',data:{predicates:[{blockSet:undefined,properties:[{name:'axis',isExactMatch:false,value:{minValue:undefined,maxValue:'z'}}],nbt:{type:'compound',value:{}}}],showTooltip:true}})
];

test('乐器纹饰和方块谓词按原生字段读写，后继组件保持对齐',()=>{
  const boundary=createPacketBoundary({state:'play',direction:'toClient',data:minecraftProtocolData});
  try {
    for(const fixture of fixtures){
      const decoded=boundary.decode(fixture.bytes);
      assert.deepEqual(decoded.data.params,{windowId:0,stateId:1,slot:36,item:fixture.item});
      assert.deepEqual(boundary.encode(decoded.data),fixture.bytes);
    }
  } finally {boundary.dispose();}
});

test('新增原生组件的逐前缀截断和尾随数据均被拒绝',()=>{
  const boundary=createPacketBoundary({state:'play',direction:'toClient',data:minecraftProtocolData});
  try {
    for(const fixture of fixtures){
      for(let size=1;size<fixture.bytes.length;size++)assert.throws(()=>boundary.decode(fixture.bytes.subarray(0,size)));
      assert.throws(()=>boundary.decode(Buffer.concat([fixture.bytes,Buffer.from([0])])));
      assert.equal(boundary.decode(fixture.bytes).data.params.item.itemId,1);
    }
  } finally {boundary.dispose();}
});

test('乐器纹饰和谓词修正保留原始协议快照',()=>{
  const types=/** @type {any} */(original).protocol.types;
  assert.deepEqual(types.InstrumentData[1].map((/** @type {any} */ field)=>field.name),['soundEvent','useDuration','range','description']);
  assert.equal(types.InstrumentData[1][1].type,'f32');
  assert.equal(types.ArmorTrimMaterial[1][2].name,'overrideArmorAssets');
  assert.equal(types.ArmorTrimMaterial[1][2].type[1].type[1][0].type,'string');
  assert.equal(types.ItemBlockPredicate[1][2].type,'anonOptionalNbt');
  assert.equal(types.ItemBlockProperty[1][2].type[1].fields.false[1][0].type,'string');
});
