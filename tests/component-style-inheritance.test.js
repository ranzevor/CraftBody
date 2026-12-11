import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { parseComponentJson } from '../src/adapters/minecraft/componentJson.js';
import { createComponentDomainOps } from '../src/adapters/minecraft/componentDomainOps.js';
import { createComponentDecodeBudget } from '../src/adapters/minecraft/componentDecodeBudget.js';
import { isComponentCodecDataError } from '../src/adapters/minecraft/componentCodecControl.js';
import { decodeComponentStyle,applyComponentStyleTo,componentStyleEmpty } from '../src/adapters/minecraft/componentStyle.js';
import { decodeComponentDomain,inheritComponentDomainStyle,requireCompleteComponentDomain } from '../src/adapters/minecraft/componentDomain.js';
import { snapshot,mappedMessage } from './helpers/componentStyleReference.js';

/** @param {string} relative */
function fixed(relative) {
  const data=fs.readFileSync(new URL('../research/protocol/'+relative,import.meta.url));
  const text=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(data);assert.ok(text.endsWith('\n')&&!text.includes('\r'));return text;
}
/** @param {string} text @param {ReturnType<typeof createComponentDecodeBudget>} budget @param {any} reference @param {string} name */
function read(text,budget,reference,name) {
  const ops=createComponentDomainOps('json',parseComponentJson(text,budget),budget);
  /** @type {import('../src/adapters/minecraft/componentStyle.js').ComponentStyle|undefined} */let value;
  if(reference.status==='success') {
    value=decodeComponentStyle(ops,ops.root);snapshot(value,reference.domain,budget,name);
  } else {
    assert.equal(reference.status,'dataError',name);assert.equal(reference.hasPartial,true,name);
    assert.throws(()=>ops.control.map(()=>decodeComponentStyle(ops,ops.root),partial=>{value=partial;return partial;}),error=>{
      assert.ok(isComponentCodecDataError(error),name);
      assert.equal(/** @type {Error} */(error).message,mappedMessage(reference.message,'json'),name);return true;
    });
    snapshot(value,reference.partialDomain,budget,name);
  }
  assert.ok(value);return value;
}

test('167项官方Style继承比较完整字段、partial、EMPTY及父子结果的真实对象复用',()=>{
  fixed('probes/StyleInheritanceProbe.java');
  fixed('probes/StyleEventsProbe.java');
  const base='reference/style-inheritance-java-1.21.1-';
  const sources=JSON.parse(fixed(base+'sources.json'));
  const inputs=/** @type {{name:string,child:string,parent:string,sameParent?:boolean}[]} */(JSON.parse(
    fixed(base+'inputs.json')));
  const reference=/** @type {any[]} */(fixed(base+'results.jsonl')
    .trimEnd().split('\n').map(row=>JSON.parse(row)));
  assert.equal(sources.minecraftVersion,'1.21.1');assert.equal(sources.scope.caseCount,167);
  assert.equal(inputs.length,167);assert.equal(reference.length,167);assert.equal(new Set(inputs.map(row=>row.name)).size,167);
  let childErrors=0,parentErrors=0;
  for(let index=0;index<inputs.length;index++) {
    const input=inputs[index],ref=reference[index];assert.equal(input.name,ref.name);
    const budget=createComponentDecodeBudget(),child=read(input.child,budget,ref.child,input.name);
    const parent=input.sameParent?child:read(input.parent,budget,ref.parent,input.name);
    if(input.sameParent)assert.deepEqual(ref.parent,ref.child,input.name);
    if(ref.child.status==='dataError')childErrors++;if(ref.parent.status==='dataError')parentErrors++;
    assert.equal(ref.mergeStatus,'success',input.name);
    const merged=applyComponentStyleTo(child,parent,budget);snapshot(merged,ref.merged,budget,input.name);
    assert.equal(child===parent,ref.childIsParent,input.name);
    assert.equal(merged===child,ref.resultIsChild,input.name);assert.equal(merged===parent,ref.resultIsParent,input.name);
    assert.equal(child===componentStyleEmpty(budget),ref.childIsEmpty,input.name);
    assert.equal(parent===componentStyleEmpty(budget),ref.parentIsEmpty,input.name);
    assert.equal(budget.usage().depth,0,input.name);
  }
  assert.equal(childErrors,17);assert.equal(parentErrors,14);
});

test('完整Component样式继承保留显式字段并拒绝外来来源',()=>{
  const budget=createComponentDecodeBudget();
  const textOps=createComponentDomainOps('json',parseComponentJson('{"text":"content","italic":false}',budget),budget);
  const value=decodeComponentDomain(textOps,textOps.root);
  const styleOps=createComponentDomainOps('json',parseComponentJson('{"color":"dark_purple","italic":true}',budget),budget);
  const style=decodeComponentStyle(styleOps,styleOps.root);
  const inherited=inheritComponentDomainStyle(value,style,budget);
  assert.equal(requireCompleteComponentDomain(inherited),inherited);
  assert.equal(inherited.contents,value.contents);
  assert.equal(inherited.siblings,value.siblings);
  assert.equal(inherited.style.italic,false);
  assert.equal(inherited.style.color?.name,'dark_purple');
  assert.throws(()=>inheritComponentDomainStyle({...value},style,budget));
  assert.throws(()=>inheritComponentDomainStyle(value,{...style},budget));
  assert.throws(()=>inheritComponentDomainStyle(value,style,createComponentDecodeBudget()));
});
