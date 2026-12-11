import test from 'node:test';
import assert from 'node:assert/strict';
import { createComponentDecodeBudget } from '../src/adapters/minecraft/componentDecodeBudget.js';
import { parseComponentJson } from '../src/adapters/minecraft/componentJson.js';
import { readComponentSnbtValue } from '../src/adapters/minecraft/componentSnbt.js';
import { createComponentDomainOps } from '../src/adapters/minecraft/componentDomainOps.js';
import { readItemStackEnvelope, requireItemStackEnvelope } from '../src/adapters/minecraft/itemStackEnvelope.js';
import { isComponentCodecDataError } from '../src/adapters/minecraft/componentCodecControl.js';

/** @param {string} raw */
function json(raw) {
  const budget=createComponentDecodeBudget(),ops=createComponentDomainOps('json',parseComponentJson(raw,budget),budget);
  return {ops,budget};
}
/** @param {string} raw */
function nbt(raw) {
  const budget=createComponentDecodeBudget(),parsed=readComponentSnbtValue(raw,budget);
  assert.equal(parsed.cursor,raw.length);
  return {ops:createComponentDomainOps('nbt',parsed.tag,budget),budget};
}
/** @param {string} raw @param {'full'|'single'|'simple'} [variant] */
function read(raw,variant='full') {
  const {ops,budget}=json(raw),value=readItemStackEnvelope(ops,ops.root,variant);
  return {value:requireItemStackEnvelope(value,ops),ops,budget};
}
/** @param {()=>unknown} callback */
function dataFailure(callback) {assert.throws(callback,error=>isComponentCodecDataError(error));}

test('FULL的缺失与错误count回退到1，合法99与数值截断仍按持久化范围',()=>{
  for(const count of [undefined,0,100,-1,'bad',true,{},null]) {
    const suffix=count===undefined?'':',"count":'+JSON.stringify(count);
    const {value,budget}=read('{"id":"stone"'+suffix+'}');
    assert.equal(value.id,'minecraft:stone');assert.equal(value.count,1);
    assert.equal(value.patch.entries.length,0);assert.equal(budget.usage().depth,0);
  }
  for(const [count,expected] of [[1,1],[99,99],[3.9,3],[-0.5,1]]) {
    assert.equal(read('{"id":"minecraft:stone","count":'+count+'}').value.count,expected);
  }
});

test('SINGLE不读取count且固定1，SIMPLE只接受非空气的已注册物品字符串',()=>{
  assert.deepEqual(read('{"id":"stone","count":{"bad":true}}','single').value.patch.entries,[]);
  assert.equal(read('{"id":"stone","count":99}','single').value.count,1);
  assert.equal(read('"stone"','simple').value.id,'minecraft:stone');
  for(const raw of ['"air"','"minecraft:missing_item"','12','{"id":"stone"}'])dataFailure(()=>read(raw,'simple'));
  for(const raw of ['{}','{"id":"air"}','{"id":"minecraft:missing_item"}','{"id":0}'])dataFailure(()=>read(raw));
});

test('Patch规范化、addition与removal并存，保留源载荷而不把结构解释为完整组件',()=>{
  const {value,ops,budget}=read('{"id":"minecraft:stone","components":{"minecraft:damage":5,"!damage":{"ignored":1},"!minecraft:lore":{},"custom_name":"\\"hello\\""}}');
  assert.equal(value.patch.entries.length,4);
  assert.deepEqual(value.patch.entries.map(entry=>[entry.type,entry.removed]),[
    ['minecraft:damage',false],['minecraft:damage',true],['minecraft:lore',true],['minecraft:custom_name',false]
  ]);
  assert.equal(Object.isFrozen(value.patch),true);assert.equal(Object.isFrozen(value.patch.entries),true);
  assert.ok(value.patch.entries.every(entry=>Object.isFrozen(entry)));
  assert.ok(value.patch.entries.every(entry=>Object.hasOwn(entry,'payload')));
  assert.strictEqual(requireItemStackEnvelope(value,ops),value);
  assert.equal(budget.usage().depth,0);
});

test('Patch拒绝重复规范化键、无持久化CODEC类型、非法移除值及非映射根',()=>{
  const invalid=[
    '{"id":"stone","components":{"damage":1,"minecraft:damage":2}}',
    '{"id":"stone","components":{"!damage":{},"!minecraft:damage":{"a":1}}}',
    '{"id":"stone","components":{"!minecraft:missing":{}}}',
    '{"id":"stone","components":{"minecraft:creative_slot_lock":{}}}',
    '{"id":"stone","components":{"!minecraft:map_post_processing":{}}}',
    '{"id":"stone","components":{"!!damage":{}}}',
    '{"id":"stone","components":{"!damage":2}}',
    '{"id":"stone","components":[]}',
  ];
  for(const raw of invalid)dataFailure(()=>read(raw));
});

test('NBT采用对应Ops数值和Compound语义，结构签发拒绝跨源、复制和代理',()=>{
  const {ops,budget}=nbt('{id:"minecraft:stone",count:3.9f,components:{"!damage":{unused:1}}}');
  const value=readItemStackEnvelope(ops,ops.root,'full');
  assert.equal(value.count,3);assert.equal(value.patch.entries[0].type,'minecraft:damage');
  assert.equal(value.patch.entries[0].removed,true);assert.equal(budget.usage().depth,0);
  const other=json('{"id":"stone"}').ops;
  assert.throws(()=>requireItemStackEnvelope(value,other),TypeError);
  assert.throws(()=>requireItemStackEnvelope({...value},ops),TypeError);
  assert.throws(()=>requireItemStackEnvelope(new Proxy(value,{}),ops),TypeError);
  assert.throws(()=>readItemStackEnvelope(ops,ops.root,/** @type {any} */('strict')),TypeError);
});
