import test from 'node:test';
import { configureCrafter } from '../src/inventory/crafter.js';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createInventoryActionTransport } from '../src/bootstrap/inventoryActionTransport.js';
import { createArrangementControl } from '../src/bootstrap/arrangementControl.js';
import { createCraftingControl } from '../src/bootstrap/craftingControl.js';
import { createFurnaceControl } from '../src/bootstrap/furnaceControl.js';
import { createPacketBoundary } from '../src/adapters/minecraft/packetBoundary.js';
import { minecraftProtocolData } from '../src/adapters/minecraft/protocolData.js';
import { createNetworkItemSources, requireInventorySlotSource } from '../src/adapters/minecraft/networkItemSources.js';
import { createMinecraftInventory } from '../src/adapters/minecraft/minecraftInventory.js';
import { canWear, planEquipment, equipmentTransactionSlot } from '../src/inventory/equipment.js';
import { chooseFood, prepareFood } from '../src/inventory/eating.js';
import { inventoryStackState, sameInventoryStackState } from '../src/inventory/inventoryItem.js';
import { equipmentActionResult } from '../src/application/inventoryActions.js';
import { settleActionResult } from '../src/contracts/action-result.js';
import { createPlayerObservations } from '../src/adapters/minecraft/playerObservation.js';
import { createPlayerInventory } from '../src/inventory/playerInventory.js';
import { createWindowInventory } from '../src/inventory/windowInventory.js';
import { createInventoryTransactions } from '../src/inventory/inventoryTransactions.js';
import { createDropControl } from '../src/bootstrap/dropControl.js';
import { createDropStatistics } from '../src/adapters/minecraft/dropStatistics.js';
import { captureDrop } from '../src/inventory/drop.js';
import { inventoryTransactionSnapshot } from '../src/inventory/inventoryTransactionSnapshot.js';
import { windowPacketInput } from '../src/adapters/minecraft/windowPacketInput.js';
import { builtinItemDefaults, readBuiltinItemPrototype } from '../src/rules/itemRules.js';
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
/** @param {{name?:string,loseDropReceipt?:number,hotbar?:boolean,gear?:boolean,correctAtWrite?:number,carried?:boolean,sourceCount?:number,encode?:(bytes:Buffer)=>Promise<Buffer>|Buffer,failWrite?:boolean,failRegister?:boolean,rejectAtWrite?:boolean}} [options] */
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
  const tracker=createDropStatistics({isCurrent:()=>active,receiveSequence:()=>sequence});
  /** @type {ReturnType<typeof createDropControl>|null} */let drop=null;
  const protocol = createProtocolLifecycle({ signal: lifetime.signal, clock, isCurrent: () => active, endpoint: { host: '127.0.0.1', port: 25565 }, username: 'Items',
    clientSettings: { locale: 'zh_cn', viewDistance: 8, chatFlags: 0, chatColors: true, skinParts: 127, mainHand: 1, enableTextFiltering: false, enableServerListing: true },
    sendPacket: (_packet, guard) => { assert.equal(guard(), true); }, setCompressionThreshold: () => true, getChunkRate: () => 1, onConfiguration:event=>tracker.beginConfiguration(event.configurationEpoch), onError() {},
    onPacket(packet, stamp) {
      sequence++;
      if(packet.data.name==='statistics'){assert.ok(tracker.receive(packet,stamp));return;}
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
  /** @type {{effectRef:object,uncertain:boolean}[]} */ const choices=[];
  /** @type {ReturnType<typeof createInventoryActionTransport>['createGameGuard'] extends (...args:any[])=>infer T?T:never} */ let guard;
  /** @type {{intent:Intent,writeNow:()=>unknown}|null} */ let binding = null;
  /** @type {Intent|null} */ let lastIntent = null;
  const gamePort = { get issuerPort() { return guard.issuerPort; }, get transactionPort() { return guard.transactionPort; },
    async send(/** @type {Intent} */ intent, /** @type {Context} */ current, /** @type {object} */ lease) {
      lastIntent = intent;
      const bytes = outgoing.encode(transport.encodeEffect(intent, current));
      const receipt=await sender.enqueue(bytes, { signal: current.signal, deadlineMonoMs: current.deadlineMonoMs, commit: writeNow => {
        binding = { intent, writeNow };
        try { const result = guard.sendPort.commit(intent, current, lease); if (result.status !== 'accepted') throw new Error(result.reason); return result; }
        finally { binding = null; }
      } });
      if(options.loseDropReceipt&&writes.length===2*options.loseDropReceipt)throw new Error('写出后丢失提交收据。');
      return receipt;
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
    // 正式连接每次读取都提供新的只读端口视图，签发端仍属于同一连接。
    getGamePort: () => Object.freeze({...gamePort}), getWindowAccess:()=>windowAccess, getHotbarSelection: () => {if(binding)onQueuedSelectionRead();return active?inventory.selection:null;},
    drop:{owns:i=>drop?.owns(i)??false,valid:(i,c)=>drop?.valid(i,c)??false,
      write:(i,w)=>{assert.ok(drop);return drop.write(i,w);},encode:(i,c)=>{assert.ok(drop);return drop.encode(i,c);}},
    registerChoice:(_intent,_context,uncertain)=>{const effectRef=Object.freeze({});choices.push({effectRef,uncertain});return effectRef;},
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
  return { transport, command, context, lease: acquired.lease, writes, registered, choices, sender, contexts, arbiter, clock, outgoing, inventory, receive,
    observe: (/** @type {()=>void} */ listener) => { onInventory = listener; },
    lastIntent: () => lastIntent, gamePort, tracker, sequence:()=>sequence,
    installDrop:/** @param {ReturnType<typeof createDropControl>} value */value=>{drop=value;},
    onQueuedSelectionRead:(/** @type {()=>void} */ callback)=>{onQueuedSelectionRead=callback;},
    invalidate() { active = false; },
    async close() { tracker.dispose();sender.stop(); await sender.settle(clock.nowMonoMs() + 100); lifetime.abort(); protocol.close(); inventory.dispose(); sources.dispose(); incoming.dispose(); outgoing.dispose(); contexts.dispose(); arbiter.dispose(); } };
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

/** @param {Awaited<ReturnType<typeof fixture>>} value
 * @param {import('../src/contracts/inventory-transaction.js').InventoryTransactionPorts['validateLayout']} [validateLayout] */
function recoveryService(value,validateLayout) {
  const service=createInventoryTransactions({snapshot:()=>{const windows=value.inventory.windowPort.snapshot();assert.ok(windows);return inventoryTransactionSnapshot(value.inventory.snapshot(),windows);},
    validateLayout,
    validate:(context,lease)=>value.arbiter.controlPort.validateLease(lease,context,['window','hand']),sendClick:value.transport.sendClick,
    recovery:{prepare:value.transport.prepareReturn,prepareSwap:value.transport.prepareSwapReturn,
      prepareWorkstation:value.transport.prepareWorkstationReturn,validate:value.transport.validateReturn,send:value.transport.sendReturn,release:value.transport.releaseReturn}});
  value.observe(service.observe);return service;
}

test('丢弃写出后丢失提交收据，即使两项服务器事实吻合也不确认该件或再发',async t=>{
  for(const loseAt of [0,1,2]){
    const f=await fixture({sourceCount:3,loseDropReceipt:loseAt});t.after(f.close);
    const service=recoveryService(f);
    const domain=/** @type {import('../src/bootstrap/blockInteractionTransport.js').Domain} */(/** @type {unknown} */({
      reserveDropStatistics:f.tracker.reserve,worldPort:{receiveSequence:f.sequence}
    }));
    const snapshot=()=>{
      const window=f.inventory.windowPort.snapshot();assert.ok(window);
      return inventoryTransactionSnapshot(f.inventory.snapshot(),window);
    };
    let confirmed=0;
    const control=createDropControl({getDomain:()=>domain,
      getGame:()=>/** @type {import('../src/bootstrap/blockInteractionTransport.js').Game} */(/** @type {unknown} */(f.gamePort)),
      snapshot,ready:()=>true,dropOne:service.dropOne,validate:(c,l)=>c===f.context&&l===f.lease,
      withControls:(_,run)=>run(f.lease),confirm:()=>{confirmed++;return true;}});
    f.installDrop(control);
    f.observe(()=>{service.observe();control.observe(domain);});
    const run=control.prepareDrop({from:9,item:'stone',count:3})(f.context);
    const turn=()=>new Promise(resolve=>setImmediate(resolve));
    const count=loseAt||3;
    for(let n=0;n<=count;n++){
      await turn();
      assert.equal(f.outgoing.decode(f.writes[2*n]).data.name,'client_command');
      await f.receive('statistics',{entries:[{categoryId:8,statisticId:22,value:10+n},{categoryId:5,statisticId:stoneId,value:4+n}]});
      await turn();
      if(n<count){
        const action=f.outgoing.decode(f.writes[2*n+1]).data;
        assert.equal(action.name,'window_click');assert.equal(action.params.mode,4);
        await f.receive('set_slot',{slot:9,windowId:0,stateId:4+n,item:n<2?wireStack(2-n,stoneId):{itemCount:0}});
      }
    }
    assert.equal(f.writes.length,2*count+1);
    const op=await run;
    assert.equal(op.outcome,loseAt?'unknown':'achieved');
    assert.deepEqual(op.data,{item:'minecraft:stone',fromSlot:9,requestedCount:3,confirmedCount:loseAt?loseAt-1:3,
      droppedCount:loseAt?null:3,sentToServer:loseAt?null:true,inventoryConfirmed:true,statsConfirmed:true,
      reason:loseAt?'unconfirmed':null});
    assert.equal(confirmed,loseAt?loseAt-1:3);
  }
});

test('单件丢弃仅认领真实原槽，按钮 0，光标保持原来源即可确认，普通点击不能借用模式',async t=>{
  const f=await fixture({sourceCount:3});t.after(f.close);
  const service=recoveryService(f);
  function read(){
    const win=f.inventory.windowPort.snapshot();assert.ok(win);
    return inventoryTransactionSnapshot(f.inventory.snapshot(),win);
  }
  const input={from:9,count:1,item:'stone'};
  const captured=captureDrop(input,read());assert.ok(captured.ok);
  const access={plan:captured.plan,onWriting:()=>null};
  const injected={...f.command,mode:4};
  assert.equal((await f.transport.sendClick(injected,f.context,f.lease,{beforeSend:()=>true})).status,'notSent');
  assert.equal((await service.dropOne({...access,plan:{...access.plan}},f.context,f.lease)).status,'notSent');
  assert.equal((await service.dropOne({...access,onWriting:()=> 'statisticsUnavailable'},f.context,f.lease)).status,'notSent');
  assert.equal(f.writes.length,0);
  const cursor=read().cursor;
  const task=service.dropOne(access,f.context,f.lease);
  await new Promise(done=>setImmediate(done));
  assert.equal(f.writes.length,1);
  const command=f.outgoing.decode(f.writes[0]).data;
  assert.equal(command.name,'window_click');
  assert.deepEqual([command.params.slot,command.params.mouseButton,command.params.mode,command.params.windowId,command.params.stateId],
    [9,0,4,0,3]);
  assert.equal(command.params.cursorItem.itemCount,0);assert.deepEqual(command.params.changedSlots,[]);
  await f.receive('set_slot',{windowId:0,stateId:4,slot:9,item:wireStack(2,stoneId)});
  const result=await task;
  assert.equal(result.status,'confirmed');assert.equal(result.matchesPrediction,true);
  assert.equal(read().cursor,cursor);assert.ok(result.effectRef);
  assert.equal((await service.dropOne(access,f.context,f.lease)).status,'notSent');assert.equal(f.writes.length,1);
  assert.equal(f.registered.length,1);
});

test('单件丢弃等待编码时被外部换槽后换回，原始围栏在写出前拒绝',async t=>{
  let release=()=>{};
  const gate=new Promise(/** @param {(value?:void)=>void} ready */ ready=>{release=ready;});
  const f=await fixture({sourceCount:2,encode:async bytes=>{await gate;return bytes;}});t.after(f.close);
  const service=recoveryService(f),windows=f.inventory.windowPort.snapshot();assert.ok(windows);
  const captured=captureDrop({from:9,count:1,item:'stone'},inventoryTransactionSnapshot(f.inventory.snapshot(),windows));
  assert.ok(captured.ok);
  const attempt=service.dropOne({plan:captured.plan,onWriting:()=>null},f.context,f.lease);
  await new Promise(done=>setImmediate(done));
  await f.receive('set_slot',{slot:9,windowId:0,stateId:4,item:wireStack(1,dirtId)});
  await f.receive('set_slot',{slot:9,windowId:0,stateId:5,item:wireStack(2,stoneId)});
  release();
  assert.equal((await attempt).status,'notSent');
  assert.equal(f.writes.length,0);assert.equal(f.registered.length,0);
});

/** @param {import('../src/contracts/inventory-transaction.js').InventoryRecoveryPreparation|import('../src/contracts/inventory-transaction.js').InventorySwapRecoveryPreparation} value */
function preparedClaim(value) {if(value.status!=='prepared')throw new Error(value.result.reason??'未准备恢复');return value.claim;}

/** @param {number} itemCount @param {number|undefined} itemId */
function wireStack(itemCount,itemId){return itemCount?{itemCount,itemId,addedComponentCount:0,removedComponentCount:0,components:[],removeComponents:[]}:{itemCount:0};}

/** @param {Awaited<ReturnType<typeof fixture>>} f @param {'furnace'|'crafting'|'stonecutter'|'crafter_3x3'} name
 * @param {Record<number,ReturnType<typeof wireStack>>} items */
async function workstation(f,name,items){
  const menu=minecraftBuiltInRegistryCatalog.entriesByRegistry('minecraft:menu')?.indexOf('minecraft:'+name);
  const open={windowId:6,inventoryType:menu,windowTitle:{type:'string',value:name}};
  const empty=wireStack(0,stoneId);
  await f.receive('open_window',open);
  const length={furnace:39,crafting:46,stonecutter:38,crafter_3x3:46}[name];
  await f.receive('window_items',{windowId:6,stateId:3,items:Array.from({length},(_,i)=>items[i]??empty),carriedItem:empty});
  const windows=f.inventory.windowPort.snapshot();assert.ok(windows?.window);
  const before=inventoryTransactionSnapshot(f.inventory.snapshot(),windows),windowRef=windows.window.windowRef;
  let revision=3;
  /** @param {number} slot @param {number} count @param {number|undefined} [id] */
  const update=(slot,count,id=stoneId)=>f.receive('set_slot',{windowId:slot===-1?-1:6,stateId:++revision,slot,item:wireStack(count,id)});
  /** @param {number} index @param {number} slot @param {number} count */
  async function click(index,slot,count){
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(f.writes.length,index+1);
    const {name,params}=f.outgoing.decode(f.writes[index]).data;
    assert.deepEqual([name,params.windowId,params.mode,params.slot,params.cursorItem.itemCount],['window_click',6,0,slot,count]);
  }
  return {before,windowRef,update,click,open};
}

test('工作站拾取途中取消，迟到的原槽和光标回包齐全后只向原玩家背包归还一次',async()=>{
  for(const source of ['input','fuel','collect','grid']){
    const f=await fixture(),service=recoveryService(f);
    try{
      const start=source==='grid'?1:source==='collect'?2:12,end=source==='grid'?10:source==='collect'?3:12;
      const s=await workstation(f,source==='grid'?'crafting':'furnace',{[start]:wireStack(4,stoneId)});
      assert.throws(()=>f.transport.prepareWorkstationReturn({},f.context,f.lease));
      const request={windowRef:s.windowRef,item:'minecraft:stone',count:4};
      const action=source==='grid'?service.takeCraftingInput(1,f.context,f.lease,s.before,()=>true):
        source==='collect'?service.furnaceCollect(request,f.context,f.lease,{current:()=>true}):
          service.furnaceLoad({...request,slot:source==='input'?'input':'fuel'},f.context,f.lease,{current:()=>true});
      await s.click(0,start,0);
      const cleanup=f.contexts.beginCleanup(f.context.operationRef);
      assert.equal((await action).status,'unknown');
      assert.equal(service.hasWorkstationRecovery(f.context,f.lease),true);
      assert.equal(await service.cleanupWorkstation(f.context,{...f.lease},cleanup,()=>assert.fail()),0);
      await assert.rejects(service.cleanupWorkstation(f.context,f.lease,{...cleanup},()=>assert.fail()));
      assert.equal(service.hasWorkstationRecovery(f.context,f.lease),true);
      const confirmed=[];
      const recovery=service.cleanupWorkstation(f.context,f.lease,cleanup,clicks=>{
        assert.ok(clicks.every(click=>click.effectRef&&click.matchesPrediction));
        confirmed.push(...clicks);
      });
      await f.receive('set_slot',{windowId:-1,stateId:3,slot:-1,item:wireStack(4,stoneId)});
      await flush();assert.equal(f.writes.length,1);
      await s.update(start,0);await s.click(1,end,4);
      await s.update(end,4);await s.update(-1,0);
      assert.equal(await recovery,4);assert.equal(confirmed.length,2);
      assert.equal(service.hasWorkstationRecovery(f.context,f.lease),false);
      assert.equal(await service.cleanupWorkstation(f.context,f.lease,cleanup,()=>assert.fail()),0);
      assert.equal(f.inventory.snapshot().cursor?.kind,'empty');
      assert.equal(f.writes.length,2);assert.equal(f.arbiter.inspect().isolated,false);
      assert.equal(service.workstationProgress(f.context,s.windowRef)?.storedCount??0,source==='collect'?4:0);
    }finally{service.dispose();await f.close();}
  }
});

test('工作站成品入包前到期，按原先可用的多格容量逐击确认，期间不补点成品格',async()=>{
  let expire=()=>{};
  const f=await fixture({encode:bytes=>{expire();return bytes;}}),service=recoveryService(f);
  try{
    const s=await workstation(f,'furnace',{2:wireStack(4,stoneId),3:wireStack(62,stoneId),4:wireStack(63,stoneId)});
    expire=()=>{if(f.writes.length===1){expire=()=>{};f.clock.advanceTo(f.context.deadlineMonoMs);}};
    const op=service.furnaceCollect({windowRef:s.windowRef,item:'minecraft:stone',count:4},f.context,f.lease,{current:()=>true});
    await s.click(0,2,0);await s.update(2,0);await s.update(-1,4);
    const result=await op;
    assert.deepEqual([result.status,result.movedCount,result.storedCount],['partial',4,0]);
    assert.equal(f.writes.length,1);
    const cleanup=f.contexts.beginCleanup(f.context.operationRef);
    const recovering=service.cleanupWorkstation(f.context,f.lease,cleanup,()=>{});
    await s.click(1,3,4);await s.update(-1,2);
    assert.equal(service.workstationProgress(f.context,s.windowRef)?.storedCount,0);
    await s.update(3,64);await s.click(2,4,2);
    assert.equal(service.workstationProgress(f.context,s.windowRef)?.storedCount,2);
    await s.update(4,64);await s.update(-1,1);await s.click(3,5,1);
    await s.update(5,1);await s.update(-1,0);
    assert.equal(await recovering,4);
    assert.deepEqual(service.workstationProgress(f.context,s.windowRef),{windowRef:s.windowRef,takenCount:0,storedCount:4});
    assert.equal(f.arbiter.inspect().isolated,false);
  }finally{service.dispose();await f.close();}
});

test('炉成品迟到的正常入包按实际点击计量，光标余量仍只归还预留格',async()=>{
  for(const count of [1,4]){
    const f=await fixture(),service=recoveryService(f);
    try{
      const s=await workstation(f,'furnace',{2:wireStack(count,stoneId),3:wireStack(64,stoneId)});
      const op=service.furnaceCollect({windowRef:s.windowRef,item:'minecraft:stone',count},f.context,f.lease,{current:()=>true});
      await s.click(0,2,0);
      // 拾取时预留空格 4，但正常入包优先合并到刚腾出一格容量的 3。
      await s.update(3,63);await s.update(2,0);await s.update(-1,count);await s.click(1,3,count);
      const cleanup=f.contexts.beginCleanup(f.context.operationRef),draft=await op;
      assert.deepEqual([draft.status,draft.movedCount,draft.storedCount],['unknown',count,0]);
      const recovering=service.cleanupWorkstation(f.context,f.lease,cleanup,()=>{});
      await s.update(5,8);await s.update(3,64);
      assert.equal(service.workstationProgress(f.context,s.windowRef)?.storedCount,0);
      await s.update(-1,count-1);
      if(count>1){
        await s.click(2,4,count-1);
        assert.equal(service.workstationProgress(f.context,s.windowRef)?.storedCount,1);
        await s.update(-1,0);await s.update(4,count-1);
      }
      assert.equal(await recovering,count);
      assert.deepEqual(service.workstationProgress(f.context,s.windowRef),{windowRef:s.windowRef,takenCount:0,storedCount:count});
      assert.equal(f.writes.length,count>1?3:2);assert.equal(f.arbiter.inspect().isolated,false);
    }finally{service.dispose();await f.close();}
  }
});

test('炉成品迟到的正常入包格变动后恢复预测值，不能算作本击进度',async()=>{
  const f=await fixture(),service=recoveryService(f);
  try{
    const s=await workstation(f,'furnace',{2:wireStack(1,stoneId),3:wireStack(64,stoneId)});
    const op=service.furnaceCollect({windowRef:s.windowRef,item:'minecraft:stone',count:1},f.context,f.lease,{current:()=>true});
    await s.click(0,2,0);await s.update(3,63);await s.update(2,0);await s.update(-1,1);await s.click(1,3,1);
    const cleanup=f.contexts.beginCleanup(f.context.operationRef);
    assert.equal((await op).status,'unknown');
    let confirmations=0;
    const rejected=assert.rejects(service.cleanupWorkstation(f.context,f.lease,cleanup,clicks=>{confirmations+=clicks.length;}));
    await s.update(3,64);await s.update(3,63);await s.update(3,64);await s.update(-1,0);
    await rejected;
    assert.equal(confirmations,0);
    assert.equal(service.workstationProgress(f.context,s.windowRef)?.storedCount,0);
    assert.equal(f.writes.length,2);assert.equal(f.arbiter.inspect().isolated,true);
  }finally{service.dispose();await f.close();}
});

test('工作台拾取前核实整叠可归还容量，背包材料仍可直接归还满栈原槽',async()=>{
  for(const mode of ['none','short','merge','empty','bag']){
    const f=await fixture(),service=recoveryService(f);
    try{
      const bag=mode==='bag',offset=bag?3:10;
      const items=Object.fromEntries(Array.from({length:36},(_,i)=>[offset+i,wireStack(64,dirtId)]));
      const from=bag?offset:1,count=bag?64:2;
      items[from]=wireStack(count,stoneId);
      if(mode==='short'||mode==='merge')items[offset]=wireStack(mode==='short'?63:62,stoneId);
      if(mode==='empty')items[offset]=wireStack(0,stoneId);
      const s=await workstation(f,bag?'furnace':'crafting',items);
      const take=bag?service.furnaceLoad({windowRef:s.windowRef,slot:'input',item:'minecraft:stone',count},f.context,f.lease,{current:()=>true}):
        service.takeCraftingInput(1,f.context,f.lease,s.before,()=>true);
      if(mode==='none'||mode==='short'){
        assert.equal((await take).status,'notSent');assert.equal(f.writes.length,0);
        assert.equal(service.hasWorkstationRecovery(f.context,f.lease),false);
        assert.equal(f.arbiter.inspect().isolated,false);continue;
      }
      await s.click(0,from,0);
      const cleanup=f.contexts.beginCleanup(f.context.operationRef);
      assert.equal((await take).status,'unknown');
      const restoring=service.cleanupWorkstation(f.context,f.lease,cleanup,()=>{});
      await s.update(from,0);await s.update(-1,count);await s.click(1,offset,count);
      await s.update(offset,mode==='merge'?64:count);await s.update(-1,0);
      assert.equal(await restoring,count);assert.equal(f.arbiter.inspect().isolated,false);
      assert.equal(f.writes.length,2);assert.equal(f.inventory.snapshot().cursor?.kind,'empty');
    }finally{service.dispose();await f.close();}
  }
});

test('炉成品末击的入包格或光标曾被替换，恢复表面结果不能确认已入包',async()=>{
  for(const cursorFirst of [false,true]){
    const f=await fixture(),service=recoveryService(f);
    try{
      const s=await workstation(f,'furnace',{2:wireStack(1,stoneId)});
      const confirmed=[];
      const op=service.furnaceCollect({windowRef:s.windowRef,item:'minecraft:stone',count:1},f.context,f.lease,
        {current:()=>true,confirm:click=>confirmed.push(click)});
      await s.click(0,2,0);await s.update(2,0);await s.update(-1,1);await s.click(1,3,1);
      if(cursorFirst){
        await s.update(-1,0);await s.update(-1,1,dirtId);await s.update(-1,0);await s.update(3,1);
      }else{
        await s.update(3,1);await s.update(3,1,dirtId);await s.update(3,1);await s.update(-1,0);
      }
      const result=await op;
      assert.deepEqual([result.status,result.movedCount,result.storedCount],['unknown',1,0]);
      assert.equal(confirmed.length,1);assert.equal(service.hasWorkstationRecovery(f.context,f.lease),true);
      const cleanup=f.contexts.beginCleanup(f.context.operationRef);
      await assert.rejects(service.cleanupWorkstation(f.context,f.lease,cleanup,()=>assert.fail()));
      assert.equal(f.writes.length,2);assert.equal(f.arbiter.inspect().isolated,true);
      assert.equal(service.workstationProgress(f.context,s.windowRef)?.storedCount,0);
    }finally{service.dispose();await f.close();}
  }
});

test('炉输出取出后光标尚未回包时，原料格以外的产物槽替换再清空不能确认本击',async()=>{
  const f=await fixture(),service=recoveryService(f);
  try{
    const s=await workstation(f,'furnace',{2:wireStack(1,stoneId)});
    const op=service.furnaceCollect({windowRef:s.windowRef,item:'minecraft:stone',count:1},f.context,f.lease,
      {current:()=>true,confirm:()=>assert.fail('原产物槽已经改变')});
    await s.click(0,2,0);await s.update(2,0);await s.update(2,1,dirtId);await s.update(2,0);await s.update(-1,1);
    const result=await op;
    assert.deepEqual([result.status,result.movedCount,result.storedCount],['unknown',0,0]);
    const cleanup=f.contexts.beginCleanup(f.context.operationRef);
    await assert.rejects(service.cleanupWorkstation(f.context,f.lease,cleanup,()=>assert.fail()));
    assert.equal(f.writes.length,1);assert.equal(f.arbiter.inspect().isolated,true);
  }finally{service.dispose();await f.close();}
});

test('工作站末次存入已写出后取消，等待原回执，不能重复投放',async()=>{
  for(const late of [true,false]){
    const f=await fixture(),service=recoveryService(f);
    try{
      const s=await workstation(f,'furnace',{2:wireStack(1,stoneId)});
      const op=service.furnaceCollect({windowRef:s.windowRef,item:'minecraft:stone',count:1},f.context,f.lease,{current:()=>true});
      await s.click(0,2,0);await s.update(2,0);await s.update(-1,1);await s.click(1,3,1);
      const cleanup=f.contexts.beginCleanup(f.context.operationRef),result=await op;
      assert.deepEqual([result.status,result.movedCount,result.storedCount],['unknown',1,0]);
      const pending=service.cleanupWorkstation(f.context,f.lease,cleanup,()=>{});await flush();
      if(late){
        await s.update(-1,0);await s.update(3,1);
        assert.equal(await pending,1);
      }else{
        f.clock.advanceTo(cleanup.cleanupDeadlineMonoMs);await assert.rejects(pending);
      }
      assert.equal(f.writes.length,2);assert.equal(f.arbiter.inspect().isolated,!late);
      assert.equal(service.workstationProgress(f.context,s.windowRef)?.storedCount,late?1:0);
    }finally{service.dispose();await f.close();}
  }
});

test('收尾确认炉成品全量入包后，按原窗口、操作效果和持有方式结算取回目标',async()=>{
  for(const mode of ['held','auto','incomplete','wrongEffect','unknown','changedWindow','remaining']){
    const f=await fixture(),service=recoveryService(f);
    try{
      const remaining=mode==='remaining',auto=mode==='auto',source=remaining?4:1,take=remaining?2:1;
      const s=await workstation(f,'furnace',{2:wireStack(source,stoneId)});
      let opened=!auto;
      /** @typedef {Parameters<typeof createFurnaceControl>[0]} Furnace */
      const domain=/** @type {NonNullable<ReturnType<Furnace['getDomain']>>} */(/** @type {unknown} */({
        inventoryPort:{window:()=>{const snapshot=f.inventory.windowPort.snapshot();return opened?snapshot:{...snapshot,window:null};}},
        playerPort:{snapshot:()=>({abilities:{gamemode:0}})},
        worldPort:{readBlock:()=>({value:{rule:{name:'minecraft:furnace',properties:{}}}})}
      }));
      const control=createFurnaceControl({getDomain:()=>domain,transactions:service,valid:()=>f.contexts.validate(f.context).valid,
        visible:position=>({position,dimension:'minecraft:overworld',block:'minecraft:furnace',face:'north',reason:null,
          coverage:{strategy:'direct_line_of_sight',complete:true}}),
        open:async()=>{assert.equal(auto,true);opened=true;return {outcome:'achieved',data:{block:'minecraft:furnace',windowRef:s.windowRef}};},
        close:async()=>assert.fail('取消后不使用旧租约关窗'),confirm:()=>{}});
      const op=control.collect({item:'minecraft:stone',itemCount:remaining?3:1,
        ...(auto?{x:0,y:0,z:2}:{windowRef:s.windowRef})},f.context,f.lease);
      await s.click(0,2,0);
      const cleanup=f.contexts.beginCleanup(f.context.operationRef),draft=await op;
      assert.equal(draft.outcome,'unknown');assert.equal(/** @type {any} */(draft.data).stage,null);
      /** @type {import('../src/contracts/operation.js').ConfirmedEffect[]} */const confirmedChanges=[];
      const restoring=service.cleanupWorkstation(f.context,f.lease,cleanup,clicks=>{
        for(const click of clicks){
          assert.ok(click.effectRef&&click.after);
          const submitted=f.registered.find(row=>row.effectRef===click.effectRef);assert.ok(submitted);
          confirmedChanges.push({effectRef:click.effectRef,description:{kind:'window',targetRef:'inventory:6:'+submitted.command.slot},
            change:{objectRef:'inventory',stateRevision:click.after.lastSequence}});
        }
      });
      await s.update(2,source-take);await s.update(-1,take);await s.click(1,3,take);
      await s.update(-1,0);await s.update(3,take);
      assert.equal(await restoring,take);assert.equal(confirmedChanges.length,2);
      if(mode==='incomplete')confirmedChanges.pop();
      if(mode==='wrongEffect')confirmedChanges[0]={...confirmedChanges[0],effectRef:Object.freeze({})};
      if(mode==='changedWindow')await f.receive('open_window',s.open);
      const result=settleActionResult(draft,{status:'settled',issues:[],releasedResources:[],confirmedChanges,
        unknownEffects:mode==='unknown'?[{effectRef:Object.freeze({}),description:{kind:'window',targetRef:null},submission:'uncertain'}]:[]});
      const data=/** @type {any} */(result.data);
      assert.deepEqual([data.takenCount,data.storedCount],[take,take]);
      if(mode==='held'){
        assert.deepEqual([result.outcome,data.stage,data.reason],['achieved','output_collected',null]);
        assert.equal(data.windowRef,s.windowRef);assert.equal(data.windowClosed,false);
      }else if(auto||mode==='changedWindow'){
        assert.equal(result.outcome,'partial');assert.equal(data.stage,'output_collected');
        if(auto)assert.equal(data.reason,'workstationCleanupIncomplete');
        else assert.equal(data.windowRef,null);
      }else{
        assert.equal(result.outcome,'unknown');assert.equal(data.stage,null);
      }
      assert.equal(f.writes.length,2);assert.equal(f.arbiter.inspect().isolated,false);
    }finally{service.dispose();await f.close();}
  }
});

test('工作站清理的第二个目标格在编码期间被改后又恢复，仅保留首格已确认入包数',async()=>{
  let beforeWrite=async()=>{};
  const f=await fixture({encode:async bytes=>{await beforeWrite();return bytes;}}),service=recoveryService(f);
  try{
    const s=await workstation(f,'furnace',{2:wireStack(4,stoneId),3:wireStack(62,stoneId)});
    const op=service.furnaceCollect({windowRef:s.windowRef,item:'minecraft:stone',count:4},f.context,f.lease,{current:()=>true});
    await s.click(0,2,0);
    const cleanup=f.contexts.beginCleanup(f.context.operationRef);
    assert.equal((await op).status,'unknown');
    const pending=service.cleanupWorkstation(f.context,f.lease,cleanup,()=>{});
    await s.update(2,0);await s.update(-1,4);await s.click(1,3,4);
    beforeWrite=async()=>{await s.update(4,1,dirtId);await s.update(4,0);};
    await s.update(-1,2);await s.update(3,64);
    await assert.rejects(pending);
    assert.equal(f.writes.length,2);assert.equal(f.arbiter.inspect().isolated,true);
    assert.deepEqual(service.workstationProgress(f.context,s.windowRef),{windowRef:s.windowRef,takenCount:4,storedCount:2});
    assert.equal(inventoryStackState(f.inventory.snapshot().cursor).count,2);
  }finally{service.dispose();await f.close();}
});

test('工作台原格取回后光标异常、组件或原格曾改变、重开同号窗口，收尾不发送并隔离',async()=>{
  for(const change of ['excess','missing','item','component','source','target','window']){
    const f=await fixture(),service=recoveryService(f);
    try{
      const s=await workstation(f,'crafting',{1:wireStack(2,stoneId)});
      const take=service.takeCraftingInput(1,f.context,f.lease,s.before,()=>true);
      await s.click(0,1,0);await s.update(1,0);await s.update(-1,2);
      assert.equal((await take).status,'confirmed');
      if(change==='window')await f.receive('open_window',s.open);
      else if(change==='target'){await s.update(10,1,dirtId);await s.update(10,0);}
      else if(change==='source'){await s.update(1,2);await s.update(1,0);}
      else if(change==='component'){
        await f.receive('set_slot',{windowId:-1,stateId:0,slot:-1,item:{...wireStack(2,stoneId),
          addedComponentCount:1,components:[{type:'max_stack_size',data:32}]}});
        await s.update(-1,2);
      }
      else{await s.update(-1,change==='excess'?3:change==='missing'?1:2,change==='item'?dirtId:stoneId);await s.update(-1,2);}
      const cleanup=f.contexts.beginCleanup(f.context.operationRef);
      await assert.rejects(service.cleanupWorkstation(f.context,f.lease,cleanup,()=>assert.fail()));
      assert.equal(f.writes.length,1);assert.equal(f.arbiter.inspect().isolated,true);
    }finally{service.dispose();await f.close();}
  }
});

test('工作站投料已写出后取消，只确认迟到的实际装入，不再向炉格或背包补点',async()=>{
  const f=await fixture(),service=recoveryService(f);
  try{
    const cobble=minecraftBuiltInRegistryCatalog.entriesByRegistry('minecraft:item')?.indexOf('minecraft:cobblestone');
    const s=await workstation(f,'furnace',{3:wireStack(2,cobble),4:wireStack(1,stoneId)});
    const raw=inventoryStackState(s.before.slots[3]).stack;
    assert.ok(raw);
    const book={revision:1,configurationEpoch:1,sessionEpoch:1,complete:true,recipes:[{kind:'cooking',type:'minecraft:smelting',
      id:'minecraft:stone',cookingTime:200,result:inventoryStackState(s.before.slots[4]).stack,ingredients:[{itemIds:[raw.id]}]}]};
    /** @typedef {Parameters<typeof createFurnaceControl>[0]} Furnace */
    const domain=/** @type {NonNullable<ReturnType<Furnace['getDomain']>>} */(/** @type {unknown} */({
      inventoryPort:{window:f.inventory.windowPort.snapshot},playerPort:{snapshot:()=>({abilities:{gamemode:0}})},
      recipePort:{snapshot:()=>book}
    }));
    const control=createFurnaceControl({getDomain:()=>domain,transactions:service,valid:()=>f.contexts.validate(f.context).valid,
      open:async()=>assert.fail('复用炉窗口'),close:async()=>assert.fail('保留原炉窗口'),confirm:()=>{}});
    f.observe(()=>{service.observe();control.observe();});
    const pending=control.smelt({item:'minecraft:stone',stage:'load',itemCount:2},f.context,f.lease);
    await s.click(0,3,0);await s.update(3,0);await s.update(-1,2,cobble);await s.click(1,0,2);
    const cleanup=f.contexts.beginCleanup(f.context.operationRef),draft=await pending;
    assert.equal(draft.outcome,'unknown');assert.equal(/** @type {any} */(draft.data).loadedInput,0);
    const recovered=service.cleanupWorkstation(f.context,f.lease,cleanup,()=>{});
    await s.update(-1,0);await flush();assert.equal(service.workstationProgress(f.context,s.windowRef),null);
    await s.update(0,2,cobble);assert.equal(await recovered,0);
    const result=settleActionResult(draft,{status:'settled',issues:[],releasedResources:[],confirmedChanges:[],unknownEffects:[]});
    assert.equal(/** @type {any} */(result.data).loadedInput,2);
    assert.equal(f.writes.length,2);assert.equal(f.arbiter.inspect().isolated,false);
  }finally{service.dispose();await f.close();}
});

for(const known of [false,true])test('面包经真实包体和窗口快照选食，删除与替换 food 生效，副手转主手后按余量换回，'+
  (known?'服务端已确认原选槽':'初始选槽未同步'),async()=>{
  const f=await fixture({gear:true}),service=recoveryService(f);
  const bread=minecraftBuiltInRegistryCatalog.entriesByRegistry('minecraft:item')?.indexOf('minecraft:bread');
  const empty=wireStack(0,bread),original=wireStack(1,stoneId);
  const modified={...wireStack(2,bread),addedComponentCount:1,components:[{type:'food',data:{
    nutrition:3,saturationModifier:1.5,canAlwaysEat:true,secondsToEat:1.25,usingConvertsTo:undefined,effects:[]
  }}]};
  const remaining={...modified,itemCount:1};
  const expected={nutrition:3,saturation:1.5,can_always_eat:true,eat_seconds:1.25,using_converts_to:null,effects:[]};
  let stateId=3;
  /** @param {number} slot @param {object} item */
  const update=(slot,item)=>f.receive('set_slot',{windowId:slot===-1?-1:0,stateId:++stateId,slot,item});
  function snapshot(){
    const windows=f.inventory.windowPort.snapshot();assert.ok(windows);
    return inventoryTransactionSnapshot(f.inventory.snapshot(),windows);
  }
  try{
    await update(36,original);
    await update(45,wireStack(2,bread));
    if(known)await f.receive('held_item_slot',{slot:0});
    const initial=f.inventory.selection.read();
    assert.equal(initial.source,known?'server':'initial');
    assert.equal(initial.scope,snapshot().scope);
    const found=chooseFood({item:'bread'},snapshot(),initial,12);
    assert.ok(found.ok);
    assert.deepEqual([found.choice.slot,found.choice.hand,found.choice.nutrition,found.choice.saturation],[45,'off',5,6]);
    await update(45,{...wireStack(2,bread),removedComponentCount:1,removeComponents:[{type:'food'}]});
    assert.deepEqual(chooseFood({item:'bread'},snapshot(),initial,12),{ok:false,reason:'unsupportedFood'});
    await update(45,modified);
    const selected=chooseFood({from:45,hand:'main',components:{'minecraft:food':expected}},snapshot(),initial,12);
    assert.ok(selected.ok);assert.equal(selected.choice.nutrition,3);
    let swaps=0,sent=known?0:1;
    const ready=await prepareFood(selected.choice,{
      snapshot,selection:f.inventory.selection.read,
      selectHotbar:(index,context)=>f.transport.selectHotbar(index,context,f.lease),
      async changeEquipment(kind,input,context){
        const plan=planEquipment(kind,input,snapshot(),0,()=>null);
        const [step]=plan.steps;
        assert.deepEqual([step.kind,step.from,step.to],['swap',45,36]);
        if(swaps===0)f.arbiter.controlPort.release(f.lease,context);
        const grant=f.arbiter.controlPort.acquire(['window','equipment','hand'],context);
        assert.equal(grant.status,'granted');
        const lease=grant.lease,request={from:step.from,to:step.to};
        const access={slot:equipmentTransactionSlot(plan,36),armor:false,current:()=>true,mayPlace:()=>true,mayTake:()=>true};
        assert.equal(service.prepareSwapRecovery(request,context,lease,{...access,slot:36}).status,'notSent');
        const claim=preparedClaim(service.prepareSwapRecovery(request,context,lease,access));
        const moving=service.swapStacks(request,context,lease);
        const from=swaps===0?modified:original,to=swaps===0?original:remaining;
        for(const [slot,item,cursor] of /** @type {const} */([[45,empty,from],[36,from,to],[45,to,empty]])){
          await flush();assert.equal(f.writes.length,sent+1);
          const {name,params}=f.outgoing.decode(f.writes[sent++]).data;
          assert.deepEqual([name,params.slot,params.mouseButton],['window_click',slot,0]);
          await update(slot,item);await update(-1,cursor);
        }
        const result=await moving;
        assert.equal(result.status,'completed');assert.equal(service.finishRecovery(claim,context).status,'settled');
        f.arbiter.controlPort.release(lease,context);swaps++;
        return equipmentActionResult(plan,[{step,result}],false,()=>null);
      }
    },f.context);
    assert.ok(ready.ok);
    if(known)assert.equal(f.outgoing.decode(f.writes[0]).data.name,'window_click');
    else assert.equal(f.outgoing.decode(f.writes[0]).data.name,'held_item_slot');
    assert.equal(inventoryStackState(snapshot().slots[36]).count,2);
    await update(36,remaining);
    if(known)assert.equal(await ready.restore(1),null);
    else assert.equal(await ready.restore(1),'selectionUnknown');
    assert.equal(f.inventory.selection.read().source,known?'server':'sent');
    const restored=chooseFood({from:45,components:{'minecraft:food':expected}},snapshot(),f.inventory.selection.read(),15);
    assert.ok(restored.ok);assert.equal(restored.choice.stack.count,1);
    assert.equal(inventoryStackState(snapshot().slots[36]).stack?.id,'minecraft:stone');
    assert.equal(swaps,2);assert.equal(f.writes.length,known?6:7);
  }finally{service.dispose();await f.close();}
});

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

test('合成器输入和末尾预览均拒绝普通点击，紧邻预览的快捷栏末格可取回',async()=>{
  const f=await fixture(),service=recoveryService(f);
  try{
    const {before,click,update}=await workstation(f,'crafter_3x3',{0:wireStack(1,stoneId),44:wireStack(1,stoneId),45:wireStack(2,stoneId)});
    assert.ok(before.cursor);
    for(const slot of [0,8,45]){
      await assert.rejects(service.click({slot,button:0},f.context,f.lease),/专用库存操作/);
      const forged=await f.transport.sendClick({windowId:6,stateId:3,slot,button:0,cursor:before.cursor},
        f.context,f.lease,{beforeSend:()=>true});
      assert.equal(forged.status,'notSent');
    }
    assert.equal(f.writes.length,0);
    const pickup=service.click({slot:44,button:0},f.context,f.lease);
    await click(0,44,0);await update(44,0);await update(-1,1);
    assert.equal((await pickup).status,'confirmed');
  }finally{service.dispose();await f.close();}
});

/** @param {Awaited<ReturnType<typeof fixture>>} f @param {Record<number,ReturnType<typeof wireStack>>} items */
async function readyCrafter(f,items){
  const menu=await workstation(f,'crafter_3x3',items);
  for(let property=0;property<10;property++)await f.receive('craft_progress_bar',{windowId:6,property,value:0});
  const windows=f.inventory.windowPort.snapshot();assert.ok(windows?.window);
  return {...menu,before:inventoryTransactionSnapshot(f.inventory.snapshot(),windows)};
}

test('合成器布料只从背包首格取料，收到输入格和光标回包才完成',async()=>{
  const f=await fixture(),service=recoveryService(f);
  try{
    const {before,click,update}=await readyCrafter(f,{9:wireStack(1,stoneId)});
    const grid=/** @type {const} */([{item:'stone',count:1},null,null,null,null,null,null,null,null]);
    let confirmed=0;
    const run=service.crafterGrid({before,grid},f.context,f.lease,{current:()=>true,confirm:()=>{confirmed++;}});
    await click(0,9,0);await update(9,0);await update(-1,1);
    await click(1,0,1);await update(0,1);assert.equal(confirmed,1);
    await update(-1,0);
    const result=await run;
    assert.deepEqual([result.reason,result.unknown,result.sentToServer,result.changedSlots,result.matchedSlots],
      [null,false,true,[0],9]);
    assert.equal(confirmed,2);
    assert.deepEqual(f.writes.map(bytes=>f.outgoing.decode(bytes).data.params.mouseButton),[0,0]);
  }finally{service.dispose();await f.close();}
});

test('合成器分次投料在第一件确认后取消，变更格与达标格分别计数且归还余料',async()=>{
  const f=await fixture(),service=recoveryService(f);
  try{
    const {before,click,update}=await readyCrafter(f,{9:wireStack(64,stoneId)});
    const grid=/** @type {const} */([{item:'stone',count:3},null,null,null,null,null,null,null,null]);
    let confirmed=0;
    const run=service.crafterGrid({before,grid},f.context,f.lease,{current:()=>true,confirm:()=>{
      if(++confirmed===2)f.contexts.cancel(f.context.operationRef,'cancelled');
    }});
    await click(0,9,0);await update(9,0);await update(-1,64);
    await click(1,0,64);await update(-1,63);await update(0,1);
    const result=await run;
    const cleanup=f.contexts.beginCleanup(f.context.operationRef);
    const recover=service.cleanupWorkstation(f.context,f.lease,cleanup,()=>{});
    await click(2,9,63);await update(9,63);await update(-1,0);
    assert.equal(await recover,63);
    assert.equal(result.reason,'cancelled');assert.equal(result.unknown,false);
    assert.equal(result.matchedSlots,8);assert.deepEqual(result.remainingSlots,[0]);
    assert.deepEqual(result.changedSlots,[0]);assert.equal(f.writes.length,3);
  }finally{service.dispose();await f.close();}
});

test('合成器撤料排队时同号换窗、同状态号换料或到期均零写，正常及中断归还只用背包末格',async()=>{
  for(const phase of ['normal','reopened','replaced','expired','interrupted']){
    let unblock=()=>{},encoded=0;
    const gate=new Promise(/** @param {(value?:void)=>void} resolve */resolve=>{unblock=resolve;});
    const f=await fixture({encode:async bytes=>{encoded++;await gate;return bytes;}}),service=recoveryService(f);
    try{
      // 45 显示同类物品预览，玩家背包只有 44 能容纳撤下的材料。
      /** @type {Record<number,ReturnType<typeof wireStack>>} */const items={8:wireStack(1,stoneId),45:wireStack(2,stoneId)};
      for(let slot=9;slot<44;slot++)items[slot]=wireStack(64,dirtId);
      const {before,click,update}=await readyCrafter(f,items);
      if(phase==='normal'){
        assert.ok(before.cursor);
        const forged=await f.transport.sendClick({windowId:6,stateId:3,slot:8,button:0,cursor:before.cursor},
          f.context,f.lease,{beforeSend:()=>true});
        assert.equal(forged.status,'notSent');assert.equal(encoded,0);
      }
      const grid=/** @type {const} */([null,null,null,null,null,null,null,null,null]);
      const run=service.crafterGrid({before,grid},f.context,f.lease,{current:()=>true,confirm:()=>{}});
      await new Promise(resolve=>setImmediate(resolve));
      assert.equal(encoded,1,phase);assert.equal(f.writes.length,0);
      if(phase==='reopened')assert.notEqual((await readyCrafter(f,items)).before.windowRef,before.windowRef);
      if(phase==='replaced')await f.receive('set_slot',{windowId:6,stateId:3,slot:8,item:wireStack(1,dirtId)});
      if(phase==='expired')f.clock.advanceTo(f.context.deadlineMonoMs);
      unblock();
      if(phase!=='normal'&&phase!=='interrupted'){
        await new Promise(resolve=>setImmediate(resolve));assert.equal(f.writes.length,0,phase);
        const result=await run;
        assert.notEqual(result.reason,null,phase);assert.equal(result.sentToServer,false,phase);
        assert.deepEqual(result.changedSlots,[]);assert.equal(f.writes.length,0);assert.equal(encoded,1);
        continue;
      }
      await click(0,8,0);
      let recovery=null;
      if(phase==='interrupted'){
        const cleanup=f.contexts.beginCleanup(f.context.operationRef);
        assert.equal((await run).unknown,true);
        assert.ok(service.hasWorkstationRecovery(f.context,f.lease));
        recovery=service.cleanupWorkstation(f.context,f.lease,cleanup,()=>{});
      }
      await update(-1,1);await flush();assert.equal(f.writes.length,1);
      await update(8,0);await click(1,44,1);await update(44,1);await update(-1,0);
      if(recovery){
        assert.equal(await recovery,1);assert.equal(service.hasWorkstationRecovery(f.context,f.lease),false);
        assert.equal(service.workstationProgress(f.context,before.windowRef??'')?.confirmedGridClick,8);
        assert.equal(service.workstationProgress(f.context,'replacement'),null);
        assert.equal(service.workstationConfirmed(f.context,before.windowRef??'',
          {status:'settled',unknownEffects:[],issues:[],confirmedChanges:[],releasedResources:[]}),false);
      }else{
        const result=await run;
        assert.deepEqual([result.reason,result.changedSlots,result.matchedSlots],[null,[8],9]);
      }
      assert.equal(f.writes.length,2);assert.equal(f.inventory.snapshot().cursor?.kind,'empty');
    }finally{unblock();service.dispose();await f.close();}
  }
});

test('切石机原料和预览拒绝普通拾取和伪造资格，相邻背包槽仍能正常取回',async()=>{
  const f=await fixture(),service=recoveryService(f);
  try{
    const slab=minecraftBuiltInRegistryCatalog.entriesByRegistry('minecraft:item')?.indexOf('minecraft:stone_slab');
    const {before,click,update}=await workstation(f,'stonecutter',{0:wireStack(1,stoneId),1:wireStack(2,slab),2:wireStack(1,stoneId)});
    assert.ok(before.cursor);
    for(const slot of [0,1]){
      await assert.rejects(service.click({slot,button:0},f.context,f.lease),/专用库存操作/);
      const forged=await f.transport.sendClick({windowId:6,stateId:3,slot,button:0,cursor:before.cursor},
        f.context,f.lease,{beforeSend:()=>true});
      assert.equal(forged.status,'notSent');
    }
    const forged=await f.transport.sendChoice({index:1,before,current:()=>true},f.context,f.lease);
    assert.equal(forged.status,'notSent');assert.equal(f.choices.length,0);assert.equal(f.writes.length,0);
    const pickup=service.click({slot:2,button:0},f.context,f.lease);
    await click(0,2,0);await update(2,0);await update(-1,1);
    assert.equal((await pickup).status,'confirmed');
  }finally{service.dispose();await f.close();}
});

/** @param {import('../src/contracts/inventory-transaction.js').InventoryTransactionSnapshot} before */
function cutBook(before){
  /** @param {number} slot */
  const stack=slot=>/** @type {import('../src/contracts/player-inventory.js').SyncedItemStack} */(before.slots[slot]?.value);
  const ingredients=[{alternatives:[stack(2)],itemIds:['minecraft:stone']}];
  const base={kind:'stonecutting',type:'minecraft:stonecutting',ingredients};
  return {received:true,complete:true,configurationEpoch:1,sessionEpoch:1,revision:1,unresolvedRecipeIds:[],budgetUsage:null,
    recipes:[{...base,id:'minecraft:stone_slab_from_stone_stonecutting',result:stack(3)},
      {...base,id:'minecraft:stone_bricks_from_stone_stonecutting',result:stack(4)}]};
}

test('合成器发送实际 767 槽位开关，只用本次窗口新签发的凭据，已入队时换窗、换料和到期均拦截',async()=>{
  for(const phase of ['ok','enable','late-slot','stale','expired','cancelled','rejected','writeFailure']){
    let unblock=()=>{},encoded=0,confirmed=0;
    const gate=new Promise(/** @param {(value?:void)=>void} resolve */resolve=>{unblock=resolve;});
    const f=await fixture({rejectAtWrite:phase==='rejected',failWrite:phase==='writeFailure',
      encode:async bytes=>{encoded++;await gate;return bytes;}});
    try{
      const {open,update}=await workstation(f,'crafter_3x3',{});
      const property=(/** @type {number} */ index,/** @type {number} */ value)=>
        f.receive('craft_progress_bar',{windowId:6,property:index,value});
      for(let i=0;i<10;i++)await property(i,Number(phase==='enable'&&i===3));
      const snapshot=()=>{
        const w=f.inventory.windowPort.snapshot();assert.ok(w);
        return inventoryTransactionSnapshot(f.inventory.snapshot(),w);
      };
      const enabled=phase==='enable';
      assert.equal((await f.transport.sendChoice({},f.context,f.lease)).status,'notSent');
      const run=configureCrafter({x:8,y:17,z:10,slots:{3:enabled}},f.context,f.lease,snapshot(),{
        snapshot,valid:()=>true,watch:check=>{f.observe(check);return ()=>f.observe(()=>{});},
        wait:async check=>check(),defer:()=>assert.fail('未发送时不能延迟确认'),
        send:async(proof,context,lease)=>{
          const receipt=await f.transport.sendChoice(proof,context,lease);
          assert.equal((await f.transport.sendChoice(proof,context,lease)).status,'notSent');
          if(receipt.status==='sent'||phase==='rejected')await property(3,Number(!enabled));
          return receipt;
        },confirm:effect=>{confirmed++;return effect===f.choices[0]?.effectRef;}
      });
      await new Promise(resolve=>setImmediate(resolve));assert.equal(encoded,1);assert.equal(f.writes.length,0);
      if(phase==='late-slot'){await update(3,1);await update(3,0);}
      if(phase==='stale')await f.receive('open_window',open);
      if(phase==='cancelled')f.contexts.cancel(f.context.operationRef,'cancelled');
      if(phase==='expired')f.clock.advanceTo(f.context.deadlineMonoMs);
      unblock();
      const result=await run;
      const ok=phase==='ok'||phase==='enable';
      assert.equal(confirmed,Number(ok),phase);assert.equal(f.writes.length,Number(ok),phase);
      assert.deepEqual(result.data().changedSlots,ok?[3]:[],phase);assert.equal(encoded,1);
      assert.equal(f.choices.length,Number(ok||phase==='writeFailure'),phase);
      if(phase==='writeFailure'){
        assert.equal(f.choices[0].uncertain,true);assert.equal(result.unknown,true);
        assert.equal(result.data().sentToServer,null);
      }else if(ok){
        const {name,params}=f.outgoing.decode(f.writes[0]).data;
        assert.deepEqual([name,params.slot_id,params.window_id,params.state],['set_slot_state',3,6,enabled]);
      }else assert.equal(result.data().sentToServer,false,phase);
    }finally{unblock();await f.close();}
  }
});

test('切石选择按原料对应的菜单顺序只写一次，排队时到期、取消、换窗或换料都不能写出',async()=>{
  const ids=minecraftBuiltInRegistryCatalog.entriesByRegistry('minecraft:item');
  const slab=ids?.indexOf('minecraft:stone_slab'),bricks=ids?.indexOf('minecraft:stone_bricks');
  for(const change of ['none','expired','cancelled','window','input','late','late-input','late-output']){
    let unblock=()=>{},encoded=0;
    const gate=new Promise(/** @param {(value?:void)=>void} resolve */resolve=>{unblock=resolve;});
    /** @type {(bytes:Buffer)=>Promise<void>} */let onEncode=async()=>{};
    const f=await fixture({encode:async bytes=>{await onEncode(bytes);return bytes;}});
    const service=recoveryService(f);
    try{
      onEncode=async bytes=>{
        if(f.outgoing.decode(bytes).data.name==='enchant_item'){encoded++;await gate;}
      };
      const stock={2:wireStack(1,stoneId),3:wireStack(2,slab),4:wireStack(1,bricks)};
      const {before,open,click,update}=await workstation(f,'stonecutter',stock),book=cutBook(before);
      const property=(/** @type {number} */ value)=>f.receive('craft_progress_bar',{windowId:6,property:0,value});
      await property(-1);
      /** @type {string[]} */const submissions=[];
      /** @type {object[]} */const confirmed=[];
      const operation=service.cut({item:'minecraft:stone_slab',recipeId:book.recipes[0].id,craftBatches:1},f.context,f.lease,{
        recipes:()=>book,current:()=>true,remainder:()=>null,descriptionId:id=>readBuiltinItemPrototype(id)?.descriptionId,
        sendChoice:async(proof,context,lease)=>{
          const sent=await f.transport.sendChoice(proof,context,lease);
          submissions.push(sent.status);
          if(sent.status==='sent')submissions.push((await f.transport.sendChoice(proof,context,lease)).status);
          return sent;
        },
        confirmChoice:effect=>{confirmed.push(effect);return true;}
      });
      await click(0,2,0);await update(2,0);await update(-1,1);
      await click(1,0,1);await update(0,1);await update(-1,0);
      await new Promise(resolve=>setImmediate(resolve));
      assert.equal(encoded,1,change);assert.equal(f.writes.length,2);assert.equal(f.choices.length,0);
      const current=f.inventory.windowPort.snapshot()?.window;assert.ok(current);
      if(change==='expired')f.clock.advanceTo(f.context.deadlineMonoMs);
      if(change==='cancelled')f.contexts.cancel(f.context.operationRef,'cancelled');
      if(change==='input')await f.receive('set_slot',{windowId:6,stateId:current.stateId,slot:0,item:wireStack(1,dirtId)});
      if(change==='window'){
        await f.receive('open_window',open);
        const items=Array(38).fill(wireStack(0,stoneId));
        items[0]=stock[2];items[3]=stock[3];items[4]=stock[4];
        await f.receive('window_items',{windowId:6,stateId:current.stateId,items,carriedItem:wireStack(0,stoneId)});
        await property(-1);
        assert.notEqual(f.inventory.windowPort.snapshot()?.window?.windowRef,current.windowRef);
      }
      unblock();await new Promise(resolve=>setImmediate(resolve));
      if(change!=='none'&&!change.startsWith('late')){
        assert.deepEqual(submissions,['notSent'],change);assert.equal(f.writes.length,2,change);
        assert.equal(f.choices.length,0);assert.equal(confirmed.length,0);
        assert.equal((await operation).completedBatches,0);continue;
      }
      assert.deepEqual(submissions,['sent','notSent']);assert.equal(encoded,1);assert.equal(f.writes.length,3);
      const packet=f.outgoing.decode(f.writes[2]).data;
      assert.deepEqual([packet.name,packet.params.windowId,packet.params.enchantment],['enchant_item',6,1]);
      assert.equal(f.choices.length,1);assert.equal(f.choices[0].uncertain,false);assert.equal(confirmed.length,0);
      await property(1);await new Promise(resolve=>setImmediate(resolve));
      assert.equal(f.writes.length,3);assert.equal(confirmed.length,0);
      await update(1,2,slab);
      await click(3,1,0);assert.equal(confirmed.length,1);assert.equal(confirmed[0],f.choices[0].effectRef);
      if(change.startsWith('late')){
        const cleanup=f.contexts.beginCleanup(f.context.operationRef);
        const cancelled=await operation;
        assert.equal(cancelled.status,'unknown');assert.equal(cancelled.completedBatches,0);
        const restore=service.cleanupWorkstation(f.context,f.lease,cleanup,()=>{});
        const conflict=change!=='late';
        const settled=conflict?assert.rejects(restore):restore;
        if(conflict){
          const slot=change==='late-input'?0:1;
          await update(slot,1,dirtId);
          await update(slot,slot===0?1:2,slot===0?stoneId:slab);
        }
        await update(0,0);await update(1,0);await update(-1,2,slab);
        if(!conflict){
          await click(4,3,2);await update(3,4,slab);await update(-1,0);
        }
        await settled;
        const progress=service.workstationProgress(f.context,before.windowRef??null);
        assert.equal(progress?.batch?.completedBatches,conflict?undefined:1,change);
        assert.equal(progress?.storedCount,conflict?0:2,change);
        assert.equal(f.writes.length,conflict?4:5);
        continue;
      }
      await update(1,0);await update(0,0);await update(-1,2,slab);await property(-1);
      await click(4,3,2);await update(3,4,slab);await update(-1,0);
      const result=await operation;
      assert.deepEqual([result.status,result.completedBatches,result.storedCount],['completed',1,2]);
      assert.equal(f.writes.length,5);
    }finally{unblock();service.dispose();await f.close();}
  }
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

test('工作台成品迟到的正常入包只计实际合并的面包，不重复结算原料和产量',async()=>{
  const f=await fixture(),service=recoveryService(f);
  try{
    const names=minecraftBuiltInRegistryCatalog.entriesByRegistry('minecraft:item');
    const wheat=names?.indexOf('minecraft:wheat'),bread=names?.indexOf('minecraft:bread');
    const flour=wireStack(1,wheat),loaf=wireStack(1,bread);
    const s=await workstation(f,'crafting',{0:loaf,1:flour,2:flour,3:flour,10:loaf,11:flour});
    const book=breadBook(s.before);
    await s.update(10,64,bread);
    const op=service.craft({item:'minecraft:bread',craftBatches:1},f.context,f.lease,
      {current:()=>true,recipes:()=>book,remainder:()=>null});
    await s.click(0,0,0);await s.update(10,63,bread);await s.update(0,0);await s.update(-1,1,bread);
    await s.update(1,0);await s.update(2,0);await s.update(3,0);await s.click(1,10,1);
    const cleanup=f.contexts.beginCleanup(f.context.operationRef),draft=await op;
    assert.deepEqual([draft.status,draft.completedBatches,draft.craftedCount,draft.storedCount],['unknown',1,1,0]);
    assert.deepEqual(draft.consumed,[{item:'minecraft:wheat',count:3}]);
    const recovering=service.cleanupWorkstation(f.context,f.lease,cleanup,()=>{});
    await s.update(-1,0);await s.update(10,64,bread);
    assert.equal(await recovering,1);
    assert.deepEqual(service.workstationProgress(f.context,s.windowRef),{windowRef:s.windowRef,takenCount:0,storedCount:1});
    assert.equal(f.writes.length,2);assert.equal(f.arbiter.inspect().isolated,false);
  }finally{service.dispose();await f.close();}
});

test('工作站产物实际写出后取消，迟到的制作与取回分别计入产量、消耗与入包数量',async()=>{
  for(const kind of /** @type {const} */(['crafting','furnace'])){
    const f=await fixture(),service=recoveryService(f);
    try{
      const names=minecraftBuiltInRegistryCatalog.entriesByRegistry('minecraft:item');
      const wheat=names?.indexOf('minecraft:wheat'),bread=names?.indexOf('minecraft:bread');
      const flour=wireStack(1,wheat),loaf=wireStack(1,bread);
      const table=kind==='crafting',source=table?0:2,target=table?10:3;
      const s=await workstation(f,kind,table?{0:loaf,1:flour,2:flour,3:flour,10:loaf,11:flour}:{2:loaf});
      const book=table?breadBook(s.before):null;
      /** @typedef {Parameters<typeof createCraftingControl>[0]} Crafting */
      const domain=/** @type {NonNullable<ReturnType<Crafting['getDomain']>>} */(/** @type {unknown} */({
        inventoryPort:{window:f.inventory.windowPort.snapshot,selection:f.inventory.selection},
        playerPort:{snapshot:()=>({abilities:{gamemode:0}})},recipePort:{snapshot:()=>book}
      }));
      const ports={getDomain:()=>domain,transactions:service,valid:()=>f.contexts.validate(f.context).valid,
        open:async()=>assert.fail('复用已有工作站'),close:async()=>assert.fail('不能关闭原窗口'),confirm:()=>{}};
      const request={item:'minecraft:bread',windowRef:s.windowRef};
      const action=table?createCraftingControl(ports).craft(request,f.context,f.lease):
        createFurnaceControl(ports).collect(request,f.context,f.lease);
      await s.click(0,source,0);
      const cleanup=f.contexts.beginCleanup(f.context.operationRef),draft=await action;
      assert.equal(draft.outcome,'unknown');
      assert.equal(/** @type {any} */(draft.data).storedCount,0);
      const recovering=service.cleanupWorkstation(f.context,f.lease,cleanup,()=>{});
      await s.update(source,0);await s.update(-1,1,bread);
      if(table){
        await s.update(1,0);await s.update(2,0);await flush();assert.equal(f.writes.length,1);
        await s.update(3,0);
      }
      await s.click(1,target,1);
      await s.update(target,table?2:1,bread);await s.update(-1,0);
      assert.equal(await recovering,1);
      const settled=settleActionResult(draft,{status:'settled',issues:[],releasedResources:[],confirmedChanges:[],unknownEffects:[]});
      const result=/** @type {any} */(settled.data);
      assert.equal(result.storedCount,1);assert.equal(result.windowRef,s.windowRef);
      if(table){
        assert.deepEqual([result.completedBatches,result.craftedCount],[1,1]);
        assert.deepEqual(result.consumed,[{item:'minecraft:wheat',count:3}]);
      }else assert.equal(result.takenCount,1);
      assert.equal(f.writes.length,2);assert.equal(f.arbiter.inspect().isolated,false);
    }finally{service.dispose();await f.close();}
  }
});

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

/** @param {'beacon'|'stonecutter'} workstation */
async function checkInputAtClose(workstation){
  const menu=minecraftBuiltInRegistryCatalog.entriesByRegistry('minecraft:menu')?.indexOf('minecraft:'+workstation);
  const emerald=minecraftBuiltInRegistryCatalog.entriesByRegistry('minecraft:item')?.indexOf('minecraft:emerald');
  const item=workstation==='beacon'?emerald:stoneId;
  const empty=wireStack(0,item),input=wireStack(1,item),windowId=3;
  for(const phase of ['occupied','queued','cleared','empty']){
    let encodes=0,unblock=()=>{};
    const gate=new Promise(/** @param {(value?:void)=>void} resolve */resolve=>{unblock=resolve;});
    const f=await fixture({encode:async bytes=>{encodes++;await gate;return bytes;}});
    try{
      await f.receive('open_window',{windowId,inventoryType:menu,windowTitle:{type:'string',value:workstation}});
      const items=Array(workstation==='beacon'?37:38).fill(empty);
      if(phase==='occupied'||phase==='cleared')items[0]=input;
      await f.receive('window_items',{windowId,stateId:1,items,carriedItem:empty});
      const ref=f.inventory.windowPort.snapshot()?.window?.windowRef;assert.ok(ref);
      if(phase==='cleared')await f.receive('set_slot',{windowId,stateId:2,slot:0,item:empty});
      const pending=f.transport.sendWindowClose(ref,f.context,f.lease);
      await flush();
      if(phase==='queued')await f.receive('set_slot',{windowId,stateId:2,slot:0,item:input});
      unblock();
      const allowed=phase==='cleared'||phase==='empty';
      assert.deepEqual(await pending,{closed:allowed,sent:allowed,uncertain:false},phase);
      assert.equal(encodes,phase==='occupied'?0:1);
      assert.equal(f.writes.length,Number(allowed));
      if(allowed){
        const packet=f.outgoing.decode(f.writes[0]).data;
        assert.deepEqual([packet.name,packet.params.windowId],['close_window',windowId]);
      }
      assert.equal(f.inventory.windowPort.snapshot()?.window?.windowRef,allowed?undefined:ref);
    }finally{unblock();await f.close();}
  }
}

test('信标关窗入队和实际写出分别检查支付槽，支付物移走后可正常关闭',()=>checkInputAtClose('beacon'));
test('切石机关窗入队和实际写出分别检查原料槽，原料移走后可正常关闭',()=>checkInputAtClose('stonecutter'));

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

/** @param {import('node:test').TestContext} t @param {Parameters<typeof fixture>[0]} [options] */
async function arrangementFixture(t,options={}){
  const f=await fixture({sourceCount:8,...options});
  const snapshot=()=>{
    const window=f.inventory.windowPort.snapshot();assert.ok(window);
    return inventoryTransactionSnapshot(f.inventory.snapshot(),window);
  };
  const confirmations=new Set();
  let available=true;
  /** @type {ReturnType<typeof createArrangementControl>} */let control;
  const service=recoveryService(f,(...args)=>control.validateLayout(...args));
  control=createArrangementControl({snapshot,transactions:service,canAct:()=>available,
    confirm:clicks=>{
      for(const click of clicks){
        assert.equal(click.status,'confirmed');assert.ok(click.effectRef);
        assert.equal(confirmations.has(click.effectRef),false);confirmations.add(click.effectRef);
      }
    },
    withControls:async(context,run)=>{
      assert.equal(context,f.context);
      try{return await run(f.lease);}finally{f.arbiter.controlPort.release(f.lease,context);}
    }
  });
  f.observe(()=>{service.observe();control.observe();});
  t.after(async()=>{service.dispose();await f.close();});
  const empty=wireStack(0,stoneId);
  const layout=[{slot:9,item:'dirt',count:3},{slot:10,item:'stone',count:4},{slot:11,item:'stone',count:4}];
  /** @param {number} slot @param {ReturnType<typeof wireStack>} item */
  const update=async(slot,item)=>f.receive('set_slot',{windowId:slot<0?-1:snapshot().windowId,stateId:slot<0?0:(snapshot().stateId??0)+1,slot,item});
  await update(10,wireStack(3,dirtId));
  const tick=()=>new Promise(resolve=>setImmediate(resolve));
  /** @param {number} number @param {number} slot @param {0|1} [button] */
  async function packet(number,slot,button=0){
    await tick();assert.equal(f.writes.length,number);
    const decoded=f.outgoing.decode(f.writes[number-1]);
    assert.equal(decoded.data.name,'window_click');
    const p=decoded.data.params;
    assert.deepEqual([p.windowId,p.stateId,p.slot,p.mouseButton,p.mode],[snapshot().windowId,snapshot().stateId,slot,button,0]);
  }
  /** @param {number} slot @param {ReturnType<typeof wireStack>} item @param {ReturnType<typeof wireStack>} cursor */
  async function reply(slot,item,cursor){await update(slot,item);await update(-1,cursor);}
  return {...f,control,snapshot,update,empty,layout,tick,packet,reply,confirmations,
    changeMode:(/** @type {boolean} */ value)=>{available=value;control.observe();},
    prepare:()=>control.prepareArrangement({layout}),
    /** @param {import('../src/contracts/action-result.js').ActionResult} result */
    finish:result=>settleActionResult(result,{status:'settled',issues:[],releasedResources:[],confirmedChanges:[],unknownEffects:[]})
  };
}

test('按目标布局交换再精确分栈，逐击等待服务端槽位与光标，只提交已声明的槽',async t=>{
  const f=await arrangementFixture(t);
  const execute=f.prepare();
  await f.update(13,wireStack(1,dirtId));
  const action=execute(f.context);
  await f.packet(1,9);await f.reply(9,f.empty,wireStack(8,stoneId));
  await f.packet(2,10);await f.reply(10,wireStack(8,stoneId),wireStack(3,dirtId));
  await f.packet(3,9);await f.reply(9,wireStack(3,dirtId),f.empty);
  await f.packet(4,10,1);await f.reply(10,wireStack(4,stoneId),wireStack(4,stoneId));
  await f.packet(5,11);await f.update(11,wireStack(4,stoneId));await f.tick();
  assert.equal(f.confirmations.size,3);
  await f.update(-1,f.empty);
  const result=f.finish(await action);
  assert.equal(result.outcome,'achieved');
  assert.deepEqual(result.data,{requestedSlots:3,matchedSlots:3,changedSlots:[9,10,11],remainingSlots:[],
    sentToServer:true,reason:null,message:null});
  assert.equal(f.confirmations.size,5);assert.equal(f.registered.length,5);
  assert.equal(inventoryStackState(f.snapshot().slots[13]).count,1);
});

test('布局已满足、总量冲突、排队期间改槽或手部不可用都不发送点击',async t=>{
  for(const phase of ['already','short','changed','busy','cursor']){
    const f=await arrangementFixture(t);
    const execute=phase==='already'?f.control.prepareArrangement({layout:[{slot:9,item:'stone',count:8}]}):
      phase==='short'?f.control.prepareArrangement({layout:[{slot:9,item:'stone',count:9}]}):f.prepare();
    if(phase==='changed')await f.update(9,wireStack(7,stoneId));
    if(phase==='busy')f.changeMode(false);
    if(phase==='cursor')await f.update(-1,wireStack(1,stoneId));
    const result=f.finish(await execute(f.context));
    const data=/** @type {import('../src/contracts/arrangement.js').ArrangeData} */(result.data);
    assert.equal(result.outcome,phase==='already'?'achieved':'unmet');
    assert.equal(data.reason,phase==='already'?null:phase==='short'?'quantityMismatch':
      phase==='busy'?'modeUnsupported':phase==='cursor'?'cursorOccupied':'inventoryChanged');
    assert.equal(data.sentToServer,false);assert.deepEqual(data.changedSlots,[]);
    assert.equal(f.writes.length,0);assert.equal(f.registered.length,0);
  }
});

test('窗口重新打开，即使容器编号与内容相同也不使用原布局',async t=>{
  const f=await arrangementFixture(t);
  async function open(){
    await f.receive('open_window',{windowId:2,inventoryType:0,windowTitle:{type:'string',value:'箱子'}});
    await f.receive('window_items',{windowId:2,stateId:5,items:Array.from({length:45},(_,i)=>i===0?wireStack(8,stoneId):f.empty),carriedItem:f.empty});
  }
  await open();
  const windowRef=f.snapshot().windowRef;assert.ok(windowRef);
  const execute=f.control.prepareArrangement({windowRef,layout:[{slot:0,count:0},{slot:9,item:'stone',count:8}]});
  await open();
  assert.notEqual(f.snapshot().windowRef,windowRef);
  const result=await execute(f.context);
  assert.equal(result.outcome,'unmet');
  assert.equal(/** @type {any} */(result.data).reason,'windowChanged');assert.equal(f.writes.length,0);
});

test('首击实际写出前即使 stateId 不变，目标格或其他参与槽变化仍拒绝发送',async t=>{
  for(const slot of [9,10,11]){
    let resume=()=>{};
    const pause=new Promise(/** @param {(value?:void)=>void} resolve */resolve=>{resume=resolve;});
    const f=await arrangementFixture(t,{encode:async bytes=>{await pause;return bytes;}});
    const action=f.prepare()(f.context);await f.tick();
    await f.receive('set_slot',{windowId:-2,stateId:0,slot,item:wireStack(1,dirtId)});
    await f.receive('set_slot',{windowId:-2,stateId:0,slot,item:slot===11?f.empty:slot===10?wireStack(3,dirtId):wireStack(8,stoneId)});
    resume();
    const draft=await action;
    await f.control.cleanup(f.context,f.contexts.beginCleanup(f.context.operationRef));
    const result=f.finish(draft);
    assert.equal(result.outcome,'unmet');assert.equal(/** @type {any} */(result.data).reason,'inventoryChanged');
    assert.equal(f.writes.length,0);assert.equal(f.registered.length,0);
  }
});

test('排列在第二击写出后被中断，只归还交换所得并在收尾后保留已达到的槽位',async t=>{
  const f=await arrangementFixture(t);
  const action=f.prepare()(f.context);await f.packet(1,9);
  await f.reply(9,f.empty,wireStack(8,stoneId));await f.packet(2,10);
  f.clock.advanceTo(f.context.deadlineMonoMs-5);
  f.contexts.cancel(f.context.operationRef,'interrupted');
  const draft=await action,cleanup=f.contexts.beginCleanup(f.context.operationRef);
  assert.equal(draft.outcome,'unknown');
  const recovering=f.control.cleanup(f.context,cleanup);
  f.clock.advanceTo(f.context.deadlineMonoMs+5);
  await f.reply(10,wireStack(8,stoneId),wireStack(3,dirtId));
  await f.packet(3,9);await f.reply(9,wireStack(3,dirtId),f.empty);
  await recovering;await f.control.cleanup(f.context,cleanup);
  const result=f.finish(draft),data=/** @type {import('../src/contracts/arrangement.js').ArrangeData} */(result.data);
  assert.equal(result.outcome,'partial');assert.equal(data.reason,'cancelled');
  assert.deepEqual([data.matchedSlots,data.remainingSlots,data.changedSlots],[1,[10,11],[9,10]]);
  assert.equal(f.writes.length,3);assert.equal(f.confirmations.size,3);assert.equal(f.arbiter.inspect().isolated,false);
});

test('排列收尾仍锁存参与槽的外部改写，合法归还和未参与槽同步不算冲突',async t=>{
  for(const phase of ['beforeCleanup','waiting','returning','source','target','cursor','outside','normal']){
    const f=await arrangementFixture(t),stone=wireStack(8,stoneId),dirt=wireStack(3,dirtId);
    const layout=[{slot:9,item:'dirt',count:3},{slot:10,item:'stone',count:8},{slot:11,count:0}];
    const action=f.control.prepareArrangement({layout})(f.context);
    await f.packet(1,9);await f.reply(9,f.empty,stone);await f.packet(2,10);
    f.contexts.cancel(f.context.operationRef,'interrupted');
    const draft=await action;
    assert.equal(draft.outcome,'unknown');
    /** @param {number} slot @param {typeof stone} original */
    async function changeAndRestore(slot,original){
      await f.update(slot,wireStack(1,dirtId));await f.update(slot,original);
    }
    if(phase==='beforeCleanup')await changeAndRestore(11,f.empty);
    const recovering=f.control.cleanup(f.context,f.contexts.beginCleanup(f.context.operationRef));
    if(phase==='waiting')await changeAndRestore(11,f.empty);
    if(phase==='outside')await changeAndRestore(13,f.empty);
    await f.reply(10,stone,dirt);await f.packet(3,9);
    if(phase==='returning')await changeAndRestore(11,f.empty);
    if(phase==='target')await changeAndRestore(10,stone);
    if(phase==='source')await f.update(9,wireStack(1,dirtId));
    if(phase==='cursor')await f.update(-1,wireStack(1,dirtId));
    if(phase==='normal'||phase==='cursor'){
      await f.update(-1,f.empty);await f.update(9,dirt);
    }else await f.reply(9,dirt,f.empty);
    await recovering;
    const result=f.finish(draft),data=/** @type {import('../src/contracts/arrangement.js').ArrangeData} */(result.data);
    const conflict=phase!=='outside'&&phase!=='normal';
    assert.equal(result.outcome,conflict?'partial':'achieved',phase);
    assert.equal(data.reason,conflict?'inventoryChanged':null,phase);
    assert.deepEqual([data.matchedSlots,data.remainingSlots,data.changedSlots],[3,[],[9,10]]);
    assert.equal(f.writes.length,3);assert.equal(f.confirmations.size,3);
    assert.equal(f.arbiter.inspect().isolated,false);
  }
});

test('排列转移末击迟到，按余量核对原槽归还，空光标无需追加点击',async t=>{
  for(const count of [1,8]){
    const f=await arrangementFixture(t),layout=[count===8?{slot:9,count:0}:{slot:9,item:'stone',count:7},
      {slot:11,item:'stone',count}];
    const action=f.control.prepareArrangement({layout})(f.context);
    await f.packet(1,9);await f.reply(9,f.empty,wireStack(8,stoneId));
    await f.packet(2,11,count===8?0:1);
    f.contexts.cancel(f.context.operationRef,'interrupted');
    const draft=await action,remaining=wireStack(8-count,stoneId);
    const recovering=f.control.cleanup(f.context,f.contexts.beginCleanup(f.context.operationRef));
    await f.reply(11,wireStack(count,stoneId),remaining);
    if(count<8){
      await f.packet(3,9);await f.reply(9,remaining,f.empty);
    }
    await recovering;
    const result=f.finish(draft),data=/** @type {import('../src/contracts/arrangement.js').ArrangeData} */(result.data);
    assert.equal(result.outcome,'achieved');assert.equal(data.reason,null);
    assert.deepEqual(data.changedSlots,[9,11]);assert.equal(data.matchedSlots,2);
    assert.equal(f.writes.length,count===8?2:3);assert.equal(f.confirmations.size,f.writes.length);
    assert.equal(f.snapshot().cursor?.kind,'empty');
  }
});

test('容器排列按窗口内槽号转入背包，回包分别更新容器和角色库存',async t=>{
  const f=await arrangementFixture(t);
  await f.receive('open_window',{windowId:2,inventoryType:0,windowTitle:{type:'string',value:'箱子'}});
  const stone=wireStack(8,stoneId);
  await f.receive('window_items',{windowId:2,stateId:5,items:Array.from({length:45},(_,i)=>i===0?stone:f.empty),carriedItem:f.empty});
  const windowRef=f.snapshot().windowRef;assert.ok(windowRef);
  const action=f.control.prepareArrangement({windowRef,layout:[{slot:0,count:0},{slot:9,item:'stone',count:8}]})(f.context);
  await f.packet(1,0);await f.reply(0,f.empty,stone);
  await f.packet(2,9);await f.reply(9,stone,f.empty);
  const result=f.finish(await action);
  assert.equal(result.outcome,'achieved');
  assert.deepEqual(/** @type {any} */(result.data).changedSlots,[0,9]);
  assert.equal(inventoryStackState(f.inventory.snapshot().slots[9]).count,8);
  assert.equal(inventoryStackState(f.snapshot().slots[0]).count,0);
  assert.equal(f.confirmations.size,2);
});

/** @typedef {import('../src/contracts/stock.js').StockData} StockData */
/** @param {import('node:test').TestContext} t @param {Record<number,ReturnType<typeof wireStack>>} contents */
async function stockMenu(t,contents){
  const f=await arrangementFixture(t);
  async function open(){
    await f.receive('open_window',{windowId:2,inventoryType:0,windowTitle:{type:'string',value:'箱子'}});
    await f.receive('window_items',{windowId:2,stateId:5,items:Array.from({length:45},(_,i)=>contents[i]??f.empty),carriedItem:f.empty});
  }
  await open();
  const windowRef=f.snapshot().windowRef;assert.ok(windowRef);
  return {...f,open,windowRef};
}

test('补货按行累计跨堆转移，只报告未获得的缺口，不关闭用户已开的窗口',async t=>{
  const stone=wireStack(4,stoneId),extra=wireStack(2,stoneId),dirt=wireStack(3,dirtId);
  const f=await stockMenu(t,{0:stone,1:extra,2:dirt,9:stone});
  const action=f.control.prepareArrangement({windowRef:f.windowRef,kind:'restock',
    stock:[{item:'stone',count:12},{item:'dirt',count:3}]})(f.context);
  await f.packet(1,0);await f.reply(0,f.empty,stone);
  await f.packet(2,9);await f.reply(9,wireStack(8,stoneId),f.empty);
  await f.packet(3,1);await f.reply(1,f.empty,extra);
  await f.packet(4,9);await f.reply(9,wireStack(10,stoneId),f.empty);
  await f.packet(5,2);await f.reply(2,f.empty,dirt);
  await f.packet(6,10);await f.reply(10,dirt,f.empty);
  const result=f.finish(await action),data=/** @type {StockData} */(result.data);
  assert.equal(result.outcome,'partial');assert.equal(data.reason,'quantityMismatch');
  assert.equal(data.sentToServer,true);assert.equal(data.access,undefined);
  assert.deepEqual(data.items,[
    {index:0,item:'minecraft:stone',requestedCount:12,plannedCount:6,movedCount:6,missingCount:2,remainingCount:2},
    {index:1,item:'minecraft:dirt',requestedCount:3,plannedCount:3,movedCount:3,missingCount:0,remainingCount:0}
  ]);
  assert.equal(f.snapshot().windowRef,f.windowRef);assert.equal(f.writes.length,6);assert.equal(f.confirmations.size,6);
});

test('整理只使用指定两格，容量不足先存入可放数量，留存量已够或不足时不点击',async t=>{
  for(const count of [2,4,8,9]){
    const f=await stockMenu(t,{0:wireStack(60,stoneId),9:wireStack(8,stoneId),10:wireStack(8,stoneId)});
    const action=f.control.prepareArrangement({windowRef:f.windowRef,kind:'organize',stock:[{item:'stone',count,likeSlot:9}],
      playerSlots:[9],containerSlots:[0]})(f.context);
    const moved=count<8?4:0;
    if(moved){
      await f.packet(1,9,1);await f.reply(9,wireStack(4,stoneId),wireStack(4,stoneId));
      await f.packet(2,0);await f.reply(0,wireStack(64,stoneId),f.empty);
    }
    const result=f.finish(await action),data=/** @type {StockData} */(result.data);
    assert.equal(result.outcome,count===2?'partial':count===9?'unmet':'achieved');
    assert.equal(data.reason,count===2?'capacityExceeded':count===9?'quantityMismatch':null);
    assert.deepEqual(data.items,[{index:0,item:'minecraft:stone',requestedCount:count,plannedCount:moved,movedCount:moved,
      missingCount:count===9?1:0,remainingCount:Math.abs(8-count)-moved}]);
    assert.equal(f.writes.length,moved?2:0);assert.equal(data.sentToServer,!!moved);
    assert.equal(inventoryStackState(f.snapshot().slots[10]).count,8);
  }
});

test('补货后一步超时缺回包，只将未决行的转移量和剩余量设为未知',async t=>{
  const stone=wireStack(4,stoneId),dirt=wireStack(3,dirtId);
  const f=await stockMenu(t,{0:stone,1:dirt});
  const action=f.control.prepareArrangement({windowRef:f.windowRef,kind:'restock',
    stock:[{item:'stone',count:4},{item:'dirt',count:3},{item:'bread',count:2}]})(f.context);
  await f.packet(1,0);await f.reply(0,f.empty,stone);
  await f.packet(2,9);await f.reply(9,stone,f.empty);
  await f.packet(3,1);f.clock.advanceTo(f.context.deadlineMonoMs);
  const draft=await action,cleanup=f.contexts.beginCleanup(f.context.operationRef);
  const recovering=f.control.cleanup(f.context,cleanup);await f.tick();
  f.clock.advanceTo(cleanup.cleanupDeadlineMonoMs);await assert.rejects(recovering,/光标归还/);
  const result=f.finish(draft),data=/** @type {StockData} */(result.data);
  assert.equal(result.outcome,'unknown');assert.equal(data.reason,'unconfirmed');assert.equal(data.sentToServer,true);
  assert.deepEqual(data.items.map(row=>[row.movedCount,row.remainingCount,row.missingCount]),[[4,0,0],[null,null,0],[0,2,2]]);
  assert.equal(f.writes.length,3);assert.equal(f.confirmations.size,2);
});

test('补货中断后按迟到回执计一次，光标余量仅回原容器槽，未完成件数不计入进度',async t=>{
  for(const count of [1,2]){
    const f=await stockMenu(t,{0:wireStack(8,stoneId)});
    const action=f.control.prepareArrangement({windowRef:f.windowRef,kind:'restock',stock:[{item:'stone',count}]})(f.context);
    await f.packet(1,0);await f.reply(0,f.empty,wireStack(8,stoneId));await f.packet(2,9,1);
    f.contexts.cancel(f.context.operationRef,'interrupted');
    const draft=await action;
    assert.equal(draft.outcome,'unknown');assert.equal(/** @type {StockData} */(draft.data).items[0].movedCount,null);
    const recovering=f.control.cleanup(f.context,f.contexts.beginCleanup(f.context.operationRef));
    await f.reply(9,wireStack(1,stoneId),wireStack(7,stoneId));
    await f.packet(3,0);await f.reply(0,wireStack(7,stoneId),f.empty);await recovering;
    const result=f.finish(draft),data=/** @type {StockData} */(result.data);
    assert.equal(result.outcome,count===1?'achieved':'partial');assert.equal(data.reason,count===1?null:'cancelled');
    assert.deepEqual([data.items[0].movedCount,data.items[0].remainingCount],[1,count-1]);
    assert.equal(f.confirmations.size,3);assert.equal(f.snapshot().cursor?.kind,'empty');
  }
});

test('补货缺少窗口、排队时库存或模式变动、父期限已到都不报告过期的计划数',async t=>{
  for(const phase of ['invalidLayout','inventoryChanged','modeUnsupported','expired']){
    const f=await stockMenu(t,{0:wireStack(8,stoneId)});
    const execute=f.control.prepareArrangement({kind:'restock',stock:[{item:'stone',count:1}],
      windowRef:phase==='invalidLayout'?undefined:f.windowRef});
    if(phase==='inventoryChanged')await f.update(0,wireStack(7,stoneId));
    if(phase==='modeUnsupported')f.changeMode(false);
    if(phase==='expired')f.clock.advanceTo(f.context.deadlineMonoMs);
    const result=f.finish(await execute(f.context)),data=/** @type {StockData} */(result.data);
    assert.equal(result.outcome,'unmet');assert.equal(data.reason,phase);assert.equal(data.sentToServer,false);
    assert.deepEqual(data.items,[{index:0,item:'minecraft:stone',requestedCount:1,plannedCount:null,
      movedCount:0,missingCount:null,remainingCount:null}]);
    assert.equal(f.writes.length,0);
  }
});

test('补货本步来源、目标或光标被替换后复原仍属未知，其他参与格冲突不抹掉已确认入包',async t=>{
  for(const phase of ['source','target','cursor','unresolved','other','both','cleanup']){
    const stone=wireStack(4,stoneId),dirt=wireStack(1,dirtId),f=await stockMenu(t,{0:stone});
    const action=f.control.prepareArrangement({windowRef:f.windowRef,kind:'restock',stock:[{item:'stone',count:4}]})(f.context);
    await f.packet(1,0);await f.reply(0,f.empty,stone);await f.packet(2,9);
    let cleanup;
    if(phase==='cleanup'){
      f.contexts.cancel(f.context.operationRef,'interrupted');await action;
      cleanup=f.control.cleanup(f.context,f.contexts.beginCleanup(f.context.operationRef));
    }
    if(phase==='other'||phase==='both'){await f.update(10,dirt);await f.update(10,f.empty);}
    if(phase==='source'){await f.update(0,dirt);await f.update(0,f.empty);}
    if(phase==='cursor'){
      await f.update(-1,f.empty);await f.update(-1,dirt);await f.update(-1,f.empty);await f.update(9,stone);
    }else{
      await f.update(9,stone);
      if(phase==='target'||phase==='both'||phase==='cleanup'){await f.update(9,dirt);await f.update(9,stone);}
      if(phase==='unresolved'){await f.update(9,wireStack(1,99999));await f.update(9,stone);}
      await f.update(-1,f.empty);
    }
    await cleanup;
    const result=f.finish(await action),data=/** @type {StockData} */(result.data);
    const certain=phase==='other';
    assert.equal(result.outcome,certain?'partial':'unknown',phase);
    assert.equal(data.reason,certain?'inventoryChanged':'unconfirmed',phase);
    assert.deepEqual([data.items[0].movedCount,data.items[0].remainingCount],certain?[4,0]:[null,null],phase);
    assert.equal(f.writes.length,2);assert.equal(f.confirmations.size,certain?2:1,phase);
  }
});

test('补货入包与独立归还分别核实，冲突点击不入账，另一次有效点击保留',async t=>{
  for(const phase of ['target','return']){
    const f=await stockMenu(t,{0:wireStack(8,stoneId)}),dirt=wireStack(1,dirtId);
    const action=f.control.prepareArrangement({windowRef:f.windowRef,kind:'restock',stock:[{item:'stone',count:1}]})(f.context);
    await f.packet(1,0);await f.reply(0,f.empty,wireStack(8,stoneId));await f.packet(2,9,1);
    f.contexts.cancel(f.context.operationRef,'interrupted');
    const draft=await action,recovering=f.control.cleanup(f.context,f.contexts.beginCleanup(f.context.operationRef));
    if(phase==='target'){await f.update(9,wireStack(1,stoneId));await f.update(9,dirt);}
    await f.reply(9,wireStack(1,stoneId),wireStack(7,stoneId));
    await f.packet(3,0);
    if(phase==='return'){await f.update(0,wireStack(7,stoneId));await f.update(0,dirt);}
    await f.reply(0,wireStack(7,stoneId),f.empty);await recovering;
    const result=f.finish(draft),data=/** @type {StockData} */(result.data);
    assert.equal(result.outcome,'unknown');assert.equal(data.reason,'unconfirmed');
    assert.deepEqual([data.items[0].movedCount,data.items[0].remainingCount],[null,null]);
    assert.deepEqual(f.registered.map(entry=>f.confirmations.has(entry.effectRef)),[true,phase==='return',phase==='target']);
    assert.equal(f.snapshot().cursor?.kind,'empty');assert.equal(f.writes.length,3);
  }
});

test('普通排列转移的目标回执被改写后恢复，不将该步计作已确认的变更',async t=>{
  const f=await arrangementFixture(t),stone=wireStack(8,stoneId);
  const action=f.control.prepareArrangement({layout:[{slot:9,count:0},{slot:11,item:'stone',count:8}]})(f.context);
  await f.packet(1,9);await f.reply(9,f.empty,stone);await f.packet(2,11);
  await f.update(11,stone);await f.update(11,wireStack(1,dirtId));await f.reply(11,stone,f.empty);
  const result=f.finish(await action),data=/** @type {import('../src/contracts/arrangement.js').ArrangeData} */(result.data);
  assert.equal(result.outcome,'unknown');assert.equal(data.reason,'unconfirmed');
  assert.deepEqual([data.changedSlots,data.matchedSlots,data.remainingSlots],[null,null,null]);
  assert.deepEqual(f.registered.map(entry=>f.confirmations.has(entry.effectRef)),[true,false]);
});

test('补货窗口换代或外部改写参与格后复原时不继续，未参与格同步仍允许执行',async t=>{
  for(const phase of ['reopen','conflict','outside']){
    const stone=wireStack(4,stoneId),f=await stockMenu(t,{0:stone});
    const execute=f.control.prepareArrangement({windowRef:f.windowRef,kind:'restock',stock:[{item:'stone',count:4}],
      playerSlots:[9,10],containerSlots:[0]});
    if(phase==='reopen')await f.open();
    const action=execute(f.context);
    if(phase!=='reopen'){
      await f.packet(1,0);
      const slot=phase==='conflict'?10:11;
      await f.update(slot,wireStack(1,dirtId));await f.update(slot,f.empty);await f.reply(0,f.empty,stone);
      if(phase==='conflict'){
        await action;
        const recovering=f.control.cleanup(f.context,f.contexts.beginCleanup(f.context.operationRef));
        await f.packet(2,0);await f.reply(0,stone,f.empty);await recovering;
      }else{
        await f.packet(2,9);await f.reply(9,stone,f.empty);
      }
    }
    const result=f.finish(await action),data=/** @type {StockData} */(result.data);
    assert.equal(result.outcome,phase==='outside'?'achieved':'unmet');
    assert.equal(data.reason,phase==='outside'?null:phase==='reopen'?'windowChanged':'inventoryChanged');
    assert.equal(data.items[0].movedCount,phase==='outside'?4:0);
    assert.equal(f.writes.length,phase==='reopen'?0:2);
  }
});

test('排列转移的光标超量、少量或原槽遭改写时，不把其他同名物品放回来源',async t=>{
  for(const count of [10,7,8]){
    const f=await arrangementFixture(t);
    const action=f.control.prepareArrangement({layout:[{slot:9,count:0},{slot:11,item:'stone',count:8}]})(f.context);
    await f.packet(1,9);
    await f.reply(9,count===8?wireStack(1,stoneId):f.empty,wireStack(count,stoneId));
    await f.tick();assert.equal(f.writes.length,1);
    const draft=await action;
    await assert.rejects(f.control.cleanup(f.context,f.contexts.beginCleanup(f.context.operationRef)),/光标归还/);
    const result=f.finish(draft);
    assert.equal(result.outcome,'unknown');assert.equal(/** @type {any} */(result.data).reason,'unconfirmed');
    assert.equal(f.writes.length,1);assert.equal(f.arbiter.inspect().isolated,true);
  }
});

test('排列后一步超时且没有服务端回包，保留先前已确认且不涉及未决步骤的槽位',async t=>{
  const f=await arrangementFixture(t),action=f.prepare()(f.context);
  await f.packet(1,9);await f.reply(9,f.empty,wireStack(8,stoneId));
  await f.packet(2,10);await f.reply(10,wireStack(8,stoneId),wireStack(3,dirtId));
  await f.packet(3,9);await f.reply(9,wireStack(3,dirtId),f.empty);
  await f.packet(4,10,1);
  f.clock.advanceTo(f.context.deadlineMonoMs);
  const draft=await action,cleanup=f.contexts.beginCleanup(f.context.operationRef);
  const recovering=f.control.cleanup(f.context,cleanup);await f.tick();
  f.clock.advanceTo(cleanup.cleanupDeadlineMonoMs);
  await assert.rejects(recovering,/光标归还/);
  const result=f.finish(draft),data=/** @type {import('../src/contracts/arrangement.js').ArrangeData} */(result.data);
  assert.equal(result.outcome,'unknown');assert.equal(data.sentToServer,true);
  assert.deepEqual([data.changedSlots,data.matchedSlots,data.remainingSlots],[[9],null,null]);
  assert.equal(f.writes.length,4);assert.equal(f.confirmations.size,3);
});

test('排列在交换中途发现其他目标槽变更后复原，只归还光标且不继续排列',async t=>{
  const f=await arrangementFixture(t),action=f.prepare()(f.context);
  await f.packet(1,9);
  await f.update(11,wireStack(1,dirtId));await f.update(11,f.empty);
  await f.reply(9,f.empty,wireStack(8,stoneId));await f.tick();assert.equal(f.writes.length,1);
  const draft=await action,cleanup=f.contexts.beginCleanup(f.context.operationRef);
  const recovering=f.control.cleanup(f.context,cleanup);
  await f.packet(2,9);await f.reply(9,wireStack(8,stoneId),f.empty);await recovering;
  const result=f.finish(draft);
  assert.equal(result.outcome,'unmet');assert.equal(/** @type {any} */(result.data).reason,'inventoryChanged');
  assert.deepEqual(/** @type {any} */(result.data).changedSlots,[]);assert.equal(f.confirmations.size,2);
});

test('排列交换第二击因无关状态号刷新未送出，正常归还后不误报用户取消',async t=>{
  let resume=()=>{},calls=0;
  const pause=new Promise(/** @param {(value?:void)=>void} resolve */resolve=>{resume=resolve;});
  const f=await arrangementFixture(t,{encode:async bytes=>{if(++calls===2)await pause;return bytes;}});
  const action=f.prepare()(f.context);
  await f.packet(1,9);await f.reply(9,f.empty,wireStack(8,stoneId));
  await f.tick();assert.equal(calls,2);await f.update(13,wireStack(1,dirtId));resume();
  const draft=await action,cleanup=f.contexts.beginCleanup(f.context.operationRef);
  const recovering=f.control.cleanup(f.context,cleanup);
  await f.packet(2,9);await f.reply(9,wireStack(8,stoneId),f.empty);await recovering;
  const result=f.finish(draft);
  assert.equal(result.outcome,'unmet');assert.equal(/** @type {any} */(result.data).reason,'transferFailed');
  assert.equal(f.writes.length,2);assert.equal(f.confirmations.size,2);
});

test('旧容器的全量包不能为背包排列补齐光标回执，也不能抹掉已确认光标',async t=>{
  const f=await arrangementFixture(t),stone=wireStack(8,stoneId);
  const action=f.control.prepareArrangement({layout:[{slot:9,count:0},{slot:11,item:'stone',count:8}]})(f.context);
  await f.packet(1,9);await f.update(9,f.empty);
  const cursor=f.snapshot().cursor;
  /** @param {typeof stone} carriedItem */
  const stale=async carriedItem=>f.receive('window_items',{windowId:2,stateId:5,items:Array(45).fill(f.empty),carriedItem});
  await stale(stone);await f.tick();
  assert.equal(f.snapshot().cursor,cursor);assert.equal(f.writes.length,1);
  await f.update(-1,stone);await f.packet(2,11);
  const loaded=f.snapshot().cursor;
  await f.update(11,stone);await stale(f.empty);await f.tick();
  assert.equal(f.snapshot().cursor,loaded);assert.equal(f.confirmations.size,0);
  await f.update(-1,f.empty);const result=f.finish(await action);
  assert.equal(result.outcome,'achieved');assert.equal(f.confirmations.size,2);assert.equal(f.writes.length,2);
});
