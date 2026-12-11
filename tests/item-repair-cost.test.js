import test from 'node:test';
import assert from 'node:assert/strict';
import {createComponentDecodeBudget} from '../src/adapters/minecraft/componentDecodeBudget.js';
import {parseComponentJson} from '../src/adapters/minecraft/componentJson.js';
import {readComponentSnbtValue} from '../src/adapters/minecraft/componentSnbt.js';
import {createComponentDomainOps} from '../src/adapters/minecraft/componentDomainOps.js';
import {readItemStackEnvelope} from '../src/adapters/minecraft/itemStackEnvelope.js';
import {decodeItemStackPatchEntry,ItemDataComponentPortError} from '../src/adapters/minecraft/itemComponentDispatch.js';
import {decodeBoundedItemStack} from '../src/adapters/minecraft/itemStackDomain.js';
import {isComponentCodecDataError} from '../src/adapters/minecraft/componentCodecControl.js';

/** @param {string} raw @param {'json'|'nbt'} [kind] */
function source(raw,kind='json') {
 const budget=createComponentDecodeBudget();
 return createComponentDomainOps(kind,kind==='json'?parseComponentJson(raw,budget):readComponentSnbtValue(raw,budget).tag,budget);
}
/** @param {import('../src/adapters/minecraft/itemStackDomain.js').BoundedItemStack} item @param {string} type */
function component(item,type){return item.components.find(entry=>entry.type==='minecraft:'+type)?.value;}

test('repair_cost JSON/SNBT 添加消费真实 INT 并形成有效组件与净Patch',()=>{
 for(const kind of /** @type {const} */ (['json','nbt'])) {
  const ops=source('{"id":"stone","components":{"repair_cost":7}}',kind);
  const envelope=readItemStackEnvelope(ops,ops.root),entry=decodeItemStackPatchEntry(ops,envelope,0);
  assert.deepEqual(entry,{type:'minecraft:repair_cost',removed:false,value:7});
  const item=decodeBoundedItemStack(ops,ops.root);
  assert.equal(component(item,'repair_cost'),7);
  assert.deepEqual(item.patch,[{type:'minecraft:repair_cost',removed:false,value:7}]);
  assert.equal(ops.budget.usage().depth,0);
 }
});

test('默认值0的显式添加净化为无差量，移除默认组件保留删除操作',()=>{
 const same=source('{"id":"ender_pearl","components":{"repair_cost":0}}');
 const item=decodeBoundedItemStack(same,same.root);
 assert.equal(component(item,'repair_cost'),0);assert.deepEqual(item.patch,[]);
 const removed=source('{"id":"stone","components":{"!repair_cost":{}}}');
 const result=decodeBoundedItemStack(removed,removed.root);
 assert.equal(component(result,'repair_cost'),undefined);
 assert.deepEqual(result.patch,[{type:'minecraft:repair_cost',removed:true,value:null}]);
});

test('INT数据错误仍失败，未实现组件仍硬拒',()=>{
 const bad=source('{"id":"stone","components":{"repair_cost":"bad"}}');
 assert.throws(()=>decodeItemStackPatchEntry(bad,readItemStackEnvelope(bad,bad.root),0),isComponentCodecDataError);
 assert.equal(bad.budget.usage().depth,0);
 const missing=source('{"id":"stone","components":{"damage":1}}');
 assert.throws(()=>decodeItemStackPatchEntry(missing,readItemStackEnvelope(missing,missing.root),0),ItemDataComponentPortError);
 assert.equal(missing.budget.usage().depth,0);
});

test('NON_NEGATIVE_INT 在 Java 转换后检查范围，保留合法回绕与截断邻例',()=>{
 for(const [kind,valid,invalid] of /** @type {const} */([
  ['json',[['0',0],['2147483647',2147483647],['4294967296',0],['-0.5',0]],['-1','-2147483648','2147483648']],
  ['nbt',[['0',0],['2147483647',2147483647],['4294967296L',0],['-0.5d',0],['2147483648d',2147483647]],['-1','-2147483648','2147483648L']]
 ])){
  for(const [raw,expected] of valid){
   const ops=source('{"id":"stone","components":{"repair_cost":'+raw+'}}',kind);
   const item=decodeBoundedItemStack(ops,ops.root);
   assert.equal(component(item,'repair_cost'),expected,kind+':'+raw);
   assert.equal(ops.budget.usage().depth,0);
  }
  for(const raw of invalid){
   const ops=source('{"id":"stone","components":{"repair_cost":'+raw+'}}',kind);
   assert.throws(()=>decodeBoundedItemStack(ops,ops.root),isComponentCodecDataError,kind+':'+raw);
   assert.equal(ops.budget.usage().depth,0);
  }
 }
});

test('非负范围通过真实 SINGLE 与 charged 子项 FULL 递归传播',()=>{
 for(const variant of /** @type {const} */(['full','single'])){
  const ops=source('{"id":"stone","components":{"repair_cost":-1}}');
  assert.throws(()=>decodeBoundedItemStack(ops,ops.root,variant),isComponentCodecDataError);
  assert.equal(ops.budget.usage().depth,0);
 }
 const ops=source('{"id":"stone","components":{"charged_projectiles":[{"id":"ender_pearl","count":7,"components":{"repair_cost":-1}}]}}');
 assert.throws(()=>decodeBoundedItemStack(ops,ops.root,'single'),isComponentCodecDataError);
 assert.equal(ops.budget.usage().depth,0);
});
