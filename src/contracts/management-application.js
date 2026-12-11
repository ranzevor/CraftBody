/** @typedef {Readonly<{signal?:AbortSignal,deadlineNanos?:bigint}>} ManagementRequest */
/** @typedef {Readonly<{listSpecs:(identity:object)=>readonly any[],call:(identity:object,name:string,args:unknown,request?:ManagementRequest)=>unknown|Promise<unknown>,dispose?:()=>Promise<Readonly<{status:'closed'|'failed'}>>}>} ManagementApplicationPort */
export {};
