import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { parseComponentJson } from '../src/adapters/minecraft/componentJson.js';
import { readComponentSnbtValue } from '../src/adapters/minecraft/componentSnbt.js';
import { createWireCursor } from '../src/adapters/minecraft/wireCursor.js';
import { readWireNbt } from '../src/adapters/minecraft/wireNbt.js';
import { createComponentDomainOps } from '../src/adapters/minecraft/componentDomainOps.js';
import { createComponentDecodeBudget } from '../src/adapters/minecraft/componentDecodeBudget.js';
import { isComponentCodecDataError } from '../src/adapters/minecraft/componentCodecControl.js';
import { decodeComponentDomain,requireComponentDomain,componentDomainCollapsedText } from '../src/adapters/minecraft/componentDomain.js';
import { formatComponentNumber } from '../src/adapters/minecraft/componentNumberText.js';
import { snapshot as styleSnapshot } from './helpers/componentStyleReference.js';

/** @typedef {{name:string,mode:'json'|'nbt'|'wire',input:string}} Input */
const artifacts=['probes/ComponentDomainProbe.java','probes/StyleEventsProbe.java','probes/ComponentTextProbe.java','reference/component-domain-java-1.21.1-inputs.json','reference/component-domain-java-1.21.1-results.jsonl','reference/component-domain-java-1.21.1-sources.json'];
/** @param {string} relative */
function fixed(relative) {
  const bytes=fs.readFileSync(new URL('../research/protocol/'+relative,import.meta.url));
  const text=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);
  assert.ok(text.endsWith('\n')&&!text.includes('\r'));return text;
}
/** @param {Input} input @param {ReturnType<typeof createComponentDecodeBudget>} budget */
function domain(input,budget) {
  if(input.mode==='json')return createComponentDomainOps('json',parseComponentJson(input.input,budget),budget);
  let source;
  if(input.mode==='nbt') {const parsed=readComponentSnbtValue(input.input,budget);assert.equal(input.input.slice(parsed.cursor).trim(),'');source=parsed.tag;}
  else {const cursor=createWireCursor(Buffer.from(input.input,'hex'));source=readWireNbt(cursor,{materialize:true});cursor.expectEnd();}
  return createComponentDomainOps('nbt',source,budget);
}
/** @param {unknown} value @param {any} expected @param {ReturnType<typeof createComponentDecodeBudget>} budget @param {string} name */
function componentSnapshot(value,expected,budget,name) {
  const actual=requireComponentDomain(value,budget);
  assert.ok(Object.isFrozen(actual),name);assert.ok(Object.isFrozen(actual.contents),name);assert.ok(Object.isFrozen(actual.siblings),name);
  assert.deepEqual(Object.keys(actual),['contents','style','siblings'],name);
  assert.equal(componentDomainCollapsedText(actual,budget),expected.collapsedText,name);styleSnapshot(actual.style,expected.style,budget,name);
  const content=actual.contents,reference=expected.contents;
  assert.deepEqual(Object.keys(content).sort(),Object.keys(reference).sort(),name);assert.equal(content.type,reference.type,name);
  for(const [key,entry] of Object.entries(content)) {
    if(key==='separator') {
      if(entry===null)assert.equal(reference.separator,null,name);else componentSnapshot(entry,reference.separator,budget,name);
    } else if(key==='with') {
      assert.ok(Object.isFrozen(entry),name);const parameters=/** @type {readonly any[]} */(entry);
      assert.equal(parameters.length,reference.with.length,name);
      parameters.forEach((parameter,index)=>{
        const ref=reference.with[index];
        if(Object.hasOwn(parameter,'contents')){componentSnapshot(parameter,ref,budget,name);return;}
        assert.ok(Object.isFrozen(parameter),name);assert.equal(parameter.type,ref.type,name);
        if(parameter.type==='string'||parameter.type==='boolean')assert.equal(parameter.value,ref.value,name);
        else {
          assert.equal(formatComponentNumber(parameter.type,parameter.value,budget),ref.value,name);
          if(ref.bits!==undefined&&!Number.isNaN(parameter.value)) {
            const bytes=Buffer.alloc(parameter.type==='float'?4:8);
            if(parameter.type==='float')bytes.writeFloatBE(parameter.value);else bytes.writeDoubleBE(parameter.value);
            assert.equal(bytes.toString('hex'),ref.bits,name);
          }
        }
      });
    } else if(key==='source') {
      const source=/** @type {import('../src/adapters/minecraft/componentDomain.js').DataSource} */(entry),ref=reference.source;
      assert.ok(Object.isFrozen(source),name);assert.deepEqual(Object.keys(source).sort(),Object.keys(ref).sort(),name);
      for(const [field,part] of Object.entries(source))assert.deepEqual(field.startsWith('compiled')?part!==null:part,ref[field],name);
    } else if(key.startsWith('compiled')) {
      assert.equal(entry!==null,reference[key],name);if(entry!==null)assert.ok(Object.isFrozen(entry),name);
    } else assert.deepEqual(entry,reference[key],name);
  }
  assert.equal(actual.siblings.length,expected.siblings.length,name);
  actual.siblings.forEach((sibling,index)=>componentSnapshot(sibling,expected.siblings[index],budget,name));
}

test('337项官方Component内容核验完整字段、递归形态、参数宽度、真实partial和硬异常',()=>{
  const files=new Map(artifacts.map(path=>[path,fixed(path)]));
  const base='reference/component-domain-java-1.21.1-',sources=JSON.parse(/** @type {string} */(files.get(base+'sources.json')));
  const inputs=/** @type {Input[]} */(JSON.parse(/** @type {string} */(files.get(base+'inputs.json'))));
  const refs=/** @type {any[]} */(/** @type {string} */(files.get(base+'results.jsonl')).trimEnd().split('\n').map(row=>JSON.parse(row)));
  assert.equal(sources.minecraftVersion,'1.21.1');assert.equal(sources.scope.caseCount,337);
  assert.equal(inputs.length,337);assert.equal(refs.length,337);
  const count={success:0,dataError:0,hardException:0,partial:0};
  for(let index=0;index<inputs.length;index++) {
    const input=inputs[index],reference=refs[index];assert.equal(input.name,reference.name);assert.equal(reference.inputStatus,'success',input.name);
    const budget=createComponentDecodeBudget(),ops=domain(input,budget);
    /** @type {unknown} */let partial;
    let mapped=false;
    if(reference.decodeStatus==='success') {componentSnapshot(decodeComponentDomain(ops,ops.root),reference.domain,budget,input.name);count.success++;}
    else {
      /** @type {unknown} */let actualError;
      try{ops.control.map(()=>decodeComponentDomain(ops,ops.root),value=>{mapped=true;partial=value;return value;});}catch(error){actualError=error;}
      assert.ok(actualError,input.name);
      if(reference.decodeStatus==='dataError') {
        assert.ok(isComponentCodecDataError(actualError),input.name);assert.equal(mapped,reference.hasPartial,input.name);count.dataError++;
        if(mapped){componentSnapshot(partial,reference.partialDomain,budget,input.name);count.partial++;}
      } else {
        assert.equal(reference.decodeStatus,'hardException');assert.equal(isComponentCodecDataError(actualError),false,input.name);
        assert.equal(mapped,false,input.name);assert.equal(/** @type {any} */(actualError).javaClass,reference.exception,input.name);count.hardException++;
      }
    }
    assert.equal(budget.usage().depth,0,input.name);
  }
  assert.deepEqual(count,{success:242,dataError:84,hardException:11,partial:22});
});
