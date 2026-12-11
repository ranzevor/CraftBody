import test from 'node:test';
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { readComponentEntitySelector,compileComponentEntitySelector } from '../src/adapters/minecraft/componentEntitySelector.js';
import { componentSelectorEntityTypes } from '../src/adapters/minecraft/componentSelectorEntityTypes.js';
import { createComponentDecodeBudget,ComponentDecodeBudgetError } from '../src/adapters/minecraft/componentDecodeBudget.js';
import { ComponentExpressionSyntaxError,componentExpressionSyntaxDetails } from '../src/adapters/minecraft/componentExpressionCursor.js';
import { createComponentCodecControl } from '../src/adapters/minecraft/componentCodecControl.js';

/** @param {string} raw */
function selector(raw) {
  const compiled=readComponentEntitySelector(raw,createComponentDecodeBudget()).compiled;
  assert.ok(compiled);return compiled;
}
/** @param {unknown} value */
function frozen(value) {
  if(value===null||typeof value!=='object')return;
  assert.ok(Object.isFrozen(value));for(const child of Object.values(value))frozen(child);
}

test('选择器与普通名字保留真实前缀、UTF16起点、UUID分支和冻结结果',()=>{
  const source='prefix/🚀@n[tag=,name="x y"] tail',start=9;
  const value=readComponentEntitySelector(source,createComponentDecodeBudget(),start);frozen(value);
  assert.equal(value.raw,source);assert.equal(value.start,start);
  assert.equal(value.consumed,'@n[tag=,name="x y"]');assert.equal(value.cursor,28);
  assert.equal(value.compiled?.selectorType,'n');assert.equal(value.compiled?.maxResults,1);
  assert.equal(value.compiled?.includesEntities,true);assert.equal(value.compiled?.order,'nearest');
  assert.equal(selector('Alice:tail').name,'Alice');assert.equal(selector('1-1-1-1-1').kind,'uuid');
  assert.equal(selector('1-1-1-1-1').uuid,'00000001-0001-0001-0001-000000000001');
  assert.equal(selector('"１１１１１１１１-１１１１-１１１１-１１１１-１１１１１１１１１１１１"').kind,'uuid');
  assert.equal(selector('"@e"').name,'@e');assert.equal(selector('"\ud800"').name,'\ud800');
  assert.equal(selector('"'+ '😀'.repeat(8)+'"').name,'😀'.repeat(8));
  assert.throws(()=>selector('"'+ '😀'.repeat(9)+'"'),ComponentExpressionSyntaxError);
});

test('21选项的顺序排斥、空条件、map最后覆盖与最终化顺序保持独立',()=>{
  const value=selector('@e[y_rotation=170..-170,level=2..,x_rotation=..10,team=!a,team=b,tag=,scores={a=1 a=2,b=-3},advancements={x={c=true c=false},x=false,y={}},predicate=!a]');
  assert.deepEqual(value.conditions.map(condition=>condition.kind),
    ['alive','team','team','tag','scores','advancements','predicate','rotation','rotation','level']);
  assert.equal(value.conditions[3].value,'');assert.equal(value.includesEntities,false);
  const scoreMap=value.conditions[4].entries;
  assert.deepEqual(scoreMap.map(/** @param {any} entry */entry=>entry.key),['a','b']);
  assert.equal(scoreMap[0].value.min,2);assert.equal(scoreMap[1].value.min,-3);
  const advancementMap=value.conditions[5].entries;
  assert.deepEqual(advancementMap.map(/** @param {any} entry */entry=>entry.key),['minecraft:x','minecraft:y']);
  assert.equal(advancementMap[0].value.kind,'done');assert.equal(advancementMap[0].value.done,false);
  assert.equal(advancementMap[1].value.kind,'criteria');assert.deepEqual(advancementMap[1].value.entries,[]);
  const criteria=selector('@e[advancements={x={c=true,c=false}}]').conditions[1].entries[0].value.entries;
  assert.equal(criteria.length,1);assert.equal(criteria[0].value.done,false);
  assert.equal(value.conditions[7].axis,'x');assert.equal(value.conditions[7].min,0);
  assert.equal(value.conditions[8].axis,'y');assert.equal(value.conditions[8].max,-170);
  for(const raw of ['@e[name=!a,name=b]','@e[gamemode=!creative,gamemode=survival]',
    '@e[type=!pig,type=cow]','@p[type=player]','@s[sort=random]','@e[scores={},scores={}]',
    '@e[advancements={},advancements={}]'])assert.throws(()=>selector(raw),ComponentExpressionSyntaxError);
  assert.equal(selector('@e[scores={},advancements={}]').conditions.length,1);
  assert.equal(selector('@e[scores={},advancements={}]').includesEntities,true);
});

test('固定130实体目录区分具体类型、标签及动态条件，不用缺省pig代替未知类型',()=>{
  assert.ok(Object.isFrozen(componentSelectorEntityTypes));assert.equal(componentSelectorEntityTypes.length,130);
  assert.equal(componentSelectorEntityTypes[128],'minecraft:player');assert.equal(componentSelectorEntityTypes[129],'minecraft:fishing_bobber');
  for(const key of componentSelectorEntityTypes)assert.equal(selector('@e[type='+key+']').exactType,key);
  assert.throws(()=>selector('@e[type=unknown]'),ComponentExpressionSyntaxError);
  const tags=selector('@e[type=#unknown,type=#another,type=pig]');
  assert.equal(tags.exactType,'minecraft:pig');assert.deepEqual(tags.conditions.map(condition=>condition.kind),['alive','typeTag','typeTag','type']);
  assert.equal(selector('@e[predicate=unknown,advancements={unknown=true}]').conditions.length,3);
});

test('空间盒覆盖缺轴、负delta、距离优先级、负零与旋转缺端点',()=>{
  assert.deepEqual(selector('@e[dx=-2]').relativeBox,{minX:-2,minY:0,minZ:0,maxX:1,maxY:1,maxZ:1});
  assert.deepEqual(selector('@e[distance=..3]').relativeBox,{minX:-3,minY:-3,minZ:-3,maxX:4,maxY:4,maxZ:4});
  assert.equal(selector('@e[distance=2..]').relativeBox,null);
  assert.deepEqual(selector('@e[dx=0,distance=..3]').relativeBox,{minX:0,minY:0,minZ:0,maxX:1,maxY:1,maxZ:1});
  assert.ok(Object.is(selector('@e[x=-0]').coordinates.x,-0));
  const rotation=selector('@e[x_rotation=10..]').conditions[1];
  assert.equal(rotation.min,10);assert.equal(rotation.max,-1);assert.equal(rotation.range.max,null);
  const overflow=selector('@e[x_rotation='+ '9'.repeat(400)+']'),f32=Buffer.alloc(4),f64=Buffer.alloc(8);
  f32.writeFloatBE(overflow.rotations.x?.min??0);assert.equal(f32.toString('hex'),'ffc00000');
  f64.writeDoubleBE(overflow.conditions[1].min);assert.equal(f64.toString('hex'),'7ff8000000000000');
});

test('所有结果临界额度先预占，生成及失败沿父预算累计，原文尾部也受文本限制',()=>{
  for(const raw of ['Alice','1-1-1-1-1','@n','@e[tag=a,tag=!b]','@e[type=!pig,type=!cow]',
    '@e[distance=1..2,dx=-3,x=-0,x_rotation=..90,level=1]',
    '@e[scores={a=1,a=2,b=-3}]','@e[advancements={a={x=true,x=false},b=false}]',
    '@e[nbt={a:[I;1,2],b:[]}]','@e[predicate=!unknown]']) {
    const baseline=createComponentDecodeBudget();readComponentEntitySelector(raw,baseline);const usage=baseline.usage();
    for(const [field,limit] of /** @type {['maxNodes'|'maxTextBytes'|'maxSteps',number][]} */([
      ['maxNodes',usage.nodes],['maxTextBytes',usage.textBytes],['maxSteps',usage.steps],
    ])) {
      frozen(readComponentEntitySelector(raw,createComponentDecodeBudget({[field]:limit})));
      assert.throws(()=>readComponentEntitySelector(raw,createComponentDecodeBudget({[field]:limit-1})),ComponentDecodeBudgetError);
    }
  }
  const raw='@e[tag=a,',single=createComponentDecodeBudget(),repeated=createComponentDecodeBudget();
  assert.throws(()=>readComponentEntitySelector(raw,single),ComponentExpressionSyntaxError);
  for(let i=0;i<2;i++)assert.throws(()=>readComponentEntitySelector(raw,repeated),ComponentExpressionSyntaxError);
  for(const key of /** @type {const} */(['nodes','textBytes','steps']))assert.equal(repeated.usage()[key],single.usage()[key]*2);
  assert.throws(()=>readComponentEntitySelector('@e'+'x'.repeat(1000),createComponentDecodeBudget({maxTextBytes:500})),ComponentDecodeBudgetError);
});

test('UUID标准文本在节点与文本额度不足时不进入BigInt十六进制物化',()=>{
  const original=BigInt.prototype.toString;let calls=0;
  BigInt.prototype.toString=function(radix){if(radix===16)calls++;return original.call(this,radix);};
  try {
    for(const limits of [{maxNodes:53},{maxTextBytes:268}]) {
      calls=0;assert.throws(()=>readComponentEntitySelector('1-1-1-1-1',createComponentDecodeBudget(limits)),ComponentDecodeBudgetError);
      assert.equal(calls,0);
    }
    calls=0;assert.equal(selector('1-1-1-1-1').kind,'uuid');assert.equal(calls,1);
  } finally {BigInt.prototype.toString=original;}
});

test('选择器平面结构不占递归层级，NBT使用实际父剩余额度并在失败后恢复',()=>{
  assert.equal(readComponentEntitySelector('@e[tag=x,scores={a=1}]',createComponentDecodeBudget({maxDepth:0})).compiled?.conditions.length,3);
  const full=createComponentDecodeBudget({maxDepth:1}),release=full.enter();
  try {
    assert.ok(readComponentEntitySelector('@e[x_rotation=0..90]',full).compiled);
    assert.equal(full.usage().depth,1);
    assert.throws(()=>compileComponentEntitySelector('@e[nbt={}]',full),ComponentDecodeBudgetError);
    assert.equal(full.usage().depth,1);
  } finally {release();}
  const nested=createComponentDecodeBudget({maxDepth:2}),parent=nested.enter();
  try {
    assert.ok(readComponentEntitySelector('@e[nbt={a:1}]',nested).compiled);
    assert.throws(()=>readComponentEntitySelector('@e[nbt={a:{}}]',nested),ComponentDecodeBudgetError);
    assert.equal(nested.usage().depth,1);
  } finally {parent();}
  assert.throws(()=>compileComponentEntitySelector('@e[nbt='+ '{a:'.repeat(513)+'0'+'}'.repeat(513)+']',
    createComponentDecodeBudget()),ComponentDecodeBudgetError);
});

test('构造器仅吸收签发语法，compiled:null为完整成功，EOF与非法来源保持对应边界',()=>{
  for(const raw of ['@e[scores={','@e[scores={a=','@e[advancements={a={x=true}',
    '@e[x=bad]','@e[name=!a,name=b]']) {
    const baseline=createComponentDecodeBudget(),value=compileComponentEntitySelector(raw,baseline);
    assert.equal(value.compiled,null);assert.ok(Object.isFrozen(value));
    assert.throws(()=>readComponentEntitySelector(raw,createComponentDecodeBudget()),error=>{
      assert.ok(error instanceof ComponentExpressionSyntaxError);
      assert.equal(componentExpressionSyntaxDetails(error)?.cursor,value.cursor);return true;
    });
  }
  const budget=createComponentDecodeBudget(),control=createComponentCodecControl(budget);
  const preserved=control.orElse(()=>compileComponentEntitySelector('@q',budget),null);
  assert.ok(preserved);assert.equal(preserved.compiled,null);
  let fallback=0;
  const fuzzy=control.fuzzy([()=>compileComponentEntitySelector('@q',budget),()=>{fallback++;return compileComponentEntitySelector('@e',budget);}]);
  assert.equal(fuzzy.compiled,null);assert.equal(fallback,0);
  assert.throws(()=>compileComponentEntitySelector('@q',createComponentDecodeBudget({maxSteps:0})),ComponentDecodeBudgetError);
  let accesses=0;
  const source={toString(){accesses++;return '@e';}},fake=Object.defineProperty({},'step',{get(){accesses++;throw new Error('getter');}});
  const proxy=Proxy.revocable(createComponentDecodeBudget(),{});proxy.revoke();
  assert.throws(()=>readComponentEntitySelector(source,createComponentDecodeBudget()),TypeError);
  for(const value of [fake,proxy.proxy])assert.throws(()=>compileComponentEntitySelector('@e',value),ComponentDecodeBudgetError);
  for(const start of [-1,3,0.5,NaN,Infinity,null,false])assert.throws(
    ()=>readComponentEntitySelector('@e',createComponentDecodeBudget(),/** @type {any} */(start)),TypeError);
  assert.equal(accesses,0);
});
