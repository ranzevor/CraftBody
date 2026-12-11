import test from 'node:test';
import assert from 'node:assert/strict';
import { validateViewerBiomes, viewerClimateColorIndex, compileViewerBiomes, viewerBiomeCoordinates, viewerSwampNoise, createViewerBiomeSampler } from '../src/viewer/biomeColor.js';

/** @type {import('../src/contracts/viewer.js').ViewerBiome[]} */
const palette = [
  { id: 0, temperature: 0.8, downfall: 0.4, grassColor: 0xff0000, foliageColor: 0x00ff00, waterColor: 0x0000ff, grassColorModifier: 'none' },
  { id: 1, temperature: 0.7, downfall: 0.8, grassColor: 0x0000ff, foliageColor: 0xff00ff, waterColor: 0x00ff00, grassColorModifier: 'none' }
];

test('原版1.21.1生物群系采样保留64位种子、负坐标和世界边界语义', () => {
  const points = [[0,64,0], [1,-64,1], [15,70,15], [16,70,16], [-1,319,-1], [33554431,2031,-33554432], [-157211,0,82617]];
  const references = [
    { seed: '0000000000000000', results: [[0,16,-1], [0,-16,0], [3,17,3], [4,17,3], [-1,79,-1], [8388607,507,-8388609], [-39303,-1,20654]] },
    { seed: '0000000000000001', results: [[-1,15,0], [0,-16,0], [4,17,3], [4,17,3], [0,79,0], [8388607,507,-8388609], [-39303,-1,20654]] },
    { seed: 'ffffffffffffffff', results: [[0,16,0], [0,-16,-1], [3,17,3], [4,17,4], [-1,79,-1], [8388608,507,-8388609], [-39304,0,20654]] },
    { seed: '8f19c534821a091e', results: [[-1,16,0], [-1,-16,0], [3,17,4], [4,17,4], [-1,79,-1], [8388607,507,-8388608], [-39303,-1,20654]] }
  ];
  for (const { seed, results } of references) for (const [index, point] of points.entries()) {
    assert.deepEqual(Object.values(viewerBiomeCoordinates(seed, point[0], point[1], point[2])), results[index]);
  }
  assert.throws(() => viewerBiomeCoordinates('FFFFFFFFFFFFFFFF', 0, 0, 0), /种子/);
  assert.throws(() => viewerBiomeCoordinates('0000000000000000', 0.5, 0, 0), /坐标/);
});

test('沼泽噪声和气候色表索引匹配原版浮点运算顺序', () => {
  for (const [x, z, expected] of [[0,0,0], [1,1,0.09764257491368816], [-1,-1,-0.09764257491368801],
    [15,16,-0.26899313222000987], [-16,17,-0.41737731695035457], [100,100,0.24551569364037704],
    [33554431,-33554432,0.40444004797062183], [-157211,82617,-0.13670780219460088]]) assert.equal(viewerSwampNoise(x, z), expected);
  for (const [temperature, downfall, expected] of [[0.8,0.4,44338], [2,0,65280], [-0.7,0.9,65535], [0.7,0.8,28748], [0.95,0.9,9228]]) {
    assert.equal(viewerClimateColorIndex(temperature, downfall), expected);
  }
});

test('七字段生物群系校验、显式颜色和草叶色表按同一索引编译', () => {
  const grass = new Uint32Array(65536), foliage = new Uint32Array(65536);
  grass[44338] = 0x123456; foliage[44338] = 0xabcdef;
  const raw = [{ ...palette[0], grassColor: null, foliageColor: null }];
  assert.deepEqual(compileViewerBiomes(raw, { grass, foliage }), [{ id: 0, grass: 0x123456, foliage: 0xabcdef, water: 255, modifier: 'none' }]);
  assert.equal(compileViewerBiomes(palette, { grass, foliage })[0].grass, 0xff0000);
  assert.equal(compileViewerBiomes(raw, {})[0].grass, null);
  assert.equal(validateViewerBiomes(undefined), null);
  for (const invalid of [[...palette, palette[0]], [{ ...palette[0], extra: true }], [{ ...palette[0], waterColor: null }],
    [{ ...palette[0], grassColor: -1 }], [{ ...palette[0], temperature: Infinity }], [{ ...palette[0], grassColorModifier: 'unknown' }]]) {
    assert.throws(() => validateViewerBiomes(invalid), /生物群系/);
  }
  assert.throws(() => compileViewerBiomes(palette, { grass: new Uint32Array(65535) }), /256/);
});

test('5×5混色跨区段读取四分之一坐标，缺失邻区保持未知', () => {
  const sections = new Map([['0,0,0', new Uint32Array(64)], ['1,0,0', new Uint32Array(64).fill(1)]]);
  const context = { seed: '0000000000000000', minY: 0, height: 16, palette: compileViewerBiomes(palette, {}), sections };
  const sample = createViewerBiomeSampler(context);
  assert.deepEqual(sample('grass', 15, 4, 8), [102 / 255, 0, 153 / 255]);
  assert.deepEqual(sample('foliage', 15, 4, 8), [153 / 255, 102 / 255, 153 / 255]);
  assert.deepEqual(sample('water', 15, 4, 8), [0, 153 / 255, 102 / 255]);
  assert.equal(sample('grass', 15, 4, 8), sample('grass', 15, 4, 8));
  assert.deepEqual(createViewerBiomeSampler({ ...context, seed: '0000000000000001' })('grass', 15, 4, 8), [234 / 255, 0, 20 / 255]);
  assert.equal(createViewerBiomeSampler({ ...context, sections: new Map([['0,0,0', new Uint32Array(64)]]) })('grass', 15, 4, 8), null);
  assert.equal(createViewerBiomeSampler({ ...context, seed: null })('grass', 15, 4, 8), null);
});

test('底部与顶部生物群系读取按维度高度夹取，暗森林与沼泽保留独立修饰', () => {
  const sections = new Map([['0,-4,0', new Uint32Array(64)], ['0,19,0', new Uint32Array(64)]]);
  const context = { seed: '0000000000000000', minY: -64, height: 384, palette: compileViewerBiomes(palette, {}), sections };
  const sample = createViewerBiomeSampler(context);
  assert.deepEqual(sample('grass', 8, -64, 8), [1, 0, 0]);
  assert.deepEqual(sample('grass', 8, 319, 8), [1, 0, 0]);
  const dark = compileViewerBiomes([{ ...palette[0], grassColorModifier: 'dark_forest' }], {});
  const color = ((0xff0000 & 16711422) + 2634762) >> 1;
  assert.deepEqual(createViewerBiomeSampler({ ...context, palette: dark })('grass', 8, -64, 8), [color >> 16 & 255, color >> 8 & 255, color & 255].map(value => value / 255));
  const swamp = compileViewerBiomes([{ ...palette[0], grassColorModifier: 'swamp', grassColor: null }], {});
  const swamped = createViewerBiomeSampler({ ...context, palette: swamp, sections: new Map([['6,-4,6', new Uint32Array(64)]]) });
  const rgb = [0, 0, 0];
  for (let z = 98; z <= 102; z++) for (let x = 98; x <= 102; x++) {
    const tint = viewerSwampNoise(x, z) < -0.1 ? 5011004 : 6975545;
    rgb[0] += tint >> 16 & 255; rgb[1] += tint >> 8 & 255; rgb[2] += tint & 255;
  }
  assert.deepEqual(swamped('grass', 100, -64, 100), rgb.map(value => Math.floor(value / 25) / 255));
});
