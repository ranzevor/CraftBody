import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { PassThrough, Writable } from 'node:stream';
import { createServer } from 'node:net';
import { ChildProcess, spawn, spawnSync } from 'node:child_process';
import { writeFile, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { normalizeConfigurationContract, createWorkerEnvironment } from '../src/bootstrap/configuration.js';
import { startCraftBodyService, ServiceStartError } from '../src/bootstrap/service.js';
import { managementWebSourceSha256 } from '../src/contracts/web-build.js';
import { buildWeb } from '../tools/build-web.mjs';
import { loadWebAssets } from '../src/adapters/http/webAssets.js';
import { createProcessDirectory } from '../src/bootstrap/processDirectory.js';
import { temporaryDirectory } from './helpers/temporaryDirectory.js';

// 两个真实服务只读同一份受信 Web 构建，进程、登录和关闭分别验证。
/** @type {ReturnType<typeof createProcessDirectory>|undefined} */
let assetDirectory;
/** @type {ReturnType<typeof buildWeb>|undefined} */
let serviceAssets;
after(async () => { if (assetDirectory) await (await assetDirectory).release(); });
async function serviceBuild() {
  const directory=process.env.CRAFTBODY_TEST_WEB_DIRECTORY;
  if(directory){
    const {sourceSha256}=await loadWebAssets(directory,managementWebSourceSha256);
    return {directory,sourceSha256};
  }
  assetDirectory ??= createProcessDirectory();
  return serviceAssets ??= assetDirectory.then(owner => buildWeb({outputDirectory:owner.directory}));
}

/** @param {any} [raw] */
function config(raw = {}) { return normalizeConfigurationContract({ schemaVersion: 1, ...raw }, process.cwd()); }
/** @param {()=>boolean} predicate */
async function until(predicate) {
  const deadline = Date.now() + 5000;
  while (!predicate()) { if (Date.now() >= deadline) throw new Error('实际服务未在期限内返回。'); await new Promise(resolve => setTimeout(resolve, 5)); }
}
async function connectionProbe() {
  let accepted = 0;
  const server = createServer(socket => { accepted++; socket.destroy(); });
  await new Promise(/** @param {(value?:void)=>void} resolve */ (resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  const address = server.address(); assert.ok(address && typeof address === 'object');
  return { minecraft: { host: '127.0.0.1', port: address.port }, get accepted() { return accepted; }, close: () => new Promise(resolve => server.close(resolve)) };
}
function streams() {
  const input = new PassThrough();
  /** @type {any[]} */ const messages = [];
  const output = new Writable({ write(chunk, encoding, callback) { messages.push(JSON.parse(chunk.toString('utf8'))); callback(); } });
  /** @param {unknown} row */ const send = row => input.write(JSON.stringify(row) + '\n');
  return { input, output, messages, send, close: () => { input.destroy(); output.destroy(); } };
}
/** @param {ReturnType<typeof streams>} io */
async function initialize(io) {
  io.send({ jsonrpc: '2.0', id: 'init', method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'service-client', version: '1' } } });
  io.send({ jsonrpc: '2.0', method: 'notifications/initialized' });
  await until(() => io.messages.some(row => row.id === 'init'));
}

test('实际主进程服务MCP初始化、空角色和EOF关闭，不循环等待自身', { timeout: 10000 }, async t => {
  const io = streams(), service = await startCraftBodyService({ configuration: config(), environment: {}, ...io });
  t.after(async () => { await service.dispose(); io.close(); });
  await initialize(io);
  io.send({ jsonrpc: '2.0', id: 'roles', method: 'tools/call', params: { name: 'get_game_context', arguments: { intent: 'roles' } } });
  await until(() => io.messages.some(row => row.id === 'roles'));
  assert.deepEqual(io.messages.find(row => row.id === 'roles').result.structuredContent.data.roles, []);
  io.input.end();
  const result = await service.done;
  assert.equal(result.status, 'closed'); assert.equal(result.pendingResources, 0); assert.equal(result.issues, 0); assert.equal(result.bots, 0);
  assert.equal(service.dispose(), service.done); assert.equal(service.inspect().mcp?.closed, true);
});

test('主服务装配两个真实Bot，角色隔离且未就绪操作明确拒绝', { timeout: 10000 }, async t => {
  const io = streams(), service = await startCraftBodyService({ configuration: config({
    bots: [{ name: 'A', username: 'CraftBody_A' }, { name: 'B', username: 'CraftBody_B' }],
    mcp: { allowedBotNames: ['A', 'B'], defaultBotName: null }, scheduler: { cleanupTimeoutMs: 1000 }
  }), environment: {}, ...io });
  t.after(async () => { await service.dispose(); io.close(); }); await initialize(io);
  io.send({ jsonrpc: '2.0', id: 'roles', method: 'tools/call', params: { name: 'get_game_context', arguments: { intent: 'roles' } } });
  await until(() => io.messages.some(row => row.id === 'roles'));
  const roles = io.messages.find(row => row.id === 'roles').result.structuredContent.data.roles;
  assert.equal(roles.length, 2); assert.notEqual(roles[0].roleRef, roles[1].roleRef);
  assert.deepEqual(service.bots.map(bot=>bot.name),['A','B']);
  assert.deepEqual(roles.map(/** @param {{name:string}} entry */ entry=>entry.name),['A','B']);
  assert.notEqual(service.bots[0].inspect().state.session.sessionRef, service.bots[1].inspect().state.session.sessionRef);
  io.send({ jsonrpc: '2.0', id: 'unready', method: 'tools/call', params: { name: 'wait_for', arguments: { intent: 'duration', durationMs: 1, roleRef: roles[0].roleRef } } });
  await until(() => io.messages.some(row => row.id === 'unready'));
  assert.equal(io.messages.find(row => row.id === 'unready').result.structuredContent.error.code, 'SESSION_NOT_READY');
  const closing = service.dispose('testStop'); assert.equal(service.dispose('again'), closing);
  assert.equal((await closing).status, 'closed'); assert.ok(service.bots.every(bot => bot.inspect().exited && bot.inspect().state.session.state === 'disposed' && bot.inspect().state.connections === 0));
});

test('生产Web构建绑定固定摘要，实际服务登录/玩家范围与关闭来自同一装配', { timeout: 15000 }, async t => {
  const built = await serviceBuild(); assert.equal(built.sourceSha256, managementWebSourceSha256);
  const io = streams(), key = 'runtime-service-fixture-'.repeat(3);
  const configuration = config({ bots: [{ name: 'A', username: 'CraftBody_A' }, { name: 'B', username: 'CraftBody_B' }],
    authorization: { principals: [{ name: 'tester', roles: ['manager', 'developer', 'player'], botNames: ['A'], auth: { mode: 'bearer', secretRef: 'env:CRAFTBODY_SERVICE_KEY' } }] },
    web: { enabled: true, port: 0, auth: { mode: 'bearer', localPrincipal: null } }
  });
  const service = await startCraftBodyService({ configuration, environment: { CRAFTBODY_SERVICE_KEY: key }, webDirectory: built.directory, ...io });
  t.after(async () => { await service.dispose(); io.close(); }); assert.ok(service.webOrigin);
  const denied = await fetch(service.webOrigin + '/app.html'); await denied.arrayBuffer(); assert.equal(denied.status, 401);
  const response = await fetch(service.webOrigin + '/api/session', { method: 'POST', headers: { origin: service.webOrigin, 'content-type': 'application/json' }, body: JSON.stringify({ mode: 'bearer', token: key }) });
  const login = await response.json(); assert.equal(response.status, 200);
  const cookie = response.headers.get('set-cookie')?.split(';')[0]; assert.ok(cookie);
  const roles = await (await fetch(service.webOrigin + '/api/player/roles', { headers: { cookie } })).json();
  assert.deepEqual(roles.result.data.roles.map(/** @param {any} role */ role => role.name), ['A']);
  const player = await (await fetch(service.webOrigin + '/api/player/roles/' + roles.result.data.roles[0].roleRef + '/player', { headers: { cookie } })).json();
  assert.equal(player.result.data.player, null);
  const managed = await (await fetch(service.webOrigin + '/api/management/bots', { headers: { cookie } })).json();
  assert.deepEqual(managed.result.bots.map(/** @param {any} bot */ bot => bot.name), ['A']);
  const diagnostic = await (await fetch(service.webOrigin + '/api/management/bots/A/diagnostics', { headers: { cookie } })).json();
  assert.equal(diagnostic.result.worker.pid, service.bots[0].inspect().pid);
  const crossed = await fetch(service.webOrigin + '/api/management/bots/B/diagnostics', { headers: { cookie } }); await crossed.arrayBuffer(); assert.equal(crossed.status, 403);
  const writeHeaders = { cookie, origin: service.webOrigin, 'content-type': 'application/json', 'x-craftbody-csrf': login.session.csrfToken };
  const body = JSON.stringify({ requestId: 'management-stop', name: 'bot.disconnect', arguments: { botName: 'A' } });
  const first = await (await fetch(service.webOrigin + '/api/management/call', { method: 'POST', headers: writeHeaders, body })).json();
  const repeated = await (await fetch(service.webOrigin + '/api/management/call', { method: 'POST', headers: writeHeaders, body })).json();
  assert.deepEqual(repeated, first); assert.equal(first.ok, true);
  const app = await fetch(service.webOrigin + '/app.html', { headers: { cookie } }); assert.equal(app.status, 200); await app.arrayBuffer();
  const before = await service.bots[0].invoke('bot.inspect', {}); assert.equal(before.channel.applications, 1); assert.equal(before.channel.managementApplications, 1);
  const logout = await fetch(service.webOrigin + '/api/session/logout', { method: 'POST', headers: writeHeaders, body: '{}' }); await logout.arrayBuffer(); assert.equal(logout.status, 200);
  const closeDeadline = Date.now() + 5000;
  for (;;) {
    const actual = await service.bots[0].invoke('bot.inspect', {});
    if (actual.channel.applications === 0 && actual.channel.managementApplications === 0) break;
    assert.ok(Date.now() < closeDeadline); await new Promise(resolve => setTimeout(resolve, 5));
  }
  const revoked = await fetch(service.webOrigin + '/api/management/bots', { headers: { cookie } }); await revoked.arrayBuffer(); assert.equal(revoked.status, 401);
  assert.equal((await service.bots[1].invoke('bot.inspect', {})).channel.applications, 0);
  const result = await service.dispose(); assert.equal(result.status, 'closed');
  assert.equal(service.inspect().web?.connections, 0); assert.equal(service.inspect().web?.pendingRequests, 0);
});

test('启动制品失败回收已经创建的Bot与认证，预取消不启动连接', { timeout: 10000 }, async t => {
  const io = streams(), peer = await connectionProbe(); t.after(io.close); t.after(peer.close);
  const configuration = config({ minecraft: peer.minecraft, bots: [{ name: 'A', username: 'CraftBody_A', autoConnect: true }],
    authorization: { principals: [{ name: 'tester', roles: ['player'], botNames: ['A'], auth: { mode: 'bearer', secretRef: 'env:CRAFTBODY_SERVICE_KEY' } }] },
    web: { enabled: true, port: 0, auth: { mode: 'bearer', localPrincipal: null } } });
  await assert.rejects(startCraftBodyService({ configuration, environment: { CRAFTBODY_SERVICE_KEY: 'test-only-'.repeat(5) },
    webDirectory: resolve('var/no-such-web-build-for-runtime-test'), ...io }), error => error instanceof ServiceStartError && error.code === 'webAssets' && error.cleanup.status === 'closed' && error.cleanup.pendingResources === 0);
  const abort = new AbortController(); abort.abort();
  await assert.rejects(startCraftBodyService({ configuration: config(), environment: {}, signal: abort.signal, ...io }),
    error => error instanceof ServiceStartError && error.cleanup.status === 'closed' && error.cleanup.bots === 0);
});

test('两个角色等待启动时取消，监督器确认同组进程均退出，不继续自动连接', {timeout:10000},async t=>{
  const io=streams(),peer=await connectionProbe(),abort=new AbortController();
  t.after(io.close);t.after(peer.close);
  const configuration=config({minecraft:peer.minecraft,
    bots:[{name:'A',username:'CraftBody_A',autoConnect:true},{name:'B',username:'CraftBody_B',autoConnect:true}],
    mcp:{allowedBotNames:['A','B'],defaultBotName:null}});
  const starting=startCraftBodyService({configuration,environment:{},signal:abort.signal,...io});
  abort.abort();
  await assert.rejects(starting,error=>error instanceof ServiceStartError&&error.code==='bots'&&
    error.cleanup.status==='closed'&&error.cleanup.pendingResources===0&&error.cleanup.issues===0);
  assert.deepEqual(io.messages,[]);assert.equal(peer.accepted,0);
});

test('同组仅一个角色就绪时进程异常退出，启动取消不能把收尾标为成功',{timeout:15000},async t=>{
  const io=streams(),abort=new AbortController();
  t.after(io.close);
  const configuration=config({bots:[{name:'A',username:'CraftBody_A'},{name:'B',username:'CraftBody_B'}],
    mcp:{allowedBotNames:['A','B'],defaultBotName:null}});
  const emit=ChildProcess.prototype.emit,exited=new Set();
  let ready=false,crashed=false;
  // 只留住本组第二个就绪通知。第一个进程真实就绪并退出后，取消仍在等待的整组。
  t.mock.method(ChildProcess.prototype,'emit',
    /** @this {ChildProcess} @param {string|symbol} event @param {...any} rest */
    function(event,...rest){
      const packet=rest[0];
      const worker=this.spawnargs.some(arg=>/[\\/]bootstrap[\\/]worker\.js$/u.test(arg));
      if(worker&&event==='exit')exited.add(this.pid);
      if(worker&&event==='message'&&packet?.kind==='ready'){
        if(packet.botName==='B')return false;
        if(packet.botName==='A'&&!ready){
          ready=true;
          setImmediate(()=>{
            this.once('exit',()=>{crashed=true;abort.abort();});
            this.kill();
          });
        }
      }
      return Reflect.apply(emit,this,[event,...rest]);
    });
  const start=startCraftBodyService({configuration,environment:{},signal:abort.signal,...io});
  t.after(async()=>{abort.abort();await start.then(service=>service.dispose(),()=>{});});
  await assert.rejects(start,error=>{
    assert.ok(error instanceof ServiceStartError);
    assert.equal(error.code,'bots');assert.equal(ready,true);assert.equal(crashed,true);
    assert.equal(error.cleanup.status,'failed',JSON.stringify(error.cleanup));
    // 进程确实退出，缺少正常关闭确认的监督器仍须作为一项未成功释放的资源报告。
    assert.equal(exited.size,2);
    assert.equal(error.cleanup.pendingResources,1);assert.equal(error.cleanup.issues,1);
    return true;
  });
  assert.deepEqual(io.messages,[]);
});

test('本机登录交付期间取消会关闭真实Web，不继续创建MCP或自动连接', { timeout: 10000 }, async t => {
  const built = await serviceBuild(), io = streams(), abort = new AbortController(), peer = await connectionProbe(); t.after(io.close); t.after(peer.close);
  let origin = '';
  const configuration = config({ minecraft: peer.minecraft, bots: [{ name: 'A', username: 'CraftBody_A', autoConnect: true }],
    authorization: { principals: [{ name: 'local', roles: ['manager'], botNames: ['A'], auth: { mode: 'localToken' } }] },
    web: { enabled: true, port: 0, auth: { mode: 'localToken', localPrincipal: 'local' } } });
  await assert.rejects(startCraftBodyService({ configuration, environment: {}, webDirectory: built.directory, signal: abort.signal,
    onLocalLogin: login => { origin = login.origin; assert.ok(login.token.length >= 32); abort.abort(); }, ...io }),
    error => error instanceof ServiceStartError && error.cleanup.status === 'closed' && error.cleanup.pendingResources === 0);
  assert.ok(origin.startsWith('http://127.0.0.1:')); await assert.rejects(fetch(origin + '/'));
  assert.deepEqual(io.messages, []); assert.equal(peer.accepted, 0);
});

test('CLI真实子进程stdout仅MCP，完成往返与EOF资源关闭', { timeout: 15000 }, async t => {
  const compatibility = JSON.parse(await readFile(new URL('../compatibility.json', import.meta.url), 'utf8'));
  assert.equal(compatibility.runtimeEntryAvailable, true);
  const child = spawn(process.execPath, ['bin/craftbody.js'], { cwd: process.cwd(), env: createWorkerEnvironment(process.env, process.platform), stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  t.after(() => { if (child.exitCode === null) child.kill(); });
  /** @type {any[]} */ const messages = []; let text = '', stderr = '';
  child.stdout.on('data', (/** @type {Buffer} */ part) => {
    text += part.toString('utf8'); assert.ok(text.length < 262144);
    for (;;) { const end = text.indexOf('\n'); if (end < 0) break; const line = text.slice(0, end); text = text.slice(end + 1); messages.push(JSON.parse(line)); }
  });
  child.stderr.on('data', (/** @type {Buffer} */ part) => { stderr += part.toString('utf8'); assert.ok(stderr.length < 65536); });
  const closed = new Promise(/** @param {(value:{code:number|null,signal:NodeJS.Signals|null})=>void} resolve */ (resolve, reject) => { child.once('error', reject); child.once('close', (code, signal) => resolve({ code, signal })); });
  /** @param {unknown} row */ const send = row => child.stdin.write(JSON.stringify(row) + '\n');
  send({ jsonrpc: '2.0', id: 'init', method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'installed-cli-client', version: '1' } } });
  send({ jsonrpc: '2.0', method: 'notifications/initialized' }); await until(() => messages.some(row => row.id === 'init'));
  send({ jsonrpc: '2.0', id: 'roles', method: 'tools/call', params: { name: 'get_game_context', arguments: { intent: 'roles' } } });
  await until(() => messages.some(row => row.id === 'roles'));
  assert.deepEqual(messages.find(row => row.id === 'roles').result.structuredContent.data.roles, []);
  child.stdin.end(); assert.deepEqual(await closed, { code: 0, signal: null }); assert.equal(text, ''); assert.equal(stderr, '');
});

test('CLI配置核验不启动网络，错误选项非零退出且不输出秘密或协议外stdout', async t => {
  const peer = await connectionProbe(); t.after(peer.close);
  const folder = await temporaryDirectory(t, 'craftbody-cli-config-'), file = resolve(folder, 'runtime.json');
  await writeFile(file, JSON.stringify({ schemaVersion: 1, minecraft: peer.minecraft, bots: [{ name: 'A', username: 'CraftBody_A', autoConnect: true }] }));
  const options = { cwd: process.cwd(), env: createWorkerEnvironment(process.env, process.platform), encoding: /** @type {const} */ ('utf8'), windowsHide: true, timeout: 10000 };
  const checked = spawnSync(process.execPath, ['bin/craftbody.js', '--check-config', '--config', file], options);
  assert.equal(checked.status, 0); assert.equal(checked.stdout, ''); assert.match(checked.stderr, /配置有效/); assert.equal(peer.accepted, 0);
  const invalid = spawnSync(process.execPath, ['bin/craftbody.js', '--not-a-craftbody-option', 'secret-test-fixture-never-print'], options);
  assert.equal(invalid.status, 1); assert.equal(invalid.stdout, ''); assert.equal(invalid.stderr.includes('secret-test-fixture-never-print'), false);
});

for (const endBeforeError of [false, true]) test('服务传输失败不能被资源释放成功掩盖 ' + endBeforeError, { timeout: 10000 }, async t => {
  const input = new PassThrough();
  /** @type {((error?:Error|null)=>void)|null} */ let release = null;
  const output = new Writable({ write(chunk, encoding, callback) { release = callback; } });
  const service = await startCraftBodyService({ configuration: config(), environment: {}, input, output });
  t.after(async () => { await service.dispose(); input.destroy(); output.destroy(); });
  input.write(JSON.stringify({ jsonrpc: '2.0', id: 'init', method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'failed-output', version: '1' } } }) + '\n');
  await until(() => release !== null);
  if (endBeforeError) { input.end(); await new Promise(resolve => setImmediate(resolve)); }
  assert.ok(release); const callback = /** @type {(error:Error)=>void} */ (release); callback(new Error('fixture output failed'));
  const result = await service.done;
  assert.equal(result.status, 'failed'); assert.equal(result.pendingResources, 0); assert.equal(result.transportFailed, true);
  assert.equal(service.inspect().mcp?.closed, true);
});

test('CLI实际输出管道断开必须非零退出，不能因资源已释放返回成功', { timeout: 15000 }, async t => {
  const child = spawn(process.execPath, ['bin/craftbody.js'], { cwd: process.cwd(), env: createWorkerEnvironment(process.env, process.platform), stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  t.after(() => { if (child.exitCode === null) child.kill(); });
  let stderr = '';
  child.stderr.on('data', (/** @type {Buffer} */ bytes) => { stderr += bytes.toString('utf8'); });
  child.stdin.on('error', () => {});
  const closed = new Promise(/** @param {(value:number|null)=>void} resolve */ (resolve, reject) => { child.once('error', reject); child.once('close', resolve); });
  const pipeClosed = new Promise(resolve => child.stdout.once('close', resolve));
  child.stdout.destroy(); await pipeClosed;
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 'broken-output', method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'closed-pipe', version: '1' } } }) + '\n');
  assert.equal(await closed, 1); assert.match(stderr, /服务未正常结束/);
});

for (const failure of ['inputError', 'inputCapacity', 'invalidInputEncoding']) test('输入失败先发生，后续主动关闭保留失败 ' + failure, { timeout: 10000 }, async t => {
  const input = new PassThrough();
  /** @type {((error?:Error|null)=>void)|null} */ let release = null;
  const output = new Writable({ write(chunk, encoding, callback) { release = callback; } });
  const service = await startCraftBodyService({ configuration: config(), environment: {}, input, output });
  t.after(async () => { await service.dispose(); input.destroy(); output.destroy(); });
  input.write(JSON.stringify({ jsonrpc: '2.0', id: 'init', method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'failed-input', version: '1' } } }) + '\n');
  await until(() => release !== null);
  if (failure === 'inputError') {
    const emitted = new Promise(resolve => input.once('error', resolve));
    input.destroy(new Error('fixture input failed')); await emitted;
  } else if (failure === 'inputCapacity') {
    input.write(Buffer.alloc(262145, 0x20));
  } else {
    input.setEncoding('utf8'); input.write(Buffer.from(' '));
  }
  assert.equal(service.inspect().mcp?.closing, true);
  assert.equal(service.inspect().mcp?.closed, false);
  const closing = service.dispose('manualAfterInputFailure');
  assert.ok(release); const callback = /** @type {()=>void} */ (release); callback();
  const result = await closing;
  assert.equal(result.reason, failure); assert.equal(result.status, 'failed'); assert.equal(result.transportFailed, true);
  assert.equal(result.pendingResources, 0); assert.equal(result.issues, 0); assert.equal(service.inspect().mcp?.closed, true);
});

test('启用崩溃恢复后仅重建退出角色，旧订阅、旧授权和退出凭据不转给新进程',{timeout:40000},async t=>{
  const io=streams();
  /** @type {string[]} */const issues=[];
  /** @type {(value:string)=>void} */let signal=()=>{};
  const recovering=new Promise(/** @param {(value:string)=>void} resolve */resolve=>{signal=resolve;});
  const service=await startCraftBodyService({configuration:config({
    bots:[{name:'A',username:'CraftBody_A'},{name:'B',username:'CraftBody_B'}],
    mcp:{allowedBotNames:['A','B'],defaultBotName:null},workers:{restartOnCrash:true}
  }),environment:{...process.env,NODE_OPTIONS:'--not-a-valid-node-option',CRAFTBODY_PARENT_SECRET:'synthetic-parent-only'},
    onIssue:issue=>{
      issues.push(issue.botName+' '+issue.code);
      if(['workerRestarted','workerRestartFailed'].includes(issue.code))signal(issue.code);
    },...io});
  t.after(async()=>{await service.dispose();io.close();});await initialize(io);
  const [a,b]=service.bots,initial=a.inspect(),other=b.inspect();
  const stream=await service.application.asyncEvents.open({botNames:['A']});
  assert.ok(stream.subscription);
  const roleRef=stream.snapshot.roles[0].roleRef;
  const pending=assert.rejects(stream.subscription.next());
  const grant=randomUUID();await a.invoke('player.open',{applicationRef:grant});
  assert.ok(initial.pid&&initial.pid!==process.pid&&initial.pid!==other.pid&&!a.inspect().exited);
  process.kill(initial.pid,'SIGKILL');
  const exit=await a.done;await pending;
  assert.equal(exit.status,'failed');assert.equal(exit.exited,true);assert.equal(a.inspect().unexpectedExit,true);
  assert.equal(exit.pendingRequests,0);assert.equal(exit.pendingTimers,0);
  assert.equal(await recovering,'workerRestarted',JSON.stringify(issues));
  const [next,untouched]=service.bots;
  assert.notEqual(a,next);assert.notEqual(a.workerRef,next.workerRef);assert.notEqual(initial.state.session.sessionRef,next.inspect().state.session.sessionRef);
  assert.equal(untouched,b);assert.equal(b.inspect().pid,other.pid);assert.equal(b.inspect().exited,false);
  assert.equal(next.inspect().state.session.state,'idle');
  const inspect=await next.invoke('bot.inspect',{});
  assert.equal(inspect.channel.applications,0);assert.equal(inspect.runtime.environmentKeys.includes('NODE_OPTIONS'),false);
  assert.equal(inspect.runtime.environmentKeys.includes('CRAFTBODY_PARENT_SECRET'),false);
  await assert.rejects(next.invoke('player.call',{name:'get_game_context',arguments:{intent:'connection'},requestKey:'old'},{grantRef:grant}));
  io.send({jsonrpc:'2.0',id:'renewed',method:'tools/call',params:{name:'get_game_context',arguments:{intent:'connection',roleRef}}});
  await until(()=>io.messages.some(row=>row.id==='renewed'));
  const answer=io.messages.find(row=>row.id==='renewed').result.structuredContent;
  assert.equal(answer.kind,'result',JSON.stringify(answer));assert.equal(answer.outcome,'achieved');
  const reopened=await service.application.asyncEvents.open({botNames:['A']});
  assert.equal(reopened.snapshot.roles[0].roleRef,roleRef);assert.ok(reopened.subscription);reopened.subscription.close();
  assert.equal((await next.invoke('bot.inspect',{})).channel.applications,1);
  assert.equal(issues.filter(code=>code==='A workerRestarted').length,1);
  const closed=await service.dispose();assert.equal(closed.status,'closed',JSON.stringify(closed));assert.equal(closed.pendingResources,0);
  assert.ok(service.bots.every(worker=>worker.inspect().exited));
});

test('主服务真实入口持有不同worker PID，单Bot崩溃仍可观察另一Bot', { timeout: 25000 }, async t => {
  const io = streams(), service = await startCraftBodyService({ configuration: config({
    bots: [{ name: 'A', username: 'CraftBody_A' }, { name: 'B', username: 'CraftBody_B' }],
    mcp: { allowedBotNames: ['A', 'B'], defaultBotName: null }, scheduler: { cleanupTimeoutMs: 1000 }
  }), environment: { ...process.env, NODE_OPTIONS: '--not-a-valid-node-option', CRAFTBODY_PARENT_SECRET: 'synthetic-parent-only' }, ...io });
  t.after(async () => { await service.dispose(); io.close(); }); await initialize(io);
  const [a, b] = /** @type {any[]} */ (service.bots), first = a.inspect(), second = b.inspect();
  assert.ok(Number.isInteger(first.pid) && Number.isInteger(second.pid));
  assert.notEqual(first.pid, process.pid); assert.notEqual(first.pid, second.pid);
  const observed = await a.invoke('bot.inspect', {});
  assert.equal(observed.runtime.environmentKeys.includes('CRAFTBODY_PARENT_SECRET'), false);
  assert.equal(observed.runtime.environmentKeys.includes('NODE_OPTIONS'), false);
  process.kill(first.pid, 'SIGKILL'); await a.done;
  io.send({ jsonrpc: '2.0', id: 'after-crash', method: 'tools/call', params: { name: 'get_game_context', arguments: { intent: 'roles' } } });
  await until(() => io.messages.some(row => row.id === 'after-crash'));
  const roles = io.messages.find(row => row.id === 'after-crash').result.structuredContent.data.roles;
  assert.equal(roles.find(/** @param {any} role */ role => role.name === 'A').state, 'isolated');
  assert.equal(roles.find(/** @param {any} role */ role => role.name === 'B').state, 'idle');
  const result = await service.dispose();
  assert.equal(result.status, 'failed'); assert.equal(result.pendingResources, 1);
  assert.ok(service.bots.every(bot => /** @type {any} */ (bot.inspect()).exited));
});
