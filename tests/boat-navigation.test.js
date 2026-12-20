import test from 'node:test';
import assert from 'node:assert/strict';
import { createBoatNavigation } from '../src/bootstrap/boatControl.js';
import { settleActionResult } from '../src/contracts/action-result.js';
import { previewBoat, readBoat } from '../src/bootstrap/boatNavigation.js';
import { sweptAlong } from '../src/world/vehicleSweep.js';
import { boatPath, boatFootprintCurrent, boatLaneClear } from '../src/world/boatPath.js';
import { passengerSeat } from '../src/bootstrap/railNavigation.js';
import { createContextFactory } from '../src/application/actionContext.js';
import { createControlArbiter } from '../src/scheduler/controlArbiter.js';
import { createChunkWorld } from '../src/world/chunkWorld.js';
import { createPlayerEntity } from '../src/world/playerEntity.js';
import { createPhysicsContexts } from '../src/physics/physicsContext.js';
import { createPlayerControlInput } from '../src/physics/playerControlInput.js';
import { createPlayerMotionSamples } from '../src/physics/playerMotionSamples.js';
import { createPlayerPhysicsOwner } from '../src/physics/playerPhysicsOwner.js';
import { createEntityClientStore } from '../src/physics/entityClientStore.js';
import { createEntityCollisionQuery } from '../src/physics/entityCollisionQuery.js';
import { createFluidEnvironmentQuery } from '../src/physics/fluidEnvironmentQuery.js';
import { minecraftBlockMotion } from '../src/adapters/minecraft/blockMotionData.js';
import { minecraftBlockRules } from '../src/adapters/minecraft/blockRulesData.js';
import { minecraftEntityTypes } from '../src/adapters/minecraft/entityTypeData.js';
import { minecraftEntityMath as trig, minecraftShulkerSupplier } from '../src/adapters/minecraft/entityCollisionData.js';
import { entityNetworkPacketInput } from '../src/adapters/minecraft/entityNetworkPacketInput.js';
import { playerLogin } from './helpers/playerIdentity.js';
import { FakeClock } from './helpers/fakeClock.js';

/** @typedef {import('../src/contracts/walking.js').Point} Point */
/** @typedef {import('../src/contracts/walking.js').WalkingTarget} Target */
/** @typedef {import('../src/contracts/action-result.js').ActionResult} Result */
/** @typedef {import('../src/contracts/player-physics.js').PlayerPhysicsTickResult} Tick */
/** @typedef {import('../src/application/motionActions.js').MotionReceipt} Receipt */
/** @typedef {Parameters<typeof createBoatNavigation>[0]} Ports */
const start=Object.freeze({x:4.5,y:Math.fround(17+8/9)-0.5625*0.65,z:4.5});
const goal=Object.freeze({x:start.x,y:17,z:7.5,distance:0.1,mode:/** @type {const} */('boat')});
const packets=['steer_boat','look','steer_vehicle','vehicle_move'];

/** @param {import('node:test').TestContext} t @param {number} [timeout] @param {boolean} [storage] */
function fixture(t,timeout=6000,storage=false){
  const clock=new FakeClock(50);
  const binding={sessionRef:'sail',epoch:1,configurationEpoch:1,dimensionEpoch:1,worldRevision:1};
  const identity=playerLogin({scope:{sessionRef:'sail',epoch:1,configurationEpoch:1,dimensionEpoch:1,entityRevision:1}});
  /** @type {import('../src/contracts/kernel.js').SessionSnapshot} */
  const session={...binding,executionGeneration:1,state:'ready',gameVersion:'1.21.1',isolated:false,dimensionRef:'minecraft:overworld'};
  const authority={botRef:'crew',permissions:['observe','motion','view']};
  const contexts=createContextFactory({...authority,sessionRef:binding.sessionRef,clock,getSnapshot:()=>session,
    cleanupTimeoutMs:200,advanceExecution:()=>{},settleExecution:async()=>true,isolate:()=>assert.fail()});
  const context=contexts.beginOperation(authority,timeout);
  const player=createPlayerEntity({identityInput:identity,clock,isCurrent:()=>true,onPositionInvalidation:()=>true,onDeath:()=>true});
  const physics=createPhysicsContexts({clock,getSession:()=>session,getEntityScope:()=>player.binding});
  /** @param {import('../src/contracts/kernel.js').WorldReadContext} ctx */
  const valid=ctx=>physics.validate(ctx).valid||contexts.validate(ctx).valid;
  player.applyAbilities({sequence:2,flags:0,flyingSpeed:Math.fround(0.05),walkingSpeed:Math.fround(0.1)});
  player.applyHealth({sequence:3,health:20,food:20,saturation:5});
  let sequence=3,revision=0;
  function correctPlayer(){
    player.applyPosition({...start,y:start.y+(storage?-0.4125:0.2),z:start.z+(storage?Math.fround(0.15):0),
      yaw:0,pitch:0,flags:0,sequence:++sequence,teleportId:sequence}).complete();
  }
  correctPlayer();
  const world=createChunkWorld({binding,dimension:identity.resolvedDimension,clock,isCurrent:()=>true,validateRead:valid,
    biomeRefs:['minecraft:plains'],blockRules:minecraftBlockRules,blockStateCount:minecraftBlockRules.stateCount});
  const water=minecraftBlockRules.stateByName?.('water'),stone=minecraftBlockRules.stateByName?.('stone');
  assert.ok(water&&stone);
  const sections=Array.from({length:24},(_,i)=>{
    const blockStates=new Uint32Array(4096);
    if(i===5)blockStates.fill(water.stateId,256,512);
    return {blockStates,biomes:new Uint32Array(64),nonAirBlockCount:i===5?256:0};
  });
  world.replaceColumn({x:0,z:0,sections,heightmaps:{type:'compound',value:{}},blockEntities:[],light:{sky:[],block:[]}},++sequence);
  const openWest=()=>world.replaceColumn({x:-1,z:0,sections,heightmaps:{type:'compound',value:{}},blockEntities:[],light:{sky:[],block:[]}},++sequence);
  world.applyBorder({kind:'initialize',centerX:0,centerZ:0,fromDiameter:256,toDiameter:256,durationMs:0n,
    maxCoordinate:29999984,warningBlocks:5,warningTime:15},++sequence);
  /** @param {number} fromDiameter @param {number} toDiameter */
  const border=(fromDiameter,toDiameter)=>world.applyBorder({kind:'lerp',fromDiameter,toDiameter,durationMs:1000n},++sequence);
  /** @param {number} x @param {number} z */
  const ceiling=(x,z)=>world.changeBlocks([{position:{x,y:18,z},stateId:stone.stateId}],++sequence);
  const obstruct=(blocked=true)=>world.changeBlocks([{position:{x:4,y:17,z:6},stateId:blocked?stone.stateId:water.stateId}],++sequence);
  const fluid=createFluidEnvironmentQuery({world:world.readPort,physics:minecraftBlockMotion,clock});
  const entities=createEntityClientStore({binding,types:minecraftEntityTypes,clock,isCurrent:()=>true,validateRead:valid,
    localEntityId:7,math:trig,shulkerSupplier:minecraftShulkerSupplier});
  const client=entities.clientPort??assert.fail('缺少实体客户端');
  const collisions=createEntityCollisionQuery({binding,world:world.readPort,entities:client,localEntityId:7,clock});
  /** @param {string} name @param {Record<string,unknown>} params */
  const send=(name,params)=>entities.apply(entityNetworkPacketInput(name,params,++sequence));
  /** @param {number} id @param {Point} p */
  function spawn(id,p){
    send('spawn_entity',{entityId:id,objectUUID:id===30?'01234567-89ab-4cde-8123-456789abcdef':'98765432-89ab-4cde-8123-456789abcdef',
      type:id===30&&storage?17:10,...p,yaw:0,pitch:0,headPitch:0,objectData:0,velocity:{x:0,y:0,z:0}});
  }
  /** @param {number[]} passengers */
  const seats=passengers=>send('set_passengers',{entityId:30,passengers});
  /** @param {Point & {yaw?:number}} p */
  const move=({x,y,z,yaw=0})=>send('entity_teleport',{entityId:30,x,y,z,
    yaw:((Math.floor(yaw*256/360)+128)&255)-128,pitch:0,onGround:false});
  spawn(30,start);seats([7]);
  const pilot=client.boatControl();assert.ok(pilot);
  /** @type {import('../src/contracts/entity-client.js').VehicleCorrection|null} */let correction=null;
  /** @param {Point} [position] @param {number} [yaw] */
  const correctBoat=(position=start,yaw=0,pitch=0)=>{correction={ride:client.passenger().ride??assert.fail(),sequence:++sequence,...position,yaw,pitch};};
  function unassigned(){
    assert.equal(client.boatControl(),null);
    correction={ride:client.passenger().ride??assert.fail(),sequence:++sequence,unresolved:true};
  }
  /** @type {NonNullable<import('../src/bootstrap/walkingPreview.js').WalkingDomain['entityPort']['vehicleFrameCurrent']>} */
  const vehicleFrameCurrent=(ctx,control,expected,clientRevision,worldRevision,stateRevision)=>{
    if(client.boatControl()!==control||correction!==expected||!client.isRevisionCurrent(clientRevision)||
       binding.worldRevision!==worldRevision||world.readPort.readDimension(ctx).stateRevision!==stateRevision)return false;
    state.fast++;return true;
  };
  const domain={worldPort:{...world.readPort,receiveSequence:()=>sequence,readFluid:fluid.query},playerPort:player,
    entityPort:{vehicleFrameCurrent,passenger:client.passenger,boatControl:client.boatControl,vehicleCorrection:()=>correction,
      readSnapshot:entities.readSnapshot,readClientSnapshot:client.readSnapshot,readCollisions:collisions.query}};
  const input=createPlayerControlInput({clock,maxInputDurationMs:250,
    validateLease:(lease,ctx,resources)=>arbiter.controlPort.validateLease(lease,ctx,resources)});
  const arbiter=createControlArbiter({clock,getSnapshot:()=>session,validateContext:contexts.validate,writeFrame:input.write,
    settleOwner:async()=>({settled:true}),isolate:()=>assert.fail(),maxInputDurationMs:250,cleanupTimeoutMs:200});
  const samples=createPlayerMotionSamples({clock,getSession:()=>session,getPlayer:player.snapshot,getPassenger:client.passenger,validateRead:physics.validate});
  /** @type {Parameters<Ports['subscribe']>[0]|null} */let listener=null;
  const state={held:false,connected:true,done:/** @type {Result|null} */(null),writes:0,fast:0,applyDelay:0};
  const nav=createBoatNavigation({trig,getDomain:()=>state.connected?domain:null,getSession:()=>session,controls:arbiter.controlPort,
    validate:contexts.validate,contributed:input.contributed,motion:samples.inspect,maxInputDurationMs:250,
    revokeVehicle:samples.revokeVehicle,discardExpiredVehicle:samples.discardExpiredVehicle,
    nextRevision:()=>{if(state.applyDelay)clock.advanceTo(clock.nowMonoMs()+state.applyDelay);return ++revision;},
    own:()=>{state.held=true;},disown:()=>{state.held=false;},subscribe:fn=>{listener=fn;return ()=>{listener=null;};}});
  const unexpected=()=>assert.fail('乘船物理不能改走地面步进。');
  const owner=createPlayerPhysicsOwner({clock,player,world:{...world.readPort,readDimensionProperties:unexpected},
    blocks:/** @type {any} */({query:unexpected}),movement:/** @type {any} */({query:unexpected}),
    environment:/** @type {any} */({query:unexpected,queryLiquid:unexpected,querySupport:unexpected}),entityCollisions:collisions,
    rules:minecraftBlockRules,readEquipment:unexpected,controlInput:input,motionIssuer:samples.issuerPort,
    seat:passengerSeat(domain,trig),vehicleDrive:nav.read,validateControl:ctx=>physics.validate(ctx).valid});
  const initial=physics.beginFrame(50);
  try{assert.ok(samples.issuerPort.observe(initial));}finally{physics.finishFrame(initial);}
  const cancel=()=>contexts.cancel(context.operationRef,'stopped');
  t.after(()=>{
    cancel();owner.dispose();samples.dispose();arbiter.dispose();input.dispose();contexts.dispose();
    entities.dispose();world.dispose();player.dispose();
    assert.equal(state.held,false);assert.equal(listener,null);assert.equal(clock.pendingCount,0);
  });
  /** @param {Target} [target] */
  function startSail(target=goal){
    const pending=nav.prepare(target)(context);
    void pending.then(result=>{state.done=result;});
    return pending;
  }
  function capture(scheduled=clock.nowMonoMs(),elapsed=0){
    client.tick();
    const frame=physics.beginFrame(50);
    try{
      nav.beforeTick(scheduled);
      if(elapsed)clock.advanceTo(clock.nowMonoMs()+elapsed);
      return owner.tick(frame,scheduled);
    }finally{physics.finishFrame(frame);}
  }
  /** @param {Tick} tick @param {Promise<Receipt>|null} reply */
  function notify(tick,reply){listener?.({result:tick,sendPromise:reply});}
  /** @param {Tick} tick */
  function driving(tick){
    assert.equal(tick.status,'driving',tick.reason??'未取得驾驶帧');
    const token=tick.motionToken;assert.ok(token);
    const submission=samples.readPort.read(token);assert.ok(submission);
    assert.deepEqual(submission.packets.map(p=>p.name),packets);
    const packet=submission.packets[3];assert.equal(packet.name,'vehicle_move');
    return {token,point:/** @type {Point} */(packet.params),submission};
  }
  /** @param {object} token */
  function commit(token){
    samples.readPort.commit(token,()=>{state.writes++;return {status:'accepted',backpressured:false};});
  }
  const advance=()=>clock.advanceTo(clock.nowMonoMs()+50);
  async function cycle(echo=true){
    const tick=capture();
    if(tick.motionToken){
      const {token,point}=driving(tick);
      for(let i=0;i<4;i++)commit(token);
      assert.equal(samples.readPort.read(token),null);
      if(echo)move(point);
      notify(tick,Promise.resolve({status:'sent',packets:4,packetNames:packets}));
    }else notify(tick,null);
    await Promise.resolve();
    advance();
    await Promise.resolve();
    return tick;
  }
  return {clock,context,domain,nav,pilot,client,seats,send,spawn,move,obstruct,border,openWest,ceiling,player,startSail,capture,notify,driving,commit,
    state,cancel,advance,cycle,samples,correctPlayer,correctBoat,unassigned};
}

test('船位和船头按各自线序接纳校正，速度、转头或乘客回包不能恢复旧船位',t=>{
  const f=fixture(t);
  const at={...start,z:5.5};
  f.correctBoat(at);
  const read=()=>readBoat(f.domain,f.pilot,f.context);
  const original=read();assert.ok(original);assert.deepEqual(original.position,at);
  f.send('entity_velocity',{entityId:30,velocity:{x:0,y:0,z:0}});
  assert.deepEqual(read()?.position,at);
  f.seats([7]);assert.deepEqual(read()?.position,at);
  f.send('entity_look',{entityId:30,yaw:72,pitch:0,onGround:false});
  const turned=read();assert.ok(turned);
  assert.deepEqual(turned.position,at);
  assert.equal(turned.sequence,original.sequence);
  assert.equal(previewBoat(f.domain,goal,f.context,trig).route,null);
  f.send('entity_teleport',{entityId:30,...start,yaw:72,pitch:0,onGround:false});
  assert.deepEqual(read()?.position,start);
  const arc=previewBoat(f.domain,goal,f.context,trig).route;
  assert.ok(arc?.some(p=>p.x<start.x-0.2));
  f.send('entity_look',{entityId:30,yaw:0,pitch:0,onGround:false});
  const line=previewBoat(f.domain,goal,f.context,trig).route;
  assert.ok(line?.length&&line.every(p=>p.x===start.x));
});

test('暂失驾驶权时收到无编号校正，须取得新的船位与朝向或原船校正',async t=>{
  for(const next of ['look','position','known']){
    const f=fixture(t);
    await f.cycle();
    f.correctBoat({...start,z:6});
    f.seats([88,7]);f.unassigned();f.seats([7]);
    const control=f.client.boatControl();assert.ok(control);
    const read=()=>readBoat(f.domain,control,f.context);
    assert.equal(read(),null);
    const look=()=>f.send('entity_look',{entityId:30,yaw:0,pitch:0,onGround:false});
    const position=()=>f.send('rel_entity_move',{entityId:30,dX:0,dY:0,dZ:4096,onGround:false});
    if(next==='known')f.correctBoat({...start,z:start.z+1});
    else{
      if(next==='look')look();else position();
      assert.equal(read(),null);
      if(next==='look')position();else look();
    }
    const fresh=read();assert.ok(fresh);
    assert.ok(Math.abs(fresh.position.z-start.z-1)<0.0003);
    assert.ok(previewBoat(f.domain,goal,f.context,trig).route?.length);
  }
});

test('运输船整圈同向的朝向回包保留原座位净空，实际重叠仍拒绝',async t=>{
  for(const x of [5.57,5.45]){
    const f=fixture(t,10000,true),here={...goal,z:start.z};
    f.correctBoat(start,360);
    f.spawn(31,{x,y:18.3,z:start.z});
    assert.deepEqual(previewBoat(f.domain,here,f.context,trig).route,x===5.57?[]:null);
    const work=f.startSail(here);
    f.move(start);
    for(let n=0;n<20&&!f.state.done;n++)await f.cycle();
    assert.ok(f.state.done);
    assert.equal((await work).outcome,x===5.57?'achieved':'unmet');
    assert.equal(f.state.writes,0);
  }
});

test('运输船停泊和直航按实际船头偏移核对座位净空，侧方悬高的邻船只挡住相交的乘客',async t=>{
  for(const [yaw,x,blocked] of /** @type {const} */([[0,5.57,false],[0,5.45,true],[-90,5.57,true],[90,5.45,false]])){
    const f=fixture(t,10000,true),here={...goal,z:start.z};
    f.move({...start,yaw});
    f.spawn(31,{x,y:18.3,z:start.z});
    const plan=previewBoat(f.domain,here,f.context,trig);
    assert.deepEqual(plan.route,blocked?null:[],JSON.stringify({yaw,x,plan}));
    if(yaw===0){
      const work=f.startSail();
      for(let n=0;n<100&&!f.state.done;n++)await f.cycle();
      assert.ok(f.state.done);
      assert.equal((await work).outcome,blocked?'unmet':'achieved');
      assert.equal(f.state.writes===0,blocked);
    }
  }
});

test('运输船单人席位随船头转动，航行按原船底而非骑手位置停靠，无第二名乘客时才可驾驶',async t=>{
  for(const yaw of [0,90,-90,-180]){
    const f=fixture(t,10000,true),seat=passengerSeat(f.domain,trig);
    f.move({...start,yaw});
    const p=seat(f.context);assert.ok(p);
    const angle=yaw*Math.PI/180;
    assert.ok(Math.abs(p.x-start.x+0.15*Math.sin(angle))<0.00002);
    assert.ok(Math.abs(p.z-start.z-0.15*Math.cos(angle))<0.00002);
    assert.ok(Math.abs(p.y-start.y+0.4125)<0.0001);
    f.seats([7,65]);assert.equal(f.client.boatControl(),null);
    f.seats([7]);assert.ok(f.client.boatControl()&&f.client.boatControl()!==f.pilot);
    assert.equal(readBoat(f.domain,f.pilot,f.context),null);
  }
  const f=fixture(t,11000,true),target={...goal,x:6.5,distance:0.2};
  const preview=previewBoat(f.domain,target,f.context,trig);
  assert.ok(preview.route?.length);
  const work=f.startSail(target);
  for(let i=0;i<130&&!f.state.done;i++)await f.cycle();
  assert.ok(f.state.done);
  const result=await work;assert.equal(result.outcome,'achieved',JSON.stringify(result));
  const actual=readBoat(f.domain,f.pilot,f.context);assert.ok(actual);
  const p=passengerSeat(f.domain,trig)(f.context);assert.ok(p);
  assert.ok(Math.abs(Math.hypot(p.x-actual.position.x,p.z-actual.position.z)-0.15)<0.00001);
  assert.deepEqual(Reflect.get(/** @type {object} */(result.data),'position'),actual.position);
  assert.deepEqual(previewBoat(f.domain,target,f.context,trig).route,[]);
  assert.ok(f.state.writes>0&&f.state.writes%4===0);
});

test('普通木船独占驾驶席后按物理刻提交四包，原船实际到位且连续停稳才结束',async t=>{
  const f=fixture(t);
  const preview=previewBoat(f.domain,goal,f.context,trig);
  assert.equal(preview.reason,null);
  const expected=preview.route?.at(-1);
  assert.ok(expected&&expected.x===goal.x&&expected.y===goal.y&&Math.abs(expected.z-goal.z)<=goal.distance);
  const work=f.startSail();
  let quiet=0;
  for(let frame=0;frame<85&&!f.state.done;frame++){
    const tick=await f.cycle();
    if(!tick.motionToken)quiet++;
    if(quiet>0&&quiet<8)assert.equal(f.state.done,null);
  }
  assert.ok(f.state.done);assert.ok(quiet>=8);
  const result=await work;
  assert.equal(result.outcome,'achieved');
  assert.ok(f.state.writes>4&&f.state.writes%4===0);
  const final=readBoat(f.domain,f.pilot,f.context);
  assert.ok(final);assert.deepEqual(expected,{...final.position,y:goal.y});
  assert.equal(f.state.held,false);
});

test('航道按船体和乘客分别扫掠，头部障碍阻航，肩外实体和斜航远角放行',async t=>{
  for(const x of [4.5,5.6]){
    const f=fixture(t);
    f.spawn(31,{x,z:6.5,y:19});
    const preview=previewBoat(f.domain,goal,f.context,trig);
    if(x===4.5){
      assert.equal(preview.route,null);
      assert.equal((await f.startSail()).outcome,'unmet');
      assert.equal(f.state.writes,0);
    }else assert.ok(preview.route?.length);
  }
  const f=fixture(t),diagonal={...goal,x:7.5};
  f.send('entity_look',{entityId:30,yaw:-32,pitch:0,onGround:false});
  f.spawn(31,{...start,z:7.5});
  assert.ok(previewBoat(f.domain,diagonal,f.context,trig).route?.length);
  f.send('entity_teleport',{entityId:31,...start,x:6,z:6,yaw:0,pitch:0,onGround:false});
  assert.equal(previewBoat(f.domain,diagonal,f.context,trig).route,null);
});

test('木船用单桨转向，进入前进和反桨前后按原船的量化朝向与位置确认停稳',async t=>{
  for(const [dx,dz] of [[3,0],[2,3],[-2,3],[-3,0]]){
    const f=fixture(t);
    const target={...goal,x:start.x+dx,z:start.z+dz,distance:0.2};
    if(dx===-3){
      assert.equal(previewBoat(f.domain,target,f.context,trig).route,null);
      f.openWest();
    }
    const preview=previewBoat(f.domain,target,f.context,trig);
    assert.ok(preview.route?.length,JSON.stringify({target,preview}));
    const last=preview.route.at(-1);assert.ok(last);
    assert.ok(Math.hypot(last.x-target.x,last.z-target.z)<=target.distance);
    assert.ok(preview.route.every(p=>p.y===target.y));
    const work=f.startSail(target);
    let turns=0,forward=0,coast=0;
    for(let i=0;i<135&&!f.state.done;i++){
      const tick=await f.cycle();
      if(!tick.motionToken)continue;
      const keys=tick.inputFrame?.keys;assert.ok(keys);
      if(keys.left||keys.right){
        assert.equal(keys.left,dx>0);assert.equal(keys.right,dx<0);
        assert.equal(keys.forward||keys.back,false);
        turns++;
      }else if(keys.forward)forward++;
      else if(!keys.back)coast++;
    }
    assert.ok(f.state.done);
    const result=await work;
    assert.equal(result.outcome,'achieved',JSON.stringify(result));
    assert.ok(turns>0&&forward>0&&coast>0);
    const end=readBoat(f.domain,f.pilot,f.context);
    assert.ok(end?.heading?.yaw);
    assert.equal(Math.sign(end.heading.yaw),-Math.sign(dx));
    assert.ok(Math.hypot(end.position.x-target.x,end.position.z-target.z)<=target.distance);
    assert.equal(f.state.held,false);
  }
});

test('后方目标须沿真实弧线预留转向空间，直达线外的障碍同样会阻止发船',async t=>{
  for(const obstacle of [true,false]){
    const f=fixture(t),target={...goal,x:6,z:4,distance:0.2};
    f.ceiling(obstacle?6:7,5);
    const preview=previewBoat(f.domain,target,f.context,trig);
    assert.equal(!!preview.route?.length,!obstacle);
    const work=f.startSail(target);
    for(let i=0;i<120&&!f.state.done;i++)await f.cycle();
    assert.ok(f.state.done);
    assert.equal((await work).outcome,obstacle?'unmet':'achieved');
    assert.equal(f.state.writes>0,!obstacle);
  }
});

test('完整折返跨过半圈时接纳有符号量化回包，仍须原船到达目标并停稳',async t=>{
  const f=fixture(t),target={...goal,z:2.5,distance:0.2};
  const route=previewBoat(f.domain,target,f.context,trig).route;
  assert.ok(route?.length);
  const work=f.startSail(target);
  let wrapped=false;
  for(let i=0;i<120&&!f.state.done;i++){
    await f.cycle();
    const yaw=readBoat(f.domain,f.pilot,f.context)?.heading?.yaw;
    if(yaw!=null&&yaw>90)wrapped=true;
  }
  assert.ok(wrapped&&f.state.done);assert.equal((await work).outcome,'achieved');
  const last=readBoat(f.domain,f.pilot,f.context);
  assert.ok(last&&Math.hypot(last.position.x-target.x,last.position.z-target.z)<=target.distance);
});

test('等价整圈校正下正后方都优先左转，左侧无净空时逐段核验右转',async t=>{
  for(const yaw of [0,-360,360]){
    const f=fixture(t),at={...start,x:5.3},target={...goal,x:5.3,z:2.5,distance:0.2};
    await f.cycle();
    f.correctBoat(at,yaw);
    const peek=()=>previewBoat(f.domain,target,f.context,trig);
    assert.ok(peek().route?.some(p=>p.x>at.x+0.2));
    f.ceiling(6,4);
    const next=peek();
    assert.ok(next.route?.some(p=>p.x<at.x-0.2),JSON.stringify({yaw,next}));
    f.ceiling(4,4);assert.equal(peek().route,null);
    assert.equal((await f.startSail(target)).outcome,'unmet');
    assert.equal(f.state.writes,0);
  }
});

test('直航遇到整块时可两侧绕行，按当刻的船舷和原船服务端轨迹确认到达',async t=>{
  for(const side of [-1,1]){
    const f=fixture(t,9000),target={...goal,z:10.5};
    f.ceiling(4,7);f.ceiling(4-side,7);f.ceiling(4-side*2,7);
    const plan=previewBoat(f.domain,target,f.context,trig);
    assert.ok(plan.route&&plan.route.some(p=>(p.x-start.x)*side>1.3),JSON.stringify(plan));
    assert.equal(f.state.writes,0);
    const work=f.startSail(target),obstacle={minX:4,maxX:5,minZ:7,maxZ:8};
    /** @type {Point} */let p=start;
    let crossed=false;
    for(let i=0;i<130&&!f.state.done;i++){
      await f.cycle();
      const now=readBoat(f.domain,f.pilot,f.context);
      assert.ok(now);
      const next=now.position;
      assert.equal(sweptAlong(p,next,1.375/2,obstacle),false,JSON.stringify({p,next}));
      if(Math.abs(next.z-7.5)<0.5){
        crossed=true;assert.ok((next.x-start.x)*side>1.1875);
      }
      p=next;
    }
    assert.ok(f.state.done&&crossed);
    const end=await work;
    assert.equal(end.outcome,'achieved',JSON.stringify(end));assert.ok(f.state.writes<=120*4);
    assert.ok(Math.hypot(p.x-target.x,p.z-target.z)<=target.distance);
  }
});

test('直航前覆盖邻船插值中的整个占位，驶出后邻船侵入预计停点就停止',async t=>{
  for(const invade of [false,true]){
    const f=fixture(t,10000),target={...goal,z:12.5,distance:0.2};
    f.spawn(31,{...start,z:8.5});
    const shift=(/** @type {number} */ x,/** @type {number} */ z)=>f.send('entity_teleport',
      {entityId:31,x,y:start.y,z,yaw:0,pitch:0,onGround:false});
    shift(3.5,8.5);
    const plan=previewBoat(f.domain,target,f.context,trig);
    assert.ok(plan.route?.some(p=>p.x>start.x+1.375),JSON.stringify(plan));
    assert.equal(f.state.writes,0);
    const work=f.startSail(target);
    for(let i=0;i<10;i++)await f.cycle();
    assert.ok(f.state.writes>=32);
    if(invade){
      const before=f.state.writes;
      shift(target.x,target.z);
      await f.cycle();
      assert.equal(f.state.writes,before);assert.ok(f.state.done);
      assert.equal((await work).outcome,'partial');
      continue;
    }
    for(let i=0;i<130&&!f.state.done;i++){
      await f.cycle();
      const now=readBoat(f.domain,f.pilot,f.context);assert.ok(now);
      if(Math.abs(now.position.z-8.5)<1.375)assert.ok(now.position.x-3.5>=1.375);
    }
    assert.ok(f.state.done);
    assert.equal((await work).outcome,'achieved');
  }
});

test('横穿航道的邻船两端虽均在航线外，插值尚未离开水道时不从其间穿行',async t=>{
  const f=fixture(t,10000),target={...goal,z:12.5,distance:0.2};
  f.spawn(31,{...start,x:1.5,z:8.5});
  f.send('entity_teleport',{entityId:31,x:7.5,y:start.y,z:8.5,yaw:0,pitch:0,onGround:false});
  assert.equal(previewBoat(f.domain,target,f.context,trig).route,null);
  assert.equal((await f.startSail(target)).outcome,'unmet');assert.equal(f.state.writes,0);
  for(let i=0;i<12;i++)f.client.tick();
  const next=previewBoat(f.domain,target,f.context,trig);
  assert.ok(next.route?.length&&next.route.every(p=>p.x===start.x));
});

test('直航绕行重查完整外摆区，两侧封闭不发船，行程中途封闭不改从另一侧重发',async t=>{
  for(const closed of [true,false]){
    const f=fixture(t,9000),target={...goal,z:12.5,distance:0.2};
    f.ceiling(4,8);
    if(closed)for(let x=0;x<10;x++)f.ceiling(x,8);
    const plan=previewBoat(f.domain,target,f.context,trig);
    if(closed){
      assert.equal(plan.route,null);assert.equal((await f.startSail(target)).outcome,'unmet');
      assert.equal(f.state.writes,0);
      continue;
    }
    assert.ok(plan.route?.length);
    const work=f.startSail(target);
    for(let i=0;i<10;i++)await f.cycle();
    const writes=f.state.writes;
    assert.equal(writes,40);
    const outside=plan.route.find(p=>Math.abs(p.x-start.x)>1.2&&Math.abs(p.z-8.5)<0.8);
    assert.ok(outside,JSON.stringify(plan));
    f.ceiling(Math.floor(outside.x),Math.floor(outside.z));
    await f.cycle();
    assert.equal((await work).outcome,'partial');
    assert.equal(f.state.writes,writes);
    assert.equal(f.state.held,false);
  }
});

test('直航已收到原船位移后避开新增邻船与石墙，沿用上一刻船速、按键和同一份驾驶预算',async t=>{
  for(const block of [false,true])for(const side of [-1,1]){
    const f=fixture(t,10000),target={...goal,z:13.5,distance:0.2};
    f.openWest();
    const peek=previewBoat(f.domain,target,f.context,trig);
    assert.ok(peek.route?.length&&peek.route.every(p=>p.x===start.x));
    const work=f.startSail(target);
    let expected=start.z,velocity=0;
    for(let i=0;i<4;i++){
      await f.cycle();
      if(i){velocity=velocity*Math.fround(0.9)+Math.fround(0.04);expected+=velocity;}
    }
    assert.equal(f.state.writes,16);
    const z=10.5,half=block?0.5:1.375/2;
    if(block)for(let i=0;i<=2;i++)f.ceiling(4-side*i,10);
    else{
      f.spawn(31,{...start,x:start.x-2*side,z});
      f.send('entity_teleport',{entityId:31,x:start.x,y:start.y,z,yaw:0,pitch:0,onGround:false});
    }
    const box={minX:start.x-half,maxX:start.x+half,minZ:z-half,maxZ:z+half};
    /** @type {Point} */let previous={...start,z:expected};
    let around=false;
    for(let i=0;i<130&&!f.state.done;i++){
      await f.cycle();
      const now=readBoat(f.domain,f.pilot,f.context);assert.ok(now);
      const p=now.position;
      if(!i){
        assert.equal(f.state.writes,20,JSON.stringify({block,side,done:f.state.done}));
        assert.ok(Math.abs(p.z-(expected+velocity*Math.fround(0.9)+Math.fround(0.04)))<1e-8);
        assert.equal(p.x,start.x);
      }
      assert.ok(!sweptAlong(previous,p,1.375/2,box),JSON.stringify({previous,p}));
      if(Math.abs(p.z-z)<half){
        assert.ok((p.x-start.x)*side>=half+1.375/2,JSON.stringify({p,side}));
        around=true;
      }
      previous=p;
    }
    assert.ok(f.state.done&&around);
    assert.equal((await work).outcome,'achieved');
    assert.ok(Math.hypot(previous.x-target.x,previous.z-target.z)<=target.distance);
    assert.ok(f.state.writes<=120*4&&!f.state.held);
  }
});

test('改道不借用未确认的起步、已发惯性区、已占停点、短期限或旧校正，第二次受阻不再转向',async t=>{
  for(const kind of ['missing','prefix','landing','deadline','correction','second','pending','velocity','foreign']){
    const f=fixture(t,kind==='deadline'?1200:10000),target={...goal,z:13.5,distance:0.2};
    f.openWest();
    const work=f.startSail(target);
    for(let i=0;i<4;i++)await f.cycle(kind!=='missing');
    assert.equal(f.state.writes,16);
    const tick=kind==='pending'?f.capture():null;
    const token=tick?f.driving(tick).token:null;
    if(token)f.commit(token);
    const z=kind==='prefix'?6.1:kind==='landing'?target.z:10.5;
    f.spawn(31,{...start,z});
    if(kind==='correction')f.correctBoat();
    if(kind==='foreign')f.move({...start,x:start.x+0.015,z:4.7244});
    if(kind==='velocity')f.send('entity_velocity',{entityId:30,velocity:{x:90,y:0,z:0}});
    if(kind==='second'){
      for(let i=0;i<6;i++)await f.cycle();
      assert.equal(f.state.writes,40);
      for(let x=0;x<10;x++)f.ceiling(x,9);
    }
    const writes=f.state.writes;
    if(tick&&token){
      assert.equal(f.samples.readPort.read(token),null);assert.throws(()=>f.commit(token));
      f.notify(tick,Promise.resolve({status:'dropped',reason:'staleMotionSample',packets:1,packetNames:packets}));
      await work;
    }else await f.cycle();
    assert.ok(f.state.done,kind);
    const result=await work;assert.equal(result.outcome,'partial',kind);
    assert.equal(f.state.writes,writes,kind);assert.equal(f.state.held,false);
  }
});

test('改道时物理帧已过期就不签发，下一刻重核航道和驾驶席，不能补发旧帧',async t=>{
  for(const reason of ['clear','seat','blocked','gap']){
    const f=fixture(t,10000),target={...goal,z:13.5,distance:0.2};
    f.openWest();
    const work=f.startSail(target);
    for(let i=0;i<4;i++)await f.cycle();
    f.ceiling(4,10);
    const tick=f.capture(f.clock.nowMonoMs()-50);
    assert.equal(tick.reason,'stale');assert.equal(tick.motionToken,null);
    f.notify(tick,null);await Promise.resolve();
    assert.equal(f.state.writes,16);assert.equal(f.state.done,null);
    if(reason==='seat')f.seats([7,99]);
    if(reason==='blocked')f.ceiling(4,5);
    if(reason==='gap')f.clock.advanceTo(f.clock.nowMonoMs()+100);
    f.advance();
    for(let i=0;i<130&&!f.state.done;i++)await f.cycle();
    assert.ok(f.state.done);
    const result=await work;
    assert.equal(result.outcome,reason==='clear'?'achieved':'partial',JSON.stringify({reason,result}));
    if(reason==='clear')assert.ok(f.state.writes>16&&f.state.writes<=480);
    else assert.equal(f.state.writes,16);
  }
});

test('船尾已通过的格子不再阻断直航或改道，未确认的位移和脚下障碍仍拦截',async t=>{
  for(const scenario of ['straight','turn','overlap','lag']){
    const f=fixture(t,10000),target={...goal,z:13.5,distance:0.2};
    f.openWest();
    const work=f.startSail(target);
    for(let i=0;i<4;i++)await f.cycle(scenario!=='lag'||i<2);
    const actual=readBoat(f.domain,f.pilot,f.context);assert.ok(actual);
    assert.equal(actual.position.z-1.375/2>4,scenario!=='lag');
    f.ceiling(4,scenario==='overlap'?4:3);
    if(scenario==='turn')f.ceiling(4,10);
    for(let i=0;i<130&&!f.state.done;i++)await f.cycle();
    assert.ok(f.state.done);
    const stop=scenario==='overlap'||scenario==='lag';
    const op=await work;
    assert.equal(op.outcome,stop?'partial':'achieved',JSON.stringify({scenario,op}));
    if(stop)assert.equal(f.state.writes,16);
    else assert.ok(f.state.writes>16&&f.state.writes<=480);
  }
});

test('改道只避让实位前方的实体，身后已让出的航道可被邻船占用',async t=>{
  for(const overlap of [false,true]){
    const f=fixture(t,10000),target={...goal,z:13.5,distance:0.2};
    f.openWest();
    const work=f.startSail(target);
    for(let i=0;i<4;i++)await f.cycle();
    const actual=readBoat(f.domain,f.pilot,f.context);assert.ok(actual);
    const z=overlap?3.4:3.2;
    assert.equal(actual.position.z-z<1.375,overlap);
    f.ceiling(4,10);f.spawn(31,{...start,z});
    for(let i=0;i<130&&!f.state.done;i++)await f.cycle();
    assert.ok(f.state.done);
    assert.equal((await work).outcome,overlap?'partial':'achieved');
    if(overlap)assert.equal(f.state.writes,16);
    else assert.ok(f.state.writes>16&&f.state.writes<=480);
  }
});

test('首个单桨转向不能使用写出前碰巧同档的旧船头，直航与新同档朝向均可恢复',async t=>{
  for(const turn of [true,false]){
    const f=fixture(t),target=turn?{...goal,x:6.5,distance:0.2}:goal;
    const work=f.startSail(target);
    for(let i=0;i<2;i++)await f.cycle(false);
    assert.equal(f.state.writes,8);
    f.send('rel_entity_move',{entityId:30,dX:0,dY:0,dZ:turn?20:164,onGround:false});
    f.seats([7,88]);f.seats([7]);f.nav.beforeTick();
    assert.equal((await work).outcome,'partial');
    const preview=()=>previewBoat(f.domain,{...goal,z:start.z},f.context,trig);
    if(turn){
      assert.equal(preview().reason,'not_synced');
      f.send('entity_look',{entityId:30,yaw:0,pitch:0,onGround:false});
    }
    assert.deepEqual(preview().route,[]);
  }
});

test('非本次航迹的朝向不能用于下一驾驶帧或到达确认',async t=>{
  const target={...goal,x:6.5,distance:0.2};
  for(const when of ['before','during','last']){
    const f=fixture(t);
    assert.ok(previewBoat(f.domain,{...target,z:4},f.context,trig).route?.length);
    const work=f.startSail(target);
    if(when==='during')for(let i=0;i<4;i++)await f.cycle();
    if(when==='last')for(let i=0;i<120;i++){if(!(await f.cycle()).motionToken)break;}
    const count=f.state.writes;
    f.send('entity_look',{entityId:30,yaw:96,pitch:0,onGround:false});
    await f.cycle();
    assert.equal(f.state.writes,count);
    assert.ok(f.state.done);
    assert.equal((await work).outcome,count?'partial':'unmet');
  }
});

test('同一实体包中的船位和船头必须属于同一已写帧，角度反向一档也不放行',async t=>{
  for(const kind of ['opposite','mixed','duplicate','heading','circle']){
    const f=fixture(t);
    if(kind==='circle')f.correctBoat(start,360);
    const work=f.startSail(kind==='circle'?goal:{...goal,x:6.5,distance:0.2});
    await f.cycle(false);await f.cycle(false);
    if(kind==='mixed')f.move({...start,yaw:-1});
    else f.send('entity_look',{entityId:30,yaw:kind==='opposite'?1:kind==='heading'?-1:0,pitch:0,onGround:false});
    await f.cycle(false);
    const denied=kind==='opposite'||kind==='mixed';
    assert.equal(f.state.writes,denied?8:12,kind);
    assert.equal(!!f.state.done,denied,kind);
    f.cancel();
    assert.equal((await work).outcome,'partial');
  }
});

test('转向按逐刻航迹核对斜扫区域，内侧直线弦上的障碍不挡实际转弯',async t=>{
  for(const [z,x] of [[3,8.5],[4,8.5],[3,7.5]]){
    const f=fixture(t),target={...goal,x,z:start.z,distance:0.2};
    assert.ok(previewBoat(f.domain,target,f.context,trig).route?.length);
    f.ceiling(6,z);
    // 三格航程的终点船舷会碰到 (6,3)，再向东一格时仅直线弦经过该格。
    const clear=z===3&&x===8.5;
    assert.equal(!!previewBoat(f.domain,target,f.context,trig).route?.length,clear);
    const work=f.startSail(target);
    f.ceiling(8,8);
    await f.cycle();
    assert.equal(f.state.writes,clear?4:0);
    f.cancel();
    assert.equal((await work).outcome,clear?'partial':'unmet');
  }
});

test('独立朝向包不能冲掉前一包中位置与航向的矛盾，也不能把原船的合法分步更新当作倒退',async t=>{
  for(const mixed of [true,false]){
    const f=fixture(t),work=f.startSail({...goal,x:6.5,distance:0.2});
    await f.cycle(false);await f.cycle(false);
    f.move({...start,yaw:mixed?-1:0});
    f.send('entity_look',{entityId:30,yaw:-1,pitch:0,onGround:false});
    await f.cycle(false);await f.cycle(false);
    assert.equal(f.state.writes,mixed?8:16);
    f.cancel();assert.equal((await work).outcome,'partial');
  }
});

test('同一采样内连续回包逐个核对，末次合法位姿或零速不能抹去先前的矛盾',async t=>{
  for(const kind of ['pair','position','look','force','duplicate','separate','idle']){
    const f=fixture(t),work=f.startSail({...goal,x:6.5,distance:0.2});
    await f.cycle(false);await f.cycle(false);
    if(kind==='force'||kind==='idle'){
      f.send('entity_velocity',{entityId:30,velocity:{x:kind==='force'?800:0,y:0,z:0}});
      f.send('entity_velocity',{entityId:30,velocity:{x:0,y:0,z:0}});
    }else{
      if(kind==='pair'||kind==='duplicate')f.move({...start,yaw:kind==='pair'?-1:0});
      if(kind==='position')f.send('rel_entity_move',{entityId:30,dX:2048,dY:0,dZ:0,onGround:false});
      if(kind==='look')f.send('entity_look',{entityId:30,yaw:45,pitch:0,onGround:false});
      f.move(start);
      if(kind==='separate')f.send('entity_look',{entityId:30,yaw:-1,pitch:0,onGround:false});
    }
    await f.cycle(false);
    const deny=['pair','position','look','force'].includes(kind);
    assert.equal(f.state.writes,deny?8:12,kind);
    f.cancel();assert.equal((await work).outcome,'partial');
  }
});

test('同船观测窗口只统计当前驾驶者的位姿和速度，覆盖了未读输入就停止推进',async t=>{
  for(const kind of ['full','excess','drained','other']){
    const f=fixture(t);
    if(kind==='other')f.spawn(31,{...start,x:10.5});
    const work=f.startSail();
    await f.cycle(false);
    for(let i=0;i<(kind==='full'?32:33);i++){
      f.send('entity_look',{entityId:kind==='other'?31:30,yaw:0,pitch:0,onGround:false});
      if(i===15&&kind==='drained')await f.cycle(false);
    }
    await f.cycle(false);
    assert.equal(f.state.writes,kind==='excess'?4:kind==='drained'?12:8,kind);
    f.cancel();assert.equal((await work).outcome,'partial');
  }
});

test('原船校正的浮点俯仰允许对应的实体角度档位，偏一档立即停止',async t=>{
  for(const pitch of [0,1]){
    const f=fixture(t);
    f.correctBoat(start,0,1);
    const work=f.startSail();
    await f.cycle(false);
    f.send('entity_teleport',{entityId:30,...start,yaw:0,pitch,onGround:false});
    await f.cycle(false);
    assert.equal(f.state.writes,pitch?4:8);
    f.cancel();assert.equal((await work).outcome,'partial');
  }
});

test('直航能到目标半径内时以预计停点扫掠，圆心处的障碍不会阻断实际航道',async t=>{
  for(const [offset,along] of [[2,3],[3,1]]){
    const f=fixture(t),target={...goal,x:start.x+offset,z:start.z+along,distance:Math.hypot(offset,0.1)};
    f.ceiling(Math.floor(target.x),Math.floor(target.z));
    const plan=previewBoat(f.domain,target,f.context,trig),stop=plan.route?.at(-1);
    assert.ok(stop&&plan.route?.every(point=>point.x===start.x),JSON.stringify(plan));
    assert.ok(Math.hypot(stop.x-target.x,stop.z-target.z)<=target.distance);
    const work=f.startSail(target);
    for(let i=0;i<125&&!f.state.done;i++)await f.cycle();
    assert.ok(f.state.done);assert.equal((await work).outcome,'achieved');assert.ok(f.state.writes>4);
    const actual=readBoat(f.domain,f.pilot,f.context);assert.ok(actual);
    assert.equal(actual.position.x,stop.x);assert.equal(actual.position.z,stop.z);
    const blocked=fixture(t,9000);blocked.ceiling(Math.floor(start.x),Math.floor(target.z));
    assert.equal(boatLaneClear(blocked.domain,blocked.context,start,actual.position,17),false);
    const tight={...target,x:start.x,distance:0.1};
    assert.equal(previewBoat(blocked.domain,tight,blocked.context,trig).route,null);
    assert.equal((await blocked.startSail(tight)).outcome,'unmet');assert.equal(blocked.state.writes,0);
    if(along===3){
      // 原停点被挡时，大半径仍可容纳绕行后的另一个实际停点。
      const alternate=fixture(t,9000);alternate.ceiling(4,7);
      const rerouted=previewBoat(alternate.domain,target,alternate.context,trig);
      assert.ok(rerouted.route?.some(p=>p.x>5.6875));
      const sailing=alternate.startSail(target);
      /** @type {Point} */let prior=start;
      for(let i=0;i<132&&!alternate.state.done;i++){
        await alternate.cycle();
        const current=readBoat(alternate.domain,alternate.pilot,alternate.context);assert.ok(current);
        assert.equal(sweptAlong(prior,current.position,1.375/2,{minX:4,maxX:5,minZ:7,maxZ:8}),false);
        prior=current.position;
      }
      assert.ok(alternate.state.done);assert.equal((await sailing).outcome,'achieved');
      assert.ok(Math.hypot(prior.x-target.x,prior.z-target.z)<=target.distance);
    }
  }
});

test('原船已在水平容差内时不检查未经过的中间航段，仍检查原船水面与净空',async t=>{
  const f=fixture(t),target={...goal,z:10.5,distance:7};
  f.ceiling(4,7);
  assert.deepEqual(previewBoat(f.domain,target,f.context,trig).route,[]);
  const work=f.startSail(target);
  for(let i=0;i<10&&!f.state.done;i++)await f.cycle();
  assert.ok(f.state.done);assert.equal((await work).outcome,'achieved');assert.equal(f.state.writes,0);
  f.ceiling(4,4);assert.equal(previewBoat(f.domain,target,f.context,trig).route,null);
});

test('转弯回包取整未跨列时也须核对实际船位到下一点的扫掠角',t=>{
  const f=fixture(t);
  f.ceiling(5,7);
  const a={...start,x:4.2499,z:6.375},b={...start,x:4.375,z:6.25005};
  const rounded={...a,x:Math.round(a.x*4096)/4096};
  const lane=boatPath(f.domain,f.context,a,{...b,y:17,distance:0.1});
  assert.ok(lane);assert.equal(boatPath(f.domain,f.context,rounded,{...b,y:17,distance:0.1}),null);
  assert.equal(boatFootprintCurrent(f.domain,f.context,lane,a,a,b),true);
  assert.equal(boatFootprintCurrent(f.domain,f.context,lane,rounded,a,b),false);
});

test('船位允许差量取整也要检查实际船舷，贴边停靠与偏出两毫米分别判定',async t=>{
  for(const x of [start.x,start.x+0.002]){
    const f=fixture(t);
    f.border(10.375,10.375);
    const work=f.startSail({...goal,z:start.z});
    f.move({...start,x});
    for(let i=0;i<12&&!f.state.done;i++)await f.cycle();
    assert.ok(f.state.done);
    assert.equal((await work).outcome,x===start.x?'achieved':'unmet');
    assert.equal(f.state.writes,0);
  }
});

test('船位已确认但清理隔离时保留发送和位置事实，不保留到达结论',async t=>{
  const f=fixture(t),work=f.startSail();
  for(let i=0;i<85&&!f.state.done;i++)await f.cycle();
  assert.ok(f.state.done);
  const result=await work;
  assert.equal(result.outcome,'achieved');
  const final=settleActionResult(result,{status:'isolated',releasedResources:[],confirmedChanges:null,unknownEffects:null,issues:[]});
  const facts=/** @type {any} */(final.data);
  assert.equal(final.outcome,'unknown');
  assert.equal(facts.arrived,false);assert.equal(facts.sentToServer,true);
  assert.match(facts.message,/^木船航行 · /);
  assert.deepEqual(facts.position,Reflect.get(/** @type {object} */(result.data),'position'));
});

test('船位同刻移开又回到原点时重新累计停稳，单个量化单位仍连续',async t=>{
  for(const delta of [8,1]){
    const f=fixture(t),work=f.startSail({...goal,z:4.5});
    const sample=()=>f.cycle();
    await sample();
    for(let i=0;i<8;i++){
      for(const dX of [delta,-delta])f.send('rel_entity_move',{entityId:30,dX,dY:0,dZ:0,onGround:false});
      await sample();
    }
    if(delta===8){
      assert.equal(f.state.done,null);
      for(let i=0;i<7;i++)await sample();
      assert.equal(f.state.done,null);
      await sample();
    }
    assert.ok(f.state.done);
    assert.equal((await work).outcome,'achieved');assert.equal(f.state.writes,0);
  }
});

test('船位在到达半径边界同刻往返一个量化单位，只有向外越界才重计停稳',async t=>{
  for(const delta of [1,-1]){
    const f=fixture(t),work=f.startSail({...goal,x:start.x-0.125,z:start.z,distance:0.125});
    // 首次读取建立基线，此后已经连续停稳七刻。
    for(let i=0;i<8;i++)await f.cycle();
    assert.equal(f.state.done,null);
    for(const dX of [delta,-delta])f.send('rel_entity_move',{entityId:30,dX,dY:0,dZ:0,onGround:false});
    await f.cycle();
    if(delta>0){
      assert.equal(f.state.done,null);
      for(let i=0;i<7;i++)await f.cycle();
      assert.equal(f.state.done,null);
      await f.cycle();
    }
    assert.ok(f.state.done);
    assert.equal((await work).outcome,'achieved');assert.equal(f.state.writes,0);
  }
});

test('原地已停稳仍需后续观测，不发驾驶帧',async t=>{
  const f=fixture(t),work=f.startSail({...goal,z:start.z});
  for(let n=0;n<7;n++)await f.cycle();
  assert.equal(f.state.done,null);
  for(let n=0;n<4&&!f.state.done;n++)await f.cycle();
  assert.ok(f.state.done);assert.equal((await work).outcome,'achieved');assert.equal(f.state.writes,0);
});

test('同船换座会撤销原驾驶权，未加载乘客、再次独占或编号复用都不能复活排队中的请求',async t=>{
  for(const kind of ['other','rear','reuse']){
    const f=fixture(t),run=f.nav.prepare(goal),ride=f.client.passenger().ride;
    if(kind==='reuse'){
      f.send('entity_destroy',{entityIds:[30]});
      f.spawn(30,start);
    }else{
      f.seats(kind==='other'?[7,999]:[999,7]);
      assert.equal(f.client.passenger().ride,ride);
    }
    assert.equal(f.client.boatControl(),null);
    assert.equal(previewBoat(f.domain,goal,f.context,trig).reason,'unsupported');
    f.seats([7]);assert.notEqual(f.client.boatControl(),f.pilot);
    assert.equal(readBoat(f.domain,f.pilot,f.context),null);
    assert.equal((await run(f.context)).outcome,'unmet');
    assert.equal(f.state.writes,0);
  }
});

test('临近发车或途中出现障碍、校正、驾驶席换代或连接失效时不继续签发船位',async t=>{
  for(const kind of ['water','entity','vehicle','player','seat','disconnected']){
    const f=fixture(t),work=f.startSail();
    await f.cycle();
    if(kind==='water')f.obstruct();
    if(kind==='entity')f.spawn(31,{...start,z:6.5});
    if(kind==='vehicle')f.correctBoat();
    if(kind==='player')f.correctPlayer();
    if(kind==='seat'){f.seats([7,999]);f.seats([7]);}
    if(kind==='disconnected')f.state.connected=false;
    f.client.tick();f.nav.beforeTick();
    const result=await work;
    assert.equal(result.outcome,'partial',kind);
    assert.equal(f.state.writes,4);
    assert.equal(f.state.held,false);
  }
  const blocked=fixture(t);
  blocked.obstruct();
  assert.equal(previewBoat(blocked.domain,goal,blocked.context,trig).reason,'obstructed');
  assert.equal((await blocked.startSail()).outcome,'unmet');
  assert.equal(blocked.state.writes,0);
});

test('输入接纳后物理帧过期且没有签发移动样本，下一帧重新核对原驾驶条件，不能重放过期按键',async t=>{
  for(const phase of ['fresh','blocked','seat','gap','unavailable']){
    const f=fixture(t,10000,true),work=f.startSail();
    const tick=f.capture(f.clock.nowMonoMs()-48,2);
    assert.equal(tick.reason,'stale');assert.equal(tick.motionToken,null);
    f.notify(phase==='unavailable'?{...tick,reason:'controlUnavailable'}:tick,null);
    await Promise.resolve();
    assert.equal(f.state.writes,0);
    if(phase==='blocked')f.obstruct();
    if(phase==='seat')f.seats([7,99]);
    if(phase==='gap')f.clock.advanceTo(f.clock.nowMonoMs()+160);
    f.advance();
    for(let i=0;i<90&&!f.state.done;i++)await f.cycle();
    assert.ok(f.state.done);
    const result=await work;
    if(phase==='fresh'){
      assert.equal(result.outcome,'achieved',JSON.stringify(result));
      assert.ok(f.state.writes>0&&f.state.writes%4===0);
    }else{assert.equal(f.state.writes,0,phase);assert.equal(result.outcome,'unmet',phase);}
  }
});

test('接纳前连续错过控制期限不延长驾驶位置的 200 毫秒采样窗口',async t=>{
  for(const count of [1,4]){
    const f=fixture(t,10000),work=f.startSail();
    f.state.applyDelay=3;
    for(let i=0;i<count;i++){
      const tick=f.capture(f.clock.nowMonoMs()-48);
      assert.equal(tick.motionToken,null);f.notify(tick,null);
      f.advance();
    }
    assert.equal(f.state.writes,0);f.state.applyDelay=0;
    for(let i=0;i<100&&!f.state.done;i++)await f.cycle();
    assert.ok(f.state.done);const result=await work;
    assert.equal(result.outcome,count===1?'achieved':'unmet');
    if(count===4)assert.equal(f.state.writes,0);
  }
});

test('已签发但整帧在写入前到期，只在新物理刻重核原驾驶资格和采样连续性',async t=>{
  for(const phase of ['staleSample','staleMotionSample','expired','cancelled','seat','blocked','gap','early','revoked','prefix','uncertain']){
    const f=fixture(t,10000,true),work=f.startSail(),tick=f.capture(f.clock.nowMonoMs()-48);
    const {token,submission}=f.driving(tick);
    if(phase==='prefix')f.commit(token);
    if(phase==='revoked')f.samples.invalidate();
    if(phase!=='early')f.clock.advanceTo(f.clock.nowMonoMs()+2);
    if(phase!=='early'&&phase!=='expired')assert.equal(f.samples.readPort.read(token),null);
    const reason=phase==='uncertain'?'writeUncertain':phase==='expired'||phase==='cancelled'?phase:'staleMotionSample';
    f.notify(tick,Promise.resolve(phase==='staleSample'?{status:'dropped',reason:'staleSample'}:
      {status:'dropped',reason,packets:Number(phase==='prefix'),packetNames:packets}));
    await Promise.resolve();
    assert.equal(submission.signal.aborted,true);
    assert.equal(f.samples.readPort.read(token),null);
    assert.throws(()=>f.commit(token));
    if(phase==='seat')f.seats([7,99]);
    if(phase==='blocked')f.obstruct();
    if(phase==='gap')f.clock.advanceTo(f.clock.nowMonoMs()+160);
    f.advance();
    for(let i=0;i<100&&!f.state.done;i++)await f.cycle();
    assert.ok(f.state.done,phase);const result=await work;
    if(phase==='staleSample'||phase==='staleMotionSample'||phase==='expired'||phase==='cancelled'){
      assert.equal(result.outcome,'achieved',JSON.stringify({phase,result}));
      assert.ok(f.state.writes>0&&f.state.writes%4===0);
    }else{
      assert.equal(f.state.writes,Number(phase==='prefix'),phase);
      assert.equal(result.outcome,phase==='uncertain'?'unknown':phase==='prefix'?'partial':'unmet',phase);
    }
  }
});

test('四包各自受原调度帧截止约束，最后一毫秒内可以写出，过界一包也不补发',async t=>{
  for(const elapsed of [1,2,3]){
    const f=fixture(t),work=f.startSail(),tick=f.capture(f.clock.nowMonoMs()-48);
    const {token}=f.driving(tick);
    f.commit(token);f.clock.advanceTo(f.clock.nowMonoMs()+elapsed);
    if(elapsed<2){
      for(let i=1;i<4;i++)f.commit(token);
      assert.equal(f.state.writes,4);
      f.notify(tick,Promise.resolve({status:'sent',packets:4,packetNames:packets}));await Promise.resolve();
      f.cancel();await work;
    }else{
      assert.equal(f.samples.readPort.read(token),null);
      assert.throws(()=>f.commit(token));assert.equal(f.state.writes,1);
      f.notify(tick,Promise.resolve({status:'dropped',reason:'staleMotionSample',packets:1,packetNames:packets}));
      assert.equal((await work).outcome,'partial');
    }
  }
});

test('船桨送出后每包仍需持有原席位、船位、校正及净空，曾失效的令牌不可复用',async t=>{
  for(const kind of ['seat','position','correction','obstacle','death']){
    const f=fixture(t),work=f.startSail(),tick=f.capture();
    const {token}=f.driving(tick);
    f.commit(token);
    if(kind==='seat')f.seats([999,7]);
    if(kind==='position')f.move({...start,x:start.x+0.5});
    if(kind==='correction')f.correctBoat();
    if(kind==='obstacle')f.obstruct();
    if(kind==='death')f.player.applyHealth({sequence:999,health:0,food:20,saturation:5});
    assert.equal(f.samples.readPort.read(token),null,kind);
    if(kind==='seat')f.seats([7]);
    if(kind==='obstacle')f.obstruct(false);
    if(kind==='position')f.move(start);
    assert.equal(f.samples.readPort.read(token),null);
    assert.throws(()=>f.commit(token));
    f.notify(tick,Promise.resolve({status:'dropped',reason:'staleMotionSample',packets:1,packetNames:packets}));
    assert.equal((await work).outcome,'partial',kind);
    assert.equal(f.state.writes,1);
  }
});

test('原船在首包前移动、领先已写轨迹、逆向跳变或受到外力时停止签发',async t=>{
  for(const kind of ['early','ahead','back','height','lateral','speed','vertical']){
    const f=fixture(t),work=f.startSail();
    if(kind!=='early'&&kind!=='lateral'){await f.cycle();await f.cycle();}
    const count=f.state.writes;
    if(kind==='early'||kind==='ahead')f.move({...start,z:goal.z});
    if(kind==='height')f.move({...start,y:start.y+0.18,z:start.z+0.116});
    if(kind==='back')f.move(start);
    if(kind==='lateral'||kind==='speed'||kind==='vertical')
      f.send('entity_velocity',{entityId:30,velocity:{x:kind==='lateral'?800:0,y:kind==='vertical'?800:0,z:kind==='speed'?3000:0}});
    await f.cycle(false);
    assert.equal(f.state.writes,count,kind);
    assert.ok(f.state.done,kind);
    const result=await work;
    assert.equal(result.outcome,count?'partial':'unmet',kind);
    assert.equal(Reflect.get(/** @type {object} */(result.data),'sentToServer'),count>0);
  }
});

test('原船重复静止、延迟和稀疏船位回包仍能沿已写轨迹完成直航',async t=>{
  const f=fixture(t),work=f.startSail();
  f.move(start);
  /** @type {Point|null} */let previous=null;
  for(let i=0;i<85&&!f.state.done;i++){
    const tick=f.capture();
    if(tick.motionToken){
      const {token,point}=f.driving(tick);
      for(let j=0;j<4;j++)f.commit(token);
      if(previous&&i%3===0)f.move(previous);
      previous=point;
      f.send('entity_velocity',{entityId:30,velocity:{x:0,y:0,z:0}});
      f.notify(tick,Promise.resolve({status:'sent',packets:4,packetNames:packets}));
    }else if(previous){f.move(previous);previous=null;}
    await Promise.resolve();f.advance();await Promise.resolve();
  }
  assert.ok(f.state.done);
  assert.equal((await work).outcome,'achieved');
});

test('同船其他乘客离开后新请求可用原坐高，真正下船再上船须取得新校正',async t=>{
  for(const left of [false,true]){
    const f=fixture(t);
    await f.cycle();
    const ride=f.client.passenger().ride;
    f.seats(left?[]:[7,999]);f.seats([7]);
    assert.equal(f.client.passenger().ride===ride,!left);
    assert.notEqual(f.client.boatControl(),f.pilot);
    const work=f.startSail();
    await f.cycle();
    assert.equal(f.state.writes,left?0:4);
    f.cancel();
    assert.notEqual((await work).outcome,'achieved');
  }
});

test('连续两次上下船间没有物理刻时，前次校正也不能给下一次驾驶使用',async t=>{
  for(const fresh of [false,true]){
    const f=fixture(t);
    f.seats([]);
    if(fresh)f.correctPlayer();
    f.seats([7]);
    const work=f.startSail();
    await f.cycle();
    assert.equal(f.state.writes,fresh?4:0);
    f.cancel();
    assert.equal((await work).outcome,fresh?'partial':'unmet');
  }
});

test('驾驶席缩放属性先于身体改变时不沿用净空，同值缩放及其他属性仍可完成本帧',async t=>{
  for(const kind of ['before','during','same','other']){
    const f=fixture(t);
    const update=()=>f.player.applyAttributes({sequence:999,properties:[{key:kind==='other'?'generic.movement_speed':'generic.scale',
      value:kind==='same'?1:2,modifiers:[]}]});
    if(kind==='before'){
      update();
      assert.equal(previewBoat(f.domain,goal,f.context,trig).route,null);
      f.player.physicalPort.prepareBody();
      assert.equal(previewBoat(f.domain,goal,f.context,trig).route,null);
      assert.equal((await f.startSail()).outcome,'unmet');
      continue;
    }
    const work=f.startSail(),tick=f.capture(),{token}=f.driving(tick);
    f.commit(token);update();
    if(kind==='during'){
      assert.equal(f.samples.readPort.read(token),null);
      f.notify(tick,Promise.resolve({status:'dropped',reason:'staleMotionSample',packets:1,packetNames:packets}));
    }else{
      f.commit(token);f.commit(token);f.commit(token);
      f.notify(tick,Promise.resolve({status:'sent',packets:4,packetNames:packets}));
      await Promise.resolve();f.cancel();
    }
    assert.equal(f.state.writes,kind==='during'?1:4);
    assert.equal((await work).outcome,'partial');
  }
});

test('世界修订不变时按当刻边界核对船舷，缩圈进入航道后不发下一帧或余包',async t=>{
  for(const midway of [false,true]){
    const f=fixture(t);
    const stop=previewBoat(f.domain,goal,f.context,trig).route?.at(-1);assert.ok(stop);
    // 起始余量与收缩速度保持不变，用实际停点外侧船舷确定越界时刻。
    const width=(stop.z+1.375/2)*2+0.125;
    f.border(width,width-4.5);
    const work=f.startSail(),tick=f.capture(),{token}=f.driving(tick);
    if(midway){
      f.commit(token);f.clock.advanceTo(f.clock.nowMonoMs()+35);
      assert.equal(f.samples.readPort.read(token),null);
      f.notify(tick,Promise.resolve({status:'dropped',packets:1,reason:'staleMotionSample',packetNames:packets}));
    }else{
      for(let n=0;n<4;n++)f.commit(token);
      f.notify(tick,Promise.resolve({status:'sent',packets:4,packetNames:packets}));
      await Promise.resolve();f.advance();await f.cycle(false);
    }
    assert.equal(f.state.writes,midway?1:4);
    assert.equal((await work).outcome,'partial');
  }
  {
    // 第 50 毫秒仅越过目标圆心外沿，第 100 毫秒才触及实际船舷。
    const f=fixture(t);f.border(16.5,12);
    const work=f.startSail();
    await f.cycle();await f.cycle();assert.equal(f.state.writes,8);
    await f.cycle();assert.equal(f.state.writes,8);assert.equal((await work).outcome,'partial');
  }
  for(const diameter of [18,64]){
    const f=fixture(t);
    f.border(32,diameter);
    const work=f.startSail();
    for(let i=0;i<85&&!f.state.done;i++)await f.cycle();
    assert.ok(f.state.done);
    assert.equal((await work).outcome,'achieved');
  }
});

test('快路径按包检查生存模式，同模式更新不废弃原帧，横向速度走慢路径',async t=>{
  for(const kind of ['creative','spectator','same','drift']){
    const f=fixture(t),work=f.startSail(),tick=f.capture(),{token}=f.driving(tick);
    f.commit(token);
    assert.ok(f.state.fast>0);
    if(kind==='drift')f.send('entity_velocity',{entityId:30,velocity:{x:800,y:0,z:0}});
    else f.player.applyGamemode({sequence:999,gamemode:kind==='creative'?1:kind==='spectator'?3:0});
    if(kind==='same'){
      assert.ok(f.samples.readPort.read(token));f.commit(token);f.commit(token);f.commit(token);
      f.notify(tick,Promise.resolve({status:'sent',packets:4,packetNames:packets}));
      await Promise.resolve();f.cancel();
    }else{
      assert.equal(f.samples.readPort.read(token),null,kind);
      if(kind!=='drift')f.player.applyGamemode({sequence:1000,gamemode:0});
      assert.throws(()=>f.commit(token));
      f.notify(tick,Promise.resolve({status:'dropped',packets:1,reason:'staleMotionSample',packetNames:packets}));
    }
    assert.equal(f.state.writes,kind==='same'?4:1);
    assert.equal((await work).outcome,'partial');
  }
});

test('驾驶回执区分未写、部分写与写出未知，错误顺序不能推进下一帧',async t=>{
  for(const [count,reason,outcome] of /** @type {const} */([
    [0,'notReady','unmet'],[1,'staleMotionSample','partial'],[2,'expired','partial'],[0,'writeUncertain','unknown'],
    [1,'writeUncertain','unknown'],[3,'expired','partial'],[4,'order','partial']
  ])){
    const f=fixture(t),work=f.startSail(),tick=f.capture(),{token}=f.driving(tick);
    for(let i=0;i<count;i++)f.commit(token);
    if(reason==='writeUncertain')assert.throws(()=>f.samples.readPort.commit(token,()=>{throw new Error('缺写入收据');}));
    f.notify(tick,Promise.resolve(reason==='order'?{status:'sent',packets:4,packetNames:[...packets].reverse()}:
      {status:'dropped',reason,packets:count,packetNames:packets}));
    const result=await work;
    assert.equal(result.outcome,outcome,reason);
    if(outcome==='unknown'&&!count)assert.equal(result.data,null);
    else assert.equal(Reflect.get(/** @type {object} */(result.data),'sentToServer'),count>0);
    f.nav.beforeTick();
    assert.equal(f.state.writes,count);assert.equal(f.state.held,false);
  }
});

test('未进入写队列的船帧主动撤销，空闲乘坐和新一帧不会继续等待旧令牌',async t=>{
  for(const reason of ['notReady','queueBudget','expired']){
    const f=fixture(t),work=f.startSail(),tick=f.capture();
    const {token,submission}=f.driving(tick);
    f.notify(tick,Promise.resolve({status:'dropped',reason,packets:0,packetNames:packets}));
    assert.equal((await work).outcome,'unmet');
    assert.equal(f.samples.inspect().pending,false);
    assert.equal(submission.signal.aborted,true);
    f.advance();await f.cycle();
    assert.equal(f.samples.inspect().pending,false);
    const again=f.startSail(),next=f.capture(),fresh=f.driving(next);
    f.samples.revokeVehicle(token);
    assert.ok(f.samples.readPort.read(fresh.token));
    f.cancel();assert.notEqual((await again).outcome,'achieved');
  }
});

test('取消、在途超时及下一帧重入后，迟来的成功回执不重发、不改终态',async t=>{
  for(const kind of ['cancel','timeout','overlap']){
    const f=fixture(t,150),work=f.startSail(),tick=f.capture(),{token}=f.driving(tick);
    /** @type {(receipt:Receipt)=>void} */let complete=()=>assert.fail();
    /** @type {Promise<Receipt>} */const pending=new Promise(resolve=>{complete=resolve;});
    f.notify(tick,pending);
    if(kind==='cancel')f.cancel();
    if(kind==='timeout')f.clock.advanceTo(f.context.deadlineMonoMs);
    if(kind==='overlap')f.advance();
    f.nav.beforeTick();
    const result=await work;
    assert.equal(result.outcome,'unknown',kind);assert.equal(result.data,null);
    assert.equal(f.samples.readPort.read(token),null);
    complete({status:'sent',packets:4,packetNames:packets});
    await Promise.resolve();
    f.nav.beforeTick();
    assert.equal(f.state.done,result);
    assert.equal(f.state.held,false);
    assert.equal(f.state.writes,0);
  }
});

test('驾驶回执迟到时仅等待尝试过的末包，桨或方向写出后撤销不挂起未提交的船位',async t=>{
  for(const [count,uncertain] of /** @type {const} */([[0,false],[1,false],[1,true],[3,false],[3,true],[4,false]])){
    const f=fixture(t),work=f.startSail();
    await f.cycle();
    const tick=f.capture(),{token,point}=f.driving(tick);
    assert.ok(point.z>start.z+0.003);
    for(let i=0;i<count;i++)f.commit(token);
    if(uncertain)assert.throws(()=>f.samples.readPort.commit(token,()=>{throw new Error('未取得收据');}));
    /** @type {(value:Receipt)=>void} */
    let late=()=>assert.fail();
    f.notify(tick,new Promise(resolve=>{late=resolve;}));
    f.advance();f.nav.beforeTick();
    const result=await work;
    assert.equal(result.outcome,'unknown');assert.equal(f.samples.readPort.read(token),null);
    const waiting=count===4||count===3&&uncertain,here={...goal,z:start.z};
    const preview=()=>previewBoat(f.domain,here,f.context,trig);
    assert.equal(preview().reason,waiting?'not_synced':null);
    late(count===4?{status:'sent',packets:4,packetNames:packets}:
      {status:'dropped',reason:uncertain?'writeUncertain':'staleMotionSample',packets:count,packetNames:packets});
    await Promise.resolve();
    assert.equal(f.state.done,result);
    assert.equal(preview().reason,waiting?'not_synced':null);
    if(waiting){
      f.move(point);
      assert.deepEqual(previewBoat(f.domain,{...goal,z:point.z},f.context,trig).route,[]);
    }else assert.deepEqual(preview().route,[]);
  }
});

test('松桨后仍有驾驶帧，旧位置不能结清行程，原船的周期性差量回包可确认停稳',async t=>{
  for(const kind of ['lost','late','delta','stale']){
    const f=fixture(t,10000),work=f.startSail();
    /** @type {Point} */let previous=start;
    /** @type {Point|null} */let stale=null;
    for(let i=0;i<90;i++){
      const tick=f.capture();
      if(!tick.motionToken){f.notify(tick,null);f.advance();await Promise.resolve();break;}
      const {token,point}=f.driving(tick);
      for(let j=0;j<4;j++)f.commit(token);
      if(!stale){
        f.move(point);
        if(point.z-previous.z>0.01&&point.z-previous.z<0.013)stale=point;
      }
      previous=point;
      f.notify(tick,Promise.resolve({status:'sent',packets:4,packetNames:packets}));
      await Promise.resolve();f.advance();await Promise.resolve();
    }
    assert.ok(stale&&previous.z-stale.z>0.003&&previous.z-stale.z<0.025,JSON.stringify({stale,previous}));
    const count=f.state.writes;
    f.send('entity_velocity',{entityId:30,velocity:{x:0,y:0,z:0}});
    if(kind==='stale')f.move(stale);
    for(let n=0;n<10;n++)await f.cycle(false);
    assert.equal(f.state.done,null,kind);
    if(kind==='late')f.move(previous);
    if(kind==='delta'){
      for(let n=0;n<45;n++)await f.cycle(false);
      assert.equal(f.state.done,null);
      const dZ=Math.round(previous.z*4096)-Math.round(stale.z*4096);
      f.send('rel_entity_move',{entityId:30,dX:0,dY:0,dZ,onGround:false});
    }
    for(let n=0;n<80&&!f.state.done;n++)await f.cycle(false);
    assert.ok(f.state.done);
    const result=await work,missing=kind==='lost'||kind==='stale';
    assert.equal(result.outcome,missing?'unknown':'achieved',kind);
    assert.equal(f.state.writes,count);
    if(missing){
      assert.equal(previewBoat(f.domain,goal,f.context,trig).reason,'not_synced');
      f.move(previous);
      assert.deepEqual(previewBoat(f.domain,goal,f.context,trig).route,[]);
    }
  }
});

test('滑行尾段位移不足三毫米，末包未决时须等本次写入后的原船位置',async t=>{
  for(const count of [4,3]){
    const f=fixture(t),work=f.startSail();
    /** @type {Point} */let prior=start;
    for(let i=0;i<85;i++){
      const tick=f.capture(),{token,point}=f.driving(tick),delta=point.z-prior.z;
      const near=delta>0&&delta<0.003;
      for(let j=0;j<(near?count:4);j++)f.commit(token);
      if(near){
        /** @type {(value:Receipt)=>void} */let complete=()=>assert.fail();
        f.notify(tick,new Promise(resolve=>{complete=resolve;}));f.advance();f.nav.beforeTick();
        assert.equal((await work).outcome,'unknown');
        const preview=()=>previewBoat(f.domain,{...goal,z:prior.z},f.context,trig);
        assert.equal(preview().reason,count===4?'not_synced':null);
        complete({status:'sent',packets:count,packetNames:packets.slice(0,count)});await Promise.resolve();
        f.send('entity_look',{entityId:30,yaw:0,pitch:0,onGround:false});
        assert.equal(preview().reason,count===4?'not_synced':null);
        if(count===4)f.move(point);
        assert.deepEqual(preview().route,[]);
        break;
      }
      f.move(point);prior=point;
      f.notify(tick,Promise.resolve({status:'sent',packets:4,packetNames:packets}));
      await Promise.resolve();f.advance();await Promise.resolve();
    }
    assert.ok(f.state.done);
  }
});

test('中断采样、超过期限和只提交船位没有本船位移均不得报告到站',async t=>{
  const paused=fixture(t),early=paused.startSail();
  paused.clock.advanceTo(paused.clock.nowMonoMs()+200);
  paused.nav.beforeTick();
  assert.equal((await early).outcome,'unmet');
  const late=fixture(t,125),limited=late.startSail();
  await late.cycle();
  late.clock.advanceTo(late.context.deadlineMonoMs);
  late.nav.beforeTick();
  assert.equal((await limited).outcome,'partial');
  const f=fixture(t),work=f.startSail();
  for(let i=0;i<80&&!f.state.done;i++)await f.cycle(false);
  assert.ok(f.state.done);assert.notEqual((await work).outcome,'achieved');
  assert.ok(f.state.writes>0);
  const stale={...goal,z:start.z},count=f.state.writes;
  f.seats([7,88]);f.seats([7]);
  assert.equal(previewBoat(f.domain,stale,f.context,trig).reason,'not_synced');
  const again=f.startSail(stale);
  for(let n=0;n<12;n++)await f.cycle(false);
  assert.equal((await again).outcome,'unmet');assert.equal(f.state.writes,count);
  f.correctBoat();
  assert.deepEqual(previewBoat(f.domain,stale,f.context,trig).route,[]);
  const accepted=f.startSail(stale);
  for(let n=0;n<12;n++)await f.cycle();
  assert.equal((await accepted).outcome,'achieved');
});

test('抵达末段时船位不再变化但原船仍有明确速度，不能将旧位置连续读作停稳',async t=>{
  const f=fixture(t),work=f.startSail();
  for(let i=0;i<65;i++){
    const tick=await f.cycle();
    if(!tick.motionToken)break;
  }
  assert.equal(f.state.done,null);
  f.send('entity_velocity',{entityId:30,velocity:{x:0,y:0,z:800}});
  const fresh=readBoat(f.domain,f.pilot,f.context);
  assert.ok(fresh&&fresh.raw.velocity&&fresh.raw.velocity.z>0.09);
  for(let i=0;i<10&&!f.state.done;i++)await f.cycle();
  f.cancel();
  assert.notEqual((await work).outcome,'achieved');
});
