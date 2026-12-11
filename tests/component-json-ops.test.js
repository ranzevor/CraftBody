import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { parseComponentJson } from '../src/adapters/minecraft/componentJson.js';
import { createComponentJsonOps,ComponentJsonNumberError,ComponentJavaConversionError } from '../src/adapters/minecraft/componentJsonOps.js';
import { createComponentDecodeBudget,ComponentDecodeBudgetError } from '../src/adapters/minecraft/componentDecodeBudget.js';
import { createComponentCodecControl,isComponentCodecDataError } from '../src/adapters/minecraft/componentCodecControl.js';

/** @typedef {import('../src/adapters/minecraft/componentJson.js').ComponentJsonValue} JsonValue */
/** @param {string} value */
function units(value) {return Array.from({length:value.length},(_,index)=>value.charCodeAt(index));}
/** @param {number} value @param {boolean} [double] */
function bits(value,double=false) {
  const buffer=Buffer.alloc(double?8:4);
  if(double)buffer.writeDoubleBE(value);else buffer.writeFloatBE(value);
  return buffer.toString('hex').replace(/^0+(?=.)/,'');
}
/** @param {import('../src/adapters/minecraft/componentJsonOps.js').ComponentJavaValue} value @returns {any} */
function javaValue(value) {
  if(value.type==='float'||value.type==='double')return {type:value.type,bits:bits(value.value,value.type==='double')};
  if(value.type==='string')return {type:value.type,units:units(value.value)};
  if(value.type==='long')return {type:value.type,value:String(value.value)};
  if(value.type==='list')return {type:value.type,values:value.value.map(javaValue)};
  if(value.type==='map')return {type:value.type,entries:value.value.map(entry=>({key:{type:'string',units:units(entry.key)},value:javaValue(entry.value)}))};
  return {type:value.type,value:value.value};
}
/** @param {string} source @param {Parameters<typeof createComponentDecodeBudget>[0]} [options] */
function reader(source,options) {
  const budget=createComponentDecodeBudget(options),root=parseComponentJson(source,budget);
  return {budget,root,ops:createComponentJsonOps(root,budget)};
}
/** @param {unknown} error @param {string} expected */
function javaError(error,expected) {
  assert.ok(error instanceof ComponentJsonNumberError||error instanceof ComponentJavaConversionError);
  assert.equal(error.javaClass,expected);assert.equal(isComponentCodecDataError(error),false);return true;
}

test('JsonOps 数值对照既有固定参考的转换、符号零和盒装类型',()=>{
  /** @type {{name:string,input:string}[]} */
  const inputs=JSON.parse(readFileSync(new URL('../research/protocol/reference/gson-json-2.10.1-inputs.json',import.meta.url),'utf8'));
  const reference=readFileSync(new URL('../research/protocol/reference/gson-json-2.10.1-results.jsonl',import.meta.url),'utf8').trim().split('\n').map(line=>JSON.parse(line));
  let numbers=0;
  for(let index=0;index<inputs.length;index++) {
    if(!reference[index].accepted)continue;
    const {root,ops}=reader(inputs[index].input);
    /** @param {JsonValue} value @param {any} expected */
    function walk(value,expected) {
      assert.equal(value.kind,expected.kind);
      if(value.kind==='number') {
        numbers++;assert.equal(ops.readNumber(value),value);
        if(expected.intError)assert.throws(()=>ops.numberToInt(value),error=>javaError(error,expected.intError));
        else {
          assert.equal(ops.numberToInt(value),expected.intValue);
          assert.equal(ops.numberToByte(value),(expected.intValue<<24)>>24);
          assert.equal(ops.numberToShort(value),(expected.intValue<<16)>>16);
        }
        if(expected.longError)assert.throws(()=>ops.numberToLong(value),error=>javaError(error,expected.longError));
        else assert.equal(String(ops.numberToLong(value)),expected.longValue);
        assert.equal(bits(ops.numberToFloat(value)),expected.floatBits);
        assert.equal(bits(ops.numberToDouble(value),true),expected.doubleBits);
        if(expected.convertedError)assert.throws(()=>ops.convertToJava(value),error=>javaError(error,expected.convertedError));
        else {
          const converted=ops.convertToJava(value),classes={byte:'java.lang.Byte',short:'java.lang.Short',int:'java.lang.Integer',
            long:'java.lang.Long',float:'java.lang.Float',double:'java.lang.Double'};
          assert.equal(classes[/** @type {keyof typeof classes} */(converted.type)],expected.convertedClass);
          if(converted.type==='float'||converted.type==='double')assert.equal(bits(converted.value,converted.type==='double'),expected.convertedBits);
          else if(converted.type==='long'||converted.type==='byte'||converted.type==='short'||converted.type==='int')assert.equal(String(converted.value),expected.convertedValue);
          else assert.fail('数值应转换为数值盒装类型');
        }
      } else if(value.kind==='array')value.values.forEach((child,i)=>walk(child,expected.values[i]));
      else if(value.kind==='object')value.entries.forEach((entry,i)=>{
        assert.deepEqual(units(entry.key),expected.entries[i].keyUnits);walk(entry.value,expected.entries[i].value);
      });
    }
    walk(root,reference[index].tree);
  }
  assert.equal(inputs.length,156);assert.equal(reference.length,156);assert.equal(numbers,36);
});

test('JsonOps 对照 53 项 Java21 数值及递归转换补充',()=>{
  /** @type {{name:string,input:string}[]} */
  const inputs=JSON.parse(readFileSync(new URL('../research/protocol/reference/json-ops-java-1.21.1-inputs.json',import.meta.url),'utf8'));
  const results=readFileSync(new URL('../research/protocol/reference/json-ops-java-1.21.1-results.jsonl',import.meta.url),'utf8').trim().split('\n').map(line=>JSON.parse(line));
  assert.equal(inputs.length,53);assert.equal(results.length,53);
  for(let index=0;index<inputs.length;index++) {
    const row=inputs[index],expected=results[index],{root,ops,budget}=reader(row.input);
    assert.equal(expected.name,row.name);assert.equal(expected.accepted,true);assert.deepEqual(expected.inputUnits,units(row.input));
    if(root.kind==='number') {
      if(expected.intException)assert.throws(()=>ops.numberToInt(root),error=>javaError(error,expected.intException.class),row.name);
      else assert.equal(ops.numberToInt(root),expected.intValue,row.name);
      if(expected.longException)assert.throws(()=>ops.numberToLong(root),error=>javaError(error,expected.longException.class),row.name);
      else assert.equal(String(ops.numberToLong(root)),expected.longValue,row.name);
      assert.equal(bits(ops.numberToFloat(root)),expected.floatBits,row.name);
      assert.equal(bits(ops.numberToDouble(root),true),expected.doubleBits,row.name);
    }
    if(expected.convertedException)assert.throws(()=>ops.convertToJava(root),error=>javaError(error,expected.convertedException.class),row.name);
    else assert.deepEqual(javaValue(ops.convertToJava(root)),expected.converted,row.name);
    assert.equal(budget.usage().depth,0,row.name);
  }
});

test('JsonOps 只读取正确 primitive 类型，数据不匹配可回退',()=>{
  for(const [input,kind]of [['"text"','string'],['true','boolean'],['1','number'],['null','null'],['[]','array'],['{}','object']]) {
    const {root,ops}=reader(input);
    for(const [method,accepted]of /** @type {['readString'|'readBoolean'|'readNumber'|'readList'|'readMap',string][]} */([
      ['readString','string'],['readBoolean','boolean'],['readNumber','number'],['readList','array'],['readMap','object'],
    ])) {
      if(kind===accepted)ops[method](root);
      else assert.throws(()=>ops[method](root),isComponentCodecDataError);
      assert.throws(()=>ops[method](null),isComponentCodecDataError);
    }
  }
  const {root,ops,budget}=reader('1'),control=createComponentCodecControl(budget);
  assert.equal(control.orElse(()=>ops.readBoolean(root),false),false);
});

test('JsonOps 字段 Null 归缺失，MapLike 条目保留；type Null 走 fuzzy',()=>{
  const {root,ops,budget}=reader('{"type":null,"text":"a","2":1,"1":2,"__proto__":"v"}');
  assert.equal(ops.readField(root,'type'),undefined);assert.equal(ops.readField(root,'missing'),undefined);
  assert.deepEqual(ops.readMap(root).map(entry=>entry.key),['type','text','2','1','__proto__']);
  assert.equal(ops.readMap(root)[0].value.kind,'null');
  const text=ops.readField(root,'text');assert.equal(ops.readString(text),'a');
  assert.equal(ops.readString(ops.readField(root,'__proto__')),'v');
  const control=createComponentCodecControl(budget);let typed=false;
  assert.equal(control.typedOrFuzzy(ops.readField(root,'type'),()=>{typed=true;return 'typed';},()=>ops.readString(text)),'a');
  assert.equal(typed,false);
  assert.throws(()=>ops.readField(root,/** @type {any} */(Object('text'))),TypeError);
});

test('JsonOps 列表生成缓存的 Java null 视图，原 JSON 树仍保留 Null 节点',()=>{
  const {root,ops,budget}=reader('[null,1,{"a":null}]');
  if(root.kind!=='array')throw Error();
  const before=budget.usage(),list=ops.readList(root);
  assert.equal(list[0],null);assert.equal(root.values[0].kind,'null');
  assert.equal(list[1],root.values[1]);assert.ok(Object.isFrozen(list));
  assert.equal(ops.readMap(list[2])[0].value.kind,'null');
  const after=budget.usage();assert.equal(after.nodes-before.nodes,4);assert.equal(after.textBytes-before.textBytes,3);
  assert.equal(ops.readList(root),list);assert.equal(budget.usage().nodes,after.nodes);assert.equal(budget.usage().textBytes,after.textBytes);
  const other=createComponentJsonOps(root,budget);assert.notEqual(other.readList(root),list);
  assert.equal(budget.usage().nodes,after.nodes+4);
  assert.throws(()=>ops.convertToJava(list[0]),error=>javaError(error,'java.lang.NullPointerException'));
  const genuine=reader('null');assert.deepEqual(genuine.ops.convertToJava(genuine.root),{type:'null',value:null});
  const withoutNull=reader('[1,true]');assert.equal(withoutNull.ops.readList(withoutNull.root),withoutNull.root.kind==='array'?withoutNull.root.values:null);
});

test('JsonOps 构造异常在默认与alternative中硬传播，错误按线序出现',()=>{
  for(const [source,expected]of [
    ['[null,1e2147483649]','java.lang.NullPointerException'],
    ['[1e2147483649,null]','java.lang.NumberFormatException'],
    ['{"n":null,"v":1e2147483649}','java.lang.NullPointerException'],
    ['{"v":1e2147483649,"n":null}','java.lang.NumberFormatException'],
  ]) {
    const {root,ops,budget}=reader(source),control=createComponentCodecControl(budget);let fallback=false;
    assert.throws(()=>control.alternative(()=>ops.convertToJava(root),()=>{fallback=true;return 1;}),error=>javaError(error,expected));
    assert.equal(fallback,false);assert.equal(budget.usage().depth,0);
    assert.throws(()=>control.orElse(()=>ops.convertToJava(root),{type:/** @type {const} */('null'),value:null}),error=>javaError(error,expected));
    assert.equal(budget.usage().depth,0);
  }
});

test('JsonOps 数值不以新预算读取外来值，硬拒绝前不触发访问器',()=>{
  const {root,ops,budget}=reader('1');let touched=0;
  const foreign=new Proxy(root,{get(){touched++;throw Error();}});
  for(const input of [foreign,{...root},reader('2').root,undefined])assert.throws(()=>ops.numberToLong(input),TypeError);
  assert.equal(touched,0);
  assert.throws(()=>createComponentJsonOps(root,createComponentDecodeBudget()),TypeError);
  assert.throws(()=>createComponentJsonOps(root,new Proxy(budget,{get(){touched++;throw Error();}})),error=>error instanceof ComponentDecodeBudgetError);
  assert.equal(touched,0);
  const sibling=parseComponentJson('2',budget);assert.equal(ops.numberToInt(sibling),2);
  assert.throws(()=>createComponentJsonOps(null,budget),TypeError);
});

test('JsonOps 精确整数转换覆盖虚拟零、系数前缀和signed64两端',()=>{
  for(const [token,long,int]of /** @type {[string,string,number][]} */([
    ['9223372036854775807','9223372036854775807',-1],
    ['-9223372036854775808','-9223372036854775808',0],
    ['18446744073709551615','-1',-1],['-18446744073709551615','1',1],
    ['1.999','1',1],['-1.999','-1',-1],['0.000001e6','1',1],
    ['1e63','-9223372036854775808',0],['1e64','0',0],
  ])) {
    const {root,ops}=reader(token);assert.equal(String(ops.numberToLong(root)),long,token);assert.equal(ops.numberToInt(root),int,token);
  }
  const fractional=reader('1.00000005960464477539062500000000001');
  assert.equal(bits(fractional.ops.numberToFloat(fractional.root)),'3f800001');
  assert.equal(bits(Math.fround(fractional.ops.numberToDouble(fractional.root))),'3f800000');
  assert.equal(fractional.ops.convertToJava(fractional.root).type,'double');
});

test('JsonOps Java 表示递归冻结，重复转换累计新数据而不重复字符串字节',()=>{
  const {root,ops,budget}=reader('{"10":[1,"😀"],"2":true,"1":9007199254740993}');
  const converted=ops.convertToJava(root),first=budget.usage();
  assert.ok(Object.isFrozen(converted));
  if(converted.type!=='map')throw Error();
  assert.ok(Object.isFrozen(converted.value));assert.deepEqual(converted.value.map(entry=>entry.key),['10','2','1']);
  for(const entry of converted.value)assert.ok(Object.isFrozen(entry));
  const list=converted.value[0].value;if(list.type!=='list')throw Error();
  assert.ok(Object.isFrozen(list.value));for(const value of list.value)assert.ok(Object.isFrozen(value));
  assert.deepEqual(javaValue(ops.convertToJava(root)),javaValue(converted));
  assert.ok(budget.usage().nodes>first.nodes);assert.ok(budget.usage().textBytes>first.textBytes);
  const text=reader('"😀"'),before=text.budget.usage();text.ops.convertToJava(text.root);
  assert.equal(text.budget.usage().textBytes-before.textBytes,15);
  assert.equal(text.budget.usage().nodes-before.nodes,2);
});

test('JsonOps 转换共用父递归边界，成功及硬失败均释放当前层级',()=>{
  const source='['.repeat(512)+'0'+']'.repeat(512),{root,ops,budget}=reader(source);
  assert.equal(ops.convertToJava(root).type,'list');assert.equal(budget.usage().depth,0);
  const release=budget.enter();
  assert.throws(()=>ops.convertToJava(root),error=>error instanceof ComponentDecodeBudgetError&&error.code==='componentDepthLimit');
  assert.equal(budget.usage().depth,1);release();assert.equal(budget.usage().depth,0);
  const failed=reader('{"x":[{"y":null}]}');assert.throws(()=>failed.ops.convertToJava(failed.root),ComponentJavaConversionError);
  assert.equal(failed.budget.usage().depth,0);
});

test('JsonOps 列表和映射索引在工作耗尽后不再生成',()=>{
  for(const source of ['[1]','{"a":1}']) {
    const {root,ops,budget}=reader(source),nativeFreeze=Object.freeze,nativeString=String;
    let consumed=false,indexConversions=0;
    try {
      Object.freeze=/** @param {any} value */(value)=>{
        const frozen=nativeFreeze(value);
        if(!consumed&&value&&typeof value==='object'
          &&/** @type {{type?:string}} */(value).type==='byte') {
          consumed=true;budget.step(budget.remaining().maxSteps);
        }
        return frozen;
      };
      globalThis.String=new Proxy(nativeString,{apply(target,thisArg,args){
        indexConversions++;return Reflect.apply(target,thisArg,args);
      }});
      assert.throws(()=>ops.convertToJava(root),error=>error instanceof ComponentDecodeBudgetError&&error.code==='componentStepLimit');
    } finally {Object.freeze=nativeFreeze;globalThis.String=nativeString;}
    assert.equal(consumed,true);assert.equal(indexConversions,0);assert.equal(budget.usage().depth,0);
  }
});

test('JsonOps 生成前原子预占，失败保留工作和已生成的前缀',()=>{
  const limited=reader('[]',{maxNodes:5}),before=limited.budget.usage();
  assert.throws(()=>limited.ops.convertToJava(limited.root),error=>error instanceof ComponentDecodeBudgetError&&error.code==='componentNodeLimit');
  assert.equal(limited.budget.usage().nodes,before.nodes);assert.equal(limited.budget.usage().depth,0);
  const failed=reader('[1,null]');assert.throws(()=>failed.ops.convertToJava(failed.root),ComponentJavaConversionError);
  const first=failed.budget.usage();assert.equal(first.depth,0);
  assert.throws(()=>failed.ops.convertToJava(failed.root),ComponentJavaConversionError);
  assert.ok(failed.budget.usage().nodes>first.nodes);assert.ok(failed.budget.usage().textBytes>first.textBytes);assert.ok(failed.budget.usage().steps>first.steps);
  const exhausted=reader('1e2147483648',{maxSteps:300}),control=createComponentCodecControl(exhausted.budget);let fallback=false;
  while(exhausted.budget.remaining().maxSteps>0)exhausted.budget.step();
  assert.throws(()=>control.alternative(()=>exhausted.ops.numberToLong(exhausted.root),()=>{fallback=true;return 0n;}),error=>error instanceof ComponentDecodeBudgetError&&error.code==='componentStepLimit');
  assert.equal(fallback,false);
});
