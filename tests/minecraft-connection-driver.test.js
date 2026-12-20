import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter, getEventListeners, once } from 'node:events';
import { createServer } from 'node:net';
import { frameTransportLimits } from '../src/adapters/minecraft/frameTransport.js';
import { deflateSync, inflateSync } from 'node:zlib';
import { createMinecraftConnectionDriver } from '../src/adapters/minecraft/minecraftConnectionDriver.js';
import { createContextFactory } from '../src/application/actionContext.js';
import { createControlArbiter } from '../src/scheduler/controlArbiter.js';
import { createSendGuard } from '../src/sessions/sendGuard.js';
import { createBotSession } from '../src/sessions/botSession.js';
import { createPlayerApplication } from '../src/application/playerTools.js';
import { playerApplicationFixture } from './helpers/playerApplication.js';
import { createPacketBoundary } from '../src/adapters/minecraft/packetBoundary.js';
import { minecraftProtocolData } from '../src/adapters/minecraft/protocolData.js';
import { FakeClock } from './helpers/fakeClock.js';
import { positionReplyFixture } from './helpers/playerPosition.js';
import { playerLogin } from './helpers/playerIdentity.js';
import { createPlayerEntity } from '../src/world/playerEntity.js';
import { createPhysicsContexts } from '../src/physics/physicsContext.js';
import { createPlayerMotionSamples } from '../src/physics/playerMotionSamples.js';

/** @typedef {import('../src/contracts/kernel.js').SessionSnapshot} SessionSnapshot */
/** @typedef {import('../src/adapters/minecraft/protocolLifecycle.js').ProtocolState} ProtocolState */
/** @typedef {import('../src/adapters/minecraft/protocolLifecycle.js').IncomingPacket} IncomingPacket */
/** @typedef {import('../src/adapters/minecraft/protocolLifecycle.js').PacketStamp} PacketStamp */
/** @typedef {Parameters<typeof createMinecraftConnectionDriver>[0]} DriverOptions */
/** @typedef {{state:ProtocolState,name:string,params:Record<string,any>}} NamedPacket */
/** @typedef {{configurationEpoch:number,initial:boolean}} ConfigurationEvent */
/** @typedef {{rules:boolean,world:boolean,player:boolean,position:boolean,inventory:boolean}} SyncFlags */
/** @typedef {{configurationEpoch:number,sessionEpoch:number,dimensionEpoch:number,executionGeneration:number,dimensionRef:string,synchronized:SyncFlags}} DomainSync */
/** @typedef {{state:ProtocolState,direction:'toClient'|'toServer',disposed:boolean,disposals:number,encoded:NamedPacket[],decoded:NamedPacket[]}} BoundaryRecord */
/** @typedef {import('../src/contracts/connection.js').ConnectionSessionScope} ConnectionScope */
/** @typedef {{endpoint?:{host:string,port:number},sessionSnapshot?:(value:SessionSnapshot)=>SessionSnapshot,sessionRead?:(value:ConnectionScope)=>ConnectionScope,sessionRef?:string,autoComplete?:boolean,game?:boolean,cleanup?:boolean,compressionThreshold?:number,deferCloseOnAbort?:boolean,domainReduce?:(packet:IncomingPacket,stamp:PacketStamp)=>unknown,domainClose?:(deadline:number)=>true|Promise<true>,onConfiguration?:(event:ConfigurationEvent)=>void,onCleanupDeadline?:()=>void,failedPorts?:readonly string[],onWrite?:(packet:NamedPacket,socket:ControlledSocket)=>void,motionSamples?:DriverOptions['motionSamples']}} FixtureOptions */
const settings = Object.freeze({locale:'zh_cn',viewDistance:12,chatFlags:0,chatColors:true,skinParts:127,mainHand:1,enableTextFiltering:false,enableServerListing:true});
const allSync = Object.freeze({rules:true,world:true,player:true,position:true,inventory:true});
const noSync = Object.freeze({rules:false,world:false,player:false,position:false,inventory:false});
const steveUuid = '5627dd98-e6be-3c21-b8a8-e92344183641';

/** @template T */
function deferred() {
  /** @type {(value:T)=>void} */ let resolve = () => {};
  const promise = new Promise(/** @param {(value:T)=>void} yes */ yes => {resolve=yes;});
  return {promise,resolve};
}
async function flush() {for(let index=0;index<12;index++)await Promise.resolve();await new Promise(/** @param {(value?:void)=>void} resolve */resolve=>setImmediate(resolve));}
/** @param {number} value */
function varint(value) {const bytes=[];do{const part=value&127;value>>>=7;bytes.push(value?part|128:part);}while(value);return Buffer.from(bytes);}
/** @param {Buffer} bytes @param {number} [offset] */
function readVarint(bytes,offset=0) {let value=0,size=0;do{const part=bytes[offset+size];assert.notEqual(part,undefined);value+=(part&127)*2**(7*size++);if(!(part&128))return {value,size};}while(size<5);throw new Error('夹具收到越界VarInt。');}
/** @param {NamedPacket} packet */
function packetBody(packet) {return Buffer.from(JSON.stringify(packet,(_key,value)=>typeof value==='bigint'?{fixtureSigned64:String(value)}:value));}
/** @param {Buffer} body @returns {NamedPacket} */
function readBody(body) {return JSON.parse(body.toString('utf8'),(_key,value)=>value&&typeof value==='object'&&Object.keys(value).length===1&&typeof value.fixtureSigned64==='string'?BigInt(value.fixtureSigned64):value);}
/** @param {NamedPacket} packet @param {number|null} threshold */
function networkFrame(packet,threshold) {const body=packetBody(packet);const payload=threshold===null?body:body.length<threshold?Buffer.concat([Buffer.from([0]),body]):Buffer.concat([varint(body.length),deflateSync(body)]);return Buffer.concat([varint(payload.length),payload]);}
/** @param {Buffer} bytes @param {number|null} threshold @param {typeof readBody} [decode] */
function readFrame(bytes,threshold,decode=readBody) {const header=readVarint(bytes);assert.equal(bytes.length,header.size+header.value);const payload=bytes.subarray(header.size);if(threshold===null)return decode(payload);const declaration=readVarint(payload),body=payload.subarray(declaration.size);return decode(declaration.value===0?body:inflateSync(body));}

class ControlledSocket extends EventEmitter {
  constructor() {
    super();
    /** @type {{host:string,port:number,family:number}[]} */this.connects=[];
    /** @type {{frame:Buffer,packet:NamedPacket,callback:(error?:Error|null)=>void,completed:boolean}[]} */this.writes=[];
    /** @type {number|null} */this.threshold=null;
    this.decode=readBody;
    /** @type {((packet:NamedPacket,socket:ControlledSocket)=>void)|null} */this.onWrite=null;
    this.autoComplete=true;this.writableResult=true;this.ends=0;this.destroys=0;this.closed=false;
  }
  /** @param {{host:string,port:number,family:number}} address */
  connect(address) {this.connects.push({...address});this.emit('connect');return this;}
  /** @param {Buffer} frame @param {(error?:Error|null)=>void} callback */
  write(frame,callback) {const copy=Buffer.from(frame),record={frame:copy,packet:readFrame(copy,this.threshold,this.decode),callback,completed:false};this.writes.push(record);this.onWrite?.(record.packet,this);this.emit('fixtureWrite');if(this.autoComplete)this.complete(this.writes.length-1);return this.writableResult;}
  /** @param {number} index @param {Error|null} [error] */
  complete(index,error=null) {const record=this.writes[index];assert.ok(record);if(record.completed)return;record.completed=true;record.callback(error);}
  completeAll() {for(let index=0;index<this.writes.length;index++)this.complete(index);}
  end() {this.ends++;this.closePeer();return this;}
  destroy() {this.destroys++;this.closePeer();return this;}
  closePeer() {if(this.closed)return;this.closed=true;this.emit('close');}
  drain() {this.writableResult=true;this.emit('drain');}
  /** @param {ProtocolState} state @param {string} name @param {Record<string,any>} [params] */
  feed(state,name,params={}) {this.emit('data',networkFrame({state,name,params},this.threshold));}
  /** @param {string} name @param {number} [count] */
  waitForWrite(name,count=1) {const present=()=>this.writes.filter(record=>record.packet.name===name).length>=count;if(present())return Promise.resolve();return new Promise(/** @param {(value?:void)=>void} resolve */resolve=>{const listener=()=>{if(!present())return;this.off('fixtureWrite',listener);resolve();};this.on('fixtureWrite',listener);});}
}

/** @param {FixtureOptions} [options] */
function fixture(options={}) {
  const clock=new FakeClock(),controller=new AbortController(),socket=new ControlledSocket();socket.autoComplete=options.autoComplete??true;socket.onWrite=options.onWrite??null;
  const sessionRef=options.sessionRef??'connection-a';
  /** @type {SessionSnapshot} */let snapshot={sessionRef,epoch:1,dimensionEpoch:2,executionGeneration:3,state:'connecting',gameVersion:'1.21.1',dimensionRef:null,isolated:false};
  /** @type {BoundaryRecord[]} */const boundaries=[];
  /** @type {IncomingPacket[]} */const reduced=[];
  /** @type {ConfigurationEvent[]} */const configurations=[];
  /** @type {import('../src/sessions/botSession.js').ReadyEvent[]} */const ready=[];
  /** @type {unknown[]} */const failures=[];
  /** @type {string[]} */const order=[];
  /** @type {Set<()=>void>} */const readyWaiters=new Set();
  /** @type {DomainSync} */const sync={configurationEpoch:0,sessionEpoch:1,dimensionEpoch:2,executionGeneration:3,dimensionRef:'minecraft:overworld',synchronized:{...noSync}};
  const domain={sessionPorts:/** @type {import('../src/contracts/connection.js').ConnectionSessionPort[]} */([]),available:false,created:0,closes:0,closeDeadlines:/** @type {number[]} */([]),closed:false};
  const guardState={revision:1,uncertain:0,guard:/** @type {ReturnType<typeof createSendGuard>|null} */(null),cleanupClaims:new WeakSet()};
  const factory=createContextFactory({sessionRef,botRef:sessionRef,clock,getSnapshot:()=>snapshot,permissions:['interact'],cleanupTimeoutMs:100,settleExecution:async()=>true,
    advanceExecution:()=>{snapshot={...snapshot,executionGeneration:snapshot.executionGeneration+1};},isolate:()=>{snapshot={...snapshot,isolated:true};}});
  const arbiter=createControlArbiter({clock,getSnapshot:()=>snapshot,validateContext:factory.validate,writeFrame:()=>{},settleOwner:async()=>({settled:true}),isolate:()=>{},maxInputDurationMs:1000,cleanupTimeoutMs:100});
  /** @type {DriverOptions} */const driverOptions={
    motionSamples:options.motionSamples,
    endpoint:options.endpoint??{host:'127.0.0.1',port:25565},username:'Steve',clientSettings:settings,getSessionSnapshot:()=>options.sessionSnapshot?options.sessionSnapshot(snapshot):snapshot,getChunkRate:()=>8,onFailure:error=>{failures.push(error);},replyTimeoutMs:500,cleanupTimeoutMs:100,...(options.endpoint?{}:{createSocket:()=>socket}),
    createBoundary:(state,direction)=>{
      if(options.motionSamples&&state==='play'&&direction==='toServer'){
        const wire=createPacketBoundary({state,direction,data:minecraftProtocolData});
        socket.decode=bytes=>({state,...wire.decode(bytes).data});
        return wire;
      }
      const record={state,direction,disposed:false,disposals:0,encoded:/** @type {NamedPacket[]} */([]),decoded:/** @type {NamedPacket[]} */([])};boundaries.push(record);
      return {
        encode:packet=>{assert.equal(record.disposed,false);assert.equal(direction,'toServer');const named={state,name:packet.name,params:packet.params};record.encoded.push(structuredClone(named));return packetBody(named);},
        decode:body=>{assert.equal(record.disposed,false);assert.equal(direction,'toClient');const named=readBody(body);assert.equal(named.state,state);record.decoded.push(named);return {state,direction,data:{name:named.name,params:named.params},packetId:0,metadata:{size:body.length}};},
        dispose:()=>{record.disposed=true;record.disposals++;return {disposed:true,requestsComplete:true,failedPorts:options.failedPorts??[]};},
        inspect:()=>({state,direction,version:'1.21.1',packetCount:0,disposed:record.disposed,failedPorts:record.disposed?options.failedPorts??[]:[]}),
      };
    },
    createDomain:({sessionEpoch,initialDimensionEpoch,initialExecutionGeneration,sessionPort})=>{
      domain.created++;domain.sessionPorts.push(sessionPort);sync.sessionEpoch=sessionEpoch;sync.dimensionEpoch=initialDimensionEpoch;sync.executionGeneration=initialExecutionGeneration;
      return {
        beginConfiguration:event=>{const scope=sessionPort.read();if(scope){sync.dimensionEpoch=scope.dimensionEpoch;sync.executionGeneration=scope.executionGeneration;}sync.configurationEpoch=event.configurationEpoch;sync.synchronized={...noSync};domain.available=false;configurations.push({...event});options.onConfiguration?.(event);return true;},
        reduce:async(packet,stamp)=>{const reply=packet.data.name==='position'?positionReplyFixture(packet.data.params,stamp.isCurrent):undefined;reduced.push(packet);const result=await options.domainReduce?.(packet,stamp);if(packet.data.name==='fixture_sync'){domain.available=true;Object.assign(sync,packet.data.params);}if(packet.data.name==='position'){assert.ok(sessionPort.correctPosition());return result===undefined?reply:/** @type {import('../src/contracts/player-position.js').PositionCorrectionReply} */(result);}},
        synchronization:()=>domain.available?{...sync,synchronized:{...sync.synchronized}}:null,
        close:async deadline=>{domain.closes++;domain.closeDeadlines.push(deadline);await options.domainClose?.(deadline);domain.closed=true;return /** @type {true} */(true);},
      };
    },
  };
  if(options.game!==false){
    driverOptions.createGameGuard=writer=>{
      const guard=createSendGuard({clock,sessionRef,
        validateContext:context=>{order.push('context');return factory.validate(context);},
        validateLease:(lease,context,resources)=>{order.push('lease');return arbiter.controlPort.validateLease(/** @type {import('../src/contracts/kernel.js').ControlLease} */(lease),context,/** @type {readonly import('../src/contracts/kernel.js').ControlResource[]} */(resources));},
        validateEffect:intent=>intent.expectedRevision===guardState.revision?{valid:true}:{valid:false,reason:'changedObservation'},checkMovement:()=>({valid:true}),validateClaim:()=>({valid:true}),
        writer:intent=>{order.push('writer');return writer(intent);},onUncertainEffect:()=>{guardState.uncertain++;},
        ...(options.cleanup?{cleanup:{validateContext:factory.validateCleanup,
          validateClaim:(/** @type {object} */ claim)=>guardState.cleanupClaims.has(claim)?{valid:/** @type {const} */(true)}:{valid:/** @type {const} */(false),reason:'unissuedReturn'},
          onSubmitted:()=>{},onUncertainEffect:()=>{guardState.uncertain++;}}}:{}),
      });guardState.guard=guard;return guard;
    };
    driverOptions.encodeEffect=intent=>({name:'fixture_effect',params:{intentRef:intent.intentRef,targetRef:intent.targetRef,expectedRevision:intent.expectedRevision}});
    if(options.cleanup)driverOptions.encodeCleanupEffect=intent=>({name:'fixture_cleanup_return',params:{intentRef:intent.intentRef}});
  }
  const driver=createMinecraftConnectionDriver(driverOptions);let disconnects=0,cleanupDeadline=100;
  let sessionConfigurationEpoch=0;
  const scope=()=>Object.freeze({...snapshot,configurationEpoch:sessionConfigurationEpoch});
  /** @type {import('../src/contracts/connection.js').ConnectionSessionPort} */
  const sessionPort=Object.freeze({
    read:options.sessionRead?()=>/** @type {(value:ConnectionScope)=>ConnectionScope} */(options.sessionRead)(scope()):scope,
    beginConfiguration:event=>{sessionConfigurationEpoch=event.configurationEpoch;snapshot={...snapshot,state:'synchronizing',dimensionRef:null,dimensionEpoch:snapshot.dimensionEpoch+(event.initial?0:1),executionGeneration:snapshot.executionGeneration+(event.initial?0:1)};return scope();},
    bindWorld:()=>scope(),
    rebuildWorld:()=>{snapshot={...snapshot,state:'synchronizing',dimensionRef:null,dimensionEpoch:snapshot.dimensionEpoch+1,executionGeneration:snapshot.executionGeneration+1};return scope();},
    awaitRespawn:()=>{snapshot={...snapshot,state:'waitingRespawn',dimensionRef:null,executionGeneration:snapshot.executionGeneration+1};return scope();},
    beginRespawnRequest:()=>{snapshot={...snapshot,state:'synchronizing',dimensionRef:null};return scope();},
    correctPosition:()=>{snapshot={...snapshot,executionGeneration:snapshot.executionGeneration+1};return scope();},
    invalidateClientPosition:()=>{snapshot={...snapshot,executionGeneration:snapshot.executionGeneration+1};return scope();},
  });
  const context={contextRef:sessionRef+':connect:1',sessionRef,signal:controller.signal,clock,deadlineMonoMs:1000};
  const connection=driver.createConnection({context,sessionPort,initialDimensionEpoch:2,initialExecutionGeneration:3,deferCloseOnAbort:options.deferCloseOnAbort,getCleanupDeadlineMonoMs:()=>{options.onCleanupDeadline?.();return cleanupDeadline;},
    onReady:event=>{ready.push(structuredClone(event));snapshot={...snapshot,state:'ready',dimensionRef:event.dimensionRef};for(const waiter of [...readyWaiters])waiter();},onDisconnect:()=>{disconnects++;}});
  async function start(){await connection.start();}
  /** @param {number} [count] */
  function waitForReady(count=1){if(ready.length>=count)return Promise.resolve();return new Promise(/** @param {(value?:void)=>void} resolve */resolve=>{const waiter=()=>{if(ready.length<count)return;readyWaiters.delete(waiter);resolve();};readyWaiters.add(waiter);});}
  async function configuration(){await start();if(options.compressionThreshold!==undefined){socket.feed('login','compress',{threshold:options.compressionThreshold});socket.threshold=options.compressionThreshold;}socket.feed('login','success',{username:'Steve',uuid:steveUuid,properties:[]});await socket.waitForWrite('settings');await flush();}
  async function play(){await configuration();socket.feed('configuration','finish_configuration');await socket.waitForWrite('finish_configuration');await flush();}
  /** @param {Partial<DomainSync>} [change] */
  async function synchronize(change={}){socket.feed('play','fixture_sync',{...sync,synchronized:{...allSync},...change});await flush();}
  async function readyPlay(){await play();await synchronize();await waitForReady();}
  function operation(){
    assert.ok(connection.gamePort);const context=factory.beginOperation({botRef:sessionRef,permissions:['interact']},400);
    const acquired=arbiter.controlPort.acquire(['hand'],context);assert.equal(acquired.status,'granted');if(acquired.status!=='granted')throw new Error('夹具没有获得手部租约。');
    const intent=connection.gamePort.issuerPort.issueIntent({kind:'interact',targetRef:'fixture-target',expectedRevision:1},context);return {context,lease:acquired.lease,intent,gamePort:connection.gamePort};
  }
  /** @param {boolean} [allowFailure] */
  async function dispose(allowFailure=false){
    const closing=connection.close(clock.nowMonoMs()+100);socket.completeAll();socket.closePeer();try{await closing;}catch(error){if(!allowFailure)throw error;}arbiter.dispose();factory.dispose();await flush();
    assert.equal(clock.pendingCount,0);assert.equal(getEventListeners(controller.signal,'abort').length,0);for(const event of ['data','end','connect','drain','error','close'])assert.equal(socket.listenerCount(event),0,event);
  }
  return {clock,controller,socket,driver,driverOptions,connection,context,boundaries,reduced,configurations,ready,failures,order,sync,domain,guardState,factory,arbiter,start,configuration,play,synchronize,readyPlay,waitForReady,operation,dispose,
    get snapshot(){return snapshot;},get disconnects(){return disconnects;},
    /** @param {Partial<SessionSnapshot>} change */
    changeSnapshot(change){snapshot={...snapshot,...change};},
    /** @param {number} deadline */
    setCleanupDeadline(deadline){cleanupDeadline=deadline;}};
}

/** @param {import('node:test').TestContext} t */
async function motionFixture(t){
  /** @type {ReturnType<typeof createPlayerMotionSamples>} */let samples;
  const gate={valid:true,beforeRead:()=>{}};
  const f=fixture({motionSamples:{
    read(token){gate.beforeRead();return samples.readPort.read(token);},
    commit:(token,write)=>samples.readPort.commit(token,write)
  }});
  t.after(()=>f.dispose());
  await f.readyPlay();
  const {clock,socket}=f,port=f.connection.motionPort;
  assert.ok(port);
  const {sessionRef,epoch,dimensionEpoch}=f.snapshot;
  const player=createPlayerEntity({identityInput:playerLogin({scope:{sessionRef,epoch,dimensionEpoch,
    configurationEpoch:1,entityRevision:1}}),clock,isCurrent:()=>true,onPositionInvalidation:()=>true,onDeath:()=>true});
  player.applyAbilities({sequence:2,flags:0,flyingSpeed:Math.fround(.05),walkingSpeed:Math.fround(.1)});
  player.applyHealth({sequence:3,health:20,food:20,saturation:5});
  player.applyPosition({sequence:4,teleportId:1,flags:0,x:0,y:64,z:0,yaw:0,pitch:0}).complete();
  const contexts=createPhysicsContexts({clock,getSession:()=>f.snapshot,getEntityScope:()=>player.binding});
  samples=createPlayerMotionSamples({clock,getSession:()=>f.snapshot,getPlayer:player.snapshot,validateRead:contexts.validate});
  t.after(()=>{samples.dispose();contexts.dispose();player.dispose();});
  const offset=socket.writes.length;
  let x=0;
  function issue(boat=true){
    const context=contexts.beginFrame(50);
    try{
      assert.ok(samples.issuerPort.observe(context));
      x+=0.25;
      player.physicalPort.update({position:{x,y:64,z:0,yaw:0,pitch:0},velocity:{x:0,y:0,z:0}});
      const token=boat?samples.issuerPort.captureBoat(context,{x,y:63.75,z:4.5,yaw:-45,pitch:0,
        leftPaddle:true,rightPaddle:true,forward:1,turn:0,nextForward:1,nextTurn:0},()=>gate.valid):
        samples.issuerPort.capture(context,true,{sprinting:true,sneaking:false},()=>gate.valid);
      assert.ok(token);
      return token;
    }finally{contexts.finishFrame(context);}
  }
  return {socket,gate,samples,issue,send:port.send,packets:()=>socket.writes.slice(offset).map(row=>row.packet)};
}

test('移动令牌在首次读取前独占，船桨写出后的背压期间不能重复入队，后续新帧可正常写出',{timeout:5000},async t=>{
  const f=await motionFixture(t),token=f.issue();
  /** @type {ReturnType<typeof f.send>[]} */const duplicate=[];
  f.gate.beforeRead=()=>{f.gate.beforeRead=()=>{};duplicate.push(f.send(token));};
  f.socket.writableResult=false;
  const first=f.send(token);
  duplicate.push(f.send(token));
  await f.socket.waitForWrite('steer_boat');
  await flush();
  duplicate.push(f.send(token));
  assert.equal(duplicate.length,3);
  for(const request of duplicate)assert.deepEqual(await request,{status:'dropped',reason:'staleSample'});
  assert.deepEqual(f.packets().map(p=>p.name),['steer_boat']);
  assert.equal(f.samples.inspect().pending,true);
  f.socket.drain();
  const names=['steer_boat','look','steer_vehicle','vehicle_move'];
  assert.deepEqual(await first,{status:'sent',packets:4,packetNames:names});
  assert.deepEqual(f.packets(),[
    {state:'play',name:'steer_boat',params:{leftPaddle:true,rightPaddle:true}},
    {state:'play',name:'look',params:{yaw:0,pitch:0,onGround:false}},
    {state:'play',name:'steer_vehicle',params:{sideways:0,forward:Math.fround(.98),jump:0}},
    {state:'play',name:'vehicle_move',params:{x:0.25,y:63.75,z:4.5,yaw:-45,pitch:0}}
  ]);
  assert.deepEqual(await f.send(token),{status:'dropped',reason:'staleSample'});
  assert.equal((await f.send(f.issue())).status,'sent');
  assert.deepEqual(f.packets().map(p=>p.name),[...names,...names]);
  assert.equal(f.packets().at(-1)?.params.x,0.5);
});

test('步行前缀已提交而次包排队失效，即使样本恢复可读也不能重放首包',{timeout:5000},async t=>{
  const f=await motionFixture(t),token=f.issue(false);
  f.socket.writableResult=false;
  const first=f.send(token);
  await f.socket.waitForWrite('entity_action');
  await flush();
  f.gate.valid=false;
  f.socket.drain();
  const result=await first;
  assert.equal(result.status,'dropped');
  assert.ok('packets' in result&&result.packets===1);
  f.gate.valid=true;
  assert.ok(f.samples.readPort.read(token));
  assert.deepEqual(await f.send(token),{status:'dropped',reason:'staleSample'});
  assert.deepEqual(f.packets().map(p=>p.name),['entity_action']);
  assert.equal((await f.send(f.issue(false))).status,'sent');
  assert.deepEqual(f.packets().map(p=>p.name),['entity_action','position']);
  assert.equal(f.packets().at(-1)?.params.x,0.5);
});

test('移动令牌首次读取即被拒绝也不能恢复发送权限，新签发令牌仍可用',{timeout:5000},async t=>{
  const f=await motionFixture(t),token=f.issue(false);
  f.gate.valid=false;
  assert.deepEqual(await f.send(token),{status:'dropped',reason:'staleSample'});
  f.gate.valid=true;
  assert.ok(f.samples.readPort.read(token));
  assert.deepEqual(await f.send(token),{status:'dropped',reason:'staleSample'});
  assert.deepEqual(f.packets(),[]);
  assert.equal((await f.send(f.issue(false))).status,'sent');
  assert.deepEqual(f.packets().map(p=>p.name),['entity_action','position']);
});

test('船体帧在骑手输入写出时失去驾驶资格，船位不能再排队，也不能从头补发',{timeout:5000},async t=>{
  const f=await motionFixture(t),token=f.issue();
  f.socket.onWrite=(packet,socket)=>{
    if(packet.name==='steer_vehicle'){f.gate.valid=false;socket.writableResult=false;}
  };
  const result=await f.send(token);
  assert.deepEqual(result,{status:'dropped',reason:'staleMotionSample',packets:3,
    packetNames:['steer_boat','look','steer_vehicle','vehicle_move']});
  f.gate.valid=true;f.socket.onWrite=null;f.socket.drain();
  assert.deepEqual(await f.send(token),{status:'dropped',reason:'staleSample'});
  assert.deepEqual(f.packets().map(p=>p.name),['steer_boat','look','steer_vehicle']);
});

test('冻结会话投影随来源变化失效，可变字段和读取期间的代次替换逐次核验', async t=>{
  /** @type {SessionSnapshot|null} */let source=null;
  let changeOnRead=false, traps=0;
  const f=fixture({sessionSnapshot:value=>source??value,sessionRead:scope=>{
    if(!changeOnRead)return scope;
    return {...scope,get executionGeneration(){
      source=Object.freeze({...f.snapshot,dimensionEpoch:scope.dimensionEpoch+1});
      return scope.executionGeneration;
    }};
  }});
  t.after(()=>{changeOnRead=false;source=null;return f.dispose();});
  await f.start();
  const port=f.domain.sessionPorts[0];
  const frozen=Object.freeze({...f.snapshot});
  source=frozen;
  assert.equal(port.read()?.dimensionEpoch,frozen.dimensionEpoch);
  assert.equal(port.read()?.executionGeneration,frozen.executionGeneration);
  const mutable={...frozen};source=mutable;
  assert.ok(port.read());
  mutable.executionGeneration++;
  assert.equal(port.read(),null);
  mutable.executionGeneration=frozen.executionGeneration;
  assert.ok(port.read());
  source=Object.freeze(Object.defineProperty({...frozen},'state',{get(){traps++;return 'connecting';}}));
  assert.throws(()=>port.read(),TypeError);
  source=new Proxy(frozen,{get(){traps++;throw Error();},getOwnPropertyDescriptor(){traps++;throw Error();}});
  assert.throws(()=>port.read(),TypeError);
  assert.equal(traps,0);
  source=frozen;changeOnRead=true;
  assert.equal(port.read(),null);
});

test('本机TCP合批入服时按解码窗口读取并顺序交付全部实体更新',{timeout:5000},async t=>{
  const server=createServer();
  const peerConnected=once(server,'connection');
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const address=server.address();assert.ok(address&&typeof address==='object');
  const first=deferred(),release=deferred(),last=deferred();
  const count=frameTransportLimits.maxQueuedFrames+17;
  /** @type {number[]} */const entities=[];
  const f=fixture({endpoint:{host:'127.0.0.1',port:address.port},domainReduce:async packet=>{
    if(packet.data.name!=='entity_head_rotation')return;
    entities.push(packet.data.params.entityId);
    if(entities.length===1){first.resolve(undefined);await release.promise;}
    if(entities.length===count)last.resolve(undefined);
  }});
  /** @type {import('node:net').Socket|undefined} */let peer;
  t.after(async()=>{release.resolve(undefined);try{await f.dispose();}finally{peer?.destroy();await new Promise(resolve=>server.close(resolve));}});
  await f.start();
  [peer]=/** @type {[import('node:net').Socket]} */(await peerConnected);
  peer.resume();
  const peerClosed=once(peer,'close');
  const frames=[
    networkFrame({state:'login',name:'success',params:{username:'Steve',uuid:steveUuid,properties:[]}},null),
    networkFrame({state:'configuration',name:'finish_configuration',params:{}},null),
    ...Array.from({length:count},(_,entityId)=>networkFrame({state:'play',name:'entity_head_rotation',params:{entityId,headYaw:0}},null)),
  ];
  peer.write(Buffer.concat(frames));
  await Promise.race([first.promise,peerClosed]);
  assert.deepEqual(f.failures,[]);
  assert.deepEqual(entities,[0]);
  release.resolve(undefined);
  await Promise.race([last.promise,peerClosed]);
  assert.deepEqual(entities,Array.from({length:count},(_,index)=>index));
  assert.deepEqual(f.failures,[]);
});

for(const deferredClose of [false,true])test('真实TCP主动关闭丢弃未归约的入站合批，等对端FIN及已进入的归约后才完成 '+(deferredClose?'受托关闭':'直接关闭'),{timeout:6000},async t=>{
  const server=createServer({allowHalfOpen:true}),peerConnected=once(server,'connection');
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const address=server.address();assert.ok(address&&typeof address==='object');
  const entered=deferred(),release=deferred();
  let updates=0;
  const f=fixture({endpoint:{host:'127.0.0.1',port:address.port},deferCloseOnAbort:deferredClose,domainReduce:async packet=>{
    if(packet.data.name==='entity_head_rotation'){updates++;entered.resolve(undefined);await release.promise;}
  }});
  /** @type {import('node:net').Socket|undefined} */let peer;
  t.after(async()=>{release.resolve(undefined);peer?.destroy();try{await f.dispose(true);}finally{await new Promise(resolve=>server.close(resolve));}});
  await f.start();[peer]=/** @type {[import('node:net').Socket]} */(await peerConnected);peer.resume();
  const sawFin=once(peer,'end');
  const entity=networkFrame({state:'play',name:'entity_head_rotation',params:{entityId:1,headYaw:0}},null);
  const batch=Buffer.concat(Array.from({length:1024},()=>entity));
  peer.write(Buffer.concat([
    networkFrame({state:'login',name:'success',params:{username:'Steve',uuid:steveUuid,properties:[]}},null),
    networkFrame({state:'configuration',name:'finish_configuration',params:{}},null),batch
  ]));
  await entered.promise;
  const deadline=1500;
  if(deferredClose){
    f.setCleanupDeadline(deadline);f.controller.abort('disposing');
    await flush();
    assert.equal(f.connection.inspect().connector?.state,'connected');
    assert.equal(f.connection.inspect().closeDeadlineMonoMs,deadline);
    assert.equal(updates,1);
  }
  const closing=f.connection.close(deferredClose?deadline+100:deadline);
  assert.equal(f.connection.close(deadline+200),closing);
  const timer=setTimeout(()=>f.clock.advanceTo(deadline),1500);
  try {
    await sawFin;
    assert.equal(f.connection.inspect().closed,false);
    assert.equal(f.connection.inspect().closeDeadlineMonoMs,deadline);
    const peerClosed=once(peer,'close');peer.end(batch);
    await peerClosed;await flush();
    assert.equal(f.connection.inspect().closed,false);
    release.resolve(undefined);
    await closing;
    const state=f.connection.inspect();
    assert.equal(updates,1);assert.equal(state.closed,true);assert.equal(state.connector?.socketClosed,true);
    assert.equal(state.pendingProtocolWork,0);assert.equal(f.clock.pendingCount,0);assert.deepEqual(f.failures,[]);
  } finally {clearTimeout(timer);release.resolve(undefined);}
});

test('握手实际提交后才归约即时登录回复，阶段与ACK方向正确',{timeout:5000},async t=>{
  /** @type {ReturnType<typeof fixture>} */let f;
  f=fixture({onWrite:packet=>{if(packet.name==='set_protocol')f.socket.feed('login','success',{username:'Steve',uuid:steveUuid,properties:[]});}});t.after(()=>f.dispose());assert.equal(f.connection.gamePort,null);await f.start();await f.socket.waitForWrite('settings');
  const sent=f.socket.writes.map(record=>record.packet);assert.deepEqual(sent.map(packet=>[packet.state,packet.name]),[['handshaking','set_protocol'],['login','login_start'],['login','login_acknowledged'],['configuration','settings']]);
  assert.deepEqual(sent[0].params,{protocolVersion:767,serverHost:'127.0.0.1',serverPort:25565,nextState:2});assert.equal(sent[1].params.username,'Steve');assert.deepEqual(sent[3].params,settings);assert.equal(f.configurations.length,1);assert.equal(f.ready.length,0);assert.deepEqual(f.failures,[]);
});
test('压缩通知以旧格式消费，同批登录回复与配置应答使用新封套',{timeout:5000},async t=>{
  const f=fixture();t.after(()=>f.dispose());await f.start();const compression=networkFrame({state:'login',name:'compress',params:{threshold:0}},null),success=networkFrame({state:'login',name:'success',params:{username:'Steve',uuid:steveUuid,properties:[]}},0);
  f.socket.threshold=0;f.socket.emit('data',Buffer.concat([compression,success]));await f.socket.waitForWrite('settings');const ack=f.socket.writes.find(record=>record.packet.name==='login_acknowledged');assert.ok(ack);
  assert.ok(readVarint(ack.frame.subarray(readVarint(ack.frame).size)).value>0);assert.equal(f.connection.inspect().frame?.compressionThreshold,0);assert.deepEqual(f.failures,[]);
});
test('ready绑定五项同步与配置会话维度执行代次，且收发均为play',{timeout:5000},async t=>{
  const f=fixture();t.after(()=>f.dispose());await f.configuration();f.domain.available=true;f.sync.synchronized={...allSync};f.socket.feed('configuration','fixture_sync',{...f.sync});await flush();assert.equal(f.ready.length,0);
  f.socket.feed('configuration','finish_configuration');await f.socket.waitForWrite('finish_configuration');await flush();assert.equal(f.ready.length,1);
  const g=fixture({sessionRef:'readiness-b'});t.after(()=>g.dispose());await g.play();
  for(const key of /** @type {(keyof SyncFlags)[]} */(['rules','world','player','position','inventory'])){await g.synchronize({synchronized:{...allSync,[key]:false}});assert.equal(g.ready.length,0,key);}
  for(const key of /** @type {('configurationEpoch'|'sessionEpoch'|'dimensionEpoch'|'executionGeneration')[]} */(['configurationEpoch','sessionEpoch','dimensionEpoch','executionGeneration'])){const expected=g.sync[key];await g.synchronize({[key]:expected+1});assert.equal(g.ready.length,0,key);g.sync[key]=expected;}
  await g.synchronize();await g.waitForReady();assert.equal(g.ready.length,1);assert.equal(g.ready[0].dimensionRef,'minecraft:overworld');assert.deepEqual(g.failures,[]);
});
test('当前执行代次或维度改变后旧领域同步不能ready',{timeout:5000},async t=>{
  for(const key of /** @type {('dimensionEpoch'|'executionGeneration')[]} */(['dimensionEpoch','executionGeneration']))await t.test(key,async st=>{
    const f=fixture();st.after(()=>f.dispose());await f.play();f.changeSnapshot({[key]:f.snapshot[key]+1});await f.synchronize();assert.equal(f.ready.length,0);f.sync[key]=f.snapshot[key];await f.synchronize();await f.waitForReady();assert.equal(f.ready.length,1);
  });
});
test('单连接游戏效果和控制回复FIFO，双连接背压互相隔离',{timeout:5000},async t=>{
  const a=fixture({sessionRef:'fifo-a'}),b=fixture({sessionRef:'fifo-b'});t.after(()=>a.dispose());t.after(()=>b.dispose());await Promise.all([a.readyPlay(),b.readyPlay()]);
  const first=a.operation();a.socket.writableResult=false;await first.gamePort.send(first.intent,first.context,first.lease);const nextIntent=first.gamePort.issuerPort.issueIntent({kind:'interact',targetRef:'second-target',expectedRevision:1},first.context);
  const next=first.gamePort.send(nextIntent,first.context,first.lease);a.socket.feed('play','ping',{id:37});await flush();const isolated=b.operation();await isolated.gamePort.send(isolated.intent,isolated.context,isolated.lease);
  assert.equal(a.socket.writes.filter(record=>record.packet.name==='fixture_effect').length,1);assert.equal(b.socket.writes.at(-1)?.packet.name,'fixture_effect');a.socket.drain();await next;await a.socket.waitForWrite('pong');
  assert.deepEqual(a.socket.writes.slice(-3).map(record=>record.packet.name),['fixture_effect','fixture_effect','pong']);assert.deepEqual(a.socket.writes.at(-1)?.packet.params,{id:37});assert.deepEqual(a.failures,[]);assert.deepEqual(b.failures,[]);
});

test('取消动作后的专门清理归还复用同一FIFO并只消费签发一次的claim',{timeout:5000},async t=>{
  const f=fixture({cleanup:true});t.after(()=>f.dispose());await f.readyPlay();
  const original=f.operation();f.socket.writableResult=false;await original.gamePort.send(original.intent,original.context,original.lease);
  const cleanup=f.factory.beginCleanup(original.context.operationRef),claim=Object.freeze({});f.guardState.cleanupClaims.add(claim);
  assert.ok(f.guardState.guard?.cleanupPort);assert.ok(original.gamePort.sendCleanupReturn);
  const intent=f.guardState.guard.cleanupPort.issueIntent({kind:'window',targetRef:'fixture-slot',expectedRevision:null},cleanup,claim);
  const returned=original.gamePort.sendCleanupReturn(intent,cleanup,claim);f.socket.feed('play','ping',{id:81});await flush();
  assert.equal(f.socket.writes.filter(row=>row.packet.name==='fixture_cleanup_return').length,0);
  f.socket.drain();await returned;await f.socket.waitForWrite('pong');
  assert.deepEqual(f.socket.writes.slice(-3).map(row=>row.packet.name),['fixture_effect','fixture_cleanup_return','pong']);
  await assert.rejects(original.gamePort.sendCleanupReturn(intent,cleanup,claim));
  assert.equal(f.socket.writes.filter(row=>row.packet.name==='fixture_cleanup_return').length,1);
  await assert.rejects(original.gamePort.send(original.intent,original.context,original.lease));
});
test('配置重入拒绝旧游戏请求，旧排队效果不写入，配置ACK继续按序发送',{timeout:5000},async t=>{
  /** @type {ReturnType<typeof fixture>} */let f;
  /** @type {ReturnType<ReturnType<typeof fixture>['operation']>|null} */
  let operation=null;
  /** @type {Promise<unknown>|null} */
  let reentrant=null;
  f=fixture({onConfiguration:event=>{if(!event.initial&&operation)reentrant=operation.gamePort.send(operation.intent,operation.context,operation.lease).then(()=>{throw new Error('旧配置游戏请求被接受。');},error=>error);}});t.after(()=>f.dispose());await f.readyPlay();operation=f.operation();
  f.socket.writableResult=false;await operation.gamePort.send(operation.intent,operation.context,operation.lease);operation.intent=operation.gamePort.issuerPort.issueIntent({kind:'interact',targetRef:'queued-target',expectedRevision:1},operation.context);
  const queued=assert.rejects(operation.gamePort.send(operation.intent,operation.context,operation.lease));f.socket.feed('play','start_configuration');await flush();assert.equal(f.configurations.length,2);assert.ok(reentrant);assert.equal(f.socket.writes.filter(record=>record.packet.name==='fixture_effect').length,1);
  f.socket.drain();await queued;await reentrant;await f.socket.waitForWrite('configuration_acknowledged');await f.socket.waitForWrite('settings',2);assert.deepEqual(f.failures,[]);
});
test('真实SendGuard仅在队头同步绑定writer，到Socket之间无微任务',{timeout:5000},async t=>{
  const f=fixture();t.after(()=>f.dispose());await f.readyPlay();const operation=f.operation();f.order.length=0;f.socket.onWrite=packet=>{if(packet.name==='fixture_effect'){f.order.push('socket');queueMicrotask(()=>f.order.push('microtask'));}};
  const result=await operation.gamePort.send(operation.intent,operation.context,operation.lease);assert.equal(result.status,'accepted');assert.deepEqual(result.commitResult,{status:'accepted',reason:'submitted'});assert.deepEqual(f.order.slice(-5),['context','lease','writer','socket','microtask']);
  await assert.rejects(operation.gamePort.send(operation.intent,operation.context,operation.lease));assert.equal(f.socket.writes.filter(record=>record.packet.name==='fixture_effect').length,1);assert.equal(f.guardState.uncertain,0);
});
test('脱离队头直接调用Guard不能写字节或绕过intent单次消费',{timeout:5000},async t=>{
  const f=fixture();t.after(()=>f.dispose());await f.readyPlay();const operation=f.operation();assert.ok(f.guardState.guard);
  assert.deepEqual(f.guardState.guard.sendPort.commit(operation.intent,operation.context,operation.lease),{status:'rejected',reason:'effectUncertain'});assert.equal(f.socket.writes.filter(record=>record.packet.name==='fixture_effect').length,0);assert.equal(f.guardState.uncertain,1);await assert.rejects(operation.gamePort.send(operation.intent,operation.context,operation.lease));
});
test('排队后租约目标执行代次或取消改变，最终Guard拒绝且零新增效果',{timeout:5000},async t=>{
  for(const mode of ['lease','observation','generation','cancel'])await t.test(mode,async st=>{
    const f=fixture();st.after(()=>f.dispose());await f.readyPlay();const operation=f.operation();f.socket.writableResult=false;await operation.gamePort.send(operation.intent,operation.context,operation.lease);
    const intent=operation.gamePort.issuerPort.issueIntent({kind:'interact',targetRef:'queued-target',expectedRevision:1},operation.context);const rejected=assert.rejects(operation.gamePort.send(intent,operation.context,operation.lease));await flush();
    if(mode==='lease')f.arbiter.controlPort.release(operation.lease,operation.context);if(mode==='observation')f.guardState.revision++;if(mode==='generation')f.changeSnapshot({executionGeneration:f.snapshot.executionGeneration+1});if(mode==='cancel')f.factory.cancel(operation.context.operationRef,'cancelled');
    f.socket.drain();await rejected;assert.equal(f.socket.writes.filter(record=>record.packet.name==='fixture_effect').length,1);assert.equal(f.guardState.uncertain,0);
  });
});
test('close同步阻断并结束Socket，重复关闭同Promise且等待真实write回调',{timeout:5000},async t=>{
  const f=fixture({autoComplete:false});t.after(()=>f.dispose());await f.start();assert.equal(f.socket.writes.length,2);let finished=false;const closing=f.connection.close(100),observed=closing.then(()=>{finished=true;});
  assert.equal(f.connection.close(1000),closing);assert.equal(f.socket.ends,1);await flush();assert.equal(finished,false);assert.equal(f.connection.inspect().sender?.pendingWriteCount,2);assert.equal(f.connection.inspect().connector?.socketClosed,true);
  f.socket.completeAll();await observed;assert.equal(f.connection.inspect().closed,true);assert.equal(f.domain.closed,true);assert.equal(f.domain.closes,1);assert.equal(f.disconnects,1);assert.ok(f.boundaries.every(record=>record.disposed&&record.disposals===1));assert.equal(f.clock.pendingCount,0);
});
test('父信号取消采用首清理期限，真实资源收尾后才关闭',{timeout:5000},async t=>{
  const f=fixture({autoComplete:false});t.after(()=>f.dispose());await f.start();f.setCleanupDeadline(75);f.controller.abort();assert.equal(f.socket.ends,1);const closing=f.connection.close(500);assert.equal(f.connection.inspect().closeDeadlineMonoMs,75);
  f.socket.completeAll();await closing;assert.equal(f.connection.inspect().closed,true);assert.deepEqual(f.domain.closeDeadlines,[75]);assert.equal(f.clock.pendingCount,0);assert.equal(getEventListeners(f.controller.signal,'abort').length,0);
});
test('真实reduce在途时先关闭Socket，迟到归约返回后才释放Boundary',{timeout:5000},async t=>{
  const blocked=deferred(),entered=deferred();const f=fixture({domainReduce:packet=>{if(packet.data.name==='fixture_block'){entered.resolve(undefined);return blocked.promise;}}});t.after(()=>f.dispose());await f.readyPlay();
  f.socket.feed('play','fixture_block');await entered.promise;let finished=false;const closing=f.connection.close(100).then(()=>{finished=true;});assert.equal(f.socket.ends,1);await flush();assert.equal(finished,false);assert.ok(f.boundaries.every(record=>!record.disposed));
  blocked.resolve(undefined);await closing;assert.ok(f.boundaries.every(record=>record.disposed));assert.equal(f.connection.inspect().pendingProtocolWork,0);
});
test('Domain未完成收尾时Boundary保持，全部真实收尾后统一dispose',{timeout:5000},async t=>{
  const done=deferred();const f=fixture({domainClose:async()=>{await done.promise;return /** @type {true} */(true);}});t.after(()=>f.dispose());await f.start();let finished=false;const closing=f.connection.close(100).then(()=>{finished=true;});await flush();
  assert.equal(f.socket.ends,1);assert.equal(finished,false);assert.ok(f.boundaries.every(record=>!record.disposed));done.resolve(undefined);await closing;assert.ok(f.boundaries.every(record=>record.disposed));assert.equal(f.connection.inspect().frame?.nativeJobs,0);assert.equal(f.clock.pendingCount,0);
});
test('Boundary释放failedPorts必须使close拒绝，不能报告完整关闭',{timeout:5000},async t=>{
  const f=fixture({failedPorts:['deserializer']});t.after(()=>f.dispose(true));await f.start();await assert.rejects(f.connection.close(100));assert.equal(f.connection.inspect().closed,false);assert.ok(f.boundaries.every(record=>record.disposed));assert.equal(f.clock.pendingCount,0);
});
test('清理到期保留未返回write计数，迟到回调只回收且不恢复发送',{timeout:5000},async t=>{
  const f=fixture({autoComplete:false});t.after(()=>f.dispose(true));await f.start();const rejected=assert.rejects(f.connection.close(100));f.clock.advanceTo(100);await rejected;assert.equal(f.connection.inspect().sender?.pendingWriteCount,2);assert.equal(f.connection.inspect().closed,false);
  f.socket.completeAll();await flush();assert.equal(f.connection.inspect().sender?.pendingWriteCount,0);assert.equal(f.socket.writes.length,2);assert.equal(f.clock.pendingCount,0);
});
test('取消一连接不影响另一连接游戏效果与signed64控制回复',{timeout:5000},async t=>{
  const a=fixture({sessionRef:'isolated-a'}),b=fixture({sessionRef:'isolated-b'});t.after(()=>a.dispose());t.after(()=>b.dispose());await Promise.all([a.readyPlay(),b.readyPlay()]);a.controller.abort();await a.connection.close(100);
  assert.equal(a.domain.closed,true);assert.equal(b.domain.closed,false);assert.equal(b.connection.inspect().closing,false);const operation=b.operation();await operation.gamePort.send(operation.intent,operation.context,operation.lease);
  b.socket.feed('play','keep_alive',{keepAliveId:-9223372036854775808n});await b.socket.waitForWrite('keep_alive');assert.deepEqual(b.socket.writes.at(-1)?.packet.params,{keepAliveId:-9223372036854775808n});assert.deepEqual(b.failures,[]);
});
test('Guard与效果编码必须成对，纯协议连接仍可完成控制回复',{timeout:5000},async t=>{
  const f=fixture({game:false});t.after(()=>f.dispose());await f.readyPlay();assert.equal(f.connection.gamePort,null);f.socket.feed('play','ping',{id:19});await f.socket.waitForWrite('pong');
  assert.throws(()=>createMinecraftConnectionDriver({...f.driverOptions,createGameGuard:()=>{throw new Error('不应创建守卫。');}}),TypeError);assert.throws(()=>createMinecraftConnectionDriver({...f.driverOptions,encodeEffect:()=>({name:'fixture_effect',params:{}})}),TypeError);
});
test('协议断开包立即撤销游戏资格，异步断开理由归约不能延长可发送期',{timeout:5000},async t=>{
  const entered=deferred(),released=deferred();const f=fixture({domainReduce:packet=>{if(packet.data.name==='kick_disconnect'){entered.resolve(undefined);return released.promise;}}});t.after(()=>f.dispose());await f.readyPlay();const operation=f.operation();
  const before=f.socket.writes.length;f.socket.feed('play','kick_disconnect',{reason:{text:'连接关闭'}});await entered.promise;assert.equal(f.connection.inspect().closing,true);assert.equal(f.socket.ends,1);assert.equal(f.disconnects,1);
  await assert.rejects(operation.gamePort.send(operation.intent,operation.context,operation.lease));assert.equal(f.socket.writes.length,before);assert.equal(f.ready.length,1);let closed=false;const closing=f.connection.close(100).then(()=>{closed=true;});await flush();assert.equal(closed,false);
  released.resolve(undefined);await closing;assert.ok(f.reduced.some(packet=>packet.data.name==='kick_disconnect'));assert.equal(f.ready.length,1);assert.equal(f.connection.inspect().closed,true);
});
test('配置阶段disconnect之后不能ready，迟到同步数据不能重新激活连接',{timeout:5000},async t=>{
  const f=fixture();t.after(()=>f.dispose());await f.configuration();f.socket.feed('configuration','disconnect',{reason:{text:'连接关闭'}});await flush();assert.equal(f.connection.inspect().closing,true);assert.equal(f.disconnects,1);
  f.domain.available=true;f.sync.synchronized={...allSync};f.socket.feed('configuration','finish_configuration');f.socket.feed('play','fixture_sync',{...f.sync});await flush();assert.equal(f.ready.length,0);await f.connection.close(100);assert.equal(f.connection.inspect().closed,true);
});
test('输入EOF立即撤销ready与游戏发送资格，迟到数据不能延续旧连接',{timeout:5000},async t=>{
  const f=fixture();t.after(()=>f.dispose());await f.readyPlay();const operation=f.operation(),before=f.socket.writes.length;f.socket.emit('end');await flush();assert.equal(f.connection.inspect().closing,true);assert.equal(f.disconnects,1);
  await assert.rejects(operation.gamePort.send(operation.intent,operation.context,operation.lease));f.socket.feed('play','fixture_sync',{...f.sync,synchronized:{...allSync}});await flush();assert.equal(f.socket.writes.length,before);assert.equal(f.ready.length,1);await f.connection.close(100);assert.equal(f.connection.inspect().closed,true);
});

test('EOF与完整末尾kick同轮到达时保留理由，普通尾包不归约',{timeout:5000},async t=>{
  const f=fixture();t.after(()=>f.dispose());await f.readyPlay();const operation=f.operation(),before=f.reduced.length,writes=f.socket.writes.length;
  f.socket.emit('data',Buffer.concat([networkFrame({state:'play',name:'fixture_sync',params:{...f.sync,synchronized:{...allSync}}},null),networkFrame({state:'play',name:'kick_disconnect',params:{reason:{text:'末尾断开理由'}}},null)]));
  f.socket.emit('end');f.socket.closePeer();await assert.rejects(operation.gamePort.send(operation.intent,operation.context,operation.lease));await f.connection.close(100);
  assert.deepEqual(f.reduced.slice(before).map(packet=>packet.data.name),['kick_disconnect']);assert.deepEqual(f.reduced.at(-1)?.data.params.reason,{text:'末尾断开理由'});assert.equal(f.socket.writes.length,writes);assert.equal(f.ready.length,1);assert.deepEqual(f.failures,[]);
});
test('EOF末尾kick理由异步归约未返回时不释放Domain或Boundary',{timeout:5000},async t=>{
  const entered=deferred(),released=deferred();const f=fixture({domainReduce:packet=>{if(packet.data.name==='kick_disconnect'){entered.resolve(undefined);return released.promise;}}});t.after(()=>f.dispose());await f.readyPlay();
  f.socket.feed('play','kick_disconnect',{reason:{text:'异步末尾理由'}});f.socket.emit('end');f.socket.closePeer();await entered.promise;assert.equal(f.connection.inspect().closing,true);assert.equal(f.domain.closed,false);assert.ok(f.boundaries.every(record=>!record.disposed));let finished=false;
  const closing=f.connection.close(100).then(()=>{finished=true;});await flush();assert.equal(finished,false);released.resolve(undefined);await closing;assert.equal(f.domain.closed,true);assert.ok(f.boundaries.every(record=>record.disposed));assert.deepEqual(f.failures,[]);
});
test('EOF发生于在途普通归约时仍收同期限末尾kick理由，不误报协议失败',{timeout:5000},async t=>{
  const entered=deferred(),released=deferred();const f=fixture({domainReduce:packet=>{if(packet.data.name==='fixture_block'){entered.resolve(undefined);return released.promise;}}});t.after(()=>f.dispose());await f.readyPlay();
  f.socket.feed('play','fixture_block');await entered.promise;f.socket.feed('play','kick_disconnect',{reason:{text:'在途归约之后断开'}});f.socket.emit('end');f.socket.closePeer();assert.equal(f.connection.inspect().closing,true);
  let finished=false;const closing=f.connection.close(100).then(()=>{finished=true;});await flush();assert.equal(finished,false);released.resolve(undefined);await closing;
  assert.deepEqual(f.reduced.at(-1)?.data.params.reason,{text:'在途归约之后断开'});assert.equal(f.ready.length,1);assert.equal(f.disconnects,1);assert.deepEqual(f.failures,[]);
});
test('EOF取消背压中未写控制回复仍保留末尾kick理由，不重放回复',{timeout:5000},async t=>{
  const f=fixture();t.after(()=>f.dispose());await f.readyPlay();f.socket.writableResult=false;f.socket.feed('play','ping',{id:1});await f.socket.waitForWrite('pong');await flush();
  f.socket.feed('play','ping',{id:2});await flush();assert.equal(f.connection.inspect().sender?.queuedCount,1);f.socket.feed('play','kick_disconnect',{reason:{text:'背压期间断开'}});f.socket.emit('end');f.socket.closePeer();await f.connection.close(100);
  assert.equal(f.socket.writes.filter(record=>record.packet.name==='pong').length,1);assert.deepEqual(f.reduced.at(-1)?.data.params.reason,{text:'背压期间断开'});assert.equal(f.ready.length,1);assert.deepEqual(f.failures,[]);
});
test('首清理期限读取回调重入close时复用第一Promise且不替换期限',{timeout:5000},async t=>{
  /** @type {ReturnType<typeof fixture>} */let f;
  /** @type {Promise<void>|null} */let reentered=null;
  f=fixture({onCleanupDeadline:()=>{reentered=f.connection.close(999);}});t.after(()=>f.dispose());await f.start();const closing=f.connection.close();assert.equal(reentered,closing);assert.equal(f.connection.inspect().closeDeadlineMonoMs,100);await closing;assert.deepEqual(f.domain.closeDeadlines,[100]);assert.equal(f.socket.ends,1);
});

test('启动屏障等待背压时EOF保留登录disconnect理由，拒绝start且不误报帧失败',{timeout:5000},async t=>{
  const f=fixture({onWrite:(packet,socket)=>{if(packet.name==='set_protocol')socket.writableResult=false;}});t.after(()=>f.dispose());
  const rejected=assert.rejects(f.connection.start());await f.socket.waitForWrite('set_protocol');await flush();
  assert.equal(f.socket.writes.length,1);assert.equal(f.connection.inspect().sender?.queuedCount,1);
  f.socket.feed('login','disconnect',{reason:{text:'启动屏障中的断开'}});f.socket.emit('end');f.socket.closePeer();
  await rejected;await f.connection.close(100);
  assert.deepEqual(f.socket.writes.map(record=>record.packet.name),['set_protocol']);
  assert.deepEqual(f.reduced.map(packet=>packet.data.name),['disconnect']);assert.deepEqual(f.reduced.at(-1)?.data.params.reason,{text:'启动屏障中的断开'});
  assert.equal(f.ready.length,0);assert.equal(f.disconnects,1);assert.equal(f.connection.inspect().closed,true);assert.equal(f.connection.inspect().pendingProtocolWork,0);assert.deepEqual(f.failures,[]);
});
test('同批尾帧compress和压缩disconnect在EOF后保留理由且不产生回复',{timeout:5000},async t=>{
  const f=fixture();t.after(()=>f.dispose());await f.start();const writes=f.socket.writes.length;
  const compression=networkFrame({state:'login',name:'compress',params:{threshold:0}},null);
  const disconnect=networkFrame({state:'login',name:'disconnect',params:{reason:{text:'压缩切换后的末尾理由'}}},0);
  f.socket.emit('data',Buffer.concat([compression,disconnect]));f.socket.emit('end');f.socket.closePeer();await f.connection.close(100);
  assert.deepEqual(f.reduced.map(packet=>packet.data.name),['disconnect']);assert.deepEqual(f.reduced.at(-1)?.data.params.reason,{text:'压缩切换后的末尾理由'});
  assert.equal(f.socket.writes.length,writes);assert.equal(f.configurations.length,0);assert.equal(f.ready.length,0);
  assert.equal(f.connection.inspect().frame?.compressionThreshold,0);assert.equal(f.connection.inspect().frame?.nativeJobs,0);
  assert.equal(f.connection.inspect().closed,true);assert.equal(f.connection.inspect().pendingProtocolWork,0);assert.deepEqual(f.failures,[]);
});
test('真实zlib游戏编码在途关闭时不写效果，等待原生回调回收后才完整关闭',{timeout:5000},async t=>{
  const f=fixture({compressionThreshold:0});t.after(()=>f.dispose());await f.readyPlay();const operation=f.operation();
  const intent=operation.gamePort.issuerPort.issueIntent({kind:'interact',targetRef:'x'.repeat(1000000),expectedRevision:1},operation.context);
  const rejected=assert.rejects(operation.gamePort.send(intent,operation.context,operation.lease));
  for(let index=0;index<64&&f.connection.inspect().frame?.nativeJobs!==1;index++)await Promise.resolve();
  assert.equal(f.connection.inspect().frame?.nativeJobs,1);assert.equal(f.connection.inspect().sender?.encodingCount,1);
  const closing=f.connection.close(100);await rejected;await closing;
  assert.equal(f.socket.writes.filter(record=>record.packet.name==='fixture_effect').length,0);
  assert.equal(f.connection.inspect().frame?.nativeJobs,0);assert.equal(f.connection.inspect().frame?.encodingCount,0);assert.equal(f.connection.inspect().sender?.encodingCount,0);
  assert.equal(f.connection.inspect().sender?.pendingWriteCount,0);assert.equal(f.connection.inspect().pendingProtocolWork,0);assert.equal(f.connection.inspect().closed,true);
  assert.equal(f.guardState.uncertain,0);f.arbiter.dispose();f.factory.dispose();assert.equal(f.clock.pendingCount,0);assert.deepEqual(f.failures,[]);
  assert.ok(f.boundaries.every(record=>record.disposed));assert.equal(getEventListeners(f.controller.signal,'abort').length,0);
  for(const event of ['data','end','connect','drain','error','close'])assert.equal(f.socket.listenerCount(event),0,event);
});

test('受托父取消只阻断逻辑，显式close才结束Socket且沿用首清理期限',{timeout:5000},async t=>{
  const f=fixture({deferCloseOnAbort:true});t.after(()=>f.dispose());await f.readyPlay();const operation=f.operation();
  f.setCleanupDeadline(75);f.clock.advanceTo(5);const writes=f.socket.writes.length,ready=f.ready.length;f.controller.abort();
  assert.equal(f.connection.inspect().closing,true);assert.equal(f.connection.inspect().closed,false);assert.equal(f.connection.inspect().closeDeadlineMonoMs,75);
  assert.equal(f.socket.ends,0);assert.equal(f.socket.destroys,0);assert.equal(f.domain.closes,0);
  await assert.rejects(operation.gamePort.send(operation.intent,operation.context,operation.lease));
  f.socket.feed('play','fixture_sync',{...f.sync,synchronized:{...allSync}});f.socket.feed('play','ping',{id:78});await flush();
  assert.equal(f.socket.writes.length,writes);assert.equal(f.ready.length,ready);assert.equal(f.socket.ends,0);assert.deepEqual(f.failures,[]);
  f.setCleanupDeadline(500);f.clock.advanceTo(12);const closing=f.connection.close(500);assert.equal(f.connection.close(900),closing);
  assert.equal(f.socket.ends,1);assert.equal(f.connection.inspect().closeDeadlineMonoMs,75);await closing;
  assert.deepEqual(f.domain.closeDeadlines,[75]);assert.equal(f.socket.ends,1);assert.equal(f.connection.inspect().closed,true);assert.equal(f.disconnects,1);assert.deepEqual(f.failures,[]);
});
test('真实Session异步服务先释放，正式连接驱动Socket随后关闭且不延长首期限',{timeout:5000},async t=>{
  const f=fixture({game:false}),entered=deferred(),released=deferred(),ready=deferred();
  /** @type {ReturnType<typeof createBotSession>} */let session;
  /** @type {{connection:ReturnType<ReturnType<typeof createMinecraftConnectionDriver>['createConnection']>|null}} */const live={connection:null};
  /** @type {string[]} */const order=[];
  const endSocket=f.socket.end.bind(f.socket);f.socket.end=()=>{order.push('socketEnd');return endSocket();};
  const driver=createMinecraftConnectionDriver({...f.driverOptions,getSessionSnapshot:()=>session.inspect()});
  session=createBotSession({sessionRef:'connection-a',clock:f.clock,connectionKey:'controlled-endpoint',connectTimeoutMs:1000,cleanupTimeoutMs:100,
    driver:{createConnection:options=>{assert.equal(options.deferCloseOnAbort,true);const connection=driver.createConnection(options);live.connection=connection;return connection;}},
    eventSink:event=>{if(event.type==='ready')ready.resolve(undefined);}});
  t.after(async()=>{released.resolve(undefined);await session.dispose();await f.dispose();});
  assert.equal(session.connect().status,'accepted');await f.socket.waitForWrite('login_start');await flush();
  f.socket.feed('login','success',{username:'Steve',uuid:steveUuid,properties:[]});await f.socket.waitForWrite('settings');await flush();
  f.socket.feed('configuration','finish_configuration');await f.socket.waitForWrite('finish_configuration');await flush();
  f.socket.feed('play','fixture_sync',{...f.sync,synchronized:{...allSync}});await ready.promise;assert.equal(session.inspect().state,'ready');
  session.registerConnectionResource(async()=>{order.push('serviceStarted');entered.resolve(undefined);await released.promise;order.push('serviceFinished');});
  session.disconnect('serviceOrderedClose');const closing=session.whenClosed();assert.ok(closing);await entered.promise;assert.ok(live.connection);const connection=live.connection;
  assert.equal(f.socket.ends,0);assert.equal(connection.inspect().closing,true);assert.equal(connection.inspect().closeDeadlineMonoMs,100);
  f.clock.advanceTo(15);session.disconnect('repeatClose');await flush();assert.equal(f.socket.ends,0);assert.equal(f.domain.closes,0);
  released.resolve(undefined);const result=await closing;await flush();assert.equal(result.status,'settled');assert.deepEqual(result.pending,[]);assert.deepEqual(result.issues,[]);
  assert.deepEqual(order,['serviceStarted','serviceFinished','socketEnd']);assert.equal(f.socket.ends,1);assert.deepEqual(f.domain.closeDeadlines,[100]);
  assert.equal(connection.inspect().closeDeadlineMonoMs,100);assert.equal(connection.inspect().closed,true);assert.equal(session.inspect().state,'idle');assert.equal(f.clock.pendingCount,0);assert.deepEqual(f.failures,[]);
});

/** @param {{dns:boolean}} options */
function pendingSessionFixture({dns}) {
  /** @type {string[]} */const order=[];
  const f=fixture({game:false,domainClose:()=>{order.push('domainClose');return /** @type {true} */(true);}});
  const dnsEntered=deferred(),dnsResult=deferred(),serviceEntered=deferred(),serviceReleased=deferred();
  /** @type {ReturnType<typeof createBotSession>} */let session;
  /** @type {{connection:ReturnType<ReturnType<typeof createMinecraftConnectionDriver>['createConnection']>|null}} */const live={connection:null};
  let socketCreations=0;
  const endSocket=f.socket.end.bind(f.socket);f.socket.end=()=>{order.push('socketEnd');return endSocket();};
  if(!dns)f.socket.connect=address=>{f.socket.connects.push({...address});return f.socket;};
  const driver=createMinecraftConnectionDriver({...f.driverOptions,endpoint:{host:dns?'pending-dns.fixture':'127.0.0.1',port:25565},
    getSessionSnapshot:()=>session.inspect(),createSocket:()=>{socketCreations++;return f.socket;},
    lookup:async()=>{dnsEntered.resolve(undefined);return /** @type {{address:string,family:number}} */(await dnsResult.promise);}});
  session=createBotSession({sessionRef:'connection-a',clock:f.clock,connectionKey:'pending-endpoint',connectTimeoutMs:1000,cleanupTimeoutMs:100,
    driver:{createConnection:options=>{assert.equal(options.deferCloseOnAbort,true);const connection=driver.createConnection(options);live.connection=connection;return connection;}}});
  async function startClosing() {
    assert.equal(session.connect().status,'accepted');if(dns)await dnsEntered.promise;else await flush();assert.ok(live.connection);
    session.registerConnectionResource(async()=>{order.push('serviceStarted');serviceEntered.resolve(undefined);await serviceReleased.promise;order.push('serviceFinished');});
    f.clock.advanceTo(5);session.disconnect('pendingConnectionClose');const closing=session.whenClosed();assert.ok(closing);await serviceEntered.promise;
    return {connection:live.connection,closing};
  }
  async function dispose(){dnsResult.resolve({address:'127.0.0.1',family:4});serviceReleased.resolve(undefined);await session.dispose();await f.dispose();}
  return {f,session,order,dnsResult,serviceReleased,startClosing,dispose,get socketCreations(){return socketCreations;}};
}
test('真实Session服务收尾挂起时迟到DNS成功不建Socket或误报，服务完成后无Socket亦完整关闭',{timeout:5000},async t=>{
  const p=pendingSessionFixture({dns:true});t.after(()=>p.dispose());const {f,session}=p;const {connection,closing}=await p.startClosing();
  assert.equal(connection.inspect().closeDeadlineMonoMs,105);assert.equal(connection.inspect().connector?.pendingConnectWork,1);
  assert.equal(f.socket.ends,0);assert.equal(f.socket.destroys,0);assert.equal(f.domain.closes,0);
  p.dnsResult.resolve({address:'127.0.0.1',family:4});await flush();
  assert.equal(p.socketCreations,0);assert.equal(connection.inspect().connector?.socketCreated,false);assert.equal(connection.inspect().connector?.pendingConnectWork,0);
  assert.equal(f.socket.ends,0);assert.equal(f.socket.destroys,0);assert.equal(f.domain.closes,0);assert.deepEqual(f.failures,[]);
  f.clock.advanceTo(15);session.disconnect('repeatPendingClose');p.serviceReleased.resolve(undefined);const result=await closing;await flush();
  assert.equal(result.status,'settled');assert.deepEqual(result.pending,[]);assert.deepEqual(result.issues,[]);assert.equal(session.inspect().isolated,false);assert.equal(session.inspect().state,'idle');
  assert.equal(connection.inspect().closed,true);assert.equal(connection.inspect().closeDeadlineMonoMs,105);assert.equal(connection.inspect().connector?.state,'closed');
  assert.equal(connection.inspect().connector?.socketCreated,false);assert.equal(connection.inspect().connector?.pendingConnectWork,0);
  assert.deepEqual(p.order,['serviceStarted','serviceFinished','domainClose']);assert.deepEqual(f.domain.closeDeadlines,[105]);
  assert.equal(f.socket.ends,0);assert.equal(f.socket.destroys,0);assert.equal(f.clock.pendingCount,0);assert.deepEqual(f.failures,[]);
});
test('真实Session服务收尾挂起时迟到Socket连接不提前关闭或误报，服务完成后按首期限关闭',{timeout:5000},async t=>{
  const p=pendingSessionFixture({dns:false});t.after(()=>p.dispose());const {f,session}=p;const {connection,closing}=await p.startClosing();
  assert.equal(p.socketCreations,1);assert.equal(f.socket.connects.length,1);assert.equal(connection.inspect().closeDeadlineMonoMs,105);
  f.socket.emit('connect');await flush();
  assert.equal(f.socket.ends,0);assert.equal(f.socket.destroys,0);assert.equal(f.domain.closes,0);assert.equal(f.socket.writes.length,0);assert.deepEqual(f.failures,[]);
  f.clock.advanceTo(15);session.disconnect('repeatPendingClose');p.serviceReleased.resolve(undefined);const result=await closing;await flush();
  assert.equal(result.status,'settled');assert.deepEqual(result.pending,[]);assert.deepEqual(result.issues,[]);assert.equal(session.inspect().isolated,false);assert.equal(session.inspect().state,'idle');
  assert.equal(connection.inspect().closed,true);assert.equal(connection.inspect().closeDeadlineMonoMs,105);assert.equal(connection.inspect().connector?.socketClosed,true);
  assert.deepEqual(p.order,['serviceStarted','serviceFinished','socketEnd','domainClose']);assert.deepEqual(f.domain.closeDeadlines,[105]);
  assert.equal(f.socket.ends,1);assert.equal(f.socket.destroys,0);assert.equal(f.socket.writes.length,0);assert.equal(f.clock.pendingCount,0);assert.deepEqual(f.failures,[]);
});

/** @param {FixtureOptions} [options] */
function realSessionFixture(options={}) {
  const f=fixture({...options,game:false});
  /** @type {ReturnType<typeof createBotSession>} */let session;
  /** @type {ReturnType<ReturnType<typeof createMinecraftConnectionDriver>['createConnection']>|null} */let connection=null;
  /** @type {SessionSnapshot[]} */const ready=[];
  const driver=createMinecraftConnectionDriver({...f.driverOptions,getSessionSnapshot:()=>session.inspect()});
  session=createBotSession({sessionRef:options.sessionRef??'connection-a',clock:f.clock,connectionKey:'scope-fixture',connectTimeoutMs:1000,cleanupTimeoutMs:100,
    driver:{createConnection:options=>{connection=driver.createConnection(options);return connection;}},
    eventSink:event=>{if(event.type==='ready')ready.push(event.snapshot);}});
  async function play() {
    assert.equal(session.connect().status,'accepted');await f.socket.waitForWrite('login_start');await flush();
    f.socket.feed('login','success',{username:'Steve',uuid:steveUuid,properties:[]});await f.socket.waitForWrite('settings');await flush();
    f.socket.feed('configuration','finish_configuration');await f.socket.waitForWrite('finish_configuration');await flush();
  }
  async function synchronize() {
    const scope=f.domain.sessionPorts[0].read();assert.ok(scope);
    f.socket.feed('play','fixture_sync',{...f.sync,dimensionEpoch:scope.dimensionEpoch,executionGeneration:scope.executionGeneration,synchronized:{...allSync}});
    await flush();
  }
  async function dispose(){await session.dispose();await f.dispose();assert.equal(f.clock.pendingCount,0);}
  return {f,session,ready,play,synchronize,dispose,get connection(){return connection;}};
}
test('玩家主动重生在死亡会话队头写一次，保活校正、服务端自动重生与两个角色隔离',{timeout:8000},async t=>{
  /** @type {ReturnType<typeof realSessionFixture>} */let first;
  first=realSessionFixture({domainReduce:packet=>{
    if(packet.data.name==='respawn')first.f.domain.sessionPorts[0].rebuildWorld('minecraft:overworld','respawn');
  }});
  const second=realSessionFixture({sessionRef:'connection-b'}), players=playerApplicationFixture();
  const roles=players.bots.map((bot,index)=>({...bot,session:index===0?first.session:second.session}));
  const app=createPlayerApplication({bots:roles,allowedBotNames:roles.map(bot=>bot.name),defaultBotName:roles[0].name});
  const wire=createPacketBoundary({state:'play',direction:'toServer',data:minecraftProtocolData});
  t.after(async()=>{wire.dispose();await app.dispose();await Promise.all([first.dispose(),second.dispose()]);await players.close();});
  await Promise.all([first.play(),second.play()]);
  for(const body of [first,second]){body.f.domain.sessionPorts[0].bindWorld('minecraft:overworld');await body.synchronize();}
  let sequence=0;const signal=new AbortController().signal;
  const request=()=>({requestKey:'respawn-'+ ++sequence,signal});
  const listed=/** @type {any} */(await app.call('get_game_context',{intent:'roles'},request()));
  const [a,b]=listed.data.roles.map(/** @param {any} role */role=>role.roleRef);
  /** @param {string} roleRef */
  const respawn=async roleRef=>/** @type {any} */(await app.call('control_session',{intent:'respawn',roleRef},request()));
  const commands=()=>first.f.socket.writes.filter(row=>row.packet.name==='client_command');
  assert.equal((await respawn(a)).outcome,'not_applicable');
  const port=first.f.domain.sessionPorts[0];
  first.f.socket.writableResult=false;first.f.socket.feed('play','ping',{id:1});await first.f.socket.waitForWrite('pong');await flush();
  port.awaitRespawn();
  let fakeReads=0;
  assert.equal(await first.connection?.requestRespawn({get signal(){fakeReads++;return signal;},isCurrent:()=>{fakeReads++;return true;}}),'notWritten');
  assert.equal(fakeReads,0);
  for(const receipt of await Promise.all([respawn(a),respawn(a)])){
    assert.equal(receipt.kind,'accepted');assert.equal(receipt.data.connection.state,'waitingRespawn');
  }
  assert.equal((await respawn(b)).outcome,'not_applicable');assert.equal(commands().length,0);
  first.session.correctPosition();
  first.f.socket.drain();await first.f.socket.waitForWrite('client_command');await flush();
  assert.equal(commands().length,1);const {name,params}=commands()[0].packet;
  assert.deepEqual(params,{actionId:'perform_respawn'});assert.deepEqual(wire.encode({name,params}),Buffer.from([9,0]));
  assert.equal(first.session.inspect().state,'synchronizing');assert.equal((await respawn(a)).kind,'accepted');
  await first.synchronize();assert.equal(first.session.inspect().state,'synchronizing');
  first.f.socket.feed('play','respawn');await flush();await first.synchronize();assert.equal(first.session.inspect().state,'ready');
  assert.equal(commands().length,1);
  first.f.socket.writableResult=false;first.f.socket.feed('play','ping',{id:2});await first.f.socket.waitForWrite('pong',2);await flush();
  port.awaitRespawn();assert.equal((await respawn(a)).kind,'accepted');
  first.f.socket.feed('play','respawn');await flush();first.f.socket.drain();await first.synchronize();
  assert.equal(first.session.inspect().state,'ready');assert.equal(commands().length,1);
  assert.equal(second.f.socket.writes.filter(row=>row.packet.name==='client_command').length,0);
  assert.equal(second.session.inspect().state,'ready');
});

test('真实会话的配置转换先于领域重置，首次绑定和同世界重生采用当前范围',{timeout:5000},async t=>{
  /** @type {ReturnType<typeof realSessionFixture>} */let r;
  /** @type {SessionSnapshot[]} */const resets=[];
  r=realSessionFixture({onConfiguration:()=>resets.push(r.session.inspect())});t.after(()=>r.dispose());await r.play();
  const port=r.f.domain.sessionPorts[0],first=port.read();assert.ok(first);assert.equal(first.configurationEpoch,1);
  assert.equal(resets[0].state,'synchronizing');assert.equal(resets[0].dimensionEpoch,1);
  port.bindWorld('minecraft:overworld');const bound=port.read();assert.ok(bound);assert.equal(bound.dimensionEpoch,first.dimensionEpoch);
  r.f.clock.advanceTo(500);port.rebuildWorld('minecraft:overworld','respawn');
  assert.equal(port.read()?.dimensionEpoch,bound.dimensionEpoch+1);assert.equal(r.session.inspect().state,'synchronizing');
  assert.deepEqual([...r.f.clock.tasks.values()].map(task=>task.deadline),[1000]);
  await r.synchronize();assert.equal(r.session.inspect().state,'ready');const before=r.session.inspect();
  r.f.clock.advanceTo(2000);r.f.socket.feed('play','start_configuration');await r.f.socket.waitForWrite('settings',2);await flush();
  assert.equal(resets[1].state,'synchronizing');assert.equal(resets[1].dimensionEpoch,before.dimensionEpoch+1);assert.equal(port.read()?.configurationEpoch,2);
  r.f.socket.feed('configuration','finish_configuration');await r.f.socket.waitForWrite('finish_configuration',2);await flush();
  const reset=port.read();assert.ok(reset);port.bindWorld('minecraft:overworld');assert.equal(port.read()?.dimensionEpoch,reset.dimensionEpoch);
  await r.synchronize();assert.equal(r.session.inspect().state,'ready');assert.equal(r.ready.length,2);assert.deepEqual(r.f.failures,[]);
});
test('真实会话死亡等待继续处理保活与服务器输入，ready不越过重生请求',{timeout:5000},async t=>{
  const r=realSessionFixture();t.after(()=>r.dispose());await r.play();const port=r.f.domain.sessionPorts[0];port.bindWorld('minecraft:overworld');await r.synchronize();
  assert.equal(r.session.inspect().state,'ready');const before=r.session.inspect();
  port.awaitRespawn();assert.equal(r.session.inspect().state,'waitingRespawn');assert.equal(r.f.clock.pendingCount,0);
  r.f.clock.advanceTo(20000);r.f.socket.feed('play','keep_alive',{keepAliveId:-9223372036854775808n});await r.f.socket.waitForWrite('keep_alive');await flush();
  assert.deepEqual(r.f.socket.writes.at(-1)?.packet.params,{keepAliveId:-9223372036854775808n});
  r.f.socket.feed('play','fixture_sync',{...r.f.sync,executionGeneration:r.session.inspect().executionGeneration,synchronized:{...allSync}});await flush();
  assert.equal(r.session.inspect().state,'waitingRespawn');assert.equal(r.ready.length,1);
  port.beginRespawnRequest();port.rebuildWorld('minecraft:overworld','respawn');await r.synchronize();
  assert.equal(r.session.inspect().state,'ready');assert.equal(r.session.inspect().dimensionEpoch,before.dimensionEpoch+1);assert.equal(r.ready.length,2);assert.deepEqual(r.f.failures,[]);
});
test('驱动关闭先撤销领域转换端口，父会话仍可读时也不能再变更范围',{timeout:5000},async t=>{
  const f=fixture();t.after(()=>f.dispose());await f.readyPlay();const port=f.domain.sessionPorts[0],before=f.snapshot;
  const closing=f.connection.close(100);
  assert.equal(port.read(),null);assert.equal(port.rebuildWorld('minecraft:overworld','respawn'),null);assert.equal(port.awaitRespawn(),null);assert.equal(port.beginRespawnRequest(),null);assert.equal(port.correctPosition(),null);
  assert.equal(f.snapshot,before);await closing;assert.deepEqual(f.failures,[]);
});

test('位置归约先关闭游戏入口，背压与ACK之间的新请求均不插入PosRot',{timeout:5000},async t=>{
  const entered=deferred(),released=deferred();
  /** @type {ReturnType<typeof fixture>} */let f;
  /** @type {ReturnType<ReturnType<typeof fixture>['operation']>|null} */let old=null;
  /** @type {Promise<void>|null} */let ackAttempt=null;
  f=fixture({domainReduce:packet=>{if(packet.data.name==='position'){entered.resolve(undefined);return released.promise;}},
    onWrite:(packet,socket)=>{if(packet.name==='teleport_confirm'){socket.writableResult=false;const context=f.factory.beginOperation({botRef:f.snapshot.sessionRef,permissions:['interact']},100);
      const game=f.connection.gamePort;assert.ok(game);const intent=game.issuerPort.issueIntent({kind:'interact',targetRef:'during-ack',expectedRevision:1},context);
      assert.ok(old);ackAttempt=assert.rejects(game.send(intent,context,old.lease),/** @param {any} error */error=>error.code==='gameNotReady');}}});
  t.after(async()=>{released.resolve(undefined);await f.dispose();});await f.readyPlay();old=f.operation();
  f.socket.writableResult=false;await old.gamePort.send(old.intent,old.context,old.lease);
  const queuedIntent=old.gamePort.issuerPort.issueIntent({kind:'interact',targetRef:'queued-before-position',expectedRevision:1},old.context);
  const queued=assert.rejects(old.gamePort.send(queuedIntent,old.context,old.lease));
  f.socket.feed('play','position',{teleportId:41,x:101,y:70,z:-3,yaw:450,pitch:120});await entered.promise;
  assert.equal(f.connection.inspect().correctionPending,true);
  await assert.rejects(old.gamePort.send(queuedIntent,old.context,old.lease),/** @param {any} error */error=>error.code==='gameNotReady');
  released.resolve(undefined);await flush();f.socket.drain();await f.socket.waitForWrite('teleport_confirm');await flush();
  assert.ok(ackAttempt);await ackAttempt;await queued;
  assert.equal(f.socket.writes.filter(record=>record.packet.name==='position_look').length,0);assert.equal(f.connection.inspect().correctionPending,true);
  f.factory.cancel(old.context.operationRef,'cancelAction');f.changeSnapshot({executionGeneration:f.snapshot.executionGeneration+1});
  f.socket.drain();await f.socket.waitForWrite('position_look');await flush();
  assert.equal(f.connection.inspect().correctionPending,false);assert.deepEqual(f.socket.writes.slice(-2).map(record=>record.packet.name),['teleport_confirm','position_look']);
  assert.deepEqual(f.socket.writes.at(-1)?.packet.params,{x:101,y:70,z:-3,yaw:450,pitch:120,onGround:false});
  assert.equal(f.socket.writes.filter(record=>record.packet.name==='fixture_effect').length,1);assert.deepEqual(f.failures,[]);
});
test('ACK实际写入后关闭原连接不发PosRot，不调用完成或重放ACK',{timeout:5000},async t=>{
  /** @type {ReturnType<typeof fixture>} */let f;let completed=0;
  f=fixture({domainReduce:packet=>packet.data.name==='position'?{...positionReplyFixture(packet.data.params),complete:()=>{completed++;return true;}}:undefined,
    onWrite:packet=>{if(packet.name==='teleport_confirm')f.controller.abort('closeAfterAck');}});
  t.after(()=>f.dispose());await f.readyPlay();f.socket.feed('play','position',{teleportId:7,x:1,y:64,z:2,yaw:90,pitch:0});await f.socket.waitForWrite('teleport_confirm');await flush();await f.connection.close(100);
  assert.equal(f.socket.writes.filter(record=>record.packet.name==='teleport_confirm').length,1);assert.equal(f.socket.writes.filter(record=>record.packet.name==='position_look').length,0);assert.equal(completed,0);
  f.socket.feed('play','position',{teleportId:7});await flush();assert.equal(f.socket.writes.filter(record=>record.packet.name==='teleport_confirm').length,1);
});
test('ACK后PosRot写回调失败保留一次写入事实，回复不标完成也不重发',{timeout:5000},async t=>{
  let completed=0;
  const f=fixture({domainReduce:packet=>packet.data.name==='position'?{...positionReplyFixture(packet.data.params),complete:()=>{completed++;return true;}}:undefined,
    onWrite:(packet,socket)=>{if(packet.name==='position_look'){socket.autoComplete=false;socket.complete(socket.writes.length-1,new Error('position callback failed'));}}});
  t.after(()=>f.dispose(true));await f.readyPlay();f.socket.feed('play','position',{teleportId:7,x:1,y:64,z:2,yaw:90,pitch:0});await f.socket.waitForWrite('position_look');await flush();
  assert.equal(f.connection.inspect().closing,true);assert.equal(f.connection.inspect().correctionPending,true);assert.equal(completed,0);
  assert.equal(f.socket.writes.filter(record=>record.packet.name==='teleport_confirm').length,1);assert.equal(f.socket.writes.filter(record=>record.packet.name==='position_look').length,1);
  f.socket.feed('play','position',{teleportId:7});await flush();assert.equal(f.socket.writes.filter(record=>record.packet.name==='position_look').length,1);
});
test('死亡等待仍确认当前实体校正，回复完成不恢复ready或建立新期限',{timeout:5000},async t=>{
  const r=realSessionFixture();t.after(()=>r.dispose());await r.play();r.f.domain.sessionPorts[0].bindWorld('minecraft:overworld');await r.synchronize();
  r.f.domain.sessionPorts[0].awaitRespawn();r.f.socket.feed('play','position',{teleportId:7,x:1,y:64,z:2,yaw:90,pitch:0});await r.f.socket.waitForWrite('position_look');await flush();
  assert.equal(r.session.inspect().state,'waitingRespawn');assert.equal(r.ready.length,1);assert.equal(r.f.clock.pendingCount,0);assert.deepEqual(r.f.failures,[]);
});

test('客户端位置撤销只属于有效metadata归约，不能借用传送回复资格或在处理后重放',async t=>{
  let calls=0;
  const f=fixture({domainReduce:(packet)=>{
    if(packet.data.name==='entity_metadata'){
      const port=f.domain.sessionPorts[0],before=port.read();assert.ok(before);
      assert.equal(port.correctPosition(),null);
      const changed=port.invalidateClientPosition();assert.ok(changed);
      assert.equal(changed.executionGeneration,before.executionGeneration+1);calls++;
    }
  }});t.after(()=>f.dispose());await f.play();
  const port=f.domain.sessionPorts[0];assert.equal(port.invalidateClientPosition(),null);
  const confirmations=f.socket.writes.filter(record=>record.packet.name==='teleport_confirm').length;
  f.socket.feed('play','entity_metadata',{entityId:7,metadata:[]});await flush();
  assert.equal(calls,1);assert.equal(port.invalidateClientPosition(),null);assert.equal(port.correctPosition(),null);
  assert.equal(f.socket.writes.filter(record=>record.packet.name==='teleport_confirm').length,confirmations);
  assert.deepEqual(f.failures,[]);
});

test('metadata归约失败后撤销入口关闭，终止连接不能沿用旧位置资格',async()=>{
  const f=fixture({domainReduce:packet=>{if(packet.data.name==='entity_metadata')throw new Error('metadata failure');}});await f.play();
  const port=f.domain.sessionPorts[0];f.socket.feed('play','entity_metadata',{entityId:7,metadata:[]});await flush();
  assert.ok(f.connection.inspect().failure);assert.equal(port.invalidateClientPosition(),null);assert.equal(port.correctPosition(),null);
  await f.dispose();
});
