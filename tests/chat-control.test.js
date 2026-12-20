import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { FakeClock } from './helpers/fakeClock.js';
import { createChatControl } from '../src/bootstrap/chatControl.js';
import { createInventoryActionTransport } from '../src/bootstrap/inventoryActionTransport.js';
import { createContextFactory } from '../src/application/actionContext.js';
import { createControlArbiter } from '../src/scheduler/controlArbiter.js';
import { createOrderedPacketSender, readOrderedWriteAttempt } from '../src/adapters/minecraft/orderedPacketSender.js';
import { createPacketBoundary } from '../src/adapters/minecraft/packetBoundary.js';
import { minecraftProtocolData } from '../src/adapters/minecraft/protocolData.js';

/** @typedef {import('../src/contracts/effects.js').EffectIntent} Intent */
/** @typedef {import('../src/contracts/kernel.js').ActionContext} Context */
/** @typedef {import('../src/contracts/kernel.js').ControlLease} Lease */
/** @typedef {NonNullable<ReturnType<Parameters<typeof createChatControl>[0]['getGame']>>} Game */
const turn=()=>new Promise(resolve=>setImmediate(resolve));
const input={message:'  消息 🌾  ',timeoutMs:100,confirmEcho:true};

/** @param {import('node:test').TestContext} t @param {string} mode */
function fixture(t,mode){
  const clock=new FakeClock(),sessionRef='chat-control',life=new AbortController(),cancel=new AbortController();
  const getSnapshot=()=>({sessionRef,epoch:1,dimensionEpoch:1,executionGeneration:1,dimensionRef:'minecraft:overworld',
    isolated:false,state:/** @type {const} */('ready'),gameVersion:/** @type {const} */('1.21.1')});
  const contexts=createContextFactory({getSnapshot,sessionRef,botRef:'player',permissions:['chat','window'],clock,
    cleanupTimeoutMs:30,advanceExecution:()=>{},settleExecution:async()=>true,isolate:()=>{}});
  const arbiter=createControlArbiter({clock,getSnapshot,validateContext:contexts.validate,writeFrame:()=>{},
    settleOwner:async()=>({settled:true}),isolate:()=>{},maxInputDurationMs:1000,cleanupTimeoutMs:30});
  const controls=arbiter.controlPort;
  let active=true,eligible=true,attempts=0,notifications=0;
  /** @type {(value:boolean)=>void} */let echo=()=>{};
  const result=new Promise(/** @param {(value:boolean)=>void} resolve */ resolve=>{echo=resolve;});
  /** @type {Parameters<typeof createChatControl>[0]['getDomain']} */
  const getDomain=()=>active?domain:null;
  const domain={chatPort:{reserve:(/** @type {string} */ text)=>{
    assert.equal(text,input.message);
    return {ok:/** @type {const} */(true),delivery:{valid:()=>eligible,written:(/** @type {unknown} */ proof)=>{
      notifications++;return readOrderedWriteAttempt(proof)===true;},result,cancel:()=>echo(false)}};
  }}};
  /** @type {Buffer[]} */const writes=[];
  const socket=Object.assign(new EventEmitter(),{write(/** @type {Buffer} */ bytes,/** @type {(e?:Error|null)=>void} */ done){
    attempts++;
    if(mode==='uncertain'){const error=new Error('传输中断');done(error);throw error;}
    writes.push(Buffer.from(bytes));done();return true;
  }});
  const protocol=createPacketBoundary({state:'play',direction:'toServer',data:minecraftProtocolData});
  const sender=createOrderedPacketSender({socket,clock,signal:life.signal,isCurrent:()=>true,isConnected:()=>true,
    encode:bytes=>{
      if(mode==='switch')active=false;
      if(mode==='change')eligible=false;
      if(mode==='cancel')cancel.abort();
      if(mode==='expire')clock.advanceTo(100);
      return bytes;
    },onFailure:()=>{}});
  /** @type {Game} */let game;
  const chat=createChatControl({contexts,controls,botRef:'player',getDomain,getGame:()=>game,ready:()=>true});
  const transport=createInventoryActionTransport({clock,sessionRef,chat,validateContext:contexts.validate,
    validateLease:(lease,c,resources)=>controls.validateLease(/** @type {Lease} */(lease),c,
      /** @type {readonly import('../src/contracts/kernel.js').ControlResource[]} */(resources)),
    getGamePort:()=>null,onSubmitted:()=>assert.fail('消息不得走库存点击'),onUncertain:()=>assert.fail('没有库存变动')});
  /** @type {null|(()=>unknown)} */let commit=null;
  const guard=transport.createGameGuard(()=>{assert.ok(commit);return commit();});
  const source={issuerPort:guard.issuerPort,send:(/** @type {Intent} */ intent,/** @type {Context} */ c,/** @type {Lease} */ lease)=>{
    assert.deepEqual(c.authorizationScope.permissions,['chat']);assert.deepEqual(lease.resources,['chat']);
    assert.equal(intent.kind,'chat');assert.equal(intent.targetRef,'public');
    assert.throws(()=>transport.encodeEffect({...intent},c));
    return sender.enqueue(protocol.encode(transport.encodeEffect(intent,c)),{signal:c.signal,deadlineMonoMs:c.deadlineMonoMs,
      commit:write=>{commit=write;try{
        const receipt=guard.sendPort.commit(intent,c,lease);
        if(receipt.status!=='accepted')throw new Error(receipt.reason);
        return receipt;
      }finally{commit=null;}}});
  }};
  game=/** @type {Game} */(/** @type {unknown} */(source));
  t.after(async()=>{
    cancel.abort();sender.stop();await sender.settle(clock.nowMonoMs()+100);life.abort();protocol.dispose();
    arbiter.dispose();contexts.dispose();assert.equal(clock.pendingCount,0);
  });
  return {chat,clock,cancel,echo,writes,protocol,guard,contexts,arbiter,counts:()=>({attempts,notifications})};
}

test('普通聊天经当前权限、控制租约和有序写端发出，等待回显时不再占用其他资源',async t=>{
  const f=fixture(t,'normal'),promise=f.chat.send(input,f.cancel.signal);
  await turn();assert.equal(f.writes.length,1);
  const packet=f.protocol.decode(f.writes[0]).data;
  assert.equal(packet.name,'chat_message');assert.equal(packet.params.message,input.message);
  assert.equal(typeof packet.params.timestamp,'bigint');assert.equal(typeof packet.params.salt,'bigint');
  assert.equal(packet.params.signature,undefined);assert.equal(packet.params.offset,0);
  assert.deepEqual(packet.params.acknowledged,Buffer.alloc(3));
  assert.equal((await f.chat.send(input,f.cancel.signal)).data.reason,'chatBusy');
  assert.deepEqual(f.counts(),{attempts:1,notifications:1});
  f.echo(true);const sent=await promise;
  assert.equal(sent.outcome,'achieved');assert.equal(sent.data.echo,'observed');
  assert.equal(f.arbiter.inspect().leases.length,0);
});

test('编码后复核原连接、聊天资格和父期限，拒绝时不写出，实际写入失败保留未知',async t=>{
  for(const mode of ['switch','change','expire','cancel','uncertain']){
    const f=fixture(t,mode),attempt=await f.chat.send(input,f.cancel.signal);
    assert.equal(f.writes.length,0,mode);
    const n=mode==='uncertain'?1:0;
    assert.deepEqual(f.counts(),{attempts:n,notifications:n},mode);
    assert.equal(attempt.outcome,n?'unknown':'unmet',mode);
    assert.equal(attempt.data.sentToServer,n?null:false,mode);
    assert.equal(f.arbiter.inspect().leases.length,0);
  }
});

test('发送后等待中断或到期，不能把已写出说成未发送，也不派发第二条',async t=>{
  for(const mode of ['interrupt','deadline']){
    const f=fixture(t,mode),pending=f.chat.send(input,f.cancel.signal);
    await turn();
    if(mode==='interrupt')f.cancel.abort();else f.clock.advanceTo(100);
    const result=await pending;
    assert.equal(result.outcome,'unknown');assert.equal(result.data.reason,'echoUnconfirmed');
    assert.equal(result.data.sentToServer,true);assert.equal(result.data.echo,'unconfirmed');
    f.echo(true);assert.equal(f.writes.length,1);assert.equal(f.arbiter.inspect().leases.length,0);
  }
});
