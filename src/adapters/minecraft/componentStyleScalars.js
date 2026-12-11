import { Buffer } from 'node:buffer';
import { types } from 'node:util';
import { requireComponentDomainOps } from './componentDomainOps.js';
import { requireComponentDecodeBudget } from './componentDecodeBudget.js';
import { ComponentCodecDataError } from './componentCodecControl.js';
import { parseJavaHexInteger,JavaHexIntegerError } from '../../contracts/java-hex-integer.js';

/** @typedef {Readonly<{value:number,name:string|null}>} TextColor */
/** @typedef {Readonly<{action:string,value:string}>} ClickEvent */
/** @typedef {import('./componentDomainOps.js').ComponentDomainOps} DomainOps */
const names=Object.freeze(['black','dark_blue','dark_green','dark_aqua','dark_red','dark_purple','gold','gray',
  'dark_gray','blue','green','aqua','red','light_purple','yellow','white']);
const values=Object.freeze([0x000000,0x0000aa,0x00aa00,0x00aaaa,0xaa0000,0xaa00aa,0xffaa00,0xaaaaaa,
  0x555555,0x5555ff,0x55ff55,0x55ffff,0xff5555,0xff55ff,0xffff55,0xffffff]);
const clickActions=Object.freeze(['open_url','run_command','suggest_command','change_page','copy_to_clipboard']);
/** @type {WeakMap<object,ReturnType<typeof requireComponentDecodeBudget>>} */const colors=new WeakMap();
/** @type {WeakMap<object,ReturnType<typeof requireComponentDecodeBudget>>} */const clickEvents=new WeakMap();

/** @param {DomainOps} ops @param {string} message @returns {never} */
function fail(ops,message) {
  ops.budget.step(2);ops.budget.reserve(1,Buffer.byteLength(message,'utf8'));
  throw new ComponentCodecDataError(message);
}
/** RGB构造按Java int截取低24位；它与#文本的范围准入不同。
 * @param {number} raw @param {unknown} sharedBudget @returns {TextColor} */
export function createComponentTextColorRgb(raw,sharedBudget) {
  const budget=requireComponentDecodeBudget(sharedBudget);budget.step(2);
  if(typeof raw!=='number'||!Number.isInteger(raw)||raw< -2147483648||raw>2147483647) {
    throw new TypeError('RGB构造需要 signed32 整数。');
  }
  budget.step(6);budget.reserve(5,9);
  const color=Object.freeze({value:raw&0xffffff,name:null});colors.set(color,budget);return color;
}
/** 名称保留命名身份，#词素按Java signed32解析后仅保留RGB；不执行ChatFormatting宽松查找。
 * @param {unknown} domainOps @param {unknown} input @returns {TextColor} */
export function decodeComponentTextColor(domainOps,input) {
  const ops=requireComponentDomainOps(domainOps),text=ops.readString(input),budget=ops.budget;
  /** @type {number} */let value;
  /** @type {string|null} */let name=null;
  budget.step(2);
  if(text.startsWith('#')) {
    budget.step(text.length*16+16);budget.reserve(1,Buffer.byteLength(text,'utf8')-1);
    const token=text.slice(1);
    try {value=Number(parseJavaHexInteger(token,32));}
    catch(error) {
      if(!(error instanceof JavaHexIntegerError))throw error;
      fail(ops,'颜色十六进制值无效或超出 signed32。');
    }
    if(value<0||value>0xffffff)fail(ops,'颜色 RGB 值必须在 0 至 0xFFFFFF 内。');
  } else {
    budget.step(names.length*16+text.length+1);
    const index=names.indexOf(text);
    if(index<0)fail(ops,'颜色名称无效。');
    value=values[index];name=names[index];
  }
  budget.step(6);budget.reserve(5,9);
  const color=Object.freeze({value,name});colors.set(color,budget);return color;
}
/** 只读取同预算签发的颜色，不生成序列化文本。 @param {unknown} value @param {unknown} sharedBudget @returns {TextColor} */
export function requireComponentTextColor(value,sharedBudget) {
  const budget=requireComponentDecodeBudget(sharedBudget);budget.step();
  if(!value||typeof value!=='object'||types.isProxy(value)||colors.get(value)!==budget) {
    throw new TypeError('颜色字段需要同预算签发的值。');
  }
  return /** @type {TextColor} */(value);
}
/** 点击签发检查先于字段读取。 @param {unknown} value @param {unknown} sharedBudget @returns {ClickEvent} */
export function requireComponentClickEvent(value,sharedBudget) {
  const budget=requireComponentDecodeBudget(sharedBudget);budget.step();
  if(!value||typeof value!=='object'||types.isProxy(value)||clickEvents.get(value)!==budget) {
    throw new TypeError('点击字段需要同预算签发的值。');
  }
  return /** @type {ClickEvent} */(value);
}
/** 只序列化本预算签发的颜色；命名色与同RGB的#色保持不同文本表示。
 * @param {unknown} color @param {unknown} sharedBudget */
export function serializeComponentTextColor(color,sharedBudget) {
  const budget=requireComponentDecodeBudget(sharedBudget);budget.step();
  if(!color||typeof color!=='object'||types.isProxy(color)||colors.get(color)!==budget) {
    throw new TypeError('颜色序列化需要同预算签发的值。');
  }
  const value=/** @type {TextColor} */(color);
  if(value.name!==null){budget.step();return value.name;}
  budget.step(16);budget.reserve(1,7);
  return '#'+value.value.toString(16).toUpperCase().padStart(6,'0');
}
/** 字段按action→value读取；数据错误不短路后继字段，value不在此处执行或校验其用途。
 * @param {unknown} domainOps @param {unknown} input @returns {ClickEvent} */
export function decodeComponentClickEvent(domainOps,input) {
  const ops=requireComponentDomainOps(domainOps),control=ops.control,budget=ops.budget;
  ops.readMap(input);
  return control.record([
    ()=>control.required(ops.readField(input,'action'),field=>{
      const action=ops.readString(field);budget.step(clickActions.length*20+action.length+1);
      if(!clickActions.includes(action))fail(ops,'点击动作不允许从组件输入。');
      return action;
    }),
    ()=>control.required(ops.readField(input,'value'),field=>ops.readString(field)),
  ],(action,value)=>{
    budget.step(6);budget.reserve(5,11);
    const event=Object.freeze({action,value});clickEvents.set(event,budget);return event;
  });
}
