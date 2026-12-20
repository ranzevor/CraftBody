import test from 'node:test';
import assert from 'node:assert/strict';
import { createInventoryTransactions, takeCutChoice } from '../src/inventory/inventoryTransactions.js';
import { inventoryStackState } from '../src/inventory/inventoryItem.js';
import { menuWindowLayout } from '../src/inventory/windowLayout.js';
import { FakeClock } from './helpers/fakeClock.js';

/** @typedef {import('../src/contracts/inventory-transaction.js').InventoryStack} Stack */
/** @typedef {import('../src/contracts/inventory-transaction.js').InventoryTransactionSnapshot} Snapshot */
/** @typedef {import('../src/contracts/inventory-transaction.js').CraftRequest} Request */
/** @typedef {import('../src/contracts/inventory-transaction.js').CuttingPorts} Ports */
/** @typedef {import('../src/contracts/recipes.js').Recipe} Recipe */
/** @param {string} name @param {number} [count] @param {string} [label] @returns {NonNullable<Recipe['result']>} */
function item(name,count=1,label){
  const components=/** @type {{type:string,value:unknown}[]} */([{type:'minecraft:max_stack_size',value:64}]);
  if(label)components.push({type:'minecraft:custom_name',value:label});
  return {id:'minecraft:'+name,count,components,patch:label?[{type:'minecraft:custom_name',value:label,removed:false}]:[]};
}
/** @param {string} name @param {NonNullable<Recipe['result']>} result @param {string[]} [inputs] @returns {Recipe} */
function recipe(name,result,inputs=['stone']){
  const alternatives=inputs.map(id=>item(id));
  return {id:'test:'+name,kind:'stonecutting',type:'minecraft:stonecutting',result,
    ingredients:[{alternatives,itemIds:alternatives.map(x=>x.id)}]};
}
const slab=item('stone_slab',2),request={item:slab.id};
const recipes=[recipe('stairs',item('stone_stairs')),recipe('slab',slab),
  recipe('other',item('chiseled_stone_bricks'),['stone_bricks']),recipe('bricks',item('stone_bricks'))];
const turn=()=>new Promise(resolve=>setImmediate(resolve));

/** @param {Record<number,Stack>} initial
 * @param {{recipes?:Recipe[],samples?:ReadonlyMap<number,Stack>,manualChoice?:number,manualTake?:boolean,
 * noChoiceProof?:boolean,staleEffect?:boolean,selected?:number,busyCursor?:boolean,canProduce?:Ports['canProduce'],
 * changeBeforeTake?:boolean,incomplete?:boolean,manualReset?:boolean,resetOnReturn?:boolean,manualStore?:boolean}} [options] */
function fixture(initial,options={}){
  const clock=new FakeClock(),controller=new AbortController();
  const scope={sessionRef:'stone',epoch:1,configurationEpoch:2,dimensionEpoch:3,entityRevision:4};
  const context=/** @type {import('../src/contracts/kernel.js').ActionContext} */(/** @type {unknown} */(
    {...scope,clock,signal:controller.signal,operationRef:'cut',deadlineMonoMs:500}));
  const lease=/** @type {import('../src/contracts/kernel.js').ControlLease} */(/** @type {unknown} */({state:'granted'}));
  /** @param {number} slot @param {Stack|null} value @param {number} sequence @param {number} [windowId]
   * @returns {import('../src/contracts/player-inventory.js').InventorySlot} */
  function entry(slot,value,sequence,windowId=slot===-1&&sequence>1?-1:7){
    return {kind:value?'resolved':'empty',value,reason:null,
      source:{kind:sequence===1?'windowItems':'setSlot',windowId,slot,sequence,stateId:sequence}};
  }
  /** @type {Snapshot} */let view={scope,windowId:7,windowRef:'cutter',generation:1,stateId:1,lastFullSequence:1,lastSequence:1,
    layout:menuWindowLayout('minecraft:stonecutter'),slots:Array.from({length:38},(_,i)=>entry(i,initial[i]??null,1)),
    cursor:entry(-1,options.busyCursor?item('stone'):null,1),properties:[{property:0,value:options.selected??0}]};
  /** @type {number[]} */const choices=[];
  /** @type {number[]} */const writes=[];
  /** @type {number[]} */const confirmed=[];
  const effects=new Set();
  let revision=1,clicks=0;
  /** @type {ReturnType<typeof createInventoryTransactions>} */let service;
  /** @param {number} i */
  function stack(i){return inventoryStackState(i===-1?view.cursor:view.slots[i]).stack;}
  /** @param {number} i @param {Stack|null} value @param {number} [windowId] */
  function set(i,value,windowId){
    const sequence=view.lastSequence+1,slot=entry(i,value,sequence,windowId);
    view=i===-1?{...view,cursor:slot,lastSequence:sequence}:
      {...view,slots:view.slots.map((v,j)=>i===j?slot:v),lastSequence:sequence,stateId:sequence};
    service.observe();
  }
  /** @param {number} value */
  function select(value){
    view={...view,lastSequence:view.lastSequence+1,properties:[{property:0,value}]};service.observe();
  }
  /** @param {Record<number,Stack|null>} changes */
  function full(changes){
    const sequence=view.lastSequence+1;
    /** @param {number} i @returns {import('../src/contracts/player-inventory.js').InventorySlot} */
    const synced=i=>{
      const slot=entry(i,Object.hasOwn(changes,i)?changes[i]:stack(i),sequence,7);
      return {...slot,source:{...slot.source,kind:'windowItems'}};
    };
    view={...view,slots:Array.from({length:38},(_,i)=>synced(i)),cursor:synced(-1),
      lastSequence:sequence,lastFullSequence:sequence,stateId:sequence};
    service.observe();
  }
  /** @param {number} slot @param {number} button */
  function acknowledge(slot,button){
    const target=stack(slot),held=stack(-1);
    if(slot===1){
      if(options.manualTake)return;
      assert.equal(button,0);assert.equal(stack(0)?.count,1);assert.ok(target);
      set(-1,target);set(1,null);set(0,null);select(-1);return;
    }
    if(!held){
      assert.ok(target);
      const count=button===1?Math.ceil(target.count/2):target.count;
      set(slot,count===target.count?null:{...target,count:target.count-count});set(-1,{...target,count});return;
    }
    if(options.manualStore&&slot>=2&&held.id===slab.id)return;
    const count=Math.min(64-(target?.count??0),button===1?1:held.count);
    if(target)assert.equal(target.id,held.id);
    set(slot,{...held,count:(target?.count??0)+count});set(-1,count===held.count?null:{...held,count:held.count-count});
    if(slot===0&&!options.manualReset&&!options.resetOnReturn&&view.properties?.[0].value!==-1)select(-1);
  }
  service=createInventoryTransactions({snapshot:()=>view,validate:()=>({valid:true}),
    sendClick:async({slot,button},_context,_lease,fence)=>{
      if(slot===1&&options.changeBeforeTake)set(0,item('stone'));
      if(options.resetOnReturn&&slot>=2&&stack(0)&&stack(-1))select(-1);
      if(!fence.beforeSend())return {status:'notSent'};
      writes.push(slot);setImmediate(()=>acknowledge(slot,button));
      return {status:'sent',effectRef:{}};
    }});
  /** @type {Ports} */
  const ports={current:()=>true,canProduce:options.canProduce,materialSamples:options.samples,remainder:()=>null,
    descriptionId:id=>'block.'+id.replace(':','.'),
    recipes:()=>({received:true,complete:!options.incomplete,recipes:options.recipes??recipes,revision,
      sessionEpoch:1,configurationEpoch:2,unresolvedRecipeIds:[],budgetUsage:null}),
    confirm:click=>{assert.equal(click.status,'confirmed');clicks++;},
    sendChoice:async(proof,c,l)=>{
      assert.equal(takeCutChoice(proof,{...c},l),null);
      assert.equal(takeCutChoice(proof,c,{...l}),null);
      const grant=takeCutChoice(proof,c,l);assert.ok(grant);assert.equal(takeCutChoice(proof,c,l),null);
      assert.ok(grant.current());assert.equal(stack(0)?.count,1);assert.equal(stack(-1),null);
      const effectRef={};choices.push(grant.index);effects.add(effectRef);
      if(options.noChoiceProof)return {status:'unknown'};
      if(options.manualChoice!==choices.length)setImmediate(()=>{set(1,slab);select(grant.index);});
      return {status:'sent',effectRef};
    },
    confirmChoice:(effect,sequence)=>{
      assert.equal(sequence,view.lastSequence);assert.ok(effects.delete(effect));
      confirmed.push(sequence);return !options.staleEffect;
    }};
  return {context,clock,controller,stack,set,full,select,choices,writes,confirmed,clicks:()=>clicks,
    canReturn:(owner=context)=>service.canReturnWindowInputs(owner),
    cut:(/** @type {Request} */ goal=request)=>service.cut(goal,context,lease,ports),
    otherBot:()=>service.cut(request,{...context,sessionRef:'other'},lease,ports),
    replace:()=>{view={...view,generation:view.generation+1};service.observe();},
    revise:()=>{revision++;service.observe();},
    async untilInput(){
      for(let i=0;i<30&&(!stack(0)||stack(-1));i++)await turn();
      assert.equal(stack(0)?.count,1);assert.equal(stack(-1),null);
    },
    async untilWrites(/** @type {number[]} */ expected){
      for(let i=0;i<30&&writes.length<expected.length;i++)await turn();
      assert.deepEqual(writes,expected);
    },
    async untilChoice(n=1){for(let i=0;i<30&&choices.length<n;i++)await turn();assert.equal(choices.length,n);}
  };
}

test('两块石头切出四件台阶，分批确认选项、原料、成品和入包',async()=>{
  const f=fixture({2:item('stone',2),3:item('stone_slab',63)});
  const result=await f.cut({...request,minOutputCount:3,maxExtraOutput:1});
  assert.equal(result.status,'completed');assert.equal(result.recipeId,'test:slab');
  assert.deepEqual([result.requestedBatches,result.completedBatches,result.craftedCount,result.storedCount],[2,2,4,4]);
  assert.deepEqual(result.consumed,[{item:'minecraft:stone',count:2}]);assert.deepEqual(result.remainders,[]);
  assert.deepEqual(f.choices,[1,1]);assert.equal(f.confirmed.length,2);
  assert.deepEqual(f.writes,[2,0,1,3,4,2,0,1,4]);assert.equal(f.clicks(),f.writes.length);
  assert.equal(f.stack(3)?.count,64);assert.equal(f.stack(4)?.count,3);
  assert.equal(f.stack(-1),null);assert.equal(f.stack(0),null);assert.equal(f.stack(2),null);
  assert.equal(f.clock.pendingCount,0);
});

test('精确组件样本跨窗口映射到原料，三件堆放一件后归还余量',async()=>{
  const sample=item('stone',3,'选定'),f=fixture({2:item('stone'),37:sample},{samples:new Map([[44,sample]])});
  const result=await f.cut({...request,recipeId:'test:slab',materials:{0:{likeSlot:44}},craftBatches:1});
  assert.equal(result.status,'completed');assert.deepEqual(f.writes,[37,0,37,1,3]);
  assert.equal(f.stack(37)?.count,2);assert.equal(f.stack(2)?.count,1);assert.deepEqual(f.choices,[1]);
});

test('同一配方切换实际原料后按各自候选列表重新定位',async()=>{
  const f=fixture({2:item('stone'),3:item('andesite')},{recipes:[...recipes.slice(2),recipe('both',slab,['stone','andesite'])]});
  const result=await f.cut({...request,recipeId:'test:both',craftBatches:2});
  assert.equal(result.status,'completed');assert.deepEqual(f.choices,[1,0]);
  assert.deepEqual(result.consumed,[{item:'minecraft:stone',count:1},{item:'minecraft:andesite',count:1}]);
});

test('预检缺料、超产、占用、样本与配方限制，失败时不触碰菜单',async()=>{
  /** @type {[ReturnType<typeof fixture>,Request,string][]} */
  const cases=[
    [fixture({2:item('stone')}),{...request,craftBatches:2},'materialsUnavailable'],
    [fixture({2:item('stone',3)}),{...request,minOutputCount:3},'overproduction'],
    [fixture({0:item('stone'),2:item('stone')}),request,'cutInputOccupied'],
    [fixture({1:slab,2:item('stone')}),request,'cutInputOccupied'],
    [fixture({2:item('stone')},{busyCursor:true}),request,'cursorOccupied'],
    [fixture({2:item('stone')},{selected:1}),request,'cutChoiceMismatch'],
    [fixture({2:item('stone')},{incomplete:true}),request,'recipesUnavailable'],
    [fixture({2:item('stone')}),{...request,recipeId:'test:stairs'},'recipeUnavailable'],
    [fixture({2:item('stone')}),{...request,materials:{0:{item:'andesite'}}},'materialMismatch'],
    [fixture({2:item('stone')}),{...request,materials:{0:{likeSlot:9}}},'materialSampleUnavailable'],
    [fixture({2:item('stone')},{samples:new Map([[9,item('stone',1,'旧')]])}),{...request,materials:{0:{likeSlot:9}}},'materialsChanged']
  ];
  for(const [f,goal,reason] of cases){
    const result=await f.cut(goal);
    assert.equal(result.reason,reason);assert.equal(result.status,'notSent');assert.deepEqual(f.writes,[]);assert.deepEqual(f.choices,[]);
  }
});

test('空间按每批入包时点预检，先消耗小堆腾位并排除不同组件的合并空间',async()=>{
  const full=Object.fromEntries(Array.from({length:36},(_,i)=>[i+2,item('dirt',64)]));
  const failed=fixture({...full,2:item('stone',3),3:item('stone_slab',62),4:item('stone_slab',1,'不同')});
  assert.equal((await failed.cut({...request,craftBatches:3})).reason,'noOutputSpace');
  assert.deepEqual(failed.writes,[]);
  const ok=fixture({...full,2:item('stone',3),3:item('stone')});
  assert.equal((await ok.cut({...request,craftBatches:2})).status,'completed');
  assert.equal(ok.writes[0],3);assert.equal(ok.stack(3)?.count,4);
});

test('属性和预览可乱序到达，确认二者前既不取物也不记产量',async()=>{
  for(const propertyFirst of [true,false]){
    const f=fixture({2:item('stone')},{manualChoice:1});
    const cutting=f.cut();await f.untilChoice();
    if(propertyFirst)f.select(1);else f.set(1,slab);
    await turn();assert.deepEqual(f.writes,[2,0]);assert.deepEqual(f.confirmed,[]);
    if(propertyFirst)f.set(1,slab);else f.select(1);
    const result=await cutting;
    assert.equal(result.status,'completed');assert.equal(result.storedCount,2);assert.equal(f.confirmed.length,1);
  }
});

test('新开空窗的初值 0 不能替代首选项 0 的回执，归还余量后仍等投料复位',async()=>{
  const f=fixture({2:item('stone',3)},{recipes:[recipe('first',slab)],manualReset:true,manualChoice:1});
  const cutting=f.cut();await f.untilInput();
  assert.deepEqual(f.writes,[2,0,2]);assert.equal(f.stack(2)?.count,2);assert.deepEqual(f.choices,[]);
  f.select(0);await turn();assert.deepEqual(f.choices,[]);
  f.select(-1);await f.untilChoice();assert.deepEqual(f.choices,[0]);
  f.set(1,slab);await turn();assert.deepEqual(f.writes,[2,0,2]);assert.deepEqual(f.confirmed,[]);
  f.select(0);
  const result=await cutting;
  assert.equal(result.status,'completed');assert.equal(result.storedCount,2);assert.equal(f.confirmed.length,1);
});

test('归还余量前收到复位，以及已复位窗口没有重复属性包时均可正常选择',async()=>{
  for(const options of [{resetOnReturn:true},{selected:-1,manualReset:true}]){
    const f=fixture({2:item('stone',3)},options),result=await f.cut();
    assert.equal(result.status,'completed');assert.deepEqual(f.writes,[2,0,2,1,3]);assert.deepEqual(f.choices,[1]);
  }
});

test('投料后未复位或收到错误旧选项时，不发送选择也不取物',async()=>{
  for(const missing of [true,false]){
    const f=fixture({2:item('stone')},{manualReset:true}),cutting=f.cut();
    await f.untilInput();
    if(missing)f.clock.advanceTo(f.context.deadlineMonoMs);else{f.select(1);f.select(-1);}
    const result=await cutting;
    assert.equal(result.status,'partial');assert.equal(result.reason,missing?'cutChoiceUnconfirmed':'cutChoiceMismatch');
    assert.equal(result.craftedCount,0);assert.deepEqual(f.writes,[2,0]);assert.deepEqual(f.choices,[]);assert.equal(f.clock.pendingCount,0);
  }
});

test('选项等待锁存冲突，错项、错组件、错数量、跨窗预览及换料均不能被后续同值覆盖',async()=>{
  /** @type {((f:ReturnType<typeof fixture>)=>void)[]} */
  const changes=[
    f=>f.select(0),f=>f.set(1,item('stone_slab',2,'异名')),f=>f.set(1,item('stone_slab',1)),
    f=>f.set(1,slab,8),f=>f.set(0,item('stone')),f=>f.set(-1,item('stone')),f=>f.full({}),f=>f.replace(),f=>f.revise()
  ];
  for(const change of changes){
    const f=fixture({2:item('stone')},{manualChoice:1});
    const cutting=f.cut();await f.untilChoice();change(f);
    f.set(1,slab);f.select(1);
    const result=await cutting;
    assert.equal(result.status,'unknown');assert.equal(result.craftedCount,0);assert.deepEqual(f.writes,[2,0]);
    assert.deepEqual(f.choices,[1]);assert.deepEqual(f.confirmed,[]);assert.equal(f.clock.pendingCount,0);
  }
});

test('选择效果缺失或确认失败时停止，合法预览不能代替本次效果',async()=>{
  for(const options of [{noChoiceProof:true},{staleEffect:true}]){
    const f=fixture({2:item('stone')},options),result=await f.cut();
    assert.equal(result.status,'unknown');assert.equal(result.reason,'cutChoiceUnconfirmed');
    assert.deepEqual(f.choices,[1]);assert.deepEqual(f.writes,[2,0]);assert.equal(result.craftedCount,0);
    assert.equal(f.clock.pendingCount,0);
  }
});

test('取物发包前同值覆盖原料也会撤销本次点击',async()=>{
  const f=fixture({2:item('stone')},{changeBeforeTake:true}),result=await f.cut();
  assert.equal(result.status,'partial');assert.equal(result.reason,'workstationChanged');
  assert.equal(result.completedBatches,0);assert.equal(f.confirmed.length,1);assert.deepEqual(f.writes,[2,0]);
});

test('产物槽与光标不能代替原料消耗回执，错光标不计产出',async()=>{
  for(const wrong of [false,true]){
    const f=fixture({2:item('stone')},{manualTake:true}),cutting=f.cut();
    await f.untilWrites([2,0,1]);
    f.set(1,null);f.set(-1,wrong?item('stone_slab',2,'异名'):slab);
    await turn();assert.equal(f.clicks(),2);assert.deepEqual(f.writes,[2,0,1]);
    f.set(0,null);f.select(-1);
    const result=await cutting;
    assert.equal(result.status,wrong?'partial':'completed');assert.equal(result.craftedCount,wrong?0:2);
    assert.equal(result.storedCount,wrong?0:2);assert.equal(result.consumed.length,wrong?0:1);
  }
});

test('第二批选项超时或取消时保留首批实收，迟到预览不重发',async()=>{
  for(const cancel of [false,true]){
    const f=fixture({2:item('stone',2)},{manualChoice:2}),cutting=f.cut({...request,craftBatches:2});
    await f.untilChoice(2);f.set(1,slab);
    if(cancel)f.controller.abort();else f.clock.advanceTo(f.context.deadlineMonoMs);
    const result=await cutting;
    f.select(1);await turn();
    assert.equal(result.status,'unknown');assert.equal(result.completedBatches,1);assert.equal(result.craftedCount,2);
    assert.equal(result.storedCount,2);assert.deepEqual(result.consumed,[{item:'minecraft:stone',count:1}]);
    assert.deepEqual(f.choices,[1,1]);assert.equal(f.writes.filter(i=>i===1).length,1);assert.equal(f.clock.pendingCount,0);
  }
});

test('父目标已满足后只完成已取产物的入包，不为下一批再领料',async()=>{
  const f=fixture({2:item('stone',2)},{canProduce:(_view,stored)=>stored===0});
  const result=await f.cut({...request,craftBatches:2});
  assert.equal(result.status,'partial');assert.deepEqual([result.completedBatches,result.craftedCount,result.storedCount],[1,2,2]);
  assert.deepEqual(f.choices,[1]);assert.equal(f.stack(2)?.count,1);assert.equal(f.stack(-1),null);
});

test('会话错配拒绝点击，本会话取物后可由同一全量包确认原料、产物槽和光标',async()=>{
  const f=fixture({2:item('stone')},{manualTake:true});
  assert.equal((await f.otherBot()).status,'notSent');assert.deepEqual(f.writes,[]);
  const cutting=f.cut();await f.untilWrites([2,0,1]);
  f.full({0:null,1:null,[-1]:slab});f.select(-1);
  const result=await cutting;
  assert.equal(result.status,'completed');assert.equal(result.storedCount,2);
  assert.deepEqual(f.writes,[2,0,1,2]);assert.equal(f.stack(-1),null);
});

test('取物未确认原料消耗时保持未知，迟到的清空不触发重发',async()=>{
  const f=fixture({2:item('stone')},{manualTake:true}),cutting=f.cut();
  await f.untilWrites([2,0,1]);f.set(1,null);f.set(-1,slab);f.clock.advanceTo(f.context.deadlineMonoMs);
  const result=await cutting;
  assert.equal(result.status,'unknown');assert.equal(result.completedBatches,0);assert.equal(result.craftedCount,0);
  assert.equal(result.storedCount,0);assert.deepEqual(result.consumed,[]);
  f.set(0,null);f.select(-1);await turn();
  assert.deepEqual(f.writes,[2,0,1]);assert.equal(f.clock.pendingCount,0);
});

test('自动收尾只归还原操作放入且来源未换的切石材料，外部输入与同值重签都保留原位',async()=>{
  const alien=fixture({0:item('stone')});assert.equal(alien.canReturn(),false);
  const f=fixture({2:item('stone')},{manualChoice:1});
  assert.equal(f.canReturn(),true);
  const pending=f.cut();await f.untilChoice();
  assert.equal(f.canReturn(),true);
  assert.equal(f.canReturn({...f.context,operationRef:'other'}),false);
  assert.equal(f.canReturn({...f.context,sessionRef:'other'}),false);
  f.set(0,item('stone'));assert.equal(f.canReturn(),false);
  f.controller.abort();assert.notEqual((await pending).status,'completed');
  assert.deepEqual(f.writes,[2,0]);
});

test('最后入包前旁格独立变化仍保留已经服务端确认的目标格净增，不发下一批',async()=>{
  const f=fixture({2:item('stone',2)},{manualStore:true});
  const cutting=f.cut({...request,craftBatches:2});
  await f.untilWrites([2,0,1,3]);
  f.set(7,item('dirt'));f.set(3,slab);f.set(-1,null);
  const result=await cutting;
  assert.equal(result.status,'partial');assert.equal(result.reason,'workstationChanged');
  assert.equal(result.completedBatches,1);assert.equal(result.craftedCount,2);assert.equal(result.storedCount,2);
  assert.deepEqual(f.writes,[2,0,1,3]);assert.deepEqual(f.choices,[1]);
});

test('成品取出期间原料或预览有过替换与复现，即使最终为空也不能确认原批次',async()=>{
  for(const slot of [0,1])for(const cleared of [false,true]){
    const f=fixture({2:item('stone')},{manualTake:true});
    const cutting=f.cut();await f.untilWrites([2,0,1]);
    const original=slot===0?item('stone'):slab;
    if(cleared)f.set(slot,null);else f.set(slot,item('dirt'));
    f.set(slot,original);f.set(0,null);f.set(1,null);f.set(-1,slab);f.select(-1);
    const result=await cutting;
    assert.notEqual(result.status,'completed');assert.equal(result.craftedCount,0);
    assert.equal(result.completedBatches,0);assert.deepEqual(result.consumed,[]);
    assert.deepEqual(f.writes,[2,0,1]);assert.deepEqual(f.choices,[1]);
  }
});

test('取出后入包回执超时只报告已确认的产量和消耗',async()=>{
  const f=fixture({2:item('stone')},{manualStore:true}),cutting=f.cut();
  await f.untilWrites([2,0,1,2]);f.clock.advanceTo(f.context.deadlineMonoMs);
  const result=await cutting;
  assert.equal(result.status,'unknown');assert.equal(result.completedBatches,1);
  assert.equal(result.craftedCount,2);assert.equal(result.storedCount,0);
  assert.deepEqual(result.consumed,[{item:'minecraft:stone',count:1}]);assert.equal(f.clock.pendingCount,0);
});
