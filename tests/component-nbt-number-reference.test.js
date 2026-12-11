import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { createComponentNbtOps } from '../src/adapters/minecraft/componentNbtOps.js';

/** @param {string} type @param {string} input */
function inputNumber(type,input) {
  if(type==='long')return BigInt(input);
  if(type==='float')return Buffer.from(input,'hex').readFloatBE();
  if(type==='double')return Buffer.from(input,'hex').readDoubleBE();
  return Number(input);
}

/** @param {number} value @param {4|8} width */
function bits(value,width) {
  if(Number.isNaN(value))return width===4?'7fc00000':'7ff8000000000000';
  const bytes=Buffer.alloc(width);
  if(width===4)bytes.writeFloatBE(value);else bytes.writeDoubleBE(value);
  return bytes.toString('hex');
}

test('Java boxed Number 的308组独立参考值核验六种NBT数值与Boolean转换',()=>{
  const vectors=JSON.parse(readFileSync(new URL('./fixtures/component-nbt-number-values.json',import.meta.url),'utf8'));
  assert.equal(createHash('sha256').update(readFileSync(
    new URL('../research/protocol/probes/ComponentNumberProbe.java',import.meta.url))).digest('hex'),vectors.sourceSha256);
  assert.equal(vectors.cases.length,308);
  assert.deepEqual(Object.fromEntries(['byte','short','int','long','float','double'].map(
    type=>[type,vectors.cases.filter(/** @param {any} row */row=>row.type===type).length])),
    {byte:7,short:19,int:30,long:122,float:58,double:72});
  for(const vector of vectors.cases) {
    const ops=createComponentNbtOps({type:vector.type,value:inputNumber(vector.type,vector.input)});
    const label=vector.type+':'+vector.input;
    assert.equal(ops.readNumber(ops.root),ops.root,label);
    assert.equal(ops.numberToByte(ops.root),Number(vector.byte),label+' byte');
    assert.equal(ops.numberToShort(ops.root),Number(vector.short),label+' short');
    assert.equal(ops.numberToInt(ops.root),Number(vector.int),label+' int');
    assert.equal(ops.numberToLong(ops.root),BigInt(vector.long),label+' long');
    assert.equal(bits(ops.numberToFloat(ops.root),4),vector.float,label+' float');
    assert.equal(bits(ops.numberToDouble(ops.root),8),vector.double,label+' double');
    assert.equal(ops.readBoolean(ops.root),vector.boolean,label+' boolean');
  }
});

test('Long到Float直接舍入保留半值两侧，不能经Double再舍入',()=>{
  const midpoint=(1n<<62n)+(1n<<38n);
  const above=createComponentNbtOps({type:'long',value:midpoint+1n});
  const below=createComponentNbtOps({type:'long',value:midpoint-1n});
  const tie=createComponentNbtOps({type:'long',value:midpoint});
  assert.equal(above.numberToFloat(above.root),2**62+2**39);
  assert.equal(below.numberToFloat(below.root),2**62);
  assert.equal(tie.numberToFloat(tie.root),2**62);
  assert.equal(Math.fround(Number(midpoint+1n)),2**62);
  const negative=createComponentNbtOps({type:'long',value:-(midpoint+1n)});
  assert.equal(negative.numberToFloat(negative.root),-(2**62+2**39));
});
