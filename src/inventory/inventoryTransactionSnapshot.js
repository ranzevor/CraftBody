import { playerWindowLayout } from './windowLayout.js';

/** @param {import('../contracts/player-inventory.js').PlayerInventorySnapshot} player
 * @param {import('../contracts/inventory-window.js').WindowSnapshot} windows
 * @returns {import('../contracts/inventory-transaction.js').InventoryTransactionSnapshot} */
export function inventoryTransactionSnapshot(player, windows) {
  if (player.scope.sessionRef !== windows.scope.sessionRef || player.scope.epoch !== windows.scope.epoch ||
      player.scope.configurationEpoch !== windows.scope.configurationEpoch || player.scope.dimensionEpoch !== windows.scope.dimensionEpoch ||
      player.scope.entityRevision !== windows.scope.entityRevision) throw new TypeError('玩家库存与窗口不属于同一实体。');
  const window = windows.window;
  return Object.freeze({
    scope: player.scope,
    windowId: window?.windowId ?? 0,
    windowRef: window?.windowRef ?? null,
    properties: window?.properties,
    generation: windows.generation,
    stateId: window ? window.stateId : player.stateId,
    lastSequence: Math.max(player.lastSequence, windows.lastSequence),
    lastFullSequence: window ? window.lastFullSequence : player.lastFullSequence,
    layout: window?.layout ?? playerWindowLayout,
    slots: window?.slots ?? player.slots,
    cursor: player.cursor,
  });
}
