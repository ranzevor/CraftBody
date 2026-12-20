import test from 'node:test';
import assert from 'node:assert/strict';
import { planEquipment, naturalEquipmentSlot, canWear, removalReason } from '../src/inventory/equipment.js';
import { createInventoryTransactions, predictInventoryPickup } from '../src/inventory/inventoryTransactions.js';
import { inventoryStackState, sameInventoryItem } from '../src/inventory/inventoryItem.js';
import { playerWindowLayout, menuWindowLayout } from '../src/inventory/windowLayout.js';
import { closeWithEmptyCursor, hasEmptyWindowInputs } from '../src/inventory/windowClosing.js';
import { inventoryTransactionSnapshot } from '../src/inventory/inventoryTransactionSnapshot.js';
import { classifyInventory } from '../src/inventory/classification.js';
import { FakeClock } from './helpers/fakeClock.js';

/** @typedef {import('../src/contracts/inventory-transaction.js').InventoryStack} Stack */
/** @typedef {import('../src/contracts/inventory-transaction.js').InventoryTransactionSnapshot} Snapshot */
/** @typedef {import('../src/contracts/inventory-transaction.js').InventoryClickSubmission} Submission */
/** @typedef {import('../src/contracts/inventory-transaction.js').InventoryClickCommand} Command */
/** @typedef {import('../src/contracts/inventory-transaction.js').InventoryClickFence} Fence */
/** @typedef {import('../src/contracts/player-inventory.js').InventorySlot} Slot */
const scope = Object.freeze({ sessionRef: 'inventory-transactions', epoch: 1, configurationEpoch: 1, dimensionEpoch: 1, entityRevision: 1 });

/** @param {number} count @param {string} [id] @param {number} [maximum] @returns {Stack} */
function stack(count, id = 'minecraft:stone', maximum = 64) {
  return Object.freeze({ id, count, components: Object.freeze([Object.freeze({ type: 'minecraft:max_stack_size', value: maximum })]), patch: Object.freeze([]) });
}
/** @param {Stack|null} value @param {number} index @param {number} [sequence] @param {number} [windowId] @returns {Slot} */
function slot(value, index, sequence = 1, windowId = 0) {
  return Object.freeze({ kind: value ? 'resolved' : 'empty', value: value ?? Object.freeze({ kind: 'empty' }), reason: null,
    source: Object.freeze({ sequence, kind: 'setSlot', windowId, stateId: sequence, slot: index }) });
}
test('信标支付槽必须有本窗的空槽回包，关窗前再次核实，不动任何支付物',async()=>{
  const view={...state(),windowId:3,layout:menuWindowLayout('minecraft:beacon'),lastSequence:2,
    slots:Array.from({length:37},(_,i)=>slot(null,i,2,3))};
  for(const phase of ['occupied','earlier','other','missing','replaced','empty']){
    let reads=0;
    const impossible=async()=>assert.fail('不可代支付或处理物品');
    const result=await closeWithEmptyCursor({current:()=>true,snapshot:()=>{
      reads++;
      if(phase==='empty'||phase==='replaced'&&reads===1)return view;
      const first=phase==='missing'?null:phase==='earlier'?slot(null,0,1,3):
        phase==='other'?slot(null,0,2,4):slot(stack(1),0,2,3);
      return {...view,slots:[first,...view.slots.slice(1)]};
    },click:impossible,takeInput:impossible,confirm:()=>{},send:async()=>{
      assert.equal(phase,'empty');return {closed:true,sent:true,uncertain:false};
    }});
    assert.equal(result.outcome,phase==='empty'?'achieved':'unmet');
    if(phase!=='empty')assert.match(result.data.message??'',/信标支付槽/);
  }
});

test('光标上的收纳袋可用左键整体放入空玩家槽，右键保留专用语义', async () => {
  const f = fixture({auto: true, state: state(null, stack(1, 'minecraft:bundle', 1))});
  assert.throws(() => predictInventoryPickup(f.read(), 9, 1), /收纳袋/);
  const result = await closeWithEmptyCursor({current: () => true, snapshot: f.read,
    click: (slot, before) => f.service.click({slot, button: 0}, f.context, f.lease, before),
    confirm: () => {}, send: async () => ({closed: true, sent: true, uncertain: false})});
  assert.equal(result.outcome, 'achieved');
  assert.equal(result.data.restoredCount, 1);
  assert.equal(inventoryStackState(f.read().slots[9]).stack?.id, 'minecraft:bundle');
  assert.equal(f.read().cursor?.kind, 'empty');
});

test('收纳袋整堆超过单槽容量时不拆分，服务器增大容量时可整堆放入', async () => {
  const overfull = fixture({auto: true, state: state(null, stack(2, 'minecraft:bundle', 1))});
  assert.throws(() => predictInventoryPickup(overfull.read(), 9, 0), /收纳袋/);
  const result = await closeWithEmptyCursor({current: () => true, snapshot: overfull.read,
    click: async () => { throw new Error('超量收纳袋不应发送点击'); },
    confirm: () => {}, send: async () => { throw new Error('超量收纳袋不应发送关窗'); }});
  assert.equal(result.outcome, 'unmet');
  assert.equal(result.data.restoredCount, 0);
  assert.equal(inventoryStackState(overfull.read().cursor).count, 2);
  const whole = predictInventoryPickup(state(null, stack(2, 'minecraft:bundle', 2)), 9, 0);
  assert.equal(whole.cursor.count, 0);
  assert.equal(whole.slot.count, 2);
});

test('关窗先把光标存入玩家已有堆和空格，容量不足不会触发点击或关窗', async () => {
  const layout=menuWindowLayout('minecraft:generic_9x1');
  for(const fullBag of [false,true]){
    const slots=Array.from({length:layout.slotCount},(_,i)=>slot(i<9||i===10&&!fullBag?null:i===9?stack(63):stack(64,'minecraft:dirt'),i,1,1));
    const f=fixture({auto:true,state:{...state(),windowId:1,generation:1,layout,slots,cursor:slot(stack(3),-1,1,1)}});
    let closed=0,confirmed=0;
    const result=await closeWithEmptyCursor({current:()=>true,snapshot:f.read,
      click:(i,before)=>f.service.click({slot:i,button:0},f.context,f.lease,before),
      confirm:()=>{confirmed++;},send:async()=>{closed++;assert.equal(f.read().cursor?.kind,'empty');return {closed:true,sent:true,uncertain:false};}});
    assert.equal(result.outcome,fullBag?'unmet':'achieved');
    assert.equal(result.data.restoredCount,fullBag?0:3);
    assert.equal(closed,fullBag?0:1);assert.equal(confirmed,fullBag?0:2);
    assert.deepEqual(f.sent.map(c=>c.slot),fullBag?[]:[9,10]);
    if(!fullBag){assert.equal(inventoryStackState(f.read().slots[9]).count,64);assert.equal(inventoryStackState(f.read().slots[10]).count,2);}
  }
});

test('切石机关窗只归还原料，预览不算产物，满包、旧窗口或来源未同步时不点击',async()=>{
  const layout=menuWindowLayout('minecraft:stonecutter');
  for(const phase of ['return','empty','full','wrong','early']){
    const id=3,material=stack(1),preview=stack(2,'minecraft:stone_slab');
    const slots=Array.from({length:38},(_,index)=>slot(index===0?(phase==='empty'?null:material):
      index===1?preview:phase==='full'?stack(64,'minecraft:dirt'):null,index,2,id));
    if(phase==='wrong')slots[0]=slot(material,0,2,4);
    if(phase==='early')slots[0]=slot(material,0,1,3);
    let closes=0,confirmations=0;
    /** @type {(change:(current:Snapshot)=>Snapshot)=>void} */let update=()=>assert.fail();
    const f=fixture({state:{...state(),layout,slots,cursor:slot(null,-1,2,id),windowRef:'cut',windowId:id,generation:2,lastSequence:2},
      send:async(command,fence)=>{
        assert.equal(phase,'return');assert.equal(command.button,0);assert.ok([0,2].includes(command.slot));
        assert.ok(fence.beforeSend());
        update(view=>{
          const next=[...view.slots],seq=view.lastSequence+1;
          next[command.slot]=slot(command.slot===0?null:material,command.slot,seq,id);
          return {...view,slots:next,cursor:slot(command.slot===0?material:null,-1,seq,id),lastSequence:seq,stateId:seq};
        });
        return {status:'sent'};
      }});
    update=f.set;
    const receipt=await closeWithEmptyCursor({current:()=>true,snapshot:f.read,
      click:(index,before)=>f.service.click({slot:index,button:0},f.context,f.lease,before),
      takeInput:(index,before,valid)=>f.service.takeCraftingInput(index,f.context,f.lease,before,valid),
      confirm:()=>{confirmations++;},send:async()=>{closes++;return {closed:true,sent:true,uncertain:false};}});
    const closed=['empty','return'].includes(phase);
    assert.equal(receipt.outcome,closed?'achieved':'unmet',phase);
    assert.equal(receipt.data.restoredCount,Number(phase==='return'));
    assert.equal(closes,Number(closed));assert.equal(confirmations,phase==='return'?2:0);
    assert.deepEqual(f.sent.map(row=>row.slot),phase==='return'?[0,2]:[]);
    assert.equal(f.read().slots[1],slots[1]);
  }
});

/** @param {Stack|null} [first] @param {Stack|null} [second] @param {Stack|null} [cursor] @returns {Snapshot} */
function merchantState(first=null,second=null,cursor=null){
  const layout=menuWindowLayout('minecraft:merchant'),windowId=3;
  const items=[first,second,stack(3,'minecraft:bread'),stack(63,'minecraft:emerald'),stack(62,'minecraft:wheat'),null];
  const slots=Array.from({length:layout.slotCount},(_,i)=>slot(i<items.length?items[i]:stack(64),i,2,windowId));
  return {...state(),windowId,windowRef:'merchant',generation:2,stateId:2,lastSequence:2,layout,slots,cursor:slot(cursor,-1,2,windowId)};
}

test('交易关窗先收光标，再按回包归还两格支付物，绝不领取 2 号预览',async()=>{
  const emerald=stack(3,'minecraft:emerald'),wheat=stack(2,'minecraft:wheat');
  const before=merchantState(emerald,wheat,stack(1,emerald.id)),f=fixture({state:before});
  let closes=0,confirmed=0;
  assert.equal(hasEmptyWindowInputs(before),false);
  const closing=closeWithEmptyCursor({current:()=>true,snapshot:f.read,
    takeInput:(i,view,canTake)=>f.service.takeCraftingInput(i,f.context,f.lease,view,canTake),
    click:(i,view)=>f.service.click({slot:i,button:0},f.context,f.lease,view),
    confirm:()=>{confirmed++;},send:async()=>{
      closes++;assert.equal(hasEmptyWindowInputs(f.read()),true);assert.equal(f.read().cursor?.kind,'empty');
      return {closed:true,sent:true,uncertain:false};
    }});
  /** @type {readonly [number,Stack|null,Stack|null][]} */
  const changes=[[3,stack(64,emerald.id),null],[0,null,emerald],[5,emerald,null],[1,null,wheat],[4,stack(64,wheat.id),null]];
  for(const [index,[position,item,carried]] of changes.entries()){
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(f.sent.length,index+1);assert.equal(closes,0);
    assert.deepEqual([f.sent[index].slot,f.sent[index].button],[position,0]);
    f.set(view=>{
      const sequence=view.lastSequence+1,slots=[...view.slots];
      slots[position]=slot(item,position,sequence,view.windowId);
      return {...view,slots,cursor:slot(carried,-1,sequence,-1),lastSequence:sequence,stateId:sequence};
    });
  }
  const result=await closing;
  assert.deepEqual([result.outcome,result.data.restoredCount,confirmed,closes],['achieved',6,5,1]);
  assert.equal(f.read().slots[2],before.slots[2]);
  assert.deepEqual([3,4,5].map(i=>inventoryStackState(f.read().slots[i]).count),[64,64,3]);
});

test('交易支付槽需要本窗完整来源，关窗前重核代次、引用和两个空槽',async()=>{
  const empty=merchantState(),impossible=async()=>assert.fail('空槽或来源未确认时不能点击');
  const base=slot(null,1,2,empty.windowId);
  /** @type {(Slot|null)[]} */
  const invalid=[null,slot(null,1,2,4),slot(null,0,2,3),slot(null,1,1,3),
    {...base,kind:'unresolved',value:null,reason:'itemStackUnavailable'}];
  for(const second of invalid){
    const view={...empty,slots:[empty.slots[0],second,...empty.slots.slice(2)]};
    assert.equal(hasEmptyWindowInputs(view),false);
    const result=await closeWithEmptyCursor({current:()=>true,snapshot:()=>view,
      takeInput:impossible,click:impossible,confirm:()=>assert.fail(),send:impossible});
    assert.equal(result.outcome,'unmet');
  }
  for(const last of [empty,{...empty,generation:3},{...empty,windowRef:'other'},{...empty,stateId:null},
    {...empty,lastFullSequence:null},{...empty,slots:empty.slots.slice(0,-1)},merchantState(stack(1)),merchantState(null,stack(1))]){
    let reads=0,closed=false;
    const result=await closeWithEmptyCursor({current:()=>true,snapshot:()=>++reads===1?empty:last,
      takeInput:impossible,click:impossible,confirm:()=>assert.fail(),
      send:async()=>{closed=true;return {closed:true,sent:true,uncertain:false};}});
    assert.equal(closed,last===empty);
    assert.equal(result.outcome,closed?'achieved':'unmet');
  }
});

test('交易支付物与光标不能复用同一空位，取回前容量变化或取回未确认均不发关窗',async()=>{
  const blocked=merchantState(stack(1,'minecraft:emerald'),stack(1,'minecraft:apple'),stack(1,'minecraft:bread'));
  const impossible=async()=>assert.fail('容量不足或效果未决时不能继续操作');
  const full=await closeWithEmptyCursor({current:()=>true,snapshot:()=>blocked,
    takeInput:impossible,click:impossible,confirm:()=>assert.fail(),send:impossible});
  assert.deepEqual([full.outcome,full.data.restoredCount],['unmet',0]);
  for(const mode of ['capacity','unknown']){
    const f=fixture({state:merchantState(null,stack(1,'minecraft:apple'))});
    const pending=closeWithEmptyCursor({current:()=>true,snapshot:f.read,click:impossible,confirm:()=>assert.fail(),send:impossible,
      takeInput:(i,view,canTake)=>{
        assert.equal(i,1);assert.ok(canTake());
        if(mode==='capacity'){
          f.set(current=>({...current,stateId:3,lastSequence:3,slots:current.slots.map((old,index)=>index===5?slot(stack(64),5,3,3):old)}));
          assert.equal(canTake(),false);
        }
        return f.service.takeCraftingInput(i,f.context,f.lease,view,canTake);
      }});
    if(mode==='unknown'){
      await new Promise(resolve=>setImmediate(resolve));
      assert.deepEqual(f.sent.map(command=>command.slot),[1]);
      f.controller.abort();
    }
    const result=await pending;
    assert.deepEqual([result.outcome,result.data.sentToServer,result.data.restoredCount],
      [mode==='capacity'?'unmet':'unknown',false,0]);
    assert.equal(f.sent.length,mode==='capacity'?0:1);
  }
});

test('工作台关窗先为光标和九格合计容量，容量不足时保留原料', async () => {
  const layout = menuWindowLayout('minecraft:crafting'), id = 3;
  const slots = Array.from({length:46}, (_,i) => slot(
    i === 1 ? stack(1, 'minecraft:oak_log') : i === 2 ? stack(2, 'minecraft:wheat') :
      i >= 11 ? stack(64,'minecraft:cobblestone') : null, i, 1, id));
  const f = fixture({auto:true,state:{...state(),windowId:id,generation:1,layout,slots,cursor:slot(null,-1,1,id)}});
  const impossible = async () => { throw new Error('单一空位不能接收两种不同的物品'); };
  const r = await closeWithEmptyCursor({current:()=>true,snapshot:f.read,takeInput:impossible,click:impossible,confirm:()=>{},send:impossible});
  assert.equal(r.outcome,'unmet');assert.equal(r.data.restoredCount,0);assert.equal(r.data.sentToServer,false);
  assert.equal(inventoryStackState(f.read().slots[1]).count,1);
  assert.equal(inventoryStackState(f.read().slots[2]).count,2);
});

test('工作台关窗只取输入槽，光标和输入按真实确认数量归还',async () => {
  const layout=menuWindowLayout('minecraft:crafting'), id=3;
  const slots=Array.from({length:46},(_,i)=>slot(
    i===0?stack(4,'minecraft:oak_planks'):i===1?stack(3):i===2?stack(2,'minecraft:dirt'):
      i===10?stack(63):i===12?stack(62,'minecraft:dirt'):i>12?stack(64,'minecraft:cobblestone'):null,i,1,id));
  const f=fixture({state:{...state(),windowId:id,generation:1,layout,slots,cursor:slot(stack(1),-1,1,id)}});
  let closed=0;
  const closing=closeWithEmptyCursor({current:()=>true,snapshot:f.read,
    takeInput:(i,before)=>f.service.takeCraftingInput(i,f.context,f.lease,before,()=>true),
    click:(i,before)=>f.service.click({slot:i,button:0},f.context,f.lease,before),confirm:()=>{},
    send:async()=>{closed++;assert.equal(f.read().cursor?.kind,'empty');assert.ok(f.read().slots.slice(1,10).every(v=>v?.kind==='empty'));
      return {closed:true,sent:true,uncertain:false};}});
  /** @type {readonly [number,Stack|null,Stack|null][]} */
  const updates=[[10,stack(64),null],[1,null,stack(3)],[11,stack(3),null],
    [2,null,stack(2,'minecraft:dirt')],[12,stack(64,'minecraft:dirt'),null]];
  for(const [index,[position,item,carried]] of updates.entries()){
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(f.sent.length,index+1);
    assert.deepEqual([f.sent[index].slot,f.sent[index].button],[position,0]);
    f.set(before=>{
      const sequence=before.lastSequence+1,next=[...before.slots];
      next[position]=slot(item,position,sequence,id);
      return {...before,stateId:sequence,lastSequence:sequence,slots:next,cursor:slot(carried,-1,sequence,-1)};
    });
  }
  const r=await closing;
  assert.equal(r.outcome,'achieved');assert.equal(r.data.restoredCount,6);assert.equal(closed,1);
  assert.deepEqual(f.sent.map(c=>c.slot),[10,1,11,2,12]);assert.equal(inventoryStackState(f.read().slots[0]).count,4);
  assert.deepEqual([10,11,12].map(i=>inventoryStackState(f.read().slots[i]).count),[64,3,64]);
});

/** @param {Stack|null} [target] @param {Stack|null} [cursor] @returns {Snapshot} */
function state(target = stack(8), cursor = null) {
  const items = Array.from({ length: 46 }, (_, index) => slot(index === 9 ? target : null, index));
  return Object.freeze({ scope, windowId: 0, generation: 0, stateId: 1, lastSequence: 1, lastFullSequence: 1,
    layout: playerWindowLayout, slots: Object.freeze(items), cursor: slot(cursor, -1) });
}
/** @param {{state?:Snapshot,send?:(command:Command,fence:Fence)=>Promise<Submission>,auto?:boolean,refreshAll?:boolean}} [options] */
function fixture(options = {}) {
  let current = options.state ?? state(), valid = true;
  const clock = new FakeClock(), controller = new AbortController();
  const context = Object.freeze({ ...scope, executionGeneration: 1, contextRef: 'click-context', operationRef: 'click-operation',
    parentContextRef: null, authorizationScope: { botRef: 'bot-a', permissions: ['inventory'] }, clock,
    signal: controller.signal, deadlineMonoMs: 1000, operationDeadlineMonoMs: 1000 });
  const lease = Object.freeze({ ...scope, executionGeneration: 1, leaseRef: 'inventory-lease', ownerOperationRef: context.operationRef,
    resources: /** @type {const} */ (['hand', 'window']), leaseRevision: 1, expiresAtMonoMs: 1000, state: /** @type {const} */ ('granted') });
  /** @type {Command[]} */ const sent = [];
  const service = createInventoryTransactions({ snapshot: () => current,
    validate: (_context, _lease) => valid ? { valid: true } : { valid: false, reason: 'staleLease' },
    sendClick: async (command, _context, _lease, fence) => {
      sent.push(command);
      if (options.send) return options.send(command, fence);
      if (!fence.beforeSend()) return { status: 'notSent', reason: 'fenceRejected' };
      if (options.auto) {
        const prediction = predictInventoryPickup(current, command.slot, command.button);
        const nextSlot = prediction.slot.stack ? { ...prediction.slot.stack, count: prediction.slot.count } : null;
        const nextCursor = prediction.cursor.stack ? { ...prediction.cursor.stack, count: prediction.cursor.count } : null;
        set(current => {
          const sequence = current.lastSequence + 1;
          const slots = options.refreshAll ? current.slots.map((entry, index) => {
            const previous = inventoryStackState(entry);
            return slot(previous.stack && { ...previous.stack, count: previous.count }, index, sequence);
          }) : [...current.slots];
          slots[command.slot] = slot(nextSlot, command.slot, sequence);
          return { ...current, lastSequence: sequence, stateId: sequence, lastFullSequence: options.refreshAll ? sequence : current.lastFullSequence,
            slots: Object.freeze(slots), cursor: slot(nextCursor, -1, sequence) };
        });
      }
      return { status: 'sent' };
    } });
  /** @param {(current:Snapshot)=>Snapshot} update */
  function set(update) { current = Object.freeze(update(current)); service.observe(); }
  return { service, clock, controller, context, lease, sent, set, read: () => current, expireLease: () => { valid = false; service.observe(); } };
}

test('穿戴匹配完整组件、原版头盔许可、副手普通容量和动态取下禁止条件',()=>{
  const helmet=stack(1,'minecraft:iron_helmet',1),pumpkin=stack(4,'minecraft:carved_pumpkin');
  const cursed={...helmet,components:[...helmet.components,{type:'minecraft:enchantments',value:{levels:[{id:'custom:lock',level:1}],showInTooltip:true}}]};
  function slots(/** @type {Record<string,Stack>} */ filled){const base=state(null);return {...base,slots:base.slots.map((_,i)=>slot(filled[i]??null,i))};}
  const blocked=/** @param {import('../src/contracts/inventory-transaction.js').EquipmentSlotName} name @param {Stack} item */(name,item)=>removalReason(name,item,0,id=>id==='custom:lock');
  assert.equal(naturalEquipmentSlot('minecraft:carved_pumpkin'),'head');assert.equal(naturalEquipmentSlot('minecraft:jack_o_lantern'),'main');
  assert.equal(naturalEquipmentSlot('minecraft:elytra'),'torso');assert.equal(naturalEquipmentSlot('minecraft:shield'),'off');
  assert.equal(canWear('head',stack(1)),false);assert.equal(canWear('off',stack(64)),true);
  assert.equal(removalReason('head',cursed,0,()=>null),'equipmentRulesUnavailable');assert.equal(removalReason('head',cursed,1,()=>true),null);
  assert.equal(removalReason('off',cursed,0,()=>true),null);
  assert.equal(planEquipment('unequip',{equipmentSlot:'head'},slots({5:cursed}),0,blocked).reason,'bindingArmor');
  assert.equal(planEquipment('equip',{item:'iron_helmet'},slots({9:helmet,10:cursed}),0,blocked).reason,'ambiguousEquipment');
  assert.equal(planEquipment('equip',{item:'iron_helmet',from:10},slots({9:helmet,10:cursed}),0,blocked).from,10);
  assert.equal(planEquipment('equip',{item:'diamond_helmet',from:9},slots({9:helmet}),0,blocked).reason,'itemMismatch');
  const swap=planEquipment('equip',{equipmentSlot:'head',from:9},slots({5:helmet,9:pumpkin}),0,blocked);
  assert.deepEqual(swap.steps.map(s=>[s.from,s.to,s.count]),[[5,10,1],[9,5,1]]);
  const full=Object.fromEntries(Array.from({length:36},(_,i)=>[i+9,stack(64)]));full[5]=helmet;full[9]=pumpkin;
  const denied=planEquipment('equip',{equipmentSlot:'head',from:9},slots(full),0,blocked);assert.equal(denied.reason,'noEquipmentStorage');assert.deepEqual(denied.steps,[]);
  const unload=planEquipment('unequip',{equipmentSlot:'off'},slots({45:stack(4),10:stack(55)}),0,blocked);
  assert.equal(unload.to,10);assert.equal(unload.steps[0].count,4);
});

test('未指定目标的卸装预检全部容量，保留整堆目标并排除组件不同与当前主手槽',()=>{
  const torch='minecraft:torch';
  /** @param {number} first @param {number} second */
  function bag(first,second){
    const full=state(null);
    const slots=full.slots.map((entry,i)=>i===45?slot(stack(64,torch),i):i>=9&&i<=44?
      slot(i===9?stack(first,torch):i===10?stack(second,torch):stack(64),i):entry);
    return {...full,slots};
  }
  for(const [first,second] of [[32,32],[31,33]]){
    const full=bag(first,second);
    const plan=planEquipment('unequip',{equipmentSlot:'off'},full,0,()=>null);
    assert.equal(plan.reason,null);assert.equal(plan.to,null);
    assert.deepEqual(plan.steps.map(s=>[s.from,s.to,s.source.count,s.target.count,s.count]),[
      [45,9,64,first,64-first],[45,10,first,second,first]]);
    const explicit=planEquipment('unequip',{equipmentSlot:'off',to:9},full,0,()=>null);
    assert.equal(explicit.reason,'noEquipmentStorage');assert.deepEqual(explicit.steps,[]);
  }
  const short=bag(33,32);
  const insufficient=planEquipment('unequip',{equipmentSlot:'off'},short,0,()=>null);
  assert.equal(insufficient.reason,'noEquipmentStorage');assert.deepEqual(insufficient.steps,[]);
  const distinct=bag(32,32);
  distinct.slots[10]=slot(stack(16,torch,32),10);
  assert.equal(planEquipment('unequip',{equipmentSlot:'off'},distinct,0,()=>null).reason,'noEquipmentStorage');
  distinct.slots[11]=slot(null,11);
  const single=planEquipment('unequip',{equipmentSlot:'off'},distinct,0,()=>null);
  assert.deepEqual(single.steps.map(s=>[s.to,s.count]),[[11,64]]);assert.equal(single.to,11);
  const hand=bag(32,32);hand.slots[36]=slot(stack(64,torch),36);
  const main=planEquipment('unequip',{equipmentSlot:'main'},hand,0,()=>null);
  assert.deepEqual(main.steps.map(s=>[s.from,s.to]),[[36,9],[36,10]]);
});

test('普通拾取左右键、合并、互换和原生99槽位上限分别预测', () => {
  const full = predictInventoryPickup(state(stack(9)), 9, 0);
  assert.equal(full.slot.count, 0); assert.equal(full.cursor.count, 9);
  const half = predictInventoryPickup(state(stack(9)), 9, 1);
  assert.equal(half.slot.count, 4); assert.equal(half.cursor.count, 5);
  const merge = predictInventoryPickup(state(stack(62), stack(8)), 9, 0);
  assert.equal(merge.slot.count, 64); assert.equal(merge.cursor.count, 6);
  const place = predictInventoryPickup(state(null, stack(8)), 9, 1);
  assert.equal(place.slot.count, 1); assert.equal(place.cursor.count, 7);
  const swap = predictInventoryPickup(state(stack(3, 'minecraft:dirt'), stack(8)), 9, 1);
  assert.equal(swap.slot.stack?.id, 'minecraft:stone'); assert.equal(swap.cursor.stack?.id, 'minecraft:dirt');
  const bounded = predictInventoryPickup(state(null, stack(150, 'minecraft:stone', 200)), 9, 0);
  assert.equal(bounded.slot.count, 99); assert.equal(bounded.cursor.count, 51);
  const removedMaximum = { ...stack(2), components: [], patch: [{ type: 'minecraft:max_stack_size', removed: true, value: null }] };
  const fallback = predictInventoryPickup(state(null, removedMaximum), 9, 0);
  assert.equal(fallback.slot.count, 1); assert.equal(fallback.cursor.count, 1);
  assert.throws(() => predictInventoryPickup(state(), 0, 0));
  assert.throws(() => predictInventoryPickup(state(stack(1, 'minecraft:bundle')), 9, 0));
});

test('转移目标在拾取回执时被外部修改，余量仅放回兼容来源', async () => {
  /** @type {ReturnType<typeof fixture>|null} */ let value = null;
  let calls = 0;
  value = fixture({ send: async (command, fence) => {
    assert.equal(fence.beforeSend(), true); calls++;
    assert.ok(value);
    value.set(current => {
      const slots = [...current.slots], sequence = current.lastSequence + 1;
      if (calls === 1) {
        slots[9] = slot(null, 9, sequence); slots[10] = slot(stack(1, 'minecraft:dirt'), 10, sequence);
        return { ...current, slots, cursor: slot(stack(8), -1, sequence), lastSequence: sequence, stateId: sequence };
      }
      assert.equal(command.slot, 9);
      slots[9] = slot(stack(8), 9, sequence);
      return { ...current, slots, cursor: slot(null, -1, sequence), lastSequence: sequence, stateId: sequence };
    });
    return { status: 'sent' };
  } });
  const moved = await value.service.moveStack({ from: 9, to: 10 }, value.context, value.lease);
  assert.equal(moved.status, 'partial'); assert.equal(moved.reason, 'targetChanged'); assert.equal(moved.moved, 0);
  assert.equal(calls, 2); assert.equal(inventoryStackState(value.read().cursor).count, 0);
  assert.equal(inventoryStackState(value.read().slots[10]).stack?.id, 'minecraft:dirt');
});

test('有效组件比较忽略差量与组件顺序，保留数值宽度、负零及嵌套物品', () => {
  const first = stack(1);
  const extra = Object.freeze({ type: 'minecraft:custom_data', value: { type: 'compound', value: { number: { type: 'long', value: 1n }, float: { type: 'float', value: NaN } } } });
  const left = { ...first, components: [...first.components, extra], patch: [{ type: 'minecraft:custom_data', value: extra.value }] };
  const right = { ...first, count: 20, components: [extra, ...first.components], patch: [] };
  assert.equal(sameInventoryItem(left, right), true);
  const replace = /** @param {unknown} value */ value => ({ ...right, components: [first.components[0], { type: 'minecraft:custom_data', value }] });
  assert.equal(sameInventoryItem(left, replace({ type: 'compound', value: { float: { type: 'float', value: NaN }, number: { type: 'int', value: 1 } } })), false);
  assert.equal(sameInventoryItem(replace(-0), replace(0)), false);
  const nestedLeft = { ...first, components: [{ type: 'minecraft:container', value: [{ ...left, count: 1 }] }] };
  const nestedRight = { ...first, components: [{ type: 'minecraft:container', value: [{ ...right, count: 1 }] }] };
  assert.equal(sameInventoryItem(nestedLeft, nestedRight), true);
  const enchanted = /** @param {{id:string,level:number}[]} levels */ levels => ({ ...first, components: [{ type: 'minecraft:enchantments', value: { levels, showInTooltip: true } }] });
  const levels = [{ id: 'minecraft:sharpness', level: 3 }, { id: 'minecraft:unbreaking', level: 2 }];
  assert.equal(sameInventoryItem(enchanted(levels), enchanted([...levels].reverse())), true);
});

test('分类不把单边回执当成已确认的库存，换窗不继承原窗口的未决点击',async()=>{
  for(const first of ['slot','cursor','timeout']){
    const value=fixture();
    function classify(generation=0){
      const snapshot=value.read();
      const player={...snapshot,revision:1,externalWindowId:null,selected:0,lastSelectedInput:null,complete:true,unresolvedSlots:[],cursorResolved:true};
      return classifyInventory({},player,{scope,generation,revision:1,lastSequence:snapshot.lastSequence,window:null},
        value.service.hasUnconfirmedClick);
    }
    assert.equal(classify().groups?.[0].count,8);
    const pending=value.service.click({slot:9,button:0},value.context,value.lease);
    await Promise.resolve();
    assert.equal(classify().status,'unavailable');
    assert.equal(classify(1).status,'complete');
    if(first==='timeout')value.clock.advanceTo(1000);
    assert.equal(classify().reason,'inventoryBusy');
    function source(){
      value.set(current=>{
        const slots=[...current.slots],sequence=current.lastSequence+1;
        slots[9]=slot(null,9,sequence);
        return {...current,slots,lastSequence:sequence};
      });
    }
    function cursor(){
      value.set(current=>({...current,cursor:slot(stack(8),-1,current.lastSequence+1),lastSequence:current.lastSequence+1}));
    }
    if(first==='slot')source();else cursor();
    assert.equal(classify().groups,null);
    assert.equal(classify().emptySlots,null);
    if(first==='slot')cursor();else source();
    const result=await pending;
    assert.equal(result.status,first==='timeout'?'unknown':'confirmed');
    assert.equal(classify().status,'complete');
    assert.deepEqual(classify().groups,[]);
    assert.ok(classify().emptySlots?.includes(9));
    assert.equal(value.sent.length,1);
    assert.equal(value.clock.pendingCount,0);
  }
});

test('发送成功后等待槽位与光标真实更新，单侧回执不会提前成功', async () => {
  const value = fixture(), pending = value.service.click({ slot: 9, button: 0 }, value.context, value.lease);
  await Promise.resolve(); let ended = false; void pending.then(() => { ended = true; });
  value.set(current => { const slots = [...current.slots]; slots[9] = slot(null, 9, 2); return { ...current, slots, lastSequence: 2, stateId: 2 }; });
  await Promise.resolve(); assert.equal(ended, false);
  value.set(current => ({ ...current, cursor: slot(stack(8), -1, 3), lastSequence: 3 }));
  const result = await pending;
  assert.equal(result.status, 'confirmed'); assert.equal(result.submission, 'sent'); assert.equal(result.matchesPrediction, true);
  assert.equal(value.sent.length, 1); assert.equal(value.clock.pendingCount, 0);
});

test('排队期间槽位改变使最终发送资格失效，并保持实际状态', async () => {
  /** @type {{value:Fence|null}} */ const fence = { value: null };
  /** @type {(value:Submission)=>void} */ let done = () => {};
  const value = fixture({ send: (_command, guard) => { fence.value = guard; return new Promise(resolve => { done = resolve; }); } });
  const pending = value.service.click({ slot: 9, button: 0 }, value.context, value.lease);
  value.set(current => { const slots = [...current.slots]; slots[9] = slot(stack(4), 9, 2); return { ...current, slots, lastSequence: 2, stateId: 2 }; });
  assert.equal(value.service.hasUnconfirmedClick(value.read()),false);
  assert.ok(fence.value); assert.equal(fence.value.beforeSend(), false);
  done({ status: 'notSent' });
  const result = await pending;
  assert.equal(result.status, 'notSent'); assert.equal(result.reason, 'inventoryChangedBeforeSend');
  assert.equal(inventoryStackState(value.read().slots[9]).count, 4); assert.equal(value.clock.pendingCount, 0);
});

test('发送后无回执到期保留未知效果，迟到更新不重发或改写终态', async () => {
  const value = fixture(), pending = value.service.click({ slot: 9, button: 0 }, value.context, value.lease);
  await Promise.resolve(); value.clock.advanceTo(1000);
  const result = await pending;
  assert.equal(result.status, 'unknown'); assert.equal(result.submission, 'sent'); assert.equal(result.reason, 'expired');
  const nextContext = { ...value.context, deadlineMonoMs: 2000, operationDeadlineMonoMs: 2000 };
  const repeated = await value.service.click({ slot: 9, button: 0 }, nextContext, value.lease);
  assert.equal(repeated.reason, 'inventoryEffectUnknown'); assert.equal(value.sent.length, 1);
  value.set(current => { const slots = [...current.slots]; slots[9] = slot(null, 9, 2); return { ...current, slots, cursor: slot(stack(8), -1, 2), lastSequence: 2 }; });
  assert.equal(value.service.observe(), false); assert.equal(result.status, 'unknown'); assert.equal(value.sent.length, 1); assert.equal(value.clock.pendingCount, 0);
});

test('提交期间取消、窗口切换与租约失效分别收敛，取消后的发送资格不可复用', async () => {
  for (const kind of ['cancel', 'window', 'lease']) {
    const value = fixture(), pending = value.service.click({ slot: 9, button: 0 }, value.context, value.lease);
    await Promise.resolve();
    if (kind === 'cancel') value.controller.abort();
    else if (kind === 'window') value.set(current => ({ ...current, generation: 2 }));
    else value.expireLease();
    assert.equal((await pending).status, 'unknown'); assert.equal(value.clock.pendingCount, 0);
  }
  /** @type {{value:Fence|null}} */ const fence = { value: null };
  const value = fixture({ send: async (_command, guard) => { fence.value = guard; return new Promise(() => {}); } });
  const pending = value.service.click({ slot: 9, button: 0 }, value.context, value.lease);
  value.controller.abort(); assert.equal((await pending).status, 'notSent');
  assert.ok(fence.value); assert.equal(fence.value.beforeSend(), false);
});

test('实际回执与预测不符时返回实际结果，同一窗口拒绝并发点击', async () => {
  const value = fixture(), first = value.service.click({ slot: 9, button: 0 }, value.context, value.lease);
  assert.equal((await value.service.click({ slot: 10, button: 0 }, value.context, value.lease)).reason, 'inventoryBusy');
  await Promise.resolve();
  value.set(current => { const slots = [...current.slots]; slots[9] = slot(stack(6), 9, 2); return { ...current, slots, cursor: slot(stack(2), -1, 2), lastSequence: 2, stateId: 2 }; });
  const result = await first;
  assert.equal(result.status, 'confirmed'); assert.equal(result.matchesPrediction, false); assert.equal(result.reason, 'serverChangedOutcome');
  assert.equal(inventoryStackState(result.after?.cursor).count, 2);
});

test('发送失败按最终提交点区分未发送与未知，确认真实状态后可完成未知发送', async () => {
  const before = fixture({ send: async () => { throw new Error('beforeSend'); } });
  assert.equal((await before.service.click({ slot: 9, button: 0 }, before.context, before.lease)).status, 'notSent');
  const after = fixture({ send: async (_command, fence) => { assert.equal(fence.beforeSend(), true); throw new Error('afterSend'); } });
  assert.equal((await after.service.click({ slot: 9, button: 0 }, after.context, after.lease)).status, 'unknown');
  const uncertain = fixture({ send: async (_command, fence) => { assert.equal(fence.beforeSend(), true); return { status: 'unknown' }; } });
  const pending = uncertain.service.click({ slot: 9, button: 0 }, uncertain.context, uncertain.lease);
  await Promise.resolve(); uncertain.set(current => { const slots = [...current.slots]; slots[9] = slot(null, 9, 2); return { ...current, slots, cursor: slot(stack(8), -1, 2), lastSequence: 2 }; });
  const result = await pending; assert.equal(result.status, 'confirmed'); assert.equal(result.submission, 'unknown');
});

test('整栈转移按服务器回执推进，目标容量不足时第三次点击放回余量', async () => {
  const full = fixture({ auto: true });
  const moved = await full.service.moveStack({ from: 9, to: 10 }, full.context, full.lease);
  assert.equal(moved.status, 'completed'); assert.equal(moved.moved, 8); assert.equal(full.sent.length, 2);
  assert.equal(inventoryStackState(full.read().cursor).count, 0); assert.equal(inventoryStackState(full.read().slots[10]).count, 8);
  const start = state(), items = [...start.slots]; items[10] = slot(stack(62), 10);
  const partial = fixture({ auto: true, state: { ...start, slots: items } });
  const limited = await partial.service.moveStack({ from: 9, to: 10 }, partial.context, partial.lease);
  assert.equal(limited.status, 'partial'); assert.equal(limited.moved, 2); assert.equal(partial.sent.length, 3);
  assert.equal(inventoryStackState(partial.read().cursor).count, 0); assert.equal(inventoryStackState(partial.read().slots[9]).count, 6);
});

test('合法完整窗口重物化同内容后继续整栈转移，来源修订更新仍保留', async () => {
  for (const targetCount of [0, 62]) {
    const initial = state(), slots = [...initial.slots]; slots[10] = slot(targetCount ? stack(targetCount) : null, 10);
    const value = fixture({ state: { ...initial, slots }, auto: true, refreshAll: true });
    const result = await value.service.moveStack({ from: 9, to: 10 }, value.context, value.lease);
    assert.equal(result.status, targetCount ? 'partial' : 'completed'); assert.equal(result.moved, targetCount ? 2 : 8);
    assert.equal(value.sent.length, targetCount ? 3 : 2); assert.equal(inventoryStackState(value.read().cursor).count, 0);
    assert.notEqual(value.read().slots[10], initial.slots[10]); assert.ok(value.read().lastSequence > initial.lastSequence);
  }
});

test('指定数量覆盖1至64，兼容目标精确增加且源余量与光标收敛',async()=>{
  for(let count=1;count<=64;count++)for(const targetCount of [0,64-count]){
    const before=state(stack(64)),slots=[...before.slots];slots[10]=slot(targetCount?stack(targetCount):null,10);
    const value=fixture({auto:true,state:{...before,slots}});
    const result=await value.service.moveStack({from:9,to:10,count},value.context,value.lease);
    assert.equal(result.status,'completed');assert.equal(result.requested,count);assert.equal(result.moved,count);
    assert.equal(inventoryStackState(value.read().slots[9]).count,64-count);assert.equal(inventoryStackState(value.read().slots[10]).count,targetCount+count);
    assert.equal(inventoryStackState(value.read().cursor).count,0);assert.ok(value.sent.length<=34);
  }
});

test('半堆拆分两击完成，非法数量及数量或容量不足在首次发送前拒绝',async()=>{
  const half=fixture({auto:true,state:state(stack(9))});
  const split=await half.service.splitStack({from:9,to:10,count:5},half.context,half.lease);
  assert.equal(split.status,'completed');assert.equal(half.sent.length,2);assert.equal(half.sent[0].button,1);
  for(const count of [0,-1,1.5,100]){
    const value=fixture({auto:true});assert.equal((await value.service.moveStack({from:9,to:10,count},value.context,value.lease)).reason,'invalidTransferCount');assert.equal(value.sent.length,0);
  }
  const small=fixture({auto:true});assert.equal((await small.service.moveStack({from:9,to:10,count:9},small.context,small.lease)).reason,'sourceInsufficient');assert.equal(small.sent.length,0);
  const before=state(),slots=[...before.slots];slots[10]=slot(stack(60),10);
  const full=fixture({auto:true,state:{...before,slots}});assert.equal((await full.service.moveStack({from:9,to:10,count:5},full.context,full.lease)).reason,'targetCapacityInsufficient');assert.equal(full.sent.length,0);
  const whole=fixture({auto:true});assert.equal((await whole.service.splitStack({from:9,to:10,count:8},whole.context,whole.lease)).reason,'splitRequiresRemainder');assert.equal(whole.sent.length,0);
});

test('交换覆盖异物品、同物品不同数量、单侧空槽与相同内容',async()=>{
  for(const [first,second] of [[stack(8),stack(3,'minecraft:dirt')],[stack(8),stack(3)],[stack(3),stack(8)],
    [null,stack(8)],[stack(8),null],[stack(8),stack(8)],[null,null]]){
    const before=state(first),slots=[...before.slots];slots[10]=slot(second,10);
    const value=fixture({auto:true,state:{...before,slots}});
    const result=await value.service.swapStacks({from:9,to:10},value.context,value.lease);
    assert.equal(result.status,'completed');assert.equal(result.swapped,true);
    assert.equal(inventoryStackState(value.read().slots[9]).count,second?.count??0);assert.equal(inventoryStackState(value.read().slots[10]).count,first?.count??0);
    assert.equal(inventoryStackState(value.read().cursor).count,0);
    if(first?.id==='minecraft:stone'&&second?.id==='minecraft:dirt')assert.equal(value.sent.length,3);
    if(first?.count===second?.count&&first?.id===second?.id)assert.equal(value.sent.length,0);
  }
});

test('交换按完整有效组件区分物品，过量栈在发送前拒绝',async()=>{
  const original=stack(8),named={...stack(3),components:[...stack(3).components,{type:'minecraft:custom_name',value:{contents:{type:'text',text:'目标'}}}]};
  const before=state(original),slots=[...before.slots];slots[10]=slot(named,10);
  const value=fixture({auto:true,state:{...before,slots}}),result=await value.service.swapStacks({from:9,to:10},value.context,value.lease);
  assert.equal(result.swapped,true);assert.equal(value.sent.length,3);
  assert.equal(sameInventoryItem(inventoryStackState(value.read().slots[9]).stack,named),true);
  const excessive=fixture({auto:true,state:state(stack(100,'minecraft:stone',99))});
  assert.equal((await excessive.service.swapStacks({from:9,to:10},excessive.context,excessive.lease)).reason,'sourceStackTooLarge');assert.equal(excessive.sent.length,0);
});

test('默认整栈转移也在写入前拒绝无法完整归还的超量来源',async()=>{
  const value=fixture({auto:true,state:state(stack(250,'minecraft:stone',200))});
  const result=await value.service.moveStack({from:9,to:10},value.context,value.lease);
  assert.equal(result.status,'notSent');assert.equal(result.reason,'sourceStackTooLarge');assert.equal(result.requested,250);
  assert.equal(value.sent.length,0);assert.equal(inventoryStackState(value.read().cursor).count,0);
});

test('不匹配的服务器响应不把其他槽位净增计为本次转移',async()=>{
  const value=fixture({send:async(_command,fence)=>{
    assert.equal(fence.beforeSend(),true);
    value.set(current=>{
      const slots=[...current.slots];slots[9]=slot(stack(4),9,2);slots[10]=slot(stack(4),10,2);
      return {...current,slots,cursor:slot(null,-1,2),lastSequence:2,stateId:2};
    });
    return {status:'sent'};
  }});
  const result=await value.service.moveStack({from:9,to:10},value.context,value.lease);
  assert.equal(result.status,'unknown');assert.equal(result.moved,0);assert.equal(result.reason,'serverChangedOutcome');
  assert.equal(result.clicks[0].matchesPrediction,false);assert.equal(value.sent.length,1);
});

test('光标占用、不相容目标、已满目标与特殊物品在首次写入前拒绝', async () => {
  const occupied = fixture({ auto: true, state: state(stack(8), stack(1)) });
  assert.equal((await occupied.service.moveStack({ from: 9, to: 10 }, occupied.context, occupied.lease)).reason, 'cursorOccupied');
  const start = state(), items = [...start.slots]; items[10] = slot(stack(2, 'minecraft:dirt'), 10);
  const incompatible = fixture({ auto: true, state: { ...start, slots: items } });
  assert.equal((await incompatible.service.moveStack({ from: 9, to: 10 }, incompatible.context, incompatible.lease)).reason, 'incompatibleTarget');
  assert.equal(occupied.sent.length + incompatible.sent.length, 0);
  const shulker = { ...state(null, stack(1, 'minecraft:shulker_box')), windowId: 1, layout: menuWindowLayout('minecraft:shulker_box'), slots: Array.from({ length: 63 }, (_, index) => slot(null, index)) };
  assert.throws(() => predictInventoryPickup(shulker, 0, 0));
});

test('事务快照使用当前窗口代次，跨Bot和跨实体快照不能混合', () => {
  const current = state();
  const player = { ...current, revision: 1, externalWindowId: null, selected: 0, lastSelectedInput: null, complete: true, unresolvedSlots: [], cursorResolved: true };
  const windows = { scope, revision: 0, generation: 2, lastSequence: 1, window: null };
  assert.equal(inventoryTransactionSnapshot(player, windows).generation, 2);
  assert.throws(() => inventoryTransactionSnapshot(player, { ...windows, scope: { ...scope, sessionRef: 'other' } }));
});

test('跨会话上下文在发送前拒绝，关闭与释放失败仍产生一次终态', async () => {
  const value = fixture();
  const rejected = await value.service.click({ slot: 9, button: 0 }, { ...value.context, sessionRef: 'other' }, value.lease);
  assert.equal(rejected.reason, 'inventoryScopeMismatch'); assert.equal(value.sent.length, 0);
  const context = { ...value.context, clock: { nowMonoMs: () => value.clock.nowMonoMs(), waitUntil: (/** @type {number} */ deadline) => value.clock.waitUntil(deadline),
    scheduleAt: (/** @type {number} */ deadline, /** @type {()=>void} */ callback) => {
      const cancel = value.clock.scheduleAt(deadline, callback);
      return () => { cancel(); throw new Error('释放失败'); };
    } } };
  const pending = value.service.click({ slot: 9, button: 0 }, context, value.lease);
  await Promise.resolve(); value.service.dispose();
  const result = await pending;
  assert.equal(result.status, 'unknown'); assert.deepEqual(result.issues, ['timerReleaseFailed']);
  assert.equal(value.clock.pendingCount, 0); assert.equal(value.service.dispose(), false);
  assert.equal((await value.service.click({ slot: 9, button: 0 }, value.context, value.lease)).reason, 'disposed');
});
