/** @typedef {import('../../contracts/player-inventory.js').InventorySlot} Slot */

/** @param {ReturnType<typeof import('./registryRules.js').createRegistryRules>} rules
 * @returns {readonly import('../../contracts/viewer.js').ViewerBiome[]|null} */
export function projectGameViewBiomes(rules) {
  if(!rules.coverage.complete)return null;
  const entries=rules.entriesByRegistry('minecraft:worldgen/biome');
  if(entries===null)return null;
  return Object.freeze(entries.map((entryRef,id)=>{
    const value=/** @type {{temperature:number,downfall:number,effects:{grass_color:number|null,foliage_color:number|null,water_color:number,grass_color_modifier:'none'|'dark_forest'|'swamp'}}} */(rules.read('minecraft:worldgen/biome',entryRef));
    return Object.freeze({id,temperature:value.temperature,downfall:value.downfall,
      grassColor:value.effects.grass_color===null?null:value.effects.grass_color&0xffffff,
      foliageColor:value.effects.foliage_color===null?null:value.effects.foliage_color&0xffffff,
      waterColor:value.effects.water_color&0xffffff,grassColorModifier:value.effects.grass_color_modifier});
  }));
}

/** @param {Slot|null} source @param {number} slot @param {((id:string)=>string|null)|undefined} readItemName @returns {import('../../contracts/viewer.js').ViewerInventorySlot} */
function inventorySlot(source, slot, readItemName) {
  const base = { slot, item: null, count: source?.kind === 'empty' ? 0 : null, displayName: null, damage: null, maxDamage: null };
  if (source?.kind !== 'resolved') return Object.freeze({ ...base, status: source?.kind ?? 'unobserved' });
  const item = /** @type {import('./networkItemStack.js').NetworkItemStack} */ (source.value);
  const damage = item.components.find(component => component.type === 'minecraft:damage')?.value;
  const maximum = item.components.find(component => component.type === 'minecraft:max_damage')?.value;
  return Object.freeze({ ...base, status: 'resolved', item: item.id, count: item.count,
    displayName:readItemName?.(item.id)??null,
    damage: typeof damage === 'number' ? damage : null, maxDamage: typeof maximum === 'number' ? maximum : null });
}

/** 从同一当前世界生成观看投影，协议来源、NBT及控制端口不进入观看数据。
 * @param {{player:import('../../contracts/player-entity.js').PlayerEntitySnapshot,world:import('../../contracts/world-state.js').ChunkWorldPort,
 * inventory:import('../../contracts/player-inventory.js').PlayerInventorySnapshot,entities:import('../../contracts/entity-network.js').EntityNetworkSnapshot|null,
 * biomePalette?:readonly import('../../contracts/viewer.js').ViewerBiome[]|null,readItemName?:(id:string)=>string|null,isCurrent:()=>boolean}} input
 * @returns {import('../../contracts/game-view.js').GameViewCapture|null} */
export function captureGameView({ player, world, inventory, entities, biomePalette=null, readItemName, isCurrent }) {
  const position = player.position.position, dimension = world.snapshot().dimension;
  if (!world.captureSections || Object.values(position).some(value => value === null || !Number.isFinite(value)) || !isCurrent()) return null;
  const camera = Object.freeze({ x: /** @type {number} */ (position.x), y: /** @type {number} */ (position.y), z: /** @type {number} */ (position.z),
    yaw: /** @type {number} */ (position.yaw), pitch: /** @type {number} */ (position.pitch), eyeHeight: player.body.dimensions.eyeHeight });
  const scope = Object.freeze({ sessionRef: player.scope.sessionRef, epoch: player.scope.epoch, dimensionEpoch: player.scope.dimensionEpoch,
    dimensionRef: dimension.dimensionRef, minY: dimension.minY, height: dimension.worldHeight,
    hashedBiomeSeed:BigInt.asUintN(64,player.identity.spawnInfo.hashedBiomeSeed).toString(16).padStart(16,'0') });
  const sections = world.captureSections({ x: camera.x, y: camera.y, z: camera.z }, 512);
  const visible = (entities?.entities ?? []).slice(0, 4096).map(entity => Object.freeze({
    ref: entity.entityId + ':' + entity.incarnation, type: entity.type.name,
    x: entity.targetPosition.x, y: entity.targetPosition.y, z: entity.targetPosition.z,
    yaw: entity.rotation?.yaw ?? 0, pitch: entity.rotation?.pitch ?? 0
  }));
  if (!isCurrent()) return null;
  return Object.freeze({ scope, camera, sections, biomePalette, entities: Object.freeze(visible), isCurrent,
    inventory: Object.freeze({ selectedSlot: inventory.selected, slots: Object.freeze(inventory.slots.map((entry,slot)=>inventorySlot(entry,slot,readItemName))) }) });
}
