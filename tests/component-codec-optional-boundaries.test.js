import test from 'node:test';
import assert from 'node:assert/strict';
import { createComponentCodecControl,ComponentCodecDataError,ComponentCodecNullError,isComponentCodecDataError } from '../src/adapters/minecraft/componentCodecControl.js';
import { createComponentDecodeBudget,ComponentDecodeBudgetError } from '../src/adapters/minecraft/componentDecodeBudget.js';
import { createComponentDomainOps } from '../src/adapters/minecraft/componentDomainOps.js';

/** @param {ReturnType<typeof createComponentCodecControl>} control @param {()=>unknown} decode */
function partial(control,decode) {
  /** @type {unknown} */let observed;
  /** @type {unknown} */let failure;
  try {control.map(decode,value=>{observed=value;return value;});}
  catch(error) {assert.ok(isComponentCodecDataError(error));failure=error;}
  assert.ok(failure);return {value:observed,error:/** @type {Error} */(failure)};
}

test('strict Optional签发冻结Empty与Some，缺失不执行处理器，false/0/空串及同预算引用保持',()=>{
  const budget=createComponentDecodeBudget(),control=createComponentCodecControl(budget);let calls=0;
  const empty=control.strictOptional(undefined,()=>{calls++;throw Error('unused');});
  assert.deepEqual(empty,{present:false});assert.ok(Object.isFrozen(empty));assert.equal(control.unwrapOptional(empty),undefined);
  assert.equal(calls,0);
  for(const value of [false,0,'',Object.freeze([]),Object.freeze({x:1})]) {
    const token=control.strictOptional(1,()=>value);
    assert.deepEqual(token,{present:true,value});assert.ok(Object.isFrozen(token));assert.equal(control.unwrapOptional(token),value);
    assert.equal(createComponentCodecControl(budget).unwrapOptional(token),value);
  }
  assert.equal(control.optional(undefined,()=>7),undefined);
  assert.equal(control.lenientOptional(1,()=>{throw new ComponentCodecDataError('bad');},false),false);
});

test('严格可选失败保留私有message和原innerPartial，公开属性改写及伪partial不能改变组合',()=>{
  const budget=createComponentDecodeBudget(),control=createComponentCodecControl(budget);let accesses=0;
  const absent=new ComponentCodecDataError('original');
  Object.defineProperties(absent,{
    message:{get(){accesses++;return 'changed';}},partial:{get(){accesses++;return 999;}},
  });
  const noPartial=partial(control,()=>control.strictOptional(1,()=>{throw absent;}));
  assert.equal(noPartial.error.message,'original');assert.deepEqual(noPartial.value,{present:false});
  assert.equal(control.unwrapOptional(/** @type {any} */(noPartial.value)),undefined);
  const inner=Object.freeze({name:'actual'}),bad=control.partialFailure('inner',inner);
  Object.defineProperties(bad,{message:{get(){accesses++;return 'changed';}},partial:{get(){accesses++;return null;}}});
  const preserved=partial(control,()=>control.strictOptional(1,()=>{throw bad;}));
  assert.equal(preserved.error.message,'inner');assert.deepEqual(preserved.value,{present:true,value:inner});
  assert.equal(control.unwrapOptional(/** @type {any} */(preserved.value)),inner);
  const returned=partial(control,()=>control.strictOptional(1,()=>new ComponentCodecDataError('returned')));
  assert.deepEqual(returned.value,{present:false});assert.equal(returned.error.message,'returned');assert.equal(accesses,0);
  const before=budget.usage(),already=control.partialFailure('x',7),started=budget.usage();
  try {control.strictOptional(1,()=>{throw already;});}catch(error){assert.ok(isComponentCodecDataError(error));}
  const after=budget.usage();assert.ok(started.nodes>before.nodes);
  assert.equal(after.nodes-started.nodes,12);assert.equal(after.textBytes-started.textBytes,26);
});

test('strict Optional数据失败继续record并保留partial，硬异常和空值在实际时点停止后继',()=>{
  const budget=createComponentDecodeBudget(),control=createComponentCodecControl(budget);
  /** @type {string[]} */const trace=[];
  const result=partial(control,()=>control.record([
    ()=>control.strictOptional(1,()=>{trace.push('first');throw new ComponentCodecDataError('first-bad');}),
    ()=>{trace.push('next');return 9;},
  ],(token,next)=>{trace.push('construct');return Object.freeze({optional:control.unwrapOptional(token)??null,next});}));
  assert.deepEqual(trace,['first','next','construct']);assert.deepEqual(result.value,{optional:null,next:9});
  assert.equal(result.error.message,'first-bad');
  for(const value of [null,undefined]) {
    trace.length=0;
    assert.throws(()=>control.record([
      ()=>control.strictOptional(1,()=>{trace.push('first');return value;}),
      ()=>{trace.push('next');return 9;},
    ],()=>{trace.push('construct');return 0;}),error=>error instanceof ComponentCodecNullError&&error.javaClass==='java.lang.NullPointerException');
    assert.deepEqual(trace,['first']);
  }
  const hard=Error('hard');
  assert.throws(()=>control.strictOptional(1,()=>{throw hard;}),error=>error===hard);
  assert.throws(()=>control.strictOptional(1,()=>{throw control.partialFailure('null',null);}),ComponentCodecNullError);
  const chained=partial(control,()=>control.flatMap(
    ()=>control.strictOptional(1,()=>{throw control.partialFailure('first-bad',7);}),
    token=>{assert.equal(control.unwrapOptional(token),7);throw control.partialFailure('next-bad',11);},
  ));
  assert.equal(chained.error.message,'first-bad; next-bad');assert.equal(chained.value,11);
  let fallback=0;
  assert.equal(control.alternative(()=>control.strictOptional(1,()=>{throw new ComponentCodecDataError('bad');}),
    ()=>{fallback++;return 99;}),99);assert.equal(fallback,1);
});

test('Optional签发先于字段访问，Proxy/复制/外来包装及跨预算错误都硬拒绝',()=>{
  const budget=createComponentDecodeBudget(),control=createComponentCodecControl(budget),token=control.strictOptional(1,()=>7);
  let accesses=0;
  const fake=Object.defineProperties({},{present:{get(){accesses++;return true;}},value:{get(){accesses++;return 7;}}});
  const revoked=Proxy.revocable(token,{});revoked.revoke();
  for(const foreign of [fake,{...token},Object.create(token),new Proxy(token,{get(){accesses++;return 7;}}),revoked.proxy,null]) {
    assert.throws(()=>control.unwrapOptional(/** @type {any} */(foreign)),TypeError);
  }
  const other=createComponentCodecControl(createComponentDecodeBudget());
  assert.throws(()=>other.unwrapOptional(token),error=>error instanceof ComponentDecodeBudgetError&&error.code==='foreignComponentOptional');
  const failure=other.partialFailure('other',7);
  assert.throws(()=>control.strictOptional(1,()=>{throw failure;}),error=>error instanceof ComponentDecodeBudgetError&&error.code==='foreignComponentFailure');
  for(const decode of [async()=>7,function*(){yield 7;},new Proxy(()=>7,{apply(){accesses++;return 7;}})]) {
    assert.throws(()=>control.strictOptional(1,/** @type {any} */(decode)),TypeError);
  }
  for(const value of [Promise.resolve(7),(function*(){yield 7;})(),new Proxy({}, {get(){accesses++;return 7;}})]) {
    assert.throws(()=>control.strictOptional(1,()=>value),TypeError);
  }
  assert.equal(accesses,0);
});

/** @param {'missing'|'success'|'error'|'partial'} kind @param {Parameters<typeof createComponentDecodeBudget>[0]} [limits] */
function execute(kind,limits) {
  const budget=createComponentDecodeBudget(limits),control=createComponentCodecControl(budget);
  try {
    const token=control.strictOptional(kind==='missing'?undefined:1,()=>{
      if(kind==='error')throw new ComponentCodecDataError('bad');
      if(kind==='partial')throw control.partialFailure('bad',7);
      return 7;
    });
    assert.ok(kind==='missing'||kind==='success');assert.ok(Object.isFrozen(token));
  } catch(error) {
    if(!isComponentCodecDataError(error))throw error;
    assert.ok(kind==='error'||kind==='partial');
  }
  return budget.usage();
}
test('Empty/Some及失败映射和replacement沿同预算累计，节点文本工作量精确边界不重置',()=>{
  for(const kind of /** @type {const} */(['missing','success','error','partial'])) {
    const usage=execute(kind);
    for(const [key,limit] of /** @type {['maxNodes'|'maxTextBytes'|'maxSteps',number][]} */([
      ['maxNodes',usage.nodes],['maxTextBytes',usage.textBytes],['maxSteps',usage.steps],
    ])) {
      assert.deepEqual(execute(kind,{[key]:limit}),usage);
      assert.throws(()=>execute(kind,{[key]:limit-1}),ComponentDecodeBudgetError);
    }
  }
  const budget=createComponentDecodeBudget({maxNodes:12}),control=createComponentCodecControl(budget);
  let errors=0;
  for(let attempt=0;attempt<4;attempt++) {
    assert.throws(()=>control.strictOptional(1,()=>{throw new ComponentCodecDataError('bad');}),error=>{
      if(attempt===3)return error instanceof ComponentDecodeBudgetError&&error.code==='componentNodeLimit';
      assert.ok(isComponentCodecDataError(error));errors++;return true;
    });
  }
  assert.equal(errors,3);assert.equal(budget.usage().nodes,12);
});

test('NBT类型数据失败形成Optional partial，原始Tag来源与预算硬错误不降为缺省',()=>{
  const budget=createComponentDecodeBudget(),ops=createComponentDomainOps('nbt',{type:'int',value:1},budget),control=ops.control;
  const result=partial(control,()=>control.strictOptional(ops.root,input=>ops.readString(input)));
  assert.deepEqual(result.value,{present:false});assert.equal(control.unwrapOptional(/** @type {any} */(result.value)),undefined);
  assert.throws(()=>control.strictOptional({type:'int',value:1},input=>ops.readString(input)),
    error=>error instanceof Error&&!isComponentCodecDataError(error));
  const nodes=budget.usage().nodes;
  assert.ok(nodes>0);assert.equal(budget.usage().depth,0);
});

test('严格字段读取底层最终partial，map清除与flatMap替换后不恢复旧值，默认投影仍保持失败',()=>{
  const control=createComponentCodecControl(createComponentDecodeBudget()),original=control.partialFailure('original',7);
  const cleared=partial(control,()=>control.strictOptional(1,()=>control.map(()=>{throw original;},()=>null)));
  assert.deepEqual(cleared.value,{present:false});assert.equal(cleared.error.message,'original');
  const changed=partial(control,()=>control.strictOptional(1,()=>control.flatMap(
    ()=>{throw original;},()=>{throw control.partialFailure('next',11);},
  )));
  assert.equal(control.unwrapOptional(/** @type {any} */(changed.value)),11);
  assert.equal(changed.error.message,'original; next');
  const projected=partial(control,()=>control.map(
    ()=>control.strictOptional(1,()=>{throw new ComponentCodecDataError('bad');}),
    token=>control.unwrapOptional(token)??17,
  ));
  assert.equal(projected.value,17);assert.equal(projected.error.message,'bad');
  for(const value of [false,0,'',-0]) {
    const projected=control.map(()=>control.strictOptional(1,()=>value),token=>control.unwrapOptional(token)??17);
    assert.ok(Object.is(projected,value));
  }
});

test('Optional映射或replacement额度失败停止后继，父递归scope在失败后仍由原调用释放',()=>{
  /** @param {Parameters<typeof createComponentDecodeBudget>[0]} [limits] */
  function recordRun(limits) {
    const budget=createComponentDecodeBudget(limits),release=budget.enter(),control=createComponentCodecControl(budget);
    /** @type {string[]} */const trace=[];
    /** @type {ReturnType<typeof budget.usage>|undefined} */let firstUsage;
    /** @type {ReturnType<typeof budget.usage>|undefined} */let innerUsage;
    /** @type {unknown} */let failure;
    try {
      control.record([
        ()=>{
          trace.push('first');
          try {return control.strictOptional(1,()=>{
            const error=control.partialFailure('bad',7);innerUsage=budget.usage();throw error;
          });}
          catch(error) {
            if(isComponentCodecDataError(error)){firstUsage=budget.usage();trace.push('first-data');}
            throw error;
          }
        },
        ()=>{trace.push('next');return 9;},
      ],(token,next)=>{
        trace.push('construct');budget.reserve(5,12);
        return Object.freeze({optional:control.unwrapOptional(token),next});
      });
    } catch(error) {failure=error;}
    assert.equal(budget.usage().depth,1);release();assert.equal(budget.usage().depth,0);
    return {budget,trace,firstUsage,innerUsage,failure};
  }
  const baseline=recordRun();assert.ok(isComponentCodecDataError(baseline.failure));assert.ok(baseline.firstUsage);assert.ok(baseline.innerUsage);
  assert.deepEqual(baseline.trace,['first','first-data','next','construct']);
  for(const [key,limit] of /** @type {['maxNodes'|'maxTextBytes'|'maxSteps',number][]} */([
    ['maxNodes',baseline.firstUsage.nodes],['maxTextBytes',baseline.firstUsage.textBytes],['maxSteps',baseline.firstUsage.steps],
  ])) {
    const result=recordRun({[key]:limit-1});assert.ok(result.failure instanceof ComponentDecodeBudgetError);
    assert.deepEqual(result.trace,['first']);assert.equal(result.firstUsage,undefined);
  }
  for(const limits of [
    {maxNodes:baseline.innerUsage.nodes+4},{maxTextBytes:baseline.innerUsage.textBytes+11},{maxSteps:baseline.innerUsage.steps},
  ]) {
    const result=recordRun(limits);assert.ok(result.failure instanceof ComponentDecodeBudgetError);
    assert.deepEqual(result.trace,['first']);assert.ok(result.innerUsage);assert.equal(result.firstUsage,undefined);
  }
});
