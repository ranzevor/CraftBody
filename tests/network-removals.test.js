import test from 'node:test';import assert from 'node:assert/strict';import {readFileSync} from 'node:fs';
import {createComponentDecodeBudget as budget,isComponentDecodeBudgetError} from '../src/adapters/minecraft/componentDecodeBudget.js';
import {decodeRemovalOnlyNetworkItem as decode,requireRemovalOnlyNetworkItem as requireValue,decodeZeroPatchNetworkItem,requireZeroPatchNetworkItem,requireBoundedItemStack} from '../src/adapters/minecraft/itemStackDomain.js';
import {createMinecraftInventory} from '../src/adapters/minecraft/minecraftInventory.js';import {createPlayerInventory} from '../src/inventory/playerInventory.js';
/** @param {unknown[]} [types] @param {number} [id] @param {number} [count] */const raw=(types=['max_stack_size'],id=1,count=128)=>({itemCount:count,itemId:id,addedComponentCount:0,removedComponentCount:types.length,components:[],removeComponents:types.map(type=>({type}))});
const scope={sessionRef:'removal',epoch:1,configurationEpoch:1,dimensionEpoch:1,entityRevision:1};
test('真实四项STREAM参考、三原型删除/重复/absent净Patch及mode隔离',()=>{
 const rows=readFileSync(new URL('./fixtures/removal-network-reference.jsonl',import.meta.url),'utf8').trim().split('\n').map(s=>JSON.parse(s));
 for(const row of rows){const input=raw(row.removedIds.map((/** @type {number} */x)=>x===1?'max_stack_size':'custom_name')),b=budget(),value=decode(input,b);assert.ok(value);assert.equal(value.count,row.count);assert.equal(value.components.find(e=>e.type==='minecraft:max_stack_size')?.value??1,row.max);assert.equal(value.patch.length,Object.keys(row.actualPatch).length);assert.equal(requireValue(value,input,b),value);assert.throws(()=>requireZeroPatchNetworkItem(value,input,b));assert.throws(()=>requireBoundedItemStack(value,{},input));assert.equal(decodeZeroPatchNetworkItem(input,budget()),null);}
 for(const id of [1,993,766])for(const types of [[],['custom_name'],['max_stack_size'],['max_stack_size','max_stack_size','custom_name']]){const input=raw(types,id,2147483647),b=budget(),v=decode(input,b);assert.ok(v);assert.equal(v.count,2147483647);assert.equal(v.components.length,types.includes('max_stack_size')?5:6);assert.equal(v.patch.length,types.includes('max_stack_size')?1:0);assert.ok(Object.isFrozen(v.patch));for(const p of v.patch){assert.deepEqual(p,{type:'minecraft:max_stack_size',removed:true,value:null});assert.ok(Object.isFrozen(p));}assert.throws(()=>requireValue(v,{...input},b));assert.throws(()=>requireValue(v,input,budget()));assert.throws(()=>requireValue({...v},input,b));assert.throws(()=>requireValue(new Proxy(v,{}),input,b));}
 const input=raw([]),b=budget(),zero=decodeZeroPatchNetworkItem(input,b);assert.throws(()=>requireValue(zero,input,b));
});
test('未知仍校验所有removal，短词法不归一、数字不认；Proxy/getter零触发',()=>{
 for(const type of ['unknown',1,5,2147483647])assert.equal(decode(raw([type]),budget()),null);
 for(const type of ['', 'minecraft:max_stack_size','MAX_STACK_SIZE','max-stack-size',-1,{},NaN,null])assert.throws(()=>decode(raw([type]),budget()),TypeError);
 let touched=0;const getter=Object.defineProperty({},'type',{get(){touched++;return 'max_stack_size';}}),proxy=new Proxy({type:'max_stack_size'},{ownKeys(){touched++;throw Error();}});
 for(const bad of [getter,proxy,{type:'max_stack_size',extra:true}])for(const id of [1,2]){const r=raw(['unknown'],id);r.removeComponents.push(/** @type {any} */(bad));r.removedComponentCount++;assert.throws(()=>decode(r,budget()),TypeError);}
 const addition={...raw(['unknown']),addedComponentCount:1,components:[new Proxy({},{get(){touched++;throw Error();}})]};assert.equal(decode(addition,budget()),null);addition.removeComponents.push(/** @type {any} */(getter));addition.removedComponentCount++;assert.throws(()=>decode(addition,budget()));assert.equal(touched,0);
});
test('删除新增预算精确边界，重复扫描不退款、不产生资格；旧zero额度保持',()=>{
 // 单max: zero83/477 + 原数组槽2/1 + removal描述符5/6 + patch4/16；结果数组大小对消 =>94/500。
 for(const which of ['exact','nodes','text']){const b=budget({maxNodes:94-(which==='nodes'?1:0),maxTextBytes:500-(which==='text'?1:0)}),input=raw();
 /** @type {unknown} */let value;
 if(which==='exact'){value=decode(input,b);assert.equal(b.usage().nodes,94);assert.equal(b.usage().textBytes,500);assert.equal(requireValue(value,input,b),value);}
 else{assert.throws(()=>{value=decode(input,b);},isComponentDecodeBudgetError);assert.throws(()=>requireValue(value,input,b));assert.ok(b.usage().nodes>0);const before=b.usage().nodes;assert.throws(()=>decode(input,b),isComponentDecodeBudgetError);assert.ok(b.usage().nodes>=before);}assert.equal(b.usage().depth,0);}
 const single=budget(),double=budget();decode(raw(),single);decode(raw(['max_stack_size','max_stack_size']),double);assert.equal(double.usage().nodes-single.usage().nodes,7);assert.equal(double.usage().textBytes-single.usage().textBytes,7);assert.ok(double.usage().steps>single.usage().steps);
 for(const [count,nodes,text] of [[10,157,564],[11,164,573]])for(const short of [false,true]){const b=budget({maxNodes:nodes,maxTextBytes:text-(short?1:0)});if(short)assert.throws(()=>decode(raw(Array.from({length:count},()=> 'max_stack_size')),b),isComponentDecodeBudgetError);else{decode(raw(Array.from({length:count},()=> 'max_stack_size')),b);assert.equal(b.usage().nodes,nodes);assert.equal(b.usage().textBytes,text);}}
 for(const steps of [82,81]){const b=budget({maxSteps:steps});if(steps===82){assert.ok(decode(raw(['max_stack_size','custom_name','max_stack_size']),b));assert.equal(b.usage().steps,82);}else assert.throws(()=>decode(raw(['max_stack_size','custom_name','max_stack_size']),b),isComponentDecodeBudgetError);assert.equal(b.usage().depth,0);}
 const low=budget({maxSteps:1});assert.throws(()=>decode(raw(),low),isComponentDecodeBudgetError);assert.equal(low.usage().depth,0);
});
test('removal window末槽/cursor预算失败原子，更新后scope decoder仍不可调用',()=>{
 const empty=()=>({itemCount:0});const packet=(/** @type {number} */n,items=Array.from({length:46},()=>raw()),carriedItem=raw())=>({sequence:n,windowId:0,stateId:n,items,carriedItem});
 // model94/500 + wrapper3/19 =97/519。
 for(const count of [46,47])for(const kind of ['nodes','text']){const inv=createMinecraftInventory(createPlayerInventory,{scope,isCurrent:()=>true,sequenceFloor:1},{maxNodes:kind==='nodes'?97*count-1:97*47,maxTextBytes:kind==='text'?519*count-1:519*47});inv.applyWindowItems(packet(2,/** @type {any} */(Array.from({length:46},empty)),/** @type {any} */(empty())));const before=inv.snapshot();assert.throws(()=>inv.applyWindowItems(packet(3)),isComponentDecodeBudgetError);assert.deepEqual(inv.snapshot(),before);inv.applySetSlot({sequence:3,windowId:0,stateId:3,slot:0,item:raw()});assert.equal(inv.snapshot().slots[0]?.kind,'resolved');}
});
