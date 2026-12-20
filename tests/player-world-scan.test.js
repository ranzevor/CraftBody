import test from 'node:test';
import assert from 'node:assert/strict';
import { getPlayerToolSpecs,validatePlayerParameters,PlayerToolError } from '../src/application/playerTools.js';
import { BlockScanError } from '../src/contracts/block-scan.js';
import { compilePublishedPlayerSchema } from './helpers/publishedPlayerSchema.js';
import { playerApplicationFixture } from './helpers/playerApplication.js';

const tool=getPlayerToolSpecs().find(row=>row.name==='observe_world');
const input=compilePublishedPlayerSchema(tool.inputSchema),output=compilePublishedPlayerSchema(tool.outputSchema);
const center={x:8,y:17,z:10};
const base={...center,intent:'blocks',shape:'sphere',radius:1};
const request={requestKey:'page',signal:new AbortController().signal};

/** @param {string} code */
const failure=code=>(/** @type {unknown} */ e)=>e instanceof PlayerToolError&&e.code===code;

test('区域查询接纳规则与公开目录一致，方块名称必须以实际 ID 去重',()=>{
  for(const extra of [{},{names:['minecraft:dirt','stone']},{shape:'box',verticalRadius:0,limit:16},
    {shape:'cylinder',verticalRadius:4,keyword:'stone'},{radius:0,limit:1}]){
    const args={...base,...extra};
    assert.ok(input(args),JSON.stringify(input.errors));
    assert.deepEqual(validatePlayerParameters(args,'observe_world'),args);
  }
  for(const extra of [{verticalRadius:1},{shape:'box'},{shape:'cylinder',verticalRadius:5},
    {names:['STONE']},{names:['stone','stone']},{names:['stone'],keyword:'st'},{names:'stone'},
    {names:[]},{keyword:''},{x:0.5},{radius:5},{limit:17},{observeHidden:true}]){
    const args={...base,...extra};
    assert.equal(input(args),false,JSON.stringify(args));
    assert.throws(()=>validatePlayerParameters(args,'observe_world'),failure('invalidParameters'));
  }
  assert.throws(()=>validatePlayerParameters({...base,names:['stone','minecraft:stone']},'observe_world'),failure('invalidParameters'));
});

test('只读应用向对应角色分派并独立释放游标，结果不能混用范围、维度、筛选或重复格',async t=>{
  const f=playerApplicationFixture();t.after(f.close);
  const hit={position:center,block:'minecraft:stone',face:'north'};
  const facts={center,dimension:'minecraft:overworld',shape:'sphere',radius:1,verticalRadius:1,
    blocks:[hit],status:'found',nextCursor:null,coverage:{strategy:'direct_line_of_sight',truncated:false,complete:true,reasons:[]}};
  let value=/** @type {object} */(facts);
  const args={...base,names:['stone']};
  const opens=[0,0],closed=[0,0];
  const revision=f.bots[0].queue.getRevision();
  f.bots.forEach((bot,i)=>Object.assign(bot,{
    openBlockScan(){
      opens[i]++;
      return {read(/** @type {any} */ scope,/** @type {AbortSignal} */ signal){
        assert.equal(signal,request.signal);
        assert.ok(!Object.hasOwn(scope,'intent')&&!Object.hasOwn(scope,'roleRef'));
        if(scope.cursor)throw new BlockScanError(i===0?'cursorExpired':'invalidCursor');
        assert.deepEqual(scope.names,['stone']);
        return value;
      },dispose(){closed[i]++;}};
    }
  }));
  /** @param {object} [extra] */
  const read=(extra={})=>f.application.call('observe_world',{...args,...extra},request);
  const response=await read();
  assert.deepEqual(response,{kind:'result',outcome:'achieved',data:facts});
  assert.ok(output(response),JSON.stringify(output.errors));
  const roles=/** @type {any} */(await f.application.call('get_game_context',{intent:'roles'},request));
  await assert.rejects(read({cursor:'a'}),failure('cursorExpired'));
  await assert.rejects(read({cursor:'a',roleRef:roles.data.roles[1].roleRef}),failure('invalidCursor'));
  for(const fields of [{center:{...center,x:9}},{dimension:'minecraft:the_nether'},{radius:2},{verticalRadius:2},
    {blocks:[{...hit,block:'minecraft:dirt'}]}, {blocks:[hit,hit]}, {blocks:[]},
    {blocks:[{...hit,position:{x:9,y:17,z:11}}]},{blocks:[],status:'inconclusive'},
    {coverage:{...facts.coverage,reasons:['not_loaded']}},{nextCursor:'more'}]){
    value={...facts,...fields};
    await assert.rejects(read(),failure('invalidResult'));
  }
  assert.deepEqual(opens,[1,1]);
  assert.equal(f.bots[0].queue.getRevision(),revision);
  await f.application.dispose();
  assert.deepEqual(closed,[1,1]);
});
