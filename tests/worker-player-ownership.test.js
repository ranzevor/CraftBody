import test from 'node:test';
import assert from 'node:assert/strict';
import { wakeResult } from '../src/contracts/wake.js';
import { chatResult } from '../src/contracts/chat.js';
import { randomUUID } from 'node:crypto';
import { createPlayerApplication, PlayerToolError } from '../src/application/playerTools.js';
import { createWorkerPlayerApplication } from '../src/application/workerPlayer.js';
import { playerApplicationFixture } from './helpers/playerApplication.js';
import { until } from './helpers/httpApplication.js';
import { FakeClock } from './helpers/fakeClock.js';
import { ActionQueueError } from '../src/scheduler/actionQueue.js';
import { WorkerChannelError } from '../src/contracts/worker-channel.js';

/** 应用端口级反例：使用真实玩家application、队列和上下文；不提供子进程、网络或游戏就绪证据。
 * @param {ReturnType<typeof playerApplicationFixture>} game */
function workersFor(game) {
  return game.bots.map(bot => {
    /** @type {Map<string,{application:ReturnType<typeof createPlayerApplication>,roleRef:string}>} */ const applications = new Map();
    /** @type {string[]} */ const cancellations = [];
    return {
      name: bot.name, username: bot.username, workerRef: randomUUID(), done: Promise.resolve(),
      inspect: () => ({ exited: false, stopping: false, state: { session: bot.session.inspect() } }),
      /** @param {string} method @param {any} args @param {{grantRef?:string}} [options] */
      async invoke(method, args, { grantRef = '' } = {}) {
        if (method === 'bot.inspect') return { session: bot.session.inspect() };
        if (method === 'player.open') {
          const application = createPlayerApplication({ bots: [bot], allowedBotNames: [bot.name], defaultBotName: bot.name, maxTimeoutMs: 1000 });
          const roles = /** @type {any} */ (await application.call('get_game_context', { intent: 'roles' }, { requestKey: 'open', signal: new AbortController().signal }));
          applications.set(args.applicationRef, { application, roleRef: roles.data.roles[0].roleRef }); return { opened: true };
        }
        if (method === 'player.close') {
          const owned = applications.get(args.applicationRef); applications.delete(args.applicationRef);
          if (owned) await /** @type {any} */ (owned.application).dispose?.(); return { closed: Boolean(owned) };
        }
        const owned = applications.get(grantRef); if (!owned) throw new Error('应用端口归属无效。');
        if (method === 'player.call') return owned.application.call(args.name, { ...args.arguments, roleRef: owned.roleRef }, { requestKey: args.requestKey, signal: new AbortController().signal });
        if (method === 'player.cancel') { cancellations.push(args.requestKey); return { accepted: owned.application.cancelRequest(args.requestKey) }; }
        throw new Error('应用测试端口未实现此方法。');
      },
      dispose: async () => ({ status: 'closed', exited: true, pendingRequests: 0 }), cancellations
    };
  });
}
async function fixture() {
  const clock = new FakeClock(), game = playerApplicationFixture({ defaultBot: null, clock }), workers = workersFor(game);
  const application = createWorkerPlayerApplication({ workers, allowedBotNames: ['A', 'B'], defaultBotName: null, maxTimeoutMs: 1000 });
  const roles = /** @type {any} */ (await application.call('get_game_context', { intent: 'roles' }, { requestKey: 'roles', signal: new AbortController().signal }));
  return { game, clock, workers, application, roles: roles.data.roles,
    close: async () => { await application.dispose(); await game.close(); } };
}

test('近战即时和恢复回执必须匹配原目标、武器来源与终止条件',async t=>{
  const f=await fixture();t.after(f.close);
  const worker=f.workers[0],invoke=worker.invoke,signal=new AbortController().signal,roleRef=f.roles[0].roleRef;
  const hit={entityRef:'cow-A',weapon:'minecraft:iron_sword',hand:'main',item:null,consumedCount:0,hitPoint:null,
    started:null,loaded:null,charged:null,released:null,attackCount:1,hitCount:1,dead:false,defeated:false,
    damage:6,durabilityUsed:1,sentToServer:true,handStatus:'restored',message:null,reason:null,approach:null};
  let recover=false,data=hit;
  Object.assign(worker,{invoke:async(/** @type {string} */ method,/** @type {any} */ args,/** @type {any} */ options)=>{
    const result={kind:'result',operation:{ref:'op',state:'completed'},outcome:'achieved',data};
    if(method==='player.call'){
      if(recover)throw new WorkerChannelError('workerRequestTimeout',true,'9');
      return result;
    }
    if(method==='request.inspect'){assert.equal(args.requestId,'9');return {status:'done',reply:{ok:true,data:result}};}
    return invoke(method,args,options);
  }});
  for(recover of [false,true]){
    /** @param {object} options */
    const call=options=>f.application.call('combat',{intent:'attack',entityRef:hit.entityRef,roleRef,from:9,...options},
      {requestKey:randomUUID(),signal});
    data=hit;
    for(const query of [{weapon:'iron_sword'},{intent:'fight',targetDamage:6},{intent:'fight',count:1}])
      assert.equal((await call(query)).kind,'result');
    for(const query of [{entityRef:'other'},{weapon:'wooden_sword'},{intent:'fight',targetDamage:7},
      {intent:'fight'},{intent:'fight',count:2}])
      await assert.rejects(call(query),{code:'invalidResult',uncertain:true});
    data={...hit,weapon:'empty_hand',durabilityUsed:0};
    await assert.rejects(call({}),{code:'invalidResult'});
    data={...hit,handStatus:'unchanged'};
    await assert.rejects(call({}),{code:'invalidResult'});
  }
});

test('定向状态与控制只核对请求的原操作，迟到已读不能替换新武器和还装要求',async t=>{
  const f=await fixture();t.after(f.close);
  const worker=f.workers[0],invoke=worker.invoke,signal=new AbortController().signal,roleRef=f.roles[0].roleRef;
  const a='draw-a',b='draw-b';
  const first={entityRef:null,weapon:'minecraft:bow',hand:'main',item:'minecraft:arrow',consumedCount:0,hitPoint:null,
    started:true,loaded:null,charged:true,released:false,attackCount:0,hitCount:0,dead:null,defeated:null,
    damage:0,durabilityUsed:0,sentToServer:true,handStatus:'unchanged',message:null,reason:null,approach:null};
  const held={...first,weapon:'minecraft:trident',item:'minecraft:trident',handStatus:'changed'};
  const correct={...held,handStatus:'restored',entityRef:'cow-A',started:false,released:true,attackCount:1,hitCount:1,
    dead:false,defeated:false,damage:4,durabilityUsed:null,consumedCount:1};
  let ref=b;
  /** @type {object} */let data=correct;
  Object.assign(worker,{invoke:async(/** @type {string} */ method,/** @type {any} */ args,/** @type {any} */ options)=>{
    if(method!=='player.call')return invoke(method,args,options);
    const operation={ref,state:'completed',outcome:'achieved',data:ref===a?first:held};
    if(args.name==='inspect_operations')return {kind:'result',outcome:'achieved',data:{operation,acknowledged:true}};
    if(args.name==='control_operations')return {kind:'result',outcome:'not_applicable',data:{changed:false,targetOperation:operation}};
    if(args.arguments.intent==='charge')return {kind:'accepted',operation:{ref,state:'queued'}};
    return {kind:'result',operation:{ref:'shot',state:'completed'},outcome:'achieved',data};
  }});
  /** @param {string} name @param {object} args @param {string} [requestKey] */
  const call=(name,args,requestKey='r-'+randomUUID())=>f.application.call(name,{roleRef,...args},{requestKey,signal});
  ref=a;await call('combat',{intent:'charge',weapon:'bow',currentHand:true},a);
  ref=b;await call('combat',{intent:'charge',weapon:'trident',from:10},b);
  const status={intent:'status',operationRef:a,acknowledgeTerminal:true};
  await assert.rejects(call('inspect_operations',status),{code:'invalidResult'});
  await assert.rejects(call('control_operations',{intent:'release_item',operationRef:a}),{code:'invalidResult'});
  assert.equal(f.application.getAcceptedOperation?.(a)?.ref,a);
  await call('inspect_operations',{...status,operationRef:b});
  ref=a;await call('inspect_operations',status);
  assert.equal(f.application.getAcceptedOperation?.(a),null);assert.equal(f.application.getAcceptedOperation?.(b),null);
  const shot={intent:'release',operationRef:b,entityRef:'cow-A',goal:'hit'};
  data={...correct,weapon:first.weapon,item:first.item,durabilityUsed:1};
  await assert.rejects(call('combat',shot),{code:'invalidResult'});
  data={...correct,handStatus:'unchanged'};
  await assert.rejects(call('combat',shot),{code:'invalidResult'});
  data=correct;
  assert.equal((await call('combat',shot)).kind,'result');
});

test('远程即时和恢复终态均校验原弹药、射击目标、来源和命中要求',async t=>{
  const f=await fixture();t.after(f.close);
  const worker=f.workers[0],invoke=worker.invoke,signal=new AbortController().signal,roleRef=f.roles[0].roleRef;
  const hit={entityRef:'cow-A',weapon:'minecraft:bow',hand:'main',item:'minecraft:arrow',consumedCount:1,hitPoint:null,
    started:true,loaded:null,charged:true,released:true,attackCount:1,hitCount:1,dead:false,defeated:false,
    damage:6,durabilityUsed:1,sentToServer:true,handStatus:'restored',message:null,reason:null,approach:null};
  let recover=false;
  /** @type {object} */let data=hit;
  Object.assign(worker,{invoke:async(/** @type {string} */ method,/** @type {any} */ args,/** @type {any} */ options)=>{
    const result={kind:'result',operation:{ref:'shot',state:'completed'},outcome:'achieved',data};
    if(method==='player.call'){
      if(recover)throw new WorkerChannelError('workerRequestTimeout',true,'10');
      return result;
    }
    if(method==='request.inspect'){assert.equal(args.requestId,'10');return {status:'done',reply:{ok:true,data:result}};}
    return invoke(method,args,options);
  }});
  for(recover of [false,true]){
    /** @param {object} options */
    const call=options=>f.application.call('combat',{intent:'projectile',entityRef:hit.entityRef,roleRef,...options},
      {requestKey:randomUUID(),signal});
    data=hit;
    for(const query of [{weapon:'bow',from:9,ammoSlot:45},{goal:'hit'}])assert.equal((await call(query)).kind,'result');
    for(const query of [{weapon:'bow',from:9,ammoSlot:9},{weapon:'trident'},{weapon:'crossbow'},{entityRef:'other'},{currentHand:true}])
      await assert.rejects(call(query),{code:'invalidResult',uncertain:true});
    data={...hit,handStatus:'unchanged'};
    await assert.rejects(call({from:9}),{code:'invalidResult'});
    data={...hit,hitCount:0,dead:null,defeated:null,damage:null};
    assert.equal((await call({goal:'launch'})).kind,'result');
    await assert.rejects(call({}),{code:'invalidResult',uncertain:true});
    data={...hit,weapon:'minecraft:trident',item:'minecraft:trident',durabilityUsed:null};
    await assert.rejects(call({}),{code:'invalidResult'});
  }
});

test('持续使用的即时和恢复终态均绑定原物品、手、来源和时长',async t=>{
  const f=await fixture();t.after(f.close);
  const worker=f.workers[0],invoke=worker.invoke,signal=new AbortController().signal,roleRef=f.roles[0].roleRef;
  const held={item:'minecraft:shield',hand:'off',handStatus:'restored',waitedMs:50,sentToServer:true,
    started:true,released:true,reason:null,message:null};
  let recover=false,data=held;
  Object.assign(worker,{invoke:async(/** @type {string} */ method,/** @type {any} */ args,/** @type {any} */ options)=>{
    const result={kind:'result',operation:{ref:'op',state:'completed'},outcome:'achieved',data};
    if(method==='player.call'){
      if(recover)throw new WorkerChannelError('workerRequestTimeout',true,'8');
      return result;
    }
    if(method==='request.inspect'){assert.equal(args.requestId,'8');return {status:'done',reply:{ok:true,data:result}};}
    return invoke(method,args,options);
  }});
  for(recover of [false,true]){
    for(const intent of ['sustain','defend']){
      const call=()=>f.application.call('use_item',{intent,roleRef,hand:'off',from:9,durationMs:50,
        ...(intent==='sustain'?{item:'shield'}:{})},{requestKey:randomUUID(),signal});
      data=held;assert.equal((await call()).kind,'result');
      for(const change of [{hand:'main'},{waitedMs:49},{handStatus:'unchanged'},{item:'minecraft:spyglass'}]){
        data={...held,...change};
        await assert.rejects(call(),{code:'invalidResult'});
      }
    }
  }
});

test('跨进程读页核对原访问操作、背包槽位和当前窗口，不把相同页码当作相同来源',async t=>{
  const f=await fixture();t.after(f.close);
  const worker=f.workers[0],invoke=worker.invoke,signal=new AbortController().signal,roleRef=f.roles[0].roleRef;
  const book={slot:9,page:1,book:'minecraft:writable_book',title:null,author:null,pageCount:1,hasNext:false,
    status:'observed',text:'第一页',windowRef:null,truncated:false};
  /** @type {Record<string,unknown>} */let value=book;
  Object.assign(worker,{invoke:(/** @type {string} */ method,/** @type {any} */ args,/** @type {any} */ options)=>
    method==='player.call'?{kind:'result',outcome:'achieved',data:value}:invoke(method,args,options)});
  const call=(/** @type {object} */ source)=>f.application.call('read_content',{intent:'document',roleRef,...source},
    {requestKey:randomUUID(),signal});
  assert.equal((await call({slot:9})).kind,'result');
  for(const source of [{slot:8},{slot:9,page:2},{slot:9,windowRef:'window'},{operationRef:'page'}])
    await assert.rejects(call(source),{code:'invalidResult'});
  value={...book,operationRef:'page'};
  assert.equal((await call({operationRef:'page'})).kind,'result');
  await assert.rejects(call({operationRef:'other'}),{code:'invalidResult'});
  await assert.rejects(call({slot:9}),{code:'invalidResult'});
});

test('起床不被进行中的动作排队，同键不能换角色、期限、聊天或复用写操作',async t=>{
  const f=await fixture();t.after(f.close);
  const calls=[0,0];
  for(const [index,bot] of f.game.bots.entries())Object.assign(bot,{wakeControl:{
    async wake(/** @type {number} */ timeoutMs){
      assert.equal(timeoutMs,1000);
      calls[index]++;
      return wakeResult(index?'writeUnconfirmed':'alreadyAwake');
    }
  }});
  const [a,b]=f.roles.map((/** @type {any} */ role)=>role.roleRef);
  const request=(/** @type {string} */ requestKey)=>({requestKey,signal:new AbortController().signal});
  const wake=(/** @type {string} */ roleRef,/** @type {string} */ key,timeoutMs=1000)=>
    f.application.call('operate_block',{intent:'wake',roleRef,timeoutMs},request(key));
  const wait={intent:'duration',durationMs:500,roleRef:a};
  await assert.rejects(f.application.call('operate_block',{intent:'wake'},request('role')),{code:'roleRequired'});
  const job=await f.application.call('wait_for',wait,request('wait'));
  assert.equal(job.kind,'accepted');
  await assert.rejects(wake(a,'wait'),{code:'requestConflict'});
  const [first,again]=await Promise.all([wake(a,'up'),wake(a,'up')]);
  assert.deepEqual(first,{kind:'result',...wakeResult('alreadyAwake')});
  assert.deepEqual(first,again);
  assert.equal(f.game.bots[0].queue.list()[0].status,'running');
  assert.equal(f.application.getAcceptedOperation?.('up'),null);
  await assert.rejects(wake(b,'up'),{code:'requestConflict'});
  await assert.rejects(wake(a,'up',999),{code:'requestConflict'});
  await assert.rejects(f.application.call('wait_for',wait,request('up')),{code:'requestConflict'});
  await assert.rejects(f.application.call('send_chat',{intent:'send',roleRef:a,message:'早安'},request('up')),{code:'requestConflict'});
  const lost=/** @type {any} */(await wake(b,'lost'));
  assert.equal(lost.outcome,'unknown');assert.equal(lost.data.sentToServer,null);
  assert.equal(lost.error.retry,'inspect_first');assert.deepEqual(await wake(b,'lost'),lost);
  assert.deepEqual(calls,[1,1]);
});

test('聊天键在分派前归属单个角色并与排队动作互斥，同键并发、重放和未决结果都不再次发送',async t=>{
  const f=await fixture();t.after(f.close);
  const counts=[0,0];
  for(const [index,bot] of f.game.bots.entries()){
    Object.assign(bot,{chatControl:{async send(/** @type {import('../src/contracts/chat.js').ChatRequest} */ input){
      counts[index]++;
      return chatResult(input.message==='迟到'?'echoUnconfirmed':null,input.confirmEcho);
    }}});
  }
  const [a,b]=f.roles.map((/** @type {any} */ role)=>role.roleRef);
  const signal=new AbortController().signal;
  /** @param {string} roleRef @param {string} requestKey @param {string} [message] @param {boolean} [confirmEcho] */
  const send=(roleRef,requestKey,message='粮食',confirmEcho=true)=>f.application.call('send_chat',
    {intent:'send',message,roleRef,confirmEcho},{requestKey,signal});
  /** @param {string} roleRef @param {string} requestKey */
  const enqueue=(roleRef,requestKey)=>f.application.call('wait_for',{intent:'duration',durationMs:100,roleRef},{requestKey,signal});
  const first=send(a,'shared'),repeat=send(a,'shared');
  const conflicts=[send(b,'shared'),send(a,'shared','石头'),send(a,'shared','粮食',false),enqueue(b,'shared')];
  await Promise.all(conflicts.map(attempt=>assert.rejects(attempt,{code:'requestConflict'})));
  const receipt=await first;
  assert.deepEqual(receipt,{kind:'result',...chatResult(null,true)});
  assert.deepEqual(await repeat,receipt);
  assert.deepEqual(await send(a,'shared'),receipt);
  await assert.rejects(send(b,'shared'),{code:'requestConflict'});
  assert.equal(f.application.getAcceptedOperation?.('shared'),null);
  assert.deepEqual(counts,[1,0]);
  const pending=enqueue(a,'wait');
  await assert.rejects(send(b,'wait'),{code:'requestConflict'});
  await pending;
  await assert.rejects(send(b,'wait'),{code:'requestConflict'});
  const lost=await send(b,'unconfirmed','迟到');
  assert.equal(/** @type {any} */(lost).outcome,'unknown');
  assert.deepEqual(await send(b,'unconfirmed','迟到'),lost);
  await assert.rejects(send(a,'unconfirmed','迟到'),{code:'requestConflict'});
  assert.deepEqual(counts,[1,1]);
});

test('应用端口级：同一动作请求并发指定不同Bot，只能由原Bot接纳', async t => {
  const f = await fixture(); t.after(f.close);
  const calls = f.roles.map((/** @type {any} */ role) => f.application.call('wait_for', { intent: 'duration', durationMs: 500, timeoutMs: 1000, roleRef: role.roleRef },
    { requestKey: 'same-action', signal: new AbortController().signal }));
  const results = await Promise.allSettled(calls);
  assert.equal(results[0].status, 'fulfilled'); assert.equal(results[1].status, 'rejected');
  if (results[1].status === 'rejected') assert.equal(results[1].reason.code, 'requestConflict');
  assert.equal(f.game.bots[0].queue.list().length, 1); assert.equal(f.game.bots[1].queue.list().length, 0);
});

test('应用端口级：受理后的传输取消只发往原worker授权，不广播到其他Bot', async t => {
  const f = await fixture(); t.after(f.close);
  for (const role of f.roles) await f.application.call('wait_for', { intent: 'duration', durationMs: 500, timeoutMs: 1000, roleRef: role.roleRef },
    { requestKey: role.name + '-action', signal: new AbortController().signal });
  await until(() => f.game.bots.every(bot => bot.queue.list()[0]?.status === 'running'));
  assert.equal(f.application.cancelRequest('A-action'), true);
  await until(() => f.game.bots[0].queue.list()[0]?.status === 'cancelled');
  assert.deepEqual(f.workers[0].cancellations, ['A-action']); assert.deepEqual(f.workers[1].cancellations, []);
  assert.equal(f.game.bots[1].queue.list()[0].status, 'running');
});

test('实际玩家application关闭仅收敛自己受理的动作，同Bot其他应用继续执行', async t => {
  const game = playerApplicationFixture({ defaultBot: null }); t.after(game.close);
  const first = createPlayerApplication({ bots: [game.bots[0]], allowedBotNames: ['A'], defaultBotName: 'A', maxTimeoutMs: 1000 });
  const other = createPlayerApplication({ bots: [game.bots[0]], allowedBotNames: ['A'], defaultBotName: 'A', maxTimeoutMs: 1000 });
  const invoke = (/** @type {typeof first} */ app) => app.call('wait_for', { intent: 'duration', durationMs: 500, timeoutMs: 1000 }, { requestKey: 'same-local-key', signal: new AbortController().signal });
  const before = await invoke(first), retained = await invoke(other); assert.equal(before.kind, 'accepted'); assert.equal(retained.kind, 'accepted');
  const owned = /** @type {any} */ (first); assert.equal(typeof owned.dispose, 'function');
  const pending = owned.dispose(); assert.equal(owned.dispose(), pending); assert.equal((await pending).status, 'closed');
  await until(() => game.bots[0].queue.list()[1]?.status === 'running');
  assert.equal(game.bots[0].queue.list()[0].status, 'cancelled'); assert.equal(game.bots[0].queue.list()[1].status, 'running');
  await assert.rejects(invoke(first), error => error instanceof PlayerToolError && error.code === 'invalidRequest');
  const observed = await other.call('inspect_operations', { intent: 'list' }, { requestKey: 'other-read', signal: new AbortController().signal });
  assert.equal(observed.kind, 'result');
});

test('应用关闭在真实队列接纳计时器装配时重入，迟到句柄也须释放', async t => {
  const clock = new FakeClock(), schedule = clock.scheduleAt.bind(clock);
  /** @type {(()=>void)|null} */ let hook = null;
  clock.scheduleAt = (deadline, callback) => { const cancel = schedule(deadline, callback); const current = hook; hook = null; current?.(); return cancel; };
  const game = playerApplicationFixture({ clock }); t.after(game.close);
  /** @type {Promise<Readonly<{status:string}>>|null} */ let closing = null;
  hook = () => { closing = /** @type {any} */ (game.application).dispose(); };
  const outcome = game.application.call('wait_for', { intent: 'duration', durationMs: 500, timeoutMs: 1000 }, { requestKey: 'close-during-admission', signal: new AbortController().signal }).catch(error => error);
  assert.ok(closing); assert.equal((await /** @type {Promise<Readonly<{status:string}>>} */ (/** @type {unknown} */ (closing))).status, 'closed'); await outcome;
  assert.equal(game.bots[0].queue.list()[0].status, 'cancelled'); assert.equal(clock.pendingCount, 0);
});

test('接纳前读时钟重入只读查询，未进入queue的请求预登记仍须保留', async t => {
  const clock = new FakeClock(), read = clock.nowMonoMs.bind(clock), game = playerApplicationFixture({ clock }); t.after(game.close);
  /** @type {(()=>void)|null} */ let hook = null;
  clock.nowMonoMs = () => { const current = hook; hook = null; current?.(); return read(); };
  hook = () => { void game.application.call('get_game_context', { intent: 'roles' }, { requestKey: 'reentrant-read', signal: new AbortController().signal }).catch(() => {}); };
  const result = await game.application.call('wait_for', { intent: 'duration', durationMs: 500 }, { requestKey: 'admitting', signal: new AbortController().signal });
  assert.equal(result.kind, 'accepted'); assert.deepEqual(game.application.getAcceptedOperation('admitting'), result.operation);
  assert.equal(game.application.cancelRequest('admitting'), true);
  assert.equal((await game.application.dispose()).status, 'closed');
  assert.equal(game.bots[0].queue.list().length, 1); assert.equal(clock.pendingCount, 0);
});

test('真实queue接纳读时钟重入关闭后，不得插入dispose快照以外的新job', async t => {
  const clock = new FakeClock(), read = clock.nowMonoMs.bind(clock), game = playerApplicationFixture({ clock }), queue = game.bots[0].queue;
  t.after(async () => { queue.invalidate('testCleanup'); await game.close(); });
  let armed = true;
  clock.nowMonoMs = () => { if (armed) { armed = false; void queue.dispose(); } return read(); };
  assert.throws(() => queue.enqueue({ requestRef: 'after-close', fingerprint: 'a'.repeat(64), scope: game.bots[0].actionAuthorization, budgetMs: 1000, execute: () => null }),
    error => error instanceof ActionQueueError && error.code === 'disposed');
  assert.equal(queue.inspect().retained, 0); assert.equal(clock.pendingCount, 0);
});

test('真实queue接纳读时钟重入并占满容量，外层不能超额插入', async t => {
  const clock = new FakeClock(), read = clock.nowMonoMs.bind(clock), game = playerApplicationFixture({ clock }), queue = game.bots[0].queue; t.after(game.close);
  let armed = true;
  const submit = (/** @type {string} */ requestRef) => queue.enqueue({ requestRef, fingerprint: 'a'.repeat(64), scope: game.bots[0].actionAuthorization, budgetMs: 1000, execute: () => null });
  clock.nowMonoMs = () => { if (armed) { armed = false; for (let i = 0; i < 3; i++) submit('inside-' + i); } return read(); };
  assert.throws(() => submit('outside'), error => error instanceof ActionQueueError && error.code === 'queueCapacity');
  assert.equal(queue.inspect().pending.length, 3); assert.equal(queue.inspect().retained, 3);
});

for (const kind of ['throw', 'thenable']) test('应用接纳期间关闭，迟到取消器' + kind + '不能丢掉未释放证据或报closed', async t => {
  const clock = new FakeClock(), schedule = clock.scheduleAt.bind(clock);
  /** @type {(()=>void)[]} */ const cleanup = [];
  /** @type {(()=>void)|null} */ let hook = null;
  clock.scheduleAt = (deadline, callback) => {
    const release = schedule(deadline, callback); cleanup.push(release); const current = hook; hook = null;
    if (!current) return release;
    current();
    return () => {
      if (kind === 'throw') throw new Error('synthetic late cancellation failure');
      return /** @type {void} */ (/** @type {unknown} */ (Promise.resolve()));
    };
  };
  const game = playerApplicationFixture({ clock });
  t.after(async () => { await game.close(); for (const release of cleanup) release(); });
  /** @type {Promise<Readonly<{status:string}>>|null} */ let closing = null;
  hook = () => { closing = game.application.dispose(); };
  const outcome = game.application.call('wait_for', { intent: 'duration', durationMs: 500 }, { requestKey: 'late-' + kind, signal: new AbortController().signal }).catch(error => error);
  assert.ok(closing); const result = await /** @type {Promise<Readonly<{status:string}>>} */ (/** @type {unknown} */ (closing)); await outcome;
  assert.equal(result.status, 'failed'); assert.equal(game.bots[0].queue.inspect().blocked, true);
  assert.equal(game.bots[0].queue.list().length, 1); assert.equal(game.bots[0].queue.list()[0].status, 'isolated'); assert.ok(clock.pendingCount > 0);
});

test('尚未执行的真实queued job取消句柄失败，应用关闭仍须保留failed', async t => {
  const clock = new FakeClock(), schedule = clock.scheduleAt.bind(clock);
  /** @type {(()=>void)[]} */ const cleanup = []; let armed = true;
  clock.scheduleAt = (deadline, callback) => {
    const release = schedule(deadline, callback); cleanup.push(release);
    if (!armed) return release; armed = false;
    return () => { throw new Error('synthetic queued cancellation failure'); };
  };
  const game = playerApplicationFixture({ clock });
  t.after(async () => { await game.close(); for (const release of cleanup) release(); });
  const call = game.application.call('wait_for', { intent: 'duration', durationMs: 500 }, { requestKey: 'queued-release', signal: new AbortController().signal }).catch(error => error);
  const closed = await game.application.dispose(); await call;
  assert.equal(closed.status, 'failed'); assert.equal(game.bots[0].queue.inspect().blocked, true);
  assert.equal(game.bots[0].queue.list()[0].status, 'isolated'); assert.ok(clock.pendingCount > 0);
});

test('应用端口级：真实queue明确未接纳不占用动作身份，其他Bot可用原key重试', async t => {
  const f = await fixture(); t.after(f.close); const bot = f.game.bots[0];
  const submit = (/** @type {string} */ requestRef) => bot.queue.enqueue({ requestRef, fingerprint: 'b'.repeat(64), scope: bot.actionAuthorization,
    budgetMs: 1000, execute: context => f.game.clock.waitUntil(500, context.signal) });
  submit('capacity-active'); await until(() => bot.queue.inspect().active?.status === 'running');
  for (let i = 0; i < 3; i++) submit('capacity-pending-' + i);
  const first = await f.application.call('wait_for', { intent: 'duration', durationMs: 500, roleRef: f.roles[0].roleRef },
    { requestKey: 'not-admitted', signal: new AbortController().signal }).catch(error => error);
  const second = await f.application.call('wait_for', { intent: 'duration', durationMs: 500, roleRef: f.roles[1].roleRef },
    { requestKey: 'not-admitted', signal: new AbortController().signal }).catch(error => error);
  assert.deepEqual({ firstRejected: first instanceof PlayerToolError, firstUncertain: first.uncertain,
    secondAccepted: second.kind === 'accepted', aRetained: bot.queue.list().length, bRetained: f.game.bots[1].queue.list().length },
    { firstRejected: true, firstUncertain: false, secondAccepted: true, aRetained: 4, bRetained: 1 });
});

for (const fail of [false, true]) test('真实queue取消器重入ack不能删除未发布终态或复用原ref ' + fail, async t => {
  const clock = new FakeClock(), schedule = clock.scheduleAt.bind(clock);
  /** @type {(()=>void)[]} */ const cleanup = [];
  let armed = true; /** @type {()=>void} */ let cancelHook = () => {};
  clock.scheduleAt = (deadline, callback) => {
    const release = schedule(deadline, callback); cleanup.push(release);
    if (!armed) return release; armed = false;
    return () => { cancelHook(); if (fail) throw new Error('synthetic acknowledgement reentry release failure'); release(); };
  };
  const game = playerApplicationFixture({ clock }), queue = game.bots[0].queue;
  t.after(async () => { await game.close(); for (const release of cleanup) release(); });
  const options = { requestRef: 'original', fingerprint: 'a'.repeat(64), scope: game.bots[0].actionAuthorization, budgetMs: 1000, execute: () => null };
  const job = queue.enqueue(options);
  /** @type {any} */ let observed = null;
  cancelHook = () => {
    const state = queue.get('original')?.status, acknowledged = queue.acknowledge('original'), duplicate = queue.enqueue(options);
    observed = { state, acknowledged, sameDone: duplicate.done === job.done };
  };
  queue.cancel('original'); await job.done;
  assert.deepEqual(observed, { state: 'queued', acknowledged: false, sameDone: true });
  assert.equal(queue.get('original'), job.snapshot()); assert.equal(queue.list().length, 1);
  if (fail) { assert.equal(job.snapshot().status, 'isolated'); assert.equal(queue.acknowledge('original'), false); assert.ok(queue.inspect().pendingTimers > 0); }
  else { assert.equal(job.snapshot().status, 'cancelled'); assert.equal(queue.acknowledge('original'), true); assert.equal(clock.pendingCount, 0); }
});

test('真实queue已发布isolated且计时器释放未核实，不能ack删除证据', async t => {
  const clock = new FakeClock(), schedule = clock.scheduleAt.bind(clock);
  /** @type {(()=>void)[]} */ const cleanup = []; let armed = true;
  clock.scheduleAt = (deadline, callback) => {
    const release = schedule(deadline, callback); cleanup.push(release);
    if (!armed) return release; armed = false; return () => { throw new Error('synthetic unresolved timer'); };
  };
  const game = playerApplicationFixture({ clock }), queue = game.bots[0].queue; t.after(async () => { await game.close(); for (const release of cleanup) release(); });
  const job = queue.enqueue({ requestRef: 'unreleased', fingerprint: 'b'.repeat(64), scope: game.bots[0].actionAuthorization, budgetMs: 1000, execute: () => null });
  queue.cancel('unreleased'); assert.equal((await job.done).status, 'isolated'); assert.ok(queue.inspect().pendingTimers > 0);
  assert.equal(queue.acknowledge('unreleased'), false); assert.equal(queue.get('unreleased'), job.snapshot());
});


for(const stage of ['unavailable','pending','refused','before','delivered','malformed']){
  test('聊天请求超时的原始不确定性只能由原请求的确切回执解除 '+stage,async t=>{
    const game=playerApplicationFixture({defaultBot:null});
    const base=workersFor(game)[0],original=base.invoke.bind(base);
    let submitted=0,queries=0;
    const worker={...base,
      /** @param {string} method @param {any} args @param {{grantRef?:string}} [options] */
      async invoke(method,args,options){
        if(method==='player.call'){
          submitted++;
          if(stage==='malformed')return {kind:'result',outcome:'achieved',data:{...chatResult(null,true).data,echo:'wrong'}};
          if(stage==='before')throw new WorkerChannelError('workerCapacity',false);
          throw new WorkerChannelError('workerRequestTimeout',true,'7');
        }
        if(method==='request.inspect'){
          assert.equal(args.requestId,'7');queries++;
          if(stage==='unavailable')throw new WorkerChannelError('workerCapacity',false);
          if(stage==='pending')return {status:'pending'};
          if(stage==='refused')return {status:'done',reply:{ok:false,error:{code:'workerCapacity',uncertain:false}}};
          return {status:'done',reply:{ok:true,data:{kind:'result',...chatResult(null,true)}}};
        }
        return original(method,args,options);
      }};
    const app=createWorkerPlayerApplication({workers:[worker],allowedBotNames:['A'],defaultBotName:'A',maxTimeoutMs:1000});
    t.after(async()=>{await app.dispose();await game.close();});
    const run=()=>app.call('send_chat',{intent:'send',message:'消息',confirmEcho:true},{requestKey:'same',signal:new AbortController().signal});
    const safe=stage==='before'||stage==='refused';
    for(let i=0;i<2;i++){
      if(stage==='delivered')assert.deepEqual(await run(),{kind:'result',...chatResult(null,true)});
      else await assert.rejects(run(),err=>err instanceof PlayerToolError&&err.uncertain===!safe&&
        err.code===(stage==='malformed'?'invalidResult':safe?'sessionUnavailable':'requestTimeout'));
    }
    assert.equal(submitted,safe?2:1);
    assert.equal(queries,stage==='before'||stage==='malformed'?0:stage==='refused'?2:1);
  });
}

test('Worker 返回的路线、放置与照明结果需要符合当前角色的实际目标、范围和筛选',async t=>{
  const game=playerApplicationFixture(),base=workersFor(game)[0],original=base.invoke.bind(base);
  const center={x:8,y:17,z:8},dimension='minecraft:overworld';
  const data={center,dimension,complete:true,nextCursor:null,reason:null};
  const target={...center,z:9},reference={position:{...target,y:16},block:'minecraft:stone',face:'up'};
  const placement={position:target,reference,distance:2,score:1/3};
  let reply=/** @type {object} */({...data,candidates:[placement]});
  const worker={...base,
    /** @param {string} method @param {any} args @param {{grantRef?:string}} [options] */
    async invoke(method,args,options){
      if(method==='player.call')return {kind:'result',outcome:'achieved',data:reply};
      return original(method,args,options);
    }};
  const application=createWorkerPlayerApplication({workers:[worker],allowedBotNames:['A'],defaultBotName:'A',maxTimeoutMs:1000});
  t.after(async()=>{await application.dispose();await game.close();});
  /** @param {object} input */
  const read=input=>application.call('observe_world',input,{requestKey:randomUUID(),signal:new AbortController().signal});
  const originalReply=reply,point={x:8.5,y:17,z:8.5};
  const preview={intent:'route_preview',...point};
  for(const mode of ['walk','water','water_only','wade','horse','rail','boat']){
    const args=mode==='walk'?preview:{...preview,mode};
    const plan={target:point,mode,route:[point],reason:null,terrainChanges:false,materials:[],distance:0.2};
    reply=plan;assert.equal((await read(args)).kind,'result');
    reply={...plan,route:null,reason:'not_synced'};assert.equal((await read(args)).kind,'result');
    for(const change of [{mode:mode==='horse'?'boat':'horse'},{distance:0.5},{target:{...point,x:9.5}},
      {route:[{...point,y:18}]},{route:[{...point,x:9.5}]}]){
      reply={...plan,...change};await assert.rejects(read(args),{code:'invalidResult'});
    }
    if(mode==='horse'){
      const above={...point,y:18,z:7};
      reply={...plan,route:[above,point]};assert.equal((await read(args)).kind,'result');
      for(const route of [[{...above,x:point.x+1},point],[{...above,z:1},point],
        [point,above,point],[above,{...point,y:16},point],[{...above,y:19},point]]){
        reply={...plan,route};await assert.rejects(read(args),{code:'invalidResult'});
      }
    }
    if(mode==='boat'||mode==='horse'||mode==='wade'){
      reply={...plan,route:[{...point,y:18},point]};
      await assert.rejects(read(args),{code:'invalidResult'});
    }
    if(mode==='water'||mode==='water_only'){
      for(const levels of [[17.5],[16],[23],[19,18]]){
        reply={...plan,route:[...levels.map(y=>({...point,y})),point]};
        await assert.rejects(read(args),{code:'invalidResult'});
      }
      for(const y of [17,19,22]){
        reply={...plan,route:[{...point,y,z:6.5},{...point,y,z:7.5},point]};
        assert.equal((await read(args)).kind,'result');
      }
    }
    if(mode==='walk'||mode==='rail'){
      reply={...plan,route:[{...point,y:mode==='walk'?17.5:18,z:7.5},point]};
      assert.equal((await read(args)).kind,'result');
    }
    if(mode==='rail'){
      reply={...plan,distance:2,route:[{...point,x:9.3}]};
      await assert.rejects(read({...args,distance:2}),{code:'invalidResult'});
    }
  }
  reply=originalReply;
  const query={intent:'build_preview',faceFilter:'up',maxVerticalDiff:0,radius:1};
  assert.equal((await read(query)).kind,'result');
  for(const fields of [{radius:0},{faceFilter:'down'},{reachDistance:1}]){
    await assert.rejects(read({...query,...fields}),{code:'invalidResult'});
  }
  reply={...data,candidates:[placement],dimension:'minecraft:the_end'};
  await assert.rejects(read(query),{code:'invalidResult'});
  const positions=[[0,0],[0,-1],[-1,0],[1,0],[0,1],[-1,-1],[1,-1],[-1,1]];
  reply={...data,nextCursor:'second',complete:false,radius:3,estimatedTorches:7,
    columns:positions.map(([dx,dz])=>({x:center.x+dx,z:center.z+dz,complete:true,
      surfaces:[{y:17,blockLight:0,canPlace:!!(dx||dz),selected:!!(dx||dz)}]}))};
  const lighting={intent:'lighting_preview',radius:3,minDistanceBetweenTorches:1};
  assert.equal((await read(lighting)).kind,'result');
  for(const fields of [{radius:4},{minDistanceBetweenTorches:2},{cursor:'second'}]){
    await assert.rejects(read({...lighting,...fields}),{code:'invalidResult'});
  }
});

test('目标识别在 Worker 返回边界重新核对候选物种、范围、名称、中心和选择方式',async t=>{
  const game=playerApplicationFixture(),base=workersFor(game)[0],original=base.invoke.bind(base);
  const center={x:8,y:17,z:8};
  const cow={entityRef:'a',category:'mob',species:'minecraft:cow',item:null,name:'Moss',position:{...center,x:9}};
  const second={...cow,entityRef:'b',position:{...center,x:10}};
  const tile={position:center,block:'minecraft:stone',face:'north'};
  const visible={resolution:'resolved',radius:4,dimension:'minecraft:overworld',center,candidates:[cow],reason:null};
  let reply=/** @type {object} */(visible);
  const worker={...base,
    /** @param {string} method @param {any} args @param {{grantRef?:string}} [options] */
    async invoke(method,args,options){
      if(method==='player.call')return {kind:'result',outcome:'achieved',data:reply};
      return original(method,args,options);
    }};
  const application=createWorkerPlayerApplication({workers:[worker],allowedBotNames:['A'],defaultBotName:'A',maxTimeoutMs:1000});
  t.after(async()=>{await application.dispose();await game.close();});
  /** @param {object} input @param {object} [changes] */
  const read=(input,changes={})=>{
    reply={...visible,...changes};
    return application.call('observe_world',{intent:'resolve',...input},{requestKey:randomUUID(),signal:new AbortController().signal});
  };
  const query={species:'cow',name:'Moss',radius:4},block={block:'stone',...center};
  assert.equal((await read(query)).kind,'result');
  assert.equal((await read(block,{radius:0,candidates:[tile]})).kind,'result');
  const invalid={code:'invalidResult'};
  await assert.rejects(read(query,{candidates:[{...cow,name:'Fern'}]}),invalid);
  await assert.rejects(read(query,{candidates:[{...cow,species:'minecraft:sheep'}]}),invalid);
  await assert.rejects(read(query,{candidates:[{...cow,position:{...center,x:13}}]}),invalid);
  await assert.rejects(read(query,{candidates:[tile]}),invalid);
  await assert.rejects(read(query,{radius:5}),invalid);
  await assert.rejects(read(query,{dimension:'minecraft:the_nether'}),invalid);
  await assert.rejects(read(query,{resolution:'ambiguous',candidates:[second,cow]}),invalid);
  await assert.rejects(read({...query,nearest:true},{resolution:'ambiguous',candidates:[cow,second]}),invalid);
  await assert.rejects(read(block,{radius:0}),invalid);
  await assert.rejects(read(block,{radius:0,candidates:[{...tile,block:'minecraft:dirt'}]}),invalid);
  const other={...center,z:7};
  await assert.rejects(read(block,{center:other,radius:0,candidates:[{...tile,position:other}]}),invalid);
});

test('玩家worker绑定明确未接纳后原会话可重试，不缓存失败Promise', async t => {
  const game = playerApplicationFixture({ defaultBot: null });
  const base = workersFor(game)[0], original = base.invoke.bind(base); let opens = 0;
  const worker = { ...base,
    /** @param {string} method @param {any} args @param {{grantRef?:string}} [options] */
    async invoke(method, args, options) {
    if (method === 'player.open' && opens++ === 0) throw new WorkerChannelError('workerCapacity', false);
    return original(method, args, options);
  } };
  const application = createWorkerPlayerApplication({ workers: [worker], allowedBotNames: ['A'], defaultBotName: 'A', maxTimeoutMs: 1000 });
  t.after(async () => { await application.dispose(); await game.close(); });
  await assert.rejects(application.call('get_game_context', { intent: 'survival' }, { requestKey: 'first', signal: new AbortController().signal }),
    error => error instanceof PlayerToolError && error.code === 'sessionUnavailable' && !error.uncertain);
  const result = /** @type {any} */ (await application.call('get_game_context', { intent: 'survival' }, { requestKey: 'second', signal: new AbortController().signal }));
  assert.equal(result.kind, 'result'); assert.equal(opens, 2);
});

test('玩家worker绑定接纳结果未知时先恢复原请求，不重复创建application', async t => {
  const game = playerApplicationFixture({ defaultBot: null });
  const base = workersFor(game)[0], original = base.invoke.bind(base); let opens = 0, inspections = 0;
  /** @type {Record<string,any>|null} */ let openingArgs = null;
  const worker = { ...base,
    /** @param {string} method @param {any} args @param {{grantRef?:string}} [options] */
    async invoke(method, args, options) {
    if (method === 'player.open') {
      opens++; openingArgs = args;
      if (opens === 1) throw new WorkerChannelError('workerRequestTimeout', true, '77');
    }
    if (method === 'request.inspect' && args.requestId === '77') {
      inspections++; await original('player.open', openingArgs, options); return { status: 'done', reply: { ok: true, data: { opened: true } } };
    }
    return original(method, args, options);
  } };
  const application = createWorkerPlayerApplication({ workers: [worker], allowedBotNames: ['A'], defaultBotName: 'A', maxTimeoutMs: 1000 });
  t.after(async () => { await application.dispose(); await game.close(); });
  const result = /** @type {any} */ (await application.call('get_game_context', { intent: 'survival' }, { requestKey: 'recover', signal: new AbortController().signal }));
  assert.equal(result.kind, 'result'); assert.equal(opens, 1); assert.equal(inspections, 1);
});


test('worker玩家边界确认终态后同步释放主进程动作归属，同requestKey可安全复用', async t => {
  const f = await fixture(); t.after(f.close); const roleA = f.roles[0], roleB = f.roles[1];
  const first = /** @type {any} */ (await f.application.call('wait_for', { intent: 'duration', durationMs: 50, timeoutMs: 100, roleRef: roleA.roleRef },
    { requestKey: 'reusable-action-key', signal: new AbortController().signal }));
  for (let i = 0; i < 40; i++) await Promise.resolve();
  f.clock.advanceTo(50); for (let i = 0; i < 80; i++) await Promise.resolve();
  const acknowledged = /** @type {any} */ (await f.application.call('inspect_operations', { intent: 'status', operationRef: first.operation.ref, acknowledgeTerminal: true, roleRef: roleA.roleRef },
    { requestKey: 'ack-worker-terminal', signal: new AbortController().signal }));
  assert.equal(acknowledged.data.acknowledged, true); assert.equal(acknowledged.data.operation.state, 'completed');
  const second = /** @type {any} */ (await f.application.call('wait_for', { intent: 'duration', durationMs: 20, timeoutMs: 100, roleRef: roleB.roleRef },
    { requestKey: 'reusable-action-key', signal: new AbortController().signal }));
  assert.equal(second.kind, 'accepted'); assert.notEqual(second.operation.ref, first.operation.ref);
});
