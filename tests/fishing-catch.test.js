import assert from 'node:assert/strict';
import test from 'node:test';
import { prepareHand } from '../src/inventory/eating.js';
import { FakeClock } from './helpers/fakeClock.js';
import { createFishingCatch } from '../src/inventory/fishingCatch.js';
import { playerWindowLayout } from '../src/inventory/windowLayout.js';

/** @typedef {import('../src/contracts/inventory-transaction.js').InventoryTransactionSnapshot} Inventory */
/** @typedef {import('../src/contracts/inventory-transaction.js').InventoryStack} Stack */
/** @typedef {import('../src/contracts/player-inventory.js').InventorySlot} Slot */
/** @typedef {import('../src/contracts/entity-network.js').EntityNetworkRecord} Entity */
/** @typedef {import('../src/contracts/entity-network.js').EntityNetworkSnapshot} Network */
const scope={sessionRef:'angler',epoch:1,configurationEpoch:1,dimensionEpoch:1,entityRevision:1};
const binding={sessionRef:'angler',epoch:1,configurationEpoch:1,dimensionEpoch:1,worldRevision:1};
const point={x:8.5,y:64.125,z:10.5};
const collect={entityId:7,count:1,sequence:6};

/** @param {string} [name] @param {number} [count] @param {number} [model] @returns {Stack} */
function item(name='cod',count=1,model=0){
  return {id:'minecraft:'+name,count,components:[{type:'minecraft:max_stack_size',value:64},
    {type:'minecraft:custom_model_data',value:model}]};
}
/** @param {number} damage @returns {Stack} */
function rod(damage){
  return {id:'minecraft:fishing_rod',count:1,components:[{type:'minecraft:max_stack_size',value:1},
    {type:'minecraft:max_damage',value:64},{type:'minecraft:damage',value:damage}]};
}
/** @param {number} slot @param {Stack|null} value @param {number} sequence @returns {Slot} */
function entry(slot,value,sequence){
  return {kind:value?'resolved':'empty',value,reason:null,
    source:{slot,windowId:0,sequence,stateId:sequence,kind:sequence===1?'windowItems':'setSlot'}};
}
/** @param {Record<number,Stack>} [contents] @returns {Inventory} */
function inventory(contents={}){
  return {scope,generation:1,layout:playerWindowLayout,windowId:0,lastFullSequence:1,lastSequence:1,stateId:1,
    slots:Array.from({length:46},(_,i)=>entry(i,contents[i]??null,1)),cursor:entry(-1,null,1)};
}
/** @param {Inventory} state @param {number} sequence @param {number} slot @param {Stack|null} stack @returns {Inventory} */
function change(state,sequence,slot,stack){
  const slots=state.slots.slice();slots[slot]=entry(slot,stack,sequence);
  return {...state,lastSequence:sequence,stateId:sequence,slots};
}
/** @param {Stack|null} [stack] @param {number} [sequence] @param {Partial<Entity>} [changes] @returns {Entity} */
function drop(stack=item(),sequence=4,changes={}){
  return {entityId:7,incarnation:2,wireTypeId:1,uuid:null,type:{typeId:1,name:'minecraft:item',width:0.25,height:0.25,fixed:false},
    targetPosition:point,deltaBase:point,positionSequence:sequence,rotationSequence:null,rotation:null,velocity:null,onGround:null,spawnData:0,experience:null,passengerInput:null,
    metadata:stack?[{key:8,type:'item_stack',value:stack,sequence,entryOrdinal:0}]:[],lastSequence:sequence,attributeInput:null,...changes};
}
/** @param {...Entity} entities @returns {Network} */
function world(...entities){return {binding,entities,revision:1,lastSequence:Math.max(2,...entities.map(e=>e.lastSequence))};}
/** @param {Inventory} before @param {Entity} [row] @param {number} [rodSlot] */
function started(before,row=drop(),rodSlot){
  const tracker=createFishingCatch(before,3,world(),point,rodSlot);
  tracker.spawn(row.entityId,4,world(row));return tracker;
}

test('咬钩收竿后新生物品稍后同步元数据，飞离鱼漂仍绑定原实例',()=>{
  const before=inventory({36:rod(3)}),tracker=started(before,drop(null));
  assert.deepEqual(tracker.status(),{source:{id:7,incarnation:2},item:null,count:null,storedCount:null,pending:true,invalid:false});
  const worn=change(before,5,36,rod(4));
  const moved=drop(item(),6,{targetPosition:{...point,z:2}});
  tracker.observe(worn,world(moved));
  assert.equal(tracker.status().item,'minecraft:cod');assert.equal(tracker.status().storedCount,0);
  tracker.observe(worn,world(moved),{...collect,sequence:7});
  assert.equal(tracker.status().pending,true);assert.equal(tracker.status().storedCount,null);
  tracker.observe(change(worn,8,9,item()),world());
  assert.deepEqual(tracker.status(),{source:{id:7,incarnation:2},item:'minecraft:cod',count:1,storedCount:1,pending:false,invalid:false});
});

test('非鱼战利品按实际组件确认，先到背包、只有拾取或只有消失都不能替代完整回执',()=>{
  const before=inventory(),label=item('name_tag',1,3),row=drop(label);
  const first=started(before,row),added=change(before,5,11,label);
  first.observe(added,world(row));
  assert.equal(first.status().pending,true);assert.equal(first.status().storedCount,null);
  first.observe(added,world(row),collect);
  assert.equal(first.status().item,label.id);assert.equal(first.status().storedCount,1);
  const different=started(before,row);
  different.observe(change(before,5,9,item('name_tag')),world(row),collect);
  assert.equal(different.status().storedCount,null);
  const vanished=started(before,row);
  vanished.observe(before,world());assert.equal(vanished.status().storedCount,0);
});

test('鱼漂范围仅约束出生位置，不把远处、收竿前或其他实体的物品算入',()=>{
  const before=inventory(),tracker=createFishingCatch(before,3,world(),point);
  const far=drop(item(),4,{entityId:6,targetPosition:{...point,x:point.x+1.01}});
  tracker.spawn(6,4,world(far));tracker.spawn(7,3,world(drop(item(),3)));
  assert.equal(tracker.status().source,null);
  const row=drop(item(),5,{targetPosition:{...point,x:point.x+1}});
  tracker.spawn(7,5,world(row,far));
  tracker.observe(before,world(row,far),{...collect,entityId:6});
  const other=change(before,7,9,item());
  tracker.observe(other,world(row));assert.equal(tracker.status().storedCount,0);
  tracker.observe(other,world(row),{...collect,sequence:8});
  tracker.observe(change(other,9,9,item('cod',2)),world());assert.equal(tracker.status().storedCount,1);
});

test('鱼获元数据到达前拾取的同组件旁物不能抵扣后续缺失的入包回执',()=>{
  const before=inventory(),spawned=drop(null),tracker=started(before,spawned);
  const unrelated=drop(item(),2,{entityId:6,targetPosition:{...point,x:3}});
  tracker.observe(before,world(spawned,unrelated),{entityId:6,count:1,sequence:5});
  const added=change(before,6,9,item());
  tracker.observe(added,world(spawned));
  const known=drop(item(),7);
  tracker.observe(added,world(known),{...collect,sequence:8});
  assert.equal(tracker.status().pending,true);assert.equal(tracker.status().storedCount,null);
  tracker.observe(change(added,9,9,item('cod',2)),world());
  assert.equal(tracker.status().storedCount,1);
});

test('整叠拾取回包按后续剩余数量结算，不能把六件都算作头一次入包',()=>{
  const before=inventory({9:item('ink_sac',62)}),row=drop(item('ink_sac',6)),tracker=started(before,row);
  tracker.observe(before,world(row),{...collect,count:6,sequence:5});
  const partial=change(before,6,9,item('ink_sac',64));
  tracker.observe(partial,world(row));assert.equal(tracker.status().storedCount,null);
  const rest=drop(item('ink_sac',4),7);
  tracker.observe(partial,world(rest));
  assert.equal(tracker.status().count,6);assert.equal(tracker.status().storedCount,2);
  assert.deepEqual(tracker.receipt(true,true),{item:'minecraft:ink_sac',storedCount:2,complete:false});
  assert.equal(tracker.receipt(true,false).storedCount,0);
  tracker.observe(partial,world(rest),{...collect,count:4,sequence:8});
  assert.equal(tracker.receipt(true,true).storedCount,2);
  assert.equal(tracker.receipt(true,true).complete,false);
  tracker.observe(change(partial,9,10,item('ink_sac',4)),world());
  assert.equal(tracker.status().storedCount,6);
  assert.deepEqual(tracker.receipt(true,true),{item:'minecraft:ink_sac',storedCount:6,complete:true});
  for(const [removed,worn] of [[true,false],[false,true]])assert.deepEqual(tracker.receipt(removed,worn),
    {item:'minecraft:ink_sac',storedCount:0,complete:false});
});

test('原竿耗尽时仅有同源鱼获先空再入可恢复选槽，其他物品不能替代',async()=>{
  for(const replacement of [false,true]){
    const stack=rod(63),before=inventory({36:stack,38:item('bread')}),row=drop();
    const context=/** @type {import('../src/contracts/kernel.js').ActionContext} */(/** @type {unknown} */(
      {...scope,clock:new FakeClock(),signal:new AbortController().signal,deadlineMonoMs:1000}));
    /** @type {import('../src/contracts/player-inventory.js').HotbarSelection} */
    let selection={scope,source:'server',lastServerInput:null,selected:2};
    let state=before;
    const prepared=await prepareHand({stack,before,hand:'main',from:36,slot:36,spare:null,selection},{
      snapshot:()=>state,selection:()=>selection,changeEquipment:async()=>assert.fail(),
      async selectHotbar(index,owner,valid){
        assert.equal(owner,context);assert.ok(valid());
        selection={...selection,selected:index,source:'sent'};
        return {status:'selected',selectedHotbarSlot:index,sentToServer:true,serverCorrectionSlot:null};
      }
    },context);
    assert.ok(prepared.ok);assert.equal(selection.selected,0);
    const tracker=started(state,row,36);
    state=change(state,5,36,null);
    tracker.observe(state,world(row));tracker.observe(state,world(row),collect);
    state=change(state,7,36,item());tracker.observe(state,world());
    assert.equal(tracker.receipt(true,true).complete,true);
    if(replacement)state=change(state,8,36,item('salmon'));
    assert.equal(await prepared.restore(1,undefined,tracker.credited),replacement?'restoreFailed':null);
    assert.equal(selection.selected,replacement?0:2);
  }
});

test('原手磨损成同组件鱼竿不计为入包，真正收到另一支时只计一件',()=>{
  const before=inventory({36:rod(5)}),row=drop(rod(6)),tracker=started(before,row,36);
  const worn=change(before,5,36,rod(6));
  tracker.observe(worn,world(row));assert.equal(tracker.status().storedCount,0);
  tracker.observe(worn,world(row),collect);assert.equal(tracker.status().storedCount,null);
  tracker.observe(change(worn,7,37,rod(6)),world());assert.equal(tracker.status().storedCount,1);
  const other=inventory({36:rod(5),45:rod(5)}),wrong=started(other,row,36);
  wrong.observe(change(other,5,45,rod(6)),world(row),collect);
  assert.equal(wrong.status().invalid,true);assert.equal(wrong.status().storedCount,null);
});

test('最后一点耐久用尽，主手先空再入。空回包可早于出生、元数据或晚于两者',()=>{
  for(const stage of ['beforeSpawn','beforeMetadata','afterMetadata']){
    const before=inventory({36:rod(63)}),tracker=createFishingCatch(before,3,world(),point,36);
    const early=stage==='beforeSpawn',empty=change(before,early?4:5,36,null);
    const spawnAt=early?5:4,spawned=drop(stage==='beforeMetadata'?null:item(),spawnAt);
    if(early)tracker.observe(empty,world());
    tracker.spawn(7,spawnAt,world(spawned));
    if(!early)tracker.observe(empty,world(spawned));
    const row=stage==='beforeMetadata'?drop(item(),6):spawned;
    tracker.observe(empty,world(row),{...collect,sequence:7});
    assert.equal(tracker.status().pending,true,stage);
    tracker.observe(change(empty,8,36,item()),world());
    assert.deepEqual(tracker.status(),{source:{id:7,incarnation:2},item:'minecraft:cod',count:1,
      storedCount:1,pending:false,invalid:false},stage);
  }
});

test('原竿与钓获鱼竿组件完全相同时，只有独立耗尽且其余库存未变才可从空槽计起',()=>{
  const before=inventory({36:rod(63)}),empty=change(before,5,36,null),gained=change(empty,8,36,rod(63));
  for(const late of [false,true]){
    const spawned=drop(late?null:rod(63)),row=late?drop(rod(63),6):spawned;
    const tracker=started(before,spawned,36);
    tracker.observe(empty,world(spawned));
    tracker.observe(empty,world(row),{...collect,sequence:7});
    assert.equal(tracker.status().storedCount,null);
    tracker.observe(gained,world());
    assert.equal(tracker.status().storedCount,1);assert.equal(tracker.status().invalid,false);
  }
  const row=drop(rod(63)),unproven=started(before,row,36);
  unproven.observe(before,world(row),collect);
  unproven.observe(gained,world());
  assert.equal(unproven.status().storedCount,null);
  const conflict=started(before,row,36),extra=change(before,5,10,item());
  conflict.observe(extra,world(row));
  const restored=change(extra,6,10,null);
  conflict.observe(restored,world(row));
  conflict.observe(change(restored,7,36,null),world(row));
  assert.equal(conflict.status().invalid,true);
});

test('鱼竿直接变成鱼、非末次损耗、空副手、陈旧或同序空槽都不能证明原位拾取',()=>{
  for(const mode of ['direct','durable','offhand','stale','sameSequence','wrongSource','unbreakable']){
    const slot=mode==='offhand'?45:36;
    const original=rod(mode==='durable'?62:63);
    const held=mode==='unbreakable'?{...original,components:[...original.components,
      {type:'minecraft:unbreakable',value:{showInTooltip:true}}]}:original;
    const before=inventory({[slot]:held}),row=drop(),tracker=started(before,row,slot);
    const empty=change(before,mode==='stale'?3:5,mode==='wrongSource'?37:slot,null);
    if(mode!=='direct')tracker.observe(empty,world(row));
    const gained=change(mode==='direct'?before:empty,mode==='sameSequence'?5:7,slot,item());
    tracker.observe(gained,world(row),collect);
    assert.equal(tracker.status().invalid,true,mode);
    assert.equal(tracker.status().storedCount,null,mode);
  }
});

test('原鱼漂附近多源、重复拾取、旧实例、组件变化与失去会话会锁存冲突',()=>{
  const before=inventory(),row=drop(),received=change(before,7,9,item());
  /** @type {((tracker:ReturnType<typeof started>)=>void)[]} */
  const cases=[
    t=>t.spawn(8,5,world(row,drop(item(),5,{entityId:8}))),
    t=>t.observe(before,world(drop(item(),5,{incarnation:3})),collect),
    t=>t.observe(before,world(drop(item('cod',1,9),5)),collect),
    t=>t.observe(before,world(row),{...collect,sequence:4}),
    t=>t.observe(before,world(row),{...collect,count:2}),
    t=>{t.observe(before,world(row),collect);t.observe(received,world(row),{...collect,sequence:8});},
    t=>t.observe({...before,scope:{...scope,sessionRef:'other'}},world(row),collect),
    t=>t.observe(before,{...world(row),binding:{...binding,worldRevision:2}},collect),
    t=>t.observe({...before,generation:2},world(row),collect),
    t=>t.observe(change(before,3,9,item()),world(row),collect)
  ];
  for(const conflict of cases){
    const tracker=started(before);conflict(tracker);
    assert.equal(tracker.status().invalid,true);
    tracker.observe(received,world(row),collect);assert.equal(tracker.status().storedCount,null);
  }
  const old=createFishingCatch(before,3,world(drop(item(),2)),point);
  old.spawn(7,4,world(row));assert.equal(old.status().invalid,true);
});
