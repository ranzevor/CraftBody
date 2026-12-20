import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { minecraftBlockRules as rules } from '../src/adapters/minecraft/blockRulesData.js';
import { minecraftEntityMath as trig } from '../src/adapters/minecraft/entityCollisionData.js';
import { createOrderedPacketSender } from '../src/adapters/minecraft/orderedPacketSender.js';
import { createRestTransport } from '../src/bootstrap/restTransport.js';
import { createBlockSequence } from '../src/bootstrap/blockInteractionTransport.js';
import { initialRest, matchesRest } from '../src/contracts/rest.js';
import { settleActionResult } from '../src/contracts/action-result.js';
import { anchorCharges } from '../src/contracts/bed.js';
import { FakeClock } from './helpers/fakeClock.js';

/** @typedef {Parameters<typeof createRestTransport>[0]} Ports */
/** @typedef {import('../src/contracts/kernel.js').ActionContext} Context */
/** @typedef {import('../src/contracts/effects.js').EffectIntent} Intent */
/** @typedef {import('../src/contracts/rest.js').RestData} Data */
const turn=()=>new Promise(resolve=>setImmediate(resolve));
const target={x:8,y:17,z:10};
const fuel=(/** @type {number} */ count,variant=false)=>({kind:'resolved',value:{id:'minecraft:glowstone',count,
  components:variant?[{type:'minecraft:custom_name',value:'其他'}]:[]}});

/** @param {number} charges */
function anchor(charges){
  const base=rules.stateByName?.('respawn_anchor');assert.ok(base);
  for(let i=-4;i<=4;i++){
    const state=rules.stateById(base.stateId+i);
    if(anchorCharges(state)===charges)return state;
  }
  throw new Error('缺少对应的重生锚状态。');
}
const start=anchor(1),next=anchor(2);

/** @param {import('node:test').TestContext} t */
function fixture(t){
  const clock=new FakeClock(),life=new AbortController(),slots=Array(46).fill({kind:'empty'}),scope={};
  let sequence=10,lastSequence=10,written=0,confirmed=0,issued=0,valid=true;
  /** @type {number|null} */let notification=null;
  const domain=/** @type {NonNullable<ReturnType<Ports['getDomain']>>} */(/** @type {unknown} */({
    playerPort:{snapshot:()=>({scope,coverage:{player:true},abilities:{gamemode:0},metadataFlags:{living:{usingItemRequested:false}},
      metadata:{entries:{6:{type:'pose',value:0},14:{type:'optional_block_pos',value:null}}}})},
    inventoryPort:{snapshot:()=>({slots,lastSequence}),window:()=>({generation:1,window:null}),
      equipment:()=>({slots:{main:{slot:36,item:slots[36]},off:{slot:45,item:slots[45]}}})},
    worldPort:{receiveSequence:()=>sequence},lastSpawnSetSequence:()=>notification
  }));
  const socket=Object.assign(new EventEmitter(),{write(/** @type {Buffer} */ bytes,/** @type {()=>void} */ done){
    written++;done();return true;
  }});
  const sender=createOrderedPacketSender({socket,clock,signal:life.signal,isCurrent:()=>true,isConnected:()=>true,
    encode:async body=>body,onFailure:()=>{}});
  /** @type {ReturnType<typeof createRestTransport>} */let transport;
  const game=/** @type {NonNullable<ReturnType<Ports['getGame']>>} */(/** @type {unknown} */({
    issuerPort:{issueIntent:(/** @type {Intent} */ intent)=>intent},
    async send(/** @type {Intent} */ intent,/** @type {Context} */ context){
      const packet=transport.encode(intent,context);
      assert.equal(packet.name,'block_place');issued=packet.params.sequence;
      await sender.enqueue(Buffer.from([0x38]),{signal:context.signal,deadlineMonoMs:context.deadlineMonoMs,
        commit:write=>transport.write(intent,()=>write())});
      transport.submitted(intent,context,false);
    }
  }));
  const pick=/** @type {Parameters<typeof createRestTransport>[1]} */((domain,position)=>/** @type {any} */({
    yaw:0,pitch:45,mode:0,hit:{direction:1,face:'up',position,point:{x:position.x+0.5,y:position.y+1,z:position.z+0.5},
      stateId:start.stateId,inside:false}
  }));
  transport=createRestTransport({trig,getDomain:()=>domain,getGame:()=>game,viewReady:()=>true,validate:()=>valid,
    register:()=>({}),confirm:()=>{confirmed++;return true;}},pick,createBlockSequence(),()=>false);
  t.after(async()=>{life.abort();sender.stop();await sender.settle(clock.time+100);assert.equal(clock.pendingCount,0);});

  /** @param {'charge'|'set'} goal @param {string[]} events */
  async function run(goal,events){
    const abort=new AbortController(),deadline=clock.time+500,before=written;
    const context=/** @type {Context} */(/** @type {unknown} */({clock,signal:abort.signal,deadlineMonoMs:deadline}));
    const point={...target,x:target.x+written};
    const data=initialRest({goal,...point});data.chargesBefore=1;
    slots[36]=goal==='charge'?fuel(3):{kind:'empty'};
    const pending=transport.interact(data,{ok:true,current:()=>true,target:point,approach:null,uncertain:false,
      plan:{ok:true,kind:'anchor',action:goal,target:point,charges:1}},context,/** @type {any} */({}),async()=>true);
    await turn();assert.equal(written,before+1);
    for(const event of events){
      sequence++;
      if(event==='deadline')clock.advanceTo(deadline,{deferCallbacks:true});
      else if(event==='almost')clock.advanceTo(deadline-1,{deferCallbacks:true});
      else if(event==='abort')abort.abort('interrupt');
      else if(event==='lease')valid=false;
      else if(event==='resume')valid=true;
      else if(event==='notice')notification=sequence;
      else if(event==='ack'||event==='old')transport.acknowledge(domain,event==='ack'?issued:issued-1);
      else if(event==='block')transport.observeBlocks(domain,[{position:point,stateId:next.stateId}],sequence);
      else{
        assert.ok(['use','extra','variant','remove'].includes(event));
        if(event==='use')slots[36]=fuel(2);
        else slots[10]=event==='remove'?{kind:'empty'}:fuel(1,event==='variant');
        lastSequence=sequence;transport.observeWindow(domain);
      }
    }
    clock.advanceTo(Math.min(deadline,clock.time+25));await turn();clock.advanceTo(deadline);
    const result=settleActionResult(await pending,{status:'settled',releasedResources:[],confirmedChanges:[],unknownEffects:[],issues:[]});
    const facts=/** @type {Data} */(result.data);
    assert.ok(matchesRest(facts,result.outcome,{goal,...point}));
    assert.equal(written,before+1);assert.equal(transport.busy(),false);
    return {outcome:result.outcome,data:facts,confirmed};
  }
  return run;
}

test('充能确认时原槽与全背包须仍各少一份，已被推翻的消耗不会恢复',async t=>{
  for(const tail of [['extra'],['extra','remove']]){
    const result=await fixture(t)('charge',['block','use',...tail,'ack']);
    assert.equal(result.confirmed,0);assert.equal(result.outcome,'unknown');
    assert.equal(result.data.chargesAfter,2);assert.equal(result.data.consumedCount,null);
  }
  for(const order of [['use','variant','block','ack'],['ack','block','use'],['almost','block','use','ack']]){
    const result=await fixture(t)('charge',order);
    assert.equal(result.outcome,'achieved');assert.equal(result.confirmed,1);assert.equal(result.data.consumedCount,1);
  }
});

test('取消、到期和租约失效后不再核销通知或扣料，保留先到的实际消耗',async t=>{
  for(const end of ['deadline','abort','lease']){
    const set=await fixture(t)('set',[end,'notice','ack','resume']);
    assert.equal(set.outcome,'unknown');assert.equal(set.data.spawnSet,null);assert.equal(set.confirmed,0);
    const charge=await fixture(t)('charge',['use',end,'block','ack','resume']);
    assert.equal(charge.outcome,'unknown');assert.equal(charge.confirmed,0);
    assert.equal(charge.data.consumedCount,1);assert.equal(charge.data.chargesAfter,null);
  }
  assert.equal((await fixture(t)('set',['almost','notice','ack'])).outcome,'achieved');
});

test('前次设点写入未确认时，迟到的无坐标通知与新序号不能拼成新目标',async t=>{
  const run=fixture(t);
  assert.equal((await run('set',[])).outcome,'unknown');
  const second=await run('set',['notice','old','ack']);
  assert.equal(second.outcome,'unknown');assert.equal(second.data.spawnSet,null);assert.equal(second.confirmed,0);
  const third=await run('set',['notice','ack']);
  assert.equal(third.outcome,'achieved');assert.equal(third.confirmed,1);
});
