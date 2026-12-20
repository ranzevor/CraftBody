import test from 'node:test';
import assert from 'node:assert/strict';
import { withTreatmentHand } from '../src/bootstrap/treatmentHand.js';
import { withPreparedHandControls } from '../src/bootstrap/runtimeBot.js';
import { ActionQueueError } from '../src/contracts/player-queue.js';
import { createActionResult, settleActionResult } from '../src/contracts/action-result.js';
import { planEquipment } from '../src/inventory/equipment.js';
import { FakeClock } from './helpers/fakeClock.js';

/** @typedef {import('../src/bootstrap/treatmentHand.js').TreatmentHandPorts} Ports */
/** @typedef {import('../src/bootstrap/treatmentHand.js').TreatmentHandInput} Input */
/** @typedef {import('../src/contracts/kernel.js').ActionContext} Context */
/** @typedef {import('../src/contracts/inventory-transaction.js').InventoryStack} Stack */
const hoe='minecraft:iron_hoe',shovel='minecraft:stone_shovel',meal='minecraft:bone_meal',dirt='minecraft:dirt';
const empty={kind:'empty'};

/** @param {string} [event] */
function fixture(event=''){
  const clock=new FakeClock(),abort=new AbortController();
  const scope={sessionRef:'treatment',epoch:1,dimensionEpoch:1,configurationEpoch:1,entityRevision:1};
  const context=/** @type {Context} */(/** @type {unknown} */({...scope,clock,deadlineMonoMs:500,signal:abort.signal}));
  const slots=Array(46).fill(empty);
  /** @param {number} index @param {string} id @param {number} [count] @param {number} [damage] @param {boolean} [unbreakable] */
  function put(index,id,count=1,damage=0,unbreakable=false){
    const tool=id===hoe||id===shovel;
    slots[index]=count?{kind:'resolved',value:{id,count,components:[
      {type:'minecraft:max_stack_size',value:tool?1:64},{type:'minecraft:custom_model_data',value:7},
      ...(tool?[{type:'minecraft:max_damage',value:4},{type:'minecraft:damage',value:damage}]:[]),
      ...(unbreakable?[{type:'minecraft:unbreakable',value:{showInTooltip:true}}]:[])]}}:empty;
  }
  put(36,dirt,2);
  const state={selection:{scope,selected:0,source:'server'},generation:1,uses:0,settled:0,hand:'',origin:-1,
    swaps:/** @type {string[]} */([]),selections:/** @type {number[]} */([]),current:()=>false,
    owners:new Set(),confirmed:false};
  /** @type {Ports['snapshot']} */
  const snapshot=()=>/** @type {any} */({scope,generation:state.generation,windowId:0,stateId:2,lastFullSequence:1,
    layout:{kind:'player'},cursor:empty,slots:[...slots]});
  /** @type {Ports} */
  const ports={available:()=>true,selection:()=>/** @type {any} */(state.selection),snapshot,
    async selectHotbar(index,owner,allowed){
      state.owners.add(owner);state.selections.push(index);
      assert.ok(allowed());
      const status=event==='selectionUnknown'?'unknown':'selected';
      if(status==='selected')state.selection={scope,selected:index,source:'sent'};
      return /** @type {any} */({status,selectedHotbarSlot:state.selection.selected});
    },
    async changeEquipment(kind,input,owner){
      state.owners.add(owner);state.swaps.push(kind);
      if(event==='equipUnknown'||state.swaps.length===2&&event==='restoreUnknown')return createActionResult('unknown',{});
      if(state.swaps.length===2&&event==='restoreFailed')return createActionResult('unmet',{});
      const plan=planEquipment(kind,input,snapshot(),state.selection.selected,()=>null);
      assert.equal(plan.reason,null);assert.equal(plan.selection,null);
      for(const step of plan.steps)[slots[step.from],slots[step.to]]=[slots[step.to],slots[step.from]];
      return createActionResult('achieved',{});
    },
    async execute({hand,slot,from,stack,current}){
      state.uses++;state.hand=hand;state.origin=from;state.current=current;state.confirmed=current();
      assert.equal(slot,hand==='off'?45:36+state.selection.selected);assert.equal(slots[slot].value,stack);
      if(event==='throw')throw new Error('回执中断');
      if(event==='unknown')return createActionResult('unknown',{sentToServer:null});
      if(event==='refused')return createActionResult('unmet',{sentToServer:false,consumedCount:0,durabilityUsed:null,broken:null});
      const powder=stack.id===meal;
      const damage=Number(stack.components.find(entry=>entry.type==='minecraft:damage')?.value??0);
      const wear=stack.components.some(entry=>entry.type==='minecraft:unbreakable')||event==='unworn'?0:1;
      const broken=!powder&&damage+wear===4;
      const consumed=powder||broken?1:0;
      /** @type {Stack} */
      const next={...stack,count:stack.count-consumed,components:stack.components.map(entry=>
        entry.type==='minecraft:damage'?{...entry,value:damage+wear}:
          event==='component'&&entry.type==='minecraft:custom_model_data'?{...entry,value:8}:entry)};
      slots[slot]=next.count?{kind:'resolved',value:next}:empty;
      if(event==='slot')put(from,dirt,6);
      if(event==='extra')put(28,stack.id);
      if(event==='generation')state.generation++;
      if(event==='unresolved')slots[slot]={kind:'unresolved'};
      if(event==='cancel')abort.abort();
      const facts={hand,sentToServer:true,consumedCount:consumed,durabilityUsed:powder?null:event==='cost'?0:wear,
        broken:powder?null:broken,changed:true};
      return createActionResult('achieved',facts,()=>{state.settled++;return createActionResult('achieved',facts);});
    }};
  /** @param {Input} input @param {Parameters<typeof withPreparedHandControls>[0]} [controls] */
  function run(input,controls){
    if(!controls)return withTreatmentHand(input,context,ports);
    return withTreatmentHand(input,context,{...ports,
      execute:hand=>withPreparedHandControls(controls,context,()=>ports.execute(hand))});
  }
  /** @param {number} slot */
  const damage=slot=>slots[slot].value.components.find((/** @type {{type:string}} */ row)=>row.type==='minecraft:damage').value;
  return {run,state,put,slots,clock,context,abort,damage,ports};
}

test('采集借用快捷栏工具后，只有本次确认的原手或副手增量能随选槽恢复',async()=>{
  for(const credited of [true,false])for(const index of [36,45]){
    const f=fixture('gather');f.put(37,shovel);f.put(index,dirt,10);
    const held=f.slots[37].value;
    held.components.push({type:'minecraft:tool',value:{damage_per_block:1}});
    const result=await withTreatmentHand({operation:'dig',hand:'main',from:37},f.context,{
      ...f.ports,credited:i=>credited&&i===index,
      async execute(hand){
        const effect=await f.ports.execute(hand);
        f.put(index,dirt,11);
        return effect;
      }
    });
    assert.equal(result.handStatus,credited?'restored':'changed');
    assert.equal(f.damage(37),1);
    assert.deepEqual(f.state.selections,credited?[1,0]:[1]);
    assert.equal(f.slots[index].value.count,11);
  }
});

test('先用合法的已装备手，指定手、物品和来源分别生效',async()=>{
  for(const hand of /** @type {const} */([undefined,'main','off'])){
    const f=fixture();f.put(36,hoe);f.put(45,hoe);f.put(9,hoe);
    const result=await f.run({operation:'till',hand,item:'iron_hoe'});
    assert.equal(result.reason,null);assert.equal(result.hand,hand??'main');assert.equal(result.handStatus,'unchanged');
    assert.equal(result.from,hand==='off'?45:36);assert.equal(f.damage(result.from),1);assert.equal(f.damage(9),0);
    assert.deepEqual(f.state.selections,[]);assert.deepEqual(f.state.swaps,[]);
    assert.equal(f.state.confirmed,true);assert.equal(f.state.current(),false);
  }
  const off=fixture();off.put(45,shovel);off.put(39,shovel);
  assert.equal((await off.run({operation:'path'})).from,45);
  for(const request of [{from:18},{from:46},{item:'stone_shovel'}]){
    const f=fixture();f.put(36,hoe);f.put(18,shovel);
    const result=await f.run({operation:'till',...request});
    assert.equal(result.reason,'item_unavailable');assert.equal(f.state.uses,0);assert.deepEqual(f.state.swaps,[]);
  }
});

test('处理暂换后申请视角失败归还原物品，回调进入后发生相同错误保留写入未知',async()=>{
  const conflict=new ActionQueueError('actionUnavailable','视角正被占用。');
  for(const from of [40,18]){
    const f=fixture();f.put(from,hoe);
    const original=f.slots[36],tool=f.slots[from];
    const result=await f.run({operation:'till',from},async()=>{throw conflict;});
    assert.equal(result.action,null);assert.equal(result.reason,'not_ready');assert.equal(result.handStatus,'restored');
    assert.equal(f.state.uses,0);assert.equal(f.slots[36],original);assert.equal(f.slots[from],tool);
    assert.deepEqual(f.state.selections,from===40?[4,0]:[]);
    assert.deepEqual(f.state.swaps,from===18?['equip','equip']:[]);
  }
  const g=fixture();g.put(18,hoe);
  const late=await g.run({operation:'till',from:18},async(_owner,run)=>{
    await run(/** @type {import('../src/contracts/kernel.js').ControlLease} */({}));
    throw conflict;
  });
  assert.equal(late.reason,'unconfirmed');assert.equal(late.handStatus,'unknown');
  assert.equal(g.state.uses,1);assert.deepEqual(g.state.swaps,['equip']);assert.equal(g.damage(36),1);
});

test('快捷栏切换和背包暂换均复用父动作，工具零损耗、一点损耗和末耐久损坏均准确归还',async()=>{
  const quick=fixture();quick.put(40,shovel);
  assert.equal((await quick.run({operation:'path'})).handStatus,'restored');
  assert.deepEqual(quick.state.selections,[4,0]);assert.equal(quick.damage(40),1);
  for(const scenario of ['unworn','unbreakable','worn','broken']){
    const f=fixture(scenario);f.put(18,hoe,1,scenario==='broken'?3:0,scenario==='unbreakable');
    const original=f.slots[36],result=await f.run({operation:'till',from:18});
    assert.equal(result.reason,null,scenario);assert.equal(result.handStatus,'restored');
    assert.equal(f.slots[36],original);assert.deepEqual([...f.state.owners],[f.context]);
    if(scenario==='broken')assert.equal(f.slots[18].kind,'empty');
    else assert.equal(f.damage(18),scenario==='worn'?1:0);
    assert.deepEqual(f.state.swaps,['equip','equip']);
  }
});

test('精确来源不可与同组件的手中物品混用，收纳袋不参与交换',async()=>{
  for(const original of [hoe,'minecraft:bundle']){
    const f=fixture();f.put(36,original);f.put(18,hoe);
    const first=f.slots[36],result=await f.run({operation:'till',hand:'main',from:18});
    assert.equal(result.reason,null);assert.equal(f.slots[36],first);assert.equal(f.damage(18),1);
    assert.equal(f.slots[37].kind,'empty');assert.deepEqual(f.state.selections,[1,0]);
  }
  const f=fixture();f.put(45,meal,5);f.put(18,meal,3);
  const result=await f.run({operation:'fertilize',from:18,hand:'off'});
  assert.equal(result.reason,null);assert.equal(result.hand,'off');assert.equal(f.state.origin,18);
  assert.equal(f.slots[45].value.count,5);assert.equal(f.slots[18].value.count,2);
  assert.equal(f.slots[9].kind,'empty');assert.deepEqual(f.state.swaps,['unequip','equip','unequip','equip']);
});

test('骨粉减少一件、整叠用尽和未发送时均按实际剩余量归还',async()=>{
  for(const event of ['refused','used','last']){
    const f=fixture(event);f.put(15,meal,event==='last'?1:3);
    const original=f.slots[36],result=await f.run({operation:'fertilize'});
    assert.equal(result.reason,null);assert.equal(result.action?.outcome,event==='refused'?'unmet':'achieved');
    assert.equal(f.slots[36],original);assert.equal(f.slots[15].value?.count??0,event==='refused'?3:event==='used'?2:0);
  }
});

test('费用与同手变更、原槽或同组件总量冲突时，不拿其他物品补齐或重试',async()=>{
  for(const event of ['component','cost','generation','unresolved','slot','extra','cancel']){
    const f=fixture(event);f.put(19,hoe);
    const result=await f.run({operation:'till'});
    assert.equal(result.reason,['slot','extra','cancel'].includes(event)?'equipment_changed':'equipment_unknown',event);
    assert.equal(result.action?.outcome,'achieved');assert.equal(f.state.uses,1);assert.deepEqual(f.state.swaps,['equip']);
  }
});

test('未知换手、写入或拒绝恢复时不重发，保留已确认方块变化的原收尾',async()=>{
  for(const event of ['equipUnknown','selectionUnknown','unknown','throw','restoreUnknown','restoreFailed']){
    const f=fixture(event);f.put(event==='selectionUnknown'?40:18,hoe);
    const result=await f.run({operation:'till'});
    const failed=event==='restoreFailed',interrupted=event==='unknown'||event==='throw';
    assert.equal(result.reason,failed?'equipment_changed':interrupted?'unconfirmed':'equipment_unknown',event);
    assert.equal(result.handStatus,failed?'changed':'unknown');
    assert.equal(f.state.uses,event==='equipUnknown'||event==='selectionUnknown'?0:1);
    if(event.startsWith('restore')){
      assert.equal(f.state.swaps.length,2);assert.ok(result.action);
      const final=settleActionResult(result.action,{status:'settled',unknownEffects:[],confirmedChanges:[],releasedResources:[],issues:[]});
      assert.equal(final.outcome,'achieved');assert.equal(f.state.settled,1);
    }else assert.ok(f.state.swaps.length<=1);
  }
});

test('父动作到期或已取消时不开始装备与方块交互',async()=>{
  for(const deadline of [true,false]){
    const f=fixture();f.put(9,hoe);
    if(deadline)f.clock.advanceTo(500);else f.abort.abort();
    assert.equal((await f.run({operation:'till'})).reason,'stopped');assert.equal(f.state.uses,0);
    assert.deepEqual(f.state.swaps,[]);assert.deepEqual(f.state.selections,[]);
  }
});
