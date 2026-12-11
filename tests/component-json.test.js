import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { parseComponentJson,requireComponentJsonValue,ComponentJsonSyntaxError } from '../src/adapters/minecraft/componentJson.js';
import { createComponentDecodeBudget,ComponentDecodeBudgetError } from '../src/adapters/minecraft/componentDecodeBudget.js';
import { createComponentCodecControl,isComponentCodecDataError } from '../src/adapters/minecraft/componentCodecControl.js';

/** @param {string} value */
function units(value) {return Array.from({length:value.length},(_,index)=>value.charCodeAt(index));}
/** @param {import('../src/adapters/minecraft/componentJson.js').ComponentJsonValue} value @returns {any} */
function structural(value) {
  if(value.kind==='string')return {kind:value.kind,units:units(value.value)};
  if(value.kind==='number')return {kind:value.kind,lexeme:value.lexeme};
  if(value.kind==='boolean')return {kind:value.kind,value:value.value};
  if(value.kind==='array')return {kind:value.kind,values:value.values.map(structural)};
  if(value.kind==='object')return {kind:value.kind,entries:value.entries.map(entry=>({keyUnits:units(entry.key),value:structural(entry.value)}))};
  return {kind:value.kind};
}
/** @param {any} value @returns {any} */
function officialStructural(value) {
  if(value.kind==='string')return {kind:value.kind,units:value.units};
  if(value.kind==='number')return {kind:value.kind,lexeme:value.lexeme};
  if(value.kind==='boolean')return {kind:value.kind,value:value.value};
  if(value.kind==='array')return {kind:value.kind,values:value.values.map(officialStructural)};
  if(value.kind==='object')return {kind:value.kind,entries:value.entries.map((/** @type {any} */entry)=>({keyUnits:entry.keyUnits,value:officialStructural(entry.value)}))};
  return {kind:value.kind};
}
/** @param {string} source */
function parse(source) {return parseComponentJson(source,createComponentDecodeBudget());}
/** @param {unknown} value @returns {boolean} */
function syntax(value) {return value instanceof ComponentJsonSyntaxError&&isComponentCodecDataError(value);}

test('JSON 文本读取逐项符合 156 个官方语法与有序树参考',()=>{
  /** @type {{name:string,input:string}[]} */
  const inputs=JSON.parse(readFileSync(new URL('../research/protocol/reference/gson-json-2.10.1-inputs.json',import.meta.url),'utf8'));
  /** @type {any[]} */
  const expected=readFileSync(new URL('../research/protocol/reference/gson-json-2.10.1-results.jsonl',import.meta.url),'utf8').trim().split('\n').map(line=>JSON.parse(line));
  assert.equal(inputs.length,156);assert.equal(expected.length,156);
  let accepted=0,rejected=0;
  for(let index=0;index<inputs.length;index++) {
    const row=inputs[index],reference=expected[index];
    assert.equal(reference.name,row.name);assert.deepEqual(reference.inputUnits,units(row.input));
    if(reference.accepted) {
      assert.deepEqual(structural(parse(row.input)),officialStructural(reference.tree),row.name);accepted++;
    } else {assert.throws(()=>parse(row.input),syntax,row.name);rejected++;}
  }
  assert.equal(accepted,126);assert.equal(rejected,30);
});

test('JSON 裸词素的 U+2028/U+2029 对照 36 个官方补充参考',()=>{
  /** @type {{name:string,input:string}[]} */
  const inputs=JSON.parse(readFileSync(new URL('../research/protocol/reference/gson-json-2.10.1-unicode-inputs.json',import.meta.url),'utf8'));
  /** @type {any[]} */
  const expected=readFileSync(new URL('../research/protocol/reference/gson-json-2.10.1-unicode-results.jsonl',import.meta.url),'utf8').trim().split('\n').map(line=>JSON.parse(line));
  assert.equal(inputs.length,36);assert.equal(expected.length,36);
  for(let index=0;index<inputs.length;index++) {
    const row=inputs[index],reference=expected[index];
    assert.equal(reference.name,row.name);assert.equal(reference.accepted,true);
    assert.deepEqual(reference.inputUnits,units(row.input));
    assert.deepEqual(structural(parse(row.input)),officialStructural(reference.tree),row.name);
  }
});

test('JSON 保存整数键插入顺序、解码后覆盖、空名称与特殊名称',()=>{
  const tree=parse('{"2":1,"1":2,"__proto__":null,"":false,"\\u0032":3,"constructor":"x"}');
  assert.equal(tree.kind,'object');if(tree.kind!=='object')throw Error();
  assert.deepEqual(tree.entries.map(entry=>entry.key),['2','1','__proto__','','constructor']);
  assert.deepEqual(structural(tree.entries[0].value),{kind:'number',lexeme:'3'});
  assert.equal(tree.entries[2].value.kind,'null');
  assert.equal(Object.getPrototypeOf(tree),Object.prototype);
  assert.ok(Object.isFrozen(tree));assert.ok(Object.isFrozen(tree.entries));
  for(const entry of tree.entries){assert.ok(Object.isFrozen(entry));assert.ok(Object.isFrozen(entry.value));}
  assert.equal(Reflect.set(tree.entries[0],'value',tree.entries[1].value),false);
});

test('JSON 数字在任意起点保持 1023/1024 UTF16 分界及原词素',()=>{
  for(const offset of [0,1,1022,1023,1024,4097]) {
    for(const length of [1023,1024,1025]) {
      const lexeme='1'.repeat(length);
      const tree=parse(' '.repeat(offset)+lexeme);
      assert.deepEqual(structural(tree),length<1024?{kind:'number',lexeme}:{kind:'string',units:units(lexeme)});
      const object=parse('{ "x":'+ ' '.repeat(offset)+lexeme+'}');
      if(object.kind!=='object')throw Error();
      assert.equal(object.entries[0].value.kind,length<1024?'number':'string');
    }
  }
  for(const lexeme of ['-0','-0.0','1E+0002','9007199254740993','1e2147483649']) {
    assert.deepEqual(structural(parse(lexeme)),{kind:'number',lexeme});
  }
});

test('JSON Null 根不扫描后续内容，非 Null 根仅接受四种尾部空白',()=>{
  const budget=createComponentDecodeBudget({maxSteps:100,maxTextBytes:32,maxNodes:8});
  assert.equal(parseComponentJson('NuLl /*'+'x'.repeat(100_000),budget).kind,'null');
  assert.ok(budget.usage().steps<100);
  for(const tail of [' //x',' /*',' #x','\f',' null',','])assert.throws(()=>parse('{}'+tail),syntax);
  assert.equal(parse('{} \t\r\n').kind,'object');
  for(const source of ['', ' \t\r\n','//x','#x\r','/*x*/',"\ufeff)]}'\n"])assert.equal(parse(source).kind,'null');
});

test('JSON 字符串跨 1024 单元缓冲时精确计费代理项与原始控制字符',()=>{
  const samples=['😀','\ud800','\udc00','a'.repeat(1023)+'😀','\ud800a\udc00','\0\t\r\n\u2028\u2029'];
  for(const value of samples) {
    const bytes=Buffer.byteLength(value,'utf8'),budget=createComponentDecodeBudget({maxTextBytes:15+bytes});
    const tree=parseComponentJson('"'+value+'"',budget);
    assert.deepEqual(structural(tree),{kind:'string',units:units(value)});
    assert.equal(budget.usage().textBytes,15+bytes);
    const insufficient=createComponentDecodeBudget({maxTextBytes:14+bytes});
    assert.throws(()=>parseComponentJson('"'+value+'"',insufficient),error=>error instanceof ComponentDecodeBudgetError&&error.code==='componentTextLimit');
  }
  const escaped=parse('"\\uD83D\\uDE00\\uD800\\u0061"');
  assert.deepEqual(structural(escaped),{kind:'string',units:units('😀\ud800a')});
});

test('JSON 容器使用同一父深度，512 层通过并释放，513 层硬拒绝',()=>{
  const source=(/** @type {number} */depth)=>'['.repeat(depth)+'0'+']'.repeat(depth);
  const budget=createComponentDecodeBudget();
  assert.equal(parseComponentJson(source(512),budget).kind,'array');
  assert.equal(budget.usage().peakDepth,512);assert.equal(budget.usage().depth,0);
  for(const depth of [513,1024]) {
    const rejected=createComponentDecodeBudget();
    assert.throws(()=>parseComponentJson(source(depth),rejected),error=>error instanceof ComponentDecodeBudgetError&&error.code==='componentDepthLimit');
    assert.equal(rejected.usage().depth,0);assert.equal(rejected.usage().peakDepth,512);
  }
  const parent=createComponentDecodeBudget(),release=parent.enter();
  assert.equal(parseComponentJson(source(511),parent).kind,'array');assert.equal(parent.usage().depth,1);
  assert.throws(()=>parseComponentJson(source(512),parent),error=>error instanceof ComponentDecodeBudgetError&&error.code==='componentDepthLimit');
  assert.equal(parent.usage().depth,1);release();assert.equal(parent.usage().depth,0);
});

test('JSON 语法失败保留已生成额度和工作，释放容器层级且不发布部分树',()=>{
  const budget=createComponentDecodeBudget();
  assert.throws(()=>parseComponentJson('{"a":["generated",',budget),syntax);
  const before=budget.usage();assert.equal(before.depth,0);assert.ok(before.nodes>0);assert.ok(before.textBytes>0);
  assert.throws(()=>parseComponentJson('{"a":["generated",',budget),syntax);
  const after=budget.usage();assert.equal(after.depth,0);
  assert.equal(after.nodes,before.nodes*2);assert.equal(after.textBytes,before.textBytes*2);assert.equal(after.steps,before.steps*2);
  const invalid=parse('[1,{"a":null}]');if(invalid.kind!=='array')throw Error();
  assert.ok(Object.isFrozen(invalid.values));
  assert.throws(()=>{/** @type {any} */(invalid.values).push(invalid);},TypeError);
});

test('JSON 显式语法失败参与 CODEC 回退，资源与工程错误保持硬失败',()=>{
  const budget=createComponentDecodeBudget(),control=createComponentCodecControl(budget);
  assert.equal(control.alternative(()=>parseComponentJson('{x:}',budget),()=>parseComponentJson('"ok"',budget)).kind,'string');
  const exhausted=createComponentDecodeBudget({maxSteps:2}),hard=createComponentCodecControl(exhausted);
  let attempted=false;
  assert.throws(()=>hard.alternative(()=>parseComponentJson('"value"',exhausted),()=>{attempted=true;return 1;}),error=>error instanceof ComponentDecodeBudgetError);
  assert.equal(attempted,false);
  assert.throws(()=>control.orElse(()=>parseComponentJson(Object('x'),budget),parse('null')),TypeError);
});

test('JSON 先核验预算和 primitive 文本，不触发外来方法或来源访问器',()=>{
  let touched=0;const foreign={step(){touched++;},reserve(){touched++;}};
  assert.throws(()=>parseComponentJson('"x"',foreign),error=>error instanceof ComponentDecodeBudgetError&&error.code==='invalidComponentBudget');
  assert.equal(touched,0);
  const source={toString(){touched++;return '"x"';}};
  assert.throws(()=>parseComponentJson(source,createComponentDecodeBudget()),TypeError);
  assert.equal(touched,0);
  const owner=createComponentDecodeBudget(),tree=parseComponentJson('{"x":"a"}',owner);assert.equal(requireComponentJsonValue(tree,owner),tree);
  assert.throws(()=>requireComponentJsonValue(tree,createComponentDecodeBudget()),TypeError);
  for(const value of [null,{}, {...tree},new Proxy(tree,{get(){touched++;throw Error();}})])assert.throws(()=>requireComponentJsonValue(value,owner),TypeError);
  assert.equal(touched,0);
});

test('JSON 解析时文本和节点额度在分配前拒绝，持续失败不重置工作',()=>{
  const noNodes=createComponentDecodeBudget({maxNodes:0});
  assert.throws(()=>parseComponentJson('[]',noNodes),error=>error instanceof ComponentDecodeBudgetError&&error.code==='componentNodeLimit');
  assert.equal(noNodes.usage().nodes,0);assert.equal(noNodes.usage().depth,0);
  const shortText=createComponentDecodeBudget({maxTextBytes:20});
  assert.throws(()=>parseComponentJson('"'+ 'x'.repeat(100_000)+'"',shortText),error=>error instanceof ComponentDecodeBudgetError&&error.code==='componentTextLimit');
  assert.equal(shortText.usage().textBytes,20);assert.ok(shortText.usage().steps<200);
  const noWork=createComponentDecodeBudget({maxSteps:0});
  assert.throws(()=>parseComponentJson(null,noWork),error=>error instanceof ComponentDecodeBudgetError&&error.code==='componentStepLimit');
});
