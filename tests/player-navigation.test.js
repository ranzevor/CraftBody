import test from 'node:test';
import assert from 'node:assert/strict';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { getPlayerToolSpecs, validatePlayerParameters, PlayerToolError } from '../src/application/playerTools.js';
import { createActionResult } from '../src/contracts/action-result.js';
import { FakeClock } from './helpers/fakeClock.js';
import { playerApplicationFixture } from './helpers/playerApplication.js';

const signal=new AbortController().signal;
const request=(/** @type {string} */ requestKey)=>({requestKey,signal});
const position={x:8.5,y:17.5,z:8.5};
const preview={intent:'route_preview',...position};
const reach={intent:'reach',...position};
const turn=()=>new Promise(resolve=>setImmediate(resolve));
const invalid=(/** @type {unknown} */ error)=>error instanceof PlayerToolError&&error.code==='invalidResult';
const success={arrived:true,position,sentToServer:true,message:null};

test('交互查询传递指定面，拒绝错误目标或错误命中，不代替角色转向',async t=>{
  const f=playerApplicationFixture();t.after(f.close);
  const bot=f.bots[0],before=bot.queue.getRevision();
  const target={x:8,y:18,z:10},args={...target,intent:'interaction',face:'north'};
  const hit={position:target,dimension:'minecraft:overworld',withinReach:true,needsTurn:false,
    face:'north',reason:null,coverage:{strategy:'direct_line_of_sight',complete:true}};
  let value=/** @type {object} */(hit);
  Object.assign(bot,{observations:{...bot.observations,
    interaction:(/** @type {any} */ goal,/** @type {AbortSignal} */ readSignal)=>{
      assert.deepEqual(goal,{...target,face:'north'});assert.equal(readSignal,signal);
      return value;
    }}});
  const read=async()=>/** @type {any} */(await f.application.call('observe_world',args,request('query')));
  assert.deepEqual((await read()).data,hit);
  for(const change of [{face:'up'},{position:{...target,x:12}},{reason:'out_of_reach'},{withinReach:false},{debug:true}]){
    value={...hit,...change};
    await assert.rejects(read(),invalid);
  }
  value={...hit,reason:'face_unreachable',face:null,needsTurn:null};
  assert.deepEqual((await read()).data,value);
  assert.throws(()=>validatePlayerParameters({...args,face:'behind'},'observe_world'));
  assert.equal(bot.queue.getRevision(),before);
});

test('步行和预览的脚位、距离及期限在工具目录与实际入口保持一致',()=>{
  const ajv=new Ajv2020({strict:true});
  for(const [name,value] of /** @type {const} */([['navigate',reach],['observe_world',preview]])){
    const check=ajv.compile(getPlayerToolSpecs().find(tool=>tool.name===name).inputSchema);
    for(const change of [{},{mode:'walk'},{mode:'water'},{mode:'water_only'},{mode:'wade'},{mode:'rail',y:17},{mode:'boat',y:17},{mode:'horse',y:17},{x:-1.125,distance:0.1},{z:0.1,y:-0.5,distance:8},{y:2047.5}]) {
      const input={...value,...change};
      assert.ok(check(input));assert.deepEqual(validatePlayerParameters(input,name),input);
    }
    for(const launch of [true,false]){
      const input={...value,y:17,mode:'rail',launch};
      assert.equal(check(input),name==='navigate');
      if(name==='navigate')assert.deepEqual(validatePlayerParameters(input,name),input);
      else assert.throws(()=>validatePlayerParameters(input,name));
    }
    for(const change of [{launch:true},{mode:'walk',launch:false},{mode:'boat',launch:false},{mode:'boat',launch:true},{mode:'horse',launch:true},{mode:'horse',launch:false},{mode:'rail',launch:1},{mode:'swim'},{mode:'waterOnly'},{mode:null},{y:0.2},{y:2048},{distance:0},{distance:8.1},{x:'8.5'},{x:30000001},{allowDig:true},
      {timeoutMs:name==='navigate'?120001:5000}]){
      const input={...value,...change};
      assert.equal(check(input),false);assert.throws(()=>validatePlayerParameters(input,name));
    }
  }
});

test('矿车到站只调用乘车入口，重复请求不再按键，等待外部供电不冒充按键',async t=>{
  const f=playerApplicationFixture();t.after(f.close);
  const bot=f.bots[0],point={x:8.5,y:17,z:8.5};
  const input={...reach,...point,mode:'rail'};
  Object.assign(bot,{motionControl:{reach:()=>assert.fail('不能改为步行')}});
  await assert.rejects(f.application.call('navigate',input,request('noCart')),{code:'actionUnavailable'});
  /** @type {boolean[]} */const prepared=[];
  /** @type {boolean[]} */const executed=[];
  Object.assign(bot,{motionControl:{
    prepareRail(/** @type {object} */ goal,/** @type {boolean} */ launch){
      assert.deepEqual(goal,{...point,distance:0.2,mode:'rail'});
      prepared.push(launch);
      return async()=>{
        executed.push(launch);
        return createActionResult('achieved',{...success,message:'矿车行程 · 已在目标制动轨停稳。',position:{...point,y:17.0625},sentToServer:launch});
      };
    }
  }});
  for(const launch of [false,true]){
    const args=launch?{...input,launch}:input,key=launch?'depart':'external';
    const accepted=/** @type {any} */(await f.application.call('navigate',args,request(key)));
    assert.deepEqual(await f.application.call('navigate',args,request(key)),accepted);
    await assert.rejects(f.application.call('navigate',{...input,launch:!launch},request(key)),{code:'requestConflict'});
    await turn();
    const status={intent:'status',operationRef:accepted.operation.ref};
    const read=/** @type {any} */(await f.application.call('inspect_operations',status,request('read')));
    assert.deepEqual(read.data.operation.data,{...success,message:'矿车行程 · 已在目标制动轨停稳。',position:{...point,y:17.0625},sentToServer:launch});
  }
  assert.deepEqual(prepared,[false,true]);assert.deepEqual(executed,prepared);
  let writes=0;
  Object.assign(bot,{motionControl:{prepareRail:()=>async()=>{writes++;return createActionResult('unknown',null);}}});
  const args={...input,launch:true};
  const queued=/** @type {any} */(await f.application.call('navigate',args,request('uncertain')));
  await turn();
  const status={intent:'status',operationRef:queued.operation.ref};
  const result=/** @type {any} */(await f.application.call('inspect_operations',status,request('recover')));
  const operation=result.data.operation;
  assert.equal(operation.outcome,'unknown');assert.equal(operation.error.code,'EFFECT_UNCONFIRMED');
  assert.equal(operation.data,undefined);
  await f.application.call('navigate',args,request('uncertain'));
  assert.equal(writes,1);
});

test('矿车和地面回执不可互换，放宽距离仍须预览到同一轨道格',async t=>{
  const f=playerApplicationFixture();t.after(f.close);
  const bot=f.bots[0],target={x:8.5,y:17,z:8.5},rail={...target,distance:2,mode:'rail'};
  let last=target;
  const result=(/** @type {string|null} */ message)=>createActionResult('achieved',{...success,position:target,sentToServer:false,message});
  Object.assign(bot,{observations:{...bot.observations,routePreview:()=>({
    target,distance:2,mode:'rail',route:[last],reason:null,materials:[],terrainChanges:false
  })},motionControl:{prepareRail:()=>async()=>result(null),reach:async()=>result('矿车行程 · 已在目标制动轨停稳。')}});
  const peek=async()=>/** @type {any} */(await f.application.call('observe_world',{...preview,...rail},request('preview')));
  assert.deepEqual((await peek()).data.route,[target]);
  last={...target,x:9.5};await assert.rejects(peek(),invalid);
  for(const mode of ['walk','rail']){
    const accepted=/** @type {any} */(await f.application.call('navigate',{...reach,...rail,mode},request(mode)));
    await turn();
    const status={intent:'status',operationRef:accepted.operation.ref};
    await assert.rejects(f.application.call('inspect_operations',status,request('read')),invalid);
  }
});

test('骑马请求和预览在原角色上核对坐骑、马蹄位置和消息类型，重放不会再次发令',async t=>{
  const f=playerApplicationFixture();t.after(f.close);
  const bot=f.bots[0],point={x:8.5,y:17,z:12.5},goal={...point,distance:0.2,mode:'horse'};
  const input={...reach,...goal},plan={...preview,...goal};
  await assert.rejects(f.application.call('navigate',input,request('absent')),{code:'actionUnavailable'});
  /** @type {(typeof point)[]} */let before=[];
  let last=point,prepared=0,sent=0,message='骑马行程 · 原马已在目标位置停稳。';
  Object.assign(bot,{observations:{...bot.observations,routePreview:()=>({target:point,distance:0.2,mode:'horse',
    route:[...before,last],reason:null,terrainChanges:false,materials:[]})},motionControl:{
    reach:()=>assert.fail(),prepareBoat:()=>assert.fail(),prepareRail:()=>assert.fail(),
    prepareHorse(/** @type {object} */ target){
      prepared++;assert.deepEqual(target,goal);
      return async()=>{sent++;return createActionResult('achieved',{...success,position:last,message});};
    }
  }});
  const peek=async()=>/** @type {any} */(await f.application.call('observe_world',plan,request('path')));
  assert.deepEqual((await peek()).data.route,[point]);
  before=[{...point,y:16,z:12}];
  assert.deepEqual((await peek()).data.route,[...before,point]);
  before=[{x:7.5,y:17,z:11.5},{x:8.5,y:17,z:11.5}];
  assert.deepEqual((await peek()).data.route,[...before,point]);
  for(const step of [1,-1]){
    before=[{...point,y:17-2*step,z:9.5},{...point,y:17-step,z:10},{...point,y:17-step,z:12}];
    assert.deepEqual((await peek()).data.route,[...before,point]);
    before.splice(1,0,{...point,y:17,z:9.75});
    await assert.rejects(peek(),invalid);
    before=[{...point,y:17-2*step},{...point,y:17-step,z:12}];
    await assert.rejects(peek(),invalid);
    before=[{...point,y:17-2*step,z:11.5},{...point,y:17-step,z:12}];
    await assert.rejects(peek(),invalid);
    before=[{...point,y:17-step,z:10},{...point,y:17-step,z:11},{...point,y:17-step,z:10.5},
      {...point,y:17-step,z:12}];
    await assert.rejects(peek(),invalid);
    before=[{...point,y:17-step,z:0.5},{...point,y:17-step,z:12}];
    assert.deepEqual((await peek()).data.route,[...before,point]);
    before[0].z=-1;
    await assert.rejects(peek(),invalid);
    // 七级之间的六个台面已经占满 12 格，首尾还需要马身半宽。
    for(const n of [6,7]){
      before=[];
      for(let i=0;i<n;i++){
        const z=12.5-2*(n-1-i),y=point.y-(n-i)*step;
        before.push({...point,y,z:Math.min(12,z)});
        if(i+1<n)before.push({...point,y:y+step,z:z+0.5});
      }
      if(n===6)assert.deepEqual((await peek()).data.route,[...before,point]);
      else await assert.rejects(peek(),invalid);
    }
    before=[{...point,y:17,z:9.5},{...point,y:17+step,z:10},{...point,y:17+step,z:12}];
    await assert.rejects(peek(),invalid);
  }
  for(const step of [-1,1]){
    const lower=point.y-step*2,middle=point.y-step;
    before=[{x:5.5,y:lower,z:9.5},{x:5.5,y:middle,z:10},{x:5.5,y:middle,z:12.5},
      {x:6,y:point.y,z:12.5}];
    await assert.rejects(peek(),invalid); // 这两个变高点都没有跨过能完整落脚的整格台沿。
    before=step>0?[{x:5.5,y:lower,z:9.5},{x:5.5,y:middle,z:10.4},{x:5.5,y:middle,z:12.5},
      {x:6.4,y:point.y,z:12.5}]:[{x:5.5,y:lower,z:9.5},{x:5.5,y:lower,z:11.6},
      {x:5.5,y:middle,z:11.8},{x:5.5,y:middle,z:12.5},{x:7.6,y:middle,z:12.5},{x:7.8,y:point.y,z:12.5}];
    assert.deepEqual((await peek()).data.route,[...before,point]);
    const shape=before,pivot=step>0?2:3;
    if(step<0)for(const lost of [1,4]){
      before=shape.filter((_,i)=>i!==lost);await assert.rejects(peek(),invalid);
    }
    before=shape.slice(0,pivot+1).map(p=>({...p,x:8.4}));
    await assert.rejects(peek(),invalid);
    before=shape.map(p=>p.y===lower?{...p,z:11.5}:p===shape[pivot-1]?{...p,z:12}:p);
    await assert.rejects(peek(),invalid);
    before=shape;
    const turn=before[pivot];
    before.splice(pivot,1);await assert.rejects(peek(),invalid); // 不能把直角压成斜线。
    before.splice(pivot,0,turn,{...turn,x:8});
    await assert.rejects(peek(),invalid); // 转过弯后沿原轴倒车。
    before.splice(pivot+1,1);
    before.splice(1,0,{x:6,y:lower,z:9.5},{x:6,y:lower,z:10});
    await assert.rejects(peek(),invalid);
  }
  for(const grade of [1,-1]){
    const on=(/** @type {number} */ z)=>({...point,y:17+grade,z});
    before=grade>0?[{...point,z:7.5},{...point,z:8.2},on(8.4),on(10),on(11.6),{...point,z:12}]:
      [{...point,z:7.5},{...point,z:9.6},on(9.8),on(10),{...point,z:10.4}];
    assert.deepEqual((await peek()).data.route,[...before,point]);
    const center=before[3],entry=before[2];
    if(grade<0)before[2]={...entry,z:9.72};
    for(const z of [9.75,9.8,10.2,10.25]){
      before[3]={...center,z};
      if(z===9.8||z===10.2)assert.deepEqual((await peek()).data.route,[...before,point]);
      else await assert.rejects(peek(),invalid); // 整个马身能站住，但没有路点落在两沿中点的停步范围。
    }
    before[2]=entry;
    before[3]={...center,y:17+grade*2};await assert.rejects(peek(),invalid);
    before[3]={...center,x:point.x+0.2};await assert.rejects(peek(),invalid);
    before[3]=center;
    before[2]={...before[2],z:grade>0?8.25:9.69};await assert.rejects(peek(),invalid);
  }
  for(const grade of [1,-1]){
    const y=17+grade;
    const enter=grade>0?10.4:11.8,exit=grade>0?7.8:6.4;
    const path=[{x:5.5,y:17,z:9.5},{x:5.5,y:17,z:enter-0.2},{x:5.5,y,z:enter},{x:5.5,y,z:12.5},
      {x:exit-0.2,y,z:12.5},{x:exit,y:17,z:12.5}];
    before=path;assert.deepEqual((await peek()).data.route,[...path,point]);
    before=path.filter((_,i)=>i!==(grade>0?4:1));await assert.rejects(peek(),invalid); // 离台前缺少最后的支撑点。
    before=path.filter((_,i)=>i!==3);await assert.rejects(peek(),invalid); // 缺少转角。
    before=path.map((p,i)=>i===2?{...p,z:p.z-0.15}:p);await assert.rejects(peek(),invalid);
    before=path.map((p,i)=>i===5?{...p,x:p.x-0.15}:p);await assert.rejects(peek(),invalid);
    before=[...path.slice(0,4),{...path[3],x:6},{...path[3],x:6,z:12},...path.slice(4)];
    await assert.rejects(peek(),invalid);
    before=path.map(p=>p.z===point.z?{...p,z:point.z-0.3}:p);await assert.rejects(peek(),invalid);
  }
  before=[[5.5,16],[6.2,16],[6.4,17],[8,17],[8.4,18],[10,18],[11.6,18]].map(([z,y])=>({...point,z,y}));
  assert.deepEqual((await peek()).data.route,[...before,point]);
  const rest=before[3];
  before[3]={...rest,z:7.55};await assert.rejects(peek(),invalid); // 两次抬升之间蹄位没能完整落脚。
  before[3]=rest;
  before[5]={...before[5],x:8.6};await assert.rejects(peek(),invalid);
  before=[{x:5.5,y:14,z:12.5},{x:5.5,y:15,z:12},{x:5.5,y:15,z:9.5},
    {x:6,y:16,z:9.5},{x:8.5,y:16,z:9.5},{x:8.5,y:17,z:10}];
  await assert.rejects(peek(),invalid);
  before=[{x:5.5,y:14,z:12.5},{x:5.5,y:15,z:11.6},{x:5.5,y:15,z:9.5},
    {x:6.4,y:16,z:9.5},{x:8.5,y:16,z:9.5},{x:8.5,y:17,z:10.4}];
  assert.deepEqual((await peek()).data.route,[...before,point]);
  before=before.map(p=>p.z===9.5?{...p,z:9.25}:p);
  await assert.rejects(peek(),invalid);
  before=[{x:8.5,y:13,z:12.5},{x:8.5,y:14,z:12},{x:8.5,y:14,z:9.5},
    {x:8,y:15,z:9.5},{x:5.5,y:15,z:9.5},{x:5.5,y:16,z:10},
    {x:5.5,y:16,z:12.5},{x:6,y:17,z:12.5}];
  await assert.rejects(peek(),invalid);
  for(const y of [16,18]){
    before=[{x:7.5,y,z:11.5},{x:8.5,y,z:11.5}];
    await assert.rejects(peek(),invalid);
    before=[{x:8.5,y,z:11.5},{x:8.5,y:17,z:12},{x:8,y:17,z:12}];
    await assert.rejects(peek(),invalid);
  }
  for(const change of [{x:9},{y:15},{y:16.5},{z:12.5},{z:11.25}]){
    before=[{...point,y:16,z:12,...change}];await assert.rejects(peek(),invalid);
  }
  before=[];
  /** @param {string} key */
  async function run(key){
    const accepted=/** @type {any} */(await f.application.call('navigate',input,request(key)));
    assert.equal(accepted.kind,'accepted');await turn();
    assert.deepEqual(await f.application.call('navigate',input,request(key)),accepted);
    await assert.rejects(f.application.call('navigate',{...input,mode:'boat'},request(key)),{code:'requestConflict'});
    const status={intent:'status',operationRef:accepted.operation.ref};
    return /** @type {any} */(await f.application.call('inspect_operations',status,request('read')));
  }
  assert.equal((await run('ride')).data.operation.data.message,message);
  assert.equal(sent,1);assert.equal(prepared,1);
  last={...point,y:18};
  await assert.rejects(peek(),invalid);await assert.rejects(run('other-level'),invalid);
  last=point;message='木船航行 · 原船已在水面停稳。';
  await assert.rejects(run('wrong-mode'),invalid);
  assert.equal(sent,3);assert.equal(prepared,3);
  for(const animal of ['骷髅马','僵尸马']){
    message='骑'+animal+'行程 · 原'+animal+'已在目标位置停稳。';
    assert.equal((await run(animal)).data.operation.data.message,message);
  }
  message='骑骷髅行程 · 已在目标位置停稳。';
  await assert.rejects(run('other-species'),invalid);
});

test('木船航线按水源层预览，驾驶只用原角色入口，船底可跨格落在到达半径内',async t=>{
  const f=playerApplicationFixture({maxRetained:16,maxTimeoutMs:15000});t.after(f.close);
  const bot=f.bots[0],target={x:8.05,y:17,z:10.5},goal={...target,distance:0.3,mode:'boat'};
  const input={...goal,intent:'reach',timeoutMs:15000},plan={intent:'route_preview',...goal};
  const actual={x:7.95,y:17.3,z:10.5},message='木船航行 · 已在目标水域停稳。';
  const arrived={...success,position:actual,message};
  let route=[target],prepared=0,executed=0;
  /** @type {object|null} */let data=arrived;
  /** @type {import('../src/contracts/action-result.js').ActionOutcome} */let outcome='achieved';
  Object.assign(bot,{observations:{...bot.observations,routePreview(/** @type {object} */ point){
    assert.deepEqual(point,goal);
    return {target,distance:0.3,mode:'boat',route,reason:null,materials:[],terrainChanges:false};
  }},motionControl:{reach:()=>assert.fail('木船不能改为步行'),prepareRail:()=>assert.fail('木船不能改为矿车')}});
  const before=bot.queue.getRevision();
  const peek=async()=>/** @type {any} */(await f.application.call('observe_world',plan,request('preview')));
  assert.deepEqual((await peek()).data.route,route);
  route=[{...target,y:18},target];await assert.rejects(peek(),invalid);
  await assert.rejects(f.application.call('navigate',input,request('noBoat')),{code:'actionUnavailable'});
  assert.equal(bot.queue.getRevision(),before);
  Object.assign(bot,{motionControl:{
    reach:()=>assert.fail('相同请求键不能改为水路'),
    prepareBoat(/** @type {object} */ point){
      assert.deepEqual(point,goal);prepared++;
      return async(/** @type {import('../src/contracts/kernel.js').ActionContext} */ context)=>{
        assert.equal(context.deadlineMonoMs,15000);executed++;
        return createActionResult(outcome,data);
      };
    }
  }});
  /** @param {string} key */
  async function run(key){
    const accepted=/** @type {any} */(await f.application.call('navigate',input,request(key)));
    assert.equal(accepted.kind,'accepted');await turn();
    assert.deepEqual(await f.application.call('navigate',input,request(key)),accepted);
    await assert.rejects(f.application.call('navigate',{...input,mode:'water_only'},request(key)),{code:'requestConflict'});
    const status={intent:'status',operationRef:accepted.operation.ref};
    return /** @type {any} */(await f.application.call('inspect_operations',status,request('read')));
  }
  assert.deepEqual((await run('drive')).data.operation.data,arrived);
  data={...arrived,sentToServer:false};
  assert.deepEqual((await run('parked')).data.operation.data,data);
  const bad=[{position:{...actual,y:18.05}},{position:{...actual,z:11}},{position:null},{arrived:false},
    {message:'矿车行程 · 已停稳。'},{message:null}];
  for(const [index,change] of bad.entries()){
    data={...arrived,...change};
    await assert.rejects(run('bad-'+index),invalid);
  }
  outcome='partial';
  data={arrived:false,sentToServer:true,position:{...actual,z:7.5},message:'木船航行 · 中途停止。'};
  const partial=(await run('partial')).data.operation;
  assert.equal(partial.outcome,'partial');assert.deepEqual(partial.data,data);
  outcome='unknown';data=null;
  const unknown=(await run('unknown')).data.operation;
  assert.equal(unknown.outcome,'unknown');assert.equal(unknown.error.code,'EFFECT_UNCONFIRMED');
  assert.equal(unknown.data,undefined);
  assert.equal(prepared,bad.length+4);assert.equal(executed,prepared);
});

test('预览和执行传递相同的水路约束，已接纳的全程水路请求不允许用水中终点替换',async t=>{
  const f=playerApplicationFixture();t.after(f.close);
  const bot=f.bots[0],point={x:8.5,y:17,z:8.5},mode='water_only';
  /** @type {object[]} */const previews=[];
  /** @type {object[]} */const walks=[];
  Object.assign(bot,{observations:{...bot.observations,routePreview(/** @type {object} */ target){
    previews.push(target);
    return {target:point,distance:0.2,mode,route:[],materials:[],terrainChanges:false,reason:null};
  }},motionControl:{reach:async(/** @type {object} */ target)=>{
    walks.push(target);
    return createActionResult('achieved',{...success,position:point,sentToServer:false});
  }}});
  await f.application.call('observe_world',{...preview,...point,mode},request('preview'));
  await assert.rejects(f.application.call('observe_world',{...preview,...point,mode:'water'},request('wrong')),invalid);
  const input={...reach,...point,mode};
  const accepted=await f.application.call('navigate',input,request('crossing'));
  assert.deepEqual(await f.application.call('navigate',input,request('crossing')),accepted);
  await assert.rejects(f.application.call('navigate',{...input,mode:'water'},request('crossing')),{code:'requestConflict'});
  await turn();
  assert.deepEqual(walks,[{...point,distance:0.2,mode}]);
  assert.deepEqual(previews,[walks[0],{...point,distance:0.2,mode:'water'}]);
});

test('路线预览只读，核对角色、目标和终点，不把缺少路线表示成已经到达',async t=>{
  const f=playerApplicationFixture();t.after(f.close);
  const bot=f.bots[0],before=bot.queue.getRevision();
  const plan={target:position,distance:0.2,mode:'walk',terrainChanges:false,materials:[],route:[position],reason:null};
  let result=/** @type {object} */(plan);
  Object.assign(bot,{observations:{...bot.observations,routePreview:(/** @type {any} */ goal,/** @type {AbortSignal} */ readSignal)=>{
    assert.deepEqual(goal,{...position,distance:0.2});assert.equal(readSignal,signal);
    return result;
  }}});
  const read=async()=>/** @type {any} */(await f.application.call('observe_world',preview,request('read')));
  assert.deepEqual((await read()).data,plan);
  result={...plan,route:null,reason:'not_loaded'};
  assert.deepEqual((await read()).data,result);
  for(const change of [{route:[{...position,y:17}]},{target:{...position,x:8}},{distance:2},{route:null},
    {route:[],reason:'not_loaded'},{mode:'water'},{terrainChanges:true},{materials:['stone']},{hiddenBlocks:[]}]) {
    result={...plan,...change};
    await assert.rejects(read(),invalid);
  }
  assert.equal(bot.queue.getRevision(),before);
  const roles=/** @type {any} */(await f.application.call('get_game_context',{intent:'roles'},request('roles')));
  await assert.rejects(f.application.call('observe_world',{...preview,roleRef:roles.data.roles[1].roleRef},request('B')),
    e=>e instanceof PlayerToolError&&e.code==='observationUnavailable');
});

test('步行持有原请求期限和目标，幂等恢复不再执行，详情拒绝错误维度上的高度或越界位置',async t=>{
  const f=playerApplicationFixture({maxRetained:16});t.after(f.close);
  let data=/** @type {object} */(success),calls=0;
  Object.assign(f.bots[0],{motionControl:{
    reach:async(/** @type {object} */ goal,/** @type {import('../src/contracts/kernel.js').ActionContext} */ context)=>{
      assert.deepEqual(goal,{...position,distance:0.2});
      assert.equal(context.deadlineMonoMs,600);calls++;
      return createActionResult('achieved',data);
    }
  }});
  const input={...reach,timeoutMs:600};
  const dispatch=async()=>{
    const key=request('walk-'+calls);
    const accepted=/** @type {any} */(await f.application.call('navigate',input,key));
    assert.equal(accepted.kind,'accepted');
    await turn();
    assert.deepEqual(await f.application.call('navigate',input,key),accepted);
    assert.deepEqual(f.application.getAcceptedOperation?.(key.requestKey),accepted.operation);
    await assert.rejects(f.application.call('navigate',{...input,x:7.5},key),
      e=>e instanceof PlayerToolError&&e.code==='requestConflict');
    return {intent:'status',operationRef:accepted.operation.ref};
  };
  const first=await dispatch();
  const op=/** @type {any} */(await f.application.call('inspect_operations',first,request('status')));
  assert.deepEqual(op.data.operation.data,success);
  for(const change of [{arrived:false},{position:null},{position:{...position,x:8.8}},{position:{...position,y:17}},{extra:true}]){
    data={...success,...change};
    const status=await dispatch();
    await assert.rejects(f.application.call('inspect_operations',{...status,acknowledgeTerminal:true},request('ack')),invalid);
    await assert.rejects(f.application.call('inspect_operations',status,request('second')),invalid);
  }
  assert.equal(calls,6);
});

test('接近和开窗按同一操作恢复，核对原始坐标、固定站位、到达和窗口事实',async t=>{
  const f=playerApplicationFixture({maxRetained:24});t.after(f.close);
  const target={x:8,y:17,z:12},input={intent:'interact',...target,timeoutMs:600};
  const facts={position:target,block:'minecraft:chest',face:'north',hitPoint:{x:8.5,y:17.5,z:12.0625},hand:'main',
    windowRef:'own',confirmation:'targetBlockEventAndMenu',sentToServer:true,reason:null,approach:success};
  let data=/** @type {object} */(facts),calls=0,fixed=false;
  Object.assign(f.bots[0],{blockActions:{
    interact:async(/** @type {object} */ point,/** @type {import('../src/contracts/kernel.js').ActionContext} */ context,/** @type {boolean|undefined} */ value)=>{
      assert.deepEqual(point,target);
      assert.equal(context.deadlineMonoMs,600);
      assert.equal(value??false,fixed);
      calls++;return createActionResult('achieved',data);
    }
  }});
  async function dispatch(){
    const key=request('interaction-'+calls),args={...input,fixedPosition:fixed};
    const accepted=/** @type {any} */(await f.application.call('operate_block',args,key));
    await turn();
    assert.deepEqual(await f.application.call('operate_block',args,key),accepted);
    return {intent:'status',operationRef:accepted.operation.ref};
  }
  const status=await dispatch();
  const done=/** @type {any} */(await f.application.call('inspect_operations',status,request('read')));
  assert.deepEqual(done.data.operation.data,facts);
  for(const change of [{position:{...target,z:13}},{sentToServer:false},{confirmation:null},{windowRef:null},
    {approach:{...success,arrived:false}},{approach:{...success,position:null}},{approach:{...success,sentToServer:false}}]){
    data={...facts,...change};
    await assert.rejects(f.application.call('inspect_operations',await dispatch(),request('read')),invalid);
  }
  fixed=true;
  data=facts;
  await assert.rejects(f.application.call('inspect_operations',await dispatch(),request('read')),invalid);
  assert.equal(calls,9);
  assert.throws(()=>validatePlayerParameters({...input,fixedPosition:1},'operate_block'));
});

test('停止移动只指向本角色正在接近的交互，排队的原地交互不受影响',async t=>{
  const f=playerApplicationFixture();t.after(f.close);
  let active='',calls=0;
  const point={x:8,y:17,z:14};
  Object.assign(f.bots[0],{motionControl:{stopMotion:()=>({stoppedDirectInput:false,stoppedOperations:[active]})},
    blockActions:{interact:async(/** @type {object} */ target,/** @type {import('../src/contracts/kernel.js').ActionContext} */ ctx)=>{
      if(++calls===1){
        active=ctx.operationRef;
        await new Promise(resolve=>ctx.signal.addEventListener('abort',()=>resolve(null),{once:true}));
      }
      return createActionResult('unmet',{position:target,hand:'main',block:null,face:null,hitPoint:null,sentToServer:false,
        windowRef:null,confirmation:null,reason:'outOfReach'});
    }}});
  const first=/** @type {any} */(await f.application.call('operate_block',{intent:'interact',...point},request('first')));
  await turn();assert.ok(active);
  const queued=/** @type {any} */(await f.application.call('operate_block',{intent:'interact',...point,fixedPosition:true},request('next')));
  const stopped=/** @type {any} */(await f.application.call('control_operations',{intent:'stop_motion'},request('stop')));
  assert.equal(stopped.data.interruptedOperation.ref,first.operation.ref);
  assert.equal(stopped.data.cancelledQueuedCount,0);
  assert.ok(!JSON.stringify(stopped).includes(active));
  await turn();
  const result=/** @type {any} */(await f.application.call('inspect_operations',{intent:'status',operationRef:queued.operation.ref},request('read')));
  assert.equal(result.data.operation.state,'failed');
  assert.equal(calls,2);
});

test('已到达且只剩正常收尾时，反复停止移动都不虚报中断',async t=>{
  const f=playerApplicationFixture();t.after(f.close);
  let release=()=>{},settling=false;
  const pending=new Promise(/** @param {(value?:void)=>void} resolve */resolve=>{release=resolve;});
  Object.assign(f.bots[0],{motionControl:{stopMotion:()=>({stoppedDirectInput:false,stoppedOperations:[]}),
    reach:async(/** @type {object} */ _target,/** @type {import('../src/contracts/kernel.js').ActionContext} */ context)=>{
      f.bots[0].operations.register(context,()=>{settling=true;return pending;});
      return createActionResult('achieved',success);
    }}});
  try{
    const receipt=/** @type {any} */(await f.application.call('navigate',reach,request('walk')));
    await turn();assert.equal(settling,true);
    for(const key of ['stop','stop-again']){
      const stop=/** @type {any} */(await f.application.call('control_operations',{intent:'stop_motion'},request(key)));
      assert.equal(stop.data.stopped,false);assert.equal(stop.outcome,'not_applicable');
      assert.equal(stop.data.interruptedOperation,null);assert.equal(stop.data.cancelledQueuedCount,0);
    }
    release();await turn();
    const read=/** @type {any} */(await f.application.call('inspect_operations',{intent:'status',operationRef:receipt.operation.ref},request('read')));
    assert.equal(read.data.operation.state,'completed');assert.equal(read.data.operation.outcome,'achieved');
  }finally{release();}
});

test('停止移动只撤销本角色排队的步行，不取消队首等待',async t=>{
  const clock=new FakeClock(),f=playerApplicationFixture({clock});t.after(f.close);
  let called=false;
  Object.assign(f.bots[0],{motionControl:{stopMotion:()=>({stoppedDirectInput:false}),
    reach:async()=>{called=true;return createActionResult('achieved',success);}}});
  const wait=/** @type {any} */(await f.application.call('wait_for',{intent:'duration',durationMs:100},request('wait')));
  await turn();
  const second=/** @type {any} */(await f.application.call('navigate',reach,request('walk')));
  const stop=/** @type {any} */(await f.application.call('control_operations',{intent:'stop_motion'},request('stop')));
  assert.equal(stop.data.cancelledQueuedCount,1);assert.equal(stop.data.interruptedOperation,null);
  clock.advanceTo(100);await turn();
  for(const [task,state] of [[wait,'completed'],[second,'cancelled']]){
    const status=/** @type {any} */(await f.application.call('inspect_operations',{intent:'status',operationRef:task.operation.ref},request('read')));
    assert.equal(status.data.operation.state,state);
  }
  assert.equal(called,false);
});
