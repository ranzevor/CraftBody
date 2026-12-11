import { Buffer } from 'node:buffer';
import { types } from 'node:util';
import { parseComponentJson,ComponentJsonSyntaxError } from './componentJson.js';
import { requireComponentDecodeBudget } from './componentDecodeBudget.js';

/** @typedef {import('./componentDecodeBudget.js').ComponentDecodeBudget} Budget */
/** @typedef {Readonly<object>} ComponentLanguage */
/** @type {WeakMap<object,{budget:Budget,values:Map<string,string>}>} */const languages=new WeakMap();

export class ComponentLanguageError extends Error {
  /** @param {'java.lang.NullPointerException'|'com.google.gson.JsonSyntaxException'} javaClass */
  constructor(javaClass) {super('组件语言资源需要字符串、布尔值或数值模板映射。');this.name='ComponentLanguageError';this.code='componentLanguageInput';this.javaClass=javaClass;}
}
/** @param {unknown} value */
export function requireComponentLanguage(value) {
  if(!value||typeof value!=='object'||types.isProxy(value)||!languages.has(value))throw new TypeError('文本上下文需要已签发的语言资源。');
  return /** @type {ComponentLanguage} */(value);
}
/** @param {string} raw @param {Budget} budget */
function normalize(raw,budget) {
  budget.step(raw.length+1);
  /** @type {string[]} */const parts=[];let previous=0,cursor=0,matched=false;
  /** @param {number} start @param {number} end */
  function emit(start,end) {
    if(start===end)return;
    let bytes=0;for(let index=start;index<end;index++) {budget.step();const code=raw.charCodeAt(index);bytes+=code<=127?1:code<=2047?2:3;if(code>=0xd800&&code<=0xdbff&&index+1<end){const next=raw.charCodeAt(index+1);if(next>=0xdc00&&next<=0xdfff){bytes++;index++;}}}
    budget.reserve(1,bytes);parts.push(raw.slice(start,end));
  }
  while(cursor<raw.length) {
    budget.step();if(raw.charCodeAt(cursor)!==37){cursor++;continue;}
    const start=cursor;let end=start+1;
    while(end<raw.length&&raw.charCodeAt(end)>=48&&raw.charCodeAt(end)<=57){budget.step();end++;}
    const groupStart=start+1,hasGroup=end>groupStart&&raw.charCodeAt(end)===36,groupEnd=hasGroup?end+1:groupStart;
    if(hasGroup)end++;else end=start+1;
    while(end<raw.length&&(raw.charCodeAt(end)>=48&&raw.charCodeAt(end)<=57||raw.charCodeAt(end)===46)){budget.step();end++;}
    const terminal=raw.charCodeAt(end);
    if(terminal!==100&&terminal!==102){cursor=Math.max(start+1,end);continue;}
    if(!matched){budget.reserve(1,0);matched=true;}
    emit(previous,start);
    const groupLength=groupEnd-groupStart;budget.step(groupLength+3);
    if(groupLength>0)budget.reserve(1,groupLength);
    const group=hasGroup?raw.slice(groupStart,groupEnd):'';
    budget.reserve(1,2+groupLength);parts.push('%'+group+'s');
    previous=end+1;cursor=previous;
  }
  if(!matched)return raw;
  emit(previous,raw.length);
  let bytes=0;for(const part of parts){budget.step(part.length+1);bytes+=Buffer.byteLength(part,'utf8');}
  budget.reserve(1,bytes);return parts.join('');
}
/** Language.loadFromJson 的primitive文本与数字格式归一；资源装配使用独立初始化预算。
 * @param {unknown} source @param {unknown} sharedBudget @returns {ComponentLanguage} */
export function loadComponentLanguage(source,sharedBudget) {
  const budget=requireComponentDecodeBudget(sharedBudget);
  let root;
  try{root=parseComponentJson(source,budget);}catch(error){if(error instanceof ComponentJsonSyntaxError)throw new ComponentLanguageError('com.google.gson.JsonSyntaxException');throw error;}
  if(root.kind!=='object')throw new ComponentLanguageError(root.kind==='null'?'java.lang.NullPointerException':'com.google.gson.JsonSyntaxException');
  budget.step(2);budget.reserve(2,0);const values=new Map();
  for(const entry of root.entries) {
    budget.step(3);let raw;
    if(entry.value.kind==='string')raw=entry.value.value;
    else if(entry.value.kind==='number')raw=entry.value.lexeme;
    else if(entry.value.kind==='boolean'){budget.reserve(1,entry.value.value?4:5);raw=entry.value.value?'true':'false';}
    else throw new ComponentLanguageError('com.google.gson.JsonSyntaxException');
    const normalized=normalize(raw,budget);budget.reserve(2,0);values.set(entry.key,normalized);
  }
  const value=Object.freeze({});languages.set(value,{budget,values});return value;
}
/** 直接更新已经加载的模板，保持语言身份；资源重载应创建新的语言对象。
 * @param {unknown} language @param {unknown} key @param {unknown} template */
export function setComponentLanguageTemplate(language,key,template) {
  const token=requireComponentLanguage(language),state=/** @type {{budget:Budget,values:Map<string,string>}} */(languages.get(token)),budget=state.budget;
  if(typeof key!=='string'||typeof template!=='string')throw new TypeError('语言模板的名称和文本需要原始字符串。');
  budget.step(key.length+template.length+3);budget.reserve(state.values.has(key)?1:3,Buffer.byteLength(template,'utf8')+(state.values.has(key)?0:Buffer.byteLength(key,'utf8')));
  state.values.set(key,template);
}
/** 每次实际读取的模板在请求预算内持有；fallback不执行语言归一。
 * @param {unknown} language @param {string} key @param {string} fallback @param {unknown} sharedBudget */
export function componentLanguageTemplate(language,key,fallback,sharedBudget) {
  const token=requireComponentLanguage(language),budget=requireComponentDecodeBudget(sharedBudget);
  if(typeof key!=='string'||typeof fallback!=='string')throw new TypeError('翻译名称和缺省模板需要原始字符串。');
  budget.step(key.length+3);const state=/** @type {{budget:Budget,values:Map<string,string>}} */(languages.get(token));
  if(!state.values.has(key))return fallback;
  const text=/** @type {string} */(state.values.get(key));budget.step(text.length+1);budget.reserve(1,Buffer.byteLength(text,'utf8'));return text;
}
