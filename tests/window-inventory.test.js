import test from 'node:test';
import assert from 'node:assert/strict';
import { createWindowInventory } from '../src/inventory/windowInventory.js';
import { menuWindowLayout, horseWindowLayout, playerWindowLayout, windowPlayerSlot } from '../src/inventory/windowLayout.js';

const scope=Object.freeze({sessionRef:'window-test',epoch:1,configurationEpoch:1,dimensionEpoch:1,entityRevision:1});
/** @param {number} sequence @param {number} windowId @param {number} slot @param {'windowItems'|'setSlot'} [kind] @param {number} [stateId] @param {'empty'|'resolved'|'unresolved'} [status] */
function item(sequence,windowId,slot,kind='windowItems',stateId=0,status='empty') {
  return Object.freeze({kind:status,value:status==='unresolved'?null:status==='empty'?Object.freeze({kind:'empty'}):Object.freeze({id:'minecraft:stone',count:1}),
    reason:status==='unresolved'?'itemStackUnavailable':null,source:Object.freeze({sequence,windowId,slot,kind,stateId})});
}
/** @param {ReturnType<typeof createWindowInventory>} inventory @param {number} sequence @param {number} [windowId] @param {string} [menuType] */
function open(inventory,sequence,windowId=1,menuType='minecraft:generic_9x1') {
  return inventory.open({sequence,windowId,kind:'menu',menuType,columns:null,entityId:null,title:null});
}
/** @param {ReturnType<typeof createWindowInventory>} inventory @param {number} sequence @param {number} [stateId] */
function full(inventory,sequence,stateId=0) {
  const state=inventory.snapshot().window;assert.ok(state);
  return inventory.applyItems({sequence,windowId:state.windowId,stateId,
    items:Array.from({length:state.layout.slotCount},(_,index)=>item(sequence,state.windowId,index,'windowItems',stateId)),
    cursor:item(sequence,state.windowId,-1,'windowItems',stateId)});
}

test('信标首份全量之前的同号属性不能归给本次菜单，后续库存同步保留已取得的选择',()=>{
  const inv=createWindowInventory({scope,isCurrent:()=>true});
  open(inv,1,7,'minecraft:beacon');
  for(const property of [0,1,2])inv.applyProperty({sequence:2+property,windowId:7,property,value:1});
  assert.deepEqual(full(inv,5).window?.properties,[]);
  inv.applyProperty({sequence:6,windowId:7,property:1,value:0});
  assert.deepEqual(full(inv,7).window?.properties,[{property:1,value:0}]);
  open(inv,8,7,'minecraft:furnace');
  inv.applyProperty({sequence:9,windowId:7,property:0,value:200});
  assert.deepEqual(full(inv,10).window?.properties,[{property:0,value:200}]);
});

test('本地关窗绑定一次开窗且仅在光标确认为空时生效，不消费网络序号',()=>{
  const inv=createWindowInventory({scope,isCurrent:()=>true});
  const first=open(inv,1).window;assert.ok(first);
  assert.equal(inv.closeLocal(first.windowRef),false);
  const second=open(inv,2).window;assert.ok(second);assert.notEqual(first.windowRef,second.windowRef);
  full(inv,3);assert.equal(inv.closeLocal(first.windowRef),false);
  assert.equal(inv.snapshot().window?.windowRef,second.windowRef);
  assert.equal(inv.closeLocal(second.windowRef),true);assert.equal(inv.snapshot().window,null);
  assert.equal(inv.snapshot().lastSequence,3);assert.equal(inv.closeLocal(second.windowRef),false);
  assert.ok(open(inv,4).window);
});

test('25种菜单和马匹布局保留玩家区域及独立讲台窗口',()=>{
  const values={generic_9x1:45,generic_9x2:54,generic_9x3:63,generic_9x4:72,generic_9x5:81,generic_9x6:90,
    generic_3x3:45,crafter_3x3:46,anvil:39,beacon:37,blast_furnace:39,brewing_stand:41,crafting:46,
    enchantment:38,furnace:39,grindstone:39,hopper:41,lectern:1,loom:40,merchant:39,shulker_box:63,
    smithing:40,smoker:39,cartography_table:39,stonecutter:38};
  for(const [name,count] of Object.entries(values)) {
    const layout=menuWindowLayout('minecraft:'+name);assert.equal(layout.slotCount,count);
    if(name==='lectern')assert.equal(windowPlayerSlot(layout,0),null);
    else {
      assert.equal(windowPlayerSlot(layout,layout.containerSlots),9);
      assert.equal(windowPlayerSlot(layout,layout.containerSlots+35),44);
      if(name==='crafter_3x3'){
        assert.equal(layout.playerSlotOffset,9);
        assert.equal(windowPlayerSlot(layout,45),null);
      }else assert.equal(windowPlayerSlot(layout,count-1),44);
    }
  }
  assert.equal(horseWindowLayout(0).slotCount,38);assert.equal(horseWindowLayout(5).slotCount,53);
  assert.equal(windowPlayerSlot(playerWindowLayout,9),9);assert.equal(windowPlayerSlot(playerWindowLayout,45),null);
  assert.throws(()=>menuWindowLayout('minecraft:unknown'));assert.throws(()=>horseWindowLayout(-1));
});

test('当前菜单槽位紧随的光标推进下一状态号，旧光标、异窗或无前序槽位不得改号',()=>{
  for(const [from,to,expected] of [[2,3,3],[32767,0,0],[9,0,9],[7,10,7],[32767,32768,32767]]){
    const inventory=createWindowInventory({scope,isCurrent:()=>true});
    open(inventory,1,12,'minecraft:crafter_3x3');full(inventory,2,1);
    inventory.applySlot({sequence:3,windowId:12,stateId:from,slot:9,item:item(3,12,9,'setSlot',from)});
    const next=inventory.applySlot({sequence:4,windowId:-1,stateId:to,slot:-1,item:item(4,-1,-1,'setSlot',to)});
    assert.equal(next.window?.stateId,expected);
    assert.equal(next.window?.cursor?.source.windowId,-1);
    assert.equal(next.window?.slots[9]?.source.stateId,from);
  }
  const other=createWindowInventory({scope,isCurrent:()=>true});
  open(other,1);full(other,2,1);
  other.applySlot({sequence:3,windowId:2,stateId:2,slot:0,item:item(3,2,0,'setSlot',2)});
  assert.equal(other.applySlot({sequence:4,windowId:-1,stateId:2,slot:-1,item:item(4,-1,-1,'setSlot',2)}).window?.stateId,1);
});

test('窗口初始未知，完整同步后处理槽位、光标与属性更新',()=>{
  const inventory=createWindowInventory({scope,isCurrent:()=>true});
  assert.equal(inventory.snapshot().window,null);assert.equal(open(inventory,1).window?.complete,false);
  assert.equal(full(inventory,2,8).window?.complete,true);
  const changed=inventory.applySlot({sequence:3,windowId:1,stateId:9,slot:0,item:item(3,1,0,'setSlot',9,'resolved')});
  assert.equal(changed.window?.slots[0]?.kind,'resolved');assert.equal(changed.window?.stateId,9);
  const cursor=inventory.applySlot({sequence:4,windowId:-1,stateId:0,slot:-1,item:item(4,-1,-1,'setSlot',0,'unresolved')});
  assert.equal(cursor.window?.complete,false);assert.equal(cursor.window?.stateId,9);
  const property=inventory.applyProperty({sequence:5,windowId:1,property:0,value:200});
  assert.deepEqual(property.window?.properties,[{property:0,value:200}]);
  const repaired=inventory.applySlot({sequence:6,windowId:-1,stateId:0,slot:-1,item:item(6,-1,-1,'setSlot')});
  assert.equal(repaired.window?.complete,true);
});

test('窗口编号重用改变代次，迟到其他窗口数据不改当前内容',()=>{
  const inventory=createWindowInventory({scope,isCurrent:()=>true});
  const first=open(inventory,1);full(inventory,2);
  inventory.close({sequence:3,windowId:1});const next=open(inventory,4);
  assert.ok((next.window?.generation??0)>(first.window?.generation??0));
  assert.equal(next.window?.lastFullSequence,null);
  const before=next.window;
  assert.equal(inventory.applyProperty({sequence:5,windowId:2,property:0,value:100}).window,before);
  assert.equal(inventory.close({sequence:6,windowId:2}).window,before);
  assert.throws(()=>inventory.close({sequence:6,windowId:1}));
});

test('错误数量、错误物品来源和数组访问器均保持已有窗口',()=>{
  const inventory=createWindowInventory({scope,isCurrent:()=>true});open(inventory,1);const before=full(inventory,2).window;
  assert.throws(()=>inventory.applyItems({sequence:3,windowId:1,stateId:0,items:[],cursor:item(3,1,-1)}));
  assert.throws(()=>inventory.applySlot({sequence:3,windowId:1,stateId:0,slot:0,item:item(3,2,0,'setSlot')}));
  assert.throws(()=>inventory.applySlot({sequence:3,windowId:1,stateId:7,slot:0,item:item(3,1,0,'setSlot',6)}));
  const slots=Array.from({length:45},(_,index)=>item(3,1,index));let calls=0;
  Object.defineProperty(slots,'0',{get(){calls++;return item(3,1,0);},enumerable:true});
  assert.throws(()=>inventory.applyItems({sequence:3,windowId:1,stateId:0,items:slots,cursor:item(3,1,-1)}));
  assert.equal(calls,0);assert.equal(inventory.snapshot().window,before);
});

test('马匹窗口根据列数建立，实体失效与关闭后拒绝继续读取',()=>{
  let active=true;const inventory=createWindowInventory({scope,isCurrent:()=>active});
  const opened=inventory.open({sequence:1,windowId:3,kind:'horse',menuType:null,columns:5,entityId:42,title:null});
  assert.equal(opened.window?.layout.slotCount,53);assert.equal(opened.window?.entityId,42);
  active=false;assert.throws(()=>inventory.snapshot());active=true;
  assert.equal(inventory.close({sequence:2,windowId:3}).window,null);
  assert.equal(inventory.dispose(),true);assert.equal(inventory.dispose(),false);assert.throws(()=>inventory.snapshot());
});

test('窗口暂存票据只提交当前快照，丢弃和失效票据不发布',()=>{
  const inventory=createWindowInventory({scope,isCurrent:()=>true});open(inventory,1);
  const before=inventory.snapshot();
  const input={sequence:2,windowId:1,stateId:4,items:Array.from({length:45},(_,index)=>item(2,1,index,'windowItems',4)),cursor:item(2,1,-1,'windowItems',4)};
  const discarded=inventory.prepareItems(input);
  assert.equal(inventory.snapshot(),before);assert.equal(inventory.validatePrepared(discarded),true);
  assert.equal(inventory.discardPrepared(discarded),true);assert.equal(inventory.commitPrepared(discarded),false);
  const stale=inventory.prepareItems(input);
  inventory.applyProperty({sequence:2,windowId:1,property:0,value:1});
  assert.equal(inventory.validatePrepared(stale),false);assert.equal(inventory.commitPrepared(stale),false);
  const next=inventory.prepareItems({...input,sequence:3,items:Array.from({length:45},(_,index)=>item(3,1,index,'windowItems',4)),cursor:item(3,1,-1,'windowItems',4)});
  assert.equal(inventory.validatePrepared(next),true);assert.equal(inventory.commitPrepared(next),true);
  assert.equal(inventory.snapshot().window?.stateId,4);assert.equal(inventory.commitPrepared(next),false);
});

test('顶层窗口代次仅在有效开关时改变，玩家窗口0不会复用开关前的事务身份',()=>{
  const inventory=createWindowInventory({scope,isCurrent:()=>true});assert.equal(inventory.snapshot().generation,0);
  open(inventory,1);assert.equal(inventory.snapshot().generation,1);full(inventory,2);
  inventory.applyProperty({sequence:3,windowId:1,property:0,value:1});assert.equal(inventory.snapshot().generation,1);
  inventory.close({sequence:4,windowId:2});assert.equal(inventory.snapshot().generation,1);
  inventory.close({sequence:5,windowId:1});assert.equal(inventory.snapshot().generation,2);
  open(inventory,6);assert.equal(inventory.snapshot().generation,3);
});
