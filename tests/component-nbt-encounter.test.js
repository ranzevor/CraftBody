import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createComponentDecodeBudget,isComponentDecodeBudgetError} from '../src/adapters/minecraft/componentDecodeBudget.js';
import {readComponentSnbtValue,readComponentSnbtCompoundOrigin} from '../src/adapters/minecraft/componentSnbt.js';
import {createComponentNbtOps,ComponentNbtOpsError} from '../src/adapters/minecraft/componentNbtOps.js';
import {createComponentCodecControl} from '../src/adapters/minecraft/componentCodecControl.js';
import {createComponentDomainOps} from '../src/adapters/minecraft/componentDomainOps.js';
import {deriveDefaultNbtEncounter,ComponentNbtEncounterError} from '../src/adapters/minecraft/componentNbtEncounter.js';
import {decodeRawItemDataComponentPatch as decode,decodeRawItemDataComponentPatchTask as task,requireRawItemDataComponentPatch as requireSource,requireCompleteRawItemDataComponentPatch as requireComplete} from '../src/adapters/minecraft/itemRawDataComponentPatch.js';
import {isComponentCodecDataError} from '../src/adapters/minecraft/componentCodecControl.js';
import {ItemDataComponentPortError} from '../src/adapters/minecraft/itemComponentDispatch.js';
/** @param {string} input */
function source(input){const budget=createComponentDecodeBudget(),parsed=readComponentSnbtValue(input,budget).tag;return {budget,parsed,ops:createComponentDomainOps('nbt',parsed,budget)};}
const reference=JSON.parse(readFileSync(new URL('./fixtures/nbt-encounter-reference.json',import.meta.url),'utf8'));

test('10项新官方SNBT实际MapLike参考：数字/重复/拆分/碰撞提前resize与真正treeify',()=>{
  for(const row of reference.cases){const {ops,budget}=source(row.input);
    if(row.supported){const entries=ops.readMapEntries(ops.root);assert.deepEqual(entries.map(e=>e.key),row.sourceOrder,row.name);assert.ok(Object.isFrozen(entries));assert.ok(entries.every(Object.isFrozen));}
    else {for(let i=0;i<2;i++)assert.throws(()=>ops.readMapEntries(ops.root),e=>e instanceof ComponentNbtEncounterError&&e.reason==='treeBin',row.name);}
    assert.equal(budget.usage().depth,0);
  }
});

test('重复只替换值保首次历史；数字键和__proto__按源名，未知复制不能伪造来源',()=>{
  const {ops,parsed,budget}=source('{"10":1,"2":2,"10":3,"__proto__":4}');
  const origin=readComponentSnbtCompoundOrigin(parsed.value,budget);assert.deepEqual(origin?.keys,['10','2','__proto__']);
  assert.equal(origin?.kind,'java-default-put-only');assert.ok(Object.isFrozen(origin));assert.ok(Object.isFrozen(origin?.keys));
  const entries=ops.readMapEntries(ops.root);assert.equal(ops.numberToInt(entries.find(e=>e.key==='10')?.value),3);
  assert.equal(readComponentSnbtCompoundOrigin({...parsed.value},budget),undefined);
  assert.equal(readComponentSnbtCompoundOrigin(new Proxy(parsed.value,{}),budget),undefined);
  assert.throws(()=>readComponentSnbtCompoundOrigin(parsed.value,createComponentDecodeBudget()),isComponentDecodeBudgetError);
});

test('快照按自有同名字段匹配，嵌套list/compound转移，视图用本Ops节点且cache独立',()=>{
  const {ops,parsed,budget}=source('{outer:[{"10":1,"2":{z:1,a:2}}]}');
  const list=ops.readList(ops.readField(ops.root,'outer')),inner=list[0],map=/** @type {Readonly<Record<string,unknown>>} */(ops.readMap(inner));
  const a=ops.readMapEntries(inner);for(const pair of a)assert.equal(pair.value,map[pair.key]);
  const nested=ops.readField(inner,'2');assert.deepEqual(ops.readMapEntries(nested).map(e=>e.key),['a','z']);
  const before=budget.usage();assert.equal(ops.readMapEntries(inner),a);const after=budget.usage();assert.equal(after.nodes,before.nodes);assert.equal(after.textBytes,before.textBytes);assert.ok(after.steps>before.steps);
  const other=createComponentDomainOps('nbt',parsed,budget);const otherInner=other.readList(other.readField(other.root,'outer'))[0];
  assert.notEqual(other.readMapEntries(otherInner),a);assert.throws(()=>other.readMapEntries(inner));
  assert.equal(budget.usage().depth,0);
});

test('未知非空与真实treeify为硬能力缺口；三optional不吞，未知空仍核Ops身份',()=>{
  const budget=createComponentDecodeBudget(),ops=createComponentDomainOps('nbt',{type:'compound',value:{a:{type:'int',value:1}}},budget),p=ops.control.program();
  for(const wrapper of /** @type {const} */(['optional','lenientOptional','strictOptional']))assert.throws(()=>p.run(p[wrapper](true,()=>task(ops,ops.root))),e=>e instanceof ComponentNbtEncounterError);
  const empty=createComponentDomainOps('nbt',{type:'compound',value:{}},budget);assert.deepEqual(empty.readMapEntries(empty.root),[]);assert.throws(()=>ops.readMapEntries(empty.root));
  const tree=source(reference.cases.find(/** @param {any} row */row=>!row.supported).input),program=tree.ops.control.program();
  for(const wrapper of /** @type {const} */(['optional','lenientOptional','strictOptional']))assert.throws(()=>program.run(program[wrapper](true,()=>task(tree.ops,tree.ops.root))),e=>e instanceof ComponentNbtEncounterError&&e.reason==='treeBin');
  assert.equal(budget.usage().depth,0);assert.equal(tree.budget.usage().depth,0);
});

test('真实raw NBT按官方源序覆盖add/remove与alias，保留partial及未实现CODEC硬错',()=>{
  for(const input of ['{"!writable_book_content":{},writable_book_content:{pages:["r"]}}','{writable_book_content:{pages:["r"]},"!writable_book_content":{}}']) {
    const {ops}=source(input),value=decode(ops,ops.root);assert.equal(requireComplete(value,ops),value);assert.equal(value.entries[0].removed,true);
  }
  for(const input of ['{writable_book_content:{pages:["short"]},"minecraft:writable_book_content":{pages:["long"]}}','{"minecraft:writable_book_content":{pages:["long"]},writable_book_content:{pages:["short"]}}']) {
    const {ops}=source(input),p=ops.control.program();let partial;
    assert.throws(()=>p.run(p.map(()=>task(ops,ops.root),v=>{partial=v;return v;})),isComponentCodecDataError);
    const value=requireSource(partial,ops);assert.deepEqual(value.entries[0].value,{pages:[{raw:'short',filtered:null}]});assert.throws(()=>requireComplete(value,ops),TypeError);
  }
  const missing=source('{damage:1}');assert.throws(()=>decode(missing.ops,missing.ops.root),e=>e instanceof ItemDataComponentPortError);
});

test('默认构造算法固定容器/链/索引预算，精确边界差1与UTF16散列',()=>{
  // empty: 两数组2；single: 初始数组1+table17+link4+结果数组/引用2=24。
  for(const [keys,nodes,text,steps] of [[[],2,0,1],[['a'],24,34,44]]) {
    const input=/** @type {string[]} */(keys),n=/** @type {number} */(nodes),t=/** @type {number} */(text),s=/** @type {number} */(steps);
    const exact=createComponentDecodeBudget({maxNodes:n,maxTextBytes:t,maxSteps:s});assert.deepEqual(deriveDefaultNbtEncounter(input,exact),input);assert.equal(exact.usage().nodes,n);assert.equal(exact.usage().textBytes,t);assert.equal(exact.usage().steps,s);
    for(const limit of /** @type {const} */(['maxNodes','maxTextBytes','maxSteps'])) {if(limit==='maxTextBytes'&&t===0)continue;
      const limits={maxNodes:n,maxTextBytes:t,maxSteps:s};limits[limit]--;const budget=createComponentDecodeBudget(limits);
      assert.throws(()=>deriveDefaultNbtEncounter(input,budget),isComponentDecodeBudgetError);assert.equal(budget.usage().depth,0);assert.ok(budget.usage().nodes>0);
    }
  }
  assert.deepEqual(deriveDefaultNbtEncounter(['😀','a','\ud800'],createComponentDecodeBudget()),['\ud800','a','😀']);
});

test('单项Ops视图含算法/Pair/cache的精确预占，失败不缓存，命中不复制',()=>{
  // 算法24nodes/34bytes，视图数组1+Pair/索引4+cache容器/映射2，文本key/value8+索引1。
  for(const mode of ['exact','nodes','text']) {
    const {ops,budget}=source('{a:1}');const nodes=31-(mode==='nodes'?1:0),text=43-(mode==='text'?1:0);
    budget.reserve(budget.remaining().maxNodes-nodes,budget.remaining().maxTextBytes-text);const before=budget.usage();
    if(mode==='exact') {
      const value=ops.readMapEntries(ops.root);assert.equal(value.length,1);assert.equal(budget.usage().nodes-before.nodes,31);assert.equal(budget.usage().textBytes-before.textBytes,43);
      const after=budget.usage();assert.equal(ops.readMapEntries(ops.root),value);assert.equal(budget.usage().nodes,after.nodes);assert.equal(budget.usage().textBytes,after.textBytes);
    } else {
      let fallback=false;assert.throws(()=>ops.control.withAlternative(()=>ops.readMapEntries(ops.root),()=>{fallback=true;return null;}),isComponentDecodeBudgetError);
      const failed=budget.usage();assert.ok(failed.nodes>before.nodes);assert.ok(failed.textBytes>=before.textBytes);assert.equal(fallback,false);
      assert.throws(()=>ops.readMapEntries(ops.root),isComponentDecodeBudgetError);assert.ok(budget.usage().nodes>=failed.nodes);
    }
    assert.equal(budget.usage().depth,0);
  }
});

test('大shared小Ops：构造历史转移同次核local/shared，精确21节点69字节及差1',()=>{
  // {a:1}隔离快照6/30；origin Map1、初始stack/Pair5/13、两次子Pair各4/13、映射1。
  for(const options of [{maxNodes:21,maxTextBytes:69},{maxNodes:20,maxTextBytes:69},{maxNodes:21,maxTextBytes:68},{maxNodes:20,maxTextBytes:40}]) {
    const budget=createComponentDecodeBudget(),parsed=readComponentSnbtValue('{a:1}',budget).tag,before=budget.usage(),control=createComponentCodecControl(budget);
    let fallback=false;
    if(options.maxNodes===21&&options.maxTextBytes===69) {
      const ops=createComponentNbtOps(parsed,options,budget);assert.deepEqual(ops.usage(),{nodes:21,textBytes:69});
      assert.equal(budget.usage().nodes-before.nodes,21);assert.equal(budget.usage().textBytes-before.textBytes,69);
    } else {
      /** @type {unknown} */let result;
      assert.throws(()=>control.withAlternative(()=>{result=createComponentNbtOps(parsed,options,budget);return result;},()=>{fallback=true;return null;}),e=>e instanceof ComponentNbtOpsError&&(e.code==='nbtNodeLimit'||e.code==='nbtTextLimit'));
      assert.equal(result,undefined);assert.equal(fallback,false);
      const expected=options.maxTextBytes===40?{nodes:7,textBytes:30}:{nodes:17,textBytes:56};
      assert.equal(budget.usage().nodes-before.nodes,expected.nodes);assert.equal(budget.usage().textBytes-before.textBytes,expected.textBytes);
    }
    assert.equal(budget.usage().depth,0);
  }
});

test('大shared小Ops：首次视图含算法临时与cache同次预占，差1硬失败不缓存不退款',()=>{
  for(const options of [{maxNodes:52,maxTextBytes:112},{maxNodes:51,maxTextBytes:112},{maxNodes:52,maxTextBytes:111}]) {
    const budget=createComponentDecodeBudget(),parsed=readComponentSnbtValue('{a:1}',budget).tag,ops=createComponentNbtOps(parsed,options,budget),before=budget.usage(),control=createComponentCodecControl(budget);
    if(options.maxNodes===52&&options.maxTextBytes===112) {
      const value=ops.readMapEntries(ops.root);assert.deepEqual(ops.usage(),{nodes:52,textBytes:112});assert.equal(budget.usage().nodes-before.nodes,31);assert.equal(budget.usage().textBytes-before.textBytes,43);
      const after=budget.usage();assert.equal(ops.readMapEntries(ops.root),value);assert.equal(budget.usage().nodes,after.nodes);assert.equal(budget.usage().textBytes,after.textBytes);
    } else {
      let fallback=false;
      /** @type {unknown} */let value;
      assert.throws(()=>control.withAlternative(()=>{value=ops.readMapEntries(ops.root);return value;},()=>{fallback=true;return null;}),e=>e instanceof ComponentNbtOpsError);
      assert.equal(value,undefined);assert.equal(fallback,false);
      const expected=options.maxNodes===51?{nodes:50,textBytes:112}:{nodes:46,textBytes:103};assert.deepEqual(ops.usage(),expected);
      assert.equal(budget.usage().nodes-before.nodes,expected.nodes-21);assert.equal(budget.usage().textBytes-before.textBytes,expected.textBytes-69);
      assert.throws(()=>ops.readMapEntries(ops.root),e=>e instanceof ComponentNbtOpsError);assert.ok(ops.usage().nodes>=expected.nodes);assert.ok(ops.usage().textBytes>=expected.textBytes);
    }
    assert.equal(budget.usage().depth,0);
  }
});
