import assert from 'node:assert/strict';
import { vehicleChecks } from './survivalVehicle.js';

/** @typedef {import('../../src/contracts/walking.js').Point} Point */
/** @param {import('./survivalGame.js').SurvivalGame} g */
export async function testBoat(g){
  const {command,player}=g;
  const {trace,selector:hull,rider,vector,near,identity,sameVehicle:sameBoat,interrupted,stopped,dismount,counters}=vehicleChecks(g,'boat');
  const cargo=trace.typeId===17,species=cargo?'chest_boat':'boat';
  let wood='oak';
  const target={mode:'boat',x:8.5,y:17,z:10.5,distance:0.3};
  const request={intent:'reach',...target,timeoutMs:15000};
  const preview=async(goal=target)=>(await g.call('observe_world',{intent:'route_preview',...goal})).data;
  async function heading(){
    const line=await command('data get entity '+hull+' Rotation');
    const match=line.match(/\[([-+\d.Ee]+)f, ([-+\d.Ee]+)f\]/);
    assert.ok(match,line);
    const yaw=Number(match[1]),pitch=Number(match[2]);
    assert.ok(Number.isFinite(yaw)&&pitch===0,line);
    return Math.fround(yaw);
  }
  async function pool(yaw=0,extended=false){
    await g.reset();
    trace.sent.length=trace.received.length=0;
    await command('setblock 8 17 4 stone');
    await command('tp '+player+' 8.5 18 4.5 0 25');
    if(extended){
      await command('fill 4 16 15 12 16 19 stone');
      await command('fill 4 17 4 12 17 19 stone');
      await command('fill 5 17 5 11 17 18 water[level=0]');
    }else{
      await command('fill 5 17 4 12 17 14 stone');
      await command('fill 6 17 5 11 17 13 water[level=0]');
    }
    await g.wait(async()=>{
      const p=(await rider())?.position;
      return p?.x===8.5&&p.y===18&&p.z===4.5;
    });
    for(const z of [6,8,10])assert.match(await command('execute if block 8 17 '+z+' water[level=0]'),/Test passed/);
    const items=cargo?'Items:[{Slot:0b,id:"minecraft:bread",count:3}],':'';
    await command('summon minecraft:'+species+' 8.5 17.55 6.5 {Tags:["cb_'+species+'"],Type:"'+wood+'",'+items+'Rotation:['+yaw+'f,0f]}');
    await g.afterTicks(35);
    await g.wait(async()=>{
      const motion=await vector(hull,'Motion');
      return Math.hypot(motion.x,motion.y,motion.z)<0.001;
    });
    const start=await vector();
    assert.ok(start.x===8.5&&start.z===6.5&&start.y>17&&start.y<17.89,JSON.stringify(start));
    assert.equal(await heading(),yaw);
    await stopped(start);
    assert.equal((await rider()).riding,false);assert.equal(trace.passengers.length,0);
    return identity();
  }
  /** @param {string} uuid */
  async function mount(uuid,exact=false){
    let entityRef='';
    await g.wait(async()=>{
      const page=await g.call('observe_world',{intent:'entities',shape:'sphere',radius:5,category:'vehicle',species});
      entityRef=page.data.entities.find((/** @type {any} */ row)=>row.species==='minecraft:'+species)?.entityRef;
      return !!entityRef;
    });
    const choice=exact?{entityRef}:{nearest:species,radius:5};
    const op=await g.done(await g.start('interact_entity',{intent:'mount',...choice,fixedPosition:true,timeoutMs:6000}));
    assert.equal(op.outcome,'achieved',JSON.stringify(op));
    assert.equal(op.data.mounted,true);assert.equal(op.data.sentToServer,true);assert.equal(op.data.entityRef,entityRef);
    await g.afterTicks(6);
    const start=await sameBoat(uuid);
    await stopped(start);
    assert.equal(trace.sent.length,0);
    return start;
  }
  async function remove(extended=false){
    try{
      await dismount();
    }finally{
      await command('kill '+hull);
      await command('fill 7 18 7 10 18 8 air');
      if(extended){
        await command('fill 4 17 4 12 17 19 air');
        await command('fill 4 16 15 12 16 19 air');
      }else await command('fill 5 17 4 12 17 14 air');
      await g.reset();
    }
  }
  /** @param {string} label @param {(uuid:string)=>Promise<void>} run @param {number} [yaw] */
  async function scenario(label,run,yaw=0,extended=false){
    await g.scenario(label,async()=>{
      let failure='';
      try{await run(await pool(yaw,extended));}
      catch(error){
        const server={hull:await vector().catch(()=>null),speed:await vector(hull,'Motion').catch(()=>null),
          player:await vector(player).catch(()=>null),riders:trace.passengers,writes:trace.sent.length,
          last:trace.sent.slice(-4),received:trace.received.slice(-7)};
        failure=JSON.stringify(server)+' '+(error instanceof Error?error.stack:String(error));
      }
      try{await remove(extended);}
      catch(error){failure+=' 清场失败 '+String(error);}
      if(failure)throw new Error(failure);
    });
  }
  /** @param {Point} start @param {typeof target} [goal] */
  async function refused(start,goal=target){
    const before=counters(),plan=await preview(goal);
    assert.equal(plan.mode,'boat');assert.equal(plan.route,null,JSON.stringify(plan));
    const op=await g.done(await g.start('navigate',{...request,...goal}));
    assert.equal(op.outcome,'unmet',JSON.stringify(op));
    assert.equal(op.data.arrived,false);assert.equal(op.data.sentToServer,false);
    assert.equal(trace.sent.length,0);near(await vector(),start);
    assert.deepEqual(counters(),before);
  }
  async function clearPath(){
    const plan=await preview();
    assert.equal(plan.mode,'boat');assert.equal(plan.reason,null,JSON.stringify(plan));
    assert.deepEqual(plan.target,{x:target.x,y:target.y,z:target.z});
    const stop=plan.route.at(-1);
    assert.ok(stop&&stop.x===target.x&&stop.y===target.y&&Math.abs(stop.z-target.z)<=target.distance);
    assert.equal(trace.sent.length,0);
    return stop;
  }
  /** 船先按上一刻按键划桨并移动，随后骑手发送本刻输入。第一刻静止，最后一刻正常收尾时松键。
   * @param {Point} initial @param {boolean} [interrupted] @param {number} [initialYaw] */
  function frames(initial,interrupted=false,initialYaw=0){
    const {sent}=trace,impulse=Math.fround(0.98),drag=Math.fround(0.9);
    assert.ok(sent.length>=4);assert.equal(sent.length%4,0);
    const result=[];
    let forward=0,sideways=0,previous=initial,vx=0,vz=0;
    for(let i=0;i<sent.length;i+=4){
      const paddle=sent[i],look=sent[i+1],input=sent[i+2],move=sent[i+3];
      assert.equal(paddle.name,'steer_boat');assert.equal(look.name,'look');
      assert.equal(input.name,'steer_vehicle');assert.equal(move.name,'vehicle_move');
      assert.ok(Number.isFinite(look.yaw)&&Math.abs(look.pitch)<=90);
      assert.equal(typeof look.onGround,'boolean');assert.equal(input.jump,0);
      assert.ok([-impulse,0,impulse].includes(input.sideways)&&[-impulse,0,impulse].includes(input.forward));
      assert.ok(input.sideways===0||input.forward===0);
      assert.equal(paddle.leftPaddle,forward===1||sideways===-1);
      assert.equal(paddle.rightPaddle,forward===1||sideways===1);
      if(!i){
        near(move,initial);assert.equal(move.yaw,initialYaw);assert.equal(move.pitch,0);
        assert.equal(paddle.leftPaddle,false);assert.equal(paddle.rightPaddle,false);
      }else{
        // 从独立读出的船位差分辨前进、倒退、单桨和惯性；容差覆盖原版正弦表角度量化。
        const thrust=sideways?0.005:forward===1?0.04:forward===-1?-0.005:0;
        const angle=move.yaw*Math.PI/180;
        const dx=move.x-previous.x,dz=move.z-previous.z;
        assert.ok(Math.hypot(dx-vx*drag+Math.sin(angle)*thrust,dz-vz*drag-Math.cos(angle)*thrust)<0.00001,
          JSON.stringify({frame:i/4,forward,sideways,move,previous,vx,vz}));
        vx=dx;vz=dz;
      }
      result.push({paddle,move,forward,sideways});
      forward=Math.sign(input.forward);sideways=Math.sign(input.sideways);previous=move;
    }
    if(!interrupted){assert.equal(forward,0);assert.equal(sideways,0);}
    return result;
  }
  /** 按独立的 767 线序对照完整驾驶帧，船位须和服务端同一艘船的读回相符。
   * @param {Point} initial @param {Point} actual @param {boolean} [interrupted] */
  function writes(initial,actual,interrupted=false){
    const {sent}=trace;
    let moved=false;
    for(const {paddle,move,sideways,forward} of frames(initial,interrupted)){
      assert.equal(sideways,0);
      assert.equal(paddle.leftPaddle,forward===1);assert.equal(paddle.rightPaddle,forward===1);
      assert.equal(move.yaw,0);assert.equal(move.pitch,0);
      assert.ok(Math.abs(move.x-initial.x)<0.003&&move.y>17&&move.y<17.89&&move.z>=initial.z-0.003&&move.z<13);
      if(forward===1&&move.z>initial.z)moved=true;
    }
    assert.ok(moved);
    const last=sent[sent.length-1];assert.equal(last.name,'vehicle_move');near(last,actual);
  }
  /** 船宽 1.375 格，水池占 x=[6,12)、z=[5,14)。
   * @param {Point} point */
  function afloat(point){
    const radius=1.375/2;
    assert.ok(point.x-radius>=6&&point.x+radius<=12&&point.z-radius>=5&&point.z+radius<=14,JSON.stringify(point));
  }
  /** 仅从转发器读到的单桨输入推算每刻转速和船头，单精度阻尼在转向前生效。
   * @param {Point} initial @param {Point} actual @param {number} initialYaw @param {number} direction */
  function turnWrites(initial,actual,initialYaw,direction){
    const {sent}=trace,f=Math.fround,drag=f(0.9);
    let yaw=initialYaw,spin=0,singles=0,released=false,drift=false,forward=false;
    for(const [i,input] of frames(initial,false,initialYaw).entries()){
      const {paddle,move}=input;
      if(input.sideways!==0){
        assert.equal(released,false);assert.equal(input.sideways,direction);assert.equal(input.forward,0);
        assert.equal(paddle.leftPaddle,direction===-1);assert.equal(paddle.rightPaddle,direction===1);
        singles++;
      }else{
        assert.ok([-1,0,1].includes(input.forward));
        assert.equal(paddle.leftPaddle,input.forward===1);assert.equal(paddle.rightPaddle,input.forward===1);
        if(singles>0){
          released=true;drift||=move.yaw!==yaw;forward||=input.forward===1;
        }else assert.equal(input.forward,0);
      }
      spin=f(f(spin*drag)-input.sideways);
      yaw=f(yaw+spin);
      assert.equal(move.yaw,yaw,'驾驶帧 '+i);assert.equal(move.pitch,0);
      afloat(move);assert.ok(move.y>17&&move.y<17.89);
    }
    assert.ok(singles>=2&&drift&&forward,JSON.stringify({singles,drift,forward}));
    assert.ok((initialYaw-yaw)*direction>0);
    const last=sent[sent.length-1];assert.equal(last.name,'vehicle_move');near(last,actual);
    return yaw;
  }

  if(cargo){
    async function intact(){
      assert.match(await command('data get entity '+hull+' Items[{Slot:0b,id:"minecraft:bread"}].count'),/\b3$/);
      assert.equal((await g.call('inspect_inventory',{intent:'window'})).data.window,null);
      assert.equal(trace.windowOpens,0);
    }
    await scenario('运输船不会被默认搜索选中，已有乘客时不发交互也不开箱',async uuid=>{
      const before=g.wire.interact;
      const plain=await g.done(await g.start('interact_entity',{intent:'mount',radius:5,fixedPosition:true}));
      assert.equal(plain.outcome,'unmet',JSON.stringify(plain));assert.equal(plain.data.sentToServer,false);
      const passenger='@e[type=minecraft:pig,tag=cb_cargo_rider,limit=1]';
      try{
        await command('summon minecraft:pig 8.5 18 7.5 {NoAI:1b,Silent:1b,Tags:["cb_cargo_rider"]}');
        await command('ride '+passenger+' mount '+hull);await g.wait(()=>trace.passengers.length===1);
        const op=await g.done(await g.start('interact_entity',{intent:'mount',nearest:species,radius:5,fixedPosition:true}));
        assert.equal(op.outcome,'unmet',JSON.stringify(op));assert.equal(op.data.sentToServer,false);
        assert.equal(g.wire.interact,before);assert.equal(await identity(),uuid);
        assert.equal((await rider()).riding,false);await intact();
      }finally{await command('kill '+passenger);}
    });
    for(const material of ['oak','bamboo']){
      wood=material;
      const raft=wood==='bamboo',goal=raft?{...target,x:10,z:9,distance:0.2}:target;
      await scenario(raft?'按实体引用乘竹运输筏并转向停靠，保留原箱物品':'按种类乘运输船直航停靠，骑手随单座偏移且不打开货箱',async uuid=>{
        await intact();
        const initial=await mount(uuid,raft),offset=raft?-0.1:-0.4125;
        assert.ok(Math.abs((await vector(player)).y-initial.y-offset)<0.003);
        const original=await preview(goal),before=counters();
        assert.ok(original.route?.length,JSON.stringify(original));assert.equal(trace.sent.length,0);
        const key='cargo-'+wood,args={...request,...goal},ref=await g.start('navigate',args,key);
        const op=await g.done(ref,18000);
        assert.equal(op.outcome,'achieved',JSON.stringify(op));assert.ok(op.data.arrived&&op.data.sentToServer);
        const actual=await sameBoat(uuid),count=trace.sent.length;
        assert.ok(Math.abs((await vector(player)).y-actual.y-offset)<0.003);
        assert.ok(Math.hypot(actual.x-goal.x,actual.z-goal.z)<=goal.distance);
        if(raft)assert.ok(Math.abs(turnWrites(initial,actual,0,1)-await heading())<0.003);
        else writes(initial,actual);
        near(op.data.position,actual);near({...original.route.at(-1),y:actual.y},actual);
        await stopped(actual);await intact();
        assert.equal(await g.start('navigate',args,key),ref);assert.equal((await g.recover(key)).ref,ref);
        assert.equal(trace.sent.length,count);assert.deepEqual(counters(),before);
        await dismount();await intact();
      });
    }
    return;
  }

  await scenario('未登船或水道被挡时不驾驶，邻格障碍不挡直航，首乘原船停稳后不重复发包',async uuid=>{
    await refused(await vector());
    const initial=await mount(uuid);
    await command('setblock 8 18 8 stone');await g.afterTicks(5);
    assert.match(await command('execute if block 8 18 8 stone'),/Test passed/);
    await refused(initial);await sameBoat(uuid);
    await command('setblock 8 18 8 air');await command('setblock 10 18 8 stone');await g.afterTicks(5);
    assert.match(await command('execute if block 8 18 8 air'),/Test passed/);
    assert.match(await command('execute if block 10 18 8 stone'),/Test passed/);
    const predicted=await clearPath();
    const key='boat-arrive',before=counters();
    const ref=await g.start('navigate',request,key),op=await g.done(ref,18000);
    assert.equal(op.outcome,'achieved',JSON.stringify(op));assert.equal(op.state,'completed');
    assert.equal(op.data.sentToServer,true);assert.equal(op.data.arrived,true);
    const count=trace.sent.length,actual=await sameBoat(uuid);
    assert.ok(actual.z-initial.z>=3.7&&Math.floor(actual.y)===target.y);
    assert.ok(Math.hypot(actual.x-target.x,actual.z-target.z)<=target.distance);
    writes(initial,actual);near(op.data.position,actual);near({...predicted,y:actual.y},actual);await stopped(actual);
    assert.equal(await g.start('navigate',request,key),ref);assert.equal((await g.recover(key)).ref,ref);
    assert.deepEqual((await preview()).route,[]);
    const atGoal=await g.done(await g.start('navigate',request));
    assert.equal(atGoal.outcome,'achieved',JSON.stringify(atGoal));
    assert.equal(atGoal.data.arrived,true);assert.equal(atGoal.data.sentToServer,false);
    near(atGoal.data.position,actual);await stopped(actual);near(await sameBoat(uuid),actual);
    assert.equal(trace.sent.length,count);assert.deepEqual(counters(),before);
  });
  await scenario('横向容差覆盖直航停点，圆心有障碍时沿实际航道航行一格',async uuid=>{
    const initial=await mount(uuid),goal={...target,x:11.5,z:7.5,distance:Math.hypot(3,0.1)};
    try{
      await command('setblock 11 18 7 stone');await g.afterTicks(6);
      assert.match(await command('execute if block 11 18 7 stone'),/Test passed/);
      const plan=await preview(goal),stop=plan.route?.at(-1);
      assert.deepEqual(plan.target,{x:goal.x,y:goal.y,z:goal.z});
      assert.ok(stop&&plan.route.every((/** @type {Point} */ p)=>p.x===initial.x),JSON.stringify(plan));
      assert.ok(Math.hypot(stop.x-goal.x,stop.z-goal.z)<=goal.distance);
      assert.equal(trace.sent.length,0);
      const key='boat-offset',args={...request,...goal};
      const ref=await g.start('navigate',args,key),op=await g.done(ref,18000);
      assert.equal(op.outcome,'achieved',JSON.stringify(op));
      assert.equal(op.data.sentToServer,true);assert.equal(op.data.arrived,true);
      const actual=await sameBoat(uuid),count=trace.sent.length;
      assert.ok(actual.z-initial.z>=0.9&&Math.hypot(actual.x-goal.x,actual.z-goal.z)<=goal.distance);
      writes(initial,actual);near({...stop,y:actual.y},actual);near(op.data.position,actual);await stopped(actual);
      assert.equal(await g.start('navigate',args,key),ref);assert.equal((await g.recover(key)).ref,ref);
      assert.equal(trace.sent.length,count);assert.deepEqual((await preview(goal)).route,[]);
    }finally{await command('setblock 11 18 7 air');}
  });
  for(const direction of [1,-1]){
    await scenario('木船直航遇到石墙，封闭时不动，放开'+(direction===1?'左':'右')+'侧后绕过再转回目标',async uuid=>{
      const initial=await mount(uuid),goal={...target,z:12.5,distance:0.2};
      const a=direction===1?9:5,b=direction===1?11:7;
      try{
        await command('fill 4 17 4 4 17 14 stone');
        await command('fill 5 17 5 5 17 13 water');
        await command('fill 5 18 9 11 18 9 stone');await g.afterTicks(8);
        await refused(initial,goal);await stopped(initial);
        const wide={...goal,distance:7};
        assert.deepEqual((await preview(wide)).route,[]);
        const here=await g.done(await g.start('navigate',{...request,...wide}));
        assert.equal(here.outcome,'achieved',JSON.stringify(here));assert.equal(here.data.sentToServer,false);
        near(await sameBoat(uuid),initial);assert.equal(trace.sent.length,0);
        await command('fill '+a+' 18 9 '+b+' 18 9 air');await g.afterTicks(6);
        assert.match(await command('execute if block 8 18 9 stone if block '+(8+direction*2)+' 18 9 air'),/Test passed/);
        const plan=await preview(goal);
        assert.ok(plan.route?.some((/** @type {Point} */ p)=>(p.x-initial.x)*direction>1.3),JSON.stringify(plan));
        assert.equal(trace.sent.length,0);
        const before=counters(),key='boat-around-'+direction,args={...request,...goal};
        const ref=await g.start('navigate',args,key),op=await g.done(ref,18000);
        assert.equal(op.outcome,'achieved',JSON.stringify(op));
        assert.equal(op.data.sentToServer,true);assert.equal(op.data.arrived,true);
        const actual=await sameBoat(uuid),record=frames(initial);
        assert.ok(record.length<=120);
        let headingNow=0,rotation=0,switched=false,turned=false,crossed=false;
        for(const {move,sideways} of record){
          if(sideways===direction){assert.equal(switched,false);turned=true;}
          if(sideways===-direction){assert.ok(turned);switched=true;}
          rotation=Math.fround(Math.fround(rotation*Math.fround(0.9))-sideways);
          headingNow=Math.fround(headingNow+rotation);assert.equal(move.yaw,headingNow);
          const radius=1.375/2;
          assert.ok(move.x-radius>=5&&move.x+radius<=12&&move.z-radius>=5&&move.z+radius<=14);
          if(move.z+radius>9&&move.z-radius<10){
            crossed=true;
            assert.ok((move.x-initial.x)*direction>=0.5+radius,JSON.stringify(move));
          }
        }
        assert.ok(switched&&crossed);near(record[record.length-1].move,actual);
        assert.ok(Math.hypot(actual.x-goal.x,actual.z-goal.z)<=goal.distance);near(op.data.position,actual);
        assert.ok(Math.abs((await heading())-headingNow)<0.003);await stopped(actual);
        const count=trace.sent.length;
        assert.equal(await g.start('navigate',args,key),ref);assert.equal((await g.recover(key)).ref,ref);
        assert.equal(trace.sent.length,count);assert.deepEqual(counters(),before);
        assert.match(await command('execute if block 8 18 9 stone'),/Test passed/);
      }finally{
        await command('fill 5 18 9 11 18 9 air');
        await command('fill 5 17 5 5 17 13 stone');
        await command('fill 4 17 4 4 17 14 air');
      }
    });
  }
  for(const invade of [false,true]){
    await scenario(invade?'邻近生物移到预计停点时停止推进，不另发驾驶帧':'绕开水道中的移动生物，复核实际船位和原乘客',async uuid=>{
      const initial=await mount(uuid),goal={...target,z:12.5,distance:0.2};
      const mob='@e[type=minecraft:cow,tag=cb_crossing,limit=1]';
      try{
        await command('fill 4 17 4 4 17 14 stone');await command('fill 5 17 5 5 17 13 water');
        await command('summon minecraft:cow 8.5 17.4 9.5 {NoGravity:1b,NoAI:1b,Silent:1b,Tags:["cb_crossing"],PersistenceRequired:1b}');
        await g.afterTicks(6);
        const plan=await preview(goal),turn=plan.route?.find((/** @type {Point} */ p)=>Math.abs(p.x-initial.x)>1.2);
        assert.ok(turn,JSON.stringify(plan));assert.equal(trace.sent.length,0);
        const direction=Math.sign(turn.x-initial.x);
        const before=counters(),key=invade?'crossing-stop':'crossing-sail',args={...request,...goal};
        const ref=await g.start('navigate',args,key);
        await g.wait(()=>trace.sent.length>=24);
        const x=invade?goal.x:initial.x-direction*0.5,z=invade?goal.z:9.5;
        // 传送命令把整数水平坐标定位到格心。显式保留小数点才能准确移到格线。
        await command('tp '+mob+' '+x.toFixed(1)+' 17.4 '+z.toFixed(1));
        const moved=await vector(mob);
        assert.equal(moved.x,x);assert.equal(moved.z,z);
        const op=await g.done(ref,18000);
        assert.equal(op.outcome,invade?'partial':'achieved',JSON.stringify(op));
        assert.equal(op.data.arrived,!invade);assert.equal(op.data.sentToServer,true);
        const latest=invade?await interrupted(uuid,op.data.position):await sameBoat(uuid);
        const record=frames(initial,invade),writes=trace.sent.length;
        assert.ok(record.length>0&&record.length<=120);
        if(invade){
          assert.ok(latest.z<goal.z-1.2);assert.match(op.data.message,/航道|驾驶|船/);
        }else{
          const crossed=record.filter(({move})=>Math.abs(move.z-9.5)<1.14);
          assert.ok(crossed.length>0);
          for(const {move} of crossed)assert.ok((move.x-initial.x)*direction>1.1375,JSON.stringify(move));
          assert.ok(Math.hypot(latest.x-goal.x,latest.z-goal.z)<=goal.distance);near(op.data.position,latest);
        }
        await stopped(latest);near(await sameBoat(uuid),latest);
        assert.equal(await g.start('navigate',args,key),ref);assert.equal((await g.recover(key)).ref,ref);
        assert.equal(trace.sent.length,writes);assert.deepEqual(counters(),before);
      }finally{
        await command('kill '+mob);await command('fill 5 17 5 5 17 13 stone');await command('fill 4 17 4 4 17 14 air');
      }
    });
  }
  for(const wall of [false,true]){
    await scenario(wall?'木船直航后前方新增石墙，沿原速度绕墙后回到目标':'木船直航后生物进入航道，沿原速度避让后停靠',async uuid=>{
      const initial=await mount(uuid),goal={...target,z:17.5,distance:0.2};
      const mob='@e[type=minecraft:cow,tag=cb_turn,limit=1]';
      try{
        if(!wall){
          await command('summon minecraft:cow 10.5 17.4 13.5 {NoGravity:1b,NoAI:1b,Silent:1b,Tags:["cb_turn"],PersistenceRequired:1b}');
          await g.afterTicks(6);
        }
        const before=counters(),plan=await preview(goal);
        assert.ok(plan.route?.length&&plan.route.every((/** @type {Point} */ p)=>Math.abs(p.x-initial.x)<0.001),JSON.stringify(plan));
        assert.equal(trace.sent.length,0);
        const args={...request,...goal},key=wall?'late-wall':'late-cow',ref=await g.start('navigate',args,key);
        await g.wait(()=>trace.sent.some(p=>p.name==='vehicle_move'&&p.z>initial.z+0.15));
        const underway=trace.sent.length;
        if(wall){
          await command('fill 6 18 13 8 18 13 stone');
          assert.match(await command('execute if block 8 18 13 stone'),/Test passed/);
        }else{
          await command('tp '+mob+' 8.5 17.4 13.5');
          near(await vector(mob),{x:8.5,y:17.4,z:13.5});
        }
        const op=await g.done(ref,18000),record=frames(initial,op.outcome!=='achieved');
        assert.equal(op.outcome,'achieved',JSON.stringify({op,underway,writes:trace.sent.length}));
        assert.equal(op.data.arrived,true);assert.equal(op.data.sentToServer,true);
        assert.ok(record.length<=120);
        const firstTurn=record.findIndex(frame=>frame.sideways!==0);
        assert.ok(firstTurn>0&&firstTurn*4>=underway);
        assert.ok(record.slice(1,firstTurn).every(frame=>frame.forward===1));
        const actual=await sameBoat(uuid),limit=wall?1.1875:1.1375;
        let crossed=false;
        for(const {move} of record){
          if(Math.abs(move.z-13.5)<limit){
            crossed=true;
            assert.ok((wall?1:-1)*(move.x-initial.x)>=limit,JSON.stringify(move));
          }
        }
        assert.ok(crossed&&Math.hypot(actual.x-goal.x,actual.z-goal.z)<=goal.distance);
        const last=record.at(-1);assert.ok(last);
        near(actual,op.data.position);near(actual,last.move);await stopped(actual);
        const count=trace.sent.length;
        assert.equal(await g.start('navigate',args,key),ref);assert.equal((await g.recover(key)).ref,ref);
        await g.afterTicks(6);assert.equal(trace.sent.length,count);near(await sameBoat(uuid),actual);
        assert.deepEqual(counters(),before);
      }finally{
        if(wall)await command('fill 6 18 13 8 18 13 air');
        else await command('kill '+mob);
      }
    },0,true);
  }
  await scenario('普通木船直航途中停止，保留已写出的船位，不再推进也不下船',async uuid=>{
    const initial=await mount(uuid);
    await clearPath();
    const before=counters(),ref=await g.start('navigate',request,'boat-stop');
    await g.wait(async()=>{
      if(trace.sent.some(row=>row.name==='vehicle_move'&&row.z>initial.z+0.3))return true;
      const op=(await g.call('inspect_operations',{intent:'status',operationRef:ref})).data.operation;
      assert.equal(op.outcome,undefined,JSON.stringify(op));return false;
    });
    const stop=await g.call('control_operations',{intent:'stop_motion'});
    assert.equal(stop.data.interruptedOperation?.ref,ref,JSON.stringify(stop));
    const op=await g.done(ref);
    assert.equal(op.state,'interrupted',JSON.stringify(op));
    assert.notEqual(op.outcome,'achieved');assert.notEqual(op.outcome,'unknown');
    assert.equal(op.data.sentToServer,true);assert.equal(op.data.arrived,false);
    const count=trace.sent.length,actual=await interrupted(uuid,op.data.position);
    assert.ok(actual.z>initial.z&&actual.z<target.z-target.distance);
    writes(initial,actual,true);await stopped(actual);near(await sameBoat(uuid),actual);
    assert.equal(trace.sent.length,count);assert.deepEqual(counters(),before);
  });
  await scenario('折返圆弧被直线航路外的石块挡住，船位和船头均不变',async uuid=>{
    const initial=await mount(uuid);
    await command('setblock 10 18 7 stone');await g.afterTicks(5);
    assert.match(await command('execute if block 10 18 7 stone'),/Test passed/);
    await refused(initial,{...target,x:10,z:6,distance:0.2});
    await stopped(initial);near(await sameBoat(uuid),initial);assert.equal(await heading(),0);
  });
  for(const [label,x,z,direction,yaw] of /** @type {const} */([
    ['左转斜航',10,9,1,0],['右转斜航',7,9,-1,0],['向左正侧方停靠',10.8,6.5,1,0],
    ['左转至后方',10,6,1,0],['右转至后方',7,6,-1,0],['原船掉头驶向正后方',8.5,10.5,1,-180]
  ])){
    await scenario('普通木船'+label+'，收桨后按惯性转向并停稳，同一请求不再驾驶',async uuid=>{
      const initial=await mount(uuid),initialYaw=await heading();
      assert.equal(initialYaw,yaw);
      const goal={...target,x,z,distance:0.2},before=counters(),plan=await preview(goal);
      assert.equal(plan.mode,'boat');assert.equal(plan.reason,null,JSON.stringify(plan));
      /** @type {Point[]} */const route=plan.route;
      assert.ok(route?.length>=2,JSON.stringify(plan));
      const end=route[route.length-1];
      for(const point of route){afloat(point);assert.equal(point.y,goal.y);}
      assert.ok(Math.hypot(end.x-x,end.z-z)<=goal.distance,JSON.stringify({goal,end}));
      assert.ok(route.slice(0,-1).some(p=>Math.hypot(p.x-initial.x,p.z-initial.z)>0.001&&
        Math.hypot(p.x-end.x,p.z-end.z)>0.001),JSON.stringify(route));
      assert.equal(trace.sent.length,0);assert.deepEqual(counters(),before);
      const key='boat-turn-'+x+'-'+z,args={...request,...goal};
      const ref=await g.start('navigate',args,key),op=await g.done(ref,18000);
      assert.equal(op.outcome,'achieved',JSON.stringify(op));assert.equal(op.state,'completed');
      assert.equal(op.data.sentToServer,true);assert.equal(op.data.arrived,true);
      const count=trace.sent.length,actual=await sameBoat(uuid),serverYaw=await heading();
      assert.equal(Math.floor(actual.y),goal.y);afloat(actual);
      assert.ok(Math.hypot(actual.x-x,actual.z-z)<=goal.distance,JSON.stringify({goal,actual}));
      near(op.data.position,actual);
      const expected=turnWrites(initial,actual,initialYaw,direction);
      const delta=serverYaw-expected;
      assert.ok(Math.abs(delta-360*Math.round(delta/360))<0.003,JSON.stringify({serverYaw,expected}));
      await stopped(actual);assert.equal(await heading(),serverYaw);
      assert.equal(await g.start('navigate',args,key),ref);assert.equal((await g.recover(key)).ref,ref);
      await stopped(actual);near(await sameBoat(uuid),actual);assert.equal(await heading(),serverYaw);
      assert.equal(trace.sent.length,count);assert.deepEqual(counters(),before);
    },yaw);
  }
}
