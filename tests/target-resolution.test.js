import test from 'node:test';
import assert from 'node:assert/strict';
import { getPlayerToolSpecs, validatePlayerParameters } from '../src/application/playerTools.js';
import { validatePlayerResult } from '../src/application/playerResults.js';
import { EntityObservationError } from '../src/contracts/entity-observation.js';
import { playerIntentOutputSchema } from '../src/contracts/player-results.js';
import { compilePublishedPlayerSchema } from './helpers/publishedPlayerSchema.js';
import { playerApplicationFixture } from './helpers/playerApplication.js';

const spec=getPlayerToolSpecs().find(t=>t.name==='observe_world');
const input=compilePublishedPlayerSchema(spec.inputSchema);
const output=compilePublishedPlayerSchema(spec.outputSchema);
const specific=compilePublishedPlayerSchema(playerIntentOutputSchema('observe_world','resolve'));
const center={x:8,y:17,z:8},dimension='minecraft:overworld';
const block={intent:'resolve',...center,block:'stone'};
const entity={intent:'resolve',species:'cow',radius:4};
const first={entityRef:'a',category:'mob',species:'minecraft:cow',item:null,name:'Moss',position:{...center,x:9}};
const second={...first,entityRef:'b',position:{...center,x:10}};
const coverage={strategy:'direct_line_of_sight',truncated:false,complete:true,reasons:[]};
const page={dimension,center,shape:'sphere',radius:4,verticalRadius:4,status:'found',coverage,nextCursor:null};
const more={...page,nextCursor:'after',coverage:{...coverage,complete:false,truncated:true,reasons:['truncated']}};

test('识别目标只接受一个完整目标，位置、名称与取最近的选择保持独立',()=>{
  for(const args of [block,{...block,radius:0,nearest:false},{...block,block:'minecraft:stone',radius:4},
    entity,{...entity,name:'Moss',radius:32,nearest:true},{intent:'resolve',species:'minecraft:cow'}]){
    assert.ok(input(args),JSON.stringify(input.errors));assert.deepEqual(validatePlayerParameters(args,'observe_world'),args);
  }
  for(const args of [{intent:'resolve'},{...center,intent:'resolve'},{...block,x:0.25},{...block,name:'Moss'},
    {intent:'resolve',x:8,y:17,block:'stone'},{...block,species:'cow'},{...block,radius:5},{...entity,radius:0},
    {...entity,radius:33},{...entity,x:1},{...entity,nearest:1},{...entity,cursor:'a'},{...entity,category:'mob'},
    {...entity,includeHidden:true},{...entity,name:''},{...entity,species:'Cow'}]){
    assert.equal(input(args),false,JSON.stringify(args));
    assert.throws(()=>validatePlayerParameters(args,'observe_world'),{code:'invalidParameters'});
  }
});

test('精确方块不接受邻格或其他种类，完整无匹配和未确认区分，识别没有动作副作用',async t=>{
  const f=playerApplicationFixture();t.after(f.close);
  const hit={position:center,block:'minecraft:stone',face:'north'};
  const facts={...page,radius:0,verticalRadius:0,blocks:[hit]};
  let answer=/** @type {any} */(facts);
  Object.assign(f.bots[0],{openBlockScan:()=>({dispose(){},read(/** @type {any} */ scope){
    assert.deepEqual(scope,{...center,shape:'sphere',radius:0,names:['stone'],limit:2});return answer;
  }})});
  const before=f.bots[0].queue.getRevision(),signal=new AbortController().signal;
  const read=()=>f.application.call('observe_world',block,{requestKey:'identify',signal});
  const value=await read();
  assert.deepEqual(value,{kind:'result',outcome:'achieved',data:{center,radius:0,dimension,resolution:'resolved',candidates:[hit],reason:null}});
  assert.ok(output(value));assert.ok(specific(value));
  for(const change of [{block:'minecraft:dirt'},{position:{...center,x:9}},{internalId:3}]){
    answer={...facts,blocks:[{...hit,...change}]};
    await assert.rejects(read(),{code:'invalidResult'});
  }
  answer={...facts,status:'not_found',blocks:[]};
  assert.equal(/** @type {any} */(await read()).data.resolution,'not_found');
  answer={...answer,status:'inconclusive',coverage:{...coverage,complete:false,reasons:['not_visible']}};
  const hidden=/** @type {any} */(await read()).data;
  assert.equal(hidden.resolution,'inconclusive');assert.equal(hidden.reason,'not_visible');assert.deepEqual(hidden.candidates,[]);
  assert.equal(f.bots[0].queue.getRevision(),before);
});

test('分页找到两个可见实体时返回歧义，明确选最近才提前结束。续查过期清除前页候选',async t=>{
  const f=playerApplicationFixture();t.after(f.close);
  let mode='both',calls=0;
  const abort=new AbortController();
  Object.assign(f.bots[0],{openEntityObservation:()=>({dispose(){},read(){},list(/** @type {any} */ scope){
    calls++;
    if(!scope.cursor){
      if(mode==='cancel')abort.abort();
      if(mode==='empty')return {...more,status:'inconclusive',entities:[]};
      return {...more,entities:[first]};
    }
    assert.equal(scope.cursor,'after');
    if(mode==='expired')throw new EntityObservationError('cursorExpired');
    if(mode==='missing')return {...page,entities:[],coverage:{...coverage,complete:false,reasons:['not_loaded']}};
    if(mode==='repeat')return {...page,entities:[first]};
    if(mode==='moved')return {...page,center:{...center,x:9},entities:[second]};
    return {...page,entities:[second]};
  }})});
  /** @param {object} [options] */
  const read=async(options={})=>{
    calls=0;
    const result=await f.application.call('observe_world',{...entity,...options},{requestKey:'target',signal:abort.signal});
    assert.ok(specific(result),JSON.stringify(specific.errors));assert.ok(output(result),JSON.stringify(output.errors));
    return /** @type {any} */(result).data;
  };
  await assert.rejects(read({roleRef:'B'}),{code:'roleRequired'});assert.equal(calls,0);
  const multiple=await read();
  assert.equal(multiple.resolution,'ambiguous');assert.deepEqual(multiple.candidates,[first,second]);assert.equal(calls,2);
  const closest=await read({nearest:true,name:'Moss'});
  assert.equal(closest.resolution,'resolved');assert.deepEqual(closest.candidates,[first]);assert.equal(calls,1);
  mode='empty';assert.deepEqual((await read()).candidates,[second]);assert.equal(calls,2);
  mode='missing';assert.equal((await read()).resolution,'inconclusive');
  for(mode of ['expired','moved','repeat']){
    const value=await read();assert.deepEqual(value.candidates,[]);assert.equal(value.reason,'expired');
  }
  mode='cancel';await assert.rejects(read(),{code:'cancelled'});assert.equal(calls,1);
});

test('多个候选不能混用坐标和实体，单个候选与缺失范围不能替代唯一结果',()=>{
  const read=(/** @type {any} */ fields)=>validatePlayerResult('observe_world',{kind:'result',outcome:'achieved',data:{
    resolution:'ambiguous',dimension,center,radius:4,reason:null,candidates:[first,second],...fields}},'resolve');
  assert.ok(read({}));assert.ok(read({resolution:'resolved',candidates:[first]}));
  const mixed={kind:'result',outcome:'achieved',data:{resolution:'ambiguous',dimension,center,radius:4,reason:null,
    candidates:[first,{block:'minecraft:stone',face:'north',position:center}]}};
  assert.equal(specific(mixed),false);assert.equal(output(mixed),false);
  for(const change of [{reason:'not_visible'},{candidates:[first]},{candidates:[first,first]},
    {candidates:[first,{block:'minecraft:stone',face:'north',position:center}]},{resolution:'resolved'},
    {dimension:null},{center:null},{resolution:'inconclusive',candidates:[]},{candidates:[first,second,first]}]){
    assert.throws(()=>read(change),/契约/);
  }
});
