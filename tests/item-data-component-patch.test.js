import test from 'node:test';
import assert from 'node:assert/strict';
import { createComponentDecodeBudget, isComponentDecodeBudgetError } from '../src/adapters/minecraft/componentDecodeBudget.js';
import { parseComponentJson } from '../src/adapters/minecraft/componentJson.js';
import { readComponentSnbtValue } from '../src/adapters/minecraft/componentSnbt.js';
import { createComponentDomainOps } from '../src/adapters/minecraft/componentDomainOps.js';
import { readItemStackEnvelope, readItemStackEnvelopeTask } from '../src/adapters/minecraft/itemStackEnvelope.js';
import { isComponentCodecDataError } from '../src/adapters/minecraft/componentCodecControl.js';
import { ItemDataComponentPortError } from '../src/adapters/minecraft/itemComponentDispatch.js';
import { decodeItemStackPatchEntries } from '../src/adapters/minecraft/itemPatchEntries.js';

/** @param {string} raw @param {'json'|'nbt'} [kind] */
function source(raw,kind='json') {const budget=createComponentDecodeBudget();return createComponentDomainOps(kind,kind==='json'?parseComponentJson(raw,budget):readComponentSnbtValue(raw,budget).tag,budget);}
/** @param {unknown} components */
function item(components) {const ops=source(JSON.stringify({id:'stone',components}));return {ops,envelope:readItemStackEnvelope(ops,ops.root)};}

import { decodeRestrictedItemDataComponentPatch as decode, decodeRestrictedItemDataComponentPatchTask as task, requireDecodedRestrictedItemDataComponentPatch as requireSource, requireCompleteRestrictedItemDataComponentPatch as requireComplete, ItemDataComponentPatchOrderError } from '../src/adapters/minecraft/itemDataComponentPatch.js';

test('JSON真实条目任务按已解码map后覆盖type；add/remove双序',()=>{
  for(const components of [{writable_book_content:{pages:['r']},'!writable_book_content':{}},{'!writable_book_content':{},writable_book_content:{pages:['r']}}]) {
    const {ops,envelope}=item(components),value=decode(ops,envelope);
    assert.equal(requireComplete(value,ops),value);assert.equal(value.entries.length,1);
    assert.equal(value.entries[0].removed,Object.keys(components)[1].startsWith('!'));
    assert.ok(Object.isFrozen(value));assert.ok(Object.isFrozen(value.entries));assert.ok(value.entries.every(Object.isFrozen));
    assert.equal('status'in value,false);assert.equal(ops.budget.usage().depth,0);
  }
});

test('无值错误和有值partial后remove都产生最终移除partial，根仍失败',()=>{
  for(const book of [1,{pages:[{raw:'r',filtered:1}]}]) {
    const {ops,envelope}=item({writable_book_content:book,'!writable_book_content':{}}),program=ops.control.program();let partial;
    assert.throws(()=>program.run(program.map(()=>task(ops,envelope),value=>{partial=value;return value;})),isComponentCodecDataError);
    const value=requireSource(partial,ops);
    assert.deepEqual(value.entries,[{type:'minecraft:writable_book_content',removed:true,value:null}]);
    assert.throws(()=>requireComplete(value,ops),TypeError);assert.throws(()=>decode(ops,envelope),isComponentCodecDataError);
    assert.equal(ops.budget.usage().depth,0);
  }
});

test('数据错后未实现CODEC仍硬失败，覆盖不能跳过添加解码',()=>{
  for(const book of [1,{pages:[{raw:'r',filtered:1}]}]) {
    const {ops,envelope}=item({writable_book_content:book,damage:1,'!damage':{}});
    assert.throws(()=>decode(ops,envelope),error=>error instanceof ItemDataComponentPortError);
    assert.equal(ops.budget.usage().depth,0);
  }
});

test('空NBT沿真实Ops签发；非空NBT为能力硬阻断且三种optional不吞',()=>{
  const ops=source('{id:"stone",components:{}}','nbt'),envelope=readItemStackEnvelope(ops,ops.root);
  const value=decode(ops,envelope);assert.deepEqual(value,{entries:[]});assert.equal(requireComplete(value,ops),value);
  for(const wrapper of /** @type {const} */(['optional','lenientOptional','strictOptional'])) {
    const other=source('{id:"stone",components:{damage:1}}','nbt'),e=readItemStackEnvelope(other,other.root),program=other.control.program();
    assert.throws(()=>program.run(program[wrapper](true,()=>task(other,e))),error=>error instanceof ItemDataComponentPatchOrderError&&error.code==='itemDataComponentPatchOrderMissing');
    assert.equal(other.budget.usage().depth,0);
  }
  assert.equal(ops.budget.usage().depth,0);
});

test('拒绝跨Ops伪造与代理；任务正常返回也不冒充独立根资格',()=>{
  const {ops,envelope}=item({}),other=item({}),value=decode(ops,envelope);let touched=false;
  for(const fake of [{...envelope},new Proxy(envelope,{}),other.envelope,{get patch(){touched=true;throw new Error('getter');}}])assert.throws(()=>decode(ops,fake),TypeError);
  for(const fake of [{...value},new Proxy(value,{}),envelope])assert.throws(()=>requireComplete(fake,ops),TypeError);
  assert.throws(()=>requireSource(value,other.ops),TypeError);
  const same=createComponentDomainOps('json',ops.root,ops.budget);assert.throws(()=>requireSource(value,same),TypeError);
  const program=ops.control.program(),result=program.run(program.flatMap(()=>readItemStackEnvelopeTask(ops,ops.root),e=>task(ops,e)));
  assert.deepEqual(requireSource(result,ops),{entries:[]});assert.throws(()=>requireComplete(result,ops),TypeError);
  assert.equal(touched,false);assert.equal(ops.budget.usage().depth,0);
});

test('受限最终聚合共用预算；额度耗尽不回退且scope释放',()=>{
  const {ops,envelope}=item({'!damage':{}}),program=ops.control.program();let fallback=false;
  const run=program.withAlternative(()=>program.nested(()=>{ops.budget.reserve(ops.budget.remaining().maxNodes,0);return task(ops,envelope);}),()=>{fallback=true;return 'fallback';});
  assert.throws(()=>program.run(run),isComponentDecodeBudgetError);assert.equal(fallback,false);assert.equal(ops.budget.usage().depth,0);
});

test('添加获胜携带真实书内容；remove后无值失败和partial保留不同最终值',()=>{
  const good=item({'!writable_book_content':{},writable_book_content:{pages:['real']}});
  assert.deepEqual(decode(good.ops,good.envelope).entries[0].value,{pages:[{raw:'real',filtered:null}]});
  for(const book of [1,{pages:[{raw:'r',filtered:1}]}]) {
    const {ops,envelope}=item({'!writable_book_content':{},writable_book_content:book}),p=ops.control.program();let partial;
    assert.throws(()=>p.run(p.map(()=>task(ops,envelope),value=>{partial=value;return value;})),isComponentCodecDataError);
    const value=requireSource(partial,ops);assert.equal(value.entries.length,1);
    if(book===1)assert.deepEqual(value.entries[0],{type:'minecraft:writable_book_content',removed:true,value:null});
    else {assert.equal(value.entries[0].removed,false);assert.deepEqual(value.entries[0].value,{pages:[{raw:'r',filtered:null}]});}
    assert.throws(()=>requireComplete(value,ops),TypeError);assert.equal(ops.budget.usage().depth,0);
  }
});

test('最终聚合预占精确节点与十进制索引文本；不足1硬错且不退累计额度',()=>{
  const keys=['damage','repair_cost','max_stack_size','max_damage','unbreakable','rarity','enchantments','custom_model_data','hide_tooltip','hide_additional_tooltip','food'];
  // 0..9均一字节，索引10首次两字节；期望值独立写明，不从待测聚合usage推导。
  for(const [size,indexBytes] of [[0,0],[1,1],[2,2],[9,9],[10,10],[11,12]]) {
    const raw=JSON.stringify({id:'stone',components:Object.fromEntries(keys.slice(0,size).map(key=>['!'+key,{}]))});
    /** @param {import('../src/adapters/minecraft/componentDecodeBudget.js').ComponentBudgetOptions} [limits] */
    const prepare=(limits={})=>{const budget=createComponentDecodeBudget(limits),ops=createComponentDomainOps('json',parseComponentJson(raw,budget),budget);return {ops,envelope:readItemStackEnvelope(ops,ops.root)};};
    const base=prepare();decodeItemStackPatchEntries(base.ops,base.envelope);const previous=base.ops.budget.usage();
    // 额外nested/map各两个任务及帧=8节点，Map=1，插入=size，结果数组/引用=size+3。
    const nodes=previous.nodes+8+1+size+size+3,textBytes=previous.textBytes+7+indexBytes;
    const exact=prepare({maxNodes:nodes,maxTextBytes:textBytes});const result=decode(exact.ops,exact.envelope);
    assert.equal(requireComplete(result,exact.ops),result);assert.equal(exact.ops.budget.usage().nodes,nodes);assert.equal(exact.ops.budget.usage().textBytes,textBytes);
    for(const dimension of /** @type {const} */(['maxNodes','maxTextBytes'])) {
      const limits={maxNodes:nodes,maxTextBytes:textBytes};limits[dimension]--;
      const {ops,envelope}=prepare(limits);let fallback=false;
      /** @type {unknown} */
      let completed=undefined;
      assert.throws(()=>ops.control.withAlternative(()=>{completed=decode(ops,envelope);return completed;},()=>{fallback=true;return 'fallback';}),error=>isComponentDecodeBudgetError(error));
      assert.equal(fallback,false);assert.equal(completed,undefined);assert.throws(()=>requireComplete(completed,ops),TypeError);
      // 最后一次原子reserve失败，已分配Map及插入节点仍累计，文本不回退也不提前收费。
      assert.equal(ops.budget.usage().nodes,previous.nodes+8+1+size);
      assert.equal(ops.budget.usage().textBytes,previous.textBytes);assert.equal(ops.budget.usage().depth,0);
    }
    assert.equal(exact.ops.budget.usage().depth,0);
  }
});
