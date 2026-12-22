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
import { readOrderedWriteAttempt } from '../adapters/minecraft/orderedPacketSender.js';
import { createMinecraftDomain } from '../adapters/minecraft/minecraftDomain.js';
import { createPacketBoundary } from '../adapters/minecraft/packetBoundary.js';
import { minecraftProtocolData } from '../adapters/minecraft/protocolData.js';
import { createNetworkItemSources } from '../adapters/minecraft/networkItemSources.js';
import { createPlayerObservations } from '../adapters/minecraft/playerObservation.js';
import { readBookPage } from '../adapters/minecraft/bookObservation.js';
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
import { createRuntimeTick, runClientFrame } from './runtimeTick.js';
import { createPhysicsContexts } from '../physics/physicsContext.js';
import { createPlayerControlInput } from '../physics/playerControlInput.js';
import { createControlArbiter } from '../scheduler/controlArbiter.js';
import { createInventoryTransactions } from '../inventory/inventoryTransactions.js';
import { closeWithEmptyCursor, windowCloseResult } from '../inventory/windowClosing.js';
import { inventoryTransactionSnapshot } from '../inventory/inventoryTransactionSnapshot.js';
import { classifyInventory } from '../inventory/classification.js';
import { planEquipment, equipmentIndex, equipmentTransactionSlot, canWear, removalReason } from '../inventory/equipment.js';
import { inventoryStackState, sameInventoryStackState } from '../inventory/inventoryItem.js';
import { equipmentActionResult } from '../application/inventoryActions.js';
import { createBuildControl } from './buildControl.js';
import { createIlluminationControl } from './illuminationControl.js';
import { placeDuringJump } from './buildJump.js';
import { gatherFeet } from './gatherTarget.js';
import { createBookControl } from './bookControl.js';
import { createBookTransport } from './bookTransport.js';
import { createFoodControl } from './foodSupply.js';
import { createGatherControl } from './gatherControl.js';
import { createPickupControl } from './pickupControl.js';
import { createMerchantControl } from './merchantControl.js';
import { createEntityCareControl } from './entityCareControl.js';
import { createLauncherControl } from './launcherControl.js';
import { createMeleeControl } from './meleeControl.js';
import { createMountControl } from './mountControl.js';
import { createDismountControl } from './dismountControl.js';
import { createWakeControl } from './wakeControl.js';
import { createChatControl } from './chatControl.js';
import { createInventoryActionTransport } from './inventoryActionTransport.js';
import { createBlockInteractionTransport, createBlockSequence } from './blockInteractionTransport.js';
import { createBlockWorkTransport } from './blockWorkTransport.js';
import { createItemUseTransport } from './itemUseTransport.js';
import { createSustainControl } from './sustainControl.js';
import { createDropControl } from './dropControl.js';
import { createEatingControl } from './eatingControl.js';
import { createBlockObservation } from './blockObservation.js';
import { createNotificationObservation } from './notificationObservation.js';
import { createLightingObservation, createRegionObservation } from './regionObservation.js';
import { createBuildPreview } from '../perception/buildPreview.js';
import { createBlockScan } from './blockScan.js';
import { createEntityObservation } from './entityObservation.js';
import { createRedstoneObservation } from './redstoneObservation.js';
import { createInteractionObservation } from './interactionObservation.js';
import { createWalkingPreview } from './walkingPreview.js';
import { createFollowControl } from './followControl.js';
import { createPatrolControl } from './patrolControl.js';
import { createFleeControl } from './fleeControl.js';
import { createFishingControl } from './fishingControl.js';
import { createPearlControl } from './pearlControl.js';
import { createPortalControl } from './portalControl.js';
import { createRailNavigation, passengerSeat } from './railNavigation.js';
import { createHorseNavigation, createCamelNavigation } from './horseNavigation.js';
import { createBoatNavigation } from './boatControl.js';
import { createWalkingControl, walkingPolicy } from './walkingControl.js';
import { createBlockApproach } from './blockApproach.js';
import { createWindowSession } from './windowSession.js';
import { createWindowCleanup } from './windowCleanup.js';
import { createContainerArrangement } from './containerArrangement.js';
import { withAnchorHand } from './anchorHand.js';
import { createTreatmentControl } from './treatmentControl.js';
import { createRestApproach } from './restApproach.js';
import { initialRest, restResult } from '../contracts/rest.js';
import { withRedstoneHand } from './redstoneHand.js';
import { createRecipeQuery } from '../rules/recipeQuery.js';
import { createArrangementControl } from './arrangementControl.js';
import { createBlockWorkControl } from './blockWorkControl.js';
import { createFurnaceControl } from './furnaceControl.js';
import { createCrafterControl } from './crafterControl.js';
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
/** @typedef {import('../contracts/kernel.js').ActionContext} HandContext */
/** @typedef {(lease:import('../contracts/kernel.js').ControlLease)=>Promise<import('../contracts/action-result.js').ActionResult>} HandInteraction */

/** 暂换手部后才申请视角。仅在交互回调尚未开始时，申请冲突才是可归还原物品的未发送证据。
 * @param {(context:HandContext,run:HandInteraction)=>ReturnType<HandInteraction>} controls
 * @param {HandContext} context @param {HandInteraction} run */
export async function withPreparedHandControls(controls,context,run){
  let entered=false;
  try{
    return await controls(context,lease=>{
      entered=true;
      return run(lease);
    });
  }catch(error){
    if(entered||!(error instanceof ActionQueueError)||error.code!=='actionUnavailable')throw error;
    throw new ActionQueueError('handControlUnavailable',error.message,'rejected');
  }
}

const heldLauncherResources=Object.freeze(/** @type {const} */(['hand','window','itemUse','equipment']));

/** 收弓的切槽、等待停用和临时换装归还共用一份租约。按资源子集重新申请会替换原租约。
 * @param {ReturnType<typeof createControlArbiter>['controlPort']} controls
 * @param {Map<string,HandContext>} owners */
export function createEquipmentControls(controls,owners){
  /** @type {{context:HandContext,lease:import('../contracts/kernel.js').ControlLease}|null} */
  let returning=null;
  /** @param {HandContext} context @param {readonly import('../contracts/kernel.js').ControlResource[]} resources */
  function acquire(context,resources){
    if(returning?.context.operationRef===context.operationRef){
      if(returning.context!==context||!controls.validateLease(returning.lease,context,resources).valid)return null;
      return {lease:returning.lease,release:()=>{}};
    }
    const acquired=controls.acquire(resources,context);
    if(acquired.status!=='granted')return null;
    const {lease}=acquired;
    owners.set(context.operationRef,context);
    let released=false;
    return {lease,release(){
      if(released)return;
      released=true;
      controls.release(lease,context);owners.delete(context.operationRef);
    }};
  }
  /** @param {HandContext} context @param {()=>Promise<boolean>} stop */
  async function stopLauncher(context,stop){
    if(returning)return false;
    const access=acquire(context,heldLauncherResources);
    if(!access)return false;
    returning={context,lease:access.lease};
    try{return await stop();}
    finally{returning=null;access.release();}
  }
  return Object.freeze({acquire,stopLauncher});
}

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
  const filterGameText=false;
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
          clientSettings: { locale: 'zh_cn', viewDistance: 8, chatFlags: 0, chatColors: true, skinParts: 127, mainHand: 1, enableTextFiltering: filterGameText, enableServerListing: true },
          getSessionSnapshot: () => session.inspect(),
          createBoundary: (state, direction) => createPacketBoundary({ state, direction, data: minecraftProtocolData, slotSources: source }),
          createDomain: options => {
            ownedDomain = createMinecraftDomain({ ...options, clock, wireSources: source,
              createPlayer: createPlayerEntity, createInventory: createPlayerInventory, createWindowInventory,
              itemDefaults: builtinItemDefaults, readItemName, onMerchantOffers:(book,sequence)=>merchant.received(ownedDomain,book,sequence),
              onInventoryChange:()=>{merchant.observe(ownedDomain);books.observe(ownedDomain);pickup.observe(ownedDomain);gather.observe(ownedDomain);windowSession.observe();containerArrangement.observe();crafter.observe();inventoryTransactions.observe();drop.observe(ownedDomain);arrangement.observe();treatment.observeWindow(ownedDomain);blockInteraction.observeWindow(ownedDomain);blockWork.observeInventory(ownedDomain);eating.observe(ownedDomain);pearl.observe(ownedDomain);fishing.observe(ownedDomain);entityCare.observe(ownedDomain);melee.observe(ownedDomain);launcher.observe(ownedDomain);craftingControl.observe();furnaceControl.observe();},
              onPassengerChange:()=>mount.observe(ownedDomain),
              onSpawn:(id,sequence)=>{gather.spawn(ownedDomain,id,sequence);pearl.spawn(ownedDomain,id,sequence);fishing.spawn(ownedDomain,id,sequence);
                entityCare.spawn(ownedDomain,id,sequence);melee.observe(ownedDomain,id);launcher.spawn(ownedDomain,id,sequence);},
              onDamage:event=>{melee.damage(ownedDomain,event);launcher.damage(ownedDomain,event);},
              onEntityStatus:(id,status,sequence)=>{
                if(status===3||status===35){
                  melee.status(ownedDomain,id,status,sequence);launcher.status(ownedDomain,id,status,sequence);
                }
                else entityCare.event(ownedDomain,id,status,sequence);
              },
              onEntityMetadata:id=>{fishing.metadata(ownedDomain,id);entityCare.observe(ownedDomain,id);melee.observe(ownedDomain,id);launcher.observe(ownedDomain);},
              onRemoved:(ids,sequence)=>{pearl.remove(ownedDomain,ids,sequence);fishing.remove(ownedDomain,ids,sequence);entityCare.remove(ownedDomain,ids);entityCare.observe(ownedDomain);melee.removed(ownedDomain,ids);launcher.removed(ownedDomain,ids);},
              onItemCooldown:(id,ticks)=>{
                if(id===993)pearl.cooldown(ownedDomain,ticks);
                if(id===1162)eating.shieldCooldown(ownedDomain,ticks);
              },
              onPickup:event=>{pickup.observe(ownedDomain,event);gather.observe(ownedDomain,event);fishing.observe(ownedDomain,event);},
              onItemUseEvent:completedAt=>eating.observe(ownedDomain,completedAt),
              onEatingChange:()=>{eating.observe(ownedDomain);launcher.observe(ownedDomain);drop.observe(ownedDomain);arrangement.observe();treatment.observeWindow(ownedDomain);blockInteraction.observeWindow(ownedDomain);},
              onBlockAck:sequence=>{blockInteraction.acknowledge(ownedDomain,sequence);blockWork.acknowledge(ownedDomain,sequence);treatment.acknowledge(ownedDomain,sequence);eating.acknowledge(ownedDomain,sequence);},
              onBlockChanges:(changes,sequence)=>{building.observeBlocks(ownedDomain,changes,sequence);gather.observeBlocks(ownedDomain,changes);windowSession.observeBlocks(ownedDomain,changes);blockApproach.observeBlocks(ownedDomain,changes);crafter.observeBlocks(ownedDomain,changes);portal.observeBlocks(ownedDomain,changes);blockWork.observeBlocks(ownedDomain,changes,sequence);treatment.observeBlocks(ownedDomain,changes,sequence);blockInteraction.observeBlocks(ownedDomain,changes,sequence);},
              onChangedBlocks:changes=>{if(ownedDomain===domain)notifications.blocks(changes);},
              onBlockColumn:(x,z)=>{building.observeColumn(ownedDomain,x,z);gather.observeColumn(ownedDomain,x,z);windowSession.observeColumn(ownedDomain,x,z);blockApproach.observeColumn(ownedDomain,x,z);crafter.observeColumn(ownedDomain,x,z);portal.observeColumn(ownedDomain,x,z);blockWork.observeColumn(ownedDomain,x,z);treatment.observeColumn(ownedDomain,x,z);blockInteraction.observeColumn(ownedDomain,x,z);
                if(ownedDomain===domain)notifications.column(x,z);},
              onBlockEvent:(position,id,event,data)=>blockInteraction.blockEvent(ownedDomain,position,id,event,data),createWorld: createChunkWorld,
              blockStateCount: minecraftBlockRules.stateCount, blockRules: minecraftBlockRules,
              createFluidEnvironment: createFluidEnvironmentQuery, blockMotion: minecraftBlockMotion,
              createEntities: options => {
                const localEntityId = options.localEntityId;
                if (typeof localEntityId !== 'number' || !Number.isInteger(localEntityId)) throw new TypeError('实体客户端需要当前玩家编号。');
                return createEntityClientStore({ ...options, localEntityId, math: minecraftEntityMath, shulkerSupplier: minecraftShulkerSupplier });
              },
              entityTypes: minecraftEntityTypes, createEntityCollisions: createEntityCollisionQuery,
              validateClientTick: context=>physicsContexts.validate(context).valid,
              validateWorldRead: context => contexts.validate(context).valid || physicsContexts.validate(context).valid ||
                blockObservation.validate(context) || blockScans.validate(context) || entityObservation.validate(context) || interaction.validate(context) ||
                walking.validate(context) || blockInteraction.validResetRead(context) || fishing.validReleaseRead(context) });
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
              controlInput: playerInput, motionIssuer: motionSamples.issuerPort,seat:passengerSeat(current,minecraftEntityMath),vehicleDrive:input=>boats.read(input)??horses.read(input)??camels.read(input),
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
    permissions: ['observe','window','equipment','motion','view','interact','dig','place','itemUse','chat','wake','dismount'], cleanupTimeoutMs: config.scheduler.cleanupTimeoutMs,
    advanceExecution: session.replaceExecution, settleExecution: async (operationRef, deadline) => {
      const result = ledger.readPort.settle(operationRef);
      return result.unknownEffects.length === 0 && clock.nowMonoMs() < deadline;
    }, isolate: session.isolate });
  const physicsContexts=createPhysicsContexts({clock,getSession:session.inspect,getEntityScope:()=>domain?.inventoryPort.scope()??null});
  const observationPorts={getDomain:()=>domain,getSession:session.inspect,clock,trig:minecraftEntityMath};
  const blockObservation=createBlockObservation({...observationPorts,filterText:filterGameText});
  const blockScans=createBlockScan({...observationPorts,read:blockObservation.read});
  const entityObservation=createEntityObservation(observationPorts);
  const terrainObservation={clock,rules:minecraftBlockRules,version:blockScans.version,
    readSurface:blockObservation.readSurface,occupied:entityObservation.occupied,
    origin(){
      const feet=domain?.playerPort.snapshot().position.position;
      return feet&&feet.x!==null&&feet.y!==null&&feet.z!==null?
        Object.freeze({x:Math.floor(feet.x),y:Math.floor(feet.y),z:Math.floor(feet.z)}):null;
    }};
  const notifications=createNotificationObservation({getSession:session.inspect,clock,rules:minecraftBlockRules,
    entities:minecraftEntityTypes,read:blockObservation.read,open:entityObservation.openMobWatch});
  const interaction=createInteractionObservation(observationPorts);
  const walking=createWalkingPreview({getDomain:()=>domain,getSession:session.inspect,clock,rules:minecraftBlockRules,motion:minecraftBlockMotion,boatMath:minecraftEntityMath});
  const motionSamples=createPlayerMotionSamples({clock,getSession:session.inspect,getPlayer:()=>domain?.playerPort.snapshot()??null,
    getPassenger:()=>domain?.entityPort.passenger()??null,readWriteAttempt:readOrderedWriteAttempt,validateRead:physicsContexts.validate});
  const operations = createOperationScope({ contexts, clock, settleEffects: ledger.readPort.settle, isolate: session.isolate });
  const queue = createActionQueue({ clock, contexts, operations, maxQueued: config.scheduler.maxQueued,
    observePortal:context=>portal.observeTransition(context),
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
  /** @type {WeakMap<import('../contracts/kernel.js').ActionContext,{release:(()=>void)|null}>} */
  const currentWalk=new WeakMap();
  /** @type {Parameters<typeof createWalkingControl>[0]} */
  const walkingPorts={
    planner:walking,getSession:session.inspect,player:()=>domain?.playerPort.snapshot()??null,
    motion:motionSamples.inspect,validate:contexts.validate,controls:controls.controlPort,
    subscribe:listener=>{tickListeners.add(listener);return ()=>tickListeners.delete(listener);},
    contributed:playerInput.contributed,nextRevision:()=>++motionFrameRevision,maxInputDurationMs:config.control.maxInputDurationMs,
    own(context,release){
      // 同一次持续跟随可多次启停步行，只登记一份收尾，始终指向当前路段。
      let owner=currentWalk.get(context);
      if(!owner){
        const entry=/** @type {{release:(()=>void)|null}} */({release:null});
        operations.register(context,()=>entry.release?.());
        currentWalk.set(context,entry);owner=entry;
      }
      if(owner.release)throw new Error('原步行控制尚未释放。');
      owner.release=release;motionOwners.set(context.operationRef,context);
    },
    disown(context){
      const entry=currentWalk.get(context);if(entry)entry.release=null;
      motionOwners.delete(context.operationRef);
    }
  };
  const walkingControl=createWalkingControl(walkingPorts);
  const ridingPorts={...walkingPorts,controls:controls.controlPort,getDomain:()=>domain,
    revokeVehicle:motionSamples.revokeVehicle,discardExpiredVehicle:motionSamples.discardExpiredVehicle};
  const boats=createBoatNavigation({...ridingPorts,trig:minecraftEntityMath});
  const horses=createHorseNavigation({...ridingPorts,ground:{rules:minecraftBlockRules,motion:minecraftBlockMotion}});
  const camels=createCamelNavigation({...ridingPorts,ground:{rules:minecraftBlockRules,motion:minecraftBlockMotion}});
  const behaviorPorts={...walkingPorts,reach:walkingControl.reach};
  const portal=createPortalControl({...behaviorPorts,getDomain:()=>domain,
    onReady:wake=>session.subscribeEvents(event=>{if(event.type==='ready')wake();})});
  const followControl=createFollowControl(behaviorPorts);
  const patrolControl=createPatrolControl(behaviorPorts);
  const fleeControl=createFleeControl(behaviorPorts);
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
  const redstoneResources=Object.freeze(/** @type {import('../contracts/kernel.js').ControlResource[]} */(['hand','view','window']));
  const departureResources=Object.freeze(/** @type {const} */(['motion',...redstoneResources]));
  const windowSession=createWindowSession({clock,getDomain:()=>domain,rules:minecraftBlockRules,trig:minecraftEntityMath,
    close:async ref=>{await closeWindow(ref,new AbortController().signal);},
    isolate:()=>session.isolate('windowCloseUnconfirmed')});
  const windowCleanup=createWindowCleanup({
    current:windowSession.observe,isClosing:()=>windowBeingClosed!==null,
    emptyCursor:()=>inventorySnapshot().cursor?.kind==='empty',
    register:operations.register,settle:async owner=>{
      contexts.cancel(owner.operationRef,'windowClosing');
      return operations.settle(owner);
    },
    safe:(context,cleanup)=>!closing&&contexts.validateCleanup(cleanup).valid&&inventoryTransactions.readyToClose()&&
      ledger.readPort.inspect(context.operationRef).effects.every(effect=>effect.confirmedChanges.length>0),
    close:(ref,cleanup)=>closeWindow(ref,cleanup.signal,cleanup)
  });
  const blockInteraction=createBlockInteractionTransport({...blockPorts,canOpenWindow:windowSession.canOpen,expectWindow:windowSession.expect,captureWindow:windowSession.capture,
    leverRecovery:{
      reserve:(context,lease)=>controls.recoveryPort.reserve(lease,context),release:controls.recoveryPort.release,
      validate:(token,cleanup)=>{
        if(closing||windowBeingClosed!==null||!domain||domain.playerPort.snapshot().deathObserved||
          !contexts.validateCleanup(cleanup).valid||!controls.recoveryPort.validate(token,cleanup).valid)return false;
        const state=controls.inspect();
        return !state.disposed&&!state.isolated&&!state.emergencyPending&&!state.writeUncertain&&
          !state.holds.some(hold=>hold.resources.some(resource=>redstoneResources.includes(resource)))&&
          !state.leases.some(lease=>lease.ownerOperationRef!==cleanup.operationRef&&lease.resources.some(resource=>redstoneResources.includes(resource)));
      },
      send:async(ref,token,cleanup)=>{await inventoryTransport.sendLeverReset(ref,token,cleanup);}
    },
    validate:(context,lease,resources)=>contexts.validate(context).valid&&context.authorizationScope.permissions.includes('interact')&&
      controls.controlPort.validateLease(lease,context,resources).valid,
    canUseHand:()=>{
      if(!motionSamples.inspect().lastSentSneaking&&!domain?.playerPort.snapshot().metadataFlags.shared.crouching)return true;
      const hands=domain?.inventoryPort.equipment().slots;
      return hands?.main?.item.kind==='empty'&&hands.off.item.kind==='empty';
    },
  });
  const workResources=Object.freeze(/** @type {import('../contracts/kernel.js').ControlResource[]} */(['view','hand','terrain','equipment','window']));
  const elevatedResources=Object.freeze(/** @type {import('../contracts/kernel.js').ControlResource[]} */([...workResources,'motion']));
  const blockWork=createBlockWorkTransport({...blockPorts,clock,
    validate:(context,lease,kind)=>!closing&&contexts.validate(context).valid&&context.authorizationScope.permissions.includes(kind)&&
      controls.controlPort.validateLease(lease,context,workResources).valid,
    reserve:(context,lease)=>controls.recoveryPort.reserve(lease,context),release:controls.recoveryPort.release,
    validateRecovery:(token,cleanup)=>contexts.validateCleanup(cleanup).valid?controls.recoveryPort.validate(token,cleanup):{valid:false,reason:'stale'},
    sendAbort:async(ref,claim,cleanup)=>{await inventoryTransport.sendBlockAbort(ref,claim,cleanup);}
  });
  const eatingResources=Object.freeze(/** @type {import('../contracts/kernel.js').ControlResource[]} */(['hand','itemUse','equipment','window','view']));
  const stationResources=Object.freeze(/** @type {import('../contracts/kernel.js').ControlResource[]} */(['view','hand','window']));
  const arrangementResources=Object.freeze(/** @type {import('../contracts/kernel.js').ControlResource[]} */(['hand','window']));
  const handPorts={getDomain:()=>domain,snapshot:inventorySnapshot,changeEquipment,selectHotbar,
    selection:()=>{if(!domain)throw new Error('快捷栏尚未同步。');return domain.inventoryPort.selection.read();}};
  const eating=createItemUseTransport({...blockPorts,...handPorts,clock,
    validate:(context,lease)=>!closing&&contexts.validate(context).valid&&context.authorizationScope.permissions.includes('itemUse')&&
      controls.controlPort.validateLease(lease,context,eatingResources).valid,
    reserve:(context,lease)=>controls.recoveryPort.reserve(lease,context),release:controls.recoveryPort.release,
    validateRecovery:(token,cleanup)=>contexts.validateCleanup(cleanup).valid&&controls.recoveryPort.validateItemRelease(token,cleanup).valid,
    sendRelease:async(ref,token,cleanup)=>{
      const original=gameConnection;
      // 位置校正回复必须先写完。只等待原连接的校正屏障，发送前仍由原手、物品与恢复凭据共同复核。
      while(original&&original===gameConnection&&original.inspect().correctionPending&&eating.validRelease(token,cleanup,ref)){
        await clock.waitUntil(Math.min(cleanup.cleanupDeadlineMonoMs,clock.nowMonoMs()+50),cleanup.signal);
      }
      if(original===gameConnection&&eating.validRelease(token,cleanup,ref))
        await inventoryTransport.sendItemRelease(ref,token,cleanup);
    }
  });
  const pearlResources=Object.freeze(/** @type {import('../contracts/kernel.js').ControlResource[]} */([...eatingResources,'motion']));
  const fishingResources=Object.freeze([...pearlResources]);
  const launcherResources=Object.freeze([...pearlResources]);
  const fishing=createFishingControl({...blockPorts,...handPorts,clock,ground:dangerGround,
    validate:(context,lease)=>!closing&&contexts.validate(context).valid&&context.authorizationScope.permissions.includes('itemUse')&&
      context.authorizationScope.permissions.includes('motion')&&controls.controlPort.validateLease(lease,context,fishingResources).valid,
    withControls:(context,run)=>withWorkstationControls(context,run,fishingResources),
    orient:async(yaw,pitch,context,lease)=>(await orientMotion({yaw,pitch},context.signal,{context,lease})).outcome==='achieved',
    reserve:(context,lease)=>controls.recoveryPort.reserve(lease,context),release:controls.recoveryPort.release,
    validateRecovery:(token,cleanup)=>contexts.validateCleanup(cleanup).valid&&controls.recoveryPort.validateItemRelease(token,cleanup).valid,
    sendRelease:async(ref,token,cleanup)=>{await inventoryTransport.sendItemRelease(ref,token,cleanup);}
  });
  const pearl=createPearlControl({...blockPorts,...handPorts,clock,ground:dangerGround,session:session.inspect,
    validate:(context,lease)=>!closing&&contexts.validate(context).valid&&context.authorizationScope.permissions.includes('itemUse')&&
      context.authorizationScope.permissions.includes('motion')&&controls.controlPort.validateLease(lease,context,pearlResources).valid,
    withControls:(context,run)=>withWorkstationControls(context,run,pearlResources),
    orient:async(yaw,pitch,context,lease)=>(await orientMotion({yaw,pitch},context.signal,{context,lease})).outcome==='achieved'
  });
  const sustained=createSustainControl({...handPorts,cooling:eating.cooling,
    use:(choice,context,duration)=>withWorkstationControls(context,lease=>eating.sustain(choice,context,lease,duration),eatingResources)
  });
  const itemActions=createEatingControl({...handPorts,
    consume:(choice,context,target)=>withWorkstationControls(context,lease=>eating.execute(choice,context,lease,target),eatingResources),
    pendingResult:eating.pendingResult
  });
  const blockWorkControl=createBlockWorkControl({getDomain:()=>domain,visible:blockObservation.read,
    equipMain:(item,context)=>changeEquipment('equip',{item,equipmentSlot:'main'},context),
    withControls:(context,run,rise)=>rise?withWorkstationControls(context,lease=>
      placeDuringJump(context,rise,{ready:walkingControl.readyForNextLeg,feet:()=>domain&&gatherFeet(domain),
        jump:observe=>jumpMotion({},context,{lease,observe}),place:()=>run(lease)}),elevatedResources):
      withWorkstationControls(context,run,workResources),
    execute:(spec,context,lease)=>blockWork.execute(spec,context,lease,async(yaw,pitch)=>
      (await orientMotion({yaw,pitch},context.signal,{context,lease})).outcome==='achieved')
  });
  /** @template T
   * @param {import('../contracts/kernel.js').ActionContext} context
   * @param {(lease:import('../contracts/kernel.js').ControlLease)=>Promise<T>} run
   * @param {readonly import('../contracts/kernel.js').ControlResource[]} [resources] */
  async function withWorkstationControls(context,run,resources=['view','hand','window']){
    const acquired=controls.controlPort.acquire(resources,context);
    if(acquired.status!=='granted')throw new ActionQueueError('actionUnavailable','当前角色的视角、主手或窗口正被占用。');
    const lease=acquired.lease;
    let finish=()=>{};const stopped=new Promise(/** @param {(value?:void)=>void} resolve */resolve=>{finish=resolve;});
    inventoryOwners.set(context.operationRef,context);
    try{
      windowCleanup.track(context,async cleanup=>{
        await stopped;
        await inventoryTransactions.cleanupWorkstation(context,lease,cleanup,confirmInventoryClicks);
        if(resources===workResources||resources===elevatedResources)await blockWork.cleanup(context,cleanup);
        if(resources===eatingResources)await eating.cleanup(context,cleanup);
        if(resources===fishingResources)await fishing.cleanup(context,cleanup);
        if(resources===launcherResources)await launcher.cleanup(context,cleanup);
        if(resources===arrangementResources||resources===stationResources)await arrangement.cleanup(context,cleanup);
        if(resources===redstoneResources||resources===departureResources)await blockInteraction.cleanup(context,cleanup);
        if(resources===stationResources){
          const valid=(/** @type {import('../contracts/kernel.js').CleanupContext} */ value)=>!closing&&contexts.validateCleanup(value).valid;
          await craftingControl.settleChoice(context,cleanup,valid);
          await crafter.settle(context,cleanup,valid);
          await merchant.settle(context,cleanup,valid);
          await windowCleanup.finish(context,cleanup);
        }
      });
      return await run(lease);
    }finally{controls.controlPort.release(lease,context);inventoryOwners.delete(context.operationRef);finish();}
  }
  /** @param {import('../contracts/kernel.js').Position} target @param {import('../contracts/kernel.js').ActionContext} context
   * @param {import('../contracts/kernel.js').ControlLease} lease @param {string} [expectedBlock] @param {()=>boolean} [current]
   * @returns {Promise<import('../contracts/action-result.js').ActionResult>} */
  async function interactWithLease(target,context,lease,expectedBlock,current){
    const source=domain;
    const action=await blockInteraction.interact(target,context,lease,async(yaw,pitch)=>
      (await orientMotion({yaw,pitch},context.signal,{context,lease})).outcome==='achieved',expectedBlock,current);
    if(source && source===domain){craftingControl.remember(source,target,action);furnaceControl.remember(source,target,action);}
    return action;
  }
  /** @param {import('../contracts/kernel.js').ActionContext} context
   * @param {(lease:import('../contracts/kernel.js').ControlLease)=>Promise<import('../contracts/action-result.js').ActionResult>} run */
  async function withStation(context,run){
    const result=await withWorkstationControls(context,run,stationResources);
    return windowCleanup.project(context,result);
  }
  const blockApproach=createBlockApproach({
    getDomain:()=>domain,trig:minecraftEntityMath,visible:blockObservation.read,reach:walkingControl.reach,
    withControls:withStation,
    valid:context=>!closing&&windowBeingClosed===null&&contexts.validate(context).valid&&windowSession.canOpen(),
    open:(target,context,expected,current)=>withWorkstationControls(context,lease=>
      interactWithLease(target,context,lease,expected,current))
  });
  /** @param {import('../contracts/redstone.js').RedstoneRequest} input @param {import('../contracts/kernel.js').ActionContext} context
   * @param {()=>boolean} [permit] */
  function operateRedstone(input,context,permit){
    const source=domain;
    if(!source)throw new ActionQueueError('sessionNotReady','机关操作需要已就绪的世界。');
    return withRedstoneHand(input,context,{
      need:blockInteraction.redstoneNeedsHand,selection:()=>source.inventoryPort.selection.read(),snapshot:inventorySnapshot,
      available:()=>!closing&&source===domain&&windowBeingClosed===null&&contexts.validate(context).valid&&
        !source.playerPort.snapshot().deathObserved&&!source.playerPort.snapshot().metadataFlags.living.usingItemRequested,
      selectHotbar,changeEquipment,
      execute:()=>withWorkstationControls(context,lease=>blockInteraction.redstone(input,context,lease,async(yaw,pitch)=>
        (await orientMotion({yaw,pitch},context.signal,{context,lease})).outcome==='achieved',permit),permit?departureResources:redstoneResources)
    });
  }
  const prepareRail=createRailNavigation({...walkingPorts,getDomain:()=>domain,operateRedstone});
  const restApproach=createRestApproach({getDomain:()=>domain,trig:minecraftEntityMath,
    visible:blockObservation.read,reach:walkingControl.reach,
    valid:context=>!closing&&windowBeingClosed===null&&contexts.validate(context).valid&&windowSession.canOpen()});
  /** @param {import('../contracts/rest.js').RestRequest} input @param {import('../contracts/kernel.js').ActionContext} context */
  async function operateRest(input,context){
    const data=initialRest(input),source=domain;
    if(!source||!canArrange())return restResult(data,'not_ready');
    const selected=await restApproach.approach(input,input.goal==='day'?'sleep':input.goal,context);
    data.approach=selected.approach;
    if(!selected.ok)return restResult(data,selected.reason,selected.uncertain);
    data.position=selected.target;
    const plan=selected.plan;
    if(plan.kind==='anchor'){
      data.chargesBefore=plan.charges;
      data.block='minecraft:respawn_anchor[charges='+plan.charges+']';
    }
    const available=()=>source===domain&&!closing&&windowBeingClosed===null&&contexts.validate(context).valid&&
      canArrange()&&source.inventoryPort.window()?.window===null;
    /** @type {HandInteraction} */
    const interact=lease=>blockInteraction.rest(data,selected,context,lease,
      async(yaw,pitch)=>(await orientMotion({yaw,pitch},context.signal,{context,lease})).outcome==='achieved');
    if(!available()||!selected.current())return restResult(data,'changed');
    if(input.goal==='charge')return withAnchorHand(data,context,{available,selection:()=>source.inventoryPort.selection.read(),
      snapshot:inventorySnapshot,selectHotbar,changeEquipment,execute:()=>withPreparedHandControls(withWorkstationControls,context,interact)});
    try{return await withWorkstationControls(context,interact);}catch{return restResult(data,'not_ready',data.sentToServer!==false);}
  }
  const dropResources=Object.freeze(/** @type {import('../contracts/kernel.js').ControlResource[]} */(['window','hand']));
  /** @type {ReturnType<typeof createDropControl>} */
  const drop=createDropControl({...blockPorts,snapshot:inventorySnapshot,
    validate:(context,lease)=>contexts.validate(context).valid&&controls.controlPort.validateLease(lease,context,dropResources).valid,
    ready:()=>!closing&&windowBeingClosed===null&&canArrange(),
    withControls:(context,run)=>withWorkstationControls(context,run,dropResources),
    dropOne:(access,context,lease)=>inventoryTransactions.dropOne(access,context,lease)
  });
  const treatment=createTreatmentControl({...blockPorts,visible:blockObservation.read,reach:walkingControl.reach,
    snapshot:inventorySnapshot,selection:()=>{if(!domain)throw new Error('当前没有选槽信息。');return domain.inventoryPort.selection.read();},
    changeEquipment,selectHotbar,
    valid:context=>!closing&&windowBeingClosed===null&&contexts.validate(context).valid&&windowSession.canOpen(),
    canUseHand:()=>!motionSamples.inspect().lastSentSneaking&&!domain?.playerPort.snapshot().metadataFlags.shared.crouching,
    validate:(context,lease,resources)=>contexts.validate(context).valid&&context.authorizationScope.permissions.includes('interact')&&
      controls.controlPort.validateLease(lease,context,resources).valid,
    withControls:(context,run)=>withPreparedHandControls(withWorkstationControls,context,run),
    orient:async(yaw,pitch,context,lease)=>(await orientMotion({yaw,pitch},context.signal,{context,lease})).outcome==='achieved'
  });
  /** @type {Parameters<typeof createPickupControl>[0]} */
  const pickupPorts={getDomain:()=>domain,snapshot:inventorySnapshot,reach:walkingControl.reach,
    readyForNextLeg:walkingControl.readyForNextLeg,
    valid:context=>!closing&&windowBeingClosed===null&&contexts.validate(context).valid&&windowSession.canOpen()&&
      !inventoryTransactions.hasUnconfirmedClick(inventorySnapshot())
  };
  const pickup=createPickupControl(pickupPorts);
  const fieldActions={...pickupPorts,trig:minecraftEntityMath,selectHotbar,changeEquipment,
    selection:()=>{if(!domain)throw new Error('快捷栏尚未同步。');return domain.inventoryPort.selection.read();}
  };
  const gather=createGatherControl({...fieldActions,openBlocks:blockScans.open,dig:blockWorkControl.dig,pickup:pickup.prepare});
  const building=createBuildControl({...fieldActions,place:blockWorkControl.place});
  /** @type {Pick<import('./treatmentControl.js').Ports,'reach'|'canUseHand'|'validate'|'orient'>} */
  const entityPorts={reach:walkingControl.reach,
    canUseHand:()=>!motionSamples.inspect().lastSentSneaking&&!domain?.playerPort.snapshot().metadataFlags.shared.crouching,
    validate:(context,lease,resources)=>contexts.validate(context).valid&&context.authorizationScope.permissions.includes('interact')&&
      controls.controlPort.validateLease(lease,context,resources).valid,
    orient:async(yaw,pitch,context,lease)=>(await orientMotion({yaw,pitch},context.signal,{context,lease})).outcome==='achieved'
  };
  const merchant=createMerchantControl({...blockPorts,...handPorts,...entityPorts,windows:windowSession,cleanup:windowCleanup,
    trade:(input,facts,context,lease,ports)=>inventoryTransactions.trade(input,facts,context,lease,ports),
    progress:(context,ref)=>inventoryTransactions.workstationProgress(context,ref),
    recovered:(context,ref,cleanup)=>inventoryTransactions.workstationConfirmed(context,ref,cleanup),
    sendChoice:(proof,context,lease)=>inventoryTransport.sendChoice(proof,context,lease),
    confirmClick:click=>confirmInventoryClicks([click]),
    valid:context=>!closing&&windowBeingClosed===null&&contexts.validate(context).valid,
    withControls:(context,run)=>withWorkstationControls(context,run,stationResources)
  });
  /** @type {Parameters<typeof createEntityCareControl>[0]} */
  const interactions={...blockPorts,...handPorts,...entityPorts,
    valid:context=>!closing&&windowBeingClosed===null&&contexts.validate(context).valid&&windowSession.canOpen(),
    withControls:(context,run,resources)=>withWorkstationControls(context,run,resources)
  };
  const entityCare=createEntityCareControl(interactions),melee=createMeleeControl(interactions);
  const equipmentControls=createEquipmentControls(controls.controlPort,inventoryOwners);
  const launcher=createLauncherControl({...blockPorts,...handPorts,clock,ground:dangerGround,
    orient:entityPorts.orient,reach:entityPorts.reach,available:interactions.valid,
    validate:(context,lease)=>!closing&&contexts.validate(context).valid&&
      context.authorizationScope.permissions.includes('itemUse')&&context.authorizationScope.permissions.includes('equipment')&&
      context.authorizationScope.permissions.includes('motion')&&controls.controlPort.validateLease(lease,context,launcherResources).valid,
    withControls:(context,run)=>withWorkstationControls(context,run,launcherResources),
    selectDrawingSlot:(index,context,lease,check)=>inventoryTransport.selectHotbar(index,context,lease,check),
    hold:ref=>{
      const hold=controls.safetyPort.hold(ref,heldLauncherResources);
      return ()=>{controls.safetyPort.releaseHold(hold);};
    },
    safeStop:async stop=>{
      if(closing)return false;
      const context=operations.begin({botRef:name,permissions:['itemUse','equipment','window']},config.scheduler.cleanupTimeoutMs);
      let stopped=false;
      try{
        stopped=await equipmentControls.stopLauncher(context,async()=>{
          const connection=gameConnection;
          while(connection&&gameConnection===connection&&connection.inspect().correctionPending&&
            !context.signal.aborted&&clock.nowMonoMs()<context.deadlineMonoMs)
            await clock.waitUntil(Math.min(context.deadlineMonoMs,clock.nowMonoMs()+20),context.signal);
          if(!connection||connection!==gameConnection||connection.inspect().correctionPending||!contexts.validate(context).valid)
            return false;
          return stop(context);
        });
      }
      finally{if((await operations.settle(context)).status!=='settled')stopped=false;}
      return stopped;
    },
    isolate:()=>session.isolate('launcherStopUnconfirmed'),
    reserve:(context,lease)=>controls.recoveryPort.reserve(lease,context),release:controls.recoveryPort.release,
    validateRecovery:(token,cleanup)=>contexts.validateCleanup(cleanup).valid&&controls.recoveryPort.validateItemRelease(token,cleanup).valid,
    sendRelease:async(ref,token,cleanup)=>{
      const original=gameConnection;
      while(original&&original===gameConnection&&original.inspect().correctionPending&&launcher.validRelease(token,cleanup,ref))
        await clock.waitUntil(Math.min(cleanup.cleanupDeadlineMonoMs,clock.nowMonoMs()+50),cleanup.signal);
      if(original===gameConnection&&launcher.validRelease(token,cleanup,ref))
        await inventoryTransport.sendItemRelease(ref,token,cleanup);
    }
  });
  const mount=createMountControl({...blockPorts,reach:walkingControl.reach,
    valid:context=>!closing&&windowBeingClosed===null&&contexts.validate(context).valid&&windowSession.canOpen(),
    canUseHand:()=>!motionSamples.inspect().lastSentSneaking&&!domain?.playerPort.snapshot().metadataFlags.shared.crouching,
    validate:(context,lease,resources)=>contexts.validate(context).valid&&context.authorizationScope.permissions.includes('interact')&&
      controls.controlPort.validateLease(lease,context,resources).valid,
    withControls:(context,run)=>withWorkstationControls(context,run),
    orient:async(yaw,pitch,context,lease)=>(await orientMotion({yaw,pitch},context.signal,{context,lease})).outcome==='achieved'
  });
  const directPorts={botRef:name,getDomain:()=>domain,getGame:blockPorts.getGame,
    contexts,controls:controls.controlPort,ready:()=>!closing&&session.inspect().state==='ready'&&!session.inspect().isolated};
  const chat=createChatControl(directPorts),wake=createWakeControl(directPorts),dismount=createDismountControl(directPorts);
  const bookResources=Object.freeze(/** @type {import('../contracts/kernel.js').ControlResource[]} */(['hand','itemUse','window','equipment']));
  const books=createBookTransport({...blockPorts,username,snapshot:inventorySnapshot,
    validate:(context,lease)=>!closing&&contexts.validate(context).valid&&context.authorizationScope.permissions.includes('itemUse')&&
      controls.controlPort.validateLease(lease,context,bookResources).valid});
  const bookControl=createBookControl({getDomain:()=>domain,snapshot:inventorySnapshot,selectHotbar,save:books.save,
    valid:pickupPorts.valid,selection:()=>{if(!domain)throw new Error('快捷栏尚未同步。');return domain.inventoryPort.selection.read();},
    withControls:(context,run)=>withWorkstationControls(context,run,bookResources),
    exchange:(from,to,swap,context)=>swap?runInventoryAction('swap',{from,to},context):
      runInventoryAction('transfer',{from,to,count:1},context)
  });
  const inventoryTransport=createInventoryActionTransport({clock,sessionRef,registerChoice:blockPorts.register,blockInteraction,blockWork,books,eating,pearl,fishing,drop,chat,wake,dismount,mount,entityCare,melee,launcher,merchant,treatment,
    validateContext:context=>{
      const {permissions}=context.authorizationScope;
      const handsFree=permissions.length===1&&['chat','wake','dismount'].includes(permissions[0]);
      return handsFree||itemActions.canEquip(context)&&sustained.canEquip(context)?contexts.validate(context):{valid:false,reason:'handBusy'};
    },
    validateLease:(lease,context,resources)=>controls.controlPort.validateLease(/** @type {import('../contracts/kernel.js').ControlLease} */(lease),context,/** @type {import('../contracts/kernel.js').ControlResource[]} */(resources)),
    getGamePort:()=>gameConnection?.gamePort??null,getHotbarSelection:()=>domain?.inventoryPort.selection??null,getWindowAccess:()=>domain?.inventoryPort??null,
    recovery:{snapshot:inventorySnapshot,validateCleanup:contexts.validateCleanup,reserveLease:controls.recoveryPort.reserve,
      validateLease:controls.recoveryPort.validate,releaseLease:controls.recoveryPort.release},
    onHotbarUncertain:(intent,context)=>{ledger.trustedPort.register(context.operationRef,{kind:intent.kind,targetRef:intent.targetRef},'uncertain');},
    onSubmitted:(intent,context)=>ledger.trustedPort.register(context.operationRef,{kind:intent.kind,targetRef:intent.targetRef},'accepted'),
    onUncertain:(intent,context,_command,previous)=>previous??ledger.trustedPort.register(context.operationRef,{kind:intent.kind,targetRef:intent.targetRef},'uncertain')});
  /** @param {number} index @param {import('../contracts/kernel.js').ActionContext} context
   * @param {()=>boolean} [canSelect]
   * @returns {Promise<import('../contracts/player-inventory.js').HotbarResult>} */
  async function selectHotbar(index,context,canSelect){
    if(!domain)throw new ActionQueueError('sessionNotReady','快捷栏尚未同步。');
    const access=equipmentControls.acquire(context,['equipment','hand']);
    if(!access)throw new ActionQueueError('actionUnavailable','当前主手控制已被占用。');
    /** @type {()=>void} */let finish=()=>{};
    const completed=new Promise(/** @param {(value?:void)=>void} resolve */resolve=>{finish=resolve;});
    try {
      operations.register(context,async()=>{await completed;});
      return await inventoryTransport.selectHotbar(index,context,access.lease,canSelect);
    } finally {
      access.release();finish();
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
    /** @type {import('../contracts/inventory-transaction.js').EquipmentAccess} */const access=Object.freeze({slot:equipmentTransactionSlot(plan,index),armor:name!=='main'&&name!=='off',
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
  const closeContexts=new WeakSet();
  const inventoryTransactions=createInventoryTransactions({snapshot:inventorySnapshot,
    validateLayout:(context,current,slot,prediction)=>
      (closeContexts.has(context)||!closing&&windowBeingClosed===null&&(current.windowId===0||windowSession.permits(context)))&&
      arrangement.validateLayout(context,current,slot,prediction),
    validate:(context,lease)=>controls.controlPort.validateLease(lease,context,['window','hand']),sendClick:inventoryTransport.sendClick,
    recovery:{prepare:inventoryTransport.prepareReturn,prepareWorkstation:inventoryTransport.prepareWorkstationReturn,prepareSwap:inventoryTransport.prepareSwapReturn,validate:inventoryTransport.validateReturn,
      send:inventoryTransport.sendReturn,release:inventoryTransport.releaseReturn}});
  function canArrange(){
    const player=domain?.playerPort.snapshot();
    return player?.abilities.gamemode===0&&!player.deathObserved&&!player.metadataFlags.living.usingItemRequested;
  }
  /** @type {ReturnType<typeof createArrangementControl>} */
  const arrangement=createArrangementControl({snapshot:inventorySnapshot,transactions:inventoryTransactions,confirm:confirmInventoryClicks,
    canAct:canArrange,
    withControls:(context,run)=>{
      if(closing||windowBeingClosed!==null)throw new ActionQueueError('actionUnavailable','窗口正在关闭。');
      return withWorkstationControls(context,run,arrangementResources);
    }
  });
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
    const access=equipmentControls.acquire(context,equipment?['window','hand','equipment']:['window','hand']);
    if(!access){
      if(equipment)throw new ActionQueueError('actionUnavailable','当前装备控制已被占用。');
      throw new Error('当前库存控制资源不可用。');
    }
    const {lease}=access;
    /** @type {(value?:void)=>void} */let finished=()=>{};
    const settled=new Promise(/** @param {(value?:void)=>void} resolve */resolve=>{finished=resolve;});
    /** @type {object|null} */let recoveryClaim=null;
    const resultState={progress:/** @type {import('../contracts/inventory-transaction.js').InventoryRecoveryProgress|null} */(null)};
    try {
      windowCleanup.track(context,async cleanup=>{
        inventoryTransactions.invalidate('operationClosed');
        try {
          await settled;
          if(recoveryClaim){
            const recovered=await inventoryTransactions.recover(recoveryClaim,cleanup);
            confirmInventoryClicks(recovered.clicks);
            resultState.progress=recovered.progress??null;
            if(recovered.status!=='settled')throw new Error('库存操作结束时光标归还未完成。');
          }
        } finally {access.release();}
      });
    } catch(error) {
      access.release();throw error;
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
        access.release();
      }
      return result;
    } catch(error) {
      if(equipment&&!recoveryClaim)throw new ActionQueueError('actionUnavailable','装备事务的发送前条件已改变。');
      throw error;
    } finally {finished();}
  }
  /** @param {string} ref @param {import('../contracts/kernel.js').ActionContext} context
   * @param {import('../contracts/kernel.js').ControlLease} lease @param {()=>boolean} current
   * @param {import('../contracts/kernel.js').ActionContext|import('../contracts/kernel.js').CleanupContext} [owner] */
  async function closeInventoryWithLease(ref,context,lease,current,owner){
    closeContexts.add(context);
    try{
      return await closeWithEmptyCursor({current:()=>current()&&(!owner||inventoryTransactions.canReturnWindowInputs(owner)),snapshot:inventorySnapshot,
        takeInput:(slot,before,canTake)=>inventoryTransactions.takeCraftingInput(slot,context,lease,before,canTake),
        click:(slot,before)=>inventoryTransactions.click({slot,button:0},context,lease,before),
        confirm:click=>confirmInventoryClicks([click]),send:()=>inventoryTransport.sendWindowClose(ref,context,lease)});
    }finally{closeContexts.delete(context);windowSession.observe();}
  }
  /** @type {Parameters<typeof createCraftingControl>[0] & Parameters<typeof createFurnaceControl>[0]} */
  const workstationPorts={getDomain:()=>domain,transactions:inventoryTransactions,retain:windowCleanup.retain,
    sendChoice:inventoryTransport.sendChoice,confirmChoice:(effect,revision)=>blockPorts.confirm(effect,'inventory',revision),
    valid:(context,lease)=>!closing && windowBeingClosed===null && contexts.validate(context).valid &&
      controls.controlPort.validateLease(lease,context,['hand','view','window']).valid&&windowSession.permits(context),
    withControls:withStation,visit:blockApproach.visit,visible:blockObservation.read,
    open:async(target,context,lease,block,current)=>{
      const result=await interactWithLease(target,context,lease,block,current);
      windowCleanup.opened(context,result);
      return result;
    },confirm:click=>confirmInventoryClicks([click]),
    close:(ref,context,lease)=>{
      windowCleanup.closing(context,ref);
      return closeInventoryWithLease(ref,context,lease,()=>!closing && windowBeingClosed===null &&
        contexts.validate(context).valid && domain?.inventoryPort.window()?.window?.windowRef===ref,context);
    }};
  const crafter=createCrafterControl({getDomain:workstationPorts.getDomain,valid:workstationPorts.valid,canAct:canArrange,
    transactions:inventoryTransactions,confirmClick:click=>confirmInventoryClicks([click]),
    sendChoice:inventoryTransport.sendChoice,confirmChoice:(effect,revision)=>blockPorts.confirm(effect,'inventory',revision)});
  const containerArrangement=createContainerArrangement({...workstationPorts,crafter,closedByCleanup:windowCleanup.closedByCleanup,
    canAct:canArrange,snapshot:inventorySnapshot,filterText:filterGameText,prepare:arrangement.prepareArrangement});
  const craftingControl=createCraftingControl(workstationPorts);
  const illumination=createIlluminationControl({...pickupPorts,trig:minecraftEntityMath,terrain:terrainObservation,build:building.prepare,workbench:craftingControl});
  const food=createFoodControl({...pickupPorts,pickup:pickup.prepare,eat:itemActions.eatSupply,workbench:craftingControl});
  const furnaceControl=createFurnaceControl(workstationPorts);
  /** @param {string|undefined} requested @param {AbortSignal} signal @param {import('../contracts/kernel.js').CleanupContext} [parent]
   * @returns {Promise<ReturnType<typeof windowCloseResult>>} */
  async function closeWindow(requested, signal, parent) {
    const access = domain?.inventoryPort, opened = access?.window()?.window;
    if (!opened || !access) return requested === undefined ? windowCloseResult('not_applicable', true, false, 0, null) :
      windowCloseResult('unmet', false, false, 0, '指定的窗口已经失效。');
    if (requested !== undefined && requested !== opened.windowRef) return windowCloseResult('unmet', false, false, 0, '指定的窗口已被替换。');
    if (windowBeingClosed !== null) return windowCloseResult('unmet', false, false, 0, '角色已有正在处理的关窗请求。');
    const reference = opened.windowRef;
    const context = contexts.beginOperation({ botRef: name, permissions: ['window'] }, config.scheduler.cleanupTimeoutMs,parent?.cleanupDeadlineMonoMs);
    /** @type {import('../contracts/kernel.js').ControlLease|null} */ let lease = null;
    const abort = () => contexts.cancel(context.operationRef, 'cancelled');
    const current = () => !closing && !context.signal.aborted && clock.nowMonoMs() < context.deadlineMonoMs &&
      domain?.inventoryPort === access && access.window()?.window?.windowRef === reference;
    windowBeingClosed = reference;
    const finishClose=windowSession.closing(reference);
    let result,restored=0,recoveryFailed=false;
    signal.addEventListener('abort', abort, { once: true });
    try {
      if (signal.aborted) abort();
      if (!current()) return windowCloseResult('unmet', false, false, 0, '窗口或请求已失效。');
      if(!await windowCleanup.settleOwners(parent?.operationRef)){
        session.isolate('windowTransactionUnconfirmed');
        return windowCloseResult('unknown', null, false, 0, '原窗口事务尚未确认，已停止关闭。');
      }
      if (!current()) return windowCloseResult('unmet', false, false, 0, '原窗口已改变。');
      if(parent&&inventorySnapshot().cursor?.kind!=='empty')
        return windowCloseResult('unmet',false,false,0,'光标物品已改变，窗口保持打开。');
      const acquired = controls.controlPort.acquire(['window','hand'], context);
      if (acquired.status !== 'granted') return windowCloseResult('unmet', false, false, 0, '当前窗口或手部控制仍被占用。');
      lease = acquired.lease;
      if (!inventoryTransactions.readyToClose()) {
        session.isolate('windowTransactionUnconfirmed');
        return windowCloseResult('unknown', null, false, 0, '原库存效果未确认，已停止关闭。');
      }
      try{result=await closeInventoryWithLease(reference,context,lease,current,parent);}
      catch{result=windowCloseResult('unknown',null,false,0,'窗口收尾未能确认，请重新连接后查看库存。');}
    } finally {
      signal.removeEventListener('abort', abort);
      if (lease) controls.controlPort.release(lease, context);
      if(lease&&inventoryTransactions.hasWorkstationRecovery(context,lease)){
        try{
          await inventoryTransactions.cleanupWorkstation(context,lease,contexts.beginCleanup(context.operationRef),clicks=>{
            confirmInventoryClicks(clicks);
            for(const click of clicks){
              if(!click.before||!click.after||!click.matchesPrediction)continue;
              const gained=inventoryStackState(click.before.cursor).count-inventoryStackState(click.after.cursor).count;
              if(gained>0)restored+=gained;
            }
          });
        }catch{recoveryFailed=true;}
      }
      contexts.retire(context.operationRef);
      if (windowBeingClosed === reference) windowBeingClosed = null;
      finishClose();
    }
    const {closed,sentToServer,restoredCount,message}=result.data;
    if(recoveryFailed||result.outcome==='unknown'){
      session.isolate('windowCloseUnconfirmed');
      return windowCloseResult('unknown',null,sentToServer,restoredCount+restored,'窗口或物品归还未能确认，角色已隔离，请重新连接后查看。');
    }
    return restored?windowCloseResult('partial',closed,sentToServer,restoredCount+restored,message):result;
  }
  const unsubscribe = session.subscribeInvalidation((state, reason) => {
    const observation=reason==='positionCorrection'?(blockInteraction.positionObservation()??mount.positionObservation()??pearl.positionObservation()):null;
    if(reason==='dimensionChange')queue.invalidate(reason);
    windowSession.invalidate(reason);launcher.invalidate(reason);
    if(reason!=='positionCorrection'&&reason!=='executionReplaced')notifications.reset();
    physicsContexts.invalidate();
    playerInput.invalidate();
    motionSamples.invalidate();
    for (const direct of [...directMotionControllers]) direct.abort(reason);
    blockWork.invalidate(reason);inventoryTransactions.invalidate(reason);fishing.invalidate();
    if(reason!=='positionCorrection'||!eating.correctPosition(controls.safetyPort.correctItemUse)&&
      !launcher.correctPosition(controls.safetyPort.correctItemUse)){
      eating.invalidate();controls.safetyPort.invalidate();
    }
    if(observation)queue.invalidate(reason,observation);
    contexts.invalidateAll(reason);crafter.observe();craftingControl.observe();furnaceControl.observe();
    if(!observation&&reason!=='dimensionChange')queue.invalidate(reason);
  });
  clientTick=createRuntimeTick({clock,isCurrent:()=>!closing&&domain!==null&&session.inspect().state==='ready',
    tick:scheduledMonoMs=>{
      const current=domain,activePhysics=physicsOwner;
      if(!current||!activePhysics)return;
      const notification=runClientFrame(physicsContexts,current,frame=>{
        walkingControl.beforeTick();
        boats.beforeTick(scheduledMonoMs);horses.beforeTick(scheduledMonoMs);camels.beforeTick(scheduledMonoMs);
        const tickResult=activePhysics.tick(frame,scheduledMonoMs);
        /** @type {MotionTick['sendPromise']} */let sendPromise=null;
        if(tickResult.motionToken){
          const port=gameConnection?.motionPort;
          sendPromise=port?port.send(tickResult.motionToken).catch(()=>Object.freeze({status:/** @type {const} */('dropped'),reason:'sendFailed'})):
            Promise.resolve(Object.freeze({status:/** @type {const} */('dropped'),reason:'notReady'}));
        }
        blockWork.tick(current,tickResult.step?.status==='applied'?tickResult.step.onGround:null,tickResult.reason==='notDue');
        current.playerPort.tickEffects();
        return Object.freeze({result:tickResult,sendPromise});
      });
      if(notification){
        for(const listener of [...tickListeners]){try{listener(notification);}catch{}}
        notifications.tick();
      }
    },onFailure:()=>session.isolate('clientTickFailed')});
  /** @returns {import('../contracts/player-application.js').DangerGround|null} */
  function dangerGround(){
    const actor=domain?.playerPort.snapshot(),current=session.inspect(),physics=physicsOwner?.inspect();
    if(!actor||actor.deathObserved||!actor.coverage.player||!actor.position.replyCompleted||
      current.state!=='ready'||current.isolated||!current.dimensionRef||current.sessionRef!==actor.scope.sessionRef||
      current.epoch!==actor.scope.epoch||current.dimensionEpoch!==actor.scope.dimensionEpoch||
      current.dimensionRef!==actor.identity.resolvedDimension.dimensionRef)return null;
    const {position:{x,y,z},sampledMonoMs:stamp,source}=actor.position;
    if(x===null||y===null||z===null||![x,y,z].every(Number.isFinite))return null;
    const motion=motionSamples.inspect(),predicted=motion.prediction,now=clock.nowMonoMs();
    const confirmed=physics&&!physics.disposed&&source==='physics'&&stamp!==null&&stamp<=now&&
      now-stamp<walkingPolicy.sampleLifetimeMs&&predicted&&predicted.x===x&&predicted.y===y&&predicted.z===z&&
      !motion.disposed&&!motion.uncertain&&(!motion.pending||motion.stationaryReminder)&&
      motion.lastSent?.onGround===predicted.onGround;
    const onGround=confirmed?predicted.onGround:null;
    return {dimension:current.dimensionRef,feet:{x,y,z},onGround,
      supportingBlockPos:onGround?physics?.supportingBlockPos??null:null};
  }
  const observations = createPlayerObservations({ domain: {
    inspect: () => domain?.inspect() ?? {disposed:closing,player:null,inventory:null,world:null},
    riding:()=>domain?.entityPort.riding()??null
  },readItemName });
  const actionAuthorization = Object.freeze({ botRef: name, permissions: Object.freeze(['observe','window','equipment','motion','view','interact','dig','place','itemUse']) });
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

  /** @param {{forward?:boolean,sprint?:boolean}} args @param {import('../contracts/kernel.js').ActionContext} context
   * @param {{lease:import('../contracts/kernel.js').ControlLease,observe:(sample:import('./buildJump.js').JumpSample)=>void}} [owner] */
  async function jumpMotion(args, context, owner) {
    if (closing || !domain || session.inspect().state !== 'ready' || session.inspect().isolated) throw new ActionQueueError('sessionNotReady', '角色尚未完成游戏状态同步。');
    const startSnap = domain.playerPort.snapshot(), rawStart = startSnap.position.position;
    if (!startSnap.coverage.player || !startSnap.position.replyCompleted || [rawStart.x, rawStart.y, rawStart.z].some(v => typeof v !== 'number' || !Number.isFinite(v))) {
      throw new ActionQueueError('positionUnavailable', '当前玩家位置尚未同步，无法执行跳跃。');
    }
    const startX = /** @type {number} */ (rawStart.x), startY = /** @type {number} */ (rawStart.y), startZ = /** @type {number} */ (rawStart.z);
    let selected=owner?.lease;
    if(selected){
      if(!controls.controlPort.validateLease(selected,context,elevatedResources).valid)
        throw new ActionQueueError('actionUnavailable','原施工控制已失效。');
    }else{
      const acquired = controls.controlPort.acquire(['motion'], context);
      if (acquired.status !== 'granted') throw new ActionQueueError(('reason' in acquired ? acquired.reason : null) ?? 'actionUnavailable', '当前移动控制资源正被占用。');
      selected=acquired.lease;
    }
    const lease=selected;
    motionOwners.set(context.operationRef, context);
    try {
      if(!owner)operations.register(context, async () => { controls.controlPort.release(lease, context); motionOwners.delete(context.operationRef); });
    } catch (error) {
      if(!owner)controls.controlPort.release(lease, context);
      motionOwners.delete(context.operationRef); throw error;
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
          if(owner&&tookOff&&write&&note.sendPromise&&note.result.step.onGround===false){
            const source=domain;
            void write.then(()=>{
              const sent=motionSamples.inspect(),player=source?.playerPort.snapshot();
              if(settledWait||context.signal.aborted||!player||source!==domain||sent.uncertain||sent.pending||
                !receipts.sent()||receipts.dropped()||receipts.uncertain()||!sent.lastSent||sent.lastSent.onGround||
                sent.lastSent.x!==pos.x||sent.lastSent.y!==pos.y||sent.lastSent.z!==pos.z||
                player.position.lastCorrection!==startSnap.position.lastCorrection||
                player.position.lastVelocityInput!==startSnap.position.lastVelocityInput||
                !controls.controlPort.validateLease(lease,context,elevatedResources).valid)return;
              owner.observe({position:pos,velocityY:player.position.velocity.y,
                gravity:player.attributes.attributes.find(a=>a.key==='generic.gravity')?.value??null});
            }).catch(()=>{interrupted=true;done();});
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
      if(!owner)controls.controlPort.release(lease, context);
      motionOwners.delete(context.operationRef);
    }
  }

  function stopMotion() {
    let stoppedDirectInput = false;
    for (const direct of [...directMotionControllers]) {
      if(direct.context.signal.aborted)continue;
      direct.abort('stopped');stoppedDirectInput=true;
    }
    const stoppedOperations=[];
    for(const [operationRef,context] of [...motionOwners]){
      if(!context.signal.aborted&&contexts.cancel(operationRef,'stopped'))stoppedOperations.push(operationRef);
    }
    return Object.freeze({stoppedDirectInput,stoppedOperations:Object.freeze(stoppedOperations)});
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
    try {notifications.dispose();windowSession.reset();clientTick?.dispose();} catch {failed=true;}
    try {physicsOwner?.dispose();} catch {failed=true;}
    try {motionSamples.dispose();} catch {failed=true;}
    try {physicsContexts.dispose();} catch {failed=true;}
    try {playerInput.dispose();} catch {failed=true;}
    try {for(const direct of [...directMotionControllers])direct.abort('runtimeClosing');tickListeners.clear();} catch {failed=true;}
    try { contexts.invalidateAll('runtimeClosing'); queue.invalidate('runtimeClosing'); } catch { failed = true; }
    const draining=Promise.resolve().then(()=>operations.dispose());
    const closeSession=async()=>{
      // 清理上下文仍需原连接和控制凭据，操作收尾由各自的清理期限约束。
      try{await draining;}catch{failed=true;}
      try{inventoryTransactions.dispose();}catch{failed=true;}
      try{if(controls.dispose().status!=='released')failed=true;}catch{failed=true;}
      return session.dispose();
    };
    const work = Promise.allSettled([Promise.resolve().then(() => queue.dispose()), draining, closeSession(),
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
  return Object.freeze({ name, username, session:gameSession, queue,
    observations:Object.freeze({...observations,ground:dangerGround,
      document:/** @param {import('../contracts/player-content.js').DocumentRequest} request */request=>{
        const state=domain?.inspect();
        if(!state||state.disposed||!state.player||state.player.deathObserved||inventoryTransactions.hasUnconfirmedClick(inventorySnapshot()))
          return readBookPage(request,{inventory:null},filterGameText);
        return readBookPage(request,state,filterGameText);
      },
      screen:/** @param {import('../contracts/player-content.js').ScreenRequest} request */request=>domain?.readScreen(request,username)??null,
      chat:/** @param {import('../contracts/player-content.js').ChatRequest} request */request=>domain?.readMessages(request)??null,
      classify:/** @param {import('../contracts/inventory-classification.js').ClassificationRequest} request */request=>{
        const view=domain?.inspect();
        return classifyInventory(request,view?.inventory??null,view?.window??null,inventoryTransactions.hasUnconfirmedClick);
      },
      block:blockObservation.read,visibleText:blockObservation.readText,redstone:createRedstoneObservation(blockObservation.read),
      interaction:interaction.read,routePreview:walking.preview}), actionAuthorization,
    notifications:notifications.port,openBlockScan:blockScans.open,
    openRegionObservation:()=>createRegionObservation(terrainObservation),
    openBuildPreview:()=>createBuildPreview({clock,block:blockObservation.read,face:interaction.read,occupied:entityObservation.occupied,
      snapshot(input,signal){
        const player=domain?.playerPort.snapshot(),feet=player?.position.position,eye=player?.body.eyePosition;
        if(!player||!feet||!eye||feet.x===null||feet.y===null||feet.z===null)return null;
        const origin={x:feet.x,y:feet.y,z:feet.z};
        const scope={x:Math.floor(feet.x),z:Math.floor(feet.z),radius:input.radius??8};
        const version=blockScans.version(scope,signal,false,true);
        const range=player.attributes.attributes.find(row=>row.key==='player.block_interaction_range')?.value;
        return version?{dimension:version.dimension,feet:origin,eye,revision:JSON.stringify([version.key,range])}:null;
      }}),
    openLightingObservation:()=>createLightingObservation(terrainObservation),
    openEntityObservation:entityObservation.open,
    openRecipeQuery:()=>createRecipeQuery(()=>domain?.recipePort.snapshot()??null,craftingControl.referenceFor),
    itemActions:Object.freeze({currentWindowGeneration:itemActions.currentWindowGeneration,prepareEat:itemActions.prepareEat,canReleaseItem:eating.canReleaseItem,
      prepareFishing:fishing.prepare,releaseFishing:fishing.releaseFishing,
      prepareSustain:sustained.prepareSustain,releaseSustainedItem:eating.releaseSustainedItem}),
    blockActions:Object.freeze({interact:blockApproach.interact,...blockWorkControl,redstone:operateRedstone,rest:operateRest,prepareTreatment:treatment.prepare}),
    workstationActions:Object.freeze({craft:craftingControl.craft,prepareCraft:craftingControl.prepare,prepareProcess:craftingControl.prepareProcess,
      prepareConfiguration:containerArrangement.prepareConfiguration,smelt:furnaceControl.smelt,collect:furnaceControl.collect}),
    bookControl,buildControl:Object.freeze({prepare:building.prepare,illuminate:illumination.prepare}),
    pickupControl:Object.freeze({prepare:pickup.prepare,prepareGather:gather.prepare,prepareFood:food.prepare}),
    merchantActions:Object.freeze({prepare:merchant.prepare}),
    entityActions:Object.freeze({prepare:entityCare.prepare}),meleeActions:Object.freeze({prepare:melee.prepare}),
    launcherActions:Object.freeze({prepare:launcher.prepare,holds:launcher.holds,stop:launcher.stop,canCancel:launcher.canCancel}),
    mountControl:Object.freeze({mount:mount.mount}),
    dismountControl:Object.freeze({dismount:dismount.dismount}),
    wakeControl:Object.freeze({wake:wake.wake}),
    chatControl:Object.freeze({send:chat.send}),
    windowControl:Object.freeze({close:closeWindow,prepareContainer:containerArrangement.prepareContainer,
      prepareStation:containerArrangement.prepareStation,
      open:/** @param {import('../contracts/kernel.js').Position} target @param {import('../contracts/kernel.js').ActionContext} context @param {number} leaseMs @param {boolean} [fixed] */
        (target,context,leaseMs,fixed)=>windowSession.open(context,leaseMs,()=>blockApproach.interact(target,context,fixed))
    }), inventoryActions:Object.freeze({
    currentWindowRef:()=>domain?.inventoryPort.window()?.window?.windowRef??null,
    equipment:changeEquipment,hotbar:selectHotbar,prepareDrop:drop.prepareDrop,prepareArrangement:containerArrangement.prepare,prepareStock:containerArrangement.prepare,
    transfer:/** @param {unknown} input @param {import('../contracts/kernel.js').ActionContext} context */(input,context)=>runInventoryAction('transfer',input,context),
    split:/** @param {unknown} input @param {import('../contracts/kernel.js').ActionContext} context */(input,context)=>runInventoryAction('split',input,context),
    swap:/** @param {unknown} input @param {import('../contracts/kernel.js').ActionContext} context */(input,context)=>runInventoryAction('swap',input,context),
    readProgress:/** @param {object} result */result=>inventoryResults.get(result)?.progress??null
  }),motionControl:Object.freeze({
    maxInputDurationMs:config.control.maxInputDurationMs,
    orient:orientMotion,
    input:inputMotion,
    jump:jumpMotion,
     reach:walkingControl.reach,prepareRail,prepareBoat:boats.prepare,prepareHorse:horses.prepare,prepareCamel:camels.prepare,portal:portal.traverse,preparePearl:pearl.prepare,follow:followControl.follow,patrol:patrolControl.patrol,flee:fleeControl.flee,
    stopMotion
  }),eventConfiguration: config.events, viewer: Object.freeze({ open: openViewer }), dispose,
    inspect: () => Object.freeze({ closing, session: session.inspect(), connections: connections.size, queue: queue.inspect(), failureDiagnostic }) });
}
