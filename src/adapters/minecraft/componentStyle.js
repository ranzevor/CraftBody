import { Buffer } from 'node:buffer';
import { decodeComponentHoverTask,requireComponentHoverEvent } from './componentHover.js';
import { requireComponentTextContext } from './componentText.js';
import { types } from 'node:util';
import { requireComponentDomainOps } from './componentDomainOps.js';
import { requireComponentDecodeBudget } from './componentDecodeBudget.js';
import { ComponentCodecDataError } from './componentCodecControl.js';
import { decodeComponentTextColor,decodeComponentClickEvent,requireComponentTextColor,requireComponentClickEvent } from './componentStyleScalars.js';
import { resourceLocationSeparator,ResourceLocationError } from '../../contracts/resource-location.js';

/** @typedef {import('./componentDecodeBudget.js').ComponentDecodeBudget} DecodeBudget */
/** @typedef {Readonly<{color:import('./componentStyleScalars.js').TextColor|null,bold:boolean|null,italic:boolean|null,underlined:boolean|null,strikethrough:boolean|null,obfuscated:boolean|null,clickEvent:import('./componentStyleScalars.js').ClickEvent|null,hoverEvent:import('./componentHover.js').ComponentHoverEvent|null,insertion:string|null,font:string|null}>} ComponentStyle */
/** @type {WeakMap<object,DecodeBudget>} */const styles=new WeakMap();
/** @type {WeakMap<DecodeBudget,ComponentStyle>} */const emptyStyles=new WeakMap();
const flags=Object.freeze(['bold','italic','underlined','strikethrough','obfuscated']);

/** @param {unknown} value @param {unknown} sharedBudget @returns {ComponentStyle} */
export function requireComponentStyle(value,sharedBudget) {
  const budget=requireComponentDecodeBudget(sharedBudget);budget.step();
  if(!value||typeof value!=='object'||types.isProxy(value)||styles.get(value)!==budget) {
    throw new TypeError('Style 需要同预算签发的值。');
  }
  return /** @type {ComponentStyle} */(value);
}

/** 十字段原始值的引用已由读取端口计费；这里只生成新Style记录。
 * @param {DecodeBudget} budget
 * @param {ComponentStyle['color']} color @param {boolean|null} bold @param {boolean|null} italic
 * @param {boolean|null} underlined @param {boolean|null} strikethrough @param {boolean|null} obfuscated
 * @param {ComponentStyle['clickEvent']} clickEvent @param {ComponentStyle['hoverEvent']} hoverEvent
 * @param {string|null} insertion @param {string|null} font @returns {ComponentStyle} */
function style(budget,color,bold,italic,underlined,strikethrough,obfuscated,clickEvent,hoverEvent,insertion,font) {
  budget.step(11);
  if(color!==null)requireComponentTextColor(color,budget);
  if(clickEvent!==null)requireComponentClickEvent(clickEvent,budget);
  if(hoverEvent!==null)requireComponentHoverEvent(hoverEvent,budget);
  const empty=color===null&&bold===null&&italic===null&&underlined===null&&strikethrough===null
    &&obfuscated===null&&clickEvent===null&&hoverEvent===null&&insertion===null&&font===null;
  if(empty) {const cached=emptyStyles.get(budget);if(cached)return cached;}
  budget.step(12);budget.reserve(21,91);
  const value=Object.freeze({color,bold,italic,underlined,strikethrough,obfuscated,clickEvent,hoverEvent,insertion,font});
  styles.set(value,budget);if(empty)emptyStyles.set(budget,value);return value;
}

/** @param {unknown} sharedBudget */
export function componentStyleEmpty(sharedBudget) {
  const budget=requireComponentDecodeBudget(sharedBudget);
  return style(budget,null,null,null,null,null,null,null,null,null,null);
}
/** @param {unknown} value @param {unknown} sharedBudget */
export function isComponentStyleEmpty(value,sharedBudget) {
  const styleValue=requireComponentStyle(value,sharedBudget),budget=requireComponentDecodeBudget(sharedBudget);
  budget.step();return emptyStyles.get(budget)===styleValue;
}
/** @param {unknown} value @param {unknown} sharedBudget */
export function componentStyleFont(value,sharedBudget) {
  const styleValue=requireComponentStyle(value,sharedBudget),budget=requireComponentDecodeBudget(sharedBudget);
  budget.step();return styleValue.font??'minecraft:default';
}
/** @param {unknown} value @param {'bold'|'italic'|'underlined'|'strikethrough'|'obfuscated'} name @param {unknown} sharedBudget */
export function componentStyleFlag(value,name,sharedBudget) {
  const styleValue=requireComponentStyle(value,sharedBudget),budget=requireComponentDecodeBudget(sharedBudget);
  budget.step(flags.length+1);
  if(typeof name!=='string'||!flags.includes(name))throw new TypeError('Style flag 需要五个Boolean字段之一。');
  return styleValue[name]??false;
}
/** child只继承未指定字段；双方同预算签发检查先于EMPTY快路径。
 * @param {unknown} child @param {unknown} parent @param {unknown} sharedBudget */
export function applyComponentStyleTo(child,parent,sharedBudget) {
  const budget=requireComponentDecodeBudget(sharedBudget);
  const childStyle=requireComponentStyle(child,budget),parentStyle=requireComponentStyle(parent,budget);
  budget.step(2);
  if(emptyStyles.get(budget)===childStyle)return parentStyle;
  if(emptyStyles.get(budget)===parentStyle)return childStyle;
  budget.step(10);
  return style(budget,childStyle.color??parentStyle.color,childStyle.bold??parentStyle.bold,
    childStyle.italic??parentStyle.italic,childStyle.underlined??parentStyle.underlined,
    childStyle.strikethrough??parentStyle.strikethrough,childStyle.obfuscated??parentStyle.obfuscated,
    childStyle.clickEvent??parentStyle.clickEvent,childStyle.hoverEvent??parentStyle.hoverEvent,
    childStyle.insertion??parentStyle.insertion,childStyle.font??parentStyle.font);
}

/** 固定十字段strict Optional组合；Hover递归保持同预算程序任务。
 * @param {unknown} domainOps @param {unknown} input @param {unknown} [textContext] */
export function decodeComponentStyleTask(domainOps,input,textContext) {
  const ops=requireComponentDomainOps(domainOps),budget=ops.budget,control=ops.control.program();
  const context=textContext===undefined?undefined:requireComponentTextContext(textContext);
  ops.readMap(input);
  /** @param {string} message @returns {never} */
  function fail(message) {
    budget.step(2);budget.reserve(1,Buffer.byteLength(message,'utf8'));
    throw new ComponentCodecDataError(message);
  }
  /** @param {unknown} field */
  function font(field) {
    const raw=ops.readString(field);budget.step(raw.length*3+3);
    let separator;
    try {separator=resourceLocationSeparator(raw);} catch(error) {
      if(error instanceof ResourceLocationError)fail('Style font 的资源名称无效。');
      throw error;
    }
    const namespaceLength=separator<1?9:separator,pathLength=separator<0?raw.length:raw.length-separator-1;
    budget.step(6);
    const slices=(separator>0?1:0)+(separator>=0?1:0);
    const sliceBytes=(separator>0?namespaceLength:0)+(separator>=0?pathLength:0);
    budget.reserve(slices+1,sliceBytes+namespaceLength+1+pathLength);
    const namespace=separator<1?'minecraft':raw.slice(0,separator),path=separator<0?raw:raw.slice(separator+1);
    return namespace+':'+path;
  }
  return control.record([
    ()=>control.strictOptional(ops.readField(input,'color'),field=>decodeComponentTextColor(ops,field)),
    ()=>control.strictOptional(ops.readField(input,'bold'),field=>ops.readBoolean(field)),
    ()=>control.strictOptional(ops.readField(input,'italic'),field=>ops.readBoolean(field)),
    ()=>control.strictOptional(ops.readField(input,'underlined'),field=>ops.readBoolean(field)),
    ()=>control.strictOptional(ops.readField(input,'strikethrough'),field=>ops.readBoolean(field)),
    ()=>control.strictOptional(ops.readField(input,'obfuscated'),field=>ops.readBoolean(field)),
    ()=>control.strictOptional(ops.readField(input,'clickEvent'),field=>decodeComponentClickEvent(ops,field)),
    ()=>control.strictOptional(ops.readField(input,'hoverEvent'),field=>decodeComponentHoverTask(ops,field,context)),
    ()=>control.strictOptional(ops.readField(input,'insertion'),field=>ops.readString(field)),
    ()=>control.strictOptional(ops.readField(input,'font'),font),
  ],(color,bold,italic,underlined,strikethrough,obfuscated,clickEvent,hoverEvent,insertion,fontValue)=>style(
    budget,control.unwrapOptional(color)??null,control.unwrapOptional(bold)??null,control.unwrapOptional(italic)??null,
    control.unwrapOptional(underlined)??null,control.unwrapOptional(strikethrough)??null,control.unwrapOptional(obfuscated)??null,
    control.unwrapOptional(clickEvent)??null,control.unwrapOptional(hoverEvent)??null,control.unwrapOptional(insertion)??null,
    control.unwrapOptional(fontValue)??null));
}

/** @param {unknown} domainOps @param {unknown} input @param {unknown} [textContext] @returns {ComponentStyle} */
export function decodeComponentStyle(domainOps,input,textContext) {
  const ops=requireComponentDomainOps(domainOps);
  return requireComponentStyle(ops.control.program().run(decodeComponentStyleTask(ops,input,textContext)),ops.budget);
}
