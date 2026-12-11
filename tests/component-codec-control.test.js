import test from 'node:test';
import assert from 'node:assert/strict';
import { ComponentCodecDataError,createComponentCodecControl,isComponentCodecDataError } from '../src/adapters/minecraft/componentCodecControl.js';
import { ComponentNbtOpsError,createComponentNbtOps } from '../src/adapters/minecraft/componentNbtOps.js';
import { ComponentDecodeBudgetError,createComponentDecodeBudget } from '../src/adapters/minecraft/componentDecodeBudget.js';

/** @param {()=>unknown} decode */
function dataFailure(decode) {assert.throws(decode,isComponentCodecDataError);}
/** @param {unknown} error */
function failWith(error) {return ()=>{throw error;};}

test('严格/宽松可选与orElse分别处理缺失、数据失败和真实值，不把partial接受为成功',()=>{
  const budget=createComponentDecodeBudget(),control=createComponentCodecControl(budget);
  let calls=0;const decode=/** @param {any} value */value=>{calls++;return value;};
  assert.equal(control.optional(undefined,decode),undefined);
  assert.equal(control.optional(undefined,decode,false),false);
  assert.equal(control.lenientOptional(undefined,decode,7),7);
  assert.equal(calls,0);assert.equal(budget.usage().steps,3);
  dataFailure(()=>control.required(undefined,decode));
  assert.equal(control.required(0,decode),0);assert.equal(control.optional(false,decode),false);
  const error=Object.assign(new ComponentCodecDataError('字段值不合法。'),{partial:123});
  dataFailure(()=>control.optional(1,failWith(error)));
  assert.equal(control.lenientOptional(1,failWith(error),7),7);
  assert.equal(control.orElse(failWith(error),9),9);
  assert.equal(control.orElse(()=>0,9),0);
  assert.equal(control.alternative(failWith(error),()=>11),11);
  assert.equal(control.orElse(/** @type {()=>any} */(()=>error),9),9);
});

test('所有回退传播预算、上下文、来源及未声明异常，不读取外来错误字段',()=>{
  const control=createComponentCodecControl(createComponentDecodeBudget());
  let fallback=0,reads=0;
  const hardErrors=[
    new ComponentDecodeBudgetError('componentStepLimit','工作量不足。'),
    new ComponentNbtOpsError('foreignNbtTag','数据不属于本实例。'),
    Object.assign(new Error('配置代次失效。'),{code:'staleRegistry'}),
    new TypeError('内部接口错误。'),
    Object.create(ComponentCodecDataError.prototype),
    Object.defineProperty({},'code',{get(){reads++;throw new Error('不得读取');}}),
  ];
  const proxy=new Proxy(new ComponentCodecDataError('不得回退。'),{get(){reads++;throw new Error('不得读取');}});
  const revoked=Proxy.revocable({},{});revoked.revoke();hardErrors.push(proxy,revoked.proxy);
  for(const error of hardErrors) {
    const first=failWith(error);
    assert.throws(()=>control.lenientOptional(1,first,0),caught=>caught===error);
    assert.throws(()=>control.orElse(first,0),caught=>caught===error);
    assert.throws(()=>control.alternative(first,()=>{fallback++;return 0;}),caught=>caught===error);
    assert.throws(()=>control.fuzzy([first,()=>{fallback++;return 0;}]),caught=>caught===error);
  }
  assert.equal(reads,0);assert.equal(fallback,0);
});

test('NBT仅签发时的类型不匹配转成数据失败，错误属性改写和伪造不能改变分类',()=>{
  const control=createComponentCodecControl(createComponentDecodeBudget());
  const ops=createComponentNbtOps({type:'int',value:1});
  dataFailure(()=>control.nbt(()=>ops.readString(ops.root)));
  const foreign=new ComponentNbtOpsError('foreignNbtTag','原始来源错误。');
  foreign.code='nbtTypeMismatch';
  assert.throws(()=>control.nbt(failWith(foreign)),error=>error===foreign);
  const mismatch=new ComponentNbtOpsError('nbtTypeMismatch','原始类型说明。');
  let reads=0;
  Object.defineProperty(mismatch,'message',{get(){reads++;throw new Error('不得读取');}});
  Object.defineProperty(mismatch,'code',{get(){reads++;throw new Error('不得读取');}});
  assert.throws(()=>control.nbt(failWith(mismatch)),error=>isComponentCodecDataError(error)
    &&/** @type {Error} */(error).message==='原始类型说明。');
  const forged=Object.create(ComponentNbtOpsError.prototype);
  Object.defineProperty(forged,'code',{get(){reads++;throw new Error('不得读取');}});
  assert.throws(()=>control.nbt(failWith(forged)),error=>error===forged);
  assert.equal(reads,0);
});

test('typed只执行指定分支，fuzzy按完整成功选择，公共字段失败不重选内容',()=>{
  const control=createComponentCodecControl(createComponentDecodeBudget());
  /** @type {string[]} */const order=[];
  const text=()=>{order.push('text');throw new ComponentCodecDataError('text不是文本。');};
  const translate=()=>{order.push('translatable');return 'translate';};
  assert.equal(control.typedOrFuzzy(undefined,text,()=>control.fuzzy([text,translate])), 'translate');
  assert.deepEqual(order,['text','translatable']);order.length=0;
  dataFailure(()=>control.typedOrFuzzy('text',text,()=>{order.push('fuzzy');return 'wrong';}));
  assert.deepEqual(order,['text']);order.length=0;
  dataFailure(()=>control.attempt(()=>{
    const content=control.fuzzy([()=>{order.push('text');return 'literal';},translate]);
    control.optional(1,()=>{throw new ComponentCodecDataError('extra列表无效。');});
    return content;
  }));
  assert.deepEqual(order,['text']);
  let second=0;
  assert.equal(control.alternative(()=>false,()=>{second++;return true;}),false);assert.equal(second,0);
});

test('数据失败和缺失默认共享工作量，耗尽不会被lenient或alternative恢复',()=>{
  const budget=createComponentDecodeBudget({maxSteps:2}),control=createComponentCodecControl(budget);
  const error=new ComponentCodecDataError('分支值不合法。');
  assert.equal(control.orElse(failWith(error),1),1);
  assert.equal(control.optional(undefined,()=>2,2),2);
  assert.equal(budget.usage().steps,2);
  for(const decode of [
    ()=>control.lenientOptional(undefined,()=>0,0),
    ()=>control.alternative(failWith(error),()=>0),
    ()=>control.fuzzy([failWith(error),()=>0]),
  ])assert.throws(decode,error=>error instanceof ComponentDecodeBudgetError&&error.code==='componentStepLimit');
  assert.equal(budget.usage().steps,2);
});

test('递归成功与异常均释放当前层级，512层通过、513层拒绝且累计步骤不恢复',()=>{
  const budget=createComponentDecodeBudget(),control=createComponentCodecControl(budget);
  /** @param {number} depth @returns {number} */
  const recurse=depth=>control.nested(()=>depth===1?1:recurse(depth-1));
  assert.equal(recurse(512),1);assert.equal(budget.usage().depth,0);assert.equal(budget.usage().peakDepth,512);
  assert.throws(()=>recurse(513),error=>error instanceof ComponentDecodeBudgetError&&error.code==='componentDepthLimit');
  assert.equal(budget.usage().depth,0);assert.equal(budget.usage().steps,2048);
  dataFailure(()=>control.nested(failWith(new ComponentCodecDataError('递归字段无效。'))));
  assert.equal(budget.usage().depth,0);
});

test('工程处理器必须同步，代理/访问器分支不会执行，外来预算在调用前拒绝',()=>{
  const control=createComponentCodecControl(createComponentDecodeBudget());
  let calls=0;const trap=()=>{calls++;throw new Error('不得执行');};
  const proxy=new Proxy(()=>0,{apply:trap,get:trap});
  const revoked=Proxy.revocable([],{});revoked.revoke();
  for(const decode of [proxy,async()=>0,function*(){yield 1;},null]) {
    assert.throws(()=>control.attempt(/** @type {any} */(decode)),TypeError);
  }
  assert.throws(()=>control.attempt(()=>Promise.resolve(1)),TypeError);
  /** @type {unknown[]} */const getter=Object.defineProperty([],0,{get:trap});
  for(const decoders of [getter,revoked.proxy,[],Array(7).fill(()=>0)]) {
    assert.throws(()=>control.fuzzy(/** @type {any} */(decoders)),TypeError);
  }
  assert.throws(()=>createComponentCodecControl({step:trap}),error=>error instanceof ComponentDecodeBudgetError);
  assert.equal(calls,0);
});

test('默认值与普通结果共用准入，不把错误、Promise、Proxy或迭代器当完整成功',()=>{
  const control=createComponentCodecControl(createComponentDecodeBudget());
  const badData=new ComponentCodecDataError('解码失败。');
  let traps=0;const proxy=new Proxy({},{get(){traps++;throw new Error('不得读取');}});
  const error=new Error('默认值故障。');
  for(const value of [error,Promise.resolve(1),proxy,(function*(){yield 1;})()]) {
    const accepts=[
      ()=>control.optional(undefined,()=>1,value),
      ()=>control.lenientOptional(1,failWith(badData),value),
      ()=>control.orElse(failWith(badData),value),
      ()=>control.attempt(()=>value),
    ];
    for(const decode of accepts)assert.throws(decode,caught=>value===error?caught===error:caught instanceof TypeError);
    assert.equal(control.optional(1,()=>1,value),1);
  }
  assert.equal(traps,0);
});

test('绑定async与generator在执行前拒绝，绑定同步函数仍可使用',()=>{
  const control=createComponentCodecControl(createComponentDecodeBudget());
  let calls=0;
  const asyncBound=(async()=>{calls++;return 1;}).bind(null);
  const generatorBound=(function*(){calls++;yield 1;}).bind(null);
  const asyncGeneratorBound=(async function*(){calls++;yield 1;}).bind(null);
  for(const decode of /** @type {(()=>unknown)[]} */([asyncBound,generatorBound,asyncGeneratorBound])) {
    assert.throws(()=>control.attempt(decode),TypeError);
  }
  assert.equal(calls,0);
  assert.equal(control.attempt((()=>3).bind(null)),3);
  const changed=Object.setPrototypeOf(generatorBound,Object.getPrototypeOf(()=>{}));
  assert.throws(()=>control.attempt(changed),TypeError);
});

test('fuzzy处理器预检先消费工作量，结构失败和后续尝试不恢复预算',()=>{
  const budget=createComponentDecodeBudget({maxSteps:2}),control=createComponentCodecControl(budget);
  const extra=Object.assign([()=>1],{extra:true});
  assert.throws(()=>control.fuzzy(extra),TypeError);
  assert.equal(budget.usage().steps,2);
  assert.throws(()=>control.fuzzy([()=>1]),error=>error instanceof ComponentDecodeBudgetError);
  assert.equal(budget.usage().steps,2);
  const scanBudget=createComponentDecodeBudget({maxSteps:2}),scanControl=createComponentCodecControl(scanBudget);
  let reads=0;
  /** @type {(()=>number)[]} */const getter=Object.defineProperty([],0,{get(){reads++;return ()=>1;}});
  assert.throws(()=>scanControl.fuzzy(getter),error=>error instanceof ComponentDecodeBudgetError);
  assert.equal(reads,0);assert.equal(scanBudget.usage().steps,2);
});
