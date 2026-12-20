import test from 'node:test';
import assert from 'node:assert/strict';
import { buildKey,structureRequest } from '../src/contracts/build.js';
import { surveyBuild,trackBuildSite } from '../src/rules/buildSite.js';
import { approachBuild,buildOrder,jumpClearance } from '../src/bootstrap/buildApproach.js';
import { waitForFenceLinks } from '../src/bootstrap/buildControl.js';
import { placeDuringJump } from '../src/bootstrap/buildJump.js';
import { createActionResult } from '../src/contracts/action-result.js';
import { FakeClock } from './helpers/fakeClock.js';
import { chooseTreatmentItem,treatmentCost } from '../src/inventory/treatmentItem.js';

/** @typedef {import('../src/contracts/build.js').Point} Point */
/** @typedef {import('../src/contracts/block-rules.js').BlockStateRule} Rule */
const origin={x:-2,y:17,z:0};
const rectangle={...origin,width:3,length:3,item:'oak_planks',intent:'shelter'};
/** @param {string} name @param {Record<string,string>} [properties] */
function rule(name,properties={}){
  return /** @type {Rule} */({name:'minecraft:'+name,stateId:name==='air'?0:name==='stone'?1:name==='oak_fence'?2:3,isAir:name==='air',properties});
}
function terrain(){
  const data=new Map(),air=rule('air'),stone=rule('stone');
  /** @param {Point} p @returns {Rule|null} */
  const read=p=>data.has(buildKey(p))?data.get(buildKey(p)):p.y===16?stone:air;
  /** @param {Point} p @param {Rule|null} value */
  const set=(p,value)=>{data.set(buildKey(p),value);return {position:p,stateId:value?.stateId??-1};};
  return {read,set,air,stone};
}

test('蓝图按地基、目标层和父范围求施工顺序，不把数组次序当作动作次序',()=>{
  const input={...origin,intent:'blueprint',blocks:[{dx:0,dy:1,dz:0,block:'stone'},{dx:1,dy:0,dz:0,block:'dirt'},
    {dx:0,dy:0,dz:0,block:'stone_slab[type=bottom]'}]};
  const plan=structureRequest(input),reversed=structureRequest({...input,blocks:[...input.blocks].reverse()});
  assert.ok(plan);assert.deepEqual(plan,reversed);assert.equal(plan.maxBlocks,3);
  assert.deepEqual(plan.cells[0].state,{name:'minecraft:stone_slab',properties:{type:'bottom',waterlogged:'false'}});
  assert.deepEqual(buildOrder(plan,plan.cells,{x:0,y:17,z:-1}).map(c=>c.item),['minecraft:stone_slab','minecraft:dirt','minecraft:stone']);
  assert.ok(Object.isFrozen(plan.cells[0].state.properties));assert.ok(Object.isFrozen(plan.cells[0].position));
});

test('庇护所四面入口、净空、地基和目标无重叠，保留一整面屋顶',()=>{
  for(const entrance of ['north','south','east','west']){
    const plan=structureRequest({...rectangle,entrance});assert.ok(plan);
    assert.equal(plan.cells.length,23);assert.equal(plan.clear.length,4);assert.equal(plan.foundation.length,9);
    const all=[...plan.cells.map(c=>c.position),...plan.clear,...plan.foundation];
    assert.equal(new Set(all.map(buildKey)).size,36);
    assert.equal(plan.cells.filter(c=>c.position.y===19).length,9);
    const door={x:entrance==='west'?-2:entrance==='east'?0:-1,y:17,z:entrance==='north'?0:entrance==='south'?2:1};
    for(const dy of [0,1])assert.ok(plan.clear.some(p=>buildKey(p)===buildKey({...door,y:17+dy})));
    const scene=terrain();assert.equal(surveyBuild(plan,scene.read).missing.length,23);
    for(const cell of plan.cells)scene.set(cell.position,rule('oak_planks'));
    assert.equal(surveyBuild(plan,scene.read).confirmedCount,23);assert.equal(surveyBuild(plan,scene.read).reason,null);
    scene.set(door,scene.stone);assert.equal(surveyBuild(plan,scene.read).reason,'occupied');
    scene.set(door,scene.air);scene.set(plan.foundation[0],rule('grass_block'));
    assert.equal(surveyBuild(plan,scene.read).reason,null);
    scene.set(plan.foundation[0],rule('magma_block'));assert.equal(surveyBuild(plan,scene.read).reason,'foundation');
    scene.set(plan.foundation[0],scene.air);
    assert.equal(surveyBuild(plan,scene.read).reason,'foundation');
    scene.set(plan.foundation[0],null);assert.equal(surveyBuild(plan,scene.read).reason,'unavailable');
  }
  const largest=structureRequest({...rectangle,width:6,length:6,height:5});assert.ok(largest);assert.equal(largest.cells.length,114);
});

test('保护格只允许原目标已成立，邻接保护对象和未知地形不作为可写空气',()=>{
  const base={...origin,intent:'blueprint',blocks:[{dx:0,dy:0,dz:0,block:'stone'}]};
  const locked=structureRequest({...base,protect:[origin]});assert.ok(locked);
  const scene=terrain();
  assert.equal(surveyBuild(locked,scene.read).reason,'protected');
  scene.set(origin,scene.stone);assert.equal(surveyBuild(locked,scene.read).reason,null);
  const guard=trackBuildSite(locked,scene.read);assert.equal(guard.begin(locked.cells[0],10),false);
  const east={...origin,x:-1},near=structureRequest({...base,protect:[east]});assert.ok(near);
  scene.set(origin,scene.air);scene.set(east,rule('oak_fence'));
  assert.equal(surveyBuild(near,scene.read).reason,'protected');
  scene.set(origin,null);assert.equal(surveyBuild(near,scene.read).reason,'unavailable');
});

test('施工冲突锁存同批改回、未施工格变化、旧序号和列换代，不确认他人的补建',()=>{
  const plan=structureRequest(rectangle);assert.ok(plan);
  const cell=plan.cells[0],p=cell.position;
  for(const issue of ['before','other','corrected','late','column','floor','clear']){
    const scene=terrain(),guard=trackBuildSite(plan,scene.read);
    if(issue!=='before')assert.ok(guard.begin(cell,10));
    if(issue==='before'||issue==='late')guard.observe([scene.set(p,rule('oak_planks'))],10);
    if(issue==='other')guard.observe([scene.set(plan.cells[2].position,rule('oak_planks'))],11);
    if(issue==='corrected'){
      guard.observe([scene.set(p,rule('oak_planks'))],11);
      assert.ok(guard.intact());guard.observe([scene.set(p,scene.air)],12);
    }
    if(issue==='column')guard.column(-1,0);
    if(issue==='floor')guard.observe([scene.set(plan.foundation[1],scene.air)],11);
    if(issue==='clear')guard.observe([scene.set(plan.clear[0],scene.stone)],11);
    guard.end();scene.set(p,scene.air);
    assert.ok(guard.changed(),issue);assert.equal(guard.begin(cell,14),false);
  }
  const scene=terrain(),guard=trackBuildSite(plan,scene.read);
  guard.column(3,0);assert.ok(guard.begin(cell,10));assert.equal(guard.begin(cell,10),false);
  guard.observe([scene.set(p,rule('oak_planks'))],11);assert.ok(guard.intact());guard.end();
  assert.equal(guard.begin(cell,12),false);
});

test('围栏按四个方向逐段核对，不用同名但未连接、浸水或缺失的格子填补闭环',()=>{
  const plan=structureRequest({...rectangle,intent:'fence',item:'oak_fence'});assert.ok(plan);
  assert.equal(plan.cells.length,8);
  const scene=terrain(),all={north:'true',south:'true',east:'true',west:'true',waterlogged:'false'};
  for(const {position} of plan.cells)scene.set(position,rule('oak_fence',all));
  assert.equal(surveyBuild(plan,scene.read).confirmedCount,8);
  for(const key of ['east','south']){
    scene.set(origin,rule('oak_fence',{...all,[key]:'false'}));
    const result=surveyBuild(plan,scene.read);assert.equal(result.reason,'connection');assert.equal(result.confirmedCount,7);
  }
  scene.set(origin,rule('oak_fence',{...all,waterlogged:'true'}));
  assert.equal(surveyBuild(plan,scene.read).reason,'occupied');
  scene.set(origin,scene.air);assert.equal(surveyBuild(plan,scene.read).reason,null);
  const neighbor={...plan.cells[1].position};
  scene.set(neighbor,scene.air);
  const foreign=trackBuildSite(plan,scene.read);assert.ok(foreign.begin(plan.cells[0],18));
  foreign.observe([scene.set(neighbor,rule('oak_fence',all))],19);assert.ok(foreign.changed());
  scene.set(neighbor,rule('oak_fence',{...all,west:'false'}));
  const guard=trackBuildSite(plan,scene.read);assert.ok(guard.begin(plan.cells[0],20));
  guard.observe([scene.set(neighbor,{...rule('oak_fence',all),stateId:30})],21);assert.ok(guard.intact());
  guard.observe([scene.set(plan.cells[2].position,{...rule('oak_fence',all),stateId:31})],22);
  assert.equal(guard.intact(),false);
});

test('选槽前固定蓝图外的支撑状态，支撑换回或所在列重载后不能发包',()=>{
  const plan=structureRequest({...origin,intent:'blueprint',blocks:[{dx:0,dy:0,dz:0,block:'stone'}]});assert.ok(plan);
  const below={...origin,y:16},cell=plan.cells[0];
  for(const issue of ['initial','other','revert','column','unchanged']){
    const scene=terrain(),guard=trackBuildSite(plan,scene.read);
    if(issue==='initial'){
      scene.set(below,rule('magma_block'));assert.equal(guard.support(below,3),false);
    }else{
      assert.ok(guard.support(below,scene.stone.stateId));
      if(issue==='other')scene.set(below,rule('dirt'));
      if(issue==='revert'){
        guard.observe([scene.set(below,rule('magma_block'))],10);
        guard.observe([scene.set(below,scene.stone)],11);
      }
      if(issue==='column')guard.column(-1,0);
    }
    assert.equal(guard.begin(cell,12),issue==='unchanged',issue);
  }
});

test('等待栅栏相邻格的服务端补链，期限、中断和外部改格均结束等待',async()=>{
  const plan=structureRequest({...rectangle,intent:'fence',item:'oak_fence'});assert.ok(plan);
  const all={north:'true',south:'true',east:'true',west:'true',waterlogged:'false'};
  for(const issue of ['late','timeout','abort','external']){
    const scene=terrain(),neighbor=plan.cells[1].position,clock=new FakeClock(),stop=new AbortController();
    for(const cell of plan.cells.slice(1))scene.set(cell.position,rule('oak_fence',all));
    scene.set(neighbor,rule('oak_fence',{...all,west:'false'}));
    const guard=trackBuildSite(plan,scene.read);assert.ok(guard.begin(plan.cells[0],24));
    guard.observe([scene.set(origin,rule('oak_fence',all))],25);
    const context=/** @type {import('../src/contracts/kernel.js').ActionContext} */(
      /** @type {unknown} */({clock,signal:stop.signal,deadlineMonoMs:200}));
    const pending=waitForFenceLinks(plan,scene.read,guard.intact,context);
    assert.equal(clock.pendingCount,1);
    if(issue==='late')guard.observe([scene.set(neighbor,{...rule('oak_fence',all),stateId:30})],26);
    if(issue==='external')guard.observe([scene.set(plan.cells[2].position,scene.air)],26);
    if(issue==='abort')stop.abort();
    clock.advanceTo(issue==='timeout'?200:100);
    const result=await pending;guard.end();
    assert.equal(result.reason===null,issue==='late',issue);
    assert.equal(result.confirmedCount===8,issue==='late',issue);
    assert.equal(guard.changed(),issue==='external',issue);assert.equal(clock.pendingCount,0);
  }
});

test('固定站位不可达时只报告有材料的候选，不指向已经滤掉的缺料格',async()=>{
  const plan=structureRequest({...origin,intent:'blueprint',fixedPosition:true,blocks:[
    {dx:0,dy:0,dz:0,block:'stone'},{dx:15,dy:0,dz:0,block:'oak_planks'}]});assert.ok(plan);
  const scene=terrain(),snapshot=()=>({body:{eyePosition:{...origin,y:18.62}},position:{position:origin},
    attributes:{attributes:[{key:'player.block_interaction_range',value:4.5}]}});
  const domain=/** @type {import('../src/bootstrap/blockInteractionTransport.js').Domain} */(/** @type {unknown} */({
    playerPort:{snapshot},worldPort:{readBlock:(/** @type {Point} */ p)=>({value:{rule:scene.read(p)}})}}));
  const ports=/** @type {import('../src/bootstrap/buildControl.js').BuildPorts} */({});
  const context=/** @type {import('../src/contracts/kernel.js').ActionContext} */({});
  const route=await approachBuild(ports,domain,context,plan,plan.cells.slice(1),()=>true);
  assert.equal(route.reason,'unreachable');assert.equal(route.failed,plan.cells[1]);
});

test('施工接近保留已识别的移动停止原因，未知写入不降级为站位不可达',async()=>{
  const plan=structureRequest({...origin,intent:'blueprint',blocks:[{dx:15,dy:0,dz:0,block:'stone'}]});
  assert.ok(plan);
  const scene=terrain(),snapshot=()=>({body:{eyePosition:{...origin,y:18.62}},identity:{entityId:1},
    position:{position:origin},attributes:{attributes:[{key:'player.block_interaction_range',value:4.5}]}});
  const domain=/** @type {import('../src/bootstrap/blockInteractionTransport.js').Domain} */(/** @type {unknown} */({
    playerPort:{snapshot},worldPort:{readBlock:(/** @type {Point} */ p)=>({value:{rule:scene.read(p)}})},
    entityPort:{readSnapshot:()=>({value:null}),readClientSnapshot:()=>({value:null})}}));
  const context=/** @type {import('../src/contracts/kernel.js').ActionContext} */(/** @type {unknown} */({
    authorizationScope:{permissions:['motion']}}));
  for(const [outcome,message,expected] of /** @type {const} */([
    ['partial','连续位置采样中断，请站稳后重新查看路线。','gap'],
    ['partial','移动输入未生效，请检查角色的移动和视角控制。','noInput'],
    ['partial','其他来源的文字','unreachable'],
    ['unknown','移动输入未生效，请检查角色的移动和视角控制。','unknown']
  ])){
    let count=0;
    const ports=/** @type {import('../src/bootstrap/buildControl.js').BuildPorts} */(/** @type {unknown} */({
      reach:async()=>{count++;return createActionResult(outcome,{sentToServer:true,message});}}));
    const route=await approachBuild(ports,domain,context,plan,plan.cells,()=>true);
    assert.equal(route.reason,expected);assert.equal(route.failed,plan.cells[0]);assert.equal(count,1);
  }
});

test('贴墙起跳前逐列检查整个身体的净空，边界外的屋檐不误挡',()=>{
  const feet={x:0.95,y:17,z:-0.1},box={minX:0.65,maxX:1.25,minZ:-0.4,maxZ:0.2,minY:17,maxY:18.8};
  assert.equal(jumpClearance(feet,box,()=>true),true);
  for(const x of [0,1])for(const z of [-1,0])for(const y of [19,20]){
    assert.equal(jumpClearance(feet,box,p=>p.x!==x||p.z!==z||p.y!==y),false);
  }
  assert.equal(jumpClearance(feet,{...box,maxX:1},p=>p.x!==1),true);
  assert.equal(jumpClearance(feet,null,()=>true),false);
  assert.equal(jumpClearance(feet,{...box,minY:17.5},()=>true),false);
});

test('起跳只在原脚位、真实升高且接近最高点时交接一次，落地未知不改写已确认的扣料',async()=>{
  for(const issue of ['ok','ground','stale','drift','corrected','late','stop','noMotion','unknown','drop','throw']){
    const clock=new FakeClock(),stop=new AbortController();
    const context=/** @type {import('../src/contracts/kernel.js').ActionContext} */(
      /** @type {unknown} */({clock,signal:stop.signal,deadlineMonoMs:350,authorizationScope:{permissions:issue==='noMotion'?[]:['motion']}}));
    let feet=origin,writes=0,starts=0,valid=true;
    /** @type {boolean[]} */const landing=[];
    const target={...origin,y:18.24};
    const confirmed=createActionResult('achieved',{sentToServer:true,placed:true,consumedCount:1});
    const result=await placeDuringJump(context,{current:()=>valid,begin:()=>true,jump:known=>landing.push(known)},{
      ready:()=>true,feet:()=>feet,place:async()=>{writes++;return confirmed;},
      jump:async observe=>{
        starts++;
        feet=target;
        for(const velocityY of [null,NaN,0.12,-0.01])observe({position:target,velocityY,gravity:0.08});
        observe({position:target,velocityY:0,gravity:null});assert.equal(writes,0);
        if(issue==='stale')valid=false;
        if(issue==='ground')feet=origin;
        if(issue==='drift')feet={...target,x:target.x+0.2};
        if(issue==='corrected')feet={...target,y:18.1};
        if(issue==='late')clock.advanceTo(350);
        if(issue==='stop')stop.abort();
        for(let i=0;i<2;i++)observe({position:issue==='corrected'?target:feet,velocityY:0.01,gravity:0.08});
        feet=issue==='drop'?{...origin,y:16}:origin;
        if(issue==='throw')throw new Error('落地回执丢失');
        return createActionResult(issue==='unknown'?'unknown':'achieved',{});
      }
    });
    const allowed=['ok','unknown','drop','throw'].includes(issue);
    assert.equal(starts,issue==='noMotion'?0:1);assert.equal(writes,allowed?1:0,issue);
    assert.deepEqual(landing,starts?[!['unknown','drop','throw'].includes(issue)]:[]);
    if(allowed)assert.equal(result,confirmed);
    else assert.deepEqual(result.data,{sentToServer:false,placed:false,consumedCount:0});
  }
});

test('施工主手只选可用方块，材料消耗要精确匹配同一组件减一',()=>{
  const plain={id:'minecraft:dirt',count:2,components:[{type:'minecraft:max_stack_size',value:64}]};
  const named={...plain,components:[...plain.components,{type:'minecraft:custom_name',value:'保留'}]};
  for(const type of ['food','max_damage','block_entity_data','block_state']){
    const special={...plain,components:[...plain.components,{type:'minecraft:'+type,value:{}}]};
    assert.equal(chooseTreatmentItem('place',[special,plain],plain.id),1);
    assert.equal(chooseTreatmentItem('place',[special],plain.id),null);
  }
  assert.equal(chooseTreatmentItem('place',[{...plain,id:'minecraft:bread'}]),null);
  assert.equal(treatmentCost(plain,{...plain,count:1},false,true).consumedCount,1);
  assert.equal(treatmentCost(plain,{...named,count:1},false,true).consumedCount,null);
  assert.equal(treatmentCost(plain,null,false,true).consumedCount,null);
  assert.equal(treatmentCost({...plain,count:1},null,false,true).consumedCount,1);
  assert.equal(treatmentCost(plain,plain,false,true).consumedCount,0);
});
