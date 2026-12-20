import { inventoryStackState, sameInventoryItem } from './inventoryItem.js';

/** @typedef {import('../contracts/inventory-transaction.js').InventoryTransactionSnapshot} Snapshot */
/** @typedef {import('../contracts/container-contents.js').ContainerSlot} ContainerSlot */
/** @typedef {import('../contracts/inventory-transaction.js').InventoryStack} Stack */

/** @param {Snapshot} menu @param {Snapshot} received */
function menuConflict(menu,received){
  const count=menu.layout.containerSlots;
  if(menu.windowId<=0||!menu.windowRef||count!==27&&count!==54||menu.layout.playerSlotOffset!==count||
    menu.layout.type!==(count===27?'minecraft:generic_9x3':'minecraft:generic_9x6')||
    menu.slots.length!==count+36||menu.lastFullSequence===null||menu.stateId===null||
    received.scope!==menu.scope||received.windowId!==menu.windowId||received.windowRef!==menu.windowRef||
    received.generation!==menu.generation||received.layout.type!==menu.layout.type||
    received.layout.containerSlots!==count||received.layout.playerSlotOffset!==count||received.slots.length!==menu.slots.length)return /** @type {const} */('windowChanged');
  if(received.lastFullSequence!==menu.lastFullSequence)return /** @type {const} */('inventoryChanged');
  return null;
}

/** @param {Snapshot} menu @param {Snapshot} received @param {number} i */
function confirmedSlot(menu,received,i){
  const slot=menu.slots[i],source=slot?.source;
  if(menu.lastFullSequence===null||!slot||!source||slot!==received.slots[i]||source.windowId!==menu.windowId||source.slot!==i||
    source.sequence<menu.lastFullSequence||source.sequence>menu.lastSequence||source.sequence>received.lastSequence||
    (source.kind==='windowItems'?source.sequence!==menu.lastFullSequence:source.kind!=='setSlot'||source.sequence===menu.lastFullSequence))
    return null;
  return slot;
}

/** 选定书槽只依赖同代次的这个槽。其他槽的漏斗更新不改变该页的来源。
 * @param {Snapshot} menu @param {Snapshot} received @param {number} index */
export function containerBookSlot(menu,received,index){
  const conflict=menuConflict(menu,received);
  if(conflict)return {reason:conflict};
  const size=menu.layout.containerSlots;
  if(!Number.isInteger(index)||index<0||index>=size)return {reason:/** @type {const} */('bookSlotMissing')};
  const slot=confirmedSlot(menu,received,index);
  if(!slot)return {reason:/** @type {const} */('inventoryChanged')};
  if(slot.kind==='empty')return {reason:/** @type {const} */('bookMissing')};
  try{
    const {stack}=inventoryStackState(slot);
    if(stack&&stack.count>=1&&stack.count<=99)return {reason:null,slot,size};
  }catch{}
  return {reason:/** @type {const} */('bookUnreadable')};
}

/** 已核对窗口归属和菜单后，只读取容器前段。空槽、无法解析的物品和已解析物品分别表示。
 * @param {Snapshot} menu @param {Snapshot} received
 * @returns {{contents:null,reason:'windowChanged'|'inventoryChanged'}|
 * {contents:readonly ContainerSlot[],reason:null|'itemStackUnavailable'}} */
export function containerContents(menu,received){
  const reason=menuConflict(menu,received);
  if(reason)return {contents:null,reason};
  const count=menu.layout.containerSlots;
  /** @type {ContainerSlot[]} */const contents=[];
  /** @type {{slot:number,stack:Stack}[]} */const groups=[];
  for(let i=0;i<count;i++){
    const slot=confirmedSlot(menu,received,i);
    if(!slot)return {contents:null,reason:'inventoryChanged'};
    if(slot.kind==='empty'){contents.push(null);continue;}
    if(slot.kind!=='resolved'){contents.push('unresolved');continue;}
    try{
      const {stack}=inventoryStackState(slot);
      if(!stack||stack.count>99||stack.id.length>210||!/^[a-z0-9_.-]+:[a-z0-9/._-]+$/.test(stack.id)){
        contents.push('unresolved');continue;
      }
      const group=groups.find(row=>sameInventoryItem(row.stack,stack));
      if(!group)groups.push({slot:i,stack});
      contents.push(Object.freeze({item:stack.id,count:stack.count,likeSlot:group?.slot??i}));
    }catch{contents.push('unresolved');}
  }
  return {contents:Object.freeze(contents),reason:contents.includes('unresolved')?'itemStackUnavailable':null};
}
