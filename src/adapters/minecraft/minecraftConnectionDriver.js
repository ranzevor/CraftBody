import { types } from 'node:util';
import { createSocketConnector } from './socketConnector.js';
import { createFrameTransport } from './frameTransport.js';
import { createOrderedPacketSender, OrderedPacketSenderError, readOrderedWriteAttempt } from './orderedPacketSender.js';
import { createProtocolLifecycle } from './protocolLifecycle.js';
import { MinecraftConnectionError, createConnectionFailureDiagnostic } from './connectionFailureDiagnostic.js';

export { MinecraftConnectionError } from './connectionFailureDiagnostic.js';

/** @typedef {import('../../contracts/kernel.js').LifecycleContext} LifecycleContext */
/** @typedef {import('../../contracts/kernel.js').SessionSnapshot} SessionSnapshot */
/** @typedef {import('../../contracts/kernel.js').ActionContext} ActionContext */
/** @typedef {import('../../contracts/kernel.js').CleanupContext} CleanupContext */
/** @typedef {import('../../contracts/effects.js').EffectIntent} EffectIntent */
/** @typedef {import('../../contracts/effects.js').ConstructionClaim} ConstructionClaim */
/** @typedef {import('./protocolLifecycle.js').ProtocolState} ProtocolState */
/** @typedef {import('./protocolLifecycle.js').PacketStamp} PacketStamp */
/** @typedef {import('./protocolLifecycle.js').IncomingPacket} IncomingPacket */
/** @typedef {ReturnType<typeof import('./packetBoundary.js').createPacketBoundary>} Boundary */
/** @typedef {import('../../contracts/effects.js').GameGuardPort} GameGuard */
/** @typedef {ReturnType<typeof createOrderedPacketSender>} Sender */
/** @typedef {ReturnType<typeof createFrameTransport>} Frame */
/** @typedef {ReturnType<typeof createProtocolLifecycle>} Lifecycle */
/** @typedef {ReturnType<typeof createSocketConnector>} Connector */
/** @typedef {{configurationEpoch:number,sessionEpoch:number,dimensionEpoch:number,executionGeneration:number,dimensionRef:string,synchronized:{rules:boolean,world:boolean,player:boolean,position:boolean,inventory:boolean}}} Synchronization */
/** @typedef {{beginConfiguration:(event:{configurationEpoch:number,initial:boolean})=>true,reduce:(packet:IncomingPacket,stamp:PacketStamp)=>void|PositionReply|Promise<void|PositionReply>,reduceTerminal?:(packet:IncomingPacket,scope:import('../../contracts/connection.js').ConnectionTerminalInputScope)=>void|Promise<void>,synchronization:()=>Synchronization|null,close:(deadlineMonoMs:number)=>true|Promise<true>}} DomainPort */
/** @typedef {import('./socketConnector.js').OwnedSocket & import('./orderedPacketSender.js').SenderSocket & {read?:(size:number)=>Buffer|null,readonly readableLength?:number,resume?:()=>unknown}} ConnectionSocket */
/** @typedef {import('../../contracts/connection.js').ConnectionOptions} ConnectionOptions */
/** @typedef {import('../../contracts/connection.js').ConnectionSessionPort} ConnectionSessionPort */
/** @typedef {import('../../contracts/player-position.js').PositionCorrectionReply} PositionReply */

const sessionFields=['sessionRef','epoch','dimensionEpoch','executionGeneration','state','isolated'];
const activeSessionStates=['connecting','synchronizing','waitingRespawn','ready'];

/** @param {unknown} value @param {readonly string[]} names */
function dataSnapshot(value,names) {
  if(!value||typeof value!=='object'||types.isProxy(value))throw new TypeError('连接状态必须使用明确数据字段。');
  /** @type {Record<string,any>} */const fields={};
  for(const name of names){const descriptor=Object.getOwnPropertyDescriptor(value,name);if(!descriptor||!Object.hasOwn(descriptor,'value'))throw new TypeError('连接状态缺少必要数据字段。');fields[name]=descriptor.value;}
  return fields;
}
/** @param {unknown} value */
function thenable(value) {return value!==null&&(typeof value==='object'||typeof value==='function')&&typeof /** @type {any} */(value).then==='function';}

/**
 * 包工厂、领域及效果编码由同一Bot的装配方注入；此驱动持有连接与收发资源。
 * @param {{endpoint:{host:string,port:number},username:string,clientSettings:import('./protocolLifecycle.js').ClientSettings,getSessionSnapshot:()=>SessionSnapshot,createBoundary:(state:ProtocolState,direction:'toClient'|'toServer')=>Boundary,createDomain:(options:{context:LifecycleContext,sessionEpoch:number,initialDimensionEpoch:number,initialExecutionGeneration:number,sessionPort:ConnectionSessionPort})=>DomainPort,getChunkRate:(batch:{batchSize:number,elapsedMs:number})=>number,onFailure:(error:MinecraftConnectionError,diagnostic:import('../../contracts/connection-diagnostics.js').ConnectionFailureDiagnostic)=>unknown,replyTimeoutMs:number,packetTimeoutMs?:number,cleanupTimeoutMs:number,lookup?:Parameters<typeof createSocketConnector>[0]['lookup'],createSocket?:()=>ConnectionSocket,createGameGuard?:(writer:(intent:EffectIntent)=>unknown)=>GameGuard,encodeEffect?:(intent:EffectIntent,context:ActionContext)=>{name:string,params:Record<string,any>},encodeCleanupEffect?:(intent:EffectIntent,context:CleanupContext)=>{name:string,params:Record<string,any>},motionSamples?:import('../../contracts/player-motion.js').MotionSampleReader}} configuration
 */
export function createMinecraftConnectionDriver(configuration) {
  const {endpoint,username,clientSettings,getSessionSnapshot,createBoundary,createDomain,getChunkRate,onFailure,replyTimeoutMs,packetTimeoutMs,cleanupTimeoutMs,lookup,createSocket,createGameGuard,encodeEffect,encodeCleanupEffect,motionSamples}=configuration;
  if(motionSamples!==undefined&&(typeof motionSamples.read!=='function'||typeof motionSamples.commit!=='function'))throw new TypeError('移动发送端口需要同步样本读取与提交接口。');
  if([getSessionSnapshot,createBoundary,createDomain,getChunkRate,onFailure].some(port=>typeof port!=='function')||!Number.isFinite(replyTimeoutMs)||replyTimeoutMs<=0||replyTimeoutMs>10000||packetTimeoutMs!==undefined&&(!Number.isFinite(packetTimeoutMs)||packetTimeoutMs<=0||packetTimeoutMs>10000)||!Number.isFinite(cleanupTimeoutMs)||cleanupTimeoutMs<=0||Boolean(createGameGuard)!==Boolean(encodeEffect)||(createGameGuard&&typeof createGameGuard!=='function')||(encodeEffect&&typeof encodeEffect!=='function'))throw new TypeError('连接驱动需要包体、领域及明确的执行预算。');
  if(encodeCleanupEffect!==undefined&&(!createGameGuard||typeof encodeCleanupEffect!=='function'))throw new TypeError('库存清理编码需要已装配的游戏守卫。');

  const settingNames=['locale','viewDistance','chatFlags','chatColors','skinParts','mainHand','enableTextFiltering','enableServerListing'];
  const endpointFields=dataSnapshot(endpoint,['host','port']);const settingsFields=dataSnapshot(clientSettings,settingNames);
  if(Object.getPrototypeOf(endpoint)!==Object.prototype||Object.getPrototypeOf(clientSettings)!==Object.prototype||Reflect.ownKeys(clientSettings).some(key=>typeof key!=='string'||!settingNames.includes(key)))throw new TypeError('连接端点与客户端设置必须为明确的普通数据对象。');
  const stableEndpoint=Object.freeze(/** @type {{host:string,port:number}} */(endpointFields));
  const stableSettings=Object.freeze(/** @type {import('./protocolLifecycle.js').ClientSettings} */(settingsFields));

  /** @param {ConnectionOptions} options */
  function createConnection(options) {
    const original=options.context;
    if(!options.sessionPort||['read','beginConfiguration','bindWorld','rebuildWorld','awaitRespawn','beginRespawnRequest','correctPosition','invalidateClientPosition'].some(name=>typeof /** @type {any} */(options.sessionPort)[name]!=='function'))throw new TypeError('连接缺少原会话签发的范围转换端口。');
    const clock=original.clock;
    const initial=dataSnapshot(getSessionSnapshot(),['sessionRef','epoch','dimensionEpoch','executionGeneration']);
    if(initial.sessionRef!==original.sessionRef||!Number.isSafeInteger(initial.epoch)||initial.epoch<1||initial.dimensionEpoch!==options.initialDimensionEpoch||initial.executionGeneration!==options.initialExecutionGeneration)throw new TypeError('连接必须绑定当前会话及初始代次。');
    const sessionEpoch=/** @type {number} */(initial.epoch);
    const controller=new AbortController();
    const context=Object.freeze({...original,signal:controller.signal});
    /** @type {Map<string,Boundary>} */const boundaries=new Map();
    /** @type {Set<Promise<unknown>>} */const protocolWork=new Set();
    /** @type {unknown[]} */const closeIssues=[];
    /** @type {DomainPort|null} */let domain=null;
    /** @type {Lifecycle|null} */let lifecycle=null;
    /** @type {Frame|null} */let frame=null;
    /** @type {Sender|null} */let sender=null;
    /** @type {Connector|null} */let connector=null;
    /** @type {GameGuard|null} */let gameGuard=null;
    /** @type {{intent:EffectIntent,writeNow:()=>unknown}|null} */let binding=null;
    /** @type {ConnectionSocket|null} */let socket=null;
    /** @type {[string,(...args:any[])=>void]|null} */let inputListener=null;
    let readingSocket=false;
    /** @type {((event:string,listener:(...args:any[])=>void)=>unknown)|null} */let offSocket=null;
    /** @type {MinecraftConnectionError|null} */let failure=null;
    /** @type {import('../../contracts/connection-diagnostics.js').ConnectionFailureDiagnostic|null} */let failureDiagnostic=null;
    /** @type {number|null} */let closeDeadlineMonoMs=null;
    /** @type {Promise<void>|null} */let closingPromise=null;
    let started=false;let closing=false;let closed=false;let disconnected=false;let gameRevision=0;
    let remoteEnding=false;let drainingInput=false;
    /** @type {object|null} */let correctionBarrier=null;
    /** @type {(()=>boolean)|null} */let metadataPositionGuard=null;
    let readyKey='';let lastNow=-Infinity;let startFinished=false;
    /** @type {()=>void} */let resolveStart=()=>{};
    /** @type {(error:unknown)=>void} */let rejectStart=()=>{};
    const startPromise=new Promise(/** @param {(value?:void)=>void} resolve */(resolve,reject)=>{resolveStart=resolve;rejectStart=reject;});
    void startPromise.catch(()=>{});

    function inspect() {return Object.freeze({started,closing,closed,closeDeadlineMonoMs,failure,failureDiagnostic,gameRevision,correctionPending:correctionBarrier!==null,protocol:lifecycle?.inspect()??null,sender:sender?.inspect()??null,frame:frame?.inspect()??null,connector:connector?.inspect()??null,pendingProtocolWork:protocolWork.size,boundaryCount:boundaries.size,domainCreated:domain!==null});}
    function now() {const time=clock.nowMonoMs();if(!Number.isFinite(time)||time<0||time<lastNow)throw new MinecraftConnectionError('invalidClock','连接时钟无效或倒退。');lastNow=time;return time;}
    /** @type {SessionSnapshot|null} */let frozenSessionSource=null;
    /** @type {Record<string,any>|null} */let frozenSessionFields=null;
    function sessionSnapshot() {
      const source=getSessionSnapshot();
      if(source===frozenSessionSource&&frozenSessionFields)return frozenSessionFields;
      const fields=dataSnapshot(source,sessionFields);
      // 只复用已核验的自有数据字段，每次资格判断仍重新取得当前会话对象。
      frozenSessionSource=Object.isFrozen(source)?source:null;
      frozenSessionFields=frozenSessionSource?fields:null;
      return fields;
    }
    function connectionOpen() {return !closing&&!remoteEnding&&!controller.signal.aborted&&!original.signal.aborted&&!lifecycle?.inspect().terminal;}
    function currentSession() {
      if(!connectionOpen())return null;
      const current=sessionSnapshot();
      return connectionOpen()&&current.sessionRef===original.sessionRef&&current.epoch===sessionEpoch&&!current.isolated&&activeSessionStates.includes(current.state)?current:null;
    }
    function isCurrent() {return currentSession()!==null;}
    /** @returns {import('../../contracts/connection.js').ConnectionSessionScope|null} */
    function readSession() {
      if(!isCurrent())return null;
      const scope=options.sessionPort.read();
      if(thenable(scope))throw new MinecraftConnectionError('asynchronousSessionScope','会话范围必须同步读取。');
      const current=currentSession();
      if(!current||scope===null)return null;
      const configurationEpoch=lifecycle?.inspect().configurationEpoch??0;
      if(scope.sessionRef!==original.sessionRef||scope.epoch!==sessionEpoch||scope.dimensionEpoch!==current.dimensionEpoch||scope.executionGeneration!==current.executionGeneration||scope.state!==current.state||scope.configurationEpoch!==configurationEpoch)return null;
      const latest=currentSession();
      return latest&&latest.dimensionEpoch===current.dimensionEpoch&&latest.executionGeneration===current.executionGeneration&&latest.state===current.state&&(lifecycle?.inspect().configurationEpoch??0)===configurationEpoch?scope:null;
    }
    /** @param {()=>import('../../contracts/connection.js').ConnectionSessionScope|null} operation */
    function transitionSession(operation) {
      if(!isCurrent())return null;
      gameRevision++;readyKey='';
      const result=operation();
      if(thenable(result)){void Promise.resolve(result).catch(()=>{});throw new MinecraftConnectionError('asynchronousSessionTransition','会话资格转换必须同步完成。');}
      if(result===null||!isCurrent())return null;
      return readSession();
    }
    /** @type {ConnectionSessionPort} */
    const sessionPort=Object.freeze({
      read:readSession,
      beginConfiguration:event=>transitionSession(()=>options.sessionPort.beginConfiguration(event)),
      bindWorld:dimensionRef=>transitionSession(()=>options.sessionPort.bindWorld(dimensionRef)),
      rebuildWorld:(dimensionRef,reason)=>transitionSession(()=>options.sessionPort.rebuildWorld(dimensionRef,reason)),
      awaitRespawn:()=>transitionSession(()=>options.sessionPort.awaitRespawn()),
      beginRespawnRequest:()=>transitionSession(()=>options.sessionPort.beginRespawnRequest()),
      correctPosition:()=>correctionBarrier!==null?transitionSession(()=>options.sessionPort.correctPosition()):null,
      invalidateClientPosition:()=>metadataPositionGuard?.()===true?transitionSession(()=>options.sessionPort.invalidateClientPosition()):null,
    });
    function requireCurrent() {if(!isCurrent())throw new MinecraftConnectionError('staleConnection','当前连接资格已失效。');}
    function isProtocolCurrent() {
      if(!drainingInput)return isCurrent();
      if(controller.signal.aborted)return false;
      const current=sessionSnapshot();
      return drainingInput&&!controller.signal.aborted&&current.sessionRef===original.sessionRef&&current.epoch===sessionEpoch;
    }
    function requireProtocolCurrent() {if(!isProtocolCurrent())throw new MinecraftConnectionError('staleConnection','当前协议输入资格已失效。');}
    function announceDisconnect() {if(disconnected)return;disconnected=true;try{Promise.resolve(options.onDisconnect()).catch(()=>{});}catch{}}
    /** @param {string} code @param {unknown} cause @param {ReturnType<Frame['inspect']>|null} [frameAtFailure] */
    function fail(code,cause,frameAtFailure=frame?.inspect()??null) {
      if(!failure){
        failure=new MinecraftConnectionError(code,'Minecraft连接未完成当前收发操作。',cause);
        failureDiagnostic=createConnectionFailureDiagnostic({code,cause,protocol:lifecycle?.inspect()??null,frame:frameAtFailure});
        try{Promise.resolve(onFailure(failure,failureDiagnostic)).catch(()=>{});}catch{}
      }
      announceDisconnect();void close().catch(()=>{});
    }
    /** @template T @param {()=>T|Promise<T>} operation @returns {Promise<T>} */
    function track(operation) {
      const work=Promise.resolve().then(operation);
      protocolWork.add(work);
      void work.then(()=>protocolWork.delete(work),()=>protocolWork.delete(work));
      return work;
    }
    /** @param {ProtocolState} state @param {'toClient'|'toServer'} direction */
    function boundary(state,direction) {
      requireProtocolCurrent();const key=state+'/'+direction;
      let result=boundaries.get(key);
      if(!result){result=createBoundary(state,direction);boundaries.set(key,result);requireProtocolCurrent();const information=result.inspect();if(information.state!==state||information.direction!==direction||information.version!=='1.21.1'||information.disposed)throw new MinecraftConnectionError('invalidBoundary','包体端口与当前状态、方向或版本不匹配。');}
      return result;
    }
    /** @param {import('./protocolLifecycle.js').OutgoingPacket} packet @param {()=>boolean} guard */
    async function sendControl(packet,guard) {
      requireCurrent();if(!sender)throw new MinecraftConnectionError('missingSender','连接发送端口尚未建立。');
      const body=boundary(packet.state,'toServer').encode({name:packet.name,params:packet.params});
      const deadlineMonoMs=now()+replyTimeoutMs;
      await sender.enqueue(body,{signal:controller.signal,deadlineMonoMs,commit:writeNow=>{if(guard()!==true)throw new MinecraftConnectionError('staleControlReply','当前协议回复资格已失效。');return writeNow();}});
    }
    /** @param {import('../../contracts/connection.js').RespawnRequest} request @returns {Promise<import('../../contracts/connection.js').RespawnWrite>} */
    async function requestRespawn(request) {
      let committing=false;
      try {
        const activeSender=sender,scope=readSession();
        if(!activeSender||!scope||scope.state!=='waitingRespawn')return 'notWritten';
        const {dimensionEpoch,configurationEpoch}=scope;
        function eligible(consume=false) {
          const current=readSession(),protocol=lifecycle?.inspect();
          return current?.state==='waitingRespawn'&&current.dimensionEpoch===dimensionEpoch&&current.configurationEpoch===configurationEpoch&&
            protocol?.outgoingState==='play'&&protocol.incomingState==='play'&&options.sessionPort.qualifyRespawn?.(request,consume)===true;
        }
        if(!eligible())return 'notWritten';
        const body=boundary('play','toServer').encode({name:'client_command',params:{actionId:'perform_respawn'}});
        await activeSender.enqueue(body,{signal:request.signal,deadlineMonoMs:now()+replyTimeoutMs,commit:writeNow=>{
          if(!eligible(true))throw new MinecraftConnectionError('staleRespawn','重生请求所属死亡会话已失效。');
          committing=true;return writeNow();
        }});
        return 'written';
      } catch(error) {
        const attempted=readOrderedWriteAttempt(error);
        return attempted===true||attempted===null&&committing?'uncertain':'notWritten';
      }
    }
    function maybeReady() {
      requireCurrent();const protocol=lifecycle?.inspect();
      if(!domain||!protocol||protocol.incomingState!=='play'||protocol.outgoingState!=='play')return;
      const candidate=domain.synchronization();requireCurrent();if(candidate===null)return;
      const ready=dataSnapshot(candidate,['configurationEpoch','sessionEpoch','dimensionEpoch','executionGeneration','dimensionRef','synchronized']);
      const synchronized=dataSnapshot(ready.synchronized,['rules','world','player','position','inventory']);
      const current=sessionSnapshot();requireCurrent();
      if(!['connecting','synchronizing'].includes(current.state)||ready.configurationEpoch!==protocol.configurationEpoch||ready.sessionEpoch!==sessionEpoch||ready.dimensionEpoch!==current.dimensionEpoch||ready.executionGeneration!==current.executionGeneration||typeof ready.dimensionRef!=='string'||!ready.dimensionRef||Object.values(synchronized).some(value=>value!==true))return;
      const key=[ready.configurationEpoch,ready.dimensionEpoch,ready.executionGeneration].join(':');
      if(readyKey===key)return;readyKey=key;
      const published=/** @type {unknown} */(options.onReady({dimensionEpoch:ready.dimensionEpoch,executionGeneration:ready.executionGeneration,dimensionRef:ready.dimensionRef,synchronized:/** @type {Synchronization['synchronized']} */(synchronized)}));
      if(thenable(published)){void Promise.resolve(published).catch(()=>{});throw new MinecraftConnectionError('asynchronousReady','就绪发布必须同步完成。');}
      requireCurrent();
    }
    /** @param {IncomingPacket} packet @param {PacketStamp} stamp @returns {Promise<PositionReply>} */
    async function reducePosition(packet,stamp) {
      requireCurrent();
      if(correctionBarrier!==null)throw new MinecraftConnectionError('nestedPositionCorrection','上一条位置校正回复尚未完成。');
      const token=Object.freeze({});correctionBarrier=token;gameRevision++;readyKey='';
      const result=await domain?.reduce(packet,stamp);requireCurrent();
      const reply=dataSnapshot(result,['teleportId','position','isCurrent','complete']);
      if(typeof reply.isCurrent!=='function'||typeof reply.complete!=='function')throw new MinecraftConnectionError('invalidPositionReply','位置领域未提供本条校正的回复资格。');
      const dimensionEpoch=sessionSnapshot().dimensionEpoch;
      const configurationEpoch=stamp.configurationEpoch;
      function barrierCurrent() {
        if(!isCurrent()||correctionBarrier!==token||lifecycle?.inspect().configurationEpoch!==configurationEpoch)return false;
        const scope=sessionSnapshot();
        return isCurrent()&&correctionBarrier===token&&scope.dimensionEpoch===dimensionEpoch;
      }
      function replyCurrent() {
        if(!barrierCurrent())return false;
        const result=/** @type {unknown} */(reply.isCurrent());
        if(thenable(result)){void Promise.resolve(result).catch(()=>{});return false;}
        return result===true&&barrierCurrent();
      }
      return Object.freeze({teleportId:reply.teleportId,position:reply.position,isCurrent:replyCurrent,
        complete:()=>{
          if(!replyCurrent())throw new MinecraftConnectionError('stalePositionReply','本条校正或原实体回复资格已失效。');
          const completed=/** @type {unknown} */(reply.complete());
          if(completed!==true){if(thenable(completed))void Promise.resolve(completed).catch(()=>{});throw new MinecraftConnectionError('positionCompletionFailed','位置回复必须同步完成领域收敛。');}
          if(!barrierCurrent())throw new MinecraftConnectionError('stalePositionReply','位置回复收敛期间原连接范围已失效。');
          correctionBarrier=null;return /** @type {true} */(true);
        }});
    }
    /** @param {ProtocolState} state @param {number} configurationEpoch @returns {import('../../contracts/connection.js').ConnectionTerminalInputScope} */
    function terminalInputScope(state,configurationEpoch) {
      if(state==='handshaking')throw new MinecraftConnectionError('invalidTerminalState','握手阶段没有服务器终止输入。');
      const terminalCurrent=()=>{
        const protocol=lifecycle?.inspect();
        if(closed||controller.signal.aborted||protocol?.incomingState!==state||protocol.configurationEpoch!==configurationEpoch
          ||!(protocol.terminal?.reason==='serverDisconnected'||drainingInput&&protocol.terminal?.reason==='inputEnded'))return false;
        const scope=sessionSnapshot(),latest=lifecycle?.inspect();
        return !closed&&!controller.signal.aborted&&scope.sessionRef===original.sessionRef&&scope.epoch===sessionEpoch
          &&latest?.incomingState===state&&latest.configurationEpoch===configurationEpoch
          &&(latest.terminal?.reason==='serverDisconnected'||drainingInput&&latest.terminal?.reason==='inputEnded');
      };
      return Object.freeze({sessionRef:original.sessionRef,sessionEpoch,configurationEpoch,state,isCurrent:terminalCurrent});
    }
    /** @param {Buffer} body */
    async function receive(body) {
      if(!drainingInput)try{await startPromise;}catch(error){if(!drainingInput)throw error;}requireProtocolCurrent();
      const active=/** @type {Lifecycle} */(lifecycle);
      const state=active.inspect().incomingState;
      const decoded=boundary(state,'toClient').decode(body);
      if(decoded.state!==state||decoded.direction!=='toClient')throw new MinecraftConnectionError('wrongIncomingBoundary','入站包与当前收包阶段或方向不匹配。');
      // 保留边界签发的完整 Packet 身份，来源凭据不能转交到重组对象。
      const packet=/** @type {IncomingPacket} */(decoded);
      if(drainingInput) {
        if(state==='login'&&decoded.data.name==='compress') {
          const threshold=decoded.data.params.threshold;
          if(!Number.isInteger(threshold)||threshold< -2147483648||threshold>2147483647||frame?.setCompressionThreshold(threshold<0?null:threshold)!==true)throw new MinecraftConnectionError('invalidTailCompression','尾帧压缩切换未匹配有效阈值。');
          return;
        }
        if(decoded.data.name!=='disconnect'&&!(state==='play'&&decoded.data.name==='kick_disconnect'))return;
        const info=active.inspect();
        const stamp=Object.freeze({revision:info.revision,configurationEpoch:info.configurationEpoch,incomingState:info.incomingState,outgoingState:info.outgoingState,isCurrent:()=>false});
        await track(()=>domain?.reduceTerminal?domain.reduceTerminal(packet,terminalInputScope(state,info.configurationEpoch)):domain?.reduce(packet,stamp));return;
      }
      try{await track(()=>active.receive(packet));}
      catch(error){if(drainingInput&&active.inspect().terminal?.reason==='inputEnded')return;throw error;}
      if(active.inspect().terminal?.reason==='serverDisconnected'||drainingInput)return;
      requireCurrent();maybeReady();
    }
    /** @param {Buffer} bytes */
    function onData(bytes) {if(!closing)frame?.decode(bytes);}
    async function onReadable() {
      const input=socket,decoder=frame;
      if(readingSocket||closing||!input?.read||!decoder)return;
      readingSocket=true;
      try {
        while(!closing){
          const limit=decoder.nextReadSize();
          if(!limit)return;
          const bytes=input.read(Math.min(input.readableLength??0,limit));
          if(bytes===null||!decoder.decode(bytes))return;
          await decoder.idle();
        }
      } catch(error) {if(!closing)fail('framingFailed',error);}
      finally {readingSocket=false;}
    }
    function onEnd() {
      if(closing)return;
      remoteEnding=true;gameRevision++;readyKey='';frame?.endInput();
      announceDisconnect();void close().catch(()=>{});
    }
    function onConnect() {
      if(closing)return;
      void track(()=>{requireCurrent();return /** @type {Lifecycle} */(lifecycle).start();}).then(()=>{
        if(closing)return;startFinished=true;resolveStart();
      },error=>{rejectStart(error);if(!closing)fail('protocolStartFailed',error);});
    }
    /** @param {unknown} owned */
    function setSocket(owned) {
      socket=/** @type {ConnectionSocket} */(owned);
      const on=socket.on;offSocket=socket.off;
      if(typeof on!=='function'||typeof offSocket!=='function'||typeof socket.write!=='function')throw new TypeError('连接Socket缺少收发端口。');
      requireCurrent();
      sender=createOrderedPacketSender({socket,clock,signal:controller.signal,isCurrent,isConnected:()=>connector?.inspect().state==='connected',encode:body=>/** @type {Frame} */(frame).encode(body),onFailure:error=>fail('orderedSendFailed',error)});
      inputListener=typeof socket.read==='function'&&Number.isSafeInteger(socket.readableLength)?['readable',onReadable]:['data',onData];
      Reflect.apply(on,socket,inputListener);requireCurrent();
      Reflect.apply(on,socket,['end',onEnd]);requireCurrent();
      Reflect.apply(on,socket,['connect',onConnect]);requireCurrent();
    }
    function start() {
      if(started)return startPromise;started=true;
      try {
        requireCurrent();
        lifecycle=createProtocolLifecycle({signal:controller.signal,clock,isCurrent:isProtocolCurrent,endpoint:stableEndpoint,username,clientSettings:stableSettings,sendPacket:sendControl,
          setCompressionThreshold:threshold=>sender?.reviseFormat(()=>frame?.setCompressionThreshold(threshold)===true)??false,
          onConfiguration:event=>{if(sessionPort.beginConfiguration(event)===null)throw new MinecraftConnectionError('staleConfigurationTransition','配置转换不属于当前会话连接。');const result=domain?.beginConfiguration(event);if(result!==true){if(thenable(result))void Promise.resolve(result).catch(()=>{});throw new MinecraftConnectionError('configurationResetFailed','领域配置必须同步完成资格撤销。');}requireCurrent();if(sessionPort.read()===null)throw new MinecraftConnectionError('staleConfigurationScope','领域重置后会话范围与当前协议配置不一致。');},
          onPacket:async(packet,stamp)=>{
            if(lifecycle?.inspect().terminal?.reason==='serverDisconnected') {
              gameRevision++;readyKey='';
              const terminalScope=terminalInputScope(packet.state,stamp.configurationEpoch);
              try{const reduction=domain?.reduceTerminal?domain.reduceTerminal(packet,terminalScope):domain?.reduce(packet,stamp);announceDisconnect();void close().catch(()=>{});await reduction;}
              finally{announceDisconnect();void close().catch(()=>{});}
              return;
            }
            requireCurrent();
            if(packet.state==='play'&&packet.data.name==='position')return reducePosition(packet,stamp);
            if(packet.state==='play'&&packet.data.name==='entity_metadata'){
              if(metadataPositionGuard!==null)throw new MinecraftConnectionError('nestedMetadataPosition','玩家metadata位置归约不能重入。');
              const guard=()=>stamp.isCurrent()&&isCurrent();metadataPositionGuard=guard;
              try{const result=await domain?.reduce(packet,stamp);requireProtocolCurrent();return result;}finally{if(metadataPositionGuard===guard)metadataPositionGuard=null;}
            }
            const result=await domain?.reduce(packet,stamp);requireProtocolCurrent();return result;
          },
          getChunkRate,onError:error=>fail('protocolFailed',error)});
        requireCurrent();
        domain=createDomain({context,sessionEpoch,initialDimensionEpoch:options.initialDimensionEpoch,initialExecutionGeneration:options.initialExecutionGeneration,sessionPort});
        if(!domain||['beginConfiguration','reduce','synchronization','close'].some(name=>typeof /** @type {any} */(domain)[name]!=='function'))throw new TypeError('连接领域端口不完整。');
        requireCurrent();
        frame=createFrameTransport({clock,packetTimeoutMs:packetTimeoutMs??replyTimeoutMs,onPacket:receive,onError:(error,snapshot)=>fail('framingFailed',error,snapshot)});
        requireCurrent();
        if(createGameGuard){
          gameGuard=createGameGuard(intent=>{if(!binding||binding.intent!==intent)throw new MinecraftConnectionError('unboundGameWrite','游戏写入未绑定当前队头的同步提交。');return binding.writeNow();});
          requireCurrent();
        }
        connector=createSocketConnector({context,host:stableEndpoint.host,port:stableEndpoint.port,cleanupTimeoutMs,isCurrent,lookup,createSocket,onFailure:(reason,error)=>fail(reason,error),onDisconnected:()=>{if(closing)announceDisconnect();else onEnd();}});
        requireCurrent();const receipt=connector.connect({setSocket});
        if(receipt.status!=='accepted')throw new MinecraftConnectionError('connectionRejected','连接端口未接受启动请求。',receipt);
      }catch(error){rejectStart(error);fail('connectionStartFailed',error);}
      return startPromise;
    }
    /** @param {EffectIntent} intent @param {ActionContext} actionContext @param {object} lease @param {ConstructionClaim} [claim] */
    async function sendGame(intent,actionContext,lease,claim) {
      requireCurrent();
      const protocol=lifecycle?.inspect();const current=sessionSnapshot();
      if(correctionBarrier!==null||!gameGuard||!encodeEffect||!sender||!protocol||current.state!=='ready'||protocol.incomingState!=='play'||protocol.outgoingState!=='play')throw new MinecraftConnectionError('gameNotReady','当前连接尚未完成游戏同步。');
      const revision=gameRevision;
      const packet=encodeEffect(intent,actionContext);requireCurrent();
      const body=boundary('play','toServer').encode(packet);
      const guard=gameGuard;
      return sender.enqueue(body,{signal:actionContext.signal,deadlineMonoMs:actionContext.deadlineMonoMs,commit:writeNow=>{
        requireCurrent();const latest=lifecycle?.inspect();
        if(correctionBarrier!==null||revision!==gameRevision||latest?.incomingState!=='play'||latest.outgoingState!=='play')throw new MinecraftConnectionError('staleGameConfiguration','游戏请求所属配置资格已失效。');
        binding={intent,writeNow};
        try{const receipt=guard.sendPort.commit(intent,actionContext,lease,claim);if(receipt.status!=='accepted')throw new OrderedPacketSenderError('gameCommitRejected','游戏效果未完成同步提交。',receipt);return receipt;}
        finally{binding=null;}
      }});
    }
    /** 库存归还使用独立清理资格，复用当前连接FIFO和同一同步写端。
     * @param {EffectIntent} intent @param {CleanupContext} cleanup @param {object} claim */
    async function sendCleanupReturn(intent,cleanup,claim) {
      requireCurrent();
      const protocol=lifecycle?.inspect();
      if(correctionBarrier!==null||!gameGuard?.cleanupPort||!encodeCleanupEffect||!sender||sessionSnapshot().state!=='ready'||
          protocol?.incomingState!=='play'||protocol.outgoingState!=='play')throw new MinecraftConnectionError('cleanupNotReady','当前连接不能归还库存光标。');
      const revision=gameRevision,guard=gameGuard.cleanupPort;
      const body=boundary('play','toServer').encode(encodeCleanupEffect(intent,cleanup));requireCurrent();
      return sender.enqueue(body,{signal:cleanup.signal,deadlineMonoMs:cleanup.cleanupDeadlineMonoMs,commit:writeNow=>{
        requireCurrent();const latest=lifecycle?.inspect();
        if(correctionBarrier!==null||revision!==gameRevision||latest?.incomingState!=='play'||latest.outgoingState!=='play')throw new MinecraftConnectionError('staleGameConfiguration','库存归还所属配置资格已失效。');
        binding={intent,writeNow};
        try {const receipt=guard.commit(intent,cleanup,claim);if(receipt.status!=='accepted')throw new OrderedPacketSenderError('cleanupCommitRejected','库存归还未完成同步提交。',receipt);return receipt;}
        finally {binding=null;}
      }});
    }
    /** 物理移动与疾跑/潜行动作经同一连接FIFO顺序发送；普通移动无位置ACK，不记入效果账本。 @param {unknown} token */
    async function sendMotion(token) {
      if(closing||correctionBarrier!==null||!motionSamples||!sender)return Object.freeze({status:/** @type {const} */('dropped'),reason:'notReady'});
      const protocol=lifecycle?.inspect(),session=sessionSnapshot();
      if(!protocol||session.state!=='ready'||protocol.incomingState!=='play'||protocol.outgoingState!=='play')return Object.freeze({status:/** @type {const} */('dropped'),reason:'notReady'});
      const submission=motionSamples.read(token);
      if(!submission)return Object.freeze({status:/** @type {const} */('dropped'),reason:'staleSample'});
      const revision=gameRevision,toServer=boundary('play','toServer'),activeSender=sender;
      const bodies=submission.packets.map(packet=>toServer.encode(packet));
      const packetNames = Object.freeze(submission.packets.map(packet => packet.name));
      let sent = 0;
      for (const body of bodies) {
        try {
          await activeSender.enqueue(body, { signal: submission.signal, deadlineMonoMs: submission.deadlineMonoMs, commit: writeNow => {
            requireCurrent();
            const latest = lifecycle?.inspect();
            if (correctionBarrier !== null || revision !== gameRevision || latest?.incomingState !== 'play' ||
                latest.outgoingState !== 'play' || !motionSamples.read(token)) {
              throw new OrderedPacketSenderError('staleMotionSample', '移动样本发送资格已失效。');
            }
            return motionSamples.commit(token, writeNow);
          } });
          sent++;
        } catch (error) {
          if (error instanceof OrderedPacketSenderError &&
              ['cancelled', 'expired', 'commitRejected', 'closed', 'queueBudget', 'staleMotionSample', 'writeUncertain'].includes(error.code)) {
            return Object.freeze({ status: /** @type {const} */ ('dropped'), reason: error.code, packets: sent, packetNames });
          }
          return Object.freeze({ status: /** @type {const} */ ('dropped'), reason: 'sendFailed', packets: sent, packetNames });
        }
      }
      return Object.freeze({ status: /** @type {const} */ ('sent'), packets: sent, packetNames });
    }
    /** @param {()=>unknown} operation */
    function attempt(operation) {try{return operation();}catch(error){closeIssues.push(error);return undefined;}}
    /** @param {()=>unknown} operation */
    function attemptSync(operation) {
      const result=attempt(operation);
      try{if(thenable(result)){void Promise.resolve(result).catch(()=>{});throw new MinecraftConnectionError('asynchronousCleanup','连接清理端口必须同步完成。');}}
      catch(error){closeIssues.push(error);}
    }
    /** @param {[string,(...args:any[])=>void]} listener */
    function detachSocketListener(listener) {
      if(!socket||!offSocket)return;
      const released=Reflect.apply(offSocket,socket,listener);
      if(thenable(released)){
        void Promise.resolve(released).catch(()=>{});
        throw new MinecraftConnectionError('asynchronousSocketDetach','Socket监听必须同步释放。');
      }
    }
    function discardSocketInput() {
      const input=socket,listener=inputListener;
      if(!input||listener?.[0]!=='readable'||remoteEnding)return;
      attemptSync(()=>{
        detachSocketListener(listener);
        inputListener=null;
        // 协议资格已撤销，读完剩余流才能收到对端 FIN。
        if(typeof input.resume==='function')return input.resume();
        inputListener=['data',onData];
        return Reflect.apply(input.on,input,inputListener);
      });
    }
    function stopLogical() {
      drainingInput=false;
      attemptSync(()=>lifecycle?.close('connectionClosing'));
      attemptSync(()=>sender?.stop('connectionClosing'));
      attemptSync(()=>frame?.cancel('connectionClosing'));
      controller.abort('connectionClosing');binding=null;
      discardSocketInput();
    }
    /** @param {number} deadlineMonoMs */
    async function finishClose(deadlineMonoMs) {
      await Promise.resolve();
      const timingController=new AbortController();
      const cleanup=(async()=>{
        if(drainingInput)try{await frame?.idle();}finally{stopLogical();}
        const ownedConnector=connector;const ownedSender=sender;const ownedFrame=frame;const ownedDomain=domain;
        /** @type {Promise<unknown>[]} */const waits=[];
        /** @param {()=>unknown} operation */
        function addWait(operation){try{waits.push(Promise.resolve(operation()));}catch(error){closeIssues.push(error);}}
        if(ownedConnector)addWait(()=>ownedConnector.close(deadlineMonoMs).then(result=>{if(result.status!=='closed'||!result.socketClosed)throw new MinecraftConnectionError('socketCloseIncomplete','Socket未在期限内确认关闭。',result);}));
        if(ownedSender)addWait(()=>ownedSender.settle(deadlineMonoMs));
        if(ownedFrame){addWait(()=>ownedFrame.idle());addWait(()=>ownedFrame.waitForNativeJobs(deadlineMonoMs));}
        if(ownedDomain)addWait(()=>Promise.resolve(ownedDomain.close(deadlineMonoMs)).then(result=>{if(result!==true)throw new MinecraftConnectionError('domainCloseIncomplete','领域资源未确认释放。');}));
        waits.push(Promise.allSettled([...protocolWork]));
        const results=await Promise.allSettled(waits);
        for(const result of results)if(result.status==='rejected')closeIssues.push(result.reason);
        const connection=connector?.inspect();
        if(connection&&(connection.state!=='closed'||connection.socketCreated&&!connection.socketClosed||connection.pendingConnectWork!==0))closeIssues.push(new MinecraftConnectionError('socketCloseIncomplete','连接资源尚未实际回收。',connection));
        if(sender){const state=sender.inspect();if(state.encodingCount||state.pendingWriteCount||state.processing||state.scheduled||state.cleanupErrorCount)closeIssues.push(new MinecraftConnectionError('senderCloseIncomplete','发送资源尚未实际回收。',state));}
        if(frame&&frame.inspect().nativeJobs!==0)closeIssues.push(new MinecraftConnectionError('nativeCloseIncomplete','原生消息帧作业尚未回收。'));
        if(protocolWork.size)closeIssues.push(new MinecraftConnectionError('protocolWorkIncomplete','当前协议处理仍未收敛。'));
        for(const port of boundaries.values()){const disposed=attempt(()=>port.dispose());if(!disposed||/** @type {any} */(disposed).requestsComplete!==true||/** @type {any} */(disposed).failedPorts?.length!==0)closeIssues.push(new MinecraftConnectionError('boundaryCloseIncomplete','包体端口未确认完整释放。'));}
        /** @type {[string,(...args:any[])=>void][]} */const listeners=[['end',onEnd],['connect',onConnect]];
        if(inputListener)listeners.unshift(inputListener);
        for(const listener of listeners)attemptSync(()=>detachSocketListener(listener));
        if(closeIssues.length)throw new MinecraftConnectionError('connectionCloseFailed','Minecraft连接收尾未完整确认。',Object.freeze([...closeIssues]));
        return {kind:'complete'};
      })();
      /** @type {Promise<{kind:string,error?:unknown}>} */
      let timer;
      try{timer=now()>=deadlineMonoMs?Promise.resolve({kind:'timeout'}):clock.waitUntil(deadlineMonoMs,timingController.signal).then(()=>({kind:'timeout'}),error=>({kind:'timerError',error}));}
      catch(error){timer=Promise.resolve({kind:'timerError',error});}
      let outcome;
      try{outcome=await Promise.race([cleanup,timer]);}
      finally{
        stopLogical();timingController.abort('cleanupFinished');
        const timerResult=await timer;
        if(timerResult.kind==='timerError'&&!(timerResult.error instanceof Error&&timerResult.error.name==='AbortError'))throw new MinecraftConnectionError('connectionCloseTimerFailed','连接收尾计时器未完整释放。',timerResult.error);
      }
      if(outcome.kind!=='complete'||now()>=deadlineMonoMs)throw new MinecraftConnectionError('connectionCloseExpired','Minecraft连接未在首清理期限内完成收尾。',outcome);
      closed=true;announceDisconnect();
    }
    /** @param {number} [requestedDeadline] @returns {Promise<void>} */
    function close(requestedDeadline) {
      if(closingPromise)return closingPromise;
      if(requestedDeadline!==undefined&&(!Number.isFinite(requestedDeadline)||requestedDeadline<0))return Promise.reject(new TypeError('连接关闭需要有限的绝对期限。'));
      closing=true;drainingInput=remoteEnding&&frame!==null;
      let resolve=()=>{};/** @type {(error:unknown)=>void} */let reject=()=>{};
      closingPromise=new Promise(/** @param {(value?:void)=>void} done */(done,failed)=>{resolve=done;reject=failed;});
      let deadlineMonoMs;
      try{deadlineMonoMs=closeDeadlineMonoMs??requestedDeadline??options.getCleanupDeadlineMonoMs?.()??(now()+cleanupTimeoutMs);if(!Number.isFinite(deadlineMonoMs)||deadlineMonoMs<0)throw new TypeError('连接关闭需要有限的绝对期限。');}
      catch(error){closeIssues.push(error);deadlineMonoMs=0;}
      closeDeadlineMonoMs=deadlineMonoMs;
      if(!startFinished)rejectStart(new MinecraftConnectionError('connectionClosing','当前连接正在关闭。'));
      attemptSync(()=>original.signal.removeEventListener('abort',onAbort));
      if(drainingInput)attemptSync(()=>lifecycle?.close('inputEnded'));
      attemptSync(()=>sender?.stop('connectionClosing'));
      const requested=attempt(()=>connector?.close(deadlineMonoMs));
      if(thenable(requested))void Promise.resolve(requested).catch(()=>{});
      if(!drainingInput)stopLogical();
      void finishClose(deadlineMonoMs).then(resolve,reject);
      return closingPromise;
    }
    function onAbort() {
      if(closingPromise||remoteEnding){void close().catch(()=>{});return;}
      let deadline;
      try{deadline=options.getCleanupDeadlineMonoMs?.();}catch{void close().catch(()=>{});return;}
      if(options.deferCloseOnAbort===true&&deadline!==null&&deadline!==undefined&&Number.isFinite(deadline)&&deadline>=0) {
        closing=true;closeDeadlineMonoMs=deadline;gameRevision++;readyKey='';
        attemptSync(()=>connector?.revoke());
        attemptSync(()=>lifecycle?.close('sessionClosing'));
        attemptSync(()=>sender?.stop('sessionClosing'));
        attemptSync(()=>frame?.cancel('sessionClosing'));
        discardSocketInput();
        return;
      }
      void close().catch(()=>{});
    }
    if(original.signal.aborted)onAbort();else original.signal.addEventListener('abort',onAbort,{once:true});
    return Object.freeze({start,close,inspect,requestRespawn,get gamePort(){return gameGuard?Object.freeze({issuerPort:gameGuard.issuerPort,transactionPort:gameGuard.transactionPort,send:sendGame,
      ...(encodeCleanupEffect?{sendCleanupReturn}:{})}):null;},
      get motionPort(){return motionSamples?Object.freeze({send:sendMotion}):null;}});
  }
  return Object.freeze({createConnection});
}
