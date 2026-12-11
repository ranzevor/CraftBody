import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createComponentNbtOps } from '../src/adapters/minecraft/componentNbtOps.js';
import { createComponentDecodeBudget } from '../src/adapters/minecraft/componentDecodeBudget.js';
import { readComponentSnbtValue } from '../src/adapters/minecraft/componentSnbt.js';

/** @typedef {import('../src/contracts/nbt-data.js').NbtData} NbtTag */
/** @typedef {{name:string,input:string[]}} Input */
/** @typedef {{name:string,operation?:string,phase?:string,exception?:string,class?:string,text?:string,viewSuccess?:boolean,view?:{class:string,text:string}[]}} Result */
const classes=Object.freeze({uh:'list',ty:'byteArray',uf:'intArray',ui:'longArray',
  tz:'byte',ut:'short',ug:'int',uj:'long',ue:'float',uw:'string',ub:'compound'});
const emptyName='__fixtureEmptyName';
/** @param {string} text @returns {NbtTag} */
function parse(text) {
  const decoded=readComponentSnbtValue(text,createComponentDecodeBudget());
  assert.equal(decoded.cursor,text.length);
  return decoded.tag;
}
/** @param {NbtTag} tag @returns {unknown} */
function observed(tag) {
  if(tag.type==='compound')return {type:tag.type,entries:Object.entries(tag.value)
    .map(([key,value])=>[key===emptyName?'':key,observed(value)])
    .sort((a,b)=>String(a[0]).localeCompare(String(b[0]),'en'))};
  if(tag.type==='list')return {type:tag.type,elementType:tag.value.type,
    values:tag.value.value.map((/** @type {any} */value)=>observed({type:tag.value.type,value}))};
  return {type:tag.type,value:tag.value};
}
/** 官方文本中的空名称由探针直接构造；仅在固定夹具解析时替换，解析后还原名称。
 * @param {string|undefined} text */
function expectedTree(text) {
  assert.equal(typeof text,'string');
  assert.ok(!/** @type {string} */(text).includes(emptyName));
  return observed(parse(/** @type {string} */(text).replaceAll('"":','"'+emptyName+'":')));
}
/** @param {string} stem */
function fixed(stem) {
  const bytes=readFileSync(new URL('../research/protocol/reference/'+stem,import.meta.url));
  return bytes.toString('utf8');
}

test('13项合法NbtOps列表物化向量与官方类型、结构和列表视图逐项一致',()=>{
  const inputs=/** @type {Input[]} */(JSON.parse(fixed('nbt-create-list-java-1.21.1-inputs.json')));
  const results=/** @type {Result[]} */(fixed('nbt-create-list-java-1.21.1-results.jsonl')
    .trimEnd().split('\n').map(line=>JSON.parse(line)));
  assert.equal(inputs.length,17);assert.equal(results.length,17);
  let compared=0;
  for(let index=0;index<inputs.length;index++) {
    const row=inputs[index],expected=results[index];
    assert.equal(row.name,expected.name);
    if(row.input.some(value=>value==='$end'||value==='$null'))continue;
    const values=row.input.map(value=>value==='$marker'
      ? {type:'compound',value:{'':{type:'int',value:1}}}:parse(value));
    const ops=createComponentNbtOps({type:'compound',value:Object.fromEntries(
      values.map((value,item)=>['item'+item,value]))});
    const source=values.map((_,item)=>ops.readField(ops.root,'item'+item));
    const actual=ops.createList(/** @type {NbtTag[]} */(source));
    assert.equal(expected.operation,'returned',row.name);
    assert.equal(expected.phase,undefined,row.name);
    assert.equal(actual.type,Reflect.get(classes,/** @type {string} */(expected.class)),row.name);
    assert.deepEqual(observed(actual),expectedTree(expected.text),row.name);
    assert.equal(expected.viewSuccess,true,row.name);
    const view=ops.readList(actual);
    assert.equal(view.length,expected.view?.length,row.name);
    for(let item=0;item<view.length;item++) {
      const entry=/** @type {NonNullable<Result['view']>[number]} */(expected.view?.[item]);
      assert.equal(view[item].type,Reflect.get(classes,entry.class),row.name+':'+item);
      assert.deepEqual(observed(view[item]),expectedTree(entry.text),row.name+':'+item);
    }
    compared++;
  }
  assert.equal(compared,13);
});

test('官方End与null的失败阶段归档保留，项目合法载荷域分别拒绝',()=>{
  const results=/** @type {Result[]} */(JSON.parse('[]'));
  for(const line of readFileSync(new URL('../research/protocol/reference/nbt-create-list-java-1.21.1-results.jsonl',import.meta.url),'utf8').trimEnd().split('\n')) {
    results.push(JSON.parse(line));
  }
  const rows=new Map(results.map(row=>[row.name,row]));
  const end=createComponentNbtOps({type:'end',value:undefined});
  assert.equal(rows.get('end.first')?.phase,'operation');
  assert.throws(()=>end.createList([end.root]),error=>error instanceof Error
    &&Reflect.get(error,'javaClass')===rows.get('end.first')?.exception);
  assert.equal(rows.get('end.afterInt')?.operation,'returned');
  assert.equal(rows.get('end.afterInt')?.view?.[1].class,'ud');
  assert.throws(()=>end.createList([end.createList([]),end.root]),error=>error instanceof Error
    &&Reflect.get(error,'reason')==='nestedEnd'&&Reflect.get(error,'javaClass')===undefined);
  const ints=createComponentNbtOps({type:'int',value:1});
  assert.equal(rows.get('null.first')?.phase,'operation');
  assert.equal(rows.get('null.afterInt')?.operation,'returned');
  assert.equal(rows.get('null.afterInt')?.phase,'string');
  for(const input of [[null],[ints.root,null]])assert.throws(
    ()=>ints.createList(/** @type {any} */(input)),
    error=>error instanceof Error&&Reflect.get(error,'code')==='foreignNbtTag');
});
