import test from 'node:test';
import assert from 'node:assert/strict';
import { defaultPlayerStack } from '../src/bootstrap/defaultItemStack.js';
import { selectLauncher } from '../src/bootstrap/launcherControl.js';
import { rangedRequest } from '../src/contracts/ranged.js';
import { chooseLauncher, launcherAmmo, createLauncherHand, takeLauncherChanges } from '../src/inventory/rangedHand.js';
import { verifiedMeleeWear } from '../src/inventory/eating.js';
import { chooseEntityItem, chooseMeleeItem, createEntityHand } from '../src/inventory/entityHand.js';
import { chooseOrdinaryItem } from '../src/inventory/sustainedItem.js';
import { inventoryMaxStackSize, inventoryStackState } from '../src/inventory/inventoryItem.js';
import { playerWindowLayout } from '../src/inventory/windowLayout.js';

/** @typedef {import('../src/contracts/inventory-transaction.js').InventoryStack} Stack */
/** @typedef {import('../src/contracts/inventory-transaction.js').InventoryTransactionSnapshot} Snapshot */
/** @typedef {import('../src/contracts/player-inventory.js').InventorySlot} Slot */
/** @typedef {import('../src/contracts/player-inventory.js').HotbarSelection} Selection */
/** @typedef {Parameters<typeof chooseEntityItem>[0]} Request */
const scope={sessionRef:'keeper',epoch:1,configurationEpoch:1,dimensionEpoch:1,entityRevision:1};
/** @type {Selection} */const selected={scope,selected:2,source:'server',lastServerInput:null};
const waiting={confirmed:false,invalid:false,worn:null,consumed:null,broken:false};
const invalid={...waiting,invalid:true};
const used={...waiting,confirmed:true,consumed:1};

/** @param {string} name @param {number} [count] @returns {Stack} */
function stack(name,count=1){
  const item=defaultPlayerStack('minecraft:'+name);assert.ok(item);
  return {...item,count};
}
/** @param {Stack} base @param {string} name @param {unknown} value @returns {Stack} */
function changeComponent(base,name,value){
  const type='minecraft:'+name;
  return {...base,components:[...base.components.filter(c=>c.type!==type),{type,value}]};
}
/** @param {number} damage */
const shears=damage=>changeComponent(stack('shears'),'damage',damage);
/** @param {number} slot @param {Stack|null} value @param {number} sequence @param {boolean} full @returns {Slot} */
function entry(slot,value,sequence,full){
  return {kind:value?'resolved':'empty',value,reason:null,
    source:{kind:full?'windowItems':'setSlot',sequence,stateId:sequence,slot,windowId:0}};
}
/** @param {Record<number,Stack>} initial @returns {Snapshot} */
function inventory(initial){
  return {scope,generation:1,stateId:1,lastSequence:1,lastFullSequence:1,windowId:0,layout:playerWindowLayout,
    slots:Array.from({length:46},(_,i)=>entry(i,initial[i]??null,1,true)),cursor:entry(-1,null,1,true)};
}
/** @param {Snapshot} before @param {Record<number,Stack|null>} values @param {boolean} [full] @returns {Snapshot} */
function update(before,values,full=false){
  const seq=before.lastSequence+1;
  return {...before,lastSequence:seq,lastFullSequence:full?seq:before.lastFullSequence,stateId:seq,
    slots:before.slots.map((old,i)=>Object.hasOwn(values,i)?entry(i,values[i],seq,full):
      full?entry(i,inventoryStackState(old).stack,seq,true):old),
    cursor:full?entry(-1,null,seq,true):before.cursor};
}
/** @param {Snapshot} before @param {Stack} item @param {Omit<Request,'item'>} [fields] */
function pick(before,item,fields={}){
  const result=chooseEntityItem({item:item.id,...fields},before,selected,defaultPlayerStack(item.id));
  assert.ok(result.ok,result.ok?'':result.reason);
  assert.equal(result.choice.stack,item);
  return result.choice;
}

test('普通互动使用当前官方组件，整叠减一或最后一件清空须由新回包确认',()=>{
  for(const name of ['saddle','wheat','bone','wheat_seeds','carrot','apple','stone','dirt','bread','torch','poppy']){
    const count=inventoryMaxStackSize(stack(name)),item=stack(name,count);
    const before=inventory({38:item}),watch=createEntityHand(pick(before,item),before);
    assert.deepEqual(watch.status(),waiting);assert.ok(watch.valid(before));
    const refreshed=update(before,{},true);
    watch.observe(refreshed);assert.deepEqual(watch.status(),waiting);
    const after=update(refreshed,{38:count===1?null:stack(name,count-1)});
    watch.observe(after);assert.deepEqual(watch.status(),used,name);
    watch.observe(update(after,{},true));assert.deepEqual(watch.status(),used);
  }
});

test('原型缺失、错物品、改食物或剪刀工具规则、额外行为和非法损耗均不能选装',()=>{
  const apple=stack('apple'),wheat=stack('wheat'),cut=stack('shears');
  const food=apple.components.find(c=>c.type==='minecraft:food');assert.ok(food);
  const bad=[stack('wheat',65),stack('saddle',2),shears(-1),shears(0.5),shears(238),
    changeComponent(cut,'max_damage',239),changeComponent(cut,'tool',{rules:[]}),
    changeComponent(cut,'unbreakable',{}),changeComponent(wheat,'food',food.value),
    changeComponent(wheat,'repair_cost',1),changeComponent(apple,'food',{nutrition:99}),
    {...apple,components:apple.components.filter(c=>c!==food)},
    {...wheat,components:[...wheat.components,...wheat.components]}];
  for(const item of bad){
    const result=chooseEntityItem({item:item.id},inventory({38:item}),selected,defaultPlayerStack(item.id));
    assert.deepEqual(result,{ok:false,reason:'unsupportedItem'},item.id);
  }
  for(const official of [null,apple])
    assert.deepEqual(chooseEntityItem({item:wheat.id},inventory({38:wheat}),selected,official),{ok:false,reason:'unsupportedItem'});
});

test('实体选装和望远镜、盾牌、鱼竿、末影珍珠保持各自的物品白名单',()=>{
  for(const name of ['spyglass','shield','fishing_rod','ender_pearl']){
    const item=stack(name),before=inventory({38:item});
    assert.equal(chooseOrdinaryItem({item:item.id},before,selected,name==='ender_pearl'?16:1).ok,true,name);
    assert.deepEqual(chooseEntityItem({item:item.id},before,selected,item),{ok:false,reason:'unsupportedItem'});
  }
  const item=stack('saddle'),before=inventory({38:item});
  assert.deepEqual(chooseOrdinaryItem({item:item.id},before,selected,1),{ok:false,reason:'unsupportedItem'});
});

test('指定来源与同组件副手相同时保持暂存身份，未按计划换装不能写出',()=>{
  const item=stack('wheat',4),held=stack('wheat'),before=inventory({9:item,45:held});
  const choice=pick(before,item,{from:9,hand:'off'});
  assert.deepEqual([choice.slot,choice.from,choice.spare],[45,9,10]);
  const equipped=update(before,{9:null,10:held,45:item},true);
  for(const wrong of [before,update(equipped,{9:held}),update(equipped,{10:null}),update(equipped,{45:stack('wheat',3)})])
    assert.deepEqual(createEntityHand(choice,wrong).status(),invalid);
  const watch=createEntityHand(choice,equipped);
  assert.ok(watch.valid(equipped));
  watch.observe(update(equipped,{45:stack('wheat',3)}));
  assert.deepEqual(watch.status(),used);
  assert.deepEqual(chooseEntityItem({item:item.id,from:9,currentHand:true},before,selected,stack('wheat')),
    {ok:false,reason:'invalidSlots'});
});

test('先减原手再增其他槽、相反顺序以及同包转移均不能冒充消耗，回滚也不恢复',()=>{
  const item=stack('bone',3),before=inventory({38:item,9:stack('bone')});
  const choice=pick(before,item),decrease=update(before,{38:stack('bone',2)});
  for(const first of [decrease,update(before,{9:stack('bone',2)}),update(before,{38:stack('bone',2),9:stack('bone',2)},true)]){
    const watch=createEntityHand(choice,before);
    watch.observe(first);
    if(first===decrease)assert.deepEqual(watch.status(),used);
    watch.observe(update(first,{38:stack('bone',2),9:stack('bone',2)}));
    assert.deepEqual(watch.status(),invalid);
    watch.observe(update(first,{38:stack('bone',2),9:stack('bone')},true));
    assert.deepEqual(watch.status(),invalid);
  }
  for(const after of [update(before,{38:null}),update(before,{38:stack('bone',4)}),
    update(before,{38:stack('bone',2),1:stack('bone')},true),{...decrease,cursor:entry(-1,stack('bone'),2,false)}]){
    const watch=createEntityHand(choice,before);
    watch.observe(after);assert.deepEqual(watch.status(),invalid);
  }
});

test('剪刀允许原有外观和合法磨损，羊毛回包可先到；最后耐久清空计一件破损',()=>{
  for(const damage of [0,236,237]){
    const item=changeComponent(shears(damage),'custom_model_data',42),before=inventory({45:item});
    const watch=createEntityHand(pick(before,item,{currentHand:true,hand:'off'}),before);
    const wool=update(before,{9:stack('white_wool')});
    watch.observe(wool);assert.deepEqual(watch.status(),waiting);
    const next=damage===237?null:changeComponent(item,'damage',damage+1);
    watch.observe(update(wool,{45:next}));
    assert.deepEqual(watch.status(),next?{...used,consumed:0,worn:next}:{...used,broken:true});
  }
  const item=changeComponent(shears(4),'custom_model_data',42),before=inventory({38:item});
  for(const wrong of [null,shears(5),changeComponent(item,'damage',3),changeComponent(item,'damage',6)]){
    const watch=createEntityHand(pick(before,item),before);
    watch.observe(update(before,{38:wrong}));assert.deepEqual(watch.status(),invalid);
  }
});

test('另一把同组件的旧剪刀移入原手不能冒充一次磨损，磨损后的变体也须净增一把',()=>{
  const item=shears(3),before=inventory({38:item,9:shears(4)}),choice=pick(before,item);
  const moved=createEntityHand(choice,before);
  moved.observe(update(before,{38:shears(4),9:null},true));
  assert.deepEqual(moved.status(),invalid);
  const original=createEntityHand(choice,before),after=update(before,{38:shears(4)},true);
  original.observe(after);
  assert.equal(original.status().confirmed,true);assert.equal(original.status().consumed,0);
  original.observe(update(after,{9:null}));
  assert.deepEqual(original.status(),invalid);
});

test('同名改外观、原手写前重签、跨角色或换窗回包都不能确认为本人动作',()=>{
  const item=changeComponent(stack('carrot',2),'custom_model_data',7),before=inventory({38:item});
  const choice=pick(before,item),after=update(before,{38:{...item,count:1}}),cell=after.slots[38];assert.ok(cell);
  const stale=createEntityHand(choice,before);
  assert.equal(stale.valid(update(before,{38:item})),false);
  stale.observe(after);assert.deepEqual(stale.status(),invalid);
  /** @param {Partial<Slot['source']>} source */
  const changed=source=>({...after,slots:after.slots.map((old,i)=>i===38?{...cell,source:{...cell.source,...source}}:old)});
  for(const wrong of [update(before,{38:stack('carrot')}),{...after,scope:{...scope}},{...after,generation:2},
    {...after,windowId:2},changed({slot:39}),changed({windowId:4}),changed({sequence:1}),changed({sequence:3})]){
    const watch=createEntityHand(choice,before);watch.observe(wrong);assert.deepEqual(watch.status(),invalid);
  }
  const watch=createEntityHand(choice,before);watch.observe(changed({windowId:-2}));
  assert.deepEqual(watch.status(),used);
});

for(const [name,cost] of /** @type {const} */([['iron_sword',1],['iron_axe',2]])){
  test(name+' 每击损耗、末点断裂与多击还原逐项核对，不替换同名武器',()=>{
    const base=stack(name);
    const held=(/** @type {number} */ n)=>changeComponent(base,'damage',n);
    const choose=(/** @type {Stack} */ item)=>chooseMeleeItem({item:base.id,currentHand:true},inventory({38:item}),selected,base);
    assert.equal(chooseEntityItem({item:base.id},inventory({38:base}),selected,base).ok,false);
    assert.equal(chooseMeleeItem({item:base.id,hand:'off'},inventory({45:base}),selected,base).ok,false);
    for(const item of [held(-1),held(250),held(2.5),changeComponent(base,'enchantments',{}),
      changeComponent(base,'unbreakable',{}),changeComponent(base,'attribute_modifiers',{modifiers:[]})])
      assert.equal(choose(item).ok,false);
    const item=held(7);
    const current=inventory({38:item,9:held(7)}),input={item:item.id,hand:/** @type {const} */('main')};
    const chosen=chooseMeleeItem(input,current,selected,base);assert.ok(chosen.ok);
    const fresh=()=>createEntityHand(chosen.choice,current);
    const used=fresh();assert.ok(used.valid(current));
    used.observe(update(current,{38:held(7+cost)}));
    assert.deepEqual(used.status(),{confirmed:true,invalid:false,broken:false,worn:held(7+cost),consumed:0});
    /** @type {Record<number,Stack|null>[]} */
    const changes=[{38:null},{38:held(6)},{38:held(7+3-cost)},{38:held(7+cost),9:null},
      {38:held(7+cost),10:held(7+cost)},{38:changeComponent(held(7+cost),'custom_model_data',3)}];
    for(const changed of changes){
      const trial=fresh();trial.observe(update(current,changed));assert.deepEqual(trial.status(),invalid);
    }
    const last=choose(held(249));assert.ok(last.ok);
    const broken=createEntityHand(last.choice,last.choice.before);
    broken.observe(update(last.choice.before,{38:null}));
    assert.deepEqual(broken.status(),{...waiting,broken:true,confirmed:true,consumed:1});
    assert.equal(verifiedMeleeWear(item,held(7+cost*3),3),true);
    for(const n of [0,1,2,3.5,-1,4])assert.equal(verifiedMeleeWear(item,held(7+cost*3),n),false);
    assert.equal(verifiedMeleeWear(item,held(7+cost*3+1),3),false);
  });
}

/** @param {Snapshot} before @param {string} id @param {number} [wanted] */
function launcher(before,id,wanted){
  const base=stack(id);
  const selectedItem=chooseLauncher({item:base.id,currentHand:true},before,selected,base,stack('arrow'));
  assert.ok(selectedItem.ok,selectedItem.ok?'':selectedItem.reason);
  return createLauncherHand(selectedItem.equipment,before,wanted);
}
/** @param {Stack} item @param {Stack[]} items */
const loaded=(item,items)=>changeComponent(item,'charged_projectiles',{items});

test('自动射击优先主手预装弩，短期限可改选预装弩而不越过来源、武器和箭槽限制',()=>{
  const bow=stack('bow'),ammo=stack('arrow'),ready=loaded(stack('crossbow'),[ammo]);
  const input=rangedRequest({intent:'projectile',x:8.5,y:18,z:11.5});
  const current=inventory({38:ready,37:bow,9:ammo}),other=inventory({38:bow,37:ready,9:ammo});
  /** @param {Snapshot} state @param {number} time @param {Partial<typeof input>} [fields] */
  function select(state,time,fields={}){
    const result=selectLauncher({...input,...fields},state,selected,time);
    return result.ok?result.equipment.choice.from:result.reason;
  }
  assert.equal(select(current,5000),38);
  assert.equal(select(current,1000),38);
  assert.equal(select(current,5000,{weapon:bow.id}),37);
  assert.equal(select(current,5000,{from:37}),37);
  assert.equal(select(current,5000,{ammoSlot:9}),37);
  assert.equal(select(other,5000),38);
  assert.equal(select(other,1050),37);
  for(const fields of [{weapon:bow.id},{from:38},{currentHand:true},{ammoSlot:9}])
    assert.equal(select(other,1000,fields),'expired');
  assert.equal(select(inventory({38:stack('crossbow'),37:ready}),1000),37);
  assert.equal(select(inventory({38:bow,37:ready}),5000),37);
});

test('仅用当前主手不能从默认快捷栏推断已装弩，指定来源与明确选槽仍可准备',()=>{
  const item=stack('crossbow'),ammo=stack('arrow');
  const before=inventory({36:loaded(item,[ammo])}),input={item:item.id,currentHand:true,loaded:true};
  /** @type {Selection} */const initial={scope,selected:0,source:'initial',lastServerInput:null};
  assert.deepEqual(chooseLauncher(input,before,initial,item,ammo),{ok:false,reason:'selectionUnknown'});
  assert.ok(chooseLauncher({...input,currentHand:false,from:36},before,initial,item,ammo).ok);
  for(const source of /** @type {const} */(['server','sent']))
    assert.ok(chooseLauncher(input,before,{...initial,source},item,ammo).ok);
});

test('换装预检按武器交换后的真实箭槽顺序，来源限制始终指向交换前的箭',()=>{
  const weapon=stack('bow'),ammo=stack('arrow');
  const before=inventory({38:ammo,10:weapon});
  const picked=chooseLauncher({item:weapon.id,from:10},before,selected,weapon,ammo);
  assert.ok(picked.ok);
  const projected=launcherAmmo(before,picked.equipment,38,true);
  assert.ok(projected.ok);assert.equal(projected.ammo?.slot,10);
  assert.equal(launcherAmmo(before,picked.equipment,10,true).ok,false);
  const ready=update(before,{10:ammo,38:weapon});
  assert.equal(launcherAmmo(ready,picked.equipment,38,true).ok,false);
  assert.deepEqual(launcherAmmo(ready,picked.equipment,38),projected);
});

test('弹药按副手、快捷栏、主背包顺序取用，不越过特殊箭或手持烟花',()=>{
  const bow=stack('bow'),crossbow=stack('crossbow'),arrow=stack('arrow',4),special=stack('spectral_arrow');
  for(const [id,weapon] of /** @type {const} */([['bow',bow],['crossbow',crossbow]])){
    const view=inventory({38:weapon,9:arrow,37:arrow,45:arrow});
    const picked=launcher(view,id,45);assert.ok(picked.ok);assert.equal(picked.ammo?.slot,45);
    assert.equal(launcher(view,id,37).ok,false);
    const hotbar=launcher(inventory({38:weapon,9:arrow,37:arrow}),id);
    assert.ok(hotbar.ok);assert.equal(hotbar.ammo?.slot,37);
    assert.equal(launcher(inventory({38:weapon,9:arrow,37:special}),id).ok,false);
    assert.equal(launcher(inventory({38:weapon}),id).ok,false);
    assert.equal(launcher(inventory({38:weapon,45:stack('firework_rocket'),9:arrow}),id).ok,id==='bow');
  }
  for(const item of [loaded(crossbow,[special]),loaded(crossbow,[arrow]),loaded(crossbow,[stack('arrow'),stack('arrow')]),
    changeComponent(crossbow,'damage',465),changeComponent(crossbow,'unbreakable',{}),changeComponent(crossbow,'enchantments',{})])
    assert.equal(chooseLauncher({item:item.id},inventory({38:item}),selected,crossbow,stack('arrow')).ok,false);
  const trident=stack('trident');
  for(const n of [248,249])assert.equal(chooseLauncher({item:trident.id},
    inventory({38:changeComponent(trident,'damage',n)}),selected,trident,stack('arrow')).ok,n===248);
});

for(const order of ['weapon','arrow','both']){
  test('实际装填、内部箭和发射耐久分段确认，回包顺序 '+order,()=>{
    const weapon=stack('crossbow'),ammo=stack('arrow',2),single=stack('arrow');
    const before=inventory({38:weapon,9:ammo});
    const choose=chooseLauncher({item:weapon.id},before,selected,weapon,single);
    assert.ok(choose.ok);
    const hand=createLauncherHand(choose.equipment,before);assert.ok(hand.ok);
    assert.equal(hand.begin('shoot',before),false);assert.ok(hand.begin('load',before));
    const full=loaded(weapon,[{...single,patch:[]}]);
    let state=before;
    if(order!=='both'){
      state=update(before,order==='weapon'?{38:full}:{9:single});
      assert.ok(hand.observe(state));assert.equal(hand.status().pending,'load');
      assert.equal(hand.status().used,order==='weapon'?null:1);
      assert.equal(hand.status().loaded,order==='weapon'?true:null);
    }
    state=update(state,{38:full,9:single},order==='both');
    assert.ok(hand.observe(state));assert.equal(hand.status().loaded,true);
    assert.equal(hand.begin('load',state),false);assert.ok(hand.begin('shoot',state));
    const worn=changeComponent(weapon,'damage',1);
    assert.ok(hand.observe(update(state,{38:worn})));
    assert.deepEqual([hand.status().wear,hand.status().used,hand.status().loaded,hand.status().issued],[1,1,false,true]);
    const proof=hand.receipt(selected);assert.ok(proof);assert.equal(hand.receipt(selected),null);
    assert.equal(takeLauncherChanges(proof,{}),null);
    assert.deepEqual(takeLauncherChanges(proof,choose.equipment.choice),{selection:selected,weapon:worn,ammoSlot:9,ammunition:single});
    assert.equal(takeLauncherChanges(proof,choose.equipment.choice),null);
  });
}
test('弓箭分包保留已确认的单边消耗，普通拾取不污染原弓与箭槽',()=>{
  const bow=stack('bow'),worn=changeComponent(bow,'damage',1),before=inventory({38:bow,9:stack('arrow',2)});
  for(const first of ['bow','arrow']){
    const hand=launcher(before,'bow');assert.ok(hand.ok);
    const picked=update(before,{12:stack('dirt')});
    assert.ok(hand.observe(picked));assert.ok(hand.begin('shoot',picked));
    const half=update(picked,first==='bow'?{38:worn}:{9:stack('arrow')});
    assert.ok(hand.observe(half));
    const {used,wear,pending}=hand.status();
    assert.deepEqual([used,wear,pending],first==='bow'?[null,1,'shoot']:[1,null,'shoot']);
    assert.ok(hand.observe(update(half,{9:stack('arrow'),38:worn,12:null},true)));
    assert.equal(hand.status().pending,null);
    assert.deepEqual([hand.status().used,hand.status().wear],[1,1]);
  }
});

test('分包期间另一侧发生冲突，只保留先前独立回包已核实且未受冲突影响的一侧',()=>{
  const bow=stack('bow'),worn=changeComponent(bow,'damage',1),before=inventory({38:bow,9:stack('arrow',2)});
  for(const weaponFirst of [true,false]){
    const hand=launcher(before,'bow');assert.ok(hand.ok);assert.ok(hand.begin('shoot',before));
    const half=update(before,weaponFirst?{38:worn}:{9:stack('arrow')});
    assert.ok(hand.observe(half));
    const conflict=update(half,{37:weaponFirst?stack('spectral_arrow'):bow});
    assert.equal(hand.observe(conflict),false);
    assert.equal(hand.observe(conflict),false);
    assert.deepEqual([hand.status().used,hand.status().wear],weaponFirst?[null,1]:[1,null]);
    assert.equal(hand.receipt(selected),null);
    const displaced=update(conflict,weaponFirst?{38:null}:{9:stack('arrow',2)});
    assert.equal(hand.observe(displaced),false);
    assert.equal(hand.observe(half),false);
    assert.deepEqual([hand.status().used,hand.status().wear],[null,null]);
  }
  const hand=launcher(before,'bow');assert.ok(hand.ok);assert.ok(hand.begin('shoot',before));
  assert.equal(hand.observe(update(before,{9:stack('arrow'),10:stack('arrow'),38:worn},true)),false);
  assert.deepEqual([hand.status().used,hand.status().wear],[null,null]);
});

test('完整确认弓与箭的变化后另格新增箭，保留已结清消耗并拒绝原换装凭据',()=>{
  const bow=stack('bow'),ready=inventory({38:bow,9:stack('arrow')});
  const hand=launcher(ready,'bow');assert.ok(hand.ok);assert.ok(hand.begin('shoot',ready));
  const fired=update(ready,{38:changeComponent(bow,'damage',1),9:null});
  assert.ok(hand.observe(fired));assert.equal(hand.status().issued,true);
  assert.equal(hand.observe(update(fired,{37:stack('arrow',2)})),false);
  assert.deepEqual([hand.status().used,hand.status().wear],[1,1]);
  assert.equal(hand.receipt(selected),null);
});

test('冲突后只允许收回未换过的原弓，先换箭再换弓或同包换手均锁存',()=>{
  const bow=stack('bow'),before=inventory({38:bow,9:stack('arrow')});
  const ammo=update(before,{45:stack('spectral_arrow')});
  for(const earlier of [true,false]){
    const hand=launcher(before,'bow');assert.ok(hand.ok);
    if(earlier){
      assert.equal(hand.observe(ammo),false);
      assert.equal(hand.canStop(ammo),true);
    }
    const swapped=update(earlier?ammo:before,{45:stack('spectral_arrow'),38:null},!earlier);
    assert.equal(hand.observe(swapped),false);
    const back=update(swapped,{38:bow,45:null});
    assert.equal(hand.observe(back),false);
    assert.equal(hand.canStop(back),false);
    assert.equal(hand.receipt(selected),null);
  }
});

test('弓箭或三叉戟只确认原格一次变化，外部改槽后恢复原值仍停止',()=>{
  const bow=stack('bow'),worn=changeComponent(bow,'damage',1),before=inventory({38:bow,9:stack('arrow')});
  for(const changed of [update(before,{9:null,10:stack('arrow'),38:worn}),update(before,{38:null}),
    update(before,{38:changeComponent(bow,'damage',2)}),{...before,generation:2}]){
    const hand=launcher(before,'bow');assert.ok(hand.ok);assert.ok(hand.begin('shoot',before));
    assert.equal(hand.observe(changed),false);
    assert.equal(hand.observe(update(before,{9:null,38:worn})),false);
    assert.equal(hand.status().dirty,true);assert.equal(hand.receipt(selected),null);
  }
  const hand=launcher(before,'bow');assert.ok(hand.ok);assert.ok(hand.begin('shoot',before));
  hand.notWritten();assert.equal(hand.status().used,0);assert.equal(hand.status().wear,0);
  const spear=inventory({38:stack('trident')});
  const cast=launcher(spear,'trident');assert.ok(cast.ok);assert.ok(cast.begin('shoot',spear));
  assert.equal(cast.status().used,null);
  assert.ok(cast.observe(update(spear,{38:null})));assert.equal(cast.status().used,1);
});
