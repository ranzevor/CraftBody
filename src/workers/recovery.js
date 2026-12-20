/** @typedef {import('./supervisor.js').WorkerExit} Exit */
/** @typedef {Awaited<ReturnType<ReturnType<typeof import('./supervisor.js').createWorkerSupervisor>['start']>>} Worker */
/** @typedef {Readonly<{worker:Worker,exit:Exit}>} Failure */

/** 与服务初次装配使用同一并发上限。每个角色只观察初次启动的进程，继任者不再递归重启。
 * @param {{live:()=>boolean,autoConnect:(name:string)=>boolean,start:(worker:Worker)=>Promise<Worker>,
 * onIssue:(issue:Readonly<{botName:string,code:string}>)=>unknown}} ports */
export function createWorkerRecovery({live,autoConnect,start,onIssue}){
  /** @type {Map<Worker,Worker>} */const replacements=new Map();
  /** @type {Set<Exit>} */const recovered=new Set();
  /** @type {Set<Worker>} */const watched=new Set();
  /** @type {Failure[]} */const waiting=[];
  /** @type {Set<Promise<void>>} */const pending=new Set();
  let closed=false;
  const available=()=>!closed&&live();
  /** @param {Worker} worker */
  const current=worker=>replacements.get(worker)??worker;
  /** @param {Worker} worker */
  const route=worker=>Object.freeze({name:worker.name,username:worker.username,current:()=>current(worker)});
  /** @param {Worker} worker @param {string} code */
  function report(worker,code){
    try{void Promise.resolve(onIssue(Object.freeze({botName:worker.name,code}))).catch(()=>{});}catch{}
  }
  /** @param {Failure} failure */
  async function recover({worker,exit}){
    if(!available())return;
    report(worker,'workerRestarting');
    if(!available())return;
    /** @type {Worker|undefined} */let fresh;
    try{
      fresh=await start(worker);
      if(!available())return;
      if(fresh.name!==worker.name||fresh.username!==worker.username||fresh.workerRef===worker.workerRef||!fresh.inspect().state?.session?.sessionRef||
        fresh.inspect().state?.session?.sessionRef===worker.inspect().state?.session?.sessionRef)
        throw new Error('角色进程或会话未换代。');
      const state=fresh.inspect();
      if(!state.started||state.exited||state.stopping||state.fault)throw new Error('角色进程未就绪。');
      // 原角色明确配置了自动连接且崩溃前处于就绪状态，才在新会话申请连接。
      const prior=worker.inspect().state?.session;
      if(autoConnect(worker.name)&&prior?.state==='ready'&&!prior.isolated){
        const result=await fresh.invoke('bot.connect',{});
        if(!available())return;
        if(result.status!=='accepted'||fresh.inspect().stopping)throw new Error('恢复连接未受理。');
      }
      replacements.set(worker,fresh);
      recovered.add(exit);
      report(worker,'workerRestarted');
    }catch{
      if(available()){
        report(worker,'workerRestartFailed');
        if(fresh&&fresh!==worker&&fresh.name===worker.name)await fresh.dispose();
      }
    }
  }
  function pump(){
    while(available()&&waiting.length&&pending.size<2){
      const item=waiting.shift();
      if(!item)return;
      // 先登记再开始，避免问题通知里的同步关闭遗漏本次恢复。
      const work=Promise.resolve().then(()=>recover(item));
      pending.add(work);
      const done=()=>{pending.delete(work);pump();};
      void work.then(done,done);
    }
  }
  /** @param {Worker} worker */
  function watch(worker){
    if(watched.has(worker)||!available())return;
    watched.add(worker);
    void worker.done.then(exit=>{
      const state=worker.inspect();
      if(!available()||!state.unexpectedExit||!state.exited||exit.status!=='failed'||!exit.exited||
        exit.forced||exit.pendingTimers||exit.pendingRequests)return;
      waiting.push({worker,exit});pump();
    });
  }
  function close(){closed=true;waiting.length=0;}
  async function settled(){close();await Promise.all([...pending]);}
  return Object.freeze({watch,route,current,close,settled,
    /** @param {Exit} exit */recovered:exit=>recovered.has(exit)});
}
