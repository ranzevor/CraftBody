import test from 'node:test';
import assert from 'node:assert/strict';
import { createChunkWorld } from '../src/world/chunkWorld.js';
import { WorldStateError } from '../src/contracts/world-state.js';
import { FakeClock } from './helpers/fakeClock.js';
/** @typedef {import('../src/contracts/kernel.js').ActionContext} Context */
/** @typedef {import('../src/contracts/world-state.js').WorldColumnInput} Column */
/** @param {{maxColumns?:number,maxBytes?:number,sessionRef?:string,onValidate?:()=>void}} [options] */
function fixture(options={}) {
  const clock=new FakeClock(),issued=new WeakSet();
  let active=true,executionGeneration=1;
  const binding={sessionRef:options.sessionRef??'same-ref',epoch:1,configurationEpoch:1,dimensionEpoch:1,worldRevision:1};
  const dimension={sessionEpoch:1,configurationEpoch:1,dimensionRef:'craftbody:world',dimensionTypeRef:'craftbody:type',dimensionTypeId:0,minY:-16,worldHeight:32,logicalHeight:32};
  const world=createChunkWorld({binding,dimension,biomeRefs:Array.from({length:130},(_,id)=>'craftbody:biome_'+id),blockStateCount:26684,clock,
    isCurrent:()=>active,validateRead:ctx=>{options.onValidate?.();return issued.has(ctx)&&ctx.executionGeneration===executionGeneration;},maxColumns:options.maxColumns,maxBytes:options.maxBytes});
  /** @param {Partial<Context>} [change] */
  function issue(change={}) {
    const controller=new AbortController();
    const context=Object.freeze({...binding,executionGeneration,contextRef:'ctx',operationRef:'operation',parentContextRef:null,
      authorizationScope:{botRef:'bot',permissions:['read']},signal:controller.signal,clock,deadlineMonoMs:100,operationDeadlineMonoMs:100,...change});
    issued.add(context);return {context,controller};
  }
  return {world,clock,issue,dimension,invalidate:()=>{active=false;},advanceExecution:()=>{executionGeneration++;}};
}
/** @param {number} [x] @param {number} [z] @returns {Column} */
function column(x=-1,z=-2) {
  const position={x:x*16+15,y:-16,z:z*16+15};
  return {x,z,sections:Array.from({length:2},()=>({nonAirBlockCount:4096,blockStates:new Uint32Array(4096).fill(1),biomes:new Uint32Array(64).fill(129)})),
    heightmaps:{type:'compound',value:{}},blockEntities:[{position,typeId:1,nbt:{type:'compound',value:{name:{type:'string',value:'箱子'}}}}],light:{sky:[],block:[]}};
}
/** @param {string} code */
function error(code){return /** @param {unknown} value */value=>value instanceof WorldStateError&&value.code===code;}
const target=Object.freeze({x:-1,y:-16,z:-17});

test('列的方块修订过滤光照与原值回包，锁存同包改回和重新加载',()=>{
  const {world}=fixture(),read=()=>world.readPort.blockColumnRevision(-1,-2);
  assert.equal(read(),null);
  world.replaceColumn(column(),1);
  const initial=read();assert.ok(initial);
  world.updateLight(-1,-2,{sky:[{sectionIndex:1,data:null}],block:[]},2);
  world.replaceColumn(column(1,1),3);
  world.changeBlocks([{position:target,stateId:1}],4);
  assert.equal(read(),initial);
  world.changeBlocks([{position:target,stateId:7},{position:target,stateId:1}],5);
  const changed=read();assert.notEqual(changed,initial);
  world.unloadColumn(-1,-2,6);assert.equal(read(),null);
  world.replaceColumn(column(),7);assert.notEqual(read(),changed);
  world.dispose();assert.throws(read,error('staleWorld'));
});

test('区段捕获有界且只复制读取页，区块和光照增量不改变既有捕获',()=>{
  const f=fixture();f.world.replaceColumn(column(),1);
  const capture=f.world.captureSections?.({x:-1,y:-16,z:-17},2);assert.ok(capture);
  assert.equal(capture.sections.length,2);
  const original=capture.read(0);assert.ok(Object.isFrozen(original.blockStates));assert.equal(original.blockStates.length,4096);
  f.world.changeBlocks([{position:target,stateId:7}],2);
  f.world.updateLight(-1,-2,{sky:[{sectionIndex:1,data:null}],block:[]},3);
  const changed=f.world.captureSections?.({x:-1,y:-16,z:-17},2);assert.ok(changed);
  assert.equal(capture.read(0).blockStates[255],1);
  assert.equal(changed.read(0).blockStates[255],7);
  assert.ok(changed.read(0).skyLight?.every(value=>value===0));
  assert.notEqual(changed.sections[0].revision,capture.sections[0].revision);
  assert.equal(changed.sections[1].revision,capture.sections[1].revision);
  assert.throws(()=>f.world.captureSections?.({x:0,y:0,z:0},513),error('invalidWorldInput'));
  f.invalidate();assert.throws(()=>capture.read(0),error('staleWorld'));f.world.dispose();
});

test('生物群系页保持原始索引，整列替换使旧捕获与当前修订分离',()=>{
  const f=fixture(),input=column();
  input.sections[0].biomes[27]=5;
  f.world.replaceColumn(input,1);
  const before=f.world.captureSections?.(target,2);assert.ok(before);
  assert.equal(before.read(0).biomeIds?.[27],5);
  assert.ok(Object.isFrozen(before.read(0).biomeIds));
  input.sections[0].biomes[27]=6;
  f.world.replaceColumn(input,2);
  const after=f.world.captureSections?.(target,2);assert.ok(after);
  assert.equal(before.read(0).biomeIds?.[27],5);
  assert.equal(after.read(0).biomeIds?.[27],6);
  assert.notEqual(before.sections[0].revision,after.sections[0].revision);
  f.world.dispose();
});

test('生物群系批量更新原子发布，保留方块、光照、实体及存储容量',()=>{
  const f=fixture(),{context}=f.issue();f.world.replaceColumn(column(),1);
  f.world.updateLight(-1,-2,{sky:[{sectionIndex:1,data:null}],block:[]},2);
  const before=f.world.captureSections?.(target,2);assert.ok(before);
  const stored=f.world.snapshot().storedBytes;
  const biomes=[new Uint32Array(64).fill(5),new Uint32Array(64).fill(6)];
  const result=f.world.updateBiomes([{x:-1,z:-2,biomes},{x:5,z:5,biomes}],3);
  assert.deepEqual(result,{sequence:3,accepted:false,reason:'unloaded',revision:3,appliedCount:1,unloadedCount:1});
  assert.equal(before.read(0).biomeIds?.[0],129);
  const after=f.world.captureSections?.(target,2);assert.ok(after);
  assert.equal(after.read(0).biomeIds?.[0],5);assert.notEqual(after.sections[0].revision,before.sections[0].revision);
  const observed=f.world.readPort.readBlock(target,context).value;assert.ok(observed);
  assert.equal(observed.stateId,1);assert.equal(observed.skyLight,0);assert.equal(observed.biomeRef,'craftbody:biome_5');
  assert.equal(observed.blockEntityInput?.typeId,1);assert.equal(f.world.snapshot().storedBytes,stored);
  biomes[0].fill(9);assert.equal(f.world.readPort.readBlock(target,context).value?.biomeId,5);
  const unchanged=f.world.snapshot();
  assert.throws(()=>f.world.updateBiomes([{x:-1,z:-2,biomes},{x:5,z:5,biomes:[new Uint32Array(64),new Uint32Array(64).fill(130)]}],4),error('unknownWorldRegistryId'));
  assert.deepEqual(f.world.snapshot(),unchanged);assert.equal(f.world.readPort.readBlock(target,context).value?.biomeId,5);
  f.world.dispose();
});

test('可见区段之外的生物群系邻区独立捕获，邻区更新保留旧页和可见网格修订',()=>{
  const f=fixture();f.world.replaceColumn(column(0,0),1);f.world.replaceColumn(column(1,0),2);
  const before=f.world.captureSections?.({x:8,y:-8,z:8},1);assert.ok(before?.biomes);
  assert.equal(before.sections.length,1);assert.equal(before.biomes.sections.length,4);
  const index=before.biomes.sections.findIndex(section=>section.x===1&&section.y===-1&&section.z===0);
  assert.ok(index>=0);assert.equal(before.biomes.read(index).biomeIds[0],129);
  f.world.updateBiomes([{x:1,z:0,biomes:[new Uint32Array(64).fill(5),new Uint32Array(64).fill(6)]}],3);
  const after=f.world.captureSections?.({x:8,y:-8,z:8},1);assert.ok(after?.biomes);
  const changed=after.biomes.sections.findIndex(section=>section.x===1&&section.y===-1&&section.z===0);
  assert.equal(after.biomes.read(changed).biomeIds[0],5);
  assert.equal(before.biomes.read(index).biomeIds[0],129);
  assert.notEqual(before.biomes.sections[index].revision,after.biomes.sections[changed].revision);
  assert.equal(before.sections[0].revision,after.sections[0].revision);
  f.world.dispose();
});

test('区块负坐标、biome索引、未知光照与上下界；读取值不可修改或伪造上下文',()=>{
  const f=fixture(),{context}=f.issue();
  assert.equal(f.world.readPort.readBlock(target,context).reason,'unloaded');
  f.world.replaceColumn(column(),1);
  const observed=f.world.readPort.readBlock(target,context);assert.ok(observed.value);
  assert.equal(observed.value.stateId,1);assert.equal(observed.value.biomeRef,'craftbody:biome_129');
  assert.equal(observed.value.skyLight,null);assert.equal(observed.value.blockLight,null);assert.equal(observed.value.blockEntityInputCoverage,'received');
  assert.equal(observed.value.blockEntityInput?.nbt?.value.name.value,'箱子');
  assert.throws(()=>{/** @type {any} */(observed.value).stateId=5;},TypeError);
  assert.throws(()=>{/** @type {any} */(observed.value).blockEntityInput.nbt.value.name.value='其他';},TypeError);
  assert.equal(f.world.readPort.readBlock({...target,y:16},context).reason,'outOfBounds');
  assert.equal(f.world.readPort.readBlock({...target,y:-17},context).reason,'outOfBounds');
  assert.equal(f.world.readPort.readBlock({...target,x:0},context).reason,'unloaded');
  assert.equal(f.world.readPort.readBlock(target,{...context}).reason,'stale');
  assert.equal(/** @type {any} */(observed.coverage).blockRulesKnown,false);
});

test('提交时复制状态、biome、光照及NBT；外部变更不污染会话',()=>{
  const f=fixture(),{context}=f.issue(),input=column(),sky=new Uint8Array(2048).fill(0x91);
  f.world.replaceColumn({...input,light:{sky:[{sectionIndex:1,data:sky}],block:[{sectionIndex:1,data:null}]}},1);
  input.sections[0].blockStates.fill(3);input.sections[0].biomes.fill(1);sky.fill(0);
  /** @type {any} */(input.blockEntities[0]).nbt.value.name.value='改变';
  const value=f.world.readPort.readBlock(target,context).value;assert.ok(value);
  assert.equal(value.stateId,1);assert.equal(value.biomeId,129);assert.equal(value.skyLight,9);assert.equal(value.blockLight,0);
  assert.equal(value.blockEntityInput?.nbt?.value.name.value,'箱子');
  const first=f.world.snapshot().storedBytes;
  f.world.updateLight(-1,-2,{sky:[{sectionIndex:1,data:new Uint8Array(2048).fill(0xf2)}],block:[]},2);
  assert.equal(f.world.snapshot().storedBytes,first);
  assert.equal(f.world.readPort.readBlock(target,context).value?.skyLight,15);
  f.world.updateLight(-1,-2,{sky:[{sectionIndex:1,data:null}],block:[]},3);
  assert.equal(f.world.snapshot().storedBytes,first-2048);
});

test('一批变化只提交已加载位置的最终差异，原回执仍逐条计数',()=>{
  const f=fixture(),{context}=f.issue();f.world.replaceColumn(column(),1);
  const other={...target,y:0},unloaded={...target,x:32};
  /** @type {(readonly import('../src/contracts/world-state.js').WorldBlockChange[])[]} */const received=[];
  const result=f.world.changeBlocks([
    {position:target,stateId:1},{position:target,stateId:2},{position:other,stateId:4},
    {position:unloaded,stateId:2},{position:target,stateId:1},{position:other,stateId:7},{position:other,stateId:7}
  ],2,changes=>{
    assert.equal(f.world.readPort.readBlock(other,context).value?.stateId,7);
    received.push(changes);
  });
  assert.deepEqual(result,{sequence:2,accepted:false,reason:'unloaded',revision:2,appliedCount:6,unloadedCount:1});
  assert.deepEqual(received,[[{position:other,stateId:7}]]);
  const [batch]=received;
  assert.ok(Object.isFrozen(batch)&&Object.isFrozen(batch[0])&&Object.isFrozen(batch[0].position));
  assert.notEqual(batch[0].position,other);
  assert.equal(f.world.readPort.readBlock(target,context).value?.stateId,1);
  assert.equal(f.world.readPort.readBlock(target,context).value?.blockEntityInputCoverage,'invalidated');
  f.world.changeBlocks([{position:other,stateId:7},{position:unloaded,stateId:8}],3,()=>assert.fail());
  assert.throws(()=>f.world.changeBlocks([{position:other,stateId:8},{position:target,stateId:26684}],4,
    ()=>assert.fail()),error('invalidWorldInput'));
  assert.equal(f.world.readPort.readBlock(other,context).value?.stateId,7);
});

test('部分批量变化分别报告应用与未加载数量；改变方块撤销原实体依据',()=>{
  const f=fixture(),{context}=f.issue();f.world.replaceColumn(column(),1);
  const result=f.world.changeBlocks([{position:target,stateId:2},{position:{...target,x:32},stateId:3}],2);
  assert.deepEqual(result,{sequence:2,accepted:false,reason:'unloaded',revision:2,appliedCount:1,unloadedCount:1});
  const value=f.world.readPort.readBlock(target,context).value;assert.ok(value);
  assert.equal(value.stateId,2);assert.equal(value.blockEntityInputCoverage,'invalidated');assert.equal(value.blockEntityInput,null);
  assert.equal(f.world.readPort.readBlock({...target,x:32},context).reason,'unloaded');
  const prior=f.world.snapshot();
  assert.throws(()=>f.world.changeBlocks([{position:target,stateId:1},{position:{...target,y:16},stateId:3}],3),error('outOfBoundsWorldInput'));
  assert.deepEqual(f.world.snapshot(),prior);assert.equal(f.world.readPort.readBlock(target,context).value?.stateId,2);
  assert.throws(()=>f.world.changeBlocks([{position:target,stateId:26684}],3),error('invalidWorldInput'));
});

test('空方块实体更新保持已收到载荷；重复更新和卸载准确释放容量',()=>{
  const f=fixture(),{context}=f.issue();f.world.replaceColumn(column(),1);const start=f.world.snapshot().storedBytes;
  f.world.updateBlockEntity({position:target,typeId:1,nbt:null},2);assert.equal(f.world.snapshot().storedBytes,start);
  assert.equal(f.world.readPort.readBlock(target,context).value?.blockEntityInput?.nbt?.value.name.value,'箱子');
  for(let sequence=3;sequence<8;sequence++)f.world.updateBlockEntity({position:target,typeId:1,nbt:{type:'compound',value:{name:{type:'string',value:'箱子'}}}},sequence);
  assert.equal(f.world.snapshot().storedBytes,start);
  f.world.unloadColumn(-1,-2,8);assert.equal(f.world.snapshot().storedBytes,0);assert.equal(f.world.snapshot().columnCount,0);
  assert.equal(f.world.readPort.readBlock(target,context).reason,'unloaded');
  assert.equal(f.world.updateLight(-1,-2,{sky:[],block:[]},9).reason,'unloaded');
  assert.equal(f.world.updateBlockEntity({position:target,typeId:1,nbt:null},10).reason,'unloaded');
  f.world.replaceColumn(column(),11);assert.equal(f.world.snapshot().storedBytes,start);
  assert.throws(()=>f.world.unloadColumn(-1,-2,10),error('staleWorldInput'));
});

test('容量、损坏输入及重复区块实体失败保持此前完整区块',()=>{
  const f=fixture({maxColumns:1}),{context}=f.issue();f.world.replaceColumn(column(),1);const prior=f.world.snapshot();
  assert.throws(()=>f.world.replaceColumn(column(0,0),2),error('worldStorageLimit'));assert.deepEqual(f.world.snapshot(),prior);
  const bad=column();bad.sections[1].biomes[0]=130;
  assert.throws(()=>f.world.replaceColumn(bad,2),error('unknownWorldRegistryId'));assert.deepEqual(f.world.snapshot(),prior);
  const duplicate=column();const entities=[...duplicate.blockEntities,...duplicate.blockEntities];
  assert.throws(()=>f.world.replaceColumn({...duplicate,blockEntities:entities},2),error('invalidWorldBlockEntity'));
  assert.equal(f.world.readPort.readBlock(target,context).value?.stateId,1);
  const limited=fixture({maxBytes:prior.storedBytes});limited.world.replaceColumn(column(),1);
  assert.throws(()=>limited.world.updateLight(-1,-2,{sky:[{sectionIndex:1,data:new Uint8Array(2048)}],block:[]},2),error('worldStorageLimit'));
  assert.equal(limited.world.snapshot().storedBytes,prior.storedBytes);
});

test('取消、期限、执行代次、连接重建及验证回调期间到期均拒绝旧读取',()=>{
  const f=fixture();f.world.replaceColumn(column(),1);const issued=f.issue();
  issued.controller.abort();assert.equal(f.world.readPort.readBlock(target,issued.context).reason,'stale');
  const current=f.issue();f.advanceExecution();assert.equal(f.world.readPort.readBlock(target,current.context).reason,'stale');
  const next=f.issue();f.clock.advanceTo(100);assert.equal(f.world.readPort.readBlock(target,next.context).reason,'stale');
  f.invalidate();assert.throws(()=>f.world.replaceColumn(column(),2),error('staleWorld'));assert.equal(f.world.readPort.readBlock(target,next.context).reason,'stale');
  const during=fixture({onValidate:()=>during.clock.advanceTo(100)});during.world.replaceColumn(column(),1);
  assert.equal(during.world.readPort.readBlock(target,during.issue().context).reason,'stale');
  const a=fixture(),b=fixture();a.world.replaceColumn(column(),1);
  assert.equal(b.world.readPort.readBlock(target,b.issue().context).reason,'unloaded');
  a.world.dispose();a.world.dispose();assert.equal(a.world.readPort.readBlock(target,a.issue().context).reason,'stale');
});

test('读取索引在x、z、y及4格biome边界上独立计算',()=>{
  const f=fixture(),{context}=f.issue(),raw=column();
  raw.sections[0].blockStates[1*256+2*16+3]=4;raw.sections[0].biomes[1*16+2*4+3]=5;
  f.world.replaceColumn(raw,1);
  assert.equal(f.world.readPort.readBlock({x:-13,y:-15,z:-30},context).value?.stateId,4);
  assert.equal(f.world.readPort.readBlock({x:-4,y:-12,z:-24},context).value?.biomeId,5);
});
