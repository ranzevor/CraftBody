import { readDataRecord } from '../../contracts/data-record.js';
import { createComponentDecodeBudget } from './componentDecodeBudget.js';
import { createComponentDomainOps } from './componentDomainOps.js';
import { decodeComponentDomain } from './componentDomain.js';
import { createRegistryCodecValues, UnsupportedRegistryCodecError } from './registryCodecValues.js';
import { withComponentItemContext } from './componentItemContext.js';
import { minecraftBuiltInRegistryCatalog } from './builtInRegistryData.js';
import { requireProtocolPacketReceipt } from './protocolLifecycle.js';

const menus=minecraftBuiltInRegistryCatalog.entriesByRegistry('minecraft:menu')??[];

/** 原生打开窗口、马匹列数、属性与关闭事件的单一适配入口。
 * @param {import('./protocolLifecycle.js').IncomingPacket} packet @param {import('./protocolLifecycle.js').PacketStamp} stamp
 * @param {number} sequence @param {{itemDefaults?:import('../../contracts/item-rules.js').BuiltinItemDefaultsPort,registryEntries?:import('./networkItemStack.js').RegistryEntries}} [options] */
export function windowPacketInput(packet,stamp,sequence,{itemDefaults,registryEntries}={}) {
  const receipt=requireProtocolPacketReceipt(packet,stamp);
  if(packet.state!=='play'||packet.direction!=='toClient'||receipt.sequence!==sequence)throw new TypeError('窗口事件需要当前游戏包接收来源。');
  const {name,params}=packet.data;
  if(name==='close_window')return {kind:'close',input:{sequence,...readDataRecord(params,['windowId'])}};
  if(name==='craft_progress_bar')return {kind:'property',input:{sequence,...readDataRecord(params,['windowId','property','value'])}};
  if(name==='open_horse_window') {
    const value=readDataRecord(params,['windowId','nbSlots','entityId']);
    return {kind:'open',input:{sequence,windowId:value.windowId,kind:'horse',menuType:null,columns:value.nbSlots,entityId:value.entityId,title:null}};
  }
  if(name!=='open_window')throw new TypeError('不支持的窗口事件。');
  const value=readDataRecord(params,['windowId','inventoryType','windowTitle']);
  if(typeof value.inventoryType!=='number'||!Number.isInteger(value.inventoryType)||!menus[value.inventoryType])throw new TypeError('窗口菜单类型未注册。');
  const budget=createComponentDecodeBudget(),ops=createComponentDomainOps('nbt',value.windowTitle,budget);
  const text=()=>decodeComponentDomain(ops,ops.root);
  let title;
  if(itemDefaults) {
    const values=createRegistryCodecValues(ops,(registry,id)=>{
      const entries=registryEntries?.entriesByRegistry(registry)??minecraftBuiltInRegistryCatalog.entriesByRegistry(registry);
      if(entries===null)throw new UnsupportedRegistryCodecError(registry);
      return entries.includes(id);
    },{itemDefaults});
    title=withComponentItemContext(values,itemDefaults,text);
  }else title=text();
  return {kind:'open',input:{sequence,windowId:value.windowId,kind:'menu',menuType:menus[value.inventoryType],columns:null,entityId:null,title}};
}
