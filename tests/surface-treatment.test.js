import test from 'node:test';
import assert from 'node:assert/strict';
import { minecraftBlockRules as rules } from '../src/adapters/minecraft/blockRulesData.js';
import { chooseTreatmentItem, treatmentCost } from '../src/inventory/treatmentItem.js';
import { planTreatment, treatmentEffect, treatmentForItem, initialTreatment, matchesTreatment } from '../src/contracts/treatment.js';

/** @typedef {import('../src/contracts/inventory-transaction.js').InventoryStack} Stack */

/** @param {string} name @param {Record<string,string>} [properties] */
function block(name,properties={}){
  const base=rules.stateByName?.(name);
  assert.ok(base);
  let id=base.stateId;
  while(id>0&&rules.stateById(id-1).name===base.name)id--;
  for(;id<rules.stateCount;id++){
    const rule=rules.stateById(id);
    if(rule.name!==base.name)break;
    if(Object.entries(properties).every(([key,value])=>rule.properties[key]===value))return rule;
  }
  throw new Error('未找到指定的 1.21.1 方块状态。');
}

/** @param {string} name @param {number} age */
const crop=(name,age)=>block(name,{age:String(age)});
const dirt=block('dirt'),air=block('air'),stone=block('stone'),rooted=block('rooted_dirt');
/** @param {string} id @param {number} damage @param {number} [maximum] @param {boolean} [unbreakable]
 * @returns {Stack} */
function tool(id,damage,maximum=59,unbreakable=false){
  return {id:'minecraft:'+id,count:1,components:[
    {type:'minecraft:max_stack_size',value:1},{type:'minecraft:max_damage',value:maximum},
    {type:'minecraft:damage',value:damage},...(unbreakable?[{type:'minecraft:unbreakable',value:{showInTooltip:false}}]:[])]};
}
/** @param {number} count @returns {Stack} */
const meal=count=>({id:'minecraft:bone_meal',count,components:[{type:'minecraft:max_stack_size',value:64}]});
const unknown={consumedCount:null,durabilityUsed:null,broken:null};

test('末地传送门框只接纳空眼位，变更朝向、覆盖属性和过量消耗均不能确认嵌眼',()=>{
  const before=block('end_portal_frame',{eye:'false',facing:'north'});
  const after=block('end_portal_frame',{eye:'true',facing:'north'});
  const plan=planTreatment('insert',before,stone,'north');
  assert.ok(plan.ok);
  assert.equal(treatmentEffect(plan,after).changed,true);
  assert.equal(treatmentEffect(plan,before).changed,false);
  assert.equal(treatmentEffect(plan,block('end_portal_frame',{eye:'true',facing:'east'})).changed,null);
  assert.equal(treatmentEffect(plan,{...after,properties:{eye:'true'}}).changed,null);
  for(const target of [stone,after,block('end_portal'),{...before,properties:{eye:'false'}}])
    assert.equal(planTreatment('insert',target,air,'up').ok,false);
  assert.equal(treatmentForItem('ender_eye'),'insert');
  assert.equal(treatmentForItem('ender_pearl'),null);
  /** @param {number} count */
  const eye=count=>({...meal(count),id:'minecraft:ender_eye'});
  assert.equal(chooseTreatmentItem('insert',[meal(2),eye(2)]),1);
  assert.equal(chooseTreatmentItem('insert',[{...eye(1),patch:[{}]}]),null);
  assert.deepEqual(treatmentCost(eye(2),eye(1)),{consumedCount:1,durabilityUsed:null,broken:null});
  assert.equal(treatmentCost(eye(2),null).consumedCount,null);
  assert.equal(treatmentCost(eye(1),null).consumedCount,1);
  const request=/** @type {const} */({operation:'insert',x:2,y:3,z:1});
  const facts=/** @type {import('../src/contracts/treatment.js').TreatmentData} */(
    {...initialTreatment(request),hand:'main',face:'up',item:'minecraft:ender_eye',sentToServer:true,
      beforeBlock:'minecraft:end_portal_frame[eye=false,facing=north]',afterBlock:'minecraft:end_portal_frame[eye=true,facing=north]',
      hitPoint:{x:2.5,y:3.8125,z:1.5},changed:true,consumedCount:1});
  assert.ok(matchesTreatment(facts,'achieved',request));
  for(const altered of [{consumedCount:0},{durabilityUsed:1},{mature:false},{item:'minecraft:bone_meal'}])
    assert.equal(matchesTreatment({...facts,...altered},'achieved',request),false);
});

test('只点燃未点亮且不含水的营火和蜡烛，保留朝向、信号和根数，拒绝对空气或普通方块操作',()=>{
  for(const name of ['campfire','soul_campfire','candle','blue_candle']){
    const before=block(name,{lit:'false',waterlogged:'false'}),p=before.properties;
    const plan=planTreatment('light',before,null,'east');assert.ok(plan.ok);
    const lit=block(name,{...p,lit:'true'});
    const replaced=block(name,{...p,lit:'true',...name.endsWith('candle')?
      {candles:p.candles==='1'?'2':'1'}:{signal_fire:p.signal_fire==='true'?'false':'true'}});
    assert.equal(treatmentEffect(plan,lit).changed,true);
    assert.equal(treatmentEffect(plan,replaced).changed,null);
    assert.equal(treatmentEffect(plan,air).changed,null);
    for(const target of [air,stone,lit,block(name,{...p,waterlogged:'true'}),block('candle_cake')])
      assert.equal(planTreatment('light',target,air,'up').ok,false);
  }
  assert.equal(treatmentForItem('minecraft:flint_and_steel'),'light');
  const lighter=tool('flint_and_steel',63,64);
  assert.equal(chooseTreatmentItem('light',[meal(1),tool('iron_hoe',0),lighter]),2);
  assert.deepEqual(treatmentCost(lighter,null),{consumedCount:1,durabilityUsed:1,broken:true});
});

test('开垦分清耕地与泥土，普通土壤须确认上方空气，缠根泥土可从下方除根',()=>{
  for(const name of ['dirt','grass_block','dirt_path']){
    const target=block(name),plan=planTreatment('till',target,air,'east');
    assert.ok(plan.ok);assert.equal(plan.expected,'minecraft:farmland');
    assert.equal(treatmentEffect(plan,block('farmland',{moisture:'7'})).changed,true);
    assert.equal(treatmentEffect(plan,target).changed,false);
    assert.equal(treatmentEffect(plan,{name:'minecraft:farmland',properties:{moisture:'8'}}).changed,null);
    assert.deepEqual(planTreatment('till',target,air,'down'),{ok:false,reason:'wrong_face'});
    assert.deepEqual(planTreatment('till',target,null,'up'),{ok:false,reason:'unknown'});
    assert.deepEqual(planTreatment('till',target,stone,'up'),{ok:false,reason:'blocked_above'});
  }
  const coarse=planTreatment('till',block('coarse_dirt'),air,'up');
  assert.ok(coarse.ok);assert.equal(coarse.expected,dirt.name);
  const roots=planTreatment('till',rooted,stone,'down');
  assert.ok(roots.ok);assert.equal(treatmentEffect(roots,dirt).changed,true);
  assert.equal(treatmentEffect(roots,stone).changed,null);
  assert.equal(planTreatment('till',block('podzol'),air,'up').ok,false);
});

test('造土径检查目标和点击面，其他方块或上方阻挡不能放行',()=>{
  const path=block('dirt_path');
  for(const name of ['grass_block','dirt','podzol','coarse_dirt','mycelium','rooted_dirt']){
    const target=block(name);
    const plan=planTreatment('path',target,block('cave_air'),'north');
    assert.ok(plan.ok);assert.equal(treatmentEffect(plan,path).changed,true);
    assert.equal(planTreatment('path',target,air,'down').ok,false);
    assert.equal(planTreatment('path',target,block('water'),'up').ok,false);
  }
  assert.deepEqual(planTreatment('path',path,air,'up'),{ok:false,reason:'wrong_target'});
  assert.deepEqual(planTreatment('path',{name:'minecraft:grass_block',properties:{}},air,'up'),{ok:false,reason:'unknown'});
  assert.equal(planTreatment('path',null,air,'up').ok,false);
});

test('四种作物按各自年龄上限验收，增长、已成熟和未知分开，拒绝再次催熟满龄作物',()=>{
  for(const [name,max] of /** @type {const} */([['wheat',7],['carrots',7],['potatoes',7],['beetroots',3]])){
    const start=crop(name,1),plan=planTreatment('fertilize',start,null,'down');
    assert.ok(plan.ok);assert.equal(plan.ageBefore,1);assert.equal(plan.maxAge,max);
    assert.deepEqual(treatmentEffect(plan,start),{changed:false,ageAfter:1,mature:false});
    const next=name==='beetroots'?2:3;
    assert.deepEqual(treatmentEffect(plan,crop(name,next)),{changed:true,ageAfter:next,mature:false});
    const ripe=crop(name,max),almost=planTreatment('fertilize',crop(name,max-1),null,'up');
    assert.ok(almost.ok);
    assert.deepEqual(treatmentEffect(almost,ripe),{changed:true,ageAfter:max,mature:true});
    assert.deepEqual(planTreatment('fertilize',ripe,null,'up'),{ok:false,reason:'mature'});
    assert.equal(treatmentEffect(plan,crop(name,0)).changed,null);
    assert.equal(treatmentEffect(plan,null).changed,null);
    assert.equal(treatmentEffect(plan,dirt).mature,null);
    for(const age of ['',String(max+1),'01','-1']){
      const invalid={name:start.name,properties:{age}};
      assert.equal(planTreatment('fertilize',invalid,air,'up').ok,false);
      assert.equal(treatmentEffect(plan,invalid).ageAfter,null);
    }
  }
  assert.equal(planTreatment('fertilize',block('nether_wart'),null,'up').ok,false);
});

test('按有效组件及明确物品限定选装，忽略错误种类、缺损组件和已耗尽工具',()=>{
  const hoe=tool('wooden_hoe',0),iron=tool('iron_hoe',3,250);
  const mixed=[null,tool('wooden_hoe',59),tool('wooden_shovel',1),hoe,iron,meal(1)];
  assert.equal(chooseTreatmentItem('till',mixed),3);
  assert.equal(chooseTreatmentItem('till',mixed,'iron_hoe'),4);
  assert.equal(chooseTreatmentItem('till',mixed,'minecraft:iron_hoe'),4);
  assert.equal(chooseTreatmentItem('till',mixed,'stone_hoe'),null);
  assert.equal(chooseTreatmentItem('path',mixed),2);
  assert.equal(chooseTreatmentItem('fertilize',mixed),5);
  assert.equal(chooseTreatmentItem('fertilize',mixed,'iron_hoe'),null);
  const invalid=[tool('copper_hoe',0),tool('wooden_hoe',-1),tool('wooden_hoe',0,0),
    {...hoe,count:2},{...hoe,components:hoe.components.slice(0,2)},{...hoe,components:[...hoe.components,hoe.components[1]]}];
  assert.equal(chooseTreatmentItem('till',invalid),null);
  assert.equal(chooseTreatmentItem('fertilize',[meal(0),meal(65)]),null);
});

test('工具损耗与地形独立核实，未损耗、不可损坏、末耐久消失及组件变化分别处理',()=>{
  const start=tool('wooden_hoe',4);
  assert.deepEqual(treatmentCost(start,start),{consumedCount:0,durabilityUsed:0,broken:false});
  assert.deepEqual(treatmentCost(start,tool('wooden_hoe',5)),{consumedCount:0,durabilityUsed:1,broken:false});
  const plan=planTreatment('till',dirt,air,'up');
  assert.ok(plan.ok);assert.equal(treatmentEffect(plan,dirt).changed,false);
  const last=tool('wooden_shovel',58),permanent=tool('wooden_shovel',58,59,true);
  assert.deepEqual(treatmentCost(last,null),{consumedCount:1,durabilityUsed:1,broken:true});
  assert.deepEqual(treatmentCost(permanent,permanent),{consumedCount:0,durabilityUsed:0,broken:false});
  assert.deepEqual(treatmentCost(permanent,null),unknown);
  assert.deepEqual(treatmentCost(tool('wooden_shovel',57,59,true),permanent),unknown);
  for(const next of [null,tool('wooden_shovel',5),tool('wooden_hoe',3),tool('wooden_hoe',6),tool('wooden_hoe',5,60),
    {...start,components:[...start.components,{type:'minecraft:custom_model_data',value:1}]}])
    assert.deepEqual(treatmentCost(start,next),unknown);
});

test('骨粉实耗不代表甜菜生长或成熟，原槽减少两份或被替换时不确认一份实耗',()=>{
  const plant=crop('beetroots',2),plan=planTreatment('fertilize',plant,null,'up');
  assert.ok(plan.ok);
  const used={consumedCount:1,durabilityUsed:null,broken:null};
  assert.deepEqual(treatmentCost(meal(3),meal(2)),used);
  assert.deepEqual(treatmentCost(meal(1),null),used);
  assert.deepEqual(treatmentCost(meal(3),meal(3)),{...used,consumedCount:0});
  assert.deepEqual(treatmentEffect(plan,plant),{changed:false,ageAfter:2,mature:false});
  assert.deepEqual(treatmentCost(meal(3),meal(1)),unknown);
  assert.deepEqual(treatmentCost(meal(3),null),unknown);
  assert.deepEqual(treatmentCost(meal(3),{...meal(2),id:'minecraft:bone'}),unknown);
});
