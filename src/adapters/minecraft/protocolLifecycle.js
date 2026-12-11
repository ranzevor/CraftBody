import { createHash } from 'node:crypto';
import { Buffer } from 'node:buffer';
import { types } from 'node:util';
import { readDataRecord } from '../../contracts/data-record.js';

/** @typedef {'handshaking'|'login'|'configuration'|'play'} ProtocolState */
/** @typedef {{state:ProtocolState,name:string,params:Record<string,any>}} OutgoingPacket */
/** @typedef {{state:ProtocolState,direction:'toClient',data:{name:string,params:Record<string,any>}}} IncomingPacket */
/** @typedef {Readonly<{revision:number,configurationEpoch:number,incomingState:ProtocolState,outgoingState:ProtocolState,isCurrent:()=>boolean}>} PacketStamp */
/** @typedef {{locale:string,viewDistance:number,chatFlags:number,chatColors:boolean,skinParts:number,mainHand:number,enableTextFiltering:boolean,enableServerListing:boolean}} ClientSettings */
/** @typedef {{startedMonoMs:number,received:number}} ChunkBatch */
/** @typedef {import('../../contracts/player-position.js').PositionCorrectionReply} PositionReply */

/** @type {WeakMap<object,{packet:IncomingPacket,sequence:number,active:boolean}>} */const packetReceipts=new WeakMap();
/** 只在真实onPacket归约期间有效；普通stamp、复制及另一包不能自签来源。
 * @param {IncomingPacket} packet @param {PacketStamp} stamp */
export function requireProtocolPacketReceipt(packet,stamp){
 if(!stamp||typeof stamp!=='object'||types.isProxy(stamp))throw new ProtocolLifecycleError('foreignPacketStamp','库存来源需要实际接收stamp。');
 const receipt=packetReceipts.get(stamp);
 if(!receipt||!receipt.active||receipt.packet!==packet||stamp.isCurrent()!==true)throw new ProtocolLifecycleError('foreignPacketStamp','接收stamp不属于当前活动包。');
 return Object.freeze({sequence:receipt.sequence,configurationEpoch:stamp.configurationEpoch,incomingState:stamp.incomingState});
}

export class ProtocolLifecycleError extends Error {
  /** @param {string} code @param {string} message @param {unknown} [cause] */
  constructor(code,message,cause) {super(message,{cause});this.name='ProtocolLifecycleError';this.code=code;}
}

/** @param {string} username */
export function offlinePlayerUuid(username) {
  if(typeof username!=='string'||!/^[A-Za-z0-9_]{3,16}$/.test(username))throw new TypeError('离线游戏身份必须为3至16位玩家名称。');
  const hash=createHash('md5').update('OfflinePlayer:'+username,'utf8').digest();
  hash[6]=(hash[6]&15)|48;hash[8]=(hash[8]&63)|128;
  const hex=hash.toString('hex');
  return `${hex.slice(0,8)}-${hex.slice(8,12)}-${hex.slice(12,16)}-${hex.slice(16,20)}-${hex.slice(20)}`;
}

/** @param {ClientSettings} settings */
function settingsSnapshot(settings) {
  const names=['locale','viewDistance','chatFlags','chatColors','skinParts','mainHand','enableTextFiltering','enableServerListing'];
  if(!settings||types.isProxy(settings)||Object.getPrototypeOf(settings)!==Object.prototype||Reflect.ownKeys(settings).some(key=>!names.includes(/** @type {string} */(key))))throw new TypeError('客户端设置必须为明确字段的普通对象。');
  /** @type {Record<string,unknown>} */const values={};
  for(const name of names){const field=Object.getOwnPropertyDescriptor(settings,name);if(!field||!Object.hasOwn(field,'value'))throw new TypeError('客户端设置必须包含完整数据字段。');values[name]=field.value;}
  const snapshot=/** @type {ClientSettings} */(/** @type {unknown} */(values));
  if(typeof snapshot.locale!=='string'||snapshot.locale.length<1||snapshot.locale.length>16||!Number.isInteger(snapshot.viewDistance)||snapshot.viewDistance<1||snapshot.viewDistance>32||![0,1,2].includes(snapshot.chatFlags)||!Number.isInteger(snapshot.skinParts)||snapshot.skinParts<0||snapshot.skinParts>255||![0,1].includes(snapshot.mainHand)||!['chatColors','enableTextFiltering','enableServerListing'].every(key=>typeof snapshot[/** @type {keyof ClientSettings} */(key)]==='boolean'))throw new TypeError('客户端设置的语言、视距、聊天、外观或手部字段无效。');
  return Object.freeze(snapshot);
}

/** @param {{host:string,port:number}} endpoint */
function endpointSnapshot(endpoint) {
  if(!endpoint||types.isProxy(endpoint)||Object.getPrototypeOf(endpoint)!==Object.prototype)throw new TypeError('协议端点必须为普通数据对象。');
  const hostField=Object.getOwnPropertyDescriptor(endpoint,'host');
  const portField=Object.getOwnPropertyDescriptor(endpoint,'port');
  if(!hostField||!portField||!Object.hasOwn(hostField,'value')||!Object.hasOwn(portField,'value'))throw new TypeError('协议端点必须包含主机与端口数据字段。');
  const host=hostField.value;const port=portField.value;
  if(typeof host!=='string'||!host.length||host!==host.trim()||Buffer.byteLength(host,'utf8')>255||!Number.isInteger(port)||port<1||port>65535)throw new TypeError('协议端点的主机或端口无效。');
  return Object.freeze({host,port});
}

/**
 * 仅持有协议控制回复；游戏同步和动作写入由领域端口完成。
 * sendPacket 必须在实际同步写入前调用 guard，并在已接受写入后完成。
 * onConfiguration 同步阻断旧游戏资格并建立新配置代次；onPacket 不等待未来入站包。
 * @param {{signal:AbortSignal,clock:import('../../contracts/kernel.js').ClockPort,isCurrent:()=>boolean,endpoint:{host:string,port:number},username:string,clientSettings:ClientSettings,sendPacket:(packet:Readonly<OutgoingPacket>,guard:()=>boolean)=>void|Promise<void>,setCompressionThreshold:(threshold:number|null)=>boolean,onConfiguration:(event:Readonly<{configurationEpoch:number,initial:boolean}>)=>void,onPacket:(packet:IncomingPacket,stamp:PacketStamp)=>void|PositionReply|Promise<void|PositionReply>,getChunkRate:(batch:Readonly<{batchSize:number,elapsedMs:number}>)=>number,onError:(error:ProtocolLifecycleError)=>unknown}} options
 */
export function createProtocolLifecycle({signal,clock,isCurrent,endpoint,username,clientSettings,sendPacket,setCompressionThreshold,onConfiguration,onPacket,getChunkRate,onError}) {
  const uuid=offlinePlayerUuid(username);
  const settings=settingsSnapshot(clientSettings);
  const {host,port}=endpointSnapshot(endpoint);
  if(!(signal instanceof AbortSignal)||!clock||typeof clock.nowMonoMs!=='function'||[isCurrent,sendPacket,setCompressionThreshold,onConfiguration,onPacket,getChunkRate,onError].some(port=>typeof port!=='function'))throw new TypeError('协议生命周期需要有效身份、端点与控制端口。');
  /** @type {ProtocolState} */let incomingState='handshaking';
  /** @type {ProtocolState} */let outgoingState='handshaking';
  let revision=0;
  let configurationEpoch=0;
  let publishedSequence=0;
  let started=false;
  let busy=false;
  let lastNow=-Infinity;
  /** @type {ChunkBatch|null} */let batch=null;
  /** @type {Readonly<{status:'closed'|'failed',reason:string,error:ProtocolLifecycleError|null}>|null} */let terminal=null;

  function snapshot() {return Object.freeze({incomingState,outgoingState,revision,configurationEpoch,started,busy,batchActive:batch!==null,terminal});}
  let lastSnapshot=snapshot();
  function inspect() {
    if(lastSnapshot.revision!==revision||lastSnapshot.started!==started||lastSnapshot.busy!==busy||lastSnapshot.batchActive!==(batch!==null))lastSnapshot=snapshot();
    return lastSnapshot;
  }
  function externalCurrent() {
    if(terminal||signal.aborted)return false;
    try{
      const accepted=/** @type {unknown} */(isCurrent());
      if(accepted&&typeof /** @type {any} */(accepted).then==='function'){void Promise.resolve(accepted).catch(()=>{});return false;}
      return accepted===true&&!terminal&&!signal.aborted;
    }catch{return false;}
  }
  /** @param {string} [reason] */
  function close(reason='closed') {
    if(terminal)return terminal;
    terminal=Object.freeze({status:'closed',reason,error:null});revision++;batch=null;
    signal.removeEventListener('abort',onAbort);
    return terminal;
  }
  function onAbort(){close('cancelled');}
  /** @param {string} code @param {string} message @param {unknown} [cause] @returns {never} */
  function fail(code,message,cause) {
    const error=new ProtocolLifecycleError(code,message,cause);
    if(!terminal){terminal=Object.freeze({status:'failed',reason:code,error});revision++;batch=null;signal.removeEventListener('abort',onAbort);try{Promise.resolve(onError(error)).catch(()=>{});}catch{}}
    throw error;
  }
  function current() {
    if(terminal)throw new ProtocolLifecycleError('closed','协议生命周期已经结束。',terminal.error);
    const accepted=externalCurrent();
    if(terminal)throw new ProtocolLifecycleError('closed','连接资格核验期间协议生命周期已结束。',inspect().terminal?.error);
    if(!accepted){close('staleConnection');throw new ProtocolLifecycleError('staleConnection','当前连接资格已经失效。');}
  }
  function now() {
    current();const value=clock.nowMonoMs();current();
    if(!Number.isFinite(value)||value<0||value<lastNow)fail('invalidClock','协议计时必须为非负且不倒退的单调时刻。');
    lastNow=value;return value;
  }
  function stamp() {
    const capturedRevision=revision;
    const state=incomingState;
    const sending=outgoingState;
    return Object.freeze({revision:capturedRevision,configurationEpoch,incomingState:state,outgoingState:sending,isCurrent:()=>{
      if(terminal||revision!==capturedRevision||incomingState!==state||outgoingState!==sending)return false;
      const accepted=externalCurrent();
      return accepted&&!terminal&&!signal.aborted&&revision===capturedRevision&&incomingState===state&&outgoingState===sending;
    }});
  }
  /** @param {ProtocolState} state @param {string} name @param {Record<string,any>} params @param {()=>boolean} [replyGuard] */
  async function send(state,name,params={},replyGuard=()=>true) {
    current();
    if(state!==outgoingState)fail('wrongSendState','控制回复与当前发送状态不匹配。');
    const captured=stamp();
    let guardUsed=false;
    const qualifiedReply=()=>{const accepted=/** @type {unknown} */(replyGuard());if(accepted&&(typeof accepted==='object'||typeof accepted==='function')&&typeof /** @type {any} */(accepted).then==='function'){void Promise.resolve(accepted).catch(()=>{});return false;}return accepted===true;};
    const guard=()=>{guardUsed=true;return captured.isCurrent()&&qualifiedReply()&&captured.isCurrent();};
    try{await sendPacket(Object.freeze({state,name,params}),guard);}catch(error){if(terminal)throw new ProtocolLifecycleError('closed','控制回复期间连接已结束。',error);fail('sendFailed','协议控制回复未完成。',error);}
    current();
    if(!guardUsed)fail('unguardedReply','控制回复未执行最后发送资格检查。');
    if(!qualifiedReply()||!captured.isCurrent())fail('staleReply','控制回复期间协议或校正资格发生变化。');
  }
  /** @param {ProtocolState} incoming @param {ProtocolState} outgoing */
  function states(incoming,outgoing) {current();incomingState=incoming;outgoingState=outgoing;revision++;}
  /** @param {IncomingPacket} packet */
  async function publish(packet) {
    current();const captured=stamp();
    if(publishedSequence===Number.MAX_SAFE_INTEGER)fail('receiveSequenceExhausted','接收线序已耗尽。');
    const receipt={packet,sequence:++publishedSequence,active:true};packetReceipts.set(captured,receipt);
    let result;
    try{result=await onPacket(packet,captured);}catch(error){if(terminal)throw new ProtocolLifecycleError('closed','包归约期间连接已结束。',error);fail('packetHandlerFailed','游戏协议包未完成领域处理。',error);}finally{receipt.active=false;}
    current();if(!captured.isCurrent())fail('stalePacket','包处理期间协议资格发生变化。');
    return result;
  }
  /** @param {unknown} result @param {number} teleportId @returns {PositionReply} */
  function positionReply(result,teleportId) {
    try {
      const reply=readDataRecord(result,['teleportId','position','isCurrent','complete']);
      if(reply.teleportId!==teleportId||typeof reply.isCurrent!=='function'||typeof reply.complete!=='function')throw new TypeError('校正回复未绑定当前指令。');
      const values=readDataRecord(reply.position,['x','y','z','yaw','pitch','onGround']);
      if(['x','y','z','yaw','pitch'].some(key=>typeof values[key]!=='number'||!Number.isFinite(values[key]))||!Object.is(Math.fround(/** @type {number} */(values.yaw)),values.yaw)||!Object.is(Math.fround(/** @type {number} */(values.pitch)),values.pitch)||values.onGround!==false)throw new TypeError('校正回复缺少已应用的PosRot。');
      const position=Object.freeze(/** @type {PositionReply['position']} */(/** @type {unknown} */(values)));
      return Object.freeze({teleportId,position,isCurrent:/** @type {()=>boolean} */(reply.isCurrent),complete:/** @type {()=>true} */(reply.complete)});
    }catch(error){fail('invalidPositionReply','位置归约必须提供与本条指令绑定的完整回复。',error);}
  }
  /** @param {ProtocolState} previous */
  async function configure(previous) {
    current();revision++;configurationEpoch++;batch=null;
    try{
      const result=/** @type {unknown} */(onConfiguration(Object.freeze({configurationEpoch,initial:configurationEpoch===1})));
      if(result&&typeof /** @type {any} */(result).then==='function'){void Promise.resolve(result).catch(()=>{});fail('asyncConfiguration','配置重入的旧资格阻断必须同步完成。');}
    }catch(error){if(error instanceof ProtocolLifecycleError&&terminal)throw error;fail('configurationHandlerFailed','配置同步重置失败。',error);}
    current();states('configuration',previous);
    await send(previous,previous==='login'?'login_acknowledged':'configuration_acknowledged');
    states('configuration','configuration');
    await send('configuration','settings',settings);
  }
  /** @param {()=>Promise<void>} work */
  async function exclusive(work) {
    current();if(busy)fail('concurrentInput','协议生命周期必须按线序处理输入与阶段控制。');
    busy=true;
    try{await work();}catch(error){
      if(error instanceof ProtocolLifecycleError&&terminal)throw error;
      if(terminal)throw new ProtocolLifecycleError('closed','协议处理期间连接已结束。',error);
      fail('lifecycleFailed','协议控制端口执行失败。',error);
    }finally{busy=false;}
  }
  async function start() {
    if(started)throw new ProtocolLifecycleError('alreadyStarted','协议握手已经开始。');
    return exclusive(async()=>{
      started=true;
      await send('handshaking','set_protocol',{protocolVersion:767,serverHost:host,serverPort:port,nextState:2});
      states('login','login');
      await send('login','login_start',{username,playerUUID:uuid});
    });
  }
  /** @param {IncomingPacket} packet */
  async function receive(packet) {
    return exclusive(async()=>{
      if(!started||incomingState==='handshaking')fail('notStarted','登录开始前不能处理服务端包。');
      if(!packet||packet.state!==incomingState||packet.direction!=='toClient'||typeof packet.data?.name!=='string'||!packet.data.params||typeof packet.data.params!=='object'||Array.isArray(packet.data.params))fail('wrongReceiveState','入站包没有匹配当前状态及方向的严格边界结果。');
      const {name,params}=packet.data;
      const state=incomingState;
      if(name==='disconnect'||state==='play'&&name==='kick_disconnect') {
        close('serverDisconnected');
        try{await onPacket(packet,stamp());}catch(error){throw new ProtocolLifecycleError('disconnectHandlerFailed','断开理由未完成领域处理。',error);}
        return;
      }
      if(name==='cookie_request') {if(typeof params.cookie!=='string')fail('invalidCookie','Cookie请求缺少命名键。');await send(outgoingState,'cookie_response',{key:params.cookie,value:undefined});return;}
      if(state==='login') {
        if(name==='compress') {
          const threshold=params.threshold;
          if(!Number.isInteger(threshold)||threshold< -2147483648||threshold>2147483647)fail('invalidCompression','服务端压缩阈值必须为signed32整数。');
          const accepted=/** @type {unknown} */(setCompressionThreshold(threshold<0?null:threshold));
          if(accepted!==true){if(accepted&&typeof /** @type {any} */(accepted).then==='function')void Promise.resolve(accepted).catch(()=>{});fail('compressionRejected','消息流没有同步接受服务端压缩设置。');}
          current();return;
        }
        if(name==='encryption_begin')fail('authenticationRequired','离线协议端口不能完成服务端要求的加密登录。');
        if(name==='login_plugin_request') {await send('login','login_plugin_response',{messageId:params.messageId,data:undefined});return;}
        if(name==='success') {
          if(params.username!==username||typeof params.uuid!=='string'||!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(params.uuid))fail('identityMismatch','登录成功包没有匹配当前玩家身份。');
          await publish(packet);await configure('login');return;
        }
        fail('unexpectedLoginPacket','登录阶段收到未处理的控制包。');
      }
      if(name==='keep_alive') {if(typeof params.keepAliveId!=='bigint'||BigInt.asIntN(64,params.keepAliveId)!==params.keepAliveId)fail('invalidKeepAlive','保活标识必须为完整signed64整数。');await send(outgoingState,'keep_alive',{keepAliveId:params.keepAliveId});return;}
      if(name==='ping') {await send(outgoingState,'pong',{id:params.id});return;}
      if(state==='configuration') {
        if(name==='select_known_packs') {await send('configuration','select_known_packs',{packs:[]});return;}
        if(name==='finish_configuration') {
          await publish(packet);states('play','configuration');
          await send('configuration','finish_configuration');states('play','play');return;
        }
        await publish(packet);return;
      }
      if(name==='start_configuration') {await configure('play');return;}
      if(name==='position') {
        const teleportId=params.teleportId;
        if(!Number.isInteger(teleportId)||teleportId< -2147483648||teleportId>2147483647)fail('invalidTeleportId','位置确认编号需要完整signed32整数。');
        const reply=positionReply(await publish(packet),teleportId);
        await send('play','teleport_confirm',{teleportId},reply.isCurrent);
        await send('play','position_look',reply.position,reply.isCurrent);
        let completed;
        try{completed=/** @type {unknown} */(reply.complete());}catch(error){fail('positionReplyCompletionFailed','本条位置回复未完成领域收敛。',error);}
        if(completed!==true){if(completed&&(typeof completed==='object'||typeof completed==='function')&&typeof /** @type {any} */(completed).then==='function')void Promise.resolve(completed).catch(()=>{});fail('positionReplyCompletionFailed','位置回复收敛必须同步完成。');}
        current();return;
      }
      if(name==='chunk_batch_start') {
        if(batch)fail('nestedChunkBatch','上一批区块尚未结束。');
        batch={startedMonoMs:now(),received:0};await publish(packet);return;
      }
      if(name==='chunk_batch_finished') {
        if(!batch||!Number.isSafeInteger(params.batchSize)||params.batchSize<0||params.batchSize!==batch.received)fail('invalidChunkBatch','区块批次声明与实际接收数量不一致。');
        const batchSize=params.batchSize;const startedMonoMs=batch.startedMonoMs;
        await publish(packet);
        const details=Object.freeze({batchSize,elapsedMs:now()-startedMonoMs});
        let chunksPerTick;
        try{chunksPerTick=getChunkRate(details);}catch(error){fail('chunkRateFailed','区块批次速率计算失败。',error);}
        if(chunksPerTick&&typeof /** @type {any} */(chunksPerTick).then==='function')void Promise.resolve(chunksPerTick).catch(()=>{});
        if(typeof chunksPerTick!=='number'||!Number.isFinite(chunksPerTick)||Math.fround(chunksPerTick)<Math.fround(0.01)||Math.fround(chunksPerTick)>64)fail('invalidChunkRate','区块批次速率必须可编码为0.01至64之间的有限浮点数。');
        batch=null;await send('play','chunk_batch_received',{chunksPerTick:Math.fround(chunksPerTick)});return;
      }
      await publish(packet);
      if(name==='map_chunk'&&batch)batch.received++;
    });
  }
  if(signal.aborted)close('cancelled');else signal.addEventListener('abort',onAbort,{once:true});
  return Object.freeze({start,receive,close,inspect});
}
