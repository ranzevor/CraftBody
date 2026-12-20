import { createActionResult } from './action-result.js';

/** @typedef {Readonly<{slot:number,page:number,text:string,title?:never}|{slot:number,title:string,page?:never,text?:never}>} BookRequest */
/** @typedef {Readonly<{item:string|null,fromSlot:number,confirmedCount:number,sentToServer:boolean|null,message:string|null}>} BookData */
/** @typedef {keyof typeof bookMessages} BookReason */

export const editableBook='minecraft:writable_book',signedBook='minecraft:written_book';
const slot={type:'integer',minimum:9,maximum:45};
const page={type:'integer',minimum:1,maximum:100};
const title={type:'string',minLength:1,maxLength:32,pattern:'^(?!\\s)(?!.*\\s$)[^\\u0000-\\u001f\\u007f-\\u009f\\u00a7\\ud800-\\udfff]+$(?![\\s\\S])'};
const text={type:'string',minLength:0,maxLength:1024,pattern:'^[^\\u0000-\\u0009\\u000b-\\u001f\\u007f-\\u009f\\u00a7\\ud800-\\udfff]*$(?![\\s\\S])'};

/** @param {unknown} value */
export function bookPageText(value){
  return typeof value==='string'&&value.length<=text.maxLength&&new RegExp(text.pattern,'u').test(value);
}

/** @param {Record<string,any>} input */
export function validBookInput(input){
  if(input.intent==='edit')return bookPageText(input.text);
  return typeof input.title==='string'&&input.title.length<=title.maxLength&&new RegExp(title.pattern,'u').test(input.title);
}

/** @param {{type:string,minimum:number,maximum:number}} timeoutMs */
export function bookParameters(timeoutMs){
  return {
    edit:{properties:{slot,page,text,timeoutMs},required:['slot','text']},
    sign:{properties:{slot,title,timeoutMs},required:['slot','title']}
  };
}

const bookMessages=Object.freeze({
  unavailable:'需要生存角色、完整背包和空光标，请先关闭窗口。',
  notWritable:'请在指定槽放入一本书与笔。已签名的书不能改写。',
  unreadable:'原书页不能完整读取或包含不同的过滤正文，请先查看原书。',
  pageGap:'只能修改已有页或追加紧接着的一页。',
  changed:'原书、槽位或窗口已变化，请重新读取当前书页。',
  equipment:'没有可用的临时快捷栏位置，请整理背包或指定快捷栏中的书。',
  stopped:'已停止书籍操作，请查看指定槽位。',
  restore:'书籍或原主手未能归位，请核对背包与快捷栏。',
  unknown:'尚未确认完整的保存结果，请先查询原操作，再读取书籍。',
  cleanup:'收尾尚未确认，请核对当前书籍与原槽。'
});
const known=/** @type {ReadonlySet<string>} */(new Set(Object.values(bookMessages)));

/** @param {BookRequest} input @param {BookReason|null} reason
 * @param {boolean|null} [sent] @param {number|null} [pages] @param {'unmet'|'partial'|'unknown'} [status] */
export function bookResult(input,reason,sent=false,pages=null,status='unmet'){
  const item=pages===null?null:input.title===undefined?editableBook:signedBook;
  const data={item,fromSlot:input.slot,confirmedCount:pages??0,sentToServer:sent,message:reason?bookMessages[reason]:null};
  const result=createActionResult(reason?status:'achieved',data,cleanup=>{
    if(cleanup.status==='settled'&&cleanup.unknownEffects?.length===0)return result;
    return createActionResult('unknown',{...data,message:bookMessages.cleanup});
  });
  return result;
}

/** @param {BookData} data @param {string} outcome @param {Pick<BookRequest,'slot'|'page'>} [owner] */
export function matchesBook(data,outcome,owner){
  if(!data)return false;
  const {fromSlot,item,confirmedCount,sentToServer,message}=data;
  if(fromSlot<9||fromSlot>45||confirmedCount>100||owner&&fromSlot!==owner.slot)return false;
  if(item!==null){
    if(item!==editableBook&&item!==signedBook||item===signedBook&&sentToServer!==true||
       item===editableBook&&confirmedCount<1||sentToServer===null)return false;
    if(owner&&(owner.page===undefined?item!==signedBook:item!==editableBook||confirmedCount<owner.page))return false;
  }else if(confirmedCount)return false;
  if(outcome==='achieved')return item!==null&&message===null;
  if(!message||!known.has(message))return false;
  return outcome==='unknown'||outcome==='partial'&&(sentToServer===false||item!==null)||
    outcome==='unmet'&&sentToServer===false&&item===null;
}
