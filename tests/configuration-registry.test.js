import test from 'node:test';
import assert from 'node:assert/strict';
import { createConfigurationRegistry,synchronizedRegistryIds,configurationRegistryLimits,registryResourceLocation } from '../src/adapters/minecraft/configurationRegistry.js';

/** @typedef {import('../src/adapters/minecraft/protocolLifecycle.js').PacketStamp} PacketStamp */
/** @param {Record<string,any>} [value] */
function nbt(value={}) {return {type:'compound',value};}
/** @param {number} [minY] @param {number} [height] @param {number} [logical] */
function geometry(minY=-64,height=384,logical=height) {return nbt({min_y:{type:'int',value:minY},height:{type:'int',value:height},logical_height:{type:'int',value:logical}});}
/** @param {number} [sessionEpoch] */
function fixture(sessionEpoch=1) {
  const controller=new AbortController();let live=true;let epoch=0;
  const registry=createConfigurationRegistry({sessionEpoch,signal:controller.signal,isCurrent:()=>live});
  const begin=()=>{epoch++;registry.beginConfiguration({configurationEpoch:epoch,initial:epoch===1});};
  /** @param {'configuration'|'play'} [state] @param {Partial<PacketStamp>} [overrides] */
  const stamp=(state='configuration',overrides={})=>Object.freeze({configurationEpoch:epoch,revision:0,incomingState:state,outgoingState:state,isCurrent:()=>live&&!controller.signal.aborted,...overrides});
  /** @param {string} id @param {{key:string,value:any}[]} [entries] */
  const put=(id,entries=[{key:'minecraft:entry',value:nbt()}])=>registry.acceptRegistry({id,entries},stamp());
  const required=()=>{put('minecraft:wolf_variant');put('minecraft:painting_variant');};
  const full=()=>{for(const id of synchronizedRegistryIds)put(id,id==='minecraft:dimension_type'?[{key:'craftbody:tall',value:geometry(-64,512,512)}]:undefined);};
  return {registry,controller,begin,stamp,put,required,full,stop:()=>{live=false;}};
}
/** @param {()=>unknown} action @param {string} code */
function rejected(action,code) {assert.throws(action,error=>/** @type {any} */(error).code===code);}

test('配置初始与首轮缺动态数据不成为游戏基线或ready',()=>{
  const f=fixture();rejected(()=>f.registry.snapshot(f.stamp()),'staleRegistry');f.begin();
  rejected(()=>f.registry.finishConfiguration(f.stamp()),'registryBaselineUnavailable');
  assert.equal(f.registry.inspect().hasBaseline,false);assert.equal(f.registry.inspect().finalized,false);
  assert.equal('synchronization' in f.registry,false);
});

test('全量注册按同表分片顺序确定ordinal，世界名称与维度类型独立',()=>{
  const f=fixture();f.begin();f.full();
  f.put('minecraft:dimension_type',[{key:'craftbody:second',value:geometry(2016,16,15)}]);
  const snapshot=f.registry.finishConfiguration(f.stamp());
  assert.equal(snapshot.coverage.allTablesReceived,true);assert.deepEqual(snapshot.coverage.missingRegistryIds,[]);
  assert.equal(snapshot.tables.length,11);assert.equal(snapshot.source,'received');assert.equal(snapshot.sessionEpoch,1);
  const dimension=f.registry.resolveDimensionGeometry({dimension:1,name:'craftbody:world_a'},f.stamp('play'));
  assert.deepEqual(dimension,{sessionEpoch:1,configurationEpoch:1,dimensionRef:'craftbody:world_a',dimensionTypeRef:'craftbody:second',dimensionTypeId:1,minY:2016,worldHeight:16,logicalHeight:15});
  const custom=f.registry.resolveDimensionGeometry({dimension:0,name:'minecraft:the_nether'},f.stamp('play'));
  assert.equal(custom.dimensionTypeRef,'craftbody:tall');assert.equal(custom.minY,-64);assert.equal(custom.worldHeight,512);
  rejected(()=>f.registry.resolveDimensionGeometry({dimension:2,name:'minecraft:overworld'},f.stamp('play')),'missingDimensionType');
  for(const dimension of [-1,0.5,2147483648])rejected(()=>f.registry.resolveDimensionGeometry({dimension,name:'minecraft:overworld'},f.stamp('play')),'invalidDimensionReference');
});

test('仅无registry_data的后续配置继承旧不可变基线并赋新配置provenance',()=>{
  const f=fixture();f.begin();f.full();const old=f.registry.finishConfiguration(f.stamp());
  const oldStamp=f.stamp('play');f.begin();
  rejected(()=>f.registry.snapshot(oldStamp),'staleRegistry');
  rejected(()=>f.registry.snapshot(f.stamp()),'registryNotFinalized');
  const next=f.registry.finishConfiguration(f.stamp());
  assert.notEqual(next,old);assert.equal(next.tables,old.tables);
  assert.equal(next.configurationEpoch,2);assert.equal(next.sourceConfigurationEpoch,1);assert.equal(next.source,'previousConfiguration');
  f.begin();const third=f.registry.finishConfiguration(f.stamp());
  assert.equal(third.sourceConfigurationEpoch,1);assert.equal(third.configurationEpoch,3);
});

test('部分新注册重建remote，未到达表不继承旧表，包括空分片',()=>{
  const f=fixture();f.begin();f.full();f.registry.finishConfiguration(f.stamp());f.begin();f.required();
  const next=f.registry.finishConfiguration(f.stamp());
  assert.equal(next.coverage.allTablesReceived,false);assert.ok(next.coverage.missingRegistryIds.includes('minecraft:dimension_type'));
  assert.equal(next.tables.length,2);assert.equal(next.sourceConfigurationEpoch,2);
  rejected(()=>f.registry.resolveDimensionGeometry({dimension:0,name:'minecraft:overworld'},f.stamp('play')),'missingDimensionType');
  f.begin();f.put('minecraft:chat_type',[]);
  rejected(()=>f.registry.finishConfiguration(f.stamp()),'requiredRegistryEmpty');
  assert.equal(f.registry.inspect().finalized,false);
});

test('wolf和painting必须非空，其他空表不假造条目',()=>{
  const f=fixture();f.begin();f.put('minecraft:wolf_variant');
  rejected(()=>f.registry.finishConfiguration(f.stamp()),'requiredRegistryEmpty');
  f.put('minecraft:painting_variant',[]);rejected(()=>f.registry.finishConfiguration(f.stamp()),'requiredRegistryEmpty');
  f.put('minecraft:painting_variant');f.put('minecraft:dimension_type',[]);
  const snapshot=f.registry.finishConfiguration(f.stamp());
  assert.deepEqual(snapshot.tables.find(table=>table.id==='minecraft:dimension_type')?.entries,[]);
  rejected(()=>f.registry.resolveDimensionGeometry({dimension:0,name:'minecraft:overworld'},f.stamp('play')),'missingDimensionType');
});

test('省略NBT不从旧key补齐，混合错误包原子拒绝',()=>{
  const f=fixture();f.begin();f.full();f.registry.finishConfiguration(f.stamp());f.begin();
  const before=f.registry.inspect();
  rejected(()=>f.put('minecraft:dimension_type',[{key:'craftbody:valid',value:geometry()},{key:'craftbody:tall',value:undefined}]),'missingRegistryValue');
  assert.equal(f.registry.inspect().entryCount,before.entryCount);
  rejected(()=>f.registry.finishConfiguration(f.stamp()),'missingRegistryValue');
  rejected(()=>f.put('minecraft:chat_type',[]),'missingRegistryValue');
  f.begin();f.required();
  f.put('minecraft:dimension_type',[{key:'craftbody:tall',value:geometry()}]);
  assert.equal(f.registry.finishConfiguration(f.stamp()).tables.find(table=>table.id==='minecraft:dimension_type')?.entries.length,1);
});

test('重复entry按规范资源位置判定，重复registry包作为追加分片',()=>{
  const f=fixture();f.begin();
  f.put('minecraft:chat_type',[{key:'entry',value:nbt()}]);
  const before=f.registry.inspect();
  rejected(()=>f.put('minecraft:chat_type',[{key:'minecraft:entry',value:nbt()}]),'duplicateRegistryEntry');
  rejected(()=>f.put('minecraft:chat_type',[{key:'x',value:nbt()},{key:':x',value:nbt()}]),'duplicateRegistryEntry');
  assert.equal(f.registry.inspect().entryCount,before.entryCount);
  rejected(()=>f.registry.finishConfiguration(f.stamp()),'duplicateRegistryEntry');
  f.begin();f.put('minecraft:chat_type',[{key:'entry',value:nbt()}]);
  f.put('minecraft:chat_type',[{key:'second',value:nbt()}]);f.required();
  assert.deepEqual(f.registry.finishConfiguration(f.stamp()).tables.find(table=>table.id==='minecraft:chat_type')?.entries.map(entry=>entry.key),['minecraft:entry','minecraft:second']);
});

test('注册输入与封存输出全树隔离，long和特殊名称保真',()=>{
  const f=fixture();f.begin();f.required();
  const value=nbt({long:{type:'long',value:9007199254740993n}});
  Object.defineProperty(value.value,'__proto__',{value:{type:'byteArray',value:[-1,127]},enumerable:true});
  const entries=[{key:'craftbody:damage',value}];f.put('minecraft:damage_type',entries);
  value.value.long.value=0n;entries[0].key='craftbody:changed';
  const snapshot=f.registry.finishConfiguration(f.stamp());const entry=snapshot.tables.find(table=>table.id==='minecraft:damage_type')?.entries[0];
  assert.equal(entry?.key,'craftbody:damage');assert.equal(entry?.value.value.long.value,9007199254740993n);
  assert.deepEqual(entry?.value.value.__proto__.value,[-1,127]);
  assert.ok(Object.isFrozen(snapshot.tables));assert.ok(Object.isFrozen(entry?.value.value));
  assert.equal(f.registry.finishConfiguration(f.stamp()),snapshot);
  rejected(()=>f.put('minecraft:chat_type'),'registryFinalized');
});

test('维度几何同时检查codec范围、16对齐与关系，不采用主世界常量',()=>{
  const good=[[-2032,4064,4064],[2016,16,15],[-2032,16,0],[-64,512,512]];
  for(const [minY,height,logical] of good) {
    const f=fixture();f.begin();f.required();f.put('minecraft:dimension_type',[{key:'craftbody:type',value:geometry(minY,height,logical)}]);f.registry.finishConfiguration(f.stamp());
    const result=f.registry.resolveDimensionGeometry({dimension:0,name:'craftbody:world'},f.stamp('play'));
    assert.equal(result.minY,minY);assert.equal(result.worldHeight,height);assert.equal(result.logicalHeight,logical);
  }
  for(const [minY,height,logical] of [[-2048,16,16],[-2031,16,16],[0,17,17],[2016,32,32],[0,16,17],[0,16,-1],[-2032,4080,4080]]) {
    const f=fixture();f.begin();const before=f.registry.inspect();
    rejected(()=>f.put('minecraft:dimension_type',[{key:'craftbody:type',value:geometry(minY,height,logical)}]),'invalidDimensionGeometry');
    assert.equal(f.registry.inspect().entryCount,before.entryCount);
    assert.equal(f.registry.inspect().failureCode,'invalidDimensionGeometry');
  }
});

test('维度Codec.INT沿Java Number.intValue处理long及float/double，原始NBT不改',()=>{
  const f=fixture();f.begin();f.required();
  const raw=nbt({min_y:{type:'float',value:-64.5},height:{type:'long',value:(1n<<32n)+384n},logical_height:{type:'double',value:NaN}});
  f.put('minecraft:dimension_type',[{key:'craftbody:type',value:raw}]);const snapshot=f.registry.finishConfiguration(f.stamp());
  const result=f.registry.resolveDimensionGeometry({dimension:0,name:'craftbody:world'},f.stamp('play'));
  assert.equal(result.minY,-64);assert.equal(result.worldHeight,384);assert.equal(result.logicalHeight,0);
  assert.equal(snapshot.tables.find(table=>table.id==='minecraft:dimension_type')?.entries[0].value.value.height.value,(1n<<32n)+384n);
  const bad=fixture();bad.begin();
  rejected(()=>bad.put('minecraft:dimension_type',[{key:'craftbody:type',value:nbt({min_y:{type:'string',value:'0'},height:{type:'int',value:16},logical_height:{type:'int',value:0}})}]),'invalidDimensionGeometry');
});

test('资源位置遵循默认namespace、区分大小写和路径字符',()=>{
  for(const [source,target] of [['stone','minecraft:stone'],[':stone','minecraft:stone'],['custom:world/a.b-c_d','custom:world/a.b-c_d'],['','minecraft:']])assert.equal(registryResourceLocation(source),target);
  for(const source of ['Minecraft:stone','minecraft:Stone','a:b:c','a b','💧',' a','a:世界'])assert.throws(()=>registryResourceLocation(source));
});

test('旧配置、错误阶段、取消与dispose阻断数据，两个连接隔离',()=>{
  const a=fixture(1),b=fixture(2);a.begin();b.begin();a.full();b.required();
  const old=a.stamp();a.registry.finishConfiguration(old);a.begin();
  rejected(()=>a.registry.acceptRegistry({id:'minecraft:chat_type',entries:[]},old),'staleRegistry');
  rejected(()=>a.registry.acceptRegistry({id:'minecraft:chat_type',entries:[]},a.stamp('play')),'staleRegistry');
  a.controller.abort();rejected(()=>a.registry.finishConfiguration(a.stamp()),'staleRegistry');assert.equal(a.registry.dispose(),true);assert.equal(a.registry.dispose(),true);
  assert.equal(a.registry.inspect().hasBaseline,false);
  const current=b.registry.finishConfiguration(b.stamp());assert.equal(current.sessionEpoch,2);assert.equal(b.registry.inspect().disposed,false);
  b.stop();rejected(()=>b.registry.snapshot(b.stamp('play')),'staleRegistry');
});

test('资格回调重入或thenable不能把旧复制结果写到新配置',()=>{
  const f=fixture();f.begin();let switched=false;const old=f.stamp();
  const reentrant=f.stamp('configuration',{isCurrent:()=>{if(!switched){switched=true;f.begin();}return true;}});
  rejected(()=>f.registry.acceptRegistry({id:'minecraft:chat_type',entries:[]},reentrant),'staleRegistry');
  assert.equal(f.registry.inspect().configurationEpoch,2);assert.equal(f.registry.inspect().received,false);
  rejected(()=>f.registry.finishConfiguration(old),'staleRegistry');
  rejected(()=>f.registry.acceptRegistry({id:'minecraft:chat_type',entries:[]},f.stamp('configuration',{isCurrent:/** @type {any} */(()=>Promise.resolve(true))})),'staleRegistry');
  assert.equal(f.registry.inspect().received,false);
  const asyncCurrent=createConfigurationRegistry({sessionEpoch:1,signal:new AbortController().signal,isCurrent:/** @type {any} */(()=>Promise.resolve(true))});
  rejected(()=>asyncCurrent.beginConfiguration({configurationEpoch:1,initial:true}),'staleRegistry');
});

test('配置序号、非法数据、getter与Proxy拒绝且不执行访问器',()=>{
  const f=fixture();let calls=0;
  rejected(()=>f.registry.beginConfiguration({configurationEpoch:2,initial:true}),'invalidConfigurationEpoch');f.begin();
  rejected(()=>f.registry.beginConfiguration({configurationEpoch:1,initial:false}),'invalidConfigurationEpoch');
  const getter=Object.defineProperty({},'id',{get(){calls++;return 'minecraft:chat_type';}});
  const proxy=new Proxy({id:'minecraft:chat_type',entries:[]},{ownKeys(){calls++;return [];}});
  for(const data of [getter,proxy,{id:'minecraft:unknown',entries:[]},{id:'minecraft:chat_type',entries:[,]}]) {
    const target=fixture();target.begin();assert.throws(()=>target.registry.acceptRegistry(data,target.stamp()));
    assert.equal(target.registry.inspect().entryCount,0);assert.notEqual(target.registry.inspect().failureCode,null);
  }
  assert.equal(calls,0);assert.equal(f.registry.inspect().received,false);
});

test('配置总文本与条目预算拒绝整包，不截断或改写已收数据',()=>{
  const f=fixture();f.begin();const entries=Array.from({length:configurationRegistryLimits.maxEntries+1},()=>({key:'x',value:nbt()}));
  rejected(()=>f.put('minecraft:chat_type',entries),'invalidRegistryData');
  f.begin();
  const value=nbt({x:{type:'string',value:'x'.repeat(2096000)}});
  for(let i=0;i<8;i++)f.put('minecraft:chat_type',[{key:'craftbody:e'+i,value}]);
  const before=f.registry.inspect();
  rejected(()=>f.put('minecraft:chat_type',[{key:'craftbody:overflow',value}]),'registryBudgetExceeded');
  assert.equal(f.registry.inspect().entryCount,before.entryCount);
  assert.equal(f.registry.inspect().failureCode,'registryBudgetExceeded');
  rejected(()=>f.registry.finishConfiguration(f.stamp()),'registryBudgetExceeded');
});

test('复制末尾和封存末尾回调重入不发布旧结果，也不把失败锁进新配置',()=>{
  const f=fixture();f.begin();let checks=0;
  const stamp=f.stamp('configuration',{isCurrent:()=>{checks++;if(checks===3)f.begin();return true;}});
  rejected(()=>f.registry.acceptRegistry({id:'minecraft:chat_type',entries:[{key:'craftbody:late',value:nbt()}]},stamp),'staleRegistry');
  assert.equal(f.registry.inspect().configurationEpoch,2);assert.equal(f.registry.inspect().entryCount,0);assert.equal(f.registry.inspect().failureCode,null);
  const g=fixture();g.begin();g.full();let finalChecks=0;
  const finalStamp=g.stamp('configuration',{isCurrent:()=>{finalChecks++;if(finalChecks===2)g.begin();return true;}});
  rejected(()=>g.registry.finishConfiguration(finalStamp),'staleRegistry');
  assert.equal(g.registry.inspect().configurationEpoch,2);assert.equal(g.registry.inspect().hasBaseline,false);assert.equal(g.registry.inspect().finalized,false);
});

test('配置总节点预算独立于文本预算，拒绝后不允许封存部分注册',()=>{
  const f=fixture();f.begin();const value=nbt({x:{type:'intArray',value:Array(100000).fill(1)}});
  for(let i=0;i<10;i++)f.put('minecraft:chat_type',[{key:'craftbody:n'+i,value}]);
  const before=f.registry.inspect();
  rejected(()=>f.put('minecraft:chat_type',[{key:'craftbody:overflow',value}]),'registryBudgetExceeded');
  assert.equal(f.registry.inspect().entryCount,before.entryCount);assert.equal(f.registry.inspect().nodeCount,before.nodeCount);
  rejected(()=>f.registry.finishConfiguration(f.stamp()),'registryBudgetExceeded');
});

test('重复key在同一包内也会锁定失败，不能由重复registry名称检查掩盖',()=>{
  const f=fixture();f.begin();
  rejected(()=>f.put('minecraft:chat_type',[{key:'x',value:nbt()},{key:':x',value:nbt()}]),'duplicateRegistryEntry');
  assert.equal(f.registry.inspect().entryCount,0);
  rejected(()=>f.registry.finishConfiguration(f.stamp()),'duplicateRegistryEntry');
});

test('捕获者修改首个错误对象不能改写本轮失败状态与后续错误',()=>{
  const f=fixture();f.begin();f.full();f.registry.finishConfiguration(f.stamp());f.begin();
  /** @type {any} */let first=null;
  try{f.put('minecraft:chat_type',[{key:'craftbody:x',value:undefined}]);}catch(error){first=error;}
  assert.ok(first);first.code='forged';first.message='changed';
  assert.equal(f.registry.inspect().failureCode,'missingRegistryValue');
  rejected(()=>f.registry.finishConfiguration(f.stamp()),'missingRegistryValue');
});
