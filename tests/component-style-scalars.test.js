import test from 'node:test';
import fs from 'node:fs';
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { parseComponentJson } from '../src/adapters/minecraft/componentJson.js';
import { readComponentSnbtValue } from '../src/adapters/minecraft/componentSnbt.js';
import { createWireCursor } from '../src/adapters/minecraft/wireCursor.js';
import { readWireNbt } from '../src/adapters/minecraft/wireNbt.js';
import { createComponentDecodeBudget } from '../src/adapters/minecraft/componentDecodeBudget.js';
import { createComponentDomainOps } from '../src/adapters/minecraft/componentDomainOps.js';
import { createComponentTextColorRgb,decodeComponentTextColor,serializeComponentTextColor,decodeComponentClickEvent } from '../src/adapters/minecraft/componentStyleScalars.js';
import { isComponentCodecDataError } from '../src/adapters/minecraft/componentCodecControl.js';

/** @typedef {{name:string,kind:'color'|'click'|'style',mode:'json'|'nbt'|'wire'|'direct',input:string}} Input */
/** @param {string} name */
function fixed(name) {
  const data=fs.readFileSync(new URL('../research/protocol/'+name,import.meta.url));
  const text=new TextDecoder('utf-8',{fatal:true}).decode(data);assert.ok(text.endsWith('\n')&&!text.includes('\r'));
  return text;
}
/** @param {string} text */
function units(text) {return Array.from({length:text.length},(_,i)=>text.charCodeAt(i));}
/** @param {string} value @param {any} reference */
function stringValue(value,reference) {
  assert.equal(value,reference.value);assert.deepEqual(units(value),reference.units);
}
/** @param {Input} input @param {ReturnType<typeof createComponentDecodeBudget>} budget */
function domain(input,budget) {
  let source;
  if(input.mode==='json')source=parseComponentJson(input.input,budget);
  else if(input.mode==='nbt') {
    const value=readComponentSnbtValue(input.input,budget);source=value.tag;assert.equal(input.input.slice(value.cursor).trim(),'');
  } else {
    assert.equal(input.mode,'wire');
    const cursor=createWireCursor(Buffer.from(input.input,'hex'));
    source=readWireNbt(cursor,{materialize:true});assert.equal(cursor.remaining,0);
  }
  return createComponentDomainOps(input.mode==='json'?'json':'nbt',source,budget);
}

test('266项官方颜色、点击解码与直接RGB保留完整叶领域、UTF16、序列化及无partial数据失败',()=>{
  fixed('probes/StyleEventsProbe.java');
  const base='reference/style-events-java-1.21.1-';
  const sources=JSON.parse(fixed(base+'sources.json'));
  const inputs=/** @type {Input[]} */(JSON.parse(fixed(base+'inputs.json')));
  const reference=/** @type {any[]} */(fixed(base+'results.jsonl').trimEnd().split('\n').map(row=>JSON.parse(row)));
  assert.equal(sources.minecraftVersion,'1.21.1');assert.equal(sources.scope.caseCount,398);
  assert.equal(inputs.length,398);assert.equal(reference.length,398);
  assert.equal(new Set(inputs.map(input=>input.name)).size,398);
  const count={color:0,click:0,success:0,dataError:0,style:0,directClick:0};
  for(let i=0;i<inputs.length;i++) {
    const input=inputs[i],ref=reference[i];
    assert.equal(ref.name,input.name);assert.equal(ref.kind,input.kind);assert.equal(ref.mode,input.mode);
    stringValue(input.input,ref.input);assert.equal(ref.inputStatus,'success');
    if(input.kind==='style'){count.style++;continue;}
    if(input.kind==='click'&&input.mode==='direct'){count.directClick++;continue;}
    count[input.kind]++;
    const budget=createComponentDecodeBudget();
    /** @type {any} */let actual;
    if(input.mode==='direct') {
      assert.equal(input.kind,'color');assert.equal(ref.constructionStatus,'success');
      actual=createComponentTextColorRgb(Number(input.input),budget);
    } else {
      const ops=domain(input,budget);
      const decode=()=>input.kind==='color'?decodeComponentTextColor(ops,ops.root):decodeComponentClickEvent(ops,ops.root);
      if(ref.decodeStatus==='dataError') {
        assert.equal(ref.hasPartial,false,input.name);let mapped=0;
        assert.throws(()=>ops.control.map(decode,value=>{mapped++;return value;}),isComponentCodecDataError,input.name);
        assert.equal(mapped,0,input.name);count.dataError++;continue;
      }
      assert.equal(ref.decodeStatus,'success',input.name);actual=decode();
    }
    assert.ok(Object.isFrozen(actual),input.name);count.success++;
    if(input.kind==='color') {
      assert.deepEqual(actual,{value:ref.domain.rgb,name:ref.domain.name?.value??null},input.name);
      assert.equal(actual.value.toString(16).padStart(8,'0'),ref.domain.bits,input.name);
      if(actual.name!==null)stringValue(actual.name,ref.domain.name);
      const serialized=serializeComponentTextColor(actual,budget);stringValue(serialized,ref.domain.serialized);
      assert.equal(ref.encodeJson.status,'success');assert.equal(serialized,ref.encodeJson.json);
      assert.equal(ref.encodeNbt.status,'success');assert.equal(ref.encodeNbt.nbt.tags.length,1);
      assert.equal(ref.encodeNbt.nbt.tags[0].type,'string');stringValue(serialized,ref.encodeNbt.nbt.tags[0].string);
    } else {
      assert.deepEqual(actual,{action:ref.domain.action.name.value,value:ref.domain.value.value},input.name);
      assert.equal(ref.domain.action.allowedFromServer,true,input.name);
      stringValue(actual.action,ref.domain.action.name);stringValue(actual.value,ref.domain.value);
    }
  }
  assert.deepEqual(count,{color:165,click:101,success:101,dataError:165,style:126,directClick:6});
});
