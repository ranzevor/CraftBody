import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough, Writable } from 'node:stream';
import { createMcpStdioServer } from '../src/adapters/mcp/stdio.js';
import { createPlayerApplication } from '../src/application/playerTools.js';
import { createContextFactory } from '../src/application/actionContext.js';
import { createOperationScope } from '../src/application/operationScope.js';
import { createActionQueue } from '../src/scheduler/actionQueue.js';
import { FakeClock } from './helpers/fakeClock.js';
import { createControlArbiter } from '../src/scheduler/controlArbiter.js';
import { createEffectLedger } from '../src/sessions/effectLedger.js';
import { createBlockSequence } from '../src/bootstrap/blockInteractionTransport.js';
import { createEatingControl, defaultSoupBowl } from '../src/bootstrap/eatingControl.js';
import { readBuiltinItemPrototype } from '../src/rules/itemRules.js';
import { createItemUseTransport } from '../src/bootstrap/itemUseTransport.js';
import { chooseSustainedItem } from '../src/inventory/sustainedItem.js';
import { createInventoryActionTransport } from '../src/bootstrap/inventoryActionTransport.js';
import { createOrderedPacketSender } from '../src/adapters/minecraft/orderedPacketSender.js';
import { createPacketBoundary } from '../src/adapters/minecraft/packetBoundary.js';
import { minecraftProtocolData } from '../src/adapters/minecraft/protocolData.js';
import { createPlayerInventory } from '../src/inventory/playerInventory.js';
import { createWindowInventory } from '../src/inventory/windowInventory.js';
import { inventoryTransactionSnapshot } from '../src/inventory/inventoryTransactionSnapshot.js';
import { createPlayerEffects } from '../src/world/playerEffects.js';
import { createPlayerVitals } from '../src/world/playerVitals.js';
import { settleActionResult } from '../src/contracts/action-result.js';

/** @typedef {import('../src/contracts/kernel.js').ActionContext} Context */
/** @typedef {import('../src/contracts/kernel.js').CleanupContext} Cleanup */
/** @typedef {import('../src/contracts/eating.js').EatData} Data */
/** @typedef {import('../src/contracts/inventory-transaction.js').InventoryStack} Stack */
const turn=()=>new Promise(resolve=>setImmediate(resolve));
class Socket extends EventEmitter{
  /** @type {Buffer[]} */writes=[];
  fail=false;
  /** @param {Buffer} body @param {(error?:Error|null)=>void} done */
  write(body,done){
    this.writes.push(Buffer.from(body));
    if(this.fail){done(new Error('写入中断'));return false;}
    done();return true;
  }
}

/** @param {import('node:test').TestContext} t @param {{hand?:'main'|'off',food?:number|null,count?:number,mainSlot?:number}} [options] */
function fixture(t,{hand='main',food=10,count=2,mainSlot=36}={}){
  const clock=new FakeClock(),controller=new AbortController(),socket=new Socket();
  const scope={sessionRef:'eat',epoch:1,configurationEpoch:1,dimensionEpoch:1,entityRevision:1};
  const context=/** @type {Context} */(/** @type {unknown} */({...scope,clock,signal:controller.signal,operationRef:'op',
    executionGeneration:1,deadlineMonoMs:5000,authorizationScope:{permissions:['itemUse','equipment']}}));
  const cleanup=/** @type {Cleanup} */(/** @type {unknown} */({...scope,clock,operationRef:'op',
    signal:new AbortController().signal,cleanupDeadlineMonoMs:6000}));
  let generation=1,isolated=false,connected=true,sequence=3,gamemode=0,deathObserved=false;
  /** @type {'main'|'off'|null} */let using=null;
  const getSnapshot=()=>/** @type {const} */({...scope,executionGeneration:generation,state:'ready',gameVersion:'1.21.1',
    dimensionRef:'minecraft:overworld',isolated});
  const isolate=()=>{isolated=true;};
  const authorization={botRef:'A',permissions:['itemUse']};
  const contexts=createContextFactory({sessionRef:scope.sessionRef,clock,getSnapshot,...authorization,
    cleanupTimeoutMs:1000,advanceExecution:()=>{},settleExecution:async()=>true,isolate});
  /** @param {Context} c */
  const validateContext=c=>c===context&&!c.signal.aborted?/** @type {const} */({valid:true}):contexts.validate(c);
  /** @param {Cleanup} c */
  const validateCleanup=c=>c===cleanup?/** @type {const} */({valid:true}):contexts.validateCleanup(c);
  const controls=createControlArbiter({clock,getSnapshot,validateContext,
    writeFrame:()=>{},settleOwner:async()=>({settled:true}),isolate:()=>{isolated=true;},maxInputDurationMs:1000,cleanupTimeoutMs:1000});
  const inventory=createPlayerInventory({scope,isCurrent:()=>true,
    decodeItem:raw=>raw.stack?{status:'complete',value:/** @type {Stack} */(raw.stack)}:null});
  const effects=createPlayerEffects({scope,isCurrent:()=>true,sequenceFloor:1});
  const windows=createWindowInventory({scope,isCurrent:()=>true}),vitals=createPlayerVitals();
  /** @param {number} n @param {number} [saturation] */
  const bread=(n,saturation=6)=>n?{itemCount:n,itemId:855,stack:Object.freeze({id:'minecraft:bread',count:n,components:[
    {type:'minecraft:food',value:{nutrition:5,saturation}},{type:'minecraft:max_stack_size',value:64}]})}:{itemCount:0};
  const slot=hand==='main'?mainSlot:45;
  inventory.applyHeldItemSlot({sequence:1,slot:0});
  inventory.applyWindowItems({sequence:2,windowId:0,stateId:1,items:Array.from({length:46},(_,i)=>bread(i===slot?count:0)),carriedItem:bread(0)});
  if(food!==null)vitals.applyHealth({sequence,health:20,food,saturation:0,maxHealth:20});
  const snapshot=()=>inventoryTransactionSnapshot(inventory.snapshot(),windows.snapshot());
  let playerScope=scope;
  const domain=/** @type {import('../src/bootstrap/blockInteractionTransport.js').Domain} */(/** @type {unknown} */({
    playerPort:{snapshot:()=>({abilities:{gamemode},deathObserved,position:{position:{yaw:30,pitch:-15}},vitals:vitals.snapshot(),effects:effects.snapshot(),
      metadataFlags:{living:{usingItemRequested:!!using,requestedHand:using}}})},
    inventoryPort:{snapshot:inventory.snapshot,window:windows.snapshot,scope:()=>playerScope},worldPort:{receiveSequence:()=>sequence}
  }));
  const ledger=createEffectLedger({sessionRef:'eat',verifyEvidence:()=>({objectRef:'eat',stateRevision:sequence})});
  const operations=createOperationScope({contexts,clock,settleEffects:ledger.readPort.settle,isolate});
  const wire=createPacketBoundary({state:'play',direction:'toServer',data:minecraftProtocolData});
  /** @type {Promise<void>|null} */let stall=null;
  function block(){
    let resume=()=>{};
    stall=new Promise(/** @param {(value?:void)=>void} resolve */resolve=>{resume=resolve;});
    return resume;
  }
  const sender=createOrderedPacketSender({socket,clock,signal:new AbortController().signal,isCurrent:()=>connected,isConnected:()=>true,
    encode:async body=>{if(stall){const pending=stall;stall=null;await pending;}return body;},onFailure:()=>{}});
  /** @type {import('../src/bootstrap/blockInteractionTransport.js').Game} */let game;
  /** @type {(()=>import('../src/adapters/minecraft/orderedPacketSender.js').WriteAcceptance)|null} */let writer=null;
  /** @type {object} */let reservation={};
  const eating=createItemUseTransport({clock,snapshot,selection:inventory.selection.read,getDomain:()=>connected?domain:null,getGame:()=>game,nextSequence:createBlockSequence(),
    validate:(c,l)=>controls.controlPort.validateLease(l,c,['hand','itemUse','equipment','window','view']).valid,
    register:(intent,c,uncertain)=>ledger.trustedPort.register(c.operationRef,{kind:intent.kind,targetRef:intent.targetRef},uncertain?'uncertain':'accepted'),
    confirm:effect=>ledger.trustedPort.confirm(effect,{}).status==='confirmed',
    reserve:(c,l)=>reservation=controls.recoveryPort.reserve(l,c),release:controls.recoveryPort.release,
    validateRecovery:(token,c)=>validateCleanup(c).valid&&controls.recoveryPort.validateItemRelease(token,c).valid,
    sendRelease:async(ref,token,c)=>{await bridge.sendItemRelease(ref,token,c);}});
  /** @type {(c:Context)=>boolean} */let canEquip=()=>true;
  const bridge=createInventoryActionTransport({clock,sessionRef:'eat',getGamePort:()=>game,eating,getHotbarSelection:()=>inventory.selection,
    validateContext:c=>canEquip(c)?validateContext(c):{valid:false,reason:'handBusy'},
    validateLease:(l,c,resources)=>controls.controlPort.validateLease(/** @type {import('../src/contracts/kernel.js').ControlLease} */(l),c,
      /** @type {import('../src/contracts/kernel.js').ControlResource[]} */(resources)),
    onSubmitted:()=>assert.fail(),onUncertain:()=>assert.fail(),recovery:{snapshot,validateCleanup,
      reserveLease:controls.recoveryPort.reserve,validateLease:controls.recoveryPort.validate,releaseLease:controls.recoveryPort.release}});
  const guard=bridge.createGameGuard(()=>{assert.ok(writer);return writer();});
  game={issuerPort:guard.issuerPort,transactionPort:guard.transactionPort,
    send:(intent,c,l)=>sender.enqueue(wire.encode(bridge.encodeEffect(intent,c)),{signal:c.signal,deadlineMonoMs:c.deadlineMonoMs,commit:write=>{
      writer=write;try{const receipt=guard.sendPort.commit(intent,c,l);if(receipt.status!=='accepted')throw new Error(receipt.reason);return receipt;}
      finally{writer=null;}}}),
    sendCleanupReturn:(intent,c,token)=>sender.enqueue(wire.encode(bridge.encodeCleanupEffect(intent,c)),{signal:c.signal,deadlineMonoMs:c.cleanupDeadlineMonoMs,commit:write=>{
      writer=write;try{const receipt=guard.cleanupPort?.commit(intent,c,token);if(receipt?.status!=='accepted')throw new Error('释放被拒绝');return receipt;}
      finally{writer=null;}}})};
  const control=createEatingControl({getDomain:()=>domain,snapshot,selection:inventory.selection.read,changeEquipment:async()=>assert.fail(),
    selectHotbar:async(index,c,canSelect)=>{
      const lease=controls.controlPort.acquire(['equipment','hand'],c);assert.equal(lease.status,'granted');
      try{return await bridge.selectHotbar(index,c,lease.lease,canSelect);}
      finally{controls.controlPort.release(lease.lease,c);}
    },pendingResult:eating.pendingResult,
    consume:async(choice,c,target)=>{
      const lease=controls.controlPort.acquire(['view','window','hand','equipment','itemUse'],c);
      assert.equal(lease.status,'granted');
      let resolve=()=>{};
      const promise=new Promise(/** @param {(value?:void)=>void} done */ done=>{resolve=done;});
      if(c!==context)operations.register(c,async cleanup=>{await promise;await eating.cleanup(c,cleanup);});
      try{return await eating.execute(choice,c,lease.lease,target);}
      finally{controls.controlPort.release(lease.lease,c);resolve();}
    }});
  canEquip=control.canEquip;
  t.after(async()=>{controller.abort();await operations.dispose();contexts.dispose();controls.dispose();sender.stop();await sender.settle(6500);wire.dispose();});
  /** @param {import('../src/contracts/action-result.js').ActionResult} action */
  const finalize=action=>settleActionResult(action,{status:'settled',issues:[],releasedResources:[],...ledger.readPort.settle('op')});
  return {
    clock,controller,socket,block,finalize,context,
    select:/** @param {number} slot */slot=>{inventory.applyHeldItemSlot({sequence:++sequence,slot});eating.observe(domain);},
    releaseUse:eating.releaseSustainedItem,
    correct(){generation++;return eating.correctPosition(controls.safetyPort.correctItemUse);},
    replacePlayer:()=>{playerScope={...scope,entityRevision:scope.entityRevision+1};},
    coolShield:/** @param {number} ticks */ticks=>eating.shieldCooldown(domain,ticks),
    /** @param {number} [duration] @param {'minecraft:spyglass'|'minecraft:shield'} [name] */
    async sustain(duration,name='minecraft:spyglass'){
      const item=chooseSustainedItem({item:name,hand},snapshot(),inventory.selection.read());
      assert.ok(item.ok);
      const lease=controls.controlPort.acquire(['view','window','hand','equipment','itemUse'],context);
      assert.equal(lease.status,'granted');
      try{return await eating.sustain(item.choice,context,lease.lease,duration);}
      finally{controls.controlPort.release(lease.lease,context);}
    },
    operations,contexts,getSnapshot,authorization,isolate,control,canReleaseItem:eating.canReleaseItem,
    run:/** @param {import('../src/contracts/eating.js').EatRequest} [input] */(input={})=>control.eat({item:'bread',hand,...input},context),
    packets:()=>socket.writes.map(b=>wire.decode(b).data),
    complete:()=>eating.observe(domain,++sequence),
    /** @param {string} name @param {number} amplifier @param {number} durationTicks */
    applyEffect(name,amplifier,durationTicks){
      effects.apply({sequence:++sequence,effect:'minecraft:'+name,amplifier,durationTicks,flags:14});
      eating.observe(domain);
    },
    health:/** @param {number} value */value=>{vitals.applyHealth({sequence:++sequence,health:20,food:value,saturation:0,maxHealth:20});eating.observe(domain);},
    stock:/** @param {number} n @param {number} [index] @param {number} [saturation] */(n,index=slot,saturation=6)=>{
      inventory.applySetSlot({sequence:++sequence,windowId:0,stateId:2,slot:index,item:bread(n,saturation)});eating.observe(domain);
    },
    replace:/** @param {Stack} stack @param {number} [index] */(stack,index=slot)=>{
      const prototype=readBuiltinItemPrototype(stack.id);assert.ok(prototype);
      const item={itemCount:stack.count,itemId:prototype.networkId,stack:Object.freeze(stack)};
      inventory.applySetSlot({sequence:++sequence,windowId:0,stateId:2,slot:index,item});eating.observe(domain);
    },
    cycleWindow:()=>{
      windows.open({sequence:++sequence,windowId:1,kind:'menu',menuType:'minecraft:generic_9x1',columns:null,entityId:null,title:null});
      windows.close({sequence:++sequence,windowId:1});
    },
    metadata:/** @param {'main'|'off'|null} value */value=>{using=value;sequence++;eating.observe(domain);},
    mode:/** @param {number} value */value=>{gamemode=value;sequence++;eating.observe(domain);},
    die:()=>{deathObserved=true;sequence++;eating.observe(domain);},
    disconnect:()=>{connected=false;eating.invalidate();},
    wrongClaim:()=>guard.cleanupPort?.issueIntent({kind:'window',targetRef:'window',expectedRevision:null},cleanup,reservation),
    cleanup:()=>eating.cleanup(context,cleanup),isolated:()=>isolated,
    settle:()=>ledger.readPort.settle('op'),
    finish:/** @param {import('../src/contracts/action-result.js').ActionResult} action */action=>{
      const result=finalize(action);
      return /** @type {Data} */(result.data);
    }
  };
}

test('停手写出前再次位置校正只使用最后的原操作凭据，不重复发包',async t=>{
  for(const item of ['bread','spyglass']){
    const f=fixture(t);
    if(item==='spyglass')f.replace(glass);
    const use=item==='bread'?f.run():f.sustain();await turn();
    f.metadata('main');await turn();
    assert.equal(f.correct(),true);f.controller.abort('positionCorrection');await use;
    const resume=f.block(),release=f.cleanup();await turn();
    assert.equal(f.correct(),true);resume();await release;
    await f.cleanup();
    assert.deepEqual(f.packets().map(v=>v.name),['use_item','block_dig']);assert.equal(f.packets()[1].params.status,5);
    assert.equal(f.isolated(),false);
  }
});

test('校正等待期间原使用自然结束时无需再停手，不会误报恢复失败',async t=>{
  for(const item of ['bread','spyglass']){
    const f=fixture(t);
    if(item==='spyglass')f.replace(glass);
    const use=item==='bread'?f.run():f.sustain();await turn();
    f.metadata('main');await turn();
    assert.equal(f.correct(),true);f.controller.abort('positionCorrection');await use;
    const resume=f.block(),release=f.cleanup();await turn();
    f.metadata(null);resume();await release;
    assert.equal(f.packets().length,1);assert.equal(f.isolated(),false);
  }
});

test('盾牌冷却按服务端清零包解除，实际写出前开始冷却时不发使用包',async t=>{
  const item='minecraft:shield',stack={id:item,count:1,components:[{type:'minecraft:max_stack_size',value:1},
    {type:'minecraft:damage',value:0},{type:'minecraft:max_damage',value:336}]};
  const f=fixture(t);f.replace(stack);f.coolShield(5);f.clock.advanceTo(600);
  assert.equal((await f.sustain(50,item)).reason,'cooling');assert.equal(f.packets().length,0);
  f.coolShield(0);
  const resume=f.block(),early=f.sustain(50,item);await turn();
  f.coolShield(10);resume();
  assert.equal((await early).reason,'cooling');assert.equal(f.packets().length,0);
  f.coolShield(0);
  const hold=f.sustain(50,item);await turn();f.metadata('main');await turn();f.clock.advanceTo(650);await turn();
  f.metadata(null);const result=await hold;
  assert.equal(result.reason,null);assert.equal(result.started,true);assert.equal(result.released,true);
  assert.deepEqual(f.packets().map(p=>p.name),['use_item','block_dig']);
});

/** @param {number} damage @returns {Stack} */
const shield=damage=>({id:'minecraft:shield',count:1,components:[{type:'minecraft:max_stack_size',value:1},
  {type:'minecraft:damage',value:damage},{type:'minecraft:max_damage',value:336}]});

test('同一连接换新角色后，旧角色没有清零的冷却不能阻止新角色举盾',async t=>{
  const f=fixture(t);f.replace(shield(0));f.coolShield(50);
  assert.equal((await f.sustain(10,'minecraft:shield')).reason,'cooling');
  f.replacePlayer();
  const use=f.sustain(10,'minecraft:shield');await turn();f.metadata('main');await turn();
  f.clock.advanceTo(10);await turn();f.metadata(null);
  assert.equal((await use).released,true);assert.equal(f.packets().length,2);
});

test('举盾确认后同手原盾可多次磨损，定时、主动和中断均只停手一次',async t=>{
  for(const stop of ['duration','release','interrupt']){
    const f=fixture(t);f.replace(shield(0));
    const use=f.sustain(stop==='duration'?50:undefined,'minecraft:shield');await turn();
    f.metadata('main');await turn();f.replace(shield(4));f.replace(shield(12));
    if(stop==='duration')f.clock.advanceTo(50);
    else if(stop==='release')assert.ok(f.releaseUse('op','main'));
    else f.controller.abort('interrupted');
    await turn();
    if(stop!=='interrupt')f.metadata(null);
    const result=await use;await f.cleanup();
    assert.equal(result.started,true);assert.equal(result.released,stop==='interrupt'?null:true);
    assert.equal(result.reason,stop==='interrupt'?'cancelled':null);
    assert.deepEqual(f.packets().map(p=>p.name),['use_item','block_dig']);
    assert.equal(f.packets()[1].params.status,5);
  }
});

test('首次确认前改盾、倒退磨损、改外观或原盾破损均不得停用另一件物品',async t=>{
  for(const change of ['before','rollback','variant','broken','invalid']){
    const f=fixture(t);f.replace(shield(0));
    const use=f.sustain(undefined,'minecraft:shield');await turn();
    if(change!=='before'){f.metadata('main');await turn();}
    f.replace(shield(4));
    if(change==='rollback')f.replace(shield(3));
    if(change==='variant')f.replace({...shield(9),components:[...shield(9).components,{type:'minecraft:base_color',value:5}]});
    if(change==='broken')f.stock(0);
    if(change==='invalid')f.replace(shield(336));
    f.replace(shield(4));
    assert.equal(f.releaseUse('op','main'),false);f.controller.abort();
    const result=await use;await f.cleanup();
    assert.equal(result.released,null);assert.equal(f.packets().length,1);
  }
});

const glass={id:'minecraft:spyglass',count:1,components:[{type:'minecraft:max_stack_size',value:1}]};

test('望远镜按使用位计时，同槽确认不会遗失原操作，释放写入后等待结束回包',async t=>{
  const f=fixture(t);f.replace(glass);
  const use=f.sustain(100);await turn();
  assert.equal(f.packets().length,1);assert.equal(f.packets()[0].name,'use_item');
  f.clock.advanceTo(250);await turn();
  assert.equal(f.packets().length,1);
  f.metadata('main');await turn();
  f.select(0);f.select(0);f.clock.advanceTo(349);await turn();
  assert.equal(f.packets().length,1);
  f.clock.advanceTo(350);await turn();
  assert.equal(f.packets().length,2);assert.equal(f.packets()[1].params.status,5);
  assert.equal(f.releaseUse('op','main'),false);
  let finished=false;void use.then(()=>{finished=true;});
  f.clock.advanceTo(370);await turn();assert.equal(finished,false);
  f.metadata(null);
  const result=await use;
  assert.equal(result.reason,null);assert.equal(result.waitedMs,120);
  assert.deepEqual([result.sentToServer,result.started,result.released],[true,true,true]);
  await f.cleanup();assert.equal(f.packets().length,2);
  assert.equal(f.settle().unknownEffects.length,0);
});

test('定向停止只接纳同一角色和手，提前请求不会因结束包迟到而算足时',async t=>{
  const f=fixture(t,{hand:'off'});f.replace(glass);
  const use=f.sustain(200);await turn();f.metadata('off');await turn();
  f.clock.advanceTo(10);
  assert.equal(f.releaseUse('else','off'),false);assert.equal(f.releaseUse('op','main'),false);
  assert.equal(f.releaseUse('op','off'),true);assert.equal(f.releaseUse('op','off'),false);
  await turn();f.clock.advanceTo(300);f.metadata(null);
  const result=await use;
  assert.equal(result.reason,'releasedEarly');assert.equal(result.waitedMs,10);
  assert.equal(result.released,true);assert.equal(f.packets().length,2);
});

test('望远镜换槽再回、改组件再回或换手后不释放他人的新使用',async t=>{
  for(const change of ['hand','slot','stack']){
    const f=fixture(t);f.replace(glass);
    const use=f.sustain();await turn();f.metadata('main');await turn();
    if(change==='slot'){f.select(1);f.select(0);}
    else if(change==='hand'){f.metadata('off');f.metadata('main');}
    else{
      f.replace({...glass,components:[...glass.components,{type:'minecraft:custom_model_data',value:5}]});
      f.replace(glass);
    }
    assert.equal(f.releaseUse('op','main'),false);f.controller.abort();
    const result=await use;await f.cleanup();
    assert.equal(result.started,true);assert.equal(result.released,null);
    assert.equal(f.packets().length,1);
  }
});

test('使用前切槽不会写包，原操作释放已写出但未收到结束位时中断不补发',async t=>{
  const a=fixture(t);a.replace(glass);
  const unblock=a.block(),held=a.sustain();await turn();a.select(1);unblock();
  const first=await held;await a.cleanup();
  assert.equal(first.sentToServer,false);assert.equal(a.packets().length,0);
  const f=fixture(t);f.replace(glass);
  const use=f.sustain(20);await turn();f.metadata('main');await turn();
  f.clock.advanceTo(20);await turn();
  assert.equal(f.packets().length,2);f.controller.abort();
  const result=await use;await f.cleanup();
  assert.equal(result.released,null);assert.equal(f.packets().length,2);
  assert.equal(f.settle().unknownEffects.length,1);
});

for(const stopIntent of ['interrupt','release_item'])test('MCP 进食受理到协议写出，查询保留逐份事实，重复请求不重发 '+stopIntent,async t=>{
  const f=fixture(t),{clock,contexts,operations,isolate}=f;
  const queue=createActionQueue({clock,contexts,operations,isolate,maxQueued:4,maxRetained:8,defaultTimeoutMs:5000});
  const unused=()=>assert.fail('进食不应触发其他操作');
  const application=createPlayerApplication({allowedBotNames:['A'],defaultBotName:'A',maxTimeoutMs:5000,bots:[{
    name:'A',username:'EatTest',queue,actionAuthorization:f.authorization,itemActions:{...f.control,canReleaseItem:f.canReleaseItem},
    observations:{player:unused,survival:unused,death:unused,world:unused,inventory:unused,equipment:unused,item:unused},
    session:{inspect:f.getSnapshot,connect:unused,disconnect:unused}
  }]});
  const input=new PassThrough();
  /** @type {any[]} */const messages=[];
  const output=new Writable({write(chunk,encoding,done){messages.push(JSON.parse(chunk.toString('utf8')));done();}});
  const server=createMcpStdioServer({application,input,output,clock,onClose:async()=>{await application.dispose();await queue.dispose();}});
  t.after(async()=>{await server.dispose();input.destroy();output.destroy();});
  /** @param {object} request */
  const send=request=>input.write(JSON.stringify({jsonrpc:'2.0',...request})+'\n');
  /** @param {string} id @param {string} name @param {object} args */
  async function call(id,name,args){
    send({id,method:'tools/call',params:{name,arguments:args}});await turn();
    const response=messages.at(-1);
    assert.equal(response?.id,id);assert.equal(response.error,undefined);
    assert.deepEqual(JSON.parse(response.result.content[0].text),response.result.structuredContent);
    return response.result.structuredContent;
  }
  send({id:1,method:'initialize',params:{protocolVersion:'2025-06-18',capabilities:{},clientInfo:{name:'EatTest',version:'1'}}});
  send({method:'notifications/initialized'});await turn();
  const args={intent:'eat',item:'bread',from:36,hand:'main',count:1};
  const first=await call('first','use_item',args);assert.equal(first.kind,'accepted');
  assert.deepEqual(await call('first','use_item',args),first);
  assert.equal(f.packets().length,1);
  f.stock(1);f.health(15);await turn();
  const status=await call('check','inspect_operations',{intent:'status',operationRef:first.operation.ref});
  const completed=status.data.operation;assert.equal(completed.outcome,'achieved');
  assert.deepEqual([completed.data.consumedCount,completed.data.foodBefore,completed.data.foodAfter],[1,10,15]);
  const second=await call('second','use_item',args),operationRef=second.operation.ref;
  f.metadata('main');
  const queued=await call('third','use_item',args);
  for(const [index,input] of [{operationRef,hand:'off'},{operationRef:first.operation.ref},{operationRef:queued.operation.ref}].entries()){
    const rejected=await call('no-'+index,'control_operations',{intent:'release_item',...input});
    assert.equal(rejected.outcome,'not_applicable');assert.equal(rejected.data.changed,false);
    assert.equal(f.packets().length,2);
  }
  await call('cancel','control_operations',{intent:'cancel',operationRef:queued.operation.ref});
  const stopping=await call('stop','control_operations',{intent:stopIntent,operationRef});
  assert.equal(stopping.kind,'accepted');assert.equal(stopping.data.changed,true);
  assert.equal(stopping.data.targetOperation.ref,operationRef);
  assert.deepEqual(await call('stop','control_operations',{intent:stopIntent,operationRef}),stopping);
  assert.equal((await call('again','control_operations',{intent:'release_item',operationRef})).data.changed,false);
  const interrupted=(await call('result','inspect_operations',{intent:'status',operationRef})).data.operation;
  assert.equal(interrupted.state,'interrupted');assert.equal(interrupted.error.retry,'inspect_first');
  assert.equal(interrupted.data.consumedCount,null);assert.equal(interrupted.data.sentToServer,true);
  assert.deepEqual(await call('second','use_item',args),second);
  assert.deepEqual(f.packets().map(p=>p.name),['use_item','use_item','block_dig']);
  assert.equal(f.packets()[2].params.status,5);assert.equal(f.isolated(),false);
});

test('定向释放只匹配同一操作已写出的原手，选装、换手和已移除的食物不具备释放资格',async t=>{
  for(const hand of /** @type {const} */(['main','off'])){
    const f=fixture(t,{hand}),resume=f.block();
    const action=f.run();await turn();
    assert.equal(f.canReleaseItem('op',hand),false);
    resume();await turn();
    assert.equal(f.canReleaseItem('other',hand),false);
    assert.equal(f.canReleaseItem('op',hand==='main'?'off':'main'),false);
    assert.equal(f.canReleaseItem('op',hand),true);
    assert.equal(f.canReleaseItem('op'),true);
    if(hand==='main')f.stock(1);
    else f.metadata('main');
    assert.equal(f.canReleaseItem('op'),false);
    f.controller.abort();await action;await f.cleanup();
    assert.equal(f.canReleaseItem('op'),false);
    assert.deepEqual(f.packets().map(packet=>packet.name),['use_item']);
  }
});

test('未指定食物和手时累计两份，末份物品与使用的手按实际选择报告',async t=>{
  const f=fixture(t,{count:1});
  f.replace({id:'minecraft:apple',count:1,components:[
    {type:'minecraft:food',value:{nutrition:4,saturation:2.4}},{type:'minecraft:max_stack_size',value:64}]},45);
  const action=f.control.eat({count:2},f.context);await turn();
  assert.equal(f.packets()[0]?.params.hand,0);
  f.metadata('main');f.stock(0);f.health(15);f.metadata(null);await turn();
  assert.equal(f.packets()[1]?.params.hand,1);
  f.metadata('off');f.health(19);f.stock(0,45);f.metadata(null);
  const result=await action,data=f.finish(result);
  assert.equal(result.outcome,'achieved');
  assert.deepEqual([data.item,data.hand,data.foodBefore,data.foodAfter],['minecraft:apple','off',10,19]);
  assert.deepEqual([data.confirmedCount,data.consumedCount],[2,2]);
  assert.equal(f.settle().confirmedChanges.length,2);
  assert.equal(f.settle().unknownEffects.length,0);
});

test('协议 767 逐份使用同一手，使用位清除后才取下一份的基线',async t=>{
  for(const hand of /** @type {const} */(['main','off'])){
    const f=fixture(t,{hand}),action=f.run({count:2});await turn();
    assert.equal(f.packets()[0]?.name,'use_item');
    const params=f.packets()[0].params;
    assert.deepEqual([params.hand,params.sequence,params.rotation.x,params.rotation.y],[hand==='main'?0:1,1,30,-15]);
    f.metadata(hand);f.stock(1);f.health(15);await turn();
    assert.equal(f.packets().length,1);
    f.metadata(null);await turn();assert.equal(f.packets()[1].params.sequence,2);
    f.health(20);f.stock(0);
    const result=await action;assert.equal(result.outcome,'achieved');
    const data=f.finish(result);
    assert.deepEqual([data.confirmedCount,data.consumedCount,data.foodBefore,data.foodAfter],[2,2,10,20]);
    assert.equal(f.settle().unknownEffects.length,0);assert.equal(f.settle().confirmedChanges.length,2);
  }
});

test('已收到扣减和饥饿变化但使用位尚未清除，中断后至清理前仍复核跨槽归还',async t=>{
  for(const moved of [true,false]){
    const f=fixture(t),action=f.run();await turn();
    f.metadata('main');f.stock(1);f.health(15);
    f.controller.abort('interrupted');
    const result=await action;
    if(moved)f.stock(1,12);
    f.metadata(null);await f.cleanup();
    const data=f.finish(result);
    assert.equal(data.consumedCount,moved?null:1);
    assert.equal(data.inventoryConfirmed,!moved);
    assert.equal(data.confirmedCount,moved?0:1);
    assert.equal(data.foodConfirmed,true);
    assert.equal(f.settle().unknownEffects.length,moved?1:0);
    assert.deepEqual(f.packets().map(row=>row.name),['use_item']);
  }
});

test('完整证据后的同批跨槽归还撤销进食消耗，不以原手减少替代净减少',async t=>{
  const id='minecraft:golden_apple',food=readBuiltinItemPrototype(id)?.components['minecraft:food'];
  const apple={id,count:2,components:[{type:'minecraft:food',value:food},{type:'minecraft:max_stack_size',value:64}]};
  for(const phase of ['return','ended','again','mode','cleanup','unrelated','ordinary']){
    const ordinary=phase==='ordinary',f=fixture(t,ordinary?{count:2}:{count:0,food:20});
    if(!ordinary)f.replace(apple);
    const action=f.run(ordinary?{item:'bread'}:{item:id,allowWhenFull:true});await turn();
    f.metadata('main');
    if(phase==='cleanup')f.controller.abort('interrupted');
    const running=phase==='cleanup'?await action:null;
    if(!ordinary){f.complete();f.applyEffect('regeneration',1,100);f.applyEffect('absorption',0,2400);}
    if(ordinary){f.stock(1);f.health(15);}else f.replace({...apple,count:1});
    if(phase==='ended'||phase==='cleanup')f.metadata(null);
    if(phase==='mode')f.mode(1);
    if(ordinary||phase==='unrelated')f.stock(1,12);else f.replace({...apple,count:1},12);
    if(phase==='again')f.stock(0,12);
    if(phase==='mode')f.mode(0);
    f.metadata(null);
    const result=running??await action;
    await f.cleanup();
    const data=f.finish(result),ok=phase==='unrelated';
    assert.equal(f.finalize(result).outcome,ok?'achieved':'unknown',phase);
    assert.equal(data.confirmedCount,ok?1:0,phase);assert.equal(data.consumedCount,ok?1:null,phase);
    assert.equal(data.inventoryConfirmed,ok,phase);
    assert.equal(data.foodConfirmed,ordinary,phase);
    if(!ordinary)assert.equal(data.effectsConfirmed,true,phase);
    assert.equal(f.settle().unknownEffects.length,ok?0:1,phase);
    assert.deepEqual(f.packets().map(row=>row.name),['use_item'],phase);
  }
});

test('金苹果只有原手写出、完成使用与本份新效果齐全才确认，完成后不再释放',async t=>{
  const id='minecraft:golden_apple',food=readBuiltinItemPrototype(id)?.components['minecraft:food'];
  const apple={id,count:2,components:[{type:'minecraft:food',value:food},{type:'minecraft:max_stack_size',value:64}]};
  for(const part of ['full','pending','noUse','noFinish','noEffects','stale','wrongHand','finishOnly']){
    const f=fixture(t,{count:0});f.replace(apple);
    if(part==='stale')f.complete();
    const action=f.run({item:id});await turn();
    assert.deepEqual(f.packets().map(packet=>packet.name),['use_item']);
    if(part!=='noUse')f.metadata(part==='wrongHand'?'off':'main');
    if(part!=='noFinish'&&part!=='stale')f.complete();
    if(part!=='finishOnly'){
      if(part!=='noEffects'){
        f.applyEffect('regeneration',1,100);
        if(part!=='pending')f.applyEffect('absorption',0,2400);
      }
      f.replace({...apple,count:1});f.health(14);f.metadata(null);
    }
    if(part!=='full')f.controller.abort('interrupted');
    const result=await action;
    await f.cleanup();
    const data=f.finish(result);
    assert.equal(result.outcome,part==='full'?'achieved':'unknown',part);
    assert.equal(data.effectsConfirmed,part==='full',part);
    assert.equal(data.confirmedCount,part==='full'?1:0,part);
    assert.equal(f.settle().unknownEffects.length,part==='full'?0:1);
    if(part==='finishOnly'||part==='wrongHand')assert.equal(data.consumedCount,null);
    else assert.deepEqual([data.inventoryConfirmed,data.foodConfirmed,data.consumedCount],[true,true,1],part);
    assert.equal(f.packets().length,1);
  }
});

test('本人完成包先于原手使用位或在结束后重复到达，不得再次归因或释放',async t=>{
  const item='minecraft:golden_apple',food=readBuiltinItemPrototype(item)?.components['minecraft:food'];
  const apple={id:item,count:2,components:[{type:'minecraft:food',value:food},{type:'minecraft:max_stack_size',value:64}]};
  for(const order of ['before','after','duplicate','abort']){
    const f=fixture(t,{count:0});f.replace(apple);
    const action=f.run({item});await turn();
    assert.equal(f.canReleaseItem('op'),true);
    if(order==='after'||order==='duplicate')f.metadata('main');
    f.complete();
    assert.equal(f.canReleaseItem('op'),false,order);
    if(order==='abort')f.controller.abort('interrupted');
    else{
      if(order==='before')f.metadata('main');
      if(order==='after')f.metadata(null);
      f.complete();
      f.applyEffect('regeneration',1,100);f.applyEffect('absorption',0,2400);
      f.replace({...apple,count:1});f.health(14);f.metadata(null);
    }
    const result=await action;
    await f.cleanup();
    const data=f.finish(result);
    assert.equal(result.outcome,'unknown',order);
    assert.equal(data.confirmedCount,0);
    assert.equal(data.effectsConfirmed,false);
    assert.equal(f.packets().length,1);
    assert.equal(f.settle().unknownEffects.length,1);
  }
});

test('金苹果预检和写出之间已得到同类效果时不使用，提前的完成事件无效',async t=>{
  const id='minecraft:golden_apple',food=readBuiltinItemPrototype(id)?.components['minecraft:food'];
  const f=fixture(t,{count:0});
  f.replace({id,count:1,components:[{type:'minecraft:food',value:food},{type:'minecraft:max_stack_size',value:64}]});
  const release=f.block(),action=f.run({item:id});await turn();
  f.complete();f.applyEffect('absorption',0,2400);release();
  const result=await action;
  assert.equal(result.outcome,'unmet');assert.equal(f.finish(result).reason,'foodEffectsActive');
  assert.deepEqual(f.packets(),[]);assert.equal(f.settle().unknownEffects.length,0);
});

function stew(){
  const bowl=defaultSoupBowl(),item='minecraft:mushroom_stew';
  const food=readBuiltinItemPrototype(item)?.components['minecraft:food'];
  const soup={id:item,count:1,components:[{type:'minecraft:max_stack_size',value:1},
    {type:'minecraft:food',value:{...food,using_converts_to:bowl}}]};
  return {bowl,soup,request:{item,components:{'minecraft:food':food}}};
}

test('有序写出两碗汤，各自复核餐前基线，第二份未知仍报告第一份已收到的碗',async t=>{
  for(const step of ['complete','unknown','bowlOnly']){
    const {bowl,soup,request}=stew(),f=fixture(t,{count:0,food:6});
    f.replace(soup);f.replace(soup,37);
    const work=f.run({...request,count:2});await turn();
    assert.deepEqual(f.packets().map(p=>p.name),['use_item']);
    f.metadata('main');f.health(12);f.replace(bowl);f.metadata(null);await turn();
    assert.equal(f.packets().filter(p=>p.name==='use_item').length,2);
    if(step!=='unknown')f.replace(bowl,37);
    if(step==='complete')f.health(18);
    else f.controller.abort('interrupted');
    const action=await work;await f.cleanup();
    const result=f.finish(action);
    assert.equal(action.outcome,step==='complete'?'achieved':'unknown');
    assert.equal(result.consumedCount,step==='unknown'?null:2);
    assert.equal(result.confirmedCount,step==='complete'?2:1);
    assert.equal(result.bowlCount,step==='unknown'?1:2);
    assert.equal(f.packets().filter(p=>p.name==='block_dig').length,Number(step==='unknown'));
    assert.equal(f.packets().filter(p=>p.name==='use_item').length,2);
  }
});

test('副手汤转换失败或中断后不报零消耗，仅原手仍有同一份汤时发送释放',async t=>{
  for(const step of ['interrupted','changed','confirmed','stockOnly']){
    const {bowl,soup,request}=stew(),f=fixture(t,{count:0,hand:'off'});
    f.replace(soup);
    const work=f.run(request);await turn();
    assert.equal(f.packets()[0]?.name,'use_item');assert.equal(f.packets()[0]?.params.hand,1);
    f.metadata('off');
    if(step!=='stockOnly')f.health(16);
    if(step==='confirmed'||step==='stockOnly')f.replace(bowl);
    if(step==='changed')f.replace({...bowl,count:2});
    if(step==='confirmed')f.metadata(null);
    else f.controller.abort('interrupted');
    const action=await work;await f.cleanup();
    const data=f.finish(action),inventory=step==='confirmed'||step==='stockOnly';
    assert.equal(action.outcome,step==='confirmed'?'achieved':'unknown');
    assert.equal(data.bowlCount,inventory?1:undefined);
    assert.equal(data.consumedCount,inventory?1:null);
    assert.equal(data.foodConfirmed,step!=='stockOnly');
    assert.equal(f.packets().filter(p=>p.name==='block_dig').length,Number(step==='interrupted'));
  }
});

test('主动锁定来源槽不借用其他槽第二份汤，未指定汤种时不自动食用',async t=>{
  const {soup,bowl,request}=stew();
  const automatic=fixture(t,{count:0,food:6});
  automatic.replace(soup);
  const declined=await automatic.run({item:undefined,components:request.components});
  assert.equal(automatic.finish(declined).reason,'foodConversionUnsupported');
  assert.deepEqual(automatic.packets(),[]);
  const f=fixture(t,{count:0,food:6});
  f.replace(soup);f.replace(soup,37);
  const action=f.run({...request,count:2,from:36});await turn();
  f.health(12);f.replace(bowl);
  const partial=await action,data=f.finish(partial);
  assert.equal(partial.outcome,'partial');assert.equal(data.reason,'foodNotFound');
  assert.equal(data.bowlCount,1);assert.equal(data.consumedCount,1);
  assert.deepEqual(f.packets().map(p=>p.name),['use_item']);
});

test('未同步、满饥饿、缺指定食物、目标已满足均不写包，发送排队期间再检查饥饿目标',async t=>{
  for(const [food,reason] of /** @type {const} */([[null,'foodUnavailable'],[20,'foodFull']])){
    const f=fixture(t,{food});assert.equal(f.finish(await f.run()).reason,reason);assert.equal(f.packets().length,0);
  }
  const empty=fixture(t);
  assert.equal(empty.finish(await empty.run({item:'carrot'})).reason,'foodNotFound');assert.equal(empty.packets().length,0);
  const changed=fixture(t),resume=changed.block(),action=changed.run({targetFood:14});await turn();
  changed.health(14);resume();
  const result=await action;assert.equal(result.outcome,'achieved');assert.equal(changed.finish(result).consumedCount,0);
  assert.deepEqual(changed.packets(),[]);assert.deepEqual(changed.settle().unknownEffects,[]);
});

test('只取得单边证据时保留未知效果，已扣减或换手后不能释放，原手中断只释放一次',async t=>{
  for(const phase of ['none','food','inventory','other','disconnect']){
    const f=fixture(t),action=f.run();await turn();
    if(phase==='food')f.health(15);
    if(phase==='inventory')f.stock(1);
    if(phase==='other')f.metadata('off');
    if(phase==='disconnect')f.disconnect();
    f.controller.abort('interrupted');
    const result=await action;
    assert.throws(f.wrongClaim);
    await f.cleanup();await f.cleanup();
    const data=f.finish(result);
    assert.equal(data.confirmedCount,0);assert.equal(data.consumedCount,phase==='inventory'?1:null);
    assert.equal(data.foodConfirmed,phase==='food');assert.equal(f.settle().unknownEffects.length,1);
    const expected=phase==='none'||phase==='food';
    assert.equal(f.packets().length,expected?2:1);
    if(expected)assert.deepEqual([f.packets()[1].name,f.packets()[1].params.status],['block_dig',5]);
    assert.equal(f.isolated(),false);
  }
});

test('原手结束后仍接收迟到事实，同手再次使用不能归因或释放',async t=>{
  for(const renewed of [true,false]){
    const f=fixture(t,{hand:'off'}),action=f.run();await turn();
    f.metadata('off');f.metadata(null);
    if(renewed)f.metadata('off');
    f.stock(1);f.health(15);
    const result=await action;await f.cleanup();
    assert.equal(f.finish(result).confirmedCount,renewed?0:1);
    assert.equal(f.settle().unknownEffects.length,renewed?1:0);
    assert.equal(f.packets().length,1);
  }
});

test('临时切换快捷栏后，恢复前及恢复写出前都不能打断下一次使用',async t=>{
  for(const phase of ['ready','restarted','queued']){
    const f=fixture(t,{mainSlot:37}),action=f.run();await turn();
    assert.deepEqual(f.packets().map(p=>p.name),['held_item_slot','use_item']);
    f.metadata('main');f.stock(1);f.health(15);
    const resume=phase==='queued'?f.block():null;
    f.metadata(null);
    if(resume)await turn();
    if(phase!=='ready')f.metadata('main');
    resume?.();
    const result=await action,data=f.finish(result);
    assert.equal(data.confirmedCount,1);assert.equal(data.consumedCount,1);
    assert.equal(data.reason,phase==='ready'?null:'restoreFailed');
    assert.equal(result.outcome,phase==='ready'?'achieved':'partial');
    assert.equal(f.packets().length,phase==='ready'?3:2);
    if(phase==='ready')assert.equal(f.packets()[2].params.slotId,0);
  }
});

test('释放排队期间已完成、使用位清除或换手只撤销清理，实际写入异常才隔离',async t=>{
  for(const phase of ['complete','changed','ended','death','error']){
    const f=fixture(t),action=f.run();await turn();f.controller.abort('interrupted');
    f.metadata('main');
    const result=await action,resume=f.block(),closing=f.cleanup();await turn();
    if(phase==='complete'){f.stock(1);f.health(15);}
    if(phase==='changed')f.metadata('off');
    if(phase==='ended')f.metadata(null);
    if(phase==='death')f.die();
    if(phase==='error')f.socket.fail=true;
    resume();
    if(phase==='error')await assert.rejects(closing);else await closing;
    assert.equal(f.isolated(),phase==='error');
    assert.equal(f.finish(result).confirmedCount,phase==='complete'?1:0);
    assert.equal(f.packets().length,phase==='error'?2:1);
  }
});

test('选槽和还原的实际写端拒绝物品、数量和窗口变化，但不受无关槽同步影响',async t=>{
  for(const restoring of [false,true])for(const change of ['count','components','original','window','unrelated']){
    const f=fixture(t,{mainSlot:37});
    let resume=restoring?null:f.block();
    const action=f.run();await turn();
    if(restoring){
      f.metadata('main');f.stock(1);f.health(15);
      resume=f.block();f.metadata(null);await turn();
    }
    if(change==='window')f.cycleWindow();
    if(change==='count')f.stock(restoring?2:1);
    if(change==='components')f.stock(restoring?1:2,37,3);
    if(change==='original')f.stock(1,36);
    if(change==='unrelated')f.stock(1,9);
    resume?.();await turn();
    if(!restoring&&change==='unrelated'){f.stock(1);f.health(15);}
    const result=await action,data=f.finish(result);
    assert.equal(result.outcome,change==='unrelated'?'achieved':restoring?'partial':'unmet');
    assert.equal(data.reason,change==='unrelated'?null:restoring?'restoreFailed':'equipmentChanged');
    assert.equal(data.confirmedCount,change==='unrelated'||restoring?1:0);
    assert.deepEqual(f.packets().map(p=>p.name),change==='unrelated'?['held_item_slot','use_item','held_item_slot']:
      restoring?['held_item_slot','use_item']:[]);
  }
});

test('清理中才收到双确认时仍要复核目标与装备，保留已完成的一份',async t=>{
  for(const phase of ['met','dropped','unavailable','selection','window']){
    const f=fixture(t,{mainSlot:phase==='selection'?37:36}),action=f.run({targetFood:15});
    await turn();f.metadata('main');f.controller.abort('interrupted');
    const result=await action,resume=f.block(),closing=f.cleanup();await turn();
    f.stock(1);f.health(15);
    if(phase==='dropped')f.health(14);
    if(phase==='unavailable')f.health(21);
    if(phase==='window')f.cycleWindow();
    f.metadata(null);resume();await closing;
    const final=f.finalize(result),data=f.finish(result);
    assert.equal(final.outcome,phase==='met'?'achieved':'partial');
    assert.equal(data.reason,phase==='met'?null:'cancelled');
    assert.deepEqual([data.confirmedCount,data.consumedCount,data.foodConfirmed,data.foodAfter],[1,1,true,phase==='dropped'?14:15]);
    assert.deepEqual(f.packets().map(p=>p.name),phase==='selection'?['held_item_slot','use_item']:['use_item']);
  }
});

test('按名进食跨槽只取相同有效组件，不够时不改吃另一种同名物品',async t=>{
  for(const matching of [false,true]){
    const f=fixture(t,{count:1});
    f.stock(1,37,matching?6:2);
    const action=f.run({count:2});await turn();
    f.stock(0);f.health(15);await turn();
    if(f.packets().length>1){f.stock(0,37);f.health(20);}
    const result=await action,data=f.finish(result);
    assert.equal(result.outcome,matching?'achieved':'partial');
    assert.equal(data.reason,matching?null:'foodComponentsMismatch');
    assert.equal(data.confirmedCount,matching?2:1);
    assert.equal(f.packets().filter(p=>p.name==='use_item').length,matching?2:1);
  }
});

test('排队期间指定来源只接受原有效物品，数量变化与无关槽更新不阻塞',async t=>{
  for(const phase of ['replaced','empty','matching','unrelated','window']){
    const f=fixture(t,{count:phase==='empty'?0:2});
    const execute=f.control.prepareEat({from:36});
    if(phase==='replaced')f.stock(2,36,1);
    if(phase==='empty'||phase==='matching')f.stock(1);
    if(phase==='unrelated')f.stock(1,10);
    if(phase==='window')f.cycleWindow();
    const action=execute(f.context);await turn();
    const accepted=phase==='matching'||phase==='unrelated';
    if(f.packets().length){f.stock(phase==='matching'?0:1);f.health(15);}
    const result=await action,data=f.finish(result);
    assert.equal(result.outcome,accepted?'achieved':'unmet');
    assert.equal(data.reason,accepted?null:phase==='window'?'windowChanged':phase==='empty'?'foodNotFound':'inventoryChanged');
    assert.equal(data.consumedCount,accepted?1:0);
    assert.equal(f.packets().length,accepted?1:0);
  }
});

test('下一份缺货保留上一份的两侧确认，第二份到期只保留其实际库存事实',async t=>{
  const f=fixture(t,{count:1}),first=f.run({count:2});await turn();f.stock(0);f.health(15);
  const partial=await first;assert.equal(partial.outcome,'partial');
  const data=f.finish(partial);
  assert.deepEqual([data.confirmedCount,data.consumedCount,data.inventoryConfirmed,data.foodConfirmed],[1,1,true,true]);
  const g=fixture(t),second=g.run({count:2});await turn();g.health(15);g.stock(1);await turn();
  g.stock(0);g.clock.advanceTo(5000);const result=await second;await g.cleanup();
  const timed=g.finish(result);
  assert.deepEqual([timed.confirmedCount,timed.consumedCount,timed.foodConfirmed,timed.foodAfter],[1,2,false,null]);
  assert.equal(g.settle().unknownEffects.length,1);assert.equal(g.packets().length,2);
});

test('饥饿目标在收尾后用当前值复核，越界输入保留已确认的原份事实',async t=>{
  for(const value of [19,21]){
    const f=fixture(t),action=f.run({targetFood:18});await turn();
    f.metadata('main');f.stock(1);f.health(15);f.health(value);f.metadata(null);
    const result=await action,data=f.finish(result);
    assert.equal(result.outcome,value===19?'achieved':'partial');
    assert.equal(data.reason,value===19?null:'foodUnavailable');
    assert.deepEqual([data.foodConfirmed,data.foodAfter,data.confirmedCount],[true,value===19?19:15,1]);
    assert.equal(f.packets().length,1);
  }
});

test('短暂离开生存模式后不归因于原份，写入前模式变化也不得发送',async t=>{
  const f=fixture(t),action=f.run();await turn();
  f.mode(1);f.mode(0);f.stock(1);f.health(15);
  const result=await action;await f.cleanup();
  assert.equal(result.outcome,'unknown');assert.equal(f.finish(result).confirmedCount,0);
  assert.equal(f.settle().unknownEffects.length,1);assert.equal(f.packets().length,1);
  const g=fixture(t),resume=g.block(),delayed=g.run();await turn();
  g.mode(1);g.mode(0);resume();
  assert.equal(g.finish(await delayed).reason,'survivalRequired');
  assert.equal(g.packets().length,0);
});

test('在有序写入前中断不归因，进入写端失败则不得自动重试或认作零消耗',async t=>{
  const f=fixture(t),resume=f.block(),action=f.run();await turn();
  f.controller.abort('interrupt');resume();const stopped=await action;await f.cleanup();
  assert.equal(f.finish(stopped).consumedCount,0);assert.deepEqual(f.packets(),[]);
  assert.equal(f.settle().unknownEffects.length,0);
  const g=fixture(t);g.socket.fail=true;const failed=await g.run();
  g.disconnect();await g.cleanup();
  assert.equal(failed.outcome,'unknown');assert.equal(g.finish(failed).consumedCount,null);
  assert.equal(g.settle().unknownEffects.length,1);assert.equal(g.packets().length,1);
});
