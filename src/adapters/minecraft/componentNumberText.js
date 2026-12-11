import { requireComponentDecodeBudget } from './componentDecodeBudget.js';

/** @typedef {ReturnType<typeof requireComponentDecodeBudget>} Budget */
/** @typedef {{value:bigint,bits:number}} Integer */
/** @typedef {{coefficient:Integer,exponent:number,digits:number,distance:Integer,denominator:Integer}} Candidate */
const integerLimit=4096,powerLimit=341,coefficientLimit=(1n<<64n)-1n;
const minLong=-(1n<<63n),maxLong=(1n<<63n)-1n;

/** @param {number} bits */
function limbs(bits) {return Math.max(1,Math.ceil(bits/32));}
/** @param {number} bits */
function checkedBits(bits) {
  if(!Number.isSafeInteger(bits)||bits<1||bits>integerLimit)throw new RangeError('数值格式化超过有界整数范围。');
  return bits;
}
/** @param {Integer} a @param {Integer} b @param {Budget} budget */
function multiply(a,b,budget) {
  const bits=checkedBits(a.bits+b.bits);
  budget.step(limbs(a.bits)*limbs(b.bits)+limbs(bits)+1);
  return {value:a.value*b.value,bits};
}
/** @param {Integer} a @param {Integer} b @param {Budget} budget */
function compare(a,b,budget) {
  budget.step(Math.max(limbs(a.bits),limbs(b.bits)));
  return a.value<b.value?-1:a.value>b.value?1:0;
}
/** @param {Integer} a @param {Integer} b @param {Budget} budget */
function difference(a,b,budget) {
  const bits=checkedBits(Math.max(a.bits,b.bits)+1),order=compare(a,b,budget);
  budget.step(limbs(bits)*2+1);
  return {value:order<0?b.value-a.value:a.value-b.value,bits};
}
/** @param {Integer} a @param {number} count @param {Budget} budget */
function shift(a,count,budget) {
  if(!Number.isInteger(count)||count<0||count>1076)throw new RangeError('数值格式化的移位超过IEEE边界。');
  const bits=checkedBits(a.bits+count);
  budget.step(limbs(a.bits)+limbs(bits)+1);
  return {value:a.value<<BigInt(count),bits};
}
/** 商与余数仅用于最多18位的十进制候选；除法前按操作数宽度计费。
 * @param {Integer} a @param {Integer} b @param {Budget} budget */
function divide(a,b,budget) {
  budget.step(limbs(a.bits)*limbs(b.bits)*2+limbs(a.bits)+limbs(b.bits)+4);
  const quotient=a.value/b.value,remainder=a.value%b.value;
  if(quotient<0n||quotient>coefficientLimit)throw new RangeError('十进制候选系数超过固定64位边界。');
  return {quotient,remainder:{value:remainder,bits:b.bits}};
}
/** @param {number|bigint} value @param {Budget} budget */
function integerText(value,budget) {
  budget.step(4);let length=1;
  if(typeof value==='bigint') {
    let magnitude=value<0n?-value:value;if(value<0n)length++;
    while(magnitude>=10n) {budget.step(12);magnitude/=10n;length++;}
  } else {
    let magnitude=Math.abs(value);if(value<0)length++;
    while(magnitude>=10) {budget.step(4);magnitude=Math.floor(magnitude/10);length++;}
  }
  budget.reserve(1,length);budget.step(length+1);return String(value);
}
/** @param {string} text @param {Budget} budget */
function literalText(text,budget) {budget.reserve(1,text.length);budget.step(text.length+1);return text;}

/** 精确IEEE中点区间选择Java21规定的规范十进制候选，不使用JS数值文本选型。
 * @param {number} input @param {boolean} single @param {Budget} budget */
function floatingText(input,single,budget) {
  budget.step(8);
  const view=new DataView(new ArrayBuffer(single?4:8));
  if(single)view.setFloat32(0,input,false);else view.setFloat64(0,input,false);
  budget.step(9);
  const bits=single?BigInt(view.getUint32(0,false)):view.getBigUint64(0,false);
  const fractionBits=single?23:52,bias=single?127:1023,allOnes=single?255:2047;
  const negative=(bits>>BigInt(single?31:63))!==0n;
  const fraction=bits&((1n<<BigInt(fractionBits))-1n),exponent=Number((bits>>BigInt(fractionBits))&BigInt(allOnes));
  if(exponent===allOnes)return literalText(fraction!==0n?'NaN':negative?'-Infinity':'Infinity',budget);
  if(exponent===0&&fraction===0n)return literalText(negative?'-0.0':'0.0',budget);
  budget.step(10);
  const mantissa=exponent===0?fraction:fraction+(1n<<BigInt(fractionBits));
  const binaryScale=(exponent===0?1:exponent)-bias-fractionBits-2;
  const lowerDelta=exponent>1&&fraction===0n?1n:2n;
  let center={value:mantissa*4n,bits:64},lower={value:mantissa*4n-lowerDelta,bits:64},upper={value:mantissa*4n+2n,bits:64};
  let denominator={value:1n,bits:1};
  if(binaryScale>=0) {center=shift(center,binaryScale,budget);lower=shift(lower,binaryScale,budget);upper=shift(upper,binaryScale,budget);}
  else denominator=shift(denominator,-binaryScale,budget);
  const inclusive=(mantissa&1n)===0n;
  /** @type {Integer[]} */const powers=[{value:1n,bits:1}];
  /** @param {number} power @returns {Integer} */
  function power10(power) {
    if(!Number.isInteger(power)||power<0||power>powerLimit)throw new RangeError('数值格式化的十进制幂超过固定边界。');
    budget.step();
    while(powers.length<=power) {
      const previous=powers[powers.length-1],bits=checkedBits(Math.ceil(powers.length*10/3)+1);
      budget.step(limbs(previous.bits)+limbs(bits)+3);
      powers.push({value:previous.value*10n,bits});
    }
    return powers[power];
  }
  /** @param {number} power */
  function comparePower(power) {
    return power>=0?compare(center,multiply(denominator,power10(power),budget),budget)
      :compare(multiply(center,power10(-power),budget),denominator,budget);
  }
  budget.step(4);
  const actual=single?view.getFloat32(0,false):input;
  let order=Math.floor(Math.log10(Math.abs(actual))),corrected=false;
  if(order< -325||order>309)throw new RangeError('IEEE十进制数量级超出固定边界。');
  for(let attempt=0;attempt<4;attempt++) {
    budget.step();
    if(comparePower(order)<0)order--;
    else if(comparePower(order+1)>=0)order++;
    else {corrected=true;break;}
  }
  if(!corrected||order< -324||order>308)throw new RangeError('数值格式化未取得精确十进制数量级。');
  /** @param {Candidate|null} first @param {Candidate|null} second @returns {Candidate|null} */
  function closest(first,second) {
    if(!first)return second;if(!second)return first;
    const relation=compare(multiply(first.distance,second.denominator,budget),multiply(second.distance,first.denominator,budget),budget);
    budget.step(3);
    return relation<0?first:relation>0?second:(first.coefficient.value&1n)===0n?first:second;
  }
  /** @param {bigint} coefficient @param {number} decimalExponent @param {number} digits @returns {Candidate} */
  function candidate(coefficient,decimalExponent,digits) {
    const c={value:coefficient,bits:64},decimalDenominator=decimalExponent<0?power10(-decimalExponent):{value:1n,bits:1};
    const decimalNumerator=decimalExponent>=0?multiply(c,power10(decimalExponent),budget):c;
    const distance=difference(multiply(center,decimalDenominator,budget),multiply(decimalNumerator,denominator,budget),budget);
    budget.step(6);return {coefficient:c,exponent:decimalExponent,digits,distance,denominator:decimalDenominator};
  }
  /** @param {number} digits @param {number} decimalExponent @returns {Candidate|null} */
  function select(digits,decimalExponent) {
    const factor=power10(Math.abs(decimalExponent));
    const scaledDenominator=decimalExponent>=0?multiply(denominator,factor,budget):denominator;
    const scaledLower=decimalExponent<0?multiply(lower,factor,budget):lower;
    const scaledUpper=decimalExponent<0?multiply(upper,factor,budget):upper;
    const lowerParts=divide(scaledLower,scaledDenominator,budget),upperParts=divide(scaledUpper,scaledDenominator,budget);
    budget.step(8);
    let minimum=lowerParts.quotient+(inclusive&&lowerParts.remainder.value===0n?0n:1n);
    let maximum=upperParts.quotient-(!inclusive&&upperParts.remainder.value===0n?1n:0n);
    const digitMinimum=power10(digits-1).value,digitMaximum=power10(digits).value-1n;
    budget.step(6);if(minimum<digitMinimum)minimum=digitMinimum;if(maximum>digitMaximum)maximum=digitMaximum;
    if(minimum>maximum)return null;
    const scaledCenter=decimalExponent<0?multiply(center,factor,budget):center;
    const middle=divide(scaledCenter,scaledDenominator,budget);
    const half=compare(multiply(middle.remainder,{value:2n,bits:2},budget),scaledDenominator,budget);
    budget.step(8);
    let nearest=middle.quotient;
    if(half>0||half===0&&(nearest&1n)!==0n)nearest++;
    if(nearest<minimum)nearest=minimum;if(nearest>maximum)nearest=maximum;
    if(nearest%10n!==0n)return candidate(nearest,decimalExponent,digits);
    // 规范十进制significand不得含尾零；被排除的最近整数只需检查相邻两项。
    budget.step(8);
    const before=nearest-1n,after=nearest+1n;
    return closest(before>=minimum?candidate(before,decimalExponent,digits):null,
      after<=maximum?candidate(after,decimalExponent,digits):null);
  }
  /** @type {Candidate|null} */let chosen=null;
  const maxDigits=single?9:17;
  for(let digits=1;digits<=maxDigits;digits++) {
    /** @type {Candidate|null} */let best=null;
    // 所有IEEE舍入区间落在(0.5m,1.5m)内，最多跨一个相邻十进制数量级。
    for(let offset=-1;offset<=1;offset++) {
      budget.step();best=closest(best,select(digits,order+offset-digits+1));
    }
    if(chosen) {chosen=closest(chosen,best);break;}
    if(best) {chosen=best;if(digits>1)break;}
  }
  if(!chosen)throw new RangeError('IEEE值未找到Java21十进制候选。');
  return render(chosen,negative,budget);
}

/** 最终文本至多24个ASCII单元；系数文本和最终结果分别预占。
 * @param {Candidate} selected @param {boolean} negative @param {Budget} budget */
function render(selected,negative,budget) {
  budget.reserve(1,selected.digits);budget.step(selected.digits+1);
  const digits=selected.coefficient.value.toString();
  budget.step(8);
  const order=selected.digits+selected.exponent-1,scientific=order< -3||order>=7,sign=negative?1:0;
  const exponentDigits=Math.abs(order)>=100?3:Math.abs(order)>=10?2:1;
  let length;
  if(scientific)length=sign+Math.max(2,digits.length)+2+exponentDigits+(order<0?1:0);
  else if(order<0)length=sign+2+(-order-1)+digits.length;
  else length=sign+(digits.length<=order+1?order+3:digits.length+1);
  if(digits.length!==selected.digits||length>24)throw new RangeError('数值文本超过固定输出边界。');
  budget.reserve(1,length);budget.step(length+1);
  /** @type {number[]} */const output=[];
  /** @param {number} code */
  const emit=code=>{budget.step(2);output.push(code);};
  /** @param {number} index */
  const digit=index=>{budget.step();emit(digits.charCodeAt(index));};
  if(negative)emit(45);
  if(scientific) {
    digit(0);emit(46);
    if(digits.length===1)emit(48);else for(let index=1;index<digits.length;index++)digit(index);
    emit(69);if(order<0)emit(45);
    budget.step(4);let remaining=Math.abs(order),divisor=10**(exponentDigits-1);
    while(divisor>=1) {budget.step(4);const value=Math.floor(remaining/divisor);emit(48+value);remaining-=value*divisor;divisor/=10;}
  } else if(order<0) {
    emit(48);emit(46);for(let index=0;index< -order-1;index++)emit(48);
    for(let index=0;index<digits.length;index++)digit(index);
  } else {
    const point=order+1;
    for(let index=0;index<Math.max(point,digits.length);index++) {
      if(index===point)emit(46);
      if(index<digits.length)digit(index);else emit(48);
    }
    if(digits.length<=point) {emit(46);emit(48);}
  }
  budget.step(length+1);
  if(output.length!==length)throw new RangeError('数值格式化输出长度不一致。');
  return String.fromCharCode(...output);
}

/** Java21 boxed Number文本；Float按binary32量化，整数不接受越界或其他类型。
 * @param {unknown} type @param {unknown} value @param {unknown} sharedBudget @returns {string} */
export function formatComponentNumber(type,value,sharedBudget) {
  const budget=requireComponentDecodeBudget(sharedBudget);budget.step(6);
  if(typeof type!=='string'||type.length>6)throw new TypeError('数值文本需要明确的Java数值类型。');
  if(type==='long') {
    if(typeof value!=='bigint'||value<minLong||value>maxLong)throw new TypeError('Long文本需要signed64 BigInt。');
    return integerText(value,budget);
  }
  if(type==='float'||type==='double') {
    if(typeof value!=='number')throw new TypeError('浮点文本需要原始number。');
    return floatingText(value,type==='float',budget);
  }
  const minimum=type==='byte'?-128:type==='short'?-32768:type==='int'?-2147483648:undefined;
  const maximum=type==='byte'?127:type==='short'?32767:2147483647;
  if(minimum===undefined||typeof value!=='number'||!Number.isInteger(value)||value<minimum||value>maximum) {
    throw new TypeError('整数文本需要对应Java类型范围内的原始number。');
  }
  return integerText(value,budget);
}
