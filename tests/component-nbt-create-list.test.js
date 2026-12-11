import test from 'node:test';
import { snapshotNbtData,nbtDataLimits } from '../src/contracts/nbt-data.js';
import assert from 'node:assert/strict';
import { createComponentNbtOps,ComponentNbtOpsError } from '../src/adapters/minecraft/componentNbtOps.js';
import { createComponentCodecControl,isComponentCodecDataError } from '../src/adapters/minecraft/componentCodecControl.js';
import {
  createComponentDecodeBudget,ComponentDecodeBudgetError,
} from '../src/adapters/minecraft/componentDecodeBudget.js';


/** @template T @param {readonly T[]} view */
function listSource(view) {return /** @param {(value:T)=>void} accept */accept=>{for(const value of view)accept(value);};}
/** @template T @param {T} value @param {ReturnType<typeof createComponentDecodeBudget>} budget */
function elementPair(value,budget) {budget.step(2);budget.reserve(2,5);return Object.freeze({value});}

/** @param {ReturnType<typeof createComponentCodecControl>} control @param {()=>any} decode */
function partialOf(control,decode) {
  /** @type {any} */let partial;
  let mapped=false;
  assert.throws(()=>control.map(decode,value=>{
    mapped=true;partial=value;return value;
  }),isComponentCodecDataError);
  assert.equal(mapped,true);return partial;
}

test('空输入生成本Ops签发的空ListTag，新根和容器冻结且继续计费',()=>{
  const source={type:'int',value:7},ops=createComponentNbtOps(source);
  const before=ops.usage(),result=ops.createList([]);
  assert.deepEqual(result,{type:'list',value:{type:'end',value:[]}});
  assert.equal(Object.isFrozen(result),true);assert.equal(Object.isFrozen(result.value),true);
  assert.equal(Object.isFrozen(result.value.value),true);
  assert.deepEqual(ops.readList(result),[]);
  assert.ok(ops.usage().nodes>before.nodes);assert.ok(ops.usage().textBytes>before.textBytes);
  assert.deepEqual(source,{type:'int',value:7});
  const second=ops.createList([]);
  assert.notEqual(second,result);assert.ok(ops.usage().nodes>before.nodes);
  assert.deepEqual(ops.readList(second),[]);
});

test('同类Byte、Int、Long标记物化对应primitive数组，保持宽度和值',()=>{
  for(const row of [
    {type:'byte',output:'byteArray',values:[-128,127]},
    {type:'int',output:'intArray',values:[-2147483648,2147483647]},
    {type:'long',output:'longArray',values:[-(1n<<63n),(1n<<63n)-1n]},
  ]) {
    const source={type:'compound',value:{
      a:{type:row.type,value:row.values[0]},b:{type:row.type,value:row.values[1]},
    }};
    const ops=createComponentNbtOps(source),root=ops.root;
    const result=ops.createList([root.value.a,root.value.b]);
    assert.equal(result.type,row.output);assert.deepEqual(result.value,row.values);
    assert.equal(Object.isFrozen(result.value),true);
    assert.deepEqual(ops.readList(result),row.values.map(value=>({type:row.type,value})));
    assert.deepEqual(source.value.a.value,row.values[0]);
  }
});

test('其他同型标记保留ListTag及原payload，不转primitive数组或深拷贝',()=>{
  const rows=[
    {type:'short',values:[-32768,32767]},
    {type:'float',values:[1.25,-2.5]},
    {type:'double',values:[Math.PI,-0]},
    {type:'string',values:['a','b']},
    {type:'byteArray',values:[[1,2],[3,4]]},
    {type:'intArray',values:[[10,20],[30,40]]},
    {type:'longArray',values:[[1n,2n],[3n,4n]]},
    {type:'list',values:[{type:'string',value:['a']},{type:'string',value:['b']}]},
  ];
  for(const row of rows) {
    const ops=createComponentNbtOps({type:'compound',value:{
      a:{type:row.type,value:row.values[0]},b:{type:row.type,value:row.values[1]},
    }});
    const children=[ops.root.value.a,ops.root.value.b],result=ops.createList(children);
    assert.equal(result.type,'list');assert.equal(result.value.type,row.type);
    assert.deepEqual(result.value.value,row.values);
    for(let index=0;index<children.length;index++) {
      assert.equal(result.value.value[index],children[index].value);
    }
    assert.deepEqual(ops.readList(result),children);
  }
});

test('异型项按输入顺序生成Compound空名称包装，读取余项只展开一层',()=>{
  const source={type:'compound',value:{
    a:{type:'byte',value:1},b:{type:'int',value:2},
    c:{type:'short',value:3},d:{type:'string',value:'four'},
  }};
  const before=structuredClone(source),ops=createComponentNbtOps(source);
  const children=[ops.root.value.a,ops.root.value.b,ops.root.value.c,ops.root.value.d];
  const result=ops.createList(children);
  assert.equal(result.type,'list');assert.equal(result.value.type,'compound');
  for(let index=0;index<children.length;index++) {
    const wrapper=result.value.value[index];
    assert.deepEqual(Reflect.ownKeys(wrapper),['']);
    assert.equal(wrapper[''],children[index]);assert.equal(Object.isFrozen(wrapper),true);
  }
  const restored=ops.readList(result);
  for(let index=0;index<children.length;index++)assert.equal(restored[index],children[index]);
  const after=ops.usage();assert.equal(ops.readList(result),restored);assert.deepEqual(ops.usage(),after);
  assert.deepEqual(source,before);
});

test('单空键Compound再包一层，含空键与其它字段或普通Compound复用原payload',()=>{
  const ops=createComponentNbtOps({type:'compound',value:{
    marker:{type:'compound',value:{'':{type:'string',value:'wrapped'}}},
    ordinary:{type:'compound',value:{name:{type:'string',value:'ordinary'}}},
    mixed:{type:'compound',value:{'':{type:'string',value:'empty-key'},other:{type:'int',value:7}}},
    empty:{type:'compound',value:{}},
  }});
  const children=[ops.root.value.marker,ops.root.value.ordinary,ops.root.value.mixed,ops.root.value.empty];
  const result=ops.createList(children);
  assert.equal(result.value.type,'compound');
  assert.equal(result.value.value[0][''],children[0]);
  for(const index of [1,2,3])assert.equal(result.value.value[index],children[index].value);
  const restored=ops.readList(result);
  assert.equal(restored[0],children[0]);assert.deepEqual(restored,children);
  assert.deepEqual(Reflect.ownKeys(restored[0].value),['']);
});

test('读取列表产生的标记可重新物化，输入数组后续修改不改变已生成结果',()=>{
  const ops=createComponentNbtOps({type:'intArray',value:[3,5,8]});
  const input=[...ops.readList(ops.root)],result=ops.createList(input);
  input.reverse();
  assert.deepEqual(result,{type:'intArray',value:[3,5,8]});
  assert.deepEqual(ops.readList(result).map(item=>item.value),[3,5,8]);
});

test('外来标记、Java null与异常数组硬拒绝，不执行getter或Proxy陷阱',()=>{
  const ops=createComponentNbtOps({type:'int',value:1}),foreign=createComponentNbtOps({type:'int',value:1});
  assert.throws(()=>ops.createList([foreign.root]),caught=>caught instanceof ComponentNbtOpsError
    &&caught.code==='foreignNbtTag');
  for(const raw of [null,undefined,{type:'int',value:1}]) {
    assert.throws(()=>ops.createList([/** @type {any} */(raw)]),caught=>caught instanceof ComponentNbtOpsError
      &&caught.code==='foreignNbtTag');
  }
  let traps=0;
  const trap=()=>{traps++;throw new Error('不得读取陷阱。');};
  /** @type {unknown[]} */const getter=Object.defineProperty([],0,{get:trap,enumerable:true});
  const proxy=new Proxy([ops.root],{get:trap,ownKeys:trap,getOwnPropertyDescriptor:trap});
  const revoked=Proxy.revocable([ops.root],{});revoked.revoke();
  const inherited=Object.setPrototypeOf([ops.root],Object.create(Array.prototype));
  for(const input of [getter,proxy,revoked.proxy,Array(1),Object.assign([ops.root],{extra:true}),inherited]) {
    assert.throws(()=>ops.createList(/** @type {any} */(input)),caught=>caught instanceof ComponentNbtOpsError
      &&caught.code==='invalidNbtList');
  }
  assert.equal(traps,0);
});

test('生成引用与文本先检查本Ops额度，失败尝试不重置已累计用量',()=>{
  const source={type:'int',value:1},baseline=createComponentNbtOps(source).usage();
  const nodes=createComponentNbtOps(source,{maxNodes:baseline.nodes+2});
  assert.throws(()=>nodes.createList([nodes.root]),caught=>caught instanceof ComponentNbtOpsError
    &&caught.code==='nbtNodeLimit');
  assert.deepEqual(nodes.usage(),baseline);
  const texts=createComponentNbtOps(source,{maxNodes:100,maxTextBytes:baseline.textBytes+10});
  assert.throws(()=>texts.createList([]),caught=>caught instanceof ComponentNbtOpsError
    &&caught.code==='nbtTextLimit');
  const charged=texts.usage();assert.ok(charged.textBytes<=baseline.textBytes+10);
  assert.ok(charged.nodes>baseline.nodes);
  assert.throws(()=>texts.createList([]),caught=>caught instanceof ComponentNbtOpsError
    &&caught.code==='nbtTextLimit');
  assert.deepEqual(texts.usage(),charged);
});

test('新表示继续消费同一共享预算，节点和工作量失败不能成为默认成功',()=>{
  const source={type:'int',value:1},baseline=createComponentNbtOps(source).usage();
  const budget=createComponentDecodeBudget({maxNodes:baseline.nodes+2});
  const ops=createComponentNbtOps(source,{},budget),control=createComponentCodecControl(budget);
  assert.throws(()=>control.orElse(()=>ops.createList([ops.root]),/** @type {any} */(7)),
    caught=>caught instanceof ComponentDecodeBudgetError&&caught.code==='componentNodeLimit');
  assert.equal(budget.usage().nodes,baseline.nodes);assert.deepEqual(ops.usage(),baseline);
  const workBudget=createComponentDecodeBudget(),workOps=createComponentNbtOps(source,{},workBudget);
  const before=workOps.usage();
  workBudget.step(workBudget.remaining().maxSteps);
  assert.throws(()=>workOps.createList([]),caught=>caught instanceof ComponentDecodeBudgetError
    &&caught.code==='componentStepLimit');
  assert.deepEqual(workOps.usage(),before);
});

test('End根保留合法，但列表End首项映射官方硬异常，后继End按现行载荷域拒绝',()=>{
  const ops=createComponentNbtOps({type:'end',value:undefined});
  assert.equal(ops.root.type,'end');assert.equal(ops.root.value,undefined);
  assert.throws(()=>ops.createList([ops.root]),caught=>caught instanceof Error
    &&/** @type {any} */(caught).code==='nbtListEndElement'
    &&/** @type {any} */(caught).reason==='initialEnd'
    &&/** @type {any} */(caught).javaClass==='java.lang.UnsupportedOperationException');
  const empty=ops.createList([]);
  assert.throws(()=>ops.createList([empty,ops.root]),caught=>caught instanceof Error
    &&/** @type {any} */(caught).code==='nbtListEndElement'
    &&/** @type {any} */(caught).reason==='nestedEnd'
    &&/** @type {any} */(caught).javaClass===undefined);
  assert.deepEqual(ops.readList(empty),[]);
  const control=createComponentCodecControl(createComponentDecodeBudget());
  assert.throws(()=>control.orElse(()=>control.nbt(()=>ops.createList([ops.root])),/** @type {any} */(7)),
    caught=>caught instanceof Error&&/** @type {any} */(caught).code==='nbtListEndElement');
});

test('control.list通过同Ops createList物化真实失败余项，mixed数值宽度和partial均保留',()=>{
  const budget=createComponentDecodeBudget(),ops=createComponentNbtOps({
    type:'list',value:{type:'compound',value:[
      {'':{type:'byte',value:1}},
      {'':{type:'int',value:2}},
      {'':{type:'string',value:'ok'}},
    ]},
  },{},budget),control=createComponentCodecControl(budget);
  const result=partialOf(control,()=>control.list(()=>listSource(ops.readList(ops.root)),
    raw=>elementPair(control.nbt(()=>ops.readString(raw)),budget),failed=>ops.createList(failed)));
  assert.deepEqual(result.values,['ok']);
  assert.equal(result.remainder.type,'list');assert.equal(result.remainder.value.type,'compound');
  assert.deepEqual(ops.readList(result.remainder),[{type:'byte',value:1},{type:'int',value:2}]);
  const clean=ops.createList([ops.readList(ops.root)[2]]);
  const success=control.list(()=>listSource(ops.readList(clean)),
    raw=>elementPair(control.nbt(()=>ops.readString(raw)),budget),failed=>ops.createList(failed));
  assert.deepEqual(success.values,['ok']);
  assert.deepEqual(success.remainder,{type:'list',value:{type:'end',value:[]}});
});

/** @param {number} height @returns {import('../src/contracts/nbt-data.js').NbtData} */
function nestedListSource(height) {
  /** @type {import('../src/contracts/nbt-data.js').NbtData} */let value={type:'string',value:'leaf'};
  for(let index=0;index<height;index++)value={type:'list',value:{type:value.type,value:[value.value]}};
  return value;
}
/** @param {unknown} caught */
const dataDepthError=caught=>caught instanceof ComponentNbtOpsError&&caught.code==='nbtDepthLimit';

test('逐次生成的容器高度累计到512层，513层签发前硬拒绝且已有树仍合法',()=>{
  const budget=createComponentDecodeBudget(),ops=createComponentNbtOps({type:'string',value:'leaf'},{},budget);
  let value=ops.root;
  for(let index=0;index<nbtDataLimits.maxContainerDepth;index++)value=ops.createList([value]);
  assert.doesNotThrow(()=>snapshotNbtData(value,{rootTypes:['list']}));
  assert.throws(()=>ops.createList([value]),dataDepthError);
  assert.doesNotThrow(()=>snapshotNbtData(value,{rootTypes:['list']}));
  assert.equal(budget.usage().depth,0);assert.equal(budget.usage().peakDepth,0);
  const child=ops.readList(value)[0],reconstructed=ops.createList([child]);
  assert.doesNotThrow(()=>snapshotNbtData(reconstructed,{rootTypes:['list']}));
});

test('深嵌套快照与readList新视图复用原子树高度，不能把已有深度当成零',()=>{
  const near=createComponentNbtOps(nestedListSource(511));
  const full=near.createList([near.root]);
  assert.doesNotThrow(()=>snapshotNbtData(full,{rootTypes:['list']}));
  assert.throws(()=>near.createList([full]),dataDepthError);
  const ops=createComponentNbtOps(nestedListSource(512));
  assert.throws(()=>ops.createList([ops.root]),dataDepthError);
  const child=ops.readList(ops.root)[0],result=ops.createList([child]);
  assert.doesNotThrow(()=>snapshotNbtData(result,{rootTypes:['list']}));
  assert.equal(ops.readList(result)[0].value,child.value);
});

test('混型空键包装与单空键Compound额外一层计入生成高度，普通Compound只增加外层List',()=>{
  for(const childHeight of [510,511]) {
    const ops=createComponentNbtOps({type:'compound',value:{
      deep:nestedListSource(childHeight),text:{type:'string',value:'text'},
    }});
    const input=[ops.root.value.deep,ops.root.value.text];
    if(childHeight===510) {
      const result=ops.createList(input);
      assert.doesNotThrow(()=>snapshotNbtData(result,{rootTypes:['list']}));
      assert.equal(ops.readList(result)[0],ops.root.value.deep);
    } else assert.throws(()=>ops.createList(input),dataDepthError);
  }
  for(const childHeight of [509,510]) {
    const ops=createComponentNbtOps({type:'compound',value:{
      marker:{type:'compound',value:{'':nestedListSource(childHeight)}},
      ordinary:{type:'compound',value:{named:nestedListSource(childHeight)}},
    }});
    const ordinary=ops.createList([ops.root.value.ordinary]);
    assert.doesNotThrow(()=>snapshotNbtData(ordinary,{rootTypes:['list']}));
    if(childHeight===509) {
      const marked=ops.createList([ops.root.value.marker]);
      assert.doesNotThrow(()=>snapshotNbtData(marked,{rootTypes:['list']}));
      assert.equal(ops.readList(marked)[0],ops.root.value.marker);
    } else assert.throws(()=>ops.createList([ops.root.value.marker]),dataDepthError);
  }
});

test('生成高度与当前父预算层级合并检查，primitive数组高度零而空List仍占一层',()=>{
  const budget=createComponentDecodeBudget({maxDepth:2});
  const ops=createComponentNbtOps({type:'string',value:'leaf'},{},budget);
  const release=budget.enter();
  try {
    const allowed=ops.createList([ops.root]),control=createComponentCodecControl(budget);
    assert.throws(()=>control.orElse(()=>control.nbt(()=>ops.createList([allowed])),/** @type {any} */(7)),
      caught=>caught instanceof ComponentDecodeBudgetError&&caught.code==='componentDepthLimit');
    assert.equal(budget.usage().depth,1);
  } finally {release();}
  assert.equal(budget.usage().depth,0);
  const sourceBudget=createComponentDecodeBudget({maxDepth:1});
  const sourceOps=createComponentNbtOps(nestedListSource(1),{},sourceBudget);
  assert.throws(()=>sourceOps.createList([sourceOps.root]),
    caught=>caught instanceof ComponentDecodeBudgetError&&caught.code==='componentDepthLimit');
  const zeroBudget=createComponentDecodeBudget({maxDepth:0});
  const zeroOps=createComponentNbtOps({type:'int',value:1},{},zeroBudget);
  assert.deepEqual(zeroOps.createList([zeroOps.root]),{type:'intArray',value:[1]});
  assert.throws(()=>zeroOps.createList([]),
    caught=>caught instanceof ComponentDecodeBudgetError&&caught.code==='componentDepthLimit');
});

test('Float与Double生成列表浅复用raw载荷，数值读取继续使用既有loaded规则并归一负零',()=>{
  for(const row of [
    {type:'float',raw:1.00000006,loaded:Math.fround(1.00000006)},
    {type:'double',raw:Math.PI,loaded:Math.PI},
  ]) {
    const source={type:'compound',value:{
      normal:{type:row.type,value:row.raw},zero:{type:row.type,value:-0},
    }};
    const ops=createComponentNbtOps(source);
    const result=ops.createList([ops.root.value.normal,ops.root.value.zero]);
    assert.equal(result.value.type,row.type);
    assert.equal(result.value.value[0],row.raw);
    assert.equal(Object.is(result.value.value[1],-0),true);
    const read=ops.readList(result);
    assert.equal(read[0].value,row.raw);assert.equal(Object.is(read[1].value,-0),true);
    assert.equal(ops.numberToDouble(read[0]),row.loaded);
    assert.equal(ops.numberToFloat(read[0]),Math.fround(row.loaded));
    assert.equal(ops.numberToDouble(read[1]),0);assert.equal(Object.is(ops.numberToDouble(read[1]),-0),false);
    assert.equal(ops.numberToFloat(read[1]),0);assert.equal(Object.is(ops.numberToFloat(read[1]),-0),false);
    assert.equal(source.value.normal.value,row.raw);assert.equal(Object.is(source.value.zero.value,-0),true);
  }
});

test('初始源高度记录保留原数据额度并累计原工作预算',()=>{
  const source=nestedListSource(12),copied=snapshotNbtData(source,{rootTypes:['list']});
  const nodeBudget=createComponentDecodeBudget({maxNodes:copied.usage.nodes});
  const ops=createComponentNbtOps(source,{},nodeBudget);
  assert.deepEqual(ops.usage(),copied.usage);
  assert.equal(nodeBudget.usage().nodes,copied.usage.nodes);
  const measured=createComponentDecodeBudget();
  createComponentNbtOps(source,{},measured);
  const allowedSteps=measured.usage().steps-1;
  const workBudget=createComponentDecodeBudget({maxSteps:allowedSteps});
  assert.throws(()=>createComponentNbtOps(source,{},workBudget),
    caught=>caught instanceof ComponentDecodeBudgetError&&caught.code==='componentStepLimit');
  assert.equal(workBudget.usage().steps,allowedSteps);
  assert.equal(workBudget.usage().nodes,0);
  assert.equal(workBudget.usage().textBytes,0);
  assert.doesNotThrow(()=>snapshotNbtData(source,{rootTypes:['list']}));
});
