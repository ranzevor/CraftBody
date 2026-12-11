import {ItemDefaultProjectionPortError} from '../src/adapters/minecraft/itemMaxStackProjection.js';
import test from 'node:test';import assert from 'node:assert/strict';
import {createComponentDecodeBudget} from '../src/adapters/minecraft/componentDecodeBudget.js';
import {parseComponentJson} from '../src/adapters/minecraft/componentJson.js';
import {createComponentDomainOps} from '../src/adapters/minecraft/componentDomainOps.js';
import * as flat from '../src/adapters/minecraft/componentFlat.js';
import {requireCompleteComponentDomain,requireComponentDomain} from '../src/adapters/minecraft/componentDomain.js';
import {isComponentCodecDataError} from '../src/adapters/minecraft/componentCodecControl.js';
import {ComponentHoverPortError} from '../src/adapters/minecraft/componentHover.js';
import {decodeRawItemDataComponentPatch as decode} from '../src/adapters/minecraft/itemRawDataComponentPatch.js';
/** @param {unknown} value */
function source(value){const b=createComponentDecodeBudget();return createComponentDomainOps('json',parseComponentJson(JSON.stringify(value),b),b);}
test('custom_name真实STRING→FLAT→ComponentTask→raw Patch',()=>{const ops=source({custom_name:JSON.stringify({text:'name',extra:['tail']})});const v=/** @type {import('../src/adapters/minecraft/componentDomain.js').ComponentDomain} */(decode(ops,ops.root).entries[0].value);assert.equal(requireComponentDomain(v,ops.budget),v);assert.equal(/** @type {any} */(v.contents).text,'name');assert.equal(/** @type {any} */(v.siblings[0].contents).text,'tail');assert.throws(()=>requireCompleteComponentDomain(v));});
test('custom_name直接对象是数据错误而非成功或missing-port',()=>{const ops=source({custom_name:{text:'not-flat'}});assert.throws(()=>decode(ops,ops.root),isComponentCodecDataError);});
test('新FLAT任务不提前签独立根，原同步FLAT保留根成功',()=>{assert.equal(typeof flat.decodeFlatComponentTask,'function');const ops=source('hello'),p=ops.control.program();const task=flat.decodeFlatComponentTask(ops,ops.root);const value=p.run(task);assert.throws(()=>requireCompleteComponentDomain(value));assert.equal(/** @type {any} */(requireCompleteComponentDomain(flat.decodeFlatComponentDomain(ops,ops.root)).contents).text,'hello');});
test('custom_name内show_item保未知原型默认硬缺口',()=>{const ops=source({custom_name:JSON.stringify({text:'name',hoverEvent:{action:'show_item',contents:{id:'dirt'}}})});assert.throws(()=>decode(ops,ops.root),e=>e instanceof ItemDefaultProjectionPortError);assert.equal(ops.budget.usage().depth,0);});

import {readFileSync} from 'node:fs';
import {readComponentSnbtValue} from '../src/adapters/minecraft/componentSnbt.js';
import {readComponentWireNbt} from '../src/adapters/minecraft/wireNbt.js';
import {isComponentDecodeBudgetError} from '../src/adapters/minecraft/componentDecodeBudget.js';
import {decodeRawItemDataComponentPatchTask as patchTask,requireRawItemDataComponentPatch,requireCompleteRawItemDataComponentPatch} from '../src/adapters/minecraft/itemRawDataComponentPatch.js';
import {decodeRawItemComponentTask,requireDecodedItemStackPatchEntry,ItemDataComponentPortError} from '../src/adapters/minecraft/itemComponentDispatch.js';
import {Buffer} from 'node:buffer';
/** @param {string} input @param {'json'|'nbt'} kind */
function rawSource(input,kind){const budget=createComponentDecodeBudget();return createComponentDomainOps(kind,kind==='json'?parseComponentJson(input,budget):readComponentSnbtValue(input,budget).tag,budget);}
/** @param {ReturnType<typeof source>} ops */
function failed(ops){let partial;const p=ops.control.program();let message='';try{p.run(p.map(()=>patchTask(ops,ops.root),v=>{partial=v;return v;}));assert.fail('expected error');}catch(e){assert.ok(isComponentCodecDataError(e));message=/** @type {Error} */(e).message;}const value=requireRawItemDataComponentPatch(partial,ops);assert.throws(()=>requireCompleteRawItemDataComponentPatch(value,ops));assert.equal(ops.budget.usage().depth,0);return {value,message};}
/** @param {unknown} value */
function component(value){return /** @type {import('../src/adapters/minecraft/componentDomain.js').ComponentDomain} */(value);}
/** @param {unknown} value */
function literal(value){const c=component(value);assert.equal(c.contents.type,'text');return /** @type {{text:string}} */(c.contents).text;}

test('4条新增官方custom_name Patch差分：成功内容/对象失败/NBT内JSON BOOL/extra partial',()=>{
 const rows=JSON.parse(readFileSync(new URL('./fixtures/custom-name-reference.json',import.meta.url),'utf8')).cases;
 for(const row of rows){const ops=rawSource(row.input,row.ops);const result=row.success?decode(ops,ops.root):failed(ops).value;
  assert.equal(result.entries.length,row.count);if(row.count){const child=component(result.entries[0].value);assert.equal(literal(child),'name');assert.deepEqual(child.siblings.map(literal),row.siblings);assert.equal(child.style.bold,null);assert.throws(()=>requireCompleteComponentDomain(child));}
 }
});

test('真实SNBT与wire外string沿同预算转JSON；内对象extra保留',()=>{
 const inner='{"text":"name","extra":["tail"]}';
 const snbt=rawSource('{custom_name:'+JSON.stringify(inner)+'}','nbt');
 const name=Buffer.from('custom_name'),text=Buffer.from(inner),n=Buffer.alloc(2),t=Buffer.alloc(2);n.writeUInt16BE(name.length);t.writeUInt16BE(text.length);
 const bytes=Buffer.concat([Buffer.from([10,8]),n,name,t,text,Buffer.from([0])]),budget=createComponentDecodeBudget();
 const wire=createComponentDomainOps('nbt',readComponentWireNbt(bytes,budget),budget);
 for(const ops of [snbt,wire]){const value=component(decode(ops,ops.root).entries[0].value);assert.equal(literal(value),'name');assert.equal(literal(value.siblings[0]),'tail');assert.throws(()=>requireCompleteComponentDomain(value));assert.equal(ops.budget.usage().depth,0);}
});

test('alias success→partial丢本项错；partial→success保旧及首值，子partial不得独立展开',()=>{
 const good='{"text":"good"}',bad='{"text":"bad","extra":["tail",null]}';
 const duplicate=failed(source({custom_name:good,'minecraft:custom_name':'"other"'}));
 const forward=failed(source({custom_name:good,'minecraft:custom_name':bad}));assert.equal(forward.message,duplicate.message);assert.equal(literal(forward.value.entries[0].value),'good');
 const reverseOps=source({custom_name:bad,'minecraft:custom_name':good}),reverse=failed(reverseOps);assert.notEqual(reverse.message,duplicate.message);const child=component(reverse.value.entries[0].value);assert.equal(literal(child),'bad');assert.equal(literal(child.siblings[0]),'tail');assert.throws(()=>requireCompleteComponentDomain(child));assert.equal(requireComponentDomain(child,reverseOps.budget),child);
 const both=failed(source({custom_name:bad,'minecraft:custom_name':bad}));assert.equal(both.message,reverse.message);
});

test('任务建立不读payload/解析；范围先核；真实嵌套depth上限与错误清空',()=>{
 const ops=source(4),before=ops.budget.usage();const task=flat.decodeFlatComponentTask(ops,ops.root);const after=ops.budget.usage();assert.equal(after.nodes-before.nodes,1);assert.equal(after.textBytes,before.textBytes);assert.equal(after.depth,0);assert.throws(()=>ops.control.program().run(task),isComponentCodecDataError);
 for(const max of [-1,1.5,2147483648,NaN])assert.throws(()=>flat.decodeFlatComponentTask(ops,ops.root,max),TypeError);
 for(const [maxDepth,ok] of [[1,false],[2,true]]){const budget=createComponentDecodeBudget({maxDepth:/** @type {number} */(maxDepth)}),input=createComponentDomainOps('json',parseComponentJson('"x"',budget),budget);const run=()=>input.control.program().run(flat.decodeFlatComponentTask(input,input.root));if(ok)assert.equal(literal(run()),'x');else assert.throws(run,isComponentDecodeBudgetError);assert.equal(budget.usage().depth,0);}
 const utf=source('"😀"');assert.throws(()=>utf.control.program().run(flat.decodeFlatComponentTask(utf,utf.root,3)),isComponentCodecDataError);assert.equal(literal(utf.control.program().run(flat.decodeFlatComponentTask(utf,utf.root,4))),'😀');
});

test('Component按budget而Entry精确外Ops；同budget异Ops/跨budget/伪造/上下文不能借用',()=>{
 const ops=source('hello'),other=createComponentDomainOps('json',ops.root,ops.budget),p=ops.control.program();const entry=p.run(decodeRawItemComponentTask(ops,'custom_name',ops.root));assert.equal(requireDecodedItemStackPatchEntry(entry,ops),entry);assert.throws(()=>requireDecodedItemStackPatchEntry(entry,other));assert.throws(()=>requireDecodedItemStackPatchEntry({...entry},ops));assert.throws(()=>requireDecodedItemStackPatchEntry(new Proxy(entry,{}),ops));
 const foreign=source('hello');assert.throws(()=>foreign.control.program().run(flat.decodeFlatComponentTask(ops,ops.root)),isComponentDecodeBudgetError);assert.throws(()=>requireComponentDomain(entry.value,foreign.budget));
 let touched=0;const fake={get language(){touched++;throw Error('getter');}};assert.throws(()=>p.run(flat.decodeFlatComponentTask(ops,ops.root,2147483647,fake)));assert.equal(touched,0);assert.equal(ops.budget.usage().depth,0);
});

test('后继未实现/缺文本context/show_item/预算硬错三optional不吞',()=>{
 const cases=[source({custom_name:'hello',damage:1}),source({custom_name:JSON.stringify({text:'x',hoverEvent:{action:'show_entity',value:'{}'}})}),source({custom_name:JSON.stringify({text:'x',hoverEvent:{action:'show_item',contents:{id:'dirt'}}})})];
 for(const ops of cases)for(const wrapper of /** @type {const} */(['optional','lenientOptional','strictOptional'])){const p=ops.control.program();assert.throws(()=>p.run(p[wrapper](true,()=>patchTask(ops,ops.root))),e=>e instanceof ItemDataComponentPortError||e instanceof ComponentHoverPortError||e instanceof ItemDefaultProjectionPortError);assert.equal(ops.budget.usage().depth,0);}
 for(const wrapper of /** @type {const} */(['optional','lenientOptional','strictOptional'])){const ops=source('hello'),p=ops.control.program(),task=flat.decodeFlatComponentTask(ops,ops.root);ops.budget.reserve(ops.budget.remaining().maxNodes,0);assert.throws(()=>p.run(p[wrapper](true,()=>task)),isComponentDecodeBudgetError);assert.equal(ops.budget.usage().depth,0);}
});

test('FLAT任务与真实Entry新增预算精确边界/差1硬错不退款不授根资格',()=>{
 // 最小外JSON "x"源为3节点16字节。内层解析及Component生成/控制共享开销；
 // Entry比FLAT多规范键1/21、Entry4/16及8任务/帧节点，总差13/37。
 for(const [mode,nodes,textBytes] of /** @type {const} */([['flat',60,152],['entry',73,189]]))for(const less of ['none','nodes','text']){
  const budget=createComponentDecodeBudget({maxNodes:nodes-(less==='nodes'?1:0),maxTextBytes:textBytes-(less==='text'?1:0)}),ops=createComponentDomainOps('json',parseComponentJson('"x"',budget),budget);
  /** @type {any} */let result;let fallback=false;
  const run=()=>ops.control.program().run(mode==='flat'?flat.decodeFlatComponentTask(ops,ops.root):decodeRawItemComponentTask(ops,'custom_name',ops.root));
  if(less==='none'){result=run();assert.equal(budget.usage().nodes,nodes);assert.equal(budget.usage().textBytes,textBytes);assert.throws(()=>requireCompleteComponentDomain(mode==='flat'?result:result.value));}
  else{assert.throws(()=>ops.control.withAlternative(()=>{result=run();return result;},()=>{fallback=true;return null;}),isComponentDecodeBudgetError);assert.equal(result,undefined);assert.ok(budget.usage().nodes>3);assert.ok(budget.usage().textBytes>16);}
  assert.equal(fallback,false);assert.equal(budget.usage().depth,0);
 }
});

import {readItemStackEnvelope} from '../src/adapters/minecraft/itemStackEnvelope.js';
import {decodeItemStackPatchEntryTask} from '../src/adapters/minecraft/itemComponentDispatch.js';
test('真实envelope单项生产分派消费STRING，不能复用旧对象组合示例代替CODEC',()=>{
 for(const payload of ['hello',{text:'not-flat'}]){const ops=source({id:'stone',components:{custom_name:payload}}),envelope=readItemStackEnvelope(ops,ops.root),p=ops.control.program();
  const run=()=>p.run(decodeItemStackPatchEntryTask(ops,envelope,0));
  if(typeof payload==='string'){const entry=requireDecodedItemStackPatchEntry(run(),ops);assert.equal(literal(entry.value),'hello');assert.throws(()=>requireCompleteComponentDomain(entry.value));}
  else assert.throws(run,isComponentCodecDataError);
 }
});
