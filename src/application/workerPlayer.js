import { fishingRequest, matchesFishing, matchesRod } from '../contracts/fishing.js';
import { createDirectRequests } from './directRequests.js';
import { defaultDismountTimeoutMs } from '../contracts/dismount.js';
import { defaultWakeTimeoutMs } from '../contracts/wake.js';
import { defaultChatTimeoutMs, matchesChat } from '../contracts/chat.js';
import { createWorkerPlayerEvents } from './workerEvents.js';
import { findPlayerIntent, playerCatalog } from '../contracts/player-catalog.js';
import { requestAdmission } from '../contracts/request-admission.js';
import { randomUUID, createHash } from 'node:crypto';
import { matchesTreatment, treatmentRequest } from '../contracts/treatment.js';
import { matchesMerchant, offerRequest, tradeGoal } from '../contracts/merchant.js';
import { isRangedIntent, matchesRanged, rangedRequest, inheritCharge } from '../contracts/ranged.js';
import { matchesMelee, meleeRequest } from '../contracts/combat.js';
import { entityRequest, matchesEntity, entitySpecies } from '../contracts/entity-care.js';
import { matchesSustain } from '../contracts/sustain.js';
import { createPlayerApplication, getPlayerToolSpecs, validatePlayerParameters, sustainRequest, PlayerToolError } from './playerTools.js';
import { matchesPlacementRequest } from '../contracts/build-preview.js';
import { matchesWalkingPreview } from '../contracts/walking.js';
import { matchesLightingRequest } from '../contracts/lighting-preview.js';
import { matchesDocument } from '../contracts/player-content.js';
import { matchesRegionRequest } from '../contracts/region.js';
import { matchesResolutionRequest } from '../contracts/target-resolution.js';
import { validatePlayerResult } from './playerResults.js';
import { copyAcceptedOperation } from '../contracts/player-results.js';
import { currentWorker,WorkerChannelError } from '../contracts/worker-channel.js';

/** @typedef {import('../contracts/worker-channel.js').WorkerRoute} Route */
/** @typedef {import('../contracts/worker-channel.js').WorkerBotClient} Worker */
/** @typedef {import('../contracts/kernel.js').SessionSnapshot} Session */

/** 主进程只路由已授权角色；游戏状态、原语、队列与操作归属仍由对应worker的玩家application持有。
 * @param {{workers:readonly import('../contracts/worker-channel.js').WorkerRoute[],allowedBotNames:readonly string[],defaultBotName:string|null,maxTimeoutMs?:number,cleanupTimeoutMs?:number}} options */
export function createWorkerPlayerApplication({ workers, allowedBotNames, defaultBotName, maxTimeoutMs = 120000, cleanupTimeoutMs = 5000 }) {
  const names = new Map(workers.map(worker => [worker.name, worker]));
  if (names.size !== workers.length || new Set(allowedBotNames).size !== allowedBotNames.length || allowedBotNames.some(name => !names.has(name)) ||
      defaultBotName !== null && !allowedBotNames.includes(defaultBotName) || !Number.isSafeInteger(maxTimeoutMs) || maxTimeoutMs < 2 || maxTimeoutMs > 120000 || !Number.isSafeInteger(cleanupTimeoutMs) || cleanupTimeoutMs < 1 || cleanupTimeoutMs > 120000) throw new TypeError('worker角色配置或期限无效。');
  /** @type {Map<string,import('../contracts/worker-channel.js').WorkerRoute>} */ const roles = new Map();
  /** @type {Map<string,string>} */ const byName = new Map();
  for (const name of allowedBotNames) { const ref = randomUUID(); roles.set(ref, /** @type {import('../contracts/worker-channel.js').WorkerRoute} */ (names.get(name))); byName.set(name, ref); }
  // 每个授权角色在本连接内对应一个不可序列化的调度标识。显式引用、默认路由和换代共享名额。
  const groups=new Map([...roles.keys()].map(ref=>[ref,Symbol()]));
  /** @param {unknown} roleRef */
  function workerGroup(roleRef){
    const ref=roleRef===undefined&&defaultBotName!==null?byName.get(defaultBotName):roleRef;
    return typeof ref==='string'?groups.get(ref)??null:null;
  }
  /** 全角色查询不持有已应答进程的名额。取消后即使有迟到回复，也不能继续阻塞新请求。
   * @param {string} requestKey */
  function listingWorkers(requestKey){
    const waiting=[];
    for(const request of pending.get(requestKey)??[])
      if(request.listing&&!request.controller.signal.aborted)waiting.push(...request.listing);
    return waiting;
  }
  const staticApplication = createPlayerApplication({ bots: [], allowedBotNames: [], defaultBotName: null, maxTimeoutMs });
  const lifetime = new AbortController();
  /** @typedef {{ref:string,opening:Promise<unknown>,recoveryRef:string|null,recovering:boolean,lastError:WorkerChannelError|null}} Binding */
  /** @type {Map<import('../contracts/worker-channel.js').WorkerBotClient,Binding>} */ const bindings = new Map();
  /** @type {Map<string,Set<{controller:AbortController,worker:import('../contracts/worker-channel.js').WorkerBotClient|null,ref:string|null,listing:Set<symbol>|null}>>} */ const pending = new Map();
  /** @typedef {{worker:import('../contracts/worker-channel.js').WorkerBotClient,fingerprint:string,inFlight:number,uncertain:boolean,released:boolean,
   * melee?:import('../contracts/combat.js').MeleeRequest,chargeOrder?:number,ranged?:import('../contracts/ranged.js').RangedRequest,
   * receipt:{operation:import('../contracts/player-application.js').PlayerOperation,ref:string}|null}} ActionOwner */
  const directRequests=createDirectRequests();
  /** @type {Map<string,ActionOwner>} */ const actionOwners = new Map();
  // 操作可以先确认已读再出手。每个实际 Worker 最多记住一次已确认的保留武器。
  /** @type {WeakMap<ActionOwner['worker'],{ref:string,input:import('../contracts/ranged.js').RangedRequest,order:number}>} */
  const charges=new WeakMap();
  let chargeOrder=0;
  /** @param {ActionOwner['worker']} worker @param {string} ref */
  const ownerOf=(worker,ref)=>[...actionOwners.values()].find(item=>item.worker===worker&&item.receipt?.operation.ref===ref);
  /** @type {Map<import('../contracts/worker-channel.js').WorkerBotClient,number>} */ const ownedCounts=new Map();
  let disposed = false;
  /** @type {Promise<Readonly<{status:'closed'|'failed'}>>|null} */ let disposal = null;
  /** @param {Record<string,any>} args */
  function selectRoute(args) {
    const ref = args.roleRef ?? (defaultBotName === null ? null : byName.get(defaultBotName)), worker = roles.get(ref);
    if (!worker) throw new PlayerToolError('roleRequired', '请选择有权使用的角色。');
    return worker;
  }
  /** @param {import('../contracts/worker-channel.js').WorkerBotClient} worker @param {Binding} owned */
  async function recoverBinding(worker, owned) {
    const requestRef = owned.recoveryRef, original = owned.lastError;
    if (!requestRef || !original) throw new WorkerChannelError('workerRequestExpired', true);
    try {
      const recovered = /** @type {any} */ (await worker.invoke('request.inspect', { requestId: requestRef }, { signal: lifetime.signal }));
      if (recovered.status === 'done') {
        if (recovered.reply.ok) { owned.recoveryRef = null; owned.lastError = null; return recovered.reply.data; }
        const error = new WorkerChannelError(recovered.reply.error.code, recovered.reply.error.uncertain, null, recovered.reply.error.message);
        if (!error.uncertain && bindings.get(worker) === owned) bindings.delete(worker);
        else owned.lastError = error;
        throw error;
      }
      throw original;
    } catch (error) {
      // 原始 open 的接纳结果仍未知时，inspect 自身失败不能证明 application 未创建；
      // 保留同一 applicationRef 与 recoveryRef，后续继续查询，避免重复建立副作用。
      if (error instanceof WorkerChannelError) owned.lastError = error.uncertain ? error : original;
      throw error;
    }
  }
  /** @param {import('../contracts/worker-channel.js').WorkerBotClient} worker */
  function binding(worker) {
    let owned = bindings.get(worker);
    if (owned?.recoveryRef && !owned.recovering) {
      const current = owned;
      current.recovering = true;
      current.opening = recoverBinding(worker, current).finally(() => { current.recovering = false; });
      void current.opening.catch(() => {});
      return current;
    }
    if (!owned) {
      const ref = randomUUID();
      owned = { ref, opening: Promise.resolve(), recoveryRef: null, recovering: true, lastError: null };
      bindings.set(worker, owned);
      const current = owned;
      current.opening = Promise.resolve().then(() => worker.invoke('player.open', { applicationRef: ref }, { signal: lifetime.signal })).catch(async error => {
        if (error instanceof WorkerChannelError && error.uncertain && error.requestRef) {
          current.recoveryRef = error.requestRef; current.lastError = error;
          return recoverBinding(worker, current);
        }
        if (bindings.get(worker) === current) bindings.delete(worker);
        throw error;
      }).finally(() => { current.recovering = false; });
      void current.opening.catch(() => {}); owned = current;
    }
    return owned;
  }
  /** @param {Worker} worker @param {import('../contracts/player-application.js').PlayerRequest} request
   * @returns {Promise<Session|null>} */
  async function readSession(worker,request) {
    const before=worker.inspect();
    if (before.exited) return null;
    const sessionRef=before.state?.session?.sessionRef;
    try {
      const value = await worker.invoke('bot.inspect', {}, { signal: request.signal, deadlineNanos: request.deadlineNanos });
      if(!sessionRef||value?.session?.sessionRef!==sessionRef||typeof value.session.isolated!=='boolean')
        throw new WorkerChannelError('workerIdentity');
      return value.session;
    } catch (error) {
      // 忙碌、取消或授权拒绝均不能证明角色进程已退出。
      if (!(error instanceof WorkerChannelError) || !['workerExited','workerClosing','workerClosed'].includes(error.code) ||
          !worker.inspect().exited) throw error;
      return null;
    }
  }
  /** 等所有角色完成读取后再核对每个进程。换代时只用监督器收到的新会话状态，不跨进程重发。
   * @param {Route} route @param {Worker} original @param {Session|null} reply */
  function connection(route,original,reply) {
    const prior=original.inspect(),worker=currentWorker(route),observed=worker===original?prior:worker.inspect();
    if(reply&&reply.sessionRef!==prior.state?.session?.sessionRef)throw new WorkerChannelError('workerIdentity');
    let state=reply;
    if(worker!==original){
      state=observed.state?.session;
      if(!prior.exited||worker.workerRef===original.workerRef||!state?.sessionRef||
        state.sessionRef===prior.state?.session?.sessionRef||typeof state.isolated!=='boolean')
        throw new WorkerChannelError('workerIdentity');
    }
    if(currentWorker(route)!==worker)throw new WorkerChannelError('workerChanged');
    if (observed.exited) return { state: observed.state?.session?.state === 'disposed' ? 'disposed' : 'isolated', gameVersion: '1.21.1', dimension: null, ready: false };
    if(observed.stopping||!state)throw new WorkerChannelError('workerClosing');
    return { state: state.state, gameVersion: state.gameVersion, dimension: state.dimensionRef, ready: state.state === 'ready' && !state.isolated };
  }
  /** @param {unknown} error */
  function failure(error) {
    if (error instanceof PlayerToolError) return error;
    if (error instanceof WorkerChannelError) {
      if (error.code === 'workerRequestTimeout') return new PlayerToolError('requestTimeout', '调用接纳期限已过，请查询当前操作。', error.uncertain);
      if (error.code === 'cancelled') return new PlayerToolError('cancelled', '调用已经取消，请查询当前角色或操作。', error.uncertain);
      if (!error.code.startsWith('worker')) return new PlayerToolError(error.code, error.message, error.uncertain);
      return new PlayerToolError('sessionUnavailable', '角色执行连接当前不可用，请查询角色与操作状态。', error.uncertain);
    }
    return new PlayerToolError('observationUnavailable', '当前没有可用的对应游戏状态。');
  }
  // 退出后原键及受理回执仍归属原进程。只对存活进程累计活动名额。
  function full(){
    if(actionOwners.size<4096)return false;
    let active=0;
    for(const [worker,count] of ownedCounts)if(!worker.inspect().exited)active+=count;
    return active>=4096;
  }
  /** @param {string} key @param {ActionOwner} owner */
  function release(key,owner){
    if(actionOwners.get(key)!==owner)return;
    actionOwners.delete(key);
    const left=(ownedCounts.get(owner.worker)??1)-1;
    if(left===0)ownedCounts.delete(owner.worker);
    else ownedCounts.set(owner.worker,left);
  }
  /** @param {string} name @param {unknown} input @param {import('../contracts/player-application.js').PlayerRequest} request */
  async function call(name, input, request) {
    const admission = requestAdmission(request, process.hrtime.bigint());
    if (disposed || admission) throw new PlayerToolError(admission ?? 'invalidRequest', admission === 'requestTimeout' ? '调用接纳期限已过，未开始新的操作。' : admission === 'cancelled' ? '调用已经取消。' : '调用上下文不可用。');
    if (!playerCatalog.tools.some(tool => tool.name === name)) throw new PlayerToolError('unknownTool', '没有这个玩家工具。');
    const args = validatePlayerParameters(input, name), key = name + '.' + args.intent, controller = new AbortController();
    const entry = { controller, listing: /** @type {Set<symbol>|null} */ (null), worker: /** @type {import('../contracts/worker-channel.js').WorkerBotClient|null} */ (null), ref: /** @type {string|null} */ (null) };
    const calls = pending.get(request.requestKey) ?? new Set(); calls.add(entry); pending.set(request.requestKey, calls);
    const abort = () => controller.abort(); request.signal.addEventListener('abort', abort, { once: true });
    const currentRequest = { ...request, signal: controller.signal };
    /** @type {ActionOwner|null} */ let actionOwner = null;
    let submitted = false;
    try {
      if (disposed || request.signal.aborted) controller.abort();
      if (key === 'get_game_context.roles') {
        /** @type {[string,Route][]} */
        const entries = args.roleRef === undefined ? [...roles] : [[args.roleRef, selectRoute(args)]];
        const targets=entries.map(([roleRef,route])=>({roleRef,route,worker:currentWorker(route)}));
        const listing=targets.length>1?new Set(groups.values()):null;
        entry.listing=listing;
        const replies=await Promise.all(targets.map(async({worker,roleRef})=>{
          const group=groups.get(roleRef);
          try{return await readSession(worker,currentRequest);}
          finally{if(group)listing?.delete(group);}
        }));
        if (disposed || controller.signal.aborted) throw new PlayerToolError('cancelled', '调用已经取消。');
        const items=targets.map(({roleRef,route,worker},index)=>({
          roleRef,name:worker.name,username:worker.username,...connection(route,worker,replies[index])
        }));
        if (disposed || controller.signal.aborted) throw new PlayerToolError('cancelled', '调用已经取消。');
        return /** @type {import('../contracts/player-application.js').PlayerResult} */ (validatePlayerResult(name, { kind: 'result', outcome: 'achieved', data: { roles: items } }, args.intent));
      }
      if (['get_game_context.capabilities', 'query_rules.items', 'query_rules.item', 'query_rules.workstation'].includes(key) && args.roleRef === undefined&&args.operationRef===undefined) return await staticApplication.call(name, args, currentRequest);
      const worker = currentWorker(selectRoute(args)), { roleRef: _roleRef, ...arguments_ } = args;
      if(key==='inspect_operations.status'&&[...actionOwners.values()].some(owner=>owner.receipt?.operation.ref===arguments_.operationRef&&
        owner.worker!==worker&&owner.worker.name===worker.name&&owner.worker.inspect().exited))
        throw new PlayerToolError('effectUnconfirmed','原角色进程已退出，无法从新会话确认旧操作的最终效果。',true);
      if (name === 'wait_for') {
        const budget = arguments_.timeoutMs ?? maxTimeoutMs;
        if (budget > maxTimeoutMs || key==='wait_for.duration'&&arguments_.durationMs >= budget) throw new PlayerToolError('invalidParameters', '等待时长必须小于本次动作期限。');
        arguments_.timeoutMs = budget;
      }
      const execution = findPlayerIntent(name, args.intent)?.execution;
      const waking=key==='operate_block.wake',dismount=key==='interact_entity.dismount';
      const direct=execution==='directControl';
      if(direct&&actionOwners.has(request.requestKey))throw new PlayerToolError('requestConflict','此请求标识已用于其他角色或动作。');
      if(waking||dismount||key==='send_chat.send'){
        const budget=arguments_.timeoutMs??Math.min(waking?defaultWakeTimeoutMs:dismount?defaultDismountTimeoutMs:defaultChatTimeoutMs,maxTimeoutMs);
        if(budget>maxTimeoutMs)throw new PlayerToolError('invalidParameters',(waking?'起床':dismount?'下车':'聊天')+'期限超出当前允许范围。');
        arguments_.timeoutMs=budget;
      }
      const normalized=Object.fromEntries(Object.entries(arguments_).sort(([a],[b])=>a.localeCompare(b)));
      if (execution === 'queuedAction' || execution === 'persistentAction') {
        if(directRequests.has(request.requestKey))throw new PlayerToolError('requestConflict','此请求标识已用于其他动作。');
        const fingerprint = createHash('sha256').update(JSON.stringify({ name, args: normalized })).digest('hex'), previous = actionOwners.get(request.requestKey);
        if(previous&&previous.worker!==worker&&previous.worker.name===worker.name&&previous.fingerprint===fingerprint&&
          previous.worker.inspect().exited)
          throw new PlayerToolError('effectUnconfirmed','原角色进程已退出，原请求的最终效果待核对。',true);
        if (previous && (previous.worker !== worker || previous.fingerprint !== fingerprint)) throw new PlayerToolError('requestConflict', '此请求标识已用于其他角色或动作。');
        if (!previous && full()) throw new PlayerToolError('actionUnavailable', '保留的动作请求已满，请先查询已有操作。');
        actionOwner = previous ?? { worker, fingerprint, inFlight: 0, uncertain: false, released: false, receipt:null };
        if (!previous) {
          if(key==='combat.attack'||key==='combat.fight')actionOwner.melee=meleeRequest(args);
          if(name==='combat'&&isRangedIntent(args.intent)){
            let input=rangedRequest(args);
            if(input.operationRef){
              const original=ownerOf(worker,input.operationRef)?.ranged,prior=charges.get(worker);
              const charge=original?.intent==='charge'?original:prior?.ref===input.operationRef?prior.input:undefined;
              if(!charge?.weapon)throw new PlayerToolError('operationNotFound','请指定本角色的蓄力操作。');
              if(input.weapon&&charge.weapon!==input.weapon)throw new PlayerToolError('invalidParameters','武器须与原蓄力操作相同。');
              input=inheritCharge(input,charge);
            }
            actionOwner.ranged=input;
          }
          actionOwners.set(request.requestKey,actionOwner);
          ownedCounts.set(worker,(ownedCounts.get(worker)??0)+1);
        }
        actionOwner.inFlight++;
      }
      /** @param {AbortSignal} signal */
      const forward=async signal=>{
        const owned = binding(worker); entry.worker = worker; entry.ref = owned.ref;
        await owned.opening;
        const currentAdmission = requestAdmission(request, process.hrtime.bigint());
        if (disposed || currentAdmission || signal.aborted) throw new PlayerToolError(currentAdmission ?? 'cancelled', '调用已取消或超过接纳期限。');
        let result;
        if(actionOwner?.ranged?.intent==='charge')actionOwner.chargeOrder??=++chargeOrder;
        try { submitted = true; result = await worker.invoke('player.call', { name, arguments: arguments_, requestKey: request.requestKey }, { grantRef: owned.ref, signal, deadlineNanos: request.deadlineNanos }); }
        catch (error) {
          if (!(error instanceof WorkerChannelError) || !error.uncertain || !error.requestRef || signal.aborted || worker.inspect().exited || worker.inspect().stopping) throw error;
          // 查询失败只说明未取得回执，不能把原请求降为可安全重试。
          let recovered;
          try{recovered=/** @type {any} */(await worker.invoke('request.inspect',{requestId:error.requestRef},{grantRef:owned.ref,signal}));}
          catch{throw error;}
          if(recovered?.status!=='done'||typeof recovered.reply?.ok!=='boolean')throw error;
          if(!recovered.reply.ok&&typeof recovered.reply.error?.uncertain!=='boolean')throw error;
          if (!recovered.reply.ok) throw new WorkerChannelError(recovered.reply.error.code, recovered.reply.error.uncertain, null, recovered.reply.error.message);
          result = recovered.reply.data;
        }
        let projected;
        try{projected=validatePlayerResult(name,result,args.intent);}
        catch(error){
          if(name==='observe_world')
            throw new PlayerToolError('invalidResult','观察回执与当前目标不符，请重新查询。');
          if(direct||actionOwner)throw new PlayerToolError('invalidResult','未能核对提交后的回执，请先检查原操作与角色状态。',true);
          throw error;
        }
        if((key==='operate_block.treat'||key==='use_item.use')&&projected?.kind==='result'&&projected.data&&
          !matchesTreatment(projected.data,projected.outcome,treatmentRequest(args)))
          throw new PlayerToolError('invalidResult','处理回执与目标、物品或指定手不符，请核对原操作。',true);
        if(key==='trade.execute'&&projected?.kind==='result'&&projected.data&&
          (args.offerRef===undefined&&!matchesMerchant(projected.data,projected.outcome,tradeGoal(args))||
            projected.data.confirmedCount>(args.tradeExecutions??1)||projected.outcome==='achieved'&&
            projected.data.confirmedCount!==(args.tradeExecutions??1)||projected.data.consumedCount!=null&&
            projected.data.consumedCount>(args.maxInputCount??8192)||args.fixedPosition&&projected.data.approach))
          throw new PlayerToolError('invalidResult','交易回执与次数或投入上限不符，请核对原操作。',true);
        if(key==='access_object.offers'&&projected?.kind==='result'&&projected.data&&
          !matchesMerchant(projected.data,projected.outcome,offerRequest(args)))
          throw new PlayerToolError('invalidResult','报价回执与原商人不符，请核对原操作。',true);
        const detail=key==='inspect_operations.status'?projected?.data?.operation:
          name==='control_operations'?projected?.data?.targetOperation??projected?.data?.interruptedOperation:null;
        if(detail&&args.operationRef!==undefined&&detail.ref!==args.operationRef||
          key==='inspect_operations.status'&&projected?.data?.acknowledged===true&&args.acknowledgeTerminal!==true)
          throw new PlayerToolError('invalidResult','回执与指定操作或确认要求不符，请核对原操作。',true);
        const owner=detail?ownerOf(worker,detail.ref):actionOwner;
        const terminal=detail??(projected?.kind==='result'?projected:null);
        if(owner&&terminal?.data){
          if(owner.ranged&&!matchesRanged(terminal.data,terminal.outcome,owner.ranged))
            throw new PlayerToolError('invalidResult','远程武器回执与原目标或武器不符，请核对原操作。',true);
          if(owner.melee&&!matchesMelee(terminal.data,terminal.outcome,owner.melee))
            throw new PlayerToolError('invalidResult','近战回执与原目标、武器或停止条件不符，请检查原操作。',true);
          if(detail&&owner.ranged?.intent==='charge'&&owner.ranged.weapon&&detail.outcome==='achieved'&&
            key==='inspect_operations.status'&&projected.data.acknowledged===true&&owner.chargeOrder&&
            owner.chargeOrder>(charges.get(worker)?.order??0))
            charges.set(worker,{ref:detail.ref,input:owner.ranged,order:owner.chargeOrder});
        }
        if(name==='interact_entity'&&Object.hasOwn(entitySpecies,args.intent)&&projected?.kind==='result'&&projected.data&&
          !matchesEntity(projected.data,projected.outcome,entityRequest(args)))
          throw new PlayerToolError('invalidResult','实体交互回执与原目标或手持物品不符，请检查原操作。',true);
        if((key==='use_item.cast'||key==='use_item.reel'||key==='collect_resources.fish')&&projected?.kind==='result'&&projected.data&&
          !(key==='collect_resources.fish'?matchesFishing:matchesRod)(projected.data,projected.outcome,fishingRequest(args)))
          throw new PlayerToolError('invalidResult','钓鱼回执与请求的手、物品或数量不符，请检查原操作。',true);
        if((key==='use_item.sustain'||key==='use_item.defend')&&projected?.kind==='result'&&projected.data&&
          !matchesSustain(projected.data,projected.outcome,sustainRequest(args)))
          throw new PlayerToolError('invalidResult','持续使用回执与请求的物品、手或时长不符，请检查原操作。',true);
        if(key==='query_rules.workstation'&&projected?.kind==='result'&&projected.outcome==='achieved'&&
          (args.operationRef!==undefined?projected.data?.scope!=='window_options'||projected.data.operationRef!==args.operationRef:
            projected.data?.scope!=='builtin_workstation'||projected.data.workstation!==args.workstation))
          throw new PlayerToolError('invalidResult','工作站资料与请求的来源不符，请重新查询。');
        if(key==='read_content.document'&&projected?.kind==='result'&&projected.outcome==='achieved'&&
          (args.operationRef!==undefined?projected.data?.operationRef!==args.operationRef:
            !matchesDocument(/** @type {import('../contracts/player-content.js').DocumentRequest} */(args),projected.data)))
          throw new PlayerToolError('invalidResult','书页与请求的来源不符，请重新查询。');
        if(key==='observe_world.route_preview'&&projected?.kind==='result'&&projected.outcome==='achieved'&&
          !matchesWalkingPreview(/** @type {import('../contracts/walking.js').WalkingTarget} */(args),projected.data))
          throw new PlayerToolError('invalidResult','路线预览与指定的交通方式或目标不符，请重新查询。');
        if(key==='observe_world.build_preview'&&projected?.kind==='result'&&projected.outcome==='achieved'&&
          !matchesPlacementRequest(projected.data,args,worker.inspect().state?.session?.dimensionRef??null))
          throw new PlayerToolError('invalidResult','放置候选与指定条件不符，请重新查询。');
        if(key==='observe_world.lighting_preview'&&projected?.kind==='result'&&projected.outcome==='achieved'&&
          !matchesLightingRequest(projected.data,args,worker.inspect().state?.session?.dimensionRef??null))
          throw new PlayerToolError('invalidResult','照明预览与所选区域或间距不符，请重新查询。');
        if(key==='observe_world.region'&&projected?.kind==='result'&&projected.outcome==='achieved'&&
          !matchesRegionRequest(projected.data,args,worker.inspect().state?.session?.dimensionRef??null))
          throw new PlayerToolError('invalidResult','区域回执与指定范围不符，请重新查询。');
        if(key==='observe_world.resolve'&&projected?.kind==='result'&&projected.outcome==='achieved'&&
          !matchesResolutionRequest(projected.data,args,worker.inspect().state?.session?.dimensionRef??null))
          throw new PlayerToolError('invalidResult','目标回执与指定范围或筛选条件不符，请重新查询。');
        if(actionOwner&&!actionOwner.released&&projected?.kind==='accepted'){
          const operation=copyAcceptedOperation(projected.operation);
          if(operation){
            const prior=ownerOf(worker,operation.ref);
            if(actionOwner.receipt&&actionOwner.receipt.operation.ref!==operation.ref||prior&&prior!==actionOwner)
              throw new PlayerToolError('invalidResult','受理回执与原请求不符，请查询原操作。',true);
            actionOwner.receipt??={operation,ref:owned.ref};
          }
        }
        if(key==='send_chat.send'&&!matchesChat(/** @type {import('../contracts/chat.js').ChatResult} */(projected),arguments_.confirmEcho===true))
          throw new PlayerToolError('invalidResult','聊天回执与请求的回显方式不一致，请先查看消息记录。',true);
        return /** @type {import('../contracts/player-application.js').PlayerResult} */(projected);
      };
      const reply=direct?directRequests.submit(request.requestKey,worker,
        key==='send_chat.send'?{message:arguments_.message,channel:'public',confirmEcho:arguments_.confirmEcho===true,timeoutMs:arguments_.timeoutMs}:
          {control:key,parameters:normalized},
        controller.signal,forward,error=>!submitted||error instanceof WorkerChannelError&&!error.uncertain):
        forward(controller.signal);
      if(reply==='conflict')throw new PlayerToolError('requestConflict','此请求标识已用于其他角色或动作。');
      if(reply==='full')throw new PlayerToolError('actionUnavailable','正在处理的请求过多，请稍后再试。');
      const projected=await reply;
      if (key === 'inspect_operations.status' && arguments_.acknowledgeTerminal === true && /** @type {any} */ (projected).data?.acknowledged === true) {
        for (const [ownerKey, owner] of actionOwners) if (owner.worker === worker && owner.receipt?.operation.ref === arguments_.operationRef) {
          owner.released = true; if (owner.inFlight === 0) release(ownerKey,owner);
        }
      }
      if (disposed || request.signal.aborted || controller.signal.aborted) throw new PlayerToolError('cancelled', '调用已经取消，请查询当前操作。', true);
      return /** @type {import('../contracts/player-application.js').PlayerResult} */ (projected);
    } catch (error) {
      if(entry.listing?.size&&!controller.signal.aborted)controller.abort();
      if (actionOwner && submitted && /** @type {any} */ (error)?.uncertain !== false) actionOwner.uncertain = true;
      throw failure(error);
    }
    finally {
      if(actionOwner&&--actionOwner.inFlight===0&&(actionOwner.released||!actionOwner.receipt&&!actionOwner.uncertain))release(request.requestKey,actionOwner);
      request.signal.removeEventListener('abort', abort); calls.delete(entry); if (!calls.size) pending.delete(request.requestKey); }
  }
  /** @param {string} requestKey */
  function cancelRequest(requestKey) {
    let known = false;
    for (const entry of pending.get(requestKey) ?? []) { known = true; entry.controller.abort(); }
    const owned=actionOwners.get(requestKey);
    if (owned?.receipt && !owned.worker.inspect().exited && !owned.worker.inspect().stopping) {
      known = true; void owned.worker.invoke('player.cancel', { requestKey }, { grantRef: owned.receipt.ref }).catch(() => {});
    }
    return known;
  }
  const asyncEvents = createWorkerPlayerEvents({ workers: names, roleByName: byName, binding, signal: lifetime.signal, cleanupTimeoutMs });
  return Object.freeze({ asyncEvents, ...(groups.size>1?{workerGroup,listingWorkers}:{}), listTools: getPlayerToolSpecs, call, cancelRequest, getAcceptedOperation: (/** @type {string} */ key) => actionOwners.get(key)?.receipt?.operation ?? null,
    dispose() {
      if (disposal) return disposal; disposed = true;
      /** @type {(value:Readonly<{status:'closed'|'failed'}>)=>void} */ let resolve = () => {};
      disposal = new Promise(done => { resolve = done; });
      lifetime.abort();
      for (const calls of pending.values()) for (const entry of calls) entry.controller.abort();
      void Promise.allSettled([directRequests.dispose(), asyncEvents.dispose(), staticApplication.dispose(), ...[...bindings].map(async ([worker, owned]) => {
        if (!worker.inspect().exited) await worker.invoke('player.close', { applicationRef: owned.ref }, { timeoutMs: cleanupTimeoutMs });
      })]).then(results => { resolve(Object.freeze({ status: results.some(result => result.status === 'rejected' || result.value?.status === 'failed') ? 'failed' : 'closed' })); });
      return disposal;
    }
  });
}
