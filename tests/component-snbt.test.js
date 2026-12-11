import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ComponentSnbtSyntaxError,parseComponentSnbt,readComponentSnbtValue,readComponentSnbtString } from '../src/adapters/minecraft/componentSnbt.js';
import { ComponentDecodeBudgetError,createComponentDecodeBudget } from '../src/adapters/minecraft/componentDecodeBudget.js';
import { createComponentCodecControl,isComponentCodecDataError } from '../src/adapters/minecraft/componentCodecControl.js';

const types=['end','byte','short','int','long','float','double','byteArray','string','list','compound','intArray','longArray'];
/** @param {string} type @param {any} value @returns {any} */
function normalized(type,value) {
  const result=/** @type {Record<string,any>} */({type:types.indexOf(type)});
  if(type==='compound') {
    result.value=Object.fromEntries(Object.entries(value).map(([name,tag])=>[name,normalized(tag.type,tag.value)]));
  } else if(type==='list') {
    result.elementType=types.indexOf(value.type);result.value=value.value.map((/** @type {any} */child)=>normalized(value.type,child));
  } else if(type==='long')result.value=String(value);
  else if(type==='longArray')result.value=value.map(String);
  else if(type==='float'||type==='double') {
    const bytes=new ArrayBuffer(8),view=new DataView(bytes);
    if(type==='float')view.setFloat32(0,value,false);else view.setFloat64(0,value,false);
    result.bits=Buffer.from(bytes).subarray(0,type==='float'?4:8).toString('hex');
    result.value=Number.isFinite(value)?value:String(value);
  } else result.value=value;
  return result;
}
/** @type {{id:string,mode:string,input:string,summary?:boolean}[]} */
const inputs=JSON.parse(readFileSync(new URL('../research/protocol/reference/snbt-java-1.21.1-inputs.json',import.meta.url),'utf8'));
/** @type {any[]} */
const reference=readFileSync(new URL('../research/protocol/reference/snbt-java-1.21.1-results.jsonl',import.meta.url),'utf8')
  .trim().split(/\r?\n/).map(line=>JSON.parse(line));

test('SNBT与174项官方参考逐项对照，513/1024层按项目共享深度边界拒绝',()=>{
  assert.equal(inputs.length,174);assert.equal(reference.length,inputs.length);
  let matched=0,bounded=0;
  for(let index=0;index<inputs.length;index++) {
    const input=inputs[index],expected=reference[index],budget=createComponentDecodeBudget();
    assert.equal(input.id,expected.id);assert.equal(input.mode,expected.mode);
    const decode=()=>{
      if(input.mode==='compound')return {tag:parseComponentSnbt(input.input,budget)};
      if(input.mode==='readerString')return readComponentSnbtString(input.input,budget);
      return readComponentSnbtValue(input.input,budget);
    };
    if(['depth-513','depth-1024'].includes(input.id)) {
      assert.throws(decode,error=>error instanceof ComponentDecodeBudgetError&&error.code==='componentDepthLimit',input.id);
      assert.equal(budget.usage().depth,0);bounded++;continue;
    }
    if(!expected.ok) {
      assert.throws(decode,error=>error instanceof ComponentSnbtSyntaxError&&isComponentCodecDataError(error)
        &&error.cursor===expected.cursor,input.id);
    } else {
      const actual=/** @type {any} */(decode());
      if(input.mode==='readerString')assert.equal(actual.value,expected.value,input.id);
      else assert.deepEqual(input.summary?types.indexOf(actual.tag.type):normalized(actual.tag.type,actual.tag.value),expected.tag,input.id);
      if(input.mode!=='compound') {
        assert.equal(actual.cursor,expected.cursor,input.id);
        assert.equal(input.input.slice(actual.cursor),expected.remaining,input.id);
      }
    }
    assert.equal(budget.usage().depth,0,input.id);matched++;
  }
  assert.equal(matched,172);assert.equal(bounded,2);
});

test('字符串分片保持跨1024单元的补充字符和孤立代理，UTF8按真实结果计费',()=>{
  for(const value of ['a'.repeat(1023)+'😀','a'.repeat(1024)+'😀','\ud800x\udc00','中文😀']) {
    const budget=createComponentDecodeBudget(),result=readComponentSnbtString('"'+value+'"',budget);
    assert.equal(result.value,value);assert.equal(result.cursor,value.length+2);
    assert.equal(budget.usage().textBytes,Buffer.byteLength(value,'utf8')+11);
    assert.equal(budget.usage().nodes,4);assert.ok(Object.isFrozen(result));
  }
  const output=readComponentSnbtString('"a\\\"b\\\\c"rest',createComponentDecodeBudget());
  assert.equal(output.value,'a"b\\c');assert.equal(output.cursor,9);
});

test('Compound重复字段最后覆盖，特殊字段与嵌套容器保持独立冻结',()=>{
  const tag=parseComponentSnbt('{x:1,x:"last",__proto__:{a:2},constructor:3,items:[[1],[2b]],array:[L;1L]}',createComponentDecodeBudget());
  assert.equal(tag.value.x.value,'last');assert.equal(tag.value.__proto__.value.a.value,2);
  assert.ok(Object.hasOwn(tag.value,'__proto__'));assert.equal(Object.getPrototypeOf(tag.value),Object.prototype);
  for(const value of [tag,tag.value,tag.value.__proto__,tag.value.__proto__.value,tag.value.items,
    tag.value.items.value,tag.value.items.value.value,tag.value.items.value.value[0],tag.value.array.value]) {
    assert.ok(Object.isFrozen(value));
  }
  assert.throws(()=>{tag.value.x.value='changed';},TypeError);
});

test('数字长词素按词法回字符串或有界Float，SNBT工厂归一负零',()=>{
  const budget=createComponentDecodeBudget();
  const tag=parseComponentSnbt('{b:999999999999999999999b,l:9223372036854775807L,z:-0f,d:-1e-999d,f:1.0000000596046447753906250000000000000000000000000000000000000000000000000000001f}',budget);
  assert.equal(tag.value.b.type,'string');assert.equal(tag.value.l.value,9223372036854775807n);
  assert.ok(Object.is(tag.value.z.value,0));assert.ok(Object.is(tag.value.d.value,0));
  assert.equal(tag.value.f.value,1.0000001192092896);
  const overflow=readComponentSnbtValue('9'.repeat(10000)+'L',createComponentDecodeBudget());
  assert.equal(overflow.tag.type,'string');assert.equal(overflow.cursor,10001);
});

test('数据失败可参与明确回退，生成额度与扫描工作不恢复，硬错误继续传播',()=>{
  const budget=createComponentDecodeBudget(),control=createComponentCodecControl(budget);
  const fallback=Object.freeze({type:'int',value:7});
  assert.equal(control.orElse(()=>parseComponentSnbt('{x:1,?',budget),fallback),fallback);
  assert.equal(budget.usage().depth,0);const first=budget.usage();
  assert.equal(control.orElse(()=>parseComponentSnbt('{x:1,?',budget),fallback),fallback);
  assert.ok(budget.usage().nodes>first.nodes);assert.ok(budget.usage().steps>first.steps);
  for(const limits of [{maxNodes:8},{maxTextBytes:5},{maxSteps:10},{maxDepth:1}]) {
    const shared=createComponentDecodeBudget(limits),controlled=createComponentCodecControl(shared);
    assert.throws(()=>controlled.orElse(()=>parseComponentSnbt('{x:{y:"value"}}',shared),fallback),
      error=>error instanceof ComponentDecodeBudgetError);
    assert.equal(shared.usage().depth,0);
  }
});

test('容器深度沿调用链已有层级，成功与异常均收敛回原层级',()=>{
  const budget=createComponentDecodeBudget({maxDepth:2}),release=budget.enter();
  assert.equal(parseComponentSnbt('{x:1}',budget).type,'compound');
  assert.equal(budget.usage().depth,1);
  assert.throws(()=>parseComponentSnbt('{x:{y:1}}',budget),error=>error instanceof ComponentDecodeBudgetError);
  assert.equal(budget.usage().depth,1);release();assert.equal(budget.usage().depth,0);
  const nested=createComponentDecodeBudget({maxDepth:2}),control=createComponentCodecControl(nested);
  assert.throws(()=>control.nested(()=>parseComponentSnbt('{x:{y:1}}',nested)),error=>error instanceof ComponentDecodeBudgetError);
  assert.equal(nested.usage().depth,0);
});

test('外来预算和非文本不会执行访问器，预算失败不发布前缀或部分树',()=>{
  let reads=0;const trap=()=>{reads++;throw new Error('不得读取');};
  const proxy=new Proxy({step:trap},{get:trap});
  for(const decode of [parseComponentSnbt,readComponentSnbtValue,readComponentSnbtString]) {
    assert.throws(()=>decode('{}',proxy),error=>error instanceof ComponentDecodeBudgetError);
    assert.throws(()=>decode(new Proxy({},{get:trap}),createComponentDecodeBudget()),TypeError);
  }
  assert.equal(reads,0);
  const budget=createComponentDecodeBudget({maxTextBytes:1});
  assert.throws(()=>readComponentSnbtString('"a"',budget),error=>error instanceof ComponentDecodeBudgetError);
  assert.equal(budget.usage().nodes,1);assert.equal(budget.usage().textBytes,1);
  assert.throws(()=>readComponentSnbtValue('[I;'+Array(100).fill('1').join(',')+']',createComponentDecodeBudget({maxNodes:8})),
    error=>error instanceof ComponentDecodeBudgetError);
});
