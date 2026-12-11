import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createPacketBoundary,PacketBoundaryError} from '../src/adapters/minecraft/packetBoundary.js';
import {inventoryWireFixture} from './helpers/inventoryWire.js';
import {createNetworkItemSources,NetworkItemSourceError} from '../src/adapters/minecraft/networkItemSources.js';
import {createMinecraftInventory} from '../src/adapters/minecraft/minecraftInventory.js';
import {createPlayerInventory} from '../src/inventory/playerInventory.js';
import {requireCompleteComponentDomain} from '../src/adapters/minecraft/componentDomain.js';
import {createComponentDecodeBudget} from '../src/adapters/minecraft/componentDecodeBudget.js';
import {createProtocolLifecycle,offlinePlayerUuid} from '../src/adapters/minecraft/protocolLifecycle.js';
import {createMonotonicClock} from '../src/sessions/clock.js';
import {createPlayerObservations} from '../src/adapters/minecraft/playerObservation.js';
import {validatePlayerResult} from '../src/application/playerResults.js';

/** @typedef {import('../src/contracts/player-inventory.js').InventoryScope} Scope */
/** @typedef {(packet:any,stamp:import('../src/adapters/minecraft/protocolLifecycle.js').PacketStamp,sequence:number)=>void} Handler */
/** @type {Scope} */const scope=Object.freeze({sessionRef:'wire-origin-A',epoch:1,configurationEpoch:1,dimensionEpoch:1,entityRevision:1});
const rows=readFileSync(new URL('../research/protocol/reference/network-item-java-1.21.1-observations.jsonl',import.meta.url),'utf8').trim().split('\n').map(line=>JSON.parse(line));
const windowRow=JSON.parse(readFileSync(new URL('../research/protocol/reference/network-item-java-1.21.1-window-observations.jsonl',import.meta.url),'utf8').trim());
/** 生命周期产生真实私有Packet/Stamp，握手输入为离线夹具；真实TCP另见research门禁。
 * @param {{mutate?:((parsed:any,bytes:Buffer)=>void)|null,maxCaptureBytes?:number,factory?:import('../src/contracts/player-inventory.js').PlayerInventoryFactory,getScope?:()=>Scope|null,isCurrent?:()=>boolean}} [options] */
async function setup({mutate=null,maxCaptureBytes=2097151,factory=createPlayerInventory,getScope,isCurrent}={}){
 let alive=true,sequence=0;
 const readScope=()=>alive?(getScope?getScope():scope):null;
 const sources=createNetworkItemSources({getScope:readScope,maxCaptureBytes});
 const fixture=inventoryWireFixture({customName:true}),original=fixture.createDeserializer;
 const boundary=createPacketBoundary({...fixture,state:'play',direction:'toClient',slotSources:sources,createDeserializer:()=>{
  const port=original();return {destroy:port.destroy,parsePacketBuffer:bytes=>{const parsed=port.parsePacketBuffer(bytes);mutate?.(parsed,bytes);return parsed;}};
 }});
 const inventory=createMinecraftInventory(factory,{scope,isCurrent:()=>alive&&(isCurrent?isCurrent():true),wireSources:sources});
 const clock=createMonotonicClock(),controller=new AbortController();
 /** @type {Handler|null} */let nextHandler=null;
 const protocol=createProtocolLifecycle({signal:controller.signal,clock,isCurrent:()=>alive,endpoint:{host:'127.0.0.1',port:25565},username:'Probe',
  clientSettings:{locale:'zh_cn',viewDistance:8,chatFlags:0,chatColors:true,skinParts:127,mainHand:1,enableTextFiltering:false,enableServerListing:true},
  sendPacket:(_packet,guard)=>{if(!guard())throw Error('stale protocol send');},setCompressionThreshold:()=>true,onConfiguration:()=>{},getChunkRate:()=>1,onError:()=>{},
  onPacket:(packet,stamp)=>{
   sequence++;
   if(!['window_items','set_slot'].includes(packet.data.name))return;
   if(nextHandler){nextHandler(packet,stamp,sequence);return;}
   const current=readScope();assert.ok(current);sources.admit(packet,stamp,current,sequence);
   const raw={sequence,...packet.data.params};
   if(packet.data.name==='window_items')inventory.applyWindowItems(raw);else inventory.applySetSlot(raw);
  }});
 await protocol.start();
 await protocol.receive({state:'login',direction:'toClient',data:{name:'success',params:{username:'Probe',uuid:offlinePlayerUuid('Probe'),properties:[]}}});
 await protocol.receive({state:'configuration',direction:'toClient',data:{name:'finish_configuration',params:{}}});
 return {sources,boundary,inventory,
  /** @param {any} packet @param {Handler} [handler] */
  consume:async(packet,handler)=>{nextHandler=handler??null;try{await protocol.receive(packet);}finally{nextHandler=null;}},
  invalidate:()=>{alive=false;},
  close:()=>{protocol.close();controller.abort();inventory.dispose();boundary.dispose();sources.dispose();clock.dispose();}
 };
}
function windowWire(){return Buffer.from('13'+windowRow.packetBodyHex,'hex');}
/** @param {Awaited<ReturnType<typeof setup>>} value @param {Buffer} [wire] */
async function applyWindow(value,wire=windowWire()){const packet=value.boundary.decode(wire);await value.consume(packet);return packet;}
/** @param {Awaited<ReturnType<typeof setup>>} value */
function literal(value){const row=rows.find(row=>row.name==='custom-name-literal');return value.boundary.decode(Buffer.from('15'+row.packetBodyHex,'hex'));}
/** @param {import('../src/contracts/player-inventory.js').InventorySlot|null} slot @returns {any} */
function model(slot){assert.ok(slot);assert.equal(slot.kind,'resolved');return slot.value;}

test('官方两种完整custom_name Slot经生产boundary/materialize/Component CODEC变成resolved',async()=>{
 const compatibility=JSON.parse(readFileSync(new URL('../compatibility.json',import.meta.url),'utf8'));
 assert.equal(compatibility.networkCustomNameInventory,'source-bound-three-prototypes');
 for(const row of rows.filter(row=>row.kind==='network')){
  const value=await setup();try{
   const packet=value.boundary.decode(Buffer.from('15'+row.packetBodyHex,'hex'));await value.consume(packet);
   const slot=value.inventory.snapshot().slots[36];const component=model(slot).components.find(/** @param {any} c */c=>c.type==='minecraft:custom_name');assert.ok(component);
   assert.equal(requireCompleteComponentDomain(component.value),component.value);
   assert.equal(component.value.contents.type,'text');assert.equal(component.value.contents.text,row.name==='custom-name-literal'?'hello':'CraftBody');
   assert.ok(slot);const origin=value.sources.observation(slot,scope);assert.ok(origin);
   assert.equal(origin.componentTypes[0].typeId,5);assert.equal(origin.componentTypes[0].name,'custom_name');
   assert.deepEqual(value.boundary.encode({name:packet.data.name,params:packet.data.params}),Buffer.from('15'+row.packetBodyHex,'hex'));
  }finally{value.close();}
 }
});

test('官方46槽实际入口：两个相同值获得不同来源，完整库存和空cursor原子发布',async()=>{
 const value=await setup();try{
  const packet=await applyWindow(value),state=value.inventory.snapshot();
  assert.equal(state.complete,true);assert.deepEqual(state.unresolvedSlots,[]);assert.equal(state.cursor?.kind,'empty');
  const a=state.slots[0],b=state.slots[1];assert.ok(a&&b);
  const first=value.sources.observation(a,scope),second=value.sources.observation(b,scope);
  assert.ok(first&&second);assert.notEqual(first.originRef,second.originRef);assert.equal(first.slot,0);assert.equal(second.slot,1);
  assert.deepEqual(first.path,['params','items',0]);assert.notEqual(a.value,b.value);
  assert.throws(()=>value.inventory.applyWindowItems({sequence:4,...packet.data.params}));
  assert.equal(value.inventory.snapshot().revision,state.revision);
  assert.throws(()=>value.sources.readCustomName(Object.freeze({}),Object.freeze({}),0,createComponentDecodeBudget()),NetworkItemSourceError);
  value.invalidate();assert.throws(()=>value.sources.observation(a,scope),NetworkItemSourceError);
 }finally{value.close();}
});

test('候选回调改写类型、ID或计数不能自签来源；边界失败后新包恢复',async()=>{
 for(const change of /** @type {((parsed:any)=>void)[]} */([
  parsed=>{parsed.data.params.items[0].components[0].type='max_stack_size';},
  parsed=>{parsed.data.params.items[0].itemId=993;},
  parsed=>{parsed.data.params.items[0].addedComponentCount=0;parsed.data.params.items[0].components=[];}
 ])){
  let enabled=true;const value=await setup({mutate:parsed=>{if(enabled)change(parsed);}});
  try{assert.throws(()=>value.boundary.decode(windowWire()),error=>error instanceof NetworkItemSourceError||error instanceof PacketBoundaryError&&error.code==='invalidNbtPath');
   assert.equal(value.inventory.snapshot().lastFullSequence,null);enabled=false;await applyWindow(value);assert.equal(value.inventory.snapshot().complete,true);
  }finally{value.close();}
 }
});

test('捕获先于候选回调；回调改私有输入字节和NBT子树不改变真实Component',async()=>{
 const value=await setup({mutate:(parsed,bytes)=>{bytes.fill(0);parsed.data.params.items[0].components[0].data=new Proxy({},{get(){throw Error('candidate NBT traversed');}});}});
 try{await applyWindow(value);const state=value.inventory.snapshot();assert.equal(state.complete,true);
  assert.equal(model(state.slots[0]).components.find(/** @param {any} c */c=>c.type==='minecraft:custom_name').value.contents.text,'hello');
 }finally{value.close();}
});

test('跨来源桥、伪造普通更新及累计捕获超限不发布库存',async()=>{
 const a=await setup(),b=await setup(),limited=await setup({maxCaptureBytes:0});
 try{
  const packet=a.boundary.decode(windowWire());await assert.rejects(b.consume(packet));
  assert.equal(b.inventory.snapshot().lastFullSequence,null);
  assert.throws(()=>a.inventory.applyWindowItems({sequence:1,windowId:0,stateId:42,items:Array.from({length:46},()=>({itemCount:0})),carriedItem:{itemCount:0}}),NetworkItemSourceError);
  assert.throws(()=>limited.boundary.decode(windowWire()),error=>error instanceof NetworkItemSourceError&&error.code==='networkItemCaptureLimit');
  await a.consume(packet);assert.equal(a.inventory.snapshot().complete,true);
 }finally{a.close();b.close();limited.close();}
});

test('末尾cursor无效Component使46槽与来源都不提交；新连接可恢复',async()=>{
 /** @type {import('../src/contracts/player-inventory.js').InventorySlot[]} */const staged=[];
 /** @type {import('../src/contracts/player-inventory.js').PlayerInventoryFactory} */
 const factory=options=>{const origins=options.itemOrigins;assert.ok(origins);return createPlayerInventory({...options,itemOrigins:{
  ...origins,bind:(record,slot)=>{staged.push(slot);origins.bind(record,slot);}
 }});};
 const value=await setup({factory});
 try{
  const valid=await applyWindow(value),before=value.inventory.snapshot();
  const wire=value.boundary.encode({name:'window_items',params:{...valid.data.params,carriedItem:{itemCount:1,itemId:1,addedComponentCount:1,removedComponentCount:0,components:[{type:'custom_name',data:{type:'list',value:{type:'end',value:[]}}}],removeComponents:[]}}});
  const packet=value.boundary.decode(wire);staged.length=0;
  await assert.rejects(value.consume(packet));assert.deepEqual(value.inventory.snapshot(),before);
  assert.ok(staged.length>0);for(const slot of staged)assert.equal(value.sources.observation(slot,scope),null);
  assert.throws(()=>value.inventory.applyWindowItems({sequence:4,...packet.data.params}));
 }finally{value.close();}
 const recovered=await setup();try{await applyWindow(recovered);assert.equal(recovered.inventory.snapshot().complete,true);}finally{recovered.close();}
});

test('反例回归：投影后的Slot字段不能改写真实wire来源模型',async()=>{
 const value=await setup();try{
  const packet=literal(value);assert.throws(()=>{packet.data.params.item.components[0]={type:'max_stack_size',data:99};},TypeError);
  await value.consume(packet);assert.equal(model(value.inventory.snapshot().slots[36]).components.find(/** @param {any} c */c=>c.type==='minecraft:custom_name').value.contents.text,'hello');
 }finally{value.close();}
});

test('反例回归：project前改写真实网络max载荷拒绝；signed边界合法邻例保留',async()=>{
 for(const actual of [0,2,-2147483648,2147483647]){
  let enabled=false;const value=await setup({mutate:parsed=>{if(enabled)parsed.data.params.item.components[0].data=99;}});
  try{
   const packet=literal(value),wire=value.boundary.encode({name:'set_slot',params:{...packet.data.params,item:{itemCount:2,itemId:1,addedComponentCount:1,removedComponentCount:0,components:[{type:'max_stack_size',data:actual}],removeComponents:[]}}});
   enabled=true;assert.throws(()=>value.boundary.decode(wire),NetworkItemSourceError);
   enabled=false;const valid=value.boundary.decode(wire);await value.consume(valid);
   assert.equal(model(value.inventory.snapshot().slots[36]).components.find(/** @param {any} c */c=>c.type==='minecraft:max_stack_size').value,actual);
  }finally{value.close();}
 }
});

test('反例回归：同次活动来源锁定Component预算，重读不能更换预算',async()=>{
 const value=await setup();try{
  const packet=literal(value);
  await value.consume(packet,(incoming,stamp,sequence)=>{
   value.sources.admit(incoming,stamp,scope,sequence);
   const raw={sequence,...incoming.data.params},a=createComponentDecodeBudget(),b=createComponentDecodeBudget();
   const token=value.sources.beginUpdate(raw,scope,()=>true,a);
   try{
    const item=incoming.data.params.item,record=Object.freeze({...item});
    value.sources.transfer(token,item,record,{sequence,kind:'setSlot',windowId:0,stateId:42,slot:36});
    assert.equal(value.sources.readCustomName(token,record,0,a).value,'hello');
    assert.throws(()=>value.sources.readCustomName(token,record,0,b),NetworkItemSourceError);assert.equal(b.usage().nodes,0);
    assert.throws(()=>value.sources.requireRecord(token,record,b),NetworkItemSourceError);
   }finally{value.sources.endUpdate(token);}
  });
 }finally{value.close();}
});

test('反例回归：rev1未消费包不能转给相同连接和维度的rev2库存',async()=>{
 /** @type {Scope} */let current={...scope};const value=await setup({getScope:()=>current});
 try{
  const packet=value.boundary.decode(windowWire());current={...scope,entityRevision:2};
  const next=createMinecraftInventory(createPlayerInventory,{scope:current,isCurrent:s=>s.entityRevision===2,wireSources:value.sources});
  try{await assert.rejects(value.consume(packet,(incoming,stamp,sequence)=>{value.sources.admit(incoming,stamp,current,sequence);next.applyWindowItems({sequence,...incoming.data.params});}));assert.equal(next.snapshot().lastFullSequence,null);}
  finally{next.dispose();}
 }finally{value.close();}
});

test('window_items的254/255保持外部窗口身份，SetSlot才使用sentinel',async()=>{
 for(const windowId of [254,255]){
  const value=await setup();try{
   const packet=value.boundary.decode(windowWire()),wire=value.boundary.encode({name:'window_items',params:{...packet.data.params,windowId}});
   await value.consume(value.boundary.decode(wire));assert.equal(value.inventory.snapshot().externalWindowId,windowId);assert.equal(value.inventory.snapshot().complete,false);
  }finally{value.close();}
 }
});

test('反例回归：来源入口先拒Proxy，根描述符trap零触发',async()=>{
 const value=await setup();try{
  for(const method of /** @type {const} */(['applyWindowItems','applySetSlot'])){
   let touched=0;const raw=new Proxy({},{getOwnPropertyDescriptor(){touched++;throw Error('unexpected root trap');}});
   assert.throws(()=>value.inventory[method](raw));assert.equal(touched,0);
  }
 }finally{value.close();}
});

test('反例回归：来源最终资格失败前不发布库存或身份',async()=>{
 let failOnce=false;
 /** @type {import('../src/contracts/player-inventory.js').PlayerInventoryFactory} */
 const factory=options=>{const origins=options.itemOrigins;assert.ok(origins);return createPlayerInventory({...options,itemOrigins:{
  ...origins,bind:(record,slot)=>{origins.bind(record,slot);if(slot.source.slot===-1)failOnce=true;}
 }});};
 const value=await setup({factory,getScope:()=>{if(failOnce){failOnce=false;throw Error('source commit validation failed');}return scope;}});
 try{const before=value.inventory.snapshot(),packet=value.boundary.decode(windowWire());await assert.rejects(value.consume(packet));assert.deepEqual(value.inventory.snapshot(),before);}
 finally{value.close();}
});

test('反例回归：旧未消费包不能在后续包之后用新接收sequence复活',async()=>{
 const value=await setup();try{
  const first=value.boundary.decode(windowWire()),wire=value.boundary.encode({name:'window_items',params:{...first.data.params,stateId:43}});
  await value.consume(value.boundary.decode(wire));const before=value.inventory.snapshot();
  await assert.rejects(value.consume(first));assert.deepEqual(value.inventory.snapshot(),before);
 }finally{value.close();}
});

test('真实Packet/Stamp不能接纳另一个捕获包的Slot嫁接',async()=>{
 const value=await setup();try{
  const first=value.boundary.decode(windowWire()),second=value.boundary.decode(windowWire());
  let denied=false;
  try{second.data.params.items=first.data.params.items;second.data.params.carriedItem=first.data.params.carriedItem;}
  catch(error){assert.ok(error instanceof TypeError);denied=true;}
  if(!denied)await assert.rejects(value.consume(second));
  assert.equal(value.inventory.snapshot().lastFullSequence,null);
 }finally{value.close();}
});

for(const callback of ['getScope','isCurrent']){
 test('已提交来源观测拒绝在'+callback+'回调内dispose的重入',async()=>{
  let armed=false;
  /** @type {ReturnType<typeof createNetworkItemSources>|null} */let owned=null;
  const options=callback==='getScope'?{getScope:()=>{if(armed)owned?.dispose();return scope;}}:{isCurrent:()=>{if(armed)owned?.dispose();return true;}};
  const value=await setup(options);owned=value.sources;
  try{
   await applyWindow(value);const state=value.inventory.snapshot(),slot=state.slots[0];assert.ok(slot);
   assert.ok(value.sources.observation(slot,scope));armed=true;
   assert.throws(()=>value.sources.observation(slot,scope),NetworkItemSourceError);
  }finally{value.close();}
 });
}


/** 私有Packet/Stamp和materialize使用真实生命周期入口；连接部分另由TCP门禁验证。
 * @param {Awaited<ReturnType<typeof setup>>} value */
function playerProjection(value){
 return createPlayerObservations({domain:/** @type {any} */({inspect:()=>({disposed:false,inventory:value.inventory.snapshot()})})});
}
test('生产物品观察保留网络signed max_stack_size，三个观察处理器均符合公开契约',async()=>{
 const value=await setup();try{
  const packet=literal(value),observations=playerProjection(value);let stateId=50;
  for(const maximum of [0,100,-2147483648,2147483647,1,99,64]){
   const wire=value.boundary.encode({name:'set_slot',params:{...packet.data.params,stateId:stateId++,item:{itemCount:2,itemId:1,addedComponentCount:1,removedComponentCount:0,components:[{type:'max_stack_size',data:maximum}],removeComponents:[]}}});
   await value.consume(value.boundary.decode(wire));
   const slot=value.inventory.snapshot().slots[36];assert.ok(slot);assert.equal(value.sources.observation(slot,scope)?.slot,36);
   const item=observations.item(36),inventory=observations.inventory(),equipment=observations.equipment();
   for(const [intent,data]of [['item',item],['inventory',inventory],['equipment',equipment]])validatePlayerResult('inspect_inventory',{kind:'result',outcome:'achieved',data},/** @type {string} */(intent));
   assert.equal(/** @type {any} */(item).item.maximumStackSize,maximum);
   assert.equal(/** @type {any} */(inventory).inventory.slots[36].item.maximumStackSize,maximum);
   assert.equal(/** @type {any} */(equipment).equipment.main.item.maximumStackSize,maximum);
  }
 }finally{value.close();}
});
test('官方255至257参数完整包经生产物品来源；名称显示限额不丢失库存、装备或物品身份',async()=>{
 const display=readFileSync(new URL('../research/protocol/reference/network-item-java-1.21.1-display-observations.jsonl',import.meta.url),'utf8').trim().split('\n').map(line=>JSON.parse(line));
 assert.equal(display.length,3);
 const value=await setup();try{
  const observations=playerProjection(value);
  for(const [index,row]of display.entries()){
   assert.equal(row.success,true);assert.equal(row.slotRemaining,0);assert.equal(row.packetRemaining,0);assert.equal(row.packetBodyHex,row.packetReencodedHex);
   const body=Buffer.from(row.packetBodyHex,'hex');assert.equal(body[1],42);body[1]=80+index;
   await value.consume(value.boundary.decode(Buffer.concat([Buffer.from([0x15]),body])));
   const slot=value.inventory.snapshot().slots[36];assert.ok(slot);
   assert.equal(model(slot).components.find(/** @param {any} c */c=>c.type==='minecraft:custom_name').value.contents.with.length,255+index);
   assert.equal(value.sources.observation(slot,scope)?.componentTypes[0].typeId,5);
   const item=observations.item(36),inventory=observations.inventory(),equipment=observations.equipment();
   for(const [intent,data]of [['item',item],['inventory',inventory],['equipment',equipment]])validatePlayerResult('inspect_inventory',{kind:'result',outcome:'achieved',data},/** @type {string} */(intent));
   for(const observed of [item,/** @type {any} */(inventory).inventory.slots[36],/** @type {any} */(equipment).equipment.main]){
    assert.equal(observed.status,'resolved');assert.equal(observed.item.id,'minecraft:stone');assert.equal(observed.item.customNameStatus,index===0?'observed':'unavailable');
    if(index===0)assert.equal(observed.item.customName.content.arguments.length,255);else assert.equal(observed.item.customName,null);
   }
  }
 }finally{value.close();}
});


test('官方深层和长转义名称按最终公开封装预算局部降级，三个读取处理器保留物品身份',async()=>{
 const rows=readFileSync(new URL('../research/protocol/reference/network-item-java-1.21.1-display-depth-observations.jsonl',import.meta.url),'utf8').trim().split('\n').map(line=>JSON.parse(line));
 assert.equal(rows.length,8);const value=await setup();try{
  const observations=playerProjection(value);
  for(const [index,row]of rows.entries()){
   const body=Buffer.from(row.packetBodyHex,'hex');assert.equal(body[1],42);body[1]=90+index;
   await value.consume(value.boundary.decode(Buffer.concat([Buffer.from([0x15]),body])));
   const expected=row.name.includes('extra-chain')&&Number(row.name.split('-').at(-1))<=11?'observed':'unavailable';
   const item=observations.item(36),inventory=observations.inventory(),equipment=observations.equipment();
   for(const [intent,data]of [['item',item],['inventory',inventory],['equipment',equipment]])validatePlayerResult('inspect_inventory',{kind:'result',outcome:'achieved',data},/** @type {string} */(intent));
   for(const observed of [item,/** @type {any} */(inventory).inventory.slots[36],/** @type {any} */(equipment).equipment.main]){
    assert.equal(observed.status,'resolved');assert.equal(observed.item.customNameStatus,expected);assert.equal(observed.item.id,'minecraft:stone');
    if(expected==='unavailable')assert.equal(observed.item.customName,null);
   }
  }
 }finally{value.close();}
});
test('单次完整窗口共享Component解码预算；超限原子拒绝不提交槽位或来源',async()=>{
 const row=JSON.parse(readFileSync(new URL('../research/protocol/reference/network-item-java-1.21.1-display-observations.jsonl',import.meta.url),'utf8').trim().split('\n')[0]);
 const value=await setup();try{
  const packet=value.boundary.decode(Buffer.from('15'+row.packetBodyHex,'hex')),before=value.inventory.snapshot();
  const items=Array.from({length:46},()=>packet.data.params.item);
  const window=value.boundary.encode({name:'window_items',params:{windowId:0,stateId:42,items,carriedItem:{itemCount:0}}});
  // 候选装配的合法Slot集合仍须满足单次更新的固定累计解码预算；不扩大预算。
  await assert.rejects(value.consume(value.boundary.decode(window)),error=>{
   assert.ok(error instanceof Error);assert.equal(/** @type {any} */(error).code,'packetHandlerFailed');
   assert.equal(/** @type {any} */(error.cause).code,'componentNodeLimit');return true;
  });
  assert.deepEqual(value.inventory.snapshot(),before);
 }finally{value.close();}
});
test('分次合法更新累积的46槽名称共享观察预算，单独查末槽仍可显示',async()=>{
 const row=JSON.parse(readFileSync(new URL('../research/protocol/reference/network-item-java-1.21.1-display-observations.jsonl',import.meta.url),'utf8').trim().split('\n')[0]);
 const value=await setup();try{
  const packet=value.boundary.decode(Buffer.from('15'+row.packetBodyHex,'hex'));
  for(let slot=0;slot<46;slot++){
   const wire=value.boundary.encode({name:'set_slot',params:{...packet.data.params,stateId:100+slot,slot}});
   await value.consume(value.boundary.decode(wire));
  }
  const observations=playerProjection(value),inventory=observations.inventory(),equipment=observations.equipment(),item=observations.item(45);
  for(const [intent,data]of [['item',item],['inventory',inventory],['equipment',equipment]])validatePlayerResult('inspect_inventory',{kind:'result',outcome:'achieved',data},/** @type {string} */(intent));
  const slots=/** @type {any} */(inventory).inventory.slots;
  assert.equal(slots.length,46);assert.ok(slots.some(/** @param {any} slot */slot=>slot.item.customNameStatus==='unavailable'));
  for(const slot of slots){assert.equal(slot.status,'resolved');assert.equal(slot.item.id,'minecraft:stone');}
  assert.equal(slots[0].item.customNameStatus,'observed');assert.equal(/** @type {any} */(item).item.customNameStatus,'observed');
 }finally{value.close();}
});
