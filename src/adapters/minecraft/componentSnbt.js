import { types } from 'node:util';
import { requireComponentDecodeBudget, ComponentDecodeBudgetError } from './componentDecodeBudget.js';
import { ComponentCodecDataError } from './componentCodecControl.js';
import { parseComponentFloatDecimal } from './componentFloatDecimal.js';

/** @typedef {{type:string,value:any}} SnbtTag */
/** @typedef {Readonly<{keys:readonly string[],budget:import('./componentDecodeBudget.js').ComponentDecodeBudget,kind:'java-default-put-only'}>} CompoundOrigin */
/** @type {WeakMap<object,CompoundOrigin>} */const compoundOrigins=new WeakMap();
/** @type {WeakSet<object>} */const parsedRoots=new WeakSet();
/** 常量时间的来源存在性查询，不读调用者字段，不签发或注册外来值。 @param {unknown} value */
export function isParsedComponentSnbtSource(value) {return Boolean(value&&typeof value==='object'&&!types.isProxy(value)&&parsedRoots.has(value));}

/** 只读私有解析来源；不接受外部注册或字段凭据。 @param {unknown} value @param {unknown} sharedBudget */
export function readComponentSnbtCompoundOrigin(value,sharedBudget) {
  const budget=requireComponentDecodeBudget(sharedBudget);budget.step();
  if(!value||typeof value!=='object'||types.isProxy(value))return undefined;
  const origin=compoundOrigins.get(value);
  if(origin&&origin.budget!==budget)throw new ComponentDecodeBudgetError('foreignSnbtCompoundOrigin','SNBT构造历史不属于当前预算。');
  return origin;
}
const syntaxMessages=Object.freeze({
  expectedValue:'SNBT 缺少值。',expectedKey:'SNBT 缺少非空字段名。',
  expectedSymbol:'SNBT 缺少当前需要的分隔或闭合符号。',
  invalidEscape:'SNBT 引号中的转义无效。',unclosedString:'SNBT 引号尚未闭合。',
  mixedList:'SNBT 列表元素类型不一致。',mixedArray:'SNBT 数组元素类型不一致。',
  invalidArray:'SNBT 数组类型需要 B、I 或 L。',trailing:'SNBT 根后包含未消费内容。',
});
/** @type {WeakMap<object,Readonly<{reason:keyof typeof syntaxMessages,cursor:number,message:string}>>} */
const syntaxDetails=new WeakMap();
export class ComponentSnbtSyntaxError extends ComponentCodecDataError {
  /** @param {keyof typeof syntaxMessages} reason @param {number} cursor */
  constructor(reason,cursor) {
    super(syntaxMessages[reason]);this.name='ComponentSnbtSyntaxError';
    this.code='componentSnbtSyntax';this.reason=reason;this.cursor=cursor;
    syntaxDetails.set(this,Object.freeze({reason,cursor,message:syntaxMessages[reason]}));
  }
}
/** @param {unknown} error */
export function componentSnbtSyntaxDetails(error) {
  return error&&typeof error==='object'&&!types.isProxy(error)?syntaxDetails.get(error):undefined;
}
const floatPattern=/^[-+]?(?:[0-9]+[.]?|[0-9]*[.][0-9]+)(?:e[-+]?[0-9]+)?f$/i;
const bytePattern=/^[-+]?(?:0|[1-9][0-9]*)b$/i;
const longPattern=/^[-+]?(?:0|[1-9][0-9]*)l$/i;
const shortPattern=/^[-+]?(?:0|[1-9][0-9]*)s$/i;
const intPattern=/^[-+]?(?:0|[1-9][0-9]*)$/;
const doublePattern=/^[-+]?(?:[0-9]+[.]?|[0-9]*[.][0-9]+)(?:e[-+]?[0-9]+)?d$/i;
const plainDoublePattern=/^[-+]?(?:[0-9]+[.]|[0-9]*[.][0-9]+)(?:e[-+]?[0-9]+)?$/i;
/** @param {number} code */
export function isComponentJavaWhitespace(code) {
  return code>=9&&code<=13||code>=28&&code<=32||code===0x1680
    ||code>=0x2000&&code<=0x2006||code>=0x2008&&code<=0x200a
    ||code===0x2028||code===0x2029||code===0x205f||code===0x3000;
}
/** @param {string} character */
function unquoted(character) {
  const code=character.charCodeAt(0);
  return code>=48&&code<=57||code>=65&&code<=90||code>=97&&code<=122
    ||code===95||code===46||code===43||code===45;
}
/** @param {unknown} source @param {unknown} sharedBudget @param {number} [start] */
function createReader(source,sharedBudget,start=0) {
  const budget=requireComponentDecodeBudget(sharedBudget);budget.step();
  if(typeof source!=='string')throw new TypeError('SNBT 读取需要文本。');
  if(typeof start!=='number'||!Number.isSafeInteger(start)||start<0||start>source.length) {
    throw new TypeError('SNBT 起点必须为文本范围内的 UTF-16 单元位置。');
  }
  const input=source;let cursor=start;
  /** @param {keyof typeof syntaxMessages} reason @param {number} [at] @returns {never} */
  function fail(reason,at=cursor) {cursor=at;throw new ComponentSnbtSyntaxError(reason,at);}
  function peek() {budget.step();return input.charAt(cursor);}
  function skipWhitespace() {
    while(cursor<input.length&&isComponentJavaWhitespace(peek().charCodeAt(0)))cursor++;
  }
  /** @param {string} symbol */
  function expect(symbol) {skipWhitespace();if(peek()!==symbol)fail('expectedSymbol');cursor++;}
  /** @param {string} type @param {any} value @param {boolean} [reusedValue] @returns {SnbtTag} */
  function tag(type,value,reusedValue=false) {
    budget.step(3);budget.reserve(reusedValue?2:3,9+type.length);return Object.freeze({type,value});
  }
  function readString() {
    const opening=peek();
    if(opening!=='"'&&opening!=="'") {
      const start=cursor;
      while(cursor<input.length&&unquoted(peek()))cursor++;
      const length=cursor-start;budget.reserve(1,length);budget.step(length+1);
      return input.slice(start,cursor);
    }
    cursor++;budget.reserve(1,0);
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
    while(cursor<input.length) {
      const character=peek();cursor++;
      if(character===opening) {
        flush();budget.step(totalUnits+1);return pieces.join('');
      }
      if(character==='\\') {
        if(cursor===input.length)fail('unclosedString');
        const escaped=peek();cursor++;
        if(escaped!==opening&&escaped!=='\\')fail('invalidEscape',cursor-1);
        emit(escaped.charCodeAt(0));
      } else emit(character.charCodeAt(0));
    }
    fail('unclosedString');
  }
  /** @param {RegExp} pattern @param {string} text */
  function matches(pattern,text) {budget.step(text.length+1);return pattern.test(text);}
  /** @param {string} text @returns {SnbtTag} */
  function typedValue(text) {
    const string=()=>tag('string',text,true);
    if(matches(floatPattern,text)) {
      budget.step(text.length);const value=parseComponentFloatDecimal(text.slice(0,-1),budget);
      return tag('float',value===0?0:value);
    }
    for(const [type,pattern,min,max,digits]of /** @type {[string,RegExp,bigint,bigint,number][]} */([
      ['byte',bytePattern,-128n,127n,3],['long',longPattern,-(1n<<63n),(1n<<63n)-1n,19],
      ['short',shortPattern,-32768n,32767n,5],['int',intPattern,-2147483648n,2147483647n,10],
    ])) {
      if(!matches(pattern,text))continue;
      const length=text.length-(type==='int'?0:1),signed=text[0]==='-'||text[0]==='+';
      if(length-(signed?1:0)>digits)return string();
      budget.step(length+1);const number=BigInt(text.slice(0,length));
      if(number<min||number>max)return string();
      return tag(type,type==='long'?number:Number(number));
    }
    const suffixed=matches(doublePattern,text);
    if(suffixed||matches(plainDoublePattern,text)) {
      budget.step(text.length+1);
      const number=Number(suffixed?text.slice(0,-1):text);
      return tag('double',number===0?0:number);
    }
    if(matches(/^(?:true|false)$/i,text))return tag('byte',text.length===4?1:0);
    return string();
  }
  /** @param {any[]} array @param {any} value */
  function append(array,value) {
    budget.step();const index=String(array.length);
    budget.reserve(1,index.length);array.push(value);
  }
  function separator() {
    skipWhitespace();if(peek()!==',')return false;
    cursor++;skipWhitespace();return true;
  }
  /** @returns {SnbtTag} */
  function readCompound() {
    const release=budget.enter();
    try {
      expect('{');budget.reserve(3,17);
      budget.reserve(1,0);/** @type {string[]} */const keys=[];
      /** @type {Record<string,SnbtTag>} */const value={};let fields=0;
      skipWhitespace();
      while(cursor<input.length&&peek()!=='}') {
        const start=cursor,name=readString();
        if(!name.length)fail('expectedKey',start);
        expect(':');const child=readValue();
        budget.step();if(!Object.hasOwn(value,name)) {
          let digits=1;for(let rest=keys.length;rest>=10;rest=Math.floor(rest/10)){budget.step();digits++;}
          budget.reserve(1,digits);keys.push(name);fields++;
        }
        Object.defineProperty(value,name,{value:child,enumerable:true,writable:true,configurable:true});
        if(!separator())break;
        if(cursor===input.length)fail('expectedKey');
      }
      expect('}');budget.step(fields+1);Object.freeze(value);
      budget.reserve(4,34);Object.freeze(keys);
      compoundOrigins.set(value,Object.freeze({keys,budget,kind:'java-default-put-only'}));
      budget.step(3);return Object.freeze({type:'compound',value});
    } finally {release();}
  }
  /** @returns {SnbtTag} */
  function readList() {
    const release=budget.enter();
    try {
      budget.step(2);
      const start=cursor,marker=input.charAt(cursor+1);
      const typed=input.charAt(cursor+2)===';'&&marker!=='"'&&marker!=="'";
      expect('[');
      if(typed) {
        cursor+=2;
        const types=/** @type {Record<string,readonly [string,string]>} */({
          B:['byteArray','byte'],I:['intArray','int'],L:['longArray','long'],
        });
        if(!Object.hasOwn(types,marker))fail('invalidArray',start+1);
        const [type,elementType]=types[marker];
        budget.reserve(3,9+type.length);
        /** @type {any[]} */const values=[];
        skipWhitespace();
        while(cursor<input.length&&peek()!==']') {
          const at=cursor,element=readValue();
          if(element.type!==elementType)fail('mixedArray',at);
          append(values,element.value);
          if(!separator())break;
          if(cursor===input.length)fail('expectedValue');
        }
        expect(']');budget.step(values.length+1);Object.freeze(values);
        budget.step(3);return Object.freeze({type,value:values});
      }
      budget.reserve(5,22);
      /** @type {any[]} */const values=[];
      let elementType='end';skipWhitespace();
      while(cursor<input.length&&peek()!==']') {
        const at=cursor,element=readValue();
        if(elementType==='end')elementType=element.type;
        else if(element.type!==elementType)fail('mixedList',at);
        append(values,element.value);
        if(!separator())break;
        if(cursor===input.length)fail('expectedValue');
      }
      expect(']');budget.reserve(0,elementType.length);
      budget.step(values.length+1);Object.freeze(values);
      budget.step(6);return Object.freeze({type:'list',value:Object.freeze({type:elementType,value:values})});
    } finally {release();}
  }
  /** @returns {SnbtTag} */
  function readValue() {
    skipWhitespace();const start=cursor,character=peek();
    if(!character)fail('expectedValue');
    if(character==='{')return readCompound();
    if(character==='[')return readList();
    const quoted=character==='"'||character==="'",text=readString();
    if(quoted)return tag('string',text,true);
    if(!text.length)fail('expectedValue',start);
    return typedValue(text);
  }
  function finish() {skipWhitespace();if(cursor<input.length)fail('trailing');}
  return {budget,readString,readValue,readCompound,finish,cursor:()=>cursor};
}

/** 完整 Compound 入口；所有生成数据和失败尝试共享同一预算。
 * @param {unknown} source @param {unknown} sharedBudget */
export function parseComponentSnbt(source,sharedBudget) {
  const reader=createReader(source,sharedBudget),tag=reader.readCompound();reader.finish();reader.budget.reserve(1,0);parsedRoots.add(tag);return tag;
}
/** 任意 Tag 前缀入口，cursor 为 UTF-16 单元位置。
 * @param {unknown} source @param {unknown} sharedBudget @param {number} [start] */
export function readComponentSnbtValue(source,sharedBudget,start=0) {
  const reader=createReader(source,sharedBudget,start),tag=reader.readValue();
  reader.budget.step(3);reader.budget.reserve(4,9);parsedRoots.add(tag);return Object.freeze({tag,cursor:reader.cursor()});
}
/** Brigadier 字符串前缀；从当前位置读取，不自动跳过空白。
 * @param {unknown} source @param {unknown} sharedBudget @param {number} [start] */
export function readComponentSnbtString(source,sharedBudget,start=0) {
  const reader=createReader(source,sharedBudget,start),value=reader.readString();
  reader.budget.step(3);reader.budget.reserve(3,11);return Object.freeze({value,cursor:reader.cursor()});
}

/** Compound 前缀用于表达式内嵌匹配；不消费后续路径。
 * @param {unknown} source @param {unknown} sharedBudget @param {number} [start] */
export function readComponentSnbtCompound(source,sharedBudget,start=0) {
  const reader=createReader(source,sharedBudget,start),tag=reader.readCompound();
  reader.budget.step(3);reader.budget.reserve(4,9);parsedRoots.add(tag);return Object.freeze({tag,cursor:reader.cursor()});
}
