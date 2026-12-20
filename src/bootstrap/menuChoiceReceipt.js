/** @typedef {import('../contracts/kernel.js').ActionContext} Context */
/** @typedef {import('../contracts/kernel.js').CleanupContext} Cleanup */

/** 选择已写出但原动作已停止时，收尾仅接收同一窗口的迟到回包。
 * @param {Context} context @param {Set<()=>void>} changes @param {()=>number|null} read
 * @param {(revision:number)=>boolean} confirm */
export function pendingMenuChoice(context,changes,read,confirm){
  let failed=false,settling=false,confirmed=false;
  function watch(){
    if(failed)return;
    try{read();}catch{failed=true;}
  }
  changes.add(watch);
  /** @param {Cleanup} cleanup @param {(value:Cleanup)=>boolean} valid */
  async function settle(cleanup,valid){
    if(settling)throw new Error('工作站选项正在收尾。');
    settling=true;
    changes.delete(watch);
    if(failed||context.operationRef!==cleanup.operationRef||context.sessionRef!==cleanup.sessionRef||
       context.epoch!==cleanup.epoch||context.dimensionEpoch!==cleanup.dimensionEpoch||
       context.clock!==cleanup.clock||!context.signal.aborted)throw new Error('工作站选项已不属于当前访问。');
    await new Promise(/** @param {(value?:void)=>void} resolve */(resolve,reject)=>{
      let cancel=()=>{},ended=false;
      function finish(){
        if(ended)return;
        ended=true;changes.delete(check);cancel();
        cleanup.signal.removeEventListener('abort',finish);
        if(confirmed)resolve();
        else reject(new Error('工作站选项和预览未能确认。'));
      }
      function check(){
        try{
          if(ended||cleanup.signal.aborted||!valid(cleanup)||cleanup.clock.nowMonoMs()>=cleanup.cleanupDeadlineMonoMs)return finish();
          const revision=read();
          if(revision===null)return;
          confirmed=confirm(revision);finish();
        }catch{finish();}
      }
      cancel=cleanup.clock.scheduleAt(cleanup.cleanupDeadlineMonoMs,finish);
      changes.add(check);cleanup.signal.addEventListener('abort',finish,{once:true});
      check();
    });
  }
  return Object.freeze({settle,confirmed:()=>confirmed});
}
