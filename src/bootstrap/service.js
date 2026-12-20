import { createMonotonicClock } from '../sessions/clock.js';
import { createResourceScope } from '../sessions/resourceScope.js';
import { createWorkerSupervisor } from '../workers/supervisor.js';
import { createWorkerRecovery } from '../workers/recovery.js';
import { normalizeConfigurationContract, createWorkerConfigurationContract } from './configuration.js';
import { createConfiguredWebAuthorization } from './secrets.js';
import { createWorkerPlayerApplication } from '../application/workerPlayer.js';
import { prepareOperationResults } from '../application/playerResults.js';
import { createWorkerManagementApplication } from '../management/workerApplication.js';
import { createMcpStdioServer } from '../adapters/mcp/stdio.js';
import { startHttpServer } from '../adapters/http/server.js';
import { loadWebAssets } from '../adapters/http/webAssets.js';
import { managementWebSourceSha256 } from '../contracts/web-build.js';
import { createViewerResources } from '../viewer/resources.js';
import { createWorkerViewerSource } from '../viewer/workerSource.js';

/** @typedef {Readonly<{status:'closed'|'timeout'|'failed',reason:string,pendingResources:number,issues:number,bots:number,transportFailed:boolean}>} ServiceResult */
export class ServiceStartError extends Error {
  /** @param {string} code @param {ServiceResult} cleanup @param {unknown} cause */
  constructor(code, cleanup, cause) { super('CraftBody启动未完成。', { cause }); this.name = 'ServiceStartError'; this.code = code; this.cleanup = cleanup; }
}
/** 主进程装配；每个Bot由独立worker持有，MCP和Web使用各自的授权与请求账本。
 * @param {{configuration:any,environment:Readonly<Record<string,string|undefined>>,input:import('node:stream').Readable,output:import('node:stream').Writable,webDirectory?:string,signal?:AbortSignal,onLocalLogin?:(login:Readonly<{origin:string,token:string,expiresInMs:number}>)=>void,onIssue?:(issue:Readonly<{botName:string,code:string}>)=>unknown}} options */
export async function startCraftBodyService({ configuration, environment, input, output, webDirectory, signal, onLocalLogin, onIssue = () => {} }) {
  const config = normalizeConfigurationContract(configuration, configuration.storage.dataRoot);
  if (signal !== undefined && !(signal instanceof AbortSignal)) throw new TypeError('启动取消端口无效。');
  const clock = createMonotonicClock(), resources = createResourceScope({ clock }), owner = Object.freeze({});
  const supervisor = createWorkerSupervisor({ clock, environment, maxBots: config.workers.maxBots, startupTimeoutMs: config.workers.startupTimeoutMs,
    shutdownTimeoutMs: config.workers.shutdownTimeoutMs, onIssue });
  /** @type {Awaited<ReturnType<typeof supervisor.start>>[]} */ const bots = [];
  // 就绪后立即持有退出凭据。整组装配完成前，已退出的进程也可能已从监督器移除。
  /** @type {Set<typeof bots[number]['done']>} */const exits=new Set();
  /** @type {ReturnType<typeof createMcpStdioServer>|null} */ let mcp = null;
  /** @type {Awaited<ReturnType<typeof startHttpServer>>|null} */ let web = null;
  /** @type {Promise<import('../sessions/resourceScope.js').ScopeResult>|null} */ let ownedClose = null;
  /** @type {number|null} */ let closeDeadline = null;
  /** @type {(()=>Promise<unknown>)[]} */ const criticalStops = [];
  let latePending = 0, lateFailures = 0;
  let closing = false, startupFinished = false, finalized = false, serviceInitiatedTransportClose = false, closeReason = 'disposed';
  const recovery=createWorkerRecovery({
    live:()=>startupFinished&&!closing&&!signal?.aborted,
    autoConnect:name=>config.bots.some((/** @type {{name:string,autoConnect:boolean}} */ bot)=>bot.name===name&&bot.autoConnect),
    async start(previous){
      current();
      const fresh=await supervisor.start(createWorkerConfigurationContract(config,previous.name),{signal});
      exits.add(fresh.done);
      return fresh;
    },
    onIssue
  });
  /** @type {(result:ServiceResult)=>void} */ let complete = () => {};
  const done = new Promise(/** @param {(result:ServiceResult)=>void} resolve */ resolve => { complete = resolve; });
  function lockDeadline() {
    if (closeDeadline === null) {
      const value = clock.nowMonoMs() + config.workers.shutdownTimeoutMs;
      if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error('服务关闭期限无效。');
      closeDeadline = value;
    }
    return closeDeadline;
  }
  function current() { if (closing || signal?.aborted) throw new DOMException('启动已经取消。', 'AbortError'); }
  /** @param {()=>unknown|Promise<unknown>} release @param {object} identity */
  function own(release, identity) {
    /** @type {Promise<unknown>|null} */ let pending = null;
    function stop() {
      if (pending) return pending;
      /** @type {(value:unknown)=>void} */ let resolve = () => {};
      /** @type {(error:unknown)=>void} */ let reject = () => {};
      pending = new Promise((done, fail) => { resolve = done; reject = fail; });
      try { void Promise.resolve(release()).then(resolve, reject); } catch (error) { reject(error); }
      return pending;
    }
    criticalStops.unshift(stop);
    if (closing) {
      latePending++;
      void stop().then(() => { latePending--; }, () => { latePending--; lateFailures++; });
      throw new DOMException('启动已经取消。', 'AbortError');
    }
    resources.register(owner, stop, identity);
  }
  function stopRemaining() { for (const stop of criticalStops) void stop().catch(() => {}); }
  function closeOwned() {
    if (ownedClose) return ownedClose;
    closing = true;recovery.close();
    let deadline;
    try { deadline = lockDeadline(); } catch { deadline = 0; }
    ownedClose = resources.dispose({ deadlineMonoMs: deadline });
    // 外围适配器即使卡住，也在同一首期限内启动子进程关闭；正常逆序释放会提前取消此守卫。
    try {
      const cancel = clock.scheduleAt(Math.max(clock.nowMonoMs(), deadline - 100), stopRemaining);
      void ownedClose.then(result => {
        if (result.status !== 'settled' || result.pending.length || result.issues.length) stopRemaining();
        cancel();
      }, () => { stopRemaining(); cancel(); });
    } catch { stopRemaining(); }
    return ownedClose;
  }
  /** @param {Readonly<{reason:string,cleanup:string}>|null} transport */
  async function finish(transport) {
    if (finalized) return;
    finalized = true;
    let status = /** @type {ServiceResult['status']} */ ('failed'), pendingResources = 0, issues = 0;
    let transportFailed = false;
    try {
      const result = await closeOwned();
      pendingResources = result.pending.length + latePending; issues = result.issues.length + lateFailures;
      const resourcesClosed = result.status === 'settled' && !pendingResources && !issues;
      transportFailed = Boolean(transport && ((!serviceInitiatedTransportClose && transport.reason !== 'eof') || mcp?.inspect().outputFailed));
      status = result.status === 'timeout' || transport?.cleanup === 'timeout' ? 'timeout' :
        !resourcesClosed || transportFailed || transport && transport.cleanup !== 'settled' ? 'failed' : 'closed';
      if (closeDeadline !== null && clock.nowMonoMs() >= closeDeadline && status === 'closed') status = 'timeout';
      if (resourcesClosed && (!transport || transport.cleanup === 'settled')) clock.dispose();
    } catch { status = 'failed'; issues++; }
    signal?.removeEventListener('abort', abort);
    complete(Object.freeze({ status, reason: transport?.reason ?? closeReason, pendingResources, issues, bots: bots.length, transportFailed }));
  }
  /** @param {string} [reason] */
  function dispose(reason = 'disposed') {
    if (!closing) { closing = true; closeReason = reason; try { lockDeadline(); } catch {} }
    if (!startupFinished) return done;
    void closeOwned();
    if (mcp) {
      if (!mcp.inspect().closing) serviceInitiatedTransportClose = true;
      void mcp.dispose(reason);
    } else void finish(null);
    return done;
  }
  function abort() {
    if (!closing) { closing = true; closeReason = 'cancelled'; try { lockDeadline(); } catch {} }
    void closeOwned();
    if (startupFinished) void dispose('cancelled');
  }
  signal?.addEventListener('abort', abort, { once: true });
  let stage = 'configuration';
  try {
    current();
    stage = 'bots';
    own(async () => {
      recovery.close();
      const active=await supervisor.dispose(lockDeadline());
      await recovery.settled();
      if(active.some(result=>!result.exited||result.pendingRequests||result.pendingTimers))
        throw new Error('启动期间的 Bot 进程或请求未收敛。');
      const results=await Promise.all(exits);
      // 已复原的进程仍须有实际退出、请求清空及计时器释放三项事实。
      if (results.some(result => result.status !== 'closed'&&!recovery.recovered(result) || !result.exited || result.pendingRequests || result.pendingTimers)) throw new Error('Bot进程或资源未收敛。');
    }, supervisor);
    if(config.bots.length)prepareOperationResults();
    // 两个独立角色可以同时加载。只在整组启动后按配置顺序发布，首个失败由已登记的监督器收回同组进程。
    for(let first=0;first<config.bots.length;first+=2){
      current();
      const batch=[];
      for(const entry of config.bots.slice(first,first+2))
        batch.push(createWorkerConfigurationContract(config,entry.name));
      const ready=await Promise.all(batch.map(async projection=>{
        const bot=await supervisor.start(projection,{signal});
        exits.add(bot.done);
        return bot;
      }));
      bots.push(...ready);
      current();
    }
    const routes=bots.map(recovery.route);
    stage = 'authorization';
    const authorization = await createConfiguredWebAuthorization({ configuration: config, environment, clock });
    if (authorization) own(async () => { const result = await authorization.dispose(); if (result.status !== 'closed' || result.activeSessions) throw new Error('认证资源未收敛。'); }, authorization);
    current();
    if (config.web.enabled) {
      stage = 'webAssets';
      if (!authorization || !webDirectory || config.web.auth.mode === 'localToken' && typeof onLocalLogin !== 'function') throw new Error('Web需要受信构建目录和适用的登录交付端口。');
      const assets = await loadWebAssets(webDirectory, managementWebSourceSha256); current();
      const management = createWorkerManagementApplication({ workers: routes, authorization, configuration: config, cleanupTimeoutMs: config.workers.shutdownTimeoutMs });
      own(async () => { if ((await management.dispose()).status !== 'closed') throw new Error('管理授权未收敛。'); }, management);
      const viewerSources = new Map();
      if (config.viewer.enabled) {
        if (!config.viewer.resourceRoot) throw new Error('启用观看需要提供导入后的素材目录。');
        for (const worker of routes) {
          const resources = await createViewerResources({ directory: config.viewer.resourceRoot, botName: worker.name });
          current();
          const source = createWorkerViewerSource({ worker, resources });
          viewerSources.set(worker.name, source);
          own(async () => { if ((await source.dispose()).status !== 'closed') throw new Error('观看订阅未完整关闭。'); }, source);
        }
      }
      stage = 'web';
      web = await startHttpServer({ web: config.web, authorization, management, clock, assets: assets.assets,
        viewerSource: botName => viewerSources.get(botName) ?? null,
        requestTimeoutMs: Math.min(120000, config.scheduler.defaultTimeoutMs), closeTimeoutMs: config.workers.shutdownTimeoutMs,
        createPlayer: names => createWorkerPlayerApplication({ workers: routes, allowedBotNames: names, defaultBotName: null, maxTimeoutMs: Math.min(120000, config.scheduler.defaultTimeoutMs), cleanupTimeoutMs: config.workers.shutdownTimeoutMs }) });
      const server = web; own(async () => { const result = await server.dispose(); if (result.status !== 'closed' || result.connections || result.pendingRequests) throw new Error('Web资源未收敛。'); }, server);
      current();
      if (config.web.auth.mode === 'localToken') {
        const token = authorization.issueLocalToken();
        const returned = /** @type {unknown} */ (onLocalLogin?.(Object.freeze({ origin: server.origin, ...token })));
        if (returned && (typeof returned === 'object' || typeof returned === 'function') && typeof /** @type {any} */ (returned).then === 'function') {
          void Promise.resolve(returned).catch(() => {}); throw new TypeError('本机登录交付必须同步完成。');
        }
      }
    }
    current(); stage = 'mcp';
    const application = createWorkerPlayerApplication({ workers: routes, allowedBotNames: config.mcp.allowedBotNames, defaultBotName: config.mcp.defaultBotName,
      maxTimeoutMs: Math.min(120000, config.scheduler.defaultTimeoutMs), cleanupTimeoutMs: config.workers.shutdownTimeoutMs });
    own(async () => { if ((await application.dispose()).status !== 'closed') throw new Error('MCP玩家授权未收敛。'); }, application);
    if (input.readableEnded || input.destroyed || output.destroyed || !output.writable) throw new Error('stdio端口已经关闭。');
    mcp = createMcpStdioServer({ application, input, output, clock, cleanupTimeoutMs: config.workers.shutdownTimeoutMs,
      onClose: async () => { const result = await closeOwned(); if (result.status !== 'settled' || result.issues.length || result.pending.length) throw new Error('运行资源未完整释放。'); } });
    void mcp.done.then(result => finish(result), () => finish({ reason: 'transportFailed', cleanup: 'failed' }));
    current();
    startupFinished = true;
    stage = 'autoConnect';
    for (let index = 0; index < bots.length; index++) if (config.bots[index].autoConnect) {
      current();
      const result = await bots[index].invoke('bot.connect', {});
      if (result.status !== 'accepted') throw new Error('自动连接请求未被接受。');
    }
    current();
    if(config.workers.restartOnCrash){
      if(bots.some(worker=>worker.inspect().stopping||worker.inspect().exited))throw new Error('角色进程在服务启动期间退出。');
      for(const worker of bots)recovery.watch(worker);
    }
    return Object.freeze({ done, dispose, application, get bots(){return Object.freeze(bots.map(recovery.current));}, webOrigin: web?.origin ?? null,
      inspect: () => Object.freeze({ closing, botCount: bots.length, mcp: mcp?.inspect() ?? null, web: web?.inspect() ?? null, workers: supervisor.inspect() }) });
  } catch (error) {
    startupFinished = true;
    const result = await dispose('startupFailed');
    throw new ServiceStartError(stage, result, error);
  }
}
