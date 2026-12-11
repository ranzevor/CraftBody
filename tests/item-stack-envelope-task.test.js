import test from 'node:test';
import assert from 'node:assert/strict';
import { createComponentDecodeBudget, isComponentDecodeBudgetError } from '../src/adapters/minecraft/componentDecodeBudget.js';
import { parseComponentJson } from '../src/adapters/minecraft/componentJson.js';
import { readComponentSnbtValue } from '../src/adapters/minecraft/componentSnbt.js';
import { createComponentDomainOps } from '../src/adapters/minecraft/componentDomainOps.js';
import { readItemStackEnvelope, readItemStackEnvelopeTask, requireItemStackEnvelope } from '../src/adapters/minecraft/itemStackEnvelope.js';
import { decodeComponentTask, requireComponentDomain } from '../src/adapters/minecraft/componentDomain.js';
import { decodeComponentHoverEvent } from '../src/adapters/minecraft/componentHover.js';
import { isComponentCodecDataError } from '../src/adapters/minecraft/componentCodecControl.js';

/** @param {string} raw @param {'json'|'nbt'} [kind] */
function source(raw,kind='json') {
  const budget=createComponentDecodeBudget();
  const root=kind==='json'?parseComponentJson(raw,budget):readComponentSnbtValue(raw,budget).tag;
  return createComponentDomainOps(kind,root,budget);
}

test('任务延迟读取物品输入，拒绝非法variant发生在任务建立时',()=>{
  const ops=source('{"id":"air"}');
  const task=readItemStackEnvelopeTask(ops,ops.root);
  assert.equal(Object.isFrozen(task),true);
  assert.equal(ops.budget.usage().depth,0);
  assert.throws(()=>ops.control.program().run(task),isComponentCodecDataError);
  assert.equal(ops.budget.usage().depth,0);
  assert.throws(()=>readItemStackEnvelopeTask(ops,ops.root,/** @type {any} */('strict')),TypeError);
});

test('JSON及NBT任务与原公开入口保持FULL和SINGLE数据结果',()=>{
  for(const kind of /** @type {const} */(['json','nbt'])) {
    for(const variant of /** @type {const} */(['full','single'])) {
      const raw=kind==='json'?'{"id":"stone","count":99,"components":{"!damage":{}}}':'{id:"stone",count:99,components:{"!damage":{}}}';
      const first=source(raw,kind),second=source(raw,kind);
      const actual=requireItemStackEnvelope(first.control.program().run(readItemStackEnvelopeTask(first,first.root,variant)),first);
      assert.deepEqual(actual,readItemStackEnvelope(second,second.root,variant));
      assert.equal(first.budget.usage().depth,0);
    }
  }
  const ops=source('"stone"');
  assert.equal(requireItemStackEnvelope(ops.control.program().run(readItemStackEnvelopeTask(ops,ops.root,'simple')),ops).count,1);
});

test('同预算程序消费真实custom_name组件，原载荷不复制也不重建解析预算',()=>{
  for(const kind of /** @type {const} */(['json','nbt'])) {
    const raw=kind==='json'?'{"id":"stone","components":{"custom_name":{"text":"nested","extra":[{"text":"child"}]}}}':'{id:"stone",components:{custom_name:{text:"nested",extra:[{text:"child"}]}}}';
    const ops=source(raw,kind),program=ops.control.program();
    const value=program.run(program.flatMap(()=>readItemStackEnvelopeTask(ops,ops.root),rawEnvelope=>{
      const envelope=requireItemStackEnvelope(rawEnvelope,ops);
      return decodeComponentTask(ops,envelope.patch.entries[0].payload);
    }));
    const component=requireComponentDomain(value,ops.budget);
    assert.deepEqual(component.contents,{type:'text',text:'nested'});
    assert.deepEqual(component.siblings[0].contents,{type:'text',text:'child'});
    assert.equal(ops.budget.usage().depth,0);
  }
});

test('组件数据失败保留失败状态，后继纯映射不把它发布为完整结果',()=>{
  const ops=source('{"id":"stone","components":{"custom_name":{}}}'),program=ops.control.program();
  let published=false;
  const task=program.flatMap(()=>readItemStackEnvelopeTask(ops,ops.root),rawEnvelope=>{
    const envelope=requireItemStackEnvelope(rawEnvelope,ops);
    return program.map(()=>decodeComponentTask(ops,envelope.patch.entries[0].payload),component=>{published=true;return component;});
  });
  assert.throws(()=>program.run(task),isComponentCodecDataError);
  assert.equal(published,false);
  assert.equal(ops.budget.usage().depth,0);
});

test('任务拒绝跨预算、复制和代理，在共享预算耗尽时释放父递归scope',()=>{
  const ops=source('{"id":"stone"}'),other=source('{"id":"stone"}'),program=ops.control.program();
  const task=readItemStackEnvelopeTask(ops,ops.root);
  assert.throws(()=>other.control.program().run(task));
  assert.throws(()=>program.run({...task}));
  assert.throws(()=>program.run(new Proxy(task,{})));
  const exhausted=program.nested(()=>{
    ops.budget.reserve(ops.budget.remaining().maxNodes,0);
    return readItemStackEnvelopeTask(ops,ops.root);
  });
  assert.throws(()=>program.run(exhausted),isComponentDecodeBudgetError);
  assert.equal(ops.budget.usage().depth,0);
});

test('组件后继硬故障不被物品count默认或程序alternative吞掉',()=>{
  const ops=source('{"id":"stone","count":0}'),program=ops.control.program(),failure=new Error('consumer failure');
  let fallback=false;
  const task=program.withAlternative(()=>program.flatMap(()=>readItemStackEnvelopeTask(ops,ops.root),envelope=>{
    assert.equal(requireItemStackEnvelope(envelope,ops).count,1);throw failure;
  }),()=>{fallback=true;return 'fallback';});
  assert.throws(()=>program.run(task),error=>error===failure);
  assert.equal(fallback,false);
  assert.equal(ops.budget.usage().depth,0);
});

test('结构任务不替代未知原型的show_item真实默认',()=>{
  const ops=source('{"action":"show_item","contents":{"id":"dirt"}}');
  assert.throws(()=>decodeComponentHoverEvent(ops,ops.root),error=>
    Boolean(error&&typeof error==='object'&&'code' in error&&error.code==='itemDefaultProjectionMissing'));
  assert.equal(ops.budget.usage().depth,0);
});

test('严格components失败的真实partial可参与组合，但根任务仍失败',()=>{
  const ops=source('{"id":"stone","components":[]}'),program=ops.control.program();
  /** @type {unknown} */let partial;
  const task=program.map(()=>readItemStackEnvelopeTask(ops,ops.root),value=>{
    partial=requireItemStackEnvelope(value,ops);return value;
  });
  assert.throws(()=>program.run(task),isComponentCodecDataError);
  const envelope=requireItemStackEnvelope(partial,ops);
  assert.equal(envelope.id,'minecraft:stone');
  assert.deepEqual(envelope.patch.entries,[]);
  assert.equal(ops.budget.usage().depth,0);
});
