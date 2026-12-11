import { Buffer } from 'node:buffer';
import { createComponentExpressionCursor,ComponentExpressionSyntaxError,componentExpressionSyntaxDetails } from './componentExpressionCursor.js';
import { parseComponentFloatDecimal } from './componentFloatDecimal.js';

/** @typedef {'int'|'double'|'wrappedInt'|'wrappedFloat'} RangeKind */
/** @typedef {Readonly<{type:RangeKind,min:number|null,max:number|null,cursor:number,minSquared?:number|bigint|null,maxSquared?:number|bigint|null}>} ExpressionRange */
const kinds=Object.freeze(['int','double','wrappedInt','wrappedFloat']);
const messages=Object.freeze({
  rangeEmpty:'范围缺少端点值。',
  rangeSwapped:'范围下限不能大于上限。',
  rangeIntsOnly:'当前范围只允许整数词素。',
  rangeInvalidInt:'范围整数无效或超出 signed32。',
  rangeInvalidDouble:'范围浮点词素无效。',
});
const decimal=/^-?(?:[0-9]+(?:[.][0-9]*)?|[.][0-9]+)$/;

/** MinMaxBounds 与 WrappedMinMaxBounds 的原字符串前缀；wrappedInt 仍保存 binary32 端点。
 * @param {unknown} raw @param {unknown} sharedBudget @param {RangeKind} [kind]
 * @param {number} [start] @param {boolean} [wrapDegrees] @returns {ExpressionRange} */
export function readComponentExpressionRange(raw,sharedBudget,kind='double',start=0,wrapDegrees=false) {
  if(typeof kind!=='string'||!kinds.includes(kind)||typeof wrapDegrees!=='boolean') {
    throw new TypeError('范围种类与旋转转换参数无效。');
  }
  const wrapped=kind==='wrappedInt'||kind==='wrappedFloat',allowFloats=kind!=='wrappedInt';
  if(wrapDegrees&&!wrapped)throw new TypeError('旋转转换只适用于 WrappedMinMaxBounds。');
  const reader=createComponentExpressionCursor(raw,sharedBudget,start),budget=reader.budget;
  /** @param {keyof typeof messages} reason @param {number} [at] @returns {never} */
  function fail(reason,at=reader.position()) {
    const message=messages[reason];budget.step(3);budget.reserve(1,14+Buffer.byteLength(message,'utf8'));
    throw new ComponentExpressionSyntaxError(reason,at,message);
  }
  function separator() {
    return reader.canRead(2)&&reader.peek()==='.'&&reader.peek(1)==='.';
  }
  /** @param {number} value */
  function transform(value) {
    if(!wrapDegrees)return value;
    budget.step(4);let result=Math.fround(value%360);
    if(result>=180)result=Math.fround(result-360);
    if(result< -180)result=Math.fround(result+360);
    return result;
  }
  /** @returns {number|null} */
  function endpoint() {
    const begin=reader.position();
    while(reader.canRead()) {
      const character=reader.peek(),code=character.charCodeAt(0);
      if(code>=48&&code<=57||character==='-')reader.skip();
      else if(allowFloats&&character==='.'&&!separator())reader.skip();
      else break;
    }
    const end=reader.position();
    if(begin===end)return null;
    const text=reader.slice(begin,end);
    if(kind==='int') {
      const negative=text.charAt(0)==='-',first=negative?1:0;
      let value=0,invalid=first===text.length;
      for(let index=first;index<text.length;index++) {
        budget.step();const digit=text.charCodeAt(index)-48;
        if(digit<0||digit>9){invalid=true;continue;}
        if(invalid)continue;
        value=value*10+digit;
        if(value>(negative?2147483648:2147483647))invalid=true;
      }
      if(invalid)fail('rangeInvalidInt');
      return negative&&value!==0?-value:value;
    }
    budget.step(text.length+1);
    if(!decimal.test(text))fail(kind==='wrappedInt'?'rangeInvalidInt':'rangeInvalidDouble');
    if(wrapped)return transform(parseComponentFloatDecimal(text,budget));
    budget.step(text.length+1);return Number(text);
  }
  if(!reader.canRead())fail('rangeEmpty');
  /** @type {number|null} */let min=null,max=null;
  function parse() {
    min=endpoint();
    if(separator()) {
      reader.skip();reader.skip();max=endpoint();
    } else {
      if(wrapped&&!allowFloats&&reader.canRead()&&reader.peek()==='.') {
        reader.move(start);fail('rangeIntsOnly');
      }
      max=min;
    }
    if(min===null&&max===null) {
      if(wrapped)reader.move(start);
      fail('rangeEmpty');
    }
    if(!wrapped&&min!==null&&max!==null&&min>max)fail('rangeSwapped');
  }
  if(wrapped)parse();
  else {
    try {parse();}
    catch(error) {
      const details=componentExpressionSyntaxDetails(error);
      if(!details)throw error;
      reader.move(start);fail(/** @type {keyof typeof messages} */(details.reason),start);
    }
  }
  const cursor=reader.position();
  budget.step(8);budget.reserve(wrapped?9:13,(wrapped?16:36)+kind.length);
  if(wrapped)return Object.freeze({type:kind,min,max,cursor});
  /** @param {number|null} value @returns {number|bigint|null} */
  function square(value) {
    if(value===null)return null;
    budget.step(2);
    if(kind==='int'){const integer=BigInt(value);return integer*integer;}
    return value*value;
  }
  const minSquared=square(min),maxSquared=square(max);
  budget.step(4);return Object.freeze({type:kind,min,max,minSquared,maxSquared,cursor});
}
