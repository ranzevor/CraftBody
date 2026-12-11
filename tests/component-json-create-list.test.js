import test from 'node:test';
import assert from 'node:assert/strict';
import { createComponentDecodeBudget,ComponentDecodeBudgetError } from '../src/adapters/minecraft/componentDecodeBudget.js';
import { parseComponentJson,requireComponentJsonValue,createComponentJsonArray } from '../src/adapters/minecraft/componentJson.js';
import { createComponentJsonOps } from '../src/adapters/minecraft/componentJsonOps.js';
import { createComponentCodecControl,isComponentCodecDataError } from '../src/adapters/minecraft/componentCodecControl.js';

/** @template T @param {readonly T[]} view */
function listSource(view) {return /** @param {(value:T)=>void} accept */accept=>{for(const value of view)accept(value);};}
/** @template T @param {T} value @param {ReturnType<typeof createComponentDecodeBudget>} budget */
function elementPair(value,budget) {budget.step(2);budget.reserve(2,5);return Object.freeze({value});}

test('createList空源物化新冻结数组，结果可由同预算Ops读取',()=>{
  const budget=createComponentDecodeBudget(),root=parseComponentJson('[]',budget),ops=createComponentJsonOps(root,budget);
  const made=ops.createList([]);
  assert.notEqual(made,root);assert.equal(made.kind,'array');
  assert.deepEqual(made.values,[]);assert.ok(Object.isFrozen(made));assert.ok(Object.isFrozen(made.values));
  assert.equal(requireComponentJsonValue(made,budget),made);
  assert.deepEqual(ops.readList(made),[]);
  assert.deepEqual(createComponentJsonOps(made,budget).readList(made),[]);
});

test('createList浅复用源节点，Java null归一为JsonNull且保留数值原词素',()=>{
  const budget=createComponentDecodeBudget(),root=parseComponentJson('[1e2,null,{"a":"x"},true,null]',budget),ops=createComponentJsonOps(root,budget);
  const view=ops.readList(root),made=ops.createList(view);
  assert.equal(made.values[0],view[0]);assert.equal(made.values[2],view[2]);assert.equal(made.values[3],view[3]);
  assert.deepEqual(made.values[1],{kind:'null'});assert.equal(made.values[1],made.values[4]);
  assert.equal(ops.readNumber(made.values[0]).lexeme,'1e2');
  assert.deepEqual(ops.readList(made),view);
});

test('createList保存数组快照，返回值不受调用方数组变更影响',()=>{
  const budget=createComponentDecodeBudget(),root=parseComponentJson('[1,2]',budget),ops=createComponentJsonOps(root,budget);
  const view=ops.readList(root),input=[view[0]],made=ops.createList(input);
  input[0]=view[1];input.push(null);
  assert.equal(made.values.length,1);assert.equal(made.values[0],view[0]);
  assert.throws(()=>{/** @type {any} */(made.values).push(view[1]);},TypeError);
});

test('generated节点同预算可跨Ops复用，外来预算及未签发对象硬拒绝',()=>{
  const budget=createComponentDecodeBudget(),root=parseComponentJson('[]',budget),ops=createComponentJsonOps(root,budget);
  const another=parseComponentJson('{"x":2}',budget),made=ops.createList([another]);
  assert.equal(made.values[0],another);
  const foreign=parseComponentJson('[]',createComponentDecodeBudget());
  let reads=0;
  const forged=Object.defineProperty({},'kind',{get(){reads++;throw new Error('不得读取');}});
  for(const value of [foreign,forged,Promise.resolve(1),new Error('bad')])assert.throws(()=>ops.createList([value]),TypeError);
  assert.equal(reads,0);
});

test('createList来源拒绝Proxy、空缺、访问器和额外键，预检不执行陷阱',()=>{
  const budget=createComponentDecodeBudget(),root=parseComponentJson('[]',budget),ops=createComponentJsonOps(root,budget);
  let calls=0;const trap=()=>{calls++;throw new Error('不得执行');};
  const proxy=new Proxy(/** @type {unknown[]} */([]),{get:trap,ownKeys:trap,getPrototypeOf:trap});
  const revoked=Proxy.revocable([],{});revoked.revoke();
  const getter=Object.defineProperty(/** @type {unknown[]} */([]),0,{get:trap});
  const extra=Object.assign([],{extra:true});
  const symbol=Object.assign([],{[Symbol('extra')]:true});
  for(const view of [proxy,revoked.proxy,Array(2),getter,extra,symbol,{},null])assert.throws(()=>ops.createList(view),TypeError);
  assert.equal(calls,0);
});

test('createList节点和文本额度不足在新列表生成前硬失败',()=>{
  const nodes=createComponentDecodeBudget({maxNodes:10}),root=parseComponentJson('[]',nodes);
  const before=nodes.usage().nodes;
  assert.throws(()=>createComponentJsonArray([root,root,root,root],nodes),error=>error instanceof ComponentDecodeBudgetError&&error.code==='componentNodeLimit');
  assert.equal(nodes.usage().nodes,before);
  const text=createComponentDecodeBudget({maxTextBytes:20}),empty=parseComponentJson('[]',text);
  const textBefore=text.usage().textBytes;
  assert.throws(()=>createComponentJsonArray([],text),error=>error instanceof ComponentDecodeBudgetError&&error.code==='componentTextLimit');
  assert.equal(text.usage().textBytes,textBefore);
  assert.equal(empty.kind,'array');
});

test('JSON列表元素错误产生partial与实际失败余项，parse投影之后仍是数据错误',()=>{
  const budget=createComponentDecodeBudget(),root=parseComponentJson('[1,"bad",null,2]',budget);
  const ops=createComponentJsonOps(root,budget),control=createComponentCodecControl(budget);
  const decode=()=>control.list(()=>listSource(ops.readList(root)),input=>elementPair(ops.numberToInt(input),budget),failed=>ops.createList(failed));
  /** @type {unknown} */let captured;
  assert.throws(()=>control.map(decode,pair=>{captured=pair;return pair.values;}),isComponentCodecDataError);
  const pair=/** @type {{values:readonly number[],remainder:unknown}} */(captured);
  assert.deepEqual(pair.values,[1,2]);
  const failed=ops.readList(pair.remainder);
  assert.equal(failed.length,2);assert.equal(ops.readString(failed[0]),'bad');assert.equal(failed[1],null);
  assert.ok(Object.isFrozen(pair));assert.ok(Object.isFrozen(pair.values));
});

test('完整JSON列表成功也调用createList并签发空余项',()=>{
  const budget=createComponentDecodeBudget(),root=parseComponentJson('[1,2]',budget);
  const ops=createComponentJsonOps(root,budget),control=createComponentCodecControl(budget);
  let calls=0;
  const pair=control.list(()=>listSource(ops.readList(root)),input=>elementPair(ops.numberToInt(input),budget),failed=>{calls++;return ops.createList(failed);});
  assert.equal(calls,1);assert.deepEqual(pair.values,[1,2]);assert.deepEqual(ops.readList(pair.remainder),[]);
});


test('JSON重复构造保持512层生成域，第513层硬拒绝且不触发默认',()=>{
  const budget=createComponentDecodeBudget(),root=parseComponentJson('"seed"',budget),ops=createComponentJsonOps(root,budget);
  let value=root;
  for(let depth=1;depth<=512;depth++)value=ops.createList([value]);
  assert.equal(value.kind,'array');assert.equal(budget.usage().depth,0);
  const control=createComponentCodecControl(budget);
  assert.throws(()=>control.orElse(()=>ops.createList([value]),root),
    error=>error instanceof ComponentDecodeBudgetError&&error.code==='componentDepthLimit');
});

test('JSON已解析的array/object高度保留，新增列表不能越过原parse深度域',()=>{
  const budget=createComponentDecodeBudget(),source='['.repeat(511)+'{"x":1}'+']'.repeat(511);
  const root=parseComponentJson(source,budget),ops=createComponentJsonOps(root,budget);
  assert.equal(budget.usage().peakDepth,512);
  assert.throws(()=>ops.createList([root]),
    error=>error instanceof ComponentDecodeBudgetError&&error.code==='componentDepthLimit');
  const another=createComponentDecodeBudget(),near=parseComponentJson('['.repeat(511)+'1'+']'.repeat(511),another);
  const next=createComponentJsonOps(near,another).createList([near]);
  assert.equal(next.kind,'array');
});

test('JSON生成高度包含当前父budget层级，释放后可使用同一源值',()=>{
  const budget=createComponentDecodeBudget({maxDepth:3}),root=parseComponentJson('[[]]',budget),ops=createComponentJsonOps(root,budget);
  const release=budget.enter();
  assert.throws(()=>ops.createList([root]),
    error=>error instanceof ComponentDecodeBudgetError&&error.code==='componentDepthLimit');
  assert.equal(budget.usage().depth,1);release();
  const made=ops.createList([root]);assert.equal(made.kind,'array');
  const zero=createComponentDecodeBudget({maxDepth:0}),scalar=parseComponentJson('1',zero);
  assert.throws(()=>createComponentJsonArray([],zero),
    error=>error instanceof ComponentDecodeBudgetError&&error.code==='componentDepthLimit');
  assert.equal(scalar.kind,'number');
});

test('JSON高度读取使用签发元数据，重复包裹不重走既有子树',()=>{
  const budget=createComponentDecodeBudget(),flat=parseComponentJson('1',budget),deep=parseComponentJson('['.repeat(400)+'1'+']'.repeat(400),budget);
  const ops=createComponentJsonOps(flat,budget);
  let before=budget.usage().steps;ops.createList([flat]);const shallowCost=budget.usage().steps-before;
  before=budget.usage().steps;ops.createList([deep]);const deepCost=budget.usage().steps-before;
  assert.equal(deepCost,shallowCost);
});
