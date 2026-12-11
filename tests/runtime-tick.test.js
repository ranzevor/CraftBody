import test from 'node:test';
import assert from 'node:assert/strict';
import { createRuntimeTick } from '../src/bootstrap/runtimeTick.js';
import { FakeClock } from './helpers/fakeClock.js';

test('客户端节拍只有当前会话活动时按20Hz执行，重复refresh不增加计时器',()=>{
  const clock=new FakeClock();let current=false,ticks=0;
  const ticker=createRuntimeTick({clock,isCurrent:()=>current,tick:()=>{ticks++;},onFailure:error=>{throw error;}});
  ticker.refresh();assert.equal(clock.pendingCount,0);
  current=true;ticker.refresh();ticker.refresh();assert.equal(clock.pendingCount,1);
  clock.advanceTo(100);assert.equal(ticks,2);assert.equal(clock.pendingCount,1);
  current=false;ticker.refresh();assert.equal(clock.pendingCount,0);
  current=true;ticker.refresh();clock.advanceTo(150);assert.equal(ticks,3);
  ticker.dispose();ticker.dispose();clock.advanceTo(1000);assert.equal(ticks,3);assert.equal(clock.pendingCount,0);
});

test('错过的节拍直接跳过，重入关闭使原代次不能续排',()=>{
  const clock=new FakeClock();let ticks=0;
  const ticker=createRuntimeTick({clock,isCurrent:()=>true,tick:()=>{ticks++;if(ticks===2)ticker.dispose();},onFailure:error=>{throw error;}});
  ticker.refresh();clock.advanceTo(500,{deferCallbacks:true});clock.flush();
  assert.equal(ticks,1);assert.equal(clock.pendingCount,1);
  clock.advanceTo(550);assert.equal(ticks,2);assert.equal(clock.pendingCount,0);
});

test('调度携带目标节拍，晚到不足一拍保持相位，跨过整拍只运行一次',()=>{
  const clock=new FakeClock(), targets=/** @type {number[]} */([]);
  const ticker=createRuntimeTick({clock,isCurrent:()=>true,tick:target=>targets.push(target),onFailure:error=>{throw error;}});
  ticker.refresh();
  for (const actual of [78,102,500,550]) {
    clock.advanceTo(actual,{deferCallbacks:true});clock.flush();
  }
  assert.deepEqual(targets,[50,100,500,550]);
  ticker.dispose();assert.equal(clock.pendingCount,0);
});

test('节拍执行失败停止当前循环并交回故障处理',()=>{
  const clock=new FakeClock();
  /** @type {unknown[]} */const errors=[];
  const failure=new Error('tick');
  const ticker=createRuntimeTick({clock,isCurrent:()=>true,tick:()=>{throw failure;},onFailure:error=>{errors.push(error);}});
  ticker.refresh();clock.advanceTo(50);
  assert.deepEqual(errors,[failure]);assert.equal(clock.pendingCount,0);
  ticker.dispose();
});

test('资格回调同步关闭后不执行物理节拍，首次调度读时钟也复核关闭',()=>{
  const clock=new FakeClock();let checks=0,ticks=0;
  const ticker=createRuntimeTick({clock,isCurrent:()=>{if(++checks===2)ticker.dispose();return true;},
    tick:()=>{ticks++;},onFailure:error=>{throw error;}});
  ticker.refresh();clock.advanceTo(50);assert.equal(ticks,0);assert.equal(clock.pendingCount,0);
  const another=createRuntimeTick({clock:{...clock,nowMonoMs:()=>{another.dispose();return 50;},scheduleAt:clock.scheduleAt.bind(clock),waitUntil:clock.waitUntil.bind(clock)},
    isCurrent:()=>true,tick:()=>{ticks++;},onFailure:error=>{throw error;}});
  another.refresh();assert.equal(clock.pendingCount,0);assert.equal(ticks,0);
});

test('旧资格检查重入建立新循环后抛错，保留新代次计时器',()=>{
  const clock=new FakeClock();let checks=0,ticks=0,failures=0;
  const ticker=createRuntimeTick({clock,isCurrent:()=>{if(++checks===1){ticker.refresh();throw new Error('old-refresh');}return true;},
    tick:()=>{ticks++;},onFailure:()=>{failures++;}});
  ticker.refresh();assert.equal(clock.pendingCount,1);assert.equal(failures,0);
  clock.advanceTo(50);assert.equal(ticks,1);assert.equal(clock.pendingCount,1);
  ticker.dispose();assert.equal(clock.pendingCount,0);
});
