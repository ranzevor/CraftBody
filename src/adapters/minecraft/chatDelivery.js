import { createHash } from 'node:crypto';
import { types } from 'node:util';
import { validChatMessage } from '../../contracts/chat.js';
import { readOrderedWriteAttempt } from './orderedPacketSender.js';
import { requireProtocolPacketReceipt } from './protocolLifecycle.js';

/** @typedef {import('./protocolLifecycle.js').IncomingPacket} Packet */
/** @typedef {import('./protocolLifecycle.js').PacketStamp} Stamp */
/** @typedef {'chatUnavailable'|'secureChatRequired'|'signedHistory'|'rateLimited'|'chatBusy'|'echoUnavailable'} Reason */
/** @typedef {Readonly<{valid:()=>boolean,written:(receipt:unknown)=>boolean,result:Promise<boolean>,cancel:()=>void}>} Delivery */
/** @typedef {{key:string,after:number}} Echo */
/** @typedef {{resolve:(seen:boolean)=>void,echo:Echo|null}} Claim */

const received=new WeakSet(),writtenReceipts=new WeakSet();
const maxPending=64,limit=200,cost=20,tickMs=50;
/** @param {string} text */
const fingerprint=text=>createHash('sha256').update(text).digest('base64');

/** 每次登录只绑定本连接收到的玩家身份。未签名消息回显的时间和随机数由服务端重建。
 * @param {{clock:Pick<import('../../contracts/kernel.js').ClockPort,'nowMonoMs'>,
 * isCurrent:()=>boolean,receiveSequence:()=>number}} ports */
export function createChatDelivery({clock,isCurrent,receiveSequence}){
  /** @type {string|null} */let uuid=null;
  /** @type {boolean|null} */let secure=null;
  /** @type {Claim|null} */let active=null;
  /** @type {Echo[]} */const pending=[];
  let epoch=0,latest=0,closed=false,signed=false;
  let debt=0,tick=0,lastTime=0;
  /** @param {boolean} seen */
  function finish(seen){
    const claim=active;active=null;
    claim?.resolve(seen);
  }
  function dispose(){
    closed=true;uuid=null;pending.length=0;finish(false);
  }
  /** @param {number} value */
  function beginConfiguration(value){
    if(!Number.isSafeInteger(value)||value!==epoch+1){dispose();return;}
    // 重配只撤销当前发送资格，不会在服务器上清零限频或已送达的签名消息。
    epoch=value;secure=null;finish(false);
  }

  function available(){
    if(closed)return false;
    try{
      const sequence=receiveSequence(),now=clock.nowMonoMs();
      if(!Number.isSafeInteger(sequence)||sequence<latest||!Number.isFinite(now)||now<lastTime||
        !isCurrent()||closed)return false;
      latest=sequence;lastTime=now;
      const elapsed=Math.floor((now-tick)/tickMs);
      debt=Math.max(0,debt-elapsed);
      tick=debt===0?now:tick+elapsed*tickMs;
      return true;
    }catch{return false;}
  }
  /** @returns {Reason|null} */
  function refusal(){
    if(!available()||!uuid||secure===null)return 'chatUnavailable';
    if(secure)return 'secureChatRequired';
    if(signed)return 'signedHistory';
    if(debt+cost>limit)return 'rateLimited';
    if(pending.length>=maxPending)return 'echoUnavailable';
    return null;
  }
  /** @param {string} text @param {boolean} confirmEcho
   * @returns {{ok:false,reason:Reason}|{ok:true,delivery:Delivery}} */
  function reserve(text,confirmEcho){
    if(!validChatMessage(text)||typeof confirmEcho!=='boolean')return {ok:false,reason:'chatUnavailable'};
    if(active)return {ok:false,reason:'chatBusy'};
    const reason=refusal();
    if(reason)return {ok:false,reason};
    const key=fingerprint(text),generation=epoch;
    /** @type {Claim} */const claim={resolve:()=>{},echo:null};
    const result=new Promise(/** @param {(value:boolean)=>void} resolve */resolve=>{claim.resolve=resolve;});
    active=claim;
    let notified=false;
    function valid(){
      return !notified&&active===claim&&generation===epoch&&!refusal()&&active===claim;
    }
    function cancel(){if(active===claim)finish(false);}
    /** @param {unknown} receipt */
    function written(receipt){
      if(notified)return false;
      const eligible=valid();
      notified=true;
      const attempt=readOrderedWriteAttempt(receipt);
      if(attempt===false){cancel();return false;}
      // 只有明确未尝试写出的操作可免除限频和同文迟到保护。
      const accepted=eligible&&attempt===true&&receipt!==null&&typeof receipt==='object'&&
        !types.isNativeError(receipt)&&!Object.hasOwn(receipt,'commitResult')&&!writtenReceipts.has(receipt)&&
        Object.getOwnPropertyDescriptor(receipt,'status')?.value==='accepted';
      if(accepted)writtenReceipts.add(receipt);
      if(closed||pending.length>=maxPending){dispose();return false;}
      debt+=cost;
      const echo={key,after:latest};
      pending.push(echo);
      if(accepted&&confirmEcho)claim.echo=echo;
      else cancel();
      return accepted;
    }
    return {ok:true,delivery:Object.freeze({valid,written,cancel,result})};
  }

  /** visible 只由同包的消息历史归约给出，表示公共聊天正文完整显示且与原文相同。
   * @param {Packet} packet @param {Stamp} stamp @param {boolean} [visible] */
  function receive(packet,stamp,visible=false){
    if(closed)return;
    try{
      const receipt=requireProtocolPacketReceipt(packet,stamp);
      if(packet.direction!=='toClient'||receipt.incomingState!==packet.state||receipt.configurationEpoch!==epoch||
        receipt.sequence<=latest||receipt.sequence!==receiveSequence()||received.has(stamp)||!isCurrent()){
        dispose();return;
      }
      received.add(stamp);latest=receipt.sequence;
      const {name,params}=packet.data;
      if(packet.state==='login'&&name==='success'&&!epoch&&!uuid){
        uuid=params.uuid.toLowerCase();return;
      }
      if(packet.state!=='play')return;
      if(name==='login'){
        secure=typeof params.enforcesSecureChat==='boolean'?params.enforcesSecureChat:null;
        return;
      }
      if(name==='hide_message'||name==='player_chat'&&(params.signature!=null||
        !Array.isArray(params.previousMessages)||params.previousMessages.length)){
        signed=true;pending.length=0;finish(false);return;
      }
      if(name!=='player_chat'||!visible||signed||secure!==false||!uuid||params.filterType!==0||
        params.senderUuid?.toLowerCase()!==uuid||!validChatMessage(params.plainMessage))return;
      const key=fingerprint(params.plainMessage);
      const index=pending.findIndex(entry=>entry.key===key&&entry.after<receipt.sequence);
      if(index<0)return;
      const [echo]=pending.splice(index,1);
      if(active?.echo===echo)finish(true);
    }catch{dispose();}
  }
  return Object.freeze({port:Object.freeze({reserve}),beginConfiguration,receive,dispose});
}
