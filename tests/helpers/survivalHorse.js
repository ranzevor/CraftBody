import assert from 'node:assert/strict';
import { testMounts, vehicleChecks } from './survivalVehicle.js';

/** @param {import('./survivalGame.js').SurvivalGame} g */
export async function testCamel(g){
  const {command,player}=g;
  const {species}=testMounts.find(m=>m.species==='camel')??assert.fail('缺少本场骆驼类型');
  const {trace,selector,rider,near,identity,sameVehicle,stopped}=vehicleChecks(g,species);
  const target={mode:'camel',x:8.5,y:17,z:13.5,distance:0.2};
  /** @param {object} [goal] */
  const preview=async(goal=target)=>(await g.call('observe_world',{intent:'route_preview',...goal})).data;
  await g.scenario('无驯服状态的骆驼上车与同高直线导航',async()=>{
    await g.reset();trace.sent.length=trace.received.length=0;
    const spawned=await command('summon minecraft:camel 8.5 17 10.5 {NoAI:1b,Tags:["cb_camel"],SaddleItem:{id:"minecraft:saddle",count:1},Rotation:[0f,0f]}');
    assert.match(spawned,/Summoned new Camel/i,spawned);
    await g.wait(async()=>{
      const age=await g.command('time query gametime'),changed=await command('data get entity '+selector+' LastPoseTick');
      const current=age.match(/(-?\d+)\s*$/),pose=changed.match(/:\s*(-?\d+)L?\s*$/i);
      assert.ok(current&&pose,JSON.stringify({age,changed}));
      return Number(current[1])-Number(pose[1])>=80;
    },15000);
    await command('tp '+selector+' 8.5 17 10.5 0 0');
    await command('tp '+player+' 8.5 17 10.5 0 0');
    await g.afterTicks(6);
    await g.wait(async()=>{
      const page=await g.call('observe_world',{intent:'entities',shape:'sphere',radius:5,category:'mob',species});
      return page.data.entities.some((/** @type {any} */row)=>row.species==='minecraft:'+species);
    });
    assert.equal(trace.passengersKnown,false,JSON.stringify(trace.received));
    assert.deepEqual(trace.passengers,[]);
    const saddle=await command('data get entity '+selector+' SaddleItem');
    assert.ok(saddle.includes('minecraft:saddle'),saddle);
    let mount;
    for(let attempt=0;attempt<3;attempt++){
      mount=await g.done(await g.start('interact_entity',{intent:'mount',nearest:'camel',radius:5,fixedPosition:true,timeoutMs:6000}));
      if(mount.outcome==='achieved')break;
      assert.equal(mount.outcome,'unmet',JSON.stringify(mount));
      assert.equal(mount.data.sentToServer,false);
      assert.ok(['角色或乘坐状态尚未同步，请重新查看。','角色或原载具状态已改变，请重新观察。'].includes(mount.data.message));
      if(attempt<2)await g.afterTicks(6);
    }
    const context=(await g.call('get_game_context',{intent:'player'})).data.player;
    const inventory=(await g.call('inspect_inventory',{intent:'inventory'})).data.inventory;
    assert.equal(mount?.outcome,'achieved',JSON.stringify({mount,age:await command('time query gametime'),
      player:{gameMode:context?.gameMode,riding:context?.riding,position:context?.position},
      inventory:{selectedHotbarSlot:inventory?.selectedHotbarSlot,cursor:inventory?.cursor,
        occupied:inventory?.slots?.filter((/** @type {any} */slot)=>slot.status!=='empty').length},
      received:trace.received}));
    assert.equal(mount.data.mounted,true);assert.equal(mount.data.sentToServer,true);
    await command('data merge entity '+selector+' {NoAI:0b}');
    await command('attribute '+selector+' minecraft:generic.movement_speed base set 0.09');
    assert.match(await command('attribute '+selector+' minecraft:generic.movement_speed get'),/0\.09/);
    await g.afterTicks(6);
    const start=await sameVehicle(await identity());await stopped(start);
    const route=await preview();
    assert.equal(route.mode,'camel');assert.ok(route.route,JSON.stringify(route));
    const before=trace.sent.length,operation=await g.done(await g.start('navigate',{intent:'reach',...target,timeoutMs:15000}));
    assert.equal(operation.outcome,'achieved',JSON.stringify({operation,trace:trace.sent.slice(before),received:trace.received.slice(-20)}));
    assert.equal(operation.data.arrived,true);assert.equal(operation.data.sentToServer,true);
    const actual=await sameVehicle(await identity());near(actual,operation.data.position);
    const writes=trace.sent.slice(before);
    assert.ok(writes.some(packet=>packet.name==='steer_vehicle'));
    assert.ok(writes.some(packet=>packet.name==='vehicle_move'));
    assert.equal(writes.some(packet=>packet.name==='entity_action'),false,JSON.stringify(writes));
    assert.ok(writes.filter(packet=>packet.name==='steer_vehicle').every(packet=>packet.jump===0),JSON.stringify(writes));
    await stopped(actual);assert.equal((await rider()).riding,true);
    const roof={mode:'camel',x:8.5,y:17,z:14.5,distance:0.2},roofBefore=trace.sent.length;
    await command('setblock 8 20 14 minecraft:stone');
    try{
      assert.match(await command('execute if block 8 20 14 minecraft:stone'),/Test passed/);
      await g.afterTicks(6);
      const plan=await preview(roof);
      assert.equal(plan.route,null,JSON.stringify(plan));assert.equal(plan.reason,'obstructed',JSON.stringify(plan));
      const refused=await g.done(await g.start('navigate',{intent:'reach',...roof,timeoutMs:8000}));
      assert.equal(refused.outcome,'unmet',JSON.stringify(refused));
      assert.equal(refused.data.sentToServer,false);
      assert.equal(trace.sent.length,roofBefore);
    }finally{await command('setblock 8 20 14 air');}
  });
  await g.scenario('已有乘客的骆驼不发送第二次乘坐交互',async()=>{
    await g.reset();trace.sent.length=trace.received.length=0;trace.passengers=[];trace.passengersKnown=false;
    await command('kill @e[type=minecraft:camel,tag=cb_camel]');
    await g.wait(async()=>trace.entityId===null);
    await g.afterTicks(60);
    const spawned=await command('summon minecraft:camel 8.5 17 10.5 {Tags:["cb_camel"],SaddleItem:{id:"minecraft:saddle",count:1}}');
    assert.match(spawned,/Summoned new Camel/i,spawned);
    /** @type {any} */let empty;
    await g.wait(async()=>{
      const page=await g.call('observe_world',{intent:'entities',shape:'sphere',radius:5,category:'mob',species});
      empty=page.data.entities.find((/** @type {any} */row)=>row.species==='minecraft:'+species);
      return !!empty;
    });
    assert.ok(empty);
    const pig=await command('summon minecraft:pig 8.5 18 10.5 {NoAI:1b,Silent:1b,Tags:["cb_camel_passenger"]}');
    assert.match(pig,/Summoned new Pig/i,pig);
    const ridden=await command('ride @e[type=minecraft:pig,tag=cb_camel_passenger,limit=1] mount '+selector);
    assert.match(ridden,/Started riding/i,ridden);
    assert.match(await command('execute as @e[type=minecraft:pig,tag=cb_camel_passenger,limit=1] on vehicle if entity '+selector),/Test passed/);
    await g.wait(()=>trace.entityId!==null&&trace.passengersKnown&&trace.passengers.length>0);
    const serverPassengers=await command('data get entity '+selector+' Passengers');
    assert.ok(trace.passengersKnown&&trace.passengers.length>0,JSON.stringify({trace:trace.received,
      passengers:trace.passengers,serverPassengers}));
    assert.equal(trace.passengers.length,1,JSON.stringify({trace:trace.received,serverPassengers}));
    assert.notEqual(trace.passengers[0],trace.localEntityId);
    const before=g.wire.interact,operation=await g.done(await g.start('interact_entity',
      {intent:'mount',entityRef:empty.entityRef,fixedPosition:true,timeoutMs:6000}));
    assert.equal(operation.outcome,'unmet',JSON.stringify(operation));
    assert.equal(operation.data.sentToServer,false);
    assert.match(operation.data.message,/状态已改变|乘客|空位/);
    assert.equal(g.wire.interact,before);
  });
}

/** @typedef {import('../../src/contracts/walking.js').Point} Point */
/** @param {import('./survivalGame.js').SurvivalGame} g @param {boolean} [jumpOnly] */
export async function testHorse(g,jumpOnly=false){
  const {command,player}=g;
  const {species,animal}=testMounts.find(m=>m.typeId===g.horse?.typeId)??assert.fail('缺少本场坐骑');
  const {trace,selector,rider,vector,near,identity,sameVehicle,interrupted,stopped,dismount,counters}=vehicleChecks(g,species);
  const target={mode:'horse',x:8.5,y:17,z:13.5,distance:0.2};
  const request={intent:'reach',...target,timeoutMs:15000};
  const ride={intent:'mount',nearest:species,radius:5,fixedPosition:true,timeoutMs:6000};
  const preview=async(goal=target)=>(await g.call('observe_world',{intent:'route_preview',...goal})).data;
  const speed='attribute '+selector+' minecraft:generic.movement_speed ';
  /** @param {boolean} saddled */
  async function stable(saddled){
    await g.reset();
    trace.sent.length=trace.received.length=0;
    const gear=saddled?',SaddleItem:{id:"minecraft:saddle",count:1}':'';
    await command('summon minecraft:'+species+' 8.5 17 10.5 {Tags:["cb_'+species+'"],Tame:1b,Rotation:[0f,0f]'+gear+'}');
    // 等待骑手期间固定地面位置。上马后恢复正常移速并核对服务端属性。
    await command(speed+'base set 0');
    await command('tp '+selector+' 8.5 17 10.5 0 0');
    await g.afterTicks(6);
    await g.wait(async()=>{
      const page=await g.call('observe_world',{intent:'entities',shape:'sphere',radius:5,category:'mob',species});
      return page.data.entities.some((/** @type {any} */ row)=>row.species==='minecraft:'+species);
    });
    assert.match(await command('data get entity '+selector+' Tame'),/1b$/);
    const gearRead=await command('data get entity '+selector+' SaddleItem');
    assert.equal(gearRead.includes('minecraft:saddle'),saddled,gearRead);
    near(await vector(),{x:8.5,y:17,z:10.5});
    assert.equal((await rider()).riding,false);assert.equal(trace.passengers.length,0);
    return identity();
  }
  /** @param {string} label @param {(uuid:string)=>Promise<void>} run @param {boolean} [saddled] */
  async function scenario(label,run,saddled=true){
    await g.scenario(label.replaceAll('马匹','坐骑').replaceAll('马',animal),async()=>{
      let failure='';
      try{await run(await stable(saddled));}
      catch(error){
        const state={horse:await vector().catch(()=>null),speed:await vector(selector,'Motion').catch(()=>null),
          player:await vector(player).catch(()=>null),riders:trace.passengers,writes:trace.sent.length,
          sent:trace.sent.slice(-3),received:trace.received.slice(-13)};
        failure=JSON.stringify(state)+' '+(error instanceof Error?error.stack:String(error));
      }
      try{
        await dismount();
      }catch(error){failure+=' 下马失败 '+String(error);}
      await command('kill '+selector);
      // 马死亡后仍有一段实体退场时间，上一匹未移除时会挤开下一匹。
      await g.wait(async()=>trace.entityId===null);
      await command('setblock 8 19 12 air');
      await command('setblock 10 19 12 air');
      await g.reset();
      if(failure)throw new Error(failure);
    });
  }
  /** @param {string} uuid @param {number} [value] */
  async function mount(uuid,value=0.2){
    const before=g.wire.interact;
    const op=await g.done(await g.start('interact_entity',ride));
    assert.equal(op.outcome,'achieved',JSON.stringify(op));
    assert.equal(op.data.mounted,true);assert.equal(op.data.sentToServer,true);
    assert.equal(g.wire.interact,before+1);
    await command(speed+'base set '+value);
    assert.ok((await command(speed+'get')).endsWith(String(value)));
    await g.afterTicks(6);
    const start=await sameVehicle(uuid);
    await stopped(start);assert.equal(trace.sent.length,0);
    return start;
  }
  /** @param {Point} start @param {typeof target} [goal] */
  async function blocked(start,goal=target){
    const before=counters(),plan=await preview(goal);
    assert.equal(plan.mode,'horse');assert.equal(plan.route,null,JSON.stringify(plan));
    const op=await g.done(await g.start('navigate',{...request,...goal}));
    assert.equal(op.outcome,'unmet',JSON.stringify(op));
    assert.equal(op.data.arrived,false);assert.equal(op.data.sentToServer,false);
    assert.equal(trace.sent.length,0);near(await vector(),start);
    assert.deepEqual(counters(),before);
  }
  /** @param {string} reason */
  async function refused(reason){
    const before=g.wire.interact;
    const op=await g.done(await g.start('interact_entity',ride));
    assert.equal(op.outcome,'unmet',JSON.stringify(op));
    assert.equal(op.data.sentToServer,false);
    assert.ok(op.data.message.includes(reason),JSON.stringify(op));
    assert.equal((await rider()).riding,false);assert.equal(trace.passengers.length,0);
    assert.equal(g.wire.interact,before);assert.equal(trace.sent.length,0);
  }
  /** 每帧按先前收到的按键和视角独立计算马的水平动力，消息中的本刻输入要到下一帧才生效。
   * @param {Point} initial @param {Point} actual @param {number} movementSpeed @param {boolean} [interrupted] @param {number} [ledge] @param {boolean} [descending] */
  function frames(initial,actual,movementSpeed,interrupted=false,ledge,descending=false){
    const {sent,initialView}=trace,f=Math.fround,impulse=f(0.98),drag=f(f(0.6)*f(0.91));
    assert.ok(initialView&&sent.length>=6);assert.equal(sent.length%3,0);
    let view=initialView,forward=0,previous=initial,vx=0,vz=0,backwards=false;
    let falling=0,vy=-0.08*f(0.98);
    for(let i=0;i<sent.length;i+=3){
      const look=sent[i],input=sent[i+1],move=sent[i+2];
      assert.equal(look.name,'look');assert.equal(input.name,'steer_vehicle');assert.equal(move.name,'vehicle_move');
      assert.ok(Number.isFinite(look.yaw)&&Math.abs(look.pitch)<=90);
      assert.equal(typeof look.onGround,'boolean');assert.equal(input.jump,0);assert.equal(input.sideways,0);
      assert.ok([-impulse,0,impulse].includes(input.forward));
      const air=falling>0&&previous.y>initial.y-1;
      if(descending&&ledge!==undefined){
        let y=previous.y;
        if(y>initial.y-1&&previous.z-1.396484375/2>=ledge-1e-7){
          y=Math.max(initial.y-1,y+vy*0.98);
          vy=(vy*0.98-0.08)*f(0.98);falling++;
        }
        assert.equal(move.y,y,JSON.stringify({frame:i/3,previous,move}));
      }else{
        const upper=ledge!==undefined&&move.z+1.396484375/2>ledge+1e-7;
        assert.equal(move.y,initial.y+Number(upper));
      }
      assert.equal(move.pitch,f(view.pitch*0.5));
      assert.ok(Math.abs((move.yaw-view.yaw)%360)<0.00001,JSON.stringify({move,view}));
      const acceleration=air?f(f(movementSpeed)*f(0.1)):f(movementSpeed);
      const yaw=move.yaw*Math.PI/180,thrust=acceleration*(forward<0?forward/4:forward);
      const dx=move.x-previous.x,dz=move.z-previous.z;
      assert.ok(Math.hypot(dx-vx+Math.sin(yaw)*thrust,dz-vz-Math.cos(yaw)*thrust)<0.00005,
        JSON.stringify({frame:i/3,forward,move,previous,vx,vz}));
      const resistance=air?f(0.91):drag;
      vx=dx*resistance*0.98;vz=dz*resistance*0.98;
      if(Math.abs(vx)<0.003)vx=0;
      if(Math.abs(vz)<0.003)vz=0;
      if(forward<0)backwards=true;
      forward=input.forward;previous=move;view=look;
    }
    if(!interrupted){assert.equal(forward,0);assert.equal(vx,0);assert.equal(vz,0);}
    if(descending&&!interrupted)assert.equal(falling,5);
    near(previous,actual);
    return backwards;
  }

  async function jumpScenario(){
    await scenario('服务器同步跳力后坐骑越过窄障碍，低顶拒绝并核对起跳序列和完整落点',async uuid=>{
      const initial=await mount(uuid,0.3375),jump='attribute '+selector+' minecraft:generic.jump_strength ';
      const goal={...target,z:14.5},args={...request,...goal},key=species+'-jump';
      try{
      await command(jump+'base set 0.9');
        await command('fill 7 16 15 9 16 16 stone');
        await command('fill 7 19 10 9 23 14 air');
        await command('fill 6 17 10 6 23 14 stone');
        await command('fill 10 17 10 10 23 14 stone');
      await command('setblock 8 17 12 stone');
        await g.afterTicks(6);
      assert.ok((await command(jump+'get')).endsWith('0.9'));
        await command('setblock 8 19 12 stone');await g.afterTicks(4);
        const blocked=await preview(goal);
        assert.equal(blocked.reason,'obstructed',JSON.stringify(blocked));
        const beforeRoof=trace.sent.length,blockedOp=await g.done(await g.start('navigate',args,key+'-roof'));
        assert.equal(blockedOp.outcome,'unmet',JSON.stringify(blockedOp));assert.equal(blockedOp.data.sentToServer,false);
        assert.equal(trace.sent.length,beforeRoof);
        await command('setblock 8 19 12 air');await g.afterTicks(4);
        const plan=await preview(goal);
        assert.equal(plan.reason,null,JSON.stringify(plan));assert.ok(plan.route?.length,JSON.stringify(plan));
        assert.equal(trace.sent.length,0);
        const before=counters(),ref=await g.start('navigate',args,key),op=await g.done(ref,18000);
        assert.equal(op.outcome,'achieved',JSON.stringify(op));
        assert.equal(op.data.arrived,true);assert.equal(op.data.sentToServer,true);
        const actual=await sameVehicle(uuid),moves=trace.sent.filter(p=>p.name==='vehicle_move');
        const actions=trace.sent.filter(p=>p.name==='entity_action');
        assert.deepEqual(actions.map(p=>p.actionId),['start_riding_jump','stop_riding_jump']);
        const start=trace.sent.findIndex(p=>p.name==='entity_action'&&p.actionId==='start_riding_jump');
        assert.deepEqual(trace.sent.slice(start,start+5).map(p=>p.name),
          ['entity_action','entity_action','look','steer_vehicle','vehicle_move']);
        const crossing=moves.filter(m=>m.x+1.396484375/2>8&&m.x-1.396484375/2<9&&
          m.z+1.396484375/2>12&&m.z-1.396484375/2<13);
        assert.ok(crossing.length>0,JSON.stringify({moves,actual}));
        assert.ok(crossing.every(m=>m.y>=18),JSON.stringify(crossing));
        assert.ok(Math.max(...moves.map(m=>m.y))>18);
        assert.equal(actual.y,17);assert.ok(Math.hypot(actual.x-goal.x,actual.z-goal.z)<=goal.distance,JSON.stringify(actual));
        near(actual,op.data.position);await stopped(actual);
        const count=trace.sent.length;
        assert.equal(await g.start('navigate',args,key),ref);assert.equal((await g.recover(key)).ref,ref);
        await g.afterTicks(6);assert.equal(trace.sent.length,count);assert.deepEqual(counters(),before);
        assert.ok(initial.y===17);
      }finally{
        await command('setblock 8 17 12 air');await command('fill 7 19 10 9 23 14 air');
        await command('fill 6 17 10 6 23 14 air');await command('fill 10 17 10 10 23 14 air');
        await command('fill 7 16 15 9 16 16 dirt');
      }
    });
  }
  if(jumpOnly){await jumpScenario();return;}

  await scenario('未装鞍的成年马不发上马交互',async()=>{await refused('装鞍');},false);
  await scenario('主手持有小麦时不上马也不喂食',async()=>{
    await g.set(36,'minecraft:wheat',1);await refused('主手');
    assert.equal(await g.slot(36,'minecraft:wheat'),1);
  });
  await scenario('预览拒绝未上马和骑手头顶受阻，原马通过相邻净空，停稳后同键和原地均不重复驾驶',async uuid=>{
    await blocked(await vector());
    const initial=await mount(uuid);
    await command('setblock 8 19 12 stone');await g.afterTicks(5);
    assert.match(await command('execute if block 8 19 12 stone'),/Test passed/);
    await blocked(initial);
    await command('setblock 8 19 12 air');await command('setblock 10 19 12 stone');await g.afterTicks(5);
    assert.match(await command('execute if block 8 19 12 air'),/Test passed/);
    assert.match(await command('execute if block 10 19 12 stone'),/Test passed/);
    const before=counters(),plan=await preview();
    assert.equal(plan.mode,'horse');assert.equal(plan.reason,null,JSON.stringify(plan));
    assert.ok(plan.route.length>=2);assert.deepEqual(counters(),before);
    assert.equal(trace.sent.length,0);
    const key=species+'-arrive',ref=await g.start('navigate',request,key),op=await g.done(ref,18000);
    assert.equal(op.outcome,'achieved',JSON.stringify(op));assert.equal(op.state,'completed');
    assert.equal(op.data.sentToServer,true);assert.equal(op.data.arrived,true);
    const count=trace.sent.length,actual=await sameVehicle(uuid);
    assert.ok(op.data.message.startsWith('骑'+animal+'行程 · '),op.data.message);
    assert.ok(actual.z-initial.z>=2.8&&actual.y===target.y);
    assert.ok(Math.hypot(actual.x-target.x,actual.z-target.z)<=target.distance);
    frames(initial,actual,0.2);near(plan.route.at(-1),actual);near(op.data.position,actual);await stopped(actual);
    assert.equal(await g.start('navigate',request,key),ref);assert.equal((await g.recover(key)).ref,ref);
    assert.deepEqual((await preview()).route,[]);
    const atGoal=await g.done(await g.start('navigate',request));
    assert.equal(atGoal.outcome,'achieved',JSON.stringify(atGoal));
    assert.equal(atGoal.data.arrived,true);assert.equal(atGoal.data.sentToServer,false);
    near(atGoal.data.position,actual);await stopped(actual);near(await sameVehicle(uuid),actual);
    assert.equal(trace.sent.length,count);assert.deepEqual(counters(),before);
  });
  for(const [label,x,z,reverse] of /** @type {const} */([
    ['转向后斜穿石地',4.5,6.5,false],['背向近目标倒退小步',8.68,10.5,true]
  ])){
    await scenario('装鞍马'+label+'，按该马实际移速和上一刻按键抵达',async uuid=>{
      const initial=await mount(uuid,0.25),before=counters();
      const goal={...target,x,z,distance:0.1},plan=await preview(goal);
      assert.equal(plan.reason,null,JSON.stringify(plan));
      assert.ok(plan.route.length>0);assert.deepEqual(counters(),before);
      assert.equal(trace.sent.length,0);
      const op=await g.done(await g.start('navigate',{...request,...goal}),18000);
      assert.equal(op.outcome,'achieved',JSON.stringify(op));
      assert.equal(op.data.arrived,true);assert.equal(op.data.sentToServer,true);
      const actual=await sameVehicle(uuid),count=trace.sent.length;
      assert.ok(Math.hypot(actual.x-x,actual.z-z)<=goal.distance&&actual.y===goal.y);
      assert.ok(Math.hypot(actual.x-initial.x,actual.z-initial.z)>0.08);
      const back=frames(initial,actual,0.25);
      if(reverse){
        assert.ok(back);
        assert.ok(!trace.sent.some(p=>p.name==='steer_vehicle'&&p.forward>0));
      }
      near(op.data.position,actual);near(plan.route.at(-1),actual);await stopped(actual);
      const last=trace.sent[count-1];assert.equal(last.name,'vehicle_move');
      const rotation=await command('data get entity '+selector+' Rotation');
      const match=rotation.match(/\[([-+\d.Ee]+)f, ([-+\d.Ee]+)f\]/);
      assert.ok(match,rotation);
      assert.ok(Math.abs(Number(match[1])-last.yaw)<0.003,rotation);
      assert.deepEqual(counters(),before);assert.equal(trace.sent.length,count);
    });
  }
  for(const gap of species==='horse'?[false,true]:[false])for(const side of [-1,1]){
    const barrier=gap?'窄沟':'石墙';
    await scenario('装鞍马沿泥土、圆石、木板和草地从'+barrier+(side<0?'左边':'右边')+'绕行，冰面不出发',async uuid=>{
      const initial=await mount(uuid),goal={...target,x:14.5,z:10.5};
      try{
        for(const [x,material] of [[10,'dirt'],[11,'cobblestone'],[12,'oak_planks'],[13,'grass_block']])
          await command('fill '+x+' 16 7 '+x+' 16 13 '+material);
        await command('setblock 13 17 '+(10+side)+' short_grass');
        const end=10-side*3;
        const obstacle=gap?'11 16 10 air if block 11 15 10 dirt':'11 17 10 stone';
        await command(gap?'fill 11 16 10 11 16 '+end+' air':'fill 11 17 10 11 18 '+end+' stone');
        // 原石台止于 X=14。核对目标点中心有支撑、马身外沿悬空时不出发。
        await g.afterTicks(6);
        assert.match(await command('execute if block 14 16 10 stone if block 15 16 10 air'),/Test passed/);
        await blocked(initial,goal);
        await command('fill 15 16 7 15 16 13 stone');
        await command('setblock 14 16 10 ice');await g.afterTicks(8);
        assert.match(await command('execute if block '+obstacle+' if block 14 16 10 ice'),/Test passed/);
        await blocked(initial,goal);
        await command('setblock 14 16 10 stone');await g.afterTicks(6);
        const wide={...goal,distance:7};
        assert.deepEqual((await preview(wide)).route,[]);
        const here=await g.done(await g.start('navigate',{...request,...wide}));
        assert.equal(here.outcome,'achieved',JSON.stringify(here));assert.equal(here.data.sentToServer,false);
        near(await sameVehicle(uuid),initial);assert.equal(trace.sent.length,0);
        const before=counters(),plan=await preview(goal);
        assert.ok(plan.route?.some((/** @type {Point} */ p)=>(p.z-10.5)*side>1.2),JSON.stringify(plan));
        assert.equal(trace.sent.length,0);assert.deepEqual(counters(),before);
        const args={...request,...goal},key=species+(gap?'-ditch-':'-around-')+side;
        const ref=await g.start('navigate',args,key),op=await g.done(ref,18000);
        assert.equal(op.outcome,'achieved',JSON.stringify(op));
        assert.equal(op.data.sentToServer,true);assert.equal(op.data.arrived,true);
        const actual=await sameVehicle(uuid),count=trace.sent.length;
        frames(initial,actual,0.2);near(op.data.position,actual);near(plan.route.at(-1),actual);
        assert.ok(Math.hypot(actual.x-goal.x,actual.z-goal.z)<=goal.distance&&actual.y===goal.y);
        const half=1.396484375/2;
        let passed=false;
        for(const move of trace.sent)if(move.name==='vehicle_move'&&move.x+half>11&&move.x-half<12){
          passed=true;assert.ok((move.z-10.5)*side>=half+0.5,JSON.stringify(move));
        }
        assert.ok(passed&&count<=360);await stopped(actual);
        assert.equal(await g.start('navigate',args,key),ref);assert.equal((await g.recover(key)).ref,ref);
        assert.equal(trace.sent.length,count);assert.deepEqual(counters(),before);
        assert.match(await command('execute if block '+obstacle+' if block 13 17 '+(10+side)+' short_grass'),/Test passed/);
      }finally{
        await command('fill 11 17 7 11 18 13 air');
        await command('setblock 13 17 '+(10+side)+' air');
        await command('fill 10 16 7 14 16 13 stone');
        await command('fill 15 16 7 15 16 13 air');
      }
    });
  }
  await scenario('骑马按蹄位迈上一级完整石台，低顶或边缘无支撑时不出发',async uuid=>{
    const initial=await mount(uuid),goal={...target,y:18};
    const key=species+'-rise',args={...request,...goal};
    try{
      await command('fill 7 17 12 9 17 14 stone');
      await command('setblock 8 20 12 stone');await g.afterTicks(6);
      await blocked(initial,goal);
      await command('setblock 8 20 12 air');await command('setblock 9 17 12 air');await g.afterTicks(6);
      await blocked(initial,goal);
      await command('setblock 9 17 12 stone');await g.afterTicks(6);
      const plan=await preview(goal),before=counters();
      assert.ok(plan.route?.some((/** @type {Point} */ p)=>p.y===17)&&plan.route.at(-1).y===18,JSON.stringify(plan));
      assert.equal(trace.sent.length,0);
      const ref=await g.start('navigate',args,key),op=await g.done(ref,18000);
      assert.equal(op.outcome,'achieved',JSON.stringify(op));
      assert.equal(op.data.arrived,true);assert.equal(op.data.sentToServer,true);
      const actual=await sameVehicle(uuid),count=trace.sent.length;
      assert.ok(actual.y===18&&Math.hypot(actual.x-goal.x,actual.z-goal.z)<=goal.distance,JSON.stringify(actual));
      frames(initial,actual,0.2,false,12);
      const raised=trace.sent.find(m=>m.name==='vehicle_move'&&m.y===18);
      assert.ok(raised?.name==='vehicle_move'&&raised.z<12&&raised.z+1.396484375/2>12,JSON.stringify(raised));
      near(op.data.position,actual);near(plan.route.at(-1),actual);await stopped(actual);
      assert.deepEqual((await preview(goal)).route,[]);
      assert.equal(await g.start('navigate',args,key),ref);assert.equal((await g.recover(key)).ref,ref);
      await g.afterTicks(6);assert.equal(trace.sent.length,count);assert.deepEqual(counters(),before);
      assert.match(await command('execute if block 8 17 12 stone if block 8 17 13 stone'),/Test passed/);
    }finally{
      try{await dismount();}
      finally{await command('setblock 8 20 12 air');await command('fill 7 17 12 9 17 14 air');}
    }
  });
  for(const corner of [false,true])await scenario(corner?'骑马在两级之间停步转向，按原直角逐级返回，平台缺角时不出发':
    '骑马连续上两级并按原台面下行，中间整层滑停，后一级前方净空不足不出发',async uuid=>{
    const origin=await mount(uuid),first={...target,x:corner?11.5:8.5,z:corner?7.5:5.5,y:19};
    const roof=corner?'11 21 8':'9 21 6';
    try{
      if(corner){
        await command('fill 7 17 6 13 17 8 stone');await command('fill 10 18 6 13 18 8 stone');
        await command('setblock 9 17 8 air');await g.afterTicks(6);
        await blocked(origin,first);await command('setblock 9 17 8 stone');
      }else{
        await command('fill 7 17 4 9 17 8 stone');await command('fill 7 18 4 9 18 6 stone');
      }
      await command('setblock '+roof+' stone');await g.afterTicks(6);
      await blocked(origin,first);
      await command('setblock '+roof+' air');await g.afterTicks(6);
      for(const rising of [true,false]){
        const goal=rising?first:{...target,...origin},key=species+(corner?'-corner':'')+(rising?'-up-two':'-down-two');
        const plan=await preview(goal),start=await sameVehicle(uuid),index=trace.sent.length;
        assert.ok(plan.route?.length,JSON.stringify(plan));
        assert.deepEqual([...new Set(plan.route.map((/** @type {Point} */ p)=>p.y))],rising?[17,18,19]:[19,18,17]);
        // 返程从上一次收到的原坐骑位置出发。差量取整不构成第一帧的水平速度。
        const baseline=trace.position,viewBefore=trace.lastView;
        assert.ok(baseline&&viewBefore);
        assert.equal(baseline.y,start.y);
        if(corner)assert.ok(baseline.x===start.x||baseline.x===Math.round(start.x*4096)/4096);
        else assert.equal(baseline.x,start.x);
        assert.ok(baseline.z===start.z||baseline.z===Math.round(start.z*4096)/4096,JSON.stringify({baseline,start}));
        const before=counters(),args={...request,...goal};
        const ref=await g.start('navigate',args,key),op=await g.done(ref,18000);
        assert.equal(op.outcome,'achieved',JSON.stringify(op));
        assert.equal(op.data.arrived,true);assert.equal(op.data.sentToServer,true);
        const actual=await sameVehicle(uuid),count=trace.sent.length;
        assert.ok(Math.hypot(actual.x-goal.x,actual.z-goal.z)<=goal.distance&&actual.y===goal.y);
        near(op.data.position,actual);near(plan.route.at(-1),actual);
        assert.ok(count>index&&(count-index)%3===0&&count-index<=3*120);
        let prior=baseline,view=viewBefore,forward=0,vy=-0.08*Math.fround(0.98),vx=0,vz=0,changes=0;
        let pause=false,turned=false;
        const half=1.396484375/2;
        for(let i=index;i<count;i+=3){
          const look=trace.sent[i],input=trace.sent[i+1],move=trace.sent[i+2];
          assert.equal(look.name,'look');assert.equal(input.name,'steer_vehicle');assert.equal(move.name,'vehicle_move');
          assert.equal(input.jump,0);assert.equal(input.sideways,0);
          assert.ok(Math.abs((move.yaw-view.yaw)%360)<0.00001,JSON.stringify({move,view}));
          assert.equal(move.pitch,Math.fround(view.pitch*0.5));
          if(i===index)assert.deepEqual({x:move.x,y:move.y,z:move.z},baseline);
          assert.ok([-Math.fround(0.98),0,Math.fround(0.98)].includes(input.forward));
          const air=!Number.isInteger(prior.y),rear=prior.z-half,front=move.z-half;
          const upper=corner?prior.x+half>10+1e-7:rear<7-1e-7;
          const floor=rear>=9-1e-7?17:upper?19:18;
          const high=corner?move.x+half>10+1e-7:front<7-1e-7;
          const y=rising?17+Number(front<9-1e-7)+Number(high):Math.max(floor,prior.y+vy*0.98);
          assert.equal(move.y,y,JSON.stringify({prior,move,y}));
          vy=((y>floor?vy*0.98:0)-0.08)*Math.fround(0.98);
          if(move.y!==prior.y)changes++;
          const dx=move.x-prior.x,dz=move.z-prior.z,thrust=(forward<0?forward/4:forward)*(air?0.02:0.2);
          const yaw=move.yaw*Math.PI/180;
          assert.ok(Math.hypot(dx-vx+thrust*Math.sin(yaw),dz-vz-thrust*Math.cos(yaw))<0.00005,
            JSON.stringify({frame:(i-index)/3,prior,move,vx,vz,forward,baseline,start}));
          if(corner){
            const along=rising?-dz:-dx,across=rising?dx:dz;
            assert.ok(along>=-1e-7&&across>=-1e-7);
            if(across>1e-7){assert.ok(pause);turned=true;}
            if(turned)assert.ok(Math.abs(along)<1e-7);
          }else assert.ok(Math.abs(move.x-start.x)<0.00001);
          if(prior.y===18&&move.y===18&&dx===0&&dz===0&&move.z-half>=(corner?6:7)&&move.z+half<=9&&
            move.x-half>=7&&move.x+half<=10){
            if(corner)assert.ok(plan.route.some((/** @type {Point} */ p)=>p.y===18&&p.x===move.x&&p.z===move.z));
            pause=true;
          }
          const resistance=(air?Math.fround(0.91):Math.fround(Math.fround(0.6)*Math.fround(0.91)))*0.98;
          vx=dx*resistance;vz=dz*resistance;
          if(Math.abs(vx)<0.003)vx=0;
          if(Math.abs(vz)<0.003)vz=0;
          forward=input.forward;prior=move;view=look;
        }
        assert.equal(changes,rising?2:10);assert.ok(pause);assert.equal(turned,corner);assert.equal(vx,0);
        assert.equal(forward,0);assert.equal(vz,0);near(prior,actual);await stopped(actual);
        assert.equal(await g.start('navigate',args,key),ref);assert.equal((await g.recover(key)).ref,ref);
        await g.afterTicks(6);assert.equal(trace.sent.length,count);assert.deepEqual(counters(),before);
      }
    }finally{
      try{await dismount();}
      finally{
        await command('setblock '+roof+' air');
        await command(corner?'fill 7 17 6 13 18 8 air':'fill 7 17 4 9 18 8 air');
      }
    }
  });
  if(species==='horse')await scenario('骑马转角前后各下两级，使用圆形到达半径并按原路上行，另一侧低顶不穿行',async uuid=>{
    const origin=await mount(uuid),end={...target,x:13.5,y:13,z:5.5};
    try{
      // 封住东侧转角和中央横穿区，仅保留先向北再向东的去程。
      for(const [i,[left,right]] of [[7,9],[10,11],[12,14]].entries()){
        for(const [j,[north,south]] of [[9,11],[7,8],[4,6]].entries()){
          if(!i&&!j)continue;
          const floor=16-i-j;
          await command('fill '+left+' '+floor+' '+north+' '+right+' '+floor+' '+south+' stone');
          await command('fill '+left+' '+(floor+1)+' '+north+' '+right+' 16 '+south+' air');
        }
      }
      await command('setblock 13 17 10 stone');await command('setblock 8 17 5 stone');await g.afterTicks(6);
      const crossing=await preview(end);
      assert.ok(crossing.route?.some((/** @type {Point} */ p)=>p.y===15&&p.x>10&&p.x<12&&p.z>7&&p.z<9),JSON.stringify(crossing));
      await command('setblock 11 17 7 stone');await g.afterTicks(6);
      await blocked(origin,end);
      await command('setblock 8 17 5 air');await g.afterTicks(6);
      for(const down of [true,false]){
        const goal=down?end:{...target,...origin,distance:0.1},plan=await preview(goal);
        const key=down?'four-down':'four-up',args={...request,...goal};
        assert.ok(plan.route?.length,JSON.stringify(plan));
        assert.deepEqual([...new Set(plan.route.map((/** @type {Point} */ p)=>p.y))],down?[17,16,15,14,13]:[13,14,15,16,17]);
        const start=await sameVehicle(uuid),index=trace.sent.length,before=counters();
        near(plan.route[0],start);
        const ref=await g.start('navigate',args,key),op=await g.done(ref,18000);
        assert.equal(op.outcome,'achieved',JSON.stringify({op,plan}));
        assert.equal(op.data.arrived,true);assert.equal(op.data.sentToServer,true);
        const actual=await sameVehicle(uuid),count=trace.sent.length;
        near(op.data.position,actual);near(plan.route.at(-1),actual);
        assert.equal(actual.y,goal.y);
        assert.ok(Math.hypot(actual.x-goal.x,actual.z-goal.z)<=goal.distance,JSON.stringify({goal,actual}));
        assert.ok(count>index&&(count-index)%3===0&&count-index<=3*120);
        const half=1.396484375/2,rests=new Set();
        let prior=start,turned=false,small=false,changes=0;
        for(let i=index;i<count;i+=3){
          const look=trace.sent[i],input=trace.sent[i+1],move=trace.sent[i+2];
          assert.equal(look.name,'look');assert.equal(input.name,'steer_vehicle');assert.equal(move.name,'vehicle_move');
          assert.equal(input.jump,0);assert.equal(input.sideways,0);
          if(i===index)near(move,start);
          else{
            const along=down?prior.z-move.z:prior.x-move.x,across=down?move.x-prior.x:move.z-prior.z;
            assert.ok(along>=-1e-7&&across>=-1e-7);
            if(across>1e-7){assert.ok(rests.has(15));turned=true;}
            if(turned)assert.ok(Math.abs(along)<1e-7);
          }
          if(move.y!==prior.y){assert.ok(down?move.y<prior.y:move.y>prior.y);changes++;}
          if(prior.x===move.x&&prior.y===move.y&&prior.z===move.z&&Number.isInteger(move.y)){
            if(move.y===15)assert.ok(move.x+half<=10&&move.x-half>=7&&move.z+half<=7&&move.z-half>=4);
            rests.add(move.y);
          }
          if(turned&&input.forward<0)small=true;
          prior=move;
        }
        assert.ok(turned&&rests.has(14)&&rests.has(15)&&rests.has(16));assert.equal(changes,down?20:4);
        if(down)assert.ok(small);
        near(prior,actual);await stopped(actual);
        assert.match(await command('execute if block 13 17 10 stone if block 13 12 5 stone'),/Test passed/);
        assert.equal(await g.start('navigate',args,key),ref);assert.equal((await g.recover(key)).ref,ref);
        await g.afterTicks(6);assert.equal(trace.sent.length,count);assert.deepEqual(counters(),before);
      }
    }finally{
      try{await dismount();}
      finally{
        await command('tp '+player+' 8.5 17 10.5 0 0');
        await command('setblock 13 17 10 air');await command('setblock 8 17 5 air');await command('setblock 11 17 7 air');
        await command('fill 7 12 4 14 15 11 dirt');await command('fill 7 16 4 14 16 11 stone');
      }
    }
  });

  if(species==='horse')for(const folded of [true,false])await scenario(folded?
    '骑马通过三级折返坡道，在两个中间平台换向后返回同排的高台，再沿原路下行':
    '骑马沿三级错开的坡道连续转两个直角，在高台停稳后逐级返回',async uuid=>{
    const origin=await mount(uuid),top={...target,x:11.5,y:20,z:folded?10.5:4.5},half=1.396484375/2;
    try{
      await command('fill 7 17 6 9 17 8 stone');
      await command('fill 10 17 6 12 18 8 stone');
      await command(folded?'fill 10 17 9 12 19 11 stone':'fill 10 17 3 12 19 5 stone');
      await command('fill 10 21 6 12 21 8 stone');await g.afterTicks(6);
      await blocked(origin,top);
      await command('fill 10 21 6 12 21 8 air');await g.afterTicks(6);
      for(const rising of [true,false]){
        const goal=rising?top:{...target,...origin},key=(folded?'switchback':'offset')+(rising?'-up':'-down');
        const plan=await preview(goal),args={...request,...goal},start=await sameVehicle(uuid);
        const points=/** @type {Point[]} */(plan.route);
        assert.ok(points?.length,JSON.stringify(plan));near(points[0],start);
        assert.deepEqual([...new Set(points.map(p=>p.y))],rising?[17,18,19,20]:[20,19,18,17]);
        const pivots=points.filter((p,i)=>i>0&&i<points.length-1&&
          (points[i-1].x===p.x&&points[i+1].z===p.z||points[i-1].z===p.z&&points[i+1].x===p.x));
        assert.deepEqual(pivots.map(p=>p.y),rising?[18,19]:[19,18]);
        assert.ok(pivots[0].z===pivots[1].z&&pivots[0].z+half<=9&&pivots[0].z-half>=6);
        const before=counters(),index=trace.sent.length,ref=await g.start('navigate',args,key);
        let changedAt=0;
        if(rising&&folded){
          // 原马已在第二个平台。起点重新放上整块，后半段仍须按原路继续。
          await g.wait(async()=>{
            const p=await vector();
            if(p.y===19&&p.x>10.5)return true;
            const current=(await g.call('inspect_operations',{intent:'status',operationRef:ref})).data.operation;
            assert.equal(current.outcome,undefined,JSON.stringify({current,p}));
            return false;
          },10000);
          await command('setblock 8 17 10 stone');
          changedAt=trace.sent.length;
        }
        const op=await g.done(ref,18000);
        assert.equal(op.outcome,'achieved',JSON.stringify({op,plan}));
        assert.equal(op.data.arrived,true);assert.equal(op.data.sentToServer,true);
        const actual=await sameVehicle(uuid),count=trace.sent.length;
        assert.equal(actual.y,goal.y);assert.ok(Math.hypot(actual.x-goal.x,actual.z-goal.z)<=goal.distance);
        near(op.data.position,actual);near(points.at(-1)??assert.fail(),actual);
        assert.ok(count>index&&(count-index)%3===0&&count-index<=360);
        if(rising&&folded){
          assert.ok(changedAt>index&&count>changedAt);
          assert.match(await command('execute if block 8 17 10 stone'),/Test passed/);
          await command('setblock 8 17 10 air');await g.afterTicks(6);
        }
        let prior=points[0],turned=0,distance=0,changes=0,vy=-0.08*Math.fround(0.98);
        for(let i=index;i<count;i+=3){
          const look=trace.sent[i],input=trace.sent[i+1],move=trace.sent[i+2];
          assert.equal(look.name,'look');assert.equal(input.name,'steer_vehicle');assert.equal(move.name,'vehicle_move');
          assert.equal(input.jump,0);assert.equal(input.sideways,0);
          const dx=move.x-prior.x,dz=move.z-prior.z;
          distance+=Math.hypot(dx,dz);
          if(turned===1){assert.equal(dz,0);assert.ok(dx*(rising?1:-1)>=0);}
          else{
            const north=turned===0?folded||rising:!folded&&rising;
            assert.equal(dx,0);assert.ok(dz*(north?-1:1)>=0);
          }
          const p=rising?move:prior,east=p.x+half>10+1e-7;
          const high=folded?p.z+half>9+1e-7:p.z-half<6-1e-7;
          const floor=east?(high?20:19):p.z-half<9-1e-7?18:17;
          const y=rising?floor:Math.max(floor,prior.y+vy*0.98);
          assert.equal(move.y,y,JSON.stringify({prior,move,y}));
          vy=((y>floor?vy*0.98:0)-0.08)*Math.fround(0.98);
          if(y!==prior.y)changes++;
          const point=pivots[turned];
          if(point&&!dx&&!dz&&y===point.y&&move.x===point.x&&move.z===point.z)turned++;
          prior=move;
        }
        assert.equal(turned,2);assert.equal(changes,rising?3:15);assert.ok(distance<=12);
        near(prior,actual);await stopped(actual);
        assert.match(await command('execute if block 8 17 7 stone if block 11 18 7 stone if block 11 19 '+(folded?10:4)+' stone'),/Test passed/);
        assert.equal(await g.start('navigate',args,key),ref);assert.equal((await g.recover(key)).ref,ref);
        await g.afterTicks(6);assert.equal(trace.sent.length,count);assert.deepEqual(counters(),before);
      }
    }finally{
      try{await dismount();}
      finally{
        await command('fill 10 21 6 12 21 8 air');
        await command('fill 7 17 3 12 19 11 air');
      }
    }
  });

  const bends=species==='horse'?['bend','fold','crossing']:['bend','fold'];
  for(const shape of bends)for(const grade of [1,-1])await scenario(
    shape==='crossing'?'骑马转角前后分别越过'+(grade>0?'高台和浅沟':'浅沟和高台')+'，核对三个停点并原路返回':
    '骑马在'+(grade>0?'高台':'低台')+(shape==='fold'?'转向后反向升降，再折回同排，按原路往返':'停稳转向，再回到原来高度，按原路往返'),
    async uuid=>{
      const folded=shape==='fold',crossing=shape==='crossing';
      const origin=await mount(uuid),level=17+grade,half=1.396484375/2;
      const end=crossing?{...target,x:13.5,z:5.5}:{...target,x:folded?12.5:11.5,z:folded?10.5:7.5,y:folded?level:17};
      // 从专服实际铺设的各段台面独立求支撑，隔墙挡住从起点抄近路的行程。
      const terrain=crossing?
        [[7,10,9,12,17],[7,10,7,9,level],[7,10,4,7,17],[10,12,4,7,17-grade],[12,15,4,7,17]]:
        [[7,10,9,12,17],[7,10,6,9,level],[10,14,6,9,17]];
      if(folded)terrain.push([11,14,9,12,level]);
      /** @param {Point} p */
      const floor=p=>Math.max(...terrain.filter(([x,x2,z,z2])=>p.x+half>x+1e-7&&p.x-half<x2-1e-7&&
        p.z+half>z+1e-7&&p.z-half<z2-1e-7).map(row=>row[4]));
      const roof='fill 7 '+(level+2)+' '+terrain[1][2]+' 9 '+(level+2)+' 8 ';
      try{
        const barrier=crossing?3:5;
        await command('fill 10 17 '+(barrier+4)+' 10 19 14 stone');
        await command('fill 5 17 '+barrier+' 14 19 '+barrier+' stone');
        for(const [x,x2,z,z2,h] of terrain){
          if(h===17)continue;
          const y=Math.min(17,h);
          await command('fill '+[x,y,z,x2-1,y,z2-1,h>17?'stone':'air'].join(' '));
        }
        await command(roof+'stone');await g.afterTicks(6);await blocked(origin,end);
        await command(roof+'air');await g.afterTicks(6);
        for(const outbound of [true,false]){
          const goal=outbound?end:{...target,...origin},args={...request,...goal};
          const key=species+'-'+shape+(grade>0?'-high':'-low')+(outbound?'-out':'-back');
          const start=await sameVehicle(uuid),plan=await preview(goal),route=/** @type {Point[]} */(plan.route);
          assert.ok(route?.length,JSON.stringify(plan));near(route[0],start);
          const turns=route.filter((p,i)=>i>0&&i<route.length-1&&
            (route[i-1].x===p.x&&route[i+1].z===p.z||route[i-1].z===p.z&&route[i+1].x===p.x));
          const stages=outbound?terrain:[...terrain].reverse(),levels=stages.map(row=>row[4]);
          const stops=stages.slice(1,-1);
          assert.deepEqual(turns.map(p=>p.y),crossing?[17]:levels.slice(1,-1));
          const index=trace.sent.length,before=counters(),ref=await g.start('navigate',args,key),op=await g.done(ref,18000);
          assert.equal(op.outcome,'achieved',JSON.stringify({op,route}));
          assert.equal(op.data.arrived,true);assert.equal(op.data.sentToServer,true);
          const actual=await sameVehicle(uuid),count=trace.sent.length;
          assert.ok(count>index&&(count-index)%3===0&&count-index<=360);
          assert.ok(Math.hypot(actual.x-goal.x,actual.z-goal.z)<=goal.distance&&actual.y===goal.y);
          near(op.data.position,actual);near(route.at(-1)??assert.fail(),actual);
          let prior=route[0],vy=-0.08*Math.fround(0.98),passed=0,rests=0,up=0,down=0,length=0;
          for(let i=index;i<count;i+=3){
            const look=trace.sent[i],input=trace.sent[i+1],move=trace.sent[i+2];
            assert.equal(look.name,'look');assert.equal(input.name,'steer_vehicle');assert.equal(move.name,'vehicle_move');
            assert.equal(input.sideways,0);assert.equal(input.jump,0);
            const dx=move.x-prior.x,dz=move.z-prior.z,leg=outbound?passed:turns.length-passed;
            length+=Math.hypot(dx,dz);
            if(leg===1){assert.equal(dz,0);assert.ok(outbound?dx>=0:dx<=0);}
            else{assert.equal(dx,0);assert.ok((leg===0)===outbound?dz<=0:dz>=0);}
            const support=floor(move);assert.ok(Number.isFinite(support));
            const y=Math.max(support,prior.y+(prior.y>floor(prior)?vy*0.98:0));
            assert.equal(move.y,y,JSON.stringify({prior,move,support,y}));
            if(y>prior.y)up++;
            if(y<prior.y)down++;
            vy=((y<prior.y&&y>support?vy*0.98:0)-0.08)*Math.fround(0.98);
            if(!dx&&!dz&&prior.y===y){
              const p=turns[passed],stop=stops[rests];
              if(p&&y===p.y&&move.x===p.x&&move.z===p.z)passed++;
              if(stop&&stop[4]===y&&move.x-half>=stop[0]&&move.x+half<=stop[1]&&move.z-half>=stop[2]&&move.z+half<=stop[3]){
                assert.ok(route.some(q=>q.x===move.x&&q.z===move.z&&q.y===y));
                rests++;
              }
            }
            prior=move;
          }
          assert.equal(passed,turns.length);assert.equal(rests,stops.length);assert.ok(length<=12);
          assert.equal(up,levels.slice(1).filter((h,i)=>h>levels[i]).length);
          assert.equal(down,5*(levels.length-1-up));
          near(prior,actual);await stopped(actual);
          assert.match(await command('execute if block 8 '+(level-1)+' 7 '+(grade>0?'stone':'dirt')+
            ' if block 10 17 10 stone'),/Test passed/);
          assert.equal(await g.start('navigate',args,key),ref);assert.equal((await g.recover(key)).ref,ref);
          await g.afterTicks(6);assert.equal(trace.sent.length,count);assert.deepEqual(counters(),before);
        }
      }finally{
        try{await dismount();}
        finally{
          await command('fill 5 17 3 14 20 14 air');
          await command('fill 7 16 4 14 16 11 stone');
        }
      }
    });
  if(species==='horse')for(const extra of [false,true])for(const grade of [1,-1])await scenario(extra?
    (grade>0?'骑马连续上两级再下一级，逐段停步后返回，低顶时不出发':'骑马连续下两级再上一级，逐段停步后返回，低顶时不出发'):grade>0?
    '骑马横穿一格高的宽石台，先上后下回到同层，低顶时不出发':
    '骑马横穿一格深的浅沟，先下后上回到同层，低顶时不出发',async uuid=>{
    const initial=await mount(uuid),level=17+grade,peak=level+grade;
    const end=extra?{...target,y:level,z:3.5}:{...target,z:5.5};
    // 直接按专服铺出的各段平面与脚盒的相交范围算支撑，不使用规划器的台沿或蹄位。
    const terrain=extra?[[9,12,17],[7,9,level],[5,7,peak],[2,5,level]]:[[9,12,17],[7,9,level],[4,7,17]];
    const half=1.396484375/2;
    /** @param {number} z */
    const floorAt=z=>Math.max(...terrain.filter(([a,b])=>z+half>a+1e-7&&z-half<b-1e-7).map(row=>row[2]));
    const roof='setblock 9 '+(level+2)+' 7 ';
    try{
      await command(grade>0?'fill 4 17 7 12 17 8 stone':'fill 4 16 7 12 16 8 air');
      if(extra){
        await command(grade>0?'fill 4 17 5 12 18 6 stone':'fill 4 15 5 12 16 6 air');
        await command(grade>0?'fill 4 17 2 12 17 4 stone':'fill 4 16 2 12 16 4 air');
      }
      await command(roof+'stone');await g.afterTicks(6);
      await blocked(initial,end);
      await command(roof+'air');await g.afterTicks(6);
      for(const outbound of [true,false]){
        const goal=outbound?end:{...target,...initial},args={...request,...goal};
        const key=(extra?'steps-':'cross-')+(grade>0?'ridge':'dip')+(outbound?'-out':'-back');
        const before=counters(),start=await sameVehicle(uuid),plan=await preview(goal);
        const route=/** @type {Point[]} */(plan.route);
        assert.ok(route?.length,JSON.stringify(plan));near(route[0],start);
        const stages=(outbound?terrain:[...terrain].reverse()).map(row=>row[2]);
        assert.deepEqual([...new Set(route.map(p=>p.y))],[...new Set(stages)]);
        const index=trace.sent.length,ref=await g.start('navigate',args,key),op=await g.done(ref,18000);
        assert.equal(op.outcome,'achieved',JSON.stringify({op,route}));
        assert.equal(op.data.arrived,true);assert.equal(op.data.sentToServer,true);
        const count=trace.sent.length,actual=await sameVehicle(uuid);
        assert.ok(count>index&&(count-index)%3===0&&count-index<=360);
        near(op.data.position,actual);near(route.at(-1)??assert.fail(),actual);
        assert.equal(actual.y,goal.y);assert.ok(Math.hypot(actual.x-goal.x,actual.z-goal.z)<=goal.distance);
        const direction=outbound?-1:1,rests=new Set();
        let up=0,down=0,prior=route[0],vy=-0.08*Math.fround(0.98);
        for(let i=index;i<count;i+=3){
          const look=trace.sent[i],input=trace.sent[i+1],move=trace.sent[i+2];
          assert.equal(look.name,'look');assert.equal(input.name,'steer_vehicle');assert.equal(move.name,'vehicle_move');
          assert.equal(input.jump,0);assert.equal(input.sideways,0);
          assert.equal(move.x,start.x);assert.ok(direction*(move.z-prior.z)>=0);
          const floor=floorAt(move.z);
          const y=Math.max(floor,prior.y+(prior.y>floorAt(prior.z)?vy*0.98:0));
          assert.equal(move.y,y,JSON.stringify({grade,move,prior}));
          if(y>prior.y)up++;
          if(y<prior.y)down++;
          vy=((y<prior.y&&y>floor?vy*0.98:0)-0.08)*Math.fround(0.98);
          if(prior.y===y&&move.z===prior.z)for(const [a,b,h] of terrain.slice(1,-1)){
            if(move.z-half<a||move.z+half>b)continue;
            assert.equal(y,h);assert.ok(route.some(p=>p.x===move.x&&p.y===y&&p.z===move.z));rests.add(a);
          }
          prior=move;
        }
        assert.equal(rests.size,terrain.length-2);
        assert.equal(up,stages.slice(1).filter((h,i)=>h>stages[i]).length);
        assert.equal(down,5*(stages.length-1-up));near(prior,actual);
        await stopped(actual);
        assert.match(await command('execute if block 8 '+(level-1)+' 7 '+(grade>0?'stone':'dirt')),/Test passed/);
        assert.equal(await g.start('navigate',args,key),ref);assert.equal((await g.recover(key)).ref,ref);
        await g.afterTicks(6);assert.equal(trace.sent.length,count);assert.deepEqual(counters(),before);
      }
    }finally{
      try{await dismount();}
      finally{
        await command(roof+'air');
        if(extra){
          await command('fill 4 17 2 12 18 6 air');await command('fill 4 16 2 12 16 6 stone');
          await command('fill 4 15 5 12 15 6 dirt');
        }
        await command('fill 4 17 7 12 17 8 air');await command('fill 4 16 7 12 16 8 stone');
      }
    }
  });

  for(const vertical of species==='horse'?[false,true]:[false]){
    await scenario(vertical?'骑马离开台沿后耗尽水平速度，原地下降一级并在台下停稳':'骑马下一级石台，后缘过台沿后逐刻下落，拒绝低顶和落地空洞',async uuid=>{
      const pace=vertical?0.20926:0.2;
      const initial=await mount(uuid,pace),goal={...target,y:16,...(vertical?{z:12.6994,distance:0.1}:{})};
      const key=species+(vertical?'-drop':'-descent'),args={...request,...goal};
      try{
        await command('fill 7 15 12 9 15 14 stone');await command('fill 7 16 12 9 16 14 air');
        await command('setblock 8 19 12 stone');await g.afterTicks(6);
        await blocked(initial,goal);
        await command('setblock 8 19 12 air');await command('setblock 9 15 12 air');await g.afterTicks(6);
        await blocked(initial,goal);
        await command('setblock 9 15 12 stone');await g.afterTicks(6);
        const plan=await preview(goal),before=counters();
        assert.ok(plan.route?.[0].y===17&&plan.route.at(-1).y===16,JSON.stringify(plan));
        assert.equal(trace.sent.length,0);
        const ref=await g.start('navigate',args,key),op=await g.done(ref,18000);
        assert.equal(op.outcome,'achieved',JSON.stringify(op));
        assert.equal(op.data.arrived,true);assert.equal(op.data.sentToServer,true);
        const actual=await sameVehicle(uuid),count=trace.sent.length;
        assert.ok(actual.y===16&&Math.hypot(actual.x-goal.x,actual.z-goal.z)<=goal.distance,JSON.stringify(actual));
        frames(initial,actual,pace,false,12,true);
        if(vertical){
          const top=plan.route.filter((/** @type {Point} */ p)=>p.y===17).at(-1);
          assert.ok(top&&top.z-1.396484375/2<12&&actual.z-1.396484375/2>12);
          const airborne=trace.sent.filter(m=>m.name==='vehicle_move'&&m.y>16&&m.y<17);
          assert.equal(airborne.length,4);
          for(const m of airborne)assert.ok(m.name==='vehicle_move'&&Math.abs(m.z-actual.z)<0.001);
        }
        near(actual,op.data.position);near(actual,plan.route.at(-1));await stopped(actual);
        assert.deepEqual((await preview(goal)).route,[]);
        assert.equal(await g.start('navigate',args,key),ref);assert.equal((await g.recover(key)).ref,ref);
        await g.afterTicks(6);assert.equal(trace.sent.length,count);assert.deepEqual(counters(),before);
        assert.match(await command('execute if block 8 15 12 stone if block 8 16 13 air'),/Test passed/);
      }finally{
        try{await dismount();}
        finally{
          await command('setblock 8 19 12 air');
          await command('fill 7 16 12 9 16 14 stone');await command('fill 7 15 12 9 15 14 dirt');
        }
      }
    });
  }
  await jumpScenario();
  for(const stop of [true,false]){
    await scenario(stop?'骑马途中停止移动，保持乘坐且不补发剩余位移':'骑行途中马匹移速改变，原行程保留部分结果并停止推进',async uuid=>{
      const initial=await mount(uuid,0.125),before=counters();
      const goal={...target,z:4.5},plan=await preview(goal);
      assert.equal(plan.reason,null,JSON.stringify(plan));
      const args={...request,...goal},key=species+(stop?'-stop':'-change'),ref=await g.start('navigate',args,key);
      await g.wait(async()=>{
        if(trace.sent.some(p=>p.name==='vehicle_move'&&p.z<initial.z-0.3))return true;
        const op=(await g.call('inspect_operations',{intent:'status',operationRef:ref})).data.operation;
        assert.equal(op.outcome,undefined,JSON.stringify(op));return false;
      });
      if(stop){
        const result=await g.call('control_operations',{intent:'stop_motion'});
        assert.equal(result.data.interruptedOperation?.ref,ref,JSON.stringify(result));
      }else await command(speed+'base set 0.25');
      const op=await g.done(ref);
      if(stop)assert.equal(op.state,'interrupted',JSON.stringify(op));
      else assert.equal(op.outcome,'partial',JSON.stringify(op));
      assert.notEqual(op.outcome,'achieved');assert.notEqual(op.outcome,'unknown');
      assert.equal(op.data.sentToServer,true);assert.equal(op.data.arrived,false);
      const count=trace.sent.length,actual=await interrupted(uuid,op.data.position);
      assert.ok(actual.z<initial.z&&actual.z>goal.z+goal.distance,JSON.stringify(actual));
      frames(initial,actual,0.125,true);
      assert.equal(await g.start('navigate',args,key),ref);assert.equal((await g.recover(key)).ref,ref);
      await stopped(actual);near(await sameVehicle(uuid),actual);
      const here={...target,x:actual.x,z:actual.z};
      assert.deepEqual((await preview(here)).route,[]);
      const atGoal=await g.done(await g.start('navigate',{...request,...here}));
      assert.equal(atGoal.outcome,'achieved',JSON.stringify(atGoal));assert.equal(atGoal.data.sentToServer,false);
      near(atGoal.data.position,actual);
      assert.deepEqual(counters(),before);assert.equal(trace.sent.length,count);
    });
  }
}
