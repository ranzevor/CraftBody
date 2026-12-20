import { randomUUID } from 'node:crypto';
import { isMerchant } from '../contracts/merchant.js';

/** @typedef {import('../contracts/kernel.js').SessionSnapshot} Session */
/** @typedef {import('../contracts/merchant.js').Quote} Quote */
/** @typedef {import('../contracts/merchant.js').Goods} Goods */

/** @param {Goods} stack */
function ordinary(stack){
  return !!stack&&/^minecraft:[a-z0-9_]+$/.test(stack.item)&&stack.item.length<=200&&
    Number.isInteger(stack.count)&&stack.count>=1&&stack.count<=99;
}

/** @param {Goods} value */
const copy=value=>Object.freeze({item:value.item,count:value.count});

/** 报价和翻页引用随原操作释放。正常关窗不改变连接和维度代次。
 * @param {string} operationRef @param {Session} session @param {import('../contracts/merchant.js').Visit} input */
export function createAccessedOffers(operationRef,session,input){
  /** @type {Map<string,Quote>} */const quotes=new Map();
  /** @type {string[]} */const cursors=[];
  /** @param {Session} current */
  function valid(current){
    return session.sessionRef===current.sessionRef&&session.epoch===current.epoch&&
      session.dimensionEpoch===current.dimensionEpoch&&session.executionGeneration===current.executionGeneration;
  }
  /** @type {import('../contracts/merchant.js').ReceiveOffers} */
  function receive(target,offers){
    if(quotes.size||!isMerchant(target.species)||input.entityRef&&input.entityRef!==target.entityRef||
      input.nearest&&'minecraft:'+input.nearest!==target.species||!target.entityRef||target.entityRef.length>64||
      !Number.isSafeInteger(target.id)||!Number.isSafeInteger(target.incarnation)||!offers.length||offers.length>256)return false;
    const original=Object.freeze({...target});
    /** @type {Quote[]} */const next=[];
    for(const [index,row] of offers.entries()){
      if(row===null)continue;
      if(row.index!==index||!ordinary(row.first)||row.second!==null&&!ordinary(row.second)||!ordinary(row.output)||
        !Number.isInteger(row.uses)||row.uses<0||!Number.isInteger(row.maxUses)||row.maxUses<0||row.maxUses>2147483647||
        !Number.isInteger(row.remaining)||row.remaining!==(row.disabled?0:Math.max(0,row.maxUses-row.uses)))return false;
      const {uses,maxUses,remaining,disabled}=row;
      const offer=Object.freeze({index,first:copy(row.first),second:row.second&&copy(row.second),
        output:copy(row.output),uses,maxUses,remaining,disabled});
      next.push(Object.freeze({target:original,offer}));
    }
    for(const quote of next){
      if(quotes.size&&quotes.size%12===0)cursors.push(randomUUID());
      quotes.set(randomUUID(),quote);
    }
    return !!quotes.size;
  }
  /** @param {Session} current @param {string} [cursor] */
  function read(current,cursor){
    if(!quotes.size||!valid(current))return null;
    const page=cursor===undefined?0:cursors.indexOf(cursor)+1;
    if(cursor!==undefined&&!page)return null;
    const rows=[...quotes.entries()].slice(page*12,(page+1)*12);
    const offers=rows.map(([offerRef,{offer:{first,second,output,remaining}}])=>
      Object.freeze({offerRef,first,second,output,remaining}));
    return Object.freeze({scope:'window_options',workstation:'merchant',operationRef,entityRef:rows[0][1].target.entityRef,
      offers:Object.freeze(offers),nextCursor:cursors[page]??null});
  }
  return Object.freeze({read,receive,get count(){return quotes.size;},
    get entityRef(){return quotes.values().next().value?.target.entityRef??null;},
    /** @param {Session} current @param {string} ref */
    resolve(current,ref){return valid(current)?quotes.get(ref)??null:null;}
  });
}
