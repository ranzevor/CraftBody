import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { FakeClock } from './helpers/fakeClock.js';
import { createControlArbiter } from '../src/scheduler/controlArbiter.js';
import { createBlockWorkTransport } from '../src/bootstrap/blockWorkTransport.js';
import { createBlockSequence } from '../src/bootstrap/blockInteractionTransport.js';
import { createInventoryActionTransport } from '../src/bootstrap/inventoryActionTransport.js';
import { createOrderedPacketSender } from '../src/adapters/minecraft/orderedPacketSender.js';
import { createPacketBoundary } from '../src/adapters/minecraft/packetBoundary.js';
import { minecraftProtocolData } from '../src/adapters/minecraft/protocolData.js';
import { minecraftBlockRules } from '../src/adapters/minecraft/blockRulesData.js';
import { minecraftEntityMath as trig } from '../src/adapters/minecraft/entityCollisionData.js';
import { inventoryStackState } from '../src/inventory/inventoryItem.js';

/** @typedef {import('../src/contracts/kernel.js').Position} Position */
const target={x:0,y:0,z:2},support={x:0,y:0,z:3};
const turn=()=>new Promise(resolve=>setImmediate(resolve));
/** @param {Position} p */const key=p=>[p.x,p.y,p.z].join(',');
/** @param {string} name */function rule(name){const state=minecraftBlockRules.stateByName?.(name);assert.ok(state);return state;}
const air=rule('air'),stone=rule('stone'),planks=rule('oak_planks');
class Socket extends EventEmitter{
  /** @type {Buffer[]} */writes=[];
  /** @param {Buffer} body @param {(error?:Error|null)=>void} done */
  write(body,done){this.writes.push(Buffer.from(body));done();return true;}
}
/** @param {'dig'|'place'} kind */
function fixture(kind,step=.5,material='minecraft:oak_planks'){
  const clock=new FakeClock(),controller=new AbortController(),socket=new Socket();
  const context=/** @type {import('../src/contracts/kernel.js').ActionContext} */(/** @type {unknown} */({clock,signal:controller.signal,
    sessionRef:'work',epoch:1,dimensionEpoch:1,executionGeneration:1,operationRef:'work',deadlineMonoMs:1000,authorizationScope:{permissions:['dig','place']}}));
  const controls=createControlArbiter({clock,getSnapshot:()=>({sessionRef:'work',epoch:1,dimensionEpoch:1,executionGeneration:1,state:'ready',
    gameVersion:'1.21.1',dimensionRef:'minecraft:overworld',isolated:false}),validateContext:c=>c===context?{valid:true}:{valid:false,reason:'stale'},
    writeFrame:()=>{},settleOwner:async()=>({settled:true}),isolate:()=>{},maxInputDurationMs:1000,cleanupTimeoutMs:200});
  const acquired=controls.controlPort.acquire(['view','hand','terrain','window','equipment'],context);assert.equal(acquired.status,'granted');
  const lease=acquired.lease;
  const cleanup=/** @type {import('../src/contracts/kernel.js').CleanupContext} */(/** @type {unknown} */({
    sessionRef:'work',operationRef:'work',epoch:1,dimensionEpoch:1,clock,cleanupDeadlineMonoMs:1200,signal:new AbortController().signal}));
  const map=new Map([[key(target),kind==='dig'?stone:air],[key(support),stone]]);
  const binding={sessionRef:'work',epoch:1,dimensionEpoch:1,configurationEpoch:1,worldRevision:1};
  const entities={entities:[],binding,lastSequence:0,localVehicleId:null};
  const originalScope={sessionRef:'work',epoch:1,configurationEpoch:1,dimensionEpoch:1,entityRevision:1};
  let yaw=0,pitch=0,sequence=10,scope=/** @type {object} */({...originalScope}),allowed=true,progressKnown=true;
  let inventoryScope={...originalScope},offhand=0,variant=false;
  /** @param {number} n */const slot=n=>({source:{sequence,kind:/** @type {const} */('setSlot'),windowId:0,stateId:0,slot:36},
    kind:n===0?/** @type {const} */('empty'):/** @type {const} */('resolved'),value:n?{id:material,count:n,components:[],patch:[]}:null,reason:null});
  let item=slot(kind==='dig'?0:3);
  const domain=/** @type {import('../src/bootstrap/blockInteractionTransport.js').Domain} */(/** @type {unknown} */({
    playerPort:{snapshot:()=>({identity:{entityId:7},attributes:{attributes:[{key:'player.block_interaction_range',value:4.5}]},abilities:{gamemode:0},
      coverage:{player:true},body:{eyePosition:{x:.5,y:.5,z:-.5}},position:{replyCompleted:true,position:{yaw,pitch}}})},
    inventoryPort:{window:()=>({scope,generation:0,window:null}),equipment:()=>({slots:{main:{slot:36,item}}}),
      snapshot:()=>({scope:inventoryScope,selected:0,lastFullSequence:1,lastSequence:sequence,stateId:0,cursor:{kind:'empty'},
        slots:Array.from({length:46},(_,i)=>i===36?item:i===45&&offhand?{kind:'resolved',value:{id:material,count:offhand,
          components:variant?[{type:'minecraft:repair_cost',value:1}]:[]}}:{kind:'empty'})})},
    entityPort:{readSnapshot:()=>({value:entities}),readClientSnapshot:()=>({value:entities}),readPlayerMode:()=>null},
    worldPort:{receiveSequence:()=>sequence,readBorder:()=>({value:{bounds:{minX:-16,minZ:-16,maxX:16,maxZ:16}}}),
      readBlock(/** @type {Position} */ position){const rule=map.get(key(position))??air;return {stateRevision:sequence,value:{position,rule,stateId:rule.stateId}};}}
  }));
  const wire=createPacketBoundary({state:'play',direction:'toServer',data:minecraftProtocolData});
  /** @type {{ready:()=>void,gate:Promise<void>}|null} */let encoding=null;
  function pauseEncoding(){
    let release=()=>{},ready=()=>{};
    const reached=new Promise(/** @param {(value?:void)=>void} resolve */resolve=>{ready=resolve;});
    const gate=new Promise(/** @param {(value?:void)=>void} resolve */resolve=>{release=resolve;});
    encoding={ready,gate};return {reached,release};
  }
  const sender=createOrderedPacketSender({socket,clock,signal:new AbortController().signal,isCurrent:()=>true,isConnected:()=>true,
    encode:async body=>{const blocked=encoding;if(blocked){encoding=null;blocked.ready();await blocked.gate;}return body;},onFailure:()=>{}});
  let registered=0,confirmed=0;
  /** @type {import('../src/bootstrap/blockInteractionTransport.js').Game} */let game;
  /** @type {(()=>import('../src/adapters/minecraft/orderedPacketSender.js').WriteAcceptance)|null} */let writeNow=null;
  const work=createBlockWorkTransport({clock,getDomain:()=>domain,getGame:()=>game,trig,nextSequence:createBlockSequence(),
    viewReady:(y,p)=>y===yaw&&p===pitch,validate:(c,l)=>allowed&&c===context&&l===lease,
    register:()=>{registered++;return Object.freeze({});},confirm:()=>{confirmed++;return true;},
    reserve:(c,l)=>controls.recoveryPort.reserve(l,c),release:controls.recoveryPort.release,validateRecovery:controls.recoveryPort.validate,
    sendAbort:async(ref,token,c)=>{await actions.sendBlockAbort(ref,token,c);}});
  const actions=createInventoryActionTransport({clock,sessionRef:'work',validateContext:c=>c===context&&!c.signal.aborted?{valid:true}:{valid:false,reason:'stale'},
    validateLease:l=>l===lease&&allowed?{valid:true}:{valid:false,reason:'stale'},getGamePort:()=>game,blockWork:work,
    onSubmitted:()=>Object.freeze({}),onUncertain:()=>Object.freeze({}),recovery:{snapshot:()=>{throw Error('unexpected');},validateCleanup:c=>c===cleanup?{valid:true}:{valid:false,reason:'stale'},
      reserveLease:()=>({}),validateLease:()=>({valid:false,reason:'unissued'}),releaseLease:()=>{}}});
  const guard=actions.createGameGuard(()=>{assert.ok(writeNow);return writeNow();});
  game={issuerPort:guard.issuerPort,transactionPort:guard.transactionPort,
    send:(intent,c,l,claim)=>sender.enqueue(wire.encode(actions.encodeEffect(intent,c)),{signal:c.signal,deadlineMonoMs:c.deadlineMonoMs,commit:write=>{
      writeNow=write;try{const result=guard.sendPort.commit(intent,c,l,claim);assert.equal(result.status,'accepted');return result;}finally{writeNow=null;}}}),
    sendCleanupReturn:(intent,c,claim)=>sender.enqueue(wire.encode(actions.encodeCleanupEffect(intent,c)),{signal:c.signal,deadlineMonoMs:c.cleanupDeadlineMonoMs,commit:write=>{
      writeNow=write;try{const result=guard.cleanupPort?.commit(intent,c,claim);assert.equal(result?.status,'accepted');return result;}finally{writeNow=null;}}})};
  /** @type {import('../src/bootstrap/blockWorkControl.js').BlockWorkSpec} */const spec={kind,target,candidates:[{position:kind==='dig'?target:support,face:'north'}],
    hand:{slot:36,before:inventoryStackState(item)},preflight:()=>null,matchesBlock:value=>value.stateId===(kind==='dig'?air:planks).stateId,progress:(_d,_hit,onGround)=>onGround!==null&&progressKnown?step:null};
  work.tick(domain,true);
  /** @param {Position} position @param {typeof air} state */
  function change(position,state){map.set(key(position),state);work.observeBlocks(domain,[{position,stateId:state.stateId}],++sequence);}
  function changeMany(/** @type {(typeof air)[]} */ states){
    for(const state of states)map.set(key(target),state);
    work.observeBlocks(domain,states.map(state=>({position:target,stateId:state.stateId})),++sequence);
  }
  return {domain,work,context,lease,cleanup,clock,controller,spec,change,changeMany,pauseEncoding,
    rebindInventory(/** @type {number} */ epoch){inventoryScope={...originalScope,epoch};},
    other(/** @type {number} */ count,/** @type {boolean} */ different){offhand=count;variant=different;sequence++;work.observeInventory(domain);},
    progressKnown:/** @param {boolean} value */value=>{progressKnown=value;},scopeChange:()=>{scope={};},stale:()=>{allowed=false;},
    tick:()=>{clock.advanceTo(clock.time+50);work.tick(domain,true);},stock:/** @param {number} n */n=>{sequence++;item=slot(n);work.observeInventory(domain);},
    packets:()=>socket.writes.map(bytes=>wire.decode(bytes).data),counts:()=>({registered,confirmed}),ack:/** @param {number} id */id=>work.acknowledge(domain,id),
    run:(custom=spec)=>work.execute(custom,context,lease,async(y,p)=>{yaw=y;pitch=p;return true;}),
    close:async()=>{controller.abort();controls.dispose();sender.stop();await sender.settle(1300);wire.dispose();}};
}

test('原值纠正后再消失不归功于本次收获，已确认后重新种植不改写确认时的方块',async t=>{
  const wheat=minecraftBlockRules.stateById(rule('wheat').stateId+7);assert.ok(wheat);
  assert.equal(wheat.properties.age,'7');
  for(const corrected of [true,false]){
    const f=fixture('dig',1);t.after(f.close);
    f.change(target,wheat);
    const task=f.run({...f.spec,crop:true});
    await turn();assert.equal(f.packets().length,1);
    if(corrected)f.change(target,wheat);
    f.ack(1);f.change(target,air);
    if(!corrected)f.change(target,wheat);
    const settled=await task;
    assert.equal(settled.outcome,corrected?'unknown':'achieved');
    assert.equal(settled.afterBlock,corrected?'minecraft:wheat[age=7]':'minecraft:air');
    assert.equal(f.counts().confirmed,corrected?0:1);
  }
});

test('有限速度按真实客户端周期累计，START、STOP 和原目标更新共同确认，等待期间没有作业豁免',async t=>{
  const f=fixture('dig');t.after(f.close);const attempt=f.run();await turn();
  assert.deepEqual(f.packets().map(p=>[p.name,p.params.status,p.params.sequence]),[['block_dig',0,1]]);
  assert.equal(f.work.actualWork.currentActivity(f.context).active,true);
  f.ack(1);f.tick();await turn();assert.equal(f.packets().length,1);
  f.tick();await turn();
  assert.deepEqual(f.packets().map(p=>[p.params.status,p.params.sequence]),[[0,1],[2,2]]);
  assert.equal(f.work.actualWork.currentActivity(f.context).active,false);
  f.ack(1);f.change(target,air);assert.equal(f.counts().confirmed,0);f.ack(2);
  const result=await attempt;assert.equal(result.outcome,'achieved');assert.equal(result.afterBlock,'minecraft:air');
  assert.deepEqual(f.counts(),{registered:1,confirmed:1});
});

test('初始着地未知时等真实步；间隔中的空帧和暂缺的破坏数据不累计或重启原作业',async t=>{
  const f=fixture('dig');t.after(f.close);f.work.tick(f.domain,null);
  const run=f.run();await turn();assert.deepEqual(f.packets(),[]);
  f.tick();await turn();assert.deepEqual(f.packets().map(p=>p.params.status),[0]);
  f.work.tick(f.domain,null,true);f.work.tick(f.domain,null);assert.equal(f.work.actualWork.currentActivity(f.context).active,false);
  f.progressKnown(false);f.tick();f.tick();await turn();assert.deepEqual(f.packets().map(p=>p.params.status),[0]);
  f.progressKnown(true);f.tick();await turn();assert.equal(f.work.actualWork.currentActivity(f.context).active,true);assert.deepEqual(f.packets().map(p=>p.params.status),[0]);
  f.tick();await turn();assert.deepEqual(f.packets().map(p=>p.params.status),[0,2]);
  assert.deepEqual(f.work.actualWork.activeIntervals(f.context),[{startMonoMs:200,endMonoMs:250}]);
  f.change(target,air);f.ack(2);assert.equal((await run).outcome,'achieved');
});

test('瞬间破坏只发送 START；其他坐标、旧序号或仅有 ACK 不确认地形',async t=>{
  const f=fixture('dig',1);t.after(f.close);const attempt=f.run();await turn();f.tick();f.tick();
  assert.equal(f.packets().length,1);f.ack(1);f.change(support,air);assert.equal(f.counts().confirmed,0);
  f.change(target,air);assert.equal((await attempt).outcome,'achieved');
  const g=fixture('dig',1);t.after(g.close);const other=g.run();await turn();g.ack(1);
  g.clock.advanceTo(1000);const unknown=await other;assert.equal(unknown.outcome,'unknown');assert.equal(unknown.afterBlock,null);assert.equal(g.packets().length,1);
});

test('放置写支撑面和真实命中点，匹配的方块变化与当前主手专属的一件扣料才确认',async t=>{
  for(const order of ['block','inventory']){
    const f=fixture('place');t.after(f.close);const attempt=f.run();await turn();
    assert.equal(f.packets().length,1);const p=f.packets()[0];assert.equal(p.name,'block_place');assert.deepEqual(p.params.location,support);
    assert.equal(p.params.direction,2);assert.equal(p.params.hand,0);assert.equal(p.params.cursorZ,0);
    f.ack(1);if(order==='inventory')f.stock(2);else f.change(target,planks);
    assert.equal(f.counts().confirmed,0);
    if(order==='inventory')f.change(target,planks);else f.stock(2);
    const result=await attempt;assert.equal(result.outcome,'achieved');assert.equal(result.consumedCount,1);assert.equal(result.beforeBlock,'minecraft:air');
  }
});

test('同一半砖补满时回执保留已观察的上下层状态',async t=>{
  const f=fixture('place',.5,'minecraft:stone_slab');t.after(f.close);
  const bottom=rule('stone_slab');let double=bottom;
  for(let id=bottom.stateId-6;id<=bottom.stateId+6;id++){
    const state=minecraftBlockRules.stateById(id);
    if(state.name===bottom.name&&state.properties.type==='double'&&state.properties.waterlogged==='false')double=state;
  }
  assert.notEqual(bottom.stateId,double.stateId);f.change(target,bottom);
  const custom={...f.spec,candidates:[{position:target,face:/** @type {const} */('north')}],
    matchesBlock:/** @param {import('../src/contracts/world-state.js').WorldBlockValue} value */value=>value.stateId===double.stateId};
  const attempt=f.run(custom);await turn();f.ack(1);f.stock(2);f.change(target,double);
  const result=await attempt;assert.equal(result.outcome,'achieved');
  assert.equal(result.beforeBlock,'minecraft:stone_slab[type=bottom,waterlogged=false]');
  assert.equal(result.afterBlock,'minecraft:stone_slab[type=double,waterlogged=false]');
});

test('错误扣料、非预期地形或另一角色的确认不会重发和报成放置成功',async t=>{
  for(const action of ['quantity','block','role','generation']){
    const f=fixture('place'),other=fixture('place');t.after(f.close);t.after(other.close);
    const attempt=f.run();await turn();if(action==='role')f.work.acknowledge(other.domain,1);else f.ack(1);
    if(action==='generation')f.scopeChange();
    f.stock(action==='quantity'?1:2);f.change(target,action==='block'?stone:planks);f.clock.advanceTo(1000);
    const result=await attempt;assert.equal(result.outcome,'unknown',action);assert.equal(f.packets().length,1);assert.equal(f.counts().confirmed,0);
  }
});

test('放置记取原槽的实际扣料，后续拾取和同格多次变化不能伪造确认',async t=>{
  for(const scenario of ['collectedAfterDebit','excessDebit','wrongBlock','revertedBlock','batchedWrongBlock']){
    const f=fixture('place');t.after(f.close);
    const attempt=f.run();await turn();
    f.stock(3);
    if(scenario==='excessDebit'){f.stock(1);f.stock(2);}
    else {f.stock(2);if(scenario==='collectedAfterDebit')f.stock(3);}
    if(scenario==='wrongBlock'){f.change(target,stone);f.change(target,air);}
    if(scenario==='revertedBlock'){f.change(target,planks);f.change(target,air);}
    if(scenario==='batchedWrongBlock')f.changeMany([stone,planks]);
    else f.change(target,planks);
    f.ack(1);f.clock.advanceTo(1000);
    const result=await attempt,expected=scenario==='collectedAfterDebit';
    assert.equal(result.outcome,expected?'achieved':'unknown',scenario);
    assert.equal(result.consumedCount,expected?1:null,scenario);
    assert.equal(f.counts().confirmed,expected?1:0,scenario);
    assert.equal(f.packets().length,1);
  }
});

test('种植扣料绑定对应玩家库存与窗口，原槽和同组件总数必须各少一件',async t=>{
  for(const phase of ['complete','swap','otherComponent','wrongSession','replacement','afterDebit','staleBefore','cancelled']){
    const f=fixture('place',.5,'minecraft:wheat_seeds');t.after(f.close);
    if(phase==='wrongSession')f.rebindInventory(2);
    const attempt=f.run({...f.spec,crop:true});
    await turn();
    if(phase==='cancelled')f.controller.abort();
    if(phase==='replacement')f.rebindInventory(1);
    if(phase==='staleBefore'){f.other(1,false);f.other(0,false);}
    f.stock(2);
    if(phase==='afterDebit'){f.stock(3);f.stock(2);}
    if(phase==='swap'||phase==='otherComponent')f.other(1,phase==='otherComponent');
    f.change(target,planks);f.ack(1);f.clock.advanceTo(1000);
    const value=await attempt;
    const ok=['complete','otherComponent'].includes(phase),wrote=phase!=='wrongSession';
    assert.equal(value.outcome,ok?'achieved':wrote?'unknown':'unmet',phase);
    assert.equal(value.consumedCount,ok?1:wrote?null:0,phase);
    assert.equal(f.packets().length,wrote?1:0,phase);
    assert.equal(f.counts().confirmed,ok?1:0,phase);
  }
});

test('组合施工在实际写出时绑定地形与整包材料，不接受移到其他槽或修正后再变回',async t=>{
  for(const mode of ['ok','blocked','transfer','revert','wrongHand','different']){
    const f=fixture('place');t.after(f.close);
    /** @type {number[]} */const floors=[];
    const result=f.run({...f.spec,guard:{current:()=>true,begin:floor=>{floors.push(floor);return mode!=='blocked';}}});
    await turn();
    if(mode!=='blocked'){
      if(mode==='wrongHand')f.stock(1);else f.stock(2);
      if(mode==='transfer'||mode==='different')f.other(1,mode==='different');
      if(mode==='revert')f.change(target,air);
      f.change(target,planks);f.ack(1);
    }
    f.clock.advanceTo(1000);
    const receipt=await result,ok=mode==='ok'||mode==='different',wrote=mode!=='blocked';
    assert.deepEqual(floors,[10],mode);assert.equal(f.packets().length,wrote?1:0,mode);
    assert.equal(receipt.outcome,ok?'achieved':wrote?'unknown':'unmet',mode);
    assert.equal(receipt.consumedCount,ok?1:wrote?null:0,mode);
    assert.equal(f.counts().confirmed,ok?1:0,mode);
  }
});

test('开工后取消仅可用原事务清理一次，取消或旧角色不发送完成包',async t=>{
  for(const replaced of [false,true]){
    const f=fixture('dig');t.after(f.close);const attempt=f.run();await turn();
    f.controller.abort();assert.equal((await attempt).outcome,'unknown');
    if(replaced)f.scopeChange();
    await f.work.cleanup(f.context,f.cleanup);await f.work.cleanup(f.context,f.cleanup);f.tick();
    assert.deepEqual(f.packets().map(p=>[p.params.status,p.params.face,p.params.sequence]),replaced?[[0,2,1]]:[[0,2,1],[1,0,0]]);
  }
});

test('始终缺观察时原父期限截止，真实租约只允许一次中止旧 START',async t=>{
  const f=fixture('dig');t.after(f.close);const attempt=f.run();await turn();
  f.progressKnown(false);f.tick();f.clock.advanceTo(1000);
  assert.equal((await attempt).outcome,'unknown');assert.equal(f.work.actualWork.currentActivity(f.context).active,false);
  await f.work.cleanup(f.context,f.cleanup);await f.work.cleanup(f.context,f.cleanup);
  assert.deepEqual(f.packets().map(p=>p.params.status),[0,1]);
  const g=fixture('dig');t.after(g.close);g.work.tick(g.domain,null);
  const unstarted=g.run();await turn();g.clock.advanceTo(1000);assert.equal((await unstarted).outcome,'unmet');
  await g.work.cleanup(g.context,g.cleanup);assert.equal(g.packets().length,0);
});

test('限面不可见时无世界内容；队头前主手或许可失效不会实际发送',async t=>{
  const blocked=fixture('place');t.after(blocked.close);blocked.change(target,stone);
  const unseen=await blocked.run();assert.equal(unseen.outcome,'unmet');assert.equal(unseen.beforeBlock,null);assert.equal(blocked.packets().length,0);
  for(const kind of ['slot','lease','target','column']){
    const f=fixture('place');t.after(f.close);const encoded=f.pauseEncoding(),attempt=f.run();await encoded.reached;
    if(kind==='slot')f.stock(2);else if(kind==='lease')f.stale();else if(kind==='target')f.change(target,stone);else f.work.observeColumn(f.domain,0,0);
    encoded.release();
    const result=await attempt;assert.equal(result.outcome,'unmet');assert.equal(f.packets().length,0);
  }
});
