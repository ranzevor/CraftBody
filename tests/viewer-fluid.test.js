import test from 'node:test';
import assert from 'node:assert/strict';
import { viewerFluidFaces } from '../src/viewer/fluidSurface.js';
import { meshViewerSection, createViewerMeshSection, validateViewerModel } from '../src/viewer/sectionMesh.js';
import { minecraftBlockRules } from '../src/adapters/minecraft/blockRulesData.js';
import { minecraftBlockMotion } from '../src/adapters/minecraft/blockMotionData.js';
import { minecraftBlockRender } from '../src/adapters/minecraft/blockRenderData.js';
import { viewerModelsResponse } from '../src/adapters/http/viewerRoutes.js';

const f=Math.fround;
/** @type {import('../src/contracts/viewer.js').ViewerBlockModel} */
const air={faces:[],occlusionMask:0,cullGroup:null,layer:'solid',render:{solid:false,blocksMotion:false,waterOverlay:false,occlusion:[]}};
/** @param {number} amount @param {'water'|'lava'} [kind] */
function fluid(amount,kind='water') {
  return validateViewerModel({...air,fluid:{kind,amount,falling:false,ownHeight:f(amount/9),stillTexture:1,flowTexture:2,overlayTexture:kind==='water'?3:null}});
}
/** @param {readonly (readonly number[])[]} occlusion @param {boolean} [overlay] */
const solid=(occlusion,overlay=false)=>({...air,render:{solid:true,blocksMotion:true,waterOverlay:overlay,occlusion}});
/** @param {Map<string,import('../src/contracts/viewer.js').ViewerBlockModel>} selected */
function surfaces(selected) {
  const model=selected.get('0,0,0')??fluid(8);
  return viewerFluidFaces({model,read:(x,y,z)=>x===0&&y===0&&z===0?model:selected.get(x+','+y+','+z)??air,x:0,y:0,z:0});
}

test('固定渲染目录保留isSolid差异、形状遮挡和含水状态',()=>{
  assert.equal(minecraftBlockMotion.stateById(2004).blocksMotion,false);assert.equal(minecraftBlockRender(2004).solid,true);
  const water=[];
  for(let id=0;id<minecraftBlockRules.stateCount;id++){
    const block=minecraftBlockRules.stateById(id),motion=minecraftBlockMotion.stateById(id),render=minecraftBlockRender(id);
    if(block.name==='minecraft:water'||block.name==='minecraft:lava'||block.name==='minecraft:bubble_column')water.push(id);
    assert.ok(render.occlusion.length<=7);
    if(block.properties.waterlogged==='true')assert.equal(motion.fluid?.kind,'water');
  }
  assert.equal(water.length,34);
});

test('液面四角按原生权重收敛，上方同流体提升到整高，双面保持独立',()=>{
  const single=surfaces(new Map()),top=single.filter(value=>value.face.normal[1]!==0&&value.light==='own');
  assert.equal(single.length,11);assert.equal(top.length,2);
  const expected=f(f(f(f(8/9)*10)/12)-f(0.001));
  assert.deepEqual(top[0].face.positions.filter((_,index)=>index%3===1),[expected,expected,expected,expected]);
  assert.deepEqual(top[0].face.uv,[0,1,0,0,1,0,1,1]);
  const column=surfaces(new Map([['0,1,0',fluid(8)]]));
  assert.equal(column.filter(value=>value.face.normal[1]===1).length,0);
  assert.ok(column.filter(value=>value.face.normal[1]===0).flatMap(value=>value.face.positions.filter((_,index)=>index%3===1)).includes(1));
});

test('同流体交界与完整邻面剔除，半格遮挡保留露出的侧面',()=>{
  const same=surfaces(new Map([['1,0,0',fluid(8)]]));
  assert.equal(same.filter(value=>Math.abs(value.face.normal[0])===1).length,2);
  const cube=solid([[0,0,0,1,1,1]]),blocked=surfaces(new Map([['1,0,0',cube],['0,-1,0',cube]]));
  assert.equal(blocked.filter(value=>value.face.positions.filter((_,index)=>index%3===0).every(x=>x>0.9)).length,0);
  assert.equal(blocked.filter(value=>value.light==='below').length,0);
  const slab=surfaces(new Map([['1,0,0',solid([[0,0,0,1,0.5,1]])]]));
  assert.ok(slab.some(value=>value.face.normal[0]===1));
  const own=surfaces(new Map([['0,0,0',{...fluid(8),render:cube.render}]]));
  assert.equal(own.filter(value=>value.face.normal[1]===0).length,0);
});

test('玻璃与树叶相邻使用单面水覆盖，熔岩使用流动纹理双面',()=>{
  const glass={...air,render:{.../** @type {NonNullable<typeof air.render>} */(air.render),waterOverlay:true}};
  const water=surfaces(new Map([['1,0,0',glass]])),overlay=water.filter(value=>value.face.texture===3);
  assert.equal(overlay.length,1);assert.deepEqual(overlay[0].face.normal,[1,0,0]);
  const lava=surfaces(new Map([['0,0,0',fluid(8,'lava')],['1,0,0',glass]]));
  assert.equal(lava.filter(value=>value.face.texture===3).length,0);assert.ok(lava.every(value=>value.layer==='solid'));
  assert.equal(lava.filter(value=>Math.abs(value.face.normal[0])===1).length,4);
});

test('流动液面根据高度落差选择旋转纹理，静水和异流体保持各自边界',()=>{
  const moving=surfaces(new Map([['1,0,0',fluid(4)]]));
  assert.ok(moving.filter(value=>value.face.normal[1]===1).every(value=>value.face.texture===2));
  assert.ok(moving.flatMap(value=>value.face.uv).every(value=>Number.isFinite(value)&&value>=0&&value<=1));
  const mixed=surfaces(new Map([['1,0,0',fluid(8,'lava')]]));
  assert.ok(mixed.some(value=>value.face.normal[0]===1));
});

test('静态、流动及覆盖纹理均受当前图集范围约束',()=>{
  const model=fluid(8);
  const page={revision:'fluid',models:[{stateId:1,model}],aliases:[],atlas:{url:'/api/viewer/bots/A/resources/fluid/atlas.png',columns:2,rows:2},nextCursor:null};
  assert.equal(validateViewerModel(model,4).fluid?.overlayTexture,3);
  assert.equal(viewerModelsResponse(page,'A').models[0].model.fluid?.overlayTexture,3);
  for(const name of ['stillTexture','flowTexture','overlayTexture']) {
    const invalid={...model,fluid:{.../** @type {NonNullable<typeof model.fluid>} */(model.fluid),[name]:4}};
    assert.throws(()=>validateViewerModel(invalid,4),/流体状态/);
    assert.throws(()=>viewerModelsResponse({...page,models:[{stateId:1,model:invalid}]},'A'),/流体状态/);
  }
});

test('一格halo包含斜邻及上下层，缺失邻域保留未知且网格面数受限',()=>{
  const blockStates=new Uint32Array(4096),own={x:0,y:0,z:0,blockStates,skyLight:new Uint8Array(2048).fill(255),blockLight:new Uint8Array(2048)};
  const diagonal={...own,blockStates:new Uint32Array(4096).fill(2)};
  const sections=new Map([['0,0,0',own],['1,1,1',diagonal]]),section=createViewerMeshSection(own,sections);
  assert.equal(section.blockHalo?.length,5832);assert.equal(section.blockHalo?.[17*324+17*18+17],2);
  assert.equal(section.blockHalo?.[0],4294967295);
  blockStates[8*256+8*16+8]=1;
  const models=new Map([[0,air],[1,fluid(8,'lava')],[2,air]]),mesh=meshViewerSection(createViewerMeshSection(own,sections),models);
  assert.equal(mesh.faces,11);assert.equal(mesh.unknownFluidBlocks,0);
  assert.throws(()=>meshViewerSection(createViewerMeshSection(own,sections),models,{maxFaces:10}),/预算/);
  blockStates.fill(0);blockStates[8*256+8*16]=1;
  const missing=meshViewerSection(createViewerMeshSection(own,new Map([['0,0,0',own]])),models);
  assert.equal(missing.unknownFluidBlocks,1);assert.equal(missing.faces,0);
});
