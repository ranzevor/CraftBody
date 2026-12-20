import { randomBytes } from 'node:crypto';
import { readOrderedWriteAttempt } from '../adapters/minecraft/orderedPacketSender.js';
import { chatResult, validChatMessage, defaultChatTimeoutMs } from '../contracts/chat.js';

/** @typedef {import('../contracts/kernel.js').ActionContext} Context */
/** @typedef {import('../contracts/kernel.js').ControlLease} Lease */
/** @typedef {import('../contracts/effects.js').EffectIntent} Intent */
/** @typedef {import('../contracts/chat.js').ChatRequest} Input */
/** @typedef {import('../contracts/chat.js').ChatResult} Result */
/** @typedef {import('../adapters/minecraft/chatDelivery.js').Delivery} Delivery */
/** @typedef {Pick<import('./blockInteractionTransport.js').Domain,'chatPort'>} Domain */
/** @typedef {Pick<import('./blockInteractionTransport.js').Game,'issuerPort'|'send'>} Game */
/** @typedef {Pick<ReturnType<typeof import('../application/actionContext.js').createContextFactory>,
 * 'beginOperation'|'cancel'|'retire'|'validate'>} Contexts */
/** @typedef {Pick<ReturnType<typeof import('../scheduler/controlArbiter.js').createControlArbiter>['controlPort'],
 * 'acquire'|'validateLease'|'release'>} Controls */
/** @typedef {{context:Context,lease:Lease,game:Game,domain:Domain,delivery:Delivery,text:string,
 * entered:boolean,attempted:boolean,submitted:boolean}} Write */

/** 聊天有独立的控制资源，不占用移动、物品和窗口。每条消息只领取一次本连接的发送资格。
 * @param {{botRef:string,getGame:()=>Game|null,getDomain:()=>Domain|null,ready:()=>boolean,
 * contexts:Contexts,controls:Controls}} ports */
export function createChatControl(ports){
  /** @type {WeakMap<Intent,Write>} */const writes=new WeakMap();
  const {contexts,controls}=ports;

  /** @param {Write} row */
  function current(row){
    const {context,lease,domain,game}=row;
    return ports.ready()&&ports.getDomain()===domain&&ports.getGame()?.issuerPort===game.issuerPort&&
      context.authorizationScope.permissions.includes('chat')&&contexts.validate(context).valid&&
      controls.validateLease(lease,context,['chat']).valid&&!context.signal.aborted;
  }
  /** @param {Intent} intent @param {Context} context */
  function valid(intent,context){
    const row=writes.get(intent);
    return !!row&&intent.kind==='chat'&&row.context===context&&!row.entered&&current(row)&&row.delivery.valid();
  }
  /** @param {Intent} intent @param {Context} context */
  function encode(intent,context){
    const row=writes.get(intent);
    if(!row||!valid(intent,context))throw new Error('当前消息已失去发送资格。');
    return {name:'chat_message',params:{message:row.text,timestamp:BigInt(Date.now()),
      salt:randomBytes(8).readBigInt64BE(),signature:undefined,offset:0,acknowledged:Buffer.alloc(3)}};
  }
  /** @param {Intent} intent @param {(intent:Intent)=>unknown} writer */
  function write(intent,writer){
    const row=writes.get(intent);
    if(!row||!valid(intent,row.context))throw new Error('聊天写入与当前连接或操作不符。');
    row.entered=true;
    let receipt;
    try{receipt=writer(intent);}
    catch(error){
      row.attempted=readOrderedWriteAttempt(error)!==false;
      row.delivery.written(error);
      throw error;
    }
    row.attempted=readOrderedWriteAttempt(receipt)!==false;
    if(!row.delivery.written(receipt))throw new Error('未取得聊天写入收据。');
    return receipt;
  }
  /** @param {Intent} intent @param {Context} context */
  function submitted(intent,context){
    const row=writes.get(intent);
    if(!row||!row.entered||!row.attempted||row.context!==context||row.submitted)
      throw new Error('聊天提交缺少本次写入资格。');
    row.submitted=true;
  }

  /** @param {Input} input @param {AbortSignal} signal @returns {Promise<Result>} */
  async function send(input,signal){
    if(signal.aborted)return chatResult('cancelled');
    if(!validChatMessage(input.message)||input.channel!==undefined&&input.channel!=='public'||
      input.confirmEcho!==undefined&&typeof input.confirmEcho!=='boolean'||!ports.ready())return chatResult('chatUnavailable');
    const game=ports.getGame(),domain=ports.getDomain();
    if(!game||!domain)return chatResult('chatUnavailable');
    const confirm=input.confirmEcho===true;
    const context=contexts.beginOperation({botRef:ports.botRef,permissions:['chat']},input.timeoutMs??defaultChatTimeoutMs);
    /** @type {Lease|null} */let lease=null;
    /** @type {Delivery|null} */let delivery=null;
    /** @type {Intent|null} */let intent=null;
    /** @type {Write|null} */let row=null;
    const abort=()=>contexts.cancel(context.operationRef,'cancelled');
    const cancel=()=>delivery?.cancel();
    function failed(){
      if(row?.attempted)return chatResult('writeUnconfirmed',confirm);
      if(context.signal.reason==='deadline'||context.clock.nowMonoMs()>=context.deadlineMonoMs)return chatResult('expired');
      return chatResult(signal.aborted||context.signal.aborted?'cancelled':'notSent');
    }
    try{
      signal.addEventListener('abort',abort,{once:true});
      context.signal.addEventListener('abort',cancel,{once:true});
      if(signal.aborted||context.signal.aborted)return failed();
      const held=controls.acquire(['chat'],context);
      if(held.status!=='granted')return chatResult('chatBusy');
      lease=held.lease;
      const claim=domain.chatPort.reserve(input.message,confirm);
      if(!claim.ok)return chatResult(claim.reason);
      delivery=claim.delivery;
      row={context,lease,domain,game,delivery,text:input.message,entered:false,attempted:false,submitted:false};
      if(!current(row))return failed();
      intent=game.issuerPort.issueIntent({kind:'chat',targetRef:'public',expectedRevision:null},context);
      writes.set(intent,row);
      const receipt=await game.send(intent,context,lease);
      const result=/** @type {import('../contracts/effects.js').SendReceipt} */(receipt.commitResult);
      if(!row.submitted||result?.status!=='accepted')return failed();
      if(!confirm)return chatResult(null);
      const echoed=await delivery.result;
      return chatResult(echoed&&current(row)?null:'echoUnconfirmed',true);
    }catch{return failed();}
    finally{
      if(intent)writes.delete(intent);
      signal.removeEventListener('abort',abort);context.signal.removeEventListener('abort',cancel);
      delivery?.cancel();
      if(lease)controls.release(lease,context);
      contexts.retire(context.operationRef);
    }
  }

  return Object.freeze({send,valid,encode,write,submitted});
}
