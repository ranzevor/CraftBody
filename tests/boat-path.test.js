import test from 'node:test';
import assert from 'node:assert/strict';
import { minecraftBlockRules as rules } from '../src/adapters/minecraft/blockRulesData.js';
import { minecraftBlockMotion } from '../src/adapters/minecraft/blockMotionData.js';
import { createFluidEnvironmentQuery } from '../src/physics/fluidEnvironmentQuery.js';
import { boatLaneClear, boatPath, boatPathCurrent } from '../src/world/boatPath.js';
import { FakeClock } from './helpers/fakeClock.js';

/** @typedef {import('../src/contracts/walking.js').Point} Point */
/** @typedef {import('../src/contracts/block-rules.js').BlockStateRule} Rule */
/** @typedef {import('../src/contracts/kernel.js').WorldReadContext} Context */
/** @param {string} id */
function block(id){
  const rule=rules.stateByName?.(id);
  assert.ok(rule);
  return rule;
}
const water=block('water'),stone=block('stone'),air=block('air');
const from=Object.freeze({x:0.5,y:17.525,z:0.5}),goal=Object.freeze({x:4.5,y:17,z:0.5});
const surface=Math.fround(17+8/9);

function fixture(){
  const controller=new AbortController(),clock=new FakeClock();
  const binding={sessionRef:'boat',epoch:1,dimensionEpoch:2,configurationEpoch:1,worldRevision:3};
  const context={...binding,executionGeneration:1,clock,signal:controller.signal,deadlineMonoMs:2000};
  const dimension={sessionEpoch:1,configurationEpoch:1,dimensionRef:'minecraft:overworld',
    dimensionTypeRef:'minecraft:overworld',dimensionTypeId:0,minY:-64,worldHeight:384,logicalHeight:384};
  const bounds={minX:-32,minZ:-32,maxX:32,maxZ:32};
  const state={revision:0,reads:0,fault:''};
  /** @type {Map<string,Rule|null>} */const changes=new Map();
  /** @param {number} x @param {number} y @param {number} z @param {Rule|null} rule */
  function set(x,y,z,rule){changes.set([x,y,z].join(),rule);state.revision++;}
  function stamp(){
    return {stateRevision:state.revision,epoch:binding.epoch,dimensionEpoch:binding.dimensionEpoch,
      sampledMonoMs:clock.nowMonoMs(),reason:null,coverage:null};
  }
  const world={
    readDimension:()=>({...stamp(),value:dimension,coverage:{binding:{...binding},dimensionRef:dimension.dimensionRef}}),
    readBorder:()=>({...stamp(),value:{bounds}}),
    hasColumn:()=>true,
    /** @param {Point} position */
    readBlock(position){
      state.reads++;
      const {x,y,z}=position,key=[x,y,z].join();
      const rule=changes.has(key)?changes.get(key):y===17?water:y<17?stone:air;
      return {...stamp(),value:rule?{position,stateId:rule.stateId,rule,biomeId:0,biomeRef:'minecraft:plains',
        skyLight:null,blockLight:null,blockEntityInput:null,blockEntityInputCoverage:/** @type {const} */('notListed')}:null,
        reason:rule?null:/** @type {const} */('unloaded')};
    }
  };
  const fluid=createFluidEnvironmentQuery({world,physics:minecraftBlockMotion,clock});
  /** @param {Point} p @param {Context} ctx */
  function readFluid(p,ctx){
    const row=fluid.query(p,ctx);
    if(state.fault==='revision')state.revision++;
    if(state.fault==='deadline')clock.advanceTo(context.deadlineMonoMs);
    if(state.fault==='cancel')controller.abort();
    if(state.fault==='binding')return {...row,binding:{...binding,sessionRef:'other'}};
    if(state.fault==='expired')return {...row,isCurrent:()=>false};
    if(state.fault==='height'&&row.cell)return {...row,cell:{...row.cell,height:1}};
    if(state.fault==='position'&&row.cell)return {...row,cell:{...row.cell,position:{...p,x:p.x+1}}};
    if(state.fault==='state'&&row.cell)return {...row,cell:{...row.cell,stateId:stone.stateId}};
    return row;
  }
  const domain=/** @type {Parameters<typeof boatPath>[0]} */(/** @type {unknown} */({worldPort:{...world,readFluid}}));
  const path=()=>boatPath(domain,context,from,goal);
  return {domain,context,binding,bounds,state,controller,set,path};
}

test('水面预览最长十二格，终点保留目标原坐标，水平容差内先核实船下水域',()=>{
  const f=fixture(),end={...goal,x:12.5};
  const path=boatPath(f.domain,f.context,from,end);
  assert.ok(path);
  assert.equal(path.route.length,12);
  assert.equal(path.surfaceY,surface);assert.equal(path.level,17);
  assert.deepEqual(path.route.at(-1),end);
  assert.ok(Object.isFrozen(path)&&Object.isFrozen(path.route)&&path.route.every(Object.isFrozen));
  const reads=f.state.reads;
  assert.equal(boatPath(f.domain,f.context,from,{...end,x:12.501}),null);
  assert.equal(f.state.reads,reads);
  const near={x:0.875,y:17,z:0.5,distance:0.375};
  assert.deepEqual(boatPath(f.domain,f.context,from,near)?.route,[]);
  assert.deepEqual(boatPath(f.domain,f.context,from,{...near,distance:0.25})?.route,[{x:near.x,y:17,z:near.z}]);
  f.set(0,17,0,air);
  assert.equal(boatPath(f.domain,f.context,from,near),null);
});

test('船宽 1.375 格，航道边界允许贴边，船舷实际擦入一侧岸块或世界边界即拒绝',()=>{
  const f=fixture();
  const a={...from,z:0.6875},b={...a,x:4.5};
  f.set(2,17,-1,stone);
  assert.ok(boatLaneClear(f.domain,f.context,a,b,17));
  assert.equal(boatLaneClear(f.domain,f.context,{...a,z:0.6874},{...b,z:0.6874},17),false);
  f.set(2,17,-1,water);f.bounds.minZ=0;
  assert.ok(boatLaneClear(f.domain,f.context,a,b,17));
  assert.equal(boatLaneClear(f.domain,f.context,a,{...b,z:0.6874},17),false);
  f.bounds.minZ=-32;f.bounds.maxX=5.1875;
  assert.ok(f.path());
  f.bounds.maxX=5.1874;assert.equal(f.path(),null);
});

test('斜航核对整段船体和乘客净空，不误判外接矩形里的远角',()=>{
  const f=fixture(),end={x:4.5,y:17,z:4.5};
  f.set(0,18,4,stone);
  const path=boatPath(f.domain,f.context,from,end);
  assert.ok(path);assert.equal(path.route.length,6);assert.deepEqual(path.route.at(-1),end);
  for(const p of path.route)assert.equal(p.x,p.z);
  f.set(0,19,2,stone);
  assert.equal(boatPathCurrent(f.domain,f.context,path),false);
  assert.equal(boatPath(f.domain,f.context,from,end),null);
  f.set(0,19,2,air);f.set(2,18,2,stone);
  assert.equal(boatPath(f.domain,f.context,from,end),null);
});

test('仅接受等高水源与零流，船舷之外相邻浅水造成的水流也能阻断航道',()=>{
  const f=fixture();
  const flowing=rules.stateById(water.stateId+1);
  assert.equal(flowing.name,'minecraft:water');assert.equal(flowing.fluid?.source,false);
  for(const rule of [null,air,stone,flowing,block('bubble_column'),block('lava')]){
    f.set(2,17,1,rule);assert.equal(f.path(),null);
  }
  f.set(2,17,1,water);f.set(2,17,2,flowing);
  assert.equal(f.path(),null);
  f.set(2,17,2,water);assert.ok(f.path());
  f.set(2,18,0,water);assert.equal(f.path(),null);
  f.set(2,18,0,air);f.set(2,19,0,null);assert.equal(f.path(),null);
});

test('悬空、浸没、上下水层和非整数目标层不能借水平命中通过',()=>{
  const f=fixture();
  for(const y of [surface,surface+0.01,surface-0.564,NaN]){
    assert.equal(boatPath(f.domain,f.context,{...from,y},goal),null);
    assert.equal(boatLaneClear(f.domain,f.context,from,{...from,y},17),false);
  }
  for(const y of [16,17.5,18])assert.equal(boatPath(f.domain,f.context,from,{...goal,y}),null);
  assert.ok(boatLaneClear(f.domain,f.context,from,{...from,y:surface-0.01},17));
  assert.equal(boatLaneClear(f.domain,f.context,from,{...from,x:12.51},17),false);
  assert.equal(boatPath({worldPort:{...f.domain.worldPort,readFluid:undefined}},f.context,from,goal),null);
});

test('行程复核锁定原世界和执行代次，允许无关变化，整条航道与滑行余段分别检查',()=>{
  const f=fixture(),path=f.path();assert.ok(path);
  f.set(25,17,0,stone);
  assert.equal(boatPathCurrent(f.domain,f.context,path),true);
  f.set(0,17,0,stone);
  assert.equal(boatPathCurrent(f.domain,f.context,path),false);
  assert.equal(boatLaneClear(f.domain,f.context,{...from,x:2.5},{...from,x:4.5},17),true);
  f.set(0,17,0,water);
  assert.equal(boatPathCurrent(f.domain,{...f.context,executionGeneration:2},path),false);
  assert.equal(boatPathCurrent(fixture().domain,f.context,path),false);
  f.binding.worldRevision++;
  assert.equal(boatPathCurrent(f.domain,f.context,path),false);
});

test('未加载、混合快照、流体错位、过期及取消均不接受部分路线',()=>{
  for(const fault of ['revision','binding','expired','height','position','state','deadline','cancel']){
    const f=fixture();f.state.fault=fault;
    assert.equal(f.path(),null,fault);
  }
  const f=fixture();
  f.controller.abort();
  assert.equal(f.path(),null);assert.equal(f.state.reads,0);
});
