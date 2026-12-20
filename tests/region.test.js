import test from 'node:test';
import assert from 'node:assert/strict';
import { createRegionScan } from '../src/perception/region.js';

/** @typedef {import('../src/perception/region.js').RegionMode} Mode */
/** @typedef {import('../src/perception/region.js').RegionReader} Read */
/** @typedef {import('../src/perception/region.js').RegionCell} Cell */
const center={x:0,y:0,z:0};
const signal=new AbortController().signal;
const air=Object.freeze({kind:'air',blockLight:0}),stone=Object.freeze({kind:'solid',blockLight:13});
const water=Object.freeze({kind:'water',blockLight:5}),other=Object.freeze({kind:'other',blockLight:8});
/** @type {Read} */
const flat=({y})=>y<0?stone:air;

/** @param {Read} read @param {Mode} [mode] */
function first(read,mode='full'){
  const scan=createRegionScan({center,radius:4,mode});
  for(let i=0;i<28;i++)assert.equal(scan.advance(read,signal).column,null);
  const {column}=scan.advance(read,signal);
  assert.ok(column);
  return column;
}

test('三种模式只返回各自的地形和结构字段，光照取脚格实测值',()=>{
  /** @type {Read} */
  const read=p=>{
    if(p.y===6||p.y===-4)return water;
    if(p.y===3)return stone;
    if(p.y===-3)return air;
    if(p.y===-5)return other;
    if(p.y===-6)return null;
    return flat(p);
  };
  const shared={x:0,z:0,groundY:-1,blockLight:0,complete:false};
  const shelter={roofY:3,boundaryGap:null,foundation:[true,false,false,null,null,true]};
  assert.deepEqual(first(read),{...shared,waterY:6,...shelter});
  assert.deepEqual(first(read,'topography'),{...shared,waterY:6});
  assert.deepEqual(first(read,'shelter_analysis'),{...shared,...shelter});
  for(const blockLight of [null,-1,16,1.5]){
    const column=first(p=>p.y===0?{kind:'air',blockLight}:flat(p));
    assert.equal(column.blockLight,null);assert.equal(column.complete,false);assert.equal(column.groundY,-1);
  }
});

test('未见脚格、头格或地面时不报告落脚面，未知顶板和高度范围外的地基保留未知',()=>{
  for(const hidden of [-1,0,1]){
    const column=first(p=>p.y===hidden?null:flat(p));
    assert.equal(column.groundY,null);assert.equal(column.blockLight,null);assert.equal(column.complete,false);
    assert.deepEqual(column.foundation,[null,null,null,null,null,null]);
  }
  assert.equal(first(p=>p.y===2?null:p.y===3?stone:flat(p)).roofY,null);
  const bottom=first(p=>p.y===-14?stone:air);
  assert.equal(bottom.groundY,-14);assert.deepEqual(bottom.foundation,[null,null,null,null,null,null]);
  assert.equal(first(p=>p.y===12?stone:air).groundY,12);
  assert.equal(first(p=>p.y===13?stone:air).groundY,null);
});

test('结构模式只判断边界脚高处的双格开口，未见或异形不当作敞开',()=>{
  const scan=createRegionScan({center,radius:4,mode:'shelter_analysis'});
  /** @type {Read} */
  const read=p=>{
    if(p.x===4&&p.y===1){
      if(p.z===1)return null;
      if(p.z===2)return stone;
      if(p.z===3)return other;
    }
    return flat(p);
  };
  const gaps=[];
  for(;;){
    const {done,column,candidates}=scan.advance(read,signal);
    assert.equal(candidates.length,0);
    if(column?.x===4&&column.z>=0)gaps.push(column.boundaryGap);
    if(done)break;
  }
  assert.deepEqual(gaps,[true,null,false,null,true]);
});

test('半径 24 的平地按圈逐列读完，所有五格见方区域在最后一列到达时恰好出现一次',()=>{
  const origin={x:-42,y:17,z:63},scan=createRegionScan({center:origin,radius:24,mode:'topography'});
  const seen=new Set(),sites=new Set();
  let reads=0,ring=0,maxBatch=0,inside=true;
  /** @type {Read} */
  const read=({x,y,z})=>{
    inside&&=Math.abs(x-origin.x)<=24&&Math.abs(z-origin.z)<=24&&y===origin.y-14+reads%29;
    reads++;
    return y<origin.y?stone:air;
  };
  for(;;){
    const {done,column,candidates}=scan.advance(read,signal);
    if(!column){
      if(done||candidates.length)assert.fail('半列提前发布。');
      continue;
    }
    const x=column.x-origin.x,z=column.z-origin.z,distance=Math.max(Math.abs(x),Math.abs(z));
    assert.ok(distance>=ring);ring=distance;
    assert.equal(column.complete,true);assert.equal(column.groundY,16);
    assert.equal(seen.has(x+','+z),false);seen.add(x+','+z);
    if(seen.size===1)assert.equal(distance,0);
    if(seen.size===25)assert.deepEqual(candidates,[origin]);
    maxBatch=Math.max(maxBatch,candidates.length);
    for(const site of candidates){
      const dx=site.x-origin.x,dz=site.z-origin.z;
      assert.equal(site.y,17);assert.ok(Math.abs(dx)<=22&&Math.abs(dz)<=22);
      assert.ok(Math.abs(dx-x)<=2&&Math.abs(dz-z)<=2);
      for(let i=dx-2;i<=dx+2;i++)for(let j=dz-2;j<=dz+2;j++)assert.ok(seen.has(i+','+j));
      assert.equal(sites.has(dx+','+dz),false);sites.add(dx+','+dz);
    }
    if(done)break;
  }
  assert.ok(inside);assert.equal(reads,69629);assert.equal(seen.size,2401);
  assert.equal(sites.size,2025);assert.equal(maxBatch,2);
  assert.deepEqual(scan.advance(()=>assert.fail('完成后仍读取。'),signal),{done:true,column:null,candidates:[]});
});

test('水、未见或异形格只排除涉及它的候选，保留同高净空的相邻区域和共同下层平台',()=>{
  for(const obstruction of /** @type {(Cell|null)[]} */([water,null,other])){
    const scan=createRegionScan({center,radius:4,mode:'full'});
    const sites=[];
    /** @type {Read} */
    const read=p=>p.x===2&&p.z===0&&p.y===0?obstruction:flat(p);
    for(;;){
      const step=scan.advance(read,signal);
      sites.push(...step.candidates);
      if(step.done)break;
    }
    assert.equal(sites.length,10);assert.ok(sites.every(s=>s.x<0&&s.y===0));
  }
  const scan=createRegionScan({center,radius:4,mode:'topography'});
  /** @type {Read} */
  const tiers=p=>p.y===-4||p.x===0&&p.z===0&&p.y===-1?stone:air;
  for(let i=0;i<25*29-1;i++)assert.equal(scan.advance(tiers,signal).candidates.length,0);
  assert.deepEqual(scan.advance(tiers,signal).candidates,[{x:0,y:-3,z:0}]);
});

test('取消发生在读前或列末读数返回时都不提交该格',()=>{
  const scan=createRegionScan({center,radius:4,mode:'full'});
  const abort=new AbortController();
  for(let i=0;i<28;i++)scan.advance(flat,signal);
  assert.throws(()=>scan.advance(()=>{abort.abort();return water;},abort.signal),{name:'AbortError'});
  assert.throws(()=>scan.advance(()=>assert.fail('取消后仍读取。'),abort.signal),{name:'AbortError'});
  const retry=scan.advance(p=>{assert.equal(p.y,14);return air;},signal);
  assert.equal(retry.column?.waterY,null);assert.equal(retry.column?.complete,true);
});
