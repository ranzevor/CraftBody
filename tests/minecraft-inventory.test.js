import test from 'node:test';import assert from 'node:assert/strict';import {readFileSync} from 'node:fs';
import {createComponentDecodeBudget,isComponentDecodeBudgetError} from '../src/adapters/minecraft/componentDecodeBudget.js';
import {decodeZeroPatchNetworkItem as decode,requireZeroPatchNetworkItem as requireValue,requireBoundedItemStack} from '../src/adapters/minecraft/itemStackDomain.js';
import {createMinecraftInventory} from '../src/adapters/minecraft/minecraftInventory.js';
import {createPlayerInventory} from '../src/inventory/playerInventory.js';
const scope={sessionRef:'network-test',epoch:1,configurationEpoch:1,dimensionEpoch:1,entityRevision:1};
/** @param {number} [id] @param {number} [count] */
const slot=(id=1,count=1)=>({itemCount:count,itemId:id,addedComponentCount:0,removedComponentCount:0,components:[],removeComponents:[]});
const empty=()=>({itemCount:0});
/** @param {number} sequence @param {unknown[]} [items] @param {unknown} [carriedItem] */
const window=(sequence,items=Array.from({length:46},()=>slot()),carriedItem=slot())=>({sequence,windowId:0,stateId:sequence,items,carriedItem});
/** @param {import('../src/adapters/minecraft/componentDecodeBudget.js').ComponentBudgetOptions} [limits] */
function inventory(limits={}){return createMinecraftInventory(createPlayerInventory,{scope,isCurrent:()=>true,sequenceFloor:1},limits);}

test('三ID官方网络数量保持至int32max，六默认真实而不套FULL',()=>{
 const rows=readFileSync(new URL('./fixtures/zero-patch-network-reference.jsonl',import.meta.url),'utf8').trim().split('\n').map(s=>JSON.parse(s));
 for(const row of rows.filter(r=>!r.empty)){const b=createComponentDecodeBudget(),raw=slot(row.networkId,row.inputCount),v=decode(raw,b);assert.ok(v);assert.equal(v.id,row.id);assert.equal(v.count,row.count);assert.equal(v.components.length,6);assert.equal(v.components.find(e=>e.type==='minecraft:max_stack_size')?.value,row.max);assert.equal(requireValue(v,raw,b),v);assert.ok(Object.isFrozen(v));assert.throws(()=>requireValue(v,{...raw},b));assert.throws(()=>requireValue(v,raw,createComponentDecodeBudget()));assert.throws(()=>requireValue({...v},raw,b));assert.throws(()=>requireValue(new Proxy(v,{}),raw,b));assert.throws(()=>requireBoundedItemStack(v,{},raw));}
 for(const n of [0,-1,2147483648])assert.throws(()=>decode(slot(1,n),createComponentDecodeBudget()));
});
test('先核完整外形再unknown；未知payload不深扫，Proxy/getter/自报complete无触发或资格',()=>{
 assert.equal(decode(slot(2),createComponentDecodeBudget()),null);
 let touched=0;const payload=new Proxy({},{get(){touched++;throw Error();},ownKeys(){touched++;throw Error();}}),nonzero={...slot(),addedComponentCount:1,components:[payload]};assert.equal(decode(nonzero,createComponentDecodeBudget()),null);assert.equal(touched,0);
 const bad=[{...slot(2),components:[1]},{...slot(2),addedComponentCount:1},{...slot(),status:'complete',value:{}},{...slot(),itemCount:0},{...slot(),removedComponentCount:-1}];
 for(const raw of bad)assert.throws(()=>decode(raw,createComponentDecodeBudget()),TypeError);
 const getter=Object.defineProperty(slot(),'itemId',{get(){touched++;return 1;}});assert.throws(()=>decode(getter,createComponentDecodeBudget()));
 const array=Object.defineProperty([1],'0',{get(){touched++;return 1;}});assert.throws(()=>decode({...slot(2),addedComponentCount:1,components:array},createComponentDecodeBudget()));
 const proxy=new Proxy(slot(),{ownKeys(){touched++;throw Error();}});assert.throws(()=>decode(proxy,createComponentDecodeBudget()));const inv=inventory();assert.throws(()=>inv.applySetSlot({sequence:2,windowId:0,stateId:0,slot:0,item:proxy}));assert.equal(touched,0);
 const huge=/** @type {unknown[]} */([]);huge.length=2147483647;assert.throws(()=>decode({...slot(),addedComponentCount:2147483647,components:huge},createComponentDecodeBudget({maxNodes:100})),isComponentDecodeBudgetError);
});
test('私有factory decoder仅在更新期间，结束/生命周期/旧scope硬拒，重入不清外层budget',()=>{
 /** @type {import('../src/contracts/player-inventory.js').ItemStackDecoder|undefined} */let captured;
 /** @type {ReturnType<typeof createMinecraftInventory>} */let wrapper;
 let current=true;
 const factory=/** @type {import('../src/contracts/player-inventory.js').PlayerInventoryFactory} */(options=>{captured=options.decodeItem;assert.ok(captured);assert.throws(()=>captured?.(slot()));const p=createPlayerInventory(options);return Object.freeze({...p,
  snapshot(){assert.throws(()=>captured?.(slot()));return p.snapshot();},equipment(){assert.throws(()=>captured?.(slot()));return p.equipment();},dispose(){assert.throws(()=>captured?.(slot()));return p.dispose();},
  applyWindowItems(raw){assert.throws(()=>wrapper.applyWindowItems(raw));wrapper.snapshot();wrapper.equipment();const result=p.applyWindowItems(raw);assert.ok(captured?.(slot()));return result;}});});
 wrapper=createMinecraftInventory(factory,{scope,isCurrent:()=>current,sequenceFloor:1});wrapper.snapshot();wrapper.applyWindowItems(window(2));assert.throws(()=>captured?.(slot()));wrapper.equipment();const before=wrapper.snapshot();assert.throws(()=>wrapper.applyWindowItems(window(2)));assert.deepEqual(wrapper.snapshot(),before);current=false;assert.throws(()=>wrapper.applyWindowItems(window(3)));assert.throws(()=>captured?.(slot()));wrapper.dispose();assert.throws(()=>captured?.(slot()));
});
test('未知/已知双向增量和cursor降级，46+cursor共预算；末槽与末cursor失败原子回滚',()=>{
 const inv=inventory(),items=Array.from({length:46},()=>slot());items[36]=slot(993,128);const first=inv.applyWindowItems(window(2,items,slot(766,2147483647)));assert.equal(first.complete,true);assert.equal(/** @type {any} */(first.slots[36]?.value).count,128);assert.equal(/** @type {any} */(first.cursor?.value).count,2147483647);
 inv.applySetSlot({sequence:3,windowId:0,stateId:3,slot:36,item:slot(2)});assert.equal(inv.snapshot().complete,false);inv.applySetSlot({sequence:4,windowId:0,stateId:4,slot:36,item:slot()});assert.equal(inv.snapshot().complete,true);inv.applySetSlot({sequence:5,windowId:-1,stateId:5,slot:-1,item:{...slot(),addedComponentCount:1,components:[{type:'unknown',data:null}]}});assert.equal(inv.snapshot().cursorResolved,false);inv.applySetSlot({sequence:6,windowId:-1,stateId:6,slot:-1,item:slot()});assert.equal(inv.snapshot().complete,true);
 // 每stone真实模型83/477 + 私有complete envelope3/19 =>86/496，47槽合计4042/23312。
 for(const size of [46,47])for(const dimension of ['nodes','text']){const constrained=inventory({maxNodes:dimension==='nodes'?86*size-1:4042,maxTextBytes:dimension==='text'?496*size-1:23312});constrained.applyWindowItems(window(2,Array.from({length:46},empty),empty()));const before=constrained.snapshot();assert.throws(()=>constrained.applyWindowItems(window(3)),isComponentDecodeBudgetError);assert.deepEqual(constrained.snapshot(),before);constrained.applySetSlot({sequence:3,windowId:0,stateId:3,slot:0,item:slot()});assert.equal(constrained.snapshot().slots[0]?.kind,'resolved');}
 const exact=inventory({maxNodes:4042,maxTextBytes:23312});assert.equal(exact.applyWindowItems(window(2)).complete,true);
});
test('单模型精确预算差1不退款/无签发，失败后无缓存捷径',()=>{
 // fields临时21/168，两个array形状6/14，id1/15，六默认39/243，数组8/6，根来源8/31。
 for(const less of ['none','nodes','text']){const b=createComponentDecodeBudget({maxNodes:83-(less==='nodes'?1:0),maxTextBytes:477-(less==='text'?1:0)}),raw=slot();
 /** @type {unknown} */let value;
 if(less==='none'){value=decode(raw,b);assert.equal(b.usage().nodes,83);assert.equal(b.usage().textBytes,477);assert.equal(requireValue(value,raw,b),value);}
 else{assert.throws(()=>{value=decode(raw,b);},isComponentDecodeBudgetError);assert.equal(b.usage().nodes,75);assert.equal(b.usage().textBytes,446);assert.throws(()=>requireValue(value,raw,b));assert.throws(()=>decode(raw,b),isComponentDecodeBudgetError);assert.equal(b.usage().depth,0);}
 }
});
