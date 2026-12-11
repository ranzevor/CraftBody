import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { createComponentDecodeBudget, isComponentDecodeBudgetError } from '../src/adapters/minecraft/componentDecodeBudget.js';
import { parseComponentJson } from '../src/adapters/minecraft/componentJson.js';
import { readComponentSnbtValue } from '../src/adapters/minecraft/componentSnbt.js';
import { readComponentWireNbt } from '../src/adapters/minecraft/wireNbt.js';
import { createComponentDomainOps } from '../src/adapters/minecraft/componentDomainOps.js';
import { isComponentCodecDataError } from '../src/adapters/minecraft/componentCodecControl.js';
import { decodeChargedProjectiles, decodeChargedProjectilesTask, requireChargedProjectiles } from '../src/adapters/minecraft/chargedProjectiles.js';
import { decodeBoundedItemStack, requireBoundedItemStack, requireCompleteBoundedItemStack } from '../src/adapters/minecraft/itemStackDomain.js';
import { readItemStackEnvelope } from '../src/adapters/minecraft/itemStackEnvelope.js';
import { decodeItemStackPatchEntry, requireDecodedItemStackPatchEntry, ItemDataComponentPortError } from '../src/adapters/minecraft/itemComponentDispatch.js';
import { decodeRawItemDataComponentPatch, decodeRawItemDataComponentPatchTask, requireRawItemDataComponentPatch, requireCompleteRawItemDataComponentPatch } from '../src/adapters/minecraft/itemRawDataComponentPatch.js';
import { ItemDefaultProjectionPortError } from '../src/adapters/minecraft/itemMaxStackProjection.js';
import { requireComponentDomain, requireCompleteComponentDomain } from '../src/adapters/minecraft/componentDomain.js';

/** @typedef {import('../src/adapters/minecraft/itemStackDomain.js').BoundedItemStack} ItemStack */
/** @param {string} raw @param {'json'|'nbt'} [kind] @param {import('../src/adapters/minecraft/componentDecodeBudget.js').ComponentBudgetOptions} [limits] */
function source(raw,kind='json',limits={}) {
  const budget=createComponentDecodeBudget(limits);
  return createComponentDomainOps(kind,kind==='json'?parseComponentJson(raw,budget):readComponentSnbtValue(raw,budget).tag,budget);
}
/** @param {ItemStack} item @param {string} type */
function component(item,type) {return item.components.find(entry=>entry.type==='minecraft:'+type)?.value;}
/** @param {ReturnType<typeof source>} ops @param {()=>Readonly<object>} task */
function partial(ops,task) {
  const program=ops.control.program();let value;
  assert.throws(()=>program.run(program.map(task,result=>{value=result;return result;})),isComponentCodecDataError);
  assert.equal(ops.budget.usage().depth,0);return value;
}

test('7份既有官方ChargedProjectiles参考：FULL数量、空/4/256项、air及裸名称',()=>{
  const base=new URL('../research/protocol/reference/',import.meta.url);
  const inputs=readFileSync(new URL('item-recursive-java-1.21.1-inputs.json',base));
  const results=readFileSync(new URL('item-recursive-java-1.21.1-results.jsonl',base));
  const rows=JSON.parse(inputs.toString()).filter((/** @type {any} */row)=>row.codec==='charged');
  const expected=results.toString().trim().split('\n').map(line=>JSON.parse(line));assert.equal(rows.length,7);
  for(const row of rows) {
    const official=expected.find(value=>value.name===row.name),ops=source(row.input);
    if(official.success) {
      const result=decodeChargedProjectiles(ops,ops.root);
      assert.deepEqual(result.items.map(item=>({id:item.id,count:item.count})),official.encoded.map((/** @type {any} */item)=>({id:item.id,count:item.count??1})),row.name);
      for(const item of result.items){assert.equal(item.components.length,6);assert.equal(component(item,'max_stack_size'),64);assert.deepEqual(item.patch,[]);}
    } else assert.throws(()=>decodeChargedProjectiles(ops,ops.root),isComponentCodecDataError,row.name);
    assert.equal(ops.budget.usage().depth,0,row.name);
  }
});

test('真实JSON/SNBT统一分派与有效组件合成，子物品保留三原型默认及显式Patch',()=>{
  const raw='{"id":"stone","components":{"charged_projectiles":[{"id":"stone"},{"id":"ender_pearl","count":65},{"id":"minecart","components":{"max_stack_size":2}}]}}';
  for(const kind of /** @type {const} */(['json','nbt'])) {
    const ops=source(raw,kind),envelope=readItemStackEnvelope(ops,ops.root);
    const entry=decodeItemStackPatchEntry(ops,envelope,0);assert.equal(entry.type,'minecraft:charged_projectiles');assert.equal(entry.removed,false);
    const projectiles=requireChargedProjectiles(entry.value,ops);assert.deepEqual(projectiles.items.map(item=>component(item,'max_stack_size')),[64,16,2]);
    assert.equal(projectiles.items[1].count,65);assert.deepEqual(projectiles.items[2].patch,[{type:'minecraft:max_stack_size',removed:false,value:2}]);
    const outer=decodeBoundedItemStack(ops,ops.root);assert.equal(outer.components.length,7);assert.equal(outer.patch.length,1);
    assert.equal(requireChargedProjectiles(component(outer,'charged_projectiles'),ops).items.length,3);
    assert.equal(ops.budget.usage().depth,0);
  }
});

test('可信匿名wire NBT列表直接递归FULL，调用后改原字节不影响领域值',()=>{
  const bytes=Buffer.from('090a000000010800026964000573746f6e6500','hex'),budget=createComponentDecodeBudget();
  const ops=createComponentDomainOps('nbt',readComponentWireNbt(bytes,budget),budget),result=decodeChargedProjectiles(ops,ops.root);
  bytes.fill(0);assert.equal(result.items[0].id,'minecraft:stone');assert.equal(component(result.items[0],'max_stack_size'),64);
  assert.ok(Object.isFrozen(result));assert.ok(Object.isFrozen(result.items));assert.ok(Object.isFrozen(result.items[0]));assert.ok(Object.isFrozen(result.items[0].components));
  assert.equal(budget.usage().depth,0);
});

test('外STRICT保持子FULL数量，重复物品保顺序且不借子项默认作外层规则',()=>{
  const ops=source('{"id":"minecart","count":1,"components":{"charged_projectiles":[{"id":"stone","count":99},{"id":"ender_pearl","count":99},{"id":"stone","count":99}]}}');
  const outer=decodeBoundedItemStack(ops,ops.root,'strict'),result=requireChargedProjectiles(component(outer,'charged_projectiles'),ops);
  assert.deepEqual(result.items.map(item=>[item.id,item.count]),[['minecraft:stone',99],['minecraft:ender_pearl',99],['minecraft:stone',99]]);
  assert.notEqual(result.items[0],result.items[2]);assert.equal(requireCompleteBoundedItemStack(outer,ops,ops.root,'strict'),outer);
  const payload=ops.readField(ops.readField(ops.root,'components'),'charged_projectiles'),raw=ops.readList(payload)[0];
  assert.equal(requireBoundedItemStack(result.items[0],ops,raw,'full'),result.items[0]);
  assert.throws(()=>requireBoundedItemStack(result.items[0],ops,raw,'strict'),TypeError);
  assert.throws(()=>requireCompleteBoundedItemStack(result.items[0],ops,raw,'full'),TypeError);
});

test('列表数据失败保留真实FULL partial与后继合法项，partial不成为独立根成功',()=>{
  const ops=source('[{"id":"ender_pearl"},{"id":"stone","components":1},{"id":"air"},{"id":"minecart"}]');
  const result=requireChargedProjectiles(partial(ops,()=>decodeChargedProjectilesTask(ops,ops.root)),ops);
  assert.deepEqual(result.items.map(item=>item.id),['minecraft:ender_pearl','minecraft:stone','minecraft:minecart']);
  const raw=ops.readList(ops.root);assert.equal(requireBoundedItemStack(result.items[1],ops,raw[1]),result.items[1]);
  assert.throws(()=>requireCompleteBoundedItemStack(result.items[1],ops,raw[1]),TypeError);
  assert.equal(component(result.items[1],'max_stack_size'),64);assert.ok(Object.isFrozen(result.items));
});

test('原始分派的alias先值规则和add/remove覆盖仍保留charged数据失败',()=>{
  const alias=source('{"charged_projectiles":[{"id":"stone","count":2}],"minecraft:charged_projectiles":[{"id":"minecart"}]}');
  const first=requireRawItemDataComponentPatch(partial(alias,()=>decodeRawItemDataComponentPatchTask(alias,alias.root)),alias);
  assert.equal(requireChargedProjectiles(first.entries[0].value,alias).items[0].count,2);assert.throws(()=>requireCompleteRawItemDataComponentPatch(first,alias),TypeError);
  const failedAdd=source('{"charged_projectiles":[{"id":"air"}],"!charged_projectiles":{}}');
  const removed=requireRawItemDataComponentPatch(partial(failedAdd,()=>decodeRawItemDataComponentPatchTask(failedAdd,failedAdd.root)),failedAdd);
  assert.deepEqual(removed.entries,[{type:'minecraft:charged_projectiles',removed:true,value:null}]);
  for(const fields of ['"charged_projectiles":[],"!charged_projectiles":{}','"!charged_projectiles":{},"charged_projectiles":[]']) {
    const ops=source('{"id":"stone","components":{'+fields+'}}'),item=decodeBoundedItemStack(ops,ops.root);
    if(fields.startsWith('"charged_projectiles"')){assert.equal(component(item,'charged_projectiles'),undefined);assert.deepEqual(item.patch,[]);}
    else{assert.deepEqual(requireChargedProjectiles(component(item,'charged_projectiles'),ops).items,[]);assert.equal(item.patch.length,1);}
  }
});

test('后继未实现组件和未知物品默认硬错不被前项失败、alias或移除掩盖',()=>{
  const cases=[
    {raw:'{"charged_projectiles":[{"id":"air"},{"id":"stone","components":{"damage":1}}],"!charged_projectiles":{}}',error:ItemDataComponentPortError},
    {raw:'{"charged_projectiles":[{"id":"stone"}],"minecraft:charged_projectiles":[{"id":"stone","components":{"damage":1}}]}',error:ItemDataComponentPortError},
    {raw:'{"charged_projectiles":[{"id":"air"},{"id":"dirt"}],"!charged_projectiles":{}}',error:ItemDefaultProjectionPortError},
  ];
  for(const value of cases)for(const wrapper of /** @type {const} */(['optional','lenientOptional','strictOptional','withAlternative'])) {
    const ops=source(value.raw),program=ops.control.program();let fallback=false;
    const task=wrapper==='withAlternative'?program.withAlternative(()=>decodeRawItemDataComponentPatchTask(ops,ops.root),()=>{fallback=true;return 1;}):
      program[wrapper](true,()=>decodeRawItemDataComponentPatchTask(ops,ops.root));
    assert.throws(()=>program.run(task),value.error);assert.equal(fallback,false);assert.equal(ops.budget.usage().depth,0);
  }
});

test('私有Ops、输入、预算和任务归属隔离，拒绝伪造/复制/Proxy且零触发',()=>{
  const ops=source('[{"id":"stone"},{"id":"minecart"}]'),result=decodeChargedProjectiles(ops,ops.root),raw=ops.readList(ops.root);
  const same=createComponentDomainOps('json',ops.root,ops.budget),other=source('[]');let touched=0;
  const fake={get items(){touched++;throw new Error('getter');}};
  const proxy=new Proxy(result,{get(){touched++;throw new Error('get');},ownKeys(){touched++;throw new Error('keys');}});
  for(const invalid of [{...result},Object.freeze({items:result.items}),fake,proxy])assert.throws(()=>requireChargedProjectiles(invalid,ops),TypeError);
  for(const invalidOps of [same,other,{},new Proxy(ops,{get(){touched++;throw new Error('ops');}})])assert.throws(()=>requireChargedProjectiles(result,invalidOps),TypeError);
  assert.throws(()=>requireBoundedItemStack(result.items[0],ops,raw[1]),TypeError);
  assert.throws(()=>decodeChargedProjectiles(ops,other.root));
  const task=decodeChargedProjectilesTask(ops,ops.root);assert.throws(()=>other.control.program().run(task),isComponentDecodeBudgetError);
  assert.equal(touched,0);assert.equal(ops.budget.usage().depth,0);
});

test('任务创建延迟读取，空列表和非列表分别保留真实CODEC结果',()=>{
  const invalid=source('1'),before=invalid.budget.usage(),task=decodeChargedProjectilesTask(invalid,invalid.root);
  const after=invalid.budget.usage();assert.equal(after.nodes-before.nodes,1);assert.equal(after.textBytes,before.textBytes);assert.equal(after.depth,0);
  assert.throws(()=>invalid.control.program().run(task),isComponentCodecDataError);
  const empty=source('[]');assert.deepEqual(decodeChargedProjectiles(empty,empty.root),{items:[]});
});

test('charged→custom_name FLAT→show_item→charged互递归保留内容与子根资格',()=>{
  const inner={id:'minecart',components:{charged_projectiles:[{id:'ender_pearl',count:65}]}};
  const name=JSON.stringify({text:'nested',hoverEvent:{action:'show_item',contents:inner}});
  const ops=source(JSON.stringify([{id:'stone',components:{custom_name:name}}])),outer=decodeChargedProjectiles(ops,ops.root);
  const text=requireComponentDomain(component(outer.items[0],'custom_name'),ops.budget);assert.throws(()=>requireCompleteComponentDomain(text),TypeError);
  const event=text.style.hoverEvent;assert.ok(event);assert.equal(event.action,'show_item');
  const nested=/** @type {ItemStack} */(event.value);assert.equal(nested.id,'minecraft:minecart');
  const projectiles=/** @type {import('../src/adapters/minecraft/chargedProjectiles.js').ChargedProjectiles} */(component(nested,'charged_projectiles'));
  assert.equal(projectiles.items[0].id,'minecraft:ender_pearl');assert.equal(projectiles.items[0].count,65);
  assert.throws(()=>requireChargedProjectiles(projectiles,ops),TypeError);assert.equal(ops.budget.usage().depth,0);
});

test('charged自递归共享深度硬限额，三optional不吞、重复失败不退款且清空scope',()=>{
  let item=/** @type {any} */({id:'stone'});for(let index=0;index<5;index++)item={id:'stone',components:{charged_projectiles:[item]}};
  const raw=JSON.stringify([item]),complete=source(raw),result=decodeChargedProjectiles(complete,complete.root);let nested=result;
  for(let index=0;index<5;index++)nested=requireChargedProjectiles(component(nested.items[0],'charged_projectiles'),complete);
  assert.equal(nested.items[0].id,'minecraft:stone');
  for(const wrapper of /** @type {const} */(['optional','lenientOptional','strictOptional'])) {
    const ops=source(raw,'json',{maxDepth:18}),program=ops.control.program();
    assert.throws(()=>program.run(program[wrapper](true,()=>decodeChargedProjectilesTask(ops,ops.root))),isComponentDecodeBudgetError);
    assert.equal(ops.budget.usage().depth,0);const used=ops.budget.usage();
    assert.throws(()=>decodeChargedProjectiles(ops,ops.root),isComponentDecodeBudgetError);
    assert.ok(ops.budget.usage().nodes>used.nodes);assert.ok(ops.budget.usage().textBytes>=used.textBytes);assert.equal(ops.budget.usage().depth,0);
  }
});

test('最小真实列表节点/文本/步骤同路径精确边界与差1，无成功返回且失败不退款',()=>{
  const raw='[{"id":"stone"}]';
  for(const less of ['none','nodes','text','steps']) {
    const ops=source(raw,'json',{maxNodes:150-(less==='nodes'?1:0),maxTextBytes:425-(less==='text'?1:0),maxSteps:308-(less==='steps'?1:0)});
    let value;
    const run=()=>{value=decodeChargedProjectiles(ops,ops.root);return value;};
    if(less==='none'){run();assert.equal(ops.budget.usage().nodes,150);assert.equal(ops.budget.usage().textBytes,425);assert.equal(ops.budget.usage().steps,308);}
    else {
      assert.throws(run,isComponentDecodeBudgetError);
      assert.equal(value,undefined);const used=ops.budget.usage();assert.ok(used.nodes>3);
      assert.throws(()=>decodeChargedProjectiles(ops,ops.root),isComponentDecodeBudgetError);
      assert.ok(ops.budget.usage().nodes>=used.nodes);assert.ok(ops.budget.usage().textBytes>=used.textBytes);
    }
    assert.equal(ops.budget.usage().depth,0);
  }
});

test('运行中的optional/alternative传播预算硬错和后继构造硬错，Entry保独立来源',()=>{
  for(const wrapper of /** @type {const} */(['optional','lenientOptional','strictOptional','withAlternative'])) {
    const ops=source('[{"id":"stone"}]'),program=ops.control.program();let fallback=false;
    const consume=()=>program.nested(()=>{ops.budget.reserve(ops.budget.remaining().maxNodes,0);return decodeChargedProjectilesTask(ops,ops.root);});
    const task=wrapper==='withAlternative'?program.withAlternative(consume,()=>{fallback=true;return null;}):program[wrapper](true,consume);
    assert.throws(()=>program.run(task),isComponentDecodeBudgetError);assert.equal(fallback,false);assert.equal(ops.budget.usage().depth,0);
  }
  const ops=source('{"charged_projectiles":[]}'),patch=decodeRawItemDataComponentPatch(ops,ops.root),entry=patch.entries[0],same=createComponentDomainOps('json',ops.root,ops.budget);
  assert.equal(requireDecodedItemStackPatchEntry(entry,ops),entry);assert.throws(()=>requireDecodedItemStackPatchEntry(entry,same),TypeError);
  assert.throws(()=>requireDecodedItemStackPatchEntry({...entry},ops),TypeError);
  const itemOps=source('[{"id":"stone"}]'),program=itemOps.control.program(),error=new Error('consumer');let fallback=false;
  assert.throws(()=>program.run(program.withAlternative(()=>program.map(()=>decodeChargedProjectilesTask(itemOps,itemOps.root),()=>{throw error;}),()=>{fallback=true;return 1;})),value=>value===error);
  assert.equal(fallback,false);assert.equal(itemOps.budget.usage().depth,0);
});

test('新的递归模块独立导入不会触发循环初始化错误',()=>{
  for(const name of ['chargedProjectiles','itemComponentDispatch','itemStackDomain','componentHover']) {
    const url=new URL('../src/adapters/minecraft/'+name+'.js',import.meta.url).href;
    const result=spawnSync(process.execPath,['--input-type=module','-e','await import('+JSON.stringify(url)+')'],{encoding:'utf8'});
    assert.equal(result.status,0,result.stderr);
  }
});
