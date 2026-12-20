import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createMinecraftBlockRules } from '../src/adapters/minecraft/blockRulesInput.js';
import { createChunkWorld } from '../src/world/chunkWorld.js';
import { createBlockCollisionQuery } from '../src/physics/blockCollisionQuery.js';
import { createVoxelMovementResolver } from '../src/physics/voxelMovementResolver.js';
import { createWorldMovementQuery } from '../src/physics/worldMovementQuery.js';
import { createPlayerCollisionStep } from '../src/physics/playerCollisionStep.js';
import { preparePlayerTravel, finishPlayerTravel } from '../src/physics/playerTravel.js';
import { createPlayerEntity } from '../src/world/playerEntity.js';
import { playerLogin } from './helpers/playerIdentity.js';
import { BlockRulesError } from '../src/contracts/block-rules.js';
import { FakeClock } from './helpers/fakeClock.js';
import { createEntityClientStore } from '../src/physics/entityClientStore.js';
import { minecraftEntityTypes } from '../src/adapters/minecraft/entityTypeData.js';
import { minecraftEntityMath,minecraftShulkerSupplier } from '../src/adapters/minecraft/entityCollisionData.js';
import { createEntityCollisionQuery } from '../src/physics/entityCollisionQuery.js';

const input=JSON.parse(readFileSync(new URL('./fixtures/minecraft-block-rules-1.21.1.json',import.meta.url),'utf8'));
const rules=createMinecraftBlockRules(input),resolver=createVoxelMovementResolver();
const frame=Object.freeze({bounds:Object.freeze({minX:3.2,minY:1,minZ:3.2,maxX:3.8,maxY:2.8,maxZ:3.8}),
  position:Object.freeze({x:3.5,y:1,z:3.5}),movement:Object.freeze({x:0,y:-0.1,z:0}),stepHeight:0.6,onGround:true});
/** @param {string} name @param {Record<string,string>} [properties] */
function state(name,properties={}) {
  const block=input.blocks.find(/** @param {any} row */row=>row.name===name);assert.ok(block);
  for(let id=block.minStateId;id<=block.maxStateId;id++)if(Object.entries(properties).every(([key,value])=>rules.stateById(id).properties[key]===value))return id;
  throw Error('missing state');
}
/** @param {import('../src/contracts/block-rules.js').CollisionBox} bounds */
function shape(bounds){return {coordinates:{x:[bounds.minX,bounds.maxX],y:[bounds.minY,bounds.maxY],z:[bounds.minZ,bounds.maxZ]},boxes:[{...bounds}]};}
function fixture() {
  const clock=new FakeClock(),controller=new AbortController(),issued=new WeakSet();
  const binding={sessionRef:'movement-world',epoch:1,configurationEpoch:1,dimensionEpoch:1,worldRevision:1};
  const world=createChunkWorld({binding,dimension:{sessionEpoch:1,configurationEpoch:1,dimensionRef:'craftbody:world',dimensionTypeRef:'craftbody:type',dimensionTypeId:0,minY:0,worldHeight:16,logicalHeight:16},
    biomeRefs:['craftbody:biome'],blockStateCount:rules.stateCount,blockRules:rules,clock,isCurrent:()=>!controller.signal.aborted,validateRead:context=>issued.has(context)});
  const context=Object.freeze({...binding,executionGeneration:1,contextRef:'query',operationRef:'query',parentContextRef:null,
    authorizationScope:{botRef:'bot',permissions:['read']},clock,signal:controller.signal,deadlineMonoMs:10000,operationDeadlineMonoMs:10000});issued.add(context);
  let sequence=0,entityValid=true;
  /** @type {import('../src/contracts/movement-collision.js').CollisionShape[]|null} */let entities=[];
  /** @param {number} [x] @param {number} [z] */
  function column(x=0,z=0){world.replaceColumn({x,z,sections:[{nonAirBlockCount:0,blockStates:new Uint32Array(4096),biomes:new Uint32Array(64)}],heightmaps:{type:'compound',value:{}},blockEntities:[],light:{sky:[],block:[]}},++sequence);}
  /** @param {number} [centerX] @param {number} [diameter] */
  function border(centerX=0,diameter=100){world.applyBorder({kind:'initialize',centerX,centerZ:0,fromDiameter:diameter,toDiameter:diameter,durationMs:0n,maxCoordinate:29999984,warningBlocks:3,warningTime:7},++sequence);}
  /** @param {import('../src/contracts/kernel.js').Position} position @param {number} stateId */
  function block(position,stateId){world.changeBlocks([{position,stateId}],++sequence);}
  const blocks=createBlockCollisionQuery({world:world.readPort,rules,clock});
  /** @type {NonNullable<import('../src/contracts/world-movement.js').WorldMovementOptions['readEntities']>} */
  const readEntities=()=>({binding,stateRevision:world.snapshot().revision,shapes:entities,isCurrent:()=>entityValid});
  /** @param {Partial<import('../src/contracts/world-movement.js').WorldMovementOptions>} [options] */
  const service=(options={})=>createWorldMovementQuery({world:world.readPort,blocks,resolver,clock,readEntities,...options});
  const collisionContext={entityBottom:1,descending:false,fallDistance:0,canWalkOnPowderSnow:false,canStandOnWater:false,canStandOnLava:false};
  return {world,clock,controller,context,binding,column,border,block,blocks,service,readEntities,collisionContext,
    /** @param {typeof entities} value */setEntities:value=>{entities=value;},invalidateEntities:()=>{entityValid=false;},
    unload:()=>world.unloadColumn(0,0,++sequence)};
}
function ready(){const f=fixture();f.column();f.border();return f;}
/** @param {import('../src/contracts/world-movement.js').WorldMovementResult} value @param {string} reason */
function unknown(value,reason){assert.equal(value.status,'unknown');assert.equal(value.reason,reason);assert.equal(value.movement,null);assert.equal(value.bounds,null);assert.equal(value.onGround,null);assert.equal(value.horizontalCollision,null);assert.equal(value.verticalCollision,null);}

test('真实方块与Voxel组合计算落地，仅产生计算结果且不更改输入或世界',()=>{
  const f=ready();f.block({x:3,y:0,z:3},state('stone'));const before=f.world.snapshot(),original=structuredClone(frame);
  const value=f.service().query(frame,f.context,f.collisionContext);
  assert.equal(value.status,'calculated');assert.deepEqual(value.movement,{x:0,y:0,z:0});assert.equal(value.onGround,true);
  assert.equal(value.verticalCollision,true);assert.equal(value.horizontalCollision,false);assert.equal(value.stepped,false);
  assert.deepEqual(value.bounds,frame.bounds);assert.deepEqual(f.world.snapshot(),before);assert.deepEqual(frame,original);
  assert.ok(Object.isFrozen(value)&&Object.isFrozen(value.bounds)&&Object.isFrozen(value.movement));
  const clear=f.service().query({...frame,movement:{x:0,y:0.25,z:0}},f.context,f.collisionContext);
  assert.deepEqual(clear.movement,{x:0,y:0.25,z:0});assert.equal(clear.onGround,false);assert.equal(clear.verticalCollision,false);
});

test('双精度水平分量差按原版 float 阈值判碰，竖向触地仍保留精确截断',()=>{
  const limit=Math.fround(1e-5);
  for(const axis of ['x','z'])for(const sign of [1,-1]){
    const f=ready();f.block({x:3,y:0,z:3},state('stone'));
    f.block({x:3,y:1,z:3,[axis]:3+sign},state('stone'));
    const lower=sign>0?3.4:3,upper=sign>0?4:3.6;
    const bounds=axis==='x'?{...frame.bounds,minX:lower,maxX:upper}:{...frame.bounds,minZ:lower,maxZ:upper};
    const position={...frame.position,[axis]:(lower+upper)/2};
    for(const amount of [limit/2,limit-Number.EPSILON,limit,limit+Number.EPSILON]){
      const result=f.service().query({bounds,position,movement:{x:0,y:-limit/2,z:0,[axis]:sign*amount},
        stepHeight:0,onGround:true},f.context,f.collisionContext);
      assert.equal(result.status,'calculated');
      assert.deepEqual(result.movement,{x:0,y:0,z:0});
      assert.equal(result.verticalCollision,true);assert.equal(result.onGround,true);
      assert.equal(result.horizontalCollision,amount>=limit,axis+' '+sign*amount);
    }
  }
});

test('涉水正西微调的侧向三角残差被体素归零时，不能当作撞墙并触发出水抬升',()=>{
  const f=ready();f.block({x:3,y:0,z:3},state('stone'));
  const identity=playerLogin({scope:{sessionRef:f.binding.sessionRef,epoch:1,configurationEpoch:1,dimensionEpoch:1,entityRevision:1}});
  const player=createPlayerEntity({identityInput:identity,clock:f.clock,isCurrent:()=>true,onPositionInvalidation:()=>true,onDeath:()=>true});
  const plan=preparePlayerTravel({velocity:{x:0,y:-0.005,z:0},input:{x:0,y:0,z:Math.fround(0.294)},yaw:90,pitch:0,
    medium:'water',onGround:true,sprinting:false,flying:false,passenger:false,swimming:false,gliding:false,
    slowFalling:false,dolphinsGrace:false,climbing:false,scaffolding:false,shiftDown:true,jumping:false,
    powderSnowWalkable:false,fluidAbove:false,discardFriction:false,noGravity:false,gravity:0.08,speed:0.1,
    flyingSpeed:0.05,blockFriction:0.6,waterEfficiency:0,fluidHeight:Math.fround(8/9),eyeHeight:1.27,levitation:null});
  assert.ok(plan.movement.x<0&&plan.movement.z!==0&&Math.abs(plan.movement.z)<1e-7);
  let attempts=0;
  const step=createPlayerCollisionStep({clock:f.clock,player,movement:f.service(),validateControl:()=>true,
    readDynamics:()=>({movement:plan.movement,nextVelocity:plan.movement}),
    finishDynamics:(_current,_context,velocity,result)=>{
      assert.equal(result.movement?.z,0);
      return finishPlayerTravel(plan,{velocity,horizontalCollision:result.horizontalCollision===true,
        climbing:false,powderSnowWalkable:false,previousY:1,positionY:1,minY:0,chunkLoaded:true,
        canStepOut:()=>{attempts++;return true;}});
    }});
  try{
    player.applyAbilities({sequence:2,flags:0,flyingSpeed:Math.fround(.05),walkingSpeed:Math.fround(.1)});
    player.applyHealth({sequence:3,health:20,food:20,saturation:5});
    player.applyPosition({sequence:4,teleportId:1,flags:0,x:3.5,y:1,z:3.5,yaw:0,pitch:0}).complete();
    const result=step.step(f.context,f.collisionContext);
    assert.ok(result.velocity);assert.equal(result.position?.y,1);
    assert.equal(result.velocity.y,-0.005);
    assert.equal(result.velocity.z,plan.movement.z*Math.fround(0.8));
    assert.equal(attempts,0);
  }finally{step.dispose();player.dispose();}
});

test('半砖台阶、独立顶板与下落后的台阶基准组合保持真实几何',()=>{
  const f=ready();f.block({x:3,y:0,z:3},state('stone'));f.block({x:4,y:1,z:3},state('smooth_stone_slab',{type:'bottom',waterlogged:'false'}));
  const request={...frame,movement:{x:1,y:0,z:0}};
  const step=f.service().query(request,f.context,f.collisionContext);
  assert.deepEqual(step.movement,{x:1,y:0.5,z:0});assert.equal(step.stepped,true);assert.equal(step.bounds?.minY,1.5);
  const airborne=f.service().query({...request,onGround:false},f.context,f.collisionContext);
  assert.equal(airborne.movement?.x,4-frame.bounds.maxX);assert.equal(airborne.stepped,false);
  const falling=f.service().query({...request,bounds:{...frame.bounds,minY:1.25,maxY:3.05},position:{...frame.position,y:1.25},movement:{x:1,y:-0.5,z:0},onGround:false},f.context,f.collisionContext);
  assert.deepEqual(falling.movement,{x:1,y:0.25,z:0});assert.equal(falling.bounds?.minY,1.5);assert.equal(falling.stepped,true);
  f.block({x:3,y:3,z:3},state('stone'));f.block({x:4,y:3,z:3},state('stone'));
  const ceiling=f.service().query(request,f.context,f.collisionContext);
  assert.equal(ceiling.movement?.x,4-frame.bounds.maxX);assert.equal(ceiling.stepped,false);
});

test('近边界使用扫描宽度、无限外侧形状及身体实际高度',()=>{
  const f=ready();f.column(1);f.border(5,20);
  const wide=f.service().query({...frame,movement:{x:20,y:0,z:0},stepHeight:0},f.context,f.collisionContext);
  assert.equal(wide.status,'calculated');assert.equal(wide.movement?.x,15-frame.bounds.maxX);assert.equal(wide.horizontalCollision,true);
  f.column(-1);f.border(0,0);
  const collapsed=f.service().query({...frame,bounds:{...frame.bounds,minX:-4.8,maxX:-4.2},position:{...frame.position,x:-4.5},movement:{x:5,y:0,z:0},stepHeight:0},f.context,null);
  assert.deepEqual(collapsed.movement,{x:5,y:0,z:0});
  f.border(0,10);
  const high={...frame,bounds:{minX:4.2,minY:3000,minZ:3.2,maxX:4.8,maxY:3001.8,maxZ:3.8},position:{x:4.5,y:3000,z:3.5},movement:{x:2,y:0,z:0},stepHeight:0};
  const clipped=f.service().query(high,f.context,null);assert.equal(clipped.movement?.x,5-high.bounds.maxX);
  const outside=f.service().query({...high,bounds:{...high.bounds,minX:5.8,maxX:6.4},position:{...high.position,x:6.1}},f.context,null);
  assert.deepEqual(outside.movement,high.movement);assert.equal(outside.horizontalCollision,false);
});

test('边界、实体和区块未提供时不默认无碰撞，失效上下文不能使用旧快照',()=>{
  const f=fixture();f.column();unknown(f.service().query(frame,f.context,null),'uninitialized');f.border();
  unknown(f.service({readEntities:undefined}).query(frame,f.context,null),'entitiesUnavailable');
  f.setEntities(null);unknown(f.service().query(frame,f.context,null),'entitiesUnavailable');f.setEntities([]);
  f.unload();unknown(f.service().query(frame,f.context,null),'unloaded');f.column();
  unknown(f.service().query(frame,{...f.context},null),'stale');
  f.clock.advanceTo(10000);unknown(f.service().query(frame,f.context,null),'stale');
  const cancelled=ready();cancelled.controller.abort();unknown(cancelled.service().query(frame,cancelled.context,null),'stale');
});

test('当前实体形状参与碰撞且绑定所有世界代次；同步资格需在最终读取后仍有效',()=>{
  const f=ready();f.setEntities([shape({minX:4,minY:1,minZ:3,maxX:5,maxY:2,maxZ:4})]);
  const request={...frame,movement:{x:1,y:0,z:0},stepHeight:0};
  const value=f.service().query(request,f.context,null);assert.equal(value.movement?.x,4-frame.bounds.maxX);
  for(const key of /** @type {const} */(['sessionRef','epoch','configurationEpoch','dimensionEpoch','worldRevision'])) {
    const snapshot=f.readEntities(frame.bounds,f.context);
    const binding={...snapshot.binding,[key]:key==='sessionRef'?'other':Number(snapshot.binding[key])+1};
    unknown(f.service({readEntities:()=>({...snapshot,binding})}).query(request,f.context,null),'stale');
  }
  unknown(f.service({readEntities:()=>({...f.readEntities(frame.bounds,f.context),stateRevision:f.world.snapshot().revision+1})}).query(request,f.context,null),'stale');
  unknown(f.service({readEntities:()=>({...f.readEntities(frame.bounds,f.context),isCurrent:/** @type {any} */(()=>Promise.resolve(true))})}).query(request,f.context,null),'stale');
  let queried=false;
  const world={...f.world.readPort,readDimension:/** @param {import('../src/contracts/kernel.js').WorldReadContext} context */context=>{
    const value=f.world.readPort.readDimension(context);if(queried)f.invalidateEntities();return value;
  }};
  const blocks={query:/** @type {import('../src/contracts/block-collision.js').BlockCollisionQueryPort['query']} */((...args)=>{const value=f.blocks.query(...args);queried=true;return value;})};
  unknown(f.service({world,blocks}).query(request,f.context,null),'stale');
});

test('读取期间取消、到期、实例替换、世界修订改变均丢弃位移',()=>{
  for(const change of ['cancel','deadline','revision','configurationEpoch','worldRevision']){
    const f=ready();let changed=false;
    const world={...f.world.readPort,readDimension:/** @param {import('../src/contracts/kernel.js').WorldReadContext} context */context=>{
      const value=f.world.readPort.readDimension(context);
      return changed&&(change==='configurationEpoch'||change==='worldRevision')?{...value,coverage:{dimensionRef:'craftbody:world',binding:{...f.binding,[change]:f.binding[change]+1}}}:value;
    }};
    const blocks={query:/** @type {import('../src/contracts/block-collision.js').BlockCollisionQueryPort['query']} */((...args)=>{
      const value=f.blocks.query(...args);changed=true;
      if(change==='cancel')f.controller.abort();else if(change==='deadline')f.clock.advanceTo(10000);else if(change==='revision')f.block({x:3,y:0,z:3},state('stone'));return value;
    })};
    unknown(f.service({world,blocks}).query(frame,f.context,null),'stale');
  }
});

test('动态AABB已知但Voxel来源缺失仍不能计算位移，预算不足不发布部分结果',()=>{
  const f=ready();f.block({x:3,y:1,z:3},state('shulker_box'));
  const blocks=createBlockCollisionQuery({world:f.world.readPort,rules,clock:f.clock,readBlockEntityShape:(position,stateId,context)=>{
    const source=f.world.readPort.readBlock(position,context);
    return {position,stateId,binding:f.binding,stateRevision:source.stateRevision,epoch:source.epoch,dimensionEpoch:source.dimensionEpoch,boxes:[{minX:0,minY:0,minZ:0,maxX:1,maxY:1,maxZ:1}]};
  }});
  const raw=blocks.query(frame.bounds,f.context,null);assert.equal(raw.complete,true);assert.equal(raw.voxelComplete,false);
  unknown(f.service({blocks}).query(frame,f.context,null),'voxelCoordinatesUnavailable');
  const limited=ready();limited.block({x:3,y:0,z:3},state('stone'));
  unknown(limited.service({blocks:createBlockCollisionQuery({world:limited.world.readPort,rules,clock:limited.clock,maxBlocks:1})}).query(frame,limited.context,null),'queryLimit');
  unknown(limited.service({resolver:createVoxelMovementResolver({maxWork:1})}).query(frame,limited.context,null),'queryLimit');
  limited.setEntities(Array(4097).fill(shape({minX:3,minY:0,minZ:3,maxX:4,maxY:1,maxZ:4})));
  unknown(limited.service().query(frame,limited.context,null),'queryLimit');
});

test('实体快照复制先于方块回调，访问器、Proxy和非法身体输入不会执行',()=>{
  const f=ready(),entity=shape({minX:4,minY:1,minZ:3,maxX:5,maxY:2,maxZ:4}),entities=[entity];f.setEntities(entities);
  const blocks={query:/** @type {import('../src/contracts/block-collision.js').BlockCollisionQueryPort['query']} */((...args)=>{
    const value=f.blocks.query(...args);entities.length=0;entity.boxes[0].minX=8;entity.coordinates.x[0]=8;return value;
  })};
  assert.equal(f.service({blocks}).query({...frame,movement:{x:1,y:0,z:0},stepHeight:0},f.context,null).movement?.x,4-frame.bounds.maxX);
  const getter=[entity];Object.defineProperty(getter,'0',{get(){assert.fail('source getter invoked');}});f.setEntities(getter);
  assert.throws(()=>f.service().query(frame,f.context,null),BlockRulesError);
  f.setEntities(new Proxy([],{get(){assert.fail('source proxy invoked');}}));assert.throws(()=>f.service().query(frame,f.context,null),BlockRulesError);
  f.setEntities([]);assert.throws(()=>f.service().query({...frame,stepHeight:NaN},f.context,null),BlockRulesError);
  const raw={...frame};Object.defineProperty(raw,'movement',{get(){assert.fail('input getter invoked');}});assert.throws(()=>f.service().query(raw,f.context,null),TypeError);
});

test('世界组合最后时钟回调推进实体帧时，不发布旧身体位移',()=>{
  function configured(){
    const f=ready();
    const store=createEntityClientStore({binding:f.binding,types:minecraftEntityTypes,localEntityId:7,clock:f.clock,isCurrent:()=>true,validateRead:context=>context===f.context,math:minecraftEntityMath,shulkerSupplier:minecraftShulkerSupplier});
    const client=store.clientPort;assert.ok(client);
    const source=createEntityCollisionQuery({binding:f.binding,world:f.world.readPort,entities:client,clock:f.clock,localEntityId:7});
    const movement=f.service({readEntities:source.query});
    return {...f,client,movement};
  }
  const baseline=configured();let total=0;baseline.clock.nowMonoMs=()=>{total++;return 0;};
  assert.equal(baseline.movement.query(frame,baseline.context,baseline.collisionContext).status,'calculated');
  const late=configured();let count=0;late.clock.nowMonoMs=()=>{if(++count===total)late.client.tick();return 0;};
  const result=late.movement.query(frame,late.context,late.collisionContext);
  unknown(result,'stale');
});


test('物理步进消费真实区块碰撞，着地与台阶后只推进当前玩家物理点',()=>{
  const f=ready();f.block({x:3,y:0,z:3},state('stone'));
  f.block({x:4,y:1,z:3},state('smooth_stone_slab',{type:'bottom',waterlogged:'false'}));
  const identity=playerLogin({scope:{sessionRef:f.binding.sessionRef,epoch:1,configurationEpoch:1,dimensionEpoch:1,entityRevision:1}});
  const player=createPlayerEntity({identityInput:identity,clock:f.clock,isCurrent:()=>!f.controller.signal.aborted,
    onPositionInvalidation:()=>true,onDeath:()=>true});
  let proposal={movement:{x:0,y:-0.1,z:0},nextVelocity:{x:0,y:-0.05,z:0}};
  const controller=createPlayerCollisionStep({clock:f.clock,player,movement:f.service(),readDynamics:()=>proposal,validateControl:()=>true});
  try {
    player.applyAbilities({sequence:2,flags:0,flyingSpeed:Math.fround(.05),walkingSpeed:Math.fround(.1)});
    player.applyHealth({sequence:3,health:20,food:20,saturation:5});
    player.applyPosition({sequence:4,teleportId:1,flags:0,x:3.5,y:1,z:3.5,yaw:0,pitch:0}).complete();
    const landed=controller.step(f.context,f.collisionContext);
    assert.equal(landed.status,'applied');assert.equal(landed.onGround,true);
    assert.equal(landed.position?.y,1);assert.equal(landed.velocity?.y,0);
    assert.equal(player.snapshot().position.source,'physics');
    assert.equal(Object.hasOwn(player.snapshot().position,'coverage'),false);
    assert.deepEqual(controller.step(f.context,f.collisionContext).status,'unknown');
    f.clock.advanceTo(50);proposal={movement:{x:1,y:0,z:0},nextVelocity:{x:0.2,y:0,z:0}};
    const stepped=controller.step(f.context,f.collisionContext);
    assert.equal(stepped.status,'applied');assert.equal(stepped.stepped,true);assert.equal(stepped.onGround,true);
    assert.equal(stepped.position?.x,4.5);assert.equal(stepped.position?.y,1.5);
    assert.equal(player.snapshot().body.boundingBox?.minY,1.5);
  }finally{controller.dispose();player.dispose();}
});

test('完整旅行阶段在地面碰撞后应用重力，后续tick保持着地位置',()=>{
  const f=ready();f.block({x:3,y:0,z:3},state('stone'));
  const identity=playerLogin({scope:{sessionRef:f.binding.sessionRef,epoch:1,configurationEpoch:1,dimensionEpoch:1,entityRevision:1}});
  const player=createPlayerEntity({identityInput:identity,clock:f.clock,isCurrent:()=>!f.controller.signal.aborted,onPositionInvalidation:()=>true,onDeath:()=>true});
  /** @type {ReturnType<typeof preparePlayerTravel>|null} */let plan=null;
  const step=createPlayerCollisionStep({clock:f.clock,player,movement:f.service(),validateControl:()=>true,
    readDynamics:current=>{
      plan=preparePlayerTravel({velocity:{x:0,y:current.position.velocity.y??-0.1,z:0},input:{x:0,y:0,z:0},yaw:0,pitch:0,medium:'air',onGround:true,
        sprinting:false,flying:false,passenger:false,swimming:false,gliding:false,slowFalling:false,dolphinsGrace:false,climbing:false,
        scaffolding:false,shiftDown:false,jumping:false,powderSnowWalkable:false,fluidAbove:false,discardFriction:false,noGravity:false,
        gravity:0.08,speed:Math.fround(0.1),flyingSpeed:Math.fround(0.05),blockFriction:Math.fround(0.6),waterEfficiency:0,fluidHeight:0,eyeHeight:1.62,levitation:null});
      return {movement:plan.movement,nextVelocity:plan.movement};
    },
    finishDynamics:(current,_context,velocity,result)=>{
      assert.ok(plan);assert.ok(result.movement);
      return finishPlayerTravel(plan,{velocity,horizontalCollision:result.horizontalCollision===true,climbing:false,powderSnowWalkable:false,
        previousY:/** @type {number} */(current.position.position.y),positionY:/** @type {number} */(current.position.position.y)+result.movement.y,
        minY:0,chunkLoaded:true,canStepOut:()=>false});
    }});
  try{
    player.applyAbilities({sequence:2,flags:0,flyingSpeed:Math.fround(.05),walkingSpeed:Math.fround(.1)});
    player.applyHealth({sequence:3,health:20,food:20,saturation:5});
    player.applyPosition({sequence:4,teleportId:1,flags:0,x:3.5,y:1,z:3.5,yaw:0,pitch:0}).complete();
    const first=step.step(f.context,f.collisionContext);
    assert.equal(first.onGround,null);assert.equal(first.position?.y,1);assert.equal(first.velocity?.y,-0.08*Math.fround(.98));
    f.clock.advanceTo(50);
    const second=step.step(f.context,f.collisionContext);
    assert.equal(second.onGround,true);assert.equal(second.position?.y,1);assert.equal(second.velocity?.y,first.velocity?.y);
  }finally{step.dispose();player.dispose();}
});

test('物理owner取得前帧着地状态，零竖移保留着地，速度或单独转向不重启节拍',()=>{
  const f=ready();f.block({x:3,y:0,z:3},state('stone'));
  const identity=playerLogin({scope:{sessionRef:f.binding.sessionRef,epoch:1,configurationEpoch:1,dimensionEpoch:1,entityRevision:1}});
  const player=createPlayerEntity({identityInput:identity,clock:f.clock,isCurrent:()=>true,onPositionInvalidation:()=>true,onDeath:()=>true});
  /** @type {(boolean|null)[]} */const grounds=[];
  let falling=true;
  const step=createPlayerCollisionStep({clock:f.clock,player,movement:f.service(),validateControl:()=>true,
    readDynamics:(_player,_context,previous)=>{
      grounds.push(previous.onGround);
      return {movement:{x:0,y:falling?-.1:0,z:0},nextVelocity:{x:0,y:0,z:0},view:{yaw:32,pitch:12}};
    }});
  try {
    player.applyAbilities({sequence:2,flags:0,flyingSpeed:Math.fround(.05),walkingSpeed:Math.fround(.1)});
    player.applyHealth({sequence:3,health:20,food:20,saturation:5});
    player.applyPosition({sequence:4,teleportId:1,flags:0,x:3.5,y:1,z:3.5,yaw:0,pitch:0}).complete();
    assert.equal(step.step(f.context,f.collisionContext).onGround,true);
    assert.deepEqual(player.snapshot().position.position,{x:3.5,y:1,z:3.5,yaw:32,pitch:12});
    player.applyVelocity({sequence:5,velocity:{x:0,y:.2,z:0}});
    assert.equal(step.step(f.context,f.collisionContext).reason,'notDue');
    const current = player.snapshot().position;
    player.physicalPort.update({ position: { ...current.position, yaw: 70, pitch: -15 }, velocity: current.velocity });
    assert.equal(step.step(f.context,f.collisionContext).reason,'notDue');
    f.clock.advanceTo(50);falling=false;
    assert.equal(step.step(f.context,f.collisionContext).onGround,true);
    assert.deepEqual(grounds,[null,true]);
    player.applyPosition({sequence:6,teleportId:2,flags:0,x:3.5,y:2,z:3.5,yaw:0,pitch:0}).complete();
    assert.equal(step.step(f.context,f.collisionContext).onGround,null);
    assert.deepEqual(grounds,[null,true,null]);
  } finally {step.dispose();player.dispose();}
});

test('物理步进拒绝失效控制、卸载世界和旧位置，不能把未执行位移变成玩家事实',()=>{
  const f=ready();let control=true;
  const identity=playerLogin({scope:{sessionRef:f.binding.sessionRef,epoch:1,configurationEpoch:1,dimensionEpoch:1,entityRevision:1}});
  const player=createPlayerEntity({identityInput:identity,clock:f.clock,isCurrent:()=>!f.controller.signal.aborted,
    onPositionInvalidation:()=>true,onDeath:()=>true});
  const step=createPlayerCollisionStep({clock:f.clock,player,movement:f.service(),readDynamics:()=>({movement:{x:0,y:-.1,z:0},nextVelocity:{x:0,y:-.1,z:0}}),validateControl:()=>control});
  try{
    player.applyAbilities({sequence:2,flags:0,flyingSpeed:Math.fround(.05),walkingSpeed:Math.fround(.1)});
    player.applyHealth({sequence:3,health:20,food:20,saturation:5});
    player.applyPosition({sequence:4,teleportId:1,flags:0,x:3.5,y:1,z:3.5,yaw:0,pitch:0}).complete();
    const before=player.snapshot().position;
    control=false;assert.equal(step.step(f.context,null).reason,'controlUnavailable');
    assert.deepEqual(player.snapshot().position,before);
    control=true;f.unload();assert.equal(step.step(f.context,null).reason,'worldUnknown');
    assert.deepEqual(player.snapshot().position,before);
    f.column();f.controller.abort();
    assert.equal(step.step(f.context,null).reason,'stale');
    assert.throws(()=>player.snapshot(),{code:'stalePlayerEntity'});
    assert.equal(before.position.x,3.5);
    assert.equal(step.dispose(),true);assert.equal(step.dispose(),false);
  }finally{step.dispose();player.dispose();}
});

test('物理帧按当前scale刷新真实身体尺寸，拒绝异步控制并消费其拒绝结果',async()=>{
  const f=ready();
  const identity=playerLogin({scope:{sessionRef:f.binding.sessionRef,epoch:1,configurationEpoch:1,dimensionEpoch:1,entityRevision:1}});
  const player=createPlayerEntity({identityInput:identity,clock:f.clock,isCurrent:()=>!f.controller.signal.aborted,
    onPositionInvalidation:()=>true,onDeath:()=>true});
  let asyncControl=false;
  const step=createPlayerCollisionStep({clock:f.clock,player,movement:f.service(),
    readDynamics:()=>({movement:{x:0,y:0,z:0},nextVelocity:{x:0,y:0,z:0}}),
    validateControl:/** @type {any} */(()=>asyncControl?Promise.reject(Error('控制未同步完成')):true)});
  try {
    player.applyAbilities({sequence:2,flags:0,flyingSpeed:Math.fround(.05),walkingSpeed:Math.fround(.1)});
    player.applyHealth({sequence:3,health:20,food:20,saturation:5});
    player.applyPosition({sequence:4,teleportId:2,flags:0,x:3.5,y:1,z:3.5,yaw:0,pitch:0}).complete();
    player.applyAttributes({sequence:5,properties:[{key:'generic.scale',value:2,modifiers:[]}]});
    assert.equal(player.snapshot().body.dimensions.height,1.7999999523162842);
    asyncControl=true;assert.equal(step.step(f.context,null).reason,'controlUnavailable');
    assert.equal(player.snapshot().body.dimensions.height,1.7999999523162842);
    await Promise.resolve();
    asyncControl=false;const result=step.step(f.context,null);
    assert.equal(result.status,'applied');
    assert.equal(player.snapshot().body.dimensions.height,3.5999999046325684);
    assert.equal(player.snapshot().body.boundingBox?.minY,1);
  }finally{step.dispose();player.dispose();}
});
