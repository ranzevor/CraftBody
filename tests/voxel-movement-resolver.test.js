import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createVoxelMovementResolver } from '../src/physics/voxelMovementResolver.js';
import { BlockRulesError } from '../src/contracts/block-rules.js';
const reference=JSON.parse(readFileSync(new URL('./fixtures/movement-collision-java-1.21.1.json',import.meta.url),'utf8'),(_,value)=>value==='Infinity'?Infinity:value==='-Infinity'?-Infinity:value);
const resolver=createVoxelMovementResolver();
test('96组游戏本体碰撞、边界与台阶参考保持位移、网格和f32高度',()=>{
  assert.equal(reference.length,96);
  for(const row of reference){
    const value=resolver.resolve(row.input);assert.equal(value.reason,null,row.id);
    assert.deepEqual(value.movement,row.movement,row.id);assert.equal(value.stepped,row.stepped,row.id);
    const v=row.movement,b=row.input.bounds;
    assert.deepEqual(value.bounds,{minX:b.minX+v.x,minY:b.minY+v.y,minZ:b.minZ+v.z,maxX:b.maxX+v.x,maxY:b.maxY+v.y,maxZ:b.maxZ+v.z},row.id);
  }
});
test('独立台阶形状包含上方顶板，预算不足不能产生部分位移成功',()=>{
  const closed=reference.find(/** @param {any} row */row=>row.id==='step-ceiling');assert.ok(closed);
  assert.equal(resolver.resolve(closed.input).stepped,false);
  const query=createVoxelMovementResolver({maxWork:1}),value=query.resolve(closed.input);
  assert.equal(value.reason,'queryLimit');assert.equal(value.movement,null);assert.equal(value.bounds,null);
  assert.throws(()=>createVoxelMovementResolver({maxWork:0}),BlockRulesError);
});
test('Voxel坐标不可被包围箱替代，非法网格、源访问器和重复坐标拒绝',()=>{
  const row=reference[0],bad=structuredClone(row.input);
  bad.shapes[0].coordinates.x=[0,1];
  assert.throws(()=>resolver.resolve(bad),BlockRulesError);
  const duplicate=structuredClone(row.input);duplicate.shapes[0].coordinates.x.push(duplicate.shapes[0].coordinates.x.at(-1));
  assert.throws(()=>resolver.resolve(duplicate),BlockRulesError);
  const accessor=structuredClone(row.input);Object.defineProperty(accessor,'movement',{get(){throw Error('must not run');}});
  assert.throws(()=>resolver.resolve(accessor),TypeError);
  const before=structuredClone(row.input);resolver.resolve(row.input);assert.deepEqual(row.input,before);
});
