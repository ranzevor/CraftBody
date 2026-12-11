import test from 'node:test';
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { readFileSync } from 'node:fs';
import { readComponentExpressionRange } from '../src/adapters/minecraft/componentExpressionRanges.js';
import { createComponentDecodeBudget,ComponentDecodeBudgetError } from '../src/adapters/minecraft/componentDecodeBudget.js';
import { ComponentExpressionSyntaxError,componentExpressionSyntaxDetails } from '../src/adapters/minecraft/componentExpressionCursor.js';
import { createComponentCodecControl } from '../src/adapters/minecraft/componentCodecControl.js';

/** @typedef {{name:string,mode:import('../src/adapters/minecraft/componentExpressionRanges.js').RangeKind,raw:string,start:number,wrap:boolean}} Input */
/** @typedef {{type:'int'|'long'|'float'|'double',text:string,bits?:string}|null} Numeric */
/** @typedef {{name:string,status:string,cursor:number,remaining:string,reason?:string,exceptionCursor?:number,value?:{min:Numeric,max:Numeric,minSquared?:Numeric,maxSquared?:Numeric}}} Result */
/** @param {string} name */
function fixed(name) {
  const bytes=readFileSync(new URL('../research/protocol/reference/'+name,import.meta.url));
  return bytes.toString('utf8');
}
/** @param {number|bigint|null|undefined} actual @param {Numeric|undefined} expected */
function numeric(actual,expected) {
  if(expected===null){assert.equal(actual,null);return;}
  assert.ok(expected);
  if(expected.type==='long'){assert.equal(typeof actual,'bigint');assert.equal(String(actual),expected.text);return;}
  assert.equal(typeof actual,'number');
  if(expected.type==='int'){assert.equal(String(actual),expected.text);assert.equal(Object.is(actual,-0),false);return;}
  const value=/** @type {number} */(actual),buffer=Buffer.alloc(expected.type==='float'?4:8);
  if(expected.type==='float')buffer.writeFloatBE(value);else buffer.writeDoubleBE(value);
  assert.equal(buffer.toString('hex'),expected.bits);
}

test('420项官方范围向量逐项核对端点、平方、直接Float、旋转和绝对游标',()=>{
  const inputs=/** @type {Input[]} */(JSON.parse(fixed('expression-ranges-java-1.21.1-inputs.json')));
  const expected=/** @type {Result[]} */(fixed('expression-ranges-java-1.21.1-results.jsonl')
    .trimEnd().split('\n').map(line=>JSON.parse(line)));
  assert.equal(inputs.length,420);assert.equal(expected.length,420);
  for(let index=0;index<inputs.length;index++) {
    const input=inputs[index],reference=expected[index],budget=createComponentDecodeBudget({maxDepth:0});
    assert.equal(reference.name,input.name);
    if(reference.status==='success') {
      const actual=readComponentExpressionRange(input.raw,budget,input.mode,input.start,input.wrap);
      assert.ok(Object.isFrozen(actual));assert.equal(actual.type,input.mode);
      assert.equal(actual.cursor,reference.cursor,input.name);
      assert.equal(input.raw.slice(actual.cursor),reference.remaining,input.name);
      assert.ok(reference.value);
      for(const field of /** @type {const} */(['min','max','minSquared','maxSquared'])) {
        assert.equal(Object.hasOwn(actual,field),Object.hasOwn(reference.value,field),input.name);
        if(Object.hasOwn(reference.value,field))numeric(actual[field],reference.value[field]);
      }
    } else {
      assert.equal(reference.status,'syntaxError');
      assert.throws(()=>readComponentExpressionRange(input.raw,budget,input.mode,input.start,input.wrap),error=>{
        assert.ok(error instanceof ComponentExpressionSyntaxError,input.name);
        const details=componentExpressionSyntaxDetails(error);assert.ok(details,input.name);
        assert.equal(details.reason,reference.reason,input.name);
        assert.equal(details.cursor,reference.exceptionCursor,input.name);
        assert.equal(error.cursor,reference.cursor,input.name);return true;
      });
    }
    assert.equal(budget.usage().depth,0);assert.equal(budget.usage().peakDepth,0);
  }
});

test('普通范围回退整个起点，Wrapped无效数字保留消费游标而整数小数错误回退',()=>{
  for(const kind of /** @type {const} */(['int','double']))assert.throws(
    ()=>readComponentExpressionRange('prefix/1..--2',createComponentDecodeBudget(),kind,7),
    error=>error instanceof ComponentExpressionSyntaxError&&error.cursor===7);
  assert.throws(()=>readComponentExpressionRange('prefix/1..--2',createComponentDecodeBudget(),'wrappedFloat',7),
    error=>error instanceof ComponentExpressionSyntaxError&&error.cursor===13);
  assert.throws(()=>readComponentExpressionRange('prefix/1.5',createComponentDecodeBudget(),'wrappedInt',7),
    error=>error instanceof ComponentExpressionSyntaxError&&error.cursor===7&&error.reason==='rangeIntsOnly');
});

test('Wrapped整数词素仍直接读取Float，逆序端点保留且旋转可跨越正负180',()=>{
  const value=readComponentExpressionRange('2147483648',createComponentDecodeBudget(),'wrappedInt');
  assert.equal(value.min,2147483648);assert.equal(value.max,2147483648);
  assert.equal(Object.hasOwn(value,'minSquared'),false);
  const reversed=readComponentExpressionRange('170..-170',createComponentDecodeBudget(),'wrappedFloat',0,true);
  assert.equal(reversed.min,170);assert.equal(reversed.max,-170);
  const normalized=readComponentExpressionRange('350..370',createComponentDecodeBudget(),'wrappedFloat',0,true);
  assert.equal(normalized.min,-10);assert.equal(normalized.max,10);
});

test('完整结果临界数据与工作额度先预占，失败和重复尝试沿用累计预算',()=>{
  for(const kind of /** @type {const} */(['int','double','wrappedInt','wrappedFloat'])) {
    const raw='prefix/-180..180]tail',baseline=createComponentDecodeBudget();
    readComponentExpressionRange(raw,baseline,kind,7,kind.startsWith('wrapped'));
    const usage=baseline.usage();
    for(const [field,value] of /** @type {['maxNodes'|'maxTextBytes'|'maxSteps',number][]} */([
      ['maxNodes',usage.nodes],['maxTextBytes',usage.textBytes],['maxSteps',usage.steps],
    ])) {
      assert.ok(Object.isFrozen(readComponentExpressionRange(raw,createComponentDecodeBudget({[field]:value}),kind,7,kind.startsWith('wrapped'))));
      assert.throws(()=>readComponentExpressionRange(raw,createComponentDecodeBudget({[field]:value-1}),kind,7,kind.startsWith('wrapped')),ComponentDecodeBudgetError);
    }
  }
  const repeated=createComponentDecodeBudget();
  for(let index=0;index<2;index++) {
    assert.throws(()=>readComponentExpressionRange('1..--2',repeated,'double'),ComponentExpressionSyntaxError);
  }
  const one=createComponentDecodeBudget();assert.throws(()=>readComponentExpressionRange('1..--2',one,'double'),ComponentExpressionSyntaxError);
  assert.equal(repeated.usage().nodes,one.usage().nodes*2);
  assert.equal(repeated.usage().textBytes,one.usage().textBytes*2);
  assert.equal(repeated.usage().steps,one.usage().steps*2);
});

test('范围不占父递归层级，预算错误和签发语法都不能被CODEC默认吞掉',()=>{
  const budget=createComponentDecodeBudget({maxDepth:1}),release=budget.enter();
  try {
    assert.equal(readComponentExpressionRange('1..2',budget,'double').max,2);
    assert.equal(budget.usage().depth,1);assert.equal(budget.usage().peakDepth,1);
  } finally {release();}
  const control=createComponentCodecControl(budget);
  assert.throws(()=>control.orElse(()=>readComponentExpressionRange('2..1',budget,'int'),null),ComponentExpressionSyntaxError);
  const limited=createComponentDecodeBudget({maxSteps:0}),restricted=createComponentCodecControl(limited);
  assert.throws(()=>restricted.orElse(()=>readComponentExpressionRange('1',limited,'double'),null),ComponentDecodeBudgetError);
});

test('输入及参数严格准入，不读取外来预算、Proxy、访问器或对象转换',()=>{
  let accesses=0;
  const fakeBudget=Object.defineProperty({},'step',{get(){accesses++;throw new Error('getter');}});
  const revoked=Proxy.revocable(createComponentDecodeBudget(),{});revoked.revoke();
  for(const budget of [fakeBudget,revoked.proxy])assert.throws(
    ()=>readComponentExpressionRange('1',budget),ComponentDecodeBudgetError);
  const fakeSource={toString(){accesses++;return '1';}};
  assert.throws(()=>readComponentExpressionRange(fakeSource,createComponentDecodeBudget()),TypeError);
  for(const kind of [{},null,'unknown','x'.repeat(1000000)])assert.throws(
    ()=>readComponentExpressionRange('1',createComponentDecodeBudget(),/** @type {any} */(kind)),TypeError);
  assert.throws(()=>readComponentExpressionRange('1',createComponentDecodeBudget(),'double',0,true),TypeError);
  assert.throws(()=>readComponentExpressionRange('1',createComponentDecodeBudget(),'wrappedFloat',0,/** @type {any} */(1)),TypeError);
  for(const start of [-1,2,0.5,NaN,Infinity])assert.throws(
    ()=>readComponentExpressionRange('1',createComponentDecodeBudget(),'int',start),TypeError);
  assert.equal(accesses,0);
});
