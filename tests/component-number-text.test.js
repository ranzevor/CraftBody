import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { formatComponentNumber } from '../src/adapters/minecraft/componentNumberText.js';
import { createComponentDecodeBudget,ComponentDecodeBudgetError } from '../src/adapters/minecraft/componentDecodeBudget.js';
import { createComponentCodecControl,isComponentCodecDataError } from '../src/adapters/minecraft/componentCodecControl.js';
import { parseComponentFloatDecimal } from '../src/adapters/minecraft/componentFloatDecimal.js';
import { parseComponentJson } from '../src/adapters/minecraft/componentJson.js';
import { createComponentJsonOps } from '../src/adapters/minecraft/componentJsonOps.js';

/** @param {string} type @param {string} input @returns {number|bigint} */
function primitive(type,input) {
  if(type==='long')return BigInt(input);
  if(type==='float')return Buffer.from(input,'hex').readFloatBE();
  if(type==='double')return Buffer.from(input,'hex').readDoubleBE();
  return Number(input);
}
/** @param {number} value @param {boolean} single */
function rawBits(value,single) {
  const bytes=Buffer.alloc(single?4:8);
  if(single)bytes.writeFloatBE(value);else bytes.writeDoubleBE(value);
  return bytes.toString('hex');
}
/** @param {string} text */
function units(text) {return Array.from({length:text.length},(_,index)=>text.charCodeAt(index));}
/** @param {string} type @param {number|bigint} value */
function formatted(type,value) {return formatComponentNumber(type,value,createComponentDecodeBudget());}

test('Java21 Number.toString 固定参考、全部指数阶与Float提升Double结果',()=>{
  const base='../research/protocol/reference/java-number-text-java-1.21.1-';
  /** @type {{name:string,type:string,value:string}[]} */
  const inputs=JSON.parse(readFileSync(new URL(base+'inputs.json',import.meta.url),'utf8'));
  const results=readFileSync(new URL(base+'results.jsonl',import.meta.url),'utf8').trim().split('\n').map(line=>JSON.parse(line));
  const sources=JSON.parse(readFileSync(new URL(base+'sources.json',import.meta.url),'utf8'));
  assert.equal(inputs.length,sources.scope.caseCount);assert.equal(results.length,inputs.length);
  assert.equal(new Set(inputs.map(row=>row.name)).size,inputs.length);
  const present=new Set(inputs.map(row=>row.type+'/'+row.value));
  for(const [type,fractionBits,exponents,sign]of /** @type {[string,number,number,bigint][]} */([
    ['float',23,255,1n<<31n],['double',52,2047,1n<<63n],
  ])) {
    const width=type==='float'?8:16;
    for(let exponent=0;exponent<exponents;exponent++) {
      for(const fraction of [0n,1n,(1n<<BigInt(fractionBits))-1n]) {
        for(const mask of [0n,sign]) {
          const bits=(mask|(BigInt(exponent)<<BigInt(fractionBits))|fraction).toString(16).padStart(width,'0');
          assert.ok(present.has(type+'/'+bits),'缺少指数阶/尾数/符号参考：'+type+'/'+bits);
        }
      }
    }
  }
  for(let index=0;index<inputs.length;index++) {
    const input=inputs[index],expected=results[index],value=primitive(input.type,input.value),budget=createComponentDecodeBudget();
    assert.equal(expected.name,input.name);assert.equal(expected.type,input.type);assert.equal(expected.input,input.value);
    const text=formatComponentNumber(input.type,value,budget);
    assert.equal(text,expected.text,input.name);assert.deepEqual(units(text),expected.units,input.name);
    if(input.type==='float'||input.type==='double') {
      const single=input.type==='float',numeric=/** @type {number} */(value);
      assert.equal(expected.bits,input.value,input.name);
      if(expected.text!=='NaN')assert.equal(rawBits(numeric,single),expected.bits,input.name);
      const parsed=single&&Number.isFinite(numeric)?parseComponentFloatDecimal(text,budget):single?Math.fround(Number(text)):Number(text);
      assert.equal(rawBits(parsed,single),expected.parsedBits,input.name+' parsed');
      assert.equal(expected.roundTripBitsEqual,expected.bits===expected.parsedBits,input.name);
      if(input.type==='float')assert.equal(formatComponentNumber('double',value,budget),expected.promotedDoubleText,input.name+' promoted');
    } else {
      assert.equal(expected.roundTripValueEqual,true,input.name);
      assert.equal(String(input.type==='long'?BigInt(text):Number(text)),String(value),input.name);
    }
    assert.equal(budget.usage().depth,0,input.name);
  }
});

test('Java浮点文本使用类型宽度与一位二位候选规则',()=>{
  for(const [type,value,text]of /** @type {[string,number,string][]} */([
    ['float',2**-149,'1.4E-45'],['float',2**-148,'2.8E-45'],
    ['double',Number.MIN_VALUE,'4.9E-324'],['double',Number.MIN_VALUE*2,'9.9E-324'],
    ['double',1e23,'1.0E23'],['float',0.1,'0.1'],['double',Math.fround(0.1),'0.10000000149011612'],
    ['float',3.4028234663852886e38,'3.4028235E38'],
    ['double',Number.MAX_VALUE,'1.7976931348623157E308'],
  ]))assert.equal(formatted(type,value),text);
});

test('Java浮点科学与固定格式由选中的十进制数量级决定',()=>{
  for(const [value,text]of /** @type {[number,string][]} */([
    [0.001,'0.001'],[0.0001,'1.0E-4'],[10000000,'1.0E7'],[1000000,'1000000.0'],
    [1,'1.0'],[12,'12.0'],[1.25,'1.25'],[-0.001,'-0.001'],[-1e7,'-1.0E7'],
    [0.0009999999999999998,'9.999999999999998E-4'],
    [9999999.999999998,'9999999.999999998'],
  ]))assert.equal(formatted('double',value),text);
});

test('Java浮点负零、NaN与Infinity独立格式化',()=>{
  for(const type of ['float','double']) {
    assert.equal(formatted(type,0),'0.0');assert.equal(formatted(type,-0),'-0.0');
    assert.equal(formatted(type,NaN),'NaN');assert.equal(formatted(type,-NaN),'NaN');
    assert.equal(formatted(type,Infinity),'Infinity');assert.equal(formatted(type,-Infinity),'-Infinity');
  }
  assert.equal(formatted('float',-1e-99),'-0.0');assert.equal(formatted('float',1e99),'Infinity');
});

test('Java整数文本保留signed64精度且不生成浮点后缀',()=>{
  for(const [type,value,text]of /** @type {[string,number|bigint,string][]} */([
    ['byte',-128,'-128'],['byte',127,'127'],['short',-32768,'-32768'],['short',32767,'32767'],
    ['int',-2147483648,'-2147483648'],['int',2147483647,'2147483647'],['int',-0,'0'],
    ['long',-9223372036854775808n,'-9223372036854775808'],
    ['long',9223372036854775807n,'9223372036854775807'],['long',9007199254740993n,'9007199254740993'],
  ]))assert.equal(formatted(type,value),text);
});

test('Java数值文本只接受明确类型和原始合法载荷，不触发外来对象',()=>{
  let touched=0;
  const proxy=new Proxy({valueOf(){touched++;return 1;}},{get(){touched++;throw Error();}});
  const budget=createComponentDecodeBudget();
  for(const [type,value]of [
    ['byte',128],['short',32768],['int',2147483648],['int',1.5],['int',NaN],['long',1],
    ['long',1n<<63n],['long',-(1n<<63n)-1n],['float',1n],['double','1'],
    ['boolean',true],['number',1],['Float',1],['double',proxy],[Object('double'),1],[proxy,1],
  ])assert.throws(()=>formatComponentNumber(type,value,budget),TypeError);
  assert.equal(touched,0);
  assert.throws(()=>formatComponentNumber('double',1,new Proxy(budget,{get(){touched++;throw Error();}})),
    error=>error instanceof ComponentDecodeBudgetError&&error.code==='invalidComponentBudget');
  assert.equal(touched,0);
});

test('Java数值文本同一预算累计中间系数与最终字符串',()=>{
  const budget=createComponentDecodeBudget(),before=budget.usage();
  assert.equal(formatComponentNumber('float',0.1,budget),'0.1');
  const first=budget.usage();assert.equal(first.nodes-before.nodes,2);assert.equal(first.textBytes-before.textBytes,4);
  assert.equal(formatComponentNumber('float',0.1,budget),'0.1');
  assert.equal(budget.usage().nodes-first.nodes,2);assert.equal(budget.usage().textBytes-first.textBytes,4);
  assert.ok(budget.usage().steps>first.steps);
  const literal=createComponentDecodeBudget();assert.equal(formatComponentNumber('double',-0,literal),'-0.0');
  assert.equal(literal.usage().nodes,1);assert.equal(literal.usage().textBytes,4);
});

test('Java整数字符串生成前原子预占，预算异常不参与CODEC回退',()=>{
  const budget=createComponentDecodeBudget({maxTextBytes:18}),control=createComponentCodecControl(budget);
  const nativeString=String;let converted=0,fallback=false;
  try {
    globalThis.String=new Proxy(nativeString,{apply(target,thisArg,args){converted++;return Reflect.apply(target,thisArg,args);}});
    assert.throws(()=>control.alternative(()=>formatComponentNumber('long',9223372036854775807n,budget),
      ()=>{fallback=true;return 'fallback';}),error=>error instanceof ComponentDecodeBudgetError&&error.code==='componentTextLimit');
  } finally {globalThis.String=nativeString;}
  assert.equal(converted,0);assert.equal(fallback,false);assert.equal(budget.usage().nodes,0);assert.equal(budget.usage().textBytes,0);
  const empty=createComponentDecodeBudget({maxSteps:0});
  assert.throws(()=>formatComponentNumber('double',Number.MAX_VALUE,empty),error=>error instanceof ComponentDecodeBudgetError&&error.code==='componentStepLimit');
  assert.equal(empty.usage().nodes,0);assert.equal(empty.usage().textBytes,0);
});

test('Java浮点结果预占失败保留已生成系数，重复失败累计工作',()=>{
  const budget=createComponentDecodeBudget({maxTextBytes:1}),before=budget.usage();
  assert.throws(()=>formatComponentNumber('float',0.1,budget),error=>error instanceof ComponentDecodeBudgetError&&error.code==='componentTextLimit');
  const first=budget.usage();assert.equal(first.nodes-before.nodes,1);assert.equal(first.textBytes-before.textBytes,1);
  assert.throws(()=>formatComponentNumber('float',0.1,budget),ComponentDecodeBudgetError);
  assert.ok(budget.usage().steps>first.steps);assert.equal(budget.usage().nodes,first.nodes);assert.equal(budget.usage().depth,0);
});

test('Java浮点节点和文本预占在原生转换前完成',()=>{
  for(const row of /** @type {{options:Parameters<typeof createComponentDecodeBudget>[0],coefficient:number,code:string}[]} */([
    {options:{maxNodes:0},coefficient:0,code:'componentNodeLimit'},
    {options:{maxNodes:1},coefficient:1,code:'componentNodeLimit'},
    {options:{maxTextBytes:1},coefficient:1,code:'componentTextLimit'},
  ])) {
    const budget=createComponentDecodeBudget(row.options),nativeIntegerText=BigInt.prototype.toString,nativeText=String.fromCharCode;
    let coefficient=0,assembled=0;
    /** @this {bigint} @param {number} [radix] */
    function integerHook(radix) {coefficient++;return Reflect.apply(nativeIntegerText,this,[radix]);}
    try {
      BigInt.prototype.toString=integerHook;
      String.fromCharCode=(...codes)=>{assembled++;return nativeText(...codes);};
      assert.throws(()=>formatComponentNumber('float',0.1,budget),error=>error instanceof ComponentDecodeBudgetError&&error.code===row.code);
    } finally {BigInt.prototype.toString=nativeIntegerText;String.fromCharCode=nativeText;}
    assert.equal(coefficient,row.coefficient);assert.equal(assembled,0);
    assert.equal(budget.usage().nodes,row.coefficient);assert.equal(budget.usage().textBytes,row.coefficient);assert.equal(budget.usage().depth,0);
  }
});

test('JsonOps盒装数值展开采用Java类型格式，原词素与直接Float路径分开',()=>{
  for(const [source,text]of [
    ['1e+2','100'],['-0.0','0'],['0.5','0.5'],['0.1','0.1'],['9007199254740993','9007199254740993'],
    ['1e400','Infinity'],['1e-400','0.0'],['-1e-400','-0.0'],
  ]) {
    const budget=createComponentDecodeBudget(),root=parseComponentJson(source,budget),ops=createComponentJsonOps(root,budget);
    const value=ops.convertToJava(root);
    assert.equal(formatComponentNumber(value.type,value.value,budget),text,source);
  }
  const budget=createComponentDecodeBudget(),control=createComponentCodecControl(budget);let fallback=false;
  assert.throws(()=>control.alternative(()=>formatComponentNumber('int',2147483648,budget),()=>{fallback=true;return 'x';}),TypeError);
  assert.equal(fallback,false);assert.equal(isComponentCodecDataError(new TypeError()),false);
});
