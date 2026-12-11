import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { readComponentBlockCoordinates,compileComponentBlockCoordinates } from '../src/adapters/minecraft/componentBlockCoordinates.js';
import { createComponentCodecControl } from '../src/adapters/minecraft/componentCodecControl.js';
import { createComponentDecodeBudget,ComponentDecodeBudgetError } from '../src/adapters/minecraft/componentDecodeBudget.js';
import { createComponentExpressionCursor,ComponentExpressionSyntaxError,ComponentExpressionBoundsError,componentExpressionSyntaxDetails } from '../src/adapters/minecraft/componentExpressionCursor.js';

/** @typedef {{name:string,raw:string,cursor:number}} Input */
/** @typedef {{relative:boolean,value:string,bits:string}} OfficialAxis */
/** @typedef {{class:string,kind:'world'|'local',x?:OfficialAxis,y?:OfficialAxis,z?:OfficialAxis,left?:OfficialAxis,up?:OfficialAxis,forwards?:OfficialAxis}} OfficialCoordinates */
/** @typedef {{name:string,raw:string,initialCursor:number,status:string,cursor:number,remaining:string,compiled?:OfficialCoordinates,exception?:string,exceptionCursor?:number,rawMessage?:string}} OfficialResult */

const reference=new URL('../research/protocol/reference/',import.meta.url);
/** @param {string} name */
function fixed(name) {
  const bytes=fs.readFileSync(new URL(name,reference));
  return bytes.toString('utf8');
}
const inputs=/** @type {Input[]} */(JSON.parse(fixed('block-coordinates-java-1.21.1-inputs.json')));
const expected=fixed('block-coordinates-java-1.21.1-results.jsonl').trimEnd().split('\n').map(line=>/** @type {OfficialResult} */(JSON.parse(line)));
assert.equal(inputs.length,136);assert.equal(expected.length,136);

/** @param {number} value */
function bits(value) {
  const view=new DataView(new ArrayBuffer(8));view.setFloat64(0,value,false);
  return view.getBigUint64(0,false).toString(16).padStart(16,'0');
}
/** @param {string} message */
function reason(message) {
  if(message==='Expected a block position')return 'expectedWorldCoordinate';
  if(message==='Expected a coordinate')return 'expectedLocalCoordinate';
  if(message==='Expected integer')return 'expectedInt';
  if(message==='Expected double')return 'expectedDouble';
  if(message.startsWith('Invalid integer '))return 'invalidInt';
  if(message.startsWith('Invalid double '))return 'invalidDouble';
  if(message.startsWith('Incomplete '))return 'incompleteCoordinates';
  if(message.startsWith('Cannot mix '))return 'mixedCoordinates';
  throw new Error('冻结参考含未映射的官方语法原因。');
}

test('136 项官方坐标向量保留分类、位模式、游标与消费前缀',()=>{
  let successes=0,syntaxErrors=0;
  for(let index=0;index<inputs.length;index++) {
    const input=inputs[index],official=expected[index];
    assert.equal(input.name,official.name);assert.equal(input.raw,official.raw);assert.equal(input.cursor,official.initialCursor);
    const compiled=compileComponentBlockCoordinates(input.raw,createComponentDecodeBudget(),input.cursor);
    assert.equal(compiled.raw,input.raw,input.name);
    assert.equal(compiled.start,input.cursor,input.name);
    assert.equal(compiled.cursor,official.cursor,input.name);
    assert.equal(compiled.consumed,input.raw.slice(input.cursor,official.cursor),input.name);
    assert.equal(compiled.raw.slice(compiled.cursor),official.remaining,input.name);
    assert.ok(Object.isFrozen(compiled),input.name);
    if(official.status==='success') {
      successes++;
      assert.ok(official.compiled);assert.ok(compiled.compiled);
      assert.equal(compiled.compiled.kind,official.compiled.kind,input.name);
      assert.ok(Object.isFrozen(compiled.compiled),input.name);
      const actual=/** @type {Record<string,unknown>} */(compiled.compiled);
      for(const key of official.compiled.kind==='world'?['x','y','z']:['left','up','forwards']) {
        const upstream=/** @type {Record<string,unknown>} */(official.compiled)[key];
        assert.ok(upstream&&typeof upstream==='object');
        const expectedAxis=/** @type {OfficialAxis} */(upstream);
        const actualAxis=/** @type {{relative:boolean,value:number}} */(actual[key]);
        assert.equal(actualAxis.relative,expectedAxis.relative,input.name+'.'+key);
        assert.equal(bits(actualAxis.value),expectedAxis.bits,input.name+'.'+key);
        assert.ok(Object.is(actualAxis.value,Number(expectedAxis.value)),input.name+'.'+key);
        assert.ok(Object.isFrozen(actualAxis),input.name+'.'+key);
      }
      const read=readComponentBlockCoordinates(input.raw,createComponentDecodeBudget(),input.cursor);
      assert.deepEqual(read,compiled,input.name);
    } else {
      syntaxErrors++;assert.equal(official.status,'syntaxError',input.name);
      assert.equal(compiled.compiled,null,input.name);
      assert.throws(()=>readComponentBlockCoordinates(input.raw,createComponentDecodeBudget(),input.cursor),error=>{
        const details=componentExpressionSyntaxDetails(error);
        assert.ok(details,input.name);assert.ok(error instanceof ComponentExpressionSyntaxError,input.name);
        assert.equal(details.cursor,official.exceptionCursor,input.name);
        assert.equal(details.reason,reason(official.rawMessage??''),input.name);
        assert.equal(error.javaClass,official.exception,input.name);return true;
      });
    }
  }
  assert.equal(successes,54);assert.equal(syntaxErrors,82);
});

test('语法失败 compiled=null 后仍可作为完整构造值交给调用端',()=>{
  const budget=createComponentDecodeBudget();
  const first=compileComponentBlockCoordinates('xx^ 1 ^',budget,2),usage=budget.usage();
  assert.equal(first.compiled,null);assert.equal(first.cursor,2);assert.equal(first.consumed,'');
  const next=compileComponentBlockCoordinates('~ ~ ~',budget);
  assert.equal(next.compiled?.kind,'world');assert.ok(budget.usage().steps>usage.steps);
  assert.ok(budget.usage().nodes>usage.nodes);assert.ok(budget.usage().textBytes>usage.textBytes);
});

test('节点、文本与工作量预算失败均保持硬异常',()=>{
  for(const action of [readComponentBlockCoordinates,compileComponentBlockCoordinates]) {
    for(const limits of [{maxNodes:0},{maxTextBytes:0},{maxSteps:0}]) {
      assert.throws(()=>action('1 2 3',createComponentDecodeBudget(limits)),error=>{
        assert.ok(error instanceof ComponentDecodeBudgetError);
        assert.equal(componentExpressionSyntaxDetails(error),undefined);return true;
      });
    }
    assert.throws(()=>action('1 2 3 '+ 'x'.repeat(64),createComponentDecodeBudget({maxTextBytes:8})),error=>{
      assert.ok(error instanceof ComponentDecodeBudgetError);assert.equal(error.code,'componentTextLimit');return true;
    });
    assert.throws(()=>action('1  2',createComponentDecodeBudget({maxSteps:24})),error=>{
      assert.ok(error instanceof ComponentDecodeBudgetError);assert.equal(error.code,'componentStepLimit');return true;
    });
  }
});

test('连续成功与失败尝试共用不可重置的预算',()=>{
  const baseline=createComponentDecodeBudget();
  compileComponentBlockCoordinates('1 2 3',baseline);
  const steps=baseline.usage().steps,budget=createComponentDecodeBudget({maxSteps:steps});
  assert.ok(compileComponentBlockCoordinates('1 2 3',budget).compiled);
  assert.throws(()=>compileComponentBlockCoordinates('',budget),error=>{
    assert.ok(error instanceof ComponentDecodeBudgetError);assert.equal(error.code,'componentStepLimit');return true;
  });
  assert.equal(budget.usage().steps,steps);
});

test('边界错误与未签发对象不进入语法分类',()=>{
  const reader=createComponentExpressionCursor('',createComponentDecodeBudget());
  assert.throws(()=>reader.peek(),error=>{
    assert.ok(error instanceof ComponentExpressionBoundsError);
    assert.equal(componentExpressionSyntaxDetails(error),undefined);return true;
  });
  const forged=Object.assign(Object.create(ComponentExpressionSyntaxError.prototype),{
    code:'componentExpressionSyntax',reason:'incompleteCoordinates',cursor:0,
  });
  assert.equal(componentExpressionSyntaxDetails(forged),undefined);
  let reads=0;
  const foreignBudget={get step(){reads++;return ()=>{};}};
  assert.throws(()=>compileComponentBlockCoordinates('1 2 3',foreignBudget),ComponentDecodeBudgetError);
  assert.equal(reads,0);
});

test('已签发语法位置不依赖公开字段，输入与起点保持严格类型',()=>{
  try {readComponentBlockCoordinates('1 2',createComponentDecodeBudget());assert.fail('应产生语法失败。');}
  catch(error) {
    assert.ok(error instanceof ComponentExpressionSyntaxError);
    const details=componentExpressionSyntaxDetails(error);assert.ok(details);
    error.reason='changed';error.cursor=999;
    assert.equal(componentExpressionSyntaxDetails(error),details);
    assert.equal(details.reason,'incompleteCoordinates');assert.equal(details.cursor,0);
  }
  let coercions=0;const object={toString(){coercions++;return '1 2 3';}};
  assert.throws(()=>compileComponentBlockCoordinates(object,createComponentDecodeBudget()),TypeError);
  assert.equal(coercions,0);
  for(const start of [-1,6,0.5,NaN,Infinity]) {
    assert.throws(()=>compileComponentBlockCoordinates('1 2 3',createComponentDecodeBudget(),start),TypeError);
  }
});

test('CODEC 分支保留 compiled=null 构造值，预算失败不能默认回退',()=>{
  const budget=createComponentDecodeBudget(),control=createComponentCodecControl(budget);let fallbackCalls=0;
  const value=control.fuzzy([
    ()=>compileComponentBlockCoordinates('1 2',budget),
    ()=>{fallbackCalls++;return compileComponentBlockCoordinates('0 0 0',budget);},
  ]);
  assert.equal(value.compiled,null);assert.equal(value.raw,'1 2');assert.equal(fallbackCalls,0);
  const limited=createComponentDecodeBudget({maxTextBytes:0}),limitedControl=createComponentCodecControl(limited);
  assert.throws(()=>limitedControl.orElse(()=>compileComponentBlockCoordinates('1 2',limited),null),error=>{
    assert.ok(error instanceof ComponentDecodeBudgetError);assert.equal(error.code,'componentTextLimit');return true;
  });
});
