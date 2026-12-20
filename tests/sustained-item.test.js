import test from 'node:test';
import assert from 'node:assert/strict';
import { createSustainControl } from '../src/bootstrap/sustainControl.js';
import { chooseSustainedItem } from '../src/inventory/sustainedItem.js';
import { prepareHand } from '../src/inventory/eating.js';
import { planEquipment } from '../src/inventory/equipment.js';
import { inventoryStackState } from '../src/inventory/inventoryItem.js';
import { playerWindowLayout } from '../src/inventory/windowLayout.js';
import { createActionResult } from '../src/contracts/action-result.js';
import { FakeClock } from './helpers/fakeClock.js';

/** @typedef {import('../src/contracts/sustain.js').SustainRequest} Request */
/** @typedef {import('../src/contracts/inventory-transaction.js').InventoryTransactionSnapshot} Snapshot */
/** @typedef {import('../src/contracts/inventory-transaction.js').InventoryStack} Stack */
/** @typedef {import('../src/contracts/player-inventory.js').HotbarSelection} Selection */
/** @typedef {import('../src/contracts/player-inventory.js').InventorySlot} Slot */
/** @typedef {import('../src/inventory/sustainedItem.js').SustainedChoice} Choice */
const scope={sessionRef:'scope',epoch:1,configurationEpoch:1,dimensionEpoch:1,entityRevision:1};
/** @type {Selection} */const selected={scope,selected:2,source:'server',lastServerInput:null};
/** @type {Request} */const request={item:'minecraft:spyglass'};
/** @param {string} [id] @param {number} [max] @returns {Stack} */
function item(id='spyglass',max=1){
  return {id:'minecraft:'+id,count:1,components:[{type:'minecraft:max_stack_size',value:max}],patch:[]};
}
/** @param {string} type @param {unknown} [value] @returns {Stack} */
function variant(type,value=true){
  return {...item(),components:[...item().components,{type:'minecraft:'+type,value}]};
}
/** @param {number} slot @param {Stack|null} value @param {number} [sequence] @returns {Slot} */
function entry(slot,value,sequence=1){
  return {kind:value?'resolved':'empty',value,reason:null,source:{kind:sequence===1?'windowItems':'setSlot',
    slot,windowId:0,sequence,stateId:sequence}};
}
/** @param {Record<number,Stack>} slots @returns {Snapshot} */
function view(slots){
  return {scope,windowId:0,generation:1,stateId:1,lastSequence:1,lastFullSequence:1,layout:playerWindowLayout,
    slots:Array.from({length:46},(_,i)=>entry(i,slots[i]??null)),cursor:entry(-1,null)};
}
/** @param {Snapshot} before @param {Partial<Request>} [options] @param {Selection} [selection] */
function choose(before,options={},selection=selected){
  return chooseSustainedItem({...request,...options},before,selection);
}
/** @param {Snapshot} before @param {Partial<Request>} [options] @param {Selection} [selection] */
function pick(before,options={},selection=selected){
  const result=choose(before,options,selection);
  assert.ok(result.ok,result.ok?'':result.reason);
  const {choice}=result;
  assert.equal(choice.stack,before.slots[choice.from]?.value);
  assert.equal(choice.selection,selection);assert.equal(choice.before,before);
  return choice;
}
/** @param {Choice} choice */
const route=choice=>[choice.hand,choice.from,choice.slot,choice.spare];

test('普通盾牌按真实耐久和有效组件选用，损坏、额外行为和错误上限均停止',()=>{
  /** @param {number} wear @param {number} [maximum] @returns {Stack} */
  const shield=(wear,maximum=336)=>({...item('shield'),components:[...item('shield').components,
    {type:'minecraft:damage',value:wear},{type:'minecraft:max_damage',value:maximum},
    {type:'minecraft:banner_patterns',value:[]}]});
  /** @type {Request} */const options={item:'minecraft:shield',hand:'off'};
  assert.deepEqual(route(pick(view({38:item(),45:shield(335)}),options)),['off',45,45,null]);
  assert.deepEqual(route(pick(view({9:shield(0)}),options)),['off',9,45,null]);
  for(const stack of [shield(-1),shield(0.5),shield(336),shield(2,999),item('shield'),
      {...shield(2),components:[...shield(2).components,{type:'minecraft:food',value:{}}]}]){
    assert.deepEqual(choose(view({45:stack}),options),{ok:false,reason:'unsupportedItem'});
  }
});

test('持续使用优先现有主手、副手和快捷栏，空手接入优先于交换物品',()=>{
  assert.deepEqual(route(pick(view({38:item(),45:item(),36:item()}))),['main',38,38,null]);
  assert.deepEqual(route(pick(view({45:item(),36:item(),9:item()}))),['off',45,45,null]);
  assert.deepEqual(route(pick(view({44:item(),9:item()}))),['main',44,44,null]);
  assert.deepEqual(route(pick(view({9:item()}))),['main',9,38,null]);
  assert.deepEqual(route(pick(view({38:item('apple'),9:item()}))),['off',9,45,null]);
  assert.deepEqual(route(pick(view({38:item('apple'),9:item()}),{hand:'main'})),['main',9,38,null]);
});

test('只用现有手持时不切槽、不跨手、不把另一只手或背包当作补缺',()=>{
  const before=view({45:item(),36:item(),9:item()});
  assert.deepEqual(route(pick(before,{currentHand:true})),['off',45,45,null]);
  assert.deepEqual(route(pick(before,{currentHand:true,hand:'off'})),['off',45,45,null]);
  assert.deepEqual(choose(before,{currentHand:true,hand:'main'}),{ok:false,reason:'itemNotFound'});
  assert.deepEqual(choose(view({44:item()}),{currentHand:true}),{ok:false,reason:'itemNotFound'});
  assert.deepEqual(choose(before,{currentHand:true,from:45}),{ok:false,reason:'invalidSlots'});
  assert.deepEqual(route(pick(before,{currentHand:false,from:36})),['main',36,36,null]);
});

test('实际组件决定是否为普通单件望远镜，外观允许，非法数量和特殊行为不参与替补',()=>{
  const ordinary={...item(),components:[...item().components,
    {type:'minecraft:attribute_modifiers',value:{modifiers:[],showInTooltip:true}},
    {type:'minecraft:enchantments',value:{levels:[],showInTooltip:true}},
    {type:'minecraft:lore',value:{lines:[],styledLines:[]}},{type:'minecraft:repair_cost',value:0},
    {type:'minecraft:rarity',value:'common'},{type:'minecraft:custom_name',value:'远山'}]};
  assert.equal(pick(view({38:ordinary})).stack,ordinary);
  const invalid=[variant('food',{nutrition:1}),variant('tool'),variant('damage',0),variant('max_damage',40),
    variant('enchantments',{levels:[{id:'minecraft:vanishing_curse',level:1}]}),
    variant('attribute_modifiers',{modifiers:[{}]}),variant('max_stack_size',1),
    {...item(),components:[]},item('spyglass',2),{...item(),count:2}];
  for(const special of invalid){
    const before=view({38:special,45:item()});
    assert.deepEqual(choose(before,{from:38}),{ok:false,reason:'unsupportedItem'});
    assert.equal(pick(before).from,45);
  }
});

test('精确来源不能由另一件相同物品代替；收纳袋不参与普通换物',()=>{
  const before=view({9:item(),38:item(),45:item()});
  assert.deepEqual(route(pick(before,{from:9,hand:'main'})),['main',9,36,null]);
  assert.deepEqual(route(pick(before,{from:9,hand:'off'})),['off',9,45,10]);
  assert.deepEqual(route(pick(view({38:item('bundle'),45:item()}),{from:45,hand:'main'})),['main',45,36,null]);
  assert.deepEqual(choose(view({9:item(),45:item('bundle')}),{hand:'off'}),{ok:false,reason:'noEquipmentStorage'});
  const packed=view(Object.fromEntries(Array.from({length:37},(_,i)=>[i+9,item()])));
  assert.deepEqual(choose(packed,{hand:'off',from:9}),{ok:false,reason:'noEquipmentStorage'});
  for(const from of [8,46,9.5])assert.deepEqual(choose(before,{from}),{ok:false,reason:'invalidSlots'});
  assert.deepEqual(choose(before,{from:11}),{ok:false,reason:'itemNotFound'});
});

test('选择来源、窗口、库存与光标必须可核对；副手现物可独立于未知快捷栏',()=>{
  const before=view({38:item(),45:item()});
  const uncertain=/** @type {Selection} */({...selected,selected:null,source:'uncertain'});
  assert.deepEqual(choose(before,{hand:'main'},uncertain),{ok:false,reason:'selectionUnknown'});
  assert.deepEqual(route(pick(before,{currentHand:true},uncertain)),['off',45,45,null]);
  assert.deepEqual(choose(before,{},{...selected,scope:{...scope}}),{ok:false,reason:'selectionUnknown'});
  assert.deepEqual(choose({...before,windowId:2}),{ok:false,reason:'externalWindowActive'});
  assert.deepEqual(choose({...before,lastFullSequence:null}),{ok:false,reason:'inventoryUnavailable'});
  assert.deepEqual(choose({...before,cursor:entry(-1,item())}),{ok:false,reason:'cursorOccupied'});
  assert.deepEqual(choose({...before,slots:before.slots.map((v,i)=>i===38?null:v)}),{ok:false,reason:'itemStackUnavailable'});
});

/** 使用实际准备与装备规划，按原对象区分两件等价的望远镜。 @param {Choice} choice */
async function roundTrip(choice){
  const context=/** @type {import('../src/contracts/kernel.js').ActionContext} */(/** @type {unknown} */(
    {...scope,clock:new FakeClock(),signal:new AbortController().signal,deadlineMonoMs:1000}));
  let state=choice.before,selection=choice.selection;
  const prepared=await prepareHand(choice,{
    snapshot:()=>state,selection:()=>selection,
    async selectHotbar(index,owner,valid){
      assert.equal(owner,context);assert.ok(valid());
      selection={...selection,selected:index,source:'sent'};
      return {status:'selected',selectedHotbarSlot:index,sentToServer:true,serverCorrectionSlot:null};
    },
    async changeEquipment(kind,input,owner){
      assert.equal(owner,context);
      const plan=planEquipment(kind,input,state,selection.selected,()=>null);
      assert.equal(plan.reason,null);assert.equal(plan.steps.length,1);
      const {from,to,count}=plan.steps[0],sequence=state.lastSequence+1;
      const source=inventoryStackState(state.slots[from]),other=inventoryStackState(state.slots[to]);
      assert.equal(count,source.count);
      const slots=[...state.slots];slots[to]=entry(to,source.stack,sequence);slots[from]=entry(from,other.stack,sequence);
      state={...state,stateId:sequence,lastSequence:sequence,slots};
      return createActionResult('achieved',{});
    }
  },context);
  assert.ok(prepared.ok,prepared.ok?'':prepared.reason);
  assert.equal(state.slots[choice.slot]?.value,choice.stack);
  if(choice.hand==='main')assert.equal(selection.selected,choice.slot-36);
  assert.equal(await prepared.restore(0),null);
  assert.equal(selection.selected,choice.selection.selected);
  for(let i=9;i<=45;i++)assert.equal(state.slots[i]?.value,choice.before.slots[i]?.value);
}

test('临时换手在选槽前取消保持不变，真实切槽或交换后取消保留已变事实',async()=>{
  for(const phase of ['before','after','exchange']){
    const controller=new AbortController(),clock=new FakeClock();
    const context=/** @type {import('../src/contracts/kernel.js').ActionContext} */(/** @type {unknown} */(
      {...scope,clock,signal:controller.signal,deadlineMonoMs:1000}));
    const domain=/** @type {import('../src/bootstrap/blockInteractionTransport.js').Domain} */(/** @type {unknown} */({
      playerPort:{snapshot:()=>({abilities:{gamemode:0},metadataFlags:{living:{usingItemRequested:false}}})}
    }));
    const from=phase==='exchange'?9:37;
    let state=view({[from]:item()}),selection=selected;
    const control=createSustainControl({
      getDomain:()=>domain,cooling:()=>false,snapshot:()=>state,selection:()=>selection,use:async()=>assert.fail(),
      async selectHotbar(index){
        assert.notEqual(phase,'exchange');
        controller.abort('interrupted');
        if(phase==='before')return {status:'notSent',selectedHotbarSlot:null,sentToServer:false,serverCorrectionSlot:null};
        selection={...selection,selected:index,source:'sent'};
        return {status:'selected',selectedHotbarSlot:index,sentToServer:true,serverCorrectionSlot:null};
      },
      async changeEquipment(){
        assert.equal(phase,'exchange');
        state=view({38:item()});controller.abort('interrupted');
        return createActionResult('achieved',{});
      }
    });
    const result=await control.prepareSustain({...request,from,hand:'main'})(context);
    const data=/** @type {import('../src/contracts/sustain.js').SustainData} */(result.data);
    assert.equal(data.reason,'cancelled');assert.equal(data.sentToServer,false);
    assert.equal(result.outcome,phase==='before'?'unmet':'partial');
    assert.equal(data.handStatus,phase==='before'?'unchanged':'changed');
  }
});

test('未消耗的单件归还原格，恢复选槽和同组件暂存物',async()=>{
  await roundTrip(pick(view({9:item()}),{hand:'main'}));
  await roundTrip(pick(view({44:item(),38:item('apple')})));
  await roundTrip(pick(view({45:item(),38:item('bundle')}),{hand:'main'}));
  await roundTrip(pick(view({9:item(),38:item(),45:item()}),{hand:'off',from:9}));
});
