import test from 'node:test';
import assert from 'node:assert/strict';
import { viewerPositionSeed, viewerWeightedIndex, selectViewerModelParts } from '../src/viewer/modelSelection.js';
import { meshViewerSection, validateViewerModel } from '../src/viewer/sectionMesh.js';

const reference = [
  [0,0,0,'0',1,1], [1,64,1,'50782340185060',2,1], [-1,-64,-1,'52541653973741',0,2],
  [16551,67,4170,'35186244541571',2,2], [33554431,2031,-33554432,'103316614190392',0,2],
  [-157211,0,82617,'-104327786858146',2,1]
];
/** @param {number} index */
const model = index => ({ faces: [], layer: /** @type {const} */ ('solid'), occlusionMask: 0, cullGroup: String(index) });
/** @param {'position'|'multipart'} random */
const weighted = random => validateViewerModel({ ...model(3), parts: [{ random, variants: [1,3,2].map((weight,index) => ({ weight, model: model(index) })) }] });

test('位置种子和两种选择路径匹配1.21.1服务端Mth及RandomSource实测值', () => {
  for (const [x,y,z,seed,direct,multipart] of reference) {
    const position = [x,y,z].map(Number), actual = viewerPositionSeed(position[0],position[1],position[2]);
    assert.equal(actual.toString(), seed); assert.equal(viewerWeightedIndex([1,3,2], actual), direct);
    assert.equal(selectViewerModelParts(weighted('position'), .../** @type {[number,number,number]} */ (position))[1].cullGroup, String(direct));
    assert.equal(selectViewerModelParts(weighted('multipart'), .../** @type {[number,number,number]} */ (position))[1].cullGroup, String(multipart));
  }
});

test('multipart各随机组从相同派生序列起点选择，非法权重与嵌套拒绝', () => {
  const value = weighted('multipart'), parts = value.parts ?? [];
  const combined = validateViewerModel({ ...value, parts: [parts[0],parts[0]] });
  const selected = selectViewerModelParts(combined, 1,64,1); assert.equal(selected[1].cullGroup, selected[2].cullGroup);
  assert.throws(() => viewerWeightedIndex([1,0],0n));
  assert.throws(() => viewerWeightedIndex([2147483647,1],0n));
  assert.throws(() => validateViewerModel({ ...model(0), parts: [{ random:'position', variants:[{ weight:1,model:value }] }] }));
});

test('网格在世界坐标选择随机面，空根模型仍能输出选中的几何', () => {
  const face = { positions:[0,1,0,0,1,1,1,1,1,1,1,0],normal:[0,1,0],uv:[0,0,1,0,1,1,0,1],tint:[1,1,1],cullFace:null };
  const data = validateViewerModel({ ...model(0), parts:[{random:'position',variants:[1,3,2].map((weight,index)=>({weight,model:{...model(index),faces:[{...face,texture:index}]}}))}] });
  const blockStates = new Uint32Array(4096); blockStates[0] = 1;
  const result = meshViewerSection({x:0,y:0,z:0,blockStates,skyLight:null,blockLight:null,boundaries:{west:null,east:null,down:null,up:null,north:null,south:null}},new Map([[0,model(0)],[1,data]]));
  assert.equal(result.faces,1); assert.deepEqual([...result.solid.textures],[1,1,1,1]);
});
