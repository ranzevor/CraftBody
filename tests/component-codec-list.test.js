import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ComponentCodecDataError,ComponentCodecCallbackError,ComponentCodecNullError,
  createComponentCodecControl,isComponentCodecDataError } from '../src/adapters/minecraft/componentCodecControl.js';
import { createComponentDecodeBudget,ComponentDecodeBudgetError } from '../src/adapters/minecraft/componentDecodeBudget.js';

/** @typedef {{index:number,mode:string,value:number}} Element */
/** @typedef {{name:string,min:number,max:number,nonEmpty:boolean,source:string,map:string,input:Element[]|Record<string,unknown>|null[]}} Input */
/** @typedef {{name:string,status:string,value?:any,partial?:any,error?:string,hasPartial?:boolean,exception?:string,trace:string[]}} Official */
/** @param {string} name */
function fixed(name) {
  const bytes=readFileSync(new URL('../research/protocol/reference/list-codec-java-1.21.1-'+name,import.meta.url));return bytes.toString('utf8');
}
/** @type {Input[]} */
const inputs=JSON.parse(fixed('inputs.json'));
/** @type {Official[]} */
const official=fixed('results.jsonl').trimEnd().split('\n').map(line=>JSON.parse(line));

class ReferenceHardError extends Error {
  /** @param {string} message @param {string} javaClass */
  constructor(message,javaClass) {super(message);this.javaClass=javaClass;}
}
/** @param {any} pair */
function projected(pair) {return {decoded:pair.values,remainder:pair.remainder};}
/** 受控 source/element/mapper 与官方探针使用相同输入和回调；Ops 物化另有实体端口回归。 @param {Input} row @returns {Omit<Official,'name'>} */
function evaluate(row) {
  const budget=createComponentDecodeBudget(),control=createComponentCodecControl(budget);
  /** @type {string[]} */const trace=[];
  function source() {
    trace.push('getList');
    if(row.source==='hard')throw new ReferenceHardError('source-getList','java.lang.IllegalStateException');
    if(row.source==='error')throw new ComponentCodecDataError('source-error');
    if(!Array.isArray(row.input))throw new ComponentCodecDataError('Not a json array: '+JSON.stringify(row.input));
    const items=/** @type {(Element|null)[]} */(row.input);
    /** @param {(value:Element|null)=>void} accept */
    function produce(accept) {
      for(let index=0;index<items.length;index++) {
        trace.push('offer-'+index);
        if(row.source==='iterationHard'&&index===1)throw new ReferenceHardError('source-iteration-1','java.lang.IllegalStateException');
        accept(items[index]);
      }
    }
    if(row.source==='partial')throw control.partialFailure('source-error',produce);
    return produce;
  }
  /** @param {Element|null} input */
  function element(input) {
    if(input===null) {trace.push('element-null');throw new ComponentCodecDataError('null-element');}
    const {index,mode}=input;trace.push('element-'+index);
    if(mode==='hard')throw new ReferenceHardError('element-'+index,'java.lang.IllegalStateException');
    if(mode==='error')throw new ComponentCodecDataError('bad-'+index);
    if(mode==='successNullPair')return /** @type {any} */(null);
    budget.step(2);budget.reserve(2,5);
    const value=Object.freeze({value:mode.endsWith('Null')?null:input.value});
    if(mode.startsWith('partial'))throw control.partialFailure('bad-'+index,value);
    return value;
  }
  /** @param {readonly (Element|null)[]} failed */
  function remainder(failed) {
    trace.push('createList');
    if(row.source==='createListHard')throw new ReferenceHardError('source-createList','java.lang.IllegalStateException');
    budget.step(failed.length+1);budget.reserve(failed.length+1,0);
    return Object.freeze([...failed]);
  }
  /** @type {()=>any} */let decode=()=>control.list(source,element,remainder,{min:row.min,max:row.max});
  if(row.nonEmpty) {
    const previous=decode;
    decode=()=>control.flatMap(previous,pair=>{
      if(pair.values.length===0)throw new ComponentCodecDataError('List must have contents');
      return pair;
    });
  }
  if(row.map!=='none') {
    const previous=decode;
    decode=()=>control.map(previous,pair=>{
      trace.push('map');
      if(row.map==='hard')throw new ReferenceHardError('list-constructor','java.lang.IllegalArgumentException');
      budget.step(pair.values.length+2);budget.reserve(3,9);
      const values=Object.freeze({values:pair.values,sum:pair.values.reduce((/** @type {number} */sum,/** @type {number} */value)=>(sum+value)|0,0)});
      return Object.freeze({values,remainder:pair.remainder});
    });
  }
  /** @type {any} */let partial;let hasPartial=false;
  try {
    const value=control.map(decode,pair=>{hasPartial=true;partial=pair;return pair;});
    return {status:'success',value:projected(value),trace};
  } catch(error) {
    if(isComponentCodecDataError(error))return {status:'dataError',error:/** @type {Error} */(error).message,
      hasPartial,...(hasPartial?{partial:projected(partial)}:{}),trace};
    assert.ok(error instanceof ReferenceHardError||error instanceof ComponentCodecNullError);
    return {status:'hardException',exception:error.javaClass,trace};
  }
}

test('56项官方ListCodec参考逐项对照真实partial、producer线序与空Pair时点',()=>{
  assert.equal(inputs.length,56);assert.equal(official.length,56);
  /** @type {Record<string,number>} */const statuses={};
  for(let index=0;index<inputs.length;index++) {
    const row=inputs[index],expected=official[index],actual=evaluate(row);
    assert.equal(row.name,expected.name);
    assert.equal(actual.status,expected.status,row.name);assert.deepEqual(actual.trace,expected.trace,row.name);
    if(expected.status==='success')assert.deepEqual(actual.value,expected.value,row.name);
    else if(expected.status==='dataError') {
      assert.equal(actual.error,expected.error,row.name);assert.equal(actual.hasPartial,expected.hasPartial,row.name);
      assert.deepEqual(actual.partial,expected.partial,row.name);
    } else assert.equal(actual.exception,expected.exception,row.name);
    statuses[actual.status]=(statuses[actual.status]??0)+1;
  }
  assert.deepEqual(statuses,{success:6,dataError:37,hardException:13});
});

/** @param {readonly number[]} items */
function sourceOf(items) {return ()=>/** @param {(item:number)=>void} accept */accept=>{for(const item of items)accept(item);};}
/** @param {number} value */
function pairOf(value) {return Object.freeze({value});}

test('producer及回调只接受同步普通函数，代理和绑定异步不执行',()=>{
  const control=createComponentCodecControl(createComponentDecodeBudget());let calls=0;
  const asynchronous=async()=>{calls++;},generator=function*(){calls++;};
  const proxy=new Proxy(()=>{}, {apply(){calls++;}});
  for(const produce of [asynchronous,generator,proxy,asynchronous.bind(null),generator.bind(null)]) {
    assert.throws(()=>control.list(()=>/** @type {any} */(produce),pairOf,failed=>failed),TypeError);
  }
  for(const result of [Promise.resolve(),{},null,123]) {
    assert.throws(()=>control.list(()=>()=>/** @type {any} */(result),pairOf,failed=>failed),TypeError);
  }
  assert.equal(calls,0);
});

test('producer退出即撤销accept，重入和producer吞硬异常不能形成成功',()=>{
  const control=createComponentCodecControl(createComponentDecodeBudget());
  /** @type {((value:number)=>void)|undefined} */let retained;
  const value=control.list(()=>accept=>{retained=accept;accept(1);},pairOf,failed=>failed);
  assert.deepEqual(value.values,[1]);assert.ok(Object.isFrozen(value));assert.ok(Object.isFrozen(value.values));
  assert.ok(retained);assert.throws(()=>retained?.(2),TypeError);assert.deepEqual(value.values,[1]);
  const hard=new Error('element-hard');let decoded=0;
  assert.throws(()=>control.list(()=>accept=>{
    try {accept(1);}catch{}try {accept(2);}catch{}
  },()=>{decoded++;throw hard;},failed=>failed),error=>error===hard);
  assert.equal(decoded,1);
  /** @type {((value:number)=>void)|undefined} */let current;
  assert.throws(()=>control.list(()=>accept=>{current=accept;accept(1);},item=>{
    current?.(2);return pairOf(item);
  },failed=>failed),TypeError);
});

test('source解码的数据失败可回退，producer与余项物化的数据失败均是硬回调异常',()=>{
  const control=createComponentCodecControl(createComponentDecodeBudget()),data=new ComponentCodecDataError('source-data');
  const fallback=Object.freeze({values:[],remainder:[]});
  assert.equal(control.orElse(()=>control.list(()=>{throw data;},pairOf,failed=>failed),fallback),fallback);
  for(const position of ['producer','remainder']) {
    assert.throws(()=>control.orElse(()=>control.list(()=>accept=>{
      if(position==='producer')throw data;accept(1);
    },pairOf,failed=>{if(position==='remainder')throw data;return failed;}),fallback),
    error=>error instanceof ComponentCodecCallbackError&&error.cause===data);
  }
});

test('Pair访问器及Error值硬拒绝，元素值null与nullPair保留不同调用顺序',()=>{
  const control=createComponentCodecControl(createComponentDecodeBudget());let reads=0,materialized=0;
  const getter=Object.defineProperty({},'value',{get(){reads++;return 1;}});
  assert.throws(()=>control.list(sourceOf([1]),()=>/** @type {any} */(getter),failed=>failed),TypeError);
  assert.equal(reads,0);
  const data=new ComponentCodecDataError('wrong-value');
  assert.throws(()=>control.list(sourceOf([1]),()=>({value:data}),failed=>failed),ComponentCodecCallbackError);
  for(const complete of [true,false]) {
    /** @type {number[]} */const decoded=[];
    assert.throws(()=>control.list(sourceOf([1,2]),item=>{
      decoded.push(item);
      if(item===1) {
        if(complete)return {value:/** @type {any} */(null)};
        throw control.partialFailure('partial-null',{value:null});
      }
      return pairOf(item);
    },failed=>{materialized++;return failed;}),ComponentCodecNullError);
    assert.deepEqual(decoded,[1,2]);
  }
  assert.equal(materialized,2);
  assert.throws(()=>control.list(sourceOf([1,2]),()=>/** @type {any} */(null),failed=>{
    materialized++;return failed;
  }),ComponentCodecNullError);assert.equal(materialized,2);
});

test('跨预算partial、配置访问器和累计资源故障保持硬传播',()=>{
  const shared=createComponentDecodeBudget(),control=createComponentCodecControl(shared);
  const foreign=createComponentCodecControl(createComponentDecodeBudget());let called=0;
  assert.throws(()=>control.orElse(()=>control.list(()=>{
    throw foreign.partialFailure('source',sourceOf([1])());
  },pairOf,failed=>{called++;return failed;}),/** @type {any} */(0)),
  error=>error instanceof ComponentDecodeBudgetError&&error.code==='foreignComponentFailure');
  assert.equal(called,0);
  let reads=0;const options=Object.defineProperty({},'max',{get(){reads++;return 1;}});
  assert.throws(()=>control.list(sourceOf([1]),pairOf,failed=>failed,options),TypeError);assert.equal(reads,0);
  for(const limits of [{maxNodes:0},{maxTextBytes:0},{maxSteps:0}]) {
    const budget=createComponentDecodeBudget(limits),limited=createComponentCodecControl(budget);
    assert.throws(()=>limited.orElse(()=>limited.list(sourceOf([1,2]),pairOf,failed=>failed),/** @type {any} */(0)),
      ComponentDecodeBudgetError);
  }
  const before=shared.usage();
  for(let index=0;index<2;index++)control.list(sourceOf([1]),pairOf,failed=>failed);
  assert.ok(shared.usage().nodes>before.nodes);assert.ok(shared.usage().textBytes>before.textBytes);assert.ok(shared.usage().steps>before.steps);
});
