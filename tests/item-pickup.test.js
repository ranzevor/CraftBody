import assert from 'node:assert/strict';
import test from 'node:test';
import { minecraftBlockRules } from '../src/adapters/minecraft/blockRulesData.js';
import { gatherRequest } from '../src/contracts/gather.js';
import { ordinaryDrop,safeRemoval } from '../src/rules/gathering.js';
import { chooseMiningTool } from '../src/bootstrap/gatherTarget.js';
import { createGatherLanding } from '../src/bootstrap/gatherControl.js';
import { trackGatherDrop } from '../src/inventory/gatherDrop.js';
import { createItemPickup, droppedItem, pickupCapacity, pickupInventoryReady } from '../src/inventory/pickup.js';
import { playerWindowLayout } from '../src/inventory/windowLayout.js';
import { pickupResult } from '../src/contracts/pickup.js';
import { FakeClock } from './helpers/fakeClock.js';

/** @typedef {import('../src/contracts/inventory-transaction.js').InventoryTransactionSnapshot} Snapshot */
/** @typedef {import('../src/contracts/inventory-transaction.js').InventoryStack} Stack */
/** @typedef {import('../src/contracts/player-inventory.js').InventorySlot} Slot */
/** @typedef {import('../src/contracts/entity-network.js').EntityNetworkRecord} Entity */
/** @typedef {import('../src/contracts/entity-network.js').EntityNetworkSnapshot} Network */
const scope={sessionRef:'pickup',epoch:1,configurationEpoch:1,dimensionEpoch:1,entityRevision:1};
const binding={sessionRef:'pickup',epoch:1,configurationEpoch:1,dimensionEpoch:1,worldRevision:1};

/** @param {number} count @param {number} [model] @returns {Stack} */
function item(count,model=1){
  return {id:'minecraft:apple',count,components:[
    {type:'minecraft:max_stack_size',value:64},{type:'minecraft:custom_model_data',value:model}
  ]};
}

/** @param {number} index @param {Stack|null} value @param {number} [sequence] @returns {Slot} */
function slot(index,value,sequence=1){
  return {kind:value?'resolved':'empty',value,reason:null,
    source:{kind:sequence===1?'windowItems':'setSlot',windowId:0,slot:index,stateId:sequence,sequence}};
}

/** @param {Record<number,Stack>} [contents] @returns {Snapshot} */
function inventory(contents={}){
  return {scope,windowId:0,generation:2,stateId:1,lastFullSequence:1,lastSequence:1,layout:playerWindowLayout,
    slots:Array.from({length:46},(_,i)=>slot(i,contents[i]??null)),cursor:slot(-1,null)};
}

/** @param {Snapshot} state @param {number} sequence @param {number} index @param {Stack|null} value
 * @param {Partial<Slot['source']>} [source] @returns {Snapshot} */
function change(state,sequence,index,value,source={}){
  const slots=state.slots.slice(),next=slot(index,value,sequence);
  slots[index]={...next,source:{...next.source,...source}};
  return {...state,lastSequence:sequence,stateId:sequence,slots};
}

/** @param {number} id @param {Stack} stack @param {number} [sequence]
 * @param {number} [incarnation] @returns {Entity} */
function drop(id,stack,sequence=2,incarnation=id){
  const point={x:0,y:65,z:0};
  return {entityId:id,incarnation,wireTypeId:1,uuid:null,
    type:{name:'minecraft:item',width:0.25,height:0.25,typeId:1,fixed:false},targetPosition:point,
    deltaBase:point,positionSequence:sequence,rotationSequence:null,rotation:null,velocity:null,onGround:true,spawnData:null,experience:null,passengerInput:null,
    metadata:[{key:8,type:'item_stack',value:stack,sequence,entryOrdinal:0}],attributeInput:null,lastSequence:sequence};
}

/** @param {...Entity} entities @returns {Network} */
function world(...entities){
  return {binding,revision:1,entities,lastSequence:Math.max(2,...entities.map(e=>e.lastSequence))};
}

/** @param {Snapshot} before @param {...Entity} entities */
function observe(before,...entities){
  const targets=new Map(entities.map(e=>[e.entityId,{incarnation:e.incarnation,stack:droppedItem(e)}]));
  const operation=createItemPickup(before,3,targets);
  /** @param {number} sequence @param {Entity} row @param {boolean} [selected] @param {number} [count] */
  function collect(sequence,row,selected=true,count=droppedItem(row)?.count??0){
    operation.collect({entityId:row.entityId,count,sequence},row,selected);
  }
  return {collect,read:operation.read};
}

test('采集只选声明区域的固定掉落，脚下支撑、顶部遮挡和相邻流体需要保留',()=>{
  for(const [name,id] of [['dirt','dirt'],['stone','cobblestone'],['grass_block','dirt'],['oak_planks','oak_planks']])
    assert.equal(ordinaryDrop('minecraft:'+name),'minecraft:'+id);
  for(const name of ['glass','bedrock','gravel','chest','clay','tall_grass','wheat','coal_ore'])assert.equal(ordinaryDrop('minecraft:'+name),null);
  const target={x:0,y:64,z:0},feet={x:0.5,y:64,z:2.5};
  const air=minecraftBlockRules.stateByName?.('minecraft:air'),stone=minecraftBlockRules.stateByName?.('minecraft:stone');
  const water=minecraftBlockRules.stateByName?.('minecraft:water');
  assert.ok(air&&stone&&water);
  assert.ok(safeRemoval(target,feet,p=>p.y===63?stone:air));
  assert.equal(safeRemoval(target,{...feet,y:65,z:0.5},p=>p.y===63?stone:air),false);
  assert.equal(safeRemoval(target,feet,p=>p.y===63?air:stone),false);
  assert.equal(safeRemoval(target,feet,p=>p.y===65?stone:p.y===63?stone:air),false);
  assert.equal(safeRemoval(target,feet,p=>p.y===63?stone:p.x===1?water:air),false);
  assert.equal(safeRemoval(target,feet,p=>p.y===63?stone:p.z===1?null:air),false);
});

test('按有效工具规则选择能出圆石的最快镐，指定物品或槽位后不替代，带附魔不按普通掉落',()=>{
  const stone=minecraftBlockRules.stateByName?.('minecraft:stone');assert.ok(stone);
  const input=gatherRequest({blocks:['stone'],item:'cobblestone'});
  /** @param {string} name @param {number} speed @param {boolean} correct @param {boolean} [enchanted] */
  function pick(name,speed,correct,enchanted=false){
    return {id:'minecraft:'+name+'_pickaxe',count:1,components:[
      {type:'minecraft:max_stack_size',value:1},{type:'minecraft:max_damage',value:250},{type:'minecraft:damage',value:1},
      {type:'minecraft:tool',value:{default_mining_speed:1,damage_per_block:1,
        rules:[{blocks:'minecraft:stone',speed,correct_for_drops:correct}]}},
      {type:'minecraft:enchantments',value:{levels:enchanted?[{id:'minecraft:silk_touch',level:1}]:[]}}
    ]};
  }
  const tools=inventory({9:pick('iron',6,true),10:pick('diamond',8,true,true),36:pick('wooden',2,true),37:pick('stone',4,true),45:pick('golden',12,false)});
  /** @param {Partial<import('../src/contracts/gather.js').GatherRequest>} [override] */
  const choose=(override={})=>chooseMiningTool({...input,...override},stone,tools,0,()=>assert.fail())?.slot;
  assert.equal(choose(),9);assert.equal(choose({toolSlot:37}),37);
  assert.equal(choose({tool:'minecraft:wooden_pickaxe'}),36);
  for(const toolSlot of [10,30,45])assert.equal(choose({toolSlot}),undefined);
  assert.equal(choose({toolSlot:37,tool:'minecraft:iron_pickaxe'}),undefined);
  assert.equal(choose({item:'minecraft:stone'}),undefined);assert.equal(choose({blocks:['minecraft:dirt']}),undefined);
  assert.equal(chooseMiningTool(input,stone,inventory(),0,()=>assert.fail()),null);
});

/** @typedef {import('../src/contracts/kernel.js').Position} Point */
/** @typedef {import('../src/contracts/block-rules.js').BlockStateRule} Rule */
const high={x:8.5,y:18,z:11.1},flat={x:8.5,y:17,z:10.5};

/** 模拟第一格泥土移除、后一格仍在的窄通道。落点与可见性来自不同的输入。 */
function landingFixture(){
  const feet={x:8.5,y:17,z:8.5},clock=new FakeClock(),controller=new AbortController();
  const stack={...item(1),id:'minecraft:dirt'},row=drop(7,stack,4);
  const spawned={...row,onGround:null,targetPosition:{x:8.5,y:17.623,z:10.57}};
  const ledger=trackGatherDrop(inventory(),3,world(),{x:8,y:17,z:10},stack);
  ledger.spawn(7,4,world(spawned));
  const captured=ledger.status().source;assert.ok(captured);
  const source=captured;
  const stone=minecraftBlockRules.stateByName?.('minecraft:stone');
  const dirt=minecraftBlockRules.stateByName?.('minecraft:dirt');
  const air=minecraftBlockRules.stateByName?.('minecraft:air');
  assert.ok(stone&&dirt&&air);
  /** @type {Rule|null} */let support=dirt;
  let visible=true,incarnation=source.incarnation,point=spawned.targetPosition;
  const context={clock,signal:controller.signal,deadlineMonoMs:1500};
  const sample=createGatherLanding(p=>{
    if(p.x!==8)return air;
    if(p.y===16)return stone;
    return p.y===17&&p.z===11?support:air;
  },{
    list(input,signal,origin){
      assert.equal(input.radius,8);assert.equal(origin,'feet');assert.equal(signal,controller.signal);
      return {center:feet,dimension:'minecraft:overworld',shape:'sphere',radius:8,verticalRadius:8,
        status:visible?'found':'not_found',nextCursor:null,
        entities:visible?[{entityRef:'drop',category:'item',species:row.type.name,name:null,item:stack.id,position:point}]:[],
        coverage:{strategy:'direct_line_of_sight',complete:true,truncated:false,reasons:[]}};
    },
    resolve:ref=>({entityRef:ref,id:source.id,incarnation,species:row.type.name}),read:()=>assert.fail()
  },context,stack.id);
  /** @param {number} time @param {Point} position @param {boolean|null} [onGround] @param {number} [instance] */
  function check(time,position,onGround=true,instance=row.incarnation){
    clock.advanceTo(time);point=position;
    return sample(source,[{...row,incarnation:instance,onGround,targetPosition:point,lastSequence:5+time}],feet);
  }
  return {check,controller,spawned,obscure:()=>{visible=false;},replace:()=>{incarnation++;},
    support:(/** @type {Rule|null} */ rule)=>{support=rule;}};
}

test('采集物品可落在保留的相邻泥土顶面，底面边缘搭靠和原地落地均可交接',()=>{
  for(const point of [high,{...high,z:10.91},{...high,y:18-1/4096},flat]){
    const f=landingFixture();
    assert.equal(f.check(0,f.spawned.targetPosition,null),null);
    assert.equal(f.check(50,point),null);
    assert.equal(f.check(199,point),null);
    assert.equal(f.check(200,point),'drop');
  }
  const edge=landingFixture(),touching={...high,z:10.875};
  assert.equal(edge.check(0,touching),null);assert.equal(edge.check(200,touching),null);
});

test('未收到落地、仍在移动、支撑缺失或高度不符时重新等待稳定落点',()=>{
  const f=landingFixture();
  for(const grounded of [null,false]){
    assert.equal(f.check(grounded===null?0:200,flat,grounded),null);
    assert.equal(f.check(grounded===null?150:350,flat,grounded),null);
  }
  for(let i=0;i<5;i++)assert.equal(f.check(400+i*50,{...flat,z:10.3+i*0.05}),null);
  assert.equal(f.check(650,high),null);assert.equal(f.check(799,high),null);
  f.support(null);assert.equal(f.check(800,high),null);
  const slab=minecraftBlockRules.stateByName?.('minecraft:stone_slab');assert.ok(slab);
  f.support({...slab,slabType:'bottom'});
  assert.equal(f.check(950,high),null);
  const lower={...high,y:17.5};
  assert.equal(f.check(1000,lower),null);assert.equal(f.check(1150,lower),'drop');
});

test('落点必须在拾取半径内且当前可见，同号新实例和到期后均不可交接',()=>{
  const limit={...flat,z:16.5},outside={...limit,z:16.501};
  const f=landingFixture();
  assert.equal(f.check(0,outside),null);assert.equal(f.check(150,outside),null);
  assert.equal(f.check(200,limit),null);assert.equal(f.check(350,limit),'drop');
  assert.equal(f.check(400,limit,true,8),null);assert.equal(f.check(550,limit,true,8),null);
  assert.equal(f.check(600,limit),null);f.replace();assert.equal(f.check(750,limit),null);
  const hidden=landingFixture();hidden.obscure();
  assert.equal(hidden.check(0,flat),null);assert.equal(hidden.check(150,flat),null);
  const ended=landingFixture();
  assert.equal(ended.check(0,high),null);assert.equal(ended.check(1500,high),null);
  const cancelled=landingFixture();
  assert.equal(cancelled.check(0,flat),null);cancelled.controller.abort();assert.equal(cancelled.check(150,flat),null);
});

test('采集只给本次挖掘后在目标格新生的单件记账，借用工具归还后的空槽可以正常入包',()=>{
  const shovel={...item(1),id:'minecraft:iron_shovel'},before=inventory({36:shovel}),stack=item(1);
  const row=drop(7,stack,4),at=row.targetPosition;
  for(const mode of ['own','outside','old','swapped','double','foreign-cursor','unproven','wrong-slot']){
    const ledger=trackGatherDrop(before,3,mode==='old'?world(row):world(),at,stack);
    ledger.spawn(7,4,world(mode==='outside'?{...row,targetPosition:{...at,x:1}}:row));
    if(mode==='double')ledger.spawn(8,5,world(row,drop(8,stack,5)));
    const moving=change(before,6,36,null);
    const held=mode==='foreign-cursor'?item(1,5):shovel;
    const returning=mode==='unproven'?[]:[{slot:mode==='wrong-slot'?37:36,stack:shovel}];
    if(mode!=='unproven')ledger.observe({...moving,cursor:slot(-1,held,6)},world(row),undefined,returning);
    const restored=change(moving,7,9,shovel);
    ledger.observe(restored,world(row),undefined,returning);
    const real=mode==='swapped'?drop(7,stack,8,2):row;
    ledger.observe(restored,world(real),{entityId:7,count:1,sequence:9});
    ledger.observe(change(restored,10,36,stack),world());
    assert.equal(ledger.status().storedCount,mode==='own'?1:null,mode);
    assert.equal(ledger.status().invalid,mode!=='own',mode);
  }
});

test('主手只剩一点耐久时，确认空槽后能计入原位新掉落，非末次损坏不能冒充工具耗尽',()=>{
  const stack=item(1),row=drop(7,stack,4);
  for(const [damage,main,valid] of /** @type {const} */([[249,36,true],[248,36,false],[249,37,false]])){
    const tool={id:'minecraft:iron_shovel',count:1,components:[
      {type:'minecraft:max_stack_size',value:1},{type:'minecraft:max_damage',value:250},
      {type:'minecraft:damage',value:damage},{type:'minecraft:tool',value:{damage_per_block:1}}
    ]};
    const before=inventory({36:tool}),ledger=trackGatherDrop(before,3,world(),row.targetPosition,stack,main);
    ledger.spawn(7,4,world(row));
    const empty=change(before,5,36,null);
    ledger.observe(empty,world(row));
    ledger.observe(empty,world(row),{entityId:7,count:1,sequence:6});
    ledger.observe(change(empty,7,36,stack),world());
    assert.equal(ledger.status().storedCount,valid?1:null);
    assert.equal(ledger.status().invalid,!valid);
  }
});

test('采集期间原手同组件增加一件，只有本人新掉落与槽位两侧齐全才能用于恢复',()=>{
  const stack=item(1),row=drop(7,stack,4),before=inventory({36:item(10)});
  for(const order of ['inventory','entity']){
    const ledger=trackGatherDrop(before,3,world(),row.targetPosition,stack);
    ledger.spawn(7,4,world(row));
    const after=change(before,order==='inventory'?5:7,36,item(11));
    if(order==='inventory')ledger.observe(after,world(row));
    else ledger.observe(before,world(row),{entityId:7,count:1,sequence:6});
    assert.equal(ledger.status().pending,true);assert.equal(ledger.credited(36,after),false);
    if(order==='inventory')ledger.observe(after,world(row),{entityId:7,count:1,sequence:6});
    else ledger.observe(after,world());
    assert.equal(ledger.credited(36,after),true);assert.equal(ledger.credited(37,after),false);
    assert.equal(ledger.credited(36,{...after,generation:3}),false);
    assert.equal(ledger.credited(36,change(after,9,36,item(11,3))),false);
    assert.equal(ledger.credited(36,change(after,9,36,item(12))),false);
  }
});

test('同组件目标合用一次净增，先到的槽位不能单独确认，超量按请求单位报告',()=>{
  const before=inventory({9:item(60)}),a=drop(1,item(4)),b=drop(2,item(3));
  const op=observe(before,a,b);
  let state=change(before,4,9,item(64));
  const early=op.read(state,world(a,b));
  assert.equal(early.pending,true);
  assert.equal(early.facts.confirmedCount,0);assert.equal(early.facts.storedCount,null);
  op.collect(5,a);op.collect(6,b);
  const partial=op.read(state,world());
  assert.equal(partial.facts.confirmedCount,2);assert.equal(partial.facts.storedCount,null);
  state=change(state,7,36,item(3),{windowId:-2});
  const ready=op.read(state,world());
  assert.equal(ready.conflict,false);assert.equal(ready.pending,false);
  assert.equal(ready.facts.storedCount,7);assert.deepEqual(op.read(state,world()),ready);
  for(const [unit,count,extra] of /** @type {const} */([['items',5,2],['stacks',1,1]])){
    const result=pickupResult({unit,count,radius:4},null,ready.facts);
    assert.equal(result.outcome,'achieved');
    assert.equal(/** @type {import('../src/contracts/pickup.js').PickupData} */(result.data).extraCount,extra);
  }
});

test('只收到拾取、只收到入包或仅实体消失，不能互相替代',()=>{
  const before=inventory(),a=drop(1,item(3));
  const op=observe(before,a);
  const gone=op.read(before,world());
  assert.equal(gone.facts.confirmedCount,0);assert.equal(gone.facts.storedCount,0);
  const inventoryOnly=op.read(change(before,4,9,item(3)),world());
  assert.equal(inventoryOnly.pending,true);assert.equal(inventoryOnly.facts.storedCount,null);
  const eventOnly=observe(before,a);
  eventOnly.collect(4,a);
  const missing=eventOnly.read(before,world());
  assert.equal(missing.facts.confirmedCount,1);assert.equal(missing.pending,true);
  assert.equal(missing.facts.storedCount,null);
  const different=eventOnly.read(change(before,5,9,item(3,2)),world());
  assert.equal(different.facts.storedCount,null);assert.equal(different.pending,true);
});

test('按有效组件分组，非目标同组件增量只参与核对，不替原实体凑数',()=>{
  const before=inventory(),a=drop(1,item(2)),extra=drop(3,item(5)),other=drop(4,item(2,2));
  const op=observe(before,a);
  op.collect(4,a);op.collect(5,other,false);
  const state=change(change(before,6,9,item(7)),7,10,item(2,2));
  assert.equal(op.read(state,world()).facts.storedCount,null);
  op.collect(8,extra,false);
  const ready=op.read(state,world());
  assert.equal(ready.facts.confirmedCount,1);assert.equal(ready.facts.storedCount,2);
  const split=observe(before,a,other);
  split.collect(4,a);split.collect(5,other);
  assert.equal(split.read(change(before,6,9,item(4)),world()).facts.storedCount,null);
  const ordered=observe(before,a);
  ordered.collect(4,a);
  assert.equal(ordered.read(change(before,5,9,{...item(2),components:item(2).components.slice().reverse()}),
    world()).facts.storedCount,2);
});

test('整堆拾取通知遇到剩余实体，以同代新元数据和真实入包量核对；分次吸附只算一堆',()=>{
  const before=inventory({9:item(62)}),a=drop(1,item(6)),part=drop(1,item(4),6);
  const op=observe(before,a);
  op.collect(4,a);
  const state=change(before,5,9,item(64));
  assert.equal(op.read(state,world(a)).facts.storedCount,null);
  const first=op.read(state,world(part));
  assert.equal(first.facts.confirmedCount,1);assert.equal(first.facts.storedCount,2);
  assert.deepEqual(op.read(state,world(part)),first);
  op.collect(7,part);
  const result=op.read(change(state,8,10,item(4)),world());
  assert.equal(result.facts.confirmedCount,1);assert.equal(result.facts.storedCount,6);
  for(const row of [drop(1,item(4),6,9),drop(1,item(4,2),6),drop(1,item(4),3)]){
    const mixed=observe(before,a);mixed.collect(4,a);
    assert.equal(mixed.read(state,world(row)).facts.storedCount,null);
  }
  const sliced=observe(before,a);
  sliced.collect(4,a,true,2);
  assert.equal(sliced.read(state,world(part)).facts.storedCount,2);
});

test('同一堆中途离开筛选范围再回来，堆数不重复，范围外所得只参与库存核对',()=>{
  const before=inventory(),a=drop(1,item(6)),middle=drop(1,item(4),5),last=drop(1,item(2),7);
  const op=observe(before,a);
  op.collect(4,a);op.collect(6,middle,false);op.collect(8,last);
  const final=op.read(change(before,9,36,item(6)),world());
  assert.equal(final.facts.confirmedCount,1);assert.equal(final.facts.storedCount,4);
  const stale=observe(before,a);
  stale.read(before,world(a));stale.collect(4,a);
  const replaced=stale.read(change(before,6,36,item(2)),{...world(middle),binding:{...binding,worldRevision:2}});
  assert.equal(replaced.conflict,true);assert.equal(replaced.facts.storedCount,null);
});

test('同号复用、错物品、陈旧或重复通知均不能新增目标堆',()=>{
  const before=inventory(),a=drop(1,item(3)),next=drop(1,item(3),4,2);
  for(const [row,sequence,count] of /** @type {const} */([[next,5,3],[drop(1,item(3,2)),4,3],[a,3,3],[a,4,4],[a,4,0]])){
    const op=observe(before,a);
    op.collect(sequence,row,true,count);
    const result=op.read(change(before,6,9,item(3)),world());
    assert.equal(result.conflict,true);assert.equal(result.facts.confirmedCount,0);
    assert.equal(result.facts.storedCount,null);
  }
  const op=observe(before,a);
  op.collect(5,next,false);
  const extra=op.read(change(before,6,9,item(3)),world());
  assert.equal(extra.facts.confirmedCount,0);assert.equal(extra.facts.storedCount,0);
  for(const sequence of [4,5]){
    const duplicate=observe(before,a);
    duplicate.collect(4,a);duplicate.collect(sequence,a);
    const result=duplicate.read(change(before,6,9,item(6)),world());
    assert.equal(result.facts.confirmedCount,1);assert.equal(result.facts.storedCount,null);
  }
});

test('槽位来源须为当前玩家的完整同步或归一后的单槽更新，过期窗口和来源不明不得确认为所得',()=>{
  const before=inventory(),a=drop(1,item(2)),state=change(before,5,9,item(2));
  const missing=state.slots.slice();
  missing[9]=/** @type {Slot} */(/** @type {unknown} */({kind:'resolved',value:item(2),reason:null}));
  for(const invalid of [
    {...state,slots:missing},{...state,scope:{...scope}},{...state,generation:3},{...state,windowId:1},
    {...state,cursor:slot(-1,item(1))},change(before,5,9,item(2),{windowId:2}),
    change(before,5,9,item(2),{slot:10}),change(before,5,9,item(2),{sequence:3}),
    change(before,5,9,item(2),{sequence:6}),change(before,5,9,item(2),{kind:'windowItems'}),
    change(before,5,45,item(2)),change(before,5,5,item(2))
  ]){
    const op=observe(before,a);op.collect(4,a);
    const result=op.read(invalid,world());
    assert.equal(result.conflict,true);assert.equal(result.facts.storedCount,null);
    assert.equal(op.read(state,world()).facts.storedCount,null);
  }
  const op=observe(before,a);op.collect(4,a);
  const full={...change(before,5,9,item(2),{kind:'windowItems'}),lastFullSequence:5};
  assert.equal(op.read(full,world()).facts.storedCount,2);
  const stale=observe(before,a);stale.collect(4,a);
  assert.equal(stale.read(state,{...world(),binding:{...binding,dimensionEpoch:2}}).facts.storedCount,null);
});

test('外部换槽、先增后减和原槽组件替换不能掩盖在净增之中',()=>{
  const before=inventory({9:item(3),12:item(1,2)}),a=drop(1,item(2));
  for(const state of [change(change(before,5,9,null),6,10,item(5)),change(before,5,12,item(2))]){
    const op=observe(before,a);op.collect(4,a);
    assert.equal(op.read(state,world()).conflict,true);
  }
  const op=observe(before,a);op.collect(4,a);
  assert.equal(op.read(change(before,5,10,item(3)),world()).pending,true);
  const rollback=op.read(change(before,6,10,item(2)),world());
  assert.equal(rollback.conflict,true);assert.equal(rollback.facts.storedCount,null);
});

test('玩家背包只算可合并的副手容量，不向空副手或异组件堆自动放入',()=>{
  const full=inventory(Object.fromEntries(Array.from({length:36},(_,i)=>[i+9,item(64)])));
  assert.equal(pickupInventoryReady(full),true);
  assert.equal(pickupCapacity(full,item(3)),0);
  assert.equal(pickupCapacity(change(full,2,45,item(55,2)),item(3)),0);
  const offhand=change(full,2,45,item(62));
  assert.equal(pickupCapacity(offhand,item(3)),2);
  const a=drop(1,item(2)),op=observe(offhand,a);
  op.collect(4,a);
  assert.equal(op.read(change(offhand,5,45,item(64)),world()).facts.storedCount,2);
});
