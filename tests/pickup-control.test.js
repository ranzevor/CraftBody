import assert from 'node:assert/strict';
import test from 'node:test';
import { createPickupControl } from '../src/bootstrap/pickupControl.js';
import { createActionResult } from '../src/contracts/action-result.js';
import { matchesPickup, pickupResult } from '../src/contracts/pickup.js';
import { playerWindowLayout } from '../src/inventory/windowLayout.js';
import { FakeClock } from './helpers/fakeClock.js';

/** @typedef {import('../src/contracts/kernel.js').ActionContext} Context */
/** @typedef {import('../src/contracts/inventory-transaction.js').InventoryTransactionSnapshot} Snapshot */
/** @typedef {import('../src/contracts/inventory-transaction.js').InventoryStack} Stack */
/** @typedef {import('../src/contracts/player-inventory.js').InventorySlot} Slot */
/** @typedef {import('../src/contracts/entity-network.js').EntityNetworkRecord} Entity */
/** @typedef {import('../src/contracts/entity-observation.js').ObservedEntity} Observed */
/** @typedef {import('../src/contracts/pickup.js').PickupRequest} Request */
/** @typedef {import('../src/contracts/pickup.js').PickupObservations} Observations */
/** @typedef {import('../src/contracts/pickup.js').PickupData} Data */
/** @typedef {import('../src/contracts/action-result.js').ActionResult} Action */
/** @typedef {import('../src/bootstrap/blockInteractionTransport.js').Domain} Domain */
/** @typedef {import('../src/contracts/walking.js').WalkingStance} Stance */
/** @typedef {import('../src/contracts/walking.js').WalkingTarget} Target */
/** @typedef {{target:Target,context:Context,stance:Stance,resolve:(result:Action)=>void}} Step */

const turn=()=>new Promise(/** @param {(value?:void)=>void} resolve */resolve=>setImmediate(resolve));
/** @param {number} count @param {number} [model] @returns {Stack} */
function apple(count,model=1){
  return {id:'minecraft:apple',count,components:[
    {type:'minecraft:max_stack_size',value:64},{type:'minecraft:custom_model_data',value:model}
  ]};
}

/** @param {number} index @param {Stack|null} value @param {number} sequence @returns {Slot} */
function slot(index,value,sequence){
  return {kind:value?'resolved':'empty',value,reason:null,source:{
    kind:sequence===1?'windowItems':'setSlot',slot:index,sequence,stateId:sequence,windowId:0
  }};
}

/** @param {import('node:test').TestContext} t
 * @param {{z?:number,deadline?:number,motion?:boolean,example?:Stack}} [options] */
function fixture(t,{z=0.8,deadline=2500,motion=true,example}={}){
  const clock=new FakeClock(),cancel=new AbortController(),dimension='minecraft:overworld';
  const binding={sessionRef:'pickup',epoch:1,dimensionEpoch:1,configurationEpoch:1,worldRevision:1};
  const scope={...binding,entityRevision:1},origin={x:0.5,y:64,z:0.5};
  /** @type {Context} */
  const context={...binding,executionGeneration:1,operationRef:'collect',contextRef:'control',parentContextRef:null,
    deadlineMonoMs:deadline,operationDeadlineMonoMs:deadline,signal:cancel.signal,clock,
    authorizationScope:{botRef:'player',permissions:motion?['observe','motion','view']:['observe']}};
  /** @type {Snapshot} */
  let inventory={scope,layout:playerWindowLayout,generation:1,windowId:0,windowRef:null,stateId:1,
    lastFullSequence:1,lastSequence:1,cursor:slot(-1,null,1),
    slots:Array.from({length:46},(_,i)=>slot(i,i===9&&example?example:null,1))};
  const state={settled:true,available:true,valid:true,alive:true,visible:true,complete:true,scope,
    position:{...origin},correction:{sequence:0},passenger:false};
  let sequence=1,incarnation=0,networkSequence=0;
  /** @type {Map<number,Entity>} */const rows=new Map();
  /** @type {Step[]} */const steps=[];
  /** @type {string[]} */const scans=[];
  /** @type {WeakMap<Promise<Action>,Request>} */const requests=new WeakMap();
  /** @param {number} id @param {Stack} stack @param {number} positionZ @param {boolean} [replace] */
  function publish(id,stack,positionZ,replace=false){
    const prior=rows.get(id),position={x:0.5,y:64.1,z:positionZ};
    if(!prior||replace)sequence++;
    networkSequence=++sequence;
    rows.set(id,{entityId:id,incarnation:prior&&!replace?prior.incarnation:++incarnation,uuid:null,
      wireTypeId:1,type:{name:'minecraft:item',typeId:1,width:0.25,height:0.25,fixed:false},
      targetPosition:position,deltaBase:position,positionSequence:sequence,rotationSequence:null,rotation:null,velocity:null,onGround:true,spawnData:null,
      attributeInput:null,experience:null,passengerInput:null,lastSequence:sequence,
      metadata:[{key:8,type:'item_stack',value:stack,sequence,entryOrdinal:0}]});
  }
  publish(10,apple(2),z);
  /** @param {number} id */
  function remove(id){rows.delete(id);networkSequence=++sequence;}
  /** @param {Entity} row @returns {Observed} */
  function fact(row){
    return {entityRef:'item-'+row.incarnation,category:'item',species:row.type.name,name:null,
      item:'minecraft:apple',position:row.targetPosition};
  }
  /** @param {string} ref */
  const lookup=ref=>state.visible?[...rows.values()].find(row=>fact(row).entityRef===ref):null;
  /** @type {Observations} */
  const observations={
    list(request,signal,at){
      scans.push(at+'-'+request.category);
      const entities=[...rows.values()].map(fact);
      return {center:origin,dimension,shape:request.shape,radius:request.radius,verticalRadius:request.radius,
        status:entities.length?'found':'not_found',entities,nextCursor:null,coverage:{strategy:'direct_line_of_sight',
          complete:state.complete,truncated:false,reasons:state.complete?[]:['not_loaded']}};
    },
    resolve(ref){
      const row=lookup(ref);
      return row?{entityRef:ref,id:row.entityId,incarnation:row.incarnation,species:row.type.name}:null;
    },
    read(ref){
      const row=lookup(ref);
      return {dimension,status:row?'observed':'expired',entity:row?fact(row):null};
    }
  };
  const domain=/** @type {Domain} */(/** @type {unknown} */({
    playerPort:{snapshot:()=>({scope:state.scope,identity:{entityId:7},abilities:{gamemode:0},
      coverage:{player:true},deathObserved:!state.alive,
      position:{position:state.position,replyCompleted:true,lastCorrection:state.correction}})},
    worldPort:{receiveSequence:()=>sequence},
    entityPort:{
      passenger:()=>({ride:state.passenger?{entityId:30,incarnation:4,sequence}:null,departed:null,sequence}),
      readSnapshot:(/** @type {Context} */ c)=>({value:c===context&&state.available&&state.valid&&
        !c.signal.aborted&&clock.time<deadline?{binding,lastSequence:networkSequence,revision:networkSequence,
          entities:[...rows.values()]}:null})
    }
  }));
  const control=createPickupControl({readyForNextLeg:()=>state.settled,getDomain:()=>state.available?domain:null,snapshot:()=>inventory,
    valid:c=>c===context&&state.valid,
    reach:(target,c,stance)=>new Promise(resolve=>{
      if(!stance)throw new Error('拾取需要接近站位。');
      steps.push({target,context:c,stance,resolve});
    })
  });
  /** @param {number} index @param {Stack|null} item */
  function receive(index,item){
    const slots=inventory.slots.slice();
    slots[index]=slot(index,item,++sequence);
    inventory={...inventory,slots,lastSequence:sequence,stateId:sequence};
    control.observe(domain);
  }
  function changeWindow(){
    inventory={...inventory,generation:inventory.generation+1};
    control.observe(domain);
  }
  /** @param {number} [id] @param {number} [count] @param {'self'|'other'|'stale'} [mode] */
  function collect(id=10,count=2,mode='self'){
    const seq=++sequence;
    control.observe(mode==='other'?{...domain}:domain,{entityId:id,count,sequence:mode==='stale'?seq-1:seq});
  }
  /** @param {Partial<Request>} [input] */
  function prepare(input={}){
    const request=/** @type {Request} */({unit:'items',count:2,radius:4,...input});
    const run=control.prepare(request);
    return ()=>{
      const pending=run(context,observations);
      requests.set(pending,request);
      return pending;
    };
  }
  /** @param {Action['outcome']} [outcome] @param {boolean} [sent] */
  function arrive(outcome='achieved',sent=true){
    const step=steps.at(-1);assert.ok(step);
    const arrived=outcome==='achieved';
    if(arrived)state.position={...step.target};
    step.resolve(createActionResult(outcome,{arrived,sentToServer:sent,position:state.position,
      message:arrived?null:'目标状态改变。'}));
  }
  /** @param {number} [ms] */
  async function advance(ms=50){clock.advanceTo(clock.time+ms);await turn();}
  /** @param {Promise<Action>} pending */
  async function finish(pending){
    let done=false;
    void pending.then(()=>{done=true;});
    await turn();
    while(!done&&clock.time<deadline&&clock.pendingCount)await advance(Math.min(50,deadline-clock.time));
    assert.ok(done,'控制器在期限内应结束，不得再次发起接近');
    const result=await pending;
    const data=/** @type {Data} */(result.data);
    assert.ok(matchesPickup(data,result.outcome,requests.get(pending)),'终态应通过原请求的玩家拾取回执校验');
    assert.equal(clock.pendingCount,0);
    return {result,data};
  }
  t.after(()=>{cancel.abort();assert.equal(clock.pendingCount,0);});
  return {context,clock,cancel,steps,state,scans,publish,remove,collect,receive,changeWindow,prepare,arrive,advance,finish};
}

test('排队前绑定组件样本，换组件或补入原空槽不改选，数量变化保留原条件',async t=>{
  for(const example of [apple(1),undefined]){
    const f=fixture(t,{example}),run=f.prepare({likeSlot:9});
    f.receive(9,example?apple(2,2):apple(2));
    const {result}=await f.finish(run());
    assert.deepEqual(result,pickupResult({unit:'items',count:2,radius:4,likeSlot:9},'components'));
    assert.deepEqual(f.scans,[]);assert.equal(f.steps.length,0);
  }
  const f=fixture(t,{example:apple(1)}),run=f.prepare({likeSlot:9});
  f.receive(9,apple(4));
  const pending=run();
  f.collect();f.receive(9,apple(6));f.remove(10);
  const {result,data}=await f.finish(pending);
  assert.equal(result.outcome,'achieved');assert.equal(data.storedCount,2);
  assert.deepEqual(f.scans,['feet-item']);
});

test('严格数量、覆盖不全、原地远目标、无移动权限均不签发步行',async t=>{
  for(const mode of ['strict','incomplete','fixed','permission']){
    const f=fixture(t,{z:3.8,motion:mode!=='permission'});
    if(mode==='incomplete')f.state.complete=false;
    const input=/** @type {Request} */({unit:'items',count:2,radius:4,
      strictQuantity:mode==='strict',fixedPosition:mode==='fixed'});
    const {result}=await f.finish(f.prepare(input)());
    assert.deepEqual(result,pickupResult(input,mode==='strict'?'strict':mode==='incomplete'?'incomplete':'unreachable'));
    assert.equal(f.steps.length,0);
  }
});

test('原地拾取只认本次连接的新包，可先收到槽位变化；重复读取不重复入账',async t=>{
  const f=fixture(t,{motion:false}),run=f.prepare({entityRef:'item-1',fixedPosition:true});
  const pending=run();
  f.collect(10,2,'other');f.collect(10,2,'stale');f.receive(36,apple(2));
  await f.advance();f.collect();f.remove(10);
  const {result,data}=await f.finish(pending);
  assert.equal(result.outcome,'achieved');assert.equal(data.confirmedCount,1);
  assert.equal(data.storedCount,2);assert.equal(data.sentToServer,false);
  assert.deepEqual(f.scans,[]);assert.equal(f.steps.length,0);
});

test('长时间原地等候后先收到库存，仍给下一帧本人的拾取包留出核对时间',async t=>{
  const f=fixture(t),pending=f.prepare({fixedPosition:true})();
  await f.advance(1200);
  f.receive(36,apple(2));await f.advance();
  f.collect();f.remove(10);
  const {result,data}=await f.finish(pending);
  assert.equal(result.outcome,'achieved');assert.equal(data.storedCount,2);
  assert.equal(f.steps.length,0);
});

test('接近复用父上下文和站位；途中拾取后停止原步行，保留已经写出的移动',async t=>{
  const f=fixture(t,{z:3.8}),pending=f.prepare()();
  assert.equal(f.steps.length,1);
  const {target,context,stance}=f.steps[0];
  assert.equal(context,f.context);assert.deepEqual(target,{x:0.5,y:64,z:3.8});
  assert.equal(stance.current(),true);assert.equal(stance.accept({x:0.5,y:64,z:3.5}),true);
  assert.equal(stance.accept({x:0.5,y:64,z:0.5}),false);
  f.state.position.z=3.25;f.collect();
  assert.equal(stance.current(),false);
  f.receive(36,apple(2));f.remove(10);f.arrive('partial');
  const {result,data}=await f.finish(pending);
  assert.equal(result.outcome,'achieved');assert.equal(data.sentToServer,true);
  assert.equal(data.storedCount,2);assert.equal(f.steps.length,1);
});

test('收取第一堆时撤回步行，等角色站稳后才能再次接近第二堆',async t=>{
  const f=fixture(t,{z:2.5});
  f.publish(11,apple(3),4);
  const pending=f.prepare({unit:'stacks',count:2})();
  assert.equal(f.steps.length,1);
  f.state.settled=false;f.state.position.z=2;
  f.collect();f.receive(36,apple(2));f.remove(10);f.arrive('partial');
  await turn();await f.advance();await f.advance();await f.advance();
  assert.equal(f.steps.length,1);
  f.state.settled=true;await f.advance();
  assert.equal(f.steps.length,2);assert.equal(f.steps[1].target.z,4);
  f.collect(11,3);f.receive(36,apple(5));f.remove(11);f.arrive('partial');
  const {result,data}=await f.finish(pending);
  assert.equal(result.outcome,'achieved');
  assert.equal(data.storedCount,5);assert.equal(data.confirmedCount,2);
});

test('接近中先入包填满最后一格，停步后仍须等待本人对应的拾取通知',async t=>{
  const f=fixture(t,{z:3.8});
  for(let i=9;i<=44;i++)f.receive(i,apple(i===36?62:64));
  const pending=f.prepare()();
  assert.equal(f.steps.length,1);
  f.state.position.z=3.25;f.receive(36,apple(64));
  assert.equal(f.steps[0].stance.current(),false);
  f.arrive('partial');
  await turn();
  f.collect();f.remove(10);
  const {result,data}=await f.finish(pending);
  assert.equal(result.outcome,'achieved');assert.equal(data.sentToServer,true);
  assert.equal(data.confirmedCount,1);assert.equal(data.storedCount,2);assert.equal(f.steps.length,1);
});

test('到达后等候自然吸附，只有入包或本人拾取之一时父期限仍生效',async t=>{
  for(const mode of ['complete','inventory','collect']){
    const f=fixture(t,{z:3.8,deadline:250}),pending=f.prepare()();
    f.arrive();await turn();
    if(mode!=='collect')f.receive(36,apple(2));
    if(mode!=='inventory')f.collect();
    const {result,data}=await f.finish(pending);
    assert.equal(result.outcome,mode==='complete'?'achieved':'unknown',mode);
    assert.equal(data.storedCount,mode==='complete'?2:null,mode);
    assert.equal(data.confirmedCount,mode==='inventory'?0:1,mode);
    if(mode!=='complete')assert.equal(f.clock.time,250);
    assert.equal(data.sentToServer,true);assert.equal(f.steps.length,1);
  }
});

test('接近期间持续复核旧实体、有效组件、起始范围、窗口及角色，不向失效的目标继续移动',async t=>{
  for(const mode of ['component','respawn','away','invisible','scope','passenger','window','dead','correction','invalid','disconnected']){
    const f=fixture(t,{z:4.4}),pending=f.prepare()();
    assert.equal(f.steps.length,1);
    if(mode==='component')f.publish(10,apple(2,2),4.4);
    if(mode==='respawn')f.publish(10,apple(2),4.4,true);
    if(mode==='away')f.publish(10,apple(2),4.6);
    if(mode==='invisible')f.state.visible=false;
    if(mode==='scope')f.state.scope={...f.state.scope};
    if(mode==='passenger')f.state.passenger=true;
    if(mode==='window')f.changeWindow();
    if(mode==='dead')f.state.alive=false;
    if(mode==='correction')f.state.correction={sequence:10};
    if(mode==='invalid')f.state.valid=false;
    if(mode==='disconnected')f.state.available=false;
    assert.equal(f.steps[0].stance.current(),false,mode);
    f.arrive('partial');
    const {result,data}=await f.finish(pending);
    assert.equal(result.outcome,mode==='window'?'unknown':'partial',mode);
    assert.equal(data.confirmedCount,0,mode);assert.equal(data.sentToServer,true,mode);
    assert.equal(f.steps.length,1,mode);
  }
});

test('同号重生或仅移除不等于拾取；找不到拾取来源时实际入包量未知',async t=>{
  for(const mode of ['removed','respawn','unknown']){
    const f=fixture(t),pending=f.prepare({entityRef:'item-1'})();
    f.remove(10);
    if(mode==='respawn'){
      f.publish(10,apple(2),0.8,true);f.collect();f.receive(36,apple(2));
    }
    if(mode==='unknown')f.collect();
    const {result,data}=await f.finish(pending);
    assert.equal(result.outcome,mode==='unknown'?'unknown':'unmet',mode);
    assert.equal(data.storedCount,mode==='unknown'?null:0,mode);
    assert.equal(data.confirmedCount,0,mode);assert.equal(f.steps.length,0);
  }
});

test('两堆共用同组件入包增量，按单位报告吸附超额，单侧变化不凑足件数或堆数',async t=>{
  for(const unit of /** @type {const} */(['stacks','items'])){
    const f=fixture(t);f.publish(11,apple(3),0.95);
    const pending=f.prepare({unit,count:unit==='items'?2:1})();
    f.collect();f.receive(36,apple(2));f.remove(10);
    await f.advance();
    f.collect(11,3);f.receive(36,apple(5));f.remove(11);
    const {result,data}=await f.finish(pending);
    assert.equal(result.outcome,'achieved');assert.equal(data.confirmedCount,2);
    assert.equal(data.storedCount,5);assert.equal(data.extraCount,unit==='items'?3:1);
  }
  for(const mode of ['collect','inventory','both']){
    const f=fixture(t);f.publish(11,apple(2),0.95);
    const pending=f.prepare({unit:'stacks',count:1})();
    if(mode!=='inventory')f.collect();
    if(mode==='both')f.collect(11);
    if(mode!=='collect')f.receive(36,apple(2));
    f.remove(10);f.remove(11);
    const {result,data}=await f.finish(pending);
    assert.equal(result.outcome,'unknown',mode);assert.equal(data.storedCount,null,mode);
    assert.equal(data.confirmedCount,mode==='both'?2:mode==='inventory'?0:1,mode);
    assert.equal(f.steps.length,0);
  }
});

test('取消、到期及未知步行保留已发生的移动，终态不接收迟到的拾取',async t=>{
  for(const mode of ['cancel','deadline','unknown']){
    const f=fixture(t,{z:3.7,deadline:120}),pending=f.prepare()();
    if(mode==='cancel')f.cancel.abort();
    if(mode==='deadline')f.clock.advanceTo(120,{deferCallbacks:true});
    if(mode!=='unknown')assert.equal(f.steps[0].stance.current(),false);
    f.arrive(mode==='unknown'?'unknown':'partial');
    const {result,data}=await f.finish(pending);
    f.collect();f.receive(36,apple(2));
    assert.equal(result.outcome,mode==='unknown'?'unknown':'partial');
    assert.equal(data.confirmedCount,0);assert.equal(data.sentToServer,true);assert.equal(f.steps.length,1);
  }
});

test('最后一帧中断仍保留已核实的目标数量，回执必须能通过相同请求的契约',async t=>{
  for(const mode of ['cancel','deadline']){
    const f=fixture(t,{deadline:75}),input=/** @type {Request} */({unit:'items',count:2,radius:4,fixedPosition:true});
    const pending=f.prepare(input)();
    f.collect();f.receive(36,apple(2));f.remove(10);
    if(mode==='cancel')f.cancel.abort();
    else await f.advance(75);
    const {result,data}=await f.finish(pending);
    assert.equal(result.outcome,'achieved');
    assert.ok(matchesPickup(data,result.outcome,input));
    assert.equal(data.confirmedCount,1);assert.equal(data.storedCount,2);
    assert.equal(data.sentToServer,false);
  }
});
