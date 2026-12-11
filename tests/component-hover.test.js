import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createComponentDecodeBudget } from '../src/adapters/minecraft/componentDecodeBudget.js';
import { parseComponentJson } from '../src/adapters/minecraft/componentJson.js';
import { readComponentSnbtValue } from '../src/adapters/minecraft/componentSnbt.js';
import { createWireCursor } from '../src/adapters/minecraft/wireCursor.js';
import { readWireNbt } from '../src/adapters/minecraft/wireNbt.js';
import { createComponentDomainOps } from '../src/adapters/minecraft/componentDomainOps.js';
import { decodeComponentHoverEvent } from '../src/adapters/minecraft/componentHover.js';
import { decodeComponentStyle } from '../src/adapters/minecraft/componentStyle.js';
import { decodeComponentDomain,createComponentLiteralDomain } from '../src/adapters/minecraft/componentDomain.js';
import { decodeFlatComponentDomain } from '../src/adapters/minecraft/componentFlat.js';
import { loadComponentLanguage } from '../src/adapters/minecraft/componentLanguage.js';
import { createComponentTextContext } from '../src/adapters/minecraft/componentText.js';
import { isComponentCodecDataError } from '../src/adapters/minecraft/componentCodecControl.js';
import { hover,style,component,messageSequence } from './helpers/componentHoverReference.js';

/** @typedef {{name:string,kind:'hover'|'style'|'component'|'flat',mode:'json'|'nbt'|'wire',input:string,language?:Record<string,unknown>,keybinds?:Record<string,string>}} Input */
/** @param {string} relative */
function fixed(relative) {
  const data=fs.readFileSync(new URL('../research/protocol/'+relative,import.meta.url));
  const text=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(data);
  assert.ok(text.endsWith('\n')&&!text.includes('\r'));return text;
}
/** @param {Input} row @param {ReturnType<typeof createComponentDecodeBudget>} budget */
function domain(row,budget) {
  if(row.mode==='json')return createComponentDomainOps('json',parseComponentJson(row.input,budget),budget);
  let source;
  if(row.mode==='nbt'){const parsed=readComponentSnbtValue(row.input,budget);assert.equal(row.input.slice(parsed.cursor).trim(),'');source=parsed.tag;}
  else {const cursor=createWireCursor(Buffer.from(row.input,'hex'));source=readWireNbt(cursor,{materialize:true});cursor.expectEnd();}
  return createComponentDomainOps('nbt',source,budget);
}

test('584项官方Hover对照核验递归字段、130种实体、真实partial、错误顺序及文本展开时点',()=>{
  fixed('probes/ComponentHoverProbe.java');
  fixed('probes/StyleEventsProbe.java');
  fixed('probes/ComponentTextProbe.java');
  fixed('probes/ComponentDomainProbe.java');
  const prefix='reference/component-hover-java-1.21.1-';
  const inputs=/** @type {Input[]} */(JSON.parse(fixed(prefix+'inputs.json')));
  const refs=/** @type {any[]} */(fixed(prefix+'results.jsonl').trimEnd().split('\n').map(line=>JSON.parse(line)));
  const sources=JSON.parse(fixed(prefix+'sources.json'));
  assert.equal(sources.minecraftVersion,'1.21.1');assert.equal(sources.scope.caseCount,584);
  assert.equal(inputs.length,584);assert.equal(refs.length,584);assert.equal(new Set(inputs.map(row=>row.name)).size,584);
  const counts={success:0,dataError:0,partial:0,wire:0,factory:0,supplier:0};
  for(let index=0;index<inputs.length;index++){
    const row=inputs[index],ref=refs[index];assert.equal(row.name,ref.name);assert.equal(ref.inputStatus,'success',row.name);
    const budget=createComponentDecodeBudget(),language=loadComponentLanguage(JSON.stringify(row.language??{}),budget);
    let factory=0,supplier=0;
    const textContext=row.keybinds?createComponentTextContext(language,name=>{
      factory++;return current=>{supplier++;return createComponentLiteralDomain(row.keybinds?.[name]??name,current);};
    }):createComponentTextContext(language),ops=domain(row,budget);
    const decode=()=>row.kind==='hover'?decodeComponentHoverEvent(ops,ops.root,textContext):row.kind==='style'?decodeComponentStyle(ops,ops.root,textContext):
      row.kind==='flat'?decodeFlatComponentDomain(ops,ops.root,32767,textContext):decodeComponentDomain(ops,ops.root,textContext);
    const snapshot=row.kind==='hover'?hover:row.kind==='style'?style:component;
    if(ref.decodeStatus==='success'){snapshot(decode(),ref.domain,budget,row.name);counts.success++;}
    else {
      assert.equal(ref.decodeStatus,'dataError',row.name);
      /** @type {unknown} */let error,partial;let mapped=false;
      try{ops.control.map(decode,value=>{mapped=true;partial=value;return value;});}catch(caught){error=caught;}
      assert.ok(isComponentCodecDataError(error),row.name);assert.equal(mapped,ref.hasPartial,row.name);
      assert.deepEqual(messageSequence(/** @type {Error} */(error).message),messageSequence(ref.message),row.name);
      if(mapped){snapshot(partial,ref.partialDomain,budget,row.name);counts.partial++;}counts.dataError++;
    }
    assert.equal(factory,ref.factoryCalls,row.name);assert.equal(supplier,ref.supplierCalls,row.name);assert.equal(budget.usage().depth,0,row.name);
    counts.factory+=factory;counts.supplier+=supplier;if(row.mode==='wire')counts.wire++;
  }
  assert.deepEqual(counts,{success:395,dataError:189,partial:52,wire:19,factory:2,supplier:2});
});
