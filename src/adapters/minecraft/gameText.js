import { createComponentDecodeBudget } from './componentDecodeBudget.js';
import { createComponentDomainOps } from './componentDomainOps.js';
import { decodeComponentDomain, requireCompleteComponentDomain } from './componentDomain.js';

/** @typedef {Readonly<{text:string,truncated:boolean}>} VisibleText */
/** 自定义字体可能把普通字符映射为图标，不能把编码本身当作已展示文字。
 * @param {{obfuscated?:boolean|null,font?:string|null}|undefined} style */
export function readableStyle(style){
  return !style?.obfuscated&&(style?.font==null||style.font==='minecraft:default');
}

/** 只保留画面正文，不把样式里的命令、悬停内容、选择器或 NBT 当作文字。
 * @param {Iterable<string>} chunks @param {number} limit @returns {VisibleText|null} */
function readCharacters(chunks,limit){
  let text='',count=0;
  for(const value of chunks){
    for(const ch of value){
      if(count>=limit)return {text,truncated:true};
      if(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u00a7\ud800-\udfff]/u.test(ch))return null;
      text+=ch;count++;
    }
  }
  return {text,truncated:false};
}

/** @param {unknown} input @param {number} limit */
export function nbtGameText(input,limit){
  try{
    const ops=createComponentDomainOps('nbt',input,createComponentDecodeBudget());
    return literalGameText(decodeComponentDomain(ops,ops.root),limit);
  }catch{return null;}
}

/** @param {unknown} value @param {number} limit */
export function plainGameText(value,limit){
  return typeof value==='string'?readCharacters([value],limit):null;
}

/** @param {unknown} value @param {number} limit @returns {VisibleText|null} */
export function literalGameText(value,limit){
  const chunks=[];
  try{
    const pending=[requireCompleteComponentDomain(value)];
    while(pending.length){
      const node=pending.pop();
      if(!node||node.contents.type!=='text'||!readableStyle(node.style)||
        chunks.length+pending.length+node.siblings.length>=256)return null;
      chunks.push(node.contents.text);
      for(let i=node.siblings.length-1;i>=0;i--)pending.push(node.siblings[i]);
    }
  }catch{return null;}
  return readCharacters(chunks,limit);
}
