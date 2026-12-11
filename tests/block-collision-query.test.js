import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createMinecraftBlockRules } from '../src/adapters/minecraft/blockRulesInput.js';
import { createBlockCollisionQuery } from '../src/physics/blockCollisionQuery.js';
import { createChunkWorld } from '../src/world/chunkWorld.js';
import { FakeClock } from './helpers/fakeClock.js';
import { BlockRulesError } from '../src/contracts/block-rules.js';
const input=JSON.parse(readFileSync(new URL('./fixtures/minecraft-block-rules-1.21.1.json',import.meta.url),'utf8'));
const rules=createMinecraftBlockRules(input);
/** @param {{maxBlocks?:number,maxBoxes?:number}} [limits] */
function fixture(limits={}) {
  const clock=new FakeClock(),issued=new WeakSet(),controller=new AbortController();
  const binding={sessionRef:'collision-world',epoch:1,configurationEpoch:1,dimensionEpoch:1,worldRevision:1};
  const world=createChunkWorld({binding,dimension:{sessionEpoch:1,configurationEpoch:1,dimensionRef:'craftbody:world',dimensionTypeRef:'craftbody:type',dimensionTypeId:0,minY:0,worldHeight:16,logicalHeight:16},
    biomeRefs:['craftbody:biome'],blockStateCount:rules.stateCount,blockRules:rules,clock,isCurrent:()=>!controller.signal.aborted,validateRead:ctx=>issued.has(ctx)});
  const context=Object.freeze({...binding,executionGeneration:1,contextRef:'query',operationRef:'query',parentContextRef:null,authorizationScope:{botRef:'bot',permissions:['read']},
    signal:controller.signal,clock,deadlineMonoMs:10000,operationDeadlineMonoMs:10000});issued.add(context);
  let sequence=0;
  /** @param {number} [x] @param {number} [z] */
  function column(x=0,z=0) {
    return world.replaceColumn({x,z,sections:[{nonAirBlockCount:0,blockStates:new Uint32Array(4096),biomes:new Uint32Array(64)}],heightmaps:{type:'compound',value:{}},blockEntities:[],light:{sky:[],block:[]}},++sequence);
  }
  /** @param {import('../src/contracts/kernel.js').Position} position @param {number} stateId */
  function block(position,stateId){world.changeBlocks([{position,stateId}],++sequence);}
  const query=createBlockCollisionQuery({world:world.readPort,rules,clock,...limits});
  const shapeContext=Object.freeze({entityBottom:2,descending:false,fallDistance:0,canWalkOnPowderSnow:false,canStandOnWater:false,canStandOnLava:false});
  return {world,clock,column,block,context,controller,query,shapeContext,unload:()=>world.unloadColumn(0,0,++sequence)};
}
const box=Object.freeze({minX:3.2,minY:1.1,minZ:3.2,maxX:3.8,maxY:2.9,maxZ:3.8});
/** @param {string} name @param {Record<string,string>} [properties] */
function state(name,properties={}) {
  const block=input.blocks.find(/** @param {any} value */value=>value.name===name);assert.ok(block);
  for(let id=block.minStateId;id<=block.maxStateId;id++)if(Object.entries(properties).every(([key,value])=>rules.stateById(id).properties[key]===value))return id;
  throw Error('fixture state missing');
}

test('真实区块与只读方块规则组合，已加载空气可通过，未加载不能推出空地',()=>{
  const f=fixture();
  assert.equal(f.query.query(box,f.context,null).status,'unknown');
  f.column();assert.equal(f.query.query(box,f.context,null).status,'clear');
  const read=f.world.readPort.readBlock({x:3,y:1,z:3},f.context);assert.equal(read.value?.rule?.isAir,true);assert.equal(/** @type {any} */(read.coverage).blockRulesKnown,true);
  f.block({x:3,y:1,z:3},1);const collision=f.query.query(box,f.context,null);
  assert.equal(collision.status,'blocked');assert.equal(collision.complete,true);assert.equal(collision.boxes.length,1);
  assert.equal(collision.boxes[0].minY,1);assert.equal(collision.boxes[0].maxX,4);
  f.unload();assert.equal(f.query.query(box,f.context,null).reason,'unloaded');
});

test('碰撞扫描包含从下方伸入的1.5格栅栏，面接触使用严格重叠',()=>{
  const f=fixture();f.column();f.block({x:3,y:0,z:3},state('oak_fence',{east:'false',north:'false',south:'false',west:'false',waterlogged:'false'}));
  const collision=f.query.query({...box,minX:3.4,maxX:3.6,minZ:3.4,maxZ:3.6,minY:1.1,maxY:1.4},f.context,null);
  assert.equal(collision.status,'blocked');assert.equal(collision.boxes[0].maxY,1.5);
  assert.equal(f.query.query({...box,minY:1.5,maxY:2.5},f.context,null).status,'clear');
});

test('部分区域未知与已知碰撞同时存在时保留覆盖不足，范围与输出预算不伪造完成',()=>{
  const f=fixture({maxBlocks:1});f.column();assert.equal(f.query.query(box,f.context,null).reason,'queryLimit');assert.equal(f.query.query(box,f.context,null).complete,false);
  const edge=fixture();edge.column();const area={...box,minX:0.2,maxX:0.8};
  assert.equal(edge.query.query(area,edge.context,null).status,'unknown');
  edge.block({x:0,y:1,z:3},1);const value=edge.query.query(area,edge.context,null);
  assert.equal(value.status,'blocked');assert.equal(value.complete,false);assert.equal(value.reason,'unloaded');
  const limited=fixture({maxBoxes:1});limited.column();limited.block({x:3,y:1,z:3},1);limited.block({x:3,y:2,z:3},1);
  assert.equal(limited.query.query(box,limited.context,null).reason,'queryLimit');
});

test('下降和细雪条件由当前来源决定；方块实体形状缺失保持未知',()=>{
  const f=fixture();f.column();f.block({x:3,y:1,z:3},state('powder_snow'));
  assert.equal(f.query.query(box,f.context,null).reason,'contextUnavailable');
  assert.equal(f.query.query(box,f.context,f.shapeContext).status,'clear');
  assert.equal(f.query.query(box,f.context,{...f.shapeContext,entityBottom:3,canWalkOnPowderSnow:true}).status,'blocked');
  f.block({x:3,y:1,z:3},state('shulker_box'));
  assert.equal(f.query.query(box,f.context,f.shapeContext).reason,'blockEntityShapeUnavailable');
  assert.equal(f.query.query(box,f.context,{...f.shapeContext,blockEntityShape:[]}).reason,'blockEntityShapeUnavailable');
  const owned=createBlockCollisionQuery({world:f.world.readPort,rules,clock:f.clock,readBlockEntityShape:(position,stateId,context)=>{
    const source=f.world.readPort.readBlock(position,context);
    return {binding:f.world.binding,position,stateId,boxes:[{minX:0,minY:0,minZ:0,maxX:1,maxY:1,maxZ:1}],stateRevision:source.stateRevision,epoch:source.epoch,dimensionEpoch:source.dimensionEpoch};
  }});
  assert.equal(owned.query(box,f.context,f.shapeContext).status,'blocked');
});

test('流体表面从同修订的上方方块派生，不能由查询调用方伪造覆盖',()=>{
  const f=fixture();f.column();f.block({x:3,y:1,z:3},state('water',{level:'0'}));
  const shape={...f.shapeContext,canStandOnWater:true,aboveFluidKind:/** @type {const} */('water')};
  assert.equal(f.query.query({...box,maxY:1.8},f.context,shape).status,'blocked');
  f.block({x:3,y:2,z:3},state('water',{level:'0'}));
  assert.equal(f.query.query({...box,maxY:1.8},f.context,shape).status,'clear');
});

test('范围不在建造高度内仍核验维度和取消，世界更改后的混合修订结果丢弃',()=>{
  const f=fixture();f.column();assert.equal(f.query.query({...box,minY:17,maxY:18},f.context,null).status,'clear');
  assert.equal(f.query.query({...box,minY:3000,maxY:3002},f.context,null).status,'clear');
  const changed=createBlockCollisionQuery({world:{...f.world.readPort,readBlock:(position,context)=>{
    const result=f.world.readPort.readBlock(position,context);f.block({x:3,y:1,z:3},1);return result;
  }},rules,clock:f.clock});
  assert.equal(changed.query(box,f.context,null).reason,'stale');
  f.controller.abort();assert.equal(f.query.query(box,f.context,null).reason,'stale');
  assert.equal(f.query.query(box,f.context,null).boxes.length,0);
});

test('过期、伪造上下文、非有限与零体积范围拒绝产生碰撞成功结论',()=>{
  const f=fixture();f.column();assert.equal(f.query.query(box,{...f.context},null).reason,'stale');
  f.clock.advanceTo(10000);assert.equal(f.query.query(box,f.context,null).reason,'stale');
  assert.throws(()=>f.query.query({...box,maxX:NaN},f.context,null),value=>value instanceof BlockRulesError&&value.code==='invalidCollisionBounds');
  assert.throws(()=>f.query.query({...box,maxY:box.minY},f.context,null),value=>value instanceof BlockRulesError&&value.code==='invalidCollisionBounds');
});

test('动态方块实体形状必须对应本位置、本状态和本世界修订，来源失效丢弃结果',()=>{
  const f=fixture();f.column();f.block({x:3,y:1,z:3},state('shulker_box'));
  for(const mismatch of ['position','state','revision','session','configuration','instance']) {
    const query=createBlockCollisionQuery({world:f.world.readPort,rules,clock:f.clock,readBlockEntityShape:(position,stateId,context)=>{
      const source=f.world.readPort.readBlock(position,context);
      return {binding:{...f.world.binding,sessionRef:mismatch==='session'?'other-world':f.world.binding.sessionRef,configurationEpoch:f.world.binding.configurationEpoch+(mismatch==='configuration'?1:0),worldRevision:f.world.binding.worldRevision+(mismatch==='instance'?1:0)},position:mismatch==='position'?{...position,x:position.x+1}:position,stateId:mismatch==='state'?0:stateId,boxes:[],
        stateRevision:source.stateRevision+(mismatch==='revision'?1:0),epoch:source.epoch,dimensionEpoch:source.dimensionEpoch};
    }});
    const result=query.query(box,f.context,null);assert.equal(result.reason,'stale');assert.equal(result.status,'unknown');assert.equal(result.boxes.length,0);
  }
});

test('世界规则读取期间资格被撤销时不发布原始方块与新规则的混合快照',()=>{
  const clock=new FakeClock(),controller=new AbortController(),issued=new WeakSet();let valid=true;
  const binding={sessionRef:'late-rule',epoch:1,configurationEpoch:1,dimensionEpoch:1,worldRevision:1};
  const world=createChunkWorld({binding,dimension:{sessionEpoch:1,configurationEpoch:1,dimensionRef:'craftbody:world',dimensionTypeRef:'craftbody:type',dimensionTypeId:0,minY:0,worldHeight:16,logicalHeight:16},
    biomeRefs:['craftbody:biome'],blockStateCount:rules.stateCount,blockRules:{...rules,stateById:id=>{valid=false;return rules.stateById(id);}},
    clock,isCurrent:()=>true,validateRead:context=>issued.has(context)&&valid});
  const context={...binding,executionGeneration:1,contextRef:'ctx',operationRef:'op',parentContextRef:null,authorizationScope:{botRef:'bot',permissions:['read']},clock,signal:controller.signal,deadlineMonoMs:100,operationDeadlineMonoMs:100};issued.add(context);
  world.replaceColumn({x:0,z:0,sections:[{nonAirBlockCount:0,blockStates:new Uint32Array(4096),biomes:new Uint32Array(64)}],heightmaps:{type:'compound',value:{}},blockEntities:[],light:{sky:[],block:[]}},1);
  assert.equal(world.readPort.readBlock({x:3,y:1,z:3},context).reason,'stale');
});


test('预算提前返回仍核验规则回调后的取消、世界修订和实例身份',()=>{
  const changed=fixture();changed.column();
  const blockBudget=createBlockCollisionQuery({world:changed.world.readPort,clock:changed.clock,maxBlocks:1,rules:{...rules,collisionAt:(id,position,context)=>{
    const shape=rules.collisionAt(id,position,context);changed.block({x:3,y:1,z:3},1);return shape;
  }}});
  assert.equal(blockBudget.query(box,changed.context,null).reason,'stale');

  const cancelled=fixture();cancelled.column();cancelled.block({x:3,y:1,z:3},1);
  const shapeBudget=createBlockCollisionQuery({world:cancelled.world.readPort,clock:cancelled.clock,maxBoxes:1,rules:{...rules,collisionAt:(id,position,context)=>{
    const shape=rules.collisionAt(id,position,context);
    if(id===1){assert.ok(shape.boxes);cancelled.controller.abort();return {...shape,boxes:[...shape.boxes,...shape.boxes]};}
    return shape;
  }}});
  const aborted=shapeBudget.query(box,cancelled.context,null);
  assert.equal(aborted.reason,'stale');assert.equal(aborted.boxes.length,0);

  for(const key of /** @type {const} */(['configurationEpoch','worldRevision'])){
    const f=fixture();f.column();let replaced=false;
    const query=createBlockCollisionQuery({clock:f.clock,maxBlocks:1,world:{...f.world.readPort,readDimension:context=>{
      const value=f.world.readPort.readDimension(context);
      return replaced?{...value,coverage:{dimensionRef:'craftbody:world',binding:{...f.world.binding,[key]:f.world.binding[key]+1}}}:value;
    }},rules:{...rules,collisionAt:(id,position,context)=>{replaced=true;return rules.collisionAt(id,position,context);}}});
    const value=query.query(box,f.context,null);
    assert.equal(value.reason,'stale');assert.equal(value.status,'unknown');assert.equal(value.boxes.length,0);
  }
});

test('最终读取资格回调触发取消或到期后不能发布方块快照',()=>{
  for(const change of ['cancel','deadline']){
    const clock=new FakeClock(),controller=new AbortController();let validations=0;
    const binding={sessionRef:'final-read',epoch:1,configurationEpoch:1,dimensionEpoch:1,worldRevision:1};
    const world=createChunkWorld({binding,dimension:{sessionEpoch:1,configurationEpoch:1,dimensionRef:'craftbody:world',dimensionTypeRef:'craftbody:type',dimensionTypeId:0,minY:0,worldHeight:16,logicalHeight:16},
      biomeRefs:['craftbody:biome'],blockStateCount:rules.stateCount,blockRules:rules,clock,isCurrent:()=>true,validateRead:()=>{
        if(++validations===2){if(change==='cancel')controller.abort();else clock.advanceTo(100);}return true;
      }});
    const context={...binding,executionGeneration:1,contextRef:'ctx',operationRef:'op',parentContextRef:null,authorizationScope:{botRef:'bot',permissions:['read']},
      clock,signal:controller.signal,deadlineMonoMs:100,operationDeadlineMonoMs:100};
    world.replaceColumn({x:0,z:0,sections:[{nonAirBlockCount:0,blockStates:new Uint32Array(4096),biomes:new Uint32Array(64)}],heightmaps:{type:'compound',value:{}},blockEntities:[],light:{sky:[],block:[]}},1);
    const value=world.readPort.readBlock({x:3,y:1,z:3},context);
    assert.equal(value.reason,'stale');assert.equal(value.value,null);
  }
});
