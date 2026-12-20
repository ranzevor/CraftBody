import test from 'node:test';
import assert from 'node:assert/strict';
import { pendingMenuChoice } from '../src/bootstrap/menuChoiceReceipt.js';
import { createCraftingControl } from '../src/bootstrap/craftingControl.js';
import { createActionResult } from '../src/contracts/action-result.js';
import { matchesCraftMaterials } from '../src/contracts/craft-materials.js';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { createPlayerApplication, getPlayerToolSpecs, validatePlayerParameters } from '../src/application/playerTools.js';
import { playerApplicationFixture } from './helpers/playerApplication.js';
import { FakeClock } from './helpers/fakeClock.js';

/** @typedef {Parameters<typeof createCraftingControl>[0]} Ports */
/** @typedef {import('../src/contracts/kernel.js').ActionContext} Context */
/** @typedef {import('../src/contracts/kernel.js').ControlLease} Lease */
const stack = {id:'minecraft:oak_planks',count:4};
const recipe = {kind:'shapeless',id:stack.id,result:stack,ingredients:[{itemIds:['minecraft:oak_log']}]};
const progress = Object.freeze({status:/** @type {const} */('completed'),item:stack.id,recipeId:recipe.id,requestedBatches:1,
  completedBatches:1,craftedCount:4,storedCount:4,consumed:[{item:'minecraft:oak_log',count:1}],remainders:[],reason:null,clicks:[]});

function fixture(openWindow = true,openSent = false) {
  const signal = new AbortController().signal, clock = new FakeClock();
  const scope={sessionRef:'workstation-test',epoch:1,dimensionEpoch:1,executionGeneration:1};
  /** @type {Context} */ const context={...scope,contextRef:'ctx',operationRef:'op',parentContextRef:null,
    authorizationScope:{botRef:'A',permissions:['window','interact']},signal,clock,deadlineMonoMs:1000,operationDeadlineMonoMs:1000};
  /** @type {Lease} */ const lease={...scope,leaseRef:'lease',ownerOperationRef:'op',resources:['view','window','hand'],
    leaseRevision:1,expiresAtMonoMs:1000,state:'granted'};
  let bound = true, reconfigure = false, recipeRows = [recipe], calls = 0, openCalls = 0;
  const inventoryScope={...scope,configurationEpoch:1,entityRevision:1};
  let generation=1,label='原样本';
  const sample=()=>({kind:'resolved',value:{id:'minecraft:oak_log',count:1,
    components:[{type:'minecraft:custom_name',value:label}]},
    source:{slot:10,sequence:4,kind:'windowItems',windowId:1,stateId:1}});
  /** @type {{source:string,selected:number|null}} */ let selection={source:'initial',selected:0};
  /** @type {(number|null|undefined)[]} */const observed=[];
  const domain = /** @type {NonNullable<ReturnType<Ports['getDomain']>>} */ (/** @type {unknown} */ ({
    inventoryPort:{selection:{read:()=>selection},snapshot:()=>({scope:inventoryScope,lastSequence:4}),
      window:()=>{if(!bound)throw Error('inventoryNotBound');return {scope:inventoryScope,generation,lastSequence:4,
        window:openWindow?{windowId:1,windowRef:'one',stateId:1,layout:{type:'minecraft:crafting',playerSlotOffset:10},
          lastFullSequence:4,slots:Array.from({length:46},(_,i)=>i===10?sample():null)}:null};}},
    playerPort:{snapshot:()=>({abilities:{gamemode:0}})},
    worldPort:{readBlock:()=>({value:{rule:{name:'minecraft:crafting_table',properties:{}}}})},
    recipePort:{snapshot:()=>{if(!bound)throw Error('recipesNotBound');return {recipes:recipeRows,revision:1,configurationEpoch:1,complete:true};}}
  }));
  const control = createCraftingControl({getDomain:()=>domain,valid:()=>true,withControls:async(_context,run)=>run(lease),
    visible:position=>({position,dimension:'minecraft:overworld',block:'minecraft:crafting_table',face:'north',reason:null,
      coverage:{strategy:'direct_line_of_sight',complete:true}}),transactions:{craft:async(_request,_ctx,_lease,ports)=>{
    observed.push(ports.selectedHotbar?.());calls++;if(reconfigure)bound=false;return progress;
  }},close:async()=>{throw Error('调用者已打开的工作台应保持打开');},open:async()=>{
    if(openWindow)throw Error('已有工作台无需再打开');
    openCalls++;return createActionResult(openSent?'unknown':'unmet',{reason:'workstationUnavailable',sentToServer:openSent});
  },confirm:()=>{}});
  /** @param {string} [recipeRef] */
  const run = (recipeRef) => control.craft({item:'oak_planks',windowRef:'one',...(recipeRef?{recipeRef}:{})},context,lease);
  return {control,domain,run,observed,context,lease,openCalls:()=>openCalls,select:(/** @type {string} */ source,/** @type {number|null} */ selected)=>{selection={source,selected};},calls:()=>calls,changeDuringCraft:()=>{reconfigure=true;},reload:()=>{recipeRows=[{...recipe}];},
    reopen:()=>{generation++;},rename:()=>{label='另一件';}};
}

test('组合制作只在真实交互写出后记一次发送，窗口没有到达时仍保留发送事实',async()=>{
  for(const state of ['refused','notSent','sent']){
    const f=fixture(false,state==='sent');
    let sent=0;
    const result=await f.control.craft({item:'oak_planks',x:0,y:0,z:0},f.context,f.lease,undefined,{
      beforeOpen:()=>state!=='refused',canProduce:()=>true,sent:()=>{sent++;}
    });
    assert.equal(f.openCalls(),state==='refused'?0:1,state);
    assert.equal(sent,state==='sent'?1:0,state);
    assert.equal(result.outcome,state==='sent'?'unknown':'unmet');
    assert.equal(f.calls(),0);
  }
});

test('合成准备只交出样本物品名，同名换组件或换代次不执行，缺样本保留实际未达成原因',async()=>{
  const f=fixture(),request={item:'oak_planks',materials:{0:{likeSlot:9}}};
  const prepared=f.control.prepare(request);
  assert.deepEqual(prepared.sampleItems,{9:'minecraft:oak_log'});
  assert.equal(Object.isFrozen(prepared.sampleItems),true);
  assert.equal((await prepared.run(f.context)).outcome,'achieved');
  const changed=f.control.prepare(request);f.rename();
  const wrong=await changed.run(f.context);
  assert.equal(wrong.outcome,'unmet');assert.equal(/** @type {{reason:string}} */(wrong.data).reason,'materialsChanged');
  const stale=f.control.prepare(request);f.reopen();
  assert.equal((await stale.run(f.context)).outcome,'unmet');
  const missing=f.control.prepare({item:'oak_planks',materials:{0:{likeSlot:10}}});
  assert.equal(missing.sampleItems,null);
  const unmet=await missing.run(f.context);
  assert.equal(unmet.outcome,'unmet');assert.equal(/** @type {{reason:string}} */(unmet.data).reason,'materialSampleUnavailable');
  assert.equal(f.calls(),1);
});

test('材料回执按每批受限位置累计样本物品，不允许覆盖显式物品或凭空确认产量',()=>{
  const materials={0:{likeSlot:9},1:{likeSlot:9},2:{item:'oak_log'}},sample={9:'minecraft:oak_log'};
  const amount=(/** @type {number} */ count)=>[{item:'minecraft:oak_log',count}];
  assert.equal(matchesCraftMaterials(materials,2,amount(6),sample),true);
  assert.equal(matchesCraftMaterials(materials,2,amount(5),sample),false);
  assert.equal(matchesCraftMaterials(materials,2,amount(6),null),false);
  assert.equal(matchesCraftMaterials(materials,0,[],null),true);
  assert.equal(matchesCraftMaterials({0:{item:'birch_log',likeSlot:9}},1,amount(1),sample),false);
});

test('服务器声明每批四份时，超过允许产量的请求在打开工作台前退出',async()=>{
  const f=fixture(false);
  const request={item:'oak_planks',minOutputCount:1,x:0,y:0,z:0};
  const refused=await f.control.craft({...request,maxExtraOutput:0},f.context,f.lease);
  assert.equal(refused.outcome,'unmet');
  assert.equal(/** @type {any} */(refused.data).reason,'overproduction');
  assert.equal(f.openCalls(),0);
  assert.equal(f.calls(),0);
  await f.control.craft({...request,maxExtraOutput:3},f.context,f.lease);
  assert.equal(f.openCalls(),1);
});
test('制作完入包后同一连接重新配置，失效窗口和配方读取保留实际数量',async()=>{
  const f=fixture();f.changeDuringCraft();const result=await f.run(),data=/** @type {any} */(result.data);
  assert.equal(result.outcome,'achieved');assert.deepEqual([data.completedBatches,data.craftedCount,data.storedCount],[1,4,4]);
  assert.equal(data.windowRef,null);assert.equal(data.windowClosed,null);assert.equal(data.recipeRef,null);
  assert.doesNotThrow(()=>f.control.remember(f.domain,{x:0,y:0,z:0},createActionResult('achieved',{block:'minecraft:crafting_table',windowRef:'one'})));
});
test('余料容量只采用已发送或由服务器确认的热栏，重生后的本地默认零不作依据',async()=>{
  const f=fixture();await f.run();f.select('server',3);await f.run();f.select('uncertain',null);await f.run();
  f.select('sent',8);await f.run();assert.deepEqual(f.observed,[null,3,null,8]);
});
test('配方引用只在签发角色和原声明有效，重新声明或断开后不消费',async()=>{
  const a=fixture(),b=fixture();const first=/** @type {any} */((await a.run()).data);assert.equal(typeof first.recipeRef,'string');
  assert.equal((await a.run(first.recipeRef)).outcome,'achieved');assert.equal((await b.run(first.recipeRef)).outcome,'unmet');assert.equal(b.calls(),0);
  a.reload();assert.equal((await a.run(first.recipeRef)).outcome,'unmet');assert.equal(a.calls(),2);
  const second=/** @type {any} */((await a.run()).data);assert.notEqual(second.recipeRef,first.recipeRef);a.control.disconnect();
  assert.equal((await a.run(second.recipeRef)).outcome,'unmet');assert.equal(a.calls(),3);
});
test('炉类参数按角色进入队列，同一请求只装一次并可查询精确取回结果',async t=>{
  const fixture=playerApplicationFixture();
  const base={item:'minecraft:iron_ingot',workstation:{x:0,y:60,z:1},workstationType:'minecraft:blast_furnace',
    windowRef:null,windowClosed:true,reason:null};
  let loads=0,takes=0;
  const actions={
    craft:async()=>{throw Error('unexpected craft');},
    smelt:async(/** @type {import('../src/contracts/player-application.js').SmeltActionRequest} */ req)=>{
      loads++;assert.equal(req.workstation,'blast_furnace');assert.equal(req.stage,'load');
      return createActionResult('achieved',{...base,requestedStage:'load',stage:'loaded',recipeId:null,input:'minecraft:raw_iron',
        fuel:null,loadedInput:2,loadedFuel:0,outputCount:0});
    },
    collect:async(/** @type {import('../src/contracts/player-application.js').CollectActionRequest} */ req)=>{
      takes++;assert.equal(req.itemCount,2);
      return createActionResult('achieved',{...base,stage:'output_collected',requestedCount:2,takenCount:2,storedCount:2});
    }
  };
  const bots=fixture.bots.map((bot,i)=>i?bot:{...bot,workstationActions:actions});
  const app=createPlayerApplication({bots,allowedBotNames:['A','B'],defaultBotName:'A',maxTimeoutMs:1000});
  t.after(async()=>{await app.dispose();await fixture.close();});
  const signal=new AbortController().signal;
  const call=(/** @type {string} */ tool,/** @type {unknown} */ args,/** @type {string} */ requestKey)=>app.call(tool,args,{requestKey,signal});
  const smelt={intent:'smelt',item:'iron_ingot',workstation:'blast_furnace',stage:'load',itemCount:2};
  const first=/** @type {any} */(await call('operate_workstation',smelt,'smelt-a'));
  const repeat=/** @type {any} */(await call('operate_workstation',smelt,'smelt-a'));
  assert.equal(first.kind,'accepted');assert.equal(first.operation.ref,repeat.operation.ref);
  await new Promise(resolve=>setImmediate(resolve));
  const status=/** @type {any} */(await call('inspect_operations',{intent:'status',operationRef:first.operation.ref},'status-a'));
  assert.equal(status.data.operation.data.stage,'loaded');assert.equal(loads,1);
  const second=/** @type {any} */(await call('operate_workstation',{intent:'collect',item:'iron_ingot',itemCount:2},'take-a'));
  assert.equal(second.kind,'accepted');await new Promise(resolve=>setImmediate(resolve));
  const result=/** @type {any} */(await call('inspect_operations',{intent:'status',operationRef:second.operation.ref},'status-b'));
  assert.equal(result.data.operation.data.storedCount,2);assert.equal(takes,1);
  for(const bad of [{intent:'smelt',workstation:'chest'},{intent:'smelt',stage:'loaded'},{intent:'smelt',y:60},
    {intent:'collect',itemCount:0},{intent:'collect',amountMode:'all',itemCount:2},{intent:'collect',fuel:'coal'}]){
    assert.throws(()=>validatePlayerParameters({item:'iron_ingot',...bad},'operate_workstation'));
  }
  assert.doesNotThrow(()=>validatePlayerParameters({intent:'collect',item:'iron_ingot',amountMode:'all'},'operate_workstation'));
});

test('合成材料的下标与组件样本按目录和实际入口共同校验，补料与其他动作不能借字段',()=>{
  for(const maxBytes of [15744,65536]){
    const tool=getPlayerToolSpecs({maxBytes}).find(row=>row.name==='operate_workstation');assert.ok(tool);
    const verify=new Ajv2020({strict:true}).compile(tool.inputSchema);
    const base={intent:'craft',item:'bread'};
    for(const materials of [{0:{likeSlot:9}},{8:{item:'minecraft:wheat',likeSlot:44}},{1:{item:'wheat'},2:{item:'wheat'}}]){
      const args={...base,materials};assert.ok(verify(args));assert.deepEqual(validatePlayerParameters(args,tool.name),args);
    }
    for(const materials of [{},[],null,{0:{}},{9:{item:'wheat'}},{'00':{likeSlot:9}},{1:{likeSlot:45}},{1:{likeSlot:8}},
      {0:{likeSlot:9.5}},{0:{item:'wheat',likeSlot:'9'}},{4:{item:'Bad'}},{0:{item:'a\n'}},{2:{slot:9}},{3:{item:'wheat',count:2}}]){
      const args={...base,materials};assert.equal(verify(args),false,JSON.stringify(args));
      assert.throws(()=>validatePlayerParameters(args,tool.name),{code:'invalidParameters'});
    }
    for(const intent of ['smelt','collect']){
      const args={...base,intent,materials:{0:{item:'wheat'}}};
      assert.equal(verify(args),false);assert.throws(()=>validatePlayerParameters(args,tool.name));
    }
  }
});

test('样本在受理时绑定，请求键不受条件键的顺序影响，错误原料消耗不能投影为完成',async t=>{
  const f=playerApplicationFixture();let prepared=0,runs=0;
  const {status,clicks,...counts}=progress;
  const actions={craft:async()=>assert.fail('带样本的请求必须在入队前准备'),
    prepareCraft(/** @type {import('../src/contracts/player-application.js').CraftActionRequest} */ input){
      prepared++;assert.deepEqual(input.materials,{0:{likeSlot:9,item:'oak_log'}});
      return {sampleItems:{9:'minecraft:oak_log'},run:async()=>{
        runs++;return createActionResult('achieved',{...counts,recipeRef:'a',workstation:null,windowRef:null,windowClosed:true,
          consumed:runs===1?counts.consumed:[{item:'minecraft:birch_log',count:1}]});
      }};
    }};
  const app=createPlayerApplication({bots:f.bots.map((bot,i)=>i?bot:{...bot,workstationActions:actions}),
    allowedBotNames:['A','B'],defaultBotName:'A',maxTimeoutMs:1000});
  t.after(async()=>{await app.dispose();await f.close();});
  const signal=new AbortController().signal;
  const request={intent:'craft',item:'oak_planks',materials:{0:{item:'oak_log',likeSlot:9}}};
  const first=/** @type {any} */(await app.call('operate_workstation',request,{requestKey:'a',signal}));
  const repeat=await app.call('operate_workstation',{...request,materials:{0:{likeSlot:9,item:'oak_log'}}},{requestKey:'a',signal});
  assert.deepEqual(repeat,first);assert.equal(prepared,1);
  await assert.rejects(app.call('operate_workstation',{...request,materials:{0:{likeSlot:10}}},{requestKey:'a',signal}),{code:'requestConflict'});
  const state=(/** @type {string} */ ref)=>app.call('inspect_operations',{intent:'status',operationRef:ref},{requestKey:'read-'+ref,signal});
  await new Promise(resolve=>setImmediate(resolve));
  const valid=/** @type {any} */(await state(first.operation.ref));assert.equal(valid.data.operation.state,'completed');
  const wrong=/** @type {any} */(await app.call('operate_workstation',request,{requestKey:'b',signal}));
  await new Promise(resolve=>setImmediate(resolve));
  await assert.rejects(state(wrong.operation.ref),{code:'invalidResult'});
  assert.equal(runs,2);assert.equal(prepared,2);
});

test('仅给样本槽也核对原物品，拒绝错料和缺样本产量，保留未加工原因',async t=>{
  const f=playerApplicationFixture(),{status,clicks,...counts}=progress;
  let run=0;
  const actions={craft:async()=>assert.fail(),prepareCraft(){
    const sampleItems=run<2?{9:'minecraft:oak_log'}:null;
    return {sampleItems,run:async()=>{
      run++;
      const common={workstation:null,windowRef:null,windowClosed:null};
      if(run===4)return createActionResult('achieved',{...counts,...common,recipeRef:'a',completedBatches:0,
        craftedCount:0,storedCount:0,consumed:[]});
      if(run===5)return createActionResult('unmet',{...counts,...common,requestedBatches:0,completedBatches:0,
        recipeId:null,recipeRef:null,craftedCount:0,storedCount:0,consumed:[],reason:'materialSampleUnavailable'});
      return createActionResult('achieved',{...counts,...common,recipeRef:'a',windowClosed:true,
        consumed:run===2?[{item:'minecraft:birch_log',count:1}]:counts.consumed});
    }};
  }};
  const app=createPlayerApplication({bots:f.bots.map((bot,i)=>i?bot:{...bot,workstationActions:actions}),
    allowedBotNames:['A','B'],defaultBotName:'A',maxTimeoutMs:1000});
  t.after(async()=>{await app.dispose();await f.close();});
  const signal=new AbortController().signal;
  async function next(){
    const requestKey='sample-'+run;
    const accepted=/** @type {any} */(await app.call('operate_workstation',
      {intent:'craft',item:'oak_planks',materials:{0:{likeSlot:9}}},{requestKey,signal}));
    await new Promise(resolve=>setImmediate(resolve));
    const result=/** @type {any} */(await app.call('inspect_operations',{intent:'status',operationRef:accepted.operation.ref},
      {requestKey:'read-'+requestKey,signal}));
    return result.data.operation;
  }
  const completed=await next();
  assert.equal(completed.state,'completed');assert.deepEqual(completed.data.consumed,counts.consumed);
  assert.doesNotMatch(JSON.stringify(completed),/sampleItems|likeSlot|components/);
  await assert.rejects(next(),{code:'invalidResult'});
  await assert.rejects(next(),{code:'invalidResult'});
  await assert.rejects(next(),{code:'invalidResult'});
  const missing=await next();
  assert.equal(missing.data.reason,'materialSampleUnavailable');assert.equal(missing.data.craftedCount,0);
});

test('样本已绑定后排队换窗或原引用重开不执行，原窗口仍可执行',async t=>{
  const clock=new FakeClock(),f=playerApplicationFixture({clock}),{status,clicks,...counts}=progress;
  let generation=1,reference='one',prepared=0,runs=0;
  const actions={craft:async()=>assert.fail(),prepareCraft(){
    prepared++;
    return {sampleItems:{9:'minecraft:oak_log'},run:async()=>{
      runs++;return createActionResult('achieved',{...counts,workstation:null,recipeRef:'a',windowRef:reference,windowClosed:false});
    }};
  }};
  const app=createPlayerApplication({bots:f.bots.map((bot,i)=>i?bot:{...bot,workstationActions:actions,
    itemActions:{currentWindowGeneration:()=>generation,prepareEat:()=>assert.fail()},
    inventoryActions:{currentWindowRef:()=>reference,transfer:async()=>assert.fail()}}),
    allowedBotNames:['A','B'],defaultBotName:'A',maxTimeoutMs:1000});
  t.after(async()=>{await app.dispose();await f.close();});
  const signal=new AbortController().signal;
  for(const mode of ['window','generation','same']){
    await app.call('wait_for',{intent:'duration',durationMs:10},{requestKey:'hold-'+mode,signal});
    await new Promise(resolve=>setImmediate(resolve));
    const queued=/** @type {any} */(await app.call('operate_workstation',
      {intent:'craft',item:'oak_planks',materials:{0:{likeSlot:9}}},{requestKey:mode,signal}));
    assert.equal(queued.operation.state,'queued');assert.equal(runs,0);
    if(mode==='window')reference='other';
    if(mode==='generation')generation++;
    clock.advanceTo(clock.nowMonoMs()+10);
    await new Promise(resolve=>setImmediate(resolve));
    const result=/** @type {any} */(await app.call('inspect_operations',{intent:'status',operationRef:queued.operation.ref},
      {requestKey:'read-'+mode,signal}));
    assert.equal(result.data.operation.state,mode==='same'?'completed':'failed');
  }
  assert.equal(prepared,3);assert.equal(runs,1);
});

test('切石开窗后配方重载且输入格为外来物品，不执行加工或自动归还',async()=>{
  const {context,lease}=fixture(),target={x:8,y:17,z:10};
  const input={item:'stone_slab',...target};
  const row={kind:'stonecutting',id:'minecraft:slab',result:{id:'minecraft:stone_slab',count:2}};
  const scope={sessionRef:context.sessionRef,epoch:1,configurationEpoch:1,entityRevision:1,dimensionEpoch:1};
  let opened=false,closed=0,retained=0;
  const recipes=[row],block='minecraft:stonecutter';
  const domain=/** @type {NonNullable<ReturnType<Ports['getDomain']>>} */(/** @type {unknown} */({
    inventoryPort:{window:()=>({scope,generation:opened?2:1,window:opened?{windowId:3,windowRef:'new-cut',
      layout:{type:block},lastFullSequence:4,properties:[{property:0,value:0}],slots:[{kind:'resolved'}]}:null})},
    playerPort:{snapshot:()=>({abilities:{gamemode:0}})},worldPort:{readBlock:()=>({value:{rule:{name:block}}})},
    recipePort:{snapshot:()=>({recipes,sessionEpoch:1,revision:opened?2:1,configurationEpoch:1,complete:true})}
  }));
  const control=createCraftingControl({getDomain:()=>domain,valid:()=>true,withControls:async(_owner,run)=>run(lease),
    sendChoice:async()=>assert.fail(),confirmChoice:()=>true,transactions:{craft:async()=>assert.fail(),cut:async()=>assert.fail(),canReturnWindowInputs:()=>false},
    visit:async(_point,_owner,visit)=>visit.run(lease,block,visit.current),
    open:async()=>{opened=true;return createActionResult('achieved',{windowRef:'new-cut',block,sentToServer:true});},
    close:async()=>{closed++;return assert.fail('没有归还资格');},
    retain:(owner,ref)=>{assert.equal(owner,context);assert.equal(ref,'new-cut');retained++;},confirm:()=>{}});
  const answer=await control.prepareProcess(input).run(context);
  assert.equal(opened,true);assert.equal(closed,0);assert.equal(retained,1);assert.notEqual(answer.outcome,'achieved');
});

test('切石最后入包时配方重新声明，已核实引用仍随历史回执返回且不再用于下一次加工',async()=>{
  const {context,lease}=fixture(),item={id:'minecraft:stone_slab',count:2};
  const row={kind:'stonecutting',id:'minecraft:slab',result:item,ingredients:[{itemIds:['minecraft:stone']}]};
  const scope={sessionRef:context.sessionRef,epoch:1,dimensionEpoch:1,entityRevision:1,configurationEpoch:1};
  let calls=0,recipes=[row];
  const domain=/** @type {NonNullable<ReturnType<Ports['getDomain']>>} */(/** @type {unknown} */({
    inventoryPort:{window:()=>({scope,generation:1,window:{windowId:3,windowRef:'cut',
      layout:{type:'minecraft:stonecutter'},lastFullSequence:4,properties:[{property:0,value:0}]}})},
    playerPort:{snapshot:()=>({abilities:{gamemode:0}})},
    recipePort:{snapshot:()=>({recipes,sessionEpoch:1,revision:1,configurationEpoch:1,complete:true})}
  }));
  const control=createCraftingControl({getDomain:()=>domain,valid:()=>true,withControls:async(_owner,run)=>run(lease),
    sendChoice:async()=>assert.fail(),confirmChoice:()=>true,transactions:{craft:async()=>assert.fail(),cut:async()=>{
      calls++;recipes=[{...row}];
      return {...progress,item:item.id,recipeId:row.id,craftedCount:2,storedCount:2,consumed:[{item:'minecraft:stone',count:1}]};
    }},open:async()=>assert.fail(),close:async()=>assert.fail(),confirm:()=>{}});
  const recipeRef=control.referenceFor(domain.recipePort.snapshot(),row.id);assert.ok(recipeRef);
  const run=()=>control.prepareProcess({item:item.id,recipeRef,windowRef:'cut'}).run(context);
  const first=await run();
  assert.equal(first.outcome,'achieved');
  assert.equal(/** @type {{recipeRef:string}} */(first.data).recipeRef,recipeRef);
  assert.equal(/** @type {{storedCount:number}} */(first.data).storedCount,2);
  assert.equal(/** @type {{reason:string}} */((await run()).data).reason,'staleRecipeRef');
  assert.equal(calls,1);
});

test('切石选择中断后仅凭原访问的迟到回执确认一次，换料恢复、跨角色、到期或撤销均不确认',async()=>{
  for(const phase of ['ready','delayed','changed','other','expired','denied','cancelled','unconfirmed']){
    const {context:base}=fixture(),clock=new FakeClock(),operation=new AbortController(),controller=new AbortController();
    operation.abort();
    const context={...base,clock,signal:operation.signal};
    const cleanup={...context,contextRef:'cleanup',signal:controller.signal,cleanupDeadlineMonoMs:200};
    const changes=/** @type {Set<()=>void>} */(new Set());
    let invalid=false,ready=phase==='ready'||phase==='unconfirmed',confirmed=0;
    const fire=()=>{for(const run of [...changes])run();};
    const pending=pendingMenuChoice(context,changes,()=>{
      if(invalid)throw new Error('原料已换');return ready?5:null;
    },rev=>{assert.equal(rev,5);confirmed++;return phase!=='unconfirmed';});
    if(phase==='changed'){invalid=true;fire();invalid=false;}
    if(phase==='other')cleanup.sessionRef='other';
    const result=pending.settle(cleanup,()=>phase!=='denied');
    if(phase==='expired')clock.advanceTo(200);
    if(phase==='cancelled')controller.abort();
    ready=true;fire();
    const ok=phase==='ready'||phase==='delayed';
    if(ok)await result;else await assert.rejects(result);
    assert.equal(pending.confirmed(),ok);assert.equal(clock.pendingCount,0);
    await assert.rejects(pending.settle(cleanup,()=>true));
    fire();assert.equal(confirmed,Number(ok||phase==='unconfirmed'));assert.equal(changes.size,0);
  }
});

test('自动合成器以坐标和布尔开关为终态，禁止裸按钮、物品和无效槽号',()=>{
  for(const maxBytes of [15744,65536]){
    const tool=getPlayerToolSpecs({maxBytes}).find(row=>row.name==='operate_workstation');assert.ok(tool);
    const check=new Ajv2020({strict:true}).compile(tool.inputSchema);
    const input={intent:'configure',x:8,y:17,z:10,slots:{0:false,8:true}};
    for(const patch of [{},{workstation:'crafter',fixedPosition:true},{slots:{2:true},timeoutMs:500}]){
      const args={...input,...patch};assert.ok(check(args));assert.deepEqual(validatePlayerParameters(args,tool.name),args);
    }
    const {z,...incomplete}=input;
    for(const args of [incomplete,{...input,windowRef:'old'},{...input,item:'stone'},{...input,workstation:'beacon'},
      {...input,button:2},...[[],{},null,{'00':true},{9:false},{1:'false'},{2:1},{3:{enabled:true}}].map(slots=>({...input,slots}))]){
      assert.equal(check(args),false,JSON.stringify(args));
      assert.throws(()=>validatePlayerParameters(args,tool.name),{code:'invalidParameters'});
    }
  }
});

test('合成器整盘布局和停用清单分离，支持空盘、清空停用和本窗样本，不能把预览当样本',()=>{
  const common={intent:'configure',x:8,y:17,z:10};
  const grid=Array.from({length:9},(_,i)=>i===5?{item:'minecraft:stone',count:2,likeSlot:44}:null);
  const blocked={...common,grid,disabledSlots:[5]};
  for(const maxBytes of [15744,65536]){
    const tool=getPlayerToolSpecs({maxBytes}).find(t=>t.name==='operate_workstation');assert.ok(tool);
    const check=new Ajv2020({strict:true}).compile(tool.inputSchema);
    for(const value of [{grid},{grid:Array(9).fill(null)},{disabledSlots:[]},{grid,disabledSlots:[0,4]}]){
      const args={...common,...value};
      assert.ok(check(args),JSON.stringify(check.errors));assert.deepEqual(validatePlayerParameters(args,tool.name),args);
    }
    for(const value of [{},{disabledSlots:[1,1]},{disabledSlots:[-1]},{disabledSlots:[9]},{grid:[]},
        {slots:{0:true},grid},{slots:{1:true},disabledSlots:[1]},{grid:[...grid,null]},
        ...[{item:'stone'},{count:1},{item:'apple',count:0},{item:'a:',count:1},{item:'iron',count:100},
          {item:'iron',count:1,likeSlot:45},{item:'iron',count:1,claim:true}].map(cell=>({grid:[cell,...grid.slice(1)]}))]){
      const args={...common,...value};
      assert.equal(check(args),false,JSON.stringify(args));assert.throws(()=>validatePlayerParameters(args,tool.name),{code:'invalidParameters'});
    }
    assert.throws(()=>validatePlayerParameters(blocked,tool.name),{code:'invalidParameters'});
  }
});

test('布料请求按九格顺序、组件样本和停用格集合幂等，已确认的物品目标不能复用其他样本',async t=>{
  const f=playerApplicationFixture();let starts=0;
  const grid=Array.from({length:9},(_,i)=>i===4?{item:'oak_log',count:1,likeSlot:9}:null);
  const base={intent:'configure',x:8,y:17,z:10,grid,disabledSlots:[1,0]};
  const actions={prepareConfiguration(/** @type {any} */ input){
    assert.deepEqual(input.grid,grid);assert.equal(input.slots[0],false);assert.equal(input.slots[8],true);
    assert.equal(input.slots[4],true);starts++;
    return async()=>createActionResult('achieved',{access:'closed',requestedSlots:9,matchedSlots:9,remainingSlots:[],
      changedSlots:[0,1,4],sentToServer:true,reason:null,message:null});
  }};
  Object.assign(f.bots[0],{workstationActions:actions});t.after(f.close);
  const call=(/** @type {object} */ args)=>f.application.call('operate_workstation',args,{requestKey:'grid',signal:new AbortController().signal});
  const op=/** @type {any} */(await call(base));assert.equal(op.kind,'accepted');
  await new Promise(resolve=>setImmediate(resolve));
  const detail=/** @type {any} */(await f.application.call('inspect_operations',{intent:'status',operationRef:op.operation.ref},
    {requestKey:'check',signal:new AbortController().signal}));
  assert.match(detail.data.operation.data.message,/九格/);
  const same=grid.map(value=>value&&{likeSlot:value.likeSlot,count:1,item:'oak_log'});
  assert.deepEqual(await call({...base,grid:same,disabledSlots:[0,1]}),op);
  await assert.rejects(call({...base,grid:grid.map(value=>value&&{...value,likeSlot:10})}),{code:'requestConflict'});
  assert.equal(starts,1);
});

test('配置自动合成器按请求键幂等，禁止借用其他格号、伪造完成和跨角色访问',async t=>{
  const f=playerApplicationFixture();let prepared=0,runs=0;
  const data={access:'closed',requestedSlots:2,matchedSlots:2,remainingSlots:[],changedSlots:[1],
    sentToServer:true,reason:null,message:null};
  /** @type {object} */let patch={};
  const actions={craft:async()=>assert.fail(),prepareConfiguration(/** @type {object} */ input){
    assert.deepEqual(input,{x:8,y:17,z:10,slots:{1:false,4:true},fixedPosition:false});prepared++;
    return async()=>{runs++;return createActionResult('achieved',{...data,...patch});};
  }};
  const app=createPlayerApplication({bots:f.bots.map((bot,i)=>i?bot:{...bot,workstationActions:actions}),
    allowedBotNames:['A','B'],defaultBotName:'A',maxTimeoutMs:1000});
  t.after(async()=>{await app.dispose();await f.close();});
  const request={intent:'configure',x:8,y:17,z:10,slots:{1:false,4:true}};
  const ctx=(/** @type {string} */ requestKey)=>({requestKey,signal:new AbortController().signal});
  const submit=(/** @type {string} */ key)=>app.call('operate_workstation',request,ctx(key));
  const status=(/** @type {string} */ operationRef)=>app.call('inspect_operations',{intent:'status',operationRef},ctx('read-'+operationRef));
  const first=/** @type {any} */(await submit('cfg'));
  await new Promise(resolve=>setImmediate(resolve));
  const detail=/** @type {any} */(await status(first.operation.ref));
  assert.match(detail.data.operation.data.message,/自动合成器.*启用 4.*停用 1/);
  assert.deepEqual(await submit('cfg'),first);assert.equal(prepared,1);assert.equal(runs,1);
  await assert.rejects(app.call('operate_workstation',{...request,slots:{1:true,4:true}},ctx('cfg')),{code:'requestConflict'});
  const roles=/** @type {any} */(await app.call('get_game_context',{intent:'roles'},ctx('roles'))).data.roles;
  await assert.rejects(app.call('operate_workstation',{...request,roleRef:roles[1].roleRef},ctx('b')),{code:'actionUnavailable'});
  for(patch of [{changedSlots:[2]},{access:'open'},{matchedSlots:1,remainingSlots:[4]},
      {sentToServer:false},{requestedSlots:3},{approach:{arrived:true,position:{x:900,y:17,z:10},message:null,sentToServer:true}}]){
    const ref=/** @type {any} */(await submit('wrong-'+prepared)).operation.ref;
    await new Promise(resolve=>setImmediate(resolve));
    await assert.rejects(status(ref),{code:'invalidResult'});
  }
  assert.equal(runs,7);
});

test('切石加工仅接受原料零，限定工作站、完整位置与额外产出，不让客户端提交菜单下标',()=>{
  for(const maxBytes of [15744,65536]){
    const tool=getPlayerToolSpecs({maxBytes}).find(row=>row.name==='operate_workstation');assert.ok(tool);
    const check=new Ajv2020({strict:true}).compile(tool.inputSchema);
    const input={intent:'process',item:'stone_slab'};
    for(const patch of [{},{craftBatches:2},{workstation:'stonecutter',minOutputCount:3,maxExtraOutput:1},
      {x:1,y:2,z:3,fixedPosition:true,materials:{0:{item:'stone',likeSlot:44}}},{recipeRef:'bound',windowRef:'opened'}]){
      const args={...input,...patch};assert.ok(check(args),JSON.stringify(check.errors));
      assert.deepEqual(validatePlayerParameters(args,tool.name),args);
    }
    for(const patch of [{item:''},{workstation:'crafting_table'},{y:0},{maxExtraOutput:1},{craftBatches:0},{button:0},
      {option:1},{slot:1},{materials:{1:{item:'stone'}}},{materials:{0:{item:'stone'},1:{item:'stone'}}},
      {materials:{0:{likeSlot:8}}},{materials:{0:{}}},{fuel:'coal'}]){
      const args={...input,...patch};assert.equal(check(args),false,JSON.stringify(args));
      assert.throws(()=>validatePlayerParameters(args,tool.name),{code:'invalidParameters'});
    }
  }
});

test('切石加工只排一次，按角色、配方、原料样本、批数、坐标与入包产量核对回执',async t=>{
  const f=playerApplicationFixture();let prepared=0,runs=0;
  const point={x:8,y:17,z:10};
  const data={item:'minecraft:stone_slab',recipeId:'minecraft:slabs',recipeRef:'cut',requestedBatches:2,completedBatches:2,
    consumed:[{item:'minecraft:stone',count:2}],remainders:[],craftedCount:4,storedCount:4,workstation:point,windowClosed:true,windowRef:null,reason:null};
  /** @type {object} */let patch={};
  const actions={craft:async()=>assert.fail('切石不进入普通合成'),
    prepareProcess(/** @type {import('../src/contracts/player-application.js').CraftActionRequest} */ input){
      prepared++;assert.equal(input.item,'stone_slab');
      return {sampleItems:{9:'minecraft:stone'},run:async()=>{runs++;return createActionResult('achieved',{...data,...patch});}};
    }};
  const app=createPlayerApplication({bots:f.bots.map((bot,i)=>i?bot:{...bot,workstationActions:actions}),
    allowedBotNames:['A','B'],defaultBotName:'A',maxTimeoutMs:1000});
  t.after(async()=>{await app.dispose();await f.close();});
  const request={intent:'process',item:'stone_slab',recipeId:'slabs',recipeRef:'cut',...point,minOutputCount:3,maxExtraOutput:1,
    materials:{0:{likeSlot:9,item:'stone'}}};
  const ctx=(/** @type {string} */ requestKey)=>({requestKey,signal:new AbortController().signal});
  const submit=(/** @type {string} */ key)=>app.call('operate_workstation',request,ctx(key));
  const status=(/** @type {string} */ operationRef)=>app.call('inspect_operations',{intent:'status',operationRef},ctx('read-'+operationRef));
  const first=/** @type {any} */(await submit('cut'));
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(/** @type {any} */(await status(first.operation.ref)).data.operation.data,data);
  assert.deepEqual(await submit('cut'),first);assert.equal(prepared,1);assert.equal(runs,1);
  await assert.rejects(app.call('operate_workstation',{...request,item:'stone_bricks'},ctx('cut')),{code:'requestConflict'});
  const roles=/** @type {any} */(await app.call('get_game_context',{intent:'roles'},ctx('roles'))).data.roles;
  await assert.rejects(app.call('operate_workstation',{...request,roleRef:roles[1].roleRef},ctx('b')),{code:'actionUnavailable'});
  for(patch of [{storedCount:2},{recipeId:'minecraft:wrong'},{recipeRef:'other'},{workstation:{...point,z:11}},
    {craftedCount:6,storedCount:6},{consumed:[{item:'minecraft:andesite',count:2}]},{remainders:[{item:'minecraft:stone',count:1}]}]){
    const ref=/** @type {any} */(await submit('wrong-'+prepared)).operation.ref;
    await new Promise(resolve=>setImmediate(resolve));
    await assert.rejects(status(ref),{code:'invalidResult'});
  }
  assert.equal(runs,8);
});

test('工作台入口按真实队列受理，重放同一请求键只制作一次并可查询入包回执',async t=>{
  const f=playerApplicationFixture();let calls=0;
  const data={...progress,workstation:null,windowRef:null,windowClosed:true,recipeRef:'recipe-ref'};
  const {status,clicks,...publicData}=data;
  const bots=f.bots.map((bot,i)=>i?bot:{...bot,workstationActions:{craft:async(/** @type {import('../src/contracts/player-application.js').CraftActionRequest} */ input)=>{
    calls++;assert.deepEqual(input,{item:'oak_planks',minOutputCount:1,maxExtraOutput:3});return createActionResult('achieved',publicData);
  }}});
  const app=createPlayerApplication({bots,allowedBotNames:['A','B'],defaultBotName:'A',maxTimeoutMs:1000});
  t.after(async()=>{await app.dispose();await f.close();});
  const signal=new AbortController().signal,args={intent:'craft',item:'oak_planks',minOutputCount:1,maxExtraOutput:3};
  const first=/** @type {any} */(await app.call('operate_workstation',args,{requestKey:'one',signal}));
  const again=/** @type {any} */(await app.call('operate_workstation',args,{requestKey:'one',signal}));
  assert.equal(first.kind,'accepted');assert.equal(first.operation.ref,again.operation.ref);
  await new Promise(resolve=>setImmediate(resolve));
  const result=/** @type {any} */(await app.call('inspect_operations',{intent:'status',operationRef:first.operation.ref},{requestKey:'read',signal}));
  assert.equal(calls,1);assert.equal(result.data.operation.state,'completed');assert.equal(result.data.operation.data.storedCount,4);
  for(const bad of [{x:1},{maxExtraOutput:1},{x:1,y:2},{craftBatches:0}])assert.throws(()=>validatePlayerParameters({intent:'craft',item:'oak_planks',...bad},'operate_workstation'));
});
