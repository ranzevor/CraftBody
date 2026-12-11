import {types} from 'node:util';
import {decodeMaxStackNetworkItem,requireMaxStackNetworkItem} from './itemStackDomain.js';
import {requireComponentDecodeBudget} from './componentDecodeBudget.js';
import {requireNetworkItemSources} from './networkItemSources.js';
import {createComponentDomainOps} from './componentDomainOps.js';
import {decodeComponentDomain,requireCompleteComponentDomain} from './componentDomain.js';

/** @type {WeakMap<object,{raw:object,budget:object,sources:object,token:object}>} */const issued=new WeakMap();
/** 与真实网络来源绑定的三原型custom_name添加；不授予持久化或STRICT资格。
 * @param {Readonly<Record<string,unknown>>} raw @param {unknown} sharedBudget @param {unknown} sourcePort @param {object} token */
export function decodeNamedNetworkItem(raw,sharedBudget,sourcePort,token){
 const budget=requireComponentDecodeBudget(sharedBudget),sources=requireNetworkItemSources(sourcePort);
 sources.requireRecord(token,raw,budget);
 const ordinary=decodeMaxStackNetworkItem(raw,budget);
 if(ordinary!==null){issued.set(ordinary,{raw,budget,sources,token});return ordinary;}
 // max入口已经逐项完成原始六字段、addition/removal的严格结构校验。
 const additions=/** @type {any[]} */(raw.components),removals=/** @type {any[]} */(raw.removeComponents);
 let hasName=false,unknown=false,removeName=false;
 for(const addition of additions){budget.step();if(addition.type==='custom_name')hasName=true;else if(addition.type!=='max_stack_size')unknown=true;}
 for(const removal of removals){budget.step();if(removal.type==='custom_name')removeName=true;else if(removal.type!=='max_stack_size')unknown=true;}
 if(!hasName||unknown)return null;
 budget.step(additions.length+8);budget.reserve(additions.length+9,100);
 const maximums=additions.filter(value=>value.type==='max_stack_size');
 const reduced=Object.freeze({...raw,addedComponentCount:maximums.length,components:Object.freeze(maximums)});
 const base=decodeMaxStackNetworkItem(reduced,budget);if(base===null)return null;
 requireMaxStackNetworkItem(base,reduced,budget);
 /** @type {import('./componentDomain.js').ComponentDomain|null} */let name=null;
 for(let index=0;index<additions.length;index++)if(additions[index].type==='custom_name'){
  const tag=sources.readCustomName(token,raw,index,budget);
  const ops=createComponentDomainOps('nbt',tag,budget);
  name=requireCompleteComponentDomain(decodeComponentDomain(ops,ops.root));
 }
 if(!name)throw new TypeError('网络custom_name未取得完整Component值。');
 budget.step(base.components.length+base.patch.length+10);
 budget.reserve(base.components.length+base.patch.length+16,60);
 const components=Object.freeze(removeName?[...base.components]:[...base.components,Object.freeze({type:'minecraft:custom_name',value:name})]);
 const patch=Object.freeze(removeName?[...base.patch]:[...base.patch,Object.freeze({type:'minecraft:custom_name',removed:false,value:name})]);
 const value=Object.freeze({id:base.id,count:base.count,components,patch});issued.set(value,{raw,budget,sources,token});return value;
}
/** @param {unknown} value @param {object} raw @param {unknown} sharedBudget @param {unknown} sourcePort @param {object} token */
export function requireNamedNetworkItem(value,raw,sharedBudget,sourcePort,token){
 const budget=requireComponentDecodeBudget(sharedBudget),sources=requireNetworkItemSources(sourcePort);sources.requireRecord(token,raw,budget);
 if(!value||typeof value!=='object'||types.isProxy(value))throw new TypeError('网络命名物品需要真实来源值。');
 const origin=issued.get(value);
 if(!origin||origin.raw!==raw||origin.budget!==budget||origin.sources!==sources||origin.token!==token)throw new TypeError('网络命名物品来源或活动预算不匹配。');
 return /** @type {Readonly<Record<string,unknown>>} */(value);
}
