import test from 'node:test';
import assert from 'node:assert/strict';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { getPlayerToolSpecs, PlayerToolError, validatePlayerParameters } from '../src/application/playerTools.js';
import { createActionResult } from '../src/contracts/action-result.js';
import { eatingMessage } from '../src/contracts/eating-reasons.js';
import { playerApplicationFixture } from './helpers/playerApplication.js';
import { FakeClock } from './helpers/fakeClock.js';

const signal = new AbortController().signal;
/** @param {string} requestKey */
const request = requestKey => ({requestKey,signal});
/** @param {string} code */
const fails = code => (/** @type {unknown} */ error) => error instanceof PlayerToolError && error.code === code;
const flush = () => new Promise(resolve => setImmediate(resolve));
const facts = {item:'minecraft:bread',hand:'main',consumedCount:1,confirmedCount:1,foodBefore:11,foodAfter:16,
  inventoryConfirmed:true,foodConfirmed:true,sentToServer:true,reason:null,message:null};

/** @param {import('node:test').TestContext} t @param {import('../src/contracts/player-application.js').ItemActionsPort} itemActions @param {number} [maxRetained] */
function fixture(t,itemActions,maxRetained) {
  const clock = new FakeClock(), game = playerApplicationFixture({clock,maxRetained}); t.after(game.close);
  Object.assign(game.bots[0],{itemActions});
  const {application} = game;
  /** @param {string} key @param {object} [fields] */
  async function eat(key,fields={}) {
    return /** @type {any} */ (await application.call('use_item',{intent:'eat',...fields},request(key)));
  }
  /** @param {string} operationRef @param {object} [fields] */
  async function status(operationRef,fields={}) {
    const answer = /** @type {any} */ (await application.call('inspect_operations',{intent:'status',operationRef,...fields},request('read')));
    return answer.data.operation;
  }
  return {clock,game,application,eat,status};
}

test('进食只接受指定维度和有效组件，面包不能从方块处理入口使用', () => {
  const components = {
    'minecraft:food':{nutrition:5,saturation:6,can_always_eat:false,eat_seconds:1.6,effects:[],using_converts_to:null},
    'minecraft:enchantments':{levels:[{id:'minecraft:fortune',level:1}],showInTooltip:false},
    'minecraft:attribute_modifiers':{modifiers:[],showInTooltip:true},'minecraft:lore':{lines:[],styledLines:[]},
    'minecraft:repair_cost':0,'minecraft:rarity':'common','minecraft:max_stack_size':64,'minecraft:enchantment_glint_override':true
  };
  for (const input of [{intent:'eat'},{intent:'eat',targetFood:1},{intent:'eat',from:45,hand:'main',count:99,components},
    {intent:'eat',from:9,hand:'off',timeoutMs:120000,targetFood:20}]) {
    const accepted = validatePlayerParameters(input,'use_item');
    assert.deepEqual(accepted,input); assert.ok(Object.isFrozen(accepted));
  }
  for (const fields of [{count:100},{count:1.5},{targetFood:0},{targetFood:21},{timeoutMs:1},{timeoutMs:120001},
    {item:'Bad Name'},{components:null},{components:[]},{components:{'minecraft:food':{nutrition:1,saturation:6,effects:[{}]}}},
    {components:{'minecraft:enchantments':{levels:[{id:'minecraft:fortune',level:1},{id:'minecraft:fortune',level:2}],showInTooltip:false}}},
    {components:{'minecraft:enchantment_glint_override':1}},{components:{'minecraft:max_stack_size':100}},
    {equipmentSlot:'head'},{permissions:['itemUse']},{constructor:true}]) {
    assert.throws(()=>validatePlayerParameters({intent:'eat',...fields},'use_item'),fails('invalidParameters'));
  }
  const target={x:8,y:17,z:10};
  for(const fields of [{},{...target},{...target,operation:'fertilize'}])
    assert.throws(()=>validatePlayerParameters({intent:'use',item:'bread',...fields},'use_item'),fails('invalidParameters'));
  const use={intent:'use',item:'bone_meal',...target};
  assert.deepEqual(validatePlayerParameters(use,'use_item'),use);
  assert.throws(()=>validatePlayerParameters({...use,targetFood:20},'use_item'),fails('invalidParameters'));
});

test('进食按角色入队，重排组件字段仍返回同一回执，超出动作上限不入队', async t => {
  /** @type {unknown[]} */ const calls = [];
  const f = fixture(t,{currentWindowGeneration:()=>0,prepareEat:input=>async context=>{
    calls.push([input,context.deadlineMonoMs,context.operationDeadlineMonoMs,context.authorizationScope.botRef]);
    return createActionResult('achieved',facts);
  }});
  const roles = /** @type {any} */ (await f.application.call('get_game_context',{intent:'roles'},request('roles')));
  const [a,b] = roles.data.roles, input = {item:'bread',from:45,hand:'main',count:1,
    components:{'minecraft:food':{nutrition:5,saturation:6},'minecraft:max_stack_size':64}};
  await assert.rejects(f.eat('missing',{roleRef:b.roleRef}),fails('actionUnavailable'));
  await assert.rejects(f.eat('late',{timeoutMs:1001}),fails('invalidParameters'));
  const args = {...input,roleRef:a.roleRef,timeoutMs:400};
  const accepted = await f.eat('eat',args); await flush();
  const repeated = await f.eat('eat',{...args,components:{'minecraft:max_stack_size':64,'minecraft:food':{saturation:6,nutrition:5}}});
  assert.deepEqual(repeated,accepted); assert.deepEqual(f.application.getAcceptedOperation('eat'),accepted.operation);
  await assert.rejects(f.eat('eat',{...args,hand:'off'}),fails('requestConflict'));
  await assert.rejects(f.status(accepted.operation.ref,{roleRef:b.roleRef}),fails('operationNotFound'));
  assert.deepEqual((await f.status(accepted.operation.ref)).data,facts);
  assert.deepEqual(calls,[[input,400,400,'A']]);
});

test('只有点名一份金苹果且不设饥饿目标时才可允许饱食使用，大小帧和执行入口同判',()=>{
  const fields={intent:'eat',allowWhenFull:true};
  for(const maxBytes of [15744,65536]){
    const spec=getPlayerToolSpecs({maxBytes}).find(tool=>tool.name==='use_item');assert.ok(spec);
    const check=new Ajv2020({strict:true}).compile(spec.inputSchema);
    for(const item of ['golden_apple','enchanted_golden_apple','minecraft:golden_apple','minecraft:enchanted_golden_apple']){
      const input={...fields,item,count:1};assert.ok(check(input));
      assert.deepEqual(validatePlayerParameters(input,'use_item'),input);
    }
    for(const extra of [{},{item:'bread'},{item:'apple'},{item:'golden_apple',targetFood:20},
      {item:'golden_apple',count:2},{item:'golden_apple',allowWhenFull:'yes'}]){
      const input={...fields,...extra};assert.equal(check(input),false);
      assert.throws(()=>validatePlayerParameters(input,'use_item'),fails('invalidParameters'));
    }
  }
});

test('普通食物不能用满饥饿基线确认消耗，单份已达上限也不能附加一次未知使用',async t=>{
  const full={...facts,foodBefore:20,foodAfter:20};
  const extra={...facts,item:'minecraft:golden_apple',consumedCount:null,
    inventoryConfirmed:false,foodConfirmed:false,effectsConfirmed:false,foodAfter:null,
    reason:'foodEffectsChanged',message:eatingMessage('foodEffectsChanged')};
  const f=fixture(t,{currentWindowGeneration:()=>0,prepareEat:input=>async()=>input.item==='bread'?
    createActionResult('achieved',full):createActionResult('unknown',extra)});
  const bread=await f.eat('full-bread',{item:'bread'});await flush();
  await assert.rejects(f.status(bread.operation.ref),fails('invalidResult'));
  const single=await f.eat('single',{item:'golden_apple',allowWhenFull:true,count:1});await flush();
  await assert.rejects(f.status(single.operation.ref),fails('invalidResult'));
  const multiple=await f.eat('more',{item:'golden_apple',count:2});await flush();
  assert.equal((await f.status(multiple.operation.ref)).data.consumedCount,null);
});

test('满饥饿按原请求核对金苹果，拒绝补造饥饿变化或省略效果和消耗',async t=>{
  const apple={...facts,item:'minecraft:golden_apple',foodBefore:20,foodConfirmed:false,foodAfter:null,effectsConfirmed:true};
  let value=/** @type {any} */(apple);
  const inputs=/** @type {object[]} */([]);
  const f=fixture(t,{currentWindowGeneration:()=>0,prepareEat(input){
    inputs.push(input);return async()=>createActionResult('achieved',value);
  }},12);
  const fields={item:'golden_apple',allowWhenFull:true};
  const accepted=await f.eat('full',fields);await flush();
  assert.deepEqual((await f.status(accepted.operation.ref)).data,apple);
  assert.deepEqual(await f.eat('full',fields),accepted);
  await assert.rejects(f.eat('full',{item:fields.item}),fails('requestConflict'));
  assert.deepEqual(inputs,[fields]);
  const denied=await f.eat('denied',{item:fields.item});await flush();
  await assert.rejects(f.status(denied.operation.ref),fails('invalidResult'));
  for(const change of [{foodConfirmed:true,foodAfter:20},{effectsConfirmed:false},{inventoryConfirmed:false},
    {foodAfter:19},{consumedCount:0},{foodBefore:19}]){
    value={...apple,...change};
    const op=await f.eat('invalid-'+inputs.length,fields);await flush();
    await assert.rejects(f.status(op.operation.ref),fails('invalidResult'));
  }
});

test('显式金苹果须单独确认附加效果，缺少效果时仍保留已观测的扣料和饥饿值',async t=>{
  const apple={...facts,item:'minecraft:golden_apple',foodAfter:15,effectsConfirmed:true};
  let value=/** @type {any} */(apple),unknown=false;
  const f=fixture(t,{currentWindowGeneration:()=>0,prepareEat:()=>async()=>createActionResult(unknown?'unknown':'achieved',value)},20);
  async function operation(/** @type {string} */ key,/** @type {object} */ input){
    const accepted=await f.eat(key,input);await flush();
    return f.status(accepted.operation.ref);
  }
  const input={item:'golden_apple'};
  assert.deepEqual((await operation('golden',input)).data,apple);
  await assert.rejects(operation('not-requested',{}),fails('invalidResult'));
  for(const [before,after] of [[20,20],[11,11],[11,10],[11,16],[11,20]]){
    value={...apple,foodBefore:before,foodAfter:after};
    await assert.rejects(operation('hunger-'+before+'-'+after,input),fails('invalidResult'));
  }
  value={...apple,foodBefore:18,foodAfter:20};
  assert.equal((await operation('limit',input)).data.foodAfter,20);
  value={...facts,effectsConfirmed:true};
  await assert.rejects(operation('not-golden',{item:'bread'}),fails('invalidResult'));
  value={...facts,item:apple.item};
  await assert.rejects(operation('missing',input),fails('invalidResult'));
  value={...apple,effectsConfirmed:false};
  await assert.rejects(operation('not-confirmed',input),fails('invalidResult'));
  unknown=true;
  await assert.rejects(operation('unknown-count',input),fails('invalidResult'));
  value={...value,confirmedCount:0,reason:'foodEffectsChanged',message:eatingMessage('foodEffectsChanged')};
  const kept=await operation('single-sided',input);
  assert.deepEqual([kept.outcome,kept.data.inventoryConfirmed,kept.data.foodConfirmed,kept.data.effectsConfirmed,
    kept.data.consumedCount,kept.data.confirmedCount],['unknown',true,true,false,1,0]);
  for(const confirmedCount of [0,1]){
    const fields={...input,count:confirmedCount+1};
    value={...apple,consumedCount:confirmedCount,confirmedCount,inventoryConfirmed:false,foodConfirmed:false,
      effectsConfirmed:false,foodAfter:null,reason:'foodEffectsChanged',message:eatingMessage('foodEffectsChanged')};
    await assert.rejects(operation('assumed-zero-'+confirmedCount,fields),fails('invalidResult'));
    value={...value,consumedCount:null};
    assert.equal((await operation('unresolved-'+confirmedCount,fields)).data.consumedCount,null);
  }
});

test('只投影指定汤类已确认的归还数，后续消耗未知仍保留前份空碗',async t=>{
  const soup={...facts,item:'minecraft:mushroom_stew',foodAfter:17,bowlCount:1};
  let value=/** @type {any} */(soup),unknown=false;
  const f=fixture(t,{currentWindowGeneration:()=>0,prepareEat:()=>async()=>createActionResult(unknown?'unknown':'achieved',value)},20);
  async function operation(/** @type {string} */ key,/** @type {object} */ input){
    const accepted=await f.eat(key,input);
    await flush();
    return f.status(accepted.operation.ref);
  }
  const input={item:'mushroom_stew'};
  assert.equal((await operation('soup',input)).data.bowlCount,1);
  value={...soup,bowlCount:2};
  await assert.rejects(operation('wrong-count',input),fails('invalidResult'));
  value={...facts,bowlCount:1};
  await assert.rejects(operation('bread',{item:'bread'}),fails('invalidResult'));
  value=soup;
  await assert.rejects(operation('not-selected',{}),fails('invalidResult'));
  unknown=true;
  value={...soup,consumedCount:null,inventoryConfirmed:false,foodConfirmed:false,reason:'cancelled',message:eatingMessage('cancelled')};
  const interrupted=await operation('interrupted',{...input,count:2});
  assert.equal(interrupted.outcome,'unknown');assert.equal(interrupted.data.consumedCount,null);
  assert.equal(interrupted.data.bowlCount,1);assert.equal(interrupted.data.confirmedCount,1);
});

test('进食排队期间窗口曾打开又关闭仍拒绝使用，等待项可取消也可按原期限结束', async t => {
  let generation=0, calls=0;
  const f=fixture(t,{currentWindowGeneration:()=>generation,prepareEat:()=>async()=>{calls++;return createActionResult('achieved',facts);}});
  await f.application.call('wait_for',{intent:'duration',durationMs:30},request('hold')); await flush();
  const first = await f.eat('changed'), second = await f.eat('pending'), third = await f.eat('expired',{timeoutMs:20});
  await assert.rejects(f.application.call('control_operations',{intent:'interrupt',operationRef:second.operation.ref},request('wrong')),fails('operationNotRunning'));
  await f.application.call('control_operations',{intent:'cancel',operationRef:second.operation.ref},request('cancel'));
  generation+=2; f.clock.advanceTo(30); await flush();
  const changed = await f.status(first.operation.ref);
  assert.equal(changed.outcome,'unmet'); assert.equal(changed.data.reason,'windowChanged'); assert.equal(changed.data.sentToServer,false);
  assert.equal(changed.error.message,eatingMessage('windowChanged')); assert.equal(changed.data.consumedCount,0);
  assert.equal((await f.status(second.operation.ref)).state,'cancelled');
  assert.equal((await f.status(third.operation.ref)).error.code,'BUDGET_EXCEEDED'); assert.equal(calls,0);
});

test('停止使用物品只中断本角色正在使用的手，不能取消等待任务或中断非物品动作',async t=>{
  let active='';
  const f=fixture(t,{
    currentWindowGeneration:()=>1,
    canReleaseItem:(ref,hand)=>ref===active&&hand!=='main',
    prepareEat:()=>async context=>{
      active=context.operationRef;
      await new Promise(done=>context.signal.addEventListener('abort',done,{once:true}));
      return createActionResult('unknown',{...facts,hand:'off',inventoryConfirmed:false,foodConfirmed:false,foodAfter:null,
        confirmedCount:0,consumedCount:null,reason:'cancelled',message:eatingMessage('cancelled')});
    }
  });
  /** @param {object} [fields] */
  const release=async(fields={})=>/** @type {any} */(await f.application.call('control_operations',{intent:'release_item',...fields},request('release')));
  const idle=await release();
  assert.equal(idle.outcome,'not_applicable');assert.deepEqual(idle.data,{targetOperation:null,changed:false});
  for(const fields of [{hand:'both'},{operationRef:''},{timeoutMs:500},{permissions:['itemUse']}])await assert.rejects(release(fields),fails('invalidParameters'));
  const roles=/** @type {any} */(await f.application.call('get_game_context',{intent:'roles'},request('roles')));
  const wait=/** @type {any} */(await f.application.call('wait_for',{intent:'duration',durationMs:30},request('hold')));await flush();
  const accepted=await f.eat('eat-off',{hand:'off'}),operationRef=accepted.operation.ref;
  assert.equal((await release({operationRef:wait.operation.ref})).data.changed,false);
  assert.equal((await release({operationRef})).data.changed,false);
  assert.equal((await release()).data.changed,false);
  f.clock.advanceTo(30);await flush();
  assert.equal((await f.status(wait.operation.ref)).outcome,'achieved');
  await assert.rejects(release({operationRef,roleRef:roles.data.roles[1].roleRef}),fails('operationNotFound'));
  assert.equal((await release({operationRef,hand:'main'})).data.changed,false);
  assert.equal((await f.status(operationRef)).state,'running');
  const stop=await release({hand:'off'});
  assert.equal(stop.kind,'accepted');assert.equal(stop.data.changed,true);
  assert.equal(stop.data.targetOperation.ref,operationRef);await flush();
  assert.equal((await f.status(operationRef)).state,'interrupted');
  assert.equal((await release({operationRef})).data.changed,false);
});

test('中断进食保留已确认份数和单侧事实，未知消耗可查询且不重发', async t => {
  let calls=0;
  const f=fixture(t,{currentWindowGeneration:()=>4,prepareEat:()=>async context=>{
    calls++;
    await new Promise(resolve=>context.signal.addEventListener('abort',resolve,{once:true}));
    return createActionResult('unknown',{...facts,consumedCount:null,inventoryConfirmed:false,foodAfter:20,reason:'cancelled',message:eatingMessage('cancelled')});
  }});
  const accepted = await f.eat('running',{count:2}); await flush();
  const operationRef=accepted.operation.ref;
  await assert.rejects(f.application.call('control_operations',{intent:'cancel',operationRef},request('wrong')),fails('operationAlreadyRunning'));
  await f.application.call('control_operations',{intent:'interrupt',operationRef},request('stop')); await flush();
  const stopped = await f.status(operationRef);
  assert.equal(stopped.state,'interrupted'); assert.equal(stopped.outcome,'unknown');
  assert.equal(stopped.error.retry,'inspect_first'); assert.equal(stopped.data.consumedCount,null);
  assert.equal(stopped.data.confirmedCount,1); assert.equal(stopped.data.foodConfirmed,true); assert.equal(stopped.data.inventoryConfirmed,false);
  assert.deepEqual(await f.eat('running',{count:2}),accepted); assert.equal(calls,1);
});

for (const intent of ['interrupt','release_item']) {
  test(intent+' 接纳中断后先让原动作进入异步释放，回执不等候释放完成',async t=>{
    /** @type {()=>void} */let stopped=()=>{},complete=()=>{};
    const leaseEnded=new Promise(/** @param {(value?:void)=>void} resolve */resolve=>{stopped=resolve;});
    const releasePending=new Promise(/** @param {(value?:void)=>void} resolve */resolve=>{complete=resolve;});
    let started=0;
    const f=fixture(t,{currentWindowGeneration:()=>1,canReleaseItem:()=>true,prepareEat:()=>async context=>{
      f.game.bots[0].operations.register(context,async()=>{
        await leaseEnded;
        started++;
        await releasePending;
      });
      try{
        await new Promise(resolve=>context.signal.addEventListener('abort',resolve,{once:true}));
        return createActionResult('unknown',{...facts,consumedCount:null,confirmedCount:0,foodAfter:null,
          inventoryConfirmed:false,foodConfirmed:false,reason:'cancelled',message:eatingMessage('cancelled')});
      }finally{stopped();}
    }});
    const operationRef=(await f.eat('active')).operation.ref;
    await flush();
    try{
      const reply=await Promise.race([
        f.application.call('control_operations',{intent,operationRef},request('stop')).then(result=>({result,started})),
        flush().then(flush).then(()=>null)
      ]);
      assert.equal(reply?.result.kind,'accepted');
      assert.equal(reply?.started,1);
      assert.equal((await f.status(operationRef)).state,'interrupting');
    }finally{complete();}
    await flush();
    assert.equal((await f.status(operationRef)).outcome,'unknown');
    assert.equal(started,1);
  });
}

test('查询进食终态拒绝其他动作的合法结果和内部字段', async t => {
  const f = fixture(t,{currentWindowGeneration:()=>2,prepareEat:input=>async()=>{
    return createActionResult('achieved',input.count===1?{waitedMs:20}:{...facts,internalRef:'private'});
  }});
  for (const count of [1,2]) {
    const accepted = await f.eat('wrong-'+count,{count}); await flush();
    await assert.rejects(f.status(accepted.operation.ref),fails('invalidResult'));
  }
});

test('进食仅首次受理时绑定明确来源，排队期间物品被替换时沿用原绑定',async t=>{
  let item='minecraft:bread',prepared=0,used=0;
  const f=fixture(t,{currentWindowGeneration:()=>1,prepareEat(input){
    assert.equal(input.from,36);
    const expected=item;
    prepared++;
    return async()=>{
      if(expected!==item)return createActionResult('unmet',{...facts,item:null,hand:null,foodAfter:null,
        inventoryConfirmed:false,foodConfirmed:false,sentToServer:false,confirmedCount:0,consumedCount:0,
        reason:'inventoryChanged',message:eatingMessage('inventoryChanged')});
      used++;
      return createActionResult('achieved',facts);
    };
  }});
  await f.application.call('wait_for',{intent:'duration',durationMs:30},request('hold'));await flush();
  const accepted=await f.eat('bind',{from:36});
  assert.equal(prepared,1);
  item='minecraft:apple';
  assert.deepEqual(await f.eat('bind',{from:36}),accepted);
  f.clock.advanceTo(30);await flush();
  const result=await f.status(accepted.operation.ref);
  assert.equal(prepared,1);assert.equal(used,0);
  assert.equal(result.data.reason,'inventoryChanged');assert.equal(result.data.sentToServer,false);
});

test('进食按原请求核验真实达标条件，零消耗只适用于已满足的饥饿目标',async t=>{
  let returned=/** @type {Record<string,unknown>} */({...facts});
  const none={...facts,confirmedCount:0,consumedCount:0,foodBefore:16,foodAfter:16,
    inventoryConfirmed:false,foodConfirmed:false,sentToServer:false};
  const cases=[
    [{count:2},{...facts,confirmedCount:2}], [{count:2},facts],
    [{count:1},{...facts,confirmedCount:2,consumedCount:2}], [{count:1},none],
    [{item:'apple'},facts], [{hand:'off'},facts], [{targetFood:17},facts],
    [{targetFood:16},{...facts,reason:'foodFull'}], [{targetFood:16},{...none,consumedCount:null}],
    [{},{...facts,foodConfirmed:false}], [{},{...facts,inventoryConfirmed:false}]
  ];
  const f=fixture(t,{currentWindowGeneration:()=>1,prepareEat:()=>async()=>createActionResult('achieved',returned)},cases.length+1);
  for(const [index,[goal,bad]] of cases.entries()){
    returned=bad;
    const accepted=await f.eat('bad-'+index,goal);await flush();
    await assert.rejects(f.status(accepted.operation.ref),fails('invalidResult'),String(index));
  }
  returned=none;
  const ok=await f.eat('met',{targetFood:16});await flush();
  assert.deepEqual((await f.status(ok.operation.ref)).data,none);
  const page=/** @type {any} */(await f.application.call('inspect_operations',{intent:'list',limit:20},request('page')));
  assert.equal(page.data.operations.length,cases.length+1);
  for(const operation of page.data.operations){
    if(operation.ref===ok.operation.ref)assert.equal(operation.state,'completed');
    else assert.equal(operation.error.code,'INVALID_RESULT');
  }
});
