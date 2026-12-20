import { dyeColors } from './block-work.js';
import { createActionResult } from './action-result.js';

/** @typedef {Readonly<{item:string,count:number}>} Goods */
/** @typedef {Readonly<{index:number,first:Goods,second:Goods|null,output:Goods,uses:number,maxUses:number,
 * remaining:number,disabled:boolean}>} Offer */
/** @typedef {import('./mount.js').MountTarget} Target */
/** @typedef {import('./entity-care.js').EntityData} Data */
/** @typedef {Readonly<{target:Target,offer:Offer}>} Quote */
/** @typedef {Readonly<{intent:'offers',entityRef?:string,nearest?:string,radius:number,fixedPosition:boolean}>} Visit */
/** @typedef {Readonly<{intent:'execute',entityRef:string,quote:Quote,tradeExecutions:number,maxInputCount:number,
 * fixedPosition:boolean}>} Trade */
/** @typedef {Pick<Offer,'first'|'second'|'output'>} Terms */
/** @typedef {Omit<Visit,'intent'>&Pick<Trade,'intent'|'tradeExecutions'|'maxInputCount'>&Readonly<{terms:Terms}>} TradeGoal */
/** @typedef {Visit|Trade|TradeGoal} MerchantRequest */
/** @typedef {(target:Target,offers:readonly (Offer|null)[])=>boolean} ReceiveOffers */

const ordinary=new Set([
  ...dyeColors.flatMap(color=>[color+'_dye',color+'_wool']),
  'saddle','emerald','wheat','wheat_seeds','beetroot','beetroot_seeds','carrot','potato','pumpkin','pumpkin_seeds',
  'melon','melon_slice','melon_seeds','hay_block','sugar_cane','sugar','sweet_berries','glow_berries','egg','cocoa_beans',
  'bread','apple','baked_potato','pumpkin_pie','cookie','cake','golden_carrot','glistering_melon_slice',
  'cod','cooked_cod','salmon','cooked_salmon','dried_kelp','dried_kelp_block','chicken','cooked_chicken',
  'beef','cooked_beef','porkchop','cooked_porkchop','mutton','cooked_mutton','rabbit','cooked_rabbit',
  'paper','book','bookshelf','ink_sac','glow_ink_sac','clay_ball','clay','brick','bricks','glass','glass_pane',
  'torch','lantern','stick','leather','rabbit_hide','string','feather','stone','cobblestone','dirt','sand',
  'gravel','flint','coal','charcoal','iron_ingot','gold_ingot','granite','diorite','andesite',
  'polished_granite','polished_diorite','polished_andesite','chiseled_stone_bricks','terracotta','quartz',
  'quartz_block','quartz_pillar','lapis_lazuli','redstone','glowstone'
].map(name=>'minecraft:'+name));

// 两个入口使用同一份原版物品范围，兼容省略命名空间。
export const merchantItemSchema=Object.freeze({type:'string',minLength:1,maxLength:200,
  pattern:'^(?:minecraft:)?(?:'+[...ordinary].map(id=>id.slice(10)).join('|')+')$'});

/** @param {string} id */
export function ordinaryMerchantItem(id){
  return ordinary.has(id);
}

const reference={type:'string',minLength:1,maxLength:64};
const goods={type:'object',additionalProperties:false,minProperties:2,properties:{
  item:{type:'string',minLength:1,maxLength:200,pattern:'^[a-z0-9_.-]+:[a-z0-9/._-]+$'},count:{type:'integer',minimum:1,maximum:99}
}};
export const merchantReportSchema={type:'object',additionalProperties:false,minProperties:6,properties:{
  scope:{const:'window_options'},workstation:{const:'merchant'},operationRef:{type:'string',minLength:1,maxLength:200},
  entityRef:reference,nextCursor:{anyOf:[reference,{type:'null'}]},offers:{type:'array',minItems:1,maxItems:12,
    items:{type:'object',additionalProperties:false,minProperties:5,properties:{offerRef:reference,first:goods,
      second:{anyOf:[goods,{type:'null'}]},output:goods,remaining:{type:'integer',minimum:0,maximum:2147483647}}}}
}};

/** @param {Terms} row @param {Terms} original */
function sameTerms(row,original){
  /** @param {Goods|null} left @param {Goods|null} right */
  const equal=(left,right)=>left?.item===right?.item&&left?.count===right?.count;
  return equal(row.first,original.first)&&equal(row.second,original.second)&&equal(row.output,original.output);
}

/** @param {Offer|undefined|null} row @param {Offer} original */
export function sameOffer(row,original){
  return !!row&&row.index===original.index&&sameTerms(row,original)&&row.remaining===original.remaining&&row.uses===original.uses&&
    row.maxUses===original.maxUses&&row.disabled===original.disabled;
}

/** @param {Record<string,any>} args @param {Quote} quote @returns {Trade} */
export function tradeRequest(args,quote){
  return Object.freeze({intent:'execute',entityRef:quote.target.entityRef,quote,tradeExecutions:args.tradeExecutions??1,
    maxInputCount:args.maxInputCount??8192,fixedPosition:args.fixedPosition===true});
}

/** @param {Record<string,any>} args @returns {TradeGoal} */
export function tradeGoal(args){
  /** @param {string} item @param {number} [count] */
  const goods=(item,count)=>Object.freeze({item:item.includes(':')?item:'minecraft:'+item,count:count??1});
  const first=goods(args.payment,args.paymentCount),output=goods(args.item,args.outputCount);
  const second=args.secondPayment?goods(args.secondPayment,args.secondPaymentCount):null;
  return Object.freeze({...offerRequest(args),intent:'execute',tradeExecutions:args.tradeExecutions??1,
    maxInputCount:args.maxInputCount??8192,terms:Object.freeze({first,second,output})});
}

/** 只在已经选中的同一商人内匹配，匹配失败不改选其他目标。
 * @param {Trade|TradeGoal} input @param {Target} target @param {readonly (Offer|null)[]} offers
 * @returns {{trade:Trade}|{reason:string}} */
export function resolveTrade(input,target,offers){
  if(input.entityRef&&target.entityRef!==input.entityRef)return {reason:'changed'};
  if('quote' in input){
    const {offer,target:original}=input.quote;
    if(target.id!==original.id||target.incarnation!==original.incarnation||target.species!==original.species)
      return {reason:'changed'};
    return sameOffer(offers[offer.index],offer)?{trade:input}:{reason:'priceChanged'};
  }
  if(input.nearest&&target.species!=='minecraft:'+input.nearest)return {reason:'changed'};
  const matches=offers.filter(row=>row&&sameTerms(row,input.terms));
  const offer=matches[0];
  if(!offer)return {reason:'termsMissing'};
  if(matches.length!==1)return {reason:'ambiguousOffer'};
  if(offer.disabled||offer.remaining<input.tradeExecutions)return {reason:'stock'};
  return {trade:tradeRequest(input,Object.freeze({target,offer}))};
}

/** @param {string} species */
export function isMerchant(species){
  return species==='minecraft:villager'||species==='minecraft:wandering_trader';
}

/** @param {Record<string,any>} args @returns {Visit} */
export function offerRequest(args){
  return Object.freeze({intent:'offers',entityRef:args.entityRef,nearest:args.nearest,radius:args.radius??8,
    fixedPosition:args.fixedPosition===true});
}

/** @param {MerchantRequest} input @returns {Data} */
export function initialMerchant(input){
  return {entityRef:input.entityRef??null,item:input.intent==='offers'?null:('quote' in input?input.quote.offer:input.terms).output.item,
    hand:null,sentToServer:false,changed:false,confirmedCount:0,consumedCount:0,durabilityUsed:0,
    approach:null,handStatus:'unchanged',reason:null,message:null};
}

const messages=Object.freeze({
  changed:'原角色或商人已改变，请重新观察。',
  windowChanged:'交易窗口已改变，请先查看当前窗口。',
  unavailable:'角色或背包尚未同步，请稍后再试。',
  notFound:'未找到可见商人，请靠近或指定实体。',
  ambiguous:'有多位商人距离相同，请指定实体。',
  incomplete:'无法核实搜索范围，请缩小半径或指定实体。',
  busy:'请先结束其他手部操作、潜行或窗口操作。',
  unsupported:'请选择可交易的成年村民或流浪商人。',
  outOfReach:'商人超出交互距离，请靠近后再试。',
  occluded:'商人被遮挡，请换个位置。',
  approachFailed:'未到达可交互的位置，请检查路径。',
  stopped:'已停止，请查看角色和背包。',
  notSent:'未能完成本次发送，请核对站位与原窗口。',
  noOffers:'未取得可用的普通物品报价，请查看商人职业和交易条件。',
  priceChanged:'原报价条款或次数已改变，请重新获取报价。',
  termsMissing:'这位商人没有符合所选支付物、产物和数量的普通报价，请核对报价。',
  ambiguousOffer:'有多项报价满足同一交易条件，请指定报价引用。',
  stock:'这项报价的剩余次数不足，请重新获取报价。',
  budget:'投入总量超过指定上限，请核对报价和次数。',
  materials:'普通材料不足，请检查物品、组件和数量。',
  space:'背包没有足够空间，请整理背包。',
  unconfirmed:'未能核实服务器变化，请先检查原操作和背包。',
  cleanup:'未确认窗口收尾，请先查看窗口和背包。'
});

/** @param {Data} data */
function outcomeFor(data){
  if(data.sentToServer===null||data.changed===null||data.consumedCount===null||
    data.reason==='unconfirmed'||data.reason==='cleanup')return 'unknown';
  if(!data.reason)return 'achieved';
  return data.sentToServer||data.approach?.sentToServer?'partial':'unmet';
}

/** @param {Data} data @param {keyof typeof messages|null} reason */
function describe(data,reason){
  const label=data.item?'商人交易':'商人报价';
  if(reason)return label+'未完成。'+messages[reason];
  return data.item?'商人交易已完成，已按原报价核实投入与所得。':'商人报价已取得。请用 query_rules.workstation 和本次 operationRef 查看普通物品报价。';
}

/** @param {Data} facts @param {string|null} cause @param {()=>boolean} [closed] @param {Trade} [request]
 * @param {(cleanup:import('./operation.js').OperationCleanupResult)=>{storedCount:number,takenCount:number}|null} [recovery] */
export function merchantResult(facts,cause,closed,request,recovery){
  const reason=cause?Object.hasOwn(messages,cause)?/** @type {keyof typeof messages} */(cause):'unconfirmed':
    outcomeFor({...facts,reason:null})==='unknown'?'unconfirmed':null;
  const data={...facts,reason,message:describe(facts,reason)};
  const result=createActionResult(outcomeFor(data),data,cleanup=>{
    if(cleanup.status==='settled'&&cleanup.unknownEffects?.length===0&&(!closed||closed())){
      if(!data.item&&data.sentToServer===true&&closed&&data.reason==='unconfirmed'&&!data.confirmedCount){
        return createActionResult('partial',{...data,changed:true,reason:'stopped',message:describe(data,'stopped')});
      }
      if(request&&closed&&data.sentToServer===false&&data.reason==='unconfirmed'){
        const reason='stopped';
        return createActionResult(data.approach?.sentToServer?'partial':'unmet',{...data,reason,message:describe(data,reason)});
      }
      if(request&&data.reason==='unconfirmed'){
        const receipt=recovery?.(cleanup),{offer}=request.quote;
        // 只有原成品的实际扣款、光标与后续入包全都进了本操作的效果账本，才能追加迟到的一次成交。
        if(receipt&&receipt.storedCount>0&&receipt.storedCount<=offer.output.count){
          const pending=data.consumedCount===null;
          if(pending?(receipt.takenCount!==offer.output.count||receipt.storedCount!==offer.output.count):
            receipt.takenCount!==0||!data.confirmedCount)return result;
          const confirmedCount=data.confirmedCount+Number(pending);
          const complete=confirmedCount===request.tradeExecutions;
          const reason=complete?null:'stopped';
          return createActionResult(complete?'achieved':'partial',{...data,sentToServer:true,changed:true,
            confirmedCount,consumedCount:confirmedCount*(offer.first.count+(offer.second?.count??0)),
            reason,message:describe(data,reason)});
        }
      }
      return result;
    }
    return createActionResult('unknown',{...data,reason:'cleanup',message:describe(data,'cleanup')});
  });
  return result;
}

/** @param {Data} data @param {string} outcome @param {MerchantRequest} [input] */
export function matchesMerchant(data,outcome,input){
  const {entityRef,item,hand,sentToServer:sent,changed,confirmedCount:count,reason,consumedCount:spent}=data;
  const trade=item!==null;
  if(input&&(trade!==(input.intent==='execute')||input.entityRef&&entityRef!==input.entityRef||
    input.fixedPosition&&data.approach)||data.handStatus!=='unchanged'||data.durabilityUsed!==0||
    data.message!==describe(data,/** @type {keyof typeof messages|null} */(reason))||
    reason!==null&&!Object.hasOwn(messages,reason)||outcome!==outcomeFor(data)||(reason===null)!==(outcome==='achieved'))return false;
  if((reason==='stock'||reason==='budget'||reason==='materials'||reason==='space'||reason==='termsMissing'||reason==='ambiguousOffer')&&
    (!trade||sent!==false||changed!==false||count||spent!==0))return false;
  if(sent!==false&&(!entityRef||!trade&&!hand)||trade&&hand||sent===false&&(hand||changed!==false||count||spent!==0))return false;
  if(count>0&&sent!==true||!reason&&(!count||changed!==true)||count>0&&changed===false)return false;
  if(!trade)return count<=256&&spent===0&&(!count||!reason||reason==='cleanup')&&
    (changed!==null||reason==='unconfirmed'||reason==='cleanup');
  if(!/^minecraft:[a-z0-9_]+$/.test(item)||count>64||spent!==null&&(spent<count||spent>198*count)||
    changed===true&&count===0||spent===null&&changed===false)return false;
  if(input?.intent==='execute'){
    const offer='quote' in input?input.quote.offer:input.terms;
    if(item!==offer.output.item||count>input.tradeExecutions||!reason&&count!==input.tradeExecutions||
      spent!==null&&(spent!==count*(offer.first.count+(offer.second?.count??0))||spent>input.maxInputCount))return false;
  }
  return true;
}
