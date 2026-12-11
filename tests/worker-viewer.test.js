import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createWorkerSupervisor } from '../src/workers/supervisor.js';
import { createMonotonicClock } from '../src/sessions/clock.js';
import { normalizeConfigurationContract, createWorkerConfigurationContract } from '../src/bootstrap/configuration.js';
import { createWorkerViewerSource } from '../src/viewer/workerSource.js';

/** @param {import('node:test').TestContext} t */
async function fixture(t) {
  const clock=createMonotonicClock();
  const supervisor=createWorkerSupervisor({clock,environment:process.env,maxBots:2,startupTimeoutMs:15000,shutdownTimeoutMs:5000});
  t.after(async()=>{await supervisor.dispose();clock.dispose();});
  const config=normalizeConfigurationContract({schemaVersion:1,bots:[{name:'A',username:'Viewer_A'},{name:'B',username:'Viewer_B'}],
    web:{enabled:true,auth:{localPrincipal:'local'}},authorization:{principals:[{name:'local',auth:{mode:'localToken'},roles:['viewer'],botNames:['A','B']}]},
    viewer:{enabled:true,maxClientsPerBot:2}},process.cwd());
  const a=await supervisor.start(createWorkerConfigurationContract(config,'A'));
  const b=await supervisor.start(createWorkerConfigurationContract(config,'B'));
  return {a,b,supervisor};
}

test('真实IPC观看订阅按Bot持有，空闲next可关闭且玩家grant不能调用', {timeout:20000},async t=>{
  const {a,b}=await fixture(t),subscriptionRef=randomUUID(),grantRef=randomUUID();
  await a.invoke('player.open',{applicationRef:grantRef});
  await assert.rejects(a.invoke('viewer.open',{subscriptionRef,resourceRevision:'a'.repeat(64)},{grantRef}),{code:'workerRequestRejected'});
  await a.invoke('viewer.open',{subscriptionRef,resourceRevision:'a'.repeat(64)});
  assert.equal((await a.invoke('bot.inspect',{})).channel.viewerSubscriptions,1);
  assert.equal((await b.invoke('bot.inspect',{})).channel.viewerSubscriptions,0);
  const waiting=a.invoke('viewer.next',{subscriptionRef});
  await a.invoke('viewer.close',{subscriptionRef});
  assert.deepEqual(await waiting,{done:true,message:null});
  assert.equal((await a.invoke('bot.inspect',{})).channel.viewerSubscriptions,0);
  await a.invoke('player.close',{applicationRef:grantRef});
});

test('观看达到单Bot额度时明确拒绝，关闭后可以重新订阅', {timeout:20000},async t=>{
  const {a}=await fixture(t),refs=[randomUUID(),randomUUID(),randomUUID()];
  for(const subscriptionRef of refs.slice(0,2))await a.invoke('viewer.open',{subscriptionRef,resourceRevision:'a'.repeat(64)});
  await assert.rejects(a.invoke('viewer.open',{subscriptionRef:refs[2],resourceRevision:'a'.repeat(64)}),{code:'workerRequestRejected'});
  await a.invoke('viewer.close',{subscriptionRef:refs[0]});
  await a.invoke('viewer.open',{subscriptionRef:refs[2],resourceRevision:'a'.repeat(64)});
  assert.equal((await a.invoke('bot.inspect',{})).channel.viewerSubscriptions,2);
  for(const subscriptionRef of refs)await a.invoke('viewer.close',{subscriptionRef});
});

test('主进程ViewerSource的取消和关闭均释放原worker订阅', {timeout:20000},async t=>{
  const {a}=await fixture(t),controller=new AbortController();
  const source=createWorkerViewerSource({worker:a,resources:{
    models:async()=>({revision:'a'.repeat(64),models:[],atlas:{url:'/atlas.png',columns:1,rows:1},nextCursor:null}),
    resource:async()=>({mimeType:'image/png',bytes:new Uint8Array()})
  }});
  const stream=await source.open({signal:controller.signal});
  assert.equal((await a.invoke('bot.inspect',{})).channel.viewerSubscriptions,1);
  const waiting=stream.next();controller.abort();
  await assert.rejects(waiting);
  await stream.close();assert.equal((await source.dispose()).status,'closed');
  assert.equal((await a.invoke('bot.inspect',{})).channel.viewerSubscriptions,0);
});

test('连接代次改变后仍释放原观看订阅及挂起读取', {timeout:20000},async t=>{
  const {a}=await fixture(t),subscriptionRef=randomUUID();
  await a.invoke('viewer.open',{subscriptionRef,resourceRevision:'a'.repeat(64)});
  const waiting=a.invoke('viewer.next',{subscriptionRef});
  const [connected,closed]=await Promise.all([
    a.invoke('bot.connect',{}),
    a.invoke('viewer.close',{subscriptionRef})
  ]);
  assert.equal(connected.status,'accepted');
  assert.deepEqual(closed,{closed:true});
  assert.deepEqual(await waiting,{done:true,message:null});
  assert.equal((await a.invoke('bot.inspect',{})).channel.viewerSubscriptions,0);
  await a.invoke('viewer.close',{subscriptionRef});
  await a.invoke('bot.disconnect',{});
});
