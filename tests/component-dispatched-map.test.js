import test from 'node:test';
import assert from 'node:assert/strict';
import {createComponentCodecControl,ComponentCodecDataError,ComponentCodecMapPortError,isComponentCodecDataError,ComponentCodecCallbackError} from '../src/adapters/minecraft/componentCodecControl.js';
import {createComponentDecodeBudget,isComponentDecodeBudgetError} from '../src/adapters/minecraft/componentDecodeBudget.js';
/** @param {readonly (readonly [unknown,unknown])[]} entries */
function source(entries){return Object.freeze(entries.map(([key,value])=>Object.freeze({key,value})));}
function setup(){const budget=createComponentDecodeBudget(),control=createComponentCodecControl(budget);return {budget,control,p:control.program()};}
/** @param {()=>unknown} run */
function errorOf(run){try{run();assert.fail('expected error');}catch(error){assert.ok(isComponentCodecDataError(error));return /** @type {Error} */(error);}}

test('未知key双错、本项在前旧在后且跳value；source/key partial硬拒绝',()=>{
  const {control,p,budget}=setup();let calls=0,partial;
  const input=source([['old',1],['new',2]]);
  const error=errorOf(()=>p.run(p.map(()=>p.dispatchedMap(()=>input,key=>{throw new ComponentCodecDataError(key);},()=>{calls++;return 1;},()=> 'dup'),value=>{partial=value;return value;})));
  assert.equal(error.message,'new; new; old; old');assert.equal(calls,0);assert.deepEqual(partial,{entries:[],remainder:input});
  for(const port of ['key','source'])assert.throws(()=>p.run(p.dispatchedMap(()=>{if(port==='source')throw control.partialFailure('source',input);return input;},()=>{throw control.partialFailure('key','x');},()=>1,()=> 'dup')),e=>e instanceof ComponentCodecMapPortError);
  assert.equal(budget.usage().depth,0);
});

test('duplicate先真实value执行：success→partial丢本项错，partial→partial保旧；无值不duplicate',()=>{
  for(const first of ['success','partial'])for(const second of ['partial','empty']) {
    const {control,p,budget}=setup();let calls=0;
    /** @type {any} */
    let partial;
    const input=source([['x',first],['alias',second]]);
    const error=errorOf(()=>p.run(p.map(()=>p.dispatchedMap(()=>input,()=> 'x',(_key,value)=>{
      calls++;if(value==='partial')throw control.partialFailure(calls===1?'old':'new',calls);if(value==='empty')throw new ComponentCodecDataError('empty');return 1;
    },()=> 'dup'),value=>{partial=value;return value;})));
    assert.equal(error.message,(second==='partial'?'dup':'empty')+(first==='partial'?'; old':''));assert.equal(calls,2);
    assert.deepEqual(partial.entries,[{key:'x',value:1}]);assert.equal(partial.remainder.at(-1),input[1]);assert.equal(partial.remainder.length,first==='partial'?2:1);
    if(first==='partial')assert.equal(partial.remainder[0],input[0]);assert.equal(budget.usage().depth,0);
  }
  const {p,budget}=setup(),hard=new Error('hard');let calls=0;
  assert.throws(()=>p.run(p.dispatchedMap(()=>source([['x',1],['x',2]]),()=> 'x',()=>{if(++calls===2)throw hard;return 1;},()=> 'dup')),e=>e===hard);
  assert.equal(budget.usage().depth,0);
});

test('规范!键不同；null值、非字符串duplicate诊断与数据失败构造均硬拒绝',()=>{
  const {p,budget}=setup();const result=p.run(p.dispatchedMap(()=>source([['x',1],['!x',2]]),key=>key,(_key,value)=>value,()=> 'dup'));
  assert.deepEqual(result.entries,[{key:'x',value:1},{key:'!x',value:2}]);
  for(const invalid of [null,undefined])assert.throws(()=>p.run(p.dispatchedMap(()=>source([['x',1]]),()=> 'x',()=>invalid,()=> 'dup')));
  for(const message of [()=>/** @type {any} */(3),()=>{throw new ComponentCodecDataError('bad');}])assert.throws(()=>p.run(p.dispatchedMap(()=>source([['x',1],['x',2]]),()=> 'x',()=>1,message)),e=>e instanceof TypeError||e instanceof ComponentCodecCallbackError);
  assert.equal(budget.usage().depth,0);
});

test('冻结源仍拒Proxy/getter/洞/额外属性；不触getter；跨预算任务硬拒绝',()=>{
  const {p,budget}=setup();let touched=0;
  const getter=Object.freeze({get key(){touched++;return 'x';},value:1});
  /** @type {any[]} */
  const arrayGetter=[];Object.defineProperty(arrayGetter,'0',{get(){touched++;return {key:'x',value:1};},enumerable:true});Object.freeze(arrayGetter);
  const extra=Object.freeze(Object.assign([],{extra:true}));
  for(const input of [new Proxy(source([]),{}),Object.freeze([new Proxy(Object.freeze({key:'x',value:1}),{})]),Object.freeze([getter]),arrayGetter,Object.freeze(new Array(1)),extra,Object.freeze([{key:'x',value:1}])])
    assert.throws(()=>p.run(p.dispatchedMap(()=>input,key=>key,()=>1,()=> 'dup')),TypeError);
  const foreign=setup().p;
  assert.throws(()=>p.run(p.dispatchedMap(()=>source([['x',1]]),()=>foreign.attempt(()=> 'x'),()=>1,()=> 'dup')),isComponentDecodeBudgetError);
  assert.equal(touched,0);assert.equal(budget.usage().depth,0);
});

test('新Map/Pair/数组字段与索引预算精确预占，差1不回退不退款',()=>{
  for(const [size,indexBytes] of [[0,0],[1,1],[2,2],[10,10],[11,12]]) {
    const input=source(Array.from({length:size},(_,i)=>['k'+i,1]));
    // 调度任务/帧8，Map及3数组4，结果对象及2字段3；每项key/value帧4+Map/Pair4+数组引用1。
    const nodes=15+9*size,textBytes=16+8*size+indexBytes;
    for(const less of ['none','nodes','text']) {
      const budget=createComponentDecodeBudget({maxNodes:nodes-(less==='nodes'?1:0),maxTextBytes:textBytes-(less==='text'?1:0)}),control=createComponentCodecControl(budget),p=control.program();let fallback=false;
      const run=()=>control.withAlternative(()=>p.run(p.dispatchedMap(()=>input,key=>key,()=>1,()=> 'dup')),()=>{fallback=true;return null;});
      if(less==='none'){assert.equal(run().entries.length,size);assert.equal(budget.usage().nodes,nodes);assert.equal(budget.usage().textBytes,textBytes);}
      else {assert.throws(run,isComponentDecodeBudgetError);assert.equal(budget.usage().nodes,nodes-3);assert.equal(budget.usage().textBytes,textBytes-16);}
      assert.equal(fallback,false);assert.equal(budget.usage().depth,0);
    }
  }
});
