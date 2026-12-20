import test from 'node:test';
import assert from 'node:assert/strict';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { createInteractionObservation } from '../src/bootstrap/interactionObservation.js';
import { interactionObservationSchema } from '../src/contracts/interaction-observation.js';
import { createEntityClientStore } from '../src/physics/entityClientStore.js';
import { traceBlockObservation, traceBlockView } from '../src/world/blockInteractionRay.js';
import { minecraftBlockRules as rules } from '../src/adapters/minecraft/blockRulesData.js';
import { minecraftEntityMath as trig,minecraftShulkerSupplier } from '../src/adapters/minecraft/entityCollisionData.js';
import { minecraftEntityTypes } from '../src/adapters/minecraft/entityTypeData.js';
import { FakeClock } from './helpers/fakeClock.js';

/** @typedef {import('../src/contracts/kernel.js').WorldReadContext} Context */
/** @typedef {import('../src/contracts/interaction-observation.js').InteractionTarget} Target */
const target={x:8,y:1,z:6};
const validate=new Ajv2020({strict:true}).compile(interactionObservationSchema);

/** @param {import('node:test').TestContext} t */
function fixture(t){
  const clock=new FakeClock(),controller=new AbortController();
  const binding={sessionRef:'pick',epoch:1,dimensionEpoch:1,configurationEpoch:1,worldRevision:1};
  const dimension={sessionEpoch:1,configurationEpoch:1,dimensionRef:'minecraft:overworld',minY:0,worldHeight:16};
  /** @type {import('../src/contracts/kernel.js').SessionSnapshot} */
  const session={...binding,dimensionRef:dimension.dimensionRef,state:'ready',gameVersion:'1.21.1',isolated:false,executionGeneration:1};
  const player={identity:{entityId:7,resolvedDimension:dimension},scope:{...binding,entityRevision:1},coverage:{player:true},
    deathObserved:false,position:{revision:1,replyCompleted:true,position:{yaw:0,pitch:0}},
    body:{revision:1,eyePosition:{x:8.5,y:1.62,z:2.5}},abilities:{gamemode:0},
    attributes:{lastSequence:1,attributes:[{key:'player.block_interaction_range',value:4.5}]}};
  const view={loaded:true,wall:false,block:'minecraft:stone',mode:/** @type {number|null} */(0),sequence:1,reads:0};
  /** @type {Context[]} */const contexts=[];
  /** @type {(ctx:Context)=>boolean} */let valid=()=>false;
  const entities=createEntityClientStore({binding,clock,types:minecraftEntityTypes,localEntityId:7,isCurrent:()=>true,
    validateRead:ctx=>valid(ctx),math:trig,shulkerSupplier:minecraftShulkerSupplier});
  assert.ok(entities.clientPort);
  t.after(()=>{entities.dispose();});
  function obstruct(){
    const row=Array.from({length:minecraftEntityTypes.typeCount},(_,i)=>minecraftEntityTypes.typeById(i))
      .find(row=>row.name==='minecraft:player');
    assert.ok(row);
    entities.apply({kind:'spawn',sequence:++view.sequence,entityId:9,typeId:row.typeId,uuid:'01234567-89ab-4cde-8123-456789abcdef',
      position:{x:8.5,y:0,z:3.5},rotation:{yaw:0,pitch:0,headYaw:0},velocity:{x:0,y:0,z:0},spawnData:0,experience:null});
  }
  const hooks={onRead:()=>{}};
  const state={...binding,stateRevision:1,reason:null};
  const domain={
    playerPort:{snapshot:()=>player},
    entityPort:{readSnapshot:entities.readSnapshot,readClientSnapshot:entities.clientPort.readSnapshot,readPlayerMode:()=>view.mode},
    worldPort:{
      receiveSequence:()=>view.sequence,hasColumn:()=>view.loaded,
      readBorder:()=>({...state,value:{bounds:{minX:-100,maxX:100,minZ:-100,maxZ:100}}}),
      readDimension:()=>({...state,value:dimension}),
      /** @param {Target} cell @param {Context} context */
      readBlock(cell,context){
        contexts.push(context);
        if(!valid(context))return {...state,value:null,reason:'stale'};
        const aligned=cell.x===target.x&&cell.y===target.y,at=aligned&&cell.z===target.z;
        if(at)view.reads++;
        const id=at?view.block:aligned&&view.wall&&cell.z===4?'minecraft:stone':'minecraft:air';
        const rule=rules.stateByName?.(id);
        assert.ok(rule);
        hooks.onRead();
        return {...state,value:{rule,stateId:rule.stateId}};
      }
    }
  };
  const observer=createInteractionObservation({clock,trig,getSession:()=>session,
    getDomain:()=>/** @type {import('../src/bootstrap/interactionObservation.js').Domain} */(/** @type {unknown} */(domain))});
  valid=observer.validate;
  /** @param {Target} [point] */
  function read(point=target){
    const result=observer.read(point,controller.signal);
    assert.ok(validate(result),JSON.stringify(validate.errors));
    assert.ok(contexts.every(ctx=>!valid(ctx)));
    return result;
  }
  return {view,player,session,controller,read,obstruct,hooks};
}

test('直视与转向区分，查询不改变朝向或授予开窗动作',t=>{
  const f=fixture(t);
  const front=f.read();
  assert.equal(front.reason,null);assert.equal(front.withinReach,true);
  assert.equal(front.needsTurn,false);assert.equal(front.face,'north');
  f.player.position.position.yaw=180;
  const turn=f.read({...target,face:'north'});
  assert.equal(turn.reason,null);assert.equal(turn.needsTurn,true);
  assert.equal(turn.face,'north');assert.equal(turn.coverage.complete,true);
  assert.equal(f.player.position.position.yaw,180);
  assert.equal(validate({...turn,success:true}),false);
});

test('指定背面不能命中时只报告另有可触及面，不谎报需要转向',t=>{
  const f=fixture(t),back=f.read({...target,face:'south'});
  assert.equal(back.reason,'face_unreachable');assert.equal(back.withinReach,true);
  assert.equal(back.face,null);assert.equal(back.needsTurn,null);
  assert.equal(validate({...back,needsTurn:true}),false);
  assert.equal(f.read({...target,face:'north'}).needsTurn,false);
});

test('看得见但超手距与实际轮廓在范围内分别判断',t=>{
  const f=fixture(t),range=f.player.attributes.attributes[0];
  range.value=3.4;
  const far=f.read({...target,face:'south'});
  assert.equal(far.reason,'out_of_reach');assert.equal(far.withinReach,false);
  assert.equal(far.face,null);assert.equal(far.needsTurn,null);
  assert.equal(far.coverage.complete,true);
  range.value=3.53;
  assert.equal(f.read().reason,null);
  f.view.block='minecraft:chest';
  assert.equal(f.read().reason,'out_of_reach');
  range.value=4.5;
  assert.equal(f.read().reason,null);
});

test('触及属性缺失或非法时不给方向与可达判定',t=>{
  const f=fixture(t);
  for(const value of [NaN,0,65]){
    f.player.attributes.attributes[0].value=value;
    assert.equal(f.read().withinReach,null);
  }
  f.player.attributes.attributes=[];
  const unknown=f.read();
  assert.equal(unknown.reason,'not_synced');assert.equal(unknown.face,null);
  assert.equal(unknown.needsTurn,null);assert.equal(unknown.coverage.complete,false);
  assert.equal(validate({...unknown,withinReach:true}),false);
});

test('墙后方块、空格与未知轮廓均不访问目标状态，超观察范围同样不读',t=>{
  const f=fixture(t);
  f.view.wall=true;
  for(const block of ['minecraft:chest','minecraft:air','minecraft:oak_stairs']){
    f.view.block=block;
    const result=f.read();
    assert.equal(result.reason,'not_visible');assert.equal(result.face,null);
    assert.equal(result.withinReach,null);
  }
  assert.equal(f.view.reads,0);
  f.view.wall=false;
  assert.equal(f.read({...target,z:80}).reason,'out_of_range');
  assert.equal(f.read({...target,y:16}).reason,'out_of_bounds');
  f.view.loaded=false;
  assert.equal(f.read().reason,'not_loaded');
  assert.equal(f.view.reads,0);
});

test('玩家挡住目标时无命中结论，旁观者可穿过，模式未知不能当作无遮挡',t=>{
  const f=fixture(t);
  f.obstruct();
  assert.equal(f.read().reason,'not_visible');assert.equal(f.view.reads,0);
  f.view.mode=null;
  assert.equal(f.read().reason,'not_synced');
  assert.equal(f.view.reads,0);
  f.view.mode=3;
  assert.equal(f.read().reason,null);
});

test('格入口可见仍需核对内缩箱体表面前的实体，普通交互射线沿用箱体轮廓',()=>{
  const eye={x:8.5,y:1.62,z:2.5};
  /** @param {Target} cell */
  function read(cell){
    const at=cell.x===target.x&&cell.y===target.y&&cell.z===target.z;
    const rule=rules.stateByName?.(at?'minecraft:chest':'minecraft:air');
    assert.ok(rule);
    return {rule,stateId:rule.stateId};
  }
  const direct=traceBlockView(eye,0,0,4.5,read,trig);
  assert.equal(direct.hit?.face,'north');
  assert.equal(direct.hit?.point.z,6+1/16);
  let surface=false;
  const hidden=traceBlockObservation(target,eye,4.5,read,trig,(_,point)=>{
    if(point.z<6.04)return null;
    surface=true;
    return 'entityOccluded';
  });
  assert.equal(surface,true);
  assert.deepEqual(hidden,{rule:null,face:null,reason:'entityOccluded'});
  assert.equal(traceBlockObservation(target,eye,4.5,read,trig,()=>null).rule?.name,'minecraft:chest');
});

test('直视条件重查时角色已经变化则不能输出前一眼位的结论',t=>{
  const f=fixture(t);
  f.hooks.onRead=()=>{if(f.view.reads===2)f.player.position.revision++;};
  const result=f.read();
  assert.equal(result.reason,'expired');
  assert.equal(result.face,null);assert.equal(result.withinReach,null);
});

test('空格无可命中表面，读期间角色或世界变化及取消均撤销结果',t=>{
  const f=fixture(t);
  f.view.block='minecraft:air';assert.equal(f.read().reason,'unsupported');
  f.view.block='minecraft:stone';
  f.hooks.onRead=()=>{f.view.sequence++;};
  assert.equal(f.read().reason,'expired');
  f.hooks.onRead=()=>{f.player.position.revision++;};
  assert.equal(f.read().reason,'expired');
  f.hooks.onRead=()=>{f.session.executionGeneration++;};
  assert.equal(f.read().reason,'expired');
  f.controller.abort();
  const result=f.read();
  assert.equal(result.reason,'expired');assert.equal(result.dimension,null);
  assert.equal(result.face,null);assert.equal(result.withinReach,null);
});
