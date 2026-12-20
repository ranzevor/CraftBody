import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { setImmediate as turn } from 'node:timers/promises';
import { createDismountControl } from '../src/bootstrap/dismountControl.js';
import { createWakeControl } from '../src/bootstrap/wakeControl.js';
import { createInventoryActionTransport } from '../src/bootstrap/inventoryActionTransport.js';
import { createContextFactory } from '../src/application/actionContext.js';
import { createControlArbiter } from '../src/scheduler/controlArbiter.js';
import { createOrderedPacketSender, readOrderedWriteAttempt } from '../src/adapters/minecraft/orderedPacketSender.js';
import { createPacketBoundary } from '../src/adapters/minecraft/packetBoundary.js';
import { minecraftProtocolData } from '../src/adapters/minecraft/protocolData.js';
import { createPlayerEntity } from '../src/world/playerEntity.js';
import { FakeClock } from './helpers/fakeClock.js';
import { playerLogin } from './helpers/playerIdentity.js';

/** @typedef {import('../src/contracts/effects.js').EffectIntent} Intent */
/** @typedef {import('../src/contracts/kernel.js').ActionContext} Context */
/** @typedef {import('../src/contracts/kernel.js').ControlLease} Lease */
/** @typedef {NonNullable<ReturnType<Parameters<typeof createWakeControl>[0]['getGame']>>} Game */
const entityId=321,bed={x:7,y:64,z:-2};

/** @param {import('node:test').TestContext} t */
function fixture(t){
  const clock=new FakeClock(),life=new AbortController(),cancel=new AbortController();
  const {sessionRef,epoch,dimensionEpoch}=playerLogin().scope;
  let executionGeneration=1;
  const getSnapshot=()=>({sessionRef,epoch,dimensionEpoch,executionGeneration,dimensionRef:'minecraft:overworld',
    isolated:false,state:/** @type {const} */('ready'),gameVersion:/** @type {const} */('1.21.1')});
  const contexts=createContextFactory({getSnapshot,sessionRef,botRef:'player',permissions:['wake','dismount','hand','motion'],clock,
    cleanupTimeoutMs:30,advanceExecution:()=>{},settleExecution:async()=>true,isolate:()=>assert.fail('角色不应隔离')});
  const arbiter=createControlArbiter({clock,getSnapshot,validateContext:contexts.validate,writeFrame:()=>{},
    settleOwner:async()=>({settled:true}),isolate:()=>assert.fail('控制不应隔离'),maxInputDurationMs:1000,cleanupTimeoutMs:30});
  const controls=arbiter.controlPort;
  const health={food:20,saturation:5};
  const position={teleportId:1,flags:0,x:8,y:64,z:-2,yaw:0,pitch:0};
  let sequence=4;
  function createActor(){
    const player=createPlayerEntity({identityInput:playerLogin({entityId}),clock,isCurrent:()=>true,
      onPositionInvalidation:()=>{
        executionGeneration++;arbiter.safetyPort.invalidate();contexts.invalidateAll('positionCorrection');return true;
      },onSleepingPositionInvalidation:()=>true,onDeath:()=>true});
    player.applyHealth({sequence:2,health:20,...health});
    player.applyAbilities({sequence:3,flags:0,flyingSpeed:Math.fround(0.05),walkingSpeed:Math.fround(0.1)});
    return player;
  }
  let actor=createActor();
  actor.applyPosition({sequence,...position}).complete();
  function pose(value=0){actor.applyMetadataEntry({sequence:++sequence,entryOrdinal:0,key:6,type:'pose',value});}
  /** @param {typeof bed|null} value */
  function sleepPosition(value){actor.applyMetadataEntry({sequence:++sequence,entryOrdinal:0,key:14,type:'optional_block_pos',value});}
  function sleep(){pose(2);sleepPosition(bed);}
  function replaceActor(){
    const {metadata}=actor.snapshot();
    actor.dispose();actor=createActor();
    // 复用数值 ID 和两项输入序号，只有实体实例发生变化。
    for(const key of [6,14]){
      const entry=metadata.entries[key];
      assert.ok(entry.lastInput);
      actor.applyMetadataEntry({sequence:entry.lastInput.sequence,entryOrdinal:0,key,type:entry.type,value:entry.value});
    }
  }
  function correct(){actor.applyPosition({sequence:++sequence,...position,teleportId:2}).complete();}
  function die(){actor.applyHealth({sequence:++sequence,health:0,...health});}
  const state={ready:true,attempts:0,accepted:0,encoded:0,fence:0,fake:false,fail:false,
    beforeCommit:()=>{},onSequence:()=>{}};
  /** @type {import('../src/contracts/entity-client.js').PassengerState|null} */
  let passenger={ride:null,departed:null,sequence:0};
  function mount(id=12){
    const ride=Object.freeze({entityId:id,incarnation:1,sequence:++sequence});
    passenger={ride,departed:null,sequence};
  }
  function leave(removed=false){
    passenger={ride:null,departed:removed?null:passenger?.ride??null,sequence:++sequence};
  }
  const ports={playerPort:{snapshot:()=>actor.snapshot()},entityPort:{passenger:()=>passenger},worldPort:{receiveSequence:()=>{
    state.onSequence();return Math.max(state.fence,sequence);
  }}};
  let domain=ports;
  /** @type {Buffer[]} */const writes=[];
  const socket=Object.assign(new EventEmitter(),{write(/** @type {Buffer} */ bytes,/** @type {(error?:Error|null)=>void} */ done){
    state.attempts++;
    if(state.fail){const error=new Error('写出中断');done(error);throw error;}
    writes.push(Buffer.from(bytes));done();return true;
  }});
  const protocol=createPacketBoundary({state:'play',direction:'toServer',data:minecraftProtocolData});
  const sender=createOrderedPacketSender({socket,clock,signal:life.signal,isCurrent:()=>true,isConnected:()=>true,
    encode:bytes=>{state.encoded++;state.beforeCommit();return bytes;},onFailure:()=>{}});
  /** @type {Game} */let game;
  const wake=createWakeControl({contexts,controls,botRef:'player',getDomain:()=>domain,getGame:()=>game,ready:()=>state.ready});
  const dismount=createDismountControl({contexts,controls,botRef:'player',getDomain:()=>domain,getGame:()=>game,ready:()=>state.ready});
  const transport=createInventoryActionTransport({clock,sessionRef,wake,dismount,validateContext:contexts.validate,
    validateLease:(lease,c,resources)=>controls.validateLease(/** @type {Lease} */(lease),c,
      /** @type {readonly import('../src/contracts/kernel.js').ControlResource[]} */(resources)),
    getGamePort:()=>null,onSubmitted:()=>assert.fail('起床不能走库存提交'),onUncertain:()=>assert.fail('起床不变更库存')});
  /** @type {null|(()=>unknown)} */let commit=null;
  const guard=transport.createGameGuard(()=>{
    assert.ok(commit);
    if(state.fake)return Object.freeze({status:'accepted',backpressured:false});
    const receipt=commit();
    if(readOrderedWriteAttempt(receipt)===true)state.accepted++;
    return receipt;
  });
  /** @type {{intent:Intent,context:Context,lease:Lease}[]} */const issued=[];
  const source={issuerPort:guard.issuerPort,send:(/** @type {Intent} */ intent,/** @type {Context} */ context,/** @type {Lease} */ lease)=>{
    issued.push({intent,context,lease});
    const bytes=protocol.encode(transport.encodeEffect(intent,context));
    return sender.enqueue(bytes,{signal:context.signal,deadlineMonoMs:context.deadlineMonoMs,commit:write=>{
      commit=write;
      try{
        const receipt=guard.sendPort.commit(intent,context,lease);
        if(receipt.status!=='accepted')throw new Error(receipt.reason);
        return receipt;
      }finally{commit=null;}
    }});
  }};
  game=/** @type {Game} */(/** @type {unknown} */(source));
  function replaceConnection(){
    const replacement=transport.createGameGuard(()=>assert.fail('旧请求不能切到新连接写入'));
    game={...game,issuerPort:replacement.issuerPort};
  }
  const run=()=>wake.wake(100,cancel.signal);
  async function advance(ms=25){clock.advanceTo(clock.nowMonoMs()+ms);await turn();}
  t.after(async()=>{
    cancel.abort();sender.stop();await sender.settle(clock.nowMonoMs()+100);life.abort();protocol.dispose();
    assert.equal(sender.inspect().queuedCount,0);assert.equal(sender.inspect().pendingWriteCount,0);
    assert.equal(arbiter.inspect().leases.length,0);
    for(const {intent,context} of issued){
      assert.equal(dismount.valid(intent,context),false);
      assert.equal(wake.valid(intent,context),false);assert.equal(contexts.retire(context.operationRef),false);
    }
    assert.equal(clock.pendingCount,0);arbiter.dispose();contexts.dispose();actor.dispose();
  });
  return {state,clock,cancel,controls,contexts,arbiter,run,mount,leave,unavailable:()=>{passenger=null;},
    dismount:()=>dismount.dismount(100,cancel.signal),advance,pose,sleepPosition,sleep,replaceActor,die,correct,
    replaceDomain:()=>{domain={...ports};},replaceConnection,issued,writes,protocol,transport};
}

test('下车只发一次协议 767 离车位，不占移动或手部，位置校正不能代替新乘客列表',async t=>{
  const f=fixture(t);
  assert.equal((await f.dismount()).data.reason,'alreadyDismounted');assert.equal(f.issued.length,0);
  const other=f.contexts.beginOperation({botRef:'player',permissions:['motion','hand']},500);
  const held=f.controls.acquire(['motion','hand'],other);assert.equal(held.status,'granted');
  f.mount();const pending=f.dismount();await turn();
  assert.equal(f.issued.length,1);assert.equal(f.writes.length,1);
  assert.deepEqual([...f.writes[0]],[0x26,0,0,0,0,0,0,0,0,2]);
  const {intent,context,lease}=f.issued[0];
  assert.deepEqual(lease.resources,['dismount']);assert.equal(intent.kind,'dismount');
  assert.deepEqual(context.authorizationScope.permissions,['dismount']);
  assert.equal(f.controls.validateLease(held.lease,other,['motion','hand']).valid,true);
  assert.throws(()=>f.transport.encodeEffect(intent,context));
  assert.equal((await f.dismount()).data.reason,'dismountBusy');
  f.correct();await f.advance();assert.equal(f.clock.pendingCount,1);
  f.leave();await f.advance();
  const result=await pending;
  assert.equal(result.outcome,'achieved');assert.deepEqual(result.data,
    {wasRiding:true,dismounted:true,sentToServer:true,reason:null,message:null});
  assert.equal((await f.dismount()).data.sentToServer,false);assert.equal(f.writes.length,1);
  f.contexts.retire(other.operationRef);
});

test('下车前原乘坐、角色、连接、期限任一失效均不写出',async t=>{
  for(const mode of ['missing','cancel','expired','replacement','left','switched','connection','dead']){
    const f=fixture(t);f.pose();f.sleepPosition(null);f.mount();
    if(mode==='missing')f.unavailable();
    else f.state.beforeCommit=()=>{
      if(mode==='cancel')f.cancel.abort();
      if(mode==='expired')f.clock.advanceTo(100,{deferCallbacks:true});
      if(mode==='replacement')f.replaceActor();
      if(mode==='left')f.leave();
      if(mode==='switched'){f.leave();f.mount();}
      if(mode==='connection')f.replaceConnection();
      if(mode==='dead')f.die();
    };
    const result=await f.dismount();
    assert.equal(result.outcome,'unmet',mode);assert.equal(result.data.sentToServer,false);
    assert.equal(f.state.attempts,0);assert.equal(f.issued.length,mode==='missing'?0:1);
  }
});

test('原乘坐关系的移除、换乘后下车、迟到和写入不确定均不能补成下车成功',async t=>{
  for(const mode of ['removed','switched','again','timeout','stale','cancel','uncertain','fake','connection']){
    const f=fixture(t);f.mount();
    f.state.fail=mode==='uncertain';f.state.fake=mode==='fake';
    if(mode==='stale')f.state.fence=100;
    const pending=f.dismount();await turn();
    if(mode==='switched'||mode==='again'){f.leave();f.mount(mode==='switched'?15:12);}
    if(mode==='connection')f.replaceConnection();
    if(mode==='cancel')f.cancel.abort();
    if(mode==='timeout')f.clock.advanceTo(100,{deferCallbacks:true});
    if(!f.state.fail&&!f.state.fake)f.leave(mode==='removed');
    await f.advance(mode==='timeout'?0:25);
    const result=await pending;
    assert.equal(result.outcome,'unknown',mode);assert.equal(result.data.dismounted,null);
    assert.equal(result.data.sentToServer,f.state.fail||f.state.fake?null:true);
    if(f.state.fail||f.state.fake)assert.equal((await f.dismount()).data.reason,'dismountBusy');
    assert.equal(f.issued.length,1);
  }
});

test('起床独占自身控制，协议 767 写出原实体的 stop_sleeping，位置校正后只观察原实体离床',async t=>{
  const f=fixture(t);
  f.sleep();
  const other=f.contexts.beginOperation({botRef:'player',permissions:['motion','hand']},200);
  const held=f.controls.acquire(['motion','hand'],other);
  assert.equal(held.status,'granted');
  const pending=f.run();
  await turn();
  assert.equal(f.state.accepted,1);assert.equal(f.writes.length,1);
  assert.deepEqual([...f.writes[0]],[0x25,0xc1,0x02,2,0]);
  const packet=f.protocol.decode(f.writes[0]).data;
  assert.equal(packet.name,'entity_action');
  assert.deepEqual(packet.params,{entityId,actionId:'stop_sleeping',jumpBoost:0});
  const {intent,context,lease}=f.issued[0];
  assert.deepEqual(lease.resources,['wake']);assert.deepEqual(context.authorizationScope.permissions,['wake']);
  assert.equal(intent.targetRef,'player:'+entityId);
  assert.equal(f.controls.validateLease(held.lease,other,['motion','hand']).valid,true);
  assert.throws(()=>f.transport.encodeEffect(intent,context));
  assert.throws(()=>f.transport.encodeEffect({...intent},context));
  assert.equal((await f.run()).data.reason,'wakeBusy');
  f.correct();
  assert.equal(context.signal.reason,'positionCorrection');assert.equal(other.signal.reason,'positionCorrection');
  assert.equal(f.arbiter.inspect().leases.length,0);
  f.pose();await f.advance();assert.equal(f.clock.pendingCount,1);
  f.sleepPosition(null);await f.advance();
  const result=await pending;
  assert.equal(result.outcome,'achieved');
  assert.deepEqual(result.data,{wasSleeping:true,awake:true,sentToServer:true,reason:null,message:null});
  const repeat=await f.run();
  assert.equal(repeat.data.reason,'alreadyAwake');assert.equal(repeat.data.sentToServer,false);
  assert.equal(f.state.attempts,1);assert.equal(f.issued.length,1);
  f.contexts.retire(other.operationRef);
});

test('已醒、死亡、姿态与床位不完整或连接未就绪均不签发起床动作',async t=>{
  for(const mode of ['awake','dead','noBed','noPose','offline','cancelled']){
    const f=fixture(t);
    if(mode==='awake'){f.pose();f.sleepPosition(null);}
    else if(mode==='noBed')f.pose(2);
    else if(mode==='noPose')f.sleepPosition(bed);
    else {f.sleep();if(mode==='dead')f.die();if(mode==='offline')f.state.ready=false;if(mode==='cancelled')f.cancel.abort();}
    const result=await f.run();
    assert.equal(result.data.reason,mode==='awake'?'alreadyAwake':mode==='cancelled'?'cancelled':'wakeUnavailable',mode);
    assert.equal(result.outcome,mode==='awake'?'achieved':'unmet');assert.equal(result.data.sentToServer,false);
    assert.equal(f.issued.length,0);assert.equal(f.state.attempts,0);
  }
});

test('编码后至提交时再核验实体、连接、睡眠位置和期限，失效请求不会触及套接字',async t=>{
  for(const mode of ['entity','domain','connection','bed','awake','expired','cancelled','lastRead']){
    const f=fixture(t);f.sleep();
    const changeBed=()=>f.sleepPosition({...bed,x:bed.x+1});
    if(mode==='lastRead')f.state.onSequence=changeBed;
    f.state.beforeCommit=()=>{
      if(mode==='domain')f.replaceDomain();
      if(mode==='connection')f.replaceConnection();
      if(mode==='entity')f.replaceActor();
      if(mode==='bed')changeBed();
      if(mode==='awake'){f.sleepPosition(null);f.pose();}
      if(mode==='expired')f.clock.advanceTo(100);
      if(mode==='cancelled')f.cancel.abort();
    };
    const result=await f.run();
    assert.equal(f.state.encoded,1,mode);assert.equal(f.state.attempts,0,mode);
    assert.equal(result.outcome,'unmet');assert.equal(result.data.sentToServer,false);
    assert.equal(result.data.reason,mode==='expired'||mode==='cancelled'?mode:'notSent',mode);
  }
});

test('提交前被位置校正撤销的起床请求没有尝试写入，新请求仍可正常离床',async t=>{
  const f=fixture(t);f.sleep();
  f.state.beforeCommit=f.correct;
  const first=await f.run();
  assert.equal(first.data.reason,'notSent');assert.equal(first.data.sentToServer,false);
  assert.equal(f.issued[0].context.signal.reason,'positionCorrection');
  assert.equal(f.state.attempts,0);assert.equal(f.arbiter.inspect().leases.length,0);
  f.state.beforeCommit=()=>{};
  const next=f.run();await turn();
  f.pose();f.sleepPosition(null);await f.advance();
  assert.equal((await next).outcome,'achieved');assert.equal(f.state.attempts,1);
});

test('写入失败或只有仿造的收据时保持未知，不能自动重复发送起床动作',async t=>{
  for(const mode of ['fail','fake']){
    const f=fixture(t);f.sleep();f.state.fail=mode==='fail';f.state.fake=mode==='fake';
    const result=await f.run();
    assert.equal(result.outcome,'unknown');assert.equal(result.data.reason,'writeUnconfirmed');
    assert.equal(result.data.sentToServer,null);assert.equal(result.data.awake,null);
    assert.equal((await f.run()).data.reason,'wakeBusy');
    assert.equal(f.state.attempts,mode==='fail'?1:0);assert.equal(f.state.accepted,0);assert.equal(f.issued.length,1);
  }
});

test('起床须有写出之后的床位清空和姿态更新，两种输入顺序均可收敛',async t=>{
  const f=fixture(t);f.sleep();
  // 已收到但尚未归约的第 7、8 号输入不能作为本次起床的后置证据。
  f.state.fence=8;
  const pending=f.run();await turn();
  f.sleepPosition(null);f.pose();await f.advance();
  assert.equal(f.arbiter.inspect().leases.length,1);
  f.sleepPosition(null);await f.advance();
  assert.equal(f.arbiter.inspect().leases.length,1);
  f.pose();await f.advance();
  const result=await pending;
  assert.equal(result.outcome,'achieved');assert.equal(result.data.awake,true);assert.equal(f.state.attempts,1);
});

test('起床结果未知时，重复睡姿不能解锁写入，明确离床后重新入床可以起床',async t=>{
  const f=fixture(t);f.sleep();const first=f.run();await turn();await f.advance(100);
  assert.equal((await first).outcome,'unknown');assert.equal(f.writes.length,1);
  f.pose(2);
  assert.equal((await f.run()).data.reason,'wakeBusy');assert.equal(f.issued.length,1);
  f.pose();f.sleepPosition(null);f.sleep();
  const next=f.run();await turn();assert.equal(f.writes.length,2);
  f.sleepPosition(null);f.pose();await f.advance();
  assert.equal((await next).outcome,'achieved');
});

test('写出后超时、中止、死亡、新床或换代不算已醒，已确认的发送仍保留',async t=>{
  for(const mode of ['deadline','cancelled','dead','entity','domain','connection','bed','reentered','onlyPose','onlyBed']){
    const f=fixture(t);f.sleep();const pending=f.run();await turn();
    if(mode==='cancelled')f.cancel.abort();
    if(mode==='dead')f.die();
    if(mode==='entity'){f.replaceActor();f.pose();f.sleepPosition(null);}
    if(mode==='domain'){f.replaceDomain();f.pose();f.sleepPosition(null);}
    if(mode==='connection'){f.replaceConnection();f.pose();f.sleepPosition(null);}
    if(mode==='bed')f.sleepPosition({...bed,z:bed.z+1});
    if(mode==='reentered'){f.sleepPosition({...bed,z:bed.z+1});f.sleepPosition(null);f.pose();}
    if(mode==='onlyPose')f.pose();
    if(mode==='onlyBed')f.sleepPosition(null);
    await f.advance(mode==='deadline'?100:25);
    if(mode==='onlyPose'||mode==='onlyBed'){
      assert.equal(f.arbiter.inspect().leases.length,1,mode);
      await f.advance(75);
    }
    const result=await pending;
    assert.equal(result.outcome,'unknown',mode);assert.equal(result.data.reason,'wakeUnconfirmed',mode);
    assert.equal(result.data.sentToServer,true);assert.equal(result.data.awake,null);
    if(mode==='deadline')assert.equal((await f.run()).data.reason,'wakeBusy');
    assert.equal(f.issued.length,1);assert.equal(f.state.attempts,1);
  }
});
