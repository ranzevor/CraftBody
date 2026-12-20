import { createActionResult, settleActionResult } from '../contracts/action-result.js';

/** @typedef {import('../contracts/kernel.js').ActionContext} Context */
/** @typedef {import('../contracts/kernel.js').CleanupContext} Cleanup */
/** @typedef {import('../contracts/action-result.js').ActionResult} Result */
/** @typedef {NonNullable<ReturnType<ReturnType<typeof import('./windowSession.js').createWindowSession>['observe']>>} Source */
/** @typedef {{source:Source,attempted:boolean,foreground:boolean,retained?:boolean,closed:boolean|null,failed:boolean}} Visit */
/** @typedef {{current:()=>Source|null,isClosing:()=>boolean,
 * register:(context:Context,dispose:(cleanup:Cleanup)=>Promise<void>)=>unknown,
 * settle:(context:Context)=>Promise<import('../contracts/operation.js').OperationCleanupResult>,
 * safe:(context:Context,cleanup:Cleanup)=>boolean,emptyCursor:()=>boolean,
 * close:(ref:string,cleanup:Cleanup)=>Promise<ReturnType<typeof import('../inventory/windowClosing.js').windowCloseResult>>}} Ports */

/** 短租约释放后仍要等待同一操作的在途点击和光标收尾。自动访问只关闭自己实际打开的窗口。
 * @param {Ports} ports */
export function createWindowCleanup(ports){
  /** @type {Set<{context:Context}>} */const owners=new Set();
  /** @type {WeakMap<Context,Visit>} */const visits=new WeakMap();

  /** @param {Context} context @param {(cleanup:Cleanup)=>Promise<void>} finish */
  function track(context,finish){
    const owner={context};
    owners.add(owner);
    try{
      ports.register(context,async cleanup=>{
        try{await finish(cleanup);}
        finally{owners.delete(owner);}
      });
    }catch(error){owners.delete(owner);throw error;}
  }
  /** @param {string} [except] */
  async function settleOwners(except){
    for(const context of new Set([...owners].map(item=>item.context))){
      if(context.operationRef===except)continue;
      const cleanup=await ports.settle(context);
      if(cleanup.status!=='settled'||cleanup.unknownEffects===null||cleanup.unknownEffects.length)return false;
    }
    return true;
  }

  /** @param {Context} context @param {Result} result */
  function opened(context,result){
    if(result.outcome!=='achieved')return;
    openedRef(context,/** @type {{windowRef:string}} */(result.data).windowRef);
  }
  /** @param {Context} context @param {string} ref */
  function openedRef(context,ref){
    const source=ports.current();
    if(source&&source.expires===null&&source.ref===ref)
      visits.set(context,{source,attempted:false,foreground:false,closed:false,failed:false});
  }
  /** @param {Context} context @param {string} ref */
  function closing(context,ref){
    const row=visits.get(context);
    if(row?.source.ref===ref)row.attempted=row.foreground=true;
  }

  /** @param {Context} context @param {string} ref */
  function retain(context,ref){
    const row=visits.get(context);
    if(row?.source.ref===ref&&ports.current()===row.source)row.retained=true;
  }
  /** @param {Context} context @param {Cleanup} cleanup */
  async function finish(context,cleanup){
    const row=visits.get(context);
    if(!row||row.attempted||row.retained||ports.isClosing())return;
    if(ports.current()!==row.source){row.closed=null;return;}
    if(row.source.expires!==null||row.source.closing)return;
    if(context.operationRef!==cleanup.operationRef||context.sessionRef!==cleanup.sessionRef||
      context.epoch!==cleanup.epoch||context.dimensionEpoch!==cleanup.dimensionEpoch||
      context.clock!==cleanup.clock||!context.signal.aborted||!ports.safe(context,cleanup)){
      row.failed=true;
      throw new Error('自动访问的窗口仍有未确认的库存变化。');
    }
    // 未由本次操作取得的光标不得借自动关窗移入其他背包格。
    if(!ports.emptyCursor())return;
    row.attempted=true;
    try{
      const result=await ports.close(row.source.ref,cleanup);
      row.closed=result.data.closed;
      if(result.outcome==='unknown')throw new Error('自动访问的窗口关闭未确认。');
    }catch(error){row.failed=true;row.closed=null;throw error;}
  }
  /** @param {Context} context @param {string} ref */
  function closedByCleanup(context,ref){
    const row=visits.get(context);
    return !!row&&row.source.ref===ref&&!row.foreground&&!row.failed&&row.closed===true;
  }
  /** @param {Context} context @param {Result} action */
  function project(context,action){
    const row=visits.get(context);
    if(!row||row.foreground)return action;
    return createActionResult(action.outcome,action.data,cleanup=>{
      const settled=settleActionResult(action,cleanup);
      const data=/** @type {{windowRef:string|null,windowClosed:boolean|null,stage?:string,reason:string|null}} */(settled.data);
      const unknown=row.failed||cleanup.status!=='settled'||!cleanup.unknownEffects||cleanup.unknownEffects.length!==0;
      if('access' in data){
        const access=row.closed===true?'closed':row.failed?'unconfirmed':ports.current()===row.source?'open':'changed';
        const outcome=unknown?'unknown':access!=='closed'&&settled.outcome==='achieved'?'partial':settled.outcome;
        return createActionResult(outcome,{...data,access});
      }
      if(data.windowRef!==row.source.ref)return settled;
      const collected=!unknown&&row.closed===true&&data.stage==='output_collected'&&data.reason==='workstationCleanupIncomplete';
      return createActionResult(unknown?'unknown':collected?'achieved':settled.outcome,{...data,
        windowClosed:row.closed,windowRef:row.closed===false&&ports.current()===row.source?row.source.ref:null,
        reason:collected?null:data.reason});
    });
  }
  return Object.freeze({track,settleOwners,opened,openedRef,closing,retain,finish,closedByCleanup,project});
}
