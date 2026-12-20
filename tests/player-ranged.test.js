import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as turn } from 'node:timers/promises';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { getPlayerToolSpecs, validatePlayerParameters } from '../src/application/playerTools.js';
import { validatePlayerResult } from '../src/application/playerResults.js';
import { initialRanged, matchesRanged, rangedRequest, rangedResult } from '../src/contracts/ranged.js';
import { FakeClock } from './helpers/fakeClock.js';
import { playerApplicationFixture } from './helpers/playerApplication.js';

/** @typedef {import('../src/contracts/ranged.js').RangedRequest} Request */
/** @typedef {import('../src/contracts/combat.js').CombatData} Data */
/** @typedef {NonNullable<import('../src/contracts/player-application.js').OwnedPlayerBot['launcherActions']>} Actions */

const entityRef='cow-A',operationRef='held',point={x:8.5,y:17,z:11.5};
const bow='minecraft:bow',crossbow='minecraft:crossbow',trident='minecraft:trident',arrow='minecraft:arrow';

test('两种目录帧与实际入口一致限制四个远程阶段、射击目标、来源与弹药',()=>{
  for(const maxBytes of [15744,65536]){
    const spec=getPlayerToolSpecs({maxBytes}).find(t=>t.name==='combat');assert.ok(spec);
    const accepts=new Ajv2020({strict:true}).compile(spec.inputSchema);
    /** @param {object} input */
    function reject(input){
      assert.equal(accepts(input),false,JSON.stringify(input));
      assert.throws(()=>validatePlayerParameters(input,'combat'),{code:'invalidParameters'},JSON.stringify(input));
    }
    const targets=[{entityRef},{nearest:'cow',goal:'hit',radius:1},{...point,goal:'launch',radius:16},
      {x:8,y:17,z:11,face:'up'}];
    for(const intent of ['load','charge','release','projectile']){
      const shooting=intent==='release'||intent==='projectile';
      for(const aim of shooting?targets:[{}]){
        const allowed=intent==='load'?[{weapon:'crossbow',ammunition:'arrow',ammoSlot:45,from:9}]:
          intent==='charge'?[{weapon:'bow',ammunition:arrow,ammoSlot:9,leaseMs:1},{weapon:trident,leaseMs:120000}]:
          intent==='release'?[{operationRef},{weapon:bow,operationRef},{weapon:trident,operationRef},{weapon:crossbow,from:45}]:
          [{weapon:'bow',fixedPosition:true,ammoSlot:9},{weapon:trident,currentHand:true},{weapon:crossbow,ammunition:arrow}];
        for(const fields of [{},{hand:'main',timeoutMs:120000,currentHand:true},...allowed]){
          const input={intent,...aim,...fields};
          assert.ok(accepts(input),JSON.stringify([input,accepts.errors]));
          assert.ok(Object.isFrozen(validatePlayerParameters(input,'combat')));
        }
      }
      const aim=shooting?{entityRef}:{};
      for(const extra of [{hand:'off'},{from:8},{from:46},{from:9,currentHand:true},{weapon:'iron_sword'},
        {ammunition:'spectral_arrow'},{ammoSlot:46},{timeoutMs:1},{leaseMs:0},{token:'extra'},{count:1}])
        reject({intent,...aim,...extra});
      if(shooting){
        for(const bad of [{},{x:1},{y:2,z:3},{entityRef,y:2},{entityRef,...point},{entityRef,nearest:'cow'},
          {nearest:'player'},{entityRef:'x'.repeat(65)},{...point,face:'up'},{nearest:'cow',face:'east'},
          {...point,goal:'hit'},{entityRef,radius:17},{entityRef,goal:'damage'}])reject({intent,...bad});
      }else for(const extra of [{entityRef},{nearest:'cow'},point,{goal:'launch'},{operationRef}])reject({intent,...extra});
    }
    for(const extra of [{operationRef,currentHand:false},{operationRef,from:36},{weapon:'crossbow',operationRef},
      {weapon:'bow'},{weapon:trident},{ammunition:'arrow'},{fixedPosition:true}])reject({intent:'release',entityRef,...extra});
    for(const extra of [{ammoSlot:40},{ammunition:arrow}]){
      reject({intent:'charge',weapon:trident,...extra});reject({intent:'projectile',weapon:trident,entityRef,...extra});
    }
    reject({intent:'load',weapon:'bow'});reject({intent:'charge',weapon:crossbow});
    reject({intent:'projectile',operationRef,entityRef});
  }
  assert.equal(rangedRequest({intent:'projectile',entityRef}).goal,'hit');
  assert.equal(rangedRequest({intent:'release',entityRef,operationRef}).goal,'launch');
  assert.equal(rangedRequest({intent:'projectile',...point}).goal,'launch');
  assert.equal(rangedRequest({intent:'projectile',entityRef}).fixedPosition,false);
  assert.equal(rangedRequest({intent:'charge'}).weapon,bow);
});

/** @param {Request} input @returns {Data} */
function finish(input){
  const {intent}=input,weapon=input.weapon??bow;
  const shoot=intent==='release'||intent==='projectile',hit=shoot&&!input.point;
  return {...initialRanged(input),weapon,item:weapon===trident?trident:arrow,
    entityRef:hit?input.entityRef??entityRef:null,charged:true,started:intent!=='release',loaded:weapon===crossbow?!shoot:null,
    released:shoot,attackCount:Number(shoot),hitCount:Number(hit),consumedCount:intent==='charge'?0:1,
    sentToServer:true,damage:hit?4:shoot?null:0,dead:hit?false:null,defeated:hit?false:null,
    durabilityUsed:!shoot?0:weapon===trident?null:1};
}

test('装填、保持、实际发射、命中与损耗各自取证，原武器或目标不能替换',()=>{
  const inputs=[{intent:'load'},{intent:'charge'},{intent:'release',entityRef},
    {intent:'release',weapon:trident,operationRef,...point},{intent:'projectile',weapon:bow,nearest:'cow'},
    {intent:'projectile',weapon:crossbow,entityRef},{intent:'projectile',weapon:trident,entityRef}];
  for(const args of inputs){
    const request=rangedRequest(args),data=finish(request);
    const value={kind:'result',operation:{ref:'op',state:'completed'},outcome:'achieved',data};
    assert.doesNotThrow(()=>validatePlayerResult('combat',value,request.intent));
    assert.ok(matchesRanged(data,'achieved',request));
    const shot=data.attackCount===1;
    for(const edits of [{charged:false},{hand:'off'},{item:null},{hitPoint:point},{sentToServer:null},
      {durabilityUsed:2},{attackCount:2},{hitCount:2},{consumedCount:null},{sourceId:20},{defeated:true,dead:false},
      {handStatus:'unknown'},...(shot?[{released:false},{released:null},{consumedCount:0},{durabilityUsed:0}]:
        [{released:true},{dead:true},{damage:1},{started:false}])])
      assert.throws(()=>validatePlayerResult('combat',{...value,data:{...data,...edits}},request.intent),JSON.stringify([args,edits]));
    if(request.entityRef)assert.equal(matchesRanged({...data,entityRef:'another'},'achieved',request),false);
    if(request.weapon)assert.equal(matchesRanged(data,'achieved',{...request,weapon:'minecraft:other'}),false);
  }
  const load=rangedRequest({intent:'load'}),already={...finish(load),started:false,sentToServer:false,consumedCount:0};
  assert.ok(matchesRanged(already,'achieved',load));
  assert.equal(matchesRanged(already,'achieved',{...load,ammoSlot:9}),false);
  assert.equal(matchesRanged(already,'achieved',{...load,intent:'charge'}),false);
  const hit=rangedRequest({intent:'projectile',weapon:bow,entityRef});
  const fired={...finish(hit),hitCount:0,damage:null,dead:null,defeated:null};
  assert.equal(matchesRanged(fired,'achieved',hit),false);
  assert.ok(matchesRanged(fired,'achieved',{...hit,goal:'launch'}));
  const unknown=rangedResult({...fired,released:null,consumedCount:null,durabilityUsed:null},'unconfirmed');
  assert.ok(matchesRanged(/** @type {Data} */(unknown.data),'unknown',hit));
  assert.equal(matchesRanged({...fired,damage:0},'achieved',{...hit,goal:'launch'}),false);
  assert.equal(matchesRanged(finish(hit),'achieved',{...hit,from:9}),false);
});

test('原快捷栏未同步时保留已确认发射和消耗，不能写成已还原或未变化',()=>{
  const request=rangedRequest({intent:'projectile',from:37,weapon:bow,...point});
  const result=rangedResult({...finish(request),handStatus:'unknown'},'originalSelectionUnknown');
  const data=/** @type {Data} */(result.data);
  assert.equal(result.outcome,'unknown');
  assert.deepEqual([data.released,data.attackCount,data.consumedCount,data.durabilityUsed],[true,1,1,1]);
  assert.ok(matchesRanged(data,'unknown',request));
  for(const handStatus of /** @type {const} */(['restored','unchanged','changed']))
    assert.equal(matchesRanged({...data,handStatus},'partial',request),false);
  assert.equal(matchesRanged(data,'unknown',{...request,from:undefined,currentHand:true}),false);
  assert.ok(matchesRanged({...finish(request),handStatus:'restored'},'achieved',request));
});

test('蓄力归属随角色和操作保留，已读后新出手沿用原武器，同键只重放原受理',async t=>{
  const app=playerApplicationFixture({clock:new FakeClock(),maxRetained:32});t.after(app.close);
  let calls=0,serial=0;
  for(const bot of app.bots){
    /** @type {object|null} */let held=null;
    /** @type {Actions} */
    const actions={
      prepare(input,owner){
        return async()=>{
          calls++;
          if(input.intent==='charge')held=owner;
          else{
            assert.equal(input.weapon,trident);
            assert.equal(held,owner);held=null;
          }
          return rangedResult(finish(input),null);
        };
      },
      holds:owner=>!!held&&held===owner,
      stop:async(owner,hand)=>{if(held!==owner||hand==='off')return false;held=null;return true;},
      canCancel:()=>false
    };
    Object.assign(bot,{launcherActions:actions,
      openEntityObservation:()=>({list:()=>assert.fail(),resolveVisible:()=>assert.fail(),dispose(){}}),
      itemActions:{currentWindowGeneration:()=>1},inventoryActions:{currentWindowRef:()=>null}});
  }
  /** @param {string} name @param {object} args @param {string} [key] */
  const call=async(name,args,key='p'+ ++serial)=>/** @type {any} */(await app.application.call(name,args,
    {requestKey:key,signal:new AbortController().signal}));
  const [a,b]=(await call('get_game_context',{intent:'roles'})).data.roles;
  const roleRef=a.roleRef,charge={intent:'charge',weapon:'trident',roleRef};
  const first=await call('combat',charge,'draw'),ref=first.operation.ref;
  await turn();
  assert.deepEqual(await call('combat',{...charge,weapon:trident},'draw'),first);
  const ack=await call('inspect_operations',{intent:'status',operationRef:ref,acknowledgeTerminal:true,roleRef});
  assert.equal(ack.data.acknowledged,true);
  const args={intent:'release',operationRef:ref,entityRef,roleRef,goal:'hit'};
  await assert.rejects(call('combat',{...args,weapon:bow}),{code:'invalidParameters'});
  await assert.rejects(call('combat',{...args,roleRef:b.roleRef}),{code:'operationNotFound'});
  const wrong=await call('control_operations',{intent:'release_item',operationRef:ref,roleRef,hand:'off'});
  assert.equal(wrong.data.changed,false);
  const shot=await call('combat',args,'fire');await turn();
  const operation=(await call('inspect_operations',{intent:'status',operationRef:shot.operation.ref,roleRef})).data.operation;
  assert.equal(operation.outcome,'achieved');assert.equal(operation.data.weapon,trident);
  assert.deepEqual(await call('combat',args,'fire'),shot);
  await assert.rejects(call('combat',{...args,entityRef:'other'},'fire'),{code:'requestConflict'});
  await assert.rejects(call('combat',args),{code:'operationNotFound'});
  assert.equal(calls,2);
});
