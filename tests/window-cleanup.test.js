import test from 'node:test';
import assert from 'node:assert/strict';
import { createWindowCleanup } from '../src/bootstrap/windowCleanup.js';
import { createActionResult, settleActionResult } from '../src/contracts/action-result.js';
import { windowCloseResult } from '../src/inventory/windowClosing.js';
import { FakeClock } from './helpers/fakeClock.js';

/** @typedef {import('../src/contracts/kernel.js').ActionContext} Context */
/** @typedef {import('../src/contracts/kernel.js').CleanupContext} Cleanup */
/** @typedef {import('../src/contracts/operation.js').OperationCleanupResult} Summary */
/** @typedef {Parameters<typeof createWindowCleanup>[0]} Ports */
const confirmed=Object.freeze(/** @type {const} */({status:'settled',unknownEffects:[],confirmedChanges:[],issues:[],releasedResources:[]}));

function fixture(){
  const clock=new FakeClock(),signal=AbortSignal.abort();
  /** @type {Context} */
  const context={operationRef:'work',sessionRef:'A',clock,signal,epoch:1,dimensionEpoch:2,executionGeneration:1,
    contextRef:'work-ctx',parentContextRef:null,authorizationScope:{botRef:'A',permissions:['window','hand']},
    deadlineMonoMs:300,operationDeadlineMonoMs:300};
  const cleanup={...context,signal:new AbortController().signal,cleanupDeadlineMonoMs:500};
  let source=/** @type {ReturnType<Ports['current']>} */({ref:'first',expires:null,closing:false});
  /** @type {string[]} */const closed=[];
  /** @type {string[]} */const owners=[];
  /** @type {((cleanup:Cleanup)=>Promise<void>)[]} */const releases=[];
  /** @type {Summary} */let summary=confirmed;
  let safe=true,manual=false,empty=true;
  const port=createWindowCleanup({current:()=>source,isClosing:()=>manual,emptyCursor:()=>empty,
    register:(_context,fn)=>{releases.push(fn);},
    settle:async owner=>{
      owners.push(owner.operationRef);
      for(const fn of releases.splice(0))await fn(cleanup);
      return summary;
    },
    safe:(_context,scope)=>safe&&scope===cleanup&&clock.nowMonoMs()<scope.cleanupDeadlineMonoMs,
    close:async (ref,scope)=>{
      assert.equal(scope,cleanup);closed.push(ref);source=null;
      return windowCloseResult('achieved',true,true,0,null);
    }});
  return {port,closed,owners,context,cleanup,clock,
    open:()=>port.opened(context,createActionResult('achieved',{windowRef:'first'})),
    project:()=>port.project(context,createActionResult('partial',{windowRef:'first',windowClosed:false,stage:'output_collected',reason:'workstationCleanupIncomplete'})),
    replace:()=>{if(source)source={...source};},unconfirmed:()=>{safe=false;},
    unknown:()=>{summary={...confirmed,unknownEffects:null};},manual:()=>{manual=true;},fillCursor:()=>{empty=false;}};
}

test('手动关窗等待已开始的恢复，未决回包不能当作释放完成',async()=>{
  const f=fixture();
  let resume=()=>{};
  const waiting=new Promise(/** @param {(value?:void)=>void} resolve */resolve=>{resume=resolve;});
  let ended=false;
  f.port.track(f.context,async scope=>{assert.equal(scope,f.cleanup);await waiting;ended=true;});
  const result=f.port.settleOwners();
  assert.equal(ended,false);
  assert.deepEqual(f.owners,['work']);
  resume();assert.equal(await result,true);assert.equal(ended,true);
  assert.equal(await f.port.settleOwners(),true);
  assert.deepEqual(f.owners,['work']);
  f.unknown();
  f.port.track(f.context,async()=>{});
  assert.equal(await f.port.settleOwners(),false);
});

test('自开窗口只在原事务确认并回收光标后关闭一次，终态保留自动关闭事实',async()=>{
  const f=fixture();
  f.open();
  const before=f.project();
  f.port.track(f.context,async cleanup=>{
    assert.equal(await f.port.settleOwners(cleanup.operationRef),true);
    await f.port.finish(f.context,cleanup);
  });
  assert.equal(await f.port.settleOwners(),true);
  await f.port.finish(f.context,f.cleanup);
  assert.deepEqual(f.closed,['first']);
  assert.deepEqual(f.owners,['work']);
  const result=settleActionResult(before,confirmed);
  assert.equal(result.outcome,'achieved');
  assert.deepEqual({.../** @type {object} */(result.data)},{windowRef:null,windowClosed:true,stage:'output_collected',reason:null});
});

test('余料冲突仅阻止本次工作站的自动关闭，旧操作和其他窗口不能阻止正常收尾',async()=>{
  for(const key of ['same','owner','ref']){
    const f=fixture();
    f.open();
    const action=createActionResult('partial',{reason:'remainderChanged',windowRef:'first',windowClosed:false});
    f.port.retain(key==='owner'?{...f.context}:f.context,key==='ref'?'other':'first');
    const before=f.port.project(f.context,action);
    await f.port.finish(f.context,f.cleanup);
    const value=settleActionResult(before,confirmed);
    assert.equal(value.outcome,'partial');
    assert.deepEqual(f.closed,key==='same'?[]:['first']);
    assert.equal(/** @type {any} */(value.data).windowRef,key==='same'?'first':null);
  }
});

for(const reason of ['notOwned','replaced','manual','cursor','alreadyTried','unknown','expired','wrongScope']){
  test('收尾不关闭他人窗口、不重复发送、无法确认时保留未知 '+reason,async()=>{
    const f=fixture();
    if(reason!=='notOwned')f.open();
    if(reason==='manual')f.manual();
    if(reason==='cursor')f.fillCursor();
    if(reason==='alreadyTried')f.port.closing(f.context,'first');
    if(reason==='replaced')f.replace();
    if(reason==='expired')f.clock.advanceTo(500);
    if(reason==='unknown')f.unconfirmed();
    const before=f.project();
    const result=f.port.finish(f.context,reason==='wrongScope'?{...f.cleanup,sessionRef:'B'}:f.cleanup);
    if(['wrongScope','expired','unknown'].includes(reason)){
      await assert.rejects(result);
      assert.equal(settleActionResult(before,confirmed).outcome,'unknown');
    }else{
      await result;
      assert.equal(settleActionResult(before,confirmed).outcome,'partial');
    }
    assert.deepEqual(f.closed,[]);
  });
}
