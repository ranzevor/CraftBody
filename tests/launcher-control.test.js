import test from 'node:test';
import assert from 'node:assert/strict';
import { createContextFactory } from '../src/application/actionContext.js';
import { createLauncherTransport } from '../src/bootstrap/launcherTransport.js';
import { createEquipmentControls } from '../src/bootstrap/runtimeBot.js';
import { createControlArbiter } from '../src/scheduler/controlArbiter.js';
import { FakeClock } from './helpers/fakeClock.js';
import { EventEmitter } from 'node:events';
import { setImmediate as turn } from 'node:timers/promises';
import { createOrderedPacketSender, OrderedPacketSenderError } from '../src/adapters/minecraft/orderedPacketSender.js';

/** @typedef {import('../src/bootstrap/launcherTransport.js').Draw} Draw */
/** @typedef {import('../src/bootstrap/launcherTransport.js').Ports} Ports */
/** @typedef {import('../src/contracts/kernel.js').ActionContext} Context */

function fixture(){
  const clock=new FakeClock(),sessionRef='held-bow';
  const scope={sessionRef,epoch:1,configurationEpoch:1,dimensionEpoch:1,entityRevision:1};
  /** @type {import('../src/contracts/kernel.js').SessionSnapshot} */
  const session={sessionRef,epoch:1,dimensionEpoch:1,executionGeneration:1,state:'ready',gameVersion:'1.21.1',
    dimensionRef:'minecraft:overworld',isolated:false};
  const contexts=createContextFactory({sessionRef,botRef:sessionRef,clock,getSnapshot:()=>session,
    permissions:['equipment','window','itemUse'],cleanupTimeoutMs:100,
    advanceExecution:()=>{},settleExecution:async()=>true,isolate:assert.fail});
  const arbiter=createControlArbiter({clock,getSnapshot:()=>session,validateContext:contexts.validate,writeFrame:()=>{},
    settleOwner:async()=>({settled:true}),isolate:assert.fail,maxInputDurationMs:1000,cleanupTimeoutMs:100});
  /** @type {Map<string,Context>} */const owners=new Map();
  const controls=createEquipmentControls(arbiter.controlPort,owners);
  const returning=contexts.beginOperation({botRef:sessionRef,permissions:['equipment','window','itemUse']},500);
  const other=contexts.beginOperation({botRef:sessionRef,permissions:['equipment','window']},1000);
  const living={usingItemRequested:true,requestedHand:'main',source:{kind:'serverMetadata',sequence:1}};
  const domain={playerPort:{snapshot:()=>({scope,abilities:{gamemode:0},metadataFlags:{living}})},
    inventoryPort:{window:()=>({window:null})}};
  const issuerPort={},items={same:true,conflict:false};
  let selection={scope,selected:0,source:'server'};
  const draw=/** @type {Draw} */(/** @type {unknown} */({domain,issuer:issuerPort,selection,activated:1,ended:false,
    equipment:{choice:{slot:36}},hand:{canStop:()=>items.same&&!items.conflict,
      observe:()=>{items.conflict||=!items.same;return !items.conflict;}}}));
  /** @type {number[]} */const sent=[];
  /** @type {Ports['selectHotbar']} */
  async function selectHotbar(index,context,check){
    const acquired=controls.acquire(context,['equipment','hand']);
    if(!acquired)throw new Error('主手被占用');
    try{
      assert.ok(arbiter.controlPort.validateLease(acquired.lease,context,['equipment','hand']).valid);
      assert.ok(check());
      sent.push(index);selection={scope,selected:index,source:'sent'};
      return {status:'selected',selectedHotbarSlot:index,sentToServer:true,serverCorrectionSlot:null};
    }finally{acquired.release();}
  }
  const transport=createLauncherTransport(/** @type {Ports} */(/** @type {unknown} */({
    clock,getDomain:()=>domain,getGame:()=>({issuerPort}),snapshot:()=>({scope}),selection:()=>selection,selectHotbar
  })));
  const retract=()=>controls.stopLauncher(returning,async()=>await transport.retract(draw,returning)==='restored');
  return {clock,arbiter,controls,owners,living,returning,other,sent,retract,selectHotbar,transport,draw,items,contexts};
}

test('保留蓄力收弓切到相邻槽后，等待服务端停用期间其他换装不能抢主手',async()=>{
  const f=fixture(),pending=f.retract();
  await Promise.resolve();
  assert.deepEqual(f.sent,[1]);
  await assert.rejects(f.selectHotbar(2,f.other,()=>true),/主手被占用/);
  f.living.usingItemRequested=false;f.living.source.sequence++;f.clock.advanceTo(20);
  assert.ok(await pending);
  assert.deepEqual(f.sent,[1,0]);
  await f.selectHotbar(2,f.other,()=>true);
  assert.deepEqual(f.sent,[1,0,2]);
});

test('等待停用时逐包锁存临时换手和后继使用，已经停用后发生位置校正不补回原选槽',async()=>{
  for(const phase of ['weapon','restart','correction','old']){
    const f=fixture(),{clock,living,draw,transport,returning}=f;
    const pending=transport.retract(draw,returning);
    await Promise.resolve();
    assert.deepEqual(f.sent,[1]);
    if(phase==='weapon'){
      f.items.same=false;transport.observe(draw.domain);
      f.items.same=true;transport.observe(draw.domain);
    }
    living.usingItemRequested=false;
    if(phase==='old'){
      clock.advanceTo(20);await Promise.resolve();
      assert.deepEqual(f.sent,[1]);
    }
    living.source.sequence++;transport.observe(draw.domain);
    if(phase==='restart'){
      living.usingItemRequested=true;living.source.sequence++;transport.observe(draw.domain);
    }
    if(phase==='correction')f.contexts.cancel(returning.operationRef,'positionCorrection');
    clock.advanceTo(50);
    assert.equal(await pending,phase==='old'?'restored':'changed',phase);
    assert.deepEqual(f.sent,phase==='old'?[1,0]:[1],phase);
  }
});

test('启动写出未收到确认时不沿用旧空闲，恢复只认实际切槽之后的停用位',async()=>{
  for(const phase of ['timeout','conflict','early','confirmed','again','queued','other','attempted']){
    const active=['queued','other','attempted'].includes(phase);
    const clock=new FakeClock(),scope={sessionRef:'draw',epoch:1,configurationEpoch:1,dimensionEpoch:1,entityRevision:1};
    const life=new AbortController(),action=new AbortController();
    const context={...scope,clock,operationRef:'charge',contextRef:'shoot',parentContextRef:null,executionGeneration:1,
      authorizationScope:{botRef:'draw',permissions:['itemUse','equipment']},signal:action.signal,deadlineMonoMs:3000,operationDeadlineMonoMs:3000};
    const cleanup={...scope,clock,contextRef:'stop',operationRef:'charge',signal:life.signal,cleanupDeadlineMonoMs:4000};
    const living={usingItemRequested:false,requestedHand:null,source:{kind:'serverMetadata',sequence:2}};
    let sequence=3,conflict=false,selection={scope,selected:0,source:'server'};
    /** @type {number[]} */const writes=[];
    /** @type {boolean[]} */const results=[];
    const socket=Object.assign(new EventEmitter(),{
      write(/** @type {Buffer} */ bytes,/** @type {()=>void} */ done){writes.push(bytes[0]);done();return true;}
    });
    const sender=createOrderedPacketSender({socket,clock,signal:life.signal,isCurrent:()=>true,isConnected:()=>true,
      encode:body=>body,onFailure:error=>{
        assert.equal(phase,'attempted');assert.equal(error.code,'writeUncertain');
      }});
    const domain={worldPort:{receiveSequence:()=>sequence},entityPort:{readClientSnapshot:()=>({value:{ticks:4}})},playerPort:{snapshot:()=>({scope,
      position:{position:{x:0,y:0,z:0,yaw:0,pitch:0}},abilities:{gamemode:0},metadataFlags:{living}})},
      inventoryPort:{window:()=>({window:null}),selection:{read:()=>selection,
        record(/** @type {object} */ before,/** @type {number} */ selected){
          if(before!==selection||selected!==1)return false;
          selection={scope,selected,source:'sent'};return true;
        }}}};
    /** @typedef {import('../src/contracts/effects.js').EffectIntent} Intent */
    const issuerPort={issueIntent:(/** @type {Intent} */ intent)=>intent},token={};
    /** @type {ReturnType<typeof createLauncherTransport>} */let transport;
    /** @param {Intent} intent @param {number} id */
    const commit=(intent,id)=>sender.enqueue(Buffer.from([id]),{signal:life.signal,deadlineMonoMs:4000,
      commit:write=>transport.write(intent,write)});
    const game={issuerPort,async send(/** @type {Intent} */ intent){
      const result=await commit(intent,1);
      if(active){
        Object.assign(living,{usingItemRequested:true,requestedHand:'main'});
        living.source.sequence=++sequence;
      }
      transport.submitted(intent,context,false);
      action.abort();return result;
    }};
    const draw={domain,issuer:issuerPort,selection,equipment:{choice:{slot:36,stack:{id:'minecraft:bow'}}},
      hand:{observe:()=>!conflict,canStop:()=>!conflict,status:()=>({dirty:false,loaded:null})},
      began:null,ticks:null,activated:0,ready:false,ended:false};
    const ports={clock,getDomain:()=>domain,getGame:()=>game,snapshot:()=>({scope}),selection:()=>selection,
      nextSequence:()=>1,reserve:()=>token,validate:()=>true,viewReady:()=>true,register:()=>({}),confirm:()=>true,
      validateRecovery:(/** @type {object} */ key,/** @type {object} */ owner)=>key===token&&owner===cleanup,
      release(/** @type {object} */ key,/** @type {boolean} */ ok){assert.equal(key,token);results.push(ok);},
      async sendRelease(/** @type {string} */ targetRef,/** @type {object} */ key,/** @type {any} */ owner){
        const intent=/** @type {Intent} */(/** @type {unknown} */({kind:'itemUse',targetRef}));
        transport.bindRelease(intent,key,owner);
        assert.deepEqual(transport.encodeRelease(intent,owner),{name:'held_item_slot',params:{slotId:1}});
        if(!active)return commit(intent,2);
        return sender.enqueue(Buffer.from([2]),{signal:life.signal,deadlineMonoMs:4000,commit:write=>{
          if(phase==='attempted')transport.write(intent,write);
          living.usingItemRequested=false;living.source.sequence=++sequence;
          transport.observe(/** @type {Draw} */(/** @type {unknown} */(draw)).domain);
          assert.equal(transport.validRelease(key,owner,targetRef),false);
          throw new OrderedPacketSenderError(phase==='other'?'unrelated':'cleanupCommitRejected','收弓提交已失效。');
        }});
      }};
    transport=createLauncherTransport(/** @type {Ports} */(/** @type {unknown} */(ports)));
    const data={sentToServer:false,started:false,attackCount:0};
    const result=await transport.run(/** @type {Parameters<typeof transport.run>[0]} */(/** @type {unknown} */(
      {draw,context,game,input:{intent:'charge'},data,lease:{expiresAtMonoMs:3000},heldUntil:3000})));
    assert.ok(result.closing);assert.equal(result.reason,active?'stopped':'unconfirmed');
    assert.equal(data.sentToServer,true);assert.equal(data.started,active?true:null);
    if(phase==='conflict')conflict=true;
    if(phase==='early')living.source.sequence=++sequence;
    const done=transport.cleanup(context,cleanup);
    if(active){
      if(phase==='queued')await done;
      else await assert.rejects(done,{code:phase==='other'?'commitRejected':'writeUncertain'});
      assert.deepEqual(writes,phase==='attempted'?[1,2]:[1]);assert.deepEqual(results,[true]);
      sender.stop('test');await sender.settle(4100);assert.equal(clock.pendingCount,0);continue;
    }
    await turn();
    assert.deepEqual(writes,phase==='conflict'?[1]:[1,2]);
    if(!conflict)assert.deepEqual(results,[]);
    if(phase==='confirmed'||phase==='again'){
      living.source.sequence=++sequence;transport.observe(/** @type {Draw} */(/** @type {unknown} */(draw)).domain);
      if(phase==='again'){
        living.usingItemRequested=true;living.source.sequence=++sequence;
        transport.observe(/** @type {Draw} */(/** @type {unknown} */(draw)).domain);
      }
      clock.advanceTo(20);
    }else clock.advanceTo(4000);
    await done;
    assert.deepEqual(results,[phase==='confirmed'||phase==='again'],phase);
    sender.stop('test');await sender.settle(4100);assert.equal(clock.pendingCount,0);
  }
});

test('等待校正、切槽和还装保留同一份收尾租约，不重复申请或提前释放',async()=>{
  const f=fixture(),{controls,arbiter,returning,other}=f;
  const pending=controls.stopLauncher(returning,async()=>{
    const [lease]=arbiter.inspect().leases;
    assert.deepEqual([...lease.resources].sort(),['equipment','hand','itemUse','window']);
    await f.clock.waitUntil(20);
    await f.selectHotbar(1,returning,()=>true);
    await f.selectHotbar(0,returning,()=>true);
    const access=controls.acquire(returning,['window','hand','equipment']);
    assert.equal(access?.lease,lease);assert.ok(access);
    const claim=arbiter.recoveryPort.reserve(access.lease,returning);
    assert.equal(arbiter.recoveryPort.release(claim,true).status,'released');
    access.release();
    assert.equal(arbiter.inspect().leases[0],lease);
    assert.equal(f.owners.get(returning.operationRef),returning);
    assert.equal(controls.acquire(other,['window','hand','equipment']),null);
    await f.selectHotbar(4,returning,()=>true);
    return true;
  });
  assert.equal(controls.acquire(other,['window','hand']),null);
  assert.equal(controls.acquire({...returning},['equipment','hand']),null);
  assert.equal(controls.acquire(returning,['view']),null);
  f.clock.advanceTo(20);
  assert.ok(await pending);
  assert.deepEqual(f.sent,[1,0,4]);
  assert.equal(f.owners.size,0);
  assert.equal(arbiter.inspect().leases.length,0);
});

test('收弓超时或异常释放独占租约，不在原期限后切回',async()=>{
  const f=fixture(),pending=f.retract();
  await Promise.resolve();
  f.clock.advanceTo(f.returning.deadlineMonoMs);
  assert.equal(await pending,false);
  assert.deepEqual(f.sent,[1]);
  assert.equal(f.owners.size,0);
  await assert.rejects(f.controls.stopLauncher(f.other,async()=>{throw new Error('停用回包缺失');}),/停用回包缺失/);
  assert.equal(f.owners.size,0);
  assert.equal(f.arbiter.inspect().leases.length,0);
});
