import test from 'node:test';
import assert from 'node:assert/strict';
import { createFleeControl } from '../src/bootstrap/fleeControl.js';
import { createActionResult, settleActionResult } from '../src/contracts/action-result.js';
import { fleeTarget, validFlee } from '../src/contracts/flee.js';
import { findWalkingPath } from '../src/world/walkingPath.js';
import { FakeClock } from './helpers/fakeClock.js';

/** @typedef {Parameters<typeof createFleeControl>[0]} Ports */
/** @typedef {import('../src/contracts/flee.js').FleeObservations} Observations */
/** @typedef {import('../src/contracts/kernel.js').ActionContext} Context */
/** @typedef {import('../src/contracts/walking.js').Point} Point */
const dimension='minecraft:overworld',species='minecraft:cow';
const exact={entityRefs:['a','b']},group={species:'cow',distance:5};
/** @param {number} x @param {number} z */
const point=(x,z)=>({x,y:64,z});

/** @param {string} [event] */
function fixture(event=''){
  const clock=new FakeClock(),abort=new AbortController();
  clock.waitUntil=async deadline=>{clock.advanceTo(deadline);};
  const context=/** @type {Context} */(/** @type {unknown} */({clock,deadlineMonoMs:1000,signal:abort.signal}));
  const entities=new Map([['a',point(-1.5,0.5)],['b',point(2.5,0.5)]]);
  const state={feet:point(0.5,0.5),scope:{},reads:0,walks:0,pages:0,switched:false,
    landings:/** @type {Point[]} */([]),standing:true,owners:new Set()};
  /** @param {string} entityRef */
  function entity(entityRef){
    return {entityRef,species,category:'mob',item:null,name:null,position:entities.get(entityRef)};
  }
  const observations=/** @type {Observations} */(/** @type {unknown} */({
    list(/** @type {import('../src/contracts/entity-observation.js').EntitiesRequest} */ request){
      state.pages++;
      const keys=[...entities].filter(([,p])=>Math.hypot(p.x-state.feet.x,p.z-state.feet.z)<=request.radius).map(([ref])=>ref);
      if(event.startsWith('prefix')&&request.cursor===undefined)return {
        dimension,status:'inconclusive',entities:[],nextCursor:'0',
        coverage:{complete:false,truncated:true,reasons:event==='prefix'?['truncated']:['not_loaded','truncated']}};
      const index=Number(request.cursor??0),next=index+1<keys.length;
      return {dimension,status:keys.length?'found':'not_found',entities:keys.length?[entity(keys[index])]:[],nextCursor:next?String(index+1):null,
        coverage:{complete:!next&&event!=='incomplete',truncated:next,reasons:next?['truncated']:[]}};
    },
    read(/** @type {string} */ ref){
      state.reads++;
      return entities.has(ref)?{dimension,status:'observed',entity:entity(ref)}:
        {dimension,status:'not_visible',entity:null};
    }
  }));
  /** @type {Ports['reach']} */
  const reach=async(target,owner,stance)=>{
    state.owners.add(owner);state.walks++;
    const plan=findWalkingPath({start:state.feet,costPerBlock:1,stance,check() {},
      step:(from,x,z)=>z<0&&event!=='ring'||event==='blocked'?'unsafe_ground':
        {point:point(x,z),cost:Math.hypot(x-from.x,z-from.z)}},target);
    const end=plan.route?.at(-1);
    if(!end)return createActionResult('unmet',{position:null,sentToServer:false,arrived:false,message:'没有路线。'});
    if(event==='new'&&state.walks===1)entities.set('c',end);
    if(event==='moving')entities.set('a',point(state.walks%2?-3.5:-1.5,0.5));
    if(!stance?.current()){
      state.switched=true;
      return createActionResult('unmet',{position:null,sentToServer:false,arrived:false,message:'已变化。'});
    }
    if(event==='throw')throw new Error('移动中断。');
    if(event==='unknown')return createActionResult('unknown',{position:null,arrived:false,sentToServer:true,message:null});
    if(event==='lost'){entities.delete('a');entities.set('replacement',point(-1.5,0.5));}
    if(event==='outside')entities.set('a',point(-12.5,0.5));
    if(event==='cancel')abort.abort();
    if(event==='scope')state.scope={};
    state.landings.push(end);state.feet=end;
    return createActionResult('achieved',{position:end,arrived:true,sentToServer:true,message:null});
  };
  const control=createFleeControl(/** @type {Ports} */(/** @type {unknown} */({
    player:()=>({scope:state.scope,coverage:{player:true},position:{source:'physics',position:state.feet,replyCompleted:true,
      velocity:{x:0,y:0,z:0},sampledMonoMs:event==='stale'?-150:clock.time}}),
    getSession:()=>({state:'ready',dimensionRef:dimension,isolated:false}),
    validate:()=>({valid:true}),planner:{arrived(){
      if(event==='late')clock.advanceTo(clock.time+150);
      return state.standing;
    }},reach,
    motion:()=>({lastSent:{...state.feet,x:event==='split'?2.5:state.feet.x,onGround:true},pending:false,uncertain:false})
  })));
  const run=(/** @type {Record<string,any>} */ args)=>control.flee(fleeTarget(args),context,observations);
  return {state,entities,run,context,clock};
}

test('逃离只选择一组引用或一种可见实体，距离受选取半径约束',()=>{
  assert.deepEqual(fleeTarget(exact),{...exact,distance:16,range:32});
  assert.deepEqual(fleeTarget(group),{species,distance:5,range:32});
  assert.ok(validFlee({species,distance:32}));
  assert.ok(validFlee({entityRefs:['牛'.repeat(64)],range:2,distance:1.5}));
  for(const input of [{},{entityRefs:[]},{entityRefs:['a','a']},{entityRefs:['']},{entityRefs:[0]},
    {entityRefs:['牛'.repeat(65)]},{entityRefs:Array.from({length:17},(_,i)=>String(i))},
    {...exact,species},{species:'other:cow'},{...exact,range:15},{...group,range:5.1},
    {...group,distance:0},{...group,distance:Infinity},{...group,distance:NaN}]){
    assert.equal(validFlee(input),false);
  }
});

test('两侧都有目标时按可达地面横向离开，所有路段共用父期限，最终逐一复核距离',async()=>{
  const {run,state,entities,context}=fixture(),result=await run(exact);
  assert.equal(result.outcome,'achieved');
  assert.deepEqual([...state.owners],[context]);assert.equal(state.pages,0);
  assert.ok(state.landings.length>1);assert.ok(state.landings[0].z>0.5);
  for(const p of entities.values())assert.ok(Math.hypot(state.feet.x-p.x,state.feet.z-p.z)>=16);
  const data=/** @type {any} */(result.data);
  assert.equal(data.arrived,true);assert.equal(data.sentToServer,true);assert.deepEqual(data.position,state.feet);
});

test('被四面目标围住时先穿过间隙，不因最近距离暂时缩短而折返',async()=>{
  const {run,state,entities}=fixture('ring');
  entities.set('a',point(-4.5,0.5));entities.set('b',point(5.5,0.5));
  entities.set('c',point(0.5,-4.5));entities.set('d',point(0.5,5.5));
  const result=await run({entityRefs:[...entities.keys()]});
  assert.equal(result.outcome,'achieved');
  const first=state.landings[0];
  assert.ok(Math.abs(first.x-0.5)>1&&Math.abs(first.z-0.5)>1);
  for(const p of entities.values())assert.ok(Math.hypot(state.feet.x-p.x,state.feet.z-p.z)>=16);
});

test('已达距离时仍须站稳，未确认收尾不能保留成功',async()=>{
  const {run,state}=fixture(),args={...exact,distance:2};
  state.standing=false;assert.equal((await run(args)).outcome,'unmet');
  state.standing=true;
  const done=await run(args);
  assert.equal(done.outcome,'achieved');assert.equal(state.walks,0);
  assert.equal(/** @type {any} */(done.data).sentToServer,false);
  const settled=settleActionResult(done,{status:'timeout',releasedResources:[],unknownEffects:null,confirmedChanges:null,issues:[]});
  assert.equal(settled.outcome,'unknown');assert.equal(/** @type {any} */(settled.data).arrived,false);
});

test('逃离按种类选取可继续纯截断的空页，真实缺口不能被后页覆盖',async()=>{
  for(const event of ['prefix','prefix-missing']){
    const {run,state}=fixture(event);
    const op=await run(group);
    assert.equal(op.outcome,event==='prefix'?'achieved':'unmet',event);
    assert.equal(state.pages>1,event==='prefix');
    assert.equal(state.walks>0,event==='prefix');
  }
});

test('分页发现新成员时放弃旧落点，原成员消失时不能用同类替代',async()=>{
  const added=fixture('new'),result=await added.run(group);
  assert.equal(result.outcome,'achieved');assert.ok(added.state.switched);
  assert.ok(added.state.pages>3);
  for(const p of added.entities.values())assert.ok(Math.hypot(added.state.feet.x-p.x,added.state.feet.z-p.z)>=5);
  for(const args of [exact,group]){
    const {run,state}=fixture('lost'),lost=await run(args);
    assert.equal(lost.outcome,'partial');assert.equal(state.walks,1);
    assert.equal(/** @type {any} */(lost.data).arrived,false);
  }
});

test('离开选取范围后继续按原引用测距，不能凭空页判定达成',async()=>{
  const {run,state,entities}=fixture('outside');
  const result=await run({...group,range:5});
  assert.equal(result.outcome,'achieved');assert.ok(state.reads>0);
  for(const p of entities.values())assert.ok(Math.hypot(state.feet.x-p.x,state.feet.z-p.z)>=5);
});

test('已发送位置与物理位置不一致，或查验站位耗尽了采样时效，均不能原地达成',async()=>{
  for(const event of ['split','late']){
    const {run,state}=fixture(event);
    const result=await run({...exact,distance:2});
    assert.equal(result.outcome,'unmet',event);assert.equal(state.walks,0);
  }
});

test('范围、可见性、位置时效和地形不足时不移动，取消和角色切换后不再发起步行',async()=>{
  for(const event of ['incomplete','stale','blocked','far','cancel','scope']){
    const {run,state,entities}=fixture(event);
    if(event==='far')entities.set('b',point(33,0.5));
    const result=await run(event==='incomplete'?group:exact);
    const moved=event==='cancel'||event==='scope';
    assert.equal(result.outcome,moved?'partial':'unmet',event);
    assert.equal(state.landings.length,moved?1:0,event);
    assert.equal(/** @type {any} */(result.data).sentToServer,moved,event);
  }
});

test('未知写入和抛错均不重发，目标持续变化也不延长父期限',async()=>{
  for(const event of ['unknown','throw']){
    const {run,state}=fixture(event);
    assert.equal((await run(exact)).outcome,'unknown');assert.equal(state.walks,1);
  }
  const {run,state,clock,context}=fixture('moving');
  assert.equal((await run(exact)).outcome,'unmet');
  assert.ok(state.switched);assert.equal(clock.time,context.deadlineMonoMs);assert.equal(state.landings.length,0);
});
