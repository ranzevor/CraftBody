import test from 'node:test';
import assert from 'node:assert/strict';
import { createPatrolControl } from '../src/bootstrap/patrolControl.js';
import { createActionResult, settleActionResult } from '../src/contracts/action-result.js';
import { patrolTarget } from '../src/contracts/patrol.js';
import { FakeClock } from './helpers/fakeClock.js';

/** @typedef {Parameters<typeof createPatrolControl>[0]} Ports */
/** @typedef {import('../src/contracts/kernel.js').ActionContext} Context */
/** @typedef {import('../src/contracts/walking.js').Point} Point */
const home={x:0.5,y:17,z:-0.5};
const nw={x:-0.5,y:17,z:-1.5},ne={x:1.5,y:17,z:-1.5},se={x:1.5,y:17,z:0.5},sw={x:-0.5,y:17,z:0.5};
const once={radius:2,laps:1};

function fixture(initial=home){
  const clock=new FakeClock(),abort=new AbortController();
  const context=/** @type {Context} */(/** @type {unknown} */({sessionRef:'patrol',epoch:1,dimensionEpoch:1,
    executionGeneration:1,clock,deadlineMonoMs:1200,signal:abort.signal}));
  const state={scope:{},dimension:'minecraft:overworld',correction:{},feet:initial,written:initial,revision:1,
    stamp:0,onGround:true,speed:0,safe:true,valid:true,sent:true,arrived:true,uncertain:false,dead:false,
    outcome:'achieved',hook:/** @type {(step:number)=>void} */(()=>{}),onCheck:()=>{}};
  /** @type {Parameters<Ports['reach']>[]} */const calls=[];
  /** @type {Point[]} */const checked=[];
  /** @type {Ports['reach']} */
  const reach=async(target,owner,stance)=>{
    calls.push([target,owner,stance]);
    if(!stance?.current())return createActionResult('unmet',{sentToServer:false,position:null,arrived:false,message:null});
    clock.advanceTo(clock.time+50);
    if(state.outcome==='throw')throw new Error('写入失败');
    if(state.outcome==='unknown')return createActionResult('unknown',{sentToServer:true,position:null,arrived:false,message:null});
    if(state.outcome==='blocked')return createActionResult('unmet',{sentToServer:false,position:null,arrived:false,message:'地面不可通行。'});
    state.feet=target;state.written=target;state.revision++;state.stamp=clock.time;
    state.hook(calls.length);
    return createActionResult('achieved',{sentToServer:state.sent,position:target,arrived:state.arrived,message:null});
  };
  const control=createPatrolControl(/** @type {Ports} */(/** @type {unknown} */({
    validate:()=>({valid:state.valid}),getSession:()=>({state:'ready',dimensionRef:state.dimension,isolated:false}),
    motion:()=>({lastSent:{...state.written,onGround:state.onGround},pending:false,uncertain:state.uncertain}),
    player:()=>({scope:state.scope,coverage:{player:true},deathObserved:state.dead,position:{replyCompleted:true,
      position:state.feet,lastCorrection:state.correction,revision:state.revision,source:'physics',
      sampledMonoMs:state.stamp,velocity:{x:state.speed,y:0,z:0}}}),
    planner:{arrived:(/** @type {Point} */ target)=>{checked.push(target);state.onCheck();return state.safe;}},reach
  })));
  const run=(/** @type {Record<string,unknown>} */ args)=>control.patrol(patrolTarget(args),context);
  return {run,state,calls,checked,clock,abort,context};
}

test('巡逻默认沿同一次脚位取中心，进场后顺时针闭合两圈，共用父动作与球形边界',async()=>{
  assert.deepEqual(patrolTarget({}),{radius:10,route:'clockwise'});
  const f=fixture(),result=await f.run({...once,laps:2});
  assert.equal(result.outcome,'achieved');
  assert.deepEqual(f.checked,[nw,ne,se,sw,nw,ne,se,sw,nw]);
  assert.deepEqual(f.calls.map(([target])=>target),f.checked);
  for(const [target,owner,stance] of f.calls){
    assert.equal(owner,f.context);assert.ok(stance?.accept(target));
    assert.equal(stance?.accept({...target,y:18}),false);
    assert.ok(stance?.within?.({...home,x:2.5}));
    assert.equal(stance?.within?.({...home,x:2.5,z:0}),false);
    assert.equal(stance?.within?.({...home,y:19.5}),false);
  }
  assert.deepEqual(result.data,{arrived:true,sentToServer:true,position:nw,message:'已巡逻 2 圈。'});
});

test('西北角原地站稳只完成进场，逆时针须按四条边实际回到起点',async()=>{
  const args={...once,centerX:home.x,centerZ:home.z,route:'counterclockwise'};
  const f=fixture(nw),result=await f.run(args);
  assert.equal(result.outcome,'achieved');
  assert.deepEqual(f.checked,[nw,sw,se,ne,nw]);
  assert.deepEqual(f.calls.map(([target])=>target),[sw,se,ne,nw]);
  const blocked=fixture(nw);blocked.state.safe=false;
  assert.equal((await blocked.run(args)).outcome,'unmet');assert.equal(blocked.calls.length,0);
});

test('单独指定的零坐标、半格高度与半径原样生效，越界时不移动',async()=>{
  const f=fixture({x:2,y:17,z:0});
  assert.equal((await f.run({...once,centerX:0})).outcome,'achieved');
  assert.deepEqual(f.checked[0],{x:-0.5,y:17,z:-0.5});
  const raised=fixture();
  assert.equal((await raised.run({...once,centerY:17.5})).outcome,'achieved');
  assert.deepEqual(raised.checked[0],{...nw,y:17.5});
  for(const override of [{centerX:-2},{centerY:14.5},{centerZ:2}]){
    const far=fixture();
    assert.equal((await far.run({...once,...override})).outcome,'unmet');
    assert.equal(far.calls.length,0);
  }
});

test('未指定圈数时一圈后仍继续，定向停止和父期限均保留已核实的路段',async()=>{
  for(const event of ['stop','timeout']){
    const f=fixture();
    f.state.hook=n=>{if(n===7){if(event==='stop')f.abort.abort();else f.clock.advanceTo(1200);}};
    const result=await f.run({radius:2});
    assert.equal(result.outcome,'partial');assert.equal(f.calls.length,7);
    assert.match(/** @type {any} */(result.data).message,/1 圈.*1\/4 段/);
    assert.equal(/** @type {any} */(result.data).arrived,false);
    assert.equal(f.clock.pendingCount,0);
  }
});

test('脚位、回执、落地或路面缺一时，末段不计为闭合',async()=>{
  for(const event of ['feet','written','ground','speed','stale','order','revision','safe','sent','arrived','deadline','moved']){
    const f=fixture(),s=f.state;
    s.hook=n=>{
      if(n!==5)return;
      if(event==='feet')s.feet=sw;
      if(event==='written')s.written=sw;
      if(event==='ground')s.onGround=false;
      if(event==='speed')s.speed=0.1;
      if(event==='stale')s.stamp=100;
      if(event==='order')s.stamp=199;
      if(event==='revision')s.revision--;
      if(event==='safe')s.safe=false;
      if(event==='sent')s.sent=false;
      if(event==='arrived')s.arrived=false;
      if(event==='deadline')s.onCheck=()=>{f.clock.advanceTo(1200);};
      if(event==='moved')s.onCheck=()=>{s.feet=sw;};
    };
    const result=await f.run(once);
    assert.equal(result.outcome,'partial',event);assert.equal(f.calls.length,5);
    assert.match(/** @type {any} */(result.data).message,/0 圈.*3\/4 段/,event);
  }
});

test('旧角色、死亡、位置校正、超界和失效上下文都阻止下一段',async()=>{
  for(const event of ['scope','dimension','correction','outside','invalid','death']){
    const f=fixture(),s=f.state;
    s.hook=n=>{
      if(n!==2)return;
      if(event==='scope')s.scope={};
      if(event==='dimension')s.dimension='minecraft:the_nether';
      if(event==='correction')s.correction={};
      if(event==='outside')s.feet={...home,z:2};
      if(event==='invalid')s.valid=false;
      if(event==='death')s.dead=true;
    };
    assert.equal((await f.run(once)).outcome,'partial',event);assert.equal(f.calls.length,2);
  }
});

test('写入未知或异常不重走，已确认不可通行和收尾未确认分别返回',async()=>{
  for(const event of ['unknown','throw','blocked','uncertain']){
    const f=fixture();f.state.outcome=event;
    if(event==='uncertain')f.state.hook=()=>{f.state.uncertain=true;};
    const result=await f.run(once);
    assert.equal(result.outcome,event==='blocked'?'unmet':'unknown');assert.equal(f.calls.length,1);
    assert.equal(/** @type {any} */(result.data).sentToServer,event==='unknown'||event==='uncertain');
  }
  const f=fixture(),result=await f.run(once);
  const final=settleActionResult(result,{status:'timeout',releasedResources:[],confirmedChanges:null,unknownEffects:null,issues:[]});
  assert.equal(final.outcome,'unknown');assert.equal(/** @type {any} */(final.data).arrived,false);
  assert.equal(f.calls.length,5);
});
