import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter, getEventListeners } from 'node:events';
import { createServer } from 'node:net';
import { createSocketConnector } from '../src/adapters/minecraft/socketConnector.js';
import { createMonotonicClock } from '../src/sessions/clock.js';
import { FakeClock } from './helpers/fakeClock.js';

class FakeSocket extends EventEmitter {
  /** @type {{host:string,port:number,family:number}[]} */
  connects=[];
  ends=0;destroys=0;closeOnEnd=false;closeOnDestroy=true;
  /** @param {{host:string,port:number,family:number}} options */
  connect(options) {this.connects.push({...options});}
  end() {this.ends++;if(this.closeOnEnd)this.emit('close');}
  destroy() {this.destroys++;if(this.closeOnDestroy)this.emit('close');}
}
const flush=async()=>{for(let i=0;i<12;i++)await Promise.resolve();};
/** @param {{host?:string,lookup?:(host:string)=>Promise<{address:string,family:number}>,onCreate?:()=>void,onBind?:()=>void,checkCurrent?:()=>boolean,onFailure?:(reason:string)=>unknown,onDisconnected?:(reason:string|null)=>unknown}} [options] */
function fixture(options={}) {
  const clock=new FakeClock();const controller=new AbortController();const socket=new FakeSocket();
  const context={contextRef:'connect',sessionRef:'body',clock,signal:controller.signal,deadlineMonoMs:500};
  /** @type {string[]} */
  const failures=[];
  /** @type {(string|null)[]} */
  const disconnects=[];
  let current=true;let constructions=0;let bindings=0;
  const connector=createSocketConnector({context,host:options.host??'127.0.0.1',port:25565,cleanupTimeoutMs:100,isCurrent:()=>current&&(options.checkCurrent?.()??true),
    lookup:options.lookup??(async()=>({address:'127.0.0.1',family:4})),
    createSocket:()=>{constructions++;options.onCreate?.();return socket;},
    onFailure:reason=>{failures.push(reason);return options.onFailure?.(reason);},
    onDisconnected:reason=>{disconnects.push(reason);return options.onDisconnected?.(reason);},
  });
  const client={setSocket:()=>{bindings++;options.onBind?.();}};
  return {clock,controller,socket,context,client,connector,failures,disconnects,changeCurrent:()=>{current=false;},get constructions(){return constructions;},get bindings(){return bindings;}};
}

test('S2 连接异步启动以等待库钩子，地址/端口明确且启动一次',async()=>{
  const f=fixture();assert.equal(f.connector.connect(f.client).status,'accepted');
  assert.equal(f.constructions,0);assert.equal(f.bindings,0);
  assert.equal(f.connector.connect(f.client).status,'rejected');await flush();
  assert.deepEqual(f.socket.connects,[{host:'127.0.0.1',port:25565,family:4}]);assert.equal(f.bindings,1);
  f.socket.emit('connect');assert.equal(f.connector.inspect().state,'connected');
  f.clock.advanceTo(500);assert.deepEqual(f.failures,[]);
  f.socket.closeOnEnd=true;assert.equal((await f.connector.close(600)).status,'closed');assert.equal(f.clock.pendingCount,0);
});

test('连接启动前取消或关闭，不创建Socket；重复关闭保持首次Promise',async()=>{
  const cancelled=fixture();cancelled.controller.abort();assert.equal(cancelled.connector.connect(cancelled.client).status,'rejected');
  const f=fixture();f.connector.connect(f.client);const first=f.connector.close(100);
  assert.equal(f.connector.close(10000),first);assert.equal(f.connector.inspect().pendingConnectWork,1);
  assert.equal((await first).socketClosed,true);await flush();assert.equal(f.connector.inspect().pendingConnectWork,0);
  assert.equal(f.constructions,0);assert.equal(f.clock.pendingCount,0);assert.equal(f.disconnects.length,1);
});

test('迟到DNS成功和失败均不能在取消后创建连接',async()=>{
  for(const rejected of [false,true]) {
    /** @type {(value:{address:string,family:number})=>void} */let resolve=()=>{};
    /** @type {(reason:Error)=>void} */let reject=()=>{};
    const dns=new Promise(/** @param {(value:{address:string,family:number})=>void} success */(success,failure)=>{resolve=success;reject=failure;});
    const f=fixture({host:'fixture.example',lookup:()=>dns});f.connector.connect(f.client);await flush();
    f.controller.abort();const close=f.connector.close();let done=false;void close.then(()=>{done=true;});await flush();
    assert.equal(done,false);assert.equal(f.connector.inspect().pendingConnectWork,1);assert.equal(f.connector.inspect().state,'closing');
    if(rejected)reject(new Error('DNS失败'));else resolve({address:'127.0.0.1',family:4});await flush();
    assert.equal((await close).status,'closed');assert.equal(f.connector.inspect().pendingConnectWork,0);
    assert.equal(f.constructions,0);assert.equal(f.disconnects.length,1);assert.deepEqual(f.failures,['cancelled']);assert.equal(f.clock.pendingCount,0);
  }
});

test('DNS或连接到期按精确期限终止，代次失效拒绝迟到连接',async()=>{
  const f=fixture({host:'fixture.example',lookup:()=>new Promise(()=>{})});f.connector.connect(f.client);await flush();
  f.clock.advanceTo(500);const close=f.connector.close();assert.equal(f.connector.inspect().state,'closing');assert.equal(f.connector.inspect().pendingConnectWork,1);
  f.clock.advanceTo(600);assert.deepEqual(await close,{status:'timeout',reason:'socketCloseExpired',socketClosed:true});assert.deepEqual(f.failures,['connectionExpired']);assert.equal(f.constructions,0);
  /** @type {(value:{address:string,family:number})=>void} */let resolve=()=>{};
  const g=fixture({host:'fixture.example',lookup:()=>new Promise(done=>{resolve=done;})});g.connector.connect(g.client);await flush();g.changeCurrent();resolve({address:'127.0.0.1',family:4});await flush();
  assert.equal(g.constructions,0);assert.deepEqual(g.failures,['staleConnection']);assert.equal(g.clock.pendingCount,0);
});

test('不可信解析地址和IPv6 family不匹配均拒绝',async()=>{
  for(const address of [{address:'fixture.example',family:4},{address:'127.0.0.1',family:6},{address:'::1',family:4}]) {
    const f=fixture({host:'fixture.example',lookup:async()=>address});f.connector.connect(f.client);await flush();
    assert.equal(f.constructions,0);assert.deepEqual(f.failures,['connectionFailed']);assert.equal(f.clock.pendingCount,0);
  }
});

test('IPv6地址绕过DNS，保持明确family和端口',async()=>{
  let lookups=0;const f=fixture({host:'::1',lookup:async()=>{lookups++;return {address:'127.0.0.1',family:4};}});
  f.connector.connect(f.client);await flush();assert.equal(lookups,0);assert.deepEqual(f.socket.connects,[{host:'::1',port:25565,family:6}]);
  f.socket.closeOnEnd=true;await f.connector.close();assert.equal(f.clock.pendingCount,0);
});

test('构造器关闭重入仍等待已构造Socket回收，不绑定或连接',async()=>{
  /** @type {ReturnType<typeof fixture>} */let f;
  /** @type {Promise<Readonly<import('../src/adapters/minecraft/socketConnector.js').CloseResult>>|undefined} */let closed;
  f=fixture({onCreate:()=>{closed=f.connector.close(100);}});f.connector.connect(f.client);await flush();
  assert.ok(closed);assert.equal((await closed).status,'closed');assert.equal(f.socket.destroys,1);assert.equal(f.bindings,0);assert.equal(f.socket.connects.length,0);assert.equal(f.clock.pendingCount,0);
});

test('setSocket同步取消后不能开始网络连接',async()=>{
  /** @type {ReturnType<typeof fixture>} */let f;
  f=fixture({onBind:()=>{f.controller.abort();}});f.connector.connect(f.client);await flush();
  assert.equal(f.bindings,1);assert.equal(f.socket.connects.length,0);assert.equal(f.socket.destroys,1);assert.equal(f.clock.pendingCount,0);assert.equal(f.disconnects.length,1);
});

test('首次关闭期限不延长，静默远端到期销毁一次',async()=>{
  const f=fixture();f.connector.connect(f.client);await flush();f.socket.emit('connect');
  const first=f.connector.close(100);f.clock.advanceTo(99);assert.equal(f.socket.destroys,0);
  assert.equal(f.connector.close(10000),first);f.clock.advanceTo(100);
  assert.deepEqual(await first,{status:'timeout',reason:'socketCloseExpired',socketClosed:true});assert.equal(f.socket.ends,1);assert.equal(f.socket.destroys,1);assert.equal(f.clock.pendingCount,0);
  f.clock.advanceTo(10000);assert.equal(f.socket.destroys,1);
});

test('销毁未确认关闭时返回timeout，不伪装资源已释放',async()=>{
  const f=fixture();f.socket.closeOnDestroy=false;f.connector.connect(f.client);await flush();f.socket.emit('connect');
  const close=f.connector.close(100);f.clock.advanceTo(100);
  assert.deepEqual(await close,{status:'timeout',reason:'socketCloseExpired',socketClosed:false});assert.equal(f.socket.destroys,1);assert.equal(f.socket.listenerCount('error'),1);assert.equal(f.socket.listenerCount('close'),1);assert.equal(f.clock.pendingCount,0);
  f.socket.emit('error',new Error('迟到关闭错误'));
  f.socket.emit('close');assert.equal(f.socket.listenerCount('error'),0);assert.equal(f.socket.listenerCount('close'),0);assert.deepEqual(await close,{status:'timeout',reason:'socketCloseExpired',socketClosed:false});
});

test('远端关闭和Socket错误各产生一次断开，回调拒绝被消费',async()=>{
  for(const error of [false,true]) {
    const f=fixture({onFailure:()=>Promise.reject(new Error('诊断通道故障')),onDisconnected:()=>Promise.reject(new Error('事件通道故障'))});
    f.connector.connect(f.client);await flush();f.socket.emit('connect');
    if(error)f.socket.emit('error',new Error('连接失败'));else f.socket.emit('close');await flush();
    assert.equal((await f.connector.close()).status,'closed');assert.equal(f.disconnects.length,1);assert.equal(f.clock.pendingCount,0);
    assert.equal(f.socket.listenerCount('connect'),0);assert.equal(f.socket.listenerCount('close'),0);assert.equal(f.socket.listenerCount('error'),0);
  }
});

test('相同内部名称的两连接交错取消、关闭与计时完全隔离',async()=>{
  const a=fixture();const b=fixture();a.connector.connect(a.client);b.connector.connect(b.client);await flush();a.socket.emit('connect');b.socket.emit('connect');
  a.controller.abort();a.clock.advanceTo(100);await a.connector.close();assert.equal(b.connector.inspect().state,'connected');assert.equal(b.socket.ends,0);
  b.socket.closeOnEnd=true;await b.connector.close();assert.equal(a.socket.destroys,1);assert.equal(b.socket.destroys,0);assert.equal(a.clock.pendingCount+b.clock.pendingCount,0);
});

test('构造期立即截止不能先宣布没有Socket，未确认资源继续接收错误',async()=>{
  /** @type {ReturnType<typeof fixture>} */let f;
  /** @type {Promise<Readonly<import('../src/adapters/minecraft/socketConnector.js').CloseResult>>|undefined} */let closed;
  f=fixture({onCreate:()=>{closed=f.connector.close(0);}});f.socket.closeOnDestroy=false;
  f.connector.connect(f.client);await flush();assert.ok(closed);
  assert.deepEqual(await closed,{status:'timeout',reason:'socketCloseExpired',socketClosed:false});
  assert.equal(f.socket.connects.length,0);assert.equal(f.bindings,0);assert.equal(f.socket.destroys,1);
  f.socket.emit('error',new Error('关闭中错误'));f.socket.emit('close');
  assert.equal(f.socket.listenerCount('error'),0);assert.equal(f.clock.pendingCount,0);
});

test('资格回调重入关闭后，返回true也不能开始网络连接',async()=>{
  /** @type {ReturnType<typeof fixture>} */let f;
  f=fixture({checkCurrent:()=>{if(f.bindings)void f.connector.close(100);return true;}});
  f.connector.connect(f.client);await flush();assert.equal(f.bindings,1);assert.equal(f.socket.connects.length,0);
  assert.equal((await f.connector.close()).status,'closed');assert.equal(f.connector.inspect().state,'closed');assert.equal(f.clock.pendingCount,0);
});

test('实际关闭先确定终态，再通知外部；回调推进时钟不能误报超时',async()=>{
  /** @type {ReturnType<typeof fixture>} */let f;
  f=fixture({onDisconnected:()=>{f.clock.advanceTo(100);}});f.socket.closeOnEnd=true;
  f.connector.connect(f.client);await flush();f.socket.emit('connect');
  assert.equal((await f.connector.close(100)).status,'closed');assert.equal(f.socket.destroys,0);assert.equal(f.clock.pendingCount,0);
});

test('真实本机TCP连接可建立并按项目期限释放',{timeout:5000},async()=>{
  const server=createServer(socket=>{socket.on('error',()=>{});});
  await new Promise(/** @param {(value?:void)=>void} resolve */resolve=>server.listen(0,'127.0.0.1',resolve));
  const address=server.address();assert.ok(address&&typeof address==='object');
  if(!address||typeof address==='string')throw new Error('本机端点不存在');
  const clock=createMonotonicClock();const controller=new AbortController();
  let signalConnected=()=>{};const connected=new Promise(/** @param {(value?:void)=>void} resolve */resolve=>{signalConnected=resolve;});
  const context={contextRef:'tcp',sessionRef:'tcp',clock,signal:controller.signal,deadlineMonoMs:clock.nowMonoMs()+1000};
  const connector=createSocketConnector({context,host:'127.0.0.1',port:address.port,cleanupTimeoutMs:1000,isCurrent:()=>true});
  try {
    connector.connect({setSocket:socket=>{socket.once('connect',signalConnected);}});
    await connected;assert.equal(connector.inspect().state,'connected');
    assert.equal((await connector.close(clock.nowMonoMs()+1000)).status,'closed');
  } finally {await connector.close();clock.dispose();await new Promise(/** @param {(value?:void)=>void} resolve */(resolve,reject)=>server.close(error=>error?reject(error):resolve()));}
});

test('未返回DNS到首D才超时，迟到成功或拒绝只回收且不改首结果',async()=>{
  for(const rejected of [false,true]) {
    /** @type {(value:{address:string,family:number})=>void} */let resolve=()=>{};
    /** @type {(reason:Error)=>void} */let reject=()=>{};
    const dns=new Promise(/** @param {(value:{address:string,family:number})=>void} done */(done,failed)=>{resolve=done;reject=failed;});
    const f=fixture({host:'fixture.example',lookup:()=>dns});f.connector.connect(f.client);await flush();
    const first=f.connector.close(35);let done=false;void first.then(()=>{done=true;});
    f.clock.advanceTo(34);await flush();assert.equal(done,false);assert.equal(f.connector.inspect().pendingConnectWork,1);
    f.clock.advanceTo(35);const result=await first;
    assert.deepEqual(result,{status:'timeout',reason:'socketCloseExpired',socketClosed:true});assert.equal(f.connector.inspect().pendingConnectWork,1);
    assert.equal(f.disconnects.length,0);assert.equal(f.clock.pendingCount,0);assert.equal(f.connector.close(5000),first);
    if(rejected)reject(new Error('迟到DNS拒绝'));else resolve({address:'127.0.0.1',family:4});
    await flush();assert.equal(f.connector.inspect().pendingConnectWork,0);assert.equal(f.constructions,0);assert.equal(f.disconnects.length,1);
    assert.deepEqual(f.failures,[]);assert.equal(await first,result);assert.equal(f.clock.pendingCount,0);
  }
});

test('排队构造微任务也属于待释放工作，立即截止保留超时结果',async()=>{
  const f=fixture();f.connector.connect(f.client);assert.equal(f.connector.inspect().pendingConnectWork,1);
  const first=f.connector.close(0);assert.deepEqual(await first,{status:'timeout',reason:'socketCloseExpired',socketClosed:true});
  await flush();assert.equal(f.connector.inspect().pendingConnectWork,0);assert.equal(f.constructions,0);
  assert.equal(f.connector.close(1000),first);assert.equal(f.clock.pendingCount,0);assert.equal(f.disconnects.length,1);
});

test('同步失败通知先锁定统一D，回调抛错与递归取消不能抢走首期限',async()=>{
  /** @type {ReturnType<typeof fixture>} */let f;
  /** @type {Promise<Readonly<import('../src/adapters/minecraft/socketConnector.js').CloseResult>>|undefined} */let first;
  f=fixture({onFailure:()=>{first=f.connector.close(35);f.controller.abort();throw new Error('通知故障');}});
  f.socket.closeOnDestroy=false;f.connector.connect(f.client);await flush();f.socket.emit('connect');f.socket.emit('error',new Error('端口失败'));
  assert.ok(first);assert.equal(f.connector.close(5000),first);assert.deepEqual(f.failures,['socketError']);
  f.clock.advanceTo(34);assert.equal(f.connector.inspect().state,'closing');f.clock.advanceTo(35);
  assert.deepEqual(await first,{status:'timeout',reason:'socketCloseExpired',socketClosed:false});assert.equal(f.socket.destroys,1);assert.equal(f.clock.pendingCount,0);
  f.socket.emit('close');assert.equal(f.socket.listenerCount('error'),0);
});

test('构造器重入关闭期间保留待连接任务，工厂返回后才公布真实Socket状态',async()=>{
  /** @type {ReturnType<typeof fixture>} */let f;
  /** @type {Promise<Readonly<import('../src/adapters/minecraft/socketConnector.js').CloseResult>>|undefined} */let first;
  f=fixture({onCreate:()=>{
    first=f.connector.close(100);
    assert.equal(f.connector.inspect().state,'closing');assert.equal(f.connector.inspect().pendingConnectWork,1);
    assert.equal(f.connector.inspect().socketCreated,false);assert.equal(f.disconnects.length,0);
  },onDisconnected:()=>{assert.equal(f.connector.inspect().pendingConnectWork,0);}});
  f.connector.connect(f.client);await flush();assert.ok(first);
  assert.deepEqual(await first,{status:'closed',reason:null,socketClosed:true});assert.equal(f.socket.destroys,1);assert.equal(f.bindings,0);assert.equal(f.clock.pendingCount,0);
});

test('关闭计时安装重入推进到D后，同步close仍按timeout固定结果',async()=>{
  const f=fixture();f.connector.connect(f.client);await flush();f.socket.emit('connect');
  const schedule=f.clock.scheduleAt.bind(f.clock);
  f.clock.scheduleAt=(deadline,callback)=>{const cancel=schedule(deadline,callback);f.clock.advanceTo(deadline);return cancel;};
  const first=f.connector.close(100);
  assert.deepEqual(await first,{status:'timeout',reason:'socketCloseExpired',socketClosed:true});
  assert.equal(f.socket.destroys,1);assert.equal(f.socket.ends,0);assert.equal(f.clock.pendingCount,0);assert.equal(f.connector.close(1000),first);
});

test('资源关闭后取消计时端口推进到D，不能冻结期限内成功',async()=>{
  const f=fixture();f.connector.connect(f.client);await flush();f.socket.emit('connect');f.socket.closeOnEnd=true;
  const schedule=f.clock.scheduleAt.bind(f.clock);
  f.clock.scheduleAt=(deadline,callback)=>{const cancel=schedule(deadline,callback);return ()=>{cancel();f.clock.advanceTo(deadline,{deferCallbacks:true});};};
  assert.deepEqual(await f.connector.close(100),{status:'timeout',reason:'socketCloseExpired',socketClosed:true});
  assert.equal(f.socket.destroys,0);assert.equal(f.clock.pendingCount,0);assert.equal(f.disconnects.length,1);
});

test('关闭时钟抛错也完成失败收尾，重复关闭不再次读取时钟',async()=>{
  const f=fixture();f.connector.connect(f.client);await flush();f.socket.emit('connect');let reads=0;
  f.clock.nowMonoMs=()=>{reads++;throw new Error('时钟失败');};
  const first=f.connector.close();const result=await first;assert.equal(result.status,'timeout');assert.equal(result.reason,'socketClockFailed');assert.equal(result.socketClosed,true);
  const firstReads=reads;assert.equal(f.connector.close(),first);assert.equal(reads,firstReads);assert.equal(f.clock.pendingCount,0);assert.equal(f.socket.destroys,1);
});

/** @param {string} mode */
function failedCleanup(mode) {
  if(mode==='throw')throw new Error('清理未完成');
  return mode==='rejected'?Promise.reject(new Error('清理拒绝')):new Promise(()=>{});
}

test('清理端口挂起、拒绝或抛错不能报告成功，失败标记保留后续回收机会',async t=>{
  for(const port of ['connectTimer','closeTimer','abort','off'])for(const mode of ['pending','rejected','throw']) {
    await t.test(port+':'+mode,async()=>{
      const f=fixture();f.socket.closeOnEnd=true;let blocked=true;let attempts=0;
      if(port==='connectTimer'||port==='closeTimer') {
        const schedule=f.clock.scheduleAt.bind(f.clock);
        f.clock.scheduleAt=(deadline,callback)=>{
          const cancel=schedule(deadline,callback);
          return ()=>{
            if(blocked&&deadline===(port==='connectTimer'?500:100)){attempts++;return failedCleanup(mode);}
            cancel();
          };
        };
      } else if(port==='abort') {
        const remove=f.controller.signal.removeEventListener.bind(f.controller.signal);
        /** @param {string} event @param {Parameters<AbortSignal['removeEventListener']>[1]} listener @param {Parameters<AbortSignal['removeEventListener']>[2]} [options] */
        const brokenRemove=(event,listener,options)=>{
          if(blocked&&event==='abort'){attempts++;return failedCleanup(mode);}
          remove(event,listener,options);
        };
        f.controller.signal.removeEventListener=brokenRemove;
      } else {
        const off=f.socket.off.bind(f.socket);
        /** @type {any} */(f.socket).off=(/** @type {string} */event,/** @type {(...args:any[])=>void} */listener)=>{
          if(blocked&&event==='error'){attempts++;return failedCleanup(mode);}
          return off(event,listener);
        };
      }
      f.connector.connect(f.client);await flush();f.socket.emit('connect');
      const first=f.connector.close(100);const result=await first;
      assert.deepEqual(result,{status:'timeout',reason:'socketCleanupFailed',socketClosed:true});assert.ok(attempts>0);
      if(port==='connectTimer'||port==='closeTimer')assert.equal(f.clock.pendingCount,1);
      if(port==='abort')assert.equal(getEventListeners(f.controller.signal,'abort').length,1);
      if(port==='off')assert.equal(f.socket.listenerCount('error'),1);
      blocked=false;assert.equal(f.connector.close(10000),first);await flush();
      assert.equal(f.clock.pendingCount,0);assert.equal(getEventListeners(f.controller.signal,'abort').length,0);
      assert.equal(f.socket.listenerCount('connect'),0);assert.equal(f.socket.listenerCount('close'),0);assert.equal(f.socket.listenerCount('error'),0);
      assert.equal(await first,result);assert.equal(f.disconnects.length,1);
    });
  }
});

test('end返回异步拒绝时仍销毁Socket且保留失败首结果',async()=>{
  const f=fixture();f.connector.connect(f.client);await flush();f.socket.emit('connect');
  f.socket.end=()=>Promise.reject(new Error('结束端口拒绝'));
  const first=f.connector.close(100);const result=await first;
  assert.deepEqual(result,{status:'timeout',reason:'socketEndFailed',socketClosed:true});
  assert.equal(f.socket.destroys,1);assert.equal(f.clock.pendingCount,0);assert.equal(f.socket.listenerCount('error'),0);
  assert.equal(f.connector.close(1000),first);await flush();assert.equal(await first,result);
});

test('destroy未同步确认发起时保留回收机会，后续回收不能改变首超时结果',async t=>{
  for(const mode of ['pending','rejected','throw'])await t.test(mode,async()=>{
    const f=fixture();f.connector.connect(f.client);await flush();f.socket.emit('connect');
    const destroy=f.socket.destroy.bind(f.socket);let blocked=true;let attempts=0;
    f.socket.destroy=()=>{attempts++;if(blocked)return failedCleanup(mode);destroy();};
    const first=f.connector.close(100);f.clock.advanceTo(100);const result=await first;
    assert.deepEqual(result,{status:'timeout',reason:'socketCloseExpired',socketClosed:false});
    assert.equal(f.socket.listenerCount('error'),1);assert.ok(attempts>0);
    blocked=false;assert.equal(f.connector.close(1000),first);await flush();
    assert.equal(f.connector.inspect().socketClosed,true);assert.equal(f.socket.destroys,1);assert.equal(f.clock.pendingCount,0);
    assert.equal(f.socket.listenerCount('error'),0);assert.equal(f.disconnects.length,1);assert.equal(await first,result);
  });
});

test('清理端口同步重入关闭不递归释放，抛错后可继续回收监听',async()=>{
  const f=fixture();f.socket.closeOnEnd=true;f.connector.connect(f.client);await flush();f.socket.emit('connect');
  const off=f.socket.off.bind(f.socket);let blocked=true;let depth=0;let maxDepth=0;
  /** @type {any} */(f.socket).off=(/** @type {string} */event,/** @type {(...args:any[])=>void} */listener)=>{
    depth++;maxDepth=Math.max(maxDepth,depth);
    try {if(blocked&&event==='error'){void f.connector.close(1000);throw new Error('监听释放失败');}return off(event,listener);}
    finally {depth--;}
  };
  const first=f.connector.close(100);const result=await first;assert.equal(result.status,'timeout');assert.equal(maxDepth,1);
  assert.equal(f.socket.listenerCount('error'),1);blocked=false;assert.equal(f.connector.close(10000),first);
  assert.equal(f.socket.listenerCount('error'),0);assert.equal(f.clock.pendingCount,0);assert.equal(await first,result);
});

test('取消监听安装未返回时关闭重入，安装成功或抛错后仍执行最终释放',async t=>{
  for(const throws of [false,true])await t.test(throws?'throw':'return',async()=>{
    const f=fixture();const add=f.controller.signal.addEventListener.bind(f.controller.signal);
    /** @param {string} event @param {Parameters<AbortSignal['addEventListener']>[1]} listener @param {Parameters<AbortSignal['addEventListener']>[2]} [options] */
    const reentrantAdd=(event,listener,options)=>{
      void f.connector.close(100);add(event,listener,options);
      if(throws)throw new Error('监听安装后失败');
    };
    f.controller.signal.addEventListener=reentrantAdd;
    f.connector.connect(f.client);const first=f.connector.close(100);const result=await first;await flush();
    assert.equal(result.status,'closed');assert.equal(result.socketClosed,true);
    assert.equal(getEventListeners(f.controller.signal,'abort').length,0);assert.equal(f.clock.pendingCount,0);
    assert.equal(f.constructions,0);assert.equal(f.connector.inspect().pendingConnectWork,0);assert.equal(f.disconnects.length,1);
    assert.equal(f.connector.close(10000),first);assert.equal(await first,result);
  });
});

test('显式和默认关闭期限遇到非有限或负时钟均失败收尾，不伪装期限内成功',async t=>{
  for(const value of [NaN,Infinity,-1])for(const explicit of [false,true])await t.test(String(value)+':'+(explicit?'explicit':'default'),async()=>{
    const f=fixture();f.socket.closeOnEnd=true;f.connector.connect(f.client);await flush();f.socket.emit('connect');
    f.clock.nowMonoMs=()=>value;const first=explicit?f.connector.close(100):f.connector.close();const result=await first;
    assert.deepEqual(result,{status:'timeout',reason:'socketClockFailed',socketClosed:true});
    assert.equal(f.socket.destroys,1);assert.equal(f.clock.pendingCount,0);assert.equal(f.socket.listenerCount('error'),0);
    assert.equal(f.connector.close(10000),first);assert.equal(await first,result);assert.equal(f.disconnects.length,1);
  });
});

test('撤销后迟到DNS成功或拒绝只归零实际工作，不抢先物理关闭',async t=>{
  for(const rejected of [false,true])await t.test(rejected?'rejected':'resolved',async()=>{
    /** @type {(value:{address:string,family:number})=>void} */let resolve=()=>{};
    /** @type {(error:Error)=>void} */let reject=()=>{};
    const dns=new Promise(/** @param {(value:{address:string,family:number})=>void} done */(done,failed)=>{resolve=done;reject=failed;});
    const f=fixture({host:'fixture.example',lookup:()=>dns});f.connector.connect(f.client);await flush();
    f.connector.revoke();f.connector.revoke();f.changeCurrent();
    assert.equal(f.connector.inspect().revoked,true);assert.equal(f.connector.inspect().pendingConnectWork,1);assert.equal(f.clock.pendingCount,0);
    f.clock.advanceTo(500);if(rejected)reject(new Error('撤销后DNS失败'));else resolve({address:'127.0.0.1',family:4});await flush();
    assert.equal(f.connector.inspect().pendingConnectWork,0);assert.equal(f.constructions,0);assert.equal(f.socket.ends,0);assert.equal(f.socket.destroys,0);
    assert.deepEqual(f.failures,[]);assert.deepEqual(f.disconnects,[]);assert.equal(f.connector.inspect().state,'resolving');
    assert.deepEqual(await f.connector.close(600),{status:'closed',reason:null,socketClosed:true});assert.equal(f.disconnects.length,1);assert.equal(f.clock.pendingCount,0);
  });
});

test('撤销后迟到connect与abort不启动资格或抢先关闭，显式close才回收Socket',async()=>{
  const f=fixture();f.connector.connect(f.client);await flush();assert.equal(f.socket.connects.length,1);
  f.connector.revoke();f.connector.revoke();f.changeCurrent();f.controller.abort();f.clock.advanceTo(500);f.socket.emit('connect');await flush();
  assert.equal(f.connector.inspect().revoked,true);assert.equal(f.connector.inspect().state,'connecting');assert.equal(f.connector.inspect().pendingConnectWork,0);
  assert.equal(f.socket.ends,0);assert.equal(f.socket.destroys,0);assert.equal(f.clock.pendingCount,0);assert.deepEqual(f.failures,[]);assert.deepEqual(f.disconnects,[]);
  f.socket.closeOnEnd=true;assert.deepEqual(await f.connector.close(600),{status:'closed',reason:null,socketClosed:true});
  assert.equal(f.socket.ends,1);assert.equal(f.socket.destroys,0);assert.equal(f.disconnects.length,1);assert.equal(f.socket.listenerCount('error'),0);
});

test('构造或绑定返回前撤销保留已创建Socket，绑定失效抛错不抢先回收',async t=>{
  for(const phase of ['factory','bind','bindThrow'])await t.test(phase,async()=>{
    /** @type {ReturnType<typeof fixture>} */let f;
    const revoke=()=>{f.connector.revoke();};
    f=fixture({onCreate:phase==='factory'?revoke:undefined,onBind:phase==='factory'?undefined:()=>{revoke();if(phase==='bindThrow')throw new Error('连接资格已撤销');}});
    f.connector.connect(f.client);await flush();
    assert.equal(f.constructions,1);assert.equal(f.bindings,phase==='factory'?0:1);assert.equal(f.socket.connects.length,0);
    assert.equal(f.connector.inspect().socketCreated,true);assert.equal(f.connector.inspect().revoked,true);assert.equal(f.connector.inspect().pendingConnectWork,0);
    assert.equal(f.socket.ends,0);assert.equal(f.socket.destroys,0);assert.deepEqual(f.failures,[]);assert.deepEqual(f.disconnects,[]);assert.equal(f.clock.pendingCount,0);
    f.socket.closeOnEnd=true;assert.deepEqual(await f.connector.close(100),{status:'closed',reason:null,socketClosed:true});
    assert.equal(f.socket.ends,1);assert.equal(f.socket.destroys,0);assert.equal(f.disconnects.length,1);
  });
});

test('撤销仍保留真实Socket错误与物理关闭的收敛路径',async t=>{
  for(const error of [false,true])await t.test(error?'error':'close',async()=>{
    const f=fixture();f.connector.connect(f.client);await flush();f.connector.revoke();
    if(error)f.socket.emit('error',new Error('真实Socket故障'));else f.socket.emit('close');await flush();
    assert.equal((await f.connector.close(100)).status,'closed');assert.deepEqual(f.failures,error?['socketError']:[]);
    assert.equal(f.disconnects.length,1);assert.equal(f.socket.destroys,error?1:0);assert.equal(f.socket.listenerCount('error'),0);assert.equal(f.clock.pendingCount,0);
  });
});

test('撤销时连接计时器取消真实失败仍报告故障并由显式关闭回收',async()=>{
  const f=fixture();const schedule=f.clock.scheduleAt.bind(f.clock);let blocked=true;
  f.clock.scheduleAt=(deadline,callback)=>{const cancel=schedule(deadline,callback);return ()=>{if(blocked)throw new Error('取消计时器失败');cancel();};};
  f.connector.connect(f.client);await flush();f.connector.revoke();
  assert.deepEqual(f.failures,['socketCleanupFailed']);assert.equal(f.socket.ends,0);assert.equal(f.socket.destroys,0);
  f.clock.advanceTo(500);assert.deepEqual(f.failures,['socketCleanupFailed']);blocked=false;
  const result=await f.connector.close(600);assert.equal(result.status,'timeout');assert.equal(result.reason,'socketCleanupFailed');assert.equal(result.socketClosed,true);
  assert.equal(f.socket.destroys,1);assert.equal(f.disconnects.length,1);assert.equal(f.clock.pendingCount,0);
});
