import test from 'node:test';
import assert from 'node:assert/strict';
import { createComponentDecodeBudget, isComponentDecodeBudgetError } from '../src/adapters/minecraft/componentDecodeBudget.js';
import { parseComponentJson } from '../src/adapters/minecraft/componentJson.js';
import { readComponentSnbtValue } from '../src/adapters/minecraft/componentSnbt.js';
import { createComponentDomainOps } from '../src/adapters/minecraft/componentDomainOps.js';
import { readItemStackEnvelope, readItemStackEnvelopeTask } from '../src/adapters/minecraft/itemStackEnvelope.js';
import { requireWritableBookContent } from '../src/adapters/minecraft/writableBookContent.js';
import { isComponentCodecDataError } from '../src/adapters/minecraft/componentCodecControl.js';
import { decodeItemStackPatchEntry, decodeItemStackPatchEntryTask, requireDecodedItemStackPatchEntry, ItemDataComponentPortError } from '../src/adapters/minecraft/itemComponentDispatch.js';

/** @param {string} raw @param {'json'|'nbt'} [kind] */
function source(raw,kind='json') {
  const budget=createComponentDecodeBudget();
  return createComponentDomainOps(kind,kind==='json'?parseComponentJson(raw,budget):readComponentSnbtValue(raw,budget).tag,budget);
}
/** @param {unknown} components */
function item(components) {const ops=source(JSON.stringify({id:'stone',components}));return {ops,envelope:readItemStackEnvelope(ops,ops.root)};}

test('统一分派从真实JSON/NBT envelope直接消费书组件，无外部注入解码器',()=>{
  for(const kind of /** @type {const} */(['json','nbt'])) {
    const ops=source(kind==='json'?'{"id":"stone","components":{"writable_book_content":{"pages":["hello"]}}}':
      '{id:"stone",components:{writable_book_content:{pages:["hello"]}}}',kind),program=ops.control.program();
    const task=program.flatMap(()=>readItemStackEnvelopeTask(ops,ops.root),envelope=>decodeItemStackPatchEntryTask(ops,envelope,0));
    const result=requireDecodedItemStackPatchEntry(program.run(task),ops);
    assert.equal(result.type,'minecraft:writable_book_content');assert.equal(result.removed,false);
    assert.deepEqual(requireWritableBookContent(result.value,ops).pages,[{raw:'hello',filtered:null}]);
    assert.ok(Object.isFrozen(result));assert.equal(ops.budget.usage().depth,0);
    assert.equal('status'in result,false);assert.equal('id'in result,false);
  }
});

test('尚缺CODEC的合法移除不要求添加端口，添加与移除同类型按原索引保留',()=>{
  const {ops,envelope}=item({'!damage':{},writable_book_content:{},'!writable_book_content':{}});
  assert.deepEqual(decodeItemStackPatchEntry(ops,envelope,0),{type:'minecraft:damage',removed:true,value:null});
  assert.equal(decodeItemStackPatchEntry(ops,envelope,1).removed,false);
  assert.deepEqual(decodeItemStackPatchEntry(ops,envelope,2),{type:'minecraft:writable_book_content',removed:true,value:null});
  assert.equal(envelope.patch.entries.length,3);
});

test('已注册但未实现的添加是硬接线错误，坏payload也不能触发数据alternative',()=>{
  for(const type of ['damage','item_name','bundle_contents','container','written_book_content']) {
    const {ops,envelope}=item({[type]:null}),program=ops.control.program();let fallback=false;
    const task=program.withAlternative(()=>decodeItemStackPatchEntryTask(ops,envelope,0),()=>{fallback=true;return 'fallback';});
    assert.throws(()=>program.run(task),error=>error instanceof ItemDataComponentPortError&&error.code==='itemDataComponentCodecMissing'&&error.componentType==='minecraft:'+type);
    assert.equal(fallback,false);assert.equal(ops.budget.usage().depth,0);
  }
});

test('真实组件数据错误映射为同Ops partial，但统一分派根仍失败',()=>{
  const {ops,envelope}=item({writable_book_content:{pages:[{raw:'r',filtered:7}]}}),program=ops.control.program();let partial;
  const task=program.map(()=>decodeItemStackPatchEntryTask(ops,envelope,0),value=>{partial=value;return value;});
  assert.throws(()=>program.run(task),isComponentCodecDataError);
  const entry=requireDecodedItemStackPatchEntry(partial,ops);
  assert.equal(entry.removed,false);assert.deepEqual(requireWritableBookContent(entry.value,ops).pages,[{raw:'r',filtered:null}]);
  assert.equal(ops.budget.usage().depth,0);
});

test('分派拒绝跨Ops、拷贝和代理envelope及越界索引，不读取外来访问器',()=>{
  const {ops,envelope}=item({writable_book_content:{}}),other=item({writable_book_content:{}});let touched=false;
  for(const invalid of [{...envelope},new Proxy(envelope,{}),other.envelope,{get patch(){touched=true;throw new Error('getter');}}])
    assert.throws(()=>decodeItemStackPatchEntry(ops,invalid,0),TypeError);
  for(const index of [-1,1,0.5,NaN,Infinity,/** @type {any} */('0')])assert.throws(()=>decodeItemStackPatchEntry(ops,envelope,index),TypeError);
  assert.equal(touched,false);assert.equal(ops.budget.usage().depth,0);
});

test('已解码项按同Ops签发而非结构认可，任务不能转移到其他预算',()=>{
  const {ops,envelope}=item({'!damage':{}}),other=item({}),value=decodeItemStackPatchEntry(ops,envelope,0);
  for(const fake of [{...value},new Proxy(value,{}) ,envelope])assert.throws(()=>requireDecodedItemStackPatchEntry(fake,ops),TypeError);
  assert.throws(()=>requireDecodedItemStackPatchEntry(value,other.ops),TypeError);
  const sameBudget=createComponentDomainOps('json',ops.root,ops.budget);
  assert.throws(()=>requireDecodedItemStackPatchEntry(value,sameBudget),TypeError);
  const task=decodeItemStackPatchEntryTask(ops,envelope,0);
  assert.throws(()=>other.ops.control.program().run(task));
});

test('移除及添加共用原预算，额度耗尽和后继硬错误不回退',()=>{
  for(const components of [{'!damage':{}},{writable_book_content:{}}]) {
    const {ops,envelope}=item(components),program=ops.control.program();let fallback=false;
    const task=program.withAlternative(()=>program.nested(()=>{
      ops.budget.reserve(ops.budget.remaining().maxNodes,0);return decodeItemStackPatchEntryTask(ops,envelope,0);
    }),()=>{fallback=true;return 'fallback';});
    assert.throws(()=>program.run(task),isComponentDecodeBudgetError);assert.equal(fallback,false);assert.equal(ops.budget.usage().depth,0);
  }
  const {ops,envelope}=item({writable_book_content:{}}),program=ops.control.program(),error=new Error('consumer');
  assert.throws(()=>program.run(program.map(()=>decodeItemStackPatchEntryTask(ops,envelope,0),()=>{throw error;})),value=>value===error);
  assert.equal(ops.budget.usage().depth,0);
});

test('optional、lenientOptional、strictOptional均不吞未装配组件CODEC硬错误',()=>{
  for(const wrapper of /** @type {const} */(['optional','lenientOptional','strictOptional'])) {
    const {ops,envelope}=item({damage:null}),program=ops.control.program();
    const task=program[wrapper](true,()=>decodeItemStackPatchEntryTask(ops,envelope,0));
    assert.throws(()=>program.run(task),error=>error instanceof ItemDataComponentPortError
      &&error.code==='itemDataComponentCodecMissing'&&error.componentType==='minecraft:damage',wrapper);
    assert.equal(ops.budget.usage().depth,0,wrapper);
  }
});
