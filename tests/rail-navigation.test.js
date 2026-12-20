import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as turn } from 'node:timers/promises';
import { createRailNavigation, passengerSeat, previewRail } from '../src/bootstrap/railNavigation.js';
import { createActionResult, settleActionResult } from '../src/contracts/action-result.js';
import { atRailStop } from '../src/contracts/walking.js';
import { railProgress,railOccupied } from '../src/physics/railTravel.js';
import { createControlArbiter } from '../src/scheduler/controlArbiter.js';
import { createContextFactory } from '../src/application/actionContext.js';
import { FakeClock } from './helpers/fakeClock.js';
import { createEntityClientStore } from '../src/physics/entityClientStore.js';
import { minecraftEntityTypes } from '../src/adapters/minecraft/entityTypeData.js';
import { minecraftEntityMath, minecraftShulkerSupplier } from '../src/adapters/minecraft/entityCollisionData.js';
import { entityNetworkPacketInput } from '../src/adapters/minecraft/entityNetworkPacketInput.js';

/** @typedef {Parameters<typeof previewRail>[0]} Domain */
const target=Object.freeze({x:5.5,y:17,z:2.5,distance:2,mode:/** @type {const} */('rail')});
/** @param {import('node:test').TestContext} t */
function rail(t){
  const clock=new FakeClock();
  const binding={sessionRef:'cart',epoch:1,dimensionEpoch:1,configurationEpoch:1,worldRevision:1};
  /** @type {import('../src/contracts/kernel.js').SessionSnapshot} */
  const session={...binding,gameVersion:'1.21.1',state:'ready',dimensionRef:'minecraft:overworld',
    executionGeneration:1,isolated:false};
  const authority={botRef:'A',permissions:['view','motion','interact','hand']};
  const contexts=createContextFactory({...authority,sessionRef:'cart',clock,getSnapshot:()=>session,
    cleanupTimeoutMs:100,advanceExecution:()=>{},settleExecution:async()=>true,isolate:()=>assert.fail()});
  const context=contexts.beginOperation(authority,6000);
  const arbiter=createControlArbiter({clock,getSnapshot:()=>session,validateContext:contexts.validate,writeFrame:()=>{},
    settleOwner:async()=>({settled:true}),isolate:()=>assert.fail(),maxInputDurationMs:100,cleanupTimeoutMs:100});
  const ride={entityId:24,incarnation:1,sequence:12},riding={ride};
  const position={x:1.5,y:17.0625,z:2.5};
  const player={scope:binding,identity:{entityId:7},coverage:{player:true},abilities:{gamemode:0},
    attributes:{attributes:[{key:'generic.scale',value:1}]},body:{pose:0,scale:1,source:'construction'},metadataFlags:{shared:{swimming:false,crouching:false}},position:{position:{...position,y:16.9},replyCompleted:true,lastCorrection:{...position,sequence:11,flags:0,y:16.9}}};
  const raw={...ride,lastSequence:12,type:{name:'minecraft:minecart',width:0.98,height:0.7},passengerInput:[7],targetPosition:position,
    velocity:{x:0,y:0,z:0}};
  const body={...ride,type:raw.type.name,vehicleId:null,passengers:[7],position};
  const entities=[raw];
  /** @type {import('../src/contracts/entity-client.js').VehicleUpdate[]} */const updates=[];
  const client={binding,localVehicleId:24,ticks:1,revision:1,entities:[body],lastSequence:12,
    vehicleUpdates:{control:ride,updates,discardedThrough:0}};
  const state={broken:false,corner:false,brake:false,ceiling:false,wide:false,side:false,uncertain:false,presses:0,held:false,guard:()=>{}};
  const domain=/** @type {Domain} */(/** @type {unknown} */({
    playerPort:{snapshot:()=>player},
    entityPort:{passenger:()=>riding,readClientSnapshot:()=>({value:client}),
      readSnapshot:()=>({value:{binding,entities}})},
    worldPort:{readDimension:()=>({value:{},stateRevision:1}),
      readBorder:()=>({stateRevision:1,value:{bounds:{minX:-100,minZ:-100,maxX:100,maxZ:100}}}),
      readBlock(/** @type {{x:number,y:number,z:number}} */ {x,y,z}){
        const end=state.corner&&y===17&&x===3&&z===3;
        const shape=end?'north_south':state.corner&&x===3&&z===2?'south_west':'east_west';
        const name=end?'powered_rail':y===16||!state.wide&&y===17&&x===0||state.ceiling&&x===3&&y===20&&z===2||
          state.side&&x===3&&y===19&&z===3?'stone':!state.wide&&x===0&&y===18?'stone_button':y!==17||z!==2||state.broken&&x===3?'air':
          x===1||x===5||x===3&&state.brake?'powered_rail':'rail';
        return {...binding,stateRevision:1,value:{stateId:1,rule:{stateId:1,name:'minecraft:'+name,isAir:name==='air',
          properties:{powered:'false',shape,face:'floor',facing:'east'}}}};
      }}
  }));
  const prepare=createRailNavigation({getDomain:()=>domain,controls:arbiter.controlPort,getSession:()=>session,
    own:()=>{state.held=true;},disown:()=>{state.held=false;},validate:contexts.validate,
    operateRedstone:async(request,ctx,guard)=>{
      assert.equal(ctx,context);assert.deepEqual(request,{x:0,y:18,z:2,operation:'set_state',state:true});
      state.guard();
      if(!guard())return createActionResult('unmet',{sentToServer:false,confirmedInteractions:0,reason:'notSent'});
      state.presses++;
      if(state.uncertain)return createActionResult('unknown',{sentToServer:null,confirmedInteractions:0,reason:'unconfirmed'});
      return createActionResult('achieved',{sentToServer:true,confirmedInteractions:1});
    }});
  const cancel=()=>contexts.cancel(context.operationRef,'stopped');
  t.after(()=>{cancel();assert.equal(state.held,false);arbiter.dispose();contexts.dispose();assert.equal(clock.pendingCount,0);});
  /** @param {number} x @param {number} [speed] */
  async function tick(x,speed=0){
    // 物理步先从上车时的原始车位采纳坐高，再接收下一份车辆移动。
    passengerSeat(domain)(context);
    if(position.x!==x||raw.velocity.x!==speed)raw.lastSequence++;
    position.x=x;raw.velocity.x=speed;client.lastSequence=raw.lastSequence;client.ticks++;client.revision++;
    clock.advanceTo(clock.nowMonoMs()+50);await turn();
  }
  return {prepare,clock,context,position,raw,body,state,domain,riding,entities,client,tick,cancel,player};
}

test('矿车顶部按实际坐高核对，超过车宽时直轨两侧和前后端也要通行',t=>{
  const f=rail(t),scale=f.player.attributes.attributes[0];
  f.state.ceiling=true;
  const preview=()=>previewRail(f.domain,target,f.context).route;
  assert.equal(preview()?.length,4);
  scale.value=1.25;
  assert.equal(preview(),null);
  f.player.body.scale=1.25;
  assert.equal(preview()?.length,4);
  // 同为 1.25 倍，乘客脚位由 16.9 改为 17.9，头顶从 19.15 升至 20.15。
  f.player.position.lastCorrection={...f.player.position.lastCorrection,y:17.9,sequence:13};
  f.player.position.position.y=17.9;
  assert.equal(preview(),null);
  f.state.ceiling=false;
  assert.equal(preview()?.length,4);
  f.player.position.lastCorrection={...f.player.position.lastCorrection,y:16.9,sequence:14};
  f.player.position.position.y=16.9;
  scale.value=f.player.body.scale=2;
  assert.equal(preview(),null);
  f.state.wide=true;assert.equal(preview()?.length,4);
  f.state.ceiling=true;assert.equal(preview(),null);
  f.state.ceiling=false;f.state.side=true;assert.equal(preview(),null);
  f.state.side=false;assert.equal(preview()?.length,4);
  addOther(f,'both',{x:3.5,y:17.0625,z:3.5});assert.equal(preview(),null);
});

test('矿车按键前拒绝改变体型，发车之后重查乘客和新增顶板',async t=>{
  for(const stage of ['attribute','before','after','roof']){
    const f=rail(t),scale=f.player.attributes.attributes[0];
    const larger=()=>{scale.value=f.player.body.scale=1.25;};
    if(stage==='attribute')scale.value=1.25;
    if(stage==='before')f.state.guard=larger;
    if(stage==='roof'){
      larger();
      f.player.position.lastCorrection={...f.player.position.lastCorrection,y:17.9,sequence:13};
      f.player.position.position.y=17.9;
    }
    const work=f.prepare(target,true)(f.context);await turn();
    const moving=stage==='after'||stage==='roof';
    assert.equal(f.state.presses,Number(moving));
    if(stage==='after')larger();
    if(stage==='roof')f.state.ceiling=true;
    await f.tick(2.5,0.2);
    const op=await work;
    assert.equal(op.outcome,moving?'partial':'unmet',stage);
    assert.equal(Reflect.get(/** @type {object} */(op.data),'arrived'),false);
  }
});

test('首个乘客刻可以恢复本地防夹姿态，真实潜行、等待失效或换车不能按键',async t=>{
  for(const phase of ['pose','scale','crouch','metadata','late','vehicle','shape','stop']){
    const f=rail(t);
    f.player.body.pose=phase==='scale'?3:5;
    f.player.body.source=phase==='metadata'?'metadata':phase==='scale'?'physicsScale':'physicsPose';
    f.player.metadataFlags.shared.crouching=phase==='crouch';
    assert.equal(previewRail(f.domain,target,f.context).route,null);
    const work=f.prepare(target,true)(f.context);
    await turn();assert.equal(f.state.presses,0);
    if(phase==='stop')f.cancel();
    if(phase==='shape')f.player.body.scale=f.player.attributes.attributes[0].value=1.25;
    if(phase==='vehicle')f.riding.ride={...f.riding.ride};
    if(phase!=='late')f.player.body.pose=0;
    for(let i=0;i<4;i++)await f.tick(1.5);
    const started=phase==='pose'||phase==='scale';
    assert.equal(f.state.presses,Number(started),phase);
    if(started)f.cancel();
    assert.equal((await work).outcome,started?'partial':'unmet',phase);
  }
});

test('矿车预览与发车锁定原乘客和车次，前方断轨或中段制动不发车',async t=>{
  for(const kind of ['changed','aboard','switch','broken','brake','wrong','stale']){
    const f=rail(t);
    assert.equal(previewRail(f.domain,target,f.context).route?.length,4);
    const run=f.prepare(target,true);
    if(kind==='changed')f.riding.ride={...f.riding.ride,sequence:13};
    if(kind==='aboard')f.body.passengers=[8];
    if(kind==='wrong')f.raw.type.name='minecraft:boat';
    if(kind==='stale')f.client.binding={...f.client.binding,epoch:2};
    if(kind==='switch')f.state.guard=()=>{f.riding.ride={...f.riding.ride};};
    if(kind==='broken')f.state.guard=()=>{f.state.broken=true;};
    if(kind==='brake')f.state.brake=true;
    const result=await run(f.context);assert.equal(result.outcome,'unmet',kind);
    assert.equal(f.state.presses,0);
  }
});

/** @param {ReturnType<typeof rail>} f @param {'network'|'client'|'both'} read
 * @param {{x:number,y:number,z:number}} p @param {string} [name] */
function addOther(f,read,p,name='minecraft:minecart'){
  if(read!=='client')f.entities.push({...f.raw,entityId:32,type:{...f.raw.type,name},passengerInput:[],targetPosition:p});
  if(read!=='network')f.client.entities.push({...f.body,entityId:32,type:name,passengers:[],position:p});
}

test('预览、发车和写出前都检查服务器坐标与客户端插值中的占轨矿车',async t=>{
  for(const source of /** @type {const} */(['network','client','both'])){
    for(const x of [1.5,3.5,5.5]){
      const f=rail(t);
      addOther(f,source,{...f.position,x},x===3.5?'minecraft:chest_minecart':'minecraft:minecart');
      assert.equal(previewRail(f.domain,target,f.context).reason,'obstructed');
      const op=await f.prepare(target,true)(f.context);
      assert.equal(op.outcome,'unmet');assert.equal(f.state.presses,0);
      assert.match(/** @type {any} */(op.data).message,/占用/);
    }
    const changed=rail(t);
    changed.state.guard=()=>addOther(changed,source,{...changed.position,x:4.5},'minecraft:hopper_minecart');
    const blocked=await changed.prepare(target,true)(changed.context);
    assert.equal(blocked.outcome,'unmet');assert.equal(changed.state.presses,0);
    assert.equal(/** @type {any} */(blocked.data).sentToServer,false);
  }
});

test('邻车插值途中横穿占轨，斜着掠过终点外沿和不同高度的邻例仍可通行',async t=>{
  for(const wide of [false,true]){
    for(const kind of ['cross','far','above','skew','diagonal','vertical','mismatch']){
      const f=rail(t);
      if(wide){f.state.wide=true;f.player.body.scale=f.player.attributes.attributes[0].value=2;}
      const y=f.position.y+(kind==='above'?1:0);
      const from={x:kind==='skew'?5.5:kind==='far'?7:3.5,y,z:0.5};
      const to={x:kind==='skew'?11:kind==='far'?7:kind==='diagonal'?7:3.5,y,z:4.5};
      if(kind==='vertical'){from.z=to.z=2.5;from.y-=2;to.y+=2;}
      addOther(f,'client',from,'minecraft:chest_minecart');
      addOther(f,'network',to,'minecraft:chest_minecart');
      if(kind==='mismatch')f.entities[1].incarnation++;
      const preview=previewRail(f.domain,target,f.context);
      if(kind==='far'||kind==='above'||kind==='skew'){
        assert.equal(preview.route?.length,4,kind);
      }else{
        assert.equal(preview.reason,'obstructed',kind);
        const op=await f.prepare(target,!wide)(f.context);
        assert.equal(op.outcome,'unmet');assert.equal(f.state.presses,0);
      }
    }
  }
});

test('七种矿车按真实客户端坐标占轨，横移到邻轨时须等五刻插值走完',t=>{
  const table=Array.from({length:minecraftEntityTypes.typeCount},(_,id)=>minecraftEntityTypes.typeById(id));
  const carts=table.filter(row=>row.name==='minecraft:minecart'||row.name.endsWith('_minecart'));
  assert.equal(carts.length,7);
  const standard=table.find(row=>row.name==='minecraft:minecart');assert.ok(standard);
  for(const type of carts){
    const f=rail(t);
    const store=createEntityClientStore({clock:f.clock,binding:f.client.binding,types:minecraftEntityTypes,
      math:minecraftEntityMath,shulkerSupplier:minecraftShulkerSupplier,localEntityId:7,isCurrent:()=>true,validateRead:c=>c===f.context});
    t.after(()=>store.dispose());
    const client=store.clientPort;assert.ok(client);
    let sequence=10;
    /** @param {string} name @param {Record<string,unknown>} params */
    const send=(name,params)=>store.apply(entityNetworkPacketInput(name,params,++sequence));
    for(const entityId of [24,32]){
      send('spawn_entity',{entityId,objectUUID:entityId===24?'01234567-89ab-4cde-8123-456789abcdef':'12345678-9abc-4def-8123-456789abcdef',
        type:entityId===24?standard.typeId:type.typeId,...f.position,x:entityId===24?1.5:3.5,
        yaw:0,pitch:0,headPitch:0,objectData:0,velocity:{x:0,y:0,z:0}});
    }
    if(type.name==='minecraft:furnace_minecart')
      send('entity_metadata',{entityId:32,metadata:[{key:14,type:'boolean',value:true}]});
    if(type.name==='minecraft:command_block_minecart')
      send('entity_metadata',{entityId:32,metadata:[{key:14,type:'string',value:''},
        {key:15,type:'component',value:{type:'string',value:''}}]});
    send('set_passengers',{entityId:24,passengers:[7]});
    const domain={...f.domain,entityPort:{...f.domain.entityPort,passenger:client.passenger,
      readSnapshot:store.readSnapshot,readClientSnapshot:client.readSnapshot}};
    const other=()=>client.snapshot().entities.find(row=>row.entityId===32)??assert.fail();
    assert.equal(client.snapshot().vehicleUpdates?.control,client.passenger().ride);
    send('entity_velocity',{entityId:24,velocity:{x:24,y:0,z:0}});
    send('entity_velocity',{entityId:24,velocity:{x:0,y:0,z:0}});
    client.tick();
    assert.deepEqual(client.snapshot().vehicleUpdates?.updates.map(row=>row.velocity?.x),[0.003,0]);
    const preview=()=>previewRail(domain,target,f.context);
    assert.equal(preview().reason,'obstructed',type.name);
    assert.equal(other().collisionEligible,false);
    send('entity_teleport',{entityId:32,x:3.5,y:f.position.y,z:3.5,yaw:0,pitch:0,onGround:true});
    for(let i=5;i>0;i--){
      assert.equal(other().lerpSteps,i,type.name);assert.equal(preview().reason,'obstructed',type.name);
      client.tick();
    }
    assert.equal(other().position?.z,3.5);
    assert.equal(preview().route?.length,4,type.name);
    send('entity_teleport',{entityId:32,x:3.5,y:f.position.y,z:1.5,yaw:0,pitch:0,onGround:true});
    for(let i=5;i>0;i--){
      assert.equal(other().lerpSteps,i,type.name);
      assert.equal(preview().reason,'obstructed',type.name);
      client.tick();
    }
    assert.equal(other().position?.z,1.5);
    assert.equal(preview().route?.length,4,type.name);
    send('entity_teleport',{entityId:32,x:3.5,y:f.position.y,z:2.5,yaw:0,pitch:0,onGround:true});
    assert.equal(preview().reason,'obstructed',type.name);
  }
});

test('相邻轨道和不同高度不妨碍发车，途中前方被占用后停止监测并保留实际发车事实',async t=>{
  for(const p of [{x:3.5,y:17.0625,z:3.5},{x:3.5,y:18.0625,z:2.5},{x:3.5,y:16.0625,z:2.5}]){
    const f=rail(t);
    addOther(f,'both',p);
    assert.equal(previewRail(f.domain,target,f.context).route?.length,4);
    const work=f.prepare(target,true)(f.context);
    await turn();assert.equal(f.state.presses,1);
    await f.tick(2.3,0.2);
    addOther(f,'both',{x:4.5,y:17.0625,z:2.5});
    await f.tick(2.5,0.2);
    const result=await work;
    assert.equal(result.outcome,'partial');assert.equal(f.state.presses,1);
    const data=/** @type {any} */(result.data);
    assert.equal(data.sentToServer,true);assert.equal(data.arrived,false);
    assert.match(data.message,/占用/);
  }
});

test('切线入弯的本车实位到轨道投影之间，须检查邻车插值经过的车体范围',t=>{
  const corner={x:3,y:17,z:2,shape:'south_west',entryX:3,entryY:17,entryZ:2.5,exitX:3.5,exitY:17,exitZ:3};
  const end={...corner,z:3,shape:'north_south',entryX:3.5,entryZ:3,exitZ:4};
  const path={x:3.5,y:17,z:3.5,route:[],button:corner,sx:1,sz:0,length:1,cells:[corner,end]};
  for(const z of [1.6,1.5]){
    const f=rail(t);Object.assign(f.position,{x:3.34,z:2.5});
    addOther(f,'client',{...f.position,x:3.5,z});addOther(f,'network',{...f.position,x:3.5,z:0.5});
    const progress=railProgress(path,f.position);
    assert.ok(progress!==null&&Math.abs(progress-0.34)<1e-8);
    const observation=/** @type {Parameters<typeof railOccupied>[2]} */(/** @type {unknown} */(
      {raw:f.raw,source:{entities:f.entities},client:f.client}));
    assert.equal(railOccupied(path,progress,observation),z===1.6);
  }
});

test('两次轮询之间切线入弯，逐份车位核对当时的邻车插值，离轨和后到的邻车不倒推',async t=>{
  const types=Array.from({length:minecraftEntityTypes.typeCount},(_,id)=>minecraftEntityTypes.typeById(id));
  const standard=types.find(row=>row.name==='minecraft:minecart'),chest=types.find(row=>row.name==='minecraft:chest_minecart');
  assert.ok(standard&&chest);
  for(const phase of ['overlap','removed','reused','after','clear']){
    const f=rail(t);f.state.corner=true;
    const store=createEntityClientStore({clock:f.clock,binding:f.client.binding,types:minecraftEntityTypes,
      math:minecraftEntityMath,shulkerSupplier:minecraftShulkerSupplier,localEntityId:7,isCurrent:()=>true,validateRead:c=>c===f.context});
    t.after(()=>store.dispose());
    const client=store.clientPort;assert.ok(client);
    Object.assign(f.domain.entityPort,{passenger:client.passenger,readSnapshot:store.readSnapshot,readClientSnapshot:client.readSnapshot});
    let sequence=10;
    /** @param {string} name @param {Record<string,unknown>} params */
    const send=(name,params)=>store.apply(entityNetworkPacketInput(name,params,++sequence));
    /** @param {number} entityId @param {number} x @param {number} z */
    const spawn=(entityId,x,z)=>send('spawn_entity',{entityId,type:entityId===24?standard.typeId:chest.typeId,
      objectUUID:entityId===24?'01234567-89ab-4cde-8123-456789abcdef':'12345678-9abc-4def-8123-456789abcdef',
      x,y:17.0625,z,yaw:0,pitch:0,headPitch:0,objectData:0,velocity:{x:0,y:0,z:0}});
    /** @param {number} entityId @param {number} x @param {number} z */
    const move=(entityId,x,z)=>send('entity_teleport',{entityId,x,y:17.0625,z,yaw:0,pitch:0,onGround:false});
    const other=()=>{spawn(32,3.5,phase==='clear'?1.5:1.6);move(32,3.5,0.5);};
    spawn(24,1.5,2.5);send('set_passengers',{entityId:24,passengers:[7]});
    assert.ok(passengerSeat(f.domain)(f.context));
    const work=f.prepare({...target,x:3.5,z:3.5},true)(f.context);await turn();
    assert.equal(f.state.presses,1);
    if(phase!=='after')other();
    move(24,3.34,2.5);
    if(phase==='after')other();
    if(phase==='removed'||phase==='reused')send('entity_destroy',{entityIds:[32]});
    if(phase==='reused')spawn(32,3.5,0.5);
    move(24,3.2,2.7);
    f.clock.advanceTo(25);await turn();
    const blocked=!['after','clear'].includes(phase);
    assert.equal(f.state.held,!blocked,phase);
    if(!blocked){
      move(24,3.5,3.5);
      for(let i=0;i<9&&f.state.held;i++){client.tick();f.clock.advanceTo(f.clock.nowMonoMs()+50);await turn();}
    }
    assert.equal(f.state.held,false);
    const result=await work;
    assert.equal(result.outcome,blocked?'partial':'achieved',phase);
    const data=/** @type {any} */(result.data);
    assert.equal(data.sentToServer,true);assert.equal(data.arrived,!blocked);
    if(blocked)assert.match(data.message,/占用/);
    assert.equal(f.state.presses,1);
  }
});

test('矿车同一刻越界后返回、速度突变、坐标微移都打断停稳，重复静止包仍连续',async t=>{
  for(const phase of ['poll','position','speed','small','same','overflow','offRail']){
    const f=rail(t),goal={...target,distance:0.1},work=f.prepare(goal,true)(f.context);
    await turn();
    for(let i=0;i<6;i++)await f.tick(5.59);
    assert.ok(f.state.held);
    if(phase==='poll'){
      f.position.x=5.61;f.raw.lastSequence++;
      f.clock.advanceTo(f.clock.nowMonoMs()+25);await turn();assert.ok(f.state.held);
    }else if(phase==='overflow')f.client.vehicleUpdates.discardedThrough=f.client.lastSequence+1;
    else{
      for(const first of [true,false]){
        const sequence=++f.raw.lastSequence;
        const x=first&&phase==='position'?5.61:first&&phase==='small'?5.59025:5.59;
        const position=phase==='speed'?null:{...f.position,x,z:first&&phase==='offRail'?3.5:2.5};
        const velocity=phase==='speed'?{x:first?0.001:0,y:0,z:0}:null;
        f.client.vehicleUpdates.updates.push({sequence,position,velocity,rotation:null});
        f.client.lastSequence=sequence;
      }
    }
    await f.tick(5.59);
    if(phase==='overflow'||phase==='offRail'){
      assert.equal(f.state.held,false);assert.equal((await work).outcome,'partial');continue;
    }
    if(phase!=='same'){
      assert.equal(f.state.held,true,phase);
      const extra=phase==='poll'?5:6;
      for(let i=0;i<extra;i++){
        assert.ok(f.state.held,phase);await f.tick(5.59);
      }
    }
    assert.equal(f.state.held,false,phase);
    assert.equal((await work).outcome,'achieved',phase);
    assert.equal(f.state.presses,1);
  }
});

test('按钮已按下、进入水平容差、停在邻轨和仅经过站点都不能确认到站',async t=>{
  const f=rail(t),work=f.prepare(target,true)(f.context);
  await turn();assert.equal(f.state.presses,1);
  for(let i=0;i<8;i++)await f.tick(4.6);
  assert.equal(f.state.held,true);assert.equal(atRailStop(f.position,target),false);
  for(let i=0;i<8;i++)await f.tick(5.5,0.1);
  assert.equal(f.state.held,true);
  for(let i=0;i<7;i++)await f.tick(5.5);
  const answer=await work;
  assert.equal(answer.outcome,'achieved');
  assert.equal(f.state.presses,1);
});

test('矿车收尾隔离仍可查询车位，清理成功才保留到站结论',async t=>{
  for(const clean of [true,false]){
    const f=rail(t),work=f.prepare(target,true)(f.context);
    await turn();
    for(let i=0;i<7;i++)await f.tick(5.5);
    const result=await work;
    assert.equal(result.outcome,'achieved');
    const final=settleActionResult(result,{status:clean?'settled':'isolated',releasedResources:[],
      confirmedChanges:clean?[]:null,unknownEffects:clean?[]:null,issues:[]});
    const facts=/** @type {any} */(final.data);
    assert.equal(final.outcome,clean?'achieved':'unknown');assert.equal(facts.arrived,clean);
    assert.equal(facts.sentToServer,true);assert.match(facts.message,/^矿车行程 · /);
    assert.deepEqual(facts.position,f.position);
  }
});

test('同站换车后旧校正不能发车，先收到新校正再上车可以按键',async t=>{
  for(const fresh of [false,true]){
    const f=rail(t),seat=passengerSeat(f.domain);
    assert.ok(seat(f.context));
    const prior=f.riding.ride;
    Object.assign(f.riding,{ride:null});
    assert.equal(seat(f.context),null);
    if(fresh)f.player.position.lastCorrection={...f.player.position.lastCorrection,sequence:13};
    f.riding.ride={...prior,sequence:14};f.raw.lastSequence=14;
    const work=f.prepare(target,true)(f.context);
    await turn();
    for(let i=0;i<4;i++)await f.tick(1.5);
    assert.equal(f.state.presses,fresh?1:0);
    if(fresh)f.cancel();
    assert.equal((await work).outcome,fresh?'partial':'unmet');
  }
});

test('发车写入未确认时保留未知，不补按按钮或报告到站',async t=>{
  const f=rail(t);f.state.uncertain=true;
  const result=await f.prepare(target,true)(f.context);
  assert.equal(result.outcome,'unknown');assert.equal(f.state.presses,1);assert.equal(f.state.held,false);
  assert.equal(result.data,null);
});

test('等待外部供电时可停止，实际乘车到站也不声称发出了按键',async t=>{
  for(const stop of [true,false]){
    const f=rail(t),work=f.prepare(target,false)(f.context);
    await turn();await f.tick(1.5);
    assert.equal(f.state.held,true);
    if(stop)f.cancel();
    else{
      await f.tick(3.2,0.2);
      for(let i=0;i<7;i++)await f.tick(5.5);
    }
    const result=await work;
    assert.equal(result.outcome,stop?'unmet':'achieved');
    assert.equal(f.state.presses,0);assert.equal(f.state.held,false);
    assert.equal(Reflect.get(/** @type {object} */(result.data),'sentToServer'),false);
    assert.equal(Reflect.get(/** @type {object} */(result.data),'arrived'),!stop);
  }
});

test('乘车期间停止、断轨或换车只保留已发出的事实，不重复发车',async t=>{
  for(const kind of ['stop','rail','vehicle']){
    const f=rail(t),work=f.prepare(target,true)(f.context);
    await turn();await f.tick(2.2,0.2);
    if(kind==='stop')f.cancel();
    if(kind==='rail')f.state.broken=true;
    if(kind==='vehicle')f.body.incarnation++;
    await f.tick(3.2);
    const result=await work;
    assert.equal(result.outcome,'partial',kind);assert.equal(f.state.presses,1);
    assert.equal(Reflect.get(/** @type {object} */(result.data),'arrived'),false);
  }
});

test('同站换车不能复用上车校正，插值中的车体不能参与计算坐高',t=>{
  const f=rail(t),seat=passengerSeat(f.domain);
  f.body.position={...f.position,y:17.5625};
  assert.equal(seat(f.context)?.y,17.4);
  f.body.position={...f.position};
  assert.equal(seat(f.context)?.y,16.9);
  const saved=f.riding.ride;
  Object.assign(f.riding,{ride:null});
  assert.equal(seat(f.context),null);
  f.riding.ride={...saved,sequence:14};f.raw.lastSequence=14;
  assert.equal(seat(f.context),undefined);
  f.player.position.lastCorrection={...f.player.position.lastCorrection,sequence:13,y:16.65};
  assert.equal(seat(f.context)?.y,16.65);
});

test('同一次上车的坐高随玩家挂点缩放，不能把乘客原脚位直接用于变大的身体',t=>{
  const f=rail(t),seat=passengerSeat(f.domain);
  f.player.position.lastCorrection.y=f.player.position.position.y=16.65;
  f.state.wide=true;f.state.ceiling=true;
  assert.equal(seat(f.context)?.y,16.65);
  for(const [scale,expected,clear] of /** @type {const} */([[1.25,16.5,true],[2,16.05,true],[2.5,15.75,false],[1,16.65,true]])){
    f.player.attributes.attributes[0].value=f.player.body.scale=scale;
    assert.ok(Math.abs((seat(f.context)?.y??0)-expected)<1e-6,scale.toString());
    assert.equal(!!previewRail(f.domain,target,f.context).route,clear);
  }
});

test('玩家只随同一矿车的客户端位置更新，失去原乘坐关系不沿用旧坐高',t=>{
  const f=rail(t),seat=passengerSeat(f.domain);
  assert.deepEqual(seat(f.context),{x:1.5,y:16.9,z:2.5});
  f.position.x=4.5;
  assert.deepEqual(seat(f.context),{x:4.5,y:16.9,z:2.5});
  f.riding.ride={...f.riding.ride};
  assert.equal(seat(f.context),undefined);
  f.body.incarnation++;
  assert.equal(seat(f.context),undefined);
});
