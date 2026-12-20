import test from 'node:test';
import assert from 'node:assert/strict';
import { planArrangement } from '../src/inventory/arrangement.js';
import { inventoryStackState, sameInventoryItem, sameInventoryStackState } from '../src/inventory/inventoryItem.js';
import { createInventoryTransactions, predictInventoryPickup } from '../src/inventory/inventoryTransactions.js';
import { playerWindowLayout, menuWindowLayout, horseWindowLayout } from '../src/inventory/windowLayout.js';
import { FakeClock } from './helpers/fakeClock.js';

/** @typedef {import('../src/contracts/arrangement.js').ArrangeRequest} Request */
/** @typedef {import('../src/contracts/inventory-transaction.js').InventoryStack} Stack */
/** @typedef {import('../src/contracts/inventory-transaction.js').InventoryStackState} State */
/** @typedef {import('../src/contracts/inventory-transaction.js').InventoryTransactionSnapshot} Snapshot */
/** @typedef {import('../src/contracts/player-inventory.js').InventorySlot} Slot */
const scope={sessionRef:'arrange',epoch:1,configurationEpoch:1,dimensionEpoch:1,entityRevision:1};

/** @param {string} id @param {number} count @param {number} [maximum] @param {number} [cost] @returns {Stack} */
function stack(id,count,maximum=64,cost=0){
  return {id:'minecraft:'+id,count,components:[{type:'minecraft:max_stack_size',value:maximum},{type:'minecraft:repair_cost',value:cost}]};
}
/** @param {number} index @param {Stack|null} value @param {number} windowId @param {number} [sequence] @returns {Slot} */
function slot(index,value,windowId,sequence=1){
  return {kind:value?'resolved':'empty',value,reason:null,source:{sequence,slot:index,kind:'setSlot',windowId,stateId:sequence}};
}
/** @param {Record<number,Stack|null>} entries @param {Snapshot['layout']} [layout] @returns {Snapshot} */
function snapshot(entries,layout=playerWindowLayout){
  const windowId=layout.kind==='player'?0:4;
  return {scope,windowId,generation:1,windowRef:windowId?'chest':null,stateId:1,lastSequence:1,lastFullSequence:1,layout,
    slots:Array.from({length:layout.slotCount},(_,i)=>slot(i,entries[i]??null,windowId)),cursor:slot(-1,null,windowId)};
}
/** @param {Snapshot} before @param {Request} input */
function plan(before,input){
  const result=planArrangement(input,before);
  assert.ok(result.ok,JSON.stringify(result));
  assert.ok(result.steps.length<=input.layout.length*2);
  return result;
}
/** @param {Snapshot} before @param {Request} input @param {import('../src/contracts/arrangement.js').ArrangeReason} reason */
function reject(before,input,reason){
  const result=planArrangement(input,before);
  assert.ok(!result.ok);assert.equal(result.reason,reason);assert.equal(Object.hasOwn(result,'steps'),false);
  return result.slots;
}

/** 用库存事务的实际点击和恢复契约逐步核验目标，点击的回包按预测更新。
 * @param {Snapshot} before @param {Request} input */
async function execute(before,input){
  const {steps,targets}=plan(before,input),clock=new FakeClock();
  const context={...scope,executionGeneration:1,contextRef:'layout',operationRef:'arrange',parentContextRef:null,
    authorizationScope:{botRef:'bot',permissions:['window']},clock,signal:new AbortController().signal,
    deadlineMonoMs:5000,operationDeadlineMonoMs:5000};
  /** @type {import('../src/contracts/kernel.js').ControlLease} */
  const lease={...scope,executionGeneration:1,leaseRef:'lease',ownerOperationRef:'arrange',resources:['hand','window'],
    leaseRevision:1,expiresAtMonoMs:5000,state:'granted'};
  let current=before;
  /** @param {State} value */
  const materialize=value=>value.stack&&{...value.stack,count:value.count};
  const service=createInventoryTransactions({snapshot:()=>current,validate:()=>({valid:true}),
    recovery:{prepare:()=>({}),prepareSwap:()=>({}),validate:()=>({valid:true}),release:()=>{},send:async()=>assert.fail()},
    async sendClick(command,owner,_lease,fence){
      assert.equal(owner,context);assert.ok(targets.has(command.slot));assert.ok(fence.beforeSend());
      const next=predictInventoryPickup(current,command.slot,command.button),sequence=current.lastSequence+1;
      const slots=[...current.slots];
      slots[command.slot]=slot(command.slot,materialize(next.slot),current.windowId,sequence);
      current={...current,slots,stateId:sequence,lastSequence:sequence,cursor:slot(-1,materialize(next.cursor),current.windowId,sequence)};
      return {status:'sent'};
    }});
  try{
    for(const {kind,from,to,count} of steps){
      const first=inventoryStackState(current.slots[from]),second=inventoryStackState(current.slots[to]);
      assert.ok(first.stack);
      if(kind==='swap'){assert.ok(second.stack&&!sameInventoryItem(first.stack,second.stack));assert.equal(count,first.count);}
      const prepared=kind==='swap'?service.prepareSwapRecovery({from,to},context,lease):
        service.prepareRecovery({from,to,count},context,lease);
      assert.equal(prepared.status,'prepared');
      const result=await (kind==='swap'?service.swapStacks({from,to},context,lease):service.moveStack({from,to,count},context,lease));
      assert.equal(result.status,'completed');
      assert.equal(service.finishRecovery(prepared.claim,context).status,'settled');
      assert.equal(current.cursor?.kind,'empty');
    }
    for(const [index,value] of targets)assert.ok(sameInventoryStackState(inventoryStackState(current.slots[index]),value));
    for(let i=0;i<before.slots.length;i++)if(!targets.has(i))assert.equal(current.slots[i],before.slots[i]);
    assert.equal(clock.pendingCount,0);
    return current;
  }finally{service.dispose();}
}

test('背包无空槽也能交换循环，目标顺序不影响计划，已满足时不动库存',async()=>{
  const before=snapshot({9:stack('bread',2),10:stack('apple',3),36:stack('dirt',1),44:stack('bread',32)});
  const layout=[{slot:9,item:'apple',count:3},{slot:10,item:'dirt',count:1},{slot:36,item:'minecraft:bread',count:2}];
  const {steps}=plan(before,{layout});
  assert.deepEqual(steps.map(s=>s.kind),['swap','swap']);
  assert.deepEqual(plan(before,{layout:[...layout].reverse()}).steps,steps);
  const after=await execute(before,{layout});
  assert.deepEqual(plan(after,{layout}).steps,[]);
  assert.equal(inventoryStackState(before.slots[9]).stack?.id,'minecraft:bread');
});

test('同类余堆合并腾格后精确拆分，按有效组件分组，补丁和组件顺序不影响归组',async()=>{
  const a=stack('bread',7),b={...a,count:5,components:[...a.components].reverse(),patch:[{type:'minecraft:repair_cost',value:0}]};
  const before=snapshot({9:a,10:b,11:stack('apple',9)});
  const layout=[{slot:9,item:'bread',count:12},{slot:10,item:'apple',count:4},{slot:11,item:'apple',count:5}];
  const {steps}=plan(before,{layout});
  assert.deepEqual(steps,[{kind:'transfer',from:10,to:9,count:5},{kind:'transfer',from:11,to:10,count:4}]);
  await execute(before,{layout});
});

test('同名变体必须绑定初态样本，数量逐变体守恒，未选范围内的物品不能补差',async()=>{
  const before=snapshot({9:stack('bread',3,64,1),10:stack('bread',5,64,2),11:stack('bread',2,64,1)});
  const first={slot:9,item:'bread',count:5,likeSlot:10},second={slot:10,item:'bread',count:3,likeSlot:9};
  assert.deepEqual(reject(before,{layout:[{slot:9,item:'bread',count:5},second]},'ambiguousItem'),[9,10]);
  reject(before,{layout:[{...first,item:'apple'},second]},'itemMismatch');
  reject(before,{layout:[{...first,likeSlot:11},second]},'invalidLayout');
  reject(before,{layout:[{...first,count:4},{...second,count:4}]},'quantityMismatch');
  reject(before,{layout:[first,{...second,count:5}]},'quantityMismatch');
  const after=await execute(before,{layout:[first,second]});
  assert.deepEqual(inventoryStackState(after.slots[9]).stack,stack('bread',5,64,2));
  assert.deepEqual(inventoryStackState(after.slots[10]).stack,stack('bread',3,64,1));
});

test('多格缺货一次列出全部目标，缺货不掩盖后续样本错误或容量冲突',()=>{
  const bread={slot:9,item:'bread',count:3},apple={slot:10,item:'apple',count:2};
  assert.deepEqual(reject(snapshot({}),{layout:[apple,bread]},'quantityMismatch'),[9,10]);
  const before=snapshot({10:stack('apple',1,1)});
  assert.deepEqual(reject(before,{layout:[bread,{...apple,likeSlot:9}]},'itemMismatch'),[9,10]);
  assert.deepEqual(reject(before,{layout:[bread,apple]},'capacityExceeded'),[10]);
});

test('缺货与合并数量失衡一并报告，只列出涉及的组件变体和无来源目标',()=>{
  const before=snapshot({10:stack('bread',1),11:stack('bread',2),12:stack('bread',3,64,1),13:stack('apple',4)});
  const layout=[{slot:9,item:'dirt',count:1},{slot:10,count:0},{slot:11,item:'bread',count:4,likeSlot:10},
    {slot:12,item:'bread',count:3,likeSlot:12},{slot:13,item:'stone',count:1},{slot:14,item:'apple',count:3}];
  assert.deepEqual(reject(before,{layout},'quantityMismatch'),[9,10,11,13,14]);
});

test('拒绝非法布局、不同窗口、装备格与光标占用，未涉及的未解析槽不会阻止排列',()=>{
  const before=snapshot({9:stack('bread',2)}),source={slot:9,count:0},target={slot:10,item:'bread',count:2};
  const request={layout:[source,target]};
  for(const layout of [[],[source,source],[{...source,item:'bread'}],[{...target,count:100}],[{slot:10,count:2}]])
    reject(before,{layout},'invalidLayout');
  for(const index of [0,5,8,45,46])assert.deepEqual(reject(before,{layout:[source,{...target,slot:index}]},'invalidSlots'),[index]);
  reject(before,{...request,windowRef:'chest'},'windowChanged');
  reject({...before,stateId:null},request,'inventoryUnavailable');
  reject({...before,lastFullSequence:null},request,'inventoryUnavailable');
  reject({...before,cursor:null},request,'itemStackUnavailable');
  reject({...before,cursor:slot(-1,stack('dirt',1),0)},request,'cursorOccupied');
  const slots=[...before.slots];slots[11]=null;
  assert.equal(plan({...before,slots},request).steps.length,1);
  slots[10]={...slot(10,null,0),kind:'unresolved',reason:'itemStackUnavailable'};
  assert.deepEqual(reject({...before,slots},request,'itemStackUnavailable'),[10]);
});

test('按物品组件和普通槽上限检查容量，收纳袋不能用普通点击拾取或交换',()=>{
  const layout=[{slot:9,item:'bread',count:3},{slot:10,count:0}];
  reject(snapshot({9:stack('bread',2,2),10:stack('bread',1,2)}),{layout},'capacityExceeded');
  reject(snapshot({9:stack('bread',100,100)}),{layout},'capacityExceeded');
  const before=snapshot({9:stack('bundle',1,1),10:stack('bread',2)});
  reject(before,{layout:[{slot:9,item:'bread',count:2},{slot:10,item:'bundle',count:1}]},'unsupportedItem');
  const placed=plan(before,{layout:[{slot:9,item:'bundle',count:1},{slot:10,count:0},{slot:11,item:'bread',count:2}]});
  assert.equal(placed.steps.length,1);assert.equal(placed.steps[0].from,10);
});

test('容器必须绑定当前引用，马匹只允许储物区和玩家区，工作站不作存储窗口处理',async()=>{
  const layout=[{slot:2,count:0},{slot:11,item:'bread',count:2}];
  for(const menu of [menuWindowLayout('minecraft:generic_9x1'),horseWindowLayout(3)]){
    const before=snapshot({2:stack('bread',2)},menu);
    reject(before,{layout},'windowChanged');
    reject(before,{layout,windowRef:'other'},'windowChanged');
    await execute(before,{layout,windowRef:'chest'});
  }
  for(const index of [0,1]){
    const horse=snapshot({},horseWindowLayout(3));
    reject(horse,{layout:[{slot:index,count:0}],windowRef:'chest'},'invalidSlots');
  }
  const furnace=snapshot({},menuWindowLayout('minecraft:furnace'));
  reject(furnace,{layout:[{slot:10,count:0}],windowRef:'chest'},'invalidSlots');
});

test('潜影盒内外循环先移走玩家槽的潜影盒，禁止临时或最终嵌套',async()=>{
  const before=snapshot({0:stack('dirt',1),27:stack('red_shulker_box',1,1),28:stack('apple',1)},menuWindowLayout('minecraft:shulker_box'));
  const layout=[{slot:0,item:'apple',count:1},{slot:27,item:'dirt',count:1},{slot:28,item:'red_shulker_box',count:1}];
  await execute(before,{windowRef:'chest',layout});
  reject(before,{windowRef:'chest',layout:[{slot:0,item:'red_shulker_box',count:1},{slot:27,item:'dirt',count:1}]},'unsupportedItem');
});

test('最大普通存储窗口的九十个目标可以整体交换，未借用外部暂存格',()=>{
  const entries=Array.from({length:90},(_,i)=>stack(i%2?'bread':'apple',1));
  const before=snapshot(entries,menuWindowLayout('minecraft:generic_9x6'));
  const layout=entries.map((_,index)=>({slot:index,item:index%2?'apple':'bread',count:1}));
  const result=plan(before,{windowRef:'chest',layout});
  assert.equal(result.steps.length,45);
  assert.ok(result.steps.every(s=>s.kind==='swap'&&s.from>=0&&s.to<90));
});

test('穷举三格两种物品的可行终态，逐步核算每种物品、数量和容量',()=>{
  const values=[-2,-1,0,1,2];
  /** @type {Map<string,number[][]>} */const groups=new Map();
  for(const a of values)for(const b of values)for(const c of values){
    const row=[a,b,c],key=[-1,1].map(sign=>row.reduce((n,v)=>n+Math.max(0,v*sign),0)).join(',');
    const rows=groups.get(key)??[];rows.push(row);groups.set(key,rows);
  }
  /** @param {number} n */const id=n=>n>0?'bread':'apple';
  for(const rows of groups.values())for(const initial of rows){
    const before=snapshot(Object.fromEntries(initial.map((n,i)=>[9+i,n?stack(id(n),Math.abs(n),2):null])));
    for(const target of rows){
      const current=[...initial];
      const layout=target.map((n,i)=>n?{slot:i+9,item:id(n),count:Math.abs(n)}:{slot:i+9,count:0});
      for(const step of plan(before,{layout}).steps){
        const a=step.from-9,b=step.to-9;
        assert.ok(a!==b&&a>=0&&a<3&&b>=0&&b<3&&step.count>0&&step.count<=Math.abs(current[a]));
        if(step.kind==='swap'){
          assert.ok(current[a]*current[b]<0);
          [current[a],current[b]]=[current[b],current[a]];
        }else{
          assert.ok(current[a]*current[b]>=0);
          const amount=Math.sign(current[a])*step.count;current[a]-=amount;current[b]+=amount;
          assert.ok(Math.abs(current[b])<=2);
        }
      }
      assert.deepEqual(current,target);
    }
  }
});
