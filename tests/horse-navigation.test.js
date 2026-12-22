import test from 'node:test';
import assert from 'node:assert/strict';
import { matchesWalkingPreview } from '../src/contracts/walking.js';
import { createHorseNavigation, createCamelNavigation, previewHorse, previewCamel } from '../src/bootstrap/horseNavigation.js';
import { passengerSeat } from '../src/bootstrap/railNavigation.js';
import { readDrivenVehicle, seatHeight, unobstructed } from '../src/bootstrap/vehicleNavigation.js';
import { createContextFactory } from '../src/application/actionContext.js';
import { createControlArbiter } from '../src/scheduler/controlArbiter.js';
import { createEntityClientStore } from '../src/physics/entityClientStore.js';
import { createEntityCollisionQuery } from '../src/physics/entityCollisionQuery.js';
import { createPlayerControlInput } from '../src/physics/playerControlInput.js';
import { createPlayerMotionSamples } from '../src/physics/playerMotionSamples.js';
import { planHorseJumpTravel, planHorseTravel } from '../src/physics/horseTravel.js';
import { createPhysicsContexts } from '../src/physics/physicsContext.js';
import { createPlayerEntity } from '../src/world/playerEntity.js';
import { minecraftBlockRules } from '../src/adapters/minecraft/blockRulesData.js';
import { minecraftBlockMotion } from '../src/adapters/minecraft/blockMotionData.js';
import { horsePath, horsePathCurrent } from '../src/world/horsePath.js';
import { minecraftEntityTypes } from '../src/adapters/minecraft/entityTypeData.js';
import { minecraftEntityMath, minecraftShulkerSupplier } from '../src/adapters/minecraft/entityCollisionData.js';
import { entityNetworkPacketInput } from '../src/adapters/minecraft/entityNetworkPacketInput.js';
import { FakeClock } from './helpers/fakeClock.js';
import { playerLogin } from './helpers/playerIdentity.js';

/** @typedef {Parameters<typeof createHorseNavigation>[0]} Ports */
/** @typedef {import('../src/contracts/walking.js').WalkingTarget} Goal */
/** @typedef {import('../src/contracts/kernel.js').Position} Point */
/** @typedef {import('../src/contracts/entity-client.js').VehicleCorrection} Correction */
/** @typedef {import('../src/contracts/action-result.js').ActionResult} Result */
const origin=Object.freeze({x:4.5,y:64,z:4.5}),seatY=64.84375;
const goal=Object.freeze({...origin,z:7.5,mode:/** @type {const} */('horse')});
const halfWidth=1.396484375/2;
const ground={rules:minecraftBlockRules,motion:minecraftBlockMotion};

/** @param {import('node:test').TestContext} t @param {{speed?:number|null,jumpStrength?:number|null,timeout?:number,type?:number,seatOffset?:number,mode?:'horse'|'camel',saddleMask?:number,riderYaw?:number,riderPitch?:number}} [options] */
function ranch(t,{speed=0.225,jumpStrength=null,timeout=6000,type=53,seatOffset=0.84375,mode='horse',saddleMask=mode==='camel'?4:6,riderYaw=90,riderPitch=12}={}){
  const ridingGoal=Object.freeze({...goal,mode});
  const clock=new FakeClock(50),identity=playerLogin();
  const {scope,entityId:localId}=identity;
  const {entityRevision,...epochs}=scope,binding={...epochs,worldRevision:1};
  /** @type {import('../src/contracts/kernel.js').SessionSnapshot} */
  const session={...scope,executionGeneration:1,state:'ready',gameVersion:'1.21.1',isolated:false,dimensionRef:'minecraft:overworld'};
  const authority={botRef:'rider',permissions:['observe','motion','view']};
  const contexts=createContextFactory({...authority,sessionRef:scope.sessionRef,clock,getSnapshot:()=>session,
    cleanupTimeoutMs:100,advanceExecution:()=>{},settleExecution:async()=>true,isolate:()=>assert.fail()});
  const context=contexts.beginOperation(authority,timeout);
  const player=createPlayerEntity({identityInput:identity,clock,isCurrent:()=>true,onPositionInvalidation:()=>true,onDeath:()=>true});
  player.applyAbilities({sequence:2,flags:0,flyingSpeed:Math.fround(0.05),walkingSpeed:Math.fround(0.1)});
  player.applyHealth({sequence:3,health:20,food:20,saturation:5});
  const physics=createPhysicsContexts({clock,getSession:()=>session,getEntityScope:()=>player.binding});
  const store=createEntityClientStore({binding,clock,types:minecraftEntityTypes,localEntityId:localId,isCurrent:()=>true,
    validateRead:c=>contexts.validate(c).valid||physics.validate(c).valid,math:minecraftEntityMath,shulkerSupplier:minecraftShulkerSupplier});
  const client=store.clientPort??assert.fail();
  let seq=3,revision=1,worldAge=100n;
  const entityId=41;
  /** @param {string} name @param {Record<string,unknown>} params */
  const send=(name,params)=>store.apply(entityNetworkPacketInput(name,params,++seq));
  /** @param {number} id @param {Point} point @param {number} [type] */
  const spawn=(id,point,type=53)=>send('spawn_entity',{entityId:id,type,objectUUID:id===entityId?
    '62369d8f-c8b8-4e4a-9144-24f48fb781bd':'428e7e4a-ed7e-4f23-8f89-fe863360d110',
    ...point,yaw:0,pitch:0,headPitch:0,objectData:0,velocity:{x:0,y:0,z:0}});
  /** @param {number[]} passengers */
  const ride=passengers=>send('set_passengers',{entityId,passengers});
  /** @param {number} mask */
  const saddle=mask=>send('entity_metadata',{entityId,metadata:[{key:17,type:'byte',value:mask}]});
  /** @param {string} key @param {number} value */
  const attribute=(key,value)=>send('entity_update_attributes',{entityId,properties:[{key,value,modifiers:[]}]});
  function mount(){
    spawn(entityId,origin,type);
    send('entity_metadata',{entityId,metadata:[{key:9,type:'float',value:22}]});
    saddle(saddleMask);
    if(speed!==null)attribute('generic.movement_speed',speed);
    if(jumpStrength!==null)attribute('generic.jump_strength',jumpStrength);
    ride([localId]);
  }
  mount();
  const correctRider=(y=origin.y+seatOffset)=>player.applyPosition({...origin,y,yaw:riderYaw,pitch:riderPitch,flags:0,
    sequence:++seq,teleportId:seq}).complete();
  correctRider();
  /** @type {Correction|null} */let correction=null;
  /** @param {Point} [point] */
  function correctHorse(point=origin){
    correction={ride:client.passenger().ride??assert.fail(),sequence:++seq,...point,yaw:0,pitch:0};
  }
  /** @type {Map<string,string|null>} */const terrain=new Map();
  /** @param {number} x @param {number} y @param {number} z @param {string|null} name */
  const put=(x,y,z,name)=>{terrain.set([x,y,z].join(),name);revision++;};
  const bounds={minX:-20,maxX:20,minZ:-20,maxZ:20};
  const stamp=()=>({...scope,reason:null,stateRevision:revision,sampledMonoMs:clock.nowMonoMs()});
  const readDimension=()=>({...stamp(),value:identity.resolvedDimension,
    coverage:{binding,dimensionRef:identity.resolvedDimension.dimensionRef}});
  const collisions=createEntityCollisionQuery({binding,clock,entities:client,localEntityId:localId,world:{readDimension}});
  const domain=/** @type {Parameters<typeof previewHorse>[0]} */(/** @type {unknown} */({
    playerPort:player,
    readWorldAge:()=>({age:worldAge,sequence:seq}),
    worldPort:{readDimension,readBorder:()=>({...stamp(),value:{bounds}}),
      /** @param {Point} position */
      readBlock(position){
        const {x,y,z}=position,key=[x,y,z].join();
        const name=terrain.has(key)?terrain.get(key):y===63?'stone':'air';
        const rule=name&&minecraftBlockRules.stateByName?.(name);
        return {...stamp(),value:rule?{position,rule,stateId:rule.stateId}:null};
      }},
    entityPort:{horseControl:client.horseControl,vehicleCorrection:()=>correction,passenger:client.passenger,
      /** @type {NonNullable<Parameters<typeof previewHorse>[0]['entityPort']['vehicleFrameCurrent']>} */
      vehicleFrameCurrent(ctx,control,expected,clientRevision,worldRevision,stateRevision){
        return ctx===context&&control===client.horseControl()&&correction===expected&&client.isRevisionCurrent(clientRevision)&&
          worldRevision===binding.worldRevision&&stateRevision===revision;
      },
      readClientSnapshot:client.readSnapshot,readSnapshot:store.readSnapshot,
      readCollisions:collisions.query}
  }));
  const seat=passengerSeat(domain);
  const input=createPlayerControlInput({clock,maxInputDurationMs:100,
    validateLease:(lease,ctx,keys)=>arbiter.controlPort.validateLease(lease,ctx,keys)});
  const arbiter=createControlArbiter({clock,getSnapshot:()=>session,validateContext:contexts.validate,writeFrame:input.write,
    maxInputDurationMs:100,cleanupTimeoutMs:100,settleOwner:async()=>({settled:true}),isolate:()=>assert.fail()});
  const motion=createPlayerMotionSamples({clock,getSession:()=>session,getPlayer:player.snapshot,validateRead:physics.validate});
  const baseline=physics.beginFrame(50);
  try{assert.ok(motion.issuerPort.observe(baseline));}finally{physics.finishFrame(baseline);}
  const watch={held:false,writes:0,result:/** @type {Result|null} */(null)};
  /** @type {Parameters<Ports['subscribe']>[0]|null} */let notify=null;
  let serial=0;
  const navigation=mode==='camel'?createCamelNavigation:createHorseNavigation;
  const nav=navigation({ground,getDomain:()=>domain,getSession:()=>session,controls:arbiter.controlPort,
    validate:contexts.validate,own:()=>{watch.held=true;},disown:()=>{watch.held=false;},
    subscribe:callback=>{notify=callback;return ()=>{notify=null;};},motion:motion.inspect,
    revokeVehicle:motion.revokeVehicle,discardExpiredVehicle:motion.discardExpiredVehicle,
    nextRevision:()=>++serial,maxInputDurationMs:100,contributed:input.contributed});
  /** @param {Goal} [target] */
  const preview=(target=ridingGoal)=>mode==='camel'?previewCamel(domain,target,context,ground):previewHorse(domain,target,context,ground);
  /** @param {Goal} [target] */
  function start(target=ridingGoal){
    const work=nav.prepare(target)(context);
    void work.then(result=>{watch.result=result;});
    return work;
  }
  /** @param {Point & {yaw:number,pitch:number}} pose */
  function echo({x,y,z,yaw,pitch}){
    send('entity_teleport',{entityId,x,y,z,yaw:Math.trunc(yaw*256/360),pitch:Math.trunc(pitch*256/360),onGround:true});
  }
  /** @param {boolean} [update] @param {()=>void} [afterLook] @param {boolean} [expire] */
  async function tick(update=true,afterLook,expire=false){
    client.tick();nav.beforeTick();
    const frame=input.read(),drive=nav.read(frame);
    let sent=null;
    if(drive){
      assert.ok(frame?.view&&drive.kind==='horse');
      const ctx=physics.beginFrame(50);
      try{
        assert.ok(motion.issuerPort.observe(ctx));
        const rider=seat(ctx);assert.ok(rider);
        player.physicalPort.update({position:{...rider,...frame.view},velocity:{x:0,y:0,z:0}});
        const token=motion.issuerPort.captureHorse(ctx,drive.step,drive.current,frame.validUntilMonoMs);assert.ok(token);
        const sub=motion.readPort.read(token);assert.ok(sub);
        const packetNames=sub.packets.map(packet=>packet.name),jump=drive.step.jumpPower!==undefined,offset=jump?2:0;
        assert.deepEqual(packetNames,jump?['entity_action','entity_action','look','steer_vehicle','vehicle_move']:
          ['look','steer_vehicle','vehicle_move']);
        if(jump)assert.deepEqual(sub.packets.slice(0,2).map(packet=>packet.name==='entity_action'?packet.params:null),[
          {entityId:localId,actionId:'start_riding_jump',jumpBoost:drive.step.jumpPower},
          {entityId:localId,actionId:'stop_riding_jump',jumpBoost:0}
        ]);
        const look=sub.packets[offset];assert.equal(look.name,'look');
        const {forward,jumpPower:ignored,...pose}=drive.step;
        assert.deepEqual(sub.packets[offset+1].params,{sideways:0,forward:forward*Math.fround(0.98),jump:0});
        assert.deepEqual(sub.packets[offset+2].params,pose);
        const write=()=>motion.readPort.commit(token,()=>{watch.writes++;return {status:'accepted',backpressured:false};});
        if(expire){
          clock.advanceTo(sub.deadlineMonoMs);
          assert.equal(motion.readPort.read(token),null);assert.throws(write);
          notify?.({result:{status:'driving',motionToken:token,inputFrame:frame,reason:null,step:null,jumped:false,
            sprinting:false,sneaking:false,pose:0},sendPromise:Promise.resolve(
            {status:'dropped',reason:'staleMotionSample',packets:0,packetNames})});
          await Promise.resolve();
          return null;
        }
        write();
        if(afterLook){
          afterLook();
          assert.equal(motion.readPort.read(token),null);assert.throws(write);
        }else for(let index=1;index<packetNames.length;index++)write();
        assert.equal(motion.readPort.read(token),null);
        if(update&&!afterLook)echo(drive.step);
        notify?.({result:{status:'driving',motionToken:token,inputFrame:frame,reason:null,step:null,jumped:false,
          sprinting:false,sneaking:false,pose:0},sendPromise:Promise.resolve(afterLook?
            {status:'dropped',reason:'staleMotionSample',packets:1,packetNames}:{status:'sent',packets:packetNames.length,packetNames})});
        const {yaw,pitch}=look.params;
        assert.ok(typeof yaw==='number'&&typeof pitch==='number');
        sent={look:{...look.params,yaw,pitch},step:drive.step};
      }finally{physics.finishFrame(ctx);}
    }
    await Promise.resolve();clock.advanceTo(clock.nowMonoMs()+50);await Promise.resolve();
    return sent;
  }
  t.after(()=>{
    contexts.cancel(context.operationRef,'stopped');
    assert.equal(watch.held,false);assert.equal(notify,null);
    motion.dispose();input.dispose();arbiter.dispose();physics.dispose();contexts.dispose();player.dispose();store.dispose();
    assert.equal(clock.pendingCount,0);
  });
  return {clock,context,domain,watch,preview,nav,start,tick,client,player,send,mount,ride,saddle,attribute,
    correctHorse,correctRider,put,bounds,echo,spawn,localId,setWorldAge:/** @param {bigint} value */value=>{worldAge=value;},
    seat:()=>seat(context),goal:ridingGoal,motion:motion.inspect()};
}

test('五种马科坐骑各用首乘坐高和实测速度，不冒用其他坐骑的校正',async t=>{
  for(const [type,seatOffset,animal] of /** @type {const} */([[53,0.84375,'马'],[25,0.5125,'驴'],[71,0.6125,'骡'],
    [92,0.71875,'骷髅马'],[125,0.71875,'僵尸马']])){
    const f=ranch(t,{type,seatOffset,speed:0.175});
    assert.ok(f.client.horseControl());assert.ok(f.preview().route?.length);
    assert.ok(Math.abs((f.seat()?.y??0)-origin.y-seatOffset)<1e-6);
    const work=f.start();
    for(let i=0;i<100&&!f.watch.result;i++)await f.tick();
    assert.ok(f.watch.result);
    const op=await work;assert.equal(op.outcome,'achieved',animal);
    assert.ok(/** @type {any} */(op.data).message.startsWith('骑'+animal+'行程 · '));
    const far=ranch(t,{type,seatOffset}),failed=await far.start({...goal,z:origin.z+13});
    assert.equal(failed.outcome,'unmet');assert.equal(far.watch.writes,0);
    assert.ok(/** @type {any} */(failed.data).message.startsWith('骑'+animal+'行程 · '));
    const wrong=ranch(t,{type,seatOffset:type===53?0.5125:0.84375});
    assert.equal(wrong.preview().route,null);assert.equal((await wrong.start()).outcome,'unmet');
    assert.equal(wrong.watch.writes,0);
    const missing=ranch(t,{type,seatOffset,speed:null});assert.equal(missing.preview().reason,'not_synced');
    const changed=ranch(t,{type,seatOffset});
    const ride=changed.start();await changed.tick();changed.saddle(2);changed.saddle(6);
    assert.equal(await changed.tick(),null);
    assert.equal((await ride).outcome,'partial');
  }
});

/** @param {ReturnType<typeof ranch>} f @param {number} dx @param {number} dz */
function raisedLane(f,dx,dz){
  for(let i=2;i<=5;i++)for(let side=-1;side<=1;side++)
    f.put(4+dx*i+dz*side,64,4+dz*i+dx*side,'stone');
  return {...goal,x:origin.x+3*dx,y:65,z:origin.z+3*dz};
}

test('迈上一级时只接受原高层蹄位的差量取整贴边，退一档、绝对贴边和提前升高均拒绝',async t=>{
  for(const [dx,dz] of [[0,1],[1,0],[0,-1],[-1,0]])for(const kind of ['edge','behind','absolute','high']){
    const f=ranch(t,{speed:0.8182});
    const target={...raisedLane(f,dx,dz),x:origin.x+dx*2.58,z:origin.z+dz*2.58,distance:0.1};
    const work=f.start(target),first=await f.tick();assert.ok(first);
    const upper=await f.tick(false);assert.ok(upper);
    assert.equal(upper.step.y,65);
    const edge=3284/4096;
    assert.ok(Math.abs(Math.hypot(upper.step.x-origin.x,upper.step.z-origin.z)-edge)<1/8192);
    if(kind==='absolute')f.echo({...upper.step,x:origin.x+dx*edge,z:origin.z+dz*edge});
    else{
      const distance=kind==='behind'?3283:kind==='high'?0:3284;
      f.send('rel_entity_move',{entityId:41,dX:dx*distance,dY:4096,dZ:dz*distance,onGround:true});
    }
    const count=f.watch.writes;
    for(let i=0;i<120&&!f.watch.result;i++)await f.tick();
    assert.ok(f.watch.result);
    const op=await work;
    assert.equal(op.outcome,kind==='edge'?'achieved':'partial',JSON.stringify({dx,dz,kind,op}));
    if(kind!=='edge')assert.equal(f.watch.writes,count);
  }
});

/** @param {ReturnType<typeof ranch>} f @param {number} dx @param {number} dz */
function lowerLane(f,dx,dz){
  for(let i=2;i<=7;i++)for(let side=-1;side<=1;side++){
    const x=4+dx*i+dz*side,z=4+dz*i+dx*side;
    f.put(x,63,z,'air');f.put(x,62,z,'stone');
  }
  return {...goal,x:origin.x+3*dx,y:63,z:origin.z+3*dz,distance:0.2};
}

test('马、驴和骡后缘离开上层才开始下一级，五刻着地并在下层停稳，不能只看水平容差',async t=>{
  for(const [type,seatOffset] of [[53,0.84375],[25,0.5125],[71,0.6125]])
    for(const [dx,dz] of [[0,1],[0,-1],[1,0],[-1,0]]){
      const f=ranch(t,{type,seatOffset,speed:0.2});
      const target={...lowerLane(f,dx,dz),distance:dx?4:0.2};
      const preview=f.preview(target);
      assert.ok(preview.route&&preview.route[0].y===64&&preview.route.at(-1)?.y===63,JSON.stringify({type,dx,dz,preview}));
      assert.ok(preview.route.every(p=>Number.isInteger(p.y)));assert.equal(f.watch.writes,0);
      const work=f.start(target);
      let y=64,vy=-0.08*Math.fround(0.98),distance=0,fall=0,landed=false;
      for(let i=0;i<130&&!f.watch.result;i++){
        const frame=await f.tick(false);
        if(!frame)continue;
        const p=frame.step;
        if(distance-halfWidth>=1.5&&y>63){
          y=Math.max(63,y+vy*0.98);
          vy=(vy*0.98-0.08)*Math.fround(0.98);fall++;
        }
        assert.equal(p.y,y);distance=(p.x-origin.x)*dx+(p.z-origin.z)*dz;
        assert.ok(distance>=0&&distance<4);
        if(y===63)landed=true;
        f.echo(p);
      }
      assert.ok(f.watch.result&&landed);assert.equal(fall,5);
      const result=await work;assert.equal(result.outcome,'achieved',JSON.stringify(result));
      assert.deepEqual(Reflect.get(/** @type {object} */(result.data),'position'),preview.route.at(-1));
    }
});

test('后缘刚离开台沿就消尽水平速度，预览保留最后有支撑的蹄位，允许原地竖直落地',async t=>{
  const f=ranch(t,{speed:0.20926});
  const target={...lowerLane(f,0,1),z:6.6994,distance:0.1};
  const plan=f.preview(target);assert.ok(plan.route?.length);
  const preview={target,mode:target.mode,distance:target.distance,materials:/** @type {never[]} */([]),
    terrainChanges:/** @type {const} */(false),reason:null,route:plan.route};
  assert.ok(matchesWalkingPreview(target,preview),JSON.stringify(preview));
  const top=plan.route.filter(p=>p.y===64).at(-1);assert.ok(top&&top.z-halfWidth<6);
  const work=f.start(target);
  let falling=0,position=0;
  for(let i=0;i<130&&!f.watch.result;i++){
    const frame=await f.tick();if(!frame)continue;
    if(frame.step.y===64)position=frame.step.z;
    else{
      if(frame.step.y>63)falling++;
      assert.equal(frame.step.z,position);
    }
  }
  assert.ok(f.watch.result&&position-halfWidth>6);assert.equal(falling,4);
  assert.equal((await work).outcome,'achieved');
});

test('下一级逐格检查落地和着地前的净空，不横切、不跨空洞、冰面或两级断崖',t=>{
  const f=ranch(t,{speed:0.2}),target=lowerLane(f,0,1);
  const plan=f.preview(target);assert.ok(plan.route?.length);
  for(const [x,y,z,block] of /** @type {const} */([
    [3,62,6,'air'],[5,62,7,'ice'],[4,62,7,'magma_block'],[4,63,7,'oak_slab'],[5,66,6,'stone'],
    [4,66,7,'stone'],[4,63,5,'air'],[4,62,8,null],[4,64,6,'stone']
  ])){
    f.put(x,y,z,block);assert.equal(f.preview(target).route,null,JSON.stringify({x,y,z,block}));
    f.put(x,y,z,y===62||y===63&&z===5?'stone':'air');assert.deepEqual(f.preview(target).route,plan.route);
  }
  for(const wrong of [{x:4.6},{z:6.5},{y:62},{y:63.5}])assert.equal(f.preview({...target,...wrong}).route,null);
  assert.equal(f.watch.writes,0);
});

test('下一级时核对每个空中高度和原落点，差量取整可继续，偏一档或提前落地会停下',async t=>{
  for(const phase of ['delta','shift','land','floor','gravity']){
    const f=ranch(t,{speed:0.2}),target=lowerLane(f,0,1),work=f.start(target);
    let changed=false,count=0,prior=/** @type {Point} */(origin);
    for(let i=0;i<130&&!f.watch.result;i++){
      const frame=await f.tick(false);if(!frame)continue;
      const p=frame.step;
      if(!changed&&p.y<64){
        assert.ok(p.y>63);
        changed=true;count=f.watch.writes;
        if(phase==='delta'||phase==='shift'){
          const at=(/** @type {number} */ n)=>Math.round(n*4096);
          f.send('rel_entity_move',{entityId:41,dX:at(p.x)-at(prior.x),dZ:at(p.z)-at(prior.z),
            dY:at(p.y)-at(prior.y)+Number(phase==='shift'),onGround:false});
        }else{
          f.echo(phase==='land'?{...p,y:63}:p);
          if(phase==='floor')f.put(4,62,7,'air');
          if(phase==='gravity')f.attribute('generic.gravity',0.04);
        }
      }else f.echo(p);
      prior=p;
    }
    assert.ok(changed&&f.watch.result,phase);const result=await work;
    assert.equal(result.outcome,phase==='delta'?'achieved':'partial',JSON.stringify({phase,result}));
    if(phase!=='delta')assert.equal(f.watch.writes,count);
  }
});

/** @param {ReturnType<typeof ranch>} f @param {number} dx @param {number} dz
 * @param {1|-1} grade @param {number} count @param {number} [span] */
function terraces(f,dx,dz,grade,count,span=2){
  for(let i=2;i<=2+(count-1)*span+3;i++)for(let side=-1;side<=1;side++){
    const x=4+dx*i+dz*side,z=4+dz*i+dx*side;
    const level=Math.min(count,1+Math.floor((i-2)/span));
    if(grade<0)f.put(x,63,z,'air');
    f.put(x,63+level*grade,z,'stone');
  }
  const distance=3+(count-1)*span;
  return {...goal,x:origin.x+dx*distance,y:origin.y+grade*count,z:origin.z+dz*distance,distance:0.2};
}

test('两级台面四向上下行在中层滑停，沿用同一骑手与坐骑，预览、发帧和原车回包一致',async t=>{
  for(const grade of /** @type {const} */([1,-1]))for(const [dx,dz] of [[1,0],[-1,0],[0,1],[0,-1]]){
    const f=ranch(t,{speed:0.2,timeout:10000}),target=terraces(f,dx,dz,grade,2);
    const plan=f.preview(target);assert.ok(plan.route,JSON.stringify({grade,dx,dz,plan}));
    const preview={target,mode:target.mode,distance:target.distance,terrainChanges:/** @type {const} */(false),
      materials:/** @type {never[]} */([]),reason:null,route:plan.route};
    assert.ok(matchesWalkingPreview(target,preview),JSON.stringify(preview));
    assert.deepEqual([...new Set(plan.route.map(p=>p.y))],[64,64+grade,64+2*grade]);
    assert.equal(f.watch.writes,0);
    const work=f.start(target);
    let prior=/** @type {Point} */(origin),paused=false,falls=0;
    for(let i=0;i<150&&!f.watch.result;i++){
      const frame=await f.tick();if(!frame)continue;
      const p=frame.step;
      assert.ok((p.y-prior.y)*grade>=0&&Math.abs(p.y-prior.y)<=1);
      if(p.y===64+grade&&prior.y===p.y&&p.x===prior.x&&p.z===prior.z){
        const d=(p.x-origin.x)*dx+(p.z-origin.z)*dz;
        assert.ok(d-halfWidth>=1.5&&d+halfWidth<=3.5,String(d));paused=true;
      }
      if(p.y<prior.y)falls++;
      prior=p;
    }
    assert.ok(f.watch.result&&paused);
    assert.equal(falls,grade<0?10:0);
    assert.equal((await work).outcome,'achieved');
    assert.ok(f.watch.writes>0&&f.watch.writes<=3*120);
    assert.deepEqual({x:prior.x,y:prior.y,z:prior.z},plan.route.at(-1));
  }
});

test('连续三级共用距离、刻数和净空，中间台面过窄、断裂及斜向跨层都不出发',t=>{
  for(const grade of /** @type {const} */([1,-1])){
    const f=ranch(t,{speed:0.2}),target=terraces(f,0,1,grade,3);
    const plan=f.preview(target);
    assert.ok(plan.route?.length,JSON.stringify({grade,plan}));
    assert.deepEqual([...new Set(plan.route.map(p=>p.y))],[64,64+grade,64+grade*2,64+grade*3]);
    f.put(5,63+grade,7,'air');assert.equal(f.preview(target).route,null);
    f.put(5,63+grade,7,'stone');assert.deepEqual(f.preview(target).route,plan.route);
    f.put(3,64+grade*2+2,8,'stone');assert.equal(f.preview(target).route,null);
    f.put(3,64+grade*2+2,8,'air');
    assert.equal(f.preview({...target,x:target.x+0.01}).route,null);
    assert.equal(f.preview({...target,z:origin.z+12.2}).route,null);
    const narrow=ranch(t,{speed:0.2});
    assert.equal(narrow.preview(terraces(narrow,0,1,grade,2,1)).route,null);
    const slow=ranch(t,{speed:0.025});
    assert.ok(slow.preview(terraces(slow,0,1,grade,1)).route?.length);
    assert.equal(slow.preview(terraces(slow,0,1,grade,3)).route,null);
    assert.equal(f.watch.writes,0);
  }
});

test('逐级骑行按每段蹄位核对马身和骑手，远离台沿的低层上方可以有实体',async t=>{
  for(const grade of /** @type {const} */([1,-1]))for(const high of [false,true]){
    const f=ranch(t,{speed:0.2,timeout:10000}),target=terraces(f,0,1,grade,2);
    const upper=grade===1?target:origin,lower=grade===1?origin:target;
    const point=high?upper:lower;
    const z=point.z+(point===origin?-0.75:0.75),y=upper.y+2;
    if(!high)f.put(4,y-1,Math.floor(z),'stone');
    const route=f.preview(target).route;assert.ok(route);
    f.spawn(42,{x:point.x,y,z});
    if(high){
      assert.equal(f.preview(target).route,null);
      assert.equal(f.watch.writes,0);
    }else{
      assert.deepEqual(f.preview(target).route,route);
      const work=f.start(target);
      for(let i=0;i<150&&!f.watch.result;i++)await f.tick();
      assert.ok(f.watch.result);
      assert.equal((await work).outcome,'achieved');
    }
  }
});

/** 先顺着第一条直道到达中间平台，再转直角通过第二级。
 * @param {ReturnType<typeof ranch>} f @param {'x'|'z'} axis @param {number} a @param {number} b
 * @param {1|-1} grade @param {number} [span] */
function landingBend(f,axis,a,b,grade,span=3){
  /** @param {number} u @param {number} v */
  const at=(u,v)=>axis==='x'?{x:4+a*u,z:4+b*v}:{x:4+b*v,z:4+a*u};
  for(let u=2;u<=span+1;u++)for(let v=-1;v<=span+1;v++){
    const {x,z}=at(u,v);
    if(u<span-1&&v>1)continue;
    if(grade<0)f.put(x,63,z,'air');
    f.put(x,63+grade,z,'stone');
    if(v>=2){
      if(grade<0)f.put(x,63+grade,z,'air');
      f.put(x,63+2*grade,z,'stone');
    }
  }
  const end=at(span,span);
  return {at,target:{...goal,x:end.x+0.5,y:64+grade*2,z:end.z+0.5,distance:0.2}};
}

/** 转角台面高一格或低一格。折回时，两条平行直道之间留空，不能抄近路。
 * @param {ReturnType<typeof ranch>} f @param {'x'|'z'} axis @param {number} a @param {number} b
 * @param {number} grade @param {boolean} folded */
function rollingBend(f,axis,a,b,grade,folded){
  /** @param {number} u @param {number} v */
  const at=(u,v)=>axis==='x'?{x:4+a*u,z:4+b*v}:{x:4+b*v,z:4+a*u};
  for(let u=-2;u<=5;u++)for(let v=-2;v<=6;v++){
    const {x,z}=at(u,v);
    const layer=u>=-1&&u<=4&&Math.abs(v)<=1?(u<2?0:grade):
      u>=2&&u<=4&&v>=2&&v<=(folded?5:4)?0:
      folded&&Math.abs(u)<=1&&v>=3&&v<=5?grade:null;
    if(layer===null||layer<0)f.put(x,63,z,'air');
    if(layer)f.put(x,63+layer,z,'stone');
  }
  const end=at(folded?0:3,folded?4:3);
  return {at,target:{...goal,x:end.x+0.5,z:end.z+0.5,y:folded?64+grade:64,distance:0.2}};
}

test('比较其他转向候选期间地形、实体占位或原坐骑校正已变，不能返回旧直坡',t=>{
  for(const change of ['terrain','entity','correction']){
    const f=ranch(t,{speed:0.2}),target={...goal,y:65};
    for(let x=3;x<=5;x++)for(let z=6;z<=8;z++)f.put(x,64,z,'stone');
    const plan=f.preview(target);assert.ok(plan.route?.length);
    const {readBlock}=f.domain.worldPort;
    let changed=false;
    Object.assign(f.domain.worldPort,{
      /** @type {typeof readBlock} */
      readBlock(p,context){
        if(!changed&&p.x===2&&p.z===4){
          changed=true;
          if(change==='terrain')f.put(4,64,7,'air');
          if(change==='entity')f.spawn(42,{x:4.5,y:65,z:7});
          if(change==='correction')f.correctHorse();
        }
        return readBlock(p,context);
      }
    });
    const next=f.preview(target);
    assert.equal(changed,true);assert.equal(next.route,null,change);
    if(change==='terrain'){f.put(4,64,7,'stone');assert.deepEqual(f.preview(target),plan);}
    if(change==='entity')assert.equal(f.preview(target).route,null);
    if(change==='correction')assert.deepEqual(f.preview(target),plan);
    assert.equal(f.watch.writes,0);
  }
});

test('起伏坡道在高台或低台转弯，折回时两次转向都要等到完整滑停',async t=>{
  for(const folded of [false,true])for(const grade of [1,-1])for(const axis of /** @type {const} */(['x','z']))
    for(const [a,b] of [[-1,1],[1,1],[-1,-1],[1,-1]]){
      const f=ranch(t,{speed:0.2,timeout:12000}),{target}=rollingBend(f,axis,a,b,grade,folded);
      const {route}=f.preview(target),details=JSON.stringify({axis,a,b,grade,folded,target,route});
      assert.ok(route?.length,details);
      assert.ok(matchesWalkingPreview(target,{target,route,mode:'horse',distance:target.distance,
        terrainChanges:false,materials:[],reason:null}),details);
      assert.deepEqual(route[0],origin);assert.equal(f.watch.writes,0);
      const work=f.start(target);
      let previous=/** @type {Point} */(origin),along=axis,paused=false,turns=0,up=0,down=0;
      for(let i=0;i<140&&!f.watch.result;i++){
        const frame=await f.tick();if(!frame)continue;
        const p=frame.step,dx=p.x-previous.x,dz=p.z-previous.z;
        if(dx||dz){
          assert.ok(!dx||!dz);
          const next=dx?'x':'z';
          if(next!==along){
            assert.ok(paused&&Number.isInteger(previous.y));
            assert.equal(previous.y,turns?64:64+grade);
            assert.ok(route.some(r=>r.x===previous.x&&r.y===previous.y&&r.z===previous.z));
            turns++;along=next;
          }
          assert.ok((p[along]-previous[along])*(turns===0?a:turns===1?b:-a)>0);
        }
        if(p.y>previous.y)up++;
        if(p.y<previous.y)down++;
        paused=!dx&&!dz&&p.y===previous.y;
        previous=p;
      }
      assert.ok(f.watch.result);assert.equal((await work).outcome,'achieved');
      assert.equal(turns,folded?2:1);assert.equal(up,folded&&grade>0?2:1);
      assert.equal(down,folded&&grade<0?10:5);assert.ok(f.watch.writes<=360);
      assert.deepEqual(route.at(-1),{x:previous.x,y:previous.y,z:previous.z});
    }
});

test('转角、起终点都同高时，仍逐轴经过高台和沟底，保留三个实际停点',async t=>{
  for(const grade of [-1,1]){
    const f=ranch(t,{speed:0.2,timeout:12000}),target={...goal,x:9.5,z:9.5,distance:0.2};
    for(let x=2;x<=11;x++)for(let z=2;z<=11;z++){
      if(x<3||x>10||z<3||z>10||x<8&&z>5){f.put(x,63,z,'air');continue;}
      const step=x===6||x===7?grade:z===6||z===7?-grade:0;
      if(step<0)f.put(x,63,z,'air');
      if(step)f.put(x,63+step,z,'stone');
    }
    const {route}=f.preview(target);assert.ok(route?.length,JSON.stringify({grade,route}));
    const preview={target,mode:target.mode,distance:target.distance,route,terrainChanges:/** @type {const} */(false),
      reason:null,materials:/** @type {never[]} */([])};
    assert.ok(matchesWalkingPreview(target,preview),JSON.stringify(route));
    const work=f.start(target),stops=[[7,64+grade,4.5],[9.5,64,4.5],[9.5,64-grade,7]];
    let prior=/** @type {Point} */(origin),index=0;
    for(let i=0;i<145&&!f.watch.result;i++){
      const p=(await f.tick())?.step;if(!p)continue;
      const next=stops[index];
      if(next&&next[1]===p.y&&prior.x===p.x&&prior.y===p.y&&prior.z===p.z&&
        Math.hypot(p.x-next[0],p.z-next[2])<=0.2){
        assert.ok(route.some(q=>p.x===q.x&&p.y===q.y&&p.z===q.z));
        index++;
      }
      prior=p;
    }
    assert.ok(f.watch.result);assert.equal((await work).outcome,'achieved');
    assert.equal(index,3);assert.ok(f.watch.writes>0&&f.watch.writes<=360);
  }
});

test('起伏坡道转角缺支撑、低顶或中途断路时不能绕过停步和父期限',async t=>{
  for(const folded of [false,true])for(const grade of [1,-1])for(const phase of ['before','during','deadline']){
    const f=ranch(t,{speed:0.2,timeout:phase==='deadline'?1100:12000});
    const {at,target}=rollingBend(f,'z',-1,1,grade,folded),corner=at(3,1),roof=at(folded?0:3,folded?4:3);
    const plan=f.preview(target);assert.ok(plan.route?.length);
    if(folded&&phase==='before'){
      // 外角缺一格仍可把中段内移到格边，内侧缺角则所有候选都失去支撑。
      const outer=at(4,1);
      f.put(outer.x,63+grade,outer.z,'air');
      const inner=f.preview(target).route;assert.ok(inner?.length);
      assert.ok(inner.every(p=>p.z-halfWidth>=outer.z+1));
      f.put(outer.x,63+grade,outer.z,'stone');
    }
    f.put(corner.x,63+grade,corner.z,'air');assert.equal(f.preview(target).route,null);
    f.put(corner.x,63+grade,corner.z,'stone');assert.deepEqual(f.preview(target),plan);
    const close=()=>f.put(roof.x,target.y+2,roof.z,'stone');
    if(phase==='before'){close();assert.equal(f.preview(target).route,null);}
    const work=f.start(target);
    if(phase==='during'){for(let i=0;i<4;i++)assert.ok(await f.tick());close();}
    const writes=f.watch.writes;
    for(let i=0;i<5&&!f.watch.result;i++)await f.tick();
    assert.ok(f.watch.result);assert.equal((await work).outcome,phase==='during'?'partial':'unmet');
    assert.equal(f.watch.writes,writes);
    if(phase!=='during')assert.equal(writes,0);
  }
});

test('跨层骑行在完整中间台面转直角，两边各走一级，换向前两轴余速都须归零',async t=>{
  for(const axis of /** @type {const} */(['x','z']))for(const a of [-1,1])for(const b of [-1,1])
    for(const grade of /** @type {const} */([1,-1])){
      const f=ranch(t,{speed:0.2,timeout:10000}),{target}=landingBend(f,axis,a,b,grade);
      const other=axis==='x'?'z':'x',plan=f.preview(target);
      assert.ok(plan.route?.length,JSON.stringify({axis,a,b,grade,plan}));
      const route=plan.route;
      assert.deepEqual(route[0],origin);
      const preview={target,mode:target.mode,distance:target.distance,terrainChanges:/** @type {const} */(false),
        materials:/** @type {never[]} */([]),reason:null,route};
      assert.ok(matchesWalkingPreview(target,preview),JSON.stringify(preview));
      const last=route.at(-1);assert.ok(last);
      const pivot=route.find(p=>p.y===64+grade&&p[other]===origin[other]&&p[axis]===last[axis]);
      assert.ok(pivot,JSON.stringify(route));
      const work=f.start(target);
      let previous=/** @type {Point} */(origin),still=false,turned=false;
      for(let i=0;i<150&&!f.watch.result;i++){
        const frame=await f.tick();if(!frame)continue;
        const p=frame.step;
        if(p.y===pivot.y&&p.x===pivot.x&&p.z===pivot.z&&p.x===previous.x&&p.z===previous.z)still=true;
        if(p[other]!==origin[other]){assert.ok(still);turned=true;}
        if(turned)assert.equal(p[axis],pivot[axis]);
        assert.ok((p[axis]-previous[axis])*a>=0&&(p[other]-previous[other])*b>=0);
        assert.ok((p.y-previous.y)*grade>=0);
        previous=p;
      }
      assert.ok(f.watch.result&&turned);
      assert.equal((await work).outcome,'achieved');
      assert.deepEqual({x:previous.x,y:previous.y,z:previous.z},last);
      assert.ok(f.watch.writes>0&&f.watch.writes<=360);
    }
});

test('转向前后可各跨两级，首选坡道有低顶时改走另一侧，两侧封堵才拒绝',async t=>{
  for(const grade of [-1,1]){
    const f=ranch(t,{speed:0.2,timeout:12000}),target={...goal,x:9.5,z:9.5,y:64+4*grade,distance:0.2};
    for(let x=3;x<=10;x++)for(let z=3;z<=10;z++){
      const n=Number(x>=6)+Number(x>=8)+Number(z>=6)+Number(z>=8);
      if(!n)continue;
      if(grade<0)f.put(x,63,z,'air');
      f.put(x,63+n*grade,z,'stone');
    }
    const route=()=>{
      const plan=f.preview(target);
      assert.ok(plan.route?.length,JSON.stringify({grade,plan}));
      assert.ok(matchesWalkingPreview(target,{target,mode:target.mode,distance:target.distance,terrainChanges:false,
        materials:[],reason:null,route:plan.route}));
      assert.deepEqual([...new Set(plan.route.map(p=>p.y))],[0,1,2,3,4].map(i=>64+i*grade));
      return plan.route;
    };
    const corner=(/** @type {Point} */ p)=>p.y===64+2*grade;
    // 封住中间的横穿平台，先只比较两个单转角方案。
    const roof=66+grade*2;
    f.put(7,roof,7,'stone');
    const a=route(),first=a.find(corner);assert.ok(first);
    for(const distance of [0.1,0.2]){
      const plan=f.preview({...target,distance}),end=plan.route?.at(-1);
      assert.ok(end&&Math.hypot(end.x-target.x,end.z-target.z)<=distance,JSON.stringify({distance,end}));
      assert.equal(end.y,target.y);
    }
    const alongX=first.x>first.z;
    const close=(/** @type {boolean} */ x,block='stone')=>f.put(x?9:4,roof,x?4:9,block);
    close(alongX);
    const b=route(),second=b.find(corner);assert.ok(second);
    assert.equal(second.x>second.z,!alongX,JSON.stringify({grade,first,b}));
    close(!alongX);assert.equal(f.preview(target).route,null);
    f.put(7,roof,7,'air');
    const across=route();
    assert.ok(across.some(p=>corner(p)&&p.x>6&&p.x<8&&p.z>6&&p.z<8));
    f.put(7,roof,7,'stone');assert.equal(f.preview(target).route,null);
    close(!alongX,'air');assert.deepEqual(route(),b);
    assert.equal(f.watch.writes,0);
    const work=f.start(target);
    for(let i=0;i<150&&!f.watch.result;i++)await f.tick();
    assert.ok(f.watch.result);assert.equal((await work).outcome,'achieved');
  }
});

/** @param {ReturnType<typeof ranch>} f @param {number} dx @param {number} dz
 * @param {number} height @param {number} [depth] */
function crossing(f,dx,dz,height,depth=2){
  for(let along=2;along<2+depth;along++)for(let across=-4;across<=4;across++){
    const x=4+along*dx+across*dz,z=4+along*dz+across*dx;
    if(height<0)f.put(x,63,z,'air');
    f.put(x,63+height,z,'stone');
  }
  return {...goal,x:origin.x+dx*(depth+3),z:origin.z+dz*(depth+3),distance:0.2};
}

test('起终点同高时可直穿一格高台或一格浅沟，在中间完整滑停后再回原高度',async t=>{
  for(const grade of [1,-1])for(const [dx,dz] of [[1,0],[-1,0],[0,1],[0,-1]])for(const depth of [2,3]){
    const f=ranch(t,{speed:0.2,timeout:11000}),target=crossing(f,dx,dz,grade,depth);
    const {route}=f.preview(target);assert.ok(route?.length,JSON.stringify({grade,dx,dz,depth}));
    assert.deepEqual(route[0],origin);
    assert.ok(matchesWalkingPreview(target,{target,mode:target.mode,distance:target.distance,terrainChanges:false,
      materials:[],reason:null,route}),JSON.stringify(route));
    const along=(/** @type {Point} */ p)=>(p.x-origin.x)*dx+(p.z-origin.z)*dz;
    const middle=route.find(p=>p.y===64+grade&&along(p)-halfWidth>=1.5&&along(p)+halfWidth<=1.5+depth);
    assert.ok(middle);assert.equal(route.at(-1)?.y,64);assert.equal(f.watch.writes,0);
    const work=f.start(target);
    let prior=/** @type {Point} */(origin),paused=false,rises=0,falls=0;
    for(let i=0;i<135&&!f.watch.result;i++){
      const frame=await f.tick();if(!frame)continue;
      const p=frame.step;
      assert.ok(along(p)>=along(prior));
      assert.ok(Math.abs((p.x-origin.x)*dz-(p.z-origin.z)*dx)<0.00001);
      if(p.y>prior.y)rises++;
      if(p.y<prior.y)falls++;
      if(p.y===64+grade&&p.y===prior.y&&along(p)===along(prior)&&
        along(p)-halfWidth>=1.5&&along(p)+halfWidth<=1.5+depth)paused=true;
      prior=p;
    }
    assert.ok(f.watch.result&&paused,JSON.stringify({grade,dx,dz,depth,prior,result:f.watch.result}));
    assert.equal((await work).outcome,'achieved');assert.equal(rises,1);assert.equal(falls,5);
    assert.equal(prior.y,64);assert.ok(Math.abs(along(prior)-depth-3)<=target.distance);
  }
});

/** @param {ReturnType<typeof ranch>} f @param {number} dx @param {number} dz @param {number[]} levels */
function slopes(f,dx,dz,levels){
  for(const [i,offset] of levels.entries()){
    const last=i===levels.length-1,level=63+offset;
    for(let j=0;j<(last?3:2);j++)for(let across=-4;across<=4;across++){
      const along=2+i*2+j,x=4+dx*along+dz*across,z=4+dz*along+dx*across;
      for(let y=level+1;y<=63;y++)f.put(x,y,z,'air');
      for(let y=Math.min(level,63);y<=level;y++)f.put(x,y,z,'stone');
    }
  }
  const distance=2*levels.length+1;
  return {...goal,x:origin.x+dx*distance,y:64+levels[levels.length-1],z:origin.z+dz*distance,distance:0.2};
}

test('同轴起伏坡道逐格核对升降和每处完整落脚，起终点允许不同高度',async t=>{
  for(const profile of [[1,2,1],[1,0,-1],[1,0,1],[1,2,1,0],[1,0,-1,0],[1,0,1,0]])for(const sign of [-1,1]){
    const levels=profile.map(y=>y===0?0:y*sign);
    for(const [dx,dz] of [[0,1],[0,-1],[1,0],[-1,0]]){
      const f=ranch(t,{timeout:12000,speed:0.2}),target=slopes(f,dx,dz,levels);
      const {route}=f.preview(target);
      assert.ok(route?.length,JSON.stringify({levels,dx,dz}));assert.deepEqual(route[0],origin);
      assert.ok(matchesWalkingPreview(target,{target,mode:'horse',distance:target.distance,terrainChanges:false,
        materials:[],reason:null,route}),JSON.stringify(route));
      const work=f.start(target);
      const heights=[0],stops=new Set();
      let prior=/** @type {Point} */(origin),rises=0,falls=0;
      for(let i=0;i<143&&!f.watch.result;i++){
        const frame=await f.tick();if(!frame)continue;
        const p=frame.step,along=(p.x-origin.x)*dx+(p.z-origin.z)*dz;
        assert.ok((p.x-prior.x)*dx+(p.z-prior.z)*dz>=0);
        if(p.y>prior.y)rises++;
        if(p.y<prior.y)falls++;
        if(Number.isInteger(p.y)&&p.y-64!==heights.at(-1))heights.push(p.y-64);
        if(p.x===prior.x&&p.z===prior.z&&p.y===prior.y)for(let j=0;j<levels.length-1;j++){
          if(along-halfWidth<1.5+2*j||along+halfWidth>3.5+2*j)continue;
          assert.equal(p.y,64+levels[j]);assert.ok(route.some(q=>q.x===p.x&&q.y===p.y&&q.z===p.z));
          stops.add(j);
        }
        prior=p;
      }
      assert.ok(f.watch.result);assert.equal((await work).outcome,'achieved');
      assert.deepEqual(heights,[0,...levels]);assert.equal(stops.size,levels.length-1);
      assert.equal(rises,levels.filter((v,i)=>v>heights[i]).length);
      assert.equal(falls,(levels.length-rises)*5);
      assert.ok(f.watch.writes<=360);
    }
  }
});

test('起伏路线共用总路程，未进入的低处或高处失去支撑时不继续行进',async t=>{
  for(const sign of [1,-1]){
    const f=ranch(t,{timeout:12000,speed:0.2}),target=slopes(f,0,1,[sign,sign*2,sign]);
    const plan=f.preview(target);assert.ok(plan.route?.length);
    f.put(4,66+sign*2,8,'stone');assert.equal(f.preview(target).route,null);
    f.put(4,66+sign*2,8,'air');assert.deepEqual(f.preview(target),plan);
    const work=f.start(target);await f.tick();const sent=f.watch.writes;assert.ok(sent>0);
    f.put(5,63+sign,11,'air');
    for(let i=0;i<3&&!f.watch.result;i++)await f.tick();
    assert.ok(f.watch.result);assert.equal((await work).outcome,'partial');assert.equal(f.watch.writes,sent);
    const far=ranch(t,{timeout:12000,speed:0.2});
    assert.equal(far.preview(slopes(far,0,1,[sign,0,sign,0,sign,0])).route,null);
  }
});

test('同高横穿只在中段抬升骑手净空，出发前和途中均检查高台上方实体',async t=>{
  for(const y of [67,68]){
    const f=ranch(t,{speed:0.2,timeout:11000}),target=crossing(f,0,1,1);
    const route=f.preview(target).route;assert.ok(route);
    f.spawn(42,{x:4.5,y,z:7});
    assert.deepEqual(f.preview(target).route,y===67?null:route);
    assert.equal(f.watch.writes,0);
  }
  const f=ranch(t,{speed:0.2,timeout:11000}),target=crossing(f,0,1,1);
  const work=f.start(target);
  for(let i=0;i<4&&!f.watch.writes;i++)await f.tick();
  const sent=f.watch.writes;assert.ok(sent>0);
  f.spawn(42,{x:4.5,y:67,z:7});
  for(let i=0;i<3&&!f.watch.result;i++)await f.tick();
  assert.ok(f.watch.result);assert.equal((await work).outcome,'partial');
  assert.equal(f.watch.writes,sent);
});

test('同高横穿不能借用窄台、低顶、悬空的边缘或另一份时间预算',async t=>{
  for(const grade of [1,-1]){
    const narrow=ranch(t,{speed:0.2});
    assert.equal(narrow.preview(crossing(narrow,0,1,grade,1)).route,null);
    const f=ranch(t,{speed:0.2,timeout:1700}),target=crossing(f,0,1,grade);
    const open=f.preview(target);assert.ok(open.route?.length);
    f.put(5,66+grade,7,'stone');assert.equal(f.preview(target).route,null);f.put(5,66+grade,7,'air');
    f.put(5,63+grade,6,'air');assert.equal(f.preview(target).route,null);f.put(5,63+grade,6,'stone');
    assert.deepEqual(f.preview(target),open);
    const here={...target,distance:6};
    assert.deepEqual(f.preview(here).route,[]);
    assert.equal(matchesWalkingPreview(here,{target:here,mode:here.mode,distance:6,terrainChanges:false,
      materials:[],reason:null,route:open.route}),false);
    const work=f.start(target);
    for(let i=0;i<3&&!f.watch.result;i++)await f.tick();
    assert.ok(f.watch.result);assert.equal((await work).outcome,'unmet');
    assert.equal(f.watch.writes,0);
  }
});

/** 两段平行坡道由一段垂直坡道相接，终点可在起点同一排或更远的一排。
 * @param {ReturnType<typeof ranch>} f @param {boolean} reverse @param {number} grade
 * @param {number} dx @param {number} dz @param {boolean} swap */
function doubleTurn(f,reverse,grade,dx,dz,swap){
  /** @param {number} u @param {number} v */
  const at=(u,v)=>({x:4+dx*(swap?v:u),z:4+dz*(swap?u:v)});
  for(let u=-1;u<=4;u++)for(let v=-1;v<=(reverse?4:7);v++){
    const {x,z}=at(u,v);
    const n=u<2?Number(v>=2):reverse?(v>=2?2:3):v>=5?3:v>=2?2:0;
    if(n&&grade<0){f.put(x,63,z,'air');f.put(x,63-n,z,'stone');}
    if(grade>0)for(let i=1;i<=n;i++)f.put(x,63+i,z,'stone');
  }
  const end=at(3,reverse?0:6);
  return {at,target:{...goal,x:end.x+0.5,y:64+grade*3,z:end.z+0.5,distance:0.2}};
}

test('连续三个整级可在两个中层平台转直角，折回和错开的坡道均逐段滑停',async t=>{
  for(const reverse of [false,true])for(const grade of [-1,1])for(const [dx,dz] of [[1,1],[-1,-1],[1,-1],[-1,1]]){
    const swap=dx!==dz,axis=swap?'x':'z',side=swap?'z':'x';
    const f=ranch(t,{speed:0.2,timeout:12000}),{target}=doubleTurn(f,reverse,grade,dx,dz,swap);
    const {route}=f.preview(target),details={reverse,grade,dx,dz,route};
    assert.ok(route?.length,JSON.stringify(details));
    assert.ok(matchesWalkingPreview(target,{target,mode:target.mode,distance:target.distance,terrainChanges:false,
      materials:[],reason:null,route}),JSON.stringify(details));
    assert.deepEqual(route[0],origin);
    const turns=route.filter((p,i)=>i>0&&i<route.length-1&&
      (p.x===route[i-1].x&&p.z===route[i+1].z||p.z===route[i-1].z&&p.x===route[i+1].x));
    assert.deepEqual(turns.map(p=>p.y),[64+grade,64+2*grade],JSON.stringify(details));
    assert.equal(turns[0][axis],turns[1][axis]);assert.equal(turns[0][side],origin[side]);
    assert.equal(turns[1][side],route.at(-1)?.[side]);
    assert.equal(f.watch.writes,0);
    const work=f.start(target);
    let last=/** @type {Point} */(origin),length=0,next=0;
    for(let i=0;i<150&&!f.watch.result;i++){
      const frame=await f.tick();if(!frame)continue;
      const p=frame.step,dx=p.x-last.x,dz=p.z-last.z;
      length+=Math.hypot(dx,dz);
      assert.ok((p.y-last.y)*grade>=0);
      if(next<2&&p.x===turns[next].x&&p.z===turns[next].z&&p.y===turns[next].y&&!dx&&!dz)next++;
      if(dx||dz)assert.equal(p[next===1?axis:side],last[next===1?axis:side]);
      last=p;
    }
    assert.ok(f.watch.result);assert.equal((await work).outcome,'achieved');
    assert.equal(next,2);assert.ok(length<=12&&f.watch.writes<=360);
    assert.deepEqual({x:last.x,y:last.y,z:last.z},route.at(-1));
  }
});

test('折返只裁去原坐骑已经确认驶离的格子，未确认的前缀、当前马身和后续路线仍要复核',async t=>{
  for(const phase of ['start','behind','border','unconfirmed','current','ahead','boundary']){
    const f=ranch(t,{speed:0.2,timeout:12000}),{target}=doubleTurn(f,true,1,1,1,false);
    const work=f.start(target);
    let p=/** @type {Point} */(origin);
    for(let i=0;i<45&&!f.watch.result;i++){
      const frame=await f.tick(phase!=='unconfirmed');if(!frame)continue;
      p=frame.step;
      if(p.y===66&&p.x>6.8)break;
    }
    assert.ok(p.y===66&&p.x>6.8,JSON.stringify({phase,p}));
    const sent=f.watch.writes;
    if(phase==='start'||phase==='unconfirmed')f.put(4,64,4,'stone');
    if(phase==='behind')f.put(4,65,Math.floor(p.z),'stone');
    if(phase==='current')f.put(7,66,Math.floor(p.z),'stone');
    if(phase==='ahead')f.put(7,67,4,'stone');
    if(phase==='border'||phase==='boundary')f.bounds.minX=phase==='border'?5.9:p.x-halfWidth+0.001;
    for(let i=0;i<125&&!f.watch.result;i++)await f.tick();
    assert.ok(f.watch.result);
    const ok=['start','behind','border'].includes(phase),result=await work;
    assert.equal(result.outcome,ok?'achieved':'partial',JSON.stringify({phase,result}));
    assert.equal(/** @type {any} */(result.data).arrived,ok);
    if(!ok)assert.equal(f.watch.writes,sent);
  }
});

test('折返不穿近路，后段平台被封或期限不足都不能拿前段抵达充数',async t=>{
  for(const change of ['blocked','during','deadline']){
    const f=ranch(t,{speed:0.2,timeout:change==='deadline'?2300:12000});
    const {at,target}=doubleTurn(f,true,1,1,1,false);
    const close=()=>{for(let v=2;v<=4;v++){
      const {x,z}=at(3,v);f.put(x,68,z,'stone');
    }};
    if(change==='blocked'){close();assert.equal(f.preview(target).route,null);}
    else assert.ok(f.preview(target).route?.length);
    const work=f.start(target);
    if(change==='during'){for(let i=0;i<4;i++)assert.ok(await f.tick());close();}
    const writes=f.watch.writes;
    for(let i=0;i<5&&!f.watch.result;i++)await f.tick();
    assert.ok(f.watch.result);
    const op=await work;
    assert.equal(op.outcome,change==='during'?'partial':'unmet');
    assert.equal(f.watch.writes,writes);
    assert.equal(/** @type {any} */(op.data).arrived,false);
  }
});

test('中间平台缺一角、第二条坡道上方受阻或路程用尽时拒绝跨层转弯，途中改动立即停步',async t=>{
  for(const grade of /** @type {const} */([1,-1])){
    const f=ranch(t,{speed:0.2,timeout:10000}),{target,at}=landingBend(f,'z',1,1,grade);
    const plan=f.preview(target);assert.ok(plan.route?.length);
    const {x,z}=at(4,1);
    f.put(x,63+grade,z,'air');assert.equal(f.preview(target).route,null);
    f.put(x,63+grade,z,'stone');assert.deepEqual(f.preview(target),plan);
    const far=ranch(t,{speed:0.2});
    assert.equal(far.preview(landingBend(far,'z',1,1,grade,7).target).route,null);
    const work=f.start(target);
    for(let i=0;i<3;i++)assert.ok(await f.tick());
    const sent=f.watch.writes;
    const roof=at(3,3);
    f.put(roof.x,target.y+2,roof.z,'stone');
    for(let i=0;i<4&&!f.watch.result;i++)await f.tick();
    assert.ok(f.watch.result);assert.equal((await work).outcome,'partial');
    assert.equal(f.watch.writes,sent);
  }
});

test('经过首级前重新核对后续台面，低顶、失去支撑或载具换代会停下，旁侧改动不误停',async t=>{
  for(const change of ['ceiling','support','seat','near']){
    const f=ranch(t,{speed:0.2,timeout:10000}),target=terraces(f,0,1,1,2),work=f.start(target);
    for(let i=0;i<3;i++)assert.ok(await f.tick());
    const sent=f.watch.writes;
    if(change==='support')f.put(4,65,9,'air');
    if(change==='ceiling'||change==='near')f.put(change==='near'?6:5,68,9,'stone');
    if(change==='seat'){f.ride([]);f.ride([7]);}
    for(let i=0;i<150&&!f.watch.result;i++)await f.tick();
    assert.ok(f.watch.result);
    const result=await work;
    assert.equal(result.outcome,change==='near'?'achieved':'partial',JSON.stringify({change,result}));
    if(change!=='near')assert.equal(f.watch.writes,sent);
  }
});

test('整级行程共用原期限，余程和停稳时间不足时不离开起点或中间台面',async t=>{
  for(const phase of ['short','delayed','enough']){
    const f=ranch(t,{speed:0.2,timeout:phase==='short'?1900:1980});
    const target=terraces(f,0,1,1,2),work=f.start(target);
    let last=/** @type {Point} */(origin);
    for(let i=0;i<80&&!f.watch.result;i++){
      if(phase==='delayed'&&i===10)f.clock.advanceTo(f.clock.nowMonoMs()+100);
      const frame=await f.tick();
      if(frame)last=frame.step;
    }
    assert.ok(f.watch.result);
    const op=await work;
    assert.equal(op.outcome,phase==='short'?'unmet':phase==='delayed'?'partial':'achieved',JSON.stringify({op,last}));
    assert.equal(last.y,phase==='short'?64:phase==='delayed'?65:66);
    if(phase==='short')assert.equal(f.watch.writes,0);
    if(phase==='delayed')assert.equal(f.watch.writes,3*15);
    if(phase!=='enough')assert.match(JSON.stringify(op.data),/剩余时间不足/);
  }
});

test('成年马、驴和骡正向跨上整级，按蹄位前沿升高，较大到达半径也不能在下层完成',async t=>{
  for(const [type,seatOffset] of [[53,0.84375],[25,0.5125],[71,0.6125]])
    for(const [dx,dz] of [[0,1],[0,-1],[1,0],[-1,0]]){
      const f=ranch(t,{type,seatOffset});
      const target={...raisedLane(f,dx,dz),distance:dx?4:0.2};
      const plan=f.preview(target);
      assert.ok(plan.route?.some(p=>p.y===64),JSON.stringify({type,dx,dz,plan}));
      assert.equal(plan.route?.at(-1)?.y,65);
      const work=f.start(target);
      let climbed=0,level=64;
      for(let i=0;i<100&&!f.watch.result;i++){
        const frame=await f.tick();
        if(!frame)continue;
        const {x,y,z}=frame.step;
        const progress=(x-origin.x)*dx+(z-origin.z)*dz;
        assert.equal(y,progress+halfWidth>1.5+1e-7?65:64);
        if(y!==level){climbed++;level=y;}
      }
      assert.ok(f.watch.result);
      const result=await work;assert.equal(result.outcome,'achieved',JSON.stringify(result));
      assert.equal(climbed,1);assert.equal(level,65);assert.ok(f.watch.writes>3);
      assert.deepEqual(Reflect.get(/** @type {object} */(result.data),'position'),plan.route?.at(-1));
    }
});

test('整级须全宽有支撑且头顶可通过，不沿断台、斜角、冰面或两格高差直接抬升',t=>{
  const f=ranch(t),target=raisedLane(f,0,1);
  const plan=f.preview(target);assert.ok(plan.route?.length);
  f.put(4,67,3,'stone');
  assert.deepEqual(f.preview(target).route,plan.route);
  f.put(4,67,3,'air');
  for(const [x,y,z,block] of /** @type {const} */([
    [3,64,6,'air'],[4,64,7,'ice'],[4,64,8,'magma_block'],[4,65,6,'stone'],
    [5,64,7,'oak_slab'],[5,67,6,'stone'],[4,67,5,'stone'],[4,63,5,'air'],[4,64,6,null]
  ])){
    f.put(x,y,z,block);assert.equal(f.preview(target).route,null,JSON.stringify({x,y,z,block}));
    f.put(x,y,z,y===63||y===64?'stone':'air');assert.deepEqual(f.preview(target).route,plan.route);
  }
  for(const wrong of [{x:target.x+0.1},{z:6.5},{y:66},{y:63},{z:4.5}]){
    assert.equal(f.preview({...target,...wrong}).route,null,JSON.stringify(wrong));
  }
  assert.equal(f.watch.writes,0);
});

test('上台途中换级、改高度属性、净空消失和错误升高回包都会停止原骑行',async t=>{
  for(const change of ['level','height','roof','early','drop','lease']){
    const f=ranch(t),target=raisedLane(f,0,1),work=f.start(target);
    const first=await f.tick();assert.ok(first);
    if(change==='drop'){
      let upper=first;
      for(let i=0;i<15&&upper.step.y<65;i++)upper=await f.tick()??assert.fail();
      assert.equal(upper.step.y,65);f.echo({...upper.step,y:64});
    }
    if(change==='level')f.put(5,64,7,'air');
    if(change==='height')f.attribute('generic.step_height',1.25);
    if(change==='roof')f.put(4,67,6,'stone');
    if(change==='early')f.echo({...first.step,y:65});
    if(change==='lease')f.clock.advanceTo(f.context.deadlineMonoMs);
    const count=f.watch.writes;
    assert.equal(await f.tick(),null,change);assert.equal(f.watch.writes,count);
    assert.equal((await work).outcome,'partial',change);
  }
});

test('同层普通整块可通行，马身两侧、头顶、支撑、边界和占道按实际宽度复核',t=>{
  const f=ranch(t);
  const route=f.preview().route;
  assert.ok(route?.length);
  const end=route.at(-1);assert.ok(end&&Math.hypot(end.x-goal.x,end.z-goal.z)<=0.2);
  assert.equal(f.preview({...goal,y:65}).route,null);
  assert.equal(f.preview({...goal,z:origin.z+12.01}).route,null);
  for(const [x,y,name] of /** @type {const} */([
    [4,63,'ice'],[4,63,'blue_ice'],[4,63,'slime_block'],[4,63,'honey_block'],[4,63,'soul_sand'],
    [4,63,'magma_block'],[4,63,'oak_slab'],[4,63,'dirt_path'],[4,63,'farmland'],[4,63,null],[5,63,'air'],[3,64,'stone'],[4,66,'stone'],[5,65,'water']
  ])){
    f.put(x,y,6,name);assert.equal(f.preview().route,null);
    f.put(x,y,6,y===63?'stone':'air');assert.deepEqual(f.preview().route,route);
  }
  for(const floor of ['stone','cobblestone','dirt','grass_block','oak_planks','podzol','clay','smooth_stone']){
    f.put(4,63,6,floor);assert.deepEqual(f.preview().route,route,floor);
  }
  for(const plant of ['short_grass','fern','tall_grass','large_fern','air']){
    f.put(4,64,6,plant);assert.deepEqual(f.preview().route,route,plant);
  }
  f.put(6,64,6,'stone');f.put(4,67,6,'stone');
  f.bounds.minX=origin.x-halfWidth;assert.deepEqual(f.preview().route,route);
  f.bounds.minX+=0.0001;assert.equal(f.preview().route,null);f.bounds.minX=-20;
  f.spawn(42,{x:origin.x,y:66,z:6});
  assert.equal(f.preview().route,null);
});

test('回包量化使马身擦过原航段外的格角时，重新检查整格支撑和头顶',t=>{
  for(const [y,name] of /** @type {const} */([[63,'air'],[66,'stone']])){
    const f=ranch(t),world=f.domain.worldPort;
    f.put(5,y,7,name);
    const x=5-halfWidth,z=7-halfWidth;
    const a={x:x-0.0626,y:64,z:z+0.0625},b={x:x+0.0625,y:64,z:z-0.06245};
    const lane=horsePath(world,f.context,a,b,[a,b],2*halfWidth,ground);
    assert.ok(lane);assert.equal(horsePathCurrent(world,f.context,lane,a,a,b),true);
    assert.equal(horsePathCurrent(world,f.context,lane,{...a,x:x-0.0625},a,b),false);
  }
});

test('原马已在目标半径内时不因中间墙绕行，马蹄下仍须连续支撑',async t=>{
  const f=ranch(t,{timeout:10000}),target={...goal,z:10.5,distance:7};
  f.put(4,64,7,'stone');
  assert.deepEqual(f.preview(target).route,[]);
  assert.ok(f.preview({...target,distance:0.2}).route?.length);
  const work=f.start(target);
  for(let i=0;i<10&&!f.watch.result;i++)await f.tick();
  assert.ok(f.watch.result);assert.equal((await work).outcome,'achieved');assert.equal(f.watch.writes,0);
  f.put(4,63,4,'air');assert.equal(f.preview(target).route,null);
});

test('马匹绕开实心障碍或窄沟后从实测停步位置转向，两侧封闭或中途改道均不越障',async t=>{
  for(const gap of [false,true])for(const side of [-1,1,0]){
    const f=ranch(t,{timeout:10000}),target={...goal,z:10.5,distance:0.2};
    const columns=[1,2,3,4,5,6,7].filter(x=>(x-4)*side<=0);
    for(const x of columns)f.put(x,64,7,'stone');
    if(gap){
      const around=f.preview(target).route;
      for(const x of columns){
        f.put(x,64,7,'air');f.put(x,63,7,'air');f.put(x,62,7,'stone');
      }
      f.put(4,63,7,null);assert.equal(f.preview(target).route,null);
      f.put(4,63,7,'air');assert.deepEqual(f.preview(target).route,around);
    }
    const plan=f.preview(target);
    if(!side){
      assert.equal(plan.route,null);assert.equal((await f.start(target)).outcome,'unmet');
      assert.equal(f.watch.writes,0);continue;
    }
    assert.ok(plan.route?.some(p=>(p.x-origin.x)*side>1.2),JSON.stringify(plan));
    const work=f.start(target);
    let crossed=false;
    for(let i=0;i<132&&!f.watch.result;i++){
      const input=await f.tick();
      if(!input)continue;
      const {x,y,z}=input.step;
      assert.equal(y,origin.y);
      if(z+halfWidth>7&&z-halfWidth<8){
        crossed=true;assert.ok((x-origin.x)*side>=0.5+halfWidth);
      }
    }
    assert.ok(f.watch.result&&crossed,JSON.stringify({result:f.watch.result,writes:f.watch.writes,crossed}));
    assert.equal((await work).outcome,'achieved');assert.ok(f.watch.writes<=360);
  }
  const f=ranch(t),target={...goal,z:10.5};
  f.put(4,64,7,'stone');
  const side=f.preview(target).route?.find(p=>Math.abs(p.x-origin.x)>1);
  assert.ok(side);
  const work=f.start(target);await f.tick();await f.tick();
  const count=f.watch.writes;
  f.put(Math.floor(side.x),63,7,'ice');
  assert.equal(await f.tick(),null);
  assert.equal((await work).outcome,'partial');assert.equal(f.watch.writes,count);
});

test('服务器已同步跳力的坐骑沿完整腾越弧线跨过窄台，逐包确认一次跳跃并在原目标停稳',async t=>{
  const f=ranch(t,{speed:0.3375,jumpStrength:0.9,timeout:12000}),target={...goal,z:8.5};
  f.put(4,64,6,'stone');
  const modeled=planHorseJumpTravel({...origin,yaw:0,pitch:0,riderYaw:90,riderPitch:12},target,0.3375,0.9,()=>true,0);
  assert.ok(modeled);
  const peak=Math.max(...modeled.map(frame=>frame.state.y));let jittered=false;
  const preview=f.preview(target);
  assert.equal(preview.reason,null,JSON.stringify(preview));assert.ok(preview.route?.length,JSON.stringify(preview));
  assert.deepEqual(preview.route?.[0],origin);
  const work=f.start(target),frames=[];
  for(let index=0;index<100&&!f.watch.result;index++){
    const frame=await f.tick(false);
    if(frame){
      frames.push(frame);
      const delta=!jittered&&frame.step.y===peak?0.0001:0;
      if(delta)jittered=true;
      f.echo({...frame.step,y:frame.step.y+delta});
    }
  }
  assert.ok(f.watch.result,JSON.stringify({frames:frames.length,writes:f.watch.writes}));
  assert.equal(jittered,true);
  assert.equal((await work).outcome,'achieved');
  const jumps=frames.filter(frame=>frame.step.jumpPower!==undefined);
  assert.equal(jumps.length,1,JSON.stringify({route:preview.route,frames:frames.map(frame=>frame.step)}));
  assert.equal(jumps[0].step.jumpPower,100);
  assert.ok(frames.some(frame=>frame.step.y>origin.y+1));
  assert.ok(frames.at(-1)?.step.y===origin.y);
  const obstacleTop=origin.y+1;
  for(let index=1;index<frames.length;index++){
    const before=frames[index-1].step,after=frames[index].step;
    const swept=Math.min(before.z,after.z)-halfWidth<7&&Math.max(before.z,after.z)+halfWidth>6;
    assert.ok(!swept||Math.min(before.y,after.y)>=obstacleTop,JSON.stringify({before,after}));
  }
});

test('起跳后新方块进入剩余弧线时停止后续驾驶帧',async t=>{
  const f=ranch(t,{speed:0.3375,jumpStrength:0.9,timeout:12000}),target={...goal,z:8.5};
  f.put(4,64,6,'stone');
  const work=f.start(target),first=await f.tick(false);
  assert.ok(first);assert.equal(first.step.jumpPower,100);assert.equal(f.watch.writes,5);
  f.put(4,68,7,'stone');
  f.echo(first.step);
  await f.tick();
  assert.ok(f.watch.result);
  assert.equal((await work).outcome,'partial');
  assert.equal(f.watch.writes,5);
});

test('空中世界修订沿用起跳地面支撑基准，并拒绝失去落地支撑',async t=>{
  for(const change of ['outside','landing']){
    const f=ranch(t,{speed:0.3375,jumpStrength:0.9,timeout:12000}),target={...goal,z:8.5};
    f.put(4,64,6,'stone');
    const work=f.start(target);
    let airborne=false;
    for(let i=0;i<30&&!airborne;i++){
      const frame=await f.tick(false);
      if(!frame)continue;
      f.echo(frame.step);
      if(frame.step.y>origin.y+0.1){
        f.put(change==='landing'?4:10,change==='landing'?63:64,change==='landing'?8:10,
          change==='landing'?null:'stone');
        airborne=true;
      }
    }
    assert.equal(airborne,true,change);
    const writes=f.watch.writes;
    for(let i=0;i<100&&!f.watch.result;i++){
      const frame=await f.tick(false);
      if(frame)f.echo(frame.step);
    }
    assert.ok(f.watch.result,change);
    if(change==='outside')assert.equal((await work).outcome,'achieved');
    else{
      assert.equal((await work).outcome,'partial');
      assert.equal(f.watch.writes,writes);
    }
  }
});

test('跳跃外部速度只在空中帧内允许，地面接近与落地后都停止预计算行程',async t=>{
  const approaching=ranch(t,{speed:0.3375,jumpStrength:0.9,timeout:12000}),far={...goal,z:12.5};
  approaching.put(4,64,10,'stone');
  const approachWork=approaching.start(far),first=await approaching.tick(false);
  assert.ok(first);assert.equal(first.step.jumpPower,undefined);
  approaching.echo(first.step);
  approaching.send('entity_velocity',{entityId:41,velocity:{x:3200,y:0,z:0}});
  assert.equal(await approaching.tick(false),null);
  assert.equal((await approachWork).outcome,'partial');
  assert.equal(approaching.watch.writes,3);

  const landing=ranch(t,{speed:0.3375,jumpStrength:0.9,timeout:12000}),near={...goal,z:12.5};
  landing.put(4,64,10,'stone');
  const landingWork=landing.start(near);let jumped=false,stopped=false;
  for(let i=0;i<100&&!landing.watch.result&&!stopped;i++){
    const frame=await landing.tick(false);
    if(!frame)continue;
    if(frame.step.jumpPower!==undefined)jumped=true;
    landing.echo(frame.step);
    if(jumped&&frame.step.jumpPower===undefined&&frame.step.y===origin.y){
      const writes=landing.watch.writes;
      landing.send('entity_velocity',{entityId:41,velocity:{x:3200,y:0,z:0}});
      assert.equal(await landing.tick(false),null);
      assert.equal(landing.watch.writes,writes);
      stopped=true;
    }
  }
  assert.equal(jumped,true);assert.equal(stopped,true);
  assert.equal((await landingWork).outcome,'partial');
});

test('起步拒绝扬蹄坐骑，起跳后允许服务端扬蹄状态继续确认本次行程',async t=>{
  const blocked=ranch(t);
  blocked.saddle(38);
  assert.equal(blocked.preview().route,null);
  const refused=blocked.start();
  for(let i=0;i<12;i++)await blocked.tick();
  assert.equal((await refused).outcome,'unmet');assert.equal(blocked.watch.writes,0);

  const f=ranch(t,{speed:0.3375,jumpStrength:0.9,timeout:12000}),target={...goal,z:8.5};
  f.put(4,64,6,'stone');
  const work=f.start(target),first=await f.tick(false);
  assert.ok(first);assert.equal(first.step.jumpPower,100);
  f.saddle(38);
  f.echo(first.step);
  for(let i=0;i<100&&!f.watch.result;i++){
    const frame=await f.tick(false);
    if(frame)f.echo(frame.step);
  }
  assert.ok(f.watch.result);
  assert.equal((await work).outcome,'achieved');
  assert.equal(f.watch.writes>5,true);
});

test('跳跃与停稳预算不足时在首个起跳包前结束，不产生部分动作',async t=>{
  const f=ranch(t,{speed:0.3375,jumpStrength:0.9,timeout:1000}),target={...goal,z:8.5};
  f.put(4,64,6,'stone');
  const preview=f.preview(target);
  assert.equal(preview.reason,null,JSON.stringify(preview));assert.ok(preview.route?.length,JSON.stringify(preview));
  const work=f.start(target);
  assert.equal(await f.tick(),null);
  assert.equal((await work).outcome,'unmet');
  assert.equal(f.watch.writes,0);assert.equal(f.watch.held,false);
});

test('跳跃回包贴近量化容差时仍按实际马身与骑手扫掠净空',t=>{
  const f=ranch(t,{speed:0.3375,jumpStrength:0.9}),width=1.396484375,
    start={x:5-width/2-0.0001,y:origin.y,z:origin.z},target={...start,z:8.5,distance:0.2};
  const modeled=planHorseJumpTravel({...start,yaw:0,pitch:0,riderYaw:90,riderPitch:12},target,0.3375,0.9,()=>true,0);
  assert.ok(modeled&&modeled.length>2);
  f.put(5,origin.y,Math.floor(origin.z),'stone');
  const trace=modeled.map(frame=>frame.state),end=trace.at(-1);
  assert.ok(end);
  const path=horsePath(f.domain.worldPort,f.context,start,end,trace,width,ground,undefined,null,true,
    {height:1.44375,offset:0.99375,riderHeight:1.8,riderHalf:0.3});
  assert.ok(path);
  const expected=modeled[0].state,next=modeled[1].state,actual={...expected,x:expected.x+0.0002};
  assert.ok(Math.hypot(actual.x-expected.x,actual.y-expected.y,actual.z-expected.z)<0.003);
  assert.equal(horsePathCurrent(f.domain.worldPort,f.context,path,actual,expected,next,false,0),false);
});

test('原马写出四帧后第五帧在首包前到期，重新采样不越过蹄位，也不重发前四帧',async t=>{
  const normal=ranch(t,{speed:0.2}),expected=normal.start();
  const frames=[];
  for(let i=0;i<90&&!normal.watch.result;i++){
    const frame=await normal.tick();if(frame)frames.push(frame);
  }
  assert.ok(normal.watch.result&&frames.length>4);assert.equal((await expected).outcome,'achieved');
  for(const change of ['clear','saddle','terrain','gap']){
    const f=ranch(t,{speed:0.2}),work=f.start();
    for(let i=0;i<4;i++)assert.deepEqual(await f.tick(),frames[i]);
    assert.equal(await f.tick(true,undefined,true),null);assert.equal(f.watch.writes,12);
    if(change==='saddle')f.saddle(2);
    if(change==='terrain')f.put(4,65,7,'stone');
    if(change==='gap')f.clock.advanceTo(f.clock.nowMonoMs()+100);
    const remaining=[];
    for(let i=0;i<90&&!f.watch.result;i++){
      const frame=await f.tick();if(frame)remaining.push(frame);
    }
    assert.ok(f.watch.result);const op=await work;
    if(change==='clear'){
      assert.equal(op.outcome,'achieved',JSON.stringify(op));
      assert.deepEqual(remaining,frames.slice(4));assert.equal(f.watch.writes,normal.watch.writes);
    }else{
      assert.equal(op.outcome,'partial',change);assert.equal(f.watch.writes,12,change);
    }
  }
});

test('骑手首刻转向目标，马头使用原骑手视角，移动回包后仍需连续八刻停稳',async t=>{
  const f=ranch(t),work=f.start();
  const first=await f.tick();assert.ok(first);
  assert.equal(first.look.yaw,0);assert.equal(first.look.pitch,12);
  assert.deepEqual(first.step,{...origin,yaw:90,pitch:6,forward:1});
  const second=await f.tick();assert.ok(second);
  assert.equal(second.step.yaw,0);assert.ok(second.step.z>origin.z);
  let quiet=0;
  for(let i=0;i<80&&!f.watch.result;i++){
    if(!await f.tick())quiet++;
    if(quiet<8)assert.equal(f.watch.result,null);
  }
  assert.ok(f.watch.result);assert.equal(quiet,8);
  const result=await work;
  assert.equal(result.outcome,'achieved');
  assert.equal(Reflect.get(/** @type {object} */(result.data),'arrived'),true);
  assert.equal(f.watch.held,false);
});

test('同帧马位写出后服务端可先按骑手新视角转头，不能借此确认下一步移动或回退到旧朝向',async t=>{
  for(const kind of ['look','paired','rollback','future','pitch','other']){
    const f=ranch(t),work=f.start(),first=await f.tick(false);
    assert.ok(first);assert.equal(first.step.yaw,90);assert.equal(first.look.yaw,0);
    const turned={...origin,yaw:first.look.yaw,pitch:first.look.pitch/2};
    if(kind==='look'||kind==='rollback')
      f.send('entity_look',{entityId:41,yaw:0,pitch:4,onGround:true});
    else if(kind==='future')f.echo({...turned,z:origin.z+0.22});
    else if(kind==='pitch')f.echo({...turned,pitch:first.look.pitch});
    else if(kind==='other')f.echo({...turned,yaw:45});
    else f.echo(turned);
    if(kind==='rollback')f.echo(first.step);
    if(kind==='look'||kind==='paired'){
      const next=await f.tick();assert.ok(next,kind);
      assert.ok(next.step.z>origin.z);
      assert.equal(f.watch.result,null);
      for(let i=0;i<80&&!f.watch.result;i++)await f.tick();
      assert.ok(f.watch.result);assert.equal((await work).outcome,'achieved');
    }else{
      assert.equal(await f.tick(),null,kind);
      assert.equal((await work).outcome,'partial');assert.equal(f.watch.writes,3);
    }
  }
});

test('马位和马头分别按已发帧核准，错误俯仰、同包错配与朝向回退均停止驾驶',async t=>{
  for(const invalid of ['pitch','paired','pairedThenLook','pairedThenPose','pushed','revert','finish']){
    const f=ranch(t),work=f.start();
    assert.ok(await f.tick());
    if(invalid==='pitch')f.send('entity_look',{entityId:41,yaw:64,pitch:64,onGround:true});
    else if(invalid==='revert'){
      assert.ok(await f.tick());
      f.send('entity_look',{entityId:41,yaw:64,pitch:4,onGround:true});
    }else if(invalid==='pushed'){
      for(const x of [400,0])f.send('entity_velocity',{entityId:41,velocity:{x,y:0,z:0}});
    }else if(invalid==='paired'||invalid==='pairedThenLook'||invalid==='pairedThenPose'){
      const second=await f.tick(false);assert.ok(second);
      f.echo({...second.step,yaw:90});
      if(invalid==='pairedThenPose')f.echo(second.step);
      if(invalid==='pairedThenLook')f.send('entity_look',{entityId:41,yaw:0,pitch:4,onGround:true});
    }else{
      for(let i=0;i<80&&await f.tick();i++)assert.equal(f.watch.result,null);
      f.send('entity_look',{entityId:41,yaw:0,pitch:64,onGround:true});
    }
    const written=f.watch.writes;
    assert.equal(await f.tick(),null,invalid);
    assert.equal(f.watch.writes,written);assert.equal((await work).outcome,'partial');
  }
});

test('马位同刻移开又回到原点时重新累计停稳，单个量化单位仍连续',async t=>{
  for(const delta of [8,1]){
    const f=ranch(t),work=f.start({...goal,z:4.5});
    const sample=()=>f.tick();
    await sample();
    for(let i=0;i<8;i++){
      for(const dX of [delta,-delta])f.send('rel_entity_move',{entityId:41,dX,dY:0,dZ:0,onGround:true});
      await sample();
    }
    if(delta===8){
      assert.equal(f.watch.result,null);
      for(let i=0;i<7;i++)await sample();
      assert.equal(f.watch.result,null);
      await sample();
    }
    assert.ok(f.watch.result);
    assert.equal((await work).outcome,'achieved');assert.equal(f.watch.writes,0);
  }
});

test('马位在到达半径边界同刻往返一个量化单位，只有向外越界才重计停稳',async t=>{
  for(const delta of [1,-1]){
    const f=ranch(t),work=f.start({...goal,x:origin.x-0.125,z:origin.z,distance:0.125});
    for(let i=0;i<8;i++)await f.tick();
    assert.equal(f.watch.result,null);
    for(const dX of [delta,-delta])f.send('rel_entity_move',{entityId:41,dX,dY:0,dZ:0,onGround:true});
    await f.tick();
    if(delta>0){
      assert.equal(f.watch.result,null);
      for(let i=0;i<7;i++)await f.tick();
      assert.equal(f.watch.result,null);
      await f.tick();
    }
    assert.ok(f.watch.result);
    assert.equal((await work).outcome,'achieved');assert.equal(f.watch.writes,0);
  }
});

test('同刻内马位偏离原地面再回到原层也要停驶，同层水平量化可继续',async t=>{
  for(const vertical of [true,false]){
    const f=ranch(t),work=f.start();
    await f.tick(false);
    for(const d of [1,-1])f.send('rel_entity_move',{entityId:41,dX:vertical?0:d,dY:vertical?d:0,dZ:0,onGround:true});
    const second=await f.tick(false);
    if(vertical){
      assert.equal(second,null);assert.equal(f.watch.writes,3);assert.equal((await work).outcome,'partial');
    }else{
      assert.ok(second);f.echo(second.step);
      for(let i=0;i<80&&!f.watch.result;i++)await f.tick();
      assert.ok(f.watch.result);assert.equal((await work).outcome,'achieved');
    }
  }
});

test('视角取已发出的值，允许稀疏马位、重复方向和延迟到达的俯仰',async t=>{
  const f=ranch(t);
  f.player.physicalPort.update({position:{...origin,y:seatY,yaw:-90,pitch:30},velocity:{x:0,y:0,z:0}});
  const work=f.start(),first=await f.tick(false);
  assert.ok(first);
  assert.deepEqual(first.step,{...origin,yaw:90,pitch:6,forward:1});
  f.send('entity_look',{entityId:41,yaw:64,pitch:4,onGround:true});
  assert.ok(await f.tick(false));
  for(let i=0;i<2;i++)f.send('entity_look',{entityId:41,yaw:0,pitch:4,onGround:true});
  for(let i=0;i<80&&!f.watch.result;i++)await f.tick();
  assert.ok(f.watch.result);assert.equal((await work).outcome,'achieved');
});

test('首帧只转头也须等待写出后的新朝向，原地沿原方向起步不要求重复回包',async t=>{
  for(const phase of ['old','rollback','same','after']){
    const f=ranch(t),here={...goal,z:origin.z},same=phase==='same';
    const look={entityId:41,yaw:same?64:0,pitch:4,onGround:true};
    if(phase!=='rollback')f.send('entity_look',look);
    const work=f.start(same?{...goal,x:1.5,z:origin.z}:goal);
    const first=await f.tick(false);assert.ok(first);assert.equal(first.look.yaw,same?90:0);
    if(phase==='rollback'||phase==='after')f.send('entity_look',look);
    if(phase==='rollback')f.echo(first.step);
    else f.attribute('generic.movement_speed',0.25);
    assert.equal(await f.tick(),null);assert.equal((await work).outcome,'partial');
    if(phase==='old'||phase==='rollback'){
      assert.equal(f.preview(here).reason,'not_synced',phase);
      f.send('entity_look',look);
    }
    assert.deepEqual(f.preview(here).route,[],phase);
    assert.equal(f.watch.writes,3);
  }
});

test('转头后中断仍核对最后写出的蹄位和半俯仰，错误方向或别处的回包不能解锁',async t=>{
  const f=ranch(t),work=f.start(),first=await f.tick(false),here={...goal,z:origin.z};
  assert.ok(first);assert.equal(f.watch.writes,3);
  f.attribute('generic.movement_speed',0.25);
  assert.equal(await f.tick(),null);assert.equal((await work).outcome,'partial');
  assert.equal(f.preview(here).reason,'not_synced');
  const pose={...origin,yaw:first.look.yaw,pitch:first.look.pitch/2};
  for(const wrong of [{...pose,pitch:first.look.pitch},{...pose,yaw:45},{...pose,z:origin.z+0.01}]){
    f.echo(wrong);assert.equal(f.preview(here).reason,'not_synced');
  }
  f.echo(pose);
  assert.deepEqual(f.preview(here).route,[]);
  assert.equal(f.watch.writes,3);
});

test('同一匹马换速保留已收到的校正，不能在更早的马位无包到达',async t=>{
  const f=ranch(t),old=f.client.horseControl();
  assert.ok(f.preview().route);assert.ok(f.seat());
  f.correctHorse({...origin,z:6.5});
  f.attribute('generic.movement_speed',0.25);
  assert.notEqual(f.client.horseControl(),old);
  assert.deepEqual(f.preview({...goal,z:6.5}).route,[]);
  assert.ok(f.preview({...goal,z:origin.z}).route?.length);
  const work=f.start({...goal,z:6.5});
  for(let i=0;i<12&&!f.watch.result;i++)await f.tick();
  assert.ok(f.watch.result);
  assert.equal((await work).outcome,'achieved');assert.equal(f.watch.writes,0);
});

test('原地骑马仍要求连续停稳，采样断开重计且不写骑行包',async t=>{
  const f=ranch(t),here={...goal,z:origin.z};
  assert.deepEqual(f.preview(here).route,[]);
  const work=f.start(here);
  for(let i=0;i<7;i++)assert.equal(await f.tick(),null);
  f.client.tick();
  for(let i=0;i<8;i++)assert.equal(await f.tick(),null);
  assert.equal(f.watch.result,null);
  await f.tick();
  assert.ok(f.watch.result);
  assert.equal((await work).outcome,'achieved');
  assert.equal(f.watch.writes,0);
});

test('不以马的默认速度代替实例属性，起步还需原乘坐对应的坐高校正和标准骑手尺寸',t=>{
  const f=ranch(t,{speed:null});
  assert.equal(f.preview().reason,'not_synced');
  f.attribute('generic.movement_speed',0.225);
  assert.ok(f.preview().route);
  f.correctRider(64.7);assert.equal(f.preview().route,null);
  f.correctRider();assert.ok(f.preview().route);
  f.ride([]);f.ride([7]);
  assert.equal(f.preview().route,null);
  f.correctRider();assert.ok(f.preview().route);
  f.player.applyAttributes({sequence:1000,properties:[{key:'generic.scale',value:1.25,modifiers:[]}]});
  assert.equal(f.preview().route,null);
});

test('排队期间恢复原鞍、速度、体型或同号马，旧骑行均不能取得新的驾驶凭据',async t=>{
  for(const change of ['saddle','speed','scale','seat','replace']){
    const f=ranch(t),old=f.client.horseControl(),run=f.nav.prepare(goal);
    assert.ok(old);
    if(change==='saddle'){f.saddle(2);assert.equal(f.client.horseControl(),null);f.saddle(6);}
    if(change==='speed'){f.attribute('generic.movement_speed',0.3);f.attribute('generic.movement_speed',0.225);}
    if(change==='scale'){
      f.attribute('generic.scale',2);f.client.tick();f.attribute('generic.scale',1);
      assert.equal(f.client.horseControl(),null);f.client.tick();
    }
    if(change==='seat'){f.ride([7,999]);assert.equal(f.client.horseControl(),null);f.ride([7]);}
    if(change==='replace'){f.mount();f.correctRider();}
    assert.ok(f.client.horseControl());assert.notEqual(f.client.horseControl(),old);
    assert.equal(f.client.snapshot().vehicleUpdates?.control,f.client.horseControl(),change);
    assert.ok(f.preview().route,change);
    assert.equal((await run(f.context)).outcome,'unmet');
    assert.equal(f.watch.writes,0);
  }
});

test('行程途中重新核对原马、骑手校正、世界修订及占道，不续写过期行程',async t=>{
  for(const change of ['horse','rider','gear','velocity','rollback','block','entity','border','timeout']){
    const f=ranch(t,{timeout:1000}),work=f.start();
    await f.tick();await f.tick();
    assert.equal(f.watch.writes,6);assert.equal(f.watch.result,null);
    if(change==='horse')f.correctHorse();
    if(change==='rider')f.correctRider();
    if(change==='gear'){f.saddle(2);f.saddle(6);}
    if(change==='velocity')f.send('entity_velocity',{entityId:41,velocity:{x:800,y:0,z:0}});
    if(change==='rollback')f.echo({...origin,yaw:0,pitch:6});
    if(change==='block')f.put(4,66,6,'stone');
    if(change==='entity')f.spawn(42,{...origin,z:6.5});
    if(change==='border')f.bounds.maxZ=7;
    if(change==='timeout')f.clock.advanceTo(f.context.deadlineMonoMs);
    await f.tick();
    assert.equal(f.watch.held,false,change);
    const result=await work;
    assert.equal(result.outcome,'partial',change);
    assert.equal(Reflect.get(/** @type {object} */(result.data),'arrived'),false);
    assert.equal(f.watch.writes,6);
  }
});

test('骑手视角已经写出时，原马资格或头顶净空变化不允许补发余下的输入及马位',async t=>{
  for(const change of ['speed','scale','saddle','roof','correction']){
    const f=ranch(t),work=f.start();
    await f.tick(false,()=>{
      if(change==='speed')f.attribute('generic.movement_speed',0.28);
      if(change==='scale')f.attribute('generic.scale',0.75);
      if(change==='saddle'){f.saddle(2);f.saddle(6);}
      if(change==='roof')f.put(4,66,6,'stone');
      if(change==='correction')f.correctHorse();
    });
    assert.equal(f.watch.held,false,change);
    assert.equal((await work).outcome,'partial');
    assert.equal(f.watch.writes,1);
    assert.equal(await f.tick(),null);
    assert.equal(f.watch.writes,1);
  }
});

test('移动包全部提交但始终未看到本马实际位移，或只看到别的马更新，都不能到站',async t=>{
  const f=ranch(t),work=f.start();
  f.spawn(42,{...origin,x:9});
  let last=null;
  for(let i=0;i<70&&!f.watch.result;i++){
    f.send('entity_teleport',{entityId:42,x:9,y:64,z:5+i/100,yaw:0,pitch:0,onGround:true});
    const frame=await f.tick(false);if(frame)last=frame.step;
  }
  assert.ok(f.watch.writes>6&&f.watch.result&&last);
  const result=await work;
  assert.notEqual(result.outcome,'achieved');
  assert.equal(Reflect.get(/** @type {object} */(result.data),'arrived'),false);
  const stale={...goal,z:origin.z},count=f.watch.writes;
  // 同一乘坐恢复驾驶资格也不能拿起程前的马位当作新的到达回执。
  f.saddle(2);f.saddle(6);
  assert.equal(f.preview(stale).reason,'not_synced');
  const again=f.start(stale);
  for(let i=0;i<12;i++)assert.equal(await f.tick(false),null);
  assert.equal((await again).outcome,'unmet');assert.equal(f.watch.writes,count);
  f.echo(last);assert.deepEqual(f.preview().route,[]);
  f.echo({...origin,yaw:0,pitch:0});
  assert.equal(f.preview(stale).reason,'not_synced');
  f.echo(last);assert.deepEqual(f.preview().route,[]);
  const confirmed=f.start();
  for(let i=0;i<12;i++)assert.equal(await f.tick(),null);
  assert.equal((await confirmed).outcome,'achieved');
});

test('马侧玩家本刻刚放大就阻断下一包，远处放大或按有效体型留出空间可继续',async t=>{
  const player=Array.from({length:minecraftEntityTypes.typeCount},(_,i)=>minecraftEntityTypes.typeById(i))
    .find(row=>row.name==='minecraft:player');
  assert.ok(player);
  for(const [x,value,blocked] of /** @type {const} */([[5.8,3,true],[6.2,3,false],[5.8,1,false],[5.4,0.5,false]])){
    const f=ranch(t);
    f.spawn(42,{x,y:64,z:6},player.typeId);
    const resize=()=>f.send('entity_update_attributes',{entityId:42,properties:[{key:'generic.scale',value,modifiers:[]}]});
    if(value<1){resize();f.client.tick();}
    assert.ok(f.preview().route);
    const work=f.start();
    if(blocked){
      await f.tick(false,resize);assert.equal(f.watch.writes,1);assert.equal(f.preview().route,null);
      assert.equal((await work).outcome,'partial');
    }else{
      resize();
      for(let i=0;i<75&&!f.watch.result;i++)await f.tick();
      assert.ok(f.watch.result);assert.equal((await work).outcome,'achieved');
    }
  }
});

test('邻马按有效体型占道，放大后身体已侵入路径不能继续按静态宽度放行',t=>{
  const f=ranch(t);
  f.spawn(42,{x:origin.x+1.75,y:64,z:6.5});
  assert.ok(f.preview().route);
  f.send('entity_update_attributes',{entityId:42,properties:[{key:'generic.scale',value:2,modifiers:[]}]});
  f.client.tick();
  const other=f.client.snapshot().entities.find(row=>row.entityId===42);
  assert.ok(other?.possiblePickBounds&&other.possiblePickBounds.minX<origin.x+halfWidth);
  assert.equal(f.preview().route,null);
});

test('骆驼只接受独占、站稳且未冲刺的同高直线路线，并核对每帧原骆驼回包',async t=>{
  const f=ranch(t,{type:14,mode:'camel',speed:0.09,seatOffset:1.4,riderYaw:0,riderPitch:0}),body=()=>
    f.client.snapshot().entities.find(row=>row.entityId===41);
  const crowded=ranch(t,{type:14,mode:'camel',speed:0.09,seatOffset:1.4,riderYaw:0,riderPitch:0});
  crowded.ride([crowded.localId,999]);assert.equal(crowded.client.horseControl(),null);
  assert.equal(body()?.horse?.requiresTame,false);
  assert.equal(body()?.horse?.tamed,false);
  assert.equal(body()?.horse?.saddled,true);
  assert.equal(body()?.horse?.eligible,true);
  f.send('entity_metadata',{entityId:41,metadata:[{key:19,type:'varlong',value:49n}]});
  assert.equal(f.preview().reason,'not_synced');
  f.send('entity_metadata',{entityId:41,metadata:[{key:19,type:'varlong',value:48n}]});
  const ride=f.client.horseControl(),read=ride&&readDrivenVehicle(f.domain,ride,f.context,'camel');
  const movement=planHorseTravel({...origin,yaw:0,pitch:0,riderYaw:90,riderPitch:12},f.goal,0.09,()=>true,[],false,f.goal);
  const points=movement?.map(frame=>frame.state),end=points?.at(-1);
  const path=read&&end&&points&&horsePath(f.domain.worldPort,f.context,origin,end,points,1.7,ground);
  const clear=read&&end&&points?unobstructed(f.domain,f.context,read,end,{low:64,high:64,trace:points}):null;
  const ceilingPath=end&&points&&horsePath(f.domain.worldPort,f.context,origin,end,points,1.7,ground,undefined,null,false,
    {height:2.375,offset:1.55,riderHeight:1.8,riderHalf:0.3});
  assert.ok(ceilingPath);
  f.put(4,67,6,'stone');
  assert.equal(horsePathCurrent(f.domain.worldPort,f.context,ceilingPath,origin,origin,points?.[0]??end),false);
  f.put(4,67,6,'air');
  assert.ok(f.preview().route,JSON.stringify({state:body()?.horse,preview:f.preview(),
    read:read&&{position:read.position,heading:read.heading,scale:read.actor.body.scale,
      riderView:read.actor.position.position,velocity:read.raw.velocity,speed:read.body.horse?.speed,
      age:f.domain.readWorldAge?.(),offset:seatHeight('camel',read.passenger,read.actor,read.position),correction:read.correction},
    movement:points?.length,end,path:!!path,clear},(_,value)=>typeof value==='bigint'?String(value):value));
  assert.equal(f.preview({...f.goal,y:f.goal.y+1}).route,null);
  const dashing=ranch(t,{type:14,mode:'camel',speed:0.09,seatOffset:1.4,riderYaw:0,riderPitch:0});
  dashing.send('entity_metadata',{entityId:41,metadata:[{key:18,type:'boolean',value:true}]});
  assert.equal(dashing.client.snapshot().entities.find(row=>row.entityId===41)?.horse?.dashing,true);
  assert.equal(dashing.preview().route,null);
  const turning=ranch(t,{type:14,mode:'camel',speed:0.09,seatOffset:1.4,riderYaw:0,riderPitch:0});
  assert.equal(turning.preview({...turning.goal,x:turning.goal.x+1,z:origin.z+2}).route,null);
  const alteredSpeed=ranch(t,{type:14,mode:'camel',speed:0.1,seatOffset:1.4,riderYaw:0,riderPitch:0});
  assert.equal(alteredSpeed.preview().route,null);
  const stationary=ranch(t,{type:14,mode:'camel',speed:0.09,seatOffset:1.4,riderYaw:90,riderPitch:12});
  const here={...stationary.goal,x:origin.x,z:origin.z,distance:0.2};
  assert.deepEqual(stationary.preview(here).route,[]);
  const waiting=stationary.start(here);
  for(let i=0;i<24&&!stationary.watch.result;i++)await stationary.tick();
  assert.equal((await waiting).outcome,'achieved');assert.equal(stationary.watch.writes,0);
  const north=ranch(t,{type:14,mode:'camel',speed:0.09,seatOffset:1.4,riderYaw:-180,riderPitch:0});
  north.send('entity_teleport',{entityId:41,x:origin.x,y:origin.y,z:origin.z,yaw:-128,pitch:0,onGround:true});
  const northGoal={...north.goal,z:1.5,distance:0.2};
  assert.ok(north.preview(northGoal).route?.length,'正负半圈角度等价时仍应预览北向直行。');
  const northWork=north.start(northGoal);
  for(let i=0;i<100&&!north.watch.result;i++)await north.tick();
  assert.equal((await northWork).outcome,'achieved');assert.ok(north.watch.writes>=6);
  const roof=ranch(t,{type:14,mode:'camel',speed:0.09,seatOffset:1.4,riderYaw:0,riderPitch:0});
  roof.put(4,67,6,'stone');
  assert.equal(roof.preview().route,null,'Camel 骑手头部所在第四层有实体顶板时应拒绝。');
  const roofWork=roof.start();
  for(let i=0;i<24&&!roof.watch.result;i++)await roof.tick();
  assert.equal((await roofWork).outcome,'unmet');assert.equal(roof.watch.writes,0);
  roof.put(4,67,6,'air');assert.ok(roof.preview().route?.length);
  const work=f.start();
  for(let i=0;i<100&&!f.watch.result;i++)await f.tick();
  const result=await work;
  assert.equal(result.outcome,'achieved',JSON.stringify({result,writes:f.watch.writes,preview:f.preview(),
    state:body()?.horse,ride:f.client.horseControl(),passenger:f.client.passenger(),motion:f.motion},
  (_,value)=>typeof value==='bigint'?String(value):value));
  assert.equal(Reflect.get(/** @type {object} */(result.data),'arrived'),true);
  assert.ok(f.watch.writes>=6);
});
