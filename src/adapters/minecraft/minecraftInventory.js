import {decodeNamedNetworkItem,requireNamedNetworkItem} from './networkCustomName.js';
import {createComponentDecodeBudget} from './componentDecodeBudget.js';
import {decodeMaxStackNetworkItem,requireMaxStackNetworkItem} from './itemStackDomain.js';
import {decodeNetworkItemStack,requireNetworkItemStack} from './networkItemStack.js';
import {readDataRecord} from '../../contracts/data-record.js';
/** @typedef {import('../../contracts/player-inventory.js').PlayerInventoryFactory} Factory */
/** @typedef {import('./componentDecodeBudget.js').ComponentDecodeBudget} Budget */
/** 内部协议适配：原factory只接收本闭包decoder，无外部模型/decoder注入。
 * @param {Factory} factory
 * @param {Omit<Parameters<Factory>[0],'decodeItem'|'itemOrigins'|'windowLayout'>&{wireSources?:ReturnType<typeof import('./networkItemSources.js').createNetworkItemSources>,itemDefaults?:import('../../contracts/item-rules.js').BuiltinItemDefaultsPort,registryEntries?:Readonly<{entriesByRegistry:(registryRef:string)=>readonly string[]|null}>,windowFactory?:import('../../contracts/inventory-window.js').WindowInventoryFactory}} options
 * @param {import('./componentDecodeBudget.js').ComponentBudgetOptions} [limits]
 * @returns {import('../../contracts/player-inventory.js').PlayerInventoryPort & {windowPort:Readonly<{snapshot:()=>import('../../contracts/inventory-window.js').WindowSnapshot|null,open:(input:unknown)=>unknown,close:(input:unknown)=>unknown,closeLocal:(reference:string)=>boolean,applyProperty:(input:unknown)=>unknown}>}} */
export function createMinecraftInventory(factory,options,limits={}){
  /** @type {Budget|null} */let active=null;
  let disposed=false,quietDepth=0;
  /** @type {object|null} */let sourceUpdate=null;
  const sources=options.wireSources;
  const defaults=options.itemDefaults;
  const windows=options.windowFactory?.({scope:options.scope,isCurrent:options.isCurrent,sequenceFloor:options.sequenceFloor})??null;
  /** @type {Map<number,import('../../contracts/player-inventory.js').InventorySlot>} */const materialized=new Map();
  /** @type {{raw:any,method:'applyWindowItems'|'applySetSlot'}|null} */let currentInput=null;
  /** @type {object|null} */let windowTicket=null;
  let cursorInvalidBefore=0;
  if(defaults&&(!sources||typeof defaults.read!=='function'))throw new TypeError('完整默认物品解码需要当前网络来源与固定规则端口。');
  if(windows&&!sources)throw new TypeError('窗口装配需要完整物品来源。');
  /** @param {Readonly<Record<string,unknown>>} raw */
  function decodeItem(raw){
    if(disposed||active===null||quietDepth!==0)throw new TypeError('库存物品解码仅允许当前包更新期间执行。');
    const value=sources&&sourceUpdate?(defaults?decodeNetworkItemStack(raw,active,sources,sourceUpdate,defaults,options.registryEntries):decodeNamedNetworkItem(raw,active,sources,sourceUpdate)):decodeMaxStackNetworkItem(raw,active);if(value===null)return null;
    if(sources&&sourceUpdate){if(defaults)requireNetworkItemStack(value,raw,active,sources,sourceUpdate,defaults,options.registryEntries);else requireNamedNetworkItem(value,raw,active,sources,sourceUpdate);}else requireMaxStackNetworkItem(value,raw,active);active.reserve(3,19);return Object.freeze({status:/** @type {const} */('complete'),value});
  }
  function prepareWindow(){
    if(!windows||!currentInput)return;
    const {raw,method}=currentInput;
    if(method==='applyWindowItems')windowTicket=windows.prepareItems({sequence:raw.sequence,windowId:raw.windowId,stateId:raw.stateId,
      items:Array.from({length:raw.items.length},(_,index)=>materialized.get(index)),cursor:materialized.get(-1)});
    else {
      const value=materialized.values().next().value;
      windowTicket=windows.prepareSlot({sequence:raw.sequence,windowId:raw.windowId,stateId:raw.stateId,slot:value?.source.slot??raw.slot,item:value});
    }
    if(!windows.validatePrepared(windowTicket))throw new TypeError('窗口提交前已被替换。');
  }
  const port=factory({scope:options.scope,isCurrent:options.isCurrent,sequenceFloor:options.sequenceFloor,decodeItem,
    ...(windows?{windowLayout:/** @param {number} id */id=>{const current=windows.snapshot().window;return current?.windowId===id?current.layout:null;}}:{}),
    ...(sources?{itemOrigins:{
      prepare:(input,record,source)=>{if(!sourceUpdate)throw new TypeError('缺少活动库存来源。');sources.transfer(sourceUpdate,input,record,source);},
      bind:(record,result)=>{if(!sourceUpdate)throw new TypeError('缺少活动库存来源。');sources.bind(sourceUpdate,record,result);materialized.set(result.source.slot,result);},
      prepareCommit:()=>{prepareWindow();if(sourceUpdate)sources.prepareCommit(sourceUpdate);
        if(windowTicket&&windows&&!windows.validatePrepared(windowTicket))throw new TypeError('窗口联合提交前已被替换。');},
      commit:()=>{if(sourceUpdate&&!sources.commit(sourceUpdate))throw new TypeError('库存来源联合提交失败。');
        if(windowTicket&&windows&&!windows.commitPrepared(windowTicket))throw new TypeError('已准备窗口的联合提交失败。');}
    }}:{})});
  /** @param {unknown} raw @param {'applyWindowItems'|'applySetSlot'} method */
  function update(raw,method){
    if(disposed||active!==null||quietDepth!==0)throw new TypeError('库存包更新不能重入或使用已释放端口。');
    try{
      active=createComponentDecodeBudget(limits);sourceUpdate=sources?.beginUpdate(raw,options.scope,options.isCurrent,active)??null;
      currentInput={raw,method};
      const result=port[method](raw);return windows?snapshot():result;
    }finally{
      if(windowTicket&&windows)windows.discardPrepared(windowTicket);
      if(sources&&sourceUpdate)sources.endUpdate(sourceUpdate);
      sourceUpdate=null;active=null;currentInput=null;windowTicket=null;materialized.clear();
    }
  }
  /** @template T @param {()=>T} run @returns {T} */
  function quiet(run){quietDepth++;try{return run();}finally{quietDepth--;}}
  function snapshot(){
    const value=port.snapshot();if(!windows)return value;
    const opened=windows.snapshot().window,candidate=opened?opened.cursor:value.cursor;
    const cursor=candidate&&candidate.source.sequence>cursorInvalidBefore?candidate:null;
    const cursorResolved=cursor?.kind==='empty'||cursor?.kind==='resolved';
    return Object.freeze({...value,externalWindowId:opened?.windowId??null,cursor,cursorResolved,
      complete:value.lastFullSequence!==null&&value.unresolvedSlots.length===0&&cursorResolved});
  }
  function requireWindows(){if(!windows)throw new TypeError('窗口状态尚未装配。');return windows;}
  return Object.freeze({selection:port.selection,snapshot:()=>quiet(snapshot),equipment:()=>quiet(()=>port.equipment()),applyHeldItemSlot:raw=>quiet(()=>port.applyHeldItemSlot(raw)),
    applyWindowItems:raw=>update(raw,'applyWindowItems'),applySetSlot:raw=>update(raw,'applySetSlot'),
    windowPort:Object.freeze({snapshot:()=>quiet(()=>windows?.snapshot()??null),
      open:/** @param {unknown} input */input=>quiet(()=>{const data=readDataRecord(input,['sequence','windowId','kind','menuType','columns','entityId','title']);
        const result=requireWindows().open(data);cursorInvalidBefore=/** @type {number} */(data.sequence);return result;}),
      close:/** @param {unknown} input */input=>quiet(()=>{const data=readDataRecord(input,['sequence','windowId']),before=requireWindows().snapshot().window;
        const result=requireWindows().close(data);if(before?.windowId===data.windowId)cursorInvalidBefore=/** @type {number} */(data.sequence);return result;}),
      closeLocal:/** @param {string} reference */reference=>quiet(()=>requireWindows().closeLocal(reference)),
      applyProperty:/** @param {unknown} input */input=>quiet(()=>requireWindows().applyProperty(input))}),
    dispose:()=>{disposed=true;windows?.dispose();return port.dispose();}});
}
