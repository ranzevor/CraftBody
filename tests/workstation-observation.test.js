import test from 'node:test';
import assert from 'node:assert/strict';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { minecraftEntityMath as trig } from '../src/adapters/minecraft/entityCollisionData.js';
import { surfaceObstruction, traceBlockObservation } from '../src/world/blockInteractionRay.js';
import { minecraftBlockRules } from '../src/adapters/minecraft/blockRulesData.js';
import { createPlayerApplication, getPlayerToolSpecs, validatePlayerParameters } from '../src/application/playerTools.js';
import { validatePlayerResult } from '../src/application/playerResults.js';
import { formatBlockState } from '../src/contracts/block-work.js';
import { stationObservation, visibleStations } from '../src/contracts/workstation-observation.js';
import { playerResultText } from '../web/shared.js';
import { playerApplicationFixture } from './helpers/playerApplication.js';

/** @typedef {import('../src/contracts/block-observation.js').BlockObservation} Observation */
const observation=/** @type {const} */({position:{x:3,y:18,z:4},dimension:'minecraft:overworld',face:'north',
  coverage:{strategy:'direct_line_of_sight',complete:true},reason:null});
const target={...observation,block:'minecraft:furnace[facing=north,lit=true]'};
const spec=getPlayerToolSpecs().find(row=>row.name==='observe_world');
assert.ok(spec);
const ajv=new Ajv2020({strict:true});
const parameters=ajv.compile(spec.inputSchema),published=ajv.compile(spec.outputSchema);

test('共享整格坐标在输入目录与执行入口同界，路线预览仍可指定半格高度',()=>{
  for(const intent of ['workstation','block','redstone','interaction','blocks']){
    const input={intent,...observation.position,...(intent==='blocks'?{shape:'sphere',radius:2}:{})};
    for(const patch of [{x:-30000000,y:-2048,z:29999999},{x:29999999,y:2047,z:-30000000}]){
      assert.ok(parameters({...input,...patch}));
      assert.doesNotThrow(()=>validatePlayerParameters({...input,...patch},'observe_world'));
    }
    for(const patch of [{x:0.5},{y:-2049},{z:-30000001},{x:30000000},{y:2048},{z:0.5},{windowRef:'menu'}]){
      assert.equal(parameters({...input,...patch}),false);
      assert.throws(()=>validatePlayerParameters({...input,...patch},'observe_world'),{code:'invalidParameters'});
    }
    const {x,...partial}=input;assert.equal(parameters(partial),false);
    assert.throws(()=>validatePlayerParameters(partial,'observe_world'),{code:'invalidParameters'});
  }
  const walking={intent:'route_preview',x:5.5,y:17.5,z:8.5};
  assert.ok(parameters(walking));assert.doesNotThrow(()=>validatePlayerParameters(walking,'observe_world'));
});

test('从固定方块表逐个核对工作站可见外观，合成和触发独立，火焰与酿造瓶不推断加工进度',()=>{
  const found=new Set(),bottles=new Set(),crafter=new Set(),heat=new Set();
  for(let id=0;id<minecraftBlockRules.stateCount;id++){
    const state=minecraftBlockRules.stateById(id),name=state.name.slice(10);
    if(!visibleStations.includes(name)&&!['soul_campfire','chipped_anvil','damaged_anvil'].includes(name))continue;
    const block=formatBlockState(state);
    const data=stationObservation({...observation,block});
    const reply={kind:'result',outcome:'achieved',data};
    assert.ok(published(reply),String(block));
    assert.doesNotThrow(()=>validatePlayerResult('observe_world',reply,'workstation'));
    const props=state.properties;
    assert.equal(data.workstation,name.endsWith('anvil')?'anvil':name==='soul_campfire'?'campfire':name);
    found.add(data.workstation);
    assert.equal(data.lit,props.lit===undefined?null:props.lit==='true');
    if(data.lit!==null)heat.add(data.lit);
    assert.equal(data.bottleCount,name==='brewing_stand'?Object.values(props).filter(v=>v==='true').length:null);
    if(data.bottleCount!==null)bottles.add(data.bottleCount);
    assert.equal(data.crafting,name==='crafter'?props.crafting==='true':null);
    assert.equal(data.triggered,name==='crafter'?props.triggered==='true':null);
    if(data.triggered!==null)crafter.add([data.triggered,data.crafting].join('-'));
    assert.equal(Object.hasOwn(data,'progress'),false);
  }
  assert.deepEqual(found,new Set(visibleStations));
  assert.deepEqual(bottles,new Set([0,1,2,3]));
  assert.deepEqual(heat,new Set([false,true]));assert.equal(crafter.size,4);
});

test('每种工作站按实际选取轮廓观察，酿造台中柱遮挡，空隙可看过',()=>{
  const air=minecraftBlockRules.stateByName?.('minecraft:air');
  assert.ok(air);
  const cell={x:0,y:0,z:3},eye={x:0.5,y:0.62,z:0.5};
  for(const name of [...visibleStations,'chipped_anvil','damaged_anvil','soul_campfire']){
    const rule=minecraftBlockRules.stateByName?.('minecraft:'+name);
    assert.ok(rule);
    const read=/** @param {typeof cell} p */p=>p.x===0&&p.y===0&&p.z===3?
      {rule,stateId:rule.stateId}:{rule:air,stateId:air.stateId};
    const result=traceBlockObservation(cell,eye,8,read,trig,()=>null);
    assert.equal(result.reason,null,name);
    assert.equal(result.rule?.name,rule.name);
    if(name==='brewing_stand'){
      const at=/** @param {number} x @param {number} y */(x,y)=>surfaceObstruction(cell,read,
        box=>box.minX<x&&box.maxX>x&&box.minY<y&&box.maxY>y&&box.minZ<3.5&&box.maxZ>3.5);
      assert.equal(at(0.5,0.6),'occluded');assert.equal(at(0.2,0.6),null);
      assert.equal(at(0.2,0.07),'occluded');assert.equal(at(0.5,0.9),null);
    }
  }
});

test('工作站结果拒绝替换设施、虚构瓶位、隐匿方块带状态和额外窗口内容',()=>{
  const data=stationObservation(target);
  const result={kind:'result',outcome:'achieved',data};
  assert.ok(published(result));
  assert.match(playerResultText(result),/火焰　已点燃/);
  for(const patch of [{workstation:'smoker'},{lit:false},{crafting:true},{triggered:false},{bottleCount:0},
    {windowRef:'private'},{observation:{...target,reason:'not_visible'}}]){
    const invalid={...result,data:{...data,...patch}};
    assert.throws(()=>validatePlayerResult('observe_world',invalid,'workstation'));
    assert.throws(()=>validatePlayerResult('observe_world',invalid));
  }
  const bottles=stationObservation({...observation,block:'minecraft:brewing_stand[has_bottle_0=false,has_bottle_1=false,has_bottle_2=false]'});
  assert.match(playerResultText({...result,data:bottles}),/已占用瓶位　0 \/ 3/);
});

test('角色观察工作站仅查本角色当前可见格，遮挡后不保留旧设施或泄露结果槽',async t=>{
  const game=playerApplicationFixture(),[a,b]=game.bots;
  /** @type {Observation} */let actual=target;
  const bots=[a,b].map(bot=>({...bot,observations:{...bot.observations,block:()=>bot===a?actual:{...target,block:'minecraft:stone'}}}));
  const app=createPlayerApplication({bots,allowedBotNames:[a.name,b.name],defaultBotName:null});
  t.after(async()=>{await app.dispose();await game.close();});
  let id=0;
  const request=()=>({requestKey:'observe-'+(++id),signal:new AbortController().signal});
  const roles=/** @type {any} */(await app.call('get_game_context',{intent:'roles'},request())).data.roles;
  /** @param {number} i */
  async function read(i){
    const result=await app.call('observe_world',{intent:'workstation',roleRef:roles[i].roleRef,...target.position},request());
    assert.ok(published(result));return /** @type {any} */(result).data;
  }
  assert.deepEqual(await read(0),stationObservation(target));
  assert.equal((await read(1)).workstation,null);
  actual={...target,block:'minecraft:chest[facing=north,type=single,waterlogged=false]'};
  const other=await read(0);
  assert.equal(other.workstation,null);assert.equal(other.observation.block,'minecraft:chest');
  actual={...observation,block:null,face:null,reason:'not_visible',coverage:{strategy:'direct_line_of_sight',complete:false}};
  assert.deepEqual(await read(0),{observation:actual,workstation:null,lit:null,bottleCount:null,crafting:null,triggered:null});
  for(const invalid of [{...actual,block:target.block},{...target,position:{...target.position,z:5}},
    {...target,dimension:'minecraft:the_nether'},{...target,block:'minecraft:brewing_stand[has_bottle_0=true]'},
    {...target,block:'minecraft:beacon[payment=diamond]'},{...target,block:'minecraft:furnace[lit=true]'},
    {...target,block:'minecraft:furnace[facing=up,lit=true]'},
    {...target,block:'minecraft:brewing_stand[has_bottle_0=false,has_bottle_1=true,has_bottle_2=true,extra=hidden]'},
    {...target,block:'minecraft:crafter[crafting=true,orientation=unknown,triggered=false]'},
    {...target,block:'minecraft:crafter[triggered=unknown]'}]){
    actual=invalid;
    await assert.rejects(read(0),{code:'invalidResult'});
  }
});
