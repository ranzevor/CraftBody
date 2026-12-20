import { inventoryStackState, sameInventoryStackState } from './inventoryItem.js';

/** @typedef {Pick<import('../contracts/inventory-window.js').WindowState,'layout'|'slots'|'windowId'|'stateId'|'lastFullSequence'>} View */

/** 1.21.1 切石机依次为原料、成品预览和 36 个背包槽。 @param {View} view */
export function stonecutterWindow(view){
  return view.windowId>0&&view.layout.type==='minecraft:stonecutter'&&view.layout.kind==='menu'&&
    view.layout.containerSlots===2&&view.layout.playerSlotOffset===2&&view.slots.length===38&&
    view.lastFullSequence!==null&&view.stateId!==null;
}

/** @param {View} view */
export function currentCutInput(view){
  const slot=view.slots[0],source=slot?.source;
  if(!stonecutterWindow(view)||view.lastFullSequence===null||!source||source.windowId!==view.windowId||source.slot!==0||
     !(source.kind==='windowItems'&&source.sequence===view.lastFullSequence||
       source.kind==='setSlot'&&source.sequence>view.lastFullSequence))return null;
  return slot;
}

/** 取出切石产物时，两格只能从原栈转为空。两种到达顺序与整窗回包都成立。
 * @param {import('../contracts/inventory-transaction.js').InventoryTransactionSnapshot} before */
export function cutTransition(before){
  const cleared=[false,false];
  let valid=true;
  /** @param {import('../contracts/inventory-transaction.js').InventoryTransactionSnapshot} now */
  function observe(now){
    if(!valid)return false;
    if(!stonecutterWindow(now)||now.windowId!==before.windowId||now.windowRef!==before.windowRef||
       now.generation!==before.generation||now.scope!==before.scope)return valid=false;
    for(const index of [0,1]){
      const slot=now.slots[index],src=slot?.source;
      if(!slot||slot.kind==='unresolved'||!src||src.slot!==index||src.windowId!==now.windowId||
        !(src.kind==='windowItems'&&src.sequence===now.lastFullSequence||
          src.kind==='setSlot'&&now.lastFullSequence!==null&&src.sequence>now.lastFullSequence))return valid=false;
      if(slot.kind==='empty')cleared[index]=true;
      else if(cleared[index]||!sameInventoryStackState(inventoryStackState(slot),inventoryStackState(before.slots[index])))
        return valid=false;
    }
    return true;
  }
  return observe;
}
