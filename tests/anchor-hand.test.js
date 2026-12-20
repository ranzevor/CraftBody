import test from 'node:test';
import assert from 'node:assert/strict';
import { withAnchorHand } from '../src/bootstrap/anchorHand.js';
import { withPreparedHandControls } from '../src/bootstrap/runtimeBot.js';
import { ActionQueueError } from '../src/contracts/player-queue.js';
import { createActionResult, settleActionResult } from '../src/contracts/action-result.js';
import { initialRest, matchesRest, restResult } from '../src/contracts/rest.js';
import { planEquipment } from '../src/inventory/equipment.js';
import { FakeClock } from './helpers/fakeClock.js';

/** @typedef {Parameters<typeof withAnchorHand>[2]} Ports */
/** @typedef {import('../src/contracts/kernel.js').ActionContext} Context */
/** @typedef {import('../src/contracts/rest.js').RestData} Data */
const glow='minecraft:glowstone',other='minecraft:dirt',empty={kind:'empty'};
const request=Object.freeze({goal:'charge',x:2,y:17,z:5});

function fixture(){
  const clock=new FakeClock(),abort=new AbortController();
  const scope={sessionRef:'anchor',epoch:1,dimensionEpoch:1,configurationEpoch:1,entityRevision:1};
  const context=/** @type {Context} */(/** @type {unknown} */({...scope,clock,deadlineMonoMs:500,signal:abort.signal}));
  const slots=Array(46).fill(empty);
  /** @param {number} index @param {string} id @param {number} [count] @param {number} [variant] */
  function put(index,id,count=1,variant=0){
    slots[index]=count?{kind:'resolved',value:{id,count,components:[{type:'minecraft:max_stack_size',value:64},
      {type:'minecraft:custom_model_data',value:variant}]}}:empty;
  }
  put(36,other,2);
  const state={selection:{scope,selected:0,source:'server'},generation:1,ready:true,used:0,finish:0,
    selected:/** @type {number[]} */([]),exchanges:/** @type {string[]} */([]),hand:'',
    executed:'confirmed',selectionResult:'selected',restoreResult:'achieved',onEquip:()=>{},onUse:()=>{}};
  const initial=initialRest(request);
  initial.block='minecraft:respawn_anchor[charges=1]';initial.chargesBefore=1;
  /** @type {Ports['snapshot']} */
  const snapshot=()=>/** @type {any} */({scope,generation:state.generation,windowId:0,stateId:2,lastFullSequence:1,
    layout:{kind:'player'},cursor:empty,slots:[...slots]});
  /** @type {Ports} */
  const ports={available:()=>state.ready,selection:()=>/** @type {any} */(state.selection),snapshot,
    async selectHotbar(index,owner,allowed){
      assert.equal(owner,context);assert.ok(allowed());
      state.selected.push(index);
      const status=state.selectionResult;
      if(status==='selected')state.selection={scope,selected:index,source:'sent'};
      return /** @type {any} */({status,selectedHotbarSlot:state.selection.selected});
    },
    async changeEquipment(kind,input,owner){
      assert.equal(owner,context);
      state.exchanges.push(kind);
      if(state.exchanges.length>1&&['unknown','unmet'].includes(state.restoreResult))
        return createActionResult(state.restoreResult==='unknown'?'unknown':'unmet',{});
      const plan=planEquipment(kind,input,snapshot(),state.selection.selected,()=>null);
      assert.equal(plan.reason,null);
      for(const {from,to} of plan.steps)[slots[from],slots[to]]=[slots[to],slots[from]];
      state.onEquip();
      if(state.exchanges.length>1&&state.restoreResult==='conflict')return createActionResult('unmet',{});
      return createActionResult('achieved',{});
    },
    async execute(){
      state.used++;
      const main=36+state.selection.selected,index=slots[main].value?.id===glow?main:45;
      const hand=index===45?'off':'main',stack=slots[index].value;
      assert.equal(stack?.id,glow);state.hand=hand;
      if(state.executed==='refused')return restResult(initial,'changed');
      if(state.executed==='throw')throw new Error('回执缺失');
      /** @type {Data} */
      const facts={...initial,hand,face:'up',hitPoint:{x:2.5,y:18,z:5.5},sentToServer:true,consumedCount:null};
      if(state.executed==='unknown')return restResult(facts,'charge_unconfirmed',true);
      put(index,glow,stack.count-1,stack.components[1].value);
      facts.consumedCount=1;facts.chargesAfter=2;
      state.onUse();
      const confirmed=restResult(facts,null);
      return createActionResult(confirmed.outcome,confirmed.data,cleanup=>{state.finish++;return settleActionResult(confirmed,cleanup);});
    }};
  /** @param {Parameters<typeof withPreparedHandControls>[0]} [controls] */
  async function run(controls){
    const execute=controls?()=>withPreparedHandControls(controls,context,ports.execute):ports.execute;
    const raw=await withAnchorHand(initial,context,{...ports,execute});
    const result=settleActionResult(raw,{status:'settled',unknownEffects:[],confirmedChanges:[],releasedResources:[],issues:[]});
    const data=/** @type {Data} */(result.data);
    assert.ok(matchesRest(data,result.outcome,request));
    return {outcome:result.outcome,data};
  }
  return {put,slots,state,clock,abort,run,initial};
}

test('两手已有萤石时优先主手，副手已有则不改选其他来源',async()=>{
  for(const both of [true,false]){
    const f=fixture();f.put(45,glow,2);f.put(39,glow,3);
    if(both)f.put(36,glow);
    const result=await f.run();
    assert.equal(result.outcome,'achieved');assert.equal(result.data.hand,both?'main':'off');
    assert.deepEqual(f.state.selected,[]);assert.deepEqual(f.state.exchanges,[]);
    assert.equal(f.slots[45].value.count,both?2:1);assert.equal(f.state.finish,1);
  }
});

test('充能暂换后视角冲突要归还，回调进入后同名错误不能当成未发送',async()=>{
  const conflict=new ActionQueueError('actionUnavailable','视角正被占用。');
  for(const from of [40,18]){
    const f=fixture();f.put(from,glow,3);
    const original=f.slots[36],fuel=f.slots[from];
    const result=await f.run(async()=>{throw conflict;});
    assert.equal(result.outcome,'unmet');assert.equal(result.data.reason,'not_ready');
    assert.equal(result.data.sentToServer,false);assert.equal(result.data.consumedCount,0);assert.equal(f.state.used,0);
    assert.equal(f.slots[36],original);assert.equal(f.slots[from],fuel);
    assert.deepEqual(f.state.selected,from===40?[4,0]:[]);
    assert.deepEqual(f.state.exchanges,from===18?['equip','equip']:[]);
  }
  const g=fixture();g.put(40,glow,3);
  const late=await g.run(async(_owner,run)=>{
    await run(/** @type {import('../src/contracts/kernel.js').ControlLease} */({}));
    throw conflict;
  });
  assert.equal(late.outcome,'unknown');assert.equal(g.state.used,1);
  assert.deepEqual(g.state.selected,[4]);assert.equal(g.slots[40].value.count,2);
});

test('选快捷栏后恢复原选槽，背包换入后只归还同组件的剩余萤石和原手物品',async()=>{
  const f=fixture();f.put(40,glow,2);f.put(18,glow,4);
  assert.equal((await f.run()).outcome,'achieved');assert.deepEqual(f.state.selected,[4,0]);
  assert.equal(f.slots[40].value.count,1);assert.equal(f.slots[18].value.count,4);
  for(const occupied of [true,false]){
    const g=fixture();g.put(18,glow,4,7);if(!occupied)g.slots[36]=empty;
    const previous=g.slots[36],result=await g.run();
    assert.equal(result.outcome,'achieved');assert.equal(g.slots[36],previous);
    assert.equal(g.slots[18].value.count,3);assert.equal(g.slots[18].value.components[1].value,7);
    assert.deepEqual(g.state.exchanges,['equip',occupied?'equip':'unequip']);
  }
});

test('收纳袋不参与交换，借用其他空快捷栏后恢复原选槽',async()=>{
  const f=fixture();f.put(36,'minecraft:bundle');f.put(15,glow,3);
  const original=f.slots[36],result=await f.run();
  assert.equal(result.outcome,'achieved');assert.deepEqual(f.state.selected,[1,0]);
  assert.equal(f.slots[36],original);assert.equal(f.slots[37].kind,'empty');
  assert.equal(f.slots[15].value.count,2);assert.deepEqual(f.state.exchanges,['equip','unequip']);
});

test('未发送充能时归还整叠，唯一一块耗尽后不凭空归还',async()=>{
  const f=fixture();f.put(10,glow,3);f.state.executed='refused';
  const result=await f.run();
  assert.equal(result.outcome,'unmet');assert.equal(result.data.sentToServer,false);
  assert.equal(f.slots[10].value.count,3);assert.equal(f.slots[36].value.id,other);
  const g=fixture();g.slots[36]=empty;g.put(10,glow);
  assert.equal((await g.run()).outcome,'achieved');assert.deepEqual(g.state.exchanges,['equip']);
  assert.equal(g.slots[36].kind,'empty');assert.equal(g.slots[10].kind,'empty');
});

test('无材料、库存未知、选槽被修正或备料后副手改变均不点击',async()=>{
  for(const event of ['absent','unknown','slot','corrected','otherHand','deadline']){
    const f=fixture();
    if(event==='absent')f.put(12,'minecraft:glowstone_dust',4);
    else if(event==='otherHand'){f.put(12,glow);f.state.onEquip=()=>f.put(45,other);}
    else f.put(38,glow);
    if(event==='unknown')f.slots[10]=null;
    if(event==='slot')f.state.selection.source='uncertain';
    if(event==='corrected')f.state.selectionResult='corrected';
    if(event==='deadline')f.clock.advanceTo(500);
    const result=await f.run();
    assert.notEqual(result.outcome,'achieved',event);assert.equal(f.state.used,0,event);
    if(event==='absent')assert.equal(result.data.reason,'glowstone_required');
  }
});

test('充能或选槽写入未确认时不换回、不补发，接近事实独立保存',async()=>{
  for(const event of ['unknown','throw','select']){
    const f=fixture();f.put(41,glow,2);
    f.initial.approach={arrived:true,position:{x:1,y:17,z:5},sentToServer:true,message:null};
    if(event==='select')f.state.selectionResult='unknown';else f.state.executed=event;
    const result=await f.run();
    assert.equal(result.outcome,'unknown');assert.deepEqual(f.state.selected,[5]);
    assert.equal(f.state.used,event==='select'?0:1);assert.deepEqual(result.data.approach,f.initial.approach);
  }
});

test('已充能后未恢复或恢复未知都保留层数与消耗，原槽组件或窗口变化后不再转移',async()=>{
  for(const event of ['unmet','unknown','conflict','components','generation','cancel']){
    const f=fixture();f.put(20,glow,3);
    const attempted=['unmet','unknown','conflict'].includes(event);
    if(attempted)f.state.restoreResult=event;
    if(event==='components')f.state.onUse=()=>f.put(20,other,2,5);
    if(event==='generation')f.state.onUse=()=>{f.state.generation++;};
    if(event==='cancel')f.state.onUse=()=>f.abort.abort();
    const result=await f.run(),unknown=['unknown','generation','conflict'].includes(event);
    assert.equal(result.outcome,unknown?'unknown':'partial',event);
    assert.equal(result.data.reason,unknown?'equipment_unknown':'equipment_changed');
    assert.equal(result.data.chargesAfter,2);assert.equal(result.data.consumedCount,1);
    assert.equal(f.state.used,1);assert.equal(f.state.finish,1);
    assert.equal(f.state.exchanges.length,attempted?2:1);
  }
});
