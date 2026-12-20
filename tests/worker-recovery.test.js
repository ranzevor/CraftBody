import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as turn } from 'node:timers/promises';
import { createWorkerPlayerApplication } from '../src/application/workerPlayer.js';
import { createWorkerViewerSource } from '../src/viewer/workerSource.js';
import { createWorkerEventSubscriptions } from '../src/application/workerEventSubscriptions.js';
import { EventStreamError } from '../src/application/eventStream.js';
import { createWorkerRecovery } from '../src/workers/recovery.js';
import { currentWorker,WorkerChannelError } from '../src/contracts/worker-channel.js';
import { normalizeConfigurationContract } from '../src/bootstrap/configuration.js';

/** @typedef {import('../src/workers/recovery.js').Worker} Worker */
/** @typedef {import('../src/workers/recovery.js').Exit} Exit */
/** @param {string} name @param {string} [id] @param {string} [connection] */
function processFixture(name,id=name,connection='ready'){
  /** @type {(exit:Exit)=>void} */let resolve=()=>{};
  const done=new Promise(/** @param {(exit:Exit)=>void} finish */finish=>{resolve=finish;});
  let exited=false,unexpectedExit=false,disposed=false;
  /** @type {string[]} */const calls=[];
  const state={session:{sessionRef:'session-'+id,state:connection,isolated:connection==='isolated',
    gameVersion:'1.21.1',dimensionRef:connection==='ready'?'minecraft:overworld':null}};
  const client=/** @type {Worker} */(/** @type {unknown} */({
    name,username:'Bot_'+name,workerRef:id,done,
    inspect:()=>({started:true,exited,stopping:exited,unexpectedExit,fault:exited,state}),
    invoke:async(/** @type {string} */ method)=>{calls.push(method);return method==='bot.inspect'?state:{status:'accepted'};},
    dispose:async()=>{disposed=true;}
  }));
  /** @param {Partial<Exit>} [changes] @param {boolean} [unexpected] */
  function finish(changes={},unexpected=true){
    const exit=/** @type {Exit} */({status:'failed',forced:false,exited:true,exitCode:1,signal:null,
      pendingTimers:0,pendingRequests:0,...changes});
    unexpectedExit=unexpected;exited=exit.exited;resolve(exit);return exit;
  }
  return {client,calls,finish,get disposed(){return disposed;}};
}

test('自动恢复默认关闭，仅接受明确布尔开关',()=>{
  /** @param {unknown} workers */
  const read=workers=>normalizeConfigurationContract({schemaVersion:1,workers},process.cwd()).workers;
  assert.equal(read({}).restartOnCrash,false);assert.equal(read({restartOnCrash:true}).restartOnCrash,true);
  for(const value of ['true',1,0,null,{}])assert.throws(()=>read({restartOnCrash:value}));
});

test('只恢复已确认退出且收尾干净的意外崩溃，主动关闭、强制终止和超时均不自动接管',async()=>{
  /** @type {string[]} */const starts=[];
  const controller=createWorkerRecovery({live:()=>true,autoConnect:()=>true,onIssue:()=>{},
    start:async old=>{starts.push(old.name);return processFixture(old.name,old.name+'2').client;}});
  const changes=/** @type {Partial<Exit>[]} */([{exited:false},{pendingTimers:1},{pendingRequests:1},{forced:true},
    {status:'timeout'},{status:'closed'},{}]);
  for(const [index,change] of changes.entries()){
    const old=processFixture(String(index));controller.watch(old.client);old.finish(change,index!==changes.length-1);
  }
  await turn();assert.deepEqual(starts,[]);await controller.settled();
});

test('同名角色换代只发布新授权入口，原进程未就绪或未启用自动连接时不发起连接',async()=>{
  for(const connection of ['idle','isolated','ready'])for(const auto of [false,true]){
    const old=processFixture('A','1',connection),fresh=processFixture('A','2','idle');
    let attempts=0;
    const controller=createWorkerRecovery({live:()=>true,autoConnect:()=>auto,onIssue:()=>{throw new Error('订阅异常');},
      start:async()=>{attempts++;return fresh.client;}});
    const route=controller.route(old.client);assert.equal(currentWorker(route),old.client);
    controller.watch(old.client);controller.watch(old.client);
    const original=old.finish();await turn();
    assert.ok(controller.recovered(original));assert.equal(currentWorker(route),fresh.client);
    assert.deepEqual(fresh.calls,connection==='ready'&&auto?['bot.connect']:[]);
    fresh.finish();await turn();assert.equal(attempts,1);
    await controller.settled();
  }
});

test('多角色恢复按实际退出顺序受并发预算约束，关闭不再启动排队角色或发布晚到的新进程',async()=>{
  /** @type {string[]} */const started=[];
  /** @type {Map<string,(client:Worker)=>void>} */const release=new Map();
  const controller=createWorkerRecovery({live:()=>true,autoConnect:()=>true,onIssue:()=>{},
    start:worker=>new Promise(done=>{started.push(worker.name);release.set(worker.name,done);})});
  const all=['A','B','C','D'].map(name=>processFixture(name));
  for(const old of all)controller.watch(old.client);
  const exits=[all[2].finish(),all[0].finish(),all[3].finish(),all[1].finish()];
  await turn();assert.deepEqual(started,['C','A']);
  release.get('A')?.(processFixture('A','2').client);await turn();
  assert.deepEqual(started,['C','A','D']);assert.ok(controller.recovered(exits[1]));
  controller.close();
  for(const name of ['C','D']){
    const fresh=processFixture(name,'2');release.get(name)?.(fresh.client);await turn();assert.deepEqual(fresh.calls,[]);
  }
  await controller.settled();
  assert.deepEqual(started,['C','A','D']);assert.equal(controller.current(all[2].client),all[2].client);
  assert.equal(controller.recovered(exits[0]),false);
});

test('重启失败、会话未换代和错绑角色不发布新入口，重入关闭阻止启动',async()=>{
  for(const issue of ['error','same','foreign','closing']){
    const old=processFixture('A'),fresh=processFixture(issue==='foreign'?'B':'A',issue==='same'?'A':'next');
    let started=0;
    const controller=createWorkerRecovery({live:()=>true,autoConnect:()=>false,
      onIssue:()=>{if(issue==='closing')controller.close();},
      start:async()=>{started++;if(issue==='error')throw new Error('启动失败');return fresh.client;}});
    controller.watch(old.client);const exit=old.finish();await turn();await controller.settled();
    assert.equal(controller.current(old.client),old.client);assert.equal(controller.recovered(exit),false);
    assert.equal(started,issue==='closing'?0:1);
    assert.equal(fresh.disposed,issue==='same');
  }
  assert.throws(()=>currentWorker({name:'A',username:'Bot_A',current:()=>processFixture('B').client}));
});

/** @param {import('node:test').TestContext} t */
function discovery(t){
  const first=processFixture('A','first'),second=processFixture('B');
  let active=first.client,serial=0;
  const route={name:active.name,username:active.username,current:()=>active};
  const application=createWorkerPlayerApplication({workers:[route,second.client],allowedBotNames:['A','B'],defaultBotName:null});
  t.after(application.dispose);
  /** @param {string} [roleRef] @param {AbortSignal} [signal] */
  async function read(roleRef,signal=new AbortController().signal){
    const result=await application.call('get_game_context',{intent:'roles',...(roleRef?{roleRef}:{})},
      {requestKey:'roles-'+ ++serial,signal});
    return /** @type {{name:string,roleRef:string,state:string,ready:boolean,dimension:string|null}[]} */(
      /** @type {any} */(result).data.roles);
  }
  return {first,second,read,replace:(/** @type {Worker} */ worker)=>{active=worker;}};
}

test('一方查询失败后释放其他角色尚未结束的查询，不改写原始错误',async t=>{
  const {first,second,read}=discovery(t);
  /** @type {AbortSignal[]} */const signals=[];
  Object.assign(first.client,{invoke:async()=>{throw new WorkerChannelError('forbidden');}});
  Object.assign(second.client,{invoke:async(/** @type {string} */ method,/** @type {object} */ args,
    /** @type {{signal:AbortSignal}} */ {signal})=>{
    signals.push(signal);
    return new Promise((resolve,reject)=>signal.addEventListener('abort',()=>reject(new WorkerChannelError('cancelled')),{once:true}));
  }});
  await assert.rejects(read(),{code:'forbidden'});
  assert.equal(signals.length,1);
  assert.ok(signals[0].aborted);
});

test('角色查询在进程退出时保留健康角色，只有已确认退出的原进程按失效返回',async t=>{
  const {first,second,read}=discovery(t);
  const previous=await read();
  Object.assign(first.client,{invoke:async()=>{first.finish();throw new WorkerChannelError('workerExited',true);}});
  const rows=await read();
  assert.deepEqual(rows,[{...previous[0],state:'isolated',ready:false,dimension:null},previous[1]]);
  assert.deepEqual(second.calls,['bot.inspect','bot.inspect']);
  assert.deepEqual(await read(previous[0].roleRef),[rows[0]]);
});

test('角色回包先到而另一角色仍在查询时，换代不能把旧就绪和维度带给新进程',async t=>{
  const {first,second,read,replace}=discovery(t),prior=await read();
  const next=processFixture('A','next','connecting'),last=processFixture('A','last','idle');
  /** @type {()=>void} */let resume=()=>assert.fail();
  /** @type {Promise<void>} */const gate=new Promise(resolve=>{resume=resolve;});
  Object.assign(second.client,{invoke:async()=>{await gate;return second.client.inspect().state;}});
  const pending=read();await turn();
  first.finish();replace(next.client);next.finish();replace(last.client);resume();
  const result=await pending;
  assert.deepEqual(result,[{...prior[0],state:'idle',ready:false,dimension:null},prior[1]]);
  assert.deepEqual(first.calls,['bot.inspect','bot.inspect']);
  assert.deepEqual(next.calls,[]);assert.deepEqual(last.calls,[]);
  assert.deepEqual(await read(prior[0].roleRef),[result[0]]);
  assert.deepEqual(last.calls,['bot.inspect']);
});

test('单角色读完才退出时不回传旧就绪，退出不能掩盖取消或授权拒绝',async t=>{
  for(const phase of ['exit','abort','forbidden']){
    const {first,read}=discovery(t),[prior]=await read();
    const controller=new AbortController();
    Object.assign(first.client,{invoke:async()=>{
      const reply=first.client.inspect().state;
      first.finish();
      if(phase==='forbidden')throw new WorkerChannelError('forbidden');
      if(phase==='abort'){controller.abort();throw new WorkerChannelError('workerExited',true);}
      return reply;
    }});
    const response=read(prior.roleRef,controller.signal);
    if(phase==='exit')assert.deepEqual(await response,[{...prior,state:'isolated',ready:false,dimension:null}]);
    else await assert.rejects(response,{code:phase==='abort'?'cancelled':'forbidden'});
  }
});

test('角色发现拒绝错会话的读数及沿用原进程或原会话身份的继任者',async t=>{
  for(const phase of ['reply','worker','session','live']){
    const {first,second,read,replace}=discovery(t),[prior]=await read();
    const fresh=processFixture('A','fresh','idle');
    if(phase==='worker')Object.assign(fresh.client,{workerRef:first.client.workerRef});
    if(phase==='session')Object.assign(fresh.client.inspect().state.session,{sessionRef:first.client.inspect().state.session.sessionRef});
    Object.assign(first.client,{invoke:async()=>{
      if(phase==='reply')return second.client.inspect().state;
      if(phase!=='live')first.finish();
      replace(fresh.client);return first.client.inspect().state;
    }});
    await assert.rejects(read(prior.roleRef),{code:'sessionUnavailable'});
    assert.deepEqual(fresh.calls,[]);
  }
});

test('指定角色在查询期间换代只读继任者已发布状态，不把旧查询重发到新进程',async t=>{
  const {first,second,read,replace}=discovery(t),[prior]=await read();
  const fresh=processFixture('A','fresh','connecting');
  Object.assign(first.client,{invoke:async()=>{
    first.finish();replace(fresh.client);throw new WorkerChannelError('workerExited',true);
  }});
  assert.deepEqual(await read(prior.roleRef),[{...prior,state:'connecting',ready:false,dimension:null}]);
  assert.deepEqual(fresh.calls,[]);assert.deepEqual(second.calls,['bot.inspect']);
});

test('读取继任者快照期间再次换代时停止本轮，下一次发现才能查询最新角色',async t=>{
  const {first,read,replace}=discovery(t),[prior]=await read();
  const next=processFixture('A','next'),last=processFixture('A','last','idle');
  Object.assign(first.client,{invoke:async()=>{
    first.finish();replace(next.client);throw new WorkerChannelError('workerExited',true);
  }});
  const inspect=next.client.inspect;
  let samples=0;
  Object.assign(next.client,{inspect(){
    samples++;
    const value=inspect();
    next.finish();replace(last.client);return value;
  }});
  await assert.rejects(read(prior.roleRef),{code:'sessionUnavailable'});
  assert.equal(samples,1);assert.deepEqual(next.calls,[]);assert.deepEqual(last.calls,[]);
  assert.deepEqual(await read(prior.roleRef),[{...prior,state:'idle',dimension:null,ready:false}]);
  assert.deepEqual(last.calls,['bot.inspect']);
});

test('角色发现保留取消、容量、期限及授权拒绝，错绑的继任者不能冒用角色',async t=>{
  const {first,second,read,replace}=discovery(t),[prior]=await read();
  await assert.rejects(read('foreign'),{code:'roleRequired'});
  assert.deepEqual(first.calls,['bot.inspect']);assert.deepEqual(second.calls,['bot.inspect']);
  for(const [code,expected] of [['workerCapacity','sessionUnavailable'],['workerExited','sessionUnavailable'],
    ['workerRequestTimeout','requestTimeout'],['cancelled','cancelled'],['forbidden','forbidden']]){
    Object.assign(first.client,{invoke:async()=>{throw new WorkerChannelError(code);}});
    await assert.rejects(read(prior.roleRef),{code:expected});
  }
  const abort=new AbortController();
  Object.assign(first.client,{invoke:async()=>{abort.abort();return first.client.inspect().state;}});
  await assert.rejects(read(prior.roleRef,abort.signal),{code:'cancelled'});
  Object.assign(first.client,{invoke:async()=>{first.finish();replace(second.client);return first.client.inspect().state;}});
  await assert.rejects(read(prior.roleRef),{code:'sessionUnavailable'});
  await assert.rejects(read(prior.roleRef),{code:'sessionUnavailable'});
  assert.deepEqual(second.calls,['bot.inspect']);
});

test('进程恢复后旧请求键只返回未决效果，重复查询不把旧请求送到新进程',async t=>{
  const first=processFixture('A','1'),next=processFixture('A','2');
  /** @type {string[]} */const grants=[];
  for(const row of [first,next])Object.assign(row.client,{
    async invoke(/** @type {string} */ method,/** @type {any} */ args){
      row.calls.push(method);
      if(method==='player.open')grants.push(args.applicationRef);
      if(method==='player.call')return {kind:'accepted',operation:{ref:'job-'+row.client.workerRef,state:'queued'}};
      return {};
    }
  });
  let active=first.client;
  const worker={name:active.name,username:active.username,current:()=>active};
  const app=createWorkerPlayerApplication({workers:[worker],allowedBotNames:['A'],defaultBotName:'A'});
  t.after(app.dispose);
  const signal=new AbortController().signal;
  const start=(/** @type {string} */ requestKey, durationMs=100)=>app.call('wait_for',{intent:'duration',durationMs},{requestKey,signal});
  const accepted=await start('one');assert.equal(accepted.kind,'accepted');assert.equal(accepted.operation?.ref,'job-1');
  first.finish();active=next.client;
  await assert.rejects(start('one'),{code:'effectUnconfirmed',uncertain:true});
  await assert.rejects(start('one',200),{code:'requestConflict'});
  await assert.rejects(app.call('inspect_operations',{intent:'status',operationRef:'job-1'},
    {requestKey:'read',signal}),{code:'effectUnconfirmed',uncertain:true});
  assert.equal(app.getAcceptedOperation('one')?.ref,'job-1');assert.deepEqual(next.calls,[]);
  const fresh=await start('two');assert.equal(fresh.kind,'accepted');assert.equal(fresh.operation?.ref,'job-2');
  assert.deepEqual(next.calls,['player.open','player.call']);assert.equal(grants.length,2);assert.notEqual(grants[0],grants[1]);
  await app.dispose();assert.deepEqual(next.calls,['player.open','player.call','player.close']);
});

test('崩溃前已满的动作表继续保留原键和回执，不占继任角色及其他角色的活动名额',async t=>{
  const first=processFixture('A','old'),next=processFixture('A','new'),second=processFixture('B');
  for(const row of [first,next,second])Object.assign(row.client,{
    async invoke(/** @type {string} */ method,/** @type {any} */ args){
      if(method==='bot.inspect')return row.client.inspect().state;
      if(method!=='player.call')return {};
      row.calls.push(args.requestKey);
      return {kind:'accepted',operation:{ref:'job-'+args.requestKey,state:'queued'}};
    }
  });
  let active=first.client;
  const route={name:active.name,username:active.username,current:()=>active};
  const app=createWorkerPlayerApplication({workers:[route,second.client],allowedBotNames:['A','B'],defaultBotName:'A'});
  t.after(app.dispose);
  const signal=new AbortController().signal;
  const roles=/** @type {any} */(await app.call('get_game_context',{intent:'roles'},{requestKey:'roles',signal})).data.roles;
  const start=(/** @type {string} */ requestKey,roleRef=roles[0].roleRef)=>
    app.call('wait_for',{intent:'duration',durationMs:50,roleRef},{requestKey,signal});
  for(let i=0;i<4096;i++)await start('first-'+i);
  await assert.rejects(start('overflow'),{code:'actionUnavailable'});
  first.finish();active=next.client;
  assert.equal((await start('other',roles[1].roleRef)).kind,'accepted');
  assert.equal((await start('new')).kind,'accepted');
  await assert.rejects(start('first-0'),{code:'effectUnconfirmed',uncertain:true});
  await assert.rejects(start('first-1',roles[1].roleRef),{code:'requestConflict'});
  assert.equal(app.getAcceptedOperation('first-0')?.ref,'job-first-0');
  assert.deepEqual(second.calls,['other']);assert.deepEqual(next.calls,['new']);
});

test('原进程已处理的直接控制和回执未明的停止请求不随同键重试进入新进程',async t=>{
  const first=processFixture('A','old'),next=processFixture('A','new');
  for(const row of [first,next])Object.assign(row.client,{
    async invoke(/** @type {string} */ method,/** @type {any} */ args){
      if(method!=='player.call')return {};
      row.calls.push(args.requestKey);
      if(row===first&&args.arguments.intent==='stop_behavior')throw new WorkerChannelError('workerClosed',true);
      if(args.arguments.intent==='stop_behavior')return {kind:'result',outcome:'not_applicable',data:{changed:false,targetOperation:null}};
      return {kind:'result',outcome:'not_applicable',data:{requestedCount:0}};
    }
  });
  let active=first.client;
  const route={name:active.name,username:active.username,current:()=>active};
  const app=createWorkerPlayerApplication({workers:[route],allowedBotNames:['A'],defaultBotName:'A'});
  t.after(app.dispose);
  const signal=new AbortController().signal;
  const control=(/** @type {string} */ requestKey,intent='clear_pending')=>
    app.call('control_operations',{intent},{requestKey,signal});
  await control('clear');await control('clear');
  await assert.rejects(control('stop','stop_behavior'),{uncertain:true});
  first.finish();active=next.client;
  await assert.rejects(control('stop','stop_behavior'),{code:'requestConflict'});
  await assert.rejects(control('clear'),{code:'requestConflict'});
  await assert.rejects(app.call('wait_for',{intent:'duration',durationMs:50},{signal,requestKey:'clear'}),{code:'requestConflict'});
  await control('fresh');
  assert.deepEqual(first.calls,['clear','stop']);assert.deepEqual(next.calls,['fresh']);
  for(let i=0;i<4096;i++)await control('after-'+i);
  await assert.rejects(control('stop','stop_behavior'),{code:'requestConflict'});
  assert.equal(next.calls.length,4097);
});

test('事件桥先核对 Worker 中的原始角色引用，再转换为主进程角色引用',async t=>{
  const backend=processFixture('A','original');
  let scope='mismatch',closed=0;
  const role={name:'A',roleRef:'internal'};
  Object.assign(backend.client,{async invoke(/** @type {string} */ method,/** @type {any} */ args){
    if(method==='events.open')return args.cursor?
      {active:true,status:'resumed',reason:null,cursor:args.cursor}:
      {active:true,status:'snapshot',reason:null,cursor:'page',snapshot:{
        roles:[role],operations:[{roleRef:scope==='mismatch'?'another':role.roleRef,operations:[],nextCursor:null,complete:true}]}};
    if(method==='events.next')return {status:'event',event:{cursor:'next',type:'ACTION_STARTED',
      data:{operation:{ref:'op',state:'running'},role:{...role,roleRef:scope==='invalid'?'another':role.roleRef}}}};
    if(method==='events.close')closed++;
    return {};
  }});
  const application=createWorkerPlayerApplication({workers:[backend.client],allowedBotNames:['A'],defaultBotName:'A'});
  t.after(application.dispose);
  const open=(/** @type {string|undefined} */ cursor=undefined)=>application.asyncEvents.open({botNames:['A'],cursor});
  await assert.rejects(open(),{code:'unavailable'});assert.equal(closed,1);
  scope='valid';
  const first=await open();assert.ok(first.subscription);
  const mapped=first.snapshot.roles[0].roleRef;
  assert.notEqual(mapped,role.roleRef);
  assert.equal(first.snapshot.operations[0].roleRef,mapped);
  const next=await first.subscription.next();
  assert.equal(next.value.data.role.roleRef,mapped);first.subscription.close();
  scope='invalid';
  const resumed=await open('next');assert.ok(resumed.subscription);
  await assert.rejects(resumed.subscription.next(),{code:'unavailable'});
  assert.equal(closed,3);
});

test('子进程向应用转交事件前核对已签发的原始角色，错绑快照与错绑实时记录均关闭',async()=>{
  for(const phase of ['snapshot','event','recovery']){
    const entries=createWorkerEventSubscriptions(),owner={roleRef:'mine'};
    let closed=0;
    const snapshot={roles:[{roleRef:'another'}],operations:[{roleRef:'another'}]};
    const port=/** @type {import('../src/contracts/player-application.js').PlayerEventsPort} */(/** @type {unknown} */({
      open:()=>({status:phase==='snapshot'?'snapshot':'resumed',reason:null,cursor:'tail',
        ...(phase==='snapshot'?{snapshot}:{}),subscription:{close(){closed++;},async next(){
          if(phase==='recovery')throw new EventStreamError('recoveryRequired',{status:'recovery',snapshot});
          return {done:false,value:{type:'ACTION_STARTED',data:{role:{roleRef:'another'}}}};
        }}})
    }));
    const open=()=>entries.open(owner,port,'watch',phase==='snapshot'?null:'tail');
    if(phase==='snapshot')assert.throws(open,{code:'forbidden'});
    else{
      open();
      await assert.rejects(entries.next(owner,'watch',new AbortController().signal),{code:'forbidden'});
    }
    assert.equal(closed,1);assert.deepEqual(entries.inspect(),{subscriptions:0,pendingReads:0});
  }
});

test('观看订阅绑定打开时的进程，重启后仅新订阅可读取继任角色',async()=>{
  const first=processFixture('A','1'),next=processFixture('A','2');
  let active=first.client;
  const source=createWorkerViewerSource({worker:{name:'A',username:active.username,current:()=>active},resources:{
    models:async()=>({revision:'a'.repeat(64),models:[],atlas:{url:'/atlas.png',columns:1,rows:1},nextCursor:null}),
    resource:async()=>({mimeType:'image/png',bytes:new Uint8Array()})
  }});
  const signal=new AbortController().signal;
  const stream=await source.open({signal});first.finish();active=next.client;
  await assert.rejects(stream.next(),/重新启动/);assert.deepEqual(next.calls,[]);
  const second=await source.open({signal});await second.close();
  assert.deepEqual(next.calls,['viewer.open','viewer.close']);assert.equal((await source.dispose()).status,'closed');
});
