import assert from 'node:assert/strict';
import test from 'node:test';
import { createBuildPreview } from '../src/perception/buildPreview.js';
import { matchesPlacementPage, matchesPlacementRequest } from '../src/contracts/build-preview.js';
import { playerIntentOutputSchema, playerOutputSchema } from '../src/contracts/player-results.js';
import { validatePlayerResult } from '../src/application/playerResults.js';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { BlockScanError } from '../src/contracts/block-scan.js';

/** @typedef {import('../src/perception/buildPreview.js').BuildPreviewRequest} Request */
/** @typedef {import('../src/perception/buildPreview.js').BuildPreviewPorts} Ports */
/** @typedef {import('../src/contracts/kernel.js').Position} Position */
/** @typedef {import('../src/contracts/block-work.js').Face} Face */
const one=/** @type {const} */({radius:0,maxVerticalDiff:0,faceFilter:'up'});
const feet={x:-0.25,y:64,z:0.5},eye={...feet,y:65.62},center={x:-1,y:64,z:0},dimension='minecraft:overworld';
const support={...center,y:63},side={...center,z:1};
/** @param {Position} p */
const key=p=>[p.x,p.y,p.z].join(',');

function fixture(){
  const abort=new AbortController();
  const state={time:0,cost:0,revision:1,eye,reads:0,queries:/** @type {string[]} */([]),
    occupied:/** @type {boolean|null} */(false),blocks:/** @type {Map<string,string|null>} */(new Map()),
    observed:/** @type {Face} */('up'),blocked:false,far:false,changed:false,cancel:false,
    faces:/** @type {Face[]} */([]),missingView:false};
  function tick(){state.reads++;state.time+=state.cost;}
  /** @type {Ports} */
  const ports={
    clock:{nowMonoMs:()=>state.time},
    snapshot:()=>state.missingView?null:{dimension,revision:state.revision,feet,eye:state.eye},
    block(position,signal){
      assert.equal(signal,abort.signal);tick();
      if(state.changed)state.revision++;
      if(state.cancel)abort.abort();
      const id=key(position);
      state.queries.push(id);
      const block=state.blocks.has(id)?state.blocks.get(id)??null:position.y===63?'minecraft:stone':'minecraft:air';
      return {dimension,position,block,face:block&&block!=='minecraft:air'?state.observed:null,
        reason:block?null:'not_visible',coverage:{strategy:'direct_line_of_sight',complete:block!==null}};
    },
    face({x,y,z,face},signal){
      assert.equal(signal,abort.signal);assert.ok(face);tick();state.faces.push(face);
      const reason=state.far?'out_of_reach':state.blocked?'face_unreachable':null;
      return {dimension,position:{x,y,z},face:reason?null:face,withinReach:!state.far,needsTurn:reason?null:true,
        reason,coverage:{strategy:'direct_line_of_sight',complete:true}};
    },
    occupied(position,signal){assert.equal(signal,abort.signal);tick();return state.occupied;}
  };
  const preview=createBuildPreview(ports);
  /** @param {Request} input */
  function read(input){return preview.read(input,abort.signal);}
  /** @param {Request} input */
  function collect(input){
    const first=read(input),rows=[...first.candidates];
    let page=first,count=1;
    while(page.nextCursor){
      assert.equal(page.complete,false);assert.ok(++count<=100);
      page=read({...input,cursor:page.nextCursor});assert.ok(page.candidates.length<=8);
      rows.push(...page.candidates);
    }
    return {first,last:page,rows};
  }
  return {state,read,collect,preview};
}

test('公开候选按真实相邻方向、距离和评分核验，不能跨维度复用或混入地形列',()=>{
  const {read}=fixture();
  const value=read(one),[row]=value.candidates;
  const result=(/** @type {object} */ data)=>({kind:'result',outcome:'achieved',data});
  const check=(/** @type {object} */ data)=>validatePlayerResult('observe_world',result(data),'build_preview');
  const ajv=new Ajv2020({strict:true});
  const checkers=[playerIntentOutputSchema('observe_world','build_preview'),playerOutputSchema('observe_world')].map(s=>ajv.compile(s));
  for(const accepts of checkers){
    assert.equal(accepts(result(value)),true);
    for(const key of Object.keys(value)){
      /** @type {Record<string,unknown>} */const bad={...value};
      delete bad[key];
      assert.equal(accepts(result(bad)),false,key);
      assert.equal(accepts(result({...bad,columns:[]})),false,key);
      assert.equal(accepts(result({...bad,mode:'full'})),false,key);
      assert.equal(accepts(result({...bad,radius:4})),false,key);
    }
    assert.equal(accepts(result({...value,mode:'full',radius:4})),false);
    assert.equal(accepts(result({...value,candidates:Array(9).fill(row)})),false);
    assert.equal(accepts(result({...value,candidates:[{...row,score:2}]})),false);
  }
  check(value);
  assert.ok(matchesPlacementPage(value));
  assert.equal(matchesPlacementRequest(value,one,dimension),false);
  const visible={...one,avoidEntities:false};
  assert.ok(matchesPlacementRequest(value,visible,dimension));
  assert.equal(matchesPlacementRequest(value,visible,'minecraft:the_end'),false);
  assert.equal(matchesPlacementRequest(value,{...visible,faceFilter:'horizontal'},dimension),false);
  assert.equal(matchesPlacementRequest(value,{...visible,reachDistance:0.5},dimension),false);
  assert.ok(matchesPlacementRequest(value,{...visible,reachDistance:0.5,requireReach:false},dimension));
  const {reference}=row;
  for(const bad of [{...row,score:0},{...row,distance:row.distance+1},{...row,reference:{...reference,face:null}},
    {...row,reference:{...reference,position:center}},{...row,reference:{...reference,block:'minecraft:air'}},
    {...row,reference:{...reference,face:'south'}},{...row,position:{...center,x:8},
      reference:{...reference,position:{...support,x:8}}}])assert.throws(()=>check({...value,candidates:[bad]}));
  assert.throws(()=>check({...value,candidates:[row,row]}));
  assert.throws(()=>check({...value,reason:'not_loaded'}));
  assert.throws(()=>check({...value,nextCursor:'more'}));
  assert.throws(()=>check({...value,dimension:null}));
});

test('圆柱范围按格心到眼位距离排序，同距按 y、z、x，在续页中不重不漏',()=>{
  const {collect}=fixture();
  const {rows,first,last}=collect({...one,radius:3,maxResults:100});
  const expected=[];
  for(let x=-3;x<=3;x++)for(let z=-3;z<=3;z++)if(x*x+z*z<=9)
    expected.push({x:center.x+x,y:center.y,z:center.z+z});
  /** @param {Position} point */
  const distance=point=>Math.hypot(point.x+0.5-eye.x,point.y+0.5-eye.y,point.z+0.5-eye.z);
  // 这一层高度相同，用水平距离平方精确区分并列，避免 hypot 归一化时的舍入误差。
  /** @param {Position} p */
  const horizontal=p=>(p.x+0.5-eye.x)**2+(p.z+0.5-eye.z)**2;
  expected.sort((a,b)=>horizontal(a)-horizontal(b)||a.z-b.z||a.x-b.x);
  assert.deepEqual(first.center,center);assert.ok(first.nextCursor);assert.equal(last.complete,true);
  assert.deepEqual(rows.map(row=>row.position),expected);
  for(const row of rows){
    assert.equal(row.reference.face,'up');assert.equal(row.reference.block,'minecraft:stone');
    assert.deepEqual(row.reference.position,{...row.position,y:63});
    assert.ok(Math.abs(row.distance-distance(row.position))<1e-12);assert.equal(row.score,1/(1+row.distance));
  }
});

test('保留点击面的方向，墙面和天花板不互换，垂直范围不越界',()=>{
  const {state,read,collect}=fixture();
  state.blocks.set(key(side),'minecraft:glass');
  state.blocks.set('-1,65,0','minecraft:dirt');
  const wall=read({...one,faceFilter:'horizontal'});
  assert.deepEqual(wall.candidates[0].reference.position,side);assert.equal(wall.candidates[0].reference.face,'north');
  assert.equal(read({...one,faceFilter:'down'}).candidates[0].reference.face,'down');
  assert.equal(read({...one,faceFilter:'any'}).candidates[0].reference.face,'up');
  assert.deepEqual(state.faces,['north','down','up']);
  state.blocks.clear();
  state.blocks.set(key(center),'minecraft:stone');
  assert.equal(read(one).candidates.length,0);
  const raised=collect({...one,maxVerticalDiff:1});
  assert.deepEqual(raised.rows.map(row=>row.position),[{...center,y:65}]);
});

test('自定距离与当前实际触及分别查验；放宽可见面也不穿透不可见参考方块',()=>{
  const {state,read}=fixture();
  const bound=read(one).candidates[0].distance;
  assert.equal(read({...one,reachDistance:bound}).candidates.length,1);
  assert.equal(read({...one,reachDistance:bound-0.001}).candidates.length,0);
  state.far=true;
  assert.equal(read(one).candidates.length,0);
  assert.equal(read({...one,requireReach:false,reachDistance:0.5}).candidates.length,1);
  state.observed='north';
  assert.equal(read({...one,requireReach:false}).candidates.length,0);
  state.far=false;state.blocked=true;
  assert.equal(read(one).candidates.length,0);
  assert.equal(read({...one,requireVisibleReference:false}).candidates.length,1);
  assert.equal(read({...one,requireReach:false}).candidates.length,0);
  state.observed='up';
  assert.equal(read({...one,requireReach:false}).candidates.length,1);
  assert.equal(read(one).candidates.length,0);
  state.blocks.set(key(support),null);
  const hidden=read({...one,requireVisibleReference:false,requireReach:false,requireSafeSupport:false,avoidHazards:false});
  assert.equal(hidden.reason,'not_visible');assert.equal(hidden.complete,false);assert.deepEqual(hidden.candidates,[]);
});

test('危险邻格、实体占位与参考安全分别筛选，未知不冒充已确认',()=>{
  const {state,read}=fixture();
  for(const hazard of ['lava','fire','soul_fire']){
    state.blocks.set(key(side),'minecraft:'+hazard);
    assert.equal(read(one).candidates.length,0);
    assert.equal(read({...one,avoidHazards:false}).candidates.length,1);
  }
  state.blocks.set(key(side),null);
  assert.equal(read(one).reason,'not_visible');assert.equal(read(one).candidates.length,0);
  state.blocks.clear();state.blocks.set(key(support),'minecraft:magma_block');
  assert.deepEqual(read(one).candidates,[]);
  assert.equal(read({...one,requireSafeSupport:false}).candidates.length,1);
  for(const name of ['cactus','campfire','soul_campfire','crafting_table','unknown_support']){
    state.blocks.set(key(support),'minecraft:'+name);
    assert.deepEqual(read({...one,requireSafeSupport:false,avoidHazards:false}).candidates,[]);
  }
  state.blocks.set(key(support),'minecraft:gold_block');
  assert.equal(read(one).candidates.length,1);
  state.blocks.clear();state.occupied=true;
  assert.deepEqual(read(one).candidates,[]);assert.equal(read({...one,avoidEntities:false}).candidates.length,1);
  state.occupied=null;
  const unknown=read(one);
  assert.equal(unknown.complete,false);assert.equal(unknown.reason,'not_synced');assert.deepEqual(unknown.candidates,[]);
});

test('单页至多八条，maxResults 是全程上限，恰好遍历完时才报告完整',()=>{
  const {collect,read}=fixture();
  const {first,last,rows}=collect({...one,radius:3,avoidEntities:false,avoidHazards:false,
    requireReach:false,requireVisibleReference:false,maxResults:9});
  assert.equal(first.candidates.length,8);assert.equal(rows.length,9);
  assert.equal(last.nextCursor,null);assert.equal(last.complete,false);assert.equal(last.reason,null);
  assert.equal(read({...one,maxResults:1}).complete,true);
});

test('最大查询范围首片工作量有界，单格分片保留已完成的射线',()=>{
  const large=fixture();
  const first=large.read({radius:128,maxVerticalDiff:16,requireReach:false,maxResults:100});
  assert.ok(first.nextCursor);assert.ok(large.state.reads<=16);
  const {state,collect}=fixture();
  state.cost=8;
  const {rows,last}=collect(one);
  assert.equal(rows.length,1);assert.equal(last.complete,true);
  assert.equal(state.queries.length,7);assert.equal(new Set(state.queries).size,7);assert.equal(state.faces.length,1);
});

test('续查绑定角色、视点、修订与筛选条件，同页重读不消耗额度',()=>{
  for(const mode of ['time','revision','eye']){
    const {read,state}=fixture();
    const input={...one,radius:3},cursor=read(input).nextCursor;
    assert.ok(cursor);
    assert.throws(()=>fixture().read({...input,cursor}),{code:'invalidCursor'});
    assert.throws(()=>read({...input,cursor,avoidEntities:false}),{code:'invalidCursor'});
    const page=read({...input,cursor}),before=state.reads;
    assert.deepEqual(read({...input,cursor}),page);assert.equal(state.reads,before);
    if(mode==='time')state.time+=120000;
    if(mode==='revision')state.revision++;
    if(mode==='eye')state.eye={...eye,x:eye.x+0.1};
    assert.throws(()=>read({...input,cursor}),{code:'cursorExpired'});
  }
});

test('持续推进超过两分钟仍能继续，旧页重放不续期也不消耗后页',()=>{
  const {state,read}=fixture(),input={...one,radius:4,maxResults:100};
  const first=read(input),cursor=first.nextCursor;assert.ok(cursor);
  state.time+=90000;
  const second=read({...input,cursor});assert.ok(second.nextCursor);
  assert.deepEqual(read({...input,cursor}),second);
  state.time+=90000;
  assert.throws(()=>read({...input,cursor}),{code:'cursorExpired'});
  assert.ok(read({...input,cursor:second.nextCursor}).nextCursor);
});

test('观察中途过期、取消与关闭均不发布已失效候选',()=>{
  const {read,state,preview}=fixture();
  state.changed=true;
  const changed=read(one);
  assert.equal(changed.reason,'expired');assert.equal(changed.center,null);assert.deepEqual(changed.candidates,[]);
  state.changed=false;state.missingView=true;
  assert.equal(read(one).reason,'not_synced');
  preview.dispose();assert.throws(()=>read(one),{code:'cursorExpired'});
  const cancelled=fixture();cancelled.state.cancel=true;
  assert.throws(()=>cancelled.read(one),{code:'cancelled'});assert.equal(cancelled.state.reads,1);
});

test('限定输入在访问世界前校验，合法边界可读取',()=>{
  const {read,state}=fixture();
  for(const input of [{radius:-1},{radius:129},{maxVerticalDiff:17},{maxVerticalDiff:0.5},{reachDistance:NaN},
    {reachDistance:0.49},{reachDistance:33},{maxResults:0},{maxResults:101},{cursor:''}]){
    assert.throws(()=>read(input),BlockScanError);
  }
  assert.equal(state.reads,0);
  assert.equal(read({...one,reachDistance:32,maxResults:100}).candidates.length,1);
});
