import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createInventoryActionTransport } from '../src/bootstrap/inventoryActionTransport.js';
import { createPacketBoundary } from '../src/adapters/minecraft/packetBoundary.js';
import { minecraftProtocolData } from '../src/adapters/minecraft/protocolData.js';
import { createNetworkItemSources, requireInventorySlotSource } from '../src/adapters/minecraft/networkItemSources.js';
import { createMinecraftInventory } from '../src/adapters/minecraft/minecraftInventory.js';
import { canWear, planEquipment } from '../src/inventory/equipment.js';
import { inventoryStackState, sameInventoryStackState } from '../src/inventory/inventoryItem.js';
import { equipmentActionResult } from '../src/application/inventoryActions.js';
import { settleActionResult } from '../src/contracts/action-result.js';
import { createPlayerObservations } from '../src/adapters/minecraft/playerObservation.js';
import { createPlayerInventory } from '../src/inventory/playerInventory.js';
import { createWindowInventory } from '../src/inventory/windowInventory.js';
import { createInventoryTransactions } from '../src/inventory/inventoryTransactions.js';
import { inventoryTransactionSnapshot } from '../src/inventory/inventoryTransactionSnapshot.js';
import { windowPacketInput } from '../src/adapters/minecraft/windowPacketInput.js';
import { builtinItemDefaults } from '../src/rules/itemRules.js';
import { minecraftBuiltInRegistryCatalog } from '../src/adapters/minecraft/builtInRegistryData.js';
import { createProtocolLifecycle, offlinePlayerUuid } from '../src/adapters/minecraft/protocolLifecycle.js';
import { createOrderedPacketSender } from '../src/adapters/minecraft/orderedPacketSender.js';
import { createContextFactory } from '../src/application/actionContext.js';
import { createControlArbiter } from '../src/scheduler/controlArbiter.js';
import { FakeClock } from './helpers/fakeClock.js';

/** @typedef {import('../src/contracts/kernel.js').ActionContext} Context */
/** @typedef {import('../src/contracts/kernel.js').ControlLease} Lease */
/** @typedef {import('../src/contracts/effects.js').EffectIntent} Intent */
/** @typedef {import('../src/contracts/inventory-transaction.js').InventoryClickCommand} Command */
const stoneId = minecraftBuiltInRegistryCatalog.entriesByRegistry('minecraft:item')?.indexOf('minecraft:stone');
const dirtId = minecraftBuiltInRegistryCatalog.entriesByRegistry('minecraft:item')?.indexOf('minecraft:dirt');

async function flush() { for (let index = 0; index < 8; index++) await Promise.resolve(); }
/** @param {{name?:string,hotbar?:boolean,gear?:boolean,correctAtWrite?:number,carried?:boolean,sourceCount?:number,encode?:(bytes:Buffer)=>Promise<Buffer>|Buffer,failWrite?:boolean,failRegister?:boolean,rejectAtWrite?:boolean}} [options] */
async function fixture(options = {}) {
  const clock = new FakeClock(), lifetime = new AbortController();
  const sessionRef = options.name ?? 'inventory-transport';
  let active = true, sequence = 0;
  const scope = Object.freeze({ sessionRef, epoch: 1, configurationEpoch: 1, dimensionEpoch: 1, entityRevision: 1 });
  /** @type {import('../src/contracts/kernel.js').SessionSnapshot} */ let session = Object.freeze({ sessionRef, epoch: 1, dimensionEpoch: 1, executionGeneration: 1,
    state: /** @type {const} */ ('ready'), gameVersion: /** @type {const} */ ('1.21.1'), dimensionRef: 'minecraft:overworld', isolated: false });
  const contexts = createContextFactory({ sessionRef, botRef: sessionRef, clock, getSnapshot: () => session, permissions: ['window','equipment','observe'], cleanupTimeoutMs: 100,
    advanceExecution: () => { session = Object.freeze({ ...session, executionGeneration: session.executionGeneration + 1 }); },
    settleExecution: async () => true, isolate: () => {} });
  const arbiter = createControlArbiter({ clock, getSnapshot: () => session, validateContext: contexts.validate, writeFrame: () => {},
    settleOwner: async () => ({ settled: true }), isolate: () => {}, maxInputDurationMs: 1000, cleanupTimeoutMs: 100 });
  const sources = createNetworkItemSources({ getScope: () => active ? scope : null });
  const incoming = createPacketBoundary({ state: 'play', direction: 'toClient', data: minecraftProtocolData, slotSources: sources });
  const outgoing = createPacketBoundary({ state: 'play', direction: 'toServer', data: minecraftProtocolData, slotSources: sources });
  const inventory = createMinecraftInventory(createPlayerInventory, { scope, isCurrent: () => active, wireSources: sources, itemDefaults: builtinItemDefaults, windowFactory: createWindowInventory });
  let onInventory = () => {};
  const protocol = createProtocolLifecycle({ signal: lifetime.signal, clock, isCurrent: () => active, endpoint: { host: '127.0.0.1', port: 25565 }, username: 'Items',
    clientSettings: { locale: 'zh_cn', viewDistance: 8, chatFlags: 0, chatColors: true, skinParts: 127, mainHand: 1, enableTextFiltering: false, enableServerListing: true },
    sendPacket: (_packet, guard) => { assert.equal(guard(), true); }, setCompressionThreshold: () => true, getChunkRate: () => 1, onConfiguration() {}, onError() {},
    onPacket(packet, stamp) {
      sequence++;
      if (packet.data.name === 'window_items' || packet.data.name === 'set_slot') {
        sources.admit(packet, stamp, scope, sequence);
        if (packet.data.name === 'window_items') inventory.applyWindowItems({ sequence, ...packet.data.params });
        else inventory.applySetSlot({ sequence, ...packet.data.params });
        onInventory();
      } else if(packet.data.name==='held_item_slot'){inventory.applyHeldItemSlot({sequence,...packet.data.params});onInventory();
      } else if(packet.data.name==='craft_progress_bar'){
        inventory.windowPort.applyProperty(windowPacketInput(packet,stamp,sequence,{itemDefaults:builtinItemDefaults}).input);onInventory();
      } else if (packet.data.name === 'open_window') {
        inventory.windowPort.open(windowPacketInput(packet,stamp,sequence,{itemDefaults:builtinItemDefaults}).input);onInventory();
      }
    } });
  await protocol.start();
  await protocol.receive({ state: 'login', direction: 'toClient', data: { name: 'success', params: { username: 'Items', uuid: offlinePlayerUuid('Items'), properties: [] } } });
  await protocol.receive({ state: 'configuration', direction: 'toClient', data: { name: 'finish_configuration', params: {} } });
  const carried = options.carried ? { itemCount: 3, itemId: stoneId, addedComponentCount: 0, removedComponentCount: 0, components: [], removeComponents: [] } : { itemCount: 0 };
  /** @param {string} name @param {Record<string,any>} params */
  async function receive(name, params) { await protocol.receive(/** @type {import('../src/adapters/minecraft/protocolLifecycle.js').IncomingPacket} */ (incoming.decode(incoming.encode({ name, params })))); }
  await receive('window_items', { windowId: 0, stateId: 3, items: Array.from({ length: 46 }, (_, index) => index === 9 && options.sourceCount ?
    { itemCount: options.sourceCount, itemId: stoneId, addedComponentCount: 0, removedComponentCount: 0, components: [], removeComponents: [] } : { itemCount: 0 }), carriedItem: carried });
  const context = contexts.beginOperation({ botRef: sessionRef, permissions: options.gear?['equipment','window']:[options.hotbar?'equipment':'window'] }, 1000);
  const acquired = arbiter.controlPort.acquire(options.gear?['equipment','hand','window']:['hand', options.hotbar?'equipment':'window'], context); assert.equal(acquired.status, 'granted');
  if (acquired.status !== 'granted') throw new Error('缺少窗口租约。');
  /** @type {Buffer[]} */ const writes = [];
  const socket = Object.assign(new EventEmitter(), { write(/** @type {Buffer} */ bytes, /** @type {(error?:Error|null)=>void} */ callback) {
    if (options.failWrite) { const error = new Error('写入失败'); callback(error); throw error; }
    writes.push(Buffer.from(bytes));
    if(options.correctAtWrite!==undefined)inventory.applyHeldItemSlot({sequence:++sequence,slot:options.correctAtWrite});
    callback(); return true;
  } });
  let connected = true, onQueuedSelectionRead=()=>{};
  const sender = createOrderedPacketSender({ socket, clock, signal: lifetime.signal, isCurrent: () => active, isConnected: () => active && connected,
    encode: options.encode ?? (bytes => bytes), onFailure: () => {} });
  /** @type {{kind:string,effectRef:object,command:Command}[]} */ const registered = [];
  /** @type {ReturnType<typeof createInventoryActionTransport>['createGameGuard'] extends (...args:any[])=>infer T?T:never} */ let guard;
  /** @type {{intent:Intent,writeNow:()=>unknown}|null} */ let binding = null;
  /** @type {Intent|null} */ let lastIntent = null;
  const gamePort = { get issuerPort() { return guard.issuerPort; }, get transactionPort() { return guard.transactionPort; },
    async send(/** @type {Intent} */ intent, /** @type {Context} */ current, /** @type {object} */ lease) {
      lastIntent = intent;
      const bytes = outgoing.encode(transport.encodeEffect(intent, current));
      return sender.enqueue(bytes, { signal: current.signal, deadlineMonoMs: current.deadlineMonoMs, commit: writeNow => {
        binding = { intent, writeNow };
        try { const result = guard.sendPort.commit(intent, current, lease); if (result.status !== 'accepted') throw new Error(result.reason); return result; }
        finally { binding = null; }
      } });
    },
    async sendCleanupReturn(/** @type {Intent} */ intent, /** @type {import('../src/contracts/kernel.js').CleanupContext} */ cleanup, /** @type {object} */ claim) {
      const bytes=outgoing.encode(transport.encodeCleanupEffect(intent,cleanup));
      return sender.enqueue(bytes,{signal:cleanup.signal,deadlineMonoMs:cleanup.cleanupDeadlineMonoMs,commit:writeNow=>{
        binding={intent,writeNow};
        try {assert.ok(guard.cleanupPort);const result=guard.cleanupPort.commit(intent,cleanup,claim);if(result.status!=='accepted')throw new Error(result.reason);return result;}
        finally {binding=null;}
      }});
    } };
  const windowAccess={window:inventory.windowPort.snapshot,closeWindow:inventory.windowPort.closeLocal};
  const transport = createInventoryActionTransport({ clock, sessionRef, validateContext: contexts.validate,
    validateLease: (lease, current, resources) => arbiter.controlPort.validateLease(/** @type {Lease} */ (lease), current, /** @type {readonly import('../src/contracts/kernel.js').ControlResource[]} */ (resources)),
    getGamePort: () => gamePort, getWindowAccess:()=>windowAccess, getHotbarSelection: () => {if(binding)onQueuedSelectionRead();return active?inventory.selection:null;},
    onSubmitted: (_intent, _context, command) => {
      if (options.failRegister) throw new Error('登记失败');
      const effectRef = Object.freeze({}); registered.push({ kind: 'submitted', effectRef, command }); return effectRef;
    },
    onUncertain: (_intent, _context, command, previous) => { const effectRef = previous ?? Object.freeze({}); registered.push({ kind: 'uncertain', effectRef, command }); return effectRef; },
    recovery:{snapshot:()=>{const windows=inventory.windowPort.snapshot();assert.ok(windows);return inventoryTransactionSnapshot(inventory.snapshot(),windows);},
      validateCleanup:contexts.validateCleanup,reserveLease:arbiter.recoveryPort.reserve,validateLease:arbiter.recoveryPort.validate,releaseLease:arbiter.recoveryPort.release} });
  guard = transport.createGameGuard(intent => {
    if (!binding || binding.intent !== intent) throw new Error('写入没有当前队头绑定。');
    if (options.rejectAtWrite) connected = false;
    return binding.writeNow();
  });
  const cursor = inventory.snapshot().cursor; assert.ok(cursor);
  const command = Object.freeze({ windowId: 0, stateId: 3, slot: 9, button: /** @type {const} */ (0), cursor });
  return { transport, command, context, lease: acquired.lease, writes, registered, sender, contexts, arbiter, clock, outgoing, inventory, receive,
    observe: (/** @type {()=>void} */ listener) => { onInventory = listener; },
    lastIntent: () => lastIntent, gamePort,
    onQueuedSelectionRead:(/** @type {()=>void} */ callback)=>{onQueuedSelectionRead=callback;},
    invalidate() { active = false; },
    async close() { sender.stop(); await sender.settle(clock.nowMonoMs() + 100); lifetime.abort(); protocol.close(); inventory.dispose(); sources.dispose(); incoming.dispose(); outgoing.dispose(); contexts.dispose(); arbiter.dispose(); } };
}

test('真实快捷栏包区分本地默认、实际提交与服务器纠正，并隔离两个角色', async () => {
  const a=await fixture({name:'hotbar-a',hotbar:true}), b=await fixture({name:'hotbar-b',hotbar:true});
  try {
    const baseline=a.inventory.snapshot().lastSequence;
    for(const index of [0,8]){
      const result=await a.transport.selectHotbar(index,a.context,a.lease);
      assert.deepEqual(result,{status:'selected',selectedHotbarSlot:index,sentToServer:true,serverCorrectionSlot:null});
      const packet=a.outgoing.decode(a.writes[a.writes.length-1]).data;
      assert.equal(packet.name,'held_item_slot');assert.deepEqual({...packet.params},{slotId:index});
      assert.equal(a.inventory.equipment().slots?.main?.slot,36+index);
      assert.equal(a.inventory.snapshot().lastSelectedInput,null);assert.equal(a.inventory.snapshot().lastSequence,baseline);
    }
    assert.equal((await a.transport.selectHotbar(8,a.context,a.lease)).status,'unchanged');
    assert.equal(a.writes.length,2);assert.equal(b.writes.length,0);assert.equal(b.inventory.snapshot().selected,0);
    await a.receive('held_item_slot',{slot:2});assert.equal(a.inventory.selection.read().source,'server');
    assert.equal((await a.transport.selectHotbar(2,a.context,a.lease)).sentToServer,false);
    assert.equal((await b.transport.selectHotbar(3,a.context,a.lease)).status,'notSent');assert.equal(b.writes.length,0);
  } finally {await a.close();await b.close();}
});

test('选槽等待发送时取消、实体失效或收到纠正，旧操作不能写入主手', async () => {
  for(const event of ['cancel','invalidate','correct','window']){
    let unblock=()=>{};
    const gate=new Promise(/** @param {(value?:void)=>void} resolve */resolve=>{unblock=resolve;});
    const f=await fixture({hotbar:true,encode:async bytes=>{await gate;return bytes;}});
    try {
      const request=f.transport.selectHotbar(8,f.context,f.lease);
      await flush();
      if(event==='cancel')f.contexts.cancel(f.context.operationRef,'cancelled');
      else if(event==='invalidate')f.invalidate();
      else if(event==='correct')await f.receive('held_item_slot',{slot:3});
      else await f.receive('set_slot',{windowId:0,stateId:4,slot:10,item:{itemCount:0}});
      unblock();const result=await request;
      assert.equal(f.writes.length,event==='window'?1:0);
      assert.equal(result.sentToServer,event==='window');
      assert.equal(result.status,event==='window'?'selected':event==='correct'?'corrected':'notSent');
      assert.equal(result.serverCorrectionSlot,event==='correct'?3:null);
      if(event!=='invalidate')assert.equal(f.inventory.snapshot().selected,event==='window'?8:event==='correct'?3:0);
    }finally{unblock();await f.close();}
  }
});

test('最后读取热栏期间撤销租约不能写包，已写后纠正保留两个独立事实',async()=>{
  const revoked=await fixture({hotbar:true});
  try {
    let reads=0;
    revoked.onQueuedSelectionRead(()=>{if(++reads===2)revoked.arbiter.controlPort.release(revoked.lease,revoked.context);});
    const result=await revoked.transport.selectHotbar(8,revoked.context,revoked.lease);
    assert.ok(reads>=2);assert.equal(result.status,'notSent');assert.equal(revoked.writes.length,0);
  }finally{await revoked.close();}
  const corrected=await fixture({hotbar:true,correctAtWrite:2});
  try {
    const result=await corrected.transport.selectHotbar(8,corrected.context,corrected.lease);
    assert.deepEqual(result,{status:'corrected',selectedHotbarSlot:2,sentToServer:true,serverCorrectionSlot:2});
    assert.equal(corrected.writes.length,1);assert.equal(corrected.inventory.equipment().slots?.main?.slot,38);
  }finally{await corrected.close();}
});

test('选槽实际写端失败后保留未知，新请求不能盲目重发',async()=>{
  const f=await fixture({hotbar:true,failWrite:true});
  try {
    const first=await f.transport.selectHotbar(7,f.context,f.lease);
    assert.equal(first.status,'unknown');assert.equal(first.sentToServer,false);
    assert.equal(first.selectedHotbarSlot,null);
    assert.equal(f.inventory.selection.read().source,'uncertain');assert.equal(f.inventory.snapshot().selected,null);
    const observations=createPlayerObservations({domain:{inspect:()=>({disposed:false,player:null,world:null,inventory:f.inventory.snapshot()})}});
    const inventory=/** @type {any} */(observations.inventory()),equipment=/** @type {any} */(observations.equipment());
    assert.equal(inventory.status,'partial');assert.equal(inventory.inventory.selectedHotbarSlot,null);assert.equal(inventory.inventory.slots.length,46);
    assert.equal(equipment.status,'partial');assert.deepEqual(equipment.equipment.main,{slot:null,status:'unobserved',item:null,reason:'selectionUnknown'});
    assert.equal(equipment.equipment.off.slot,45);assert.equal(equipment.equipment.feet.slot,8);
    assert.equal((await f.transport.selectHotbar(7,f.context,f.lease)).status,'unknown');
    await f.receive('held_item_slot',{slot:6});assert.equal(f.inventory.selection.read().source,'server');
    assert.equal(/** @type {any} */(observations.inventory()).inventory.selectedHotbarSlot,6);
    assert.equal(/** @type {any} */(observations.equipment()).equipment.main.slot,42);
  }finally{await f.close();}
});

test('真实空光标与完整物品来源均编码为固定window_click，并返回同一效果引用', async () => {
  for (const carried of [false, true]) {
    const value = await fixture({ carried });
    try {
      const proof = requireInventorySlotSource(value.command.cursor); assert.equal(proof.source.slot, -1);
      const result = await value.transport.sendClick(value.command, value.context, value.lease, { beforeSend: () => true });
      assert.equal(result.status, 'sent'); assert.equal(value.registered.length, 1); assert.equal(result.effectRef, value.registered[0].effectRef);
      assert.equal(value.writes.length, 1);
      const decoded = value.outgoing.decode(value.writes[0]);
      assert.equal(decoded.data.name, 'window_click'); assert.equal(decoded.data.params.mode, 0); assert.deepEqual(decoded.data.params.changedSlots, []);
      assert.equal(decoded.data.params.cursorItem.itemCount, carried ? 3 : 0);
      assert.equal(decoded.data.params.mouseButton, 0); assert.equal(decoded.data.params.stateId, 3); assert.equal(decoded.data.params.slot, 9);
      const intent = value.lastIntent(); assert.ok(intent);
      assert.throws(() => value.transport.encodeEffect(intent, value.context));
      assert.throws(() => value.transport.encodeEffect({ ...intent }, value.context));
    } finally { await value.close(); }
  }
});

/** @param {Awaited<ReturnType<typeof fixture>>} value */
function recoveryService(value) {
  const service=createInventoryTransactions({snapshot:()=>{const windows=value.inventory.windowPort.snapshot();assert.ok(windows);return inventoryTransactionSnapshot(value.inventory.snapshot(),windows);},
    validate:(context,lease)=>value.arbiter.controlPort.validateLease(lease,context,['window','hand']),sendClick:value.transport.sendClick,
    recovery:{prepare:value.transport.prepareReturn,prepareSwap:value.transport.prepareSwapReturn,validate:value.transport.validateReturn,send:value.transport.sendReturn,release:value.transport.releaseReturn}});
  value.observe(service.observe);return service;
}

/** @param {import('../src/contracts/inventory-transaction.js').InventoryRecoveryPreparation|import('../src/contracts/inventory-transaction.js').InventorySwapRecoveryPreparation} value */
function preparedClaim(value) {if(value.status!=='prepared')throw new Error(value.result.reason??'未准备恢复');return value.claim;}

/** @param {number} itemCount @param {number|undefined} itemId */
function wireStack(itemCount,itemId){return itemCount?{itemCount,itemId,addedComponentCount:0,removedComponentCount:0,components:[],removeComponents:[]}:{itemCount:0};}

test('真实盔甲槽只允许具名装备权限，一叠头饰只装一件并把光标余量放回来源',async()=>{
  const value=await fixture({gear:true}),service=recoveryService(value);
  const id=minecraftBuiltInRegistryCatalog.entriesByRegistry('minecraft:item')?.indexOf('minecraft:carved_pumpkin');
  const access={slot:5,armor:true,current:()=>true,mayPlace:/** @param {import('../src/contracts/inventory-transaction.js').InventoryStack} item */item=>canWear('head',item),mayTake:()=>true};
  try{
    await value.receive('set_slot',{windowId:0,stateId:4,slot:9,item:wireStack(3,id)});
    assert.equal(service.prepareRecovery({from:9,to:5,count:1},value.context,value.lease).status,'notSent');
    assert.equal(service.prepareSwapRecovery({from:9,to:5},value.context,value.lease).status,'notSent');
    const claim=preparedClaim(service.prepareRecovery({from:9,to:5,count:1},value.context,value.lease,access));
    const moving=service.moveStack({from:9,to:5,count:1},value.context,value.lease);
    for(const [index,position,after,cursor] of [[0,9,0,3],[1,5,1,2],[2,9,2,0]]){
      await flush();assert.equal(value.writes.length,index+1);assert.equal(value.outgoing.decode(value.writes[index]).data.params.slot,position);
      await value.receive('set_slot',{windowId:0,stateId:5+index,slot:position,item:wireStack(after,id)});
      await value.receive('set_slot',{windowId:-1,stateId:0,slot:-1,item:wireStack(cursor,id)});
    }
    const result=await moving;assert.equal(result.status,'completed');assert.equal(result.moved,1);
    assert.equal(service.finishRecovery(claim,value.context).status,'settled');assert.equal(value.inventory.snapshot().cursor?.kind,'empty');
  }finally{service.dispose();await value.close();}
});

test('副手跨两槽卸装按入包累计，第二段拾取或存入待确认时取消只结算真实变化',async()=>{
  const id=minecraftBuiltInRegistryCatalog.entriesByRegistry('minecraft:item')?.indexOf('minecraft:torch');
  for(const [first,interrupt] of /** @type {const} */([[32,null],[31,null],[32,'pickup'],[32,'place']])){
    const value=await fixture({gear:true}),service=recoveryService(value);
    const access={slot:45,armor:false,current:()=>true,mayPlace:()=>true,mayTake:()=>true};
    const full=Array.from({length:46},(_,i)=>i===45?wireStack(64,id):i===9?wireStack(first,id):i===10?wireStack(64-first,id):
      i>=9&&i<=44?wireStack(64,stoneId):wireStack(0,id));
    let sent=0;
    /** @param {number} slot @param {number} button @param {number} left @param {number} cursor */
    async function confirm(slot,button,left,cursor){
      await flush();assert.equal(value.writes.length,sent+1);
      const {name,params}=value.outgoing.decode(value.writes[sent++]).data;
      assert.deepEqual([name,params.mode,params.slot,params.mouseButton],['window_click',0,slot,button]);
      await value.receive('set_slot',{windowId:0,stateId:4+sent,slot,item:wireStack(left,id)});
      await value.receive('set_slot',{windowId:-1,stateId:0,slot:-1,item:wireStack(cursor,id)});
    }
    /** @param {import('../src/inventory/equipment.js').EquipmentStep} step */
    function transfer(step){
      const state=value.inventory.snapshot();
      assert.ok(sameInventoryStackState(inventoryStackState(state.slots[step.from]),step.source));
      assert.ok(sameInventoryStackState(inventoryStackState(state.slots[step.to]),step.target));
      const input={from:step.from,to:step.to,count:step.count};
      return {claim:preparedClaim(service.prepareRecovery(input,value.context,value.lease,access)),
        moving:service.moveStack(input,value.context,value.lease)};
    }
    try{
      await value.receive('window_items',{windowId:0,stateId:4,items:full,carriedItem:wireStack(0,id)});
      const window=value.inventory.windowPort.snapshot();assert.ok(window);
      const snapshot=inventoryTransactionSnapshot(value.inventory.snapshot(),window);
      const plan=planEquipment('unequip',{equipmentSlot:'off'},snapshot,0,()=>null);
      assert.equal(plan.reason,null);assert.equal(plan.steps.length,2);
      const [firstStep,secondStep]=plan.steps;
      const start=transfer(firstStep);
      if(first===32){
        await confirm(45,1,32,32);await confirm(9,0,64,0);
      }else{
        await confirm(45,0,0,64);await confirm(9,0,64,first);await confirm(45,0,first,0);
      }
      const firstMove=await start.moving;assert.equal(firstMove.status,'completed');
      const firstReceipt=service.finishRecovery(start.claim,value.context);assert.equal(firstReceipt.status,'settled');
      if(firstReceipt.status!=='settled')throw new Error('第一格缺少收尾回执。');
      const second=transfer(secondStep);
      if(interrupt!=='pickup')await confirm(45,0,0,first);
      if(!interrupt)await confirm(10,0,64,0);
      await flush();
      const cleanup=interrupt?value.contexts.beginCleanup(value.context.operationRef):null;
      const lastMove=await second.moving;
      const executed=[{step:firstStep,result:firstMove},{step:secondStep,result:lastMove}];
      const progress=new Map([[firstMove,firstReceipt.progress??null]]);
      const result=equipmentActionResult(plan,executed,false,move=>move===firstMove?progress.get(firstMove)??null:progress.get(lastMove)??null);
      if(cleanup){
        assert.equal(lastMove.status,'unknown');assert.equal(result.outcome,'unknown');
        assert.equal(/** @type {{movedCount:number}} */(result.data).movedCount,64-first);
        const recovery=service.recover(second.claim,cleanup);
        if(interrupt==='pickup'){await confirm(45,0,0,first);await confirm(45,0,first,0);}
        else await confirm(10,0,64,0);
        const receipt=await recovery;assert.equal(receipt.status,'settled');progress.set(lastMove,receipt.progress??null);
      }else{
        assert.equal(lastMove.status,'completed');
        const receipt=service.finishRecovery(second.claim,value.context);assert.equal(receipt.status,'settled');
        if(receipt.status==='settled')progress.set(lastMove,receipt.progress??null);
      }
      const final=settleActionResult(result,{status:'settled',releasedResources:[],confirmedChanges:[],unknownEffects:[],issues:[]});
      const counts=value.inventory.snapshot().slots.map(entry=>inventoryStackState(entry).count);
      assert.equal(final.outcome,interrupt==='pickup'?'partial':'achieved');
      const data=/** @type {{movedCount:number,changed:boolean,toSlot:number|null}} */(final.data);
      assert.deepEqual([data.movedCount,data.changed,data.toSlot],[interrupt==='pickup'?64-first:64,true,null]);
      assert.deepEqual([counts[9],counts[10],counts[45]],interrupt==='pickup'?[64,64-first,first]:[64,64,0]);
      assert.equal(value.inventory.snapshot().cursor?.kind,'empty');
      assert.equal(counts[9]+counts[10]+counts[45],128);assert.equal(value.writes.length,sent);
    }finally{service.dispose();await value.close();}
  }
});

test('从盔甲槽取出后取消，清理只归还原帽与原槽，迟到入包确认后才完成',async()=>{
  const value=await fixture({gear:true}),service=recoveryService(value);
  const id=minecraftBuiltInRegistryCatalog.entriesByRegistry('minecraft:item')?.indexOf('minecraft:iron_helmet');
  const access={slot:5,armor:true,current:()=>true,mayPlace:/** @param {import('../src/contracts/inventory-transaction.js').InventoryStack} item */item=>canWear('head',item),mayTake:()=>true};
  try{
    await value.receive('set_slot',{windowId:0,stateId:4,slot:5,item:wireStack(1,id)});
    const claim=preparedClaim(service.prepareRecovery({from:5,to:9,count:1},value.context,value.lease,access));
    const moving=service.moveStack({from:5,to:9,count:1},value.context,value.lease);await flush();
    const cleanup=value.contexts.beginCleanup(value.context.operationRef);assert.equal((await moving).status,'unknown');
    const recovered=service.recover(claim,cleanup);
    await value.receive('set_slot',{windowId:0,stateId:5,slot:5,item:wireStack(0,id)});
    await value.receive('set_slot',{windowId:-1,stateId:0,slot:-1,item:wireStack(1,id)});await flush();
    assert.deepEqual(value.writes.map(bytes=>value.outgoing.decode(bytes).data.params.slot),[5,5]);
    await value.receive('set_slot',{windowId:0,stateId:6,slot:5,item:wireStack(1,id)});
    await value.receive('set_slot',{windowId:-1,stateId:0,slot:-1,item:wireStack(0,id)});
    const result=await recovered;assert.equal(result.status,'settled');assert.equal(result.restored,true);
    assert.deepEqual(result.progress,{kind:'transfer',requested:1,moved:0,remaining:1});assert.equal(value.inventory.snapshot().cursor?.kind,'empty');
  }finally{service.dispose();await value.close();}
});

test('异物品交换在首击未决时取消，只把原物品归还来源',async()=>{
  const value=await fixture({sourceCount:8}),service=recoveryService(value);
  try {
    await value.receive('set_slot',{windowId:0,stateId:4,slot:10,item:wireStack(3,dirtId)});
    const claim=preparedClaim(service.prepareSwapRecovery({from:9,to:10},value.context,value.lease));
    const swapping=service.swapStacks({from:9,to:10},value.context,value.lease);await flush();assert.equal(value.writes.length,1);
    const cleanup=value.contexts.beginCleanup(value.context.operationRef);
    assert.equal((await swapping).status,'unknown');
    const recovering=service.recover(claim,cleanup);
    await value.receive('set_slot',{windowId:0,stateId:5,slot:9,item:wireStack(0,stoneId)});
    await value.receive('set_slot',{windowId:-1,stateId:0,slot:-1,item:wireStack(8,stoneId)});
    await flush();assert.equal(value.writes.length,2);
    assert.equal(value.outgoing.decode(value.writes[1]).data.params.slot,9);
    await value.receive('set_slot',{windowId:0,stateId:6,slot:9,item:wireStack(8,stoneId)});
    await value.receive('set_slot',{windowId:-1,stateId:0,slot:-1,item:wireStack(0,stoneId)});
    const result=await recovering;
    assert.equal(result.status,'settled');assert.equal(result.restored,true);
    assert.deepEqual(result.progress,{kind:'swap',fromCount:8,toCount:3,swapped:false});
    assert.equal(value.inventory.snapshot().cursor?.kind,'empty');assert.equal(value.arbiter.inspect().isolated,false);
  } finally {service.dispose();await value.close();}
});

test('异物品交换在第二击未决时取消，清理只完成已批准的原槽归还',async()=>{
  const value=await fixture({sourceCount:8}),service=recoveryService(value);
  try {
    await value.receive('set_slot',{windowId:0,stateId:4,slot:10,item:wireStack(3,dirtId)});
    const claim=preparedClaim(service.prepareSwapRecovery({from:9,to:10},value.context,value.lease));
    const swapping=service.swapStacks({from:9,to:10},value.context,value.lease);await flush();
    await value.receive('set_slot',{windowId:0,stateId:5,slot:9,item:wireStack(0,stoneId)});
    await value.receive('set_slot',{windowId:-1,stateId:0,slot:-1,item:wireStack(8,stoneId)});
    await flush();assert.equal(value.writes.length,2);
    const cleanup=value.contexts.beginCleanup(value.context.operationRef);
    assert.equal((await swapping).status,'unknown');
    const recovering=service.recover(claim,cleanup);
    await value.receive('set_slot',{windowId:0,stateId:6,slot:10,item:wireStack(8,stoneId)});
    await value.receive('set_slot',{windowId:-1,stateId:0,slot:-1,item:wireStack(3,dirtId)});
    await flush();assert.equal(value.writes.length,3);
    const packet=value.outgoing.decode(value.writes[2]);
    assert.equal(packet.data.params.slot,9);assert.equal(packet.data.params.mouseButton,0);assert.equal(packet.data.params.cursorItem.itemId,dirtId);
    await value.receive('set_slot',{windowId:0,stateId:7,slot:9,item:wireStack(3,dirtId)});
    await value.receive('set_slot',{windowId:-1,stateId:0,slot:-1,item:wireStack(0,dirtId)});
    const result=await recovering;
    assert.equal(result.status,'settled');assert.equal(result.restored,true);assert.equal(result.clicks.length,3);
    assert.deepEqual(result.progress,{kind:'swap',fromCount:8,toCount:3,swapped:true});
    assert.equal(value.writes.length,3);assert.equal(value.inventory.snapshot().cursor?.kind,'empty');
    assert.equal(value.arbiter.inspect().isolated,false);assert.equal(await service.recover(claim,cleanup),result);
  } finally {service.dispose();await value.close();}
});

test('精确分栈取消后保存已确认转移量，余量一次归还原槽',async()=>{
  const value=await fixture({sourceCount:64}),service=recoveryService(value);
  try {
    const claim=preparedClaim(service.prepareRecovery({from:9,to:10,count:15},value.context,value.lease));
    const splitting=service.splitStack({from:9,to:10,count:15},value.context,value.lease);await flush();
    const first=value.outgoing.decode(value.writes[0]).data.params;assert.equal(first.mouseButton,0);
    await value.receive('set_slot',{windowId:0,stateId:4,slot:9,item:wireStack(0,stoneId)});
    await value.receive('set_slot',{windowId:-1,stateId:0,slot:-1,item:wireStack(64,stoneId)});
    await flush();assert.equal(value.writes.length,2);
    const second=value.outgoing.decode(value.writes[1]).data.params;
    const cleanup=value.contexts.beginCleanup(value.context.operationRef);assert.equal((await splitting).status,'unknown');
    const recovering=service.recover(claim,cleanup);
    assert.equal(second.slot,10);assert.equal(second.mouseButton,1);
    await value.receive('set_slot',{windowId:0,stateId:5,slot:10,item:wireStack(1,stoneId)});
    await value.receive('set_slot',{windowId:-1,stateId:0,slot:-1,item:wireStack(63,stoneId)});
    await flush();assert.equal(value.writes.length,3);
    assert.equal(value.outgoing.decode(value.writes[2]).data.params.slot,9);
    await value.receive('set_slot',{windowId:0,stateId:6,slot:9,item:wireStack(63,stoneId)});
    await value.receive('set_slot',{windowId:-1,stateId:0,slot:-1,item:wireStack(0,stoneId)});
    const result=await recovering;
    assert.equal(result.status,'settled');assert.deepEqual(result.progress,{kind:'transfer',requested:15,moved:1,remaining:14});
    assert.equal(value.inventory.snapshot().cursor?.kind,'empty');assert.equal(value.arbiter.inspect().isolated,false);
  } finally {service.dispose();await value.close();}
});

test('零发送恢复不把外部改槽计入转移或交换成果',async()=>{
  for(const swap of [false,true]){
    const value=await fixture({sourceCount:16}),service=recoveryService(value);
    try {
      if(swap)await value.receive('set_slot',{windowId:0,stateId:4,slot:10,item:wireStack(3,dirtId)});
      const claim=preparedClaim(swap?service.prepareSwapRecovery({from:9,to:10},value.context,value.lease):service.prepareRecovery({from:9,to:10},value.context,value.lease));
      await value.receive('set_slot',{windowId:0,stateId:5,slot:9,item:wireStack(swap?3:12,swap?dirtId:stoneId)});
      await value.receive('set_slot',{windowId:0,stateId:6,slot:10,item:wireStack(swap?16:4,stoneId)});
      const cleanup=value.contexts.beginCleanup(value.context.operationRef),result=await service.recover(claim,cleanup);
      assert.equal(result.status,'settled');assert.equal(value.writes.length,0);
      assert.deepEqual(result.progress,swap?{kind:'swap',fromCount:16,toCount:3,swapped:false}:{kind:'transfer',requested:16,moved:0,remaining:16});
    } finally {service.dispose();await value.close();}
  }
});

test('精确转移前置拒绝保留请求数量，整栈请求保留源数量',async()=>{
  for(const reason of ['cursorOccupied','incompatibleTarget','targetFull','sourceEmpty']){
    const value=await fixture({sourceCount:16,carried:reason==='cursorOccupied'}),service=recoveryService(value);
    try {
      if(reason==='incompatibleTarget')await value.receive('set_slot',{windowId:0,stateId:4,slot:10,item:wireStack(3,dirtId)});
      if(reason==='targetFull')await value.receive('set_slot',{windowId:0,stateId:4,slot:10,item:wireStack(64,stoneId)});
      if(reason==='sourceEmpty')await value.receive('set_slot',{windowId:0,stateId:4,slot:9,item:wireStack(0,stoneId)});
      const exact=service.prepareRecovery({from:9,to:10,count:5},value.context,value.lease);
      assert.equal(exact.status,'notSent');if(exact.status!=='notSent')throw Error('应拒绝当前转移。');
      assert.equal(exact.result.reason,reason);assert.equal(exact.result.requested,5);assert.equal(value.writes.length,0);
      const whole=service.prepareRecovery({from:9,to:10},value.context,value.lease);
      assert.equal(whole.status,'notSent');if(whole.status!=='notSent')throw Error('应拒绝当前转移。');
      assert.equal(whole.result.requested,reason==='sourceEmpty'?0:16);
    } finally {service.dispose();await value.close();}
  }
});

test('真实物品来源的超量整栈在签发归还权限前拒绝',async()=>{
  const value=await fixture({sourceCount:16}),service=recoveryService(value);
  try {
    await value.receive('set_slot',{windowId:0,stateId:4,slot:9,item:{itemCount:250,itemId:stoneId,addedComponentCount:1,removedComponentCount:0,
      components:[{type:'max_stack_size',data:200}],removeComponents:[]}});
    const prepared=service.prepareRecovery({from:9,to:10},value.context,value.lease);
    assert.equal(prepared.status,'notSent');if(prepared.status!=='notSent')throw Error('超量来源不应签发恢复。');
    assert.equal(prepared.result.reason,'sourceStackTooLarge');assert.equal(prepared.result.requested,250);assert.equal(value.writes.length,0);
  } finally {service.dispose();await value.close();}
});

test('取消后等待本次真实光标来源，只经清理资格执行一次原槽归还',async()=>{
  const value=await fixture({sourceCount:8}),service=recoveryService(value);
  try {
    const claim=preparedClaim(service.prepareRecovery({from:9,to:10},value.context,value.lease));
    const moving=service.moveStack({from:9,to:10},value.context,value.lease);await flush();assert.equal(value.writes.length,1);
    const cleanup=value.contexts.beginCleanup(value.context.operationRef);
    assert.equal((await moving).status,'unknown');assert.equal(value.contexts.validate(value.context).valid,false);
    const recovered=service.recover(claim,cleanup);assert.equal(service.recover(claim,cleanup),recovered);
    await flush();assert.equal(value.writes.length,1);
    const competitor=value.contexts.beginOperation({botRef:value.context.authorizationScope.botRef,permissions:['window']},1000);
    assert.equal(value.arbiter.controlPort.acquire(['window','hand'],competitor).status,'conflict');
    await value.receive('set_slot',{windowId:0,stateId:4,slot:9,item:{itemCount:0}});
    await value.receive('set_slot',{windowId:-1,stateId:0,slot:-1,item:{itemCount:8,itemId:stoneId,addedComponentCount:0,removedComponentCount:0,components:[],removeComponents:[]}});
    await flush();assert.equal(value.writes.length,2);
    const packet=value.outgoing.decode(value.writes[1]);assert.equal(packet.data.params.slot,9);assert.equal(packet.data.params.mouseButton,0);
    await value.receive('set_slot',{windowId:0,stateId:5,slot:9,item:{itemCount:8,itemId:stoneId,addedComponentCount:0,removedComponentCount:0,components:[],removeComponents:[]}});
    await value.receive('set_slot',{windowId:-1,stateId:0,slot:-1,item:{itemCount:0}});
    const result=await recovered;assert.equal(result.status,'settled');assert.equal(result.restored,true);assert.equal(result.clicks.length,2);
    assert.ok(result.clicks.every(click=>click.status==='confirmed'&&click.effectRef));
    assert.equal(value.inventory.snapshot().cursor?.kind,'empty');assert.equal(value.arbiter.controlPort.acquire(['window','hand'],competitor).status,'granted');
    assert.equal((await value.transport.sendReturn(claim,cleanup,{beforeSend:()=>true})).status,'notSent');
  } finally {service.dispose();await value.close();}
});

test('未执行的取消零发送完成，伪造归还claim不能取得清理权限',async()=>{
  const value=await fixture({sourceCount:8}),service=recoveryService(value);
  try {
    const claim=preparedClaim(service.prepareRecovery({from:9,to:10},value.context,value.lease)),cleanup=value.contexts.beginCleanup(value.context.operationRef);
    assert.equal((await value.transport.sendReturn(Object.freeze({}),cleanup,{beforeSend:()=>true})).status,'notSent');
    const result=await service.recover(claim,cleanup);assert.equal(result.status,'settled');assert.equal(result.restored,false);assert.equal(value.writes.length,0);
    assert.equal(value.arbiter.inspect().isolated,false);
  } finally {service.dispose();await value.close();}
});

test('原只读上下文不能签发库存归还，同一租约只能准备一次归还claim',async()=>{
  const value=await fixture({sourceCount:8});
  try {
    const claim=value.transport.prepareReturn(9,value.context,value.lease);
    assert.throws(()=>value.transport.prepareReturn(9,value.context,value.lease));
    const readOnly=value.contexts.beginOperation({botRef:value.context.authorizationScope.botRef,permissions:['observe']},1000);
    value.transport.releaseReturn(claim,true);
    value.arbiter.controlPort.release(value.lease,value.context);
    const acquired=value.arbiter.controlPort.acquire(['window','hand'],readOnly);
    assert.equal(acquired.status,'granted');if(acquired.status!=='granted')throw new Error('只读测试缺少独立原租约。');
    assert.throws(()=>value.transport.prepareReturn(9,readOnly,acquired.lease));
    assert.equal(value.writes.length,0);
  } finally {await value.close();}
});

test('光标来源未确认至清理期限时停止恢复并隔离，不重发游戏效果',async()=>{
  const value=await fixture({sourceCount:8}),service=recoveryService(value);
  try {
    const claim=preparedClaim(service.prepareRecovery({from:9,to:10},value.context,value.lease));
    const moving=service.moveStack({from:9,to:10},value.context,value.lease);await flush();
    const cleanup=value.contexts.beginCleanup(value.context.operationRef);await moving;
    const recovered=service.recover(claim,cleanup);await flush();value.clock.advanceTo(cleanup.cleanupDeadlineMonoMs);
    assert.equal((await recovered).status,'failed');assert.equal(value.writes.length,1);assert.equal(value.arbiter.inspect().isolated,true);
  } finally {service.dispose();await value.close();}
});

test('真实制作菜单外部原料和产物槽拒绝自行构造的发送资格，原格私签左键只写一次',async()=>{
  const f=await fixture(),service=recoveryService(f);
  try{
    const id=minecraftBuiltInRegistryCatalog.entriesByRegistry('minecraft:menu')?.indexOf('minecraft:crafting');assert.ok(typeof id==='number'&&id>=0);
    await f.receive('open_window',{windowId:3,inventoryType:id,windowTitle:{type:'string',value:'workbench'}});
    const stone={itemCount:1,itemId:stoneId,addedComponentCount:0,removedComponentCount:0,components:[],removeComponents:[]},empty={itemCount:0};
    await f.receive('window_items',{windowId:3,stateId:4,items:Array.from({length:46},(_,i)=>i===1?stone:empty),carriedItem:empty});
    const windows=f.inventory.windowPort.snapshot();assert.ok(windows);
    const before=inventoryTransactionSnapshot(f.inventory.snapshot(),windows);assert.ok(before.cursor);
    for(const slot of [0,1]){
      const forged=await f.transport.sendClick({windowId:3,stateId:4,slot,button:0,cursor:before.cursor},f.context,f.lease,{beforeSend:()=>true});
      assert.equal(forged.status,'notSent');assert.equal(f.writes.length,0);
    }
    const taking=service.takeCraftingInput(1,f.context,f.lease,before,()=>true);await flush();
    assert.equal(f.writes.length,1);const packet=f.outgoing.decode(f.writes[0]).data;
    assert.equal(packet.name,'window_click');assert.equal(packet.params.slot,1);assert.equal(packet.params.mode,0);
    await f.receive('set_slot',{windowId:3,stateId:5,slot:1,item:empty});
    await f.receive('set_slot',{windowId:-1,stateId:6,slot:-1,item:stone});service.observe();
    assert.equal((await taking).status,'confirmed');
  }finally{service.dispose();await f.close();}
});

test('炉成品实包绑定当前窗口和数量，队头进度更新仍可取半，成品或窗口更换则零写',async()=>{
  for(const change of ['progress','output','window']){
    /** @type {(bytes:Buffer)=>Promise<void>} */let onEncode=async()=>{};
    const f=await fixture({encode:async bytes=>{await onEncode(bytes);return bytes;}}),service=recoveryService(f);
    const menu=minecraftBuiltInRegistryCatalog.entriesByRegistry('minecraft:menu')?.indexOf('minecraft:furnace');
    const open={windowId:6,inventoryType:menu,windowTitle:{type:'string',value:'furnace'}};
    const empty=wireStack(0,stoneId),items=Array.from({length:39},(_,i)=>i===2?wireStack(4,stoneId):empty);
    try{
      await f.receive('open_window',open);await f.receive('window_items',{windowId:6,stateId:3,items,carriedItem:empty});
      const w=f.inventory.windowPort.snapshot();assert.ok(w?.window);
      const ref=w.window.windowRef,before=inventoryTransactionSnapshot(f.inventory.snapshot(),w);assert.ok(before.cursor);
      for(const slot of [0,1,2]){
        const forged=await f.transport.sendClick({windowId:6,stateId:3,slot,button:0,cursor:before.cursor},f.context,f.lease,{beforeSend:()=>true});
        assert.equal(forged.status,'notSent');assert.equal(f.writes.length,0);
      }
      onEncode=async bytes=>{
        if(f.outgoing.decode(bytes).data.params.slot!==2)return;
        if(change==='progress')await f.receive('craft_progress_bar',{windowId:6,property:2,value:19});
        else if(change==='output')await f.receive('set_slot',{windowId:6,stateId:4,slot:2,item:wireStack(5,stoneId)});
        else {await f.receive('open_window',open);await f.receive('window_items',{windowId:6,stateId:3,items,carriedItem:empty});}
      };
      const operation=service.furnaceCollect({windowRef:ref,item:'minecraft:stone',count:2},f.context,f.lease,{current:()=>true});
      await new Promise(resolve=>setImmediate(resolve));
      if(change!=='progress'){assert.equal((await operation).status,'notSent');assert.equal(f.writes.length,0);continue;}
      assert.equal(f.writes.length,1);
      const first=f.outgoing.decode(f.writes[0]).data;
      assert.equal(first.name,'window_click');assert.deepEqual([first.params.windowId,first.params.stateId,first.params.slot,first.params.mouseButton],[6,3,2,1]);
      await f.receive('set_slot',{windowId:6,stateId:4,slot:2,item:wireStack(2,stoneId)});
      await f.receive('set_slot',{windowId:-1,stateId:0,slot:-1,item:wireStack(2,stoneId)});
      await new Promise(resolve=>setImmediate(resolve));
      assert.equal(f.writes.length,2);const second=f.outgoing.decode(f.writes[1]).data.params;
      assert.deepEqual([second.slot,second.mouseButton,second.stateId],[3,0,4]);
      await f.receive('set_slot',{windowId:6,stateId:5,slot:3,item:wireStack(2,stoneId)});
      await f.receive('set_slot',{windowId:-1,stateId:0,slot:-1,item:empty});
      const result=await operation;assert.deepEqual([result.status,result.movedCount,result.storedCount],['completed',2,2]);
    }finally{service.dispose();await f.close();}
  }
});

test('真实炉快移只在精确的容量下发 mode 1，进度与空光标不变仍可按炉格和包格回执完成',async()=>{
  for(const change of ['progress','capacity']){
    /** @type {(bytes:Buffer)=>Promise<void>} */let onEncode=async()=>{};
    const f=await fixture({encode:async bytes=>{await onEncode(bytes);return bytes;}}),service=recoveryService(f);
    const menu=minecraftBuiltInRegistryCatalog.entriesByRegistry('minecraft:menu')?.indexOf('minecraft:furnace');
    const open={windowId:6,inventoryType:menu,windowTitle:{type:'string',value:'furnace'}};
    const empty=wireStack(0,stoneId),items=Array.from({length:39},(_,i)=>i<2?empty:i===2?wireStack(8,stoneId):i===3?wireStack(63,stoneId):wireStack(64,dirtId));
    try{
      await f.receive('open_window',open);await f.receive('window_items',{windowId:6,stateId:3,items,carriedItem:empty});
      const w=f.inventory.windowPort.snapshot();assert.ok(w?.window);const ref=w.window.windowRef;
      const base=inventoryTransactionSnapshot(f.inventory.snapshot(),w);assert.ok(base.cursor);
      let traps=0;
      const proxy=new Proxy(f.command,{getOwnPropertyDescriptor(){traps++;throw new Error('代理命令不应执行访问逻辑');}});
      assert.equal((await f.transport.sendClick(proxy,f.context,f.lease,{beforeSend:()=>true})).status,'notSent');
      assert.equal(traps,0);
      for(const [id,slot] of [[6,2],[6,3],[0,2]]){
        assert.equal((await f.transport.sendClick({windowId:id,stateId:3,slot,button:0,cursor:base.cursor,quickMove:true},f.context,f.lease,{beforeSend:()=>true})).status,'notSent');
        assert.equal(f.writes.length,0);
      }
      onEncode=async()=>{
        if(change==='capacity')await f.receive('set_slot',{windowId:6,stateId:4,slot:3,item:wireStack(62,stoneId)});
        else await f.receive('craft_progress_bar',{windowId:6,property:2,value:24});
      };
      const op=service.furnaceCollect({windowRef:ref,item:'minecraft:stone',count:1},f.context,f.lease,{current:()=>true});
      await new Promise(resolve=>setImmediate(resolve));
      if(change==='capacity'){assert.equal((await op).status,'notSent');assert.equal(f.writes.length,0);continue;}
      assert.equal(f.writes.length,1);
      const packet=f.outgoing.decode(f.writes[0]).data;assert.equal(packet.name,'window_click');
      assert.deepEqual([packet.params.mode,packet.params.slot,packet.params.mouseButton,packet.params.stateId],[1,2,0,3]);
      await f.receive('set_slot',{windowId:6,stateId:4,slot:2,item:wireStack(7,stoneId)});
      assert.equal(service.readyToClose(),false);
      await f.receive('set_slot',{windowId:6,stateId:5,slot:3,item:wireStack(64,stoneId)});
      const r=await op;assert.deepEqual([r.status,r.movedCount,r.storedCount],['completed',1,1]);assert.equal(f.writes.length,1);
    }finally{service.dispose();await f.close();}
  }
});

test('工作台点击排队时预览更号或输入改变，旧资格都不能向原状态写包',async()=>{
  for(const updatedSlot of [0,1]){
    let unblock=()=>{};
    const encoding=new Promise(done=>{unblock=()=>done(undefined);});
    const f=await fixture({encode:async bytes=>{await encoding;return bytes;}}),service=recoveryService(f);
    try{
      const menu=minecraftBuiltInRegistryCatalog.entriesByRegistry('minecraft:menu')?.indexOf('minecraft:crafting');
      await f.receive('open_window',{windowId:3,inventoryType:menu,windowTitle:{type:'string',value:'workbench'}});
      const empty=wireStack(0,stoneId),stone=wireStack(2,stoneId);
      await f.receive('window_items',{windowId:3,stateId:4,items:Array.from({length:46},(_,i)=>i===1?stone:empty),carriedItem:empty});
      const windows=f.inventory.windowPort.snapshot();assert.ok(windows);
      const before=inventoryTransactionSnapshot(f.inventory.snapshot(),windows);
      const taking=service.takeCraftingInput(1,f.context,f.lease,before,()=>true);await flush();
      await f.receive('set_slot',{windowId:3,stateId:5,slot:updatedSlot,item:empty});
      unblock();
      const rejected=await taking;assert.equal(rejected.submission,'notSent');assert.equal(f.writes.length,0);
      if(updatedSlot===0){
        const current=f.inventory.windowPort.snapshot();assert.ok(current);
        const retry=service.takeCraftingInput(1,f.context,f.lease,inventoryTransactionSnapshot(f.inventory.snapshot(),current),()=>true);
        await flush();assert.equal(f.writes.length,1);assert.equal(f.outgoing.decode(f.writes[0]).data.params.stateId,5);
        await f.receive('set_slot',{windowId:3,stateId:6,slot:1,item:empty});
        await f.receive('set_slot',{windowId:-1,stateId:0,slot:-1,item:stone});
        assert.equal((await retry).status,'confirmed');
      }
    }finally{unblock();service.dispose();await f.close();}
  }
});

/** @param {import('../src/contracts/inventory-transaction.js').InventoryTransactionSnapshot} before */
function breadBook(before){
  const result=/** @type {import('../src/contracts/player-inventory.js').SyncedItemStack} */(before.slots[10]?.value);
  const wheat=/** @type {import('../src/contracts/player-inventory.js').SyncedItemStack} */(before.slots[11]?.value);
  assert.equal(result.id,'minecraft:bread');assert.equal(wheat.id,'minecraft:wheat');
  const ingredient={alternatives:[{...wheat,count:1}],itemIds:['minecraft:wheat']};
  return {received:true,complete:true,configurationEpoch:1,sessionEpoch:1,revision:1,unresolvedRecipeIds:[],budgetUsage:null,
    recipes:[{id:result.id,type:'minecraft:crafting_shaped',kind:'shaped',width:3,height:1,result,ingredients:[ingredient,ingredient,ingredient]}]};
}

test('预览夹杂其他来源更新、产物点取或写入未决时不补发原操作',async()=>{
  for(const change of ['grid','stock','cursor','window','recipe','twice','output','uncertainPrepare','uncertainOutput']){
    const taking=change==='output'||change==='uncertainOutput',uncertain=change.startsWith('uncertain');
    /** @type {(bytes:Buffer)=>Promise<void>} */let onEncode=async()=>{};
    const f=await fixture({failRegister:uncertain,encode:async bytes=>{await onEncode(bytes);return bytes;}}),service=recoveryService(f);
    try{
      const names=minecraftBuiltInRegistryCatalog.entriesByRegistry('minecraft:item'),wheat=names?.indexOf('minecraft:wheat'),bread=names?.indexOf('minecraft:bread');
      const menu=minecraftBuiltInRegistryCatalog.entriesByRegistry('minecraft:menu')?.indexOf('minecraft:crafting');
      const empty=wireStack(0,wheat),open={windowId:3,inventoryType:menu,windowTitle:{type:'string',value:'workbench'}};
      const items=Array.from({length:46},(_,i)=>i===10||taking&&i===0?wireStack(1,bread):
        i===11?wireStack(3,wheat):taking&&i>=1&&i<=3?wireStack(1,wheat):empty);
      await f.receive('open_window',open);
      await f.receive('window_items',{windowId:3,stateId:4,items,carriedItem:empty});
      const w=f.inventory.windowPort.snapshot();assert.ok(w);
      let book=breadBook(inventoryTransactionSnapshot(f.inventory.snapshot(),w)),stateId=4,attempts=0;
      /** @param {number} slot @param {ReturnType<typeof wireStack>} item */
      const update=(slot,item)=>f.receive('set_slot',{windowId:slot===-1?-1:3,stateId:slot===-1?0:++stateId,slot,item});
      onEncode=async bytes=>{
        const slot=f.outgoing.decode(bytes).data.params.slot;
        if(slot!==(taking?0:uncertain?11:1))return;
        attempts++;
        if(uncertain)return;
        if(change==='window'){
          await f.receive('open_window',open);
          await f.receive('window_items',{windowId:3,stateId:++stateId,items,carriedItem:empty});
        }
        if(change==='grid')await update(9,empty);
        if(change==='stock')await update(11,empty);
        if(change==='cursor')await update(-1,wireStack(3,wheat));
        if(change==='recipe')book={...book,revision:2};
        await update(0,taking?wireStack(1,bread):empty);
      };
      const request=service.craft({item:'minecraft:bread',recipeId:'minecraft:bread',craftBatches:1},f.context,f.lease,
        {current:()=>true,recipes:()=>book,remainder:()=>null});
      await new Promise(resolve=>setImmediate(resolve));
      if(!taking&&!uncertain){
        assert.equal(f.writes.length,1,change);
        await update(11,empty);await update(-1,wireStack(3,wheat));
      }else if(uncertain){
        assert.equal(f.writes.length,1,change);
        await update(0,taking?wireStack(1,bread):empty);f.clock.advanceTo(f.context.deadlineMonoMs);
      }
      await new Promise(resolve=>setImmediate(resolve));
      assert.equal(attempts,change==='twice'?2:1,change);
      assert.equal(f.writes.length,taking&&!uncertain?0:1,change);
      const done=await request;
      assert.equal(done.status,uncertain?'unknown':taking?'notSent':'partial',change);
      assert.equal(done.completedBatches,0,change);
    }finally{service.dispose();await f.close();}
  }
});

test('同编号工作台重开后预览单独更号，六份小麦两批投料和归还余量各按新号写一次',async()=>{
  /** @type {(bytes:Buffer)=>Promise<void>} */let onEncode=async()=>{};
  const f=await fixture({encode:async bytes=>{await onEncode(bytes);return bytes;}}),service=recoveryService(f),windowId=3;
  const itemIds=minecraftBuiltInRegistryCatalog.entriesByRegistry('minecraft:item');
  const wheat=itemIds?.indexOf('minecraft:wheat'),bread=itemIds?.indexOf('minecraft:bread');
  const menu=minecraftBuiltInRegistryCatalog.entriesByRegistry('minecraft:menu')?.indexOf('minecraft:crafting');
  const empty=wireStack(0,wheat),open={windowId,inventoryType:menu,windowTitle:{type:'string',value:'workbench'}};
  const contents=Array.from({length:46},(_,i)=>i===10?wireStack(1,bread):i===11?wireStack(6,wheat):empty);
  const read=()=>{const w=f.inventory.windowPort.snapshot();assert.ok(w);return inventoryTransactionSnapshot(f.inventory.snapshot(),w);};
  let stateId=1;
  /** @param {number} slot @param {number} count @param {number|undefined} item */
  const update=(slot,count,item)=>f.receive('set_slot',{windowId:slot===-1?-1:windowId,
    stateId:slot===-1?0:++stateId,slot,item:wireStack(count,item)});
  try{
    await f.receive('open_window',open);await f.receive('window_items',{windowId,stateId,items:contents,carriedItem:empty});
    const first=read(),ref=f.inventory.windowPort.snapshot()?.window?.windowRef;assert.ok(ref);
    assert.equal((await f.transport.sendWindowClose(ref,f.context,f.lease)).closed,true);
    await f.receive('open_window',open);await f.receive('window_items',{windowId,stateId,items:contents,carriedItem:empty});
    const second=read();assert.notEqual(first.generation,second.generation);
    const stale=await service.takeCraftingInput(1,f.context,f.lease,first,()=>true);
    assert.equal(stale.reason,'windowChanged');assert.equal(f.writes.length,1);
    const book=breadBook(second),recipe=book.recipes[0];
    const revisions=new Map();
    onEncode=async bytes=>{
      const p=f.outgoing.decode(bytes).data.params;
      if(revisions.has(p.slot)||!(p.slot===2&&p.cursorItem.itemCount===5||p.slot===11&&p.cursorItem.itemCount===3))return;
      await update(0,p.slot===11?1:0,bread);
      revisions.set(p.slot,[p.stateId,stateId]);
    };
    const crafting=service.craft({item:recipe.id,recipeId:recipe.id,craftBatches:2},f.context,f.lease,
      {current:()=>true,recipes:()=>book,remainder:()=>null});
    let index=1;
    /** @param {number} position @param {number} button @param {number} carriedBefore */
    async function expectClick(position,button,carriedBefore){
      await new Promise(resolve=>setImmediate(resolve));
      assert.equal(f.writes.length,index+1);
      const packet=f.outgoing.decode(f.writes[index++]).data;assert.equal(packet.name,'window_click');
      const params=packet.params;
      assert.deepEqual([params.windowId,params.stateId,params.slot,params.mouseButton,params.mode,params.cursorItem.itemCount],
        [windowId,stateId,position,button,0,carriedBefore]);
      if(carriedBefore)assert.equal(params.cursorItem.itemId,position===10?bread:wheat);
    }
    for(const stock of [6,3]){
      await expectClick(11,0,0);await update(11,0,wheat);await update(-1,stock,wheat);
      for(const cell of [1,2,3]){
        const carried=stock-cell+1;
        await expectClick(cell,carried===1?0:1,carried);
        await update(0,cell===3?1:0,bread);await update(cell,1,wheat);await update(-1,carried-1,wheat);
      }
      if(stock===6){
        await expectClick(11,0,3);await update(11,3,wheat);await update(-1,0,wheat);
      }
      await expectClick(0,0,0);await update(0,0,bread);
      for(const cell of [1,2,3])await update(cell,0,wheat);
      await update(-1,1,bread);
      await expectClick(10,0,1);await update(10,stock===6?2:3,bread);await update(-1,0,bread);
    }
    const done=await crafting;
    assert.deepEqual([done.status,done.completedBatches,done.storedCount],['completed',2,2]);
    assert.deepEqual(done.consumed,[{item:'minecraft:wheat',count:6}]);
    assert.deepEqual([...revisions.keys()],[2,11]);
    assert.ok([...revisions.values()].every(([stale,fresh])=>fresh===stale+1));
    assert.equal(done.clicks.filter(c=>c.status==='notSent'&&c.submission==='notSent').length,2);
    assert.equal(inventoryStackState(read().slots[10]).count,3);
    assert.equal(f.writes.length,14);
  }finally{service.dispose();await f.close();}
});

test('零发送时窗口改变仍能直接释放准备的归还claim',async()=>{
  const value=await fixture({sourceCount:8}),service=recoveryService(value);
  try {
    const claim=preparedClaim(service.prepareRecovery({from:9,to:10},value.context,value.lease)),cleanup=value.contexts.beginCleanup(value.context.operationRef);
    await value.receive('open_window',{windowId:1,inventoryType:0,windowTitle:{type:'string',value:'new'}});
    const result=await service.recover(claim,cleanup);assert.equal(result.status,'settled');assert.equal(value.writes.length,0);assert.equal(value.arbiter.inspect().isolated,false);
  } finally {service.dispose();await value.close();}
});

test('实际发送后窗口改变仍拒绝原归还claim并隔离',async()=>{
  const value=await fixture({sourceCount:8}),service=recoveryService(value);
  try {
    const claim=preparedClaim(service.prepareRecovery({from:9,to:10},value.context,value.lease));
    const moving=service.moveStack({from:9,to:10},value.context,value.lease);await flush();assert.equal(value.writes.length,1);
    const cleanup=value.contexts.beginCleanup(value.context.operationRef);await moving;
    await value.receive('open_window',{windowId:1,inventoryType:0,windowTitle:{type:'string',value:'new'}});
    assert.equal((await service.recover(claim,cleanup)).status,'failed');assert.equal(value.writes.length,1);assert.equal(value.arbiter.inspect().isolated,true);
  } finally {service.dispose();await value.close();}
});

test('准备前置失败保留具体未发送原因，不签发恢复资源',async()=>{
  for(const [input,carried,reason] of [[{from:0,to:10},false,'invalidTransferSlots'],[{from:9,to:10},true,'cursorOccupied'],[{from:10,to:9},false,'sourceEmpty']]){
    const value=await fixture({sourceCount:8,carried:/** @type {boolean} */(carried)}),service=recoveryService(value);
    try {
      const prepared=service.prepareRecovery(input,value.context,value.lease);
      assert.equal(prepared.status,'notSent');if(prepared.status!=='notSent')throw new Error('不应准备恢复。');
      assert.equal(prepared.result.reason,reason);assert.equal(value.writes.length,0);
      assert.equal(value.arbiter.controlPort.release(value.lease,value.context).status,'released');
    } finally {service.dispose();await value.close();}
  }
});

test('同一父context可顺序转移两次，已收敛claim在根清理中幂等成功',async()=>{
  const value=await fixture({sourceCount:8}),service=recoveryService(value);
  /** @param {number} from @param {number} to */
  async function move(from,to){
    const claim=preparedClaim(service.prepareRecovery({from,to},value.context,value.lease));
    const moving=service.moveStack({from,to},value.context,value.lease);await flush();
    await value.receive('set_slot',{windowId:0,stateId:4,slot:from,item:{itemCount:0}});
    await value.receive('set_slot',{windowId:-1,stateId:0,slot:-1,item:{itemCount:8,itemId:stoneId,addedComponentCount:0,removedComponentCount:0,components:[],removeComponents:[]}});
    await flush();
    await value.receive('set_slot',{windowId:0,stateId:5,slot:to,item:{itemCount:8,itemId:stoneId,addedComponentCount:0,removedComponentCount:0,components:[],removeComponents:[]}});
    await value.receive('set_slot',{windowId:-1,stateId:0,slot:-1,item:{itemCount:0}});
    assert.equal((await moving).status,'completed');assert.equal(service.finishRecovery(claim,value.context).status,'settled');return claim;
  }
  try {
    const first=await move(9,10),second=await move(10,11);assert.equal(value.writes.length,4);
    const cleanup=value.contexts.beginCleanup(value.context.operationRef);
    assert.equal((await service.recover(first,cleanup)).status,'settled');assert.equal((await service.recover(second,cleanup)).status,'settled');
    assert.equal(value.writes.length,4);assert.equal(value.arbiter.inspect().isolated,false);
  } finally {service.dispose();await value.close();}
});

test('末次已确认且光标为空时，之后目标槽合法变化不重开旧结果判断',async()=>{
  const value=await fixture({sourceCount:8}),service=recoveryService(value);
  try {
    const claim=preparedClaim(service.prepareRecovery({from:9,to:10},value.context,value.lease));
    const moving=service.moveStack({from:9,to:10},value.context,value.lease);await flush();
    await value.receive('set_slot',{windowId:0,stateId:4,slot:9,item:{itemCount:0}});
    await value.receive('set_slot',{windowId:-1,stateId:0,slot:-1,item:{itemCount:8,itemId:stoneId,addedComponentCount:0,removedComponentCount:0,components:[],removeComponents:[]}});
    await flush();
    await value.receive('set_slot',{windowId:0,stateId:5,slot:10,item:{itemCount:8,itemId:stoneId,addedComponentCount:0,removedComponentCount:0,components:[],removeComponents:[]}});
    await value.receive('set_slot',{windowId:-1,stateId:0,slot:-1,item:{itemCount:0}});assert.equal((await moving).status,'completed');
    await value.receive('set_slot',{windowId:0,stateId:6,slot:10,item:{itemCount:4,itemId:stoneId,addedComponentCount:0,removedComponentCount:0,components:[],removeComponents:[]}});
    const cleanup=value.contexts.beginCleanup(value.context.operationRef),result=await service.recover(claim,cleanup);
    assert.equal(result.status,'settled');assert.equal(result.restored,false);assert.equal(value.writes.length,2);assert.equal(value.arbiter.inspect().isolated,false);
    assert.deepEqual(result.progress,{kind:'transfer',requested:8,moved:8,remaining:0});
  } finally {service.dispose();await value.close();}
});

test('伪造、复制、跨Bot、非光标槽及失效来源在实际写入前拒绝', async () => {
  const first = await fixture(), other = await fixture({ name: 'inventory-other' });
  try {
    for (const cursor of [{ ...first.command.cursor }, other.command.cursor, first.inventory.snapshot().slots[9]]) {
      const result = await first.transport.sendClick({ ...first.command, cursor: /** @type {import('../src/contracts/player-inventory.js').InventorySlot} */ (cursor) }, first.context, first.lease, { beforeSend: () => true });
      assert.equal(result.status, 'notSent');
    }
    assert.throws(() => requireInventorySlotSource(new Proxy({}, {})));
    assert.equal(first.writes.length, 0); assert.equal(first.registered.length, 0);
    first.invalidate();
    assert.equal((await first.transport.sendClick(first.command, first.context, first.lease, { beforeSend: () => true })).status, 'notSent');
  } finally { await first.close(); await other.close(); }
});

test('FIFO最终栅栏拒绝过时点击，不登记未发送效果', async () => {
  /** @type {(value:Buffer)=>void} */ let resume = () => {};
  /** @type {Buffer|null} */ let captured = null;
  const value = await fixture({ encode: bytes => { captured = bytes; return new Promise(resolve => { resume = resolve; }); } });
  let current = true;
  try {
    const pending = value.transport.sendClick(value.command, value.context, value.lease, { beforeSend: () => current });
    await flush(); current = false; assert.ok(captured); resume(captured);
    const result = await pending;
    assert.equal(result.status, 'notSent'); assert.equal(result.reason, 'clickFenceRejected');
    assert.equal(value.writes.length, 0); assert.equal(value.registered.length, 0);
  } finally { await value.close(); }
});

test('最终writeNow资格拒绝为未发送，Socket零写入且不登记未知效果', async () => {
  const value = await fixture({ rejectAtWrite: true });
  try {
    const result = await value.transport.sendClick(value.command, value.context, value.lease, { beforeSend: () => true });
    assert.equal(result.status, 'notSent'); assert.equal(result.effectRef, null);
    assert.equal(value.writes.length, 0); assert.equal(value.registered.length, 0);
  } finally { await value.close(); }
});

test('实际写入失败和效果登记失败保留未知效果及可确认引用', async () => {
  for (const option of [{ failWrite: true }, { failRegister: true }]) {
    const value = await fixture(option);
    try {
      const result = await value.transport.sendClick(value.command, value.context, value.lease, { beforeSend: () => true });
      assert.equal(result.status, 'unknown'); assert.equal(value.registered.length, 1); assert.equal(value.registered[0].kind, 'uncertain');
      assert.equal(result.effectRef, value.registered[0].effectRef);
      if (option.failRegister) assert.equal(result.reason, 'effectRegistrationFailed');
    } finally { await value.close(); }
  }
});

test('最终栅栏触发撤权后仍拒绝写入，错误权限不能借固定点击发送', async () => {
  const value = await fixture();
  try {
    const result = await value.transport.sendClick(value.command, value.context, value.lease, { beforeSend: () => {
      value.arbiter.controlPort.release(value.lease, value.context); return true;
    } });
    assert.equal(result.status, 'notSent'); assert.equal(value.writes.length, 0);
    const next = await value.transport.sendClick(value.command, { ...value.context }, value.lease, { beforeSend: () => true });
    assert.equal(next.status, 'notSent'); assert.equal(value.registered.length, 0);
  } finally { await value.close(); }
});

test('异步最终栅栏不能作为同步发送资格，也不登记未知效果', async () => {
  const value = await fixture();
  try {
    const fence = /** @type {import('../src/contracts/inventory-transaction.js').InventoryClickFence} */ (/** @type {unknown} */ ({ beforeSend: async () => true }));
    const result = await value.transport.sendClick(value.command, value.context, value.lease, fence);
    assert.equal(result.status, 'notSent'); assert.equal(result.reason, 'clickFenceRejected');
    assert.equal(value.writes.length, 0); assert.equal(value.registered.length, 0);
  } finally { await value.close(); }
});

test('真实库存来源经事务、FIFO和受控编码发送，再由两个实际入包完成效果确认', async () => {
  const value = await fixture({ sourceCount: 8 });
  const service = createInventoryTransactions({
    snapshot: () => { const windows = value.inventory.windowPort.snapshot(); assert.ok(windows); return inventoryTransactionSnapshot(value.inventory.snapshot(), windows); },
    validate: (context, lease) => value.arbiter.controlPort.validateLease(lease, context, ['hand', 'window']),
    sendClick: value.transport.sendClick,
  });
  value.observe(service.observe);
  try {
    const pending = service.click({ slot: 9, button: 0 }, value.context, value.lease);
    await flush(); assert.equal(value.writes.length, 1); assert.equal(value.registered.length, 1);
    let completed = false; void pending.then(() => { completed = true; });
    await value.receive('set_slot', { windowId: 0, stateId: 4, slot: 9, item: { itemCount: 0 } });
    await flush(); assert.equal(completed, false);
    await value.receive('set_slot', { windowId: -1, stateId: 0, slot: -1,
      item: { itemCount: 8, itemId: stoneId, addedComponentCount: 0, removedComponentCount: 0, components: [], removeComponents: [] } });
    const result = await pending;
    assert.equal(result.status, 'confirmed'); assert.equal(result.matchesPrediction, true); assert.equal(result.effectRef, value.registered[0].effectRef);
    assert.equal(value.inventory.snapshot().cursor?.kind, 'resolved'); assert.equal(value.writes.length, 1);
  } finally { service.dispose(); await value.close(); }
});
