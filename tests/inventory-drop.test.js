import test from 'node:test';
import assert from 'node:assert/strict';
import { captureDrop, checkDrop, createDropSettlement } from '../src/inventory/drop.js';
import { createPlayerInventory } from '../src/inventory/playerInventory.js';
import { createWindowInventory } from '../src/inventory/windowInventory.js';
import { inventoryTransactionSnapshot } from '../src/inventory/inventoryTransactionSnapshot.js';

/** @typedef {import('../src/inventory/drop.js').DropInput} Request */
/** @typedef {import('../src/inventory/drop.js').DropStats} Stats */
/** @typedef {import('../src/contracts/inventory-transaction.js').InventoryStack} Stack */
const input=Object.freeze({item:'bread',from:9,count:1});
const all=Object.freeze({item:'minecraft:bread',from:9,amountMode:/** @type {const} */('all')});

/** @param {number} count @param {number} [cost] */
function bread(count,cost=0){
  return {itemId:855,itemCount:count,stack:Object.freeze({id:'minecraft:bread',count,components:[
    {type:'minecraft:max_stack_size',value:64},{type:'minecraft:repair_cost',value:cost}]})};
}
const empty={itemCount:0},unknown={itemId:855,itemCount:1};

/** @param {number} [count] */
function fixture(count=2){
  const scope=Object.freeze({sessionRef:'drop',epoch:1,configurationEpoch:1,dimensionEpoch:1,entityRevision:1});
  const inventory=createPlayerInventory({scope,isCurrent:()=>true,decodeItem:raw=>
    raw.stack?{status:'complete',value:/** @type {Stack} */(raw.stack)}:null});
  const windows=createWindowInventory({scope,isCurrent:()=>true});
  const state=()=>inventoryTransactionSnapshot(inventory.snapshot(),windows.snapshot());
  let sequence=0;
  /** @param {number} source @param {Record<number,object>} [other] */
  function full(source,other={}){
    const items=Array.from({length:46},(_,i)=>other[i]??(i===9&&source?bread(source):i===45?bread(3):i===10?bread(2,1):empty));
    inventory.applyWindowItems({sequence:++sequence,windowId:0,stateId:sequence,items,carriedItem:empty});
    return state();
  }
  /** @param {number} slot @param {object} item @param {number} [windowId] */
  function set(slot,item,windowId=0){
    inventory.applySetSlot({sequence:++sequence,windowId,stateId:sequence,slot,item});
    return state();
  }
  const initial=state();
  full(count);
  /** @param {Request} [request] */
  function plan(request=input){
    const result=captureDrop(request,state());
    assert.ok(result.ok);
    return result.plan;
  }
  const stats=(dropped=8,events=4)=>({sequence:++sequence,dropped,events});
  const begin=(current=plan(),baseline=stats())=>createDropSettlement(current,state(),baseline,sequence);
  return {state,initial,full,set,plan,stats,begin,
    open:()=>{windows.open({sequence:++sequence,windowId:1,kind:'menu',menuType:'minecraft:generic_9x1',columns:null,entityId:null,title:null});return state();},
    close:()=>{windows.close({sequence:++sequence,windowId:1});return state();}
  };
}

test('丢弃只锁定声明的玩家槽和物品，全部只取该栈，未指定件数不能隐式全丢',()=>{
  const f=fixture(),chosen=f.plan(all);
  assert.deepEqual([chosen.item,chosen.from,chosen.requestedCount,chosen.total],['minecraft:bread',9,2,5]);
  assert.equal(f.plan({...input,from:10}).stack.components[1].value,1);
  for(const from of [8,45,9.5,-1])assert.deepEqual(captureDrop({...input,from},f.state()),{ok:false,reason:'invalidSlot'});
  for(const request of [{...all,count:1},{item:'bread',from:9},...[0,100,-1,1.5].map(count=>({...input,count}))])
    assert.deepEqual(captureDrop(request,f.state()),{ok:false,reason:'invalidQuantity'});
  assert.deepEqual(captureDrop({...input,count:3},f.state()),{ok:false,reason:'insufficientItems'});
  assert.deepEqual(captureDrop({...all,item:'potato'},f.state()),{ok:false,reason:'itemNotFound'});
  assert.deepEqual(captureDrop(all,f.initial),{ok:false,reason:'inventoryUnavailable'});
  assert.deepEqual(captureDrop(all,f.set(9,empty)),{ok:false,reason:'itemNotFound'});
  assert.deepEqual(captureDrop(all,f.set(9,unknown)),{ok:false,reason:'itemStackUnavailable'});
  assert.deepEqual(captureDrop(all,f.full(2,{45:unknown})),{ok:false,reason:'itemStackUnavailable'});
  assert.deepEqual(captureDrop(all,f.set(-1,bread(1),-1)),{ok:false,reason:'cursorOccupied'});
  assert.deepEqual(captureDrop(all,f.open()),{ok:false,reason:'externalWindowActive'});
  f.close();f.full(2);f.set(44,bread(1));
  assert.equal(f.plan({...input,from:44}).requestedCount,1);
});

test('受理及单件扣料仅认可本人的真实槽来源，原始快捷栏槽按窗口编号映射',()=>{
  const f=fixture(),before=f.state(),source=before.slots[9];
  assert.ok(source);
  for(const patch of [{slot:18},{windowId:1},{sequence:before.lastSequence+1}]){
    const slots=[...before.slots];
    slots[9]={...source,source:{...source.source,...patch}};
    const old={...before,slots};
    assert.deepEqual(captureDrop(input,old),{ok:false,reason:'inventoryUnavailable'});
    const part=f.begin();
    const after=f.set(9,bread(1));
    const remaining=after.slots[9];assert.ok(remaining);
    const replaced=[...after.slots];
    replaced[9]={...remaining,source:{...remaining.source,...patch}};
    assert.equal(part.observe({...after,slots:replaced},f.stats(9,5)).confirmed,false);
    f.full(2);
  }
  f.set(8,bread(2),-2);
  const current=f.plan({...input,from:44}),last=f.begin(current);
  assert.equal(last.observe(f.set(8,bread(1),-2),f.stats(9,5)).confirmed,true);
});

test('每件固定写前统计值，空白或迟到的统计不能冒充本件变化',()=>{
  const f=fixture(),before=f.stats(),part=f.begin(f.plan(),before);
  before.dropped++;before.events++;
  const slot=f.set(9,bread(1));
  const data=part.observe(slot,f.stats(9,5));
  assert.equal(data.confirmed,true);
  const g=fixture(),second=g.begin();
  const result=second.observe(g.set(9,bread(1)),{sequence:2,dropped:9,events:5});
  assert.deepEqual([result.inventoryConfirmed,result.statsConfirmed,result.reason],[true,false,'statisticsChanged']);
  const h=fixture(),third=h.begin();
  const facts=third.observe(h.set(45,bread(2)),h.stats(9,5));
  assert.deepEqual([facts.inventoryConfirmed,facts.statsConfirmed,facts.confirmed],[false,true,false]);
});

test('排队中的来源和光标不可换回冒用，同名但不同组件的其他槽可独立变化',()=>{
  const f=fixture();
  let plan=f.plan(all);
  assert.equal(checkDrop(plan,f.set(10,bread(1,1))),null);
  assert.equal(checkDrop(plan,f.set(9,bread(2))),'inventoryChanged');
  plan=f.plan();f.set(9,empty);
  assert.equal(checkDrop(plan,f.set(9,bread(2))),'inventoryChanged');
  plan=f.plan();f.set(-1,bread(1),-1);
  assert.equal(checkDrop(plan,f.set(-1,empty,-1)),'inventoryChanged');
  plan=f.plan();
  assert.equal(checkDrop(plan,f.full(2)),'inventoryChanged');
  plan=f.plan();f.open();
  assert.equal(checkDrop(plan,f.close()),'windowChanged');
  assert.equal(checkDrop(plan,fixture().state()),'stale');
});

test('每件同时核对新来源、同组件净减、本人丢弃件数与事件数，两种到达顺序均可',()=>{
  for(const first of ['count','slot']){
    const f=fixture(),plan=f.plan(all),before=f.stats(),one=f.begin(plan,before);
    assert.equal(one.snapshot().reason,null);
    assert.equal(one.snapshot().next,null);
    /** @type {Stats} */let firstStats;
    if(first==='slot'){
      const partial=one.observe(f.set(9,bread(1)));
      assert.deepEqual([partial.inventoryConfirmed,partial.statsConfirmed,partial.confirmed],[true,false,false]);
      firstStats=f.stats(9,5);one.observe(f.state(),firstStats);
    }else{
      firstStats=f.stats(9,5);
      const partial=one.observe(f.state(),firstStats);
      assert.deepEqual([partial.inventoryConfirmed,partial.statsConfirmed,partial.confirmed],[false,true,false]);
      one.observe(f.full(1));
    }
    const {next,confirmed}=one.snapshot();
    assert.ok(confirmed&&next);
    assert.deepEqual([next.requestedCount,next.confirmedCount,next.stack.count,next.total],[2,1,1,4]);
    assert.equal(checkDrop(next,f.state()),null);
    const second=f.begin(next,firstStats);
    assert.equal(second.observe(f.set(9,empty)).inventoryConfirmed,true);
    assert.equal(second.observe(f.full(0)).confirmed,false);
    const final=second.observe(f.state(),f.stats(10,6));
    assert.deepEqual(final,{confirmed:true,inventoryConfirmed:true,statsConfirmed:true,reason:null,next:null});
    assert.deepEqual(second.observe(f.state(),f.stats(10,6)),final);
  }
});

test('计划只认本模块签发的对象，下一件不重用首件统计基线',()=>{
  const f=fixture(),plan=f.plan(all),before=f.stats(),one=f.begin(plan,before);
  assert.equal(checkDrop({...plan},f.state()),'stale');
  assert.equal(f.begin({...plan},before).snapshot().reason,'stale');
  const after=f.set(9,bread(1)),receipt=f.stats(9,5);
  const {next}=one.observe(after,receipt);assert.ok(next);
  assert.equal(checkDrop({...next},after),'stale');
  assert.equal(checkDrop(next,after),null);
  assert.equal(f.begin(next,before).snapshot().reason,'statisticsChanged');
  assert.equal(f.begin(next,f.stats(8,4)).snapshot().reason,'statisticsChanged');
  assert.equal(f.begin(next,f.stats(9,5)).snapshot().reason,null);
});

test('异槽扣除、改后还原、重签、在途换窗或光标异常都不能补认',()=>{
  for(const change of ['offhand','extra','replace','resign','cursor','window','other','missing','move']){
    const f=fixture(),one=f.begin();
    if(change==='offhand')one.observe(f.set(45,bread(2)));
    if(change==='extra')one.observe(f.set(9,empty));
    if(change==='replace')one.observe(f.set(9,bread(1,1)));
    if(change==='resign')one.observe(f.full(2));
    if(change==='cursor')one.observe(f.set(-1,bread(1),-1));
    if(change==='window'){one.observe(f.open());f.close();}
    if(change==='other')one.observe(fixture().state());
    if(change==='missing')one.observe(f.set(45,unknown));
    if(change==='move')one.observe(f.full(1,{11:bread(3),45:empty}));
    assert.ok(one.snapshot().reason,change);
    const facts=one.observe(f.full(1),f.stats(9,5));
    assert.equal(facts.confirmed,false,change);
    assert.equal(facts.inventoryConfirmed,false,change);
    assert.equal(facts.next,null);
  }
});

test('统计缺失、越界、过期或计数冲突不会因后到的正常统计而恢复，已核对的扣料仍保留',()=>{
  const f=fixture(),plan=f.plan(all),before=f.stats();
  assert.equal(createDropSettlement(plan,f.state(),null,2).snapshot().reason,'statisticsUnavailable');
  assert.equal(createDropSettlement(plan,f.state(),{...before,sequence:3},2).snapshot().reason,'statisticsUnavailable');
  for(const stats of [f.stats(2147483646,4),f.stats(8,2147483646)])
    assert.equal(f.begin(plan,stats).snapshot().reason,'statisticsLimit');
  for(const stats of [f.stats(-1,4),f.stats(8,4.1),f.stats(8,2147483648)])
    assert.equal(f.begin(plan,stats).snapshot().reason,'statisticsUnavailable');
  for(const sample of [null,before,{sequence:3,dropped:8,events:5},{sequence:3,dropped:9,events:4},
    {sequence:3,dropped:10,events:5},{sequence:3,dropped:9,events:6}]){
    const g=fixture(),one=g.begin();
    const facts=one.observe(g.set(9,bread(1)),sample);
    assert.ok(facts.reason);assert.ok(facts.inventoryConfirmed);assert.equal(facts.statsConfirmed,false);
    assert.equal(one.observe(g.state(),g.stats(9,5)).confirmed,false);
  }
});
