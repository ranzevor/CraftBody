import { Buffer } from 'node:buffer';
import { types } from 'node:util';
import { requireComponentDecodeBudget } from './componentDecodeBudget.js';
import { createComponentCodecControl } from './componentCodecControl.js';
import { componentLanguageTemplate,requireComponentLanguage } from './componentLanguage.js';
import { componentDomainSourceBudget,requireComponentDomain,requireCompleteComponentDomain,createComponentLiteralDomain } from './componentDomain.js';
import { formatComponentNumber } from './componentNumberText.js';

/** @typedef {import('./componentDecodeBudget.js').ComponentDecodeBudget} Budget */
/** @typedef {import('./componentDomain.js').ComponentDomain} Component */
/** @typedef {import('./componentDomain.js').Contents} Contents */
/** @typedef {Readonly<{type:'text',value:string}>|Readonly<{type:'component',value:Component}>} Part */
/** @typedef {(budget:Budget)=>Component} Supplier */
/** @typedef {(name:string)=>Supplier} Resolver */
/** @typedef {{language:Readonly<object>,resolver:Resolver,translations:WeakMap<object,{language:Readonly<object>,parts:readonly Part[],budget:Budget}>,suppliers:WeakMap<object,{supplier:Supplier,budget:Budget}>,active:WeakSet<Budget>}} Context */
/** @type {WeakMap<object,Context>} */const contexts=new WeakMap();
/** @type {WeakSet<object>} */const providerFailures=new WeakSet();
/** @param {unknown} error */
export function isComponentTextProviderFailure(error){return Boolean(error&&typeof error==='object'&&!types.isProxy(error)&&providerFailures.has(error));}
const functionPrototype=Object.getPrototypeOf(()=>{});
class TemplateFormatError extends Error {}
/** @param {unknown} fn @returns {asserts fn is (...args:any[])=>any} */
function callback(fn) {
  if(typeof fn!=='function'||types.isProxy(fn)||Object.getPrototypeOf(fn)!==functionPrototype||types.isAsyncFunction(fn)||types.isGeneratorFunction(fn))throw new TypeError('文本供应端口需要同步普通函数。');
}
/** @param {string} name @returns {Supplier} */
function defaultResolver(name){return budget=>createComponentLiteralDomain(name,budget);}
/** @param {unknown} language @param {Resolver} [resolver] */
export function createComponentTextContext(language,resolver=defaultResolver) {
  requireComponentLanguage(language);callback(resolver);const token=Object.freeze({});
  contexts.set(token,{language:/** @type {Readonly<object>} */(language),resolver,translations:new WeakMap(),suppliers:new WeakMap(),active:new WeakSet()});return token;
}
/** @param {unknown} value */
function context(value) {
  if(!value||typeof value!=='object'||types.isProxy(value))throw new TypeError('文本展开需要已签发的上下文。');
  const state=contexts.get(value);if(!state)throw new TypeError('文本展开需要已签发的上下文。');return state;
}
/** @param {unknown} value */
export function requireComponentTextContext(value){context(value);return /** @type {Readonly<object>} */(value);}
/** @param {unknown} value @param {unknown} language */
export function replaceComponentTextLanguage(value,language){const state=context(value);state.language=requireComponentLanguage(language);}
/** @param {unknown} value @param {Resolver} resolver */
export function replaceComponentKeybindResolver(value,resolver){const state=context(value);callback(resolver);state.resolver=resolver;}

/** 已签发冻结数据的实际持有结构，复用引用只收取一次对象节点；不改绑原Ops或预算。
 * @param {unknown} value @param {Budget} budget @param {Set<object>} seen */
function retain(value,budget,seen) {
  /** @type {unknown[]} */const pending=[value];
  while(pending.length>0) {
    const item=pending.pop();budget.step();
    if(typeof item==='string'){budget.step(item.length+1);budget.reserve(0,Buffer.byteLength(item,'utf8'));continue;}
    if(item===null||typeof item!=='object')continue;
    if(types.isProxy(item)||!Object.isFrozen(item))throw new TypeError('文本持有量只接受已冻结的领域数据。');
    if(seen.has(item))continue;seen.add(item);budget.reserve(1,0);
    for(const key in item) {
      if(!Object.hasOwn(item,key))continue;
      budget.step(key.length+2);budget.reserve(2,Buffer.byteLength(key,'utf8'));
      const field=Object.getOwnPropertyDescriptor(item,key);
      if(!field||!Object.hasOwn(field,'value'))throw new TypeError('文本持有量不能读取访问器。');
      pending.push(field.value);
    }
  }
}
/** @param {Budget} budget @param {number} index */
function indexBytes(budget,index){let count=1;while(index>=10){budget.step();count++;index=Math.floor(index/10);}return count;}
/** @param {Budget} budget @param {Part[]} target @param {Part} part */
function appendPart(budget,target,part){budget.step();budget.reserve(1,indexBytes(budget,target.length));target.push(part);}
/** @param {Budget} budget @param {string} value @returns {Part} */
function textPart(budget,value){budget.step(5);budget.reserve(5,9);return Object.freeze({type:'text',value});}
/** @param {Budget} budget @param {Component} value @returns {Part} */
function componentPart(budget,value){budget.step(5);budget.reserve(5,9);return Object.freeze({type:'component',value});}
/** @param {string} text @param {number} start @param {number} end @param {Budget} budget */
function slice(text,start,end,budget) {
  let bytes=0;budget.step(end-start+1);
  for(let index=start;index<end;index++){const code=text.charCodeAt(index);bytes+=code<=127?1:code<=2047?2:3;if(code>=0xd800&&code<=0xdbff&&index+1<end){const next=text.charCodeAt(index+1);if(next>=0xdc00&&next<=0xdfff){bytes++;index++;}}}
  budget.reserve(1,bytes);return text.slice(start,end);
}
/** 模板先完整分解，Component只保留引用，供应者在后续遍历时调用。
 * @param {Extract<Contents,{type:'translatable'}>} content @param {string} template @param {Budget} budget @returns {readonly Part[]} */
function decompose(content,template,budget) {
  budget.step();budget.reserve(1,0);
  /** @type {Part[]} */const parts=[];let cursor=0,implicit=0,search=0;
  while(search<template.length) {
    budget.step();const percent=template.indexOf('%',search);
    if(percent<0)break;
    let groupEnd=percent+1;
    while(groupEnd<template.length&&template.charCodeAt(groupEnd)>=48&&template.charCodeAt(groupEnd)<=57){budget.step();groupEnd++;}
    const indexed=groupEnd>percent+1&&template.charCodeAt(groupEnd)===36,formatPosition=indexed?groupEnd+1:percent+1;
    const format=template.charCodeAt(formatPosition),letter=format>=65&&format<=90||format>=97&&format<=122;
    if(format!==37&&!letter&&formatPosition<template.length){search=percent+1;continue;}
    const end=formatPosition<template.length?formatPosition+1:formatPosition;
    if(percent>cursor) {
      budget.step(percent-cursor+1);
      const invalid=template.indexOf('%',cursor);if(invalid>=0&&invalid<percent)throw new TemplateFormatError();
      appendPart(budget,parts,textPart(budget,slice(template,cursor,percent,budget)));
    }
    if(format===37&&end-percent===2)appendPart(budget,parts,textPart(budget,'%'));
    else if(format===115) {
      let index;
      if(indexed) {
        let number=0;
        for(let position=percent+1;position<groupEnd;position++){
          budget.step();const digit=template.charCodeAt(position)-48;
          if(number>Math.floor((2147483647-digit)/10))throw new TemplateFormatError();number=number*10+digit;
        }
        index=number-1;
      } else index=implicit++;
      if(index<0||index>=content.with.length)throw new TemplateFormatError();
      const value=content.with[index];budget.step();
      if(Object.hasOwn(value,'contents'))appendPart(budget,parts,componentPart(budget,/** @type {Component} */(value)));
      else {
        const primitive=/** @type {import('./componentDomain.js').Primitive} */(value);let text;
        if(primitive.type==='string')text=primitive.value;
        else if(primitive.type==='boolean'){budget.reserve(1,primitive.value?4:5);text=primitive.value?'true':'false';}
        else text=formatComponentNumber(primitive.type,primitive.value,budget);
        appendPart(budget,parts,textPart(budget,text));
      }
    } else throw new TemplateFormatError();
    cursor=end;search=end;
  }
  if(cursor<template.length) {
    budget.step(template.length-cursor+1);
    if(template.indexOf('%',cursor)>=0)throw new TemplateFormatError();
    appendPart(budget,parts,textPart(budget,slice(template,cursor,template.length,budget)));
  }
  budget.step(parts.length+1);return Object.freeze(parts);
}
/** @param {Extract<Contents,{type:'translatable'}>} content @param {Context} state @param {Budget} budget @param {Set<object>} retained */
function translation(content,state,budget,retained) {
  budget.step(2);const cached=state.translations.get(content);
  if(cached&&cached.language===state.language) {
    if(cached.budget!==budget)retain(cached.parts,budget,retained);return cached.parts;
  }
  const template=componentLanguageTemplate(state.language,content.translate,content.fallback??content.translate,budget);
  /** @type {readonly Part[]} */let parts;
  try{parts=decompose(content,template,budget);}
  catch(error){if(!(error instanceof TemplateFormatError))throw error;budget.reserve(1,0);parts=Object.freeze([textPart(budget,template)]);}
  budget.step(3);budget.reserve(7,19);state.translations.set(content,{language:state.language,parts,budget});return parts;
}
/** 供应端口属于纯构造：其数据失败、异步结果和伪签发值不能进入游戏数据回退。
 * @param {(...args:any[])=>any} fn @param {any[]} args @param {Budget} budget */
function providerCall(fn,args,budget){
  callback(fn);
  try{return createComponentCodecControl(budget).map(()=>true,()=>fn(...args));}
  catch(error){if(error&&typeof error==='object')providerFailures.add(error);throw error;}
}
/** @param {Component} root @param {Context} state @param {Budget} budget @param {boolean} independent */
function expand(root,state,budget,independent) {
  if(state.active.has(budget))throw new TypeError('文本供应端口不能重入当前展开。');
  state.active.add(budget);
  try {
    const retained=new Set();
    if(independent&&componentDomainSourceBudget(root)!==budget)retain(root,budget,retained);
    budget.reserve(1,0);
    /** @type {string[]} */const pieces=[];let outputBytes=0,outputUnits=0,previousHigh=false;
    /** @param {string} text */
    function emit(text) {
      if(text.length===0)return;
      budget.step(text.length+3);budget.reserve(1,indexBytes(budget,pieces.length));
      let bytes=Buffer.byteLength(text,'utf8');const first=text.charCodeAt(0);
      if(previousHigh&&first>=0xdc00&&first<=0xdfff)bytes-=2;
      outputBytes+=bytes;outputUnits+=text.length;
      const last=text.charCodeAt(text.length-1);previousHigh=last>=0xd800&&last<=0xdbff;pieces.push(text);
    }
    const program=createComponentCodecControl(budget).program();
    /** @param {Component} value @returns {Readonly<object>} */
    function visit(value) {
      return program.nested(()=>{
        budget.step();componentDomainSourceBudget(value);
        const component=/** @type {Component} */(value),content=component.contents;
        return program.flatMap(()=>{
          if(content.type==='text'){emit(content.text);return 0;}
          if(content.type==='selector'){emit(content.selector);return 0;}
          if(content.type==='score'||content.type==='nbt')return 0;
          if(content.type==='keybind') {
            let cached=state.suppliers.get(content);
            if(!cached) {
              const supplier=providerCall(state.resolver,[content.keybind],budget);callback(supplier);
              budget.step();budget.reserve(5,14);cached={supplier,budget};state.suppliers.set(content,cached);
            }else if(cached.budget!==budget){budget.step();budget.reserve(1,0);}
            const child=requireCompleteComponentDomain(providerCall(cached.supplier,[budget],budget));
            if(componentDomainSourceBudget(child)!==budget)retain(child,budget,retained);
            return visit(child);
          }
          const parts=translation(content,state,budget,retained);
          /** @param {number} index @returns {Readonly<object>} */
          function part(index) {
            if(index>=parts.length)return program.attempt(()=>0);
            return program.flatMap(()=>{
              const entry=parts[index];budget.step();if(entry.type==='text'){emit(entry.value);return 0;}return visit(entry.value);
            },()=>part(index+1));
          }
          return part(0);
        },()=>{
          /** @param {number} index @returns {Readonly<object>} */
          function sibling(index) {
            return index>=component.siblings.length?program.attempt(()=>0):program.flatMap(()=>visit(component.siblings[index]),()=>sibling(index+1));
          }
          return sibling(0);
        });
      });
    }
    program.run(visit(root));budget.step(outputUnits+1);budget.reserve(1,outputBytes);return pieces.join('');
  } finally{state.active.delete(budget);}
}
/** legacy解码沿同一父预算执行；partial的错误由原CODEC组合继续保留。
 * @param {unknown} value @param {unknown} textContext @param {unknown} sharedBudget */
export function expandComponentTextForDecode(value,textContext,sharedBudget) {
  const state=context(textContext),budget=requireComponentDecodeBudget(sharedBudget),root=requireComponentDomain(value,budget);
  return expand(root,state,budget,false);
}
/** 独立展开只接受完整成功的根值，在新预算内持有领域及实际复用缓存。
 * @param {unknown} value @param {unknown} textContext @param {unknown} sharedBudget */
export function expandComponentText(value,textContext,sharedBudget) {
  const state=context(textContext),budget=requireComponentDecodeBudget(sharedBudget),root=requireCompleteComponentDomain(value);
  return expand(root,state,budget,true);
}
