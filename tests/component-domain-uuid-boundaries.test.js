import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseComponentJson } from '../src/adapters/minecraft/componentJson.js';
import { createComponentDomainOps } from '../src/adapters/minecraft/componentDomainOps.js';
import { decodeComponentDomainUuid } from '../src/adapters/minecraft/componentUuid.js';
import { createComponentDecodeBudget,ComponentDecodeBudgetError } from '../src/adapters/minecraft/componentDecodeBudget.js';
import { ComponentJsonNumberError } from '../src/adapters/minecraft/componentJsonOps.js';
import { createComponentCodecControl,ComponentCodecDataError,isComponentCodecDataError } from '../src/adapters/minecraft/componentCodecControl.js';

/** @param {string} text @param {Parameters<typeof createComponentDecodeBudget>[0]} [limits] */
function json(text,limits) {
  const budget=createComponentDecodeBudget(limits);
  return createComponentDomainOps('json',parseComponentJson(text,budget),budget);
}
/** @param {unknown} tag @param {Parameters<typeof createComponentDecodeBudget>[0]} [limits] */
function nbt(tag,limits) {return createComponentDomainOps('nbt',tag,createComponentDecodeBudget(limits));}
/** @param {ReturnType<typeof createComponentDomainOps>} ops */
function result(ops) {
  /** @type {unknown} */let partial;
  try {return {status:'success',value:ops.control.map(()=>decodeComponentDomainUuid(ops,ops.root),value=>{partial=value;return value;})};}
  catch(error) {
    if(!isComponentCodecDataError(error))throw error;
    return {status:'dataError',partial,message:/** @type {Error} */(error).message};
  }
}

test('领域UUID保留96项Java字符串准入且不放宽签发JSON/NBT来源',()=>{
  const reference=JSON.parse(readFileSync(new URL('./fixtures/component-uuid-reference.json',import.meta.url),'utf8'));
  for(const row of reference.cases) {
    const text=(row.inputUnits.match(/.{4}/g)??[]).map(/** @param {string} unit */unit=>String.fromCharCode(parseInt(unit,16))).join('');
    for(const ops of [json(JSON.stringify(text)),nbt({type:'string',value:text})]) {
      const observed=result(ops);
      if(row.uuid===null) {
        assert.equal(observed.status,'dataError');assert.equal(observed.partial,undefined);
        assert.match(observed.message??'',/Failed to parse either\. First: .*; Second: UUID字符串无效。/s);
      } else {assert.equal(observed.status,'success');assert.equal(observed.value,row.uuid);}
    }
  }
});

test('领域UUID数值分支的四项、短集合及长集合partial遵循真实fixedSize语义',()=>{
  const expected='00000001-0000-0002-0000-000300000004';
  for(const text of ['[1,2,3,4]','[1.9,2.9,3.1,4.9]','[4294967297,4294967298,4294967299,4294967300]']) {
    const ops=json(text);assert.equal(decodeComponentDomainUuid(ops,ops.root),expected);
  }
  for(const length of [0,1,3,5,6,25]) {
    const values=Array.from({length},(_,index)=>index+1);
    for(const ops of [json(JSON.stringify(values)),nbt({type:'intArray',value:values})]) {
      const observed=result(ops);assert.equal(observed.status,'dataError');
      if(length>4) {assert.equal(observed.partial,expected);assert.equal(observed.message,'Input is not a list of 4 ints');}
      else {
        assert.equal(observed.partial,undefined);
        assert.match(observed.message??'',/^Failed to parse either\. First: Input is not a list of 4 ints; Second: /);
      }
    }
  }
  for(const tag of [
    {type:'byteArray',value:[1,2,3,4]},
    {type:'longArray',value:[0x100000001n,0x100000002n,0x100000003n,0x100000004n]},
    {type:'list',value:{type:'double',value:[1.9,2.9,3.1,4.9]}},
    {type:'list',value:{type:'compound',value:[
      {'':{type:'byte',value:1}},{'':{type:'short',value:2}},
      {'':{type:'long',value:3n}},{'':{type:'float',value:4.9}},
    ]}},
  ]) {const ops=nbt(tag);assert.equal(decodeComponentDomainUuid(ops,ops.root),expected);}
});

test('全部Number检查先于intValue，巨大指数第5项硬失败而第6项不转换',()=>{
  const huge='1e9999999999999';
  for(const text of ['['+huge+',2,3,4]','[1,2,3,'+huge+']','[1,2,3,4,'+huge+']']) {
    const ops=json(text);assert.throws(()=>decodeComponentDomainUuid(ops,ops.root),ComponentJsonNumberError);
  }
  const sixth=json('[1,2,3,4,5,'+huge+']');
  assert.deepEqual(result(sixth),{status:'dataError',partial:'00000001-0000-0002-0000-000300000004',message:'Input is not a list of 4 ints'});
  for(const text of ['['+huge+',"x"]','[1,2,3,4,'+huge+',null]','[1,2,3,4,5,'+huge+',true]',
    '[1,2,3,{}]','[1,2,3,[]]','[1,2,3,null]','true','123','{}']) {
    const ops=json(text),observed=result(ops);
    assert.equal(observed.status,'dataError');assert.equal(observed.partial,undefined);
    assert.match(observed.message??'',/^Failed to parse either\. First: .*; Second: /s);
  }
});

test('withAlternative第二成功覆盖首partial，双失败partial优先级及私有消息准确',()=>{
  const budget=createComponentDecodeBudget(),control=createComponentCodecControl(budget);
  const first=control.partialFailure('first',Object.freeze({n:1})),second=control.partialFailure('second',Object.freeze({n:2}));
  /** @param {unknown} error @returns {never} */
  const throwError=error=>{throw error;};
  let calls=0;
  assert.equal(control.withAlternative(()=>7,()=>{calls++;return 8;}),7);assert.equal(calls,0);
  assert.equal(control.withAlternative(()=>throwError(first),()=>9),9);
  assert.throws(()=>control.withAlternative(()=>throwError(first),()=>throwError(second)),error=>error===first);
  assert.throws(()=>control.withAlternative(()=>throwError(new ComponentCodecDataError('empty')),()=>throwError(second)),error=>error===second);
  let accesses=0;
  const emptyFirst=new ComponentCodecDataError('原始前项'),emptySecond=new ComponentCodecDataError('原始后项');
  for(const error of [emptyFirst,emptySecond])Object.defineProperty(error,'message',{get(){accesses++;return 'changed';}});
  assert.throws(()=>control.withAlternative(()=>throwError(emptyFirst),()=>throwError(emptySecond)),error=>{
    assert.ok(isComponentCodecDataError(error));
    assert.equal(/** @type {Error} */(error).message,'Failed to parse either. First: 原始前项; Second: 原始后项');return true;
  });
  assert.equal(accesses,0);
});

test('withAlternative硬错误覆盖partial且不回退，外预算partial在下一分支前拒绝',()=>{
  const budget=createComponentDecodeBudget(),control=createComponentCodecControl(budget);
  const partial=control.partialFailure('data',1),hard=new Error('hard');let calls=0;
  assert.throws(()=>control.withAlternative(()=>{throw hard;},()=>{calls++;return 2;}),error=>error===hard);assert.equal(calls,0);
  assert.throws(()=>control.withAlternative(()=>{throw partial;},()=>{throw hard;}),error=>error===hard);
  const foreign=createComponentCodecControl(createComponentDecodeBudget()).partialFailure('foreign',3);
  assert.throws(()=>control.withAlternative(()=>{throw foreign;},()=>{calls++;return 2;}),error=>
    error instanceof ComponentDecodeBudgetError&&error.code==='foreignComponentFailure');
  assert.equal(calls,0);
  for(const callback of [async()=>1,new Proxy(()=>1,{}),function*(){yield 1;}]) {
    assert.throws(()=>control.withAlternative(/** @type {any} */(callback),()=>{calls++;return 2;}),TypeError);
  }
  assert.equal(calls,0);
  assert.throws(()=>control.nested(()=>control.withAlternative(()=>{throw partial;},()=>{throw hard;})),error=>error===hard);
  assert.equal(budget.usage().depth,0);
});

test('领域UUIDOps与原输入签发检查先于getter、复制与Proxy访问',()=>{
  const ops=json('[1,2,3,4]'),foreign=json('[1,2,3,4]');let accesses=0;
  const fake=Object.defineProperty({},'budget',{get(){accesses++;return ops.budget;}});
  const revoked=Proxy.revocable(ops,{});revoked.revoke();
  for(const value of [fake,{...ops},new Proxy(ops,{get(){accesses++;throw Error('getter');}}),revoked.proxy,null]) {
    assert.throws(()=>decodeComponentDomainUuid(value,ops.root),TypeError);
  }
  assert.throws(()=>decodeComponentDomainUuid(ops,foreign.root),error=>!isComponentCodecDataError(error));
  const raw={type:'intArray',value:[1,2,3,4]},other=nbt(raw);raw.value[0]=99;
  assert.equal(decodeComponentDomainUuid(other,other.root),'00000001-0000-0002-0000-000300000004');
  for(const value of [raw,new Proxy(other.root,{get(){accesses++;throw Error('getter');}})]) {
    assert.throws(()=>decodeComponentDomainUuid(other,value),error=>!isComponentCodecDataError(error));
  }
  assert.equal(accesses,0);
});

test('领域UUID生成文本、数值partial与合并错误在节点文本工作量精确边界停止',()=>{
  for(const text of ['"1-2-3-4-5"','"ＦＦ-１-２-３-４"','[1,2,3,4]','[1,2,3,4,5]','[1,2,3]','"bad"']) {
    const baseline=json(text),observed=result(baseline),usage=baseline.budget.usage();
    for(const [key,limit] of /** @type {['maxNodes'|'maxTextBytes'|'maxSteps',number][]} */([
      ['maxNodes',usage.nodes],['maxTextBytes',usage.textBytes],['maxSteps',usage.steps],
    ])) {
      const exact=json(text,{[key]:limit});assert.deepEqual(result(exact),observed);
      assert.throws(()=>{const less=json(text,{[key]:limit-1});result(less);},ComponentDecodeBudgetError);
    }
  }
  const baseline=json('[1,2,3,4,5]');result(baseline);
  const once=baseline.budget.usage();result(baseline);
  assert.ok(baseline.budget.usage().nodes>once.nodes);assert.ok(baseline.budget.usage().textBytes>once.textBytes);
  const guarded=json('[1,2,3,4]'),before=guarded.budget.usage();
  const limited=json('[1,2,3,4]',{maxNodes:before.nodes});
  let later=0;
  assert.throws(()=>limited.control.record([
    ()=>limited.control.nested(()=>decodeComponentDomainUuid(limited,limited.root)),
    ()=>{later++;return 1;},
  ],(...values)=>values),ComponentDecodeBudgetError);
  assert.equal(later,0);assert.equal(limited.budget.usage().depth,0);
});
