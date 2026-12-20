import test from 'node:test';
import assert from 'node:assert/strict';
import { createActionResult, settleActionResult } from '../src/contracts/action-result.js';
import { withRedstoneHand } from '../src/bootstrap/redstoneHand.js';
import { FakeClock } from './helpers/fakeClock.js';

const target={x:8,y:17,z:10};
const input={...target,operation:/** @type {const} */('toggle')};
const hit={position:target,block:'minecraft:lever',operation:'toggle',before:false,after:true,reason:null,
  sentToServer:true,confirmedInteractions:1,completedPulses:0,restored:null,handStatus:'unchanged',hand:'main',face:'up'};

function fixture(){
  const clock=new FakeClock(),controller=new AbortController(),scope={};
  const context=/** @type {any} */({clock,signal:controller.signal,deadlineMonoMs:500});
  const empty={kind:'empty'};
  const slots=Array(46).fill(empty);
  slots[36]={kind:'resolved',value:{id:'minecraft:dirt',count:2,components:[]}};
  const snapshot={scope,windowId:0,generation:1,stateId:3,lastFullSequence:5,cursor:empty,slots};
  let selection={scope,selected:0,source:'server'},executions=0;
  const selected=/** @type {number[]} */([]);
  const ports={
    snapshot:()=>snapshot,selection:()=>selection,need:()=>7,available:()=>true,
    selectHotbar:async(/** @type {number} */ index,/** @type {any} */ ctx,/** @type {()=>boolean} */ allowed)=>{
      assert.equal(ctx,context);assert.ok(allowed());
      selected.push(index);selection={...selection,selected:index};
      return {status:'selected'};
    },
    changeEquipment:async()=>assert.fail('可用快捷栏时不应移动物品'),
    execute:async()=>{executions++;return createActionResult('achieved',hit);}
  };
  const run=async()=>{
    const value=await withRedstoneHand(input,context,/** @type {any} */(ports));
    return /** @type {any} */(settleActionResult(value,/** @type {any} */({status:'settled',unknownEffects:[]})));
  };
  return {run,ports,snapshot,controller,clock,selected,get executions(){return executions;}};
}

test('机关无需操作时不换手，需要操作时只借用空快捷栏并复核原手',async()=>{
  const f=fixture();
  f.ports.need=()=>/** @type {any} */(null);
  f.ports.execute=async()=>createActionResult('achieved',{...hit,operation:'set_state',before:true,
    hand:null,face:null,sentToServer:false,confirmedInteractions:0});
  assert.equal((await f.run()).data.handStatus,'unchanged');assert.deepEqual(f.selected,[]);
  const g=fixture();
  const op=await g.run();
  assert.equal(op.outcome,'achieved');assert.equal(op.data.handStatus,'restored');
  assert.equal(g.executions,1);assert.deepEqual(g.selected,[1,0]);
});

test('换手后原机关改变，拒绝旧目标并归还选槽',async()=>{
  const f=fixture();
  f.ports.need=()=>f.selected.length?8:7;
  const op=await f.run();
  assert.equal(op.outcome,'unmet');assert.equal(op.data.reason,'targetChanged');
  assert.equal(op.data.sentToServer,false);assert.equal(op.data.handStatus,'restored');
  assert.deepEqual(f.selected,[1,0]);assert.equal(f.executions,0);
});

test('机关切换已确认而原物品改变或还手被拒，保留机关变化和装备未恢复事实',async()=>{
  for(const changed of [true,false]){
    const f=fixture(),select=f.ports.selectHotbar;
    f.ports.execute=async()=>{
      if(changed)f.snapshot.slots[36]={kind:'resolved',value:{id:'minecraft:dirt',count:1,components:[]}};
      return createActionResult('achieved',hit);
    };
    f.ports.selectHotbar=async(index,ctx,allowed)=>index?select(index,ctx,allowed):{status:'rejected'};
    const op=await f.run();
    assert.equal(op.outcome,changed?'unknown':'partial');
    assert.equal(op.data.handStatus,changed?'unknown':'changed');
    assert.equal(op.data.reason,'handChanged');assert.equal(op.data.after,true);assert.equal(op.data.confirmedInteractions,1);
    assert.deepEqual(f.selected,[1]);
  }
});

test('最后一击已确认但父期限恰好到期，未还手不能声称全部完成',async()=>{
  const f=fixture();
  f.ports.execute=async()=>{f.clock.advanceTo(500);return createActionResult('achieved',hit);};
  const op=await f.run();
  assert.equal(op.outcome,'partial');assert.equal(op.data.reason,'expired');
  assert.equal(op.data.handStatus,'unknown');assert.equal(op.data.after,true);assert.deepEqual(f.selected,[1]);
});

test('保留机关收尾的真实复位与未决写入，不在失去操作资格后换手',async()=>{
  const f=fixture();
  let finalized=0;
  f.ports.execute=async()=>{
    f.controller.abort('cancelled');
    const pulse={...hit,operation:'pulse',reason:'cancelled',restored:false};
    return createActionResult('partial',pulse,()=>{
      finalized++;
      return createActionResult('partial',{...pulse,after:false,restored:true,confirmedInteractions:2});
    });
  };
  const op=await f.run();
  assert.equal(finalized,1);assert.equal(op.data.restored,true);assert.equal(op.data.handStatus,'unknown');
  assert.equal(op.data.confirmedInteractions,2);assert.equal(op.data.reason,'cancelled');assert.deepEqual(f.selected,[1]);
  const g=fixture();
  g.ports.execute=async()=>{g.controller.abort('cancelled');throw new Error('发送中断');};
  const failed=await g.run();
  assert.equal(failed.outcome,'unknown');assert.equal(failed.data.sentToServer,null);
  assert.equal(failed.data.handStatus,'unknown');assert.deepEqual(g.selected,[1]);
});
