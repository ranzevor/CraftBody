import test from 'node:test';
import assert from 'node:assert/strict';
import { createFurnaceControl } from '../src/bootstrap/furnaceControl.js';
import { furnaceFuels } from '../src/rules/furnaceRules.js';
import { createActionResult } from '../src/contracts/action-result.js';
import { FakeClock } from './helpers/fakeClock.js';

/** @typedef {Parameters<typeof createFurnaceControl>[0]} Ports */
/** @typedef {import('../src/contracts/recipes.js').Recipe} Recipe */
/** @typedef {import('../src/contracts/inventory-window.js').WindowSlot} Slot */
/** @param {string} id @param {number} count */
const stack=(id,count)=>({id:'minecraft:'+id,count,components:[{type:'minecraft:max_stack_size',value:64}],patch:[]});
/** @param {string|null} id @param {number} [count] @returns {Slot} */
const slot=(id,count=1)=>/** @type {Slot} */(/** @type {unknown} */(id?{kind:'resolved',value:stack(id,count)}:{kind:'empty',value:{kind:'empty'}}));
/** @param {string} raw @param {string} product @param {string} [key] @param {number} [quantity] @returns {Recipe} */
function recipe(raw='raw_iron',product='iron_ingot',key='smelt_iron',quantity=1){
  return {id:'minecraft:'+key,type:'minecraft:smelting',kind:'cooking',ingredients:[{alternatives:[stack(raw,1)],itemIds:['minecraft:'+raw]}],
    cookingTime:200,result:stack(product,quantity)};
}
const turn=()=>new Promise(resolve=>setImmediate(resolve));
/** @param {string} [name] @param {boolean} [open] */
function fixture(name='furnace',open=true){
  const clock=new FakeClock(),signal=new AbortController();
  const ctx=/** @type {import('../src/contracts/kernel.js').ActionContext} */(/** @type {unknown} */({clock,signal:signal.signal,deadlineMonoMs:10000}));
  const lease=/** @type {import('../src/contracts/kernel.js').ControlLease} */({});
  const table={x:0,y:0,z:2},menu={windowRef:'owned',layout:{type:'minecraft:'+name,containerSlots:3},lastFullSequence:1,
    properties:[0,1,2,3].map(property=>({property,value:property===3?200:0})),slots:Array.from({length:39},()=>slot(null))};
  menu.slots[3]=slot('raw_iron',4);menu.slots[4]=slot('coal',4);
  let active=open,rows=[recipe()],mode=0,epoch=1,closed=0;
  let beforeInput=()=>{};
  /** @type {Map<number,number>|null} */let nearby=null;
  /** @type {string[]} */const calls=[];
  const domain=/** @type {NonNullable<ReturnType<Ports['getDomain']>>} */(/** @type {unknown} */({
    recipePort:{snapshot:()=>({revision:epoch,configurationEpoch:1,recipes:rows,complete:true})},
    inventoryPort:{window:()=>({window:active?menu:null})},playerPort:{snapshot:()=>({abilities:{gamemode:mode},body:{eyePosition:{x:0.5,y:0.5,z:0.5}},attributes:{attributes:[{key:'player.block_interaction_range',value:4.5}]}})},
    worldPort:{readBlock:(/** @type {{x:number,y:number,z:number}} */ p)=>({value:{rule:{name:!nearby||p.x===0&&p.y===0&&nearby.has(p.z)?menu.layout.type:'minecraft:air',properties:{}}}}),readTag:(/** @type {{tagRef:string}} */ query)=>({stateRevision:epoch,
      isCurrent:()=>true,value:{memberRefs:query.tagRef==='minecraft:logs'?['minecraft:oak_log']:[]}})}
  }));
  /** @param {number} n */
  const count=(n)=>Number(/** @type {any} */(menu.slots[n].value)?.count??0);
  const control=createFurnaceControl({getDomain:()=>domain,valid:()=>!signal.signal.aborted&&clock.nowMonoMs()<10000,
    visible:position=>({position,dimension:'minecraft:overworld',block:menu.layout.type,face:'north',reason:null,
      coverage:{strategy:'direct_line_of_sight',complete:true}}),
    open:async(p,_ctx,_lease,block)=>{calls.push('open');active=true;if(nearby)menu.slots[2]=slot('iron_ingot',nearby.get(p.z));return createActionResult('achieved',{block,windowRef:menu.windowRef});},
    close:async()=>{closed++;active=false;return /** @type {Awaited<ReturnType<Ports['close']>>} */(/** @type {unknown} */({outcome:'achieved',data:{closed:true}}));},confirm:()=>{},
    transactions:{furnaceLoad:async(request,_ctx,_lease,ports)=>{
      assert.ok(ports.current());calls.push(request.slot+':'+request.item+':'+request.count);
      const id=request.item.slice(10),dest=request.slot==='input'?0:1;
      if(request.slot==='input')beforeInput();
      const firstInputDeposit=/** @type {import('../src/contracts/inventory-transaction.js').InventoryTransactionSnapshot} */(/** @type {unknown} */({
        slots:menu.slots.slice(),properties:menu.properties.map(p=>({...p}))}));
      const bag=menu.slots.findIndex((entry,n)=>n>=3&&/** @type {any} */(entry.value)?.id===request.item);
      assert.ok(bag>=3&&count(bag)>=request.count);
      const left=count(bag)-request.count;
      menu.slots[bag]=slot(left?id:null,left);
      menu.slots[dest]=slot(id,count(dest)+request.count);
      return {status:'completed',reason:null,requestedCount:request.count,movedCount:request.count,storedCount:0,clicks:[],firstInputDeposit};
    },furnaceCollect:async(request,_ctx,_lease,ports)=>{
      assert.ok(ports.current());calls.push('collect');const qty=request.count??count(2),left=count(2)-qty;
      if(left<0||count(2)===8&&qty===1)return {status:'notSent',reason:left<0?'outputInsufficient':'exactOutputUnavailable',requestedCount:qty,movedCount:0,storedCount:0,clicks:[]};
      menu.slots[2]=slot(left?request.item.slice(10):null,left);
      return {status:'completed',reason:null,requestedCount:qty,movedCount:qty,storedCount:qty,clicks:[]};
    }}});
  /** @param {number} key @param {number} value */
  function property(key,value){const row=menu.properties.find(p=>p.property===key);if(row)row.value=value;else menu.properties.push({property:key,value});control.observe();}
  const smelt=(/** @type {Partial<import('../src/contracts/player-application.js').SmeltActionRequest>} */ args={})=>control.smelt({item:'iron_ingot',...args},ctx,lease);
  const collect=(/** @type {Partial<import('../src/contracts/player-application.js').CollectActionRequest>} */ args={})=>control.collect({item:'iron_ingot',...args},ctx,lease);
  return {table,control,menu,calls,clock,smelt,collect,property,nearby:(/** @type {Map<number,number>} */ cells)=>{nearby=cells;},beforeInput:(/** @type {()=>void} */ hook)=>{beforeInput=hook;},closed:()=>closed,setMode:(/** @type {number} */ value)=>{mode=value;},
    rows:(/** @type {Recipe[]} */ next)=>{rows=next;epoch++;control.observe();},lose:()=>{active=false;control.observe();}};
}
const data=(/** @type {import('../src/contracts/action-result.js').ActionResult} */ res)=>/** @type {any} */(res.data);

test('装入仅有形原料，不领取炉内已有产物；受支持炉型与当前窗口来源一致',async()=>{
  for(const [name,method] of [['furnace','smelting'],['blast_furnace','blasting'],['smoker','smoking']]){
    const f=fixture(name);f.rows([{...recipe(),type:'minecraft:'+method}]);f.menu.slots[2]=slot('iron_ingot',3);
    const result=await f.smelt({stage:'load'}),d=data(result);
    assert.equal(result.outcome,'achieved');assert.equal(d.stage,'loaded');assert.equal(d.loadedInput,1);assert.equal(d.loadedFuel,0);
    assert.equal(d.outputCount,3);assert.equal(d.workstationType,'minecraft:'+name);assert.equal(d.windowClosed,false);
    assert.deepEqual(f.calls,['input:minecraft:raw_iron:1']);
  }
});
test('余火已有、进度尚未更新时不报启动；新进度确认且不另添燃料',async()=>{
  const f=fixture();f.property(0,120);f.property(2,12);f.menu.slots[0]=slot('raw_iron',1);f.menu.slots[4]=slot(null);
  let done=false;const running=f.smelt().then(r=>{done=true;return r;});await turn();
  assert.equal(done,false);assert.deepEqual(f.calls,['input:minecraft:raw_iron:1']);
  f.property(2,12);await turn();assert.equal(done,false);
  f.property(2,13);const result=await running;
  assert.equal(result.outcome,'achieved');assert.equal(data(result).stage,'processing_started');assert.equal(data(result).loadedFuel,0);
});
test('投料前已经完成的旧铁锭不计入新一批，点火阶段只认新投料后的进度',async()=>{
  const f=fixture();f.menu.slots[0]=slot('raw_iron',1);f.property(0,500);f.property(2,199);
  f.beforeInput(()=>{f.menu.slots[0]=slot(null);f.menu.slots[2]=slot('iron_ingot',1);f.property(2,0);});
  const running=f.smelt({stage:'until_output'});
  let done=false;void running.then(()=>{done=true;});await turn();assert.equal(done,false);
  f.property(2,1);await turn();assert.equal(done,false);
  f.menu.slots[2]=slot('iron_ingot',2);f.menu.slots[0]=slot(null);f.control.observe();
  const result=await running;assert.equal(result.outcome,'achieved');assert.equal(data(result).outputCount,2);
});
test('只剩一 tick 的旧余火及装料间耗尽的余火都要补燃料，足够时不加',async()=>{
  for(const old of [1,20]){
    const f=fixture();f.property(0,old);
    if(old===20)f.beforeInput(()=>f.property(0,1));
    const running=f.smelt();await turn();
    assert.deepEqual(f.calls,['input:minecraft:raw_iron:1','fuel:minecraft:coal:1']);
    f.property(0,1600);f.property(2,1);
    const result=await running;assert.equal(result.outcome,'achieved');assert.equal(data(result).loadedFuel,1);
  }
});
test('尚未收到火焰属性时等待本窗口数据；失效窗口保留已装数量',async()=>{
  const f=fixture();f.menu.properties.length=0;
  const result=f.smelt();await turn();assert.equal(f.calls.length,0);f.property(2,0);await turn();assert.equal(f.calls.length,0);
  f.property(0,20);await turn();assert.equal(f.calls.length,1);f.lose();
  const stopped=await result,d=data(stopped);assert.equal(stopped.outcome,'partial');assert.equal(d.stage,'loaded');
  assert.equal(d.loadedInput,1);assert.equal(d.windowRef,null);assert.equal(d.windowClosed,null);
});
test('等候产物要求相对原炉输出净增并对应新输入消耗，全部两份完成后返回',async()=>{
  const f=fixture();f.menu.slots[0]=slot('raw_iron',1);f.menu.slots[2]=slot('iron_ingot',3);
  const running=f.smelt({stage:'until_output',itemCount:2});let done=false;void running.then(()=>{done=true;});await turn();
  assert.deepEqual(f.calls,['input:minecraft:raw_iron:2','fuel:minecraft:coal:1']);
  f.property(0,1600);f.property(2,3);f.menu.slots[2]=slot('iron_ingot',5);f.control.observe();await turn();assert.equal(done,false);
  f.menu.slots[0]=slot('raw_iron',2);f.control.observe();await turn();assert.equal(done,false);
  f.menu.slots[0]=slot('raw_iron',1);f.control.observe();
  const result=await running;assert.equal(result.outcome,'achieved');assert.equal(data(result).stage,'output_ready');assert.equal(data(result).outputCount,5);
});
test('原料曾被同名异组件替换，恢复原值后进度和产物也不确认本批',async()=>{
  for(const stage of /** @type {const} */(['start','until_output'])){
    const f=fixture();f.property(0,600);
    const pending=f.smelt({stage});await turn();
    const original=f.menu.slots[0],stock=stack('raw_iron',1);
    f.menu.slots[0]=/** @type {Slot} */(/** @type {unknown} */({...original,value:{...stock,
      components:[...stock.components,{type:'minecraft:custom_name',value:'另一个原料'}]}}));
    f.control.observe();
    f.menu.slots[0]=original;f.property(2,2);
    f.menu.slots[0]=slot(null);f.menu.slots[2]=slot('iron_ingot');f.control.observe();
    const result=await pending;
    assert.equal(result.outcome,'partial');assert.equal(data(result).reason,'furnaceContentsChanged');
    assert.equal(data(result).stage,'loaded');assert.equal(data(result).loadedInput,1);
    assert.equal(f.clock.pendingCount,0);
  }
});
test('原料组件相同的正常数量回包与炉属性更新可继续确认本批',async()=>{
  const f=fixture();f.property(0,600);
  const pending=f.smelt({stage:'until_output',itemCount:2});await turn();
  f.menu.slots[0]=slot('raw_iron',1);f.menu.slots[2]=slot('iron_ingot');f.property(2,1);
  f.menu.slots[0]=slot(null);f.menu.slots[2]=slot('iron_ingot',2);f.control.observe();
  const result=await pending;
  assert.equal(result.outcome,'achieved');assert.equal(data(result).stage,'output_ready');
  assert.equal(data(result).loadedInput,2);assert.equal(f.clock.pendingCount,0);
});
test('原版自定义配方结果复制后逐件增长，旧产物、同输入冲突和满格均独立判断',async()=>{
  const custom=fixture();custom.rows([recipe('raw_iron','iron_ingot','three',3)]);custom.property(0,600);
  const work=custom.smelt({stage:'until_output',itemCount:2});await turn();
  custom.menu.slots[0]=slot(null);custom.menu.slots[2]=slot('iron_ingot',4);custom.control.observe();
  assert.equal((await work).outcome,'achieved');
  const amb=fixture();amb.rows([recipe(),recipe('raw_iron','gold_ingot','other')]);
  for(const args of [{},{recipeId:'smelt_iron'}]){
    const result=await amb.smelt(args);assert.equal(data(result).reason,'ambiguousRecipe');assert.equal(amb.calls.length,0);
  }
  const matching=fixture();matching.rows([recipe(),recipe('raw_iron','iron_ingot','copy')]);
  assert.equal(data(await matching.smelt({stage:'load'})).recipeId,null);
  const full=fixture();full.menu.slots[2]=slot('iron_ingot',64);
  assert.equal(data(await full.smelt()).reason,'furnaceOutputBlocked');assert.equal(full.calls.length,0);
});
test('原木同时是原料和燃料时共享现有数量，合法邻例按两个位置分别装入',async()=>{
  const f=fixture();f.rows([recipe('oak_log','charcoal','charcoal')]);f.menu.slots[3]=slot('oak_log');f.menu.slots[4]=slot(null);
  const rejected=await f.smelt({item:'charcoal',stage:'load',fuel:'oak_log'});
  assert.equal(rejected.outcome,'unmet');assert.equal(f.calls.length,0);
  f.menu.slots[3]=slot('oak_log',2);const result=await f.smelt({item:'charcoal',stage:'load',fuel:'oak_log'});
  assert.equal(result.outcome,'achieved');assert.deepEqual(f.calls,['input:minecraft:oak_log:1','fuel:minecraft:oak_log:1']);
});
test('取回只取当前已有成品，数量及窗口/角色约束独立，自动开的炉子收尾',async()=>{
  const f=fixture('furnace',false);f.menu.slots[2]=slot('iron_ingot',4);
  const r=await f.collect({...f.table,itemCount:2}),d=data(r);assert.equal(r.outcome,'achieved');
  assert.deepEqual([d.stage,d.requestedCount,d.takenCount,d.storedCount,d.windowClosed],['output_collected',2,2,2,true]);
  assert.equal(f.closed(),1);assert.deepEqual(f.calls,['open','collect']);
  const stale=await f.collect({...f.table,windowRef:'other'});assert.equal(data(stale).reason,'staleWindow');assert.equal(f.closed(),1);
  const empty=fixture();const missing=await empty.collect();assert.equal(data(missing).reason,'noOutput');assert.equal(empty.calls.length,0);
  empty.setMode(3);assert.equal(data(await empty.smelt()).reason,'spectatorFurnace');assert.equal(empty.calls.length,0);
});
test('自动精确取回跳过第一座数量不足或无法精确点击的炉，指定坐标只核该炉',async()=>{
  for(const [first,qty] of [[1,4],[8,1]]){
    const f=fixture('furnace',false);f.nearby(new Map([[1,first],[2,qty]]));
    const result=await f.collect({itemCount:qty});
    assert.equal(result.outcome,'achieved');assert.equal(data(result).storedCount,qty);
    assert.deepEqual(data(result).workstation,{x:0,y:0,z:2});assert.equal(f.closed(),2);
    const pinned=fixture('furnace',false);pinned.nearby(new Map([[1,first],[2,qty]]));
    const refusal=await pinned.collect({x:0,y:0,z:1,itemCount:qty});
    assert.equal(refusal.outcome,'unmet');assert.equal(pinned.closed(),1);assert.equal(data(refusal).storedCount,0);
  }
});

test('炉类燃料按当前服务器标签覆盖次序，禁止燃烧的木材及高炉/烟熏炉整数折半',()=>{
  const tags=new Map([['minecraft:logs',['test:both','test:forbidden']],['minecraft:wool_carpets',['test:both']],['minecraft:non_flammable_wood',['test:forbidden','minecraft:coal']]]);
  const read=(/** @type {string} */ name)=>/** @type {import('../src/contracts/server-tags.js').TagReadResult} */(/** @type {unknown} */({stateRevision:2,isCurrent:()=>true,value:{memberRefs:tags.get(name)??[]}}));
  const fuels=furnaceFuels(read);assert.ok(fuels);
  assert.equal(fuels.duration('test:both','minecraft:furnace'),67);assert.equal(fuels.duration('test:both','minecraft:smoker'),33);
  assert.equal(fuels.duration('minecraft:dried_kelp_block','minecraft:blast_furnace'),2000);
  assert.equal(fuels.duration('test:forbidden','minecraft:furnace'),0);assert.equal(fuels.duration('minecraft:coal','minecraft:furnace'),0);
});
