/** @typedef {Readonly<{message:string,channel?:'public',confirmEcho?:boolean,timeoutMs?:number}>} ChatRequest */
/** @typedef {keyof typeof messages} ChatReason */
/** @typedef {Readonly<{channel:'public',sentToServer:boolean|null,echo:'observed'|'unconfirmed'|'not_requested'|'not_sent',
 * reason:ChatReason|null,message:string|null}>} ChatData */
/** @typedef {Readonly<{outcome:'achieved'|'unmet'|'unknown',data:ChatData}>} ChatResult */

export const defaultChatTimeoutMs=5000;

const pattern='^(?!\\s*/)(?=[\\s\\S]*\\S)[^\\u0000-\\u001f\\u007f\\u00a7\\ud800-\\udfff]+$(?![\\s\\S])';
const publicText=new RegExp(pattern,'u');
export const chatMessageSchema=Object.freeze({type:'string',minLength:1,maxLength:256,pattern});

/** 1.21.1 的 readUtf(256) 还按 UTF-16 码元检查长度，补充字符占两个码元。
 * @param {unknown} value @returns {value is string} */
export function validChatMessage(value){
  return typeof value==='string'&&value.length<=256&&publicText.test(value);
}

const messages=Object.freeze({
  chatUnavailable:'该角色的聊天尚未就绪，请检查当前连接。',
  secureChatRequired:'服务器要求签名聊天，当前连接不能发送。',
  signedHistory:'当前连接收到了签名消息，暂不能按未签名聊天发送。',
  rateLimited:'发送过于频繁，请稍后再发。',
  chatBusy:'前一条消息仍在发送或等待回显。',
  echoUnavailable:'未能区分先前消息的回显，请先查看聊天记录。',
  notSent:'消息未发送，请检查角色状态。',
  expired:'发送前已到期。',
  cancelled:'消息在发送前已取消。',
  writeUnconfirmed:'无法确认消息是否写出，请先查看聊天记录。',
  echoUnconfirmed:'消息已发送，尚未确认本人回显，请先查看聊天记录。'
});
export const chatReasons=Object.freeze(Object.keys(messages));

/** @param {ChatReason|null} reason @param {boolean} [confirmEcho] @returns {ChatResult} */
export function chatResult(reason,confirmEcho=false){
  const sent=reason==='writeUnconfirmed'?null:reason===null||reason==='echoUnconfirmed';
  const echo=sent===false?'not_sent':!confirmEcho?'not_requested':reason===null?'observed':'unconfirmed';
  return Object.freeze({outcome:sent===false?'unmet':reason?'unknown':'achieved',
    data:Object.freeze({channel:'public',sentToServer:sent,echo,reason,message:reason?messages[reason]:null})});
}

/** @param {ChatResult} result @param {boolean} confirmEcho */
export function matchesChat(result,confirmEcho){
  const data=result?.data;
  if(!data||data.reason!==null&&!Object.hasOwn(messages,data.reason)||!confirmEcho&&data.reason==='echoUnconfirmed')return false;
  const expected=chatResult(data.reason,confirmEcho);
  return result.outcome===expected.outcome&&data.sentToServer===expected.data.sentToServer&&
    data.echo===expected.data.echo&&data.message===expected.data.message;
}
