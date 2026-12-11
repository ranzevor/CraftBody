import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { parseComponentJson } from '../src/adapters/minecraft/componentJson.js';
import { readComponentSnbtValue } from '../src/adapters/minecraft/componentSnbt.js';
import { createComponentDomainOps } from '../src/adapters/minecraft/componentDomainOps.js';
import { decodeComponentDomainUuid } from '../src/adapters/minecraft/componentUuid.js';
import { createComponentDecodeBudget } from '../src/adapters/minecraft/componentDecodeBudget.js';
import { createComponentCodecControl,ComponentCodecDataError,isComponentCodecDataError } from '../src/adapters/minecraft/componentCodecControl.js';
import { createWireCursor } from '../src/adapters/minecraft/wireCursor.js';
import { readWireNbt } from '../src/adapters/minecraft/wireNbt.js';

/** @typedef {{name:string,mode:'json'|'snbt'|'converted'|'wire'|'tracked'|'alternative',raw?:string,hex?:string,first?:string,second?:string}} Input */
/** @typedef {{status:string,value?:unknown,hasPartial?:boolean,partial?:unknown,message?:string,exception?:string,reason?:string,phase?:string}} Outcome */
/** @param {string} relative */
function fixed(relative) {
  const bytes=fs.readFileSync(new URL('../research/protocol/'+relative,import.meta.url));
  const text=new TextDecoder('utf-8',{fatal:true}).decode(bytes);
  assert.ok(text.endsWith('\n')&&!text.includes('\r'));return text;
}
/** @param {string} message @param {'json'|'nbt'} kind */
function mappedMessage(message,kind) {
  const prefix='Failed to parse either. First: ',separator='; Second: ';
  if(!message.startsWith(prefix))return message;
  const split=message.lastIndexOf(separator);assert.ok(split>=prefix.length);
  /** @param {string} part */
  function field(part) {
    if(part.startsWith('Not a json array: ')&&kind==='json')return 'JSON 字段需要列表。';
    if(part==='Not a list'&&kind==='nbt')return 'NBT 字段需要 ListTag 或 byte/int/long 数组。';
    if(part.startsWith('Some elements are not ints: '))return kind==='json'?'JSON 字段需要 Number。':'NBT 字段需要数值 Tag。';
    if(part==='Not a string'||part.startsWith('Not a string: '))return kind==='json'?'JSON 字段需要 String。':'NBT 字段需要 StringTag。';
    if(part.startsWith('Invalid UUID '))return 'UUID字符串无效。';
    return part;
  }
  return prefix+field(message.slice(prefix.length,split))+separator+field(message.slice(split+separator.length));
}
/** @param {Input} input @param {any} reference @param {ReturnType<typeof createComponentDecodeBudget>} budget */
function domain(input,reference,budget) {
  if(input.mode==='json')return createComponentDomainOps('json',parseComponentJson(/** @type {string} */(input.raw),budget),budget);
  if(input.mode==='snbt') {
    const text=/** @type {string} */(input.raw),parsed=readComponentSnbtValue(text,budget);
    assert.equal(text.slice(parsed.cursor).trim(),'');return createComponentDomainOps('nbt',parsed.tag,budget);
  }
  assert.ok(input.mode==='converted'||input.mode==='wire');
  const hex=input.mode==='wire'?input.hex:reference.sourceHex;assert.equal(typeof hex,'string');
  const cursor=createWireCursor(Buffer.from(/** @type {string} */(hex),'hex'));
  const source=readWireNbt(cursor,{materialize:true});cursor.expectEnd();
  return createComponentDomainOps('nbt',source,budget);
}
/** @param {unknown} value @param {any} reference @param {string} name */
function uuid(value,reference,name) {
  assert.equal(typeof value,'string',name);assert.equal(reference.kind,'uuid',name);
  assert.equal(value,reference.value,name);
  const text=/** @type {string} */(value);assert.match(text,/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/);
  const bits=BigInt('0x'+text.replace(/-/g,''));
  assert.equal(BigInt.asIntN(64,bits>>64n).toString(),reference.mostSignificantBits,name);
  assert.equal(BigInt.asIntN(64,bits).toString(),reference.leastSignificantBits,name);
}

test('246项官方UUID与EitherCodec对照保留128位完整值、partial、消息顺序、硬异常及trace',()=>{
  fixed('probes/DomainUuidProbe.java');
  const base='reference/domain-uuid-java-1.21.1-';
  const sources=JSON.parse(fixed(base+'sources.json'));
  const inputs=/** @type {Input[]} */(JSON.parse(fixed(base+'inputs.json')));
  const reference=/** @type {any[]} */(fixed(base+'results.jsonl').trimEnd().split('\n').map(row=>JSON.parse(row)));
  assert.equal(sources.minecraftVersion,'1.21.1');assert.equal(sources.scope.caseCount,271);
  assert.equal(inputs.length,271);assert.equal(reference.length,271);
  assert.equal(new Set(inputs.map(row=>row.name)).size,271);
  const counts={json:0,snbt:0,converted:0,wire:0,alternative:0,tracked:0,input:0};
  for(let index=0;index<inputs.length;index++) {
    const input=inputs[index],ref=reference[index];assert.equal(input.name,ref.name);
    if(input.mode==='tracked') {counts.tracked++;continue;}
    if(ref.phase==='input') {counts.input++;continue;}
    counts[input.mode]++;
    const budget=createComponentDecodeBudget();
    /** @type {string[]} */const trace=[];
    const control=createComponentCodecControl(budget);
    /** @type {()=>unknown} */let decode;
    if(input.mode==='alternative') {
      /** @param {string} mode @param {string} label @param {number} value */
      function child(mode,label,value) {
        return ()=>{
          trace.push(label+':'+mode);
          if(mode==='success')return value;
          if(mode==='partial')throw control.partialFailure(label+'-bad',value);
          if(mode==='error')throw new ComponentCodecDataError(label+'-bad');
          assert.equal(mode,'hard');
          throw Object.assign(new Error(label+'-hard'),{javaClass:'java.lang.IllegalStateException'});
        };
      }
      decode=()=>control.withAlternative(child(/** @type {string} */(input.first),'first',7),child(/** @type {string} */(input.second),'second',9));
    } else {
      const ops=domain(input,ref,budget);decode=()=>decodeComponentDomainUuid(ops,ops.root);
    }
    /** @type {unknown} */let partial;
    let hasPartial=false;
    /** @type {Outcome} */let observed;
    try {
      const value=control.map(decode,value=>{hasPartial=true;partial=value;return value;});
      observed={status:'success',value};
    } catch(error) {
      assert.ok(error instanceof Error,input.name);
      if(isComponentCodecDataError(error))observed={status:'dataError',hasPartial,partial,message:error.message};
      else {
        const hard=/** @type {Error & {javaClass?:string,reason?:string}} */(error);
        observed={status:'hardException',exception:hard.javaClass,reason:hard.reason,phase:'decode',message:hard.message};
      }
    }
    assert.equal(observed.status,ref.status,input.name);
    if(ref.status==='success') {
      if(input.mode==='alternative')assert.equal(observed.value,ref.value,input.name);
      else uuid(observed.value,ref.value,input.name);
    } else if(ref.status==='dataError') {
      assert.equal(observed.hasPartial,ref.hasPartial,input.name);
      assert.equal(observed.message,mappedMessage(ref.message,input.mode==='json'?'json':'nbt'),input.name);
      if(ref.hasPartial) {
        if(input.mode==='alternative')assert.equal(observed.partial,ref.partial,input.name);
        else uuid(observed.partial,ref.partial,input.name);
      } else assert.equal(observed.partial,undefined,input.name);
    } else {
      assert.equal(ref.status,'hardException',input.name);
      assert.equal(observed.exception,ref.exception,input.name);assert.equal(observed.phase,ref.phase,input.name);
      if(ref.exception==='java.lang.NumberFormatException') {
        assert.ok(['Too many nonzero exponent digits.','Exponent overflow.'].includes(ref.message),input.name);
        assert.equal(observed.reason,ref.message==='Too many nonzero exponent digits.'?'exponentDigits':'scaleOutOfRange',input.name);
      } else assert.equal(observed.message,ref.message,input.name);
    }
    assert.deepEqual(trace,ref.trace,input.name);assert.equal(budget.usage().depth,0,input.name);
  }
  assert.deepEqual(counts,{json:156,snbt:42,converted:3,wire:29,alternative:16,tracked:18,input:7});
});
