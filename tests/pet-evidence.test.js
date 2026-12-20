import test from 'node:test';
import assert from 'node:assert/strict';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { getPlayerToolSpecs,validatePlayerParameters } from '../src/application/playerTools.js';
import { petChange } from '../src/bootstrap/petEvidence.js';
import { entityRequest,initialEntity,entityResult,matchesEntity } from '../src/contracts/entity-care.js';

/** @typedef {import('../src/contracts/entity-network.js').EntityNetworkRecord} Entity */
/** @typedef {import('../src/contracts/entity-care.js').EntityData} Data */

const tame=entityRequest({intent:'tame',nearest:'wolf'}),sit=entityRequest({intent:'interact',operation:'sit'});
const ours=/** @param {unknown} owner */owner=>owner==='self';
/** @param {number} bits @param {string|null} owner @param {number} sequence @param {number} [incarnation] */
function wolf(bits,owner,sequence,incarnation=1){
  return /** @type {Entity} */(/** @type {unknown} */({entityId:12,incarnation,type:{name:'minecraft:wolf'},lastSequence:sequence,
    metadata:[{key:17,type:'byte',value:bits,sequence},{key:18,type:'optional_uuid',value:owner,sequence}]}));
}

test('单次驯服和宠物姿态的公开参数与应用入口一致，自动选料与明确物种不能冲突',()=>{
  const name='interact_entity',schema=getPlayerToolSpecs().find(t=>t.name===name)?.inputSchema;
  assert.ok(schema);const validate=new Ajv2020({strict:true}).compile(schema);
  for(const args of [{intent:'tame'},{intent:'tame',entityRef:'original',from:9,item:'bone'},
    {intent:'tame',nearest:'parrot',currentHand:true},{intent:'interact',operation:'sit',nearest:'wolf'},
    {intent:'interact',operation:'stand',entityRef:'ours',hand:'off'}]){
    assert.ok(validate(args));assert.doesNotThrow(()=>validatePlayerParameters(args,name));
  }
  assert.equal(validatePlayerParameters({intent:'tame',nearest:'parrot'},name).item,'minecraft:wheat_seeds');
  assert.equal(validatePlayerParameters({intent:'tame',item:'bone'},name).item,'minecraft:bone');
  for(const args of [{intent:'interact'},{intent:'interact',operation:'give'},{intent:'interact',operation:'sit',from:37},
    {intent:'interact',operation:'stand',nearest:'sheep'},{intent:'interact',operation:'sit',item:'bone'},
    {intent:'tame',nearest:'wolf',item:'wheat_seeds'},{intent:'tame',nearest:'parrot',item:'bone'},
    {intent:'tame',count:2},{intent:'tame',entityRef:'one',radius:4},{intent:'tame',currentHand:true,from:9}]){
    assert.equal(validate(args),false,JSON.stringify(args));
    assert.throws(()=>validatePlayerParameters(args,name),{code:'invalidParameters'});
  }
});

test('驯服只接纳本次交互后原动物的成功事件、驯服位与当前角色归属，三者缺一不可',()=>{
  for(const first of [false,true]){
    const state=petChange(tame,wolf(0,null,1),ours);assert.ok(state.ok);
    state.event(7,2,2);assert.equal(state.confirmed(),false);
    if(first)state.event(7,3,2);
    assert.equal(state.check(wolf(4,null,4),2),true);
    assert.equal(state.confirmed(),false);
    assert.equal(state.check(wolf(4,'self',5),2),true);
    assert.equal(state.confirmed(),first);
    if(!first)state.event(7,6,2);
    assert.equal(state.confirmed(),true);assert.equal(state.rejected(),false);
  }
  const rejected=petChange(tame,wolf(0,null,1),ours);assert.ok(rejected.ok);
  rejected.event(6,4,2);assert.ok(rejected.confirmed());assert.ok(rejected.rejected());assert.equal(rejected.changed(),false);
  for(const target of [wolf(4,'other',5),wolf(4,'self',5,2)]){
    const state=petChange(tame,wolf(0,null,1),ours);assert.ok(state.ok);
    state.event(7,4,2);assert.equal(state.check(target,2),false);assert.equal(state.confirmed(),false);
  }
});

test('仅原主人的宠物可切换姿态，重复目标无须交互，姿态回退不能归为成功',()=>{
  const ready=petChange(sit,wolf(5,'self',1),ours);assert.ok(!ready.ok&&ready.already);
  for(const row of [wolf(5,'other',1),wolf(4,null,1),wolf(0,null,1)]){
    const denied=petChange(sit,row,ours);assert.ok(!denied.ok&&!denied.already);assert.equal(denied.reason,'notOwner');
  }
  const state=petChange(sit,wolf(4,'self',1),ours);assert.ok(state.ok);
  assert.equal(state.check(wolf(5,'self',2),2),true);assert.equal(state.confirmed(),false);
  assert.equal(state.check(wolf(5,'self',3),2),true);assert.equal(state.confirmed(),true);
  assert.equal(state.check(wolf(4,'self',4),2),false);
});

test('未驯服仍报告实际消耗，宠物已坐下不能作为站起或驯服回执',()=>{
  const original={...initialEntity(tame),entityRef:'wolf',hand:/** @type {const} */('main'),consumedCount:1,sentToServer:true};
  const failed=entityResult(original,'untamed'),data=/** @type {Data} */(failed.data);
  assert.equal(failed.outcome,'partial');assert.ok(matchesEntity(data,'partial',tame));
  assert.equal(matchesEntity({...data,consumedCount:0},'partial',tame),false);
  assert.equal(matchesEntity({...data,changed:true},'partial',tame),false);
  const seated=entityResult({...initialEntity(sit),entityRef:'wolf'},null,'sit'),pose=/** @type {Data} */(seated.data);
  assert.ok(matchesEntity(pose,'achieved',sit));
  assert.equal(matchesEntity(pose,'achieved',{...sit,operation:'stand'}),false);
  assert.equal(matchesEntity(pose,'achieved',entityRequest({intent:'tame'})),false);
});
