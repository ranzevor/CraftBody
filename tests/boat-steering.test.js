import test from 'node:test';
import assert from 'node:assert/strict';
import { minecraftEntityMath as trig } from '../src/adapters/minecraft/entityCollisionData.js';
import { stepBoat } from '../src/physics/boatTravel.js';
import { turnBoat, headingDifference } from '../src/physics/boatTurning.js';
import { steerBoat } from '../src/physics/boatSteering.js';

/** @typedef {import('../src/physics/boatTravel.js').BoatState} State */
/** @typedef {import('../src/contracts/walking.js').WalkingTarget} Goal */
const surface=Math.fround(17+8/9),balance=surface-0.5625*0.65;
/** @type {State} */
const rest=Object.freeze({x:0,y:balance,z:0,vx:0,vy:0,vz:0,yaw:0,pitch:0,deltaRotation:0,inWater:true});
/** @param {number} z @param {number} [x] */
const goal=(z,x=0)=>({x,y:17,z,distance:0.1});

/** @param {State} start @param {Goal} target @param {boolean} [compare] */
function travel(start,target,compare=false){
  let state=start,forward=0,back=0,idle=0;
  const radius=target.distance??0.2;
  for(let tick=1;tick<=90;tick++){
    const action=steerBoat(state,target,surface,trig);
    if(!action)assert.fail('直航中断 '+JSON.stringify({tick,state,target}));
    const {step}=action;
    if(action.forward===1)forward++;
    else if(action.forward===-1)back++;
    else idle++;
    if(compare){
      const expected=stepBoat(state,{forward:action.forward===1,back:action.forward===-1},surface,trig);
      assert.deepEqual(step,expected);
      assert.ok(Object.isFrozen(action));
      assert.ok((step.state.x-state.x)*(target.x-start.x)+(step.state.z-state.z)*(target.z-start.z)>=0);
    }
    if(action.settled){
      assert.equal(action.forward,0);
      assert.deepEqual([step.leftPaddle,step.rightPaddle],[false,false]);
      assert.ok(Math.hypot(target.x-state.x,target.z-state.z)<=radius);
      assert.ok(Math.hypot(state.vx,state.vz)<=0.0005);
      assert.ok(Math.abs(state.vy)<=0.0005&&Math.abs(state.y-balance)<=0.001);
      if(compare){
        let quiet=step.state;
        for(let i=0;i<90;i++){
          const drift=stepBoat(quiet,{},surface,trig);
          assert.ok(drift);
          quiet=drift.state;
          assert.ok(Math.hypot(target.x-quiet.x,target.z-quiet.z)<=radius);
        }
        assert.ok(Math.hypot(quiet.x-state.x,quiet.z-state.z)<0.005);
      }
      return {tick,forward,back,idle,state};
    }
    state=step.state;
  }
  assert.fail('未按时停稳 '+JSON.stringify({state,target}));
}

test('最小到站半径下，每百分之一格核对一至十二格直航，含分数终点和连续反桨',()=>{
  let longest=0;
  for(let i=100;i<=1200;i++){
    const result=travel(rest,goal(i/100));
    longest=Math.max(longest,result.tick);
  }
  assert.ok(longest<=56,String(longest));
  for(const d of [1,1.001,1.234567,Math.PI,7.875,11.9999,12]){
    const result=travel(rest,goal(d),true);
    assert.ok(result.forward>0&&result.back>0&&result.idle>0);
  }
});

test('正向、反方位与斜向沿船头推进，世界坐标偏移和水面起伏不改变目标层',()=>{
  for(const yaw of [0,45,-90,90,180,-37.25]){
    const state={...rest,x:-34.5,z:123.5,y:17.6,vy:-0.02,yaw};
    const radians=yaw*Math.PI/180;
    const result=travel(state,goal(state.z+6.35*Math.cos(radians),state.x-6.35*Math.sin(radians)),true);
    assert.equal(result.state.yaw,yaw);
    assert.ok(result.tick<=65);
  }
  assert.ok(travel({...rest,y:17.4,vy:0.02},goal(1),true).tick>1);
});

test('按实际航向核对横向误差，拒绝倒向、侧航、侧滑或尚在旋转的船体',()=>{
  assert.ok(travel(rest,goal(5,0.08),true).tick>1);
  for(const target of [goal(5,0.10001),goal(-5),goal(0,4),goal(12.0001)])
    assert.equal(steerBoat(rest,target,surface,trig),null);
  for(const change of [{yaw:180},{yaw:90},{deltaRotation:0.05},{vx:0.02},{vz:-0.05}])
    assert.equal(steerBoat({...rest,...change},goal(5),surface,trig),null);
  const turned=travel({...rest,yaw:90},{x:0,y:17,z:0.15},true);
  assert.equal(turned.tick,1);assert.equal(turned.forward,0);
});

test('在半径内仍须松桨、余滑有限且高度稳定，不能以经过目标代替停稳',()=>{
  const there=steerBoat(rest,goal(-0.08),surface,trig);
  assert.equal(there?.settled,true);
  assert.equal(there?.forward,0);
  const moving=steerBoat({...rest,vz:0.004},goal(0.09),surface,trig);
  assert.equal(moving?.settled,false);
  assert.notEqual(steerBoat({...rest,vz:0.1},goal(0.08),surface,trig)?.settled,true);
  assert.notEqual(steerBoat({...rest,vz:0.0004},goal(-0.099),surface,trig)?.settled,true);
  for(const change of [{vy:0.015},{y:balance-0.07}]){
    const state={...rest,...change},first=steerBoat(state,goal(0),surface,trig);
    assert.equal(first?.settled,false);assert.equal(first?.forward,0);
    const result=travel(state,goal(0),true);
    assert.ok(result.tick>1&&result.forward===0&&result.back===0);
  }
});

test('先划单桨再滑行和推进，每刻位置、转速与方向均来自动力学，允许跨越朝向零点',()=>{
  for(const [x,z,yaw] of [[1.5,2.5,0],[-1.5,2.5,0],[2.3,0,0],[3,0,0],[0,-4,90],[-4,-2,180],[2,-3,-170],
    [2,-0.1,0],[0,-4,0],[1.5,-0.5,0],[-1.5,-0.5,0],[0,4,-180],[1.5,-2.5,0],[-1.5,-2.5,0]]){
    const initial={...rest,yaw},target={...goal(z,x),distance:0.2};
    const path=turnBoat(initial,target,surface,trig,()=>true);
    assert.ok(path,JSON.stringify({x,z,yaw}));
    assert.ok(path.length<=120&&path.at(-1)?.settled);
    let state=initial,turns=0,lastTurn=false,sliding=false;
    for(const step of path){
      const left=step.turn===-1,right=step.turn===1;
      const next=stepBoat(state,{left,right,forward:step.forward===1,back:step.forward===-1},surface,trig);
      assert.deepEqual(step.step,next);
      if(left||right)turns++;
      if(lastTurn&&!step.turn&&Math.abs(headingDifference(step.step.state.yaw,state.yaw))>0.1)sliding=true;
      lastTurn=left||right;
      state=step.step.state;
    }
    assert.ok(turns>0&&sliding);
    assert.ok(Math.abs(state.deltaRotation)<=0.01&&Math.hypot(state.vx,state.vz)<=0.0005);
    for(let i=0;i<80;i++){
      const next=stepBoat(state,{},surface,trig);assert.ok(next);
      state=next.state;
      assert.ok(Math.hypot(state.x-x,state.z-z)<=target.distance);
    }
  }
});

test('转向和折返只从静止船体开始，不能越过父期限、长度或目标层',()=>{
  const target={...goal(3,2),distance:0.2};
  for(const change of [{x:13},{y:18},{z:-12.01,x:0},{z:-4,x:0,y:18},{z:0,x:0},{distance:NaN},{distance:0}]){
    assert.equal(turnBoat(rest,{...target,...change},surface,trig,()=>true),null);
  }
  for(const change of [{vx:0.1},{vz:0.1},{deltaRotation:1},{inWater:false}]){
    assert.equal(turnBoat({...rest,...change},target,surface,trig,()=>true),null);
  }
  let count=0;
  assert.equal(turnBoat(rest,target,surface,trig,()=>++count<5),null);
  assert.equal(count,5);
});

test('拒绝水面层不符、未在水面或位移观测不完整，不改写船体状态',()=>{
  for(const y of [16,17.5,18])assert.equal(steerBoat(rest,{...goal(3),y},surface,trig),null);
  for(const change of [{y:surface},{y:surface-0.7},{inWater:false},{vx:NaN}])
    assert.equal(steerBoat({...rest,...change},goal(3),surface,trig),null);
  assert.equal(steerBoat(rest,goal(3),NaN,trig),null);
  assert.equal(steerBoat(rest,{...goal(3),distance:0.09},surface,trig),null);
  assert.equal(rest.vz,0);assert.equal(rest.z,0);
});
