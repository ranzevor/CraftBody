import test from 'node:test';import assert from 'node:assert/strict';import {readFileSync} from 'node:fs';
import {createComponentDecodeBudget as budget,isComponentDecodeBudgetError} from '../src/adapters/minecraft/componentDecodeBudget.js';
import {decodeMaxStackNetworkItem as decode,requireMaxStackNetworkItem as requireValue,decodeRemovalOnlyNetworkItem,requireRemovalOnlyNetworkItem,decodeZeroPatchNetworkItem,requireZeroPatchNetworkItem,requireBoundedItemStack} from '../src/adapters/minecraft/itemStackDomain.js';
import {createMinecraftInventory} from '../src/adapters/minecraft/minecraftInventory.js';import {createPlayerInventory} from '../src/inventory/playerInventory.js';
/** @param {unknown[]} [values] @param {boolean} [remove] @param {number} [id] */const raw=(values=[0],remove=false,id=1)=>({itemCount:128,itemId:id,addedComponentCount:values.length,removedComponentCount:remove?1:0,components:values.map(data=>({type:'max_stack_size',data})),removeComponents:remove?[{type:'max_stack_size'}]:[]});
test('网络max八项官方结果，0/负数保真、重复最后值和remove后覆盖；三物品默认等价',()=>{
 const rows=readFileSync(new URL('./fixtures/max-addition-network-reference.jsonl',import.meta.url),'utf8').trim().split('\n').map(s=>JSON.parse(s));
 for(const row of rows){const input=raw(row.addedValues,row.removeMax),b=budget(),v=decode(input,b);assert.ok(v);assert.equal(v.count,row.count);assert.equal(v.components.find(e=>e.type==='minecraft:max_stack_size')?.value??1,row.max);assert.equal(v.patch.length,row.patchState==='missing'?0:1);if(row.patchState!=='missing')assert.deepEqual(v.patch[0],{type:'minecraft:max_stack_size',removed:row.patchState==='remove',value:row.patchValue});assert.equal(requireValue(v,input,b),v);assert.equal(decodeRemovalOnlyNetworkItem(input,budget()),null);}
 for(const [id,def] of [[1,64],[993,16],[766,1]]){const input=raw([def],false,id),b=budget(),v=decode(input,b);assert.ok(v);assert.equal(v.patch.length,0);assert.equal(v.components.find(e=>e.type==='minecraft:max_stack_size')?.value,def);for(const requireOld of [requireZeroPatchNetworkItem,requireRemovalOnlyNetworkItem])assert.throws(()=>requireOld(v,input,b));assert.throws(()=>requireBoundedItemStack(v,{},input));assert.throws(()=>requireValue(v,{...input},b));assert.throws(()=>requireValue(v,input,budget()));assert.throws(()=>requireValue({...v},input,b));assert.throws(()=>requireValue(new Proxy(v,{}),input,b));}
 const r=raw([]),b=budget();assert.throws(()=>requireValue(decodeZeroPatchNetworkItem(r,b),r,b));assert.throws(()=>requireValue(decodeRemovalOnlyNetworkItem(r,b),r,b));
});
test('所有add先真实检查，unknown/ID/后remove不能掩盖非法；未知payload不触',()=>{
 for(const data of [2147483648,-2147483649,1.5,NaN,true,'0',null,1n])for(const remove of [false,true])for(const id of [1,2])assert.throws(()=>decode(raw([data],remove,id),budget()),TypeError);
 let touched=0;const unknown=new Proxy({},{get(){touched++;throw Error();},ownKeys(){touched++;throw Error();}});
 const input=raw();input.components=[{type:'unknown',data:unknown}];assert.equal(decode(input,budget()),null);input.components.push({type:'max_stack_size',data:'bad'});input.addedComponentCount++;assert.throws(()=>decode(input,budget()),TypeError);
 for(const bad of [new Proxy({},{ownKeys(){touched++;throw Error();}}),Object.defineProperty({type:'max_stack_size'},'data',{get(){touched++;return 0;}}),{type:'max_stack_size',data:0,extra:1}]){const r=raw();r.components=[/** @type {any} */(bad)];assert.throws(()=>decode(r,budget()),TypeError);}assert.equal(touched,0);
 for(const type of [1,'unknown']){const r=raw();r.components[0]=/** @type {any} */({type,data:unknown});assert.equal(decode(r,budget()),null);}
 for(const type of ['minecraft:max_stack_size','MAX_STACK_SIZE','',-1,{}]){const r=raw();r.components[0]=/** @type {any} */({type,data:0});assert.throws(()=>decode(r,budget()),TypeError);}
});
test('addition精确预算差1、不退款和重复索引计费',()=>{
 // zero83/477 + 原array2/1 + addition描述符7/11 + effective3/9 + patch4/16 + patcharray1/1 =100/515。
 for(const [n,nodes,text] of [[1,100,515],[10,181,624],[11,190,638]])for(const kind of ['exact','nodes','text']){const b=budget({maxNodes:nodes-(kind==='nodes'?1:0),maxTextBytes:text-(kind==='text'?1:0)}),input=raw(Array.from({length:n},()=>0));
 if(kind==='exact'){assert.ok(decode(input,b));assert.equal(b.usage().nodes,nodes);assert.equal(b.usage().textBytes,text);}else{assert.throws(()=>decode(input,b),isComponentDecodeBudgetError);const usage=b.usage();assert.ok(usage.nodes>0);assert.throws(()=>decode(input,b),isComponentDecodeBudgetError);assert.ok(b.usage().nodes>=usage.nodes);}assert.equal(b.usage().depth,0);}
});
test('add/add/remove精确87step成功86失败且不签发',()=>{
 for(const steps of [87,86]){const b=budget({maxSteps:steps}),input=raw([0,-2147483648],true);
 if(steps===87){assert.ok(decode(input,b));assert.equal(b.usage().steps,87);}else assert.throws(()=>decode(input,b),isComponentDecodeBudgetError);assert.equal(b.usage().depth,0);}
});
test('addition末slot/cursor共享预算失败全状态不变，fresh包可恢复',()=>{
 const scope={sessionRef:'max-network',epoch:1,configurationEpoch:1,dimensionEpoch:1,entityRevision:1};
 for(const n of [46,47])for(const dim of ['nodes','text']){const inv=createMinecraftInventory(createPlayerInventory,{scope,isCurrent:()=>true,sequenceFloor:1},{maxNodes:dim==='nodes'?103*n-1:103*47,maxTextBytes:dim==='text'?534*n-1:534*47});inv.applyWindowItems({sequence:2,windowId:0,stateId:2,items:Array.from({length:46},()=>({itemCount:0})),carriedItem:{itemCount:0}});const before=inv.snapshot();assert.throws(()=>inv.applyWindowItems({sequence:3,windowId:0,stateId:3,items:Array.from({length:46},()=>raw()),carriedItem:raw()}),isComponentDecodeBudgetError);assert.deepEqual(inv.snapshot(),before);inv.applySetSlot({sequence:3,windowId:0,stateId:3,slot:0,item:raw()});assert.equal(inv.snapshot().slots[0]?.kind,'resolved');}
});
