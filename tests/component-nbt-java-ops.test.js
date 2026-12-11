import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createComponentNbtOps,ComponentNbtOpsError } from '../src/adapters/minecraft/componentNbtOps.js';
import { createComponentDecodeBudget,ComponentDecodeBudgetError } from '../src/adapters/minecraft/componentDecodeBudget.js';
import { createComponentCodecControl,isComponentCodecDataError } from '../src/adapters/minecraft/componentCodecControl.js';

/** @typedef {import('../src/adapters/minecraft/componentJsonOps.js').ComponentJavaValue} JavaValue */
/** @param {string} type @param {any} value */
function tag(type,value) {return {type,value};}
/** @param {any} source @returns {import('../src/contracts/nbt-data.js').NbtData} */
function inputTag(source) {
  const type=source.type;
  if(type==='end')return tag(type,undefined);
  if(type==='long')return tag(type,BigInt(source.value));
  if(type==='float'||type==='double')return tag(type,source.bits?Buffer.from(source.bits,'hex')[type==='float'?'readFloatBE':'readDoubleBE']():Number(source.value));
  if(type==='byte'||type==='short'||type==='int')return tag(type,Number(source.value));
  if(type==='longArray')return tag(type,source.value.map((/** @type {string} */value)=>BigInt(value)));
  if(type==='compound')return tag(type,Object.fromEntries(Object.entries(source.value).map(([key,value])=>[key,inputTag(value)])));
  if(type==='list')return tag(type,{type:source.value.type,value:source.value.value.map((/** @type {any} */value)=>
    inputTag({type:source.value.type,value}).value)});
  return tag(type,source.value);
}
/** @param {string} value */
function units(value) {return Array.from({length:value.length},(_,index)=>value.charCodeAt(index));}
/** @param {number} value @param {boolean} double */
function bits(value,double) {
  if(Number.isNaN(value))return double?'7ff8000000000000':'7fc00000';
  const buffer=Buffer.alloc(double?8:4);
  if(double)buffer.writeDoubleBE(value);else buffer.writeFloatBE(value);
  return buffer.toString('hex');
}
/** @param {JavaValue} value @returns {any} */
function observed(value) {
  if(value.type==='float'||value.type==='double')return {type:value.type,bits:bits(value.value,value.type==='double')};
  if(value.type==='string')return {type:value.type,units:units(value.value)};
  if(value.type==='long')return {type:value.type,value:String(value.value)};
  if(value.type==='list')return {type:value.type,values:value.value.map(observed)};
  if(value.type==='byteList'||value.type==='intList'||value.type==='longList') {
    const type=value.type==='byteList'?'byte':value.type==='intList'?'int':'long';
    return {type:value.type,values:value.value.map(item=>({type,value:type==='long'?String(item):item}))};
  }
  if(value.type==='map')return {type:value.type,entries:value.value.map(entry=>({key:{type:'string',units:units(entry.key)},value:observed(entry.value)}))};
  return value;
}
/** NBT Compound 的迭代顺序不是跨实现契约。 @param {any} value @returns {any} */
function mapSorted(value) {
  if(value.type==='map')return {...value,entries:value.entries.map((/** @type {any} */entry)=>({...entry,value:mapSorted(entry.value)}))
    .sort((/** @type {any} */a,/** @type {any} */b)=>JSON.stringify(a.key.units).localeCompare(JSON.stringify(b.key.units),'en'))};
  if(value.values)return {...value,values:value.values.map(mapSorted)};
  return value;
}
/** @param {any} source @param {Parameters<typeof createComponentDecodeBudget>[0]} [limits] @param {Parameters<typeof createComponentNbtOps>[1]} [options] */
function reader(source,limits,options) {
  const budget=createComponentDecodeBudget(limits),ops=createComponentNbtOps(source,options,budget);
  return {budget,ops};
}
/** @param {unknown} error @param {string} code */
function budgetError(error,code) {return error instanceof ComponentDecodeBudgetError&&error.code===code;}

test('NBT 向 Java 表示转换对照592项官方Java21参考，包含数值类型与全部空List类型',()=>{
  const inputs=JSON.parse(readFileSync(new URL('../research/protocol/reference/nbt-java-ops-java-1.21.1-inputs.json',import.meta.url),'utf8'));
  const reference=readFileSync(new URL('../research/protocol/reference/nbt-java-ops-java-1.21.1-results.jsonl',import.meta.url),'utf8').trim().split('\n').map(line=>JSON.parse(line));
  assert.equal(inputs.length,592);assert.equal(reference.length,592);
  assert.equal(inputs.filter((/** @type {any} */row)=>row.name.startsWith('number-')).length,308);
  assert.equal(inputs.filter((/** @type {any} */row)=>row.name.startsWith('empty-list-')).length,256);
  for(let index=0;index<inputs.length;index++) {
    const row=inputs[index],expected=reference[index],{budget,ops}=reader(inputTag(row.tag));
    assert.equal(row.name,expected.name);assert.ok(expected.converted,row.name);
    assert.deepEqual(mapSorted(observed(ops.convertToJava(ops.root))),mapSorted(expected.converted),row.name);
    assert.equal(budget.usage().depth,0,row.name);
  }
});

test('NBT Java 转换保留宽度、Long整数及加载后的零，不把Byte一当Boolean',()=>{
  for(const type of ['byte','short','int','long','float','double']) {
    const {ops}=reader(tag(type,type==='long'?1n:1));
    assert.deepEqual(ops.convertToJava(ops.root),{type,value:type==='long'?1n:1});
  }
  for(const type of ['float','double']) {
    const {ops}=reader(tag(type,-0));
    assert.ok(Object.is(ops.root.value,-0));const value=ops.convertToJava(ops.root);
    assert.ok(Object.is(value.value,0));assert.equal(value.type,type);
  }
  const precise=reader(tag('long',9007199254740993n));
  assert.deepEqual(precise.ops.convertToJava(precise.ops.root),{type:'long',value:9007199254740993n});
  const empty=reader(tag('end',undefined));assert.deepEqual(empty.ops.convertToJava(empty.ops.root),{type:'null',value:null});
});

test('NBT Java 数值数组保留三个primitive List族，普通List仍按元素递归',()=>{
  for(const [type,output,payload]of /** @type {[string,string,(number|bigint)[]][]} */([
    ['byteArray','byteList',[-128,1,127]],['intArray','intList',[-2147483648,1,2147483647]],['longArray','longList',[9007199254740993n]],
  ])) {
    const {ops}=reader(tag(type,payload)),value=ops.convertToJava(ops.root);
    assert.deepEqual(value,{type:output,value:payload});assert.ok(Object.isFrozen(value));assert.ok(Object.isFrozen(value.value));
  }
  const ordinary=reader(tag('list',{type:'byte',value:[1]}));
  assert.deepEqual(ordinary.ops.convertToJava(ordinary.ops.root),{type:'list',value:[{type:'byte',value:1}]});
});

test('NBT Java 递归冻结并只在List Compound元素拆一层空名包装',()=>{
  const source=tag('list',{type:'compound',value:[{'':tag('string','x')},{'':tag('compound',{'':tag('string','y')})},{text:tag('string','z')}]});
  const {ops,budget}=reader(source),value=ops.convertToJava(ops.root);
  if(value.type!=='list')throw Error();
  assert.deepEqual(value.value[0],{type:'string',value:'x'});assert.equal(value.value[1].type,'map');
  assert.ok(Object.isFrozen(value));assert.ok(Object.isFrozen(value.value));
  for(const child of value.value) {
    assert.ok(Object.isFrozen(child));
    if(child.type==='map'){assert.ok(Object.isFrozen(child.value));for(const entry of child.value)assert.ok(Object.isFrozen(entry));}
  }
  const before=budget.usage();assert.deepEqual(ops.convertToJava(ops.root),value);
  assert.ok(budget.usage().nodes>before.nodes);assert.ok(budget.usage().textBytes>before.textBytes);assert.ok(budget.usage().steps>before.steps);
  source.value.value[0][''].value='changed';assert.equal(value.value[0].value,'x');
});

test('NBT Java 转换要求绑定既有签发预算，外来Tag硬拒绝且不触发代理',()=>{
  const isolated=createComponentNbtOps(tag('byte',1));
  assert.throws(()=>isolated.convertToJava(isolated.root),error=>budgetError(error,'invalidComponentBudget'));
  const {ops,budget}=reader(tag('byte',1)),other=createComponentNbtOps(tag('byte',1),{},budget);let touched=0;
  const proxy=new Proxy(ops.root,{get(){touched++;throw Error();},ownKeys(){touched++;throw Error();}});
  for(const foreign of [proxy,{...ops.root},other.root,undefined,null]) {
    assert.throws(()=>ops.convertToJava(foreign),error=>error instanceof ComponentNbtOpsError&&error.code==='foreignNbtTag');
  }
  assert.equal(touched,0);assert.equal(budget.usage().depth,0);
  const control=createComponentCodecControl(budget);let fallback=false;
  assert.throws(()=>control.alternative(()=>control.nbt(()=>ops.convertToJava(other.root)),()=>{fallback=true;return 0;}),
    error=>error instanceof ComponentNbtOpsError&&!isComponentCodecDataError(error));
  assert.equal(fallback,false);
});

test('NBT Java 生成数据预占同时满足本地与共享上限，失败不发布部分结果',()=>{
  for(const limits of [{maxNodes:5},{maxTextBytes:25}]) {
    const {ops,budget}=reader(tag('byte',1),limits),before=budget.usage(),local=ops.usage();
    assert.throws(()=>ops.convertToJava(ops.root),error=>budgetError(error,limits.maxNodes?'componentNodeLimit':'componentTextLimit'));
    assert.equal(budget.usage().nodes,before.nodes);assert.equal(budget.usage().textBytes,before.textBytes);assert.deepEqual(ops.usage(),local);
  }
  const exact=reader(tag('byte',1),{maxNodes:6,maxTextBytes:26});
  assert.deepEqual(exact.ops.convertToJava(exact.ops.root),{type:'byte',value:1});
  assert.equal(exact.budget.remaining().maxNodes,0);assert.equal(exact.budget.remaining().maxTextBytes,0);
  const local=reader(tag('byte',1),undefined,{maxNodes:5}),before=local.budget.usage();
  assert.throws(()=>local.ops.convertToJava(local.ops.root),error=>error instanceof ComponentNbtOpsError&&error.code==='nbtNodeLimit');
  assert.equal(local.budget.usage().nodes,before.nodes);assert.equal(local.budget.usage().textBytes,before.textBytes);
  const text=reader(tag('string','😀')),start=text.budget.usage();text.ops.convertToJava(text.ops.root);
  assert.equal(text.budget.usage().nodes-start.nodes,2);assert.equal(text.budget.usage().textBytes-start.textBytes,15);
});

test('NBT Java 失败保留生成前缀和工作量，后续读取源及小值保持可用',()=>{
  const source=tag('compound',{large:tag('byteArray',[1,2,3]),small:tag('byte',7)}),{ops,budget}=reader(source);
  const large=ops.readField(ops.root,'large'),small=ops.readField(ops.root,'small');
  const before=budget.usage();budget.reserve(budget.remaining().maxNodes-4,0);
  assert.throws(()=>ops.convertToJava(large),error=>budgetError(error,'componentNodeLimit'));
  assert.equal(budget.usage().depth,0);assert.ok(budget.usage().nodes>before.nodes);
  const after=budget.usage();assert.equal(ops.numberToInt(small),7);
  assert.throws(()=>ops.convertToJava(large),error=>budgetError(error,'componentNodeLimit'));
  assert.equal(budget.usage().nodes,after.nodes);assert.ok(budget.usage().steps>after.steps);
  assert.deepEqual(ops.readNumber(small),tag('byte',7));
  const smaller=reader(source),initial=smaller.budget.usage();
  smaller.budget.reserve(0,smaller.budget.remaining().maxTextBytes-13);
  assert.throws(()=>smaller.ops.convertToJava(smaller.ops.readField(smaller.ops.root,'large')),error=>budgetError(error,'componentTextLimit'));
  assert.equal(smaller.budget.usage().nodes,initial.nodes);
  assert.deepEqual(smaller.ops.convertToJava(smaller.ops.readField(smaller.ops.root,'small')),{type:'byte',value:7});
});

test('NBT Java 全部容器与父调用沿用512深度边界，成功和失败均释放层级',()=>{
  let source=tag('int',1);for(let i=0;i<512;i++)source=tag('compound',{x:source});
  const {ops,budget}=reader(source);assert.equal(ops.convertToJava(ops.root).type,'map');assert.equal(budget.usage().depth,0);
  const release=budget.enter();assert.throws(()=>ops.convertToJava(ops.root),error=>budgetError(error,'componentDepthLimit'));
  assert.equal(budget.usage().depth,1);release();assert.equal(budget.usage().depth,0);
  const array=reader(tag('byteArray',[]));const scopes=Array.from({length:512},()=>array.budget.enter());
  assert.throws(()=>array.ops.convertToJava(array.ops.root),error=>budgetError(error,'componentDepthLimit'));
  while(scopes.length)scopes.pop()?.();assert.equal(array.budget.usage().depth,0);
});


test('NBT Java primitive List 在首元素工作耗尽时不生成索引，只累计外层',()=>{
  const {ops,budget}=reader(tag('byteArray',[1,2])),before=budget.usage(),local=ops.usage();
  const nativeIterator=Array.prototype[Symbol.iterator],nativeString=String;let consumed=false,indices=0;
  try {
    Array.prototype[Symbol.iterator]=function() {
      const iterator=nativeIterator.call(this);
      if(this===ops.root.value) {
        const next=iterator.next.bind(iterator);
        iterator.next=(...args)=>{
          const result=next(...args);
          if(!consumed){consumed=true;budget.step(budget.remaining().maxSteps);}
          return result;
        };
      }
      return iterator;
    };
    globalThis.String=new Proxy(nativeString,{apply(target,self,args){indices++;return Reflect.apply(target,self,args);}});
    assert.throws(()=>ops.convertToJava(ops.root),error=>budgetError(error,'componentStepLimit'));
  } finally {Array.prototype[Symbol.iterator]=nativeIterator;globalThis.String=nativeString;}
  assert.equal(consumed,true);assert.equal(indices,0);assert.equal(budget.usage().depth,0);
  assert.equal(budget.usage().nodes-before.nodes,3);assert.equal(budget.usage().textBytes-before.textBytes,17);
  assert.equal(ops.usage().nodes-local.nodes,3);assert.equal(ops.usage().textBytes-local.textBytes,17);
});

test('NBT Java 耗尽后不生成后继索引，硬错误不会进入alternative',()=>{
  for(const source of [tag('list',{type:'byte',value:[1]}),tag('compound',{x:tag('byte',1)})]) {
    const {ops,budget}=reader(source),nativeFreeze=Object.freeze,nativeString=String;
    if(source.type==='list')ops.readList(ops.root);
    let consumed=false,indices=0;
    try {
      Object.freeze=/** @param {any} value */(value)=>{
        const frozen=nativeFreeze(value);
        if(!consumed&&value&&typeof value==='object'&&value.type==='byte') {
          consumed=true;budget.step(budget.remaining().maxSteps);
        }
        return frozen;
      };
      globalThis.String=new Proxy(nativeString,{apply(target,self,args){indices++;return Reflect.apply(target,self,args);}});
      const control=createComponentCodecControl(budget);let fallback=false;
      assert.throws(()=>control.alternative(()=>ops.convertToJava(ops.root),()=>{fallback=true;return 0;}),error=>budgetError(error,'componentStepLimit'));
      assert.equal(fallback,false);
    } finally {Object.freeze=nativeFreeze;globalThis.String=nativeString;}
    assert.equal(consumed,true);assert.equal(indices,0);assert.equal(budget.usage().depth,0);
  }
});
