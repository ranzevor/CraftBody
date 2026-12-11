/** Character.digit(char,16) 的 Java 21 BMP 定义；补充字符的两个代理单元均无数字值。 */
const digitRanges=Object.freeze([[48,57,0],[65,70,10],[97,102,10],[1632,1641,0],[1776,1785,0],[1984,1993,0],[2406,2415,0],[2534,2543,0],[2662,2671,0],[2790,2799,0],[2918,2927,0],[3046,3055,0],[3174,3183,0],[3302,3311,0],[3430,3439,0],[3558,3567,0],[3664,3673,0],[3792,3801,0],[3872,3881,0],[4160,4169,0],[4240,4249,0],[6112,6121,0],[6160,6169,0],[6470,6479,0],[6608,6617,0],[6784,6793,0],[6800,6809,0],[6992,7001,0],[7088,7097,0],[7232,7241,0],[7248,7257,0],[42528,42537,0],[43216,43225,0],[43264,43273,0],[43472,43481,0],[43504,43513,0],[43600,43609,0],[44016,44025,0],[65296,65305,0],[65313,65318,10],[65345,65350,10]].map(range=>Object.freeze(range)));

export class JavaHexIntegerError extends TypeError {
  /** @param {string} message */
  constructor(message) {super(message);this.name='JavaHexIntegerError';}
}

/** @param {number} unit */
function hexDigit(unit) {
  let low=0,high=digitRanges.length-1;
  while(low<=high) {
    const middle=(low+high)>>1,range=digitRanges[middle];
    if(unit<range[0])high=middle-1;
    else if(unit>range[1])low=middle+1;
    else return range[2]+unit-range[0];
  }
  return -1;
}

/**
 * 按 Java Integer/Long.parseInt/parseLong 的 radix16 规则读取 signed32/64，不裁剪前导零。
 * 输入长度和计算预算由字段所在领域持有；只接受原始字符串，不执行对象转换。
 * @param {unknown} value @param {32|64} width @returns {bigint}
 */
export function parseJavaHexInteger(value,width) {
  if(typeof value!=='string'||value.length===0||width!==32&&width!==64) {
    throw new JavaHexIntegerError('十六进制整数需要字符串与32或64位宽度。');
  }
  let index=0,negative=false;
  if(value[0]==='-'||value[0]==='+') {negative=value[0]==='-';index++;}
  if(index===value.length)throw new JavaHexIntegerError('十六进制整数缺少数字。');
  const boundary=1n<<BigInt(width-1),limit=negative?boundary:boundary-1n;
  let result=0n;
  for(;index<value.length;index++) {
    const digit=hexDigit(value.charCodeAt(index));
    if(digit<0)throw new JavaHexIntegerError('十六进制整数包含无效字符。');
    const next=result*16n+BigInt(digit);
    if(next>limit)throw new JavaHexIntegerError('十六进制整数超出有符号范围。');
    result=next;
  }
  return negative?-result:result;
}
