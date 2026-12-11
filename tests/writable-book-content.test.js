import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createComponentDecodeBudget, isComponentDecodeBudgetError } from '../src/adapters/minecraft/componentDecodeBudget.js';
import { parseComponentJson } from '../src/adapters/minecraft/componentJson.js';
import { readComponentSnbtValue } from '../src/adapters/minecraft/componentSnbt.js';
import { createComponentDomainOps } from '../src/adapters/minecraft/componentDomainOps.js';
import { isComponentCodecDataError } from '../src/adapters/minecraft/componentCodecControl.js';
import { readItemStackEnvelopeTask, requireItemStackEnvelope } from '../src/adapters/minecraft/itemStackEnvelope.js';
import { decodeWritableBookContent, decodeWritableBookContentTask, requireWritableBookContent } from '../src/adapters/minecraft/writableBookContent.js';
import { decodeComponentHoverEvent } from '../src/adapters/minecraft/componentHover.js';

/** @param {string} raw @param {'json'|'nbt'} [kind] */
function source(raw,kind='json') {
  const budget=createComponentDecodeBudget();
  const root=kind==='json'?parseComponentJson(raw,budget):readComponentSnbtValue(raw,budget).tag;
  return createComponentDomainOps(kind,root,budget);
}
/** @param {unknown} value */
function decode(value) {const ops=source(JSON.stringify(value));return decodeWritableBookContent(ops,ops.root);}

test('逐项消费9份官方WritableBookContent固定参考，成功内容与失败类别对齐',()=>{
  const base=new URL('../research/protocol/reference/',import.meta.url);
  const inputs=readFileSync(new URL('item-recursive-java-1.21.1-inputs.json',base));
  const results=readFileSync(new URL('item-recursive-java-1.21.1-results.jsonl',base));
  const expected=results.toString().trim().split('\n').map(line=>JSON.parse(line));
  const rows=JSON.parse(inputs.toString()).filter((/** @type {any} */row)=>row.codec==='writable');
  assert.equal(rows.length,9);
  for(const row of rows) {
    const official=expected.find(entry=>entry.name===row.name),ops=source(row.input);
    if(official.success) {
      const book=decodeWritableBookContent(ops,ops.root);
      assert.deepEqual(book.pages,(official.encoded.pages??[]).map((/** @type {any} */page)=>({raw:page.raw,filtered:page.filtered??null})),row.name);
    } else assert.throws(()=>decodeWritableBookContent(ops,ops.root),isComponentCodecDataError,row.name);
    assert.equal(ops.budget.usage().depth,0,row.name);
  }
});

test('pages缺省为空；现代记录优先，空filtered保留；领域记录和列表冻结',()=>{
  assert.deepEqual(decode({}),{pages:[]});
  assert.deepEqual(decode({pages:null}),{pages:[]});
  assert.deepEqual(decode({pages:[{raw:'r',filtered:null}]}),{pages:[{raw:'r',filtered:null}]});
  const value=decode({pages:['simple',{raw:'raw',filtered:''},{raw:'raw'}]});
  assert.deepEqual(value,{pages:[{raw:'simple',filtered:null},{raw:'raw',filtered:''},{raw:'raw',filtered:null}]});
  assert.ok(Object.isFrozen(value));assert.ok(Object.isFrozen(value.pages));
  assert.ok(value.pages.every(Object.isFrozen));
});

test('页数与UTF-16边界同时约束raw及filtered，不能以码点数放宽',()=>{
  for(const field of ['raw','filtered']) {
    assert.equal(decode({pages:[{raw:'ok',[field]:'😀'.repeat(512)}]}).pages.length,1);
    assert.throws(()=>decode({pages:[{raw:'ok',[field]:'😀'.repeat(512)+'x'}]}),isComponentCodecDataError);
  }
  assert.equal(decode({pages:Array(100).fill('')}).pages.length,100);
  assert.throws(()=>decode({pages:Array(101).fill('')}),isComponentCodecDataError);
});

test('畸形pages、raw、filtered不能被缺省或简单值alternative救成成功',()=>{
  for(const value of [null,[],1,'book',{pages:{}},{pages:[null]},{pages:[{}]},
    {pages:[{filtered:'ok'}]},{pages:[{raw:1,filtered:'ok'}]},
    {pages:[{raw:'ok',filtered:1}]},{pages:[{raw:'ok',filtered:{}}]}])
    assert.throws(()=>decode(value),isComponentCodecDataError);
});

test('NBT使用同一持久化CODEC，数值tag不会变成文本',()=>{
  const ops=source('{pages:[{raw:"hello",filtered:""},{raw:"next"}]}','nbt');
  assert.deepEqual(decodeWritableBookContent(ops,ops.root),{pages:[{raw:'hello',filtered:''},{raw:'next',filtered:null}]});
  for(const raw of ['{pages:1}','{pages:[{raw:"ok",filtered:1}]}']) {
    const bad=source(raw,'nbt');assert.throws(()=>decodeWritableBookContent(bad,bad.root),isComponentCodecDataError);
    assert.equal(bad.budget.usage().depth,0);
  }
});

test('真实envelope载荷在同预算显式程序交给书组件CODEC，JSON/NBT均可组合',()=>{
  for(const kind of /** @type {const} */(['json','nbt'])) {
    const raw=kind==='json'?'{"id":"writable_book","count":0,"components":{"writable_book_content":{"pages":["hello"]}}}':
      '{id:"writable_book",count:0,components:{writable_book_content:{pages:["hello"]}}}';
    const ops=source(raw,kind),program=ops.control.program();
    const task=program.flatMap(()=>readItemStackEnvelopeTask(ops,ops.root),value=>{
      const envelope=requireItemStackEnvelope(value,ops);assert.equal(envelope.count,1);
      const entry=envelope.patch.entries[0];assert.equal(entry.type,'minecraft:writable_book_content');
      return decodeWritableBookContentTask(ops,entry.payload);
    });
    const book=requireWritableBookContent(program.run(task),ops);
    assert.deepEqual(book.pages,[{raw:'hello',filtered:null}]);assert.equal(ops.budget.usage().depth,0);
  }
});

test('严格失败partial维持失败，不能被map或外层物品count缺省发布成成功',()=>{
  const ops=source('{"id":"writable_book","count":0,"components":{"writable_book_content":{"pages":[{"raw":"r","filtered":3}]}}}');
  const program=ops.control.program();let partial;
  const task=program.flatMap(()=>readItemStackEnvelopeTask(ops,ops.root),value=>{
    const envelope=requireItemStackEnvelope(value,ops);
    return program.map(()=>decodeWritableBookContentTask(ops,envelope.patch.entries[0].payload),book=>{partial=book;return book;});
  });
  assert.throws(()=>program.run(task),isComponentCodecDataError);
  assert.deepEqual(requireWritableBookContent(partial,ops).pages,[{raw:'r',filtered:null}]);
  assert.equal(ops.budget.usage().depth,0);
});

test('任务延迟读取，拒绝伪造、代理及跨Ops领域值和跨预算任务',()=>{
  const ops=source('{}'),other=source('{}'),task=decodeWritableBookContentTask(ops,ops.root);
  assert.ok(Object.isFrozen(task));assert.equal(ops.budget.usage().depth,0);
  const value=ops.control.program().run(task);
  for(const invalid of [{...value},new Proxy(value,{}),{}])assert.throws(()=>requireWritableBookContent(invalid,ops),TypeError);
  const sameBudget=createComponentDomainOps('json',ops.root,ops.budget);
  assert.throws(()=>requireWritableBookContent(value,sameBudget),TypeError);
  assert.throws(()=>requireWritableBookContent(value,other),TypeError);
  assert.throws(()=>other.control.program().run(task));
  const bad=source('3'),delayed=decodeWritableBookContentTask(bad,bad.root);
  assert.throws(()=>bad.control.program().run(delayed),isComponentCodecDataError);
});

test('预算耗尽及后继硬错误不被alternative吞掉，scope始终释放',()=>{
  const ops=source('{"pages":["hello"]}'),program=ops.control.program();let fallback=false;
  const task=program.withAlternative(()=>program.nested(()=>{
    ops.budget.reserve(ops.budget.remaining().maxNodes,0);
    return decodeWritableBookContentTask(ops,ops.root);
  }),()=>{fallback=true;return 'fallback';});
  assert.throws(()=>program.run(task),isComponentDecodeBudgetError);
  assert.equal(fallback,false);assert.equal(ops.budget.usage().depth,0);
  const normal=source('{}'),control=normal.control.program(),hard=new Error('downstream');
  assert.throws(()=>control.run(control.withAlternative(()=>control.map(()=>decodeWritableBookContentTask(normal,normal.root),()=>{throw hard;}),()=>{fallback=true;})),error=>error===hard);
  assert.equal(fallback,false);assert.equal(normal.budget.usage().depth,0);
});

test('真实书组件仍不替代完整ItemStack、默认组件或show_item端口',()=>{
  const ops=source('{"action":"show_item","contents":{"id":"writable_book","components":{"writable_book_content":{}}}}');
  assert.throws(()=>decodeComponentHoverEvent(ops,ops.root),error=>Boolean(error&&typeof error==='object'&&'code'in error&&error.code==='itemDefaultProjectionMissing'));
});
