import test from 'node:test';
import assert from 'node:assert/strict';
import { planCrafterGrid } from '../src/inventory/crafterGrid.js';
import { inventoryMaxStackSize, inventoryStackState, sameInventoryItem } from '../src/inventory/inventoryItem.js';
import { menuWindowLayout } from '../src/inventory/windowLayout.js';

/** @typedef {import('../src/contracts/inventory-transaction.js').InventoryTransactionSnapshot} View */
/** @typedef {import('../src/contracts/inventory-transaction.js').InventoryStack} Stack */
/** @typedef {import('../src/contracts/crafter.js').GridCell} GridCell */
/** @param {string} id @param {number} [count] @param {string} [label] @param {number} [max] @returns {Stack} */
function item(id,count=1,label='',max=64){
  const components=/** @type {{type:string,value:unknown}[]} */([{type:'minecraft:max_stack_size',value:max}]);
  if(label)components.push({type:'minecraft:custom_name',value:label});
  return {id:'minecraft:'+id,count,components,patch:[]};
}
/** @param {Record<number,GridCell>} [cells] */
function grid(cells={}){return Array.from({length:9},(_,i)=>cells[i]??null);}
/** @param {Stack} stack @param {number} count */
function remaining(stack,count){return count?{...stack,count}:null;}
/** @param {Record<number,Stack|undefined>} initial @returns {View} */
function menu(initial){
  /** @param {number} slot @returns {import('../src/contracts/player-inventory.js').InventorySlot} */
  const entry=slot=>({kind:initial[slot]?'resolved':'empty',value:initial[slot]??null,reason:null,
    source:{kind:'windowItems',slot,windowId:3,stateId:1,sequence:1}});
  return {scope:{sessionRef:'crafter',epoch:1,configurationEpoch:1,dimensionEpoch:1,entityRevision:1},
    layout:menuWindowLayout('minecraft:crafter_3x3'),generation:1,windowId:3,windowRef:'grid',
    lastFullSequence:1,lastSequence:1,stateId:1,slots:Array.from({length:46},(_,i)=>entry(i)),cursor:entry(-1)};
}

/** 独立按普通左右键回放。逐击检查实际变化、可收尾空间、组件与容量，不从规划结果推导预期数量。
 * @param {GridCell[]} request @param {View} view */
function replay(request,view){
  const plan=planCrafterGrid(request,view);
  assert.ok(plan.ok,plan.ok?'':plan.reason);
  const cells=view.slots.slice(0,45).map(slot=>inventoryStackState(slot).stack),original=[...cells];
  /** @type {Stack|null} */let held=null;
  for(const {slot,button} of plan.clicks){
    assert.ok(Number.isInteger(slot)&&slot>=0&&slot<45);assert.ok(button===0||button===1);
    const target=cells[slot];
    if(!held){
      assert.ok(target);
      const count=button===0?target.count:Math.ceil(target.count/2);
      if(slot<9){
        const max=Math.min(99,inventoryMaxStackSize(target));
        const room=cells.slice(9).reduce((n,value)=>n+(!value?max:sameInventoryItem(value,target)?max-value.count:0),0);
        assert.ok(room>=count,'拾取前必须能把整份光标物品归还背包');
      }
      held={...target,count};
      cells[slot]=remaining(target,target.count-count);
    }else{
      assert.ok(!target||sameInventoryItem(target,held));
      const count=Math.min(button===0?held.count:1,Math.min(99,inventoryMaxStackSize(held))-(target?.count??0));
      assert.ok(count>0,'不可点击容量已满的格子');
      cells[slot]={...held,count:count+(target?.count??0)};
      held=remaining(held,held.count-count);
    }
  }
  assert.equal(held,null);assert.equal(plan.targets.length,45);
  for(const [i,expected] of plan.targets.entries()){
    const value=cells[i];
    assert.ok(sameInventoryItem(expected.stack,value));
    assert.equal(expected.count,value?.count??0);assert.equal(expected.stack?.count??0,expected.count);
    assert.equal(original[i],inventoryStackState(view.slots[i]).stack);
  }
  for(const [i,row] of request.entries()){
    const value=cells[i];
    assert.equal(value?.count??0,row?.count??0);
    if(!row)continue;
    assert.equal(value?.id,row.item.includes(':')?row.item:'minecraft:'+row.item);
    if(row.likeSlot!==undefined)assert.ok(sameInventoryItem(value,original[row.likeSlot]));
  }
  return plan;
}

const full=Object.fromEntries(Array.from({length:36},(_,i)=>[i+9,item('dirt',64)]));
const stone={item:'stone',count:1};

test('九格从一堆分配，满格、空格与同组件样本均以初始库存为准',()=>{
  const nine=Array.from({length:9},()=>stone);
  const result=replay(nine,menu({9:item('stone',9),10:item('dirt'),45:item('stone',64,'预览')}));
  assert.equal(result.clicks.length,10);assert.equal(result.targets[9].count,0);
  assert.equal(result.targets[10].count,1);
  assert.deepEqual(replay(grid({0:stone}),menu({0:item('stone'),45:item('stone',1,'异名')})).clicks,[]);
  const split=replay(grid({4:{item:'minecraft:stone',count:63}}),menu({44:item('stone',64)}));
  assert.equal(split.clicks.length,3);assert.equal(split.targets[44].count,1);
});

test('清空余料先合入同组件背包，再占空位，不动其他堆',()=>{
  const view=menu({0:item('stone',8),9:item('stone',62),10:item('stone',5,'保留'),45:item('stone')});
  const result=replay(grid(),view);
  assert.deepEqual(result.targets.slice(9,12).map(s=>s.count),[64,5,6]);
  assert.ok(!result.clicks.some(c=>c.slot===10));
});

test('同名不同组件必须由原样本消歧，样本自身可在布局中移动',()=>{
  const view=menu({0:item('stone',2,'甲'),9:item('stone',3,'乙')});
  assert.deepEqual(planCrafterGrid(grid({0:stone}),view),{ok:false,reason:'ambiguousItem'});
  const result=replay(grid({0:{...stone,likeSlot:9},1:{...stone,count:2,likeSlot:0}}),view);
  assert.equal(result.targets[9].count,2);
  assert.deepEqual(planCrafterGrid(grid({1:{...stone,count:3,likeSlot:0}}),view),{ok:false,reason:'quantityMismatch'});
});

test('不可从预览取料、取样或推断产量；预览未解析也不妨碍九格配料',()=>{
  const view=menu({45:item('stone',64)});
  assert.deepEqual(planCrafterGrid(grid({0:stone}),view),{ok:false,reason:'quantityMismatch'});
  assert.deepEqual(planCrafterGrid(grid({0:{...stone,likeSlot:45}}),view),{ok:false,reason:'invalidSlots'});
  const stocked=menu({9:item('stone')});
  replay(grid({0:stone}),{...stocked,slots:[...stocked.slots.slice(0,45),null]});
});

test('背包已满时先投放可用材料腾位，必要时改换机器清格顺序',()=>{
  const coal={item:'coal',count:1};
  const loaded=replay(grid({1:coal}),menu({...full,0:item('stone'),9:item('coal')}));
  assert.deepEqual(loaded.clicks.map(c=>c.slot),[9,1,0,9]);
  const tight={...full,0:item('stone'),1:item('clay'),9:item('coal')};
  const ordered=replay(grid({1:coal}),menu({...tight,44:undefined}));
  assert.equal(ordered.clicks[0].slot,1);
  assert.deepEqual(planCrafterGrid(grid({1:coal}),menu(tight)),{ok:false,reason:'capacityExceeded'});
});

test('收尾容量限制的是拾取数量；可分段取回，不可透支满背包',()=>{
  const keep=grid({0:{...stone,count:24}}),view=menu({...full,0:item('stone',64),9:item('stone',24)});
  const result=replay(keep,view);
  assert.equal(result.clicks[0].button,1);assert.equal(result.targets[9].count,64);
  const shifted=grid({0:{...stone,count:24},1:{...stone,count:40}});
  replay(shifted,menu({...full,0:item('stone',64),9:item('stone',32)}));
  const feed=replay(shifted,menu({...full,0:item('stone',64),9:item('stone',33)}));
  assert.equal(feed.clicks[0].slot,9);
  assert.deepEqual(planCrafterGrid(shifted,menu({...full,0:item('stone',64)})),{ok:false,reason:'capacityExceeded'});
});

test('满包只能接收三件时先由同种玩家堆补足两件，再半取五件，恰好回收到上限',()=>{
  const eggs=(/** @type {number} */ n)=>item('egg',n,'',16);
  const goal=grid({0:{item:'egg',count:5}});
  const plan=replay(goal,menu({...full,0:eggs(8),9:eggs(13)}));
  assert.equal(plan.targets[0].count,5);assert.equal(plan.targets[9].count,16);
  assert.equal(plan.clicks[0].slot,9);assert.deepEqual(plan.clicks.slice(-2),[{slot:0,button:1},{slot:9,button:0}]);
  assert.deepEqual(planCrafterGrid(goal,menu({...full,0:eggs(8),9:eggs(14)})),{ok:false,reason:'capacityExceeded'});
  const high=grid({0:{item:'egg',count:14}});
  assert.deepEqual(planCrafterGrid(high,menu({...full,0:eggs(16),9:eggs(14)})),{ok:false,reason:'capacityExceeded'});
});

test('容量不足只合并本次需要改变的材料，不为腾位移动无关物品',()=>{
  const view=menu({...full,0:item('stone'),1:item('coal',3),9:item('coal',31),10:item('coal',32)});
  const ok=replay(grid({1:{item:'coal',count:2}}),view);
  assert.ok(ok.clicks.every(c=>[0,1,9,10].includes(c.slot)));
  assert.deepEqual(planCrafterGrid(grid({1:{item:'coal',count:3}}),view),{ok:false,reason:'capacityExceeded'});
});

test('拒绝非法布局、错误样本、短缺、超量、特殊点击及未同步的库存',()=>{
  const view=menu({9:item('stone',2),10:item('dirt'),11:item('ender_pearl',16,'',16)});
  /** @type {[GridCell[],View,string][]} */const cases=[
    [[stone],view,'invalidLayout'],[grid({0:{...stone,count:0}}),view,'invalidLayout'],
    [grid({0:{...stone,count:1.5}}),view,'invalidLayout'],[grid({0:{...stone,likeSlot:10}}),view,'itemMismatch'],
    [grid({0:{...stone,likeSlot:44}}),view,'itemMismatch'],[grid({0:stone,1:stone,2:stone}),view,'quantityMismatch'],
    [grid({0:{item:'ender_pearl',count:17}}),view,'capacityExceeded'],
    [grid(),menu({0:item('bundle',1,'',1)}),'unsupportedItem'],
    [grid(),{...view,stateId:null},'inventoryUnavailable'],[grid(),{...view,cursor:view.slots[9]},'cursorOccupied'],
    [grid(),{...view,slots:view.slots.map((row,i)=>i===44?null:row)},'itemStackUnavailable']
  ];
  for(const [goal,initial,reason] of cases)assert.deepEqual(planCrafterGrid(goal,initial),{ok:false,reason});
  replay(grid({0:{item:'ender_pearl',count:16}}),view);
  replay(grid({0:stone}),menu({9:item('stone'),10:item('bundle',1,'',1)}));
});
