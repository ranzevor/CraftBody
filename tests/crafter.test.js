import test from 'node:test';
import assert from 'node:assert/strict';
import { configureCrafter, crafterSettings, readCrafterSettings, takeCrafterChange } from '../src/inventory/crafter.js';
import { menuWindowLayout } from '../src/inventory/windowLayout.js';
import { validCrafterResult } from '../src/contracts/crafter.js';
import { FakeClock } from './helpers/fakeClock.js';

/** @typedef {import('../src/contracts/inventory-transaction.js').InventoryTransactionSnapshot} View */
/** @typedef {Parameters<typeof configureCrafter>[4]} Ports */
const scope=Object.freeze({sessionRef:'crafter',epoch:1,configurationEpoch:1,dimensionEpoch:1,entityRevision:1});
const point={x:2,y:17,z:1};
const request={...point,slots:{0:false,4:false,8:true}};
const layout=menuWindowLayout('minecraft:crafter_3x3');

/** @param {string} [phase] */
function fixture(phase='normal'){
  const clock=new FakeClock(),controller=new AbortController();
  const context={...scope,contextRef:'owner',operationRef:'choice',parentContextRef:null,executionGeneration:2,
    clock,deadlineMonoMs:1000,operationDeadlineMonoMs:1000,signal:controller.signal,authorizationScope:{botRef:'A',permissions:['window']}};
  const lease={...scope,executionGeneration:2,leaseRef:'lease',ownerOperationRef:'choice',leaseRevision:1,expiresAtMonoMs:1000,
    resources:/** @type {const} */(['window','hand','view']),state:/** @type {const} */('granted')};
  /** @param {number} slot @returns {import('../src/contracts/player-inventory.js').InventorySlot} */
  function cell(slot){
    const source={slot,sequence:2,stateId:0,windowId:7,kind:/** @type {const} */('windowItems')};
    if(slot===4&&phase==='occupied')return {kind:'resolved',value:{id:'minecraft:stone',count:2,components:[],patch:[]},reason:null,source};
    return {kind:'empty',value:null,reason:null,source};
  }
  const rows=Array.from({length:10},(_,property)=>({property,value:phase==='powered'&&property===9?1:0}));
  /** @type {View} */let view={scope,windowId:7,windowRef:'menu',generation:3,stateId:0,lastFullSequence:2,lastSequence:12,
    layout,slots:Array.from({length:layout.slotCount},(_,index)=>cell(index)),cursor:cell(-1),properties:rows};
  /** @type {Set<()=>void>} */const checks=new Set();
  const emit=()=>{for(const check of [...checks])check();};
  /** @param {number} slot @param {number} value */
  function property(slot,value){
    view={...view,lastSequence:view.lastSequence+1,
      properties:view.properties?.map(p=>p.property===slot?{property:slot,value}:p)};
    emit();
  }
  /** @type {number[]} */const written=[];
  /** @type {number[]} */const acknowledged=[];
  /** @type {Array<{read:()=>number|null,accept:()=>void}>} */const late=[];
  /** @type {Ports} */
  const ports={snapshot:()=>view,valid:()=>!controller.signal.aborted,
    watch:check=>{checks.add(check);return ()=>{checks.delete(check);};},
    wait:async check=>check(),
    send:async(proof,owner,held)=>{
      assert.equal(takeCrafterChange({},owner,held),null);
      assert.equal(takeCrafterChange(proof,{...owner},held),null);
      assert.equal(takeCrafterChange(proof,owner,{...held}),null);
      const row=takeCrafterChange(proof,context,lease);assert.ok(row);
      assert.equal(takeCrafterChange(proof,context,lease),null);
      assert.ok(row.current());
      if(phase==='before'){property(row.index,1);property(row.index,0);}
      if(phase==='stale'){view={...view,generation:4,windowRef:'new'};emit();}
      if(phase==='changed'){const old=view;view={...view,slots:[cell(0),...view.slots.slice(1)]};emit();view=old;emit();}
      if(!row.current()){assert.throws(row.begin);return {status:'notSent'};}
      row.begin();assert.throws(row.begin);written.push(row.index);
      if(phase==='late'){controller.abort();return {status:'sent',effectRef:{}};}
      if(phase==='lost'&&row.index===4)return {status:'unknown'};
      if(phase==='power'){property(9,1);property(9,0);}
      if(phase==='foreign'){property(6,1);property(6,0);}
      property(row.index,row.enabled?0:1);
      if(phase==='reversed'){property(row.index,0);property(row.index,1);}
      return {status:'sent',effectRef:{}};
    },
    confirm:(_effect,revision)=>{assert.equal(revision,view.lastSequence);acknowledged.push(revision);return phase!=='denied';},
    defer:(_effect,read,accept)=>late.push({read,accept})};
  return {get:()=>view,property,written,acknowledged,late,checks,
    run:(/** @type {import('../src/contracts/crafter.js').CrafterRequest} */ goal=request)=>configureCrafter(goal,context,lease,view,ports)};
}

test('只读合成器只交付本次完整九格和独立预览，拒绝槽位重签、变更、错源与停用格持料',()=>{
  const f=fixture('occupied');f.property(2,1);
  const base=f.get();assert.ok(base.slots[45]);
  const preview={...base.slots[45],kind:/** @type {const} */('resolved'),
    value:{id:'minecraft:test',count:4,components:[],patch:[{type:'minecraft:custom_name'}]}};
  const view={...base,slots:[...base.slots.slice(0,45),preview]};
  const value=readCrafterSettings(view,view);
  assert.ok(value);assert.deepEqual(value.disabledSlots,[2]);assert.equal(value.grid.length,9);
  assert.deepEqual(value.grid[4],{item:'minecraft:stone',count:2,hasComponentChanges:false});
  assert.deepEqual(value.preview,{item:'minecraft:test',count:4,hasComponentChanges:true});
  for(const index of [0,4,8,45]){
    const slots=view.slots.slice(),slot=slots[index];assert.ok(slot);slots[index]={...slot};
    assert.equal(readCrafterSettings({...view,slots},view),null);
    slots[index]={...slot,source:{...slot.source,slot:9}};
    assert.equal(readCrafterSettings({...view,slots},{...view,slots}),null);
  }
  for(const received of [{...view,scope:{...view.scope}},{...view,generation:view.generation+1},{...view,lastFullSequence:1}])
    assert.equal(readCrafterSettings(view,received),null);
  f.property(4,1);
  assert.equal(readCrafterSettings(f.get(),f.get()),null);
});

test('自动合成器仅调整未达标的指定槽，独立确认每格，重复终态不发包',async()=>{
  const f=fixture();
  const result=await f.run();
  assert.equal(result.unknown,false);assert.equal(result.reason,null);
  assert.deepEqual(result.data().changedSlots,[0,4]);assert.equal(result.data().matchedSlots,3);
  assert.deepEqual(f.written,[0,4]);assert.equal(f.acknowledged.length,2);
  const repeat=await f.run();assert.equal(repeat.data().sentToServer,false);
  assert.deepEqual(repeat.data().changedSlots,[]);assert.deepEqual(f.written,[0,4]);
  const enable=await f.run({...point,slots:{0:true}});
  assert.deepEqual(enable.data().changedSlots,[0]);assert.deepEqual(f.written,[0,4,0]);
  assert.equal(f.checks.size,0);
});

test('有料、受电、同号新窗、重签和发送前同值恢复都不能改开关',async()=>{
  for(const phase of ['occupied','powered','stale','before','changed']){
    const f=fixture(phase),result=await f.run();
    assert.deepEqual(f.written,[],phase);
    assert.notEqual(result.reason,null);assert.equal(result.data().sentToServer,false);
    assert.equal(f.checks.size,0);
  }
  const f=fixture(),view=f.get(),slots=[...view.slots];
  const row=slots[2];assert.ok(row);
  slots[2]={...row,source:{...row.source,windowId:3}};
  assert.equal(crafterSettings({...view,slots}),null);
  for(const property of [1,9,10])assert.equal(crafterSettings({...view,properties:[...(view.properties??[]).slice(0,9),{property,value:2}]}),null);
});

test('供电、旁格变化或本人开关回滚后不发布成功，第二击未知只保留第一击',async()=>{
  for(const phase of ['power','foreign','reversed','denied','lost']){
    const f=fixture(phase),result=await f.run();
    assert.equal(result.unknown,true,phase);assert.equal(result.data().matchedSlots,null);
    assert.deepEqual(f.written,phase==='lost'?[0,4]:[0]);
    assert.deepEqual(result.data().changedSlots,phase==='lost'?[0]:[]);
    assert.equal(f.checks.size,0);
  }
});

test('合成器中断后只认已提交的一格，不允许收尾调整下一格',async()=>{
  const f=fixture('late'),result=await f.run();
  assert.equal(result.unknown,true);assert.equal(f.late.length,1);
  assert.equal(f.late[0].read(),null);
  f.property(0,1);assert.equal(f.late[0].read(),f.get().lastSequence);
  f.late[0].accept();
  const data=result.data();assert.deepEqual(data.changedSlots,[0]);assert.deepEqual(data.remainingSlots,[4]);
  assert.equal(data.matchedSlots,2);assert.deepEqual(f.written,[0]);
  assert.ok(validCrafterResult({...data,access:'closed'},request,'partial'));
});
