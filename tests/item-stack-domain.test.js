import test from 'node:test';import assert from 'node:assert/strict';import {readFileSync} from 'node:fs';import {spawnSync} from 'node:child_process';import {Buffer} from 'node:buffer';
import {createComponentDecodeBudget,isComponentDecodeBudgetError} from '../src/adapters/minecraft/componentDecodeBudget.js';
import {parseComponentJson} from '../src/adapters/minecraft/componentJson.js';
import {createComponentDomainOps} from '../src/adapters/minecraft/componentDomainOps.js';
import {readComponentSnbtValue} from '../src/adapters/minecraft/componentSnbt.js';
import {readComponentWireNbt} from '../src/adapters/minecraft/wireNbt.js';
import {isComponentCodecDataError} from '../src/adapters/minecraft/componentCodecControl.js';
import {decodeBoundedItemStack as decode,decodeBoundedItemStackTask as task,requireBoundedItemStack as requireValue,requireCompleteBoundedItemStack as complete} from '../src/adapters/minecraft/itemStackDomain.js';
import {ItemDefaultProjectionPortError} from '../src/adapters/minecraft/itemMaxStackProjection.js';
import {ItemDataComponentPortError} from '../src/adapters/minecraft/itemComponentDispatch.js';
import {decodeComponentHoverEvent,decodeComponentHoverTask,ComponentHoverPortError} from '../src/adapters/minecraft/componentHover.js';
import {requireCompleteComponentDomain} from '../src/adapters/minecraft/componentDomain.js';
/** @param {string} raw @param {'json'|'nbt'} [kind] @param {import('../src/adapters/minecraft/componentDecodeBudget.js').ComponentBudgetOptions} [limits] */
function source(raw,kind='json',limits={}){const b=createComponentDecodeBudget(limits);return createComponentDomainOps(kind,kind==='json'?parseComponentJson(raw,b):readComponentSnbtValue(raw,b).tag,b);}
/** @param {ReturnType<typeof source>} ops @param {'full'|'strict'|'simple'} [variant] */
function failed(ops,variant='full'){const p=ops.control.program();
/** @type {unknown} */let partial;
assert.throws(()=>p.run(p.map(()=>task(ops,ops.root,variant),v=>{partial=v;return v;})),isComponentCodecDataError);assert.throws(()=>complete(partial,ops,ops.root,variant));assert.equal(ops.budget.usage().depth,0);return partial;}
/** @param {import('../src/adapters/minecraft/itemStackDomain.js').BoundedItemStack} v @param {string} name */
function get(v,name){return v.components.find(e=>e.type==='minecraft:'+name)?.value;}

test('3官方全默认快照：6typed值全冻结，tooltip与derived lore保留且damage/container真实缺失',()=>{
 const rows=readFileSync(new URL('./fixtures/bounded-item-reference.jsonl',import.meta.url),'utf8').trim().split('\n').map(s=>JSON.parse(s));
 for(const row of rows.filter(r=>r.kind==='defaults')){const ops=source(JSON.stringify({id:row.id})),v=decode(ops,ops.root);assert.equal(v.components.length,6);assert.equal(get(v,'max_stack_size'),row.defaults['minecraft:max_stack_size']);assert.deepEqual(get(v,'lore'),{lines:[],styledLines:[]});assert.deepEqual(get(v,'enchantments'),{levels:[],showInTooltip:true});assert.deepEqual(get(v,'attribute_modifiers'),{modifiers:[],showInTooltip:true});assert.equal(get(v,'repair_cost'),0);assert.equal(get(v,'rarity'),'common');assert.equal(get(v,'max_damage'),undefined);assert.equal(get(v,'container'),undefined);
 for(const e of v.components){assert.ok(Object.isFrozen(e));if(e.value&&typeof e.value==='object'){assert.ok(Object.isFrozen(e.value));for(const x of Object.values(e.value))if(typeof x==='object')assert.ok(Object.isFrozen(x));}}assert.equal(complete(v,ops,ops.root),v);}
});
test('6官方FULL/STRICT边界：超限FULL成功STRICT无partial，非map默认partial保失败',()=>{
 const rows=readFileSync(new URL('./fixtures/bounded-item-reference.jsonl',import.meta.url),'utf8').trim().split('\n').map(s=>JSON.parse(s));
 for(const row of rows.filter(r=>r.kind==='boundary'))for(const variant of /** @type {const} */(['full','strict'])){const ops=source(JSON.stringify(row.input)),expected=row[variant],value=expected.success?decode(ops,ops.root,variant):failed(ops,variant);assert.equal(value!==undefined,expected.hasValue);if(value){const v=requireValue(value,ops,ops.root,variant);assert.equal(v.count,expected.count);assert.equal(get(v,'max_stack_size')??1,expected.max);}}
 const ops=source('{"id":"stone","count":65,"components":1}');assert.equal(failed(ops,'strict'),undefined);
});
test('默认差量规范化：absent removal消，present保留，max同值消，其他真实patch保留',()=>{
 const ops=source('{"id":"stone","components":{"!damage":{},"!lore":{},"max_stack_size":64,"writable_book_content":{}}}'),v=decode(ops,ops.root);assert.equal(get(v,'lore'),undefined);assert.equal(v.patch.length,2);assert.deepEqual(v.patch.map(e=>e.type).sort(),['minecraft:lore','minecraft:writable_book_content']);
 const removed=source('{"id":"minecart","count":2,"components":{"!max_stack_size":{}}}');const full=decode(removed,removed.root);assert.equal(get(full,'max_stack_size'),undefined);assert.equal(full.patch[0].removed,true);assert.equal(failed(removed,'strict'),undefined);
});
test('count缺失/非法回退，有效超限保留；字段数据错继续后继hard，未知item即override也hard',()=>{
 for(const raw of ['',' ,"count":0',' ,"count":100',' ,"count":"bad"',' ,"count":null']){const ops=source('{"id":"stone"'+raw+'}');assert.equal(decode(ops,ops.root).count,1);}
 const invalid=source('{"id":"air","components":{"damage":1}}');assert.throws(()=>decode(invalid,invalid.root),ItemDataComponentPortError);
 const unknown=source('{"id":"dirt","count":1,"components":{"max_stack_size":1}}');assert.throws(()=>decode(unknown,unknown.root),ItemDefaultProjectionPortError);assert.equal(unknown.budget.usage().depth,0);
});
test('精确variant/Ops/input签发；FULL完成不等于STRICT，任务及copy/proxy无根资格',()=>{
 const ops=source('[{"id":"stone"},{"id":"minecart"}]'),[a,b]=ops.readList(ops.root),v=decode(ops,a),other=createComponentDomainOps('json',ops.root,ops.budget);assert.throws(()=>complete(v,ops,a,'strict'));assert.throws(()=>requireValue(v,ops,b));assert.throws(()=>requireValue(v,other,a));assert.throws(()=>requireValue({...v},ops,a));let touched=0;assert.throws(()=>requireValue(new Proxy(v,{get(){touched++;throw Error();}}),ops,a));assert.equal(touched,0);const child=ops.control.program().run(task(ops,b));assert.equal(requireValue(child,ops,b).count,1);assert.throws(()=>complete(child,ops,b));
});
test('真实现代hover FULL先SIMPLE备选，count65不以STRICT拒；partial选FULL且双错不造值',()=>{
 for(const contents of [{id:'stone',count:65},'ender_pearl']){const ops=source(JSON.stringify({action:'show_item',contents})),event=decodeComponentHoverEvent(ops,ops.root);assert.equal(event.action,'show_item');const v=/** @type {import('../src/adapters/minecraft/itemStackDomain.js').BoundedItemStack} */(event.value);assert.equal(v.count,typeof contents==='string'?1:65);const input=ops.readField(ops.root,'contents');assert.equal(requireValue(v,ops,input,typeof contents==='string'?'simple':'full'),v);assert.throws(()=>complete(v,ops,input,typeof contents==='string'?'simple':'full'));}
 const ops=source('{"action":"show_item","contents":{"id":"stone","components":1}}'),p=ops.control.program();let partial;assert.throws(()=>p.run(p.map(()=>decodeComponentHoverTask(ops,ops.root),v=>{partial=v;return v;})),isComponentCodecDataError);assert.equal(/** @type {any} */(partial).value.id,'minecraft:stone');
 for(const contents of [1,{id:'air'}]){const bad=source(JSON.stringify({action:'show_item',contents}));assert.throws(()=>decodeComponentHoverEvent(bad,bad.root),isComponentCodecDataError);}
 const legacy=source('{"action":"show_item","value":"{}"}');assert.throws(()=>decodeComponentHoverEvent(legacy,legacy.root),ComponentHoverPortError);
});
test('custom_name FLAT→Component→show_item真实嵌套值，无子Component/ItemStack根升级',()=>{
 const name=JSON.stringify({text:'outer',hoverEvent:{action:'show_item',contents:{id:'minecart'}}}),ops=source(JSON.stringify({id:'stone',components:{custom_name:name}})),v=decode(ops,ops.root),component=/** @type {import('../src/adapters/minecraft/componentDomain.js').ComponentDomain} */(get(v,'custom_name'));
 assert.throws(()=>requireCompleteComponentDomain(component));const event=/** @type {any} */(component.style).hoverEvent;assert.equal(event.action,'show_item');assert.equal(event.value.id,'minecraft:minecart');assert.equal(get(event.value,'max_stack_size'),1);assert.equal(ops.budget.usage().depth,0);
});
test('JSON/SNBT/wire真实入口；公开模块独立import不因环触发初始化异常',()=>{
 const snbt=source('{id:"stone",components:{max_stack_size:2}}','nbt');assert.equal(get(decode(snbt,snbt.root),'max_stack_size'),2);
 const b=createComponentDecodeBudget(),wire=createComponentDomainOps('nbt',readComponentWireNbt(Buffer.from('0a0800026964000573746f6e6500','hex'),b),b);assert.equal(decode(wire,wire.root).components.length,6);
 for(const name of ['itemStackDomain','componentHover','componentDomain','componentFlat','itemComponentDispatch']){const url=new URL('../src/adapters/minecraft/'+name+'.js',import.meta.url).href,r=spawnSync(process.execPath,['--input-type=module','-e','await import('+JSON.stringify(url)+')'],{encoding:'utf8'});assert.equal(r.status,0,r.stderr);}
});
test('FULL真实partial经STRICT通过仍失败，超限丢partial；alias先值保留且后继hard传播',()=>{
 const good=source('{"id":"stone","count":2,"components":{"max_stack_size":3,"minecraft:max_stack_size":4}}'),v=requireValue(failed(good,'strict'),good,good.root,'strict');assert.equal(get(v,'max_stack_size'),3);assert.throws(()=>complete(v,good,good.root,'strict'));
 const bad=source('{"id":"stone","count":4,"components":{"max_stack_size":3,"minecraft:max_stack_size":4}}');assert.equal(failed(bad,'strict'),undefined);
 for(const wrapper of /** @type {const} */(['optional','lenientOptional','strictOptional'])){const ops=source('{"id":"stone","components":{"max_stack_size":100,"damage":1}}'),p=ops.control.program();assert.throws(()=>p.run(p[wrapper](true,()=>task(ops,ops.root))),ItemDataComponentPortError);assert.equal(ops.budget.usage().depth,0);}
});
test('默认map、最终patch数组与根分配预算差1均不退款、不签资格、不走alternative',()=>{
 // 无patch:源10/48；任务、字段、规范id及缺count错误到44/70；六默认39/243。
 // 默认末entry原子3/25从80/288到83/313；effective map+slots7、normalized map1；
 // components数组7/6到98/319、空patch数组1/0到99/319；根与来源10/43到109/362。
 // override:默认起118/248，六默认39/243，copy+normalized8/0，覆盖5/9，components7/6，patch2/1，根10/43。
 const cases=[{raw:'{"id":"stone"}',nodes:109,text:362,stages:[{n:82,t:312,usedN:80,usedT:288},{n:108,t:361,usedN:99,usedT:319}]},{raw:'{"id":"stone","components":{"max_stack_size":2}}',nodes:189,text:550,stages:[{n:178,t:506,usedN:177,usedT:506},{n:188,t:549,usedN:179,usedT:507}]}];
 for(const c of cases){const exact=source(c.raw,'json',{maxNodes:c.nodes,maxTextBytes:c.text});decode(exact,exact.root);assert.equal(exact.budget.usage().nodes,c.nodes);assert.equal(exact.budget.usage().textBytes,c.text);
  for(const stage of c.stages)for(const dimension of ['nodes','text']){const ops=source(c.raw,'json',{maxNodes:dimension==='nodes'?stage.n:c.nodes,maxTextBytes:dimension==='text'?stage.t:c.text});let fallback=false;
   /** @type {unknown} */let value;
   assert.throws(()=>ops.control.withAlternative(()=>{value=decode(ops,ops.root);return value;},()=>{fallback=true;return null;}),isComponentDecodeBudgetError);assert.equal(fallback,false);assert.equal(value,undefined);assert.equal(ops.budget.usage().nodes,stage.usedN);assert.equal(ops.budget.usage().textBytes,stage.usedT);assert.equal(ops.budget.usage().depth,0);assert.throws(()=>complete(value,ops,ops.root));
  }
 }
});
test('递归custom_name/show_item同预算深度硬拒，optional不吞且失败无缓存',()=>{
 let input=/** @type {any} */({id:'minecart'});for(let i=0;i<4;i++)input={id:'stone',components:{custom_name:JSON.stringify({text:'nested',hoverEvent:{action:'show_item',contents:input}})}};
 for(const wrapper of /** @type {const} */(['optional','lenientOptional','strictOptional'])){const ops=source(JSON.stringify(input),'json',{maxDepth:8}),p=ops.control.program();assert.throws(()=>p.run(p[wrapper](true,()=>task(ops,ops.root))),isComponentDecodeBudgetError);assert.equal(ops.budget.usage().depth,0);const used=ops.budget.usage().nodes;assert.throws(()=>p.run(task(ops,ops.root)),isComponentDecodeBudgetError);assert.ok(ops.budget.usage().nodes>used);assert.equal(ops.budget.usage().depth,0);}
});
