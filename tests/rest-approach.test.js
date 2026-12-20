import test from 'node:test';
import assert from 'node:assert/strict';
import { minecraftBlockRules as rules } from '../src/adapters/minecraft/blockRulesData.js';
import { minecraftEntityMath as trig } from '../src/adapters/minecraft/entityCollisionData.js';
import { createBlockObservation } from '../src/bootstrap/blockObservation.js';
import { createRestApproach } from '../src/bootstrap/restApproach.js';
import { createActionResult } from '../src/contracts/action-result.js';
import { FakeClock } from './helpers/fakeClock.js';

/** @typedef {Parameters<typeof createRestApproach>[0]} Ports */
/** @typedef {import('../src/contracts/kernel.js').ActionContext} Context */
/** @typedef {import('../src/contracts/kernel.js').Position} Point */
/** @typedef {import('../src/contracts/block-rules.js').BlockStateRule} Rule */
/** @typedef {import('../src/rules/bedRules.js').RestAction} Action */
/** @typedef {import('../src/bootstrap/restApproach.js').RestApproachInput} Input */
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
  throw new Error('缺少目标方块状态。');
}
const air=block('air'),stone=block('stone'),anchor=block('respawn_anchor',{charges:'2'});
const foot=block('red_bed',{facing:'east',part:'foot',occupied:'false'});
const head=block('red_bed',{facing:'east',part:'head',occupied:'false'});
const near={x:2,y:64,z:0},far={x:7,y:64,z:0},arrival={x:5.5,y:64,z:0.5};
/** @param {Point} p */
const key=p=>p.x+','+p.y+','+p.z;

function fixture(){
  const clock=new FakeClock(),abort=new AbortController();
  const binding={sessionRef:'rest',epoch:1,dimensionEpoch:1,configurationEpoch:1,worldRevision:1};
  const permissions=['interact','view','motion'];
  const context=/** @type {Context} */(/** @type {unknown} */({...binding,clock,deadlineMonoMs:1000,
    signal:abort.signal,executionGeneration:1,authorizationScope:{permissions}}));
  const dim={sessionEpoch:1,configurationEpoch:1,dimensionRef:'minecraft:overworld',minY:-64,worldHeight:384};
  const bodies={value:{binding,entities:[],localVehicleId:null,lastSequence:1}};
  const state={scope:{...binding},feet:{x:0.5,y:64,z:0.5},correction:{},valid:true,reads:0,cost:0,
    bedWorks:true,respawnAnchorWorks:true,move:true,walks:0,accepted:false,outcome:'achieved',hook:()=>{}};
  /** @type {Map<string,Rule>} */const map=new Map();
  /** @param {Point} p @param {Rule} rule */
  function put(p,rule){map.set(key(p),rule);}
  /** @param {Point} p */
  function bed(p){put(p,foot);put({...p,x:p.x+1},head);}
  const domain=/** @type {NonNullable<ReturnType<Ports['getDomain']>>} */(/** @type {unknown} */({
    playerPort:{snapshot:()=>({scope:state.scope,identity:{entityId:1,resolvedDimension:dim},
      position:{position:{...state.feet,yaw:0,pitch:0},replyCompleted:true,lastCorrection:state.correction,revision:1},
      coverage:{player:true},abilities:{gamemode:0},body:{eyePosition:{...state.feet,y:state.feet.y+1.62}},
      attributes:{attributes:[{key:'player.block_interaction_range',value:4.5}]}})},
    entityPort:{readSnapshot:()=>bodies,readClientSnapshot:()=>bodies},
    worldPort:{readDimension:()=>({value:dim,stateRevision:1}),hasColumn:()=>true,receiveSequence:()=>1,
      readDimensionProperties:()=>({value:{bedWorks:state.bedWorks,respawnAnchorWorks:state.respawnAnchorWorks}}),
      readBorder:()=>({stateRevision:1,value:{bounds:{minX:-100,maxX:100,minZ:-100,maxZ:100}}}),
      readBlock(/** @type {Point} */ p){
        state.reads++;
        if(state.cost)clock.advanceTo(clock.time+state.cost);
        const rule=map.get(key(p))??air;
        return {value:{position:p,stateId:rule.stateId,rule},stateRevision:1,epoch:1,dimensionEpoch:1};
      }}
  }));
  const getDomain=()=>domain;
  const visible=createBlockObservation({getDomain,clock,trig,getSession:()=>({...binding,state:'ready',
    gameVersion:'1.21.1',dimensionRef:dim.dimensionRef,executionGeneration:1,isolated:false})}).read;
  const service=createRestApproach({getDomain,trig,visible,valid:c=>c===context&&state.valid,
    async reach(target,owner,stance){
      state.walks++;
      state.accepted=owner===context&&target.x===far.x+0.5&&stance.current()&&stance.accept(arrival);
      if(state.outcome==='throw')throw new Error('移动中断');
      if(state.move)state.feet=arrival;
      state.hook();
      return createActionResult(state.outcome==='unknown'?'unknown':'achieved',
        {arrived:state.outcome==='achieved',sentToServer:true,position:state.feet,message:null});
    }});
  const run=(/** @type {Input} */ input,/** @type {Action} */ action='sleep')=>service.approach(input,action,context);
  return {state,clock,abort,permissions,run,put,bed};
}

test('精确点击床头不改成床尾，另一半失效后守卫不能恢复；被墙遮住时不换床',async()=>{
  const f=fixture();f.bed(near);f.bed({x:0,y:64,z:2});
  const target={...near,x:3},result=await f.run(target);
  assert.ok(result.ok&&result.plan.kind==='bed');assert.deepEqual(result.target,target);
  assert.deepEqual(result.plan.foot,near);assert.equal(result.approach,null);assert.ok(result.current());
  f.put(near,stone);assert.ok(!result.current());f.put(near,foot);assert.ok(!result.current());
  f.put({x:1,y:64,z:0},stone);f.put({x:1,y:65,z:0},stone);
  const hidden=await f.run(target);
  assert.ok(!hidden.ok);assert.equal(hidden.reason,'not_visible');assert.equal(f.state.walks,0);
  const other=await f.run({});
  assert.ok(other.ok);assert.deepEqual(other.target,{x:0,y:64,z:2});
});

test('自动选择遵循球形半径和距离，设点、充能及睡眠只选当前维度允许的设施',async()=>{
  const f=fixture(),p={x:0,y:64,z:3};f.bed(near);f.put(p,anchor);
  const short=await f.run({radius:1});assert.ok(!short.ok);assert.equal(short.reason,'not_found');
  const set=await f.run({radius:3},'set');assert.ok(set.ok);assert.deepEqual(set.target,near);
  const charge=await f.run({radius:3},'charge');assert.ok(charge.ok);assert.deepEqual(charge.target,p);
  f.state.bedWorks=false;
  const allowed=await f.run({},'set');assert.ok(allowed.ok);assert.deepEqual(allowed.target,p);
  const refused=await f.run(near);assert.ok(!refused.ok);assert.equal(refused.reason,'wrong_dimension');
  f.state.respawnAnchorWorks=false;assert.equal(allowed.current(),false);
  assert.equal(f.state.walks,0);
});

test('固定站位和缺少移动权限均不走近，允许接近时复用父动作且只返回移动收据',async()=>{
  const f=fixture();f.bed(far);
  const fixed=await f.run({...far,fixedPosition:true});
  assert.ok(!fixed.ok);assert.equal(fixed.reason,'out_of_reach');assert.equal(fixed.approach,null);
  f.permissions.pop();assert.equal((await f.run({})).ok,false);assert.equal(f.state.walks,0);
  f.permissions.push('motion');
  const result=await f.run({});
  assert.ok(result.ok);assert.deepEqual(result.target,far);assert.equal(f.state.walks,1);assert.ok(f.state.accepted);
  assert.deepEqual(result.approach,{arrived:true,sentToServer:true,position:arrival,message:null});
  assert.ok(!result.uncertain);assert.ok(result.current());
});

test('走近后再次检查原设施、实际眼位、原角色和期限，已发移动不能算作点击',async()=>{
  for(const event of ['unmoved','other','scope','correction','time','cancel','permission','wall']){
    const f=fixture();f.bed(far);
    if(event==='unmoved')f.state.move=false;
    f.state.hook=()=>{
      if(event==='other')f.put({...far,x:8},air);
      if(event==='scope')f.state.scope={...f.state.scope};
      if(event==='correction')f.state.correction={};
      if(event==='time')f.clock.advanceTo(1000);
      if(event==='cancel')f.abort.abort();
      if(event==='permission')f.state.valid=false;
      if(event==='wall'){f.put({x:6,y:64,z:0},stone);f.put({x:6,y:65,z:0},stone);}
    };
    const result=await f.run(far);
    assert.ok(!result.ok,event);assert.equal(result.approach?.sentToServer,true,event);
    assert.equal(result.uncertain,false);assert.equal(f.state.walks,1);
  }
});

test('移动未知或抛错时不重试，也不改选其他设施',async()=>{
  for(const outcome of ['unknown','throw']){
    const f=fixture();f.bed(far);f.bed({x:0,y:64,z:8});f.state.outcome=outcome;
    const result=await f.run({});
    assert.ok(!result.ok);assert.ok(result.uncertain);assert.equal(f.state.walks,1);
    assert.equal(result.approach?.sentToServer,outcome==='unknown'?true:undefined);
  }
});

test('不完整或矛盾的坐标和超限半径均拒绝，按格数及实际耗时让出后响应取消',async()=>{
  const bad=fixture();
  for(const input of [{x:0},{...near,radius:3},{...near,y:64.5},{radius:0},{radius:17}]){
    const result=await bad.run(input);
    assert.ok(!result.ok);assert.equal(result.reason,'invalid');
  }
  assert.equal(bad.state.reads,0);
  for(const cost of [0,3]){
    const f=fixture();f.state.cost=cost;
    const running=f.run({radius:16});
    assert.equal(f.state.reads,cost?3:128);
    f.abort.abort();
    const stopped=await running;
    assert.ok(!stopped.ok);assert.equal(stopped.reason,'stopped');
    assert.equal(f.state.reads,cost?3:128);assert.equal(f.state.walks,0);
  }
});
