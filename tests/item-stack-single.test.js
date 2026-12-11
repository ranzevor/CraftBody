import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Buffer } from 'node:buffer';
import { createComponentDecodeBudget, isComponentDecodeBudgetError } from '../src/adapters/minecraft/componentDecodeBudget.js';
import { parseComponentJson } from '../src/adapters/minecraft/componentJson.js';
import { ComponentJsonNumberError } from '../src/adapters/minecraft/componentJsonOps.js';
import { createComponentDomainOps } from '../src/adapters/minecraft/componentDomainOps.js';
import { readComponentSnbtValue } from '../src/adapters/minecraft/componentSnbt.js';
import { readComponentWireNbt } from '../src/adapters/minecraft/wireNbt.js';
import { isComponentCodecDataError } from '../src/adapters/minecraft/componentCodecControl.js';
import { decodeBoundedItemStack as decode, decodeBoundedItemStackTask as task, requireBoundedItemStack as requireValue, requireCompleteBoundedItemStack as complete } from '../src/adapters/minecraft/itemStackDomain.js';
import { requireChargedProjectiles } from '../src/adapters/minecraft/chargedProjectiles.js';
import { ItemDataComponentPortError } from '../src/adapters/minecraft/itemComponentDispatch.js';
import { ItemDefaultProjectionPortError } from '../src/adapters/minecraft/itemMaxStackProjection.js';
import { requireComponentDomain, requireCompleteComponentDomain } from '../src/adapters/minecraft/componentDomain.js';

/** @typedef {import('../src/adapters/minecraft/itemStackDomain.js').BoundedItemStack} ItemStack */
/** @param {string} raw @param {'json'|'nbt'} [kind] @param {import('../src/adapters/minecraft/componentDecodeBudget.js').ComponentBudgetOptions} [limits] */
function source(raw,kind='json',limits={}) {
  const budget=createComponentDecodeBudget(limits);
  return createComponentDomainOps(kind,kind==='json'?parseComponentJson(raw,budget):readComponentSnbtValue(raw,budget).tag,budget);
}
/** @param {ItemStack} item @param {string} name */
function component(item,name) {return item.components.find(entry=>entry.type==='minecraft:'+name)?.value;}
/** @param {ReturnType<typeof source>} ops */
function partial(ops) {
  const program=ops.control.program();
  /** @type {unknown} */let value;
  assert.throws(()=>program.run(program.map(()=>task(ops,ops.root,'single'),result=>{value=result;return result;})),isComponentCodecDataError);
  assert.throws(()=>complete(value,ops,ops.root,'single'),TypeError);assert.equal(ops.budget.usage().depth,0);
  return value;
}

test('7项既有官方SINGLE count参考实际合成六默认；bundle异常仍标为未接入',()=>{
  const base=new URL('../research/protocol/reference/',import.meta.url);
  const inputs=readFileSync(new URL('item-recursive-java-1.21.1-inputs.json',base)),results=readFileSync(new URL('item-recursive-java-1.21.1-results.jsonl',base));
  const rows=JSON.parse(inputs.toString()).filter((/** @type {any} */row)=>row.codec==='singleItem'),expected=results.toString().trim().split('\n').map(line=>JSON.parse(line));
  assert.equal(rows.length,8);let successes=0;
  for(const row of rows) {
    const official=expected.find(value=>value.name===row.name),ops=source(row.input);
    if(official.success) {
      const value=decode(ops,ops.root,'single');successes++;
      assert.equal(value.id,official.encoded.id,row.name);assert.equal(value.count,1,row.name);
      assert.equal(value.components.length,6);assert.equal(component(value,'max_stack_size'),64);assert.deepEqual(value.patch,[]);
      assert.equal(complete(value,ops,ops.root,'single'),value);
    } else {
      assert.equal(official.thrown,'java.lang.ArithmeticException');
      // 缺失Bundle CODEC是接线硬错，不冒充已复现官方构造异常。
      assert.throws(()=>decode(ops,ops.root,'single'),ItemDataComponentPortError);
    }
    assert.equal(ops.budget.usage().depth,0);
  }
  assert.equal(successes,7);
});

test('三原型SINGLE沿JSON/SNBT合成真实默认和净Patch，移除与同值覆盖规则保留',()=>{
  for(const kind of /** @type {const} */(['json','nbt']))for(const [id,max] of /** @type {const} */([['stone',64],['ender_pearl',16],['minecart',1]])) {
    const ops=source(JSON.stringify({id,count:99,components:{max_stack_size:max,'!damage':{},writable_book_content:{}}}),kind),value=decode(ops,ops.root,'single');
    assert.equal(value.count,1);assert.equal(component(value,'max_stack_size'),max);assert.equal(value.components.length,7);
    assert.deepEqual(value.patch.map(entry=>entry.type),['minecraft:writable_book_content']);
    assert.deepEqual(component(value,'writable_book_content'),{pages:[]});assert.ok(Object.isFrozen(value));assert.ok(Object.isFrozen(value.components));assert.ok(Object.isFrozen(value.patch));
  }
  const removed=source('{"id":"minecart","count":99,"components":{"!max_stack_size":{}}}'),value=decode(removed,removed.root,'single');
  assert.equal(value.count,1);assert.equal(component(value,'max_stack_size'),undefined);
  assert.deepEqual(value.patch,[{type:'minecraft:max_stack_size',removed:true,value:null}]);
});

test('可信匿名wire NBT的SINGLE固定count1且实际消费max Patch，原字节可独立改动',()=>{
  const bytes=Buffer.from('0a0800026964000573746f6e65030005636f756e74000000630a000a636f6d706f6e656e747303000e6d61785f737461636b5f73697a65000000020000','hex');
  const budget=createComponentDecodeBudget(),ops=createComponentDomainOps('nbt',readComponentWireNbt(bytes,budget),budget);
  const value=decode(ops,ops.root,'single');bytes.fill(0);
  assert.equal(value.id,'minecraft:stone');assert.equal(value.count,1);assert.equal(component(value,'max_stack_size'),2);
  assert.deepEqual(value.patch,[{type:'minecraft:max_stack_size',removed:false,value:2}]);assert.equal(budget.usage().depth,0);
});

test('SINGLE不执行count数值转换；同一极端词素的FULL仍传播Java数值硬错',()=>{
  const raw='{"id":"stone","count":1e2147483649}';
  const single=source(raw);assert.equal(decode(single,single.root,'single').count,1);
  const full=source(raw);assert.throws(()=>decode(full,full.root),ComponentJsonNumberError);
  assert.equal(single.budget.usage().depth,0);assert.equal(full.budget.usage().depth,0);
});

test('未参与字段解码的count仍承担源语法、全树大小和源深度校验',()=>{
  const plain=source('{"id":"stone"}'),large=source('{"id":"stone","count":"'+ 'x'.repeat(400)+'"}');
  assert.ok(large.budget.usage().nodes>plain.budget.usage().nodes);assert.ok(large.budget.usage().textBytes>plain.budget.usage().textBytes);
  assert.equal(decode(large,large.root,'single').count,1);
  assert.throws(()=>source('{"id":"stone","count":"'+'x'.repeat(400)+'"}','json',{maxTextBytes:100}),isComponentDecodeBudgetError);
  assert.throws(()=>source('{"id":"stone","count":[[[[1]]]]}','json',{maxDepth:2}),isComponentDecodeBudgetError);
  assert.throws(()=>source('{"id":"stone","count":[}'));
});

test('SINGLE保id必需与非空气规则，没有SIMPLE回退，字段失败仍继续后继真实CODEC',()=>{
  for(const raw of ['{}','"stone"','1','{"id":"air"}','{"id":"missing_item"}']) {
    const ops=source(raw);assert.equal(partial(ops),undefined);
  }
  const next=source('{"id":"air","count":1e2147483649,"components":{"damage":1}}');
  assert.throws(()=>decode(next,next.root,'single'),ItemDataComponentPortError);assert.equal(next.budget.usage().depth,0);
  const unknown=source('{"id":"dirt","components":{"max_stack_size":1}}');
  assert.throws(()=>decode(unknown,unknown.root,'single'),ItemDefaultProjectionPortError);
});

test('SINGLE components数据错误保真实默认栈partial和alias先值，不能签独立根成功',()=>{
  for(const kind of /** @type {const} */(['json','nbt'])) {
    const ops=source('{"id":"ender_pearl","count":99,"components":1}',kind),value=requireValue(partial(ops),ops,ops.root,'single');
    assert.equal(value.count,1);assert.equal(component(value,'max_stack_size'),16);assert.deepEqual(value.patch,[]);
    assert.throws(()=>requireValue(value,ops,ops.root,'full'),TypeError);
  }
  const alias=source('{"id":"stone","count":99,"components":{"max_stack_size":3,"minecraft:max_stack_size":4}}');
  const value=requireValue(partial(alias),alias,alias.root,'single');assert.equal(value.count,1);assert.equal(component(value,'max_stack_size'),3);
  assert.deepEqual(value.patch,[{type:'minecraft:max_stack_size',removed:false,value:3}]);
});

test('SINGLE能力与默认构造硬错不被optional或alternative吞掉',()=>{
  for(const raw of ['{"id":"stone","components":{"max_stack_size":100,"damage":1}}','{"id":"dirt"}'])for(const wrapper of /** @type {const} */(['optional','lenientOptional','strictOptional','withAlternative'])) {
    const ops=source(raw),program=ops.control.program();let fallback=false;
    const work=wrapper==='withAlternative'?program.withAlternative(()=>task(ops,ops.root,'single'),()=>{fallback=true;return 1;}):program[wrapper](true,()=>task(ops,ops.root,'single'));
    assert.throws(()=>program.run(work),raw.includes('damage')?ItemDataComponentPortError:ItemDefaultProjectionPortError);
    assert.equal(fallback,false);assert.equal(ops.budget.usage().depth,0);
  }
});

test('SINGLE来源绑定精确Ops/input/variant；复制、Proxy及其他variant不能借根资格',()=>{
  const ops=source('[{"id":"stone","count":1},{"id":"stone","count":1},"stone"]'),[a,b,simple]=ops.readList(ops.root);
  const value=decode(ops,a,'single'),same=createComponentDomainOps('json',ops.root,ops.budget);let touched=0;
  for(const variant of /** @type {const} */(['full','strict','simple']))assert.throws(()=>requireValue(value,ops,a,variant),TypeError);
  for(const variant of /** @type {const} */(['full','strict']))assert.throws(()=>requireValue(decode(ops,a,variant),ops,a,'single'),TypeError);
  assert.throws(()=>requireValue(decode(ops,simple,'simple'),ops,simple,'single'),TypeError);
  assert.throws(()=>requireValue(value,ops,b,'single'),TypeError);assert.throws(()=>requireValue(value,same,a,'single'),TypeError);
  for(const fake of [{...value},Object.freeze({...value}),new Proxy(value,{get(){touched++;throw new Error('get');},ownKeys(){touched++;throw new Error('keys');}})])assert.throws(()=>complete(fake,ops,a,'single'),TypeError);
  assert.equal(touched,0);assert.equal(complete(value,ops,a,'single'),value);
});

test('SINGLE任务延迟读源，同预算组合成功不取得同步根资格且不能转移预算',()=>{
  const ops=source('1'),before=ops.budget.usage(),job=task(ops,ops.root,'single'),after=ops.budget.usage();
  assert.equal(after.nodes-before.nodes,1);assert.equal(after.textBytes,before.textBytes);assert.equal(after.depth,0);
  assert.throws(()=>ops.control.program().run(job),isComponentCodecDataError);
  const valid=source('{"id":"stone"}'),program=valid.control.program(),value=program.run(task(valid,valid.root,'single'));
  assert.equal(requireValue(value,valid,valid.root,'single').count,1);assert.throws(()=>complete(value,valid,valid.root,'single'),TypeError);
  const other=source('{"id":"stone"}');assert.throws(()=>other.control.program().run(task(valid,valid.root,'single')),isComponentDecodeBudgetError);
});

test('SINGLE→charged及custom_name→show_item的内层仍为FULL，不传播SINGLE数量或完成资格',()=>{
  const name=JSON.stringify({text:'single',hoverEvent:{action:'show_item',contents:{id:'ender_pearl',count:65}}});
  const ops=source(JSON.stringify({id:'minecart',count:99,components:{charged_projectiles:[{id:'stone',count:99}],custom_name:name}}));
  const value=decode(ops,ops.root,'single'),projectiles=requireChargedProjectiles(component(value,'charged_projectiles'),ops);
  assert.equal(value.count,1);assert.equal(projectiles.items[0].count,99);
  const raw=ops.readList(ops.readField(ops.readField(ops.root,'components'),'charged_projectiles'))[0];
  assert.equal(requireValue(projectiles.items[0],ops,raw,'full'),projectiles.items[0]);assert.throws(()=>requireValue(projectiles.items[0],ops,raw,'single'),TypeError);
  assert.throws(()=>complete(projectiles.items[0],ops,raw,'full'),TypeError);
  const text=requireComponentDomain(component(value,'custom_name'),ops.budget);assert.throws(()=>requireCompleteComponentDomain(text),TypeError);
  const hover=text.style.hoverEvent;assert.ok(hover);assert.equal(hover.action,'show_item');assert.equal(/** @type {ItemStack} */(hover.value).count,65);
  assert.equal(ops.budget.usage().depth,0);
});

test('SINGLE最小值和真实Patch的同路径三维精确预算/差1，失败不退款且scope归零',()=>{
  const cases=[{raw:'{"id":"stone"}',nodes:105,text:364,steps:196},{raw:'{"id":"stone","components":{"max_stack_size":2}}',nodes:185,text:552,steps:638}];
  for(const row of cases)for(const less of ['none','nodes','text','steps']) {
    const ops=source(row.raw,'json',{maxNodes:row.nodes-(less==='nodes'?1:0),maxTextBytes:row.text-(less==='text'?1:0),maxSteps:row.steps-(less==='steps'?1:0)});let value;
    const run=()=>{value=decode(ops,ops.root,'single');return value;};
    if(less==='none') {run();assert.deepEqual([ops.budget.usage().nodes,ops.budget.usage().textBytes,ops.budget.usage().steps],[row.nodes,row.text,row.steps]);}
    else {
      assert.throws(run,isComponentDecodeBudgetError);assert.equal(value,undefined);const used=ops.budget.usage();
      assert.throws(()=>decode(ops,ops.root,'single'),isComponentDecodeBudgetError);
      assert.ok(ops.budget.usage().nodes>=used.nodes);assert.ok(ops.budget.usage().textBytes>=used.textBytes);
    }
    assert.equal(ops.budget.usage().depth,0);
  }
});
