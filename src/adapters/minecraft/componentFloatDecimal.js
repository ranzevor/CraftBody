import { requireComponentDecodeBudget } from './componentDecodeBudget.js';

/** @typedef {{value:bigint,bits:number}} BoundedInteger */
/** @typedef {(count:number)=>void} WorkStep */

const retainedDigits = 128;
/** @param {number} digits */
function decimalBitBound(digits) {
  return Math.ceil(digits * 10 / 3);
}

/** @param {number} bits */
function limbCount(bits) {
  return Math.max(1, Math.ceil(bits / 32));
}

/** @returns {never} */
function failToken() {
  throw new TypeError('输入须为已经过 SNBT Float 正则验证且已去后缀的词素');
}

/** @param {number} bits @param {WorkStep} step */
function toIeeeNumber(bits, step) {
  step(1);
  const bytes = new ArrayBuffer(4);
  const view = new DataView(bytes);
  view.setUint32(0, bits >>> 0, false);
  return view.getFloat32(0, false);
}

/** @param {BoundedInteger} a @param {BoundedInteger} b @param {WorkStep} step */
function multiply(a, b, step) {
  const bits = a.bits + b.bits;
  step(limbCount(a.bits) * limbCount(b.bits) + limbCount(bits));
  return { value: a.value * b.value, bits };
}

/** @param {BoundedInteger} a @param {BoundedInteger} b @param {WorkStep} step */
function subtract(a, b, step) {
  const bits = Math.max(a.bits, b.bits);
  step(limbCount(bits) * 2);
  return { value: a.value - b.value, bits };
}

/** @param {BoundedInteger} a @param {number} count @param {WorkStep} step */
function shiftLeft(a, count, step) {
  if (!Number.isInteger(count) || count < 0 || count > 200) {
    throw new RangeError('浮点量化的移位超出已证明范围');
  }
  const bits = a.bits + count;
  step(limbCount(a.bits) + limbCount(bits));
  return { value: a.value << BigInt(count), bits };
}

/** @param {BoundedInteger} a @param {BoundedInteger} b @param {WorkStep} step */
function compare(a, b, step) {
  step(Math.max(limbCount(a.bits), limbCount(b.bits)));
  return a.value < b.value ? -1 : a.value > b.value ? 1 : 0;
}

/** @param {BoundedInteger} a @param {WorkStep} step */
function bitLength(a, step) {
  step(a.bits);
  return a.value.toString(2).length;
}

/** @param {number} exponent @param {WorkStep} step */
function power10(exponent, step) {
  if (!Number.isInteger(exponent) || exponent < 0 || exponent > 173) {
    throw new RangeError('十进制指数超出已证明范围');
  }
  let out = { value: 1n, bits: 1 };
  for (let i = 1; i <= exponent; i++) {
    const bits = decimalBitBound(i);
    step(limbCount(out.bits) + limbCount(bits));
    out = { value: out.value * 10n, bits };
  }
  return out;
}

/**
 * 纯 JS 直接十进制到 binary32 的 round-to-nearest ties-to-even。
 * 共享预算先核验签发身份，资源错误直接向上抛出。
 * 返回 Java Float.parseFloat 的原始 IEEE 值，包含负零；Tag 工厂规则由上层应用。
 * @param {unknown} token @param {unknown} sharedBudget @returns {number}
 */
export function parseComponentFloatDecimal(token, sharedBudget) {
  const budget = requireComponentDecodeBudget(sharedBudget);
  budget.step();
  if (typeof token !== 'string' || token.length === 0) failToken();
  /** @type {WorkStep} */const step = (count = 1) => budget.step(count);
  const exponentCap = token.length + 256;
  let cursor = 0;
  let negative = false;
  let decimalPoint = false;
  let mantissaDigits = 0;
  let fractionDigits = 0;
  let significantDigits = 0;
  let significantStarted = false;
  let retained = '';
  let sticky = false;
  const consume = () => {
    step(1);
    return token.charCodeAt(cursor++);
  };
  if (token[0] === '+' || token[0] === '-') {
    negative = consume() === 45;
  }
  while (cursor < token.length && token[cursor] !== 'e' && token[cursor] !== 'E') {
    const c = consume();
    if (c === 46) {
      if (decimalPoint) failToken();
      decimalPoint = true;
      continue;
    }
    if (c < 48 || c > 57) failToken();
    mantissaDigits++;
    if (decimalPoint) fractionDigits++;
    if (!significantStarted && c === 48) continue;
    significantStarted = true;
    significantDigits++;
    if (retained.length < retainedDigits) retained += String.fromCharCode(c);
    else if (c !== 48) sticky = true;
  }
  if (mantissaDigits === 0) failToken();
  let exponent = 0;
  let exponentNegative = false;
  if (cursor < token.length) {
    consume();
    if (token[cursor] === '+' || token[cursor] === '-') exponentNegative = consume() === 45;
    const exponentStart = cursor;
    while (cursor < token.length) {
      const c = consume();
      if (c < 48 || c > 57) failToken();
      exponent = Math.min(exponentCap, exponent * 10 + c - 48);
    }
    if (cursor === exponentStart) failToken();
  }
  if (exponentNegative) exponent = -exponent;
  const sign = negative ? 0x80000000 : 0;
  if (!significantStarted) return toIeeeNumber(sign, step);
  const order = significantDigits + exponent - fractionDigits - 1;
  if (order >= 39) return toIeeeNumber(sign | 0x7f800000, step);
  if (order <= -47) return toIeeeNumber(sign, step);

  let coefficient = { value: 0n, bits: 1 };
  for (let i = 0; i < retained.length; i++) {
    const bits = decimalBitBound(i + 1);
    step(limbCount(coefficient.bits) * 2 + limbCount(bits) * 2);
    coefficient = {
      value: coefficient.value * 10n + BigInt(retained.charCodeAt(i) - 48),
      bits
    };
  }
  const decimalExponent = order - retained.length + 1;
  let numerator = coefficient;
  let denominator = { value: 1n, bits: 1 };
  if (decimalExponent >= 0) numerator = multiply(coefficient, power10(decimalExponent, step), step);
  else denominator = power10(-decimalExponent, step);

  let binaryExponent = bitLength(numerator, step) - bitLength(denominator, step);
  const exponentComparison = binaryExponent >= 0
    ? compare(numerator, shiftLeft(denominator, binaryExponent, step), step)
    : compare(shiftLeft(numerator, -binaryExponent, step), denominator, step);
  if (exponentComparison < 0) binaryExponent--;
  if (binaryExponent >= 128) return toIeeeNumber(sign | 0x7f800000, step);
  const subnormal = binaryExponent < -126;
  const scale = subnormal ? 149 : 23 - binaryExponent;
  const scaledNumerator = scale >= 0 ? shiftLeft(numerator, scale, step) : numerator;
  const scaledDenominator = scale < 0 ? shiftLeft(denominator, -scale, step) : denominator;
  step(limbCount(scaledNumerator.bits) * limbCount(scaledDenominator.bits) + 1);
  let rounded = scaledNumerator.value / scaledDenominator.value;
  const product = multiply({ value: rounded, bits: 25 }, scaledDenominator, step);
  const remainder = subtract(scaledNumerator, product, step);
  const midpoint = compare(shiftLeft(remainder, 1, step), scaledDenominator, step);
  step(1);
  if (midpoint > 0 || (midpoint === 0 && (sticky || (rounded & 1n) !== 0n))) {
    step(1);
    rounded++;
  }
  step(1);
  if (subnormal) {
    const mantissa = Number(rounded);
    return toIeeeNumber(sign | mantissa, step);
  }
  if (rounded === 0x1000000n) {
    step(1);
    rounded >>= 1n;
    binaryExponent++;
  }
  if (binaryExponent >= 128) return toIeeeNumber(sign | 0x7f800000, step);
  step(1);
  const fraction = Number(rounded - 0x800000n);
  return toIeeeNumber(sign | ((binaryExponent + 127) << 23) | fraction, step);
}
