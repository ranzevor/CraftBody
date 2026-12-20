import test from 'node:test';
import assert from 'node:assert/strict';
import { menuWindowLayout,playerWindowLayout } from '../src/inventory/windowLayout.js';
import { bookSource } from '../src/inventory/bookWriting.js';
import { playerSource } from '../src/inventory/pickup.js';
import { createPlayerInventory, sameHotbarSelection } from '../src/inventory/playerInventory.js';
import { PlayerStateError } from '../src/contracts/player-state.js';

/** @param {Partial<Parameters<typeof createPlayerInventory>[0]>} [options] */
function fixture(options={}) {
  const scope={sessionRef:'bot-a',epoch:1,configurationEpoch:1,dimensionEpoch:1,entityRevision:1};
  let active=true;
  const inventory=createPlayerInventory({scope,isCurrent:()=>active,sequenceFloor:1,...options});
  return {inventory,scope,stop(){active=false;}};
}
test('持续使用接受当前槽的连续服务端确认，换槽再回、其他库存和无来源副本不继承手持',()=>{
  const {inventory:inv}=fixture(),port=inv.selection;
  const initial=port.read();
  const start=port.record(initial,0,'sent');assert.ok(start);
  inv.applyHeldItemSlot({sequence:2,slot:0});const first=port.read();
  inv.applyHeldItemSlot({sequence:3,slot:0});const last=port.read();
  assert.notEqual(first,last);assert.equal(last.lastServerInput?.sequence,3);
  assert.equal(sameHotbarSelection(start,last),true);assert.equal(sameHotbarSelection(first,last),true);
  assert.equal(sameHotbarSelection(initial,last),false);
  assert.equal(sameHotbarSelection({...first},last),false);assert.equal(sameHotbarSelection(first,{...last}),false);
  const other=fixture().inventory;other.applyHeldItemSlot({sequence:2,slot:0});
  assert.equal(sameHotbarSelection(first,other.selection.read()),false);
  inv.applyHeldItemSlot({sequence:4,slot:1});inv.applyHeldItemSlot({sequence:5,slot:0});
  assert.equal(sameHotbarSelection(last,port.read()),false);
  const again=port.read();port.record(again,0,'uncertain');inv.applyHeldItemSlot({sequence:6,slot:0});
  assert.equal(sameHotbarSelection(again,port.read()),false);
});

const empty=()=>({itemCount:0});
const unknown=()=>({itemCount:1,itemId:1,addedComponentCount:0,removedComponentCount:0,components:[],removeComponents:[]});
/** @param {number} sequence @param {Record<string,unknown>} [change] */
function full(sequence,change={}){return {sequence,windowId:0,stateId:32767,items:Array.from({length:46},empty),carriedItem:empty(),...change};}
/** @param {string} code */
function error(code){return /** @param {unknown} value */(value)=>value instanceof PlayerStateError&&value.code===code;}

test('背包槽的连续光标回包推进玩家菜单状态号，不把外部窗口光标写入背包状态号',()=>{
  const f=fixture();
  f.inventory.applyWindowItems(full(2,{stateId:1}));
  f.inventory.applySetSlot({sequence:3,windowId:0,stateId:2,slot:9,item:empty()});
  f.inventory.applySetSlot({sequence:4,windowId:-1,stateId:3,slot:-1,item:empty()});
  assert.equal(f.inventory.snapshot().stateId,3);
  f.inventory.applySetSlot({sequence:5,windowId:-1,stateId:4,slot:-1,item:empty()});
  assert.equal(f.inventory.snapshot().stateId,3);
  f.inventory.applyWindowItems({sequence:6,windowId:8,stateId:3,items:[],carriedItem:empty()});
  f.inventory.applySetSlot({sequence:7,windowId:-1,stateId:4,slot:-1,item:empty()});
  assert.equal(f.inventory.snapshot().stateId,3);
});

test('玩家区投影只供关窗后准备原槽，不能跨实体、跨槽、冒充本次书籍保存回包',t=>{
  const menu=menuWindowLayout('minecraft:generic_9x3');assert.ok(menu);
  const {inventory}=fixture({windowLayout:id=>id===5?menu:null});
  t.after(()=>inventory.dispose());
  inventory.applyWindowItems(full(2));
  const projected=inventory.applyWindowItems(full(3,{windowId:5,items:Array.from({length:63},empty)}));
  const changed=inventory.applySetSlot({sequence:4,windowId:5,stateId:1,slot:54,item:empty()});
  for(const snapshot of [projected,changed]){
    const state={...snapshot,generation:3,layout:playerWindowLayout,windowId:0,windowRef:null};
    assert.ok(bookSource(state,36));assert.equal(playerSource(state,36),false);
    assert.equal(bookSource({...state,windowId:5,layout:menu},36),false);
    assert.equal(bookSource({...state,scope:{...state.scope}},36),false);
    const entry=state.slots[36];assert.ok(entry);assert.equal(entry.source.slot,54);
    const slots=state.slots.slice();slots[35]=entry;slots[36]={...entry};
    assert.equal(bookSource({...state,slots},35),false);assert.equal(bookSource({...state,slots},36),false);
  }
  const direct=inventory.applySetSlot({sequence:5,windowId:0,stateId:2,slot:36,item:empty()});
  const state={...direct,generation:3,layout:playerWindowLayout,windowId:0,windowRef:null};
  assert.ok(bookSource(state,36));assert.ok(playerSource(state,36));
});

test('重生或重连构建的新库存不能继承旧热栏提交或把默认零当作已发',t=>{
  const a=fixture();t.after(()=>a.inventory.dispose());
  a.inventory.applyWindowItems(full(2));const old=a.inventory.selection.read();
  assert.equal(a.inventory.selection.record(old,8,'sent')?.selected,8);
  for(const change of [{entityRevision:2},{epoch:2}]){
    const b=fixture({scope:{...a.scope,...change}});t.after(()=>b.inventory.dispose());
    assert.equal(b.inventory.selection.read().source,'initial');assert.equal(b.inventory.selection.read().selected,0);
    assert.equal(b.inventory.selection.record(old,8,'sent'),null);
    const initial=b.inventory.selection.read();b.inventory.applyHeldItemSlot({sequence:2,slot:-1});
    assert.strictEqual(b.inventory.selection.read(),initial);
    assert.equal(b.inventory.selection.record(initial,0,'sent')?.source,'sent');
  }
});

test('没有完整46槽及真实cursor不开放同步；非零窗口不能取代玩家库存',t=>{
  const f=fixture();t.after(()=>f.inventory.dispose());
  let snap=f.inventory.snapshot();assert.equal(snap.complete,false);assert.equal(snap.unresolvedSlots.length,46);assert.equal(snap.cursorResolved,false);
  f.inventory.applyWindowItems({sequence:2,windowId:7,stateId:3,items:[],carriedItem:empty()});
  assert.equal(f.inventory.snapshot().complete,false);
  snap=f.inventory.applyWindowItems(full(3));
  assert.equal(snap.complete,true);assert.equal(snap.lastFullSequence,3);assert.equal(snap.stateId,32767);assert.equal(snap.externalWindowId,null);
  assert.deepEqual(snap.unresolvedSlots,[]);assert.equal(snap.cursor?.kind,'empty');
  assert.equal(snap.slots.length,46);assert.ok(snap.slots.every(row=>row?.kind==='empty'));
  assert.equal(snap.selected,0);
});

test('任意正count不伪造成空物品，单格更新和32767到0按接收线序应用',t=>{
  const f=fixture();t.after(()=>f.inventory.dispose());
  f.inventory.applyWindowItems(full(2,{items:[unknown(),...Array.from({length:45},empty)]}));
  let snap=f.inventory.snapshot();assert.equal(snap.complete,false);assert.deepEqual(snap.unresolvedSlots,[0]);assert.equal(snap.slots[0]?.kind,'unresolved');
  assert.equal(snap.slots[0]?.value,null);assert.equal(snap.slots[0]?.reason,'itemStackUnavailable');
  f.inventory.applySetSlot({sequence:3,windowId:0,stateId:0,slot:0,item:empty()});
  snap=f.inventory.snapshot();assert.equal(snap.complete,true);assert.equal(snap.stateId,0);assert.equal(snap.slots[0]?.source.sequence,3);
  f.inventory.applySetSlot({sequence:4,windowId:0,stateId:1,slot:45,item:unknown()});
  assert.equal(f.inventory.snapshot().complete,false);assert.deepEqual(f.inventory.snapshot().unresolvedSlots,[45]);
  f.inventory.applySetSlot({sequence:5,windowId:0,stateId:2,slot:45,item:empty()});
  assert.equal(f.inventory.snapshot().complete,true);
});

test('raw Inventory映射遵守0..40并非菜单槽编号，窗口-1只更新光标',t=>{
  const f=fixture();t.after(()=>f.inventory.dispose());f.inventory.applyWindowItems(full(2));
  const pairs=[[0,36],[8,44],[9,9],[35,35],[36,8],[37,7],[38,6],[39,5],[40,45]];
  let sequence=3;
  for(const [raw,menu] of pairs) {
    f.inventory.applySetSlot({sequence:sequence++,windowId:-2,stateId:0,slot:raw,item:unknown()});
    assert.equal(f.inventory.snapshot().slots[menu]?.kind,'unresolved');
    f.inventory.applySetSlot({sequence:sequence++,windowId:-2,stateId:0,slot:raw,item:empty()});
    assert.equal(f.inventory.snapshot().slots[menu]?.kind,'empty');
  }
  const before=f.inventory.snapshot();
  f.inventory.applySetSlot({sequence:sequence++,windowId:-1,stateId:8,slot:-1,item:unknown()});
  const changed=f.inventory.snapshot();assert.equal(changed.cursor?.kind,'unresolved');assert.equal(changed.complete,false);
  assert.strictEqual(changed.slots[0],before.slots[0]);assert.equal(changed.stateId,before.stateId);
  f.inventory.applySetSlot({sequence:sequence++,windowId:-1,stateId:9,slot:-1,item:empty()});
  assert.equal(f.inventory.snapshot().complete,true);
});

test('选择槽位独立于46槽同步，范围外原始输入只保留来源',t=>{
  const f=fixture();t.after(()=>f.inventory.dispose());
  f.inventory.applyHeldItemSlot({sequence:2,slot:7});let snap=f.inventory.snapshot();
  assert.equal(snap.selected,7);assert.equal(snap.complete,false);
  f.inventory.applyHeldItemSlot({sequence:3,slot:100});snap=f.inventory.snapshot();
  assert.equal(snap.selected,7);assert.deepEqual(snap.lastSelectedInput,{sequence:3,slot:100,applied:false});
  f.inventory.applyWindowItems(full(4));assert.equal(f.inventory.snapshot().selected,7);
});

test('异常整包不发布半窗口，访问器、Proxy、重放与失效实体均拒绝',t=>{
  const f=fixture();t.after(()=>f.inventory.dispose());f.inventory.applyWindowItems(full(2));
  const old=f.inventory.snapshot();const rows=Array.from({length:46},empty);
  Object.defineProperty(rows,'0',{get(){assert.fail('不得执行访问器');},enumerable:true});
  assert.throws(()=>f.inventory.applyWindowItems(full(3,{items:rows})),error('invalidInventoryWindow'));
  assert.deepEqual(f.inventory.snapshot(),old);
  assert.throws(()=>f.inventory.applyWindowItems(full(3,{items:new Proxy([],{})})),error('invalidInventoryWindow'));
  assert.throws(()=>f.inventory.applyWindowItems(full(3,{items:Array.from({length:45},empty)})),error('invalidInventoryWindow'));
  assert.throws(()=>f.inventory.applySetSlot({sequence:3,windowId:-2,stateId:4,slot:41,item:empty()}),error('invalidRawInventorySlot'));
  assert.throws(()=>f.inventory.applySetSlot({sequence:3,windowId:-1,stateId:4,slot:0,item:empty()}),error('invalidCursorSlot'));
  assert.throws(()=>f.inventory.applyWindowItems(full(2)),error('stalePlayerSequence'));
  assert.deepEqual(f.inventory.snapshot(),old);
  f.stop();assert.throws(()=>f.inventory.snapshot(),error('stalePlayerInventory'));
  assert.equal(f.inventory.dispose(),true);assert.equal(f.inventory.dispose(),false);assert.deepEqual(old.slots[0]?.source,{sequence:2,kind:'windowItems',windowId:0,stateId:32767,slot:0});
});

test('独立实体不串槽，完整冻结解码器可消除非空物品未知而失败不放行',t=>{
  const first=fixture({decodeItem:raw=>({status:'complete',value:Object.freeze({itemId:raw.itemId,itemCount:raw.itemCount,components:Object.freeze([])})})});
  const second=fixture();t.after(()=>{first.inventory.dispose();second.inventory.dispose();});
  const values=[unknown(),...Array.from({length:45},empty)];
  const a=first.inventory.applyWindowItems(full(2,{items:values})),b=second.inventory.applyWindowItems(full(2,{items:values}));
  assert.equal(a.complete,true);assert.equal(a.slots[0]?.kind,'resolved');assert.equal(b.complete,false);
  assert.equal(b.slots[0]?.kind,'unresolved');assert.notStrictEqual(a.slots[0],b.slots[0]);
  const wrong=fixture({decodeItem:()=>({status:'complete',value:{itemId:1}})});t.after(()=>wrong.inventory.dispose());
  assert.throws(()=>wrong.inventory.applyWindowItems(full(2,{items:values})),error('invalidInventoryItem'));
  assert.equal(wrong.inventory.snapshot().lastFullSequence,null);
});

test('外部窗口出现后玩家窗口不能沿用陈旧46槽的完整同步，回到完整玩家窗口才恢复',t=>{
  const f=fixture();t.after(()=>f.inventory.dispose());
  f.inventory.applyWindowItems(full(2));const baseline=f.inventory.snapshot();assert.equal(baseline.complete,true);
  f.inventory.applyWindowItems({sequence:3,windowId:7,stateId:8,items:[],carriedItem:unknown()});
  let snap=f.inventory.snapshot();assert.equal(snap.complete,false);assert.equal(snap.externalWindowId,7);
  assert.equal(snap.cursor?.kind,'unresolved');assert.equal(snap.slots[0]?.kind,'empty');
  assert.equal(snap.lastFullSequence,2);assert.equal(snap.stateId,32767);
  f.inventory.applySetSlot({sequence:4,windowId:7,stateId:9,slot:0,item:empty()});
  assert.equal(f.inventory.snapshot().externalWindowId,7);
  f.inventory.applySetSlot({sequence:5,windowId:-1,stateId:9,slot:-1,item:empty()});
  assert.equal(f.inventory.snapshot().complete,false);
  f.inventory.applyWindowItems(full(6,{stateId:0}));snap=f.inventory.snapshot();
  assert.equal(snap.complete,true);assert.equal(snap.externalWindowId,null);assert.equal(snap.stateId,0);
  assert.equal(baseline.complete,true);
});

test('装备查询消费46槽和快捷栏选择，按主手、副手和盔甲真实槽位报告',t=>{
  const f=fixture();t.after(()=>f.inventory.dispose());
  assert.deepEqual(f.inventory.equipment().status,'unknown');
  const slots=Array.from({length:46},empty);slots[37]=unknown();slots[8]=unknown();
  f.inventory.applyHeldItemSlot({sequence:2,slot:1});
  f.inventory.applyWindowItems(full(3,{items:slots}));
  const equipment=f.inventory.equipment();assert.equal(equipment.status,'partial');
  assert.equal(equipment.reason,'itemStackUnavailable');assert.equal(equipment.selected,1);
  assert.equal(equipment.slots?.main?.slot,37);assert.equal(equipment.slots?.main?.resolved,false);
  assert.equal(equipment.slots?.off.slot,45);assert.equal(equipment.slots?.off.resolved,true);
  assert.equal(equipment.slots?.head.slot,5);assert.equal(equipment.slots?.torso.slot,6);
  assert.equal(equipment.slots?.legs.slot,7);assert.equal(equipment.slots?.feet.slot,8);
  assert.equal(equipment.slots?.feet.resolved,false);
  f.inventory.applySetSlot({sequence:4,windowId:0,stateId:0,slot:37,item:empty()});
  assert.equal(f.inventory.equipment().status,'partial');
  f.inventory.applySetSlot({sequence:5,windowId:0,stateId:1,slot:8,item:empty()});
  assert.equal(f.inventory.equipment().status,'complete');
  f.inventory.applyHeldItemSlot({sequence:6,slot:8});
  assert.equal(f.inventory.equipment().slots?.main?.slot,44);
  f.inventory.applyWindowItems({sequence:7,windowId:4,stateId:2,items:[],carriedItem:empty()});
  assert.deepEqual([f.inventory.equipment().status,f.inventory.equipment().reason],['unknown','externalWindowActive']);
});
