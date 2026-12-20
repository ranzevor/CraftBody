import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import syncFs from 'node:fs';
import { spawn } from 'node:child_process';
import { EventEmitter, once } from 'node:events';
import { tmpdir } from 'node:os';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { acquireTestEnvironmentLease, TestEnvironmentLeaseError } from '../tools/lib/test-environment-lease.mjs';
import { createConnection,createServer } from 'node:net';
import { loopback,ownProcess, withSurvivalLease, measureSurvivalDirectory } from './helpers/survivalServer.js';
import { callSurvivalTool,observeConnection,receiveMcpMessages } from './helpers/survivalClient.js';
import { PassThrough } from 'node:stream';
import { survivalGame } from './helpers/survivalGame.js';

/** @param {import('node:test').TestContext} t */
async function fixture(t) {
  const base = resolve(tmpdir());
  const workspace = await fs.mkdtemp(join(base, 'craftbody-lease-'));
  const child = relative(base, workspace);
  assert.ok(child && !child.startsWith('..') && !isAbsolute(child));
  t.after(() => fs.rm(workspace, { recursive:true, force:true }));
  const lockRoot = join(workspace, 'locks');
  await fs.mkdir(lockRoot);
  return { workspace, lockRoot, options:{ lockRoot, environmentRef:'Environment.A', usernames:['CraftTestB','CraftTestA'] } };
}
/** @param {string} root */
async function groups(root) { await fs.mkdir(join(root,'environments')); await fs.mkdir(join(root,'accounts')); }
/** @param {string} root @param {'environment'|'account'} kind @param {string} name */
function lockPath(root, kind, name) { return join(root, kind === 'environment' ? 'environments' : 'accounts', 'lease-' + name + '.json'); }
/** @param {string} path */
async function exists(path) { try { await fs.lstat(path); return true; } catch (error) { if (/** @type {{code?:string}} */(error).code === 'ENOENT') return false; throw error; } }
/** @param {string} path */
async function record(path) { return JSON.parse(await fs.readFile(path,'utf8')); }
/** @param {()=>Promise<unknown>} run @param {string} code */
async function rejected(run, code) { await assert.rejects(run, error => error instanceof TestEnvironmentLeaseError && error.code === code); }

test('准备下一场时只选一次快捷栏，等服务器从旧槽切换后再核对客户端选择',async()=>{
  for(const corrected of [false,true]){
    let sent=0,reads=0;
    const server={command:async(/** @type {string} */ request)=>request.endsWith(' SelectedItemSlot')?
      'SelectedItemSlot: '+Number(++reads===1):'ok'};
    const client={
      async call(/** @type {string} */ name,/** @type {{intent:string}} */ input){
        if(name==='get_game_context')return {data:{player:{position:{x:8.5,y:17,z:8.5}}}};
        assert.equal(name,'inspect_inventory');
        if(input.intent==='window')return {data:{window:null}};
        assert.equal(input.intent,'inventory');
        return {data:{inventory:{externalWindowActive:false,cursor:{status:'empty'},
          slots:Array(46).fill({status:'empty'}),selectedHotbarSlot:sent&&!corrected?0:1}}};
      },
      async start(/** @type {string} */ name,/** @type {object} */ input){
        assert.equal(name,'manage_inventory');assert.deepEqual(input,{intent:'hotbar',hotbarIndex:0});
        assert.equal(++sent,1);return 'selection';
      },
      async done(/** @type {string} */ ref){
        assert.equal(ref,'selection');
        return {outcome:'achieved',data:{requestedHotbarSlot:0,selectedHotbarSlot:0,sentToServer:true,serverCorrectionSlot:null}};
      }
    };
    const game=survivalGame(/** @type {Parameters<typeof survivalGame>[0]} */(/** @type {unknown} */(server)),
      /** @type {Parameters<typeof survivalGame>[1]} */(/** @type {unknown} */(client)),[]);
    if(corrected)await assert.rejects(game.reset(),{code:'ERR_ASSERTION'});
    else await game.reset();
    assert.ok(reads>=2);assert.equal(sent,1);
  }
});

test('专服监测从角色就绪脚位起计，静止重报不算移动，首帧位移和回到原格都计入',async()=>{
  const sink=createServer(socket=>socket.pipe(socket));
  const port=await loopback(sink);
  const origin={x:8.5,y:17,z:8.5};
  try{
    for(const first of [8.5,9.5]){
      const relay=await observeConnection(port,false,false);
      const client=createConnection({host:'127.0.0.1',port:relay.port});
      try{
        await once(client,'connect');
        const write=async(/** @type {Buffer} */ bytes)=>{
          client.write(bytes);
          const chunks=[];
          let size=0;
          while(size<bytes.length){
            if(!client.readableLength)await once(client,'readable');
            const part=client.read();
            assert.ok(Buffer.isBuffer(part));chunks.push(part);size+=part.length;
          }
          assert.deepEqual(Buffer.concat(chunks),bytes);
        };
        await write(Buffer.from([3,0,255,5]));
        relay.begin(origin);
        const point=(/** @type {number} */ x,look=false)=>{
          const bytes=Buffer.alloc(look?35:27);
          bytes[0]=bytes.length-1;bytes[1]=look?0x1b:0x1a;
          bytes.writeDoubleBE(x,2);bytes.writeDoubleBE(origin.y,10);bytes.writeDoubleBE(origin.z,18);
          return write(bytes);
        };
        await point(first);assert.equal(relay.movement.changes,first===origin.x?0:1);
        await point(9.5,true);assert.equal(relay.movement.changes,1);
        await point(origin.x);assert.equal(relay.movement.changes,2);
        await point(origin.x,true);assert.equal(relay.movement.changes,2);
      }finally{client.destroy();await relay.close();}
    }
  }finally{await new Promise(resolve=>sink.close(resolve));}
});

test('专服客户端只重查连续校正中未分派的无副作用读取，写请求、确认、未知和持久错误都不重发',async()=>{
  const rejection={kind:'rejected',error:{code:'SESSION_CHANGED',retry:'safe'}};
  const success={kind:'result',outcome:'achieved',data:{status:'observed'}};
  let calls=0;
  assert.deepEqual(await callSurvivalTool(async()=>({structuredContent:++calls<3?rejection:success}),
    'inspect_inventory',{intent:'inventory'}),success);
  assert.equal(calls,3);
  for(const [name,args,key,response] of /** @type {[string,object,string?,object?][]} */([
    ['use_item',{intent:'eat'}],['manage_inventory',{intent:'arrange'}],
    ['inspect_operations',{intent:'status',acknowledgeTerminal:true}],['get_game_context',{intent:'player'},'known'],
    ['inspect_inventory',{intent:'inventory'},undefined,{...rejection,kind:'result',outcome:'unknown'}],
    ['inspect_inventory',{intent:'inventory'},undefined,{...rejection,error:{code:'SESSION_CHANGED',retry:'inspect_first'}}]
  ])){
    calls=0;
    await assert.rejects(callSurvivalTool(async()=>{calls++;return {structuredContent:response??rejection};},name,args,key),/SESSION_CHANGED/);
    assert.equal(calls,1);
  }
  calls=0;
  await assert.rejects(callSurvivalTool(async()=>{calls++;return {structuredContent:rejection};},'inspect_operations',
    {intent:'status',operationRef:'a'}),/SESSION_CHANGED/);
  assert.equal(calls,4);
});

test('CLI 行协议异常沿 Promise 拒绝并释放专服租约，不能继续接纳后面的帧',async t=>{
  const {workspace}=await fixture(t);
  const line=JSON.stringify({jsonrpc:'2.0',id:'a',result:{}});
  for(const invalid of ['unexpected output','null','{}','{"jsonrpc":"2.0","id":"bad"}']){
    let received=0,failed=0;
    await assert.rejects(withSurvivalLease(workspace,async()=>{
      const input=new PassThrough();
      await new Promise((resolve,reject)=>{
        receiveMcpMessages(input,()=>{received++;},error=>{failed++;reject(error);});
        input.end([line,invalid,line,invalid].join('\n')+'\n');
        input.once('end',()=>resolve(null));
      });
    }),/无效 MCP 消息/);
    assert.equal(received,1);assert.equal(failed,1);
    assert.equal(await exists(join(workspace,'survival-lease')),false);
  }
});

test('专服空间采样在文件轮换后整体重读，持续错误和根目录变化必须报告',async t=>{
  const {workspace,lockRoot}=await fixture(t);
  const identity=await fs.lstat(workspace,{bigint:true});
  const path=join(lockRoot,'session.lock');
  await fs.writeFile(path,'active');
  await fs.writeFile(join(workspace,'server.properties'),'local');
  assert.equal(measureSurvivalDirectory(workspace,identity),8192);
  const original=syncFs.lstatSync;
  for(const [code,success] of /** @type {[string,number][]} */([['ENOENT',2],['ENOENT',5],['ENOTDIR',2],['EBUSY',2],['EPERM',2],['EACCES',2]])){
    let attempts=0,checks=0;
    const failure=Object.assign(new Error('模拟采样失败'),{code});
    const fault=t.mock.method(syncFs,'lstatSync',/** @param {string} file @param {any} options */(file,options)=>{
      if(file===workspace)checks++;
      if(file===path&&++attempts!==success)throw failure;
      return original(file,options);
    });
    try{
      assert.equal(measureSurvivalDirectory(workspace,identity),8192);
      assert.equal(attempts,success);
      assert.equal(checks,attempts);
      assert.throws(()=>measureSurvivalDirectory(workspace,identity),error=>error===failure);
      assert.equal(attempts,success+(code==='ENOENT'?6:2));
      assert.equal(checks,attempts);
    }finally{fault.mock.restore();}
  }
  assert.throws(()=>measureSurvivalDirectory(lockRoot,identity),/目录身份改变/);
});

test('本机专服租约获取中途失败只回收本次空目录，已有锁根不被接管',async t=>{
  const {workspace}=await fixture(t);
  const lock=join(workspace,'survival-lease');
  for(const name of ['environments','accounts']){
    const mkdir=fs.mkdir;
    const fault=t.mock.method(fs,'mkdir',/** @param {string} path @param {any} options */async(path,options)=>{
      if(path===join(lock,name))throw Object.assign(new Error('空间不足'),{code:'ENOSPC'});
      return mkdir(path,options);
    });
    try{await rejected(()=>withSurvivalLease(workspace,async()=>assert.fail()),'invalidLockRoot');}
    finally{fault.mock.restore();}
    assert.equal(await exists(lock),false);
  }
  await withSurvivalLease(workspace,async()=>{
    assert.equal(await exists(lock),true);
    await assert.rejects(withSurvivalLease(workspace,async()=>assert.fail()),{code:'EEXIST'});
    assert.equal(await exists(lock),true);
  });
  assert.equal(await exists(lock),false);
});

for(const phase of ['start','runtime','kill','throw','stdin','normal']){
  test('专服进程等待 close 后才释放租约，保留首次错误 '+phase,async t=>{
    const {workspace}=await fixture(t);
    const root=join(workspace,'survival-lease'),events=new EventEmitter();
    const first=new Error('进程首次异常'),later=new Error('后续异常');
    const child=Object.assign(events,{stdin:new PassThrough(),stdout:new PassThrough(),stderr:new PassThrough(),
      kill(){
        if(phase==='throw')throw first;
        events.emit('error',phase==='stdin'?later:first);
        return false;
      }});
    if(phase==='stdin')t.mock.method(child.stdin,'end',()=>{throw first;});
    const check=withSurvivalLease(workspace,async()=>{
      const owner=ownProcess(/** @type {Parameters<typeof ownProcess>[0]} */(/** @type {unknown} */(child)));
      if(phase==='start')child.emit('error',first);
      const stop=owner.stop('stop\n');
      assert.strictEqual(owner.stop(),stop);
      let closed=false,stopped=false;
      void owner.closed.then(()=>{closed=true;},()=>{closed=true;});
      void stop.then(()=>{stopped=true;},()=>{stopped=true;});
      try{
        if(phase==='runtime')child.emit('error',first);
        if(phase==='kill'||phase==='throw')owner.kill();
        if(phase!=='normal')child.emit('error',later);
        child.emit('exit',0,null);
        await new Promise(resolve=>setImmediate(resolve));
        assert.equal(closed,false);assert.equal(stopped,false);
        assert.equal(await exists(lockPath(root,'environment','craftbody-survival-1.21.1')),true);
      }finally{child.emit('close',0,null);}
      await stop;
    });
    if(phase==='normal')await check;
    else await assert.rejects(check,error=>error===first);
    assert.equal(await exists(root),false);
  });
}

for(const acquiring of [true,false])for(const persistent of [true,false]){
  test('专服租约仅用原句柄重试释放，区分回滚与正常收尾 '+(acquiring?'acquire':'run')+(persistent?' retained':' retry'),async t=>{
    const {workspace}=await fixture(t);
    const root=join(workspace,'survival-lease');
    const environment=lockPath(root,'environment','craftbody-survival-1.21.1');
    const account=lockPath(root,'account','craftbody_test');
    const open=fs.open,unlink=fs.unlink;
    const primary=Object.assign(new Error('原始错误'),{code:'ENOSPC'});
    let attempts=0;
    const create=t.mock.method(fs,'open',/** @type {typeof fs.open} */(async(path,flags,mode)=>{
      if(acquiring&&path===account)throw primary;
      return open(path,flags,mode);
    }));
    const remove=t.mock.method(fs,'unlink',/** @type {typeof fs.unlink} */(async path=>{
      if(path===(acquiring?environment:account)&&(++attempts===1||persistent))
        throw Object.assign(new Error('锁暂时被占用'),{code:'EPERM'});
      await unlink(path);
    }));
    /** @type {TestEnvironmentLeaseError|undefined} */let failure;
    try{
      const operation=withSurvivalLease(workspace,async()=>{
        assert.equal(acquiring,false);
        if(persistent)throw primary;
      });
      if(!acquiring&&!persistent)await operation;
      else await assert.rejects(operation,error=>{
        if(!(error instanceof TestEnvironmentLeaseError))return false;
        failure=error;return true;
      });
    }finally{create.mock.restore();remove.mock.restore();}
    assert.equal(attempts,2);
    if(failure){
      assert.equal(failure.code,acquiring?'acquisitionFailed':'releaseFailed');
      assert.strictEqual(failure.cause,primary);
    }
    if(!persistent){
      if(failure)assert.deepEqual(failure.cleanup,{status:'released',reason:null});
      assert.equal(await exists(root),false);
      return;
    }
    const owned=failure?.recoveryLease;
    assert.ok(owned);
    assert.deepEqual(failure?.cleanup,{status:'retained',reason:'releaseFailed'});
    assert.equal(owned.inspect().complete,!acquiring);
    assert.equal((await record(environment)).ownerToken,owned.ownerToken);
    assert.equal(await exists(account),!acquiring);
    await assert.rejects(withSurvivalLease(workspace,async()=>assert.fail()),{code:'EEXIST'});
    assert.deepEqual(await owned.release(),{status:'released',reason:null});
    assert.equal(await exists(environment),false);assert.equal(await exists(account),false);
  });
}

test('专服回调抛出的其他租约异常不能用来释放外部锁',async t=>{
  const {workspace,options}=await fixture(t);
  const other=await acquireTestEnvironmentLease(options);
  const error=new TestEnvironmentLeaseError('acquisitionFailed','其他环境失败。',null,
    {status:'retained',reason:'releaseFailed'},other);
  try{
    await assert.rejects(withSurvivalLease(workspace,async()=>{throw error;}),cause=>cause===error);
    assert.equal(other.inspect().status,'held');
    assert.equal(await exists(join(workspace,'survival-lease')),false);
  }finally{assert.equal((await other.release()).status,'released');}
});

const childProgram = `
  const {acquireTestEnvironmentLease}=await import(process.argv[1]);
  try {
    const lease=await acquireTestEnvironmentLease(JSON.parse(process.argv[2]));
    process.send({status:'acquired',token:lease.ownerToken},()=>{if(process.argv[3]==='abandon')process.disconnect();});
    if(process.argv[3]!=='abandon')process.on('message',async message=>{if(message==='release'){await lease.release();process.disconnect();}});
  } catch(error) {process.send({status:'failed',code:error.code,cleanup:error.cleanup},()=>process.disconnect());}
`;
/** @typedef {{status:string,token?:string,code?:string}} ChildLeaseMessage */
/** @typedef {{connected:boolean,send:(message:string,callback:(error:Error|null)=>void)=>unknown}} ChildReleasePort */
/** @param {ChildReleasePort} child @param {Promise<ChildLeaseMessage>} message @param {Promise<unknown[]>} closed @param {string} mode */
function childRelease(child, message, closed, mode) {
  /** @type {Promise<unknown[]>|null} */let releasing=null;
  /** @type {unknown} */let failure=null;
  let messagesSent=0;
  async function run() {
    try {
      const outcome=await message;
      if(outcome.status!=='acquired'&&outcome.status!=='failed')throw new Error('子进程租约结果无效。');
      if(outcome.status==='acquired'&&mode==='hold') {
        if(!child.connected)throw Object.assign(new Error('持有租约的子进程 IPC 已关闭。'),{code:'ERR_IPC_CHANNEL_CLOSED'});
        await new Promise(/** @param {(value?:unknown)=>void} resolve @param {(reason?:unknown)=>void} reject */(resolve,reject)=>{
          messagesSent+=1;
          try {child.send('release',error=>{if(error)reject(error);else resolve();});}catch(error){reject(error);}
        });
      }
      return await closed;
    } catch(error) {failure=error;throw error;}
  }
  function release() {if(releasing===null)releasing=run();return releasing;}
  return {release,inspect:()=>({messagesSent,failure})};
}
/** @param {import('node:test').TestContext} t @param {{lockRoot:string,environmentRef:string,usernames:string[]}} options @param {string} [mode] */
function childLease(t, options, mode = 'hold') {
  const child = spawn(process.execPath, ['--input-type=module','-e',childProgram,new URL('../tools/lib/test-environment-lease.mjs',import.meta.url).href,JSON.stringify(options),mode], { stdio:['ignore','pipe','pipe','ipc'], windowsHide:true });
  const closed = once(child,'close');
  const message = once(child,'message').then(([value]) => /** @type {ChildLeaseMessage} */ (value));
  const cleanup=childRelease({get connected(){return child.connected;},send:(value,callback)=>child.send(value,callback)},message,closed,mode);
  t.after(async () => {await cleanup.release();});
  return {message,closed,...cleanup};
}

test('释放先等待获取结果，失败进程即使 IPC 仍连接也不接收 release', async () => {
  /** @type {(value:ChildLeaseMessage)=>void} */let announce=()=>{throw new Error('结果 Promise 尚未初始化。');};
  /** @type {(value:unknown[])=>void} */let finish=()=>{throw new Error('关闭 Promise 尚未初始化。');};
  const message=new Promise(/** @param {(value:ChildLeaseMessage)=>void} resolve */resolve=>{announce=resolve;});
  const closed=new Promise(/** @param {(value:unknown[])=>void} resolve */resolve=>{finish=resolve;});
  let sends=0;
  /** @type {ChildReleasePort} */const child={connected:true,send(_value,callback){sends+=1;callback(null);}};
  const lease=childRelease(child,message,closed,'hold');
  const first=lease.release();assert.strictEqual(lease.release(),first);
  await Promise.resolve();assert.equal(sends,0);
  announce({status:'failed',code:'leaseOccupied'});
  await Promise.resolve();assert.equal(child.connected,true);assert.equal(sends,0);
  finish([0,null]);assert.deepEqual(await first,[0,null]);
  assert.strictEqual(lease.release(),first);assert.equal(lease.inspect().messagesSent,0);
  assert.equal(lease.inspect().failure,null);
});

test('已获取的 hold 子进程重复释放共用 Promise，成功发送一次并等待关闭', async () => {
  /** @type {(value:ChildLeaseMessage)=>void} */let announce=()=>{throw new Error('结果 Promise 尚未初始化。');};
  /** @type {(value:unknown[])=>void} */let finish=()=>{throw new Error('关闭 Promise 尚未初始化。');};
  const message=new Promise(/** @param {(value:ChildLeaseMessage)=>void} resolve */resolve=>{announce=resolve;});
  const closed=new Promise(/** @param {(value:unknown[])=>void} resolve */resolve=>{finish=resolve;});
  /** @type {string[]} */const messages=[];
  /** @type {ChildReleasePort} */const child={connected:true,send(value,callback){messages.push(value);callback(null);}};
  const lease=childRelease(child,message,closed,'hold');
  const first=lease.release();assert.strictEqual(lease.release(),first);
  await Promise.resolve();assert.deepEqual(messages,[]);
  announce({status:'acquired',token:'holder'});
  await Promise.resolve();assert.deepEqual(messages,['release']);
  assert.strictEqual(lease.release(),first);
  let completed=false;void first.then(()=>{completed=true;});
  await Promise.resolve();assert.equal(completed,false);
  finish([0,null]);assert.deepEqual(await first,[0,null]);
  assert.strictEqual(lease.release(),first);
  assert.equal(lease.inspect().messagesSent,1);assert.equal(lease.inspect().failure,null);
});


test('释放的 callback 与同步 IPC 错误保留原错误并使共享 Promise 拒绝', async () => {
  for(const method of ['callback','throw'])for(const code of ['EPIPE','ERR_IPC_CHANNEL_CLOSED','EUNKNOWN']) {
    const failure=Object.assign(new Error('注入 IPC 发送失败。'),{code});
    let sends=0;
    /** @type {ChildReleasePort} */const child={connected:true,send(_value,callback){sends+=1;if(method==='throw')throw failure;callback(failure);}};
    const lease=childRelease(child,Promise.resolve({status:'acquired'}),Promise.resolve([0,null]),'hold');
    const first=lease.release();
    await assert.rejects(first,error=>error===failure);
    assert.strictEqual(lease.release(),first);
    await assert.rejects(lease.release(),error=>error===failure);
    assert.strictEqual(lease.inspect().failure,failure);
    assert.equal(lease.inspect().messagesSent,1);assert.equal(sends,1);
  }
});

test('已获取租约但 IPC 提前关闭明确失败，abandon 模式只等待关闭', async () => {
  let sends=0;
  /** @type {ChildReleasePort} */const child={connected:false,send(_value,callback){sends+=1;callback(null);}};
  const hold=childRelease(child,Promise.resolve({status:'acquired'}),Promise.resolve([0,null]),'hold');
  await assert.rejects(hold.release(),error=>/** @type {{code?:string}} */(error).code==='ERR_IPC_CHANNEL_CLOSED');
  assert.equal(sends,0);assert.ok(hold.inspect().failure instanceof Error);
  const abandoned=childRelease({...child,connected:true},Promise.resolve({status:'acquired'}),Promise.resolve([0,null]),'abandon');
  const first=abandoned.release();assert.deepEqual(await first,[0,null]);
  assert.strictEqual(abandoned.release(),first);
  assert.equal(abandoned.inspect().messagesSent,0);assert.equal(abandoned.inspect().failure,null);assert.equal(sends,0);
});

test('环境与账号原子获取，名称规范化、随机令牌和重复释放稳定', async t => {
  const f=await fixture(t);
  const lease=await acquireTestEnvironmentLease(f.options);
  assert.equal(lease.environmentRef,'environment.a');
  assert.deepEqual(lease.usernames,['crafttesta','crafttestb']);
  assert.match(lease.ownerToken,/^[a-f0-9]{64}$/);
  assert.equal(lease.inspect().complete,true);assert.equal(lease.inspect().locks.length,3);
  assert.ok(Object.isFrozen(lease)&&Object.isFrozen(lease.usernames)&&Object.isFrozen(lease.inspect().locks));
  for(const item of lease.inspect().locks)assert.equal((await record(item.path)).ownerToken,lease.ownerToken);
  const [first,second]=await Promise.all([lease.release(),lease.release()]);
  assert.deepEqual(first,{status:'released',reason:null});assert.strictEqual(first,second);
  assert.strictEqual(await lease.release(),first);assert.equal(lease.inspect().locks.length,0);
});

test('两个实际Node进程竞争同义环境仅一方成功，后继租约不受旧令牌释放影响', async t => {
  const f=await fixture(t);
  const a=childLease(t,f.options);
  const b=childLease(t,{...f.options,environmentRef:'environment.a',usernames:['crafttesta','CRAFTTESTB']});
  const outcomes=await Promise.all([a.message,b.message]);
  assert.equal(outcomes.filter(value=>value.status==='acquired').length,1);
  assert.equal(outcomes.filter(value=>value.code==='leaseOccupied').length,1);
  const first=a.release();const second=b.release();
  assert.strictEqual(a.release(),first);assert.strictEqual(b.release(),second);
  await Promise.all([first,second]);
  assert.equal((await a.closed)[0],0);assert.equal((await b.closed)[0],0);
  for(const [index,child]of [a,b].entries()) {
    assert.equal(child.inspect().messagesSent,outcomes[index].status==='acquired'?1:0);
    assert.equal(child.inspect().failure,null);
  }
  const old=await acquireTestEnvironmentLease(f.options);await old.release();
  const next=await acquireTestEnvironmentLease(f.options);
  assert.notEqual(next.ownerToken,old.ownerToken);
  await old.release();assert.equal((await record(lockPath(f.lockRoot,'environment','environment.a'))).ownerToken,next.ownerToken);
  await next.release();
});

test('不同环境不能同时占用同一规范化账号，部分获取失败全量回滚自己的锁', async t => {
  const f=await fixture(t);
  const held=await acquireTestEnvironmentLease({...f.options,environmentRef:'held',usernames:['CraftTestB']});
  await rejected(()=>acquireTestEnvironmentLease({...f.options,environmentRef:'attempt',usernames:['CraftTestA','crafttestb']}),'leaseOccupied');
  assert.equal(await exists(lockPath(f.lockRoot,'environment','attempt')),false);
  assert.equal(await exists(lockPath(f.lockRoot,'account','crafttesta')),false);
  assert.equal((await record(lockPath(f.lockRoot,'account','crafttestb'))).ownerToken,held.ownerToken);
  await held.release();
});

test('持锁进程退出也不自动回收，未知或声明死亡的外来锁均保留', async t => {
  const f=await fixture(t);
  const child=childLease(t,f.options,'abandon');assert.equal((await child.message).status,'acquired');assert.equal((await child.closed)[0],0);
  await child.release();assert.equal(child.inspect().messagesSent,0);assert.equal(child.inspect().failure,null);
  const path=lockPath(f.lockRoot,'environment','environment.a');const before=await fs.readFile(path);
  await rejected(()=>acquireTestEnvironmentLease(f.options),'leaseOccupied');assert.deepEqual(await fs.readFile(path),before);
  await fs.unlink(path);
  for(const value of [{pid:0,state:'dead'},{}]) {
    await fs.writeFile(path,JSON.stringify(value));
    await rejected(()=>acquireTestEnvironmentLease(f.options),'leaseOccupied');assert.deepEqual(await record(path),value);await fs.unlink(path);
  }
});

test('相对目录、文件系统根、非法引用、账号别名重复及存取器在写入前拒绝', async t => {
  const f=await fixture(t);
  for(const lockRoot of ['relative','',resolve(f.lockRoot).split(/[\\/]/)[0]+(process.platform==='win32'?'\\':'/')])await rejected(()=>acquireTestEnvironmentLease({...f.options,lockRoot}),'invalidLockRoot');
  for(const environmentRef of ['../escape','a/b','a\\b',' a','.', 'a'.repeat(65)])await rejected(()=>acquireTestEnvironmentLease({...f.options,environmentRef}),'invalidIdentity');
  for(const usernames of [['CraftTestA','crafttesta'],['a'],['bad name'],['用户名'],[]])await rejected(()=>acquireTestEnvironmentLease({...f.options,usernames}),'invalidIdentity');
  let calls=0;const options={...f.options};Object.defineProperty(options,'lockRoot',{get(){calls++;return f.lockRoot;}});
  await rejected(()=>acquireTestEnvironmentLease(options),'invalidOptions');assert.equal(calls,0);
  assert.deepEqual(await fs.readdir(f.lockRoot),[]);
});

test('目录父链、子目录及最终锁对象的链接跳转拒绝且外部内容不变', async t => {
  const f=await fixture(t);const outside=join(f.workspace,'outside');await fs.mkdir(outside);await fs.writeFile(join(outside,'keep'),'kept');
  const type=process.platform==='win32'?'junction':'dir';
  const linked=join(f.workspace,'linked');await fs.symlink(outside,linked,type);
  await rejected(()=>acquireTestEnvironmentLease({...f.options,lockRoot:linked}),'unsafePath');
  await fs.symlink(outside,join(f.lockRoot,'accounts'),type);
  await rejected(()=>acquireTestEnvironmentLease(f.options),'unsafePath');await fs.unlink(join(f.lockRoot,'accounts'));
  await fs.mkdir(join(f.lockRoot,'accounts'));
  const final=lockPath(f.lockRoot,'account','crafttesta');await fs.symlink(outside,final,type);
  await rejected(()=>acquireTestEnvironmentLease(f.options),'unsafePath');
  assert.equal(await exists(lockPath(f.lockRoot,'environment','environment.a')),false);
  assert.equal(await fs.readFile(join(outside,'keep'),'utf8'),'kept');
  assert.deepEqual(await fs.readdir(outside),['keep']);
});

test('令牌改写或文件身份替换不释放任何锁，修复原持有文件后显式重试成功', async t => {
  const f=await fixture(t);const lease=await acquireTestEnvironmentLease(f.options);
  const path=lockPath(f.lockRoot,'account','crafttesta');const original=await fs.readFile(path,'utf8');
  const changed=JSON.parse(original);changed.ownerToken='0'.repeat(64);await fs.writeFile(path,JSON.stringify(changed));
  assert.deepEqual(await lease.release(),{status:'retained',reason:'ownershipMismatch'});assert.equal(lease.inspect().locks.length,3);
  await fs.writeFile(path,original);
  const saved=join(f.workspace,'saved-lock');await fs.rename(path,saved);await fs.writeFile(path,original);
  assert.deepEqual(await lease.release(),{status:'retained',reason:'lockChanged'});
  assert.equal(await exists(lockPath(f.lockRoot,'environment','environment.a')),true);
  await fs.unlink(path);await fs.rename(saved,path);
  assert.deepEqual(await lease.release(),{status:'released',reason:null});
});

test('释放时根目录替换或账号链接跳转保留环境，恢复原路径后允许重试', async t => {
  const f=await fixture(t);const lease=await acquireTestEnvironmentLease(f.options);
  const original=join(f.workspace,'original');await fs.rename(f.lockRoot,original);await fs.mkdir(f.lockRoot);
  assert.deepEqual(await lease.release(),{status:'retained',reason:'unsafePath'});
  await fs.rmdir(f.lockRoot);await fs.rename(original,f.lockRoot);
  const account=lockPath(f.lockRoot,'account','crafttesta');const saved=join(f.workspace,'saved');await fs.rename(account,saved);
  const outside=join(f.workspace,'outside');await fs.mkdir(outside);await fs.symlink(outside,account,process.platform==='win32'?'junction':'dir');
  assert.deepEqual(await lease.release(),{status:'retained',reason:'unsafePath'});
  assert.equal(await exists(lockPath(f.lockRoot,'environment','environment.a')),true);
  await fs.unlink(account);await fs.rename(saved,account);assert.equal((await lease.release()).status,'released');
});

test('账号释放IO失败保留环境锁，恢复IO后重试只处理尚持有的锁', async t => {
  const f=await fixture(t);const lease=await acquireTestEnvironmentLease(f.options);
  const blocked=lockPath(f.lockRoot,'account','crafttesta');const originalUnlink=fs.unlink;
  const fault=t.mock.method(fs,'unlink',/** @param {import('node:fs').PathLike} path */async path=>{if(path===blocked)throw Object.assign(new Error('注入删除失败。'),{code:'EACCES'});return originalUnlink(path);});
  assert.deepEqual(await lease.release(),{status:'retained',reason:'releaseFailed'});
  assert.equal(await exists(lockPath(f.lockRoot,'environment','environment.a')),true);
  assert.equal(await exists(lockPath(f.lockRoot,'account','crafttestb')),false);
  fault.mock.restore();assert.deepEqual(await lease.release(),{status:'released',reason:null});
});

test('获取失败回滚受阻保留环境和恢复句柄，修复后显式清理且外来锁不变', async t => {
  const f=await fixture(t);await groups(f.lockRoot);
  const foreign=lockPath(f.lockRoot,'account','crafttestb');await fs.writeFile(foreign,'foreign-lock');
  const blocked=lockPath(f.lockRoot,'account','crafttesta');const originalUnlink=fs.unlink;
  const fault=t.mock.method(fs,'unlink',/** @param {import('node:fs').PathLike} path */async path=>{if(path===blocked)throw Object.assign(new Error('注入回滚失败。'),{code:'EACCES'});return originalUnlink(path);});
  /** @type {TestEnvironmentLeaseError|undefined} */let failure;
  await assert.rejects(()=>acquireTestEnvironmentLease(f.options),error=>{if(!(error instanceof TestEnvironmentLeaseError))return false;failure=error;return error.code==='leaseOccupied';});
  assert.ok(failure?.recoveryLease);assert.deepEqual(failure.cleanup,{status:'retained',reason:'releaseFailed'});
  assert.equal(failure.recoveryLease.inspect().complete,false);
  assert.equal(await exists(lockPath(f.lockRoot,'environment','environment.a')),true);
  fault.mock.restore();assert.equal((await failure.recoveryLease.release()).status,'released');
  assert.equal(await fs.readFile(foreign,'utf8'),'foreign-lock');
});
