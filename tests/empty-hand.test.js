import test from 'node:test';
import assert from 'node:assert/strict';
import { createActionResult } from '../src/contracts/action-result.js';
import { chooseEmptyHand, createEmptyHand, prepareEmptyHand } from '../src/inventory/emptyHand.js';
import { planEquipment } from '../src/inventory/equipment.js';
import { inventoryStackState } from '../src/inventory/inventoryItem.js';
import { playerWindowLayout } from '../src/inventory/windowLayout.js';
import { FakeClock } from './helpers/fakeClock.js';

/** @typedef {import('../src/contracts/inventory-transaction.js').InventoryStack} Stack */
/** @typedef {import('../src/contracts/inventory-transaction.js').InventoryTransactionSnapshot} Snapshot */
/** @typedef {import('../src/contracts/player-inventory.js').InventorySlot} Slot */
/** @typedef {import('../src/contracts/player-inventory.js').HotbarSelection} Selection */
/** @typedef {import('../src/inventory/eating.js').FoodPorts} Ports */
/** @typedef {Parameters<typeof chooseEmptyHand>[0]} Request */
const empty={confirmed:true,invalid:false,worn:null,consumed:0,broken:false};
const conflict={confirmed:false,invalid:true,worn:null,consumed:null,broken:false};
/** @param {number} [count] @param {number} [label] @param {string} [name] @returns {Stack} */
function item(count=1,label=0,name='apple'){
  return {id:'minecraft:'+name,count,components:[{type:'minecraft:max_stack_size',value:name==='bundle'?1:64},
    {type:'minecraft:custom_model_data',value:label}]};
}
const occupied=Object.fromEntries(Array.from({length:10},(_,i)=>[36+i,item(5,i)]));
/** @param {number} slot @param {Stack|null} value @param {number} sequence @param {boolean} [full] @returns {Slot} */
function entry(slot,value,sequence,full=false){
  return {kind:value?'resolved':'empty',value,reason:null,
    source:{slot,sequence,windowId:0,stateId:sequence,kind:full?'windowItems':'setSlot'}};
}

/** @param {Record<number,Stack>} [initial] */
function fixture(initial={}){
  const clock=new FakeClock(),controller=new AbortController();
  const scope={sessionRef:'owner',epoch:1,configurationEpoch:1,dimensionEpoch:1,entityRevision:1};
  const context=/** @type {import('../src/contracts/kernel.js').ActionContext} */(/** @type {unknown} */(
    {...scope,signal:controller.signal,clock,deadlineMonoMs:500}));
  /** @type {Selection} */let selection={scope,selected:2,source:'server',lastServerInput:null};
  /** @type {Snapshot} */let state={scope,windowId:0,generation:1,stateId:1,lastSequence:1,lastFullSequence:1,
    layout:playerWindowLayout,slots:Array.from({length:46},(_,i)=>entry(i,initial[i]??null,1,true)),cursor:entry(-1,null,1,true)};
  /** @type {unknown[]} */const writes=[];
  /** @param {number} slot */
  const read=slot=>inventoryStackState(state.slots[slot]).stack;
  /** @param {number} index @param {Stack|null} value */
  function update(index,value){
    const sequence=state.lastSequence+1,slots=[...state.slots];
    const cell=entry(index,value,sequence);
    if(index!==-1)slots[index]=cell;
    state={...state,stateId:sequence,lastSequence:sequence,slots,cursor:index===-1?cell:state.cursor};
  }
  function refresh(){
    const seq=state.lastSequence+1;
    state={...state,lastSequence:seq,lastFullSequence:seq,stateId:seq,
      slots:state.slots.map((_,i)=>entry(i,read(i),seq,true)),cursor:entry(-1,null,seq,true)};
  }
  /** @type {Ports} */
  const ports={snapshot:()=>state,selection:()=>selection,
    async selectHotbar(index,owner,valid){
      assert.equal(owner,context);assert.ok(valid());
      writes.push(['select',index]);selection={...selection,selected:index,source:'sent'};
      return {status:'selected',selectedHotbarSlot:index,sentToServer:true,serverCorrectionSlot:null};
    },
    async changeEquipment(kind,input,owner){
      assert.equal(owner,context);
      const plan=planEquipment(kind,input,state,selection.selected,()=>null);
      assert.equal(plan.reason,null);assert.equal(plan.steps.length,1);
      const {from,to,count}=plan.steps[0],original=read(from);
      assert.ok(original);assert.equal(original.count,count);assert.equal(read(to),null);
      writes.push([kind,from,to]);update(from,null);update(to,original);
      return createActionResult('achieved',{});
    }};
  /** @param {Request} [request] */
  function choose(request={}){
    const result=chooseEmptyHand(request,state,selection);
    assert.ok(result.ok,result.ok?'':result.reason);return result.choice;
  }
  /** @param {Request} [request] */
  async function prepare(request={}){
    const choice=choose(request);
    const result=await prepareEmptyHand(choice,ports,context);
    assert.ok(result.ok,result.ok?'':result.reason);
    return {choice,...result,watch:createEmptyHand(choice,state)};
  }
  return {ports,clock,controller,context,choose,prepare,writes,read,update,refresh,
    select:(/** @type {number} */ index,/** @type {Selection['source']} */ source='server')=>{selection={...selection,selected:index,source};},
    replace:()=>{state={...state,generation:state.generation+1};}};
}

test('空手优先原主手、原副手；限制现有手时不切槽或暂存',async()=>{
  for(const [initial,expected] of /** @type {[Record<number,Stack>,number][]} */([[{},38],[{38:item()},45]])){
    const f=fixture(initial),p=await f.prepare({currentHand:true});
    assert.deepEqual([p.choice.from,p.choice.slot,p.choice.stack,p.needsRestore],[expected,expected,null,false]);
    assert.ok(p.watch.valid(f.ports.snapshot()));assert.deepEqual(p.watch.status(),empty);
    assert.equal(await p.restore(0),null);assert.deepEqual(f.writes,[]);
  }
  const f=fixture({38:item(),45:item()});
  assert.deepEqual(chooseEmptyHand({currentHand:true},f.ports.snapshot(),f.ports.selection()),{ok:false,reason:'emptyHandRequired'});
  const main=fixture({38:item()});
  assert.deepEqual(chooseEmptyHand({currentHand:true,hand:'main'},main.ports.snapshot(),main.ports.selection()),
    {ok:false,reason:'emptyHandRequired'});
});

test('原手都占用时先切空快捷栏，结束后只切回原槽',async()=>{
  const f=fixture({38:item(),45:item()}),p=await f.prepare();
  assert.equal(p.choice.slot,36);assert.equal(p.needsRestore,true);
  assert.deepEqual(f.writes,[['select',0]]);
  f.refresh();p.watch.observe(f.ports.snapshot());assert.deepEqual(p.watch.status(),empty);
  assert.equal(await p.restore(0),null);assert.equal(f.ports.selection().selected,2);
  assert.equal(await p.restore(0),'restoreFailed');
  assert.deepEqual(f.writes,[['select',0],['select',2]]);
});

test('初始选槽不证明主手，未锁定手时优先空副手，锁定当前主手时不尝试切槽',async()=>{
  const f=fixture();f.select(0,'initial');
  for(const input of [{},{currentHand:true}]){
    const p=await f.prepare(input);
    assert.equal(p.choice.hand,'off');assert.equal(p.needsRestore,false);
    assert.equal(await p.restore(0),null);
  }
  assert.deepEqual(chooseEmptyHand({hand:'main',currentHand:true},f.ports.snapshot(),f.ports.selection()),
    {ok:false,reason:'selectionUnknown'});
  f.update(45,item());
  assert.deepEqual(chooseEmptyHand({currentHand:true},f.ports.snapshot(),f.ports.selection()),
    {ok:false,reason:'selectionUnknown'});
  assert.deepEqual(f.writes,[]);
});

test('主动选空主手只切回服务器或本角色已送达的原选槽，初始索引相同也不能证明未变',async()=>{
  for(const source of /** @type {const} */(['initial','server','sent']))for(const occupied of [false,true]){
    const f=fixture(occupied?{36:item()}:{});f.select(0,source);
    const p=await f.prepare({hand:'main'});
    assert.equal(p.choice.slot,occupied?37:36);assert.equal(p.needsRestore,source==='initial'||occupied);
    assert.ok(p.watch.valid(f.ports.snapshot()));
    assert.equal(await p.restore(0),source==='initial'?'selectionUnknown':null);
    assert.equal(await p.restore(0),'restoreFailed');
    assert.deepEqual(f.writes,source==='initial'?[['select',Number(occupied)]]:occupied?[['select',1],['select',0]]:[]);
  }
});

test('初始选槽下原手暂存后先原样装回，装回失败或取消不再尝试切槽',async()=>{
  for(const mode of ['restore','cancel','conflict']){
    const f=fixture(occupied);f.select(0,'initial');
    const original=f.read(36),p=await f.prepare({hand:'main'});
    assert.equal(f.read(9),original);assert.equal(p.needsRestore,true);
    if(mode==='cancel')f.controller.abort();
    if(mode==='conflict')f.update(9,item(3));
    assert.equal(await p.restore(0),mode==='restore'?'selectionUnknown':'restoreFailed');
    assert.equal(f.read(36),mode==='restore'?original:null);
    assert.deepEqual(f.writes,[['select',0],['unequip',36,9],...(mode==='restore'?[['equip',9,36]]:[])]);
  }
});

test('初始槽主动选择后遇到取消或暂存被拒，保留原槽未知且不重复写入',async()=>{
  for(const cancel of [true,false]){
    const f=fixture(occupied);f.select(0,'initial');
    /** @type {Ports} */const ports={...f.ports,async selectHotbar(...args){
      const result=await f.ports.selectHotbar(...args);
      if(cancel)f.controller.abort();return result;
    },async changeEquipment(){assert.equal(cancel,false);return createActionResult('unmet',{});}};
    assert.deepEqual(await prepareEmptyHand(f.choose({hand:'main'}),ports,f.context),
      {ok:false,reason:cancel?'cancelled':'originalSelectionUnknown',unknown:false,handStatus:'unknown'});
    assert.deepEqual(f.writes,[['select',0]]);
  }
});

test('整叠临时移至空包格，原手与相邻同组件堆均原样保留',async()=>{
  for(const hand of /** @type {const} */(['main','off'])){
    const slot=hand==='main'?38:45,original=item(13,42),other=item(1,42);
    const f=fixture({...occupied,[slot]:original,9:other}),p=await f.prepare({hand});
    assert.equal(p.choice.spare,10);assert.equal(p.choice.from,slot);assert.equal(p.needsRestore,true);
    assert.equal(f.read(slot),null);assert.equal(f.read(10),original);assert.equal(f.read(9),other);
    assert.deepEqual(p.watch.status(),empty);
    assert.equal(await p.restore(0),null);assert.equal(f.read(slot),original);assert.equal(f.read(10),null);
    assert.deepEqual(f.writes,[['unequip',slot,10],['equip',10,slot]]);
  }
});

test('避开收纳袋；主手暂用另一快捷槽时先归还整叠再切回',async()=>{
  const bundle=item(1,0,'bundle'),f=fixture({...occupied,38:bundle}),p=await f.prepare({hand:'main'});
  assert.equal(p.choice.slot,36);assert.equal(f.read(38),bundle);
  assert.equal(await p.restore(0),null);assert.equal(f.read(38),bundle);
  assert.deepEqual(f.writes,[['select',0],['unequip',36,9],['equip',9,36],['select',2]]);
  const packed=fixture(Object.fromEntries(Array.from({length:37},(_,i)=>[i+9,item()])));
  assert.deepEqual(chooseEmptyHand({},packed.ports.snapshot(),packed.ports.selection()),{ok:false,reason:'noEquipmentStorage'});
  assert.deepEqual(packed.writes,[]);
});

test('手槽、暂存物、光标、选槽、窗口代次任一失效都锁存冲突，不再覆盖现物',async()=>{
  for(const fault of ['hand','quantity','components','cursor','selected','window']){
    const f=fixture(occupied),p=await f.prepare();
    const parked=f.read(9);assert.ok(parked);
    if(fault==='hand')f.update(38,item());
    if(fault==='quantity')f.update(9,{...parked,count:1});
    if(fault==='components')f.update(9,item(parked.count,200));
    if(fault==='cursor')f.update(-1,item());
    if(fault==='selected')f.select(4);
    if(fault==='window')f.replace();
    p.watch.observe(f.ports.snapshot());assert.deepEqual(p.watch.status(),conflict,fault);
    f.update(38,null);f.update(9,parked);f.update(-1,null);f.select(2);
    assert.equal(p.watch.valid(f.ports.snapshot()),false);
    assert.equal(await p.restore(0),'restoreFailed');assert.deepEqual(f.writes,[['unequip',38,9]]);
  }
});

test('无关物品减少不算空手消耗，手槽写前被重签时不再放行',async()=>{
  const f=fixture({10:item(2)}),p=await f.prepare();
  f.update(10,item());p.watch.observe(f.ports.snapshot());assert.deepEqual(p.watch.status(),empty);
  assert.equal(await p.restore(1),'restoreFailed');assert.equal(await p.restore(0,item()),'restoreFailed');
  f.update(38,null);assert.equal(p.watch.valid(f.ports.snapshot()),false);
  assert.deepEqual(p.watch.status(),conflict);assert.deepEqual(f.writes,[]);
});

test('拒绝未知选槽、其他角色、占用光标和外窗；空手选择仅供本人准备一次',async()=>{
  const f=fixture(),before=f.ports.snapshot(),selection=f.ports.selection();
  for(const other of [{...selection,scope:{...selection.scope}},{...selection,selected:null}])
    assert.deepEqual(chooseEmptyHand({},before,other),{ok:false,reason:'selectionUnknown'});
  assert.deepEqual(chooseEmptyHand({},{...before,windowId:1},selection),{ok:false,reason:'externalWindowActive'});
  assert.deepEqual(chooseEmptyHand({},{...before,cursor:entry(-1,item(),1)},selection),{ok:false,reason:'cursorOccupied'});
  const choice=f.choose();
  assert.deepEqual(createEmptyHand(choice,before).status(),conflict);
  assert.equal((await prepareEmptyHand({...choice},f.ports,f.context)).ok,false);
  assert.equal((await prepareEmptyHand(choice,f.ports,f.context)).ok,true);
  assert.equal((await prepareEmptyHand(choice,f.ports,f.context)).ok,false);
  const watch=createEmptyHand(choice,before);
  f.update(38,item());
  assert.equal(watch.valid(before),false);assert.deepEqual(watch.status(),conflict);
  assert.deepEqual(f.writes,[]);
});

test('过期、取消和装备权限失效不发新操作，已生效的切槽单独报告',async()=>{
  const before=fixture(occupied);
  before.clock.advanceTo(before.context.deadlineMonoMs);
  assert.deepEqual(await prepareEmptyHand(before.choose(),before.ports,before.context),{ok:false,reason:'expired',unknown:false});
  assert.deepEqual(before.writes,[]);
  const cancelled=fixture({38:item(),45:item()});
  /** @type {Ports} */const ports={...cancelled.ports,async selectHotbar(...args){
    const result=await cancelled.ports.selectHotbar(...args);
    cancelled.controller.abort('interrupted');return result;
  }};
  assert.deepEqual(await prepareEmptyHand(cancelled.choose(),ports,cancelled.context),
    {ok:false,reason:'cancelled',unknown:false,handStatus:'changed'});
  assert.deepEqual(cancelled.writes,[['select',0]]);
  const f=fixture(occupied);
  let allowed=true;
  const prepared=await prepareEmptyHand(f.choose(),f.ports,f.context,()=>allowed);assert.ok(prepared.ok);
  allowed=false;assert.equal(await prepared.restore(0),'restoreFailed');
  assert.deepEqual(f.writes,[['unequip',38,9]]);
});

test('装备发送未确认或没有收到实际移出回包时，不重发、不把原手当空手',async()=>{
  for(const outcome of /** @type {const} */(['unknown','achieved'])){
    const f=fixture(occupied),choice=f.choose();let calls=0;
    /** @type {Ports} */const ports={...f.ports,async changeEquipment(){calls++;return createActionResult(outcome,{});}};
    const result=await prepareEmptyHand(choice,ports,f.context);
    assert.ok(!result.ok);assert.equal(result.unknown,true);assert.equal(calls,1);
    assert.deepEqual(createEmptyHand(choice,f.ports.snapshot()).status(),conflict);
    assert.equal((await prepareEmptyHand(choice,ports,f.context)).ok,false);assert.equal(calls,1);
  }
});

test('副手指定且普通背包已满，允许临时放入空快捷格并按真实手位归还',async()=>{
  const full=Object.fromEntries(Array.from({length:27},(_,i)=>[9+i,item(64)]));
  const f=fixture({...full,45:item(4)}),p=await f.prepare({hand:'off'});
  assert.equal(p.choice.spare,36);assert.equal(p.choice.slot,45);
  assert.equal(await p.restore(0),null);
  assert.deepEqual(f.writes,[['unequip',45,36],['equip',36,45]]);
});
