import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createPacketBoundary} from '../src/adapters/minecraft/packetBoundary.js';
import {inventoryWireFixture} from './helpers/inventoryWire.js';
import {createMinecraftInventory} from '../src/adapters/minecraft/minecraftInventory.js';
import {createPlayerInventory} from '../src/inventory/playerInventory.js';

const rows=readFileSync(new URL('../research/protocol/reference/network-item-java-1.21.1-observations.jsonl',import.meta.url),'utf8').trim().split('\n').map(line=>JSON.parse(line));
rows.push(...readFileSync(new URL('../research/protocol/reference/network-item-java-1.21.1-window-observations.jsonl',import.meta.url),'utf8').trim().split('\n').map(line=>JSON.parse(line)));
const scope={sessionRef:'custom-name-reference',epoch:1,configurationEpoch:1,dimensionEpoch:1,entityRevision:1};
function boundary(){return createPacketBoundary({state:'play',direction:'toClient',...inventoryWireFixture({customName:true})});}

test('官方 custom_name Slot/SetSlot 包体经过真实 packetBoundary 读写逐字节往返',()=>{
 const port=boundary();
 try{
  for(const row of rows.filter(row=>row.kind==='network')){
   assert.equal(row.success,true);assert.equal(row.slotRemaining,0);assert.equal(row.packetRemaining,0);
   assert.equal(row.slotHex,row.slotReencodedHex);assert.equal(row.packetBodyHex,row.packetReencodedHex);
   const wire=Buffer.from('15'+row.packetBodyHex,'hex'),packet=port.decode(wire);
   assert.equal(packet.data.name,'set_slot');
   assert.equal(packet.data.params.slot,36);
   assert.equal(packet.data.params.item.components[0].type,'custom_name');
   assert.deepEqual(port.encode({name:packet.data.name,params:packet.data.params}),wire);
  }
 }finally{port.dispose();}
});

test('官方46槽包进入实际库存；两个custom_name槽仍unresolved且分别保存source.slot',()=>{
 const row=rows.find(row=>row.kind==='window');assert.ok(row);
 const port=boundary(),inv=createMinecraftInventory(createPlayerInventory,{scope,isCurrent:()=>true});
 try{
  const wire=Buffer.from('13'+row.packetBodyHex,'hex'),packet=port.decode(wire);
  assert.equal(packet.data.name,'window_items');assert.equal(packet.data.params.items.length,46);
  assert.deepEqual(port.encode({name:packet.data.name,params:packet.data.params}),wire);
  inv.applyWindowItems({sequence:1,...packet.data.params});
  const value=inv.snapshot();
  assert.equal(value.complete,false);assert.deepEqual(value.unresolvedSlots,[0,1]);assert.equal(value.cursor?.kind,'empty');
  for(const index of [0,1]){assert.equal(value.slots[index]?.kind,'unresolved');assert.equal(value.slots[index]?.value,null);assert.equal(value.slots[index]?.source.slot,index);}
  assert.notEqual(value.slots[0]?.source,value.slots[1]?.source);
  assert.equal(inv.dispose(),true);
  assert.throws(()=>inv.applyWindowItems({sequence:2,...packet.data.params}));
 }finally{port.dispose();}
});

test('真实包入口拒绝每个截断、未知组件、伪长度、嵌套负长度和尾字节，失败后可恢复',()=>{
 const port=boundary(),valid=rows.find(row=>row.name==='custom-name-literal');assert.ok(valid);
 const prefix=Buffer.from('15002a0024','hex');
 try{
  for(const row of rows.filter(row=>row.kind==='network')){
   const wire=Buffer.from('15'+row.packetBodyHex,'hex');
   for(let n=0;n<wire.length;n++)assert.throws(()=>port.decode(wire.subarray(0,n)));
   assert.throws(()=>port.decode(Buffer.concat([wire,Buffer.from([0])])));
  }
  const negative=readFileSync(new URL('../research/protocol/reference/network-item-java-1.21.1-negative-observations.jsonl',import.meta.url),'utf8').trim().split('\n').map(line=>JSON.parse(line));
  const inputs=readFileSync(new URL('../research/protocol/reference/network-item-java-1.21.1-negative-inputs.jsonl',import.meta.url),'utf8').trim().split('\n').map(line=>JSON.parse(line));
  for(const row of inputs){
   const observed=negative.find(value=>value.name===row.name);assert.ok(observed);
   if(row.name.endsWith('left-by-slot-codec')){assert.equal(observed.success,true);assert.equal(observed.remaining,1);}
   else assert.equal(observed.success,false);
   assert.throws(()=>port.decode(Buffer.concat([prefix,Buffer.from(row.hex,'hex')])));
  }
  assert.equal(port.decode(Buffer.from('15'+valid.packetBodyHex,'hex')).data.name,'set_slot');
 }finally{port.dispose();}
});

test('materialize复制顶层但不把共享NBT引用当跨槽来源，两个未知槽保持独立',()=>{
 const nested={type:'string',value:'hello'},components=[{type:'custom_name',data:nested}];
 const raw={itemCount:2,itemId:1,addedComponentCount:1,removedComponentCount:0,components,removeComponents:[]};
 /** @type {Readonly<Record<string,unknown>>[]} */const received=[];
 const inv=createPlayerInventory({scope,isCurrent:()=>true,decodeItem:value=>{received.push(value);return null;}});
 const items=Array.from({length:46},()=>/** @type {unknown} */({itemCount:0}));items[0]=raw;items[1]=raw;
 inv.applyWindowItems({sequence:1,windowId:0,stateId:42,items,carriedItem:{itemCount:0}});
 const value=inv.snapshot();assert.equal(received.length,2);
 assert.notEqual(received[0],raw);assert.notEqual(received[0],received[1]);assert.ok(Object.isFrozen(received[0]));
 assert.equal(received[0].components,components);assert.equal(received[1].components,components);
 assert.deepEqual(value.unresolvedSlots,[0,1]);assert.equal(value.slots[0]?.source.slot,0);assert.equal(value.slots[1]?.source.slot,1);
 assert.notEqual(value.slots[0]?.source,value.slots[1]?.source);assert.equal(value.complete,false);
 inv.dispose();
});
