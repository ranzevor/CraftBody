import test from 'node:test';
import assert from 'node:assert/strict';
import { createComponentDecodeBudget, isComponentDecodeBudgetError } from '../src/adapters/minecraft/componentDecodeBudget.js';
import { parseComponentJson } from '../src/adapters/minecraft/componentJson.js';
import { readComponentSnbtValue } from '../src/adapters/minecraft/componentSnbt.js';
import { createComponentDomainOps } from '../src/adapters/minecraft/componentDomainOps.js';
import { readItemStackEnvelope, readItemStackEnvelopeTask } from '../src/adapters/minecraft/itemStackEnvelope.js';
import { isComponentCodecDataError } from '../src/adapters/minecraft/componentCodecControl.js';
import { ItemDataComponentPortError } from '../src/adapters/minecraft/itemComponentDispatch.js';
import { decodeItemStackPatchEntries, decodeItemStackPatchEntriesTask, requireDecodedItemStackPatchEntries, requireCompleteItemStackPatchEntries } from '../src/adapters/minecraft/itemPatchEntries.js';

/** @param {string} raw @param {'json'|'nbt'} [kind] */
function source(raw,kind='json') {const budget=createComponentDecodeBudget();return createComponentDomainOps(kind,kind==='json'?parseComponentJson(raw,budget):readComponentSnbtValue(raw,budget).tag,budget);}
/** @param {unknown} components */
function item(components) {const ops=source(JSON.stringify({id:'stone',components}));return {ops,envelope:readItemStackEnvelope(ops,ops.root)};}

test('完整遍历真实JSON/NBT envelope；保留源Ops操作列表不擅自折叠add/remove',()=>{
  for(const kind of /** @type {const} */(['json','nbt'])) {
    const ops=source(kind==='json'?'{"id":"stone","components":{"!damage":{},"writable_book_content":{"pages":["r"]},"!writable_book_content":{}}}':
      '{id:"stone",components:{"!damage":{},writable_book_content:{pages:["r"]},"!writable_book_content":{}}}',kind);
    const envelope=readItemStackEnvelope(ops,ops.root),value=decodeItemStackPatchEntries(ops,envelope);
    assert.equal(requireCompleteItemStackPatchEntries(value,ops),value);
    assert.equal(value.entries.length,3);
    assert.deepEqual(value.entries.map(entry=>[entry.type,entry.removed]),envelope.patch.entries.map(entry=>[entry.type,entry.removed]));
    assert.ok(Object.isFrozen(value));assert.ok(Object.isFrozen(value.entries));assert.ok(value.entries.every(Object.isFrozen));
    assert.equal('status'in value,false);assert.equal('id'in value,false);assert.equal(ops.budget.usage().depth,0);
  }
});

test('空patch也完整验证，显式任务可接在envelope之后且不创建新预算',()=>{
  const {ops,envelope}=item({});assert.deepEqual(decodeItemStackPatchEntries(ops,envelope),{entries:[]});
  const other=source('{"id":"stone","components":{"!damage":{}}}'),program=other.control.program();
  const result=program.run(program.flatMap(()=>readItemStackEnvelopeTask(other,other.root),value=>decodeItemStackPatchEntriesTask(other,value)));
  assert.deepEqual(requireDecodedItemStackPatchEntries(result,other).entries,[{type:'minecraft:damage',removed:true,value:null}]);
  // 组合任务只提供来源身份；独立完整资格只由同步根正常返回签发。
  assert.throws(()=>requireCompleteItemStackPatchEntries(result,other),TypeError);
  assert.equal(other.budget.usage().depth,0);
});

test('前项数据失败仍消费后项；后继未装配组件硬错误优先传播',()=>{
  const {ops,envelope}=item({writable_book_content:{pages:[{raw:'r',filtered:1}]},damage:0}),program=ops.control.program();let fallback=false;
  assert.throws(()=>program.run(program.withAlternative(()=>decodeItemStackPatchEntriesTask(ops,envelope),()=>{fallback=true;return 'fallback';})),error=>error instanceof ItemDataComponentPortError);
  assert.equal(fallback,false);assert.equal(ops.budget.usage().depth,0);
});

test('失败聚合保留真实partial和后继移除，却不签发完整资格',()=>{
  const {ops,envelope}=item({writable_book_content:{pages:[{raw:'r',filtered:1}]},'!damage':{}}),program=ops.control.program();let partial;
  assert.throws(()=>program.run(program.map(()=>decodeItemStackPatchEntriesTask(ops,envelope),value=>{partial=value;return value;})),isComponentCodecDataError);
  const value=requireDecodedItemStackPatchEntries(partial,ops);assert.equal(value.entries.length,2);
  assert.equal(value.entries[1].type,'minecraft:damage');assert.equal(value.entries[1].removed,true);
  assert.throws(()=>requireCompleteItemStackPatchEntries(value,ops),TypeError);
  assert.throws(()=>decodeItemStackPatchEntries(ops,envelope),isComponentCodecDataError);
  assert.equal(ops.budget.usage().depth,0);
});

test('全条目验证不能跳过被后继移除覆盖的未实现添加',()=>{
  const {ops,envelope}=item({damage:1,'!damage':{}});
  assert.throws(()=>decodeItemStackPatchEntries(ops,envelope),error=>error instanceof ItemDataComponentPortError&&error.componentType==='minecraft:damage');
});

test('拒绝伪造、代理及跨Ops来源与完整资格；同预算异Ops仍隔离',()=>{
  const {ops,envelope}=item({}),other=item({}),value=decodeItemStackPatchEntries(ops,envelope);let touched=false;
  for(const fake of [{...envelope},new Proxy(envelope,{}),other.envelope,{get patch(){touched=true;throw new Error('getter');}}])
    assert.throws(()=>decodeItemStackPatchEntries(ops,fake),TypeError);
  for(const fake of [{...value},new Proxy(value,{}),envelope])assert.throws(()=>requireCompleteItemStackPatchEntries(fake,ops),TypeError);
  assert.throws(()=>requireDecodedItemStackPatchEntries(value,other.ops),TypeError);
  const same=createComponentDomainOps('json',ops.root,ops.budget);assert.throws(()=>requireCompleteItemStackPatchEntries(value,same),TypeError);
  assert.throws(()=>other.ops.control.program().run(decodeItemStackPatchEntriesTask(ops,envelope)));
  assert.equal(touched,false);assert.equal(ops.budget.usage().depth,0);
});

test('整个聚合使用同预算，耗尽不能回退且scope释放',()=>{
  const {ops,envelope}=item({'!damage':{},writable_book_content:{}}),program=ops.control.program();let fallback=false;
  const task=program.withAlternative(()=>program.nested(()=>{ops.budget.reserve(ops.budget.remaining().maxNodes,0);return decodeItemStackPatchEntriesTask(ops,envelope);}),()=>{fallback=true;return 'fallback';});
  assert.throws(()=>program.run(task),isComponentDecodeBudgetError);assert.equal(fallback,false);assert.equal(ops.budget.usage().depth,0);
});
