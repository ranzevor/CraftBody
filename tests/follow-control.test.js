import test from 'node:test';
import assert from 'node:assert/strict';
import { createFollowControl } from '../src/bootstrap/followControl.js';
import { createActionResult } from '../src/contracts/action-result.js';
import { FakeClock } from './helpers/fakeClock.js';

/** @typedef {Parameters<typeof createFollowControl>[0]} Ports */
/** @typedef {import('../src/contracts/follow.js').FollowObservations} Observations */
/** @typedef {import('../src/contracts/kernel.js').ActionContext} Context */
const dimension='minecraft:overworld',reference='cow-A';
const exact=Object.freeze({entityRef:reference,distance:3,range:16});
const nearest=Object.freeze({nearest:'minecraft:cow',distance:3,range:16});

function fixture(){
  const clock=new FakeClock(),abort=new AbortController();
  const context=/** @type {Context} */(/** @type {unknown} */({sessionRef:'follow',epoch:1,dimensionEpoch:1,
    executionGeneration:1,clock,deadlineMonoMs:1200,signal:abort.signal}));
  const state={point:{x:2,y:17,z:0},feet:{x:0,y:17,z:0},scope:{},visible:true,standing:true,
    last:/** @type {number|null} */(null),ref:reference,queries:0,reads:0,actor:'minecraft:cow',unknown:false,
    delay:0,routeChanged:false,approach:0,failure:false,walks:0,wrongDimension:false};
  const entity=()=>({entityRef:state.ref,species:state.actor,category:'mob',position:{...state.point},item:null,name:null});
  const query=/** @type {Observations} */(/** @type {unknown} */({
    list(/** @type {{cursor?:string}} */ args){
      state.queries++;
      return args.cursor?{entities:[entity()],nextCursor:null}:{entities:[],nextCursor:'after'};
    },
    read(/** @type {string} */ ref){
      assert.equal(ref,reference);state.reads++;
      return {dimension:state.wrongDimension?'minecraft:the_nether':dimension,
        status:state.visible?'observed':'not_visible',entity:state.visible?entity():null};
    }
  }));
  /** @type {Ports['reach']} */
  const reach=async(target,owner,stance)=>{
    state.walks++;assert.equal(owner,context);assert.ok(stance?.current());
    assert.equal(target.x,state.point.x);
    const next={x:target.x-2,y:target.y,z:target.z};
    assert.ok(stance?.accept(next));assert.ok(!stance?.accept({...next,y:next.y+4}));
    if(state.approach>0){
      state.point.x=state.approach;
      if(!stance?.current())return createActionResult('unmet',{sentToServer:false,position:state.feet,arrived:false,message:'目标靠近。'});
      state.point.x=target.x;
    }
    if(state.failure)throw new Error('动作中断。');
    if(state.routeChanged){
      state.routeChanged=false;state.point.x+=4;assert.ok(!stance?.current());
      return createActionResult('unmet',{sentToServer:false,position:state.feet,arrived:false,message:'目标变化。'});
    }
    if(state.unknown)return createActionResult('unknown',{sentToServer:true,position:null,arrived:false,message:null});
    state.feet=next;
    return createActionResult('achieved',{sentToServer:true,position:next,arrived:true,message:null});
  };
  const control=createFollowControl(/** @type {Ports} */(/** @type {unknown} */({
    validate:()=>({valid:true}),getSession:()=>({state:'ready',dimensionRef:dimension,isolated:false}),
    motion:()=>({lastSent:{...state.feet,onGround:true},pending:false,uncertain:false}),
    player:()=>({scope:state.scope,coverage:{player:true},position:{replyCompleted:true,position:state.feet,
      sampledMonoMs:state.last??clock.time,source:'physics',velocity:{x:0,y:0,z:0}}}),
    planner:{arrived:()=>{if(state.delay)clock.advanceTo(clock.time+state.delay);return state.standing;}},reach
  })));
  const begin=(/** @type {import('../src/contracts/follow.js').FollowTarget} */ goal)=>control.follow(goal,context,query);
  const advance=async(ms=50)=>{clock.advanceTo(clock.time+ms);await new Promise(resolve=>setImmediate(resolve));};
  return {state,clock,begin,advance,abort};
}

test('保持计时依靠连续着地样本，离开可通行脚位后重新起算，不用经过的墙钟补足',async()=>{
  const f=fixture(),running=f.begin({...exact,holdMs:150});
  await f.advance();f.state.standing=false;await f.advance();
  f.state.standing=true;await f.advance();await f.advance(200);
  await f.advance();await f.advance();assert.equal(f.clock.pendingCount,1);
  await f.advance();const result=await running;
  assert.equal(result.outcome,'achieved');
  assert.equal(/** @type {any} */(result.data).sentToServer,false);
  assert.equal(f.state.walks,0);assert.equal(f.state.queries,0);assert.equal(f.clock.pendingCount,0);
});

test('站位复核计入跟随样本寿命，到达 150ms 时不能按过期脚位完成',async()=>{
  for(const delay of [149,150]){
    const f=fixture(),running=f.begin({...exact,holdMs:50});
    f.state.delay=delay;
    await f.advance();
    const result=await running;
    assert.equal(result.outcome,delay===149?'achieved':'unmet');
    assert.equal(f.state.walks,0);assert.equal(f.clock.pendingCount,0);
  }
});

test('最近选择只执行一次，等待期间移远再接近，原实例消失时停止且保留已写出的移动',async()=>{
  const f=fixture(),follow=f.begin(nearest);
  await f.advance();await f.advance();assert.equal(f.state.walks,0);
  f.state.point.x=6;await f.advance();assert.equal(f.state.walks,1);
  await f.advance();f.state.point.x=9;await f.advance();assert.equal(f.state.walks,2);
  f.state.ref='cow-B';await f.advance();
  const result=await follow;assert.equal(result.outcome,'partial');
  assert.equal(/** @type {any} */(result.data).sentToServer,true);
  assert.equal(f.state.queries,2);assert.equal(f.state.walks,2);assert.equal(f.clock.pendingCount,0);
});

test('按名称初选时不能把另一只同种生物认作目标',async()=>{
  const f=fixture();
  const result=await f.begin({...nearest,name:'Moss'});
  assert.equal(result.outcome,'unmet');assert.equal(f.state.walks,0);assert.equal(f.state.reads,0);
});

test('路段目标移位时释放旧路段后重新择点，不能按旧位置完成',async()=>{
  const f=fixture();f.state.routeChanged=true;f.state.point.x=6;
  const run=f.begin({...exact,holdMs:100});await f.advance(0);
  for(let i=0;i<5;i++)await f.advance();
  const result=await run;
  assert.equal(result.outcome,'achieved');assert.equal(f.state.walks,2);
  assert.equal(/** @type {any} */(result.data).position.x,8);
});

test('目标主动走近即结束旧路段，距离外的小幅位移仍可走到选定脚位',async()=>{
  for(const x of [2.5,4.9]){
    const f=fixture();f.state.point.x=5;f.state.approach=x;
    const run=f.begin({...exact,holdMs:100});await f.advance(0);
    for(let i=0;i<4;i++)await f.advance();
    const result=await run;
    assert.equal(result.outcome,'achieved');assert.equal(f.state.walks,1);
    assert.equal(/** @type {any} */(result.data).sentToServer,x>3);
    assert.equal(f.state.feet.x,x>3?3:0);
  }
});

test('不可见、超范围、维度或角色变化都不能继续移动，等待被中断后不再取样',async()=>{
  for(const event of ['lost','far','dimension','scope','cancel','time','stale']){
    const f=fixture(),run=f.begin(exact);
    if(event==='lost')f.state.visible=false;
    if(event==='far')f.state.point.x=17;
    if(event==='dimension')f.state.wrongDimension=true;
    if(event==='scope')f.state.scope={};
    if(event==='cancel')f.abort.abort();
    if(event==='stale')f.state.last=0;
    await f.advance(event==='time'?1200:event==='stale'?200:50);
    assert.equal((await run).outcome,'unmet',event);
    const count=f.state.reads;
    await f.advance();assert.equal(f.state.reads,count);assert.equal(f.state.walks,0);
    assert.equal(f.clock.pendingCount,0);
  }
});

test('行走写入未确认或抛错不能重新执行路段',async()=>{
  for(const failure of [false,true]){
    const f=fixture();f.state.unknown=true;f.state.failure=failure;f.state.point.x=7;
    const result=await f.begin(exact);
    assert.equal(result.outcome,'unknown');assert.equal(f.state.walks,1);
    assert.equal(f.clock.pendingCount,0);
  }
});
