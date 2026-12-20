import test from 'node:test';
import assert from 'node:assert/strict';
import { choosePearl, createPearlConsumption } from '../src/inventory/pearl.js';
import { inventoryStackState } from '../src/inventory/inventoryItem.js';
import { playerWindowLayout } from '../src/inventory/windowLayout.js';

/** @typedef {import('../src/contracts/inventory-transaction.js').InventoryTransactionSnapshot} Snapshot */
/** @typedef {import('../src/contracts/inventory-transaction.js').InventoryStack} Stack */
/** @typedef {import('../src/contracts/player-inventory.js').InventorySlot} Slot */
/** @typedef {import('../src/contracts/player-inventory.js').HotbarSelection} Selection */
/** @typedef {Parameters<typeof choosePearl>[0]} Request */
const scope={sessionRef:'pearl',epoch:1,configurationEpoch:1,dimensionEpoch:1,entityRevision:1};
/** @type {Selection} */const selection={scope,selected:2,source:'server',lastServerInput:null};
/** @param {number} [count] @param {string} [label] @returns {Stack} */
function pearl(count=1,label=''){
  return {id:'minecraft:ender_pearl',count,components:[{type:'minecraft:max_stack_size',value:16},
    ...(label?[{type:'minecraft:custom_name',value:label}]:[])],patch:[]};
}
const other={...pearl(),id:'minecraft:egg'};
/** @param {number} slot @param {Stack|null} value @param {number} sequence @param {boolean} full @returns {Slot} */
function entry(slot,value,sequence,full){
  return {kind:value?'resolved':'empty',value,reason:null,
    source:{kind:full?'windowItems':'setSlot',windowId:0,slot,sequence,stateId:sequence}};
}
/** @param {Record<number,Stack>} initial @returns {Snapshot} */
function snapshot(initial){
  return {scope,windowId:0,generation:1,stateId:1,lastSequence:1,lastFullSequence:1,layout:playerWindowLayout,
    slots:Array.from({length:46},(_,i)=>entry(i,initial[i]??null,1,true)),cursor:entry(-1,null,1,true)};
}
/** @param {Snapshot} before @param {Record<number,Stack|null>} changes @param {boolean} [full] @returns {Snapshot} */
function update(before,changes,full=false){
  const seq=before.lastSequence+1;
  return {...before,stateId:seq,lastSequence:seq,lastFullSequence:full?seq:before.lastFullSequence,
    slots:before.slots.map((old,i)=>Object.hasOwn(changes,i)?entry(i,changes[i],seq,full):
      full?entry(i,inventoryStackState(old).stack,seq,true):old),
    cursor:full?entry(-1,null,seq,true):before.cursor};
}
/** @param {Snapshot} before @param {Request} [request] */
function pick(before,request={}){
  const result=choosePearl(request,before,selection);
  assert.ok(result.ok,result.ok?'':result.reason);
  assert.equal(result.choice.stack,before.slots[result.choice.from]?.value);
  return result.choice;
}

test('优先现有手持与快捷栏，指定来源和手时不替换成另一叠',()=>{
  const all=snapshot({9:pearl(16),38:pearl(2,'主'),44:pearl(3),45:pearl()});
  assert.equal(pick(all).from,38);assert.equal(pick(all,{hand:'off'}).from,45);
  assert.equal(pick(snapshot({9:pearl(16),44:pearl(2)})).slot,44);
  assert.equal(pick(snapshot({9:pearl(16),44:pearl(),45:pearl()})).from,45);
  const exact=pick(all,{from:9,hand:'off'});
  assert.deepEqual([exact.from,exact.slot,exact.spare],[9,45,10]);
  assert.equal(pick(all,{from:45,hand:'main'}).hand,'main');
  for(const from of [8,9.5,46])assert.deepEqual(choosePearl({from},all,selection),{ok:false,reason:'invalidSlots'});
  assert.deepEqual(choosePearl({from:11},all,selection),{ok:false,reason:'itemNotFound'});
});

test('普通末影珍珠必须为有效的 1 至 16 件，特殊组件和跨角色选择不通过',()=>{
  for(const special of [pearl(17),{...pearl(),components:[{type:'minecraft:max_stack_size',value:64}]},
    ...['food','tool','max_damage','max_stack_size'].map(name=>({...pearl(),
      components:[...pearl().components,{type:'minecraft:'+name,value:16}]}))]){
    const before=snapshot({38:special,45:pearl(16,'命名')});
    assert.deepEqual(choosePearl({from:38},before,selection),{ok:false,reason:'unsupportedItem'});
    assert.equal(pick(before).from,45);
  }
  const before=snapshot({38:pearl()});
  assert.deepEqual(choosePearl({},before,{...selection,scope:{...scope}}),{ok:false,reason:'selectionUnknown'});
  assert.deepEqual(choosePearl({},{...before,windowId:3},selection),{ok:false,reason:'externalWindowActive'});
});

test('整包同值更新后原手精确减一，单颗副手清空也可确认',()=>{
  for(const slot of [38,45]){
    const count=slot===38?16:1;
    const before=snapshot({[slot]:pearl(count,'远行'),10:pearl(4,'远行'),11:pearl(5)});
    const watch=createPearlConsumption(pick(before),before);
    assert.ok(watch.canUse(before));assert.equal(watch.observe(before),'waiting');
    const refreshed=update(before,{12:other},true);
    assert.equal(watch.observe(refreshed),'waiting');
    const consumed=update(refreshed,{[slot]:count===1?null:pearl(count-1,'远行')},slot===45);
    assert.equal(watch.observe(consumed),'consumed');assert.equal(watch.canUse(consumed),false);
  }
});

test('其他同组件堆相互抵消、挪动或替换原手都不能当作本次投掷',()=>{
  const before=snapshot({38:pearl(3),9:pearl(4),45:pearl(2)});
  /** @type {Record<number,Stack|null>[]} */const cases=[
    {38:pearl(2),9:pearl(3),45:pearl(3)},{38:pearl(2),10:pearl()},{9:pearl(3)},
    {38:pearl(2,'改名')},{38:other},{38:pearl(4)},{38:pearl(1)},{38:null}
  ];
  for(const changes of cases){
    const watch=createPearlConsumption(pick(before),before);
    const wrong=update(before,changes,true);
    assert.equal(watch.observe(wrong),'changed');
    assert.equal(watch.observe(update(wrong,{38:pearl(2),9:pearl(4),45:pearl(2),10:null},true)),'changed');
    assert.equal(watch.canUse(before),false);
  }
});

test('写前原手重签或提前消耗失效，写后要求同一连接、窗口和新回包来源',()=>{
  const before=snapshot({38:pearl(2)}),choice=pick(before);
  for(const next of [update(before,{38:pearl(2)}),update(before,{38:pearl()}),update(before,{},true)]){
    const watch=createPearlConsumption(choice,before);
    assert.equal(watch.canUse(next),false);assert.equal(watch.observe(update(next,{38:pearl()})),'changed');
  }
  const valid=update(before,{38:pearl()}),held=valid.slots[38];assert.ok(held);
  /** @param {Partial<Slot['source']>} tweak @returns {Snapshot} */
  const changeSource=tweak=>({...valid,slots:valid.slots.map((s,i)=>i===38?{...held,source:{...held.source,...tweak}}:s)});
  for(const invalid of [{...valid,scope:{...scope}},{...valid,generation:2},{...valid,windowId:1},
    {...valid,cursor:entry(-1,other,2,false)},changeSource({sequence:1}),changeSource({sequence:3}),
    changeSource({slot:39}),changeSource({windowId:2}),changeSource({kind:'windowItems'})]){
    assert.equal(createPearlConsumption(choice,before).observe(invalid),'changed');
  }
  assert.equal(createPearlConsumption(choice,before).observe(changeSource({windowId:-2})),'consumed');
});

test('临时换手必须核对来源、暂存格和原手，消费后归还装备不覆盖结算',()=>{
  const before=snapshot({9:pearl(8),45:pearl(2)}),choice=pick(before,{from:9,hand:'off'});
  assert.equal(choice.spare,10);
  const equipped=update(before,{9:null,10:pearl(2),45:pearl(8)},true);
  for(const wrong of [before,update(equipped,{9:other}),update(equipped,{10:pearl()}),update(equipped,{45:pearl(7)})]){
    const rejected=createPearlConsumption(choice,wrong);
    assert.equal(rejected.canUse(wrong),false);assert.equal(rejected.observe(equipped),'changed');
  }
  const watch=createPearlConsumption(choice,equipped);
  assert.ok(watch.canUse(equipped));
  const used=update(equipped,{45:pearl(7)});
  assert.equal(watch.observe(used),'consumed');
  assert.equal(watch.observe(update(used,{9:pearl(7),10:null,45:pearl(2)},true)),'consumed');
});
