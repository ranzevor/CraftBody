import { randomUUID } from 'node:crypto';

/** @typedef {import('../contracts/game-view.js').GameViewCapture} Capture */
/** @typedef {import('../contracts/viewer.js').ViewerMessage} Message */
/** @param {Readonly<{x:number,y:number,z:number}>} section */
function sectionKey(section) { return section.x + ',' + section.y + ',' + section.z; }
/** @param {Capture} capture */
function scopeKey(capture) { return JSON.stringify({scope:capture.scope,biomes:capture.biomePalette??null}); }

/** 逐帧拉取提供背压；同一捕获完成后才发送增量，切换维度废弃旧捕获。
 * @param {{capture:()=>Capture|null,clock:import('../contracts/kernel.js').ClockPort,resourceRevision:string,signal?:AbortSignal}} options */
export function createGameViewerStream({ capture, clock, resourceRevision, signal }) {
  if (!/^[a-f0-9]{64}$/.test(resourceRevision) || signal && !(signal instanceof AbortSignal)) throw new TypeError('观看流需要素材版本及取消信号。');
  const controller = new AbortController(), streamRef = randomUUID();
  let sequence = 0, pulling = false, closed = false, lastEmission = clock.nowMonoMs();
  /** @type {Promise<void>|null} */ let closing = null;
  const abort = () => controller.abort();
  if (signal?.aborted) abort(); else signal?.addEventListener('abort', abort, { once: true });
  /** @param {Omit<Message,'schemaVersion'|'streamRef'|'sequence'>|Record<string,unknown>} value @returns {Message} */
  function frame(value) {
    if (sequence >= Number.MAX_SAFE_INTEGER) throw new RangeError('观看流序号已耗尽。');
    lastEmission = clock.nowMonoMs();
    return /** @type {Message} */ (Object.freeze({ schemaVersion: 1, streamRef, sequence: ++sequence, ...value }));
  }
  /** @returns {AsyncGenerator<Message,void,unknown>} */
  async function* messages() {
    /** @type {Capture|null} */ let previous = null;
    try {
      while (!controller.signal.aborted) {
        const current = capture();
        if (!current) {
          if (previous) return;
          await clock.waitUntil(clock.nowMonoMs() + 100, controller.signal);
          continue;
        }
        if (!previous || scopeKey(previous) !== scopeKey(current)) {
          const snapshotRef = randomUUID();
          yield frame({ type: 'snapshotStart', snapshotRef, resourceRevision, scope: current.scope, camera: current.camera, inventory: current.inventory,
            ...(current.biomePalette===undefined?{}:{biomePalette:current.biomePalette}) });
          const biomes = current.sections.biomes;
          for (let index = 0; index < (biomes?.sections.length ?? 0); index += 64) {
            if (controller.signal.aborted || !current.isCurrent()) break;
            yield frame({ type: 'snapshotBiomes', snapshotRef, biomes: /** @type {NonNullable<typeof biomes>} */ (biomes).sections.slice(index, index + 64)
              .map((_, offset) => /** @type {NonNullable<typeof biomes>} */ (biomes).read(index + offset)) });
          }
          if (controller.signal.aborted || !current.isCurrent()) continue;
          for (let index = 0; index < current.sections.sections.length; index++) {
            if (controller.signal.aborted || !current.isCurrent()) break;
            yield frame({ type: 'snapshotSection', snapshotRef, section: current.sections.read(index) });
          }
          if (controller.signal.aborted || !current.isCurrent()) continue;
          for (let index = 0; index < current.entities.length; index += 64) {
            if (controller.signal.aborted || !current.isCurrent()) break;
            yield frame({ type: 'snapshotEntities', snapshotRef, entities: current.entities.slice(index, index + 64) });
          }
          if (controller.signal.aborted || !current.isCurrent()) continue;
          yield frame({ type: 'snapshotEnd', snapshotRef });
        } else {
          const oldSections = new Map(previous.sections.sections.map(section => [sectionKey(section), section.revision]));
          const activeKeys = new Set(current.sections.sections.map(sectionKey));
          const unloaded = previous.sections.sections.filter(section => !activeKeys.has(sectionKey(section))).map(({ x, y, z }) => ({ x, y, z }));
          for (let index = 0; index < unloaded.length; index += 128) {
            if (controller.signal.aborted || !current.isCurrent()) break;
            yield frame({ type: 'update', scope: current.scope, unloadedSections: unloaded.slice(index, index + 128) });
          }
          if (controller.signal.aborted || !current.isCurrent()) continue;
          const currentBiomes = current.sections.biomes, previousBiomes = previous.sections.biomes;
          const oldBiomes = new Map(previousBiomes?.sections.map(section => [sectionKey(section), section.revision]) ?? []);
          const activeBiomes = new Set(currentBiomes?.sections.map(sectionKey) ?? []);
          const changedBiomes = [];
          for (let index = 0; index < (currentBiomes?.sections.length ?? 0); index++) {
            const section = /** @type {NonNullable<typeof currentBiomes>} */ (currentBiomes).sections[index];
            if (oldBiomes.get(sectionKey(section)) !== section.revision) changedBiomes.push(index);
          }
          const unloadedBiomes = previousBiomes?.sections.filter(section => !activeBiomes.has(sectionKey(section))).map(({ x, y, z }) => ({ x, y, z })) ?? [];
          for (let index = 0; index < unloadedBiomes.length; index += 128) {
            if (controller.signal.aborted || !current.isCurrent()) break;
            yield frame({ type: 'update', scope: current.scope, unloadedBiomes: unloadedBiomes.slice(index, index + 128) });
          }
          for (let index = 0; index < changedBiomes.length; index += 64) {
            if (controller.signal.aborted || !current.isCurrent()) break;
            yield frame({ type: 'update', scope: current.scope, biomes: changedBiomes.slice(index, index + 64)
              .map(offset => /** @type {NonNullable<typeof currentBiomes>} */ (currentBiomes).read(offset)) });
          }
          if (controller.signal.aborted || !current.isCurrent()) continue;
          for (let index = 0; index < current.sections.sections.length; index++) {
            const section = current.sections.sections[index];
            if (controller.signal.aborted || !current.isCurrent()) break;
            if (oldSections.get(sectionKey(section)) !== section.revision) yield frame({ type: 'update', scope: current.scope, sections: [current.sections.read(index)] });
          }
          if (controller.signal.aborted || !current.isCurrent()) continue;
          const oldEntities = new Map(previous.entities.map(entity => [entity.ref, JSON.stringify(entity)]));
          const activeEntities = new Set(current.entities.map(entity => entity.ref));
          const changed = current.entities.filter(entity => oldEntities.get(entity.ref) !== JSON.stringify(entity));
          const removed = previous.entities.filter(entity => !activeEntities.has(entity.ref)).map(entity => entity.ref);
          for (let index = 0; index < removed.length; index += 128) {
            if (controller.signal.aborted || !current.isCurrent()) break;
            yield frame({ type: 'update', scope: current.scope, removedEntities: removed.slice(index, index + 128) });
          }
          for (let index = 0; index < changed.length; index += 64) {
            if (controller.signal.aborted || !current.isCurrent()) break;
            yield frame({ type: 'update', scope: current.scope, entities: changed.slice(index, index + 64) });
          }
          if (controller.signal.aborted || !current.isCurrent()) continue;
          const cameraChanged = JSON.stringify(previous.camera) !== JSON.stringify(current.camera);
          const inventoryChanged = JSON.stringify(previous.inventory) !== JSON.stringify(current.inventory);
          if (cameraChanged || inventoryChanged) yield frame({ type: 'update', scope: current.scope,
            ...(cameraChanged ? { camera: current.camera } : {}), ...(inventoryChanged ? { inventory: current.inventory } : {}) });
          else if (clock.nowMonoMs() - lastEmission >= 1000) yield frame({ type: 'update', scope: current.scope });
        }
        previous = current;
        await clock.waitUntil(clock.nowMonoMs() + 100, controller.signal);
      }
    } catch (error) {
      if (!controller.signal.aborted) throw error;
    } finally {
      closed = true;
      signal?.removeEventListener('abort', abort);
    }
  }
  const iterator = messages();
  async function next() {
    if (closed) return { done: true, value: undefined };
    if (pulling) throw new Error('同一观看订阅只能有一个待完成读取。');
    pulling = true;
    try { return await iterator.next(); }
    finally { pulling = false; }
  }
  function close() {
    if (closing) return closing;
    controller.abort();
    closing = iterator.return().then(() => { closed = true; signal?.removeEventListener('abort', abort); });
    return closing;
  }
  return Object.freeze({ next, close });
}
