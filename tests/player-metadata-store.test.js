import test from 'node:test';
import assert from 'node:assert/strict';
import { createPlayerMetadataStore } from '../src/world/playerMetadataStore.js';
import { PlayerStateError } from '../src/contracts/player-state.js';
import { createComponentDecodeBudget } from '../src/adapters/minecraft/componentDecodeBudget.js';
import { createComponentDomainOps } from '../src/adapters/minecraft/componentDomainOps.js';
import { decodeComponentDomain, requireCompleteComponentDomain } from '../src/adapters/minecraft/componentDomain.js';

/** @param {Partial<Parameters<typeof createPlayerMetadataStore>[0]>} [change] */
function fixture(change={}) {
  const scope={sessionRef:'meta-a',epoch:1,configurationEpoch:1,dimensionEpoch:1,entityRevision:1};
  let active=true;const state=createPlayerMetadataStore({scope,isCurrent:()=>active,...change});
  return {state,stop(){active=false;}};
}
/** @param {ReturnType<typeof createPlayerMetadataStore>} state @param {number} key @param {string} type @param {unknown} value @param {number} [sequence] @param {number} [entryOrdinal] */
function entry(state,key,type,value,sequence=1,entryOrdinal=0){return state.applyEntry({key,type,value,sequence,entryOrdinal});}
/** @param {string} code */
function error(code){return /** @param {unknown} value */(value)=>value instanceof PlayerStateError&&value.code===code;}

test('21项默认数据按独立所有者构造，健康比较基线仍为1且两个肩膀不共享可变输入',t=>{
  const a=fixture(),b=fixture();t.after(()=>{a.state.dispose();b.state.dispose();});
  const snapshot=a.state.snapshot();assert.equal(snapshot.entries.length,21);
  assert.equal(a.state.read('airSupply').value,300);assert.equal(a.state.read('health').value,20);
  assert.equal(a.state.read('health').nonDefault,true);assert.equal(a.state.read('mainHand').value,1);
  assert.notEqual(a.state.read('leftShoulder').value,a.state.read('rightShoulder').value);
  assert.notEqual(a.state.read('leftShoulder').value,b.state.read('leftShoulder').value);
  assert.deepEqual(a.state.nonDefaultEntries().map(row=>row.key),[9]);
});

test('signed标量、完整f32和ZERO姿态各保存原输入，条目按包内位置更新且不去重',t=>{
  const f=fixture();t.after(()=>f.state.dispose());const state=f.state;
  entry(state,0,'byte',-1);entry(state,1,'int',-2147483648,1,1);entry(state,6,'pose',18,1,2);
  assert.equal(state.read('sharedFlags').value,-1);assert.equal(state.read('airSupply').value,-2147483648);
  assert.equal(state.read('pose').value,0);assert.equal(state.read('pose').lastInput?.value,18);assert.equal(state.read('pose').nonDefault,false);
  const first=entry(state,9,'float',50,1,3),second=entry(state,9,'float',5,1,8);
  assert.equal(first.entry.value,50);assert.equal(second.previous.value,50);assert.equal(second.entry.value,5);
  assert.deepEqual(second.entry.source,{kind:'serverMetadata',sequence:1,entryOrdinal:8});
  entry(state,15,'float',-0,1,9);assert.equal(state.read('absorption').nonDefault,true);
  entry(state,15,'float',NaN,1,10);assert.ok(Number.isNaN(state.read('absorption').value));
});

test('健康setter保留最近metadata来源独立记录，不能把健康包变成metadata包',t=>{
  const f=fixture();t.after(()=>f.state.dispose());
  entry(f.state,9,'float',50,2,3);const prior=f.state.read('health').lastInput;
  f.state.setHealth({sequence:3,health:20});assert.equal(f.state.read('health').value,20);
  assert.equal(f.state.read('health').lastInput,prior);
  assert.deepEqual(f.state.read('health').source,{kind:'serverHealth',sequence:3,entryOrdinal:null});
  assert.throws(()=>entry(f.state,9,'float',5,3,4),error('stalePlayerSequence'));
});

test('睡眠位置和完整肩膀NBT隔离输入，保存有符号64位及特殊浮点',t=>{
  const f=fixture();t.after(()=>f.state.dispose());
  const pos={x:1,y:64,z:2};entry(f.state,14,'optional_block_pos',pos);pos.y=70;
  assert.deepEqual(f.state.read('sleepingPosition').value,{x:1,y:64,z:2});
  const source={type:'compound',value:{seed:{type:'long',value:9223372036854775807n},amount:{type:'float',value:NaN}}};
  const snap=entry(f.state,19,'compound_tag',source,2);source.value.seed.value=0n;
  const value=/** @type {import('../src/contracts/nbt-data.js').NbtData} */(snap.entry.value);
  assert.equal(value.value.seed.value,9223372036854775807n);assert.ok(Number.isNaN(value.value.amount.value));
  assert.equal(snap.entry.lastInput?.value,snap.entry.value);assert.equal(snap.entry.nonDefault,true);
});

test('组件需要实际完整解码来源，缺失复杂端口不会被当成空值',t=>{
  const budget=createComponentDecodeBudget(),ops=createComponentDomainOps('nbt',{type:'string',value:'名字'},budget),component=decodeComponentDomain(ops,ops.root);
  const f=fixture({complex:{validateComponent:value=>{try{return requireCompleteComponentDomain(value)===value;}catch{return false;}},
    validateParticles:()=>false,usage:()=>({nodes:budget.usage().nodes,textBytes:budget.usage().textBytes})}});
  t.after(()=>f.state.dispose());entry(f.state,2,'optional_component',component);assert.equal(f.state.read('customName').value,component);
  assert.equal(f.state.read('customName').nonDefault,true);
  const missing=fixture();t.after(()=>missing.state.dispose());
  assert.throws(()=>entry(missing.state,2,'optional_component',component),error('metadataComplexPortMissing'));
  assert.throws(()=>entry(f.state,2,'optional_component',Object.freeze({}),2),error('invalidMetadataComplexValue'));
  assert.equal(f.state.read('customName').value,component);
});

test('错误条目不覆盖已应用前缀，访问器、额外字段、重放和失效实体拒绝',t=>{
  const f=fixture();t.after(()=>f.state.dispose());entry(f.state,9,'float',5);
  assert.throws(()=>entry(f.state,9,'int',1,1,1),error('mismatchedPlayerMetadata'));
  assert.equal(f.state.read('health').value,5);
  let reads=0;const raw={sequence:2,entryOrdinal:0,key:9,type:'float'};Object.defineProperty(raw,'value',{get(){reads++;return 20;}});
  assert.throws(()=>f.state.applyEntry(raw),error('invalidPlayerState'));assert.equal(reads,0);
  assert.throws(()=>entry(f.state,9,'float',7,1,0),error('stalePlayerSequence'));
  const before=f.state.snapshot();f.stop();assert.throws(()=>f.state.read('health'),error('stalePlayerMetadata'));
  assert.equal(before.entries[9].value,5);f.state.dispose();assert.equal(f.state.dispose(),false);
});

test('升序非默认复制可在新范围绑定前构造，来源不冒充新实体服务器输入',t=>{
  const old=fixture();t.after(()=>old.state.dispose());entry(old.state,19,'compound_tag',{type:'compound',value:{id:{type:'string',value:'parrot'}}});
  entry(old.state,1,'int',250,2);const before=old.state.snapshot(),scope={...before.scope,dimensionEpoch:2,entityRevision:2};
  let active=false;
  const next=createPlayerMetadataStore({scope,isCurrent:()=>active,sequenceFloor:3,maxHealth:30,copyFrom:{scope:before.scope,entries:old.state.nonDefaultEntries()},resetHealth:true});
  t.after(()=>next.dispose());assert.throws(()=>next.snapshot(),error('stalePlayerMetadata'));
  active=true;const result=next.snapshot();
  assert.equal(result.entries[1].value,250);assert.equal(result.entries[1].source.kind,'previousEntity');assert.equal(result.entries[1].lastInput,null);
  assert.equal(result.entries[9].value,30);assert.equal(result.entries[9].source.kind,'reset');
  assert.notEqual(result.entries[19].value,before.entries[19].value);assert.deepEqual(result.entries[19].value,before.entries[19].value);
  assert.deepEqual(result.entries[19].source.previous?.scope,before.scope);
  assert.equal(result.lastSequence,3);assert.equal(result.lastOrdinal,null);
  assert.throws(()=>entry(next,1,'int',200,3),error('stalePlayerSequence'));
  assert.equal(entry(next,1,'int',200,4).entry.source.kind,'serverMetadata');assert.equal(old.state.read(1).value,250);
});

test('复制拒绝跨连接范围、非升序、默认项和数组访问器，不触发隐藏读取',t=>{
  const old=fixture();t.after(()=>old.state.dispose());entry(old.state,1,'int',250);
  const scope=old.state.snapshot().scope,rows=old.state.nonDefaultEntries();
  const options={scope:{...scope,dimensionEpoch:2,entityRevision:2},isCurrent:()=>false,sequenceFloor:2,resetHealth:true};
  assert.throws(()=>createPlayerMetadataStore({...options,copyFrom:{scope:{...scope,epoch:2},entries:rows}}),error('invalidMetadataCopyScope'));
  assert.throws(()=>createPlayerMetadataStore({...options,copyFrom:{scope,entries:Object.freeze([...rows].reverse())}}),error('invalidMetadataCopy'));
  assert.throws(()=>createPlayerMetadataStore({...options,copyFrom:{scope,entries:Object.freeze([old.state.read(3)])}}),error('invalidMetadataCopy'));
  let reads=0;
  /** @type {import('../src/contracts/player-metadata.js').PlayerMetadataEntry[]} */const hidden=[];
  Object.defineProperty(hidden,'0',{get(){reads++;return rows[0];},enumerable:true});hidden.length=1;Object.freeze(hidden);
  assert.throws(()=>createPlayerMetadataStore({...options,copyFrom:{scope,entries:hidden}}),error('invalidMetadataCopy'));
  assert.equal(reads,0);
});
