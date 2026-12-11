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
import { decodeComponentStyle } from '../src/adapters/minecraft/componentStyle.js';

import { snapshot,mappedMessage } from './helpers/componentStyleReference.js';

/** @typedef {{name:string,kind:string,mode:string,input:string}} Input */
/** @param {string} relative */
function fixed(relative) {
  const data=fs.readFileSync(new URL('../research/protocol/'+relative,import.meta.url));
  const text=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(data);
  assert.ok(text.endsWith('\n')&&!text.includes('\r'));return text;
}
/** @param {Input} input @param {ReturnType<typeof createComponentDecodeBudget>} budget */
function domain(input,budget) {
  if(input.mode==='json')return createComponentDomainOps('json',parseComponentJson(input.input,budget),budget);
  let source;
  if(input.mode==='nbt') {
    const parsed=readComponentSnbtValue(input.input,budget);source=parsed.tag;assert.equal(input.input.slice(parsed.cursor).trim(),'');
  } else {
    assert.equal(input.mode,'wire');const cursor=createWireCursor(Buffer.from(input.input,'hex'));
    source=readWireNbt(cursor,{materialize:true});cursor.expectEnd();
  }
  return createComponentDomainOps('nbt',source,budget);
}

test('126项官方无Hover Style核验原始十字段、EMPTY、有效getter和真实partial',()=>{
  fixed('probes/StyleEventsProbe.java');
  const prefix='reference/style-events-java-1.21.1-';
  const sources=JSON.parse(fixed(prefix+'sources.json'));
  const inputs=/** @type {Input[]} */(JSON.parse(fixed(prefix+'inputs.json')));
  const rows=/** @type {any[]} */(fixed(prefix+'results.jsonl').trimEnd().split('\n').map(row=>JSON.parse(row)));
  assert.equal(sources.minecraftVersion,'1.21.1');assert.equal(sources.scope.caseCount,398);
  assert.equal(inputs.length,398);assert.equal(rows.length,398);
  const count={success:0,partial:0,noPartial:0};
  for(let index=0;index<inputs.length;index++) {
    const input=inputs[index],row=rows[index];assert.equal(input.name,row.name);
    if(input.kind!=='style')continue;
    assert.equal(row.inputStatus,'success');
    const budget=createComponentDecodeBudget(),ops=domain(input,budget);
    /** @type {unknown} */let partial;
    let mapped=false;
    if(row.decodeStatus==='success') {
      snapshot(decodeComponentStyle(ops,ops.root),row.domain,budget,input.name);count.success++;
    } else {
      assert.equal(row.decodeStatus,'dataError');
      assert.throws(()=>ops.control.map(()=>decodeComponentStyle(ops,ops.root),value=>{mapped=true;partial=value;return value;}),error=>{
        assert.ok(isComponentCodecDataError(error),input.name);
        assert.equal(/** @type {Error} */(error).message,mappedMessage(row.decodeError.value,input.mode),input.name);return true;
      });
      assert.equal(mapped,row.hasPartial,input.name);
      if(row.hasPartial) {snapshot(partial,row.partialDomain,budget,input.name);count.partial++;}
      else {assert.equal(partial,undefined,input.name);count.noPartial++;}
    }
    assert.equal(budget.usage().depth,0,input.name);
  }
  assert.deepEqual(count,{success:74,partial:45,noPartial:7});
});
