import { types } from 'node:util';
import { requireComponentDecodeBudget } from './componentDecodeBudget.js';
import { parseComponentFloatDecimal } from './componentFloatDecimal.js';
import { componentSnbtSyntaxDetails,isComponentJavaWhitespace,readComponentSnbtString,readComponentSnbtCompound } from './componentSnbt.js';

/** @type {WeakMap<object,Readonly<{reason:string,cursor:number}>>} */
const syntaxDetails=new WeakMap();
/** @type {WeakSet<object>} */const boundsErrors=new WeakSet();
export class ComponentExpressionSyntaxError extends Error {
  /** @param {string} reason @param {number} cursor @param {string} message */
  constructor(reason,cursor,message) {
    if(typeof reason!=='string'||typeof message!=='string'||typeof cursor!=='number'
      ||!Number.isSafeInteger(cursor)||cursor<0)throw new TypeError('表达式语法错误需要原因和有效游标。');
    super(message);this.name='ComponentExpressionSyntaxError';this.code='componentExpressionSyntax';
    this.reason=reason;this.cursor=cursor;this.javaClass='com.mojang.brigadier.exceptions.CommandSyntaxException';
    syntaxDetails.set(this,Object.freeze({reason,cursor}));
  }
}
export class ComponentExpressionBoundsError extends RangeError {
  /** @param {number} cursor @param {number} length */
  constructor(cursor,length) {
    super('表达式读取位置超出文本范围。');this.name='ComponentExpressionBoundsError';
    this.code='componentExpressionBounds';this.cursor=cursor;this.length=length;
    this.javaClass='java.lang.StringIndexOutOfBoundsException';boundsErrors.add(this);
  }
}
/** 只读取本模块签发的原始语法位置，不读取可变公开字段。 @param {unknown} error */
export function componentExpressionSyntaxDetails(error) {
  return error&&typeof error==='object'&&!types.isProxy(error)?syntaxDetails.get(error):undefined;
}
/** @param {unknown} error */
export function isComponentExpressionBoundsError(error){return Boolean(error&&typeof error==='object'&&!types.isProxy(error)&&boundsErrors.has(error));}
const decimalPattern=/^-?(?:[0-9]+(?:[.][0-9]*)?|[.][0-9]+)$/;
/** @param {number} code */
function numeric(code) {return code>=48&&code<=57||code===46||code===45;}

/** 表达式内部共享游标；字段读取不自动去空白或要求全部消费。
 * @param {unknown} source @param {unknown} sharedBudget @param {number} [start] */
export function createComponentExpressionCursor(source,sharedBudget,start=0) {
  const budget=requireComponentDecodeBudget(sharedBudget);budget.step();
  if(typeof source!=='string')throw new TypeError('表达式读取需要文本。');
  if(typeof start!=='number'||!Number.isSafeInteger(start)||start<0||start>source.length) {
    throw new TypeError('表达式起点必须为文本范围内的 UTF-16 单元位置。');
  }
  const input=source;let cursor=start;
  /** @param {number} count */
  function integer(count) {
    if(typeof count!=='number'||!Number.isSafeInteger(count))throw new TypeError('表达式位置需要安全整数。');
  }
  function position() {budget.step();return cursor;}
  /** @param {number} at */
  function move(at) {
    budget.step();integer(at);
    if(at<0||at>input.length)throw new TypeError('表达式游标必须在文本范围内。');
    cursor=at;
  }
  /** @param {number} [count] */
  function canRead(count=1) {
    budget.step();integer(count);
    if(count<0)throw new TypeError('表达式读取长度必须为非负整数。');
    return count<=input.length-cursor;
  }
  /** @param {number} at */
  function unit(at) {
    if(at<0||at>=input.length)throw new ComponentExpressionBoundsError(at,input.length);
    return input.charAt(at);
  }
  /** @param {number} [offset] */
  function peek(offset=0) {budget.step();integer(offset);return unit(cursor+offset);}
  function read() {budget.step();const at=cursor;cursor++;return unit(at);}
  function skip() {budget.step();cursor++;}
  function skipWhitespace() {
    while(canRead()&&isComponentJavaWhitespace(peek().charCodeAt(0)))skip();
  }
  /** @param {number} begin @param {number} end */
  function slice(begin,end) {
    budget.step();integer(begin);integer(end);
    if(begin<0||end<begin||end>input.length)throw new TypeError('表达式切片范围不合法。');
    let bytes=0;
    for(let index=begin;index<end;index++) {
      budget.step();const code=input.charCodeAt(index);
      if(code>=0xd800&&code<=0xdbff&&index+1<end) {
        budget.step();const next=input.charCodeAt(index+1);
        if(next>=0xdc00&&next<=0xdfff) {bytes+=4;index++;continue;}
      }
      bytes+=code<=0x7f?1:code<=0x7ff?2:3;
    }
    budget.reserve(1,bytes);budget.step(end-begin+1);return input.slice(begin,end);
  }
  /** @param {string} reason @param {string} message @returns {never} */
  function fail(reason,message) {throw new ComponentExpressionSyntaxError(reason,cursor,message);}
  /** @param {string} symbol */
  function expect(symbol) {
    budget.step();
    if(typeof symbol!=='string'||symbol.length!==1)throw new TypeError('表达式分隔符需要一个 UTF-16 单元。');
    if(!canRead()||peek()!==symbol)fail('expectedSymbol','表达式缺少当前需要的分隔符。');
    skip();
  }
  function numericSpan() {
    const begin=cursor;
    while(canRead()&&numeric(peek().charCodeAt(0)))skip();
    return begin;
  }
  function readInt() {
    const begin=numericSpan(),end=cursor;
    if(begin===end)fail('expectedInt','表达式缺少整数。');
    const negative=input.charAt(begin)==='-',digits=negative?begin+1:begin;
    let value=0,invalid=digits===end;
    for(let index=digits;index<end;index++) {
      budget.step();const code=input.charCodeAt(index)-48;
      if(code<0||code>9) {invalid=true;continue;}
      if(invalid)continue;
      value=value*10+code;
      if(value>(negative?2147483648:2147483647))invalid=true;
    }
    if(invalid) {cursor=begin;fail('invalidInt','表达式整数无效或超出 signed32 范围。');}
    return negative&&value!==0?-value:value;
  }
  /** @param {'float'|'double'} type */
  function readDecimal(type) {
    const begin=numericSpan();
    if(begin===cursor)fail(type==='float'?'expectedFloat':'expectedDouble','表达式缺少浮点数。');
    const text=slice(begin,cursor);
    budget.step(text.length+1);
    if(!decimalPattern.test(text)) {
      cursor=begin;fail(type==='float'?'invalidFloat':'invalidDouble','表达式浮点数无效。');
    }
    if(type==='float')return parseComponentFloatDecimal(text,budget);
    budget.step(text.length+1);return Number(text);
  }
  /** @param {unknown} error @returns {never} */
  function snbtFailure(error) {
    const details=componentSnbtSyntaxDetails(error);
    if(!details)throw error;
    cursor=details.cursor;
    throw new ComponentExpressionSyntaxError('snbt.'+details.reason,cursor,details.message);
  }
  function readString() {
    try {
      const result=readComponentSnbtString(input,budget,cursor);cursor=result.cursor;return result.value;
    } catch(error) {return snbtFailure(error);}
  }
  function readCompound() {
    try {
      const result=readComponentSnbtCompound(input,budget,cursor);cursor=result.cursor;return result.tag;
    } catch(error) {return snbtFailure(error);}
  }
  return Object.freeze({source:input,budget,position,move,canRead,peek,read,skip,skipWhitespace,slice,
    expect,readInt,readDouble:()=>readDecimal('double'),readFloat:()=>readDecimal('float'),readString,readCompound});
}
