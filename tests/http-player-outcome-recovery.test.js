import test from 'node:test';
import assert from 'node:assert/strict';
import { createWebRequestJournal } from '../src/management/requestJournal.js';
import { httpFixture, until } from './helpers/httpApplication.js';
import { request as rawRequest } from 'node:http';
import { PlayerToolError } from '../src/application/playerTools.js';
import { playerFailure } from '../src/contracts/player-results.js';

test('实际请求日志承接规范unknown玩家结果，列表、原结果查询和重复键保持未知且不重发', async () => {
  let cancelled = 0;
  const journal = createWebRequestJournal({ cancel: () => { cancelled++; } });
  try {
    const ticket = journal.begin('unknown-player', 'a'.repeat(64));
    const result = playerFailure('actionUnavailable', '请求执行结果未确认，请先查询。', true);
    assert.equal(ticket.complete({ status: 422, body: { ok: false, result } }), true);
    const value = await ticket.done;
    assert.equal(journal.list().requests[0].outcomeUnconfirmed, true);
    assert.deepEqual(journal.lookup('unknown-player')?.response, value);
    const replay = journal.begin('unknown-player', 'a'.repeat(64));
    assert.equal(replay.fresh, false); assert.deepEqual(await replay.done, value); assert.equal(cancelled, 0);
    const refusal = journal.begin('rejected-player', 'b'.repeat(64));
    refusal.complete({ status: 422, body: { ok: false, result: playerFailure('roleRequired', '请选择有权使用的角色。') } });
    assert.equal(journal.list().requests[1].outcomeUnconfirmed, false);
  } finally { await journal.dispose(); }
});


test('真实HTTP已入队后未知响应保持原请求；查询unknown目标的成功响应不被误标为自身未知',async t=>{
 const f=await httpFixture({unknownEffects:true});t.after(f.close);
 const login=await f.login(),other=await f.login();
 /** @type {any} */let receipt;
 // 故障注入在实际application入队之后；并不声称实际游戏效果已经发生。
 f.setAfterCall(result=>{receipt=result;throw new PlayerToolError('actionUnavailable','响应在接受后失去确认，请先查询。',true);});
 const body={requestId:'accepted-response-lost',name:'wait_for',arguments:{intent:'duration',durationMs:50}};
 const unknown=await f.request('/api/player/call',{headers:login.headers,body});
 assert.equal(unknown.status,422);assert.equal(unknown.body.result.kind,'result');assert.equal(unknown.body.result.outcome,'unknown');
 assert.equal(unknown.body.result.error.retry,'inspect_first');assert.equal(receipt.kind,'accepted');
 assert.equal(f.executions,1);assert.equal(f.game.bots[0].queue.inspect().retained,1);
 assert.deepEqual(await f.request('/api/player/call',{headers:login.headers,body}).then(row=>row.body),unknown.body);assert.equal(f.executions,1);
 const recovered=await f.request('/api/requests/by-id/accepted-response-lost',{headers:login.headers});
 assert.equal(recovered.status,200);assert.equal(recovered.body.request.response.status,422);assert.deepEqual(recovered.body.request.response.body,unknown.body);
 const listed=await f.request('/api/requests',{headers:login.headers});
 assert.deepEqual(listed.body.requests,[{requestId:body.requestId,state:'completed',status:422,outcomeUnconfirmed:true,canAcknowledge:false}]);
 assert.equal((await f.request('/api/requests/by-id/accepted-response-lost',{headers:other.headers})).status,404);
 assert.deepEqual((await f.request('/api/requests',{headers:other.headers})).body.requests,[]);
 f.setAfterCall(null);f.clock.advanceTo(50);for(let i=0;i<100;i++)await Promise.resolve();
 const query=await f.request('/api/player/call',{headers:login.headers,body:{requestId:'query-original',name:'inspect_operations',arguments:{intent:'status',operationRef:receipt.operation.ref}}});
 assert.equal(query.status,200);assert.equal(query.body.result.kind,'result');assert.equal(query.body.result.outcome,'achieved');
 assert.equal(query.body.result.data.operation.outcome,'unknown');assert.equal(query.body.result.data.operation.error.retry,'inspect_first');
 const after=await f.request('/api/requests',{headers:login.headers});
 assert.deepEqual(after.body.requests.map(/** @param {any} row */row=>row.outcomeUnconfirmed),[true,false]);
 assert.equal(f.executions,2);assert.equal(f.game.bots[0].queue.inspect().retained,1);
 const original=await f.request('/api/requests/by-id/accepted-response-lost',{headers:login.headers});
 assert.deepEqual(original.body.request.response.body,unknown.body);
 const foreign=await f.request('/api/player/call',{headers:other.headers,body:{requestId:'foreign-operation',name:'inspect_operations',arguments:{intent:'status',operationRef:receipt.operation.ref}}});
 assert.equal(foreign.status,422);assert.equal(foreign.body.result.error.code,'OPERATION_NOT_FOUND');
});


test('普通客户端仅凭实际HTTP未知响应及原requestId定位已受理操作，不依赖测试钩子引用',async t=>{
 const f=await httpFixture({unknownEffects:true});t.after(f.close);
 const login=await f.login(),other=await f.login();
 // 钩子只模拟接受后响应故障，不读取或保存操作引用。
 f.setAfterCall(()=>{throw new PlayerToolError('actionUnavailable','接受后的响应未确认，请查询原操作。',true);});
 const body={requestId:'ordinary-recovery',name:'wait_for',arguments:{intent:'duration',durationMs:50}};
 const unknown=await f.request('/api/player/call',{headers:login.headers,body});
 assert.equal(unknown.status,422);assert.equal(unknown.body.result.outcome,'unknown');
 const operation=unknown.body.result.operation;assert.ok(operation);assert.equal(typeof operation.ref,'string');
 assert.ok(['queued','running'].includes(operation.state));assert.equal(unknown.body.result.error.retry,'inspect_first');
 const original=await f.request('/api/requests/by-id/ordinary-recovery',{headers:login.headers});
 assert.deepEqual(original.body.request.response.body.result.operation,operation);
 const replay=await f.request('/api/player/call',{headers:login.headers,body});assert.deepEqual(replay.body,unknown.body);
 assert.equal(f.executions,1);assert.equal(f.game.bots[0].queue.inspect().retained,1);
 f.setAfterCall(null);f.clock.advanceTo(50);for(let i=0;i<100;i++)await Promise.resolve();
 const query=await f.request('/api/player/call',{headers:login.headers,body:{requestId:'ordinary-query',name:'inspect_operations',arguments:{intent:'status',operationRef:operation.ref}}});
 assert.equal(query.status,200);assert.equal(query.body.result.outcome,'achieved');assert.equal(query.body.result.data.operation.ref,operation.ref);
 assert.equal(query.body.result.data.operation.outcome,'unknown');
 const foreign=await f.request('/api/player/call',{headers:other.headers,body:{requestId:'foreign-handle',name:'inspect_operations',arguments:{intent:'status',operationRef:operation.ref}}});
 assert.equal(foreign.status,422);assert.equal(foreign.body.result.error.code,'OPERATION_NOT_FOUND');
 assert.equal((await f.request('/api/requests/by-id/ordinary-recovery',{headers:other.headers})).status,404);
});


test('GET 玩家观察独立分配请求键，异常时与 POST 读取一样不附写操作事实',async t=>{
 /** @type {string[]} */const keys=[];
 const f=await httpFixture({onPlayerCall:(/** @type {string} */name,/** @type {{requestKey:string}} */request)=>{
   keys.push(request.requestKey);
   if(name==='inspect_inventory')throw new PlayerToolError('effectUnconfirmed','其他操作',true);
 }});t.after(f.close);
 const {headers}=await f.login();
 const started=await f.request('/api/player/call',{headers,body:{requestId:'http-read',name:'wait_for',arguments:{intent:'duration',durationMs:500}}});
 assert.equal(started.body.result.kind,'accepted');
 const role=(await f.request('/api/player/roles',{headers})).body.result.data.roles[0];
 const path='/api/player/roles/'+role.roleRef+'/inventory';
 for(let i=0;i<2;i++){
   const result=await f.request(path,{headers});
   assert.equal(result.status,422);assert.equal(result.body.result.error.code,'INVALID_RESULT');
   assert.equal(Object.hasOwn(result.body.result,'operation'),false);
   assert.doesNotMatch(JSON.stringify(result.body),/其他操作/);
 }
 assert.equal(new Set(keys).size,4);assert.equal(keys[0],'http-read');
 for(const key of keys.slice(1))assert.doesNotMatch(key,/^[A-Za-z0-9_.-]{1,128}$/);
 assert.equal(f.game.bots[0].queue.list()[0]?.status,'running');
});

test('HTTP 观察到期只取消自身，原记录与重放均不恢复外部动作凭据',async t=>{
 let reads=0;
 const f=await httpFixture({requestTimeoutMs:100,getAcceptedOperation:()=>{reads++;return {ref:'foreign',state:'queued'};}});
 t.after(f.close);const {headers}=await f.login();
 /** @type {()=>void} */let release=()=>{};
 const gate=new Promise(/** @param {(value?:void)=>void} resolve */resolve=>{release=resolve;});
 f.setHold(()=>gate);
 const body={requestId:'read-timeout',name:'get_game_context',arguments:{intent:'survival'}};
 const pending=f.request('/api/player/call',{headers,body});
 await until(()=>f.executions===1);f.clock.advanceTo(100);
 const expired=await pending;release();f.setHold(null);
 assert.equal(expired.status,504);assert.equal(Object.hasOwn(expired.body.error,'operation'),false);
 const saved=(await f.request('/api/requests/by-id/read-timeout',{headers})).body.request.response;
 assert.equal(saved.status,503);assert.equal(Object.hasOwn(saved.body.error,'operation'),false);
 assert.deepEqual((await f.request('/api/player/call',{headers,body})).body,saved.body);
 assert.equal(f.executions,1);assert.equal(reads,0);
});

test('读取的容量回退与关闭保留首次登记的类型，撤销信号不按键取消写操作',async()=>{
 let touched=0;
 const journal=createWebRequestJournal({maxResponseBytes:1024,cancel:()=>{touched++;},
   getAcceptedOperation:()=>{touched++;return {ref:'foreign',state:'queued'};}});
 const read=journal.begin('read','b'.repeat(64),{readOnly:true});
 const again=journal.begin('read','b'.repeat(64));
 assert.equal(again.fresh,false);
 again.complete({status:200,body:{result:'x'.repeat(1200)}});
 const closing=journal.begin('closing','c'.repeat(64),{readOnly:true});
 await journal.dispose();
 for(const ticket of [read,closing]){
   const response=await ticket.done;
   assert.equal(response.status,503);
   assert.doesNotMatch(JSON.stringify(response),/foreign/);
   assert.equal(ticket.signal.aborted,true);
 }
 assert.equal(touched,0);
});

test('普通客户端从真实HTTP超时原日志恢复接受句柄，迟到响应不能覆盖未知记录',async t=>{
 const f=await httpFixture({requestTimeoutMs:100});t.after(f.close);const login=await f.login();
 /** @type {()=>void} */let release=()=>{};
 const gate=new Promise(/** @param {(value?:void)=>void} resolve */resolve=>{release=resolve;});f.setHold(()=>gate);
 const args={requestId:'deadline-recovery',name:'wait_for',arguments:{intent:'duration',durationMs:50,timeoutMs:99}};
 const pending=f.request('/api/player/call',{headers:login.headers,body:args});
 await until(()=>f.executions===1);f.clock.advanceTo(50);await until(()=>f.game.bots[0].queue.list()[0]?.status==='succeeded');
 f.clock.advanceTo(100);const response=await pending;
 assert.equal(response.status,504);assert.ok(response.body.error.operation);
 const original=await f.request('/api/requests/by-id/deadline-recovery',{headers:login.headers}),saved=original.body.request.response;
 assert.equal(saved.status,503);assert.equal(saved.body.error.outcomeUnconfirmed,true);
 assert.deepEqual(saved.body.error.operation,response.body.error.operation);
 release();f.setHold(null);await until(()=>f.game.bots[0].queue.list()[0]?.status==='succeeded');
 const replay=await f.request('/api/player/call',{headers:login.headers,body:args});assert.deepEqual(replay.body,saved.body);assert.equal(f.executions,1);
 const query=await f.request('/api/player/call',{headers:login.headers,body:{requestId:'deadline-query',name:'inspect_operations',arguments:{intent:'status',operationRef:saved.body.error.operation.ref}}});
 assert.equal(query.status,200);assert.equal(query.body.result.data.operation.state,'completed');assert.equal(query.body.result.data.operation.outcome,'achieved');
});
test('真实HTTP客户端在接受后断链，重连只查询原requestId取得已保存回执',async t=>{
 const f=await httpFixture();t.after(f.close);const login=await f.login();
 /** @type {()=>void} */let release=()=>{};
 const gate=new Promise(/** @param {(value?:void)=>void} resolve */resolve=>{release=resolve;});f.setHold(()=>gate);
 const args={requestId:'socket-abandoned',name:'wait_for',arguments:{intent:'duration',durationMs:50}},bytes=Buffer.from(JSON.stringify(args));
 const request=rawRequest(f.server.origin+'/api/player/call',{method:'POST',headers:{...login.headers,'content-type':'application/json','content-length':String(bytes.length)}});
 const closed=new Promise(/** @param {(error:Error)=>void} resolve */resolve=>{request.once('error',resolve);});
 request.end(bytes);await until(()=>f.executions===1);request.destroy(Error('client deliberately disconnected before delivery'));await closed;
 const pending=await f.request('/api/requests/by-id/socket-abandoned',{headers:login.headers});assert.equal(pending.body.request.state,'pending');
 release();f.setHold(null);
 /** @type {any} */let saved;
 for(let i=0;i<30;i++){const row=await f.request('/api/requests/by-id/socket-abandoned',{headers:login.headers});if(row.body.request.state==='completed'){saved=row.body.request.response;break;}}
 assert.ok(saved);assert.equal(saved.status,200);assert.equal(saved.body.result.kind,'accepted');assert.ok(saved.body.result.operation.ref);
 assert.equal(f.executions,1);assert.equal(f.game.bots[0].queue.inspect().retained,1);
});


for(const mode of ['complete','dispose'])test('恢复回调重入'+mode+'不能改写先完成的请求或重复计费',async()=>{
 /** @type {ReturnType<ReturnType<typeof createWebRequestJournal>['begin']>|null} */let ticket=null;
 /** @type {ReturnType<typeof createWebRequestJournal>} */let journal;let first=true;
 journal=createWebRequestJournal({cancel:()=>{},maxEntries:1,maxBytes:4096,maxResponseBytes:1024,getAcceptedOperation:()=>{
  if(first){first=false;assert.ok(ticket);if(mode==='complete')ticket.complete({status:200,body:{ok:true,result:{marker:1}}});else void journal.dispose();}
  return {ref:'public-ref',state:'queued'};
 }});
 try{
  ticket=journal.begin('reentrant','a'.repeat(64));const completed=ticket.complete({status:200,body:{tooLarge:'x'.repeat(2000)}}),done=await ticket.done;
  if(mode==='complete')assert.deepEqual(journal.lookup('reentrant')?.response,done);
  else assert.equal(done.body.error&&/** @type {any} */(done.body.error).code,'sessionClosed');
  assert.equal(journal.inspect().retainedBytes,Buffer.byteLength(JSON.stringify(done),'utf8'));
  assert.equal(completed,false);
 }finally{await journal.dispose();}
});
for(const scenario of [
 {name:'retained-bytes',ref:'汉'.repeat(200),maxBytes:512},
 {name:'response-bytes',ref:String.fromCharCode(1).repeat(160),maxBytes:4096}
])test('恢复fallback的合法opaque句柄不能突破'+scenario.name,async()=>{
 const journal=createWebRequestJournal({cancel:()=>{},getAcceptedOperation:()=>({ref:scenario.ref,state:'queued'}),maxEntries:1,maxBytes:scenario.maxBytes,maxResponseBytes:1024});
 try{
  const ticket=journal.begin('bounded-fallback','a'.repeat(64));ticket.complete({status:200,body:{large:'x'.repeat(2000)}});const done=await ticket.done;
  const bytes=Buffer.byteLength(JSON.stringify(done),'utf8');
  assert.ok(bytes<=1024);assert.ok(journal.inspect().retainedBytes<=scenario.maxBytes);
  assert.equal(journal.inspect().retainedBytes,bytes);assert.deepEqual(journal.lookup('bounded-fallback')?.response,done);
  assert.equal(/** @type {any} */(done.body.error).outcomeUnconfirmed,true);
 }finally{await journal.dispose();}
});
for(const change of ['idle-expiry','logout'])test('会话失效后'+change+'的未交付请求不投影旧接受句柄',async t=>{
 const f=await httpFixture({requestTimeoutMs:120000,sessionTtlMs:120000,idleTimeoutMs:60000});t.after(f.close);const login=await f.login();
 /** @type {()=>void} */let release=()=>{};
 const gate=new Promise(/** @param {(value?:void)=>void} resolve */resolve=>{release=resolve;});f.setHold(()=>gate);
 const pending=f.request('/api/player/call',{headers:login.headers,body:{requestId:'retired-owner',name:'wait_for',arguments:{intent:'duration',durationMs:50}}});
 await until(()=>f.executions===1);f.clock.advanceTo(50);await until(()=>f.game.bots[0].queue.list()[0]?.status==='succeeded');
 if(change==='idle-expiry')f.clock.advanceTo(60001);
 else assert.equal((await f.request('/api/session/logout',{headers:login.headers,body:{}})).status,200);
 release();f.setHold(null);const result=await pending;
 assert.equal(result.status,401);assert.equal(result.body.error.outcomeUnconfirmed,true);
 assert.equal(Object.hasOwn(result.body.error,'operation'),false);assert.equal(Object.hasOwn(result.body,'result'),false);
});
