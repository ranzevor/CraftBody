import test from 'node:test';
import assert from 'node:assert/strict';
import { componentDecodeLimits,ComponentDecodeBudgetError,createComponentDecodeBudget,requireComponentDecodeBudget,componentDecodeWorkBudget } from '../src/adapters/minecraft/componentDecodeBudget.js';
import { ComponentNbtOpsError,createComponentNbtOps } from '../src/adapters/minecraft/componentNbtOps.js';

/** @param {()=>unknown} operation @param {string} code */
function budgetFailure(operation,code) {
  assert.throws(operation,error=>error instanceof ComponentDecodeBudgetError&&error.code===code);
}
/** @param {()=>unknown} operation @param {string} code */
function nbtFailure(operation,code) {
  assert.throws(operation,error=>error instanceof ComponentNbtOpsError&&error.code===code);
}
/** @param {ReturnType<typeof createComponentDecodeBudget>} budget */
function dataUsage(budget) {const {nodes,textBytes}=budget.usage();return {nodes,textBytes};}

test('共享预算只接受固定上限内的普通数据选项，外来端口及访问器不执行',()=>{
  const budget=createComponentDecodeBudget();
  assert.deepEqual(budget.limits,componentDecodeLimits);
  assert.equal(requireComponentDecodeBudget(budget),budget);
  assert.ok(Object.isFrozen(budget));assert.ok(Object.isFrozen(budget.limits));
  assert.ok(Object.isFrozen(budget.usage()));assert.ok(Object.isFrozen(budget.remaining()));
  let calls=0;const trap=()=>{calls++;throw new Error('不得读取');};
  const getter=Object.defineProperty({},'maxNodes',{get:trap});
  const proxy=new Proxy({},{get:trap,ownKeys:trap,getPrototypeOf:trap});
  const revoked=Proxy.revocable({},{});revoked.revoke();
  for(const value of [getter,proxy,revoked.proxy,[],new Number(1),null,{extra:1},
    {maxNodes:undefined},{maxSteps:NaN},{maxDepth:513},{maxNodes:componentDecodeLimits.maxNodes+1}]) {
    budgetFailure(()=>createComponentDecodeBudget(/** @type {any} */(value)),'invalidComponentBudget');
  }
  for(const value of [undefined,null,proxy,revoked.proxy,{...budget},{reserve:trap}]) {
    budgetFailure(()=>requireComponentDecodeBudget(value),'invalidComponentBudget');
    budgetFailure(()=>componentDecodeWorkBudget(value),'invalidComponentBudget');
    budgetFailure(()=>createComponentNbtOps({type:'int',value:1},{},value===undefined?{}:value),'invalidComponentBudget');
  }
  assert.equal(calls,0);
  assert.equal(componentDecodeWorkBudget(budget).usage(),budget.usage().steps);
  assert.ok(Object.isFrozen(componentDecodeWorkBudget(budget)));
  const limits=/** @type {any} */(budget.limits);
  assert.throws(()=>{limits.maxNodes=1;},TypeError);
});

test('节点与文本同时预占，失败保持原计费；工作量与数据上限独立',()=>{
  const budget=createComponentDecodeBudget({maxNodes:5,maxTextBytes:7,maxSteps:3});
  budget.reserve(4,6);const before=budget.usage();
  budgetFailure(()=>budget.reserve(2,1),'componentNodeLimit');
  budgetFailure(()=>budget.reserve(1,2),'componentTextLimit');
  assert.deepEqual(budget.usage(),before);
  for(const value of [-1,1.5,NaN,Infinity,Number.MAX_SAFE_INTEGER+1]) {
    budgetFailure(()=>budget.reserve(value,0),'invalidComponentCharge');
    budgetFailure(()=>budget.reserve(0,value),'invalidComponentCharge');
    budgetFailure(()=>budget.step(value),'invalidComponentCharge');
  }
  budget.reserve(1,1);budget.reserve(0,0);budget.step(3);
  const full=budget.usage();budgetFailure(()=>budget.step(),'componentStepLimit');
  assert.deepEqual(budget.usage(),full);
  assert.deepEqual(budget.remaining(),{maxNodes:0,maxTextBytes:0,maxSteps:0,maxDepth:512});
});

test('递归层级按LIFO释放且重复释放幂等，失败和独立解码链不串线',()=>{
  const budget=createComponentDecodeBudget({maxDepth:2}),other=createComponentDecodeBudget({maxDepth:1});
  const outer=budget.enter(),inner=budget.enter(),separate=other.enter();
  const before=budget.usage();
  budgetFailure(outer,'componentDepthOrder');assert.deepEqual(budget.usage(),before);
  budgetFailure(()=>budget.enter(),'componentDepthLimit');assert.deepEqual(budget.usage(),before);
  separate();assert.equal(other.usage().depth,0);assert.equal(budget.usage().depth,2);
  inner();inner();outer();assert.equal(budget.usage().depth,0);assert.equal(budget.usage().peakDepth,2);
  const fresh=budget.enter();outer();assert.equal(budget.usage().depth,1);fresh();
  const zero=createComponentDecodeBudget({maxDepth:0});
  budgetFailure(()=>zero.enter(),'componentDepthLimit');assert.equal(zero.usage().steps,0);
});

test('固定512层上限通过显式层级管理，513层拒绝且全部退出后工作预算不重置',()=>{
  const budget=createComponentDecodeBudget({maxSteps:512}),releases=[];
  for(let index=0;index<512;index++)releases.push(budget.enter());
  budgetFailure(()=>budget.enter(),'componentDepthLimit');
  assert.equal(budget.usage().depth,512);assert.equal(budget.usage().steps,512);
  for(const release of releases.reverse())release();
  assert.equal(budget.usage().depth,0);assert.equal(budget.usage().peakDepth,512);
  budgetFailure(()=>budget.enter(),'componentStepLimit');assert.equal(budget.usage().depth,0);
});

test('两棵NBT及既有列表视图共用累计额度，旧实例不能忽略后来创建的树',()=>{
  const budget=createComponentDecodeBudget({maxNodes:22,maxTextBytes:79});
  const first=createComponentNbtOps({type:'intArray',value:[1,2,3]},{},budget);
  const second=createComponentNbtOps({type:'intArray',value:[4,5,6]},{},budget);
  assert.deepEqual(dataUsage(budget),{nodes:12,textBytes:40});
  const view=first.readList(first.root);
  assert.deepEqual(dataUsage(budget),{nodes:22,textBytes:79});
  const ownBefore=second.usage(),sharedBefore=dataUsage(budget);
  budgetFailure(()=>second.readList(second.root),'componentNodeLimit');
  assert.deepEqual(second.usage(),ownBefore);assert.deepEqual(dataUsage(budget),sharedBefore);
  assert.equal(first.readList(first.root),view);assert.deepEqual(dataUsage(budget),sharedBefore);
  nbtFailure(()=>createComponentNbtOps({type:'string',value:'z'},{},budget),'nbtNodeLimit');
  assert.deepEqual(dataUsage(budget),sharedBefore);assert.deepEqual(second.root,{type:'intArray',value:[4,5,6]});
});

test('新源树在剩余文本与节点额度内隔离，源结构失败不占用数据额度',()=>{
  const budget=createComponentDecodeBudget({maxNodes:8,maxTextBytes:31});
  const first=createComponentNbtOps({type:'string',value:'a'},{},budget);
  assert.deepEqual(dataUsage(budget),{nodes:3,textBytes:16});
  nbtFailure(()=>createComponentNbtOps({type:'string',value:'b'},{},budget),'nbtTextLimit');
  const nodeBudget=createComponentDecodeBudget({maxNodes:8});
  createComponentNbtOps({type:'string',value:'a'},{},nodeBudget);
  nbtFailure(()=>createComponentNbtOps({type:'intArray',value:[1,2,3]},{},nodeBudget),'nbtNodeLimit');
  assert.deepEqual(dataUsage(nodeBudget),{nodes:3,textBytes:16});
  nbtFailure(()=>createComponentNbtOps({type:'int',value:'bad'},{},budget),'invalidNbtTag');
  assert.deepEqual(dataUsage(budget),{nodes:3,textBytes:16});assert.equal(first.readString(first.root),'a');
  const empty=createComponentDecodeBudget({maxNodes:0,maxTextBytes:0});
  for(const options of [{maxNodes:componentDecodeLimits.maxNodes+1},{maxTextBytes:Infinity},{maxNodes:undefined}]) {
    nbtFailure(()=>createComponentNbtOps({type:'int',value:1},options,empty),'invalidNbtLimits');
  }
  assert.deepEqual(empty.usage(),{nodes:0,textBytes:0,steps:0,depth:0,peakDepth:0});
});

test('NBT读取与列表扫描消耗工作额度，限额失败不发布或缓存列表视图',()=>{
  const budget=createComponentDecodeBudget({maxSteps:34});
  const ops=createComponentNbtOps({type:'intArray',value:[1,2,3]},{},budget),before=ops.usage();
  assert.equal(budget.usage().steps,33);
  budgetFailure(()=>ops.readList(ops.root),'componentStepLimit');
  assert.deepEqual(ops.usage(),before);assert.deepEqual(dataUsage(budget),{nodes:6,textBytes:20});
  assert.equal(budget.usage().steps,34);
  budgetFailure(()=>ops.readString(ops.root),'componentStepLimit');
  assert.deepEqual(ops.root,{type:'intArray',value:[1,2,3]});
});


test('源快照创建在剩余工作额度内预检，预算不足时不遍历后续外来节点',()=>{
  const proxy=new Proxy({},{get(){throw new Error('不得读取');}});
  const source={type:'compound',value:{child:proxy}};
  nbtFailure(()=>createComponentNbtOps(source),'invalidNbtData');
  const budget=createComponentDecodeBudget({maxSteps:1});
  budgetFailure(()=>createComponentNbtOps(source,{},budget),'componentStepLimit');
  assert.deepEqual(budget.usage(),{nodes:0,textBytes:0,steps:1,depth:0,peakDepth:0});
  const zero=createComponentDecodeBudget({maxSteps:0});
  budgetFailure(()=>createComponentNbtOps(source,{},zero),'componentStepLimit');
  assert.deepEqual(zero.usage(),{nodes:0,textBytes:0,steps:0,depth:0,peakDepth:0});
});

test('失败源树的复制和类型校验保留工作量，反复失败最终耗尽同一预算',()=>{
  const source={type:'intArray',value:Array(100).fill(1)};
  source.value[99]=/** @type {any} */('bad');
  const budget=createComponentDecodeBudget({maxSteps:2000});
  nbtFailure(()=>createComponentNbtOps(source,{},budget),'invalidNbtTag');
  assert.equal(budget.usage().steps,517);
  assert.deepEqual(dataUsage(budget),{nodes:0,textBytes:0});
  nbtFailure(()=>createComponentNbtOps(source,{},budget),'invalidNbtTag');
  assert.equal(budget.usage().steps,1034);
  nbtFailure(()=>createComponentNbtOps(source,{},budget),'invalidNbtTag');
  budgetFailure(()=>createComponentNbtOps(source,{},budget),'componentStepLimit');
  assert.equal(budget.usage().steps,2000);
  assert.deepEqual(dataUsage(budget),{nodes:0,textBytes:0});
  budgetFailure(()=>createComponentNbtOps({type:'int',value:1},{},budget),'componentStepLimit');
  assert.equal(source.value[99],'bad');
});

test('数组长度及对象键数在源描述符扫描前预检，工作量错误不降为结构错误',()=>{
  for(const kind of ['array','object']) {
    const payload=kind==='array'?Array(10000).fill(1):Object.fromEntries(
      Array.from({length:10000},(_,index)=>[String(index),{type:'int',value:1}]));
    const source={type:kind==='array'?'intArray':'compound',value:payload};
    const budget=createComponentDecodeBudget({maxSteps:20});
    let scanned=0;
    const original=Object.getOwnPropertyDescriptor;
    Object.getOwnPropertyDescriptor=function(target,key) {
      if(target===payload)scanned++;
      return original(target,key);
    };
    try {
      budgetFailure(()=>createComponentNbtOps(source,{},budget),'componentStepLimit');
    } finally {Object.getOwnPropertyDescriptor=original;}
    assert.equal(scanned,0);assert.equal(budget.usage().steps,10);
    assert.deepEqual(dataUsage(budget),{nodes:0,textBytes:0});
    assert.equal(budget.remaining().maxSteps,10);
  }
});

test('文本、循环与容器深度失败保留已执行工作，不增加共享数据计费',()=>{
  const cycle=/** @type {any} */({type:'compound',value:{}});
  cycle.value.self=cycle;
  let nested={type:'int',value:1};
  for(let index=0;index<513;index++)nested=/** @type {any} */({type:'compound',value:{x:nested}});
  for(const [source,options,code] of [
    [{type:'string',value:'x'.repeat(100)},{maxTextBytes:20},'nbtTextLimit'],
    [cycle,{},'nbtDepthLimit'],[nested,{},'nbtDepthLimit'],
  ]) {
    const budget=createComponentDecodeBudget();
    nbtFailure(()=>createComponentNbtOps(source,/** @type {any} */(options),budget),/** @type {string} */(code));
    const spent=budget.usage().steps;
    assert.ok(spent>1);assert.deepEqual(dataUsage(budget),{nodes:0,textBytes:0});
    nbtFailure(()=>createComponentNbtOps(source,/** @type {any} */(options),budget),/** @type {string} */(code));
    assert.equal(budget.usage().steps,2*spent);
    assert.deepEqual(dataUsage(budget),{nodes:0,textBytes:0});
  }
});

test('共享工作量同时覆盖组件操作、快照及可信Tag索引，耗尽前不发布实例',()=>{
  const budget=createComponentDecodeBudget({maxSteps:34});
  budget.step();
  const ops=createComponentNbtOps({type:'intArray',value:[1,2,3]},{},budget);
  assert.equal(componentDecodeWorkBudget(budget).usage(),34);
  budgetFailure(()=>ops.readNumber(ops.root),'componentStepLimit');
  const before=dataUsage(budget);
  budgetFailure(()=>createComponentNbtOps({type:'int',value:1},{},budget),'componentStepLimit');
  assert.deepEqual(dataUsage(budget),before);
  const failed=createComponentDecodeBudget({maxSteps:31});
  budgetFailure(()=>createComponentNbtOps({type:'intArray',value:[1,2,3]},{},failed),'componentStepLimit');
  assert.equal(failed.usage().steps,31);
  assert.deepEqual(dataUsage(failed),{nodes:0,textBytes:0});
});

test('预算耗尽后不再读取源字段描述符，End根判定与子节点复制先计费',()=>{
  for(const [maxSteps,expected] of [[6,2],[7,3]]) {
    const source={type:'int',value:1},budget=createComponentDecodeBudget({maxSteps});
    const original=Object.getOwnPropertyDescriptor;
    let reads=0;
    Object.getOwnPropertyDescriptor=function(target,key) {
      if(target===source)reads++;
      return original(target,key);
    };
    try {
      budgetFailure(()=>createComponentNbtOps(source,{},budget),'componentStepLimit');
    } finally {Object.getOwnPropertyDescriptor=original;}
    assert.equal(reads,expected);assert.equal(budget.usage().steps,maxSteps);
    assert.deepEqual(dataUsage(budget),{nodes:0,textBytes:0});
  }
});
