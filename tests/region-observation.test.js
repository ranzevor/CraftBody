import test from 'node:test';
import assert from 'node:assert/strict';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { minecraftBlockRules as rules } from '../src/adapters/minecraft/blockRulesData.js';
import { createRegionObservation } from '../src/bootstrap/regionObservation.js';
import { getPlayerToolSpecs, validatePlayerParameters } from '../src/application/playerTools.js';
import { validatePlayerResult } from '../src/application/playerResults.js';
import { playerIntentOutputSchema, playerOutputSchema } from '../src/contracts/player-results.js';
import { matchesRegion, matchesRegionRequest } from '../src/contracts/region.js';
import { FakeClock } from './helpers/fakeClock.js';
import { playerApplicationFixture } from './helpers/playerApplication.js';

/** @typedef {import('../src/contracts/region.js').RegionPage} Page */
const center=Object.freeze({x:-3,y:17,z:11}),dimension='minecraft:overworld';
const signal=new AbortController().signal;
const scope={radius:4};
function fixture(){
  const clock=new FakeClock();
  const hooks={key:'a',reads:0,ready:true,hidden:false,time:0,onRead:()=>{}};
  const solid=rules.stateByName?.('stone'),air=rules.stateByName?.('air');
  if(!solid||!air)throw Error('需要地表方块。');
  const port=createRegionObservation({clock,rules,origin:()=>center,
    version(input,_signal,light){
      assert.equal(input.radius,4);assert.equal(light,true);
      return hooks.ready?{key:hooks.key,dimension}:null;
    },
    readSurface(position){
      hooks.reads++;hooks.onRead();
      if(hooks.time)clock.advanceTo(clock.nowMonoMs()+hooks.time);
      const rule=position.y<center.y?solid:air;
      const visible=!hooks.hidden||position.x!==center.x||position.z!==center.z||position.y!==16;
      return {observation:{position,dimension,block:visible?rule.name:null,face:null,
        reason:visible?null:'not_visible',coverage:{strategy:'direct_line_of_sight',complete:visible}},
        cell:visible?{rule,blockLight:0,skyLight:null}:null};
    }
  });
  return {port,hooks,clock};
}

/** @param {any} data */
const result=data=>({kind:'result',outcome:'achieved',data});
/** @param {any} page */
const validate=page=>validatePlayerResult('observe_world',result(page),'region');

test('区域观察保留中心和模式，逐圈确认全部列及平台，同一页重复读取不推进',async()=>{
  const tool=getPlayerToolSpecs().find(spec=>spec.name==='observe_world');
  assert.ok(tool);
  const check=new Ajv2020({strict:true}).compile(tool.outputSchema);
  for(const mode of /** @type {const} */(['full','topography','shelter_analysis'])){
    const {port,hooks}=fixture();
    const input={...scope,mode};
    let page=await port.read(input,signal),seen=0,sites=0;
    const keys=new Set();
    for(;;){
      validate(page);
      assert.ok(check(result(page)),JSON.stringify(check.errors?.slice(-2)));
      assert.deepEqual(page.center,center);
      for(const col of page.columns){
        assert.equal(col.groundY,16);assert.equal(col.blockLight,0);
        assert.equal(col.waterY,mode==='shelter_analysis'?undefined:null);
        assert.deepEqual(col.foundation,mode==='topography'?undefined:[true,true,true,true,true,true]);
        keys.add(col.x+','+col.z);
      }
      seen+=page.columns.length;sites+=page.candidates.length;
      if(!page.nextCursor)break;
      assert.equal(page.complete,false);
      const next={...input,cursor:page.nextCursor};
      page=await port.read(next,signal);
      const reads=hooks.reads;
      assert.deepEqual(await port.read(next,signal),page);
      assert.equal(hooks.reads,reads);
    }
    assert.equal(seen,81);assert.equal(keys.size,81);assert.equal(hooks.reads,81*29);
    assert.equal(sites,mode==='shelter_analysis'?0:25);
    assert.equal(page.complete,true);assert.equal(page.reason,null);
    port.dispose();
  }
});

test('未同步时不补地形，遮挡中心后前页未知延续到末页且不能拼出平台',async()=>{
  const {port,hooks}=fixture();
  hooks.ready=false;
  const none=await port.read(scope,signal);
  validate(none);assert.equal(none.reason,'not_synced');assert.deepEqual(none.columns,[]);
  hooks.ready=true;hooks.hidden=true;
  let page=await port.read(scope,signal);
  assert.equal(page.columns[0].groundY,null);assert.equal(page.columns[0].blockLight,null);
  for(;;){
    validate(page);assert.equal(page.reason,'not_visible');assert.equal(page.complete,false);
    assert.deepEqual(page.candidates,[]);
    if(!page.nextCursor)break;
    page=await port.read({...scope,cursor:page.nextCursor},signal);
  }
  port.dispose();
});

test('区域读口绑定原查询、角色、视点与方块光修订，版本变化和取消均不拼页',async()=>{
  const {port,hooks,clock}=fixture(),other=fixture();
  const first=await port.read(scope,signal);
  assert.ok(first.nextCursor);
  const next={...scope,cursor:first.nextCursor};
  await assert.rejects(other.port.read(next,signal),{code:'invalidCursor'});
  await assert.rejects(port.read({...next,mode:'topography'},signal),{code:'invalidCursor'});
  await assert.rejects(port.read({...next,...center},signal),{code:'invalidCursor'});
  const second=await port.read(next,signal);
  assert.ok(second.nextCursor);
  hooks.ready=false;
  await assert.rejects(port.read(next,signal),{code:'cursorExpired'});
  hooks.ready=true;
  await assert.rejects(port.read(next,signal),{code:'cursorExpired'});
  const again=await port.read(scope,signal);
  assert.ok(again.nextCursor);
  hooks.key='b';
  await assert.rejects(port.read({...scope,cursor:again.nextCursor},signal),{code:'cursorExpired'});
  await assert.rejects(port.read(next,signal),{code:'cursorExpired'});
  hooks.key='a';
  await assert.rejects(port.read({...scope,cursor:second.nextCursor},signal),{code:'cursorExpired'});
  const fresh=await port.read(scope,signal);
  assert.ok(fresh.nextCursor);
  clock.advanceTo(clock.nowMonoMs()+120000);
  await assert.rejects(port.read({...scope,cursor:fresh.nextCursor},signal),{code:'cursorExpired'});
  hooks.onRead=()=>{hooks.key='c';};
  const changed=await port.read(scope,signal);
  assert.equal(changed.reason,'expired');assert.equal(changed.columns.length,0);
  const controller=new AbortController();
  hooks.time=8;
  hooks.onRead=()=>{controller.abort();};
  await assert.rejects(port.read(scope,controller.signal),{code:'cancelled'});
  hooks.onRead=()=>{};
  const inFlight=port.read(scope,signal);
  port.dispose();
  await assert.rejects(inFlight,{code:'cancelled'});
  other.port.dispose();
});

test('区域中心只允许三轴全填或全省略，目录和运行时对合法邻值、空光和错误变体一致',async()=>{
  const tool=getPlayerToolSpecs().find(spec=>spec.name==='observe_world');
  assert.ok(tool);
  const input=new Ajv2020({strict:true}).compile(tool.inputSchema);
  for(const fields of [{},{...center,radius:4,mode:'full'},{...center,radius:24,mode:'shelter_analysis',cursor:'next'}]){
    const row={intent:'region',...fields};
    assert.ok(input(row));assert.doesNotThrow(()=>validatePlayerParameters(row,'observe_world'));
  }
  for(const fields of [{x:1},{x:1,z:2},{y:0},{z:0},{...center,z:0.5},{radius:3},{radius:25},{mode:'other'},{cursor:''},{limit:1}]){
    const row={intent:'region',...fields};
    assert.equal(input(row),false);assert.throws(()=>validatePlayerParameters(row,'observe_world'));
  }
  const {port}=fixture();
  const first=await port.read(scope,signal);
  assert.ok(matchesRegionRequest(first,scope,dimension));
  assert.equal(matchesRegionRequest(first,{radius:5},dimension),false);
  assert.equal(matchesRegionRequest(first,{...scope,...center,x:0},dimension),false);
  assert.equal(matchesRegionRequest(first,scope,'minecraft:the_nether'),false);
  const [head,...tail]=first.columns;
  for(const bad of [{...head,x:undefined},{...head,x:0},{...head,groundY:null},{...head,blockLight:null},
    {...head,waterY:16},{...head,waterY:17},{...head,waterY:18},{...head,groundY:30},{...head,boundaryGap:true},{...head,waterY:33},{...head,roofY:18},{...head,foundation:null}]){
    assert.throws(()=>validate({...first,columns:[bad,...tail]}));
  }
  for(const page of [{...first,complete:true},{...first,columns:tail},{...first,candidates:[center]},
    {...first,columns:[head,head,...tail.slice(1)]},{...first,nextCursor:null}]){
    assert.equal(matchesRegion(page),false);assert.throws(()=>validate(page));
  }
  port.dispose();
});

test('区域列的模式和字段边界在逐意图及工具 Schema 中一致',async()=>{
  const ajv=new Ajv2020({strict:true});
  const checks=[playerIntentOutputSchema('observe_world','region'),playerOutputSchema('observe_world')].map(schema=>ajv.compile(schema));
  const {port}=fixture();
  for(const mode of /** @type {const} */(['full','topography','shelter_analysis'])){
    const page=await port.read({...scope,mode},signal),[first,...tail]=page.columns;
    for(const check of checks){
      assert.ok(check(result(page)));
      for(const key of Object.keys(first)){
        /** @type {Record<string,unknown>} */const changed={...first};
        delete changed[key];
        assert.equal(check(result({...page,columns:[changed,...tail]})),false,mode+' '+key);
      }
      if(mode!=='full'){
        const extra=mode==='topography'?{roofY:null}:{waterY:null};
        assert.equal(check(result({...page,columns:[{...first,...extra},...tail]})),false);
      }
      if(mode==='shelter_analysis')assert.equal(check(result({...page,candidates:[center]})),false);
    }
  }
  port.dispose();
});

test('同一平面的两格净空不可再作为平台地面，候选高度必须和本页可见层相容',async()=>{
  const {port}=fixture();
  let page=await port.read(scope,signal);
  while(!page.candidates.length){
    assert.ok(page.nextCursor);
    page=await port.read({...scope,cursor:page.nextCursor},signal);
  }
  const [site,...rest]=page.candidates;
  assert.deepEqual(site,center);
  for(const delta of [1,2,-1,-2]){
    const candidates=[{...site,y:site.y+delta},...rest];
    assert.throws(()=>validate({...page,candidates}));
  }
  validate({...page,candidates:[{...site,y:site.y+3},...rest]});
  port.dispose();
});

test('玩家调用按角色保存区域续页，跨角色拒绝，范围或维度与请求不符的结果不能投影',async t=>{
  const f=playerApplicationFixture();t.after(f.close);
  const a=fixture(),b=fixture();
  let mismatch=false;
  Object.assign(f.bots[0],{openRegionObservation:()=>({...a.port,
    /** @param {import('../src/contracts/region.js').RegionRequest} input @param {AbortSignal} signal */
    async read(input,signal){const page=await a.port.read(input,signal);return mismatch?{...page,dimension:'minecraft:the_end'}:page;}
  })});
  Object.assign(f.bots[1],{openRegionObservation:()=>b.port});
  const roles=/** @type {any} */(await f.application.call('get_game_context',{intent:'roles'},{requestKey:'roles',signal})).data.roles;
  let id=0;
  /** @param {number} role @param {string} [cursor] */
  const call=async(role,cursor)=>/** @type {Page} */(/** @type {any} */(await f.application.call('observe_world',
    {intent:'region',roleRef:roles[role].roleRef,...scope,...(cursor?{cursor}:{})},{requestKey:'map-'+(++id),signal})).data);
  const first=await call(0);
  assert.ok(first.nextCursor);
  await assert.rejects(call(1,first.nextCursor),{code:'invalidCursor'});
  assert.equal(b.hooks.reads,0);
  const second=await call(0,first.nextCursor);
  assert.notDeepEqual(second.columns,first.columns);
  mismatch=true;
  await assert.rejects(call(0),{code:'invalidResult'});
});
