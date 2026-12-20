import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createMcpEventResources } from '../src/adapters/mcp/eventResources.js';
import { PassThrough, Writable } from 'node:stream';
import { spawn, spawnSync } from 'node:child_process';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { validatePlayerResult } from '../src/application/playerResults.js';
import { createMcpStdioServer } from '../src/adapters/mcp/stdio.js';
import { playerFailure } from '../src/contracts/player-results.js';
import { PlayerToolError } from '../src/application/playerTools.js';
import { createWorkerPlayerApplication } from '../src/application/workerPlayer.js';
import { playerApplicationFixture,unavailableCapability } from './helpers/playerApplication.js';
import { FakeClock } from './helpers/fakeClock.js';
const flush = async () => { for (let i = 0; i < 100; i++) await Promise.resolve(); await new Promise(resolve => setImmediate(resolve)); };

test('冷启动的协议握手无需编译动作回执，首次动作分派前须准备好控制和查询回执',async t=>{
  const compile=t.mock.method(Ajv2020.prototype,'compile');
  /** @type {number[]} */const counts=[];
  try{
    const f=fixture({},{
      async call(){
        const before=compile.mock.callCount();
        const target=/** @type {const} */({kind:'result',outcome:'not_applicable',data:{targetOperation:null,changed:false}});
        validatePlayerResult('control_operations',target);
        validatePlayerResult('inspect_operations',{kind:'result',outcome:'achieved',data:{operations:[],nextCursor:null,complete:true}});
        counts.push(compile.mock.callCount()-before);
        return target;
      }
    });
    t.after(f.close);await f.initialize();
    assert.equal(compile.mock.callCount(),0);
    f.send({jsonrpc:'2.0',id:'control',method:'tools/call',params:{name:'control_operations',arguments:{intent:'interrupt'}}});
    await flush();
    assert.deepEqual(counts,[0]);assert.equal(f.messages.at(-1).result.structuredContent.data.changed,false);
  }finally{compile.mock.restore();}
});

test('只读世界查询拒绝不相干的受理引用与操作错误，正常超时仍可辨认',async t=>{
  let wrong=false,lookups=0;
  const f=fixture({},{
    async call(){throw new PlayerToolError(wrong?'effectUnconfirmed':'requestTimeout',wrong?'其他操作':'等待超时。',true);},
    getAcceptedOperation:()=>{lookups++;return {ref:'foreign',state:'queued'};}
  });
  t.after(f.close);await f.initialize();
  for(const id of ['wait','error']){
    wrong=id==='error';
    f.send({jsonrpc:'2.0',id,method:'tools/call',params:{name:'observe_world',arguments:{intent:'region'}}});
    await flush();
    const response=f.messages.at(-1).result;
    assert.equal(response.isError,true);
    assert.equal(response.structuredContent.error.code,wrong?'INVALID_RESULT':'BUDGET_EXCEEDED');
    assert.equal(response.structuredContent.outcome,'unknown');
    assert.equal(response.structuredContent.operation,undefined);
    assert.doesNotMatch(JSON.stringify(response),/其他操作|foreign/);
  }
  assert.equal(lookups,0);
});

test('分派前已超期的读写都不恢复受理引用，查询超时仍给出读取提示',async t=>{
  let armed=false,unexpected=0;
  const base=new FakeClock();
  const clock={nowMonoMs:()=>base.nowMonoMs(),waitUntil:base.waitUntil.bind(base),
    scheduleAt(/** @type {number} */ deadline,/** @type {()=>void} */callback){
      const release=base.scheduleAt(deadline,callback);
      if(armed)base.advanceTo(deadline,{deferCallbacks:true});
      return release;
    }};
  const f=fixture({clock,requestTimeoutMs:10},{
    call:async()=>{unexpected++;throw Error();},cancelRequest:()=>{unexpected++;return true;},
    getAcceptedOperation:()=>{unexpected++;return {ref:'foreign',state:'queued'};}
  });t.after(f.close);await f.initialize();armed=true;
  for(const name of ['observe_world','wait_for']){
    const args=name==='wait_for'?{intent:'duration',durationMs:100}:{intent:'build_preview'};
    f.send({jsonrpc:'2.0',id:name,method:'tools/call',params:{name,arguments:args}});
    await flush();
    const answer=f.messages.at(-1).result.structuredContent;
    assert.equal(answer.error.code,'BUDGET_EXCEEDED');assert.equal(answer.operation,undefined);
    if(name==='observe_world')assert.match(answer.error.message,/重新查询/);
  }
  armed=false;
  assert.equal(unexpected,0);
});

test('工作进程在分派前拒绝旧角色状态时可重查，真正的未决效果仍需先核对',async t=>{
  let uncertain=false;
  const f=fixture({},{async call(){
    throw new PlayerToolError('sessionChanged','角色状态已改变，请重新查询。',uncertain);
  }});
  t.after(f.close);await f.initialize();
  for(const id of ['changed','uncertain']){
    uncertain=id==='uncertain';
    f.send({jsonrpc:'2.0',id,method:'tools/call',params:{name:'inspect_inventory',arguments:{intent:'inventory'}}});
    await flush();
    const reply=f.messages.at(-1).result.structuredContent;
    assert.equal(reply.kind,uncertain?'result':'rejected');
    assert.equal(reply.error.code,'SESSION_CHANGED');
    assert.equal(reply.error.retry,uncertain?'inspect_first':'safe');
    assert.equal(reply.outcome,uncertain?'unknown':undefined);
  }
});
/** @param {Record<string,any>} [options] @param {Partial<import('../src/contracts/player-application.js').PlayerApplicationPort>} [application] @param {boolean} [unknownEffects] */
function fixture(options = {}, application = {}, unknownEffects = false) {
  const clock = new FakeClock(), f = playerApplicationFixture({ clock, unknownEffects }), input = new PassThrough();
  /** @type {any[]} */ const messages = [];
  const output = new Writable({ write(chunk, encoding, callback) { messages.push(JSON.parse(chunk.toString('utf8'))); callback(); } });
  const server = createMcpStdioServer({ application: { ...f.application, ...application }, input, output, clock, onClose: f.close, ...options });
  /** @param {any} value */ const send = value => input.write(Buffer.from(JSON.stringify(value) + '\n'));
  /** @param {object} [capabilities] */
  async function initialize(capabilities={}) {
    send({ jsonrpc: '2.0', id: 'init', method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities, clientInfo: { name: 'probe', version: '1' } } });
    send({ jsonrpc: '2.0', method: 'notifications/initialized' }); await flush();
  }
  async function listTools() {
    /** @type {any[]} */ const tools = [];
    /** @type {string|undefined} */ let cursor;
    for (let index = 0; index < 24; index++) {
      const id = 'catalog-list-' + index;
      send({ jsonrpc: '2.0', id, method: 'tools/list', params: cursor === undefined ? {} : { cursor } }); await flush();
      const response = messages.find(value => value.id === id); assert.equal(response?.error, undefined);
      assert.ok(response?.result?.tools?.length > 0); tools.push(...response.result.tools); cursor = response.result.nextCursor;
      if (cursor === undefined) return tools;
    }
    throw Error('工具目录未终结');
  }
  async function close() { await server.dispose(); input.destroy(); output.destroy(); }
  return { f, clock, input, output, messages, server, send, initialize, listTools, close };
}

/** @param {ReturnType<typeof fixture>} server */
async function eventClient(server){
  await server.initialize({experimental:{craftbodyEvents:{version:1}}});
  const capabilities=server.messages.find(row=>row.id==='init').result.capabilities;
  assert.deepEqual(capabilities,{tools:{},resources:{subscribe:true},experimental:{craftbodyEvents:{version:1}}});
  let id=0;
  /** @param {string} method @param {object} [params] @param {string} [key] */
  async function send(method,params={},key='event-'+ ++id){
    server.send({jsonrpc:'2.0',method,params,id:key});
    await flush();
    const row=server.messages.find(value=>value.id===key);
    assert.ok(row,'未收到 '+method+' 回执。');
    return row;
  }
  const roles=(await send('tools/call',{name:'get_game_context',arguments:{intent:'roles'}})).result.structuredContent.data.roles;
  const uris=roles.map((/** @type {any} */ role)=>'craftbody://events/'+encodeURIComponent(role.roleRef));
  const notices=()=>server.messages.filter(row=>row.method==='notifications/resources/updated');
  const records=()=>notices().map(row=>row.params._meta.craftbodyEvent);
  const wait=(/** @type {string} */ roleRef)=>send('tools/call',{name:'wait_for',arguments:{intent:'duration',roleRef,durationMs:50}});
  return {send,roles,uris,notices,records,wait};
}

test('MCP 角色事件须显式协商，原目录、握手和按请求读取受理引用保持不变',async t=>{
  for(const capabilities of [{},{experimental:{craftbodyEvents:{version:2}}}]){
    const f=fixture();t.after(f.close);await f.initialize(capabilities);
    assert.deepEqual(f.messages[0].result.capabilities,{tools:{},resources:{}});
    f.send({jsonrpc:'2.0',method:'resources/subscribe',params:{uri:'craftbody://events/A'},id:'sub'});await flush();
    assert.equal(f.messages.at(-1).error.code,-32601);
    f.send({jsonrpc:'2.0',method:'resources/templates/list',params:{},id:'templates'});await flush();
    assert.equal(f.messages.at(-1).result.resourceTemplates.length,1);
  }
});

test('MCP 角色事件从快照游标补发到实时，只推送自己的开始和终态，取消订阅即停',async t=>{
  const f=fixture();t.after(f.close);
  const {send,roles,uris,notices,records,wait}=await eventClient(f);
  const [uri,other]=uris;
  const templates=(await send('resources/templates/list')).result.resourceTemplates;
  assert.deepEqual(templates.map((/** @type {any} */ v)=>v.uriTemplate),
    ['craftbody://request/{requestId}','craftbody://events/{roleRef}']);
  const read=await send('resources/read',{uri});
  const snapshot=JSON.parse(read.result.contents[0].text);
  assert.deepEqual(snapshot.roles,[roles[0]]);assert.equal(snapshot.operations.length,1);
  assert.equal(snapshot.operations[0].roleRef,roles[0].roleRef);assert.deepEqual(snapshot.operations[0].operations,[]);
  const [first,b]=await Promise.all([wait(roles[0].roleRef),wait(roles[1].roleRef)]);
  const original=first.result.structuredContent.operation.ref,foreign=b.result.structuredContent.operation.ref;
  f.clock.advanceTo(50);await flush();assert.equal(notices().length,0);
  const resume={uri,_meta:{craftbodyCursor:snapshot.cursor}};
  const ack=await send('resources/subscribe',resume);
  assert.deepEqual(ack.result,{});
  assert.deepEqual(records().map(n=>n.type),['ACTION_STARTED','ACTION_SETTLED']);
  assert.ok(f.messages.indexOf(ack)<f.messages.indexOf(notices()[0]));
  for(const row of notices()){
    assert.equal(row.params.uri,uri);assert.equal(row.id,undefined);
    const event=row.params._meta.craftbodyEvent;
    assert.equal(event.data.role.roleRef,roles[0].roleRef);assert.equal(event.data.operation.ref,original);
    assert.deepEqual(Object.keys(event).sort(),['cursor','data','type']);
    assert.ok(!JSON.stringify(row).includes(foreign));assert.doesNotMatch(JSON.stringify(row),/private-|epoch|requestRef|sourceSequence/);
  }
  const terminal=records()[1];
  assert.equal(terminal.data.operation.state,'completed');assert.equal(terminal.data.operation.data.waitedMs,50);
  assert.deepEqual((await send('resources/subscribe',resume)).result,{});
  assert.equal((await send('resources/subscribe',{...resume,uri:other})).error.code,-32602);
  const job=await wait(roles[0].roleRef);
  assert.equal(records().length,3);
  f.clock.advanceTo(100);await flush();
  assert.equal(records().length,4);assert.equal(records()[3].data.operation.ref,job.result.structuredContent.operation.ref);
  assert.deepEqual((await send('resources/unsubscribe',{uri})).result,{});
  await wait(roles[0].roleRef);f.clock.advanceTo(150);await flush();
  assert.equal(notices().length,4);
  assert.equal((await send('resources/unsubscribe',{uri})).error.code,-32002);
  assert.equal(f.server.inspect().recovering,0);
});

test('MCP 角色事件拒绝越权、非规范引用与错误游标，失效游标要求重新读快照',async t=>{
  const f=fixture();t.after(f.close);
  const {send,roles,uris,records}=await eventClient(f);
  const uri=uris[0];
  for(const value of [{uri:'craftbody://events/'},{uri:'craftbody://events/%41'},{uri:'craftbody://events/%ZZ'},
    {uri:'craftbody://events/A/B'},{uri,botNames:['A']},{uri,_meta:{craftbodyCursor:'x'}},{uri,_meta:5}])
    assert.equal((await send('resources/subscribe',value)).error.code,-32602);
  for(const method of ['resources/read','resources/subscribe'])
    assert.equal((await send(method,{uri:'craftbody://events/'+roles[0].name})).error.code,-32002);
  const state=JSON.parse((await send('resources/read',{uri})).result.contents[0].text);
  const cursor=(state.cursor[0]==='a'?'b':'a')+state.cursor.slice(1);
  assert.equal((await send('resources/subscribe',{uri,_meta:{craftbodyCursor:cursor}})).error.code,-32003);
  assert.equal((await send('resources/read',{uri,_meta:{craftbodyCursor:state.cursor}})).error.code,-32602);
  assert.deepEqual((await send('resources/subscribe',{uri})).result,{});
  const disconnect=await send('tools/call',{name:'control_session',arguments:{intent:'disconnect',roleRef:roles[0].roleRef}});
  assert.ok(disconnect.result);
  assert.equal(records().at(-1).type,'BOT_LIFECYCLE');
  assert.equal(records().at(-1).data.role.roleRef,roles[0].roleRef);
  assert.deepEqual((await send('ping')).result,{});
});

test('MCP 角色事件接纳等待中取消、退订、到期或关闭，迟到的订阅也必须释放',async()=>{
  for(const phase of ['cancel','timeout','unsubscribe','close']){
    /** @type {(value:any)=>void} */let release=()=>{};
    const opening=new Promise(resolve=>{release=resolve;});
    let stopped=0,reads=0;
    const f=fixture({requestTimeoutMs:100},{asyncEvents:{open:()=>opening}});
    try{
      const {send,uris,notices}=await eventClient(f);
      f.send({jsonrpc:'2.0',id:'sub',method:'resources/subscribe',params:{uri:uris[0]}});await flush();
      if(phase==='close')void f.server.dispose();
      if(phase==='timeout')f.clock.advanceTo(100);
      if(phase==='cancel')f.send({jsonrpc:'2.0',method:'notifications/cancelled',params:{requestId:'sub'}});
      if(phase==='unsubscribe')assert.deepEqual((await send('resources/unsubscribe',{uri:uris[0]})).result,{});
      release({status:'snapshot',subscription:{close(){stopped++;},next(){reads++;}}});
      await flush();
      assert.equal(stopped,1,phase);assert.equal(reads,0);assert.equal(notices().length,0);
      const reply=f.messages.filter(row=>row.id==='sub');
      if(phase==='timeout'||phase==='unsubscribe'){
        assert.equal(reply.length,1);assert.equal(reply[0].error.code,phase==='timeout'?-32001:-32002);
      }else assert.deepEqual(reply,[]);
      assert.equal(f.server.inspect().active,0);
    }finally{release({subscription:null});await f.close();}
  }
});

test('MCP 角色事件来源不符、未知字段和过大回执只触发快照恢复，普通请求可继续',async t=>{
  for(const problem of ['foreign','private','large','invalidPhase','neverStarted','invalidNotice']){
    const cursor='a'.repeat(22)+'.'+ 'b'.repeat(120);
    let calls=0,closed=0;
    /** @type {any} */let role;
    const f=fixture({maxMessageBytes:1024},{asyncEvents:{open:async()=>{
      const op={ref:'job',state:'running',...(problem==='private'?{sourceSequence:999}:
        problem==='large'?{message:'甲'.repeat(900)}:problem==='neverStarted'?{state:'queued'}:{})};
      const selected={name:role.name,roleRef:problem==='foreign'?'other':role.roleRef};
      return {status:'snapshot',reason:null,cursor,snapshot:{roles:[role],
        operations:[{roleRef:role.roleRef,operations:[],nextCursor:null,complete:true}]},subscription:{
          [Symbol.asyncIterator](){return this;},
          async next(){
            calls++;
            if(calls>1)return {done:true,value:undefined};
            const value=problem==='invalidPhase'?{type:'BOT_LIFECYCLE',cursor,data:{role:selected,phase:'wrong',connection:{}}}:
              problem==='invalidNotice'?{type:'WORLD_NOTICE',cursor,data:{role:selected,notice:{sourceSequence:999}}}:
              {type:'ACTION_STARTED',cursor,data:{role:selected,operation:op}};
            return {done:false,value};
          },
          close(){closed++;}
        }};
    }}});
    t.after(f.close);
    const {send,uris,roles,notices}=await eventClient(f);role=roles[0];
    assert.deepEqual((await send('resources/subscribe',{uri:uris[0]})).result,{});
    assert.deepEqual(notices().map(row=>row.params),[{uri:uris[0],_meta:{craftbodyEvents:{status:'recovery'}}}],problem);
    assert.equal(calls,1);assert.equal(closed,1);assert.deepEqual((await send('ping')).result,{});
    assert.equal(f.server.inspect().closing,false);await f.close();
  }
});

test('MCP 角色事件在输出受阻时给普通响应让位，解除订阅移除尚未写出的终态',async t=>{
  const f=fixture();t.after(f.close);
  const {send,uris,roles,notices}=await eventClient(f);
  const uri=uris[0];
  assert.deepEqual((await send('resources/subscribe',{uri})).result,{});
  let release=()=>{};
  const out=f.output;
  const write=out._write.bind(out);
  out._write=(bytes,encoding,done)=>{
    const value=JSON.parse(bytes.toString());
    if(value.method==='notifications/resources/updated'&&!notices().length){
      f.messages.push(value);release=()=>done();
    }else write(bytes,encoding,done);
  };
  try{
    f.send({jsonrpc:'2.0',id:'blocked',method:'tools/call',params:{name:'wait_for',
      arguments:{intent:'duration',durationMs:50,roleRef:roles[0].roleRef}}});
    await flush();assert.equal(notices().length,1);
    f.clock.advanceTo(50);await flush();
    f.send({jsonrpc:'2.0',id:'ping',method:'ping'});
    f.send({jsonrpc:'2.0',id:'stop',method:'resources/unsubscribe',params:{uri}});
    await flush();assert.equal(notices().length,1);
  }finally{release();}
  await flush();
  assert.deepEqual(f.messages.find(row=>row.id==='stop')?.result,{});
  assert.deepEqual(f.messages.find(row=>row.id==='ping')?.result,{});
  assert.equal(f.server.inspect().bufferedBytes,0);assert.equal(notices().length,1);
});

test('MCP 角色事件恢复提示受阻时不能把已结束的旧源当作活动订阅，退订可撤销待发提示',async t=>{
  const game=playerApplicationFixture();t.after(game.close);
  const signal=new AbortController().signal,request={signal,requestKey:'roles'};
  const roles=/** @type {any} */(await game.application.call('get_game_context',{intent:'roles'},request)).data.roles;
  const uri='craftbody://events/'+roles[0].roleRef;
  let opens=0,waiting=0,aborted=0;
  const resources=createMcpEventResources({application:{...game.application,
    asyncEvents:{async open(options){
      const result=game.application.events.open(options);
      assert.ok(result.subscription);
      opens++;
      if(opens===1)result.subscription.close();
      return result;
    }}},
    failCleanup:()=>assert.fail('订阅未释放'),
    notify:async(cancel,source,event)=>{
      assert.equal(source,uri);assert.equal(event,null);waiting++;
      await once(cancel,'abort');aborted++;return false;
    }});
  t.after(()=>resources.dispose());
  /** @param {string} [method] */
  async function issue(method='resources/subscribe'){
    let status=1;
    await resources.dispatch(method,{uri},request,(_,code)=>{status=code??0;return true;},()=>true);
    await flush();
    return status;
  }
  try{
    assert.equal(await issue(),0);assert.equal(waiting,1);
    assert.equal(await issue(),-32000);assert.equal(opens,1);
    assert.equal(await issue('resources/unsubscribe'),0);assert.equal(aborted,1);
    assert.equal(await issue(),0);assert.equal(opens,2);
    assert.equal(await issue('resources/unsubscribe'),0);
  }finally{await resources.dispose();}
});

test('MCP生命周期与固定24工具真实分发，应用错误和协议错误分离', async t => {
  const f = fixture(); t.after(f.close);
  f.send({ jsonrpc: '2.0', id: 0, method: 'tools/list' }); await flush();
  assert.equal(f.messages[0].error.code, -32002);
  await f.initialize();
  assert.equal(f.messages[1].result.protocolVersion, '2025-06-18');
  assert.deepEqual(f.messages[1].result.capabilities, { tools: {}, resources: {} });
  const catalog = await f.listTools();
  f.send({ jsonrpc: '2.0', id: 'survival', method: 'tools/call', params: { name: 'get_game_context', arguments: { intent: 'survival' } } });
  const missing=unavailableCapability();
  f.send({jsonrpc:'2.0',id:'missing',method:'tools/call',params:{name:missing.name,arguments:{intent:missing.intent}}});
  f.send({jsonrpc:'2.0',id:'incomplete-book',method:'tools/call',params:{name:'write_content',arguments:{intent:'edit'}}});
  f.send({jsonrpc:'2.0',id:'no-recipe',method:'tools/call',params:{name:'query_rules',arguments:{intent:'materials'}}});
  f.send({ jsonrpc: '2.0', id: 'invalid', method: 'tools/call', params: { name: 'get_game_context', arguments: { intent: 'survival', permission: 'all' } } });
  f.send({ jsonrpc: '2.0', id: 'unknown', method: 'management/configuration' }); await flush();
  assert.equal(catalog.length, 24); assert.equal(new Set(catalog.map(tool => tool.name)).size, 24);
  const actual = f.messages.find(value => value.id === 'survival').result;
  assert.equal(actual.structuredContent.data.survival.health, 17); assert.equal(actual.isError, false);
  assert.deepEqual(JSON.parse(actual.content[0].text), actual.structuredContent);
  assert.equal(f.messages.find(value => value.id === 'missing').result.structuredContent.error.code, 'UNSUPPORTED_CAPABILITY');
  assert.equal(f.messages.find(value => value.id === 'missing').result.isError, true);
  assert.equal(f.messages.find(value=>value.id==='incomplete-book').error.code,-32602);
  assert.equal(f.messages.find(value=>value.id==='no-recipe').error.code,-32602);
  assert.equal(f.messages.find(value => value.id === 'invalid').error.code, -32602);
  assert.equal(f.messages.find(value => value.id === 'unknown').error.code, -32601);
});

test('分片UTF8、CRLF、批量拒绝、未知响应与损坏JSON；每行一条响应', async t => {
  const f = fixture(); t.after(f.close); await f.initialize();
  const bytes = Buffer.from(JSON.stringify({ jsonrpc: '2.0', id: '方块', method: 'ping' }) + '\r\n');
  for (const byte of bytes) f.input.write(Buffer.from([byte]));
  f.input.write(Buffer.from('[]\n{\n'));
  f.input.write(Buffer.from([0xff, 10]));
  f.send({ jsonrpc: '2.0', id: 'unexpected', result: {} });
  f.send({ jsonrpc: '2.0', method: 'unknown/notification' }); await flush();
  assert.equal(f.messages.filter(value => value.id === '方块').length, 1);
  assert.deepEqual(f.messages.slice(-3).map(value => value.error.code), [-32600, -32700, -32700]);
  assert.equal(f.server.inspect().phase, 'ready');
});

test('同ID同参数复用原受理结果，改参数拒绝；数字与字符串ID各自隔离', async t => {
  const f = fixture(); t.after(f.close); await f.initialize();
  const call = { jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'wait_for', arguments: { intent: 'duration', durationMs: 50 } } };
  f.send(call); f.send(call); await flush();
  assert.equal(f.messages.filter(value => value.id === 7).length, 1);
  const original = f.messages.find(value => value.id === 7);
  f.send({ ...call, params: { arguments: { durationMs: 50, intent: 'duration' }, name: 'wait_for' } }); await flush();
  assert.deepEqual(f.messages.at(-1), original); assert.equal(f.f.bots[0].queue.inspect().retained, 1);
  f.send({ ...call, params: { name: 'wait_for', arguments: { intent: 'duration', durationMs: 60 } } });
  f.send({ jsonrpc: '2.0', id: '7', method: 'ping' }); await flush();
  assert.equal(f.messages.at(-2).error.code, -32600); assert.deepEqual(f.messages.at(-1), { jsonrpc: '2.0', id: '7', result: {} });
  f.clock.advanceTo(50); await flush();
  f.send(call); await flush(); assert.deepEqual(f.messages.at(-1), original);
});

test('取消进行中请求不发结果，未知或完成后取消不重放操作，关闭幂等', async t => {
  let calls = 0, cancellations = 0, release = /** @type {(value:any)=>void} */ (() => {});
  const f = fixture({}, { call: async () => { calls++; return new Promise(resolve => { release = resolve; }); }, cancelRequest: () => { cancellations++; return true; } });
  t.after(f.close); await f.initialize();
  const call = { jsonrpc: '2.0', id: 'cancel', method: 'tools/call', params: { name: 'get_game_context', arguments: { intent: 'survival' } } };
  f.send(call); await flush();
  f.send({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 'cancel', reason: 'stop' } });
  f.send({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 'unknown' } });
  release({ secret: 'must-not-be-written' }); await flush(); f.send(call); await flush();
  assert.equal(calls, 1); assert.equal(cancellations, 1);
  assert.equal(f.messages.some(value => value.id === 'cancel'), false);
  const close = f.server.dispose(); assert.equal(close, f.server.dispose()); await close;
  assert.equal(f.server.inspect().active, 0); assert.equal(f.clock.pendingCount, 0);
});

test('请求期限、并发与输入限额封闭；不符合契约的结果明确未确认', async t => {
  const timed = fixture({ requestTimeoutMs: 10, maxInFlight: 1 }, { call: () => new Promise(() => {}) }); t.after(timed.close);
  await timed.initialize();
  timed.send({ jsonrpc: '2.0', id: 'slow', method: 'tools/call', params: { name: 'get_game_context' } });
  timed.send({ jsonrpc: '2.0', id: 'full', method: 'ping' }); await flush();
  assert.equal(timed.messages.at(-1).error.code, -32000);
  timed.clock.advanceTo(10); await flush();
  assert.equal(timed.messages.at(-1).result.structuredContent.error.code, 'BUDGET_EXCEEDED');
  const large = fixture({}, { call: async () => /** @type {any} */ ({ text: 'x'.repeat(180000) }) }); t.after(large.close); await large.initialize();
  large.send({ jsonrpc: '2.0', id: 'large', method: 'tools/call', params: { name: 'get_game_context' } }); await flush();
  assert.equal(large.messages.at(-1).result.structuredContent.error.code, 'INVALID_RESULT'); assert.equal(large.messages.at(-1).result.structuredContent.outcome, 'unknown'); assert.equal(large.server.inspect().closing, false);
  assert.equal(large.messages.at(-1).result.structuredContent.error.message, '本次结果读取失败，请先查询对应角色或操作。');
  assert.equal(large.messages.at(-1).result.structuredContent.error.retry, 'inspect_first');
  const input = fixture(); t.after(input.close); input.input.write(Buffer.alloc(262145, 120)); await flush();
  assert.equal((await input.server.done).reason, 'inputCapacity');
});

test('输出背压与未响应写入受限；关闭到期限明确记录未交付', async t => {
  const clock = new FakeClock(), f = playerApplicationFixture({ clock }), input = new PassThrough();
  const output = new Writable({ write(chunk, encoding, callback) {} });
  const server = createMcpStdioServer({ application: f.application, input, output, clock, maxMessageBytes: 4096, maxBufferedBytes: 4096, cleanupTimeoutMs: 20, onClose: f.close });
  t.after(() => { input.destroy(); output.destroy(); });
  for (let id = 0; id < 200; id++) input.write(JSON.stringify({ jsonrpc: '2.0', id, method: 'ping' }) + '\n');
  await flush(); assert.equal(server.inspect().closing, true); assert.ok(server.inspect().bufferedBytes <= 4096);
  clock.advanceTo(20); const result = await server.done;
  assert.equal(result.reason, 'outputCapacity'); assert.equal(result.cleanup, 'timeout'); assert.equal(clock.pendingCount, 0);
});

test('真实子进程stdin/stdout只包含MCP协议，EOF释放实际队列和计时器', { timeout: 10000 }, async t => {
  const child = spawn(process.execPath, ['tests/fixtures/mcpStdioProbe.mjs'], { stdio: ['pipe', 'pipe', 'pipe'] });
  /** @type {string[]} */ const chunks = [];
  /** @type {string[]} */ const errors = [];
  let pending = '';
  const received = new Set();
  /** @type {string[]} */ const catalogNames = []; let catalogPage = 0;
  /** @type {()=>void} */ let markReady = () => {};
  /** @type {(error:Error)=>void} */ let failReady = () => {};
  const ready = new Promise(/** @param {(value?:void)=>void} resolve */ (resolve, reject) => { markReady = resolve; failReady = reject; });
  child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8');
  child.stdout.on('data', chunk => {
    chunks.push(chunk); pending += chunk;
    let newline;
    while ((newline = pending.indexOf('\n')) >= 0) {
      const line = pending.slice(0, newline); pending = pending.slice(newline + 1);
      try {
        const message = JSON.parse(line);
        if ([1, 3].includes(message.id)) received.add(message.id);
        if (message.id === 2 || typeof message.id === 'string' && message.id.startsWith('catalog-')) {
          if (message.error || !Array.isArray(message.result?.tools)) { failReady(Error('子进程目录响应无效')); return; }
          catalogNames.push(...message.result.tools.map((/** @type {any} */ tool) => tool.name));
          if (message.result.nextCursor === undefined) received.add(2);
          else if (++catalogPage < 24) send({ jsonrpc: '2.0', id: 'catalog-' + catalogPage, method: 'tools/list', params: { cursor: message.result.nextCursor } });
          else failReady(Error('子进程目录分页未终结'));
        }
        if (received.size === 3) markReady();
      } catch { failReady(new Error('子进程stdout含非协议内容。')); }
    }
  });
  child.stderr.on('data', chunk => errors.push(chunk));
  child.once('error', failReady);
  const closed = new Promise(resolve => child.once('close', (code, signal) => {
    if (received.size !== 3) failReady(new Error('子进程在完整响应前结束。'));
    resolve({ code, signal });
  }));
  const stopOwnedChild = () => { if (child.exitCode === null && child.signalCode === null) child.kill(); };
  t.signal.addEventListener('abort', stopOwnedChild, { once: true });
  t.after(async () => { t.signal.removeEventListener('abort', stopOwnedChild); stopOwnedChild(); await closed; });
  const send = (/** @type {unknown} */ message) => child.stdin.write(JSON.stringify(message) + '\n');
  send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'process-probe', version: '1' } } });
  send({ jsonrpc: '2.0', method: 'notifications/initialized' });
  send({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
  send({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'get_game_context', arguments: { intent: 'survival' } } });
  await ready;
  child.stdin.end();
  assert.deepEqual(await closed, { code: 0, signal: null });
  assert.equal(errors.join(''), ''); assert.equal(pending, '');
  const rows = chunks.join('').trim().split('\n').map(line => JSON.parse(line));
  assert.equal(rows[0].id, 1); assert.equal(catalogNames.length, 24); assert.equal(new Set(catalogNames).size, 24);
  assert.ok(rows.every(row => [1, 2, 3].includes(row.id) || String(row.id).startsWith('catalog-')));
  assert.equal(rows.find(row => row.id === 3).result.structuredContent.data.survival.health, 17);
});

test('未交付关闭后的晚写入回调不能扣成负数；错误响应所需最小帧受约束', async t => {
  const clock = new FakeClock(), f = playerApplicationFixture({ clock }), input = new PassThrough();
  let release = /** @type {(error?:Error|null)=>void} */ (() => {});
  const output = new Writable({ write(chunk, encoding, callback) { release = callback; } });
  const server = createMcpStdioServer({ application: f.application, input, output, clock, cleanupTimeoutMs: 20, onClose: f.close });
  t.after(() => { input.destroy(); output.destroy(); });
  input.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }) + '\n');
  const closing = server.dispose(); await flush(); clock.advanceTo(20); await closing;
  assert.equal(server.inspect().bufferedBytes, 0);
  release(); await flush();
  assert.equal(server.inspect().bufferedBytes, 0);
  assert.throws(() => createMcpStdioServer({ application: f.application, input, output, clock, maxMessageBytes: 20 }), RangeError);
});


test('最小帧下合法输入的转义ID不令fallback再次抛出，合法邻例照常响应', () => {
  const init = { jsonrpc: '2.0', id: 'init', method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'capacity-probe', version: '1' } } };
  const rows = [init, { jsonrpc: '2.0', method: 'notifications/initialized' },
    { jsonrpc: '2.0', id: '\u0000'.repeat(158), method: 'x' },
    { jsonrpc: '2.0', id: '\u0000'.repeat(85), method: 'x' },
    { jsonrpc: '2.0', id: '\u0000'.repeat(86), method: 'x' }];
  assert.ok(Buffer.byteLength(JSON.stringify(rows[2])) < 1024);
  const result = spawnSync(process.execPath, ['tests/fixtures/mcpStdioProbe.mjs', '1024'], {
    input: rows.map(row => JSON.stringify(row)).join('\n') + '\n', encoding: 'utf8', timeout: 5000
  });
  assert.equal(result.error, undefined);
  assert.equal(result.status, 0, result.stderr);
  const output = result.stdout.trim().split('\n').map(line => JSON.parse(line));
  assert.equal(output.filter(row => row.id === null && row.error.code === -32600).length, 2);
  assert.equal(output.find(row => row.id === '\u0000'.repeat(85)).error.code, -32601);
});


test('实际队列的中断加未知效果经应用与MCP保留不可自动重试结果', async t => {
  const f = fixture({}, {}, true); t.after(f.close); await f.initialize();
  f.send({ jsonrpc: '2.0', id: 'wait', method: 'tools/call', params: { name: 'wait_for', arguments: { intent: 'duration', durationMs: 50 } } });
  await flush();
  const operationRef = f.messages.find(row => row.id === 'wait').result.structuredContent.operation.ref;
  f.send({ jsonrpc: '2.0', id: 'cancelWait', method: 'tools/call', params: { name: 'control_operations', arguments: { intent: 'cancel', operationRef } } });
  await flush();
  assert.equal(f.messages.find(row => row.id === 'cancelWait').result.structuredContent.error.code, 'OPERATION_ALREADY_RUNNING');
  f.send({ jsonrpc: '2.0', id: 'interruptWait', method: 'tools/call', params: { name: 'control_operations', arguments: { intent: 'interrupt', operationRef } } });
  await flush();
  assert.equal(f.messages.find(row => row.id === 'interruptWait').result.structuredContent.kind, 'accepted');
  f.send({ jsonrpc: '2.0', id: 'statusWait', method: 'tools/call', params: { name: 'inspect_operations', arguments: { intent: 'status', operationRef } } });
  await flush();
  const status = f.messages.find(row => row.id === 'statusWait').result.structuredContent;
  assert.equal(status.data.operation.state, 'interrupted'); assert.equal(status.data.operation.outcome, 'unknown');
  assert.match(status.data.operation.error.message, /不能自动重试/); assert.equal(status.data.operation.error.retry, 'inspect_first'); assert.equal(Object.hasOwn(status.data.operation, 'data'), false);
  const privateSnapshot = f.f.bots[0].queue.list()[0];
  assert.equal(privateSnapshot.cleanup?.unknownEffects?.length, 1);
  assert.equal(f.f.bots[0].queue.acknowledge(privateSnapshot.requestRef), false);
  assert.equal(JSON.stringify(status).includes('effectRef'), false);
});


test('安装计时器耗时跨期限且回调延迟，直接ping不得在过期后成功', async t => {
  const base = new FakeClock(), f = playerApplicationFixture({ clock: base }), input = new PassThrough();
  /** @type {any[]} */ const messages = [];
  const output = new Writable({ write(chunk, encoding, callback) { messages.push(JSON.parse(chunk.toString('utf8'))); callback(); } });
  const clock = { nowMonoMs: () => base.nowMonoMs(), waitUntil: base.waitUntil.bind(base),
    scheduleAt: (/** @type {number} */ deadline, /** @type {()=>void} */ callback) => { const release = base.scheduleAt(deadline, callback); base.advanceTo(deadline, { deferCallbacks: true }); return release; } };
  const server = createMcpStdioServer({ application: f.application, input, output, clock, requestTimeoutMs: 10, onClose: f.close });
  t.after(async () => { await server.dispose(); input.destroy(); output.destroy(); });
  input.write(JSON.stringify({ jsonrpc: '2.0', id: 'late', method: 'ping' }) + '\n');
  await flush(); assert.equal(messages[0].error?.code, -32001);
  assert.equal(Object.hasOwn(messages[0], 'result'), false);
});

test('异步工具结果投影后跨期限，最终发送守卫仍须拒绝过期成功', async t => {
  const base = new FakeClock(), f = playerApplicationFixture({ clock: base }), input = new PassThrough();
  let afterApp = false, readAfterApp = false;
  /** @type {any[]} */ const messages = [];
  const output = new Writable({ write(chunk, encoding, callback) { messages.push(JSON.parse(chunk.toString('utf8'))); callback(); } });
  const clock = { nowMonoMs: () => { if (afterApp && readAfterApp) base.advanceTo(10, { deferCallbacks: true }); if (afterApp) readAfterApp = true; return base.nowMonoMs(); },
    scheduleAt: base.scheduleAt.bind(base), waitUntil: base.waitUntil.bind(base) };
  const application = { ...f.application, call: async () => { afterApp = true; return /** @type {any} */ ({ text: 'x'.repeat(1000) }); } };
  const server = createMcpStdioServer({ application, input, output, clock, requestTimeoutMs: 10, onClose: f.close });
  t.after(async () => { await server.dispose(); input.destroy(); output.destroy(); });
  const send = (/** @type {unknown} */ row) => input.write(JSON.stringify(row) + '\n');
  send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'deadline', version: '1' } } });
  send({ jsonrpc: '2.0', method: 'notifications/initialized' });
  send({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'get_game_context' } });
  await flush();
  assert.equal(messages.find(row => row.id === 2).result.structuredContent.error.code, 'BUDGET_EXCEEDED');
});


test('关闭已跨绝对期限，即使timer回调延迟也不得把onClose完成标成settled', async t => {
  const clock = new FakeClock(), f = playerApplicationFixture({ clock }), input = new PassThrough();
  const output = new Writable({ write(chunk, encoding, callback) { callback(); } });
  let finish = /** @type {()=>void} */ (() => {});
  const work = new Promise(/** @param {(value?:void)=>void} resolve */ resolve => { finish = resolve; });
  const server = createMcpStdioServer({ application: f.application, input, output, clock, cleanupTimeoutMs: 10, onClose: async () => { await work; await f.close(); } });
  t.after(() => { input.destroy(); output.destroy(); });
  const done = server.dispose(); clock.advanceTo(10, { deferCallbacks: true }); finish(); await flush();
  assert.equal((await done).cleanup, 'timeout'); assert.equal(clock.pendingCount, 0);
});

test('关闭计时释放抛错必须报告failed，不能伪装成完整收敛', async t => {
  const base = new FakeClock(), f = playerApplicationFixture({ clock: base }), input = new PassThrough();
  const output = new Writable({ write(chunk, encoding, callback) { callback(); } });
  const clock = { nowMonoMs: () => base.nowMonoMs(), waitUntil: base.waitUntil.bind(base),
    scheduleAt: (/** @type {number} */ deadline, /** @type {()=>void} */ callback) => { base.scheduleAt(deadline, callback); return () => { throw new Error('release failed'); }; } };
  const server = createMcpStdioServer({ application: f.application, input, output, clock, cleanupTimeoutMs: 10, onClose: f.close });
  t.after(() => { base.advanceTo(10); input.destroy(); output.destroy(); });
  assert.equal((await server.dispose()).cleanup, 'failed'); assert.equal(base.pendingCount, 1);
});


test('取消请求的计时释放异常持续保留，关闭不能清成settled', async t => {
  const base = new FakeClock(), f = playerApplicationFixture({ clock: base }), input = new PassThrough();
  const output = new Writable({ write(chunk, encoding, callback) { callback(); } });
  let timerCount = 0;
  const clock = { nowMonoMs: () => base.nowMonoMs(), waitUntil: base.waitUntil.bind(base),
    scheduleAt: (/** @type {number} */ deadline, /** @type {()=>void} */ callback) => {
      const release = base.scheduleAt(deadline, callback);
      return ++timerCount === 2 ? () => { throw new Error('request timer not released'); } : release;
    } };
  const application = { ...f.application, call: () => new Promise(/** @param {(value:import('../src/contracts/player-application.js').PlayerResult)=>void} resolve */ (resolve) => {}) };
  const server = createMcpStdioServer({ application, input, output, clock, requestTimeoutMs: 10, onClose: f.close });
  t.after(() => { base.advanceTo(5000); input.destroy(); output.destroy(); });
  const send = (/** @type {unknown} */ row) => input.write(JSON.stringify(row) + '\n');
  send({ jsonrpc: '2.0', id: 'init', method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'release', version: '1' } } });
  send({ jsonrpc: '2.0', method: 'notifications/initialized' });
  send({ jsonrpc: '2.0', id: 'hang', method: 'tools/call', params: { name: 'get_game_context' } });
  send({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 'hang' } }); await flush();
  const result = await server.dispose();
  assert.equal(base.pendingCount, 1); assert.equal(result.cleanup, 'failed');
});


test('合法业务结果在1024容量拒绝后，普通客户端仍按原ID读接受记录且不重排队',async t=>{
 /** @type {import('../src/contracts/player-application.js').PlayerApplicationPort['call']|null} */let actual=null;
 const f=fixture({maxMessageBytes:1024},{call:async(name,args,request)=>{
  assert.ok(actual);await actual(name,args,request);
  // 已真实入队后模拟合法但太长的错误结果，检验传输容量故障，不是游戏效果验收。
  return playerFailure('actionUnavailable','x'.repeat(950),true);
 }});actual=f.f.application.call;t.after(f.close);await f.initialize();
 const request={jsonrpc:'2.0',id:'capacity-known',method:'tools/call',params:{name:'wait_for',arguments:{intent:'duration',durationMs:50}}};
 f.send(request);await flush();const failed=f.messages.find(row=>row.id===request.id);
 assert.equal(failed.error.code,-32603);assert.equal(f.f.bots[0].queue.inspect().retained,1);
 const uri='craftbody://request/'+encodeURIComponent(JSON.stringify(request.id));
 f.send({jsonrpc:'2.0',id:'recover-capacity',method:'resources/read',params:{uri}});await flush();
 const response=f.messages.find(row=>row.id==='recover-capacity');assert.equal(response.error,undefined);
 const record=JSON.parse(response.result.contents[0].text);assert.equal(record.delivery,'completed');assert.equal(record.acceptance.status,'recorded');
 assert.ok(record.acceptance.operation.ref);
 f.send(request);await flush();assert.equal(f.f.bots[0].queue.inspect().retained,1);
 const copies=f.messages.filter(row=>row.id===request.id);assert.equal(copies.length,2);assert.deepEqual(copies[0],copies[1]);
 f.send({jsonrpc:'2.0',id:'still-live',method:'ping'});await flush();assert.deepEqual(f.messages.find(row=>row.id==='still-live').result,{});
});


test('MCP可重入接受端口触发超时后不改写首次缓存快照',async t=>{
 /** @type {import('../src/contracts/player-application.js').PlayerOperation|null} */let alternate=null;
 /** @type {((key:string)=>import('../src/contracts/player-application.js').PlayerOperation|null)|null} */let lookup=null;
 let calls=0,advance=()=>{};
 const f=fixture({requestTimeoutMs:100},{getAcceptedOperation:key=>{
  calls++;if(calls===1){advance();return alternate;}assert.ok(lookup);return lookup(key);
 }});t.after(f.close);lookup=f.f.application.getAcceptedOperation;advance=()=>f.clock.advanceTo(100);await f.initialize();
 const other=/** @type {any} */(await f.f.application.call('wait_for',{intent:'duration',durationMs:50},{requestKey:'alternate',signal:new AbortController().signal}));
 assert.equal(other.kind,'accepted');alternate=other.operation;
 f.send({jsonrpc:'2.0',id:'reentrant-original',method:'tools/call',params:{name:'wait_for',arguments:{intent:'duration',durationMs:50}}});await flush();
 const response=f.messages.find(row=>row.id==='reentrant-original');assert.equal(response.result.structuredContent.outcome,'unknown');
 assert.ok(response.result.structuredContent.operation);
 f.send({jsonrpc:'2.0',id:'read-reentrant',method:'resources/read',params:{uri:'craftbody://request/'+encodeURIComponent(JSON.stringify('reentrant-original'))}});await flush();
 const resource=f.messages.find(row=>row.id==='read-reentrant');assert.equal(resource.error,undefined);
 assert.deepEqual(JSON.parse(resource.result.contents[0].text).acceptance.operation,response.result.structuredContent.operation);
});
test('无独立 Worker 分组时沿用原并发上限，临时读请求的活动 ID 仍拒绝改参和越过总限额',async t=>{
  /** @type {((value:any)=>void)[]} */const releases=[];
  const f=fixture({maxInFlight:2,maxRetained:8},{call:()=>new Promise(resolve=>releases.push(resolve))});
  t.after(f.close);await f.initialize();
  for(const id of [1,2])f.send({jsonrpc:'2.0',id,method:'ping'});
  await flush();
  const read=(/** @type {number} */ id)=>({jsonrpc:'2.0',id,method:'tools/call',
    params:{name:'get_game_context',arguments:{intent:'connection'}}});
  f.send(read(3));f.send(read(3));f.send(read(4));await flush();
  assert.equal(releases.length,2);assert.equal(f.server.inspect().active,2);
  assert.equal(f.server.inspect().recovering,2);assert.equal(f.server.inspect().retained,3);
  f.send({...read(3),method:'ping'});f.send(read(5));await flush();
  assert.equal(f.messages.find(x=>x.id===3).error.code,-32600);
  assert.equal(f.messages.find(x=>x.id===5).error.code,-32000);
  for(const resolve of releases)resolve({kind:'result',outcome:'achieved',
    data:{state:'ready',gameVersion:'1.21.1',dimension:'minecraft:overworld',ready:true}});
  await flush();
  assert.equal(f.server.inspect().active,0);assert.equal(f.server.inspect().recovering,0);
  assert.equal(f.server.inspect().retained,3);
  assert.equal(f.messages.find(x=>x.id===4)?.result.structuredContent.data.ready,true);
});

test('多角色 stdio 并发受限时默认与显式引用共用名额，另一角色仍可查询和中断',async t=>{
  /** @type {string[]} */const calls=[];
  /** @type {(()=>void)[]} */const resume=[];
  let blocked='A',listing=false;
  /** @param {string} name @returns {import('../src/contracts/worker-channel.js').WorkerBotClient} */
  function bot(name){
    const session={sessionRef:'session-'+name,state:'ready',gameVersion:'1.21.1',isolated:false,dimensionRef:'minecraft:overworld'};
    return {name,username:'Bot_'+name,workerRef:name,done:Promise.resolve(),inspect:()=>({exited:false,stopping:false,state:{session}}),
      dispose:async()=>({status:'closed',exited:true,pendingRequests:0}),
      async invoke(method,payload){
        if(method==='bot.inspect'){
          if(listing&&name===blocked)await new Promise(/** @param {(v?:any)=>void} resolve */resolve=>resume.push(resolve));
          return {session};
        }
        if(method!=='player.call')return {};
        const {name:tool,arguments:args}=/** @type {any} */(payload);
        assert.equal(Object.hasOwn(args,'roleRef'),false);
        calls.push(name+' '+tool);
        if(name===blocked)await new Promise(/** @param {(v?:any)=>void} resolve */resolve=>resume.push(resolve));
        if(tool==='control_operations')return {kind:'result',outcome:'not_applicable',data:{targetOperation:null,changed:false}};
        return {kind:'result',outcome:'achieved',data:{state:'ready',gameVersion:'1.21.1',dimension:session.dimensionRef,ready:true}};
      }};
  }
  const app=createWorkerPlayerApplication({workers:[bot('A'),bot('B')],allowedBotNames:['A','B'],defaultBotName:'A'});
  const pair=fixture({maxInFlight:2,requestTimeoutMs:500},app);
  const triple=fixture({maxInFlight:3,requestTimeoutMs:500},app);
  let f=pair;
  t.after(async()=>{for(const resolve of resume)resolve();await pair.close();await triple.close();await app.dispose();});
  await f.initialize();
  /** @param {string} id @param {string} [roleRef] @param {string} [intent] */
  function send(id,roleRef,intent='connection'){
    const name=intent==='interrupt'?'control_operations':'get_game_context';
    f.send({jsonrpc:'2.0',id,method:'tools/call',params:{name,arguments:{intent,...(roleRef?{roleRef}:{})}}});
  }
  const response=(/** @type {string} */ id)=>f.messages.find(row=>row.id===id);
  send('roles',undefined,'roles');await flush();
  const [a,b]=response('roles').result.structuredContent.data.roles.map((/** @type {any} */ role)=>role.roleRef);
  for(const [first,second] of [[undefined,a],[a,undefined],[b,b]]){
    const key='turn-'+calls.length,other=first===b?a:b;
    blocked=first===b?'B':'A';
    send(key,first);await flush();assert.equal(f.server.inspect().active,1);
    const count=calls.length;
    send(key+'-again',second);send(key+'-unknown','not-a-role');send(key+'-all',undefined,'roles');
    await flush();
    for(const suffix of ['-again','-unknown','-all'])assert.equal(response(key+suffix)?.error.code,-32000,suffix);
    assert.equal(calls.length,count);
    send(key+'-check',other);await flush();
    assert.equal(response(key+'-check')?.result.structuredContent.data.state,'ready');
    send(key+'-stop',other,'interrupt');await flush();
    assert.equal(response(key+'-stop')?.result.structuredContent.data.changed,false);
    assert.equal(calls.length,count+2);
    if(!first)f.send({jsonrpc:'2.0',method:'notifications/cancelled',params:{requestId:key}});
    else if(first===a)f.clock.advanceTo(f.clock.nowMonoMs()+500);
    else resume.at(-1)?.();
    await flush();assert.equal(f.server.inspect().active,0);
    resume.at(-1)?.();await flush();
    if(!first)assert.equal(response(key),undefined);
    else if(first===a)assert.ok(response(key).result.isError);
    else assert.equal(response(key).result.structuredContent.data.ready,true);
  }
  blocked='A';listing=true;
  send('all-first',undefined,'roles');await flush();assert.equal(f.server.inspect().active,1);
  const count=calls.length;
  send('more-A',a);await flush();assert.equal(response('more-A')?.error.code,-32000);
  assert.equal(calls.length,count);
  send('free-B',b,'interrupt');await flush();
  assert.equal(response('free-B').result.structuredContent.data.changed,false);
  resume.at(-1)?.();await flush();
  assert.equal(response('all-first').result.structuredContent.data.roles.length,2);
  assert.equal(f.server.inspect().active,0);
  const firstBatch=calls.length;
  send('together',undefined,'roles');send('together-A',a);await flush();
  assert.equal(response('together-A')?.error?.code,-32000);
  assert.equal(calls.length,firstBatch);
  send('together-B',b,'interrupt');await flush();
  assert.equal(response('together-B')?.result?.structuredContent.data.changed,false);
  resume.at(-1)?.();await flush();
  assert.equal(response('together').result.structuredContent.data.roles.length,2);
  assert.equal(f.server.inspect().active,0);
  f=triple;await f.initialize();
  for(const mixed of [false,true]){
    const key=mixed?'mixed':'same';
    blocked='A';send(key+'-list',undefined,'roles');await flush();
    blocked=mixed?'B':'A';send(key+'-read',mixed?b:a);await flush();
    assert.equal(f.server.inspect().active,2);
    blocked='';
    send(key+'-stopA',a,'interrupt');await flush();
    if(mixed)assert.equal(response(key+'-stopA')?.result?.structuredContent.data.changed,false);
    else assert.equal(response(key+'-stopA')?.error?.code,-32000);
    send(key+'-stopB',b,'interrupt');await flush();
    assert.equal(response(key+'-stopB')?.result?.structuredContent.data.changed,false);
    for(const done of resume.slice(-2))done();
    await flush();assert.equal(f.server.inspect().active,0);
    assert.equal(response(key+'-list').result.structuredContent.data.roles.length,2);
    assert.ok(response(key+'-read').result.structuredContent.data.ready);
  }
});

test('长期只读轮询不耗尽最后的动作名额，原动作仍按 ID 重放并隔离冲突',async t=>{
  const f=fixture({maxRetained:3,maxInFlight:1});t.after(f.close);await f.initialize();
  for(let i=0;i<20;i++){
    const id='observe-'+i;
    f.send({jsonrpc:'2.0',id,method:'tools/call',params:{name:'get_game_context',arguments:{intent:'connection'}}});
    await flush();
    assert.equal(f.messages.at(-1).result.structuredContent.data.state,'ready');
    assert.equal(f.server.inspect().retained,2);
    assert.equal(f.server.inspect().recovering,0);
  }
  const action={jsonrpc:'2.0',id:'after-poll',method:'tools/call',params:{name:'wait_for',arguments:{intent:'duration',durationMs:50}}};
  f.send(action);await flush();const first=f.messages.at(-1);
  assert.equal(first.result.structuredContent.kind,'accepted');
  f.send(action);await flush();assert.deepEqual(f.messages.at(-1),first);
  f.send({...action,params:{name:'control_operations',arguments:{intent:'interrupt'}}});await flush();
  assert.equal(f.messages.at(-1).error.code,-32600);
  f.send({...action,id:'beyond-capacity'});await flush();
  assert.equal(f.messages.at(-1).error.code,-32000);assert.equal(f.f.bots[0].queue.inspect().retained,1);
});

test('并发只读请求都尚未返回时也给动作保留最后一个位置',async t=>{
  /** @type {((value:any)=>void)[]} */const pending=[];
  /** @type {import('../src/contracts/player-application.js').PlayerApplicationPort['call']|null} */let execute=null;
  const f=fixture({maxInFlight:2,maxRetained:3},{call:async(name,args,context)=>{
    assert.ok(execute);
    const result=await execute(name,args,context);
    if(name!=='get_game_context')return result;
    return new Promise(resolve=>pending.push(()=>resolve(result)));
  }});
  execute=f.f.application.call;t.after(f.close);await f.initialize();
  for(const id of ['one','two'])f.send({jsonrpc:'2.0',id,method:'tools/call',params:{
    name:'get_game_context',arguments:{intent:'connection'}}});
  await flush();assert.equal(pending.length,2);assert.equal(f.server.inspect().active,2);
  assert.equal(f.server.inspect().retained,2);assert.equal(f.server.inspect().recovering,1);
  for(const finish of pending.reverse())finish(null);
  await flush();assert.equal(f.server.inspect().active,0);
  f.send({jsonrpc:'2.0',id:'reserved',method:'tools/call',params:{name:'wait_for',arguments:{intent:'duration',durationMs:50}}});
  await flush();assert.equal(f.messages.at(-1).result.structuredContent.kind,'accepted');
  assert.equal(f.server.inspect().retained,3);
});

test('确认终态不是临时读取，运行时的确认结果、实际释放和冲突均按原 ID 保留',async t=>{
  const f=fixture({maxInFlight:1,maxRetained:4});t.after(f.close);await f.initialize();
  f.send({jsonrpc:'2.0',id:'job',method:'tools/call',params:{name:'wait_for',arguments:{intent:'duration',durationMs:50}}});
  await flush();
  const operationRef=f.messages.at(-1).result.structuredContent.operation.ref;
  /** @param {string} id @param {boolean} [acknowledgeTerminal] */
  async function status(id,acknowledgeTerminal=true){
    f.send({jsonrpc:'2.0',id,method:'tools/call',params:{name:'inspect_operations',arguments:{intent:'status',operationRef,acknowledgeTerminal}}});
    await flush();return f.messages.at(-1);
  }
  const early=await status('early');
  assert.equal(early.result.structuredContent.data.acknowledged,false);
  f.clock.advanceTo(50);await flush();
  assert.deepEqual(await status('early'),early);
  assert.equal((await status('early',false)).error.code,-32600);
  assert.equal((await status('read',false)).result.structuredContent.data.operation.state,'completed');
  assert.equal(f.server.inspect().retained,3);
  const final=await status('final');
  assert.equal(final.result.structuredContent.data.acknowledged,true);
  assert.deepEqual(await status('final'),final);
  assert.equal(f.server.inspect().retained,4);assert.equal(f.f.bots[0].queue.inspect().retained,0);
  assert.equal((await status('full')).error.code,-32000);
  assert.deepEqual(await status('early'),early);
});

test('事件快照与订阅不能借用另一角色的并发名额，挂起订阅仍可退订',async t=>{
  const groupA=Symbol(),groupB=Symbol();
  /** @type {string|undefined} */let a;
  /** @type {string|undefined} */let b;
  let busy=false;
  /** @type {import('../src/contracts/player-application.js').PlayerApplicationPort['call']|null} */let execute=null;
  const f=fixture({maxInFlight:2},{
    workerGroup:ref=>ref===a?groupA:ref===b?groupB:null,
    async call(name,input,context){
      assert.ok(execute);
      const args=/** @type {any} */(input);
      if(busy&&args.roleRef===a)
        await new Promise(/** @param {(value?:any)=>void} resolve */resolve=>{
          if(context.signal.aborted)resolve();else context.signal.addEventListener('abort',()=>resolve(),{once:true});
        });
      return execute(name,input,context);
    }
  });
  execute=f.f.application.call;t.after(f.close);
  const {roles,uris,send}=await eventClient(f);
  a=roles[0].roleRef;b=roles[1].roleRef;busy=true;
  const params={uri:uris[0]};
  f.send({jsonrpc:'2.0',id:'slow-A',method:'resources/subscribe',params});
  await flush();assert.equal(f.server.inspect().active,1);
  assert.equal((await send('resources/read',params)).error.code,-32000);
  assert.equal((await send('tools/call',{name:'get_game_context',arguments:{intent:'connection',roleRef:a}})).error.code,-32000);
  assert.equal((await send('resources/read',{uri:uris[1]})).error,undefined);
  const stop=await send('tools/call',{name:'control_operations',arguments:{intent:'interrupt',roleRef:b}});
  assert.equal(stop.result.structuredContent.data.changed,false);
  assert.equal((await send('resources/unsubscribe',params)).error,undefined);
  await flush();assert.equal(f.server.inspect().active,0);assert.equal(f.server.inspect().recovering,0);
  busy=false;assert.equal((await send('resources/read',params)).error,undefined);
});

test('本批的本地退订和无效事件请求不阻塞另一角色的中断，订阅与退订仍按输入顺序执行',async t=>{
  const groupA=Symbol(),groupB=Symbol();
  /** @type {string|undefined} */let a;
  /** @type {string|undefined} */let b;
  /** @type {import('../src/contracts/player-application.js').PlayerApplicationPort['call']|null} */let execute=null;
  let halted=false,stops=0;
  const f=fixture({maxInFlight:2},{
    workerGroup:ref=>ref===a?groupA:ref===b?groupB:null,
    async call(name,input,request){
      assert.ok(execute);
      const args=/** @type {any} */(input);
      if(halted&&args.roleRef===a)await new Promise(/** @param {(v?:any)=>void} resolve */resolve=>{
        if(request.signal.aborted)resolve();else request.signal.addEventListener('abort',()=>resolve(),{once:true});
      });
      if(name==='control_operations'&&args.roleRef===b)stops++;
      return execute(name,input,request);
    }
  });
  execute=f.f.application.call;t.after(f.close);
  const {roles,uris,send}=await eventClient(f);
  a=roles[0].roleRef;b=roles[1].roleRef;
  const params={uri:uris[0]};
  /** @param {object[]} rows */
  function batch(rows){f.input.write(rows.map(row=>JSON.stringify({jsonrpc:'2.0',...row})+'\n').join(''));}
  /** @param {string} id */
  const response=id=>f.messages.find(row=>row.id===id)??assert.fail(id);
  assert.deepEqual((await send('resources/subscribe',params)).result,{});
  halted=true;
  f.send({jsonrpc:'2.0',method:'tools/call',id:'busy',params:{name:'get_game_context',arguments:{intent:'connection',roleRef:a}}});
  await flush();assert.equal(f.server.inspect().active,1);
  for(const [i,code] of [undefined,-32002,-32602].entries()){
    batch([{id:'local-'+i,method:'resources/unsubscribe',params:i===2?{uri:''}:params},
      {id:'stop-'+i,method:'tools/call',params:{name:'control_operations',arguments:{intent:'interrupt',roleRef:b}}}]);
    await flush();
    assert.equal(response('local-'+i).error?.code,code);
    assert.equal(response('stop-'+i).error,undefined);
    assert.equal(response('stop-'+i).result.structuredContent.data.changed,false);
    assert.equal(f.server.inspect().active,1);
  }
  assert.equal(stops,3);
  f.send({jsonrpc:'2.0',method:'notifications/cancelled',params:{requestId:'busy'}});
  await flush();
  batch([{id:'new',method:'resources/subscribe',params},{id:'remove',method:'resources/unsubscribe',params}]);
  await flush();
  assert.deepEqual(response('remove').result,{});
  assert.equal(response('new').error.code,-32002);
  assert.equal(f.server.inspect().active,0);assert.equal(f.server.inspect().recovering,0);
});

test('MCP最后保留槽的容量失败仍可持续恢复并查询当前终态',async t=>{
 /** @type {import('../src/contracts/player-application.js').PlayerApplicationPort['call']|null} */let actual=null;
 const f=fixture({maxMessageBytes:1024,maxInFlight:1,maxRetained:2},{call:async(name,args,request)=>{
  assert.ok(actual);const result=await actual(name,args,request);return name==='wait_for'?playerFailure('actionUnavailable','x'.repeat(950),true):result;
 }});actual=f.f.application.call;t.after(f.close);await f.initialize();
 const request={jsonrpc:'2.0',id:'last-admission',method:'tools/call',params:{name:'wait_for',arguments:{intent:'duration',durationMs:50}}};
 f.send(request);await flush();const failed=f.messages.find(row=>row.id===request.id);assert.equal(failed.error.code,-32603);
 /** @type {any} */let operation;
 for(let i=0;i<4;i++){
  const id='recovery-'+i;f.send({jsonrpc:'2.0',id,method:'resources/read',params:{uri:'craftbody://request/'+encodeURIComponent(JSON.stringify(request.id))}});await flush();
  const response=f.messages.find(row=>row.id===id);assert.equal(response.error,undefined);
  operation=JSON.parse(response.result.contents[0].text).acceptance.operation;assert.ok(operation);
  f.send({jsonrpc:'2.0',id:'status-'+i,method:'tools/call',params:{name:'inspect_operations',arguments:{intent:'status',operationRef:operation.ref}}});await flush();
  const status=f.messages.find(row=>row.id==='status-'+i);assert.equal(status.error,undefined);assert.equal(status.result.structuredContent.data.operation.ref,operation.ref);
 }
 f.clock.advanceTo(50);await flush();
 f.send({jsonrpc:'2.0',id:'final-status',method:'tools/call',params:{name:'inspect_operations',arguments:{intent:'status',operationRef:operation.ref}}});await flush();
 const terminal=f.messages.find(row=>row.id==='final-status');assert.equal(terminal.error,undefined);assert.equal(terminal.result.structuredContent.data.operation.state,'completed');
 f.send({jsonrpc:'2.0',id:'context-after-full',method:'tools/call',params:{name:'get_game_context',arguments:{intent:'connection'}}});await flush();
 assert.equal(f.messages.find(row=>row.id==='context-after-full').result.structuredContent.data.state,'ready');
 f.send({jsonrpc:'2.0',id:'ping-after-full',method:'ping'});await flush();assert.deepEqual(f.messages.find(row=>row.id==='ping-after-full').result,{});
 f.send({jsonrpc:'2.0',id:'catalog-after-full',method:'tools/list'});await flush();
 assert.equal(f.messages.find(row=>row.id==='catalog-after-full').error.code,-32603);
 assert.equal(f.server.inspect().retained,2);assert.equal(f.server.inspect().active,0);assert.equal(f.server.inspect().recovering,0);assert.equal(f.f.bots[0].queue.inspect().retained,1);
 f.send({...request,id:'no-more-actions'});await flush();assert.equal(f.messages.find(row=>row.id==='no-more-actions').error.code,-32000);
 f.send(request);await flush();assert.deepEqual(f.messages.filter(row=>row.id===request.id)[1],failed);
 f.send({...request,params:{...request.params,arguments:{intent:'duration',durationMs:51}}});await flush();
 assert.equal(f.messages.filter(row=>row.id===request.id).at(-1).error.code,-32600);
});


test('MCP满表临时只读查询在取消、超时和关闭后释放，不能取消原动作',async t=>{
 /** @type {import('../src/contracts/player-application.js').PlayerApplicationPort['call']|null} */let actual=null;
 /** @type {((key:string)=>boolean)|null} */let actualCancel=null;let cancellations=0;
 const f=fixture({maxInFlight:1,maxRetained:2,requestTimeoutMs:100},{call:async(name,args,context)=>{
  assert.ok(actual);const result=await actual(name,args,context);return name==='inspect_operations'?new Promise(()=>{}):result;
 },cancelRequest:key=>{cancellations++;assert.ok(actualCancel);return actualCancel(key);}});
 actual=f.f.application.call;actualCancel=f.f.application.cancelRequest;t.after(f.close);await f.initialize();
 f.send({jsonrpc:'2.0',id:'original-action',method:'tools/call',params:{name:'wait_for',arguments:{intent:'duration',durationMs:50}}});await flush();
 const operation=f.messages.find(row=>row.id==='original-action').result.structuredContent.operation;
 /** @param {string} id */const read=id=>f.send({jsonrpc:'2.0',id,method:'tools/call',params:{name:'inspect_operations',arguments:{intent:'status',operationRef:operation.ref}}});
 read('cancel-read');await flush();assert.equal(f.server.inspect().recovering,1);
 f.send({jsonrpc:'2.0',method:'notifications/cancelled',params:{requestId:'cancel-read'}});await flush();
 assert.equal(f.server.inspect().recovering,0);assert.equal(f.server.inspect().active,0);assert.equal(cancellations,0);
 assert.equal(f.f.bots[0].queue.list()[0].stopRequested,false);
 read('timeout-read');await flush();f.clock.advanceTo(100);await flush();
 assert.equal(f.messages.find(row=>row.id==='timeout-read').result.structuredContent.error.code,'BUDGET_EXCEEDED');
 assert.equal(f.server.inspect().recovering,0);assert.equal(f.server.inspect().active,0);assert.equal(cancellations,0);
 assert.equal(f.f.bots[0].queue.list()[0].status,'succeeded');
 read('close-read');await flush();assert.equal(f.server.inspect().recovering,1);await f.server.dispose('read-close');
 assert.equal(f.server.inspect().recovering,0);assert.equal(f.server.inspect().active,0);assert.equal(cancellations,0);
});


test('MCP并发pending永久请求各自保留最小错误空间，最终fallback不突破保留上限',async t=>{
 /** @type {((value:any)=>void)[]} */const pending=[];
 /** @type {import('../src/contracts/player-application.js').PlayerApplicationPort['call']|null} */let actual=null;
 const f=fixture({maxRetained:5,maxInFlight:4,maxMessageBytes:4096,maxRetainedBytes:10096},{call:async(name,args,context)=>{
  assert.ok(actual);await actual(name,args,context);return new Promise(resolve=>pending.push(resolve));
 }});actual=f.f.application.call;t.after(f.close);await f.initialize();
 // 前三个读请求同时占用永久名额，最后一个永久名额须由可改变状态的调用占用。
 for(let index=1;index<=3;index++)f.send({jsonrpc:'2.0',id:'r'+index,method:'tools/call',params:{name:'get_game_context',arguments:{intent:'survival'}}});
 f.send({jsonrpc:'2.0',id:'r4',method:'tools/call',params:{name:'control_operations',arguments:{intent:'interrupt'}}});
 await flush();assert.equal(pending.length,4);
 for(const [index,message]of [
  '汉'.repeat(434)+'x'.repeat(566),'汉'.repeat(434)+'x'.repeat(566),'x'.repeat(690),'x'
 ].entries()){
  assert.ok(message.length<=1000);pending[index](playerFailure('actionUnavailable',message,true));await flush();
  assert.ok(f.messages.find(row=>row.id==='r'+(index+1)));
 }
 const ids=new Set(['init','r1','r2','r3','r4']);
 const observed=f.messages.filter(row=>ids.has(row.id)).reduce((total,row)=>total+Buffer.byteLength(JSON.stringify(row)+'\n','utf8'),0);
 assert.equal(f.server.inspect().retainedBytes,observed);assert.ok(observed<=10096,'retained='+observed);
 assert.equal(f.server.inspect().active,0);assert.equal(f.server.inspect().retained,5);assert.equal(f.server.inspect().pendingRetained,0);
 f.send({jsonrpc:'2.0',id:'bounded-recovery',method:'resources/read',params:{uri:'craftbody://request/'+encodeURIComponent(JSON.stringify('r1'))}});await flush();
 assert.equal(f.messages.find(row=>row.id==='bounded-recovery').error,undefined);
 assert.equal(f.server.inspect().retainedBytes,observed);assert.equal(f.server.inspect().recovering,0);
});


for(const releaseThrows of [false,true])test('MCP计时器装配重入关闭后迟到句柄释放结果必须保留 '+releaseThrows,async t=>{
 const base=new FakeClock(),f=playerApplicationFixture({clock:base}),input=new PassThrough();
 const output=new Writable({write(chunk,encoding,callback){callback();}});
 /** @type {ReturnType<typeof createMcpStdioServer>|null} */let server=null;
 let count=0;
 const clock={nowMonoMs:()=>base.nowMonoMs(),waitUntil:base.waitUntil.bind(base),
  scheduleAt:(/** @type {number} */deadline,/** @type {()=>void} */callback)=>{
   const release=base.scheduleAt(deadline,callback);
   if(++count===1){assert.ok(server);void server.dispose('during-install');
    return releaseThrows?()=>{throw new Error('late timer release failed');}:release;}
   return release;
  }};
 server=createMcpStdioServer({application:f.application,input,output,clock,requestTimeoutMs:10,onClose:f.close});
 t.after(()=>{base.advanceTo(5000);input.destroy();output.destroy();});
 input.write(JSON.stringify({jsonrpc:'2.0',id:'init',method:'initialize',params:{protocolVersion:'2025-06-18',capabilities:{},clientInfo:{name:'late-release',version:'1'}}})+'\n');
 const result=await server.done;
 assert.equal(result.reason,'during-install');assert.equal(result.cleanup,releaseThrows?'failed':'settled');
 assert.equal(base.pendingCount,releaseThrows?1:0);
 assert.equal(server.inspect().active,0);assert.equal(server.inspect().pendingRetained,0);
});
