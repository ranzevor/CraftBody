
import assert from 'node:assert/strict';
import test from 'node:test';
import { readComponentNbtPath,compileComponentNbtPath } from '../src/adapters/minecraft/componentNbtPath.js';
import { createComponentDecodeBudget,ComponentDecodeBudgetError } from '../src/adapters/minecraft/componentDecodeBudget.js';
import { ComponentExpressionBoundsError,ComponentExpressionSyntaxError,componentExpressionSyntaxDetails } from '../src/adapters/minecraft/componentExpressionCursor.js';

test('无节点及已跳过深matcher不进入递归层级，原文与非零起点保持完整',()=>{
  const raw='{x:'.repeat(513)+'1'+'}'.repeat(513)+' ';
  for(const action of [readComponentNbtPath,compileComponentNbtPath]){
    const budget=createComponentDecodeBudget({maxDepth:0});
    for(const start of [raw.length-1,raw.length]){
      const value=action(raw,budget,start);assert.ok(value.compiled);
      assert.equal(value.raw,raw);assert.equal(value.start,start);assert.equal(value.cursor,start);
      assert.equal(value.consumed,'');assert.equal(value.compiled.original,'');
      assert.equal(value.compiled.nodes.length,0);assert.equal(value.compiled.positions.length,0);
      assert.equal(budget.usage().depth,0);assert.equal(budget.usage().peakDepth,0);
    }
  }
});

test('非零起点索引语法回退与末端bracket硬bounds保留绝对游标',()=>{
  const prefix='prefix/';
  for(const action of [readComponentNbtPath,compileComponentNbtPath]){
    assert.throws(()=>action(prefix+'[',createComponentDecodeBudget(),prefix.length),error=>{
      assert.ok(error instanceof ComponentExpressionBoundsError);assert.equal(error.cursor,prefix.length+1);
      assert.equal(componentExpressionSyntaxDetails(error),undefined);return true;
    });
  }
  for(const tail of ['[-]','[2147483648]','[1.0]']){
    const value=compileComponentNbtPath(prefix+tail,createComponentDecodeBudget(),prefix.length);
    assert.equal(value.compiled,null);assert.equal(value.cursor,prefix.length+1);assert.equal(value.consumed,'[');
  }
  const matcher=compileComponentNbtPath(prefix+'{x:',createComponentDecodeBudget(),prefix.length);
  assert.equal(matcher.compiled,null);assert.equal(matcher.cursor,prefix.length+3);assert.equal(matcher.consumed,'{x:');
});

test('失败调用与非零起点不改变早先冻结位置表或共享AllElements',()=>{
  const first=readComponentNbtPath('[][]',createComponentDecodeBudget());assert.ok(first.compiled);
  const compiled=first.compiled,singleton=compiled.nodes[0];
  assert.equal(compileComponentNbtPath('[][].{x:1}',createComponentDecodeBudget()).compiled,null);
  const prefix='prefix/',later=readComponentNbtPath(prefix+'[][][]',createComponentDecodeBudget(),prefix.length);
  assert.ok(later.compiled);assert.equal(later.compiled.positions.length,1);
  for(const node of later.compiled.nodes)assert.equal(node,singleton);
  assert.equal(later.compiled.positions[0].position,6);assert.equal(compiled.positions[0].position,4);
  assert.notEqual(compiled.positions,later.compiled.positions);
  assert.deepEqual(Object.keys(singleton),['kind']);assert.ok(Object.isFrozen(singleton));
  assert.equal(Reflect.set(singleton,'position',6),false);
  assert.equal(compiled.positions[0].position,4);
});

test('父512层已满时平面与零节点仍成功，Compound仅硬拒绝且恢复父层级',()=>{
  const budget=createComponentDecodeBudget();
  /** @type {(()=>void)[]} */const release=[];
  try{
    for(let index=0;index<512;index++)release.push(budget.enter());
    assert.ok(readComponentNbtPath('a.b.[]',budget).compiled);
    assert.equal(compileComponentNbtPath('',budget).compiled?.nodes.length,0);
    assert.equal(budget.usage().depth,512);
    for(const action of [readComponentNbtPath,compileComponentNbtPath]){
      assert.throws(()=>action('{}',budget),error=>{
        assert.ok(error instanceof ComponentDecodeBudgetError);assert.equal(error.code,'componentDepthLimit');
        assert.equal(componentExpressionSyntaxDetails(error),undefined);return true;
      });
      assert.equal(budget.usage().depth,512);
    }
  }finally{for(const leave of release.reverse())leave();}
  assert.equal(budget.usage().depth,0);
});

/** @param {number} depth */
function nested(depth){return '{a:'.repeat(depth-1)+'{z:1}'+'}'.repeat(depth-1);}
test('512成功与513硬失败均不重建预算，父三层按剩余509层处理非零matcher',()=>{
  for(const action of [readComponentNbtPath,compileComponentNbtPath]){
    const full=createComponentDecodeBudget();assert.ok(action(nested(512),full).compiled);
    assert.equal(full.usage().peakDepth,512);assert.equal(full.usage().depth,0);
    assert.throws(()=>action(nested(513),full),error=>{
      assert.ok(error instanceof ComponentDecodeBudgetError);assert.equal(error.code,'componentDepthLimit');return true;
    });
    assert.equal(full.usage().depth,0);
    const budget=createComponentDecodeBudget(),release=[budget.enter(),budget.enter(),budget.enter()];
    try{
      const prefix='prefix/';
      assert.ok(action(prefix+nested(509)+'.tail',budget,prefix.length).compiled);
      assert.equal(budget.usage().depth,3);assert.equal(budget.usage().peakDepth,512);
      assert.throws(()=>action(prefix+nested(510),budget,prefix.length),error=>{
        assert.ok(error instanceof ComponentDecodeBudgetError);assert.equal(error.code,'componentDepthLimit');return true;
      });
      assert.equal(budget.usage().depth,3);assert.ok(action('[]',budget).compiled);
    }finally{for(const leave of release.reverse())leave();}
    assert.equal(budget.usage().depth,0);
  }
});

test('语法私有签发位置不随公开字段改变，伪造或已撤销Proxy不获得身份',()=>{
  const raw='prefix/foo..',start=7;
  assert.throws(()=>readComponentNbtPath(raw,createComponentDecodeBudget(),start),error=>{
    assert.ok(error instanceof ComponentExpressionSyntaxError);
    const details=componentExpressionSyntaxDetails(error);assert.ok(details);assert.equal(details.cursor,11);
    Object.assign(error,{cursor:0,reason:'other',code:'other',javaClass:'other'});
    assert.equal(componentExpressionSyntaxDetails(error),details);assert.ok(Object.isFrozen(details));
    const proxy=Proxy.revocable(error,{});proxy.revoke();assert.equal(componentExpressionSyntaxDetails(proxy.proxy),undefined);
    return true;
  });
  let reads=0;const fake=Object.create(ComponentExpressionSyntaxError.prototype,{
    cursor:{get(){reads++;return 11;}},reason:{get(){reads++;return 'invalidNbtPath';}}
  });
  assert.equal(componentExpressionSyntaxDetails(fake),undefined);assert.equal(reads,0);
});
