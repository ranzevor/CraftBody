import { bookPageText, editableBook, signedBook } from '../contracts/book-writing.js';
import { playerSource } from './pickup.js';
import { projectedPlayerSlot } from './playerInventory.js';
import { sameInventoryItem } from './inventoryItem.js';

/** @typedef {import('../contracts/inventory-transaction.js').InventoryStack} Stack */
/** @typedef {import('../contracts/book-writing.js').BookRequest} Request */
/** @typedef {Readonly<{source:Stack,original:readonly string[],pages:readonly string[],title:string|null,
 * unchanged:boolean}>} BookEdit */

/** 已关闭容器的玩家区可提供受理和持有基线，保存仍须以玩家窗口的新回包确认。
 * @param {import('../contracts/inventory-transaction.js').InventoryTransactionSnapshot} state @param {number} index */
export function bookSource(state,index){
  if(playerSource(state,index))return true;
  const slot=state.slots[index];
  return state.windowId===0&&state.windowRef==null&&state.layout.kind==='player'&&!!slot&&
    slot.source.windowId>0&&slot.source.sequence<=state.lastSequence&&state.lastFullSequence!==null&&
    slot.source.sequence>state.lastFullSequence&&projectedPlayerSlot(slot,state.scope,index);
}

/** 发送编辑包时要携带整本书，不能用裁剪、过滤或未解析过的片段重建其他页。
 * @param {Stack} stack @returns {readonly string[]|null} */
function writablePages(stack){
  const book=stack.components.find(entry=>entry.type==='minecraft:writable_book_content');
  const body=/** @type {{pages?:readonly {raw?:string,filtered?:string|null}[]}|undefined} */(book?.value);
  if(!body||!Array.isArray(body.pages)||body.pages.length>100)return null;
  const pages=[];
  for(const page of body.pages){
    if(!page||!bookPageText(page.raw)||page.filtered!=null&&page.filtered!==page.raw)return null;
    pages.push(page.raw);
  }
  return Object.freeze(pages);
}

/** @param {Request} request @param {Stack|null} source
 * @returns {BookEdit|'notWritable'|'unreadable'|'pageGap'} */
export function planBook(request,source){
  if(!source||source.id!==editableBook||source.count!==1)return 'notWritable';
  const original=writablePages(source);
  if(!original||source.components.some(entry=>entry.type==='minecraft:written_book_content'))return 'unreadable';
  if(request.title!==undefined)return Object.freeze({source,original,pages:original,title:request.title,unchanged:false});
  if(!Number.isSafeInteger(request.page)||request.page<1||request.page>100||request.page>original.length+1)return 'pageGap';
  const pages=original.slice();
  pages[request.page-1]=request.text;
  return Object.freeze({source,original,pages:Object.freeze(pages),title:null,unchanged:original[request.page-1]===request.text});
}

const content=new Set(['minecraft:writable_book_content','minecraft:written_book_content']);
/** @param {Stack} stack */
function withoutPages(stack){
  return {...stack,components:stack.components.filter(entry=>!content.has(entry.type))};
}

/** 签名以成书原型为基础，保留原书的非书页差量。普通编辑保持原有有效组件。
 * @param {BookEdit} plan @param {Stack} after @param {Stack|null} writtenDefault */
export function bookIdentity(plan,after,writtenDefault){
  if(after.count!==1)return false;
  if(plan.title===null)return after.id===editableBook&&!after.components.some(c=>c.type==='minecraft:written_book_content')&&
    sameInventoryItem(withoutPages(plan.source),withoutPages(after));
  if(after.id!==signedBook||!writtenDefault||writtenDefault.id!==signedBook||
     after.components.some(c=>c.type==='minecraft:writable_book_content'))return false;
  const components=new Map(withoutPages(writtenDefault).components.map(entry=>[entry.type,entry]));
  for(const raw of plan.source.patch??[]){
    const entry=/** @type {{type:string,removed:boolean}} */(raw);
    if(content.has(entry.type))continue;
    if(entry.removed)components.delete(entry.type);
    else{
      const value=plan.source.components.find(c=>c.type===entry.type);
      if(!value)return false;
      components.set(entry.type,value);
    }
  }
  return sameInventoryItem({...writtenDefault,components:[...components.values()]},withoutPages(after));
}
