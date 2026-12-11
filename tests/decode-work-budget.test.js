import test from 'node:test';
import assert from 'node:assert/strict';
import { createDecodeWorkBudget,DecodeWorkBudgetError,decodeWorkStepLimit,requireDecodeWorkBudget } from '../src/contracts/decode-work-budget.js';
import { snapshotNbtData } from '../src/contracts/nbt-data.js';

/** @param {()=>unknown} operation @param {string} code */
function failure(operation,code) {
  assert.throws(operation,error=>error instanceof DecodeWorkBudgetError&&error.code===code);
}

test('工作预算严格签发且无重置，预检不扣费、操作失败保留已执行累计值',()=>{
  const work=createDecodeWorkBudget(3);
  assert.equal(requireDecodeWorkBudget(work),work);assert.ok(Object.isFrozen(work));
  work.requireRemaining(3);assert.equal(work.usage(),0);
  work.step();work.requireRemaining(2);assert.equal(work.usage(),1);
  failure(()=>work.requireRemaining(3),'decodeStepLimit');assert.equal(work.usage(),1);
  failure(()=>work.step(3),'decodeStepLimit');assert.equal(work.usage(),1);
  for(const value of [-1,NaN,Infinity,1.5,Number.MAX_SAFE_INTEGER+1,'1',undefined]) {
    failure(()=>work.requireRemaining(/** @type {any} */(value)),'invalidDecodeWorkCharge');
  }
  for(const value of [-1,NaN,Infinity,1.5,decodeWorkStepLimit+1,'1',null]) {
    failure(()=>createDecodeWorkBudget(/** @type {any} */(value)),'invalidDecodeWorkLimit');
  }
  work.step(2);work.step(0);assert.equal(work.usage(),3);assert.equal(work.remaining(),0);
  failure(()=>work.step(),'decodeStepLimit');
  assert.equal(createDecodeWorkBudget().maxSteps,decodeWorkStepLimit);
});

test('快照预算拒绝外来方法、复制端口与合法签发端口的代理，不执行陷阱',()=>{
  const work=createDecodeWorkBudget();
  let calls=0;const trap=()=>{calls++;throw new Error('不得读取');};
  const getter=Object.defineProperty({},'step',{get:trap});
  const proxy=new Proxy(work,{get:trap,ownKeys:trap,getPrototypeOf:trap});
  const revoked=Proxy.revocable(work,{});revoked.revoke();
  for(const value of [getter,proxy,revoked.proxy,{...work},{step:trap},null,1]) {
    failure(()=>requireDecodeWorkBudget(value),'invalidDecodeWorkBudget');
    failure(()=>snapshotNbtData({type:'compound',value:{}},{},value),'invalidDecodeWorkBudget');
  }
  assert.equal(calls,0);assert.equal(work.usage(),0);
});

test('独立NBT入口沿同一个签发工作预算累计失败，零预算不进入源对象',()=>{
  const work=createDecodeWorkBudget(12);
  const source={type:'int',value:'bad'};
  assert.throws(()=>snapshotNbtData(source,{rootTypes:['int']},work),
    /** @param {any} error */error=>error.code==='invalidNbtTag');
  assert.equal(work.usage(),12);
  failure(()=>snapshotNbtData(source,{rootTypes:['int']},work),'decodeStepLimit');
  const zero=createDecodeWorkBudget(0);
  const proxy=new Proxy({},{get(){throw new Error('不得读取');}});
  failure(()=>snapshotNbtData(proxy,{},zero),'decodeStepLimit');
  assert.equal(zero.usage(),0);
});
