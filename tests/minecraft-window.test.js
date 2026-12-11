import test from 'node:test';
import assert from 'node:assert/strict';
import { createPacketBoundary } from '../src/adapters/minecraft/packetBoundary.js';
import { minecraftProtocolData } from '../src/adapters/minecraft/protocolData.js';
import { createNetworkItemSources } from '../src/adapters/minecraft/networkItemSources.js';
import { createMinecraftInventory } from '../src/adapters/minecraft/minecraftInventory.js';
import { createPlayerInventory } from '../src/inventory/playerInventory.js';
import { createWindowInventory } from '../src/inventory/windowInventory.js';
import { builtinItemDefaults } from '../src/rules/itemRules.js';
import { createProtocolLifecycle, offlinePlayerUuid } from '../src/adapters/minecraft/protocolLifecycle.js';
import { createMonotonicClock } from '../src/sessions/clock.js';
import { windowPacketInput } from '../src/adapters/minecraft/windowPacketInput.js';
import { minecraftBuiltInRegistryCatalog } from '../src/adapters/minecraft/builtInRegistryData.js';
import { menuWindowLayout } from '../src/inventory/windowLayout.js';

const scope=Object.freeze({sessionRef:'window-wire',epoch:1,configurationEpoch:1,dimensionEpoch:1,entityRevision:1});
/** @param {number} [id] */
function item(id) {return id===undefined?{itemCount:0}:{itemCount:1,itemId:id,addedComponentCount:0,removedComponentCount:0,components:[],removeComponents:[]};}
/** @param {import('../src/contracts/inventory-window.js').WindowInventoryFactory} [windowFactory]
 * @param {Parameters<typeof createPacketBoundary>[0]['createDeserializer']} [createDeserializer] */
async function fixture(windowFactory=createWindowInventory,createDeserializer) {
  let active=true,sequence=0;
  const sources=createNetworkItemSources({getScope:()=>active?scope:null}),clock=createMonotonicClock(),controller=new AbortController();
  const boundary=createPacketBoundary({state:'play',direction:'toClient',data:minecraftProtocolData,slotSources:sources,...(createDeserializer?{createDeserializer}:{})});
  const inventory=createMinecraftInventory(createPlayerInventory,{scope,isCurrent:()=>active,wireSources:sources,itemDefaults:builtinItemDefaults,windowFactory});
  const protocol=createProtocolLifecycle({signal:controller.signal,clock,isCurrent:()=>active,endpoint:{host:'127.0.0.1',port:25565},username:'Windows',
    clientSettings:{locale:'zh_cn',viewDistance:8,chatFlags:0,chatColors:true,skinParts:127,mainHand:1,enableTextFiltering:false,enableServerListing:true},
    sendPacket:(_packet,guard)=>{assert.equal(guard(),true);},setCompressionThreshold:()=>true,getChunkRate:()=>1,onConfiguration(){},onError(){},
    onPacket(packet,stamp){
      sequence++;const {name,params}=packet.data;
      if(['open_window','open_horse_window','craft_progress_bar','close_window'].includes(name)) {
        const event=windowPacketInput(packet,stamp,sequence,{itemDefaults:builtinItemDefaults});
        if(event.kind==='open')inventory.windowPort.open(event.input);
        else if(event.kind==='close')inventory.windowPort.close(event.input);
        else inventory.windowPort.applyProperty(event.input);
      }
      else if(name==='window_items'||name==='set_slot') {
        sources.admit(packet,stamp,scope,sequence);
        if(name==='window_items')inventory.applyWindowItems({sequence,...params});
        else inventory.applySetSlot({sequence,...params,windowId:params.windowId===254?-2:params.windowId===255?-1:params.windowId});
      }
    }});
  await protocol.start();
  await protocol.receive({state:'login',direction:'toClient',data:{name:'success',params:{username:'Windows',uuid:offlinePlayerUuid('Windows'),properties:[]}}});
  await protocol.receive({state:'configuration',direction:'toClient',data:{name:'finish_configuration',params:{}}});
  /** @param {string} name @param {any} params */
  const send=(name,params)=>protocol.receive(/** @type {import('../src/adapters/minecraft/protocolLifecycle.js').IncomingPacket} */(boundary.decode(boundary.encode({name,params}))));
  return {inventory,send,
    /** @param {number} [id] */open:(id=1)=>send('open_window',{windowId:id,inventoryType:0,windowTitle:{type:'string',value:'Chest'}}),
    /** @param {number} windowId @param {any[]} items @param {number} [stateId] */full:(windowId,items,stateId=0)=>send('window_items',{windowId,stateId,items,carriedItem:item()}),
    /** @param {number} windowId @param {number} slot @param {any} value @param {number} [stateId] */set:(windowId,slot,value,stateId=0)=>send('set_slot',{windowId,slot,item:value,stateId}),
    closeWindow:()=>send('close_window',{windowId:1}),
    dispose(){active=false;protocol.close();controller.abort();inventory.dispose();sources.dispose();boundary.dispose();clock.dispose();}
  };
}

test('外部窗口一次物化并同步玩家尾部区域，关闭后等待当前光标',async()=>{
  const value=await fixture();
  try {
    await value.full(0,Array.from({length:46},()=>item()),7);
    await value.open();assert.equal(value.inventory.snapshot().complete,false);
    const items=Array.from({length:45},()=>item());items[0]=item(1);items[9]=item(2);items[36]=item(3);
    await value.full(1,items,8);
    const player=value.inventory.snapshot(),window=value.inventory.windowPort.snapshot()?.window;
    assert.equal(player.complete,true);assert.equal(window?.complete,true);assert.equal(player.externalWindowId,1);
    assert.equal(player.slots[9],window?.slots[9]);assert.equal(player.slots[36],window?.slots[36]);
    assert.equal(player.stateId,7);assert.equal(window?.stateId,8);
    await value.closeWindow();assert.equal(value.inventory.snapshot().externalWindowId,null);assert.equal(value.inventory.snapshot().complete,false);
    await value.full(0,Array.from({length:46},()=>item()),9);assert.equal(value.inventory.snapshot().complete,true);
  } finally {value.dispose();}
});

test('玩家0及原始库存槽更新保留活动窗口状态号并映射到同一尾部区域',async()=>{
  const value=await fixture();
  try {
    await value.full(0,Array.from({length:46},()=>item()),3);await value.open();await value.full(1,Array.from({length:45},()=>item()),4);
    await value.set(-2,0,item(1),5);
    let window=value.inventory.windowPort.snapshot()?.window;
    assert.equal(window?.slots[36],value.inventory.snapshot().slots[36]);assert.equal(window?.stateId,4);
    await value.set(0,9,item(2),6);window=value.inventory.windowPort.snapshot()?.window;
    assert.equal(window?.slots[9],value.inventory.snapshot().slots[9]);assert.equal(window?.stateId,4);
    await value.set(1,36,item(3),7);window=value.inventory.windowPort.snapshot()?.window;
    assert.equal(window?.slots[36],value.inventory.snapshot().slots[36]);assert.equal(window?.stateId,7);
  } finally {value.dispose();}
});

test('窗口暂存失败时玩家库存与窗口快照均不发布',async()=>{
  let fail=false;
  const value=await fixture(options=>{
    const port=createWindowInventory(options);
    return {...port,prepareItems(input){if(fail)throw new Error('窗口暂存失败');return port.prepareItems(input);}};
  });
  try {
    await value.full(0,Array.from({length:46},()=>item()));await value.open();await value.full(1,Array.from({length:45},()=>item()));
    const player=value.inventory.snapshot(),window=value.inventory.windowPort.snapshot()?.window;fail=true;
    await assert.rejects(value.full(1,Array.from({length:45},()=>item(1)),1));
    assert.equal(value.inventory.snapshot().slots,player.slots);assert.equal(value.inventory.windowPort.snapshot()?.window,window);
  } finally {value.dispose();}
});

test('全部25个原生菜单类型经真实包建立正确窗口并完成空槽同步',async()=>{
  const value=await fixture();
  try {
    await value.full(0,Array.from({length:46},()=>item()));
    const menus=minecraftBuiltInRegistryCatalog.entriesByRegistry('minecraft:menu');assert.ok(menus);assert.equal(menus.length,25);
    for(let index=0;index<menus.length;index++) {
      await value.send('open_window',{windowId:index+1,inventoryType:index,windowTitle:{type:'string',value:menus[index]}});
      const current=value.inventory.windowPort.snapshot()?.window;assert.ok(current);
      assert.equal(current.layout.type,menus[index]);assert.equal(current.layout.slotCount,menuWindowLayout(menus[index]).slotCount);
      await value.full(index+1,Array.from({length:current.layout.slotCount},()=>item()),index);
      assert.equal(value.inventory.windowPort.snapshot()?.window?.complete,true);
    }
  } finally {value.dispose();}
});

test('马匹列数、属性和带物品Hover的窗口标题均使用原包字段',async()=>{
  let candidateCalls=0;
  const value=await fixture(createWindowInventory,()=>({parsePacketBuffer(){candidateCalls++;throw new Error('窗口事件必须直读。');},destroy(){}}));
  try {
    await value.send('open_horse_window',{windowId:2,nbSlots:5,entityId:42});
    let current=value.inventory.windowPort.snapshot()?.window;assert.equal(current?.layout.slotCount,53);assert.equal(current?.entityId,42);
    await value.send('craft_progress_bar',{windowId:2,property:1,value:-32768});
    assert.deepEqual(value.inventory.windowPort.snapshot()?.window?.properties,[{property:1,value:-32768}]);
    await value.send('close_window',{windowId:2});assert.equal(value.inventory.windowPort.snapshot()?.window,null);
    await value.send('open_window',{windowId:3,inventoryType:0,windowTitle:{type:'compound',value:{text:{type:'string',value:'箱子'},
      hoverEvent:{type:'compound',value:{action:{type:'string',value:'show_item'},contents:{type:'compound',value:{id:{type:'string',value:'minecraft:stone'},count:{type:'int',value:2}}}}}}}});
    current=value.inventory.windowPort.snapshot()?.window;assert.ok(current);
    const title=/** @type {import('../src/adapters/minecraft/componentDomain.js').ComponentDomain} */(current.title);
    assert.equal(title.contents.type,'text');
    const hover=title.style.hoverEvent;assert.equal(hover?.action,'show_item');
    if(hover?.action!=='show_item')throw new Error('缺少标题物品Hover。');
    assert.equal(hover.value?.id,'minecraft:stone');assert.equal(hover.value?.count,2);assert.equal(candidateCalls,0);
  } finally {value.dispose();}
});
