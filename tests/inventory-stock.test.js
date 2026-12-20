import test from 'node:test';
import assert from 'node:assert/strict';
import { planStock } from '../src/inventory/stock.js';
import { inventoryStackState, sameInventoryStackState } from '../src/inventory/inventoryItem.js';
import { createInventoryTransactions, predictInventoryPickup } from '../src/inventory/inventoryTransactions.js';
import { horseWindowLayout, menuWindowLayout } from '../src/inventory/windowLayout.js';
import { FakeClock } from './helpers/fakeClock.js';

/** @typedef {import('../src/contracts/stock.js').StockRequest} Request */
/** @typedef {import('../src/contracts/inventory-transaction.js').InventoryTransactionSnapshot} Snapshot */
/** @typedef {import('../src/contracts/inventory-transaction.js').InventoryStack} Stack */
/** @typedef {import('../src/contracts/inventory-transaction.js').InventoryStackState} State */
/** @typedef {import('../src/contracts/player-inventory.js').InventorySlot} Slot */
const scope={sessionRef:'stock',epoch:1,configurationEpoch:1,dimensionEpoch:1,entityRevision:1};

/** @param {string} id @param {number} count @param {number} [max] @param {number} [cost] @returns {Stack} */
function item(id,count,max=64,cost=0){
  return {id:'minecraft:'+id,count,components:[{type:'minecraft:max_stack_size',value:max},{type:'minecraft:repair_cost',value:cost}]};
}
/** @param {number} slot @param {Stack|null} value @param {number} [sequence] @returns {Slot} */
function entry(slot,value,sequence=1){
  return {kind:value?'resolved':'empty',value,reason:null,source:{slot,kind:'setSlot',sequence,stateId:sequence,windowId:slot<0?-1:1}};
}
/** @param {Record<number,Stack>} data @param {Snapshot['layout']} [layout] @returns {Snapshot} */
function menu(data,layout=menuWindowLayout('minecraft:generic_9x3')){
  return {scope,layout,windowId:1,windowRef:'box',generation:1,stateId:1,lastSequence:1,lastFullSequence:1,
    slots:Array.from({length:layout.slotCount},(_,i)=>entry(i,data[i]??null)),cursor:entry(-1,null)};
}
/** @param {Snapshot} before @param {Request} input */
function plan(before,input){
  const result=planStock(input,before);
  assert.ok(result.ok,JSON.stringify(result));
  return result;
}

/** 用实际事务逐击核对可执行数量，计划初值不能提前计入已转移。
 * @param {Snapshot} before @param {Request} input */
async function execute(before,input){
  const result=plan(before,input),clock=new FakeClock();
  const context={...scope,executionGeneration:1,contextRef:'store',operationRef:'stock',parentContextRef:null,
    authorizationScope:{botRef:'bot',permissions:['window']},clock,signal:new AbortController().signal,
    deadlineMonoMs:5000,operationDeadlineMonoMs:5000};
  /** @type {import('../src/contracts/kernel.js').ControlLease} */
  const lease={...scope,executionGeneration:1,leaseRef:'hold',ownerOperationRef:'stock',resources:['hand','window'],
    leaseRevision:1,expiresAtMonoMs:5000,state:'granted'};
  let current=before;
  /** @param {State} value */const stack=value=>value.stack&&{...value.stack,count:value.count};
  const tx=createInventoryTransactions({snapshot:()=>current,validate:()=>({valid:true}),
    recovery:{prepare:()=>({}),validate:()=>({valid:true}),release:()=>{},send:async()=>assert.fail()},
    async sendClick(command,owner,_lease,fence){
      assert.equal(owner,context);assert.ok(result.targets.has(command.slot));assert.ok(fence.beforeSend());
      const next=predictInventoryPickup(current,command.slot,command.button),sequence=current.lastSequence+1;
      const slots=[...current.slots];slots[command.slot]=entry(command.slot,stack(next.slot),sequence);
      current={...current,slots,lastSequence:sequence,stateId:sequence,cursor:entry(-1,stack(next.cursor),sequence)};
      return {status:'sent'};
    }});
  try{
    const moved=input.stock.map(()=>0);
    for(const {kind,index,from,to,count} of result.steps){
      assert.equal(kind,'transfer');assert.equal(from>=before.layout.containerSlots,input.kind==='organize');
      assert.equal(to>=before.layout.containerSlots,input.kind==='restock');
      assert.equal(inventoryStackState(current.slots[from]).stack?.id,result.items[index].item);
      const claim=tx.prepareRecovery({from,to,count},context,lease);
      assert.equal(claim.status,'prepared');
      const action=await tx.moveStack({from,to,count},context,lease);
      assert.equal(action.status,'completed');assert.equal(action.moved,count);moved[index]+=action.moved;
      assert.equal(tx.finishRecovery(claim.claim,context).status,'settled');assert.equal(current.cursor?.kind,'empty');
    }
    assert.deepEqual(result.items.map(row=>row.plannedCount),moved);
    assert.ok(result.items.every(row=>row.movedCount===0));
    for(const [i,expected] of result.targets){
      assert.ok(sameInventoryStackState(inventoryStackState(current.slots[i]),expected));
      assert.equal(expected.stack?.count??0,expected.count);
    }
    assert.equal(clock.pendingCount,0);
    return result;
  }finally{tx.dispose();}
}

test('整理先合堆、再占空位，仅存入超出保留量的物品，短缺不从箱内倒取',async()=>{
  const before=menu({2:item('stone',60),5:item('bread',9),27:item('stone',20),28:item('bread',2),29:item('apple',8),30:item('torch',3)});
  const result=await execute(before,{kind:'organize',windowRef:'box',stock:[
    {item:'stone',count:7},{item:'bread',count:4},{item:'torch',count:0}]});
  assert.deepEqual(result.steps.map(s=>[s.index,s.from,s.to,s.count]),[[0,27,2,4],[0,27,0,9],[2,30,1,3]]);
  assert.equal(result.targets.size,63);assert.equal(result.targets.get(29)?.count,8);
  assert.deepEqual(result.items.map(r=>[r.requestedCount,r.plannedCount,r.missingCount,r.remainingCount]),
    [[7,13,0,13],[4,0,2,2],[0,3,0,3]]);
  assert.equal(inventoryStackState(before.slots[27]).count,20);
});

test('补给按配置顺序使用限定空格，物资不足和空间不足分别核算，超过目标不退回',async()=>{
  const before=menu({0:item('torch',64),4:item('torch',8),6:item('apple',2),8:item('bread',20),27:item('bread',63),29:item('egg',5,16)});
  const result=await execute(before,{kind:'restock',windowRef:'box',playerSlots:[27,28,29],containerSlots:[4,6,8],
    stock:[{item:'torch',count:16},{item:'apple',count:4},{item:'bread',count:70},{item:'egg',count:1}]});
  assert.deepEqual(result.items.map(r=>[r.plannedCount,r.missingCount,r.remainingCount]),[[8,8,16],[0,2,4],[1,0,7],[0,0,0]]);
  assert.deepEqual(result.steps.map(s=>[s.index,s.from,s.to,s.count]),[[0,4,28,8],[2,8,27,1]]);
  assert.equal(result.targets.size,6);assert.ok(!result.targets.has(0));
});

test('同名变体需样本，样本取自原窗口且只匹配同一组有效组件',async()=>{
  const named=item('bread',4,64,3);
  const before=menu({0:item('bread',9),1:named,2:item('apple',2),27:item('bread',3),
    28:{...named,count:1,components:[...named.components].reverse(),patch:[]}});
  /** @type {Request} */const input={kind:'restock',windowRef:'box',stock:[{item:'apple',count:1},{item:'bread',count:8}]};
  assert.deepEqual(planStock(input,before),{ok:false,reason:'ambiguousItem'});
  for(const likeSlot of [1,28]){
    const result=await execute(before,{...input,stock:[{item:'minecraft:bread',count:8,likeSlot}]});
    assert.deepEqual(result.steps,[{kind:'transfer',index:0,from:1,to:28,count:4}]);
    assert.equal(result.items[0].missingCount,3);assert.equal(result.items[0].remainingCount,7);
  }
  for(const likeSlot of [2,3])assert.deepEqual(planStock({...input,stock:[{item:'bread',count:1,likeSlot}]},before),
    {ok:false,reason:'itemMismatch'});
  assert.deepEqual(planStock({...input,containerSlots:[0],stock:[{item:'bread',count:1,likeSlot:1}]},before),
    {ok:false,reason:'invalidSlots'});
});

test('仅操作已同步且范围合法的存储窗口，未选择的未知格不参与统计',()=>{
  /** @type {Request} */const input={kind:'restock',windowRef:'box',stock:[{item:'bread',count:1}]};
  const before=menu({0:item('bread',1)});
  assert.deepEqual(planStock(input,{...before,windowRef:'next'}),{ok:false,reason:'windowChanged'});
  assert.deepEqual(planStock(input,{...before,lastFullSequence:null}),{ok:false,reason:'inventoryUnavailable'});
  assert.deepEqual(planStock(input,{...before,cursor:entry(-1,item('bread',1))}),{ok:false,reason:'cursorOccupied'});
  const partial={...before,slots:before.slots.map((row,i)=>i===4?null:row)};
  assert.deepEqual(planStock(input,partial),{ok:false,reason:'itemStackUnavailable'});
  assert.equal(plan(partial,{...input,containerSlots:[0]}).items[0].plannedCount,1);
  for(const wrong of [{playerSlots:[0]},{containerSlots:[27]},{playerSlots:[63]}])
    assert.deepEqual(planStock({...input,...wrong},before),{ok:false,reason:'invalidSlots'});
  assert.deepEqual(planStock(input,menu({},menuWindowLayout('minecraft:furnace'))),{ok:false,reason:'invalidSlots'});
  const horse=menu({2:item('bread',1)},horseWindowLayout(3));
  assert.deepEqual(planStock({...input,containerSlots:[1]},horse),{ok:false,reason:'invalidSlots'});
  const result=plan(horse,input);
  assert.equal(result.targets.size,45);assert.equal(result.steps[0].to,11);assert.ok(!result.targets.has(0));
});

test('潜影盒与收纳袋原位保留不妨碍其他转移，企图嵌套或搬袋整次拒绝',async()=>{
  const data={27:item('bread',3),28:item('red_shulker_box',1,1),29:item('bundle',1,1)};
  const box=menu(data,menuWindowLayout('minecraft:shulker_box'));
  /** @type {Request} */const input={kind:'organize',windowRef:'box',stock:[{item:'bread',count:1}]};
  assert.equal((await execute(box,input)).steps.length,1);
  for(const name of ['red_shulker_box','bundle']){
    const request={...input,stock:[...input.stock,{item:name,count:0}]};
    assert.deepEqual(planStock(request,box),{ok:false,reason:'unsupportedItem'});
    if(name==='red_shulker_box')assert.equal((await execute(menu(data),request)).steps.length,2);
  }
});

test('最大存储窗口按实际堆叠上限规划，过量、重复与非法零补给不返回部分计划',()=>{
  const large=menuWindowLayout('minecraft:generic_9x6');
  const before=menu(Object.fromEntries(Array.from({length:36},(_,i)=>[i,item('stone',99,120)])),large);
  /** @type {Request} */const input={kind:'restock',windowRef:'box',stock:[{item:'stone',count:3564}]};
  const result=plan(before,input);
  assert.equal(result.targets.size,90);assert.equal(result.targets.get(89)?.count,99);
  assert.equal(result.items[0].plannedCount,3564);assert.equal(result.steps.length,36);
  assert.deepEqual(planStock(input,menu({1:item('stone',100,120)})),{ok:false,reason:'capacityExceeded'});
  for(const stock of [[{item:'stone',count:0}],[{item:'stone',count:1},{item:'minecraft:stone',count:2}]])
    assert.deepEqual(planStock({...input,stock},before),{ok:false,reason:'invalidLayout'});
});
