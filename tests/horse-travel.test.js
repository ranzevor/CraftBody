import test from 'node:test';
import assert from 'node:assert/strict';
import { planHorseTravel, planHorseDescent, planHorseJumpTravel } from '../src/physics/horseTravel.js';
import { finishPlayerTravel, playerMovementInput, preparePlayerTravel } from '../src/physics/playerTravel.js';

const start=Object.freeze({x:0,y:17,z:0,yaw:-13,pitch:4,riderYaw:125,riderPitch:12});
const f=Math.fround,live=()=>true;

test('平石地上首刻马头跟随原骑手视角，下一刻才推进，滑行完整到逐轴置零',()=>{
  const goal={x:0,y:17,z:0.47,distance:0.1};
  const frames=planHorseTravel(start,goal,0.225,live);
  assert.ok(frames&&Object.isFrozen(frames));
  assert.deepEqual(frames[0],{state:{x:0,y:17,z:0,yaw:125,pitch:6},yaw:0,pitch:12,forward:1});
  assert.ok(frames.every(frame=>Object.isFrozen(frame)&&Object.isFrozen(frame.state)));
  const drag=f(f(0.6)*f(0.91)),positions=[0];
  let v=f(0.225)*f(0.98),z=0;
  while(v>=0.003){z+=v;positions.push(z);v=v*drag*0.98;}
  positions.push(z);
  assert.deepEqual(frames.map(frame=>frame.state.z),positions);
  assert.ok(frames.slice(1).every(frame=>frame.forward===0&&frame.state.yaw===0&&frame.state.pitch===6));
  assert.notEqual(z,goal.z);
  assert.ok(Math.abs(z-goal.z)<=goal.distance);
});

test('制动读取上一刻的倒退键，马的反向加速度为前进的四分之一，短程可背向目标倒退',()=>{
  const brake=planHorseTravel(start,{x:0,y:17,z:0.35,distance:0.1},0.225,live);
  assert.ok(brake);
  assert.deepEqual(brake.slice(0,3).map(frame=>frame.forward),[1,-1,0]);
  const push=f(0.225)*f(0.98);
  assert.equal(brake[1].state.z,push);
  assert.equal(brake[2].state.z,push+(push*f(f(0.6)*f(0.91))*0.98-push*0.25));
  const short=planHorseTravel(start,{x:0.18,y:17,z:0,distance:0.1},0.3375,live);
  assert.ok(short);
  assert.equal(short[0].yaw,90);assert.equal(short[0].forward,-1);
  assert.equal(short[1].state.x,f(0.3375)*f(0.98)*0.25);
  assert.ok(short.every(frame=>frame.state.x>=0&&frame.state.x<=0.28));
});

test('原始脚位保留网络精度，斜线与十二格行程的逐刻结果和标准陆地动力学一致',()=>{
  const origin={...start,x:8.500244140625,z:-1.000244140625,riderYaw:390,riderPitch:-40};
  for(const [dx,dz,speed] of [[3,4,0.225],[-4,3,0.18],[-3,-4,0.25],[12,0,0.1125],[0,-12,0.3375]]){
    const goal={x:origin.x+dx,y:17,z:origin.z+dz,distance:0.2};
    const frames=planHorseTravel(origin,goal,speed,live);
    assert.ok(frames&&frames.length>2&&frames.length<=120,JSON.stringify({goal,speed}));
    assert.deepEqual(frames[0].state,{x:origin.x,y:17,z:origin.z,yaw:30,pitch:-20});
    let velocity={x:0,y:0,z:0},x=origin.x,z=origin.z;
    for(let i=1;i<frames.length;i++){
      /** @type {import('../src/physics/horseTravel.js').HorseFrame} */
      const {forward,yaw,pitch}=frames[i-1];
      /** @type {import('../src/physics/horseTravel.js').HorsePose} */
      const actual=frames[i].state;
      const input=playerMovementInput({forward:forward===1,back:forward===-1,left:false,right:false,
        jump:false,sprint:false,sneak:false},{movingSlowly:false,sneakingSpeed:0.3,usingItem:false,passenger:true});
      const damp=/** @param {number} a */a=>Math.abs(a*0.98)<0.003?0:a*0.98;
      const travel=preparePlayerTravel({velocity:{x:damp(velocity.x),y:damp(velocity.y),z:damp(velocity.z)},
        input:{x:0,y:0,z:forward<0?f(input.z*0.25):input.z},yaw,pitch:pitch/2,medium:'air',onGround:true,
        sprinting:false,flying:false,passenger:false,swimming:false,gliding:false,slowFalling:false,dolphinsGrace:false,
        climbing:false,scaffolding:false,shiftDown:false,jumping:false,powderSnowWalkable:false,fluidAbove:false,
        discardFriction:false,noGravity:false,gravity:0.08,speed,flyingSpeed:0,blockFriction:0.6,
        waterEfficiency:0,fluidHeight:0,eyeHeight:1.52,levitation:null});
      x+=travel.movement.x;z+=travel.movement.z;
      assert.deepEqual(actual,{x,y:17,z,yaw,pitch:pitch/2});
      velocity=finishPlayerTravel(travel,{velocity:{...travel.movement,y:0},horizontalCollision:false,canStepOut:()=>false,
        previousY:17,climbing:false,powderSnowWalkable:false,chunkLoaded:true,positionY:17,minY:-64});
    }
    assert.equal(Math.hypot(velocity.x,velocity.z),0);
    assert.equal(frames.at(-1)?.forward,0);
    assert.ok(Math.hypot(x-goal.x,z-goal.z)<=goal.distance);
    assert.deepEqual(frames.at(-1)?.state,frames.at(-2)?.state);
  }
});

test('下台沿从原地面阻尼过渡到空中，逐刻比对推力、五刻下落、落地制动和松键',()=>{
  const initial={...start,x:4.5,y:64,z:4.5};
  const step={axis:/** @type {const} */('z'),edge:6,half:1.396484375/2,sign:-1};
  for(const [speed,blocks] of [[0.175,3],[0.2,3],[0.225,5],[0.3375,7]]){
    const target={x:4.5,y:63,z:4.5+blocks};
    const frames=planHorseDescent(initial,target,speed,live,step);
    assert.ok(frames&&frames.length<=120);
    let y=64,z=4.5,vz=0,vy=-0.08*f(0.98),air=false,falls=0;
    for(let i=1;i<frames.length;i++){
      const key=frames[i-1].forward;
      const accel=air?f(f(speed)*f(0.1)):f(speed);
      const thrust=f((key===-1?f(-0.98)/4:key*f(0.98))*accel);
      const dz=thrust+(Math.abs(vz*0.98)<0.003?0:vz*0.98);
      vz=dz*(air?f(0.91):f(f(0.6)*f(0.91)));
      if(z-step.half>=step.edge-1e-7&&y>63){
        y=Math.max(63,y+vy*0.98);
        vy=(vy*0.98-0.08)*f(0.98);falls++;
      }
      air=y<64&&y>63;
      z+=dz;
      /** @type {import('../src/physics/horseTravel.js').HorsePose} */
      const point=frames[i].state;
      assert.equal(point.y,y);assert.equal(point.x,4.5);
      assert.ok(Math.abs(point.z-z)<1e-6,JSON.stringify({i,speed,point,z}));
    }
    assert.equal(falls,5);assert.equal(y,63);assert.ok(Math.abs(z-target.z)<=0.2);
    assert.deepEqual(frames.at(-1)?.state,frames.at(-2)?.state);
    assert.equal(planHorseDescent(initial,target,speed,()=>false,step),null);
    assert.equal(planHorseDescent(initial,target,speed,live,{...step,sign:1}),null);
    assert.equal(planHorseDescent(initial,{...target,x:4.6},speed,live,step),null);
  }
});

test('马匹腾越只使用服务端跳力，发送单次满蓄力并逐刻上升、下降和落地制动',()=>{
  const goal={x:0,y:17,z:4,distance:0.2},frames=planHorseJumpTravel(start,goal,0.225,0.7,live,2);
  assert.ok(frames&&frames.length<=120);
  assert.deepEqual(frames.filter(frame=>frame.jumpPower).map(frame=>frame.jumpPower),[100]);
  assert.equal(frames[0].pitch,start.riderPitch);assert.equal(frames[0].state.pitch,f(start.riderPitch*0.5));
  assert.equal(frames[2].state.y,17);assert.ok(frames[3].state.y>17);
  const peak=Math.max(...frames.map(frame=>frame.state.y));
  assert.ok(peak>19&&peak<23);
  assert.ok(frames.some((frame,index)=>index>3&&frame.state.y<peak&&frame.state.y>17));
  const end=frames.at(-1),prior=frames.at(-2);assert.ok(end&&prior);
  assert.equal(end.state.y,17);assert.equal(end.forward,0);
  assert.deepEqual(end.state,prior.state);
  assert.ok(Math.hypot(end.state.x-goal.x,end.state.z-goal.z)<=goal.distance);
  for(const bad of [0.399,1.001,NaN,Infinity])assert.equal(planHorseJumpTravel(start,goal,0.225,bad,live,2),null);
  assert.equal(planHorseJumpTravel(start,{...goal,y:18},0.225,0.7,live,2),null);
  assert.equal(planHorseJumpTravel(start,goal,0.225,0.7,()=>false,2),null);
});

test('转角间保留骑手末次已发视角，两轴滑停后才重新推进，绕行共用十二格和一百二十刻',()=>{
  const goal={x:0,y:17,z:6,distance:0.15};
  const bends=[{x:2,y:17,z:1.5},{x:2,y:17,z:4.5}];
  const journey=planHorseTravel(start,goal,0.2,live,bends);
  assert.ok(journey&&journey.length<=120);
  let turns=0,length=0;
  for(let i=1;i<journey.length;i++){
    /** @type {import('../src/physics/horseTravel.js').HorseFrame} */const a=journey[i-1];
    /** @type {import('../src/physics/horseTravel.js').HorseFrame} */const b=journey[i];
    assert.equal(b.state.yaw,a.yaw);assert.equal(b.state.pitch,f(a.pitch*0.5));
    const d=Math.hypot(a.state.x-b.state.x,a.state.z-b.state.z);
    length+=d;
    if(a.yaw!==b.yaw){
      turns++;assert.equal(d,0);assert.equal(a.forward,0);
    }
  }
  assert.equal(turns,2);assert.ok(length<=12);
  assert.equal(planHorseTravel(start,goal,0.2,live,[{x:6,y:17,z:0},{x:6,y:17,z:6}]),null);
  assert.equal(planHorseTravel(start,goal,0.035,live,bends),null);
  assert.equal(planHorseTravel(start,goal,0.2,live,[{...bends[0],y:17.5}]),null);
});

test('已在半径内不签发帧，失效、跨层、超距、步幅不适合与预演超限均不交付前缀',()=>{
  const goal={x:0,y:17,z:3};
  const here=planHorseTravel(start,{...goal,z:0.2},0.2,live);
  assert.deepEqual(here,[]);assert.ok(Object.isFrozen(here));
  for(const bad of [{y:18},{z:12.0001},{x:Infinity},{distance:0.09},{distance:8.1}]){
    assert.equal(planHorseTravel(start,{...goal,...bad},0.2,live),null);
  }
  for(const speed of [0,-1,NaN,Infinity,0.0001,1025])assert.equal(planHorseTravel(start,goal,speed,live),null);
  assert.equal(planHorseTravel(start,{...goal,z:0.15,distance:0.1},2,live),null);
  assert.equal(planHorseTravel({...start,y:17.5},{...goal,y:17.5},0.2,live),null);
  assert.equal(planHorseTravel({...start,riderYaw:NaN},goal,0.2,live),null);
  let checks=0;
  assert.equal(planHorseTravel(start,goal,0.2,()=>++checks!==4),null);
  assert.equal(checks,4);
  assert.equal(planHorseTravel(start,{...goal,z:0},0.2,()=>false),null);
});
