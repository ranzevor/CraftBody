import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createServerTagState } from '../src/adapters/minecraft/serverTags.js';
import { minecraftBuiltInRegistryCatalog } from '../src/adapters/minecraft/builtInRegistryData.js';
import { ServerTagError } from '../src/contracts/server-tags.js';
import { FakeClock } from './helpers/fakeClock.js';

const reference=JSON.parse(readFileSync(new URL('./fixtures/server-tags-java-1.21.1.json',import.meta.url),'utf8'));
/** @param {Record<string,number[]>} rows @param {string} [registryRef] */
function packet(rows,registryRef='minecraft:fluid'){return {tags:[{tagType:registryRef,tags:Object.entries(rows).map(([tagName,entries])=>({tagName,entries}))}]};}
/** @param {Partial<import('../src/adapters/minecraft/serverTags.js').TagLimits>} [limits] @param {string} [sessionRef] */
function fixture(limits={},sessionRef='tags-a'){
  const clock=new FakeClock(),controller=new AbortController();let epoch=0,valid=true,readValid=true;
  /** @type {import('../src/contracts/kernel.js').ActionContext} */let context;
  /** @type {(()=>void)|null} */let currentHook=null;
  const service=createServerTagState({sessionRef,sessionEpoch:1,clock,signal:controller.signal,catalog:minecraftBuiltInRegistryCatalog,limits,
    isCurrent:()=>{currentHook?.();return valid;},validateRead:input=>input===context&&readValid&&clock.nowMonoMs()<input.deadlineMonoMs});
  function begin(){
    epoch++;context={sessionRef,epoch:1,dimensionEpoch:epoch,executionGeneration:epoch,contextRef:'tag-read',operationRef:'read',parentContextRef:null,
      clock,signal:new AbortController().signal,authorizationScope:{botRef:'tags',permissions:['read']},deadlineMonoMs:10000,operationDeadlineMonoMs:10000};
    service.beginConfiguration({configurationEpoch:epoch,initial:epoch===1});
  }
  /** @param {'configuration'|'play'} [state] */
  function stamp(state='play'){const captured=epoch;return {configurationEpoch:epoch,revision:epoch,incomingState:state,outgoingState:state,isCurrent:()=>valid&&captured===epoch};}
  /** @param {'received'|'previousConfiguration'} [source] @param {string[]} [entries] */
  function registry(source='received',entries=['minecraft:empty','minecraft:flowing_water','minecraft:water','minecraft:flowing_lava','minecraft:lava']){
    return {sessionEpoch:1,configurationEpoch:epoch,sourceConfigurationEpoch:source==='received'?epoch:1,source,stateRevision:epoch,
      tables:[{id:'minecraft:worldgen/biome',entries:entries.map(key=>({key,value:{type:/** @type {const} */('compound'),value:{}}}))}],
      coverage:{allTablesReceived:false,missingRegistryIds:[]}};
  }
  /** @param {string} [tagRef] @param {string} [registryRef] */
  function read(tagRef='minecraft:water',registryRef='minecraft:fluid'){return service.read({registryRef,tagRef},context);}
  /** @param {()=>void} hook */function setCurrentHook(hook){currentHook=hook;}
  begin();
  return {setCurrentHook,clock,controller,service,stamp,begin,registry,read,get context(){return context;},
    invalidate:()=>{valid=false;},invalidateRead:()=>{readValid=false;}};
}
test('固定目录包含78内置注册表和5825资源，方块序号与状态序号分开',()=>{
  assert.equal(minecraftBuiltInRegistryCatalog.registryRefs.length,78);
  assert.equal(minecraftBuiltInRegistryCatalog.registryRefs.reduce((sum,ref)=>sum+(minecraftBuiltInRegistryCatalog.entriesByRegistry(ref)?.length??0),0),5825);
  const fluids=minecraftBuiltInRegistryCatalog.entriesByRegistry('minecraft:fluid');assert.deepEqual(fluids,['minecraft:empty','minecraft:flowing_water','minecraft:water','minecraft:flowing_lava','minecraft:lava']);
  const blocks=minecraftBuiltInRegistryCatalog.entriesByRegistry('minecraft:block');assert.ok(blocks);assert.ok(blocks.length<26684);
  assert.ok(Object.isFrozen(fluids));assert.equal(minecraftBuiltInRegistryCatalog.entriesByRegistry('craftbody:unknown'),null);
});
test('首次没有标签来源时内置关系保持未知，显式空Collector产生已知空成员',()=>{
  const f=fixture();assert.equal(f.read().reason,'uninitialized');f.service.finishConfiguration(f.registry(),f.stamp('configuration'));
  assert.equal(f.read().reason,'uninitialized');assert.deepEqual(f.read('minecraft:water','minecraft:worldgen/biome').value?.memberIds,[]);
  f.service.acceptPacket({tags:[]},f.stamp());assert.deepEqual(f.read().value?.memberIds,[]);
  assert.deepEqual(f.read('craftbody:missing').value?.memberRefs,[]);
});
test('原生Payload参考在动态注册上保留空包no-op，非空包替换Holder成员',()=>{
  const f=fixture(),dynamic='minecraft:worldgen/biome';f.service.finishConfiguration(f.registry(),f.stamp('configuration'));
  for(const row of reference.slice(0,3)){
    f.service.acceptPacket(packet(row.input,dynamic),f.stamp());
    for(const [tag,ids] of Object.entries(row.membership))assert.deepEqual(f.read(tag,dynamic).value?.memberIds,ids,row.id+' '+tag);
  }
  assert.deepEqual(reference[2].namedContents['minecraft:water'],[1,2]);
  assert.deepEqual(f.read('minecraft:water',dynamic).value?.memberIds,[]);
  f.begin();f.service.finishConfiguration(f.registry(),f.stamp('configuration'));
  for(const [tag,ids] of Object.entries(reference[3].membership))assert.deepEqual(f.read(tag,dynamic).value?.memberIds,ids);
});
test('原生远端Collector参考清空内置规则，空载荷、空包和末次替换分别一致',()=>{
  const f=fixture();f.service.finishConfiguration(f.registry(),f.stamp('configuration'));
  for(const row of reference.slice(4,7)){
    f.service.acceptPacket(row.operation==='emptyCollector'?{tags:[]}:packet(row.input),f.stamp());
    for(const [tag,ids] of Object.entries(row.membership))assert.deepEqual(f.read(tag).value?.memberIds,ids,row.id+' '+tag);
  }
  const selected=fixture();selected.service.acceptPacket(packet(reference[2].input),selected.stamp('configuration'));
  selected.service.acceptPacket(packet(reference[7].input),selected.stamp('configuration'));selected.service.finishConfiguration(selected.registry(),selected.stamp('configuration'));
  for(const [tag,ids] of Object.entries(reference[7].membership))assert.deepEqual(selected.read(tag).value?.memberIds,ids);
});
test('资源位置及重复Map字段按末次输入，重复成员与非法注册序号不伪造成员',()=>{
  const f=fixture();f.service.acceptPacket({tags:[
    {tagType:'fluid',tags:[{tagName:'water',entries:[1]}]},
    {tagType:'minecraft:fluid',tags:[{tagName:'water',entries:[1]},{tagName:'minecraft:water',entries:[2,2,-1,2147483647]}]}
  ]},f.stamp('configuration'));f.service.finishConfiguration(f.registry(),f.stamp('configuration'));
  const value=f.read().value;assert.deepEqual(value?.memberIds,[2]);assert.deepEqual(value?.memberRefs,['minecraft:water']);assert.ok(Object.isFrozen(value)&&Object.isFrozen(value?.memberIds)&&Object.isFrozen(value?.memberRefs));
});
test('重新配置继承标签所需目录，新动态目录清空旧关系，两个连接独立',()=>{
  const f=fixture(),other=fixture({},'tags-b'),dynamic='minecraft:worldgen/biome';
  f.service.acceptPacket(packet({'craftbody:group':[1]},dynamic),f.stamp('configuration'));f.service.finishConfiguration(f.registry(),f.stamp('configuration'));
  f.service.acceptPacket(packet({'minecraft:water':[2]}),f.stamp());
  other.service.finishConfiguration(other.registry(),other.stamp('configuration'));assert.equal(other.read().value,null);
  const old=f.read();f.begin();assert.equal(old.isCurrent(),false);assert.equal(f.read().reason,'uninitialized');
  f.service.finishConfiguration(f.registry('previousConfiguration'),f.stamp('configuration'));
  assert.deepEqual(f.read().value?.memberIds,[2]);assert.deepEqual(f.read('craftbody:group',dynamic).value?.memberIds,[1]);
  f.begin();f.service.finishConfiguration(f.registry('received',['craftbody:new']),f.stamp('configuration'));
  assert.deepEqual(f.read('craftbody:group',dynamic).value?.memberIds,[]);assert.deepEqual(f.read().value?.memberIds,[2]);
});
test('标签失败不发布前缀并锁定当前配置，预算同时覆盖包解析和累计待封存规则',()=>{
  const f=fixture({maxMembers:3});
  f.service.acceptPacket(packet({'minecraft:water':[1,2]}),f.stamp('configuration'));
  assert.throws(()=>f.service.acceptPacket(packet({'craftbody:large':[0,1,2,3]}),f.stamp('configuration')),ServerTagError);
  assert.equal(f.service.inspect().failed,true);assert.throws(()=>f.service.finishConfiguration(f.registry(),f.stamp('configuration')),ServerTagError);assert.equal(f.read().value,null);assert.equal(f.read().reason,'reductionFailed');
  f.begin();f.service.acceptPacket({tags:[]},f.stamp('configuration'));f.service.finishConfiguration(f.registry(),f.stamp('configuration'));assert.deepEqual(f.read().value?.memberIds,[]);
  const held=fixture({maxMembers:3});held.service.acceptPacket(packet({'minecraft:water':[1,2]}),held.stamp('configuration'));
  assert.throws(()=>held.service.acceptPacket(packet({'craftbody:group':[0,1]},'minecraft:worldgen/biome'),held.stamp('configuration')),ServerTagError);
});
test('访问器、Proxy、空缺、额外字段和错误成员在复制前拒绝',()=>{
  /** @type {(()=>unknown)[]} */const cases=[
    ()=>{const raw=/** @type {Record<string,unknown>} */({});Object.defineProperty(raw,'tags',{get(){assert.fail('getter executed');}});return raw;},
    ()=>({tags:new Proxy(/** @type {unknown[]} */([]),{ownKeys(){assert.fail('proxy executed');}})}),
    ()=>{const tags=/** @type {unknown[]} */([]);tags.length=1;return {tags};},
    ()=>({tags:[{tagType:'minecraft:fluid',tags:[],extra:true}]}),
    ()=>packet({'minecraft:water':[1.5]}),
    ()=>packet({'minecraft:water':[2147483648]})
  ];
  for(const make of cases){const f=fixture();assert.throws(()=>f.service.acceptPacket(make(),f.stamp('configuration')));assert.equal(f.read().value,null);}
});
test('封存引用不存在的注册表失败，未知读取不作为空标签结果',()=>{
  const f=fixture();f.service.acceptPacket(packet({'craftbody:group':[1]},'craftbody:absent'),f.stamp('configuration'));
  assert.throws(()=>f.service.finishConfiguration(f.registry(),f.stamp('configuration')),ServerTagError);assert.equal(f.read().value,null);
  const other=fixture();other.service.finishConfiguration(other.registry(),other.stamp('configuration'));
  assert.equal(other.read('craftbody:group','craftbody:absent').reason,'registryUnavailable');
});
test('世界读取资格、签发、取消、期限、旧连接与动态更新撤销已有结果',()=>{
  const ready=()=>{const f=fixture();f.service.acceptPacket(packet({'minecraft:water':[1,2]}),f.stamp('configuration'));f.service.finishConfiguration(f.registry(),f.stamp('configuration'));return f;};
  const updated=ready(),prior=updated.read();updated.service.acceptPacket(packet({'minecraft:water':[2]}),updated.stamp());assert.equal(prior.isCurrent(),false);
  const revoked=ready(),value=revoked.read();revoked.invalidateRead();assert.equal(value.isCurrent(),false);assert.equal(revoked.read().reason,'stale');
  const copied=ready();assert.equal(copied.service.read({registryRef:'minecraft:fluid',tagRef:'minecraft:water'},{...copied.context}).reason,'stale');
  const expired=ready();expired.clock.advanceTo(10000);assert.equal(expired.read().reason,'stale');
  const aborted=ready();aborted.controller.abort();assert.equal(aborted.read().reason,'stale');
  const dead=ready(),view=dead.read();dead.service.dispose();assert.equal(view.isCurrent(),false);assert.equal(dead.read().value,null);
});
test('最终时钟或签发回调替换规则时不发布混合成员或污染新配置',()=>{
  const ready=()=>{const f=fixture();f.service.acceptPacket(packet({'minecraft:water':[1,2]}),f.stamp('configuration'));f.service.finishConfiguration(f.registry(),f.stamp('configuration'));return f;};
  const baseline=ready();let calls=0;baseline.clock.nowMonoMs=()=>{calls++;return 0;};baseline.read();
  for(let target=1;target<=calls;target++){const f=ready();let count=0;f.clock.nowMonoMs=()=>{if(++count===target)f.service.acceptPacket(packet({'minecraft:water':[2]}),f.stamp());return 0;};assert.equal(f.read().reason,'stale','clock '+target);}
  const f=fixture(),stamp=f.stamp('configuration');let first=true;
  stamp.isCurrent=()=>{if(first){first=false;f.begin();}return true;};
  assert.throws(()=>f.service.acceptPacket(packet({'minecraft:water':[1]}),stamp),ServerTagError);
  f.service.acceptPacket({tags:[]},f.stamp('configuration'));f.service.finishConfiguration(f.registry(),f.stamp('configuration'));assert.deepEqual(f.read().value?.memberIds,[]);
});

test('继承必须有前配置，目录序号改变时拒绝把旧成员移到新对象',()=>{
  const first=fixture();assert.throws(()=>first.service.finishConfiguration(first.registry('previousConfiguration'),first.stamp('configuration')),ServerTagError);assert.equal(first.service.inspect().failed,true);
  const f=fixture();f.service.acceptPacket(packet({'craftbody:group':[1]},'minecraft:worldgen/biome'),f.stamp('configuration'));f.service.finishConfiguration(f.registry(),f.stamp('configuration'));
  f.begin();assert.throws(()=>f.service.finishConfiguration(f.registry('previousConfiguration',['craftbody:new']),f.stamp('configuration')),ServerTagError);assert.equal(f.read('craftbody:group','minecraft:worldgen/biome').reason,'reductionFailed');
});

test('连接资格回调撤销世界读取或推进期限时，再次核验后丢弃成员结果',()=>{
  for(const expire of [false,true]){
    const f=fixture();f.service.acceptPacket(packet({'minecraft:water':[1,2]}),f.stamp('configuration'));f.service.finishConfiguration(f.registry(),f.stamp('configuration'));const prior=f.read();
    f.setCurrentHook(()=>{if(expire)f.clock.advanceTo(10000);else f.invalidateRead();});
    assert.equal(f.read().reason,'stale');assert.equal(prior.isCurrent(),false);
  }
});
