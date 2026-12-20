import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as turn } from 'node:timers/promises';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { getPlayerToolSpecs,validatePlayerParameters } from '../src/application/playerTools.js';
import { validatePlayerResult } from '../src/application/playerResults.js';
import { playerApplicationFixture } from './helpers/playerApplication.js';
import { FakeClock } from './helpers/fakeClock.js';
import { illuminationResult,torch } from '../src/contracts/illumination.js';
import { playerIntentOutputSchema,playerOutputSchema } from '../src/contracts/player-results.js';

/** @typedef {import('../src/contracts/illumination.js').IlluminationRequest} Request */
const origin={x:8,y:17,z:10},base={intent:'illuminate',...origin,radius:3,verticalRadius:0};
const options=(/** @type {string} */ requestKey)=>({requestKey,signal:new AbortController().signal});
const station={stationX:9,stationY:17,stationZ:8};

test('照明范围、布设上限、间距和允许制作策略原样保留，范围越界不会静默截短',()=>{
  const spec=getPlayerToolSpecs().find(t=>t.name==='build');assert.ok(spec);
  const valid=new Ajv2020({strict:true}).compile(spec.inputSchema);
  for(const input of [{intent:'illuminate'},base,{...base,autoCraft:false,protect:[origin],fixedPosition:true},
    {...base,...station,item:'torch',autoCraft:true,maxBlocks:1,maxBatches:1,minLight:14},
    {...base,radius:24,verticalRadius:6,maxBlocks:128,maxBatches:32,minDistanceBetweenTorches:Number.MAX_SAFE_INTEGER}]){
    assert.ok(valid(input),JSON.stringify(valid.errors));assert.deepEqual(validatePlayerParameters(input,'build'),input);
  }
  for(const input of [{intent:'illuminate',x:8},{...base,stationY:17},{...base,...station,autoCraft:false},
    {...base,maxBatches:1,autoCraft:false},{...base,radius:2},{...base,radius:25},{...base,verticalRadius:7},
    {...base,minLight:0},{...base,minLight:15},{...base,maxBlocks:0},{...base,maxBlocks:129},
    {...base,maxBatches:0},{...base,minDistanceBetweenTorches:0},{...base,protect:[origin,origin]},
    {...base,protect:[{...origin,change:true}]},{...base,item:'lava'},{...base,planOnly:true}]){
    assert.equal(valid(input),false,JSON.stringify(input));
    assert.throws(()=>validatePlayerParameters(input,'build'),{code:'invalidParameters'});
  }
  for(const point of [{x:-29999999},{z:29999999},{y:-2048},{y:2047}])
    assert.throws(()=>validatePlayerParameters({...base,...point},'build'),{code:'invalidParameters'});
});

test('普通施工和照明的共有字段不能互相替补，操作详情和控制结果与逐意图约束一致',()=>{
  const basic={position:null,item:torch,requestedCount:29,placedCount:1,confirmedCount:29,consumedCount:1,
    remainingCount:0,sentToServer:true,message:null};
  const light={checkedCount:29,darkCount:0,unknownCount:0,blockLight:12,craftedCount:0};
  const data={...basic,...light};
  const direct={kind:'result',operation:{ref:'light',state:'completed'},outcome:'achieved',data};
  validatePlayerResult('build',direct,'illuminate');
  assert.throws(()=>validatePlayerResult('build',direct,'blueprint'));
  assert.throws(()=>validatePlayerResult('build',{...direct,data:basic},'illuminate'));
  for(const key of Object.keys(data))assert.throws(()=>validatePlayerResult('build',
    {...direct,data:Object.fromEntries(Object.entries(data).filter(([k])=>k!==key))},'illuminate'));
  for(const inlineRefs of [false,true]){
    const ajv=new Ajv2020({strict:true,inlineRefs});
    for(const [name,intent] of [['control_operations','interrupt'],['inspect_operations','status']]){
      const original=ajv.compile(playerIntentOutputSchema(name,intent)),wire=ajv.compile(playerOutputSchema(name));
      /** @param {object} value @param {boolean} expected */
      function verify(value,expected){
        const op={ref:'job',state:'completed',outcome:'achieved',data:value};
        const reply=name==='control_operations'?{kind:'result',outcome:'not_applicable',data:{targetOperation:op,changed:false}}:
          {kind:'result',outcome:'achieved',data:{operation:op,acknowledged:false}};
        assert.equal(original(reply),expected,JSON.stringify(value));assert.equal(wire(reply),expected,JSON.stringify(value));
      }
      verify(basic,true);verify(data,true);verify({...data,blockLight:null},true);
      for(const blockLight of [-1,16,1.5,false,'0'])verify({...data,blockLight},false);
      for(const key of Object.keys(data)){
        const missing=Object.fromEntries(Object.entries(data).filter(([k])=>k!==key));
        verify(missing,false);verify({...missing,unit:'items'},false);
      }
      for(const [key,value] of Object.entries(light))verify({...basic,[key]:value},false);
    }
  }
});

test('排队时固定照明范围与会话窗口，重放不重复布设，回执受原亮度条件约束',async t=>{
  const clock=new FakeClock(),f=playerApplicationFixture({clock});t.after(f.close);
  const bot=f.bots[0],call=f.application.call;
  let generation=2,actions=0;
  Object.assign(bot,{itemActions:{currentWindowGeneration:()=>generation},buildControl:{illuminate(/** @type {Request} */ input){
    assert.ok(Object.isFrozen(input)&&Object.isFrozen(input.center));assert.equal(input.requestedCount,29);
    return async()=>{
      actions++;
      return illuminationResult(input,null,{checkedCount:29,confirmedCount:29,darkCount:0,unknownCount:0,
        blockLight:7,position:null},{placedCount:1,consumedCount:1,sentToServer:true,craftedCount:0});
    };
  }}});
  const start=async(/** @type {object} */ args,/** @type {string} */ key)=>/** @type {any} */(await call('build',args,options(key)));
  const read=async(/** @type {string} */ ref)=>/** @type {any} */(await call('inspect_operations',
    {intent:'status',operationRef:ref},options('status-'+ref))).data.operation;
  await call('wait_for',{intent:'duration',durationMs:100},options('wait'));
  const queued=await start(base,'waiting');generation++;await turn();clock.advanceTo(100);await turn();
  const stale=await read(queued.operation.ref);assert.equal(stale.outcome,'unmet');assert.equal(stale.data.unknownCount,29);
  assert.equal(actions,0);
  const accepted=await start(base,'once');assert.equal(accepted.kind,'accepted');await turn();
  const done=await read(accepted.operation.ref);assert.equal(done.outcome,'achieved');assert.equal(done.data.blockLight,7);
  assert.deepEqual(await start(base,'once'),accepted);assert.equal(actions,1);
  await assert.rejects(start({...base,radius:4},'once'),{code:'requestConflict'});
  const below=await start({...base,minLight:8},'bright');await turn();
  await assert.rejects(read(below.operation.ref),{code:'invalidResult'});
});
