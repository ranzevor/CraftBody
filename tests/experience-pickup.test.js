import test from 'node:test';
import assert from 'node:assert/strict';
import { createExperiencePickup } from '../src/inventory/experiencePickup.js';
import { playerWindowLayout } from '../src/inventory/windowLayout.js';
import { pickupAmount } from '../src/contracts/pickup.js';

/** @typedef {import('../src/contracts/inventory-transaction.js').InventoryTransactionSnapshot} Snapshot */
/** @typedef {import('../src/contracts/player-inventory.js').InventorySlot} Slot */
/** @typedef {import('../src/contracts/entity-network.js').EntityNetworkRecord} Entity */
const scope={sessionRef:'one',epoch:1,configurationEpoch:1,dimensionEpoch:1,entityRevision:1};
const position={x:0,y:64,z:0};
/** @param {number} value @param {number} [id] @returns {Entity} */
function orb(value,id=14){
  return {entityId:id,incarnation:id,wireTypeId:38,uuid:null,
    type:{name:'minecraft:experience_orb',typeId:38,width:0.5,height:0.5,fixed:false},
    targetPosition:position,deltaBase:position,positionSequence:7,rotationSequence:null,rotation:null,velocity:null,onGround:null,spawnData:null,
    experience:value,passengerInput:null,metadata:[],attributeInput:null,lastSequence:7};
}
/** @param {number} sequence @param {number} [entityId] */
const take=(sequence,entityId=14)=>({sequence,entityId,count:1});
/** @param {number} level @param {number} progress @param {number} totalReported */
const xp=(level,progress,totalReported)=>({level,progress:Math.fround(progress),totalReported});
const repairEffect={requirements:null,effect:{type:'minecraft:multiply',factor:2}};
/** @param {string} id */
const vanilla=id=>id==='minecraft:mending'?[repairEffect]:null;
/** @param {number} sequence @param {Record<number,number>} [damage] @param {string} [enchantment] @returns {Snapshot} */
function inventory(sequence,damage={},enchantment='minecraft:mending'){
  /** @param {number} slot @returns {Slot} */
  function entry(slot){
    const value=damage[slot]===undefined?null:{id:'minecraft:iron_pickaxe',count:1,components:[
      {type:'minecraft:max_damage',value:250},{type:'minecraft:damage',value:damage[slot]},
      {type:'minecraft:enchantments',value:{levels:[{id:enchantment,level:1}],showInTooltip:true}}]};
    return {kind:value?'resolved':'empty',value,reason:null,source:{sequence,kind:'windowItems',windowId:0,stateId:1,slot}};
  }
  return {scope,layout:playerWindowLayout,windowId:0,generation:1,stateId:1,
    lastFullSequence:sequence,lastSequence:sequence,slots:Array.from({length:46},(_,i)=>entry(i)),cursor:entry(-1)};
}
const bag=inventory(8),zero=xp(0,0,0),three=xp(0,3/7,3);

test('吸收按本人 collect 计数，缺少经验确认时球数可达成，点数和等级仍未知',()=>{
  for(const unit of /** @type {const} */(['orbs','points','levels'])){
    const action=createExperiencePickup(bag,zero,0,10,unit);
    action.collect(take(11),orb(3),true);
    const result=action.read(bag,zero,0,9);
    assert.equal(result.conflict,false);
    assert.equal(result.pending,unit!=='orbs');
    assert.equal(pickupAmount(unit,result.facts),unit==='orbs'?1:null);
    assert.equal(result.facts.repairedCount,null);
    assert.equal(result.facts.levelAfter,null);
  }
  const absent=createExperiencePickup(bag,null,0,10);
  absent.collect(take(11),orb(3),true);
  assert.equal(absent.read(bag,three,0,12).facts.storedCount,null);
});

test('同号合并球可分次吸收，多球共用一次经验包，轮询不会重复记账',()=>{
  const action=createExperiencePickup(bag,zero,0,10);
  action.collect(take(11),orb(3),true);
  action.collect(take(12),orb(3),true);
  action.collect(take(13,15),orb(1,15),true);
  const level=xp(1,0,7),result=action.read(bag,level,0,14);
  assert.deepEqual(result,{conflict:false,pending:false,facts:{confirmedCount:3,storedCount:7,
    levelBefore:0,levelAfter:1,xpBefore:0,xpAfter:0,repairedCount:0}});
  assert.deepEqual(action.read(bag,level,0,14),result);
  action.collect(take(15,15),orb(1,15),true);
  assert.equal(action.read(bag,level,0,14).pending,true);
  assert.equal(action.read(bag,xp(1,1/9,8),0,16).facts.storedCount,8);
});

test('等级分段边界与实际经验条一起核对，总量使用差值，非整点进度不强行取整',()=>{
  for(const [level,size,next] of [[0,7,9],[14,35,37],[15,37,42],[29,107,112],[30,112,121]]){
    const action=createExperiencePickup(bag,xp(level,(size-1)/size,907),0,10,'levels');
    action.collect(take(11),orb(3),true);
    const facts=action.read(bag,xp(level+1,2/next,910),0,12).facts;
    assert.deepEqual([pickupAmount('levels',facts),facts.storedCount,facts.xpBefore,facts.xpAfter],[1,3,size-1,2]);
  }
  const fractional=createExperiencePickup(bag,xp(0,0.5,10),0,10);
  fractional.collect(take(11),orb(1),true);
  const facts=fractional.read(bag,xp(0,0.5+Math.fround(1/7),11),0,12).facts;
  assert.deepEqual([facts.storedCount,facts.xpBefore,facts.xpAfter],[1,null,null]);
  const crossing=createExperiencePickup(bag,xp(0,0.5,2),0,10);
  crossing.collect(take(11),orb(7),true);
  const crossed=crossing.read(bag,xp(1,3.5/9,9),0,12).facts;
  assert.deepEqual([crossed.storedCount,crossed.levelAfter,crossed.xpBefore,crossed.xpAfter],[7,1,null,null]);
});

test('他源混入、过时或重放的包及相互矛盾的读数不构成经验净增',()=>{
  for(const [value,sequence] of /** @type {const} */([[three,9],[three,11],[xp(0,3/7,4),12],
    [xp(0,2/7,3),12],[xp(1,0,3),12],[xp(0,4/7,4),12],[xp(0,1,3),12]])){
    const action=createExperiencePickup(bag,zero,0,10);
    action.collect(take(11),orb(3),true);
    const result=action.read(bag,value,0,sequence);
    assert.equal(result.conflict,true);
    assert.equal(result.facts.storedCount,null);
    assert.equal(result.facts.levelAfter,null);
  }
  const mixed=createExperiencePickup(bag,zero,0,10);
  mixed.collect(take(11,15),orb(3,15),false);
  mixed.collect(take(12),orb(3),true);
  const result=mixed.read(bag,three,0,13);
  assert.deepEqual([result.conflict,result.facts.confirmedCount,result.facts.storedCount],[true,1,null]);
  const independent=createExperiencePickup(bag,zero,0,10,'orbs');
  independent.collect(take(11,15),orb(3,15),false);
  independent.collect(take(12),orb(3),true);
  const selected=independent.read(bag,xp(0,6/7,6),0,13);
  assert.deepEqual([selected.conflict,selected.facts.confirmedCount,selected.facts.storedCount],[false,1,null]);
  const early=createExperiencePickup(bag,zero,0,10);
  assert.equal(early.read(bag,three,0,11).conflict,true);
  const replay=createExperiencePickup(bag,zero,0,10);
  replay.collect(take(11),orb(3),true);
  assert.equal(replay.read(bag,three,0,12).facts.storedCount,3);
  assert.equal(replay.read(bag,zero,0,12).conflict,true);
});

test('旧球序号、误配实体、重复 collect、换代和窗口更新均不能继续结算',()=>{
  for(const [event,entity] of /** @type {const} */([[take(10),orb(3)],[take(11,15),orb(3)],
    [{...take(11),count:3},orb(3)],[take(11),orb(0)],[take(11),{...orb(3),lastSequence:11}]])){
    const action=createExperiencePickup(bag,zero,0,10,'orbs');
    action.collect(event,entity,true);
    const result=action.read(bag,three,0,12);
    assert.deepEqual([result.conflict,result.facts.confirmedCount],[true,0]);
  }
  for(const duplicate of [true,false]){
    const action=createExperiencePickup(bag,zero,0,10);
    action.collect(take(11),orb(3),true);
    action.collect(take(duplicate?11:12),{...orb(3),incarnation:duplicate?14:16},true);
    const result=action.read(bag,three,0,13);
    assert.deepEqual([result.conflict,result.facts.confirmedCount],[true,1]);
  }
  for(const state of [{...bag,scope:{...scope}},{...bag,generation:2},{...bag,windowId:1}]){
    const action=createExperiencePickup(bag,zero,0,10);
    action.collect(take(11),orb(3),true);
    assert.equal(action.read(state,three,0,12).conflict,true);
  }
});

test('修补仅用同代装备耐久差，兼容经验和槽位通知的两种到达顺序',()=>{
  for(const xpFirst of [true,false]){
    const before=inventory(8,{36:3,45:2}),after=inventory(xpFirst?13:12,{36:0,45:0});
    const action=createExperiencePickup(before,zero,0,10,'points',vanilla);
    action.collect(take(11),orb(3),true);
    const one=xp(0,1/7,1);
    const first=xpFirst?action.read(before,one,0,12):action.read(after,zero,0,9);
    assert.equal(first.pending,true);
    const result=action.read(after,one,0,xpFirst?12:13);
    assert.deepEqual([result.conflict,result.pending,result.facts.storedCount,result.facts.repairedCount],[false,false,1,5]);
  }
  const full=createExperiencePickup(inventory(8,{45:8}),zero,0,10,'orbs',vanilla);
  full.collect(take(11),orb(3),true);
  const facts=full.read(inventory(12,{45:2}),zero,0,9).facts;
  assert.deepEqual([facts.confirmedCount,facts.repairedCount,facts.storedCount,facts.levelAfter],[1,6,null,null]);
});

test('非装备、旧槽位来源、换手或修复量超出球值都不能用于归因',()=>{
  const action=createExperiencePickup(inventory(8,{37:4}),zero,0,10,'points',vanilla);
  action.collect(take(11),orb(3),true);
  assert.equal(action.read(inventory(12,{37:0}),three,0,13).facts.repairedCount,0);
  for(const [sequence,selected,damage] of [[10,0,2],[12,1,2],[12,0,0],[12,0,3]]){
    const invalid=createExperiencePickup(inventory(8,{36:8}),zero,0,10,'points',vanilla);
    invalid.collect(take(11),orb(3),true);
    const result=invalid.read(inventory(sequence,{36:damage}),zero,selected,9);
    assert.deepEqual([result.conflict,result.facts.repairedCount],[true,null]);
  }
});

test('修补不能借用此前球的迟到槽位或被替换物品的耐久',()=>{
  for(const changedItem of [true,false]){
    const before=inventory(8,{36:4}),after=inventory(14,{36:0}),slots=after.slots.slice();
    const action=createExperiencePickup(before,zero,0,10,'points',vanilla);
    action.collect(take(11),orb(1),true);
    action.read(before,zero,0,9);
    action.collect(take(13),orb(1),true);
    const next=slots[36];
    assert.ok(next);
    slots[36]=changedItem?{...next,value:{.../** @type {object} */(next.value),id:'minecraft:diamond_pickaxe'}}:
      {...next,source:{...next.source,sequence:12,kind:'setSlot'}};
    const result=action.read({...after,slots},zero,0,9);
    assert.deepEqual([result.conflict,result.facts.repairedCount],[true,null]);
  }
});

test('同一线序不能同时证明装备修补与经验更新，已读取的输入不能倒序补入',()=>{
  const before=inventory(8,{45:4}),after=inventory(13,{45:0}),one=xp(0,1/7,1);
  for(const sequence of [12,13,14]){
    const action=createExperiencePickup(before,zero,0,10,'points',vanilla);
    action.collect(take(11),orb(3),true);
    assert.equal(action.read(after,zero,0,9).pending,true);
    const result=action.read(after,one,0,sequence);
    assert.equal(result.conflict,sequence!==14);
    assert.equal(result.facts.storedCount,sequence===14?1:null);
  }
});

test('修补依据本连接的实际注册效果，名称、缺失规则或未知条件均不足以确认',()=>{
  for(const rule of [undefined,null,[],[repairEffect,repairEffect],[{...repairEffect,requirements:{}}],
    [{effect:{type:'minecraft:add',value:2}}],[{effect:{type:'minecraft:multiply',factor:3}}]]){
    const action=createExperiencePickup(inventory(8,{45:6}),zero,0,10,'orbs',()=>rule);
    action.collect(take(11),orb(3),true);
    const result=action.read(inventory(12,{45:0}),zero,0,9);
    assert.deepEqual([result.conflict,result.facts.confirmedCount,result.facts.repairedCount],[false,1,null]);
  }
  const key='test:repair';
  const action=createExperiencePickup(inventory(8,{45:6},key),zero,0,10,'points',id=>id===key?[repairEffect]:null);
  action.collect(take(11),orb(3),true);
  const result=action.read(inventory(12,{45:0},key),zero,0,9);
  assert.deepEqual([result.conflict,result.facts.repairedCount,result.facts.storedCount],[false,6,null]);
});
