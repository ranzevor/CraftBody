import { requireComponentDecodeBudget } from './componentDecodeBudget.js';
import { JavaHexIntegerError,parseJavaHexInteger } from '../../contracts/java-hex-integer.js';
import { ComponentNbtOpsError } from './componentNbtOps.js';
import { requireComponentDomainOps } from './componentDomainOps.js';
import { ComponentCodecDataError } from './componentCodecControl.js';

/** @typedef {ReturnType<typeof import('./componentNbtOps.js').createComponentNbtOps>} ComponentNbtOps */

export class ComponentUuidError extends TypeError {
  /** @param {string} message */
  constructor(message) {super(message);this.name='ComponentUuidError';this.code='invalidComponentUuid';}
}

/** @typedef {import('./componentDecodeBudget.js').ComponentDecodeBudget} DecodeBudget */

/** @param {bigint} value @param {DecodeBudget} [budget] */
function formatUuid(value,budget) {
  const unsigned=BigInt.asUintN(128,value);
  if(budget) {
    budget.step(3);let remaining=unsigned,digits=1;
    while(remaining>=16n) {budget.step(3);remaining>>=4n;digits++;}
    budget.reserve(1,digits);budget.step(digits+1);
    if(digits<32) {budget.reserve(1,32);budget.step(33);}
    budget.reserve(6,68);budget.step(74);
  }
  const hex=unsigned.toString(16).padStart(32,'0');
  return hex.slice(0,8)+'-'+hex.slice(8,12)+'-'+hex.slice(12,16)+'-'+hex.slice(16,20)+'-'+hex.slice(20);
}

/** @param {unknown} value @param {DecodeBudget} [budget] */
function parseUuid(value,budget) {
  if(typeof value!=='string'||value.length>36)throw new ComponentUuidError('UUID字符串类型或长度无效。');
  if(budget) {
    let count=1,indexText=0;budget.step(value.length+1);
    for(let index=0;index<value.length;index++)if(value.charCodeAt(index)===45)count++;
    for(let index=0;index<count;index++) {budget.step();indexText+=index<10?1:2;}
    budget.reserve(count*2+1,Buffer.byteLength(value,'utf8')-(count-1)+indexText);
  }
  const groups=value.split('-');
  if(groups.length!==5)throw new ComponentUuidError('UUID字符串需要五个十六进制分组。');
  const widths=[32,16,16,16,48];
  let bits=0n;
  try {
    for(let index=0;index<5;index++) {
      budget?.step(groups[index].length*16+8);
      const group=parseJavaHexInteger(groups[index],64);
      bits=(bits<<BigInt(widths[index]))|BigInt.asUintN(widths[index],group);
    }
  } catch(error) {
    if(error instanceof JavaHexIntegerError)throw new ComponentUuidError('UUID分组包含无效字符或超出有符号64位范围。');
    throw error;
  }
  return formatUuid(bits,budget);
}

/** Java UUID.fromString 的长度、signed64分组解析与截位；输出标准小写UUID。 @param {unknown} value */
export function parseJavaUuid(value) {return parseUuid(value);}

/** legacy UUID 字符串沿组件原预算解析并预占生成。 @param {unknown} value @param {unknown} sharedBudget */
export function parseComponentLegacyUuid(value,sharedBudget) {return parseUuid(value,requireComponentDecodeBudget(sharedBudget));}

/** 数值分支先检查全部Number，再消费至多五项intValue；长度错误保留官方首四项partial。
 * @param {unknown} domainOps @param {unknown} input @returns {string} */
export function decodeComponentDomainUuid(domainOps,input) {
  const ops=requireComponentDomainOps(domainOps),budget=ops.budget,control=ops.control;
  /** @param {string} message @returns {never} */
  function fail(message) {
    budget.step(2);budget.reserve(1,Buffer.byteLength(message,'utf8'));
    throw new ComponentCodecDataError(message);
  }
  function integers() {
    const entries=ops.readList(input);
    for(const entry of entries) {budget.step();ops.readNumber(entry);}
    const length=Math.min(entries.length,5);
    budget.step(length+1);budget.reserve(length*2+1,length);
    /** @type {number[]} */const values=[];
    for(let index=0;index<length;index++) {budget.step();values.push(ops.numberToInt(entries[index]));}
    budget.step(length+1);Object.freeze(values);
    if(length<4)fail('Input is not a list of 4 ints');
    if(length>4) {
      budget.step(5);budget.reserve(9,4);const partial=Object.freeze(values.slice(0,4));
      throw control.partialFailure('Input is not a list of 4 ints',partial);
    }
    return values;
  }
  return control.withAlternative(
    ()=>control.map(integers,values=>{
      let bits=0n;
      for(const value of values) {budget.step(4);bits=(bits<<32n)|BigInt.asUintN(32,BigInt(value));}
      return formatUuid(bits,budget);
    }),
    ()=>{
      const text=ops.readString(input);
      try {return parseUuid(text,budget);} catch(error) {
        if(error instanceof ComponentUuidError)fail('UUID字符串无效。');
        throw error;
      }
    },
  );
}

/**
 * NBT独立辅助读取；严格领域入口使用decodeComponentDomainUuid。
 * 使用同一NbtOps实例读取四项数值或字符串；预算与来源错误不转为普通类型失败。
 * @param {ComponentNbtOps} ops @param {unknown} input
 */
export function decodeComponentUuid(ops,input) {
  try {return parseJavaUuid(ops.readString(input));}
  catch(error) {
    if(!(error instanceof ComponentNbtOpsError)||error.code!=='nbtTypeMismatch')throw error;
  }
  // readString 在类型失败前已验证实例所有权；此后可读冻结树的类型与长度。
  const tag=/** @type {import('../../contracts/nbt-data.js').NbtData} */(input);
  if(!['list','byteArray','intArray','longArray'].includes(tag.type)) {
    throw new ComponentUuidError('UUID需要四项数值或合法UUID字符串。');
  }
  const length=tag.type==='list'?tag.value.value.length:tag.value.length;
  if(length!==4)throw new ComponentUuidError('UUID数值集合必须恰好包含四项。');
  const entries=ops.readList(tag);
  let bits=0n;
  try {
    for(const entry of entries)bits=(bits<<32n)|BigInt.asUintN(32,BigInt(ops.numberToInt(entry)));
  } catch(error) {
    if(error instanceof ComponentNbtOpsError&&error.code==='nbtTypeMismatch') {
      throw new ComponentUuidError('UUID数值集合只能包含数值Tag。');
    }
    throw error;
  }
  return formatUuid(bits);
}
