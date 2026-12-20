import test from 'node:test';
import assert from 'node:assert/strict';
import { minecraftEntityMath as trig } from '../src/adapters/minecraft/entityCollisionData.js';
import { boatDetours } from '../src/physics/boatDetour.js';
import { turnHorizon } from '../src/physics/boatTurning.js';
import { sweptAlong } from '../src/world/vehicleSweep.js';
import { stepBoat } from '../src/physics/boatTravel.js';

/** @typedef {import('../src/physics/boatTravel.js').BoatState} State */
/** @typedef {import('../src/physics/boatTravel.js').BoatInput} Input */
const surface=64+8/9;
/** @type {State} */
const boat=Object.freeze({x:0,y:64.5,z:0,yaw:0,pitch:0,vx:0,vy:0,vz:0,deltaRotation:0,inWater:true});
/** @param {State} state @param {Input} [input] @param {number} [level] */
function step(state,input={},level=surface){
  const result=stepBoat(state,input,level,trig);
  assert.ok(result);
  assert.ok(Object.isFrozen(result)&&Object.isFrozen(result.state));
  return result;
}
/** @param {State} state @param {number} ticks @param {Input} [input] */
function travel(state,ticks,input={}){
  for(let i=0;i<ticks;i++)state=step(state,input).state;
  return state;
}
/** @param {number} actual @param {number} expected */
function near(actual,expected){assert.ok(Math.abs(actual-expected)<1e-12,`${actual} 与 ${expected} 不符`);}

test('露天静水上按浸入比例回到平衡船底高度，水面在全局坐标上单精度舍入',()=>{
  const first=step(boat).state;
  near(first.y,64.5019085536859);near(first.vy,0.0019085536858938212);
  const equilibrium=Math.fround(surface)-0.65*0.5625;
  const steady=step({...boat,y:equilibrium}).state;
  near(steady.y,equilibrium);near(steady.vy,0);
  assert.ok(step({...boat,y:equilibrium+0.01}).state.vy<0);
  assert.ok(step({...boat,y:equilibrium-0.01}).state.vy>0);
  const low=Math.fround(-16+8/9);
  near(step({...boat,y:low-0.65*0.5625},{},-16+8/9).state.vy,0);
});

test('船底刚好触及水面仍在空中，下刻入水校正船高、去掉下落速度并保留水平惯性',()=>{
  const edge=step({...boat,y:Math.fround(surface),vx:0.2,deltaRotation:2}).state;
  assert.equal(edge.inWater,false);assert.equal(edge.vy,-0.04);
  assert.equal(edge.vx,0.2*Math.fround(0.9));
  const wet=step(edge).state;
  assert.equal(wet.inWater,true);near(wet.y,64.5385);assert.equal(wet.vy,0);
  assert.equal(wet.vx,edge.vx);assert.equal(wet.deltaRotation,edge.deltaRotation);
  const next=step(wet).state;
  assert.ok(next.vy<0&&next.vx<wet.vx&&next.deltaRotation<wet.deltaRotation);
  const shallow=step({...boat,y:64.4,vy:-0.15,inWater:false}).state;
  near(shallow.y,64.42738549804687);assert.equal(shallow.vy,0);
});

test('连续前进、松桨和反向制动分别保留实际速度，不能松桨即报到站',()=>{
  // 直线速度的等比和与平衡水位附近的二阶位移递推独立给出参考位置。
  const cruise=travel(boat,10,{forward:true});
  near(cruise.z,1.6552422413448904);near(cruise.vz,0.26052859296916625);
  near(cruise.y,64.52752126346884);near(cruise.vy,0.0007778491297756318);
  assert.equal(cruise.x,0);assert.equal(cruise.yaw,0);
  const coast=travel(cruise,6);
  near(coast.z,2.753899301299788);near(coast.vz,0.138455553969207);
  const rest=travel(cruise,80);
  near(rest.z,3.9994866884523095);near(rest.vz,0.000056918733595653163);
  const reverse=step(cruise,{back:true});
  assert.equal(reverse.leftPaddle,false);assert.equal(reverse.rightPaddle,false);
  near(reverse.state.vz,0.23447572746076392-Math.fround(0.005));
  assert.ok(reverse.state.z>cruise.z);assert.ok(travel(cruise,24,{back:true}).vz<0);
});

test('单桨转向使用更新后的船头角，松桨后角速度与平移继续衰减',()=>{
  const right=step(boat,{right:true});
  assert.deepEqual([right.leftPaddle,right.rightPaddle,right.state.yaw],[true,false,1]);
  near(right.state.vx,-0.00008724072540644556);near(right.state.vz,0.004999238532036543);
  const left=step(boat,{left:true});
  assert.deepEqual([left.leftPaddle,left.rightPaddle,left.state.yaw],[false,true,-1]);
  assert.ok(left.state.vx>0);
  const turn=travel(boat,8,{right:true});
  assert.equal(turn.yaw,28.742046356201172);assert.equal(turn.deltaRotation,5.695327281951904);
  near(turn.x,-0.02150320916347217);near(turn.z,0.14083105754750058);
  const glide=travel(turn,4);
  assert.equal(glide.yaw,46.369651794433594);assert.equal(glide.deltaRotation,3.736703634262085);
  near(glide.x,-0.043832345555664266);near(glide.z,0.2248724606547754);
});

test('前进双桨、反向推力和同时按键按各自输入结算，船体俯仰不参与水平推进',()=>{
  const ahead=step({...boat,yaw:90,pitch:12},{forward:true});
  assert.deepEqual([ahead.leftPaddle,ahead.rightPaddle],[true,true]);
  assert.equal(ahead.state.vx,-Math.fround(0.04));near(ahead.state.vz,0);
  assert.equal(ahead.state.pitch,12);
  const mixed=step(boat,{forward:true,left:true});
  assert.deepEqual([mixed.leftPaddle,mixed.rightPaddle],[true,true]);
  assert.equal(mixed.state.vz,Math.fround(trig.cos(Math.fround(-Math.PI/180))*Math.fround(0.04)));
  const both=step(boat,{forward:true,back:true});
  assert.equal(both.state.vz,Math.fround(Math.fround(0.04)-Math.fround(0.005)));
  assert.deepEqual(step(boat,{left:true,right:true}),step(boat));
  assert.equal(step(boat,{back:true}).state.vz,-Math.fround(0.005));
});

test('第六帧行船中绕墙先筛选预计停点，只对候选航段核对碰撞，按原惯性逐刻重演',()=>{
  const base=travel(step(boat).state,6,{forward:true});
  const goal={x:0,y:64,z:11,distance:0.2,mode:/** @type {const} */('boat')};
  const wall={minX:-2.5,minZ:6.5,maxX:0.5,maxZ:7.5};
  let probes=0;
  const curves=boatDetours(base,goal,surface,trig,1.375,(a,b)=>{
    probes++;return !sweptAlong(a,b,1.375/2,wall);
  },()=>true,6);
  const first=curves.next();assert.equal(first.done,false);
  const path=first.value;
  // 每侧最多 12 条候选。筛选前缀、候选和最终重演共同受控，不能把每种制动桨数都送进碰撞查询。
  assert.ok(probes<=36*turnHorizon,String(probes));
  assert.ok(path.length+6<=turnHorizon&&path.at(-1)?.settled);
  let state=base;
  for(const row of path){
    const next=step(state,{forward:row.forward===1,back:row.forward===-1,left:row.turn===-1,right:row.turn===1});
    assert.equal(sweptAlong(state,next.state,1.375/2,wall),false);
    assert.deepEqual(row.step,next);
    state=next.state;
  }
  assert.ok(Math.hypot(state.x,state.z-goal.z)<=goal.distance);
  const stopped=boatDetours(base,goal,surface,trig,1.375,()=>true,()=>false,6);
  assert.equal(stopped.next().done,true);
});

test('船顶浸没、未知水面和非法控制值不可作为普通水面推进，临界内仍可漂浮',()=>{
  const top=Math.fround(surface)-0.5625;
  assert.equal(stepBoat({...boat,y:top-0.00101},{},surface,trig),null);
  assert.ok(step({...boat,y:top-0.00099}).state.vy>0);
  assert.equal(stepBoat(boat,{},NaN,trig),null);
  assert.equal(stepBoat({...boat,vx:Infinity},{},surface,trig),null);
  assert.equal(stepBoat({...boat,deltaRotation:NaN},{},surface,trig),null);
  assert.equal(stepBoat(boat,{forward:/** @type {any} */(1)},surface,trig),null);
  assert.equal(stepBoat(boat,{forward:true},surface,{...trig,sin:()=>NaN}),null);
});
