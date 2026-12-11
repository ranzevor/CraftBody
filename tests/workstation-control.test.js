import test from 'node:test';
import assert from 'node:assert/strict';
import { createCraftingControl } from '../src/bootstrap/craftingControl.js';
import { createActionResult } from '../src/contracts/action-result.js';
import { createPlayerApplication, validatePlayerParameters } from '../src/application/playerTools.js';
import { playerApplicationFixture } from './helpers/playerApplication.js';
import { FakeClock } from './helpers/fakeClock.js';

/** @typedef {Parameters<typeof createCraftingControl>[0]} Ports */
/** @typedef {import('../src/contracts/kernel.js').ActionContext} Context */
/** @typedef {import('../src/contracts/kernel.js').ControlLease} Lease */
const stack = {id:'minecraft:oak_planks',count:4};
const recipe = {kind:'shapeless',id:stack.id,result:stack};
const progress = Object.freeze({status:/** @type {const} */('completed'),item:stack.id,recipeId:recipe.id,requestedBatches:1,
  completedBatches:1,craftedCount:4,storedCount:4,consumed:[{item:'minecraft:oak_log',count:1}],remainders:[],reason:null,clicks:[]});

function fixture(openWindow = true) {
  const signal = new AbortController().signal, clock = new FakeClock();
  const scope={sessionRef:'workstation-test',epoch:1,dimensionEpoch:1,executionGeneration:1};
  /** @type {Context} */ const context={...scope,contextRef:'ctx',operationRef:'op',parentContextRef:null,
    authorizationScope:{botRef:'A',permissions:['window','interact']},signal,clock,deadlineMonoMs:1000,operationDeadlineMonoMs:1000};
  /** @type {Lease} */ const lease={...scope,leaseRef:'lease',ownerOperationRef:'op',resources:['view','window','hand'],
    leaseRevision:1,expiresAtMonoMs:1000,state:'granted'};
  let bound = true, reconfigure = false, recipeRows = [recipe], calls = 0, openCalls = 0;
  /** @type {{source:string,selected:number|null}} */ let selection={source:'initial',selected:0};
  /** @type {(number|null|undefined)[]} */const observed=[];
  const domain = /** @type {NonNullable<ReturnType<Ports['getDomain']>>} */ (/** @type {unknown} */ ({
    inventoryPort:{selection:{read:()=>selection},window:()=>{if(!bound)throw Error('inventoryNotBound');return {window:openWindow ? {windowRef:'one',layout:{type:'minecraft:crafting'},lastFullSequence:4} : null};}},
    playerPort:{snapshot:()=>({abilities:{gamemode:0}})},
    recipePort:{snapshot:()=>{if(!bound)throw Error('recipesNotBound');return {recipes:recipeRows,revision:1,configurationEpoch:1,complete:true};}}
  }));
  const control = createCraftingControl({getDomain:()=>domain,valid:()=>true,transactions:{craft:async(_request,_ctx,_lease,ports)=>{
    observed.push(ports.selectedHotbar?.());calls++;if(reconfigure)bound=false;return progress;
  }},close:async()=>{throw Error('调用者已打开的工作台应保持打开');},open:async()=>{
    if(openWindow)throw Error('已有工作台无需再打开');
    openCalls++;return createActionResult('unmet',{reason:'workstationUnavailable'});
  },confirm:()=>{}});
  /** @param {string} [recipeRef] */
  const run = (recipeRef) => control.craft({item:'oak_planks',windowRef:'one',...(recipeRef?{recipeRef}:{})},context,lease);
  return {control,domain,run,observed,context,lease,openCalls:()=>openCalls,select:(/** @type {string} */ source,/** @type {number|null} */ selected)=>{selection={source,selected};},calls:()=>calls,changeDuringCraft:()=>{reconfigure=true;},reload:()=>{recipeRows=[{...recipe}];}};
}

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
