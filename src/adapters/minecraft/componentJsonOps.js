import { types } from 'node:util';
import { requireComponentDecodeBudget } from './componentDecodeBudget.js';
import { requireComponentJsonValue,createComponentJsonArray } from './componentJson.js';
import { ComponentCodecDataError } from './componentCodecControl.js';
import { parseComponentFloatDecimal } from './componentFloatDecimal.js';

/** @typedef {import('./componentJson.js').ComponentJsonValue} JsonValue */
/** @typedef {Extract<JsonValue,{kind:'number'}>} JsonNumber */
/** @typedef {Readonly<{type:'byte'|'short'|'int'|'float'|'double',value:number}>|
 * Readonly<{type:'long',value:bigint}>|Readonly<{type:'string',value:string}>|
 * Readonly<{type:'boolean',value:boolean}>|Readonly<{type:'null',value:null}>|
 * Readonly<{type:'byteList'|'intList',value:readonly number[]}>|Readonly<{type:'longList',value:readonly bigint[]}>|
 * Readonly<{type:'list',value:readonly ComponentJavaValue[]}>|
 * Readonly<{type:'map',value:readonly Readonly<{key:string,value:ComponentJavaValue}>[]}>} ComponentJavaValue */
/** @typedef {{negative:boolean,start:number,end:number,digits:number,firstNonzero:number,lastNonzero:number,scale:number}} DecimalModel */
/** @typedef {ReturnType<typeof requireComponentDecodeBudget>} DecodeBudget */
const minLong=-(1n<<63n),maxLong=(1n<<63n)-1n,longMask=(1n<<64n)-1n;

/** @type {WeakMap<object,'number'|'null'>} */const javaErrors=new WeakMap();
/** @param {unknown} error */
export function componentJsonJavaExceptionKind(error){return error&&typeof error==='object'&&!types.isProxy(error)?javaErrors.get(error):undefined;}
export class ComponentJsonNumberError extends Error {
  /** @param {'exponentDigits'|'scaleOutOfRange'} reason */
  constructor(reason) {
    super(reason==='exponentDigits'?'JSON 数值指数包含过多有效数字。':'JSON 数值的小数标度超出 Java signed32 范围。');
    this.name='ComponentJsonNumberError';this.code='componentJsonNumber';this.reason=reason;
    this.javaClass='java.lang.NumberFormatException';javaErrors.set(this,'number');
  }
}
export class ComponentJavaConversionError extends Error {
  constructor() {
    super('JsonOps 递归转换收到 Java null 输入。');this.name='ComponentJavaConversionError';
    this.code='componentJavaNullInput';this.javaClass='java.lang.NullPointerException';javaErrors.set(this,'null');
  }
}

/** 原词素已经过 JSON 数字词法准入；指数只形成至多十位的安全整数。
 * @param {string} token @param {DecodeBudget} budget @returns {DecimalModel} */
function decimalModel(token,budget) {
  budget.step();const negative=token[0]==='-',start=negative?1:0;
  let cursor=start,digits=0,fractionDigits=0,firstNonzero=-1,lastNonzero=-1,decimal=false;
  while(cursor<token.length) {
    budget.step();const code=token.charCodeAt(cursor);
    if(code===101||code===69)break;
    cursor++;
    if(code===46) {decimal=true;continue;}
    if(code!==48) {if(firstNonzero===-1)firstNonzero=digits;lastNonzero=digits;}
    digits++;if(decimal)fractionDigits++;
  }
  const end=cursor;
  let exponent=0,exponentNegative=false,exponentDigits=0,started=false;
  if(cursor<token.length) {
    cursor++;budget.step();
    if(token[cursor]==='-'||token[cursor]==='+') {budget.step();exponentNegative=token[cursor++]==='-';}
    while(cursor<token.length) {
      budget.step();const digit=token.charCodeAt(cursor++)-48;
      if(digit!==0)started=true;
      if(started&&++exponentDigits>10)throw new ComponentJsonNumberError('exponentDigits');
      exponent=exponent*10+digit;
    }
  }
  if(exponentNegative)exponent=-exponent;
  budget.step();const scale=fractionDigits-exponent;
  if(scale< -2147483648||scale>2147483647)throw new ComponentJsonNumberError('scaleOutOfRange');
  budget.step(8);return {negative,start,end,digits,firstNonzero,lastNonzero,scale};
}

/** @param {string} token @param {DecimalModel} model @param {boolean} modular @param {DecodeBudget} budget */
function integerMagnitude(token,model,modular,budget) {
  const retained=Math.min(model.digits,model.digits-model.scale),zeros=Math.max(0,-model.scale);
  budget.step();
  if(zeros>63||!modular&&retained+zeros-model.firstNonzero>19)throw new RangeError('整数转换超过已证明的位数边界。');
  let result=0n,index=0;
  for(let cursor=model.start;cursor<model.end&&index<retained;cursor++) {
    budget.step(7);const code=token.charCodeAt(cursor);
    if(code===46)continue;
    result=result*10n+BigInt(code-48);
    if(modular)result&=longMask;
    index++;
  }
  for(let index=0;index<zeros;index++) {
    budget.step(6);result*=10n;
    if(modular)result&=longMask;
  }
  return result;
}

/** Java BigDecimal.longValue 向零截断后取低64位；每个乘10中间值至多68位。
 * @param {string} token @param {DecimalModel} model @param {DecodeBudget} budget */
function integerLong(token,model,budget) {
  budget.step();
  if(model.firstNonzero===-1||model.digits-model.scale<=model.firstNonzero||model.scale<=-64)return 0n;
  const magnitude=integerMagnitude(token,model,true,budget);
  budget.step(3);return BigInt.asIntN(64,model.negative?-magnitude:magnitude);
}
/** 不可表示为精确signed64时返回undefined，供唯一的浮点选型分支处理。
 * @param {string} token @param {DecimalModel} model @param {DecodeBudget} budget */
function exactLong(token,model,budget) {
  budget.step();
  if(model.firstNonzero===-1)return 0n;
  const retained=model.digits-model.scale;
  if(model.lastNonzero>=retained||retained-model.firstNonzero>19)return undefined;
  const magnitude=integerMagnitude(token,model,false,budget);
  budget.step(3);const value=model.negative?-magnitude:magnitude;
  return value<minLong||value>maxLong?undefined:value;
}

/** 已签发的 JSON 树仅在原预算下读取；新Java表示与失败尝试继续累计。
 * @param {unknown} source @param {unknown} sharedBudget */
export function createComponentJsonOps(source,sharedBudget) {
  const budget=requireComponentDecodeBudget(sharedBudget);budget.step();
  const root=requireComponentJsonValue(source,budget);
  /** @type {WeakMap<object,readonly (JsonValue|null)[]>} */const lists=new WeakMap();
  /** @param {unknown} input */
  function value(input) {budget.step();return input===null?null:requireComponentJsonValue(input,budget);}
  /** @param {unknown} input */
  function readString(input) {
    const item=value(input);if(item?.kind!=='string')throw new ComponentCodecDataError('JSON 字段需要 String。');
    return item.value;
  }
  /** @param {unknown} input */
  function readBoolean(input) {
    const item=value(input);if(item?.kind!=='boolean')throw new ComponentCodecDataError('JSON 字段需要 Boolean。');
    return item.value;
  }
  /** @param {unknown} input @returns {JsonNumber} */
  function readNumber(input) {
    const item=value(input);if(item?.kind!=='number')throw new ComponentCodecDataError('JSON 字段需要 Number。');
    return item;
  }
  /** @param {unknown} input */
  function readMap(input) {
    const item=value(input);if(item?.kind!=='object')throw new ComponentCodecDataError('JSON 字段需要映射。');
    return item.entries;
  }
  /** @param {unknown} input @param {string} name @returns {JsonValue|undefined} */
  function readField(input,name) {
    if(typeof name!=='string')throw new TypeError('JSON 字段名需要原始字符串。');
    const entries=readMap(input);
    for(const entry of entries) {
      budget.step();if(entry.key.length!==name.length)continue;
      budget.step(name.length+1);
      if(entry.key===name)return entry.value.kind==='null'?undefined:entry.value;
    }
    return undefined;
  }
  /** JsonOps.getStream/getList 将 JsonNull 元素转为 Java null。
   * @param {unknown} input @returns {readonly (JsonValue|null)[]} */
  function readList(input) {
    const item=value(input);if(item?.kind!=='array')throw new ComponentCodecDataError('JSON 字段需要列表。');
    budget.step();const cached=lists.get(item);if(cached)return cached;
    const length=item.values.length;budget.step(length+1);
    if(!item.values.some(child=>child.kind==='null')) {lists.set(item,item.values);return item.values;}
    let text=0;
    for(let index=0;index<length;index++) {budget.step();text+=String(index).length;}
    budget.reserve(length+1,text);budget.step(length+1);
    const mapped=item.values.map(child=>child.kind==='null'?null:child);
    budget.step(length+1);Object.freeze(mapped);lists.set(item,mapped);return mapped;
  }
  /** @param {unknown} input */
  function createList(input) {return createComponentJsonArray(input,budget);}
  /** @param {unknown} input */
  function numberToLong(input) {
    const token=readNumber(input).lexeme;return integerLong(token,decimalModel(token,budget),budget);
  }
  /** @param {unknown} input */
  function numberToInt(input) {budget.step(3);return Number(BigInt.asIntN(32,numberToLong(input)));}
  /** @param {unknown} input */
  function numberToByte(input) {budget.step(2);return (numberToInt(input)<<24)>>24;}
  /** @param {unknown} input */
  function numberToShort(input) {budget.step(2);return (numberToInt(input)<<16)>>16;}
  /** @param {unknown} input */
  function numberToFloat(input) {return parseComponentFloatDecimal(readNumber(input).lexeme,budget);}
  /** @param {unknown} input */
  function numberToDouble(input) {
    const token=readNumber(input).lexeme;budget.step(token.length+1);return Number(token);
  }

  /** @param {ComponentJavaValue['type']} type @param {any} payload @param {boolean} [reused] @returns {ComponentJavaValue} */
  function scalar(type,payload,reused=false) {
    budget.reserve(reused?2:3,9+type.length);budget.step(3);
    return /** @type {ComponentJavaValue} */(Object.freeze({type,value:payload}));
  }
  /** @param {JsonNumber} input @returns {ComponentJavaValue} */
  function javaNumber(input) {
    const token=input.lexeme,model=decimalModel(token,budget),integer=exactLong(token,model,budget);
    if(integer!==undefined) {
      budget.step(3);
      if(integer>=-128n&&integer<=127n)return scalar('byte',Number(integer));
      if(integer>=-32768n&&integer<=32767n)return scalar('short',Number(integer));
      if(integer>=-2147483648n&&integer<=2147483647n)return scalar('int',Number(integer));
      return scalar('long',integer);
    }
    // JsonOps 先经 BigDecimal.doubleValue，再 d2f/f2d 比较；它不同于直接十进制 Float 读取。
    budget.step(token.length+3);const double=Number(token),float=Math.fround(double);
    return double===float?scalar('float',float):scalar('double',double);
  }
  /** @param {unknown} input @returns {ComponentJavaValue} */
  function convertToJava(input) {
    const item=value(input);
    if(item===null)throw new ComponentJavaConversionError();
    if(item.kind==='number')return javaNumber(item);
    if(item.kind==='null')return scalar('null',null);
    if(item.kind==='boolean')return scalar('boolean',item.value);
    if(item.kind==='string')return scalar('string',item.value,true);
    const release=budget.enter();
    try {
      if(item.kind==='array') {
        budget.reserve(3,13);
        /** @type {ComponentJavaValue[]} */const result=[];
        for(const child of item.values) {
          const converted=convertToJava(child.kind==='null'?null:child);
          budget.step();const index=String(result.length);budget.reserve(1,index.length);result.push(converted);
        }
        budget.step(result.length+4);Object.freeze(result);
        return Object.freeze({type:'list',value:result});
      }
      budget.reserve(3,12);
      /** @type {{key:string,value:ComponentJavaValue}[]} */const result=[];
      for(const entry of item.entries) {
        // getMapValues 将 JsonNull 转为 Java null，递归转换必须先于后继条目。
        const converted=convertToJava(entry.value.kind==='null'?null:entry.value);
        budget.step();const index=String(result.length);budget.reserve(4,8+index.length);
        budget.step();result.push({key:entry.key,value:converted});
      }
      for(const entry of result) {budget.step(3);Object.freeze(entry);}
      budget.step(result.length+4);Object.freeze(result);
      return Object.freeze({type:'map',value:result});
    } finally {release();}
  }
  return Object.freeze({root,readString,readBoolean,readNumber,readMap,readField,readList,createList,
    numberToByte,numberToShort,numberToInt,numberToLong,numberToFloat,numberToDouble,convertToJava});
}
