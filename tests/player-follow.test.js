import test from 'node:test';
import assert from 'node:assert/strict';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { playerApplicationFixture } from './helpers/playerApplication.js';
import { getPlayerToolSpecs, validatePlayerParameters } from '../src/application/playerTools.js';
import { FakeClock } from './helpers/fakeClock.js';
import { setImmediate as turn } from 'node:timers/promises';
import { createActionResult } from '../src/contracts/action-result.js';

const signal=new AbortController().signal;
const request=(/** @type {string} */ requestKey)=>({signal,requestKey});
const byRef={intent:'follow',entityRef:'cow-A',range:12,distance:2};
const byType={intent:'follow',nearest:'cow',holdMs:250,timeoutMs:800};

test('跟随要求精确引用或明确最近种类，定向停止只接受操作引用与角色',()=>{
  const ajv=new Ajv2020({strict:true});
  const spec=getPlayerToolSpecs().find(row=>row.name==='navigate');assert.ok(spec);
  const accepts=ajv.compile(spec.inputSchema);
  for(const input of [byRef,byType,{...byType,name:'Moss'},{...byRef,distance:1,range:1},{...byType,nearest:'minecraft:cow'}]){
    assert.ok(accepts(input));assert.deepEqual(validatePlayerParameters(input,'navigate'),input);
  }
  for(const input of [{intent:'follow'},{...byRef,name:'Moss'},{...byRef,nearest:'cow',name:'Moss'},{...byType,name:''},{...byRef,nearest:'cow'},{...byRef,distance:0},{...byRef,range:33},
    {...byType,nearest:'Cow'},{...byType,holdMs:0},{...byType,x:1},{...byRef,execution:'queuedAction'}]){
    assert.equal(accepts(input),false,JSON.stringify(input));
    assert.throws(()=>validatePlayerParameters(input,'navigate'),{code:'invalidParameters'});
  }
  for(const input of [{...byRef,distance:4,range:2},{...byType,holdMs:800}]){
    assert.throws(()=>validatePlayerParameters(input,'navigate'),{code:'invalidParameters'});
  }
  const controls=getPlayerToolSpecs().find(row=>row.name==='control_operations');assert.ok(controls);
  const control=ajv.compile(controls.inputSchema);
  assert.ok(control({intent:'stop_behavior'}));assert.ok(control({intent:'stop_behavior',operationRef:'a'}));
  assert.ok(!control({intent:'stop_behavior',operationRef:''}));assert.ok(!control({intent:'stop_behavior',hand:'main'}));
});

test('逃离要求实体引用列表或明确种类，巡逻限制圆心与圈数',()=>{
  const spec=getPlayerToolSpecs().find(row=>row.name==='navigate');assert.ok(spec);
  const accepts=new Ajv2020({strict:true}).compile(spec.inputSchema);
  const flee={intent:'flee',entityRefs:['a','b']},patrol={intent:'patrol',radius:2};
  for(const input of [flee,{intent:'flee',species:'cow',range:8,distance:7.5},patrol,
    {intent:'patrol'},{...patrol,centerX:0,centerY:17.5,centerZ:1,route:'counterclockwise',laps:64},{...patrol,centerX:0,centerY:17,centerZ:0,route:'clockwise'}]){
    assert.ok(accepts(input));assert.deepEqual(validatePlayerParameters(input,'navigate'),input);
  }
  for(const input of [{...flee,entityRefs:['a','a']},{...flee,entityRefs:Array.from({length:17},(_,i)=>String(i))},
    {...flee,entityRefs:[3]},{...flee,entityRefs:[]},{...flee,species:'cow'},{intent:'flee'},{...flee,range:33},
    {intent:'flee',species:'Cow'},{...patrol,centerX:0,centerY:17.25,centerZ:0},{...patrol,centerY:17.5},
    {...patrol,centerX:0},{...patrol,centerZ:0,centerY:17.5},{...patrol,laps:0},{...patrol,radius:1},{...patrol,route:'free'}]){
    assert.equal(accepts(input),false,JSON.stringify(input));
    assert.throws(()=>validatePlayerParameters(input,'navigate'),{code:'invalidParameters'});
  }
  assert.throws(()=>validatePlayerParameters({...flee,range:15},'navigate'),{code:'invalidParameters'});
});

for(const input of [byRef,{intent:'flee',entityRefs:['cow-A']},{intent:'patrol'}]){
test(input.intent+' 持续占用原动作直到停止，不能停止别人的行为、普通动作或排队项，同键不重复执行',async t=>{
  const f=playerApplicationFixture();t.after(f.close);
  const roles=/** @type {any} */(await f.application.call('get_game_context',{intent:'roles'},request('roles'))).data.roles;
  let starts=0,exits=0;
  Object.assign(f.bots[0],{openEntityObservation:()=>({read(){},list(){},dispose(){}}),motionControl:{
    async [input.intent](/** @type {any} */ target,/** @type {import('../src/contracts/kernel.js').ActionContext} */ context){
      starts++;
      if(input.intent==='follow')assert.equal(target.entityRef,'cow-A');
      if(input.intent==='flee')assert.deepEqual(target,{entityRefs:['cow-A'],range:32,distance:16});
      if(input.intent==='patrol')assert.deepEqual(target,{radius:10,route:'clockwise'});
      await new Promise(resolve=>context.signal.addEventListener('abort',resolve,{once:true}));
      exits++;
      return createActionResult('partial',{arrived:false,position:{x:5,y:17,z:7},sentToServer:true,message:'已停止。'});
    }
  }});
  const start=()=>f.application.call('navigate',input,request('behavior'));
  const accepted=/** @type {any} */(await start());
  assert.equal(accepted.kind,'accepted');const ref=accepted.operation.ref;
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(starts,1);assert.deepEqual(await start(),accepted);
  const changed=input.intent==='follow'?byType:input.intent==='patrol'?{...input,laps:1}:{...input,distance:5};
  await assert.rejects(f.application.call('navigate',changed,request('behavior')),{code:'requestConflict'});
  /** @param {string} operationRef */
  const read=async operationRef=>/** @type {any} */(await f.application.call('inspect_operations',
    {intent:'status',operationRef},request('read-'+operationRef))).data.operation;
  const wait=/** @type {any} */(await f.application.call('wait_for',{intent:'duration',durationMs:100},request('other')));
  const other=wait.operation.ref;
  const stop=async(/** @type {object} */ fields)=>/** @type {any} */(await f.application.call('control_operations',
    {intent:'stop_behavior',...fields},request('stop')));
  await assert.rejects(stop({operationRef:ref,roleRef:roles[1].roleRef}));
  assert.equal((await stop({operationRef:other})).data.changed,false);
  assert.equal((await read(other)).state,'queued');assert.equal((await read(ref)).state,'running');
  const result=await stop({operationRef:ref});
  assert.equal(result.data.changed,true);assert.equal(result.data.targetOperation.ref,ref);
  await new Promise(resolve=>setImmediate(resolve));
  const ended=await read(ref);
  assert.equal(ended.state,'interrupted');assert.equal(ended.outcome,'partial');
  assert.equal(ended.data.sentToServer,true);assert.equal(exits,1);
  assert.equal((await stop({})).data.changed,false);assert.equal((await read(other)).state,'running');
  assert.deepEqual(await start(),accepted);assert.equal(starts,1);
});
}

test('四种导航可指定要替换的行为，空引用、错误类型和其他工具不接受该参数',()=>{
  const schema=getPlayerToolSpecs().find(t=>t.name==='navigate')?.inputSchema;
  const check=new Ajv2020({strict:true}).compile(schema);
  for(const input of [byRef,{intent:'flee',entityRefs:['cow-A']},{intent:'patrol'},{intent:'reach',x:1,y:17,z:2}]){
    for(const replaceOperationRef of ['ref','x'.repeat(200)]){
      const args={...input,replaceOperationRef};assert.ok(check(args));
      assert.deepEqual(validatePlayerParameters(args,'navigate'),args);
    }
    for(const replaceOperationRef of ['',null,false,'x'.repeat(201)]){
      const args={...input,replaceOperationRef};assert.equal(check(args),false);
      assert.throws(()=>validatePlayerParameters(args,'navigate'),{code:'invalidParameters'});
    }
  }
  assert.throws(()=>validatePlayerParameters({intent:'duration',durationMs:50,replaceOperationRef:'ref'},'wait_for'),
    {code:'invalidParameters'});
});

test('导航替换只停止本角色指定的持续行为，按原队列次序交接，重复请求找回原引用',async t=>{
  const clock=new FakeClock(),f=playerApplicationFixture({clock});
  const call=f.application.call,roles=/** @type {any} */(await call('get_game_context',{intent:'roles'},request('roles'))).data.roles;
  /** @type {()=>void} */let release=()=>{};
  const cleanup=new Promise(/** @param {(value?:void)=>void} resolve */resolve=>{release=resolve;});t.after(async()=>{release();await f.close();});
  const point={x:8.5,y:17,z:9.5};let stopped=0,moved=0;
  for(const bot of f.bots)Object.assign(bot,{openEntityObservation:()=>({read(){},list(){},dispose(){}}),motionControl:{
    async follow(/** @type {unknown} */ target,/** @type {import('../src/contracts/kernel.js').ActionContext} */ context){
      await new Promise(resolve=>context.signal.addEventListener('abort',resolve,{once:true}));stopped++;
      await cleanup;
      return createActionResult('partial',{arrived:false,position:point,sentToServer:true,message:'已停止。'});
    },
    async reach(/** @type {any} */ target){
      assert.deepEqual(target,{...point,distance:0.2});moved++;
      return createActionResult('achieved',{arrived:true,position:point,sentToServer:true,message:null});
    }
  }});
  const start=async(/** @type {object} */ args,/** @type {string} */ id)=>/** @type {any} */(await call('navigate',args,request(id)));
  const read=async(/** @type {string} */ operationRef)=>/** @type {any} */(await call('inspect_operations',
    {intent:'status',operationRef},request('read-'+operationRef))).data.operation;
  const first=await start(byRef,'original'),ref=first.operation.ref;await turn();
  const available=async()=>/** @type {any} */(await call('inspect_operations',{intent:'list'},request('choices'))).data.replaceableRef;
  assert.equal(await available(),ref);
  const queued=/** @type {any} */(await call('wait_for',{intent:'duration',durationMs:100},request('before')));
  const page=async(/** @type {object} */ options)=>/** @type {any} */(await call('inspect_operations',
    {intent:'list',limit:1,...options},request('list'))).data;
  const head=await page({});assert.equal(head.replaceableRef,ref);assert.ok(head.nextCursor);
  const tail=await page({cursor:head.nextCursor});assert.equal(tail.replaceableRef,undefined);
  assert.equal((await page({roleRef:roles[1].roleRef})).replaceableRef,undefined);
  const next={intent:'reach',...point,replaceOperationRef:ref};
  await assert.rejects(start({...next,roleRef:roles[1].roleRef},'other'),{code:'operationNotFound'});
  await assert.rejects(start({...next,replaceOperationRef:queued.operation.ref},'bad'),{code:'operationNotRunning'});
  await assert.rejects(start({...next,distance:99},'invalid'),{code:'invalidParameters'});
  assert.equal((await read(ref)).state,'running');assert.equal(stopped,0);
  const second=await start(next,'replace');assert.equal(second.kind,'accepted');assert.equal(second.operation.state,'queued');
  assert.deepEqual(await start(next,'replace'),second);await turn();
  assert.equal((await read(ref)).state,'interrupting');assert.equal(stopped,1);assert.equal(moved,0);
  assert.equal(await available(),undefined);
  await assert.rejects(start(next,'racing'),{code:'operationSettling'});
  await assert.rejects(page({cursor:head.nextCursor}),{code:'cursorExpired'});
  release();await turn();
  const previous=await read(ref);assert.equal(previous.state,'interrupted');assert.equal(previous.outcome,'partial');
  assert.match(previous.message,/后续导航/);
  assert.equal((await read(queued.operation.ref)).state,'running');assert.equal((await read(second.operation.ref)).state,'queued');
  assert.equal(await available(),undefined);
  await assert.rejects(start({...next,replaceOperationRef:queued.operation.ref},'waiting'),{code:'operationNotRunning'});
  assert.equal(moved,0);clock.advanceTo(100);await turn();
  assert.equal((await read(second.operation.ref)).outcome,'achieved');
  assert.deepEqual(await start(next,'replace'),second);assert.equal(moved,1);
  await assert.rejects(start({...next,replaceOperationRef:queued.operation.ref},'replace'),{code:'requestConflict'});
  await assert.rejects(start(next,'already'),{code:'operationNotRunning'});
});

test('导航替换未获队列容量时原行为继续，未确认的移动效果不交给后续导航',async t=>{
  for(const full of [true,false]){
    const f=playerApplicationFixture({unknownEffects:!full});t.after(f.close);
    let starts=0;
    Object.assign(f.bots[0],{motionControl:{
      async patrol(/** @type {unknown} */ goal,/** @type {import('../src/contracts/kernel.js').ActionContext} */ ctx){
        await new Promise(resolve=>ctx.signal.addEventListener('abort',resolve,{once:true}));
        return createActionResult('partial',{arrived:false,position:null,sentToServer:false,message:'已停止。'});
      },async reach(){starts++;}
    }});
    const call=f.application.call;
    const ref=/** @type {any} */(await call('navigate',{intent:'patrol'},request('original'))).operation.ref;
    await turn();
    const replace=()=>call('navigate',{intent:'reach',x:1,y:17,z:2,replaceOperationRef:ref},request('new'));
    if(full){
      for(let i=0;i<3;i++)await call('wait_for',{intent:'duration',durationMs:100},request('wait'+i));
      await assert.rejects(replace(),{code:'actionUnavailable',uncertain:false});
      const active=/** @type {any} */(await call('inspect_operations',{intent:'status',operationRef:ref},request('active')));
      assert.equal(active.data.operation.state,'running');
    }else{
      const accepted=/** @type {any} */(await replace());await turn();
      const terminal=/** @type {any} */(await call('inspect_operations',{intent:'status',operationRef:accepted.operation.ref},request('read')));
      assert.equal(terminal.data.operation.state,'cancelled');assert.match(terminal.data.operation.message,/原行为/);
    }
    assert.equal(starts,0);
  }
});

test('无连续保持目标的跟随不能被启动提示误报为已达成',async t=>{
  const f=playerApplicationFixture();t.after(f.close);
  Object.assign(f.bots[0],{openEntityObservation:()=>({read(){},list(){},dispose(){}}),motionControl:{
    follow:async()=>createActionResult('achieved',{arrived:true,position:{x:1,y:17,z:3},sentToServer:false,message:null})
  }});
  for(const args of [byRef,byType]){
    const accepted=/** @type {any} */(await f.application.call('navigate',args,request('start-'+('holdMs' in args))));
    await new Promise(resolve=>setImmediate(resolve));
    const check=f.application.call('inspect_operations',{intent:'status',operationRef:accepted.operation.ref},request('state'));
    if('holdMs' in args)assert.equal(/** @type {any} */(await check).data.operation.state,'completed');
    else await assert.rejects(check,{code:'invalidResult'});
  }
});
