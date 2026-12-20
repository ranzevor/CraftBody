import test from 'node:test';
import assert from 'node:assert/strict';
import { minecraftBlockRules as rules } from '../src/adapters/minecraft/blockRulesData.js';
import { minecraftEntityMath as trig } from '../src/adapters/minecraft/entityCollisionData.js';
import { anchorCharges, bedOutline, bedPositions, bedState } from '../src/contracts/bed.js';
import { formatBlockState } from '../src/contracts/block-work.js';
import { aimAtBlock, traceBlockObservation, traceBlockView, traceEntitySight } from '../src/world/blockInteractionRay.js';

/** @typedef {import('../src/contracts/block-rules.js').BlockStateRule} Rule */
/** @typedef {import('../src/contracts/kernel.js').Position} Position */
/** @typedef {import('../src/world/blockInteractionRay.js').ReadBlock} ReadBlock */
const origin={x:0,y:0,z:0},above={x:0.5,y:2.5,z:0.5};
const colors='white orange magenta light_blue yellow lime pink gray light_gray cyan purple blue brown green red black'.split(' ');

/** @param {string} name */
function get(name){
  const rule=rules.stateByName?.(name);
  assert.ok(rule);
  return rule;
}
/** @param {string} name */
function variants(name){
  const base=get(name);
  let id=base.stateId;
  while(id>0&&rules.stateById(id-1).name===base.name)id--;
  const rows=[];
  for(;id<rules.stateCount;id++){
    const rule=rules.stateById(id);
    if(rule.name!==base.name)break;
    rows.push(rule);
  }
  return rows;
}

/** @param {Rule} rule @returns {ReadBlock} */
function world(rule){
  const air=get('air');
  return ({x,y,z})=>{
    const value=x===0&&y===0&&z===0?rule:air;
    return {stateId:value.stateId,rule:value};
  };
}

/** 按两种盒体分解的全部分界面切格，逐格核对并集。 @param {Rule} rule */
function checkShape(rule){
  const bed=bedState(rule),raw=rules.collisionAt(rule.stateId,origin,null).boxes;
  assert.ok(bed&&raw);
  const expected=raw.map(b=>[b.minX,b.minY,b.minZ,b.maxX,b.maxY,b.maxZ]),outline=bedOutline(bed);
  const samples=[0,1,2].map(axis=>{
    const edges=[...new Set([...expected,...outline].flatMap(b=>[b[axis],b[axis+3]]))].sort((a,b)=>a-b);
    return edges.slice(1).map((end,i)=>(edges[i]+end)/2);
  });
  for(const x of samples[0])for(const y of samples[1])for(const z of samples[2]){
    /** @param {readonly number[]} b */
    const inside=b=>x>b[0]&&x<b[3]&&y>b[1]&&y<b[4]&&z>b[2]&&z<b[5];
    assert.equal(outline.some(inside),expected.some(inside),rule.name+' '+rule.stateId);
  }
}

test('16 色床的朝向、占用、两半坐标和轮廓与 1.21.1 注册状态逐一相符',()=>{
  const offset={north:[0,-1],south:[0,1],west:[-1,0],east:[1,0]};
  for(const color of colors){
    const rows=variants(color+'_bed');
    assert.equal(rows.length,16);
    for(const rule of rows){
      const state=bedState(rule);
      assert.ok(state);
      assert.deepEqual(state,{name:rule.name,...rule.properties,occupied:rule.properties.occupied==='true'});
      assert.deepEqual(bedState(formatBlockState(rule)),state);
      const position={x:-8,y:65,z:9},pair=bedPositions(position,state),[dx,dz]=offset[state.facing];
      assert.deepEqual(pair[state.part],position);
      assert.deepEqual(pair.head,{x:pair.foot.x+dx,y:65,z:pair.foot.z+dz});
      checkShape(rule);
    }
  }
});

test('所有朝向从床下看只有外侧两角接地，从上方可观察并击中 9/16 高的床面',()=>{
  for(const rule of variants('red_bed')){
    const read=world(rule),eye={...above};
    const observed=traceBlockObservation(origin,eye,4.5,read,trig,()=>null);
    assert.equal(observed.rule,rule);assert.equal(observed.face,'up');
    const aim=aimAtBlock(origin,eye,4.5,read,trig,undefined,'up');
    assert.equal(aim.hit?.stateId,rule.stateId);assert.ok(aim.hit&&Math.abs(aim.hit.point.y-9/16)<1e-7);
    const boxes=rules.collisionAt(rule.stateId,origin,null).boxes;
    assert.ok(boxes);
    for(const x of [1/16,15/16])for(const z of [1/16,15/16]){
      const leg=boxes.some(b=>b.minY===0&&x>b.minX&&x<b.maxX&&z>b.minZ&&z<b.maxZ);
      const hit=traceBlockView({x,y:-0.5,z},0,-90,2,read,trig).hit;
      assert.ok(hit);assert.equal(hit.face,'down');assert.ok(Math.abs(hit.point.y-(leg?0:3/16))<1e-7);
    }
  }
});

test('床底空隙与床面上方不遮挡，床面本身遮挡视线及交互射线',()=>{
  const read=world(get('blue_bed'));
  for(const y of [1/16,6/16,12/16]){
    const start={x:0.5,y,z:-0.5},end={x:0.5,y,z:1.5},blocked=y===6/16;
    assert.equal(traceEntitySight(start,end,read),blocked?'occluded':null);
    assert.equal(traceBlockView(start,0,0,2,read,trig).hit?.face??null,blocked?'north':null);
  }
});

test('重生锚 0 到 4 次充能状态均保留整格轮廓，区分未充能与未知',()=>{
  const rows=variants('respawn_anchor');
  assert.deepEqual(rows.map(anchorCharges),[0,1,2,3,4]);
  for(const rule of rows){
    assert.equal(anchorCharges(formatBlockState(rule)),Number(rule.properties.charges));
    const read=world(rule);
    assert.equal(traceBlockObservation(origin,above,4.5,read,trig,()=>null).rule,rule);
    assert.equal(aimAtBlock(origin,above,4.5,read,trig,undefined,'up').hit?.point.y,1);
  }
  for(const raw of ['respawn_anchor','respawn_anchor[charges=5]','respawn_anchor[charges=01]',
    'respawn_anchor[charges=1,lit=true]','stone[charges=2]'])assert.equal(anchorCharges(raw),null);
});

test('无效床状态不推算默认朝向，床和锚都不能穿过遮挡进行观察或交互',()=>{
  for(const raw of ['white_bed','stone_bed[facing=north,part=head,occupied=false]',
    'red_bed[facing=up,part=head,occupied=true]','red_bed[facing=east,part=side,occupied=false]',
    'black_bed[facing=south,part=foot,occupied=0]'])assert.equal(bedState(raw),null);
  for(const name of ['red_bed','respawn_anchor']){
    const read=world(get(name)),stone=get('stone');
    let exposed=false;
    /** @type {ReadBlock} */
    const covered=p=>{
      if(p.x===0&&p.y===0&&p.z===0)exposed=true;
      return p.y===1?{stateId:stone.stateId,rule:stone}:read(p);
    };
    assert.equal(traceBlockObservation(origin,above,4.5,covered,trig,()=>null).rule,null);
    assert.equal(exposed,false);
    assert.equal(aimAtBlock(origin,above,4.5,covered,trig).hit,null);
    assert.equal(aimAtBlock(origin,above,4.5,read,trig,()=>'entityOccluded').hit,null);
    const invalid=world({...get(name),properties:{}});
    assert.equal(aimAtBlock(origin,above,4.5,invalid,trig).reason,'unsupportedOutline');
  }
});
