import { createHash } from 'node:crypto';

/** @typedef {import('../contracts/player-application.js').OwnedPlayerBot|import('../contracts/worker-channel.js').WorkerBotClient} Bot */
/** @typedef {import('../contracts/player-application.js').PlayerResult} Result */
/** @typedef {import('../contracts/chat.js').ChatRequest|import('../contracts/wake.js').WakeRequest|import('../contracts/dismount.js').DismountRequest|Readonly<{control:string,parameters:Record<string,unknown>}>} Input */
/** @typedef {{bot:Bot,fingerprint:string,reply:Promise<Result>,active:AbortController|null}} Entry */

/** 直接调用需在外层请求到期前归还动作结果，重放指纹仍使用原请求的期限。
 * @param {number} limit @param {bigint|undefined} deadline @param {bigint} now */
export function directBudget(limit,deadline,now){
  if(deadline===undefined)return limit;
  const left=Number((deadline-now)/1000000n);
  return Math.min(limit,Math.max(0,left-Math.min(500,Math.ceil(left/10))));
}

/** 不入队的写入共享请求标识。保留原回执、角色和参数指纹，同一请求不能切换动作。 */
export function createDirectRequests(){
  /** @type {Map<string,Entry>} */const entries=new Map();
  /** @type {Set<string>} */const completed=new Set();
  /** @type {Map<Bot,number>} */const unresolved=new Map();
  let inFlight=0;
  /** @param {string} key @param {Bot} bot @param {Input} input @param {AbortSignal} signal
   * @param {(signal:AbortSignal)=>Promise<Result>} send @param {(error:unknown)=>boolean} [notAccepted] */
  function submit(key,bot,input,signal,send,notAccepted){
    const fields='control' in input?[input.control,input.parameters]:'intent' in input?[input.intent,input.timeoutMs]:
      ['send',input.message,input.channel??'public',input.confirmEcho===true,input.timeoutMs];
    const fingerprint=createHash('sha256').update(JSON.stringify(fields)).digest('hex');
    const prior=entries.get(key);
    if(prior)return prior.bot===bot&&prior.fingerprint===fingerprint?prior.reply:'conflict';
    const reserved=unresolved.get(bot)??0;
    if(inFlight>=4096||reserved>=4096)return 'full';
    let unknown=false;
    unresolved.set(bot,reserved+1);inFlight++;
    const active=new AbortController(),abort=()=>active.abort();
    signal.addEventListener('abort',abort,{once:true});
    if(signal.aborted)abort();
    const reply=Promise.resolve().then(()=>send(active.signal)).then(value=>{
      unknown=value.kind==='result'&&value.outcome==='unknown';
      return value;
    },error=>{
      if(notAccepted?.(error)&&entries.get(key)===entry)entries.delete(key);
      else unknown=error?.uncertain!==false;
      throw error;
    }).finally(()=>{
      signal.removeEventListener('abort',abort);
      entry.active=null;inFlight--;
      // 未决效果的键跟随原角色保留，不能因其他调用完成而变成可重发的请求。
      if(unknown)return;
      const remaining=(unresolved.get(bot)??1)-1;
      if(remaining===0)unresolved.delete(bot);
      else unresolved.set(bot,remaining);
      if(entries.get(key)===entry){
        completed.add(key);
        if(completed.size>4096){
          const oldest=/** @type {string} */(completed.values().next().value);
          completed.delete(oldest);entries.delete(oldest);
        }
      }
    });
    /** @type {Entry} */const entry={bot,fingerprint,reply,active};
    entries.set(key,entry);
    return reply;
  }
  /** @param {string} key */
  function cancel(key){
    const active=entries.get(key)?.active;
    if(!active||active.signal.aborted)return false;
    active.abort();return true;
  }
  async function dispose(){
    const pending=[];
    for(const entry of entries.values())if(entry.active){
      entry.active.abort();pending.push(entry.reply);
    }
    await Promise.allSettled(pending);
    entries.clear();completed.clear();unresolved.clear();
  }
  return Object.freeze({submit,cancel,dispose,has:/** @param {string} key */key=>entries.has(key)});
}
