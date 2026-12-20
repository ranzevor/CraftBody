import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as turn } from 'node:timers/promises';
import { createContextFactory } from '../src/application/actionContext.js';
import { horizontalAxisBlocked } from '../src/contracts/movement-collision.js';
import { createWalkingPreview } from '../src/bootstrap/walkingPreview.js';
import { createChunkWorld } from '../src/world/chunkWorld.js';
import { createEntityClientStore } from '../src/physics/entityClientStore.js';
import { createEntityCollisionQuery } from '../src/physics/entityCollisionQuery.js';
import { createFluidEnvironmentQuery } from '../src/physics/fluidEnvironmentQuery.js';
import { minecraftEntityTypes } from '../src/adapters/minecraft/entityTypeData.js';
import { minecraftEntityMath as math, minecraftShulkerSupplier } from '../src/adapters/minecraft/entityCollisionData.js';
import { createWalkingControl, walkingPolicy } from '../src/bootstrap/walkingControl.js';
import { settleActionResult } from '../src/contracts/action-result.js';
import { createPhysicsContexts } from '../src/physics/physicsContext.js';
import { createPlayerControlInput } from '../src/physics/playerControlInput.js';
import { createPlayerMotionSamples } from '../src/physics/playerMotionSamples.js';
import { wadingProfile } from '../src/physics/walkingSteering.js';
import { swimFrame } from '../src/physics/swimSteering.js';
import { finishPlayerTravel, playerMovementInput, preparePlayerTravel } from '../src/physics/playerTravel.js';
import { createVoxelMovementResolver } from '../src/physics/voxelMovementResolver.js';
import { createControlArbiter } from '../src/scheduler/controlArbiter.js';
import { createPlayerEntity } from '../src/world/playerEntity.js';
import { atWalkingGoal, findWalkingPath } from '../src/world/walkingPath.js';
import { createWalkingSurface } from '../src/world/walkingSurface.js';
import { minecraftBlockRules as rules } from '../src/adapters/minecraft/blockRulesData.js';
import { minecraftBlockMotion as motion } from '../src/adapters/minecraft/blockMotionData.js';
import { FakeClock } from './helpers/fakeClock.js';
import { playerLogin } from './helpers/playerIdentity.js';

/** @typedef {import('../src/contracts/walking.js').Point} Point */
/** @typedef {import('../src/contracts/walking.js').WalkingTarget} Target */
/** @typedef {import('../src/application/motionActions.js').MotionReceipt} Receipt */
/** @typedef {'write'|'reject'|'pending'|'stale'|'expired'} WriteMode */
/** @param {number} x @param {number} [z] */
function foot(x,z=0.5){return {x,y:64,z};}

/** 输入经过真实租约、动力学与样本写出。提供体素形状时逐帧求解碰撞和着地状态。
 * @param {import('node:test').TestContext} t
 * @param {{route?:Point[],budget?:number,inputMs?:number,riseAt?:number,start?:Point,speed?:number,gravity?:number,wet?:(point:Point)=>boolean,stream?:(point:Point)=>number,surface?:number,
 * plannerFactory?:(player:import('../src/contracts/player-entity.js').PlayerEntityPort,context:import('../src/contracts/kernel.js').ActionContext,
 * session:import('../src/contracts/kernel.js').SessionSnapshot)=>import('../src/contracts/walking.js').WalkingPlanner,
 * support?:(p:Point)=>boolean,escape?:Point[]|null,shapes?:readonly import('../src/contracts/movement-collision.js').CollisionShape[]}} [options] */
function fixture(t,{route=[foot(1.5)],budget=10000,inputMs=100,riseAt=Infinity,start=foot(0.5),speed,gravity=0.08,
  shapes,plannerFactory,wet=()=>false,stream=()=>0,surface,support=()=>true,escape}={}){
  const clock=new FakeClock();
  /** @type {import('../src/contracts/kernel.js').SessionSnapshot} */
  const session={sessionRef:'walk',epoch:1,dimensionEpoch:1,executionGeneration:1,state:'ready',
    gameVersion:'1.21.1',dimensionRef:'minecraft:overworld',isolated:false};
  const getSession=()=>session;
  const authority={botRef:'A',permissions:['motion','view']};
  const contexts=createContextFactory({...authority,sessionRef:'walk',clock,getSnapshot:getSession,
    cleanupTimeoutMs:100,advanceExecution:()=>{},settleExecution:async()=>true,isolate:()=>assert.fail('不应隔离角色')});
  const context=contexts.beginOperation(authority,budget);
  const player=createPlayerEntity({identityInput:playerLogin({scope:{sessionRef:'walk',epoch:1,configurationEpoch:1,
    dimensionEpoch:1,entityRevision:1}}),clock,isCurrent:()=>true,onPositionInvalidation:()=>true,onDeath:()=>true});
  player.applyAbilities({sequence:2,flags:0,flyingSpeed:Math.fround(0.05),walkingSpeed:Math.fround(0.1)});
  player.applyHealth({sequence:3,health:20,food:20,saturation:5});
  /** @param {number} sequence @param {Point} p */
  const correct=(sequence,p)=>player.applyPosition({sequence,teleportId:sequence,flags:0,...p,yaw:0,pitch:0}).complete();
  correct(4,start);
  if(speed!==undefined)player.applyAttributes({sequence:5,properties:[{key:'generic.movement_speed',value:speed,modifiers:[]}]});
  if(gravity!==0.08)player.applyAttributes({sequence:6,properties:[{key:'generic.gravity',value:gravity,modifiers:[]}]});
  const physics=createPhysicsContexts({clock,getSession,getEntityScope:()=>player.binding});
  const samples=createPlayerMotionSamples({clock,getSession,getPlayer:player.snapshot,validateRead:physics.validate});
  const input=createPlayerControlInput({clock,maxInputDurationMs:inputMs,
    validateLease:(lease,ctx,resources)=>arbiter.controlPort.validateLease(lease,ctx,resources)});
  const arbiter=createControlArbiter({clock,getSnapshot:getSession,validateContext:contexts.validate,writeFrame:input.write,
    settleOwner:async()=>({settled:true}),isolate:()=>assert.fail('意外的写入失败'),maxInputDurationMs:inputMs,cleanupTimeoutMs:100});
  /** @type {Set<Parameters<Parameters<typeof createWalkingControl>[0]['subscribe']>[0]>} */const listeners=new Set();
  /** @type {import('../src/contracts/walking.js').WalkingReason|null} */let barrier=null;
  /** @type {(next:Point)=>void} */let onCheck=()=>{};
  /** @type {import('../src/contracts/player-control.js').PlayerControlFrame[]} */const frames=[];
  /** @type {Point[]} */const visited=[];
  /** @type {Target[]} */const plans=[];
  /** @type {string[]} */const packets=[];
  /** @type {object|null} */let pendingToken=null;
  const resolver=createVoxelMovementResolver();
  let position={...start},velocity={x:0,y:0,z:0},revision=0,owned=false,onGround=true;
  const walking=createWalkingControl({getSession,player:player.snapshot,motion:samples.inspect,validate:contexts.validate,
    controls:arbiter.controlPort,maxInputDurationMs:inputMs,nextRevision:()=>++revision,contributed:input.contributed,
    subscribe:fn=>{listeners.add(fn);return ()=>listeners.delete(fn);},
    own:ctx=>{assert.equal(ctx,context);owned=true;},disown:ctx=>{assert.equal(ctx,context);owned=false;},
    planner:plannerFactory?.(player,context,session)??{waterSpeed:()=>player.physicalPort.readMovementSpeed(false),plan:goal=>{
        plans.push(goal);
        return {route,reason:null,surface};
      },
      swimExit(ctx,original){
        assert.equal(ctx,context);assert.equal(original,route);
        const retreat=escape===undefined?(start.y===surface?[foot(2.5),foot(1.5),start]:route):escape;
        const end=retreat?.at(-1);
        if(!retreat||!end)return {route:null,reason:'obstructed'};
        plans.push({...end,mode:'water_only'});
        return {route:retreat,reason:null,surface};
      },
      swimStep(next,ctx,_mode,level,terminal,ascent){
        onCheck(next);
        if(ascent){
          assert.equal(ctx,context);assert.equal(ascent.route,route);assert.ok(!terminal);
          assert.equal(next.y,level);
        }
        if(terminal&&!support(next))return 'unsafe_ground';
        return wadingProfile(player.snapshot(),!!ascent)?barrier:'unsupported';
      },check:next=>{onCheck(next);return barrier;},
      wadingStep(next,_context,mode,terminal){
        onCheck(next);
        const contact=wet(position);
        const wrongEnd=terminal&&(wet(next)!==(mode!=='wade')||stream(next)!==0);
        return {reason:mode==='water_only'&&!contact||wrongEnd?'unsafe_ground':barrier,contact,
          ...(stream(position)?{upstreamYaw:-90}:{})};
      },
      arrived:goal=>!barrier&&atWalkingGoal(position,goal)&&
        (!goal.mode||goal.mode==='walk'||wet(position)===(goal.mode!=='wade'))}});
  /** @param {boolean} [frozen] @param {WriteMode} [mode] */
  function step(frozen=false,mode='write'){
    const read=physics.beginFrame(50);
    walking.beforeTick();
    assert.ok(samples.issuerPort.observe(read));
    const frame=input.read();
    if(frame)frames.push(frame);
    const sneak=frame?.keys.sneak??false;
    const yaw=frame?.view?.yaw??player.snapshot().position.position.yaw??0;
    const movement=frame?playerMovementInput(frame.keys,{movingSlowly:sneak,sneakingSpeed:0.3,
      usingItem:false,passenger:false}):{x:0,y:0,z:0};
    const snapshot=player.snapshot(),attrs=snapshot.attributes.attributes;
    const slowFalling=snapshot.effects.effects.some(effect=>effect.effect==='minecraft:slow_falling');
    const waterEfficiency=attrs.find(row=>row.key==='generic.water_movement_efficiency')?.value??0;
    const vertical=Math.abs(velocity.y)<0.003?0:velocity.y;
    const pushed=velocity.x+stream(position);
    const travel=preparePlayerTravel({
      velocity:{x:Math.abs(pushed)<0.003?0:pushed,y:vertical+(surface!==undefined&&frame?.keys.jump?Math.fround(0.04):0),z:Math.abs(velocity.z)<0.003?0:velocity.z},
      input:movement,yaw,pitch:frame?.view?.pitch??0,medium:wet(position)?'water':'air',onGround,sprinting:false,flying:false,passenger:false,
      swimming:false,gliding:false,slowFalling,dolphinsGrace:false,climbing:false,scaffolding:false,shiftDown:sneak,
      jumping:false,powderSnowWalkable:false,fluidAbove:false,discardFriction:false,noGravity:false,
      gravity:attrs.find(row=>row.key==='generic.gravity')?.value??0.08,
      speed:player.physicalPort.readMovementSpeed(false),flyingSpeed:0.05,blockFriction:0.6,waterEfficiency,
      fluidHeight:wet(position)?Math.fround(8/9):0,eyeHeight:Math.fround(1.62),levitation:null});
    const priorY=position.y;
    let dx=frozen?0:travel.movement.x,dy=0,dz=frozen?0:travel.movement.z;
    if(shapes){
      const radius=Math.fround(0.6)/2,{x,y,z}=position;
      const bounds={minX:x-radius,maxX:x+radius,minY:y,maxY:y+Math.fround(1.8),minZ:z-radius,maxZ:z+radius};
      const hit=resolver.resolve({bounds,movement:travel.movement,shapes,stepShapes:shapes,stepHeight:0.6,onGround});
      assert.ok(hit.movement);
      ({x:dx,y:dy,z:dz}=hit.movement);
      onGround=travel.movement.y<0&&dy!==travel.movement.y||onGround&&(hit.stepped||travel.movement.y===0);
      position={x:x+dx,y:y+dy,z:z+dz};
    }else{
      position={x:position.x+dx,y:start.y,z:position.z+dz};
      if(position.x>=riseAt)position.y+=0.5;
    }
    visited.push(position);
    const hitX=horizontalAxisBlocked(travel.movement.x,dx),hitZ=horizontalAxisBlocked(travel.movement.z,dz);
    const clipped={x:hitX?0:travel.movement.x,y:dy===travel.movement.y?dy:0,z:hitZ?0:travel.movement.z};
    velocity=finishPlayerTravel(travel,{velocity:clipped,horizontalCollision:hitX||hitZ,previousY:priorY,
      canStepOut:()=>false,climbing:false,powderSnowWalkable:false,chunkLoaded:true,positionY:position.y,minY:0});
    const pose={...position,yaw,pitch:0};
    player.physicalPort.update({position:pose,velocity});
    const token=samples.issuerPort.capture(read,onGround,{sneaking:sneak,sprinting:false},()=>mode!=='stale'&&frame===input.read());
    physics.finishFrame(read);
    /** @type {Promise<Receipt>|null} */let sendPromise=null;
    if(token){
      const sub=samples.readPort.read(token);
      assert.ok(sub);
      const names=sub.packets.map(packet=>packet.name);
      if(mode==='pending')pendingToken=token;
      if(mode==='write'){
        for(const name of names)samples.readPort.commit(token,()=>{packets.push(name);return {status:'accepted',backpressured:false};});
        sendPromise=Promise.resolve({status:'sent',packets:names.length,packetNames:names});
      }else sendPromise=mode==='pending'?new Promise(()=>{}):
        Promise.resolve({status:'dropped',reason:mode==='expired'?'expired':'writeUncertain'});
    }
    for(const listen of listeners)listen({result:{status:'stepped',reason:null,inputFrame:frame,motionToken:token,
      jumped:false,sprinting:false,sneaking:sneak,pose:sneak?5:0,step:{status:'applied',reason:null,
        movement:{x:dx,y:pose.y-priorY,z:dz},position:pose,velocity,onGround,stepped:pose.y>priorY,worldRevision:1}},sendPromise});
  }
  step();packets.length=0;
  t.after(()=>{
    contexts.cancel(context.operationRef,'cancelled');
    assert.equal(listeners.size,0);assert.equal(owned,false);
    arbiter.dispose();input.dispose();samples.dispose();physics.dispose();player.dispose();contexts.dispose();
    assert.equal(clock.pendingCount,0);
  });
  /** @param {boolean} [frozen] @param {WriteMode} [mode] */
  async function tick(frozen,mode){clock.advanceTo(clock.nowMonoMs()+50);step(frozen,mode);await turn();}
  return {clock,packets,frames,visited,plans,tick,samples,correct,context,input,player,velocity:()=>velocity,
    cancel:()=>contexts.cancel(context.operationRef,'cancelled'),active:()=>owned,beforeTick:walking.beforeTick,
    settleReminder(uncertain=false){
      const token=pendingToken;
      assert.ok(token);
      assert.equal(samples.inspect().stationaryReminder,true);
      assert.deepEqual(samples.readPort.read(token)?.packets.map(packet=>packet.name),['position']);
      pendingToken=null;
      samples.readPort.commit(token,()=>{
        if(uncertain)throw new Error('无法确认重报写出。');
        packets.push('position');
        return {status:'accepted',backpressured:false};
      });
    },
    resample:()=>player.physicalPort.update({position:player.snapshot().position.position,velocity}),
    drift(){
      velocity={...velocity,x:0.01};
      player.physicalPort.update({position:player.snapshot().position.position,velocity});
    },
    /** @param {'notDue'|'stale'} [reason] @param {()=>void} [beforeReply] */
    skip(reason='notDue',beforeReply=()=>{}){
      walking.beforeTick();
      beforeReply();
      for(const listen of listeners)listen({result:{status:'skipped',reason,inputFrame:null,
        motionToken:null,jumped:false,sprinting:false,sneaking:false,pose:0,step:null},sendPromise:null});
    },
    /** @param {Target} target */reach:target=>walking.reach(target,context),
    /** @param {()=>boolean} current @param {(p:Point)=>boolean} [within] */
    approach:(current,within)=>walking.reach(foot(5.5),context,{current,within,range:4.5,accept:()=>true}),
    /** @param {(next:Point)=>void} fn */onCheck:fn=>{onCheck=fn;},
    /** @param {import('../src/contracts/walking.js').WalkingReason|null} reason */block:reason=>{barrier=reason;}};
}

/** @param {ReturnType<typeof fixture>} f @param {number} speed @param {(position:Point)=>string} terrain */
function checkSurface(f,speed,terrain){
  const surface=createWalkingSurface({context:f.context,rules,motion,revision:1,minY:0,maxY:16,
    bounds:{minX:0,maxX:16,minZ:0,maxZ:16},entityBoxes:[],width:Math.fround(0.6),height:Math.fround(1.8),speed,stepHeight:0.6,check:()=>{},
    readBlock(position,context){
      const rule=rules.stateByName?.(position.y===0?'stone':terrain(position));
      assert.ok(rule);
      return {value:{position,rule,stateId:rule.stateId,biomeId:0,biomeRef:'minecraft:plains',skyLight:null,blockLight:null,
        blockEntityInput:null,blockEntityInputCoverage:'notListed'},reason:null,coverage:null,stateRevision:1,
        sampledMonoMs:f.clock.nowMonoMs(),epoch:context.epoch,dimensionEpoch:context.dimensionEpoch};
    }});
  f.onCheck(next=>{
    const from=f.visited.at(-1);
    assert.ok(from);
    const descending=f.velocity().y<0&&from.y>next.y;
    const edge=surface.step(from,next.x,next.z,descending?next.y:undefined);
    f.block(typeof edge==='string'?edge:next.y!==edge.point.y?'unsafe_ground':null);
  });
  return surface;
}

/** @param {number} x @param {number} edge @param {number} y @param {number} [z] */
function bottom(x,edge,y,z=0){
  const minY=Math.min(60,y-1);
  return {coordinates:{x:[x,edge],y:[minY,y],z:[z,z+1]},boxes:[{minX:x,maxX:edge,minY,maxY:y,minZ:z,maxZ:z+1}]};
}

test('下潜终点虽在八厘米内，实际脚盒搭着浅台时仍横移，已在深槽正上方则直接下潜',async t=>{
  const deep={...foot(1.34),y:62};
  for(const x of [1.28,1.24,1.34]){
    /** @type {Point[]} */const checked=[];
    const f=fixture(t,{surface:64,wet:()=>true,start:foot(x),route:[deep],support:p=>{
      checked.push(p);
      return p.y===62&&p.x-Math.fround(0.6)/2>=1;
    },
      shapes:[bottom(0,1,64),bottom(1,5,62)]});
    if(x===1.24)f.drift();
    f.player.applyEffect({sequence:7,effect:'minecraft:water_breathing',amplifier:0,durationTicks:1200,flags:14});
    const work=f.reach({...deep,mode:'water_only'});
    for(let i=0;i<160&&f.active();i++)await f.tick();
    assert.equal(f.active(),false);
    const result=await work;
    assert.equal(result.outcome,'achieved',JSON.stringify(result));
    assert.equal(f.frames.some(frame=>frame.keys.forward),x!==1.34);
    if(x===1.24)assert.ok(checked.some(p=>p.y===62&&Math.abs(p.x-1.29)<1e-6));
    assert.ok(f.visited.every(p=>p.y>=64||p.x-Math.fround(0.6)/2>=1));
  }
});

test('水底出发丢失呼吸效果后只撤到可达浅台，出口断开或无支撑时不能报告停稳',async t=>{
  const deep={...foot(3.5),y:62};
  for(const phase of ['safe','blocked','gone']){
    const f=fixture(t,{surface:64,wet:()=>true,budget:20000,start:{...foot(1.5),y:62},route:[foot(2.5),deep],
      escape:phase==='blocked'?null:[foot(4.5)],support:p=>p.y!==64||phase!=='gone',
      shapes:[bottom(0,4,62),bottom(4,5,64)]});
    f.player.applyEffect({sequence:7,effect:'minecraft:water_breathing',amplifier:0,durationTicks:1200,flags:14});
    const work=f.reach({...deep,mode:'water_only'});
    for(let i=0;i<210&&f.active();i++){
      await f.tick();
      const p=f.visited.at(-1);
      if(p&&p.x>3.2&&p.y<63.2)break;
    }
    assert.ok(f.active());
    f.player.removeEffect({sequence:8,effect:'minecraft:water_breathing'});
    for(let i=0;i<130&&f.active();i++)await f.tick();
    assert.equal(f.active(),false);
    const result=await work,last=f.visited.at(-1);
    assert.equal(result.outcome,'partial',JSON.stringify(result));
    assert.equal(/浅水处停稳/.test(JSON.stringify(result.data)),phase==='safe');
    assert.ok(last&&last.y>=64);
    assert.equal(atWalkingGoal(last,foot(4.5)),phase==='safe');
    assert.equal(f.input.read(),null);
  }
});

test('下潜前复核耗时用去父期限余量时不再下沉，转向原期限内可达的浅台',async t=>{
  const deep={...foot(1.51),y:62};
  const f=fixture(t,{surface:64,wet:()=>true,budget:4260,start:foot(1.5),route:[deep],escape:[foot(0.5)],
    shapes:[bottom(0,1,64),bottom(1,5,62)]});
  f.player.applyEffect({sequence:7,effect:'minecraft:water_breathing',amplifier:0,durationTicks:1200,flags:14});
  f.onCheck(()=>{if(f.clock.nowMonoMs()===50)f.clock.advanceTo(65);});
  const work=f.reach({...deep,mode:'water_only'});
  for(let i=0;i<90&&f.active();i++)await f.tick();
  assert.equal(f.active(),false);
  const result=await work;
  assert.equal(result.outcome,'partial',JSON.stringify(result));
  assert.match(JSON.stringify(result.data),/浅水处停稳/);
  assert.ok(f.visited.every(p=>p.y>=64));
  assert.ok(f.clock.nowMonoMs()<f.context.deadlineMonoMs);
});

test('深水失去呼吸效果时上浮并回到原浅台，水底目标不能记作成功',async t=>{
  const deep={...foot(3.5),y:62};
  for(const phase of ['normal','removed','shortened','interrupt','correction','blocked']){
    const f=fixture(t,{surface:64,wet:()=>true,budget:20000,route:[foot(1.5),foot(2.5),deep],
      shapes:[bottom(0,1,64),bottom(1,5,62)]});
    f.player.applyEffect({sequence:7,effect:'minecraft:water_breathing',amplifier:0,durationTicks:1200,flags:14});
    const work=f.reach({...deep,mode:'water_only'});
    for(let i=0;i<210&&f.active()&&(f.visited.at(-1)?.y??0)>63.2;i++)await f.tick();
    assert.ok(f.active(),phase);
    if(phase==='removed')f.player.removeEffect({sequence:8,effect:'minecraft:water_breathing'});
    if(phase==='shortened')f.player.applyEffect({sequence:8,effect:'minecraft:water_breathing',amplifier:0,durationTicks:110,flags:14});
    if(phase==='interrupt')f.cancel();
    if(phase==='correction')f.correct(9,deep);
    if(phase==='blocked')f.block('unsafe_ground');
    for(let i=0;i<175&&f.active();i++)await f.tick();
    assert.equal(f.active(),false);
    const result=await work,last=f.visited.at(-1);
    assert.equal(result.outcome==='achieved',phase==='normal',JSON.stringify({phase,result,last}));
    if(phase==='removed'||phase==='shortened'){
      assert.equal(result.outcome,'partial');
      assert.match(JSON.stringify(result.data),/浅水处停稳/);
      assert.ok(last&&atWalkingGoal(last,foot(0.5)));
    }
    assert.equal(f.input.read(),null);
  }
});

test('潜到六格深的水底时逐刻重读两种呼吸来源，只要有充分的连续覆盖就继续，全部失效立即上浮撤回',async t=>{
  const bottomPoint={...foot(3.5),y:59},shelf=foot(0.5);
  for(const keep of ['power','potion','none']){
    const f=fixture(t,{surface:64,wet:()=>true,budget:26000,route:[foot(1.5),foot(2.5),bottomPoint],
      shapes:[bottom(0,1,64),bottom(1,5,59)]});
    for(const [i,effect] of ['minecraft:water_breathing','minecraft:conduit_power'].entries())
      f.player.applyEffect({sequence:7+i,effect,amplifier:0,durationTicks:1200,flags:14});
    const work=f.reach({...bottomPoint,mode:'water_only'});
    for(let i=0;i<300&&f.active()&&(f.visited.at(-1)?.y??0)>60.2;i++)await f.tick();
    assert.ok(f.active()&&(f.visited.at(-1)?.y??64)<=60.2,keep);
    if(keep!=='potion')f.player.removeEffect({sequence:9,effect:'minecraft:water_breathing'});
    if(keep!=='power')f.player.removeEffect({sequence:10,effect:'minecraft:conduit_power'});
    for(let i=0;i<220&&f.active();i++)await f.tick();
    assert.equal(f.active(),false);
    const result=await work,last=f.visited.at(-1);
    assert.equal(result.outcome,keep==='none'?'partial':'achieved',JSON.stringify({keep,result,last}));
    assert.ok(last&&atWalkingGoal(last,keep==='none'?shelf:bottomPoint));
    assert.equal(f.input.read(),null);
  }
});

test('深槽横渡时失去向下的重力，撤去横移，不能用停在水面代替浅台停稳',async t=>{
  for(const gravity of [0,-0.1]){
    const target=foot(4.5),exit=foot(0.5);
    const f=fixture(t,{surface:64,wet:()=>true,budget:20000,route:[target],escape:[exit],
      shapes:[bottom(0,1,64),bottom(1,4,62),bottom(4,5,64)]});
    const work=f.reach({...target,mode:'water_only'});
    for(let i=0;i<60&&f.active()&&(f.visited.at(-1)?.x??0)<1.7;i++)await f.tick();
    assert.ok(f.active()&&(f.visited.at(-1)?.x??0)>=1.7);
    const first=f.frames.length;
    f.player.applyAttributes({sequence:8,properties:[{key:'generic.gravity',value:gravity,modifiers:[]}]});
    for(let i=0;i<50&&f.active();i++)await f.tick();
    assert.equal(f.active(),false);
    const result=await work;
    assert.equal(result.outcome,'partial');
    assert.match(/** @type {any} */(result.data).message,/当前重力无法让角色在浅水处落脚/);
    assert.ok(f.frames.slice(first).every(frame=>!frame.keys.forward));
    assert.ok((f.visited.at(-1)?.x??5)<4);
    assert.equal(f.input.read(),null);
  }
});

test('进入下潜后缓降或重力变化立即改为原路上浮，恢复普通重力也不续潜',async t=>{
  const deep={...foot(1.5),y:62},exit=foot(0.5);
  for(const change of ['slow',0,0.04]){
    const f=fixture(t,{surface:64,wet:()=>true,budget:20000,start:foot(1.5),route:[deep],escape:[exit],
      shapes:[bottom(0,1,64),bottom(1,5,62)]});
    f.player.applyEffect({sequence:7,effect:'minecraft:water_breathing',amplifier:0,durationTicks:500,flags:14});
    const work=f.reach({...deep,mode:'water_only'});
    for(let i=0;i<80&&f.active()&&(f.visited.at(-1)?.y??0)>63.2;i++)await f.tick();
    assert.ok(f.active()&&(f.visited.at(-1)?.y??64)<=63.2);
    if(typeof change==='number')f.player.applyAttributes({sequence:8,properties:[{key:'generic.gravity',value:change,modifiers:[]}]});
    else f.player.applyEffect({sequence:8,effect:'minecraft:slow_falling',amplifier:0,durationTicks:500,flags:14});
    await f.tick();
    assert.equal(f.frames.at(-1)?.keys.jump,true);
    assert.equal(f.frames.at(-1)?.keys.forward,false);
    for(let i=0;i<50&&f.active()&&f.plans.length===1;i++)await f.tick();
    assert.equal(f.plans.length,2);
    assert.ok((f.visited.at(-1)?.y??0)>=64);
    if(typeof change==='number')f.player.applyAttributes({sequence:9,properties:[{key:'generic.gravity',value:0.08,modifiers:[]}]});
    else f.player.removeEffect({sequence:9,effect:'minecraft:slow_falling'});
    for(let i=0;i<100&&f.active();i++)await f.tick();
    assert.equal(f.active(),false);
    const result=await work,last=f.visited.at(-1);
    assert.equal(result.outcome,'partial');
    assert.match(JSON.stringify(result.data),/浅水处停稳/);
    assert.ok(last&&atWalkingGoal(last,exit));
    assert.equal(f.input.read(),null);
  }
});

test('离底横移预算不能借用起步着地加速，当前帧松键落点仍按本刻动力学',async t=>{
  const deep={...foot(3.5),y:62},target={...deep,mode:/** @type {const} */('water_only')};
  for(const durationTicks of [198,199]){
    const f=fixture(t,{surface:64,wet:()=>true,route:[deep],escape:null,shapes:[bottom(0,1,64),bottom(1,5,62)]});
    f.player.applyAttributes({sequence:6,properties:[
      {key:'generic.water_movement_efficiency',value:1,modifiers:[]},
      {key:'generic.movement_speed',value:0.1,modifiers:[{uuid:'minecraft:sprinting',amount:Math.fround(0.3),operation:2}]}
    ]});
    f.player.applyEffect({sequence:7,effect:'minecraft:water_breathing',amplifier:0,durationTicks,flags:14});
    const speed=f.player.physicalPort.readMovementSpeed(false),p={...foot(0.5),y:64.1};
    assert.equal(speed,0.1);
    for(const grounded of [true,false]){
      const frame=swimFrame(f.player.snapshot(),p,{x:0,y:0,z:0},grounded,[deep],0,target,64,false,()=>true,speed);
      assert.ok(frame);
      assert.equal(frame.diveMs,5050);
      assert.equal(frame.rescue,durationTicks===198);
      if(!frame.rescue){
        const expected=grounded?0.5+0.098/0.454:0.5+0.0588/0.327;
        assert.ok(Math.abs(frame.coast.x-expected)<1e-6);
      }
    }
    const work=f.reach(target);
    await f.tick();
    assert.equal(f.active(),durationTicks===199);
    if(f.active())f.cancel();
    assert.notEqual((await work).outcome,'achieved');
  }
});

test('自救中空气降至零或负值只继续上浮，换气后才重查浅台，过期、改位与障碍仍停止',async t=>{
  const target={...foot(4.5),mode:/** @type {const} */('water_only')};
  for(const phase of ['before','receipt','sync','expired','correction','blocked']){
    const f=fixture(t,{surface:64,wet:()=>true,budget:phase==='expired'?150:20000,
      start:{...foot(0.5),y:62},route:[foot(1.5),foot(2.5),foot(3.5),foot(4.5)],
      shapes:[{coordinates:{x:[0,4],y:[60,62],z:[0,1]},boxes:[{minX:0,maxX:4,minY:60,maxY:62,minZ:0,maxZ:1}]},
        {coordinates:{x:[4,5],y:[60,64],z:[0,1]},boxes:[{minX:4,maxX:5,minY:60,maxY:64,minZ:0,maxZ:1}]}]});
    /** @param {number} sequence @param {number} value */
    const air=(sequence,value)=>f.player.applyMetadataEntry({sequence,entryOrdinal:0,key:1,type:'int',value});
    if(phase==='sync')f.clock.advanceTo(50);
    const work=f.reach(target);
    air(7,1);
    if(phase==='before')air(8,0);
    const first=f.tick();
    if(phase!=='before')air(8,0);
    await first;
    assert.ok(f.active(),phase);
    air(9,-1);
    await f.tick();
    assert.ok(f.active()&&f.frames.at(-1)?.keys.jump,phase);
    if(phase==='correction')f.correct(10,foot(0.5));
    if(phase==='blocked')f.block('unsafe_ground');
    for(let i=0;i<30&&f.active()&&(f.visited.at(-1)?.y??0)<64;i++)await f.tick();
    const recovered=['before','receipt','sync'].includes(phase);
    if(recovered){
      assert.ok(f.active()&&(f.visited.at(-1)?.y??0)>=64,phase);
      air(10,1);
      await f.tick();
      assert.equal(f.plans.length,1);
      assert.ok(f.frames.every(frame=>!frame.keys.forward&&!frame.keys.left&&!frame.keys.right&&!frame.keys.back));
      assert.ok(f.visited.every(p=>p.x===0.5&&p.z===0.5));
      air(11,80);
      for(let i=0;i<190&&f.active();i++)await f.tick();
      assert.equal(f.plans.length,2);
      assert.ok(atWalkingGoal(f.visited.at(-1)??foot(0.5),target),phase);
    }else assert.equal(f.plans.length,1);
    assert.equal(f.active(),false,phase);
    const result=await work;
    assert.notEqual(result.outcome,'achieved');
    if(recovered){
      assert.equal(result.outcome,'partial');
      assert.match(JSON.stringify(result.data),/浅水处停稳/);
    }
    assert.equal(f.input.read(),null);
  }
});

test('脚位已在目标半径内但仍沾水，必须走完最后六厘米，原本在干地则不发移动',async t=>{
  const target={...foot(0.66),mode:/** @type {const} */('wade'),distance:0.1};
  for(const dry of [false,true]){
    const f=fixture(t,{start:foot(dry?0.68:0.72),wet:p=>p.x>0.7,route:dry?[]:[foot(0.66)]});
    const work=f.reach(target);
    for(let i=0;i<55&&f.active();i++)await f.tick();
    assert.equal(f.active(),false);
    const result=await work;
    assert.equal(result.outcome,'achieved',JSON.stringify(result));
    assert.equal(f.frames.some(frame=>frame.keys.forward),!dry);
    const end=f.visited.at(-1);
    assert.ok(end&&end.x<=0.7&&atWalkingGoal(end,target));
  }
});

test('逆流入静水前持续正向输入，不在仍受水推力时潜行或提前松键',async t=>{
  let flowing=false;
  /** @param {Point} p */
  const stream=p=>!flowing?0:p.x<3.701?-0.014:p.x<4.299?-0.007:0;
  const route=[foot(1.5),foot(2.5),foot(3.5),foot(4.5)],goal={...foot(4.5),distance:0.1,mode:/** @type {const} */('water_only')};
  const f=fixture(t,{route,wet:()=>true,stream,budget:20000});
  flowing=true;
  const work=f.reach(goal);
  for(let i=0;i<320&&f.active();i++){
    const prior=f.visited.at(-1);assert.ok(prior);
    await f.tick();
    if(stream(prior)){
      const frame=f.frames.at(-1);assert.ok(frame);
      assert.equal(frame.view?.yaw,-90);
      assert.ok(frame.keys.forward&&!frame.keys.sneak&&!frame.keys.jump);
    }
  }
  assert.equal(f.active(),false);
  const result=await work;assert.equal(result.outcome,'achieved',JSON.stringify(result));
  const last=f.samples.inspect().lastSent;
  assert.ok(last&&atWalkingGoal(last,goal)&&stream(last)===0);
  assert.ok(f.visited.every(p=>p.x<=4.6&&p.y===64));
});

test('真实逆流规划与控制按流动格占比施力，快速角色跨过中点直接滑入静水',async t=>{
  for(const [speed,efficiency,deep,stop] of /** @type {const} */([
    [0.1,0,false,false],[0.2,1,false,false],[0.1,0,true,false],[0.2,1,true,false],[0.25,1,true,false],[0.1,0,true,true]
  ]))await runUpstream(t,{speed,efficiency,deep,stop});
});

for(const [cut,staggered] of /** @type {const} */([[45,false],[49,true],[57,false]]))
  test('真实逆流中第'+cut+'刻截断源头，'+(staggered?'逐级退水结束前保持对挡墙的控制':'贴近薄水跨过台沿并在挡墙前停稳'),
    t=>runUpstream(t,{cut,staggered}));
test('真实逆流中恢复水源时薄水尚未补齐，不能把三格等高残水当作连续供水',
  t=>runUpstream(t,{cut:49,staggered:true,restored:true}));

/** @param {import('node:test').TestContext} t
 * @param {{speed?:number,efficiency?:number,deep?:boolean,stop?:boolean,cut?:number,staggered?:boolean,restored?:boolean}} options */
async function runUpstream(t,{speed=0.1,efficiency=0,deep=true,stop=true,cut,staggered=false,restored=false}){
  /** @type {(tick:number)=>void} */let close=()=>assert.fail();
  let immersed=true;
  const gap=staggered?30:19;
  /** @type {()=>number} */let push=()=>0;
  const start=foot(4.3,8.5),goal={...foot(8.5,8.5),mode:/** @type {const} */('water_only')};
  const f=fixture(t,{start,speed,wet:()=>immersed,budget:20000,stream:()=>push(),
    ...(deep?{surface:64,shapes:[bottom(3,4,65,8),bottom(4,5,64,8),bottom(5,7,62,8),bottom(7,10,64,8),bottom(10,11,65,8)]}:{}),
    plannerFactory(player,context,session){
      const {clock}=context,binding={sessionRef:'walk',epoch:1,configurationEpoch:1,dimensionEpoch:1,worldRevision:1};
      const dimension={sessionEpoch:1,configurationEpoch:1,dimensionRef:'minecraft:overworld',dimensionTypeRef:'minecraft:overworld',
        dimensionTypeId:0,minY:48,worldHeight:32,logicalHeight:32};
      const options={binding,clock,isCurrent:()=>true,validateRead:/** @param {unknown} c */c=>c===context};
      const world=createChunkWorld({...options,dimension,biomeRefs:['minecraft:plains'],blockStateCount:rules.stateCount,blockRules:rules});
      const entities=createEntityClientStore({...options,types:minecraftEntityTypes,localEntityId:7,math,shulkerSupplier:minecraftShulkerSupplier});
      t.after(()=>{world.dispose();entities.dispose();});
      const client=entities.clientPort;assert.ok(client);
      const collisions=createEntityCollisionQuery({binding,world:world.readPort,entities:client,localEntityId:7,clock});
      const fluid=createFluidEnvironmentQuery({world:world.readPort,physics:motion,clock});
      const stone=rules.stateByName?.('stone'),water=rules.stateByName?.('water');
      assert.ok(stone&&water);
      const floor=new Uint32Array(4096),channel=new Uint32Array(4096);
      floor.fill(stone.stateId,(deep?13:15)*256);
      if(deep)for(const x of [5,6])for(const y of [14,15])floor[y*256+8*16+x]=water.stateId;
      for(let x=3;x<=10;x++){
        channel[7*16+x]=channel[9*16+x]=stone.stateId;
        channel[8*16+x]=x===3||x===10?stone.stateId:water.stateId+Math.max(0,7-x);
      }
      world.replaceColumn({x:0,z:0,sections:[floor,channel].map((blockStates,i)=>({blockStates,
        biomes:new Uint32Array(64),nonAirBlockCount:i?24:deep?768:256})),
        heightmaps:{type:'compound',value:{}},blockEntities:[],light:{sky:[],block:[]}},1);
      world.applyBorder({kind:'initialize',centerX:0,centerZ:0,fromDiameter:128,toDiameter:128,durationMs:0n,
        maxCoordinate:29999984,warningBlocks:3,warningTime:7},2);
      player.applyAttributes({sequence:8,properties:[{key:'generic.water_movement_efficiency',value:efficiency,modifiers:[]}]});
      let sequence=2;
      // 上游源头封闭后逐批更新表层，先露出紧邻浅台的深水源，最后浅台退水。
      const level=water.stateId,air=rules.stateByName?.('air');assert.ok(air);
      const changes=[
        [0,7,stone.stateId],[staggered?5:0,6,level+3],[staggered?10:1,5,level+4],
        [gap-15,4,level+5],[gap-15,6,level+5],[gap-10,6,level+7],[gap-10,5,level+6],
        [gap-5,4,level+7],[gap,5,air.stateId],[gap+5,4,air.stateId],[gap+5,6,restored?level+1:air.stateId]
      ];
      if(restored)changes.push([gap-5,5,level+7],[gap-5,7,level],[gap+10,5,level+2],[gap+15,4,level+3]);
      close=tick=>{
        if(cut===undefined){
          world.changeBlocks([{position:{x:7,y:65,z:8},stateId:stone.stateId}],++sequence);
          return;
        }
        const batch=changes.filter(([at])=>at===tick);
        if(batch.length)world.changeBlocks(batch.map(([,x,stateId])=>({position:{x,y:64,z:8},stateId})),++sequence);
      };
      const domain={playerPort:player,worldPort:{...world.readPort,receiveSequence:()=>sequence,readFluid:fluid.query},
        entityPort:{readCollisions:collisions.query,readClientSnapshot:client.readSnapshot}};
      const planner=createWalkingPreview({rules,motion,clock,getDomain:()=>domain,getSession:()=>session});
      const ids=[water.stateId,water.stateId+1].map(id=>motion.stateById(id).fluid?.typeId??assert.fail());
      const plan=planner.plan(goal,context);assert.ok(plan.route&&plan.upstream,JSON.stringify(plan));
      assert.equal(plan.upstream.edge,8);assert.equal(plan.upstream.surface,deep?64:undefined);
      assert.equal(plan.route.length,5);
      // 初始静止采样对应贴住挡块的脚位，随后每个输入帧沿用实际流体接触查询。
      push=()=>{
        if(!clock.nowMonoMs())return 0;
        const p=player.snapshot(),bounds=p.body.boundingBox;assert.ok(bounds);
        const read=fluid.queryContact({bounds,velocity:/** @type {Point} */(p.position.velocity),fluidTypeIds:ids,
          pushAllowed:true,flowFactor:0.014,player:true},context);
        assert.ok(read.isCurrent()&&read.push&&read.touching!==null);
        immersed=read.touching;
        return read.push.x;
      };
      return planner;
  }});
  const work=f.reach(goal);
  let blocked=false,elapsed=0;
  for(;elapsed<320&&f.active();elapsed++){
    await f.tick();
    if(stop&&cut===undefined&&!blocked&&(f.visited.at(-1)?.x??0)>6.15){close(0);blocked=true;}
    if(cut!==undefined){
      if(!immersed){
        const input=f.frames.at(-1);
        assert.ok(!input?.keys.jump&&!input?.keys.forward);
      }
      const tick=elapsed+1-cut;
      if(tick>=0){
        close(tick);blocked=true;
        if(tick===gap&&!staggered){
          const edge=f.visited.at(-1);assert.ok(edge);
          assert.ok(edge.y>=64&&edge.y+0.001<Math.fround(64+1/9),JSON.stringify(edge));
          if(cut===57)assert.ok(edge.x>4.7&&edge.x<5.299,JSON.stringify(edge));
        }
      }
    }
  }
  assert.equal(f.active(),false);
  const result=await work;
  if(stop){
    assert.ok(blocked);assert.equal(result.outcome,'partial');
    const data=/** @type {any} */(result.data);
    assert.equal(data.arrived,false);assert.equal(data.sentToServer,true);
    assert.match(data.message,/退回下游/,JSON.stringify({data,tail:f.visited.slice(-5),frame:f.frames.at(-1)?.keys}));
    assert.ok(Math.abs(data.position.x-4.3)<0.001&&data.position.y===64,JSON.stringify(data));
    assert.ok(f.visited.every(p=>p.x<6.7&&p.y>=64&&p.y<64+5/9));
    assert.ok(f.frames.some(frame=>frame.keys.forward&&frame.view?.yaw===90));
    if(cut!==undefined){
      // 让没有控制输入的物理继续到末次退水之后。停稳的角色不应被之后的反向水流推离挡墙。
      while(elapsed<cut+gap+(restored?23:13)){
        await f.tick();close(++elapsed-cut);
        assert.deepEqual(f.visited.at(-1),data.position);
      }
    }
    return;
  }
  assert.equal(result.outcome,'achieved',JSON.stringify({speed,result,last:f.visited.slice(-5)}));
  const last=f.samples.inspect().lastSent;assert.ok(last&&atWalkingGoal(last,goal));
  assert.ok(f.visited.every(p=>p.x>=4.2999&&p.x<=8.7001&&Math.abs(p.z-8.5)<0.0001));
  if(deep){
    assert.ok(f.visited.some(p=>p.x>=5&&p.x<7&&p.y>64.03));
    assert.ok(f.visited.every(p=>p.y>=64&&p.y<64+Math.fround(5/9)));
    assert.ok(f.frames.some(frame=>frame.keys.jump&&frame.keys.forward));
  }
  if(efficiency){
    const peak=Math.max(...f.visited.slice(1).map((p,i)=>p.x-f.visited[i].x));
    // 离底时水中效率减半。基础移速 0.2 在浅台能跨路点，游泳时达不到同一速度。
    if(deep&&speed===0.2)assert.ok(peak>0.25&&peak<0.32,String(peak));
    else assert.ok(peak>0.32,String(peak));
    assert.ok(f.frames.some((frame,i)=>!frame.keys.forward&&f.visited[i].x<8.299));
  }
}

test('入水和游泳沿用同一操作，在浅台停稳后交接，后半段拒绝或中断均保留岸上已发位移',async t=>{
  for(const stop of ['none','handoff','cancel','correction']){
    const target={...foot(6.5),mode:/** @type {const} */('water')},entry=foot(2.5);
    const first={target:{...entry,mode:/** @type {const} */('water'),distance:0.1},route:[foot(1.5),entry]};
    const second={target:{...target,mode:/** @type {const} */('water_only')},
      route:[foot(3.5),foot(4.5),foot(5.5),foot(6.5)],surface:64};
    let changes=0;
    const f=fixture(t,{budget:15000,surface:64,wet:p=>p.x>1.701,
      shapes:[bottom(0,3,64),bottom(3,6,62),bottom(6,8,64)],
      plannerFactory(player,context){
        return {
          plan(request,ctx){
            assert.equal(ctx,context);assert.equal(request,target);
            return {route:[...first.route,...second.route],reason:null,stages:[first,second]};
          },
          advanceWaterStage(ctx,previous,next,p){
            assert.equal(ctx,context);assert.equal(previous,first);assert.equal(next,second);
            assert.ok(atWalkingGoal(p,first.target));changes++;
            return stop!=='handoff';
          },
          check:()=>assert.fail(),
          wadingStep(_next,ctx,mode){
            assert.equal(changes,0);assert.equal(ctx,context);assert.equal(mode,'water');
            return {reason:null,contact:(player.snapshot().position.position.x??0)>1.701};
          },
          swimStep(point,ctx,mode,level,terminal){
            assert.equal(changes,1);assert.equal(ctx,context);assert.equal(mode,'water_only');assert.equal(level,64);
            return terminal&&point.x<6.3?'unsafe_ground':null;
          },
          arrived(request,ctx,sent,level){
            assert.equal(ctx,context);
            return !!sent&&atWalkingGoal(sent,request)&&level===(changes?64:undefined);
          }
        };
      }});
    const work=f.reach(target);
    for(let i=0;i<260&&f.active();i++){
      await f.tick();
      if(changes&&f.active()&&(f.visited.at(-1)?.x??0)>3.4){
        if(stop==='cancel')f.cancel();
        if(stop==='correction')f.correct(120,foot(1.5));
      }
    }
    assert.equal(f.active(),false);assert.equal(changes,1);
    const result=await work;
    const data=/** @type {any} */(result.data);
    assert.equal(result.outcome,stop==='none'?'achieved':'partial',JSON.stringify({stop,data}));
    assert.equal(data.arrived,stop==='none');assert.equal(data.sentToServer,true);
    if(stop==='none')assert.ok(atWalkingGoal(data.position,target));
    if(stop==='handoff')assert.ok(atWalkingGoal(data.position,first.target)&&f.frames.every(frame=>!frame.keys.jump));
    if(stop==='correction')assert.equal(data.position,null);
    const count=f.frames.length;f.beforeTick();assert.equal(f.frames.length,count);
  }
});

test('浅水与岸上交接按本帧介质计算滑行，入水和出水均以新写出位置停稳',async t=>{
  for(const mode of /** @type {const} */(['water','water_only','wade'])){
    const route=[foot(1.5),foot(2.5),foot(3.5)],goal={...foot(3.5),distance:0.1,mode};
    /** @param {Point} point */
    const wet=point=>mode==='water_only'||(mode==='water'?point.x>1.701:point.x<2.299);
    const f=fixture(t,{route,wet}),work=f.reach(goal);
    for(let i=0;i<120&&f.active();i++)await f.tick();
    assert.equal(f.active(),false);
    const result=await work;
    assert.equal(result.outcome,'achieved',JSON.stringify(result));
    const last=f.samples.inspect().lastSent;assert.ok(last&&atWalkingGoal(last,goal));
    assert.equal(wet(last),mode!=='wade');assert.ok(f.visited.every(p=>p.x<=3.6));
    assert.ok(f.frames.every(frame=>!frame.keys.sprint&&!frame.keys.jump));
    assert.equal(f.input.read(),null);
  }
});

test('离开水体、原路失效和服务器校正不能让全程水路完成，不能在下一帧改为陆行',async t=>{
  for(const phase of ['exit','blocked','correction','interrupt']){
    let inside=true;
    const f=fixture(t,{wet:()=>inside,route:[foot(1.5),foot(2.5)]});
    const work=f.reach({...foot(2.5),mode:'water_only'});
    for(let i=0;i<4;i++)await f.tick();
    assert.ok(f.visited.at(-1)?.x!==0.5);
    if(phase==='exit')inside=false;
    if(phase==='blocked')f.block('unsafe_ground');
    if(phase==='correction')f.correct(10,foot(2.5));
    if(phase==='interrupt')f.cancel();
    f.beforeTick();
    assert.equal(f.active(),false);
    const result=await work;
    assert.notEqual(result.outcome,'achieved');assert.equal(f.input.read(),null);
  }
});

test('浅水前进窗口从首个位置样本累计，介质变化不续期',async t=>{
  let wet=false;
  const f=fixture(t,{wet:()=>wet,route:[foot(1.5),foot(2.5)]});
  const work=f.reach({...foot(2.5),mode:'water'});
  for(let i=0;i<walkingPolicy.wading.windowMs/50-1;i++){wet=!wet;await f.tick(true);}
  assert.equal(f.active(),true);
  f.clock.advanceTo(walkingPolicy.wading.windowMs);
  assert.equal(f.active(),false);assert.equal((await work).outcome,'unmet');
});

test('真实控制帧按当前速度转弯、减速，写出位置与停稳脚位均在 0.1 格以内',async t=>{
  const target={...foot(2.4,2.2),distance:0.1};
  const f=fixture(t,{route:[foot(0.5,1.5),foot(0.5,2.5),foot(1.5,2.5),target],inputMs:32});
  const work=f.reach(target);
  for(let i=0;i<80&&f.active();i++)await f.tick();
  assert.equal(f.active(),false);
  const result=await work,last=f.samples.inspect().lastSent;
  assert.equal(result.outcome,'achieved',JSON.stringify(result.data));
  assert.ok(last&&atWalkingGoal(last,target));
  assert.ok(f.visited.slice(-2).every(p=>atWalkingGoal(p,target)));
  assert.ok(f.visited.some(p=>p.z>2.2&&p.x<0.7));
  assert.ok(f.frames.some(frame=>frame.keys.sneak));
  assert.ok(f.frames.slice(-2).every(frame=>!frame.keys.forward&&!frame.keys.sneak));
  assert.ok(f.frames.every((frame,i)=>frame.validUntilMonoMs===(i+1)*50+32));
  assert.ok(f.packets.some(name=>name==='position'||name==='position_look'));
  assert.equal(f.input.read(),null);
});

test('起点已达标也要稳定两帧，不把空闲步进记作动作发送',async t=>{
  const f=fixture(t,{route:[]}),work=f.reach(foot(0.5));
  await f.tick();assert.equal(f.active(),true);
  await f.tick();assert.equal(f.active(),false);
  const result=await work;
  assert.equal(result.outcome,'achieved');
  const facts=/** @type {{arrived:boolean,position:Point,sentToServer:boolean,message:string|null}} */(result.data);
  assert.equal(facts.arrived,true);assert.equal(facts.sentToServer,false);
  assert.equal(facts.message,null);assert.deepEqual({...facts.position},foot(0.5));
  assert.equal(f.frames.length,0);
});

test('原地到达由两个新着地帧确认，接纳前的旧样本不能抢占或替代首帧',async t=>{
  const f=fixture(t,{route:[]});
  f.clock.advanceTo(walkingPolicy.sampleLifetimeMs-1);
  const work=f.reach(foot(0.5));
  f.skip('notDue');
  await f.tick();
  assert.equal(f.active(),true);assert.equal(f.frames.length,0);
  await f.tick();
  assert.equal(f.active(),false);assert.equal(f.packets.length,0);
  assert.equal((await work).outcome,'achieved');
});

test('原地确认首帧后同样严格执行 150ms 位置时效',async t=>{
  const f=fixture(t,{route:[]}),work=f.reach(foot(0.5));
  await f.tick();
  f.clock.advanceTo(f.clock.nowMonoMs()+walkingPolicy.sampleLifetimeMs,{deferCallbacks:true});
  f.beforeTick();
  assert.equal(f.active(),false);
  const result=await work;
  assert.equal(result.outcome,'unmet');assert.match(/** @type {any} */(result.data).message,/采样中断/);
  assert.equal(f.packets.length,0);assert.equal(f.frames.length,0);
});

test('原地等待首帧时校正、取消或父期限结束均不接受原目标',async t=>{
  for(const reason of ['deadline','correction','cancel']){
    const f=fixture(t,{route:[],budget:120}),work=f.reach(foot(0.5));
    if(reason==='correction'){f.correct(8,foot(0.5));f.beforeTick();}
    else if(reason==='deadline')f.clock.advanceTo(120);
    else f.cancel();
    assert.equal(f.active(),false);assert.equal((await work).outcome,'unmet');
    assert.equal(f.frames.length,0);
  }
});

for(const [speed,lava,allowed] of /** @type {const} */([[1,true,false],[0.25,true,false],[0.25,false,true],[0.1,true,true]])){
  test('下半阶首帧和松键惯性按移动属性复核地面 '+speed+(lava?' 邻接熔岩':' 空地'),async t=>{
    const start={x:8.25,y:1.5,z:8.5},target={x:8.5,y:1,z:8.5};
    const f=fixture(t,{start,speed,route:[target]});
    const surface=checkSurface(f,speed,({x,y,z})=>y===1&&z===8&&x===7?'oak_slab':lava&&y===1&&z===8&&x===9?'lava':'air');
    const edge=surface.step(start,target.x,target.z);
    assert.ok(typeof edge!=='string');assert.deepEqual(edge.point,target);
    const work=f.reach(target);
    await f.tick();
    if(allowed){
      assert.equal(f.frames[0]?.keys.forward,true);
      assert.ok(Math.abs(f.visited[1].x-start.x-speed*0.98)<1e-6);
      f.cancel();assert.equal((await work).outcome,'partial');
    }else{
      assert.deepEqual(f.visited[1],start);
      assert.equal(f.frames.length,0);assert.equal(f.packets.length,0);
      assert.equal((await work).outcome,'unmet');assert.equal(f.input.read(),null);
    }
  });
}

/** @param {import('node:test').TestContext} t @param {number} x @param {number} gravity */
function descendingSlab(t,x,gravity){
  const start={x:8.25,y:1.5,z:8.5},target={x,y:1,z:8.5,distance:0.1},speed=Math.fround(0.1);
  /** @param {number} maxX @param {number} minY @param {number} maxY */
  const shape=(maxX,minY,maxY)=>({coordinates:{x:[7,maxX],y:[minY,maxY],z:[8,9]},
    boxes:[{minX:7,maxX,minY,maxY,minZ:8,maxZ:9}]});
  /** @type {Point[]} */const route=[];
  const f=fixture(t,{start,speed,gravity,route,shapes:[shape(8,1,1.5),shape(12,0,1)]});
  const surface=checkSurface(f,speed,({x,y,z})=>y===1&&z===8&&x===7?'oak_slab':y===1&&z===8&&x===9?'lava':'air');
  const plan=findWalkingPath({...surface,start,costPerBlock:1/speed,check:()=>{}},target);
  assert.ok(plan.route);assert.deepEqual(plan.route,[{x,y:1,z:8.5}]);
  route.push(...plan.route);
  return {f,target,work:f.reach(target)};
}

for(const [x,gravity] of [[8.5,0.08],[8.65,0.08],[8.699,0.018]]){
  test('下半阶从离开支撑到落地停稳均不碰到相邻熔岩 x='+x,async t=>{
    const {f,target,work}=descendingSlab(t,x,gravity);
    for(let i=0;i<40&&f.active();i++)await f.tick();
    assert.equal(f.active(),false);
    assert.ok(f.visited.some(p=>p.y<1.5&&p.y>1));
    for(const p of f.visited)assert.ok(p.x+Math.fround(0.6)/2<=9,JSON.stringify(p));
    assert.equal((await work).outcome,'achieved');
    assert.ok(f.visited.slice(-2).every(p=>atWalkingGoal(p,target)));
    assert.equal(f.input.read(),null);
  });
}

for(const [frames,x,gravity] of [[2,8.65,0.08],[3,8.65,0.08],[4,8.65,0.08],[3,8.699,0.018]]){
  test('下半阶第 '+frames+' 帧时取消，松键惯性也不能带入熔岩 x='+x,async t=>{
    const {f,work}=descendingSlab(t,x,gravity);
    for(let i=0;i<frames;i++)await f.tick();
    assert.equal(f.samples.inspect().prediction?.onGround,false);
    f.cancel();assert.equal((await work).outcome,'partial');
    assert.equal(f.input.read(),null);
    for(let i=0;i<16;i++)await f.tick();
    assert.equal(f.visited.at(-1)?.y,1);
    assert.deepEqual(f.visited.at(-1),f.visited.at(-2));
    for(const p of f.visited)assert.ok(p.x+Math.fround(0.6)/2<=9,JSON.stringify(p));
  });
}

test('转弯上半阶时横向惯性可先经过安全的低层支撑',async t=>{
  const start={x:8.4,y:1,z:8.68},corner={...start,z:9.5},target={x:9.5,y:1.5,z:9.5};
  const f=fixture(t,{start,route:[corner,target],riseAt:8.7});
  checkSurface(f,0.1,({x,y,z})=>y===1&&x===9&&z===9?'oak_slab':'air');
  const work=f.reach(target);
  for(let i=0;i<40&&f.active();i++)await f.tick();
  assert.equal(f.active(),false);
  const result=await work;
  assert.equal(result.outcome,'achieved',JSON.stringify(result.data));
});

test('转弯上半阶时横向惯性会触碰熔岩，按当前高度复核也不能放行',async t=>{
  const start={x:8.6,y:1,z:8.86},corner={...start,z:9.68},target={x:9.5,y:1.5,z:9.68};
  const f=fixture(t,{start,route:[corner,target],riseAt:8.7});
  const surface=checkSurface(f,0.1,({x,y,z})=>y===1&&x===9&&z===9?'oak_slab':y===1&&x===9&&z===10?'lava':'air');
  assert.notEqual(typeof surface.step(corner,target.x,target.z),'string');
  const work=f.reach(target);
  for(let i=0;i<40&&f.active();i++)await f.tick();
  assert.equal(f.active(),false);assert.equal((await work).outcome,'partial');
  assert.ok(f.visited.every(p=>p.x===start.x));
  assert.ok(f.visited.some(p=>p.z>9.5));
  assert.equal(f.input.read(),null);
});

test('未到下一物理步的回调不作为第二个稳定样本，收尾隔离保留真实写出',async t=>{
  const f=fixture(t),work=f.reach(foot(1.5));
  for(let i=0;i<30&&f.active();i++){
    await f.tick();
    if(f.active())f.skip();
  }
  assert.equal(f.active(),false);
  const first=await work;
  assert.equal(first.outcome,'achieved');
  const last=f.visited.at(-1),previous=f.visited.at(-2);
  assert.deepEqual(last,previous);
  const final=settleActionResult(first,{status:'isolated',releasedResources:[],confirmedChanges:null,unknownEffects:null,issues:[]});
  assert.equal(final.outcome,'unknown');
  const facts=/** @type {{arrived:boolean,sentToServer:boolean}} */(final.data);
  assert.equal(facts.sentToServer,true);assert.equal(facts.arrived,false);
});

test('斜向绕行中单帧在物理步进前过期，原样本仍有效时从下一次实时脚位复核继续',async t=>{
  const target=foot(1.5,1.5),f=fixture(t,{route:[target]}),work=f.reach(target);
  await f.tick();
  const {x,z}=f.visited[1];
  assert.ok(Math.abs(x-0.56929646575162)<1e-6&&Math.abs(z-x)<1e-6);
  const count=f.packets.length;
  f.clock.advanceTo(100);
  f.skip('stale');
  assert.equal(f.active(),true);
  assert.equal(f.packets.length,count);
  for(let i=0;i<30&&f.active();i++)await f.tick();
  assert.equal(f.active(),false);
  assert.equal((await work).outcome,'achieved');
});

test('物理帧过期期间恰好跨过 150ms 上限，不能等待下一步或续签旧样本',async t=>{
  const f=fixture(t),work=f.reach(foot(1.5));
  await f.tick();f.clock.advanceTo(100);
  f.skip('stale',()=>f.clock.advanceTo(200,{deferCallbacks:true}));
  assert.equal(f.active(),false);
  const result=await work;
  assert.equal(result.outcome,'partial');
  assert.match(/** @type {{message:string}} */(result.data).message,/采样中断/);
  assert.equal(f.input.read(),null);
});

test('被跳过的物理帧若遇服务器校正，不可恢复原行走',async t=>{
  const f=fixture(t),work=f.reach(foot(1.5));
  await f.tick();f.clock.advanceTo(100);
  f.skip('stale',()=>f.correct(5,foot(1.5)));
  assert.equal(f.active(),false);
  const result=await work;
  assert.equal(result.outcome,'partial');
  assert.match(/** @type {{message:string}} */(result.data).message,/校正/);
});

test('物理帧已提交后才失效，即使新旧坐标相同也不能把它当空帧',async t=>{
  const f=fixture(t),work=f.reach(foot(1.5));
  await f.tick();f.clock.advanceTo(100);
  f.skip('stale',f.resample);
  assert.equal(f.active(),false);
  const result=await work;
  assert.equal(result.outcome,'partial');
  assert.match(/** @type {{message:string}} */(result.data).message,/移动采样/);
});

for(const expired of [false,true]){
  test('迈上半格后转入微调，'+(expired?'明确写出过期不重发':'正常写出继续站稳'),async t=>{
    const target={...foot(1.5),y:64.5};
    const f=fixture(t,{route:[target],riseAt:0.7}),work=f.reach(target);
    for(let i=0;i<4;i++)await f.tick();
    const last=f.samples.inspect().lastSent;
    assert.ok(last&&f.frames.at(-1)?.keys.sneak);
    assert.equal(last.y,64.5);
    assert.ok(Math.abs(last.x-1.058306386275286)<1e-6);
    if(expired)await f.tick(false,'expired');
    else for(let i=0;i<30&&f.active();i++)await f.tick();
    assert.equal(f.active(),false);
    const result=await work;
    assert.equal(result.outcome,expired?'partial':'achieved');
    const facts=/** @type {{position:Point,sentToServer:boolean,message:string}} */(result.data);
    assert.equal(facts.sentToServer,true);
    if(expired){
      assert.equal(facts.position.x,last.x);
      assert.match(facts.message,/完整发往服务器/);
    }else assert.ok(atWalkingGoal(facts.position,target));
    const count=f.packets.length;
    f.beforeTick();
    assert.equal(f.packets.length,count);
    assert.equal(f.input.read(),null);
  });
}

for(const reason of /** @type {const} */(['not_loaded','obstructed','unsafe_ground'])){
  test('每帧重查脚位并在输入前停止：'+reason,async t=>{
    const f=fixture(t),work=f.reach(foot(1.5));
    await f.tick();
    f.block(reason);f.beforeTick();
    assert.equal((await work).outcome,'partial');
    assert.equal(f.input.read(),null);
    assert.equal(f.frames.length,1);
  });
}

test('短控制帧反复续期不会重置普通前进的净位移窗口',async t=>{
  const f=fixture(t),work=f.reach(foot(1.5));
  for(let i=0;i<walkingPolicy.travel.windowMs/50-1;i++)await f.tick(true);
  assert.equal(f.active(),true);
  f.clock.advanceTo(walkingPolicy.travel.windowMs);
  assert.equal(f.active(),false);
  assert.equal((await work).outcome,'unmet');
});

test('微调使用独立位移窗口且不因每次潜行按键而续期',async t=>{
  const target=foot(1.1),f=fixture(t,{route:[target]}),work=f.reach(target);
  for(let i=0;i<walkingPolicy.approach.windowMs/50;i++)await f.tick(true);
  assert.ok(f.frames.length>0&&f.frames.every(frame=>frame.keys.sneak));
  assert.equal(f.active(),true);
  f.clock.advanceTo(50+walkingPolicy.approach.windowMs);
  assert.equal(f.active(),false);
  assert.equal((await work).outcome,'unmet');
});

test('检查下一步时跨过采样期限，不能切换微调窗口并续发输入',async t=>{
  const target=foot(1.1),f=fixture(t,{route:[target]}),work=f.reach(target);
  f.clock.advanceTo(50);
  f.onCheck(()=>f.clock.advanceTo(walkingPolicy.sampleLifetimeMs,{deferCallbacks:true}));
  f.beforeTick();
  assert.equal(f.active(),false);
  assert.equal((await work).outcome,'unmet');
  assert.equal(f.input.read(),null);
});

for(const limit of [1.7,1.8]){
  test('同一路线终点松键后复核地面边界 x='+limit,async t=>{
    const f=fixture(t,{route:[foot(1.7)]}),work=f.reach(foot(1.899));
    f.onCheck(next=>{if(next.x>limit)f.block('unsafe_ground');});
    for(let i=0;i<40&&f.active();i++)await f.tick();
    assert.equal(f.active(),false);
    assert.equal((await work).outcome,limit===1.7?'partial':'achieved');
    for(let i=0;i<10;i++)await f.tick();
    assert.ok(f.visited.every(p=>p.x<=limit));
  });
}

test('动力学已推进但采样时输入资格失效，旧样本不能代替新写出',async t=>{
  const f=fixture(t),work=f.reach(foot(1.5));
  await f.tick(false,'stale');
  assert.ok(f.visited.at(-1)?.x!==0.5);
  assert.equal(f.active(),false);
  const result=await work;
  assert.equal(result.outcome,'unmet');
  assert.equal(/** @type {{sentToServer:boolean}} */(result.data).sentToServer,false);
  assert.equal(f.packets.length,0);
});

test('取消已行走的操作时立即释放控制，后续帧不再属于原动作',async t=>{
  const f=fixture(t),work=f.reach(foot(1.5));
  await f.tick();f.cancel();
  assert.equal(f.active(),false);
  const result=await work;
  assert.equal(result.outcome,'partial');
  assert.equal(/** @type {{sentToServer:boolean}} */(result.data).sentToServer,true);
  assert.equal(f.input.read(),null);
  await f.tick();
  assert.equal(f.frames.length,1);
});

/** @param {import('node:test').TestContext} t @param {number} [budget] */
async function waitingReminder(t,budget=10000){
  const f=fixture(t,{budget});
  for(let i=1;i<19;i++)await f.tick();
  await f.tick(false,'pending');
  assert.equal(f.samples.inspect().positionReminder,20);
  assert.equal(f.samples.inspect().pending,true);
  assert.equal(f.samples.inspect().stationaryReminder,true);
  return f;
}

test('接纳前静止位置的周期重报在途，等新着地帧再起步，不把重报计作动作写出',async t=>{
  const f=await waitingReminder(t);
  const work=f.reach(foot(1.5));
  assert.equal(f.active(),true);
  await f.tick();
  assert.equal(f.frames.length,0);assert.equal(f.samples.inspect().pending,false);
  f.cancel();
  const result=await work;
  assert.equal(result.outcome,'unmet');
  assert.equal(/** @type {any} */(result.data).sentToServer,false);
});

for(const reason of /** @type {const} */(['notDue','stale'])){
  test('首帧跳过不接管上一个静止位置重报，仍须取得新着地帧 '+reason,async t=>{
    for(const phase of ['pending','before','during']){
      const f=await waitingReminder(t);
      const work=f.reach(foot(1.5));
      if(phase==='before')f.settleReminder();
      f.skip(reason,()=>{if(phase==='during')f.settleReminder();});
      assert.equal(f.active(),true,phase);
      f.skip(reason);
      assert.equal(f.active(),true,phase);
      assert.equal(f.frames.length,0);
      assert.equal(f.input.read(),null);
      await f.tick();
      assert.equal(f.frames.length,0);
      assert.deepEqual(f.packets,['position']);
      assert.equal(f.active(),true);
      if(phase==='pending'){
        for(let i=0;i<30&&f.active();i++)await f.tick();
        assert.equal(f.active(),false);
      }else f.cancel();
      const result=await work;
      assert.equal(result.outcome,phase==='pending'?'achieved':'unmet');
      assert.equal(/** @type {any} */(result.data).sentToServer,phase==='pending');
    }
  });
}

test('首帧跳过时重报不延长父期限，也不能掩盖校正、重采样或写出不确定',async t=>{
  for(const change of ['deadline','correction','revision','uncertain']){
    const f=await waitingReminder(t,1000);
    const work=f.reach(foot(1.5));
    f.skip('stale',()=>{
      if(change==='deadline')f.clock.advanceTo(1000,{deferCallbacks:true});
      if(change==='correction')f.correct(5,foot(1.5));
      if(change==='revision')f.resample();
      if(change==='uncertain')assert.throws(()=>f.settleReminder(true),/无法确认重报写出/);
    });
    assert.equal(f.active(),false,change);
    const result=await work;
    assert.equal(result.outcome,change==='uncertain'?'unknown':'unmet',change);
    assert.equal(/** @type {any} */(result.data).sentToServer,false);
    assert.equal(f.frames.length,0);
    assert.deepEqual(f.packets,[]);
  }
});

test('新步行不覆盖带位移的在途样本，即使只是很小的水平惯性',async t=>{
  const f=fixture(t);
  f.drift();await f.tick(false,'pending');
  assert.equal(f.samples.inspect().pending,true);
  const work=f.reach(foot(1.5));
  assert.equal(f.active(),false);
  assert.equal((await work).outcome,'unmet');
  assert.equal(f.frames.length,0);
});

for(const age of [49,50,149,150]){
  test('普通路线带有水平惯性，起步按原样本实际年龄复核 '+age+'ms',async t=>{
    const f=fixture(t);
    f.drift();f.clock.advanceTo(age);
    const work=f.reach(foot(1.5));
    f.beforeTick();
    assert.equal(!!f.input.read(),age<walkingPolicy.sampleLifetimeMs);
    f.cancel();
    const result=await work;
    if(age===150)assert.match(/** @type {any} */(result.data).message,/采样中断/);
  });
}

test('选好交互站位后从原脚位的新着地帧开始移动，首帧前不签发输入',async t=>{
  const f=fixture(t);
  f.clock.advanceTo(180);
  const work=f.approach(()=>true);
  f.skip('stale');
  assert.equal(f.input.read(),null);
  await f.tick();
  assert.equal(f.frames.length,0);
  assert.equal(f.active(),true);
  for(let i=0;i<30&&f.active();i++)await f.tick();
  const result=await work;
  assert.equal(result.outcome,'achieved');
  assert.equal(/** @type {any} */(result.data).sentToServer,true);
});

test('目标在写出帧结算前失效时保留已确认的位移，校正后不再沿用',async t=>{
  for(const corrected of [false,true]){
    const f=fixture(t,{route:[foot(1.5),foot(2.5),foot(3.5)]});
    let current=true;
    const work=f.approach(()=>current);
    await f.tick();
    const writing=f.tick();
    const sent=f.samples.inspect().lastSent;
    assert.ok(sent&&sent.x>0.5);
    current=false;
    if(corrected)f.correct(6,foot(5.5));
    await writing;
    const result=await work,data=/** @type {any} */(result.data);
    assert.equal(data.sentToServer,true);
    assert.equal(result.outcome,corrected?'unmet':'partial');
    assert.deepEqual(data.position,corrected?null:{x:sent.x,y:sent.y,z:sent.z});
    assert.equal(f.input.read(),null);
  }
});

test('巡逻下一格在界内时仍检查松键惯性，界外路线也不得签发',async t=>{
  for(const [speed,limit,allowed] of /** @type {const} */([[0.5,1.5,false],[0.1,1.4,false],[0.1,1.5,true]])){
    const f=fixture(t,{speed});
    const work=f.approach(()=>true,p=>p.x<=limit);
    for(let i=0;i<35&&f.active();i++)await f.tick();
    assert.equal(f.active(),false);
    const result=await work;
    assert.equal(result.outcome,allowed?'achieved':'unmet');
    assert.equal(f.frames.length>0,allowed);
    assert.equal(/** @type {any} */(result.data).sentToServer,allowed);
    assert.ok(f.visited.every(p=>p.x<=limit));
  }
});

test('交互站位首帧前目标、脚位和父期限仍约束移动',async t=>{
  for(const mode of ['target','teleport','cancel','deadline']){
    const f=fixture(t,{budget:100});
    let current=true;
    const work=f.approach(()=>current);
    if(mode==='target')current=false;
    if(mode==='teleport')f.correct(6,foot(0.5));
    if(mode==='cancel')f.cancel();
    if(mode==='deadline')f.clock.advanceTo(100);
    f.beforeTick();
    assert.equal((await work).outcome,'unmet');
    assert.equal(f.input.read(),null);
    assert.equal(f.frames.length,0);
  }
});

test('接近前取得新着地帧以后缺口达到 150ms，不能再次等待首帧或签发移动',async t=>{
  const f=fixture(t),work=f.approach(()=>true);
  await f.tick();
  f.clock.advanceTo(200,{deferCallbacks:true});f.beforeTick();
  const result=await work;
  assert.equal(result.outcome,'unmet');
  assert.match(/** @type {any} */(result.data).message,/采样中断/);
  assert.equal(f.input.read(),null);
});

test('主线程缺口达到三个物理周期后，即使定时回调未派发也不能补发输入',async t=>{
  const f=fixture(t),work=f.reach(foot(1.5));
  f.clock.advanceTo(walkingPolicy.sampleLifetimeMs,{deferCallbacks:true});f.beforeTick();
  assert.equal(f.active(),false);
  assert.equal((await work).outcome,'unmet');
  assert.equal(f.frames.length,0);
});

test('期限裁短最后一次输入，过期不再执行下一步',async t=>{
  const f=fixture(t,{budget:72}),work=f.reach(foot(1.5));
  await f.tick();assert.equal(f.frames[0]?.validUntilMonoMs,72);
  f.clock.advanceTo(72);f.beforeTick();
  assert.equal((await work).outcome,'partial');
  assert.equal(f.input.read(),null);
});

test('服务器校正到目标格不能替代原动作的连续到达证据',async t=>{
  const f=fixture(t),work=f.reach(foot(1.5));
  await f.tick();f.correct(5,foot(1.5));f.beforeTick();
  assert.equal((await work).outcome,'partial');
  assert.equal(f.input.read(),null);
});

for(const mode of /** @type {const} */(['reject','pending'])){
  test('写入未确认后不把角色预测算作已发送：'+mode,async t=>{
    const f=fixture(t),work=f.reach(foot(1.5));
    await f.tick(false,mode);
    f.cancel();
    const result=await work;
    assert.equal(result.outcome,'unknown');
    assert.equal(/** @type {{sentToServer:boolean}} */(result.data).sentToServer,false);
    assert.equal(f.packets.length,0);
    assert.equal(f.input.read(),null);
  });
}
