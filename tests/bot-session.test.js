import test from 'node:test';
import assert from 'node:assert/strict';
import { createBotSession } from '../src/sessions/botSession.js';
import { FakeClock } from './helpers/fakeClock.js';

/** @param {{hangingClose?:boolean,throwingClose?:boolean,throwingEvents?:boolean,requestRespawn?:NonNullable<import('../src/contracts/connection.js').Connection['requestRespawn']>}} [options] */
function fixture({hangingClose=false,throwingClose=false,throwingEvents=false,requestRespawn}={}) {
  const clock=new FakeClock();
  /** @type {Parameters<import('../src/sessions/botSession.js').ConnectionDriver['createConnection']>[0][]} */
  const calls=[];
  /** @type {string[]} */
  const events=[];
  /** @type {number[]} */
  const closeDeadlines=[];let closed=0;let stopped=0;
  const session=createBotSession({sessionRef:'fixture',clock,connectionKey:'endpoint',connectTimeoutMs:100,cleanupTimeoutMs:20,
    driver:{createConnection:(options)=>{calls.push(options);return {start(){},...(requestRespawn?{requestRespawn}:{}),close:/** @param {number} deadlineMonoMs */(deadlineMonoMs)=>{closeDeadlines.push(deadlineMonoMs);closed++;if(throwingClose) throw new Error('close');if(hangingClose)return new Promise(()=>{});}};}},
    eventSink:event=>{events.push(event.type);if(throwingEvents)throw new Error('events');},onHostStop:()=>stopped++});
  /** @param {number} [index] @param {Partial<import('../src/sessions/botSession.js').ReadyEvent>} [change] */
  const ready=(index=calls.length-1,change={})=>calls[index].onReady({dimensionEpoch:session.inspect().dimensionEpoch,executionGeneration:session.inspect().executionGeneration,dimensionRef:'overworld',synchronized:{rules:true,world:true,player:true,position:true,inventory:true},...change});
  return {clock,session,calls,ready,events,closeDeadlines,get closed(){return closed;},get stopped(){return stopped;}};
}

const flush=async()=>{for(let i=0;i<12;i++)await Promise.resolve();};

test('连接范围在同一状态复用不可变快照，状态及配置改变后签发新范围',async()=>{
  const f=fixture();f.session.connect();
  const port=f.calls[0].sessionPort,initial=port.read();assert.ok(initial);
  assert.ok(Object.isFrozen(initial));assert.equal(port.read(),initial);
  const configured=port.beginConfiguration({configurationEpoch:1,initial:true});assert.ok(configured);
  assert.notEqual(configured,initial);assert.equal(configured.configurationEpoch,1);assert.equal(port.read(),configured);
  f.ready();const ready=port.read();assert.ok(ready);
  assert.notEqual(ready,configured);assert.equal(ready.state,'ready');assert.equal(port.read(),ready);
  f.session.correctPosition();assert.notEqual(port.read(),ready);
  f.session.disconnect();assert.equal(port.read(),null);
  await f.session.whenClosed();await f.session.dispose();
  assert.equal(initial.configurationEpoch,0);assert.equal(configured.state,'synchronizing');
});

test('远端断开已按时收尾，超过原期限后dispose仍成功且不重复关闭连接', async()=>{
  const f=fixture();
  f.session.connect();f.ready();f.calls[0].onDisconnect();
  assert.equal((await f.session.whenClosed())?.status,'settled');
  await flush();f.clock.advanceTo(100);
  const result=await f.session.dispose();
  assert.equal(result.status,'settled');
  assert.deepEqual(result.issues,[]);assert.deepEqual(result.pending,[]);
  assert.equal(f.session.inspect().isolated,false);
  assert.equal(f.closed,1);assert.equal(f.stopped,0);assert.equal(f.clock.pendingCount,0);
});

test('K04 会话实例隔离，重复连接与不同配置不会创建第二连接',async()=>{
  const a=fixture();const b=fixture();assert.equal(a.session.connect().status,'accepted');b.session.connect();
  a.ready();assert.equal(a.session.inspect().state,'ready');assert.equal(b.session.inspect().state,'connecting');
  assert.equal(a.session.connect().status,'accepted');assert.equal(a.session.connect('other').status,'conflict');assert.equal(a.calls.length,1);
  a.session.disconnect();await a.session.whenClosed();await flush();assert.equal(a.closed,1);assert.equal(b.closed,0);assert.equal(a.session.inspect().state,'idle');
  await a.session.dispose();await b.session.dispose();assert.equal(a.clock.pendingCount,0);assert.equal(b.clock.pendingCount,0);
});

test('K05 迟到ready/断线不能改变新连接或新维度，同步完整后才就绪',async()=>{
  const f=fixture();f.session.connect();const old=f.calls[0];
  f.ready(0,{synchronized:{rules:false,world:true,player:true,position:true,inventory:true}});assert.equal(f.session.inspect().state,'connecting');
  f.session.disconnect();await f.session.whenClosed();await flush();f.session.connect();
  old.onReady({dimensionEpoch:old.initialDimensionEpoch,executionGeneration:old.initialExecutionGeneration,dimensionRef:'overworld',synchronized:{rules:true,world:true,player:true,position:true,inventory:true}});
  old.onDisconnect();assert.equal(f.session.inspect().state,'connecting');f.ready();
  const previous=f.session.inspect();f.session.changeDimension('nether','dimensionChange');
  f.calls[1].onReady({dimensionEpoch:previous.dimensionEpoch,executionGeneration:previous.executionGeneration,dimensionRef:'overworld',synchronized:{rules:true,world:true,player:true,position:true,inventory:true}});
  assert.equal(f.session.inspect().state,'synchronizing');f.ready(1,{dimensionRef:'nether'});assert.equal(f.session.inspect().state,'ready');
  const g=f.session.inspect().executionGeneration;f.session.correctPosition();assert.equal(f.session.inspect().executionGeneration,g+1);
  await f.session.dispose();
});

test('连接和维度重同步采用各自固定期限，死亡与配置重入同步阻断',async()=>{
  const f=fixture();f.session.connect();f.ready();f.clock.advanceTo(1000);
  assert.equal(f.session.pauseSynchronization('death'),true);assert.equal(f.session.inspect().state,'waitingRespawn');
  f.session.changeDimension('overworld','respawn');f.ready();assert.equal(f.session.inspect().state,'ready');
  f.session.pauseSynchronization('configuration');f.ready();assert.equal(f.session.inspect().state,'ready');
  await f.session.dispose();
  const timeout=fixture();timeout.session.connect();timeout.clock.advanceTo(100);await flush();assert.equal(timeout.session.inspect().state,'idle');assert.equal(timeout.closed,1);
  await timeout.session.dispose();
});

test('K18 关闭挂起在首次期限隔离，迟到ready不可恢复，宿主请求一次',async()=>{
  const f=fixture({hangingClose:true});f.session.connect();f.ready();f.session.disconnect();f.clock.advanceTo(10);f.session.disconnect();
  const disposing=f.session.dispose();assert.equal(f.session.dispose(),disposing);f.clock.advanceTo(20);const result=await disposing;await flush();
  assert.equal(result.status,'timeout');assert.equal(f.session.inspect().state,'disposed');assert.equal(f.session.inspect().isolated,true);assert.equal(f.closed,1);assert.equal(f.stopped,1);assert.deepEqual(f.closeDeadlines,[20]);
  f.ready();assert.equal(f.session.inspect().state,'disposed');assert.equal(f.session.connect().status,'rejected');assert.equal(f.clock.pendingCount,0);
});

test('K19 重复关闭与事件异常不阻止释放，disposed永久拒绝重连',async()=>{
  const f=fixture({throwingEvents:true});f.session.connect();f.ready();f.session.disconnect();const p=f.session.dispose();
  assert.equal(f.session.dispose(),p);await p;await flush();assert.equal(f.closed,1);assert.equal(f.clock.pendingCount,0);assert.equal(f.session.inspect().state,'disposed');
  f.ready();f.calls[0].onDisconnect();assert.equal(f.session.inspect().state,'disposed');assert.equal(f.session.connect().status,'rejected');
  const broken=fixture({throwingClose:true});broken.session.connect();broken.ready();const r=await broken.session.dispose();await flush();assert.equal(r.pending.length,1);assert.equal(broken.session.inspect().isolated,true);assert.deepEqual(broken.closeDeadlines,[20]);
});

test('构造中同步断线会关闭返回的连接，连接事件中dispose不继续start',async()=>{
  const clock=new FakeClock();let starts=0;let closes=0;
  const s=createBotSession({sessionRef:'reentrant',clock,connectionKey:'a',connectTimeoutMs:100,cleanupTimeoutMs:20,driver:{createConnection:options=>{options.onDisconnect();return {start:()=>{starts++;},close:()=>{closes++;}};}}});
  assert.equal(s.connect().status,'rejected');await s.whenClosed();await flush();assert.equal(starts,0);assert.equal(closes,1);await s.dispose();
  let starts2=0;let closes2=0;
  const second=createBotSession({sessionRef:'events',clock,connectionKey:'a',connectTimeoutMs:100,cleanupTimeoutMs:20,driver:{createConnection:()=>({start:()=>{starts2++;},close:()=>{closes2++;}})},eventSink:event=>{if(event.type==='connecting')void second.dispose();}});
  assert.equal(second.connect().status,'rejected');await second.dispose();assert.equal(starts2,0);assert.equal(closes2,1);assert.equal(clock.pendingCount,0);
});

test('空会话dispose及连接失效回调重入均复用首次关闭Promise',async()=>{
  const f=fixture();
  /** @type {ReturnType<typeof f.session.dispose>|null} */
  let nested=null;f.session.subscribeInvalidation(()=>{nested=f.session.dispose();});
  const p=f.session.dispose();assert.equal(nested,p);await p;assert.equal(f.session.inspect().state,'disposed');
  const g=fixture();g.session.subscribeInvalidation(()=>{void g.session.dispose();});
  assert.equal(g.session.connect().status,'rejected');await g.session.dispose();assert.equal(g.calls.length,0);
});

test('首清理期限在失效与 abort 回调前锁定，推进时钟不改变 close 实参', async t => {
  for (const mode of ['disconnect', 'dispose', 'isolate']) {
    await t.test(mode, async st => {
      const f=fixture(); st.after(async()=>{await f.session.dispose();assert.equal(f.clock.pendingCount,0);});
      f.session.connect();f.ready();f.clock.advanceTo(5);
      const call=f.calls[0];assert.equal(call.getCleanupDeadlineMonoMs?.(),null);
      /** @type {(number|null|undefined)[]} */const observed=[];
      f.session.subscribeInvalidation((_snapshot,reason)=>{
        if(reason===(mode==='disconnect'?'manual':mode==='dispose'?'disposed':'quarantine')) {
          observed.push(call.getCleanupDeadlineMonoMs?.());f.clock.advanceTo(12);
          assert.equal(f.session.connect().status,mode==='disconnect'?'conflict':'rejected');
        }
      });
      call.context.signal.addEventListener('abort',()=>{observed.push(call.getCleanupDeadlineMonoMs?.());f.clock.advanceTo(15);},{once:true});
      if(mode==='disconnect')f.session.disconnect('manual');
      else if(mode==='dispose')void f.session.dispose();
      else f.session.isolate('quarantine');
      await f.session.whenClosed();await flush();
      assert.ok(observed.length>=2);assert.ok(observed.every(deadline=>deadline===25));
      assert.deepEqual(f.closeDeadlines,[25]);assert.equal(f.closed,1);
      assert.equal(call.getCleanupDeadlineMonoMs?.(),25);
    });
  }
});

test('失效回调已推进到首期限仍请求一次 close，超时结果保持隔离',async t=>{
  const f=fixture();t.after(async()=>{await f.session.dispose();assert.equal(f.clock.pendingCount,0);});
  f.session.connect();f.ready();
  f.session.subscribeInvalidation((_snapshot,reason)=>{if(reason==='expireDuringInvalidation')f.clock.advanceTo(20);});
  f.session.disconnect('expireDuringInvalidation');const result=await f.session.whenClosed();await flush();
  assert.equal(result?.status,'timeout');assert.equal(f.session.inspect().isolated,true);
  assert.deepEqual(f.closeDeadlines,[20]);assert.equal(f.closed,1);assert.equal(f.stopped,1);
  f.session.disconnect();await f.session.dispose();assert.equal(f.closed,1);
});

test('构造中断线、dispose 或隔离后超过首期限，返回的连接仍仅关闭一次',async t=>{
  for(const mode of ['disconnect','dispose','isolate']) {
    await t.test(mode,async st=>{
      const clock=new FakeClock(5);let starts=0;let closes=0;
      /** @type {number[]} */const deadlines=[];
      /** @type {(number|null|undefined)[]} */const observed=[];
      const session=createBotSession({sessionRef:'construction-'+mode,clock,connectionKey:'endpoint',connectTimeoutMs:100,cleanupTimeoutMs:20,
        driver:{createConnection:options=>{
          assert.equal(options.getCleanupDeadlineMonoMs?.(),null);
          options.context.signal.addEventListener('abort',()=>{observed.push(options.getCleanupDeadlineMonoMs?.());clock.advanceTo(12);},{once:true});
          if(mode==='disconnect')options.onDisconnect();
          else if(mode==='dispose')void session.dispose();
          else session.isolate('constructIsolation');
          observed.push(options.getCleanupDeadlineMonoMs?.());clock.advanceTo(30);
          return {start:()=>{starts++;},close:/** @param {number} deadline */(deadline)=>{closes++;deadlines.push(deadline);}};
        }}});
      st.after(async()=>{await session.dispose();assert.equal(clock.pendingCount,0);});
      assert.equal(session.connect().status,'rejected');await session.whenClosed();await flush();
      assert.equal(starts,0);assert.equal(closes,1);assert.deepEqual(deadlines,[25]);
      assert.ok(observed.every(deadline=>deadline===25));assert.equal(session.inspect().isolated,true);
      await session.dispose();assert.equal(closes,1);
    });
  }
});

test('关闭回调重入 disconnect 与 dispose 复用关闭请求和原期限',async()=>{
  const clock=new FakeClock();
  /** @type {number[]} */
  const deadlines=[];
  /** @type {ReturnType<ReturnType<typeof createBotSession>['dispose']>|null} */let nested=null;
  const session=createBotSession({sessionRef:'close-reentry',clock,connectionKey:'endpoint',connectTimeoutMs:100,cleanupTimeoutMs:20,
    driver:{createConnection:()=>({start:()=>{},close:/** @param {number} deadline */(deadline)=>{
      deadlines.push(deadline);clock.advanceTo(5);session.disconnect('nested');nested=session.dispose();clock.advanceTo(9);
    }})}});
  session.connect();session.disconnect();await session.whenClosed();await flush();
  assert.ok(nested);assert.equal(session.dispose(),nested);await nested;
  assert.deepEqual(deadlines,[20]);assert.equal(session.inspect().state,'disposed');assert.equal(session.inspect().isolated,false);assert.equal(clock.pendingCount,0);
});

test('构造返回后的关闭抛错与挂起均保留首期限并隔离，重复关闭不增加调用',async t=>{
  for(const mode of ['throw','hang']) {
    await t.test(mode,async()=>{
      const clock=new FakeClock(2);
      /** @type {number[]} */
      const deadlines=[];
      const session=createBotSession({sessionRef:'close-failure-'+mode,clock,connectionKey:'endpoint',connectTimeoutMs:100,cleanupTimeoutMs:20,
        driver:{createConnection:()=>({start:()=>{},close:/** @param {number} deadline */(deadline)=>{
          deadlines.push(deadline);clock.advanceTo(7);session.disconnect('repeat');
          if(mode==='throw')throw new Error('connection close failed');
          return new Promise(()=>{});
        }})}});
      session.connect();session.disconnect();await flush();clock.advanceTo(10);
      const disposal=session.dispose();assert.equal(session.dispose(),disposal);
      if(mode==='hang')clock.advanceTo(22);
      const result=await disposal;await flush();
      assert.deepEqual(deadlines,[22]);assert.equal(session.inspect().isolated,true);
      assert.ok(result.pending.length>0);assert.equal(result.status,mode==='hang'?'timeout':'settled');
      assert.equal(clock.pendingCount,0);
    });
  }
});

test('每连接的首期限读取端口不会因后续连接重置而串线',async()=>{
  const f=fixture();f.session.connect();f.ready();const first=f.calls[0];
  f.clock.advanceTo(5);f.session.disconnect();await f.session.whenClosed();await flush();
  assert.equal(first.getCleanupDeadlineMonoMs?.(),25);
  f.clock.advanceTo(8);f.session.connect();f.ready();const second=f.calls[1];
  assert.equal(second.getCleanupDeadlineMonoMs?.(),null);assert.equal(first.getCleanupDeadlineMonoMs?.(),25);
  f.clock.advanceTo(10);f.session.disconnect();await f.session.whenClosed();await flush();
  assert.equal(second.getCleanupDeadlineMonoMs?.(),30);assert.equal(first.getCleanupDeadlineMonoMs?.(),25);
  assert.deepEqual(f.closeDeadlines,[25,30]);await f.session.dispose();assert.equal(f.clock.pendingCount,0);
});

test('计时器取消抛错或返回异步结果仍建立关闭屏障并隔离',async t=>{
  for(const mode of ['throw','async']) {
    await t.test(mode,async()=>{
      const f=fixture();const schedule=f.clock.scheduleAt.bind(f.clock);
      let first=true;
      f.clock.scheduleAt=(deadline,callback)=>{
        const cancel=schedule(deadline,callback);
        if(!first)return cancel;first=false;
        return /** @type {()=>void} */(/** @type {unknown} */(()=>{cancel();if(mode==='throw')throw new Error('timer release failed');return Promise.reject(new Error('asynchronous release'));}));
      };
      f.session.connect();
      assert.doesNotThrow(()=>f.session.disconnect('manual'));
      const closed=f.session.whenClosed();assert.ok(closed);await closed;await flush();
      assert.equal(f.session.inspect().isolated,true);assert.equal(f.stopped,1);assert.equal(f.closed,1);
      assert.deepEqual(f.closeDeadlines,[20]);assert.equal(f.clock.pendingCount,0);
      f.session.disconnect('repeat');await f.session.dispose();assert.equal(f.closed,1);assert.equal(f.stopped,1);
    });
  }
});

test('就绪计时器清理失败不能发布ready，物理连接仍关闭一次',async()=>{
  const f=fixture();const schedule=f.clock.scheduleAt.bind(f.clock);let first=true;
  f.clock.scheduleAt=(deadline,callback)=>{
    const cancel=schedule(deadline,callback);if(!first)return cancel;first=false;
    return ()=>{cancel();throw new Error('ready timer release failed');};
  };
  f.session.connect();assert.doesNotThrow(()=>f.ready());
  await f.session.whenClosed();await flush();
  assert.equal(f.events.includes('ready'),false);assert.equal(f.session.inspect().isolated,true);
  assert.equal(f.closed,1);assert.equal(f.stopped,1);await f.session.dispose();assert.equal(f.clock.pendingCount,0);
});

test('就绪计时取消中到达同步期限不能发布ready',async()=>{
  const f=fixture();const schedule=f.clock.scheduleAt.bind(f.clock);let first=true;
  f.clock.scheduleAt=(deadline,callback)=>{
    const cancel=schedule(deadline,callback);if(!first)return cancel;first=false;
    return ()=>{cancel();f.clock.advanceTo(100);};
  };
  f.session.connect();f.ready();await f.session.whenClosed();await flush();
  assert.equal(f.events.includes('ready'),false);assert.equal(f.session.inspect().state,'idle');
  assert.equal(f.closed,1);await f.session.dispose();assert.equal(f.clock.pendingCount,0);
});

test('就绪计时取消中维度重入拒绝旧ready并保留新维度计时',async()=>{
  const f=fixture();f.session.connect();f.ready();
  const schedule=f.clock.scheduleAt.bind(f.clock);let first=true;
  f.clock.scheduleAt=(deadline,callback)=>{
    const cancel=schedule(deadline,callback);if(!first)return cancel;first=false;
    return ()=>{cancel();f.session.changeDimension('nether','dimensionChange');};
  };
  f.session.pauseSynchronization('configuration');const old=f.session.inspect();const readyCount=f.events.filter(event=>event==='ready').length;
  f.calls[0].onReady({dimensionEpoch:old.dimensionEpoch,executionGeneration:old.executionGeneration,dimensionRef:'overworld',synchronized:{rules:true,world:true,player:true,position:true,inventory:true}});
  assert.equal(f.session.inspect().state,'synchronizing');assert.equal(f.session.inspect().dimensionRef,null);
  assert.equal(f.events.filter(event=>event==='ready').length,readyCount);assert.equal(f.clock.pendingCount,1);
  f.ready(0,{dimensionRef:'nether'});assert.equal(f.session.inspect().state,'ready');assert.equal(f.session.inspect().dimensionRef,'nether');
  await f.session.dispose();assert.equal(f.clock.pendingCount,0);
});

test('连接范围绑定首次世界，初始配置和login不重复分配世界代次',async t=>{
  const f=fixture();t.after(()=>f.session.dispose());f.session.connect();const port=f.calls[0].sessionPort,initial=f.session.inspect();
  assert.equal(port.read()?.configurationEpoch,0);
  assert.equal(port.beginConfiguration({configurationEpoch:1,initial:true})?.dimensionEpoch,initial.dimensionEpoch);
  assert.equal(port.bindWorld('minecraft:overworld')?.dimensionEpoch,initial.dimensionEpoch);
  assert.equal(port.bindWorld('minecraft:overworld')?.dimensionEpoch,initial.dimensionEpoch);
  assert.equal(port.bindWorld('minecraft:the_nether'),null);
  const generation=f.session.inspect().executionGeneration;
  assert.equal(port.correctPosition()?.executionGeneration,generation+1);
  f.ready(0,{dimensionRef:'minecraft:overworld'});assert.equal(f.session.inspect().state,'ready');assert.equal(f.clock.pendingCount,0);
});

test('同步中同世界重生和后置输入沿用原绝对期限，新ready后才建立下一期限',async t=>{
  const f=fixture();t.after(()=>f.session.dispose());f.session.connect();const port=f.calls[0].sessionPort;
  port.beginConfiguration({configurationEpoch:1,initial:true});port.bindWorld('minecraft:overworld');
  const first=f.session.inspect();f.clock.advanceTo(40);
  assert.equal(port.rebuildWorld('minecraft:overworld','respawn')?.dimensionEpoch,first.dimensionEpoch+1);
  f.clock.advanceTo(80);port.rebuildWorld('minecraft:overworld','respawn');port.correctPosition();
  assert.deepEqual([...f.clock.tasks.values()].map(task=>task.deadline),[100]);
  f.ready(0,{dimensionRef:'minecraft:overworld'});assert.equal(f.session.inspect().state,'ready');
  f.clock.advanceTo(1000);port.rebuildWorld('minecraft:overworld','respawn');
  f.clock.advanceTo(1075);port.rebuildWorld('minecraft:overworld','respawn');
  assert.deepEqual([...f.clock.tasks.values()].map(task=>task.deadline),[1100]);
  f.clock.advanceTo(1100);await f.session.whenClosed();await flush();assert.equal(f.session.inspect().state,'idle');assert.equal(f.closed,1);
});

test('play配置清除只递增一次，新login绑定清除代次，连续配置不延长期限',async t=>{
  const f=fixture();t.after(()=>f.session.dispose());f.session.connect();const port=f.calls[0].sessionPort;
  port.beginConfiguration({configurationEpoch:1,initial:true});port.bindWorld('minecraft:overworld');f.ready(0,{dimensionRef:'minecraft:overworld'});
  const before=f.session.inspect();f.clock.advanceTo(1000);
  const reset=port.beginConfiguration({configurationEpoch:2,initial:false});assert.ok(reset);
  assert.equal(reset.dimensionEpoch,before.dimensionEpoch+1);assert.equal(reset.executionGeneration,before.executionGeneration+1);assert.equal(reset.state,'synchronizing');
  assert.deepEqual(port.beginConfiguration({configurationEpoch:2,initial:false}),reset);
  assert.equal(port.beginConfiguration({configurationEpoch:2,initial:true}),null);
  assert.equal(port.beginConfiguration({configurationEpoch:4,initial:false}),null);
  assert.equal(port.bindWorld('minecraft:overworld')?.dimensionEpoch,reset.dimensionEpoch);
  f.clock.advanceTo(1070);const next=port.beginConfiguration({configurationEpoch:3,initial:false});
  assert.equal(next?.dimensionEpoch,reset.dimensionEpoch+1);port.bindWorld('minecraft:overworld');
  assert.deepEqual([...f.clock.tasks.values()].map(task=>task.deadline),[1100]);
  f.clock.advanceTo(1100);await f.session.whenClosed();await flush();assert.equal(f.closed,1);
});

test('新死亡允许新请求，已尝试写入或未知结果不会重发，明确未写才允许显式重试', async t=>{
  let calls=0;
  const f=fixture({requestRespawn:async request=>{
    assert.equal(request.isCurrent(),true);assert.equal(request.signal.aborted,false);
    calls++;return calls===1?'notWritten':calls===2?'uncertain':'written';
  }});t.after(()=>f.session.dispose());
  f.session.connect();f.ready();const port=f.calls[0].sessionPort;
  assert.equal(f.session.respawn().status,'not_applicable');
  port.awaitRespawn();f.session.respawn();f.session.respawn();
  assert.equal(calls,1);await flush();assert.equal(calls,1);assert.equal(f.session.inspect().state,'waitingRespawn');
  f.session.respawn();await flush();assert.equal(calls,2);assert.equal(f.session.inspect().state,'synchronizing');
  f.session.respawn();f.ready();assert.equal(calls,2);assert.equal(f.session.inspect().state,'synchronizing');
  assert.ok(port.rebuildWorld('minecraft:overworld','respawn'));f.ready(0,{dimensionRef:'minecraft:overworld'});
  assert.equal(f.session.inspect().state,'ready');
  port.awaitRespawn();f.session.respawn();await flush();assert.equal(calls,3);
});

test('死亡前的同步绝对期限已过时不提交重生写入',async t=>{
  let writes=0;const f=fixture({requestRespawn:async()=>{writes++;return 'written';}});
  t.after(()=>f.session.dispose());f.session.connect();f.clock.advanceTo(80);
  f.calls[0].sessionPort.awaitRespawn();f.clock.advanceTo(200);
  assert.equal(f.session.respawn().status,'rejected');assert.equal(writes,0);
  await f.session.whenClosed();assert.equal(f.session.inspect().state,'idle');
});

test('死亡等待无新期限，明确请求后重生和重复请求共用首次期限',async t=>{
  const f=fixture();t.after(()=>f.session.dispose());f.session.connect();const port=f.calls[0].sessionPort;
  port.beginConfiguration({configurationEpoch:1,initial:true});port.bindWorld('minecraft:overworld');f.ready(0,{dimensionRef:'minecraft:overworld'});
  f.clock.advanceTo(1000);const dead=port.awaitRespawn();assert.equal(dead?.state,'waitingRespawn');assert.equal(f.clock.pendingCount,0);
  f.clock.advanceTo(100000);assert.deepEqual(port.awaitRespawn(),dead);f.ready(0,{dimensionRef:'minecraft:overworld'});assert.equal(f.session.inspect().state,'waitingRespawn');
  const request=port.beginRespawnRequest();assert.equal(request?.state,'synchronizing');
  f.clock.advanceTo(100050);port.beginRespawnRequest();f.clock.advanceTo(100090);
  assert.equal(port.rebuildWorld('minecraft:overworld','respawn')?.dimensionEpoch,(dead?.dimensionEpoch??0)+1);
  assert.deepEqual([...f.clock.tasks.values()].map(task=>task.deadline),[100100]);
  f.clock.advanceTo(100100);await f.session.whenClosed();await flush();assert.equal(f.session.inspect().state,'idle');
});

test('已有同步期间死亡不续期，等待时不装定时器，过期后请求立即结束原连接',async t=>{
  const f=fixture();t.after(()=>f.session.dispose());f.session.connect();const port=f.calls[0].sessionPort;
  f.clock.advanceTo(80);assert.equal(port.awaitRespawn()?.state,'waitingRespawn');assert.equal(f.clock.pendingCount,0);
  f.clock.advanceTo(200);assert.equal(f.session.inspect().state,'waitingRespawn');
  assert.equal(port.beginRespawnRequest(),null);await f.session.whenClosed();await flush();
  assert.equal(f.session.inspect().state,'idle');assert.equal(f.closed,1);assert.equal(f.clock.pendingCount,0);
});

test('原连接转换端口在关闭和重连后不能读写替代连接或安装计时器',async t=>{
  const f=fixture();t.after(()=>f.session.dispose());f.session.connect();const stale=f.calls[0].sessionPort;f.ready();
  f.session.disconnect();await f.session.whenClosed();await flush();f.session.connect();const before=f.session.inspect(),pending=f.clock.pendingCount;
  const results=[stale.read(),stale.beginConfiguration({configurationEpoch:1,initial:true}),stale.bindWorld('minecraft:overworld'),
    stale.rebuildWorld('minecraft:overworld','respawn'),stale.awaitRespawn(),stale.beginRespawnRequest(),stale.correctPosition()];
  assert.ok(results.every(value=>value===null));assert.equal(f.session.inspect(),before);assert.equal(f.clock.pendingCount,pending);
});

test('会话转换中的失效监听关闭、dispose或隔离后不续装同步计时器',async t=>{
  for(const mode of ['disconnect','dispose','isolate'])await t.test(mode,async st=>{
    const f=fixture();st.after(()=>f.session.dispose());f.session.connect();f.ready();const port=f.calls[0].sessionPort;
    /** @type {number[]} */const schedules=[];const original=f.clock.scheduleAt.bind(f.clock);f.clock.scheduleAt=(deadline,callback)=>{schedules.push(deadline);return original(deadline,callback);};
    f.session.subscribeInvalidation((_snapshot,reason)=>{
      if(reason!=='respawn')return;
      if(mode==='disconnect')f.session.disconnect('reentrant');
      else if(mode==='dispose')void f.session.dispose();
      else f.session.isolate('reentrant');
    });
    assert.equal(port.rebuildWorld('minecraft:overworld','respawn'),null);await f.session.whenClosed();await flush();
    assert.equal(f.closed,1);assert.equal(f.clock.pendingCount,0);assert.ok(schedules.length>0);assert.ok(schedules.every(deadline=>deadline===20));
    assert.equal(port.read(),null);assert.notEqual(f.session.inspect().state,'synchronizing');
  });
});

test('同步期限安装中关闭原连接会释放刚返回的计时器，不覆盖收尾状态',async t=>{
  const f=fixture();t.after(()=>f.session.dispose());f.session.connect();f.ready();const port=f.calls[0].sessionPort;
  const schedule=f.clock.scheduleAt.bind(f.clock);let first=true;
  f.clock.scheduleAt=(deadline,callback)=>{
    const cancel=schedule(deadline,callback);
    if(first){first=false;f.session.disconnect('scheduleReentry');}
    return cancel;
  };
  assert.equal(port.rebuildWorld('minecraft:overworld','respawn'),null);await f.session.whenClosed();await flush();
  assert.equal(f.session.inspect().state,'idle');assert.equal(f.clock.pendingCount,0);assert.equal(f.closed,1);
});

test('ready读取时钟中发生同世界重生，旧ready不得取消或覆盖新同步',async t=>{
  const f=fixture();t.after(()=>f.session.dispose());f.session.connect();const port=f.calls[0].sessionPort;
  port.beginConfiguration({configurationEpoch:1,initial:true});port.bindWorld('minecraft:overworld');const old=f.session.inspect();
  const original=f.clock.nowMonoMs.bind(f.clock);let first=true;
  f.clock.nowMonoMs=()=>{if(first){first=false;port.rebuildWorld('minecraft:overworld','respawn');}return original();};
  f.calls[0].onReady({dimensionEpoch:old.dimensionEpoch,executionGeneration:old.executionGeneration,dimensionRef:'minecraft:overworld',synchronized:{rules:true,world:true,player:true,position:true,inventory:true}});
  assert.equal(f.session.inspect().state,'synchronizing');assert.equal(f.session.inspect().dimensionEpoch,old.dimensionEpoch+1);
  assert.equal(f.events.includes('ready'),false);assert.equal(f.clock.pendingCount,1);
  f.ready(0,{dimensionRef:'minecraft:overworld'});assert.equal(f.session.inspect().state,'ready');
});

test('同步计时安装中同世界重生保留同一计时器和原期限',async t=>{
  const f=fixture();t.after(()=>f.session.dispose());f.session.connect();f.ready();const port=f.calls[0].sessionPort;
  const original=f.clock.scheduleAt.bind(f.clock);let first=true;let accepted=false;const before=f.session.inspect();
  f.clock.scheduleAt=(deadline,callback)=>{const cancel=original(deadline,callback);if(first){first=false;accepted=port.rebuildWorld('minecraft:overworld','respawn')!==null;}return cancel;};
  assert.equal(port.rebuildWorld('minecraft:overworld','respawn'),null);assert.equal(accepted,true);
  assert.equal(f.session.inspect().dimensionEpoch,before.dimensionEpoch+2);assert.deepEqual([...f.clock.tasks.values()].map(task=>task.deadline),[100]);
  f.clock.advanceTo(100);await f.session.whenClosed();await flush();assert.equal(f.closed,1);assert.equal(f.clock.pendingCount,0);
});
test('ready计时取消中发生位置失效会重装原期限，不能失去同步超时',async t=>{
  const f=fixture();t.after(()=>f.session.dispose());const original=f.clock.scheduleAt.bind(f.clock);let first=true;
  f.clock.scheduleAt=(deadline,callback)=>{const cancel=original(deadline,callback);if(!first)return cancel;first=false;return ()=>{cancel();f.calls[0].sessionPort.correctPosition();};};
  f.session.connect();f.ready();assert.equal(f.session.inspect().state,'connecting');
  assert.deepEqual([...f.clock.tasks.values()].map(task=>task.deadline),[100]);assert.equal(f.events.includes('ready'),false);
  f.clock.advanceTo(100);await f.session.whenClosed();await flush();assert.equal(f.closed,1);assert.equal(f.clock.pendingCount,0);
});

test('ready计时取消中改变同步覆盖或世界结果会拒绝发布并保留原期限',async t=>{
  for(const mode of ['coverage','dimension'])await t.test(mode,async st=>{
    const f=fixture();st.after(()=>f.session.dispose());const original=f.clock.scheduleAt.bind(f.clock);
    const event={dimensionEpoch:1,executionGeneration:1,dimensionRef:'overworld',synchronized:{rules:true,world:true,player:true,position:true,inventory:true}};
    let first=true;
    f.clock.scheduleAt=(deadline,callback)=>{const cancel=original(deadline,callback);if(!first)return cancel;first=false;return ()=>{cancel();if(mode==='coverage')event.synchronized.world=false;else event.dimensionRef='other';};};
    f.session.connect();event.dimensionEpoch=f.session.inspect().dimensionEpoch;event.executionGeneration=f.session.inspect().executionGeneration;
    f.calls[0].onReady(event);assert.equal(f.session.inspect().state,'connecting');assert.equal(f.events.includes('ready'),false);
    assert.deepEqual([...f.clock.tasks.values()].map(task=>task.deadline),[100]);
    f.clock.advanceTo(100);await f.session.whenClosed();await flush();assert.equal(f.closed,1);
  });
});

for(const kind of ['throw','nan'])for(const entry of ['isolate','dispose']){
 test('实际BotSession在'+kind+'时钟故障下'+entry+'先撤销资格并给出失败终态',async()=>{
  const f=fixture();f.session.connect();f.ready();const before=f.session.inspect();
  f.clock.nowMonoMs=kind==='throw'?()=>{throw Error('private clock');}:()=>NaN;
  /** @type {ReturnType<typeof f.session.dispose>|null} */let closing=null;
  assert.doesNotThrow(()=>{if(entry==='isolate')f.session.isolate('clockFailure');else closing=f.session.dispose();});
  assert.equal(f.session.inspect().isolated,true);assert.notEqual(f.session.inspect().state,'ready');assert.ok(f.session.inspect().executionGeneration>before.executionGeneration);
  assert.equal(f.stopped,1);assert.equal(f.calls[0].context.signal.aborted,true);
  closing??=f.session.dispose();assert.equal(f.session.dispose(),closing);const result=await closing;
  assert.equal(result.status,'failed');assert.ok(result.issues.some(issue=>issue.code==='cleanupClockFailed'));assert.ok(result.pending.length>0);assert.equal(f.clock.pendingCount,0);
 });
}
