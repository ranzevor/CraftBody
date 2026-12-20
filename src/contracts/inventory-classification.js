import { arrangementLayoutSchema } from './arrangement.js';

/** @typedef {Readonly<{item?:string,windowRef?:string}>} ClassificationRequest */
/** @typedef {Readonly<{slot:number,count:number}>} ClassifiedStack */
/** @typedef {Readonly<{item:string,likeSlot:number|null,count:number,maxStackSize:number,
 * food:boolean,stackable:boolean,durable:boolean,container:boolean,stacks:readonly ClassifiedStack[]}>} ClassificationGroup */
/** @typedef {typeof unavailableReasons[number]} ClassificationUnavailable */
/** @typedef {typeof partialReasons[number]} ClassificationPartial */
/** @typedef {Readonly<{status:'unavailable',reason:ClassificationUnavailable,windowRef:null,
 * groups:null,emptySlots:null,unknownSlots:null}|({status:'complete',reason:null}|{status:'partial',reason:ClassificationPartial})&
 * {windowRef:string|null,groups:readonly ClassificationGroup[],emptySlots:readonly number[],unknownSlots:readonly number[]}>} ClassificationData */

const unavailableReasons = /** @type {const} */ (['inventoryUnavailable','inventoryBusy','externalWindowActive','windowChanged','unsupportedWindow','windowTooLarge']);
const partialReasons = /** @type {const} */ (['itemStackUnavailable','classificationLimit']);
const reference = {type:'string',minLength:1,maxLength:200};
export const classificationProperties = {
  item:{...reference,pattern:'^(?:[a-z0-9_.-]+:)?[a-z0-9/._-]+$'},windowRef:reference
};

// 一次给出同一快照内所有分组和样本，覆盖排列工具可共同指定的槽位数。
export const classificationSlotLimit = arrangementLayoutSchema.maxItems;
const slot = {type:'integer',minimum:0,maximum:32766};
const slots = {type:'array',items:slot,maxItems:classificationSlotLimit,uniqueItems:true};
const quantity = {type:'integer',minimum:1,maximum:2147483647};
const flag = {type:'boolean'}, absent = {type:'null'};
/** @param {Record<string,unknown>} properties */
const record = properties => ({type:'object',properties,required:Object.keys(properties),additionalProperties:false});
const group = record({
  item:{...reference,pattern:'^[a-z0-9_.-]+:[a-z0-9/._-]+$'},likeSlot:{...slot,type:['integer','null']},
  count:{...quantity,maximum:quantity.maximum*classificationSlotLimit},maxStackSize:quantity,
  food:flag,stackable:flag,durable:flag,container:flag,
  stacks:{type:'array',minItems:1,maxItems:classificationSlotLimit,items:record({slot,count:quantity})}
});
export const classificationSchema = {oneOf:[
  record({status:{const:'unavailable'},reason:{enum:unavailableReasons},windowRef:absent,groups:absent,emptySlots:absent,unknownSlots:absent}),
  {
    ...record({status:{enum:['complete','partial']},reason:{enum:[null,...partialReasons]},
      windowRef:{...reference,type:['string','null']},groups:{type:'array',maxItems:classificationSlotLimit,items:group},
      emptySlots:slots,unknownSlots:slots}),
    if:{properties:{status:{const:'complete'}}},
    then:{properties:{reason:absent,unknownSlots:{type:'array',maxItems:0}}},
    else:{properties:{reason:{enum:partialReasons},unknownSlots:{type:'array',minItems:1}}}
  }
]};
