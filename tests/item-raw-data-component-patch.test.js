import test from 'node:test';
import assert from 'node:assert/strict';
import {createComponentDecodeBudget,isComponentDecodeBudgetError} from '../src/adapters/minecraft/componentDecodeBudget.js';
import {parseComponentJson} from '../src/adapters/minecraft/componentJson.js';
import {readComponentSnbtValue} from '../src/adapters/minecraft/componentSnbt.js';
import {createComponentDomainOps} from '../src/adapters/minecraft/componentDomainOps.js';
import {isComponentCodecDataError} from '../src/adapters/minecraft/componentCodecControl.js';
import {ItemDataComponentPortError} from '../src/adapters/minecraft/itemComponentDispatch.js';
import {ComponentNbtEncounterError} from '../src/adapters/minecraft/componentNbtEncounter.js';
import {decodeRawItemDataComponentPatch as decode,decodeRawItemDataComponentPatchTask as task,requireRawItemDataComponentPatch as requireSource,requireCompleteRawItemDataComponentPatch as requireComplete} from '../src/adapters/minecraft/itemRawDataComponentPatch.js';
/** @param {string} raw @param {'json'|'nbt'} [kind] */
function source(raw,kind='json'){const budget=createComponentDecodeBudget();return createComponentDomainOps(kind,kind==='json'?parseComponentJson(raw,budget):readComponentSnbtValue(raw,budget).tag,budget);}
/** @param {string} raw */
function failed(raw){const ops=source(raw),p=ops.control.program();let partial;/** @type {unknown} */let error;
  try{p.run(p.map(()=>task(ops,ops.root),value=>{partial=value;return value;}));assert.fail('expected data failure');}catch(e){assert.ok(isComponentCodecDataError(e));error=e;}
  const value=requireSource(partial,ops);assert.throws(()=>requireComplete(value,ops),TypeError);assert.equal(ops.budget.usage().depth,0);
  return {value,message:/** @type {Error} */(error).message};}
/** @param {string} raw */
function book(raw){return {pages:[{raw,filtered:null}]};}

test('raw JSON真实分派：不同alias值和反序首有值保留，根失败partial不获资格',()=>{
  for(const [first,last] of [['first','last'],['last','first']]) {
    const result=failed(JSON.stringify({writable_book_content:{pages:[first]},'minecraft:writable_book_content':{pages:[last]}}));
    assert.deepEqual(result.value.entries[0].value,book(first));assert.equal(result.value.entries.length,1);
  }
});

test('四个新增官方JSON差分：无值前后/partial后无值/remove无值前',()=>{
  for(const raw of ['{"writable_book_content":1,"minecraft:writable_book_content":{"pages":["later"]}}','{"minecraft:writable_book_content":{"pages":["later"]},"writable_book_content":1}'])
    assert.deepEqual(failed(raw).value.entries[0].value,book('later'));
  assert.deepEqual(failed('{"writable_book_content":{"pages":[{"raw":"r","filtered":3}]},"minecraft:writable_book_content":1}').value.entries[0].value,book('r'));
  assert.deepEqual(failed('{"!damage":1,"!minecraft:damage":{}}').value.entries,[{type:'minecraft:damage',removed:true,value:null}]);
});

test('重复partial丢本项错误但保旧；保留真正书内容',()=>{
  const duplicate=failed('{"writable_book_content":{"pages":["good"]},"minecraft:writable_book_content":{"pages":["other"]}}');
  const reverse=failed('{"writable_book_content":{"pages":["good"]},"minecraft:writable_book_content":{"pages":[{"raw":"bad","filtered":3}]}}');
  assert.equal(reverse.message,duplicate.message);assert.deepEqual(reverse.value.entries[0].value,book('good'));
  const both=failed('{"writable_book_content":{"pages":[{"raw":"old","filtered":3}]},"minecraft:writable_book_content":{"pages":[{"raw":"new","filtered":4}]}}');
  const firstOnly=failed('{"writable_book_content":{"pages":[{"raw":"old","filtered":3}]},"minecraft:writable_book_content":{"pages":["good"]}}');
  assert.equal(both.message,firstOnly.message);assert.notEqual(both.message,duplicate.message);assert.deepEqual(both.value.entries[0].value,book('old'));
});

test('raw同名先解析折叠与normalized alias不同；!分键后按type双序覆盖',()=>{
  const repeated=source('{"writable_book_content":{"pages":["old"]},"writable_book_content":{"pages":["new"]}}');
  const value=decode(repeated,repeated.root);assert.equal(requireComplete(value,repeated),value);assert.deepEqual(value.entries[0].value,book('new'));
  for(const [raw,removed] of [['{"writable_book_content":{"pages":["r"]},"!writable_book_content":{}}',true],['{"!writable_book_content":{},"writable_book_content":{"pages":["r"]}}',false]]) {
    const ops=source(/** @type {string} */(raw)),result=decode(ops,ops.root);assert.equal(result.entries.length,1);assert.equal(result.entries[0].removed,removed);
    if(!removed)assert.deepEqual(result.entries[0].value,book('r'));assert.equal(ops.budget.usage().depth,0);
  }
});

test('未知key保留双错partial并继续；后继缺失CODEC硬错不能被alias或optional掩盖',()=>{
  const unknown=failed('{"unknown":1,"!damage":{}}');assert.deepEqual(unknown.value.entries,[{type:'minecraft:damage',removed:true,value:null}]);
  const parts=unknown.message.split('; ');assert.equal(parts.length,2);assert.equal(parts[0],parts[1]);
  for(const wrapper of /** @type {const} */(['optional','lenientOptional','strictOptional'])) {
    const ops=source('{"writable_book_content":1,"damage":1,"!damage":{}}'),p=ops.control.program();
    assert.throws(()=>p.run(p[wrapper](true,()=>task(ops,ops.root))),e=>e instanceof ItemDataComponentPortError);assert.equal(ops.budget.usage().depth,0);
  }
});

test('NBT空map实际签发，非空源序端口硬拒绝；来源与任务结果不可伪造资格',()=>{
  const empty=source('{}','nbt'),result=decode(empty,empty.root);assert.equal(requireComplete(result,empty),result);
  const nbt=createComponentDomainOps('nbt',{type:'compound',value:{'!damage':{type:'compound',value:{}}}},createComponentDecodeBudget());assert.throws(()=>decode(nbt,nbt.root),e=>e instanceof ComponentNbtEncounterError);
  const ops=source('{}'),other=source('{}'),value=decode(ops,ops.root),p=ops.control.program();
  for(const fake of [{...value},new Proxy(value,{}),Object.freeze({entries:Object.freeze([])})])assert.throws(()=>requireSource(fake,ops),TypeError);
  assert.throws(()=>requireSource(value,other),TypeError);assert.throws(()=>decode(ops,other.root));
  const same=createComponentDomainOps('json',ops.root,ops.budget);assert.throws(()=>requireSource(value,same),TypeError);
  const taskResult=p.run(task(ops,ops.root));assert.throws(()=>requireComplete(taskResult,ops),TypeError);
  for(const item of [ops,nbt,empty])assert.equal(item.budget.usage().depth,0);
});

test('raw与最终type聚合沿同预算；耗尽硬错不回退且深度归零',()=>{
  const ops=source('{"!damage":{}}'),p=ops.control.program();let fallback=false;
  ops.budget.reserve(ops.budget.remaining().maxNodes,0);
  assert.throws(()=>ops.control.withAlternative(()=>p.run(task(ops,ops.root)),()=>{fallback=true;return 1;}),isComponentDecodeBudgetError);
  assert.equal(fallback,false);assert.equal(ops.budget.usage().depth,0);
});
