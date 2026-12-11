import test from 'node:test';
import assert from 'node:assert/strict';
import { createViewerState } from '../src/viewer/viewerState.js';
import { encodeViewerWorkerMessage, decodeViewerWorkerMessage } from '../src/viewer/workerWire.js';
import { createGameViewerStream } from '../src/viewer/gameStream.js';
import { workerJson } from '../src/contracts/worker-channel.js';
import { createViewerMeshSection, meshViewerSection } from '../src/viewer/sectionMesh.js';
import { FakeClock } from './helpers/fakeClock.js';

const scope = { sessionRef: 'biome-stream', epoch: 1, dimensionEpoch: 1, dimensionRef: 'minecraft:overworld', minY: 0, height: 16, hashedBiomeSeed: '0000000000000000' };
const envelope = { schemaVersion: 1, streamRef: 'stream' };
const start = { ...envelope, sequence: 1, type: 'snapshotStart', snapshotRef: 'snapshot', resourceRevision: 'resources', scope, camera: null, inventory: null };
const frame = (/** @type {object} */ value) => JSON.stringify({ ...envelope, ...value });
const flush = () => new Promise(resolve => setImmediate(resolve));

test('4096项邻区生物群系分帧经真实IPC预算进入原子快照，超限与迟到修订拒绝', () => {
  const state = createViewerState(); state.accept(JSON.stringify(start));
  for (let batch = 0; batch < 64; batch++) {
    const message = /** @type {import('../src/contracts/viewer.js').ViewerSnapshotBiomes} */ ({ ...envelope, type: 'snapshotBiomes',
      sequence: batch + 2, snapshotRef: 'snapshot', biomes: Array.from({ length: 64 }, (_, index) => ({
        x: batch * 64 + index, y: 0, z: 0, revision: 1, biomeIds: Array(64).fill(index)
      })) });
    const encoded = workerJson(encodeViewerWorkerMessage(message));
    assert.ok(JSON.stringify(encoded).length < 32768);
    const decoded = decodeViewerWorkerMessage(encoded); assert.deepEqual(decoded, message);
    state.accept(JSON.stringify(decoded)); assert.equal(state.snapshot(), null);
  }
  state.accept(frame({ sequence: 66, type: 'snapshotEnd', snapshotRef: 'snapshot' }));
  const current = state.snapshot(); assert.equal(current?.biomes.size, 4096);
  assert.equal(current?.sections.size, 0); assert.equal(current?.biomes.get('63,0,0')?.biomeIds[0], 63);
  assert.throws(() => state.accept(frame({ sequence: 67, type: 'update', scope,
    biomes: [{ x: 5000, y: 0, z: 0, revision: 1, biomeIds: Array(64).fill(0) }] })), /重新同步/);
  assert.throws(() => state.accept(frame({ sequence: 67, type: 'update', scope,
    biomes: [{ x: 0, y: 0, z: 0, revision: 1, biomeIds: Array(64).fill(2) }] })), error => /** @type {any} */ (error).code === 'staleBiome');
  assert.equal(state.snapshot(), current);
  state.accept(frame({ sequence: 67, type: 'update', scope, unloadedBiomes: [{ x: 0, y: 0, z: 0 }] }));
  assert.equal(state.snapshot()?.biomes.size, 4095); assert.equal(current?.biomes.size, 4096);
  const corrupt = { ...envelope, type: 'snapshotBiomes', sequence: 2, snapshotRef: 'snapshot', biomes: [{ x: 0, y: 0, z: 0, revision: 1, biomeIds: 'AAAA' }] };
  assert.throws(() => decodeViewerWorkerMessage(corrupt), /编码/);
});

test('不可见邻区的修订独立生成增量，卸载不会重发未改变的方块区段', async () => {
  const clock = new FakeClock(), state = createViewerState();
  const own = { x: 0, y: 0, z: 0, revision: 1, blockStates: Array(4096).fill(0), biomeIds: Array(64).fill(0), skyLight: null, blockLight: null };
  const first = { x: 0, y: 0, z: 0, revision: 1, biomeIds: Array(64).fill(0) };
  const adjacent = { x: 1, y: 0, z: 0, revision: 1, biomeIds: Array(64).fill(0) };
  /** @param {(typeof first)[]} values @returns {import('../src/contracts/game-view.js').GameViewCapture} */
  const capture = values => ({ scope, camera: { x: 8, y: 4, z: 8, yaw: 0, pitch: 0, eyeHeight: 1.62 }, inventory: null, entities: [], isCurrent: () => true,
    sections: { revision: 1, sections: [own], read: () => own, biomes: { revision: values.length, sections: values, read: index => values[index] } } });
  let current = capture([first, adjacent]);
  const stream = createGameViewerStream({ capture: () => current, clock, resourceRevision: 'a'.repeat(64) });
  for (let index = 0; index < 4; index++) state.accept(JSON.stringify((await stream.next()).value));
  const previous = state.snapshot(), previousSection = previous?.sections.get('0,0,0');
  current = capture([first, { ...adjacent, revision: 2, biomeIds: Array(64).fill(1) }]);
  const changed = stream.next(); await flush(); clock.advanceTo(100);
  const message = (await changed).value; assert.equal(message?.type, 'update');
  if (message?.type === 'update') { assert.equal(message.biomes?.length, 1); assert.equal(message.sections, undefined); }
  state.accept(JSON.stringify(message));
  assert.equal(state.snapshot()?.sections.get('0,0,0'), previousSection);
  assert.equal(state.snapshot()?.biomes.get('1,0,0')?.biomeIds[0], 1);
  assert.equal(previous?.biomes.get('1,0,0')?.biomeIds[0], 0);
  current = capture([first]);
  const removed = stream.next(); await flush(); clock.advanceTo(200);
  const removal = (await removed).value;
  if (removal?.type === 'update') assert.deepEqual(removal.unloadedBiomes, [{ x: 1, y: 0, z: 0 }]);
  state.accept(JSON.stringify(removal)); assert.equal(state.snapshot()?.biomes.size, 1);
  await stream.close(); assert.equal(clock.pendingCount, 0);
});

test('区段裁剪之外的颜色邻区参与网格混色而不提供额外几何', () => {
  const own = { x: 0, y: 0, z: 0, blockStates: new Uint32Array(4096), skyLight: null, blockLight: null };
  own.blockStates[4 * 256 + 8 * 16 + 15] = 1;
  const sections = new Map([['0,0,0', own]]);
  const biomes = new Map([['0,0,0', { biomeIds: new Uint32Array(64) }], ['1,0,0', { biomeIds: new Uint32Array(64).fill(1) }]]);
  const context = { seed: '0000000000000000', minY: 0, height: 16, palette: [
    { id: 0, grass: 0xff0000, foliage: null, water: 0, modifier: /** @type {const} */ ('none') },
    { id: 1, grass: 0x0000ff, foliage: null, water: 0, modifier: /** @type {const} */ ('none') }
  ] };
  const model = /** @type {import('../src/contracts/viewer.js').ViewerBlockModel} */ ({ layer: 'solid', occlusionMask: 0, cullGroup: null,
    faces: [{ positions: [0,1,0,0,1,1,1,1,1,1,1,0], uv: [0,0,0,1,1,1,1,0], normal: [0,1,0], texture: 0, tint: [1,1,1], cullFace: null, colorSource: 'grass' }] });
  const mesh = meshViewerSection(createViewerMeshSection(own, sections, context, biomes), new Map([
    [0, { ...model, faces: [] }], [1, model]
  ]));
  assert.equal(mesh.faces, 1);
  assert.deepEqual([...mesh.solid.colors.slice(0,3)], [Math.fround(0.4), 0, Math.fround(0.6)]);
  assert.equal(sections.size, 1);
});

test('满额邻区集合移动时先释放旧页，再增加新页，逐帧不越过容量', async () => {
  const clock = new FakeClock(), state = createViewerState();
  const all = Array.from({ length: 4097 }, (_, x) => ({ x, y: 0, z: 0, revision: 1, biomeIds: Array(64).fill(0) }));
  /** @param {(typeof all)} values @returns {import('../src/contracts/game-view.js').GameViewCapture} */
  const capture = values => ({ scope, camera: { x: 0, y: 0, z: 0, yaw: 0, pitch: 0, eyeHeight: 1.62 }, inventory: null, entities: [], isCurrent: () => true,
    sections: { revision: 1, sections: [], read: () => { throw Error('No rendered section'); }, biomes: { revision: 1, sections: values, read: index => values[index] } } });
  let current = capture(all.slice(0, 4096));
  const stream = createGameViewerStream({ capture: () => current, clock, resourceRevision: 'a'.repeat(64) });
  for (;;) {
    const next = (await stream.next()).value; state.accept(JSON.stringify(next));
    if (next?.type === 'snapshotEnd') break;
  }
  current = capture(all.slice(1));
  const changing = stream.next(); await flush(); clock.advanceTo(100);
  const removed = (await changing).value;
  if (removed?.type === 'update') assert.deepEqual(removed.unloadedBiomes, [{ x: 0, y: 0, z: 0 }]);
  state.accept(JSON.stringify(removed)); assert.equal(state.snapshot()?.biomes.size, 4095);
  const added = (await stream.next()).value; state.accept(JSON.stringify(added));
  assert.equal(state.snapshot()?.biomes.size, 4096); assert.ok(state.snapshot()?.biomes.has('4096,0,0'));
  await stream.close(); assert.equal(clock.pendingCount, 0);
});
