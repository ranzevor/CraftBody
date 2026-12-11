import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { acquireTestEnvironmentLease, TestEnvironmentLeaseError } from '../tools/lib/test-environment-lease.mjs';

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
