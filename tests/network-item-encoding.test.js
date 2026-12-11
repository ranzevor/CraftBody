import test from 'node:test';
import assert from 'node:assert/strict';
import { createNetworkItemEncoding, isNetworkItemWriteReference, requireNetworkItemWriter } from '../src/adapters/minecraft/networkItemEncoding.js';
import { createComponentDecodeBudget, isComponentDecodeBudgetError } from '../src/adapters/minecraft/componentDecodeBudget.js';
import { createWireWriter } from '../src/adapters/minecraft/wireWriter.js';

const scope=Object.freeze({sessionRef:'item-writer',epoch:1,configurationEpoch:1,dimensionEpoch:1,entityRevision:1});
/** @param {ReturnType<typeof createNetworkItemEncoding>['writer']} port @param {object} value */
function bytes(port,value) {const writer=createWireWriter();port.write(value,writer);return writer.finish();}

test('受控物品引用保留原组件尾部，仅重写数量VarInt',()=>{
  const encoder=createNetworkItemEncoding({isCurrent:()=>true}),budget=createComponentDecodeBudget();
  const original=Buffer.from([2,1,0,0]),source=encoder.capture(original,budget,scope);
  original[1]=4;
  const value=encoder.reference(source,99);assert.equal(isNetworkItemWriteReference(value),true);
  assert.equal(encoder.writer.preserve(value),value);assert.equal(encoder.writer.count(value),99);
  assert.deepEqual(bytes(encoder.writer,value),Buffer.from([99,1,0,0]));
  assert.deepEqual(bytes(encoder.writer,encoder.reference(source,128)),Buffer.from([128,1,1,0,0]));
  assert.deepEqual(bytes(encoder.writer,encoder.reference(source,0)),Buffer.from([0]));
});

test('来源连接、复制引用、失效范围与数量边界分别拒绝',()=>{
  let current=true;const encoder=createNetworkItemEncoding({isCurrent:()=>current}),other=createNetworkItemEncoding({isCurrent:()=>true});
  const source=encoder.capture(Buffer.from([1,1,0,0]),createComponentDecodeBudget(),scope),value=encoder.reference(source,1);
  assert.throws(()=>bytes(other.writer,value),TypeError);assert.throws(()=>bytes(encoder.writer,{...value}),TypeError);
  assert.throws(()=>requireNetworkItemWriter({...encoder.writer}),TypeError);
  assert.throws(()=>encoder.reference(source,-1),TypeError);assert.throws(()=>encoder.reference(source,2147483648),TypeError);
  current=false;assert.throws(()=>bytes(encoder.writer,value),TypeError);assert.throws(()=>encoder.reference(source,1),TypeError);
});

test('捕获的字节占用原累计预算，不接受空Slot',()=>{
  const encoder=createNetworkItemEncoding({isCurrent:()=>true});
  assert.throws(()=>encoder.capture(Buffer.from([1,1,0,0]),createComponentDecodeBudget({maxTextBytes:2}),scope),isComponentDecodeBudgetError);
  assert.throws(()=>encoder.capture(Buffer.from([0,1,0,0]),createComponentDecodeBudget(),scope),TypeError);
});
