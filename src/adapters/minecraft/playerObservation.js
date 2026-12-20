import { snapshotBoundedJson } from '../../contracts/bounded-json.js';
import { requireCompleteComponentDomain } from './componentDomain.js';

/** @typedef {import('../../contracts/player-inventory.js').InventorySlot} Slot */
/** @typedef {import('../../contracts/player-application.js').PlayerData} Result */
/** @typedef {import('./componentDomain.js').ComponentDomain} Component */
/** @typedef {ReturnType<ReturnType<typeof import('./minecraftDomain.js').createMinecraftDomain>['inspect']>} DomainState */
/** @typedef {Pick<DomainState,'disposed'|'player'|'inventory'|'world'> & Partial<Pick<DomainState,'window'|'gameStatus'>>} ObservationState */

/** 只投影游戏可见文本，编译选择器、NBT路径、来源身份与回调不进入玩家结果。
 * @param {unknown} value @returns {unknown} */
function text(value) {
  const root = requireCompleteComponentDomain(value);
  let nodes = 0;
  /** @param {Component} node @param {number} depth @returns {Record<string,unknown>} */
  function visit(node, depth) {
    if (++nodes > 256 || depth > 16) throw new RangeError('物品名称超过玩家显示限额。');
    const c = node.contents;
    let content;
    switch (c.type) {
      case 'text': content = { type: c.type, text: c.text }; break;
      case 'translatable': content = { type: c.type, key: c.translate, fallback: c.fallback, arguments: c.with.map(value => {
        if ('contents' in value) return visit(value, depth + 1);
        if (++nodes > 256 || depth + 1 > 16) throw new RangeError('物品名称超过玩家显示限额。');
        return { type: value.type, value: typeof value.value === 'bigint' ? value.value.toString() : value.value };
      }) }; break;
      case 'keybind': content = { type: c.type, key: c.keybind }; break;
      case 'score': content = { type: c.type, name: c.name, objective: c.objective }; break;
      case 'selector': content = { type: c.type, selector: c.selector, separator: c.separator ? visit(c.separator, depth + 1) : null }; break;
      case 'nbt': {
        const source = c.source;
        content = { type: c.type, path: c.nbt, interpret: c.interpret, source: source.type === 'entity' ? { type: source.type, entity: source.entity } :
          source.type === 'block' ? { type: source.type, block: source.block } : { type: source.type, storage: source.storage },
          separator: c.separator ? visit(c.separator, depth + 1) : null }; break;
      }
    }
    return { content, siblings: node.siblings.map(child => visit(child, depth + 1)) };
  }
  return snapshotBoundedJson(visit(root, 0), { maxDepth: 24 });
}
/** @typedef {{target:Record<string,any>,value:unknown,field?:'customName'|'title'}} NameCandidate */
/** @param {unknown} value */
function displayCost(value) {
  const pending = [value]; let nodes = 0;
  while (pending.length) {
    const next = pending.pop(); nodes++;
    if (next && typeof next === 'object') pending.push(...Object.values(next));
  }
  return { nodes, bytes: Buffer.byteLength(JSON.stringify(value), 'utf8') };
}
/** 名称共享本次观察的显示预算；为应用与MCP外壳预留节点、深度和编码空间。
 * 固定游戏事实先投影，名称按槽位顺序逐个准入，不能令整次观察因名称超限失败。
 * @param {Record<string,any>} result @param {NameCandidate[]} names @returns {Result} */
function finishItems(result, names) {
  const base = displayCost(snapshotBoundedJson(result));
  let remainingNodes = 4000 - base.nodes, remainingBytes = 60000 - base.bytes;
  for (const name of names) {
    const field=name.field??'customName',status=field+'Status';
    const absent=displayCost({[status]:'unavailable',[field]:null});
    try {
      const projected = text(name.value), cost = displayCost({ [status]: 'observed', [field]: projected });
      const nodes = cost.nodes - absent.nodes, bytes = cost.bytes - absent.bytes;
      if (nodes > remainingNodes || bytes > remainingBytes) continue;
      remainingNodes -= nodes; remainingBytes -= bytes;
      name.target[field] = projected; name.target[status] = 'observed';
    } catch { /* 名称不可显示不影响已解析物品及其余槽位。 */ }
  }
  return /** @type {Result} */ (snapshotBoundedJson(result));
}
/** @param {Slot|null} slot @param {NameCandidate[]} names @param {((id:string)=>string|null)|undefined} readItemName @returns {Record<string,any>} */
function item(slot, names, readItemName) {
  if (slot === null) return { status: 'unobserved', item: null };
  if (slot.kind === 'empty') return { status: 'empty', item: null };
  if (slot.kind === 'unresolved') return { status: 'unresolved', item: null, reason: 'itemStackUnavailable' };
  const value = /** @type {{id:string,count:number,components:readonly {type:string,value:unknown}[]}} */ (slot.value);
  const maximum = value.components.find(component => component.type === 'minecraft:max_stack_size');
  const repair = value.components.find(component => component.type === 'minecraft:repair_cost');
  const custom = value.components.find(component => component.type === 'minecraft:custom_name');
  /** @type {Record<string,any>} */
  const projected = { id: value.id, displayName:readItemName?.(value.id)??null, count: value.count, componentTypes: value.components.map(component => component.type),
    maximumStackSize: maximum?.value ?? null, repairCost: repair?.value ?? null,
    customNameStatus: custom ? 'unavailable' : 'absent', customName: null };
  if (custom) names.push({ target: projected, value: custom.value });
  return { status: 'resolved', item: projected };
}

/** @param {{domain:Readonly<{inspect:()=>ObservationState,riding?:()=>boolean|null}>,readItemName?:(id:string)=>string|null}} options
 * @returns {import('../../contracts/player-application.js').PlayerObservationPort} */
export function createPlayerObservations({ domain,readItemName }) {
  function current() {
    const state = domain.inspect();
    if (state.disposed) throw new Error('游戏状态已释放。');
    return state;
  }
  function player() {
    const state = current().player;
    if (!state) return Object.freeze({ status: 'unobserved', player: null });
    const position = state.position.position;
    const coordinatesKnown = position.x !== null && position.y !== null && position.z !== null;
    const rotationObserved = state.position.lastCorrection !== null;
    return /** @type {Result} */ (snapshotBoundedJson({ status: state.coverage.player ? 'observed' : 'partial', player: {
      gameMode: ['survival', 'creative', 'adventure', 'spectator'][state.abilities.gamemode],
      dimension: state.identity.spawnInfo.dimensionRef,
      pose:state.body.lastPoseInput!==null||state.position.source==='physics'?state.body.pose:null,
      riding:state.deathObserved?null:domain.riding?.()??null,
      position: coordinatesKnown ? { x: position.x, y: position.y, z: position.z,
        yaw: rotationObserved ? position.yaw : null, pitch: rotationObserved ? position.pitch : null } : null,
      ...(coordinatesKnown ? {} : { positionReason: 'not_synced' }),
      positionConfirmed: state.coverage.position, dead: state.deathObserved
    } }));
  }
  function survival() {
    const observation=current(),state=observation.player;
    if (!state) return Object.freeze({ status: 'unobserved', survival: null });
    const air=state.metadata.entries.find(row=>row.key===1&&row.name==='airSupply'&&row.type==='int');
    const airSupply=air?.source.kind==='serverMetadata'&&typeof air.value==='number'&&Number.isInteger(air.value)?air.value:null;
    const healthObserved = state.vitals.client.healthSource.kind !== 'default', foodObserved = state.coverage.healthInput;
    const healthKnown = healthObserved && Number.isFinite(state.vitals.client.health);
    const saturationKnown = foodObserved && Number.isFinite(state.vitals.client.saturation);
    return /** @type {Result} */ (snapshotBoundedJson({
      status: healthKnown && foodObserved && saturationKnown ? 'observed' : 'partial', survival: {
        health: healthKnown ? state.vitals.client.health : null,
        ...(!healthKnown ? { healthReason: healthObserved ? 'non_finite' : 'not_synced' } : {}),
        food: foodObserved ? state.vitals.client.food : null,
        ...(!foodObserved ? { foodReason: 'not_synced' } : {}),
        saturation: saturationKnown ? state.vitals.client.saturation : null,
        ...(!saturationKnown ? { saturationReason: foodObserved ? 'non_finite' : 'not_synced' } : {}),
        healthObserved, foodObserved, airSupply,experience:observation.gameStatus?.experience??null,
        activeEffects:state.effects.effects.map(({effect,amplifier,durationTicks})=>({effect,amplifier,durationTicks})),
        dead: state.deathObserved, flying: state.abilities.client.flying, invulnerable: state.abilities.client.invulnerable
      }
    }));
  }
  function death() {
    const state = current().player;
    if (!state) return Object.freeze({ status: 'unobserved', death: null });
    const location = state.identity.spawnInfo.deathLocation;
    return /** @type {Result} */ (snapshotBoundedJson({
      status: 'observed', death: { dead: state.deathObserved, lastDeathLocation: location ? {
        dimension: location.dimensionRef, position: { ...location.position }
      } : null }
    }));
  }
  function world() {
    const observation=current(),state=observation.world;
    if (!state) return Object.freeze({ status: 'unobserved', world: null });
    return /** @type {Result} */ (snapshotBoundedJson({
      status: 'observed', world: { dimension: state.dimension.dimensionRef, dimensionType: state.dimension.dimensionTypeRef,
        minY: state.dimension.minY, height: state.dimension.worldHeight, loadedColumns: state.columnCount,
        time:observation.gameStatus?.time??null,
        weather:observation.gameStatus?.weather??{raining:null,rainLevel:null,thunderLevel:null} }
    }));
  }
  function inventory() {
    const state = current().inventory;
    if (!state) return Object.freeze({ status: 'unobserved', inventory: null });
    /** @type {NameCandidate[]} */ const names = [];
    return finishItems({ status: state.complete && state.selected !== null ? 'observed' : 'partial', inventory: {
      selectedHotbarSlot: state.selected, externalWindowActive: state.externalWindowId !== null,
      slots: state.slots.map((entry, slot) => ({ slot, ...item(entry, names,readItemName) })), cursor: item(state.cursor, names,readItemName)
    } }, names);
  }
  function equipment() {
    const state = current().inventory;
    if (!state) return Object.freeze({ status: 'unobserved', equipment: null });
    if (state.externalWindowId !== null) return Object.freeze({ status: 'unavailable', reason: 'externalWindowActive', equipment: null });
    const slots = { main: state.selected === null ? null : state.selected + 36, off: 45, head: 5, torso: 6, legs: 7, feet: 8 };
    /** @type {NameCandidate[]} */ const names = [];
    return finishItems({
      status: state.complete && state.selected !== null ? 'observed' : 'partial',
      equipment: Object.fromEntries(Object.entries(slots).map(([name, index]) => [name, index === null ?
        { slot: null, status: 'unobserved', item: null, reason: 'selectionUnknown' } : { slot: index, ...item(state.slots[index], names,readItemName) }]))
    }, names);
  }
  /** @param {number} offset @param {number} limit */
  function window(offset,limit) {
    if(!Number.isInteger(offset)||offset<0||offset>32766||!Number.isInteger(limit)||limit<1||limit>45)throw new RangeError('窗口分页范围无效。');
    const state=current(),opened=state.window?.window;
    if(!opened)return Object.freeze({status:state.player?'closed':'unobserved',window:null});
    /** @type {NameCandidate[]} */const names=[];
    /** @type {Record<string,any>[]} */const slots=[];
    const value={windowRef:opened.windowRef,type:opened.layout.type,titleStatus:opened.title===null?'absent':'unavailable',title:null,
      slotCount:opened.slots.length,offset,hasMore:false,slots,cursor:item(opened.cursor,names,readItemName)};
    for(let index=offset;index<Math.min(offset+limit,opened.slots.length);index++){
      const previousNames=names.length;
      slots.push({slot:index,...item(opened.slots[index],names,readItemName)});
      const cost=displayCost(value);
      if(cost.nodes>3500||cost.bytes>45000){slots.pop();names.length=previousNames;break;}
    }
    value.hasMore=offset+slots.length<opened.slots.length;
    if(opened.title!==null)names.unshift({target:value,value:opened.title,field:'title'});
    return finishItems({status:opened.complete?'observed':'partial',window:value},names);
  }
  /** @param {number} slot */
  function readItem(slot) {
    if (!Number.isInteger(slot) || slot < 0 || slot > 45) throw new RangeError('背包槽位必须在0至45之间。');
    const state = current().inventory;
    if (!state) return Object.freeze({ status: 'unobserved', slot, item: null });
    if (state.externalWindowId !== null) return Object.freeze({ status: 'unavailable', reason: 'externalWindowActive', slot, item: null });
    /** @type {NameCandidate[]} */ const names = [];
    return finishItems({ slot, ...item(state.slots[slot], names,readItemName) }, names);
  }
  return Object.freeze({ player, survival, death, world, inventory, equipment, item: readItem, window });
}
