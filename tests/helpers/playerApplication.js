import requirements from '../../docs/requirements.json' with { type:'json' };
import { playerCatalog } from '../../src/contracts/player-catalog.js';
import { createPlayerApplication } from '../../src/application/playerTools.js';
import { createActionQueue } from '../../src/scheduler/actionQueue.js';
import { createContextFactory } from '../../src/application/actionContext.js';
import { createOperationScope } from '../../src/application/operationScope.js';
import { createPlayerObservations } from '../../src/adapters/minecraft/playerObservation.js';
import { createPlayerEntity } from '../../src/world/playerEntity.js';

/** 优先检查矩阵中未接入的意图。全部接入后使用夹具中真实缺少的窗口控制端口。
 * 关窗可无参执行，仍能区分端口未启用、缺参和未知意图。 */
export function unavailableCapability(){
  const ready=new Set([...requirements.initialSourceRelease.implementedIntents,...requirements.unreleasedImplementedIntents]);
  for(const {name,intents} of playerCatalog.tools)for(const {intent} of intents){
    if(!ready.has(name+'.'+intent))return {name,intent};
  }
  return {name:'access_object',intent:'close'};
}
import { createPlayerInventory } from '../../src/inventory/playerInventory.js';
import { createMinecraftInventory } from '../../src/adapters/minecraft/minecraftInventory.js';
import { playerLogin } from './playerIdentity.js';
import { FakeClock } from './fakeClock.js';

/** 应用层离线装配；会话就绪是测试前提，不能作为连接或真实游戏验收证据。
 * @param {{clock?:import('../../src/contracts/kernel.js').ClockPort,allowed?:string[],defaultBot?:string|null,unknownEffects?:boolean,maxRetained?:number,observeHealth?:boolean,maxTimeoutMs?:number,inventoryTransfer?:NonNullable<import('../../src/contracts/player-application.js').OwnedPlayerBot['inventoryActions']>['transfer'],inventoryActions?:import('../../src/contracts/player-application.js').InventoryActionsPort}} [options] */
export function playerApplicationFixture({ clock = new FakeClock(), allowed = ['A', 'B'], defaultBot = 'A', unknownEffects = false, maxRetained = 8, observeHealth = true, maxTimeoutMs = 1000, inventoryTransfer, inventoryActions } = {}) {
  const bots = ['A', 'B'].map(name => {
    /** @type {import('../../src/contracts/kernel.js').SessionSnapshot} */
    let state = { sessionRef: 'private-' + name, epoch: 1, dimensionEpoch: 1, executionGeneration: 1,
      state: 'ready', gameVersion: '1.21.1', dimensionRef: 'minecraft:overworld', isolated: false };
    let connects = 0, disconnects = 0;
    const isolate = () => { state = { ...state, isolated: true, state: 'isolated' }; };
    const contexts = createContextFactory({ sessionRef: state.sessionRef, botRef: name, clock, getSnapshot: () => state,
      permissions: ['observe'], cleanupTimeoutMs: 100, advanceExecution: () => {}, settleExecution: async () => true, isolate });
    const operations = createOperationScope({ contexts, clock, settleEffects: () => ({ confirmedChanges: [], unknownEffects: unknownEffects ? [{ effectRef: Object.freeze({}), description: { kind: /** @type {const} */ ('motion'), targetRef: null }, submission: /** @type {const} */ ('uncertain') }] : [] }), isolate });
    const queue = createActionQueue({ clock, contexts, operations, maxQueued: 3, maxRetained, defaultTimeoutMs: maxTimeoutMs, isolate });
    const input = playerLogin({ scope: { sessionRef: state.sessionRef, epoch: 1, configurationEpoch: 1, dimensionEpoch: 1, entityRevision: 1 } });
    const player = createPlayerEntity({ identityInput: input, clock, isCurrent: () => true,
      onPositionInvalidation: () => true, onDeath: () => true });
    if (observeHealth) player.applyHealth({ sequence: 2, health: name === 'A' ? 17 : 9, food: 18, saturation: 3 });
    const inventory = createMinecraftInventory(createPlayerInventory, { scope: input.scope, isCurrent: () => true });
    inventory.applyWindowItems({ sequence: 3, windowId: 0, stateId: 0, items: Array.from({ length: 46 }, () => ({ itemCount: 0 })), carriedItem: { itemCount: 0 } });
    const observations = createPlayerObservations({ domain: { inspect: () => ({
      disposed: false, configurationEpoch: 1, sequence: 3, entityRevision: 1, entities: null, world: null,
      registry: /** @type {any} */ ({}), tags: /** @type {any} */ ({}), player: player.snapshot(), inventory: inventory.snapshot(), disconnectInput: null
    }) } });
    /** @type {Set<(event:import('../../src/contracts/player-application.js').PlayerLifecycleEvent)=>unknown>} */ const lifecycle = new Set();
    let lifecycleSequence = 0;
    const session = {
      /** @param {(event:import('../../src/contracts/player-application.js').PlayerLifecycleEvent)=>unknown} listener */
      subscribeEvents: listener => { lifecycle.add(listener); return () => { lifecycle.delete(listener); }; },
      inspect: () => state,
      connect: () => { connects++; return { status: 'accepted', reason: 'alreadyConnected' }; },
      disconnect: () => { disconnects++; state = { ...state, state: 'idle' }; contexts.invalidateAll('disconnected'); queue.invalidate('disconnected'); for (const listener of lifecycle) listener({ schemaVersion: 1, sequence: ++lifecycleSequence, type: 'disconnected', snapshot: state, reason: 'disconnected' }); return { status: 'accepted', reason: 'closed' }; }
    };
    const actions = inventoryActions ?? (inventoryTransfer ? { transfer: inventoryTransfer } : null);
    return { name, username: name + 'Player', session, queue, observations, ...(actions ? {inventoryActions:actions} : {}), actionAuthorization: { botRef: name, permissions: ['observe'] },
      contexts, operations, player, inventory, get connects() { return connects; }, get disconnects() { return disconnects; } };
  });
  const application = createPlayerApplication({ bots, allowedBotNames: allowed, defaultBotName: defaultBot, maxTimeoutMs, eventOptions: { clock } });
  async function close() {
    await application.dispose();
    await Promise.all(bots.map(bot => bot.queue.dispose()));
    await Promise.all(bots.map(bot => bot.operations.dispose()));
    for (const bot of bots) { bot.contexts.dispose(); bot.player.dispose(); bot.inventory.dispose(); }
  }
  return { application, bots, clock, close };
}
