import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createFluidEnvironmentQuery } from '../src/physics/fluidEnvironmentQuery.js';
import { minecraftBlockMotion } from '../src/adapters/minecraft/blockMotionData.js';
import { createMinecraftBlockRules } from '../src/adapters/minecraft/blockRulesInput.js';
import { FluidEnvironmentError } from '../src/contracts/block-motion.js';
import { FakeClock } from './helpers/fakeClock.js';
const reference=JSON.parse(readFileSync(new URL('./fixtures/fluid-flow-java-1.21.1.json',import.meta.url),'utf8'));
const blockInput=JSON.parse(readFileSync(new URL('./fixtures/minecraft-block-rules-1.21.1.json',import.meta.url),'utf8')),blockRules=createMinecraftBlockRules(blockInput);
/** @param {number[]} p */
function position(p){return {x:p[0],y:p[1],z:p[2]};}
/** @param {any} [row] @param {boolean} [support] @param {number} [maxCells] */
function fixture(row=reference[0],support=false,maxCells=65536){
  const clock=new FakeClock(),controller=new AbortController(),binding={sessionRef:'fluid-world',epoch:1,configurationEpoch:1,dimensionEpoch:1,worldRevision:1};
  const dimension={sessionEpoch:1,configurationEpoch:1,dimensionRef:'world',dimensionTypeRef:'minecraft:overworld',dimensionTypeId:0,minY:-64,worldHeight:384,logicalHeight:384};
  const context={...binding,clock,signal:controller.signal,executionGeneration:1,contextRef:'fluid-read',operationRef:'fluid',parentContextRef:null,authorizationScope:{botRef:'bot',permissions:['read']},deadlineMonoMs:10000,operationDeadlineMonoMs:10000};
  /** @type {Map<string,number>} */const cells=new Map(row.input.cells.map(/** @param {any} cell */cell=>[cell.position.join(','),cell.stateId]));
  const missing=new Set();
  /** @type {string[]} */const reads=[];
  let revision=0,valid=true,supportValid=true;
  const alive=/** @param {import('../src/contracts/kernel.js').WorldReadContext} ctx */ctx=>ctx===context&&!ctx.signal.aborted&&clock.nowMonoMs()<ctx.deadlineMonoMs&&valid;
  const world={
    readDimension:/** @param {import('../src/contracts/kernel.js').WorldReadContext} ctx */ctx=>{const usable=alive(ctx);return {value:usable?dimension:null,reason:usable?null:/** @type {const} */('stale'),coverage:usable?{binding,dimensionRef:'world'}:null,stateRevision:revision,sampledMonoMs:clock.nowMonoMs(),epoch:1,dimensionEpoch:1};},
    readBlock:/** @param {import('../src/contracts/kernel.js').Position} p @param {import('../src/contracts/kernel.js').WorldReadContext} ctx */(p,ctx)=>{
      const key=[p.x,p.y,p.z].join(',');reads.push(key);
      const loaded=!missing.has(key),usable=alive(ctx),stateId=cells.get(key)??0;
      return {value:loaded&&usable?{position:p,stateId,rule:blockRules.stateById(stateId),biomeId:0,biomeRef:'minecraft:entry',skyLight:null,blockLight:null,blockEntityInput:null,blockEntityInputCoverage:/** @type {const} */('notListed')}:null,
        reason:usable?(loaded?null:/** @type {const} */('unloaded')):/** @type {const} */('stale'),coverage:null,stateRevision:revision,sampledMonoMs:clock.nowMonoMs(),epoch:1,dimensionEpoch:1};
    },
    hasColumn:/** @param {number} x @param {number} z */(x,z)=>true
  };
  /** @type {import('../src/contracts/block-motion.js').FluidEnvironmentOptions['readSupportFace']} */
  const readSupportFace=support?(p,direction)=>{const entry=row.support.find(/** @param {any} e */e=>e.position.join(',')===[p.x,p.y,p.z].join(','));const captured=revision;
    return {binding,stateRevision:revision,supported:entry?.faces[direction]??null,isCurrent:()=>supportValid&&revision===captured};}:undefined;
  const service=createFluidEnvironmentQuery({world,physics:minecraftBlockMotion,clock,readSupportFace,maxCells});
  return {clock,controller,context,world,binding,service,cells,missing,reads,
    update:()=>{revision++;},invalidate:()=>{valid=false;},invalidateSupport:()=>{supportValid=false;}};
}
test('完整方块运动目录冻结，原生流体字段与现有26684状态逐项一致',()=>{
  assert.equal(minecraftBlockMotion.stateCount,26684);
  let dynamic=0;
  for(let id=0;id<26684;id++){const value=minecraftBlockMotion.stateById(id),basic=blockRules.stateById(id);
    assert.ok(Object.isFrozen(value));assert.equal(value.friction,Math.fround(value.friction));assert.equal(value.speedFactor,Math.fround(value.speedFactor));
    if(value.sturdyFaces===null)dynamic++;
    if(value.fluid)assert.deepEqual({kind:value.fluid.kind,amount:value.fluid.amount,falling:value.fluid.falling,source:value.fluid.source},basic.fluid);
    else assert.equal(basic.fluid,null);
  }
  assert.equal(dynamic,179);assert.throws(()=>minecraftBlockMotion.stateById(-1),FluidEnvironmentError);assert.throws(()=>minecraftBlockMotion.stateById(26684),FluidEnvironmentError);
});
test('113组官方高度和流向含不同冰块、跌落、相异流体和动态支撑逐项一致',()=>{
  for(const row of reference){
    const f=fixture(row,true),read=f.service.query(position(row.input.position),f.context);
    assert.equal(read.status,'calculated',row.id);assert.equal(read.cell?.height,row.height,row.id);assert.deepEqual(read.cell?.flow,position(row.flow),row.id);
    assert.equal(read.isCurrent(),true);assert.ok(Object.isFrozen(read.cell)&&Object.isFrozen(read.cell?.flow));
  }
});
test('动态支撑缺失明确拒绝；缓存为空、相同流体与普通冰分别保留原生条件',()=>{
  for(const kind of ['water','lava']){
    const dynamic=reference.find(/** @param {any} row */row=>row.id===kind+'-falling-moving_piston'),f=fixture(dynamic);
    assert.equal(f.service.query(position(dynamic.input.position),f.context).reason,'blockSupportUnavailable');
    const selected=fixture(dynamic,true),result=selected.service.query(position(dynamic.input.position),selected.context);assert.equal(result.status,'calculated');selected.invalidateSupport();assert.equal(result.isCurrent(),false);
    for(const name of ['ice','frosted_ice']){const row=reference.find(/** @param {any} row */row=>row.id===kind+'-falling-'+name);const f=fixture(row);assert.equal(f.service.query(position(row.input.position),f.context).cell?.flow.y,0);}
  }
});
test('目标、邻居、下方或上方未加载不能默认无流体，预算不会返回部分流向',()=>{
  const row=reference.find(/** @param {any} row */row=>row.id==='water-drop');
  for(const p of ['0,64,0','0,65,0','1,64,0','1,63,0']){const f=fixture(row);f.missing.add(p);const read=f.service.query(position(row.input.position),f.context);assert.equal(read.reason,'unloaded',p);assert.equal(read.cell,null);}
  const tiny=fixture(row,false,1);assert.equal(tiny.service.query(position(row.input.position),tiny.context).reason,'queryLimit');
});
test('纯查询不修改世界；修订、签发、取消、期限与最后时钟回调撤销旧结果',()=>{
  const f=fixture(),before=new Map(f.cells),read=f.service.query({x:0,y:64,z:0},f.context);assert.deepEqual(f.cells,before);
  f.update();assert.equal(read.isCurrent(),false);
  assert.equal(f.service.query({x:0,y:64,z:0},{...f.context}).reason,'stale');
  f.controller.abort();assert.equal(f.service.query({x:0,y:64,z:0},f.context).reason,'stale');
  const expired=fixture();expired.clock.advanceTo(10000);assert.equal(expired.service.query({x:0,y:64,z:0},expired.context).reason,'stale');
  const callback=fixture();let calls=0;const observed=callback.service.query({x:0,y:64,z:0},callback.context);
  callback.clock.nowMonoMs=()=>{if(++calls===1)callback.controller.abort();return 0;};assert.equal(observed.isCurrent(),false);
});
test('空流体和高度外按原生空气处理，坐标、数据访问器和Proxy不能进入扫描',()=>{
  const f=fixture();assert.equal(f.service.query({x:0,y:400,z:0},f.context).cell?.stateId,0);
  assert.equal(f.service.query({x:33554432,y:64,z:0},f.context).reason,'outOfBounds');
  assert.throws(()=>f.service.query({x:0.5,y:64,z:0},f.context),FluidEnvironmentError);
  const value={};Object.defineProperty(value,'x',{get(){assert.fail('getter executed');}});
  assert.throws(()=>f.service.query(/** @type {any} */(value),f.context));
  const proxy=new Proxy({x:0,y:64,z:0},{ownKeys(){assert.fail('proxy executed');}});assert.throws(()=>f.service.query(proxy,f.context));
});

test('37组身体流体接触按原生循环、累计深度、均值和最小推力片段逐项一致',()=>{
  for(const row of reference.filter(/** @param {any} row */row=>row.contact)){
    const f=fixture(row,true),input={...row.input.contact,bounds:{minX:row.input.contact.bounds[0],minY:row.input.contact.bounds[1],minZ:row.input.contact.bounds[2],maxX:row.input.contact.bounds[3],maxY:row.input.contact.bounds[4],maxZ:row.input.contact.bounds[5]},velocity:position(row.input.contact.velocity)};
    const result=f.service.queryContact(input,f.context),expected=row.contact;
    assert.equal(result.status,'calculated',row.id);assert.equal(result.touching,expected.touching,row.id);assert.equal(result.depth,expected.depth,row.id);
    assert.equal(result.flowCount,expected.flowCount,row.id);assert.deepEqual(result.velocity,position(expected.velocity),row.id);assert.deepEqual(result.push,position(expected.push),row.id);assert.equal(result.isCurrent(),true);
  }
});
test('身体扫描保留一格区块保护范围与预算，流体选择和非法参数不触发读取',()=>{
  const row=reference.find(/** @param {any} row */row=>row.contact),f=fixture(row,true);
  const raw=row.input.contact,b={minX:raw.bounds[0],minY:raw.bounds[1],minZ:raw.bounds[2],maxX:raw.bounds[3],maxY:raw.bounds[4],maxZ:raw.bounds[5]},input={...raw,bounds:b,velocity:position(raw.velocity)};
  const before=f.reads.length;assert.throws(()=>f.service.queryContact({...input,fluidTypeIds:[1,1]},f.context),FluidEnvironmentError);assert.equal(f.reads.length,before);
  const proxy=new Proxy([1,2],{get(){assert.fail('proxy executed');}});assert.throws(()=>f.service.queryContact({...input,fluidTypeIds:proxy},f.context));assert.equal(f.reads.length,before);
  /** @type {number[]} */const sparse=[];sparse.length=1;assert.throws(()=>f.service.queryContact({...input,fluidTypeIds:sparse},f.context));
  const tiny=fixture(row,true,1);assert.equal(tiny.service.queryContact(input,tiny.context).reason,'queryLimit');
  const missing=fixture(row,true);missing.world.hasColumn=()=>false;assert.equal(missing.service.queryContact(input,missing.context).reason,'unloaded');
});

test('动态支撑在最终时钟回调失效时撤销资格；读取中世界变化不发布混合结果',()=>{
  const row=reference.find(/** @param {any} row */row=>row.id==='water-falling-moving_piston');
  const baseline=fixture(row,true),value=baseline.service.query(position(row.input.position),baseline.context);let count=0;
  baseline.clock.nowMonoMs=()=>{count++;return 0;};assert.equal(value.isCurrent(),true);
  for(let target=1;target<=count;target++){const f=fixture(row,true),result=f.service.query(position(row.input.position),f.context);let calls=0;
    f.clock.nowMonoMs=()=>{if(++calls===target)f.invalidateSupport();return 0;};assert.equal(result.isCurrent(),false,'clock '+target);}
  const changed=fixture(row,true),physics={...minecraftBlockMotion,stateById:(/** @type {number} */id)=>{const value=minecraftBlockMotion.stateById(id);changed.update();return value;}};
  const service=createFluidEnvironmentQuery({world:changed.world,physics,clock:changed.clock});
  const mixed=service.query(position(row.input.position),changed.context);assert.equal(mixed.reason,'stale');assert.equal(mixed.cell,null);
});
test('保护范围的ceil端点包括相邻区块，空流体选择仍受当前区块资格约束',()=>{
  const f=fixture();f.world.hasColumn=/** @param {number} x */x=>x<1;
  const input={bounds:{minX:14.4,minY:64,minZ:.2,maxX:14.9,maxY:65.8,maxZ:.8},velocity:{x:0,y:0,z:0},fluidTypeIds:[],flowFactor:.014,pushAllowed:true,player:true};
  const value=f.service.queryContact(input,f.context);assert.equal(value.reason,'unloaded');assert.equal(value.touching,null);assert.equal(value.velocity,null);
});

test('极薄身体不能以零扫描体积绕过保护区块预算，超限前不遍历世界',()=>{
  const f=fixture();let columns=0;f.world.hasColumn=()=>{columns++;return true;};
  const input={bounds:{minX:-33554430,minY:63.999,minZ:.2,maxX:33554429,maxY:64.001,maxZ:.8},velocity:{x:0,y:0,z:0},fluidTypeIds:[],flowFactor:.014,pushAllowed:true,player:true};
  const value=f.service.queryContact(input,f.context);assert.equal(value.reason,'queryLimit');assert.equal(value.touching,null);assert.equal(value.depth,null);assert.equal(value.velocity,null);assert.equal(value.push,null);assert.equal(columns,0);assert.equal(f.reads.length,0);
});
