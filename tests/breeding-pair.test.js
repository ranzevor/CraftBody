import test from 'node:test';
import assert from 'node:assert/strict';
import { breedingPairCurrent, selectBreedingPair } from '../src/bootstrap/breedingPair.js';
import { createBreedingControl } from '../src/bootstrap/breedingControl.js';
import { defaultPlayerStack } from '../src/bootstrap/defaultItemStack.js';
import { playerWindowLayout } from '../src/inventory/windowLayout.js';
import { initialEntity,entityRequest,entityResult,matchesEntity } from '../src/contracts/entity-care.js';
import { FakeClock } from './helpers/fakeClock.js';

/** @typedef {import('../src/contracts/entity-network.js').EntityNetworkRecord} Entity */
/** @typedef {import('../src/contracts/entity-network.js').EntityNetworkSnapshot} Network */
/** @typedef {import('../src/contracts/kernel.js').ActionContext} Context */
/** @typedef {import('../src/contracts/mount.js').MountObservations} Observations */
/** @typedef {Parameters<typeof selectBreedingPair>[0]} Request */
const center={x:0,y:64,z:0},binding={sessionRef:'herd',epoch:2,configurationEpoch:3,dimensionEpoch:4,worldRevision:5};
const exact={entityRef:'mob-1',mateRef:'mob-2',radius:8};

/** @param {number} id @param {number} x @param {{species?:string,baby?:boolean,health?:number,z?:number,y?:number,incarnation?:number}} [options]
 * @returns {Entity} */
function animal(id,x,{species='cow',baby,health,z=0,y=64,incarnation=id}={}){
  const position={x,y,z},typeId=species==='cow'?1:species==='sheep'?2:3;
  return {entityId:id,incarnation,wireTypeId:typeId,uuid:null,
    type:{typeId,name:'minecraft:'+species,width:0.9,height:1.4,fixed:false},targetPosition:position,deltaBase:position,
    positionSequence:9,rotationSequence:null,rotation:null,velocity:null,onGround:true,spawnData:null,experience:null,passengerInput:null,
    metadata:[...baby===undefined?[]:[{key:16,type:'boolean',value:baby,sequence:9,entryOrdinal:0}],
      ...health===undefined?[]:[{key:9,type:'float',value:health,sequence:9,entryOrdinal:1}]],
    attributeInput:null,lastSequence:9};
}

/** @param {Entity[]} rows @param {number[][]} [pages] */
function fixture(rows,pages=[rows.map(e=>e.entityId)]){
  const clock=new FakeClock(),controller=new AbortController();
  /** @type {Context} */const context={...binding,clock,signal:controller.signal,executionGeneration:1,deadlineMonoMs:500,
    operationDeadlineMonoMs:500,authorizationScope:{botRef:'herd',permissions:['observe','interact']},
    operationRef:'breed',contextRef:'breed-owner',parentContextRef:null};
  /** @type {Network} */const network={binding,revision:5,lastSequence:9,entities:rows};
  /** @type {unknown[]} */const searches=[];
  const domain={entityPort:{readSnapshot:(/** @type {Context} */ ctx)=>{assert.equal(ctx,context);return {value:network};}}};
  /** @type {Observations} */const observations={
    resolve(ref){
      const row=rows.find(e=>'mob-'+e.entityId===ref);
      return row?{id:row.entityId,entityRef:ref,incarnation:row.incarnation,species:row.type.name}:null;
    },
    list(request,signal,origin){
      assert.equal(signal,controller.signal);
      searches.push([origin,request.category,request.shape,request.radius,request.species,request.cursor]);
      const index=Number(request.cursor??0),more=index+1<pages.length;
      const entities=pages[index].map(id=>rows.find(e=>e.entityId===id)).flatMap(row=>
        !row||request.species&&request.species!==row.type.name?[]:[{entityRef:'mob-'+row.entityId,
          category:/** @type {const} */('mob'),species:row.type.name,name:null,item:null,position:row.targetPosition}]);
      return {center,dimension:'minecraft:overworld',status:entities.length?'found':'not_found',
        shape:'sphere',radius:request.radius,verticalRadius:request.radius,entities,nextCursor:more?String(index+1):null,
        coverage:{strategy:'direct_line_of_sight',complete:!more,truncated:more,reasons:more?['truncated']:[]}};
    }
  };
  /** @param {Request} [input] @param {Observations} [port] */
  function select(input={radius:16},port=observations){return selectBreedingPair(input,context,port,domain);}
  return {clock,controller,context,domain,observations,network,select,searches};
}

test('第二次投喂的写出与账本分开确认，临时还装未确认也保留同时到达的出生事实',async()=>{
  for(const mode of ['notSent','uncertain','unknownWrite','restore']){
    const first=animal(1,1),second=animal(2,2);
    const f=fixture([first,second]);
    let network=f.network;
    const domain=/** @type {import('../src/bootstrap/blockInteractionTransport.js').Domain} */(/** @type {unknown} */(
      {entityPort:{readSnapshot:()=>({value:network})}}));
    const scope={...binding,entityRevision:1},wheat=defaultPlayerStack('minecraft:wheat');assert.ok(wheat);
    /** @param {number} slot @returns {import('../src/contracts/player-inventory.js').InventorySlot} */
    const entry=slot=>({kind:slot===36?'resolved':'empty',value:slot===36?{...wheat,count:2}:null,reason:null,
      source:{kind:'windowItems',windowId:0,slot,stateId:1,sequence:1}});
    const control=createBreedingControl({getDomain:()=>domain,valid:()=>true,
      snapshot:()=>({scope,windowId:0,generation:1,stateId:1,lastSequence:1,lastFullSequence:1,layout:playerWindowLayout,
        slots:Array.from({length:46},(_,i)=>entry(i)),cursor:entry(-1)}),
      selection:()=>({scope,selected:0,source:'server',lastServerInput:null})});
    const input=entityRequest({...exact,intent:'breed',hand:'main'});let count=0;
    const result=await control.run(input,f.context,f.observations,async request=>{
      const base=initialEntity(request),part={...base,sentToServer:true,changed:true,consumedCount:1,confirmedCount:1};
      if(++count===1)return entityResult(part,null);
      if(mode==='notSent')return entityResult(base,'stopped');
      control.entered(f.context,10);
      if(mode==='unknownWrite')return entityResult({...base,sentToServer:null,changed:null,consumedCount:null,durabilityUsed:null},'unconfirmed');
      control.event(domain,2,18,11);
      if(mode==='uncertain')return entityResult({...part,confirmedCount:0},'unconfirmed');
      control.event(domain,1,18,12);
      const calf={...animal(3,1),positionSequence:13,lastSequence:13};
      network={...network,revision:6,lastSequence:13,entities:[first,second,calf]};control.spawn(domain,3,13);
      network={...network,revision:7,lastSequence:14,entities:[first,second,{...calf,lastSequence:14,
        metadata:[{key:16,type:'boolean',value:true,sequence:14,entryOrdinal:0}]}]};
      return entityResult({...part,handStatus:'unknown'},'restoreFailed');
    });
    const data=/** @type {import('../src/contracts/entity-care.js').EntityData} */(result.data);
    assert.equal(count,2);assert.equal(result.outcome,mode==='notSent'?'partial':'unknown');
    assert.equal(data.changed,mode==='notSent'?false:mode==='restore'?true:null);
    assert.equal(data.consumedCount,mode==='notSent'?1:mode==='unknownWrite'?null:2);
    assert.equal(data.confirmedCount,mode==='restore'?2:1);
    assert.ok(matchesEntity(data,result.outcome,input));
  }
});

test('精确双引用保持指定顺序，不因半径重选，不接受单引用或两个引用指向同一实例',()=>{
  const f=fixture([animal(1,3),animal(2,6)]);
  const result=f.select({entityRef:'mob-2',mateRef:'mob-1',radius:1});
  assert.ok(result.ok);assert.deepEqual([result.first.id,result.second.id],[2,1]);
  assert.deepEqual(f.searches,[]);
  for(const fields of [{entityRef:'mob-1'},{mateRef:'mob-2'}])
    assert.deepEqual(f.select({radius:8,...fields}),{ok:false,reason:'unsupported'});
  assert.deepEqual(f.select({...exact,mateRef:'mob-1'}),{ok:false,reason:'ambiguous'});
  assert.deepEqual(f.select(exact,{...f.observations,resolve:ref=>({entityRef:ref,id:1,incarnation:1,species:'minecraft:cow'})}),
    {ok:false,reason:'ambiguous'});
  assert.deepEqual(f.select({...exact,mateRef:'gone'}),{ok:false,reason:'changed'});
  assert.deepEqual(fixture([animal(1,2),animal(2,4,{species:'sheep'})]).select(exact),{ok:false,reason:'unsupported'});
});

test('按脚位完整翻页，跳过幼体、死亡个体和不成对的物种，筛选条件贯穿每页',()=>{
  const f=fixture([animal(1,1),animal(2,2,{species:'sheep',baby:true}),animal(3,3,{species:'sheep',health:0}),
    animal(4,4,{species:'sheep',baby:false}),animal(5,5,{species:'sheep',health:6})],[[1,2],[3,4],[5]]);
  const result=f.select();assert.ok(result.ok);
  assert.deepEqual([result.first.id,result.second.id],[4,5]);
  assert.equal(f.select({nearest:'sheep',radius:8}).ok,true);
  assert.deepEqual(f.searches.slice(3),[undefined,'1','2'].map(cursor=>['feet','mob','sphere',8,'minecraft:sheep',cursor]));
  assert.deepEqual(f.select({nearest:'cow',radius:8}),{ok:false,reason:'notFound'});
  assert.deepEqual(f.select({nearest:'pig',radius:8}),{ok:false,reason:'unsupported'});
});

test('按同种第一只和第二只的距离选对，下一页并列候选或两种同距配对都不以编号裁决',()=>{
  const rows=[animal(1,1),animal(2,3),animal(3,-1,{species:'sheep'}),animal(4,-2,{species:'sheep'})];
  const result=fixture(rows).select();assert.ok(result.ok);
  assert.deepEqual([result.first.id,result.second.id],[3,4]);
  const tied=fixture([...rows.slice(0,3),animal(4,-3,{species:'sheep'})],[[1,3],[2,4]]);
  assert.deepEqual(tied.select(),{ok:false,reason:'ambiguous'});
  const boundary=fixture([animal(1,8),animal(2,11),animal(3,-11)],[[1,2],[3]]);
  assert.deepEqual(boundary.select(),{ok:false,reason:'ambiguous'});assert.equal(boundary.searches.length,2);
  assert.ok(fixture([animal(1,1),animal(2,-1)]).select().ok);
});

test('亲本可相距六格，任一方八格内未在可见页列出的同种成体同样会干扰',()=>{
  const pair=[animal(1,1),animal(2,7)];
  assert.ok(fixture(pair).select(exact).ok);
  assert.deepEqual(fixture([pair[0],animal(2,7,{y:64.1})]).select(exact),{ok:false,reason:'separated'});
  for(const x of [-7,15]){
    const f=fixture([...pair,animal(3,x)],[[1,2]]);
    assert.deepEqual(f.select(),{ok:false,reason:'ambiguous'});
    assert.deepEqual(f.select(exact),{ok:false,reason:'ambiguous'});
  }
  for(const other of [animal(3,15.001),animal(3,2,{species:'sheep'}),animal(3,3,{baby:true}),animal(3,4,{health:0})])
    assert.ok(fixture([...pair,other],[[1,2]]).select().ok);
});

test('写出前只复核原亲本登记，拒绝同号重生、跨会话、年龄健康变化和第三只进入范围',()=>{
  const a=animal(1,1),b=animal(2,3),f=fixture([a,b]),selected=f.select(exact);
  assert.ok(selected.ok);
  const {first,second}=selected;
  assert.ok(breedingPairCurrent(first,second,f.network));
  assert.equal(breedingPairCurrent({...first},second,f.network),false);
  const moved={...f.network,revision:6,lastSequence:10,entities:[a,animal(2,5)]};
  assert.ok(breedingPairCurrent(first,second,moved));
  for(const changed of [{sessionRef:'elsewhere'},{epoch:8},{configurationEpoch:4},{dimensionEpoch:5},{worldRevision:7}])
    assert.equal(breedingPairCurrent(first,second,{...moved,binding:{...binding,...changed}}),false);
  for(const entities of [[a],[a,animal(2,4,{incarnation:8})],[a,animal(2,4,{species:'sheep'})],[a,animal(2,7.01)],
    [a,animal(2,4,{baby:true})],[a,animal(2,4,{health:0})],[a,animal(2,4,{health:NaN})],[a,b,animal(3,9)]])
    assert.equal(breedingPairCurrent(first,second,{...moved,entities}),false);
  const malformed={...b,metadata:[{key:16,type:'byte',value:0,sequence:9,entryOrdinal:0}]};
  assert.deepEqual(fixture([a,malformed]).select(exact),{ok:false,reason:'unsupported'});
  assert.deepEqual(fixture([a,b,{...malformed,entityId:4,incarnation:4}],[[1,2]]).select(),{ok:false,reason:'incomplete'});
});

test('分页缺失、游标循环、目标改代及中途停止时不发出亲本资格',()=>{
  const f=fixture([animal(1,2),animal(2,4)],[[1],[2]]);
  const {list,resolve}=f.observations;
  for(const mode of ['missing','cycle','center']){
    /** @type {Observations} */const port={resolve,list(...args){
      const page=list(...args);
      if(mode==='missing')return {...page,coverage:{...page.coverage,reasons:['not_loaded'],complete:false}};
      if(mode==='cycle')return {...page,nextCursor:'1'};
      return {...page,center:args[0].cursor?{...center,z:1}:center};
    }};
    assert.deepEqual(f.select({radius:8},port),{ok:false,reason:'incomplete'});
  }
  assert.deepEqual(f.select({radius:8},{list,resolve:ref=>({entityRef:ref,species:'minecraft:cow',id:1,incarnation:8})}),
    {ok:false,reason:'changed'});
  const wrong=selectBreedingPair(exact,{...f.context,sessionRef:'other'},f.observations,
    {entityPort:{readSnapshot:()=>({value:f.network})}});
  assert.deepEqual(wrong,{ok:false,reason:'changed'});
  assert.deepEqual(f.select({radius:8},{resolve,list(...args){const page=list(...args);f.controller.abort();return page;}}),
    {ok:false,reason:'stopped'});
  const expired=fixture([animal(1,2),animal(2,4)]);expired.clock.advanceTo(500);
  assert.deepEqual(expired.select(exact),{ok:false,reason:'stopped'});assert.deepEqual(expired.searches,[]);
});
