import test from 'node:test';
import assert from 'node:assert/strict';
import {Buffer} from 'node:buffer';
import * as wire from '../src/adapters/minecraft/wireNbt.js';
import {createComponentDecodeBudget} from '../src/adapters/minecraft/componentDecodeBudget.js';
import {createComponentDomainOps} from '../src/adapters/minecraft/componentDomainOps.js';
import {decodeRawItemDataComponentPatch,requireRawItemDataComponentPatch,requireCompleteRawItemDataComponentPatch,decodeRawItemDataComponentPatchTask} from '../src/adapters/minecraft/itemRawDataComponentPatch.js';
import {isComponentCodecDataError} from '../src/adapters/minecraft/componentCodecControl.js';
/** @param {string} s */
const text=s=>{const bytes=Buffer.from(s,'ascii'),len=Buffer.alloc(2);len.writeUInt16BE(bytes.length);return Buffer.concat([len,bytes]);};
/** @param {number} type @param {string} key @param {Buffer} payload */
const named=(type,key,payload)=>Buffer.concat([Buffer.from([type]),text(key),payload]);
/** @param {number} value */
const int=value=>{const b=Buffer.alloc(4);b.writeInt32BE(value);return b;};
/** @param {Buffer[]} fields */
const compound=fields=>Buffer.concat([...fields,Buffer.from([0])]);
/** @param {Buffer[]} fields */
const root=fields=>Buffer.concat([Buffer.from([10]),compound(fields)]);
/** @param {string} page */
const book=page=>compound([named(9,'pages',Buffer.concat([Buffer.from([8]),int(1),text(page)]))]);
/** @param {Buffer} bytes */
function setup(bytes){assert.equal(typeof wire.readComponentWireNbt,'function','new trusted wire entry has not been implemented');const budget=createComponentDecodeBudget();const tag=wire.readComponentWireNbt(bytes,budget);return createComponentDomainOps('nbt',tag,budget);}
test('真实wire数字名顺序及原始重复最后值经Ops读取',()=>{
 const ops=setup(root([named(3,'10',int(1)),named(3,'2',int(2)),named(3,'10',int(3)),named(3,'1',int(4))]));
 const pairs=ops.readMapEntries(ops.root);assert.deepEqual(pairs.map(p=>p.key),['1','2','10']);assert.equal(ops.numberToInt(pairs[2].value),3);
});
test('真实wire book alias进入raw Patch，重复partial保首可用来源但无完整资格',()=>{
 const ops=setup(root([named(10,'minecraft:writable_book_content',book('long')),named(10,'writable_book_content',book('short'))]));
 const p=ops.control.program();let partial;
 assert.throws(()=>p.run(p.map(()=>decodeRawItemDataComponentPatchTask(ops,ops.root),v=>{partial=v;return v;})),isComponentCodecDataError);
 const result=requireRawItemDataComponentPatch(partial,ops);assert.equal(/** @type {any} */(result.entries[0].value).pages[0].raw,'short');assert.throws(()=>requireCompleteRawItemDataComponentPatch(result,ops));assert.equal(ops.budget.usage().depth,0);
});
test('真实wire book/add-remove双序均按官方NBT遇见序得到remove',()=>{
 const fields=[named(10,'writable_book_content',book('r')),named(10,'!writable_book_content',compound([]))];
 for(const items of [fields,[...fields].reverse()]){const ops=setup(root(items));const result=decodeRawItemDataComponentPatch(ops,ops.root);assert.deepEqual(result.entries,[{type:'minecraft:writable_book_content',removed:true,value:null}]);assert.equal(requireCompleteRawItemDataComponentPatch(result,ops),result);}
});

import {createWireCursor,WireReadError} from '../src/adapters/minecraft/wireCursor.js';
import {createComponentNbtOps} from '../src/adapters/minecraft/componentNbtOps.js';
import {isComponentDecodeBudgetError} from '../src/adapters/minecraft/componentDecodeBudget.js';
import {createComponentCodecControl} from '../src/adapters/minecraft/componentCodecControl.js';
import {ComponentNbtEncounterError} from '../src/adapters/minecraft/componentNbtEncounter.js';

test('wire私有历史跨resize/重复，嵌套list裸Compound同名快照转移',()=>{
 const fields=Array.from({length:12},(_,i)=>named(3,'k'+i,int(i)));fields.push(named(3,'k0',int(100)),named(3,'k12',int(12)));
 const budget=createComponentDecodeBudget(),parsed=wire.readComponentWireNbt(root(fields),budget);
 assert.deepEqual(wire.readComponentWireNbtCompoundOrigin(parsed.value,budget)?.keys,Array.from({length:13},(_,i)=>'k'+i));
 const ops=createComponentDomainOps('nbt',parsed,budget);assert.equal(ops.numberToInt(ops.readField(ops.root,'k0')),100);assert.equal(ops.readMapEntries(ops.root).length,13);
 const nested=setup(root([named(9,'outer',Buffer.concat([Buffer.from([10]),int(1),compound([named(3,'10',int(10)),named(3,'2',int(2)),named(3,'__proto__',int(7))])]))]));
 const child=nested.readList(nested.readField(nested.root,'outer'))[0],view=nested.readMapEntries(child);
 assert.deepEqual(view.map(p=>p.key),['__proto__','2','10']);for(const pair of view)assert.equal(pair.value,nested.readField(child,pair.key));
 const before=nested.budget.usage();assert.equal(nested.readMapEntries(child),view);assert.equal(nested.budget.usage().nodes,before.nodes);
 assert.ok(Object.isFrozen(parsed)&&Object.isFrozen(parsed.value));assert.equal(budget.usage().depth,0);
});

test('恶意Buffer实例方法/getter不触发；Proxy/SAB拒绝；原输入后改不影响来源',()=>{
 const bytes=root([named(3,'a',int(7))]);let touched=0;
 for(const key of ['readUInt8','readInt32BE','readUInt16BE','slice','subarray','length','buffer','byteOffset'])Object.defineProperty(bytes,key,{get(){touched++;throw Error('input getter');}});
 const ops=setup(bytes);assert.equal(ops.numberToInt(ops.readField(ops.root,'a')),7);assert.equal(touched,0);
 bytes[bytes.byteLength-2]=9;assert.equal(ops.numberToInt(ops.readField(ops.root,'a')),7);
 for(const value of [new Proxy(Buffer.from('0a00','hex'),{}),Buffer.from(new SharedArrayBuffer(2))])assert.throws(()=>wire.readComponentWireNbt(value,createComponentDecodeBudget()),WireReadError);
});

test('旧mutable结果/复制/freeze/order属性均不能注册；跨预算/跨Ops硬拒',()=>{
 const bytes=root([named(3,'a',int(1))]),budget=createComponentDecodeBudget(),parsed=wire.readComponentWireNbt(bytes,budget);
 const old=wire.readWireNbt(createWireCursor(bytes),{materialize:true});assert.ok(old);old.value.a.value=2;Object.freeze(old.value.a);Object.freeze(old.value);Object.freeze(old);
 for(const fake of [old,Object.freeze({...parsed}),new Proxy(parsed,{}),Object.freeze({type:'compound',value:parsed.value,order:['a']})])assert.equal(wire.isParsedComponentWireNbtSource(fake),false);
 const legacy=createComponentDomainOps('nbt',old,budget);assert.throws(()=>legacy.readMapEntries(legacy.root),ComponentNbtEncounterError);
 assert.throws(()=>createComponentDomainOps('nbt',parsed,createComponentDecodeBudget()),isComponentDecodeBudgetError);
 const one=createComponentDomainOps('nbt',parsed,budget),two=createComponentDomainOps('nbt',parsed,budget);assert.throws(()=>two.readMapEntries(one.root));assert.notEqual(one.readMapEntries(one.root),two.readMapEntries(two.root));
 assert.equal(wire.readComponentWireNbtCompoundOrigin({...parsed.value},budget),undefined);
});

test('00/空compound真实签发；非法tag/MUTF/截断/负长/尾字节失败无根且深度归零',()=>{
 for(const hex of ['00','0a00']){const budget=createComponentDecodeBudget(),parsed=wire.readComponentWireNbt(Buffer.from(hex,'hex'),budget);assert.ok(wire.isParsedComponentWireNbtSource(parsed));assert.ok(Object.isFrozen(parsed));assert.throws(()=>createComponentDomainOps('nbt',parsed,createComponentDecodeBudget()),isComponentDecodeBudgetError);assert.equal(budget.usage().depth,0);}
 for(const hex of ['0d','0a','080001ff','0a03000161','07ffffffff','0a0000','090000000001']){
  const budget=createComponentDecodeBudget();let value;
  assert.throws(()=>{value=wire.readComponentWireNbt(Buffer.from(hex,'hex'),budget);},WireReadError);
  assert.equal(wire.isParsedComponentWireNbtSource(value),false);assert.equal(budget.usage().depth,0);assert.ok(budget.usage().nodes>0);
 }
 for(const bytes of [root([]),Buffer.from('090000000000','hex')]){
  const budget=createComponentDecodeBudget({maxDepth:0});assert.throws(()=>wire.readComponentWireNbt(bytes,budget),isComponentDecodeBudgetError);assert.equal(budget.usage().depth,0);
 }
 const nested=root([named(9,'l',Buffer.concat([Buffer.from([10]),int(1),compound([])]))]);const budget=createComponentDecodeBudget({maxDepth:2});assert.throws(()=>wire.readComponentWireNbt(nested,budget),isComponentDecodeBudgetError);assert.equal(budget.usage().depth,0);
});

test('MUTF单元与chunk计费，NUL/补充字符/孤立代理仍真实保留',()=>{
 for(const [hex,expected] of [['080002c080','\0'],['080006eda0bdedb880','😀'],['080003eda080','\ud800']]){const budget=createComponentDecodeBudget();assert.equal(wire.readComponentWireNbt(Buffer.from(hex,'hex'),budget).value,expected);}
 const textBytes=Buffer.alloc(1025,65),length=Buffer.from([4,1]);const budget=createComponentDecodeBudget();const value=wire.readComponentWireNbt(Buffer.concat([Buffer.from([8]),length,textBytes]),budget);assert.equal(value.value,'A'.repeat(1025));assert.equal(budget.usage().depth,0);
});

test('解析/快照转移/首次视图三阶段节点文本精确边界与差1；失败不退款不缓存',()=>{
 const bytes=Buffer.from('0a030001610000000100','hex');
 // 解析：固定cursor/context 51/523，根+任务栈8/27，compound+scope8/23，
 // 一字MUTF(含bytes视图/chunks/字符/ref/join)5/10，Tag任务+字段+history8/23，
 // origin4/34，冻结stack遍历4/3，根签发1/0 = 89节点643字节。
 // Ops快照+同名转移额外21/69；首次顺序算法+视图/cache额外31/43。
 for(const [stage,nodes,textBytes] of /** @type {const} */([['parse',89,643],['ops',110,712],['view',141,755]]))for(const less of ['none','nodes','text']){
  const budget=createComponentDecodeBudget({maxNodes:nodes-(less==='nodes'?1:0),maxTextBytes:textBytes-(less==='text'?1:0)}),control=createComponentCodecControl(budget);let fallback=false,finished;
  /** @type {ReturnType<typeof createComponentNbtOps>|undefined} */let ops;
  const run=()=>{const parsed=wire.readComponentWireNbt(bytes,budget);if(stage==='parse')return parsed;ops=createComponentNbtOps(parsed,{},budget);return stage==='ops'?ops:ops.readMapEntries(ops.root);};
  if(less==='none'){finished=run();assert.ok(finished);assert.equal(budget.usage().nodes,nodes);assert.equal(budget.usage().textBytes,textBytes);}
  else {assert.throws(()=>control.withAlternative(()=>{finished=run();return finished;},()=>{fallback=true;return null;}),isComponentDecodeBudgetError);assert.equal(finished,undefined);const used=budget.usage();assert.ok(used.nodes>0&&used.textBytes>0);assert.equal(budget.usage().nodes,used.nodes);if(stage==='view'&&ops){const current=ops;assert.throws(()=>current.readMapEntries(current.root),isComponentDecodeBudgetError);assert.ok(budget.usage().nodes>=used.nodes);}}
  assert.equal(fallback,false);assert.equal(budget.usage().depth,0);
 }
 // 独立Ops小限额不能被大的共享预算绕过。
 for(const [maxNodes,maxTextBytes] of [[20,69],[21,68],[20,40]]){const budget=createComponentDecodeBudget(),parsed=wire.readComponentWireNbt(bytes,budget);assert.throws(()=>createComponentNbtOps(parsed,{maxNodes,maxTextBytes},budget));assert.equal(budget.usage().depth,0);}
});

test('wire真实treeify和预算错误三optional硬传播；失败没有完整Patch资格',()=>{
 let keys=[''];for(let i=0;i<4;i++)keys=keys.flatMap(k=>[k+'Aa',k+'BB']);
 const ops=setup(root(keys.slice(0,11).map(k=>named(3,k,int(1))))),p=ops.control.program();
 for(const wrapper of /** @type {const} */(['optional','lenientOptional','strictOptional'])){
  assert.throws(()=>p.run(p[wrapper](true,()=>decodeRawItemDataComponentPatchTask(ops,ops.root))),e=>e instanceof ComponentNbtEncounterError&&e.reason==='treeBin');
  const budget=createComponentDecodeBudget({maxNodes:88}),program=createComponentCodecControl(budget).program();let value;
  assert.throws(()=>program.run(program[wrapper](true,()=>{value=wire.readComponentWireNbt(Buffer.from('0a030001610000000100','hex'),budget);return value;})),isComponentDecodeBudgetError);
  assert.equal(wire.isParsedComponentWireNbtSource(value),false);assert.equal(budget.usage().depth,0);
 }
 assert.equal(ops.budget.usage().depth,0);
});

import {readFileSync} from 'node:fs';
test('仅2项新增官方wire差分：raw重复夹键及嵌套Filterable列表',()=>{
 const reference=JSON.parse(readFileSync(new URL('./fixtures/wire-nbt-encounter-reference.json',import.meta.url),'utf8'));
 for(const row of reference.cases){const ops=setup(Buffer.from(row.hex,'hex'));assert.deepEqual(ops.readMapEntries(ops.root).map(p=>p.key),row.sourceOrder);const result=decodeRawItemDataComponentPatch(ops,ops.root);const bookEntry=result.entries.find(e=>e.type==='minecraft:writable_book_content');assert.ok(bookEntry&&!bookEntry.removed&&bookEntry.type==='minecraft:writable_book_content');assert.deepEqual(bookEntry.value.pages,row.encoded['minecraft:writable_book_content'].pages.map(/** @param {any} p */p=>({raw:p.raw,filtered:p.filtered??null})));}
});


test('Buffer原型链Proxy在Buffer.isBuffer前拒绝且不触trap、不签来源',()=>{
 let touched=0;const prototype=new Proxy(Buffer.prototype,{getPrototypeOf(){touched++;return Buffer.prototype;}});
 const bytes=Buffer.from([0]);Object.setPrototypeOf(bytes,prototype);
 const budget=createComponentDecodeBudget();let value;
 assert.throws(()=>{value=wire.readComponentWireNbt(bytes,budget);},WireReadError);
 assert.equal(touched,0);assert.equal(wire.isParsedComponentWireNbtSource(value),false);assert.equal(budget.usage().nodes,0);assert.equal(budget.usage().depth,0);
 // 合法、无Proxy的Buffer子原型仍兼容。
 const normal=Buffer.from([0]);Object.setPrototypeOf(normal,Object.create(Buffer.prototype));assert.equal(wire.readComponentWireNbt(normal,createComponentDecodeBudget()).type,'end');
});
