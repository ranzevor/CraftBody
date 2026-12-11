import test from 'node:test';
import assert from 'node:assert/strict';
import { createInventoryTransactions, qualifiesFurnaceClick } from '../src/inventory/inventoryTransactions.js';
import { inventoryStackState } from '../src/inventory/inventoryItem.js';
import { menuWindowLayout } from '../src/inventory/windowLayout.js';
import { FakeClock } from './helpers/fakeClock.js';

/** @typedef {import('../src/contracts/inventory-transaction.js').InventoryTransactionSnapshot} Snapshot */
/** @typedef {import('../src/contracts/inventory-transaction.js').InventoryStack} Stack */
/** @typedef {import('../src/contracts/inventory-transaction.js').InventoryClickCommand} Command */
/** @typedef {import('../src/contracts/player-inventory.js').InventorySlot} Slot */
/** @param {string} name @param {number} count @param {string} [label] @returns {Stack} */
function item(name,count,label){
  const components=/** @type {{type:string,value:unknown}[]} */([{type:'minecraft:max_stack_size',value:name.endsWith('_bucket')?1:name==='bucket'?16:64}]);
  if(label)components.push({type:'minecraft:custom_name',value:label});
  return {id:'minecraft:'+name,count,components,patch:label?[{type:'minecraft:custom_name',value:label}]:[]};
}
/** @param {Record<number,Stack>} initial @param {{menu?:string,instantFuel?:boolean,burnDelay?:boolean,deferQuickBag?:boolean,instantInput?:boolean,outputName?:string,bucketName?:string}} [options] */
function fixture(initial,options={}){
  const clock=new FakeClock(),controller=new AbortController();
  const scope={sessionRef:'炉A',epoch:1,configurationEpoch:1,dimensionEpoch:1,entityRevision:1};
  const context=/** @type {import('../src/contracts/kernel.js').ActionContext} */(/** @type {unknown} */({...scope,clock,signal:controller.signal,deadlineMonoMs:2000}));
  const lease=/** @type {import('../src/contracts/kernel.js').ControlLease} */(/** @type {unknown} */({state:'granted'}));
  const layout=menuWindowLayout(options.menu??'minecraft:furnace');
  /** @param {number} slot @param {Stack|null} stack @param {number} sequence @returns {Slot} */
  function entry(slot,stack,sequence){return {kind:stack?'resolved':'empty',value:stack??{kind:'empty'},reason:null,
    source:{kind:'setSlot',windowId:slot<0?-1:4,slot,stateId:sequence,sequence}};}
  /** @type {Snapshot} */let state={scope,windowId:4,windowRef:'炉窗口',generation:3,stateId:1,lastFullSequence:1,lastSequence:1,layout,
    slots:Array.from({length:layout.slotCount},(_,i)=>entry(i,initial[i]??null,1)),cursor:entry(-1,null,1),properties:[{property:0,value:0}]};
  /** @type {ReturnType<typeof createInventoryTransactions>} */let service;
  /** @type {Command[]} */const writes=[];
  /** @type {number[]} */const confirms=[];
  let valid=true,delayed=()=>{};
  /** @type {(slot:number)=>void} */let atHead=()=>{};
  /** @type {(slot:number)=>void} */let afterWrite=()=>{};
  /** @param {number} slot */
  const stack=slot=>inventoryStackState(slot<0?state.cursor:state.slots[slot]).stack;
  /** @param {number} slot @param {Stack|null} value */
  function update(slot,value){const n=state.lastSequence+1,row=entry(slot,value,n);
    state={...state,stateId:n,lastSequence:n,...(slot<0?{cursor:row}:{slots:state.slots.map((old,i)=>i===slot?row:old)})};service.observe();}
  /** @param {number} value */
  function burn(value){state={...state,lastSequence:state.lastSequence+1,properties:[{property:0,value}]};service.observe();}
  /** @param {Stack} source @param {number} count */
  const counted=(source,count)=>count?{...source,count}:null;
  /** @param {Command} command */
  function server(command){
    const held=stack(-1),target=stack(command.slot),slot=command.slot;
    if(command.quickMove){
      assert.equal(slot,2);assert.equal(held,null);assert.ok(target);
      let left=target.count;
      /** @type {Map<number,Stack>} */const updates=new Map();
      for(let i=38;i>=3&&left>0;i--){
        const bag=stack(i);
        if(!bag||bag.id!==target.id||JSON.stringify(bag.components)!==JSON.stringify(target.components))continue;
        const n=Math.min(left,Number(bag.components[0].value)-bag.count);
        if(n){updates.set(i,{...bag,count:bag.count+n});left-=n;}
      }
      update(2,counted(target,left));
      const sync=()=>{for(const [i,value] of updates)update(i,value);};
      if(options.deferQuickBag)delayed=sync;else sync();
      return;
    }
    if(!held){
      assert.ok(target);const n=command.button===0?target.count:Math.ceil(target.count/2);
      update(slot,counted(target,target.count-n));update(-1,counted(target,n));return;
    }
    assert.notEqual(slot,2);
    assert.ok(!target||target.id===held.id);
    const place=Math.min(command.button===0?held.count:1,(slot===1&&held.id==='minecraft:bucket'?1:Number(held.components[0].value))-(target?.count??0));
    const total=(target?.count??0)+place;
    if(options.instantFuel&&slot===1){
      if(total>1)update(slot,counted(held,total-1));else if(held.id==='minecraft:lava_bucket')update(slot,item('bucket',1,options.bucketName));
      update(-1,counted(held,held.count-place));
      if(options.burnDelay)delayed=()=>burn(1600);else burn(1600);
    }else if(options.instantInput&&slot===0){
      if(total>1)update(slot,counted(held,total-1));
      update(-1,counted(held,held.count-place));update(2,item('iron_ingot',(stack(2)?.count??0)+1,options.outputName));
    }else{
      update(slot,counted(held,total));update(-1,counted(held,held.count-place));
    }
  }
  service=createInventoryTransactions({snapshot:()=>state,validate:()=>valid?{valid:true}:{valid:false,reason:'expired'},
    sendClick:async(command,ctx,l,fence)=>{
      atHead(command.slot);
      if(!fence.beforeSend())return {status:'notSent'};
      if(command.slot<3){
        const window=/** @type {any} */({scope:state.scope,generation:state.generation,window:{windowId:4,windowRef:state.windowRef,layout}});
        assert.equal(qualifiesFurnaceClick(fence,command,ctx,l,window),true);
        assert.equal(qualifiesFurnaceClick({},command,ctx,l,window),false);
        assert.equal(qualifiesFurnaceClick(fence,{...command,quickMove:command.quickMove?undefined:true},ctx,l,window),false);
        assert.equal(qualifiesFurnaceClick(fence,{...command,stateId:command.stateId+1},ctx,l,window),false);
        assert.equal(qualifiesFurnaceClick(fence,command,ctx,l,{...window,scope:{...scope,sessionRef:'炉B'}}),false);
        assert.equal(qualifiesFurnaceClick(fence,command,ctx,l,{...window,window:{...window.window,windowRef:'旧炉窗口'}}),false);
      }
      writes.push(command);setImmediate(()=>{afterWrite(command.slot);server(command);});return {status:'sent',effectRef:{}};
    }});
  const ports={current:()=>valid,confirm:(/** @type {import('../src/contracts/inventory-transaction.js').InventoryClickResult} */ result)=>{assert.ok(result.matchesPrediction);confirms.push(writes.length);}};
  return {context,lease,service,stack,writes,confirms,update,burn,controller,clock,release:()=>delayed(),dispose:()=>{valid=false;controller.abort();service.dispose();},
    atHead:(/** @type {(slot:number)=>void} */ f)=>{atHead=f;},afterWrite:(/** @type {(slot:number)=>void} */ f)=>{afterWrite=f;},
    changeWindow:()=>{state={...state,generation:state.generation+1,windowRef:'新窗口'};service.observe();},
    load:(/** @type {'input'|'fuel'} */ slot,/** @type {string} */ name,/** @type {number} */ count,/** @type {{sourceStack?:Stack,output?:string,outputStack?:Stack,fuelRemainder?:string}} */ extra={})=>
      service.furnaceLoad({slot,item:'minecraft:'+name,count,windowRef:'炉窗口',...extra},context,lease,ports),
    collect:(/** @type {number} */ count=0,/** @type {string} */ name='iron_ingot')=>service.furnaceCollect({item:'minecraft:'+name,windowRef:'炉窗口',...(count?{count}:{})},context,lease,ports)};
}
const turn=()=>new Promise(resolve=>setImmediate(resolve));

test('炉输入跨多个玩家栈精确加料，组件不兼容的原料留在原槽',async t=>{
  for(const menu of ['minecraft:furnace','minecraft:blast_furnace','minecraft:smoker']){
    const f=fixture({0:item('raw_iron',1),5:item('raw_iron',5,'保留'),6:item('raw_iron',3),7:item('raw_iron',5)},{menu});t.after(f.dispose);
    const r=await f.load('input','raw_iron',6);
    assert.equal(r.status,'completed',r.reason??'');assert.equal(r.movedCount,6);assert.equal(r.storedCount,0);
    assert.equal(f.stack(0)?.count,7);assert.equal(f.stack(5)?.count,5);assert.equal(f.stack(6),null);assert.equal(f.stack(7)?.count,2);
    assert.equal(f.stack(-1),null);assert.equal(f.writes.length,f.confirms.length);
  }
});
test('原料与燃料使用同一物品时，按规划的组件组分别从背包取用',async t=>{
  const f=fixture({3:item('oak_log',3,'烧炭原料'),4:item('oak_log',3,'燃料')});t.after(f.dispose);
  const missing=await f.load('fuel','oak_log',2,{sourceStack:item('oak_log',1,'缺货')});
  assert.equal(missing.status,'notSent');assert.equal(f.writes.length,0);
  const fuel=await f.load('fuel','oak_log',3,{sourceStack:item('oak_log',1,'燃料')});
  assert.equal(fuel.movedCount,3);assert.equal(f.stack(4),null);assert.equal(f.stack(3)?.count,3);
  const raw=await f.load('input','oak_log',3,{sourceStack:item('oak_log',1,'烧炭原料')});
  assert.equal(raw.movedCount,3);assert.equal(f.stack(3),null);
  assert.equal(f.stack(0)?.components[1].value,'烧炭原料');assert.equal(f.stack(1)?.components[1].value,'燃料');
});
test('属性独立刷新仍可装料，服务器立即耗掉的燃料按新点火与余桶确认',async t=>{
  const f=fixture({3:item('coal',1)},{instantFuel:true,burnDelay:true});t.after(f.dispose);
  f.atHead(slot=>{if(slot===3)f.burn(0);});
  const action=f.load('fuel','coal',1);
  for(let i=0;i<8;i++)await turn();
  assert.equal(f.stack(-1),null);assert.equal(f.writes.length,2);assert.equal(f.service.readyToClose(),false);
  f.release();const result=await action;
  assert.equal(result.status,'completed',result.reason??'');assert.equal(result.movedCount,1);assert.equal(f.stack(1),null);assert.equal(f.writes.length,2);
  const lava=fixture({8:item('lava_bucket',1)},{instantFuel:true});t.after(lava.dispose);
  const bucket=await lava.load('fuel','lava_bucket',1,{fuelRemainder:'minecraft:bucket'});
  assert.equal(bucket.status,'completed',bucket.reason??'');assert.equal(bucket.movedCount,1);assert.equal(lava.stack(1)?.id,'minecraft:bucket');
  const iron=fixture({9:item('raw_iron',1)},{instantInput:true});t.after(iron.dispose);
  const made=await iron.load('input','raw_iron',1,{output:'minecraft:iron_ingot'});
  assert.equal(made.status,'completed',made.reason??'');assert.equal(made.movedCount,1);assert.equal(iron.stack(2)?.count,1);
});
test('即时转换只采用本配方完整产物组件与原版余桶，其他同名物品不构成转入证明',async t=>{
  const positive=fixture({3:item('raw_iron',1)},{instantInput:true,outputName:'定制铸件'});t.after(positive.dispose);
  assert.equal((await positive.load('input','raw_iron',1,{output:'minecraft:iron_ingot',outputStack:item('iron_ingot',1,'定制铸件')})).status,'completed');
  for(const input of [true,false]){
    const f=input?fixture({3:item('raw_iron',1)},{instantInput:true,outputName:'其他来源'}):
      fixture({3:item('lava_bucket',1)},{instantFuel:true,bucketName:'其他来源'});t.after(f.dispose);
    const p=input?f.load('input','raw_iron',1,{output:'minecraft:iron_ingot',outputStack:item('iron_ingot',1,'预期')}):
      f.load('fuel','lava_bucket',1,{fuelRemainder:'minecraft:bucket'});
    for(let i=0;i<8;i++)await turn();
    f.clock.advanceTo(f.context.deadlineMonoMs);
    const rejected=await p;assert.equal(rejected.status,'unknown');assert.equal(rejected.movedCount,0);assert.equal(f.writes.length,2);
  }
});
test('现有成品按整堆或合法半堆链取回并确认入仓，保留余量及组件',async t=>{
  for(const count of [4,6,7,8]){
    const f=fixture({2:item('iron_ingot',8,'工件'),4:item('iron_ingot',62,'工件'),6:item('iron_ingot',11)});t.after(f.dispose);
    const r=await f.collect(count===8?0:count);
    assert.equal(r.status,'completed',r.reason??'');assert.deepEqual([r.requestedCount,r.movedCount,r.storedCount],[count,count,count]);
    assert.equal(f.stack(2)?.count??0,8-count);assert.equal(f.stack(-1),null);assert.equal(f.stack(4)?.count,64);
    assert.equal(f.stack(6)?.count,11);assert.equal(f.stack(3)?.count,count-2);
  }
});
test('快速取回只用完整可见的精确背包容量，实际成品和每个目标仓格齐备才完成',async t=>{
  const bag=Object.fromEntries(Array.from({length:36},(_,i)=>[i+3,item('stone',64)]));
  for(const [a,b] of [[1,0],[2,1]]){
    const f=fixture({...bag,2:item('iron_ingot',8),7:item('iron_ingot',64-a),12:item('iron_ingot',64-b)});t.after(f.dispose);
    const result=await f.collect(a+b);
    assert.deepEqual([result.status,result.movedCount,result.storedCount],['completed',a+b,a+b]);
    assert.equal(f.writes.length,1);assert.equal(f.writes[0].quickMove,true);
    assert.equal(f.stack(2)?.count,8-a-b);assert.equal(f.stack(7)?.count,64);assert.equal(f.stack(12)?.count,64);assert.equal(f.stack(-1),null);
  }
  for(const replacement of [item('iron_ingot',62),item('iron_ingot',63),null]){
    const f=fixture({...bag,2:item('iron_ingot',8),7:item('iron_ingot',63)});t.after(f.dispose);
    f.atHead(slot=>{if(slot===2)f.update(7,replacement);});
    const denied=await f.collect(1);assert.equal(denied.status,'notSent');assert.equal(f.writes.length,0);
  }
  const waiting=fixture({...bag,2:item('iron_ingot',8),7:item('iron_ingot',63)},{deferQuickBag:true});t.after(waiting.dispose);
  const request=waiting.collect(1);
  for(let i=0;i<8;i++)await turn();assert.equal(waiting.writes.length,1);assert.equal(waiting.service.readyToClose(),false);
  waiting.controller.abort();const incomplete=await request;assert.deepEqual([incomplete.status,incomplete.storedCount],['unknown',0]);
  assert.equal(waiting.service.readyToClose(),false);waiting.release();assert.equal(waiting.service.readyToClose(),true);
});
test('首次已确认投料使用投入前的队头快照，取包过程中旧材料的产物已计入基线',async t=>{
  const f=fixture({0:item('raw_iron',1),3:item('raw_iron',2)});t.after(f.dispose);
  f.afterWrite(slot=>{if(slot===3){f.update(0,null);f.update(2,item('iron_ingot',1));}});
  f.atHead(slot=>{if(slot===0)f.burn(333);});
  const r=await f.load('input','raw_iron',1,{output:'minecraft:iron_ingot'});
  assert.equal(r.status,'completed',r.reason??'');assert.ok(r.firstInputDeposit);
  assert.equal(inventoryStackState(r.firstInputDeposit.slots[0]).count,0);
  assert.equal(inventoryStackState(r.firstInputDeposit.slots[2]).count,1);
  assert.equal(r.firstInputDeposit.properties?.find(row=>row.property===0)?.value,333);
  assert.equal(f.stack(0)?.count,1);
});
test('少于下一半、数量不足、满仓或错误产物时零写；普通转移不能提取炉格',async t=>{
  const f=fixture({2:item('iron_ingot',8)});t.after(f.dispose);
  for(const [n,reason] of /** @type {const} */([[1,'exactOutputUnavailable'],[9,'outputInsufficient']])){
    assert.equal((await f.collect(n)).reason,reason);
  }
  assert.equal((await f.collect(1,'gold_ingot')).reason,'outputUnavailable');
  assert.equal(f.writes.length,0);
  assert.equal((await f.service.moveStack({from:2,to:3},f.context,f.lease)).status,'notSent');
  await assert.rejects(f.service.click({slot:1,button:0},f.context,f.lease),/专用/);
  const full=fixture({...Object.fromEntries(Array.from({length:36},(_,i)=>[i+3,item('stone',64)])),2:item('iron_ingot',2)});
  t.after(full.dispose);assert.equal((await full.collect()).reason,'noOutputSpace');assert.equal(full.writes.length,0);
  const bucket=fixture({3:item('bucket',2)});t.after(bucket.dispose);
  assert.equal((await bucket.load('fuel','bucket',2)).reason,'targetCapacityInsufficient');assert.equal(bucket.writes.length,0);
});
test('队头换炉或最后一个可用包格失效均禁止取出，已产生回执的批次保留',async t=>{
  const f=fixture({2:item('iron_ingot',3)});t.after(f.dispose);
  f.atHead(slot=>{if(slot===2)f.changeWindow();});
  assert.equal((await f.collect()).status,'notSent');assert.equal(f.writes.length,0);
  const full=fixture({...Object.fromEntries(Array.from({length:35},(_,i)=>[i+3,item('stone',64)])),2:item('iron_ingot',4)});
  t.after(full.dispose);full.atHead(slot=>{if(slot===2)full.update(38,item('stone',64));});
  const refused=await full.collect();assert.equal(refused.status,'notSent');assert.equal(full.writes.length,0);
  const later=fixture({2:item('iron_ingot',8)});t.after(later.dispose);let removed=false;
  later.atHead(slot=>{if(slot===2 && removed)later.update(2,item('iron_ingot',5));if(slot===2)removed=true;});
  const part=await later.collect(6);assert.deepEqual([part.status,part.movedCount,part.storedCount],['partial',4,4]);assert.equal(later.writes.filter(c=>c.slot===2).length,1);
});
test('已经发出的结果点击遇上服务器新增产物，报告实际光标数量并停止后续写入',async t=>{
  const f=fixture({2:item('iron_ingot',8)});t.after(f.dispose);
  f.afterWrite(slot=>{if(slot===2)f.update(2,item('iron_ingot',9));});
  const r=await f.collect(4);
  assert.equal(r.status,'unknown');assert.equal(r.reason,'serverChangedOutcome');assert.equal(r.movedCount,5);assert.equal(r.storedCount,0);
  assert.equal(f.writes.length,1);assert.equal(f.stack(-1)?.count,5);assert.equal(f.stack(2)?.count,4);
});
test('只有光标消失尚未确认点火时中断，不再次投料且不虚报已燃烧',async t=>{
  const f=fixture({4:item('coal',1)},{instantFuel:true,burnDelay:true});t.after(f.dispose);
  const pending=f.load('fuel','coal',1);for(let i=0;i<8;i++)await turn();f.controller.abort();
  const r=await pending;
  assert.equal(r.status,'unknown');assert.equal(r.movedCount,0);assert.equal(f.writes.length,2);assert.equal(f.service.readyToClose(),false);
  f.release();assert.equal(f.service.readyToClose(),true);
});
