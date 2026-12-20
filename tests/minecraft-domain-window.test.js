import test from 'node:test';
import assert from 'node:assert/strict';
import { connectedDomain as fixture } from './helpers/connectedDomain.js';
import { chooseFood } from '../src/inventory/eating.js';
import { defaultSoupBowl } from '../src/bootstrap/eatingControl.js';
import { classifyInventory } from '../src/inventory/classification.js';
import { planArrangement } from '../src/inventory/arrangement.js';
import { inventoryStackState,sameInventoryItem } from '../src/inventory/inventoryItem.js';
import { minecraftBuiltInRegistryCatalog as catalog } from '../src/adapters/minecraft/builtInRegistryData.js';
import { createEatingSettlement } from '../src/inventory/eatingSettlement.js';
import { inventoryTransactionSnapshot } from '../src/inventory/inventoryTransactionSnapshot.js';
import { builtinItemDefaults, readBuiltinItemNames } from '../src/rules/itemRules.js';
import { createPlayerObservations } from '../src/adapters/minecraft/playerObservation.js';
import { createPlayerApplication } from '../src/application/playerTools.js';
import { playerApplicationFixture } from './helpers/playerApplication.js';

/** @param {number} [id] */
function item(id) {
  return id===undefined?{itemCount:0}:{itemCount:1,itemId:id,addedComponentCount:0,removedComponentCount:0,components:[],removeComponents:[]};
}

test('使用完成只接收当前角色的事件 9，增减效果在归约完毕后逐包通知',async t=>{
  /** @type {(number|undefined)[]} */const events=[];
  const {domain,receive}=await fixture(t,undefined,seq=>events.push(seq));
  const other={entityId:8,effectId:0,amplifier:0,duration:100,flags:14};
  await receive('entity_status',{entityId:8,entityStatus:9});
  await receive('entity_status',{entityId:7,entityStatus:2});
  await receive('entity_effect',other);
  await receive('remove_entity_effect',{entityId:8,effectId:0});
  assert.deepEqual(events,[]);
  await receive('entity_status',{entityId:7,entityStatus:9});
  const sequence=domain.worldPort.receiveSequence();
  assert.deepEqual(events,[sequence]);
  await receive('entity_effect',{...other,entityId:7});
  assert.equal(domain.playerPort.snapshot().effects.effects[0].sequence,sequence+1);
  await receive('remove_entity_effect',{entityId:7,effectId:0});
  assert.equal(domain.playerPort.snapshot().effects.effects.length,0);
  assert.deepEqual(events,[sequence,undefined,undefined]);
});

test('死亡立即撤销外部窗口的公开读取与分类，重生请求写出后不复用旧引用',async t=>{
  const {domain,receive,session,respawn}=await fixture(t);
  const observations=createPlayerObservations({domain}),readWindow=observations.window;
  assert.ok(readWindow);
  const empty=Array.from({length:46},()=>item());
  await receive('update_health',{health:20,food:20,foodSaturation:2});
  await receive('window_items',{windowId:0,stateId:1,items:empty,carriedItem:item()});
  async function open(){
    await receive('open_window',{windowId:1,inventoryType:0,windowTitle:{type:'string',value:'箱子'}});
    await receive('window_items',{windowId:1,stateId:2,items:Array.from({length:45},(_,i)=>i===0?{...item(855),itemCount:2}:item()),carriedItem:item()});
    const entry=domain.inspect().window?.window;
    assert.ok(entry);
    assert.equal(readWindow?.(0,1).status,'observed');
    return entry.windowRef;
  }
  /** @param {string} windowRef */
  function classify(windowRef){
    const view=domain.inspect();
    return classifyInventory({windowRef},view.inventory,view.window);
  }
  const original=await open();
  assert.equal(classify(original).groups?.[0].count,2);
  await receive('update_health',{health:0,food:20,foodSaturation:2});
  assert.equal(session.inspect().state,'waitingRespawn');
  function unavailable(){
    assert.equal(domain.inspect().player?.deathObserved,true);
    assert.deepEqual(readWindow?.(0,1),{status:'closed',window:null});
    assert.equal(classify(original).status,'unavailable');
    assert.equal(classify(original).groups,null);
    assert.equal(observations.inventory().inventory,null);
  }
  unavailable();
  assert.equal(session.respawn().status,'accepted');
  await Promise.resolve();
  assert.equal(session.inspect().state,'synchronizing');
  unavailable();
  await respawn();
  await receive('window_items',{windowId:0,stateId:1,items:empty,carriedItem:item()});
  const next=await open();
  assert.notEqual(next,original);
  assert.equal(classify(original).reason,'windowChanged');
  assert.equal(classify(next).groups?.[0].count,2);
});

/** @param {string} registry @param {string} key */
function registryIndex(registry,key){
  const id=catalog.entriesByRegistry('minecraft:'+registry)?.indexOf(key)??-1;
  assert.ok(id>=0,key);
  return id;
}
/** @param {number} id @param {string} type @param {unknown} data */
function patched(id,type,data){return {...item(id),addedComponentCount:1,components:[{type,data}]};}
/** @param {Record<string,any>} food */
function foodFields(food){
  return {nutrition:food.nutrition,saturationModifier:Math.fround(food.saturation),canAlwaysEat:food.can_always_eat??false,
    secondsToEat:Math.fround(food.eat_seconds??1.6),usingConvertsTo:food.using_converts_to?
      item(registryIndex('item',food.using_converts_to.id)):undefined,
    effects:(food.effects??[]).map((/** @type {any} */ entry)=>{
      const value=entry.effect;
      return {effect:{id:registryIndex('mob_effect',value.id),details:{amplifier:value.amplifier??0,duration:value.duration,
        ambient:value.ambient??false,showParticles:value.show_particles??true,showIcon:value.show_icon??value.show_particles??true,
        hiddenEffect:undefined}},probability:Math.fround(entry.probability??1)};
    })};
}

test('全部原版食物的省略默认值与显式 767 组件等价，保留完整有效数据与线包来源',async t=>{
  const {domain,receive}=await fixture(t);
  /** @type {{name:string,items:object[]}[]} */const pairs=[];
  for(let id=0;id<1333;id++){
    const prototype=builtinItemDefaults.read(id),food=prototype?.components['minecraft:food'];
    if(food&&prototype)pairs.push({name:prototype.id,items:[item(id),patched(id,'food',foodFields(food))]});
  }
  assert.equal(pairs.length,41);
  const mismatches=[];
  for(let k=0;k<pairs.length;k+=16){
    const batch=pairs.slice(k,k+16),wire=batch.flatMap(pair=>pair.items);
    await receive('window_items',{windowId:0,stateId:k+1,items:Array.from({length:46},(_,i)=>wire[i-9]??item()),carriedItem:item()});
    const {inventory,window}=domain.inspect();
    assert.ok(inventory&&window);
    for(const [index,pair] of batch.entries()){
      /** @type {import('../src/contracts/inventory-transaction.js').InventoryStack|null} */ const first=inventoryStackState(inventory.slots[9+index*2]).stack;
      /** @type {typeof first} */ const second=inventoryStackState(inventory.slots[10+index*2]).stack;
      assert.ok(first&&second);
      assert.equal(first.patch?.length,0);
      assert.equal(second.patch?.length,1);
      assert.equal(/** @type {import('../src/contracts/player-inventory.js').ItemComponentPatch} */(second.patch?.[0]).type,'minecraft:food');
      assert.notEqual(inventory.slots[9+index*2]?.source,inventory.slots[10+index*2]?.source);
      if(!sameInventoryItem(first,second))mismatches.push(pair.name);
    }
    const groups=classifyInventory({},inventory,window);
    assert.equal(groups.status,'complete');
    assert.deepEqual(groups.groups.map(group=>group.item),batch.map(pair=>pair.name));
    assert.ok(groups.groups.every(group=>group.count===2));
  }
  assert.deepEqual(mismatches,[]);
});

test('相同默认食物允许排列与精确选食，不同耗时、满饥饿条件和转换物仍分开',async t=>{
  const {domain,receive}=await fixture(t);
  await receive('held_item_slot',{slot:0});
  const base={nutrition:5,saturation:6},standard=foodFields(base);
  const modified=(/** @type {object} */ fields)=>patched(855,'food',{...standard,...fields});
  const bowl=registryIndex('item','minecraft:bowl');
  const stew=foodFields({nutrition:6,saturation:7.2000003,using_converts_to:{id:'minecraft:bowl'}});
  const wire=[item(855),modified({}),modified({secondsToEat:1.25}),modified({canAlwaysEat:true}),
    item(849),patched(849,'food',{...stew,usingConvertsTo:{...item(bowl),itemCount:2}}),
    patched(849,'food',{...stew,usingConvertsTo:patched(bowl,'repair_cost',1)})];
  await receive('window_items',{windowId:0,stateId:1,items:Array.from({length:46},(_,i)=>wire[i-9]??item()),carriedItem:item()});
  const {inventory,window}=domain.inspect();
  assert.ok(inventory&&window);
  const model=inventoryTransactionSnapshot(inventory,window);
  const groups=classifyInventory({},inventory,window);
  assert.equal(groups.status,'complete');
  assert.deepEqual(groups.groups.map(g=>g.count),[2,1,1,1,1,1]);
  const merge=(/** @type {number} */ other)=>planArrangement({layout:[{slot:9,item:'bread',count:2},{slot:other,count:0}]},model);
  assert.equal(merge(10).ok,true);
  assert.equal(merge(11).ok,false);
  const soup={nutrition:6,saturation:7.2000003,using_converts_to:{id:'minecraft:bowl'}};
  for(const from of [13,14,15]){
    const input={from,item:'mushroom_stew',components:{'minecraft:food':soup}};
    const result=chooseFood(input,model,domain.inventoryPort.selection.read(),12,undefined,defaultSoupBowl());
    assert.equal(result.ok,from===13);
    if(!result.ok)assert.equal(result.reason,'foodComponentsMismatch');
    else assert.equal(result.choice.bowl?.id,'minecraft:bowl');
  }
  for(const from of [9,10,11,12]){
    for(const match of [base,{...base,can_always_eat:false,eat_seconds:1.6,effects:[],using_converts_to:null}]){
      const result=chooseFood({from,item:'bread',components:{'minecraft:food':match}},model,domain.inventoryPort.selection.read(),12);
      assert.equal(result.ok,from<=10);
      if(!result.ok)assert.equal(result.reason,'foodComponentsMismatch');
    }
  }
});

test('单一方块和显式单元素直接集合一致，标签与直接集合仍有区别',async t=>{
  const {domain,receive}=await fixture(t);
  const block=(/** @type {string} */ name)=>registryIndex('block','minecraft:'+name);
  const data={rules:[{blocks:{ids:[block('cobweb')]},speed:15,correctDropForBlocks:true},
    {blocks:{name:'minecraft:leaves'},speed:15,correctDropForBlocks:undefined},
    {blocks:{name:'minecraft:wool'},speed:5,correctDropForBlocks:undefined},
    {blocks:{ids:[block('vine'),block('glow_lichen')]},speed:2,correctDropForBlocks:undefined}],
    defaultMiningSpeed:1,damagePerBlock:1};
  const other={...data,rules:[{...data.rules[0],blocks:{name:'minecraft:cobweb'}},...data.rules.slice(1)]};
  const wire=[item(983),patched(983,'tool',data),patched(983,'tool',other)];
  await receive('window_items',{windowId:0,stateId:1,items:Array.from({length:46},(_,i)=>wire[i-9]??item()),carriedItem:item()});
  const {inventory,window}=domain.inspect();
  const groups=classifyInventory({},inventory,window);
  assert.equal(groups.status,'complete');
  assert.deepEqual(groups.groups.map(g=>g.count),[2,1]);
});

test('协议包归约后观察进食，原始副手槽与玩家窗口槽各自按全包线序结算',async t=>{
  for(const hand of /** @type {const} */(['main','off'])){
    let observe=()=>{};
    const {domain,receive}=await fixture(t,()=>observe());
    const slot=hand==='main'?36:45,inventory=domain.inventoryPort;
    const sample=()=>({inventory:inventory.snapshot(),windows:inventory.window(),
      health:domain.playerPort.snapshot().vitals.lastHealthInput,sequence:domain.worldPort.receiveSequence()});
    assert.equal(sample().health,null);
    await receive('held_item_slot',{slot:0});
    const items=Array.from({length:46},(_,i)=>i===slot?{...item(855),itemCount:2}:item());
    await receive('window_items',{windowId:0,stateId:1,items,carriedItem:item()});
    await receive('update_health',{health:20,food:11,foodSaturation:0});
    const before=sample();assert.ok(before.windows&&before.health);
    const selection=chooseFood({item:'bread',hand},inventoryTransactionSnapshot(before.inventory,before.windows),
      inventory.selection.read(),before.health.food);
    assert.ok(selection.ok);assert.equal(selection.choice.nutrition,5);
    const serving=createEatingSettlement(before,selection.choice);
    /** @type {unknown[]} */const observations=[];
    observe=()=>{
      const view=sample(),facts=serving.observe(view),player=domain.playerPort.snapshot();
      observations.push([view.sequence-before.sequence,player.metadataFlags.living.requestedHand,player.abilities.gamemode,
        facts.inventoryConfirmed,facts.foodConfirmed]);
    };
    const stock=()=>receive('set_slot',{windowId:hand==='main'?0:-2,stateId:2,slot:hand==='main'?36:40,item:item(855)});
    const health=()=>receive('update_health',{health:20,food:16,foodSaturation:6});
    await receive('entity_metadata',{entityId:7,metadata:[{key:8,type:'byte',value:hand==='main'?1:3}]});
    if(hand==='main'){await stock();await health();}else{await health();await stock();}
    await receive('entity_metadata',{entityId:7,metadata:[{key:8,type:'byte',value:0}]});
    await receive('game_state_change',{reason:'change_game_mode',gameMode:1});
    assert.deepEqual(observations,[[1,hand,0,false,false],[2,hand,0,hand==='main',hand==='off'],
      [3,hand,0,true,true],[4,null,0,true,true],[5,null,1,true,true]]);
    assert.deepEqual(serving.snapshot(),{inventoryConfirmed:true,foodConfirmed:true,foodBefore:11,foodAfter:16,reason:null});
  }
});

test('窗口事件从完整协议进入领域，与玩家槽位共同发布并在重生时失效',async t=>{
  const {domain,receive,respawn}=await fixture(t);
  const owned=playerApplicationFixture();t.after(owned.close);
  const application=createPlayerApplication({bots:[{...owned.bots[0],observations:createPlayerObservations({domain,readItemName:id=>readBuiltinItemNames(id)?.zh_cn??null})}],allowedBotNames:['A'],defaultBotName:'A'});
  t.after(()=>application.dispose());
  let requestId=0;
  /** @param {Record<string,unknown>} [page] */
  const query=(page={})=>application.call('inspect_inventory',{intent:'window',...page},{requestKey:'window-'+ ++requestId,signal:new AbortController().signal});
  await receive('window_items',{windowId:0,stateId:1,items:Array.from({length:46},()=>item()),carriedItem:item()});
  await receive('open_window',{windowId:1,inventoryType:0,windowTitle:{type:'string',value:'箱子'}});
  assert.equal(domain.inventoryPort.window()?.window?.layout.slotCount,45);
  assert.equal(domain.inventoryPort.snapshot().complete,false);
  const partial=await query();assert.ok('data' in partial);assert.equal(partial.data?.status,'partial');
  const slots=Array.from({length:45},()=>item());slots[0]=item(1);slots[36]=item(2);
  await receive('window_items',{windowId:1,stateId:2,items:slots,carriedItem:item()});
  const window=domain.inventoryPort.window()?.window;assert.ok(window);
  assert.equal(window.complete,true);assert.equal(domain.inventoryPort.snapshot().slots[36],window.slots[36]);
  const page=/** @type {any} */(await query({offset:0,limit:2}));
  assert.equal(page.kind,'result');assert.equal(page.data.status,'observed');assert.equal(page.data.window.slots.length,2);
  assert.equal(page.data.window.hasMore,true);assert.equal(page.data.window.titleStatus,'observed');
  assert.equal(page.data.window.slots[0].item.displayName,'石头');
  assert.equal(page.data.window.title.content.text,'箱子');
  const rest=/** @type {any} */(await query({offset:36,limit:45}));
  assert.equal(rest.data.window.slots[0].slot,36);assert.equal(rest.data.window.hasMore,false);
  const serialized=JSON.stringify(rest);
  for(const field of ['stateId','entityRevision','sessionRef','generation','source'])assert.equal(serialized.includes(field),false,field);
  await receive('craft_progress_bar',{windowId:1,property:0,value:6});
  assert.deepEqual(domain.inventoryPort.window()?.window?.properties,[{property:0,value:6}]);
  await receive('set_slot',{windowId:-2,stateId:3,slot:0,item:item(3)});
  assert.equal(domain.inventoryPort.window()?.window?.slots[36],domain.inventoryPort.snapshot().slots[36]);
  await receive('close_window',{windowId:1});
  assert.equal(domain.inventoryPort.window()?.window,null);
  assert.equal(domain.inventoryPort.snapshot().complete,false);
  const closed=await query();assert.ok('data' in closed);assert.deepEqual(closed.data,{status:'closed',window:null});
  await respawn();
  assert.equal(domain.inventoryPort.window()?.scope.entityRevision,2);
  assert.equal(domain.inventoryPort.window()?.window,null);
  assert.equal(window.complete,true);assert.equal(window.stateId,2);
});
