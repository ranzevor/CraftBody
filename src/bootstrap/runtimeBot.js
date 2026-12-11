import { randomUUID } from 'node:crypto';
import { isAbsolute } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { normalizeConfigurationContract } from './configuration.js';
import { snapshotBoundedJson } from '../contracts/bounded-json.js';
import { createMonotonicClock } from '../sessions/clock.js';
import { createBotSession } from '../sessions/botSession.js';
import { createEffectLedger } from '../sessions/effectLedger.js';
import { createContextFactory } from '../application/actionContext.js';
import { createOperationScope } from '../application/operationScope.js';
import { createActionQueue } from '../scheduler/actionQueue.js';
import { createMinecraftConnectionDriver } from '../adapters/minecraft/minecraftConnectionDriver.js';
import { createMinecraftDomain } from '../adapters/minecraft/minecraftDomain.js';
import { createPacketBoundary } from '../adapters/minecraft/packetBoundary.js';
import { minecraftProtocolData } from '../adapters/minecraft/protocolData.js';
import { createNetworkItemSources } from '../adapters/minecraft/networkItemSources.js';
import { createPlayerObservations } from '../adapters/minecraft/playerObservation.js';
import { createPlayerEntity } from '../world/playerEntity.js';
import { createPlayerInventory } from '../inventory/playerInventory.js';
import { createWindowInventory } from '../inventory/windowInventory.js';
import { createChunkWorld } from '../world/chunkWorld.js';
import { createEntityClientStore } from '../physics/entityClientStore.js';
import { createEntityCollisionQuery } from '../physics/entityCollisionQuery.js';
import { minecraftEntityMath, minecraftShulkerSupplier } from '../adapters/minecraft/entityCollisionData.js';
import { minecraftEntityTypes } from '../adapters/minecraft/entityTypeData.js';
import { minecraftBlockMotion } from '../adapters/minecraft/blockMotionData.js';
import { minecraftBlockRules } from '../adapters/minecraft/blockRulesData.js';
import { createFluidEnvironmentQuery } from '../physics/fluidEnvironmentQuery.js';
import { builtinItemDefaults, readBuiltinItemNames, requireLocalItemRules } from '../rules/itemRules.js';
import { createGameViewerStream } from '../viewer/gameStream.js';
import { createRuntimeTick } from './runtimeTick.js';
import { createPhysicsContexts } from '../physics/physicsContext.js';
import { createPlayerControlInput } from '../physics/playerControlInput.js';
import { createControlArbiter } from '../scheduler/controlArbiter.js';
import { createInventoryTransactions } from '../inventory/inventoryTransactions.js';
import { closeWithEmptyCursor, windowCloseResult } from '../inventory/windowClosing.js';
import { inventoryTransactionSnapshot } from '../inventory/inventoryTransactionSnapshot.js';
import { planEquipment, equipmentIndex, canWear, removalReason } from '../inventory/equipment.js';
import { inventoryStackState, sameInventoryStackState } from '../inventory/inventoryItem.js';
import { equipmentActionResult } from '../application/inventoryActions.js';
import { createInventoryActionTransport } from './inventoryActionTransport.js';
import { createBlockInteractionTransport, createBlockSequence } from './blockInteractionTransport.js';
import { createBlockWorkTransport } from './blockWorkTransport.js';
import { createBlockWorkControl } from './blockWorkControl.js';
import { createFurnaceControl } from './furnaceControl.js';
import { createCraftingControl } from './craftingControl.js';
import { createBlockCollisionQuery } from '../physics/blockCollisionQuery.js';
import { createVoxelMovementResolver } from '../physics/voxelMovementResolver.js';
import { createWorldMovementQuery } from '../physics/worldMovementQuery.js';
import { createPlayerEnvironment } from '../physics/playerEnvironment.js';
import { createPlayerMotionSamples } from '../physics/playerMotionSamples.js';
import { createPlayerPhysicsOwner } from '../physics/playerPhysicsOwner.js';
import { createMotionInputProgress, createMotionReceipts, jumpMotionResult, MotionControlError } from '../application/motionActions.js';
import { ActionQueueError } from '../contracts/player-queue.js';

/** @typedef {Readonly<{result:import('../contracts/player-physics.js').PlayerPhysicsTickResult,sendPromise:Promise<import('../application/motionActions.js').MotionReceipt>|null}>} MotionTick */

/** 游戏连接期限独立于worker启动、动作和资源清理期限。 */
export const runtimeConnectionLimits = Object.freeze({ connectTimeoutMs: 15000, replyTimeoutMs: 3000, packetTimeoutMs: 10000 });
const projectionFields = Object.freeze(['schemaVersion', 'bot', 'minecraft', 'scheduler', 'control', 'viewer', 'events', 'storage', 'logging', 'test']);
/** 单Bot只取得已归一配置；拒绝附带Web身份、MCP授权和父进程配置。
 * @param {unknown} value */
function configurationProjection(value) {
  const input = /** @type {any} */ (snapshotBoundedJson(value));
  if (!input || typeof input !== 'object' || Array.isArray(input) ||
      Object.keys(input).length !== projectionFields.length || projectionFields.some(key => !Object.hasOwn(input, key)) ||
      !input.storage || typeof input.storage.dataRoot !== 'string' || !isAbsolute(input.storage.dataRoot)) throw new TypeError('运行Bot需要完整单角色配置投影。');
  const normalized = normalizeConfigurationContract({ schemaVersion: input.schemaVersion, bots: [input.bot],
    ...Object.fromEntries(projectionFields.filter(key => !['schemaVersion', 'bot'].includes(key)).map(key => [key, input[key]]))
  }, input.storage.dataRoot);
  const expected = { schemaVersion: normalized.schemaVersion, bot: normalized.bots[0], minecraft: normalized.minecraft,
    scheduler: normalized.scheduler, control: normalized.control, viewer: normalized.viewer, events: normalized.events,
    storage: normalized.storage, logging: normalized.logging, test: normalized.test };
  if (!isDeepStrictEqual(input, expected)) throw new TypeError('运行Bot配置必须已归一，不能隐含补全或改写路径。');
  return expected;
}

/** 单角色实际装配；实例持有会话、连接、领域、队列、上下文和效果账本。
 * @param {{configuration:unknown,onEvent?:(event:Readonly<{botName:string,type:string,state:import('../contracts/kernel.js').SessionSnapshot,reason:string}>)=>unknown,onIssue?:(issue:Readonly<{botName:string,code:string}>)=>unknown}} options */
export function createRuntimeBot({ configuration, onEvent = () => {}, onIssue = () => {} }) {
  const config = configurationProjection(configuration);
  const { name, username } = config.bot;
  const clock = createMonotonicClock(), sessionRef = randomUUID();
  /** @param {string} id */
  const readItemName=id=>readBuiltinItemNames(id)?.zh_cn??null;
  /** @type {ReturnType<typeof createMinecraftDomain>|null} */ let domain = null;
  /** @type {Set<ReturnType<ReturnType<typeof createMinecraftConnectionDriver>['createConnection']>>} */ const connections = new Set();
  /** @type {ReturnType<ReturnType<typeof createMinecraftConnectionDriver>['createConnection']>|null} */let gameConnection=null;
  /** @type {ReturnType<ReturnType<typeof createMinecraftConnectionDriver>['createConnection']>|null} */let latestConnection=null;
  let closing = false;
  /** @type {ReturnType<typeof createRuntimeTick>|null} */let clientTick=null;
  /** @type {ReturnType<typeof createPlayerPhysicsOwner>|null} */let physicsOwner=null;
  let motionFrameRevision=0;
  /** @type {Set<(notification:MotionTick)=>void>} */const tickListeners=new Set();
  /** @type {Set<{context:import('../contracts/kernel.js').ActionContext,abort:(reason:string)=>void}>} */const directMotionControllers=new Set();
  /** @type {import('../contracts/connection-diagnostics.js').ConnectionFailureDiagnostic|null} */let failureDiagnostic=null;
  /** @type {Set<ReturnType<typeof createGameViewerStream>>} */ const viewerStreams = new Set();
  /** @type {Promise<Readonly<{status:'closed'|'failed',connections:number}>>|null} */ let disposal = null;
  /** @param {string} code */
  function issue(code) { try { Promise.resolve(onIssue(Object.freeze({ botName: name, code }))).catch(() => {}); } catch {} }
  /** @param {Readonly<{type:string,snapshot:import('../contracts/kernel.js').SessionSnapshot,reason:string}>} event */
  function event(event) {
    clientTick?.refresh();
    try { Promise.resolve(onEvent(Object.freeze({ botName: name, type: event.type, state: event.snapshot, reason: event.reason }))).catch(() => {}); } catch {}
  }
  /** @type {ReturnType<typeof createBotSession>} */
  const session = createBotSession({ sessionRef, clock, connectionKey: JSON.stringify([config.minecraft.host, config.minecraft.port, username]),
    connectTimeoutMs: runtimeConnectionLimits.connectTimeoutMs, cleanupTimeoutMs: config.scheduler.cleanupTimeoutMs,
    eventSink: event, onHostStop: reason => issue(reason),
    driver: { createConnection(options) {
      if (closing) throw new Error('运行Bot已经关闭。');
      /** @type {ReturnType<typeof createMinecraftDomain>|null} */ let ownedDomain = null;
      const source = createNetworkItemSources({ getScope: () => ownedDomain?.inventoryPort.scope() ?? null });
      /** @type {ReturnType<ReturnType<typeof createMinecraftConnectionDriver>['createConnection']>} */ let connection;
      try {
        const driver = createMinecraftConnectionDriver({
          endpoint: { host: config.minecraft.host, port: config.minecraft.port }, username,
          clientSettings: { locale: 'zh_cn', viewDistance: 8, chatFlags: 0, chatColors: true, skinParts: 127, mainHand: 1, enableTextFiltering: false, enableServerListing: true },
          getSessionSnapshot: () => session.inspect(),
          createBoundary: (state, direction) => createPacketBoundary({ state, direction, data: minecraftProtocolData, slotSources: source }),
          createDomain: options => {
            ownedDomain = createMinecraftDomain({ ...options, clock, wireSources: source,
              createPlayer: createPlayerEntity, createInventory: createPlayerInventory, createWindowInventory,
              itemDefaults: builtinItemDefaults, readItemName, onInventoryChange:()=>{inventoryTransactions.observe();blockInteraction.observeWindow(ownedDomain);blockWork.observeInventory(ownedDomain);craftingControl.observe();furnaceControl.observe();},
              onBlockAck:sequence=>{blockInteraction.acknowledge(ownedDomain,sequence);blockWork.acknowledge(ownedDomain,sequence);},
              onBlockChanges:(changes,sequence)=>blockWork.observeBlocks(ownedDomain,changes,sequence),
              onBlockColumn:(x,z)=>blockWork.observeColumn(ownedDomain,x,z),
              onBlockEvent:(position,id,event,data)=>blockInteraction.blockEvent(ownedDomain,position,id,event,data),createWorld: createChunkWorld,
              blockStateCount: minecraftBlockRules.stateCount, blockRules: minecraftBlockRules,
              createFluidEnvironment: createFluidEnvironmentQuery, blockMotion: minecraftBlockMotion,
              createEntities: options => {
                const localEntityId = options.localEntityId;
                if (typeof localEntityId !== 'number' || !Number.isInteger(localEntityId)) throw new TypeError('实体客户端需要当前玩家编号。');
                return createEntityClientStore({ ...options, localEntityId, math: minecraftEntityMath, shulkerSupplier: minecraftShulkerSupplier });
              },
              entityTypes: minecraftEntityTypes, createEntityCollisions: createEntityCollisionQuery,
              validateWorldRead: context => contexts.validate(context).valid || physicsContexts.validate(context).valid });
            const current = ownedDomain;
            const blocks = createBlockCollisionQuery({ world: current.worldPort, rules: minecraftBlockRules, clock });
            const resolver = createVoxelMovementResolver();
            const movement = createWorldMovementQuery({ world: current.worldPort, blocks, resolver, clock,
              readEntities: (bounds, action) => current.entityPort.readCollisions(bounds, action) });
            const environment = createPlayerEnvironment({ world: current.worldPort, physics: minecraftBlockMotion, rules: minecraftBlockRules, clock,
              validateRead: action => physicsContexts.validate(action).valid });
            const ownedPhysics = createPlayerPhysicsOwner({
              clock, player: current.playerPort, world: current.worldPort, blocks, movement, environment,
              entityCollisions: { query: (bounds, action) => current.entityPort.readCollisions(bounds, action) },
              rules: minecraftBlockRules, readEquipment: () => current.inventoryPort.equipment(),
              controlInput: playerInput, motionIssuer: motionSamples.issuerPort,
              validateControl: action => physicsContexts.validate(action).valid
            });
            domain = current; physicsOwner = ownedPhysics;
            return { ...current, close: deadline => {
              try { ownedPhysics.dispose(); return current.close(deadline); }
              finally { if (physicsOwner === ownedPhysics) physicsOwner = null; if (domain === current) { domain = null; craftingControl.disconnect(); furnaceControl.disconnect(); } }
            } };
          },
          createGameGuard:writer=>inventoryTransport.createGameGuard(writer),
          encodeEffect:(intent,context)=>inventoryTransport.encodeEffect(intent,context),
          encodeCleanupEffect:(intent,cleanup)=>inventoryTransport.encodeCleanupEffect(intent,cleanup),
          motionSamples: motionSamples.readPort,
          getChunkRate: () => 1, onFailure: (error, diagnostic) => { if (connection === latestConnection) { failureDiagnostic ??= diagnostic; issue(error.code); } },
          replyTimeoutMs: runtimeConnectionLimits.replyTimeoutMs, packetTimeoutMs: runtimeConnectionLimits.packetTimeoutMs, cleanupTimeoutMs: config.scheduler.cleanupTimeoutMs
        });
        connection = driver.createConnection(options); latestConnection = connection; failureDiagnostic = null; connections.add(connection);gameConnection=connection;
      } catch (error) { source.dispose(); throw error; }
      const owned = connection;
      return Object.freeze({ start: () => owned.start(), requestRespawn: owned.requestRespawn, close: async deadline => {
        try { await owned.close(deadline); }
        finally {
          if (owned.inspect().closed) { source.dispose(); connections.delete(owned);if(gameConnection===owned)gameConnection=null; }
        }
      } });
    } }
  });
  /** @type {WeakMap<object,{effectRef:object,change:Readonly<{objectRef:string,stateRevision:number}>}>} */const inventoryEvidence=new WeakMap();
  const ledger = createEffectLedger({ sessionRef, verifyEvidence: (effectRef,evidenceRef) => {
    const evidence=inventoryEvidence.get(evidenceRef);return evidence?.effectRef===effectRef?evidence.change:null;
  } });
  const contexts = createContextFactory({ sessionRef, botRef: name, clock, getSnapshot: session.inspect,
    permissions: ['observe','window','equipment','motion','view','interact','dig','place'], cleanupTimeoutMs: config.scheduler.cleanupTimeoutMs,
    advanceExecution: session.replaceExecution, settleExecution: async (operationRef, deadline) => {
      const result = ledger.readPort.settle(operationRef);
      return result.unknownEffects.length === 0 && clock.nowMonoMs() < deadline;
    }, isolate: session.isolate });
  const physicsContexts=createPhysicsContexts({clock,getSession:session.inspect,getEntityScope:()=>domain?.inventoryPort.scope()??null});
  const motionSamples=createPlayerMotionSamples({clock,getSession:session.inspect,getPlayer:()=>domain?.playerPort.snapshot()??null,validateRead:physicsContexts.validate});
  const operations = createOperationScope({ contexts, clock, settleEffects: ledger.readPort.settle, isolate: session.isolate });
  const queue = createActionQueue({ clock, contexts, operations, maxQueued: config.scheduler.maxQueued,
    maxRetained: Math.max(4096, config.scheduler.maxQueued + 1), defaultTimeoutMs: Math.min(120000, config.scheduler.defaultTimeoutMs), isolate: session.isolate });
  /** @type {Map<string,import('../contracts/kernel.js').ActionContext>} */const inventoryOwners=new Map();
  /** @type {Map<string,import('../contracts/kernel.js').ActionContext>} */const motionOwners=new Map();
  const playerInput=createPlayerControlInput({clock,maxInputDurationMs:config.control.maxInputDurationMs,
    validateLease:(lease,context,resources)=>controls.controlPort.validateLease(lease,context,resources)});
  const controls=createControlArbiter({clock,getSnapshot:session.inspect,validateContext:contexts.validate,
    writeFrame:playerInput.write,
    settleOwner:async(operationRef,deadline)=>{
      for(const direct of [...directMotionControllers]){
        if(direct.context.operationRef===operationRef){direct.abort('replaced');return {settled:clock.nowMonoMs()<deadline};}
      }
      const context=inventoryOwners.get(operationRef)??motionOwners.get(operationRef);if(!context)return {settled:true};
      contexts.cancel(operationRef,'replaced');const result=await operations.settle(context);
      return {settled:result.status==='settled'&&clock.nowMonoMs()<deadline};
    },isolate:session.isolate,maxInputDurationMs:config.control.maxInputDurationMs,cleanupTimeoutMs:config.scheduler.cleanupTimeoutMs});
  /** @type {string|null} */ let windowBeingClosed = null;
  /** @type {Pick<Parameters<typeof createBlockInteractionTransport>[0],'getDomain'|'getGame'|'trig'|'viewReady'|'register'|'confirm'>&{nextSequence:ReturnType<typeof createBlockSequence>}} */
  const blockPorts={getDomain:()=>domain,getGame:()=>gameConnection?.gamePort??null,trig:minecraftEntityMath,nextSequence:createBlockSequence(),
    viewReady:(yaw,pitch)=>{
      const player=domain?.playerPort.snapshot(),motion=motionSamples.inspect();
      const view=player?.position.source==='correction'?player.position.position:motion.lastSent;
      return !motion.uncertain&&view?.yaw!=null&&(view.yaw-yaw)%360===0&&view.pitch===pitch;
    },
    register:(intent,context,uncertain)=>ledger.trustedPort.register(context.operationRef,{kind:intent.kind,targetRef:intent.targetRef},uncertain?'uncertain':'accepted'),
    confirm:(effect,objectRef,revision)=>{
      const evidence=Object.freeze({});inventoryEvidence.set(evidence,{effectRef:effect,change:{objectRef,stateRevision:revision}});
      return ledger.trustedPort.confirm(effect,evidence).status==='confirmed';
    }
  };
  const blockInteraction=createBlockInteractionTransport({...blockPorts,
    validate:(context,lease,resources)=>contexts.validate(context).valid&&context.authorizationScope.permissions.includes('interact')&&
      controls.controlPort.validateLease(lease,context,resources).valid,
    canUseHand:()=>{
      if(!motionSamples.inspect().lastSentSneaking&&!domain?.playerPort.snapshot().metadataFlags.shared.crouching)return true;
      const hands=domain?.inventoryPort.equipment().slots;
      return hands?.main?.item.kind==='empty'&&hands.off.item.kind==='empty';
    },
  });
  const workResources=Object.freeze(/** @type {import('../contracts/kernel.js').ControlResource[]} */(['view','hand','terrain','equipment','window']));
  const blockWork=createBlockWorkTransport({...blockPorts,clock,
    validate:(context,lease,kind)=>!closing&&contexts.validate(context).valid&&context.authorizationScope.permissions.includes(kind)&&
      controls.controlPort.validateLease(lease,context,workResources).valid,
    reserve:(context,lease)=>controls.recoveryPort.reserve(lease,context),release:controls.recoveryPort.release,
    validateRecovery:(token,cleanup)=>contexts.validateCleanup(cleanup).valid?controls.recoveryPort.validate(token,cleanup):{valid:false,reason:'stale'},
    sendAbort:async(ref,claim,cleanup)=>{await inventoryTransport.sendBlockAbort(ref,claim,cleanup);}
  });
  const blockWorkControl=createBlockWorkControl({getDomain:()=>domain,
    equipMain:(item,context)=>changeEquipment('equip',{item,equipmentSlot:'main'},context),
    withControls:(context,run)=>withWorkstationControls(context,run,workResources),
    execute:(spec,context,lease)=>blockWork.execute(spec,context,lease,async(yaw,pitch)=>
      (await orientMotion({yaw,pitch},context.signal,{context,lease})).outcome==='achieved')
  });
  /** @param {import('../contracts/kernel.js').ActionContext} context
   * @param {(lease:import('../contracts/kernel.js').ControlLease)=>Promise<import('../contracts/action-result.js').ActionResult>} run
   * @param {readonly import('../contracts/kernel.js').ControlResource[]} [resources] */
  async function withWorkstationControls(context,run,resources=['view','hand','window']){
    const acquired=controls.controlPort.acquire(resources,context);
    if(acquired.status!=='granted')throw new ActionQueueError('actionUnavailable','当前角色的视角、主手或窗口正被占用。');
    const lease=acquired.lease;
    let finish=()=>{};const stopped=new Promise(/** @param {(value?:void)=>void} resolve */resolve=>{finish=resolve;});
    inventoryOwners.set(context.operationRef,context);
    try{
      operations.register(context,async cleanup=>{await stopped;if(resources===workResources)await blockWork.cleanup(context,cleanup);});
      return await run(lease);
    }finally{controls.controlPort.release(lease,context);inventoryOwners.delete(context.operationRef);finish();}
  }
  /** @param {import('../contracts/kernel.js').Position} target @param {import('../contracts/kernel.js').ActionContext} context
   * @param {import('../contracts/kernel.js').ControlLease} lease @param {string} [expectedBlock] @returns {Promise<import('../contracts/action-result.js').ActionResult>} */
  async function interactWithLease(target,context,lease,expectedBlock){
    const source=domain;
    const action=await blockInteraction.interact(target,context,lease,async(yaw,pitch)=>
      (await orientMotion({yaw,pitch},context.signal,{context,lease})).outcome==='achieved',expectedBlock);
    if(source && source===domain){craftingControl.remember(source,target,action);furnaceControl.remember(source,target,action);}
    return action;
  }
  /** @param {import('../contracts/kernel.js').Position} target @param {import('../contracts/kernel.js').ActionContext} context */
  function interactBlock(target,context){return withWorkstationControls(context,lease=>interactWithLease(target,context,lease));}
  const inventoryTransport=createInventoryActionTransport({clock,sessionRef,validateContext:contexts.validate,blockInteraction,blockWork,
    validateLease:(lease,context,resources)=>controls.controlPort.validateLease(/** @type {import('../contracts/kernel.js').ControlLease} */(lease),context,/** @type {import('../contracts/kernel.js').ControlResource[]} */(resources)),
    getGamePort:()=>gameConnection?.gamePort??null,getHotbarSelection:()=>domain?.inventoryPort.selection??null,getWindowAccess:()=>domain?.inventoryPort??null,
    recovery:{snapshot:inventorySnapshot,validateCleanup:contexts.validateCleanup,reserveLease:controls.recoveryPort.reserve,
      validateLease:controls.recoveryPort.validate,releaseLease:controls.recoveryPort.release},
    onHotbarUncertain:(intent,context)=>{ledger.trustedPort.register(context.operationRef,{kind:intent.kind,targetRef:intent.targetRef},'uncertain');},
    onSubmitted:(intent,context)=>ledger.trustedPort.register(context.operationRef,{kind:intent.kind,targetRef:intent.targetRef},'accepted'),
    onUncertain:(intent,context,_command,previous)=>previous??ledger.trustedPort.register(context.operationRef,{kind:intent.kind,targetRef:intent.targetRef},'uncertain')});
  /** @param {number} index @param {import('../contracts/kernel.js').ActionContext} context
   * @returns {Promise<import('../contracts/player-inventory.js').HotbarResult>} */
  async function selectHotbar(index,context){
    if(!domain)throw new ActionQueueError('sessionNotReady','快捷栏尚未同步。');
    const acquired=controls.controlPort.acquire(['equipment','hand'],context);
    if(acquired.status!=='granted')throw new ActionQueueError('actionUnavailable','当前主手控制已被占用。');
    const lease=acquired.lease;inventoryOwners.set(context.operationRef,context);
    /** @type {()=>void} */let finish=()=>{};
    const completed=new Promise(/** @param {(value?:void)=>void} resolve */resolve=>{finish=resolve;});
    try {
      operations.register(context,async()=>{await completed;});
      return await inventoryTransport.selectHotbar(index,context,lease);
    } finally {
      controls.controlPort.release(lease,context);inventoryOwners.delete(context.operationRef);finish();
    }
  }
  /** @param {'equip'|'unequip'} kind @param {import('../contracts/inventory-transaction.js').EquipmentRequest} input @param {import('../contracts/kernel.js').ActionContext} context */
  async function changeEquipment(kind,input,context){
    const current=domain;if(!current)throw new ActionQueueError('sessionNotReady','装备操作需要当前玩家库存。');
    const port=current.inventoryPort.selection, initial=port.read(), before=inventorySnapshot();
    const mode=()=>current.playerPort.snapshot().abilities.gamemode;
    /** @param {import('../contracts/inventory-transaction.js').EquipmentSlotName} name @param {import('../contracts/inventory-transaction.js').InventoryStack} stack */
    const removal=(name,stack)=>removalReason(name,stack,mode(),current.inventoryPort.preventsArmorChange);
    const plan=planEquipment(kind,input,before,initial.selected,removal);
    /** @type {import('../application/inventoryActions.js').EquipmentExecution[]} */const executed=[];
    let selectedChanged=false;
    const result=()=>equipmentActionResult(plan,executed,selectedChanged,value=>inventoryResults.get(value)?.progress??null);
    if(mode()===3)plan.reason='spectatorEquipment';
    if(plan.reason||!plan.name)return result();
    const name=plan.name;
    if(name==='main'&&(plan.selection!==null||initial.source==='initial')){
      const desired=plan.selection??initial.selected;
      if(desired===null){plan.reason='selectionUnknown';return result();}
      const selected=await selectHotbar(desired,context);
      if(selected.status!=='selected'&&selected.status!=='unchanged'){
        plan.reason=selected.status==='unknown'?'selectionUnknown':'equipmentChanged';return result();
      }
      selectedChanged=selected.selectedHotbarSlot!==initial.selected;
      if(domain!==current||current.inventoryPort.selection!==port){plan.reason='equipmentChanged';return result();}
      if(plan.selection!==null&&plan.from!==null){
        const refreshed=inventorySnapshot();
        if(refreshed.windowId!==before.windowId||refreshed.generation!==before.generation||
           !sameInventoryStackState(inventoryStackState(refreshed.slots[plan.from]),inventoryStackState(before.slots[plan.from])))plan.reason='equipmentChanged';
        return result();
      }
    }
    const selected=port.read(),index=equipmentIndex(name,selected.selected);
    if(index===null){plan.reason='selectionUnknown';return result();}
    /** @type {import('../contracts/inventory-transaction.js').EquipmentAccess} */const access=Object.freeze({slot:index,armor:name!=='main'&&name!=='off',
      current:()=>domain===current&&current.inventoryPort.selection===port&&(name!=='main'||port.read()===selected)&&mode()!==3,
      mayPlace:stack=>canWear(name,stack),mayTake:stack=>removal(name,stack)===null});
    for(const step of plan.steps){
      try {
        const fresh=inventorySnapshot();
        if(!access.current()||fresh.windowId!==before.windowId||fresh.generation!==before.generation||
          !sameInventoryStackState(inventoryStackState(fresh.slots[step.from]),step.source)||!sameInventoryStackState(inventoryStackState(fresh.slots[step.to]),step.target)){
          plan.reason='equipmentChanged';break;
        }
      }catch{plan.reason='equipmentChanged';break;}
      try {
        const moved=step.kind==='swap'?await runInventoryAction('swap',{from:step.from,to:step.to},context,access):
          await runInventoryAction('transfer',{from:step.from,to:step.to,count:step.count},context,access);
        executed.push({step,result:moved});
        if(moved.status!=='completed')break;
      }catch(error){plan.reason=error instanceof ActionQueueError&&error.code==='actionUnavailable'?'equipmentControlUnavailable':'equipmentEffectUnknown';break;}
    }
    return result();
  }
  function inventorySnapshot(){
    if(!domain)throw new Error('当前没有库存连接。');
    const window=domain.inventoryPort.window();if(!window)throw new Error('当前没有窗口状态。');
    return inventoryTransactionSnapshot(domain.inventoryPort.snapshot(),window);
  }
  const inventoryTransactions=createInventoryTransactions({snapshot:inventorySnapshot,
    validate:(context,lease)=>controls.controlPort.validateLease(lease,context,['window','hand']),sendClick:inventoryTransport.sendClick,
    recovery:{prepare:inventoryTransport.prepareReturn,prepareSwap:inventoryTransport.prepareSwapReturn,validate:inventoryTransport.validateReturn,
      send:inventoryTransport.sendReturn,release:inventoryTransport.releaseReturn}});
  /** @type {WeakMap<object,{progress:import('../contracts/inventory-transaction.js').InventoryRecoveryProgress|null}>} */const inventoryResults=new WeakMap();
  /** @param {readonly import('../contracts/inventory-transaction.js').InventoryClickResult[]} clicks */
  function confirmInventoryClicks(clicks){
    for(const click of clicks){
      if(click.status!=='confirmed'||!click.effectRef||!click.after)continue;
      const evidenceRef=Object.freeze({});
      inventoryEvidence.set(evidenceRef,{effectRef:click.effectRef,change:Object.freeze({objectRef:'inventory',stateRevision:click.after.lastSequence})});
      if(ledger.trustedPort.confirm(click.effectRef,evidenceRef).status!=='confirmed')throw new Error('库存效果未能确认。');
    }
  }
  /** @overload @param {'transfer'|'split'} kind @param {unknown} input @param {import('../contracts/kernel.js').ActionContext} context @param {import('../contracts/inventory-transaction.js').EquipmentAccess} [equipment] @returns {Promise<import('../contracts/inventory-transaction.js').InventoryMoveResult>} */
  /** @overload @param {'swap'} kind @param {unknown} input @param {import('../contracts/kernel.js').ActionContext} context @param {import('../contracts/inventory-transaction.js').EquipmentAccess} [equipment] @returns {Promise<import('../contracts/inventory-transaction.js').InventorySwapResult>} */
  /** @param {'transfer'|'split'|'swap'} kind @param {unknown} input @param {import('../contracts/kernel.js').ActionContext} context @param {import('../contracts/inventory-transaction.js').EquipmentAccess} [equipment] */
  async function runInventoryAction(kind,input,context,equipment){
    if (windowBeingClosed !== null) throw new ActionQueueError('actionUnavailable','目标窗口正在关闭。');
    const acquired=controls.controlPort.acquire(equipment?['window','hand','equipment']:['window','hand'],context);
    if(acquired.status!=='granted'){
      if(equipment)throw new ActionQueueError('actionUnavailable','当前装备控制已被占用。');
      throw new Error('当前库存控制资源不可用。');
    }
    const lease=acquired.lease;inventoryOwners.set(context.operationRef,context);
    /** @type {(value?:void)=>void} */let finished=()=>{};
    const settled=new Promise(/** @param {(value?:void)=>void} resolve */resolve=>{finished=resolve;});
    /** @type {object|null} */let recoveryClaim=null;
    const resultState={progress:/** @type {import('../contracts/inventory-transaction.js').InventoryRecoveryProgress|null} */(null)};
    try {
      operations.register(context,async cleanup=>{
        inventoryTransactions.invalidate('operationClosed');
        try {
          await settled;
          if(recoveryClaim){
            const recovered=await inventoryTransactions.recover(recoveryClaim,cleanup);
            confirmInventoryClicks(recovered.clicks);
            resultState.progress=recovered.progress??null;
            if(recovered.status!=='settled')throw new Error('库存操作结束时光标归还未完成。');
          }
        } finally {controls.controlPort.release(lease,context);inventoryOwners.delete(context.operationRef);}
      });
    } catch(error) {
      controls.controlPort.release(lease,context);inventoryOwners.delete(context.operationRef);throw error;
    }
    try {
      const preparation=kind==='swap'?inventoryTransactions.prepareSwapRecovery(input,context,lease,equipment):inventoryTransactions.prepareRecovery(input,context,lease,equipment);
      if(preparation.status==='notSent')return preparation.result;
      recoveryClaim=preparation.claim;
      const result=await (kind==='swap'?inventoryTransactions.swapStacks(input,context,lease):
        kind==='split'?inventoryTransactions.splitStack(input,context,lease):inventoryTransactions.moveStack(input,context,lease));
      confirmInventoryClicks(result.clicks);
      inventoryResults.set(result,resultState);
      const finishedRecovery=inventoryTransactions.finishRecovery(recoveryClaim,context);
      if(finishedRecovery.status==='settled'){
        resultState.progress=finishedRecovery.progress??null;
        controls.controlPort.release(lease,context);inventoryOwners.delete(context.operationRef);
      }
      return result;
    } catch(error) {
      if(equipment&&!recoveryClaim)throw new ActionQueueError('actionUnavailable','装备事务的发送前条件已改变。');
      throw error;
    } finally {finished();}
  }
  /** @param {string} ref @param {import('../contracts/kernel.js').ActionContext} context
   * @param {import('../contracts/kernel.js').ControlLease} lease @param {()=>boolean} current */
  function closeInventoryWithLease(ref,context,lease,current){
    return closeWithEmptyCursor({current,snapshot:inventorySnapshot,
      takeInput:(slot,before,canTake)=>inventoryTransactions.takeCraftingInput(slot,context,lease,before,canTake),
      click:(slot,before)=>inventoryTransactions.click({slot,button:0},context,lease,before),
      confirm:click=>confirmInventoryClicks([click]),send:()=>inventoryTransport.sendWindowClose(ref,context,lease)});
  }
  /** @type {Parameters<typeof createCraftingControl>[0] & Parameters<typeof createFurnaceControl>[0]} */
  const workstationPorts={getDomain:()=>domain,transactions:inventoryTransactions,
    valid:(context,lease)=>!closing && windowBeingClosed===null && contexts.validate(context).valid &&
      controls.controlPort.validateLease(lease,context,['hand','view','window']).valid,
    open:interactWithLease,confirm:click=>confirmInventoryClicks([click]),
    close:(ref,context,lease)=>closeInventoryWithLease(ref,context,lease,()=>!closing && windowBeingClosed===null &&
      contexts.validate(context).valid && domain?.inventoryPort.window()?.window?.windowRef===ref)};
  const craftingControl=createCraftingControl(workstationPorts);
  const furnaceControl=createFurnaceControl(workstationPorts);
  /** @param {string|undefined} requested @param {AbortSignal} signal */
  async function closeWindow(requested, signal) {
    const access = domain?.inventoryPort, opened = access?.window()?.window;
    if (!opened || !access) return requested === undefined ? windowCloseResult('not_applicable', true, false, 0, null) :
      windowCloseResult('unmet', false, false, 0, '指定的窗口已经失效。');
    if (requested !== undefined && requested !== opened.windowRef) return windowCloseResult('unmet', false, false, 0, '指定的窗口已被替换。');
    if (windowBeingClosed !== null) return windowCloseResult('unmet', false, false, 0, '角色已有正在处理的关窗请求。');
    const reference = opened.windowRef;
    const context = contexts.beginOperation({ botRef: name, permissions: ['window'] }, config.scheduler.cleanupTimeoutMs);
    /** @type {import('../contracts/kernel.js').ControlLease|null} */ let lease = null;
    const abort = () => contexts.cancel(context.operationRef, 'cancelled');
    const current = () => !closing && !context.signal.aborted && clock.nowMonoMs() < context.deadlineMonoMs &&
      domain?.inventoryPort === access && access.window()?.window?.windowRef === reference;
    windowBeingClosed = reference;
    signal.addEventListener('abort', abort, { once: true });
    try {
      if (signal.aborted) abort();
      if (!current()) return windowCloseResult('unmet', false, false, 0, '窗口或请求已失效。');
      for (const held of controls.inspect().leases) {
        if (!held.resources.includes('window')) continue;
        const owner = inventoryOwners.get(held.ownerOperationRef);
        if (!owner) continue;
        contexts.cancel(owner.operationRef, 'windowClosing');
        const cleanup = await operations.settle(owner);
        if (cleanup.status !== 'settled' || cleanup.unknownEffects === null || cleanup.unknownEffects.length) {
          session.isolate('windowTransactionUnconfirmed');
          return windowCloseResult('unknown', null, false, 0, '原窗口事务尚未确认，已停止关闭。');
        }
      }
      if (!current()) return windowCloseResult('unmet', false, false, 0, '原窗口已改变。');
      const acquired = controls.controlPort.acquire(['window','hand'], context);
      if (acquired.status !== 'granted') return windowCloseResult('unmet', false, false, 0, '当前窗口或手部控制仍被占用。');
      lease = acquired.lease;
      if (!inventoryTransactions.readyToClose()) {
        session.isolate('windowTransactionUnconfirmed');
        return windowCloseResult('unknown', null, false, 0, '原库存效果未确认，已停止关闭。');
      }
      const result = await closeInventoryWithLease(reference,context,acquired.lease,current);
      if (result.outcome === 'unknown') session.isolate('windowCloseUnconfirmed');
      return result;
    } finally {
      signal.removeEventListener('abort', abort);
      if (lease) controls.controlPort.release(lease, context);
      contexts.retire(context.operationRef);
      if (windowBeingClosed === reference) windowBeingClosed = null;
    }
  }
  const unsubscribe = session.subscribeInvalidation((state, reason) => {
    physicsContexts.invalidate();
    playerInput.invalidate();
    motionSamples.invalidate();
    for (const direct of [...directMotionControllers]) direct.abort(reason);
    blockWork.invalidate(reason);inventoryTransactions.invalidate(reason);controls.safetyPort.invalidate();contexts.invalidateAll(reason);craftingControl.observe();furnaceControl.observe();queue.invalidate(reason);
  });
  clientTick=createRuntimeTick({clock,isCurrent:()=>!closing&&domain!==null&&session.inspect().state==='ready',
    tick:scheduledMonoMs=>{
      const current=domain,activePhysics=physicsOwner;
      if(!current||!activePhysics)return;
      const frame=physicsContexts.beginFrame(50);
      /** @type {import('../contracts/player-physics.js').PlayerPhysicsTickResult|null} */let tickResult=null;
      /** @type {Promise<Readonly<{status:'sent'|'dropped',reason?:string,packets?:number}>>|null} */let sendPromise=null;
      try {
        current.worldPort.tickBorder();
        current.entityPort.tickClient(frame);
        tickResult=activePhysics.tick(frame,scheduledMonoMs);
        if(tickResult.motionToken){
          const port=gameConnection?.motionPort;
          sendPromise=port?port.send(tickResult.motionToken).catch(()=>Object.freeze({status:/** @type {const} */('dropped'),reason:'sendFailed'})):
            Promise.resolve(Object.freeze({status:/** @type {const} */('dropped'),reason:'notReady'}));
        }
        blockWork.tick(current,tickResult.step?.status==='applied'?tickResult.step.onGround:null,tickResult.reason==='notDue');
        current.playerPort.tickEffects();
      } finally {physicsContexts.finishFrame(frame);}
      if(tickResult){
        const notification=Object.freeze({result:tickResult,sendPromise});
        for(const listener of [...tickListeners]){try{listener(notification);}catch{}}
      }
    },onFailure:()=>session.isolate('clientTickFailed')});
  const observations = createPlayerObservations({ domain: { inspect: () => domain?.inspect() ?? { disposed: closing, player: null, inventory: null, world: null } },readItemName });
  const actionAuthorization = Object.freeze({ botRef: name, permissions: Object.freeze(['observe','window','equipment','motion','view','interact','dig','place']) });
  const motionZeroKeys = Object.freeze({ forward: false, back: false, left: false, right: false, jump: false, sprint: false, sneak: false });
  const motionViewScope = Object.freeze({ botRef: name, permissions: Object.freeze(['view']) });
  /** @param {readonly ('motion'|'view')[]} resources */
  function motionScope(resources) { return Object.freeze({ botRef: name, permissions: Object.freeze([...resources]) }); }
  /** @param {{yaw?:number,pitch?:number,x?:number,y?:number,z?:number}} input @param {AbortSignal} signal @param {{context:import('../contracts/kernel.js').ActionContext,lease:import('../contracts/kernel.js').ControlLease}} [owner] */
  async function orientMotion(input, signal, owner) {
    if (closing || !domain || session.inspect().state !== 'ready' || session.inspect().isolated) throw new MotionControlError('sessionNotReady', '角色尚未完成游戏状态同步。');
    if (signal.aborted) throw new MotionControlError('cancelled', '调用已经取消。');
    const snap = domain.playerPort.snapshot(), pos = snap.position.position;
    if (!snap.coverage.player || !snap.position.replyCompleted || pos.x === null || pos.y === null || pos.z === null || pos.yaw === null || pos.pitch === null) {
      throw new MotionControlError('observationUnavailable', '当前玩家位置或视角尚未同步。');
    }
    let targetYaw, targetPitch;
    if (typeof input.yaw === 'number' && typeof input.pitch === 'number') {
      targetYaw = Math.fround(input.yaw);
      targetPitch = Math.fround(Math.max(-90, Math.min(90, input.pitch)));
    } else if (typeof input.x === 'number' && typeof input.y === 'number' && typeof input.z === 'number') {
      const eye = snap.body.eyePosition ?? { x: pos.x, y: pos.y + snap.body.dimensions.eyeHeight, z: pos.z };
      const dx = input.x - eye.x, dy = input.y - eye.y, dz = input.z - eye.z, horiz = Math.hypot(dx, dz);
      if (horiz < 1e-7 && Math.abs(dy) < 1e-7) {
        return Object.freeze({ outcome: /** @type {const} */ ('unmet'), data: Object.freeze({ yaw: Math.fround(pos.yaw), pitch: Math.fround(pos.pitch), sentToServer: false, message: '目标位置与当前视线重合，无法确定转向。' }) });
      }
      targetYaw = Math.fround(Math.atan2(-dx, dz) * 180 / Math.PI);
      targetPitch = Math.fround(Math.atan2(-dy, horiz) * 180 / Math.PI);
    } else throw new MotionControlError('invalidParameters', '转向参数必须提供偏航/俯仰或完整坐标。');

    const budgetMs = config.control.maxInputDurationMs;
    const ctx = owner?.context ?? contexts.beginOperation(motionViewScope, budgetMs + 50);
    /** @type {import('../contracts/kernel.js').ControlLease|null} */ let lease = null;
    /** @type {() => void} */ let cancelTimer = () => {};
    /** @type {(notification:any)=>void} */ let listener = () => {};
    let listenerAdded = false;
    let finishWait = /** @type {(reason:'written'|'stopped'|'cancelled'|'timeout'|'unknown')=>void} */ (() => {});
    let stopReason = '';
    const directEntry = { context: ctx, abort: (/** @type {string} */ reason) => { stopReason = reason; contexts.cancel(ctx.operationRef, reason); finishWait('stopped'); } };
    const onAbort = () => { if(!owner)contexts.cancel(ctx.operationRef, 'cancelled'); finishWait('cancelled'); };
    const receipts = createMotionReceipts();
    const target = Object.freeze({ yaw: targetYaw, pitch: targetPitch });
    /** @param {{yaw:number|null,pitch:number|null}|null} v */
    const matched = v => v?.yaw != null && (v.yaw - target.yaw) % 360 === 0 && v.pitch === target.pitch;
    let unloaded = false;
    try {
      const acquired = owner ? {status:/** @type {const} */('granted'),lease:owner.lease} : controls.controlPort.acquire(['view'], ctx);
      if (acquired.status !== 'granted') throw new MotionControlError('actionUnavailable', '当前视角控制已被其他操作占用。');
      lease = acquired.lease;
      const viewLease = acquired.lease;
      const baseline = snap.position.source === 'correction' ? pos : motionSamples.inspect().lastSent;
      if (!motionSamples.inspect().uncertain && matched(baseline) && matched(pos)) {
        return Object.freeze({ outcome: /** @type {const} */ ('achieved'), data: Object.freeze({ yaw: pos.yaw, pitch: pos.pitch, sentToServer: false, message: null }) });
      }
      if(!owner)directMotionControllers.add(directEntry);
      const applied = controls.controlPort.applyFor(lease, { keys: motionZeroKeys, view: target, frameRevision: ++motionFrameRevision }, budgetMs, ctx);
      if (applied.status !== 'accepted') throw new MotionControlError('actionUnavailable', '当前视角输入无法应用。');
      const waitReason = await new Promise(/** @param {(reason:'written'|'stopped'|'cancelled'|'timeout'|'unknown')=>void} resolve */ resolve => {
        finishWait = resolve;
        listener = (/** @type {MotionTick} */ note) => {
          if (note.result.status === 'skipped') { unloaded ||= note.result.reason === 'unloaded'; return; }
          if (!playerInput.contributed(note.result.inputFrame, viewLease, 'view')) return;
          void receipts.observe(note.sendPromise, 'view').then(() => {
            const state = motionSamples.inspect();
            if (state.uncertain || receipts.uncertain()) resolve('unknown');
            else if (matched(state.lastSent)) resolve('written');
          });
        };
        tickListeners.add(listener); listenerAdded = true;
        cancelTimer = clock.scheduleAt(applied.validUntilMonoMs, () => resolve('timeout'));
        signal.addEventListener('abort', onAbort, { once: true });
        if (signal.aborted) onAbort();
      });
      if (listenerAdded) { tickListeners.delete(listener); listenerAdded = false; }
      cancelTimer();
      await receipts.settle();
      if (waitReason === 'cancelled') throw new MotionControlError('cancelled', '转向调用已取消。', receipts.sent() || receipts.uncertain());
      const state = motionSamples.inspect();
      const final = state.lastSent ?? pos;
      const unknown = state.uncertain || receipts.uncertain();
      const outcome = unknown ? /** @type {const} */ ('unknown') : waitReason === 'written' && matched(final) ?
        /** @type {const} */ ('achieved') : /** @type {const} */ ('unmet');
      const message = unknown ? '转向包发送结果未确认，请先查询角色状态。' : outcome === 'achieved' ? null :
        waitReason === 'stopped' && stopReason === 'positionCorrection' ? '服务器校正了位置，本次转向已中断。' :
        waitReason === 'stopped' ? '转向已停止。' : unloaded ? '邻近区块仍在同步，尚未完成转向。' : '控制期限内未完成目标转向。';
      return Object.freeze({ outcome, data: Object.freeze({ yaw: final.yaw, pitch: final.pitch, sentToServer: receipts.sent(), message }) });
    } finally {
      signal.removeEventListener('abort', onAbort);
      if (listenerAdded) tickListeners.delete(listener);
      cancelTimer();
      directMotionControllers.delete(directEntry);
      if(!owner){if(lease)controls.controlPort.release(lease,ctx);contexts.retire(ctx.operationRef);}
    }
  }

  /** @param {{forward?:boolean,back?:boolean,left?:boolean,right?:boolean,jump?:boolean,sprint?:boolean,sneak?:boolean,yaw?:number,pitch?:number,durationMs:number}} args @param {AbortSignal} signal */
  async function inputMotion(args, signal) {
    if (closing || !domain || session.inspect().state !== 'ready' || session.inspect().isolated) throw new MotionControlError('sessionNotReady', '角色尚未完成游戏状态同步。');
    if (!Number.isInteger(args.durationMs) || args.durationMs < 1 || args.durationMs > config.control.maxInputDurationMs) {
      throw new MotionControlError('invalidParameters', '控制输入时长超出允许范围（1至' + config.control.maxInputDurationMs + '毫秒）。');
    }
    if (signal.aborted) throw new MotionControlError('cancelled', '调用已经取消。');
    const keys = Object.freeze({ forward: Boolean(args.forward), back: Boolean(args.back), left: Boolean(args.left), right: Boolean(args.right), jump: Boolean(args.jump), sprint: Boolean(args.sprint), sneak: Boolean(args.sneak) });
    const needsMotion = Object.values(keys).some(Boolean), needsView = args.yaw !== undefined || args.pitch !== undefined;
    if (!needsMotion && !needsView) throw new MotionControlError('invalidParameters', '方向控制至少需要一个启用的移动键或视角目标。');
    const startSnap = domain.playerPort.snapshot(), rawStart = startSnap.position.position;
    if (!startSnap.coverage.player || !startSnap.position.replyCompleted || [rawStart.x, rawStart.y, rawStart.z, rawStart.yaw, rawStart.pitch].some(v => typeof v !== 'number' || !Number.isFinite(v))) {
      throw new MotionControlError('observationUnavailable', '当前玩家位置尚未同步。');
    }
    const startPosition = Object.freeze({ x: /** @type {number} */ (rawStart.x), y: /** @type {number} */ (rawStart.y), z: /** @type {number} */ (rawStart.z), yaw: Math.fround(/** @type {number} */ (rawStart.yaw)), pitch: Math.fround(/** @type {number} */ (rawStart.pitch)) });
    const view = needsView ? Object.freeze({ yaw: Math.fround(args.yaw ?? startPosition.yaw), pitch: Math.fround(Math.max(-90, Math.min(90, args.pitch ?? startPosition.pitch))) }) : null;
    /** @type {('motion'|'view')[]} */ const resources = [];
    if (needsMotion) resources.push('motion');
    if (needsView) resources.push('view');

    const ctx = contexts.beginOperation(motionScope(resources), args.durationMs + 50);
    /** @type {import('../contracts/kernel.js').ControlLease|null} */ let lease = null;
    /** @type {() => void} */ let cancelTimer = () => {};
    /** @type {(notification:any)=>void} */ let listener = () => {};
    let listenerAdded = false;
    let finishWait = /** @type {(reason:'done'|'stopped'|'cancelled')=>void} */ (() => {});
    const directEntry = { context: ctx, abort: (/** @type {string} */ reason) => { contexts.cancel(ctx.operationRef, reason); finishWait('stopped'); } };
    const startMono = clock.nowMonoMs();
    const receipts = createMotionReceipts();
    const progress = createMotionInputProgress(startPosition);
    try {
      const acquired = controls.controlPort.acquire(resources, ctx);
      if (acquired.status !== 'granted') throw new MotionControlError('actionUnavailable', '当前控制资源正由其他操作占用。');
      lease = acquired.lease;
      directMotionControllers.add(directEntry);
      const applied = controls.controlPort.applyFor(lease, { keys, view, frameRevision: ++motionFrameRevision }, args.durationMs, ctx);
      if (applied.status !== 'accepted') throw new MotionControlError('actionUnavailable', '当前方向输入无法应用。');
      const inputLease = acquired.lease;
      const onAbort = () => { contexts.cancel(ctx.operationRef, 'cancelled'); finishWait('cancelled'); };
      signal.addEventListener('abort', onAbort, { once: true });
      const waitReason = await new Promise(/** @param {(reason:'done'|'stopped'|'cancelled')=>void} resolve */ resolve => {
        finishWait = resolve;
        listener = (/** @type {MotionTick} */ note) => {
          const motion = note.result.status === 'stepped' && needsMotion && playerInput.contributed(note.result.inputFrame, inputLease, 'motion');
          const look = needsView && playerInput.contributed(note.result.inputFrame, inputLease, 'view');
          if (needsMotion && !motion && (note.result.status === 'oriented' || note.result.reason === 'unloaded') &&
              playerInput.contributed(note.result.inputFrame ?? playerInput.read(), inputLease, 'motion')) progress.missMovement();
          if (!motion && !look) return;
          progress.consume(note.result);
          void receipts.observe(note.sendPromise, motion && look ? 'both' : motion ? 'motion' : 'view');
        };
        tickListeners.add(listener); listenerAdded = true;
        cancelTimer = clock.scheduleAt(applied.validUntilMonoMs, () => resolve('done'));
        if (signal.aborted) resolve('cancelled');
      });
      signal.removeEventListener('abort', onAbort);
      if (listenerAdded) { tickListeners.delete(listener); listenerAdded = false; }
      cancelTimer(); cancelTimer = () => {};
      if (lease) { controls.controlPort.release(lease, ctx); lease = null; }
      await receipts.settle();
      if (waitReason === 'cancelled') throw new MotionControlError('cancelled', '方向控制已取消。', receipts.sent() || receipts.uncertain());
      const lastSent = motionSamples.inspect().lastSent;
      const { ticksStepped, missingMovement, physical, latest, endPosition } = progress.snapshot(lastSent);
      const displacement = Object.freeze({ x: endPosition.x - startPosition.x, y: endPosition.y - startPosition.y, z: endPosition.z - startPosition.z });
      const elapsedMs = Math.min(args.durationMs, Math.max(0, Math.round(clock.nowMonoMs() - startMono)));
      const uncertain = receipts.uncertain() || motionSamples.inspect().uncertain;
      const stopped = waitReason === 'stopped';
      const viewApplied = latest?.status === 'oriented' && view !== null && lastSent !== null &&
        lastSent.yaw === view.yaw && lastSent.pitch === view.pitch;
      /** @type {'achieved'|'partial'|'unmet'|'unknown'} */ let outcome = 'achieved';
      let message = null;
      if (uncertain) {
        outcome = 'unknown'; message = '方向控制包发送结果未确认，请先查询角色状态。';
      } else if (receipts.dropped()) {
        outcome = receipts.sent() ? 'partial' : 'unmet'; message = '有移动包未送达，输入已释放。';
      } else if (ticksStepped === 0 && !viewApplied) {
        outcome = 'unmet'; message = stopped ? '方向控制在步进前已被停止。' : '控制期限内没有可用的运动帧。';
      } else if (missingMovement) {
        outcome = 'partial'; message = '邻近区块尚未同步，部分移动输入未执行。';
      } else if (stopped) {
        outcome = 'partial'; message = '方向控制已停止，输入已释放。';
      }
      return Object.freeze({ outcome, data: Object.freeze({
        durationMs: args.durationMs, elapsedMs, ticksStepped, startPosition, endPosition, displacement,
        onGround: physical?.step?.onGround ?? null, sprinting: latest?.sprinting ?? false, sneaking: latest?.sneaking ?? false,
        pose: latest?.pose ?? startSnap.body.pose, inputReleased: true, sentToServer: receipts.sent(), message
      }) });
    } finally {
      if (listenerAdded) tickListeners.delete(listener);
      cancelTimer();
      directMotionControllers.delete(directEntry);
      if (lease) controls.controlPort.release(lease, ctx);
      contexts.retire(ctx.operationRef);
    }
  }

  /** @param {{forward?:boolean,sprint?:boolean}} args @param {import('../contracts/kernel.js').ActionContext} context */
  async function jumpMotion(args, context) {
    if (closing || !domain || session.inspect().state !== 'ready' || session.inspect().isolated) throw new ActionQueueError('sessionNotReady', '角色尚未完成游戏状态同步。');
    const startSnap = domain.playerPort.snapshot(), rawStart = startSnap.position.position;
    if (!startSnap.coverage.player || !startSnap.position.replyCompleted || [rawStart.x, rawStart.y, rawStart.z].some(v => typeof v !== 'number' || !Number.isFinite(v))) {
      throw new ActionQueueError('positionUnavailable', '当前玩家位置尚未同步，无法执行跳跃。');
    }
    const startX = /** @type {number} */ (rawStart.x), startY = /** @type {number} */ (rawStart.y), startZ = /** @type {number} */ (rawStart.z);
    const acquired = controls.controlPort.acquire(['motion'], context);
    if (acquired.status !== 'granted') throw new ActionQueueError(('reason' in acquired ? acquired.reason : null) ?? 'actionUnavailable', '当前移动控制资源正被占用。');
    const lease = acquired.lease;
    motionOwners.set(context.operationRef, context);
    try {
      operations.register(context, async () => { controls.controlPort.release(lease, context); motionOwners.delete(context.operationRef); });
    } catch (error) {
      controls.controlPort.release(lease, context); motionOwners.delete(context.operationRef); throw error;
    }

    const forward = Boolean(args.forward), sprint = Boolean(args.sprint);
    const pulseKeys = Object.freeze({ forward, back: false, left: false, right: false, jump: true, sprint, sneak: false });
    const afterKeys = Object.freeze({ forward, back: false, left: false, right: false, jump: false, sprint, sneak: false });
    let jumped = false, pulseEnded = false, tookOff = false, landed = false, interrupted = false;
    const receipts = createMotionReceipts();
    let peakY = startY, endX = startX, endY = startY, endZ = startZ;
    /** @type {() => void} */ let cancelPulse = () => {};
    /** @type {(notification:any)=>void} */ let listener = () => {};
    let listenerAdded = false;
    try {
      const applied = controls.controlPort.applyFor(lease, { keys: pulseKeys, view: null, frameRevision: ++motionFrameRevision }, Math.min(config.control.maxInputDurationMs, 200), context);
      if (applied.status !== 'accepted') return jumpMotionResult({ startY, peakY, endY, tookOff, landed, horizontalDisplacement: 0, sentToServer: false, uncertain: false, interrupted: false });
      const pulseDeadline = applied.validUntilMonoMs;

      /** @type {() => void} */ let onAbort = () => {};
      await new Promise(/** @param {(value?:void)=>void} resolve */ resolve => {
        let settledWait = false;
        const done = () => { if (!settledWait) { settledWait = true; resolve(); } };
        onAbort = () => { interrupted = true; done(); };
        context.signal.addEventListener('abort', onAbort, { once: true });
        listener = (/** @type {MotionTick} */ note) => {
          if (settledWait || note.result.status !== 'stepped' || !note.result.step?.position) return;
          const owned = playerInput.contributed(note.result.inputFrame, lease, 'motion');
          if (owned && note.result.jumped) jumped = true;
          const write = owned || jumped ? receipts.observe(note.sendPromise, 'motion') : null;
          const pos = note.result.step.position;
          endX = pos.x; endY = pos.y; endZ = pos.z;
          if (jumped) {
            peakY = Math.max(peakY, pos.y);
            if ((note.result.step.movement?.y ?? 0) > 1e-4 && note.result.step.onGround !== true) tookOff = true;
          }
          if (jumped && (!pulseEnded || forward) && write) {
            pulseEnded = true;
            void write.then(() => {
              if (settledWait || context.signal.aborted) return;
              controls.controlPort.applyFor(lease, { keys: afterKeys, view: null, frameRevision: ++motionFrameRevision }, config.control.maxInputDurationMs, context);
            });
          }
          if (tookOff && note.result.step.onGround === true) { landed = true; done(); return; }
          if (jumped && !tookOff && note.result.step.onGround === true) { done(); return; }
          if (!jumped && clock.nowMonoMs() >= pulseDeadline) { done(); }
        };
        tickListeners.add(listener); listenerAdded = true;
        cancelPulse = clock.scheduleAt(pulseDeadline, () => { if (!jumped) done(); });
        if (context.signal.aborted) { interrupted = true; done(); }
      });
      context.signal.removeEventListener('abort', onAbort);
      await receipts.settle();
      return jumpMotionResult({
        startY, peakY, endY, tookOff, landed,
        horizontalDisplacement: Math.hypot(endX - startX, endZ - startZ),
        sentToServer: receipts.sent(), uncertain: receipts.uncertain() || motionSamples.inspect().uncertain, dropped: receipts.dropped(), interrupted
      });
    } finally {
      if (listenerAdded) tickListeners.delete(listener);
      cancelPulse();
      controls.controlPort.release(lease, context);
      motionOwners.delete(context.operationRef);
    }
  }

  function stopMotion() {
    let stoppedDirectInput = false;
    for (const direct of [...directMotionControllers]) { stoppedDirectInput = true; direct.abort('stopped'); }
    for (const [operationRef] of [...motionOwners]) contexts.cancel(operationRef, 'stopped');
    return Object.freeze({ stoppedDirectInput });
  }
  /** @param {string} resourceRevision @param {AbortSignal} [signal] */
  function openViewer(resourceRevision, signal) {
    if (closing || !config.viewer.enabled || viewerStreams.size >= config.viewer.maxClientsPerBot) throw new Error('当前观看连接不可用。');
    const stream = createGameViewerStream({ capture: () => domain?.viewerPort.capture() ?? null, clock, resourceRevision, signal });
    viewerStreams.add(stream);
    return Object.freeze({ next: async () => {
      try { const result = await stream.next(); if (result.done) viewerStreams.delete(stream); return result; }
      catch (error) { viewerStreams.delete(stream); throw error; }
    }, close: async () => { try { await stream.close(); } finally { viewerStreams.delete(stream); } } });
  }
  function dispose() {
    if (disposal) return disposal;
    closing = true;
    /** @type {(value:Readonly<{status:'closed'|'failed',connections:number}>)=>void} */ let finish = () => {};
    disposal = new Promise(resolve => { finish = resolve; });
    let failed = false;
    try {clientTick?.dispose();} catch {failed=true;}
    try {physicsOwner?.dispose();} catch {failed=true;}
    try {motionSamples.dispose();} catch {failed=true;}
    try {physicsContexts.dispose();} catch {failed=true;}
    try {playerInput.dispose();} catch {failed=true;}
    try {for(const direct of [...directMotionControllers])direct.abort('runtimeClosing');tickListeners.clear();} catch {failed=true;}
    try {inventoryTransactions.dispose();} catch {failed=true;}
    try {if(controls.dispose().status!=='released')failed=true;} catch {failed=true;}
    try { contexts.invalidateAll('runtimeClosing'); queue.invalidate('runtimeClosing'); } catch { failed = true; }
    const work = Promise.allSettled([Promise.resolve().then(() => queue.dispose()), Promise.resolve().then(() => operations.dispose()), Promise.resolve().then(() => session.dispose()),
      ...[...viewerStreams].map(stream => stream.close())]);
    void work.then(results => {
      try {
        if (results.some(result => result.status === 'rejected')) failed = true;
        const sessionResult = results[2];
        if (sessionResult.status !== 'fulfilled' || sessionResult.value.status !== 'settled' || sessionResult.value.pending.length > 0 || sessionResult.value.issues.length > 0) failed = true;
        const operationResult = results[1];
        if (operationResult.status !== 'fulfilled' || operationResult.value.some(value => value.status !== 'settled')) failed = true;
        unsubscribe(); contexts.dispose();
        if (connections.size) failed = true;
        if (!failed) clock.dispose();
      } catch { failed = true; }
      if (failed) issue('runtimeCleanupIncomplete');
      finish(Object.freeze({ status: failed ? 'failed' : 'closed', connections: connections.size }));
    });
    return disposal;
  }
  const gameSession = Object.freeze({ ...session, connect: () => {
    requireLocalItemRules();
    return session.connect();
  }});
  return Object.freeze({ name, username, session:gameSession, queue, observations, actionAuthorization, blockActions:Object.freeze({interact:interactBlock,dig:blockWorkControl.dig,place:blockWorkControl.place}),
    workstationActions:Object.freeze({craft:/** @param {import('../contracts/player-application.js').CraftActionRequest} input @param {import('../contracts/kernel.js').ActionContext} context */
      (input,context)=>withWorkstationControls(context,lease=>craftingControl.craft(input,context,lease)),
      smelt:/** @param {import('../contracts/player-application.js').SmeltActionRequest} input @param {import('../contracts/kernel.js').ActionContext} context */
      (input,context)=>withWorkstationControls(context,lease=>furnaceControl.smelt(input,context,lease)),
      collect:/** @param {import('../contracts/player-application.js').CollectActionRequest} input @param {import('../contracts/kernel.js').ActionContext} context */
      (input,context)=>withWorkstationControls(context,lease=>furnaceControl.collect(input,context,lease))}), windowControl:Object.freeze({close:closeWindow}), inventoryActions:Object.freeze({
    currentWindowRef:()=>domain?.inventoryPort.window()?.window?.windowRef??null,
    equipment:changeEquipment,hotbar:selectHotbar,
    transfer:/** @param {unknown} input @param {import('../contracts/kernel.js').ActionContext} context */(input,context)=>runInventoryAction('transfer',input,context),
    split:/** @param {unknown} input @param {import('../contracts/kernel.js').ActionContext} context */(input,context)=>runInventoryAction('split',input,context),
    swap:/** @param {unknown} input @param {import('../contracts/kernel.js').ActionContext} context */(input,context)=>runInventoryAction('swap',input,context),
    readProgress:/** @param {object} result */result=>inventoryResults.get(result)?.progress??null
  }),motionControl:Object.freeze({
    maxInputDurationMs:config.control.maxInputDurationMs,
    orient:orientMotion,
    input:inputMotion,
    jump:jumpMotion,
    stopMotion
  }),eventConfiguration: config.events, viewer: Object.freeze({ open: openViewer }), dispose,
    inspect: () => Object.freeze({ closing, session: session.inspect(), connections: connections.size, queue: queue.inspect(), failureDiagnostic }) });
}
