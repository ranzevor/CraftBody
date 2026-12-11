import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseComponentFloatDecimal } from '../src/adapters/minecraft/componentFloatDecimal.js';
import { ComponentDecodeBudgetError,createComponentDecodeBudget } from '../src/adapters/minecraft/componentDecodeBudget.js';
import { createComponentCodecControl } from '../src/adapters/minecraft/componentCodecControl.js';

/** @param {number} value */
function bits(value) {
  const bytes=new ArrayBuffer(4),view=new DataView(bytes);
  view.setFloat32(0,value,false);return view.getUint32(0,false).toString(16).padStart(8,'0');
}
/** @type {{id:string,token:string,category:string}[]} */
const inputs=JSON.parse(readFileSync(new URL('../research/protocol/reference/java-float-decimal-inputs.json',import.meta.url),'utf8'));
/** @type {{id:string,bits:string,value:number|string}[]} */
const reference=readFileSync(new URL('../research/protocol/reference/java-float-decimal-results.jsonl',import.meta.url),'utf8')
  .trim().split(/\r?\n/).map(line=>JSON.parse(line));

test('直接十进制Float转换与5801项Java21官方位模式一致',()=>{
  assert.equal(inputs.length,5801);assert.equal(reference.length,inputs.length);
  for(let index=0;index<inputs.length;index++) {
    const input=inputs[index],expected=reference[index];
    assert.equal(input.id,expected.id);
    const budget=createComponentDecodeBudget();
    const actual=parseComponentFloatDecimal(input.token,budget);
    assert.equal(bits(actual),expected.bits,input.id);
    if(typeof expected.value==='number'&&expected.value!==0)assert.equal(actual,expected.value,input.id);
    assert.ok(budget.usage().steps<=input.token.length+18001,input.id);
  }
});

test('精确半值上下侧与sticky尾部直接舍入，不经double的二次舍入',()=>{
  const midpoint='1.000000059604644775390625';
  const above=midpoint+'0000000000000000000000000000000000000000000000000000001';
  for(const [token,expected]of [[midpoint,'3f800000'],[above,'3f800001'],['-'+above,'bf800001']]) {
    assert.equal(bits(parseComponentFloatDecimal(token,createComponentDecodeBudget())),expected);
  }
  assert.equal(bits(Math.fround(Number(above))),'3f800000');
  assert.equal(bits(Math.fround(Number('-'+above))),'bf800000');
  const huge=midpoint+'0'.repeat(200000)+'1';
  assert.equal(bits(parseComponentFloatDecimal(huge,createComponentDecodeBudget())),'3f800001');
});

test('返回原始IEEE负零、次正规数与溢出值，Tag零规范化由调用层执行',()=>{
  for(const [token,expected]of [
    ['-0','80000000'],['-0.0','80000000'],['-1e-999999','80000000'],
    ['1.401298464324817e-45','00000001'],['1.1754943508222875e-38','00800000'],
    ['3.4028234663852886e38','7f7fffff'],['3.4028236e38','7f800000'],['-3.4028236e38','ff800000'],
  ])assert.equal(bits(parseComponentFloatDecimal(token,createComponentDecodeBudget())),expected,token);
});

test('端口只接受签发预算和文本，代理与外来预算不读取属性',()=>{
  let reads=0;const trap=()=>{reads++;throw new Error('不得读取');};
  const foreign={step:trap};
  const proxy=new Proxy(foreign,{get:trap});
  const revoked=Proxy.revocable({},{});revoked.revoke();
  for(const budget of [foreign,proxy,revoked.proxy,{...createComponentDecodeBudget()}]) {
    assert.throws(()=>parseComponentFloatDecimal('1.0',budget),error=>error instanceof ComponentDecodeBudgetError);
  }
  const tokenProxy=new Proxy({},{get:trap});
  assert.throws(()=>parseComponentFloatDecimal(tokenProxy,createComponentDecodeBudget()),TypeError);
  assert.equal(reads,0);
  for(const token of ['',null,1,'.','+','1e','1e+','1..0','0x1','1f']) {
    assert.throws(()=>parseComponentFloatDecimal(token,createComponentDecodeBudget()),TypeError);
  }
});

test('长指数扫描、BigInt量化与重复分支沿同一预算累计，耗尽不回默认',()=>{
  const token='1.0000000596046447753906250000000000000000000000000000000000000000000000000000001';
  const single=createComponentDecodeBudget();parseComponentFloatDecimal(token,single);
  const cost=single.usage().steps;
  const shared=createComponentDecodeBudget({maxSteps:cost*2});
  parseComponentFloatDecimal(token,shared);parseComponentFloatDecimal(token,shared);
  assert.equal(shared.usage().steps,cost*2);
  const control=createComponentCodecControl(shared);
  assert.throws(()=>control.orElse(()=>parseComponentFloatDecimal(token,shared),0),
    error=>error instanceof ComponentDecodeBudgetError&&error.code==='componentStepLimit');
  assert.equal(shared.usage().steps,cost*2);
  for(const maxSteps of [0,1,10,80,128,1024,cost-1]) {
    const budget=createComponentDecodeBudget({maxSteps});
    assert.throws(()=>parseComponentFloatDecimal(token,budget),error=>error instanceof ComponentDecodeBudgetError);
    assert.ok(budget.usage().steps<=maxSteps);
  }
  const scan=createComponentDecodeBudget({maxSteps:10});
  assert.throws(()=>parseComponentFloatDecimal('1e'+'9'.repeat(100000),scan),
    error=>error instanceof ComponentDecodeBudgetError&&error.code==='componentStepLimit');
  assert.equal(scan.usage().steps,10);
});

test('两个独立上下文的累计预算隔离，失败词素已扫描工作不恢复',()=>{
  const one=createComponentDecodeBudget({maxSteps:5}),two=createComponentDecodeBudget();
  assert.throws(()=>parseComponentFloatDecimal('1e+',one),TypeError);
  assert.equal(one.usage().steps,4);
  assert.equal(parseComponentFloatDecimal('2',two),2);
  assert.throws(()=>parseComponentFloatDecimal('3',one),error=>error instanceof ComponentDecodeBudgetError);
  assert.ok(two.usage().steps>0);assert.equal(one.usage().steps,5);
});
