import test from 'node:test';
import assert from 'node:assert/strict';
import { meshViewerSection, createViewerMeshSection, ViewerMeshError } from '../src/viewer/sectionMesh.js';

/** @typedef {import('../src/contracts/viewer.js').ViewerBlockModel} Model */
/** @typedef {import('../src/contracts/viewer.js').ViewerMeshSection} Section */
const uv = [0, 0, 1, 0, 1, 1, 0, 1], tint = [1, 0.5, 0.25];
const cubeFaces = [
  { cullFace: 'west', normal: [-1, 0, 0], positions: [0,0,0, 0,0,1, 0,1,1, 0,1,0] },
  { cullFace: 'east', normal: [1, 0, 0], positions: [1,0,1, 1,0,0, 1,1,0, 1,1,1] },
  { cullFace: 'down', normal: [0, -1, 0], positions: [0,0,1, 0,0,0, 1,0,0, 1,0,1] },
  { cullFace: 'up', normal: [0, 1, 0], positions: [0,1,0, 0,1,1, 1,1,1, 1,1,0] },
  { cullFace: 'north', normal: [0, 0, -1], positions: [1,0,0, 0,0,0, 0,1,0, 1,1,0] },
  { cullFace: 'south', normal: [0, 0, 1], positions: [0,0,1, 1,0,1, 1,1,1, 0,1,1] }
];
/** @type {Model} */ const cube = { faces: cubeFaces.map(face => ({ ...face, cullFace: /** @type {import('../src/contracts/viewer.js').ViewerFaceDirection} */ (face.cullFace), uv, tint, texture: 3 })), occlusionMask: 63, cullGroup: null, layer: 'solid' };
/** @type {Model} */ const air = { faces: [], occlusionMask: 0, cullGroup: null, layer: 'solid' };
function section() {
  /** @type {Section} */ const value = { x: -1, y: -4, z: 2, blockStates: new Uint32Array(4096),
    skyLight: new Uint8Array(2048).fill(255), blockLight: new Uint8Array(2048).fill(34),
    boundaries: { west: null, east: null, down: null, up: null, north: null, south: null } };
  return value;
}
/** @param {number} x @param {number} y @param {number} z */
const index = (x, y, z) => y * 256 + z * 16 + x;
const models = () => new Map([[0, air], [1, cube]]);
/** @param {string} code */
const code = code => /** @param {unknown} error */ error => error instanceof ViewerMeshError && error.code === code;

test('独立立方体保留面、UV、法线、材质和相邻光照，坐标以区段为原点', () => {
  const input = section(); input.blockStates[index(4, 5, 6)] = 1;
  const mesh = meshViewerSection(input, models());
  assert.equal(mesh.faces, 6); assert.equal(mesh.solid.indices.length, 36); assert.equal(mesh.cutout.indices.length, 0);
  assert.deepEqual(mesh.origin, { x: -16, y: -64, z: 32 }); assert.equal(mesh.unknownLightFaces, 0);
  for (let axis = 0; axis < 3; axis++) {
    const values = [...mesh.solid.positions].filter((_, at) => at % 3 === axis);
    assert.equal(Math.min(...values), [4, 5, 6][axis]); assert.equal(Math.max(...values), [5, 6, 7][axis]);
  }
  assert.ok(mesh.solid.skyLight.every(value => value === 15)); assert.ok(mesh.solid.blockLight.every(value => value === 2));
  assert.ok(mesh.solid.lightKnown.every(value => value === 3)); assert.ok(mesh.solid.textures.every(value => value === 3));
  assert.deepEqual([...mesh.solid.uv.subarray(0, 8)], uv);
});

test('相邻不透明方块只移除相接面，输入状态保持原值', () => {
  const input = section(); input.blockStates[index(4, 5, 6)] = 1; input.blockStates[index(5, 5, 6)] = 1;
  const before = new Uint32Array(input.blockStates), mesh = meshViewerSection(input, models());
  assert.equal(mesh.faces, 10); assert.deepEqual(input.blockStates, before);
});

test('跨区段仅由邻方块的相向完整遮挡面剔除，未知边界保留表面', () => {
  const base = section(); base.blockStates[index(0, 3, 4)] = 1;
  const states = new Uint32Array(256); states[3 * 16 + 4] = 2;
  const input = { ...base, boundaries: { ...base.boundaries, west: { blockStates: states, skyLight: new Uint8Array(128).fill(119), blockLight: new Uint8Array(128) } } };
  const variants = models(); variants.set(2, { ...air, occlusionMask: 2 }); assert.equal(meshViewerSection(input, variants).faces, 5);
  variants.set(2, { ...air, occlusionMask: 1 }); const mesh = meshViewerSection(input, variants); assert.equal(mesh.faces, 6);
  assert.ok(mesh.solid.skyLight.subarray(0, 4).every(value => value === 7));
});

test('透明同组相接面剔除与非剔除模型面分别处理', () => {
  const input = section(); input.blockStates[index(4, 5, 6)] = 1; input.blockStates[index(5, 5, 6)] = 1;
  const variants = models(); variants.set(1, { ...cube, occlusionMask: 0, cullGroup: 'glass', layer: 'translucent' });
  const mesh = meshViewerSection(input, variants); assert.equal(mesh.faces, 10); assert.equal(mesh.translucent.indices.length, 60); assert.equal(mesh.solid.indices.length, 0);
  variants.set(1, { faces: [{ ...cube.faces[0], cullFace: null }], occlusionMask: 0, cullGroup: null, layer: 'cutout' });
  assert.equal(meshViewerSection(input, variants).cutout.indices.length, 12);
});

test('未知模型、数组错长、共享内存、非法法线和面数超限均明确失败', () => {
  const input = section(); input.blockStates[index(1, 1, 1)] = 1;
  assert.throws(() => meshViewerSection(input, new Map([[0, air]])), code('missingModel'));
  assert.throws(() => meshViewerSection({ ...input, blockStates: new Uint32Array(4095) }, models()), code('invalidSection'));
  assert.throws(() => meshViewerSection({ ...input, skyLight: new Uint8Array(2047) }, models()), code('invalidSection'));
  assert.throws(() => meshViewerSection({ ...input, blockStates: new Uint32Array(new SharedArrayBuffer(16384)) }, models()), code('invalidSection'));
  const variants = models(); variants.set(1, { ...cube, faces: [{ ...cube.faces[0], normal: [0, 0, 0] }] });
  assert.throws(() => meshViewerSection(input, variants), code('invalidModel'));
  assert.throws(() => meshViewerSection(input, models(), { maxFaces: 5 }), code('meshCapacity'));
  assert.equal(meshViewerSection(input, models(), { maxFaces: 6 }).faces, 6);
});

test('缺失光照与已知零光照保持不同，未知邻区不当作空气写入状态', () => {
  const input = section(); input.blockStates[index(0, 0, 0)] = 1;
  const mesh = meshViewerSection(input, models()); assert.equal(mesh.faces, 6); assert.equal(mesh.unknownLightFaces, 3);
  const unknown = meshViewerSection({ ...input, skyLight: null, blockLight: null }, models());
  assert.equal(unknown.unknownLightFaces, 6); assert.ok(unknown.solid.lightKnown.every(value => value === 0));
  assert.equal(input.blockStates[0], 1); assert.equal(input.boundaries.west, null);
});

test('动态着色读取世界坐标并乘入模型颜色，区段缺色时明确失败', () => {
  const input = section(); input.blockStates[index(4, 5, 6)] = 1;
  const variants = models(); variants.set(1, { ...cube, faces: [{ ...cube.faces[0], colorSource: 'grass' }] });
  const sections = new Map([['-1,-4,2', { ...input, biomeIds: new Uint32Array(64) }]]);
  const context = { seed: '0000000000000000', minY: -64, height: 384,
    palette: [{ id: 0, grass: 0x804020, foliage: null, water: 0x334455, modifier: /** @type {const} */ ('none') }] };
  const mesh = meshViewerSection(createViewerMeshSection(input, sections, context), variants);
  assert.equal(mesh.faces, 1);
  assert.deepEqual([...mesh.solid.colors.slice(0, 3)], [128 / 255, 64 / 255 * 0.5, 32 / 255 * 0.25].map(Math.fround));
  assert.throws(() => meshViewerSection(input, variants), code('missingBiomeColor'));
  assert.throws(() => meshViewerSection(createViewerMeshSection(input, sections, { ...context,
    palette: [{ ...context.palette[0], grass: null }] }), variants), code('missingBiomeColor'));
  const own = { ...input, x: 0, y: 0, z: 0 }, nearby = new Map([
    ['0,0,0', { ...own, biomeIds: new Uint32Array(64) }], ['1,1,1', { ...own, biomeIds: new Uint32Array(64).fill(1) }]
  ]);
  const captured = createViewerMeshSection(own, nearby, context);
  assert.equal(captured.biomeContext?.sections.get('1,1,1')?.[0], 1);
  nearby.get('1,1,1')?.biomeIds.fill(2);
  assert.equal(captured.biomeContext?.sections.get('1,1,1')?.[0], 1);
});

test('未启用方向明暗的面保留独立顶点标志，旧模型默认启用', () => {
  const input = section(); input.blockStates[index(4, 5, 6)] = 1;
  const variants = models(); variants.set(1, { ...cube, faces: [{ ...cube.faces[0], shade: false }, cube.faces[1]] });
  const mesh = meshViewerSection(input, variants);
  assert.deepEqual([...mesh.solid.shade], [0,0,0,0,1,1,1,1]);
  variants.set(1, { ...cube, faces: [{ ...cube.faces[0], shade: /** @type {any} */ ('false') }] });
  assert.throws(() => meshViewerSection(input, variants), code('invalidModel'));
});
