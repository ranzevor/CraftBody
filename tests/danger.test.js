import test from 'node:test';
import assert from 'node:assert/strict';
import { validatePlayerResult } from '../src/application/playerResults.js';
import { readDanger } from '../src/perception/danger.js';
import { EntityObservationError } from '../src/contracts/entity-observation.js';

/** @typedef {import('../src/contracts/player-application.js').DangerGround} Ground */
/** @typedef {import('../src/contracts/entity-observation.js').ObservedEntity} Entity */
/** @typedef {import('../src/contracts/entity-observation.js').EntitiesResult} Page */
/** @typedef {import('../src/contracts/kernel.js').Position} Point */
const dimension='minecraft:overworld',center={x:-0.25,y:65,z:0.5};
const feet={x:-1,y:65,z:0},support={x:0,y:64,z:0};

/** @param {string} name @param {number} distance @param {string} [ref] @returns {Entity} */
function mob(name,distance,ref=name){
  return {entityRef:ref,species:'minecraft:'+name,position:{...center,x:center.x+distance},category:'mob',name:null,item:null};
}

/** @param {Entity[]} [entities] @param {string|null} [nextCursor] @returns {Page} */
function page(entities=[],nextCursor=null){
  return {center,dimension,shape:'sphere',radius:8,verticalRadius:8,status:entities.length?'found':'not_found',entities,nextCursor,
    coverage:{strategy:'direct_line_of_sight',complete:!nextCursor,truncated:!!nextCursor,reasons:nextCursor?['truncated']:[]}};
}

function fixture(){
  const abort=new AbortController(),vitals={health:20,food:20,healthObserved:true,foodObserved:true};
  const state={vitals,ground:/** @type {Ground} */({dimension,feet:center,supportingBlockPos:support,onGround:true}),
    foot:'minecraft:air',base:/** @type {string|null} */('minecraft:stone'),
    pages:[page()],seen:/** @type {Point[]} */([]),calls:0,equipmentReads:0};
  const empty={status:'empty',item:null};
  /** @type {Parameters<typeof readDanger>[0]} */
  const ports={
    survival:()=>({status:'partial',survival:vitals}),
    equipment(){
      state.equipmentReads++;
      return {status:'observed',equipment:{head:empty,torso:empty,legs:empty,feet:empty}};
    },
    ground:()=>state.ground,
    block(position,signal){
      assert.equal(signal,abort.signal);
      state.seen.push(position);
      const block=position.y===feet.y?state.foot:state.base;
      return {dimension,position,block,face:block==='minecraft:air'||!block?null:'up',reason:block?null:'not_visible',
        coverage:{strategy:'direct_line_of_sight',complete:!!block}};
    },
    list(request,signal,origin){
      state.calls++;
      assert.equal(signal,abort.signal);assert.equal(origin,'feet');
      assert.equal(request.shape,'sphere');assert.equal(request.radius,8);assert.equal(request.limit,16);
      assert.equal(request.category,'mob');
      return state.pages[Number(request.cursor??0)];
    }
  };
  const read=(/** @type {Partial<typeof ports>} */ changes={})=>readDanger({...ports,...changes},abort.signal);
  return {state,ports,read,abort};
}

test('危险回执不得把缺失读数改成低危，也不接受错类、重复和越界的威胁',()=>{
  const {state,read}=fixture();
  const check=(/** @type {object} */ data)=>validatePlayerResult('observe_world',{kind:'result',outcome:'achieved',data},'danger');
  const safe=read();assert.equal(safe.level,'low');assert.ok(check(safe));
  const absent=read({ground:()=>null});
  assert.equal(absent.level,null);assert.ok(check(absent));
  assert.throws(()=>check({...absent,level:'low'}),/契约/);
  state.vitals.health=5;assert.ok(check(read({ground:()=>null})));
  for(const change of [{complete:false},{health:null},{food:null},{health:10},{onGround:null},
    {groundError:'expired'},{feetBlock:'minecraft:lava'},{supportBlock:'minecraft:air'},{supportBlock:null}]){
    assert.throws(()=>check({...safe,...change}),/契约/);
  }
  const row=mob('creeper',4),medium={...safe,level:'medium',threats:[row]};
  assert.ok(check(medium));
  for(const threats of [[row,row],[mob('creeper',4.1)],[mob('skeleton',8.01)],[mob('cow',2)],
    [{...row,category:'player'}],[{...row,item:'minecraft:stone'}]]){
    assert.throws(()=>check({...medium,threats}),/契约/);
  }
});

test('生命值按 5 和 10 分档，缺失来源和非有限值不会采用客户端默认值',()=>{
  const {state,read}=fixture();
  for(const [health,level] of /** @type {const} */([[0,'critical'],[5,'critical'],[5.01,'high'],[10,'high'],[10.01,'low']])){
    state.vitals.health=health;
    assert.equal(read().level,level);
  }
  state.vitals.healthObserved=false;
  assert.equal(read().health,null);assert.equal(read().level,null);
  state.vitals.healthObserved=true;state.vitals.health=NaN;state.pages=[page([mob('zombie',1)])];
  const unknown=read();
  assert.equal(unknown.health,null);assert.equal(unknown.level,null);assert.equal(unknown.threats.length,1);
});

test('食物未同步或超出正常范围不能判低，已接收的有符号整数保留原值',()=>{
  const {state,read}=fixture();
  state.vitals.foodObserved=false;
  assert.equal(read().food,null);assert.equal(read().level,null);
  state.vitals.foodObserved=true;state.vitals.food=-2147483648;
  const value=read();
  assert.equal(value.food,-2147483648);assert.equal(value.level,null);
});

test('负坐标脚部格与实际支撑独立查验，半砖可在脚部同一格',()=>{
  const {state,read}=fixture();
  const value=read();
  assert.deepEqual(state.seen,[feet,support]);assert.deepEqual(value.center,center);
  assert.equal(value.feetBlock,'minecraft:air');assert.equal(value.supportBlock,'minecraft:stone');
  state.seen.length=0;state.foot='minecraft:stone_slab[type=bottom,waterlogged=false]';
  state.ground={...state.ground,feet:{...center,y:65.5},supportingBlockPos:feet};
  state.pages=[{...page(),center:state.ground.feet}];
  const slab=read();
  assert.deepEqual(state.seen,[feet]);assert.equal(slab.supportBlock,state.foot);assert.equal(slab.level,'low');
});

test('悬空、落地未知、支撑缺失或不可见时不猜脚下方块',()=>{
  const {state,read}=fixture();
  for(const onGround of [false,null,true]){
    state.ground={...state.ground,onGround,supportingBlockPos:onGround===true?null:support};
    const value=read();
    assert.equal(value.level,null);assert.equal(value.onGround,onGround);
    assert.equal(value.supportBlock,null);assert.equal(value.groundError,onGround===false?null:'not_synced');
  }
  assert.deepEqual(state.seen,[feet,feet,feet]);
  state.ground={...state.ground,supportingBlockPos:support};state.base=null;
  assert.equal(read().groundError,'not_visible');assert.equal(read().level,null);
  state.base='minecraft:air';assert.equal(read().supportBlock,null);assert.equal(read().level,null);
});

test('脚部粉雪、实际支撑的灼热状态及熄灭的营火分别判定',()=>{
  const {state,read}=fixture();
  state.foot='minecraft:powder_snow';assert.equal(read().level,'medium');
  state.foot='minecraft:air';state.base='minecraft:campfire[lit=false]';assert.equal(read().level,'low');
  state.base='minecraft:campfire[lit=true]';assert.equal(read().level,'medium');
  state.vitals.health=4;assert.equal(read().level,'critical');
});

test('三维距离包括 4、5、8 格边界，凋灵骷髅不沿用骷髅的远距范围',()=>{
  const {state,read}=fixture();
  state.pages=[page([mob('creeper',4),mob('creeper',4.01,'outside'),mob('wither_skeleton',5),mob('zombie',5.01),
    mob('wither_skeleton',5.01,'far'),mob('skeleton',8),mob('skeleton_horse',2),mob('enderman',1),
    {...mob('spider',0),position:{...center,y:center.y+5.01}}])];
  const value=read();
  assert.deepEqual(value.threats.map(row=>row.entityRef),['creeper','wither_skeleton','skeleton']);
  assert.equal(value.level,'medium');assert.equal(state.equipmentReads,0);
});

test('普通猪灵只核实已装备金甲，未知装备不推断敌意，猪灵蛮兵单独判定',()=>{
  const {state,read}=fixture();
  state.pages=[page([mob('piglin',4),mob('piglin',5,'next')])];
  assert.equal(read().threats.length,2);assert.equal(state.equipmentReads,1);
  const worn=()=>({status:'partial',equipment:{head:{status:'resolved',item:{id:'minecraft:golden_helmet'}}}});
  assert.equal(read({equipment:worn}).threats.length,0);
  const unknown=read({equipment:()=>({status:'unavailable',equipment:null})});
  assert.equal(unknown.level,null);assert.deepEqual(unknown.threats,[]);
  state.pages=[page([mob('piglin_brute',5)])];
  assert.equal(read({equipment:worn}).level,'medium');
});

test('范围内续页查找实际威胁，未能查完和异常续页不误报低危',()=>{
  const {state,read,ports}=fixture();
  state.pages=[page([mob('cow',1)],'1'),page([mob('zombie_villager',5)])];
  assert.equal(read().level,'medium');assert.equal(state.calls,2);
  const expired=read({list:(request,signal,origin)=>{
    if(request.cursor)throw new EntityObservationError('cursorExpired');
    return ports.list(request,signal,origin);
  }});
  assert.equal(expired.level,null);assert.equal(expired.complete,false);
  state.pages=[{...page(),status:'inconclusive',coverage:{...page().coverage,complete:false,reasons:['not_loaded']}}];
  assert.equal(read().level,null);
  state.pages=Array.from({length:4},(_,i)=>page([mob('cow',1,'cow'+i)],String(i+1)));
  state.calls=0;
  const partial=read();
  assert.equal(state.calls,4);assert.equal(partial.complete,false);assert.equal(partial.level,null);
});

test('扫描先遇到其他类别产生截断空页时，后页的可见威胁仍须参与分档',()=>{
  const {state,read}=fixture(),threat=mob('creeper',4);
  state.pages=[{...page([],'1'),status:'inconclusive'},page([threat])];
  const found=read();
  assert.equal(state.calls,2);
  assert.deepEqual(found.threats,[threat]);assert.equal(found.complete,true);assert.equal(found.level,'medium');
  state.pages=[{...page([],'1'),status:'inconclusive',coverage:{
    strategy:'direct_line_of_sight',complete:false,truncated:true,reasons:['not_loaded','truncated']}},page()];
  const gap=read();
  assert.equal(gap.complete,false);assert.equal(gap.level,null);
});

test('威胁数量有界，页外实体和跨维度事实不返回，额外字段不进入玩家结果',()=>{
  const {state,read}=fixture();
  const rows=Array.from({length:16},(_,i)=>({...mob('zombie',1,String(i)),internal:'diagnostic'}));
  state.pages=[page(rows,'1'),page([mob('creeper',2)])];
  const value=read();
  assert.equal(value.complete,false);assert.equal(value.level,'medium');assert.equal(value.threats.length,16);
  assert.deepEqual(value.threats[0],mob('zombie',1,'0'));
  for(const invalid of [page([mob('skeleton',8.01)]),{...page([mob('zombie',1)]),dimension:'minecraft:the_nether'}]){
    state.pages=[invalid];
    const result=read();
    assert.equal(result.complete,false);assert.equal(result.level,null);assert.deepEqual(result.threats,[]);
  }
});

test('脚位换代或中途取消时丢弃旧角色的观察结果',()=>{
  const {state,read,ports,abort}=fixture();
  state.pages=[page([mob('creeper',2)])];
  const changed=read({ground:()=>state.calls?{...state.ground,dimension:'minecraft:the_end'}:state.ground});
  assert.equal(changed.groundError,'expired');assert.equal(changed.center,null);assert.deepEqual(changed.threats,[]);
  const cancelled=read({block:(position,signal)=>{abort.abort();return ports.block(position,signal);}});
  assert.equal(cancelled.level,null);assert.equal(cancelled.health,null);assert.equal(state.calls,1);
});
