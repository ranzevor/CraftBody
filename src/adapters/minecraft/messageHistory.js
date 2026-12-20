import { historyAgeMs, historyCapacity } from '../../contracts/player-content.js';
import { readDataRecord } from '../../contracts/data-record.js';
import { createComponentDecodeBudget } from './componentDecodeBudget.js';
import { createComponentDomainOps } from './componentDomainOps.js';
import { decodeComponentStyle } from './componentStyle.js';
import { nbtGameText as literal, plainGameText, readableStyle } from './gameText.js';
import { requireProtocolPacketReceipt } from './protocolLifecycle.js';

/** @typedef {import('../../contracts/player-content.js').MessageSource} Source */
/** @typedef {import('../../contracts/player-content.js').PlayerMessage} Message */
/** @typedef {(id:number)=>unknown} ReadChatType */
/** @typedef {{source:Source,received:number,sender:string|null,status:Message['status'],text:string|null,truncated:boolean,signature:Buffer|null}} Entry */
export const messagePacketNames=Object.freeze(['system_chat','profileless_chat','player_chat','action_bar','set_title_text','set_title_subtitle','hide_message']);
const consumed=new WeakSet();
const hidden=Object.freeze({sender:false,content:false,publicChat:false});
// 1.21.1 内置 chat_type 的显示译文按顺序引用前两项，队伍消息还引用第三项。
const displaySlots=new Map([
  ['chat.type.text',2],['chat.type.announcement',2],['chat.type.emote',2],
  ['commands.message.display.incoming',2],['commands.message.display.outgoing',2],
  ['chat.type.team.text',3],['chat.type.team.sent',3]
]);

/** 只读取画面装饰显式引用的参数。旁白、目标名称或未经确认的注册类型不能补出正文。
 * @param {unknown} input @param {ReadChatType} [readChatType] */
function displayed(input,readChatType){
  const holder=/** @type {{chatType?:number,data?:unknown}} */(input);
  const id=holder?.chatType;
  if(id!==undefined&&(!Number.isInteger(id)||id<0||holder.data!==undefined))return hidden;
  const type=/** @type {{chat?:{translationKey?:string,translation_key?:string,parameters?:unknown,
   * style?:{obfuscated?:boolean|null,font?:string|null}}}|null} */(
    id===undefined?holder?.data:readChatType?.(id));
  const chat=type?.chat,parameters=chat?.parameters;
  if(!chat||!Array.isArray(parameters)||!parameters.every(field=>['sender','content','target'].includes(field)))return hidden;
  const key=id===undefined?chat.translationKey:chat.translation_key;
  const count=key&&displaySlots.get(key);
  if(!count)return hidden;
  if(id===undefined){
    try{
      const ops=createComponentDomainOps('nbt',chat.style,createComponentDecodeBudget());
      if(!readableStyle(decodeComponentStyle(ops,ops.root)))return hidden;
    }catch{return hidden;}
  }else if(!readableStyle(chat.style))return hidden;
  const shown=parameters.slice(0,count);
  return {sender:shown.includes('sender'),content:shown.includes('content'),
    publicChat:id!==undefined&&key==='chat.type.text'&&shown[0]==='sender'&&shown[1]==='content'};
}

/** 只识别无参数的原生根翻译。消息未携带坐标，发送方仍须绑定本次操作和目标。
 * @param {unknown} content */
function isSpawnSetNotice(content){
  try{
    const {type,value}=readDataRecord(content,['type','value']);
    if(type!=='compound'||!value||typeof value!=='object'||!Object.hasOwn(value,'translate'))return false;
    const typed=Object.hasOwn(value,'type');
    const fields=readDataRecord(value,typed?['type','translate']:['translate']);
    if(typed){
      const tag=readDataRecord(fields.type,['type','value']);
      if(tag.type!=='string'||tag.value!=='translatable')return false;
    }
    const key=readDataRecord(fields.translate,['type','value']);
    return key.type==='string'&&key.value==='block.minecraft.set_spawn';
  }catch{return false;}
}

/** @param {string} name @param {unknown} params @param {number} received @param {ReadChatType} [readChatType]
 * @returns {{row:Entry,visible:boolean}} */
function gameMessage(name,params,received,readChatType){
  /** @type {Source} */let source;
  /** @type {ReturnType<typeof literal>} */let sender=null,body=null;
  let filtered=false,visible=false;
  /** @type {Buffer|null} */let signature=null;
  if(name==='system_chat'){
    const data=readDataRecord(params,['content','isActionBar']);
    if(typeof data.isActionBar!=='boolean')throw new TypeError('系统消息显示位置无效。');
    source=data.isActionBar?'action_bar':'system';
    body=literal(data.content,512);
  }else if(name==='profileless_chat'){
    const data=readDataRecord(params,['message','type','name','target']);
    const fields=displayed(data.type,readChatType);
    source='profileless';
    if(fields.sender)sender=literal(data.name,64);
    if(fields.content)body=literal(data.message,512);
  }else if(name==='player_chat'){
    const data=readDataRecord(params,['senderUuid','index','signature','plainMessage','timestamp','salt','previousMessages',
      'unsignedChatContent','filterType','filterTypeMask','type','networkName','networkTargetName']);
    const fields=displayed(data.type,readChatType);
    source='player';
    if(fields.sender)sender=literal(data.networkName,64);
    if(data.signature!=null){
      if(!Buffer.isBuffer(data.signature)||data.signature.length!==256)throw new TypeError('玩家消息的签名长度无效。');
      signature=Buffer.from(data.signature);
    }
    filtered=data.filterType!==0;
    if(!filtered&&fields.content)body=data.unsignedChatContent!=null?literal(data.unsignedChatContent,512):plainGameText(data.plainMessage,512);
    visible=fields.publicChat&&!!body&&!body.truncated&&body.text===data.plainMessage;
  }else{
    if(!['action_bar','set_title_text','set_title_subtitle'].includes(name))throw new TypeError('消息来源不受支持。');
    const data=readDataRecord(params,['text']);
    source=name==='action_bar'?'action_bar':name==='set_title_text'?'title':'subtitle';
    body=literal(data.text,512);
  }
  return {visible,row:{source,received,sender:sender?.text??null,status:body?'observed':filtered?'filtered':'unavailable',
    text:body?.text??null,truncated:!!body?.truncated||!!sender?.truncated,signature}};
}

/** 每个游戏连接只持有近期可显示内容。公开读取按来源和时长截取，近期消息优先占用响应预算。
 * @param {Pick<import('../../contracts/kernel.js').ClockPort,'nowMonoMs'>} clock @param {ReadChatType} [readChatType] */
export function createMessageHistory(clock,readChatType){
  /** @type {Entry[]} */const entries=[];
  /** @type {Map<Source,number>} */const lost=new Map();
  let lastTime=0,lastSequence=0;
  /** @type {number|null} */let spawnSetSequence=null;
  function currentTime(){
    const now=clock.nowMonoMs();
    if(!Number.isFinite(now)||now<lastTime)throw new TypeError('消息历史需要非负且不倒退的单调时钟。');
    lastTime=now;
    return now;
  }
  /** @param {number} now */
  function prune(now){
    while(entries.length&&now>entries[0].received+historyAgeMs)entries.shift();
    for(const [source,at] of lost)if(now>at+historyAgeMs)lost.delete(source);
  }
  /** @param {Entry} row */
  function discard(row){lost.set(row.source,Math.max(lost.get(row.source)??-Infinity,row.received));}
  /** @param {import('./protocolLifecycle.js').IncomingPacket} packet @param {import('./protocolLifecycle.js').PacketStamp} stamp @param {number} sequence */
  function receive(packet,stamp,sequence){
    const receipt=requireProtocolPacketReceipt(packet,stamp);
    if(packet.state!=='play'||packet.direction!=='toClient'||receipt.sequence!==sequence||sequence<=lastSequence||
      consumed.has(stamp))throw new TypeError('消息必须来自本连接当前未使用的游戏包。');
    consumed.add(stamp);lastSequence=sequence;
    const {name,params}=packet.data,now=currentTime();
    prune(now);
    if(name==='hide_message'){
      const {id,signature}=readDataRecord(params,['id','signature']);
      // 无法定位的压缩引用不能保留可能已撤回的签名消息。其他来源和未签名消息不受影响。
      for(let i=entries.length-1;i>=0;i--){
        const row=entries[i];
        if(!row.signature)continue;
        if(id===0&&Buffer.isBuffer(signature)&&signature.length===256){
          if(!row.signature.equals(signature))continue;
        }else discard(row);
        entries.splice(i,1);
      }
      return;
    }
    const {row,visible}=gameMessage(name,params,now,readChatType);
    if(entries.length>=historyCapacity)discard(entries.splice(0,1)[0]);
    entries.push(row);
    if(name==='system_chat'&&row.source==='system'&&isSpawnSetNotice(params.content))spawnSetSequence=sequence;
    return visible;
  }
  /** @param {import('../../contracts/player-content.js').ChatRequest} request
   * @returns {import('../../contracts/player-content.js').ChatResult} */
  function read({source,lookbackMs=historyAgeMs,limit=16}){
    const now=currentTime();prune(now);
    /** @type {Message[]} */const messages=[];
    let truncated=[...lost].some(([kind,at])=>(!source||source===kind)&&now<=at+lookbackMs),bytes=0;
    for(let i=entries.length-1;i>=0;i--){
      const row=entries[i];
      if(now>row.received+lookbackMs)break;
      if(source&&row.source!==source)continue;
      // 小数毫秒相减可能刚好少一个舍入单位，年龄与回溯边界使用同一绝对时刻。
      const elapsed=Math.floor(now-row.received);
      const ageMs=now>=row.received+(elapsed+1)?elapsed+1:elapsed;
      const value=Object.freeze({source:row.source,sender:row.sender,text:row.text,status:row.status,ageMs,truncated:row.truncated});
      bytes+=Buffer.byteLength(JSON.stringify(value))+1;
      if(messages.length===limit||bytes>3200){truncated=true;break;}
      messages.push(value);truncated||=value.truncated;
    }
    return Object.freeze({messages:Object.freeze(messages.reverse()),truncated});
  }
  return Object.freeze({receive,read,lastSpawnSetSequence:()=>spawnSetSequence,
    clear:()=>{entries.length=0;lost.clear();spawnSetSequence=null;}});
}
