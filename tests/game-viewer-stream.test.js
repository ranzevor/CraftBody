import test from 'node:test';
import assert from 'node:assert/strict';
import { createGameViewerStream } from '../src/viewer/gameStream.js';
import { createViewerState } from '../src/viewer/viewerState.js';
import { encodeViewerWorkerMessage, decodeViewerWorkerMessage } from '../src/viewer/workerWire.js';
import { workerJson } from '../src/contracts/worker-channel.js';
import { FakeClock } from './helpers/fakeClock.js';

const revision='a'.repeat(64);
/** @param {number} [dimensionEpoch] @param {number} [sectionRevision] @param {number} [count] @returns {import('../src/contracts/game-view.js').GameViewCapture} */
function capture(dimensionEpoch=1,sectionRevision=1,count=1) {
  const section=Object.freeze({x:0,y:0,z:0,revision:sectionRevision,blockStates:Object.freeze(Array(4096).fill(sectionRevision)),skyLight:null,blockLight:null});
  return Object.freeze({scope:Object.freeze({sessionRef:'test',epoch:1,dimensionEpoch,dimensionRef:'minecraft:overworld',minY:0,height:16}),
    camera:Object.freeze({x:0,y:1,z:0,yaw:0,pitch:0,eyeHeight:1.62}),inventory:null,
    sections:Object.freeze({revision:sectionRevision,sections:count?[section]:[],read:()=>section}),
    entities:[],isCurrent:()=>true});
}
const flush=()=>new Promise(resolve=>setImmediate(resolve));

test('观看分帧只在快照结束后发布，私有IPC小端压缩保持原区段',async()=>{
  const clock=new FakeClock(),state=createViewerState();
  const stream=createGameViewerStream({capture:()=>capture(),clock,resourceRevision:revision});
  const start=await stream.next();assert.equal(start.value?.type,'snapshotStart');state.accept(JSON.stringify(start.value));
  const section=await stream.next();assert.equal(section.value?.type,'snapshotSection');assert.ok(section.value);
  const encoded=workerJson(encodeViewerWorkerMessage(section.value));
  const decoded=decodeViewerWorkerMessage(encoded);
  assert.deepEqual(decoded,section.value);
  state.accept(JSON.stringify(decoded));assert.equal(state.snapshot(),null);
  const end=await stream.next();assert.equal(end.value?.type,'snapshotEnd');state.accept(JSON.stringify(end.value));
  assert.ok(state.snapshot());await stream.close();assert.equal(clock.pendingCount,0);
});

test('区段变化与卸载分别产生增量，维度切换重新开始原子快照且保持序号',async()=>{
  const clock=new FakeClock();let current=capture();
  const stream=createGameViewerStream({capture:()=>current,clock,resourceRevision:revision});
  await stream.next();await stream.next();await stream.next();
  current=capture(1,2);
  const next=stream.next();await flush();clock.advanceTo(100);const changed=await next;
  assert.equal(changed.value?.type,'update');assert.equal(changed.value?.sequence,4);
  if(changed.value?.type==='update')assert.equal(changed.value.sections?.[0].revision,2);
  current=capture(1,2,0);const unloaded=stream.next();await flush();clock.advanceTo(200);
  const value=(await unloaded).value;assert.equal(value?.type,'update');
  if(value?.type==='update')assert.deepEqual(value.unloadedSections,[{x:0,y:0,z:0}]);
  current=capture(2,3);const switched=stream.next();await flush();clock.advanceTo(300);
  const restart=(await switched).value;assert.equal(restart?.type,'snapshotStart');assert.equal(restart?.sequence,6);
  await stream.close();assert.equal(clock.pendingCount,0);
});

test('空闲保活有界，取消解除挂起next，重复close不遗留计时器',async()=>{
  const clock=new FakeClock(),controller=new AbortController();
  const stream=createGameViewerStream({capture:()=>capture(),clock,resourceRevision:revision,signal:controller.signal});
  await stream.next();await stream.next();await stream.next();
  const idle=stream.next();await flush();clock.advanceTo(1000);
  assert.equal((await idle).value?.type,'update');
  const waiting=stream.next();await flush();
  await assert.rejects(stream.next(),/一个待完成读取/);
  controller.abort();assert.equal((await waiting).done,true);
  const first=stream.close();assert.equal(stream.close(),first);await first;assert.equal(clock.pendingCount,0);
});

test('已断开世界结束观看，损坏IPC区段和非规范base64均拒绝',async()=>{
  const clock=new FakeClock();let current=/** @type {ReturnType<typeof capture>|null} */(capture());
  const stream=createGameViewerStream({capture:()=>current,clock,resourceRevision:revision});
  await stream.next();const section=await stream.next();await stream.next();assert.ok(section.value);
  const encoded=/** @type {any} */(structuredClone(encodeViewerWorkerMessage(section.value)));
  encoded.section.blockStates+='\n';assert.throws(()=>decodeViewerWorkerMessage(encoded),/编码长度无效/);
  current=null;const next=stream.next();await flush();clock.advanceTo(100);assert.equal((await next).done,true);
  await stream.close();assert.equal(clock.pendingCount,0);
});

test('实体满额替换先移除旧实体，逐帧归约不越过容量',async()=>{
  const clock=new FakeClock(),view=createViewerState();
  const entities=Array.from({length:4096},(_,index)=>Object.freeze({ref:'e'+index,type:'minecraft:pig',x:0,y:1,z:0,yaw:0,pitch:0}));
  let current=Object.freeze({...capture(),entities:Object.freeze(entities)});
  const stream=createGameViewerStream({capture:()=>current,clock,resourceRevision:revision});
  let frame;
  do {frame=await stream.next();view.accept(JSON.stringify(frame.value));} while(frame.value?.type!=='snapshotEnd');
  current=Object.freeze({...capture(),entities:Object.freeze([...entities.slice(1),Object.freeze({...entities[0],ref:'replacement'})])});
  const pending=stream.next();await flush();clock.advanceTo(100);const removed=await pending;
  assert.equal(removed.value?.type,'update');
  if(removed.value?.type==='update')assert.deepEqual(removed.value.removedEntities,['e0']);
  view.accept(JSON.stringify(removed.value));
  const added=await stream.next();view.accept(JSON.stringify(added.value));
  assert.equal(view.snapshot()?.entities.size,4096);
  await stream.close();assert.equal(clock.pendingCount,0);
});

test('完整生物群系目录经私有IPC压缩恢复，区段64项与旧消息兼容', () => {
  const biomePalette = Array.from({ length: 1024 }, (_, id) => ({ id, temperature: Math.fround(0.8), downfall: Math.fround(0.4),
    grassColor: id % 2 ? null : 0x123456, foliageColor: null, waterColor: 0x334455, grassColorModifier: /** @type {const} */ ('none') }));
  const data = /** @type {import('../src/contracts/viewer.js').ViewerSnapshotStart} */ ({ schemaVersion: 1, streamRef: 'viewer', sequence: 1,
    type: 'snapshotStart', snapshotRef: 'snapshot', resourceRevision: revision, scope: capture().scope, camera: null, inventory: null, biomePalette });
  const encoded = workerJson(encodeViewerWorkerMessage(data));
  assert.equal(typeof encoded.biomePalette, 'string');
  assert.ok(JSON.stringify(encoded).length < 50000);
  const decoded = decodeViewerWorkerMessage(encoded);
  assert.deepEqual(decoded, data);
  const viewer = createViewerState(); viewer.accept(JSON.stringify(decoded));
  const section = { ...capture().sections.read(0), biomeIds: Array.from({ length: 64 }, (_, index) => index) };
  const frame = /** @type {import('../src/contracts/viewer.js').ViewerMessage} */ ({ schemaVersion: 1, streamRef: 'viewer', sequence: 2,
    type: 'snapshotSection', snapshotRef: 'snapshot', section });
  viewer.accept(JSON.stringify(decodeViewerWorkerMessage(workerJson(encodeViewerWorkerMessage(frame)))));
  viewer.accept(JSON.stringify({ schemaVersion: 1, streamRef: 'viewer', sequence: 3, type: 'snapshotEnd', snapshotRef: 'snapshot' }));
  assert.deepEqual([.../** @type {Uint32Array} */ (viewer.snapshot()?.sections.get('0,0,0')?.biomeIds)], section.biomeIds);
  assert.equal(viewer.snapshot()?.biomePalette?.length, 1024);
  assert.throws(() => decodeViewerWorkerMessage({ ...encoded, biomePalette: encoded.biomePalette + '\n' }), /编码/);
  const corrupt = Buffer.from(encoded.biomePalette, 'base64'); corrupt[32] = 3;
  assert.throws(() => decodeViewerWorkerMessage({ ...encoded, biomePalette: corrupt.toString('base64') }), /生物群系/);
  const old = { ...data }; delete old.biomePalette;
  assert.deepEqual(decodeViewerWorkerMessage(workerJson(encodeViewerWorkerMessage(old))), old);
});

test('目录改变触发新快照，生物群系区段修订独立产生增量', async () => {
  const clock = new FakeClock(), biomes = [{ id: 0, temperature: 0.8, downfall: 0.4, grassColor: null, foliageColor: null,
    waterColor: 0x445566, grassColorModifier: /** @type {const} */ ('none') }];
  let current = { ...capture(), biomePalette: biomes };
  const stream = createGameViewerStream({ capture: () => current, clock, resourceRevision: revision });
  assert.equal((await stream.next()).value?.type, 'snapshotStart'); await stream.next(); await stream.next();
  current = { ...capture(1, 2), biomePalette: biomes };
  const increment = stream.next(); await flush(); clock.advanceTo(100);
  assert.equal((await increment).value?.type, 'update');
  current = { ...current, biomePalette: [{ ...biomes[0], waterColor: 0x778899 }] };
  const changed = stream.next(); await flush(); clock.advanceTo(200);
  const restart = (await changed).value;
  assert.equal(restart?.type, 'snapshotStart');
  if (restart?.type === 'snapshotStart') assert.equal(restart.biomePalette?.[0].waterColor, 0x778899);
  await stream.close(); assert.equal(clock.pendingCount, 0);
});
