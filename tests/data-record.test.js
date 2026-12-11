import test from 'node:test';
import assert from 'node:assert/strict';
import { DataRecordError, readDataRecord } from '../src/contracts/data-record.js';

test('共同记录读取自有数据字段，支持null原型和不可枚举字段',()=>{
  const nested={value:1},input=Object.create(null);
  Object.defineProperty(input,'first',{value:nested});Object.defineProperty(input,'second',{value:2,enumerable:true});
  const output=readDataRecord(input,['second','first']);
  assert.deepEqual(Object.keys(output),['second','first']);assert.equal(output.first,nested);assert.equal(output.second,2);
  assert.equal(Object.getPrototypeOf(output),Object.prototype);
});

test('共同记录拒绝异常原型、字段集合、Proxy及访问器，不执行隐藏读取',()=>{
  let reads=0;
  const get=()=>{reads++;throw new Error('隐藏读取不应执行');};
  const proxy=new Proxy({value:1},{get,ownKeys:get,getPrototypeOf:get,getOwnPropertyDescriptor:get});
  const revoked=Proxy.revocable({value:1},{});revoked.revoke();
  const accessor=Object.defineProperty({},'value',{get,enumerable:true});
  const symbol=Object.assign({value:1},{[Symbol('extra')]:2});
  const hidden=Object.defineProperty({value:1},'extra',{value:2});
  const inherited=Object.create({value:1}),extra={value:1,extra:2};
  for(const input of [null,[],new Map(),new Date(),proxy,revoked.proxy,accessor,symbol,hidden,inherited,extra,{}]) {
    assert.throws(()=>readDataRecord(input,['value']),DataRecordError);assert.equal(reads,0);
  }
  assert.deepEqual(readDataRecord({value:1},['value']),{value:1});
});
