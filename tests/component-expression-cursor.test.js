import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createComponentExpressionCursor,componentExpressionSyntaxDetails,ComponentExpressionBoundsError,
  ComponentExpressionSyntaxError } from '../src/adapters/minecraft/componentExpressionCursor.js';
import { createComponentDecodeBudget,ComponentDecodeBudgetError } from '../src/adapters/minecraft/componentDecodeBudget.js';
import { componentSnbtSyntaxDetails,ComponentSnbtSyntaxError,readComponentSnbtValue,
  readComponentSnbtString,readComponentSnbtCompound } from '../src/adapters/minecraft/componentSnbt.js';
import { createComponentCodecControl,isComponentCodecDataError } from '../src/adapters/minecraft/componentCodecControl.js';

const tagTypes=['end','byte','short','int','long','float','double','byteArray','string','list','compound','intArray','longArray'];
/** @param {number} value @param {boolean} single */
function bits(value,single) {
  const bytes=new ArrayBuffer(single?4:8),view=new DataView(bytes);
  if(single)view.setFloat32(0,value,false);else view.setFloat64(0,value,false);
  return Buffer.from(bytes).toString('hex');
}
/** @param {any} tag @returns {any} */
function normalized(tag) {
  const out=/** @type {Record<string,any>} */({type:tagTypes.indexOf(tag.type)});
  if(tag.type==='compound')out.value=Object.fromEntries(Object.entries(tag.value).map(([key,value])=>[key,normalized(value)]));
  else if(tag.type==='list') {
    out.elementType=tagTypes.indexOf(tag.value.type);
    out.value=tag.value.value.map((/** @type {any} */value)=>normalized({type:tag.value.type,value}));
  } else if(tag.type==='long')out.value=String(tag.value);
  else if(tag.type==='longArray')out.value=tag.value.map(String);
  else if(tag.type==='float'||tag.type==='double') {
    out.bits=bits(tag.value,tag.type==='float');out.value=Number.isFinite(tag.value)?tag.value:String(tag.value);
  } else out.value=tag.value;
  return out;
}
/** @typedef {{id:string,mode:string,input:string,start:number,offset?:number,symbol?:string,count?:number}} Row */
/** @type {Row[]} */
const inputs=JSON.parse(readFileSync(new URL('../research/protocol/reference/component-expression-java-1.21.1-inputs.json',import.meta.url),'utf8'));
/** @type {any[]} */
const reference=readFileSync(new URL('../research/protocol/reference/component-expression-java-1.21.1-results.jsonl',import.meta.url),'utf8')
  .trimEnd().split('\n').map(line=>JSON.parse(line));

test('表达式游标与246项官方StringReader及非零SNBT前缀逐项对照',()=>{
  assert.equal(inputs.length,246);assert.equal(reference.length,inputs.length);
  let success=0,syntaxErrors=0,hardErrors=0;
  for(let index=0;index<inputs.length;index++) {
    const row=inputs[index],expected=reference[index],budget=createComponentDecodeBudget();
    const reader=createComponentExpressionCursor(row.input,budget,row.start);
    assert.equal(row.id,expected.id);assert.equal(row.mode,expected.mode);assert.equal(row.start,expected.initialCursor);
    let value,tag,cursor,error;
    try {
      switch(row.mode) {
        case 'readInt':value=reader.readInt();break;
        case 'readDouble':value=reader.readDouble();break;
        case 'readFloat':value=reader.readFloat();break;
        case 'readString':value=reader.readString();break;
        case 'readCompound':tag=reader.readCompound();break;
        case 'readValue': {
          const result=readComponentSnbtValue(row.input,budget,row.start);tag=result.tag;cursor=result.cursor;break;
        }
        case 'peek':value=reader.peek(row.offset);break;
        case 'read':value=reader.read();break;
        case 'skip':reader.skip();break;
        case 'skipWhitespace':reader.skipWhitespace();break;
        case 'expect':reader.expect(/** @type {string} */(row.symbol));break;
        case 'canRead':value=reader.canRead(row.count);break;
        default:throw new Error('未覆盖官方模式：'+row.mode);
      }
    } catch(caught) {error=caught;}
    if(expected.status==='success') {
      assert.equal(error,undefined,row.id);success++;
      if(tag)assert.deepEqual(normalized(tag),expected.tag,row.id);
      else if(row.mode==='readFloat'||row.mode==='readDouble')assert.equal(bits(/** @type {number} */(value),row.mode==='readFloat'),expected.bits,row.id);
      else if(row.mode==='peek'||row.mode==='read')assert.equal(/** @type {string} */(value).charCodeAt(0),expected.unit,row.id);
      else if(Object.hasOwn(expected,'value'))assert.equal(value,expected.value,row.id);
    } else if(expected.status==='syntaxError') {
      /** @type {Readonly<{reason:string,cursor:number}>|undefined} */
      const details=row.mode==='readValue'?componentSnbtSyntaxDetails(error):componentExpressionSyntaxDetails(error);
      assert.ok(details,row.id);assert.equal(details.cursor,expected.exceptionCursor,row.id);syntaxErrors++;
      assert.equal(/** @type {any} */(error).javaClass??'com.mojang.brigadier.exceptions.CommandSyntaxException',expected.exception,row.id);
      if(row.mode==='readValue')cursor=details.cursor;
      else assert.equal(isComponentCodecDataError(error),false,row.id);
    } else {
      assert.ok(error instanceof ComponentExpressionBoundsError,row.id);assert.equal(error.javaClass,expected.exception,row.id);hardErrors++;
    }
    cursor??=reader.position();assert.equal(cursor,expected.cursor,row.id);
    if(Object.hasOwn(expected,'remaining'))assert.equal(row.input.slice(cursor),expected.remaining,row.id);
    else {assert.equal(expected.remainingException,'java.lang.StringIndexOutOfBoundsException',row.id);assert.ok(cursor>row.input.length,row.id);}
    assert.equal(budget.usage().depth,0,row.id);
  }
  assert.deepEqual({success,syntaxErrors,hardErrors},{success:155,syntaxErrors:86,hardErrors:5});
});

test('UTF16切片预占真实UTF8，节点或文本不足不会输出截断文本',()=>{
  for(const text of ['中文😀','\ud800x\udc00','a'.repeat(1023)+'😀']) {
    const budget=createComponentDecodeBudget(),reader=createComponentExpressionCursor('prefix'+text+'tail',budget,6);
    assert.equal(reader.slice(6,6+text.length),text);assert.equal(budget.usage().textBytes,Buffer.byteLength(text,'utf8'));
    assert.equal(budget.usage().nodes,1);
  }
  const budget=createComponentDecodeBudget({maxTextBytes:3}),reader=createComponentExpressionCursor('😀',budget);
  assert.throws(()=>reader.slice(0,2),error=>error instanceof ComponentDecodeBudgetError&&error.code==='componentTextLimit');
  assert.equal(budget.usage().nodes,0);assert.equal(budget.usage().textBytes,0);
  const nodes=createComponentExpressionCursor('x',createComponentDecodeBudget({maxNodes:0}));
  assert.throws(()=>nodes.slice(0,1),error=>error instanceof ComponentDecodeBudgetError&&error.code==='componentNodeLimit');
});

test('SNBT语法和表达式语法按私有签发读取，属性改写或代理不能改变判定',()=>{
  let snbt,expression;
  try{readComponentSnbtCompound('😀xx{x:"\\q"}',createComponentDecodeBudget(),4);}catch(error){snbt=error;}
  try{createComponentExpressionCursor('😀xx{x:"\\q"}',createComponentDecodeBudget(),4).readCompound();}catch(error){expression=error;}
  assert.ok(snbt instanceof ComponentSnbtSyntaxError);assert.ok(expression instanceof ComponentExpressionSyntaxError);
  const snbtOriginal=componentSnbtSyntaxDetails(snbt),expressionOriginal=componentExpressionSyntaxDetails(expression);
  assert.equal(expressionOriginal?.cursor,snbtOriginal?.cursor);
  for(const error of [snbt,expression]) {error.cursor=0;error.reason='rewritten';error.message='rewritten';error.code='rewritten';}
  assert.deepEqual(componentSnbtSyntaxDetails(snbt),snbtOriginal);assert.deepEqual(componentExpressionSyntaxDetails(expression),expressionOriginal);
  let reads=0;const trap=()=>{reads++;throw new Error('不得读取');};
  for(const read of [componentSnbtSyntaxDetails,componentExpressionSyntaxDetails]) {
    assert.equal(read(new Proxy(expression,{get:trap})),undefined);
    assert.equal(read({reason:'invalidInt',cursor:0}),undefined);
    assert.equal(read(new Error('ordinary')),undefined);
  }
  assert.equal(reads,0);assert.ok(Object.isFrozen(snbtOriginal));assert.ok(Object.isFrozen(expressionOriginal));
  assert.equal(isComponentCodecDataError(expression),false);
  const budget=createComponentDecodeBudget(),control=createComponentCodecControl(budget);
  assert.throws(()=>control.orElse(()=>{throw expression;},null),error=>error===expression);
});

test('嵌套Compound沿父层级，预算错误保持硬传播且所有层级收敛',()=>{
  const budget=createComponentDecodeBudget({maxDepth:2}),release=budget.enter();
  const reader=createComponentExpressionCursor('xx{x:1}tail',budget,2);
  assert.equal(reader.readCompound().value.x.value,1);assert.equal(reader.position(),7);assert.equal(budget.usage().depth,1);
  assert.throws(()=>createComponentExpressionCursor('xx{x:{y:1}}',budget,2).readCompound(),
    error=>error instanceof ComponentDecodeBudgetError&&error.code==='componentDepthLimit');
  assert.equal(budget.usage().depth,1);release();assert.equal(budget.usage().depth,0);
  for(const limits of [{maxNodes:0},{maxTextBytes:0},{maxSteps:8}]) {
    const shared=createComponentDecodeBudget(limits),read=createComponentExpressionCursor('xx{a:1}',shared,2);
    assert.throws(()=>read.readCompound(),error=>error instanceof ComponentDecodeBudgetError&&!componentExpressionSyntaxDetails(error));
    assert.equal(shared.usage().depth,0);
  }
});

test('数字失败回退游标但不退预算，读越界推进与peek越界不推进分别保留',()=>{
  const budget=createComponentDecodeBudget(),reader=createComponentExpressionCursor('xx1..2',budget,2);
  const before=budget.usage();assert.throws(()=>reader.readDouble(),error=>componentExpressionSyntaxDetails(error)?.cursor===2);
  assert.equal(reader.position(),2);assert.ok(budget.usage().steps>before.steps);assert.ok(budget.usage().textBytes>before.textBytes);
  const end=createComponentExpressionCursor('',createComponentDecodeBudget());
  assert.throws(()=>end.peek(),ComponentExpressionBoundsError);assert.equal(end.position(),0);
  assert.throws(()=>end.read(),ComponentExpressionBoundsError);assert.equal(end.position(),1);assert.equal(end.canRead(),false);
  end.move(0);assert.equal(end.readString(),'');end.skip();assert.equal(end.position(),1);
});

test('外来预算与参数不执行访问器，公开位置和切片约束硬拒绝',()=>{
  let reads=0;const trap=()=>{reads++;throw new Error('不得读取');},proxy=new Proxy({},{get:trap});
  assert.throws(()=>createComponentExpressionCursor('x',proxy),ComponentDecodeBudgetError);
  assert.throws(()=>createComponentExpressionCursor(proxy,createComponentDecodeBudget()),TypeError);
  for(const start of [-1,2,1.5,NaN,Infinity,proxy]) {
    assert.throws(()=>createComponentExpressionCursor('x',createComponentDecodeBudget(),/** @type {number} */(start)),TypeError);
    for(const read of [readComponentSnbtValue,readComponentSnbtString,readComponentSnbtCompound]) {
      assert.throws(()=>read('x',createComponentDecodeBudget(),/** @type {number} */(start)),TypeError);
    }
  }
  const reader=createComponentExpressionCursor('x',createComponentDecodeBudget());
  for(const run of [()=>reader.move(-1),()=>reader.move(2),()=>reader.peek(0.5),()=>reader.canRead(-1),
    ()=>reader.slice(1,0),()=>reader.expect('xx'),()=>reader.expect('')])assert.throws(run,TypeError);
  assert.equal(reads,0);assert.ok(Object.isFrozen(reader));
});
