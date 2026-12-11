import { viewerProtocolVersion, viewerStateLimits } from '../contracts/viewer.js';
import { validateViewerBiomes } from './biomeColor.js';

/** @typedef {import('../contracts/viewer.js').ViewerScope} Scope */
/** @typedef {import('../contracts/viewer.js').ViewerCamera} Camera */
/** @typedef {import('../contracts/viewer.js').ViewerEntity} Entity */
/** @typedef {Readonly<{x:number,y:number,z:number,revision:number,blockStates:Uint32Array,skyLight:Uint8Array|null,blockLight:Uint8Array|null,biomeIds?:Uint32Array|null}>} Section */
/** @typedef {Readonly<{x:number,y:number,z:number,revision:number,biomeIds:Uint32Array}>} BiomeSection */
/** @typedef {Readonly<{scope:Scope,resourceRevision:string,camera:Camera|null,inventory:import('../contracts/viewer.js').ViewerInventory,biomePalette:readonly import('../contracts/viewer.js').ViewerBiome[]|null,sections:ReadonlyMap<string,Section>,biomes:ReadonlyMap<string,BiomeSection>,entities:ReadonlyMap<string,Entity>}>} State */
/** @typedef {{ref:string,state:State,sections:Map<string,Section>,biomes:Map<string,BiomeSection>,entities:Map<string,Entity>}} Pending */

export class ViewerStateError extends Error {
  /** @param {string} code */
  constructor(code) { super('观看状态需要重新同步。'); this.name = 'ViewerStateError'; this.code = code; }
}
/** @param {string} code @returns {never} */
function fail(code) { throw new ViewerStateError(code); }
/** @param {unknown} value @param {string[]} required @param {string[]} [optional] */
function record(value, required, optional = []) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) fail('invalidFrame');
  const descriptors = Object.getOwnPropertyDescriptors(value), keys = Reflect.ownKeys(descriptors);
  if (keys.some(key => typeof key !== 'string' || !required.includes(key) && !optional.includes(key)) ||
      required.some(key => !Object.hasOwn(descriptors, key)) || Object.values(descriptors).some(field => !Object.hasOwn(field, 'value'))) fail('invalidFrame');
  return /** @type {Record<string,any>} */ (value);
}
/** @param {unknown} value @param {number} minimum @param {number} maximum */
function integer(value, minimum, maximum) {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < minimum || value > maximum) fail('invalidFrame');
  return value;
}
/** @param {unknown} value @param {number} [maximum] */
function reference(value, maximum = 200) {
  if (typeof value !== 'string' || !value || value.length > maximum || /[\u0000-\u001f\u007f]/.test(value)) fail('invalidFrame');
  return value;
}
/** @param {unknown} value @param {number} maximum */
function list(value, maximum) {
  if (!Array.isArray(value) || value.length > maximum || Object.keys(value).length !== value.length) fail('invalidFrame');
  return value;
}
/** @param {unknown} value */
function scope(value) {
  const data = record(value, ['sessionRef', 'epoch', 'dimensionEpoch', 'dimensionRef', 'minY', 'height'], ['hashedBiomeSeed']);
  reference(data.sessionRef); reference(data.dimensionRef);
  integer(data.epoch, 1, Number.MAX_SAFE_INTEGER); integer(data.dimensionEpoch, 0, Number.MAX_SAFE_INTEGER);
  integer(data.minY, -2032, 2031); integer(data.height, 16, 4064);
  if (data.minY % 16 || data.height % 16 || data.minY + data.height > 2032) fail('invalidScope');
  if (data.hashedBiomeSeed !== undefined && data.hashedBiomeSeed !== null &&
      (typeof data.hashedBiomeSeed !== 'string' || !/^[0-9a-f]{16}$/.test(data.hashedBiomeSeed))) fail('invalidScope');
  return Object.freeze(/** @type {Scope} */ (data));
}
/** @param {Scope} left @param {Scope} right */
function sameScope(left, right) {
  return left.sessionRef === right.sessionRef && left.epoch === right.epoch && left.dimensionEpoch === right.dimensionEpoch &&
    left.dimensionRef === right.dimensionRef && left.minY === right.minY && left.height === right.height &&
    (left.hashedBiomeSeed ?? null) === (right.hashedBiomeSeed ?? null);
}
/** @param {unknown} value */
function camera(value) {
  if (value === null) return null;
  const data = record(value, ['x', 'y', 'z', 'yaw', 'pitch', 'eyeHeight']);
  for (const name of ['x', 'y', 'z', 'yaw', 'pitch', 'eyeHeight']) if (typeof data[name] !== 'number' || !Number.isFinite(data[name])) fail('invalidCamera');
  if (Math.abs(data.x) > 33554432 || Math.abs(data.z) > 33554432 || Math.abs(data.y) > 33554432 ||
      data.eyeHeight < 0 || data.eyeHeight > Math.fround(Math.fround(1.62) * 16) || data.pitch < -90 || data.pitch > 90) fail('invalidCamera');
  return Object.freeze(/** @type {Camera} */ (data));
}
/** @param {unknown} value @param {Scope} current */
function section(value, current) {
  const data = record(value, ['x', 'y', 'z', 'revision', 'blockStates', 'skyLight', 'blockLight'], ['biomeIds']);
  integer(data.x, -2097152, 2097151); integer(data.z, -2097152, 2097151);
  integer(data.y, current.minY / 16, (current.minY + current.height) / 16 - 1); integer(data.revision, 0, Number.MAX_SAFE_INTEGER);
  if (list(data.blockStates, 4096).length !== 4096) fail('invalidSection');
  const blockStates = Uint32Array.from(data.blockStates, value => integer(value, 0, 2147483647));
  /** @param {unknown} input */
  function light(input) {
    if (input === null) return null;
    if (list(input, 2048).length !== 2048) fail('invalidSection');
    return Uint8Array.from(/** @type {number[]} */ (input), value => integer(value, 0, 255));
  }
  let biomeIds = null;
  if (data.biomeIds !== undefined && data.biomeIds !== null) {
    if (list(data.biomeIds, 64).length !== 64) fail('invalidBiomes');
    biomeIds = Uint32Array.from(data.biomeIds, value => integer(value, 0, 2147483647));
  }
  return Object.freeze({ x: data.x, y: data.y, z: data.z, revision: data.revision, blockStates,
    skyLight: light(data.skyLight), blockLight: light(data.blockLight), biomeIds });
}
/** @param {unknown} value @param {Scope} current @returns {BiomeSection} */
function biomeSection(value, current) {
  const data = record(value, ['x', 'y', 'z', 'revision', 'biomeIds']);
  integer(data.x, -2097152, 2097151); integer(data.z, -2097152, 2097151);
  integer(data.y, current.minY / 16, (current.minY + current.height) / 16 - 1); integer(data.revision, 0, Number.MAX_SAFE_INTEGER);
  if (list(data.biomeIds, 64).length !== 64) fail('invalidBiomes');
  return Object.freeze({ x: data.x, y: data.y, z: data.z, revision: data.revision,
    biomeIds: Uint32Array.from(data.biomeIds, value => integer(value, 0, 2147483647)) });
}
/** @param {unknown} value */
function entity(value) {
  const data = record(value, ['ref', 'type', 'x', 'y', 'z', 'yaw', 'pitch']); reference(data.ref); reference(data.type);
  for (const name of ['x', 'y', 'z', 'yaw', 'pitch']) if (typeof data[name] !== 'number' || !Number.isFinite(data[name])) fail('invalidEntity');
  if (Math.abs(data.x) > 33554432 || Math.abs(data.y) > 33554432 || Math.abs(data.z) > 33554432) fail('invalidEntity');
  return Object.freeze(/** @type {Entity} */ (data));
}
/** @param {unknown} value @returns {import('../contracts/viewer.js').ViewerInventory} */
function inventory(value) {
  if (value === null) return null;
  const data = record(value, ['selectedSlot', 'slots']);
  if (data.selectedSlot !== null) integer(data.selectedSlot, 0, 8);
  const slots = list(data.slots, 46).map(raw => {
    const slot = record(raw, ['slot', 'status', 'item', 'count', 'displayName', 'damage', 'maxDamage']);
    integer(slot.slot, 0, 45);
    if (!['resolved', 'empty', 'unobserved', 'unresolved'].includes(slot.status)) fail('invalidInventory');
    if (slot.item !== null) reference(slot.item, 256);
    if (slot.displayName !== null && (typeof slot.displayName !== 'string' || slot.displayName.length > 4096)) fail('invalidInventory');
    if (slot.count !== null) integer(slot.count, 0, 2147483647);
    if (slot.damage !== null) integer(slot.damage, 0, 2147483647);
    if (slot.maxDamage !== null) integer(slot.maxDamage, 1, 2147483647);
    if (slot.status === 'resolved' && (slot.item === null || slot.count === null || slot.count < 1) ||
        slot.status === 'empty' && (slot.item !== null || slot.count !== 0) ||
        ['unobserved', 'unresolved'].includes(slot.status) && (slot.item !== null || slot.count !== null) ||
        slot.status !== 'resolved' && [slot.displayName, slot.damage, slot.maxDamage].some(value => value !== null)) fail('invalidInventory');
    return Object.freeze(/** @type {import('../contracts/viewer.js').ViewerInventorySlot} */ (slot));
  });
  if (new Set(slots.map(slot => slot.slot)).size !== slots.length) fail('invalidInventory');
  return Object.freeze({ selectedSlot: data.selectedSlot, slots: Object.freeze(slots) });
}
/** @param {Readonly<{x:number,y:number,z:number}>} value */
export function viewerSectionKey(value) { return value.x + ',' + value.y + ',' + value.z; }

/** 单连接的只读状态归约器，快照完成前不发布分批状态。 */
export function createViewerState() {
  /** @type {State|null} */ let current = null;
  /** @type {Pending|null} */ let pending = null;
  /** @type {string|null} */ let streamRef = null;
  let sequence = -1, awaitingSnapshot = true;
  /** @param {string} text */
  function accept(text) {
    if (typeof text !== 'string' || new TextEncoder().encode(text).length > viewerStateLimits.messageBytes) fail('messageTooLarge');
    let message;
    try { message = JSON.parse(text); } catch { fail('invalidFrame'); }
    const common = ['schemaVersion', 'streamRef', 'sequence', 'type'];
    const fields = /** @type {Record<string,string[]>} */ ({ snapshotStart: ['snapshotRef', 'resourceRevision', 'scope', 'camera', 'inventory'],
      snapshotSection: ['snapshotRef', 'section'], snapshotBiomes: ['snapshotRef', 'biomes'], snapshotEntities: ['snapshotRef', 'entities'], snapshotEnd: ['snapshotRef'],
      update: ['scope'], effects: ['scope', 'effects'] });
    if (!message || message.schemaVersion !== viewerProtocolVersion || !Object.hasOwn(fields, message.type)) fail('invalidFrame');
    const data = record(message, [...common, ...fields[message.type]], message.type === 'update' ? ['camera', 'sections', 'unloadedSections', 'biomes', 'unloadedBiomes', 'entities', 'removedEntities', 'inventory'] : message.type === 'snapshotStart' ? ['biomePalette'] : []);
    reference(data.streamRef); integer(data.sequence, 0, Number.MAX_SAFE_INTEGER);
    if (!awaitingSnapshot && data.streamRef === streamRef && data.sequence <= sequence) return { status: 'ignored', state: current, effects: [] };
    if (data.type === 'snapshotStart') {
      if (!awaitingSnapshot && data.streamRef === streamRef && data.sequence !== sequence + 1) fail('sequenceGap');
      const nextScope = scope(data.scope); reference(data.snapshotRef); reference(data.resourceRevision, 128);
      if (current && nextScope.sessionRef === current.scope.sessionRef &&
          (nextScope.epoch < current.scope.epoch || nextScope.epoch === current.scope.epoch && nextScope.dimensionEpoch < current.scope.dimensionEpoch)) fail('staleScope');
      const sections = new Map(), biomes = new Map(), entities = new Map();
      const biomePalette = validateViewerBiomes(data.biomePalette);
      pending = { ref: data.snapshotRef, sections, biomes, entities, state: Object.freeze({ scope: nextScope,
        resourceRevision: data.resourceRevision, camera: camera(data.camera), inventory: inventory(data.inventory), biomePalette, sections, biomes, entities }) };
      if (current && !sameScope(current.scope, nextScope)) current = null;
      streamRef = data.streamRef; sequence = data.sequence; awaitingSnapshot = false;
      return { status: 'staging', state: current, effects: [] };
    }
    if (awaitingSnapshot || data.streamRef !== streamRef || data.sequence !== sequence + 1) fail('sequenceGap');
    if (data.type.startsWith('snapshot')) {
      if (!pending || data.snapshotRef !== pending.ref) fail('snapshotMismatch');
      if (data.type === 'snapshotSection') {
        const value = section(data.section, pending.state.scope), key = viewerSectionKey(value);
        if (pending.sections.has(key) || pending.sections.size === viewerStateLimits.sections) fail('snapshotCapacity');
        pending.sections.set(key, value);
      } else if (data.type === 'snapshotBiomes') {
        const batch = list(data.biomes, viewerStateLimits.biomeBatch).map(value => biomeSection(value, /** @type {Pending} */ (pending).state.scope));
        if (pending.biomes.size + batch.length > viewerStateLimits.biomes || new Set(batch.map(viewerSectionKey)).size !== batch.length ||
            batch.some(value => pending?.biomes.has(viewerSectionKey(value)))) fail('snapshotCapacity');
        for (const value of batch) pending.biomes.set(viewerSectionKey(value), value);
      } else if (data.type === 'snapshotEntities') {
        const batch = list(data.entities, viewerStateLimits.entityBatch).map(entity);
        if (pending.entities.size + batch.length > viewerStateLimits.entities || new Set(batch.map(value => value.ref)).size !== batch.length || batch.some(value => pending?.entities.has(value.ref))) fail('snapshotCapacity');
        for (const value of batch) pending.entities.set(value.ref, value);
      } else { current = pending.state; pending = null; }
      sequence = data.sequence;
      return { status: pending ? 'staging' : 'snapshot', state: current, effects: [] };
    }
    if (pending || !current || !sameScope(current.scope, scope(data.scope))) fail('staleScope');
    if (data.type === 'effects') {
      const effects = list(data.effects, viewerStateLimits.effects).map(value => {
        const effect = record(value, ['name', 'x', 'y', 'z', 'remainingMs', 'data']);
        integer(effect.remainingMs, 0, 10000);
        for (const name of ['x', 'y', 'z']) if (typeof effect[name] !== 'number' || !Number.isFinite(effect[name])) fail('invalidEffect');
        if (effect.name === 'particle') {
          const detail = record(effect.data, ['color', 'size', 'count', 'velocity']);
          integer(detail.color, 0, 16777215); integer(detail.count, 1, 128);
          if (typeof detail.size !== 'number' || !Number.isFinite(detail.size) || detail.size <= 0 || detail.size > 2 ||
              list(detail.velocity, 3).length !== 3 || detail.velocity.some((/** @type {unknown} */ value) => typeof value !== 'number' || !Number.isFinite(value) || Math.abs(value) > 32)) fail('invalidEffect');
        } else if (effect.name === 'damage') {
          const detail = record(effect.data, ['entityRef', 'strength']);
          if (detail.entityRef !== null) reference(detail.entityRef);
          if (typeof detail.strength !== 'number' || !Number.isFinite(detail.strength) || detail.strength < 0 || detail.strength > 1) fail('invalidEffect');
        } else fail('unsupportedEffect');
        return effect;
      });
      sequence = data.sequence; return { status: 'effects', state: current, effects: effects.filter(value => value.remainingMs > 0) };
    }
    const sections = new Map(current.sections), biomes = new Map(current.biomes), entities = new Map(current.entities);
    const additions = Object.hasOwn(data, 'sections') ? list(data.sections, viewerStateLimits.sectionBatch).map(value => section(value, /** @type {State} */ (current).scope)) : [];
    const removals = Object.hasOwn(data, 'unloadedSections') ? list(data.unloadedSections, viewerStateLimits.sections).map(value => {
      const point = record(value, ['x', 'y', 'z']);
      integer(point.x, -2097152, 2097151); integer(point.z, -2097152, 2097151); integer(point.y, -128, 127); return viewerSectionKey(/** @type {any} */ (point));
    }) : [];
    const entityAdditions = Object.hasOwn(data, 'entities') ? list(data.entities, viewerStateLimits.entityBatch).map(entity) : [];
    const entityRemovals = Object.hasOwn(data, 'removedEntities') ? list(data.removedEntities, viewerStateLimits.entities).map(value => reference(value)) : [];
    const biomeAdditions = Object.hasOwn(data, 'biomes') ? list(data.biomes, viewerStateLimits.biomeBatch).map(value => biomeSection(value, /** @type {State} */ (current).scope)) : [];
    const biomeRemovals = Object.hasOwn(data, 'unloadedBiomes') ? list(data.unloadedBiomes, viewerStateLimits.biomes).map(value => {
      const point = record(value, ['x', 'y', 'z']);
      integer(point.x, -2097152, 2097151); integer(point.z, -2097152, 2097151); integer(point.y, -128, 127); return viewerSectionKey(/** @type {any} */ (point));
    }) : [];
    if (new Set(additions.map(viewerSectionKey)).size !== additions.length || new Set(removals).size !== removals.length ||
        additions.some(value => removals.includes(viewerSectionKey(value))) || new Set(entityAdditions.map(value => value.ref)).size !== entityAdditions.length ||
        new Set(entityRemovals).size !== entityRemovals.length || entityAdditions.some(value => entityRemovals.includes(value.ref)) ||
        new Set(biomeAdditions.map(viewerSectionKey)).size !== biomeAdditions.length || new Set(biomeRemovals).size !== biomeRemovals.length ||
        biomeAdditions.some(value => biomeRemovals.includes(viewerSectionKey(value)))) fail('invalidUpdate');
    for (const key of removals) sections.delete(key);
    for (const value of additions) {
      const previous = sections.get(viewerSectionKey(value));
      if (previous && value.revision <= previous.revision) fail('staleSection');
      sections.set(viewerSectionKey(value), value);
    }
    for (const key of entityRemovals) entities.delete(key);
    for (const value of entityAdditions) entities.set(value.ref, value);
    for (const key of biomeRemovals) biomes.delete(key);
    for (const value of biomeAdditions) {
      const previous = biomes.get(viewerSectionKey(value));
      if (previous && value.revision <= previous.revision) fail('staleBiome');
      biomes.set(viewerSectionKey(value), value);
    }
    if (sections.size > viewerStateLimits.sections || biomes.size > viewerStateLimits.biomes || entities.size > viewerStateLimits.entities) fail('snapshotCapacity');
    const nextCamera = Object.hasOwn(data, 'camera') ? camera(data.camera) : current.camera;
    current = Object.freeze({ ...current, camera: nextCamera, sections, biomes, entities, ...(Object.hasOwn(data, 'inventory') ? { inventory: inventory(data.inventory) } : {}) });
    sequence = data.sequence; return { status: 'update', state: current, effects: [] };
  }
  return Object.freeze({ accept, snapshot: () => current, resources: () => pending?.state.resourceRevision ?? current?.resourceRevision ?? null, position: () => ({ streamRef, sequence }),
    reset(clear = false) { pending = null; streamRef = null; sequence = -1; awaitingSnapshot = true; if (clear) current = null; } });
}
