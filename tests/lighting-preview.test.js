import test from 'node:test';
import assert from 'node:assert/strict';
import { minecraftBlockRules as rules } from '../src/adapters/minecraft/blockRulesData.js';
import { createLightingObservation } from '../src/bootstrap/regionObservation.js';
import { matchesLighting, matchesLightingRequest } from '../src/contracts/lighting-preview.js';
import { validatePlayerResult } from '../src/application/playerResults.js';
import { FakeClock } from './helpers/fakeClock.js';
import { createLightingPreview } from '../src/perception/lightingPreview.js';

/** @typedef {import('../src/perception/lightingPreview.js').LightingReader} Read */
/** @typedef {import('../src/perception/lightingPreview.js').LightingStep} Step */
const center={x:0,y:0,z:0},signal=new AbortController().signal;
const air=Object.freeze({kind:'air',blockLight:0,canPlace:true}),stone=Object.freeze({kind:'solid',blockLight:12});
/** @type {Read} */
const flat=({y})=>y<0?stone:air;
/** @type {Read} */
const tiers=({y})=>(y+1)%3===0?stone:air;

/** @param {Read} read @param {number} [minDistanceBetweenTorches] */
function first(read,minDistanceBetweenTorches=5){
  const preview=createLightingPreview({center,radius:3,minDistanceBetweenTorches});
  for(let i=0;i<14;i++)assert.equal(preview.advance(read,signal).column,null);
  const step=preview.advance(read,signal);
  assert.ok(step.column);
  return step.column;
}

test('照明分页对接真实读口形状，保留未知，按相同参数重放并在读数变化后终止旧查询',async()=>{
  const {port,hooks}=sampleSurface(),other=sampleSurface();
  const request={radius:3,minDistanceBetweenTorches:1};
  let page=await port.read(request,signal);
  const dimension='minecraft:overworld';
  assert.ok(matchesLightingRequest(page,request,dimension));
  assert.equal(matchesLightingRequest(page,{...request,radius:4},dimension),false);
  assert.equal(matchesLightingRequest(page,{...request,minDistanceBetweenTorches:4},dimension),false);
  assert.equal(matchesLightingRequest(page,request,'minecraft:the_end'),false);
  const origin=page.columns[0];
  assert.deepEqual(origin.surfaces,[{y:0,blockLight:0,canPlace:false,selected:false}]);
  const dark=page.columns[1];
  assert.ok(dark.surfaces[0].selected);
  const cursor=page.nextCursor;
  assert.ok(cursor);
  const next={...request,cursor};
  await assert.rejects(other.port.read(next,signal),{code:'invalidCursor'});
  await assert.rejects(port.read({...next,minDistanceBetweenTorches:3},signal),{code:'invalidCursor'});
  let total=0,seen=0;
  for(;;){
    assert.ok(matchesLighting(page));
    validatePlayerResult('observe_world',{kind:'result',outcome:'achieved',data:page},'lighting_preview');
    const selected=page.columns.flatMap(item=>item.surfaces).filter(row=>row.selected);
    total+=selected.length;
    seen+=page.columns.length;
    assert.equal(page.estimatedTorches,total);
    if(!page.nextCursor)break;
    const args={...request,cursor:page.nextCursor};
    page=await port.read(args,signal);
    const previous=hooks.reads;
    assert.ok(matchesLightingRequest(page,args,dimension));
    assert.deepEqual(await port.read(args,signal),page);
    assert.equal(previous,hooks.reads);
  }
  assert.equal(seen,29);assert.equal(total,28);assert.ok(page.complete);
  hooks.key='changed';
  await assert.rejects(port.read(next,signal),{code:'cursorExpired'});
  hooks.key='initial';
  await assert.rejects(port.read(next,signal),{code:'cursorExpired'});
  hooks.unknown=true;
  const unavailable=await port.read(request,signal);
  assert.equal(unavailable.estimatedTorches,0);
  assert.equal(unavailable.reason,'not_synced');
  assert.ok(unavailable.columns.every(row=>!row.complete&&row.surfaces[0].blockLight===null));
  port.dispose();other.port.dispose();
});

test('照明结果不允许漏列、编造高度和累计数，也不允许把非零光、未知占位或不可放置表面计入',async()=>{
  const {port}=sampleSurface();
  const page=await port.read({radius:3,minDistanceBetweenTorches:1},signal);
  const [a,b,...rest]=page.columns,site=b.surfaces[0];
  for(const bad of [{...page,columns:[b,a,...rest]},{...page,columns:[a,a,...rest]},
    {...page,estimatedTorches:6},{...page,estimatedTorches:8},{...page,nextCursor:null},{...page,complete:true},
    {...page,columns:[a,{...b,surfaces:[site,site]},...rest]}]){
    assert.equal(matchesLighting(bad),false);
  }
  for(const changed of [{...site,blockLight:1},{...site,blockLight:null},{...site,canPlace:false},
    {...site,canPlace:null},{...site,y:7}]){
    assert.equal(matchesLighting({...page,columns:[a,{...b,surfaces:[changed]},...rest]}),false);
  }
  port.dispose();
});

function sampleSurface(){
  const base=rules.stateByName?.('stone'),empty=rules.stateByName?.('air');
  if(!base||!empty)throw Error('方块规则不可用。');
  const hooks={key:'initial',unknown:false,reads:0},dimension='minecraft:overworld';
  const port=createLightingObservation({clock:new FakeClock(),rules,origin:()=>center,
    version(_p,_signal,light,occupancy){
      assert.equal(light,true);assert.equal(occupancy,true);
      return {key:hooks.key,dimension};
    },
    occupied:p=>p.x===0&&p.z===0,
    readSurface(position){
      hooks.reads++;
      const rule=position.y<0?base:empty;
      return {observation:{position,dimension,block:rule.name,face:null,reason:null,
        coverage:{strategy:'direct_line_of_sight',complete:true}},
        cell:{rule,blockLight:hooks.unknown?null:0,skyLight:15}};
    }
  });
  return {port,hooks};
}

test('半径和间距不截断，默认水平圆盘由近到远，间距相等可选且不改写相邻暗点实测值',()=>{
  for(const radius of [2,25,3.5,NaN])assert.throws(()=>createLightingPreview({center,radius}),RangeError);
  for(const minDistanceBetweenTorches of [0,-1,2.5,Number.MAX_SAFE_INTEGER+1])
    assert.throws(()=>createLightingPreview({center,minDistanceBetweenTorches}),RangeError);
  assert.throws(()=>createLightingPreview({center:{...center,y:0.5}}),RangeError);
  const preview=createLightingPreview({center});
  /** @type {{x:number,z:number}[]} */const selected=[];
  let previous=-1,count=0;
  for(;;){
    const step=preview.advance(flat,signal),c=step.column;
    if(c){
      const {x,z}=c,distance=x*x+z*z;
      assert.ok(distance>=previous&&distance<=64);
      previous=distance;count++;
      const allowed=selected.every(p=>Math.hypot(x-p.x,z-p.z)>=5);
      assert.deepEqual(c.surfaces,[{y:0,blockLight:0,canPlace:true,selected:allowed}]);
      if(allowed)selected.push({x,z});
    }
    assert.equal(step.estimatedTorches,selected.length);
    if(step.done)break;
  }
  assert.equal(count,197);
  assert.deepEqual(selected.slice(0,2),[{x:0,z:0},{x:0,z:-5}]);
});

test('半径 24 只读圆内各列上下七格，首尾只核实支撑和头部，每列最多五个脚位',()=>{
  const origin={x:-42,y:17,z:63};
  const preview=createLightingPreview({center:origin,radius:24,minDistanceBetweenTorches:1});
  const columns=new Set();
  let reads=0,inside=true;
  /** @type {Read} */
  const read=({x,y,z})=>{
    inside&&=(x-origin.x)**2+(z-origin.z)**2<=24**2&&y===origin.y-7+reads%15;
    reads++;
    return tiers({x,y:y-origin.y,z});
  };
  for(;;){
    const {column,done,estimatedTorches}=preview.advance(read,signal);
    if(column){
      columns.add(column.x+','+column.z);
      assert.equal(column.complete,true);
      assert.deepEqual(column.surfaces.map(s=>s.y),[17,14,20,11,23]);
      assert.ok(column.surfaces.every(s=>s.selected));
    }
    if(done){assert.equal(estimatedTorches,8965);break;}
  }
  assert.ok(inside);assert.equal(reads,26895);assert.equal(columns.size,1793);
  assert.deepEqual(preview.advance(()=>assert.fail('末页后仍读取。'),signal),
    {done:true,column:null,estimatedTorches:8965});
});

test('缺光、未核实占位和不可放置都不计入用量，已知明亮位置仍报告实测值',()=>{
  for(const blockLight of [null,-1,16,0.5]){
    const c=first(p=>p.y===0?{...air,blockLight}:flat(p));
    assert.equal(c.complete,false);
    assert.deepEqual(c.surfaces,[{y:0,blockLight:null,canPlace:true,selected:false}]);
  }
  for(const canPlace of [false,null,undefined]){
    const c=first(p=>p.y===0?{...air,canPlace}:flat(p));
    assert.equal(c.complete,canPlace===false);
    assert.deepEqual(c.surfaces,[{y:0,blockLight:0,canPlace:canPlace??null,selected:false}]);
  }
  for(const blockLight of [1,15]){
    const c=first(p=>p.y===0?{...air,blockLight}:flat(p));
    assert.equal(c.complete,true);
    assert.deepEqual(c.surfaces,[{y:0,blockLight,canPlace:true,selected:false}]);
  }
});

test('未见支撑、脚格或头格均不推断可站立，水体与异形表面不当作满格支撑',()=>{
  for(const y of [-1,0,1]){
    const c=first(p=>p.y===y?null:flat(p));
    assert.equal(c.complete,false);assert.deepEqual(c.surfaces,[]);
  }
  for(const kind of /** @type {const} */(['water','other'])){
    const c=first(p=>p.y===-1?{kind,blockLight:0}:flat(p));
    assert.deepEqual(c.surfaces,[]);
  }
});

test('间距按三维位置跨页生效，未选中的中心不占用间距',()=>{
  assert.deepEqual(first(tiers,4).surfaces.map(s=>s.selected),[true,false,false,true,true]);
  assert.ok(first(tiers,3).surfaces.every(s=>s.selected));
  const preview=createLightingPreview({center,radius:3,minDistanceBetweenTorches:Number.MAX_SAFE_INTEGER});
  /** @type {Read} */
  const read=p=>p.x===0&&p.z===0&&p.y===0?{...air,canPlace:false}:flat(p);
  /** @type {Step[]} */const pages=[];
  for(;;){
    const step=preview.advance(read,signal);
    if(step.column)pages.push(step);
    if(step.done)break;
  }
  assert.equal(pages[0].estimatedTorches,0);assert.equal(pages[1].column?.surfaces[0].selected,true);
  assert.equal(pages.at(-1)?.estimatedTorches,1);
});

test('分片在最后一格取消时不发布该列，也不提前占用火把位置',()=>{
  const preview=createLightingPreview({center,radius:3,minDistanceBetweenTorches:1});
  const abort=new AbortController();
  for(let i=0;i<14;i++)assert.equal(preview.advance(tiers,signal).estimatedTorches,0);
  assert.throws(()=>preview.advance(()=>{abort.abort();return air;},abort.signal),{name:'AbortError'});
  assert.throws(()=>preview.advance(()=>assert.fail('已取消仍读取。'),abort.signal),{name:'AbortError'});
  const step=preview.advance(p=>{assert.equal(p.y,7);return air;},signal);
  assert.equal(step.estimatedTorches,5);assert.equal(step.column?.surfaces.length,5);
});
