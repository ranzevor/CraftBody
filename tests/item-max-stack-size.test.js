import test from 'node:test';import assert from 'node:assert/strict';
import {createComponentDecodeBudget,isComponentDecodeBudgetError} from '../src/adapters/minecraft/componentDecodeBudget.js';
import {parseComponentJson} from '../src/adapters/minecraft/componentJson.js';
import {readComponentSnbtValue} from '../src/adapters/minecraft/componentSnbt.js';
import {readComponentWireNbt} from '../src/adapters/minecraft/wireNbt.js';
import {createComponentDomainOps} from '../src/adapters/minecraft/componentDomainOps.js';
import {isComponentCodecDataError} from '../src/adapters/minecraft/componentCodecControl.js';
import {decodeRawItemDataComponentPatch as decode,decodeRawItemDataComponentPatchTask as task,requireRawItemDataComponentPatch,requireCompleteRawItemDataComponentPatch} from '../src/adapters/minecraft/itemRawDataComponentPatch.js';
import {decodeRawItemComponentTask,requireDecodedItemStackPatchEntry,ItemDataComponentPortError,decodeItemStackPatchEntry} from '../src/adapters/minecraft/itemComponentDispatch.js';
import {readItemStackEnvelope} from '../src/adapters/minecraft/itemStackEnvelope.js';
import {readFileSync} from 'node:fs';import {Buffer} from 'node:buffer';
/** @param {string} raw @param {'json'|'nbt'} [kind] */
function source(raw,kind='json'){const b=createComponentDecodeBudget();return createComponentDomainOps(kind,kind==='json'?parseComponentJson(raw,b):readComponentSnbtValue(raw,b).tag,b);}
/** @param {ReturnType<typeof source>} ops */
function failed(ops){const p=ops.control.program();let partial,message='';assert.throws(()=>p.run(p.map(()=>task(ops,ops.root),v=>{partial=v;return v;})),e=>{assert.ok(isComponentCodecDataError(e));message=/** @type {Error} */(e).message;return true;});const value=requireRawItemDataComponentPatch(partial,ops);assert.throws(()=>requireCompleteRawItemDataComponentPatch(value,ops));assert.equal(ops.budget.usage().depth,0);return {value,message};}

test('max_stack_size真实分派先Java intValue再范围，成功保显式数值',()=>{
 for(const [raw,value] of [['1',1],['99',99],['99.9',99],['4294967297',1]]){const ops=source('{"max_stack_size":'+raw+'}');const result=decode(ops,ops.root);assert.deepEqual(result.entries,[{type:'minecraft:max_stack_size',removed:false,value}]);assert.equal(requireCompleteRawItemDataComponentPatch(result,ops),result);}
});

test('4官方必要差分核范围/类型失败无组件值，整个Patch仍空partial',()=>{
 const rows=JSON.parse(readFileSync(new URL('./fixtures/max-stack-size-reference.json',import.meta.url),'utf8')).cases;
 for(const row of rows){const ops=source(row.input,row.ops);const result=row.success?decode(ops,ops.root):failed(ops).value;assert.deepEqual(result.entries,row.values.map(/** @param {number} value */value=>({type:'minecraft:max_stack_size',removed:false,value})));}
 for(const raw of ['0','100','-0.5','true','"1"','{}']){const ops=source(raw),p=ops.control.program();let partial;assert.throws(()=>p.run(p.map(()=>decodeRawItemComponentTask(ops,'max_stack_size',ops.root),v=>{partial=v;return v;})),isComponentCodecDataError);assert.equal(partial,undefined);assert.equal(ops.budget.usage().depth,0);}
});

test('JSON词素截断低位与NBTlong低32/浮点截断饱和区别保持，wire真实消费',()=>{
 for(const [raw,expected] of [['{max_stack_size:4294967297L}',1],['{max_stack_size:99.9f}',99],['{max_stack_size:1b}',1]]){const ops=source(/** @type {string} */(raw),'nbt');assert.equal(decode(ops,ops.root).entries[0].value,expected);}
 assert.deepEqual(failed(source('{max_stack_size:4294967297.0d}','nbt')).value.entries,[]);
 const ops=source('{"max_stack_size":4294967297.9}');assert.equal(decode(ops,ops.root).entries[0].value,1);
 const bytes=Buffer.from('0a01000e6d61785f737461636b5f73697a650100','hex'),budget=createComponentDecodeBudget(),wire=createComponentDomainOps('nbt',readComponentWireNbt(bytes,budget),budget);assert.equal(decode(wire,wire.root).entries[0].value,1);
});

test('bad→valid alias及反序均无错误duplicate；有值alias首值，add/remove双序',()=>{
 for(const raw of ['{"max_stack_size":100,"minecraft:max_stack_size":2}','{"minecraft:max_stack_size":2,"max_stack_size":100}']){const result=failed(source(raw));assert.deepEqual(result.value.entries,[{type:'minecraft:max_stack_size',removed:false,value:2}]);assert.equal(result.message,'最大堆叠数量需要在1至99范围内。');}
 for(const [a,b] of [[1,2],[2,1]]){const result=failed(source('{"max_stack_size":'+a+',"minecraft:max_stack_size":'+b+'}'));assert.equal(result.value.entries[0].value,a);assert.match(result.message,/重复/);}
 for(const [raw,removed,value] of [['{"max_stack_size":2,"!max_stack_size":{}}',true,null],['{"!max_stack_size":{},"max_stack_size":2}',false,2]]){const ops=source(/** @type {string} */(raw)),result=decode(ops,ops.root);assert.deepEqual(result.entries,[{type:'minecraft:max_stack_size',removed,value}]);}
});

test('移除只核map不跑add，envelope真实数值入口；后继硬缺不被3optional吞',()=>{
 const remove=source('{"!max_stack_size":{"ignored":true}}');assert.equal(decode(remove,remove.root).entries[0].removed,true);assert.deepEqual(failed(source('{"!max_stack_size":1}')).value.entries,[]);
 const ops=source('{"id":"stone","components":{"max_stack_size":99.9}}'),envelope=readItemStackEnvelope(ops,ops.root);assert.equal(decodeItemStackPatchEntry(ops,envelope,0).value,99);
 for(const wrapper of /** @type {const} */(['optional','lenientOptional','strictOptional'])){const input=source('{"max_stack_size":100,"damage":1,"!damage":{}}'),p=input.control.program();assert.throws(()=>p.run(p[wrapper](true,()=>task(input,input.root))),ItemDataComponentPortError);assert.equal(input.budget.usage().depth,0);}
});

test('Entry精确外Ops签发，samebudget异Ops/跨预算/复制Proxy伪造不可借用',()=>{
 const ops=source('1'),other=createComponentDomainOps('json',ops.root,ops.budget),p=ops.control.program(),value=p.run(decodeRawItemComponentTask(ops,'max_stack_size',ops.root));assert.equal(requireDecodedItemStackPatchEntry(value,ops),value);
 for(const [v,o] of [[value,other],[{...value},ops],[new Proxy(value,{}),ops],[Object.freeze({type:'minecraft:max_stack_size',removed:false,value:1}),ops]])assert.throws(()=>requireDecodedItemStackPatchEntry(v,o));
 const foreign=source('1');assert.throws(()=>foreign.control.program().run(decodeRawItemComponentTask(ops,'max_stack_size',ops.root)),isComponentDecodeBudgetError);assert.equal(ops.budget.usage().depth,0);
});

test('节点文本精确边界与差1，数值原叶不重复正文；失败不退款/资格且optional硬拒',()=>{
 // 外JSON数值1:3节点17文本。规范键1/24、Entry4/16、任务与帧6/0，总14/57。
 for(const less of ['none','nodes','text']){const budget=createComponentDecodeBudget({maxNodes:14-(less==='nodes'?1:0),maxTextBytes:57-(less==='text'?1:0)}),ops=createComponentDomainOps('json',parseComponentJson('1',budget),budget);let fallback=false;
  /** @type {unknown} */let result;
  const run=()=>ops.control.program().run(decodeRawItemComponentTask(ops,'max_stack_size',ops.root));
  if(less==='none'){result=run();assert.equal(requireDecodedItemStackPatchEntry(result,ops),result);assert.equal(budget.usage().nodes,14);assert.equal(budget.usage().textBytes,57);}
  else{assert.throws(()=>ops.control.withAlternative(()=>{result=run();return result;},()=>{fallback=true;return null;}),isComponentDecodeBudgetError);assert.equal(result,undefined);assert.equal(budget.usage().nodes,10);assert.equal(budget.usage().textBytes,41);assert.throws(()=>requireDecodedItemStackPatchEntry(result,ops));}
  assert.equal(fallback,false);assert.equal(budget.usage().depth,0);
 }
 for(const wrapper of /** @type {const} */(['optional','lenientOptional','strictOptional'])){const ops=source('1'),p=ops.control.program(),job=decodeRawItemComponentTask(ops,'max_stack_size',ops.root);ops.budget.reserve(ops.budget.remaining().maxNodes,0);assert.throws(()=>p.run(p[wrapper](true,()=>job)),isComponentDecodeBudgetError);assert.equal(ops.budget.usage().depth,0);}
});
