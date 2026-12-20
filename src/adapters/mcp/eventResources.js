import { validatePlayerResult } from '../../application/playerResults.js';
import { snapshotBoundedJson } from '../../contracts/bounded-json.js';
import { validNotice } from '../../contracts/notification-rules.js';

/** @typedef {import('../../contracts/player-application.js').PlayerApplicationPort} Application */
/** @typedef {import('../../contracts/player-application.js').PlayerRequest} Request */
/** @typedef {import('../../contracts/player-application.js').PlayerEventSubscription} Subscription */
/** @typedef {{uri:string,controller:AbortController,subscription:Subscription|null,active:boolean,cursor?:string}} Channel */
/** @typedef {(value:object,code?:number)=>boolean} Reply */
/** @typedef {(signal:AbortSignal,uri:string,event:object|null)=>Promise<boolean>} Notify */

const prefix='craftbody://events/';
export const eventTemplate=Object.freeze({uriTemplate:prefix+'{roleRef}',name:'player-events',title:'角色事件',
  description:'读取单个已授权角色的操作快照，订阅其操作、连接和关注对象的变化。',mimeType:'application/json'});
const phases=new Set(['connecting','ready','closing','disconnected','disposed','isolated','synchronizing','waitingRespawn']);
/** @param {unknown} value @returns {value is Record<string,any>} */
function object(value){return !!value&&typeof value==='object'&&!Array.isArray(value);}
/** @param {unknown} value @returns {value is string} */
function validCursor(value){
  return typeof value==='string'&&value.length<=512&&/^[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]+$/u.test(value);
}
/** @param {string} method @param {unknown} params */
function parse(method,params){
  if(!object(params)||Object.keys(params).some(key=>key!=='uri'&&key!=='_meta')||
    params._meta!==undefined&&!object(params._meta))return null;
  const uri=params.uri,cursor=params._meta?.craftbodyCursor;
  if(typeof uri!=='string'||!uri.startsWith(prefix)||uri.length>2048||
    cursor!==undefined&&(method!=='resources/subscribe'||!validCursor(cursor)))return null;
  try{
    const roleRef=decodeURIComponent(uri.slice(prefix.length));
    if(!roleRef||roleRef.length>200||uri!==prefix+encodeURIComponent(roleRef))return null;
    return {roleRef,uri,cursor};
  }catch{return null;}
}

/** @param {string} name @param {string} intent @param {unknown} data */
function checked(name,intent,data){
  return validatePlayerResult(name,{kind:'result',outcome:'achieved',data},intent).data;
}
/** @param {any} input @param {string} roleRef @param {string} name */
function publicSnapshot(input,roleRef,name){
  const {cursor,snapshot,status}=input;
  if(status!=='snapshot'||!validCursor(cursor)||!Array.isArray(snapshot?.operations)||snapshot.operations.length!==1)
    throw new Error('角色快照不可用。');
  const {roles}=checked('get_game_context','roles',{roles:snapshot.roles});
  const {roleRef:source,...page}=snapshot.operations[0];
  if(roles.length!==1||roles[0].roleRef!==roleRef||roles[0].name!==name||source!==roleRef)
    throw new Error('快照不属于所选角色。');
  return {cursor,roles,operations:[{roleRef,...checked('inspect_operations','list',page)}]};
}

/** 重新按玩家契约投影，不把内部事件或订阅对象交给 stdio。
 * @param {unknown} input @param {string} roleRef @param {string} name */
function publicEvent(input,roleRef,name){
  const {type,cursor,data}=/** @type {any} */(snapshotBoundedJson(input));
  if(!validCursor(cursor)||data?.role?.roleRef!==roleRef||data.role.name!==name)
    throw new Error('事件不属于所选角色。');
  const role={roleRef,name};
  if(type==='ACTION_STARTED'||type==='ACTION_SETTLED'){
    const {operation}=checked('inspect_operations','status',{operation:data.operation,acknowledged:false});
    if(type==='ACTION_STARTED'?operation.state!=='running':operation.outcome===undefined)
      throw new Error('动作事件与操作状态不符。');
    return {type,cursor,data:{role,operation}};
  }
  if(type==='BOT_LIFECYCLE'&&phases.has(data.phase))
    return {type,cursor,data:{role,phase:data.phase,connection:checked('get_game_context','connection',data.connection)}};
  if(type==='WORLD_NOTICE'&&validNotice(data.notice))
    return {type,cursor,data:{role,notice:data.notice}};
  throw new Error('角色事件无效。');
}

/** 每个 stdio 实例独立持有订阅。打开期间使用请求期限，打开后只受订阅和连接生命周期控制。
 * @param {{application:Application,notify:Notify,failCleanup:()=>void}} ports */
export function createMcpEventResources({application,notify,failCleanup}){
  /** @type {Map<string,Channel>} */const channels=new Map();
  /** @type {Set<Promise<void>>} */const work=new Set();
  const lifetime=new AbortController();
  let enabled=false;
  /** @param {()=>Promise<void>} run */
  function track(run){
    // 先登记生命周期，再按输入顺序开始处理。本地退订和参数错误在读取同批下一帧前释放请求名额。
    /** @type {()=>void} */let start=()=>{};
    /** @type {Promise<void>} */
    const task=new Promise((resolve,reject)=>{
      start=()=>{try{resolve(run());}catch(error){reject(error);}};
    });
    work.add(task);
    void task.then(()=>work.delete(task),()=>work.delete(task));
    start();
    return task;
  }
  /** @param {Channel} channel */
  function close(channel){
    if(channels.get(channel.uri)===channel)channels.delete(channel.uri);
    channel.active=false;
    const subscription=channel.subscription;
    channel.subscription=null;channel.controller.abort();
    try{subscription?.close();}catch{failCleanup();}
  }
  /** @param {Channel} channel @param {Subscription} source @param {string} roleRef @param {string} name */
  async function deliver(channel,source,roleRef,name){
    const {signal}=channel.controller;
    try{
      while(!signal.aborted){
        const next=await source.next();
        if(signal.aborted)return;
        if(next.done)break;
        if(!await notify(signal,channel.uri,publicEvent(next.value,roleRef,name)))break;
      }
    }catch{
      // 中断或积压后只能通过新快照恢复，不能把缺口当作没有新事件。
    }finally{
      // 恢复提示可能仍在等待输出，原事件源此时已无法交付下一条记录。
      channel.active=false;
      try{if(!signal.aborted)await notify(signal,channel.uri,null);}
      finally{close(channel);}
    }
  }
  /** @param {string} method @param {unknown} params @param {Request} request @param {Reply} reply @param {()=>boolean} live */
  async function handle(method,params,request,reply,live){
    if(request.signal.aborted||lifetime.signal.aborted||!live())return;
    const target=parse(method,params);
    if(!target){reply({},-32602);return;}
    const {uri,roleRef,cursor}=target;
    const previous=channels.get(uri);
    if(method==='resources/unsubscribe'){
      if(previous)close(previous);
      reply({},previous?undefined:-32002);return;
    }
    const subscription=method==='resources/subscribe';
    if(subscription&&previous){
      reply({},previous.active&&previous.cursor===cursor?undefined:-32000);return;
    }
    /** @type {Channel} */const channel={uri,cursor,controller:new AbortController(),subscription:null,active:false};
    if(subscription)channels.set(uri,channel);
    const stop=()=>close(channel);
    request.signal.addEventListener('abort',stop,{once:true});
    const signal=AbortSignal.any([channel.controller.signal,lifetime.signal]);
    try{
      if(signal.aborted||request.signal.aborted)return;
      const selected=await application.call('get_game_context',{intent:'roles',roleRef},{...request,signal});
      if(signal.aborted){reply({},-32002);return;}
      const result=validatePlayerResult('get_game_context',selected,'roles');
      const roles=result?.data?.roles;
      if(result.kind!=='result'||result.outcome!=='achieved'||roles?.length!==1||roles[0].roleRef!==roleRef){
        reply({},-32002);return;
      }
      const name=roles[0].name;
      const port=application.asyncEvents??application.events;
      if(!port){reply({},-32002);return;}
      if(!live())return;
      const opened=await port.open({botNames:[name],signal,...(cursor===undefined?{}:{cursor})});
      channel.subscription=opened.subscription;
      if(signal.aborted){reply({},-32002);return;}
      if(!opened.subscription||opened.status==='recovery'){reply({},-32003);return;}
      if(!subscription){
        const snapshot=publicSnapshot(opened,roleRef,name);
        reply({contents:[{uri,mimeType:'application/json',text:JSON.stringify(snapshot)}]});return;
      }
      if(cursor===undefined)publicSnapshot(opened,roleRef,name);
      else if(opened.status!=='resumed'||!validCursor(opened.cursor)){reply({},-32003);return;}
      channel.active=true;
      if(!reply({})||signal.aborted){channel.active=false;return;}
      const source=opened.subscription;
      track(()=>deliver(channel,source,roleRef,name));
    }catch(error){
      channel.active=false;
      const code=/** @type {any} */(error)?.code;
      reply({},code==='invalidCursor'?-32602:code==='roleRequired'||signal.aborted?-32002:-32603);
    }finally{
      request.signal.removeEventListener('abort',stop);
      if(!channel.active)close(channel);
    }
  }
  return Object.freeze({
    /** @param {unknown} capabilities */
    negotiate(capabilities){
      enabled=!!(application.asyncEvents||application.events)&&object(capabilities)&&
        object(capabilities.experimental)&&capabilities.experimental.craftbodyEvents?.version===1;
      return enabled?{tools:{},resources:{subscribe:true},experimental:{craftbodyEvents:{version:1}}}:{tools:{},resources:{}};
    },
    get enabled(){return enabled;},
    /** 读取快照和建立订阅需要占用目标角色，退订仅关闭已经打开或正在打开的通道。
     * @param {string} method @param {unknown} params */
    requestRole(method,params){
      if(!enabled||method!=='resources/read'&&method!=='resources/subscribe')return null;
      return parse(method,params)?.roleRef??null;
    },
    /** @param {string} method @param {unknown} params */
    handles(method,params){
      return enabled&&(method==='resources/subscribe'||method==='resources/unsubscribe'||
        method==='resources/read'&&object(params)&&typeof params.uri==='string'&&params.uri.startsWith(prefix));
    },
    /** @param {string} method @param {unknown} params @param {Request} request @param {Reply} reply @param {()=>boolean} live */
    dispatch(method,params,request,reply,live){return track(()=>handle(method,params,request,reply,live));},
    async dispose(){
      lifetime.abort();
      for(const item of [...channels.values()])close(item);
      await Promise.allSettled([...work]);
    }
  });
}
