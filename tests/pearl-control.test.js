import test from 'node:test';
import assert from 'node:assert/strict';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { getPlayerToolSpecs, validatePlayerParameters } from '../src/application/playerTools.js';
import { createActionResult } from '../src/contracts/action-result.js';
import { pearlGoal } from '../src/application/pearlGoal.js';
import { pearlArrival, pearlStopped } from '../src/contracts/pearl-navigation.js';
import { planPearl } from '../src/bootstrap/pearlSafety.js';
import { pearlFlight, matchesPearlPosition } from '../src/world/pearlFlight.js';
import { playerApplicationFixture } from './helpers/playerApplication.js';

const args={intent:'pearl',x:8.5,y:17,z:13.5};
test('珍珠只走专用意图，作用范围、来源与手的限制在两档目录和应用一致',()=>{
  for(const maxBytes of [15744,65536]){
    const spec=getPlayerToolSpecs({maxBytes}).find(t=>t.name==='navigate');assert.ok(spec);
    const valid=new Ajv2020({strict:true}).compile(spec.inputSchema);
    for(const input of [args,{...args,from:9,hand:'off',distance:0.1,minHealth:1},
      {...args,from:45,hand:'main',distance:8,minHealth:20,replaceOperationRef:'walk'}]){
      assert.ok(valid(input),JSON.stringify(valid.errors));assert.deepEqual(validatePlayerParameters(input,'navigate'),input);
    }
    for(const input of [{intent:'pearl'},{...args,y:17.5},{...args,minHealth:0},{...args,distance:9},
        {...args,from:8},{...args,from:46},{...args,hand:'head'},{...args,dimension:'minecraft:the_nether'},
        {...args,command:'move'},{...args,count:2},{...args,intent:'reach',hand:'off'}]){
      assert.equal(valid(input),false);assert.throws(()=>validatePlayerParameters(input,'navigate'),{code:'invalidParameters'});
    }
  }
});

test('末影珍珠按每刻阻力与重力选择落点，首段、转向和接触面一致',()=>{
  const eye={x:8.5,y:18.62,z:8.5};
  for(const dz of [2,4,8,16,32,50,-3]){
    const target={x:8.5,y:17,z:8.5+dz},trip=pearlFlight(eye,target);assert.ok(trip);
    assert.deepEqual(trip.path.at(-1),target);
    assert.ok(Math.abs(trip.path[0].y-18.52)<1e-6);
    assert.ok(Math.abs(trip.yaw)===(dz<0?180:0));
    const point=trip.path[1],first=trip.path[0];
    assert.ok(Math.abs(Math.hypot(point.z-first.z,point.y-first.y)-1.5)<1e-6);
    for(let i=2;i<trip.path.length-1;i++){
      const [a,b,c]=trip.path.slice(i-2,i+1);
      assert.ok(Math.abs(c.y-b.y-(b.y-a.y)*0.99+0.03)<1e-7);
      assert.ok(Math.abs(c.z-b.z-(b.z-a.z)*0.99)<1e-7);
    }
    assert.ok((trip.path.at(-2)?.y??0)>target.y);
  }
  for(const target of [{...eye,y:10},{...eye,z:15,y:17.5},{...eye,x:Infinity,y:17},{...eye,x:12,y:100}])
    assert.equal(pearlFlight(eye,target),null);
});

test('扣除生命按最近两种实值的较低者判定，非有限值和缺失回包均停止',()=>{
  const {request}=pearlGoal(args);
  /** @param {number|null} raw @param {number} current */
  function check(raw,current){
    const player={body:{eyePosition:null},vitals:{lastHealthInput:raw===null?null:{health:raw},client:{health:current}}};
    const domain=/** @type {Parameters<typeof planPearl>[0]} */(/** @type {unknown} */({playerPort:{snapshot:()=>player}}));
    return planPearl(domain,request,/** @type {import('../src/contracts/kernel.js').ActionContext} */({}),null);
  }
  for(const [raw,current] of [[null,20],[20,3],[3,20],[NaN,3],[6,Infinity],[NaN,NaN]]){
    assert.deepEqual(check(raw,/** @type {number} */(current)),{ok:false,reason:'health'});
  }
  assert.deepEqual(check(6,6),{ok:false,reason:'stance'});
});

test('抵达坐标须吻合服务端生成包的本次珍珠运动，匹配目标或旧落点本身不够',()=>{
  const at={x:8.5,y:18.520000003278255,z:8.5};
  const velocity={x:-54/8000,y:-4066/8000,z:11245/8000};
  const position={x:8.48632235602173,y:17.478492663143378,z:11.297216330586366};
  assert.ok(matchesPearlPosition(at,velocity,position));
  assert.equal(matchesPearlPosition(at,velocity,{...position,x:position.x+0.01}),false);
  assert.equal(matchesPearlPosition(at,velocity,args),false);
  assert.equal(matchesPearlPosition(at,{...velocity,z:-velocity.z},position),false);
  assert.equal(matchesPearlPosition(at,{...velocity,y:NaN},position),false);
});

test('落点证据不能从目标坐标猜测，偏离、未复原和未确认消耗分别表达',()=>{
  const point={x:8.5,y:17,z:10.5};
  for(const [distance,restored,expected] of /** @type {const} */([[2,true,'partial'],[3,true,'achieved'],[4,false,'partial']])){
    const goal=pearlGoal({...args,distance}),result=pearlArrival(goal.request,point,restored);
    const facts=/** @type {import('../src/contracts/pearl-navigation.js').Travel} */(result.data);
    assert.equal(goal.matches(facts,expected),false);
    assert.equal(goal.receive(point,restored),true);assert.equal(goal.receive(point,restored),false);
    assert.equal(result.outcome,expected);assert.equal(goal.matches(facts,result.outcome),true);
    assert.equal(goal.matches({...facts,position:args},expected),false);
    assert.equal(goal.matches({...facts,sentToServer:false},expected),false);
    assert.equal(goal.matches({...facts,message:'已消耗 0 颗'},expected),false);
  }
  const pending=pearlStopped('pending',true,null,true);
  assert.equal(pending.outcome,'unknown');assert.match(JSON.stringify(pending.data),/消耗未确认/);
});

test('同键只准备一次珍珠，原引用重读不按后续位置改写，未绑定的成功结果拒绝',async t=>{
  const fixture=playerApplicationFixture();t.after(fixture.close);
  let prepared=0;
  /** @param {string} name @param {object} input @param {string} requestKey */
  const call=(name,input,requestKey)=>/** @type {Promise<any>} */(fixture.application.call(name,input,{requestKey,signal:new AbortController().signal}));
  for(const valid of [true,false]){
    Object.assign(fixture.bots[0],{motionControl:{
      /** @param {import('../src/contracts/pearl-navigation.js').PearlRequest} request @param {import('../src/contracts/pearl-navigation.js').ReceivePearl} receive */
      preparePearl(request,receive){
        prepared++;
        return async()=>{
          const actual={x:8.5,y:17.25,z:12.25};
          if(valid)assert.ok(receive(actual,true));
          const good=pearlArrival(request,actual,true);
          actual.z=150;
          return createActionResult('achieved',good.data);
        };
      }}});
    const key='trip-'+valid,first=await call('navigate',args,key);
    assert.equal(first.kind,'accepted');assert.deepEqual(await call('navigate',args,key),first);
    await new Promise(resolve=>setImmediate(resolve));
    const query={intent:'status',operationRef:first.operation.ref};
    if(valid){
      const op=(await call('inspect_operations',query,'read')).data.operation;
      assert.equal(op.data.position.z,12.25);assert.equal(op.outcome,'achieved');
      await assert.rejects(call('navigate',{...args,distance:2},key),{code:'requestConflict'});
    }else await assert.rejects(call('inspect_operations',query,'bad'),{code:'invalidResult'});
  }
  assert.equal(prepared,2);
});
