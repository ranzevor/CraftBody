import test from 'node:test';
import assert from 'node:assert/strict';
import { chooseFood, prepareFood, prepareHand } from '../src/inventory/eating.js';
import { chooseLauncher, createLauncherHand } from '../src/inventory/rangedHand.js';
import { defaultPlayerStack } from '../src/bootstrap/defaultItemStack.js';
import { defaultSoupBowl } from '../src/bootstrap/eatingControl.js';
import { planEquipment, equipmentTransactionSlot } from '../src/inventory/equipment.js';
import { createInventoryTransactions, predictInventoryPickup } from '../src/inventory/inventoryTransactions.js';
import { inventoryStackState } from '../src/inventory/inventoryItem.js';
import { playerWindowLayout } from '../src/inventory/windowLayout.js';
import { createActionResult } from '../src/contracts/action-result.js';
import { readBuiltinItemPrototype } from '../src/rules/itemRules.js';
import { createPlayerEffects } from '../src/world/playerEffects.js';
import { FakeClock } from './helpers/fakeClock.js';

/** @typedef {import('../src/contracts/inventory-transaction.js').InventoryStack} Stack */
/** @typedef {import('../src/contracts/inventory-transaction.js').InventoryStackState} State */
/** @typedef {import('../src/contracts/inventory-transaction.js').InventoryTransactionSnapshot} Snapshot */
/** @typedef {import('../src/contracts/player-inventory.js').InventorySlot} Slot */
/** @typedef {import('../src/contracts/player-inventory.js').HotbarSelection} Selection */
/** @typedef {import('../src/contracts/eating.js').EatRequest} Request */
const scope={sessionRef:'eating',epoch:1,configurationEpoch:1,dimensionEpoch:1,entityRevision:1};
const standard={nutrition:5,saturation:6};

/** @param {number} count @param {unknown} [food] @param {string} [id] @returns {Stack} */
function stack(count,food=standard,id='minecraft:bread'){
  return {id,count,components:[{type:'minecraft:max_stack_size',value:64},
    ...(food===null?[]:[{type:'minecraft:food',value:food}])]};
}
/** @param {number} index @param {Stack|null} value @param {number} [sequence] @returns {Slot} */
function slot(index,value,sequence=1){
  return {kind:value?'resolved':'empty',value,reason:null,source:{sequence,slot:index,kind:'setSlot',windowId:0,stateId:sequence}};
}
/** @param {Record<number,Stack>} entries @returns {Snapshot} */
function snapshot(entries){
  return {scope,windowId:0,generation:0,stateId:1,lastSequence:1,lastFullSequence:1,layout:playerWindowLayout,
    slots:Array.from({length:46},(_,index)=>slot(index,entries[index]??null)),cursor:slot(-1,null)};
}
/** @type {Selection} */
const initial={scope,selected:0,source:'initial',lastServerInput:null};

test('进食依赖实时有效组件，完整匹配指定值，食物名称和原型都不能取代差量',()=>{
  const bread=readBuiltinItemPrototype('minecraft:bread');
  assert.equal(bread?.networkId,855);
  assert.deepEqual(bread?.components['minecraft:food'],standard);
  const changed={nutrition:2,saturation:1,eat_seconds:0.8,can_always_eat:true,effects:[],using_converts_to:null};
  const before=snapshot({36:{...stack(3,null),patch:[{type:'minecraft:food',removed:true}]},
    9:stack(2,changed),10:stack(1)});
  const found=chooseFood({item:'bread',components:{'minecraft:food':changed}},before,initial,12);
  assert.ok(found.ok);
  assert.deepEqual([found.choice.from,found.choice.nutrition,found.choice.saturation,found.choice.eatSeconds,found.choice.canAlwaysEat],
    [9,2,1,0.8,true]);
  const exact=chooseFood({item:'minecraft:bread',components:{'minecraft:food':{saturation:6,nutrition:5}}},before,initial,12);
  assert.ok(exact.ok);assert.equal(exact.choice.from,10);
  assert.deepEqual(chooseFood({from:9,components:{'minecraft:food':{nutrition:2,saturation:1}}},before,initial,12),
    {ok:false,reason:'foodComponentsMismatch'});
  assert.deepEqual(chooseFood({item:'bread',from:36},before,initial,12),{ok:false,reason:'unsupportedFood'});
  assert.deepEqual(chooseFood({from:10},before,initial,20),{ok:false,reason:'foodFull'});
  assert.deepEqual(chooseFood({from:9},before,initial,20),{ok:false,reason:'fullFoodUnverifiable'});
  assert.deepEqual(chooseFood({item:'apple'},before,initial,12),{ok:false,reason:'foodNotFound'});
});

test('两种金苹果必须按名称指定，默认食物与网络显式默认值等价，任何特效变体都不入选',()=>{
  for(const name of ['golden_apple','enchanted_golden_apple']){
    const id='minecraft:'+name,food=readBuiltinItemPrototype(id)?.components['minecraft:food'];
    assert.ok(food);
    const effects=createPlayerEffects({scope,isCurrent:()=>true,sequenceFloor:0});
    const current=()=>({id,food,effects:effects.snapshot()});
    const set=/** @type {{effect:{id:string,amplifier?:number,duration:number}}[]} */(food.effects);
    const explicit={...food,saturation:Math.fround(9.6),eat_seconds:Math.fround(1.6),using_converts_to:null,
      effects:set.map(({effect})=>({probability:1,effect:{amplifier:0,ambient:false,show_particles:true,hidden_effect:null,...effect}}))};
    const before=snapshot({36:stack(2,explicit,id),9:stack(1)});
    for(const item of [name,id]){
      const found=chooseFood({item,components:{'minecraft:food':food}},before,initial,15,undefined,undefined,current());
      assert.ok(found.ok);assert.equal(found.choice.from,36);assert.equal(found.choice.golden?.id,id);
    }
    const automatic=chooseFood({},before,initial,15,undefined,undefined,current());
    assert.ok(automatic.ok);assert.equal(automatic.choice.from,9);
    for(const request of [{from:36},{components:{'minecraft:food':food}}])
      assert.equal(chooseFood(request,before,initial,15,undefined,undefined,current()).ok,false);
    assert.deepEqual(chooseFood({item:id},before,initial,20,undefined,undefined,current()),{ok:false,reason:'fullFoodUnverifiable'});
    for(const change of [{effects:[]},{effects:set.slice(1)},{effects:[...set,set[0]]},{effects:[...set].reverse()},
      {effects:[{...set[0],probability:0.5},...set.slice(1)]},
      {effects:[{effect:{...set[0].effect,duration:1}},...set.slice(1)]},
      {saturation:9},{nutrition:2},{can_always_eat:false},{eat_seconds:1},{using_converts_to:{id:'minecraft:bowl'}}]){
      const variant=snapshot({36:stack(1,{...food,...change},id)});
      assert.deepEqual(chooseFood({item:id},variant,initial,12,undefined,undefined,current()),{ok:false,reason:'foodEffectsUnsupported'});
      assert.equal(chooseFood({},variant,initial,12).ok,false);
    }
    const active=set.at(-1)?.effect.id;assert.ok(active);
    effects.apply({sequence:1,effect:active,amplifier:0,durationTicks:1,flags:14});effects.tick();
    assert.deepEqual(chooseFood({item:id},before,initial,12,undefined,undefined,current()),{ok:false,reason:'foodEffectsActive'});
    effects.remove({sequence:2,effect:active});
    assert.equal(chooseFood({item:id},before,initial,12,undefined,undefined,current()).ok,true);
  }
});

test('金苹果专用条件不放行其他带状态效果的食物',()=>{
  const golden={id:'minecraft:golden_apple',food:readBuiltinItemPrototype('minecraft:golden_apple')?.components['minecraft:food'],
    effects:createPlayerEffects({scope,isCurrent:()=>true,sequenceFloor:0}).snapshot()};
  for(const name of ['chicken','rotten_flesh','pufferfish','spider_eye','poisonous_potato']){
    const id='minecraft:'+name,food=readBuiltinItemPrototype(id)?.components['minecraft:food'];assert.ok(food);
    const before=snapshot({36:stack(1,food,id)});
    assert.deepEqual(chooseFood({item:id},before,initial,14,undefined,undefined,golden),{ok:false,reason:'foodEffectsUnsupported'});
  }
});

test('自动选食跳过效果、转换容器和具名特殊行为，即使其 food 组件与面包相同',()=>{
  const before=snapshot({36:stack(1,{...standard,effects:[{probability:0.3}]}),45:stack(1,{...standard,using_converts_to:{id:'minecraft:bowl'}}),
    9:stack(1,standard,'minecraft:chorus_fruit'),10:stack(1,standard,'minecraft:honey_bottle'),
    11:stack(1,standard,'minecraft:ominous_bottle'),12:stack(1,standard,'minecraft:suspicious_stew'),
    13:stack(1,standard,'minecraft:ender_pearl'),14:stack(1,{nutrition:1,saturation:0.6,eat_seconds:0.8},'minecraft:dried_kelp')});
  const found=chooseFood({},before,initial,16);
  assert.ok(found.ok);assert.equal(found.choice.from,14);assert.equal(found.choice.eatSeconds,0.8);
  assert.deepEqual(chooseFood({from:36},before,initial,16),{ok:false,reason:'foodEffectsUnsupported'});
  assert.deepEqual(chooseFood({from:45},before,initial,16),{ok:false,reason:'foodConversionUnsupported'});
  for(let from=9;from<=13;from++)assert.deepEqual(chooseFood({from},before,initial,16),{ok:false,reason:'unsupportedFood'});
  for(const food of [{nutrition:0,saturation:1},{...standard,saturation:NaN},{...standard,eat_seconds:0}]){
    assert.deepEqual(chooseFood({item:'bread'},snapshot({36:stack(1,food)}),initial,16),{ok:false,reason:'unsupportedFood'});
  }
});

/** @param {string} [item] @param {unknown} [converted] @param {number} [maximum] @returns {Stack} */
function soup(item='mushroom_stew',converted=defaultSoupBowl(),maximum=1){
  const id='minecraft:'+item,food=readBuiltinItemPrototype(id)?.components['minecraft:food'];
  return {id,count:1,components:[{type:'minecraft:max_stack_size',value:maximum},
    {type:'minecraft:food',value:{...food,using_converts_to:converted}}]};
}

test('仅明确的三种单件汤可回收默认碗，公开组件中的碗按完整原型匹配',()=>{
  const bowl=defaultSoupBowl();
  assert.equal(bowl.id,'minecraft:bowl');assert.equal(bowl.count,1);
  assert.ok(bowl.components.some(entry=>entry.type==='minecraft:max_stack_size'&&entry.value===64));
  for(const item of ['mushroom_stew','rabbit_stew','beetroot_soup']){
    const serving=soup(item),before=snapshot({9:serving});
    const food=readBuiltinItemPrototype(serving.id)?.components['minecraft:food'];
    const components={'minecraft:food':food};
    for(const request of [{},{from:9},{components}])
      assert.deepEqual(chooseFood(request,before,initial,7,undefined,bowl),{ok:false,reason:'foodConversionUnsupported'});
    for(const id of [item,serving.id]){
      const result=chooseFood({item:id,components,from:9},before,initial,7,undefined,bowl);
      assert.ok(result.ok);assert.equal(result.choice.nutrition,food.nutrition);assert.deepEqual(result.choice.bowl,bowl);
    }
    assert.deepEqual(chooseFood({item},before,initial,7),{ok:false,reason:'foodConversionUnsupported'});
    const wrong={'minecraft:food':{...food,using_converts_to:{id:'minecraft:glass_bottle'}}};
    assert.deepEqual(chooseFood({item,components:wrong},before,initial,7,undefined,bowl),{ok:false,reason:'foodComponentsMismatch'});
    assert.deepEqual(chooseFood({item},before,initial,20,undefined,bowl),{ok:false,reason:'foodFull'});
  }
  const custom={...bowl,components:[...bowl.components,{type:'minecraft:custom_name',value:'不同碗'}]};
  for(const serving of [soup(undefined,custom),soup(undefined,null),soup(undefined,{...bowl,count:2}),
    soup(undefined,{...bowl,id:'minecraft:glass_bottle'}),soup(undefined,bowl,16),{...soup(),count:2}]){
    const result=chooseFood({item:'mushroom_stew'},snapshot({9:serving}),initial,8,undefined,bowl);
    assert.deepEqual(result,{ok:false,reason:'foodConversionUnsupported'});
  }
  const suspicious=soup('suspicious_stew');
  assert.deepEqual(chooseFood({item:suspicious.id},snapshot({9:suspicious}),initial,8,undefined,bowl),{ok:false,reason:'unsupportedFood'});
});

test('组件限定沿用库存等价规则，附魔条目次序变化不改变身份，等级变化不再匹配',()=>{
  const levels=[{id:'minecraft:efficiency',level:2},{id:'minecraft:fortune',level:1}];
  const food=stack(1),before=snapshot({9:{...food,components:[...food.components,
    {type:'minecraft:enchantments',value:{levels,showInTooltip:true}}]}});
  const matching={'minecraft:enchantments':{levels:[...levels].reverse(),showInTooltip:true}};
  assert.equal(chooseFood({components:matching},before,initial,12).ok,true);
  const changed={'minecraft:enchantments':{levels:[levels[0],{...levels[1],level:2}],showInTooltip:true}};
  assert.deepEqual(chooseFood({components:changed},before,initial,12),{ok:false,reason:'foodComponentsMismatch'});
});

test('同名食物存在多种组件时优先满足完整目标，指定槽和单份仍按原优先级取用',()=>{
  const variant={nutrition:4,saturation:3};
  const state=snapshot({36:stack(1),37:stack(1,variant),9:stack(1,variant)});
  for(const [input,expected] of /** @type {const} */([
    [{item:'bread',count:2},37],[{item:'bread',targetFood:18},37],
    [{count:2},37],[{targetFood:18},37],[{targetFood:17},36],
    [{item:'bread',count:2,from:36},36],[{item:'bread'},36],[{item:'bread',targetFood:17},36],
    [{item:'bread',count:2,components:{'minecraft:food':standard}},36]
  ])){
    const result=chooseFood(input,state,initial,12);assert.ok(result.ok);assert.equal(result.choice.from,expected);
  }
});

test('不同食物可组合达标，先吃饱时不能完成的份数优先选用低营养食物',()=>{
  const one=stack(1,{nutrition:1,saturation:0.5},'minecraft:apple');
  const choice=chooseFood({count:2},snapshot({36:stack(1),9:one}),initial,17);
  assert.ok(choice.ok);assert.equal(choice.choice.from,9);
  const mixed=snapshot({36:stack(1,{nutrition:2,saturation:2}),37:stack(1),9:one});
  const target=chooseFood({targetFood:18},mixed,initial,12);
  assert.ok(target.ok);assert.equal(target.choice.from,37);
  const exact=chooseFood({from:36,count:2},mixed,initial,17);
  assert.ok(exact.ok);assert.equal(exact.choice.from,36);
});

test('只用玩家的 9 至 45 槽，全量净变化和光标可核对后才允许准备',()=>{
  const state=snapshot({8:stack(1),45:stack(2)});
  assert.deepEqual(chooseFood({},snapshot({8:stack(1)}),initial,14),{ok:false,reason:'foodNotFound'});
  const found=chooseFood({},state,initial,14);
  assert.ok(found.ok);assert.equal(found.choice.hand,'off');assert.equal(found.choice.slot,45);
  const uncertain={...initial,selected:null,source:/** @type {const} */('uncertain')};
  assert.equal(chooseFood({hand:'off'},state,uncertain,14).ok,true);
  assert.deepEqual(chooseFood({hand:'main'},state,uncertain,14),{ok:false,reason:'selectionUnknown'});
  assert.deepEqual(chooseFood({from:37},state,initial,14),{ok:false,reason:'foodNotFound'});
  assert.deepEqual(chooseFood({},{...state,lastFullSequence:null},initial,14),{ok:false,reason:'inventoryUnavailable'});
  assert.deepEqual(chooseFood({},{...state,windowId:3},initial,14),{ok:false,reason:'externalWindowActive'});
  assert.deepEqual(chooseFood({},{...state,cursor:slot(-1,stack(1))},initial,14),{ok:false,reason:'cursorOccupied'});
  assert.deepEqual(chooseFood({},state,initial,NaN),{ok:false,reason:'foodUnavailable'});
  const slots=[...state.slots];slots[44]=null;
  assert.deepEqual(chooseFood({},{...state,slots},initial,14),{ok:false,reason:'itemStackUnavailable'});
});

/** 复用装备规划、点击、光标与恢复事务，模拟每次点击独立收到槽位和光标结果。
 * @param {Record<number,Stack>} entries */
function fixture(entries,/** @type {Selection} */ prior={...initial,source:'server'}){
  let state=snapshot(entries),selection=prior;
  const clock=new FakeClock(),controller=new AbortController();
  const context={...scope,executionGeneration:1,contextRef:'ctx',operationRef:'op',parentContextRef:null,
    authorizationScope:{botRef:'food',permissions:['window','equipment','itemUse']},clock,signal:controller.signal,
    deadlineMonoMs:5000,operationDeadlineMonoMs:5000};
  /** @type {import('../src/contracts/kernel.js').ControlLease} */
  const lease={...scope,executionGeneration:1,leaseRef:'lease',ownerOperationRef:'op',resources:['hand','window','equipment'],
    leaseRevision:1,expiresAtMonoMs:5000,state:'granted'};
  /** @type {number[]} */const clicks=[];
  /** @type {number[]} */const selections=[];
  /** @type {import('../src/contracts/inventory-transaction.js').EquipmentAccess|undefined} */let access;
  /** @param {State} cell */
  const value=cell=>cell.stack?{...cell.stack,count:cell.count}:null;
  const transactions=createInventoryTransactions({
    snapshot:()=>state,validate:()=>({valid:true}),
    recovery:{prepare:()=>({}),prepareSwap:()=>({}),validate:()=>({valid:true}),release:()=>{},send:async()=>{throw new Error('光标应已收回');}},
    sendClick:async(command,owner,_lease,fence)=>{
      assert.equal(owner,context);assert.equal(fence.beforeSend(),true);
      const next=predictInventoryPickup(state,command.slot,command.button,access),slots=[...state.slots],revision=state.lastSequence+1;
      clicks.push(command.slot);
      slots[command.slot]=slot(command.slot,value(next.slot),revision);
      state={...state,slots,stateId:revision,lastSequence:revision+1,cursor:slot(-1,value(next.cursor),revision+1)};
      return {status:'sent'};
    }
  });
  /** @type {import('../src/inventory/eating.js').FoodPorts} */
  const ports={
    snapshot:()=>state,selection:()=>selection,
    selectHotbar:async(index,owner)=>{
      assert.equal(owner,context);
      selections.push(index);selection={...selection,selected:index,source:'sent'};
      return {status:'selected',selectedHotbarSlot:index,sentToServer:true,serverCorrectionSlot:null};
    },
    changeEquipment:async(kind,input,owner)=>{
      assert.equal(owner,context);
      const plan=planEquipment(kind,input,state,selection.selected,()=>null);
      assert.equal(plan.reason,null);
      const index=plan.name==='main'?36+Number(selection.selected):45;
      access={slot:equipmentTransactionSlot(plan,index),armor:false,current:()=>true,mayPlace:()=>true,mayTake:()=>true};
      for(const {from,to,count,kind} of plan.steps){
        const swap=kind==='swap',request=swap?{from,to}:{from,to,count};
        /** @type {import('../src/contracts/inventory-transaction.js').InventorySwapRecoveryPreparation|import('../src/contracts/inventory-transaction.js').InventoryRecoveryPreparation} */
        const prepared=swap?transactions.prepareSwapRecovery(request,context,lease,access):transactions.prepareRecovery(request,context,lease,access);
        assert.equal(prepared.status,'prepared');
        const result=await (swap?transactions.swapStacks(request,context,lease):transactions.moveStack(request,context,lease));
        assert.equal(result.status,'completed');
        assert.equal(transactions.finishRecovery(prepared.claim,context).status,'settled');
      }
      return createActionResult('achieved',{});
    }
  };
  /** @param {number} index @param {Stack|null} item */
  function replace(index,item){
    const slots=[...state.slots],sequence=state.lastSequence+1;
    slots[index]=slot(index,item,sequence);
    state={...state,slots,lastSequence:sequence,stateId:sequence};
  }
  /** @param {Request} request */
  function choose(request){
    const found=chooseFood(request,state,selection,12);
    assert.ok(found.ok);
    return found.choice;
  }
  return {choose,ports,context,clicks,selections,replace,controller,clock,
    read:(/** @type {number} */index)=>inventoryStackState(state.slots[index]).stack,
    invalidate:()=>{state={...state,generation:state.generation+1};}};
}

test('仅副手有面包，指定主手时通过装备事务转移或交换，食用后还原余量和原装备',async()=>{
  for(const original of [null,stack(2,null,'minecraft:stick')]){
    /** @type {Record<number,Stack>} */const entries={45:stack(2)};
    if(original)entries[36]=original;
    const f=fixture(entries,initial);
    const choice=f.choose({hand:'main',item:'bread'});
    assert.equal(choice.from,45);assert.equal(choice.slot,36);
    assert.throws(()=>predictInventoryPickup(f.ports.snapshot(),45,0),/专用库存操作/);
    const result=await prepareFood(choice,f.ports,f.context);
    assert.ok(result.ok);
    assert.deepEqual(f.selections,[0]);assert.deepEqual(f.clicks,original?[45,36,45]:[45,36]);
    assert.deepEqual(f.read(36),stack(2));assert.deepEqual(f.read(45),original);
    f.replace(36,stack(1));
    assert.equal(await result.restore(1),'selectionUnknown');
    assert.deepEqual(f.selections,[0]);
    assert.deepEqual(f.read(36),original);assert.deepEqual(f.read(45),stack(1));
    assert.equal(f.ports.snapshot().cursor?.kind,'empty');assert.equal(f.clock.pendingCount,0);
  }
});

test('移入单件汤后将返回碗收回原槽，恢复空手、原装备和快捷栏，未发送时只归还原汤',async()=>{
  const bowl=defaultSoupBowl(),serving=soup(),stick=stack(3,null,'minecraft:stick');
  for(const [from,hand,original] of /** @type {const} */([
    [9,'main',null],[9,'main',stick],[9,'off',null],[9,'off',stick],[45,'main',null],[45,'main',stick],
    [44,'main',stick],[45,'off',null],[36,'main',null]
  ])){
    const held=hand==='off'?45:36;
    for(const consumed of [0,1]){
      const f=fixture({...(original?{[held]:original}:{}),[from]:serving});
      const found=chooseFood({from,hand,item:serving.id},f.ports.snapshot(),f.ports.selection(),10,undefined,bowl);
      assert.ok(found.ok);
      const prepared=await prepareFood(found.choice,f.ports,f.context);
      assert.ok(prepared.ok);
      if(found.choice.slot!==from)assert.equal(prepared.needsRestore,true);
      assert.deepEqual(f.read(found.choice.slot),serving);
      if(consumed)f.replace(found.choice.slot,bowl);
      assert.equal(await prepared.restore(consumed),null);
      assert.deepEqual(f.read(from),consumed?bowl:serving);
      if(held!==from)assert.deepEqual(f.read(held),original);
      assert.equal(f.ports.selection().selected,0);
      assert.equal(f.ports.snapshot().cursor?.kind,'empty');
    }
  }
});

test('同手原有一摞碗时避开合堆，指定副手或没有空闲热栏时在使用前拒绝',async()=>{
  const bowl=defaultSoupBowl(),stacked={...bowl,count:4},serving=soup();
  const f=fixture({9:serving,36:stacked,45:stacked});
  const found=chooseFood({item:serving.id,hand:'main'},f.ports.snapshot(),f.ports.selection(),10,undefined,bowl);
  assert.ok(found.ok);assert.equal(found.choice.slot,37);
  const prepared=await prepareFood(found.choice,f.ports,f.context);
  assert.ok(prepared.ok);f.replace(37,bowl);
  assert.equal(await prepared.restore(1),null);
  assert.deepEqual(f.read(9),bowl);assert.deepEqual(f.read(36),stacked);assert.deepEqual(f.read(45),stacked);
  assert.equal(f.read(37),null);assert.deepEqual(f.selections,[1,0]);
  const full=snapshot({...Object.fromEntries(Array.from({length:10},(_,i)=>[36+i,stacked])),9:serving});
  for(const hand of /** @type {const} */(['main','off'])){
    assert.deepEqual(chooseFood({item:serving.id,from:9,hand},full,initial,9,undefined,bowl),
      {ok:false,reason:'foodSourceConflict'});
  }
});

test('初始主手可显式选槽，只有真实已知的原选择才能切回，副手独立使用',async()=>{
  for(const source of /** @type {const} */(['initial','server','sent']))for(const index of [36,44,45]){
    const f=fixture({[index]:stack(1)},{...initial,source}),choice=f.choose({from:index});
    const result=await prepareFood(choice,f.ports,f.context);
    const unknown=source==='initial'&&index!==45;
    const writes=unknown||index===44?[index-36]:[];
    assert.ok(result.ok);assert.deepEqual(f.selections,writes);assert.deepEqual(f.clicks,[]);
    assert.equal(result.needsRestore,writes.length>0);
    f.replace(index,null);
    assert.equal(await result.restore(1),unknown?'selectionUnknown':null);
    assert.equal(f.ports.selection().selected,unknown?index-36:0);
    assert.deepEqual(f.selections,!unknown&&index===44?[8,0]:writes);
  }
});

test('收弓时归还原物，未同步的默认 0 不得作为原主手或切回目标',async()=>{
  const bow=defaultPlayerStack('minecraft:bow'),ammo=defaultPlayerStack('minecraft:arrow');
  assert.ok(bow&&ammo);
  for(const source of /** @type {const} */(['initial','server','sent']))for(const from of [36,37,9]){
    const old=stack(2,null,'minecraft:stick');
    const f=fixture({36:old,[from]:bow,12:ammo},{...initial,source});
    const found=chooseLauncher({item:bow.id,from},f.ports.snapshot(),f.ports.selection(),bow,ammo);
    assert.ok(found.ok);
    const prepared=await prepareHand(found.equipment.choice,f.ports,f.context);
    assert.ok(prepared.ok&&prepared.restoreLauncher);
    const hand=createLauncherHand(found.equipment,f.ports.snapshot());
    assert.ok(hand.ok);
    const proof=hand.receipt(f.ports.selection());assert.ok(proof);
    assert.equal(await prepared.restoreLauncher(f.context,proof),source==='initial'?'selectionUnknown':null);
    assert.deepEqual(f.selections,source==='initial'?[from===37?1:0]:from===37?[1,0]:[]);
    assert.deepEqual(f.read(from),bow);assert.deepEqual(f.read(12),ammo);
    if(from!==36)assert.deepEqual(f.read(36),old);
  }
});

test('精确来源遇到同组件另一栈，主手切槽、副手暂存，不能误用原手物品',async()=>{
  for(const hand of /** @type {const} */(['main','off'])){
    const held=hand==='main'?36:45,f=fixture({9:stack(2),[held]:stack(4)});
    const choice=f.choose({from:9,hand});
    const result=await prepareFood(choice,f.ports,f.context);
    assert.ok(result.ok);assert.equal(f.read(choice.slot)?.count,2);assert.equal(f.read(9),null);
    f.replace(choice.slot,stack(1));
    assert.equal(await result.restore(1),null);
    assert.equal(f.read(held)?.count,4);assert.equal(f.read(9)?.count,1);assert.equal(f.read(10),null);
    assert.equal(f.ports.selection().selected,0);
  }
  const all=Object.fromEntries(Array.from({length:37},(_,i)=>[9+i,stack(1)]));
  assert.deepEqual(chooseFood({from:9,hand:'off'},snapshot(all),initial,12),{ok:false,reason:'foodSourceConflict'});
  for(const hand of /** @type {const} */(['main','off'])){
    const other=stack(7,null,'minecraft:stick'),f=fixture({...all,10:other});
    const choice=f.choose({from:9,hand});
    const result=await prepareFood(choice,f.ports,f.context);
    assert.ok(result.ok);assert.equal(choice.spare,10);assert.deepEqual(f.read(9),other);
    f.replace(choice.slot,null);
    assert.equal(await result.restore(1),null);
    assert.equal(f.read(9),null);assert.deepEqual(f.read(choice.slot),stack(1));assert.deepEqual(f.read(10),other);
  }
});

test('主手收纳袋不参与普通物品互换，只临时使用其他空快捷栏',async()=>{
  const bundle=stack(1,null,'minecraft:bundle'),f=fixture({9:stack(1),36:bundle});
  const choice=f.choose({from:9,hand:'main'});
  const result=await prepareFood(choice,f.ports,f.context);
  assert.ok(result.ok);
  assert.equal(choice.slot,37);assert.deepEqual(f.clicks,[9,37]);
  f.replace(37,null);
  assert.equal(await result.restore(1),null);
  assert.deepEqual(f.selections,[1,0]);assert.deepEqual(f.read(36),bundle);
});

test('未指定手且主手没有空位暂存同组件食物时可用副手，锁定主手仍拒绝',async()=>{
  const full=Object.fromEntries(Array.from({length:36},(_,i)=>[9+i,stack(2)]));
  const f=fixture(full);
  assert.deepEqual(chooseFood({from:9,hand:'main'},f.ports.snapshot(),initial,12),{ok:false,reason:'foodSourceConflict'});
  const choice=f.choose({from:9});
  assert.equal(choice.hand,'off');assert.equal(choice.slot,45);
  const prepared=await prepareFood(choice,f.ports,f.context);
  assert.ok(prepared.ok);
  assert.equal(f.read(9),null);assert.deepEqual(f.read(45),stack(2));
  f.replace(45,stack(1));
  assert.equal(await prepared.restore(1),null);
  assert.deepEqual(f.read(9),stack(1));assert.equal(f.read(45),null);
  assert.deepEqual(f.read(36),stack(2));assert.deepEqual(f.selections,[]);
});

test('空副手接收最后一份食物无需补做恢复，有余量或替换装备时仍需归还',async()=>{
  for(const [count,displaced] of /** @type {const} */([[1,false],[2,false],[1,true]])){
    const f=fixture(displaced?{9:stack(count),45:stack(2,null,'minecraft:stick')}:{9:stack(count)});
    const prepared=await prepareFood(f.choose({from:9,hand:'off'}),f.ports,f.context);
    assert.ok(prepared.ok);assert.equal(prepared.needsRestore,displaced||count>1);
    f.replace(45,count===1?null:stack(count-1));
    assert.equal(await prepared.restore(1),null);
    assert.deepEqual(f.read(45),displaced?stack(2,null,'minecraft:stick'):null);
    assert.deepEqual(f.read(9),count===1?null:stack(count-1));
  }
});

test('选装前组件改变、未确认选槽均停止；恢复遇到目标被占用、窗口变更、取消或过期不再点击',async()=>{
  const changed=fixture({9:stack(2)}),chosen=changed.choose({});
  changed.replace(9,stack(2,{...standard,saturation:5}));
  assert.deepEqual(await prepareFood(chosen,changed.ports,changed.context),{ok:false,reason:'equipmentChanged',unknown:false});
  assert.deepEqual(changed.clicks,[]);assert.deepEqual(changed.selections,[]);
  const uncertain=fixture({36:stack(2)},initial);
  uncertain.ports.selectHotbar=async()=>({status:'unknown',selectedHotbarSlot:null,sentToServer:false,serverCorrectionSlot:null});
  assert.deepEqual(await prepareFood(uncertain.choose({}),uncertain.ports,uncertain.context),{ok:false,reason:'selectionUnknown',unknown:true});
  for(const change of ['occupied','components','window','abort','timeout']){
    const f=fixture({9:stack(2)});
    const result=await prepareFood(f.choose({}),f.ports,f.context);
    assert.ok(result.ok);const sent=f.clicks.length;
    f.replace(36,stack(1));
    if(change==='occupied')f.replace(9,stack(1));
    if(change==='components')f.replace(36,stack(1,{nutrition:5,saturation:4}));
    if(change==='window')f.invalidate();
    if(change==='abort')f.controller.abort();
    if(change==='timeout')f.clock.advanceTo(5000);
    assert.equal(await result.restore(1),'restoreFailed');
    assert.equal(f.clicks.length,sent);
  }
});

test('备餐开始前或选槽等待时到达父期限，保留到期原因且不进入装备事务',async()=>{
  for(const phase of ['before','select','cancel']){
    const f=fixture({9:stack(2)},initial),choice=f.choose({hand:'main',item:'bread'});
    if(phase==='before')f.controller.abort('deadline');
    f.ports.selectHotbar=async()=>{
      f.controller.abort(phase==='cancel'?'interrupted':'deadline');
      return {status:'notSent',selectedHotbarSlot:null,sentToServer:false,serverCorrectionSlot:null};
    };
    assert.deepEqual(await prepareFood(choice,f.ports,f.context),{ok:false,reason:phase==='cancel'?'cancelled':'expired',unknown:false});
    assert.deepEqual(f.clicks,[]);
  }
});

test('选槽已经写出才到期或中断时指出实际停止原因，不以失效上下文切回或进食',async()=>{
  for(const reason of ['deadline','interrupted']){
    const f=fixture({37:stack(2)}),choice=f.choose({hand:'main',item:'bread'});
    const select=f.ports.selectHotbar;
    f.ports.selectHotbar=async(index,owner,canSelect)=>{
      const result=await select(index,owner,canSelect);
      f.controller.abort(reason);return result;
    };
    assert.deepEqual(await prepareFood(choice,f.ports,f.context),{ok:false,reason:reason==='deadline'?'expired':'cancelled',unknown:false,handStatus:'changed'});
    assert.deepEqual(f.selections,[1]);assert.equal(f.ports.selection().selected,1);
    assert.deepEqual(f.clicks,[]);assert.equal(f.read(37)?.count,2);
  }
});
