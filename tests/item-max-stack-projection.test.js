import test from 'node:test';import assert from 'node:assert/strict';import {readFileSync} from 'node:fs';import {Buffer} from 'node:buffer';
import {createComponentDecodeBudget,isComponentDecodeBudgetError} from '../src/adapters/minecraft/componentDecodeBudget.js';
import {parseComponentJson} from '../src/adapters/minecraft/componentJson.js';
import {createComponentDomainOps} from '../src/adapters/minecraft/componentDomainOps.js';
import {readComponentSnbtValue} from '../src/adapters/minecraft/componentSnbt.js';
import {readComponentWireNbt} from '../src/adapters/minecraft/wireNbt.js';
import {isComponentCodecDataError} from '../src/adapters/minecraft/componentCodecControl.js';
import {ItemDataComponentPortError} from '../src/adapters/minecraft/itemComponentDispatch.js';
import {decodeItemMaxStackProjection as decode,decodeItemMaxStackProjectionTask as task,requireItemMaxStackProjection as requireValue,requireCompleteItemMaxStackProjection as complete,ItemDefaultProjectionPortError} from '../src/adapters/minecraft/itemMaxStackProjection.js';
/** @param {string} raw @param {'json'|'nbt'} [kind] @param {import('../src/adapters/minecraft/componentDecodeBudget.js').ComponentBudgetOptions} [limits] */
function source(raw,kind='json',limits={}){const b=createComponentDecodeBudget(limits);return createComponentDomainOps(kind,kind==='json'?parseComponentJson(raw,b):readComponentSnbtValue(raw,b).tag,b);}
/** @param {ReturnType<typeof source>} ops */
function failed(ops){const p=ops.control.program();
/** @type {unknown} */
let partial;assert.throws(()=>p.run(p.map(()=>task(ops,ops.root),v=>{partial=v;return v;})),isComponentCodecDataError);assert.equal(ops.budget.usage().depth,0);assert.throws(()=>complete(partial,ops,ops.root));return partial;}

test('12官方默认与真实消费者，删除minecart仍为remove，same-default不代表全Patch空',()=>{
 for(const line of readFileSync(new URL('./fixtures/item-default-max-reference.jsonl',import.meta.url),'utf8').trim().split('\n')){const row=JSON.parse(line),ops=source(JSON.stringify(row.input)),v=decode(ops,ops.root);assert.equal(v.defaultValue,row.defaultValue);assert.equal(v.present,row.actualPresent);assert.equal(v.value,row.actualValue);assert.equal(v.maxStackSize,row.maxStackSize);assert.equal(v.patchState,row.mode==='remove'?'remove':row.mode==='override'?'override':'unchanged');assert.equal(complete(v,ops,ops.root),v);}
 const ops=source('{"id":"stone","components":{"max_stack_size":64,"writable_book_content":{"pages":["kept"]}}}');assert.equal(decode(ops,ops.root).patchState,'unchanged');
});
test('真实缺失和empty成功；存在非map无projection partial；真实emptyPatch partial才保默认',()=>{
 for(const raw of ['{"id":"stone"}','{"id":"stone","components":{}}']){const ops=source(raw);assert.equal(decode(ops,ops.root).maxStackSize,64);}
 for(const raw of ['1','null','[]','"bad"'])assert.equal(failed(source('{"id":"stone","components":'+raw+'}')),undefined);
 const ops=source('{"id":"stone","components":{"max_stack_size":100}}'),v=requireValue(failed(ops),ops,ops.root);assert.equal(v.maxStackSize,64);assert.equal(v.patchState,'unchanged');
});
test('invalid id仍执行后继hard，未知默认即使override也硬拒；三optional不吞',()=>{
 const invalid=source('{"id":"air","components":{"damage":1}}');assert.throws(()=>decode(invalid,invalid.root),ItemDataComponentPortError);assert.equal(invalid.budget.usage().depth,0);
 for(const wrapper of /** @type {const} */(['optional','lenientOptional','strictOptional'])){const ops=source('{"id":"dirt","components":{"max_stack_size":2}}'),p=ops.control.program();assert.throws(()=>p.run(p[wrapper](true,()=>task(ops,ops.root))),ItemDefaultProjectionPortError);assert.equal(ops.budget.usage().depth,0);}
 assert.equal(failed(source('{"id":"air","components":{}}')),undefined);
});
test('alias partial与无值错误均传播，后继未实现不被投影筛除',()=>{
 for(const raw of ['"max_stack_size":2,"minecraft:max_stack_size":3','"max_stack_size":100,"minecraft:max_stack_size":2','"minecraft:max_stack_size":2,"max_stack_size":100']){const ops=source('{"id":"stone","components":{'+raw+'}}');assert.equal(requireValue(failed(ops),ops,ops.root).maxStackSize,2);}
 const ops=source('{"id":"stone","components":{"max_stack_size":2,"damage":1}}');assert.throws(()=>decode(ops,ops.root),ItemDataComponentPortError);assert.equal(ops.budget.usage().depth,0);
});
test('同Ops不同input、同budget异Ops、copy和Proxy均不能交换资格；任务构造无读取与子根资格',()=>{
 const ops=source('[{"id":"stone"},{"id":"minecart"}]'),[a,b]=ops.readList(ops.root),v=decode(ops,a),other=createComponentDomainOps('json',ops.root,ops.budget);
 assert.throws(()=>requireValue(v,ops,b));assert.throws(()=>requireValue(v,other,a));assert.throws(()=>requireValue({...v},ops,a));let touched=0;assert.throws(()=>requireValue(new Proxy(v,{get(){touched++;throw Error();}}),ops,a));assert.equal(touched,0);
 const poison=new Proxy({}, {get(){touched++;throw Error();}});task(ops,poison);assert.equal(touched,0);
 const child=ops.control.program().run(task(ops,b));assert.equal(requireValue(child,ops,b).maxStackSize,1);assert.throws(()=>complete(child,ops,b));
});
test('JSON、可信SNBT和匿名wire真正消费者同义，source预算不重置',()=>{
 const snbt=source('{id:"stone",components:{max_stack_size:2}}','nbt');assert.equal(decode(snbt,snbt.root).maxStackSize,2);
 const budget=createComponentDecodeBudget(),bytes=Buffer.from('0a0800026964000573746f6e650a000a636f6d706f6e656e747301000e6d61785f737461636b5f73697a65020000','hex'),ops=createComponentDomainOps('nbt',readComponentWireNbt(bytes,budget),budget);assert.equal(decode(ops,ops.root).maxStackSize,2);assert.equal(budget.usage().depth,0);
});
test('投影最终分配精确预算差1，失败无退款无资格且alternative与optional不吞',()=>{
 // JSON {id:stone} 源10/48，规范id1/15，任务/record20/0；结果及来源12/81。
 // 结果七字段名62，来源三字段名10，unchanged9，共81；总43节点144字节。
 for(const less of ['none','nodes','text']){const ops=source('{"id":"stone"}','json',{maxNodes:43-(less==='nodes'?1:0),maxTextBytes:144-(less==='text'?1:0)});let fallback=false;
/** @type {unknown} */
let result;
  const run=()=>{result=decode(ops,ops.root);return result;};
  if(less==='none'){run();assert.equal(complete(result,ops,ops.root).maxStackSize,64);assert.equal(ops.budget.usage().nodes,43);assert.equal(ops.budget.usage().textBytes,144);}
  else {assert.throws(()=>ops.control.withAlternative(run,()=>{fallback=true;return null;}),isComponentDecodeBudgetError);assert.equal(result,undefined);assert.equal(ops.budget.usage().nodes,31);assert.equal(ops.budget.usage().textBytes,63);assert.throws(()=>complete(result,ops,ops.root));}
  assert.equal(fallback,false);assert.equal(ops.budget.usage().depth,0);
 }
 for(const wrapper of /** @type {const} */(['optional','lenientOptional','strictOptional'])){const ops=source('{"id":"stone"}'),p=ops.control.program(),job=task(ops,ops.root);ops.budget.reserve(ops.budget.remaining().maxNodes,0);assert.throws(()=>p.run(p[wrapper](true,()=>job)),isComponentDecodeBudgetError);assert.equal(ops.budget.usage().depth,0);}
});
