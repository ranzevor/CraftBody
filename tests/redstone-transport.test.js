import assert from 'node:assert/strict';
import test from 'node:test';
import { EventEmitter } from 'node:events';
import { createBlockInteractionTransport } from '../src/bootstrap/blockInteractionTransport.js';
import { createInventoryActionTransport } from '../src/bootstrap/inventoryActionTransport.js';
import { createPacketBoundary } from '../src/adapters/minecraft/packetBoundary.js';
import { createOrderedPacketSender } from '../src/adapters/minecraft/orderedPacketSender.js';
import { minecraftProtocolData } from '../src/adapters/minecraft/protocolData.js';
import { minecraftBlockRules } from '../src/adapters/minecraft/blockRulesData.js';
import { minecraftEntityTypes } from '../src/adapters/minecraft/entityTypeData.js';
import { minecraftEntityMath as trig,minecraftShulkerSupplier } from '../src/adapters/minecraft/entityCollisionData.js';
import { createEntityClientStore } from '../src/physics/entityClientStore.js';
import { createContextFactory } from '../src/application/actionContext.js';
import { createControlArbiter } from '../src/scheduler/controlArbiter.js';
import { settleActionResult } from '../src/contracts/action-result.js';
import { FakeClock } from './helpers/fakeClock.js';

/** @typedef {import('../src/bootstrap/blockInteractionTransport.js').Domain} Domain */
/** @typedef {import('../src/bootstrap/blockInteractionTransport.js').Game} Game */
/** @typedef {import('../src/contracts/kernel.js').WorldReadContext} Read */
/** @typedef {import('../src/contracts/kernel.js').CleanupContext} Cleanup */
/** @typedef {import('../src/contracts/redstone.js').RedstoneRequest} Request */
const target={x:0,y:0,z:2};
const turn=()=>new Promise(resolve=>setImmediate(resolve));
/** @param {string} name @param {Record<string,string>} [properties] */
function rule(name,properties={}){
  const base=minecraftBlockRules.stateByName?.(name);assert.ok(base);
  const expected={...base.properties,...properties};
  for(let id=0;id<minecraftBlockRules.stateCount;id++){
    const value=minecraftBlockRules.stateById(id);
    if(value.name===base.name&&Object.keys(expected).every(k=>value.properties[k]===expected[k]))return value;
  }
  throw new Error('无此机关状态 '+name+JSON.stringify(properties));
}

/** @param {import('node:test').TestContext} t @param {string} [name] @param {Record<string,string>} [properties] */
function fixture(t,name='lever',properties={}){
  const clock=new FakeClock(),sessionRef='redstone',lifetime=new AbortController();
  const session=Object.freeze({sessionRef,epoch:1,dimensionEpoch:1,executionGeneration:1,state:/** @type {const} */('ready'),
    gameVersion:/** @type {const} */('1.21.1'),dimensionRef:'minecraft:overworld',isolated:false});
  const authority={botRef:sessionRef,permissions:['interact','view','window']};
  const contexts=createContextFactory({clock,sessionRef,...authority,getSnapshot:()=>session,cleanupTimeoutMs:500,
    advanceExecution:()=>{},settleExecution:async()=>true,isolate:()=>assert.fail()});
  const controls=createControlArbiter({clock,getSnapshot:()=>session,validateContext:contexts.validate,writeFrame:()=>{},
    settleOwner:async()=>({settled:true}),isolate:()=>assert.fail(),maxInputDurationMs:250,cleanupTimeoutMs:500});
  const context=contexts.beginOperation(authority,4000),acquired=controls.controlPort.acquire(['hand','view','window'],context);
  assert.equal(acquired.status,'granted');
  const lease=acquired.lease;
  const binding={sessionRef,epoch:1,dimensionEpoch:1,configurationEpoch:1,worldRevision:1};
  const read=(/** @type {Read} */ value)=>contexts.validate(value).valid||blocks.validResetRead(value);
  const entities=createEntityClientStore({binding,types:minecraftEntityTypes,clock,isCurrent:()=>true,validateRead:read,
    localEntityId:7,math:trig,shulkerSupplier:minecraftShulkerSupplier});
  let state=rule(name,properties),sequence=11,mode=0,yaw=0,pitch=0,selected=36,connected=true,held=false;
  let occluded=false,turns=0,correction={};
  const air=rule('air'),wall=rule('stone'),scope={...binding,entityRevision:1};
  const domain=/** @type {Domain} */(/** @type {unknown} */({
    entityPort:{readSnapshot:entities.readSnapshot,readClientSnapshot:entities.clientPort?.readSnapshot,readPlayerMode:()=>null},
    playerPort:{snapshot:()=>({abilities:{gamemode:mode},identity:{entityId:7},body:{eyePosition:{x:.5,y:1.62,z:-.5}},
      attributes:{attributes:[{key:'player.block_interaction_range',value:4.5}]},coverage:{player:true},
      metadataFlags:{living:{usingItemRequested:false}},position:{replyCompleted:true,lastCorrection:correction,position:{yaw,pitch}}})},
    inventoryPort:{window:()=>({scope,generation:0,window:null}),equipment:()=>({slots:{main:{slot:selected,item:{kind:held?'resolved':'empty'}}}})},
    worldPort:{receiveSequence:()=>sequence,readBorder:()=>({value:{bounds:{minX:-10,maxX:10,minZ:-10,maxZ:10}}}),
      /** @param {typeof target} p @param {Read} access */
      readBlock(p,access){
        const current=p.x===0&&p.y===0&&p.z===2?state:occluded&&p.z===1?wall:air;
        return {value:read(access)?{stateId:current.stateId,rule:current}:null,stateRevision:sequence};
      }}
  }));
  /** @type {Buffer[]} */const packets=[];
  let cancelAtWrite=false,resets=0;
  const socket=Object.assign(new EventEmitter(),{write(/** @type {Buffer} */bytes,/** @type {()=>void} */done){
    packets.push(Buffer.from(bytes));
    if(cancelAtWrite)contexts.cancel(context.operationRef,'interrupted');
    done();return true;
  }});
  const wire=createPacketBoundary({state:'play',direction:'toServer',data:minecraftProtocolData});
  let onEncode=()=>{};
  const sender=createOrderedPacketSender({socket,clock,signal:lifetime.signal,isCurrent:()=>true,isConnected:()=>connected,
    encode:async body=>{onEncode();return body;},onFailure:()=>{}});
  /** @type {Game} */let game;
  /** @type {ReturnType<typeof createInventoryActionTransport>} */let transport;
  /** @type {(()=>import('../src/adapters/minecraft/orderedPacketSender.js').WriteAcceptance)|null} */let writeNow=null;
  /** @type {object[]} */const effects=[];
  /** @type {object[]} */const confirmed=[];
  /** @type {object|null} */let reservation=null;
  const blocks=createBlockInteractionTransport({trig,getDomain:()=>domain,getGame:()=>connected?game:null,
    viewReady:(y,p)=>yaw===y&&pitch===p,canUseHand:()=>true,
    validate:(ctx,l,r)=>controls.controlPort.validateLease(l,ctx,r).valid,
    register:()=>{const effect=Object.freeze({});effects.push(effect);return effect;},
    confirm:(effect,ref,revision)=>{
      assert.ok(effects.includes(effect)&&!confirmed.includes(effect));assert.equal(ref,'block:0,0,2');
      assert.ok(revision>11);confirmed.push(effect);return true;
    },
    leverRecovery:{reserve:(ctx,l)=>reservation=controls.recoveryPort.reserve(l,ctx),release:controls.recoveryPort.release,
      validate:(token,cleanup)=>contexts.validateCleanup(cleanup).valid&&controls.recoveryPort.validate(token,cleanup).valid,
      send:(ref,claim,cleanup)=>{resets++;return transport.sendLeverReset(ref,claim,cleanup);}}
  });
  transport=createInventoryActionTransport({clock,sessionRef,validateContext:contexts.validate,
    validateLease:(l,ctx,resources)=>controls.controlPort.validateLease(/** @type {typeof lease} */(l),ctx,
      /** @type {readonly import('../src/contracts/kernel.js').ControlResource[]} */(resources)),
    getGamePort:()=>game,blockInteraction:blocks,onSubmitted:()=>assert.fail(),onUncertain:()=>assert.fail(),
    recovery:{snapshot:()=>assert.fail(),reserveLease:controls.recoveryPort.reserve,validateLease:controls.recoveryPort.validate,
      validateCleanup:contexts.validateCleanup,releaseLease:controls.recoveryPort.release}});
  const guard=transport.createGameGuard(()=>{assert.ok(writeNow);return writeNow();});
  /** @param {Buffer} body @param {AbortSignal} signal @param {number} deadlineMonoMs
   * @param {()=>import('../src/contracts/effects.js').SendReceipt} commit */
  const send=(body,signal,deadlineMonoMs,commit)=>sender.enqueue(body,{signal,deadlineMonoMs,commit:write=>{
    writeNow=write;
    try{const receipt=commit();assert.equal(receipt.status,'accepted');return receipt;}
    finally{writeNow=null;}
  }});
  game={issuerPort:guard.issuerPort,transactionPort:guard.transactionPort,
    send:async(intent,ctx,l)=>send(wire.encode(transport.encodeEffect(intent,ctx)),ctx.signal,ctx.deadlineMonoMs,()=>guard.sendPort.commit(intent,ctx,l)),
    sendCleanupReturn:async(intent,cleanup,claim)=>send(wire.encode(transport.encodeCleanupEffect(intent,cleanup)),cleanup.signal,
      cleanup.cleanupDeadlineMonoMs,()=>{assert.ok(guard.cleanupPort);return guard.cleanupPort.commit(intent,cleanup,claim);})};
  t.after(async()=>{
    contexts.cancel(context.operationRef,'closed');lifetime.abort();sender.stop();await sender.settle(clock.nowMonoMs()+500);
    controls.dispose();contexts.dispose();entities.dispose();wire.dispose();assert.equal(clock.pendingCount,0);
  });
  return {clock,packets,effects,confirmed,context,guard,domain,blocks,
    /** @param {Omit<Request,'x'|'y'|'z'> & Partial<typeof target>} input */
    run:input=>blocks.redstone({...target,...input},context,lease,async(y,p)=>{turns++;yaw=y;pitch=p;return true;}),
    occlude(){occluded=true;},turns:()=>turns,
    /** @param {number} count */
    async packet(count){
      await turn();assert.equal(packets.length,count);
      const data=wire.decode(packets[count-1]).data;
      assert.equal(data.name,'block_place');assert.equal(data.params.hand,0);assert.deepEqual(data.params.location,target);
      return data.params;
    },
    /** @param {number} id */
    ack:id=>blocks.acknowledge(domain,id),
    /** @param {Record<string,string>} props @param {string} [block] */
    change(props,block=name){
      state=rule(block,{...properties,...props});
      blocks.observeBlocks(domain,[{position:target,stateId:state.stateId}],++sequence);
    },
    cancel(){contexts.cancel(context.operationRef,'interrupted');},
    cancelAtSocket(){cancelAtWrite=true;},resets:()=>resets,
    close(){controls.controlPort.release(lease,context);return contexts.beginCleanup(context.operationRef);},
    /** @param {Cleanup} cleanup */
    clean:cleanup=>blocks.cleanup(context,cleanup),
    token:()=>reservation,
    disconnect(){connected=false;},turnAway(){yaw+=45;},correct(){correction={};},otherHand(){selected++;blocks.observeWindow(domain);},
    replaceConnection(){game={...game,issuerPort:transport.createGameGuard(()=>assert.fail('新连接不得接收旧机关操作')).issuerPort};},
    occupy(){held=true;blocks.observeWindow(domain);},creative(){mode=1;},
    /** @param {()=>void} fn */onEncode:fn=>{onEncode=fn;}
  };
}

/** @param {import('../src/contracts/action-result.js').ActionResult} result */
function facts(result){return /** @type {import('../src/contracts/redstone.js').RedstoneData} */(result.data);}
/** @param {import('../src/contracts/action-result.js').ActionResult} draft */
function settle(draft){return settleActionResult(draft,{status:'settled',issues:[],releasedResources:[],confirmedChanges:[],unknownEffects:[]});}

test('拉杆期望状态已满足不切换，主手单次切换同时要求目标更新和精确 ACK',async t=>{
  const f=fixture(t);
  const noop=await f.run({operation:'set_state',state:false});
  assert.equal(noop.outcome,'achieved');assert.equal(facts(noop).sentToServer,false);assert.equal(f.packets.length,0);
  const work=f.run({operation:'toggle'}),p=await f.packet(1);
  f.ack(p.sequence+1);f.change({powered:'true'});assert.equal(f.confirmed.length,0);
  f.blocks.acknowledge(/** @type {Domain} */({}),p.sequence);assert.equal(f.confirmed.length,0);
  f.ack(p.sequence);
  const result=await work;
  assert.equal(result.outcome,'achieved');assert.equal(facts(result).confirmedInteractions,1);
  assert.equal(facts(result).before,false);assert.equal(facts(result).after,true);assert.equal(f.confirmed.length,1);
});

test('已满足判断与选空快捷栏都先核验可见性，遮挡不泄漏目标和已有状态',async t=>{
  const f=fixture(t),request={...target,operation:/** @type {const} */('set_state'),state:false};
  f.occupy();
  assert.equal(f.blocks.redstoneNeedsHand(request,f.context),null);
  assert.equal(f.blocks.redstoneNeedsHand({...request,state:true},f.context),rule('lever').stateId);
  assert.equal((await f.run(request)).outcome,'achieved');
  f.occlude();
  for(const state of [true,false]){
    assert.equal(f.blocks.redstoneNeedsHand({...request,state},f.context),null);
    const result=await f.run({...request,state}),data=facts(result);
    assert.equal(result.outcome,'unmet');assert.equal(data.reason,'occluded');
    assert.deepEqual([data.block,data.before,data.after],[null,null,null]);
  }
  const far=await f.run({...request,z:8});
  assert.equal(facts(far).reason,'outOfReach');assert.equal(facts(far).block,null);
  assert.equal(f.turns(),0);assert.equal(f.packets.length,0);
});

test('同一遮挡后空气、水、未知轮廓、实体方块与机关的预检返回相同拒绝',async t=>{
  const action={operation:/** @type {const} */('toggle')};
  for(const block of ['air','water','oak_stairs','stone','lever','chest']){
    const f=fixture(t,block);f.occlude();
    assert.equal(f.blocks.redstoneNeedsHand({...target,...action},f.context),null,block);
    const result=await f.run(action);
    assert.equal(result.outcome,'unmet',block);
    assert.deepEqual(facts(result),{position:target,operation:'toggle',block:null,hand:null,face:null,before:null,after:null,
      sentToServer:false,confirmedInteractions:0,completedPulses:0,restored:null,handStatus:'unchanged',reason:'occluded'},block);
    assert.equal(f.turns(),0);assert.equal(f.packets.length,0);
  }
});

test('可见的上下半门、墙上按钮和拉杆均按实际轮廓写入命中点，不使用可见性探测的格边界',async t=>{
  for(const [name,properties,z,change] of /** @type {const} */([
    ['oak_door',{half:'upper',facing:'north'},13,{open:'true'}],
    ['oak_door',{half:'lower',facing:'north'},13,{open:'true'}],
    ['stone_button',{face:'wall',facing:'north'},14,{powered:'true'}],
    ['lever',{face:'wall',facing:'north'},10,{powered:'true'}]
  ])){
    const f=fixture(t,name,properties);
    const request={...target,operation:/** @type {const} */('toggle'),face:/** @type {const} */('north')};
    assert.equal(f.blocks.redstoneNeedsHand(request,f.context),rule(name,properties).stateId);
    const work=f.run(request),packet=await f.packet(1);
    assert.equal(packet.direction,2);assert.equal(packet.cursorZ,z/16);
    f.ack(packet.sequence);f.change(change);
    const result=await work;
    assert.equal(result.outcome,'achieved');
    assert.equal(facts(result).face,'north');assert.equal(facts(result).confirmedInteractions,1);
  }
});

test('重复器只按真实连续档位推进，比较器只确认期望模式',async t=>{
  const f=fixture(t,'repeater',{delay:'3'}),work=f.run({operation:'set_delay',delay:2});
  for(const [index,delay] of ['4','1','2'].entries()){
    const p=await f.packet(index+1);f.ack(p.sequence);
    assert.equal(f.confirmed.length,index);f.change({delay});
  }
  const result=await work;
  assert.equal(result.outcome,'achieved');assert.equal(facts(result).after,2);assert.equal(f.confirmed.length,3);
  const g=fixture(t,'comparator'),change=g.run({operation:'set_mode',mode:'subtract'}),p=await g.packet(1);
  g.change({powered:'true'});g.ack(p.sequence);assert.equal(g.confirmed.length,0);
  g.change({mode:'subtract',powered:'true'});
  assert.equal(facts(await change).after,'subtract');assert.equal(g.confirmed.length,1);
});

test('门、活板门与栅栏门按原格开闭，铁门和无关目标不交互',async t=>{
  for(const name of ['oak_door','copper_trapdoor','spruce_fence_gate']){
    const f=fixture(t,name),work=f.run({operation:'set_state',state:true}),p=await f.packet(1);
    f.ack(p.sequence);f.change({open:'true'});
    assert.equal((await work).outcome,'achieved');
  }
  for(const name of ['iron_door','stone','repeater']){
    const f=fixture(t,name);
    assert.equal(facts(await f.run({operation:'toggle'})).reason,'unsupportedTarget');assert.equal(f.packets.length,0);
  }
});

test('仅有 ACK 或仅有目标更新到期不重发，也不确认旁边的机关',async t=>{
  for(const ack of [true,false]){
    const f=fixture(t),work=f.run({operation:'toggle'}),p=await f.packet(1);
    if(ack)f.ack(p.sequence);else f.change({powered:'true'});
    f.blocks.observeBlocks(f.domain,[{position:{...target,x:1},stateId:1}],16);
    f.clock.advanceTo(4000);
    const result=await work;
    assert.equal(result.outcome,'unknown');assert.equal(facts(result).after,ack?null:true);
    assert.equal(facts(result).sentToServer,true);assert.equal(f.confirmed.length,0);assert.equal(f.packets.length,1);
  }
});

test('按钮脉冲保留短时供能采样，恢复后才开始脉冲间隔，不能指定任意脉宽',async t=>{
  const f=fixture(t,'stone_button',{face:'floor'});
  const unsupported=await f.run({operation:'pulse',durationMs:250});
  assert.equal(facts(unsupported).reason,'buttonDurationFixed');assert.equal(f.packets.length,0);
  const work=f.run({operation:'pulse',count:2,intervalMs:100}),p=await f.packet(1);
  f.change({powered:'true'});f.change({powered:'false'});f.ack(p.sequence);await turn();
  f.clock.advanceTo(99);await turn();assert.equal(f.packets.length,1);
  f.clock.advanceTo(100);const q=await f.packet(2);
  f.ack(q.sequence);f.change({powered:'true'});await turn();f.change({powered:'false'});
  const result=await work;
  assert.equal(result.outcome,'achieved');assert.equal(facts(result).completedPulses,2);
  assert.equal(facts(result).restored,true);assert.equal(facts(result).after,false);
});

test('拉杆保持到期仅复位一次，放开后才计入已完成脉冲',async t=>{
  const f=fixture(t),work=f.run({operation:'pulse',durationMs:250}),on=await f.packet(1);
  f.ack(on.sequence);f.change({powered:'true'});await turn();
  f.clock.advanceTo(249);await turn();assert.equal(f.packets.length,1);
  f.clock.advanceTo(250);const off=await f.packet(2);
  f.change({powered:'false'});f.ack(off.sequence);
  const result=await work;
  assert.equal(result.outcome,'achieved');assert.equal(facts(result).completedPulses,1);
  assert.equal(facts(result).restored,true);assert.equal(facts(result).confirmedInteractions,2);
});

test('取消拉杆脉冲后清理仅复位本次确认开启的原机关，不追加新脉冲',async t=>{
  const f=fixture(t),work=f.run({operation:'pulse',count:2,durationMs:300}),on=await f.packet(1);
  f.ack(on.sequence);f.change({powered:'true'});await turn();f.cancel();
  const draft=await work,cleanup=f.close(),claim=f.token();
  assert.ok(claim&&f.guard.cleanupPort);
  assert.throws(()=>f.guard.cleanupPort?.issueIntent({kind:'interact',targetRef:'block:0,0,3',expectedRevision:null},cleanup,claim));
  const clean=f.clean(cleanup);const off=await f.packet(2);
  f.change({powered:'false'});f.ack(off.sequence);
  await clean;await f.clean(cleanup);
  const result=settle(draft);
  assert.equal(result.outcome,'partial');assert.equal(facts(result).reason,'cancelled');
  assert.equal(facts(result).restored,true);assert.equal(facts(result).completedPulses,0);
  assert.equal(f.confirmed.length,2);assert.equal(f.packets.length,2);
});

test('下降沿编码中断且尚未写出，保留已确认上升沿，收尾使用独立序号复位一次',async t=>{
  const f=fixture(t),work=f.run({operation:'pulse',durationMs:100}),on=await f.packet(1);
  f.ack(on.sequence);f.change({powered:'true'});await turn();
  f.onEncode(()=>{f.onEncode(()=>{});f.cancel();});
  f.clock.advanceTo(100);
  const draft=await work,cleanup=f.close();
  assert.equal(f.packets.length,1);assert.equal(f.confirmed.length,1);
  assert.equal(facts(draft).after,true);assert.equal(facts(draft).restored,false);
  const clean=f.clean(cleanup),off=await f.packet(2);
  assert.equal(off.sequence,on.sequence+2);
  f.ack(on.sequence+1);f.change({powered:'false'});
  assert.equal(f.confirmed.length,1);
  f.ack(off.sequence);await clean;await f.clean(cleanup);
  const result=settle(draft),data=facts(result);
  assert.equal(result.outcome,'partial');assert.equal(data.reason,'cancelled');
  assert.equal(data.after,false);assert.equal(data.restored,true);
  assert.equal(data.completedPulses,0);assert.equal(data.confirmedInteractions,2);
  assert.equal(f.effects.length,2);assert.equal(f.packets.length,2);
  assert.equal(f.resets(),1);
});

test('下降沿在实际 Socket 写入期间中断，效果未知时清理不得再发复位',async t=>{
  const f=fixture(t),work=f.run({operation:'pulse',durationMs:100}),on=await f.packet(1);
  f.ack(on.sequence);f.change({powered:'true'});await turn();
  f.cancelAtSocket();f.clock.advanceTo(100);
  const draft=await work,cleanup=f.close();
  await f.clean(cleanup);
  const result=settle(draft),data=facts(result);
  assert.equal(result.outcome,'unknown');assert.equal(data.reason,'unconfirmed');
  assert.equal(data.confirmedInteractions,1);assert.equal(data.restored,null);
  assert.equal(f.packets.length,2);assert.equal(f.resets(),0);
});

test('下降沿编码取消后仍核对首击的原目标、朝向、手和连接，不能借用过期凭据',async t=>{
  for(const phase of ['target','view','hand','connection']){
    const f=fixture(t),work=f.run({operation:'pulse',durationMs:100}),on=await f.packet(1);
    f.ack(on.sequence);f.change({powered:'true'});await turn();
    f.onEncode(()=>{f.onEncode(()=>{});f.cancel();});
    f.clock.advanceTo(100);
    const draft=await work,cleanup=f.close();
    if(phase==='target')f.change({powered:'false'});
    if(phase==='view')f.turnAway();
    if(phase==='hand')f.occupy();
    if(phase==='connection')f.replaceConnection();
    await f.clean(cleanup);
    const result=settle(draft);
    assert.equal(result.outcome,'partial',phase);
    assert.notEqual(facts(result).restored,true);assert.equal(facts(result).confirmedInteractions,1);
    assert.equal(f.packets.length,1);assert.equal(f.resets(),0);
  }
});

test('机关主手、模式、精确命中面或目标变化在发包前拒绝',async t=>{
  for(const phase of ['occupied','off','creative','face','rotation','hand','target','column','connection']){
    const f=fixture(t,'lever',{face:'floor'});
    if(phase==='occupied')f.occupy();
    if(phase==='creative')f.creative();
    f.onEncode(()=>{
      if(phase==='rotation')f.turnAway();
      if(phase==='hand')f.otherHand();
      if(phase==='target'){f.change({powered:'true'});f.change({powered:'false'});}
      if(phase==='column')f.blocks.observeColumn(f.domain,0,0);
      if(phase==='connection')f.replaceConnection();
    });
    const result=await f.run({operation:'toggle',...(phase==='off'?{hand:'off'}:{}),...(phase==='face'?{face:'down'}:{})});
    assert.equal(result.outcome,'unmet',phase);
    assert.equal(facts(result).sentToServer,false,phase);
    assert.equal(f.packets.length,0);assert.equal(f.effects.length,0);
    if(phase==='off')assert.equal(facts(result).reason,'handUnsupported');
    if(phase==='target')assert.equal(facts(result).reason,'targetChanged');
  }
});

test('重复器的一次确认与后续目标冲突分别结算，避免盲点多次凑档位',async t=>{
  const f=fixture(t,'repeater',{delay:'1'}),work=f.run({operation:'set_delay',delay:4});
  const p=await f.packet(1);
  f.ack(p.sequence);f.change({delay:'2'});
  f.change({delay:'3'});f.change({delay:'2'});
  const result=await work;
  assert.equal(result.outcome,'partial');assert.equal(facts(result).confirmedInteractions,1);
  assert.equal(facts(result).reason,'targetChanged');assert.equal(f.packets.length,1);
});

test('已确认拉杆改由外部接管、朝向或手部改变、到期与换连接均不允许复位',async t=>{
  for(const phase of ['external','aim','correction','hand','expired','connection','closed','beforeWrite','column']){
    const f=fixture(t),work=f.run({operation:'pulse'}),p=await f.packet(1);
    f.change({powered:'true'});f.ack(p.sequence);await turn();
    if(phase==='external'){f.change({powered:'false'});f.change({powered:'true'});}
    f.cancel();
    const draft=await work,cleanup=f.close();
    if(phase==='aim')f.turnAway();
    if(phase==='correction')f.correct();
    if(phase==='hand')f.occupy();
    if(phase==='expired')f.clock.advanceTo(cleanup.cleanupDeadlineMonoMs,{deferCallbacks:true});
    if(phase==='connection')f.replaceConnection();
    if(phase==='closed')f.disconnect();
    if(phase==='column')f.blocks.observeColumn(f.domain,0,0);
    if(phase==='beforeWrite')f.onEncode(()=>f.turnAway());
    await f.clean(cleanup);
    const result=settle(draft);
    assert.equal(result.outcome,'partial',phase);
    assert.equal(facts(result).confirmedInteractions,1,phase);assert.notEqual(facts(result).restored,true);
    if(phase==='external'){
      assert.equal(facts(result).after,null);assert.equal(facts(result).restored,null);
    }
    assert.equal(f.packets.length,1);assert.equal(f.effects.length,1);
    assert.equal(f.blocks.validResetRead(f.context),false);
  }
});

test('未确认通电不复位，已发复位缺回包不补发，保留前序真实确认',async t=>{
  for(const phase of ['high','low','cleanup']){
    const f=fixture(t),work=f.run({operation:'pulse',durationMs:100}),p=await f.packet(1);
    if(phase!=='high'){
      f.ack(p.sequence);f.change({powered:'true'});await turn();
    }
    if(phase==='low'){f.clock.advanceTo(100);await f.packet(2);}
    f.cancel();
    const draft=await work,cleanup=f.close(),clean=f.clean(cleanup);
    if(phase==='cleanup'){await f.packet(2);f.clock.advanceTo(cleanup.cleanupDeadlineMonoMs);}
    await clean;await f.clean(cleanup);
    const result=settle(draft);
    assert.equal(result.outcome,'unknown',phase);
    assert.equal(facts(result).confirmedInteractions,phase==='high'?0:1);
    assert.equal(facts(result).restored,null);
    assert.equal(facts(result).after,null);
    assert.equal(f.packets.length,phase==='high'?1:2);
  }
});

test('复位凭据仅允许原机关；窗口、普通互动、复制清理上下文及旧凭据不能借用',async t=>{
  const f=fixture(t),work=f.run({operation:'pulse'}),p=await f.packet(1);
  f.ack(p.sequence);f.change({powered:'true'});await turn();f.cancel();
  const draft=await work,cleanup=f.close(),claim=f.token(),guard=f.guard.cleanupPort;
  assert.ok(claim&&guard);
  await f.clean({...cleanup,operationRef:'other'});
  assert.equal(f.packets.length,1);
  let checked=false;
  f.onEncode(()=>{
    const spec={kind:/** @type {const} */('interact'),targetRef:'block:0,0,2',expectedRevision:null};
    assert.throws(()=>guard.issueIntent({...spec,kind:'window'},cleanup,claim));
    assert.throws(()=>guard.issueIntent({...spec,targetRef:'block:0,0,3'},cleanup,claim));
    assert.throws(()=>guard.issueIntent(spec,{...cleanup},claim));
    assert.throws(()=>guard.issueIntent(spec,cleanup,{}));
    assert.equal(f.blocks.validResetRead({...f.context,signal:cleanup.signal,deadlineMonoMs:cleanup.cleanupDeadlineMonoMs}),false);
    checked=true;
  });
  const clean=f.clean(cleanup),q=await f.packet(2);
  assert.ok(checked);assert.equal(f.blocks.validReset(claim,cleanup),false);
  f.ack(q.sequence);f.change({powered:'false'});await clean;
  assert.equal(facts(settle(draft)).restored,true);assert.equal(f.blocks.validReset(claim,cleanup),false);
});

test('原期限不足保持拉杆脉宽时不通电，队头等待耗尽余量也不可写出',async t=>{
  for(const delayed of [false,true]){
    const f=fixture(t);
    const action={...target,operation:/** @type {const} */('pulse'),durationMs:delayed?200:4000};
    if(delayed)f.onEncode(()=>f.clock.advanceTo(3800,{deferCallbacks:true}));
    else assert.equal(f.blocks.redstoneNeedsHand(action,f.context),null);
    const result=await f.run(action);
    assert.equal(result.outcome,'unmet');assert.equal(facts(result).reason,'expired');
    assert.equal(f.packets.length,0);assert.equal(f.effects.length,0);
    if(!delayed)assert.equal(f.turns(),0);
  }
});

test('拉杆在两次脉冲间中断，已恢复且仅完成一次，不能重复复位或开始下一次',async t=>{
  const f=fixture(t),work=f.run({operation:'pulse',count:2,durationMs:100,intervalMs:500});
  const on=await f.packet(1);f.ack(on.sequence);f.change({powered:'true'});await turn();
  f.clock.advanceTo(100);const off=await f.packet(2);
  f.change({powered:'false'});f.ack(off.sequence);await turn();
  f.cancel();const draft=await work;await f.clean(f.close());
  const result=settle(draft);
  assert.equal(result.outcome,'partial');assert.equal(facts(result).completedPulses,1);
  assert.equal(facts(result).restored,true);assert.equal(f.packets.length,2);
});
