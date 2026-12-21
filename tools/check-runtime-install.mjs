import { mkdtemp, mkdir, rename, readFile, writeFile, realpath, lstat, rm, rmdir } from 'node:fs/promises';
import { resolve, dirname, basename, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { buildWeb } from './build-web.mjs';
import { managementWebSourceSha256 } from '../src/contracts/web-build.js';
import { buildSourceArchive, extractSourceArchive } from './lib/source-distribution.mjs';
import { assertRuntimeDependencyClosure } from './lib/project-checks.mjs';
import { assertInstalledPackages, prepareWorkspaceInstall } from './lib/workspace-install.mjs';
const root = fileURLToPath(new URL('../', import.meta.url));
const npmCli = process.env.npm_execpath ?? join(dirname(process.execPath), 'node_modules/npm/bin/npm-cli.js');
const inputs = process.argv.slice(2);
const workspace = inputs[0] === '--workspace';
if (workspace) {
  inputs.shift();
  if (inputs.length) throw new Error('工作目录安装只核验无本地物品表的运行环境。带原件的发行验收使用归档安装。');
}
const flags = new Set(['--java', '--javac', '--client', '--mappings', '--libraries', '--version', '--index', '--chinese']);
const selected = new Set();
for (let index = 0; index < inputs.length; index += 2) {
  const flag = inputs[index], value = inputs[index + 1];
  if (!flags.has(flag) || selected.has(flag) || !value || value.startsWith('--')) throw new Error('安装验证接受 rules:generate 的本地资源参数，每个参数仅可指定一次。');
  selected.add(flag); inputs[index + 1] = resolve(value);
}
if (inputs.length && (!selected.has('--client') || !selected.has('--chinese'))) throw new Error('完整安装验证需要 --client 和 --chinese。');
const base = workspace ? join(root, 'var') : tmpdir();
let createdWorkspaceBase=false;
/** @type {import('node:fs').BigIntStats|null} */let workspaceBaseIdentity=null;
if(workspace){
  try{
    if(!(await lstat(base)).isDirectory())throw new Error('工作目录安装需要实际的 var 目录。');
  }catch(error){
    if(/** @type {NodeJS.ErrnoException} */(error).code!=='ENOENT')throw error;
    await mkdir(base,{mode:0o700});
    createdWorkspaceBase=true;
    workspaceBaseIdentity=await lstat(base,{bigint:true});
    if(!workspaceBaseIdentity.isDirectory())throw new Error('工作目录安装需要实际的 var 目录。');
  }
}
/** @type {string} */let parent=base;
/** @type {string|null} */let temporary=null;
/** @type {import('node:fs').BigIntStats|null} */let identity=null;
let temporaryReleased=false;
try {
  parent=await realpath(base);
  if(workspace&&relative(base,parent))throw new Error('工作目录安装需要实际的 var 目录。');
  const runDirectory=await mkdtemp(join(parent, 'craftbody-runtime-install-'));
  temporary=runDirectory;
  identity=await lstat(runDirectory,{bigint:true});
  const target = join(runDirectory, 'installed');
  const candidate = workspace ? await prepareWorkspaceInstall(target) : await buildSourceArchive(root, join(runDirectory, 'candidate'));
  if ('archive' in candidate) await extractSourceArchive(candidate.archive, target, { sourceRoot: root });
  const preload = 'loader' in candidate ? ['--import', candidate.loader] : [];
  const web = await buildWeb({ sourceDirectory: join(workspace ? root : target, 'web'), outputDirectory: join(runDirectory, 'web-build') });
  if (web.sourceSha256 !== managementWebSourceSha256) throw new Error('Web 源码与启动器固定摘要不匹配。');
  await rename(web.directory, resolve(target, 'web-dist'));
  const env = { ...process.env };
  if (workspace) {
    for (const key of Object.keys(env)) if (/^(?:NODE_OPTIONS|NODE_PATH|NODE_COMPILE_CACHE|npm_config_(?:cache|logs_dir|logs_max|update_notifier))$/i.test(key)) delete env[key];
    Object.assign(env, { TMP:temporary, TEMP:temporary, TMPDIR:temporary, NODE_DISABLE_COMPILE_CACHE:'1',
      npm_config_cache:join(temporary, 'npm-cache'), npm_config_logs_max:'0', npm_config_update_notifier:'false' });
  }
  /** @param {string[]} args @param {string} stage @param {number} [timeout] @returns {Promise<string>} */
  async function execute(args, stage, timeout = 60000) {
    return await new Promise((done, reject) => {
      const child = spawn(process.execPath, args, { cwd: target, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
      let output = '', bytes = 0, stopped = false;
      /** @type {unknown} */ let failure;
      function stop(){
        if(stopped)return;
        stopped=true;
        try{child.kill();}catch(error){failure??=error;}
      }
      const timer = setTimeout(stop, timeout);
      /** @param {Buffer} data @param {boolean} error */
      function collect(data, error) {
        bytes += data.length;
        if (bytes > 2097152) { stop(); return; }
        if (error) process.stderr.write(data);
        else output += data.toString('utf8');
      }
      child.stdout.on('data', data => collect(data, false)); child.stderr.on('data', data => collect(data, true));
      // 进程报告错误时仍可能持有安装目录，等待 close 后再让调用方释放目录。
      child.on('error', error => { failure ??= error; });
      child.once('close', (code, signal) => { clearTimeout(timer);
        if(failure){reject(failure);return;}
        code === 0 && !stopped ? done(output) : reject(new Error('安装验证子进程失败：' + JSON.stringify({ stage, code, signal, stopped })));
      });
    });
  }
  const npmVersion = (await execute([npmCli, '--version'], 'npm-version')).trim();
  if (process.version !== 'v22.15.0' || npmVersion !== '10.9.2') throw new Error('运行复现基线不匹配。');
  const lock = await readFile(join(target, 'package-lock.json'));
  const required = assertRuntimeDependencyClosure(JSON.parse(await readFile(join(target, 'package.json'), 'utf8')), JSON.parse(lock.toString('utf8')));
  async function verifyDependencies() {
    if (!(await readFile(join(target, 'package-lock.json'))).equals(lock)) throw new Error('安装期间锁文件发生变化。');
    assertInstalledPackages(target, required);
  }
  const install = workspace ? ['--prefix', target, '--replace-registry-host=never'] : ['--offline'];
  await execute([npmCli, 'ci', ...install, '--ignore-scripts', '--omit=dev', '--no-audit', '--no-fund'], 'production-install');
  await verifyDependencies();
  const probe = String.raw`
import { loadConfiguration, normalizeConfigurationContract, createWorkerEnvironment } from './src/bootstrap/configuration.js';
import { access, readFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { PassThrough, Writable } from 'node:stream';
import { startCraftBodyService } from './src/bootstrap/service.js';
import { loadWebAssets } from './src/adapters/http/webAssets.js';
import { mcpProtocolVersion } from './src/adapters/mcp/stdio.js';
import { createPacketBoundary } from './src/adapters/minecraft/packetBoundary.js';
import { minecraftProtocolData } from './src/adapters/minecraft/protocolData.js';

const generated = process.argv[2] === 'generated';
function requiresLocalItems(result) {
  return result?.kind === 'rejected' && result.error?.code === 'OBSERVATION_UNAVAILABLE' &&
    result.error.message.includes('npm run rules:generate');
}
async function verifyInstalledCli() {
  const child = spawn(process.execPath, [...__PRELOAD__, 'bin/craftbody.js', '--config', resolve('cli-runtime.json')], { cwd: process.cwd(), env: createWorkerEnvironment(process.env, process.platform), stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  const parts = [], errors = [];
  let pending = '', failure = null, receivedInitialize = false, receivedRoles = false, receivedItem = false, receivedItems = false, total = 0;
  let killRequested = false;
  const fail = error => {
    failure ??= error;
    if (killRequested) return;
    killRequested = true;
    try { child.kill(); } catch {}
  };
  const timer = setTimeout(() => fail(new Error('安装CLI超时。')), 15000);
  child.stdin.on('error', fail);
  const closed = new Promise((resolve, reject) => {
    child.on('error', error => { failure ??= error; });
    child.once('close', (code, signal) => {
      clearTimeout(timer);
      if (failure || code !== 0 || signal || errors.length || pending || !receivedInitialize || !receivedRoles || !receivedItem || !receivedItems) reject(failure ?? new Error('安装CLI未完成真实MCP往返。'));
      else resolve(code);
    });
  });
  child.stderr.on('data', bytes => { total += bytes.length; errors.push(Buffer.from(bytes)); if (total > 262144) fail(new Error('安装CLI输出超限。')); });
  child.stdout.on('data', bytes => {
    total += bytes.length; if (total > 262144) { fail(new Error('安装CLI输出超限。')); return; }
    parts.push(Buffer.from(bytes)); pending += bytes.toString('utf8');
    try {
      for (;;) {
        const end = pending.indexOf('\n'); if (end < 0) break;
        const message = JSON.parse(pending.slice(0, end)); pending = pending.slice(end + 1);
        if (message.id === 'installed-init' && !receivedInitialize) {
          if (message.result?.protocolVersion !== '2025-06-18') throw Error('安装CLI初始化版本错误。');
          receivedInitialize = true;
          child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
          child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 'installed-roles', method: 'tools/call', params: { name: 'get_game_context', arguments: { intent: 'roles' } } }) + '\n');
        } else if (message.id === 'installed-roles' && !receivedRoles) {
          const result = message.result?.structuredContent;
          if (message.result?.isError !== false || result?.kind !== 'result' || !Array.isArray(result.data?.roles) || result.data.roles.length !== 2 || result.data.roles.map(role => role.name).join(',') !== 'A,B' || result.data.roles.some(role => role.state !== 'idle' || role.ready)) throw Error('安装CLI隔离角色结果错误。');
          receivedRoles = true;
          child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 'installed-item', method: 'tools/call', params: { name: 'query_rules', arguments: { intent: 'item', item: 'crossbow', roleRef: result.data.roles[0].roleRef } } }) + '\n');
        } else if (message.id === 'installed-item' && !receivedItem) {
          const result = message.result?.structuredContent, data = result?.data;
          if (generated) {
            if (message.result?.isError !== false || data?.scope !== 'builtin_defaults' || data?.serverOverrides !== 'unobserved' || data.item?.defaultComponents?.['minecraft:max_damage'] !== 465 || data.item?.defaultComponents?.['minecraft:charged_projectiles']?.length !== 0) throw Error('安装CLI官方物品原型查询错误。');
          } else if (message.result?.isError !== true || !requiresLocalItems(result)) throw Error('干净安装CLI应引导生成物品数据。');
          receivedItem = true;
          child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 'installed-items', method: 'tools/call', params: { name: 'query_rules', arguments: { intent: 'items', query: 'sword', limit: 3 } } }) + '\n');
        } else if (message.id === 'installed-items' && !receivedItems) {
          const result = message.result?.structuredContent, data = result?.data;
          if (generated) {
            if (message.result?.isError !== false || data?.total !== 1333 || data?.items?.length !== 3 || typeof data?.nextCursor !== 'string') throw Error('安装CLI物品分页查询错误。');
          } else if (message.result?.isError !== true || !requiresLocalItems(result)) throw Error('干净安装CLI规则列表应引导生成物品数据。');
          receivedItems = true; child.stdin.end();
        } else throw Error('安装CLI产生意外stdout。');
      }
    } catch (error) { fail(error); }
  });
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 'installed-init', method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'installation-client', version: '1' } } }) + '\n');
  await closed;
  const bytes = Buffer.concat(parts);
  return { exitCode: 0, stdoutBytes: bytes.length,
    stdoutSha256: createHash('sha256').update(bytes).digest('hex'), stderr: '', stderrBytes: 0,
    mcpRoundTrip: true, roles: 2, itemRules: ['item', 'items'], localItems: generated ? 'verified' : 'generationRequired', gameConnection: false };
}

const loaded = await loadConfiguration({ argv: [], env: {}, cwd: process.cwd() });
if (loaded.config.minecraft.gameVersion !== '1.21.1' || loaded.config.bots.length !== 0) throw Error('生产配置加载错误。');
const excluded = new Set(['typescript', 'acorn', '@types/node', 'minecraft-protocol', 'minecraft-data']);
const locked = JSON.parse(await readFile('package-lock.json', 'utf8')).packages;
for (const [path, spec] of Object.entries(locked)) {
  if (!path) continue;
  if (!path.startsWith('node_modules/') || path.includes('..') || path.includes('\\')) throw Error('生产依赖路径无效。');
  if (spec.dev) excluded.add(path.slice('node_modules/'.length));
  else {
    const installed = JSON.parse(await readFile(path + '/package.json', 'utf8'));
    if (installed.version !== spec.version || installed.name !== path.split('node_modules/').at(-1)) throw Error('生产依赖与锁文件不一致：' + path);
  }
}
for (const name of excluded) {
  let exists = true;
  try { await access('node_modules/' + name); } catch (error) { if (error.code !== 'ENOENT') throw error; exists = false; }
  if (exists) throw Error('开发包进入生产安装：' + name);
}
const ajv = JSON.parse(await readFile('node_modules/ajv/package.json', 'utf8'));
if (ajv.version !== '8.20.0' || mcpProtocolVersion !== '2025-06-18') throw Error('生产依赖或MCP版本不匹配。');
const codec = createPacketBoundary({ state: 'status', direction: 'toServer', data: minecraftProtocolData });
try {
  const wire = Buffer.from('010020000000000001', 'hex'), packet = codec.decode(wire);
  if (packet.data.params.time !== 9007199254740993n || !codec.encode(packet.data).equals(wire)) throw Error('生产自有协议入口未保持signed64。');
} finally { if (!codec.dispose().requestsComplete) throw Error('生产协议入口未释放。'); }

const configuration = normalizeConfigurationContract({ schemaVersion: 1, bots: [{ name: 'A', username: 'CraftBody_A' }, { name: 'B', username: 'CraftBody_B' }], viewer: { enabled: false },
  authorization: { principals: [{ name: 'probe', roles: ['manager', 'developer', 'player'], botNames: ['A'], auth: { mode: 'bearer', secretRef: 'env:CRAFTBODY_INSTALL_PROBE_KEY' } }] },
  web: { enabled: true, port: 0, auth: { mode: 'bearer', localPrincipal: null, sessionTtlMs: 60000, idleTimeoutMs: 60000 } }
}, process.cwd());
const material = 'install-probe-'.repeat(4), input = new PassThrough(), output = new Writable({ write(_chunk, _encoding, callback) { callback(); } });
let service, closed;
try {
  const assets = await loadWebAssets(resolve('web-dist'), __SOURCE_SHA__);
  service = await startCraftBodyService({ configuration, environment: { ...createWorkerEnvironment(process.env, process.platform), CRAFTBODY_INSTALL_PROBE_KEY: material }, input, output, webDirectory: resolve('web-dist') });
  if (!service.webOrigin) throw Error('生产主服务Web未装配。');
  const server = { origin: service.webOrigin };
  const workers = service.bots.map(bot => bot.inspect());
  if (workers.length !== 2 || workers.some(worker => !worker.pid || worker.pid === process.pid) || workers[0].pid === workers[1].pid) throw Error('生产主服务没有隔离Bot进程。');
  const denied = await fetch(server.origin + '/app.html'); await denied.arrayBuffer();
  if (denied.status !== 401) throw Error('生产私有资源没有拒绝未登录读取。');
  const login = await fetch(server.origin + '/api/session', { method: 'POST', headers: { origin: server.origin, 'content-type': 'application/json' },
    body: JSON.stringify({ mode: 'bearer', token: material }) });
  const session = await login.json(), cookie = login.headers.get('set-cookie')?.split(';')[0];
  if (login.status !== 200 || !cookie || session.session.principal !== 'probe') throw Error('生产认证实际交换失败。');
  const catalog = []; let catalogPath = '/api/player/tools', catalogPages = 0;
  for (let index = 0; index < 24; index++) {
    const page = await fetch(server.origin + catalogPath, { headers: { cookie } }), body = await page.json();
    if (page.status !== 200 || !Array.isArray(body.tools) || body.tools.length === 0) throw Error('生产玩家目录分页未通过真实HTTP。');
    catalog.push(...body.tools); catalogPages++;
    if (body.nextCursor === undefined) { catalogPath = ''; break; }
    if (typeof body.nextCursor !== 'string' || !/^[0-9a-f-]{36}$/.test(body.nextCursor)) throw Error('生产玩家目录分页引用无效。');
    catalogPath = '/api/player/tools/after/' + body.nextCursor;
  }
  if (catalogPath || catalog.length !== 24 || new Set(catalog.map(tool => tool.name)).size !== 24 || catalog.reduce((n, tool) => n + tool.inputSchema.oneOf.length, 0) !== 122) throw Error('生产玩家目录未通过真实HTTP。');
  const roles = await (await fetch(server.origin + '/api/player/roles', { headers: { cookie } })).json();
  if (roles.result.data.roles.length !== 1 || roles.result.data.roles[0].name !== 'A' || roles.result.data.roles[0].ready) throw Error('生产玩家授权范围错误。');
  const rulesResponse = await fetch(server.origin + '/api/player/call', { method: 'POST', headers: { cookie, origin: server.origin, 'content-type': 'application/json', 'x-craftbody-csrf': session.session.csrfToken },
    body: JSON.stringify({ requestId: 'installed-http-rules', name: 'query_rules', arguments: { intent: 'item', item: 'diamond_sword', roleRef: roles.result.data.roles[0].roleRef } }) });
  const rules = await rulesResponse.json();
  if (generated) {
    if (rulesResponse.status !== 200 || rules.result?.data?.scope !== 'builtin_defaults' || rules.result?.data?.item?.defaultComponents?.['minecraft:max_damage'] !== 1561) throw Error('生产HTTP物品规则查询未通过实际worker。');
  } else if (rulesResponse.status !== 422 || !requiresLocalItems(rules.result)) throw Error('干净安装HTTP应由角色提示生成物品数据。');
  const management = await (await fetch(server.origin + '/api/management/bots', { headers: { cookie } })).json();
  if (management.result.bots.length !== 1 || management.result.bots[0].name !== 'A') throw Error('生产管理worker范围错误。');
  const diagnostic = await (await fetch(server.origin + '/api/management/bots/A/diagnostics', { headers: { cookie } })).json();
  if (diagnostic.result.worker.pid !== workers[0].pid) throw Error('生产管理未从实际worker返回。');
  const deniedBot = await fetch(server.origin + '/api/management/bots/B/status', { headers: { cookie } }); await deniedBot.arrayBuffer();
  if (deniedBot.status !== 403) throw Error('生产跨Bot范围没有拒绝。');
  const page = await fetch(server.origin + '/app.html', { headers: { cookie } });
  if (page.status !== 200 || !(await page.text()).includes('CraftBody')) throw Error('生产构建资源未进入实际服务。');
  closed = await service.dispose();
  const webClosed = service.inspect().web;
  if (closed.status !== 'closed' || webClosed.connections !== 0 || webClosed.pendingRequests !== 0 || service.bots.some(bot => !bot.inspect().exited)) throw Error('生产服务未完整关闭。');
  const cli = await verifyInstalledCli();
  process.stdout.write(JSON.stringify({ node: process.version, ajv: ajv.version, gameVersion: '1.21.1', mcpProtocolVersion, bots: 2, isolatedWorkerPids: workers.map(worker => worker.pid), authorizedBots: ['A'],
    devPackagesAbsent: true, protocolResearchPackagesAbsent: true, ownedPacketCodec: true, realHttp: true, bearerEnvironmentAuthentication: true, privateAssetDenied: true, tools: 24, intents: 122, catalogPages, itemRules: generated ? { localItems:'verified', items: 1333, componentTypes: 30, http: true } : { localItems:'generationRequired', http:true },
    boundWebSourceSha256: assets.sourceSha256, cli, gameConnection: false, close: closed }) + '\n');
} finally {
  if (service) await service.dispose();
  input.destroy(); output.destroy();
}
  `.replace('__SOURCE_SHA__', JSON.stringify(web.sourceSha256)).replace('__PRELOAD__', () => JSON.stringify(preload));

  await writeFile(resolve(target, 'install-probe.mjs'), probe, { encoding: 'utf8', flag: 'wx' });
  await writeFile(join(target, 'cli-runtime.json'), JSON.stringify({ schemaVersion: 1,
    bots: [{ name: 'A', username: 'CraftBody_A' }, { name: 'B', username: 'CraftBody_B' }],
    mcp: { allowedBotNames: ['A', 'B'], defaultBotName: null }
  }), { flag: 'wx' });
  const beforeGeneration = JSON.parse(await execute([...preload, 'install-probe.mjs', 'source-only'], 'source-only'));
  let result = beforeGeneration;
  if (inputs.length) {
    await execute([npmCli, '--silent', 'run', 'rules:generate', '--', ...inputs], 'local-generation', 300000);
    await verifyDependencies();
    result = JSON.parse(await execute(['install-probe.mjs', 'generated'], 'generated-runtime'));
  }
  const binding = 'archive' in candidate ? { sourceSha256:candidate.sourceSha256, archiveSha256:candidate.archiveSha256 } :
    { mode:'workspace', runtimeSha256:candidate.runtimeSha256 };
  process.stdout.write(JSON.stringify({ node: process.version, npm: npmVersion, ...binding, generatedLocally:inputs.length > 0,
    lockSha256: createHash('sha256').update(lock).digest('hex'), webSourceSha256: web.sourceSha256,
    webManifestSha256: web.manifestSha256, beforeGeneration, result }, null, 2) + '\n');
} finally {
  if(temporary){
    const actual = await realpath(temporary), current = await lstat(temporary, { bigint:true });
    if (relative(dirname(actual), parent) || basename(actual) !== basename(temporary) || !/^craftbody-runtime-install-[A-Za-z0-9]+$/.test(basename(actual)) ||
        !current.isDirectory() || !identity || current.ino !== identity.ino || current.dev !== identity.dev || current.birthtimeNs !== identity.birthtimeNs) throw new Error('安装临时目录位置发生变化。');
    await rm(actual, { recursive: true, force: false, maxRetries:4, retryDelay:200 });
    temporaryReleased=true;
  }
  if(createdWorkspaceBase&&(!temporary||temporaryReleased)){
    const currentBase=await lstat(base,{bigint:true});
    if(!workspaceBaseIdentity||!currentBase.isDirectory()||currentBase.ino!==workspaceBaseIdentity.ino||
      currentBase.dev!==workspaceBaseIdentity.dev||currentBase.birthtimeNs!==workspaceBaseIdentity.birthtimeNs)
      throw new Error('工作目录临时 var 身份发生变化。');
    await rmdir(base);
  }
}
