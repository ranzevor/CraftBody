import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { minecraft1211Attributes } from '../src/contracts/player-attributes.js';
import { createPlayerAttributes } from '../src/world/playerAttributes.js';
import { fromWirePacketParameters } from '../src/adapters/minecraft/packetSemantics.js';

/** @param {string} hex */
function number(hex) {assert.match(hex,/^[0-9a-f]{16}$/);return Buffer.from(hex,'hex').readDoubleBE();}
/** @param {number} value */
function bits(value) {const result=Buffer.alloc(8);result.writeDoubleBE(value);return result.toString('hex');}

test('连续物理采样复用同一份只读属性，拒绝的更新、后续输入、分支和重生互不串线',()=>{
  const state=createPlayerAttributes(),initial=state.snapshot();
  assert.equal(state.snapshot(),initial);
  assert.ok(Object.isFrozen(initial.attributes)&&initial.attributes.every(Object.isFrozen));
  const change={key:'generic.movement_speed',value:0.25,modifiers:[]};
  const next=state.apply({sequence:1,properties:[change]});
  assert.notEqual(next,initial);assert.equal(next,state.snapshot());
  assert.equal(next.attributes.find(item=>item.key===change.key)?.value,0.25);
  assert.equal(initial.attributes.find(item=>item.key===change.key)?.value,Math.fround(0.1));
  assert.throws(()=>state.apply({sequence:1,properties:[]}));
  assert.equal(state.snapshot(),next);
  const fork=state.fork(),respawn=state.respawn(true);
  fork.apply({sequence:2,properties:[{...change,value:0.5}]});
  assert.equal(state.snapshot(),next);assert.equal(state.read(change.key).value,0.25);
  assert.equal(respawn.read(change.key).source.kind,'previousEntity');
  assert.equal(fork.read(change.key).value,0.5);
  const empty=state.apply({sequence:2,properties:[]});
  assert.equal(empty.lastSequence,2);assert.notEqual(next,empty);assert.deepEqual(next.attributes,empty.attributes);
  for(const port of [state,fork,respawn]){port.dispose();assert.throws(()=>port.snapshot());}
});

test('固定31项属性编号与包体名称一致，28项玩家默认值及同步标记保留官方定义',()=>{
  const state=createPlayerAttributes(),snapshot=state.snapshot();
  assert.equal(minecraft1211Attributes.length,31);assert.equal(snapshot.attributes.length,28);
  assert.deepEqual(snapshot.attributes.map(item=>item.id),[...minecraft1211Attributes.keys()].filter(id=>![11,12,26].includes(id)));
  for(const entry of minecraft1211Attributes) {
    const packet=fromWirePacketParameters('play','toClient','entity_update_attributes',{properties:[{key:entry.id,value:0,modifiers:[]}]});
    assert.equal(packet.properties[0].key,entry.key);
    assert.ok(Object.isFrozen(entry));
  }
  assert.equal(state.read(2).base,1);assert.equal(state.read(21).base,0.10000000149011612);
  assert.equal(state.read(6).base,4.5);assert.equal(state.read(9).base,3);
  assert.equal(state.read(14).base,0.41999998688697815);
  assert.deepEqual(minecraft1211Attributes.filter(item=>item.playerBase!==null&&!item.syncable).map(item=>item.id),[2,3,15]);
  assert.ok(snapshot.attributes.every(item=>!item.instantiated&&item.source.kind==='default'));
  state.dispose();
});

test('Java固定集合库57组参考值核验三操作、25/49项扩容、重生复制和特殊f64有效值',()=>{
  const vectors=JSON.parse(readFileSync(new URL('./fixtures/player-attribute-values.json',import.meta.url),'utf8'));
  assert.equal(vectors.librarySha256,'b5543ee08d062d551cf0a5c9bc0fb70588b0382079029ba48941fa9c9be8a5d4');
  assert.equal(createHash('sha256').update(readFileSync(new URL('../research/protocol/probes/AttributeValueProbe.java',import.meta.url))).digest('hex'),vectors.sourceSha256);
  assert.equal(vectors.cases.length,57);
  for(const vector of vectors.cases) {
    const entry=minecraft1211Attributes.find(item=>item.key===vector.key);
    assert.ok(entry);assert.equal(bits(entry.minimum),vector.minimum);assert.equal(bits(entry.maximum),vector.maximum);
    const state=createPlayerAttributes();
    // 先经真实setter建立非零base，后续负零参考值才能成为applied base。
    state.apply({sequence:1,properties:[{key:vector.key,value:1,modifiers:[]}]});
    const request={sequence:2,properties:[{key:vector.key,value:number(vector.base),
      modifiers:vector.modifiers.map(/** @param {{uuid:string,amount:string,operation:number}} item */item=>({uuid:item.uuid,amount:number(item.amount),operation:item.operation}))}]};
    state.apply(request);
    const selected=vector.copy?state.respawn(true):state;
    try{assert.equal(bits(selected.read(vector.key).value),vector.expected,vector.name);}
    finally{selected.dispose();state.dispose();}
  }
});

test('逐key替换旧大集合后回到默认分组布局，连续重生每次按当前私有组重建',()=>{
  const state=createPlayerAttributes();
  const modifiers=Array.from({length:49},(_,index)=>({uuid:'minecraft:x'+index,amount:0,operation:0}));
  state.apply({sequence:1,properties:[{key:16,value:0,modifiers}]});
  const collision=[
    {uuid:'minecraft:m2',amount:1e16,operation:0},
    {uuid:'minecraft:m38',amount:-1e16,operation:0},
    {uuid:'minecraft:m80',amount:1,operation:0}
  ];
  state.apply({sequence:2,properties:[{key:16,value:0,modifiers:collision}]});
  const copied=state.respawn(true),again=copied.respawn(true);
  assert.equal(bits(state.read(16).value),'0000000000000000');
  assert.equal(bits(copied.read(16).value),'3ff0000000000000');
  assert.equal(bits(again.read(16).value),'0000000000000000');
  assert.equal(copied.read(16).source.kind,'previousEntity');
  assert.equal(again.read(16).source.sequence,2);
  assert.ok(Object.isFrozen(copied.read(16).modifiers));
  state.dispose();copied.dispose();again.dispose();
});

test('累计已接受属性的重生复制受独立步骤预算约束，失败后源实例和后续复制可用',{timeout:10000},t=>{
  const state=createPlayerAttributes(),control=createPlayerAttributes(),owners=[state,control];
  t.after(()=>{for(const owner of owners)owner.dispose();});
  const modifiers=Array.from({length:2500},(_,index)=>({
    uuid:'minecraft:'+Array.from({length:12},(_,bit)=>(index&(1<<bit))?'an':'c0').join(''),
    amount:index===0?1e16:index===1?-1e16:index===2?1:0,operation:0
  }));
  for(const [index,key] of [16,0,1].entries())state.apply({sequence:index+1,properties:[{key,value:0,modifiers}]});
  const before=state.snapshot();
  assert.throws(()=>state.respawn(true),/** @param {any} error */error=>error.code==='attributeStepBudget');
  assert.deepEqual(state.snapshot(),before);
  state.apply({sequence:4,properties:[{key:0,value:0,modifiers:[]},{key:1,value:0,modifiers:[]}]});
  control.apply({sequence:1,properties:[{key:16,value:0,modifiers}]});
  let actual=state,expected=control;
  for(let iteration=0;iteration<2;iteration++){
    const nextActual=actual.respawn(true),nextExpected=expected.respawn(true);owners.push(nextActual,nextExpected);
    actual=nextActual;expected=nextExpected;
    assert.ok(Object.is(actual.read(16).value,expected.read(16).value));
    assert.deepEqual(actual.read(16).modifiers,expected.read(16).modifiers);
  }
  state.dispose();assert.equal(actual.read(16).modifiers.length,2500);
  const after=actual.respawn(true);owners.push(after);actual.dispose();assert.equal(after.read(16).modifiers.length,2500);
});

test('合法资源名称的哈希碰撞受计算步骤预算限制，失败后状态与线序保留',()=>{
  const state=createPlayerAttributes(),before=state.snapshot();
  const modifiers=Array.from({length:4096},(_,index)=>({
    uuid:'minecraft:'+Array.from({length:12},(_,bit)=>(index&(1<<bit))?'an':'c0').join(''),
    amount:0,operation:0
  }));
  assert.throws(()=>state.apply({sequence:1,properties:[{key:16,value:0,modifiers}]}),
    /** @param {any} error */error=>error.code==='attributeStepBudget');
  assert.deepEqual(state.snapshot(),before);
  state.apply({sequence:1,properties:[{key:16,value:1,modifiers:[]}]});
  assert.equal(state.read(16).value,1);
  state.dispose();
});
