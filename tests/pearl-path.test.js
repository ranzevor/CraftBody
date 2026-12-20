import test from 'node:test';
import assert from 'node:assert/strict';
import { minecraftBlockRules } from '../src/adapters/minecraft/blockRulesData.js';
import { checkPearlPath } from '../src/world/pearlPath.js';

/** @typedef {Parameters<typeof checkPearlPath>[0]} Input */
/** @param {string} name */
function state(name){
  const rule=minecraftBlockRules.stateByName?.('minecraft:'+name);
  assert.ok(rule,name);
  return rule;
}
const stone=state('stone'),air=state('air');
const bounds={minX:-80,minZ:-80,maxX:80,maxZ:80};
/** @type {Input['read']} */
const flat=p=>p.y<64?stone:air;
/** @param {number} x @param {number} y @param {number} z
 * @param {ReturnType<Input['read']>} rule @returns {Input['read']} */
const cell=(x,y,z,rule)=>p=>p.x===x&&p.y===y&&p.z===z?rule:flat(p);

/** @param {number} [distance] @param {number} [height] @returns {Input} */
function route(distance=8,height=64){
  const count=Math.ceil(distance/1.4),target={x:distance+0.5,y:height,z:0.5};
  const path=Array.from({length:count},(_,i)=>{
    const t=i/count;
    return {x:0.5+distance*t,y:65.52+(height-65.52)*t+(height>64?1.6*t*(1-t):0),z:0.5};
  });
  return {path:[...path,target],target,read:flat,bounds,entities:[]};
}

test('珍珠沿空旷路线抵达干燥地面，支持短程、负坐标及不同高度',()=>{
  for(const distance of [2,4,6,8])assert.equal(checkPearlPath(route(distance)),null);
  const base=route(),path=base.path.map(p=>({...p,x:-p.x,z:-p.z}));
  assert.equal(checkPearlPath({...base,path,target:path[path.length-1]}),null);
  for(const height of [63,65]){
    const input=route(8,height);
    assert.equal(checkPearlPath({...input,read:p=>p.x<4?flat(p):p.y<height?stone:air}),null);
  }
});

test('落点周围、提前落地的来向和头顶均须已加载且安全',()=>{
  const input=route();
  for(const name of ['air','water','lava','magma_block','powder_snow','oak_fence']){
    assert.equal(checkPearlPath({...input,read:cell(9,63,-1,state(name))}),'landing',name);
  }
  for(const read of [cell(8,64,0,state('fire')),cell(7,64,1,state('water')),cell(9,65,1,stone),
    cell(6,63,0,air),cell(7,66,0,stone)])assert.equal(checkPearlPath({...input,read}),'landing');
  assert.equal(checkPearlPath({...input,read:cell(6,63,0,null)}),'unloaded');
  assert.equal(checkPearlPath({...input,read:cell(6,63,1,null)}),null);
  assert.equal(checkPearlPath({...input,read:cell(8,63,0,state('grass_block'))}),null);
});

test('珍珠逐段拒绝提前撞地、穿水和未加载格，相邻障碍不拦截',()=>{
  const input=route();
  for(const read of [cell(1,65,0,stone),cell(2,65,0,state('water')),cell(1,64,0,state('oak_fence')),
    cell(4,64,0,stone)])assert.equal(checkPearlPath({...input,read}),'blocked');
  assert.equal(checkPearlPath({...input,read:cell(3,65,0,null)}),'unloaded');
  assert.equal(checkPearlPath({...input,read:cell(3,65,1,stone)}),null);
});

test('实体相交检查覆盖两次采样之间和抵达时的身体空间，排除斜线外接盒空角',()=>{
  const input=route();
  const thin={minX:1.1,maxX:1.2,minY:65.3,maxY:65.5,minZ:0.45,maxZ:0.55};
  const atHead={minX:8,maxX:8.5,minY:65.5,maxY:66,minZ:0.2,maxZ:0.8};
  for(const box of [thin,atHead])assert.equal(checkPearlPath({...input,entities:[box]}),'entity');
  const path=input.path.map(p=>({...p,z:p.x}));
  const diagonal={...input,path,target:path[path.length-1]};
  assert.equal(checkPearlPath({...diagonal,entities:[{...thin,minZ:1,maxZ:1.2}]}),'entity');
  assert.equal(checkPearlPath({...diagonal,entities:[{...thin,minZ:1.95,maxZ:2.1}]}),null);
});

test('珍珠路线和出口留在世界边界内，拒绝无接触点和错误终点',()=>{
  const input=route();
  const local={minX:0,minZ:-1,maxX:10,maxZ:2};
  assert.equal(checkPearlPath({...input,bounds:local}),null);
  for(const edge of [{minX:0.4},{maxX:9.5}]){
    assert.equal(checkPearlPath({...input,bounds:{...local,...edge}}),'border');
  }
  assert.equal(checkPearlPath({...input,path:[]}), 'invalid');
  assert.equal(checkPearlPath({...input,target:{...input.target,y:64.5}}),'invalid');
  assert.equal(checkPearlPath({...input,target:{...input.target,x:7.5}}),'invalid');
  assert.equal(checkPearlPath({...input,path:[{...input.target,y:65.52},input.target]}),'invalid');
});
