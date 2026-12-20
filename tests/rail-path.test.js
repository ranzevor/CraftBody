import test from 'node:test';
import assert from 'node:assert/strict';
import { minecraftBlockRules as rules } from '../src/adapters/minecraft/blockRulesData.js';
import { railPathCurrent, track } from '../src/world/railPath.js';
import { FakeClock } from './helpers/fakeClock.js';

/** @typedef {import('../src/contracts/block-rules.js').BlockStateRule} Rule */
/** @typedef {import('../src/contracts/walking.js').Point} Point */
/** @param {string} name @param {Record<string,string>} [props] */
function block(name,props={}){
  const base=rules.stateByName?.(name);
  assert.ok(base);
  let id=base.stateId;
  while(id&&rules.stateById(id-1).name===base.name)id--;
  for(;id<rules.stateCount;id++){
    const row=rules.stateById(id);
    if(row.name!==base.name)break;
    if(Object.entries(props).every(([key,value])=>row.properties[key]===value))return row;
  }
  throw new Error('没有对应的原版方块状态。');
}
const air=block('air'),stone=block('stone'),ew='east_west',ns='north_south';
/** @param {number} x @param {number} z @param {number} [y] */
const point=(x,z,y=17)=>({x:x+0.5,y,z:z+0.5});
const start=point(0,0,17.0625);
/** @param {string} [facing] @param {boolean} [pressed] */
const button=(facing='north',pressed=false)=>block('stone_button',{face:'floor',facing,powered:String(pressed)});

function scene(){
  const clock=new FakeClock(),controller=new AbortController();
  const scope={sessionRef:'rail',epoch:1,dimensionEpoch:2,executionGeneration:3};
  const context={...scope,clock,deadlineMonoMs:100,signal:controller.signal};
  const bounds={minX:-50,minZ:-50,maxX:50,maxZ:50};
  const state={revision:1,reads:0,mixed:false,stale:false,expire:false};
  /** @type {Map<string,Rule|null>} */const blocks=new Map();
  /** @param {number} x @param {number} y @param {number} z @param {Rule|null} rule */
  function set(x,y,z,rule){blocks.set([x,y,z].join(),rule);state.revision++;}
  /** @param {number} x @param {number} z @param {string} shape @param {boolean} [power] @param {number} [y] */
  function place(x,z,shape,power,y=17){
    set(x,y-1,z,stone);
    set(x,y,z,power===undefined?block('rail',{shape,waterlogged:'false'}):
      block('powered_rail',{shape,powered:String(power),waterlogged:'false'}));
  }
  const worldPort={
    readDimension:()=>({...scope,value:{minY:-64,worldHeight:384},stateRevision:state.revision}),
    readBorder:()=>({...scope,value:{bounds},stateRevision:state.revision}),
    /** @param {Point} p */
    readBlock(p){
      assert.deepEqual(Object.keys(p).sort(),['x','y','z']);
      state.reads++;
      const key=[p.x,p.y,p.z].join(),rule=blocks.has(key)?blocks.get(key):air;
      if(state.expire)clock.advanceTo(100);
      return {...scope,dimensionEpoch:state.stale?1:2,stateRevision:state.revision+(state.mixed?1:0),
        value:rule?{rule,stateId:rule.stateId}:null};
    }
  };
  const domain=/** @type {Parameters<typeof track>[0]} */(/** @type {unknown} */({worldPort}));
  /** @param {Point} goal @param {boolean} [launch] @param {Point} [from] */
  const path=(goal,launch=false,from=start)=>track(domain,context,from,goal,launch);
  return {domain,context,bounds,state,set,place,path,controller};
}

/** @param {number} [length] */
function line(length=4){
  const f=scene();
  for(let x=0;x<=length;x++)f.place(x,0,ew,x===0||x===length?false:undefined);
  f.set(-1,17,0,stone);
  f.set(-1,18,0,button());
  return {...f,goal:point(length,0)};
}

test('原地制动无需按钮，直轨保留格心预览，24 格为行程上限',()=>{
  const f=line(24);
  const path=f.path(f.goal,true);
  assert.ok(path);
  assert.equal(path.length,24);
  assert.deepEqual(path.route,Array.from({length:24},(_,i)=>point(i+1,0)));
  assert.deepEqual(path.button,{x:-1,y:18,z:0});
  assert.deepEqual([path.sx,path.sz],[1,0]);
  assert.ok(Object.isFrozen(path.cells)&&path.cells.every(Object.isFrozen));
  const far=line(25);
  assert.equal(far.path(far.goal),null);
  assert.equal(far.state.reads,0);
  f.set(-1,18,0,air);
  const here=f.path(point(0,0),true);
  assert.ok(here);assert.deepEqual(here.route,[]);
  assert.equal(here.cells.length,1);
  f.place(0,0,ew,true);
  assert.equal(f.path(point(0,0)),null);
  assert.equal(railPathCurrent(f.domain,f.context,here,true),false);
  assert.equal(f.path({...f.goal,x:24.1}),null);
  assert.equal(f.path({...f.goal,y:17.1}),null);
});

test('四种弯轨按原入口和出口相接，反向仍可通行，弯中起步也须核对来向',()=>{
  for(const dx of [-1,1])for(const dz of [-1,1]){
    const f=scene(),goal=point(dx,dz),turn=(dz>0?'south':'north')+(dx>0?'_west':'_east');
    f.place(0,0,ew,false);f.place(dx,0,turn);f.place(dx,dz,ns,false);
    const path=f.path(goal);
    assert.ok(path);
    assert.deepEqual(path.route,[point(dx,0),goal]);
    const bend=path.cells[1];
    assert.deepEqual([bend.entryX,bend.entryZ,bend.exitX,bend.exitZ],[0.5+dx/2,0.5,0.5+dx,0.5+dz/2]);
    const back=f.path(point(0,0),false,goal);
    assert.deepEqual(back?.route,[point(dx,0),point(0,0)]);
    const middle={x:dx+0.5-dx/4,y:17.0625,z:0.5+dz/4};
    const onward=f.path(goal,false,middle);
    assert.ok(onward);
    assert.deepEqual([onward.sx,onward.sz],[0,dz]);
    f.place(0,0,ns,false);
    assert.equal(f.path(goal,false,middle),null);
    assert.equal(f.path(goal),null);
  }
});

test('四向连续上下坡的共享边逐一同高，不能隔空跨层或把斜轨当制动站',()=>{
  for(const [dx,dz,direction] of /** @type {const} */([[1,0,'east'],[-1,0,'west'],[0,1,'south'],[0,-1,'north']])){
    const f=scene(),goal=point(3*dx,3*dz,19),axis=dx?ew:ns,shape='ascending_'+direction;
    f.place(0,0,axis,false);f.place(dx,dz,shape);f.place(2*dx,2*dz,shape,true,18);f.place(3*dx,3*dz,axis,false,19);
    const up=f.path(goal),down=f.path(point(0,0),false,goal);
    assert.ok(up&&down);
    assert.deepEqual(up.cells.map(p=>[p.entryY,p.exitY]),[[17,17],[17,18],[18,19],[19,19]]);
    assert.deepEqual(down.cells.map(p=>[p.entryY,p.exitY]),[[19,19],[19,18],[18,17],[17,17]]);
    for(const path of [up,down])for(let i=1;i<path.cells.length;i++){
      const a=path.cells[i-1],b=path.cells[i];
      assert.deepEqual([a.exitX,a.exitY,a.exitZ],[b.entryX,b.entryY,b.entryZ]);
    }
    f.place(2*dx,2*dz,shape,false,18);
    assert.equal(f.path(goal),null);
    assert.equal(f.path(point(2*dx,2*dz,18)),null);
    f.place(2*dx,2*dz,axis,undefined,18);
    assert.equal(f.path(goal),null);
    assert.equal(f.path(point(0,0),false,goal),null);
  }
});

test('贴近坡顶时沿脚下原轨核对两端，不将悬空车辆当作平轨起点',()=>{
  const f=scene(),from={x:1.96875,y:18.03125,z:0.5},goal=point(2,0,18);
  f.place(0,0,ew,false);f.place(1,0,'ascending_east');f.place(2,0,ew,false,18);
  const path=f.path(goal,false,from);
  assert.ok(path);
  assert.equal(path.y,17);
  assert.deepEqual(path.route,[goal]);
  f.set(0,17,0,air);
  assert.equal(f.path(goal,false,from),null);
  assert.equal(railPathCurrent(f.domain,f.context,path),false);
  f.place(0,0,ew,false);f.place(1,0,ew);
  assert.equal(f.path(point(0,0),false,from),null);
});

test('坡顶接弯再下坡时净空包括上层和内角，反坡、断接、支撑缺失均不可通过',()=>{
  const f=scene(),goal=point(2,2);
  f.place(0,0,ew,false);f.place(1,0,'ascending_east');
  f.place(2,0,'south_west',undefined,18);f.place(2,1,'ascending_north');f.place(2,2,ns,false);
  const path=f.path(goal);assert.ok(path);
  assert.deepEqual(path.route,[point(1,0),point(2,0,18),point(2,1),goal]);
  for(const [x,y,z] of [[1,20,0],[1,18,1],[1,19,1],[1,20,1],[2,20,1]]){
    f.set(x,y,z,stone);assert.equal(f.path(goal),null);
    assert.equal(railPathCurrent(f.domain,f.context,path),false);
    f.set(x,y,z,air);
  }
  f.set(2,17,0,air);assert.equal(f.path(goal),null);
  f.set(2,17,0,stone);
  f.place(2,0,'north_west',undefined,18);assert.equal(f.path(goal),null);
  f.place(2,0,'south_west',undefined,18);
  f.place(2,1,'ascending_south');assert.equal(f.path(goal),null);
  f.place(2,1,ns);assert.equal(f.path(goal),null);
  f.place(2,1,'ascending_north');assert.ok(f.path(goal));
});

test('双向都可到站的环路不猜方向，重新闭合后原单一路线失效',()=>{
  const f=scene(),from=point(1,0),goal=point(1,2);
  f.place(1,0,ew,false);f.place(1,2,ew,false);
  f.place(0,0,'south_east');f.place(2,0,'south_west');f.place(0,2,'north_east');f.place(2,2,'north_west');
  f.place(2,1,ns);
  const path=f.path(goal,false,from);assert.ok(path);
  assert.equal(path.sx,1);
  f.place(0,1,ns);
  assert.equal(f.path(goal,false,from),null);
  assert.equal(railPathCurrent(f.domain,f.context,path),false);
  f.place(1,2,ew);
  assert.equal(f.path(point(3,1),false,from),null);
});

test('发车只认背后挡块顶面的未按石按钮，水平朝向独立于车头，行程中只允许通断',()=>{
  const f=line();
  for(const facing of ['north','east','west','south']){
    f.set(-1,18,0,button(facing));
    const path=f.path(f.goal,true);assert.ok(path);
    assert.equal(railPathCurrent(f.domain,f.context,path),true);
    f.set(-1,18,0,button(facing,true));
    assert.equal(f.path(f.goal,true),null);
    assert.equal(railPathCurrent(f.domain,f.context,path),false);
    assert.equal(railPathCurrent(f.domain,f.context,path,true),true);
    f.place(0,0,ew,true);
    assert.equal(railPathCurrent(f.domain,f.context,path,true),true);
    f.set(-1,18,0,button(facing));
    assert.equal(f.path(f.goal,true),null);
    f.place(0,0,ew,false);
    assert.equal(railPathCurrent(f.domain,f.context,path,true),true);
    f.set(-1,18,0,button(facing==='east'?'south':'east'));
    assert.equal(railPathCurrent(f.domain,f.context,path,true),false);
  }
  for(const rule of [air,block('oak_button',{face:'floor'}),block('stone_button',{face:'wall'}),
    {...button(),properties:{face:'floor',powered:'false',facing:'up'}}]){
    f.set(-1,18,0,rule);assert.equal(f.path(f.goal,true),null);
  }
  f.set(-1,18,0,button());f.set(-1,17,0,air);
  assert.equal(f.path(f.goal,true),null);
  assert.ok(f.path(f.goal));
});

test('外部起站供电和无关更新允许，沿线改材、通电制动站或更换上下文不沿用原路线',()=>{
  const f=line(),path=f.path(f.goal);assert.ok(path);
  f.place(0,0,ew,true);f.set(-8,17,8,stone);
  assert.equal(railPathCurrent(f.domain,f.context,path),true);
  f.set(2,16,0,block('cobblestone'));
  assert.ok(f.path(f.goal));
  assert.equal(railPathCurrent(f.domain,f.context,path,true),false);
  f.place(2,0,ew,true);assert.ok(f.path(f.goal));
  assert.equal(railPathCurrent(f.domain,f.context,path,true),false);
  f.place(2,0,ew);f.place(4,0,ew,true);
  assert.equal(f.path(f.goal),null);
  assert.equal(railPathCurrent(f.domain,f.context,path,true),false);
  f.place(4,0,ew,false);
  assert.equal(railPathCurrent(f.domain,{...f.context,sessionRef:'other'},path),false);
  assert.equal(railPathCurrent(f.domain,{...f.context,executionGeneration:4},path),false);
  assert.equal(railPathCurrent(line().domain,f.context,path),false);
});

test('缺块、含水、无支撑、越界、混合修订和操作失效都拒绝，不产生截断路线',()=>{
  const f=line(),path=f.path(f.goal,true);assert.ok(path);
  for(const rule of [null,air,block('rail',{shape:ew,waterlogged:'true'}),block('detector_rail',{shape:ew})]){
    f.set(2,17,0,rule);
    assert.equal(f.path(f.goal),null);
    assert.equal(railPathCurrent(f.domain,f.context,path,true),false);
  }
  f.place(2,0,ew);
  f.set(2,16,0,air);assert.equal(f.path(f.goal),null);
  f.place(2,0,ew);
  f.bounds.maxX=4.99;assert.equal(f.path(f.goal),null);
  f.bounds.maxX=5;assert.ok(f.path(f.goal));
  f.bounds.minX=0;assert.equal(f.path(f.goal,true),null);
  assert.ok(f.path(f.goal));
  for(const kind of /** @type {const} */(['mixed','stale','expire','abort'])){
    const g=line();
    if(kind==='abort')g.controller.abort();
    else g.state[kind]=true;
    assert.equal(g.path(g.goal),null,kind);
    if(kind==='abort')assert.equal(g.state.reads,0);
  }
});
