import test from 'node:test';
import assert from 'node:assert/strict';
import { parseComponentJson } from '../src/adapters/minecraft/componentJson.js';
import { createComponentDomainOps } from '../src/adapters/minecraft/componentDomainOps.js';
import { createComponentDecodeBudget,ComponentDecodeBudgetError } from '../src/adapters/minecraft/componentDecodeBudget.js';
import { isComponentCodecDataError } from '../src/adapters/minecraft/componentCodecControl.js';
import { decodeComponentStyle,componentStyleEmpty,requireComponentStyle,isComponentStyleEmpty,componentStyleFont,componentStyleFlag,applyComponentStyleTo } from '../src/adapters/minecraft/componentStyle.js';
import { ItemDefaultProjectionPortError } from '../src/adapters/minecraft/itemMaxStackProjection.js';
import { requireComponentTextColor,requireComponentClickEvent } from '../src/adapters/minecraft/componentStyleScalars.js';

/** @param {string} text @param {ReturnType<typeof createComponentDecodeBudget>} budget */
function ops(text,budget) {return createComponentDomainOps('json',parseComponentJson(text,budget),budget);}
/** @param {string} text @param {ReturnType<typeof createComponentDecodeBudget>} budget */
function decode(text,budget) {const source=ops(text,budget);return decodeComponentStyle(source,source.root);}
/** @param {string} text @param {ReturnType<typeof createComponentDecodeBudget>} budget */
function outcome(text,budget) {
  const source=ops(text,budget);
  /** @type {unknown} */let partial;
  let mapped=false;
  try {return {status:'success',value:decodeComponentStyle(source,source.root)};}
  catch(error) {
    if(!isComponentCodecDataError(error))throw error;
    /** @type {unknown} */let failure;
    try {source.control.map(()=>{throw error;},value=>{mapped=true;partial=value;return value;});}
    catch(mappedError) {if(!isComponentCodecDataError(mappedError))throw mappedError;failure=mappedError;}
    assert.ok(failure);
    return {status:'dataError',partial,mapped,message:/** @type {Error} */(failure).message};
  }
}

test('Style EMPTY在同预算JSON/NBT表示间复用，显式false/空串/默认font与命名颜色保持原值',()=>{
  const budget=createComponentDecodeBudget(),empty=componentStyleEmpty(budget);
  assert.equal(decode('{}',budget),empty);assert.equal(decode('{"bold":null,"font":null,"hoverEvent":null}',budget),empty);
  const nbt=createComponentDomainOps('nbt',{type:'compound',value:{}},budget);
  assert.equal(decodeComponentStyle(nbt,nbt.root),empty);
  const before=budget.usage();assert.equal(componentStyleEmpty(budget),empty);
  assert.equal(budget.usage().nodes,before.nodes);assert.equal(budget.usage().textBytes,before.textBytes);
  assert.notEqual(componentStyleEmpty(createComponentDecodeBudget()),empty);
  for(const text of ['{"bold":false}','{"italic":false}','{"insertion":""}','{"font":"minecraft:default"}']) {
    const value=decode(text,budget);assert.notEqual(value,empty);assert.equal(isComponentStyleEmpty(value,budget),false);
  }
  const raw=decode('{"bold":false,"font":null}',budget);assert.equal(raw.font,null);
  assert.equal(componentStyleFont(raw,budget),'minecraft:default');assert.equal(componentStyleFlag(raw,'bold',budget),false);
  const named=decode('{"color":"red"}',budget),numeric=decode('{"color":"#FF5555"}',budget);
  assert.equal(named.color?.value,numeric.color?.value);assert.equal(named.color?.name,'red');assert.equal(numeric.color?.name,null);
});

test('Style继承只补未指定字段，EMPTY快路径复用原对象且同对象非EMPTY仍产生新值',()=>{
  const budget=createComponentDecodeBudget(),empty=componentStyleEmpty(budget);
  const parent=decode('{"color":"red","bold":true,"italic":true,"underlined":true,"strikethrough":true,"obfuscated":true,"insertion":"parent","font":"custom:font","clickEvent":{"action":"open_url","value":"parent"}}',budget);
  assert.equal(applyComponentStyleTo(empty,parent,budget),parent);assert.equal(applyComponentStyleTo(parent,empty,budget),parent);
  assert.equal(applyComponentStyleTo(empty,empty,budget),empty);
  const child=decode('{"bold":false,"italic":false,"insertion":"","font":"minecraft:default","clickEvent":{"action":"run_command","value":""}}',budget);
  const merged=applyComponentStyleTo(child,parent,budget);
  assert.deepEqual(merged,{...parent,bold:false,italic:false,insertion:'',font:'minecraft:default',clickEvent:child.clickEvent});
  assert.equal(merged.color,parent.color);assert.equal(merged.clickEvent,child.clickEvent);assert.ok(Object.isFrozen(merged));
  const identical=applyComponentStyleTo(child,child,budget);assert.notEqual(identical,child);assert.deepEqual(identical,child);
  const usage=budget.usage();assert.equal(applyComponentStyleTo(empty,parent,budget),parent);
  assert.equal(budget.usage().nodes,usage.nodes);assert.equal(budget.usage().textBytes,usage.textBytes);
});

test('Style字段与无效Hover保留真实partial，实际ItemStack缺端口硬传播',()=>{
  const budget=createComponentDecodeBudget();
  const kept=outcome('{"color":"RED","bold":false,"insertion":"","font":"custom:font"}',budget);
  assert.equal(kept.status,'dataError');assert.equal(kept.mapped,true);
  assert.deepEqual(kept.partial,{color:null,bold:false,italic:null,underlined:null,strikethrough:null,obfuscated:null,
    clickEvent:null,hoverEvent:null,insertion:'',font:'custom:font'});
  const many=outcome('{"color":"RED","bold":1,"clickEvent":{"action":"open_file","value":1},"insertion":false,"font":"Upper:Bad"}',budget);
  assert.equal(many.message,'Style font 的资源名称无效。; JSON 字段需要 String。; JSON 字段需要 String。; 点击动作不允许从组件输入。; JSON 字段需要 Boolean。; 颜色名称无效。');
  assert.equal(many.partial,componentStyleEmpty(budget));
  for(const value of [null,{},1,'x']) {
    const source=ops(JSON.stringify({hoverEvent:value}),budget);
    if(value===null)assert.equal(decodeComponentStyle(source,source.root),componentStyleEmpty(budget));
    else {
      let fallbacks=0;
      assert.equal(source.control.withAlternative(()=>decodeComponentStyle(source,source.root),()=>{fallbacks++;return 1;}),1);
      assert.equal(source.control.lenientOptional(source.root,()=>decodeComponentStyle(source,source.root),componentStyleEmpty(budget)),componentStyleEmpty(budget));
      assert.equal(fallbacks,1);
    }
  }
  const source=ops('{"color":"RED","hoverEvent":{"action":"show_item","contents":{"id":"dirt"}},"font":"Upper:Bad"}',budget);
  assert.throws(()=>source.control.nested(()=>decodeComponentStyle(source,source.root)),ItemDefaultProjectionPortError);
  assert.equal(budget.usage().depth,0);
});

test('Style和叶值签发拒绝跨预算、复制、Proxy与getter，EMPTY也不能绕过父值验证',()=>{
  const budget=createComponentDecodeBudget(),other=createComponentDecodeBudget(),empty=componentStyleEmpty(budget);
  const value=decode('{"color":"red","clickEvent":{"action":"open_url","value":"x"}}',budget);let calls=0;
  const getter=Object.defineProperty({},'font',{get(){calls++;return 'minecraft:default';}});
  const revoked=Proxy.revocable(value,{});revoked.revoke();
  for(const fake of [{...value},getter,new Proxy(value,{get(){calls++;throw Error('getter');}}),revoked.proxy,null]) {
    assert.throws(()=>requireComponentStyle(fake,budget),TypeError);
    assert.throws(()=>componentStyleFont(fake,budget),TypeError);
    assert.throws(()=>applyComponentStyleTo(empty,fake,budget),TypeError);
  }
  assert.throws(()=>requireComponentStyle(value,other),TypeError);
  assert.throws(()=>applyComponentStyleTo(empty,componentStyleEmpty(other),budget),TypeError);
  assert.throws(()=>requireComponentTextColor(value.color,other),TypeError);
  assert.throws(()=>requireComponentClickEvent(value.clickEvent,other),TypeError);
  assert.equal(requireComponentTextColor(value.color,budget),value.color);
  assert.equal(requireComponentClickEvent(value.clickEvent,budget),value.clickEvent);
  for(const fake of [{...value.color},{value:123,name:'red'},new Proxy(value.color??{},{get(){calls++;throw Error('color');}})]) {
    assert.throws(()=>requireComponentTextColor(fake,budget),TypeError);
  }
  for(const fake of [{...value.clickEvent},{action:'open_url',value:'x'},new Proxy(value.clickEvent??{},{get(){calls++;throw Error('click');}})]) {
    assert.throws(()=>requireComponentClickEvent(fake,budget),TypeError);
  }
  const source=ops('{}',budget),foreign=ops('{}',other);
  assert.throws(()=>decodeComponentStyle(source,foreign.root),error=>!isComponentCodecDataError(error));
  assert.throws(()=>decodeComponentStyle({...source},source.root),TypeError);
  assert.equal(calls,0);
});

test('Style记录、font生成与错误partial守住节点文本工作量精确边界，失败不恢复额度',()=>{
  for(const text of ['{}','{"bold":false}','{"font":""}','{"font":":a"}','{"font":"custom:font"}',
    '{"font":"'+'a'.repeat(65536)+'"}','{"color":"red","clickEvent":{"action":"open_url","value":"x"}}',
    '{"color":"bad","font":"custom:font"}','{"font":"Upper:Bad"}']) {
    const baseline=createComponentDecodeBudget(),expected=outcome(text,baseline),usage=baseline.usage();
    for(const [key,limit] of /** @type {['maxNodes'|'maxTextBytes'|'maxSteps',number][]} */([
      ['maxNodes',usage.nodes],['maxTextBytes',usage.textBytes],['maxSteps',usage.steps],
    ])) {
      assert.deepEqual(outcome(text,createComponentDecodeBudget({[key]:limit})),expected);
      assert.throws(()=>outcome(text,createComponentDecodeBudget({[key]:limit-1})),ComponentDecodeBudgetError);
    }
  }
  const budget=createComponentDecodeBudget();outcome('{"font":"Upper:Bad"}',budget);const once=budget.usage();
  outcome('{"font":"Upper:Bad"}',budget);assert.ok(budget.usage().nodes>once.nodes);assert.ok(budget.usage().steps>once.steps);
});

test('Style继承生成前原子预占，预算硬错误停止回退和后继构造并逆序释放父scope',()=>{
  /** @param {Parameters<typeof createComponentDecodeBudget>[0]} [limits] */
  function prepare(limits) {
    const budget=createComponentDecodeBudget(limits),child=decode('{"bold":false}',budget),parent=decode('{"color":"red","font":"custom:font"}',budget);
    return {budget,child,parent};
  }
  const base=prepare();applyComponentStyleTo(base.child,base.parent,base.budget);const used=base.budget.usage();
  for(const [key,limit] of /** @type {['maxNodes'|'maxTextBytes'|'maxSteps',number][]} */([
    ['maxNodes',used.nodes],['maxTextBytes',used.textBytes],['maxSteps',used.steps],
  ])) {
    const exact=prepare({[key]:limit});assert.ok(Object.isFrozen(applyComponentStyleTo(exact.child,exact.parent,exact.budget)));
    const less=prepare({[key]:limit-1});assert.throws(()=>applyComponentStyleTo(less.child,less.parent,less.budget),ComponentDecodeBudgetError);
  }
  const source=ops('{"font":"custom:font"}',createComponentDecodeBudget());
  source.control.nested(()=>source.control.record([()=>decodeComponentStyle(source,source.root),()=>1],()=>1));
  const limitedBudget=createComponentDecodeBudget({maxNodes:source.budget.usage().nodes-1}),limited=ops('{"font":"custom:font"}',limitedBudget);
  let fallback=0,after=0,construct=0;
  assert.throws(()=>limited.control.nested(()=>limited.control.record([
    ()=>limited.control.orElse(()=>decodeComponentStyle(limited,limited.root),componentStyleEmpty(createComponentDecodeBudget())),
    ()=>{after++;return 1;},
  ],()=>{construct++;return 1;})),ComponentDecodeBudgetError);
  assert.equal(after,0);assert.equal(construct,0);assert.equal(limitedBudget.usage().depth,0);
  assert.throws(()=>limited.control.withAlternative(()=>decodeComponentStyle(limited,limited.root),()=>{fallback++;return 1;}),ComponentDecodeBudgetError);
  assert.equal(fallback,0);
});
