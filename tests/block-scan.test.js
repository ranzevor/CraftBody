import test from 'node:test';
import assert from 'node:assert/strict';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { createBlockScan } from '../src/bootstrap/blockScan.js';
import { blockScanContains, blockScanMatches, blockScanParameters, blockScanSchema,
  BlockScanError, isBlockScanRequest } from '../src/contracts/block-scan.js';
import { FakeClock } from './helpers/fakeClock.js';

/** @typedef {import('../src/contracts/block-scan.js').BlockScanRequest} Request */
/** @typedef {import('../src/contracts/block-observation.js').BlockObservation} Block */
/** @typedef {import('../src/contracts/kernel.js').WorldReadContext} Context */
/** @typedef {import('../src/contracts/kernel.js').Position} Position */
const ajv=new Ajv2020({strict:true});
const accepts=ajv.compile({type:'object',...blockScanParameters,additionalProperties:false});
const valid=ajv.compile(blockScanSchema);
const sphere=/** @type {const} */({shape:'sphere',x:-2,y:17,z:8,radius:1});
const dimension='minecraft:overworld';
/** @param {Position} p */
const key=p=>[p.x,p.y,p.z].join(',');
/** @param {string} code */
const fails=code=>/** @param {unknown} error */error=>error instanceof BlockScanError&&error.code===code;
/** @param {Position} position @param {string} [block] @returns {Block} */
function seen(position,block='minecraft:stone'){
  return {position,dimension,block,face:block==='minecraft:air'?null:'up',reason:null,coverage:{strategy:'direct_line_of_sight',complete:true}};
}

function fixture(){
  const clock=new FakeClock(),binding={sessionRef:'bot',epoch:1,dimensionEpoch:1,configurationEpoch:1,worldRevision:1};
  const session={...binding,state:/** @type {const} */('ready'),gameVersion:/** @type {const} */('1.21.1'),
    isolated:false,dimensionRef:dimension,executionGeneration:1};
  const player={scope:{...binding,entityRevision:1},coverage:{player:true},deathObserved:false,identity:{entityId:7},
    body:{eyePosition:{x:-2.5,y:18.62,z:7.5}},position:{position:{yaw:0,pitch:0},revision:0,replyCompleted:true}};
  const world={value:{dimensionRef:dimension,configurationEpoch:1},stateRevision:1};
  const bounds={minX:-10,maxX:10,minZ:-10,maxZ:10};
  const network={binding,lastSequence:1,revision:0,entities:/** @type {object[]} */([])};
  const client={binding,lastSequence:1,revision:0,localVehicleId:null,entities:/** @type {object[]} */([])};
  /** @type {Context[]} */const tokens=[];
  /** @type {Position[]} */const reads=[];
  /** @type {{observe:(p:Position)=>Block,column:(x:number,z:number)=>number|null}} */const hooks={observe:seen,column:()=>world.stateRevision};
  const domain=/** @type {import('../src/bootstrap/blockScan.js').ScanDomain} */(/** @type {unknown} */({
    playerPort:{snapshot:()=>player},
    worldPort:{readDimension:/** @param {Context} context */context=>{tokens.push(context);return world;},
      blockColumnRevision:(/** @type {number} */ x,/** @type {number} */ z)=>hooks.column(x,z),
      readBorder:()=>({value:{bounds},stateRevision:world.stateRevision})},
    entityPort:{readSnapshot:()=>({value:network}),readClientSnapshot:()=>({value:client}),readPlayerMode:()=>0}
  }));
  const source=createBlockScan({getDomain:()=>domain,getSession:()=>session,clock,
    read:(p,signal)=>{assert.ok(!signal.aborted);reads.push(p);return hooks.observe(p);}});
  const port=source.open();
  /** @param {Request} input @param {AbortSignal} [signal] */
  function read(input,signal=new AbortController().signal){
    const result=port.read(input,signal);
    assert.ok(valid(result),JSON.stringify(valid.errors));
    return result;
  }
  return {clock,session,source,port,world,bounds,player,network,client,hooks,read,reads,tokens};
}

test('边界连续收缩越过观察格、角色执行代次变化时，缓存页不再可用',()=>{
  for(const phase of ['border','generation']){
    const f=fixture(),input={...sphere,limit:1};
    const page=f.read(input);assert.ok(page.nextCursor);
    const next={...input,cursor:page.nextCursor},cached=f.read(next);
    f.bounds.maxZ=9.9;
    assert.deepEqual(f.read(next),cached);
    if(phase==='border')f.bounds.maxZ=8;
    else f.session.executionGeneration++;
    assert.throws(()=>f.read(next),fails('cursorExpired'),phase);
  }
});

test('区域观察限定三种完整形状、显式高度、有限名称和页长，不能混用关键词',()=>{
  for(const query of [sphere,{...sphere,shape:'box',verticalRadius:0},{...sphere,shape:'cylinder',verticalRadius:4},
    {...sphere,names:['stone','minecraft:oak_planks']},{...sphere,keyword:'oak_'},{...sphere,radius:0,limit:16}]){
    assert.ok(accepts(query),JSON.stringify(accepts.errors));assert.ok(isBlockScanRequest(query));
  }
  for(const change of [{radius:-1},{radius:5},{y:1.5},{shape:'box'},{shape:'cylinder'},{shape:'circle'},
    {verticalRadius:1},{limit:0},{limit:17},{names:[]},{names:['Stone']},{names:['x:']},{names:['stone','stone']},
    {names:['stone'],keyword:'s'},{keyword:'minecraft:'},{keyword:'stone\n'},{cursor:''},{hidden:true}]){
    const query={...sphere,...change};assert.equal(accepts(query),false);assert.equal(isBlockScanRequest(query),false);
  }
  assert.equal(isBlockScanRequest({...sphere,names:['minecraft:stone','stone']}),false);
  assert.equal(blockScanMatches({...sphere,keyword:'minecraft'},'minecraft:stone'),false);
  assert.equal(blockScanMatches({...sphere,names:['oak_slab']},'minecraft:oak_slab[type=bottom]'),true);
  assert.equal(blockScanContains(sphere,{x:-1,y:18,z:8}),false);
});

test('续查按当前遮挡体几何校验，静止重发不失效，插值移动后不得拼页',()=>{
  const f=fixture(),query={...sphere,limit:1};
  const bounds={minX:-3,minY:17,minZ:7,maxX:-2,maxY:18,maxZ:8};
  f.network.entities.push({entityId:12,type:{name:'minecraft:boat'}});
  f.client.entities.push({entityId:12,type:'minecraft:boat',bounds});
  const first=f.read(query);assert.ok(first.nextCursor);
  f.clock.advanceTo(300);f.client.revision++;f.network.lastSequence++;f.client.lastSequence++;
  const next=f.read({...query,cursor:first.nextCursor});assert.ok(next.nextCursor);
  bounds.minX+=0.5;
  assert.throws(()=>f.read({...query,cursor:next.nextCursor??''}),fails('cursorExpired'));
});

test('球体、圆柱和长方体按格心遍历，续查逐格走原观察口，顺序稳定无重复遗漏',()=>{
  for(const shape of /** @type {const} */(['sphere','box','cylinder'])){
    const f=fixture(),query={...sphere,shape,limit:3,...(shape==='sphere'?{}:{verticalRadius:2})};
    const expected=[];
    for(let dy=-2;dy<=2;dy++)for(let dz=-1;dz<=1;dz++)for(let dx=-1;dx<=1;dx++){
      const count=Number(dx!==0)+Number(dz!==0);
      if(shape==='sphere'&&count+Math.abs(dy)>1||shape==='cylinder'&&count===2)continue;
      expected.push(key({x:-2+dx,y:17+dy,z:8+dz}));
    }
    let page=f.read(query);
    const found=[];
    for(;;){
      assert.ok(page.blocks.length<=3);assert.equal(page.shape,shape);
      assert.equal(page.verticalRadius,shape==='sphere'?1:2);
      found.push(...page.blocks.map(entry=>key(entry.position)));
      if(!page.nextCursor)break;
      assert.equal(page.coverage.complete,false);assert.equal(page.coverage.truncated,true);
      f.clock.advanceTo(f.clock.time+250);f.player.position.revision++;
      f.network.revision++;f.client.revision++;f.client.lastSequence++;f.network.lastSequence++;
      const next={...query,cursor:page.nextCursor};
      page=f.read(next);const count=f.reads.length;
      assert.deepEqual(f.read(next),page);assert.equal(f.reads.length,count);
    }
    assert.equal(page.coverage.complete,true);assert.equal(page.status,'found');
    assert.equal(found[0],key(sphere));assert.deepEqual(found,f.reads.map(key));
    assert.deepEqual(found.sort(),expected.sort());
    assert.ok(f.tokens.length>0&&f.tokens.every(c=>!f.source.validate(c)&&!('authorizationScope' in c)));
  }
});

test('空气只按明确筛选返回，遮挡和未加载不代为未找到，前页未知保留至末页',()=>{
  const f=fixture();
  f.hooks.observe=p=>seen(p,'minecraft:air');
  const empty=f.read(sphere);
  assert.equal(empty.status,'not_found');assert.equal(empty.coverage.complete,true);assert.deepEqual(empty.blocks,[]);
  assert.equal(f.read({...sphere,names:['air']}).blocks.length,7);
  const g=fixture();
  g.hooks.observe=p=>{
    if(p.x===sphere.x||p.y===sphere.y)return {position:p,dimension,face:null,
      get block(){return assert.fail('未观察到的格子不得读取隐藏内容');},
      reason:p.x===sphere.x?'not_visible':'not_loaded',coverage:{strategy:'direct_line_of_sight',complete:false}};
    return seen(p);
  };
  const page=g.read({...sphere,names:['dirt']});
  assert.deepEqual(page.blocks,[]);assert.equal(page.status,'inconclusive');
  assert.equal(page.coverage.complete,false);assert.equal(page.coverage.truncated,false);
  assert.deepEqual([...page.coverage.reasons].sort(),['not_loaded','not_visible']);
  assert.equal(valid({...page,status:'not_found'}),false);
  const h=fixture();
  h.hooks.observe=p=>key(p)===key(sphere)?{...seen(p),block:null,face:null,reason:'unsupported',
    coverage:{strategy:'direct_line_of_sight',complete:false}}:seen(p);
  const first=h.read({...sphere,limit:1});assert.ok(first.nextCursor);
  let tail=first;
  while(tail.nextCursor)tail=h.read({...sphere,limit:1,cursor:tail.nextCursor});
  assert.equal(tail.status,'found');assert.equal(tail.coverage.complete,false);
  assert.deepEqual(tail.coverage.reasons,['unsupported']);
});

test('同步时间片和单页格数限制均可续查，未命中时不虚报检查完整',()=>{
  const f=fixture(),query={...sphere,radius:2,keyword:'ore'};
  f.hooks.observe=p=>{f.clock.advanceTo(f.clock.time+9);return seen(p);};
  const head=f.read(query);assert.equal(f.reads.length,1);assert.ok(head.nextCursor);
  assert.equal(head.status,'inconclusive');assert.deepEqual(head.coverage.reasons,['truncated']);
  f.hooks.observe=seen;
  const middle=f.read({...query,cursor:head.nextCursor});assert.equal(f.reads.length,17);assert.ok(middle.nextCursor);
  const tail=f.read({...query,cursor:middle.nextCursor});
  assert.equal(tail.status,'not_found');assert.equal(tail.nextCursor,null);assert.equal(tail.coverage.complete,true);
  assert.equal(new Set(f.reads.map(key)).size,33);
});

test('续查禁止跨应用及更换条件，名称顺序和默认命名空间表示不影响同一请求',()=>{
  const f=fixture(),query={...sphere,limit:1,names:['stone','dirt']};
  const page=f.read(query);assert.ok(page.nextCursor);
  const next={...query,cursor:page.nextCursor};
  const other=f.source.open(),signal=new AbortController().signal;
  assert.throws(()=>other.read(next,signal),fails('invalidCursor'));
  assert.throws(()=>fixture().read(next),fails('invalidCursor'));
  for(const changes of [{x:3},{shape:/** @type {const} */('box'),verticalRadius:1},{names:['stone']},{radius:2},{limit:2}])
    assert.throws(()=>f.read({...next,...changes}),fails('invalidCursor'));
  assert.equal(f.read({...next,names:['minecraft:dirt','minecraft:stone']}).blocks.length,1);
  f.port.dispose();assert.throws(()=>f.read(next),fails('cursorExpired'));
});

test('光照和范围外更新不打断续页，视线经过的任一列改变或卸载必须重新扫描',()=>{
  for(const change of ['light','distant','path','unloaded']){
    const f=fixture(),query={...sphere,limit:1};
    f.player.body.eyePosition.x=34;
    const revisions=new Map();
    f.hooks.column=(x,z)=>revisions.has(x+','+z)?revisions.get(x+','+z):1;
    const head=f.read(query);assert.ok(head.nextCursor);
    f.world.stateRevision++;
    if(change==='path')revisions.set('1,0',2);
    if(change==='unloaded')revisions.set('1,0',null);
    if(change==='distant')revisions.set('9,0',2);
    const next={...query,cursor:head.nextCursor};
    if(change==='path'||change==='unloaded')assert.throws(()=>f.read(next),fails('cursorExpired'));
    else assert.ok(f.read(next).blocks.length);
  }
});

test('视点、遮挡几何、实体代次、维度或世界变化使原游标失效，过期与超量会释放记录',()=>{
  const query={...sphere,limit:1};
  for(const phase of ['eye','entity','role','epoch','dimension','world','time','capacity']){
    const f=fixture(),first=f.read(query);assert.ok(first.nextCursor);
    if(phase==='eye')f.player.body.eyePosition.y+=0.1;
    if(phase==='entity'){
      f.network.entities.push({entityId:99,type:{name:'minecraft:boat'}});
      f.client.entities.push({entityId:99,type:'minecraft:boat',bounds:{minX:-3}});
    }
    if(phase==='role')f.player.scope.entityRevision++;
    if(phase==='epoch')f.session.epoch++;
    if(phase==='dimension')f.session.dimensionEpoch++;
    if(phase==='world')f.world.stateRevision++;
    if(phase==='time')f.clock.advanceTo(120000);
    if(phase==='capacity')for(let i=0;i<32;i++)f.read(query);
    assert.throws(()=>f.read({...query,cursor:first.nextCursor??''}),fails('cursorExpired'),phase);
  }
});

test('页内世界切换不拼接新旧结果，中断不消耗原游标',()=>{
  const f=fixture(),query={...sphere,limit:2};
  f.hooks.observe=p=>{f.world.stateRevision++;return seen(p);};
  const lost=f.read(query);assert.deepEqual(lost.blocks,[]);assert.equal(lost.status,'inconclusive');
  assert.deepEqual(lost.coverage.reasons,['expired']);assert.equal(lost.nextCursor,null);
  f.hooks.observe=seen;
  const head=f.read(query);assert.ok(head.nextCursor);
  const next={...query,cursor:head.nextCursor},stop=new AbortController();
  f.hooks.observe=p=>{stop.abort();return seen(p);};
  assert.throws(()=>f.read(next,stop.signal),fails('cancelled'));
  f.hooks.observe=seen;assert.equal(f.read(next).blocks.length,2);
});
