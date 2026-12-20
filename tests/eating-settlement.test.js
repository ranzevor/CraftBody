import test from 'node:test';
import assert from 'node:assert/strict';
import { createEatingSettlement, servingConfirmed } from '../src/inventory/eatingSettlement.js';
import { defaultSoupBowl } from '../src/bootstrap/eatingControl.js';
import { readBuiltinItemPrototype } from '../src/rules/itemRules.js';
import { createPlayerInventory } from '../src/inventory/playerInventory.js';
import { createWindowInventory } from '../src/inventory/windowInventory.js';
import { createPlayerVitals } from '../src/world/playerVitals.js';
import { createPlayerEffects } from '../src/world/playerEffects.js';

/** @typedef {import('../src/contracts/inventory-transaction.js').InventoryStack} Stack */
/** @typedef {Parameters<typeof createEatingSettlement>[1]} Serving */
const scope=Object.freeze({sessionRef:'eat',epoch:1,configurationEpoch:1,dimensionEpoch:1,entityRevision:1});
/** @param {number} count @param {number} [nutrition] @returns {Stack} */
function bread(count,nutrition=5){
  return Object.freeze({id:'minecraft:bread',count,components:[
    {type:'minecraft:food',value:{nutrition,saturation:6}},
    {type:'minecraft:max_stack_size',value:64}
  ]});
}
/** @param {Stack|null} stack */
function wire(stack){
  if(!stack)return {itemCount:0};
  const prototype=readBuiltinItemPrototype(stack.id);assert.ok(prototype);
  return {itemId:prototype.networkId,itemCount:stack.count,stack:Object.freeze(stack)};
}

/** @param {{food?:number|null,count?:number,hand?:'main'|'off',nutrition?:number,canAlwaysEat?:boolean}} [options] */
function fixture({food=12,count=2,hand='main',nutrition=5,canAlwaysEat=false}={}){
  const vitals=createPlayerVitals();
  const windows=createWindowInventory({scope,isCurrent:()=>true});
  const inventory=createPlayerInventory({scope,isCurrent:()=>true,
    decodeItem:raw=>raw.stack?{status:'complete',value:/** @type {Stack} */(raw.stack)}:null});
  const index=hand==='main'?39:45;
  /** @type {Serving} */const serving={hand,slot:index,stack:bread(count,nutrition),nutrition,canAlwaysEat};
  inventory.applyHeldItemSlot({sequence:1,slot:3});
  /** @param {number} sequence @param {Record<number,Stack>} stacks @param {Stack|null} [cursor] */
  function full(sequence,stacks,cursor=null){
    inventory.applyWindowItems({sequence,windowId:0,stateId:32767,
      items:Array.from({length:46},(_,slot)=>wire(stacks[slot]??null)),carriedItem:wire(cursor)});
    return read(sequence);
  }
  /** @param {number} sequence */
  function read(sequence){
    return {sequence,inventory:inventory.snapshot(),windows:windows.snapshot(),health:vitals.snapshot().lastHealthInput};
  }
  /** @param {number} sequence @param {number} slot @param {Stack|null} stack @param {number} [windowId] */
  function set(sequence,slot,stack,windowId=0){
    inventory.applySetSlot({sequence,windowId,stateId:0,slot,item:wire(stack)});
    return read(sequence);
  }
  /** @param {number} sequence @param {number} value */
  function health(sequence,value){
    vitals.applyHealth({sequence,health:20,food:value,saturation:0,maxHealth:20});
    return read(sequence);
  }
  full(2,{[index]:serving.stack});
  if(food!==null)health(3,food);
  const portion=createEatingSettlement(read(10),serving);
  return {portion,serving,read,index,set,full,health,windows,inventory,vitals};
}

/** @param {boolean} [enchanted] @param {'main'|'off'} [hand] @param {boolean} [full] @param {boolean} [allowWhenFull] */
function appleFixture(enchanted=false,hand='main',full=false,allowWhenFull=false){
  const f=fixture({hand,food:full?20:12}),id=enchanted?'minecraft:enchanted_golden_apple':'minecraft:golden_apple';
  const food=readBuiltinItemPrototype(id)?.components['minecraft:food'];assert.ok(food);
  const stack={id,count:2,components:[{type:'minecraft:food',value:food},{type:'minecraft:max_stack_size',value:64}]};
  const serving={...f.serving,stack,nutrition:4,canAlwaysEat:true,allowWhenFull,golden:{id,food}};
  const effects=createPlayerEffects({scope,isCurrent:()=>true,sequenceFloor:1});
  const start={...f.full(11,{[f.index]:stack}),effects:effects.snapshot()};
  const portion=createEatingSettlement(start,serving);
  /** @param {ReturnType<typeof f.read>} view */
  const observe=view=>portion.observe({...view,effects:effects.snapshot()});
  /** @param {number} sequence */
  const complete=sequence=>portion.observe({...f.read(sequence),effects:effects.snapshot(),completedUseSequence:sequence});
  /** @param {number} sequence @param {string} name @param {number} durationTicks @param {number} amplifier @param {number} [flags] */
  function add(sequence,name,durationTicks,amplifier,flags=14){
    effects.apply({sequence,effect:'minecraft:'+name,amplifier,durationTicks,flags});
    return observe(f.read(sequence));
  }
  /** @param {number} sequence */
  const consume=sequence=>observe(f.set(sequence,f.index,{...stack,count:1}));
  /** @param {number} sequence */
  const feed=sequence=>observe(f.health(sequence,16));
  return {...f,portion,serving,start,effects,complete,observe,add,consume,feed};
}

test('满饥饿仅显式允许时可用金苹果，扣料和本次全部效果足以结算，不补出健康包',()=>{
  const fixed=appleFixture(false,'main',true);
  assert.equal(fixed.portion.snapshot().reason,'fullFoodUnverifiable');
  const plain=fixture({food:20,canAlwaysEat:true});
  assert.equal(createEatingSettlement(plain.read(10),{...plain.serving,allowWhenFull:true}).snapshot().reason,
    'fullFoodUnverifiable');
  for(const enchanted of [false,true])for(const repeated of [false,true]){
    const f=appleFixture(enchanted,enchanted?'off':'main',true,true);
    assert.equal(f.portion.snapshot().reason,null);
    if(repeated)assert.equal(f.observe(f.health(12,20)).foodConfirmed,false);
    assert.equal(f.complete(13).useCompleted,true);
    if(repeated)assert.equal(f.observe(f.health(14,20)).foodConfirmed,false);
    if(!enchanted)assert.equal(servingConfirmed(f.consume(15)),false);
    f.add(16,'regeneration',enchanted?400:100,1);
    if(enchanted){f.add(17,'resistance',6000,0);f.add(18,'fire_resistance',6000,0);}
    const all=f.add(19,'absorption',2400,enchanted?3:0);
    assert.equal(servingConfirmed(all),!enchanted);
    const last=enchanted?f.consume(20):all;
    assert.equal(servingConfirmed(last),true);
    assert.deepEqual(last,{inventoryConfirmed:true,foodConfirmed:false,foodBefore:20,foodAfter:repeated?20:null,
      reason:null,useCompleted:true,effectsConfirmed:true});
  }
});

test('满饥饿时同值健康输入不能替代完成事件，饥饿下降或效果缺项也不能确认整份',()=>{
  for(const variant of ['no-event','missing','lower','unbound']){
    const f=appleFixture(false,'main',true,true);
    if(variant==='unbound')f.portion.observe({...f.read(12),effects:f.effects.snapshot(),completedUseSequence:12,completionUnbound:true});
    else if(variant!=='no-event')f.complete(12);
    f.observe(f.health(13,variant==='lower'?19:20));
    f.add(14,'regeneration',100,1);
    if(variant!=='missing')f.add(15,'absorption',2400,0);
    const data=f.consume(16);
    assert.equal(data.inventoryConfirmed,true);assert.equal(data.foodConfirmed,false);
    assert.equal(servingConfirmed(data),false,variant);
    assert.equal(servingConfirmed(f.observe(f.health(17,20))),false);
  }
  const hungry=appleFixture(false,'main',false,true);
  hungry.complete(12);hungry.add(13,'regeneration',100,1);hungry.add(14,'absorption',2400,0);
  assert.equal(servingConfirmed(hungry.consume(15)),false);
  assert.equal(servingConfirmed(hungry.feed(16)),true);
});

test('两种金苹果均须本份完成、新增全部效果、原手净消耗及健康确认，客户端倒计时不重计',()=>{
  for(const enchanted of [false,true]){
    const f=appleFixture(enchanted,enchanted?'off':'main');
    assert.equal(f.portion.snapshot().reason,null);assert.equal(f.portion.canRelease(f.start),true);
    assert.equal(f.complete(12).useCompleted,true);
    assert.equal(f.portion.canRelease({...f.read(12),effects:f.effects.snapshot()}),false);
    assert.equal(f.add(13,'regeneration',enchanted?400:100,1).effectsConfirmed,false);
    f.effects.tick();
    f.add(14,'speed',200,0);
    if(enchanted){f.add(15,'resistance',6000,0);f.add(16,'fire_resistance',6000,0);}
    const all=f.add(17,'absorption',2400,enchanted?3:0);
    assert.equal(all.effectsConfirmed,true);assert.equal(servingConfirmed(all),false);
    assert.equal(servingConfirmed(enchanted?f.feed(18):f.consume(18)),false);
    const final=enchanted?f.consume(19):f.feed(19);
    assert.equal(servingConfirmed(final),true);
    assert.deepEqual(final,{foodBefore:12,foodAfter:16,inventoryConfirmed:true,foodConfirmed:true,
      effectsConfirmed:true,useCompleted:true,reason:null});
    assert.deepEqual(f.complete(20),final);
  }
});

test('写前重验金苹果默认组件、同角色效果与饥饿缺口，移除包才解除已有状态',()=>{
  const f=appleFixture(),{start,serving}=f;
  assert.equal(createEatingSettlement(start,{...serving,golden:undefined}).snapshot().reason,'foodEffectsUnsupported');
  assert.equal(createEatingSettlement(start,{...serving,nutrition:3}).snapshot().reason,'foodEffectsUnsupported');
  const stale={...start.effects,scope:{...scope,entityRevision:2}};
  assert.equal(createEatingSettlement({...start,effects:stale},serving).snapshot().reason,'stale');
  const active=f.effects.apply({sequence:12,effect:'minecraft:regeneration',amplifier:3,durationTicks:50,flags:14});
  assert.equal(createEatingSettlement({...f.read(12),effects:active},serving).snapshot().reason,'foodEffectsActive');
  const cleared=f.effects.remove({sequence:13,effect:'minecraft:regeneration'});
  assert.equal(createEatingSettlement({...f.read(13),effects:cleared},serving).snapshot().reason,null);
  assert.equal(createEatingSettlement({...f.health(14,20),effects:cleared},serving).snapshot().reason,'fullFoodUnverifiable');
});

test('先前完成、缺少本份完成或提前到达的同类效果不能代替新使用证据',()=>{
  const f=appleFixture();
  assert.equal(f.complete(11).useCompleted,false);
  assert.equal(f.add(12,'regeneration',100,1).reason,'foodEffectsChanged');
  assert.equal(f.portion.snapshot().useCompleted,false);
  assert.equal(f.portion.canRelease({...f.read(12),effects:f.effects.snapshot()}),true);
  f.complete(13);f.add(14,'absorption',2400,0);f.consume(15);
  assert.equal(servingConfirmed(f.feed(16)),false);
  const g=appleFixture();
  g.consume(12);const incomplete=g.feed(13);
  assert.equal(incomplete.useCompleted,false);assert.equal(incomplete.inventoryConfirmed,true);
  assert.equal(incomplete.foodConfirmed,true);assert.equal(servingConfirmed(incomplete),false);
  assert.equal(g.complete(14).reason,'foodEffectsChanged');
});

test('完成事件处首次观察到的早到扣料或饥饿提升不能被后续效果认领',()=>{
  for(const earlier of ['stock','food','unchanged']){
    const f=appleFixture();
    if(earlier==='stock')f.set(12,f.index,{...f.serving.stack,count:1});
    else f.health(12,earlier==='food'?16:12);
    f.complete(13);f.add(14,'regeneration',100,1);f.add(15,'absorption',2400,0);
    if(earlier!=='stock')f.consume(16);
    if(earlier!=='food')f.feed(17);
    assert.equal(servingConfirmed(f.portion.snapshot()),earlier==='unchanged',earlier);
  }
});

test('单项效果缺失、过期、仅续期、放大器或时长不符不结算，冲突不能由后续相符效果覆盖',()=>{
  for(const phase of ['missing','removed','refresh','amplifier','duration','replace','cross']){
    const f=appleFixture();f.complete(12);
    f.add(13,'regeneration',phase==='duration'?99:100,phase==='amplifier'?257:1,phase==='refresh'?6:14);
    if(phase==='removed'){
      f.effects.remove({sequence:14,effect:'minecraft:regeneration'});f.observe(f.read(14));
    }
    if(phase!=='missing'&&phase!=='cross')f.add(15,'regeneration',100,1);
    if(phase==='cross')f.portion.observe({...f.read(16),effects:{...f.effects.snapshot(),scope:{...scope,epoch:2}}});
    if(phase!=='missing')f.add(17,'absorption',2400,0);
    f.consume(18);const final=f.feed(19);
    assert.equal(servingConfirmed(final),false,phase);
    assert.equal(final.effectsConfirmed,false,phase);
    assert.equal(final.reason,phase==='missing'?null:phase==='cross'?'stale':'foodEffectsChanged',phase);
  }
});

test('每份独立取得发送前基线，第一份库存先到，末件饥饿先到，重复回调不能跨份确认',()=>{
  const f=fixture(),first=f.portion;
  assert.equal(first.snapshot().reason,null);
  const inventory=f.set(11,39,bread(1));
  const partial={foodBefore:12,foodAfter:null,inventoryConfirmed:true,foodConfirmed:false,reason:null};
  assert.deepEqual(first.observe(inventory),partial);
  assert.deepEqual(first.observe(inventory),partial);
  assert.equal(first.canRelease(inventory),false);
  const confirmed=f.health(12,17);
  assert.deepEqual(first.observe(confirmed),{...partial,foodAfter:17,foodConfirmed:true});
  const second=createEatingSettlement(f.read(15),{...f.serving,stack:bread(1)});
  assert.deepEqual(second.observe(confirmed),{foodBefore:17,foodAfter:null,inventoryConfirmed:false,foodConfirmed:false,reason:null});
  const fed=second.observe(f.health(16,20));
  assert.deepEqual(fed,{foodBefore:17,foodAfter:20,inventoryConfirmed:false,foodConfirmed:true,reason:null});
  assert.deepEqual(second.observe(f.set(17,3,null,-2)),{...fed,inventoryConfirmed:true});
  assert.equal(first.observe(f.read(17)).foodAfter,17);
});

/** @param {'main'|'off'} hand */
function soupFixture(hand){
  const f=fixture({hand}),bowl=defaultSoupBowl();
  const soup={id:'minecraft:beetroot_soup',count:1,components:[
    {type:'minecraft:food',value:{nutrition:6,saturation:7.2000003,using_converts_to:bowl}},
    {type:'minecraft:max_stack_size',value:1}]};
  const start=f.full(11,{[f.index]:soup,9:{...bowl,count:4}});
  const serving={hand,slot:f.index,stack:soup,bowl,nutrition:6};
  return {...f,soup,bowl,start,serving,portion:createEatingSettlement(start,serving)};
}

test('单件汤在原手转为一只默认碗，原始库存和饥饿值可以任意先到',()=>{
  for(const hand of /** @type {const} */(['main','off'])){
    const f=soupFixture(hand);
    assert.equal(f.portion.snapshot().reason,null);
    assert.equal(f.portion.canRelease(f.start),true);
    const healthFirst=hand==='off';
    const first=f.portion.observe(healthFirst?f.health(12,18):f.set(12,3,f.bowl,-2));
    assert.equal(first.inventoryConfirmed,!healthFirst);assert.equal(first.foodConfirmed,healthFirst);
    assert.equal(f.portion.canRelease(f.read(12)),healthFirst);
    const final=f.portion.observe(healthFirst?f.set(13,40,f.bowl,-2):f.health(13,18));
    assert.deepEqual(final,{foodBefore:12,foodAfter:18,inventoryConfirmed:true,foodConfirmed:true,reason:null});
    assert.equal(f.portion.canRelease(f.read(13)),false);
    assert.equal(createEatingSettlement(f.start,{...f.serving,bowl:undefined}).snapshot().reason,'foodConversionUnsupported');
  }
});

test('空手、异种或改名碗、同组件碗挪位、汤移入背包均不能确认转换，单侧健康事实仍保留',()=>{
  for(const reason of ['empty','extra','changed','borrowed','relocated','different','cursor']){
    const f=soupFixture('main'),{bowl,soup,portion,index}=f;
    assert.equal(portion.observe(f.health(12,18)).foodConfirmed,true);
    const atHand=reason==='extra'?{...bowl,count:2}:
      reason==='different'?{...bowl,id:'minecraft:glass_bottle'}:
      reason==='changed'?{...bowl,components:[...bowl.components,{type:'minecraft:custom_name',value:'改名'}]}:bowl;
    /** @type {Record<number,Stack>} */
    const stacks={9:{...bowl,count:reason==='borrowed'?3:4}};
    if(reason!=='empty')stacks[index]=atHand;
    if(reason==='relocated')stacks[45]=soup;
    const view=f.full(13,stacks,reason==='cursor'?bread(1):null);
    const result=portion.observe(view);
    assert.equal(result.inventoryConfirmed,false,reason);
    assert.equal(result.foodConfirmed,true,reason);assert.ok(result.reason,reason);
    assert.equal(portion.canRelease(view),false);
    assert.equal(portion.observe(f.full(14,{[index]:bowl,9:{...bowl,count:4}})).inventoryConfirmed,false);
  }
});

test('副手使用槽 45，热栏选择独立，按有效营养和组件判定物品',()=>{
  const f=fixture({hand:'off',nutrition:2});
  f.inventory.applyHeldItemSlot({sequence:11,slot:5});
  assert.equal(f.portion.canRelease(f.read(11)),true);
  assert.equal(f.portion.observe(f.set(12,9,bread(1))).reason,null);
  assert.equal(f.portion.observe(f.set(13,40,bread(1,2),-2)).inventoryConfirmed,true);
  assert.deepEqual(f.portion.observe(f.health(14,14)),{
    foodBefore:12,foodAfter:14,inventoryConfirmed:true,foodConfirmed:true,reason:null});
});

test('默认 20、越界饥饿和未到达的健康输入不可作为基线，满饥饿普通食物不受理',()=>{
  const missing=fixture({food:null});
  assert.equal(missing.vitals.snapshot().client.food,20);
  assert.equal(missing.portion.snapshot().foodBefore,null);
  assert.equal(missing.portion.snapshot().reason,'foodUnavailable');
  for(const food of [-1,21])assert.equal(fixture({food}).portion.snapshot().reason,'foodUnavailable');
  const future=fixture();
  assert.equal(createEatingSettlement(future.read(2),future.serving).snapshot().reason,'foodUnavailable');
  assert.equal(fixture({food:20}).portion.snapshot().reason,'foodFull');
  assert.equal(fixture({nutrition:0}).portion.snapshot().reason,'unsupportedFood');
  assert.equal(fixture({food:20,canAlwaysEat:true}).portion.snapshot().reason,'fullFoodUnverifiable');
  const always=fixture({food:19,canAlwaysEat:true});
  assert.equal(always.portion.observe(always.set(11,39,bread(1))).foodConfirmed,false);
  assert.equal(always.portion.observe(always.health(12,20)).foodConfirmed,true);
});

test('全包接收线序拦截晚到的发送前状态，元数据、相同饥饿值及其他槽的更新不能确认',()=>{
  const f=fixture();
  f.vitals.applyMetadataHealth({sequence:11,health:16});
  assert.equal(f.portion.observe(f.read(11)).foodAfter,null);
  assert.equal(f.portion.observe(f.health(12,12)).foodConfirmed,false);
  assert.equal(f.portion.observe(f.set(13,8,bread(1))).inventoryConfirmed,false);
  const late={...f.read(14),health:{sequence:9,health:20,food:17,saturation:1}};
  assert.equal(f.portion.observe(late).foodConfirmed,false);
  const stale=fixture();
  stale.set(9,39,bread(1));
  const update=stale.set(11,10,bread(1,1));
  assert.equal(stale.portion.observe(update).inventoryConfirmed,false);
  assert.equal(stale.portion.observe(stale.health(12,17)).inventoryConfirmed,false);
});

test('减量后移入主背包、快捷栏或副手，都不能在健康包到达时计为消耗',()=>{
  for(const target of [9,35,36,44,45]){
    const f=fixture();
    assert.equal(f.portion.observe(f.set(11,39,bread(1))).inventoryConfirmed,true);
    assert.equal(f.portion.observe(f.set(12,target,bread(1))).inventoryConfirmed,false);
    assert.equal(f.portion.observe(f.health(13,17)).reason,'inventoryChanged');
  }
  const pickup=fixture();
  assert.equal(pickup.portion.observe(pickup.full(11,{39:bread(1),45:bread(2)})).reason,'inventoryChanged');
  const other=fixture();
  assert.equal(other.portion.observe(other.full(11,{39:bread(1),45:bread(2,1),8:bread(3)})).inventoryConfirmed,true);
  assert.equal(other.portion.observe(other.health(12,17)).foodConfirmed,true);
});

test('原槽没变、组件替换、数量多减、转移到光标或他槽先增加均排除结算',()=>{
  const elsewhere=fixture();
  const before=elsewhere.full(11,{39:bread(2),9:bread(1)});
  const portion=createEatingSettlement(before,elsewhere.serving);
  assert.equal(portion.observe(elsewhere.set(12,9,null)).inventoryConfirmed,false);
  assert.equal(portion.observe(elsewhere.health(13,17)).reason,'inventoryChanged');
  for(const stack of [null,bread(3),bread(1,4),bread(2,4)]){
    const f=fixture();
    assert.equal(f.portion.observe(f.set(11,39,stack)).reason,'handChanged');
    assert.equal(f.portion.canRelease(f.set(12,39,bread(2))),false);
  }
  const cursor=fixture();
  assert.equal(cursor.portion.observe(cursor.set(11,39,bread(1))).inventoryConfirmed,true);
  assert.equal(cursor.portion.observe(cursor.set(12,-1,bread(1),-1)).reason,'cursorOccupied');
  assert.equal(cursor.portion.snapshot().inventoryConfirmed,false);
  assert.equal(createEatingSettlement(cursor.read(12),cursor.serving).snapshot().reason,'cursorOccupied');
  const pickup=fixture();
  assert.equal(pickup.portion.observe(pickup.set(11,45,bread(1))).reason,'inventoryChanged');
  assert.equal(pickup.portion.observe(pickup.set(12,39,bread(1))).inventoryConfirmed,false);
});

test('自然掉饥饿或营养不符不能被迟到输入改成成功，仍可释放原手',()=>{
  for(const food of [11,13,16,18,20]){
    const f=fixture(),changed=f.health(11,food);
    assert.deepEqual(f.portion.observe(changed),{
      foodBefore:12,foodAfter:food,foodConfirmed:false,inventoryConfirmed:false,reason:'foodChanged'});
    assert.equal(f.portion.canRelease(changed),true);
    assert.equal(f.portion.observe(f.health(12,17)).foodConfirmed,false);
    assert.equal(f.portion.canRelease(f.set(13,39,bread(1))),false);
  }
  const oneSide=fixture();
  oneSide.portion.observe(oneSide.set(11,39,bread(1)));
  assert.deepEqual(oneSide.portion.observe(oneSide.health(12,16)),{
    foodBefore:12,foodAfter:16,inventoryConfirmed:true,foodConfirmed:false,reason:'foodChanged'});
  const drop=fixture({food:19});
  assert.equal(drop.portion.observe(drop.health(11,20)).foodConfirmed,true);
  assert.equal(drop.portion.observe(drop.health(12,19)).reason,'foodChanged');
  assert.equal(drop.portion.observe(drop.health(13,20)).foodConfirmed,false);
});

test('健康输入先冲突仍保留同一份的原槽净减，冲突侧迟到的匹配值不得补成成功',()=>{
  for(const food of [11,16,21]){
    const f=fixture();
    const reason=food===21?'foodUnavailable':'foodChanged';
    assert.equal(f.portion.observe(f.health(11,food)).reason,reason);
    const result=f.portion.observe(f.set(12,39,bread(1)));
    assert.deepEqual(result,{foodBefore:12,foodAfter:food===21?null:food,
      inventoryConfirmed:true,foodConfirmed:false,reason});
    assert.deepEqual(f.portion.observe(f.health(13,17)),result);
    assert.equal(f.portion.canRelease(f.read(13)),false);
  }
});

test('库存冲突后保留独立的健康事实，拾取回退及光标清空不能重新确认减量',()=>{
  for(const cursor of [false,true]){
    const f=fixture();
    const reason=cursor?'cursorOccupied':'inventoryChanged';
    const first=cursor?f.set(11,-1,bread(1),-1):f.set(11,9,bread(1));
    assert.equal(f.portion.observe(first).reason,reason);
    const result=f.portion.observe(f.health(12,17));
    assert.deepEqual(result,{foodBefore:12,foodAfter:17,inventoryConfirmed:false,foodConfirmed:true,reason});
    assert.deepEqual(f.portion.observe(f.full(13,{39:bread(1)})),result);
  }
});

test('单侧冲突后若人、手、原物品或窗口变化，另一侧也不再接收后续事实',()=>{
  for(const change of ['session','selection','item','window']){
    const f=fixture();
    const mismatch=f.portion.observe(f.health(11,16));
    let view=f.read(12);
    if(change==='session')view={...view,inventory:{...view.inventory,scope:{...scope,epoch:2}}};
    if(change==='selection'){
      f.inventory.applyHeldItemSlot({sequence:12,slot:4});
      view=f.read(12);
    }
    if(change==='item')view=f.set(12,39,bread(2,1));
    if(change==='window')view={...view,windows:{...view.windows,generation:1}};
    f.portion.observe(view);
    if(change==='selection')f.inventory.applyHeldItemSlot({sequence:13,slot:3});
    assert.deepEqual(f.portion.observe(f.set(14,39,bread(1))),mismatch);
  }
  const g=fixture();
  const mismatch=g.portion.observe(g.set(11,9,bread(1)));
  g.portion.observe(g.set(12,39,bread(2,1)));
  assert.deepEqual(g.portion.observe(g.health(13,17)),mismatch);
});

test('换手后再换回、窗口开关后代次已变，原请求不得确认或释放',()=>{
  const f=fixture();
  f.set(10,40,bread(2));
  f.inventory.applyHeldItemSlot({sequence:11,slot:4});
  assert.equal(createEatingSettlement(f.read(11),f.serving).snapshot().reason,'handChanged');
  assert.equal(f.portion.observe(f.read(11)).reason,'handChanged');
  f.inventory.applyHeldItemSlot({sequence:12,slot:3});
  assert.equal(f.portion.canRelease(f.read(12)),false);
  const w=fixture();
  w.windows.open({sequence:11,windowId:1,kind:'menu',menuType:'minecraft:generic_9x1',columns:null,entityId:null,title:null});
  assert.equal(createEatingSettlement(w.read(11),w.serving).snapshot().reason,'externalWindowActive');
  w.windows.close({sequence:12,windowId:1});
  assert.equal(w.portion.observe(w.read(12)).reason,'stale');
  assert.equal(w.portion.canRelease(w.read(12)),false);
});

test('会话、连接、配置、维度或实体任一改变，不跨代次累计，保留已观察的单侧事实',()=>{
  const reconnected=fixture(),fresh=reconnected.read(3);
  assert.equal(reconnected.portion.observe({...fresh,inventory:{...fresh.inventory,scope:{...scope,epoch:2}}}).reason,'stale');
  assert.equal(reconnected.portion.canRelease(reconnected.read(11)),false);
  for(const difference of [{sessionRef:'other'},{epoch:2},{configurationEpoch:2},{dimensionEpoch:2},{entityRevision:2}]){
    const f=fixture();
    f.portion.observe(f.health(11,17));
    const after=f.set(12,39,bread(1)),next={...scope,...difference};
    const foreign={...after,inventory:{...after.inventory,scope:next},windows:{...after.windows,scope:next}};
    assert.deepEqual(f.portion.observe(foreign),{
      foodBefore:12,foodAfter:17,inventoryConfirmed:false,foodConfirmed:true,reason:'stale'});
    assert.equal(f.portion.canRelease(foreign),false);
  }
});
