import { types } from 'node:util';
import { requireComponentDecodeBudget,ComponentDecodeBudgetError } from './componentDecodeBudget.js';
import { ComponentCodecDataError } from './componentCodecControl.js';

/** @typedef {Readonly<{key:string,value:ComponentJsonValue}>} ComponentJsonEntry */
/** @typedef {Readonly<{kind:'null'}>|Readonly<{kind:'string',value:string}>|
 * Readonly<{kind:'boolean',value:boolean}>|Readonly<{kind:'number',lexeme:string}>|
 * Readonly<{kind:'array',values:readonly ComponentJsonValue[]}>|
 * Readonly<{kind:'object',entries:readonly ComponentJsonEntry[]}>} ComponentJsonValue */

/** @type {WeakMap<object,ReturnType<typeof requireComponentDecodeBudget>>} */
const parsedValues=new WeakMap();
/** @type {WeakMap<object,number>} */
const containerHeights=new WeakMap();
/** @param {ComponentJsonValue} value */
function containerHeight(value) {
  const height=containerHeights.get(value);
  if(height===undefined)throw new TypeError('组件 JSON 签发值缺少容器高度。');
  return height;
}
const syntaxMessages=Object.freeze({
  expectedValue:'JSON 缺少值。',expectedName:'JSON 缺少字段名。',
  expectedColon:'JSON 字段名后缺少值分隔符。',expectedSeparator:'JSON 缺少分隔或闭合符号。',
  invalidEscape:'JSON 引号中的转义无效。',invalidUnicode:'JSON Unicode 转义需要四个 ASCII 十六进制单元。',
  unclosedString:'JSON 引号尚未闭合。',unclosedComment:'JSON 块注释尚未闭合。',
  trailing:'JSON 根后包含未消费内容。',
});
/** @type {WeakMap<object,Readonly<{reason:keyof typeof syntaxMessages,cursor:number}>>} */const syntaxDetails=new WeakMap();
/** @param {unknown} error */
export function componentJsonSyntaxDetails(error){return error&&typeof error==='object'&&!types.isProxy(error)?syntaxDetails.get(error):undefined;}
export class ComponentJsonSyntaxError extends ComponentCodecDataError {
  /** @param {keyof typeof syntaxMessages} reason @param {number} cursor */
  constructor(reason,cursor) {
    super(syntaxMessages[reason]);this.name='ComponentJsonSyntaxError';
    this.code='componentJsonSyntax';this.reason=reason;this.cursor=cursor;syntaxDetails.set(this,Object.freeze({reason,cursor}));
  }
}

/** @param {number} code */
function whitespace(code) {return code===32||code===9||code===10||code===13;}
/** @param {number} code */
function literal(code) {
  return ![9,10,12,13,32,35,44,47,58,59,61,91,92,93,123,125].includes(code);
}
// U+2028/U+2029 属于裸词素，正则不使用多行模式。
const numberPattern=/^-?(?:0|[1-9][0-9]*)(?:[.][0-9]+)?(?:[eE][-+]?[0-9]+)?$/;

/** 仅接受本模块发布的冻结值，不读取外来对象的字段或方法。
 * @param {unknown} value @param {unknown} sharedBudget @returns {ComponentJsonValue} */
export function requireComponentJsonValue(value,sharedBudget) {
  const budget=requireComponentDecodeBudget(sharedBudget);
  if(!value||typeof value!=='object'||types.isProxy(value)||parsedValues.get(value)!==budget) {
    throw new TypeError('JSON 读取需要同一预算签发的冻结值。');
  }
  return /** @type {ComponentJsonValue} */(value);
}

/** Gson 2.10.1 的文本读取语义；数字保留词素，数值解释由 JsonOps 完成。
 * @param {unknown} source @param {unknown} sharedBudget @returns {ComponentJsonValue} */
export function parseComponentJson(source,sharedBudget) {
  const budget=requireComponentDecodeBudget(sharedBudget);budget.step();
  if(typeof source!=='string')throw new TypeError('JSON 读取需要文本。');
  const input=source;let cursor=0;
  /** @param {keyof typeof syntaxMessages} reason @returns {never} */
  function fail(reason) {throw new ComponentJsonSyntaxError(reason,cursor);}
  /** @param {number} [offset] */
  function peek(offset=0) {budget.step();return input.charCodeAt(cursor+offset);}
  function take() {budget.step();const code=input.charCodeAt(cursor);if(cursor<input.length)cursor++;return code;}
  /** @template {object} T @param {T} value @param {number} fields @param {number} [height] @returns {Readonly<T>} */
  function publish(value,fields,height=0) {
    budget.step(fields+2);const result=Object.freeze(value);
    parsedValues.set(result,budget);containerHeights.set(result,height);return result;
  }
  /** @returns {ComponentJsonValue} */
  function nullValue() {budget.reserve(2,8);return publish({kind:/** @type {const} */('null')},1);}
  /** @param {boolean} value @returns {ComponentJsonValue} */
  function booleanValue(value) {budget.reserve(3,16);return publish({kind:/** @type {const} */('boolean'),value},2);}
  /** @param {string} value @returns {ComponentJsonValue} */
  function stringValue(value) {budget.reserve(2,15);return publish({kind:/** @type {const} */('string'),value},2);}
  /** @param {string} lexeme @returns {ComponentJsonValue} */
  function numberValue(lexeme) {budget.reserve(2,16);return publish({kind:/** @type {const} */('number'),lexeme},2);}

  function skipLineComment() {
    while(cursor<input.length) {const code=take();if(code===10||code===13)return;}
  }
  function skipWhitespaceAndComments() {
    while(cursor<input.length) {
      const code=peek();
      if(whitespace(code)) {cursor++;continue;}
      if(code===35) {cursor++;skipLineComment();continue;}
      if(code!==47)return;
      const next=peek(1);
      if(next===47) {cursor+=2;skipLineComment();continue;}
      if(next!==42)return;
      cursor+=2;let closed=false;
      while(cursor<input.length) {
        if(take()===42&&peek()===47) {cursor++;closed=true;break;}
      }
      if(!closed)fail('unclosedComment');
    }
  }

  function textBuilder() {
    budget.reserve(1,0);
    /** @type {number[]} */const units=[];
    /** @type {string[]} */const pieces=[];
    let totalUnits=0,previousHigh=false;
    function flush() {
      if(!units.length)return;
      budget.step(units.length+1);pieces.push(String.fromCharCode(...units));units.length=0;
    }
    /** @param {number} code */
    function emit(code) {
      const low=code>=0xdc00&&code<=0xdfff;
      const bytes=low&&previousHigh?1:code<=0x7f?1:code<=0x7ff?2:3;
      budget.reserve(0,bytes);budget.step();units.push(code);totalUnits++;
      previousHigh=code>=0xd800&&code<=0xdbff;
      if(units.length===1024)flush();
    }
    function finish() {flush();budget.step(totalUnits+1);return pieces.join('');}
    return {emit,finish};
  }
  /** @param {number} code */
  function hexadecimal(code) {
    if(code>=48&&code<=57)return code-48;
    if(code>=65&&code<=70)return code-55;
    if(code>=97&&code<=102)return code-87;
    return -1;
  }
  function escaped() {
    if(cursor===input.length)fail('unclosedString');
    const code=take();
    if(code===117) {
      let value=0;
      for(let index=0;index<4;index++) {
        if(cursor===input.length)fail('invalidUnicode');
        const digit=hexadecimal(take());if(digit<0)fail('invalidUnicode');
        value=value*16+digit;
      }
      return value;
    }
    if(code===34||code===39||code===47||code===92||code===10)return code;
    if(code===98)return 8;
    if(code===102)return 12;
    if(code===110)return 10;
    if(code===114)return 13;
    if(code===116)return 9;
    fail('invalidEscape');
  }
  function readQuoted() {
    const opening=take(),builder=textBuilder();
    while(cursor<input.length) {
      const code=take();
      if(code===opening)return builder.finish();
      builder.emit(code===92?escaped():code);
    }
    fail('unclosedString');
  }
  function readBare() {
    const builder=textBuilder();
    while(cursor<input.length&&literal(peek()))builder.emit(take());
    return builder.finish();
  }
  /** @param {string} text @returns {ComponentJsonValue} */
  function bareValue(text) {
    if(!text.length)fail('expectedValue');
    budget.step(text.length+1);
    if(/^(?:true|false)$/i.test(text))return booleanValue(text.length===4);
    budget.step(text.length+1);
    if(/^null$/i.test(text))return nullValue();
    // JsonReader.peekNumber 在 1024 单元尚未结束时放弃数字分支。
    if(text.length<1024) {
      budget.step(text.length*3+1);
      if(numberPattern.test(text))return numberValue(text);
    }
    return stringValue(text);
  }
  /** @param {ComponentJsonValue[]} values @param {ComponentJsonValue} value */
  function append(values,value) {
    budget.step();const index=String(values.length);budget.reserve(1,index.length);values.push(value);
  }
  /** @returns {ComponentJsonValue} */
  function readArray() {
    const release=budget.enter();
    try {
      take();budget.reserve(3,15);
      /** @type {ComponentJsonValue[]} */const values=[];
      skipWhitespaceAndComments();
      if(peek()===93)cursor++;
      else {
        while(true) {
          skipWhitespaceAndComments();const code=peek();
          if(cursor===input.length)fail('expectedValue');
          append(values,code===44||code===59||code===93?nullValue():readValue());
          skipWhitespaceAndComments();const separator=take();
          if(separator===93)break;
          if(separator!==44&&separator!==59)fail('expectedSeparator');
        }
      }
      let height=1;
      for(const child of values) {budget.step();height=Math.max(height,1+containerHeight(child));}
      budget.step();Object.freeze(values);
      return publish({kind:/** @type {const} */('array'),values},2,height);
    } finally {release();}
  }
  /** @returns {ComponentJsonValue} */
  function readObject() {
    const release=budget.enter();
    try {
      take();budget.reserve(3,17);
      /** @type {{key:string,value:ComponentJsonValue}[]} */const entries=[];
      /** @type {Map<string,number>} */const indices=new Map();
      skipWhitespaceAndComments();
      if(peek()===125)cursor++;
      else {
        while(true) {
          skipWhitespaceAndComments();const code=peek();
          const key=code===34||code===39?readQuoted():readBare();
          if(code!==34&&code!==39&&!key.length)fail('expectedName');
          skipWhitespaceAndComments();const separator=take();
          if(separator===61) {if(peek()===62)cursor++;}
          else if(separator!==58)fail('expectedColon');
          const value=readValue();
          budget.step();const index=indices.get(key);
          if(index===undefined) {
            budget.step();const position=String(entries.length);
            budget.reserve(3,8+position.length);
            indices.set(key,entries.length);entries.push({key,value});
          } else {budget.step();entries[index].value=value;}
          skipWhitespaceAndComments();const following=take();
          if(following===125)break;
          if(following!==44&&following!==59)fail('expectedSeparator');
        }
      }
      let height=1;
      for(const entry of entries) {budget.step(3);height=Math.max(height,1+containerHeight(entry.value));Object.freeze(entry);}
      budget.step(entries.length+1);Object.freeze(entries);
      return publish({kind:/** @type {const} */('object'),entries},2,height);
    } finally {release();}
  }
  /** @returns {ComponentJsonValue} */
  function readValue() {
    skipWhitespaceAndComments();const code=peek();
    if(cursor===input.length)fail('expectedValue');
    if(code===91)return readArray();
    if(code===123)return readObject();
    if(code===34||code===39)return stringValue(readQuoted());
    return bareValue(readBare());
  }

  if(peek()===0xfeff)cursor++;
  skipWhitespaceAndComments();
  budget.step(6);if(input.startsWith(")]}'\n",cursor))cursor+=5;
  skipWhitespaceAndComments();
  const root=cursor===input.length?nullValue():readValue();
  if(root.kind!=='null') {
    while(cursor<input.length&&whitespace(peek()))cursor++;
    if(cursor!==input.length)fail('trailing');
  }
  return root;
}

/** JsonOps.createList 保留源值身份，将 Java null 归一为本预算签发的 JsonNull。
 * @param {unknown} source @param {unknown} sharedBudget
 * @returns {Extract<ComponentJsonValue,{kind:'array'}>} */
export function createComponentJsonArray(source,sharedBudget) {
  const budget=requireComponentDecodeBudget(sharedBudget);budget.step();
  if(types.isProxy(source)||!Array.isArray(source)||Object.getPrototypeOf(source)!==Array.prototype) {
    throw new TypeError('JSON 列表构造需要普通连续数组视图。');
  }
  const length=source.length;budget.step(length+1);
  let indexBytes=length>0?1:0;
  for(let first=1,width=1;first<length;first*=10,width++) {
    budget.step();indexBytes+=(Math.min(length,first*10)-first)*width;
  }
  budget.reserve(length*2+4,indexBytes*2+21);
  const keys=Reflect.ownKeys(source);
  if(keys.length!==length+1)throw new TypeError('JSON 列表来源不能包含空缺或额外字段。');
  /** @type {ComponentJsonValue[]} */const values=[];
  /** @type {Extract<ComponentJsonValue,{kind:'null'}>|undefined} */let normalizedNull;
  let height=1;
  for(let index=0;index<length;index++) {
    budget.step();const field=Object.getOwnPropertyDescriptor(source,String(index));
    if(!field||!Object.hasOwn(field,'value'))throw new TypeError('JSON 列表来源不能包含访问器。');
    if(field.value===null) {
      if(normalizedNull===undefined) {
        budget.reserve(2,8);budget.step(2);
        normalizedNull=Object.freeze({kind:/** @type {const} */('null')});
        parsedValues.set(normalizedNull,budget);containerHeights.set(normalizedNull,0);
      }
      values.push(normalizedNull);
    } else {
      budget.step();const child=requireComponentJsonValue(field.value,budget);
      height=Math.max(height,1+containerHeight(child));values.push(child);
    }
  }
  budget.step();
  if(height>budget.remaining().maxDepth)throw new ComponentDecodeBudgetError('componentDepthLimit','组件 JSON 生成树的容器深度超过预算。');
  budget.step(values.length+4);Object.freeze(values);
  const result=Object.freeze({kind:/** @type {const} */('array'),values});
  parsedValues.set(result,budget);containerHeights.set(result,height);return result;
}
