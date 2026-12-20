import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as turn } from 'node:timers/promises';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { getPlayerToolSpecs, validatePlayerParameters } from '../src/application/playerTools.js';
import { validatePlayerResult } from '../src/application/playerResults.js';
import { initialMelee, matchesMelee, meleeGoal, meleeRequest, meleeResult, meleeWeapons } from '../src/contracts/combat.js';
import { FakeClock } from './helpers/fakeClock.js';
import { playerApplicationFixture } from './helpers/playerApplication.js';

/** @typedef {import('../src/contracts/combat.js').MeleeRequest} Request */
/** @typedef {import('../src/contracts/combat.js').MeleeData} Data */
/** @typedef {NonNullable<import('../src/contracts/player-application.js').OwnedPlayerBot['meleeActions']>} Actions */
/** @typedef {import('../src/contracts/kernel.js').ActionContext} Context */

test('单次近战和持续战斗在两种目录帧与实际入口使用相同的实体、武器与停止条件',()=>{
  for(const maxBytes of [15744,65536]){
    const spec=getPlayerToolSpecs({maxBytes}).find(t=>t.name==='combat');assert.ok(spec);
    const accepts=new Ajv2020({strict:true}).compile(spec.inputSchema);
    /** @param {object} input */
    function reject(input){
      assert.equal(accepts(input),false,JSON.stringify(input));
      assert.throws(()=>validatePlayerParameters(input,'combat'),{code:'invalidParameters'});
    }
    for(const intent of ['attack','fight']){
      const entityRef='实'.repeat(64);
      for(const fields of [{entityRef},{nearest:'zombie',radius:16,hand:'main',from:45},
        {nearest:'wither_skeleton',weapon:'empty_hand',currentHand:true,fixedPosition:true,timeoutMs:120000},
        ...meleeWeapons.map(weapon=>({entityRef,weapon,from:9})),
        ...(intent==='fight'?[{entityRef,count:1},{entityRef,count:64},{entityRef,targetDamage:2048}]:[])]){
        const args={intent,...fields};
        assert.ok(accepts(args),JSON.stringify(accepts.errors));assert.ok(Object.isFrozen(validatePlayerParameters(args,'combat')));
      }
      for(const fields of [{},{entityRef,nearest:'cow'},{entityRef:entityRef+'x'},{entityRef:''},
        {nearest:'player'},{nearest:'minecraft:sheep'},{entityRef,hand:'off'},{entityRef,from:8},{entityRef,from:46},
        {entityRef,weapon:'bow'},{entityRef,weapon:'empty_hand',from:36},{entityRef,currentHand:true,from:36},
        {entityRef,radius:0},{entityRef,radius:17},{entityRef,targetDamage:0},{entityRef,targetDamage:2049},
        {entityRef,count:0},{entityRef,count:65},{entityRef,count:1.5},{entityRef,count:1,targetDamage:2},
        {entityRef,hand:'main',allowSweep:true},...(intent==='attack'?[{entityRef,count:1},{entityRef,targetDamage:1}]:[])])
        reject({intent,...fields});
    }
  }
});

/** @param {Request} input @returns {Data} */
function hit(input){
  return {...initialMelee(input),entityRef:input.entityRef??'target',weapon:input.weapon??'empty_hand',
    attackCount:1,hitCount:1,sentToServer:true,damage:1,dead:false,defeated:false,durabilityUsed:input.weapon==='minecraft:iron_sword'?1:0};
}

/** @param {import('node:test').TestContext} t @param {(input:Request,context:Context)=>Promise<import('../src/contracts/action-result.js').ActionResult>} [execute] */
function fixture(t,execute=async input=>meleeResult(hit(input),null)){
  const clock=new FakeClock(),app=playerApplicationFixture({clock,maxRetained:32});
  t.after(app.close);
  let generation=1,serial=0;
  /** @type {Request[]} */const prepared=[];
  /** @type {string[]} */const runs=[];
  const resolveVisible=()=>({entityRef:'target',id:8,incarnation:2,species:'minecraft:cow'});
  const list=()=>assert.fail('测试端口不发起观测');
  /** @type {Actions} */const meleeActions={prepare(input){
    prepared.push(input);
    return async(context,observations)=>{
      assert.equal(observations.resolve,resolveVisible);assert.equal(observations.list,list);
      runs.push(context.authorizationScope.botRef);
      return execute(input,context);
    };
  }};
  Object.assign(app.bots[0],{meleeActions,openEntityObservation:()=>({list,resolveVisible,dispose(){}}),
    itemActions:{currentWindowGeneration:()=>generation},inventoryActions:{currentWindowRef:()=>null}});
  /** @param {string} name @param {object} args @param {string} [key] */
  const call=async(name,args,key='call-'+(++serial))=>/** @type {any} */(await app.application.call(name,args,
    {requestKey:key,signal:new AbortController().signal}));
  /** @param {string} operationRef @param {object} [fields] */
  const status=async(operationRef,fields={})=>(await call('inspect_operations',{intent:'status',operationRef,...fields})).data.operation;
  return {call,status,clock,prepared,runs,replace:()=>{generation++;}};
}

test('接纳时绑定角色、窗口和精确来源，重放别名不重复攻击，换目标或武器不能复用请求',async t=>{
  const f=fixture(t),[a,b]=(await f.call('get_game_context',{intent:'roles'})).data.roles;
  const args={intent:'attack',entityRef:'target',weapon:'iron_sword',hand:'main',from:38,fixedPosition:true,roleRef:a.roleRef};
  await assert.rejects(f.call('combat',{...args,roleRef:b.roleRef}),{code:'actionUnavailable'});
  const first=await f.call('combat',args,'once');
  assert.equal(first.kind,'accepted');
  assert.deepEqual(await f.call('combat',{...args,weapon:'minecraft:iron_sword'},'once'),first);
  await turn();
  const op=await f.status(first.operation.ref);
  assert.equal(op.outcome,'achieved',JSON.stringify(op));
  assert.equal(op.data.weapon,'minecraft:iron_sword');
  assert.deepEqual(f.runs,['A']);assert.equal(f.prepared.length,1);assert.ok(Object.isFrozen(f.prepared[0]));
  await assert.rejects(f.status(first.operation.ref,{roleRef:b.roleRef}),{code:'operationNotFound'});
  for(const fields of [{entityRef:'other'},{from:41},{weapon:'iron_axe'},{intent:'fight'}])
    await assert.rejects(f.call('combat',{...args,...fields},'once'),{code:'requestConflict'});
  await f.call('wait_for',{intent:'duration',durationMs:40});await turn();
  const later=await f.call('combat',{...args,intent:'fight',count:1});
  assert.equal((await f.status(later.operation.ref)).state,'queued');
  f.replace();f.clock.advanceTo(40);await turn();
  const result=await f.status(later.operation.ref);
  assert.deepEqual([result.outcome,result.data.reason,result.data.sentToServer],['unmet','windowChanged',false]);
  assert.deepEqual(f.runs,['A']);
});

test('持续战斗可按原角色和操作停止，排队的攻击与其他角色均不能受影响',async t=>{
  const f=fixture(t,async(input,context)=>{
    if(input.intent==='attack')return meleeResult(hit(input),null);
    await new Promise(resolve=>context.signal.addEventListener('abort',resolve,{once:true}));
    return meleeResult(hit(input),'stopped');
  });
  const [,other]=(await f.call('get_game_context',{intent:'roles'})).data.roles;
  const args={intent:'fight',nearest:'cow',radius:4};
  const accepted=await f.call('combat',args,'persistent');
  const operationRef=accepted.operation.ref;
  await turn();
  assert.equal((await f.status(operationRef)).state,'running');
  assert.deepEqual(await f.call('combat',args,'persistent'),accepted);
  const queued=await f.call('combat',{...args,intent:'attack'});
  const stop={intent:'stop_behavior',operationRef};
  await assert.rejects(f.call('control_operations',{...stop,roleRef:other.roleRef}),{code:'operationNotFound'});
  assert.equal((await f.call('control_operations',{...stop,operationRef:queued.operation.ref})).data.changed,false);
  assert.equal((await f.call('control_operations',stop)).data.changed,true);
  await turn();
  const op=await f.status(operationRef);
  assert.deepEqual([op.state,op.outcome,op.data.hitCount,op.data.damage],['interrupted','partial',1,1]);
  assert.equal((await f.status(queued.operation.ref)).outcome,'achieved');
  assert.deepEqual(f.runs,['A','A']);
});

test('写出、命中、生命损失与死亡归因独立，未确认攻击不满足次数或击败条件',()=>{
  const request=meleeRequest({intent:'attack',entityRef:'a',weapon:'iron_sword'});
  const data=hit(request);
  const result={kind:'result',operation:{ref:'op',state:'completed'},outcome:'achieved',data};
  assert.doesNotThrow(()=>validatePlayerResult('combat',result,'attack'));
  for(const changed of [{attackCount:0},{hitCount:0},{durabilityUsed:0},{durabilityUsed:2},{durabilityUsed:null},
    {dead:null},{dead:false,defeated:true},{dead:true,defeated:false},{sentToServer:null},{damage:-1},{weapon:'minecraft:stick'},
    {handStatus:'unknown'},{sourceId:5},{attackCount:2,hitCount:2,durabilityUsed:2}]){
    const forged={...data,...changed};
    assert.throws(()=>validatePlayerResult('combat',{...result,data:forged},'attack'),JSON.stringify(forged));
  }
  const fight=meleeRequest({intent:'fight',nearest:'cow'}),goal={...fight,targetDamage:2};
  const absorbed={...data,damage:null,dead:null,defeated:null};
  assert.ok(matchesMelee(absorbed,'achieved',request));
  assert.equal(matchesMelee(absorbed,'achieved',goal),false);
  assert.equal(matchesMelee(absorbed,'achieved',fight),false);
  assert.equal(matchesMelee({...absorbed,defeated:false},'achieved',request),false);
  assert.equal(meleeGoal(fight,data),false);
  assert.equal(meleeGoal(fight,{...data,dead:true,defeated:true}),true);
  assert.equal(meleeGoal(goal,data),false);
  assert.equal(meleeGoal(goal,{...data,damage:2}),true);
  assert.equal(meleeGoal(goal,{...data,damage:null,dead:true,defeated:true}),false);
  assert.equal(matchesMelee({...data,weapon:'minecraft:iron_axe'},'achieved',request),false);
  assert.equal(matchesMelee({...data,entityRef:'b'},'achieved',request),false);
  const walked={arrived:false,position:null,sentToServer:false,message:null};
  assert.equal(matchesMelee({...data,approach:walked},'achieved',request),false);
  const unarmed=hit(fight);
  assert.equal(matchesMelee(unarmed,'achieved',{...fight,from:9,count:1}),false);
  assert.equal(matchesMelee(unarmed,'achieved',{...fight,count:1}),true);
  const unknown=meleeResult({...unarmed,attackCount:2,hitCount:1,damage:null,dead:null,defeated:null},'unconfirmed');
  const pending=/** @type {Data} */(unknown.data);
  assert.ok(matchesMelee(pending,'unknown',fight));
  assert.equal(matchesMelee({...pending,hitCount:0},'unknown',fight),false);
  assert.equal(matchesMelee({...pending,damage:1},'unknown',fight),false);
  for(const durabilityUsed of [null,1]){
    const unseen=meleeResult({...data,hitCount:0,damage:null,dead:null,defeated:null,durabilityUsed},'unconfirmed');
    assert.equal(unseen.outcome,'unknown');
    const facts=/** @type {Data} */(unseen.data);
    assert.ok(matchesMelee(facts,unseen.outcome,request));
    assert.equal(matchesMelee({...facts,damage:0},unseen.outcome,request),false);
    assert.equal(matchesMelee({...facts,defeated:true},unseen.outcome,request),false);
  }
});

test('未知或越权的近战事实不能在状态、列表与控制入口伪报为成功',async t=>{
  const f=fixture(t,async input=>meleeResult({...hit(input),entityRef:'other'},null));
  const {operation}=await f.call('combat',{intent:'attack',entityRef:'target'});
  await turn();
  await assert.rejects(f.status(operation.ref),{code:'invalidResult'});
  const list=await f.call('inspect_operations',{intent:'list',includeFinished:true});
  const summary=list.data.operations.find((/** @type {any} */ r)=>r.ref===operation.ref);
  assert.equal(summary.outcome,'unknown');assert.equal(summary.state,'failed');
  assert.ok(!JSON.stringify(summary).includes('other'));
  await assert.rejects(f.call('control_operations',{intent:'interrupt',operationRef:operation.ref}),{code:'invalidResult'});
});
