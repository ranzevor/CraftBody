import test from 'node:test';
import assert from 'node:assert/strict';
import { ComponentCodecDataError,ComponentCodecNullError,ComponentCodecCallbackError,createComponentCodecControl,isComponentCodecDataError } from '../src/adapters/minecraft/componentCodecControl.js';
import { ComponentNbtOpsError } from '../src/adapters/minecraft/componentNbtOps.js';
import { ComponentDecodeBudgetError,createComponentDecodeBudget } from '../src/adapters/minecraft/componentDecodeBudget.js';

/** @param {unknown} error */
function failWith(error) {return ()=>{throw error;};}
/** @param {()=>unknown} decode @returns {Error} */
function dataError(decode) {
  try {decode();} catch(error) {assert.ok(isComponentCodecDataError(error));return /** @type {Error} */(error);}
  throw new Error('预期解码保持数据失败。');
}
/** @param {ReturnType<typeof createComponentCodecControl>} control @param {unknown} error */
function partialValues(control,error) {
  /** @type {unknown[]} */const values=[];
  dataError(()=>control.map(failWith(error),value=>{values.push(value);return value;}));
  return values;
}

test('map完整值与真实partial分别映射，无partial及手加属性不执行mapper',()=>{
  const control=createComponentCodecControl(createComponentDecodeBudget());
  for(const value of [false,0,'',2]) {
    assert.equal(control.map(()=>value,entry=>entry),value);
    const failure=control.partialFailure('bad',value);
    assert.deepEqual(partialValues(control,failure),[value]);
  }
  const partial=control.partialFailure('bad',2);
  const mapped=dataError(()=>control.map(failWith(partial),value=>Number(value)*3));
  assert.equal(mapped.message,'bad');assert.deepEqual(partialValues(control,mapped),[6]);
  const ordinary=Object.assign(new ComponentCodecDataError('bad'),{partial:2});
  let calls=0;
  assert.throws(()=>control.map(failWith(ordinary),()=>{calls++;return 6;}),error=>error===ordinary);
  assert.equal(calls,0);
  assert.equal(control.map(()=>1,()=>null),null);
  const cleared=dataError(()=>control.map(failWith(partial),()=>null));
  assert.deepEqual(partialValues(control,cleared),[]);
  const clearedMissing=dataError(()=>control.map(failWith(partial),()=>undefined));
  assert.deepEqual(partialValues(control,clearedMissing),[]);
});

test('私有原始message和partial不受公开字段、原型与访问器改写影响',()=>{
  const control=createComponentCodecControl(createComponentDecodeBudget());
  const partial=control.partialFailure('first',2);let reads=0;
  for(const key of ['message','code','partial'])Object.defineProperty(partial,key,{get(){reads++;throw new Error('不得读取');}});
  Object.setPrototypeOf(partial,null);
  const mapped=dataError(()=>control.map(failWith(partial),value=>Number(value)*3));
  assert.equal(mapped.message,'first');assert.deepEqual(partialValues(control,mapped),[6]);
  const combined=dataError(()=>control.flatMap(failWith(partial),()=>{throw new ComponentCodecDataError('second');}));
  assert.equal(combined.message,'first; second');
  assert.equal(reads,0);
});

test('flatMap保留前项错误并按first/second合并，仅私有后项partial继续参与映射',()=>{
  const control=createComponentCodecControl(createComponentDecodeBudget());
  const first=control.partialFailure('first',2);
  const success=dataError(()=>control.flatMap(failWith(first),value=>Number(value)*3));
  assert.equal(success.message,'first');assert.deepEqual(partialValues(control,success),[6]);
  const second=control.partialFailure('second',6);
  const both=dataError(()=>control.flatMap(failWith(first),failWith(second)));
  assert.equal(both.message,'first; second');assert.deepEqual(partialValues(control,both),[6]);
  const empty=dataError(()=>control.flatMap(failWith(first),failWith(new ComponentCodecDataError('second'))));
  assert.equal(empty.message,'first; second');assert.deepEqual(partialValues(control,empty),[]);
  let calls=0;const noPartial=new ComponentCodecDataError('first');
  assert.throws(()=>control.flatMap(failWith(noPartial),()=>{calls++;return 6;}),error=>error===noPartial);
  assert.equal(calls,0);assert.equal(control.flatMap(()=>2,value=>value*3),6);
  for(const value of [null,undefined])assert.throws(()=>control.flatMap(failWith(first),()=>value),ComponentCodecNullError);
});

test('map/flatMap的实际mapper硬异常原样传播，无partial不访问抛错mapper',()=>{
  const control=createComponentCodecControl(createComponentDecodeBudget());
  const hard=new TypeError('mapper');const partial=control.partialFailure('bad',2);
  for(const method of [control.map,control.flatMap]) {
    assert.throws(()=>method(failWith(partial),failWith(hard)),error=>error===hard);
    const ordinary=new ComponentCodecDataError('bad');
    assert.throws(()=>method(failWith(ordinary),failWith(hard)),error=>error===ordinary);
  }
});

test('record按字段顺序继续数据失败，错误反序合并，无值时不执行构造',()=>{
  const control=createComponentCodecControl(createComponentDecodeBudget());
  /** @type {string[]} */const trace=[];
  const fields=[0,1,2].map(index=>()=>{trace.push('field-'+index);throw new ComponentCodecDataError('bad-'+index);});
  const error=dataError(()=>control.record(fields,()=>{trace.push('construct');return 1;}));
  assert.deepEqual(trace,['field-0','field-1','field-2']);
  assert.equal(error.message,'bad-2; bad-1; bad-0');assert.deepEqual(partialValues(control,error),[]);
  assert.equal(control.record([()=>10,()=>20,()=>30],(a,b,c)=>a+b+c),60);
  const optional=control.record([()=>control.optional(undefined,()=>1),()=>false,()=>0,()=>'',()=>Object.freeze([])],
    (...values)=>{assert.equal(values[0],undefined);assert.equal(values[1],false);assert.equal(values[2],0);assert.equal(values[3],'');return values.length;});
  assert.equal(optional,5);
});

test('record全部success/partial有值才构造，构造后仍失败且partial可再映射',()=>{
  const control=createComponentCodecControl(createComponentDecodeBudget());
  /** @type {string[]} */const trace=[];
  const fields=[0,1,2].map(index=>()=>{trace.push('field-'+index);throw control.partialFailure('bad-'+index,(index+1)*10);});
  const error=dataError(()=>control.record(fields,(a,b,c)=>{trace.push('construct');return a+b+c;}));
  assert.deepEqual(trace,['field-0','field-1','field-2','construct']);
  assert.equal(error.message,'bad-2; bad-1; bad-0');assert.deepEqual(partialValues(control,error),[60]);
  const clear=dataError(()=>control.record([failWith(control.partialFailure('bad',2))],()=>null));
  assert.deepEqual(partialValues(control,clear),[]);
  const hard=new Error('constructor');
  assert.throws(()=>control.record([failWith(control.partialFailure('bad',2))],failWith(hard)),error=>error===hard);
});

test('record后继字段硬异常优先于前序数据失败，立即停止且递归层级释放',()=>{
  const budget=createComponentDecodeBudget(),control=createComponentCodecControl(budget);
  const hard=new RangeError('hard');let later=0,construct=0;
  for(const first of [new ComponentCodecDataError('bad'),control.partialFailure('bad',1)]) {
    assert.throws(()=>control.nested(()=>control.alternative(()=>control.record([
      failWith(first),failWith(hard),()=>{later++;return 3;}
    ],()=>{construct++;return 1;}),()=>{later++;return 4;})),error=>error===hard);
  }
  assert.equal(later,0);assert.equal(construct,0);assert.equal(budget.usage().depth,0);
  assert.throws(()=>control.record([()=>null],()=>1),error=>error instanceof ComponentCodecNullError
    &&error.javaClass==='java.lang.NullPointerException');
});

test('真实partial及组合错误绑定同一预算，所有读取和回退均拒绝跨预算原实例',()=>{
  const firstBudget=createComponentDecodeBudget(),issuer=createComponentCodecControl(firstBudget);
  const same=createComponentCodecControl(firstBudget),budget=createComponentDecodeBudget(),other=createComponentCodecControl(budget);
  const error=issuer.partialFailure('bad',2);
  assert.deepEqual(partialValues(same,error),[2]);
  const withoutPartial=dataError(()=>issuer.map(failWith(error),()=>null));
  let calls=0;const later=/** @returns {unknown} */()=>{calls++;return 7;};
  for(const foreign of [error,withoutPartial])for(const decode of [
    ()=>other.attempt(failWith(foreign)),()=>other.attempt(()=>foreign),()=>other.nbt(failWith(foreign)),
    ()=>other.required(1,failWith(foreign)),()=>other.optional(1,failWith(foreign)),
    ()=>other.optional(undefined,later,foreign),()=>other.lenientOptional(1,failWith(foreign),0),
    ()=>other.lenientOptional(undefined,later,foreign),()=>other.orElse(failWith(foreign),0),
    ()=>other.orElse(failWith(new ComponentCodecDataError('bad')),foreign),
    ()=>other.map(failWith(foreign),later),()=>other.flatMap(failWith(foreign),later),
    ()=>other.record([failWith(foreign),later],later),()=>other.alternative(failWith(foreign),later),
    ()=>other.fuzzy([failWith(foreign),later]),()=>other.typedOrFuzzy(undefined,later,failWith(foreign)),
    ()=>other.nested(failWith(foreign)),()=>other.partialFailure('bad',foreign),
  ])assert.throws(decode,caught=>caught instanceof ComponentDecodeBudgetError&&caught.code==='foreignComponentFailure');
  assert.equal(calls,0);assert.equal(budget.usage().depth,0);
});

test('partial不能成为默认与alternative的完整成功，伪造和代理错误维持硬传播',()=>{
  const control=createComponentCodecControl(createComponentDecodeBudget());const error=control.partialFailure('bad',2);
  assert.equal(control.orElse(failWith(error),9),9);
  assert.equal(control.lenientOptional(1,failWith(error),9),9);
  assert.equal(control.alternative(failWith(error),()=>9),9);
  assert.equal(control.fuzzy([failWith(error),()=>9]),9);
  let reads=0;
  const proxy=new Proxy(error,{get(){reads++;throw new Error('不得读取');}});
  const revoked=Proxy.revocable(error,{});revoked.revoke();
  for(const forged of [proxy,revoked.proxy,Object.create(ComponentCodecDataError.prototype)]) {
    assert.throws(()=>control.map(failWith(forged),()=>1),caught=>caught===forged);
    assert.throws(()=>control.flatMap(failWith(forged),()=>1),caught=>caught===forged);
    assert.throws(()=>control.record([failWith(forged)],()=>1),caught=>caught===forged);
  }
  assert.equal(reads,0);
});

test('record仅允许1至16连续字段，全预检拒绝尾部非法配置且不执行前缀',()=>{
  const control=createComponentCodecControl(createComponentDecodeBudget());
  assert.equal(control.record([()=>1],value=>value),1);
  assert.equal(control.record(Array.from({length:16},(_,index)=>()=>index),(...values)=>values.length),16);
  let calls=0;const entry=()=>{calls++;return 1;};
  const accessor=Object.defineProperty([entry],1,{get(){calls++;return entry;}});
  const proxy=new Proxy([entry],{get(){calls++;throw new Error('不得读取');}});
  const revoked=Proxy.revocable([entry],{});revoked.revoke();
  const bad=[
    [],Array(17).fill(entry),Array(2),Object.assign([entry],{extra:1}),accessor,proxy,revoked.proxy,
    [entry,async()=>1],[entry,function*(){yield 1;}],[entry,()=>Promise.resolve(1)],
  ];
  for(const fields of bad.slice(0,-1))assert.throws(()=>control.record(/** @type {any} */(fields),()=>1),TypeError);
  assert.equal(calls,0);
  assert.throws(()=>control.record(/** @type {any} */(bad.at(-1)),()=>1),TypeError);
  assert.equal(calls,1);
  for(const builder of [async()=>1,function*(){yield 1;},new Proxy(()=>1,{apply(){calls++;return 1;}})]) {
    assert.throws(()=>control.record([entry],/** @type {any} */(builder)),TypeError);
  }
  assert.equal(calls,1);
});

test('map/flatMap预检映射处理器，不执行Proxy/async/generator或隐藏错误输入',()=>{
  const control=createComponentCodecControl(createComponentDecodeBudget());let calls=0;
  const decode=()=>{calls++;return 2;};
  for(const method of [control.map,control.flatMap]) {
    for(const mapper of [new Proxy(()=>1,{apply(){calls++;return 1;}}),async()=>1,function*(){yield 1;}]) {
      assert.throws(()=>method(decode,/** @type {any} */(mapper)),TypeError);
    }
  }
  assert.equal(calls,0);
  const partial=control.partialFailure('bad',2);
  for(const value of [Promise.resolve(1),(function*(){yield 1;})(),new Error('bad'),new Proxy({},{}),null,undefined]) {
    assert.throws(()=>control.partialFailure('bad',value),error=>value instanceof Error?error===value:
      value===null||value===undefined?error instanceof ComponentCodecNullError:error instanceof TypeError);
  }
  for(const method of [control.map,control.flatMap])assert.throws(()=>method(failWith(partial),()=>Promise.resolve(1)),TypeError);
});

test('组合步骤与数据预占共用预算，耗尽不调用后继字段或mapper且不恢复前缀',()=>{
  const budget=createComponentDecodeBudget({maxSteps:1}),control=createComponentCodecControl(budget);
  const partial=control.partialFailure('bad',2);let calls=0;
  assert.throws(()=>control.orElse(()=>control.map(failWith(partial),()=>{calls++;return 6;}),9),
    error=>error instanceof ComponentDecodeBudgetError&&error.code==='componentStepLimit');
  assert.equal(calls,0);assert.equal(budget.usage().steps,1);assert.equal(budget.usage().nodes,1);
  const scanBudget=createComponentDecodeBudget({maxSteps:3}),scan=createComponentCodecControl(scanBudget);
  assert.throws(()=>scan.record([()=>{calls++;return 1;},()=>{calls++;return 2;}],()=>1),
    error=>error instanceof ComponentDecodeBudgetError&&error.code==='componentStepLimit');
  assert.equal(calls,0);assert.equal(scanBudget.usage().steps,3);assert.equal(scanBudget.usage().nodes,0);
  const nodeBudget=createComponentDecodeBudget({maxNodes:7}),node=createComponentCodecControl(nodeBudget);
  assert.throws(()=>node.record([()=>{calls++;return 1;},()=>2,()=>3],()=>1),
    error=>error instanceof ComponentDecodeBudgetError&&error.code==='componentNodeLimit');
  assert.equal(calls,0);assert.equal(nodeBudget.usage().nodes,0);assert.equal(nodeBudget.usage().steps,5);
  const laterBudget=createComponentDecodeBudget({maxSteps:7}),later=createComponentCodecControl(laterBudget);
  assert.throws(()=>later.nested(()=>later.record([()=>{calls++;throw new ComponentCodecDataError('bad');},
    ()=>{calls++;return 2;}],()=>{calls++;return 1;})),error=>error instanceof ComponentDecodeBudgetError
      &&error.code==='componentStepLimit');
  assert.equal(calls,1);assert.equal(laterBudget.usage().depth,0);assert.equal(laterBudget.usage().steps,7);
});

test('组合错误说明在生成前原子预占，读取私有原文且不复制外来字段',()=>{
  const budget=createComponentDecodeBudget({maxTextBytes:3}),control=createComponentCodecControl(budget);
  let calls=0;
  assert.throws(()=>control.flatMap(failWith(control.partialFailure('A',2)),()=>{calls++;throw new ComponentCodecDataError('B');}),
    error=>error instanceof ComponentDecodeBudgetError&&error.code==='componentTextLimit');
  assert.equal(calls,1);assert.equal(budget.usage().textBytes,1);assert.equal(budget.usage().nodes,1);
  const exactBudget=createComponentDecodeBudget({maxNodes:2,maxTextBytes:5}),exact=createComponentCodecControl(exactBudget);
  const first=exact.partialFailure('A',2);
  const error=dataError(()=>exact.flatMap(failWith(first),failWith(new ComponentCodecDataError('B'))));
  assert.equal(error.message,'A; B');assert.equal(exactBudget.usage().nodes,2);assert.equal(exactBudget.usage().textBytes,5);
  const zeroBudget=createComponentDecodeBudget({maxNodes:0}),zero=createComponentCodecControl(zeroBudget);
  assert.throws(()=>zero.partialFailure('bad',2),error=>error instanceof ComponentDecodeBudgetError&&error.code==='componentNodeLimit');
  assert.equal(zeroBudget.usage().nodes,0);assert.equal(zeroBudget.usage().textBytes,0);
});

test('纯mapper/constructor的签发数据错误转成工程硬错误，不触发上层回退',()=>{
  const control=createComponentCodecControl(createComponentDecodeBudget());
  const first=control.partialFailure('first',2),second=control.partialFailure('second',6);
  let calls=0;
  /** @type {(()=>unknown)[]} */const decodes=[
    ()=>control.map(()=>2,failWith(second)),()=>control.map(failWith(first),failWith(second)),
    ()=>control.map(()=>2,()=>second),()=>control.record([()=>2],failWith(second)),
    ()=>control.record([failWith(first)],failWith(second)),
  ];
  for(const decode of decodes) {
    for(const outer of [
      ()=>control.orElse(decode,0),()=>control.lenientOptional(1,decode,0),
      ()=>control.alternative(decode,()=>{calls++;return 0;}),
      ()=>control.fuzzy([decode,()=>{calls++;return 0;}]),
    ])assert.throws(outer,error=>error instanceof ComponentCodecCallbackError&&error.cause===second
      &&!isComponentCodecDataError(error));
  }
  assert.equal(calls,0);
  const result=dataError(()=>control.flatMap(failWith(first),failWith(second)));
  assert.equal(result.message,'first; second');
});

test('纯回调的签发NBT类型不匹配不被外层nbt转换或默认吞掉',()=>{
  const control=createComponentCodecControl(createComponentDecodeBudget());
  const mismatch=new ComponentNbtOpsError('nbtTypeMismatch','原类型不匹配。');
  let calls=0,reads=0;
  for(const key of ['message','code'])Object.defineProperty(mismatch,key,{get(){reads++;throw new Error('不得读取');}});
  /** @type {(()=>unknown)[]} */const decodes=[
    ()=>control.map(()=>1,failWith(mismatch)),()=>control.map(()=>1,()=>mismatch),
    ()=>control.record([()=>1],failWith(mismatch)),()=>control.record([()=>1],()=>mismatch),
  ];
  for(const decode of decodes) {
    const bridged=()=>control.nbt(decode);
    for(const outer of [
      ()=>control.orElse(bridged,0),()=>control.lenientOptional(1,bridged,0),
      ()=>control.alternative(bridged,()=>{calls++;return 0;}),
      ()=>control.fuzzy([bridged,()=>{calls++;return 0;}]),
    ])assert.throws(outer,error=>error instanceof ComponentCodecCallbackError&&error.cause===mismatch);
  }
  assert.equal(calls,0);assert.equal(reads,0);
  assert.equal(control.orElse(()=>control.nbt(failWith(mismatch)),7),7);
});
