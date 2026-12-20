import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as turn } from 'node:timers/promises';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { entityNetworkPacketInput } from '../src/adapters/minecraft/entityNetworkPacketInput.js';
import { minecraftEntityTypes as types } from '../src/adapters/minecraft/entityTypeData.js';
import { validatePlayerResult } from '../src/application/playerResults.js';
import { getPlayerToolSpecs, validatePlayerParameters } from '../src/application/playerTools.js';
import { selectBreedingPair } from '../src/bootstrap/breedingPair.js';
import { breedingResult } from '../src/contracts/breeding.js';
import { entityRequest, entityResult, initialEntity } from '../src/contracts/entity-care.js';
import { createEntityNetworkStore } from '../src/world/entityNetworkStore.js';
import { FakeClock } from './helpers/fakeClock.js';
import { playerApplicationFixture } from './helpers/playerApplication.js';

/** @typedef {import('../src/contracts/entity-care.js').EntityRequest} Request */
/** @typedef {import('../src/contracts/entity-care.js').EntityData} Data */
/** @typedef {import('../src/contracts/action-result.js').ActionResult} Action */
/** @typedef {NonNullable<import('../src/contracts/player-application.js').OwnedPlayerBot['entityActions']>} Actions */
const tool='interact_entity',wheat='minecraft:wheat';
const pair={entityRef:'A-1',mateRef:'A-2'};

test('繁殖允许成对指定亲本或按种类和半径寻找，运行时拒绝同一引用',()=>{
  for(const maxBytes of [15744,65536]){
    const spec=getPlayerToolSpecs({maxBytes}).find(row=>row.name===tool);assert.ok(spec);
    const accepts=new Ajv2020({strict:true}).compile(spec.inputSchema);
    for(const fields of [{},pair,{entityRef:'甲'.repeat(64),mateRef:'乙'.repeat(64),hand:'main',from:9},
      {nearest:'cow',radius:1,currentHand:true},{nearest:'sheep',radius:16,hand:'off',from:45,currentHand:false},
      {radius:8,fixedPosition:true,timeoutMs:120000}]){
      const input={intent:'breed',...fields};
      assert.ok(accepts(input),JSON.stringify(accepts.errors));
      assert.deepEqual(validatePlayerParameters(input,tool),input);
    }
    for(const fields of [{entityRef:'one'},{mateRef:'two'},{...pair,mateRef:''},{...pair,mateRef:'乙'.repeat(65)},
      {...pair,nearest:'cow'},{...pair,radius:3},{nearest:'pig'},{radius:0},{radius:17},{radius:1.5},
      {item:wheat},{count:2},{hand:'both'},{from:8},{from:46},{from:9,currentHand:true},{entityId:2}]){
      const input={intent:'breed',...fields};
      assert.equal(accepts(input),false,JSON.stringify(input));
      assert.throws(()=>validatePlayerParameters(input,tool),{code:'invalidParameters'});
    }
  }
  assert.throws(()=>validatePlayerParameters({intent:'breed',entityRef:'one',mateRef:'one'},tool),{code:'invalidParameters'});
});

/** @param {Request} input @param {string} entityRef @returns {Data} */
function born(input,entityRef){
  return {...initialEntity(input),entityRef,hand:input.hand??'main',sentToServer:true,changed:true,
    handStatus:input.from===9?'restored':'unchanged',confirmedCount:2,consumedCount:2};
}

/** 两个角色各自拥有同号实体。观察引用保留原实例代次，选定亲本后由投喂端口返回对应事实。
 * @param {import('node:test').TestContext} t @param {(input:Request,entityRef:string)=>Action} [feed] */
function fixture(t,feed=(input,ref)=>breedingResult(born(input,ref),null)){
  const clock=new FakeClock(),game=playerApplicationFixture({clock,maxRetained:32});
  t.after(game.close);
  let generation=1,serial=0;
  /** @type {string|null} */let opened=null;
  /** @type {Request[]} */const prepared=[];
  /** @type {string[][]} */const selected=[];
  /** @type {Map<string,()=>void>} */const replace=new Map();
  for(const bot of game.bots){
    const {sessionRef,epoch,dimensionEpoch}=bot.session.inspect();
    const store=createEntityNetworkStore({binding:{sessionRef,epoch,dimensionEpoch,configurationEpoch:1,worldRevision:1},
      types,clock,isCurrent:()=>true,validateRead:c=>c.sessionRef===sessionRef});
    t.after(()=>{store.dispose();});
    let sequence=0;
    /** @param {number} entityId */
    function spawn(entityId){
      const name=entityId<=2?'minecraft:cow':'minecraft:sheep';
      const type=Array.from({length:types.typeCount},(_,i)=>types.typeById(i)).find(row=>row.name===name);
      assert.ok(type);
      const objectUUID='01234567-89ab-4cde-8123-'+String(++sequence).padStart(12,'0');
      store.apply(entityNetworkPacketInput('spawn_entity',{entityId,type:type.typeId,objectUUID,x:entityId,y:64,z:0,
        yaw:0,pitch:0,headPitch:0,objectData:0,velocity:{x:0,y:0,z:0}},sequence));
    }
    for(const id of [1,2,3,4])spawn(id);
    const rows=store.snapshot().entities.map(row=>({entityRef:bot.name+'-'+row.entityId,id:row.entityId,
      species:row.type.name,incarnation:row.incarnation,position:row.targetPosition}));
    replace.set(bot.name,()=>{
      store.apply(entityNetworkPacketInput('entity_destroy',{entityIds:[2]},++sequence));spawn(2);
    });
    /** @type {import('../src/contracts/entity-observation.js').EntityObservationPort} */
    const observations={
      resolveVisible:ref=>rows.find(row=>row.entityRef===ref)??null,
      list:({radius,shape,species})=>({center:{x:0,y:64,z:0},dimension:'minecraft:overworld',shape,radius,verticalRadius:radius,
        status:'found',nextCursor:null,coverage:{strategy:'direct_line_of_sight',complete:true,truncated:false,reasons:[]},
        entities:rows.filter(row=>row.position.x<=radius&&(!species||row.species===species))
          .map(({entityRef,species,position})=>({entityRef,species,position,category:'mob',name:null,item:null}))}),
      read:()=>assert.fail(),dispose(){}
    };
    /** @type {Actions} */
    const entityActions={prepare(input){
      prepared.push(input);
      return async(context,visible)=>{
        const result=selectBreedingPair(input,context,visible,{entityPort:store});
        if(!result.ok)return breedingResult(initialEntity(input),result.reason);
        selected.push([context.authorizationScope.botRef,result.first.entityRef,result.second.entityRef]);
        return feed(input,result.first.entityRef);
      };
    }};
    Object.assign(bot,{entityActions,openEntityObservation:()=>observations,
      itemActions:{currentWindowGeneration:()=>generation},inventoryActions:{currentWindowRef:()=>opened}});
  }
  const signal=new AbortController().signal;
  /** @param {string} name @param {object} input @param {string} [requestKey] */
  const call=async(name,input,requestKey='call-'+(++serial))=>
    /** @type {any} */(await game.application.call(name,input,{requestKey,signal}));
  /** @param {object} fields @param {string} [key] */
  const breed=(fields,key)=>call(tool,{intent:'breed',...fields},key);
  /** @param {string} operationRef @param {string} [roleRef] */
  const status=async(operationRef,roleRef)=>(await call('inspect_operations',
    {intent:'status',operationRef,...(roleRef?{roleRef}:{})})).data.operation;
  return {clock,call,breed,status,prepared,selected,replaceMate:()=>replace.get('A')?.(),
    replaceWindow:()=>{generation++;},window:(/** @type {string|null} */ ref)=>{opened=ref;}};
}

test('两个角色的同号亲本不可混用，重放不重复投喂，替换第二个引用也会冲突',async t=>{
  const f=fixture(t),[a,b]=(await f.call('get_game_context',{intent:'roles'})).data.roles;
  const input={...pair,roleRef:a.roleRef,hand:'off',from:9,fixedPosition:true};
  const receipt=await f.breed(input,'pair');assert.equal(receipt.kind,'accepted');
  assert.deepEqual(await f.breed(input,'pair'),receipt);
  await turn();
  const done=await f.status(receipt.operation.ref,a.roleRef);
  assert.deepEqual([done.state,done.outcome,done.data.entityRef,done.data.handStatus],['completed','achieved','A-1','restored']);
  await assert.rejects(f.status(receipt.operation.ref,b.roleRef),{code:'operationNotFound'});
  await assert.rejects(f.breed({...input,mateRef:'B-2'},'pair'),{code:'requestConflict'});
  assert.deepEqual(f.prepared,[{intent:'breed',...pair,item:wheat,nearest:undefined,radius:8,
    hand:'off',from:9,currentHand:undefined,fixedPosition:true}]);
  assert.ok(Object.isFrozen(f.prepared[0]));
  const mixed=await f.breed({...input,mateRef:'B-2'});await turn();
  assert.equal((await f.status(mixed.operation.ref)).data.reason,'changed');
  const nearest=await f.breed({roleRef:b.roleRef,nearest:'sheep',radius:4,currentHand:true});await turn();
  assert.equal((await f.status(nearest.operation.ref,b.roleRef)).outcome,'achieved');
  assert.deepEqual(f.selected,[['A','A-1','A-2'],['B','B-3','B-4']]);
});

test('排队中换窗、同号换代、原窗口未关或亲本同号重生均不得投喂',async t=>{
  const f=fixture(t);
  for(const mode of ['opened','changed','generation','mate']){
    if(mode==='opened')f.window('window');
    await f.call('wait_for',{intent:'duration',durationMs:20});await turn();
    const {operation}=await f.breed(pair);
    assert.equal((await f.status(operation.ref)).state,'queued');
    if(mode==='changed')f.window('other');
    if(mode==='generation')f.replaceWindow();
    if(mode==='mate')f.replaceMate();
    f.clock.advanceTo(f.clock.nowMonoMs()+20);await turn();
    const op=await f.status(operation.ref);
    assert.deepEqual([op.outcome,op.data.reason,op.data.sentToServer,op.data.confirmedCount,op.data.consumedCount],
      ['unmet',mode==='mate'?'changed':'windowChanged',false,0,0],mode);
    f.window(null);
  }
  assert.equal(f.selected.length,0);
  const {operation}=await f.breed({nearest:'sheep',radius:4});await turn();
  assert.equal((await f.status(operation.ref)).outcome,'achieved');
});

test('材料不足、只投喂一次、投喂两次未见幼体和确认幼体的回执分别保留',async t=>{
  let stage=0;
  const f=fixture(t,(input,ref)=>{
    const data=born(input,ref);
    if(stage===0)return breedingResult(initialEntity(input),'itemNotFound');
    if(stage===1)return breedingResult({...data,changed:false,confirmedCount:1,consumedCount:1},'stopped');
    if(stage===2)return breedingResult({...data,changed:null},'waiting');
    return breedingResult(data,null);
  });
  for(const [outcome,count,changed,reason] of /** @type {const} */([
    ['unmet',0,false,'itemNotFound'],['partial',1,false,'stopped'],['unknown',2,null,'waiting'],['achieved',2,true,null]
  ])){
    const {operation}=await f.breed(pair);await turn();
    const op=await f.status(operation.ref),data=op.data;
    assert.deepEqual([op.outcome,data.item,data.sentToServer,data.confirmedCount,data.consumedCount,data.changed,data.reason],
      [outcome,wheat,count>0,count,count,changed,reason]);
    assert.ok(data.message.startsWith('已确认投喂 '+count+' 次。'));
    if(changed)assert.match(data.message,/新生的同种幼体/);
    else assert.doesNotMatch(data.message,/已观察到/);
    stage++;
  }
});

test('展示小麦和投喂亲本不能互认，缺少两次投喂或幼体证据不得报完成',()=>{
  const input=entityRequest({intent:'breed',...pair}),facts=born(input,pair.entityRef);
  const breed=breedingResult(facts,null);
  const display=entityResult({...facts,confirmedCount:1,consumedCount:1},null);
  const result={kind:'result',operation:{ref:'op',state:'completed'},outcome:'achieved'};
  for(const [intent,other,action] of /** @type {const} */([['breed','display',breed],['display','breed',display]])){
    const value={...result,data:action.data};
    assert.doesNotThrow(()=>validatePlayerResult(tool,value,intent));
    assert.throws(()=>validatePlayerResult(tool,value,other));
  }
  for(const change of [{confirmedCount:1},{consumedCount:1},{changed:null},{changed:false},{item:'minecraft:apple'},
    {handStatus:'changed'},{durabilityUsed:1},{message:null},{mateRef:pair.mateRef}]){
    assert.throws(()=>validatePlayerResult(tool,{...result,data:{.../** @type {Data} */(breed.data),...change}},'breed'));
  }
});
