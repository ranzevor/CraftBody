import test from 'node:test';
import assert from 'node:assert/strict';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { isWalkingTarget, walkingPreviewSchema } from '../src/contracts/walking.js';
import { atWalkingGoal, findWalkingPath } from '../src/world/walkingPath.js';
import { createWalkingSurface } from '../src/world/walkingSurface.js';
import { createBlockApproach } from '../src/bootstrap/blockApproach.js';
import { createBlockObservation } from '../src/bootstrap/blockObservation.js';
import { pickBlockTarget } from '../src/bootstrap/blockInteractionTransport.js';
import { createActionResult } from '../src/contracts/action-result.js';
import { createFluidEnvironmentQuery } from '../src/physics/fluidEnvironmentQuery.js';
import { preparePlayerTravel, finishPlayerTravel, waterTravelFactors } from '../src/physics/playerTravel.js';
import { swimFrame } from '../src/physics/swimSteering.js';
import { createWalkingPreview } from '../src/bootstrap/walkingPreview.js';
import { createChunkWorld } from '../src/world/chunkWorld.js';
import { createPlayerAttributes } from '../src/world/playerAttributes.js';
import { createEntityClientStore } from '../src/physics/entityClientStore.js';
import { createEntityCollisionQuery } from '../src/physics/entityCollisionQuery.js';
import { minecraftBlockRules as rules } from '../src/adapters/minecraft/blockRulesData.js';
import { minecraftBlockMotion as motion } from '../src/adapters/minecraft/blockMotionData.js';
import { minecraftEntityTypes } from '../src/adapters/minecraft/entityTypeData.js';
import { minecraftEntityMath as math,minecraftShulkerSupplier } from '../src/adapters/minecraft/entityCollisionData.js';
import { FakeClock } from './helpers/fakeClock.js';

/** @typedef {import('../src/contracts/walking.js').Point} Point */
/** @typedef {import('../src/contracts/walking.js').WalkingTarget} Target */
/** @typedef {import('../src/contracts/kernel.js').WorldReadContext} Context */
const validate=new Ajv2020({strict:true}).compile(walkingPreviewSchema);
const origin={x:8.5,y:1,z:3.5},next={...origin,z:4.5},goal={...origin,z:7.5};
/** @param {string} name */
function state(name){
  const rule=rules.stateByName?.(name);
  assert.ok(rule);
  return rule.stateId;
}

/** @param {import('node:test').TestContext} t @param {number} [floor] @param {number} [timeout] */
function fixture(t,floor=0,timeout=10000){
  const clock=new FakeClock(),controller=new AbortController();
  const binding={sessionRef:'walker',epoch:1,configurationEpoch:1,dimensionEpoch:1,worldRevision:1};
  const scope={...binding,entityRevision:1};
  const dimension={sessionEpoch:1,configurationEpoch:1,dimensionRef:'minecraft:overworld',dimensionTypeRef:'minecraft:overworld',
    dimensionTypeId:0,minY:floor,worldHeight:16,logicalHeight:16};
  /** @type {import('../src/contracts/kernel.js').SessionSnapshot} */
  const session={...binding,state:'ready',gameVersion:'1.21.1',dimensionRef:dimension.dimensionRef,executionGeneration:1,isolated:false};
  const context=Object.freeze({...binding,executionGeneration:1,signal:controller.signal,clock,deadlineMonoMs:timeout,
    contextRef:'walking',operationRef:'walking',parentContextRef:null,operationDeadlineMonoMs:timeout,
    authorizationScope:{botRef:'walk',permissions:['motion','view','window','interact']}});
  let sequence=0,connected=true;
  /** @type {(context:Context)=>boolean} */let permitted=()=>false;
  const options={binding,clock,isCurrent:()=>connected,validateRead:/** @param {Context} c */c=>c===context||permitted(c)};
  const world=createChunkWorld({...options,dimension,biomeRefs:['minecraft:plains'],blockStateCount:rules.stateCount,blockRules:rules});
  const entities=createEntityClientStore({...options,types:minecraftEntityTypes,localEntityId:7,math,shulkerSupplier:minecraftShulkerSupplier});
  t.after(()=>{world.dispose();entities.dispose();});
  assert.ok(entities.clientPort);
  const collisions=createEntityCollisionQuery({binding,world:world.readPort,entities:entities.clientPort,localEntityId:7,clock});
  /** @param {number} x @param {number} z */
  function column(x,z){
    const blockStates=new Uint32Array(4096);blockStates.fill(state('stone'),0,256);
    world.replaceColumn({x,z,sections:[{nonAirBlockCount:256,blockStates,biomes:new Uint32Array(64)}],
      heightmaps:{type:'compound',value:{}},blockEntities:[],light:{sky:[],block:[]}},++sequence);
  }
  column(0,0);
  world.applyBorder({kind:'initialize',centerX:0,centerZ:0,fromDiameter:256,toDiameter:256,durationMs:0n,
    maxCoordinate:29999984,warningBlocks:3,warningTime:7},++sequence);
  /** @param {number} x @param {number} y @param {number} z @param {string|number} block */
  function set(x,y,z,block){
    world.changeBlocks([{position:{x,y,z},stateId:typeof block==='number'?block:state(block)}],++sequence);
  }
  /** @param {Point} position */
  function boat(position){
    const type=Array.from({length:minecraftEntityTypes.typeCount},(_,i)=>minecraftEntityTypes.typeById(i)).find(row=>row.name==='minecraft:boat');
    assert.ok(type);
    entities.apply({kind:'spawn',sequence:++sequence,entityId:12,uuid:'01234567-89ab-4cde-8123-456789abcdef',typeId:type.typeId,
      position,rotation:{yaw:0,pitch:0,headYaw:0},velocity:{x:0,y:0,z:0},spawnData:0,experience:null});
  }
  const attributes=[{key:'generic.movement_speed',value:0.1},{key:'generic.step_height',value:0.6}];
  const player={scope,coverage:{player:true},deathObserved:false,abilities:{gamemode:0,client:{flying:false}},
    position:{revision:1,source:'physics',position:{...origin},velocity:{y:0},replyCompleted:true},
    body:{revision:1,scale:1,pose:0,boundingBox:{},dimensions:{eyeHeight:1.62}},
    metadataFlags:{shared:{fallFlying:false,swimming:false},living:{}},attributes:{attributes,lastSequence:1},effects:{effects:[],revision:1},
    metadata:{lastSequence:1,lastOrdinal:0,entries:/** @type {{key:number,name:string,type:string,source:{kind:string},value:number}[]} */([])}};
  /** @param {Point} p @param {number} [pose] */
  function move(p,pose=0){
    const radius=Math.fround(0.6)/2;
    player.position.position={...p};player.position.revision++;
    player.body.revision++;player.body.pose=pose;
    player.body.boundingBox={minX:p.x-radius,maxX:p.x+radius,minY:p.y,maxY:p.y+Math.fround(pose===5?1.5:1.8),minZ:p.z-radius,maxZ:p.z+radius};
  }
  move(origin);
  /** @type {Point[]} */const reads=[];
  /** @type {Context[]} */const tokens=[];
  const hooks={onRead:()=>{}};
  /** @type {import('../src/bootstrap/walkingPreview.js').WalkingDomain} */
  const domain={
    playerPort:{snapshot:()=>/** @type {import('../src/contracts/player-entity.js').PlayerEntitySnapshot} */(/** @type {unknown} */(player))},
    worldPort:{...world.readPort,readFluid:createFluidEnvironmentQuery({world:world.readPort,physics:motion,clock}).query,
      receiveSequence:()=>sequence,readBlock(p,c){
      tokens.push(c);reads.push(p);
      const observed=world.readPort.readBlock(p,c);
      hooks.onRead();return observed;
    }},
    entityPort:{readCollisions:collisions.query,readClientSnapshot:entities.clientPort.readSnapshot}
  };
  const walking=createWalkingPreview({clock,rules,motion,getSession:()=>session,getDomain:()=>connected?domain:null});
  permitted=walking.validate;
  /** @param {Target} [target] */
  function preview(target=goal){
    const value=walking.preview(target,controller.signal);
    assert.ok(validate(value),JSON.stringify(validate.errors));
    return value;
  }
  return {walking,preview,context,world,clock,controller,session,move,set,boat,column,player,attributes,reads,tokens,hooks,domain,entities,
    allowRead:(/** @type {(c:Context)=>boolean} */ read)=>{permitted=c=>walking.validate(c)||read(c);},
    tick:entities.clientPort.tick,disconnect:()=>{connected=false;}};
}

/** @param {import('node:test').TestContext} t */
function approachFixture(t){
  const f=fixture(t),target={x:8,y:1,z:12};
  f.set(target.x,target.y,target.z,'chest');
  f.attributes.push({key:'player.block_interaction_range',value:4.5});
  const state={generation:0,scope:f.player.scope,window:null};
  const actor=()=>({...f.player,identity:{entityId:7,resolvedDimension:{dimensionRef:f.session.dimensionRef}},
    body:{...f.player.body,eyePosition:{...f.player.position.position,y:f.player.position.position.y+1.62}},
    position:{...f.player.position,position:{...f.player.position.position,yaw:0,pitch:0}}});
  const domain=/** @type {Parameters<typeof pickBlockTarget>[0]} */(/** @type {unknown} */({
    ...f.domain,playerPort:{snapshot:actor},inventoryPort:{window:()=>({...state})},
    entityPort:{...f.domain.entityPort,readSnapshot:f.entities.readSnapshot,readPlayerMode:()=>null}}));
  const visible=createBlockObservation({clock:f.clock,getSession:()=>f.session,getDomain:()=>domain,trig:math});
  f.allowRead(visible.validate);
  let openings=0,attempts=0;
  /** @type {Point[]} */const route=[];
  const hooks={beforeArrival:()=>{},open:()=>{},unknown:false,controlled:false};
  const approach=createBlockApproach({
    getDomain:()=>domain,trig:math,visible:visible.read,
    withControls:async(ctx,run)=>{
      assert.equal(ctx,f.context);hooks.controlled=true;
      return run(/** @type {import('../src/contracts/kernel.js').ControlLease} */({state:'granted'}));
    },
    valid:context=>context===f.context&&!context.signal.aborted&&context.clock.nowMonoMs()<context.deadlineMonoMs,
    reach:async(goal,context,stance)=>{
      attempts++;
      assert.equal(context,f.context);
      const plan=f.walking.plan(goal,context,stance);
      if(!plan.route)return createActionResult('unmet',{arrived:false,position:null,sentToServer:false,message:'没有可用脚位。'});
      route.push(...plan.route);
      const end=route.at(-1);
      assert.ok(end&&stance.accept(end));
      hooks.beforeArrival();
      f.move(end);
      const arrived=stance.current()&&!hooks.unknown;
      return createActionResult(hooks.unknown?'unknown':arrived?'achieved':'partial',
        {position:end,sentToServer:true,arrived,message:arrived?null:'接近中断。'});
    },
    open:async(point,context,expected,current)=>{
      openings++;
      assert.equal(context,f.context);
      assert.deepEqual(point,target);
      hooks.open();
      const ray=pickBlockTarget(domain,point,context,true,math,{menuOnly:true});
      if(expected&&ray.hit)assert.equal(expected,ray.hit.block);
      const reason=current&&!current()?'targetChanged':ray.reason;
      return createActionResult(reason?'unmet':'achieved',{position:point,block:ray.hit?.block??null,face:ray.hit?.face??null,
        hitPoint:ray.hit?.point??null,hand:'main',sentToServer:!reason,windowRef:reason?null:'chest',reason});
    }
  });
  return {...f,domain,target,state,hooks,approach,route,get openings(){return openings;},get attempts(){return attempts;},
    call:(fixed=false)=>approach.interact(target,f.context,fixed)};
}

test('普通步行不穿过下界传送门，专用路线只允许锁定的两格，门旁其他格仍受阻',t=>{
  const f=fixture(t),id=state('nether_portal');
  for(const x of [8,9])for(const y of [1,2])f.set(x,y,4,id);
  const portal={x:8,y:1,z:4,stateId:id};
  const graph=(/** @type {typeof portal|undefined} */ gate)=>createWalkingSurface({
    context:f.context,readBlock:f.world.readPort.readBlock,rules,motion,portal:gate,
    bounds:{minX:1,maxX:15,minZ:1,maxZ:15},entityBoxes:[],revision:f.world.snapshot().revision,
    minY:0,maxY:16,width:0.6,height:1.8,speed:0.1,stepHeight:0.6,check:()=>{}
  });
  assert.equal(graph(undefined).step(origin,next.x,next.z),'unsupported');
  assert.equal(graph({...portal,stateId:id+1}).step(origin,next.x,next.z),'unsupported');
  const pass=graph(portal).step(origin,next.x,next.z);
  assert.ok(typeof pass!=='string',String(pass));assert.deepEqual(pass.point,next);
  assert.equal(graph(portal).step({...origin,x:9.5},9.5,4.5),'unsupported');
  f.set(8,2,4,'stone');assert.equal(graph(portal).step(origin,next.x,next.z),'obstructed');
});

test('工作站访问先核对类型与来源，再步行和持有窗口租约。到达后未加工保留移动',async t=>{
  for(const cause of ['closed','fixed','recipe','wrong','done','late']){
    const f=approachFixture(t);
    f.set(f.target.x,f.target.y,f.target.z,'crafting_table');
    let current=true,entered=0;
    f.hooks.beforeArrival=()=>{
      assert.equal(f.hooks.controlled,false);
      if(cause==='recipe')current=false;
    };
    if(cause==='closed')current=false;
    const result=await f.approach.visit(f.target,f.context,{
      current:()=>current,fixedPosition:cause==='fixed',
      accepts:block=>cause!=='wrong'&&block==='minecraft:crafting_table',
      reject:(reason,state)=>createActionResult(state,{reason,workstation:f.target}),
      run:async(lease,block,guard)=>{
        entered++;
        assert.equal(lease.state,'granted');assert.equal(block,'minecraft:crafting_table');
        assert.ok(guard());assert.equal(f.hooks.controlled,true);
        if(cause==='late'){
          current=false;assert.equal(guard(),false);
          return createActionResult('unmet',{reason:'changed'});
        }
        return createActionResult('achieved',{reason:null});
      }
    });
    const walking=['done','recipe','late'].includes(cause);
    const data=/** @type {any} */(result.data);
    assert.equal(result.outcome,cause==='done'?'achieved':walking?'partial':'unmet',cause);
    assert.equal(f.attempts,Number(walking));assert.equal(f.openings,0);
    assert.equal(entered,Number(cause==='done'||cause==='late'));
    assert.equal(!!data.approach,walking);
    if(walking){
      assert.equal(data.approach.sentToServer,true);assert.equal(data.approach.arrived,cause!=='recipe');
    }
  }
});

test('手部由窗口交互租约管理，缺少动作权限或移动权限时不申请步行',async t=>{
  for(const permission of ['motion','view','window','interact']){
    const f=approachFixture(t),permissions=f.context.authorizationScope.permissions;
    permissions.splice(permissions.indexOf(permission),1);
    const result=await f.call();
    assert.equal(result.outcome,'unmet');
    assert.equal(/** @type {any} */(result.data).reason,permission==='motion'?'outOfReach':'notReady');
    assert.equal(f.openings+f.attempts,0);
  }
});

test('可见远箱按原命中距离寻找落脚点，同一父任务用实际新眼位开窗',async t=>{
  const f=approachFixture(t);
  const result=await f.call();
  assert.equal(result.outcome,'achieved',JSON.stringify(result));
  assert.equal(f.attempts,1);assert.equal(f.openings,1);
  const facts=/** @type {any} */(result.data);
  assert.equal(facts.approach.arrived,true);
  assert.equal(facts.approach.sentToServer,true);
  assert.deepEqual(facts.approach.position,f.route.at(-1));
  assert.notDeepEqual(facts.approach.position,f.target);
  assert.equal(facts.block,'minecraft:chest');assert.equal(facts.sentToServer,true);
  assert.equal(facts.windowRef,'chest');
  assert.equal((await f.call()).outcome,'achieved');
  assert.equal(f.attempts,1);assert.equal(f.openings,2);
});

test('固定站位、无适配、遮挡及不安全的必经路段都不会触发自动交互',async t=>{
  for(const reason of ['outOfReach','unsupportedTarget','occluded','approachFailed']){
    const f=approachFixture(t);
    if(reason==='unsupportedTarget')f.set(8,1,12,'stone');
    if(reason==='occluded')for(const h of [1,2,3])f.set(8,h,7,'stone');
    if(reason==='approachFailed')for(let x=0;x<16;x++)f.set(x,0,6,'magma_block');
    const op=await f.call(reason==='outOfReach');
    assert.equal(op.outcome,'unmet',JSON.stringify(op));
    const data=/** @type {any} */(op.data);
    assert.equal(data.reason,reason);
    assert.equal(data.sentToServer,false);
    assert.deepEqual(f.route,[]);
    assert.equal(f.attempts,Number(reason==='approachFailed'));
  }
});

test('接近中目标曾变化、换窗、重载、取消或到期均不续开，移动未确认仍为未知',async t=>{
  for(const kind of ['target','column','window','cancel','deadline','unknown','turn']){
    const f=approachFixture(t);
    const change=()=>f.approach.observeBlocks(f.domain,[{position:f.target,stateId:state('air')},
      {position:f.target,stateId:state('chest')}]);
    f.hooks.beforeArrival=()=>{
      if(kind==='target')change();
      if(kind==='column')f.approach.observeColumn(f.domain,0,0);
      if(kind==='window')f.state.generation++;
      if(kind==='cancel')f.controller.abort();
      if(kind==='deadline')f.clock.advanceTo(f.context.deadlineMonoMs);
      if(kind==='unknown')f.hooks.unknown=true;
    };
    if(kind==='turn')f.hooks.open=change;
    const op=await f.call();
    assert.equal(op.outcome,kind==='unknown'?'unknown':'partial',kind);
    const data=/** @type {any} */(op.data);
    assert.equal(data.sentToServer,false);assert.equal(data.approach.sentToServer,true);
    assert.equal(f.openings,Number(kind==='turn'));
    assert.equal(data.reason,kind==='unknown'?'approachFailed':kind==='window'?'windowChanged':
      ['cancel','deadline'].includes(kind)?'stale':'targetChanged');
  }
});

test('步行坐标、半格高度和水平距离限制与预览结构一致',()=>{
  for(const target of [origin,{...origin,y:-0.5,distance:0.1},{...origin,distance:8}])assert.ok(isWalkingTarget(target));
  for(const change of [{x:Infinity},{y:0.25},{z:NaN},{distance:0},{distance:8.01},{distance:undefined}])
    assert.equal(isWalkingTarget({...origin,...change}),false);
  const valid={target:origin,distance:0.2,route:[],reason:null,mode:'walk',terrainChanges:false,materials:[]};
  assert.equal(validate({...valid,terrainChanges:true}),false);assert.equal(validate({...valid,materials:['stone']}),false);
  assert.ok(validate(valid));assert.equal(validate({...valid,reason:'obstructed'}),false);
  assert.equal(validate({...valid,route:null}),false);assert.equal(validate({...valid,internalRevision:1}),false);
});

test('同一地面预览和动作规划共用脚位，路径按阶段复核且旧查询不能重用',t=>{
  const f=fixture(t),before=f.world.snapshot(),plan=f.preview();
  assert.equal(plan.reason,null);assert.ok(plan.route);
  assert.deepEqual(plan.route,[next,{...next,z:5.5},{...next,z:6.5},goal]);
  assert.equal(new Set(f.reads.map(p=>JSON.stringify(p))).size,f.reads.length);
  assert.ok(f.tokens.every(token=>token===f.tokens[0]&&!f.walking.validate(token)&&!('operationRef' in token)));
  assert.equal(f.walking.plan(goal,f.tokens[0]).reason,'expired');
  assert.deepEqual(f.walking.plan(goal,f.context).route,plan.route);
  assert.deepEqual(f.world.snapshot(),before);
  assert.equal(f.walking.arrived(goal,f.context),false);
  for(const point of plan.route){
    assert.equal(f.walking.check(point,f.context),null);f.move(point);
  }
  assert.equal(f.walking.arrived(goal,f.context),true);assert.deepEqual(f.preview().route,[]);
  f.set(8,0,7,'air');assert.equal(f.walking.arrived(goal,f.context),false);
});

test('小数脚位与允许水平距离保留真实约束，不以垂直误差替代干地',t=>{
  const f=fixture(t),target={x:8.1,y:1,z:7.2,distance:0.1};
  assert.deepEqual(f.preview(target).route?.at(-1),{x:8.1,y:1,z:7.2});
  f.set(8,1,7,'stone');
  assert.deepEqual(f.preview({...goal,distance:1}).route?.at(-1),{...goal,z:6.5});
  assert.equal(f.walking.arrived({...goal,distance:4},f.context),true);
  assert.equal(f.walking.arrived({...goal,y:1.5,distance:8},f.context),false);
});

test('半阶上升后的净空还须排除仅在抬升范围内的实体',t=>{
  const step={...next,y:1.5};
  for(const bottom of [3,3.5]){
    const f=fixture(t);f.set(8,1,4,'oak_slab');
    assert.deepEqual(f.preview(step).route,[step]);
    f.boat({...next,y:bottom});
    const {readCollisions}=f.domain.entityPort;
    const corridor={minX:8.2,maxX:8.8,minY:1,maxY:2.8,minZ:3.2,maxZ:4.8};
    assert.equal(readCollisions(corridor,f.context).shapes?.length,0);
    const blocked=bottom===3;
    assert.equal(readCollisions({...corridor,maxY:3.3},f.context).shapes?.length,blocked?1:0);
    assert.equal(f.walking.check(step,f.context),blocked?'obstructed':null);
    const plan=f.preview(step);
    if(blocked)assert.equal(plan.route,null);else assert.deepEqual(plan.route,[step]);
  }
});

test('半阶上行按实际步高和头顶净空，下行仅允许物理来源的半格落差',t=>{
  const f=fixture(t),up={...next,y:1.5};
  f.set(8,1,4,'oak_slab');
  assert.deepEqual(f.preview(up).route,[up]);assert.equal(f.walking.check(up,f.context),null);
  f.attributes[1].value=0.4;assert.equal(f.walking.check(up,f.context),'obstructed');
  f.attributes[1].value=0.6;f.set(8,3,3,'stone');assert.equal(f.walking.check(up,f.context),'obstructed');
  f.set(8,3,3,'air');f.move(up);assert.equal(f.walking.check(origin,f.context),null);
  f.move({...origin,y:1.23});assert.equal(f.walking.check(origin,f.context),'unsafe_ground');
  f.player.position.velocity.y=-0.12;assert.equal(f.walking.check(origin,f.context),null);
  assert.equal(f.walking.arrived(origin,f.context),false);
  f.player.position.source='correction';assert.equal(f.walking.check(origin,f.context),'unsafe_ground');
});

for(const stepHeight of [0,0.4,0.6]){
  test('两端等高的半砖之间失去支撑后，重新上阶受实际步高限制 '+stepHeight,t=>{
    const f=fixture(t),start={x:7.9,y:1.5,z:8.5},end={...start,x:9.1},target={...end,distance:0.1};
    f.move(start);f.attributes[1].value=stepHeight;
    f.set(7,1,8,'oak_slab');f.set(9,1,8,'oak_slab');
    assert.equal(f.walking.check({x:8.5,y:1,z:8.5},f.context),null);
    assert.equal(f.walking.check(end,f.context),stepHeight<0.5?'obstructed':null);
    assert.deepEqual(f.preview(target).route,stepHeight<0.5?null:[end]);
    f.set(8,1,8,'oak_slab');
    assert.equal(f.walking.check(end,f.context),null);
    assert.deepEqual(f.preview(target).route,[end]);
  });
}

test('斜向交接支撑可双向平走，下阶前若还需再次迈上半砖则受限',t=>{
  const f=fixture(t),a={x:7.5,y:1.5,z:8.5},b={x:8.5,y:1.5,z:9.5};
  f.set(7,1,8,'oak_slab');f.set(8,1,9,'oak_slab');f.attributes[1].value=0;
  f.move(a);assert.equal(f.walking.check(b,f.context),null);
  f.move(b);assert.equal(f.walking.check(a,f.context),null);
  f.move({...a,x:7.9});
  const lower={x:9.4,y:1,z:9.1};
  assert.equal(f.walking.check(lower,f.context),'obstructed');
  f.set(8,1,9,'air');
  assert.equal(f.walking.check(lower,f.context),null);
});

test('潜行微调仍要求完整站姿的空间，低顶下不能承诺站立',t=>{
  const f=fixture(t);f.move(origin,5);
  assert.equal(f.walking.check(next,f.context),null);assert.equal(f.walking.arrived(origin,f.context),false);
  const id=state('oak_slab');
  const upper=Array.from({length:11},(_,i)=>rules.stateById(id-5+i)).find(r=>r.name==='minecraft:oak_slab'&&r.slabType==='top'&&!r.fluid);
  assert.ok(upper);f.set(8,2,4,upper.stateId);
  assert.equal(f.walking.check(next,f.context),'obstructed');
});

/** @param {import('node:test').TestContext} t */
function channel(t){
  const f=fixture(t);f.move({...origin,y:3});
  for(let z=3;z<=7;z++){
    const floor=z===3||z===7?2:0;
    f.set(8,floor,z,'stone');
    for(let y=floor+1;y<=3;y++)f.set(8,y,z,'water');
  }
  const target={...goal,y:3,mode:/** @type {const} */('water_only')};
  return {f,target};
}

/** @param {import('node:test').TestContext} t @param {number} [dx] @param {number} [dz] @param {number} [level] */
function stream(t,dx=0,dz=1,level=1){
  const f=fixture(t);
  /** @param {number} along @param {number} [aside] */
  const at=(along,aside=0)=>({x:8.5+dx*along+dz*aside,y:level,z:8.5+dz*along-dx*aside});
  /** @param {number} along @param {number} side @param {number|string} name @param {number} [y] */
  function put(along,side,name,y=level){
    const p=at(along,side);
    f.set(Math.floor(p.x),y,Math.floor(p.z),name);
  }
  f.move(at(0));
  for(let i=0;i<6;i++){
    put(i,0,state('water')+Math.max(3-i,0));
    put(i,1,'stone');put(i,-1,'stone');
  }
  put(-1,0,'stone');put(6,0,'stone');
  return {...f,at,put};
}

/** @param {import('node:test').TestContext} t @param {number} [dx] @param {number} [dz] */
function deepStream(t,dx=0,dz=1){
  const f=stream(t,dx,dz,3);
  for(let i=0;i<=5;i++)for(let y=1;y<=2;y++){
    f.put(i,0,i===1||i===2?'water':'stone',y);
    f.put(i,-1,'stone',y);f.put(i,1,'stone',y);
  }
  return f;
}

/** @param {import('node:test').TestContext} t @param {number} dx @param {number} dz @param {number} across */
function bend(t,dx,dz,across){
  const f=fixture(t);
  /** @param {number} u @param {number} v */
  const at=(u,v)=>({x:8.5+dx*u+dz*v*across,y:3,z:8.5+dz*u-dx*v*across});
  /** @param {number} u @param {number} v @param {number} y @param {number|string} block */
  function put(u,v,y,block){
    const p=at(u,v);f.set(Math.floor(p.x),y,Math.floor(p.z),block);
  }
  for(let u=-1;u<=3;u++)for(let v=-1;v<=4;v++)for(let y=1;y<=3;y++)put(u,v,y,'stone');
  for(let i=0;i<=5;i++){
    const u=Math.min(i,2),v=i-u;
    put(u,v,3,state('water')+Math.max(0,3-i));
    if(i===1||i===2){put(u,v,2,'water');put(u,v,1,'water');}
  }
  const start=at(-0.2,0),target={...at(2,3),mode:/** @type {const} */('water_only')};
  Object.assign(f.player.position.velocity,{x:0,z:0});
  f.move(start);
  return {f,at,put,start,target};
}

test('深槽直角上溯覆盖八种朝向，弯内以实际合流方向修正按键，到静水目标后停稳',t=>{
  for(const [dx,dz] of [[1,0],[-1,0],[0,1],[0,-1]])for(const side of [1,-1]){
    const {f,at,start,target}=bend(t,dx,dz,side);
    const preview=f.preview(target),plan=f.walking.plan(target,f.context);
    assert.ok(plan.route&&plan.bend,JSON.stringify({dx,dz,side,plan}));
    assert.deepEqual(preview.route,plan.route);
    assert.equal(Object.hasOwn(preview,'bend'),false);
    const {route}=plan;
    assert.deepEqual(route[1],at(2,0));
    const action=()=>f.walking.bendStep?.(f.context,route,f.player.position.position,false);
    assert.equal(action()?.forward,true);
    assert.equal(f.walking.bendStep?.(f.context,[...route],start,false),null);
    f.move({...at(2,0),y:3.1});
    const turn=action();assert.ok(turn?.forward&&!turn.returning);
    const angle=turn.yaw*Math.PI/180,x=-Math.sin(angle),z=Math.cos(angle);
    assert.ok(x*dx+z*dz>0&&(x*dz-z*dx)*side>0,JSON.stringify(turn));
    f.move({...target,y:3.08});assert.equal(action()?.landed,false);
    f.move(target);assert.equal(action()?.landed,true);
    assert.equal(f.walking.bendStep?.(f.context,route,{...target,z:target.z+0.12},false)?.landed,false);
  }
});

test('直角上溯在原水道回撤，水流、原挡墙、下游水柱或真实惯性不符时拒绝',t=>{
  for(const phase of ['blocked','wall','flow','floor','speed','efficiency','air','deadline']){
    const {f,at,put,target}=bend(t,1,0,1);
    const {route}=f.walking.plan(target,f.context);assert.ok(route);
    const p={...at(2,0.9),y:3.1};
    f.move(p);
    if(phase==='wall')put(-1,0,3,'air');
    if(phase==='flow')put(2,0,3,state('water')+2);
    if(phase==='floor')put(1,0,2,'stone');
    if(phase==='speed')Object.assign(f.player.position.velocity,{x:0.3});
    if(phase==='efficiency')f.attributes.push({key:'generic.water_movement_efficiency',value:1});
    if(phase==='air')f.player.metadata.entries.push({key:1,name:'airSupply',type:'int',source:{kind:'serverMetadata'},value:35});
    if(phase==='deadline')f.clock.advanceTo(f.context.deadlineMonoMs);
    if(phase==='blocked')put(2,2,4,'stone');
    const frame=f.walking.bendStep?.(f.context,route,p,false);
    if(phase==='blocked'||phase==='air'){
      assert.ok(frame?.returning&&frame.forward,JSON.stringify({phase,frame}));
      f.move(at(-0.2,0));
      assert.ok(f.walking.bendStep?.(f.context,route,at(-0.2,0),true)?.landed);
    }else assert.equal(frame,null,phase);
  }
});

test('直角撤离进入浅台后先消掉横向偏差，余滑仍在容差内才松键',t=>{
  const {f,at,target}=bend(t,1,0,1);
  const {route}=f.walking.plan(target,f.context);assert.ok(route);
  for(const [offset,speed,correct] of /** @type {const} */([[0.12,0,true],[0.06,0,false],[0.06,-0.01,true]])){
    const p=at(-0.2,offset);
    f.move(p);Object.assign(f.player.position.velocity,{z:speed});
    /** @type {import('../src/contracts/walking.js').BendStep|null|undefined} */
    const step=f.walking.bendStep?.(f.context,route,p,true);
    assert.ok(step?.returning);
    assert.equal(step.forward,correct);
    assert.equal(step.landed,!correct);
  }
});

/** @param {import('node:test').TestContext} t @param {number} dx @param {number} dz
 * @param {number} across @param {'stair'|'hook'|'third'} shape */
function bends(t,dx,dz,across,shape){
  const f=fixture(t);
  /** @param {number} u @param {number} v */
  const at=(u,v)=>({x:8.5+dx*u+dz*v*across,y:3,z:8.5+dz*u-dx*v*across});
  /** @param {number} u @param {number} v @param {number} y @param {number|string} block */
  function put(u,v,y,block){
    const p=at(u,v);f.set(Math.floor(p.x),y,Math.floor(p.z),block);
  }
  for(let u=-2;u<=5;u++)for(let v=-1;v<=4;v++)for(let y=1;y<=3;y++)put(u,v,y,'stone');
  const end=shape==='stair'?[[2,1],[3,1],[4,1]]:shape==='hook'?[[1,2],[0,2],[-1,2]]:[[2,1],[2,2],[2,3]];
  const positions=[[0,0],[1,0],[1,1],...end];
  const expected=positions.map(([u,v],i)=>{
    put(u,v,3,state('water')+Math.max(0,3-i));
    if(i===1||i===2){put(u,v,2,'water');put(u,v,1,'water');}
    return at(u,v);
  });
  Object.assign(f.player.position.velocity,{x:0,z:0});
  f.move(at(-0.2,0));
  return {f,at,put,expected:expected.slice(1),target:{...expected[5],mode:/** @type {const} */('water_only')}};
}

/** 两条等高水道在深槽汇合，合流格的横向流速正好抵消。
 * @param {import('node:test').TestContext} t @param {number} dx @param {number} dz @param {number} length */
function fork(t,dx,dz,length,timeout=length===2?20000:10000){
  const f=fixture(t,0,timeout);
  /** @param {number} u @param {number} v */
  const at=(u,v)=>({x:8.5+dx*u+dz*v,y:3,z:8.5+dz*u-dx*v});
  /** @param {number} u @param {number} v @param {number} y @param {number|string} block */
  function put(u,v,y,block){
    const p=at(u,v);f.set(Math.floor(p.x),y,Math.floor(p.z),block);
  }
  for(let u=-1;u<=length+1;u++)for(let v=-5;v<=5;v++)for(let y=1;y<=3;y++)put(u,v,y,'stone');
  for(let i=0;i<length;i++)put(i,0,3,state('water')+3-i);
  for(let v=-4;v<=4;v++){
    const level=Math.max(0,3-length-Math.abs(v));
    put(length,v,3,state('water')+level);
    if(level){put(length,v,1,'water');put(length,v,2,'water');}
  }
  const start=at(-0.2,0);
  Object.assign(f.player.position.velocity,{x:0,z:0});f.move(start);
  return {f,at,start,put};
}

test('深槽两侧来水在丁字口抵消，沿目标上游转进对应支流，原路退回不误入另一侧',t=>{
  for(const [dx,dz] of [[1,0],[-1,0],[0,1],[0,-1]])for(const length of [1,2])for(const side of [-1,1]){
    const {f,at,start}=fork(t,dx,dz,length);
    const target={...at(length,side*4),mode:side===1?/** @type {const} */('water'):/** @type {const} */('water_only')};
    const plan=f.walking.plan(target,f.context),peek=f.preview(target);
    assert.ok(plan.route&&plan.bend,JSON.stringify({dx,dz,length,side,plan}));
    const route=plan.route;
    const wanted=Array.from({length},(_,i)=>at(i+1,0)).concat([1,2,3,4].map(i=>at(length,i*side)));
    assert.deepEqual(route,wanted);assert.deepEqual(peek.route,wanted);
    const step=(/** @type {Point} */ p,back=false)=>{
      f.move(p);return f.walking.bendStep?.(f.context,route,p,back);
    };
    const turn=step({...at(length,0),y:3.05});assert.ok(turn?.forward);
    const radians=turn.yaw*Math.PI/180;
    assert.ok((-Math.sin(radians)*dz-Math.cos(radians)*dx)*side>0);
    assert.ok(step(target)?.landed);
    for(const p of wanted.slice(0,-1).reverse())assert.ok(step({...p,y:3.05},true)?.returning);
    assert.ok(step(start,true)?.landed);
  }
});

test('丁字口两侧水源相差一格，沿目标选择高低支流，横向推力不能代替支流选择',t=>{
  for(const [dx,dz] of [[1,0],[-1,0],[0,1],[0,-1]])for(const length of [1,2])for(const weak of [-1,1]){
    for(const side of [weak,-weak]){
      const {f,at,start,put}=fork(t,dx,dz,length);
      for(let j=1;j<=3-length;j++)put(length,weak*j,3,state('water')+4-length-j);
      const target={...at(length,side*4),mode:side===weak?/** @type {const} */('water_only'):/** @type {const} */('water')};
      const plan=f.walking.plan(target,f.context);
      assert.ok(plan.route&&plan.bend,JSON.stringify({dx,dz,length,weak,side,plan}));
      const wanted=Array.from({length},(_,i)=>at(i+1,0)).concat([1,2,3,4].map(i=>at(length,i*side)));
      assert.deepEqual(plan.route,wanted);
      assert.deepEqual(f.preview(target).route,wanted);
      const route=plan.route;
      const step=(/** @type {Point} */ point,back=false)=>{
        f.move(point);return f.walking.bendStep?.(f.context,route,point,back);
      };
      const pivot={...at(length,0),y:3.06},frame=step(pivot);
      assert.ok(frame?.forward);
      const angle=frame.yaw*Math.PI/180;
      assert.ok((-Math.sin(angle)*dz-Math.cos(angle)*dx)*side>0);
      assert.ok(step(target)?.landed);
      for(const p of wanted.slice(0,-1).reverse())assert.ok(step({...p,y:3.06},true)?.returning);
      assert.ok(step(start,true)?.landed);
      assert.equal(step(at(length,-side)),null);
    }
  }
});

test('连续非对称丁字汇流沿每个目标弱侧选择，停靠后按原支流顺序撤回',t=>{
  const {f,at,put,start}=fork(t,1,0,1,30000);
  put(1,-1,3,state('water')+2);
  put(1,-2,3,state('water')+1);
  put(1,-3,3,'stone');
  put(0,-2,3,state('water')+1);
  put(-1,-2,3,'water');
  put(2,-2,3,'water');
  put(-2,-2,3,'water');
  put(-3,-2,3,'water');
  for(const [u,v] of [[1,0],[1,-1],[1,-2],[1,1],[1,2],[0,-2],[-1,-2],[2,-2]])
    for(const y of [1,2])put(u,v,y,'water');
  for(const u of [-2,-3])for(const y of [1,2])put(u,-2,y,'stone');
  const target={...at(-3,-2),mode:/** @type {const} */('water_only')};
  const plan=f.walking.plan(target,f.context),preview=f.preview(target);
  const wanted=[at(1,0),at(1,-1),at(1,-2),at(0,-2),at(-1,-2),at(-2,-2),at(-3,-2)];
  assert.ok(plan.route&&plan.bend,JSON.stringify({plan,preview}));
  assert.deepEqual(plan.route,wanted);assert.deepEqual(preview.route,wanted);
  const step=(/** @type {Point} */ point,returning=false)=>{
    f.move(point);return f.walking.bendStep?.(f.context,plan.route,point,returning);
  };
  const first=step(at(1,0));assert.ok(first?.forward&&!first.returning);
  const second=step(at(1,-2));assert.ok(second?.forward&&!second.returning);
  assert.ok(step(target)?.landed);
  for(const point of wanted.slice(0,-1).reverse())assert.ok(step(point,true)?.returning);
  assert.ok(step(start,true)?.landed);
});

test('外层丁字的两侧分别可转入各自的非对称 T 形支流并按原路撤回',t=>{
  for(const weak of /** @type {const} */([-1,1])){
    const {f,at,put,start}=fork(t,1,0,1,30000);
    const levels=/** @type {const} */([
      [1,0,2],[1,weak,2],[1,weak*2,1],[1,-weak,1],[1,-weak*2,0],
      [0,weak*2,1],[-1,weak*2,0],[-2,weak*2,0],[-3,weak*2,0],[2,weak*2,0]
    ]);
    for(const [u,v,level] of levels){
      put(u,v,3,state('water')+level);
      if((u===-2||u===-3)&&v===weak*2){put(u,v,2,'stone');put(u,v,1,'stone');}
      else if(u!==0||v!==0){put(u,v,2,'water');put(u,v,1,'water');}
    }
    put(1,weak*3,3,'stone');
    const target={...at(-3,weak*2),mode:/** @type {const} */('water_only')};
    const plan=f.walking.plan(target,f.context);
    const wanted=[at(1,0),at(1,weak),at(1,weak*2),at(0,weak*2),at(-1,weak*2),at(-2,weak*2),at(-3,weak*2)];
    assert.ok(plan.route&&plan.bend,JSON.stringify({weak,plan}));
    assert.deepEqual(plan.route,wanted,JSON.stringify({weak,plan}));
    assert.deepEqual(f.preview(target).route,wanted);
    const step=(/** @type {Point} */ point,returning=false)=>{
      f.move(point);return f.walking.bendStep?.(f.context,plan.route,point,returning);
    };
    assert.ok(step(at(1,0))?.forward,`weak=${weak}`);
    assert.ok(step(at(1,weak*2))?.forward,`weak=${weak}`);
    assert.ok(step(target)?.landed,`weak=${weak}`);
    for(const point of wanted.slice(0,-1).reverse())assert.ok(step(point,true)?.returning,`weak=${weak}`);
    assert.ok(step(start,true)?.landed,`weak=${weak}`);
  }
});

test('撤回时嵌套未选支流低顶不阻断返程且实际回程低顶仍被拒绝',t=>{
  const {f,at,put}=fork(t,1,0,1,30000);
  put(1,-1,3,state('water')+2);
  put(1,-2,3,state('water')+1);
  put(1,-3,3,'stone');
  put(0,-2,3,state('water')+1);
  put(-1,-2,3,'water');
  put(2,-2,3,'water');
  put(-2,-2,3,'water');
  put(-3,-2,3,'water');
  for(const [u,v] of [[1,0],[1,-1],[1,-2],[1,1],[1,2],[0,-2],[-1,-2],[2,-2]])
    for(const y of [1,2])put(u,v,y,'water');
  for(const u of [-2,-3])for(const y of [1,2])put(u,-2,y,'stone');
  const target={...at(-3,-2),mode:/** @type {const} */('water_only')};
  const plan=f.walking.plan(target,f.context);
  const wanted=[at(1,0),at(1,-1),at(1,-2),at(0,-2),at(-1,-2),at(-2,-2),at(-3,-2)];
  assert.ok(plan.route&&plan.bend,JSON.stringify(plan));assert.deepEqual(plan.route,wanted);
  put(2,-2,4,'stone');
  f.move(at(1,-1));
  const retreat=f.walking.bendStep?.(f.context,plan.route,at(1,-1),true);
  assert.ok(retreat?.returning,JSON.stringify({retreat,plan}));
  put(1,-1,4,'stone');
  f.move(at(1,-1));
  assert.equal(f.walking.bendStep?.(f.context,plan.route,at(1,-1),true),null);
});

test('非对称丁字汇流的弱侧接入等高对称丁字口时仍能辨认并撤回',t=>{
  const {f,at,put,start}=fork(t,1,0,1,30000);
  put(1,-1,3,state('water')+2);
  put(1,-2,3,state('water')+1);
  put(1,-3,3,'stone');
  put(0,-2,3,'water');
  put(2,-2,3,'water');
  put(-1,-2,3,'water');
  put(3,-2,3,'water');
  put(-2,-2,3,'water');
  put(-3,-2,3,'water');
  for(const [u,v] of [[1,0],[1,-1],[1,-2],[1,1],[1,2],[0,-2],[2,-2],[3,-2]])
    for(const y of [1,2])put(u,v,y,'water');
  for(const u of [-2,-3])for(const y of [1,2])put(u,-2,y,'stone');
  const target={...at(-3,-2),mode:/** @type {const} */('water_only')};
  const plan=f.walking.plan(target,f.context),preview=f.preview(target);
  const wanted=[at(1,0),at(1,-1),at(1,-2),at(0,-2),at(-1,-2),at(-2,-2),at(-3,-2)];
  assert.ok(plan.route&&plan.bend,JSON.stringify({plan,preview}));
  assert.deepEqual(plan.route,wanted);assert.deepEqual(preview.route,wanted);
  const step=(/** @type {Point} */ point,returning=false)=>{
    f.move(point);return f.walking.bendStep?.(f.context,plan.route,point,returning);
  };
  assert.ok(step(at(1,0))?.forward);
  assert.ok(step(at(1,-2))?.forward);
  assert.ok(step(target)?.landed);
  for(const point of wanted.slice(0,-1).reverse())assert.ok(step(point,true)?.returning);
  assert.ok(step(start,true)?.landed);
});

test('深槽丁字口可在所选支流的水源处再次转向，只沿原来的浅台出入',t=>{
  for(const [dx,dz] of [[1,0],[-1,0],[0,1],[0,-1]])for(const weak of [0,-1,1])
    for(const side of [-1,1])for(const turn of [-1,1]){
      const {f,at,put,start}=fork(t,dx,dz,1);
      if(weak){
        put(1,weak,3,state('water')+2);put(1,weak*2,3,state('water')+1);
      }
      const source=side*(side===weak?3:2);
      for(let u=-2;u<=4;u++)for(let v=source-1;v<=source+1;v++){
        if(u===1)continue;
        put(u,v,3,'stone');put(u,v,2,'stone');
      }
      put(1,source+side,3,'stone');
      for(let i=1;i<=2;i++)put(1+turn*i,source,3,'water');
      const target={...at(1+turn*2,source),mode:side===1?/** @type {const} */('water'):/** @type {const} */('water_only')};
      const wanted=Array.from({length:Math.abs(source)+1},(_,i)=>at(1,i*side)).concat(at(1+turn,source),at(1+turn*2,source));
      const plan=f.walking.plan(target,f.context);
      assert.ok(plan.route&&plan.bend,JSON.stringify({dx,dz,weak,side,turn,plan}));
      const route=plan.route;
      assert.deepEqual(route,wanted);assert.deepEqual(f.preview(target).route,route);
      const step=(/** @type {Point} */ p,back=false)=>{
        f.move(p);return f.walking.bendStep?.(f.context,route,p,back);
      };
      assert.ok(step(at(1,0))?.forward);assert.ok(step(at(1,source))?.forward);assert.ok(step(target)?.landed);
      put(1+turn*2,source,4,'stone');
      assert.ok(step(at(1,source))?.returning);
      for(const point of wanted.slice(0,-2).reverse())assert.ok(step(point,true)?.returning);
      assert.ok(step(start,true)?.landed);
      assert.equal(f.preview(target).route,null);
      put(1+turn*2,source,4,'air');
      assert.deepEqual(f.preview(target).route,route);
      put(1+turn,source,3,'stone');
      assert.equal(f.preview(target).route,null);
    }
});

test('非对称汇流处撤离只检查回程所需净空，仍复核前方来水与下游支撑',t=>{
  for(const side of [-1,1])for(const change of ['roof','water','return']){
    const {f,at,put,start}=fork(t,1,0,1);
    put(1,-1,3,state('water')+2);put(1,-2,3,state('water')+1);
    const target={...at(1,4*side),mode:/** @type {const} */('water_only')};
    const plan=f.walking.plan(target,f.context);assert.ok(plan.route&&plan.bend);
    const source=side<0?-3:2;
    const point=at(1,0);f.move(point);
    put(1,source,4,'stone');
    if(change==='water')put(1,source,3,'stone');
    if(change==='return')put(0,0,2,'air');
    const step=f.walking.bendStep?.(f.context,plan.route,point,false);
    if(change==='roof'){
      assert.ok(step?.returning&&step.forward,JSON.stringify({side,step}));
      f.move(start);assert.ok(f.walking.bendStep?.(f.context,plan.route,start,true)?.landed);
      assert.equal(f.preview(target).route,null);
    }else assert.equal(step,null,change);
  }
});

test('非对称丁字口沿两侧追到水源，未选侧和单向弯道不能相互替换',t=>{
  for(const change of ['roof','drain','source','wall','side','switch']){
    const {f,at,put,start}=fork(t,1,0,1);
    put(1,-1,3,state('water')+2);put(1,-2,3,state('water')+1);
    const target={...at(1,4),mode:/** @type {const} */('water_only')};
    const plan=f.walking.plan(target,f.context);assert.ok(plan.route&&plan.bend);
    if(change==='roof')put(1,-3,4,'stone');
    if(change==='drain')put(1,-2,2,'air');
    if(change==='source')put(1,-3,3,'stone');
    if(change==='wall')put(2,0,3,'air');
    if(change==='side')put(1,-1,3,'stone');
    if(change==='switch')put(1,-1,3,state('water')+1);
    const point=at(1,0);f.move(point);
    const frame=f.walking.bendStep?.(f.context,plan.route,point,false);
    if(change==='roof'){
      assert.ok(frame?.returning&&frame.forward,JSON.stringify(frame));
      f.move(start);assert.ok(f.walking.bendStep?.(f.context,plan.route,start,true)?.landed);
    }else assert.equal(frame,null,change);
    f.move(start);
    if(change==='side'||change==='switch')assert.deepEqual(f.preview(target).route,plan.route);
    else assert.equal(f.preview(target).route,null,change);
  }
});

test('丁字口对侧水与主水路都必须绑定本次世界和原方块，修订号相同不能代替来源',t=>{
  for(const mismatch of ['session','world','config','block']){
    const {f,at}=fork(t,1,0,1),target={...at(1,4),mode:/** @type {const} */('water_only')};
    const read=f.domain.worldPort.readFluid;assert.ok(read);
    const current=f.walking.plan(target,f.context);assert.ok(current.route&&current.bend);
    let stale=true;
    /** @type {typeof read} */
    const changed=(p,context)=>{
      const value=read(p,context);
      if(!stale||!value.binding||!value.cell||p.x!==9||p.z!==9||p.y!==3)return value;
      if(mismatch==='block')return {...value,cell:{...value.cell,stateId:value.cell.stateId+1}};
      const binding={...value.binding};
      if(mismatch==='session')binding.sessionRef='other';
      else if(mismatch==='world')binding.worldRevision++;
      else binding.configurationEpoch++;
      return {...value,binding};
    };
    Object.assign(f.domain.worldPort,{readFluid:changed});
    assert.equal(f.preview(target).route,null,mismatch);
    const p=at(1,0);f.move(p);
    assert.equal(f.walking.bendStep?.(f.context,current.route,p,false),null,mismatch);
    stale=false;f.move(at(-0.2,0));
    assert.deepEqual(f.preview(target).route,current.route);
  }
  const {f,target}=channel(t),fluid=f.domain.worldPort.readFluid;assert.ok(fluid);
  /** @type {typeof fluid} */
  const other=(p,c)=>{
    const value=fluid(p,c);
    return value.binding?{...value,binding:{...value.binding,worldRevision:value.binding.worldRevision+1}}:value;
  };
  assert.ok(f.preview(target).route);
  Object.assign(f.domain.worldPort,{readFluid:other});
  assert.equal(f.preview(target).route,null);
});

test('逆流岔口必须有同高对向来水和可通行的指定支流，来水变化不能借另一侧继续前进',t=>{
  const long=fork(t,1,0,2),goal={...long.at(2,-4),mode:/** @type {const} */('water_only')};
  const planned=long.f.walking.plan(goal,long.f.context);
  assert.ok(planned.route&&planned.bend);
  long.f.clock.advanceTo(long.f.context.deadlineMonoMs-10000);
  assert.equal(long.f.walking.plan(goal,long.f.context).reason,'budget_exhausted');
  for(const change of ['before','during','other','blocked','wall','budget']){
    const {f,put,at}=fork(t,1,0,1);
    const target={...at(1,4),mode:/** @type {const} */('water_only')};
    if(change==='before')put(1,-1,3,state('water')+3);
    if(change==='blocked')put(1,2,4,'stone');
    if(change==='wall')put(2,0,3,'air');
    if(change==='budget')f.clock.advanceTo(f.context.deadlineMonoMs-1500);
    const plan=f.walking.plan(target,f.context);
    if(!['during','other'].includes(change)){assert.equal(plan.route,null,change);continue;}
    assert.ok(plan.route&&plan.bend);
    const p=change==='during'?at(1,0):at(1,-1);
    f.move(p);
    if(change==='during')put(1,-1,3,state('water')+3);
    assert.equal(f.walking.bendStep?.(f.context,plan.route,p,false),null,change);
  }
});

test('连续直角上溯按水位和各转角的来流次序通过，水源处可折回或再转一次',t=>{
  for(const [dx,dz] of [[1,0],[-1,0],[0,1],[0,-1]])for(const side of [1,-1])
    for(const shape of /** @type {const} */(['stair','hook','third'])){
      const {f,at,target,expected}=bends(t,dx,dz,side,shape);
      const preview=f.preview(target),plan=f.walking.plan(target,f.context);
      assert.ok(plan.route&&plan.bend,JSON.stringify({shape,dx,dz,side,plan}));
      assert.deepEqual(preview.route,expected);assert.deepEqual(plan.route,expected);
      const {route}=plan;
      const step=(/** @type {Point} */ p,back=false)=>{
        f.move(p);
        return f.walking.bendStep?.(f.context,route,p,back);
      };
      for(const p of expected.slice(0,-1)){
        const drive=step({...p,y:3.1});
        assert.ok(drive?.forward&&!drive.returning);
      }
      assert.ok(step(target)?.landed);
      for(const p of expected.slice(0,-1).reverse()){
        const retreat=step({...p,y:3.1},true);
        assert.ok(retreat?.forward&&retreat.returning,JSON.stringify({shape,p,retreat}));
      }
      assert.ok(step(at(-0.2,0),true)?.landed);
    }
});

test('双弯预演沿用起步时的真实惯性，横向余滑越出水道时预览与执行都拒绝',t=>{
  for(const speed of [-0.07,-0.01,0,0.01,0.07]){
    const {f,at,target}=bends(t,1,0,-1,'stair');
    Object.assign(f.player.position.velocity,{z:speed});
    const preview=f.preview(target),plan=f.walking.plan(target,f.context);
    assert.deepEqual(preview.route,plan.route);
    if(Math.abs(speed)>0.01){
      assert.equal(plan.route,null,String(speed));assert.equal(plan.reason,'unsafe_ground');
    }else{
      assert.ok(plan.route&&plan.bend,String(speed));
      const first=f.walking.bendStep?.(f.context,plan.route,at(-0.2,0),false);
      assert.ok(first?.forward&&!first.returning,String(speed));
    }
  }
});

test('双弯回撤只用原路，转弯前后分别拦截低顶、水柱变化、错道和惯性切角',t=>{
  for(const change of ['roof','turn','gap','different','speed','short']){
    const {f,at,put,target}=bends(t,1,0,-1,'stair');
    const {route}=f.walking.plan(target,f.context);assert.ok(route);
    const p=change==='different'?at(2,0):{...at(2,1),y:3.12};
    f.move(p);
    if(change==='roof')put(4,1,4,'stone');
    if(change==='turn')put(1,1,3,state('water')+2);
    if(change==='gap')put(1,0,1,'magma_block');
    if(change==='speed')Object.assign(f.player.position.velocity,{z:-0.25});
    if(change==='short')f.clock.advanceTo(f.context.deadlineMonoMs);
    const frame=f.walking.bendStep?.(f.context,route,p,false);
    if(change==='roof')assert.ok(frame?.returning&&frame.forward);
    else assert.equal(frame,null,change);
  }
});

test('直角流向未变时仍复查对侧来水，不把非对称汇流当成单侧弯道',t=>{
  for(const before of [true,false]){
    const {f,at,put,target}=bend(t,1,0,1);
    const plan=f.walking.plan(target,f.context);assert.ok(plan.route&&plan.bend);
    put(2,-1,3,state('water')+1);put(2,-2,3,'water');
    if(before)assert.equal(f.preview(target).route,null);
    else{
      const p=at(2,0);f.move(p);
      assert.equal(f.walking.bendStep?.(f.context,plan.route,p,false),null);
    }
    put(2,-1,3,'stone');put(2,-2,3,'stone');f.move(at(-0.2,0));
    assert.deepEqual(f.preview(target).route,plan.route);
  }
});

test('直角水路不借用短期限、无挡墙、横向支流或缺少静水终点的路线',t=>{
  for(const phase of ['budget','wall','branch','flow','standing','column','efficiency']){
    const {f,put,target}=bend(t,1,0,1);
    if(phase==='budget')f.clock.advanceTo(f.context.deadlineMonoMs-1500);
    if(phase==='wall')put(-1,0,3,'air');
    if(phase==='branch')put(1,-1,3,state('water')+3);
    if(phase==='flow')put(2,0,3,state('water')+3);
    if(phase==='standing')put(2,3,3,state('water')+1);
    if(phase==='column')put(2,0,1,'magma_block');
    if(phase==='efficiency')f.attributes.push({key:'generic.water_movement_efficiency',value:1});
    assert.equal(f.walking.plan(target,f.context).route,null,phase);
  }
});

test('沿表层水流横渡三格深槽，四个方向都保持在水中，到静水浅台才停靠',t=>{
  for(const [dx,dz,yaw] of [[1,0,-90],[-1,0,90],[0,1,0],[0,-1,180]]){
    for(const mode of /** @type {const} */(['water_only','water'])){
      const f=deepStream(t,dx,dz),goal={...f.at(4),mode};
      f.move(f.at(-0.2));
      const peek=f.preview(goal),plan=f.walking.plan(goal,f.context);
      assert.ok(peek.route?.length,JSON.stringify({dx,dz,mode,peek}));
      assert.ok(plan.route&&plan.upstream);assert.equal(plan.upstream.surface,3);
      assert.deepEqual(plan.route,peek.route);
      f.move({...f.at(1.7),y:3.19});
      assert.deepEqual(f.walking.wadingStep?.(f.at(2),f.context,mode),{reason:null,contact:true,upstreamYaw:yaw});
      assert.equal(f.walking.arrived(goal,f.context,f.at(4)),false);
      f.move(f.at(4));
      assert.equal(f.walking.arrived(goal,f.context,f.at(4)),true);
    }
  }
});

test('深水逆流逐刻复核水柱、起终点支撑、净空、重力和漂回路线',t=>{
  for(const change of ['depth','bottom','flow','bank','end','head','wall','gravity','slow','air','leave','dive','side']){
    const f=deepStream(t),mode=/** @type {const} */('water_only'),goal={...f.at(4),mode};
    assert.ok(f.walking.plan(goal,f.context).route);
    f.move({...f.at(2),y:3.14});
    if(change==='depth')f.put(1,0,'stone',1);
    if(change==='bottom')f.put(1,0,'magma_block',0);
    if(change==='flow')f.put(2,0,state('water')+1,2);
    if(change==='bank')f.put(0,0,'water',2);
    if(change==='end')f.put(4,0,'water',2);
    if(change==='head')f.put(3,0,'stone',5);
    if(change==='wall')f.put(-1,0,'air');
    if(change==='gravity')f.attributes.push({key:'generic.gravity',value:0});
    if(change==='slow')Object.assign(f.player.effects,{effects:[{effect:'minecraft:slow_falling',durationTicks:80}]});
    if(change==='air')f.player.metadata.entries.push({key:1,name:'airSupply',type:'int',source:{kind:'serverMetadata'},value:30});
    if(change==='leave')f.move({...f.at(2),y:3.8});
    if(change==='dive')f.move({...f.at(2),y:2});
    if(change==='side')f.move(f.at(2,0.25));
    assert.ok(f.walking.wadingStep?.(f.at(3),f.context,mode)?.reason,change);
  }
});

test('深槽撤离只能沿本次水道回到原浅台，不能复用旧路线或忽略惯性扫过的障碍',t=>{
  for(const [dx,dz,yaw] of [[1,0,90],[-1,0,-90],[0,1,180],[0,-1,0]]){
    const f=deepStream(t,dx,dz),goal={...f.at(4),mode:/** @type {const} */('water_only')};
    const {route}=f.walking.plan(goal,f.context);
    assert.ok(route?.length);
    const p={...f.at(1.65),y:3.12};
    f.move(p);Object.assign(f.player.position.velocity,{x:0,y:-0.01,z:0});
    f.put(3,0,'stone',4);
    assert.ok(f.walking.wadingStep?.(f.at(2),f.context,goal.mode)?.reason);
    assert.equal(f.walking.streamRetreat?.(f.context,[...route],p),null);
    assert.deepEqual(f.walking.streamRetreat?.(f.context,route,p),{yaw,bank:false,landed:false});
    Object.assign(f.player.position.velocity,{x:dx*0.12,z:dz*0.12});
    assert.equal(f.walking.streamRetreat?.(f.context,route,p),null);
    Object.assign(f.player.position.velocity,{x:0,z:0});
    f.put(1,0,'magma_block',0);assert.equal(f.walking.streamRetreat?.(f.context,route,p),null);
    f.put(1,0,'stone',0);f.put(-1,0,'air');assert.equal(f.walking.streamRetreat?.(f.context,route,p),null);
    f.put(-1,0,'stone');f.move(f.at(0));
    assert.deepEqual(f.walking.streamRetreat?.(f.context,route,f.at(0)),{yaw,bank:true,landed:true});
    f.walking.plan({...goal,mode:'walk'},f.context);assert.equal(f.walking.streamRetreat?.(f.context,route,f.at(0)),null);
  }
});

test('撤离时既核对已发脚位和当前脚盒的实际浸水，也核对断流后的反向水推力',t=>{
  const f=deepStream(t,1,0),goal={...f.at(4),mode:/** @type {const} */('water_only')};
  const {route}=f.walking.plan(goal,f.context);assert.ok(route?.length);
  Object.assign(f.player.position.velocity,{x:0,y:-0.01,z:0});
  const p={...f.at(1),y:3.19},edge=f.at(0.199);
  f.move(p);
  f.put(1,0,state('water')+7);
  assert.equal(f.walking.streamRetreat?.(f.context,route,p),null);
  f.put(1,0,state('water')+6);
  assert.deepEqual(f.walking.streamRetreat?.(f.context,route,p),{yaw:90,bank:false,landed:false});
  const surface=Math.fround(3+Math.fround(2/9));
  f.move({...p,y:surface-0.0011});
  assert.equal(f.walking.streamRetreat?.(f.context,route,{...p,y:surface-0.0009}),null);
  f.move(edge);f.put(1,0,'air');
  assert.equal(f.walking.streamRetreat?.(f.context,route,edge),null);
  for(const level of [2,3]){
    f.put(1,0,state('water')+level);
    assert.deepEqual(f.walking.streamRetreat?.(f.context,route,edge),{yaw:90,bank:true,landed:true});
  }
});

test('退水露出深槽水源时，跨边撤回必须仍浸在原浅台，余速可抵消反向水流',t=>{
  for(const [dx,dz,yaw] of [[1,0,90],[-1,0,-90],[0,1,180],[0,-1,0]]){
    const f=deepStream(t,dx,dz),goal={...f.at(4),mode:/** @type {const} */('water_only')};
    const {route}=f.walking.plan(goal,f.context);assert.ok(route?.length);
    const p={...f.at(0.53),y:3.085},thin=state('water')+7;
    f.move(p);
    f.put(3,0,'stone');f.put(2,0,thin);f.put(1,0,'air');f.put(0,0,thin);
    /** @param {number} speed */
    function drift(speed){Object.assign(f.player.position.velocity,{x:speed*dx,y:-0.005,z:speed*dz});}
    drift(-0.075);
    const step={yaw,bank:false,landed:false};
    assert.deepEqual(f.walking.streamRetreat?.(f.context,route,p),step);
    const high={...f.at(0.4852),y:3.17568},beyond={...f.at(0.8),y:p.y};
    for(const outside of [high,beyond]){
      assert.equal(f.walking.streamRetreat?.(f.context,route,outside),null);
      f.move(outside);
      assert.equal(f.walking.streamRetreat?.(f.context,route,outside),null);
      f.move(p);
    }
    f.move({...p,y:Math.fround(3+Math.fround(1/9))-0.0011});
    assert.equal(f.walking.streamRetreat?.(f.context,route,{...p,y:Math.fround(3+Math.fround(1/9))-0.0009}),null);
    f.move(p);
    for(const speed of [0,-0.01,0.075]){
      drift(speed);assert.equal(f.walking.streamRetreat?.(f.context,route,p),null);
    }
    drift(-0.075);
    for(const [i,y,bad,restore] of /** @type {const} */([
      [1,2,'air','water'],[1,2,state('water')+1,'water'],[1,0,'magma_block','stone'],
      [0,2,'air','stone'],[1,3,'lava','air'],[1,4,'stone','air'],[-1,3,'air','stone']
    ])){
      f.put(i,0,bad,y);assert.equal(f.walking.streamRetreat?.(f.context,route,p),null);
      f.put(i,0,restore,y);assert.deepEqual(f.walking.streamRetreat?.(f.context,route,p),step);
    }
    f.boat({...f.at(1),y:3});
    assert.equal(f.walking.streamRetreat?.(f.context,route,p),null);
  }
});

test('断流后仅在原浅台正上方撤销升力等候落地，薄水、干台、惯性、支撑和挡块分别复核',t=>{
  for(const [dx,dz,yaw] of [[1,0,90],[-1,0,-90],[0,1,180],[0,-1,0]]){
    const f=deepStream(t,dx,dz),goal={...f.at(4),mode:/** @type {const} */('water_only')};
    const {route}=f.walking.plan(goal,f.context);assert.ok(route?.length);
    const base=f.at(-0.199),p={...base,y:3.19};
    f.move(p);Object.assign(f.player.position.velocity,{x:0,y:0.008,z:0});
    f.put(1,0,state('water')+6);
    for(const surface of [state('water')+7,'air']){
      f.put(0,0,surface);
      assert.deepEqual(f.walking.streamRetreat?.(f.context,route,p),{yaw,bank:true,landed:false});
      assert.equal(f.walking.streamRetreat?.(f.context,route,{...f.at(0.21),y:p.y}),null);
      Object.assign(f.player.position.velocity,{x:dx*0.09,z:dz*0.09});
      assert.equal(f.walking.streamRetreat?.(f.context,route,p),null);
      Object.assign(f.player.position.velocity,{x:0,z:0});
    }
    f.put(0,0,state('water')+7);f.put(2,0,state('water')+7);f.put(3,0,'stone');
    // 还在向挡墙流水，但上游供水已断。下一次水位变化可能把角色重新推向深槽。
    f.move(base);
    assert.deepEqual(f.walking.streamRetreat?.(f.context,route,base),{yaw,bank:true,landed:false});
    f.put(1,0,state('water')+7);f.put(3,0,'water');
    assert.deepEqual(f.walking.streamRetreat?.(f.context,route,base),{yaw,bank:true,landed:false});
    f.put(2,0,state('water')+6);
    assert.deepEqual(f.walking.streamRetreat?.(f.context,route,base),{yaw,bank:true,landed:true});
    f.put(1,0,'water');
    assert.deepEqual(f.walking.streamRetreat?.(f.context,route,base),{yaw,bank:true,landed:true});
    f.move(p);f.put(1,0,'air');
    // 浅台的反向水流只有接触时才会推动角色。
    assert.deepEqual(f.walking.streamRetreat?.(f.context,route,p),{yaw,bank:true,landed:false});
    f.move(base);
    assert.deepEqual(f.walking.streamRetreat?.(f.context,route,base),{yaw,bank:false,landed:false});
    f.put(0,0,'air');
    assert.deepEqual(f.walking.streamRetreat?.(f.context,route,base),{yaw,bank:true,landed:true});
    for(const [y,name] of /** @type {const} */([[2,'air'],[2,'magma_block'],[3,'lava'],[5,'stone']])){
      f.put(0,0,name,y);assert.equal(f.walking.streamRetreat?.(f.context,route,base),null);
      f.put(0,0,y===2?'stone':'air',y);
    }
    f.put(-1,0,'air');assert.equal(f.walking.streamRetreat?.(f.context,route,base),null);
  }
});

test('浅水单向上溯从挡块前到静水才算停靠，四个方向均按实际水流出发',t=>{
  for(const [dx,dz,yaw] of [[1,0,-90],[-1,0,90],[0,1,0],[0,-1,180]])for(const mode of /** @type {const} */(['water','water_only'])){
    const f=stream(t,dx,dz),goal={...f.at(4),mode};
    f.move(f.at(-0.2));
    const peek=f.preview(goal);
    assert.ok(peek.route?.length,JSON.stringify(peek));
    assert.deepEqual(peek.route.at(-1),f.at(4));
    assert.equal(Object.hasOwn(peek,'upstreamYaw'),false);
    assert.ok(f.walking.wadingStep?.(f.at(1),f.context,mode)?.reason);
    const plan=f.walking.plan(goal,f.context);
    assert.deepEqual(plan.route,peek.route);
    assert.deepEqual(f.walking.wadingStep?.(f.at(1),f.context,mode),{reason:null,contact:true,upstreamYaw:yaw});
    f.move(f.at(3));
    assert.ok(f.walking.wadingStep?.(f.at(3),f.context,mode,true)?.reason);
    assert.equal(f.walking.arrived(goal,f.context,f.at(3)),false);
    f.move(f.at(3.7));
    assert.equal(f.walking.wadingStep?.(f.at(4),f.context,mode,true)?.upstreamYaw,yaw);
    f.move(f.at(4));
    assert.deepEqual(f.walking.wadingStep?.(f.at(4),f.context,mode,true),{reason:null,contact:true});
    assert.equal(f.walking.arrived(goal,f.context,f.at(4)),true);
  }
});

test('逆流不上岸、不走横流和跌水，水源仍受推力或下游无挡块时不启程',t=>{
  for(const kind of ['bank','waterfall','thin','side','stop','current','cap','hole','head','entity','air','oxygen','budget','diagonal']){
    const f=stream(t),goal={...f.at(4),mode:/** @type {const} */('water_only')};
    if(kind==='bank')f.put(3,0,'air');
    if(kind==='waterfall')f.put(2,0,state('water')+8);
    if(kind==='thin')f.put(0,0,state('water')+4);
    if(kind==='side')f.put(2,1,state('water')+3);
    if(kind==='stop')goal.z=f.at(3).z;
    if(kind==='current')f.put(3,0,state('water')+3);
    if(kind==='cap')f.put(-1,0,'air');
    if(kind==='hole')f.put(1,0,'water',0);
    if(kind==='head')f.put(2,0,'stone',2);
    if(kind==='entity')f.boat(f.at(2));
    if(kind==='oxygen'||kind==='air')f.player.metadata.entries.push({
      key:1,name:'airSupply',type:'int',source:{kind:'serverMetadata'},value:kind==='air'?0:30});
    if(kind==='budget')f.clock.advanceTo(9500);
    if(kind==='diagonal')goal.x+=0.1;
    const plan=f.walking.plan(goal,f.context);
    assert.equal(plan.route,null,kind);
    if(kind==='budget')assert.equal(plan.reason,'budget_exhausted');
  }
  const f=stream(t);
  assert.equal(f.preview({...f.at(4),mode:'wade'}).route,null);
  f.move(f.at(4));
  assert.equal(f.preview({...f.at(0),mode:'water_only'}).route,null);
});

test('逆流过程中每帧复核前方水位、停靠点、脚下支撑和漂回通道',t=>{
  for(const kind of ['flow','floor','stop','cap','other','blocked','mode','replan','oxygen']){
    const f=stream(t),goal={...f.at(4),mode:/** @type {const} */('water_only')};
    assert.ok(f.walking.plan(goal,f.context).route?.length);
    f.move(f.at(1));
    if(kind==='flow')f.put(2,1,state('water')+3);
    if(kind==='floor')f.put(1,0,'air',0);
    if(kind==='stop')f.put(4,0,state('water')+1);
    if(kind==='cap')f.put(-1,0,'air');
    if(kind==='other')f.put(0,1,'dirt');
    if(kind==='blocked')f.put(3,0,'stone');
    if(kind==='replan')f.walking.plan({...f.at(4),mode:'walk'},f.context);
    if(kind==='oxygen')f.player.metadata.entries.push({key:1,name:'airSupply',type:'int',source:{kind:'serverMetadata'},value:30});
    const step=f.walking.wadingStep?.(f.at(2),f.context,kind==='mode'?'water':'water_only');
    assert.ok(step);
    assert.equal(step.reason===null,kind==='other',kind);
  }
});

test('水路穿越深槽，水面起点与水下起点均可上浮到同一出口，预览不外泄内部高度',t=>{
  const {f,target}=channel(t);
  const plan=f.walking.plan(target,f.context);
  assert.ok(plan.route,JSON.stringify(plan));assert.equal(plan.surface,3);
  assert.equal(Object.hasOwn(f.preview(target),'surface'),false);
  assert.deepEqual(f.preview(target).route,plan.route);
  assert.equal(f.preview({...goal,y:3}).route,null);
  f.move({...next,y:1});
  assert.ok(f.preview(target).route);
  assert.equal(f.walking.swimStep?.({...next,y:3,z:5.5},f.context,'water_only',3),null);
  f.move({...next,y:3.12});
  assert.ok(f.preview(target).route);
  f.set(8,5,5,'stone');
  assert.ok(f.walking.swimStep?.({...next,y:3,z:5.5},f.context,'water_only',3));
  assert.equal(f.preview(target).route,null);
});

test('同一深水操作重查水柱时复用仍有效的流向，世界改变或来源失效即重查',t=>{
  const {f,target}=channel(t);
  const read=f.domain.worldPort.readFluid;assert.ok(read);
  let reads=0,live=true;
  /** @type {typeof read} */
  const instrument=(cell,ctx)=>{
    reads++;const entry=read(cell,ctx);
    return {...entry,isCurrent:()=>live&&entry.isCurrent()};
  };
  Object.assign(f.domain.worldPort,{readFluid:instrument});
  const plan=f.walking.plan(target,f.context);
  assert.ok(plan.route);assert.equal(plan.surface,3);
  const check=()=>f.walking.swimStep?.({...next,y:3},f.context,'water_only',3);
  assert.equal(check(),null);
  const first=reads;assert.ok(first>0);
  assert.equal(check(),null);assert.equal(reads,first);
  f.set(8,2,5,'stone');
  assert.equal(check(),null);assert.ok(reads>first);
  live=false;
  assert.equal(check(),'expired');
  live=true;
  f.set(8,3,4,state('water')+1);assert.ok(check());
});

test('深槽底部需要实际水下呼吸，效果不足或水流、出口、实体任一不合格均拒绝',t=>{
  const {f,target}=channel(t),dive={...target,y:1,z:5.5};
  assert.equal(f.preview(dive).route,null);
  assert.deepEqual(f.walking.plan(dive,f.context),{route:null,reason:'unsafe_ground',waterIssue:'breathingTime'});
  assert.equal(Object.hasOwn(f.preview(dive),'waterIssue'),false);
  const effect={effect:'minecraft:water_breathing',durationTicks:5};
  Object.assign(f.player.effects,{effects:[effect]});
  assert.equal(f.preview(dive).route,null);
  effect.durationTicks=500;
  assert.deepEqual(f.preview(dive).route?.at(-1),{x:8.5,y:1,z:5.5});
  f.set(8,3,5,state('water')+1);assert.equal(f.preview(target).route,null);
  assert.equal(Object.hasOwn(f.walking.plan(dive,f.context),'waterIssue'),false);
  f.set(8,3,5,'water');f.set(8,2,7,'water');
  assert.equal(f.preview(target).route,null);
  f.set(8,2,7,'stone');f.boat({...next,z:5.5,y:3.6});
  assert.equal(f.preview(target).route,null);
});

test('海豚的恩惠不能代替呼吸，潮涌能量与水下呼吸只取最长有效时长，水底仍保留换气余量',t=>{
  const {f,target}=channel(t),dive={...target,y:1,z:6.5};
  f.attributes.push({key:'generic.water_movement_efficiency',value:1});
  const power={effect:'minecraft:conduit_power',durationTicks:198};
  const potion={effect:'minecraft:water_breathing',durationTicks:198};
  const dolphin={effect:'minecraft:dolphins_grace',durationTicks:-1};
  Object.assign(f.player.effects,{effects:[dolphin]});
  assert.equal(f.preview(dive).route,null);
  Object.assign(f.player.effects,{effects:[power,potion]});
  assert.equal(f.preview(dive).route,null);
  for(const first of [power,potion]){
    first.durationTicks=199;
    assert.ok(f.preview(dive).route);
    first.durationTicks=198;
  }
  Object.assign(f.player.effects,{effects:[power]});
  power.durationTicks=-1;assert.ok(f.preview(dive).route);
  f.move(dive);power.durationTicks=99;
  assert.equal(f.walking.arrived(dive,f.context,dive,3),false);
  power.durationTicks=100;
  assert.equal(f.walking.arrived(dive,f.context,dive,3),true);
  f.player.metadata.entries.push({key:1,name:'airSupply',type:'int',source:{kind:'serverMetadata'},value:60});
  power.durationTicks=-1;
  assert.equal(f.walking.arrived(dive,f.context,dive,3),false);
});

test('缓降或改变重力不沿用普通下潜估时，已经到达水底和原路线的上浮仍可核对',t=>{
  for(const phase of ['slow',0,0.04,0.12]){
    const {f,target}=channel(t),deep={...target,...next};
    const breathing={effect:'minecraft:water_breathing',durationTicks:500};
    const gravity={key:'generic.gravity',value:0.08};
    f.attributes.push(gravity);
    Object.assign(f.player.effects,{effects:[breathing]});
    const {route}=f.walking.plan(deep,f.context);
    assert.ok(route?.length);
    if(typeof phase==='number')gravity.value=phase;
    else Object.assign(f.player.effects,{effects:[breathing,{effect:'minecraft:slow_falling',durationTicks:500,amplifier:0}]});
    assert.equal(f.preview(deep).route,null);
    assert.equal(!!f.preview(target).route,phase!==0);
    assert.ok(f.walking.swimStep?.(next,f.context,'water_only',3,true));
    f.move(next);
    assert.deepEqual(f.preview(deep).route,[]);
    assert.equal(f.walking.arrived(deep,f.context,next,3),true);
    Object.assign(f.player.position.velocity,{x:0,z:0});
    f.move({...next,y:3.1});
    assert.equal(f.walking.swimStep?.({...next,y:3},f.context,'water_only',3,false,{route,onGround:false}),null);
    assert.equal(f.walking.swimExit?.(f.context,route).route?.at(-1)?.y,3);
    assert.equal(f.walking.swimExit?.(f.context,route).reason,'expired');
  }
});

test('水中终点允许经过干地和浅台再横渡深槽，站稳前不交接，全程水路和浅水请求不放行',t=>{
  const {f,target}=channel(t),entry={...origin,y:3};
  f.set(8,2,1,'stone');f.set(8,2,2,'stone');
  f.move({...entry,z:1.5});
  const input={...target,mode:/** @type {const} */('water')};
  assert.equal(f.preview(target).route,null);
  assert.equal(f.preview({...target,mode:'wade'}).route,null);
  const preview=f.preview(input),plan=f.walking.plan(input,f.context);
  assert.ok(preview.route?.length&&plan.route&&plan.stages,JSON.stringify({preview,plan}));
  assert.equal(Object.hasOwn(preview,'stages'),false);
  assert.deepEqual(preview.route,plan.route);
  const [dry,wet]=plan.stages;
  assert.equal(plan.stages.length,2);assert.equal(dry.surface,undefined);assert.equal(wet.surface,3);
  assert.deepEqual(dry.route.at(-1),entry);assert.deepEqual(wet.route.at(-1),{x:target.x,y:3,z:target.z});
  assert.equal(f.walking.advanceWaterStage?.(f.context,dry,wet,entry),false);
  f.move(entry);
  assert.equal(f.walking.advanceWaterStage?.(f.context,dry,{...wet},entry),false);
  assert.equal(f.walking.advanceWaterStage?.(f.context,dry,wet,{...entry,z:1.5}),false);
  assert.equal(f.walking.advanceWaterStage?.(f.context,dry,wet,entry),true);
  assert.equal(f.walking.advanceWaterStage?.(f.context,dry,wet,entry),false);
  assert.equal(f.walking.swimStep?.(wet.route[0],f.context,'water_only',3,false),null);
});

test('岸上到静水浅台时合并比较绕陆和横渡的总耗时，不能游泳仍可步行绕行',t=>{
  for(const land of [2,7]){
    const {f,target}=channel(t);
    f.set(8,2,1,'stone');f.set(8,2,2,'stone');f.move({x:8.5,y:3,z:1.5});
    for(let x=land;x<8;x++){f.set(x,2,2,'stone');f.set(x,2,7,'stone');}
    for(let z=3;z<=6;z++)f.set(land,2,z,'stone');
    const input={...target,mode:/** @type {const} */('water')};
    assert.equal(f.preview(target).route,null);
    const plan=f.walking.plan(input,f.context);
    assert.ok(plan.route,JSON.stringify(plan));assert.deepEqual(f.preview(input).route,plan.route);
    assert.equal(!!plan.stages,land===2,JSON.stringify(plan));
    assert.equal(plan.route.some(p=>p.x===land+0.5),land===7,JSON.stringify(plan));
    if(land===2)assert.ok(plan.route.every(p=>p.x===8.5));
    f.attributes.push({key:'generic.gravity',value:1});
    assert.ok(f.preview(input).route?.some(p=>p.x===land+0.5));
  }
});

test('从刚停靠的浅台再次出发，不为格心前的短距离单独增加一次交接',t=>{
  for(const mode of /** @type {const} */(['water','water_only'])){
    const {f,target}=channel(t);
    f.move({x:8.5,y:3,z:3.47});
    const plan=f.walking.plan({...target,mode},f.context);
    assert.ok(plan.route&&plan.route.length,JSON.stringify(plan));
    assert.equal(plan.stages,undefined);assert.equal(plan.surface,3);
  }
});

test('两段深水之间的干地须从浅台上岸再入水，旧游泳段的撤离入口不再有效',t=>{
  const {f,target}=channel(t);
  f.move({x:8.5,y:3,z:1.5});
  f.set(8,2,1,'stone');f.set(8,3,1,'water');
  for(let y=1;y<=3;y++)f.set(8,y,2,'water');
  f.set(8,3,4,'air');f.set(8,2,4,'stone');f.set(8,2,5,'stone');
  assert.equal(f.preview(target).route,null);
  const plan=f.walking.plan({...target,mode:'water'},f.context);
  assert.ok(plan.route&&plan.stages,JSON.stringify(plan));
  assert.deepEqual(plan.stages.map(stage=>stage.surface),[3,undefined,3]);
  const [swim,walk,again]=plan.stages;
  assert.equal(swim.target.z,3.5);assert.equal(walk.target.z,5.5);
  const {x,y,z}=swim.target;
  f.move({x,y,z});Object.assign(f.player.position.velocity,{x:0,y:0,z:0});
  assert.equal(f.walking.advanceWaterStage?.(f.context,swim,walk,{x,y,z}),true);
  assert.equal(f.walking.swimStep?.({x,y,z},f.context,'water_only',3,false,{route:swim.route,onGround:true}),'expired');
  f.move(walk.target);assert.equal(f.walking.advanceWaterStage?.(f.context,walk,again,walk.target),true);
  assert.equal(f.walking.swimStep?.(walk.target,f.context,'water_only',3,false,{route:swim.route,onGround:true}),'expired');
  assert.equal(f.walking.swimStep?.(walk.target,f.context,'water_only',3,false,{route:again.route,onGround:true}),null);
});

test('混合水路起步和交接分开核对呼吸与父期限，不能从悬空的岸边跨到深水',t=>{
  for(const stop of ['air','duration','floor','reset']){
    const {f,target}=channel(t),entry={...origin,y:3};
    f.set(8,2,1,'stone');f.set(8,2,2,'stone');f.move({...entry,z:1.5});
    const input={...target,mode:/** @type {const} */('water'),y:1,z:5.5};
    assert.equal(f.preview(input).route,null);
    const effect={effect:'minecraft:water_breathing',durationTicks:600};
    Object.assign(f.player.effects,{effects:[effect]});
    if(stop==='floor')f.set(8,2,3,'water');
    const plan=f.walking.plan(input,f.context);
    if(stop==='floor'){assert.equal(plan.route,null);continue;}
    assert.ok(plan.route&&plan.stages,JSON.stringify(plan));
    const [dry,wet]=plan.stages;f.move(entry);
    assert.equal(wet.route.at(-1)?.y,1);
    if(stop==='air')effect.durationTicks=99;
    if(stop==='duration')f.clock.advanceTo(f.context.deadlineMonoMs-200);
    if(stop==='reset')f.walking.plan(target,f.context);
    assert.equal(f.walking.advanceWaterStage?.(f.context,dry,wet,entry),false);
  }
});

test('新深水行程的升力须满足每格十刻，呼吸效果不能代替上浮能力',t=>{
  for(const [gravity,slowFalling,allowed] of /** @type {const} */([
    [1,false,false],[1,true,false],[0.32,false,false],[0.125,false,false],
    [0.125,true,true],[0.12,false,true],[0.08,false,true],[0.08,true,true],[0,false,true]
  ])){
    const {f,target}=channel(t);
    f.attributes.push({key:'generic.gravity',value:gravity});
    f.move(next);
    const canLand=allowed&&gravity>0;
    if(!slowFalling)assert.equal(!!f.preview(target).route,canLand);
    Object.assign(f.player.effects,{effects:[{effect:'minecraft:water_breathing',durationTicks:500},
      ...slowFalling?[{effect:'minecraft:slow_falling',durationTicks:500,amplifier:0}]:[]]});
    assert.equal(!!f.preview(target).route,canLand);
    assert.equal(!!f.walking.plan(target,f.context).route,canLand);
    assert.deepEqual(f.preview({...target,...next}).route,[]);
    f.move({...origin,y:3});
    assert.equal(!!f.preview(target).route,canLand);

    // 从碰撞后速度为零的水底开始，用实际物理和上浮控制逐刻核对第一格。
    const actor=f.domain.playerPort.snapshot();
    let y=2,velocity={x:0,y:0,z:0};
    for(let tick=0;tick<=10&&y<3;tick++){
      const p={...next,y};
      const frame=swimFrame(actor,p,velocity,y===2,[target],0,target,3,true,()=>false);
      assert.ok(frame?.rescue);
      const jumping=tick!==0&&frame.keys.jump;
      const vy=(Math.abs(velocity.y)<0.003?0:velocity.y)+(jumping?Math.fround(0.04):0);
      const travel=preparePlayerTravel({velocity:{x:0,y:vy,z:0},input:{x:0,y:0,z:0},yaw:0,pitch:0,
        medium:'water',onGround:y===2,sprinting:false,flying:false,passenger:false,swimming:false,gliding:false,
        slowFalling,dolphinsGrace:false,climbing:false,scaffolding:false,shiftDown:false,jumping,powderSnowWalkable:false,
        fluidAbove:false,discardFriction:false,noGravity:false,gravity,speed:0.1,flyingSpeed:0.05,blockFriction:0.6,
        waterEfficiency:0,fluidHeight:3+Math.fround(8/9)-y,eyeHeight:1.62,levitation:null});
      const previousY=y;
      y=Math.max(2,y+travel.movement.y);
      velocity=finishPlayerTravel(travel,{velocity:{x:0,y:y-previousY,z:0},horizontalCollision:false,
        previousY,positionY:y,canStepOut:()=>false,climbing:false,powderSnowWalkable:false,chunkLoaded:true,minY:0});
    }
    assert.equal(y>=3,allowed,JSON.stringify({gravity,slowFalling,y}));
  }
});

test('原地下潜计入向上余速时沿用物理刻的速度清零阈值',t=>{
  for(const vy of [0,0.002999,0.003]){
    const {f}=channel(t),target={...next,mode:/** @type {const} */('water_only')};
    const p={...next,y:3},v={x:0,y:vy,z:0};
    f.move(p);Object.assign(f.player.position.velocity,v);
    Object.assign(f.player.effects,{effects:[{effect:'minecraft:water_breathing',durationTicks:182}]});
    assert.equal(!!f.preview(target).route,vy<0.003);
    const frame=swimFrame(f.domain.playerPort.snapshot(),p,v,false,[next],0,target,3,false,()=>true);
    assert.equal(frame?.landing,vy<0.003);assert.equal(frame?.diveMs,vy<0.003?4200:4250);
  }
});

test('已对准水底但还在上浮时预留回落时间，呼吸时长和父期限在预览、首帧与余程一致',t=>{
  for(const vy of [-0.02,0,0.1]){
    const {f}=channel(t),target={...next,mode:/** @type {const} */('water_only')};
    const p={...next,y:3.1},velocity={x:0,y:vy,z:0};
    f.move(p);Object.assign(f.player.position.velocity,velocity);
    const ticks=vy>0?107:87,effect={effect:'minecraft:water_breathing',durationTicks:187};
    Object.assign(f.player.effects,{effects:[effect]});
    const frame=()=>swimFrame(f.domain.playerPort.snapshot(),p,velocity,false,[target],0,target,3,false,()=>true);
    assert.equal(!!f.preview(target).route,vy<=0);
    assert.equal(frame()?.rescue,vy>0);
    assert.equal(frame()?.diveMs,(ticks+2)*50);
    effect.durationTicks=100+ticks-1;
    assert.equal(f.preview(target).route,null);assert.equal(frame()?.landing,false);
    effect.durationTicks++;
    assert.ok(f.preview(target).route);assert.ok(frame()?.landing);
    const boundary=f.context.deadlineMonoMs-(ticks+2)*50;
    f.clock.advanceTo(boundary-1);assert.ok(f.walking.plan(target,f.context).route);
    f.clock.advanceTo(boundary);assert.equal(f.walking.plan(target,f.context).reason,'budget_exhausted');
    if(vy>0){
      const later=swimFrame(f.domain.playerPort.snapshot(),{...p,y:p.y+vy},{...velocity,y:vy*Math.fround(0.8)-0.005},
        false,[target],0,target,3,false,()=>true);
      assert.ok(later?.landing&&later.diveMs<=(ticks+1)*50);
    }
  }
});

test('持续零或负重力时不派发无法落回浅台的深水路线，原操作仍能上浮',t=>{
  for(const gravity of [0,-0.1]){
    const {f,target}=channel(t);
    f.move(next);
    const {route}=f.walking.plan(target,f.context);
    assert.ok(route?.length);
    f.attributes.push({key:'generic.gravity',value:gravity});
    assert.equal(f.preview(target).route,null);
    const actor=f.domain.playerPort.snapshot(),velocity={x:0,y:0,z:0};
    Object.assign(f.player.position.velocity,velocity);
    const surface=swimFrame(actor,{...next,y:3.2},velocity,false,route,0,target,3,false,()=>true);
    assert.ok(surface?.mustExit&&surface.rescue&&!surface.keys.forward);
    const first=swimFrame(actor,next,velocity,true,route,0,target,3,false,()=>true);
    assert.ok(first?.mustExit&&first.keys.jump&&!first.keys.forward);
    const frame=swimFrame(actor,next,velocity,true,route,0,target,3,true,()=>true);
    assert.ok(frame?.rescue&&frame.keys.jump&&!frame.keys.forward);
    assert.equal(f.walking.swimStep?.(frame.coast,f.context,'water_only',3,false,{route,onGround:true}),null);
    f.move(target);
    assert.deepEqual(f.preview(target).route,[]);
  }
});

test('途中重力增大只撤销继续横移的资格，原水柱仍允许尝试自救',t=>{
  const {f,target}=channel(t);
  f.move(next);
  const {route}=f.walking.plan(target,f.context);
  assert.ok(route?.length);
  const velocity={x:0,y:-0.0625,z:0};
  Object.assign(f.player.position.velocity,velocity);
  f.attributes.push({key:'generic.gravity',value:1});
  const actor=f.domain.playerPort.snapshot();
  const frame=swimFrame(actor,next,velocity,true,route,0,target,3,false,()=>true);
  assert.ok(frame?.rescue&&frame.keys.jump&&!frame.keys.forward);
  assert.equal(f.walking.swimStep?.(frame.coast,f.context,'water_only',3,false,{route,onGround:true}),null);
  assert.equal(f.preview(target).route,null);
});

test('三格离底横移按半效水中移动效率计时，服务端冲刺修饰不缩短呼吸与期限预算',t=>{
  for(const sprint of [false,true]){
    const {f,target}=channel(t),deep={...target,y:1,z:6.5};
    f.attributes.push({key:'generic.water_movement_efficiency',value:1});
    if(sprint){
      const source=createPlayerAttributes();
      t.after(()=>source.dispose());
      source.apply({sequence:1,properties:[{key:'generic.movement_speed',value:0.1,
        modifiers:[{uuid:'minecraft:sprinting',amount:Math.fround(0.3),operation:2}]}]});
      f.attributes[0]=source.read('generic.movement_speed');
      assert.ok(f.attributes[0].value>0.12);
      assert.equal(source.readMovementSpeed(false),0.1);
      f.domain.playerPort.physicalPort={readMovementSpeed:source.readMovementSpeed};
    }
    // 离底后 3 格需向上取整到 17 刻，另有 82 刻下潜和 100 刻呼吸余量。
    const effect={effect:'minecraft:water_breathing',durationTicks:198};
    Object.assign(f.player.effects,{effects:[effect]});
    assert.equal(f.preview(deep).route,null);
    effect.durationTicks=199;
    assert.ok(f.preview(deep).route);
    const boundary=f.context.deadlineMonoMs-(17+82+2)*50;
    f.clock.advanceTo(boundary-1);
    assert.ok(f.walking.plan(deep,f.context).route);
    f.clock.advanceTo(boundary);
    assert.equal(f.walking.plan(deep,f.context).reason,'budget_exhausted');
  }
});

test('空气耗尽仅原深水计划可复核本水柱及无输入惯性，不能另开路线、改向或通过终点',t=>{
  const {f,target}=channel(t);
  const plan=f.walking.plan(target,f.context);
  assert.ok(plan.route?.length&&plan.surface===3);
  const ascent={route:plan.route},point={...next,y:3};
  f.move(next);
  const air={key:1,name:'airSupply',type:'int',source:{kind:'serverMetadata'},value:1};
  f.player.metadata.entries.push(air);
  const check=()=>f.walking.swimStep?.(point,f.context,'water_only',3,false,ascent);
  assert.equal(f.walking.swimStep?.(point,f.context,'water_only',3),null);
  for(const value of [0,-1]){
    air.value=value;
    assert.equal(f.preview(target).route,null);
    assert.ok(f.walking.swimStep?.(point,f.context,'water_only',3));
    assert.equal(check(),null);
    assert.ok(f.walking.swimStep?.(point,f.context,'water_only',3,true,ascent));
    assert.ok(f.walking.swimStep?.({...point,z:4.51},f.context,'water_only',3,false,ascent));
    assert.ok(f.walking.swimStep?.(point,f.context,'water_only',3,false,{route:[...plan.route]}));
    assert.ok(f.walking.swimStep?.(point,f.context,'water',3,false,ascent));
    assert.equal(f.walking.arrived(target,f.context,target,3),false);
  }
  Object.assign(f.player.position.velocity,{x:0,z:0.02});
  const coast={...point,z:point.z+0.02*(1/(1-Math.fround(0.8)))};
  const drifting={...ascent,onGround:false};
  assert.equal(f.walking.swimStep?.(coast,f.context,'water_only',3,false,drifting),null);
  assert.ok(f.walking.swimStep?.({...coast,z:coast.z+0.001},f.context,'water_only',3,false,drifting));
  air.type='float';assert.ok(check());air.type='int';
  f.player.metadataFlags.shared.swimming=true;assert.ok(check());f.player.metadataFlags.shared.swimming=false;
  f.set(8,4,4,'stone');assert.ok(check());f.set(8,4,4,'air');
  assert.equal(check(),null);
  f.allowRead(()=>true);
  assert.equal(f.walking.swimStep?.(point,{...f.context},'water_only',3,false,ascent),'expired');
  assert.deepEqual(f.walking.plan(target,f.context),{route:null,reason:'unsupported',waterIssue:'lowAir'});
  assert.equal(check(),'expired');
});

test('浅台旁的墙不掩盖同层深水路的换气要求，区块和玩家失效仍按原原因返回',t=>{
  const {f,target}=channel(t);
  const air={key:1,name:'airSupply',type:'int',source:{kind:'serverMetadata'},value:40};
  f.player.metadata.entries.push(air);
  f.set(7,3,3,'stone');
  for(const mode of /** @type {const} */(['water_only','water'])){
    const goal={...target,mode};
    air.value=40;
    const plan=f.walking.plan(goal,f.context);
    assert.deepEqual(plan,{route:null,reason:'obstructed',waterIssue:'lowAir'});
    const preview=f.preview(goal);
    assert.equal(preview.route,null);assert.equal(preview.reason,'obstructed');
    assert.equal(Object.hasOwn(preview,'waterIssue'),false);
    air.value=41;assert.ok(f.walking.plan(goal,f.context).route?.length);
  }
  air.value=40;
  f.player.position.replyCompleted=false;
  assert.deepEqual(f.walking.plan(target,f.context),{route:null,reason:'not_synced'});
  f.player.position.replyCompleted=true;
  f.move({...origin,x:16.5,y:3});
  assert.deepEqual(f.walking.plan(target,f.context),{route:null,reason:'not_loaded'});
  f.controller.abort();
  assert.deepEqual(f.walking.plan(target,f.context),{route:null,reason:'expired'});
});

test('深水起步和水底到达都保留按当前深度计算的换气余量',t=>{
  const {f,target}=channel(t);
  f.move(next);
  const air={key:1,name:'airSupply',type:'int',source:{kind:'serverMetadata'},value:60};
  f.player.metadata.entries.push(air);
  Object.assign(f.player.effects,{effects:[{effect:'minecraft:water_breathing',durationTicks:500}]});
  const below={...next,mode:target.mode};
  assert.equal(f.preview(target).route,null);
  assert.equal(f.walking.arrived(below,f.context,next,3),false);
  for(const mode of /** @type {const} */(['water','water_only'])){
    assert.deepEqual(f.walking.plan({...target,mode},f.context),{route:null,reason:'unsafe_ground',waterIssue:'lowAir'});
    assert.equal(Object.hasOwn(f.preview({...target,mode}),'waterIssue'),false);
  }
  assert.deepEqual(f.walking.plan(below,f.context),{route:null,reason:'unsafe_ground',waterIssue:'lowAir'});
  air.value=61;
  assert.ok(f.preview(target).route?.length);
  assert.ok(f.walking.plan(target,f.context).route?.length);
  assert.equal(f.walking.arrived(below,f.context,next,3),true);
});

test('深槽边缘按目标深度核对实际脚盒和惯性停点，半径不能替代完整支撑',t=>{
  const {f,target}=channel(t);
  const edge={...next,y:3,z:4.28},deep={...target,y:1,z:4.34};
  f.move(edge);
  Object.assign(f.player.effects,{effects:[{effect:'minecraft:water_breathing',durationTicks:500}]});
  assert.deepEqual(f.walking.plan(deep,f.context).route?.at(-1),{x:8.5,y:1,z:4.34});
  assert.equal(f.walking.swimStep?.({...edge,y:1},f.context,'water_only',3,true),'unsafe_ground');
  assert.equal(f.walking.swimStep?.({...edge,y:1,z:4.34},f.context,'water_only',3,true),null);
});

test('下潜按父期限预留横移、下沉和连续停稳时间，独立预览仍按读期限检查',t=>{
  const {f,target}=channel(t),deep={...target,y:1,z:4.5};
  f.move({...next,y:3});
  Object.assign(f.player.effects,{effects:[{effect:'minecraft:water_breathing',durationTicks:500}]});
  f.clock.advanceTo(5799);
  assert.ok(f.walking.plan(deep,f.context).route);
  assert.equal(f.walking.plan({...deep,z:5.5},f.context).reason,'budget_exhausted');
  f.clock.advanceTo(5800);
  assert.equal(f.walking.plan(deep,f.context).reason,'budget_exhausted');
  f.clock.advanceTo(9000);
  assert.equal(f.walking.plan(deep,f.context).reason,'budget_exhausted');
  assert.ok(f.preview(deep).route);
});

test('从水底起浮时首刻按着地阻尼，余程按离底阻尼复核滑行外沿',t=>{
  for(const efficiency of [0,1])for(const onGround of [false,true]){
    const {f,target}=channel(t),start={...next,x:8.46},velocity={x:0.1,y:0,z:0};
    f.move(start);Object.assign(f.player.position.velocity,velocity);
    f.attributes.push({key:'generic.water_movement_efficiency',value:efficiency});
    const {route}=f.walking.plan(target,f.context);assert.ok(route?.length);
    const actor=f.domain.playerPort.snapshot();
    const frame=swimFrame(actor,start,velocity,onGround,route,0,target,3,true,()=>false);
    assert.ok(frame?.keys.jump&&!frame.keys.forward);
    const first=waterTravelFactors({speed:0.1,onGround,waterEfficiency:efficiency,sprinting:false,dolphinsGrace:false});
    const later=waterTravelFactors({speed:0.1,onGround:false,waterEfficiency:efficiency,sprinting:false,dolphinsGrace:false});
    const reach=start.x+velocity.x*(1+first.drag/(1-later.drag));
    const sweep=frame.sweep??frame.coast;
    assert.ok(Math.abs(frame.coast.x-(start.x+velocity.x/(1-first.drag)))<1e-10);
    assert.ok(Math.abs(sweep.x-reach)<1e-10);
    if(efficiency&&onGround)assert.ok(frame.coast.x<8.7&&sweep.x>8.7);
    assert.equal(f.walking.swimStep?.(sweep,f.context,'water_only',3,false,{route,onGround}),'unsafe_ground');
    f.set(9,1,4,'water');f.set(9,2,4,'water');f.set(9,3,4,'water');
    assert.equal(f.walking.swimStep?.(sweep,f.context,'water_only',3,false,{route,onGround}),null);
  }
});

test('剩余期限放不下原岸回程时留在当前浅台，余量足够才优先原岸',t=>{
  for(const budget of [1500,8000]){
    const {f,target}=channel(t),deep={...target,y:1,z:6.5};
    Object.assign(f.player.effects,{effects:[{effect:'minecraft:water_breathing',durationTicks:500}]});
    const {route}=f.walking.plan(deep,f.context);assert.ok(route);
    Object.assign(f.player.effects,{effects:[],revision:2});Object.assign(f.player.position.velocity,{x:0,y:0,z:0});
    f.clock.advanceTo(f.context.deadlineMonoMs-budget);
    const p={...target,y:3.1};
    f.move(p);
    assert.equal(f.walking.swimStep?.(target,f.context,'water_only',3,false,{route,onGround:false}),null);
    const exit=f.walking.swimExit?.(f.context,route);
    assert.equal(exit?.route?.at(-1)?.z,budget===1500?7.5:3.5);
  }
});

test('横渡时在水面停住才能绕过新障碍，原会话、原路和剩余期限都要符合',t=>{
  for(const phase of ['clear','disjoint','stale','low','fast','deadline','changed']){
    const {f,target}=channel(t);
    for(let z=4;z<=7;z++){
      f.set(9,2,z,'stone');f.set(9,3,z,'water');
    }
    const {route}=f.walking.plan(target,f.context);assert.ok(route?.length);
    const p={...next,y:3.1};
    f.move(p);Object.assign(f.player.position.velocity,{x:0,y:0,z:0});
    f.set(8,4,6,'stone');
    if(phase==='disjoint')f.set(9,4,6,'stone');
    const probe=()=>f.walking.swimBypass?.(f.context,route,1,p);
    assert.equal(probe()?.reason,'expired');
    assert.equal(f.walking.swimStep?.({...p,y:3},f.context,'water_only',3,false,{route,onGround:false}),null);
    assert.equal(f.walking.swimBypass?.(f.context,[...route],1,p).reason,'expired');
    assert.equal(f.walking.swimBypass?.(f.context,route,1,{...p,z:p.z+0.1}).reason,'expired');
    if(phase==='fast')Object.assign(f.player.position.velocity,{z:0.04});
    if(phase==='stale')f.move(p);
    if(phase==='low')f.player.metadata.entries.push({key:1,name:'airSupply',type:'int',source:{kind:'serverMetadata'},value:20});
    if(phase==='deadline')f.clock.advanceTo(f.context.deadlineMonoMs-150);
    if(phase==='changed')f.set(9,4,5,'stone');
    const detour=probe();
    if(phase==='clear'){
      assert.ok(detour?.route?.length,JSON.stringify(detour));
      assert.ok(detour.route.some(p=>p.x>9&&p.z>=6));
      assert.equal(detour.route.at(-1)?.z,target.z);
      assert.equal(f.walking.swimStep?.({...p,y:3},f.context,'water_only',3,false,{route,onGround:false}),'expired');
      assert.equal(f.walking.swimStep?.({...p,y:3},f.context,'water_only',3,false,{route:detour.route,onGround:false}),null);
      assert.equal(f.walking.swimBypass?.(f.context,detour.route,0,p).reason,'expired');
      assert.equal(f.walking.swimExit?.(f.context,detour.route).route?.at(-1)?.z,origin.z);
    }else if(phase==='disjoint'||phase==='deadline'){
      assert.equal(detour?.route,null);
      if(phase==='disjoint')assert.equal(f.walking.swimExit?.(f.context,route).route?.at(-1)?.z,origin.z);
    }else assert.equal(detour?.reason,'expired',phase);
  }
});

test('只有原深水路线的同帧上浮复核可触发一次撤离，优先原浅台，缺失或断开时搜寻另一岸',t=>{
  for(const phase of ['home','bottom','cut','none','changed','late']){
    const {f,target}=channel(t),deep={...target,y:1,z:6.5};
    if(phase==='bottom')f.move(next);
    Object.assign(f.player.effects,{effects:[{effect:'minecraft:water_breathing',durationTicks:500}]});
    const preview=f.preview(deep);
    assert.ok(preview.route);
    assert.equal(f.walking.swimExit?.(f.context,preview.route).reason,'expired');
    const {route}=f.walking.plan(deep,f.context);
    assert.ok(route);
    assert.equal(f.walking.swimExit?.(f.context,route).reason,'expired');
    Object.assign(f.player.effects,{effects:[],revision:2});
    Object.assign(f.player.position.velocity,{x:0,z:0});
    const p={...next,y:3.1,z:phase==='home'?6.5:5.5};
    f.move(p);
    if(['cut','none'].includes(phase))f.set(8,3,4,'stone');
    if(phase==='none')f.set(8,3,6,'stone');
    const rise={route,onGround:false};
    assert.equal(f.walking.swimStep?.({...p,y:3},f.context,'water_only',3,false,rise),null,phase);
    assert.equal(f.walking.swimExit?.(f.context,[...route]).reason,'expired');
    if(phase==='changed')f.move(p);
    if(phase==='late')f.clock.advanceTo(f.context.deadlineMonoMs);
    const escape=f.walking.swimExit?.(f.context,route);
    assert.ok(escape);
    if(phase==='changed'||phase==='late')assert.equal(escape.reason,'expired');
    else if(phase==='none')assert.equal(escape.route,null);
    else{
      const last=escape.route?.at(-1);
      assert.ok(last&&last.y===3,JSON.stringify({phase,escape}));
      if(phase==='home')assert.equal(last.z,3.5);
      if(phase==='cut')assert.equal(last.z,7.5);
      assert.ok(last.z===3.5||last.z===7.5);
    }
    assert.equal(f.walking.swimExit?.(f.context,route).reason,'expired');
  }
});

test('上浮仍受同一父期限、实体和水柱修订约束',t=>{
  for(const phase of ['deadline','abort','body','flow','actor']){
    const {f,target}=channel(t),plan=f.walking.plan(target,f.context);
    assert.ok(plan.route?.length);
    f.move(next);
    f.player.metadata.entries.push({key:1,name:'airSupply',type:'int',source:{kind:'serverMetadata'},value:0});
    const ascent={route:plan.route};
    if(phase==='deadline')f.clock.advanceTo(f.context.deadlineMonoMs);
    if(phase==='abort')f.controller.abort();
    if(phase==='body')f.boat({...next,y:3.6});
    if(phase==='flow')f.set(8,2,4,state('water')+1);
    if(phase==='actor')f.player.scope={...f.player.scope,entityRevision:2};
    assert.ok(f.walking.swimStep?.({...next,y:3},f.context,'water_only',3,false,ascent),phase);
  }
});

test('浅水终点允许干地接近，半径内干地不算到达，全程水路拒绝干地和中间离水',t=>{
  const f=fixture(t),water=/** @type {const} */('water'),only=/** @type {const} */('water_only');
  const target={...goal,mode:water,distance:5};
  f.set(8,1,7,'water');
  assert.equal(f.walking.arrived(target,f.context),false);
  const plan=f.preview(target);assert.ok(plan.route,plan.reason??'');
  assert.ok(plan.route.length);
  const last=plan.route.at(-1);assert.ok(last&&last.z>=7.3&&last.z<=7.7);
  assert.equal(f.preview({...target,mode:only}).route,null);
  f.set(8,1,3,'water');
  assert.equal(f.preview({...goal,mode:only}).route,null);
  for(const z of [4,5,6])f.set(8,1,z,'water');
  assert.equal(f.preview().route,null);
  const route=f.preview({...goal,mode:only});
  assert.equal(route.mode,only);
  assert.deepEqual(route.route,[next,{...next,z:5.5},{...next,z:6.5},goal]);
  assert.deepEqual(f.walking.wadingStep?.(next,f.context,only),{reason:null,contact:true});
  f.move(goal);
  assert.deepEqual(f.preview({...goal,mode:only}).route,[]);
  assert.equal(f.walking.arrived({...goal,distance:1,mode:water},f.context,{...goal,x:9.1}),false);
  assert.equal(f.walking.wadingStep?.({...goal,x:9.5},f.context,water,true).reason,'unsafe_ground');
  assert.equal(f.walking.wadingStep?.({...goal,x:9.5},f.context,water,false).reason,null);
  assert.equal(f.walking.arrived({...goal,mode:'wade'},f.context),false);
  assert.ok(f.preview({...goal,x:9.5,mode:'wade'}).route);
  f.move({...goal,x:9.1});
  for(const mode of /** @type {const} */(['water','wade','water_only']))
    assert.equal(f.walking.arrived({...goal,distance:1,mode},f.context),false);
});

test('涉水路线核对实际水流、头顶、落脚、氧气、能力与世界修订，不放行深水或失效来源',t=>{
  const f=fixture(t),target={...next,mode:/** @type {const} */('water')};
  const check=()=>f.walking.wadingStep?.(next,f.context,'water');
  f.set(8,1,4,'water');
  assert.deepEqual(check(),{reason:null,contact:false});
  const source=state('water'),current=motion.stateById(source+1).fluid;
  assert.ok(current&&!current.source&&current.kind==='water');
  for(const [x,y,z,id] of /** @type {const} */([[8,2,4,'water'],[8,1,4,source+1],[9,1,4,source+1],
    [8,2,4,'stone'],[8,0,4,'magma_block'],[8,0,4,'air'],[8,1,4,'lava'],[8,1,4,'bubble_column']])){
    f.set(x,y,z,id);
    assert.ok(check()?.reason,String(id));
    f.set(x,y,z,y===0?'stone':z===4&&x===8&&y===1?'water':'air');
    assert.equal(check()?.reason,null);
  }
  f.player.body.dimensions.eyeHeight=1;
  assert.equal(check()?.reason,'unsupported');
  f.player.body.dimensions.eyeHeight=1.62;
  f.player.body.scale=0.7;
  assert.equal(check()?.reason,'unsupported');
  f.player.body.scale=1;
  f.player.metadata.entries.push({key:1,name:'airSupply',type:'int',source:{kind:'serverMetadata'},value:0});
  assert.equal(check()?.reason,'unsupported');
  f.player.metadata.entries[0].value=100;
  assert.equal(check()?.reason,null);
  f.player.metadataFlags.shared.swimming=true;
  assert.equal(check()?.reason,'unsupported');
  f.player.metadataFlags.shared.swimming=false;
  for(const change of [()=>f.player.metadata.lastSequence++,()=>f.player.metadata.lastOrdinal++,
    ()=>f.player.attributes.lastSequence++,()=>f.player.effects.revision++]){
    f.hooks.onRead=()=>{f.hooks.onRead=()=>{};change();};
    assert.equal(f.walking.plan(target,f.context).reason,'expired');
  }
  const read=f.domain.worldPort.readFluid;assert.ok(read);
  /** @type {typeof read} */
  const stale=(p,c)=>({...read(p,c),isCurrent:()=>false});
  Object.assign(f.domain.worldPort,{readFluid:stale});
  assert.equal(check()?.reason,'expired');
  Object.assign(f.domain.worldPort,{readFluid:undefined});
  assert.equal(check()?.reason,'unsupported');
});

test('同一地形按水陆速度选择路线，水中效率提高后可以改走近路',t=>{
  const f=fixture(t),end={...goal,z:12.5,mode:/** @type {const} */('wade')};
  for(let z=5;z<11;z++)f.set(8,1,z,'water');
  const fastLand=f.preview(end);
  assert.ok(fastLand.route?.some(p=>p.x!==origin.x),JSON.stringify(fastLand));
  f.attributes.push({key:'generic.water_movement_efficiency',value:1});
  const fastWater=f.preview(end);
  assert.ok(fastWater.route?.every(p=>p.x===origin.x),JSON.stringify(fastWater));
});

test('完整墙、低顶、液体、危险表面、断崖和实体均须找有实际净空的绕路',t=>{
  for(const [block,y] of /** @type {const} */([['stone',1],['stone',2],['water',1],['lava',1],['magma_block',0],['fire',1],['air',0],['boat',1]])){
    const f=fixture(t);
    if(block==='boat')f.boat({...origin,z:5.5});else f.set(8,y,5,block);
    const result=f.preview();
    assert.ok(result.route,block+': '+result.reason);assert.deepEqual(result.route.at(-1),goal);
    assert.ok(result.route.some(p=>p.x!==origin.x));assert.equal(result.route.some(p=>p.x===origin.x&&p.z===5.5),false);
    for(const point of result.route){assert.equal(f.walking.check(point,f.context),null);f.move(point);}
  }
});

test('阻隔后方内容变化不改变失败信息，未知列、边界、预算和未同步分别表达',t=>{
  const f=fixture(t);
  for(const [x,z] of [[8,2],[8,4],[7,3],[9,3]])f.set(x,1,z,'stone');
  const initial=f.preview();
  assert.equal(initial.reason,'obstructed');assert.equal(initial.route,null);
  f.set(8,1,7,'lava');assert.deepEqual(f.preview(),initial);
  assert.ok(f.reads.every(p=>p.z<7));
  assert.equal(f.preview({...goal,x:128}).reason,'out_of_bounds');
  assert.equal(f.preview({...goal,y:16}).reason,'out_of_bounds');
  assert.equal(f.preview({...goal,z:100}).reason,'budget_exhausted');
  f.move({...origin,x:15.5});assert.equal(f.preview().reason,'not_loaded');
  f.player.position.replyCompleted=false;assert.equal(f.preview().reason,'not_synced');
});

for(const block of ['powder_snow','scaffolding']){
  test('四面围墙外的格内形状不影响原地到达，实际脚位仍拦截 '+block,t=>{
    const f=fixture(t),here={x:8.5,y:1,z:8.5};
    f.move(here);
    for(const [x,z] of [[8,7],[8,9],[7,8],[9,8]])f.set(x,1,z,'stone');
    const initial=f.preview(here);
    assert.deepEqual(initial.route,[]);
    f.set(9,1,9,block);
    assert.deepEqual(f.preview(here),initial);
    assert.equal(f.walking.arrived(here,f.context),true);
    assert.equal(f.walking.check(here,f.context),null);
    f.set(8,2,8,block);
    assert.equal(f.walking.arrived(here,f.context),false);
    f.set(8,2,8,'air');
    f.set(8,1,8,block);
    assert.equal(f.preview(here).reason,block==='powder_snow'?'unsafe_ground':'unsupported');
    assert.equal(f.walking.arrived(here,f.context),false);
  });
}

test('邻格中可能伸出方块边界的未知碰撞仍阻止原地到达',t=>{
  const f=fixture(t);
  f.set(9,1,3,'shulker_box');
  assert.equal(f.preview(origin).reason,'unsupported');
  assert.equal(f.walking.arrived(origin,f.context),false);
});

test('取消、父期限、跨代次、世界或实体修订变化均使规划结果失效',t=>{
  for(const phase of ['cancel','timeout','epoch','world','entity','disconnect']){
    const f=fixture(t);
    f.hooks.onRead=()=>{
      f.hooks.onRead=()=>{};
      if(phase==='cancel')f.controller.abort();
      if(phase==='timeout')f.clock.advanceTo(10000);
      if(phase==='epoch')f.session.executionGeneration++;
      if(phase==='world')f.set(8,1,5,'dirt');
      if(phase==='entity')f.tick();
      if(phase==='disconnect')f.disconnect();
    };
    assert.equal(f.walking.plan(goal,f.context).reason,'expired',phase);
  }
});

test('范围受限的路线拒绝界外起点与捷径，允许绕行边界上的合法格心',()=>{
  /** @param {Point} start @param {number} min */
  const plan=(start,min)=>findWalkingPath({start,costPerBlock:1,check:()=>{},
    stance:{range:0,current:()=>true,accept:p=>p.x===goal.x&&p.z===goal.z,
      within:p=>p.x>=min&&p.x<=8.5&&p.z>=3.5&&p.z<=7.5},
    step:(from,x,z)=>x===8.5&&z===5.5?'obstructed':{point:{x,y:1,z},cost:Math.hypot(from.x-x,from.z-z)}
  },goal);
  assert.equal(plan({...origin,x:9.5},7.5).reason,'out_of_bounds');
  assert.equal(plan(origin,8.5).route,null);
  const {route}=plan(origin,7.5);
  assert.ok(route&&route.some(p=>p.x===7.5));
  assert.ok(route.every(p=>p.x>=7.5&&p.x<=8.5));
  assert.deepEqual(route.at(-1),goal);
});

test('A* 按整条路线的累计旅行代价比较，保留更长但更快的通路',()=>{
  const result=findWalkingPath({start:origin,costPerBlock:1,check:()=>{},step:(from,x,z)=>{
    if(z<3||z>8||x<7||x>10)return 'out_of_bounds';
    return {point:{x,y:1,z},cost:Math.hypot(from.x-x,from.z-z)*(x===8.5&&z===5.5?10:1)};
  }},goal);
  assert.ok(result.route);assert.deepEqual(result.route.at(-1),goal);
  assert.ok(result.route.every(p=>p.x!==8.5||p.z!==5.5));
});

test('平地十格斜向和四十格直行都有完整路线，斜切角仍验证两侧支撑及净空',t=>{
  const f=fixture(t);f.move({x:0.5,y:1,z:0.5});
  for(let x=-1;x<=2;x++)for(let z=-1;z<=0;z++)if(x||z)f.column(x,z);
  const diagonal={x:10.5,y:1,z:10.5},straight={x:40.5,y:1,z:0.5};
  const result=f.preview(diagonal);
  assert.equal(result.reason,null);assert.equal(result.route?.length,10);
  assert.deepEqual(result.route?.at(-1),diagonal);
  assert.deepEqual(f.preview(straight).route?.at(-1),straight);
  const adjacent={x:1.5,y:1,z:1.5};
  assert.equal(f.walking.check(adjacent,f.context),null);
  f.set(1,1,0,'stone');
  assert.equal(f.walking.check(adjacent,f.context),'obstructed');
  assert.deepEqual(f.preview(adjacent).route,[{x:0.5,y:1,z:1.5},adjacent]);
  f.set(1,1,0,'air');f.set(0,0,1,'air');
  assert.equal(f.walking.check(adjacent,f.context),'unsafe_ground');
  assert.deepEqual(f.preview(adjacent).route,[{x:1.5,y:1,z:0.5},adjacent]);
});

/** @param {import('node:test').TestContext} t @param {'wall'|'corner'|'step'} layout
 * @param {readonly import('../src/contracts/block-rules.js').CollisionBox[]} [entityBoxes] */
function narrow(t,layout,entityBoxes=[]){
  const f=fixture(t,16),start={x:0.5,y:17,z:0.5};
  f.move(start);f.column(-1,0);f.column(0,-1);f.column(-1,-1);
  for(let i=0;i<4;i++){
    f.set(2,17,i,'stone');
    if(layout==='corner')f.set(i,17,2,'stone');
  }
  if(layout==='step')f.set(1,17,0,'oak_slab');
  const graph=createWalkingSurface({context:f.context,readBlock:f.world.readPort.readBlock,rules,motion,
    bounds:{minX:0,maxX:4,minZ:0,maxZ:layout==='corner'?4:1},entityBoxes,revision:f.world.snapshot().revision,
    minY:16,maxY:32,width:0.6,height:1.8,speed:0.1,stepHeight:0.6,check:()=>{}});
  /** @param {Target} target @param {Point} [from] */
  const plan=(target,from=start)=>findWalkingPath({...graph,start:from,costPerBlock:10,check:()=>{}},target);
  /** @param {Target} target */
  function last(target){
    const result=plan(target);
    assert.equal(result.reason,null);assert.ok(result.route?.length);
    let p=start;
    for(const next of result.route){
      const edge=graph.step(p,next.x,next.z);
      assert.ok(typeof edge!=='string');assert.deepEqual(edge.point,next);
      p=next;
    }
    assert.ok(atWalkingGoal(p,target));
    return p;
  }
  return {start,graph,plan,last};
}

test('精确目标碰墙但容差内有支撑，终点保留制动余地，不移动已达标的角色',t=>{
  const f=narrow(t,'wall'),target={x:1.8,y:17,z:0.5,distance:0.2};
  assert.equal(f.graph.step(f.start,1.8,0.5),'obstructed');
  assert.notEqual(typeof f.graph.step(f.start,1.65,0.5),'string');
  const end=f.last(target);
  assert.ok(end.x>1.6&&end.x<1.7);assert.equal(end.z,0.5);
  assert.deepEqual(f.plan(target,end).route,[]);
  assert.deepEqual(f.plan({...target,x:1.61,distance:0.1}).route?.at(-1),{x:1.61,y:17,z:0.5});
});

test('最小半径和恰在边界的安全脚位可达，半径外、垂直错层和双轴堵角不得放宽',t=>{
  const f=narrow(t,'wall'),target={x:1.8,y:17,z:0.5,distance:0.1};
  f.last(target);f.last({...target,x:1.79});
  assert.equal(f.plan({...target,x:1.81}).route,null);
  assert.equal(f.plan({...target,y:17.5,distance:0.2}).route,null);
  const slab=narrow(t,'step');
  assert.equal(slab.last({...target,y:17.5,distance:0.2}).y,17.5);
  const corner=narrow(t,'corner'),diagonal={...target,z:1.8,distance:0.2};
  const end=corner.last(diagonal);
  assert.ok(end.x<1.7&&end.z<1.7);
  assert.equal(corner.plan({...diagonal,distance:0.14}).route,null);
});

test('墙边落脚只受本段实体影响，不由远处同轴实体改变',t=>{
  const goal={x:1.8,y:17,z:0.5,distance:0.2};
  const box={minX:1.94,maxX:2.54,minY:17,maxY:18.8,minZ:0,maxZ:1};
  const original=narrow(t,'wall').last(goal);
  const distant=narrow(t,'wall',[{...box,minZ:12,maxZ:13}]).last(goal);
  const near=narrow(t,'wall',[box]).last(goal);
  assert.deepEqual(distant,original);
  assert.ok(near.x<original.x&&near.x+0.3<=box.minX);
});
