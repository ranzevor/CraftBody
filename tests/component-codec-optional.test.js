import test from 'node:test';
import fs from 'node:fs';
import assert from 'node:assert/strict';
import { createComponentCodecControl,ComponentCodecDataError,ComponentCodecNullError,isComponentCodecDataError } from '../src/adapters/minecraft/componentCodecControl.js';
import { createComponentDecodeBudget } from '../src/adapters/minecraft/componentDecodeBudget.js';

/** @typedef {{name:string,mode:string,inner:string,variant?:string,next?:string,last?:string,missing?:boolean,explicitNull?:boolean,missingNext?:boolean,missingLast?:boolean,default?:number,defaultNull?:boolean,constructorHard?:boolean,constructorNull?:boolean}} Input */
/** @param {string} name */
function fixed(name) {
  const data=fs.readFileSync(new URL('../research/protocol/'+name,import.meta.url));
  const text=new TextDecoder('utf-8',{fatal:true}).decode(data);assert.ok(text.endsWith('\n')&&!text.includes('\r'));return text;
}
/** @param {Input} row */
function run(row) {
  const budget=createComponentDecodeBudget(),control=createComponentCodecControl(budget),variant=row.variant??'strict';
  /** @type {string[]} */const trace=[];
  /** @type {Set<Error>} */const hardErrors=new Set();
  let constructorCalls=0,phase='operation';
  /** @param {string} message @returns {never} */
  function hard(message) {
    const error=Object.assign(new Error(message),{javaClass:'java.lang.IllegalStateException'});
    hardErrors.add(error);throw error;
  }
  /** @param {string} mode @param {string} label @param {number} value @returns {any} */
  function state(mode,label,value) {
    if(mode==='success')return value;
    if(mode==='noPartial')throw new ComponentCodecDataError(label+'-bad');
    if(mode==='partial')throw control.partialFailure(label+'-bad',value);
    if(mode==='hard')hard(label+'-hard');
    if(mode==='null')return null;
    if(mode==='partialNull')throw control.partialFailure(label+'-bad',null);
    throw Error('未知固定状态：'+mode);
  }
  function child() {trace.push('inner:'+row.inner);return state(row.inner,'inner',7);}
  function next() {const mode=row.next??'success';trace.push('next:'+mode);return state(mode,'next',9);}
  function last() {const mode=row.last??'success';trace.push('last:'+mode);return state(mode,'last',11);}
  function field() {
    const input=row.missing||row.explicitNull?undefined:1;
    const decode=()=>control.strictOptional(input,child);
    if(variant==='strict')return decode();
    assert.equal(variant,'strictDefault');
    return control.map(decode,token=>control.unwrapOptional(token)??(row.defaultNull?null:row.default??17));
  }
  /** @param {any} optional @param {any} n @param {any} [l] */
  function construct(optional,n,l) {
    trace.push('construct');constructorCalls++;
    if(row.constructorHard)hard('constructor-hard');
    if(row.constructorNull)return null;
    if(row.mode==='tripleRecord') {
      budget.reserve(7,16);return Object.freeze({optional,next:n,last:l});
    }
    if(variant==='strictDefault') {
      budget.reserve(5,17);return Object.freeze({optionalValue:optional,next:n});
    }
    budget.reserve(5,12);return Object.freeze({optional,next:n});
  }
  /** @param {any} optional */
  function optionalValue(optional) {
    const value=control.unwrapOptional(optional);
    return value===undefined?{kind:'optional',present:false}:{kind:'optional',present:true,value};
  }
  /** @param {any} value @returns {any} */
  function normalize(value) {
    if(row.mode==='field')return variant==='strict'?optionalValue(value):value;
    if(row.mode==='tripleRecord')return {kind:'tripleEvent',optional:optionalValue(value.optional),next:value.next,last:value.last};
    if(variant==='strictDefault')return {kind:'defaultEvent',optionalValue:value.optionalValue,next:value.next};
    return {kind:'event',optional:optionalValue(value.optional),next:value.next};
  }
  /** @type {Record<string,any>} */const out={name:row.name};
  try {
    const decoders=row.mode==='tripleRecord'?[
      field,()=>control.required(row.missingNext?undefined:1,next),()=>control.required(row.missingLast?undefined:1,last),
    ]:[field,row.mode==='requiredRecord'?()=>control.required(row.missingNext?undefined:1,next):next];
    const result=row.mode==='field'?field():control.record(decoders,construct);
    phase='result';
    if(result===null)throw new ComponentCodecNullError();
    out.status='success';out.value=normalize(result);
  } catch(error) {
    if(isComponentCodecDataError(error)) {
      out.status='dataError';out.message=/** @type {Error} */(error).message;out.hasPartial=false;
      assert.throws(()=>control.map(()=>{throw error;},value=>{
        out.hasPartial=true;out.partial=normalize(value);return 1;
      }),isComponentCodecDataError);
    } else {
      assert.ok(error instanceof ComponentCodecNullError||hardErrors.has(/** @type {Error} */(error)),'硬错误必须保留原对象');
      out.status='hardException';out.phase=phase;
      out.exception=/** @type {Error&{javaClass:string}} */(error).javaClass;
      out.message=error instanceof ComponentCodecNullError?null:/** @type {Error} */(error).message;
    }
  }
  out.trace=trace;out.constructorCalls=constructorCalls;return out;
}
/** JavaOps必需字段的MapLike说明映射为本地字段缺失分类，保留所有消息的组合顺序。 @param {any} reference */
function expected(reference) {
  const value={...reference};
  if(value.status==='dataError')value.message=value.message.replace(/No key [yz] in MapLike\[\{[^}]*\}\]/g,'组件 CODEC 缺少必需字段。');
  return value;
}

test('54项官方严格Optional及默认投影核验完整值、partial、错误顺序、线序与构造次数',()=>{
  fixed('probes/StrictOptionalProbe.java');
  const stem='reference/strict-optional-java-1.21.1-';
  const sources=JSON.parse(fixed(stem+'sources.json'));
  const inputs=/** @type {Input[]} */(JSON.parse(fixed(stem+'inputs.json')));
  const rows=/** @type {any[]} */(fixed(stem+'results.jsonl').trimEnd().split('\n').map(row=>JSON.parse(row)));
  assert.equal(sources.minecraftVersion,'1.21.1');assert.equal(inputs.length,75);assert.equal(rows.length,75);
  assert.equal(new Set(inputs.map(row=>row.name)).size,75);
  let matched=0,lenient=0,rawNullRecord=0;
  for(let i=0;i<inputs.length;i++) {
    const input=inputs[i],reference=rows[i];assert.equal(input.name,reference.name);
    if(input.variant?.startsWith('lenient')){lenient++;continue;}
    if(input.name==='requiredRecord.partial.next.null'){rawNullRecord++;continue;}
    assert.deepEqual(run(input),expected(reference),input.name);matched++;
  }
  assert.deepEqual({matched,lenient,rawNullRecord},{matched:54,lenient:20,rawNullRecord:1});
});
