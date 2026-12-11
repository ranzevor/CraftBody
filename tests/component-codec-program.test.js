import test from 'node:test';
import assert from 'node:assert/strict';
import { createComponentDecodeBudget,ComponentDecodeBudgetError } from '../src/adapters/minecraft/componentDecodeBudget.js';
import { createComponentCodecControl,ComponentCodecDataError,ComponentCodecCallbackError,isComponentCodecDataError } from '../src/adapters/minecraft/componentCodecControl.js';

/** @param {ReturnType<typeof createComponentCodecControl>} control @param {()=>unknown} decode */
function partial(control,decode) {
  /** @type {unknown} */let value,error;let mapped=false;
  try{control.map(decode,result=>{mapped=true;value=result;return result;});}catch(caught){error=caught;}
  assert.ok(isComponentCodecDataError(error));return {mapped,value,message:/** @type {Error} */(error).message};
}
/** @param {unknown} error */const failWith=error=>()=>{throw error;};

test('解码程序以显式栈运行512层，513层硬拒绝后逆序释放原scope',()=>{
  const budget=createComponentDecodeBudget(),program=createComponentCodecControl(budget).program();
  /** @param {number} count @returns {Readonly<object>} */
  const recurse=count=>program.nested(()=>count===1?'value':recurse(count-1));
  assert.equal(program.run(recurse(512)),'value');assert.equal(budget.usage().peakDepth,512);assert.equal(budget.usage().depth,0);
  assert.throws(()=>program.run(recurse(513)),error=>error instanceof ComponentDecodeBudgetError&&error.code==='componentDepthLimit');
  assert.equal(budget.usage().depth,0);
});

test('程序record继续数据失败并构造真实partial，Either完整成功覆盖partial，fuzzy全失败丢弃它',()=>{
  const budget=createComponentDecodeBudget(),control=createComponentCodecControl(budget),program=control.program();
  /** @type {string[]} */const order=[];
  const data=control.partialFailure('first',7);
  const failed=program.record([()=>{order.push('first');throw data;},()=>{order.push('second');return 9;}],(a,b)=>[a,b]);
  assert.deepEqual(partial(control,()=>program.run(failed)),{mapped:true,value:[7,9],message:'first'});
  assert.deepEqual(order,['first','second']);
  assert.equal(program.run(program.withAlternative(failWith(data),()=>0)),0);
  const noMatch=partial(control,()=>program.run(program.fuzzy([failWith(data),failWith(new ComponentCodecDataError('last'))])));
  assert.deepEqual(noMatch,{mapped:false,value:undefined,message:'组件字段没有匹配的解码分支。'});
  const synchronous=partial(control,()=>control.fuzzy([failWith(data),failWith(new ComponentCodecDataError('last'))]));
  assert.deepEqual(synchronous,noMatch);
});

test('程序严格Optional保留原partial，缺省投影保持错误；record按字段反序合并',()=>{
  const control=createComponentCodecControl(createComponentDecodeBudget()),program=control.program();
  const data=control.partialFailure('inner',false);
  const optional=partial(control,()=>program.run(program.strictOptional(1,failWith(data))));
  assert.equal(optional.mapped,true);assert.equal(control.unwrapOptional(/** @type {any} */(optional.value)),false);
  const noInner=partial(control,()=>program.run(program.strictOptional(1,failWith(new ComponentCodecDataError('bad')))));
  assert.equal(noInner.mapped,true);assert.equal(control.unwrapOptional(/** @type {any} */(noInner.value)),undefined);
  const record=partial(control,()=>program.run(program.record([
    ()=>program.strictOptional(1,failWith(new ComponentCodecDataError('first'))),
    ()=>program.strictOptional(1,failWith(new ComponentCodecDataError('second'))),
  ],(a,b)=>[control.unwrapOptional(a),control.unwrapOptional(b)])));
  assert.deepEqual(record,{mapped:true,value:[undefined,undefined],message:'second; first'});
});

test('程序list沿源顺序保留partial Pair与实际failed，子硬错误停止后继及余项',()=>{
  const control=createComponentCodecControl(createComponentDecodeBudget()),program=control.program();
  const failed=control.partialFailure('element',Object.freeze({value:'partial'}));
  const result=partial(control,()=>program.run(program.list(()=>Object.freeze(['a','bad','b']),value=>{
    if(value==='bad')throw failed;return Object.freeze({value});
  },values=>Object.freeze([...values]))));
  assert.deepEqual(result,{mapped:true,value:{values:['a','partial','b'],remainder:['bad']},message:'element'});
  const hard=new TypeError('child hard');let later=0,remainder=0;
  assert.throws(()=>program.run(program.list(()=>Object.freeze(['bad','later']),value=>{
    if(value==='bad')throw hard;later++;return {value};
  },()=>{remainder++;return [];})),error=>error===hard);
  assert.equal(later,0);assert.equal(remainder,0);
});

test('程序任务按预算私有签发，跨control同预算可组合，复制/代理/访问器和外来预算拒绝',()=>{
  const budget=createComponentDecodeBudget(),control=createComponentCodecControl(budget),program=control.program();
  assert.equal(control.program(),program);
  const peer=createComponentCodecControl(budget).program(),value=peer.attempt(()=>7);assert.equal(program.run(value),7);
  assert.equal(program.run(program.attempt(()=>value)),7);
  const other=createComponentCodecControl(createComponentDecodeBudget()).program(),foreign=other.attempt(()=>9);
  assert.throws(()=>program.run(foreign),error=>error instanceof ComponentDecodeBudgetError&&error.code==='foreignComponentProgram');
  assert.throws(()=>program.run(program.attempt(()=>foreign)),error=>error instanceof ComponentDecodeBudgetError&&error.code==='foreignComponentProgram');
  let calls=0;const trap=()=>{calls++;throw Error('trap');};
  const getter=Object.defineProperty({},'iterator',{get:trap}),revoked=Proxy.revocable(value,{});revoked.revoke();
  for(const fake of [{...value},getter,new Proxy(value,{get:trap,getPrototypeOf:trap}),revoked.proxy])assert.throws(()=>program.run(fake),TypeError);
  assert.equal(calls,0);
});

test('程序纯构造与异步回调不能伪装解码值，原硬异常不进入alternative',()=>{
  const control=createComponentCodecControl(createComponentDecodeBudget()),program=control.program();
  assert.throws(()=>program.run(program.map(()=>1,()=>new ComponentCodecDataError('callback'))),ComponentCodecCallbackError);
  assert.throws(()=>program.run(program.map(()=>1,()=>program.attempt(()=>9))),TypeError);
  let calls=0;const asyncDecoder=async()=>{calls++;return 1;};assert.throws(()=>program.run(program.attempt(asyncDecoder)),TypeError);assert.equal(calls,0);
  const hard=new TypeError('hard');
  assert.throws(()=>program.run(program.withAlternative(failWith(hard),()=>{calls++;return 0;})),error=>error===hard);assert.equal(calls,0);
  let traps=0;const proxy=new Proxy({}, {get(){traps++;throw Error('get');},getPrototypeOf(){traps++;throw Error('prototype');}});
  assert.throws(()=>program.run(program.nested(failWith(proxy))),error=>error===proxy);assert.equal(traps,0);
});

test('程序额度耗尽保留首硬错误，父scope全部释放且不执行后继构造',()=>{
  /** @param {Parameters<typeof createComponentDecodeBudget>[0]} [limits] */
  function execute(limits) {
    const budget=createComponentDecodeBudget(limits),program=createComponentCodecControl(budget).program();
    let later=0,constructed=0;
    const task=program.nested(()=>program.record([
      ()=>program.nested(()=>program.map(()=>1,value=>value+1)),
      ()=>{later++;return 3;},
    ],(a,b)=>{constructed++;return [a,b];}));
    /** @type {unknown} */let error,result;
    try{result=program.run(task);}catch(caught){error=caught;}
    return {budget,error,result,later,constructed};
  }
  const complete=execute(),usage=complete.budget.usage();
  for(const [key,amount] of /** @type {['maxNodes'|'maxSteps',number][]} */([['maxNodes',usage.nodes],['maxSteps',usage.steps]])) {
    const exact=execute({[key]:amount});assert.deepEqual(exact.result,[2,3]);assert.equal(exact.error,undefined);
    const short=execute({[key]:amount-1});assert.ok(short.error instanceof ComponentDecodeBudgetError);assert.equal(short.budget.usage().depth,0);
  }
});
