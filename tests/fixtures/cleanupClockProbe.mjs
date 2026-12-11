import assert from 'node:assert/strict';
import {createResourceScope} from '../../src/sessions/resourceScope.js';
import {createContextFactory} from '../../src/application/actionContext.js';
import {createOperationScope} from '../../src/application/operationScope.js';
import {createActionQueue} from '../../src/scheduler/actionQueue.js';
import {FakeClock} from '../helpers/fakeClock.js';

const mode=process.argv[2],clock=new FakeClock();
const fault=mode.endsWith('nan')?()=>NaN:()=>{throw Error('private-clock-detail');};
async function bounded(promise){
 let timer;try{return await Promise.race([promise,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('cleanup did not finish')),100);})]);}
 finally{clearTimeout(timer);}
}
if(mode.startsWith('resource-completion')){
 const scope=createResourceScope({clock}),owner={};const ref=scope.register(owner,()=>{clock.nowMonoMs=fault;});
 const promise=scope.settle(owner,{deadlineMonoMs:100}),result=await bounded(promise);
 assert.equal(result.status,'failed');assert.ok(result.issues.some(issue=>issue.code==='cleanupClockFailed'));
 assert.deepEqual(result.released,[]);assert.deepEqual(result.pending,[ref]);assert.equal(scope.settle(owner),promise);
 await bounded(scope.dispose({deadlineMonoMs:100}));
}else{
 let isolated=false;
 const snapshot={sessionRef:'clock',epoch:1,dimensionEpoch:1,executionGeneration:1,state:'ready',gameVersion:'1.21.1',dimensionRef:'minecraft:overworld',isolated:false};
 const contexts=createContextFactory({sessionRef:'clock',botRef:'A',clock,getSnapshot:()=>({...snapshot,isolated}),permissions:['motion'],cleanupTimeoutMs:100,advanceExecution:()=>{},settleExecution:async()=>true,isolate:()=>{isolated=true;}});
 const operations=createOperationScope({contexts,clock,settleEffects:()=>({confirmedChanges:[],unknownEffects:[]}),isolate:()=>{isolated=true;}});
 const scope={botRef:'A',permissions:['motion']};
 if(mode.startsWith('operation-begin')){
  const root=operations.begin(scope,1000);let released=0;operations.register(root,()=>{released++;});clock.nowMonoMs=fault;
  const promise=operations.settle(root),result=await bounded(promise);
  assert.equal(result.status,'isolated');assert.ok(result.issues.some(issue=>issue.code==='cleanupClockFailed'));assert.equal(released,0);assert.equal(operations.settle(root),promise);
  await bounded(operations.dispose());assert.equal(isolated,true);
 }else{
  const queue=createActionQueue({clock,contexts,operations:{...operations,settle:async root=>{const result=await operations.settle(root);clock.nowMonoMs=fault;return result;}},maxQueued:3,maxRetained:6,defaultTimeoutMs:1000,isolate:()=>{isolated=true;}});
  const fingerprint='a'.repeat(64),first=queue.enqueue({requestRef:'first',fingerprint,scope,execute:()=>true}),second=queue.enqueue({requestRef:'second',fingerprint,scope,execute:()=>true});
  const result=await bounded(first.done),other=await bounded(second.done);
  assert.equal(result.status,'isolated');assert.equal(result.errorCode,'invalidClock');assert.equal(result.finishedMonoMs,null);
  assert.equal(other.status,'isolated');assert.equal(other.errorCode,'invalidClock');assert.equal(other.finishedMonoMs,null);
  const closing=queue.dispose();assert.equal(queue.dispose(),closing);await bounded(closing);assert.equal(isolated,true);
  await bounded(operations.dispose());
 }
}
process.stdout.write(JSON.stringify({mode,passed:true})+'\n');
