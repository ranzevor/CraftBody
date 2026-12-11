import test from 'node:test';
import assert from 'node:assert/strict';
import { validateViewerAnimations, sampleViewerAnimation, createViewerAnimationMap } from '../src/viewer/textureAnimation.js';

const animation = { texture: 0, interpolate: true, frames: [{ texture: 2, durationTicks: 3 }, { texture: 1, durationTicks: 1 }] };
test('纹理动画按游戏tick、逐帧时长和循环顺序取样', () => {
  assert.deepEqual(sampleViewerAnimation(animation,0),{current:2,next:1,blend:0});
  assert.deepEqual(sampleViewerAnimation(animation,1),{current:2,next:1,blend:1/3});
  assert.deepEqual(sampleViewerAnimation(animation,2),{current:2,next:1,blend:2/3});
  assert.deepEqual(sampleViewerAnimation(animation,3),{current:1,next:2,blend:0});
  assert.deepEqual(sampleViewerAnimation(animation,4),{current:2,next:1,blend:0});
  assert.deepEqual(sampleViewerAnimation({...animation,interpolate:false},2),{current:2,next:1,blend:0});
});
test('动画映射只改写目标纹理，同tick不重复上传，静态纹理映射稳定', () => {
  const map = createViewerAnimationMap([animation],3);
  assert.deepEqual([...map.data.slice(0,4)],[2,1,0,0]); assert.deepEqual([...map.data.slice(4,8)],[1,1,0,0]);
  assert.equal(map.update(0),false); assert.equal(map.update(1),true); assert.equal(map.data[2],Math.fround(1/3));
  assert.equal(map.update(1),false); assert.equal(map.update(3),true); assert.deepEqual([...map.data.slice(0,4)],[1,2,0,0]);
});
test('纹理动画拒绝重复目标、越界帧、非整数时长和多余字段', () => {
  for (const invalid of [[animation,animation],[{...animation,texture:3}],[{...animation,frames:[{texture:0,durationTicks:0}]}],
    [{...animation,frames:[{texture:3,durationTicks:1}]}],[{...animation,extra:true}]]) assert.throws(()=>validateViewerAnimations(invalid,3));
  assert.throws(()=>sampleViewerAnimation(animation,-1));
});
