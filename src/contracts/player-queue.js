/** @typedef {Readonly<{schemaVersion:number,sequence:number,session:Readonly<{sessionRef:string,epoch:number}>|null,type:'ACTION_STARTED'|'ACTION_SETTLED',snapshot:PlayerQueueSnapshot}>} PlayerQueueEvent */
/** @typedef {Readonly<{requestRef:string,operationRef:string|null,status:string,errorCode?:string|null,outcome?:import('./action-result.js').ActionOutcome|null,startedMonoMs:number|null,stopRequested:boolean,result:unknown,cleanup:Readonly<{status:string,unknownEffects:readonly unknown[]|null}>|null}>} PlayerQueueSnapshot */
/** 已由玩家入口确认可替换的同角色行为，内部请求及执行引用均须匹配。
 * @typedef {Readonly<{requestRef:string,operationRef:string,permitted:()=>boolean}>} Replacement */
/** @typedef {Readonly<{enqueue:(input:{requestRef:string,fingerprint:string,replace?:Replacement,scope:import('./kernel.js').AuthorizationScope,budgetMs:number,execute:(context:import('./kernel.js').ActionContext)=>unknown|Promise<unknown>})=>Readonly<{done:Promise<PlayerQueueSnapshot>,snapshot:()=>PlayerQueueSnapshot}>,get:(requestRef:string)=>PlayerQueueSnapshot|null,list:()=>readonly PlayerQueueSnapshot[],getRevision:()=>string,cancel:(requestRef:string)=>boolean,acknowledge:(requestRef:string)=>boolean,subscribeEvents?:(listener:(event:PlayerQueueEvent)=>unknown)=>(()=>void)}>} PlayerQueuePort */
export {};

/** 队列只有在本请求尚未创建job时才签发 rejected；其余异常保持 unknown。 */
export class ActionQueueError extends Error {
 /** @param {string} code @param {string} message @param {'rejected'|'unknown'} [admission] */
 constructor(code,message,admission='unknown'){super(message);this.name='ActionQueueError';this.code=code;this.admission=admission;}
}
