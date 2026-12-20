import { minecraftBuiltInRegistryCatalog } from '../adapters/minecraft/builtInRegistryData.js';
import { validBeaconSettings } from '../contracts/workstation-settings.js';

/** @typedef {import('../contracts/inventory-transaction.js').InventoryTransactionSnapshot} Snapshot */
/** @param {Snapshot} view */
export function hasBeaconProperties(view){
  return [0,1,2].every(id=>view.properties?.some(row=>row.property===id));
}

/** 窗口属性 0、1、2 分别是层数和两个已保存的效果。只认本次打开的信标和空支付槽。
 * @param {Snapshot} view @param {Snapshot} received
 * @returns {import('../contracts/workstation-settings.js').BeaconSettings|null} */
export function readBeaconSettings(view,received){
  const slot=view.slots[0],source=slot?.source;
  if(view.windowId<=0||!view.windowRef||view.layout.type!=='minecraft:beacon'||view.layout.containerSlots!==1||
    view.layout.playerSlotOffset!==1||view.slots.length!==37||view.lastFullSequence===null||view.stateId===null||
    received.scope!==view.scope||received.generation!==view.generation||received.windowRef!==view.windowRef||
    received.windowId!==view.windowId||received.layout.type!==view.layout.type||
    received.lastFullSequence!==view.lastFullSequence||slot!==received.slots[0]||slot?.kind!=='empty'||
    !source||source.kind!=='windowItems'||source.windowId!==view.windowId||source.slot!==0||
    source.sequence!==view.lastFullSequence||view.cursor?.kind!=='empty'||view.properties?.length!==3)return null;
  const values=new Map(view.properties.map(entry=>[entry.property,entry.value]));
  const levels=values.get(0);
  const registry=minecraftBuiltInRegistryCatalog.entriesByRegistry('minecraft:mob_effect');
  /** @param {number} property */
  function power(property){
    const id=values.get(property);
    // 窗口属性以 0 表示未选，效果编号比内建注册表索引大一。
    return id===0?null:id!==undefined&&id>0&&Number.isSafeInteger(id)?registry?.[id-1]:undefined;
  }
  const primary=power(1),secondary=power(2);
  if(levels===undefined||primary===undefined||secondary===undefined)return null;
  const settings=Object.freeze({levels,primary,secondary});
  return validBeaconSettings(settings)?settings:null;
}
