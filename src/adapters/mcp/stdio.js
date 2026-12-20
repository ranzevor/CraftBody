import { randomUUID, createHash } from 'node:crypto';
import { snapshotBoundedJson } from '../../contracts/bounded-json.js';
import { createMcpEventResources,eventTemplate } from './eventResources.js';
import { createToolCatalogPages } from '../../contracts/tool-catalog-pages.js';
import { playerCatalog } from '../../contracts/player-catalog.js';
import { PlayerToolError } from '../../application/playerTools.js';
import { prepareStdioOperationResults, validatePlayerResult, readAcceptedOperation } from '../../application/playerResults.js';
import { isStateRead, playerFailure } from '../../contracts/player-results.js';

export const mcpProtocolVersion = '2025-06-18';
const readOnlyTools = new Set(playerCatalog.tools.filter(tool => tool.intents.every(intent => intent.execution === 'directRead')).map(tool => tool.name));
/** @typedef {string|number} RequestId */
/** @typedef {Readonly<Record<string,unknown>>} JsonObject */
/** @typedef {{id:RequestId,method:string,tool?:string,dispatched:boolean,fingerprint:string,requestKey:string,controller:AbortController,status:'pending'|'completed'|'cancelled',retained:boolean,response:Buffer|null,acceptance:import('../../contracts/player-application.js').PlayerOperation|null,cancelTimer:()=>void}} Request */
/** @param {unknown} value @returns {value is Record<string,any>} */
function object(value) { return value !== null && typeof value === 'object' && !Array.isArray(value); }
/** @param {unknown} value @returns {value is RequestId} */
function validId(value) { return typeof value === 'string' && value.length > 0 && value.length <= 200 && Buffer.byteLength(JSON.stringify(value), 'utf8') <= 512 || typeof value === 'number' && Number.isSafeInteger(value); }
/** @param {RequestId} id */
function idKey(id) { return typeof id + ':' + JSON.stringify(id); }
/** @param {any} value @returns {any} */
function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  return object(value) ? Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])])) : value;
}
/** @param {RequestId|null} id @param {number} code @param {string} message */
function rpcError(id, code, message) { return { jsonrpc: '2.0', id, error: { code, message } }; }

/** 固定版本的MCP stdio入口，stdout仅输出逐行JSON-RPC。输入、并发、请求保留与输出队列均有上限。
 * @param {{application:import('../../contracts/player-application.js').PlayerApplicationPort,input:import('node:stream').Readable,output:import('node:stream').Writable,clock:import('../../contracts/kernel.js').ClockPort,maxMessageBytes?:number,maxInFlight?:number,maxRetained?:number,maxBufferedBytes?:number,maxRetainedBytes?:number,requestTimeoutMs?:number,cleanupTimeoutMs?:number,onClose?:(reason:string)=>unknown|Promise<unknown>}} options */
export function createMcpStdioServer({
  application, input, output, clock, maxMessageBytes = 262144, maxInFlight = 32, maxRetained = 4096,
  maxBufferedBytes = 1048576, maxRetainedBytes = 8388608, requestTimeoutMs = 120000, cleanupTimeoutMs = 5000, onClose = () => {}
}) {
  if (![maxMessageBytes, maxInFlight, maxRetained, maxBufferedBytes, maxRetainedBytes, requestTimeoutMs, cleanupTimeoutMs].every(value => Number.isSafeInteger(value) && value > 0) ||
      maxMessageBytes < 1024 || maxMessageBytes > 1048576 || maxInFlight > 256 || maxRetained > 16384 || maxRetained < maxInFlight || maxBufferedBytes < maxMessageBytes || maxBufferedBytes > 8388608 || maxRetainedBytes < maxRetained * 1200 + maxMessageBytes || maxRetainedBytes > 33554432) throw new RangeError('MCP传输限额无效。');
  // 最长合法ID的JSON编码为512字节，另为协议外壳和换行留出空间。
  const maxBytes=Math.min(65536,maxMessageBytes-640);
  const catalog=createToolCatalogPages(application.listTools({maxBytes}),{maxBytes});
  let operationResultsReady=prepareStdioOperationResults({whenReady:true});
  /** @type {Map<string,Request>} */ const requests = new Map();
  /** 资源读取与订阅管理只保留活动请求，共用并发、报文及背压限额。
   * @type {Map<string,Request>} */ const recoveryRequests = new Map();
  // 保留握手和首批并发查询，后续轮询复用活动表。副作用请求仍保留到本连接关闭。
  const readWindow=Math.min(maxRetained-1,1+maxInFlight);
  /** @type {Map<Request,symbol|null>} */const activeWorkers=new Map();
  /** @type {Buffer[]} */ let fragments = [];
  let fragmentBytes = 0, activeCount = 0, pendingRetained = 0, phase = 'new', closing = false, closed = false;
  /** @type {Buffer[]} */ const outgoing = [];
  /** @type {object|null} */ let writeToken = null;
  let bufferedBytes = 0, retainedBytes = 0, writing = false, outputFailed = false, cleanupFinished = false;
  let reason = 'disposed', cleanup = 'settled', cleanupFailed = false, lastNow = -Infinity;
  /** @type {number|null} */ let closeDeadline = null;
  /** @type {()=>void} */ let cancelCloseTimer = () => {};
  /** @type {(result:Readonly<{reason:string,cleanup:string}>)=>void} */ let complete = () => {};
  const done = new Promise(/** @param {(result:Readonly<{reason:string,cleanup:string}>)=>void} resolve */ resolve => { complete = resolve; });

  function now() {
    const value = clock.nowMonoMs();
    if (!Number.isFinite(value) || value < 0 || value < lastNow) throw new Error('MCP时钟无效。');
    lastNow = value;
    return value;
  }
  function failCleanup() { cleanupFailed = true; cleanup = 'failed'; }
  // 每个订阅最多等待交付一条事件，逐角色轮转。响应队列有积压时由原事件流负责有界缓存。
  /** @type {Set<()=>void>} */const waitingEvents=new Set();
  function flushEvent(){
    if(!writing&&!closing&&!outputFailed&&!outgoing.length)waitingEvents.values().next().value?.();
  }
  const events=createMcpEventResources({application,failCleanup,
    notify(signal,uri,event){
      return new Promise(resolve=>{
        function remove(){waitingEvents.delete(deliver);signal.removeEventListener('abort',cancelled);}
        function cancelled(){remove();resolve(false);}
        function deliver(){
          remove();
          if(signal.aborted||closing||outputFailed){resolve(false);return;}
          try{
            const message=encode({jsonrpc:'2.0',method:'notifications/resources/updated',params:{uri,
              _meta:event?{craftbodyEvent:event}:{craftbodyEvents:{status:'recovery'}}}});
            sendBytes(message);
            resolve(!closing&&!outputFailed);
          }catch{
            resolve(false);
            queueMicrotask(flushEvent);
          }
        }
        if(signal.aborted||closing||outputFailed){resolve(false);return;}
        signal.addEventListener('abort',cancelled,{once:true});
        waitingEvents.add(deliver);flushEvent();
      });
    }
  });
  /** @param {Request} entry */
  function releaseRequestTimer(entry) {
    const release = entry.cancelTimer; entry.cancelTimer = () => {};
    try { release(); return true; } catch { failCleanup(); return false; }
  }
  function finishClose() {
    if (!closing || closed || !cleanupFinished || writing || outgoing.length) return;
    closed = true;
    const releaseTimer = cancelCloseTimer; cancelCloseTimer = () => {};
    try { releaseTimer(); } catch { failCleanup(); }
    try { if (cleanup === 'settled' && closeDeadline !== null && now() >= closeDeadline) cleanup = 'timeout'; }
    catch { failCleanup(); }
    if (!outputFailed) { output.off('error', outputError); output.off('close', outputClosed); }
    complete(Object.freeze({ reason, cleanup }));
  }
  function pump() {
    if (writing || outputFailed || outgoing.length === 0) { finishClose(); return; }
    const bytes = /** @type {Buffer} */ (outgoing.shift());
    writing = true;
    const token = {}; writeToken = token;
    try {
      output.write(bytes, error => {
        if (writeToken !== token) return;
        writeToken = null;
        writing = false; bufferedBytes -= bytes.length;
        if (error) { outputError(); return; }
        pump();
        if(waitingEvents.size)queueMicrotask(flushEvent);
      });
    } catch { if (writeToken !== token) return; writeToken = null; writing = false; bufferedBytes -= bytes.length; outputError(); }
  }
  /** @param {unknown} value */
  function encode(value) {
    const bytes = Buffer.from(JSON.stringify(snapshotBoundedJson(value)) + '\n', 'utf8');
    if (bytes.length > maxMessageBytes) throw new RangeError('MCP响应过长。');
    return bytes;
  }
  /** @param {Buffer} bytes */
  function sendBytes(bytes) {
    if (closing || outputFailed) return;
    if (bufferedBytes + bytes.length > maxBufferedBytes) { void dispose('outputCapacity'); return; }
    bufferedBytes += bytes.length; outgoing.push(bytes); pump();
  }
  /** @param {unknown} value */
  function send(value) {
    try { sendBytes(encode(value)); } catch { void dispose('invalidResponse'); }
  }
  /** 接受快照一经记录不随操作释放或应用清理而消失。
   * @param {Request} entry */
  function acceptance(entry) {
    if (!entry.dispatched || !entry.retained || !owned(entry) || isStateRead(entry.tool??'')) return null;
    if (entry.acceptance) return entry.acceptance;
    if (closing) return null;
    const operation = readAcceptedOperation(application, entry.requestKey);
    if (entry.acceptance) return entry.acceptance;
    if (closing || !owned(entry)) return null;
    if (operation) entry.acceptance = operation;
    return operation;
  }
  /** @param {Request} entry */
  function owned(entry) { return (entry.retained ? requests : recoveryRequests).get(idKey(entry.id)) === entry; }
  /** @param {Request} entry */
  function releaseRecovery(entry) {
    if (!entry.retained && recoveryRequests.get(idKey(entry.id)) === entry) recoveryRequests.delete(idKey(entry.id));
  }
  /** @param {Request} entry */
  function endActive(entry){
    activeCount--;activeWorkers.delete(entry);
    if(entry.retained)pendingRetained--;
  }
  /** @param {Request} entry */
  function cancel(entry) {
    if (entry.status !== 'pending' || entry.method === 'initialize') return;
    acceptance(entry);
    if (entry.status !== 'pending' || !owned(entry)) return;
    entry.status = 'cancelled'; endActive(entry); releaseRecovery(entry);
    releaseRequestTimer(entry);
    try { entry.controller.abort('cancelled'); } catch {}
    if (entry.retained && entry.dispatched) try { application.cancelRequest(entry.requestKey); } catch {}
  }
  /** pending永久请求也各自保留最小错误空间，不能被先完成的大响应占用。
   * @param {Request} entry @param {Buffer} bytes */
  function retentionFits(entry, bytes) {
    return !entry.retained || pendingRetained > 0 &&
      retainedBytes + bytes.length + (maxRetained - requests.size + pendingRetained - 1) * 1200 <= maxRetainedBytes;
  }
  /** @param {Request} entry @param {JsonObject} response @param {boolean} [allowExpired] */
  function respond(entry, response, allowExpired = false) {
    if (entry.status !== 'pending') return;
    let bytes;
    try {
      try { bytes = encode(response); }
      catch { bytes = encode(rpcError(entry.id, -32603, 'Response capacity reached')); }
      if (!retentionFits(entry, bytes)) bytes = encode(rpcError(entry.id, -32000, 'Response retention capacity reached'));
    } catch { void dispose('invalidResponse'); return; }
    if (!releaseRequestTimer(entry)) { void dispose('timerFailure'); return; }
    if (!allowExpired && !eligible(entry)) return;
    if (entry.status !== 'pending' || closing || !owned(entry)) return;
    if (!retentionFits(entry, bytes)) {
      try { bytes = encode(rpcError(entry.id, -32000, 'Response retention capacity reached')); }
      catch { void dispose('invalidResponse'); return; }
      if (!retentionFits(entry, bytes)) { void dispose('retentionCapacityFailure'); return; }
    }
    entry.status = 'completed'; endActive(entry);
    if (entry.retained) { entry.response = bytes; retainedBytes += bytes.length; }
    else releaseRecovery(entry);
    sendBytes(bytes);
  }
  /** @param {Request} entry @param {unknown} result */
  function result(entry, result) { respond(entry, { jsonrpc: '2.0', id: entry.id, result }); }

  /** @param {Record<string,any>} message */
  function notification(message) {
    if (message.method === 'notifications/initialized') {
      if (phase === 'awaitingInitialized') phase = 'ready';
      return;
    }
    if (message.method !== 'notifications/cancelled' || !object(message.params) || !validId(message.params.requestId) || message.params.reason !== undefined && typeof message.params.reason !== 'string') return;
    const entry = requests.get(idKey(message.params.requestId)) ?? recoveryRequests.get(idKey(message.params.requestId));
    if (entry) cancel(entry);
  }
  /** @param {Request} entry @param {unknown} params */
  async function dispatch(entry, params) {
    if (entry.method === 'ping') {
      if (params !== undefined && (!object(params) || Object.keys(params).some(key => key !== '_meta'))) { respond(entry, rpcError(entry.id, -32602, 'Invalid ping parameters')); return; }
      result(entry, {}); return;
    }
    if (entry.method === 'initialize') {
      if (phase !== 'new') { respond(entry, rpcError(entry.id, -32600, 'Already initialized')); return; }
      if (!object(params) || typeof params.protocolVersion !== 'string' || !object(params.capabilities) || !object(params.clientInfo) ||
          typeof params.clientInfo.name !== 'string' || typeof params.clientInfo.version !== 'string' ||
          params.clientInfo.name.length > 200 || params.clientInfo.version.length > 200) {
        respond(entry, rpcError(entry.id, -32602, 'Invalid initialize parameters')); return;
      }
      phase = 'awaitingInitialized';
      result(entry, { protocolVersion: mcpProtocolVersion, capabilities: events.negotiate(params.capabilities), serverInfo: { name: 'CraftBody', version: '0.1.0' } });
      return;
    }
    if (phase !== 'ready') { respond(entry, rpcError(entry.id, -32002, 'Server not initialized')); return; }
    if (entry.method === 'tools/list') {
      if (params !== undefined && (!object(params) || Object.keys(params).some(key => !['cursor', '_meta'].includes(key)))) { respond(entry, rpcError(entry.id, -32602, 'Invalid catalog parameters')); return; }
      try { result(entry, catalog.read(params === undefined ? undefined : /** @type {Record<string,unknown>} */ (params).cursor)); }
      catch (error) { respond(entry, rpcError(entry.id, error instanceof TypeError ? -32602 : -32603, error instanceof TypeError ? 'Invalid catalog cursor' : 'Tool metadata exceeds message capacity')); }
      return;
    }
    if (entry.method === 'resources/list' || entry.method === 'resources/templates/list') {
      if (params !== undefined && (!object(params) || Object.keys(params).some(key => !['cursor', '_meta'].includes(key)) || params.cursor !== undefined)) {
        respond(entry, rpcError(entry.id, -32602, 'Invalid resource cursor')); return;
      }
      // 接受记录是参数化资源；通过真实模板和read解析，不列出未创建的具体URI。
      result(entry, entry.method === 'resources/list' ? { resources: [] } : { resourceTemplates: [{
        uriTemplate: 'craftbody://request/{requestId}', name: 'player-request-acceptance', title: '请求接受记录',
        description: '当前连接的请求交付状态和已知接受句柄。', mimeType: 'application/json'
      },...(events.enabled?[eventTemplate]:[])] }); return;
    }
    if(events.handles(entry.method,params)){
      await events.dispatch(entry.method,params,{requestKey:entry.requestKey,signal:entry.controller.signal,
        deadlineNanos:nativeDeadlines.get(entry)},(value,code)=>{
          if(!eligible(entry))return false;
          if(code!==undefined)respond(entry,rpcError(entry.id,code,code===-32602?'Invalid event resource parameters':
            code===-32000?'Subscription already active':code===-32002?'Resource not found':
            code===-32003?'Event snapshot required':'Event resource unavailable'));
          else result(entry,value);
          return entry.status==='completed'&&!entry.controller.signal.aborted&&!closing;
        },()=>eligible(entry));
      return;
    }
    if (entry.method === 'resources/read') {
      if (!object(params) || Object.keys(params).some(key => !['uri', '_meta'].includes(key)) ||
          typeof params.uri !== 'string' || params.uri.length > 2048 || !params.uri.startsWith('craftbody://request/')) {
        respond(entry, rpcError(entry.id, -32602, 'Invalid request resource URI')); return;
      }
      let requestedId;
      const encoded = params.uri.slice('craftbody://request/'.length);
      try {
        requestedId = JSON.parse(decodeURIComponent(encoded));
        if (!validId(requestedId) || encodeURIComponent(JSON.stringify(requestedId)) !== encoded) throw new TypeError();
      } catch { respond(entry, rpcError(entry.id, -32602, 'Invalid request resource URI')); return; }
      const original = requests.get(idKey(requestedId));
      if (!original) { respond(entry, rpcError(entry.id, -32002, 'Resource not found')); return; }
      const operation = acceptance(original);
      const value = { requestId: original.id, delivery: original.status,
        acceptance: operation ? { status: 'recorded', operation } : { status: 'not_recorded' } };
      result(entry, { contents: [{ uri: params.uri, mimeType: 'application/json', text: JSON.stringify(value) }] }); return;
    }
    if (entry.method !== 'tools/call') { respond(entry, rpcError(entry.id, -32601, 'Method not found')); return; }
    if (!object(params) || typeof params.name !== 'string' || !playerCatalog.tools.some(tool => tool.name === params.name) ||
        params.arguments !== undefined && !object(params.arguments) || Object.keys(params).some(key => !['name', 'arguments', '_meta'].includes(key))) {
      respond(entry, rpcError(entry.id, -32602, 'Invalid tool parameters')); return;
    }
    try {
      // 没有预启动角色的独立应用也必须在执行第一项动作前完成预热，并重新核对原期限。
      if(!operationResultsReady&&!readOnlyTools.has(params.name)){
        operationResultsReady=prepareStdioOperationResults();
        if(!eligible(entry))return;
      }
      entry.dispatched=true;
      const value = await application.call(params.name, params.arguments ?? {}, { requestKey: entry.requestKey, signal: entry.controller.signal, deadlineNanos: nativeDeadlines.get(entry) });
      acceptance(entry);
      if (!eligible(entry)) return;
      let structuredContent;
      try { structuredContent = validatePlayerResult(params.name, value); }
      catch { throw new PlayerToolError('invalidResult', '本次结果读取失败，请先查询对应角色或操作。', true); }
      result(entry, { content: [{ type: 'text', text: JSON.stringify(structuredContent) }], structuredContent,
        isError: structuredContent.kind === 'rejected' || Object.hasOwn(structuredContent, 'error') });
    } catch (error) {
      if (!eligible(entry)) return;
      if (error instanceof PlayerToolError && ['unknownTool', 'unknownIntent', 'invalidParameters', 'invalidRequest'].includes(error.code)) {
        respond(entry, rpcError(entry.id, -32602, error.message)); return;
      }
      const code = error instanceof PlayerToolError ? error.code : 'actionUnavailable';
      const message = error instanceof PlayerToolError ? error.message : '玩家调用未完成。';
      const structuredContent = playerFailure(code, message, !(error instanceof PlayerToolError) || error.uncertain, acceptance(entry),entry.tool);
      result(entry, { content: [{ type: 'text', text: JSON.stringify(structuredContent) }], structuredContent, isError: true });
    }
  }
  /** @type {WeakMap<Request,number>} */ const startDeadlines = new WeakMap();
  /** @type {WeakMap<Request,bigint>} */ const nativeDeadlines = new WeakMap();
  /** @param {Request} entry */
  function eligible(entry) {
    if (entry.status !== 'pending' || closing) return false;
    let finished;
    try { finished = now(); } catch { void dispose('clockFailure'); return false; }
    if (finished >= /** @type {number} */ (startDeadlines.get(entry))) { timeout(entry); return false; }
    return true;
  }
  /** @param {Request} entry */
  function timeout(entry) {
    if (entry.status !== 'pending') return;
    try { entry.controller.abort('requestTimeout'); } catch {}
    if (entry.retained && entry.dispatched) try { application.cancelRequest(entry.requestKey); } catch {}
    const structuredContent = playerFailure('requestTimeout', isStateRead(entry.tool??'')?
      '观察超过期限，请重新查询。':'玩家调用超过期限，请查询原操作。', true, acceptance(entry),entry.tool);
    const response = entry.method === 'tools/call' ? { jsonrpc: '2.0', id: entry.id, result: {
      content: [{ type: 'text', text: JSON.stringify(structuredContent) }], structuredContent, isError: true
    } } : rpcError(entry.id, -32001, 'Request timed out');
    respond(entry, response, true);
    if (entry.method === 'initialize') void dispose('initializationTimeout');
  }
  /** 仅当每一项在途角色调用都还在等该角色时预留名额。同批送达的列表可能仍在等多方。
   * @param {symbol} worker */
  function allWaitingFor(worker){
    let found=false;
    for(const [request,group] of activeWorkers){
      if(group){
        if(group!==worker)return false;
        found=true;
      }else{
        const waiting=application.listingWorkers?.(request.requestKey);
        if(!waiting?.length)continue;
        if(!waiting.includes(worker))return false;
        found=true;
      }
    }
    return found;
  }
  /** @param {Buffer} bytes */
  function frame(bytes) {
    if (closing) return;
    let message;
    try {
      const line = bytes.at(-1) === 13 ? bytes.subarray(0, -1) : bytes;
      message = snapshotBoundedJson(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(line)));
    } catch { send(rpcError(null, -32700, 'Parse error')); return; }
    if (!object(message) || message.jsonrpc !== '2.0') { send(rpcError(null, -32600, 'Invalid Request')); return; }
    if (typeof message.method !== 'string') {
      if (!Object.hasOwn(message, 'result') && !Object.hasOwn(message, 'error')) send(rpcError(null, -32600, 'Invalid Request'));
      return;
    }
    if (!Object.hasOwn(message, 'id')) { notification(message); return; }
    if (!validId(message.id)) { send(rpcError(null, -32600, 'Invalid Request')); return; }
    const key = idKey(message.id);
    const fingerprint = createHash('sha256').update(JSON.stringify(canonical({ method: message.method, params: Object.hasOwn(message, 'params') ? { provided: true, value: message.params } : { provided: false } }))).digest('hex');
    const previous = requests.get(key) ?? recoveryRequests.get(key);
    if (previous) {
      if (previous.fingerprint !== fingerprint) send(rpcError(message.id, -32600, 'Request id conflict'));
      else if (previous.response) sendBytes(previous.response);
      return;
    }
    const params=object(message.params)?message.params:null;
    const tool=message.method==='tools/call'&&params&&typeof params.name==='string'&&
      playerCatalog.tools.some(t=>t.name===params.name)?params.name:undefined;
    const args=object(params?.arguments)?params.arguments:null;
    // 确认终态会释放角色队列里的原记录。即使首次读取仍在运行，同 ID 也只能回放首次确认结果。
    const query=tool==='inspect_operations'&&(args?.intent==='list'||args?.intent==='status'&&
      (args.acknowledgeTerminal===undefined||args.acknowledgeTerminal===false));
    const reading=['ping','tools/list'].includes(message.method)||query||tool!==undefined&&isStateRead(tool);
    const reserve=retainedBytes+(maxRetained-requests.size+pendingRetained)*1200;
    const recovery = ['resources/read', 'resources/list', 'resources/templates/list'].includes(message.method) ||
      events.handles(message.method,message.params) ||
      reading&&(requests.size>=readWindow||reserve+maxMessageBytes>maxRetainedBytes);
    if ((!recovery && requests.size >= maxRetained) || activeCount >= maxInFlight) { send(rpcError(message.id, -32000, 'Request capacity reached')); return; }
    const eventRole=events.requestRole(message.method,message.params);
    const aggregate=tool==='get_game_context'&&args?.intent==='roles'&&args.roleRef===undefined;
    const scoped=!!tool||eventRole!==null;
    const worker=scoped&&!aggregate?application.workerGroup?.(eventRole??args?.roleRef)??null:null;
    // 已有一个角色占用所有在途玩家请求时，最后一个并发名额留给其他实际授权角色。
    // 只按应用签发的分组判定，不能靠改写角色字符串、切到默认路由或发起全体查询绕过。
    if(application.workerGroup&&maxInFlight>1&&activeCount===maxInFlight-1&&scoped&&
       (!worker||allWaitingFor(worker))){
      send(rpcError(message.id,-32000,'Request capacity reached'));return;
    }
    /** @type {Request} */ const entry = { id: message.id, method: message.method, tool, dispatched:false, fingerprint, requestKey: randomUUID(), controller: new AbortController(), status: 'pending', retained: !recovery, response: null, acceptance: null, cancelTimer: () => {} };
    (recovery ? recoveryRequests : requests).set(key, entry); activeCount++; if (entry.retained) pendingRetained++;
    if(worker||aggregate&&application.listingWorkers)activeWorkers.set(entry,worker);
    try {
      const nativeStarted = clock.nowNativeNanos?.(), deadline = now() + requestTimeoutMs;
      if (nativeStarted !== undefined && (typeof nativeStarted !== 'bigint' || nativeStarted < 0n)) throw new TypeError('原生时钟身份无效。');
      if (!Number.isFinite(deadline)) throw new Error('MCP期限无效。');
      if (entry.status !== 'pending' || closing || !owned(entry)) return;
      startDeadlines.set(entry, deadline);
      if (nativeStarted !== undefined) nativeDeadlines.set(entry, nativeStarted + BigInt(requestTimeoutMs * 1000000));
      const cancelTimer = clock.scheduleAt(deadline, () => {
        if (entry.status !== 'pending') return;
        try { if (now() < deadline) { void dispose('timerFailure'); return; } timeout(entry); }
        catch { void dispose('clockFailure'); }
      });
      if (typeof cancelTimer !== 'function') throw new TypeError('MCP期限需要可取消的计时器。');
      entry.cancelTimer = cancelTimer;
      if (entry.status !== 'pending' || closing || !owned(entry)) {
        if (!releaseRequestTimer(entry)) void dispose('timerFailure');
        return;
      }
      if (!eligible(entry)) return;
      void dispatch(entry, message.params).catch(() => { if (entry.status === 'pending') respond(entry, rpcError(entry.id, -32603, 'Internal error')); });
    } catch { failCleanup(); void dispose('clockFailure'); }
  }
  /** @param {unknown} chunk */
  function data(chunk) {
    if (closing) return;
    if (!Buffer.isBuffer(chunk)) { void dispose('invalidInputEncoding'); return; }
    let offset = 0;
    while (offset < chunk.length && !closing) {
      const newline = chunk.indexOf(10, offset), end = newline < 0 ? chunk.length : newline;
      const length = end - offset;
      if (fragmentBytes + length > maxMessageBytes) { void dispose('inputCapacity'); return; }
      if (length) { fragments.push(Buffer.from(chunk.subarray(offset, end))); fragmentBytes += length; }
      if (newline < 0) return;
      const bytes = fragments.length === 1 ? fragments[0] : Buffer.concat(fragments, fragmentBytes);
      fragments = []; fragmentBytes = 0;
      frame(bytes); offset = newline + 1;
    }
  }
  function inputEnd() {
    if (fragmentBytes) send(rpcError(null, -32700, 'Incomplete JSON-RPC line'));
    void dispose('eof');
  }
  function inputError() { void dispose('inputError'); }
  function outputClosed() { outputError(); output.off('error', outputError); }
  function outputError() {
    outputFailed = true; writeToken = null; outgoing.length = 0; bufferedBytes = 0; writing = false;
    void dispose('outputError'); finishClose();
  }
  /** @param {string} [why] */
  function dispose(why = 'disposed') {
    if (closing) return done;
    closing = true; reason = why;
    input.off('data', data); input.off('end', inputEnd); input.off('error', inputError); input.pause();
    fragments = []; fragmentBytes = 0;
    for (const entry of [...requests.values(), ...recoveryRequests.values()]) {
      if (entry.method === 'initialize' && entry.status === 'pending') { entry.status = 'cancelled'; endActive(entry); releaseRequestTimer(entry); }
      else cancel(entry);
    }
    try {
      const started = now(), deadline = started + cleanupTimeoutMs;
      if (!Number.isFinite(deadline) || deadline <= started) throw new Error('关闭期限无效。');
      closeDeadline = deadline;
      cancelCloseTimer = clock.scheduleAt(deadline, () => {
        if (!cleanupFailed) cleanup = 'timeout'; cleanupFinished = true;
        // 接收方不再读取时，关闭也必须收敛；不能把未写出的响应视为已交付。
        if (writing || outgoing.length) { outputFailed = true; writeToken = null; writing = false; outgoing.length = 0; bufferedBytes = 0; }
        finishClose();
      });
    } catch { failCleanup(); cleanupFinished = true; outputFailed = true; writeToken = null; writing = false; outgoing.length = 0; bufferedBytes = 0; }
    const eventClose=events.dispose();
    void Promise.allSettled([eventClose,Promise.resolve().then(()=>onClose(reason))]).then(results=>{
      if(results.some(result=>result.status==='rejected'))failCleanup();
      cleanupFinished=true;finishClose();
    });
    pump(); finishClose(); return done;
  }
  input.on('data', data); input.once('end', inputEnd); input.once('error', inputError); output.on('error', outputError); output.once('close', outputClosed);
  return Object.freeze({ done, dispose, inspect: () => Object.freeze({ phase, active: activeCount, retained: requests.size, recovering: recoveryRequests.size, pendingRetained, retainedBytes, bufferedBytes, outputFailed, closing, closed }) });
}
