import test from 'node:test';
import assert from 'node:assert/strict';
import { playerModeInput, PlayerModeInputError } from '../src/adapters/minecraft/playerModeInput.js';

/** @param {number} value */
function mode(value){return playerModeInput({reason:'change_game_mode',gameMode:value},7);}
test('模式事件按官方f32加0.5与Java向下取整解释，保留原值和signed32归一编号',()=>{
  const cases=[[0,0,0],[Math.fround(0.49999997),1,1],[Math.fround(0.49),0,0],[0.5,1,1],
    [1.5,2,2],[2.5,3,3],[3.5,4,0],[-0.5,0,0],[-1.5,-1,0],[NaN,0,0],
    [Infinity,2147483647,0],[-Infinity,2147483647,0],[Math.fround(-2147483904),2147483647,0],[-2147483648,-2147483648,0]];
  for(const [value,id,expected] of cases) {
    const result=mode(value);assert.ok(result);assert.ok(Object.is(result.rawValue,value));assert.equal(result.roundedId,id,String(value));assert.equal(result.gamemode,expected,String(value));
    assert.equal(result.sequence,7);assert.ok(Object.isFrozen(result));
  }
});
test('其他游戏事件不改玩家模式，未解码f32和访问器拒绝',()=>{
  assert.equal(playerModeInput({reason:'rain_level_change',gameMode:1},1),null);
  assert.throws(()=>mode(0.1),PlayerModeInputError);
  let reads=0;const params={reason:'change_game_mode'};Object.defineProperty(params,'gameMode',{get(){reads++;return 1;}});
  assert.throws(()=>playerModeInput(params,1));assert.equal(reads,0);
});
