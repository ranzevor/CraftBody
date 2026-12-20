import { types } from 'node:util';
import { readDataRecord } from '../../contracts/data-record.js';
import { minecraftBuiltInRegistryCatalog } from './builtInRegistryData.js';
import { readOrderedWriteAttempt } from './orderedPacketSender.js';
import { requireProtocolPacketReceipt } from './protocolLifecycle.js';

/** @typedef {Readonly<{dropped:number,events:number,sequence:number}>} DropStatistics */
/** @typedef {{item:number,floor:number|null,resolve:(value:DropStatistics|null)=>void}} Pending */
/** @typedef {{items:Int32Array,events:number}} Counters */

const receipts=new WeakSet(),requests=new WeakSet();
/** @param {string} registry */
function table(registry){
  const rows=minecraftBuiltInRegistryCatalog.entriesByRegistry('minecraft:'+registry);
  if(!rows)throw new TypeError('缺少统计类型所需的原版注册表。');
  return rows;
}
const categories=table('stat_type'),items=table('item'),custom=table('custom_stat');
const dropped=categories.indexOf('minecraft:dropped'),other=categories.indexOf('minecraft:custom');
const drop=custom.indexOf('minecraft:drop');
if(dropped<0||other<0||drop<0)throw new TypeError('缺少原版丢弃统计键。');
const sizes=categories.map(name=>{
  switch(name){
    case 'minecraft:mined':return table('block').length;
    case 'minecraft:killed':case 'minecraft:killed_by':return table('entity_type').length;
    case 'minecraft:custom':return custom.length;
    default:return items.length;
  }
});
const capacity=sizes.reduce((sum,n)=>sum+n,0);

/** 初次返回覆盖登录时的已有统计。后续只传变化过的键，值仍是绝对计数。
 * @param {unknown} params @param {Counters|null} prior @returns {Counters|null} */
function update(params,prior){
  const {entries}=readDataRecord(params,['entries']);
  if(!Array.isArray(entries)||types.isProxy(entries)||entries.length>capacity||
    Reflect.ownKeys(entries).length!==entries.length+1)return null;
  const seen=new Set();
  const next={items:prior?prior.items.slice():new Int32Array(items.length),events:prior?.events??0};
  for(let i=0;i<entries.length;i++){
    const field=Object.getOwnPropertyDescriptor(entries,i);
    if(!field||!Object.hasOwn(field,'value'))return null;
    const {categoryId,statisticId,value}=readDataRecord(field.value,['categoryId','statisticId','value']);
    if(typeof categoryId!=='number'||!Number.isInteger(categoryId)||categoryId<0||categoryId>=categories.length||
      typeof statisticId!=='number'||!Number.isInteger(statisticId)||statisticId<0||statisticId>=sizes[categoryId]||
      typeof value!=='number'||!Number.isInteger(value)||value<0||value>2147483647)return null;
    const key=statisticId*categories.length+categoryId;
    if(seen.has(key))return null;
    seen.add(key);
    if(categoryId===dropped){
      if(value<next.items[statisticId])return null;
      next.items[statisticId]=value;
    }else if(categoryId===other&&statisticId===drop){
      if(value<next.events)return null;
      next.events=value;
    }
  }
  return next;
}

/** 每连接只允许一条统计请求在途。协议没有请求编号，写出后若错过一份回包，
 * 既不能把下一份缺失的键当作零，也不能将迟到的回包转交另一份请求。
 * @param {{isCurrent:()=>boolean,receiveSequence:()=>number}} ports */
export function createDropStatistics({isCurrent,receiveSequence}){
  /** @type {Pending|null} */let pending=null;
  /** @type {Counters|null} */let counters=null;
  let epoch=0,latest=0,closed=false,checking=false;
  /** @param {DropStatistics|null} value */
  function finish(value){
    const active=pending;pending=null;
    active?.resolve(value);
  }
  function dispose(){
    closed=true;counters=null;finish(null);
  }
  /** @param {number} configurationEpoch */
  function beginConfiguration(configurationEpoch){
    if(closed)return;
    if(!Number.isSafeInteger(configurationEpoch)||configurationEpoch!==epoch+1||counters||pending?.floor!=null){
      dispose();return;
    }
    finish(null);epoch=configurationEpoch;
  }
  function currentSequence(){
    if(closed||!epoch||checking)return null;
    const initial=epoch;
    checking=true;
    try{
      if(isCurrent()!==true)return null;
      const sequence=receiveSequence();
      return Number.isSafeInteger(sequence)&&sequence>=latest&&!closed&&epoch===initial?sequence:null;
    }catch{return null;}
    finally{checking=false;}
  }
  /** @param {string} item */
  function reserve(item){
    const id=items.indexOf(item);
    if(id<0||item==='minecraft:air'||pending)return null;
    const initial=currentSequence();
    if(initial===null)return null;
    latest=initial;
    /** @type {Pending} */
    const claim={item:id,floor:null,resolve:()=>{}};
    const result=new Promise(/** @param {(value:DropStatistics|null)=>void} resolve */resolve=>{claim.resolve=resolve;});
    pending=claim;
    function cancel(){
      if(pending!==claim)return;
      if(claim.floor===null)finish(null);
      else dispose();
    }
    /** 只接受同步写入点返回的原始收据，异步提交完成时可能已经错过响应。
     * @param {unknown} receipt */
    function written(receipt){
      const attempt=readOrderedWriteAttempt(receipt);
      if(attempt===false){cancel();return false;}
      if(!receipt||typeof receipt!=='object'||attempt!==true||types.isNativeError(receipt)||
        !Object.isFrozen(receipt)||Object.getOwnPropertyDescriptor(receipt,'status')?.value!=='accepted'||
        Object.hasOwn(receipt,'commitResult')||requests.has(receipt)||claim.floor!==null||pending!==claim){
        dispose();return false;
      }
      requests.add(receipt);
      const sequence=currentSequence();
      if(sequence===null||pending!==claim){dispose();return false;}
      latest=claim.floor=sequence;
      return true;
    }
    return Object.freeze({written,cancel,result});
  }

  /** @param {import('./protocolLifecycle.js').IncomingPacket} packet
   * @param {import('./protocolLifecycle.js').PacketStamp} stamp */
  function receive(packet,stamp){
    if(closed)return false;
    try{
      const active=pending,receipt=requireProtocolPacketReceipt(packet,stamp);
      if(active&&active.floor!==null&&receipt.incomingState==='play'&&receipt.configurationEpoch===epoch&&
        receipt.sequence>active.floor&&receipt.sequence===currentSequence()&&packet.state==='play'&&
        packet.direction==='toClient'&&packet.data.name==='statistics'&&!receipts.has(stamp)){
        receipts.add(stamp);
        const next=update(packet.data.params,counters);
        if(next&&pending===active){
          counters=next;latest=receipt.sequence;
          finish(Object.freeze({dropped:next.items[active.item],events:next.events,sequence:latest}));
          return true;
        }
      }
    }catch{
      // 来源或字段无法核对时，不能把残缺的增量继续用作基线。
    }
    dispose();return false;
  }
  return Object.freeze({beginConfiguration,reserve,receive,dispose});
}
