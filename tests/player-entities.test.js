import test from 'node:test';
import assert from 'node:assert/strict';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { getPlayerToolSpecs, validatePlayerParameters, PlayerToolError } from '../src/application/playerTools.js';
import { EntityObservationError } from '../src/contracts/entity-observation.js';
import { playerApplicationFixture } from './helpers/playerApplication.js';

const signal=new AbortController().signal,dimension='minecraft:overworld';
const scope={shape:'sphere',radius:4,category:'mob',species:'cow',name:'Moss'};
const args={intent:'entities',...scope},single={intent:'entity',entityRef:'visible'};
const entity={entityRef:'visible',category:'mob',species:'minecraft:cow',name:'Moss',item:null,position:{x:2,y:5,z:4}};
const coverage={strategy:'direct_line_of_sight',complete:true,truncated:false,reasons:[]};
const page={center:{x:1,y:4,z:3},dimension,shape:'sphere',radius:4,verticalRadius:4,entities:[entity],
  status:'found',nextCursor:null,coverage};
const reading={status:'observed',entity,dimension};
/** @param {import('../src/contracts/player-application.js').PlayerResult} result */
function observed(result){
  assert.equal(result.kind,'result');assert.equal(result.outcome,'achieved');
  return result.data;
}
const error=(/** @type {string} */ code)=>(/** @type {unknown} */ e)=>e instanceof PlayerToolError&&e.code===code;

test('观察目录与调用参数一致，球体省去高度，箱体和圆柱不可缺少高度，游标和引用各自封闭',()=>{
  const spec=getPlayerToolSpecs().find(item=>item.name==='observe_world');
  const check=new Ajv2020({strict:true}).compile(spec.inputSchema);
  const blocks={intent:'blocks',x:0,y:1,z:-2,shape:'sphere',radius:0};
  for(const input of [args,single,{...args,roleRef:'mine',cursor:'x',limit:16,shape:'box',verticalRadius:0},
    {...args,shape:'cylinder',radius:32,verticalRadius:32,name:'甲'.repeat(64)},blocks,
    {...blocks,shape:'box',verticalRadius:0,keyword:'air'},{intent:'interaction',x:0,y:-1,z:2,face:'north'}]){
    assert.ok(check(input),JSON.stringify(input));assert.deepEqual(validatePlayerParameters(input,'observe_world'),input);
  }
  for(const input of [{...args,radius:0},{...args,radius:33},{...args,shape:'box'},{...args,verticalRadius:1},
    {...args,category:'animal'},{...args,limit:17},{...args,entityRef:'x'},{...args,x:0},{...args,roleRef:''},
    {...args,name:'a\n'},{...args,species:'other:cow'},{...args,cursor:'x'.repeat(65)},
    {...single,entityRef:''},{...single,cursor:'x'},{...single,entityRef:'y'.repeat(65)},
    {...blocks,shape:'cylinder'},{...blocks,keyword:'stone',names:['stone']},{...blocks,verticalRadius:0},
    {...blocks,radius:5},{...blocks,name:'x'},{...blocks,cursor:'c'.repeat(65)}]){
    assert.equal(check(input),false,JSON.stringify(input));
    assert.throws(()=>validatePlayerParameters(input,'observe_world'),error('invalidParameters'));
  }
});

test('实体查询按角色和应用建立端口，传递取消信号，使用原作用域，关闭时释放所有引用',async t=>{
  const f=playerApplicationFixture();t.after(f.close);
  const call=(/** @type {object} */ input)=>f.application.call('observe_world',input,{requestKey:'read',signal});
  const roles=/** @type {any} */(await f.application.call('get_game_context',{intent:'roles'},{requestKey:'roles',signal})).data.roles;
  let opened=0,disposed=0;
  for(const bot of f.bots)Object.assign(bot,{openEntityObservation:()=>{
    opened++;
    return {
      list(/** @type {any} */ input,/** @type {AbortSignal} */ abort){
        assert.equal(abort,signal);
        if(input.cursor)throw new EntityObservationError('invalidCursor');
        assert.deepEqual(input,scope);
        return page;
      },
      read(/** @type {string} */ ref,/** @type {AbortSignal} */ abort){
        assert.equal(ref,'visible');assert.equal(abort,signal);
        return bot.name==='A'?reading:{status:'expired',dimension:null,entity:null};
      },
      dispose(){disposed++;}
    };
  }});
  const before=f.bots.map(bot=>bot.queue.getRevision());
  await assert.rejects(call({...args,roleRef:'B'}),error('roleRequired'));
  assert.equal(opened,0);
  assert.deepEqual(observed(await call({...args,roleRef:roles[0].roleRef})),page);
  assert.deepEqual(observed(await call(single)),reading);
  assert.equal(opened,1);
  assert.deepEqual(observed(await call({...single,roleRef:roles[1].roleRef})),{status:'expired',dimension:null,entity:null});
  await assert.rejects(call({...args,cursor:'other'}),error('invalidCursor'));
  assert.equal(opened,2);assert.deepEqual(f.bots.map(bot=>bot.queue.getRevision()),before);
  f.bots[0].session.disconnect();
  await assert.rejects(call(single),error('sessionNotReady'));
  await f.application.dispose();assert.equal(disposed,2);
});

test('越界实体、重复引用、筛选不符、伪造维度、残缺覆盖和多余的内部字段均不投影',async t=>{
  const f=playerApplicationFixture();t.after(f.close);
  let data=/** @type {any} */(null);
  Object.assign(f.bots[0],{openEntityObservation:()=>({list:()=>data,read:()=>data,dispose(){}})});
  const call=(/** @type {object} */ input)=>f.application.call('observe_world',input,{requestKey:'read',signal});
  for(const change of [{center:null},{dimension:'elsewhere'},{shape:'box'},{radius:5},{verticalRadius:3},
    {entities:[entity,entity]},{entities:[]},{entities:[{...entity,name:'Fern'}]},{entities:[{...entity,species:'minecraft:pig'}]},
    {entities:[{...entity,position:{x:4,y:4,z:6}}]},{entities:[{...entity,uuid:'private'}]},
    {coverage:{...coverage,reasons:['not_loaded']}},{coverage:{...coverage,complete:false}},
    {nextCursor:'more'},{status:'inconclusive',entities:[]},{entities:[],status:'not_found',coverage:{...coverage,complete:false,reasons:['not_loaded']}}]){
    data={...page,...change};await assert.rejects(call(args),error('invalidResult'));
  }
  for(const change of [{dimension:'other'},{status:'not_visible'},{entity:{...entity,entityRef:'foreign'}},
    {status:'expired',entity:null},{entity:{...entity,item:'minecraft:bread'}},
    {entity:{...entity,category:'vehicle'}},{entity:{...entity,species:'minecraft:armor_stand'}}]){
    data={...reading,...change};await assert.rejects(call(single),error('invalidResult'));
  }
  data={...page,status:'inconclusive',entities:[],nextCursor:'more',coverage:{...coverage,complete:false,truncated:true,reasons:['truncated']}};
  assert.deepEqual(observed(await call(args)),data);
  await assert.rejects(call({...args,cursor:'more'}),error('invalidResult'));
  data={...page,entities:[]};
  assert.deepEqual(observed(await call({...args,cursor:'more'})),data);
});
