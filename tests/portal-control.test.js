import test from 'node:test';
import assert from 'node:assert/strict';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { createActionResult } from '../src/contracts/action-result.js';
import { getPlayerToolSpecs, validatePlayerParameters } from '../src/application/playerTools.js';
import { createPortalControl, walkingPortal } from '../src/bootstrap/portalControl.js';
import { portalArrivalMessage } from '../src/contracts/portal.js';
import { FakeClock } from './helpers/fakeClock.js';
import { playerApplicationFixture } from './helpers/playerApplication.js';

/** @typedef {import('../src/contracts/kernel.js').ActionContext} Context */
/** @typedef {Parameters<typeof createPortalControl>[0]} Ports */
const target={x:8,y:17,z:11},feet={x:8.5,y:17,z:11.5},exit={x:4.25,y:65,z:7.5};
const overworld='minecraft:overworld',nether='minecraft:the_nether';

test('传送门目标按底格锁定三轴，普通步行不接受目标维度或原地通行',()=>{
  const input={intent:'portal'};
  for(const maxBytes of [15744,65536]){
    const spec=getPlayerToolSpecs({maxBytes}).find(t=>t.name==='navigate');assert.ok(spec);
    const valid=new Ajv2020({strict:true}).compile(spec.inputSchema);
    for(const args of [input,{...input,...target},{...input,fixedPosition:true,dimension:nether,timeoutMs:15000},
        {...input,dimension:overworld,replaceOperationRef:'follow'}]){
      assert.ok(valid(args),JSON.stringify(valid.errors));assert.deepEqual(validatePlayerParameters(args,'navigate'),args);
    }
    for(const args of [{...input,dimension:'minecraft:the_end'},{...input,...target,x:8.5},{...input,x:1,y:2},
      {...input,z:4},{...input,distance:2},{...input,command:'go'},{intent:'reach',...target,dimension:nether}]){
      assert.equal(valid(args),false);assert.throws(()=>validatePlayerParameters(args,'navigate'),{code:'invalidParameters'});
    }
  }
});

test('传送门重读保留本次真实出口，缩放位置、其他维度或未经接收的回执不可当作抵达',async t=>{
  const f=playerApplicationFixture();t.after(f.close);
  let visits=0;
  const input={intent:'portal',...target,dimension:nether};
  const call=(/** @type {string} */ name,/** @type {object} */ args,/** @type {string} */ requestKey)=>
    /** @type {Promise<any>} */(f.application.call(name,args,{signal:new AbortController().signal,requestKey}));
  for(const phase of ['ok','scaled','wrong','missing']){
    Object.assign(f.bots[0],{motionControl:{portal:async(/** @type {import('../src/contracts/portal.js').PortalRequest} */ request,
      /** @type {Context} */ _,/** @type {import('../src/contracts/portal.js').ReceiveArrival} */ receive)=>{
      visits++;assert.deepEqual(request.target,target);assert.equal(request.dimension,nether);
      if(phase!=='missing'){
        assert.equal(receive(overworld,exit),false);assert.equal(receive(nether,exit),true);assert.equal(receive(nether,exit),false);
      }
      return createActionResult('achieved',{arrived:true,position:phase==='scaled'?{x:1,y:17,z:1}:exit,
        sentToServer:true,message:portalArrivalMessage(phase==='wrong'?overworld:nether)});
    }}});
    const first=await call('navigate',input,'gate-'+phase);assert.equal(first.kind,'accepted');
    await new Promise(resolve=>setImmediate(resolve));
    const status={intent:'status',operationRef:first.operation.ref};
    if(phase==='ok'){
      const result=await call('inspect_operations',status,'read-ok');
      assert.deepEqual(result.data.operation.data.position,exit);
      assert.deepEqual(await call('navigate',input,'gate-ok'),first);
      await assert.rejects(call('navigate',{...input,x:9},'gate-ok'),{code:'requestConflict'});
    }else await assert.rejects(call('inspect_operations',status,'read-'+phase),{code:'invalidResult'});
  }
  assert.equal(visits,4);
});

function fixture(){
  const clock=new FakeClock(),interrupt=new AbortController();
  const scope={sessionRef:'connection',epoch:2,dimensionEpoch:3,configurationEpoch:4,entityRevision:5};
  const context=/** @type {Context} */(/** @type {unknown} */({...scope,clock,operationRef:'cross',
    deadlineMonoMs:1000,signal:interrupt.signal,executionGeneration:6}));
  const session={...scope,state:'ready',isolated:false,dimensionRef:overworld,executionGeneration:6};
  const before={scope,identity:{entityId:3,resolvedDimension:{dimensionRef:overworld}},deathObserved:false,
    abilities:{gamemode:0},coverage:{player:true},position:{position:feet,lastCorrection:{sequence:8},replyCompleted:true}};
  const change={before,destination:nether,sequence:20};
  const correction={...exit,sequence:24,teleportId:3,flags:0};
  const after={...before,scope:{...scope,dimensionEpoch:4,entityRevision:6},
    identity:{entityId:3,resolvedDimension:{dimensionRef:nether}},position:{position:exit,lastCorrection:{...correction},replyCompleted:true}};
  let entry=true,released=0,received=0;
  const domain=/** @type {NonNullable<ReturnType<Ports['getDomain']>>} */(/** @type {unknown} */({
    playerPort:{snapshot:()=>entry?before:after},entityPort:{passenger:()=>null},inventoryPort:{window:()=>({window:null})},
    applyingDimensionChange:()=>change,applyingPositionCorrection:()=>correction,
    worldPort:{readBlock:()=>({epoch:2,dimensionEpoch:3,stateRevision:1,value:{stateId:33,rule:{name:'minecraft:nether_portal'}}})}
  }));
  const port=createPortalControl(/** @type {Ports} */(/** @type {unknown} */({
    getSession:()=>session,getDomain:()=>domain,validate:()=>({valid:!interrupt.signal.aborted}),motion:()=>({lastSent:feet}),
    subscribe:()=>()=>{},onReady:()=>()=>{},own:()=>{},disown:()=>{},reach:async()=>assert.fail('本例已经站在门内'),
    controls:{acquire:()=>({status:'granted',lease:{state:'granted',ownerOperationRef:'cross',expiresAtMonoMs:1000}}),release:()=>{released++;}}
  })));
  const run=port.traverse({target,fixedPosition:true,dimension:nether},context,(key,point)=>{
    assert.equal(key,nether);assert.deepEqual(point,exit);received++;return true;
  });
  assert.ok(walkingPortal(context));assert.equal(walkingPortal({...context}),undefined);
  function transfer(){
    Object.assign(session,{state:'synchronizing',dimensionEpoch:4,executionGeneration:7,dimensionRef:null});
    const receipt=port.observeTransition(context);entry=false;
    interrupt.abort('dimensionChange');return receipt;
  }
  function ready(){session.state='ready';session.dimensionRef=nether;}
  return {context,clock,port,domain,run,transfer,ready,session,after,before,change,correction,
    counts:()=>[released,received]};
}

test('维度交接只接收新实体第一次绝对校正，回复完成前不交付出口',async()=>{
  for(const phase of ['ok','relative','same','old','entity','connection','correction','deadline']){
    const f=fixture(),plan=f.transfer();assert.ok(plan);
    const result=await f.run;assert.equal(result,plan.entered);assert.equal(f.clock.pendingCount,0);
    assert.equal(walkingPortal(f.context),undefined);
    assert.equal(plan.poll(),null);
    f.session.executionGeneration++;
    if(phase==='relative')f.correction.flags=1;
    if(phase==='old')f.correction.sequence=19;
    if(phase==='old'||phase==='relative'){assert.equal(plan.arrival(),false);assert.deepEqual(f.counts(),[1,0]);continue;}
    assert.equal(plan.arrival(),true);assert.equal(plan.arrival(),false);assert.equal(plan.poll(),null);f.ready();
    if(phase==='connection')f.session.epoch++;
    if(phase==='entity')f.after.scope.entityRevision++;
    if(phase==='same')f.session.dimensionRef=overworld;
    if(phase==='correction')f.after.position.lastCorrection.x++;
    if(phase==='deadline')f.clock.advanceTo(1000);
    if(phase==='ok'){
      f.after.position.replyCompleted=false;assert.equal(plan.poll(),null);
      f.after.position.replyCompleted=true;
      const arrival=plan.poll();assert.equal(arrival?.outcome,'achieved');
      assert.deepEqual(f.counts(),[1,0]);assert.ok(arrival);
      assert.equal(plan.commit({...arrival}),false);assert.equal(plan.commit(arrival),true);
      assert.equal(plan.commit(arrival),false);assert.deepEqual(f.counts(),[1,1]);
    }else{assert.throws(()=>plan.poll());assert.deepEqual(f.counts(),[1,0]);}
  }
});

test('过门期间变更门框、脚位失配、旧采样、死亡或错误维度都不交接观察权',async()=>{
  for(const phase of ['block','column','moved','old','death','wrong']){
    const f=fixture();
    if(phase==='block')f.port.observeBlocks(f.domain,/** @type {any} */([{position:{...target,y:18},stateId:1},{position:target,stateId:33}]));
    if(phase==='column')f.port.observeColumn(f.domain,0,0);
    if(phase==='old')f.clock.advanceTo(300);
    if(phase==='moved')f.before.position.position={...feet,x:5};
    if(phase==='death')f.before.deathObserved=true;
    if(phase==='wrong')f.change.destination=overworld;
    assert.equal(f.transfer(),null,phase);assert.notEqual((await f.run).outcome,'achieved');
    assert.deepEqual(f.counts(),[1,0]);assert.equal(f.clock.pendingCount,0);
  }
});
