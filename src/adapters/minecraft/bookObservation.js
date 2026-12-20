import { literalGameText, plainGameText } from './gameText.js';

/** @typedef {import('../../contracts/player-content.js').DocumentRequest} Request */
/** @typedef {import('../../contracts/player-content.js').DocumentResult} Result */
/** @typedef {import('../../contracts/player-inventory.js').InventorySlot} Slot */
/** @typedef {Readonly<{raw:unknown,filtered?:unknown}>} Filterable */
/** @typedef {Readonly<{pages?:readonly Filterable[],title?:Filterable,author?:string}>} Book */

/** @param {Request} request @returns {Result} */
function unavailablePage({slot,page=1,windowRef}){
  return {slot,page,windowRef:windowRef??null,book:null,title:null,author:null,pageCount:null,
    status:'unavailable',hasNext:null,text:null,truncated:false};
}

/** 读取本次玩家已取得的一个书页，槽位和窗口引用均按当次快照解释。
 * @param {Request} request
 * @param {{inventory:import('../../contracts/player-inventory.js').PlayerInventorySnapshot|null,window?:import('../../contracts/inventory-window.js').WindowSnapshot|null}} state
 * @param {boolean} filterText @returns {Result} */
export function readBookPage({slot,page=1,windowRef},state,filterText){
  const {inventory,window}=state;
  const base=unavailablePage({slot,page,windowRef});
  if(!inventory)return base;
  /** @type {Slot|null} */let item;
  if(windowRef!==undefined){
    const opened=window?.window;
    if(!opened||opened.windowRef!==windowRef||opened.windowId!==inventory.externalWindowId)
      return {...base,status:'window_changed'};
    if(slot>=opened.layout.slotCount)return {...base,status:'out_of_range'};
    item=opened.slots[slot];
  }else{
    if(inventory.externalWindowId!==null)return {...base,status:'window_changed'};
    if(slot>=inventory.slots.length)return {...base,status:'out_of_range'};
    item=inventory.slots[slot];
  }
  return readBookSlot(item,{slot,page,windowRef},filterText);
}

/** @param {Slot|null} item @param {Request} request @param {boolean} filterText @returns {Result} */
export function readBookSlot(item,request,filterText){
  const base=unavailablePage(request),{page}=base;
  if(!item||item.kind==='unresolved')return base;
  if(item.kind==='empty')return {...base,status:'empty_slot'};
  const stack=/** @type {import('../../contracts/inventory-transaction.js').InventoryStack} */(item.value);
  const book=stack.id;
  if(book!=='minecraft:writable_book'&&book!=='minecraft:written_book')return {...base,status:'not_book'};
  const content=/** @type {Book|undefined} */(stack.components.find(part=>part.type===book+'_content')?.value);
  if(!content)return {...base,book};
  const written=book==='minecraft:written_book';
  /** @param {Filterable|undefined} part */
  const select=part=>filterText&&part?.filtered!=null?part.filtered:part?.raw;
  const title=written?plainGameText(select(content.title),32):null;
  const author=written?plainGameText(content.author,128):null;
  const pages=content.pages??(written?null:[]);
  if(!pages)return {...base,book};
  const pageCount=pages.length;
  const info={...base,book,title:title?.text??null,author:author?.text??null,
    pageCount,hasNext:page<pageCount,truncated:!!title?.truncated||!!author?.truncated};
  if(!pageCount)return {...info,status:'empty'};
  if(page>pageCount)return {...info,status:'out_of_range'};
  const body=select(pages[page-1]);
  const reading=written?literalGameText(body,1024):plainGameText(body,1024);
  if(!reading)return info;
  return {...info,status:'observed',text:reading.text,truncated:info.truncated||reading.truncated};
}

/** 核对服务端实际下发的每一页。未签名正文是字符串，成书正文必须能还原为相同的字面文本。
 * @param {import('../../contracts/inventory-transaction.js').InventoryStack} stack
 * @param {readonly string[]} pages @param {string|null} title @param {string} author */
export function savedBookText(stack,pages,title,author){
  const written=title!==null;
  if(stack.id!==(written?'minecraft:written_book':'minecraft:writable_book'))return false;
  const content=/** @type {(Book&{generation?:number})|undefined} */(
    stack.components.find(entry=>entry.type===stack.id+'_content')?.value);
  if(!content||!Array.isArray(content.pages)||content.pages.length!==pages.length)return false;
  if(written&&(content.generation!==0||content.author!==author||content.title?.raw!==title||
    content.title.filtered!=null&&content.title.filtered!==title))return false;
  return content.pages.every((part,i)=>{
    if(!part)return false;
    for(const text of part.filtered==null?[part.raw]:[part.raw,part.filtered]){
      const observed=written?literalGameText(text,1024):plainGameText(text,1024);
      if(!observed||observed.truncated||observed.text!==pages[i])return false;
    }
    return true;
  });
}
