import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { setImmediate as turn } from 'node:timers/promises';
import { createOrderedPacketSender } from '../src/adapters/minecraft/orderedPacketSender.js';
import { createBookTransport } from '../src/bootstrap/bookTransport.js';
import { createBookControl } from '../src/bootstrap/bookControl.js';
import { editableBook } from '../src/contracts/book-writing.js';
import { playerWindowLayout } from '../src/inventory/windowLayout.js';
import { planBook } from '../src/inventory/bookWriting.js';
import { FakeClock } from './helpers/fakeClock.js';

/** @typedef {import('../src/contracts/inventory-transaction.js').InventoryStack} Stack */
/** @typedef {import('../src/contracts/inventory-transaction.js').InventoryTransactionSnapshot} Snapshot */
/** @typedef {import('../src/contracts/player-inventory.js').InventorySlot} Slot */
/** @typedef {import('../src/contracts/kernel.js').ActionContext} Context */
/** @typedef {import('../src/contracts/kernel.js').ControlLease} Lease */
/** @typedef {import('../src/contracts/effects.js').EffectIntent} Intent */
/** @typedef {import('../src/bootstrap/blockInteractionTransport.js').Game} Game */
/** @typedef {Parameters<typeof createBookControl>[0]} ControlPorts */
/** @typedef {import('../src/contracts/book-writing.js').BookData} Data */

/** @param {string} text @returns {Stack} */
function book(text){
  return {id:editableBook,count:1,components:[{type:'minecraft:writable_book_content',value:{pages:[{raw:text}]}}]};
}
const input={slot:36,page:1,text:'新页'};

function player(){
  const scope={sessionRef:'session',epoch:1,configurationEpoch:1,dimensionEpoch:1,entityRevision:1};
  const clock=new FakeClock(),abort=new AbortController();
  const context=/** @type {Context} */({...scope,executionGeneration:1,operationRef:'book',contextRef:'action',parentContextRef:null,
    authorizationScope:{botRef:'reader',permissions:['itemUse','equipment','window','observe']},
    clock,signal:abort.signal,deadlineMonoMs:5000,operationDeadlineMonoMs:5000});
  const lease=/** @type {Lease} */({state:'granted',expiresAtMonoMs:5000});
  const state={sequence:1,generation:1,valid:true};
  const stacks=new Map([[36,book('旧页')]]);
  /** @param {number} index @returns {Slot} */
  function slot(index){
    const value=stacks.get(index)??null;
    return {kind:value?'resolved':'empty',value,reason:null,source:{kind:'windowItems',windowId:0,stateId:1,slot:index,sequence:state.sequence}};
  }
  /** @type {Snapshot} */let cached;
  /** @returns {Snapshot} */
  function snapshot(){
    if(!cached||cached.lastSequence!==state.sequence||cached.generation!==state.generation)
      cached={scope,generation:state.generation,layout:playerWindowLayout,stateId:1,windowId:0,
        slots:Array.from({length:46},(_,i)=>slot(i)),cursor:slot(-1),lastSequence:state.sequence,lastFullSequence:state.sequence};
    return cached;
  }
  const domain=/** @type {NonNullable<ReturnType<ControlPorts['getDomain']>>} */(/** @type {unknown} */({
    worldPort:{receiveSequence:()=>state.sequence},
    playerPort:{snapshot:()=>({scope,coverage:{player:true},abilities:{gamemode:0},deathObserved:false,
      metadataFlags:{living:{usingItemRequested:false}}})}
  }));
  return {scope,state,clock,context,domain,snapshot,stacks,abort,lease};
}

/** @param {import('node:test').TestContext} t */
function channel(t){
  const p=player(),{context,domain,snapshot,clock,lease,state,stacks}=p;
  let writes=0,registered=0,confirmed=0;
  const socket=Object.assign(new EventEmitter(),{
    /** @param {Buffer} _frame @param {()=>void} done */
    write(_frame,done){writes++;done();return true;}
  });
  const sender=createOrderedPacketSender({socket,clock,signal:new AbortController().signal,isCurrent:()=>true,isConnected:()=>true,
    encode:b=>b,onFailure:()=>{}});
  t.after(()=>{sender.stop('test');});
  /** @type {Game} */let game;
  const transport=createBookTransport({getDomain:()=>domain,getGame:()=>game,username:'Writer',snapshot,validate:()=>state.valid,
    register:()=>{registered++;return {};},confirm:()=>{confirmed++;return true;}});
  const hooks={beforeCommit:()=>{},beforeReceipt:()=>{}};
  game=/** @type {Game} */(/** @type {unknown} */({
    issuerPort:{issueIntent:(/** @type {object} */ request)=>Object.freeze(request)},
    send(/** @type {Intent} */ intent){
      const encoded=transport.encode(intent,context);
      assert.equal(encoded.name,'edit_book');assert.deepEqual(encoded.params.pages,['新页']);
      return sender.enqueue(Buffer.from([20]),{signal:context.signal,deadlineMonoMs:context.deadlineMonoMs,commit:write=>{
        hooks.beforeCommit();
        transport.write(intent,write);transport.submitted(intent,context,false);
        hooks.beforeReceipt();
        return {status:'accepted'};
      }});
    }
  }));
  const plan=planBook(input,book('旧页'));
  if(typeof plan==='string')throw new Error(plan);
  const start=(slot=36)=>transport.save(plan,slot,context,lease,()=>true);
  /** @param {string} text @param {number} [slot] */
  function update(text,slot=36){
    stacks.set(slot,book(text));state.sequence++;transport.observe(domain);
  }
  return {...p,hooks,start,update,counts:()=>[writes,registered,confirmed]};
}

test('原手回包仍为原书时继续等，只有写入后同一手的完整新书才能确认',async t=>{
  const p=channel(t),result=p.start();
  await turn();assert.deepEqual(p.counts(),[1,1,0]);
  p.update('旧页');assert.deepEqual(p.counts(),[1,1,0]);
  p.update('新页');
  assert.deepEqual(await result,{sent:true,saved:book('新页')});
  assert.deepEqual(p.counts(),[1,1,1]);assert.equal(p.clock.pendingCount,0);
});

test('原书改回、换窗、丢失控制、同页被复制和中断后迟到都不能冒充本次保存成功',async t=>{
  for(const action of ['changed','generation','lease','copied','abort','deadline']){
    const p=channel(t),result=p.start();await turn();
    if(action==='changed')p.update('其他页');
    if(action==='generation')p.state.generation++;
    if(action==='lease')p.state.valid=false;
    if(action==='copied')p.stacks.set(9,book('新页'));
    if(action==='abort')p.abort.abort();
    if(action==='deadline')p.clock.advanceTo(5000);
    p.update('新页');assert.deepEqual(await result,{sent:true,saved:null},action);
    assert.deepEqual(p.counts(),[1,1,0],action);assert.equal(p.clock.pendingCount,0);
  }
});

test('写出前同槽即使收到等值原书也要重新取证，原请求不再发送',async t=>{
  const p=channel(t);
  p.hooks.beforeCommit=()=>p.update('旧页');
  assert.deepEqual(await p.start(),{sent:false,saved:null});
  assert.deepEqual(p.counts(),[0,0,0]);
});

test('副手提交后同步返回书籍时也只确认一次，未决操作不会抢占另一只手',async t=>{
  const p=channel(t);p.stacks.set(45,book('旧页'));
  p.hooks.beforeReceipt=()=>p.update('新页',45);
  const one=p.start(45);
  assert.deepEqual(await p.start(),{sent:false,saved:null});
  assert.deepEqual(await one,{sent:true,saved:book('新页')});
  p.update('新页',45);assert.deepEqual(p.counts(),[1,1,1]);
});

function controller(){
  const p=player(),{scope,stacks,state,context}=p;
  const calls={saves:0,moves:0,selections:0};
  stacks.set(36,{id:'minecraft:apple',count:1,components:[]});stacks.set(9,book('旧页'));
  const initial=/** @type {ReturnType<ControlPorts['selection']>} */({scope,source:'initial',selected:0});
  /** @type {ControlPorts} */
  const ports={getDomain:()=>p.domain,valid:()=>state.valid,snapshot:p.snapshot,selection:()=>initial,
    exchange:async(from,to)=>{
      calls.moves++;const held=stacks.get(from);assert.ok(held);assert.ok(!stacks.has(to));
      stacks.delete(from);stacks.set(to,held);state.sequence++;
      return {status:'completed'};
    },
    selectHotbar:async()=>{calls.selections++;return {status:'notSent',selectedHotbarSlot:0,sentToServer:false,serverCorrectionSlot:null};},
    withControls:async(c,run)=>run(p.lease),
    save:async()=>{calls.saves++;return {sent:false,saved:null};}
  };
  const run=()=>createBookControl(ports).prepare({...input,slot:9})(context);
  return {...p,calls,ports,run};
}

test('保存端口未返回、已确认后收尾抛错和回包后等值换书分别保留真实写出状态',async()=>{
  for(const stage of ['before','during','after','copy']){
    const p=controller();
    const active={...p.ports.selection(),source:/** @type {const} */('sent')};
    p.ports.selection=()=>active;
    p.stacks.delete(36);
    p.ports.withControls=async(c,run)=>{
      if(stage==='before')throw Error('未授予');
      const saved=await run(p.lease);
      if(stage==='after')throw Error('未收敛');
      p.stacks.set(36,book('新页'));p.state.sequence++;
      return saved;
    };
    p.ports.save=async()=>{
      if(stage==='during')throw Error('回执不可读');
      const saved=book('新页');p.stacks.set(36,saved);p.state.sequence++;
      return {sent:true,saved};
    };
    const result=await p.run(),data=/** @type {Data} */(result.data);
    assert.equal(result.outcome,stage==='copy'?'partial':'unknown',stage);
    assert.equal(data.sentToServer,stage==='before'?false:stage==='during'?null:true,stage);
    assert.equal(data.confirmedCount,stage==='after'||stage==='copy'?1:0,stage);
    assert.equal(p.calls.moves,1,stage);
  }
});

test('借用空快捷栏后选槽明确未发，在同一授权和原有槽位仍可核实的条件下归还书与笔',async()=>{
  const p=controller(),result=await p.run();
  assert.equal(result.outcome,'unmet');assert.equal(/** @type {Data} */(result.data).sentToServer,false);
  assert.deepEqual(p.calls,{saves:0,moves:2,selections:1});
  assert.deepEqual(p.stacks.get(9),book('旧页'));assert.equal(p.stacks.has(37),false);
});

test('原书被替换或选槽写出未知时不得擅自移动书籍',async()=>{
  for(const changed of [true,false]){
    const p=controller();
    p.ports.selectHotbar=async()=>{
      if(changed){p.stacks.set(37,book('他人换入'));p.state.sequence++;}
      return {status:changed?'notSent':'unknown',selectedHotbarSlot:0,sentToServer:false,serverCorrectionSlot:null};
    };
    const result=await p.run();
    assert.equal(result.outcome,changed?'partial':'unknown');
    assert.equal(p.calls.moves,1);assert.equal(p.calls.saves,0);
  }
});

test('借用快捷栏期间书被换成等值副本，写前按实际槽位来源停止',async()=>{
  const p=controller();
  let current=p.ports.selection();
  p.ports.selection=()=>current;
  p.ports.selectHotbar=async index=>{
    current={...current,selected:index,source:'sent'};
    p.stacks.set(37,book('旧页'));p.state.sequence++;
    return {status:'selected',selectedHotbarSlot:index,sentToServer:true,serverCorrectionSlot:null};
  };
  await p.run();assert.equal(p.calls.saves,0);
});

test('写出后同一下标的服务端选槽回包不遮蔽保存，其他下标或不确定选槽中止确认',async()=>{
  for(const source of ['same','different','uncertain']){
    const p=controller();
    const initial={...p.ports.selection(),source:/** @type {const} */('sent')};
    let current=/** @type {ReturnType<ControlPorts['selection']>} */(initial);
    p.ports.selection=()=>current;
    p.stacks.set(36,book('旧页'));p.stacks.delete(9);
    p.ports.save=async(_plan,slot,_context,_lease,valid)=>{
      const selected=source==='different'?1:0;
      current={...initial,selected,source:source==='uncertain'?'uncertain':'server',lastServerInput:{sequence:2,slot:selected}};
      p.state.sequence++;
      const saved=book('新页');p.stacks.set(slot,saved);
      return {sent:true,saved:valid(true)?saved:null};
    };
    const result=await createBookControl(p.ports).prepare(input)(p.context);
    assert.equal(result.outcome,source==='same'?'achieved':'unknown');
  }
});
