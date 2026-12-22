import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { minecraftBlockRules } from '../src/adapters/minecraft/blockRulesData.js';
import { minecraftEntityMath as trig, minecraftShulkerSupplier } from '../src/adapters/minecraft/entityCollisionData.js';
import { minecraftEntityTypes } from '../src/adapters/minecraft/entityTypeData.js';
import { entityNetworkPacketInput } from '../src/adapters/minecraft/entityNetworkPacketInput.js';
import { createOrderedPacketSender } from '../src/adapters/minecraft/orderedPacketSender.js';
import { createMountControl } from '../src/bootstrap/mountControl.js';
import { minecraftBuiltInRegistryCatalog } from '../src/adapters/minecraft/builtInRegistryData.js';
import { createPlayerInventory } from '../src/inventory/playerInventory.js';
import { menuWindowLayout } from '../src/inventory/windowLayout.js';
import { createActionResult } from '../src/contracts/action-result.js';
import { mountResult } from '../src/contracts/mount.js';
import { createEntityClientStore } from '../src/physics/entityClientStore.js';
import { FakeClock } from './helpers/fakeClock.js';

/** @typedef {Parameters<typeof createMountControl>[0]} Ports */
/** @typedef {import('../src/contracts/kernel.js').ActionContext} Context */
/** @typedef {import('../src/contracts/effects.js').EffectIntent} Intent */
/** @typedef {import('../src/contracts/mount.js').MountObservations} Observations */
/** @typedef {import('../src/contracts/mount.js').MountRequest} Request */
const turn=()=>new Promise(resolve=>setImmediate(resolve));
const dimension='minecraft:overworld',ref='boat-A',cart='minecart-B',horse='horse-C';
const air=minecraftBlockRules.stateByName?.('air'),stone=minecraftBlockRules.stateByName?.('stone');
assert.ok(air&&stone);

/** @param {import('node:test').TestContext} t @param {string} [mode] @param {'horse'|'donkey'|'mule'|'skeleton_horse'|'zombie_horse'|'camel'} [animal] */
function fixture(t,mode='direct',animal='horse'){
  const clock=new FakeClock(),operation=new AbortController(),life=new AbortController();
  const binding={sessionRef:'mount',epoch:1,configurationEpoch:1,dimensionEpoch:1,worldRevision:1};
  let scope={...binding,entityRevision:1},correction={sequence:0};
  /** @type {{sequence:number,x:number,y:number,z:number,flags:number}|null} */let correcting=null;
  const context={...binding,clock,signal:operation.signal,executionGeneration:1,contextRef:'mount-context',operationRef:'mount-op',
    parentContextRef:null,authorizationScope:{botRef:'bot',permissions:['observe','interact','window','view','motion']},
    deadlineMonoMs:mode==='short'?40:500,operationDeadlineMonoMs:500};
  const store=createEntityClientStore({binding,types:minecraftEntityTypes,clock,isCurrent:()=>true,validateRead:c=>c===context,
    localEntityId:7,math:trig,shulkerSupplier:minecraftShulkerSupplier});
  const client=store.clientPort;assert.ok(client);
  let sequence=0,window=1,lease=true,blocked=false,walks=0,writes=0,confirmed=0,queries=0;
  const state={submerged:false,busy:false,sneak:false,using:false,external:false,mode:0,available:true,reply:true};
  const cargo=mode.startsWith('cargo');
  const equine=mode.startsWith('horse')||mode.startsWith('camel'),species='minecraft:'+animal;
  const inventory=createPlayerInventory({scope:{sessionRef:'mount',epoch:1,configurationEpoch:1,dimensionEpoch:1,entityRevision:1},
    isCurrent:()=>true,windowLayout:id=>id===5?menuWindowLayout('minecraft:generic_9x3'):null,
    decodeItem:()=>({status:'complete',value:Object.freeze({id:'minecraft:wheat',count:1})})});
  const empty=()=>({itemCount:0});
  const food=(slot=36)=>inventory.applySetSlot({sequence:++sequence,windowId:0,stateId:2,slot,
    item:{itemCount:1,itemId:minecraftBuiltInRegistryCatalog.entriesByRegistry('minecraft:item')?.indexOf('minecraft:wheat')}});
  /** @param {number} slot @param {'server'|'sent'|'uncertain'} source */
  function select(slot,source){
    if(source==='server')inventory.applyHeldItemSlot({sequence:++sequence,slot});
    else assert.ok(inventory.selection.record(inventory.selection.read(),slot,source));
  }
  const aim={x:0.5,y:64,z:0.5,yaw:0,pitch:0},far=mode.startsWith('walk');
  const boat={x:0.5,y:64,z:far?6.5:mode==='cargoMove'?2.1:2.5},minecart={x:mode==='tie'?2.5:3,y:64,z:0.5};
  /** @param {string} name @param {Record<string,unknown>} params */
  const send=(name,params)=>store.apply(entityNetworkPacketInput(name,params,++sequence));
  /** @param {number} entityId */
  function spawn(entityId){
    const name=entityId===9?equine?species:cargo?'minecraft:chest_boat':'minecraft:boat':'minecraft:minecart';
    const entry=Array.from({length:130},(_,id)=>minecraftEntityTypes.typeById(id)).find(row=>row.name===name);
    assert.ok(entry);
    send('spawn_entity',{entityId,objectUUID:'01234567-89ab-4cde-8123-456789abcde'+entityId.toString(16),type:entry.typeId,
      ...(entityId===9?boat:minecart),yaw:0,pitch:0,headPitch:0,objectData:0,velocity:{x:0,y:0,z:0}});
  }
  spawn(9);spawn(10);
  /** @param {number} key @param {unknown} value @param {string} [type] */
  const horseField=(key,value,type='byte')=>send('entity_metadata',{entityId:9,metadata:[{key,type,value}]});
  if(equine){
    horseField(9,20,'float');horseField(17,animal==='camel'?4:6);
    inventory.applyWindowItems({sequence:++sequence,windowId:0,stateId:1,items:Array.from({length:46},empty),carriedItem:empty()});
    if(mode!=='horseInitial')select(0,'server');
  }
  const records=client.snapshot().entities;
  const domain=/** @type {NonNullable<ReturnType<Ports['getDomain']>>} */(/** @type {unknown} */({
    readWorldAge:()=>({age:100n,sequence}),
    playerPort:{snapshot:()=>({scope,identity:{entityId:7,resolvedDimension:{dimensionRef:dimension}},coverage:{player:true},
      deathObserved:false,abilities:{gamemode:state.mode},metadataFlags:{living:{usingItemRequested:state.using},shared:{crouching:state.sneak}},
      position:{position:{...aim},lastCorrection:correction,replyCompleted:state.reply},body:{dimensions:{height:1.8},eyePosition:{...aim,y:65.62}},
      attributes:{attributes:[{key:'player.entity_interaction_range',value:3}]}})},
    applyingPositionCorrection:()=>correcting,
    inventoryPort:{window:()=>({generation:window,window:state.external?{}:null}),
      selection:inventory.selection,snapshot:inventory.snapshot},
    entityPort:{passenger:client.passenger,boatControl:client.boatControl,horseControl:client.horseControl,readSnapshot:store.readSnapshot,
      readClientSnapshot:client.readSnapshot,readPlayerMode:()=>null},
    worldPort:{receiveSequence:()=>Math.max(sequence,mode==='stale'?3:0),
      readBorder:()=>({stateRevision:sequence,value:{bounds:{minX:-32,maxX:32,minZ:-32,maxZ:32}}}),
      readBlock(/** @type {{z:number}} */ p){
        const rule=state.submerged&&p.z===2?minecraftBlockRules.stateByName?.('water'):blocked&&p.z===1?stone:air;
        return {epoch:1,dimensionEpoch:1,reason:null,stateRevision:mode==='staleGeometry'?sequence-1:sequence,
          value:{rule,position:p,stateId:rule?.stateId}};
      }}
  }));
  /** @type {Observations} */
  const observations={
    list(input,signal,origin){
      queries++;
      assert.equal(signal,operation.signal);assert.equal(origin,'feet');
      assert.equal(input.shape,'sphere');assert.equal(input.radius,mode==='cart'?4:8);
      assert.equal(input.species,mode==='cart'?'minecraft:minecart':mode==='horseNearest'?species:mode==='cargoNearest'?'minecraft:chest_boat':undefined);
      assert.equal(input.category,mode==='horseNearest'?'mob':'vehicle');
      const nextCursor=mode==='tie'&&!input.cursor?'next':null,missing=mode==='missing';
      const all=[{entityRef:equine?horse:ref,species:equine?species:cargo?'minecraft:chest_boat':'minecraft:boat',position:boat},
        {entityRef:cart,species:'minecraft:minecart',position:minecart}];
      const rows=mode==='empty'?[]:mode==='tie'?[all[input.cursor?1:0]]:all.filter(row=>!input.species||input.species===row.species);
      return {center:{x:0.5,y:64,z:0.5},dimension,shape:'sphere',radius:input.radius,verticalRadius:input.radius,
        status:rows.length?'found':'not_found',entities:rows.map(row=>({...row,category:row.species===species?'mob':'vehicle',name:null,item:null})),
        nextCursor,coverage:{strategy:'direct_line_of_sight',complete:!missing&&!nextCursor,truncated:!!nextCursor,
          reasons:missing?['not_loaded']:nextCursor?['truncated']:[]}};
    },
    resolve(entityRef,signal){
      if(signal.aborted||!state.available)return null;
      const original=records.find(row=>row.entityId===(entityRef===(equine?horse:ref)?9:entityRef===cart?10:0));
      return original?{entityRef,id:original.entityId,incarnation:original.incarnation,
        species:mode==='chest'?'minecraft:chest_boat':mode==='furnace'?'minecraft:furnace_minecart':original.type}:null;
    }
  };
  const socket=Object.assign(new EventEmitter(),{write(/** @type {Buffer} */ bytes,/** @type {()=>void} */ done){
    writes++;done();if(mode==='uncertain')throw new Error('写入结果不明。');return true;
  }});
  const queued={beforeWrite:()=>{}};
  const sender=createOrderedPacketSender({socket,clock,signal:life.signal,isCurrent:()=>true,isConnected:()=>true,
    encode:async body=>{queued.beforeWrite();return body;},onFailure:()=>{}});
  /** @type {ReturnType<typeof createMountControl>} */let control;
  /** @type {unknown[]} */const packets=[];
  /** @type {boolean[]} */const registered=[];
  const game=/** @type {NonNullable<ReturnType<Ports['getGame']>>} */(/** @type {unknown} */({
    issuerPort:{issueIntent:(/** @type {Intent} */ spec)=>spec},
    async send(/** @type {Intent} */ intent){
      assert.equal(control.owns(intent),true);assert.equal(control.valid(intent,{...context}),false);
      packets.push(control.encode(intent,context));
      if(mode==='window')window++;
      if(mode==='cargoSink')state.submerged=true;
      if(mode==='cargoTaken')send('set_passengers',{entityId:9,passengers:[10]});
      if(mode==='wall')blocked=true;
      if(mode==='lost')state.available=false;
      if(mode==='scope')scope={...scope};
      if(mode==='view')aim.pitch=85;
      if(mode==='lease')lease=false;
      if(mode==='already')ride(9);
      if(mode==='replace')replace();
      if(mode==='horseFood')food();
      if(mode==='horseSlot'||mode==='horseBack')inventory.applyHeldItemSlot({sequence:++sequence,slot:1});
      if(mode==='horseBack'||mode==='horseConfirm')inventory.applyHeldItemSlot({sequence:++sequence,slot:0});
      if(mode==='horseSaddle')horseField(17,2);
      if(mode==='horseHidden')horseField(0,32);
      await sender.enqueue(Buffer.from([1]),{signal:operation.signal,deadlineMonoMs:500,
        commit:write=>control.write(intent,()=>write())});
      control.submitted(intent,context,false);
      assert.equal(control.valid(intent,context),false);
    }
  }));
  const approach={arrived:mode!=='walkFailed',position:{x:0.5,y:64,z:4.5},sentToServer:true,message:null};
  control=createMountControl({getDomain:()=>domain,getGame:()=>game,trig,canUseHand:()=>!state.busy,valid:c=>c===context,
    validate:(c,token,resources)=>lease&&c===context&&token===held&&resources.length===3&&resources.includes('view')&&resources.includes('hand')&&resources.includes('window'),
    viewReady:(yaw,pitch)=>yaw===aim.yaw&&pitch===aim.pitch,
    register:(intent,c,uncertain)=>{registered.push(uncertain);return {};},
    confirm:(effect,key,revision)=>{confirmed++;return key===(mode==='cart'||mode==='horseDefault'||mode==='cargoDefault'?cart:equine?horse:ref)&&
      revision===sequence&&mode!=='denied';},
    withControls:async(c,run)=>{if(mode==='busy')throw new Error('控制占用。');return run(held);},
    orient:async(yaw,pitch)=>{Object.assign(aim,{yaw,pitch});return true;},
    async reach(target,c,stance){
      walks++;assert.equal(c,context);assert.deepEqual(target,boat);assert.ok(stance.current());
      assert.ok(stance.accept(approach.position));
      if(mode==='walkPrecise'||mode==='walkSneak'){
        state.sneak=true;
        if(!stance.current())throw new Error('行走中的潜行不能使目标失效。');
        state.sneak=mode==='walkSneak';
      }
      Object.assign(aim,approach.position);
      if(mode==='walkLost')state.available=false;
      return createActionResult(approach.arrived?'achieved':'unknown',approach);
    }
  });
  const held=/** @type {import('../src/contracts/kernel.js').ControlLease} */(/** @type {unknown} */({get state(){return lease?'granted':'released';},expiresAtMonoMs:context.deadlineMonoMs,ownerOperationRef:context.operationRef}));
  t.after(async()=>{life.abort();sender.stop();await sender.settle(clock.time+100);store.dispose();inventory.dispose();assert.equal(clock.pendingCount,0);});
  /** @param {number} [id] */
  function ride(id=9){send('set_passengers',{entityId:id,passengers:[7]});control.observe(domain);}
  function replace(){send('entity_destroy',{entityIds:[9]});control.observe(domain);spawn(9);control.observe(domain);}
  /** @param {Request} [request] */
  const run=(request={entityRef:ref})=>control.mount(request,context,observations);
  /** @param {string} [event] */
  function board(event='match'){
    const dest=mode==='cart'?minecart:boat;
    correcting={...dest,sequence:++sequence,flags:event==='relative'?1:0,y:dest.y+(equine?0.843750023841858:-0.4125)};
    if(event==='cargoNew')correcting.z=2.9+Math.fround(0.15);
    if(event==='cargoNear')correcting.z=2.2+Math.fround(0.15);
    if(event==='far')correcting.x+=2;
    if(event==='below')correcting.y-=2;
    if(event==='old')correcting.sequence=1;
    if(event==='revoked')lease=false;
    const handoff=control.positionObservation(),controller=new AbortController();
    if(event!=='unaccepted')handoff?.onHandoff?.(controller.signal);
    lease=false;operation.abort(event==='stop'?'cancelled':'positionCorrection');
    correction=correcting;correcting=null;state.reply=false;
    return {handoff,controller};
  }
  /** @param {number} windowId @param {number} slot */
  function clearHand(windowId,slot){
    if(windowId>0){
      state.external=true;window++;
      inventory.applyWindowItems({sequence:++sequence,windowId,stateId:2,items:Array.from({length:63},empty),carriedItem:empty()});
    }
    inventory.applySetSlot({sequence:++sequence,windowId,stateId:3,slot,item:empty()});
    if(windowId>0){state.external=false;window++;}
  }
  return {run,ride,replace,state,clock,operation,approach,packets,registered,board,horseField,send,food,clearHand,
    select,selection:inventory.selection.read,queued,
    correct:()=>{correction={sequence:++sequence};},
    stats:()=>({walks,writes,confirmed,queries}),revoke:()=>{lease=false;}};
}

test('运输船只按指定种类或精确引用上船，不占用默认搜索，提交前被占、被淹或潜行均不交互',async t=>{
  for(const mode of ['cargoNearest','cargoRef','cargoDefault']){
    const f=fixture(t,mode),id=mode==='cargoDefault'?10:9;
    const pending=f.run(mode==='cargoDefault'?{}:mode==='cargoNearest'?{nearest:'chest_boat'}:{entityRef:ref});
    await turn();
    assert.deepEqual(f.packets,[{name:'use_entity',params:{target:id,mouse:0,hand:0,sneaking:false}}]);
    f.ride(id);f.clock.advanceTo(25);
    assert.deepEqual(await pending,mountResult(id===9?ref:cart,null,null,true));
    assert.equal(f.stats().writes,1);
  }
  for(const mode of ['cargoSink','cargoTaken','cargoSneak','cargoUnder']){
    const f=fixture(t,mode);f.state.sneak=mode==='cargoSneak';f.state.submerged=mode==='cargoUnder';
    const op=await f.run();
    assert.equal(op.outcome,'unmet',JSON.stringify({mode,op}));
    assert.equal(f.stats().writes,0);
  }
});

test('运输船插值未完成时按原船网络实位确认校正，不让已离开的旧船位接管',async t=>{
  for(const event of ['cargoNew','cargoNear','match']){
    const f=fixture(t,'cargoMove');
    f.send('entity_teleport',{entityId:9,x:0.5,y:64,z:event==='cargoNear'?2.2:2.9,yaw:0,pitch:0,onGround:true});
    const pending=f.run();await turn();
    assert.equal(f.stats().writes,1);
    const {handoff}=f.board(event);
    f.state.reply=true;f.ride();f.clock.advanceTo(25);
    const outcome=await pending;
    assert.equal(!!handoff,event!=='match',event);
    assert.equal(outcome.outcome,event==='match'?'unknown':'achieved',event);
    assert.equal(f.stats().confirmed,Number(event!=='match'));
  }
});

test('默认按脚位查找最近普通载具，指定矿车只选矿车，必须收到本人的新乘坐关系',async t=>{
  for(const mode of ['direct','cart']){
    const f=fixture(t,mode),id=mode==='cart'?10:9,key=mode==='cart'?cart:ref;
    const pending=f.run(mode==='cart'?{nearest:'minecart',radius:4}:{});
    await turn();
    assert.deepEqual(f.packets,[{name:'use_entity',params:{target:id,mouse:0,hand:0,sneaking:false}}]);
    assert.deepEqual(f.stats(),{walks:0,writes:1,confirmed:0,queries:1});
    assert.deepEqual(f.registered,[false]);
    assert.equal((await f.run()).outcome,'unmet');
    f.ride(id);f.clock.advanceTo(25);
    const result=await pending;
    assert.equal(result.outcome,'achieved');
    assert.deepEqual(result.data,{entityRef:key,mounted:true,sentToServer:true,approach:null,message:null});
    assert.equal(f.stats().confirmed,1);
    assert.deepEqual(await f.run({entityRef:key}),mountResult(key,'already'));
    assert.equal(f.stats().writes,1);
  }
});

test('跨页同距、覆盖缺口与完整空集合区分，过期引用、错误船型和未接入的车种不能改选其他载具',async t=>{
  for(const [mode,reason] of /** @type {const} */([['tie','ambiguous'],['missing','incomplete'],['empty','notFound']])){
    const f=fixture(t,mode);
    assert.deepEqual(await f.run({}),mountResult(null,reason));
    assert.equal(f.stats().queries,mode==='tie'?2:1);assert.equal(f.stats().writes,0);
  }
  const stale=fixture(t,'staleGeometry');
  assert.deepEqual(await stale.run(),mountResult(ref,'unavailable'));
  assert.equal(stale.stats().writes,0);
  const unsupported=fixture(t,'furnace');
  assert.deepEqual(await unsupported.run(),mountResult(ref,'unsupported'));
  assert.equal(unsupported.stats().writes,0);
  const f=fixture(t,'chest');
  assert.deepEqual(await f.run(),mountResult(ref,'changed'));
  assert.deepEqual(await f.run({entityRef:'expired'}),mountResult('expired','changed'));
  assert.equal(f.stats().queries,0);assert.equal(f.stats().writes,0);
});

test('只按精确引用或明确马匹类别上马，默认最近载具仍排除马',async t=>{
  for(const animal of /** @type {const} */(['horse','donkey','mule','skeleton_horse','zombie_horse']))for(const mode of ['horse','horseNearest','horseDefault','horseBoard']){
    const f=fixture(t,mode,animal),id=mode==='horseDefault'?10:9;
    const work=f.run(mode==='horseDefault'?{}:mode==='horseNearest'?{nearest:animal}:{entityRef:horse});
    await turn();
    assert.deepEqual(f.packets,[{name:'use_entity',params:{target:id,mouse:0,hand:0,sneaking:false}}],mode);
    assert.equal(f.stats().writes,1);
    if(mode==='horseBoard'){
      assert.ok(f.board().handoff?.onHandoff);await turn();
      f.state.reply=true;
    }
    f.ride(id);f.clock.advanceTo(25);
    assert.deepEqual(await work,mountResult(id===10?cart:horse,null,null,true));
    assert.equal(f.stats().confirmed,1);
  }
});

test('成年骆驼无需驯服但必须已装鞍且没有既有乘客',async t=>{
  const f=fixture(t,'camel','camel');
  const work=f.run({entityRef:horse});
  await turn();
  assert.equal(f.stats().writes,1);
  f.ride();f.clock.advanceTo(25);
  assert.deepEqual(await work,mountResult(horse,null,null,true));
  const knownEmpty=fixture(t,'camel','camel');
  knownEmpty.send('set_passengers',{entityId:9,passengers:[]});
  const knownEmptyWork=knownEmpty.run({entityRef:horse});
  await turn();assert.equal(knownEmpty.stats().writes,1);
  knownEmpty.ride();knownEmpty.clock.advanceTo(25);
  assert.deepEqual(await knownEmptyWork,mountResult(horse,null,null,true));
  const unsaddled=fixture(t,'camel','camel');unsaddled.send('set_passengers',{entityId:9,passengers:[]});unsaddled.horseField(17,0);
  assert.deepEqual(await unsaddled.run({entityRef:horse}),mountResult(horse,'horseSaddle'));
  const transitioning=fixture(t,'camel','camel');transitioning.send('set_passengers',{entityId:9,passengers:[]});
  transitioning.horseField(19,49n,'varlong');
  assert.deepEqual(await transitioning.run({entityRef:horse}),mountResult(horse,'horsePose'));
  assert.equal(transitioning.stats().writes,0);
  const occupied=fixture(t,'camelOccupied','camel');
  occupied.send('set_passengers',{entityId:9,passengers:[10]});
  assert.deepEqual(await occupied.run({entityRef:horse}),mountResult(horse,'occupied'));
  assert.equal(occupied.stats().writes,0);
  const untrackedPassenger=fixture(t,'camelOccupied','camel');
  untrackedPassenger.send('set_passengers',{entityId:9,passengers:[999]});
  assert.deepEqual(await untrackedPassenger.run({entityRef:horse}),mountResult(horse,'occupied'));
  assert.equal(untrackedPassenger.stats().writes,0);
});

test('幼马、未驯服、无鞍、生命异常、进食或扬蹄及非标准体型各有明确原因',async t=>{
  for(const animal of /** @type {const} */(['horse','donkey','mule','skeleton_horse','zombie_horse']))for(const [key,value,type,reason] of /** @type {const} */([
    [16,true,'boolean','horseYoung'],[17,4,'byte','horseUntamed'],[17,2,'byte','horseSaddle'],
    [9,0,'float','horseHealth'],[17,22,'byte','horsePose'],[17,38,'byte','horsePose'],
    [6,2,'pose','horsePose'],[0,32,'byte','occluded'],[16,0,'int','unavailable'],[17,6,'int','unavailable']
  ])){
    const f=fixture(t,'horse',animal);
    f.horseField(key,value,type);
    assert.deepEqual(await f.run({entityRef:horse}),mountResult(horse,reason));
    assert.equal(f.stats().writes,0);
  }
  const scaled=fixture(t,'horse');
  scaled.send('entity_update_attributes',{entityId:9,properties:[{key:'generic.scale',value:1.5,modifiers:[]}]});
  assert.deepEqual(await scaled.run({entityRef:horse}),mountResult(horse,'horseScale'));
  assert.equal(scaled.stats().writes,0);
});

test('主手持小麦不交互，排队写出前主手、选槽、马鞍和隐藏状态变化均阻止发送',async t=>{
  const food=fixture(t,'horse');food.food();
  assert.deepEqual(await food.run({entityRef:horse}),mountResult(horse,'horseHand'));
  assert.equal(food.packets.length,0);
  for(const [mode,reason] of /** @type {const} */([
    ['horseFood','horseHand'],['horseSlot','changed'],['horseBack','changed'],['horseSaddle','horseSaddle'],['horseHidden','occluded']
  ])){
    const f=fixture(t,mode);
    assert.deepEqual(await f.run({entityRef:horse}),mountResult(horse,reason));
    assert.equal(f.packets.length,1);assert.equal(f.stats().writes,0);
    assert.equal(f.stats().confirmed,0);
  }
});

test('上马不把初始索引或未知选槽当空手，真实服务端选槽与已写出的选槽均按原槽认定',async t=>{
  for(const source of /** @type {const} */(['initial','uncertain','server','sent'])){
    const f=fixture(t,'horseInitial');
    f.food(37);
    if(source!=='initial')f.select(1,source);
    assert.equal(f.selection().source,source);
    const request=f.run({entityRef:horse});
    await turn();
    assert.equal(f.packets.length,0,source);assert.equal(f.stats().writes,0,source);
    assert.deepEqual(await request,mountResult(horse,source==='initial'||source==='uncertain'?'unavailable':'horseHand'));
    assert.deepEqual(f.registered,[]);
  }
  for(const source of /** @type {const} */(['server','sent'])){
    for(const index of [0,1]){
      const f=fixture(t,'horseInitial');
      f.food(36+(1-index));f.select(index,source);
      assert.equal(f.selection().source,source);
      const work=f.run({entityRef:horse});await turn();
      assert.equal(f.stats().writes,1);
      f.ride();f.clock.advanceTo(25);
      assert.deepEqual(await work,mountResult(horse,null,null,true));
    }
  }
});

test('上马排队期间每次选槽都保留来源，换回原槽或未知后重选不能替代同槽连续确认',async t=>{
  for(const source of /** @type {const} */(['server','sent'])){
    for(const change of ['uncertain','reselected','switched','same']){
      const f=fixture(t,'horseInitial');
      f.food(37);f.select(0,source);
      f.queued.beforeWrite=()=>{
        if(change==='uncertain'||change==='reselected')f.select(1,'uncertain');
        if(change==='switched')f.select(1,'sent');
        if(change!=='uncertain')f.select(0,'server');
      };
      const work=f.run({entityRef:horse});await turn();
      assert.equal(f.packets.length,1);
      if(change==='same'){
        assert.equal(f.stats().writes,1);
        f.ride();f.clock.advanceTo(25);
        assert.deepEqual(await work,mountResult(horse,null,null,true));
      }else{
        assert.equal(f.stats().writes,0,source+' '+change);
        assert.deepEqual(await work,mountResult(horse,change==='uncertain'?'unavailable':'changed'));
        assert.deepEqual(f.registered,[]);assert.equal(f.stats().confirmed,0);
      }
    }
  }
});

test('上马接受本人空主手的玩家槽、原始库存和关窗投影来源，以及未换槽的连续确认',async t=>{
  for(const [windowId,slot] of [[0,36],[-2,0],[5,54]]){
    const f=fixture(t,'horseConfirm');
    f.food();f.clearHand(windowId,slot);
    const work=f.run({entityRef:horse});
    await turn();
    assert.equal(f.stats().writes,1);
    f.ride();f.clock.advanceTo(25);
    assert.deepEqual(await work,mountResult(horse,null,null,true));
  }
  const other=fixture(t,'horse');
  other.food();other.clearHand(-2,1);
  assert.deepEqual(await other.run({entityRef:horse}),mountResult(horse,'horseHand'));
  assert.equal(other.stats().writes,0);
});

test('上马请求已送达后失去马鞍，仅有乘坐关系不能确认合格乘马',async t=>{
  const f=fixture(t,'horse'),work=f.run({entityRef:horse});
  await turn();
  assert.equal(f.stats().writes,1);
  f.horseField(17,2);f.ride();f.clock.advanceTo(500);
  assert.deepEqual(await work,mountResult(horse,'unconfirmed',null,true,true));
  assert.equal(f.stats().confirmed,0);
});

test('生存、无外窗、主手可用、没有潜行或正在使用物品才可上车',async t=>{
  for(const unavailable of [{busy:true},{sneak:true},{using:true},{external:true},{mode:1}]){
    const f=fixture(t);
    Object.assign(f.state,unavailable);
    assert.equal((await f.run()).outcome,'unmet');
    assert.deepEqual(f.packets,[]);assert.equal(f.stats().writes,0);
  }
});

test('接近只用父动作，原地约束不移动，接近单边变化与未知移动分别保留',async t=>{
  const fixed=fixture(t,'walk');
  assert.deepEqual(await fixed.run({entityRef:ref,fixedPosition:true}),mountResult(ref,'outOfReach'));
  assert.equal(fixed.stats().walks,0);
  const f=fixture(t,'walk'),pending=f.run();
  await turn();
  assert.deepEqual(f.stats(),{walks:1,writes:1,confirmed:0,queries:0});
  f.ride();f.clock.advanceTo(25);
  assert.deepEqual(await pending,mountResult(ref,null,f.approach,true));
  for(const mode of ['walkLost','walkFailed']){
    const other=fixture(t,mode),result=await other.run();
    assert.equal(result.outcome,mode==='walkLost'?'partial':'unknown');
    assert.deepEqual(result.data,mountResult(ref,mode==='walkLost'?'changed':'approachFailed',other.approach,false,mode==='walkFailed').data);
    assert.deepEqual(other.stats(),{walks:1,writes:0,confirmed:0,queries:0});
  }
});

test('编码后、写出前重验真实视线、窗口、租约、本人和原实体代次',async t=>{
  for(const mode of ['window','wall','lost','scope','view','lease','already','replace']){
    const f=fixture(t,mode),result=await f.run();
    assert.equal(f.packets.length,1,mode);
    assert.equal(result.outcome,'unmet',mode);
    assert.equal(f.stats().writes,0,mode);assert.deepEqual(f.registered,[],mode);
  }
  const f=fixture(t,'busy');
  assert.deepEqual(await f.run(),mountResult(ref,'busy'));
  assert.deepEqual(f.packets,[]);
});

test('走近时可短暂潜行，只有站稳并解除潜行后才能上车',async t=>{
  const f=fixture(t,'walkPrecise'),pending=f.run();
  await turn();
  assert.equal(f.stats().writes,1);
  f.ride();f.clock.advanceTo(25);
  assert.deepEqual(await pending,mountResult(ref,null,f.approach,true));
  const blocked=fixture(t,'walkSneak');
  assert.deepEqual(await blocked.run(),mountResult(ref,'busy',blocked.approach));
  assert.equal(blocked.stats().writes,0);
});

test('同一轮询间隔内先成功上车再换乘或移除，已经确认的原目标事实不会被覆盖',async t=>{
  for(const event of ['switch','remove']){
    const f=fixture(t),pending=f.run();await turn();
    f.ride();assert.equal(f.stats().confirmed,1);
    if(event==='switch')f.ride(10);else f.replace();
    f.clock.advanceTo(25);
    assert.deepEqual(await pending,mountResult(ref,null,null,true));
    assert.equal(f.stats().confirmed,1);assert.equal(f.stats().writes,1);
  }
});

test('旧线序、换乘、同号重生、位置校正和控制失效均不能确认原上车写入',async t=>{
  for(const mode of ['stale','transfer','removed','correction','revoked','cancel','deadline','denied','absent']){
    const f=fixture(t,mode),pending=f.run();
    await turn();assert.equal(f.stats().writes,1,mode);
    if(mode==='transfer')f.ride(10);
    if(mode==='removed')f.replace();
    if(mode==='correction')f.correct();
    if(mode==='revoked')f.revoke();
    if(mode==='cancel')f.operation.abort();
    if(mode==='deadline')f.clock.advanceTo(500,{deferCallbacks:true});
    if(mode!=='absent')f.ride();
    f.clock.advanceTo(500);
    assert.deepEqual(await pending,mountResult(ref,'unconfirmed',null,true,true),mode);
    assert.equal(f.stats().confirmed,mode==='denied'?1:0,mode);
    assert.equal(f.stats().writes,1,mode);
  }
});

test('上车校正撤销写权限，只有原车在校正后广播本人乘坐才可确认',async t=>{
  for(const mode of ['direct','cart']){
    const f=fixture(t,mode),pending=f.run(mode==='cart'?{entityRef:cart}:{entityRef:ref});
    await turn();
    const {handoff}=f.board();
    assert.ok(handoff?.onHandoff);
    assert.equal(f.operation.signal.aborted,true);
    await turn();
    assert.equal(f.stats().confirmed,0);
    f.state.reply=true;
    f.ride(mode==='cart'?10:9);f.clock.advanceTo(25);
    assert.deepEqual(await pending,mountResult(mode==='cart'?cart:ref,null,null,true));
    assert.equal(f.stats().confirmed,1);assert.equal(f.stats().writes,1);
  }
});

test('范围外、旧校正、未接管、提前撤销或错车均不能用后来的关系包确认上车',async t=>{
  for(const mode of ['far','below','relative','old','revoked','unaccepted','stop','interrupt','transfer','replace','second','window','short','absent']){
    const f=fixture(t,mode==='short'?mode:'direct'),pending=f.run();await turn();
    const {handoff,controller}=f.board(mode);
    assert.equal(!!handoff,!['far','below','relative','old','revoked'].includes(mode),mode);
    await turn();
    if(mode==='interrupt')controller.abort('cancelled');
    if(mode==='transfer')f.ride(10);
    if(mode==='replace')f.replace();
    if(mode==='second')f.correct();
    if(mode==='window')f.state.external=true;
    if(mode==='short')f.clock.advanceTo(40,{deferCallbacks:true});
    if(mode!=='absent')f.ride();
    f.clock.advanceTo(500);
    assert.deepEqual(await pending,mountResult(ref,'unconfirmed',null,true,true),mode);
    assert.equal(f.stats().confirmed,0,mode);assert.equal(f.stats().writes,1,mode);
  }
});

test('进入 Socket 后写入不明只登记一次未知效果，迟到的乘坐不能触发重发',async t=>{
  const f=fixture(t,'uncertain'),result=await f.run();
  assert.deepEqual(result,mountResult(ref,'writeUnconfirmed',null,null,true));
  f.ride();
  assert.deepEqual(f.registered,[true]);assert.deepEqual(f.stats(),{walks:0,writes:1,confirmed:0,queries:0});
});
